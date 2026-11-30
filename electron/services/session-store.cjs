const fs = require('fs');
const path = require('path');
const {
  finalizeStaleToolSteps,
  finalizeStaleTimeline,
  finalizeStalePlan,
} = require('../../shared/director-ui-helpers.cjs');

const SHARD_SIZE = 50;
const DEFAULT_RECENT_WINDOW = 24;

function sanitizeLoadedMessage(msg) {
  if (!msg || typeof msg !== 'object' || msg.role !== 'assistant') return msg;
  const reason = msg.isError ? 'error' : 'aborted';
  const next = { ...msg };
  if (Array.isArray(msg.toolSteps)) {
    next.toolSteps = finalizeStaleToolSteps(msg.toolSteps, reason);
  }
  if (Array.isArray(msg.timeline)) {
    next.timeline = finalizeStaleTimeline(msg.timeline, reason);
  }
  if (msg.planSteps && typeof msg.planSteps === 'object') {
    next.planSteps = finalizeStalePlan(msg.planSteps, reason);
  }
  return next;
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function safeSessionId(sessionId) {
  const cleaned = String(sessionId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleaned) {
    throw new Error('非法的会话 ID');
  }
  return cleaned;
}

function getIndexPath(sessionsDir) {
  return path.join(sessionsDir, 'index.json');
}

function getSessionFilePath(sessionsDir, sessionId) {
  return path.join(sessionsDir, `${safeSessionId(sessionId)}.json`);
}

function getShardsDir(sessionsDir, sessionId) {
  return path.join(sessionsDir, `${safeSessionId(sessionId)}.shards`);
}

function getShardFileName(shardIndexZeroBased) {
  const num = String(shardIndexZeroBased + 1).padStart(4, '0');
  return `shard-${num}.json`;
}

function writeJsonAtomic(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(tmpPath, filePath);
  } catch {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
    try { fs.unlinkSync(tmpPath); } catch {}
  }
}

function readIndex(sessionsDir) {
  ensureDir(sessionsDir);
  const idxPath = getIndexPath(sessionsDir);
  if (!fs.existsSync(idxPath)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function writeIndex(sessionsDir, items) {
  ensureDir(sessionsDir);
  writeJsonAtomic(getIndexPath(sessionsDir), items);
}

function deriveTitle(messages, fallback = '新建创作对话') {
  const firstUser = (messages || []).find((m) => m && m.role === 'user' && m.text && m.text.trim());
  if (!firstUser) return fallback;
  const clean = firstUser.text.replace(/\s+/g, ' ').trim();
  return clean.length > 26 ? `${clean.slice(0, 26)}…` : clean;
}

function readMetaRaw(sessionsDir, sessionId) {
  const f = getSessionFilePath(sessionsDir, sessionId);
  if (!fs.existsSync(f)) return null;
  const obj = JSON.parse(fs.readFileSync(f, 'utf8'));
  return obj && typeof obj === 'object' ? obj : null;
}

function listShardFiles(shardsDir) {
  if (!fs.existsSync(shardsDir)) return [];
  return fs
    .readdirSync(shardsDir)
    .filter((name) => /^shard-\d+\.json$/i.test(name))
    .sort();
}

function readAllMessagesFromDisk(sessionsDir, sessionId, metaObj) {
  const shardsDir = getShardsDir(sessionsDir, sessionId);
  const shardFiles = listShardFiles(shardsDir);
  if (shardFiles.length > 0) {
    const all = [];
    for (const fileName of shardFiles) {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(shardsDir, fileName), 'utf8'));
        if (Array.isArray(parsed)) {
          all.push(...parsed);
        } else if (parsed && Array.isArray(parsed.messages)) {
          all.push(...parsed.messages);
        }
      } catch {
        // 单个分片损坏时不阻断其余历史
      }
    }
    return all;
  }
  if (metaObj && Array.isArray(metaObj.messages)) {
    return metaObj.messages;
  }
  return [];
}

