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
 *   zaowu-cli compliance-check --out <dir> [--row id] | --row-json '<json>' | --row @file.json [--compliance-mode strict|warn|off] [--compliance-dict <json>] [--report-out <file>]
 *   合规预检（企业级违禁词预检与阻断）：compose / batch / redo / ab-select --apply / ab-apply / ab-undo --apply 均支持
 *   --compliance-mode strict|warn|off（默认 warn，strict 命中 block 词返回 COMPLIANCE_BLOCKED 并不写任何成片/账本变更）与
 *   --compliance-dict <自定义词表.json>；CSV 批量 strict 模式只隔离违规行（status=compliance_blocked），其余合规行正常出片。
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
function resolveProjectRoot() {
  const candidates = [
    path.resolve(__dirname, '..'),
    path.resolve(__dirname, '..', 'app.asar.unpacked'),
    path.resolve(__dirname, '..', 'app'),
    process.resourcesPath ? path.join(process.resourcesPath, 'app.asar.unpacked') : '',
    process.resourcesPath ? path.join(process.resourcesPath, 'app') : '',
    process.cwd(),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'shared', 'headless-core.cjs')) || fs.existsSync(path.join(dir, 'package.json'))) {
      return dir;
    }
  }
  return path.resolve(__dirname, '..');
}

const ROOT = resolveProjectRoot();
const core = require(path.join(ROOT, 'shared', 'headless-core.cjs'));
const scenesMod = require(path.join(ROOT, 'shared', 'onboarding-scenes.cjs'));
const complianceGuard = require(path.join(ROOT, 'shared', 'compliance-guard.cjs'));
const reviewPlaybooks = require(path.join(ROOT, 'shared', 'review-playbooks.cjs'));
const reviewWorkflow = require(path.join(ROOT, 'shared', 'review-workflow.cjs'));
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
  if (res.compliance) rec.compliance = res.compliance;
  return rec;
}

/** 解析 --compliance-mode / --compliance-dict；非法模式或坏词表直接以 CLI 错误退出（exit 2）。 */
function complianceOptsOf(args, overrideMode = null) {
  const rawMode = overrideMode !== null && overrideMode !== undefined && overrideMode !== '' ? overrideMode : args['compliance-mode'];
  const modeInput = rawMode === undefined || rawMode === true ? 'warn' : String(rawMode);
  const mode = complianceGuard.normalizeMode(modeInput);
  if (!mode) fail('BAD_COMPLIANCE_MODE', `--compliance-mode 只能是 strict / warn / off（实际：${modeInput}）`);
  const dictRaw = args['compliance-dict'];
  const dictPath = dictRaw && dictRaw !== true ? path.resolve(String(dictRaw)) : '';
  let dict = null;
  if (dictPath) {
    try { dict = complianceGuard.loadComplianceDict(dictPath); } catch (e) { fail(e.code || 'COMPLIANCE_DICT_INVALID', e.message); }
  }
  return { mode, dict, dictPath };
}

/** 合规预检：strict 命中 block 级违禁词直接抛 COMPLIANCE_BLOCKED（发生在写任何文件 / 调 worker 之前）。 */
function precheckRowCompliance({ sceneId, inputs, compliance }) {
  let report;
  try {
    report = complianceGuard.checkCompliance({ sceneId, inputs, mode: compliance.mode, dict: compliance.dict });
  } catch (e) { fail(e.code || 'COMPLIANCE_ERROR', e.message); }
  if (!report.allowed) {
    fail('COMPLIANCE_BLOCKED', `合规预检未通过（strict）：${report.summaryText}`, { compliance: report, suggestions: report.suggestions, blocked: true });
  }
  return report;
}

function complianceSignature(report) {
  if (!report) return '';
  return `${report.ruleVersion || ''}|${report.mode || ''}|${report.status || ''}|${Number(report.totalHits) || 0}|${(report.hits || []).map((h) => `${h.field}:${h.word}:${h.level}`).join(',')}`;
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
  const complianceBlocked = rows.filter((r) => r.status === 'compliance_blocked').length;
  return {
    total: rows.length, ok, badRow, error, complianceBlocked,
    reused: rows.filter((r) => r.reused).length,
    workerInvoked: rows.filter((r) => r.workerInvoked).length,
    allOk: rows.length > 0 && ok === rows.length && badRow === 0 && error === 0 && complianceBlocked === 0,
  };
}

function complianceSummaryOfRows(rows) {
  const count = (status) => rows.filter((r) => r && r.compliance && r.compliance.status === status).length;
  return { pass: count('pass'), warn: count('warn'), blocked: rows.filter((r) => r && r.status === 'compliance_blocked').length, skipped: count('skipped') };
}

function writeBatchLedger(outDir, { csvPath = '', rows, workerCalls = 0, prev = null, resume = false, force = false }) {
  const summary = summarizeRows(rows);
  const ledger = {
    schema: 'zaowu-batch-ledger-v1', version: '0.0.8', templateVersion: TEMPLATE_VERSION,
    outDir, csvPath, createdAt: (prev && prev.createdAt) || now(), updatedAt: now(),
    runCount: ((prev && prev.runCount) || 0) + 1,
    workerCallsTotal: ((prev && prev.workerCallsTotal) || 0) + workerCalls,
    lastRun: { at: now(), workerCalls, reused: summary.reused, resume: Boolean(resume), force: Boolean(force) },
    summary, complianceSummary: complianceSummaryOfRows(rows), rows, reviewLedger: buildReviewLedger(rows),
  };
  const ledgerPath = path.join(outDir, 'batch-ledger.json');
  writeJson(ledgerPath, ledger);
  // 批量汇总审校账本（按三套垂类审校表列出岗位、闸门状态、驳回理由与剩余次数）
  const reviewLedger = reviewWorkflow.buildBatchReviewLedger({ rows, csvPath, outDir, generatedAt: now() });
  const reviewLedgerPath = path.join(outDir, 'batch-review-ledger.json');
  const reviewLedgerCsvPath = path.join(outDir, 'batch-review-ledger.csv');
  writeJson(reviewLedgerPath, reviewLedger);
  fs.writeFileSync(reviewLedgerCsvPath, reviewWorkflow.batchReviewLedgerToCsv(reviewLedger), 'utf8');
  return { ledger, ledgerPath, reviewLedger, reviewLedgerPath, reviewLedgerCsvPath };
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
  // 合规预检在任何账本/输出文件写入之前：strict 命中 block 级违禁词直接阻断（不写污染成片、不改已有产物）
  const compliance = complianceOptsOf(args);
  const preReport = precheckRowCompliance({ sceneId: v.normalized.sceneId, inputs: v.normalized.inputs, compliance });
  const prev = readJson(path.join(outDir, 'row-result.json'), null);
  fs.mkdirSync(outDir, { recursive: true });
  const prevLedger = readJson(path.join(outDir, 'batch-ledger.json'), null);
  const same = prev && prev.status === 'ok' && prev.sourceRowFingerprint === v.normalized.rowFingerprint && artifactsExist(prev)
    && complianceSignature(prev.compliance) === complianceSignature(preReport);
  if (same && !args.force) {
    const out = { ...prev, compliance: prev.compliance || preReport, reused: true, workerInvoked: false, workerCallsDelta: 0, updatedAt: now() };
    writeJson(path.join(outDir, 'row-result.json'), out);
    const { ledger, ledgerPath } = writeBatchLedger(outDir, { csvPath: '', rows: [out], workerCalls: 0, prev: prevLedger, resume: false, force: false });
    return { ok: true, command: 'compose', outDir, ledgerPath, workerCalls: 0, summary: ledger.summary, compliance: out.compliance || preReport, row: out };
  }
  const rec = rowFromNormalized(v.normalized, row, 0);
  const job = { action: 'compose', outRoot: path.join(outDir, 'sandbox-runs'), sceneId: rec.sceneId, inputs: rec.inputs, projectTitle: rec.projectTitle, ffmpegDir: ffmpegDirOf(args), rowId: rec.rowId, rowFingerprint: rec.sourceRowFingerprint, complianceMode: compliance.mode, complianceDictPath: compliance.dictPath };
  const res = runWorkerJob(outDir, job);
  if (!res.ok) {
    rec.status = 'error'; rec.error = res.error || res.code || 'worker failed'; rec.code = res.code || ''; rec.workerInvoked = true; rec.workerCallsDelta = 1; rec.updatedAt = now();
    writeJson(path.join(outDir, 'row-result.json'), rec);
    const { ledger, ledgerPath } = writeBatchLedger(outDir, { csvPath: '', rows: [rec], workerCalls: 1, prev: prevLedger });
    fail(res.code || 'WORKER_FAILED', rec.error, { command: 'compose', outDir, ledgerPath, summary: ledger.summary, row: rec });
  }
  applyWorkerResult(rec, res, { workerInvoked: true, reused: false, incremental: 'row', recomputedShots: [1, 2, 3, 4, 5, 6] });
  if (!rec.compliance) rec.compliance = preReport;
  writeJson(path.join(outDir, 'row-result.json'), rec);
  const { ledger, ledgerPath } = writeBatchLedger(outDir, { csvPath: '', rows: [rec], workerCalls: 1, prev: prevLedger });
  return { ok: true, command: 'compose', outDir, ledgerPath, workerCalls: 1, summary: ledger.summary, compliance: rec.compliance, row: rec };
}

