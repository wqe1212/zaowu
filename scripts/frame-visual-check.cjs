'use strict';
/**
 * 素材画框 vs 电商第 2 镜右上斜徽章：视觉零遮挡像素级校验（Electron 离屏真实渲染执行）：
 *   electron scripts/frame-visual-check.cjs --out-dir <dir> [--ffmpeg-dir <binDir>] [--orig-frame <png> --asset-frame <png>]
 * 1) 渲染 ecommerce 第 2 镜原始帧与注入单镜素材画框的帧（1920×1080 真实模板渲染，走前景非空 + 字幕净空校验）；
 * 2) 实测 .e-callout（右上斜徽章）与 .shot-asset（素材画框）包围盒：必须不相交、留出 ≥8px 间距、画框底边 ≤ 790；
 * 3) 逐像素比较两帧在徽章包围盒区域（外扩 4px）的 BGRA：差异像素必须为 0（客观证明零遮挡）；
 * 4) 可选：对真实 worker 产出的原始帧与素材帧 PNG 做同一区域逐像素比较，并用 FFmpeg 校验素材帧前景非空。
 * 结果写入 <out-dir>/visual-check.json，校验图保存为 visual-base.png / visual-asset.png。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, BrowserWindow, nativeImage } = require('electron');
const ROOT = path.resolve(__dirname, '..');
const { defaultSceneInputs } = require(path.join(ROOT, 'shared', 'onboarding-scenes.cjs'));
const { buildSceneFrameHtml } = require(path.join(ROOT, 'shared', 'scene-frame-templates.cjs'));
const { renderSceneFrames } = require(path.join(ROOT, 'electron', 'services', 'scene-frame-renderer.cjs'));
const { makeMockShotPng } = require(path.join(ROOT, 'scripts', 'mock-comfyui-server.cjs'));
const { analyzeFramePng } = require(path.join(ROOT, 'scripts', 'check-video-foreground.cjs'));

const args = {};
for (let i = 2; i < process.argv.length; i += 1) {
  const t = process.argv[i];
  if (!t.startsWith('--')) continue;
  const eq = t.indexOf('=');
  if (eq > 0) args[t.slice(2, eq)] = t.slice(eq + 1);
  else if (process.argv[i + 1] !== undefined && !process.argv[i + 1].startsWith('--')) { args[t.slice(2)] = process.argv[i + 1]; i += 1; } else args[t.slice(2)] = true;
}
const OUT_DIR = path.resolve(String(args['out-dir'] || ''));
if (!args['out-dir']) { console.error('用法：electron scripts/frame-visual-check.cjs --out-dir <dir> [--orig-frame <png> --asset-frame <png>] [--ffmpeg-dir <dir>]'); app.exit(2); }
const FF = args['ffmpeg-dir'] ? path.resolve(String(args['ffmpeg-dir'])) : '';
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const round2 = (n) => Math.round(n * 100) / 100;

async function measureSelectors(htmlFile, selectors) {
  const win = new BrowserWindow({
    show: false, width: 1920, height: 1080, useContentSize: true, frame: false, backgroundColor: '#050D1A',
    webPreferences: { offscreen: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false },
  });
  win.setContentSize(1920, 1080);
  try {
    await win.loadFile(htmlFile);
    await win.webContents.executeJavaScript('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    return await win.webContents.executeJavaScript(`(() => {
      const round = (n) => Math.round(n * 100) / 100;
      const out = {};
      for (const sel of ${JSON.stringify(selectors)}) {
        const el = document.querySelector(sel);
        if (!el) { out[sel] = null; continue; }
        const r = el.getBoundingClientRect();
        out[sel] = { top: round(r.top), bottom: round(r.bottom), left: round(r.left), right: round(r.right), width: round(r.width), height: round(r.height) };
      }
      const sa = document.querySelector('.shot-asset');
      out.__assetCss = sa ? { top: getComputedStyle(sa).top, height: getComputedStyle(sa).height, right: getComputedStyle(sa).right, width: getComputedStyle(sa).width } : null;
      return out;
    })()`);
  } finally {
    try { win.destroy(); } catch { /* ignore */ }
  }
}