function writeShardsToDisk(sessionsDir, sessionId, messages, shardSize = SHARD_SIZE) {
  const shardsDir = getShardsDir(sessionsDir, sessionId);
  ensureDir(shardsDir);

  const count = messages.length === 0 ? 0 : Math.ceil(messages.length / shardSize);
  const expectedFiles = new Set();

  for (let i = 0; i < count; i++) {
    const slice = messages.slice(i * shardSize, (i + 1) * shardSize);
    const fileName = getShardFileName(i);
    expectedFiles.add(fileName);
    writeJsonAtomic(path.join(shardsDir, fileName), {
      shardIndex: i,
      startIndex: i * shardSize,
      endIndex: i * shardSize + slice.length,
      count: slice.length,
      messages: slice,
    });
  }

  for (const existing of listShardFiles(shardsDir)) {
    if (!expectedFiles.has(existing)) {
      try { fs.unlinkSync(path.join(shardsDir, existing)); } catch {}
    }
  }

  return count;
}

function buildCompressionFlags(totalMessages, summaryUpToCount = 0, recentLimit = DEFAULT_RECENT_WINDOW) {
  const safeUpTo = Math.max(0, Math.min(Number(summaryUpToCount) || 0, totalMessages));
  const targetCompressEnd = Math.max(0, totalMessages - recentLimit);
  const uncompressedOlderCount = Math.max(0, targetCompressEnd - safeUpTo);
  return {
    totalMessages,
    recentWindowLimit: recentLimit,
    summaryUpToCount: safeUpTo,
    uncompressedOlderCount,
    memoryCompressionRecommended: totalMessages > recentLimit && uncompressedOlderCount > 0,
  };
}

