'use strict';
/**
 * 本地用量账本（userData/usage-ledger.json）：
 * 按服务商、模型、项目与部门成本中心原子落盘记录今日/本月/累计的文本 Token、生图张数、视频生成秒数/条数与音频生成次数/秒数。
 * 并发安全：临时文件包含 pid、时间戳与随机数，彻底防止并发写踩踏；
 * 损坏保护：JSON 解析失败先备份 .corrupt 副本并上报恢复告警，绝不静默清零。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const recoveryWarnings = [];

function getDateKeys(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return {
    dayKey: `${y}-${m}-${d}`,
    monthKey: `${y}-${m}`,
  };
}

function getLedgerPath(userDataDir) {
  return path.join(String(userDataDir || ''), 'usage-ledger.json');
}

function emptyCounter(dateOrMonth = '') {
  return {
    ...(dateOrMonth ? { period: dateOrMonth } : {}),
    inputTokens: 0,
    outputTokens: 0,
    requests: 0,
    imageCount: 0,
    videoSeconds: 0,
    videoCount: 0,
    audioCount: 0,
    audioSeconds: 0,
    estimatedCost: 0,
  };
}

function backupCorruptLedger(ledgerPath, err) {
  const stamp = `${Date.now()}.${crypto.randomBytes(3).toString('hex')}`;
  const backupPath = `${ledgerPath}.corrupt.${stamp}.bak`;
  try {
    if (fs.existsSync(ledgerPath)) {
      fs.copyFileSync(ledgerPath, backupPath);
    }
  } catch {}
  const warning = {
    code: 'LEDGER_CORRUPT_RECOVERED',
    ledgerPath,
    backupPath,
    message: `用量账本解析失败，已备份损坏副本至 ${path.basename(backupPath)} 并初始化空账本：${err?.message || 'JSON 格式损坏'}`,
    at: new Date().toISOString(),
  };
  recoveryWarnings.push(warning);
  if (recoveryWarnings.length > 20) recoveryWarnings.shift();
  return warning;
}

function getRecoveryWarnings() {
  return recoveryWarnings.slice();
}

function readRawLedger(ledgerPath, { onWarning = null } = {}) {
  const empty = {
    version: 2,
    byProvider: {},
    byProject: {},
    byDepartment: {},
    updatedAt: '',
  };
  try {
    if (!ledgerPath || !fs.existsSync(ledgerPath)) {
      return empty;
    }
    const parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const warn = backupCorruptLedger(ledgerPath, new Error('根节点不是对象'));
      if (typeof onWarning === 'function') onWarning(warn);
      return { ...empty, _recoveryWarning: warn };
    }
    return {
      version: 2,
      byProvider: parsed.byProvider && typeof parsed.byProvider === 'object' ? parsed.byProvider : {},
      byProject: parsed.byProject && typeof parsed.byProject === 'object' ? parsed.byProject : {},
      byDepartment: parsed.byDepartment && typeof parsed.byDepartment === 'object' ? parsed.byDepartment : {},
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    };
  } catch (err) {
    const warn = backupCorruptLedger(ledgerPath, err);
    if (typeof onWarning === 'function') onWarning(warn);
    return { ...empty, _recoveryWarning: warn };
  }
}

function writeRawLedgerAtomic(ledgerPath, data) {
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  const rand = crypto.randomBytes(6).toString('hex');
  const tmpPath = `${ledgerPath}.${process.pid}.${Date.now()}.${rand}.tmp`;
  const { _recoveryWarning: _ignored, ...cleanData } = data || {};
  fs.writeFileSync(tmpPath, JSON.stringify(cleanData, null, 2), 'utf8');
  try {
    fs.renameSync(tmpPath, ledgerPath);
  } catch {
    try {
      fs.copyFileSync(tmpPath, ledgerPath);
    } finally {
      try { fs.unlinkSync(tmpPath); } catch {}
    }
  }
}

function ensureBucketPeriods(bucket, dayKey, monthKey) {
  const out = bucket && typeof bucket === 'object' ? { ...bucket } : {};
  if (!out.today || out.today.period !== dayKey) {
    out.today = emptyCounter(dayKey);
  } else {
    out.today = { ...emptyCounter(dayKey), ...out.today };
  }
  if (!out.month || out.month.period !== monthKey) {
    out.month = emptyCounter(monthKey);
  } else {
    out.month = { ...emptyCounter(monthKey), ...out.month };
  }
  if (!out.total) {
    out.total = emptyCounter();
  } else {
    out.total = { ...emptyCounter(), ...out.total };
  }
  return out;
}

function addMetrics(counter, delta) {
  counter.inputTokens = (Number(counter.inputTokens) || 0) + Math.max(0, Math.round(Number(delta.inputTokens) || 0));
  counter.outputTokens = (Number(counter.outputTokens) || 0) + Math.max(0, Math.round(Number(delta.outputTokens) || 0));
  counter.requests = (Number(counter.requests) || 0) + Math.max(0, Math.round(Number(delta.requests) || 0));
  counter.imageCount = (Number(counter.imageCount) || 0) + Math.max(0, Math.round(Number(delta.imageCount) || 0));
  counter.videoSeconds = Number(((Number(counter.videoSeconds) || 0) + Math.max(0, Number(delta.videoSeconds) || 0)).toFixed(2));
  counter.videoCount = (Number(counter.videoCount) || 0) + Math.max(0, Math.round(Number(delta.videoCount) || 0));
  counter.audioCount = (Number(counter.audioCount) || 0) + Math.max(0, Math.round(Number(delta.audioCount) || 0));
  counter.audioSeconds = Number(((Number(counter.audioSeconds) || 0) + Math.max(0, Number(delta.audioSeconds) || 0)).toFixed(2));
  counter.estimatedCost = Number(((Number(counter.estimatedCost) || 0) + Math.max(0, Number(delta.estimatedCost) || 0)).toFixed(6));
}

/**
 * 记录一次模型调用或媒体生成消耗。
 * @param {string} userDataDir
 * @param {object} entry { providerId, modelId, model, projectId, departmentId, costCenter, inputTokens, outputTokens, requests, imageCount, videoSeconds, videoCount, audioCount, audioSeconds, estimatedCost, onWarning }
 */
