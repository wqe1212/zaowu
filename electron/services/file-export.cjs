'use strict';
/**
 * 通用媒体与文本产物安全导出服务（另存为到本地）。
 * 约束：
 * - 复用 U205 mediaAllowlist 目录白名单与防符号链接逃逸校验；
 * - 拒绝 UNC 网络路径与可执行/脚本类扩展名；
 * - 默认定位到系统「下载」目录，按卡片标题生成合法文件名；
 * - 源与目标解析为同一文件时安全跳过拷贝，防止自覆盖破坏；
 * - 支持 data: URI 解码落盘与受控 http/https 拉取，均做类型嗅探、体积上限与原子落盘。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { once } = require('events');
const outputPaths = require('./output-paths.cjs');

const EXECUTABLE_EXT_RE = /\.(exe|com|scr|pif|msi|msp|bat|cmd|ps1|py|pyw|vbs|vbe|js|jse|wsf|wsh|hta|lnk|url|reg|cpl|jar|dll)$/i;
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg'];
const VIDEO_EXTS = ['mp4', 'mov', 'webm', 'mkv', 'avi'];
const AUDIO_EXTS = ['mp3', 'wav', 'ogg', 'm4a'];
const TEXT_EXTS = ['md', 'txt', 'json', 'srt', 'vtt', 'csv', 'html'];
const DOC_EXTS = ['pdf'];

const ALL_MEDIA_EXTS = [...IMAGE_EXTS, ...VIDEO_EXTS, ...AUDIO_EXTS, ...DOC_EXTS];
const KNOWN_BINARY_EXTS = new Set(ALL_MEDIA_EXTS);

const MIME_TO_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/x-matroska': 'mkv',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/vtt': 'vtt',
  'text/csv': 'csv',
  'application/json': 'json',
};

const MAX_DATA_URI_BYTES = 64 * 1024 * 1024;
const MAX_REMOTE_BYTES = 512 * 1024 * 1024;
const MAX_TEXT_BYTES = 20 * 1024 * 1024;
const REMOTE_TIMEOUT_MS = 20000;
const REMOTE_MAX_REDIRECTS = 3;
const REMOTE_PROBE_BYTES = 64 * 1024;

function sanitizeDownloadFilename(rawName, fallback = 'zaowu-export') {
  const base = String(rawName || '')
    .replace(/[\\/:*?"<>|\x00-\x1f]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .slice(0, 64)
    .trim();
  if (!base || WINDOWS_RESERVED_RE.test(base)) {
    return fallback;
  }
  return base;
}

function normalizeExt(rawExt, fallbackExt = '') {
  const clean = String(rawExt || '').trim().toLowerCase().replace(/^\.+/, '');
  if (!clean || !/^[a-z0-9]{1,8}$/.test(clean)) return fallbackExt;
  return '.' + clean;
}

function buildSuggestedFilename(suggestedName, extWithDot, fallbackBase = 'zaowu-export') {
  const safeBase = sanitizeDownloadFilename(suggestedName, fallbackBase);
  const ext = normalizeExt(extWithDot, '');
  if (!ext) return safeBase;
  if (safeBase.toLowerCase().endsWith(ext)) return safeBase;
  return safeBase + ext;
}

function buildSaveFilters(extWithDot, isEn = false) {
  const ext = String(extWithDot || '').replace(/^\.+/, '').toLowerCase();
  const allFilter = { name: isEn ? 'All Files' : '全部文件', extensions: ['*'] };
  if (IMAGE_EXTS.includes(ext)) {
    return [
      { name: isEn ? 'Image Files' : '图片文件', extensions: [ext, ...IMAGE_EXTS.filter((e) => e !== ext)] },
      allFilter,
    ];
  }
  if (VIDEO_EXTS.includes(ext)) {
    return [
      { name: isEn ? 'Video Files' : '视频文件', extensions: [ext, ...VIDEO_EXTS.filter((e) => e !== ext)] },
      allFilter,
    ];
  }
  if (AUDIO_EXTS.includes(ext)) {
    return [
      { name: isEn ? 'Audio Files' : '音频文件', extensions: [ext, ...AUDIO_EXTS.filter((e) => e !== ext)] },
      allFilter,
    ];
  }
  if (TEXT_EXTS.includes(ext)) {
    return [
      { name: isEn ? 'Document / Text Files' : '文档与文本文件', extensions: [ext, ...TEXT_EXTS.filter((e) => e !== ext)] },
      allFilter,
    ];
  }
  if (DOC_EXTS.includes(ext)) {
    return [
      { name: isEn ? 'PDF Document' : 'PDF 文档', extensions: [ext] },
      allFilter,
    ];
  }
  if (ext) {
    return [
      { name: ext.toUpperCase() + (isEn ? ' File' : ' 文件'), extensions: [ext] },
      allFilter,
    ];
  }
  return [allFilter];
}

function getDefaultDownloadsDir(app) {
  const override = String(process.env.ZAOWU_DOWNLOAD_DIR || '').trim();
  if (override && path.isAbsolute(override)) {
    try {
      fs.mkdirSync(override, { recursive: true });
      return override;
    } catch {}
  }
  const candidates = ['downloads', 'desktop', 'documents'];
  if (app && typeof app.getPath === 'function') {
    for (const key of candidates) {
      try {
        const dir = app.getPath(key);
        if (dir && fs.existsSync(dir)) return dir;
      } catch {}
    }
  }
  return process.cwd();
}

function extGroupFor(ext) {
  const clean = String(ext || '').replace(/^\.+/, '').toLowerCase();
  if (IMAGE_EXTS.includes(clean)) return IMAGE_EXTS;
  if (VIDEO_EXTS.includes(clean)) return VIDEO_EXTS;
  if (AUDIO_EXTS.includes(clean)) return AUDIO_EXTS;
  if (TEXT_EXTS.includes(clean)) return TEXT_EXTS;
  if (DOC_EXTS.includes(clean)) return DOC_EXTS;
  return null;
}

/**
 * 目标路径只接受用户通过系统保存框确认的绝对路径；这里再做一次扩展名与脚本拦截，
 * 防止把图片字节写成 .exe，或用户漏写扩展名后失去文件类型。
 */