async function cmdBatch(args) {
  const outDir = path.resolve(String(args.out || ''));
  const csvPath = path.resolve(String(args.csv || ''));
  if (!args.out || !args.csv) fail('ARGS_REQUIRED', 'batch 需要 --csv <file> 与 --out <dir>');
  if (!fs.existsSync(csvPath)) fail('CSV_NOT_FOUND', 'CSV 不存在：' + csvPath);
  const csv = parseCsv(fs.readFileSync(csvPath, 'utf8'));
  const baseCompliance = complianceOptsOf(args);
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
    // 行级合规模式：CSV 可选 complianceMode 列覆盖全局；非法值按坏行隔离
    const rowModeRaw = raw.complianceMode !== undefined && String(raw.complianceMode).trim() !== '' ? String(raw.complianceMode).trim() : baseCompliance.mode;
    const rowMode = complianceGuard.normalizeMode(rowModeRaw);
    if (!rowMode) {
      rows.push({ rowId: v.rowId, rowIndex: i, lineNo: raw.__line || null, sceneId: v.normalized.sceneId, status: 'bad_row', errors: [`complianceMode 只能是 strict / warn / off（实际：${rowModeRaw}）`], error: `complianceMode 只能是 strict / warn / off（实际：${rowModeRaw}）`, reused: false, workerInvoked: false, workerCallsDelta: 0, updatedAt: now() });
      continue;
    }
    const preReport = complianceGuard.checkCompliance({ sceneId: v.normalized.sceneId, inputs: v.normalized.inputs, mode: rowMode, dict: baseCompliance.dict });
    // strict 命中 block 级违禁词：仅隔离本行（不调 worker、不出片），其余合规行继续批量出片
    if (!preReport.allowed) {
      const blockHits = preReport.hits.filter((h) => h.level === 'block');
      rows.push({
        rowId: v.rowId, rowIndex: i, lineNo: raw.__line || null, sceneId: v.normalized.sceneId, brand: v.normalized.brand, title: v.normalized.title,
        status: 'compliance_blocked', code: 'COMPLIANCE_BLOCKED',
        error: `合规预检未通过（strict）：${preReport.summaryText}`,
        errors: blockHits.map((h) => `${h.fieldLabel}命中「${h.word}」（${h.categoryLabel}）→ ${h.autoFix && h.suggestion ? `安全项，可快捷替换为「${h.suggestion}」` : '需按证据手改，不会自动改写'}`),
        compliance: preReport, suggestions: preReport.suggestions,
        reused: false, workerInvoked: false, workerCallsDelta: 0, updatedAt: now(),
      });
      continue;
    }
    const prev = stored.get(v.rowId);
    const same = prev && prev.status === 'ok' && prev.sourceRowFingerprint === v.normalized.rowFingerprint && artifactsExist(prev)
      && complianceSignature(prev.compliance) === complianceSignature(preReport);
    if (!args.force && same) {
      rows.push({ ...prev, compliance: prev.compliance || preReport, rowIndex: i, lineNo: raw.__line || prev.lineNo || null, reused: true, workerInvoked: false, workerCallsDelta: 0, incremental: prev.incremental || 'row', recomputedShots: prev.recomputedShots || [] });
      continue;
    }
    const rec = rowFromNormalized(v.normalized, raw, i);
    if (prev && prev.redoHistory) rec.redoHistory = prev.redoHistory;
    const changedShots = prev && Array.isArray(prev.shotFingerprints) ? diffShotFingerprints(prev.shotFingerprints, rec.shotFingerprints) : [1, 2, 3, 4, 5, 6];
    const job = { action: 'compose', outRoot: path.join(outDir, 'sandbox-runs'), sceneId: rec.sceneId, inputs: rec.inputs, projectTitle: rec.projectTitle, ffmpegDir: ffmpegDirOf(args), rowId: rec.rowId, rowFingerprint: rec.sourceRowFingerprint, complianceMode: rowMode, complianceDictPath: baseCompliance.dictPath };
    workerCalls += 1;
    const res = runWorkerJob(outDir, job);
    if (!res.ok) {
      rec.status = 'error'; rec.error = res.error || res.code || 'worker failed'; rec.code = res.code || ''; rec.workerInvoked = true; rec.workerCallsDelta = 1; rec.changedShotsSinceLast = changedShots; rec.updatedAt = now();
      if (res.compliance) rec.compliance = res.compliance;
    } else {
      applyWorkerResult(rec, res, { workerInvoked: true, reused: false, incremental: 'row', recomputedShots: [1, 2, 3, 4, 5, 6] });
      if (!rec.compliance) rec.compliance = preReport;
      rec.changedShotsSinceLast = changedShots;
      writeJson(path.join(outDir, 'rows', rec.rowId, 'row-result.json'), rec);
    }
    rows.push(rec);
  }
  const { ledger, ledgerPath } = writeBatchLedger(outDir, { csvPath, rows, workerCalls, prev: prevLedger, resume: Boolean(args.resume), force: Boolean(args.force) });
  const ok = ledger.summary.allOk;
  return { ok, command: 'batch', outDir, csvPath, ledgerPath, workerCalls, summary: ledger.summary, complianceSummary: ledger.complianceSummary, complianceMode: baseCompliance.mode, reviewCount: ledger.reviewLedger.length, rows: rows.map((r) => ({ rowId: r.rowId, lineNo: r.lineNo, sceneId: r.sceneId, status: r.status, code: r.code || '', error: r.error || '', errors: r.errors || [], complianceStatus: (r.compliance && r.compliance.status) || '', complianceHits: (r.compliance && r.compliance.totalHits) || 0, reused: r.reused === true, workerInvoked: r.workerInvoked === true, videoSha256: r.videoSha256 || '', zipSha256: r.zipSha256 || '', recomputedShots: r.recomputedShots || [], changedShotsSinceLast: r.changedShotsSinceLast || [] })), reviewLedger: ledger.reviewLedger, exitHint: ok ? 0 : 2 };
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
  // 驳回后返工凭证：redo 必须关联该行未闭环的岗位驳回记录（可用 --reject-id 显式指定；无岗位驳回时为 null）
  const rejectIdArg = args['reject-id'] !== undefined && args['reject-id'] !== true ? String(args['reject-id']).trim() : '';
  const voucherRes = reviewWorkflow.resolveReworkVoucher(row, { rejectId: rejectIdArg, shotNo });
  if (!voucherRes.ok) fail(voucherRes.code || 'REJECT_VOUCHER_INVALID', voucherRes.error || '返工凭证无效', { rowId: row.rowId, rejectId: rejectIdArg, shotNo });
  const voucher = voucherRes.voucher ? { ...voucherRes.voucher, rowId: row.rowId, shotNo, at: now() } : null;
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
  // 单镜重做前合规预检：strict 命中 block 级违禁词直接阻断，不写 row-result / 账本 / 配音 / 成片
  const compliance = complianceOptsOf(args);
  const preReport = precheckRowCompliance({ sceneId: v.normalized.sceneId, inputs: v.normalized.inputs, compliance });
  const job = { action: 'redo', outRoot: path.join(outDir, 'sandbox-runs'), runId: row.runId, sceneId: row.sceneId, shotNo, line: v.normalized.lines[shotNo - 1], speakerId: args.speaker || v.normalized.speakers?.[shotNo - 1] || '', reason, voucher, ffmpegDir: ffmpegDirOf(args), rowId: row.rowId, complianceMode: compliance.mode, complianceDictPath: compliance.dictPath, previous: { videoSha256: row.videoSha256, frames: row.frames || [], wavs: row.wavs || [], reviewLog: row.reviewLog || [], lines: row.lines || [], shots: row.shots || [] } };
  const before = { videoSha256: row.videoSha256, wavFingerprints: row.wavFingerprints || [], framesFingerprints: row.framesFingerprints || [], rowFingerprint: row.effectiveRowFingerprint };
  const res = runWorkerJob(outDir, job);
  if (!res.ok) fail(res.code || 'REDO_FAILED', res.error || 'redo worker failed', { rowId: row.rowId, shotNo });
  const updated = { ...row };
  updated.inputs = v.normalized.inputs; updated.lines = v.normalized.lines; updated.shots = v.normalized.shots; updated.shotFingerprints = v.normalized.shotFingerprints;
  updated.effectiveRowFingerprint = v.normalized.rowFingerprint; updated.brand = v.normalized.brand; updated.title = v.normalized.title; updated.spec = v.normalized.spec;
  updated.roles = v.normalized.roles; updated.speakers = v.normalized.speakers; updated.projectTitle = v.normalized.projectTitle;
  // 源 CSV 行指纹保持不变：若后续 batch 以同一 CSV 行复跑，则按 sourceRowFingerprint 复用当前（含重做）结果
  applyWorkerResult(updated, res, { workerInvoked: true, reused: false, incremental: 'shot', recomputedShots: [shotNo] });
  if (!updated.compliance) updated.compliance = preReport;
  const othersWavsUnchanged = before.wavFingerprints.filter((w) => w.shotNo !== shotNo).every((w) => (updated.wavFingerprints || []).some((n) => n.shotNo === w.shotNo && n.sha256 === w.sha256));
  const othersFramesUnchanged = before.framesFingerprints.filter((f) => f.shotNo !== shotNo).every((f) => (updated.framesFingerprints || []).some((n) => n.shotNo === f.shotNo && n.sha256 === f.sha256));
  const beforeFrame = (before.framesFingerprints || []).find((f) => f.shotNo === shotNo) || {};
  const afterFrame = (updated.framesFingerprints || []).find((f) => f.shotNo === shotNo) || {};
  const beforeWav = (before.wavFingerprints || []).find((w) => w.shotNo === shotNo) || {};
  const afterWav = (updated.wavFingerprints || []).find((w) => w.shotNo === shotNo) || {};
  const frameChanged = Boolean(beforeFrame.sha256 && afterFrame.sha256 && beforeFrame.sha256 !== afterFrame.sha256);
  const wavChanged = Boolean(beforeWav.sha256 && afterWav.sha256 && beforeWav.sha256 !== afterWav.sha256);
  const targetShotChanged = frameChanged || wavChanged;
  const voucherFull = voucher ? { ...voucher, rowId: row.rowId, shotNo, beforeVideoSha256: before.videoSha256, afterVideoSha256: updated.videoSha256, targetShotChanged, beforeFrameSha256: beforeFrame.sha256 || '', afterFrameSha256: afterFrame.sha256 || '', beforeWavSha256: beforeWav.sha256 || '', afterWavSha256: afterWav.sha256 || '' } : null;
  const redoEntry = { at: now(), rowId: row.rowId, shotNo, line: updated.lines[shotNo - 1], speakerId: job.speakerId, reason, lockSha256: lockSha, beforeVideoSha256: before.videoSha256, afterVideoSha256: updated.videoSha256, recomputedShots: [shotNo], othersWavsUnchanged, othersFramesUnchanged, targetShotChanged, voucher: voucherFull, redo: res.redo || null };
  updated.redoHistory = [...(row.redoHistory || []), redoEntry];
  writeJson(path.join(outDir, 'rows', row.rowId, 'row-result.json'), updated);
  if (!prevLedger || (!prevLedger.csvPath && prevLedger.rows && prevLedger.rows.length === 1)) writeJson(path.join(outDir, 'row-result.json'), updated);
  const rows = prevLedger ? prevLedger.rows.map((r) => (r.rowId === row.rowId ? updated : r)) : [updated];
  const { ledger, ledgerPath } = writeBatchLedger(outDir, { csvPath: prevLedger?.csvPath || '', rows, workerCalls: 1, prev: prevLedger });
  return { ok: true, command: 'redo', outDir, ledgerPath, rowId: row.rowId, shotNo, reason, lockChecked: Boolean(lockSha), voucher: redoEntry.voucher, redo: res.redo || null, before, after: { videoSha256: updated.videoSha256, videoPath: updated.videoPath, zipSha256: updated.zipSha256, zipPath: updated.zipPath, framesFingerprints: updated.framesFingerprints, wavFingerprints: updated.wavFingerprints }, compliance: updated.compliance || preReport, othersWavsUnchanged, othersFramesUnchanged, reviewLog: updated.reviewLog, reviewCount: ledger.reviewLedger.length, summary: ledger.summary };
}

