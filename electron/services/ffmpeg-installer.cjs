'use strict';
/**
 * 应用内一键下载、校验并安装官方静态 FFmpeg 服务：
 * - 零新增 npm 依赖：基于 Electron net.fetch / Node fetch 流式下载 + 增量 SHA-256 校验 + 原生流式 ZIP 提取；
 * - 强制安全防线：HTTPS 官方域名白名单（含重定向校验）、大小区间与 Content-Length 校验、官方 SHA-256 严格比对、
 *   全量 ZIP 条目路径穿越检测、ZIP 炸弹上限保护、CRC-32 与解压字节数校验；
 * - 最小化落盘：仅提取 ffmpeg(.exe) 与 ffprobe(.exe) 到应用隔离私有目录（userData/bin），绝不修改用户系统 PATH 或注册表；
 * - 提取后先在暂存目录执行 ffmpeg -version 自检通过，再原子移入私有目录并二次核验。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const ffmpegFinder = require('./ffmpeg-finder.cjs');

const STALL_TIMEOUT_MS = 30000;
const CHECKSUM_TIMEOUT_MS = 20000;
// 官方大型静态包（如回退源 BtbN 约 197 MB 压缩包）解压后的 ffmpeg.exe 体积较大，
// 首次冷启动可能被杀毒/索引扫描拖慢；自检需留足冷启动超时并允许一次重试。
const BINARY_VERIFY_TIMEOUT_MS = 30000;
const BINARY_VERIFY_RETRY_DELAY_MS = 400;
const MAX_REDIRECTS = 5;
const MAX_EXTRACTED_BINARY_BYTES = 350 * 1024 * 1024;
const PROGRESS_THROTTLE_MS = 120;

const DOWNLOAD_HEADERS = {
  'User-Agent': 'ZaoWu-Studio/1.0',
  Accept: '*/*',
};

const OFFICIAL_FFMPEG_SOURCES = {
  win32: [
    {
      id: 'gyan-essentials',
      provider: 'Gyan.dev',
      archiveName: 'ffmpeg-release-essentials.zip',
      homepage: 'https://www.gyan.dev/ffmpeg/builds/',
      archiveUrl: 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip',
      sha256Url: 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip.sha256',
      sha256FileName: 'ffmpeg-release-essentials.zip',
      approxSizeMb: 114,
      minBytes: 20 * 1024 * 1024,
      maxBytes: 400 * 1024 * 1024,
      allowedHosts: [
        'www.gyan.dev',
        'gyan.dev',
        'github.com',
        'objects.githubusercontent.com',
        'release-assets.githubusercontent.com',
      ],
    },
    {
      id: 'btbn-gpl',
      provider: 'BtbN (GitHub Releases)',
      archiveName: 'ffmpeg-master-latest-win64-gpl.zip',
      homepage: 'https://github.com/BtbN/FFmpeg-Builds/releases',
      archiveUrl: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip',
      sha256Url: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/checksums.sha256',
      sha256FileName: 'ffmpeg-master-latest-win64-gpl.zip',
      approxSizeMb: 197,
      minBytes: 20 * 1024 * 1024,
      maxBytes: 500 * 1024 * 1024,
      allowedHosts: [
        'github.com',
        'objects.githubusercontent.com',
        'release-assets.githubusercontent.com',
      ],
    },
  ],
};

function getOfficialSourcesForPlatform(platform = process.platform) {
  const list = OFFICIAL_FFMPEG_SOURCES[platform];
  return Array.isArray(list) ? list.map((item) => ({
    ...item,
    allowedHosts: Array.isArray(item.allowedHosts) ? item.allowedHosts.slice() : [],
  })) : [];
}

function toPublicSourceInfo(source) {
  if (!source) return null;
  return {
    id: source.id,
    provider: source.provider,
    archiveName: source.archiveName,
    homepage: source.homepage,
    archiveUrl: source.archiveUrl,
    sha256Url: source.sha256Url,
    approxSizeMb: source.approxSizeMb || 0,
  };
}

function createTypedError(message, code, extra = {}) {
  const err = new Error(message);
  err.code = code;
  if (code === 'ABORT_ERR') err.name = 'AbortError';
  Object.assign(err, extra);
  return err;
}

function isAbortError(err) {
  return Boolean(err && (err.name === 'AbortError' || err.code === 'ABORT_ERR'));
}

function resolveElectronNetRequest() {
  try {
    const electron = require('electron');
    if (electron?.net && typeof electron.net.request === 'function') {
      if (!electron.app || typeof electron.app.isReady !== 'function' || electron.app.isReady()) {
        return (opts) => electron.net.request(opts);
      }
    }
  } catch {
    // 非 Electron 环境（如 node --test）自动回退 globalThis.fetch
  }
  return null;
}

function resolveFetch(fetchImpl = null) {
  if (typeof fetchImpl === 'function') return fetchImpl;
  return globalThis.fetch;
}

/**
 * 在 Electron 主进程中使用 net.request(redirect: 'manual')：
 * 既继承系统代理与 Chromium 证书栈，又能在每一跳重定向前严格校验官方域名白名单，
 * 避免 Electron net.fetch 对 redirect: 'manual' 直接抛出 Redirect was cancelled。
 */
