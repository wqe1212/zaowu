'use strict';
/**
 * 本地用量账本（userData/usage-ledger.json）：
 * 按服务商与模型原子落盘记录今日/本月/累计的文本 Token、生图张数与视频生成秒数。
 */
const fs = require('fs');
const path = require('path');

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
  };
}

function readRawLedger(ledgerPath) {
  try {
    if (!ledgerPath || !fs.existsSync(ledgerPath)) {
      return { version: 1, byProvider: {}, updatedAt: '' };
    }
    const parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') {
      return { version: 1, byProvider: {}, updatedAt: '' };
    }
    return {
      version: 1,
      byProvider: parsed.byProvider && typeof parsed.byProvider === 'object' ? parsed.byProvider : {},
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    };
  } catch {
    return { version: 1, byProvider: {}, updatedAt: '' };
  }
}

function writeRawLedgerAtomic(ledgerPath, data) {
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  const tmpPath = `${ledgerPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(tmpPath, ledgerPath);
  } catch {
    fs.copyFileSync(tmpPath, ledgerPath);
    try { fs.unlinkSync(tmpPath); } catch {}
  }
}

function ensureBucketPeriods(bucket, dayKey, monthKey) {
  const out = bucket && typeof bucket === 'object' ? { ...bucket } : {};
  if (!out.today || out.today.period !== dayKey) {
    out.today = emptyCounter(dayKey);
  }
  if (!out.month || out.month.period !== monthKey) {
    out.month = emptyCounter(monthKey);
  }
  if (!out.total) {
    out.total = emptyCounter();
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
}

/**
 * 记录一次模型调用或媒体生成消耗。
 * @param {string} userDataDir
 * @param {object} entry { providerId, modelId, inputTokens, outputTokens, requests, imageCount, videoSeconds, videoCount }
 */
function recordUsage(userDataDir, entry = {}) {
  if (!userDataDir) return null;
  const providerId = String(entry.providerId || 'default').trim() || 'default';
  const modelId = String(entry.modelId || '').trim();
  const delta = {
    inputTokens: Number(entry.inputTokens) || 0,
    outputTokens: Number(entry.outputTokens) || 0,
    requests: entry.requests !== undefined ? Number(entry.requests) : 1,
    imageCount: Number(entry.imageCount) || 0,
    videoSeconds: Number(entry.videoSeconds) || 0,
    videoCount: Number(entry.videoCount) || 0,
  };
  const { dayKey, monthKey } = getDateKeys();
  const ledgerPath = getLedgerPath(userDataDir);
  const ledger = readRawLedger(ledgerPath);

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
  ledger.updatedAt = new Date().toISOString();
  writeRawLedgerAtomic(ledgerPath, ledger);
  return provBucket;
}

/**
 * 读取用量摘要；传入 providerId 时返回单个服务商，否则返回所有服务商及全局合计。
 */
function getUsageSummary(userDataDir, { providerId = '' } = {}) {
  const { dayKey, monthKey } = getDateKeys();
  if (!userDataDir) {
    const empty = ensureBucketPeriods(null, dayKey, monthKey);
    return providerId
      ? { providerId, ...empty, models: {} }
      : { dayKey, monthKey, total: empty, byProvider: {} };
  }
  const ledger = readRawLedger(getLedgerPath(userDataDir));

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
  return {
    dayKey,
    monthKey,
    total: grandTotal,
    byProvider,
    updatedAt: ledger.updatedAt || '',
  };
}

function resetUsageLedger(userDataDir, { providerId = '' } = {}) {
  if (!userDataDir) return { ok: false };
  const ledgerPath = getLedgerPath(userDataDir);
  if (!providerId) {
    writeRawLedgerAtomic(ledgerPath, { version: 1, byProvider: {}, updatedAt: new Date().toISOString() });
    return { ok: true };
  }
  const ledger = readRawLedger(ledgerPath);
  delete ledger.byProvider[providerId];
  ledger.updatedAt = new Date().toISOString();
  writeRawLedgerAtomic(ledgerPath, ledger);
  return { ok: true };
}

module.exports = {
  getDateKeys,
  getLedgerPath,
  recordUsage,
  getUsageSummary,
  resetUsageLedger,
};
