'use strict';
/**
 * Electron 离屏 HTML 转高清 PNG 渲染辅助器（切片卡 4 · 模块 A）：
 * 1. 严禁使用 data:text/html URL 内联 HTML，彻底避免大体积资源或复杂样式撑爆 URL 限制导致 CSS 乱码图；
 * 2. 统一写入系统临时 .html 文件后以 win.loadFile(tmpHtmlPath) 加载，并在 finally 中安全删除临时文件与销毁窗口。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

function toSizedPng(image, width, height) {
  const size = image.getSize();
  const sized = size.width === width && size.height === height
    ? image
    : image.resize({ width, height, quality: 'best' });
  return sized.toPNG();
}

async function renderHtmlToPngWithWindow(html, outPngPath, width = 1920, height = 1080, deps = {}) {
  const BrowserWindowCtor = deps.BrowserWindow;
  if (!BrowserWindowCtor) {
    throw new Error('缺少 BrowserWindow 构造器，无法执行离屏 PNG 渲染');
  }
  const fsMod = deps.fs || fs;
  const osMod = deps.os || os;
  const pathMod = deps.path || path;
  const waitMs = Number.isFinite(Number(deps.waitMs)) ? Number(deps.waitMs) : 80;

  fsMod.mkdirSync(pathMod.dirname(outPngPath), { recursive: true });
  const tmpDir = deps.tmpDir || osMod.tmpdir();
  fsMod.mkdirSync(tmpDir, { recursive: true });
  const tmpHtmlPath = pathMod.join(
    tmpDir,
    `zaowu-render-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.html`,
  );

  const win = new BrowserWindowCtor({
    show: false,
    width,
    height,
    useContentSize: true,
    backgroundColor: '#1C2331',
    webPreferences: {
      offscreen: true,
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  try {
    fsMod.writeFileSync(tmpHtmlPath, String(html || ''), 'utf8');
    await win.loadFile(tmpHtmlPath);
    if (waitMs > 0) {
      await new Promise((r) => setTimeout(r, waitMs));
    }
    const image = await win.webContents.capturePage();
    fsMod.writeFileSync(outPngPath, toSizedPng(image, width, height));
    return outPngPath;
  } finally {
    try {
      if (fsMod.existsSync(tmpHtmlPath)) fsMod.unlinkSync(tmpHtmlPath);
    } catch {}
    try {
      if (win && typeof win.isDestroyed === 'function' ? !win.isDestroyed() : true) {
        win.destroy?.();
      }
    } catch {}
  }
}

module.exports = {
  toSizedPng,
  renderHtmlToPngWithWindow,
};