/**
 * 把 A/B 账本里选中的单镜素材回灌主片重合成（或回退）：
 * 强制 --row（明确作用域）、--reason（具体理由）、--if-sha（64 位乐观锁，不匹配 exit 3 不改任何文件）；
 * worker 只重渲染目标镜动态帧并重新合成 1080P 成片 + 导出验收包，其余 5 镜动态帧与 6 镜 WAV 复用不变。
 */
function applySelectedAsset({ outDir, rowId, shotNo, reason, lockSha, ffmpegDir, action, version = '', compliance = null }) {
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
  // 回灌/回退主片前合规预检：strict 命中 block 级违禁词直接阻断（不改 A/B 指针、不改主片与账本）
  const comp = compliance || { mode: 'warn', dict: null, dictPath: '' };
  const preReport = precheckRowCompliance({ sceneId: row.sceneId, inputs: row.inputs || { lines: row.lines || [] }, compliance: comp });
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
    ffmpegDir: ffmpegDir || '', rowId: row.rowId, sceneId: row.sceneId,
    complianceMode: comp.mode, complianceDictPath: comp.dictPath || '',
    previous: { videoSha256: row.videoSha256, zipSha256: row.zipSha256 || '', sceneId: row.sceneId, inputs: row.inputs || null, frames: row.frames || [], wavs: row.wavs || [], reviewLog: row.reviewLog || [], lines: row.lines || [], shots: row.shots || [], assetHistory: row.assetHistory || [] },
  };
  const res = runWorkerJob(outDir, job);
  if (!res.ok) fail(res.code || 'ASSET_RECOMPOSE_FAILED', res.error || 'applyShotAsset worker failed', { rowId: row.rowId, shotNo, version: resolved.version });
  const updated = { ...row };
  applyWorkerResult(updated, res, { workerInvoked: true, reused: false, incremental: 'shot-asset', recomputedShots: [shotNo] });
  if (!updated.compliance) updated.compliance = preReport;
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
    compliance: updated.compliance || preReport,
    reviewCount: ledger.reviewLedger.length, summary: ledger.summary,
  };
}

/**
 * 只读合规预检：对账本中的某行（--out <dir> [--row <rowId>]）或直接给定的行对象（--row-json <json> / --row @file.json）
 * 运行合规违禁词预检，返回结构化合规报告（不写任何文件；--report-out <file> 可显式另存报告）。
 */
