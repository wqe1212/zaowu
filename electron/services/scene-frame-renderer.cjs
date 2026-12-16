'use strict';
/**
 * 造物动态分镜帧离屏渲染器（Electron 主进程）：
 * - 复用隐藏 offscreen BrowserWindow（3 个并行 worker），把 shared/scene-frame-templates.cjs 的 HTML 渲染成 1920×1080 图片；
 * - 抓图前实测 [data-subtitle-fg] 前景底边（必须 ≤ 790px）与页脚位置（top ≥ 958、bottom ≤ 1043），超限立即抛错；
 * - 抓图前强制重绘并等待字体/双帧/合成器刷新；抓图后对前景区（y=80..790）做像素级「前景非空」校验，
 *   偶发空白/丢前景自动重试（最多 3 次），连续空白直接抛 FRAME_FOREGROUND_EMPTY，绝不写空帧（高负载竞态根治）；
 * - 供 sandbox-service.quickCompose / redoShot 调用；也供 scripts/scene-assets-tool.cjs 生成封面与预览帧。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { buildSceneFrameHtml } = require('../../shared/scene-frame-templates.cjs');
const { captureStableFrame, validateForegroundImage } = require('../../shared/frame-foreground-check.cjs');

const W = 1920;
const H = 1080;
const MAX_FG_BOTTOM = 790;
const FOOTER_MIN_TOP = 958;
const FRAME_INNER_BOTTOM = H - 37;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function getElectron() {
  try {
    // eslint-disable-next-line global-require
    const electron = require('electron');
    if (electron && electron.app && electron.BrowserWindow) return electron;
  } catch { /* not in electron */ }
  const err = new Error('当前不在造物 Electron 主进程环境，无法离屏渲染动态分镜帧。');
  err.code = 'ELECTRON_REQUIRED';
  throw err;
}

const MEASURE_SCRIPT = `(() => {
  const round = (n) => Math.round(n * 100) / 100;
  const items = Array.from(document.querySelectorAll('[data-subtitle-fg]')).map((el) => {
    const r = el.getBoundingClientRect();
    return {
      role: el.getAttribute('data-subtitle-fg'),
      tag: el.tagName.toLowerCase(),
      cls: typeof el.className === 'string' ? el.className : '',
      top: round(r.top), bottom: round(r.bottom), left: round(r.left), right: round(r.right),
    };
  });
  const foot = document.querySelector('[data-footer]') || document.querySelector('.footbar');
  const fr = foot ? foot.getBoundingClientRect() : null;
  return {
    items,
    footer: fr ? { top: round(fr.top), bottom: round(fr.bottom), left: round(fr.left), right: round(fr.right) } : null,
    viewport: { w: window.innerWidth, h: window.innerHeight },
  };
})()`;

function validateLayout(htmlSha, measurement) {
  const problems = [];
  if (!measurement || !Array.isArray(measurement.items) || measurement.items.length < 1) problems.push('缺少前景元素测量');
  if (!measurement || !measurement.footer) problems.push('缺少页脚测量');
  if (measurement && measurement.viewport && (measurement.viewport.w !== W || measurement.viewport.h !== H)) {
    problems.push(`画布尺寸异常 ${measurement.viewport.w}x${measurement.viewport.h}`);
  }
  if (measurement && measurement.footer) {
    const f = measurement.footer;
    if (f.top < FOOTER_MIN_TOP) problems.push(`页脚顶 ${f.top}px 进入字幕带（须 ≥ ${FOOTER_MIN_TOP}px）`);
    if (f.bottom > FRAME_INNER_BOTTOM + 0.5) problems.push(`页脚底 ${f.bottom}px 压到内框线 ${FRAME_INNER_BOTTOM}px`);
  }
  for (const item of (measurement && measurement.items) || []) {
    if (item.bottom > MAX_FG_BOTTOM + 0.05) {
      problems.push(`${item.role}(${item.cls || item.tag}) 底边 ${item.bottom}px 超过字幕安全净空上限 ${MAX_FG_BOTTOM}px`);
    }
  }
  if (problems.length) {
    const err = new Error(`动态分镜帧字幕安全净空校验失败（html ${htmlSha.slice(0, 10)}）：${problems.join('；')}`);
    err.code = 'FRAME_SAFE_ZONE_VIOLATION';
    err.details = problems;
    throw err;
  }
  return Math.max(...measurement.items.map((it) => it.bottom));
}

/**
 * 等待页面字体就绪、强制布局并跨过两帧 rAF（+ 额外延迟），同时触发 webContents 重绘失效，
 * 给离屏合成器足够时间把前景文字/SVG 真正刷上画面（高负载下 capturePage 抢跑会截到纯背景）。
 */
