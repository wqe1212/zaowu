'use strict';
/**
 * 成品 2：造物核心差异卖点演示总片（9 幕，1080P）。
 *
 * 全部画面来自造物真机实跑产物：桌面端界面截图、模拟投流台真实看板、
 * 成品 1 高光帧、造物原生验收报告。合成链路复用造物自身：
 * HTML/SVG 逐帧动效渲染 + Fish Audio 免费 TTS + FFmpeg 1080P 合成。
 *
 * 用法：
 *   npx electron scripts/compose-stage2-master-demo.cjs --ui-dir=... --deliverables=...
 */
const { app, BrowserWindow, safeStorage, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SHARED = 'C:/Users/yu/OpenBot/Shared/zaowu_demo_20261212';
const MARKET = path.join(SHARED, 'market_pack');
const DELIVERABLES = path.join(SHARED, 'deliverables');
const VAULT_KEY = 'C:/Users/yu/AppData/Roaming/OpenBot/agent-api-keys/.vault/agent-3a9d7ab1-8603-481b-8ad5-28749cbb5da5/FISH_AUDIO_API_KEY';
const FISH_VOICE_ID = 'c2d7c0662fdd41f9a875aaff31f10c76';

const args = {};
for (const token of process.argv.slice(2)) {
  if (!token.startsWith('--')) continue;
  const eq = token.indexOf('=');
  if (eq > 0) args[token.slice(2, eq)] = token.slice(eq + 1);
  else args[token.slice(2)] = true;
}
const uid = String(args['ui-dir'] || '').trim();
const UI_DIR = uid ? path.resolve(uid) : path.join(ROOT, 'outputs', 'stage2-ui');
const OUT = path.join(ROOT, 'outputs', 'stage2-master', new Date().toISOString().replace(/[:.]/g, '-'));

const ttsEngine = require('../electron/services/tts-engine.cjs');
const htmlRenderer = require('../electron/services/html-renderer.cjs');
const motionRenderer = require('../electron/services/html-motion-renderer.cjs');
const ffmpegComposer = require('../electron/services/ffmpeg-composer.cjs');
const ffmpegFinder = require('../electron/services/ffmpeg-finder.cjs');

app.on('window-all-closed', () => {});

function log(msg) {
  try { fs.appendFileSync(path.join(OUT, 'compose.log'), `[${new Date().toISOString()}] ${msg}\n`, 'utf8'); } catch {}
  try { console.log(msg); } catch {}
}
function fail(message) {
  log(`[FAIL] ${message}`);
  app.exit(1);
}
function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }
function readText(p) { return fs.readFileSync(p, 'utf8'); }

function findUi(name, fallbacks = []) {
  const candidates = [name, ...fallbacks];
  for (const item of candidates) {
    if (!item) continue;
    const full = path.isAbsolute(item) ? item : path.join(UI_DIR, item);
    if (fs.existsSync(full)) return full;
  }
  return '';
}

function imgData(filePath, maxWidth = 1600, quality = 80) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  const img = nativeImage.createFromPath(filePath);
  if (img.isEmpty()) return '';
  const size = img.getSize();
  const resized = size.width > maxWidth ? img.resize({ width: maxWidth }) : img;
  const jpeg = resized.toJPEG(quality);
  return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
}

