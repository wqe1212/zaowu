'use strict';
/**
 * 生成离线沙盒的内置商业分镜视觉帧（1920x1080 PNG，12 张：旧版暖橙 v1 6 张 + 新版深蓝金 v2 6 张）。
 *
 * 用法：
 *   npx electron scripts/generate-sandbox-frames.cjs
 *   npx electron scripts/generate-sandbox-frames.cjs --variant=v2 --shot=3   # 仅重出单张调试
 *
 * 实现：scripts/sandbox-frames-art.cjs 生成内联 HTML/CSS/SVG 美术源，
 * Electron 离屏窗口加载后由 Chromium 渲染系统字体并抓取 1920x1080 PNG。
 * 不联网、不加载外部图片、不依赖第三方图像库；仅用于离线演示样板数据。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow } = require('electron');
const { buildFrameHtml, W, H } = require('./sandbox-frames-art.cjs');

const OUT_DIR = path.resolve(__dirname, '../electron/assets/sandbox');

function parseArgs(argv) {
  const opts = { variants: ['v1', 'v2'], shots: [0, 1, 2, 3, 4, 5] };
  for (const arg of argv) {
    const mV = /^--variant=(v1|v2)$/.exec(arg);
    if (mV) opts.variants = [mV[1]];
    const mS = /^--shot=([1-6])$/.exec(arg);
    if (mS) opts.shots = [Number(mS[1]) - 1];
  }
  return opts;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function renderOne(variant, idx, tmpDir) {
  const s = String(idx + 1).padStart(2, '0');
  const name = `frame-${variant}-${s}.png`;
  const html = buildFrameHtml(variant, idx);
  const tmpHtml = path.join(tmpDir, `zaowu-sandbox-${variant}-${s}-${process.pid}.html`);
  fs.writeFileSync(tmpHtml, html, 'utf8');
  const win = new BrowserWindow({
    show: false,
    width: W,
    height: H,
    useContentSize: true,
    frame: false,
    backgroundColor: variant === 'v2' ? '#050D1A' : '#FCF3E6',
    webPreferences: {
      offscreen: true,
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
      webSecurity: true,
    },
  });
  try {
    let loaded = false;
    for (let attempt = 0; attempt < 4 && !loaded; attempt += 1) {
      try {
        await win.loadFile(tmpHtml);
        loaded = true;
      } catch (loadErr) {
        if (attempt === 3) throw loadErr;
        await sleep(350 + attempt * 350);
      }
    }
    // 等系统字体就绪并完成两帧绘制，确保中文字形与滤镜全部落位。
    await win.webContents.executeJavaScript(`new Promise((resolve) => {
      var done = false;
      function finish() { if (!done) { done = true; resolve(true); } }
      try {
        Promise.resolve(document.fonts && document.fonts.ready).then(function () {
          var n = 0;
          function tick() { n += 1; if (n >= 3) finish(); else requestAnimationFrame(tick); }
          requestAnimationFrame(tick);
        }).catch(finish);
      } catch (e) { finish(); }
      setTimeout(finish, 2500);
    })`).catch(() => {});
    await sleep(180);
    let image = await win.webContents.capturePage();
    const size = image.getSize();
    if (size.width !== W || size.height !== H) {
      image = image.resize({ width: W, height: H, quality: 'best' });
    }
    const buf = image.toPNG();
    const outPath = path.join(OUT_DIR, name);
    fs.writeFileSync(outPath, buf);
    console.log(`${name}  ${buf.length} bytes  (${size.width}x${size.height}${size.width === W && size.height === H ? '' : ' -> resized'})`);
    return outPath;
  } finally {
    try { fs.unlinkSync(tmpHtml); } catch {}
    try { win.destroy(); } catch {}
  }
}

async function main() {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('force-device-scale-factor', '1');
  // 每张图渲染完会销毁离屏窗口；批量生成期间禁止“窗口全关即退出”打断后续帧。
  app.on('window-all-closed', () => {});
  const opts = parseArgs(process.argv.slice(2));
  await app.whenReady();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-sandbox-frames-'));
  const t0 = Date.now();
  try {
    for (const variant of opts.variants) {
      for (const idx of opts.shots) {
        await renderOne(variant, idx, tmpDir);
        await sleep(180);
      }
    }
    console.log(`done in ${Date.now() - t0} ms -> ${OUT_DIR}`);
    app.quit();
  } catch (err) {
    console.error('sandbox frames generation failed:', err && err.stack ? err.stack : err);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    app.exit(1);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

main();
