'use strict';
/**
 * v0.0.8 动效渲染真机验真脚本（Electron 主进程运行，非单测）：
 *   npx electron scripts/verify-motion-e2e.cjs
 * 真实创建离屏 BrowserWindow，渲染一段 HTML/SVG 动效与一段通用 3D 白模舞台，
 * 经 FFmpeg 编码为 MP4，并用 ffprobe 校验时长。
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const htmlRenderer = require('../electron/services/html-renderer.cjs');
const motionRenderer = require('../electron/services/html-motion-renderer.cjs');
const stageRenderer = require('../electron/services/stage3d-renderer.cjs');
const ffmpegFinder = require('../electron/services/ffmpeg-finder.cjs');

app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

function fail(message) {
  console.error(`[FAIL] ${message}`);
  app.exit(1);
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const outDir = path.join(root, 'outputs', 'motion-e2e', new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(outDir, { recursive: true });
  const ff = ffmpegFinder.detectFfmpeg(process.env.ZAOWU_TEST_FFMPEG_PATH || '');
  if (!ff?.ok) fail(`未检测到 FFmpeg：${ff?.error || ''}`);
  console.log(`[INFO] ffmpeg=${ff.ffmpegPath}`);
  console.log(`[INFO] outDir=${outDir}`);

  const htmlScene = `<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#0b0f17;font-family:Segoe UI,sans-serif}
.wrap{position:relative;width:100%;height:100%;display:grid;place-items:center;color:#fff}
.card{padding:36px 48px;border:1px solid rgba(140,200,255,.35);border-radius:24px;background:linear-gradient(160deg,rgba(30,60,90,.65),rgba(8,12,18,.9));box-shadow:0 30px 80px rgba(0,0,0,.5)}
h1{margin:0 0 10px;font-size:42px;letter-spacing:.02em}
p{margin:0;color:#9fc4e4;font-size:18px}
.bar{position:absolute;left:8%;bottom:10%;height:6px;width:84%;background:rgba(255,255,255,.12);border-radius:99px;overflow:hidden}
.bar span{display:block;height:100%;width:0;background:linear-gradient(90deg,#3d8fca,#7ad9ff)}
</style></head><body>
<div class="wrap"><div class="card"><h1>HTML/SVG Motion</h1><p>deterministic 24fps frame capture</p></div>
<div class="bar"><span id="bar"></span></div></div>
<script>
window.__zaowuSeek = function(sec){
  var p = Math.max(0, Math.min(1, sec / 2));
  document.getElementById('bar').style.width = (p*100) + '%';
  document.querySelector('.card').style.transform = 'translateY(' + (1-p)*10 + 'px) scale(' + (0.96+p*0.04) + ')';
};
</script></body></html>`;

  const stageSpec = {
    background: '#0B0F17',
    camera: { distance: 6, height: 2.2, orbitDeg: 18, fov: 40, keyframes: [{ t: 0, distance: 6, orbitDeg: 18 }, { t: 2, distance: 4.6, orbitDeg: 60 }] },
    primitives: [
      { shape: 'torus', position: [0, 1.5, 0], scale: [1.2, 1.2, 0.7], rotation: [90, 0, 0], material: 'white' },
      { shape: 'cylinder', position: [-1.0, 0.5, 0], scale: [0.6, 0.6, 0.6], material: 'clay' },
      { shape: 'cylinder', position: [1.0, 0.5, 0], scale: [0.6, 0.6, 0.6], material: 'clay' },
      { shape: 'ring', position: [0, 0.12, 0], scale: [1.5, 1.5, 1.5], material: 'accent' },
    ],
    waves: [{ origin: [0, 0.12, 0], count: 3, maxRadius: 2.4 }],
  };

  const deps = {
    captureAnimationFrames: (html, opts) => htmlRenderer.captureHtmlAnimationFrames(html, opts, {
      BrowserWindow,
      fs,
      path,
      onProgress: (p) => {
        if (p.percent % 25 === 0) console.log(`[INFO] frames ${p.current}/${p.total}`);
      },
    }).then((r) => r.files),
    ffmpegPath: ff.ffmpegPath,
    onProgress: (p) => console.log(`[INFO] ${p.label || p.stage} ${p.percent}%`),
  };

  try {
    const htmlResult = await motionRenderer.renderMotionScenes([
      { shotNo: 1, title: 'HTML motion', html: htmlScene, durationSec: 2 },
      { shotNo: 2, title: '3D white model', stageSpec, durationSec: 2 },
    ], {
      ...deps,
      outDir,
      width: 640,
      height: 360,
      fps: 12,
      keepFrames: false,
    });
    if (htmlResult.clips.length !== 2) fail(`期望 2 个镜头，实际 ${htmlResult.clips.length}`);
    for (const clip of htmlResult.clips) {
      if (!fs.existsSync(clip.path) || fs.statSync(clip.path).size < 2048) fail(`镜头为空：${clip.path}`);
      const dur = await require('../electron/services/ffmpeg-composer.cjs').probeDurationSec(ff.ffprobePath, clip.path);
      console.log(`[OK] clip=${path.basename(clip.path)} size=${fs.statSync(clip.path).size}B duration=${Number(dur).toFixed(2)}s source=${clip.source}`);
      if (!(dur >= 1.2)) fail(`镜头时长异常：${dur}`);
    }
    if (!stageRenderer.buildStageSceneHtml(stageSpec, { width: 640, height: 360 }).includes('__zaowuSeek')) {
      fail('3D 舞台未注入确定性 seek 接口');
    }
    console.log(`[PASS] HTML/SVG 动效与 3D 白模舞台真机渲染通过，输出目录：${outDir}`);
    app.exit(0);
  } catch (err) {
    console.error(err);
    fail(String(err?.message || err));
  }
}).catch((err) => fail(String(err?.message || err)));
