'use strict';
/**
 * 无头 Electron worker：
 *   electron electron/workers/headless-worker.cjs --job <job.json>
 * 在 Electron 主进程内复用 createSandboxService（真实动态/预览帧渲染 + 本机 TTS + 真实 FFmpeg），
 * 执行 compose / redo / export，并把结构化结果写到 job.resultPath（CLI 读取；不依赖 stdout）。
 */
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ROOT = path.resolve(__dirname, '../..');

function arg(name) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : '';
}
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function fileInfo(file) {
  if (!file || !fs.existsSync(file)) return { exists: false };
  const buf = fs.readFileSync(file);
  return { exists: true, bytes: buf.length, sha256: sha256(buf) };
}
function writeResult(file, result) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(result, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) { console.error('writeResult failed', e.message); }
}

function resolveFfmpeg(dir) {
  const isWin = process.platform === 'win32';
  const exe = (n) => (isWin ? `${n}.exe` : n);
  if (dir) {
    const ff = path.join(dir, exe('ffmpeg')); const fp = path.join(dir, exe('ffprobe'));
    if (fs.existsSync(ff) && fs.existsSync(fp)) return { ok: true, ffmpegPath: ff, ffprobePath: fp };
  }
  return { ok: false, ffmpegPath: '', ffprobePath: '' };
}

function collectResult(state, action, extra = {}) {
  const { verifyChecksums } = require('../services/delivery-package.cjs');
  const comp = state.compose || {};
  const delivery = state.delivery || {};
  const frameSource = (Array.isArray(state.frames?.dynamicFrames) && state.frames.dynamicFrames.length)
    ? state.frames.dynamicFrames
    : (Array.isArray(state.frames?.staticSceneFrames) ? state.frames.staticSceneFrames : []);
  const frames = frameSource.map((f) => ({
    ...fileInfo(f.path), shotNo: f.shotNo, path: f.path, maxFgBottom: f.maxFgBottom ?? null,
    assetVersion: f.assetVersion || '', assetSha256: f.assetSha256 || '', assetAction: f.assetAction || '',
    basePath: f.basePath || '', baseSha256: f.baseSha256 || '',
  }));
  const wavs = (state.voice?.tracks || []).map((t) => ({
    shotNo: t.shotNo, path: t.audioPath, ...fileInfo(t.audioPath),
    voiceId: t.voiceId || '', engineUsed: t.engineUsed || '', speakerId: t.speakerId || '', speakerName: t.speakerName || '',
    text: t.text || '', durationSec: Number(t.durationSec) || 0,
  }));
  let srtText = '';
  try { srtText = comp.srtPath && fs.existsSync(comp.srtPath) ? fs.readFileSync(comp.srtPath, 'utf8') : ''; } catch { /* ignore */ }
  let verify = { ok: false, checkedCount: 0, totalFilesExcludingChecksums: 0, unchecked: [], errors: ['unpackDir 不存在'] };
  try {
    if (delivery.unpackDir && fs.existsSync(path.join(delivery.unpackDir, 'checksums.txt'))) {
      const v = verifyChecksums(delivery.unpackDir);
      const walk = (dir, rel) => {
        const out = [];
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          const r = rel ? `${rel}/${ent.name}` : ent.name;
          if (ent.isDirectory()) out.push(...walk(path.join(dir, ent.name), r));
          else out.push(r);
        }
        return out;
      };
      const all = walk(delivery.unpackDir, '').filter((n) => n !== 'checksums.txt');
      const checked = v.checked || [];
      const unchecked = all.filter((n) => !checked.includes(n));
      verify = { ok: v.ok === true && unchecked.length === 0, checkedCount: checked.length, totalFilesExcludingChecksums: all.length, unchecked, errors: v.errors || [] };
    }
  } catch (e) { verify = { ok: false, checkedCount: 0, totalFilesExcludingChecksums: 0, unchecked: [], errors: [String(e.message || e)] }; }
  const mp4 = fileInfo(comp.mp4Path);
  const zip = fileInfo(delivery.zipPath);
  return {
    ok: true, action, runId: state.runId, stage: state.stage || '', sceneId: state.sceneId || '',
    projectTitle: state.projectTitle || '',
    videoPath: comp.mp4Path || '', videoSha256: mp4.sha256 || '', videoBytes: mp4.bytes || 0,
    durationSec: Number(comp.durationSec) || 0, width: Number(comp.width) || 0, height: Number(comp.height) || 0,
    framesMode: comp.framesMode || '', motionMode: comp.motionMode || '', fastLane: comp.fastLane === true, subtitleMode: comp.subtitleMode || '',
    posterPath: comp.posterPath || '', poster: fileInfo(comp.posterPath),
    srtPath: comp.srtPath || '', srtText,
    frames, wavs,
    tracks: (state.voice?.tracks || []).map((t) => ({ shotNo: t.shotNo, voiceId: t.voiceId || '', engineUsed: t.engineUsed || '', speakerId: t.speakerId || '', speakerName: t.speakerName || '', text: t.text || '', durationSec: Number(t.durationSec) || 0, audioPath: t.audioPath || '' })),
    shots: (state.shots || []).map((s) => ({ shotNo: s.shotNo, subtitle: s.subtitle, narration: s.narration, speakerId: s.speakerId || '', speakerName: s.speakerName || '', voiceLabel: s.voiceLabel || '' })),
    reviewLog: state.reviewLog || [],
    delivery: { zipPath: delivery.zipPath || '', zipName: delivery.zipName || '', bytes: zip.bytes || 0, zipSha256: zip.sha256 || '', files: delivery.files || [], unpackDir: delivery.unpackDir || '', deliveryChecksum: delivery.checksum || null, reviewSummary: delivery.reviewSummary || null, complianceSummary: delivery.complianceSummary || null },
    compliance: state.compliance || null,
    verify,
    counters: state.counters || {},
    ...extra,
  };
}

