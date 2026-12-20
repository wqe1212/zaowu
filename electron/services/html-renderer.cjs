'use strict';
/**
 * Electron 离屏 HTML 渲染辅助器（切片卡 4 · 模块 A + v0.0.8 动效渲染）：
 * 1. 严禁使用 data:text/html URL 内联 HTML，统一写入临时 .html 文件后 loadFile；
 * 2. 动效渲染会先做离线净化（移除外部脚本/图片/字体与网络请求），再注入确定性时间轴；
 * 3. 支持 window.__zaowuSeek(sec) / window.__zaowuSetProgress(p) / window.__setFrameTime(sec) 与 Web Animations API。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_HTML_BYTES = 512 * 1024;
const LOCAL_ASSET_SCHEME = 'zaowu-asset';
const DEFAULT_MIME_MAP = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
};

function isPathInsideRoots(targetPath, allowedRoots = []) {
  const resolvedTarget = path.resolve(String(targetPath || ''));
  return allowedRoots.some((root) => {
    const resolvedRoot = path.resolve(String(root || ''));
    if (!resolvedRoot) return false;
    const rel = path.relative(resolvedRoot, resolvedTarget);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
}

/**
 * 基于 Electron protocol.handle 注册受控只读本地资产协议（zaowu-asset://local/...），
 * 仅允许读取显式白名单目录内的安全扩展名文件，彻底避免关闭 webSecurity。
 */
