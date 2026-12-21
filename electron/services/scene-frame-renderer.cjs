'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { BrowserWindow } = require('electron');
const { toSizedPng, toSizedJpeg, injectOfflineCsp } = require('./html-renderer.cjs');
const { buildSceneFrameHtml } = require('../../shared/scene-frame-templates.cjs');
const { captureStableFrame, validateForegroundImage } = require('../../shared/frame-foreground-check.cjs');

const hash = value => createHash('sha256').update(value).digest('hex');

async function renderHtmlJobs(jobs) {
  const start = Date.now();
  const results = [];
  const win = new BrowserWindow({ show: false, frame: false, useContentSize: true, width: 1920, height: 1080,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  try {
    for (const { html, outPath, width, height, format, quality, meta, verifySafe } of jobs) {
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(injectOfflineCsp(html)));
      const items = await win.webContents.executeJavaScript(`(async () => {
        await document.fonts.ready;
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        return Array.from(document.querySelectorAll('[data-zw-node]'), el => {
          const { top, bottom } = el.getBoundingClientRect();
          return { role: el.dataset.zwNode, cls: el.className, top, bottom, overflow: el.scrollHeight > el.clientHeight + 1 };
        });
      })()`);
      const footer = items.find(item => item.role === 'footbar');
      const maxFgBottom = Math.max(...items.filter(item => item !== footer).map(item => item.bottom));
      if (verifySafe && (!footer || maxFgBottom > 790 || footer.bottom > 1080 || items.some(i => i.overflow))) {
        throw new Error('分镜越界 ' + JSON.stringify({ meta, items }));
      }
      const { image, foreground, attempts } = await captureStableFrame({
        capture: () => win.webContents.capturePage(), evaluate: validateForegroundImage,
      });
      const bytes = format === 'jpeg' ? toSizedJpeg(image, width, height, quality) : toSizedPng(image, width, height);
      await fs.mkdir(path.dirname(outPath), { recursive: true });
      await fs.writeFile(outPath, bytes);
      results.push({ meta, width, height, foregroundAttempts: attempts, outPath, path: outPath, items, footer, maxFgBottom, foreground,
        bytes: bytes.length, sha256: hash(bytes), htmlSha256: hash(html) });
    }
    return { results, elapsedMs: Date.now() - start };
  } finally {
    win.destroy();
  }
}

async function renderSceneFrames({ sceneId, inputs, outDir, filePrefix, onlyShotNos, shotAssets = {}, fileSuffix = '' }) {
  const jobs = onlyShotNos.map(shotNo => ({
    meta: { sceneId, shotNo }, width: 1920, height: 1080, verifySafe: true,
    html: buildSceneFrameHtml(sceneId, inputs, shotNo - 1, { shotAsset: shotAssets[shotNo] }),
    outPath: path.join(outDir, filePrefix + '-' + shotNo + fileSuffix + '.png'),
  }));
  const { results } = await renderHtmlJobs(jobs);
  return { frames: results };
}

module.exports = { renderSceneFrames, renderHtmlJobs };