function fetchViaElectronNetRequest(
  initialUrl,
  {
    netRequestImpl,
    allowedHosts = [],
    allowHttpForTest = false,
    abortSignal = null,
    timeoutMs = CHECKSUM_TIMEOUT_MS,
  },
) {
  return new Promise((resolve, reject) => {
    if (abortSignal?.aborted) {
      reject(createTypedError('已取消安装', 'ABORT_ERR'));
      return;
    }

    let finalUrl = validateTrustedUrl(initialUrl, allowedHosts, { allowHttpForTest });
    let hops = 0;
    let settled = false;
    let timedOut = false;

    const req = netRequestImpl({
      method: 'GET',
      url: finalUrl,
      redirect: 'manual',
    });
    for (const [k, v] of Object.entries(DOWNLOAD_HEADERS)) {
      try { req.setHeader(k, v); } catch {}
    }

    const onParentAbort = () => {
      try { req.abort(); } catch {}
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(createTypedError('已取消安装', 'ABORT_ERR'));
      }
    };
    const cleanupAbortLink = () => {
      if (abortSignal) {
        try { abortSignal.removeEventListener('abort', onParentAbort); } catch {}
      }
    };
    const timer = timeoutMs > 0 ? setTimeout(() => {
      timedOut = true;
      try { req.abort(); } catch {}
      if (!settled) {
        settled = true;
        cleanupAbortLink();
        reject(createTypedError('连接官方源超时，请检查网络后重试', 'NETWORK_TIMEOUT'));
      }
    }, timeoutMs) : null;

    if (abortSignal) abortSignal.addEventListener('abort', onParentAbort, { once: true });

    req.on('redirect', (_statusCode, _method, redirectUrl) => {
      hops += 1;
      if (hops > MAX_REDIRECTS) {
        try { req.abort(); } catch {}
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          cleanupAbortLink();
          reject(createTypedError('官方源重定向次数过多', 'TOO_MANY_REDIRECTS'));
        }
        return;
      }
      try {
        const nextUrl = new URL(String(redirectUrl || ''), finalUrl).toString();
        finalUrl = validateTrustedUrl(nextUrl, allowedHosts, { allowHttpForTest });
        req.followRedirect();
      } catch (err) {
        try { req.abort(); } catch {}
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          cleanupAbortLink();
          reject(err);
        }
      }
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanupAbortLink();
      if (abortSignal?.aborted) {
        reject(createTypedError('已取消安装', 'ABORT_ERR'));
      } else if (timedOut) {
        reject(createTypedError('连接官方源超时，请检查网络后重试', 'NETWORK_TIMEOUT'));
      } else {
        reject(createTypedError(`请求官方源失败：${err?.message || err}`, 'NETWORK_ERROR'));
      }
    });

    req.on('response', (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      const status = Number(res?.statusCode || 0);
      if (status !== 200) {
        cleanupAbortLink();
        try { req.abort(); } catch {}
        reject(createTypedError(`官方源返回 HTTP ${status}`, 'HTTP_ERROR', { httpStatus: status }));
        return;
      }

      const rawHeaders = res.headers || {};
      const headers = {
        get(name) {
          const key = String(name || '').toLowerCase();
          const val = rawHeaders[key];
          if (Array.isArray(val)) return val[0] || null;
          return val !== undefined ? String(val) : null;
        },
      };

      // 将 Electron IncomingMessage 包装成支持背压取消的标准 getReader() 接口
      const chunks = [];
      const waiters = [];
      let ended = false;
      let streamErr = null;

      const flush = () => {
        while (waiters.length > 0) {
          if (chunks.length > 0) {
            const w = waiters.shift();
            w.resolve({ done: false, value: chunks.shift() });
          } else if (streamErr) {
            const w = waiters.shift();
            w.reject(streamErr);
          } else if (ended) {
            const w = waiters.shift();
            w.resolve({ done: true, value: undefined });
          } else {
            break;
          }
        }
      };

      res.on('data', (buf) => {
        chunks.push(Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
        flush();
      });
      res.on('end', () => {
        ended = true;
        flush();
      });
      res.on('error', (err) => {
        streamErr = err;
        flush();
      });
      res.on('aborted', () => {
        if (!ended && !streamErr) {
          streamErr = abortSignal?.aborted
            ? createTypedError('已取消安装', 'ABORT_ERR')
            : createTypedError('下载连接被远端中断', 'NETWORK_ERROR');
          flush();
        }
      });

      const body = {
        getReader() {
          return {
            read() {
              if (chunks.length > 0) {
                return Promise.resolve({ done: false, value: chunks.shift() });
              }
              if (streamErr) return Promise.reject(streamErr);
              if (ended) return Promise.resolve({ done: true, value: undefined });
              return new Promise((resRead, rejRead) => {
                waiters.push({ resolve: resRead, reject: rejRead });
              });
            },
            cancel() {
              ended = true;
              try { req.abort(); } catch {}
              flush();
              return Promise.resolve();
            },
          };
        },
        cancel() {
          ended = true;
          try { req.abort(); } catch {}
          flush();
          return Promise.resolve();
        },
      };

      const response = {
        status,
        headers,
        body,
        async text() {
          const reader = body.getReader();
          const bufs = [];
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            bufs.push(Buffer.from(value));
          }
          return Buffer.concat(bufs).toString('utf8');
        },
      };

      resolve({
        response,
        finalUrl,
        abortController: { abort: () => { try { req.abort(); } catch {} } },
        cleanupAbortLink,
      });
    });

    req.end();
  });
}

/**
 * 校验下载 URL：必须为 HTTPS（测试显式允许本地回环 HTTP 除外），且主机名必须在官方白名单内。
 */
function validateTrustedUrl(rawUrl, allowedHosts = [], { allowHttpForTest = false } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw createTypedError(`下载地址格式无效：${rawUrl}`, 'UNTRUSTED_URL');
  }
  const protocol = parsed.protocol.toLowerCase();
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  if (protocol !== 'https:') {
    if (!(allowHttpForTest && protocol === 'http:' && isLoopback)) {
      throw createTypedError(`仅允许通过 HTTPS 从官方可信源下载：${parsed.origin}`, 'UNTRUSTED_URL');
    }
  }
  const normalizedAllowed = (Array.isArray(allowedHosts) ? allowedHosts : [])
    .map((h) => String(h || '').trim().toLowerCase())
    .filter(Boolean);
  if (normalizedAllowed.length > 0 && !normalizedAllowed.includes(host)) {
    throw createTypedError(`下载目标域名不在官方可信白名单内：${host}`, 'UNTRUSTED_URL');
  }
  return parsed.toString();
}

/**
 * 解析官方 SHA-256 校验文件内容：
 * - 支持纯 64 位十六进制（Gyan.dev 格式）
 * - 支持 "<sha256>  <filename>" / "<sha256> *<filename>" 多行清单（BtbN checksums.sha256 格式）
 */