function listSessions(sessionsDir) {
  const idx = readIndex(sessionsDir);
  return idx.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

function normalizeSopInputs(val) {
  return (val && typeof val === 'object' && !Array.isArray(val)) ? val : {};
}

function normalizeSopSnapshot(val) {
  return (val && typeof val === 'object' && !Array.isArray(val)) ? val : null;
}

function normalizeDirectorSkillIds(val) {
  if (!Array.isArray(val)) return [];
  const seen = new Set();
  const out = [];
  for (const item of val) {
    const id = String(item || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function normalizeChatMode(val) {
  return ['agent', 'plan', 'ask'].includes(val) ? val : 'agent';
}

function loadSession(sessionsDir, sessionId) {
  try {
    const meta = readMetaRaw(sessionsDir, sessionId);
    if (!meta) return null;
    const rawMessages = readAllMessagesFromDisk(sessionsDir, sessionId, meta);
    const messages = rawMessages.map(sanitizeLoadedMessage);
    const flags = buildCompressionFlags(messages.length, meta.summaryUpToCount || 0);
    return {
      ...meta,
      id: meta.id || safeSessionId(sessionId),
      chatMode: normalizeChatMode(meta.chatMode),
      sopPath: String(meta.sopPath || ''),
      sopInputs: normalizeSopInputs(meta.sopInputs),
      sopSnapshot: normalizeSopSnapshot(meta.sopSnapshot),
      directorSkillIds: normalizeDirectorSkillIds(meta.directorSkillIds),
      sharded: Boolean(meta.sharded || listShardFiles(getShardsDir(sessionsDir, sessionId)).length > 0),
      shardSize: Number(meta.shardSize) || SHARD_SIZE,
      totalMessages: messages.length,
      summaryMemo: String(meta.summaryMemo || ''),
      summaryUpToCount: flags.summaryUpToCount,
      summaryUpdatedAt: meta.summaryUpdatedAt || '',
      memoryCompressionRecommended: flags.memoryCompressionRecommended,
      messages,
    };
  } catch {
    return null;
  }
}

/**
 * 分页上拉加载会话历史（P-06 / E-05 / A10）：
 * - 未传 beforeIndex 时返回最新一页；
 * - 传入 beforeIndex 时只读取 [max(0, beforeIndex - limit), beforeIndex) 跨越的分片。
 */
function loadSessionPage(sessionsDir, sessionId, options = {}) {
  const meta = readMetaRaw(sessionsDir, sessionId);
  if (!meta) return null;

  const limit = Math.max(1, Math.min(Number(options.limit) || SHARD_SIZE, 200));
  const shardSize = Number(meta.shardSize) || SHARD_SIZE;
  const shardsDir = getShardsDir(sessionsDir, sessionId);
  const shardFiles = listShardFiles(shardsDir);
  const sessionStateFields = {
    chatMode: normalizeChatMode(meta.chatMode),
    sopPath: String(meta.sopPath || ''),
    sopInputs: normalizeSopInputs(meta.sopInputs),
    sopSnapshot: normalizeSopSnapshot(meta.sopSnapshot),
    directorSkillIds: normalizeDirectorSkillIds(meta.directorSkillIds),
  };

  if (shardFiles.length === 0) {
    const all = Array.isArray(meta.messages) ? meta.messages : [];
    const total = all.length;
    const end = options.beforeIndex !== undefined && options.beforeIndex !== null
      ? Math.max(0, Math.min(Number(options.beforeIndex), total))
      : total;
    const start = Math.max(0, end - limit);
    const flags = buildCompressionFlags(total, meta.summaryUpToCount || 0);
    return {
      id: meta.id || safeSessionId(sessionId),
      title: meta.title || '新建创作对话',
      ...sessionStateFields,
      totalMessages: total,
      startIndex: start,
      endIndex: end,
      hasMoreOlder: start > 0,
      messages: all.slice(start, end).map(sanitizeLoadedMessage),
      summaryMemo: String(meta.summaryMemo || ''),
      summaryUpToCount: flags.summaryUpToCount,
      summaryUpdatedAt: meta.summaryUpdatedAt || '',
      memoryCompressionRecommended: flags.memoryCompressionRecommended,
    };
  }

  let total = Number(meta.totalMessages);
  if (!Number.isFinite(total) || total < 0) {
    total = readAllMessagesFromDisk(sessionsDir, sessionId, meta).length;
  }

  const end = options.beforeIndex !== undefined && options.beforeIndex !== null
    ? Math.max(0, Math.min(Number(options.beforeIndex), total))
    : total;
  const start = Math.max(0, end - limit);

  const pageMessages = [];
  if (end > start) {
    const firstShard = Math.floor(start / shardSize);
    const lastShard = Math.floor((end - 1) / shardSize);
    for (let sIdx = firstShard; sIdx <= lastShard; sIdx++) {
      const f = path.join(shardsDir, getShardFileName(sIdx));
      if (!fs.existsSync(f)) continue;
      let parsed = null;
      try {
        parsed = JSON.parse(fs.readFileSync(f, 'utf8'));
      } catch {
        continue;
      }
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.messages) ? parsed.messages : []);
      const shardStart = sIdx * shardSize;
      for (let i = 0; i < list.length; i++) {
        const globalIdx = shardStart + i;
        if (globalIdx >= start && globalIdx < end) {
          pageMessages.push(list[i]);
        }
      }
    }
  }

  const flags = buildCompressionFlags(total, meta.summaryUpToCount || 0);
  return {
    id: meta.id || safeSessionId(sessionId),
    title: meta.title || '新建创作对话',
    ...sessionStateFields,
    totalMessages: total,
    startIndex: start,
    endIndex: end,
    hasMoreOlder: start > 0,
    messages: pageMessages.map(sanitizeLoadedMessage),
    summaryMemo: String(meta.summaryMemo || ''),
    summaryUpToCount: flags.summaryUpToCount,
    summaryUpdatedAt: meta.summaryUpdatedAt || '',
    memoryCompressionRecommended: flags.memoryCompressionRecommended,
  };
}

function saveSession(sessionsDir, session) {
  if (!session || !session.id) throw new Error('会话对象缺少 id');
  ensureDir(sessionsDir);
  const id = safeSessionId(session.id);
  const existingMeta = (() => {
    try { return readMetaRaw(sessionsDir, id); } catch { return null; }
  })();

  const now = new Date().toISOString();
  const messages = Array.isArray(session.messages) ? session.messages : [];
  const title = session.title && session.title !== '新建创作对话'
    ? String(session.title).slice(0, 40)
    : deriveTitle(messages, session.title || existingMeta?.title || '新建创作对话');

  const shardCount = writeShardsToDisk(sessionsDir, id, messages, SHARD_SIZE);
  const summaryMemo = session.summaryMemo !== undefined
    ? String(session.summaryMemo || '')
    : String(existingMeta?.summaryMemo || '');
  const summaryUpToCountRaw = session.summaryUpToCount !== undefined
    ? Number(session.summaryUpToCount) || 0
    : Number(existingMeta?.summaryUpToCount) || 0;
  const summaryUpdatedAt = session.summaryUpdatedAt !== undefined
    ? String(session.summaryUpdatedAt || '')
    : String(existingMeta?.summaryUpdatedAt || '');

  const flags = buildCompressionFlags(messages.length, summaryUpToCountRaw);

  const meta = {
    id,
    title,
    projectId: String(session.projectId || existingMeta?.projectId || ''),
    chatMode: session.chatMode !== undefined
      ? normalizeChatMode(session.chatMode)
      : normalizeChatMode(existingMeta?.chatMode),
    sopId: session.sopId !== undefined ? String(session.sopId || '') : String(existingMeta?.sopId || ''),
    sopName: session.sopName !== undefined ? String(session.sopName || '') : String(existingMeta?.sopName || ''),
    sopPath: session.sopPath !== undefined ? String(session.sopPath || '') : String(existingMeta?.sopPath || ''),
    sopInputs: session.sopInputs !== undefined ? normalizeSopInputs(session.sopInputs) : normalizeSopInputs(existingMeta?.sopInputs),
    sopSnapshot: session.sopSnapshot !== undefined ? normalizeSopSnapshot(session.sopSnapshot) : normalizeSopSnapshot(existingMeta?.sopSnapshot),
    directorSkillIds: session.directorSkillIds !== undefined
      ? normalizeDirectorSkillIds(session.directorSkillIds)
      : normalizeDirectorSkillIds(existingMeta?.directorSkillIds),
    createdAt: session.createdAt || existingMeta?.createdAt || now,
    updatedAt: now,
    sharded: true,
    shardSize: SHARD_SIZE,
    shardCount,
    totalMessages: messages.length,
    summaryMemo,
    summaryUpToCount: flags.summaryUpToCount,
    summaryUpdatedAt,
    memoryCompressionRecommended: flags.memoryCompressionRecommended,
  };

  writeJsonAtomic(getSessionFilePath(sessionsDir, id), meta);

  const idx = readIndex(sessionsDir).filter((x) => x && x.id !== id);
  idx.unshift({
    id: meta.id,
    title: meta.title,
    projectId: meta.projectId,
    sopId: meta.sopId,
    sopName: meta.sopName,
    messageCount: meta.totalMessages,
    hasSummaryMemo: Boolean(meta.summaryMemo),
    memoryCompressionRecommended: meta.memoryCompressionRecommended,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  });
  writeIndex(sessionsDir, idx);

  return {
    ...meta,
    messages,
  };
}

function createNewSession(sessionsDir, initial = {}) {
  const id = `sess_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  return saveSession(sessionsDir, {
    id,
    title: initial.title || '新建创作对话',
    projectId: initial.projectId || '',
    chatMode: normalizeChatMode(initial.chatMode),
    sopId: initial.sopId || '',
    sopName: initial.sopName || '',
    sopPath: initial.sopPath !== undefined ? initial.sopPath : '',
    sopInputs: initial.sopInputs !== undefined ? initial.sopInputs : {},
    sopSnapshot: initial.sopSnapshot !== undefined ? initial.sopSnapshot : null,
    directorSkillIds: initial.directorSkillIds !== undefined ? initial.directorSkillIds : [],
    messages: initial.messages || [],
  });
}

function deleteSession(sessionsDir, sessionId) {
  try {
    const id = safeSessionId(sessionId);
    const f = getSessionFilePath(sessionsDir, id);
    if (fs.existsSync(f)) fs.unlinkSync(f);
    const shardsDir = getShardsDir(sessionsDir, id);
    if (fs.existsSync(shardsDir)) fs.rmSync(shardsDir, { recursive: true, force: true });
    const idx = readIndex(sessionsDir).filter((x) => x && x.id !== id);
    writeIndex(sessionsDir, idx);
    return true;
  } catch {
    return false;
  }
}

/**
 * 拼装传给 LLM 的上下文消息窗口（A10 / P-06）：
 * - 默认取最近 24 条有效对话；
 * - 若存在压缩旧记忆 summaryMemo，作为系统/上下文前置摘要注入；
 * - 磁盘分片全量保留，永不删除。
 */
function buildModelHistoryContext({
  messages = [],
  summaryMemo = '',
  summaryUpToCount = 0,
  recentLimit = DEFAULT_RECENT_WINDOW,
} = {}) {
  const valid = (Array.isArray(messages) ? messages : []).filter((m) => m && m.role && m.text);
  const recent = valid.slice(-Math.max(1, Number(recentLimit) || DEFAULT_RECENT_WINDOW));
  const flags = buildCompressionFlags(valid.length, summaryUpToCount, recentLimit);
  const trimmedSummary = String(summaryMemo || '').trim();

  return {
    recentMessages: recent,
    summaryMemo: trimmedSummary,
    summaryContextPrompt: trimmedSummary
      ? `【已压缩的历史对话记忆（涵盖早期第 1～${flags.summaryUpToCount || (valid.length - recent.length)} 条对话精华，完整记录仍保留在本地分片）】\n${trimmedSummary}`
      : '',
    ...flags,
  };
}

function buildFallbackDigest(previousSummary, olderMessages) {
  const lines = [];
  if (previousSummary) {
    lines.push(previousSummary.trim());
  }
  const highlights = [];
  for (const m of olderMessages) {
    if (!m || !m.text) continue;
    const prefix = m.role === 'user' ? '用户需求' : '助手结论';
    const compact = String(m.text).replace(/\s+/g, ' ').trim();
    if (!compact) continue;
    highlights.push(`- ${prefix}：${compact.slice(0, 120)}${compact.length > 120 ? '…' : ''}`);
  }
  const sampled = highlights.length > 12
    ? [...highlights.slice(0, 5), '……（中间若干轮次）……', ...highlights.slice(-7)]
    : highlights;
  if (sampled.length > 0) {
    lines.push(sampled.join('\n'));
  }
  return lines.join('\n\n').slice(0, 3600);
}

/**
 * 执行一轮或滚动记忆压缩（P-06 / A10）：
 * 将早于最近 keepRecent 条的消息归纳为 summaryMemo 并写回 session 元数据，
 * 磁盘上的 50 条/片历史分片保持原样、永不删除。
 */
async function compressSessionMemory(sessionsDir, sessionId, options = {}) {
  const keepRecent = Math.max(4, Number(options.keepRecent) || DEFAULT_RECENT_WINDOW);
  const session = loadSession(sessionsDir, sessionId);
  if (!session) {
    throw new Error(`会话不存在: ${sessionId}`);
  }

  const allMessages = Array.isArray(session.messages) ? session.messages : [];
  const total = allMessages.length;
  const compressEnd = Math.max(0, total - keepRecent);

  if (compressEnd <= 0) {
    return {
      ok: true,
      skipped: true,
      reason: `当前仅 ${total} 条消息，未超过最近 ${keepRecent} 条窗口，无需压缩。`,
      session,
    };
  }

  const prevUpTo = Math.max(0, Math.min(Number(session.summaryUpToCount) || 0, compressEnd));
  const deltaOlder = allMessages.slice(prevUpTo, compressEnd);
  if (deltaOlder.length === 0 && session.summaryMemo) {
    return {
      ok: true,
      skipped: true,
      reason: '早期消息均已压缩到历史记忆中，无需重复压缩。',
      session,
    };
  }

  let nextSummary = '';
  let usedModelSummarizer = false;
  if (typeof options.summarizer === 'function') {
    try {
      const res = await options.summarizer({
        previousSummary: session.summaryMemo || '',
        olderMessages: deltaOlder,
        totalMessages: total,
        compressedRange: [prevUpTo, compressEnd],
      });
      if (typeof res === 'string' && res.trim()) {
        nextSummary = res.trim().slice(0, 4000);
        usedModelSummarizer = true;
      }
    } catch {
      // 外部摘要失败时降级使用本地结构化摘要，保证功能始终可用
    }
  }

  if (!nextSummary) {
    nextSummary = buildFallbackDigest(session.summaryMemo || '', deltaOlder);
  }

  const updated = saveSession(sessionsDir, {
    ...session,
    messages: allMessages,
    summaryMemo: nextSummary,
    summaryUpToCount: compressEnd,
    summaryUpdatedAt: new Date().toISOString(),
  });

  return {
    ok: true,
    skipped: false,
    usedModelSummarizer,
    compressedCount: deltaOlder.length,
    totalMessages: total,
    summaryUpToCount: compressEnd,
    summaryMemo: nextSummary,
    session: updated,
  };
}

module.exports = {
  SHARD_SIZE,
  DEFAULT_RECENT_WINDOW,
  listSessions,
  loadSession,
  loadSessionPage,
  saveSession,
  createNewSession,
  deleteSession,
  buildModelHistoryContext,
  compressSessionMemory,
};
