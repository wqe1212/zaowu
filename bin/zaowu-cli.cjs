#!/usr/bin/env node
'use strict';
/**
 * 造物无头矩阵 CLI
 *   zaowu-cli scenes | sops | version
 *   zaowu-cli compose  --out <dir> --row-json '<json>' | --row @file.json [--id id] [--ffmpeg-dir dir] [--force]
 *   zaowu-cli batch    --csv <file.csv> --out <dir> [--ffmpeg-dir dir] [--resume] [--force]
 *   zaowu-cli status   --out <dir> [--row id]
 *   zaowu-cli redo     --out <dir> --row id --shot N [--line text] [--speaker a|b] --reason text [--if-sha <sha256>] [--ffmpeg-dir dir]
 *   zaowu-cli export   --out <dir> [--row id] [--ffmpeg-dir dir]
 *   zaowu-cli comfy-run --out <dir> --url <comfyUrl> --shots 1,2,3 [--scene training] [--resume] [--no-resume]
 *   zaowu-cli ab-generate --out <dir> --url <comfyUrl> --shot N [--versions 2] [--force]
 *   zaowu-cli ab-select --out <dir> --shot N --version v2 [--apply --row id --reason text --if-sha <sha256> --ffmpeg-dir dir]
 *   zaowu-cli ab-apply  --out <dir> --row id --shot N --reason text --if-sha <sha256> [--ffmpeg-dir dir]
 *   zaowu-cli ab-undo   --out <dir> --shot N [--apply --row id --reason text --if-sha <sha256> --ffmpeg-dir dir]
 *   说明：ab-select / ab-apply / ab-undo 不带 --apply 只改 A/B 指针；带 --apply 时把选中版本素材回灌该镜动态帧并重新合成 1080P 主片
 *   （必须给出 --row 明确作用域、--reason 具体理由、--if-sha 当前成片 SHA-256 乐观锁；其余 5 镜动态帧与 6 镜 WAV 复用不变）。
 * 所有命令加 --json 时 stdout 只输出单个 JSON 结果（日志走 stderr）。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const core = require('../shared/headless-core.cjs');
const scenesMod = require('../shared/onboarding-scenes.cjs');
const ROOT = path.resolve(__dirname, '..');
const { sha256, fileSha256, readJson, writeJson, TEMPLATE_VERSION, parseCsv, validateAndNormalizeRow, diffShotFingerprints, ONBOARDING_SCENES, DYNAMIC_SCENE_IDS } = core;

function parseArgs(tokens) {
  const out = { _: [] };
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (!t.startsWith('--')) { out._.push(t); continue; }
    const eq = t.indexOf('=');
    if (eq > 0) { out[t.slice(2, eq)] = t.slice(eq + 1); continue; }
    const key = t.slice(2);
    if (tokens[i + 1] !== undefined && !String(tokens[i + 1]).startsWith('--')) { out[key] = tokens[i + 1]; i += 1; } else out[key] = true;
  }
  return out;
}
const now = () => new Date().toISOString();
class CliError extends Error { constructor(code, message, extra = {}, exitCode = 2) { super(message); this.code = code; this.extra = extra; this.exitCode = exitCode; } }
function fail(code, message, extra = {}, exitCode = 2) { throw new CliError(code, message, extra, exitCode); }
function resolveElectron() {
  if (process.env.ZAOWU_ELECTRON_BIN && fs.existsSync(process.env.ZAOWU_ELECTRON_BIN)) return process.env.ZAOWU_ELECTRON_BIN;
  try { const e = require('electron'); if (typeof e === 'string' && fs.existsSync(e)) return e; } catch { /* ignore */ }
  const local = path.join(ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
  if (fs.existsSync(local)) return local;
  throw new Error('未找到 Electron 可执行文件（可设置 ZAOWU_ELECTRON_BIN 或 ZAOWU_CLI_WORKER）');
}