function parseOfficialSha256(rawText, expectedFileName = '') {
  const text = String(rawText || '').trim();
  if (!text) {
    throw createTypedError('官方 SHA-256 校验文件为空', 'CHECKSUM_PARSE_FAILED');
  }
  const singleHex = text.match(/^([0-9a-fA-F]{64})$/);
  if (singleHex) {
    return singleHex[1].toLowerCase();
  }
  const targetBase = path.posix.basename(String(expectedFileName || '').replace(/\\/g, '/')).toLowerCase();
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const candidates = [];
  for (const line of lines) {
    const m = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (!m) continue;
    const hex = m[1].toLowerCase();
    const fileToken = path.posix.basename(m[2].trim().replace(/\\/g, '/')).toLowerCase();
    candidates.push({ hex, fileToken });
    if (targetBase && fileToken === targetBase) {
      return hex;
    }
  }
  if (!targetBase && candidates.length === 1) {
    return candidates[0].hex;
  }
  throw createTypedError(
    targetBase
      ? `官方校验文件中未找到 ${expectedFileName} 对应的 SHA-256 记录`
      : '无法解析官方 SHA-256 校验文件格式',
    'CHECKSUM_PARSE_FAILED',
  );
}

/**
 * 严格校验 ZIP 条目名称，防止路径穿越、绝对路径、盘符注入与 NUL 截断。
 */
function validateZipEntryName(entryName, extractRoot = '') {
  const raw = String(entryName ?? '');
  if (!raw || raw.includes('\0')) {
    throw createTypedError(`压缩包包含非法空路径或 NUL 字节：${JSON.stringify(raw)}`, 'ZIP_PATH_TRAVERSAL');
  }
  if (/^[a-zA-Z]:/.test(raw) || raw.startsWith('/') || raw.startsWith('\\')) {
    throw createTypedError(`压缩包包含绝对路径或盘符路径（疑似路径穿越）：${raw}`, 'ZIP_PATH_TRAVERSAL');
  }
  const normalized = raw.replace(/\\/g, '/');
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg === '..') {
      throw createTypedError(`压缩包包含上级目录穿越路径（..）：${raw}`, 'ZIP_PATH_TRAVERSAL');
    }
  }
  if (extractRoot) {
    const rootAbs = path.resolve(extractRoot);
    const joined = path.resolve(rootAbs, normalized);
    const rel = path.relative(rootAbs, joined);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      throw createTypedError(`压缩包条目解析后越界目标目录：${raw}`, 'ZIP_PATH_TRAVERSAL');
    }
  }
  return normalized;
}

