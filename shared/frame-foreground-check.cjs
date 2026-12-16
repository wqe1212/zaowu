'use strict';
/**
 * 动态分镜帧「前景非空」守卫（ZW-P1-PRO-HEADLESS-COMFY 高负载偶发空白帧根治）：
 * - 抓图后对前景显示区（y=80..790 / 1080p，按高度等比换算）做像素级检测：
 *   亮度标准差 lumaStd 与 4-bit 颜色桶数量；只有背景渐变/纯背景的空帧会被判为空白（FRAME_FOREGROUND_EMPTY）。
 * - 抓图失败（空白/丢前景）时自动重试，最多 3 次；连续 3 次空白直接抛错，绝不把空帧写入磁盘。
 * - 被 electron/services/scene-frame-renderer.cjs（真实渲染兜底）与 scripts/check-video-foreground.cjs（成片抽帧 E2E 检测）
 *   共用，阈值一致；纯函数，不依赖 Electron，可单测。
 */

const FG_MIN_LUMA_STD = 10;
const FG_MIN_COLOR_BUCKETS = 24;
const FG_Y0_RATIO = 80 / 1080;
const FG_Y1_RATIO = 790 / 1080;
const FG_MAX_ATTEMPTS = 3;

function defaultSleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/**
 * 评估像素缓冲的前景非空程度。
 * @param {Buffer|Uint8Array} pixels 像素缓冲
 * @param {object} opts { width, height, format: 'bgra'|'rgba'|'rgb24'|'bgr24', step?, y0?, y1?, minLumaStd?, minColorBuckets? }
 * @returns {{ok:boolean, code:string, lumaStd:number, colorBuckets:number, sampled:number, y0:number, y1:number, step:number, region:{x:number,y:number,width:number,height:number}, thresholds:{minLumaStd:number,minColorBuckets:number}}}
 */
function evaluateForegroundPixels(pixels, opts = {}) {
  const width = Math.max(0, Math.floor(Number(opts.width) || 0));
  const height = Math.max(0, Math.floor(Number(opts.height) || 0));
  const format = String(opts.format || 'bgra').toLowerCase();
  const channels = (format === 'rgb24' || format === 'bgr24') ? 3 : (format === 'bgra' || format === 'rgba') ? 4 : 0;
  const step = Math.max(1, Math.floor(Number(opts.step) || Math.max(1, Math.round(width / 480))));
  const y0 = opts.y0 !== undefined ? Math.max(0, Math.floor(Number(opts.y0))) : Math.round(height * FG_Y0_RATIO);
  const y1 = opts.y1 !== undefined ? Math.min(height, Math.ceil(Number(opts.y1))) : Math.round(height * FG_Y1_RATIO);
  const minLumaStd = opts.minLumaStd !== undefined ? Number(opts.minLumaStd) : FG_MIN_LUMA_STD;
  const minColorBuckets = opts.minColorBuckets !== undefined ? Number(opts.minColorBuckets) : FG_MIN_COLOR_BUCKETS;
  const thresholds = { minLumaStd, minColorBuckets };
  const region = { x: 0, y: y0, width, height: Math.max(0, y1 - y0) };
  const base = { y0, y1, step, region, thresholds };
  if (!channels || width < 1 || height < 1 || y1 <= y0) {
    return { ok: false, code: 'FRAME_PIXEL_OPTIONS_INVALID', lumaStd: 0, colorBuckets: 0, sampled: 0, ...base };
  }
  const need = width * height * channels;
  if (!pixels || typeof pixels.length !== 'number' || pixels.length < need) {
    return { ok: false, code: 'FRAME_PIXEL_BUFFER_INVALID', lumaStd: 0, colorBuckets: 0, sampled: 0, pixelsExpected: need, pixelsActual: pixels ? pixels.length : 0, ...base };
  }
  const buckets = new Set();
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = y0; y < y1; y += step) {
    const rowBase = y * width;
    for (let x = 0; x < width; x += step) {
      const i = (rowBase + x) * channels;
      const c0 = pixels[i]; const c1 = pixels[i + 1]; const c2 = pixels[i + 2];
      let r; let g; let b;
      if (format === 'rgb24' || format === 'rgba') { r = c0; g = c1; b = c2; }
      else { b = c0; g = c1; r = c2; } // bgr24 / bgra
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      sum += luma; sumSq += luma * luma; n += 1;
      buckets.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
    }
  }
  const mean = n ? sum / n : 0;
  const variance = n ? Math.max(0, sumSq / n - mean * mean) : 0;
  const lumaStd = Math.round(Math.sqrt(variance) * 100) / 100;
  const colorBuckets = buckets.size;
  const ok = n > 0 && lumaStd >= minLumaStd && colorBuckets >= minColorBuckets;
  return { ok, code: ok ? '' : 'FRAME_FOREGROUND_EMPTY', lumaStd, colorBuckets, sampled: n, ...base };
}

