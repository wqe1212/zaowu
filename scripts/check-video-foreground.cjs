#!/usr/bin/env node
'use strict';
/**
 * 成片帧「前景非空」检测（E2E 成片帧检测脚本）：
 *   node scripts/check-video-foreground.cjs --video <1080p.mp4> [--video ...] --ffmpeg-dir <binDir> [--out-dir <framesDir>] [--out <report.json>]
 *   node scripts/check-video-foreground.cjs --png <frame.png> [--png ...] --ffmpeg-dir <binDir>
 * 对每支成片按 6 镜中点抽帧（PNG 留证），缩放到 480×270 RGB24 后调用共享前景非空判据
 * （shared/frame-foreground-check.cjs：lumaStd ≥ 10 且 4-bit 颜色桶 ≥ 24，只看前景显示区 y=80..790/1080p），
 * 防止高负载下「只剩底部烧录字幕、前景全空」的静默空白帧通过验收。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { evaluateForegroundPixels, FG_MIN_LUMA_STD, FG_MIN_COLOR_BUCKETS } = require('../shared/frame-foreground-check.cjs');

function resolveFfmpeg(dir = '') {
  const exe = (n) => (process.platform === 'win32' ? `${n}.exe` : n);
  return {
    ffmpegPath: dir ? path.join(dir, exe('ffmpeg')) : exe('ffmpeg'),
    ffprobePath: dir ? path.join(dir, exe('ffprobe')) : exe('ffprobe'),
  };
}

function probeDurationSec(videoPath, ffprobePath) {
  const r = spawnSync(ffprobePath, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', videoPath], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  const dur = Number(String(r.stdout || '').trim());
  return Number.isFinite(dur) && dur > 0 ? dur : 0;
}

/** 把一张帧图片（PNG/JPG）缩放为 width×height RGB24 rawvideo 并做前景非空检测。 */
function analyzeFramePng(framePath, opts = {}) {
  const width = Number(opts.width) || 480;
  const height = Number(opts.height) || 270;
  const { ffmpegPath } = resolveFfmpeg(opts.ffmpegDir || '');
  const r = spawnSync(ffmpegPath, ['-v', 'error', '-i', framePath, '-vf', `scale=${width}:${height}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true, timeout: 60000, maxBuffer: width * height * 3 + 4 * 1024 * 1024 });
  if (r.status !== 0 || !r.stdout) {
    const stderr = String(r.stderr || '').slice(-500);
    return { ok: false, code: 'FFMPEG_FRAME_DECODE_FAILED', error: `帧图片解码失败（${path.basename(framePath)}）：${stderr}`, lumaStd: null, colorBuckets: null, sampled: 0, thresholds: { minLumaStd: FG_MIN_LUMA_STD, minColorBuckets: FG_MIN_COLOR_BUCKETS } };
  }
  const buf = Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.from(r.stdout);
  const ev = evaluateForegroundPixels(buf, { width, height, format: 'rgb24', step: 1 });
  return ev;
}

/**
 * 对单支成片按 shots 等分中点抽帧并逐帧检测前景非空。
 * @returns {{ok:boolean,label:string,videoPath:string,durationSec:number,shotCount:number,failedShots:number[],minLumaStd:number,minColorBuckets:number,frames:Array,thresholds:object,checkedAt:string}}
 */
function extractAndCheckVideo({ videoPath, ffmpegDir = '', ffmpegPath = '', ffprobePath = '', outDir = '', label = '', shots = 6, width = 480, height = 270 } = {}) {
  const bins = resolveFfmpeg(ffmpegDir);
  const ffmpeg = ffmpegPath || bins.ffmpegPath;
  const ffprobe = ffprobePath || bins.ffprobePath;
  const shotCount = Math.max(1, Math.floor(Number(shots) || 6));
  const durationSec = probeDurationSec(videoPath, ffprobe);
  const tmpOwn = outDir ? '' : fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-fg-frames-'));
  const framesDir = outDir || tmpOwn;
  fs.mkdirSync(framesDir, { recursive: true });
  const frames = [];
  try {
    for (let i = 1; i <= shotCount; i += 1) {
      const atSec = Math.max(0, Math.min(Math.max(0, durationSec - 0.05), durationSec * ((i - 0.5) / shotCount)));
      const pngPath = path.join(framesDir, `shot-${String(i).padStart(2, '0')}-mid.png`);
      const ex = spawnSync(ffmpeg, ['-v', 'error', '-y', '-ss', atSec.toFixed(3), '-i', videoPath, '-frames:v', '1', pngPath], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
      let ev; let pngBytes = 0;
      if (ex.status !== 0 || !fs.existsSync(pngPath)) {
        ev = { ok: false, code: 'FFMPEG_EXTRACT_FAILED', error: `抽帧失败：${String(ex.stderr || '').slice(-300)}`, lumaStd: null, colorBuckets: null, sampled: 0 };
      } else {
        pngBytes = fs.statSync(pngPath).size;
        ev = analyzeFramePng(pngPath, { ffmpegDir, ffmpegPath: ffmpeg, width, height });
      }
      frames.push({
        shotNo: i, atSec: Number(atSec.toFixed(3)), pngPath, pngBytes,
        ok: ev.ok === true, code: ev.code || '', lumaStd: ev.lumaStd === undefined ? null : ev.lumaStd, colorBuckets: ev.colorBuckets === undefined ? null : ev.colorBuckets,
        sampled: ev.sampled || 0, region: ev.region || null,
      });
    }
  } finally {
    if (tmpOwn) { try { fs.rmSync(tmpOwn, { recursive: true, force: true }); } catch { /* ignore */ } }
  }
  const failedShots = frames.filter((f) => !f.ok).map((f) => f.shotNo);
  const lumaVals = frames.map((f) => f.lumaStd).filter((v) => typeof v === 'number');
  const bucketVals = frames.map((f) => f.colorBuckets).filter((v) => typeof v === 'number');
  return {
    ok: frames.length === shotCount && failedShots.length === 0,
    label: label || path.basename(videoPath, path.extname(videoPath)),
    videoPath, durationSec, shotCount, failedShots,
    minLumaStd: lumaVals.length === frames.length ? Math.min(...lumaVals) : null,
    minColorBuckets: bucketVals.length === frames.length ? Math.min(...bucketVals) : null,
    frames,
    thresholds: { minLumaStd: FG_MIN_LUMA_STD, minColorBuckets: FG_MIN_COLOR_BUCKETS },
    checkedAt: new Date().toISOString(),
  };
}

function parseCliArgs(tokens) {
  const out = { video: [], png: [] };
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (!t.startsWith('--')) continue;
    const eq = t.indexOf('=');
    const key = eq > 0 ? t.slice(2, eq) : t.slice(2);
    const val = eq > 0 ? t.slice(eq + 1) : (tokens[i + 1] !== undefined && !tokens[i + 1].startsWith('--') ? tokens[++i] : true);
    if (key === 'video') out.video.push(String(val));
    else if (key === 'png') out.png.push(String(val));
    else out[key] = val;
  }
  return out;
}

function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const ffmpegDir = args['ffmpeg-dir'] ? path.resolve(String(args['ffmpeg-dir'])) : '';
  const report = { ok: true, mode: '', videos: [], pngs: [], thresholds: { minLumaStd: FG_MIN_LUMA_STD, minColorBuckets: FG_MIN_COLOR_BUCKETS }, checkedAt: new Date().toISOString() };
  if (args.png.length) {
    report.mode = 'png';
    for (const p of args.png) {
      const ev = analyzeFramePng(path.resolve(p), { ffmpegDir });
      report.pngs.push({ pngPath: path.resolve(p), bytes: fs.existsSync(p) ? fs.statSync(p).size : 0, ...ev });
    }
    report.ok = report.pngs.every((x) => x.ok === true);
  } else if (args.video.length) {
    report.mode = 'video';
    const baseOut = args['out-dir'] ? path.resolve(String(args['out-dir'])) : '';
    args.video.forEach((v, idx) => {
      const vp = path.resolve(v);
      const label = String(args.label || '') || path.basename(vp, path.extname(vp));
      const outDir = baseOut ? path.join(baseOut, label) : '';
      report.videos.push(extractAndCheckVideo({ videoPath: vp, ffmpegDir, outDir, label: args.label ? `${label}-${idx + 1}` : label, shots: Number(args.shots || 6) }));
    });
    report.ok = report.videos.length > 0 && report.videos.every((x) => x.ok === true);
  } else {
    console.error('用法：node scripts/check-video-foreground.cjs --video <mp4> [...] | --png <png> [...] [--ffmpeg-dir <dir>] [--out-dir <dir>] [--out <report.json>]');
    process.exit(2);
  }
  if (args.out) {
    fs.mkdirSync(path.dirname(path.resolve(String(args.out))), { recursive: true });
    fs.writeFileSync(path.resolve(String(args.out)), JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  console.log(JSON.stringify({ ok: report.ok, mode: report.mode, videos: report.videos.map((v) => ({ label: v.label, ok: v.ok, shotCount: v.shotCount, failedShots: v.failedShots, minLumaStd: v.minLumaStd, minColorBuckets: v.minColorBuckets })), pngs: report.pngs.map((p) => ({ pngPath: p.pngPath, ok: p.ok, lumaStd: p.lumaStd, colorBuckets: p.colorBuckets, code: p.code })) }));
  process.exit(report.ok ? 0 : 2);
}

if (require.main === module) main();

module.exports = { resolveFfmpeg, probeDurationSec, analyzeFramePng, extractAndCheckVideo };
