'use strict';
/**
 * 动态分镜帧「前景非空」守卫防回归测试（高负载偶发空白帧根治）：
 * - 只有背景渐变/仅底部有字幕的空帧必须判为空白（FRAME_FOREGROUND_EMPTY），带前景色块/文字的帧通过；
 * - 支持 BGRA（Electron nativeImage.toBitmap）/ RGBA / RGB24；
 * - captureStableFrame：空白自动重试最多 3 次，连续 3 次空白抛 FRAME_FOREGROUND_EMPTY；
 * - scene-frame-renderer 必须真正接入共享守卫（不是只写了个未使用模块）。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fg = require('../shared/frame-foreground-check.cjs');

/** 模拟只有深色背景渐变的空帧（RGBA） */
function makeBlankRgba(width, height) {
  const buf = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const t = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      buf[i] = Math.round(5 + 10 * t);
      buf[i + 1] = Math.round(13 + 14 * t);
      buf[i + 2] = Math.round(26 + 18 * t);
      buf[i + 3] = 255;
    }
  }
  return buf;
}
function fillRectRgba(buf, width, x0, y0, x1, y1, fn) {
  for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) {
    const i = (y * width + x) * 4; const [r, g, b] = fn(x, y); buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = 255;
  }
}
/** 背景 + 多色块/文字条纹的「有前景」帧 */
function makeRichRgba(width, height) {
  const buf = makeBlankRgba(width, height);
  const bands = 48;
  for (let band = 0; band < bands; band += 1) {
    const x0 = Math.floor(width * 0.06) + band * Math.floor((width * 0.86) / bands);
    const x1 = Math.floor(width * 0.06) + (band + 1) * Math.floor((width * 0.86) / bands);
    fillRectRgba(buf, width, x0, Math.floor(height * 0.2), x1, Math.floor(height * 0.36), () => [(band * 37 + 60) % 256, (band * 71 + 40) % 256, (band * 23 + 120) % 256]);
  }
  fillRectRgba(buf, width, Math.floor(width * 0.1), Math.floor(height * 0.48), Math.floor(width * 0.9), Math.floor(height * 0.6), (x) => [240 - (x % 3) * 9, 235, 222]);
  return buf;
}
function rgbaToRgb24(rgba, width, height) {
  const out = Buffer.alloc(width * height * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) { out[j] = rgba[i]; out[j + 1] = rgba[i + 1]; out[j + 2] = rgba[i + 2]; }
  return out;
}
function rgbaToBgra(rgba) {
  const out = Buffer.alloc(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) { out[i] = rgba[i + 2]; out[i + 1] = rgba[i + 1]; out[i + 2] = rgba[i]; out[i + 3] = rgba[i + 3]; }
  return out;
}
function fakeNativeImageFromRgba(width, height, rgba) {
  return {
    getSize: () => ({ width, height }),
    crop: ({ x, y, width: cw, height: ch }) => ({
      getSize: () => ({ width: cw, height: ch }),
      toBitmap: () => {
        const out = Buffer.alloc(cw * ch * 4);
        for (let yy = 0; yy < ch; yy += 1) for (let xx = 0; xx < cw; xx += 1) {
          const si = ((y + yy) * width + (x + xx)) * 4; const di = (yy * cw + xx) * 4;
          out[di] = rgba[si + 2]; out[di + 1] = rgba[si + 1]; out[di + 2] = rgba[si]; out[di + 3] = rgba[si + 3];
        }
        return out;
      },
    }),
  };
}

test('前景非空检测：纯背景/仅底部字幕的空帧判空白，带前景色块与文字的帧判通过；BGRA/RGBA/RGB24 一致', () => {
  const w = 480; const h = 270;
  const blank = makeBlankRgba(w, h);
  const e1 = fg.evaluateForegroundPixels(blank, { width: w, height: h, format: 'rgba', step: 1 });
  assert.equal(e1.ok, false); assert.equal(e1.code, 'FRAME_FOREGROUND_EMPTY');
  assert.ok(e1.lumaStd < fg.FG_MIN_LUMA_STD, `空帧 lumaStd=${e1.lumaStd} 应低于阈值`); assert.ok(e1.colorBuckets < fg.FG_MIN_COLOR_BUCKETS);
  // 前景区空白、只有底部烧录字幕带（y≥0.82h）有高亮白字：仍必须判空白（检测只看 y=80..790 前景区）
  const subtitleOnly = makeBlankRgba(w, h);
  fillRectRgba(subtitleOnly, w, 60, Math.floor(h * 0.84), 420, Math.floor(h * 0.9), () => [250, 250, 250]);
  fillRectRgba(subtitleOnly, w, 90, Math.floor(h * 0.9), 390, Math.floor(h * 0.94), () => [250, 250, 250]);
  const eSub = fg.evaluateForegroundPixels(subtitleOnly, { width: w, height: h, format: 'rgba', step: 1 });
  assert.equal(eSub.ok, false, '只有底部字幕、前景为空必须判失败');
  assert.ok(eSub.colorBuckets < fg.FG_MIN_COLOR_BUCKETS);

  const rich = makeRichRgba(w, h);
  const e2 = fg.evaluateForegroundPixels(rich, { width: w, height: h, format: 'rgba', step: 1 });
  assert.equal(e2.ok, true); assert.ok(e2.lumaStd >= fg.FG_MIN_LUMA_STD); assert.ok(e2.colorBuckets >= fg.FG_MIN_COLOR_BUCKETS);
  const e3 = fg.evaluateForegroundPixels(rgbaToRgb24(rich, w, h), { width: w, height: h, format: 'rgb24', step: 1 });
  assert.equal(e3.ok, true); assert.ok(Math.abs(e3.lumaStd - e2.lumaStd) < 0.01); assert.equal(e3.colorBuckets, e2.colorBuckets);
  const e4 = fg.evaluateForegroundPixels(rgbaToBgra(rich), { width: w, height: h, format: 'bgra', step: 1 });
  assert.equal(e4.ok, true); assert.ok(Math.abs(e4.lumaStd - e2.lumaStd) < 0.01); assert.equal(e4.colorBuckets, e2.colorBuckets);
  // 空帧的 BGRA 同样判空白
  const eBlankBgra = fg.evaluateForegroundPixels(rgbaToBgra(blank), { width: w, height: h, format: 'bgra', step: 1 });
  assert.equal(eBlankBgra.ok, false);
  // 非法参数/缓冲区
  assert.equal(fg.evaluateForegroundPixels(Buffer.alloc(10), { width: w, height: h, format: 'rgb24' }).code, 'FRAME_PIXEL_BUFFER_INVALID');
  assert.equal(fg.evaluateForegroundPixels(blank, { width: w, height: h, format: 'unknown' }).code, 'FRAME_PIXEL_OPTIONS_INVALID');
});