function resolveSafeDestination(destPath, expectedExt, isEn = false) {
  const resolved = String(destPath || '').trim();
  if (!resolved) {
    return { ok: false, error: isEn ? 'Missing destination path.' : '缺少目标保存路径。' };
  }
  const abs = path.resolve(resolved);
  if (outputPaths.isUncNetworkPath(abs)) {
    return { ok: false, error: isEn ? 'Cannot save to a network UNC path.' : '不支持直接保存到网络共享路径。' };
  }
  if (EXECUTABLE_EXT_RE.test(abs)) {
    return { ok: false, error: isEn ? 'Executable or script file names are not allowed.' : '出于安全策略，不能保存为可执行文件或脚本扩展名。' };
  }
  const baseExt = normalizeExt(expectedExt, '').replace(/^\./, '');
  const currentExt = path.extname(abs).toLowerCase().replace(/^\./, '');
  if (!baseExt) return { ok: true, filePath: abs };
  if (!currentExt) return { ok: true, filePath: abs + '.' + baseExt };
  const group = extGroupFor(baseExt);
  if (group && !group.includes(currentExt)) {
    return { ok: true, filePath: abs + '.' + baseExt };
  }
  return { ok: true, filePath: abs };
}

function validateSourceFileForExport({ filePath, mediaAllowlist, syncBaseMediaRoots, isEn = false }) {
  const clean = String(filePath || '').trim();
  if (!clean || clean.includes('\0')) {
    return { ok: false, error: isEn ? 'Missing source file path.' : '缺少源文件路径。' };
  }
  if (outputPaths.isUncNetworkPath(clean)) {
    return { ok: false, error: isEn ? 'Network paths are not allowed.' : '出于安全策略，不支持导出网络共享路径文件。' };
  }
  if (!path.isAbsolute(clean)) {
    return { ok: false, error: isEn ? 'Source path must be an absolute path.' : '源文件路径必须为本机绝对路径。' };
  }
  if (EXECUTABLE_EXT_RE.test(clean)) {
    return { ok: false, error: isEn ? 'Executable or script files cannot be exported.' : '出于安全策略，不支持导出可执行文件或脚本。' };
  }
  const resolved = path.resolve(clean);
  if (typeof syncBaseMediaRoots === 'function') {
    try { syncBaseMediaRoots(); } catch {}
  }
  if (mediaAllowlist && typeof mediaAllowlist.isAllowedMediaPath === 'function') {
    if (!mediaAllowlist.isAllowedMediaPath(resolved)) {
      return { ok: false, error: isEn ? 'File is outside allowed workspace directories.' : '仅允许下载造物产物目录或已导入素材目录中的文件。' };
    }
  }
  let realPath = '';
  let stat = null;
  try {
    if (!fs.existsSync(resolved)) {
      return { ok: false, error: isEn ? 'Source file does not exist or was moved.' : '源文件不存在或已被移动。' };
    }
    realPath = fs.realpathSync(resolved);
    stat = fs.statSync(realPath);
  } catch {
    return { ok: false, error: isEn ? 'Unable to read source file.' : '无法读取源文件，请检查文件权限。' };
  }
  if (!stat.isFile()) {
    return { ok: false, error: isEn ? 'Source path is not a file.' : '源路径不是有效文件。' };
  }
  if (EXECUTABLE_EXT_RE.test(realPath)) {
    return { ok: false, error: isEn ? 'Executable or script files cannot be exported.' : '出于安全策略，不支持导出可执行文件或脚本。' };
  }
  return {
    ok: true,
    realPath,
    ext: path.extname(realPath).toLowerCase(),
    sizeBytes: stat.size,
  };
}