function regionDiff(aPath, bPath, region) {
  const ia = nativeImage.createFromPath(aPath); const ib = nativeImage.createFromPath(bPath);
  const sa = ia.getSize(); const sb = ib.getSize();
  if (!sa.width || !sa.height || sa.width !== sb.width || sa.height !== sb.height) {
    return { ok: false, error: `图片尺寸不一致或无法读取：${sa.width}x${sa.height} vs ${sb.width}x${sb.height}`, identical: false, diffPixels: -1, checkedPixels: 0, maxChannelDelta: -1 };
  }
  const A = ia.toBitmap(); const B = ib.toBitmap();
  const stride = sa.width * 4;
  const x0 = Math.max(0, region.x0), x1 = Math.min(sa.width, region.x1);
  const y0 = Math.max(0, region.y0), y1 = Math.min(sa.height, region.y1);
  let diff = 0, maxDelta = 0, checked = 0;
  for (let y = y0; y < y1; y += 1) {
    const rowBase = y * stride;
    for (let x = x0; x < x1; x += 1) {
      const i = rowBase + x * 4;
      checked += 1;
      let d = 0;
      for (let c = 0; c < 4; c += 1) { const v = Math.abs(A[i + c] - B[i + c]); if (v > d) d = v; }
      if (d > 0) diff += 1;
      if (d > maxDelta) maxDelta = d;
    }
  }
  return { ok: true, width: sa.width, height: sa.height, checkedPixels: checked, diffPixels: diff, maxChannelDelta: maxDelta, identical: diff === 0 };
}