test('validateForegroundImage：裁切前景区 y=80..790/1080p 等比区域后检测（empty 失败 / rich 通过）', () => {
  const w = 480; const h = 270;
  const blank = makeBlankRgba(w, h);
  fillRectRgba(blank, w, 60, Math.floor(h * 0.84), 420, Math.floor(h * 0.9), () => [250, 250, 250]);
  const evBlank = fg.validateForegroundImage(fakeNativeImageFromRgba(w, h, blank));
  assert.equal(evBlank.ok, false); assert.equal(evBlank.code, 'FRAME_FOREGROUND_EMPTY');
  assert.equal(evBlank.y0, 20); assert.equal(evBlank.y1, 198); assert.equal(evBlank.region.height, 178);
  const evRich = fg.validateForegroundImage(fakeNativeImageFromRgba(w, h, makeRichRgba(w, h)));
  assert.equal(evRich.ok, true); assert.equal(evRich.y0, 20); assert.equal(evRich.y1, 198);
  assert.ok(evRich.lumaStd >= fg.FG_MIN_LUMA_STD); assert.ok(evRich.colorBuckets >= fg.FG_MIN_COLOR_BUCKETS);
});

test('captureStableFrame：前两次空白、第三次正常自动重试成功；连续 3 次空白抛 FRAME_FOREGROUND_EMPTY 不写空帧', async () => {
  const blankImg = { id: 'blank' }; const goodImg = { id: 'good' };
  const retryCalls = [];
  const res = await fg.captureStableFrame({
    maxAttempts: 3,
    capture: async (attempt) => (attempt < 3 ? blankImg : goodImg),
    evaluate: (img) => (img === goodImg
      ? { ok: true, lumaStd: 42.5, colorBuckets: 350 }
      : { ok: false, code: 'FRAME_FOREGROUND_EMPTY', lumaStd: 4.71, colorBuckets: 6 }),
    onRetry: async (n, last) => { retryCalls.push({ n, lastOk: last && last.ok, buckets: last && last.colorBuckets }); },
  });
  assert.equal(res.image, goodImg); assert.equal(res.attempts, 3); assert.equal(res.foreground.attempts, 3); assert.equal(res.foreground.ok, true);
  assert.deepEqual(retryCalls, [{ n: 1, lastOk: false, buckets: 6 }, { n: 2, lastOk: false, buckets: 6 }]);

  let badCaptures = 0; const badRetries = [];
  await assert.rejects(
    () => fg.captureStableFrame({
      maxAttempts: 3,
      capture: async () => { badCaptures += 1; return blankImg; },
      evaluate: () => ({ ok: false, code: 'FRAME_FOREGROUND_EMPTY', lumaStd: 4.1, colorBuckets: 6 }),
      onRetry: async (n) => { badRetries.push(n); },
    }),
    (err) => err.code === 'FRAME_FOREGROUND_EMPTY' && err.attempts === 3 && err.foreground && err.foreground.colorBuckets === 6 && /连续 3 次/.test(err.message),
  );
  assert.equal(badCaptures, 3, '最多抓 3 次（首次 + 2 次重试）'); assert.deepEqual(badRetries, [1, 2]);

  let firstOkCaptures = 0; let firstOkRetries = 0;
  const okRes = await fg.captureStableFrame({
    maxAttempts: 3,
    capture: async () => { firstOkCaptures += 1; return goodImg; },
    evaluate: () => ({ ok: true, lumaStd: 50, colorBuckets: 400 }),
    onRetry: async () => { firstOkRetries += 1; },
  });
  assert.equal(okRes.attempts, 1); assert.equal(firstOkCaptures, 1); assert.equal(firstOkRetries, 0);
});

test('scene-frame-renderer 已真正接入共享守卫（导出同一实现）', () => {
  const renderer = require('../electron/services/scene-frame-renderer.cjs');
  assert.equal(renderer.validateForegroundImage, fg.validateForegroundImage);
  assert.equal(renderer.captureStableFrame, fg.captureStableFrame);
  assert.equal(typeof renderer.settlePaint, 'function');
  assert.equal(typeof renderer.renderSceneFrames, 'function');
});
