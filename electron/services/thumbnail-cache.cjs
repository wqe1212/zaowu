'use strict';
/**
 * 无限画布缩略图缓存（v6 模块三）
 *
 * - Electron 主进程内使用原生 nativeImage 异步生成最大边 640px 的 JPEG；
 * - 缓存文件按“原图内容 SHA-256 + 尺寸 + 质量”命名，落在 assets/.thumbs/；
 * - 原图内容变化会自动生成新缓存（天然失效重建），命中时零解码直接复用；
 * - 普通 Node（无 nativeImage）或解码失败时返回原图路径并给出明确原因，绝不崩溃。
 *
 * 零外部依赖：不引入 sharp/jimp，只依赖 Electron 自带的 nativeImage。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const DEFAULT_MAX_EDGE = 640;
const DEFAULT_QUALITY = 78;
const DEFAULT_FORMAT = 'jpeg';
const THUMB_DIR_NAME = '.thumbs';

function loadElectronNativeImage() {
  try {
    // 普通 Node 下 require('electron') 返回可执行文件路径字符串，不能当模块使用
    const electron = require('electron');
    if (electron && typeof electron === 'object') {
      const nativeImage = electron.nativeImage;
      if (nativeImage && typeof nativeImage.createFromBuffer === 'function') {
        return nativeImage;
      }
    }
  } catch {
    // 非 Electron 环境：静默回退
  }
  return null;
}

function resolveCacheDir(sourcePath, options = {}) {
  if (options.cacheDir) return options.cacheDir;
  if (options.assetsDir) return path.join(options.assetsDir, THUMB_DIR_NAME);
  // 兜底：源文件同级的 .thumbs（主进程应显式传 userData/assets 或 cacheDir）
  return path.join(path.dirname(sourcePath), THUMB_DIR_NAME);
}

function cacheFileName(hash, maxEdge, format) {
  const ext = format === 'webp' ? 'webp' : 'jpg';
  return `${hash.slice(0, 32)}-${maxEdge}.${ext}`;
}

async function statSafe(filePath) {
  try {
    return await fsp.stat(filePath);
  } catch {
    return null;
  }
}

function fallback(sourcePath, originalBytes, reason, extra = {}) {
  return {
    ok: false,
    path: sourcePath,
    cached: false,
    reason,
    originalBytes,
    thumbBytes: originalBytes,
    ...extra,
  };
}

/**
 * 生成或复用缩略图。
 *
 * @param {string} sourcePath 原图绝对路径
 * @param {object} [options]
 * @param {string} [options.cacheDir] 缓存目录（默认源文件同级 .thumbs）
 * @param {string} [options.assetsDir] 资产根目录（会拼成 assets/.thumbs）
 * @param {number} [options.maxEdge=640] 最大边像素
 * @param {number} [options.quality=78] JPEG 质量
 * @param {string} [options.format='jpeg'] jpeg（nativeImage 不支持 WebP 导出，统一走 JPEG）
 * @param {object|null} [options.nativeImage] 可注入的 Electron nativeImage（测试/自定义环境）
 * @returns {Promise<{ok:boolean,path:string,cached:boolean,reason:string,originalBytes:number,thumbBytes:number,width?:number,height?:number}>}
 */