function isSamePhysicalFile(a, b) {
  try {
    const ra = fs.existsSync(a) ? fs.realpathSync(a) : path.resolve(a);
    const rb = fs.existsSync(b) ? fs.realpathSync(b) : path.resolve(b);
    return process.platform === 'win32'
      ? ra.toLowerCase() === rb.toLowerCase()
      : ra === rb;
  } catch {
    return false;
  }
}

function detectBinaryExtension(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 2) return '';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 6) {
    const gif = buf.toString('ascii', 0, 6);
    if (gif === 'GIF87a' || gif === 'GIF89a') return 'gif';
  }
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF') {
    const riff = buf.toString('ascii', 8, 12);
    if (riff === 'WEBP') return 'webp';
    if (riff === 'WAVE') return 'wav';
  }
  if (buf.length >= 4 && buf.toString('ascii', 0, 4) === 'OggS') return 'ogg';
  if (buf.length >= 4 && buf.toString('ascii', 0, 4) === '%PDF') return 'pdf';
  if (buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp') return 'mp4';
  if (buf.length >= 4 && buf.readUInt32BE(0) === 0x1a45dfa3) return 'webm';
  if (buf.length >= 4 && buf.toString('ascii', 0, 4) === 'ID3') return 'mp3';
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'mp3';
  const head = buf.subarray(0, 512).toString('utf8').replace(/^\uFEFF/, '').trim().toLowerCase();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'svg';
  return '';
}

function isCompatibleMediaExt(expectedExt, detectedExt) {
  const expected = String(expectedExt || '').replace(/^\./, '').toLowerCase();
  const detected = String(detectedExt || '').toLowerCase();
  if (!detected) return false;
  if (expected === detected) return true;
  if (expected === 'jpeg' && detected === 'jpg') return true;
  if (expected === 'jpg' && detected === 'jpg') return true;
  if (expected === 'mov' && detected === 'mp4') return true;
  if (expected === 'm4a' && detected === 'mp4') return true;
  if (expected === 'mkv' && detected === 'webm') return true;
  return false;
}