// 兼容低版本 Node 的标准 IEEE CRC-32 兜底实现；Node 22.2+/24 优先使用原生 C++ zlib.crc32
const CRC32_TABLE = (() => {
  if (typeof zlib.crc32 === 'function') return null;
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function updateCrc32(buf, prev = 0) {
  if (typeof zlib.crc32 === 'function') {
    return zlib.crc32(buf, prev) >>> 0;
  }
  let crc = (prev ^ 0xFFFFFFFF) >>> 0;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function readExact(fd, buffer, position) {
  let offset = 0;
  while (offset < buffer.length) {
    const bytesRead = fs.readSync(fd, buffer, offset, buffer.length - offset, position + offset);
    if (bytesRead <= 0) {
      throw createTypedError('压缩包文件意外截断，无法读取完整结构', 'ZIP_CORRUPT');
    }
    offset += bytesRead;
  }
  return buffer;
}

function parseZip64Extra(extraBuf, needUncomp, needComp, needOffset) {
  let pos = 0;
  const out = {};
  while (pos + 4 <= extraBuf.length) {
    const headerId = extraBuf.readUInt16LE(pos);
    const dataSize = extraBuf.readUInt16LE(pos + 2);
    pos += 4;
    if (pos + dataSize > extraBuf.length) break;
    if (headerId === 0x0001) {
      let cur = pos;
      if (needUncomp && cur + 8 <= pos + dataSize) {
        out.uncompressedSize = Number(extraBuf.readBigUInt64LE(cur));
        cur += 8;
      }
      if (needComp && cur + 8 <= pos + dataSize) {
        out.compressedSize = Number(extraBuf.readBigUInt64LE(cur));
        cur += 8;
      }
      if (needOffset && cur + 8 <= pos + dataSize) {
        out.localHeaderOffset = Number(extraBuf.readBigUInt64LE(cur));
        cur += 8;
      }
      break;
    }
    pos += dataSize;
  }
  return out;
}

function readZipCentralDirectory(zipPath) {
  const stat = fs.statSync(zipPath);
  const fileSize = stat.size;
  if (fileSize < 22) {
    throw createTypedError('压缩包体积过小，不是合法的 ZIP 文件', 'ZIP_CORRUPT');
  }
  const fd = fs.openSync(zipPath, 'r');
  try {
    const tailLen = Math.min(fileSize, 65557);
    const tailOffset = fileSize - tailLen;
    const tailBuf = readExact(fd, Buffer.allocUnsafe(tailLen), tailOffset);

    let eocdRel = -1;
    for (let i = tailLen - 22; i >= 0; i -= 1) {
      if (tailBuf.readUInt32LE(i) === 0x06054b50) {
        const commentLen = tailBuf.readUInt16LE(i + 20);
        if (i + 22 + commentLen === tailLen) {
          eocdRel = i;
          break;
        }
      }
    }
    if (eocdRel < 0) {
      throw createTypedError('未找到 ZIP 文件目录结束标记（EOCD）', 'ZIP_CORRUPT');
    }

    const eocdPos = tailOffset + eocdRel;
    let totalEntries = tailBuf.readUInt16LE(eocdRel + 10);
    let cdSize = tailBuf.readUInt32LE(eocdRel + 12);
    let cdOffset = tailBuf.readUInt32LE(eocdRel + 16);

    if (totalEntries === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) {
      if (eocdPos < 20) {
        throw createTypedError('ZIP64 目录定位器缺失', 'ZIP_CORRUPT');
      }
      const locBuf = readExact(fd, Buffer.allocUnsafe(20), eocdPos - 20);
      if (locBuf.readUInt32LE(0) !== 0x07064b50) {
        throw createTypedError('ZIP64 目录定位器签名无效', 'ZIP_CORRUPT');
      }
      const zip64EocdOffset = Number(locBuf.readBigUInt64LE(8));
      const z64Buf = readExact(fd, Buffer.allocUnsafe(56), zip64EocdOffset);
      if (z64Buf.readUInt32LE(0) !== 0x06064b50) {
        throw createTypedError('ZIP64 目录结束记录签名无效', 'ZIP_CORRUPT');
      }
      totalEntries = Number(z64Buf.readBigUInt64LE(32));
      cdSize = Number(z64Buf.readBigUInt64LE(40));
      cdOffset = Number(z64Buf.readBigUInt64LE(48));
    }

    if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > fileSize) {
      throw createTypedError('ZIP 中央目录偏移越界', 'ZIP_CORRUPT');
    }
    if (cdSize > 64 * 1024 * 1024) {
      throw createTypedError('ZIP 中央目录异常过大', 'ZIP_CORRUPT');
    }

    const cdBuf = readExact(fd, Buffer.allocUnsafe(cdSize), cdOffset);
    const entries = [];
    let pos = 0;
    while (pos < cdSize && entries.length < totalEntries) {
      if (pos + 46 > cdSize || cdBuf.readUInt32LE(pos) !== 0x02014b50) {
        throw createTypedError('ZIP 中央目录条目签名损坏', 'ZIP_CORRUPT');
      }
      const flags = cdBuf.readUInt16LE(pos + 8);
      const method = cdBuf.readUInt16LE(pos + 10);
      const crc32 = cdBuf.readUInt32LE(pos + 16);
      let compressedSize = cdBuf.readUInt32LE(pos + 20);
      let uncompressedSize = cdBuf.readUInt32LE(pos + 24);
      const nameLen = cdBuf.readUInt16LE(pos + 28);
      const extraLen = cdBuf.readUInt16LE(pos + 30);
      const commentLen = cdBuf.readUInt16LE(pos + 32);
      let localHeaderOffset = cdBuf.readUInt32LE(pos + 42);

      const nameStart = pos + 46;
      const extraStart = nameStart + nameLen;
      const nextPos = extraStart + extraLen + commentLen;
      if (nextPos > cdSize) {
        throw createTypedError('ZIP 中央目录条目长度越界', 'ZIP_CORRUPT');
      }
      const name = cdBuf.subarray(nameStart, extraStart).toString('utf8');
      if (compressedSize === 0xFFFFFFFF || uncompressedSize === 0xFFFFFFFF || localHeaderOffset === 0xFFFFFFFF) {
        const z64 = parseZip64Extra(
          cdBuf.subarray(extraStart, extraStart + extraLen),
          uncompressedSize === 0xFFFFFFFF,
          compressedSize === 0xFFFFFFFF,
          localHeaderOffset === 0xFFFFFFFF,
        );
        if (z64.uncompressedSize !== undefined) uncompressedSize = z64.uncompressedSize;
        if (z64.compressedSize !== undefined) compressedSize = z64.compressedSize;
        if (z64.localHeaderOffset !== undefined) localHeaderOffset = z64.localHeaderOffset;
      }

      entries.push({
        name,
        flags,
        method,
        crc32,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
        isDir: name.endsWith('/') || name.endsWith('\\'),
      });
      pos = nextPos;
    }
    return entries;
  } finally {
    fs.closeSync(fd);
  }
}

function streamExtractZipEntry(zipPath, entry, destPath, { abortSignal = null, maxBytes = MAX_EXTRACTED_BINARY_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    if (abortSignal?.aborted) {
      reject(createTypedError('已取消安装', 'ABORT_ERR'));
      return;
    }
    if (entry.method !== 0 && entry.method !== 8) {
      reject(createTypedError(`不支持的 ZIP 压缩方式（method=${entry.method}）`, 'ZIP_UNSUPPORTED_METHOD'));
      return;
    }
    if (entry.uncompressedSize > maxBytes) {
      reject(createTypedError(`解压文件大小超出安全上限：${entry.name}`, 'ZIP_BOMB'));
      return;
    }

    let dataStart = 0;
    const fd = fs.openSync(zipPath, 'r');
    try {
      const lfh = readExact(fd, Buffer.allocUnsafe(30), entry.localHeaderOffset);
      if (lfh.readUInt32LE(0) !== 0x04034b50) {
        throw createTypedError(`ZIP 本地文件头损坏：${entry.name}`, 'ZIP_CORRUPT');
      }
      const nameLen = lfh.readUInt16LE(26);
      const extraLen = lfh.readUInt16LE(28);
      dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;
    } catch (err) {
      fs.closeSync(fd);
      reject(err);
      return;
    }
    fs.closeSync(fd);

    if (entry.compressedSize === 0) {
      if (entry.uncompressedSize !== 0) {
        reject(createTypedError(`ZIP 条目数据异常：${entry.name}`, 'ZIP_CORRUPT'));
        return;
      }
      fs.writeFileSync(destPath, Buffer.alloc(0));
      resolve({ bytes: 0, crc32: 0 });
      return;
    }

    const readStream = fs.createReadStream(zipPath, {
      start: dataStart,
      end: dataStart + entry.compressedSize - 1,
      highWaterMark: 256 * 1024,
    });
    const outStream = fs.createWriteStream(destPath);
    const inflate = entry.method === 8 ? zlib.createInflateRaw() : null;

    let settled = false;
    let writtenBytes = 0;
    let runningCrc = 0;

    const cleanupStreams = () => {
      try { readStream.destroy(); } catch {}
      try { inflate?.destroy(); } catch {}
      try { outStream.destroy(); } catch {}
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (abortSignal) {
        try { abortSignal.removeEventListener('abort', onAbort); } catch {}
      }
      cleanupStreams();
      try { fs.rmSync(destPath, { force: true }); } catch {}
      reject(err);
    };

    const onAbort = () => fail(createTypedError('已取消安装', 'ABORT_ERR'));
    if (abortSignal) abortSignal.addEventListener('abort', onAbort, { once: true });

    const dataSource = inflate || readStream;
    if (inflate) {
      readStream.on('error', fail);
      readStream.pipe(inflate);
    }

    dataSource.on('data', (chunk) => {
      writtenBytes += chunk.length;
      if (writtenBytes > maxBytes) {
        fail(createTypedError(`解压字节数超过安全上限：${entry.name}`, 'ZIP_BOMB'));
        return;
      }
      runningCrc = updateCrc32(chunk, runningCrc);
    });

    dataSource.on('error', (err) => fail(createTypedError(`解压失败：${err?.message || err}`, 'ZIP_CORRUPT')));
    outStream.on('error', (err) => fail(createTypedError(`写入提取文件失败：${err?.message || err}`, 'FS_WRITE_ERROR')));

    outStream.on('finish', () => {
      if (settled) return;
      settled = true;
      if (abortSignal) {
        try { abortSignal.removeEventListener('abort', onAbort); } catch {}
      }
      if (writtenBytes !== entry.uncompressedSize) {
        try { fs.rmSync(destPath, { force: true }); } catch {}
        reject(createTypedError(`解压字节数与清单不符：${entry.name}`, 'ZIP_CORRUPT'));
        return;
      }
      if ((runningCrc >>> 0) !== (entry.crc32 >>> 0)) {
        try { fs.rmSync(destPath, { force: true }); } catch {}
        reject(createTypedError(`解压文件 CRC-32 校验失败：${entry.name}`, 'ZIP_CORRUPT'));
        return;
      }
      resolve({ bytes: writtenBytes, crc32: runningCrc >>> 0 });
    });

    dataSource.pipe(outStream);
  });
}

/**
 * 扫描全量条目防护路径穿越，并仅流式提取 ffmpeg(.exe) 与 ffprobe(.exe) 到 targetDir。
 */
async function extractFfmpegBinariesFromZip(
  zipPath,
  targetDir,
  {
    platform = process.platform,
    abortSignal = null,
    maxExtractedBytes = MAX_EXTRACTED_BINARY_BYTES,
  } = {},
) {
  const ffmpegName = platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const ffprobeName = platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';
  const wanted = new Set([ffmpegName.toLowerCase(), ffprobeName.toLowerCase()]);

  fs.mkdirSync(targetDir, { recursive: true });
  const entries = readZipCentralDirectory(zipPath);

  // 第一遍：强制检查全量条目的路径安全性，只要存在任何路径穿越条目立即整体拒绝
  const matched = new Map();
  for (const entry of entries) {
    const normalized = validateZipEntryName(entry.name, targetDir);
    if (entry.isDir) continue;
    const base = path.posix.basename(normalized).toLowerCase();
    if (!wanted.has(base)) continue;

    // 优先选择位于 bin/ 目录下的可执行文件
    const prev = matched.get(base);
    const curScore = /(^|\/)bin\/[^/]+$/i.test(normalized) ? 0 : 1;
    const prevScore = prev ? (/(^|\/)bin\/[^/]+$/i.test(prev.normalized) ? 0 : 1) : 99;
    if (!prev || curScore < prevScore) {
      matched.set(base, { entry, normalized });
    }
  }

  if (!matched.has(ffmpegName.toLowerCase())) {
    throw createTypedError(`官方压缩包中未找到 ${ffmpegName}`, 'BINARY_NOT_FOUND');
  }

  const extracted = {};
  for (const [lowerName, { entry }] of matched.entries()) {
    const outFileName = lowerName === ffmpegName.toLowerCase() ? ffmpegName : ffprobeName;
    const destPath = path.join(targetDir, outFileName);
    await streamExtractZipEntry(zipPath, entry, destPath, {
      abortSignal,
      maxBytes: maxExtractedBytes,
    });
    if (platform !== 'win32') {
      try { fs.chmodSync(destPath, 0o755); } catch {}
    }
    if (lowerName === ffmpegName.toLowerCase()) extracted.ffmpegPath = destPath;
    if (lowerName === ffprobeName.toLowerCase()) extracted.ffprobePath = destPath;
  }

  return extracted;
}

async function fetchWithTrustedRedirects(
  initialUrl,
  {
    allowedHosts = [],
    allowHttpForTest = false,
    fetchImpl = null,
    abortSignal = null,
    timeoutMs = CHECKSUM_TIMEOUT_MS,
  } = {},
) {
  if (typeof fetchImpl !== 'function') {
    const netRequestImpl = resolveElectronNetRequest();
    if (typeof netRequestImpl === 'function') {
      return fetchViaElectronNetRequest(initialUrl, {
        netRequestImpl,
        allowedHosts,
        allowHttpForTest,
        abortSignal,
        timeoutMs,
      });
    }
  }
  const doFetch = resolveFetch(fetchImpl);
  if (typeof doFetch !== 'function') {
    throw createTypedError('当前环境不支持网络下载（缺少 fetch 实现）', 'FETCH_UNAVAILABLE');
  }

  let currentUrl = validateTrustedUrl(initialUrl, allowedHosts, { allowHttpForTest });
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (abortSignal?.aborted) {
      throw createTypedError('已取消安装', 'ABORT_ERR');
    }
    const reqAc = new AbortController();
    let timedOut = false;
    const onParentAbort = () => reqAc.abort();
    if (abortSignal) abortSignal.addEventListener('abort', onParentAbort, { once: true });
    const timer = timeoutMs > 0 ? setTimeout(() => {
      timedOut = true;
      reqAc.abort();
    }, timeoutMs) : null;

    let res;
    try {
      res = await doFetch(currentUrl, {
        method: 'GET',
        headers: DOWNLOAD_HEADERS,
        redirect: 'manual',
        signal: reqAc.signal,
      });
    } catch (err) {
      if (timer) clearTimeout(timer);
      if (abortSignal) {
        try { abortSignal.removeEventListener('abort', onParentAbort); } catch {}
      }
      if (abortSignal?.aborted) throw createTypedError('已取消安装', 'ABORT_ERR');
      if (timedOut) throw createTypedError('连接官方源超时，请检查网络后重试', 'NETWORK_TIMEOUT');
      throw createTypedError(`请求官方源失败：${err?.message || err}`, 'NETWORK_ERROR');
    }

    if (timer) clearTimeout(timer);
    const cleanupAbortLink = () => {
      if (abortSignal) {
        try { abortSignal.removeEventListener('abort', onParentAbort); } catch {}
      }
    };

    const status = Number(res?.status || 0);
    if (status >= 300 && status < 400) {
      cleanupAbortLink();
      const location = res.headers?.get?.('location') || '';
      try { await res.body?.cancel?.(); } catch {}
      if (!location) {
        throw createTypedError(`官方源返回异常重定向（HTTP ${status}，缺少 Location）`, 'HTTP_ERROR', { httpStatus: status });
      }
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = validateTrustedUrl(nextUrl, allowedHosts, { allowHttpForTest });
      continue;
    }

    if (status !== 200) {
      cleanupAbortLink();
      try { await res.body?.cancel?.(); } catch {}
      throw createTypedError(`官方源返回 HTTP ${status}`, 'HTTP_ERROR', { httpStatus: status });
    }
    return { response: res, finalUrl: currentUrl, abortController: reqAc, cleanupAbortLink };
  }

  throw createTypedError('官方源重定向次数过多', 'TOO_MANY_REDIRECTS');
}

