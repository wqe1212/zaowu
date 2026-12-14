'use strict';
/**
 * 审校驳回账本：append-only 的 review-log.json 数据结构与校验。
 * 记录“谁、什么角色、对哪一版、哪个节点、通过还是驳回、理由、重试次数、输出哈希”。
 */

const { hashOutput, sha256 } = require('./sop-version.cjs');

const DECISIONS = ['approve', 'reject'];

function nowIso() {
  return new Date().toISOString();
}

function makeReviewId(prefix = 'rev') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeArtifacts(artifacts) {
  if (!Array.isArray(artifacts)) return [];
  return artifacts
    .map((item) => {
      if (typeof item === 'string') return { path: item, name: '', kind: '' };
      if (item && typeof item === 'object' && item.path) {
        return {
          path: String(item.path),
          name: String(item.name || ''),
          kind: String(item.kind || ''),
        };
      }
      return null;
    })
    .filter(Boolean);
}

function createReviewRecord({
  sopId = '',
  sopVersion = 0,
  nodeId = '',
  nodeTitle = '',
  decision = 'approve',
  note = '',
  targetNodeId = '',
  targetNodeTitle = '',
  attempt = 0,
  maxRetries = 0,
  applied = true,
  output = null,
  outputHash = '',
  artifacts = [],
  reviewer = '本地审核人',
  reviewerRole = '审核',
  createdAt = nowIso(),
  runId = '',
  extra = {},
} = {}) {
  const cleanDecision = DECISIONS.includes(decision) ? decision : 'approve';
  return {
    schemaVersion: '1.0',
    reviewId: makeReviewId(cleanDecision === 'reject' ? 'rej' : 'apr'),
    sopId: String(sopId || ''),
    sopVersion: Number(sopVersion) || 0,
    runId: String(runId || ''),
    nodeId: String(nodeId || ''),
    nodeTitle: String(nodeTitle || ''),
    decision: cleanDecision,
    note: String(note || ''),
    targetNodeId: String(targetNodeId || ''),
    targetNodeTitle: String(targetNodeTitle || ''),
    attempt: Number(attempt) || 0,
    maxRetries: Number(maxRetries) || 0,
    applied: applied !== false,
    outputHash: String(outputHash || (output === null || output === undefined ? '' : hashOutput(output))),
    artifacts: normalizeArtifacts(artifacts),
    reviewer: String(reviewer || '本地审核人'),
    reviewerRole: String(reviewerRole || '审核'),
    createdAt: String(createdAt || nowIso()),
    ...extra,
  };
}

function validateReviewRecord(record) {
  const errors = [];
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return { ok: false, errors: ['审校记录必须是对象'] };
  }
  if (!DECISIONS.includes(record.decision)) errors.push('decision 必须是 approve 或 reject');
  if (!String(record.nodeId || '').trim()) errors.push('缺少 nodeId');
  if (!String(record.reviewer || '').trim()) errors.push('缺少 reviewer');
  if (record.decision === 'reject' && !String(record.note || '').trim()) errors.push('驳回必须填写理由 note');
  if (!String(record.outputHash || '').trim()) errors.push('缺少 outputHash');
  if (!String(record.createdAt || '').trim()) errors.push('缺少 createdAt');
  return { ok: errors.length === 0, errors };
}

function appendReviewRecord(records, record) {
  const list = Array.isArray(records) ? records.slice() : [];
  const check = validateReviewRecord(record);
  if (!check.ok) {
    return { ok: false, errors: check.errors, records: list };
  }
  list.push(record);
  return { ok: true, errors: [], records: list, record };
}

function summarizeReviewLog(records) {
  const list = Array.isArray(records) ? records : [];
  const rejects = list.filter((r) => r?.decision === 'reject');
  const approves = list.filter((r) => r?.decision === 'approve');
  const last = list.length ? list[list.length - 1] : null;
  return {
    total: list.length,
    rejects: rejects.length,
    approves: approves.length,
    appliedRejects: rejects.filter((r) => r.applied !== false).length,
    rejectedNodeIds: Array.from(new Set(rejects.map((r) => r.targetNodeId || r.nodeId).filter(Boolean))),
    lastDecision: last?.decision || '',
    lastAt: last?.createdAt || '',
  };
}

function escapeCsv(value) {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function reviewLogToCsv(records) {
  const list = Array.isArray(records) ? records : [];
  const headers = [
    'reviewId', 'sopId', 'sopVersion', 'nodeId', 'nodeTitle', 'decision',
    'reason', 'targetNodeId', 'attempt', 'maxRetries', 'applied',
    'outputHash', 'reviewer', 'reviewerRole', 'createdAt',
  ];
  const lines = [headers.join(',')];
  list.forEach((r) => {
    lines.push([
      r.reviewId, r.sopId, r.sopVersion, r.nodeId, r.nodeTitle, r.decision,
      r.note, r.targetNodeId, r.attempt, r.maxRetries, r.applied ? 'true' : 'false',
      r.outputHash, r.reviewer, r.reviewerRole, r.createdAt,
    ].map(escapeCsv).join(','));
  });
  return lines.join('\n') + '\n';
}

/**
 * 合并多份审校账本：按 reviewId 去重，按时间排序。
 * 用于导出交付包时把「版本快照账本」与「本次运行目录账本」合到一起。
 */
function mergeReviewLogs(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const rec of list) {
      if (!rec || typeof rec !== 'object') continue;
      const key = rec.reviewId || JSON.stringify(rec);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(rec);
    }
  }
  return out.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}

/**
 * 从产物路径向上最多 maxUp 层找本次运行写下的 review-log.json 并读出记录。
 * 找不到、坏文件一律忽略，不抛错。
 */
function readRunReviewLogs(artifactPaths, { maxUp = 4, fsImpl = require('fs'), pathImpl = require('path') } = {}) {
  const dirs = new Set();
  for (const p of Array.isArray(artifactPaths) ? artifactPaths : []) {
    const raw = typeof p === 'string' ? p : p?.path;
    if (!raw) continue;
    let dir = pathImpl.dirname(pathImpl.resolve(String(raw)));
    for (let i = 0; i <= maxUp; i += 1) {
      const candidate = pathImpl.join(dir, 'review-log.json');
      try {
        if (fsImpl.existsSync(candidate)) { dirs.add(candidate); break; }
      } catch { /* ignore */ }
      const parent = pathImpl.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  const lists = [];
  for (const file of dirs) {
    try {
      const parsed = JSON.parse(fsImpl.readFileSync(file, 'utf8'));
      if (Array.isArray(parsed)) lists.push(parsed);
    } catch { /* ignore bad file */ }
  }
  return mergeReviewLogs(...lists);
}

function checksumLine(text) {
  return `${sha256(text)}  review-log.json`;
}

module.exports = {
  DECISIONS,
  createReviewRecord,
  validateReviewRecord,
  appendReviewRecord,
  summarizeReviewLog,
  reviewLogToCsv,
  mergeReviewLogs,
  readRunReviewLogs,
  normalizeArtifacts,
  checksumLine,
};
