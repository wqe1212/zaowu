const fs = require('fs');
const path = require('path');
const {
  finalizeStaleToolSteps,
  finalizeStaleTimeline,
  finalizeStalePlan,
} = require('../../shared/director-ui-helpers.cjs');
const {
  normalizeExecutionStateSnapshot,
} = require('./project-execution-state.cjs');

const SHARD_SIZE = 50;
const DEFAULT_RECENT_WINDOW = 24;

// 单条消息落盘硬上限（规范：≤15KB / 条；超长思考独立受保护不在此限）
const MESSAGE_TARGET_BYTES = 15 * 1024;
// 文本与思考预算（按 UTF-8 字节计算，中文约 3 字节/字）
const TEXT_BUDGET_BYTES = 6000;
const THINKING_BUDGET_BYTES = 32000;
const REASONING_BUDGET_BYTES = 32000;
const COMPACT_TEXT_BUDGET_BYTES = 1200;
const COMPACT_THINKING_BUDGET_BYTES = 12000;
const COMPACT_REASONING_BUDGET_BYTES = 12000;
const TOOL_SUMMARY_CHARS = 300;
const COMPACT_TOOL_SUMMARY_CHARS = 160;
const TOOL_STEPS_TOTAL_BYTES = 6000;
const TIMELINE_TOTAL_BYTES = 36000;
// 防抖写盘窗口（规范：300ms~500ms 合并）
const DEFAULT_WRITE_DEBOUNCE_MS = 350;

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
  fs.mkdirSync(dir, { recursive: true }); // [legacy-sync] 初始化目录，非热路径
}