async function getThumbnail(sourcePath, options = {}) {
  const cleanPath = String(sourcePath || '').trim();
  if (!cleanPath) {
    return fallback('', 0, '缺少原图路径');
  }

  let original;
  try {
    original = await fsp.readFile(cleanPath);
  } catch (err) {
    return fallback(cleanPath, 0, `读取原图失败：${err.code || err.message || 'unknown'}`);
  }

  const originalBytes = original.length;
  const hash = crypto.createHash('sha256').update(original).digest('hex');
  const maxEdge = Math.max(64, Math.min(4096, Number(options.maxEdge) || DEFAULT_MAX_EDGE));
  const quality = Math.max(40, Math.min(100, Number(options.quality) || DEFAULT_QUALITY));
  // nativeImage 仅提供 toJPEG（无 WebP 导出），因此统一输出 JPEG，避免扩展名与内容不一致
  const format = DEFAULT_FORMAT;
  const cacheDir = resolveCacheDir(cleanPath, options);
  const dest = path.join(cacheDir, cacheFileName(hash, maxEdge, format));

  const cachedStat = await statSafe(dest);
  if (cachedStat && cachedStat.size > 0) {
    return {
      ok: true,
      path: dest,
      cached: true,
      reason: '',
      originalBytes,
      thumbBytes: cachedStat.size,
    };
  }

  const nativeImage = Object.prototype.hasOwnProperty.call(options, 'nativeImage')
    ? options.nativeImage
    : loadElectronNativeImage();
  if (!nativeImage || typeof nativeImage.createFromBuffer !== 'function') {
    return fallback(
      cleanPath,
      originalBytes,
      'Electron nativeImage 不可用（普通 Node/无 GUI 运行环境），已回退原图',
    );
  }

  let thumbBuffer = null;
  let width = 0;
  let height = 0;
  try {
    const image = nativeImage.createFromBuffer(original);
    if (!image || (typeof image.isEmpty === 'function' && image.isEmpty())) {
      return fallback(cleanPath, originalBytes, 'nativeImage 无法解码该图片，已回退原图');
    }
    const size = typeof image.getSize === 'function' ? image.getSize() : { width: 0, height: 0 };
    const srcW = Math.max(1, Number(size.width) || 0);
    const srcH = Math.max(1, Number(size.height) || 0);
    const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
    width = Math.max(1, Math.round(srcW * scale));
    height = Math.max(1, Math.round(srcH * scale));
    const resized = typeof image.resize === 'function'
      ? image.resize({ width, height, quality: 'good' })
      : image;
    if (!resized || typeof resized.toJPEG !== 'function') {
      return fallback(cleanPath, originalBytes, '当前 nativeImage 不支持 JPEG 导出，已回退原图');
    }
    thumbBuffer = resized.toJPEG(quality);
    // 保险：极端复杂图在 q78 仍可能 >80KB，自动降质一次确保落盘目标
    if (thumbBuffer.length > 80 * 1024 && quality > 55) {
      thumbBuffer = resized.toJPEG(55);
    }
  } catch (err) {
    return fallback(cleanPath, originalBytes, `缩略图生成失败：${err.message || 'unknown'}，已回退原图`);
  }

  if (!Buffer.isBuffer(thumbBuffer) || thumbBuffer.length === 0) {
    return fallback(cleanPath, originalBytes, '缩略图生成结果为空，已回退原图');
  }
  // 小图/已压缩图不强行“负优化”
  if (thumbBuffer.length >= originalBytes) {
    return {
      ok: true,
      path: cleanPath,
      cached: false,
      reason: '缩略图不小于原图，直接使用原图',
      originalBytes,
      thumbBytes: originalBytes,
    };
  }

  try {
    await fsp.mkdir(cacheDir, { recursive: true });
    const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(tmp, thumbBuffer);
    try {
      await fsp.rename(tmp, dest);
    } catch {
      await fsp.copyFile(tmp, dest);
      try { await fsp.unlink(tmp); } catch {}
    }
  } catch (err) {
    return fallback(cleanPath, originalBytes, `缩略图落盘失败：${err.message || 'unknown'}，已回退原图`);
  }

  return {
    ok: true,
    path: dest,
    cached: false,
    reason: '',
    originalBytes,
    thumbBytes: thumbBuffer.length,
    width,
    height,
  };
}

// 同一张图并发生成时只解码一次
const inflight = new Map();

async function getThumbnailCoalesced(sourcePath, options = {}) {
  const key = `${sourcePath}::${options.cacheDir || options.assetsDir || ''}::${options.maxEdge || ''}::${options.quality || ''}`;
  if (inflight.has(key)) return inflight.get(key);
  const task = getThumbnail(sourcePath, options).finally(() => inflight.delete(key));
  inflight.set(key, task);
  return task;
}

module.exports = {
  DEFAULT_MAX_EDGE,
  DEFAULT_QUALITY,
  THUMB_DIR_NAME,
  getThumbnail: getThumbnailCoalesced,
  getThumbnailUncached: getThumbnail,
  resolveCacheDir,
};
