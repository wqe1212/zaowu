'use strict';
/**
 * v0.0.8 双闭环出片链路真机验真（Electron 主进程运行）：
 *   $env:FISH_AUDIO_API_KEY=...; $env:FISH_AUDIO_VOICE_ID=...; npx electron scripts/verify-dual-loop-compose-e2e.cjs
 * 真实渲染 HTML/SVG 动效 + 3D 白模舞台镜头，调用 Fish Audio 免费 TTS，
 * 再用 FFmpeg 合成为带配音与字幕的 1080P 成片。
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const htmlRenderer = require('../electron/services/html-renderer.cjs');
const motionRenderer = require('../electron/services/html-motion-renderer.cjs');
const ffmpegFinder = require('../electron/services/ffmpeg-finder.cjs');
const ffmpegComposer = require('../electron/services/ffmpeg-composer.cjs');
const ttsEngine = require('../electron/services/tts-engine.cjs');

app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

function fail(message) {
  console.error(`[FAIL] ${message}`);
  app.exit(1);
}

function env(name) {
  return String(process.env[name] || '').trim();
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const outDir = path.join(root, 'outputs', 'dual-loop-compose-e2e', new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(outDir, { recursive: true });
  const ff = ffmpegFinder.detectFfmpeg(env('ZAOWU_TEST_FFMPEG_PATH') || '');
  if (!ff?.ok) fail(`未检测到 FFmpeg：${ff?.error || ''}`);
  const apiKey = env('FISH_AUDIO_API_KEY');
  const voiceId = env('FISH_AUDIO_VOICE_ID');
  if (!apiKey || !voiceId) fail('缺少 FISH_AUDIO_API_KEY / FISH_AUDIO_VOICE_ID 环境变量。');
  console.log(`[INFO] outDir=${outDir}`);
  console.log(`[INFO] ffmpeg=${ff.ffmpegPath}`);

  try {
    const ttsPath = path.join(outDir, 'voice-01.mp3');
    const narration = '日常通勤的地铁里，噪音常常盖过音乐。这支新品把降噪做成了一件简单的事。';
    await ttsEngine.callFishAudioTts({
      baseUrl: env('FISH_AUDIO_BASE_URL') || 'https://api.fish.audio',
      apiKey,
      model: env('FISH_AUDIO_MODEL') || 's3-pro-free',
      text: narration,
      voice: voiceId,
      speed: 1,
      outMp3Path: ttsPath,
      abortSignal: AbortSignal.timeout(60000),
    });
    if (!fs.existsSync(ttsPath) || fs.statSync(ttsPath).size < 1024) fail('TTS 音频为空。');
    const voiceDur = await ttsEngine.probeAudioDurationAsync(ff.ffprobePath, ttsPath);
    console.log(`[OK] tts size=${fs.statSync(ttsPath).size}B duration=${Number(voiceDur).toFixed(2)}s`);

    const htmlScene = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;background:#0b0f17;color:#fff;font-family:Segoe UI,sans-serif}
.stage{width:100%;height:100%;display:grid;place-items:center}
.card{text-align:center;padding:40px 56px;border:1px solid rgba(130,200,255,.3);border-radius:26px;background:linear-gradient(150deg,rgba(30,64,96,.7),rgba(8,12,18,.95))}
h1{font-size:46px;margin:0 0 12px}p{color:#a8c9e6;font-size:20px;margin:0}
.bar{position:absolute;left:9%;bottom:9%;width:82%;height:6px;background:rgba(255,255,255,.12);border-radius:99px;overflow:hidden}
.bar span{display:block;height:100%;background:linear-gradient(90deg,#3e92cc,#7ad9ff)}
</style></head><body><div class="stage"><div class="card"><h1>Commute, Quiet.</h1><p>HTML/SVG motion shot</p></div></div>
<div class="bar"><span id="bar"></span></div>
<script>window.__zaowuSeek=function(sec){var p=Math.max(0,Math.min(1,sec/2));document.getElementById('bar').style.width=(p*100)+'%';};</script>
</body></html>`;

    const stageSpec = {
      background: '#0B0F17',
      camera: { distance: 6.2, height: 2.2, orbitDeg: 20, fov: 40, keyframes: [{ t: 0, distance: 6.2, orbitDeg: 20 }, { t: 2, distance: 4.8, orbitDeg: 64 }] },
      primitives: [
        { shape: 'torus', position: [0, 1.55, 0], scale: [1.2, 1.2, 0.7], rotation: [90, 0, 0], material: 'white' },
        { shape: 'cylinder', position: [-1.0, 0.5, 0], scale: [0.6, 0.6, 0.6], material: 'clay' },
        { shape: 'cylinder', position: [1.0, 0.5, 0], scale: [0.6, 0.6, 0.6], material: 'clay' },
        { shape: 'ring', position: [0, 0.12, 0], scale: [1.5, 1.5, 1.5], material: 'accent' },
      ],
      waves: [{ origin: [0, 0.12, 0], count: 3, maxRadius: 2.4 }],
      caption: 'Parametric white-model stage',
    };

    const rendered = await motionRenderer.renderMotionScenes([
      { shotNo: 1, title: 'HTML motion', html: htmlScene, durationSec: 2 },
      { shotNo: 2, title: '3D white model', stageSpec, durationSec: 2 },
    ], {
      outDir,
      width: 1280,
      height: 720,
      fps: 12,
      ffmpegPath: ff.ffmpegPath,
      captureAnimationFrames: (html, opts) => htmlRenderer.captureHtmlAnimationFrames(html, opts, {
        BrowserWindow,
        fs,
        path,
      }).then((r) => r.files),
      buildFallbackHtml: () => htmlScene,
    });
    console.log(`[OK] motion clips=${rendered.clips.length}`);

    const shots = [
      { shotNo: 1, shotType: 'HTML/SVG 动效', durationSec: 2, narration },
      { shotNo: 2, shotType: '3D 白模舞台', durationSec: 2, narration: '' },
    ];
    const voiceTracks = [
      { audioPath: ttsPath, durationSec: voiceDur, engineUsed: 'fish_audio:s3-pro-free' },
      { audioPath: '', durationSec: 0, engineUsed: 'none' },
    ];
    const composed = await ffmpegComposer.composeFilm({
      ffmpegPath: ff.ffmpegPath,
      ffprobePath: ff.ffprobePath,
      projectTitle: 'Dual Loop Compose Verify',
      shots,
      visualFrames: rendered.clips,
      videoClips: rendered.clips,
      voiceTracks,
      endingLine: '安静，从通勤开始。',
      outDir: path.join(outDir, 'film'),
      isVertical: false,
      burnSubtitles: true,
      addTechBgm: true,
      audioMode: 'narration',
      onProgress: (p) => {
        if (p.progressPercent && p.progressPercent % 25 === 0) console.log(`[INFO] ${p.stage} ${p.progressPercent}%`);
      },
    });
    const mp4 = composed.mp4Path;
    if (!fs.existsSync(mp4) || fs.statSync(mp4).size < 102400) fail('成片为空或体积异常。');
    const finalDur = await ffmpegComposer.probeDurationSec(ff.ffprobePath, mp4);
    console.log(`[OK] final mp4 size=${fs.statSync(mp4).size}B duration=${Number(finalDur).toFixed(2)}s vtt=${Boolean(composed.vttText)}`);
    if (!(finalDur >= 3)) fail('成片时长异常。');
    console.log(`[PASS] 双闭环出片链路通过：HTML/SVG 动效 + 3D 白模 + Fish Audio TTS + FFmpeg 1080P 成片`);
    app.exit(0);
  } catch (err) {
    console.error(err);
    fail(String(err?.message || err));
  }
}).catch((err) => fail(String(err?.message || err)));