function fileInfo(p) {
  if (!p || !fs.existsSync(p)) return { exists: false, path: p || '' };
  const b = fs.readFileSync(p);
  return { exists: true, path: p, bytes: b.length, sha256: sha256(b) };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const startedAt = new Date().toISOString();
  const inputs = defaultSceneInputs('ecommerce');
  const sceneId = 'ecommerce';
  const shotNo = 2;
  const assetPng = makeMockShotPng({ shot: shotNo, seed: 2001, width: 640, height: 360 });
  const assetSha = sha256(assetPng);
  const assetInput = { dataUrl: `data:image/png;base64,${assetPng.toString('base64')}`, version: 'visual-v1', sha256: assetSha, label: '视觉校验素材 · visual-v1' };

  const base = await renderSceneFrames({ sceneId, inputs, outDir: OUT_DIR, filePrefix: 'visual', onlyShotNos: [shotNo] });
  const asset = await renderSceneFrames({ sceneId, inputs, outDir: OUT_DIR, filePrefix: 'visual', onlyShotNos: [shotNo], shotAssets: { [shotNo]: assetInput }, fileSuffix: '-asset-visual' });
  const baseFrame = base.frames[0];
  const assetFrame = asset.frames[0];
  const basePng = path.join(OUT_DIR, 'visual-base.png');
  const assetPngOut = path.join(OUT_DIR, 'visual-asset.png');
  fs.copyFileSync(baseFrame.path, basePng);
  fs.copyFileSync(assetFrame.path, assetPngOut);

  // 写两份同源 HTML 用于 DOM 测量（与渲染帧同模板、同输入）
  const baseHtml = path.join(OUT_DIR, 'visual-base.html');
  const assetHtml = path.join(OUT_DIR, 'visual-asset.html');
  fs.writeFileSync(baseHtml, buildSceneFrameHtml(sceneId, inputs, shotNo - 1), 'utf8');
  fs.writeFileSync(assetHtml, buildSceneFrameHtml(sceneId, inputs, shotNo - 1, { shotAsset: assetInput }), 'utf8');
  const mBase = await measureSelectors(baseHtml, ['.e-callout', '.e-pain', '.footbar']);
  const mAsset = await measureSelectors(assetHtml, ['.e-callout', '.e-pain', '.footbar', '.shot-asset']);
  const callout = mAsset['.e-callout'];
  const shotAsset = mAsset['.shot-asset'];
  if (!callout || !shotAsset) throw new Error('未测量到 .e-callout 或 .shot-asset 包围盒');
  const gapPx = round2(shotAsset.top - callout.bottom);
  const noOverlap = shotAsset.top >= callout.bottom && !(shotAsset.left < callout.right && shotAsset.right > callout.left && shotAsset.top < callout.bottom && shotAsset.bottom > callout.top);
  const bottomPx = round2(shotAsset.bottom);
  const bottomOk = bottomPx <= 790;

  const pad = 4;
  const region = {
    x0: Math.floor(callout.left) - pad, x1: Math.ceil(callout.right) + pad,
    y0: Math.floor(callout.top) - pad, y1: Math.ceil(callout.bottom) + pad,
  };
  const regionDiffRendered = regionDiff(basePng, assetPngOut, region);
  const calloutUnchangedBaseVsAsset = regionDiff(basePng, assetPngOut, {
    x0: Math.floor(callout.left), x1: Math.ceil(callout.right), y0: Math.floor(callout.top), y1: Math.ceil(callout.bottom),
  });

  let realFrames = null;
  const origFrame = args['orig-frame'] ? path.resolve(String(args['orig-frame'])) : '';
  const realAssetFrame = args['asset-frame'] ? path.resolve(String(args['asset-frame'])) : '';
  if (origFrame && realAssetFrame && fs.existsSync(origFrame) && fs.existsSync(realAssetFrame)) {
    const realRegionDiff = regionDiff(origFrame, realAssetFrame, region);
    const origInfo = fileInfo(origFrame); const assetInfo = fileInfo(realAssetFrame);
    let origForeground = null; let assetForeground = null;
    if (FF) {
      origForeground = analyzeFramePng(origFrame, { ffmpegDir: FF });
      assetForeground = analyzeFramePng(realAssetFrame, { ffmpegDir: FF });
    }
    realFrames = {
      origFrame: origInfo, assetFrame: assetInfo, sameCalloutRegion: realRegionDiff,
      origForeground: origForeground ? { ok: origForeground.ok, lumaStd: origForeground.lumaStd, colorBuckets: origForeground.colorBuckets } : null,
      assetForeground: assetForeground ? { ok: assetForeground.ok, lumaStd: assetForeground.lumaStd, colorBuckets: assetForeground.colorBuckets } : null,
    };
  }

  const foregroundOk = Boolean(baseFrame.foreground && baseFrame.foreground.ok === true && assetFrame.foreground && assetFrame.foreground.ok === true);
  const realFramesOk = !realFrames || (realFrames.sameCalloutRegion.identical === true && (!FF || (realFrames.origForeground.ok === true && realFrames.assetForeground.ok === true)));
  const checks = {
    calloutMeasured: Boolean(callout), shotAssetMeasured: Boolean(shotAsset), noOverlap, gapAtLeast8px: gapPx >= 8, bottomLeq790: bottomOk,
    calloutRegionIdenticalRendered: regionDiffRendered.identical === true, calloutExactBoxIdentical: calloutUnchangedBaseVsAsset.identical === true,
    renderedForegroundOk: foregroundOk, realFramesOk,
  };
  const ok = Object.values(checks).every(Boolean);
  const result = {
    ok, sceneId, shotNo, startedAt, finishedAt: new Date().toISOString(), ffmpegDir: FF,
    inputs,
    checks,
    geometry: { callout, ePain: mAsset['.e-pain'], shotAsset, shotAssetCss: mAsset.__assetCss, gapPx, noOverlap, bottomPx, bottomLeq790: bottomOk, footer: mAsset['.footbar'] },
    calloutRegion: { ...region, pad, rect: { left: callout.left, top: callout.top, right: callout.right, bottom: callout.bottom } },
    calloutRegionDiff: regionDiffRendered,
    calloutExactBoxDiff: calloutUnchangedBaseVsAsset,
    renderedFrames: {
      base: { path: basePng, bytes: baseFrame.bytes, sha256: baseFrame.sha256, foreground: baseFrame.foreground, foregroundAttempts: baseFrame.foregroundAttempts, maxFgBottom: baseFrame.maxFgBottom, footer: baseFrame.footer },
      asset: { path: assetPngOut, bytes: assetFrame.bytes, sha256: assetFrame.sha256, foreground: assetFrame.foreground, foregroundAttempts: assetFrame.foregroundAttempts, maxFgBottom: assetFrame.maxFgBottom, footer: assetFrame.footer },
    },
    assetInput: { version: assetInput.version, sha256: assetSha, pngBytes: assetPng.length },
    realFrames,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'visual-check.json'), JSON.stringify(result, null, 2) + '\n', 'utf8');
  console.log('FRAME_VISUAL_CHECK ' + JSON.stringify({ ok, checks, gapPx, bottomPx, calloutRegionDiff: regionDiffRendered.diffPixels, realFramesRegionDiff: realFrames ? realFrames.sameCalloutRegion.diffPixels : null }));
  app.exit(ok ? 0 : 2);
}

app.on('window-all-closed', () => { /* 由脚本末尾 app.exit 结束进程 */ });
app.whenReady().then(() => {
  main().catch((err) => {
    console.error('FRAME_VISUAL_CHECK_ERROR', err && err.stack ? err.stack : err);
    try { fs.writeFileSync(path.join(OUT_DIR, 'visual-check-error.txt'), String(err && err.stack ? err.stack : err) + '\n', 'utf8'); } catch { /* ignore */ }
    app.exit(1);
  });
});