/**
 * 评估 Electron nativeImage（BGRA toBitmap）。裁切前景区 [y0, y1) 后检测；image 尺寸应与实际截图一致。
 */
function validateForegroundImage(image, opts = {}) {
  const size = image.getSize();
  const width = size.width; const height = size.height;
  const y0 = Math.max(0, Math.floor(height * FG_Y0_RATIO));
  const y1 = Math.min(height, Math.round(height * FG_Y1_RATIO));
  const cropH = Math.max(1, y1 - y0);
  const cropped = image.crop({ x: 0, y: y0, width, height: cropH });
  const bitmap = cropped.toBitmap();
  const res = evaluateForegroundPixels(bitmap, {
    width, height: cropH, format: 'bgra',
    step: Math.max(1, Math.round(width / 480)),
    y0: 0, y1: cropH,
    minLumaStd: opts.minLumaStd !== undefined ? opts.minLumaStd : FG_MIN_LUMA_STD,
    minColorBuckets: opts.minColorBuckets !== undefined ? opts.minColorBuckets : FG_MIN_COLOR_BUCKETS,
  });
  return { ...res, y0, y1, region: { x: 0, y: y0, width, height: cropH } };
}

/**
 * 抓图 + 前景非空校验 + 自动重试（最多 maxAttempts 次，默认 3）。
 * - capture(attempt) -> image
 * - evaluate(image, attempt) -> { ok, ... }
 * - onRetry(failedAttempt, lastEvaluation) 在第 2..maxAttempts 次抓图前调用（用于 invalidate/重载/等待重绘）
 * 返回 { image, foreground:{ ok,...,attempts }, attempts }；连续失败抛 FRAME_FOREGROUND_EMPTY。
 */
async function captureStableFrame({ capture, evaluate, onRetry, maxAttempts = FG_MAX_ATTEMPTS, sleep = defaultSleep } = {}) {
  if (typeof capture !== 'function' || typeof evaluate !== 'function') throw new Error('captureStableFrame 需要 capture 与 evaluate 回调');
  const limit = Math.max(1, Math.floor(Number(maxAttempts) || FG_MAX_ATTEMPTS));
  let lastEval = null;
  for (let attempt = 1; attempt <= limit; attempt += 1) {
    if (attempt > 1) {
      try {
        if (typeof onRetry === 'function') await onRetry(attempt - 1, lastEval);
        else await sleep(120 * (attempt - 1));
      } catch { /* 重试准备失败不阻断下一次 capture */ }
    }
    const image = await capture(attempt);
    const ev = evaluate(image, attempt) || { ok: false, code: 'FRAME_FOREGROUND_EMPTY' };
    if (ev.ok) return { image, foreground: { ...ev, attempts: attempt }, attempts: attempt };
    lastEval = ev;
  }
  const err = new Error(`动态分镜帧前景非空校验失败（连续 ${limit} 次截到空白/丢前景）：lumaStd=${lastEval ? lastEval.lumaStd : 'n/a'}，颜色桶=${lastEval ? lastEval.colorBuckets : 'n/a'}`);
  err.code = 'FRAME_FOREGROUND_EMPTY';
  err.attempts = limit;
  err.foreground = lastEval || null;
  throw err;
}

module.exports = {
  FG_MIN_LUMA_STD,
  FG_MIN_COLOR_BUCKETS,
  FG_Y0_RATIO,
  FG_Y1_RATIO,
  FG_MAX_ATTEMPTS,
  evaluateForegroundPixels,
  validateForegroundImage,
  captureStableFrame,
};
