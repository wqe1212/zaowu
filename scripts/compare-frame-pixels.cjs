#!/usr/bin/env node
'use strict';
/**
 * 抽帧像素对比工具（A/B 回灌主片 E2E 用）：
 *   node scripts/compare-frame-pixels.cjs --a <frame-a.png> --b <frame-b.png> [--ffmpeg-dir <binDir>] [--out <report.json>]
 * 用 FFmpeg 把两张帧图缩放为 480×270 RGB24 rawvideo，逐像素统计平均绝对差与显著变化像素占比
 * （任一通道差 > 16 记为显著变化），用于证明目标镜画面真实变化、未改镜头画面保持一致。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function resolveFfmpeg(dir = '') {
  const exe = (n) => (process.platform === 'win32' ? `${n}.exe` : n);
  return { ffmpegPath: dir ? path.join(dir, exe('ffmpeg')) : exe('ffmpeg') };
}

/** 解码任意帧图片为 width×height RGB24 原始像素。 */
function decodeRgb24(imagePath, { ffmpegDir = '', ffmpegPath = '', width = 480, height = 270 } = {}) {
  const ff = ffmpegPath || resolveFfmpeg(ffmpegDir).ffmpegPath;
  const r = spawnSync(ff, ['-v', 'error', '-i', imagePath, '-vf', `scale=${width}:${height}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true, timeout: 60000, maxBuffer: width * height * 3 + 4 * 1024 * 1024 });
  if (r.status !== 0 || !r.stdout) {
    const err = new Error(`帧图片解码失败（${path.basename(imagePath)}）：${String(r.stderr || '').slice(-300)}`);
    err.code = 'FRAME_DECODE_FAILED';
    throw err;
  }
  const buf = Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.from(r.stdout);
  if (buf.length < width * height * 3) {
    const err = new Error(`帧像素长度不足：${buf.length} < ${width * height * 3}`);
    err.code = 'FRAME_PIXEL_SHORT';
    throw err;
  }
  return buf;
}

/** 纯函数：比较两份等长 RGB24 缓冲区（可单测，不依赖 FFmpeg）。 */
function diffRgb24(a, b, width, height, { changedThreshold = 16 } = {}) {
  const totalPixels = width * height;
  const n = Math.min(a.length, b.length, totalPixels * 3);
  let sumAbs = 0; let maxAbs = 0; let changedPixels = 0;
  for (let i = 0; i < n; i += 3) {
    const dr = Math.abs(a[i] - b[i]); const dg = Math.abs(a[i + 1] - b[i + 1]); const db = Math.abs(a[i + 2] - b[i + 2]);
    sumAbs += dr + dg + db;
    const m = Math.max(dr, dg, db);
    if (m > maxAbs) maxAbs = m;
    if (m > changedThreshold) changedPixels += 1;
  }
  const samples = Math.max(1, Math.floor(n / 3));
  return {
    totalPixels,
    comparedPixels: samples,
    meanAbsDiff: Number((sumAbs / (samples * 3)).toFixed(4)),
    maxAbsDiff: maxAbs,
    changedPixels,
    changedPixelRatio: Number((changedPixels / totalPixels).toFixed(6)),
    changedThreshold,
    identical: changedPixels === 0 && maxAbs === 0,
  };
}

function compareFrameImages(aPath, bPath, opts = {}) {
  const width = Number(opts.width) || 480; const height = Number(opts.height) || 270;
  const a = decodeRgb24(aPath, { ...opts, width, height });
  const b = decodeRgb24(bPath, { ...opts, width, height });
  return { a: aPath, b: bPath, width, height, ...diffRgb24(a, b, width, height, opts) };
}

function parseArgs(tokens) {
  const out = {};
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]; if (!t.startsWith('--')) continue;
    const eq = t.indexOf('=');
    if (eq > 0) out[t.slice(2, eq)] = t.slice(eq + 1);
    else if (tokens[i + 1] !== undefined && !tokens[i + 1].startsWith('--')) { out[t.slice(2)] = tokens[i + 1]; i += 1; } else out[t.slice(2)] = true;
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.a || !args.b) {
    console.error('用法：node scripts/compare-frame-pixels.cjs --a <frame-a.png> --b <frame-b.png> [--ffmpeg-dir <dir>] [--out <report.json>]');
    process.exit(2);
  }
  try {
    const report = { ok: true, ...compareFrameImages(path.resolve(String(args.a)), path.resolve(String(args.b)), { ffmpegDir: args['ffmpeg-dir'] ? path.resolve(String(args['ffmpeg-dir'])) : '' }), checkedAt: new Date().toISOString() };
    if (args.out) { fs.mkdirSync(path.dirname(path.resolve(String(args.out))), { recursive: true }); fs.writeFileSync(path.resolve(String(args.out)), JSON.stringify(report, null, 2) + '\n', 'utf8'); }
    console.log(JSON.stringify(report));
    process.exit(0);
  } catch (e) {
    console.error(JSON.stringify({ ok: false, code: e.code || 'COMPARE_FAILED', error: String(e.message || e) }));
    process.exit(2);
  }
}

if (require.main === module) main();

module.exports = { resolveFfmpeg, decodeRgb24, diffRgb24, compareFrameImages };