function decodeDataUrl(dataUrl, isEn = false) {
  const raw = String(dataUrl || '');
  if (!/^data:/i.test(raw)) {
    return { ok: false, error: isEn ? 'Invalid data URI.' : '无效的 data URI。' };
  }
  if (raw.length > MAX_DATA_URI_BYTES * 1.4 + 4096) {
    return { ok: false, error: isEn ? 'Embedded media is too large to export.' : '内嵌媒体体积过大，无法导出。' };
  }
  const match = /^data:([^,]*),([\s\S]*)$/i.exec(raw);
  if (!match) {
    return { ok: false, error: isEn ? 'Malformed data URI.' : 'data URI 格式不完整。' };
  }
  const metaParts = String(match[1] || '').split(';').map((s) => s.trim());
  const mime = String(metaParts[0] || '').toLowerCase();
  const isBase64 = metaParts.some((p) => p.toLowerCase() === 'base64');
  if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mime) || !MIME_TO_EXT[mime]) {
    return { ok: false, error: isEn ? 'Unsupported embedded media type.' : '不支持的内嵌媒体类型。' };
  }
  let buffer;
  try {
    if (isBase64) {
      const payload = String(match[2] || '').replace(/\s+/g, '');
      if (!payload || !/^[A-Za-z0-9+/]*={0,2}$/.test(payload) || payload.length % 4 !== 0) {
        return { ok: false, error: isEn ? 'Corrupted base64 payload.' : '内嵌 base64 数据已损坏。' };
      }
      buffer = Buffer.from(payload, 'base64');
    } else {
      buffer = Buffer.from(decodeURIComponent(String(match[2] || '')), 'utf8');
    }
  } catch {
    return { ok: false, error: isEn ? 'Unable to decode embedded media.' : '无法解码内嵌媒体数据。' };
  }
  if (!buffer.length) {
    return { ok: false, error: isEn ? 'Embedded media is empty.' : '内嵌媒体数据为空。' };
  }
  if (buffer.length > MAX_DATA_URI_BYTES) {
    return { ok: false, error: isEn ? 'Embedded media exceeds the 64 MB export limit.' : '内嵌媒体超过 64 MB 导出上限。' };
  }
  const expectedExt = MIME_TO_EXT[mime];
  const detected = detectBinaryExtension(buffer);
  if (KNOWN_BINARY_EXTS.has(expectedExt) && !isCompatibleMediaExt(expectedExt, detected)) {
    return { ok: false, error: isEn ? 'Embedded media content does not match its declared type.' : '内嵌媒体内容与声明的文件类型不符，已阻止导出。' };
  }
  return { ok: true, buffer, ext: '.' + expectedExt, mime };
}

function isBlockedRemoteHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === '0.0.0.0' || host === '::' || host === '169.254.169.254' || host === 'metadata.google.internal') return true;
  return false;
}

function normalizeRemoteUrl(rawUrl, isEn = false) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    return { ok: false, error: isEn ? 'Invalid remote URL.' : '远程下载地址无效。' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: isEn ? 'Only http/https links can be downloaded.' : '仅支持 http/https 链接下载。' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: isEn ? 'URLs with embedded credentials are not allowed.' : '出于安全策略，不支持带账号密码的下载链接。' };
  }
  if (isBlockedRemoteHost(parsed.hostname)) {
    return { ok: false, error: isEn ? 'This remote host is blocked.' : '该远程主机地址已被安全策略阻止。' };
  }
  return { ok: true, url: parsed.toString() };
}

function basenameFromUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const base = decodeURIComponent(path.basename(parsed.pathname || '')).trim();
    return base ? path.basename(base, path.extname(base)) : '';
  } catch {
    return '';
  }
}

function sha256File(filePath) {
  return new Promise((resolve) => {
    try {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(filePath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('error', () => resolve(''));
      stream.on('end', () => resolve(hash.digest('hex')));
    } catch {
      resolve('');
    }
  });
}

function writeBufferAtomic(destPath, buffer) {
  const partPath = `${destPath}.part-${process.pid}-${Date.now()}`;
  try {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.writeFileSync(partPath, buffer);
    try {
      fs.renameSync(partPath, destPath);
    } catch {
      try { fs.rmSync(destPath, { force: true }); } catch {}
      fs.renameSync(partPath, destPath);
    }
  } catch (err) {
    try { fs.rmSync(partPath, { force: true }); } catch {}
    throw err;
  }
}

async function writeStreamAtomic(destPath, headBuffer, reader, maxBytes, isEn = false) {
  const partPath = `${destPath}.part-${process.pid}-${Date.now()}`;
  const out = fs.createWriteStream(partPath);
  let total = 0;
  const writeChunk = async (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error(isEn ? 'Remote file exceeds the download size limit.' : '远程文件超过下载体积上限。');
    }
    if (!out.write(buf)) await once(out, 'drain');
  };
  try {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    if (headBuffer && headBuffer.length) await writeChunk(headBuffer);
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) await writeChunk(value);
    }
    await new Promise((resolve, reject) => {
      out.end((err) => (err ? reject(err) : resolve()));
    });
    try {
      fs.renameSync(partPath, destPath);
    } catch {
      try { fs.rmSync(destPath, { force: true }); } catch {}
      fs.renameSync(partPath, destPath);
    }
    return total;
  } catch (err) {
    try { out.destroy(); } catch {}
    try { fs.rmSync(partPath, { force: true }); } catch {}
    throw err;
  }
}