async function downloadToFileWithHash(
  url,
  destPath,
  {
    allowedHosts = [],
    allowHttpForTest = false,
    fetchImpl = null,
    abortSignal = null,
    minBytes = 1024,
    maxBytes = 500 * 1024 * 1024,
    stallTimeoutMs = STALL_TIMEOUT_MS,
    onProgress = null,
  } = {},
) {
  const { response, finalUrl, abortController, cleanupAbortLink } = await fetchWithTrustedRedirects(url, {
    allowedHosts,
    allowHttpForTest,
    fetchImpl,
    abortSignal,
    timeoutMs: stallTimeoutMs,
  });

  const contentLengthRaw = response.headers?.get?.('content-length');
  const contentLength = contentLengthRaw ? Number(contentLengthRaw) : 0;
  if (Number.isFinite(contentLength) && contentLength > 0) {
    if (contentLength < minBytes) {
      try { await response.body?.cancel?.(); } catch {}
      throw createTypedError(
        `下载包大小异常过小（${contentLength} 字节），已拒绝继续下载`,
        'SIZE_OUT_OF_RANGE',
      );
    }
    if (contentLength > maxBytes) {
      try { await response.body?.cancel?.(); } catch {}
      throw createTypedError(
        `下载包大小超出安全限制（${contentLength} 字节），已拒绝继续下载`,
        'SIZE_OUT_OF_RANGE',
      );
    }
  }

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const hash = crypto.createHash('sha256');
  const outStream = fs.createWriteStream(destPath);
  const reader = response.body?.getReader?.();
  if (!reader) {
    outStream.destroy();
    throw createTypedError('响应体不可读，无法流式下载', 'NETWORK_ERROR');
  }

  let downloadedBytes = 0;
  let lastEmitAt = 0;
  let lastPercent = -1;

  const emitProgress = (force = false) => {
    if (typeof onProgress !== 'function') return;
    const now = Date.now();
    const total = contentLength > 0 ? contentLength : 0;
    const percent = total > 0 ? Math.min(99, Math.floor((downloadedBytes / total) * 100)) : 0;
    if (!force && now - lastEmitAt < PROGRESS_THROTTLE_MS && percent === lastPercent) return;
    lastEmitAt = now;
    lastPercent = percent;
    onProgress({ downloadedBytes, totalBytes: total, percent });
  };

  const writeChunk = (buf) => new Promise((resolve, reject) => {
    if (outStream.write(buf)) {
      resolve();
    } else {
      outStream.once('drain', resolve);
      outStream.once('error', reject);
    }
  });

  const readChunkWithStallGuard = () => new Promise((resolve, reject) => {
    if (abortSignal?.aborted) {
      reject(createTypedError('已取消安装', 'ABORT_ERR'));
      return;
    }
    let done = false;
    const onAbort = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { reader.cancel().catch(() => {}); } catch {}
      reject(createTypedError('已取消安装', 'ABORT_ERR'));
    };
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      if (abortSignal) {
        try { abortSignal.removeEventListener('abort', onAbort); } catch {}
      }
      try { reader.cancel().catch(() => {}); } catch {}
      reject(createTypedError('下载停滞超过 30 秒，请检查网络后重试', 'STALL_TIMEOUT'));
    }, stallTimeoutMs);

    if (abortSignal) abortSignal.addEventListener('abort', onAbort, { once: true });

    reader.read().then((chunkRes) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (abortSignal) {
        try { abortSignal.removeEventListener('abort', onAbort); } catch {}
      }
      resolve(chunkRes);
    }, (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (abortSignal) {
        try { abortSignal.removeEventListener('abort', onAbort); } catch {}
      }
      if (abortSignal?.aborted || isAbortError(err)) {
        reject(createTypedError('已取消安装', 'ABORT_ERR'));
      } else {
        reject(createTypedError(`下载流中断：${err?.message || err}`, 'NETWORK_ERROR'));
      }
    });
  });

  try {
    emitProgress(true);
    while (true) {
      const { done, value } = await readChunkWithStallGuard();
      if (done) break;
      const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      downloadedBytes += buf.length;
      if (downloadedBytes > maxBytes) {
        try { await reader.cancel(); } catch {}
        throw createTypedError(`下载体积超出安全上限（${downloadedBytes} 字节）`, 'SIZE_OUT_OF_RANGE');
      }
      hash.update(buf);
      await writeChunk(buf);
      emitProgress(false);
    }

    await new Promise((resolve, reject) => {
      outStream.once('error', reject);
      outStream.end(resolve);
    });

    if (contentLength > 0 && downloadedBytes !== contentLength) {
      throw createTypedError(
        `下载字节数不完整（预期 ${contentLength}，实际 ${downloadedBytes}）`,
        'SIZE_MISMATCH',
      );
    }
    if (downloadedBytes < minBytes) {
      throw createTypedError(
        `下载文件过小（${downloadedBytes} 字节），疑似不完整压缩包`,
        'SIZE_OUT_OF_RANGE',
      );
    }

    return {
      bytes: downloadedBytes,
      sha256: hash.digest('hex'),
      finalUrl,
    };
  } catch (err) {
    try { abortController?.abort?.(); } catch {}
    try { reader.cancel().catch(() => {}); } catch {}
    await new Promise((resolve) => {
      if (outStream.closed || outStream.destroyed) {
        resolve();
        return;
      }
      const done = () => resolve();
      outStream.once('close', done);
      outStream.destroy();
      setTimeout(done, 150);
    });
    try { fs.rmSync(destPath, { force: true }); } catch {}
    throw err;
  } finally {
    try { cleanupAbortLink?.(); } catch {}
  }
}

