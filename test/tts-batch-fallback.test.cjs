'use strict';
/**
 * 首版 6 镜本机配音批量路径与失败回退测试（性能修复配套）：
 * - 批量 SAPI（synthesizeShotsLocalBatch）成功：只走批量，不逐段调用 synthesizeShotAudio；
 * - 批量抛错 / 返回不完整 / 输出文件缺失：自动回退逐段并行 synthesizeShotAudio，成片链路仍成功；
 * - 导出面包含 speakBatchWithWindowsSapi 与 synthesizeShotsLocalBatch。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { createSandboxService } = require('../electron/services/sandbox-service.cjs');
const ttsEngine = require('../electron/services/tts-engine.cjs');

function makeService() {
  const frameRenderer = {
    renderSceneFrames: async ({ sceneId, inputs, outDir, onlyShotNos }) => {
      fs.mkdirSync(outDir, { recursive: true });
      const wanted = Array.isArray(onlyShotNos) && onlyShotNos.length ? onlyShotNos.map(Number) : [1, 2, 3, 4, 5, 6];
      const frames = wanted.map((shotNo) => {
        const p = path.join(outDir, `scene-${sceneId}-shot-0${shotNo}.png`);
        fs.writeFileSync(p, Buffer.from(`FAKE-PNG|${sceneId}|${shotNo}|${(inputs.lines || [])[shotNo - 1] || ''}`, 'utf8'));
        return { shotNo, path: p, bytes: 32, sha256: 'a'.repeat(64), width: 1920, height: 1080, htmlSha256: 'fake', maxFgBottom: 700, footer: { top: 1010, bottom: 1034 } };
      });
      return { ok: true, sceneId, frames, elapsedMs: 1 };
    },
  };
  const ffmpegComposer = {
    composeFilm: async (payload) => {
      fs.mkdirSync(payload.outDir, { recursive: true });
      const mp4Path = path.join(payload.outDir, 'video-1080p.mp4');
      fs.writeFileSync(mp4Path, Buffer.from(`FAKE-MP4-${payload.voiceTracks.map((v) => v.text).join('|')}`));
      return { ok: true, mp4Path, vttPath: path.join(payload.outDir, 'subtitles.zh.vtt'), srtPath: path.join(payload.outDir, 'subtitles.zh.srt'), callSheetPath: path.join(payload.outDir, 'call-sheet.html'), totalDurationSec: 16.8, width: 1920, height: 1080, audioMode: 'narration', fastLane: true, subtitleMode: 'per_shot_burn', motionMode: 'kenburns_push_1.04_bottom_anchor' };
    },
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-tts-batch-'));
  // 不注入 ttsEngine：走真实 tts-engine 模块（批量路径 + 回退）
  const service = createSandboxService({
    getFfmpegInfo: () => ({ ok: true, ffmpegPath: path.join(os.tmpdir(), 'missing-ffmpeg.exe'), ffprobePath: path.join(os.tmpdir(), 'missing-ffprobe.exe') }),
    templatesDir: path.join(ROOT, 'workflows'),
    framesDir: path.join(ROOT, 'electron', 'assets', 'sandbox'),
    ffmpegComposer,
    frameRenderer,
    getOutputBaseDir: () => tmp,
  });
  return { service, tmp };
}

function withPatchedTts(batchImpl, singleImpl, fn) {
  const origBatch = ttsEngine.synthesizeShotsLocalBatch;
  const origSingle = ttsEngine.synthesizeShotAudio;
  ttsEngine.synthesizeShotsLocalBatch = batchImpl;
  ttsEngine.synthesizeShotAudio = singleImpl;
  return Promise.resolve().then(fn).finally(() => { ttsEngine.synthesizeShotsLocalBatch = origBatch; ttsEngine.synthesizeShotAudio = origSingle; });
}

test('批量配音导出面：speakBatchWithWindowsSapi 与 synthesizeShotsLocalBatch 已提供', () => {
  assert.equal(typeof ttsEngine.speakBatchWithWindowsSapi, 'function');
  assert.equal(typeof ttsEngine.synthesizeShotsLocalBatch, 'function');
  assert.equal(typeof ttsEngine.speakWithWindowsSapi, 'function');
  assert.equal(typeof ttsEngine.synthesizeShotAudio, 'function');
});

test('批量配音成功路径：只调用一次批量，不逐段调用 synthesizeShotAudio，6 镜配音与计数正确', async () => {
  const { service, tmp } = makeService();
  const calls = { batch: 0, single: 0 };
  try {
    await withPatchedTts(
      async ({ shots, outDirRoot }) => {
        calls.batch += 1;
        return shots.map((shot, i) => {
          const no = String(i + 1).padStart(2, '0');
          const dir = path.join(outDirRoot, `shot-${no}`);
          fs.mkdirSync(dir, { recursive: true });
          const p = path.join(dir, `audio-${no}.wav`);
          fs.writeFileSync(p, Buffer.from(`RIFF-batch-${i}`));
          return { ok: true, audioPath: p, durationSec: 2.4, text: shot.narration, engineUsed: 'windows-sapi-zh', voiceId: 'windows-sapi-zh' };
        });
      },
      async () => { calls.single += 1; throw new Error('批量成功时不应调用逐段 synthesizeShotAudio'); },
      async () => {
        const res = await service.quickCompose({ sceneId: 'training', inputs: { brand: '澄明设备', title: '退货处理流程', lines: [] } });
        assert.equal(res.ok, true, res.error);
        assert.equal(calls.batch, 1);
        assert.equal(calls.single, 0);
        assert.equal(res.state.voice.tracks.length, 6);
        assert.equal(res.state.voice.tracks[0].audioPath.includes('audio-01.wav'), true);
        assert.equal(res.state.voice.tracks[5].audioPath.includes('audio-06.wav'), true);
        assert.equal(res.state.counters.ttsShotSynthCalls, 6);
        assert.equal(res.state.counters.ttsBatchRuns, 1);
        assert.equal(Array.isArray(res.state.perfHistory) && res.state.perfHistory.length >= 1, true);
        assert.equal(typeof res.state.perfHistory[res.state.perfHistory.length - 1].voiceMs, 'number');
      },
    );
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('批量配音抛错回退：自动回退逐段并行 synthesizeShotAudio，6 镜全部成功且批量只尝试一次', async () => {
  const { service, tmp } = makeService();
  const calls = { batch: 0, single: 0 };
  try {
    await withPatchedTts(
      async () => { calls.batch += 1; throw new Error('simulated batch SAPI failure'); },
      async ({ shot, index, outDir }) => {
        calls.single += 1;
        fs.mkdirSync(outDir, { recursive: true });
        const p = path.join(outDir, `audio-${String(index + 1).padStart(2, '0')}.wav`);
        fs.writeFileSync(p, Buffer.from(`RIFF-fallback-${index}`));
        return { ok: true, audioPath: p, durationSec: 2.4, text: shot.narration, engineUsed: 'fake-fallback', voiceId: 'fake-fallback' };
      },
      async () => {
        const res = await service.quickCompose({ sceneId: 'training', inputs: { brand: '澄明设备', title: '退货处理流程', lines: [] } });
        assert.equal(res.ok, true, res.error);
        assert.equal(calls.batch, 1, '批量应被尝试一次');
        assert.equal(calls.single, 6, '回退后逐段合成 6 镜');
        assert.equal(res.state.voice.tracks.length, 6);
        assert.equal(res.state.voice.tracks.every((t) => t.engineUsed === 'fake-fallback'), true);
        assert.equal(res.state.counters.ttsShotSynthCalls, 6);
        assert.equal(res.state.voice.calls, 6);
      },
    );
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('批量配音返回不完整或文件缺失：视为失败并回退逐段，不产生半套配音', async () => {
  const { service, tmp } = makeService();
  const calls = { batch: 0, single: 0 };
  const fallbackSingle = async ({ shot, index, outDir }) => {
    calls.single += 1;
    fs.mkdirSync(outDir, { recursive: true });
    const p = path.join(outDir, `audio-${String(index + 1).padStart(2, '0')}.wav`);
    fs.writeFileSync(p, Buffer.from(`RIFF-fallback-${index}`));
    return { ok: true, audioPath: p, durationSec: 2.4, text: shot.narration, engineUsed: 'fake-fallback', voiceId: 'fake-fallback' };
  };
  try {
    // 情形 A：只返回 5 条
    await withPatchedTts(
      async ({ shots, outDirRoot }) => shots.slice(0, 5).map((shot, i) => ({ ok: true, audioPath: path.join(outDirRoot, `shot-0${i + 1}`, `audio-0${i + 1}.wav`), durationSec: 2.4, text: shot.narration, engineUsed: 'windows-sapi-zh', voiceId: 'windows-sapi-zh' })),
      fallbackSingle,
      async () => {
        const res = await service.quickCompose({ sceneId: 'training', inputs: { brand: '澄明设备', title: '退货处理流程', lines: [] } });
        assert.equal(res.ok, true, res.error);
        assert.equal(calls.single, 6, '返回不足 6 条必须回退逐段');
        assert.equal(res.state.voice.tracks.every((t) => t.engineUsed === 'fake-fallback'), true);
      },
    );
    // 情形 B：返回 6 条但第 3 条文件不存在
    calls.single = 0; calls.batch = 0;
    await withPatchedTts(
      async ({ shots, outDirRoot }) => shots.map((shot, i) => {
        const no = String(i + 1).padStart(2, '0'); const dir = path.join(outDirRoot, `shot-${no}`); fs.mkdirSync(dir, { recursive: true });
        const p = path.join(dir, `audio-${no}.wav`);
        if (i !== 2) fs.writeFileSync(p, Buffer.from(`RIFF-batch-${i}`));
        return { ok: true, audioPath: p, durationSec: 2.4, text: shot.narration, engineUsed: 'windows-sapi-zh', voiceId: 'windows-sapi-zh' };
      }),
      fallbackSingle,
      async () => {
        const res = await service.quickCompose({ sceneId: 'training', inputs: { brand: '澄明设备', title: '退货处理流程', lines: [] } });
        assert.equal(res.ok, true, res.error);
        assert.equal(calls.single, 6, '任一输出文件缺失必须回退逐段');
        assert.equal(res.state.voice.tracks.every((t) => t.engineUsed === 'fake-fallback'), true);
      },
    );
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