async function cmdComplianceCheck(args) {
  const compliance = complianceOptsOf(args);
  let sceneId = ''; let inputs = null; let rowRef = '';
  const rawRow = args['row-json'] !== undefined ? args['row-json'] : args.row;
  const rawStr = rawRow !== undefined && rawRow !== null && rawRow !== true ? String(rawRow) : '';
  const looksLikeRowJson = args['row-json'] !== undefined || rawStr.trim().startsWith('@') || rawStr.trim().startsWith('{');
  if (looksLikeRowJson) {
    let row = null;
    if (rawStr.trim().startsWith('@')) row = readJson(path.resolve(rawStr.trim().slice(1)), null);
    else { try { row = JSON.parse(rawStr); } catch (e) { fail('BAD_ROW_JSON', `行 JSON 不合法：${e.message}`); } }
    if (!row || typeof row !== 'object') fail('BAD_ROW_JSON', '无法解析行对象（请用 --row-json <json> 或 --row @file.json）');
    const v = validateAndNormalizeRow(row, 0);
    if (!v.ok) fail('BAD_ROW', v.errors.join('；'), { errors: v.errors });
    sceneId = v.normalized.sceneId; inputs = v.normalized.inputs; rowRef = v.normalized.rowId;
  } else {
    if (!args.out || args.out === true) fail('ARGS_REQUIRED', 'compliance-check 需要 --out <dir> [--row <rowId>]（账本行）或 --row-json <json> / --row @file.json');
    const outDir = path.resolve(String(args.out));
    const rowId = rawStr.trim();
    const { row } = findLedgerRow(outDir, rowId);
    if (!row) fail('ROW_NOT_FOUND', '账本中无该行：' + (rowId || '(默认)'));
    sceneId = row.sceneId; inputs = row.inputs || { lines: row.lines || [] }; rowRef = row.rowId || '';
  }
  let report;
  try { report = complianceGuard.checkCompliance({ sceneId, inputs, mode: compliance.mode, dict: compliance.dict }); } catch (e) { fail(e.code || 'COMPLIANCE_ERROR', e.message); }
  const result = { ok: true, command: 'compliance-check', sceneId, rowId: rowRef, mode: compliance.mode, blocked: !report.allowed, compliance: report, suggestions: report.suggestions, report };
  if (args['report-out'] && args['report-out'] !== true) {
    const file = path.resolve(String(args['report-out']));
    writeJson(file, report);
    result.reportPath = file;
  }
  return result;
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
  return { ok: verify.ok, command: 'export', outDir, rowId: rec.rowId, runId: rec.runId, zipPath: rec.zipPath, zipName: path.basename(rec.zipPath || ''), zipSha256: rec.zipSha256, zipBytes: rec.zipBytes, videoSha256: rec.videoSha256, verify, reviewLog, compliance: rec.compliance || null, complianceSummary: complianceGuard.summarizeComplianceReport(rec.compliance || null), reviewSummary: { total: reviewLog.length, rejects: reviewLog.filter((r) => r.decision === 'reject').length, approves: reviewLog.filter((r) => r.decision === 'approve').length, lastDecision: reviewLog.length ? reviewLog[reviewLog.length - 1].decision : '' } };
}

/** 三套核心垂类审校表：不带 --scene 返回摘要列表，带 --scene <ecommerce|knowledge|drama> 返回完整表（含按场景过滤后的禁用词）。 */
async function cmdReviewPlaybooks(args) {
  const sceneId = args.scene && args.scene !== true ? String(args.scene).trim() : '';
  if (sceneId) {
    const playbook = reviewPlaybooks.getReviewPlaybook(sceneId, {});
    if (!playbook) fail('PLAYBOOK_NOT_FOUND', `暂无该场景的审校表：${sceneId}（支持：${reviewPlaybooks.CORE_SCENES.join(' / ')}）`);
    return { ok: true, command: 'review-playbooks', sceneId, playbook };
  }
  return {
    ok: true, command: 'review-playbooks',
    coreScenes: reviewPlaybooks.CORE_SCENES.slice(),
    playbooks: reviewPlaybooks.listReviewPlaybooks({}),
    hint: '加 --scene <ecommerce|knowledge|drama> 查看该模板完整岗位角色、闸门清单与适用禁用词',
  };
}

/** 岗位审校：approve / reject 落账（驳回必填理由、校验岗位分派与重试上限、给出真实影响集）。 */
async function cmdReview(args) {
  const outDir = path.resolve(String(args.out || ''));
  if (!args.out || args.out === true || !args.row || args.row === true) {
    fail('ARGS_REQUIRED', 'review 需要 --out <dir> --row <rowId> --gate <闸门id> --decision approve|reject [--reason <理由>] [--reviewer <姓名>] [--role <岗位>] [--target film|shot:N]');
  }
  const rowId = String(args.row);
  const gateId = args.gate && args.gate !== true ? String(args.gate) : '';
  if (!gateId) fail('GATE_REQUIRED', 'review 需要 --gate <闸门 id>（用 review-playbooks --scene <场景> 查看该场景的闸门）');
  const { ledger, row } = findLedgerRow(outDir, rowId);
  if (!row) fail('ROW_NOT_FOUND', '账本中无该行：' + rowId);
  const res = reviewWorkflow.recordReviewDecision(row, {
    gateId,
    decision: args.decision && args.decision !== true ? String(args.decision) : '',
    reason: args.reason !== undefined && args.reason !== true ? String(args.reason) : '',
    reviewer: args.reviewer !== undefined && args.reviewer !== true ? String(args.reviewer) : '',
    role: args.role !== undefined && args.role !== true ? String(args.role) : '',
    target: args.target !== undefined && args.target !== true ? String(args.target) : undefined,
  });
  if (!res.ok) fail(res.code || 'REVIEW_FAILED', res.error || '审校记录失败', { rowId: row.rowId, sceneId: row.sceneId || '', gateId, problems: res.problems || [], openRejectReviewIds: res.openRejectReviewIds || [] });

  const updated = {
    ...row,
    reviewLog: res.reviewLog,
    lastReviewAt: now(),
    reviewAssignment: reviewWorkflow.buildReviewAssignment({ ...row, reviewLog: res.reviewLog }),
    updatedAt: now(),
  };
  // 把最新审校账本同步到该 run 的 sandbox 状态并重新导出离线验收包：
  // 保证 review-log.json / review-log.csv / acceptance-report.html 与 checksums 都包含本次岗位签核与驳回理由。
  let packageInfo = { refreshed: false };
  let finalRow = updated;
  const statePath = updated.runId ? path.join(outDir, 'sandbox-runs', 'offline-sandbox', updated.runId, 'sandbox-state.json') : '';
  if (statePath && fs.existsSync(statePath)) {
    try {
      const st = readJson(statePath, null);
      if (st && st.runId === updated.runId) {
        st.reviewLog = res.reviewLog;
        writeJson(statePath, st);
        const exp = runWorkerJob(outDir, {
          action: 'export', outRoot: path.join(outDir, 'sandbox-runs'), runId: updated.runId,
          ffmpegDir: ffmpegDirOf(args), rowId: updated.rowId,
        });
        if (exp.ok) {
          finalRow = { ...updated };
          applyWorkerResult(finalRow, exp, { workerInvoked: true, reused: false, incremental: 'export' });
          finalRow.reviewLog = res.reviewLog;
          finalRow.lastReviewAt = updated.lastReviewAt;
          finalRow.reviewAssignment = updated.reviewAssignment;
          packageInfo = { refreshed: true, zipPath: finalRow.zipPath, zipSha256: finalRow.zipSha256, zipBytes: finalRow.zipBytes, verify: finalRow.verify || null };
        } else {
          packageInfo = { refreshed: false, error: exp.error || exp.code || 'export failed' };
        }
      }
    } catch (e) {
      packageInfo = { refreshed: false, error: String(e && e.message ? e.message : e) };
    }
  } else {
    packageInfo = { refreshed: false, error: 'sandbox-state.json 不存在，未重新打包（账本已落盘）' };
  }

  const rowDir = path.join(outDir, 'rows', row.rowId);
  fs.mkdirSync(rowDir, { recursive: true });
  writeJson(path.join(rowDir, 'row-result.json'), finalRow);
  writeJson(path.join(rowDir, 'review-log.json'), res.reviewLog);
  const singlePath = path.join(outDir, 'row-result.json');
  const single = readJson(singlePath, null);
  if (single && single.rowId === row.rowId) {
    writeJson(singlePath, finalRow);
    writeJson(path.join(outDir, 'review-log.json'), res.reviewLog);
  }
  const nextLedger = ledger && Array.isArray(ledger.rows)
    ? { ...ledger, rows: ledger.rows.map((r) => (r.rowId === row.rowId ? finalRow : r)) }
    : null;
  const rowsForLedger = nextLedger ? nextLedger.rows : [finalRow];
  const written = writeBatchLedger(outDir, { csvPath: (nextLedger && nextLedger.csvPath) || '', rows: rowsForLedger, workerCalls: packageInfo.refreshed ? 1 : 0, prev: nextLedger });
  return {
    ok: true, command: 'review', outDir, rowId: finalRow.rowId, sceneId: finalRow.sceneId,
    decision: res.record.decision, record: res.record, impact: res.impact || null,
    gate: res.gate, playbook: res.playbook,
    reviewState: reviewWorkflow.rowReviewState(finalRow, reviewPlaybooks.getReviewPlaybook(finalRow.sceneId)),
    reviewLogPath: path.join(rowDir, 'review-log.json'),
    packageRefreshed: packageInfo.refreshed === true, package: packageInfo,
    ledgerPath: written.ledgerPath, reviewLedgerPath: written.reviewLedgerPath, reviewLedgerCsvPath: written.reviewLedgerCsvPath,
    reviewTotals: written.reviewLedger.totals,
  };
}