async function openRemoteStream(remoteUrl, { fetchImpl, isEn = false }) {
  let current = remoteUrl;
  for (let hop = 0; hop <= REMOTE_MAX_REDIRECTS; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REMOTE_TIMEOUT_MS);
    let res;
    try {
      res = await fetchImpl(current, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'User-Agent': 'ZaoWu/0.0.1 (+https://github.com/wqe1212/zaowu)' },
      });
    } catch (err) {
      clearTimeout(timer);
      return { ok: false, error: isEn ? 'Network request failed: ' + (err?.message || 'timeout') : '网络请求失败：' + (err?.message || '连接超时') };
    }
    clearTimeout(timer);

    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get('location') || '';
      try { await res.body?.cancel?.(); } catch {}
      if (!location) {
        return { ok: false, error: isEn ? 'Remote redirect is missing a target.' : '远程重定向缺少目标地址。' };
      }
      const nextRaw = new URL(location, current).toString();
      const checked = normalizeRemoteUrl(nextRaw, isEn);
      if (!checked.ok) return checked;
      current = checked.url;
      continue;
    }
    if (!res.ok) {
      try { await res.body?.cancel?.(); } catch {}
      return { ok: false, error: (isEn ? 'Remote server returned HTTP ' : '远程服务器返回 HTTP ') + res.status };
    }
    const contentLength = Number(res.headers.get('content-length') || 0);
    if (contentLength > MAX_REMOTE_BYTES) {
      try { await res.body?.cancel?.(); } catch {}
      return { ok: false, error: isEn ? 'Remote file exceeds the download size limit.' : '远程文件超过下载体积上限。' };
    }
    const contentType = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const reader = res.body?.getReader ? res.body.getReader() : null;
    if (!reader) {
      return { ok: false, error: isEn ? 'Remote response has no readable body.' : '远程响应没有可读取的文件内容。' };
    }
    const chunks = [];
    let headLength = 0;
    while (headLength < REMOTE_PROBE_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const buf = Buffer.from(value);
        chunks.push(buf);
        headLength += buf.length;
      }
    }
    const head = Buffer.concat(chunks);
    if (!head.length) {
      try { await reader.cancel(); } catch {}
      return { ok: false, error: isEn ? 'Remote file is empty.' : '远程文件内容为空。' };
    }
    return { ok: true, reader, head, contentType, finalUrl: current };
  }
  return { ok: false, error: isEn ? 'Too many remote redirects.' : '远程重定向次数过多。' };
}

function pickRemoteExt(contentType, remoteUrl, head) {
  const detected = detectBinaryExtension(head);
  if (detected) return { ext: '.' + detected, detected };
  const mimeExt = MIME_TO_EXT[contentType] || '';
  if (mimeExt) return { ext: '.' + mimeExt, detected: '' };
  const urlExt = path.extname(new URL(remoteUrl).pathname || '').toLowerCase().replace(/^\./, '');
  if (urlExt && /^[a-z0-9]{1,8}$/.test(urlExt)) return { ext: '.' + urlExt, detected: '' };
  return { ext: '.bin', detected: '' };
}

async function askSaveDestination({ dialog, win, downloadsDir, suggestedName, ext, isEn, textMode = false }) {
  const fallbackBase = textMode ? 'zaowu-note' : 'zaowu-media';
  const fileName = buildSuggestedFilename(suggestedName, ext, fallbackBase);
  const res = await dialog.showSaveDialog(win, {
    title: isEn
      ? (textMode ? 'Export Text As' : 'Download and Save As')
      : (textMode ? '导出文本到本地' : '下载并保存到本地'),
    defaultPath: path.join(downloadsDir, fileName),
    filters: buildSaveFilters(ext, isEn),
  });
  if (!res || res.canceled || !res.filePath) return { canceled: true };
  return { canceled: false, filePath: res.filePath };
}

async function finalizeExport(destPath, sizeBytes) {
  const hash = await sha256File(destPath);
  return {
    ok: true,
    canceled: false,
    filePath: destPath,
    fileName: path.basename(destPath),
    sizeBytes,
    sha256: hash,
  };
}