async function main() {
  const jobPath = arg('job');
  if (!jobPath) throw new Error('缺少 --job');
  const job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
  const resultPath = job.resultPath;
  const outRoot = job.outRoot;
  if (!resultPath || !outRoot) throw new Error('job 缺少 resultPath/outRoot');
  const ff = resolveFfmpeg(job.ffmpegDir || process.env.ZAOWU_FFMPEG_DIR || '');
  if (!ff.ok) {
    writeResult(resultPath, { ok: false, code: 'FFMPEG_MISSING', error: '未找到 FFmpeg/FFprobe：请通过 --ffmpeg-dir 指定包含 ffmpeg/ffprobe 的目录' });
    app.exit(2); return;
  }
  const { createSandboxService } = require('../services/sandbox-service.cjs');
  const svc = createSandboxService({
    getFfmpegInfo: () => ff,
    templatesDir: path.join(ROOT, 'workflows'),
    framesDir: path.join(ROOT, 'electron', 'assets', 'sandbox'),
    sceneFramesDir: path.join(ROOT, 'electron', 'assets', 'scenes'),
    getOutputBaseDir: () => outRoot,
  });
  const complianceOpts = {
    complianceMode: job.complianceMode || 'warn',
    complianceDictPath: job.complianceDictPath || '',
  };
  const failureOf = (r, fallbackCode, fallbackError) => ({
    ok: false, code: r.code || fallbackCode, error: r.error || fallbackError,
    ...(r.compliance ? { compliance: r.compliance, suggestions: r.suggestions || r.compliance.suggestions || [] } : {}),
  });
  let result;
  if (job.action === 'compose') {
    const r = await svc.quickCompose({ sceneId: job.sceneId, inputs: job.inputs || {}, projectTitle: job.projectTitle || '', ...complianceOpts });
    if (!r.ok) result = failureOf(r, 'COMPOSE_FAILED', 'compose failed');
    else {
      const ex = await svc.exportPack({ runId: r.state.runId, locale: 'zh-CN' });
      if (!ex.ok) result = { ok: false, code: ex.code || 'EXPORT_FAILED', error: ex.error || 'export failed', runId: r.state.runId };
      else result = collectResult(ex.state, 'compose');
    }
  } else if (job.action === 'redo') {
    const r = await svc.redoShot({ runId: job.runId, shotNo: Number(job.shotNo), line: job.line || '', speakerId: job.speakerId || '', reason: job.reason || '', voucher: job.voucher || null, ...complianceOpts });
    if (!r.ok) result = failureOf(r, 'REDO_FAILED', 'redo failed');
    else {
      const ex = await svc.exportPack({ runId: job.runId, locale: 'zh-CN' });
      if (!ex.ok) result = { ok: false, code: ex.code || 'EXPORT_FAILED', error: ex.error || 'export failed', runId: job.runId };
      else result = collectResult(ex.state, 'redo', { redo: r.redo || null });
    }
  } else if (job.action === 'applyShotAsset') {
    const r = await svc.applyShotAsset({
      runId: job.runId, shotNo: Number(job.shotNo), assetPath: job.assetPath || '', assetSha256: job.assetSha256 || '',
      version: job.version || '', label: job.label || '', reason: job.reason || '', action: job.composeAction || 'ab-apply', ...complianceOpts,
    });
    if (!r.ok) result = failureOf(r, 'ASSET_RECOMPOSE_FAILED', 'applyShotAsset failed');
    else {
      const ex = await svc.exportPack({ runId: job.runId, locale: 'zh-CN' });
      if (!ex.ok) result = { ok: false, code: ex.code || 'EXPORT_FAILED', error: ex.error || 'export failed', runId: job.runId };
      else result = collectResult(ex.state, 'applyShotAsset', { shotAsset: r.apply || null });
    }
  } else if (job.action === 'export') {
    const g = svc.get({ runId: job.runId });
    if (!g.ok) result = { ok: false, code: 'NOT_FOUND', error: '未找到该 run' };
    else {
      const ex = await svc.exportPack({ runId: job.runId, locale: 'zh-CN' });
      result = ex.ok ? collectResult(ex.state, 'export') : { ok: false, code: ex.code || 'EXPORT_FAILED', error: ex.error || 'export failed' };
    }
  } else if (job.action === 'longformCompose') {
    const { runLongformComposeJob } = require('../services/longform-service.cjs');
    result = await runLongformComposeJob({
      ...job,
      outDir: job.outDir || outRoot,
      ffmpegPath: ff.ffmpegPath,
      ffprobePath: ff.ffprobePath,
    });
  } else {
    result = { ok: false, code: 'BAD_ACTION', error: `未知 action：${job.action}` };
  }
  result.action = job.action;
  result.jobId = job.jobId || '';
  writeResult(resultPath, result);
  app.exit(result.ok ? 0 : 2);
}

app.on('window-all-closed', () => { /* keep alive until job done */ });
app.whenReady().then(() => {
  main().catch((err) => {
    const jobPath = arg('job');
    let resultPath = '';
    try { resultPath = JSON.parse(fs.readFileSync(jobPath, 'utf8')).resultPath; } catch { /* ignore */ }
    const r = { ok: false, code: 'WORKER_ERROR', error: String(err && err.stack ? err.stack : err) };
    if (resultPath) writeResult(resultPath, r);
    console.error('headless worker failed:', r.error);
    app.exit(2);
  });
});
