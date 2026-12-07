'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { resolveAudioMode } = require('../electron/services/ffmpeg-composer.cjs');
const infiniteRunner = require('../electron/services/infinite-runner.cjs');
const ffmpegFinder = require('../electron/services/ffmpeg-finder.cjs');

test('audioMode 三种 v6 语义正确映射到合成器内部模式', () => {
  assert.equal(resolveAudioMode({ audioMode: 'tts_override', voiceTracks: [] }), 'narration');
  assert.equal(resolveAudioMode({ audioMode: 'keep_native', hasNativeAudio: true }), 'video_native');
  assert.equal(resolveAudioMode({ audioMode: 'mix_native_bgm', hasNativeAudio: true }), 'video_native');
  assert.equal(resolveAudioMode({ audioMode: 'bgm_only' }), 'bgm_only');
});

test('runInfiniteAudioGen 在外部 Fish Audio 下自动按角色名命中 voiceCast 且不塞入 Edge 音色名', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-inf-audio-'));
  let capturedBody = null;
  try {
    const fakeMp3 = Buffer.alloc(1024, 0x49);
    const mockFetch = async (_url, init) => {
      capturedBody = JSON.parse(String(init.body || '{}'));
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'audio/mpeg' },
        arrayBuffer: async () => fakeMp3.buffer.slice(fakeMp3.byteOffset, fakeMp3.byteOffset + fakeMp3.byteLength),
      };
    };
    const res = await infiniteRunner.runInfiniteAudioGen({
      boardId: 'board-cast',
      nodeId: 'audio_hero',
      text: '这一镜必须锁定男主深沉声线。',
      voice: '',
      roleName: '男主',
      voiceCast: [
        { id: 'c1', roleName: '男主', voiceId: '8899aabbccddeeff0011223344556677', speed: 1.15, emotion: 'calm' },
      ],
      outDir: tmpDir,
      providerConfig: {
        ttsProtocol: 'fish_audio',
        ttsBaseUrl: 'https://api.fish.audio',
        ttsApiKey: 'test_key_never_real',
        ttsModel: 's1',
      },
      ffmpegInfo: { ok: false },
      fetchImpl: mockFetch,
    });
    assert.ok(fs.existsSync(res.audioPath));
    assert.equal(capturedBody.reference_id, '8899aabbccddeeff0011223344556677');
    assert.equal(capturedBody.prosody?.speed, 1.15);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runInfiniteComposeGen 支持 keep_native 保留原生音轨与 tts_override 覆盖外部配音', async (t) => {
  const ff = ffmpegFinder.detectFfmpeg();
  if (!ff.ok || !ff.ffmpegPath || !ff.ffprobePath) {
    t.skip('当前无 FFmpeg，跳过无限画布音轨合成真测');
    return;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-inf-compose-'));
  try {
    const vidNative = path.join(tmpDir, 'native_vid.mp4');
    const extAudio = path.join(tmpDir, 'ext_tts.wav');
    // 原生视频带 440Hz 2 秒音轨
    execFileSync(ff.ffmpegPath, [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=black:s=320x180:d=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      vidNative,
    ], { stdio: 'ignore', windowsHide: true });
    // 外置 TTS 音轨 880Hz 1 秒（用来验证 -shortest / 音轨覆盖）
    execFileSync(ff.ffmpegPath, [
      '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1',
      '-c:a', 'pcm_s16le',
      extAudio,
    ], { stdio: 'ignore', windowsHide: true });

    const keepRes = await infiniteRunner.runInfiniteComposeGen({
      boardId: 'b1',
      nodeId: 'c_keep',
      videoPaths: [vidNative],
      audioPaths: [extAudio],
      audioMode: 'keep_native',
      outDir: tmpDir,
      ffmpegInfo: ff,
    });
    assert.equal(keepRes.audioModeUsed, 'keep_native');
    assert.equal(keepRes.audioIncluded, true);
    const keepDur = Number.parseFloat(execFileSync(ff.ffprobePath, [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', keepRes.videoPath,
    ], { encoding: 'utf8', windowsHide: true }).trim());
    assert.ok(keepDur >= 1.8, 'keep_native 应保留原 2s 原生音轨而非被 1s 外置配音截短');

    const overrideRes = await infiniteRunner.runInfiniteComposeGen({
      boardId: 'b1',
      nodeId: 'c_override',
      videoPaths: [vidNative],
      audioPaths: [extAudio],
      audioMode: 'tts_override',
      outDir: tmpDir,
      ffmpegInfo: ff,
    });
    assert.equal(overrideRes.audioModeUsed, 'tts_override');
    assert.equal(overrideRes.audioIncluded, true);
    const overDur = Number.parseFloat(execFileSync(ff.ffprobePath, [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', overrideRes.videoPath,
    ], { encoding: 'utf8', windowsHide: true }).trim());
    assert.ok(overDur <= 1.4, 'tts_override 应切换为 1s 外置配音轨并按 shortest 收尾');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
