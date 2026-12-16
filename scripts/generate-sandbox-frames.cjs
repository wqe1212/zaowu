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
const crypto = require('crypto');
const { app, BrowserWindow } = require('electron');
const art = require('./sandbox-frames-art.cjs');
const { buildFrameHtml, W, H, SUBTITLE_SAFE_TOP, SUBTITLE_BURN_BAND, FOOTER_BOTTOM } = art;

const OUT_DIR = path.resolve(__dirname, '../electron/assets/sandbox');
const SAFE_ZONES_FILE = path.join(OUT_DIR, 'frame-safe-zones.json');
// 内框线位于 y=37（顶部）与 y=1043（底部，frame inset 28px + 内线 inset 9px），页脚不得贴穿内框。
const FRAME_INNER_BOTTOM = H - 37;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function assertSafeLayout(name, measurement) {
  const problems = [];
  if (!measurement.footer) {
    problems.push('缺少页脚测量');
  } else {
    const f = measurement.footer;
    if (f.top < SUBTITLE_BURN_BAND[1] + 0.5) problems.push(`页脚顶 ${f.top} 进入字幕带（应 ≥ ${SUBTITLE_BURN_BAND[1]}）`);
    if (f.bottom > FRAME_INNER_BOTTOM + 0.5) problems.push(`页脚底 ${f.bottom} 压到内框线 ${FRAME_INNER_BOTTOM}`);
    if (f.top < 1000) problems.push(`页脚未贴底（顶 ${f.top}，应 ≥ 1000）`);
  }
  if (!measurement.items || measurement.items.length < 1) problems.push('缺少前景元素测量');
  for (const item of measurement.items || []) {
    if (item.bottom > SUBTITLE_SAFE_TOP + 0.05) {
      problems.push(`${item.role}(${item.cls || item.tag}) 底边 ${item.bottom}px 超过字幕安全净空上限 ${SUBTITLE_SAFE_TOP}px`);
    }
  }
  if (problems.length) {
    throw new Error(`分镜帧 ${name} 底部烧录字幕安全净空校验失败：${problems.join('；')}`);
  }
}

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
    // 实测前景文字与核心主体容器的视觉底边（含 transform 缩放），确保成片两行烧录字幕不会压字。
    const measurement = await win.webContents.executeJavaScript(`(() => {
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
      const foot = document.querySelector('[data-footer]');
      const fr = foot ? foot.getBoundingClientRect() : null;
      return {
        items,
        footer: fr ? { top: round(fr.top), bottom: round(fr.bottom), left: round(fr.left), right: round(fr.right) } : null,
        viewport: { w: window.innerWidth, h: window.innerHeight },
      };
    })()`);
    assertSafeLayout(name, measurement);
    let image = await win.webContents.capturePage();
    const size = image.getSize();
    if (size.width !== W || size.height !== H) {
      image = image.resize({ width: W, height: H, quality: 'best' });
    }
    const buf = image.toPNG();
    const outPath = path.join(OUT_DIR, name);
    fs.writeFileSync(outPath, buf);
    const maxFgBottom = Math.max(...measurement.items.map((it) => it.bottom));
    console.log(`${name}  ${buf.length} bytes  (${size.width}x${size.height}${size.width === W && size.height === H ? '' : ' -> resized'})  maxFgBottom=${maxFgBottom} safeTop=${SUBTITLE_SAFE_TOP}  footerTop=${measurement.footer.top}`);
    return {
      name, variant, idx, outPath, bytes: buf.length,
      htmlSha256: sha256(Buffer.from(html, 'utf8')),
      pngSha256: sha256(buf),
      maxFgBottom, footer: measurement.footer, items: measurement.items,
    };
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
    const results = [];
    for (const variant of opts.variants) {
      for (const idx of opts.shots) {
        results.push(await renderOne(variant, idx, tmpDir));
        await sleep(180);
      }
    }
    const fullSet = opts.variants.length === 2 && opts.shots.length === 6 && results.length === 12;
    if (fullSet) {
      const report = {
        generatedBy: 'scripts/generate-sandbox-frames.cjs',
        generatedAt: new Date().toISOString(),
        width: W,
        height: H,
        subtitleSafeTopPx: SUBTITLE_SAFE_TOP,
        subtitleBurnBandPx: SUBTITLE_BURN_BAND,
        footerBottomPx: FOOTER_BOTTOM,
        frameInnerBottomPx: FRAME_INNER_BOTTOM,
        summary: {
          frames: results.length,
          maxFgBottomPx: Math.max(...results.map((r) => r.maxFgBottom)),
          minFooterTopPx: Math.min(...results.map((r) => r.footer.top)),
          maxFooterBottomPx: Math.max(...results.map((r) => r.footer.bottom)),
        },
        frames: results.map((r) => ({
          name: r.name, variant: r.variant, shot: r.idx + 1, bytes: r.bytes,
          htmlSha256: r.htmlSha256, pngSha256: r.pngSha256,
          maxFgBottom: r.maxFgBottom, footer: r.footer, items: r.items,
        })),
      };
      fs.writeFileSync(SAFE_ZONES_FILE, JSON.stringify(report, null, 2) + '\n', 'utf8');
      console.log(`safe zones report -> ${SAFE_ZONES_FILE}  summary=${JSON.stringify(report.summary)}`);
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