/** 重建并输出批量汇总审校账本（batch-review-ledger.json / .csv）。 */
async function cmdBatchLedger(args) {
  const outDir = path.resolve(String(args.out || ''));
  if (!args.out || args.out === true) fail('OUT_REQUIRED', 'batch-ledger 需要 --out <dir>');
  const ledger = readJson(path.join(outDir, 'batch-ledger.json'), null);
  if (!ledger || !Array.isArray(ledger.rows)) fail('LEDGER_NOT_FOUND', '未找到 batch-ledger.json：' + outDir + '（请先运行 batch 或 compose）');
  const written = writeBatchLedger(outDir, { csvPath: ledger.csvPath || '', rows: ledger.rows, workerCalls: 0, prev: ledger });
  const rl = written.reviewLedger;
  return {
    ok: true, command: 'batch-ledger', outDir,
    ledgerPath: written.ledgerPath, reviewLedgerPath: written.reviewLedgerPath, reviewLedgerCsvPath: written.reviewLedgerCsvPath,
    totals: rl.totals,
    entries: rl.entries.map((e) => ({
      rowId: e.rowId, sceneId: e.sceneId, rowStatus: e.rowStatus, hasPlaybook: e.hasPlaybook, reviewState: e.reviewState,
      approves: e.approves, staleApproves: e.staleApproves || 0, rejects: e.rejects, latestRejectReason: e.latestRejectReason, complianceStatus: e.complianceStatus,
      reworkVouchers: (e.reworkVouchers || []).map((v) => ({ rejectReviewId: v.rejectReviewId, rowId: v.rowId, gateId: v.gateId, gateTitle: v.gateTitle, targetNodeId: v.targetNodeId, shotNo: v.shotNo, at: v.at, rejectReason: v.rejectReason, beforeVideoSha256: v.beforeVideoSha256, afterVideoSha256: v.afterVideoSha256, targetShotChanged: v.targetShotChanged === true })),
      gates: e.gates.map((g) => ({ id: g.id, title: g.title, roleLabel: g.roleLabel, status: g.status, stale: g.stale === true, staleApproval: g.staleApproval === true, staleApproves: g.staleApproves || 0, reworkPending: g.reworkPending === true, rejectClosed: g.rejectClosed === true, openRejects: g.openRejects || 0, openRejectReviewIds: g.openRejectReviewIds || [], rejects: g.rejects, approves: g.approves, remainingRetries: g.remainingRetries, lastReason: g.lastReason, lastTarget: g.lastTarget, rejectsWithRework: g.rejectsWithRework || [] })),
    })),
  };
}

/** 批量导出校验：对账本内每条成片离线包做成员完整性、零外链、checksums 100% 校验，输出 batch-export-ledger.json。 */
async function cmdExportBatch(args) {
  const outDir = path.resolve(String(args.out || ''));
  if (!args.out || args.out === true) fail('OUT_REQUIRED', 'export-batch 需要 --out <dir>');
  const ledger = readJson(path.join(outDir, 'batch-ledger.json'), null);
  if (!ledger || !Array.isArray(ledger.rows) || !ledger.rows.length) fail('LEDGER_NOT_FOUND', '未找到 batch-ledger.json 或账本为空：' + outDir + '（请先运行 batch 或 compose）');
  const JSZip = require('jszip');
  const rows = [];
  for (const row of ledger.rows) {
    const base = { rowId: row.rowId || '', sceneId: row.sceneId || '', rowStatus: row.status || '', zipPath: row.zipPath || '' };
    if (row.status !== 'ok') {
      rows.push({ ...base, ok: false, code: row.code || 'ROW_NOT_OK', error: row.error || '该行未成功出片，没有离线验收包', zipExists: false, verified: false });
      continue;
    }
    const zipPath = row.zipPath || '';
    const zipExists = Boolean(zipPath && fs.existsSync(zipPath));
    if (!zipExists) {
      rows.push({ ...base, ok: false, code: 'ZIP_MISSING', error: '离线验收包不存在：' + zipPath, zipExists: false, verified: false });
      continue;
    }
    try {
      const verify = await verifyZip(zipPath);
      const zip = await JSZip.loadAsync(fs.readFileSync(zipPath));
      const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
      const texts = {};
      for (const n of ['acceptance-report.html', 'README.md']) {
        if (zip.file(n)) texts[n] = await zip.file(n).async('string');
      }
      const audit = reviewWorkflow.auditOfflinePackage({ fileNames: names, texts });
      let compliance = { present: false, parsed: false, screeningOnly: false, ruleVersion: '', status: '' };
      if (zip.file('compliance-report.json')) {
        compliance.present = true;
        try {
          const parsed = JSON.parse(await zip.file('compliance-report.json').async('string'));
          compliance.parsed = true;
          compliance.screeningOnly = parsed.screeningOnly === true;
          compliance.ruleVersion = String(parsed.ruleVersion || '');
          compliance.status = String(parsed.status || '');
        } catch { /* 报告损坏时 parsed 保持 false */ }
      }
      let reviewLogCount = 0;
      if (zip.file('review-log.json')) {
        try { const rl = JSON.parse(await zip.file('review-log.json').async('string')); reviewLogCount = Array.isArray(rl) ? rl.length : 0; } catch { /* ignore */ }
      }
      const ok = verify.ok === true && audit.ok === true && compliance.parsed === true;
      rows.push({
        ...base, zipExists: true, zipName: path.basename(zipPath),
        zipSha256: fileSha256(zipPath), zipBytes: fs.statSync(zipPath).size,
        verified: verify.ok === true, verify,
        audit, compliance, reviewLogCount, ok,
      });
    } catch (e) {
      rows.push({ ...base, ok: false, code: 'PACKAGE_AUDIT_FAILED', error: String(e && e.message ? e.message : e), zipExists: true, verified: false });
    }
  }
  const exportLedger = reviewWorkflow.buildBatchExportLedger({ outDir, rows, generatedAt: now() });
  const exportLedgerPath = path.join(outDir, 'batch-export-ledger.json');
  writeJson(exportLedgerPath, exportLedger);
  return { ok: exportLedger.totals.allOk, command: 'export-batch', outDir, exportLedgerPath, totals: exportLedger.totals, rows };
}

function rowForComfy(args) {
  return { sceneId: String(args.scene || 'training'), brand: String(args.brand || '造物'), title: String(args.title || '无头镜头'), lines: Array.isArray(args.lines) ? args.lines : [] };
}

// ---------------------------------------------------------------------------
// 长文 / 网页 / 长资料 → 双比例口播切片矩阵（每段 3 镜 × 16:9 与 9:16 1080P；改一段只重做一段）
// ---------------------------------------------------------------------------
function clipsLibOf() { return require('../shared/longform-clips.cjs'); }

function summarizeClipVideos(result) {
  if (!result || !result.videos) return null;
  const out = {};
  for (const [ratio, v] of Object.entries(result.videos)) {
    out[ratio] = { mp4Path: v.mp4Path, sha256: v.sha256, bytes: v.bytes, width: v.width, height: v.height, durationSec: v.durationSec, frames: (v.frames || []).map((f) => ({ shotNo: f.shotNo, sha256: f.sha256, maxFgBottom: f.maxFgBottom, limitPx: f.limitPx })) };
  }
  return out;
}