function registerLocalAssetProtocol(protocol, allowedRoots = [], scheme = LOCAL_ASSET_SCHEME) {
  if (!protocol || typeof protocol.handle !== 'function') {
    return { ok: false, registered: false, scheme, reason: 'protocol.handle 不可用' };
  }
  const safeRoots = (Array.isArray(allowedRoots) ? allowedRoots : [allowedRoots])
    .map((r) => String(r || '').trim())
    .filter(Boolean)
    .map((r) => path.resolve(r));
  try {
    protocol.handle(scheme, (request) => {
      try {
        const parsed = new URL(request.url);
        if (parsed.hostname && parsed.hostname !== 'local') {
          return new Response('Forbidden host', { status: 403 });
        }
        const rawSub = decodeURIComponent(parsed.pathname || '').replace(/^\/+/, '');
        if (!rawSub || rawSub.includes('\0')) {
          return new Response('Bad Request', { status: 400 });
        }
        let targetPath = '';
        // 支持 /<winDrive>/... 或直接匹配白名单根下相对路径
        if (/^[A-Za-z]:\//.test(rawSub)) {
          targetPath = path.resolve(rawSub);
        } else if (/^\/?[A-Za-z]\//.test(rawSub)) {
          targetPath = path.resolve(`${rawSub[0]}:${rawSub.slice(1)}`);
        } else {
          for (const root of safeRoots) {
            const candidate = path.resolve(root, rawSub);
            if (isPathInsideRoots(candidate, [root]) && fs.existsSync(candidate)) {
              targetPath = candidate;
              break;
            }
          }
        }
        if (!targetPath || !isPathInsideRoots(targetPath, safeRoots)) {
          return new Response('Forbidden path', { status: 403 });
        }
        const ext = path.extname(targetPath).toLowerCase();
        const mime = DEFAULT_MIME_MAP[ext];
        if (!mime) {
          return new Response('Unsupported media type', { status: 415 });
        }
        if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
          return new Response('Not Found', { status: 404 });
        }
        const buf = fs.readFileSync(targetPath);
        return new Response(buf, {
          status: 200,
          headers: {
            'Content-Type': mime,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      } catch {
        return new Response('Internal Error', { status: 500 });
      }
    });
    return { ok: true, registered: true, scheme, allowedRoots: safeRoots };
  } catch (err) {
    return { ok: false, registered: false, scheme, reason: String(err?.message || err) };
  }
}

/**
 * 受控内联本地离线脚本注入：只读取白名单目录内已存在的 .js 文件并安全内联到 </head> 前，
 * 避免依赖注释开关或关闭 webSecurity。
 */
function injectTrustedLocalScripts(html, { scriptPaths = [], allowedRoots = [] } = {}) {
  const safeRoots = (Array.isArray(allowedRoots) ? allowedRoots : [allowedRoots])
    .filter(Boolean)
    .map((r) => path.resolve(String(r)));
  const scripts = [];
  for (const rawPath of (Array.isArray(scriptPaths) ? scriptPaths : [])) {
    const resolved = path.resolve(String(rawPath || ''));
    if (!resolved || !fs.existsSync(resolved)) continue;
    if (safeRoots.length > 0 && !isPathInsideRoots(resolved, safeRoots)) continue;
    if (!/\.(js|mjs|cjs)$/i.test(resolved)) continue;
    const code = fs.readFileSync(resolved, 'utf8').replace(/<\/script>/gi, '<\\/script>');
    scripts.push(`<script data-zaowu-trusted-local="1">\n${code}\n</script>`);
  }
  if (scripts.length === 0) return String(html || '');
  const block = scripts.join('\n');
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, `${block}\n</head>`);
  return `${block}\n${html}`;
}

function toSizedPng(image, width, height) {
  const size = image.getSize();
  const sized = size.width === width && size.height === height
    ? image
    : image.resize({ width, height, quality: 'best' });
  return sized.toPNG();
}

function toSizedJpeg(image, width, height, quality = 88) {
  const size = image.getSize();
  const sized = size.width === width && size.height === height
    ? image
    : image.resize({ width, height, quality: 'best' });
  return sized.toJPEG(Math.max(40, Math.min(95, Number(quality) || 88)));
}

/**
 * 离线净化：只允许内联 HTML/CSS/SVG 与 data/blob 资源，彻底移除外部网络依赖。
 * 这一步保证每次渲染可复现，也避免大模型写出的 HTML 在录像时偷偷拉取远程资源。
 */
function sanitizeOfflineHtml(rawHtml) {
  let html = String(rawHtml || '');
  if (!html.trim()) throw new Error('HTML 动效内容为空。');
  if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) {
    throw new Error(`HTML 动效超过 ${Math.round(MAX_HTML_BYTES / 1024)}KB 上限，请精简后再渲染。`);
  }
  html = html.replace(/<meta[^>]+http-equiv\s*=\s*("|')?refresh\1?[^>]*>/gi, '');
  html = html.replace(/<script\b[^>]*\bsrc\s*=\s*("|')https?:\/\/[\s\S]*?<\/script>/gi, '');
  html = html.replace(/<link\b[^>]*\bhref\s*=\s*("|')https?:\/\/[^>]*>/gi, '');
  html = html.replace(/<iframe\b[^>]*\bsrc\s*=\s*("|')https?:\/\/[^>]*>\s*<\/iframe>/gi, '');
  html = html.replace(/<embed\b[^>]*\bsrc\s*=\s*("|')https?:\/\/[^>]*>/gi, '');
  html = html.replace(/(<(?:img|source|video|audio|track)\b[^>]*?)\b(src|href)\s*=\s*("|')https?:\/\/[\s\S]*?\3/gi, '$1$2=""');
  html = html.replace(/@import\s+url\(\s*("|')?https?:\/\/[^)]+\)\s*;?/gi, '');
  html = html.replace(/url\(\s*("|')?https?:\/\/[^)]*\)/gi, 'url(about:blank)');
  return html;
}

function injectOfflineCsp(html, opts = {}) {
  // 安全修复 B6：彻底废除通过 HTML 注释关闭 webSecurity 或开放 file: 脚本权限的做法。
  // 如需加载本地受控只读资产，统一走 zaowu-asset:// 只读协议或显式内联脚本。
  const allowAssetScheme = opts.allowLocalAssetScheme !== false;
  const assetSrc = allowAssetScheme ? ` ${LOCAL_ASSET_SCHEME}:` : '';
  const csp = `default-src 'none'; style-src 'unsafe-inline'${assetSrc}; script-src 'unsafe-inline'${assetSrc}; img-src data: blob:${assetSrc}; media-src data: blob:${assetSrc}; font-src data:${assetSrc}; connect-src 'none'${assetSrc};`;
  const meta = `<meta http-equiv="Content-Security-Policy" content="${csp}">`;
  const stripped = String(html || '').replace(/<!--\s*ZAOWU_LOCAL_THREE\s*-->\s*/g, '');
  if (/<head[^>]*>/i.test(stripped)) return stripped.replace(/<head[^>]*>/i, (m) => `${m}\n${meta}`);
  return `${meta}\n${stripped}`;
}

function injectDeterministicSeek(html, durationSec = 6) {
  const duration = Math.max(0.1, Number(durationSec) || 6);
  const shim = `<script>
(function(){
  var PS_DURATION = ${JSON.stringify(duration)};
  function clamp(p){ return Math.max(0, Math.min(1, Number(p) || 0)); }
  window.__zaowuDuration = PS_DURATION;
  window.__zaowuSeek = window.__zaowuSeek || function(sec){
    var p = clamp((Number(sec) || 0) / PS_DURATION);
    document.documentElement.style.setProperty('--zw-progress', String(p));
    try {
      window.dispatchEvent(new CustomEvent('zaowu:seek', { detail: { sec: Number(sec) || 0, progress: p } }));
    } catch (e) {}
  };
  window.__zaowuSetProgress = window.__zaowuSetProgress || function(p){
    var progress = clamp(p);
    var sec = progress * PS_DURATION;
    document.documentElement.style.setProperty('--zw-progress', String(progress));
    try {
      window.dispatchEvent(new CustomEvent('zaowu:seek', { detail: { sec: sec, progress: progress } }));
    } catch (e) {}
  };
  window.__setFrameTime = window.__setFrameTime || function(sec){
    window.__zaowuSeek(sec);
  };
})();
</script>`;
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${shim}\n</body>`);
  return `${html}\n${shim}`;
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
      webSecurity: true,
      sandbox: true,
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

/**
 * 通用 HTML/SVG 动效逐帧抓取（24fps 默认，确定性 seek）。
 * deps: { BrowserWindow, fs?, os?, path?, settleMs?, onProgress? }
 */
async function captureHtmlAnimationFrames(html, options = {}, deps = {}) {
  const BrowserWindowCtor = deps.BrowserWindow;
  if (!BrowserWindowCtor) {
    throw new Error('缺少 BrowserWindow 构造器，无法渲染 HTML/SVG 动效。');
  }
  const fsMod = deps.fs || fs;
  const pathMod = deps.path || path;
  const width = Math.max(2, Math.round(Number(options.width) || 1920));
  const height = Math.max(2, Math.round(Number(options.height) || 1080));
  const durationSec = Math.max(0.2, Number(options.durationSec) || 4);
  const fps = Math.max(1, Math.min(60, Number(options.fps) || 24));
  const totalFrames = Math.max(2, Math.round(durationSec * fps));
  const outDir = String(options.outDir || fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'zaowu-motion-')));
  const settleMs = Math.max(0, Number(deps.settleMs ?? options.settleMs) || 60);
  const onProgress = typeof deps.onProgress === 'function' ? deps.onProgress : options.onProgress;
  const imageFormat = String(options.imageFormat || deps.imageFormat || 'png').toLowerCase() === 'jpeg' ? 'jpeg' : 'png';
  const jpegQuality = Math.max(40, Math.min(95, Number(options.jpegQuality || deps.jpegQuality) || 88));
  const frameExt = imageFormat === 'jpeg' ? 'jpg' : 'png';

  fsMod.mkdirSync(outDir, { recursive: true });
  const isStageDocument = /__ZAOWU_STAGE_READY|window\.__zaowuSeek/i.test(String(html || ''));
  let preparedHtml = sanitizeOfflineHtml(html);
  if (Array.isArray(deps.trustedScripts) && deps.trustedScripts.length > 0) {
    preparedHtml = injectTrustedLocalScripts(preparedHtml, {
      scriptPaths: deps.trustedScripts,
      allowedRoots: deps.allowedAssetRoots || [],
    });
  }
  preparedHtml = injectOfflineCsp(injectDeterministicSeek(preparedHtml, durationSec), {
    allowLocalAssetScheme: deps.allowLocalAssetScheme !== false,
  });
  const win = new BrowserWindowCtor({
    show: false,
    width,
    height,
    useContentSize: true,
    backgroundColor: '#07090F',
    webPreferences: {
      offscreen: true,
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  try {
    const tmpHtml = pathMod.join(outDir, `_motion-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.html`);
    fsMod.writeFileSync(tmpHtml, preparedHtml, 'utf8');
    await win.loadFile(tmpHtml);
    if (isStageDocument) {
      await win.webContents.executeJavaScript(`new Promise((resolve) => {
        var deadline = Date.now() + 5000;
        (function poll() {
          if (window.__ZAOWU_STAGE_READY || Date.now() > deadline) return resolve(true);
          setTimeout(poll, 30);
        })();
      })`).catch(() => {});
    }
    if (settleMs > 0) await new Promise((r) => setTimeout(r, settleMs));
    // 先把全局动画暂停到 0，避免抓帧时浏览器自行推进时间轴
    await win.webContents.executeJavaScript(`(() => {
      try {
        if (typeof document.getAnimations === 'function') {
          for (const anim of document.getAnimations()) {
            try { anim.pause(); anim.currentTime = 0; } catch (e) {}
          }
        }
      } catch (e) {}
    })()`).catch(() => {});

    const files = [];
    const writeTasks = [];
    let lastProgAt = 0;
    for (let f = 0; f < totalFrames; f++) {
      const sec = Number((f / fps).toFixed(4));
      const ms = Number((sec * 1000).toFixed(2));
      const p = totalFrames > 1 ? Number((f / (totalFrames - 1)).toFixed(6)) : 0;
      await win.webContents.executeJavaScript(`new Promise((resolve) => {
        try { if (typeof window.__zaowuSetProgress === 'function') window.__zaowuSetProgress(${p}); } catch (e) {}
        try { if (typeof window.__zaowuSeek === 'function') window.__zaowuSeek(${sec}); } catch (e) {}
        try { if (typeof window.__setFrameTime === 'function') window.__setFrameTime(${sec}, ${durationSec}); } catch (e) {}
        try {
          if (typeof document.getAnimations === 'function') {
            for (const anim of document.getAnimations()) {
              try {
                if (anim.playState !== 'paused') anim.pause();
                anim.currentTime = ${ms};
              } catch (e) {}
            }
          }
        } catch (e) {}
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve(true));
        else setTimeout(() => resolve(true), 8);
      })`).catch(() => {});
      const image = await win.webContents.capturePage();
      const pngBuf = imageFormat === 'jpeg'
        ? toSizedJpeg(image, width, height, jpegQuality)
        : toSizedPng(image, width, height);
      const outPath = pathMod.join(outDir, `frame-${String(f + 1).padStart(4, '0')}.${frameExt}`);
      files.push(outPath);
      writeTasks.push(fsMod.promises.writeFile(outPath, pngBuf));
      if (typeof onProgress === 'function') {
        const now = Date.now();
        if (f === totalFrames - 1 || f === 0 || now - lastProgAt >= 300) {
          lastProgAt = now;
          const pct = Math.min(96, Math.round(((f + 1) / totalFrames) * 96));
          try {
            onProgress({ stage: 'render_frames', current: f + 1, total: totalFrames, percent: pct });
          } catch {}
        }
      }
      if (writeTasks.length >= 16) await Promise.all(writeTasks.splice(0, writeTasks.length));
    }
    if (writeTasks.length > 0) await Promise.all(writeTasks);
    try { fsMod.unlinkSync(tmpHtml); } catch {}
    return { files, outDir, fps, durationSec, width, height, totalFrames };
  } finally {
    try {
      if (win && typeof win.isDestroyed === 'function' ? !win.isDestroyed() : true) win.destroy?.();
    } catch {}
  }
}

module.exports = {
  MAX_HTML_BYTES,
  LOCAL_ASSET_SCHEME,
  toSizedPng,
  toSizedJpeg,
  isPathInsideRoots,
  registerLocalAssetProtocol,
  injectTrustedLocalScripts,
  sanitizeOfflineHtml,
  injectOfflineCsp,
  injectDeterministicSeek,
  renderHtmlToPngWithWindow,
  captureHtmlAnimationFrames,
};
