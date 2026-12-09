'use strict';
/**
 * 明文 .sop.json 的本地版本历史（Git 兼容的文件快照，不依赖 Git）。
 *
 * 目录结构（与 .sop.json 同目录，便于随项目一起拷走）：
 *   .sop-history/<sopId>-<pathHash>/
 *     v1/sop.json
 *     v1/manifest.json
 *     v1/review-log.json
 *     v2/...
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { parseSopJson, validateSop } = require('../../shared/sop-schema.cjs');
const { createManifest, diffSop, formatDiffSummary, hashSop } = require('../../shared/sop-version.cjs');
const { appendReviewRecord, summarizeReviewLog } = require('../../shared/review-log.cjs');

function safeSegment(value, fallback = 'sop') {
  const text = String(value || '').trim()
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return text || fallback;
}

function pathHash(filePath) {
  return crypto.createHash('sha1').update(path.resolve(String(filePath || ''))).digest('hex').slice(0, 10);
}

function getHistoryRoot(filePath, sop = null) {
  const resolved = path.resolve(String(filePath || ''));
  if (!resolved) throw new Error('缺少 .sop.json 文件路径');
  // 只用文件路径哈希做稳定目录名：读版本时不需要先知道 sop.meta.id，避免同一文件出现两套历史。
  return path.join(path.dirname(resolved), '.sop-history', `sop-${pathHash(resolved)}`);
}

function getVersionDir(filePath, version, sop = null) {
  return path.join(getHistoryRoot(filePath, sop), `v${Number(version) || 1}`);
}

function getReviewLogPath(filePath, version, sop = null) {
  return path.join(getVersionDir(filePath, version, sop), 'review-log.json');
}

function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now().toString(36)}.part`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function writeTextAtomic(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now().toString(36)}.part`;
  fs.writeFileSync(tmp, String(text), 'utf8');
  fs.renameSync(tmp, filePath);
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const text = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function readVersionManifest(filePath, version, sop = null) {
  return readJsonSafe(path.join(getVersionDir(filePath, version, sop), 'manifest.json'), null);
}

function listVersionNumbers(filePath, sop = null) {
  const root = getHistoryRoot(filePath, sop);
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^v\d+$/.test(entry.name))
    .map((entry) => Number(entry.name.slice(1)))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);
}

function readVersion(filePath, version, sop = null) {
  const n = Number(version);
  if (!Number.isFinite(n) || n <= 0) return { ok: false, error: '版本号必须是正整数' };
  const dir = getVersionDir(filePath, n, sop);
  const sopPath = path.join(dir, 'sop.json');
  const manifestPath = path.join(dir, 'manifest.json');
  if (!fs.existsSync(sopPath) || !fs.existsSync(manifestPath)) {
    return { ok: false, error: `未找到版本 v${n}` };
  }
  try {
    const sopObj = JSON.parse(fs.readFileSync(sopPath, 'utf8'));
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return { ok: true, version: n, sop: sopObj, manifest, dir };
  } catch (err) {
    return { ok: false, error: `版本 v${n} 读取失败：${err.message}` };
  }
}

function snapshotFile(filePath, {
  note = '',
  createdBy = '本地用户',
  estimatedCost = null,
  force = false,
} = {}) {
  const resolved = path.resolve(String(filePath || ''));
  if (!/\.sop\.json$/i.test(resolved)) return { ok: false, error: '只能对 .sop.json 文件做快照' };
  if (!fs.existsSync(resolved)) return { ok: false, error: '工作流文件不存在' };
  const parsed = parseSopJson(fs.readFileSync(resolved, 'utf8'));
  if (!parsed.ok) return { ok: false, error: '工作流校验失败', errors: parsed.errors };
  const check = validateSop(parsed.sop);
  if (!check.ok) return { ok: false, error: '工作流校验失败', errors: check.errors };

  const sop = parsed.sop;
  const hash = hashSop(sop);
  const numbers = listVersionNumbers(resolved, sop);
  const latestNo = numbers.length ? numbers[numbers.length - 1] : 0;
  const latest = latestNo ? readVersion(resolved, latestNo, sop) : null;
  if (!force && latest?.ok && latest.manifest?.sha256 === hash) {
    return {
      ok: true,
      created: false,
      version: latestNo,
      manifest: latest.manifest,
      historyDir: getHistoryRoot(resolved, sop),
      message: '内容与最新版本一致，未创建重复快照',
    };
  }

  const version = latestNo + 1;
  const manifest = createManifest({
    sop,
    version,
    parentVersion: latestNo,
    createdBy,
    note: note || (latestNo ? `保存新版本 v${version}` : '创建首个版本 v1'),
    estimatedCost,
    sourceFile: path.basename(resolved),
  });
  const dir = getVersionDir(resolved, version, sop);
  fs.mkdirSync(dir, { recursive: true });
  writeJsonAtomic(path.join(dir, 'sop.json'), sop);
  writeJsonAtomic(path.join(dir, 'manifest.json'), manifest);
  const reviewLogPath = path.join(dir, 'review-log.json');
  if (!fs.existsSync(reviewLogPath)) writeJsonAtomic(reviewLogPath, []);
  return {
    ok: true,
    created: true,
    version,
    manifest,
    historyDir: getHistoryRoot(resolved, sop),
  };
}

function listVersions(filePath, sop = null) {
  const resolved = path.resolve(String(filePath || ''));
  const numbers = listVersionNumbers(resolved, sop);
  const versions = numbers.map((n) => {
    const result = readVersion(resolved, n, sop);
    if (!result.ok) return { version: n, ok: false, error: result.error };
    const reviewLog = readReviewLog(resolved, n, sop);
    return {
      ok: true,
      version: n,
      createdAt: result.manifest.createdAt || '',
      createdBy: result.manifest.createdBy || '',
      note: result.manifest.note || '',
      sha256: result.manifest.sha256 || '',
      parentVersion: result.manifest.parentVersion || 0,
      nodeCount: result.manifest.nodeCount || 0,
      edgeCount: result.manifest.edgeCount || 0,
      modelSlots: result.manifest.modelSlots || [],
      estimatedCost: result.manifest.estimatedCost ?? null,
      reviewCount: reviewLog.length,
      reviewSummary: summarizeReviewLog(reviewLog),
    };
  });
  return {
    ok: true,
    filePath: resolved,
    historyDir: getHistoryRoot(resolved, sop),
    versions: versions.sort((a, b) => b.version - a.version),
  };
}

function diffVersions(filePath, fromVersion, toVersion, sop = null) {
  const from = readVersion(filePath, fromVersion, sop);
  if (!from.ok) return from;
  const to = readVersion(filePath, toVersion, sop);
  if (!to.ok) return to;
  const diff = diffSop(from.sop, to.sop);
  return {
    ok: true,
    from: from.version,
    to: to.version,
    fromManifest: from.manifest,
    toManifest: to.manifest,
    diff,
    summaryText: formatDiffSummary(diff),
  };
}

function restoreVersion(filePath, version, sop = null) {
  const versionResult = readVersion(filePath, version, sop);
  if (!versionResult.ok) return versionResult;
  const check = validateSop(versionResult.sop);
  if (!check.ok) return { ok: false, error: '目标版本校验失败', errors: check.errors };
  return {
    ok: true,
    version: versionResult.version,
    sop: versionResult.sop,
    manifest: versionResult.manifest,
  };
}

function readReviewLog(filePath, version, sop = null) {
  const logPath = getReviewLogPath(filePath, version, sop);
  const parsed = readJsonSafe(logPath, []);
  return Array.isArray(parsed) ? parsed : [];
}

function appendReview(filePath, version, record, sop = null) {
  const logPath = getReviewLogPath(filePath, version, sop);
  const existing = readReviewLog(filePath, version, sop);
  const result = appendReviewRecord(existing, record);
  if (!result.ok) return result;
  writeJsonAtomic(logPath, result.records);
  return { ...result, logPath };
}

function getLatestVersion(filePath, sop = null) {
  const numbers = listVersionNumbers(filePath, sop);
  return numbers.length ? numbers[numbers.length - 1] : 0;
}

/** 记录版本级预估成本：只写 manifest 的 estimatedCost，不改 SOP 内容与内容哈希。 */
function setVersionEstimatedCost(filePath, version, estimatedCost, sop = null) {
  const resolved = path.resolve(String(filePath || ''));
  if (!/\.sop\.json$/i.test(resolved)) return { ok: false, error: '只能为 .sop.json 记录预估成本' };
  const n = Number(version) || getLatestVersion(resolved, sop);
  if (!n) return { ok: false, error: '还没有版本快照，请先保存一次 SOP' };
  const result = readVersion(resolved, n, sop);
  if (!result.ok) return result;
  let clean = null;
  if (estimatedCost !== '' && estimatedCost !== null && estimatedCost !== undefined) {
    const num = Number(estimatedCost);
    if (!Number.isFinite(num) || num < 0) return { ok: false, error: '预估成本必须是非负数字，或留空' };
    clean = Math.round(num * 100) / 100;
  }
  const manifestPath = path.join(getVersionDir(resolved, n, sop), 'manifest.json');
  const manifest = {
    ...result.manifest,
    estimatedCost: clean,
    estimatedCostUpdatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(manifestPath, manifest);
  return { ok: true, version: n, estimatedCost: clean, updatedAt: manifest.estimatedCostUpdatedAt };
}

module.exports = {
  safeSegment,
  getHistoryRoot,
  getVersionDir,
  getReviewLogPath,
  snapshotFile,
  listVersions,
  readVersion,
  diffVersions,
  restoreVersion,
  readReviewLog,
  appendReview,
  getLatestVersion,
  setVersionEstimatedCost,
  writeJsonAtomic,
  writeTextAtomic,
};