function recordUsage(userDataDir, entry = {}) {
  if (!userDataDir) return null;
  const providerId = String(entry.providerId || 'default').trim() || 'default';
  // B12：兼容 modelId || model
  const modelId = String(entry.modelId || entry.model || '').trim();
  const projectId = String(entry.projectId || '').trim();
  const departmentId = String(entry.departmentId || entry.costCenter || '').trim();
  const delta = {
    inputTokens: Number(entry.inputTokens) || 0,
    outputTokens: Number(entry.outputTokens) || 0,
    requests: entry.requests !== undefined ? Number(entry.requests) : 1,
    imageCount: Number(entry.imageCount) || 0,
    videoSeconds: Number(entry.videoSeconds) || 0,
    videoCount: Number(entry.videoCount) || 0,
    audioCount: Number(entry.audioCount) || 0,
    audioSeconds: Number(entry.audioSeconds) || 0,
    estimatedCost: Number(entry.estimatedCost) || 0,
  };
  const { dayKey, monthKey } = getDateKeys();
  const ledgerPath = getLedgerPath(userDataDir);
  const ledger = readRawLedger(ledgerPath, { onWarning: entry.onWarning });

  const provBucket = ensureBucketPeriods(ledger.byProvider[providerId], dayKey, monthKey);
  provBucket.models = provBucket.models && typeof provBucket.models === 'object' ? { ...provBucket.models } : {};

  addMetrics(provBucket.today, delta);
  addMetrics(provBucket.month, delta);
  addMetrics(provBucket.total, delta);

  if (modelId) {
    const modelBucket = ensureBucketPeriods(provBucket.models[modelId], dayKey, monthKey);
    addMetrics(modelBucket.today, delta);
    addMetrics(modelBucket.month, delta);
    addMetrics(modelBucket.total, delta);
    provBucket.models[modelId] = modelBucket;
  }

  ledger.byProvider[providerId] = provBucket;

  // 分项目成本中心
  if (projectId) {
    const projBucket = ensureBucketPeriods(ledger.byProject[projectId], dayKey, monthKey);
    addMetrics(projBucket.today, delta);
    addMetrics(projBucket.month, delta);
    addMetrics(projBucket.total, delta);
    ledger.byProject[projectId] = projBucket;
  }

  // 分部门成本中心
  if (departmentId) {
    const deptBucket = ensureBucketPeriods(ledger.byDepartment[departmentId], dayKey, monthKey);
    addMetrics(deptBucket.today, delta);
    addMetrics(deptBucket.month, delta);
    addMetrics(deptBucket.total, delta);
    ledger.byDepartment[departmentId] = deptBucket;
  }

  ledger.updatedAt = new Date().toISOString();
  writeRawLedgerAtomic(ledgerPath, ledger);
  return provBucket;
}