function cmdClipsAnalyze(args) {
  const lib = clipsLibOf();
  const outDir = path.resolve(String(args.out || ''));
  if (!args.out || args.out === true) fail('ARGS_REQUIRED', 'clips-analyze 需要 --out <dir>');
  const fileArg = args.file && args.file !== true ? path.resolve(String(args.file)) : '';
  let raw = ''; let filename = '';
  if (fileArg) {
    if (!fs.existsSync(fileArg)) fail('FILE_NOT_FOUND', `找不到长文文件：${fileArg}`);
    raw = fs.readFileSync(fileArg, 'utf8'); filename = path.basename(fileArg);
  } else if (typeof args.text === 'string') { raw = args.text; filename = 'inline.txt'; }
  else fail('ARGS_REQUIRED', 'clips-analyze 需要 --file <长文 .txt/.md/.html> 或 --text <文本>');
  const seriesPath = path.join(outDir, 'series.json');
  if (fs.existsSync(seriesPath) && args.force !== true) fail('SERIES_EXISTS', `已存在切片清单 ${seriesPath}；如需重新分析请加 --force`);
  let series;
  try {
    series = lib.analyzeLongform({
      text: raw, filename,
      title: args.title && args.title !== true ? String(args.title) : '',
      brand: args.brand && args.brand !== true ? String(args.brand) : '',
      languages: args.languages && args.languages !== true ? String(args.languages).split(',').map((s) => s.trim()).filter(Boolean) : ['zh-CN'],
      clipCount: args.clips ? Number(args.clips) : 0,
      voiceProfile: args.voice && args.voice !== true ? String(args.voice) : 'brand-lock',
    });
  } catch (e) {
    if (e && e.code) fail(e.code, e.message, e.actualChars !== undefined ? { actualChars: e.actualChars, minChars: e.minChars } : {});
    throw e;
  }
  const clean = lib.normalizeSourceText(raw, filename);
  fs.mkdirSync(outDir, { recursive: true });
  writeJson(seriesPath, series);
  fs.writeFileSync(path.join(outDir, 'source.txt'), clean + '\n', 'utf8');
  return {
    ok: true, command: 'clips-analyze', outDir, seriesPath, title: series.title, brand: series.brand,
    sourceChars: series.source.chars, clipCount: series.clips.length, orientations: series.orientations, languages: series.languages,
    voiceProfile: series.voiceProfile,
    clips: series.clips.map((c) => ({
      id: c.id, index: c.index, title: c.title, hook: c.hook, points: c.points, keyQuote: c.keyQuote, fingerprint: c.fingerprint,
      shots: c.shots.map((s) => ({ shotNo: s.shotNo, role: s.role, narration: s.narration, subtitle: s.subtitle })),
    })),
  };
}

async function cmdClipsCompose(args) {
  const lib = clipsLibOf();
  if (!args.out || args.out === true) fail('ARGS_REQUIRED', 'clips-compose 需要 --out <dir>');
  const outDir = path.resolve(String(args.out));
  const seriesPath = path.join(outDir, 'series.json');
  if (!fs.existsSync(seriesPath)) fail('SERIES_NOT_FOUND', `未找到切片清单：${seriesPath}（请先运行 clips-analyze）`);
  const series = readJson(seriesPath, null);
  const problems = lib.validateSeries(series);
  if (problems.length) fail('SERIES_INVALID', problems.join('；'));
  const orientations = lib.parseOrientations(args.ratios && args.ratios !== true ? String(args.ratios) : '');
  const only = args.clip && args.clip !== true ? String(args.clip).split(',').map((s) => s.trim()).filter(Boolean) : [];
  for (const id of only) if (!series.clips.some((c) => c.id === id)) fail('CLIP_NOT_FOUND', `未找到切片：${id}`);
  const targets = series.clips.filter((c) => !only.length || only.includes(c.id));
  const resultOf = (id) => readJson(path.join(outDir, 'clips', id, 'clip-result.json'), null);
  const need = targets.filter((c) => args.force === true || !lib.clipIsCurrent(c, resultOf(c.id), orientations, fs.existsSync));
  let workerResult = null; let workerCalls = 0;
  if (need.length) {
    workerCalls = 1;
    workerResult = runWorkerJob(outDir, {
      action: 'longformCompose', jobId: `clips-compose-${Date.now()}`, outRoot: outDir, outDir, seriesPath,
      clipIds: need.map((c) => c.id), orientations, force: args.force === true, ffmpegDir: ffmpegDirOf(args),
    });
    if (!workerResult || workerResult.ok !== true) {
      const failed = workerResult || { code: 'WORKER_NO_RESULT', error: 'worker 未返回结果' };
      return { ok: false, command: 'clips-compose', code: failed.code || 'CLIPS_COMPOSE_FAILED', error: failed.error || '切片合成失败', outDir, workerCalls, worker: { jobId: failed.jobId || '', exitCode: failed.workerExitCode, logPath: failed.logPath || '' } };
    }
  }
  const updated = {
    ...series, updatedAt: now(),
    clips: series.clips.map((c) => {
      const r = resultOf(c.id);
      if (!r || r.fingerprint !== c.fingerprint) return c;
      return { ...c, composedFingerprint: c.fingerprint, composedAt: r.composedAt, status: 'composed' };
    }),
  };
  writeJson(seriesPath, updated);
  const logPath = path.join(outDir, 'compose-log.json');
  const log = Array.isArray(readJson(logPath, [])) ? readJson(logPath, []) : [];
  log.push({ at: now(), action: 'clips-compose', orientations, requestedClipIds: targets.map((c) => c.id), recomposedClipIds: need.map((c) => c.id), reusedClipIds: targets.filter((c) => !need.includes(c)).map((c) => c.id), workerCalls });
  writeJson(logPath, log);
  const clipsOut = series.clips.map((c) => {
    const r = resultOf(c.id);
    const current = Boolean(r && r.fingerprint === c.fingerprint && lib.clipIsCurrent(c, r, orientations, fs.existsSync));
    return { clipId: c.id, fingerprint: c.fingerprint, revision: c.revision || 1, composed: Boolean(r && r.fingerprint === c.fingerprint), reused: !need.includes(c), videos: r && r.fingerprint === c.fingerprint ? summarizeClipVideos(r) : null };
  });
  return {
    ok: true, command: 'clips-compose', outDir, orientations, workerCalls,
    recomposedClipIds: need.map((c) => c.id), reusedClipIds: targets.filter((c) => !need.includes(c)).map((c) => c.id),
    clips: clipsOut, worker: workerResult ? { jobId: workerResult.jobId, exitCode: workerResult.workerExitCode } : null,
  };
}

async function cmdClipsRedo(args) {
  const lib = clipsLibOf();
  if (!args.out || args.out === true) fail('ARGS_REQUIRED', 'clips-redo 需要 --out <dir>');
  const outDir = path.resolve(String(args.out));
  const seriesPath = path.join(outDir, 'series.json');
  if (!fs.existsSync(seriesPath)) fail('SERIES_NOT_FOUND', `未找到切片清单：${seriesPath}`);
  const series = readJson(seriesPath, null);
  const clipId = args.clip && args.clip !== true ? String(args.clip).trim() : '';
  if (!clipId) fail('CLIP_REQUIRED', 'clips-redo 需要 --clip <clip-02>');
  const reason = args.reason && args.reason !== true ? String(args.reason).trim() : '';
  if (!reason) fail('REASON_REQUIRED', 'clips-redo 必须给出 --reason <改词理由>');
  const edit = { clipId, reason };
  if (args.title && args.title !== true) edit.title = String(args.title);
  if (args.text && args.text !== true) { edit.shotNo = args.shot ? Number(args.shot) : 2; edit.narration = String(args.text); }
  if (args.line && args.line !== true) { edit.shotNo = args.shot ? Number(args.shot) : 2; edit.narration = String(args.line); }
  if (args.narration && args.narration !== true) { edit.shotNo = args.shot ? Number(args.shot) : 1; edit.narration = String(args.narration); }
  if (args.subtitle && args.subtitle !== true) { edit.shotNo = args.shot ? Number(args.shot) : 1; edit.subtitle = String(args.subtitle); }
  if (args['subtitles-json'] && args['subtitles-json'] !== true) {
    try { edit.subtitleI18n = JSON.parse(String(args['subtitles-json'])); } catch { fail('BAD_JSON', '--subtitles-json 不是合法 JSON（如 {"en-US":["line1","line2","line3"]}）'); }
  }
  const editKeys = Object.keys(edit).filter((k) => !['clipId', 'reason', 'shotNo'].includes(k));
  if (!editKeys.length) fail('ARGS_REQUIRED', 'clips-redo 需要至少一项编辑：--title / --text / --line / --shot N --narration|--subtitle / --subtitles-json');
  let res;
  try { res = lib.applyClipEdit(series, edit, now()); } catch (e) { if (e && e.code) fail(e.code, e.message); throw e; }
  if (!res.changed) {
    return { ok: true, command: 'clips-redo', outDir, clipId, changed: false, workerCalls: 0, message: '改后内容与改前一致，未重做任何切片', untouchedClipIds: series.clips.filter((c) => c.id !== clipId).map((c) => c.id) };
  }
  writeJson(seriesPath, res.series);
  const orientations = lib.parseOrientations(args.ratios && args.ratios !== true ? String(args.ratios) : '');
  const workerResult = runWorkerJob(outDir, {
    action: 'longformCompose', jobId: `clips-redo-${Date.now()}`, outRoot: outDir, outDir, seriesPath,
    clipIds: [clipId], orientations, force: true, ffmpegDir: ffmpegDirOf(args),
  });
  const resultPath = path.join(outDir, 'clips', clipId, 'clip-result.json');
  const clipResult = readJson(resultPath, null);
  const ok = Boolean(workerResult && workerResult.ok === true && clipResult && clipResult.fingerprint === res.afterFingerprint);
  if (ok) {
    const updated = {
      ...res.series,
      clips: res.series.clips.map((c) => (c.id === clipId ? { ...c, composedFingerprint: c.fingerprint, composedAt: clipResult.composedAt, status: 'composed' } : c)),
    };
    writeJson(seriesPath, updated);
  }
  const untouched = res.series.clips.filter((c) => c.id !== clipId).map((c) => c.id);
  const logPath = path.join(outDir, 'redo-log.json');
  const log = Array.isArray(readJson(logPath, [])) ? readJson(logPath, []) : [];
  log.push({
    at: now(), clipId, reason, changedFields: res.changedFields, beforeFingerprint: res.beforeFingerprint, afterFingerprint: res.afterFingerprint,
    recomposedClipIds: [clipId], untouchedClipIds: untouched, workerCalls: 1, ok, newVideos: summarizeClipVideos(clipResult),
    error: ok ? '' : ((workerResult && (workerResult.error || workerResult.code)) || 'worker failed'),
  });
  writeJson(logPath, log);
  const base = {
    command: 'clips-redo', outDir, clipId, changed: true, changedFields: res.changedFields, reason,
    beforeFingerprint: res.beforeFingerprint, afterFingerprint: res.afterFingerprint,
    workerCalls: 1, recomposedClipIds: [clipId], untouchedClipIds: untouched, resultPath,
    videos: summarizeClipVideos(clipResult),
    worker: workerResult ? { jobId: workerResult.jobId, exitCode: workerResult.workerExitCode, logPath: workerResult.logPath || '' } : null,
  };
  if (!ok) return { ok: false, code: (workerResult && workerResult.code) || 'CLIPS_REDO_FAILED', error: (workerResult && workerResult.error) || '切片重做失败', ...base };
  return { ok: true, ...base };
}