async function exportLocalFile({ payload, checked, dialog, app, getMainWindow, isEn }) {
  const downloadsDir = getDefaultDownloadsDir(app);
  const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
  const fallbackBase = path.basename(checked.realPath, checked.ext) || 'zaowu-media';
  const picked = await askSaveDestination({
    dialog,
    win,
    downloadsDir,
    suggestedName: payload.suggestedName || fallbackBase,
    ext: checked.ext,
    isEn,
  });
  if (picked.canceled) return { ok: false, canceled: true };
  const safe = resolveSafeDestination(picked.filePath, checked.ext, isEn);
  if (!safe.ok) return { ok: false, canceled: false, error: safe.error };
  const destPath = safe.filePath;
  if (isSamePhysicalFile(checked.realPath, destPath)) {
    return {
      ok: true,
      canceled: false,
      filePath: destPath,
      fileName: path.basename(destPath),
      sizeBytes: checked.sizeBytes,
      unchanged: true,
      sha256: await sha256File(destPath),
    };
  }
  try {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.copyFileSync(checked.realPath, destPath);
    return await finalizeExport(destPath, checked.sizeBytes);
  } catch (err) {
    return {
      ok: false,
      canceled: false,
      error: isEn
        ? 'Failed to write file: ' + (err?.message || 'unknown error')
        : '保存文件失败：' + (err?.message || '请检查目标文件夹写入权限或磁盘空间'),
    };
  }
}

async function exportDataUrl({ payload, decoded, dialog, app, getMainWindow, isEn }) {
  const downloadsDir = getDefaultDownloadsDir(app);
  const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
  const picked = await askSaveDestination({
    dialog,
    win,
    downloadsDir,
    suggestedName: payload.suggestedName || 'zaowu-image',
    ext: decoded.ext,
    isEn,
  });
  if (picked.canceled) return { ok: false, canceled: true };
  const safe = resolveSafeDestination(picked.filePath, decoded.ext, isEn);
  if (!safe.ok) return { ok: false, canceled: false, error: safe.error };
  try {
    writeBufferAtomic(safe.filePath, decoded.buffer);
    return await finalizeExport(safe.filePath, decoded.buffer.length);
  } catch (err) {
    return {
      ok: false,
      canceled: false,
      error: isEn
        ? 'Failed to write embedded media: ' + (err?.message || 'unknown error')
        : '写入内嵌媒体失败：' + (err?.message || '请检查目标文件夹写入权限或磁盘空间'),
    };
  }
}

async function exportRemoteFile({ payload, remoteUrl, dialog, app, getMainWindow, isEn, fetchImpl }) {
  const downloadsDir = getDefaultDownloadsDir(app);
  const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
  const opened = await openRemoteStream(remoteUrl, { fetchImpl, isEn });
  if (!opened.ok) return { ok: false, canceled: false, error: opened.error };

  const { ext } = pickRemoteExt(opened.contentType, opened.finalUrl, opened.head);
  const suggested = payload.suggestedName || basenameFromUrl(opened.finalUrl) || 'zaowu-download';
  let picked;
  try {
    picked = await askSaveDestination({ dialog, win, downloadsDir, suggestedName: suggested, ext, isEn });
  } catch (err) {
    try { await opened.reader.cancel(); } catch {}
    return { ok: false, canceled: false, error: isEn ? 'Unable to open the save dialog.' : '无法打开保存对话框。' };
  }
  if (picked.canceled) {
    try { await opened.reader.cancel(); } catch {}
    return { ok: false, canceled: true };
  }
  const safe = resolveSafeDestination(picked.filePath, ext, isEn);
  if (!safe.ok) {
    try { await opened.reader.cancel(); } catch {}
    return { ok: false, canceled: false, error: safe.error };
  }
  try {
    const sizeBytes = await writeStreamAtomic(safe.filePath, opened.head, opened.reader, MAX_REMOTE_BYTES, isEn);
    return await finalizeExport(safe.filePath, sizeBytes);
  } catch (err) {
    return {
      ok: false,
      canceled: false,
      error: isEn
        ? 'Remote download failed: ' + (err?.message || 'unknown error')
        : '远程下载失败：' + (err?.message || '请检查网络连接、目标文件夹写入权限或磁盘空间'),
    };
  }
}