/**
 * 读取用量摘要；支持按 providerId、projectId、departmentId 筛选。
 */
function getUsageSummary(userDataDir, { providerId = '', projectId = '', departmentId = '', onWarning = null } = {}) {
  const { dayKey, monthKey } = getDateKeys();
  if (!userDataDir) {
    const empty = ensureBucketPeriods(null, dayKey, monthKey);
    return providerId
      ? { providerId, ...empty, models: {} }
      : { dayKey, monthKey, total: empty, byProvider: {}, byProject: {}, byDepartment: {}, warnings: [] };
  }
  const ledger = readRawLedger(getLedgerPath(userDataDir), { onWarning });

  const normalizeBucket = (rawBucket) => {
    const normalized = ensureBucketPeriods(rawBucket, dayKey, monthKey);
    const models = {};
    if (rawBucket?.models && typeof rawBucket.models === 'object') {
      for (const [mId, mRaw] of Object.entries(rawBucket.models)) {
        models[mId] = ensureBucketPeriods(mRaw, dayKey, monthKey);
      }
    }
    return {
      today: normalized.today,
      month: normalized.month,
      total: normalized.total,
      models,
    };
  };

  if (providerId) {
    return {
      providerId,
      dayKey,
      monthKey,
      ...normalizeBucket(ledger.byProvider[providerId]),
      ...(ledger._recoveryWarning ? { warning: ledger._recoveryWarning } : {}),
    };
  }
  if (projectId) {
    return {
      projectId,
      dayKey,
      monthKey,
      ...ensureBucketPeriods(ledger.byProject[projectId], dayKey, monthKey),
      ...(ledger._recoveryWarning ? { warning: ledger._recoveryWarning } : {}),
    };
  }
  if (departmentId) {
    return {
      departmentId,
      dayKey,
      monthKey,
      ...ensureBucketPeriods(ledger.byDepartment[departmentId], dayKey, monthKey),
      ...(ledger._recoveryWarning ? { warning: ledger._recoveryWarning } : {}),
    };
  }

  const byProvider = {};
  const grandTotal = ensureBucketPeriods(null, dayKey, monthKey);
  for (const [pid, rawBucket] of Object.entries(ledger.byProvider)) {
    const b = normalizeBucket(rawBucket);
    byProvider[pid] = b;
    addMetrics(grandTotal.today, b.today);
    addMetrics(grandTotal.month, b.month);
    addMetrics(grandTotal.total, b.total);
  }
  const byProject = {};
  for (const [projId, rawProj] of Object.entries(ledger.byProject || {})) {
    byProject[projId] = ensureBucketPeriods(rawProj, dayKey, monthKey);
  }
  const byDepartment = {};
  for (const [deptId, rawDept] of Object.entries(ledger.byDepartment || {})) {
    byDepartment[deptId] = ensureBucketPeriods(rawDept, dayKey, monthKey);
  }
  return {
    dayKey,
    monthKey,
    total: grandTotal,
    byProvider,
    byProject,
    byDepartment,
    updatedAt: ledger.updatedAt || '',
    warnings: ledger._recoveryWarning ? [ledger._recoveryWarning] : [],
  };
}

function resetUsageLedger(userDataDir, { providerId = '', projectId = '', departmentId = '' } = {}) {
  if (!userDataDir) return { ok: false };
  const ledgerPath = getLedgerPath(userDataDir);
  if (!providerId && !projectId && !departmentId) {
    writeRawLedgerAtomic(ledgerPath, {
      version: 2,
      byProvider: {},
      byProject: {},
      byDepartment: {},
      updatedAt: new Date().toISOString(),
    });
    return { ok: true };
  }
  const ledger = readRawLedger(ledgerPath);
  if (providerId) delete ledger.byProvider[providerId];
  if (projectId) delete ledger.byProject[projectId];
  if (departmentId) delete ledger.byDepartment[departmentId];
  ledger.updatedAt = new Date().toISOString();
  writeRawLedgerAtomic(ledgerPath, ledger);
  return { ok: true };
}

module.exports = {
  getDateKeys,
  getLedgerPath,
  getRecoveryWarnings,
  recordUsage,
  getUsageSummary,
  resetUsageLedger,
};