async function cmdClipsExport(args) {
  const lib = clipsLibOf();
  if (!args.out || args.out === true) fail('ARGS_REQUIRED', 'clips-export 需要 --out <dir>');
  const outDir = path.resolve(String(args.out));
  const seriesPath = path.join(outDir, 'series.json');
  if (!fs.existsSync(seriesPath)) fail('SERIES_NOT_FOUND', `未找到切片清单：${seriesPath}`);
  const series = readJson(seriesPath, null);
  const problems = lib.validateSeries(series);
  if (problems.length) fail('SERIES_INVALID', problems.join('；'));
  const svc = require('../electron/services/longform-service.cjs').createLongformService({});
  const exp = await svc.exportSeriesPack({ outDir, series });
  if (!exp.ok) return { ...exp, command: 'clips-export' };
  const logPath = path.join(outDir, 'compose-log.json');
  const log = Array.isArray(readJson(logPath, [])) ? readJson(logPath, []) : [];
  log.push({ at: now(), action: 'clips-export', zipPath: exp.zipPath, zipSha256: exp.zipSha256, zipBytes: exp.zipBytes, filesCount: exp.filesCount, checksumOk: exp.checksumOk });
  writeJson(logPath, log);
  return { ...exp, command: 'clips-export' };
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  const jsonMode = args.json === true;
  let result; let exitCode = 0;
  try {
    if (!cmd || cmd === 'help' || cmd === '--help') {
      result = { ok: true, command: 'help', usage: 'zaowu-cli <scenes|sops|version|daemon|sop|design|mcp|video|compose|batch|status|redo|export|compliance-check|review-playbooks|review|batch-ledger|export-batch|clips-analyze|clips-compose|clips-redo|clips-export|comfy-run|ab-generate|ab-select|ab-apply|ab-undo> [options] [--json]', extendedCommands: 'daemon <start|status|stop> [--port N] [--user-data dir]；sop <validate|run|resume> [--sop id|--file path|--run-id id]；design <create|tokens|handoff> [--title t|--source s|--artifact-id id]；mcp install <agent> [--transport stdio|http|both] [--out-dir dir] [--force]；video breakdown <url> [--out dir]', clipsOptions: '长文口播切片矩阵：clips-analyze --file <≥2000字长文.txt|.md|.html> --out <dir> [--title <标题>] [--brand <品牌>] [--clips N] [--languages zh-CN,en-US]；clips-compose --out <dir> [--clip clip-02] [--ratios 16:9,9:16] [--force] [--ffmpeg-dir dir]；clips-redo --out <dir> --clip clip-02 --reason <理由> [--text <新口播>|--shot N --narration <新词> --subtitle <字幕>|--title <标题>|--subtitles-json <json>] [--ffmpeg-dir dir]；clips-export --out <dir>（双比例 1080P、改一段只重做该段；导出含逐条审校记录与 checksums 的系列交付包）', complianceOptions: 'compose/batch/redo/ab-apply/ab-select --apply/ab-undo --apply 支持 --compliance-mode strict|warn|off（默认 warn）与 --compliance-dict <自定义词表.json>；compliance-check 只读预检（--out <dir> [--row <id>] 或 --row-json <json> / --row @file.json，--report-out <file> 可另存报告）', reviewOptions: 'review-playbooks [--scene ecommerce|knowledge|drama] 查看审校表与适用禁用词；review --out <dir> --row <id> --gate <闸门id> --decision approve|reject [--reason <理由>] [--reviewer <姓名>] [--role <岗位>] [--target film|shot:N] [--ffmpeg-dir <含 ffmpeg/ffprobe 的目录>] 落账岗位审校（带 --ffmpeg-dir 时同步刷新该行离线验收包）；batch-ledger --out <dir> 重建批量汇总审校账本；export-batch --out <dir> 逐包审计离线验收包并输出 batch-export-ledger.json' };
    } else if (cmd === 'version') result = { ok: true, command: 'version', version: require(path.join(ROOT, 'package.json')).version, templateVersion: TEMPLATE_VERSION, root: ROOT };
    else if (cmd === 'daemon') {
      const sub = String(args._[0] || 'status').toLowerCase();
      const daemonMod = require(path.join(ROOT, 'electron', 'services', 'zaowu-daemon.cjs'));
      const userDataDir = args['user-data'] || args.userData || process.env.ZAOWU_USER_DATA || '';
      if (sub === 'status') {
        result = { command: 'daemon status', ...(await daemonMod.getDaemonStatus({ userDataDir })) };
      } else if (sub === 'stop') {
        const state = daemonMod.readDaemonState(userDataDir);
        if (!state || !state.pid) {
          result = { ok: true, command: 'daemon stop', stopped: false, message: '未检测到运行中的 daemon' };
        } else {
          try {
            process.kill(Number(state.pid), 'SIGTERM');
            result = { ok: true, command: 'daemon stop', stopped: true, pid: state.pid };
          } catch (err) {
            result = { ok: false, command: 'daemon stop', code: 'STOP_FAILED', error: err?.message || String(err) };
            exitCode = 2;
          }
        }
      } else if (sub === 'start') {
        const port = args.port !== undefined ? Number(args.port) : daemonMod.DEFAULT_DAEMON_PORT;
        const info = await daemonMod.startZaowuDaemon({ userDataDir, port });
        result = { ok: true, command: 'daemon start', pid: info.pid, port: info.port, url: info.url, mcpUrl: info.mcpUrl, stateFilePath: info.stateFilePath };
        if (args.detach === true || args.foreground === true) {
          process.stdout.write(JSON.stringify(result, null, jsonMode ? 0 : 2) + '\n');
          await new Promise(() => { /* 常驻等待 SIGINT/SIGTERM */ });
        } else {
          await daemonMod.stopZaowuDaemon();
          result.note = '已完成启动自检并立即退出；如需常驻请传 --foreground';
        }
      } else {
        fail('UNKNOWN_SUBCOMMAND', `daemon 仅支持 start|status|stop（收到：${sub}）`);
      }
    } else if (cmd === 'sop') {
      const sub = String(args._[0] || '').toLowerCase();
      const mcpMod = require(path.join(ROOT, 'bin', 'zaowu-mcp.cjs'));
      if (sub === 'validate') {
        result = { command: 'sop validate', ...(await mcpMod.callTool('zaowu_sop_validate', { sopId: args.sop || args._[1], filePath: args.file })) };
        exitCode = result.ok ? 0 : 2;
      } else if (sub === 'run') {
        const sopId = args.sop || args._[1];
        if (!sopId) fail('ARGS_REQUIRED', 'sop run 需要指定 --sop <id> 或位置参数');
        const inputs = args['inputs-json'] ? JSON.parse(String(args['inputs-json'])) : {};
        result = { command: 'sop run', ...(await mcpMod.callTool('zaowu_sop_run', { sopId, inputs, outDir: args.out || '', dataDir: args['user-data'] || '', concurrency: Number(args.concurrency || 2) })) };
        exitCode = result.ok ? 0 : 2;
      } else if (sub === 'resume') {
        const runId = args['run-id'] || args.runId || args._[1];
        if (!runId) fail('ARGS_REQUIRED', 'sop resume 需要指定 --run-id <id> 或位置参数');
        result = { command: 'sop resume', ...(await mcpMod.callTool('zaowu_sop_resume', { runId, outDir: args.out || '', dataDir: args['user-data'] || '' })) };
        exitCode = result.ok ? 0 : 2;
      } else {
        fail('UNKNOWN_SUBCOMMAND', `sop 仅支持 validate|run|resume（收到：${sub}）`);
      }
    } else if (cmd === 'design') {
      const sub = String(args._[0] || '').toLowerCase();
      const mcpMod = require(path.join(ROOT, 'bin', 'zaowu-mcp.cjs'));
      if (sub === 'create') {
        const title = args.title || args._[1];
        if (!title) fail('ARGS_REQUIRED', 'design create 需要 --title <标题>');
        result = { command: 'design create', ...(await mcpMod.callTool('zaowu_design_create_artifact', { title, kind: args.kind || 'landing', prompt: args.prompt || '', projectId: args.project || '', outDir: args.out || '', dataDir: args['user-data'] || '' })) };
        exitCode = result.ok ? 0 : 2;
      } else if (sub === 'tokens') {
        result = { command: 'design tokens', ...(await mcpMod.callTool('zaowu_design_extract_tokens', { source: args.source || args._[1] || '', designMdPath: args.file || '', brand: args.brand || '' })) };
        exitCode = result.ok ? 0 : 2;
      } else if (sub === 'handoff') {
        const artifactId = args['artifact-id'] || args.artifactId || args._[1];
        if (!artifactId) fail('ARGS_REQUIRED', 'design handoff 需要 --artifact-id <id>');
        result = { command: 'design handoff', ...(await mcpMod.callTool('zaowu_design_export_handoff', { artifactId, outDir: args.out || '', dataDir: args['user-data'] || '' })) };
        exitCode = result.ok ? 0 : 2;
      } else {
        fail('UNKNOWN_SUBCOMMAND', `design 仅支持 create|tokens|handoff（收到：${sub}）`);
      }
    } else if (cmd === 'mcp') {
      const sub = String(args._[0] || '').toLowerCase();
      if (sub === 'install') {
        const agent = args._[1] || args.agent || args.host || 'generic';
        const setupMod = require(path.join(ROOT, 'scripts', 'zaowu-setup.cjs'));
        result = {
          command: 'mcp install',
          ...setupMod.installMcpForAgent({
            agent,
            outDir: args['out-dir'] || args.out || process.cwd(),
            repo: ROOT,
            transport: args.transport || 'stdio',
            httpUrl: args.url || '',
            bearerToken: args.token || '',
            userDataDir: args['user-data'] || '',
            force: args.force === true,
          }),
        };
        exitCode = result.ok ? 0 : 2;
      } else {
        fail('UNKNOWN_SUBCOMMAND', `mcp 仅支持 install <agent>（收到：${sub}）`);
      }
    } else if (cmd === 'video') {
      const sub = String(args._[0] || '').toLowerCase();
      const mcpMod = require(path.join(ROOT, 'bin', 'zaowu-mcp.cjs'));
      if (sub === 'breakdown') {
        const url = args.url || args._[1];
        if (!url) fail('ARGS_REQUIRED', 'video breakdown 需要 <url> 或 --url <url>');
        result = { command: 'video breakdown', ...(await mcpMod.callTool('zaowu_breakdown_video_url', { url, outDir: args.out || '', maxShots: Number(args['max-shots'] || 12) })) };
        exitCode = result.ok ? 0 : 2;
      } else {
        fail('UNKNOWN_SUBCOMMAND', `video 仅支持 breakdown <url>（收到：${sub}）`);
      }
    }
    else if (cmd === 'scenes') result = await cmdScenes();
    else if (cmd === 'sops') result = await cmdSops();
    else if (cmd === 'compose') result = await cmdCompose(args);
    else if (cmd === 'batch') { result = await cmdBatch(args); exitCode = result.ok ? 0 : 2; }
    else if (cmd === 'status') result = await cmdStatus(args);
    else if (cmd === 'redo') result = await cmdRedo(args);
    else if (cmd === 'export') { result = await cmdExport(args); exitCode = result.ok ? 0 : 2; }
    else if (cmd === 'compliance-check') result = await cmdComplianceCheck(args);
    else if (cmd === 'review-playbooks') result = await cmdReviewPlaybooks(args);
    else if (cmd === 'review') result = await cmdReview(args);
    else if (cmd === 'batch-ledger') result = await cmdBatchLedger(args);
    else if (cmd === 'export-batch') { result = await cmdExportBatch(args); exitCode = result.ok ? 0 : 2; }
    else if (cmd === 'clips-analyze') result = cmdClipsAnalyze(args);
    else if (cmd === 'clips-compose') { result = await cmdClipsCompose(args); exitCode = result.ok ? 0 : 2; }
    else if (cmd === 'clips-redo') { result = await cmdClipsRedo(args); exitCode = result.ok ? 0 : 2; }
    else if (cmd === 'clips-export') { result = await cmdClipsExport(args); exitCode = result.ok ? 0 : 2; }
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
        const compliance = complianceOptsOf(args);
        precheckRowCompliance({ sceneId: row.sceneId, inputs: row.inputs || { lines: row.lines || [] }, compliance });
        const pre = comfy.resolveAbAsset({ outDir, shotNo, version });
        if (!pre.ok) fail(pre.code, pre.error, { shotNo, version });
        const sel = comfy.abSelect({ outDir, shotNo, version });
        if (!sel.ok) { result = { ...sel, command: 'ab-select' }; exitCode = 2; }
        else {
          const applied = applySelectedAsset({ outDir, rowId: String(args.row), shotNo, reason, lockSha: lock, ffmpegDir: ffmpegDirOf(args), action: 'ab-apply', version, compliance });
          result = { ...sel, ...applied, command: 'ab-select', selected: sel.selected, select: sel, applied };
        }
      } else {
        result = comfy.abSelect({ outDir, shotNo, version });
        result.command = 'ab-select'; exitCode = result.ok ? 0 : 2;
      }
    } else if (cmd === 'ab-apply') {
      const outDir = path.resolve(String(args.out || ''));
      if (!args.out || !args.row || !args.shot) fail('ARGS_REQUIRED', 'ab-apply 需要 --out <dir> --row <id> --shot <N> --reason <text> --if-sha <sha256>');
      const compliance = complianceOptsOf(args);
      const applied = applySelectedAsset({ outDir, rowId: String(args.row), shotNo: Number(args.shot), reason: args.reason, lockSha: args['if-sha'], ffmpegDir: ffmpegDirOf(args), action: 'ab-apply', version: args.version ? String(args.version) : '', compliance });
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
        const compliance = complianceOptsOf(args);
        precheckRowCompliance({ sceneId: row.sceneId, inputs: row.inputs || { lines: row.lines || [] }, compliance });
        const pre = comfy.resolveAbAsset({ outDir, shotNo, version: restoredVersion });
        if (!pre.ok) fail(pre.code, pre.error, { shotNo, version: restoredVersion });
        const undone = comfy.abUndo({ outDir, shotNo });
        if (!undone.ok) { result = { ...undone, command: 'ab-undo' }; exitCode = 2; }
        else {
          const applied = applySelectedAsset({ outDir, rowId: String(args.row), shotNo, reason, lockSha: lock, ffmpegDir: ffmpegDirOf(args), action: 'ab-undo', version: restoredVersion, compliance });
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