async function settlePaint(win, extraMs = 0) {
  const extra = Math.max(0, Number(extraMs) || 0);
  try { win.webContents.invalidate(); } catch { /* ignore */ }
  try {
    await win.webContents.executeJavaScript(`new Promise((resolve) => {
      var done = false;
      function finish() { if (!done) { done = true; resolve(true); } }
      function afterLayout() {
        try { void document.documentElement.offsetHeight; void document.body.offsetHeight; void document.documentElement.getBoundingClientRect(); } catch (e) {}
        requestAnimationFrame(function () { requestAnimationFrame(function () { setTimeout(finish, ${extra}); }); });
      }
      function waitImages(cb) {
        var imgs = Array.from(document.images || []);
        if (!imgs.length) { cb(); return; }
        Promise.all(imgs.map(function (img) {
          if (img.complete && img.naturalWidth > 0) return Promise.resolve();
          return new Promise(function (res) {
            var settled = false;
            var ok = function () { if (!settled) { settled = true; res(true); } };
            img.addEventListener('load', ok, { once: true });
            img.addEventListener('error', ok, { once: true });
            setTimeout(ok, 1500);
          });
        })).then(cb, cb);
      }
      try {
        var readyFonts = (document.fonts && document.fonts.ready) ? document.fonts.ready : Promise.resolve();
        readyFonts.then(function () { waitImages(afterLayout); }, function () { waitImages(afterLayout); });
      } catch (e) { waitImages(afterLayout); }
      setTimeout(finish, 3500);
    })`);
  } catch { await sleep(160 + extra); }
}

async function runWorker({ BrowserWindow }, workerId, taskList, tmpDir, results, opts) {
  if (!taskList.length) return;
  const win = new BrowserWindow({
    show: false,
    width: W,
    height: H,
    useContentSize: true,
    frame: false,
    backgroundColor: '#050D1A',
    webPreferences: {
      offscreen: true,
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
      webSecurity: true,
    },
  });
  win.setContentSize(W, H);
  try {
    for (const task of taskList) {
      const { job, index } = task;
      const debugName = job.debugName || `frame-${index + 1}`;
      const tmpHtml = path.join(tmpDir, `w${workerId}-job-${index + 1}.html`);
      fs.writeFileSync(tmpHtml, job.html, 'utf8');
      let loaded = false;
      let lastErr = null;
      for (let attempt = 0; attempt < 3 && !loaded; attempt += 1) {
        try {
          await win.loadFile(tmpHtml);
          loaded = true;
        } catch (e) {
          lastErr = e;
          await sleep(200 + attempt * 250);
        }
      }
      if (!loaded) throw lastErr || new Error(`加载分镜帧 HTML 失败：${debugName}`);
      await settlePaint(win, 60);
      const htmlSha256 = sha256(Buffer.from(job.html, 'utf8'));
      const checkForeground = job.verifySafe !== false;
      let layout = null;
      let maxFgBottom = null;
      const measureAndValidate = async () => {
        layout = await win.webContents.executeJavaScript(MEASURE_SCRIPT);
        maxFgBottom = null;
        if (job.verifySafe !== false) {
          maxFgBottom = validateLayout(htmlSha256, layout);
        }
        return { layout, maxFgBottom };
      };
      await measureAndValidate();
      // 抓图后前景非空校验 + 自动重试（最多 3 次）：第 1 次失败→invalidate 后等重绘；第 2 次失败→整页重载再等字体/双帧
      const stable = await captureStableFrame({
        maxAttempts: 3,
        capture: async () => {
          let img = await win.webContents.capturePage();
          const sz = img.getSize();
          if (sz.width !== W || sz.height !== H) img = img.resize({ width: W, height: H, quality: 'best' });
          return img;
        },
        evaluate: (img, attempt) => {
          if (!checkForeground) return { ok: true, skipped: true, lumaStd: null, colorBuckets: null };
          const ev = validateForegroundImage(img);
          if (!ev.ok) {
            console.error(`[scene-frame-renderer] 前景非空校验未通过（${debugName} attempt ${attempt}）：lumaStd=${ev.lumaStd} buckets=${ev.colorBuckets}，准备重试`);
          }
          return ev;
        },
        onRetry: async (failedAttempt) => {
          if (failedAttempt >= 2) {
            await win.loadFile(tmpHtml);
            await settlePaint(win, 140);
            await measureAndValidate();
          } else {
            await settlePaint(win, 200);
          }
        },
      });
      const foreground = stable.foreground || null;
      let image = stable.image;
      let outBuf;
      const targetW = Number(job.width) || W;
      const targetH = Number(job.height) || H;
      if (targetW !== W || targetH !== H) {
        const resized = image.resize({ width: targetW, height: targetH, quality: 'best' });
        outBuf = (job.format === 'jpeg') ? resized.toJPEG(Number(job.quality) || 84) : resized.toPNG();
      } else {
        outBuf = (job.format === 'jpeg') ? image.toJPEG(Number(job.quality) || 88) : image.toPNG();
      }
      fs.mkdirSync(path.dirname(job.outPath), { recursive: true });
      fs.writeFileSync(job.outPath, outBuf);
      results[index] = {
        ok: true,
        debugName,
        outPath: job.outPath,
        bytes: outBuf.length,
        sha256: sha256(outBuf),
        width: targetW,
        height: targetH,
        htmlSha256,
        maxFgBottom,
        footer: layout.footer,
        items: layout.items,
        foreground,
        foregroundAttempts: stable.attempts,
        meta: job.meta || null,
      };
    }
  } finally {
    try { win.destroy(); } catch { /* ignore */ }
  }
}