async function exportTextFile({ payload, dialog, app, getMainWindow, isEn }) {
  const downloadsDir = getDefaultDownloadsDir(app);
  const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
  const text = String(payload.content);
  if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES) {
    return { ok: false, canceled: false, error: isEn ? 'Text is too large to export.' : '文本内容过大，无法导出。' };
  }
  const ext = normalizeExt(payload.defaultExt || '.md', '.md');
  const picked = await askSaveDestination({
    dialog,
    win,
    downloadsDir,
    suggestedName: payload.suggestedName || 'zaowu-note',
    ext,
    isEn,
    textMode: true,
  });
  if (picked.canceled) return { ok: false, canceled: true };
  const safe = resolveSafeDestination(picked.filePath, ext, isEn);
  if (!safe.ok) return { ok: false, canceled: false, error: safe.error };
  try {
    writeBufferAtomic(safe.filePath, Buffer.from(text, 'utf8'));
    return await finalizeExport(safe.filePath, Buffer.byteLength(text, 'utf8'));
  } catch (err) {
    return {
      ok: false,
      canceled: false,
      error: isEn
        ? 'Failed to export text: ' + (err?.message || 'unknown error')
        : '导出文本失败：' + (err?.message || '请检查写入权限或磁盘空间'),
    };
  }
}

async function exportLocalOrTextFile({
  payload = {},
  dialog,
  app,
  getMainWindow,
  mediaAllowlist,
  syncBaseMediaRoots,
  fetchImpl = globalThis.fetch,
}) {
  const isEn = payload.language === 'en-US';
  let rawFilePath = typeof payload.filePath === 'string' ? payload.filePath.trim() : '';
  let dataUrl = typeof payload.dataUrl === 'string' ? payload.dataUrl.trim() : '';
  let remoteUrl = typeof payload.remoteUrl === 'string' ? payload.remoteUrl.trim() : '';
  const hasContent = typeof payload.content === 'string' && payload.content.length > 0;

  // 兼容旧调用方把 data:/http(s) 直接塞进 filePath 的情况
  if (!dataUrl && /^data:/i.test(rawFilePath)) {
    dataUrl = rawFilePath;
    rawFilePath = '';
  } else if (!remoteUrl && /^https?:\/\//i.test(rawFilePath)) {
    remoteUrl = rawFilePath;
    rawFilePath = '';
  }

  if (!rawFilePath && !dataUrl && !remoteUrl && !hasContent) {
    return {
      ok: false,
      canceled: false,
      error: isEn ? 'Nothing to download on this card yet.' : '该卡片暂无可下载的文件或内容。',
    };
  }

  if (rawFilePath) {
    const checked = validateSourceFileForExport({
      filePath: rawFilePath,
      mediaAllowlist,
      syncBaseMediaRoots,
      isEn,
    });
    if (!checked.ok) return { ok: false, canceled: false, error: checked.error };
    return exportLocalFile({ payload, checked, dialog, app, getMainWindow, isEn });
  }

  if (dataUrl) {
    const decoded = decodeDataUrl(dataUrl, isEn);
    if (!decoded.ok) return { ok: false, canceled: false, error: decoded.error };
    return exportDataUrl({ payload, decoded, dialog, app, getMainWindow, isEn });
  }

  if (remoteUrl) {
    const checked = normalizeRemoteUrl(remoteUrl, isEn);
    if (!checked.ok) return { ok: false, canceled: false, error: checked.error };
    if (typeof fetchImpl !== 'function') {
      return { ok: false, canceled: false, error: isEn ? 'Network download is unavailable.' : '当前环境不支持网络下载。' };
    }
    return exportRemoteFile({ payload, remoteUrl: checked.url, dialog, app, getMainWindow, isEn, fetchImpl });
  }

  return exportTextFile({ payload, dialog, app, getMainWindow, isEn });
}

module.exports = {
  sanitizeDownloadFilename,
  buildSuggestedFilename,
  buildSaveFilters,
  getDefaultDownloadsDir,
  validateSourceFileForExport,
  resolveSafeDestination,
  decodeDataUrl,
  detectBinaryExtension,
  normalizeRemoteUrl,
  exportLocalOrTextFile,
};