function jsonBytes(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8');
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

function truncateChars(value, maxChars, label = '内容') {
  const text = String(value === undefined || value === null ? '' : value);
  if (!maxChars || text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}…（${label}已截断，原 ${text.length} 字）`;
}

function truncateTextToBytes(value, maxBytes, label = '内容') {
  const text = typeof value === 'string' ? value : String(value === undefined || value === null ? '' : value);
  const budget = Math.max(0, Number(maxBytes) || 0);
  if (Buffer.byteLength(text, 'utf8') <= budget) return text;
  const marker = `\n…（${label}已截断，原 ${text.length} 字）`;
  const markerBytes = Buffer.byteLength(marker, 'utf8');
  if (markerBytes >= budget) return marker.slice(0, Math.max(0, budget));
  const contentBudget = budget - markerBytes;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (Buffer.byteLength(text.slice(0, mid), 'utf8') <= contentBudget) lo = mid;
    else hi = mid - 1;
  }
  let end = lo;
  // 避免把 emoji 的 UTF-16 代理对切成半个字符
  if (end > 0 && end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xD800 && code <= 0xDBFF) end -= 1;
  }
  return `${text.slice(0, end)}${marker}`;
}

function pickToolStepSummary(step) {
  if (!step || typeof step !== 'object') return '';
  const tail = Array.isArray(step.outputTail) ? step.outputTail[step.outputTail.length - 1] : step.outputTail;
  const candidates = [step.summary, tail, step.progressText, step.thoughtSummary, step.argsPreview, step.command];
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null) continue;
    let text = '';
    if (typeof candidate === 'string') {
      text = candidate.trim();
    } else {
      try { text = JSON.stringify(candidate); } catch { text = String(candidate); }
    }
    if (text) return text;
  }
  return '';
}

function resolveStepDurationMs(step) {
  const explicit = Number(step && step.durationMs);
  if (Number.isFinite(explicit) && explicit >= 0) return Math.round(explicit);
  const started = Number(step && step.startedAt) || 0;
  const ended = Number(step && step.endedAt) || 0;
  if (started > 0 && ended > 0) return Math.max(0, Math.round(ended - started));
  return 0;
}

function copyCompactStepMeta(step, target) {
  if (!step || typeof step !== 'object' || !target) return target;
  if (step.displayAction) target.displayAction = String(step.displayAction).slice(0, 32);
  if (step.displayTarget) target.displayTarget = String(step.displayTarget).slice(0, 240);
  if (step.command) target.command = String(step.command).slice(0, 240);
  if (step.isDirectory !== undefined) target.isDirectory = Boolean(step.isDirectory);
  if (step.internalGuard) target.internalGuard = true;
  if (step.exitCode !== undefined && step.exitCode !== null && Number.isFinite(Number(step.exitCode))) {
    target.exitCode = Number(step.exitCode);
  }
  if (step.diffStats && typeof step.diffStats === 'object') {
    const added = Number(step.diffStats.added) || 0;
    const removed = Number(step.diffStats.removed) || 0;
    target.diffStats = { added, removed };
  }
  return target;
}

function slimToolStepForStorage(step, maxSummaryChars = TOOL_SUMMARY_CHARS) {
  if (!step || typeof step !== 'object') return null;
  const out = {
    toolName: String(step.tool || step.toolName || step.name || 'tool').slice(0, 80),
    status: String(step.status || 'done').slice(0, 32),
    durationMs: resolveStepDurationMs(step),
    summary: truncateChars(pickToolStepSummary(step), maxSummaryChars, '工具摘要'),
  };
  if (step.id) out.id = String(step.id).slice(0, 120);
  if (step.toolLabel) out.toolLabel = String(step.toolLabel).slice(0, 80);
  return copyCompactStepMeta(step, out);
}

function slimPlanStepsForStorage(planSteps, compact = false) {
  if (!planSteps || typeof planSteps !== 'object') return planSteps;
  const steps = Array.isArray(planSteps.steps) ? planSteps.steps : [];
  return {
    title: truncateChars(planSteps.title || '任务执行计划', compact ? 80 : 160, '计划标题'),
    steps: steps.slice(0, compact ? 12 : 30).map((s, idx) => ({
      id: String((s && s.id) || `plan_${idx + 1}`).slice(0, 80),
      title: truncateChars((s && s.title) || `阶段 ${idx + 1}`, compact ? 60 : 120, '计划步骤'),
      status: String((s && s.status) || 'pending').slice(0, 32),
    })),
  };
}

function slimTimelineItemForStorage(item, options = {}) {
  if (!item || typeof item !== 'object') return null;
  const compact = Boolean(options.compact);
  const kind = String(item.kind || '');
  const id = item.id ? String(item.id).slice(0, 120) : undefined;
  const withId = id ? { id } : {};

  if (kind === 'tool_group') {
    const steps = (Array.isArray(item.steps) ? item.steps : []).slice(-40).map((st) => {
      if (!st || typeof st !== 'object') return null;
      const slimSt = {
        ...(st.id ? { id: String(st.id).slice(0, 120) } : {}),
        toolName: String(st.tool || st.toolName || 'tool').slice(0, 80),
        ...(st.toolLabel ? { toolLabel: String(st.toolLabel).slice(0, 80) } : {}),
        status: String(st.status || 'done').slice(0, 32),
        durationMs: resolveStepDurationMs(st),
      };
      return copyCompactStepMeta(st, slimSt);
    }).filter(Boolean);
    // 工具完整摘要已保存在 toolSteps，timeline 不再双份存 argsPreview/outputTail
    return { ...withId, kind, collapsed: true, steps };
  }

  if (kind === 'text' || kind === 'thinking' || kind === 'user_steer') {
    const label = kind === 'thinking' ? '思考' : (kind === 'user_steer' ? '插话' : '过程文本');
    const budget = kind === 'thinking'
      ? (compact ? COMPACT_THINKING_BUDGET_BYTES : THINKING_BUDGET_BYTES)
      : (compact ? 360 : 800);
    return {
      ...withId,
      kind,
      text: truncateTextToBytes(item.text || '', budget, label),
      ...(item.createdAt ? { createdAt: String(item.createdAt) } : {}),
    };
  }

  if (kind === 'plan_board') {
    return { ...withId, kind, planSteps: slimPlanStepsForStorage(item.planSteps, compact) };
  }

  if (kind === 'guided_card') {
    const card = item.card && typeof item.card === 'object' ? item.card : {};
    const interactionId = String(card.interactionId || item.interactionId || '').slice(0, 120);
    const slimCard = {
      ...(card.kind ? { kind: String(card.kind).slice(0, 60) } : {}),
      ...(card.status ? { status: String(card.status).slice(0, 32) } : {}),
      ...(card.title ? { title: truncateChars(card.title, 160, '卡片标题') } : {}),
      ...(card.summary ? { summary: truncateChars(card.summary, 300, '卡片摘要') } : {}),
      ...(card.submittedSummary ? { submittedSummary: truncateChars(card.submittedSummary, 300, '提交摘要') } : {}),
      ...(card.feedback ? { feedback: truncateChars(card.feedback, 200, '反馈') } : {}),
      ...(card.submittedText ? { submittedText: truncateChars(card.submittedText, 200, '提交文本') } : {}),
    };
    return {
      ...withId,
      kind,
      ...(interactionId ? { interactionId } : {}),
      card: slimCard,
    };
  }

  if (kind === 'sop_entry') {
    const text = truncateTextToBytes(JSON.stringify(item), compact ? 600 : 1200, 'SOP 记录');
    return { ...withId, kind, compacted: true, text };
  }

  // 未知条目：只保留小体积字段，避免未来新增的大 payload 卡住主进程
  const clone = { ...item };
  if (jsonBytes(clone) > (compact ? 400 : 800)) {
    return {
      ...withId,
      kind: kind || 'unknown',
      compacted: true,
      text: truncateTextToBytes(JSON.stringify(item), compact ? 400 : 800, '过程记录'),
    };
  }
  return clone;
}

function collectTimelineThinking(timeline = []) {
  if (!Array.isArray(timeline)) return '';
  return timeline
    .filter((it) => it && it.kind === 'thinking' && String(it.text || '').trim())
    .map((it) => String(it.text || '').trim())
    .join('\n\n')
    .trim();
}

function slimTimelineForStorage(timeline, options = {}) {
  if (!Array.isArray(timeline)) return [];
  let items = timeline.slice(-120).map((item) => slimTimelineItemForStorage(item, options)).filter(Boolean);
  if (jsonBytes(items) <= TIMELINE_TOTAL_BYTES) return items;

  // 超预算：先丢弃重复的过程文本（正文已保存在 msg.text），尽量保住 thinking
  items = items.filter((it) => it.kind !== 'text');
  if (jsonBytes(items) <= TIMELINE_TOTAL_BYTES) return items;

  // 仍超预算时才丢弃 timeline 内的 thinking（调用方确保 msg.reasoning 已完整保留）
  items = items.filter((it) => it.kind !== 'thinking');
  if (jsonBytes(items) <= TIMELINE_TOTAL_BYTES) return items;

  // 再压缩工具组：只保留最近 12 个步骤
  items = items.map((it) => {
    if (it.kind !== 'tool_group') return it;
    return { ...it, steps: (it.steps || []).slice(-12) };
  });
  if (jsonBytes(items) <= TIMELINE_TOTAL_BYTES) return items;

  // 最后兜底：只保留最近 40 个条目，且工具步骤只留工具名、状态与精简元信息
  return items.slice(-40).map((it) => {
    if (it.kind !== 'tool_group') return it;
    return {
      ...it,
      steps: (it.steps || []).map((st) => copyCompactStepMeta(st, {
        ...(st.id ? { id: st.id } : {}),
        toolName: st.toolName,
        status: st.status,
        durationMs: st.durationMs,
      })),
    };
  });
}

function enforceMessageBudget(msg, maxBytes = MESSAGE_TARGET_BYTES, options = {}) {
  const compact = Boolean(options.compact);
  const reasoningBudget = compact ? COMPACT_REASONING_BUDGET_BYTES : REASONING_BUDGET_BYTES;
  const thinkingBudget = compact ? COMPACT_THINKING_BUDGET_BYTES : THINKING_BUDGET_BYTES;

  // 先确保 timeline 中若存在思考但顶层缺 reasoning，则先兜底回填，避免瘦身 timeline 丢失思考
  if ((!msg.reasoning || !String(msg.reasoning).trim()) && Array.isArray(msg.timeline)) {
    const tlThinking = collectTimelineThinking(msg.timeline);
    if (tlThinking) {
      msg.reasoning = truncateTextToBytes(tlThinking, reasoningBudget, '思考');
    }
  }

  if (jsonBytes(msg) <= maxBytes) return msg;

  // 先剔除 timeline 重复的过程文本
  if (Array.isArray(msg.timeline)) {
    msg.timeline = msg.timeline.filter((it) => it.kind !== 'text');
  }
  if (jsonBytes(msg) <= maxBytes) return msg;

  // 仍超预算时才剔除 timeline 内 thinking（msg.reasoning 已独立保留）
  if (Array.isArray(msg.timeline)) {
    msg.timeline = msg.timeline.filter((it) => it.kind !== 'thinking');
  }
  if (jsonBytes(msg) <= maxBytes) return msg;

  if (Array.isArray(msg.toolSteps)) {
    msg.toolSteps = msg.toolSteps.slice(-12).map((st) => ({
      ...st,
      summary: truncateChars(st.summary || '', 120, '工具摘要'),
    }));
  }
  if (jsonBytes(msg) <= maxBytes) return msg;

  // 思考字段放宽预算，绝不再硬砍至 600 字节
  if (msg.thinking) msg.thinking = truncateTextToBytes(msg.thinking, thinkingBudget, '思考');
  if (msg.reasoning) msg.reasoning = truncateTextToBytes(msg.reasoning, reasoningBudget, '思考');
  if (msg.text) msg.text = truncateTextToBytes(msg.text, 3000, '文本');
  if (jsonBytes(msg) <= maxBytes) return msg;

  if (Array.isArray(msg.timeline)) {
    msg.timeline = msg.timeline.slice(-16);
  }
  if (msg.planSteps) msg.planSteps = slimPlanStepsForStorage(msg.planSteps, true);
  if (jsonBytes(msg) <= maxBytes) return msg;

  // 非白名单的大字段（未来新增的调试 payload）最后丢弃；reasoning 已入白名单受完整保护
  const allowKeys = new Set([
    'id', 'role', 'text', 'thinking', 'reasoning', 'createdAt', 'updatedAt', 'attachments',
    'isError', 'error', 'planSteps', 'toolSteps', 'timeline', 'model', 'provider',
    'usage', 'tokens', 'meta', 'source',
  ]);
  for (const key of Object.keys(msg)) {
    if (allowKeys.has(key)) continue;
    if (jsonBytes(msg[key]) > 200) delete msg[key];
  }
  if (jsonBytes(msg) <= maxBytes) return msg;

  // 按剩余预算裁切正文时扣除受保护的 reasoning 体积，避免长思考反过来把正文砍光
  const withoutProtected = { ...msg, text: '', reasoning: '', thinking: '' };
  const remaining = maxBytes - jsonBytes(withoutProtected) - 64;
  msg.text = truncateTextToBytes(msg.text || '', Math.max(200, remaining), '文本');
  if (jsonBytes(withoutProtected) + jsonBytes(msg.text) > maxBytes) {
    msg.timeline = [];
    msg.toolSteps = (msg.toolSteps || []).slice(-6).map((st) => ({
      ...st,
      summary: truncateChars(st.summary || '', 80, '工具摘要'),
    }));
  }
  return msg;
}

/**
 * 消息落盘瘦身：toolSteps 仅保留工具名/状态/耗时/≤300 字摘要及精简展示元信息；
 * timeline 不再重复保存工具巨量 payload；thinking/reasoning 按宽松预算保留（活跃 32KB / 旧消息 12KB）。
 * 超过 10 条时，较早的消息进一步压缩正文与过程信息。
 */
function slimMessageForStorage(msg, options = {}) {
  if (!msg || typeof msg !== 'object') return msg;
  const compact = Boolean(options.compact);
  const out = {};
  for (const [key, value] of Object.entries(msg)) {
    if (key === 'text' || key === 'thinking' || key === 'reasoning' || key === 'toolSteps' || key === 'timeline') continue;
    out[key] = value;
  }

  if (msg.role !== undefined) out.role = msg.role;
  if (msg.text !== undefined) {
    out.text = truncateTextToBytes(
      msg.text,
      compact ? COMPACT_TEXT_BUDGET_BYTES : TEXT_BUDGET_BYTES,
      '文本',
    );
  }
  if (msg.thinking !== undefined) {
    out.thinking = truncateTextToBytes(
      msg.thinking,
      compact ? COMPACT_THINKING_BUDGET_BYTES : THINKING_BUDGET_BYTES,
      '思考',
    );
  }
  if (msg.reasoning !== undefined) {
    out.reasoning = truncateTextToBytes(
      msg.reasoning,
      compact ? COMPACT_REASONING_BUDGET_BYTES : REASONING_BUDGET_BYTES,
      '思考',
    );
  }
  if (msg.planSteps) out.planSteps = slimPlanStepsForStorage(msg.planSteps, compact);
  if (Array.isArray(msg.toolSteps)) {
    out.toolSteps = msg.toolSteps
      .slice(-40)
      .map((st) => slimToolStepForStorage(st, compact ? COMPACT_TOOL_SUMMARY_CHARS : TOOL_SUMMARY_CHARS))
      .filter(Boolean);
    if (jsonBytes(out.toolSteps) > TOOL_STEPS_TOTAL_BYTES) {
      out.toolSteps = out.toolSteps.slice(-20).map((st) => ({
        ...st,
        summary: truncateChars(st.summary, 160, '工具摘要'),
      }));
    }
  }
  if (Array.isArray(msg.timeline)) {
    // 瘦身 timeline 前，若消息没有顶层 reasoning，先兜底从原始 timeline 合并提取思考，确保极端瘦身也绝不丢失
    if ((!out.reasoning || !String(out.reasoning).trim())) {
      const tlThinking = collectTimelineThinking(msg.timeline);
      if (tlThinking) {
        out.reasoning = truncateTextToBytes(
          tlThinking,
          compact ? COMPACT_REASONING_BUDGET_BYTES : REASONING_BUDGET_BYTES,
          '思考',
        );
      }
    }
    out.timeline = slimTimelineForStorage(msg.timeline, { compact });
  }
  if (Array.isArray(msg.attachments)) {
    out.attachments = msg.attachments.slice(0, 12).map((att) => {
      if (!att || typeof att !== 'object') return att;
      return {
        ...(att.kind ? { kind: String(att.kind).slice(0, 32) } : {}),
        ...(att.name ? { name: truncateChars(att.name, 120, '附件名') } : {}),
        ...(att.path ? { path: String(att.path).slice(0, 800) } : {}),
        ...(att.url && String(att.url).length <= 800 ? { url: String(att.url) } : {}),
      };
    });
  }

  return enforceMessageBudget(out, options.maxBytes || MESSAGE_TARGET_BYTES, { compact });
}

function slimMessagesForStorage(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const total = list.length;
  return list.map((msg, index) => {
    const compact = total > 10 && index < total - 8;
    return slimMessageForStorage(msg, { compact });
  });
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
  // 落盘统一使用紧凑 JSON，去掉 2 空格缩进带来的额外体积
  const payload = JSON.stringify(data);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, payload, 'utf8'); // [legacy-sync] 同步 saveSession 兼容层
  try {
    fs.renameSync(tmpPath, filePath); // [legacy-sync]
  } catch {
    fs.writeFileSync(filePath, payload, 'utf8'); // [legacy-sync]
    try { fs.unlinkSync(tmpPath); } catch {} // [legacy-sync]
  }
}

function readIndex(sessionsDir) {
  ensureDir(sessionsDir); // [legacy-sync] 兼容同步读
  const idxPath = getIndexPath(sessionsDir);
  if (!fs.existsSync(idxPath)) return []; // [legacy-sync]
  try {
    const data = JSON.parse(fs.readFileSync(idxPath, 'utf8')); // [legacy-sync]
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function writeIndex(sessionsDir, items) {
  ensureDir(sessionsDir); // [legacy-sync]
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
  const obj = JSON.parse(fs.readFileSync(f, 'utf8')); // [legacy-sync]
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
        const parsed = JSON.parse(fs.readFileSync(path.join(shardsDir, fileName), 'utf8')); // [legacy-sync]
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
      projectExecutionState: normalizeExecutionStateSnapshot(meta.projectExecutionState),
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
    projectExecutionState: normalizeExecutionStateSnapshot(meta.projectExecutionState),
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
        parsed = JSON.parse(fs.readFileSync(f, 'utf8')); // [legacy-sync]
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

function prepareSessionForStorage(session, existingMeta) {
  if (!session || !session.id) throw new Error('会话对象缺少 id');
  const id = safeSessionId(session.id);
  const now = new Date().toISOString();
  // 兼容旧大文件：读入后首次保存即自动瘦身
  const messages = slimMessagesForStorage(Array.isArray(session.messages) ? session.messages : []);
  const title = session.title && session.title !== '新建创作对话'
    ? String(session.title).slice(0, 40)
    : deriveTitle(messages, session.title || existingMeta?.title || '新建创作对话');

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
  const projectExecutionStateSnapshot = normalizeExecutionStateSnapshot(
    session.projectExecutionState !== undefined
      ? session.projectExecutionState
      : existingMeta?.projectExecutionState,
  );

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
    ...(projectExecutionStateSnapshot ? { projectExecutionState: projectExecutionStateSnapshot } : {}),
    createdAt: session.createdAt || existingMeta?.createdAt || now,
    updatedAt: now,
    sharded: true,
    shardSize: SHARD_SIZE,
    shardCount: 0,
    totalMessages: messages.length,
    summaryMemo,
    summaryUpToCount: flags.summaryUpToCount,
    summaryUpdatedAt,
    memoryCompressionRecommended: flags.memoryCompressionRecommended,
  };

  return { id, meta, messages };
}

function buildIndexEntry(meta) {
  return {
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
  };
}

function mergeIndexEntry(indexItems, meta) {
  const idx = (Array.isArray(indexItems) ? indexItems : []).filter((x) => x && x.id !== meta.id);
  idx.unshift(buildIndexEntry(meta));
  return idx;
}

/**
 * 同步保存兼容层（既有调用方 / 单测 / command bus 仍可直接使用）。
 * 主进程新的高频保存路径请优先使用 saveSessionAsync。
 */
function saveSession(sessionsDir, session) {
  if (!session || !session.id) throw new Error('会话对象缺少 id');
  ensureDir(sessionsDir); // [legacy-sync]
  const id = safeSessionId(session.id);
  const existingMeta = (() => {
    try { return readMetaRaw(sessionsDir, id); } catch { return null; }
  })();

  const prepared = prepareSessionForStorage(session, existingMeta);
  const shardCount = writeShardsToDisk(sessionsDir, id, prepared.messages, SHARD_SIZE);
  const meta = { ...prepared.meta, shardCount };

  writeJsonAtomic(getSessionFilePath(sessionsDir, id), meta);
  writeIndex(sessionsDir, mergeIndexEntry(readIndex(sessionsDir), meta));

  return {
    ...meta,
    messages: prepared.messages,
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
    ...(initial.projectExecutionState !== undefined ? { projectExecutionState: initial.projectExecutionState } : {}),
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

/* ---------------------------------------------------------------------------
 * 异步读写主路径（fs.promises + 原子 rename）
 * 说明：同步 saveSession/loadSession 仍作为兼容层保留；主进程 IPC 应优先使用
 *       saveSessionAsync/loadSessionAsync，避免巨型 JSON 阻塞 UI 线程。
 * ------------------------------------------------------------------------- */

const fsp = fs.promises;
const sessionWriteStats = {
  scheduled: 0,
  coalesced: 0,
  batches: 0,
  fileWrites: 0,
};

async function pathExists(filePath) {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readMetaRawAsync(sessionsDir, sessionId) {
  const f = getSessionFilePath(sessionsDir, sessionId);
  if (!(await pathExists(f))) return null;
  const text = await fsp.readFile(f, 'utf8');
  const obj = JSON.parse(text);
  return obj && typeof obj === 'object' ? obj : null;
}

async function listShardFilesAsync(shardsDir) {
  try {
    const names = await fsp.readdir(shardsDir);
    return names.filter((name) => /^shard-\d+\.json$/i.test(name)).sort();
  } catch {
    return [];
  }
}

async function readAllMessagesFromDiskAsync(sessionsDir, sessionId, metaObj) {
  const shardsDir = getShardsDir(sessionsDir, sessionId);
  const shardFiles = await listShardFilesAsync(shardsDir);
  if (shardFiles.length > 0) {
    const all = [];
    for (const fileName of shardFiles) {
      try {
        const parsed = JSON.parse(await fsp.readFile(path.join(shardsDir, fileName), 'utf8'));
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

async function writeJsonAtomicAsync(filePath, data) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const payload = JSON.stringify(data);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  await fsp.writeFile(tmpPath, payload, 'utf8');
  sessionWriteStats.fileWrites += 1;
  try {
    await fsp.rename(tmpPath, filePath);
  } catch {
    await fsp.writeFile(filePath, payload, 'utf8');
    sessionWriteStats.fileWrites += 1;
    try { await fsp.unlink(tmpPath); } catch {}
  }
}

async function writeShardsToDiskAsync(sessionsDir, sessionId, messages, shardSize = SHARD_SIZE) {
  const shardsDir = getShardsDir(sessionsDir, sessionId);
  await fsp.mkdir(shardsDir, { recursive: true });

  const count = messages.length === 0 ? 0 : Math.ceil(messages.length / shardSize);
  const expectedFiles = new Set();

  for (let i = 0; i < count; i++) {
    const slice = messages.slice(i * shardSize, (i + 1) * shardSize);
    const fileName = getShardFileName(i);
    expectedFiles.add(fileName);
    await writeJsonAtomicAsync(path.join(shardsDir, fileName), {
      shardIndex: i,
      startIndex: i * shardSize,
      endIndex: i * shardSize + slice.length,
      count: slice.length,
      messages: slice,
    });
  }

  for (const existing of await listShardFilesAsync(shardsDir)) {
    if (!expectedFiles.has(existing)) {
      try { await fsp.unlink(path.join(shardsDir, existing)); } catch {}
    }
  }

  return count;
}

async function readIndexAsync(sessionsDir) {
  const idxPath = getIndexPath(sessionsDir);
  if (!(await pathExists(idxPath))) return [];
  try {
    const data = JSON.parse(await fsp.readFile(idxPath, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

// 同一目录的索引写入串行化，避免不同会话并发保存互相覆盖 index.json
const indexQueues = new Map();

function enqueueIndexUpdateAsync(sessionsDir, meta) {
  const prev = indexQueues.get(sessionsDir) || Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    await fsp.mkdir(sessionsDir, { recursive: true });
    const idx = await readIndexAsync(sessionsDir);
    await writeJsonAtomicAsync(getIndexPath(sessionsDir), mergeIndexEntry(idx, meta));
  });
  indexQueues.set(sessionsDir, next);
  next.catch(() => {}).then(() => {
    if (indexQueues.get(sessionsDir) === next) indexQueues.delete(sessionsDir);
  });
  return next;
}

async function loadSessionAsync(sessionsDir, sessionId) {
  try {
    const meta = await readMetaRawAsync(sessionsDir, sessionId);
    if (!meta) return null;
    const rawMessages = await readAllMessagesFromDiskAsync(sessionsDir, sessionId, meta);
    const messages = rawMessages.map(sanitizeLoadedMessage);
    const shardFiles = await listShardFilesAsync(getShardsDir(sessionsDir, sessionId));
    const flags = buildCompressionFlags(messages.length, meta.summaryUpToCount || 0);
    return {
      ...meta,
      id: meta.id || safeSessionId(sessionId),
      chatMode: normalizeChatMode(meta.chatMode),
      sopPath: String(meta.sopPath || ''),
      sopInputs: normalizeSopInputs(meta.sopInputs),
      sopSnapshot: normalizeSopSnapshot(meta.sopSnapshot),
      directorSkillIds: normalizeDirectorSkillIds(meta.directorSkillIds),
      projectExecutionState: normalizeExecutionStateSnapshot(meta.projectExecutionState),
      sharded: Boolean(meta.sharded || shardFiles.length > 0),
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

async function performSaveAsync(sessionsDir, session) {
  await fsp.mkdir(sessionsDir, { recursive: true });
  const id = safeSessionId(session.id);
  const existingMeta = await readMetaRawAsync(sessionsDir, id);
  const prepared = prepareSessionForStorage(session, existingMeta);
  const shardCount = await writeShardsToDiskAsync(sessionsDir, id, prepared.messages, SHARD_SIZE);
  const meta = { ...prepared.meta, shardCount };
  await writeJsonAtomicAsync(getSessionFilePath(sessionsDir, id), meta);
  await enqueueIndexUpdateAsync(sessionsDir, meta);
  sessionWriteStats.batches += 1;
  return { ...meta, messages: prepared.messages };
}

// key: sessionsDir + sessionId -> 防抖中的最后一次保存
const pendingSessionWrites = new Map();
const inflightSessionWrites = new Set();

function startPendingWrite(key) {
  const entry = pendingSessionWrites.get(key);
  if (!entry) return;
  pendingSessionWrites.delete(key);
  clearTimeout(entry.timer);
  const task = performSaveAsync(entry.sessionsDir, entry.session)
    .then((saved) => {
      entry.resolvers.forEach((resolve) => resolve(saved));
      return saved;
    })
    .catch((err) => {
      entry.rejectors.forEach((reject) => reject(err));
    })
    .finally(() => {
      inflightSessionWrites.delete(task);
    });
  inflightSessionWrites.add(task);
}

/**
 * 异步防抖保存：同一会话在 300~500ms 内的多次调用会合并为一次落盘。
 * 返回的 Promise 在真正写盘完成后 resolve 最终保存结果。
 */
function saveSessionAsync(sessionsDir, session, options = {}) {
  let id;
  try {
    id = safeSessionId(session && session.id);
  } catch (err) {
    return Promise.reject(err);
  }
  const delay = Math.min(500, Math.max(300, Number(options.debounceMs) || DEFAULT_WRITE_DEBOUNCE_MS));
  const key = `${sessionsDir}::${id}`;
  let entry = pendingSessionWrites.get(key);
  sessionWriteStats.scheduled += 1;
  if (entry) {
    entry.session = session;
    clearTimeout(entry.timer);
    sessionWriteStats.coalesced += 1;
  } else {
    entry = {
      sessionsDir,
      session,
      resolvers: [],
      rejectors: [],
      timer: null,
    };
    pendingSessionWrites.set(key, entry);
  }
  const promise = new Promise((resolve, reject) => {
    entry.resolvers.push(resolve);
    entry.rejectors.push(reject);
  });
  entry.timer = setTimeout(() => startPendingWrite(key), delay);
  if (typeof entry.timer.unref === 'function') entry.timer.unref();
  return promise;
}

/**
 * 关窗前统一 flush：立即执行所有仍在防抖窗口内的写入，并等待在途任务完成。
 */
async function flushSessionWrites() {
  for (const key of [...pendingSessionWrites.keys()]) {
    startPendingWrite(key);
  }
  while (inflightSessionWrites.size > 0) {
    await Promise.allSettled([...inflightSessionWrites]);
  }
  const pendingIndexes = [...indexQueues.values()];
  if (pendingIndexes.length > 0) {
    await Promise.allSettled(pendingIndexes);
  }
}

function getSessionWriteStats() {
  return {
    ...sessionWriteStats,
    pending: pendingSessionWrites.size,
    inflight: inflightSessionWrites.size,
  };
}

function resetSessionWriteStats() {
  sessionWriteStats.scheduled = 0;
  sessionWriteStats.coalesced = 0;
  sessionWriteStats.batches = 0;
  sessionWriteStats.fileWrites = 0;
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
  MESSAGE_TARGET_BYTES,
  DEFAULT_WRITE_DEBOUNCE_MS,
  listSessions,
  loadSession,
  loadSessionAsync,
  loadSessionPage,
  saveSession,
  saveSessionAsync,
  flushSessionWrites,
  getSessionWriteStats,
  resetSessionWriteStats,
  slimMessageForStorage,
  slimMessagesForStorage,
  createNewSession,
  deleteSession,
  buildModelHistoryContext,
  compressSessionMemory,
};