function buildFrameHtml({ index, total, chapter, imageData, focus, motion, images = [], footnote = '演示数据', badge = '造物 ZaoWu · 真机实录', counter = '', miniData = '' }) {
  const focusCss = focus
    ? `left:${focus.x}%;top:${focus.y}%;width:${focus.w}%;height:${focus.h}%;`
    : 'display:none;';
  const gallery = images.length > 0
    ? images.map((src, i) => `<img class="gframe" data-i="${i}" src="${src}" alt="">`).join('')
    : `<img id="shot" src="${imageData}" alt="">`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{width:1920px;height:1080px;overflow:hidden;background:#05070B;color:#fff;
    font-family:"Microsoft YaHei UI","PingFang SC","Segoe UI",sans-serif}
  .bg{position:absolute;inset:0;background:
    radial-gradient(1100px 560px at 18% -4%, rgba(70,140,255,.20), transparent 62%),
    radial-gradient(900px 520px at 92% 104%, rgba(40,210,190,.13), transparent 60%),
    linear-gradient(180deg,#0A0E16 0%,#05070B 100%)}
  .grid{position:absolute;inset:0;opacity:.5;background-image:
    linear-gradient(rgba(255,255,255,.045) 1px,transparent 1px),
    linear-gradient(90deg,rgba(255,255,255,.045) 1px,transparent 1px);
    background-size:64px 64px}
  .hud{position:absolute;left:64px;right:64px;top:40px;display:flex;align-items:center;justify-content:space-between;
    font-size:19px;letter-spacing:.04em;color:rgba(255,255,255,.62);z-index:20}
  .pill{display:inline-flex;align-items:center;gap:12px;padding:9px 20px;border-radius:999px;
    border:1px solid rgba(120,200,255,.28);background:rgba(12,22,36,.72);color:#8FD8FF;
    font-family:Consolas,monospace;font-weight:700}
  .chapter{font-weight:700;color:rgba(255,255,255,.86)}
  .counter{font-family:Consolas,monospace;color:rgba(255,255,255,.45)}
  .frame{position:absolute;left:96px;top:108px;width:1728px;height:730px;border-radius:22px;overflow:hidden;
    border:1px solid rgba(255,255,255,.16);background:#0B0F17;
    box-shadow:0 46px 130px rgba(0,0,0,.62), 0 0 0 1px rgba(90,160,220,.08) inset}
  .frame img{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%) scale(1.02);
    min-width:100%;min-height:100%;width:auto;height:auto;will-change:transform}
  .frame img.gframe{opacity:0;transition:none}
  .focus{position:absolute;${focusCss}border:3px solid rgba(110,220,255,.92);border-radius:14px;
    box-shadow:0 0 0 9999px rgba(3,6,12,.30), 0 0 42px rgba(90,210,255,.35);opacity:0;z-index:6}
  .focus span{position:absolute;left:16px;top:-18px;padding:5px 14px;border-radius:999px;
    background:#6EDCFF;color:#04121A;font-size:15px;font-weight:800;white-space:nowrap}
  .caption{position:absolute;left:96px;right:96px;top:852px;z-index:12;display:flex;align-items:center;justify-content:space-between;gap:24px}
  .chapter-title{font-size:26px;font-weight:800;letter-spacing:-.01em;color:rgba(255,255,255,.92)}
  .chapter-sub{font-size:17px;color:rgba(255,255,255,.50)}
  .badge{position:absolute;right:64px;top:40px;z-index:22;font-size:15px;color:rgba(255,255,255,.5);
    border:1px solid rgba(255,255,255,.14);border-radius:999px;padding:7px 16px;background:rgba(8,12,18,.55)}
  .demoflag{position:absolute;left:64px;bottom:26px;z-index:25;font-size:14px;letter-spacing:.12em;
    color:rgba(255,255,255,.42);font-family:Consolas,monospace}
  .mini{position:absolute;right:116px;bottom:260px;width:380px;height:228px;border-radius:14px;overflow:hidden;
    border:1px solid rgba(255,255,255,.2);box-shadow:0 18px 48px rgba(0,0,0,.55);z-index:14;background:#0B0F17}
  .mini img{width:100%;height:100%;object-fit:cover;display:block}
  .mini b{position:absolute;left:0;top:0;padding:5px 10px;background:rgba(6,10,16,.78);font-size:13px;
    font-family:Consolas,monospace;color:#8FD8FF;letter-spacing:.06em}
  .scan{position:absolute;inset:0;z-index:9;pointer-events:none;
    background:linear-gradient(180deg,transparent 0%,rgba(120,210,255,.06) 48%,transparent 100%);
    transform:translateY(-100%)}
  </style></head><body>
  <div class="bg"></div><div class="grid"></div>
  <div class="hud">
    <span class="pill">SHOT ${String(index + 1).padStart(2, '0')} / ${String(total).padStart(2, '0')} · ${chapter}</span>
    <span class="chapter">造物 · 白盒双闭环</span>
    <span class="counter" id="tc">00:00</span>
  </div>
  <div class="badge">${badge}</div>
  <div class="frame" id="frame">${gallery}<div class="focus" id="focus"><span>${focus?.label || '焦点'}</span></div><div class="scan" id="scan"></div></div>
  ${counter ? `<div class="mini"><b>${counter}</b><img src="${miniData || imageData}" alt=""></div>` : ''}
  <div class="caption">
    <div class="chapter-title">${chapter}</div><div class="chapter-sub">${footnote}</div>
  </div>
  <div class="demoflag">DEMO DATA · 演示数据</div>
<script>
  var MOTION = ${JSON.stringify(motion || 'in')};
  var FOCUS = ${JSON.stringify(Boolean(focus))};
  var GALLERY = ${images.length};
  function ease(x){ return 1 - Math.pow(1 - Math.max(0, Math.min(1, x)), 3); }
  window.__setFrameTime = function(sec, total){
    var dur = Math.max(1, Number(total) || 8);
    var p = Math.max(0, Math.min(1, (Number(sec) || 0) / dur));
    var e = ease(p);
    var scale = 1.03, tx = 0, ty = 0;
    if (MOTION === 'in') { scale = 1.03 + 0.10 * e; }
    else if (MOTION === 'out') { scale = 1.14 - 0.09 * e; }
    else if (MOTION === 'left') { scale = 1.10; tx = 22 - 44 * e; }
    else if (MOTION === 'right') { scale = 1.10; tx = -22 + 44 * e; }
    else if (MOTION === 'up') { scale = 1.10; ty = 26 - 52 * e; }
    else if (MOTION === 'static') { scale = 1.03 + 0.012 * e; }
    var shot = document.getElementById('shot');
    if (shot) shot.style.transform = 'translate(-50%,-50%) translate(' + tx.toFixed(2) + 'px,' + ty.toFixed(2) + 'px) scale(' + scale.toFixed(4) + ')';
    if (GALLERY > 0) {
      var list = document.querySelectorAll('.gframe');
      var idx = Math.min(GALLERY - 1, Math.floor(p * GALLERY));
      for (var i = 0; i < list.length; i++) {
        list[i].style.opacity = i === idx ? '1' : '0';
        list[i].style.transform = 'translate(-50%,-50%) scale(' + (1.02 + 0.03 * e).toFixed(4) + ')';
      }
    }
    if (FOCUS) {
      var f = document.getElementById('focus');
      f.style.opacity = String(ease(Math.min(1, p * 3)) * 0.98);
      f.style.transform = 'scale(' + (1 + 0.012 * e).toFixed(4) + ')';
    }
    var scan = document.getElementById('scan');
    scan.style.transform = 'translateY(' + (-100 + p * 200).toFixed(1) + '%)';
    var tc = document.getElementById('tc');
    var si = Math.floor(sec);
    tc.textContent = String(Math.floor(si / 60)).padStart(2,'0') + ':' + String(si % 60).padStart(2,'0');
  };
  window.__zaowuSeek = window.__setFrameTime;
  window.__setFrameTime(0, 8);
</script>
</body></html>`;
}

function pickKeyframes(ffmpegPath, productMp4, outDir, count, startSec, endSec) {
  if (!ffmpegPath) throw new Error('FFmpeg 不可用，无法抽取成品 1 高光帧。');
  fs.mkdirSync(outDir, { recursive: true });
  const step = (endSec - startSec) / Math.max(1, count - 1);
  const files = [];
  const { execFileSync } = require('child_process');
  for (let i = 0; i < count; i++) {
    const sec = startSec + step * i;
    const out = path.join(outDir, `highlight-${String(i + 1).padStart(2, '0')}.jpg`);
    execFileSync(ffmpegPath, ['-y', '-ss', sec.toFixed(2), '-i', productMp4, '-frames:v', '1', '-vf', 'scale=720:-2', '-q:v', '4', out], { windowsHide: true });
    if (fs.existsSync(out)) files.push(out);
  }
  return files;
}

async function captureFileToPng(filePath, outPath, width = 1600, height = 1000) {
  const win = new BrowserWindow({
    show: false, width, height, useContentSize: true, backgroundColor: '#FFFFFF',
    webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  try {
    await win.loadFile(filePath);
    await new Promise((r) => setTimeout(r, 1200));
    const image = await win.webContents.capturePage();
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, image.toPNG());
    return true;
  } finally {
    try { if (!win.isDestroyed()) win.destroy(); } catch {}
  }
}

app.whenReady().then(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  log(`[INFO] out=${OUT} uiDir=${UI_DIR}`);
  const fishKey = String(process.env.FISH_AUDIO_API_KEY || '').trim()
    || (fs.existsSync(VAULT_KEY) ? readText(VAULT_KEY).trim() : '');
  if (!fishKey) return fail('缺少 FISH_AUDIO_API_KEY。');
  let configuredFfmpeg = '';
  try {
    const cfgPath = path.join(process.env.APPDATA || '', '造物 ZaoWu', 'zaowu-config.json');
    if (fs.existsSync(cfgPath)) configuredFfmpeg = readJson(cfgPath).ffmpegPath || '';
  } catch {}
  const ff = ffmpegFinder.detectFfmpeg(configuredFfmpeg);
  if (!ff?.ok) return fail(`FFmpeg 不可用：${ff?.error || ''}`);

  const productMp4 = path.join(DELIVERABLES, '01_aira_n1_pro_launch_video.mp4');
  if (!fs.existsSync(productMp4)) return fail(`缺少成品 1：${productMp4}`);

  const beforeShot = path.join(DELIVERABLES, 'ad_platform_before.png');
  const afterShot = path.join(DELIVERABLES, 'ad_platform_after.png');
  let reportShot = findUi('acceptance-report.png', [
    path.join(DELIVERABLES, 'delivery_pack', 'unpacked', 'acceptance-report.png'),
  ]);
  if (!reportShot) {
    const reportHtml = path.join(DELIVERABLES, 'delivery_pack', 'unpacked', 'acceptance-report.html');
    if (fs.existsSync(reportHtml)) {
      const target = path.join(UI_DIR, 'acceptance-report.png');
      try {
        await captureFileToPng(reportHtml, target);
        if (fs.existsSync(target)) reportShot = target;
      } catch (err) {
        log(`[WARN] acceptance report capture failed: ${err?.message || err}`);
      }
    }
  }
  const uiWorkbench = findUi('01-workbench.png');
  const uiExpert = findUi('02-expert-canvas.png', ['01-workbench.png']);
  const uiInfinite = findUi('03-infinite-canvas.png', ['02-expert-canvas.png', '01-workbench.png']);
  const uiStage3d = findUi('04-stage3d.png', ['03-infinite-canvas.png']);
  const uiModelHub = findUi('05-model-hub.png', ['01-workbench.png']);
  const uiPalette = findUi('06-command-palette.png', ['01-workbench.png']);

  // 严禁静态图轮播：第 6 幕直接用 FFmpeg 把成品 1 的真实 3D PBR 连续动态视频流无损嵌入总片
  const prodDur = await ffmpegComposer.probeDurationSec(ff.ffprobePath, productMp4);

  const defaults = [
    {
      chapter: '开场破题', image: uiWorkbench, motion: 'in', focus: { x: 26, y: 24, w: 24, h: 46, label: '专家工作流 / 无限画布' },
      vo: '做企业内容，工具太自由也麻烦。画布一开谁都能抽卡，抽完说不清哪版能过，预算倒是先见底了。',
    },
    {
      chapter: '自然对话引导', image: uiWorkbench, motion: 'up', focus: { x: 20, y: 62, w: 60, h: 32, label: '用大白话把活派出去' },
      vo: '所以我让它先别急着画。把竞品差评、产品资料、三条爆款拆解丢进去，用大白话说要什么。',
    },
    {
      chapter: '三源融合与白盒编排', image: uiExpert, motion: 'left', focus: { x: 18, y: 22, w: 62, h: 56, label: '明文 .sop.json 节点接力' },
      vo: '它先把三份材料拆成结构化数据，再排成一条明文工作流。哪个节点吃什么、吐什么，全写在 .sop.json 里。',
    },
    {
      chapter: '同步画布与实时微调', image: uiInfinite, motion: 'out', focus: { x: 28, y: 24, w: 46, h: 52, label: '同一套编排落到画布' },
      vo: '同一套编排同步落到画布上。白模换个机位，时长直接拖，改动实时写回工作流。',
    },
    {
      chapter: '审校卡点与局部打回', image: uiExpert, motion: 'right', focus: { x: 46, y: 56, w: 46, h: 30, label: '将重跑 / 将复用 两列影响面板' },
      vo: '改完先过审校。打回时它先列影响范围：哪几个节点重跑，哪几个复用，不会整套重来。',
    },
    {
      chapter: '纯代码 3D PBR 真实出片', image: uiStage3d, motion: 'static', focus: null, realVideoEmbed: true,
      vo: '这条片子没用任何视频生成模型。全片用纯代码三维物理渲染真实耳机与声学拆解，配音走免费语音节点。',
      footnote: '下方主画面为造物纯代码实时渲染的 3D PBR 真实成片视频流（非轮播、非视频模型）',
      mini: '',
    },
    {
      chapter: '第二轮：拉取模拟投流数据', image: beforeShot, motion: 'in', focus: { x: 22, y: 30, w: 56, h: 36, label: '第 9 秒留存断崖' },
      vo: '发出去，第二轮开始。它连上本地模拟投流台，把流失秒段全拉回来。第九秒那道断崖，一眼看见。',
    },
    {
      chapter: '人工审批与二次投放回写', image: afterShot, motion: 'left', focus: { x: 28, y: 54, w: 48, h: 34, label: '二次投放优化已生效' },
      vo: '看完归因我点通过。预算往通勤人群挪，参数段砍四秒，二投策略当场写回去，看板跟着变。',
    },
    {
      chapter: '收尾与可验收交付包', image: reportShot || uiWorkbench, motion: 'up', focus: null,
      vo: '最后拿到手的是一整包能查的东西：工作流、审校记录、花费报表、校验清单。流程归造物，创意归你。',
    },
  ];

  const scenes = [];
  const voiceTracks = [];
  const shots = [];
  const voiceDir = path.join(OUT, 'voice');
  fs.mkdirSync(voiceDir, { recursive: true });

  for (let i = 0; i < defaults.length; i++) {
    const cfg = defaults[i];
    let imagePath = cfg.image || '';
    if (!imagePath || !fs.existsSync(imagePath)) {
      imagePath = uiWorkbench || beforeShot || '';
    }
    const imageData = imgData(imagePath, 1600, 78);
    if (!imageData) return fail(`第 ${i + 1} 幕缺少可用截图：${imagePath || '(空)'}`);
    const gallery = Array.isArray(cfg.gallery) ? cfg.gallery : [];
    const html = buildFrameHtml({
      index: i,
      total: defaults.length,
      chapter: cfg.chapter,
      imageData,
      focus: cfg.focus,
      motion: cfg.motion,
      images: gallery,
      footnote: cfg.footnote || '演示数据 · 造物真机实跑画面',
      counter: cfg.mini ? '工作流执行记录' : '',
      miniData: cfg.mini ? imgData(cfg.mini, 720, 72) : '',
    });

    const voicePath = path.join(voiceDir, `voice-${String(i + 1).padStart(2, '0')}.mp3`);
    const cachedDir = String(args['voice-cache'] || '').trim();
    const cachedPath = cachedDir ? path.join(path.resolve(cachedDir), `voice-${String(i + 1).padStart(2, '0')}.mp3`) : '';
    if (cachedPath && fs.existsSync(cachedPath) && fs.statSync(cachedPath).size > 2048) {
      fs.copyFileSync(cachedPath, voicePath);
      log(`[TTS] scene ${i + 1}/${defaults.length} reused cache`);
    } else {
      log(`[TTS] scene ${i + 1}/${defaults.length} ...`);
      let lastErr = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          await ttsEngine.callFishAudioTts({
            baseUrl: 'https://api.fish.audio',
            apiKey: fishKey,
            model: 's3-pro-free',
            text: cfg.vo,
            voice: FISH_VOICE_ID,
            speed: 1,
            outMp3Path: voicePath,
            abortSignal: AbortSignal.timeout(60000),
          });
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          log(`[TTS] scene ${i + 1} attempt ${attempt} failed: ${err?.message || err}`);
          await new Promise((r) => setTimeout(r, 1500 * attempt));
        }
      }
      if (lastErr) throw lastErr;
    }
    const voiceDur = await ttsEngine.probeAudioDurationAsync(ff.ffprobePath, voicePath);
    const durationSec = Math.max(5.2, Math.min(16, Number(voiceDur) + 0.55));
    log(`[TTS] scene ${i + 1} duration=${Number(voiceDur).toFixed(2)}s clip=${durationSec.toFixed(2)}s`);
    voiceTracks.push({ audioPath: voicePath, durationSec: Number(voiceDur), engineUsed: 'fish_audio:s3-pro-free', text: cfg.vo });
    shots.push({ shotNo: i + 1, shotType: cfg.chapter, durationSec, narration: cfg.vo, subtitle: cfg.vo });
    scenes.push({ shotNo: i + 1, title: cfg.chapter, html, durationSec });
  }

  log('[RENDER] rendering 24fps motion clips ...');
  const rendered = await motionRenderer.renderMotionScenes(scenes, {
    outDir: path.join(OUT, 'motion'),
    width: 1920,
    height: 1080,
    fps: 20,
    imageFormat: 'jpeg',
    jpegQuality: 90,
    ffmpegPath: ff.ffmpegPath,
    captureAnimationFrames: (html, opts) => htmlRenderer.captureHtmlAnimationFrames(html, opts, { BrowserWindow, fs, path }).then((r) => r.files),
    onProgress: (p) => {
      if (p?.label) log(`[RENDER] ${p.label} ${p.percent || 0}%`);
    },
  });
  log(`[RENDER] clips=${rendered.clips.length}`);

  // 用 FFmpeg 把高逼真 3D 成品 1 的真实动态视频流（截取 3 段核心 3D 实拍：通勤降噪 + 爆炸拆解 + 旗舰展示）无缝嵌入第 6 幕主画框
  {
    const { execFileSync } = require('child_process');
    const clip6 = rendered.clips[5];
    if (clip6 && clip6.path && fs.existsSync(clip6.path)) {
      const targetDur = Number(shots[5]?.durationSec) || 9.0;
      const segDur = Number((targetDur / 3).toFixed(2));
      const s1 = 1.2;
      const s2 = Math.max(4, Math.min(Number(prodDur) - segDur * 2 - 1, Number(prodDur) * 0.42));
      const s3 = Math.max(8, Number(prodDur) - segDur - 1.0);
      const reelPath = path.join(OUT, 'motion', 'product-3d-reel.mp4');
      execFileSync(ff.ffmpegPath, [
        '-y',
        '-ss', s1.toFixed(2), '-t', segDur.toFixed(2), '-i', productMp4,
        '-ss', s2.toFixed(2), '-t', segDur.toFixed(2), '-i', productMp4,
        '-ss', s3.toFixed(2), '-t', segDur.toFixed(2), '-i', productMp4,
        '-filter_complex', '[0:v]scale=1728:730:force_original_aspect_ratio=increase,crop=1728:730,setsar=1,fps=20[v0];[1:v]scale=1728:730:force_original_aspect_ratio=increase,crop=1728:730,setsar=1,fps=20[v1];[2:v]scale=1728:730:force_original_aspect_ratio=increase,crop=1728:730,setsar=1,fps=20[v2];[v0][v1][v2]concat=n=3:v=1:a=0[vout]',
        '-map', '[vout]',
        '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
        reelPath,
      ], { windowsHide: true });

      const embeddedPath = path.join(OUT, 'motion', 'motion-clip-06-real3d.mp4');
      execFileSync(ff.ffmpegPath, [
        '-y',
        '-i', clip6.path,
        '-i', reelPath,
        '-filter_complex', '[0:v][1:v]overlay=96:108:shortest=1[outv]',
        '-map', '[outv]',
        '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
        embeddedPath,
      ], { windowsHide: true });
      clip6.path = embeddedPath;
      log('[EMBED] embedded real 3D PBR product video stream into scene 6 (zero carousel)');
    }
  }

  log('[COMPOSE] FFmpeg 1080P ...');
  const composed = await ffmpegComposer.composeFilm({
    ffmpegPath: ff.ffmpegPath,
    ffprobePath: ff.ffprobePath,
    projectTitle: '造物核心差异卖点演示总片',
    shots,
    visualFrames: rendered.clips,
    videoClips: rendered.clips,
    voiceTracks,
    endingLine: '',
    outDir: path.join(OUT, 'film'),
    isVertical: false,
    burnSubtitles: true,
    addTechBgm: true,
    bgmVolume: 0.14,
    audioMode: 'narration',
    onProgress: (p) => {
      if (p?.progressPercent && p.progressPercent % 20 === 0) log(`[COMPOSE] ${p.stage} ${p.progressPercent}%`);
    },
  });

  const finalMp4 = path.join(DELIVERABLES, '02_zaowu_core_demo_master.mp4');
  fs.copyFileSync(composed.mp4Path, finalMp4);
  if (composed.srtPath && fs.existsSync(composed.srtPath)) {
    fs.copyFileSync(composed.srtPath, path.join(DELIVERABLES, '02_zaowu_core_demo_master.srt'));
  }
  const dur = await ffmpegComposer.probeDurationSec(ff.ffprobePath, finalMp4);
  const summary = {
    ok: true,
    output: finalMp4,
    srt: path.join(DELIVERABLES, '02_zaowu_core_demo_master.srt'),
    durationSec: Number(dur.toFixed(2)),
    width: composed.width,
    height: composed.height,
    scenes: shots.map((s, i) => ({ shotNo: s.shotNo, chapter: s.shotType, durationSec: s.durationSec, voiceSec: voiceTracks[i].durationSec })),
    uiDir: UI_DIR,
    sources: defaults.map((d, i) => ({ scene: i + 1, image: d.image, gallery: d.gallery ? `${d.gallery.length} frames` : '' })),
  };
  fs.writeFileSync(path.join(OUT, 'master-summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  fs.writeFileSync(path.join(SHARED, 'dev_pack', 'master-summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  log(`[DONE] ${finalMp4} duration=${summary.durationSec}s`);
  app.exit(0);
}).catch((err) => fail(String(err?.stack || err?.message || err)));