function safeRmSync(targetPath) {
  if (!targetPath) return;
  try {
    fs.rmSync(targetPath, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  } catch {
    // 极端句柄占用下不阻断主流程
  }
}

function atomicReplaceFile(srcPath, destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  if (fs.existsSync(destPath)) {
    fs.rmSync(destPath, { force: true, maxRetries: 6, retryDelay: 120 });
  }
  try {
    // 优先同卷原子移动，避免额外 220MB 磁盘拷贝并在 Windows 下彻底避免暂存 exe 句柄残留
    fs.renameSync(srcPath, destPath);
    return;
  } catch (err) {
    if (err && err.code !== 'EXDEV' && err.code !== 'EPERM' && err.code !== 'EBUSY') {
      throw err;
    }
  }
  const tempDest = `${destPath}.installing-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  fs.copyFileSync(srcPath, tempDest);
  try {
    if (fs.existsSync(destPath)) {
      fs.rmSync(destPath, { force: true, maxRetries: 6, retryDelay: 120 });
    }
    fs.renameSync(tempDest, destPath);
  } catch (err) {
    safeRmSync(tempDest);
    throw err;
  }
}

function createFfmpegInstaller({
  userDataDir = '',
  installDir = '',
  tempDir = '',
  platform = process.platform,
  sources = null,
  fetchImpl = null,
  allowHttpForTest = false,
  checkBinary = ffmpegFinder.checkBinary,
  stallTimeoutMs = STALL_TIMEOUT_MS,
  onProgress = null,
  onInstalled = null,
} = {}) {
  const effectiveInstallDir = installDir
    ? path.resolve(installDir)
    : (userDataDir ? path.join(path.resolve(userDataDir), 'bin') : '');
  const effectiveTempDir = tempDir
    ? path.resolve(tempDir)
    : (userDataDir ? path.join(path.resolve(userDataDir), 'tools', 'ffmpeg-tmp') : '');
  const sourceList = Array.isArray(sources) ? sources.slice() : getOfficialSourcesForPlatform(platform);

  let activeController = null;
  let activePromise = null;
  let state = {
    phase: 'idle', // idle | fetching_checksum | downloading | verifying | extracting | testing | ready | cancelled | error
    supported: sourceList.length > 0,
    percent: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    sourceId: sourceList[0]?.id || '',
    sourceProvider: sourceList[0]?.provider || '',
    sourceArchiveName: sourceList[0]?.archiveName || '',
    sourceUrl: sourceList[0]?.archiveUrl || '',
    installDir: effectiveInstallDir,
    ffmpegPath: '',
    ffprobePath: '',
    version: '',
    sha256: '',
    error: '',
    errorCode: '',
    sources: sourceList.map(toPublicSourceInfo),
    updatedAt: Date.now(),
  };

  function emit(patch = {}) {
    state = {
      ...state,
      ...patch,
      updatedAt: Date.now(),
    };
    if (typeof onProgress === 'function') {
      try { onProgress({ ...state }); } catch {}
    }
    return { ...state };
  }

  function getStatus() {
    return { ...state, sources: sourceList.map(toPublicSourceInfo) };
  }

  function getSources() {
    return sourceList.map(toPublicSourceInfo);
  }

  function cancelInstall() {
    if (activeController && !activeController.signal.aborted) {
      activeController.abort();
      emit({ phase: 'cancelled', error: '', errorCode: 'ABORT_ERR' });
      return { ok: true, cancelled: true, state: getStatus() };
    }
    return { ok: true, cancelled: false, state: getStatus() };
  }

  function dispose() {
    if (activeController && !activeController.signal.aborted) {
      try { activeController.abort(); } catch {}
    }
  }

  async function verifyInstalledBinary(binPath, abortSignal) {
    const runOnce = async () => {
      try {
        return await checkBinary(binPath, { timeoutMs: BINARY_VERIFY_TIMEOUT_MS });
      } catch {
        return null;
      }
    };
    const first = await runOnce();
    if (first && first.ok) return first;
    if (abortSignal?.aborted) return null;
    await new Promise((resolve) => setTimeout(resolve, BINARY_VERIFY_RETRY_DELAY_MS));
    if (abortSignal?.aborted) return null;
    return runOnce();
  }

  async function installFromSingleSource(source, abortSignal) {
    const runTag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const workDir = path.join(effectiveTempDir, `run-${runTag}`);
    const partPath = path.join(workDir, 'download.zip.part');
    const stagingDir = path.join(workDir, 'staging');
    fs.mkdirSync(workDir, { recursive: true });

    try {
      emit({
        phase: 'fetching_checksum',
        percent: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        sourceId: source.id,
        sourceProvider: source.provider,
        sourceArchiveName: source.archiveName,
        sourceUrl: source.archiveUrl,
        error: '',
        errorCode: '',
      });

      const checksumRes = await fetchWithTrustedRedirects(source.sha256Url, {
        allowedHosts: source.allowedHosts,
        allowHttpForTest,
        fetchImpl,
        abortSignal,
        timeoutMs: Math.min(CHECKSUM_TIMEOUT_MS, stallTimeoutMs),
      });
      let checksumText = '';
      try {
        checksumText = await checksumRes.response.text();
      } finally {
        try { checksumRes.cleanupAbortLink?.(); } catch {}
      }
      const expectedSha256 = parseOfficialSha256(checksumText, source.sha256FileName || source.archiveName);

      emit({
        phase: 'downloading',
        percent: 0,
        downloadedBytes: 0,
        totalBytes: 0,
      });

      const dl = await downloadToFileWithHash(source.archiveUrl, partPath, {
        allowedHosts: source.allowedHosts,
        allowHttpForTest,
        fetchImpl,
        abortSignal,
        minBytes: source.minBytes ?? 1024,
        maxBytes: source.maxBytes ?? (500 * 1024 * 1024),
        stallTimeoutMs,
        onProgress: ({ downloadedBytes, totalBytes, percent }) => {
          emit({
            phase: 'downloading',
            downloadedBytes,
            totalBytes,
            percent,
          });
        },
      });

      emit({
        phase: 'verifying',
        downloadedBytes: dl.bytes,
        totalBytes: dl.bytes,
        percent: 100,
      });

      if (dl.sha256.toLowerCase() !== expectedSha256.toLowerCase()) {
        throw createTypedError(
          `SHA-256 完整性校验失败（预期 ${expectedSha256.slice(0, 12)}…，实际 ${dl.sha256.slice(0, 12)}…），已拒绝安装并删除临时文件`,
          'SHA256_MISMATCH',
          { expectedSha256, actualSha256: dl.sha256 },
        );
      }

      emit({ phase: 'extracting' });
      const extracted = await extractFfmpegBinariesFromZip(partPath, stagingDir, {
        platform,
        abortSignal,
      });

      if (abortSignal.aborted) {
        throw createTypedError('已取消安装', 'ABORT_ERR');
      }

      emit({ phase: 'testing' });
      const stagedCheck = await verifyInstalledBinary(extracted.ffmpegPath, abortSignal);
      if (!stagedCheck || !stagedCheck.ok) {
        throw createTypedError('提取的 ffmpeg.exe 无法正常执行 ffmpeg -version，已中止安装', 'BINARY_VERIFY_FAILED');
      }

      const finalFfmpegPath = path.join(effectiveInstallDir, path.basename(extracted.ffmpegPath));
      atomicReplaceFile(extracted.ffmpegPath, finalFfmpegPath);

      let finalFfprobePath = '';
      if (extracted.ffprobePath && fs.existsSync(extracted.ffprobePath)) {
        finalFfprobePath = path.join(effectiveInstallDir, path.basename(extracted.ffprobePath));
        atomicReplaceFile(extracted.ffprobePath, finalFfprobePath);
      }

      const finalCheck = await verifyInstalledBinary(finalFfmpegPath, abortSignal);
      if (!finalCheck || !finalCheck.ok) {
        throw createTypedError('写入私有目录后的 ffmpeg -version 校验失败', 'BINARY_VERIFY_FAILED');
      }

      const result = {
        ok: true,
        cancelled: false,
        ffmpegPath: finalFfmpegPath,
        ffprobePath: finalFfprobePath,
        version: finalCheck.version || stagedCheck.version || '',
        sha256: dl.sha256,
        bytes: dl.bytes,
        source: toPublicSourceInfo(source),
      };

      // 在广播 ready 前彻底清理临时工作目录，确保此时检查磁盘已 0 残留
      safeRmSync(workDir);

      if (typeof onInstalled === 'function') {
        await onInstalled(result);
      }

      emit({
        phase: 'ready',
        percent: 100,
        downloadedBytes: dl.bytes,
        totalBytes: dl.bytes,
        ffmpegPath: finalFfmpegPath,
        ffprobePath: finalFfprobePath,
        version: result.version,
        sha256: dl.sha256,
        error: '',
        errorCode: '',
      });
      return result;
    } finally {
      safeRmSync(workDir);
    }
  }

  async function startInstall({ sourceId = '' } = {}) {
    if (activePromise) {
      return activePromise;
    }
    if (!effectiveInstallDir || !effectiveTempDir) {
      const msg = '未配置应用私有数据目录，无法执行一键安装 FFmpeg';
      emit({ phase: 'error', error: msg, errorCode: 'MISSING_DIR' });
      return { ok: false, error: msg, errorCode: 'MISSING_DIR', installState: getStatus() };
    }
    if (sourceList.length === 0) {
      const msg = '当前平台暂不支持一键下载官方静态 FFmpeg，请使用下方手动安装指引或指定本机 ffmpeg 路径';
      emit({ phase: 'error', error: msg, errorCode: 'PLATFORM_UNSUPPORTED' });
      return { ok: false, error: msg, errorCode: 'PLATFORM_UNSUPPORTED', installState: getStatus() };
    }

    const candidates = sourceId
      ? sourceList.filter((s) => s.id === sourceId)
      : sourceList.slice();
    if (candidates.length === 0) {
      const msg = `未找到指定的官方 FFmpeg 源：${sourceId}`;
      emit({ phase: 'error', error: msg, errorCode: 'UNKNOWN_SOURCE' });
      return { ok: false, error: msg, errorCode: 'UNKNOWN_SOURCE', installState: getStatus() };
    }

    try {
      if (fs.existsSync(effectiveTempDir)) {
        for (const name of fs.readdirSync(effectiveTempDir)) {
          if (name.startsWith('run-')) safeRmSync(path.join(effectiveTempDir, name));
        }
      }
    } catch {}
    const controller = new AbortController();
    activeController = controller;

    activePromise = (async () => {
      let lastErr = null;
      for (let i = 0; i < candidates.length; i += 1) {
        const source = candidates[i];
        try {
          const res = await installFromSingleSource(source, controller.signal);
          return { ...res, installState: getStatus() };
        } catch (err) {
          lastErr = err;
          if (isAbortError(err) || controller.signal.aborted) {
            emit({ phase: 'cancelled', error: '', errorCode: 'ABORT_ERR' });
            return { ok: false, cancelled: true, error: '已取消下载安装', errorCode: 'ABORT_ERR', installState: getStatus() };
          }
          // 安全校验失败（SHA-256 不匹配、路径穿越、ZIP 炸弹、不可信域名）立刻中止，不静默忽略
          const securityCodes = new Set(['SHA256_MISMATCH', 'ZIP_PATH_TRAVERSAL', 'ZIP_BOMB', 'UNTRUSTED_URL']);
          if (securityCodes.has(err?.code)) {
            break;
          }
          // 若仍有官方备用源，则继续尝试下一个可信源
        }
      }
      const errMsg = lastErr?.message || '下载安装官方静态 FFmpeg 失败';
      const errCode = lastErr?.code || 'INSTALL_FAILED';
      emit({ phase: 'error', error: errMsg, errorCode: errCode });
      return { ok: false, cancelled: false, error: errMsg, errorCode: errCode, installState: getStatus() };
    })().finally(() => {
      if (activeController === controller) activeController = null;
      activePromise = null;
    });

    return activePromise;
  }

  return {
    getStatus,
    getSources,
    startInstall,
    cancelInstall,
    dispose,
  };
}

module.exports = {
  OFFICIAL_FFMPEG_SOURCES,
  STALL_TIMEOUT_MS,
  BINARY_VERIFY_TIMEOUT_MS,
  MAX_EXTRACTED_BINARY_BYTES,
  getOfficialSourcesForPlatform,
  toPublicSourceInfo,
  validateTrustedUrl,
  parseOfficialSha256,
  validateZipEntryName,
  extractFfmpegBinariesFromZip,
  downloadToFileWithHash,
  createFfmpegInstaller,
};
