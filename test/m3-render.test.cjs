'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const finder = require('../electron/services/ffmpeg-finder.cjs');
const { requireFfmpeg } = require('./helpers/ffmpeg-test-env.cjs');
const tts = require('../electron/services/tts-engine.cjs');
const mediaGen = require('../electron/services/media-gen.cjs');
const composer = require('../electron/services/ffmpeg-composer.cjs');

test('FFmpeg 探测器能在当前环境定位到可执行文件与 ffprobe', (t) => {
  const res = requireFfmpeg(t);
  if (!res) return;
  assert.ok(fs.existsSync(res.ffmpegPath));
});

test('Windows 原生语音 + 本地素材 + FFmpeg 可端到端合成真 1080P MP4 成片与通告单', async (t) => {
  const ff = requireFfmpeg(t);
  if (!ff) return;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-m3-render-'));
  try {
    const shots = [
      { shotNo: 1, shotType: '特写', durationSec: 2, camera: '慢推', visualPrompt: '厨房窗边清晨阳光', narration: '清晨的一口热茶。' },
      { shotNo: 2, shotType: '中景', durationSec: 2, camera: '静止', visualPrompt: '桌面微距质感', narration: '' },
    ];

    const visuals = await mediaGen.resolveShotVisuals({
      shots,
      projectTitle: '测试成片',
      outDir: path.join(tmpDir, 'frames'),
    });
    assert.equal(visuals.length, 2);

    const tracks = [];
    for (let i = 0; i < shots.length; i++) {
      tracks.push(await tts.synthesizeShotAudio({
        shot: shots[i],
        index: i,
        outDir: path.join(tmpDir, 'audio'),
        ffmpegPath: ff.ffmpegPath,
        ffprobePath: ff.ffprobePath,
      }));
    }
    assert.equal(tracks[0].engineUsed, 'windows-sapi-zh');
    assert.equal(tracks[1].engineUsed, 'silent');
    assert.ok(fs.statSync(tracks[0].audioPath).size > 5000);

    const film = await composer.composeFilm({
      ffmpegPath: ff.ffmpegPath,
      projectTitle: '测试成片',
      shots,
      visualFrames: visuals,
      voiceTracks: tracks,
      endingLine: '造物实测收尾',
      outDir: path.join(tmpDir, 'out'),
    });

    assert.equal(film.ok, true);
    assert.ok(fs.existsSync(film.mp4Path));
    assert.ok(fs.statSync(film.mp4Path).size > 20000);
    assert.ok(fs.existsSync(film.callSheetPath));
    assert.match(fs.readFileSync(film.vttPath, 'utf8'), /^WEBVTT/);

    // 用 ffprobe 验证真生成了含 H.264 视频轨与 AAC 音轨的 1920x1080 MP4
    const probeJson = JSON.parse(execFileSync(
      ff.ffprobePath,
      ['-v', 'error', '-show_streams', '-of', 'json', film.mp4Path],
      { encoding: 'utf8' },
    ));
    const vStream = probeJson.streams.find((s) => s.codec_type === 'video');
    const aStream = probeJson.streams.find((s) => s.codec_type === 'audio');
    assert.ok(vStream && vStream.width === 1920 && vStream.height === 1080);
    assert.ok(aStream && aStream.codec_name === 'aac');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