/**
 * 批量渲染 HTML -> 图片。每个 job: { html, outPath, width?, height?, format?('png'|'jpeg'), quality?, verifySafe?, debugName?, meta? }
 * 默认 3 个离屏窗口并行（opts.concurrency 可覆盖；单张时为 1）。结果顺序与 jobs 一致。
 */
async function renderHtmlJobs(jobs, opts = {}) {
  if (!Array.isArray(jobs) || !jobs.length) return { ok: true, results: [], elapsedMs: 0 };
  const { app, BrowserWindow } = getElectron();
  if (!app || !app.isReady || !app.isReady()) {
    const err = new Error('Electron app 尚未就绪，无法渲染动态分镜帧。');
    err.code = 'ELECTRON_NOT_READY';
    throw err;
  }
  const t0 = Date.now();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-scene-frame-'));
  const concurrency = Math.max(1, Math.min(Number(opts.concurrency) || 3, jobs.length));
  const results = new Array(jobs.length);
  const buckets = Array.from({ length: concurrency }, () => []);
  jobs.forEach((job, index) => buckets[index % concurrency].push({ job, index }));
  try {
    await Promise.all(buckets.map((list, wid) => runWorker({ BrowserWindow }, wid, list, tmpDir, results, opts)));
    return { ok: true, results, elapsedMs: Date.now() - t0 };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/**
 * 渲染某动态场景的 6 张（或 onlyShotNos 指定的）1080P 分镜 PNG。
 * outDir 内文件命名 scene-<sceneId>-shot-0X.png；onlyShotNos 只重渲染指定镜，其余文件保持不动。
 * shotAssets：`{ [shotNo]: { dataUrl, version, sha256, label } }` 只为指定镜注入单镜素材画框（回灌主片用）；
 * fileSuffix：可选输出文件名后缀（如 `-asset-v2`），让回灌帧与原始动态帧分开存放，原始帧不被覆盖。
 */
async function renderSceneFrames({ sceneId, inputs = {}, outDir, onlyShotNos = null, filePrefix = '', shotAssets = {}, fileSuffix = '' } = {}) {
  if (!outDir) throw new Error('renderSceneFrames 缺少 outDir');
  const wanted = Array.isArray(onlyShotNos) && onlyShotNos.length
    ? onlyShotNos.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 1 && n <= 6)
    : [1, 2, 3, 4, 5, 6];
  const shots = wanted.length ? Array.from(new Set(wanted)).sort((a, b) => a - b) : [1, 2, 3, 4, 5, 6];
  const prefix = filePrefix || `scene-${sceneId}`;
  const suffix = String(fileSuffix || '').replace(/[^A-Za-z0-9._-]/g, '');
  const assets = shotAssets && typeof shotAssets === 'object' ? shotAssets : {};
  const jobs = shots.map((shotNo) => {
    const asset = assets[shotNo] || assets[String(shotNo)] || null;
    return {
      html: buildSceneFrameHtml(sceneId, inputs, shotNo - 1, asset ? { shotAsset: asset } : {}),
      outPath: path.join(outDir, `${prefix}-shot-${String(shotNo).padStart(2, '0')}${suffix}.png`),
      width: W,
      height: H,
      format: 'png',
      verifySafe: true,
      debugName: `${sceneId}-shot-${shotNo}${suffix}`,
      meta: { sceneId, shotNo, assetVersion: asset ? String(asset.version || '') : '' },
    };
  });
  const r = await renderHtmlJobs(jobs);
  const frames = r.results.map((row) => {
    const asset = assets[row.meta.shotNo] || assets[String(row.meta.shotNo)] || null;
    return {
      shotNo: row.meta.shotNo,
      path: row.outPath,
      bytes: row.bytes,
      sha256: row.sha256,
      width: row.width,
      height: row.height,
      htmlSha256: row.htmlSha256,
      maxFgBottom: row.maxFgBottom,
      footer: row.footer,
      items: row.items,
      foreground: row.foreground || null,
      foregroundAttempts: row.foregroundAttempts || 1,
      sceneId,
      asset: asset ? { version: String(asset.version || ''), sha256: String(asset.sha256 || ''), label: String(asset.label || '') } : null,
    };
  });
  return { ok: true, sceneId, frames, elapsedMs: r.elapsedMs };
}

module.exports = {
  W,
  H,
  MAX_FG_BOTTOM,
  FOOTER_MIN_TOP,
  validateLayout,
  settlePaint,
  validateForegroundImage,
  captureStableFrame,
  renderHtmlJobs,
  renderSceneFrames,
};