function runWorkerJob(outDir, job) {
  const jobsDir = path.join(outDir, 'jobs');
  fs.mkdirSync(jobsDir, { recursive: true });
  const jobId = job.jobId || `${job.action}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const jobPath = path.join(jobsDir, `${jobId}.job.json`);
  const resultPath = path.join(jobsDir, `${jobId}.result.json`);
  const logPath = path.join(jobsDir, `${jobId}.log`);
  job.jobId = jobId; job.resultPath = resultPath;
  writeJson(jobPath, job);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.ZAOWU_FFMPEG_IGNORE_SYSTEM = '1';
  let cmd; let args;
  if (process.env.ZAOWU_CLI_WORKER) { cmd = process.execPath; args = [process.env.ZAOWU_CLI_WORKER, `--job=${jobPath}`]; }
  else { cmd = resolveElectron(); args = [path.join(ROOT, 'electron', 'workers', 'headless-worker.cjs'), `--job=${jobPath}`]; }
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: Number(process.env.ZAOWU_CLI_WORKER_TIMEOUT_MS) || 600000, windowsHide: true, env, maxBuffer: 16 * 1024 * 1024 });
  try { fs.writeFileSync(logPath, `cmd: ${cmd} ${args.join(' ')}\nexit: ${r.status}\n--- stdout ---\n${r.stdout || ''}\n--- stderr ---\n${r.stderr || ''}\n`, 'utf8'); } catch { /* ignore */ }
  const result = readJson(resultPath, null);
  if (!result) return { ok: false, code: 'WORKER_NO_RESULT', error: `worker 未写出结果（exit=${r.status}）`, workerExitCode: r.status, jobId, logPath };
  return { ...result, workerExitCode: r.status, jobId, logPath, jobPath };
}

function applyWorkerResult(rec, res, meta = {}) {
  Object.assign(rec, {
    status: 'ok', error: '', code: '',
    runId: res.runId, stage: res.stage || 'exported',
    videoPath: res.videoPath || '', videoSha256: res.videoSha256 || '', videoBytes: res.videoBytes || 0, durationSec: res.durationSec || 0,
    width: res.width || 0, height: res.height || 0, framesMode: res.framesMode || '', motionMode: res.motionMode || '',
    fastLane: res.fastLane === true, subtitleMode: res.subtitleMode || '', posterPath: res.posterPath || '',
    srtPath: res.srtPath || '', frames: res.frames || [], wavs: res.wavs || [], tracks: res.tracks || [], shots: res.shots || rec.shots || [],
    reviewLog: res.reviewLog || [], delivery: res.delivery || {}, verify: res.verify || null,
    framesFingerprints: (res.frames || []).map((f) => ({ shotNo: f.shotNo, path: f.path || '', sha256: f.sha256 || '', bytes: f.bytes || 0, assetVersion: f.assetVersion || '', assetSha256: f.assetSha256 || '', basePath: f.basePath || '', baseSha256: f.baseSha256 || '' })),
    wavFingerprints: (res.wavs || []).map((w) => ({ shotNo: w.shotNo, sha256: w.sha256 || '', bytes: w.bytes || 0, voiceId: w.voiceId || '', speakerId: w.speakerId || '' })),
    zipPath: (res.delivery || {}).zipPath || '', zipSha256: (res.delivery || {}).zipSha256 || '', zipBytes: (res.delivery || {}).bytes || 0,
    reused: meta.reused === true, workerInvoked: meta.workerInvoked !== false, workerCallsDelta: meta.workerInvoked === false ? 0 : 1,
    incremental: meta.incremental || rec.incremental || 'row', recomputedShots: meta.recomputedShots || rec.recomputedShots || [1, 2, 3, 4, 5, 6],
    updatedAt: now(),
  });
  if (res.redo) rec.lastRedo = res.redo;
  if (res.shotAsset) rec.lastShotAsset = res.shotAsset;
  return rec;
}

function rowFromNormalized(normalized, rawRow, rowIndex) {
  return {
    rowId: normalized.rowId, rowIndex, lineNo: rawRow.__line || null, sceneId: normalized.sceneId, frameMode: normalized.frameMode,
    brand: normalized.brand, title: normalized.title, spec: normalized.spec, roles: normalized.roles, speakers: normalized.speakers,
    sourceText: normalized.sourceText, inputs: normalized.inputs, lines: normalized.lines, projectTitle: normalized.projectTitle,
    shots: normalized.shots, shotFingerprints: normalized.shotFingerprints,
    sourceRowFingerprint: normalized.rowFingerprint, effectiveRowFingerprint: normalized.rowFingerprint,
    status: 'pending', error: '', reused: false, workerInvoked: false, workerCallsDelta: 0,
    incremental: 'row', recomputedShots: [1, 2, 3, 4, 5, 6], redoHistory: [], createdAt: now(), updatedAt: now(),
  };
}

function artifactsExist(rec) {
  if (!rec || rec.status !== 'ok') return false;
  if (!rec.videoPath || !fs.existsSync(rec.videoPath)) return false;
  if (!rec.zipPath || !fs.existsSync(rec.zipPath)) return false;
  if (Array.isArray(rec.frames) && !rec.frames.every((f) => f.path && fs.existsSync(f.path))) return false;
  return true;
}

function buildReviewLedger(rows) {
  const out = [];
  for (const r of rows) {
    if (r.status !== 'ok') continue;
    for (const x of (r.reviewLog || [])) {
      out.push({ rowId: r.rowId, runId: r.runId, sceneId: r.sceneId, decision: x.decision, reviewer: x.reviewer, reviewerRole: x.reviewerRole, note: x.note, targetNodeId: x.targetNodeId, outputHash: x.outputHash, attempt: x.attempt, createdAt: x.createdAt });
    }
  }
  return out;
}

function summarizeRows(rows) {
  const ok = rows.filter((r) => r.status === 'ok').length;
  const badRow = rows.filter((r) => r.status === 'bad_row').length;
  const error = rows.filter((r) => r.status === 'error').length;
  return {
    total: rows.length, ok, badRow, error,
    reused: rows.filter((r) => r.reused).length,
    workerInvoked: rows.filter((r) => r.workerInvoked).length,
    allOk: rows.length > 0 && ok === rows.length && badRow === 0 && error === 0,
  };
}

function writeBatchLedger(outDir, { csvPath = '', rows, workerCalls = 0, prev = null, resume = false, force = false }) {
  const summary = summarizeRows(rows);
  const ledger = {
    schema: 'zaowu-batch-ledger-v1', version: '0.0.8', templateVersion: TEMPLATE_VERSION,
    outDir, csvPath, createdAt: (prev && prev.createdAt) || now(), updatedAt: now(),
    runCount: ((prev && prev.runCount) || 0) + 1,
    workerCallsTotal: ((prev && prev.workerCallsTotal) || 0) + workerCalls,
    lastRun: { at: now(), workerCalls, reused: summary.reused, resume: Boolean(resume), force: Boolean(force) },
    summary, rows, reviewLedger: buildReviewLedger(rows),
  };
  const ledgerPath = path.join(outDir, 'batch-ledger.json');
  writeJson(ledgerPath, ledger);
  return { ledger, ledgerPath };
}

function parseRowArg(args) {
  const raw = args['row-json'] !== undefined ? args['row-json'] : args.row;
  if (!raw) fail('ROW_REQUIRED', '缺少 --row-json <json> 或 --row @file.json');
  const text = String(raw);
  try {
    return text.startsWith('@') ? readJson(path.resolve(text.slice(1)), null) : JSON.parse(text);
  } catch (e) { fail('BAD_ROW_JSON', `--row-json 不是合法 JSON：${e.message}`); }
}
const ffmpegDirOf = (args) => String(args['ffmpeg-dir'] || args.ffmpegDir || process.env.ZAOWU_FFMPEG_DIR || '');

function findLedgerRow(outDir, rowId) {
  const ledger = readJson(path.join(outDir, 'batch-ledger.json'), null);
  if (ledger && Array.isArray(ledger.rows)) {
    if (!rowId) return { ledger, row: ledger.rows[0] || null };
    return { ledger, row: ledger.rows.find((r) => r.rowId === rowId) || null };
  }
  const single = readJson(path.join(outDir, 'row-result.json'), null);
  if (single && (!rowId || single.rowId === rowId)) return { ledger: null, row: single };
  return { ledger: null, row: null };
}

async function verifyZip(zipPath) {
  const JSZip = require('jszip');
  if (!zipPath || !fs.existsSync(zipPath)) return { ok: false, checkedCount: 0, totalFilesExcludingChecksums: 0, unchecked: [], errors: ['ZIP 不存在：' + zipPath] };
  try {
    const zip = await JSZip.loadAsync(fs.readFileSync(zipPath));
    const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
    const checksumFile = zip.file('checksums.txt');
    if (!checksumFile) return { ok: false, checkedCount: 0, totalFilesExcludingChecksums: names.length, unchecked: names, errors: ['缺少 checksums.txt'] };
    const raw = await checksumFile.async('string');
    const checked = []; const errors = [];
    for (const line of raw.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const m = /^([a-f0-9]{64})\s{2}(.+)$/i.exec(line.trim());
      if (!m) continue;
      const f = zip.file(m[2]);
      if (!f) { errors.push('missing ' + m[2]); continue; }
      checked.push(m[2]);
      const buf = await f.async('nodebuffer');
      if (sha256(buf) !== m[1].toLowerCase()) errors.push('mismatch ' + m[2]);
    }
    const all = names.filter((n) => n !== 'checksums.txt');
    const unchecked = all.filter((n) => !checked.includes(n));
    return { ok: errors.length === 0 && unchecked.length === 0 && checked.length > 0, checkedCount: checked.length, totalFilesExcludingChecksums: all.length, unchecked, errors };
  } catch (e) { return { ok: false, checkedCount: 0, totalFilesExcludingChecksums: 0, unchecked: [], errors: [String(e.message || e)] }; }
}

async function cmdScenes() {
  return { ok: true, command: 'scenes', dynamicSceneIds: DYNAMIC_SCENE_IDS, scenes: ONBOARDING_SCENES.map((s) => ({ id: s.id, index: s.index, title: s.title, subtitle: s.subtitle, durationLabel: s.durationLabel, frameMode: s.frameMode, badge: s.badge, brandLabel: s.brandLabel, brandDefault: s.brandDefault, titleLabel: s.titleLabel, titleDefault: s.titleDefault, specLabel: s.specLabel || '', specDefault: s.specDefault || '', defaultLines: s.lines.length, tags: s.tags })) };
}
async function cmdSops() {
  const dir = path.join(ROOT, 'workflows');
  const sops = fs.readdirSync(dir).filter((f) => f.endsWith('.sop.json')).sort().map((fileName) => {
    try {
      const sop = readJson(path.join(dir, fileName), {});
      return { fileName, id: sop?.meta?.id || '', name: sop?.meta?.title || sop?.meta?.name || sop?.title || '', version: sop?.meta?.version || sop?.version || '', nodeCount: Array.isArray(sop?.nodes) ? sop.nodes.length : 0 };
    } catch { return { fileName, id: '', name: '', version: '', nodeCount: 0 }; }
  });
  return { ok: true, command: 'sops', sops };
}

async function cmdCompose(args) {
  const outDir = path.resolve(String(args.out || ''));
  if (!args.out) fail('OUT_REQUIRED', '缺少 --out <dir>');
  const row = parseRowArg(args);
  if (args.id && !row.id) row.id = String(args.id);
  const v = validateAndNormalizeRow(row, 0);
  if (!v.ok) fail('BAD_ROW', v.errors.join('；'), { rowId: v.rowId, errors: v.errors });
  const prev = readJson(path.join(outDir, 'row-result.json'), null);
  fs.mkdirSync(outDir, { recursive: true });
  const prevLedger = readJson(path.join(outDir, 'batch-ledger.json'), null);
  const same = prev && prev.status === 'ok' && prev.sourceRowFingerprint === v.normalized.rowFingerprint && artifactsExist(prev);
  if (same && !args.force) {
    const out = { ...prev, reused: true, workerInvoked: false, workerCallsDelta: 0, updatedAt: now() };
    writeJson(path.join(outDir, 'row-result.json'), out);
    const { ledger, ledgerPath } = writeBatchLedger(outDir, { csvPath: '', rows: [out], workerCalls: 0, prev: prevLedger, resume: false, force: false });
    return { ok: true, command: 'compose', outDir, ledgerPath, workerCalls: 0, summary: ledger.summary, row: out };
  }
  const rec = rowFromNormalized(v.normalized, row, 0);
  const job = { action: 'compose', outRoot: path.join(outDir, 'sandbox-runs'), sceneId: rec.sceneId, inputs: rec.inputs, projectTitle: rec.projectTitle, ffmpegDir: ffmpegDirOf(args), rowId: rec.rowId, rowFingerprint: rec.sourceRowFingerprint };
  const res = runWorkerJob(outDir, job);
  if (!res.ok) {
    rec.status = 'error'; rec.error = res.error || res.code || 'worker failed'; rec.code = res.code || ''; rec.workerInvoked = true; rec.workerCallsDelta = 1; rec.updatedAt = now();
    writeJson(path.join(outDir, 'row-result.json'), rec);
    const { ledger, ledgerPath } = writeBatchLedger(outDir, { csvPath: '', rows: [rec], workerCalls: 1, prev: prevLedger });
    fail(res.code || 'WORKER_FAILED', rec.error, { command: 'compose', outDir, ledgerPath, summary: ledger.summary, row: rec });
  }
  applyWorkerResult(rec, res, { workerInvoked: true, reused: false, incremental: 'row', recomputedShots: [1, 2, 3, 4, 5, 6] });
  writeJson(path.join(outDir, 'row-result.json'), rec);
  const { ledger, ledgerPath } = writeBatchLedger(outDir, { csvPath: '', rows: [rec], workerCalls: 1, prev: prevLedger });
  return { ok: true, command: 'compose', outDir, ledgerPath, workerCalls: 1, summary: ledger.summary, row: rec };
}

async function cmdBatch(args) {
  const outDir = path.resolve(String(args.out || ''));
  const csvPath = path.resolve(String(args.csv || ''));
  if (!args.out || !args.csv) fail('ARGS_REQUIRED', 'batch 需要 --csv <file> 与 --out <dir>');
  if (!fs.existsSync(csvPath)) fail('CSV_NOT_FOUND', 'CSV 不存在：' + csvPath);
  const csv = parseCsv(fs.readFileSync(csvPath, 'utf8'));
  const prevLedger = readJson(path.join(outDir, 'batch-ledger.json'), null);
  const stored = new Map(((prevLedger && prevLedger.rows) || []).map((r) => [r.rowId, r]));
  fs.mkdirSync(outDir, { recursive: true });
  const rows = []; const seenIds = new Set(); let workerCalls = 0;
  for (let i = 0; i < csv.rows.length; i += 1) {
    const raw = csv.rows[i];
    const rawId = String(raw.id || '').trim() || `row-${raw.__line || i + 1}`;
    if (seenIds.has(rawId)) {
      rows.push({ rowId: rawId, rowIndex: i, lineNo: raw.__line || null, status: 'bad_row', errors: ['id 重复：' + rawId], reused: false, workerInvoked: false, workerCallsDelta: 0, updatedAt: now() });
      continue;
    }
    seenIds.add(rawId);
    const v = validateAndNormalizeRow(raw, i);
    if (!v.ok) {
      rows.push({ rowId: v.rowId, rowIndex: i, lineNo: raw.__line || null, sceneId: v.sceneId || '', status: 'bad_row', errors: v.errors, error: v.errors.join('；'), reused: false, workerInvoked: false, workerCallsDelta: 0, updatedAt: now() });
      continue;
    }
    const prev = stored.get(v.rowId);
    const same = prev && prev.status === 'ok' && prev.sourceRowFingerprint === v.normalized.rowFingerprint && artifactsExist(prev);
    if (!args.force && same) {
      rows.push({ ...prev, rowIndex: i, lineNo: raw.__line || prev.lineNo || null, reused: true, workerInvoked: false, workerCallsDelta: 0, incremental: prev.incremental || 'row', recomputedShots: prev.recomputedShots || [] });
      continue;
    }
    const rec = rowFromNormalized(v.normalized, raw, i);
    if (prev && prev.redoHistory) rec.redoHistory = prev.redoHistory;
    const changedShots = prev && Array.isArray(prev.shotFingerprints) ? diffShotFingerprints(prev.shotFingerprints, rec.shotFingerprints) : [1, 2, 3, 4, 5, 6];
    const job = { action: 'compose', outRoot: path.join(outDir, 'sandbox-runs'), sceneId: rec.sceneId, inputs: rec.inputs, projectTitle: rec.projectTitle, ffmpegDir: ffmpegDirOf(args), rowId: rec.rowId, rowFingerprint: rec.sourceRowFingerprint };
    workerCalls += 1;
    const res = runWorkerJob(outDir, job);
    if (!res.ok) {
      rec.status = 'error'; rec.error = res.error || res.code || 'worker failed'; rec.code = res.code || ''; rec.workerInvoked = true; rec.workerCallsDelta = 1; rec.changedShotsSinceLast = changedShots; rec.updatedAt = now();
    } else {
      applyWorkerResult(rec, res, { workerInvoked: true, reused: false, incremental: 'row', recomputedShots: [1, 2, 3, 4, 5, 6] });
      rec.changedShotsSinceLast = changedShots;
      writeJson(path.join(outDir, 'rows', rec.rowId, 'row-result.json'), rec);
    }
    rows.push(rec);
  }
  const { ledger, ledgerPath } = writeBatchLedger(outDir, { csvPath, rows, workerCalls, prev: prevLedger, resume: Boolean(args.resume), force: Boolean(args.force) });
  const ok = ledger.summary.allOk;
  return { ok, command: 'batch', outDir, csvPath, ledgerPath, workerCalls, summary: ledger.summary, reviewCount: ledger.reviewLedger.length, rows: rows.map((r) => ({ rowId: r.rowId, lineNo: r.lineNo, sceneId: r.sceneId, status: r.status, error: r.error || '', errors: r.errors || [], reused: r.reused === true, workerInvoked: r.workerInvoked === true, videoSha256: r.videoSha256 || '', zipSha256: r.zipSha256 || '', recomputedShots: r.recomputedShots || [], changedShotsSinceLast: r.changedShotsSinceLast || [] })), reviewLedger: ledger.reviewLedger, exitHint: ok ? 0 : 2 };
}

async function cmdStatus(args) {
  const outDir = path.resolve(String(args.out || ''));
  if (!args.out) fail('OUT_REQUIRED', '缺少 --out <dir>');
  const rowId = args.row ? String(args.row) : '';
  const ledger = readJson(path.join(outDir, 'batch-ledger.json'), null);
  if (ledger && Array.isArray(ledger.rows)) {
    const rows = rowId ? ledger.rows.filter((r) => r.rowId === rowId) : ledger.rows;
    if (rowId && !rows.length) fail('ROW_NOT_FOUND', '账本中无该行：' + rowId);
    const summary = ledger.summary || summarizeRows(rows);
    return { ok: true, command: 'status', source: 'batch-ledger', outDir, ledgerPath: path.join(outDir, 'batch-ledger.json'), summary: rowId ? summarizeRows(rows) : summary, rows, rowCount: rows.length, reviewCount: (ledger.reviewLedger || []).length };
  }
  const single = readJson(path.join(outDir, 'row-result.json'), null);
  if (!single) fail('LEDGER_NOT_FOUND', '未找到 batch-ledger.json 或 row-result.json：' + outDir + '（请先运行 compose/batch）');
  if (rowId && single.rowId !== rowId) fail('ROW_NOT_FOUND', '未找到行：' + rowId);
  return { ok: true, command: 'status', source: 'row-result', outDir, summary: summarizeRows([single]), rows: [single], rowCount: 1, reviewCount: (single.reviewLog || []).length };
}

async function cmdRedo(args) {
  const outDir = path.resolve(String(args.out || ''));
  if (!args.out || !args.row || !args.shot) fail('ARGS_REQUIRED', 'redo 需要 --out <dir> --row <id> --shot <1-6> --reason <text>');
  const reason = String(args.reason || '').trim();
  if (!reason) fail('REASON_REQUIRED', '驳回/重做必须提供具体理由（--reason）');
  const shotNo = Number(args.shot);
  if (!Number.isInteger(shotNo) || shotNo < 1 || shotNo > 6) fail('BAD_SHOT', '--shot 只能是 1–6');
  const { ledger: prevLedger, row } = findLedgerRow(outDir, String(args.row));
  if (!row || row.status !== 'ok' || !row.runId) fail('ROW_NOT_READY', `行 ${args.row} 尚未成功出片，无法重做`);
  const lockSha = args['if-sha'] !== undefined ? String(args['if-sha'] || '') : '';
  if (lockSha && lockSha !== row.videoSha256) {
    fail('LOCK_CONFLICT', 'SHA-256 乐观锁不匹配：当前成片 SHA 与 expectedSha256 不一致，未执行任何修改', { currentVideoSha256: row.videoSha256, expectedSha256: lockSha, rowId: row.rowId }, 3);
  }
  const newLines = row.lines.slice(); if (args.line !== undefined) newLines[shotNo - 1] = String(args.line);
  const inputs = { ...row.inputs, lines: newLines };
  if (row.sceneId === 'drama' && (args.speaker === 'a' || args.speaker === 'b')) {
    inputs.speakers = [...(inputs.speakers && inputs.speakers.length ? inputs.speakers : (scenesMod.getOnboardingScene('drama').speakers || ['a', 'b', 'a', 'b', 'a', 'b']))];
    inputs.speakers[shotNo - 1] = args.speaker;
  }
  const raw = { id: row.rowId, scene: row.sceneId, brand: inputs.brand, title: inputs.title, spec: inputs.spec, roleA: inputs.roles?.a, roleB: inputs.roles?.b, sourceText: inputs.sourceText, projectTitle: row.projectTitle };
  for (let i = 1; i <= 6; i += 1) { raw[`line${i}`] = newLines[i - 1] || ''; if (inputs.speakers && inputs.speakers[i - 1]) raw[`speaker${i}`] = inputs.speakers[i - 1]; }
  const v = validateAndNormalizeRow(raw, row.rowIndex || 0);
  if (!v.ok) fail('BAD_ROW', v.errors.join('；'), { errors: v.errors });
  const job = { action: 'redo', outRoot: path.join(outDir, 'sandbox-runs'), runId: row.runId, shotNo, line: v.normalized.lines[shotNo - 1], speakerId: args.speaker || v.normalized.speakers?.[shotNo - 1] || '', reason, ffmpegDir: ffmpegDirOf(args), rowId: row.rowId, previous: { videoSha256: row.videoSha256, frames: row.frames || [], wavs: row.wavs || [], reviewLog: row.reviewLog || [], lines: row.lines || [], shots: row.shots || [] } };
  const before = { videoSha256: row.videoSha256, wavFingerprints: row.wavFingerprints || [], framesFingerprints: row.framesFingerprints || [], rowFingerprint: row.effectiveRowFingerprint };
  const res = runWorkerJob(outDir, job);
  if (!res.ok) fail(res.code || 'REDO_FAILED', res.error || 'redo worker failed', { rowId: row.rowId, shotNo });
  const updated = { ...row };
  updated.inputs = v.normalized.inputs; updated.lines = v.normalized.lines; updated.shots = v.normalized.shots; updated.shotFingerprints = v.normalized.shotFingerprints;
  updated.effectiveRowFingerprint = v.normalized.rowFingerprint; updated.brand = v.normalized.brand; updated.title = v.normalized.title; updated.spec = v.normalized.spec;
  updated.roles = v.normalized.roles; updated.speakers = v.normalized.speakers; updated.projectTitle = v.normalized.projectTitle;
  // 源 CSV 行指纹保持不变：若后续 batch 以同一 CSV 行复跑，则按 sourceRowFingerprint 复用当前（含重做）结果
  applyWorkerResult(updated, res, { workerInvoked: true, reused: false, incremental: 'shot', recomputedShots: [shotNo] });
  const othersWavsUnchanged = before.wavFingerprints.filter((w) => w.shotNo !== shotNo).every((w) => (updated.wavFingerprints || []).some((n) => n.shotNo === w.shotNo && n.sha256 === w.sha256));
  const othersFramesUnchanged = before.framesFingerprints.filter((f) => f.shotNo !== shotNo).every((f) => (updated.framesFingerprints || []).some((n) => n.shotNo === f.shotNo && n.sha256 === f.sha256));
  const redoEntry = { at: now(), rowId: row.rowId, shotNo, line: updated.lines[shotNo - 1], speakerId: job.speakerId, reason, lockSha256: lockSha, beforeVideoSha256: before.videoSha256, afterVideoSha256: updated.videoSha256, recomputedShots: [shotNo], othersWavsUnchanged, othersFramesUnchanged, redo: res.redo || null };
  updated.redoHistory = [...(row.redoHistory || []), redoEntry];
  writeJson(path.join(outDir, 'rows', row.rowId, 'row-result.json'), updated);
  if (!prevLedger || (!prevLedger.csvPath && prevLedger.rows && prevLedger.rows.length === 1)) writeJson(path.join(outDir, 'row-result.json'), updated);
  const rows = prevLedger ? prevLedger.rows.map((r) => (r.rowId === row.rowId ? updated : r)) : [updated];
  const { ledger, ledgerPath } = writeBatchLedger(outDir, { csvPath: prevLedger?.csvPath || '', rows, workerCalls: 1, prev: prevLedger });
  return { ok: true, command: 'redo', outDir, ledgerPath, rowId: row.rowId, shotNo, reason, lockChecked: Boolean(lockSha), redo: res.redo || null, before, after: { videoSha256: updated.videoSha256, videoPath: updated.videoPath, zipSha256: updated.zipSha256, zipPath: updated.zipPath, framesFingerprints: updated.framesFingerprints, wavFingerprints: updated.wavFingerprints }, othersWavsUnchanged, othersFramesUnchanged, reviewLog: updated.reviewLog, reviewCount: ledger.reviewLedger.length, summary: ledger.summary };
}

/**
 * 把 A/B 账本里选中的单镜素材回灌主片重合成（或回退）：
 * 强制 --row（明确作用域）、--reason（具体理由）、--if-sha（64 位乐观锁，不匹配 exit 3 不改任何文件）；
 * worker 只重渲染目标镜动态帧并重新合成 1080P 成片 + 导出验收包，其余 5 镜动态帧与 6 镜 WAV 复用不变。
 */
function applySelectedAsset({ outDir, rowId, shotNo, reason, lockSha, ffmpegDir, action, version = '' }) {
  const reasonText = String(reason || '').trim();
  if (!reasonText) fail('REASON_REQUIRED', '素材回灌/回退必须提供具体理由（--reason）');
  if (!Number.isInteger(shotNo) || shotNo < 1 || shotNo > 6) fail('BAD_SHOT', '--shot 只能是 1–6');
  const lock = String(lockSha || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(lock)) fail('LOCK_REQUIRED', '必须提供 64 位 --if-sha <当前成片 SHA-256> 乐观锁');
  if (!rowId) fail('SCOPE_REQUIRED', '必须提供 --row <rowId> 明确作用域');
  const { ledger: prevLedger, row } = findLedgerRow(outDir, rowId);
  if (!row) fail('ROW_NOT_FOUND', `账本中无该行：${rowId}`);
  if (row.status !== 'ok' || !row.runId) fail('ROW_NOT_READY', `行 ${rowId} 尚未成功出片，无法回灌主片`);
  if (lock !== row.videoSha256) {
    fail('LOCK_CONFLICT', 'SHA-256 乐观锁不匹配：当前成片 SHA 与 expectedSha256 不一致，未执行任何修改', { currentVideoSha256: row.videoSha256, expectedSha256: lock, rowId: row.rowId }, 3);
  }
  const comfy = require('../shared/comfyui-adapter.cjs');
  const resolved = comfy.resolveAbAsset({ outDir, shotNo, version });
  if (!resolved.ok) fail(resolved.code, resolved.error, { rowId: row.rowId, shotNo, version: version || '' });
  if (version && resolved.selected !== resolved.version) {
    fail('SELECTION_MISMATCH', `当前选中版本为 ${resolved.selected || '(空)'}，与指定版本 ${resolved.version} 不一致；请先 ab-select`, { selected: resolved.selected || '', version: resolved.version });
  }
  const before = {
    videoSha256: row.videoSha256, zipSha256: row.zipSha256 || '',
    framesFingerprints: row.framesFingerprints || [], wavFingerprints: row.wavFingerprints || [],
    reviewCount: (row.reviewLog || []).length, assetHistoryCount: (row.assetHistory || []).length,
  };
  const job = {
    action: 'applyShotAsset', outRoot: path.join(outDir, 'sandbox-runs'), runId: row.runId, shotNo,
    assetPath: resolved.assetPath, assetSha256: resolved.sha256, version: resolved.version,
    label: `ComfyUI · ${resolved.version}`, reason: reasonText, composeAction: action,
    ffmpegDir: ffmpegDir || '', rowId: row.rowId,
    previous: { videoSha256: row.videoSha256, zipSha256: row.zipSha256 || '', frames: row.frames || [], wavs: row.wavs || [], reviewLog: row.reviewLog || [], lines: row.lines || [], shots: row.shots || [], assetHistory: row.assetHistory || [] },
  };
  const res = runWorkerJob(outDir, job);
  if (!res.ok) fail(res.code || 'ASSET_RECOMPOSE_FAILED', res.error || 'applyShotAsset worker failed', { rowId: row.rowId, shotNo, version: resolved.version });
  const updated = { ...row };
  applyWorkerResult(updated, res, { workerInvoked: true, reused: false, incremental: 'shot-asset', recomputedShots: [shotNo] });
  const after = {
    videoSha256: updated.videoSha256, videoPath: updated.videoPath, videoBytes: updated.videoBytes || 0, zipSha256: updated.zipSha256, zipPath: updated.zipPath,
    framesFingerprints: updated.framesFingerprints || [], wavFingerprints: updated.wavFingerprints || [], reviewCount: (updated.reviewLog || []).length,
  };
  const othersWavsUnchanged = before.wavFingerprints.filter((w) => w.shotNo !== shotNo).every((w) => (updated.wavFingerprints || []).some((n) => n.shotNo === w.shotNo && n.sha256 === w.sha256));
  const othersFramesUnchanged = before.framesFingerprints.filter((f) => f.shotNo !== shotNo).every((f) => (updated.framesFingerprints || []).some((n) => n.shotNo === f.shotNo && n.sha256 === f.sha256));
  const beforeTarget = (before.framesFingerprints.find((f) => f.shotNo === shotNo) || {}).sha256 || '';
  const afterTarget = ((updated.framesFingerprints || []).find((f) => f.shotNo === shotNo) || {}).sha256 || '';
  const targetFrameChanged = Boolean(beforeTarget && afterTarget && beforeTarget !== afterTarget);
  const entry = {
    at: now(), action, rowId: row.rowId, shotNo, version: resolved.version, assetSha256: resolved.sha256, assetPath: resolved.assetPath,
    reason: reasonText, lockSha256: lock, beforeVideoSha256: before.videoSha256, afterVideoSha256: updated.videoSha256,
    beforeTargetFrameSha256: beforeTarget, afterTargetFrameSha256: afterTarget,
    recomputedShots: [shotNo], othersWavsUnchanged, othersFramesUnchanged, targetFrameChanged, shotAsset: res.shotAsset || null,
  };
  updated.assetHistory = [...(row.assetHistory || []), entry];
  writeJson(path.join(outDir, 'rows', row.rowId, 'row-result.json'), updated);
  if (!prevLedger || (!prevLedger.csvPath && prevLedger.rows && prevLedger.rows.length === 1)) writeJson(path.join(outDir, 'row-result.json'), updated);
  const rows = prevLedger ? prevLedger.rows.map((r) => (r.rowId === row.rowId ? updated : r)) : [updated];
  const { ledger, ledgerPath } = writeBatchLedger(outDir, { csvPath: prevLedger?.csvPath || '', rows, workerCalls: 1, prev: prevLedger });
  return {
    ok: true, outDir, ledgerPath, rowId: row.rowId, shotNo, version: resolved.version, action, reason: reasonText,
    lockChecked: true, before, after, targetFrameChanged, othersWavsUnchanged, othersFramesUnchanged,
    shotAsset: res.shotAsset || null, assetHistory: updated.assetHistory, reviewLog: updated.reviewLog,
    reviewCount: ledger.reviewLedger.length, summary: ledger.summary,
  };
}

async function cmdExport(args) {
  const outDir = path.resolve(String(args.out || ''));
  if (!args.out) fail('OUT_REQUIRED', '缺少 --out <dir>');
  const rowId = args.row ? String(args.row) : '';
  const { ledger: prevLedger, row } = findLedgerRow(outDir, rowId);
  if (!row || row.status !== 'ok') fail('ROW_NOT_FOUND', '未找到可导出的成功行' + (rowId ? '：' + rowId : ''));
  let rec = row;
  if (!row.zipPath || !fs.existsSync(row.zipPath)) {
    if (!row.runId) fail('NOT_EXPORTED', '该行没有 runId，无法导出');
    const res = runWorkerJob(outDir, { action: 'export', outRoot: path.join(outDir, 'sandbox-runs'), runId: row.runId, ffmpegDir: ffmpegDirOf(args), rowId: row.rowId });
    if (!res.ok) fail(res.code || 'EXPORT_FAILED', res.error || 'export failed');
    rec = { ...row }; applyWorkerResult(rec, res, { workerInvoked: true, reused: false, incremental: 'export' });
    writeJson(path.join(outDir, 'rows', rec.rowId, 'row-result.json'), rec);
    const rows = prevLedger ? prevLedger.rows.map((r) => (r.rowId === rec.rowId ? rec : r)) : [rec];
    writeBatchLedger(outDir, { csvPath: prevLedger?.csvPath || '', rows, workerCalls: 1, prev: prevLedger });
  }
  const verify = await verifyZip(rec.zipPath);
  const reviewLog = rec.reviewLog || [];
  return { ok: verify.ok, command: 'export', outDir, rowId: rec.rowId, runId: rec.runId, zipPath: rec.zipPath, zipName: path.basename(rec.zipPath || ''), zipSha256: rec.zipSha256, zipBytes: rec.zipBytes, videoSha256: rec.videoSha256, verify, reviewLog, reviewSummary: { total: reviewLog.length, rejects: reviewLog.filter((r) => r.decision === 'reject').length, approves: reviewLog.filter((r) => r.decision === 'approve').length, lastDecision: reviewLog.length ? reviewLog[reviewLog.length - 1].decision : '' } };
}

function rowForComfy(args) {
  return { sceneId: String(args.scene || 'training'), brand: String(args.brand || '造物'), title: String(args.title || '无头镜头'), lines: Array.isArray(args.lines) ? args.lines : [] };
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  const jsonMode = args.json === true;
  let result; let exitCode = 0;
  try {
    if (!cmd || cmd === 'help' || cmd === '--help') {
      result = { ok: true, command: 'help', usage: 'zaowu-cli <scenes|sops|version|compose|batch|status|redo|export|comfy-run|ab-generate|ab-select|ab-apply|ab-undo> [options] [--json]' };
    } else if (cmd === 'version') result = { ok: true, command: 'version', version: require('../package.json').version, templateVersion: TEMPLATE_VERSION };
    else if (cmd === 'scenes') result = await cmdScenes();
    else if (cmd === 'sops') result = await cmdSops();
    else if (cmd === 'compose') result = await cmdCompose(args);
    else if (cmd === 'batch') { result = await cmdBatch(args); exitCode = result.ok ? 0 : 2; }
    else if (cmd === 'status') result = await cmdStatus(args);
    else if (cmd === 'redo') result = await cmdRedo(args);
    else if (cmd === 'export') { result = await cmdExport(args); exitCode = result.ok ? 0 : 2; }
    else if (cmd === 'comfy-run') {
      const comfy = require('../shared/comfyui-adapter.cjs');
      const outDir = path.resolve(String(args.out || ''));
      const url = String(args.url || '');
      if (!args.out || !url) fail('ARGS_REQUIRED', 'comfy-run 需要 --out <dir> 与 --url <comfyUrl>');
      const shots = String(args.shots || '1,2,3').split(',').map((x) => Number(x.trim())).filter((n) => n >= 1 && n <= 6);
      const resume = args['no-resume'] === true ? false : true;
      result = await comfy.runComfyShots({ outDir, url, shots, row: rowForComfy(args), resume, timeoutMs: Number(args['timeout-ms'] || 20000) });
      result.command = 'comfy-run'; exitCode = result.ok ? 0 : 2;
    } else if (cmd === 'ab-generate') {
      const comfy = require('../shared/comfyui-adapter.cjs');
      const outDir = path.resolve(String(args.out || '')); const url = String(args.url || '');
      if (!args.out || !url || !args.shot) fail('ARGS_REQUIRED', 'ab-generate 需要 --out <dir> --url <comfyUrl> --shot <N>');
      result = await comfy.abGenerate({ outDir, url, shotNo: Number(args.shot), versions: Number(args.versions || 2), row: rowForComfy(args), force: args.force === true, seedBase: Number(args['seed-base'] || 0), timeoutMs: Number(args['timeout-ms'] || 20000) });
      result.command = 'ab-generate'; exitCode = result.ok ? 0 : 2;
    } else if (cmd === 'ab-select') {
      const comfy = require('../shared/comfyui-adapter.cjs');
      const outDir = path.resolve(String(args.out || ''));
      if (!args.out || !args.shot || !args.version) fail('ARGS_REQUIRED', 'ab-select 需要 --out <dir> --shot <N> --version vN');
      const shotNo = Number(args.shot); const version = String(args.version || '');
      if (args.apply) {
        const reason = String(args.reason || '').trim();
        if (!reason) fail('REASON_REQUIRED', '回灌主片必须提供具体理由（--reason）');
        const lock = String(args['if-sha'] || '').trim().toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(lock)) fail('LOCK_REQUIRED', '回灌主片必须提供 64 位 --if-sha <当前成片 SHA-256> 乐观锁');
        if (!args.row) fail('SCOPE_REQUIRED', '回灌主片必须提供 --row <rowId> 明确作用域');
        const { row } = findLedgerRow(outDir, String(args.row));
        if (!row) fail('ROW_NOT_FOUND', '账本中无该行：' + args.row);
        if (row.status !== 'ok' || !row.runId) fail('ROW_NOT_READY', `行 ${args.row} 尚未成功出片，无法回灌主片`);
        if (lock !== row.videoSha256) {
          fail('LOCK_CONFLICT', 'SHA-256 乐观锁不匹配：当前成片 SHA 与 expectedSha256 不一致，未执行任何修改', { currentVideoSha256: row.videoSha256, expectedSha256: lock, rowId: row.rowId }, 3);
        }
        const pre = comfy.resolveAbAsset({ outDir, shotNo, version });
        if (!pre.ok) fail(pre.code, pre.error, { shotNo, version });
        const sel = comfy.abSelect({ outDir, shotNo, version });
        if (!sel.ok) { result = { ...sel, command: 'ab-select' }; exitCode = 2; }
        else {
          const applied = applySelectedAsset({ outDir, rowId: String(args.row), shotNo, reason, lockSha: lock, ffmpegDir: ffmpegDirOf(args), action: 'ab-apply', version });
          result = { ...sel, ...applied, command: 'ab-select', selected: sel.selected, select: sel, applied };
        }
      } else {
        result = comfy.abSelect({ outDir, shotNo, version });
        result.command = 'ab-select'; exitCode = result.ok ? 0 : 2;
      }
    } else if (cmd === 'ab-apply') {
      const outDir = path.resolve(String(args.out || ''));
      if (!args.out || !args.row || !args.shot) fail('ARGS_REQUIRED', 'ab-apply 需要 --out <dir> --row <id> --shot <N> --reason <text> --if-sha <sha256>');
      const applied = applySelectedAsset({ outDir, rowId: String(args.row), shotNo: Number(args.shot), reason: args.reason, lockSha: args['if-sha'], ffmpegDir: ffmpegDirOf(args), action: 'ab-apply', version: args.version ? String(args.version) : '' });
      result = { ...applied, command: 'ab-apply' };
    } else if (cmd === 'ab-undo') {
      const comfy = require('../shared/comfyui-adapter.cjs');
      const outDir = path.resolve(String(args.out || ''));
      if (!args.out || !args.shot) fail('ARGS_REQUIRED', 'ab-undo 需要 --out <dir> --shot <N>');
      const shotNo = Number(args.shot);
      if (args.apply) {
        const reason = String(args.reason || '').trim();
        if (!reason) fail('REASON_REQUIRED', '回退主片必须提供具体理由（--reason）');
        const lock = String(args['if-sha'] || '').trim().toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(lock)) fail('LOCK_REQUIRED', '回退主片必须提供 64 位 --if-sha <当前成片 SHA-256> 乐观锁');
        if (!args.row) fail('SCOPE_REQUIRED', '回退主片必须提供 --row <rowId> 明确作用域');
        const { row } = findLedgerRow(outDir, String(args.row));
        if (!row) fail('ROW_NOT_FOUND', '账本中无该行：' + args.row);
        if (row.status !== 'ok' || !row.runId) fail('ROW_NOT_READY', `行 ${args.row} 尚未成功出片，无法回退主片`);
        if (lock !== row.videoSha256) {
          fail('LOCK_CONFLICT', 'SHA-256 乐观锁不匹配：当前成片 SHA 与 expectedSha256 不一致，未执行任何修改', { currentVideoSha256: row.videoSha256, expectedSha256: lock, rowId: row.rowId }, 3);
        }
        const abLedger = readJson(path.join(outDir, 'ab-ledger.json'), null);
        const shotRec = abLedger && abLedger.shots ? abLedger.shots[String(shotNo)] : null;
        if (!shotRec) fail('NOT_FOUND', `未找到第 ${shotNo} 镜 A/B 记录`);
        if (!Array.isArray(shotRec.undoStack) || !shotRec.undoStack.length) fail('NOTHING_TO_UNDO', '没有可撤销的选择');
        const restoredVersion = shotRec.undoStack[shotRec.undoStack.length - 1];
        const pre = comfy.resolveAbAsset({ outDir, shotNo, version: restoredVersion });
        if (!pre.ok) fail(pre.code, pre.error, { shotNo, version: restoredVersion });
        const undone = comfy.abUndo({ outDir, shotNo });
        if (!undone.ok) { result = { ...undone, command: 'ab-undo' }; exitCode = 2; }
        else {
          const applied = applySelectedAsset({ outDir, rowId: String(args.row), shotNo, reason, lockSha: lock, ffmpegDir: ffmpegDirOf(args), action: 'ab-undo', version: restoredVersion });
          result = { ...undone, ...applied, command: 'ab-undo', selected: undone.selected, undo: undone, applied };
        }
      } else {
        result = comfy.abUndo({ outDir, shotNo });
        result.command = 'ab-undo'; exitCode = result.ok ? 0 : 2;
      }
    } else fail('UNKNOWN_COMMAND', `未知命令：${cmd}`);
  } catch (err) {
    if (err instanceof CliError) {
      result = { ok: false, command: cmd || '', code: err.code, error: err.message, ...err.extra };
      exitCode = err.exitCode || 2;
    } else {
      result = { ok: false, command: cmd || '', code: 'CLI_ERROR', error: String(err && err.message ? err.message : err) };
      exitCode = 1;
    }
  }
  if (jsonMode) process.stdout.write(JSON.stringify(result) + '\n');
  else {
    if (result.ok === false) process.stderr.write(`[zaowu-cli] ${result.code}: ${result.error}\n`);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  }
  process.exitCode = exitCode;
}

main();
