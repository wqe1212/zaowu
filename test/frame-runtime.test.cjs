'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeTimelineIR,
  evaluateFrame,
  createLivePlayerController,
  buildOfflineFrameManifest,
} = require('../shared/frame-runtime.cjs');

function makeSampleTimeline() {
  return {
    id: 'tl_launch_spot',
    fps: 24,
    width: 1920,
    height: 1080,
    tracks: [
      {
        id: 'track_video',
        kind: 'video',
        clips: [
          {
            id: 'clip_1',
            title: '开场镜头',
            src: '/media/shot1.mp4',
            startSec: 0,
            durationSec: 2,
            keyframes: {
              opacity: [
                { timeSec: 0, value: 0, easing: 'linear' },
                { timeSec: 1, value: 1, easing: 'linear' },
              ],
              scale: [
                { timeSec: 0, value: 1.0, easing: 'easeInOutCubic' },
                { timeSec: 2, value: 1.2, easing: 'easeInOutCubic' },
              ],
            },
          },
          {
            id: 'clip_2',
            title: '产品特写',
            src: '/media/shot2.mp4',
            startSec: 2,
            durationSec: 2,
          },
        ],
      },
      {
        id: 'track_text',
        kind: 'text',
        clips: [
          {
            id: 'sub_1',
            text: '把流程交还造物',
            startSec: 0.5,
            durationSec: 2.5,
          },
        ],
      },
    ],
  };
}

test('FR-01: evaluateFrame 是纯确定性函数，支持关键帧精确插值与跨轨道活跃片段筛选', () => {
  const ir = normalizeTimelineIR(makeSampleTimeline());
  assert.equal(ir.fps, 24);
  assert.equal(ir.durationSec, 4);
  assert.equal(ir.totalFrames, 96);

  // 第 12 帧（0.5s）：clip_1 opacity=0.5，且字幕 sub_1 刚好入场
  const f12a = evaluateFrame(ir, 12);
  const f12b = evaluateFrame(ir, 12);
  assert.deepEqual(f12a, f12b, '同帧多次求值必须完全确定一致');
  assert.equal(f12a.frameIndex, 12);
  assert.equal(f12a.timeSec, 0.5);

  const activeIds = f12a.activeClips.map((c) => c.clipId).sort();
  assert.deepEqual(activeIds, ['clip_1', 'sub_1']);
  const clip1State = f12a.activeClips.find((c) => c.clipId === 'clip_1');
  assert.ok(Math.abs(clip1State.props.opacity - 0.5) < 0.001, `opacity 应约等于 0.5，实际=${clip1State.props.opacity}`);
  assert.ok(clip1State.props.scale > 1.0 && clip1State.props.scale < 1.2);

  // 第 60 帧（2.5s）：clip_1 已退场，clip_2 与 sub_1 活跃
  const f60 = evaluateFrame(ir, 60);
  assert.deepEqual(f60.activeClips.map((c) => c.clipId).sort(), ['clip_2', 'sub_1']);
});

test('FR-02: LivePlayerController 支持浏览器内低开销实时播放、倍速与精确跳帧，且与离线渲染共享同一 IR', () => {
  const ir = normalizeTimelineIR(makeSampleTimeline());
  let clockMs = 0;
  let rafCallback = null;
  let nextRafId = 1;
  const renderedFrames = [];

  const player = createLivePlayerController(ir, {
    now: () => clockMs,
    raf: (cb) => {
      rafCallback = cb;
      nextRafId += 1;
      return nextRafId;
    },
    caf: () => {
      rafCallback = null;
    },
    onFrame: (frameDesc) => {
      renderedFrames.push(frameDesc.frameIndex);
    },
  });

  // 初始 seek 到第 10 帧
  player.seekFrame(10);
  assert.equal(player.getState().frameIndex, 10);
  assert.equal(renderedFrames[renderedFrames.length - 1], 10);

  // 启动实时播放，模拟时间前进 500ms（24fps 应前进 12 帧 -> 22 帧）
  player.play();
  assert.equal(player.getState().playing, true);
  clockMs += 500;
  assert.equal(typeof rafCallback, 'function');
  rafCallback(clockMs);
  assert.equal(player.getState().frameIndex, 22);

  // 2x 倍速再前进 500ms（应前进 24 帧 -> 46 帧）
  player.setPlaybackRate(2);
  clockMs += 500;
  rafCallback(clockMs);
  assert.equal(player.getState().frameIndex, 46);

  player.pause();
  assert.equal(player.getState().playing, false);
});

test('FR-03: buildOfflineFrameManifest 为离线 1080P 确定性编码产出稳定逐帧清单与确定性哈希', () => {
  const ir = normalizeTimelineIR(makeSampleTimeline());
  const m1 = buildOfflineFrameManifest(ir, { startFrame: 0, endFrame: 23 });
  const m2 = buildOfflineFrameManifest(ir, { startFrame: 0, endFrame: 23 });
  assert.equal(m1.frames.length, 24);
  assert.equal(m1.width, 1920);
  assert.equal(m1.height, 1080);
  assert.equal(m1.fps, 24);
  assert.equal(m1.manifestHash, m2.manifestHash);
  assert.ok(m1.frames.every((f) => typeof f.frameHash === 'string' && f.frameHash.length >= 16));
});
