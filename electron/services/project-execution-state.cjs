'use strict';
/**
 * 项目执行记忆（ProjectExecutionState · P0-2A / 1C）
 *
 * 目标：把跨轮次、跨重启仍然有效的真实执行事实，以有界结构化 JSON
 * 按「项目 + 会话」原子落盘，并在每轮续接时注入模型上下文：
 * - 目标设定、已确认决策（含“音频后补”等非阻塞延后项）
 * - 当前授权（只记录当前运行时权限，历史记忆绝不允许扩大授权）
 * - 已立项计划任务、画布节点与素材索引、最近真实工具记录
 *
 * 兼容旧会话：文件缺失/损坏/旧字段结构时降级为空状态或自动归一化，不阻断执行。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STATE_VERSION = 1;
const STATE_DIR_NAME = 'project-execution-state';
const MAX_STATE_BYTES = 24 * 1024;

const LIMITS = {
  goalTitle: 120,
  goalSummary: 600,
  decisionTopic: 48,
  decisionText: 220,
  decisionKeywords: 10,
  decisions: 24,
  planSteps: 40,
  planSignatures: 12,
  planTitle: 120,
  boards: 12,
  nodesPerBoard: 120,
  edgesPerBoard: 200,
  nodeTitle: 100,
  nodePrompt: 240,
  materials: 60,
  toolLog: 30,
  toolSummary: 180,
};

function nowIso(at) {
  const n = Number(at);
  const ts = Number.isFinite(n) && n > 0 ? n : Date.now();
  return new Date(ts).toISOString();
}

function cleanText(value, maxLen = 200) {
  const s = String(value === undefined || value === null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function clampInt(value, max = 999) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.floor(n), max);
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function safePathSegment(raw, fallback = 'default') {
  const text = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!text) return fallback;
  if (/^[a-zA-Z0-9_-]{1,48}$/.test(text)) return text;
  const cleaned = text
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  const hash = crypto.createHash('sha1').update(text).digest('hex').slice(0, 8);
  return cleaned ? `${cleaned}_${hash}` : `${fallback}_${hash}`;
}

function normalizePermissionMode(value) {
  const raw = cleanText(value, 32).toLowerCase();
  if (!raw) return '';
  if (['allow_all', 'allow_session', 'auto', 'ask', 'readonly', 'read_only', 'plan', 'agent'].includes(raw)) {
    return raw === 'read_only' ? 'readonly' : raw;
  }
  return raw.slice(0, 32);
}

function isNonBlockingDecision(decision) {
  if (!decision || typeof decision !== 'object') return false;
  return Boolean(
    decision.nonBlocking
    || ['deferred_nonblocking', 'non_blocking', 'deferred', 'postponed', 'confirmed_nonblocking'].includes(decision.status),
  );
}

function normalizeDecisionStatus(raw, text = '') {
  const status = cleanText(raw, 32).toLowerCase();
  if (['deferred_nonblocking', 'non_blocking', 'confirmed', 'pending'].includes(status)) return status;
  if (status === 'deferred' || status === 'postponed') return 'deferred_nonblocking';
  if (/后补|稍后补|后续补|待补|暂缓|先不做|暂不|之后再做|后面再补|预留/.test(text)) {
    return 'deferred_nonblocking';
  }
  return 'confirmed';
}

function inferTopicFromText(text) {
  const source = cleanText(text, 240);
  if (!source) return '';
  const patterns = [
    /([^\s，。；、,;:：]{1,12})(?:后补|稍后补|后续补|待补|暂缓|先不做|先不|暂不|之后再做|后面再补|预留)/,
    /(?:后补|稍后补|后续补|待补)([^\s，。；、,;:：]{1,12})/,
  ];
  for (const re of patterns) {
    const m = source.match(re);
    if (m && m[1]) {
      return cleanText(m[1].replace(/^(?:把|将|先|暂|暂不|暂缓|不|别|无需|不用)/, ''), 24);
    }
  }
  return '';
}

const KEYWORD_GROUPS = [
  { triggers: ['音频', '配音', '声音', '音轨', '旁白', 'audio', 'voice', 'sound'], words: ['音频', '配音', '声音', '音轨', '旁白', '重新制作', '配置音频', 'audio', 'voice'] },
  { triggers: ['字幕', 'caption', 'subtitle'], words: ['字幕', 'caption', 'subtitle'] },
  { triggers: ['视频', '镜头', '画面', '成片', 'video'], words: ['视频', '镜头', '画面', '成片', 'video'] },
  { triggers: ['配乐', '音乐', 'bgm', 'music'], words: ['配乐', '音乐', 'bgm', 'music'] },
  { triggers: ['图片', '生图', '插画', 'image'], words: ['图片', '生图', '插画', 'image'] },
];

function normalizeKeywords(rawKeywords, topic = '', text = '') {
  const out = [];
  const seen = new Set();
  const push = (word) => {
    const w = cleanText(word, 32).toLowerCase();
    if (!w || w.length < 2 || seen.has(w)) return;
    seen.add(w);
    out.push(w);
  };
  if (Array.isArray(rawKeywords)) rawKeywords.slice(0, LIMITS.decisionKeywords).forEach(push);
  push(topic);
  const source = `${topic} ${text}`.toLowerCase();
  for (const group of KEYWORD_GROUPS) {
    if (group.triggers.some((t) => source.includes(String(t).toLowerCase()))) {
      for (const w of group.words) push(w);
    }
  }
  return out.slice(0, 16);
}

function normalizeDecision(raw, idx = 0) {
  if (raw === null || raw === undefined) return null;
  const src = typeof raw === 'string' ? { text: raw } : asObject(raw);
  const text = cleanText(src.text || src.summary || src.label || src.value || src.decision || '', LIMITS.decisionText);
  if (!text) return null;
  const inferredTopic = inferTopicFromText(text);
  const topic = cleanText(src.topic || src.subject || src.key || inferredTopic, LIMITS.decisionTopic);
  const status = normalizeDecisionStatus(src.status, text);
  const kind = cleanText(src.kind || src.type || 'decision', 40) || 'decision';
  const nonBlocking = Boolean(src.nonBlocking || src.non_blocking || status === 'deferred_nonblocking' || status === 'non_blocking');
  const keywordSource = Array.isArray(src.keywords)
    ? src.keywords
    : (typeof src.keywords === 'string' ? src.keywords.split(/[，,、|]/) : []);
  const id = cleanText(src.id, 80) || `dec_${idx + 1}_${crypto.createHash('sha1').update(`${topic}|${text}`).digest('hex').slice(0, 8)}`;
  return {
    id,
    kind,
    topic,
    text,
    status: nonBlocking && status === 'confirmed' ? 'deferred_nonblocking' : status,
    nonBlocking,
    keywords: normalizeKeywords(keywordSource, topic, text),
    updatedAt: cleanText(src.updatedAt || src.createdAt || '', 40),
  };
}

function normalizePlanSteps(rawSteps) {
  const list = Array.isArray(rawSteps) ? rawSteps : [];
  return list.slice(0, LIMITS.planSteps).map((raw, idx) => {
    const src = (raw && typeof raw === 'object') ? raw : { title: raw };
    const rawId = cleanText(src.id, 64);
    const safeId = rawId ? rawId.replace(/[^a-zA-Z0-9_-]/g, '_') : '';
    return {
      id: safeId || `plan_${idx + 1}`,
      title: cleanText(src.title || src.name || src.label || src.text || `阶段 ${idx + 1}`, LIMITS.nodeTitle),
      status: ['pending', 'running', 'done', 'blocked', 'skipped'].includes(src.status) ? src.status : 'pending',
    };
  }).filter((step) => step.title);
}

function computePlanSignature(stepsInput) {
  const rawSteps = Array.isArray(stepsInput?.steps)
    ? stepsInput.steps
    : (Array.isArray(stepsInput) ? stepsInput : []);
  const titleLine = normalizePlanSteps(rawSteps).map((s) => s.title).join('|');
  if (!titleLine) return '';
  return crypto.createHash('sha1').update(titleLine).digest('hex').slice(0, 16);
}

function normalizeBoardId(value) {
  return cleanText(value, 80) || 'default-board';
}

function normalizeCanvasNode(raw, idx = 0) {
  const src = typeof raw === 'string' ? { title: raw } : asObject(raw);
  const nested = asObject(src.data);
  const title = cleanText(src.title || nested.title || src.label || src.name || '', LIMITS.nodeTitle);
  const id = cleanText(src.id || src.nodeId || '', 80);
  const type = cleanText(src.type || src.nodeType || src.kind || nested.type || '', 32);
  const prompt = cleanText(src.prompt || nested.prompt || src.content || nested.content || '', LIMITS.nodePrompt);
  if (!title && !id) return null;
  return {
    id: id || `node_${crypto.createHash('sha1').update(`${title}|${type}|${idx}`).digest('hex').slice(0, 8)}`,
    title: title || id,
    ...(type ? { type } : {}),
    ...(prompt ? { prompt } : {}),
    ...(src.status || nested.status ? { status: cleanText(src.status || nested.status, 24) } : {}),
    updatedAt: cleanText(src.updatedAt || '', 40),
  };
}

function normalizeCanvas(raw) {
  const result = { lastBoardId: '', boards: {}, updatedAt: '' };
  if (!raw || typeof raw !== 'object') return result;
  let boardsList = [];
  if (Array.isArray(raw)) {
    boardsList = raw.map((b) => { const o = asObject(b); return { boardId: o.id || o.boardId || 'default-board', title: o.title || '', nodes: o.nodes || [], edges: o.edges || [], updatedAt: o.updatedAt || '' }; });
  } else if (raw.boards && Array.isArray(raw.boards)) {
    boardsList = raw.boards;
  } else if (raw.boards && typeof raw.boards === 'object') {
    boardsList = Object.entries(raw.boards).map(([boardId, b]) => ({ ...asObject(b), boardId: asObject(b).boardId || boardId }));
  }
  for (const rawBoard of boardsList.slice(0, LIMITS.boards)) {
    const b = asObject(rawBoard);
    const boardId = normalizeBoardId(b.boardId || b.id);
    const nodes = (Array.isArray(b.nodes) ? b.nodes : []).slice(0, LIMITS.nodesPerBoard).map(normalizeCanvasNode).filter(Boolean);
    const edges = (Array.isArray(b.edges) ? b.edges : []).slice(0, LIMITS.edgesPerBoard).map((e) => {
      const edge = asObject(e);
      return {
        ...(edge.source || edge.sourceNodeId ? { source: cleanText(edge.source || edge.sourceNodeId, 80) } : {}),
        ...(edge.target || edge.targetNodeId ? { target: cleanText(edge.target || edge.targetNodeId, 80) } : {}),
      };
    }).filter((edge) => edge.source || edge.target);
    result.boards[boardId] = {
      boardId,
      title: cleanText(b.title, 80),
      nodes,
      edges,
      updatedAt: cleanText(b.updatedAt, 40),
    };
  }
  result.lastBoardId = cleanText(raw.lastBoardId || '', 80) || Object.keys(result.boards)[0] || '';
  result.updatedAt = cleanText(raw.updatedAt || '', 40);
  return result;
}

function normalizeMaterial(raw, idx = 0) {
  const src = typeof raw === 'string' ? { path: raw } : asObject(raw);
  const rawPath = cleanText(src.path || src.filePath || src.url || '', 400);
  if (!rawPath || /^data:/i.test(rawPath)) return null;
  const fileName = cleanText(src.fileName || src.name || path.basename(rawPath.replace(/[?#].*$/, '')), 120);
  if (!fileName) return null;
  return {
    kind: cleanText(src.kind || src.type || 'file', 32) || 'file',
    fileName,
    path: rawPath,
    source: cleanText(src.source || src.toolName || '', 60),
    ...(src.title ? { title: cleanText(src.title, 120) } : {}),
    ...(src.at || src.createdAt ? { at: cleanText(src.at || src.createdAt, 40) } : {}),
    ...(src.idx === undefined && idx >= 0 ? {} : {}),
  };
}

function normalizeMaterialList(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const mat = normalizeMaterial(item, out.length);
    if (!mat) continue;
    const key = `${mat.path}::${mat.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(mat);
  }
  return out.slice(-LIMITS.materials);
}

function normalizeAuthorization(raw) {
  if (typeof raw === 'string') {
    const mode = normalizePermissionMode(raw);
    return { permissionMode: mode, memoryCannotEscalate: true, updatedAt: '' };
  }
  const src = asObject(raw);
  return {
    permissionMode: normalizePermissionMode(src.permissionMode || src.mode || src.level || ''),
    memoryCannotEscalate: true,
    updatedAt: cleanText(src.updatedAt || '', 40),
  };
}

function normalizeGoal(raw) {
  if (typeof raw === 'string') {
    return { title: inferGoalTitle(raw), summary: cleanText(raw, LIMITS.goalSummary), updatedAt: '' };
  }
  const src = asObject(raw);
  const summary = cleanText(src.summary || src.text || src.description || src.objective || src.target || '', LIMITS.goalSummary);
  const titleRaw = cleanText(src.title || src.name || '', LIMITS.goalTitle) || inferGoalTitle(summary);
  return {
    title: titleRaw,
    summary,
    updatedAt: cleanText(src.updatedAt || '', 40),
  };
}

function inferGoalTitle(text) {
  const s = cleanText(text, 400);
  if (!s) return '';
  const quoted = s.match(/《([^》]{1,48})》/);
  if (quoted && quoted[1]) return cleanText(quoted[1], LIMITS.goalTitle);
  return cleanText(s, 28);
}

function normalizePlan(raw) {
  const src = asObject(raw);
  const fallbackSteps = Array.isArray(raw) ? raw : (Array.isArray(src.steps) ? src.steps : (Array.isArray(src.planSteps) ? src.planSteps : []));
  const steps = normalizePlanSteps(fallbackSteps);
  const signature = cleanText(src.signature, 40) || computePlanSignature(steps);
  const signatures = Array.from(new Set([
    ...(Array.isArray(src.signatures) ? src.signatures : []),
    ...(signature ? [signature] : []),
  ].map((x) => cleanText(x, 40)).filter(Boolean))).slice(-LIMITS.planSignatures);
  return {
    title: cleanText(src.title || src.name || '', LIMITS.planTitle) || (steps.length ? '执行计划' : ''),
    steps,
    signature: steps.length ? signature : '',
    signatures,
    updatedAt: cleanText(src.updatedAt || '', 40),
  };
}

function normalizeToolLog(raw) {
  const list = Array.isArray(raw) ? raw : [];
  return list.slice(-LIMITS.toolLog).map((rawItem) => {
    const item = asObject(rawItem);
    const toolName = cleanText(item.toolName || item.tool || item.name || '', 80);
    if (!toolName) return null;
    return {
      toolName,
      status: cleanText(item.status || 'done', 24) || 'done',
      summary: cleanText(item.summary || '', LIMITS.toolSummary),
      at: cleanText(item.at || '', 40),
    };
  }).filter(Boolean);
}

function normalizeRemoteTaskRef(raw) {
  const src = asObject(raw);
  const taskId = cleanText(src.taskId || src.task_id || src.id || '', 80);
  return taskId ? { taskId, kind: cleanText(src.kind || src.type || '', 24), boardId: cleanText(src.boardId || src.board || '', 80), nodeId: cleanText(src.nodeId || '', 80), status: cleanText(src.status || '', 24), outPath: cleanText(src.outPath || src.path || '', 200) } : null;
}

function normalizeCheckpoint(raw) {
  const src = asObject(raw);
  const steering = Array.from(new Set((Array.isArray(src.pendingSteering) ? src.pendingSteering : []).map((x) => cleanText(x, 200)).filter(Boolean))).slice(-6);
  const remoteTasks = [];
  for (const item of (Array.isArray(src.remoteTasks) ? src.remoteTasks : [])) { const norm = normalizeRemoteTaskRef(item); if (norm && !remoteTasks.some((t) => t.taskId === norm.taskId)) remoteTasks.push(norm); }
  return { turnId: cleanText(src.turnId, 80), status: cleanText(src.status, 24), phase: cleanText(src.phase, 32), statusText: cleanText(src.statusText, 200), toolName: cleanText(src.toolName, 60), toolSummary: cleanText(src.toolSummary, 160), pendingSteering: steering, remoteTasks: remoteTasks.slice(-12), updatedAt: cleanText(src.updatedAt, 40) };
}

function recordCheckpoint(stateInput, patch = {}) {
  const next = cloneState(stateInput), prev = normalizeCheckpoint(next.checkpoint), p = asObject(patch);
  next.checkpoint = normalizeCheckpoint({ ...prev, ...p, pendingSteering: p.pendingSteering !== undefined ? p.pendingSteering : prev.pendingSteering, remoteTasks: p.remoteTasks !== undefined ? p.remoteTasks : prev.remoteTasks, updatedAt: nowIso(p.at || Date.now()) });
  next.updatedAt = next.checkpoint.updatedAt;
  return boundState(next);
}

function createEmptyState(meta = {}) {
  const projectId = cleanText(meta.projectId || '', 120);
  const chatSessionId = cleanText(meta.chatSessionId || meta.sessionId || '', 120);
  return {
    version: STATE_VERSION,
    projectId,
    chatSessionId,
    updatedAt: '',
    goal: { title: '', summary: '', updatedAt: '' },
    decisions: [],
    authorization: { permissionMode: '', memoryCannotEscalate: true, updatedAt: '' },
    plan: { title: '', steps: [], signature: '', signatures: [], updatedAt: '' },
    canvas: { lastBoardId: '', boards: {}, updatedAt: '' },
    materials: [],
    toolLog: [],
    checkpoint: normalizeCheckpoint({}),
  };
}

function normalizeExecutionState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return createEmptyState();
  const src = asObject(raw);
  const state = createEmptyState({
    projectId: src.projectId || '',
    chatSessionId: src.chatSessionId || src.sessionId || '',
  });

  // 目标设定（兼容 goal 字符串 / target / objective / goalText 等旧字段）
  state.goal = normalizeGoal(src.goal || src.target || src.objective || src.goalText || '');

  // 决策（兼容字符串、字符串数组、对象数组）
  const rawDecisions = src.decisions || src.confirmedDecisions || src.userDecisions || [];
  const decisionList = Array.isArray(rawDecisions)
    ? rawDecisions
    : (rawDecisions && typeof rawDecisions === 'object' ? Object.values(rawDecisions) : []);
  const seenDecisionKeys = new Set();
  state.decisions = [];
  decisionList.slice(0, LIMITS.decisions * 2).forEach((d, idx) => {
    const norm = normalizeDecision(d, idx);
    if (!norm) return;
    const key = `${norm.kind}::${norm.topic}::${norm.text}`;
    if (seenDecisionKeys.has(key)) return;
    seenDecisionKeys.add(key);
    state.decisions.push(norm);
  });
  state.decisions = state.decisions.slice(-LIMITS.decisions);

  // 授权（永远只做记录，读取端不得据此扩大当前运行时权限）
  state.authorization = normalizeAuthorization(src.authorization || src.auth || src.permission || src.permissionMode || '');

  // 计划
  state.plan = normalizePlan(src.plan || {
    title: src.planTitle || '',
    steps: src.planSteps || src.plan,
    signature: src.planSignature || '',
  });

  // 画布
  state.canvas = normalizeCanvas(src.canvas || src.boardState || src.boards || src.board);

  // 素材索引
  state.materials = normalizeMaterialList(src.materials || src.assets || src.materialIndex || []);

  // 工具真实执行日志
  state.toolLog = normalizeToolLog(src.toolLog || src.recentTools || []);

  state.checkpoint = normalizeCheckpoint(src.checkpoint || src.checkpointState || {});

  state.updatedAt = cleanText(src.updatedAt || '', 40);
  return boundState(state);
}

function stateByteLength(state) {
  try {
    return Buffer.byteLength(JSON.stringify(state), 'utf8');
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

function boundState(input) {
  const state = input && typeof input === 'object' ? input : createEmptyState();
  // 先做逐字段截断（避免超长 payload）
  state.goal = {
    title: cleanText(state.goal?.title, LIMITS.goalTitle),
    summary: cleanText(state.goal?.summary, LIMITS.goalSummary),
    updatedAt: cleanText(state.goal?.updatedAt, 40),
  };
  state.decisions = (Array.isArray(state.decisions) ? state.decisions : [])
    .slice(-LIMITS.decisions)
    .map((d, i) => normalizeDecision(d, i))
    .filter(Boolean);
  state.plan = {
    title: cleanText(state.plan?.title, LIMITS.planTitle),
    steps: normalizePlanSteps(state.plan?.steps),
    signature: cleanText(state.plan?.signature, 40),
    signatures: Array.isArray(state.plan?.signatures) ? state.plan.signatures.slice(-LIMITS.planSignatures).map((x) => cleanText(x, 40)) : [],
    updatedAt: cleanText(state.plan?.updatedAt, 40),
  };
  const canvas = normalizeCanvas(state.canvas);
  state.canvas = {
    lastBoardId: canvas.lastBoardId,
    boards: {},
    updatedAt: canvas.updatedAt,
  };
  for (const [boardId, board] of Object.entries(canvas.boards).slice(0, LIMITS.boards)) {
    state.canvas.boards[boardId] = {
      ...board,
      nodes: (board.nodes || []).slice(-LIMITS.nodesPerBoard),
      edges: (board.edges || []).slice(-LIMITS.edgesPerBoard),
    };
  }
  state.materials = normalizeMaterialList(state.materials).slice(-LIMITS.materials);
  state.toolLog = normalizeToolLog(state.toolLog).slice(-LIMITS.toolLog);
  state.checkpoint = normalizeCheckpoint(state.checkpoint);
  state.authorization = {
    permissionMode: normalizePermissionMode(state.authorization?.permissionMode || ''),
    memoryCannotEscalate: true,
    updatedAt: cleanText(state.authorization?.updatedAt || '', 40),
  };

  // 总字节预算兜底：按低优先级逐级裁剪，确保任何场景都不突破有界上限
  let guard = 0;
  while (stateByteLength(state) > MAX_STATE_BYTES && guard < 200) {
    guard += 1;
    if (state.toolLog.length > 0) {
      state.toolLog.shift();
      continue;
    }
    if (state.materials.length > 8) {
      state.materials.shift();
      continue;
    }
    const boardEntries = Object.entries(state.canvas.boards);
    const biggestBoard = boardEntries
      .map(([id, b]) => ({ id, b }))
      .sort((a, b) => (b.b.nodes?.length || 0) - (a.b.nodes?.length || 0))[0];
    if (biggestBoard && (biggestBoard.b.nodes || []).length > 2) {
      biggestBoard.b.nodes.shift();
      continue;
    }
    if (boardEntries.length > 2) {
      const oldestId = boardEntries.map(([id, b]) => ({ id, updatedAt: b.updatedAt || '' }))
        .sort((a, b) => String(a.updatedAt).localeCompare(String(b.updatedAt)))[0]?.id;
      if (oldestId && oldestId !== state.canvas.lastBoardId) {
        delete state.canvas.boards[oldestId];
        continue;
      }
    }
    if (state.decisions.length > 1) {
      state.decisions.shift();
      continue;
    }
    if (state.materials.length > 0) {
      state.materials.shift();
      continue;
    }
    if (state.plan.steps.length > 1) {
      state.plan.steps.pop();
      continue;
    }
    if (state.goal.summary && state.goal.summary.length > 120) {
      state.goal.summary = state.goal.summary.slice(0, Math.max(120, Math.floor(state.goal.summary.length * 0.6)));
      continue;
    }
    if (state.checkpoint.remoteTasks.length) { state.checkpoint.remoteTasks.shift(); continue; }
    if (state.checkpoint.pendingSteering.length) { state.checkpoint.pendingSteering.shift(); continue; }
    if (state.plan.steps.length > 0) {
      state.plan.steps.pop();
      continue;
    }
    break;
  }
  return state;
}

function cloneState(state) {
  return normalizeExecutionState(state);
}

function hasMeaningfulState(state) {
  if (!state || typeof state !== 'object') return false;
  const goalHas = Boolean(state.goal?.title || state.goal?.summary);
  const hasDecisions = Array.isArray(state.decisions) && state.decisions.length > 0;
  const hasPlan = Array.isArray(state.plan?.steps) && state.plan.steps.length > 0;
  const hasCanvas = Object.values(asObject(state.canvas?.boards)).some((b) => Array.isArray(b?.nodes) && b.nodes.length > 0);
  const hasMaterials = Array.isArray(state.materials) && state.materials.length > 0;
  const cp = state.checkpoint || {};
  return Boolean(goalHas || hasDecisions || hasPlan || hasCanvas || hasMaterials || ['paused', 'stopped', 'running', 'idle'].includes(cp.status) || (cp.pendingSteering || []).length > 0 || (cp.remoteTasks || []).length > 0);
}

function resolveExecutionStatePath({ baseDir, projectId = '', chatSessionId = '', sessionId = '' } = {}) {
  const root = path.resolve(String(baseDir || '.'));
  const projectSeg = safePathSegment(projectId || 'default-project', 'default-project');
  const chatSeg = safePathSegment(chatSessionId || sessionId || 'default-session', 'default-session');
  return path.join(root, STATE_DIR_NAME, projectSeg, `${chatSeg}.json`);
}

function loadExecutionState({ baseDir, projectId = '', chatSessionId = '', sessionId = '' } = {}) {
  const empty = createEmptyState({ projectId, chatSessionId: chatSessionId || sessionId });
  try {
    const filePath = resolveExecutionStatePath({ baseDir, projectId, chatSessionId, sessionId });
    if (!baseDir || !fs.existsSync(filePath)) return empty;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const state = normalizeExecutionState(raw);
    state.projectId = cleanText(projectId || state.projectId || '', 120);
    state.chatSessionId = cleanText(chatSessionId || sessionId || state.chatSessionId || '', 120);
    return state;
  } catch {
    return empty;
  }
}

function loadExecutionStateSync(opts = {}) {
  return loadExecutionState(opts);
}

function writeJsonAtomicSync(filePath, payload) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmpPath, payload, 'utf8');
  try {
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      fs.rmSync(filePath, { force: true });
    } catch {}
    try {
      fs.renameSync(tmpPath, filePath);
    } catch {
      fs.writeFileSync(filePath, payload, 'utf8');
      try { fs.rmSync(tmpPath, { force: true }); } catch {}
    }
  }
}

function saveExecutionState({ baseDir, projectId = '', chatSessionId = '', sessionId = '', state } = {}) {
  const normalized = normalizeExecutionState(state);
  normalized.projectId = cleanText(projectId || normalized.projectId || '', 120);
  normalized.chatSessionId = cleanText(chatSessionId || sessionId || normalized.chatSessionId || '', 120);
  if (!baseDir || !hasMeaningfulState(normalized)) {
    return { ok: true, skipped: true, state: normalized };
  }
  normalized.updatedAt = nowIso();
  const bounded = boundState(normalized);
  try {
    const filePath = resolveExecutionStatePath({ baseDir, projectId, chatSessionId, sessionId });
    const payload = JSON.stringify(bounded);
    writeJsonAtomicSync(filePath, payload);
    return { ok: true, filePath, bytes: Buffer.byteLength(payload, 'utf8'), state: bounded };
  } catch {
    return { ok: false, state: bounded };
  }
}

/* ---------------------------------------------------------------------------
 * 状态合并：用户轮次 / 授权 / 真实工具结果
 * ------------------------------------------------------------------------- */

function addDecision(state, input) {
  const norm = normalizeDecision(input, state.decisions.length);
  if (!norm) return;
  // 同一主题的新决策覆盖旧的未决/延后项，避免互相冲突
  if (norm.topic) {
    const idx = state.decisions.findIndex((d) => d.topic && d.topic === norm.topic && d.kind === norm.kind);
    if (idx >= 0) {
      if (state.decisions[idx].text === norm.text && state.decisions[idx].status === norm.status) {
        return;
      }
      state.decisions.splice(idx, 1);
    }
  }
  const dup = state.decisions.find((d) => d.kind === norm.kind && d.topic === norm.topic && d.text === norm.text);
  if (dup) {
    dup.status = norm.status;
    dup.nonBlocking = norm.nonBlocking;
    dup.keywords = norm.keywords;
    dup.updatedAt = norm.updatedAt;
    return;
  }
  state.decisions.push(norm);
  if (state.decisions.length > LIMITS.decisions) {
    state.decisions = state.decisions.slice(-LIMITS.decisions);
  }
}

function extractDeferredDecisions(text) {
  const source = cleanText(text, 800);
  const out = [];
  if (!source) return out;
  const patterns = [
    /([^\s，。；、,;:：]{1,12})(后补|稍后补|后续补|待补|暂缓|先不做|暂不配置|暂不制作|之后再做|后面再补|预留)/g,
    /(后补|稍后补|后续补|待补)([^\s，。；、,;:：]{1,12})/g,
  ];
  const seen = new Set();
  for (const re of patterns) {
    let m;
    while ((m = re.exec(source)) !== null) {
      const phrase = cleanText(m[0], 60);
      if (!phrase || seen.has(phrase)) continue;
      seen.add(phrase);
      const topic = cleanText(inferTopicFromText(phrase) || (re === patterns[0] ? m[1] : m[2]) || '', LIMITS.decisionTopic);
      out.push({
        kind: 'decision',
        topic,
        text: phrase,
        status: 'deferred_nonblocking',
        nonBlocking: true,
        keywords: normalizeKeywords([], topic, `${phrase} ${source}`),
      });
    }
  }
  // 明确延后/不作为阻塞项的其他口语表述
  if (out.length === 0 && /(?:暂不|先不|不急着|稍后再).{0,12}(?:音频|配音|音乐|字幕|特效)/.test(source)) {
    const m = source.match(/(?:暂不|先不|不急着|稍后再).{0,12}(?:音频|配音|音乐|字幕|特效)/);
    const phrase = cleanText(m[0], 60);
    const topic = cleanText(inferTopicFromText(phrase) || (/(?:音频|配音|音乐|字幕|特效)/.exec(phrase) || [''])[0], LIMITS.decisionTopic);
    out.push({
      kind: 'decision',
      topic,
      text: phrase,
      status: 'deferred_nonblocking',
      nonBlocking: true,
      keywords: normalizeKeywords([], topic, `${phrase} ${source}`),
    });
  }
  return out;
}

function addMaterial(state, input) {
  const mat = normalizeMaterial(input, state.materials.length);
  if (!mat) return;
  const idx = state.materials.findIndex((m) => m.path === mat.path && m.kind === mat.kind);
  if (idx >= 0) state.materials[idx] = { ...state.materials[idx], ...mat };
  else state.materials.push(mat);
  if (state.materials.length > LIMITS.materials) {
    state.materials = state.materials.slice(-LIMITS.materials);
  }
}

function guessMaterialKind(toolName = '', raw = '') {
  const source = `${toolName} ${raw}`.toLowerCase();
  if (/\.(mp4|mov|webm|mkv|avi)(?:$|[?#])/.test(source) || /video|视频/.test(source)) return 'video';
  if (/\.(mp3|wav|m4a|aac|flac|ogg)(?:$|[?#])/.test(source) || /audio|tts|音频|配音/.test(source)) return 'audio';
  if (/\.(png|jpe?g|webp|gif|bmp)(?:$|[?#])/.test(source) || /image|图片|画面|生图/.test(source)) return 'image';
  if (/\.(md|txt|json|sop|pdf|docx?|xlsx?)(?:$|[?#])/.test(source) || /doc|文档|文件/.test(source)) return 'document';
  return 'file';
}

function applyUserTurn(state, { text = '', attachments = [], at = Date.now(), isContinuation = false } = {}) {
  const next = cloneState(state);
  const now = nowIso(at);
  const cleaned = cleanText(text, 800);
  const continuation = Boolean(isContinuation);

  if (cleaned && !continuation) {
    const desiredTitle = inferGoalTitle(cleaned);
    const desiredSummary = cleanText(cleaned, LIMITS.goalSummary);
    const shouldSetGoal = !next.goal.title && !next.goal.summary;
    const explicitGoalSignal = /《[^》]{1,48}》|目标|新项目|立项|已确认|重新设定|改做|改拍|制作.{0,12}(?:短剧|短片|广告|视频|动画|MV)|片长|风格/.test(cleaned);
    if (shouldSetGoal || explicitGoalSignal) {
      next.goal = {
        title: desiredTitle || next.goal.title,
        summary: desiredSummary || next.goal.summary,
        updatedAt: now,
      };
    }
  }

  if (cleaned) {
    // 延后/非阻塞决策在普通轮次和续接轮次都可能出现（例如“继续执行，音频仍后补”）
    for (const decision of extractDeferredDecisions(cleaned)) {
      addDecision(next, { ...decision, updatedAt: now });
    }
    if (!continuation && /直接执行|直接开干|无需确认|已确认|你定/.test(cleaned)) {
      addDecision(next, {
        kind: 'execution_authorization',
        topic: '执行方式',
        text: '已确认直接执行',
        status: 'confirmed',
        keywords: ['直接执行', '已确认'],
        updatedAt: now,
      });
    }
  }

  if (Array.isArray(attachments)) {
    for (const att of attachments) {
      if (!att || typeof att !== 'object') continue;
      const rawPath = String(att.path || '').trim();
      if (!rawPath) continue;
      addMaterial(next, {
        kind: cleanText(att.kind || guessMaterialKind('attachment', rawPath), 32),
        fileName: cleanText(att.name || path.basename(rawPath), 120),
        path: cleanText(rawPath, 400),
        source: 'attachment',
        at: now,
      });
    }
  }

  if (cleaned) {
    // 显式推翻延后音频决策：如“音频不用后补了，直接生成”
    if (/(?:音频|配音|声音).{0,12}(?:不用后补|无需后补|不用延后|照常生成|正常生成|直接生成|现在生成|必须生成)/.test(cleaned)) {
      addDecision(next, {
        kind: 'decision',
        topic: '音频',
        text: cleanText((/(?:音频|配音|声音)[^，。；\n]{0,24}/.exec(cleaned) || ['音频按当前要求生成'])[0], 120),
        status: 'confirmed',
        keywords: ['音频', '配音', 'audio'],
        updatedAt: now,
      });
    }
  }

  next.updatedAt = now;
  return boundState(next);
}

function recordAuthorization(state, { permissionMode = '', at = Date.now() } = {}) {
  const next = cloneState(state);
  const mode = normalizePermissionMode(permissionMode);
  if (!mode) return next;
  next.authorization = {
    permissionMode: mode,
    // 明确标记：该字段仅作上下文记录，绝不作为放宽运行时权限的依据
    memoryCannotEscalate: true,
    updatedAt: nowIso(at),
  };
  next.updatedAt = nowIso(at);
  return boundState(next);
}

function ensureBoard(state, boardId, at = '') {
  const id = normalizeBoardId(boardId);
  if (!state.canvas || typeof state.canvas !== 'object') {
    state.canvas = { lastBoardId: '', boards: {}, updatedAt: '' };
  }
  if (!state.canvas.boards || typeof state.canvas.boards !== 'object') {
    state.canvas.boards = {};
  }
  const existing = state.canvas.boards[id];
  if (existing && typeof existing === 'object') {
    if (!Array.isArray(existing.nodes)) existing.nodes = [];
    if (!Array.isArray(existing.edges)) existing.edges = [];
    return existing;
  }
  const board = { boardId: id, title: '', nodes: [], edges: [], updatedAt: at };
  state.canvas.boards[id] = board;
  return board;
}

function upsertCanvasNode(board, rawNode, at = '') {
  const node = normalizeCanvasNode(rawNode, board.nodes.length);
  if (!node) return null;
  if (at) node.updatedAt = at;
  let idx = node.id ? board.nodes.findIndex((n) => n.id === node.id) : -1;
  if (idx < 0 && node.title) {
    idx = board.nodes.findIndex((n) => String(n.title || '').trim() === node.title);
  }
  if (idx >= 0) {
    const prev = board.nodes[idx];
    board.nodes[idx] = {
      ...prev,
      ...node,
      ...(node.id ? {} : { id: prev.id || node.id }),
      ...(node.prompt ? { prompt: node.prompt } : (prev.prompt ? { prompt: prev.prompt } : {})),
      ...(node.type ? { type: node.type } : (prev.type ? { type: prev.type } : {})),
    };
    return board.nodes[idx];
  }
  board.nodes.push(node);
  if (board.nodes.length > LIMITS.nodesPerBoard) {
    board.nodes = board.nodes.slice(-LIMITS.nodesPerBoard);
  }
  return node;
}

function recordPlan(state, { title = '', steps = [], at = Date.now() } = {}) {
  const next = cloneState(state);
  const normSteps = normalizePlanSteps(steps);
  if (normSteps.length === 0) return next;
  const signature = computePlanSignature(normSteps);
  const now = nowIso(at);
  const sameAsExisting = signature && next.plan.signature === signature;
  const prevSteps = sameAsExisting && Array.isArray(next.plan.steps) ? next.plan.steps : [];
  const mergedSteps = normSteps.map((step) => {
    const old = prevSteps.find((p) => p.title === step.title);
    return old && old.status ? { ...step, status: old.status } : step;
  });
  const signatures = Array.from(new Set([
    ...(Array.isArray(next.plan.signatures) ? next.plan.signatures : []),
    signature,
  ].filter(Boolean))).slice(-LIMITS.planSignatures);
  next.plan = {
    title: cleanText(title, LIMITS.planTitle) || next.plan.title || '执行计划',
    steps: mergedSteps,
    signature,
    signatures,
    updatedAt: now,
  };
  next.updatedAt = now;
  return boundState(next);
}

function recordCanvasFromTool(state, { toolName = '', args = {}, data = {}, at = Date.now() } = {}) {
  const now = nowIso(at);
  const a = asObject(args);
  const d = asObject(data);
  const boardIdFromArgs = a.boardId || d.boardId || '';
  const boardId = normalizeBoardId(boardIdFromArgs || state.canvas.lastBoardId || 'default-board');

  if (toolName === 'infinite_list_boards_and_nodes') {
    const active = asObject(d.activeBoard);
    if (active.id || active.boardId || Array.isArray(active.nodes)) {
      const activeId = normalizeBoardId(active.id || active.boardId || boardId);
      const board = ensureBoard(state, activeId, now);
      if (active.title) board.title = cleanText(active.title, 80);
      for (const rawNode of (Array.isArray(active.nodes) ? active.nodes : []).slice(-LIMITS.nodesPerBoard)) {
        const nested = asObject(rawNode.data);
        const node = upsertCanvasNode(board, {
          id: rawNode.id,
          type: rawNode.type,
          title: nested.title || rawNode.title || rawNode.id,
          prompt: nested.prompt || rawNode.prompt || '',
          status: nested.status || rawNode.status || '',
        }, now);
        if (!node) continue;
      }
      board.updatedAt = now;
      state.canvas.lastBoardId = activeId;
      state.canvas.updatedAt = now;
    }
    return;
  }

  if (toolName === 'infinite_add_node') {
    const board = ensureBoard(state, boardId, now);
    const nested = asObject(a.node);
    const nestedData = asObject(nested.data);
    const title = cleanText(
      a.title || nestedData.title || nested.title || d.title || asObject(d.node).title || '',
      LIMITS.nodeTitle,
    );
    const type = cleanText(
      a.nodeType || a.type || nested.type || d.type || asObject(d.node).type || '',
      32,
    );
    const prompt = cleanText(a.prompt || nestedData.prompt || nested.prompt || '', LIMITS.nodePrompt);
    const nodeId = cleanText(d.nodeId || asObject(d.node).id || a.nodeId || nested.id || '', 80);
    if (title || nodeId) {
      const saved = upsertCanvasNode(board, {
        id: nodeId,
        type: type || 'image',
        title: title || nodeId,
        prompt,
      }, now);
      if (saved?.id && d.nodeId) saved.id = cleanText(d.nodeId, 80);
    }
    if (d.boardTitle && !board.title) board.title = cleanText(d.boardTitle, 80);
    board.updatedAt = now;
    state.canvas.lastBoardId = boardId;
    state.canvas.updatedAt = now;
    return;
  }

  if (toolName === 'infinite_update_node') {
    const board = ensureBoard(state, boardId, now);
    const patch = asObject(a.patch);
    const patchData = asObject(patch.data);
    const nodeId = cleanText(a.nodeId || d.nodeId || '', 80);
    const title = cleanText(patch.title || patchData.title || a.title || d.title || '', LIMITS.nodeTitle);
    const prompt = cleanText(patch.prompt || patchData.prompt || a.prompt || d.prompt || '', LIMITS.nodePrompt);
    const type = cleanText(patch.type || patchData.type || d.type || '', 32);
    const existing = nodeId ? board.nodes.find((n) => n.id === nodeId) : null;
    if (existing || nodeId) {
      upsertCanvasNode(board, {
        id: nodeId,
        title: title || existing?.title || nodeId,
        prompt: prompt || existing?.prompt || '',
        type: type || existing?.type || '',
        status: d.status || existing?.status || '',
      }, now);
      board.updatedAt = now;
      state.canvas.lastBoardId = boardId;
      state.canvas.updatedAt = now;
    }
    return;
  }

  if (toolName === 'infinite_delete_node') {
    const targetBoardId = boardId;
    const board = state.canvas.boards[targetBoardId];
    const nodeId = cleanText(a.nodeId || d.deletedNodeId || '', 80);
    if (board && nodeId) {
      board.nodes = board.nodes.filter((n) => n.id !== nodeId);
      board.edges = board.edges.filter((e) => e.source !== nodeId && e.target !== nodeId);
      board.updatedAt = now;
      state.canvas.updatedAt = now;
    }
    return;
  }

  if (toolName === 'infinite_connect_nodes') {
    const board = ensureBoard(state, boardId, now);
    const source = cleanText(a.sourceNodeId || d.sourceNodeId || '', 80);
    const target = cleanText(a.targetNodeId || d.targetNodeId || '', 80);
    if (source && target) {
      const exists = board.edges.some((e) => e.source === source && e.target === target);
      if (!exists) {
        board.edges.push({ source, target });
        if (board.edges.length > LIMITS.edgesPerBoard) board.edges = board.edges.slice(-LIMITS.edgesPerBoard);
      }
      board.updatedAt = now;
      state.canvas.lastBoardId = boardId;
      state.canvas.updatedAt = now;
    }
    return;
  }

  if (toolName === 'infinite_build_storyboard') {
    const board = ensureBoard(state, boardId, now);
    if (d.boardTitle || a.boardTitle) board.title = cleanText(d.boardTitle || a.boardTitle, 80);
    if (a.resetBoard === true || a.resetBoard === 'true') {
      board.nodes = [];
      board.edges = [];
    }
    const cards = Array.isArray(a.cards) ? a.cards : [];
    const createdIds = Array.isArray(d.createdNodeIds) ? d.createdNodeIds : [];
    cards.forEach((card, idx) => {
      const c = asObject(card);
      const cardData = asObject(c.data);
      upsertCanvasNode(board, {
        id: c.id || createdIds[idx] || '',
        type: c.type || c.kind || cardData.type || 'image',
        title: c.title || cardData.title || c.prompt || `节点 ${idx + 1}`,
        prompt: c.prompt || cardData.prompt || '',
      }, now);
    });
    // 若工具返回了完整画布摘要，同时做一次真实节点同步
    const boardSummary = asObject(d.board);
    if (Array.isArray(boardSummary.nodes) && boardSummary.nodes.length > 0) {
      for (const rawNode of boardSummary.nodes) {
        const rn = asObject(rawNode);
        const nodeData = asObject(rn.data);
        upsertCanvasNode(board, {
          id: rn.id,
          type: rn.type,
          title: nodeData.title || rn.title || rn.id,
          prompt: nodeData.prompt || '',
        }, now);
      }
    }
    board.updatedAt = now;
    state.canvas.lastBoardId = boardId;
    state.canvas.updatedAt = now;
    return;
  }

  if (toolName === 'infinite_create_board' || toolName === 'infinite_rename_board' || toolName === 'infinite_switch_board' || toolName === 'infinite_organize_board') {
    const targetBoardId = normalizeBoardId(d.boardId || d.board?.id || a.boardId || boardId);
    const board = ensureBoard(state, targetBoardId, now);
    const nextTitle = cleanText(d.title || d.boardTitle || d.board?.title || a.title || '', 80);
    if (nextTitle) board.title = nextTitle;
    if (Array.isArray(d.board?.nodes) && d.board.nodes.length > 0) {
      for (const rawNode of d.board.nodes.slice(-LIMITS.nodesPerBoard)) {
        const rn = asObject(rawNode);
        const nodeData = asObject(rn.data);
        upsertCanvasNode(board, {
          id: rn.id,
          type: rn.type,
          title: nodeData.title || rn.title || rn.id,
          prompt: nodeData.prompt || '',
          status: nodeData.status || rn.status || '',
        }, now);
      }
    }
    board.updatedAt = now;
    state.canvas.lastBoardId = targetBoardId;
    state.canvas.updatedAt = now;
    return;
  }

  if (toolName === 'infinite_auto_layout' || toolName === 'infinite_generate_node' || toolName === 'infinite_read_node_result') {
    const board = state.canvas.boards[boardId];
    if (board) {
      const nodeId = cleanText(a.nodeId || d.nodeId || '', 80);
      const node = nodeId ? board.nodes.find((n) => n.id === nodeId) : null;
      if (node) {
        const status = cleanText(d.status || d.nodeStatus || '', 24);
        if (status) node.status = status;
        const resultUrl = d.videoPath || d.imagePath || d.audioPath || d.outputPath || '';
        if (resultUrl) node.resultFile = cleanText(String(resultUrl), 200);
        node.updatedAt = now;
        board.updatedAt = now;
        state.canvas.updatedAt = now;
      }
    }
  }
}

function collectMaterialsFromTool(state, { toolName = '', data = {}, mediaArtifact = null, fileArtifact = null, attachedImages = [], args = {}, at = Date.now() } = {}) {
  const now = nowIso(at);
  const d = asObject(data);
  const pushPath = (rawPath, kindHint = '') => {
    if (!rawPath || typeof rawPath !== 'string') return;
    if (/^data:/i.test(rawPath)) return;
    addMaterial(state, {
      kind: cleanText(kindHint || guessMaterialKind(toolName, rawPath), 32),
      fileName: cleanText(path.basename(rawPath.replace(/[?#].*$/, '')), 120),
      path: cleanText(rawPath, 400),
      source: toolName,
      at: now,
    });
  };
  const pushItem = (item, kindHint = '') => {
    if (!item) return;
    if (typeof item === 'string') {
      pushPath(item, kindHint);
      return;
    }
    const o = asObject(item);
    const p = o.path || o.filePath || o.url || o.imagePath || o.videoPath || o.audioPath || '';
    if (p && typeof p === 'string') {
      const mat = normalizeMaterial({
        kind: o.kind || o.type || kindHint || guessMaterialKind(toolName, p),
        fileName: o.fileName || o.name || path.basename(p.replace(/[?#].*$/, '')),
        path: p,
        source: toolName,
        title: o.title || o.label || '',
        at: now,
      }, state.materials.length);
      if (mat) addMaterial(state, mat);
    }
  };

  const media = asObject(mediaArtifact);
  (Array.isArray(media.images) ? media.images : []).forEach((i) => pushItem(i, 'image'));
  (Array.isArray(media.files) ? media.files : []).forEach((i) => pushItem(i));
  ['mp4Path', 'pngPath', 'audioPath', 'videoPath', 'finalVideoPath', 'coverPath'].forEach((key) => {
    if (media[key]) pushPath(String(media[key]), guessMaterialKind(toolName, `${key} ${media[key]}`));
  });

  const file = asObject(fileArtifact);
  if (file.filePath || file.path) {
    pushItem({
      kind: file.kind || 'document',
      fileName: file.fileName || file.name,
      path: file.filePath || file.path,
      title: file.title,
    });
  }

  (Array.isArray(attachedImages) ? attachedImages : []).forEach((img) => {
    if (typeof img === 'string' && !/^data:/i.test(img) && img.length <= 400) pushItem(img, 'image');
  });

  // 读取资料类工具返回的真实文件/图片索引
  ['files', 'images', 'videos', 'screenshots'].forEach((key) => {
    (Array.isArray(d[key]) ? d[key] : []).forEach((item) => pushItem(item, key === 'images' || key === 'screenshots' ? 'image' : (key === 'videos' ? 'video' : '')));
  });
  ['filePath', 'outputPath', 'mp4Path', 'pngPath', 'imagePath', 'videoPath', 'audioPath', 'url'].forEach((key) => {
    if (typeof d[key] === 'string') pushPath(d[key], guessMaterialKind(toolName, `${key} ${d[key]}`));
  });

  // 外部上下文读取：若只有标题与 URL 没有文件，则记录来源链接索引
  if (toolName === 'read_external_context' && d.url && !state.materials.some((m) => m.path === d.url)) {
    addMaterial(state, {
      kind: cleanText(d.kind || 'reference', 32),
      fileName: cleanText(d.title || d.url, 120),
      path: cleanText(String(d.url), 400),
      source: toolName,
      title: cleanText(d.title || '', 120),
      at: now,
    });
  }

  // 计划确认 / 问答参数引用的素材文件路径（不记录 dataUrl）
  const a = asObject(args);
  ['filePath', 'fileName', 'imagePath', 'audioPath', 'videoPath'].forEach((key) => {
    if (typeof a[key] === 'string' && /^[a-zA-Z]:[\\/]|^\//.test(a[key])) {
      pushPath(a[key], '');
    }
  });
}

function applyToolResult(state, input = {}) {
  const next = cloneState(state);
  const toolName = cleanText(input.toolName, 80);
  if (!toolName) return next;
  const args = asObject(input.args);
  const data = asObject(input.data);
  const now = nowIso(input.at);
  const ok = input.ok !== false && data.ok !== false;

  next.toolLog.push({
    toolName,
    status: ok ? (input.guardSkipped ? 'skipped' : 'done') : 'error',
    summary: cleanText(input.summary || '', LIMITS.toolSummary),
    at: now,
  });
  if (next.toolLog.length > LIMITS.toolLog) next.toolLog = next.toolLog.slice(-LIMITS.toolLog);

  // 阶段 Checkpoint：记录最近阶段与独立远程任务句柄，暂停/续接时不丢任务
  const remoteRefs = [];
  const collectRemote = (obj, boardId = args.boardId, nodeId = args.nodeId) => { const o = asObject(obj); if (o.remoteTask) remoteRefs.push({ ...asObject(o.remoteTask), boardId: o.remoteTask.boardId || boardId, nodeId: o.remoteTask.nodeId || nodeId }); if (o.taskId || o.jobId) remoteRefs.push({ taskId: o.taskId || o.jobId, kind: o.kind || '', boardId, nodeId: o.nodeId || nodeId, status: o.status || '' }); };
  collectRemote(data); if (Array.isArray(data.remoteTasks)) data.remoteTasks.forEach((item) => collectRemote(item)); if (data.node) collectRemote(data.node);
  next.checkpoint = normalizeCheckpoint({ ...next.checkpoint, phase: toolName === 'publish_plan_steps' ? 'plan' : 'tool', toolName, toolSummary: cleanText(input.summary || '', LIMITS.toolSummary), remoteTasks: [...(next.checkpoint?.remoteTasks || []), ...remoteRefs], updatedAt: now });

  if (!ok || input.guardSkipped) {
    next.updatedAt = now;
    return boundState(next);
  }

  if (toolName === 'publish_plan_steps') {
    const rawSteps = Array.isArray(input.planSteps) && input.planSteps.length > 0
      ? input.planSteps
      : args.steps;
    const planTitle = cleanText(input.planTitle || args.title || '', 120);
    if (Array.isArray(rawSteps) && rawSteps.length > 0) {
      next.plan = recordPlan(next, { title: planTitle, steps: rawSteps, at: input.at }).plan;
      next.updatedAt = now;
    }
    return boundState(next);
  }

  if (toolName === 'present_production_plan') {
    // 真实计划卡结果：只在批准/反馈时记录决策，不改写已立项步骤
    if (data.approved === true) {
      addDecision(next, {
        kind: 'plan_approval',
        topic: '拍摄计划',
        text: cleanText(`创作者已批准计划${data.planTitle ? `《${data.planTitle}》` : ''}`, 120),
        status: 'confirmed',
        keywords: [],
        updatedAt: now,
      });
    } else if (data.feedback) {
      addDecision(next, {
        kind: 'plan_feedback',
        topic: '拍摄计划反馈',
        text: cleanText(`创作者修改意见：${data.feedback}`, 160),
        status: 'confirmed',
        keywords: [],
        updatedAt: now,
      });
    }
    next.updatedAt = now;
    return boundState(next);
  }

  if (toolName === 'ask_user_choices') {
    const rec = asObject(input.interactionRecord);
    const response = asObject(rec.response);
    const card = asObject(rec.card);
    const questions = Array.isArray(card.questions) ? card.questions : [];
    const answers = asObject(response.answers);
    const answerText = cleanText(
      response.freeText
      || response.customText
      || (Array.isArray(response.selectedLabels) ? response.selectedLabels.join('、') : '')
      || Object.values(answers).map((v) => (Array.isArray(v) ? v.join('、') : String(v || ''))).filter(Boolean).join('；')
      || '',
      160,
    );
    const questionText = cleanText(
      questions.map((q) => (typeof q === 'string' ? q : (q?.question || q?.title || ''))).filter(Boolean).join('；'),
      180,
    );
    if (questionText && answerText && !input.guardSkipped) {
      addDecision(next, {
        kind: 'clarification_answer',
        topic: cleanText(questionText, 40),
        text: cleanText(`${questionText} → ${answerText}`, 200),
        status: 'confirmed',
        keywords: normalKeywordsForQuestion(questionText),
        updatedAt: now,
      });
    }
    next.updatedAt = now;
    return boundState(next);
  }

  if (/^infinite_/i.test(toolName)) {
    recordCanvasFromTool(next, { toolName, args, data, at: input.at });
  }

  recordUnifiedUpgradeTool(next, {
    toolName,
    args,
    data,
    summary: input.summary || '',
    at: input.at,
  });

  advancePlanStepsFromTool(next, {
    toolName,
    args,
    data,
    summary: input.summary || '',
  });

  collectMaterialsFromTool(next, {
    toolName,
    data,
    mediaArtifact: input.mediaArtifact || null,
    fileArtifact: input.fileArtifact || null,
    attachedImages: input.attachedImages || [],
    args,
    at: input.at,
  });

  next.updatedAt = now;
  return boundState(next);
}

const UNIFIED_UPGRADE_TOOL_PATTERNS = [
  /^zaowu_live_artifact_/i,
  /^zaowu_timeline_/i,
  /^zaowu_director_grid9_previs$/i,
  /^zaowu_character_turnaround_lock$/i,
  /^zaowu_external_handoff_/i,
  /^zaowu_brand_kit_/i,
  /^zaowu_skill_/i,
];

function isUnifiedUpgradeTool(toolName) {
  return UNIFIED_UPGRADE_TOOL_PATTERNS.some((re) => re.test(String(toolName || '')));
}

function recordUnifiedUpgradeTool(state, { toolName = '', args = {}, data = {}, summary = '', at = Date.now() } = {}) {
  if (!isUnifiedUpgradeTool(toolName)) return;
  const now = nowIso(at);
  const a = asObject(args);
  const d = asObject(data);

  if (/^zaowu_live_artifact_/i.test(toolName) || /^zaowu_brand_kit_/i.test(toolName)) {
    const art = asObject(d.artifact);
    const artId = cleanText(art.id || d.artifactId || a.artifactId || '', 80);
    const artTitle = cleanText(art.title || d.title || a.title || summary || toolName, 120);
    const artPath = cleanText(art.htmlPath || d.htmlPath || d.filePath || d.outputPath || (artId ? `artifact:${artId}` : ''), 400);
    if (artPath) {
      addMaterial(state, {
        kind: /^zaowu_brand_kit_/i.test(toolName) ? 'brand_kit' : 'design_artifact',
        fileName: artTitle || artId || toolName,
        path: artPath,
        source: toolName,
        title: artTitle,
        at: now,
      });
    }
    return;
  }

  if (toolName === 'zaowu_director_grid9_previs' || toolName === 'zaowu_character_turnaround_lock') {
    const label = cleanText(
      d.title || a.characterName || a.sceneTitle || a.title || summary || toolName,
      120,
    );
    const refPath = cleanText(
      d.specPath || d.previsPath || d.outputPath || d.imagePath || `previs:${d.id || d.previsId || d.characterId || toolName}`,
      400,
    );
    addMaterial(state, {
      kind: toolName === 'zaowu_character_turnaround_lock' ? 'character_lock' : 'previs_grid9',
      fileName: label,
      path: refPath,
      source: toolName,
      title: label,
      at: now,
    });
    return;
  }

  if (/^zaowu_timeline_/i.test(toolName)) {
    const tlPath = cleanText(d.outputPath || d.filePath || d.exportPath || `timeline:${a.projectId || d.projectId || 'default'}`, 400);
    addMaterial(state, {
      kind: 'timeline',
      fileName: cleanText(summary || toolName, 120),
      path: tlPath,
      source: toolName,
      title: cleanText(d.action || a.action || toolName, 80),
      at: now,
    });
    return;
  }

  if (/^zaowu_external_handoff_/i.test(toolName)) {
    const hf = asObject(d.handoff);
    const hfId = cleanText(hf.id || d.handoffId || a.handoffId || '', 80);
    const assetPath = cleanText(d.assetPath || hf.watchDir || (hfId ? `handoff:${hfId}` : ''), 400);
    if (assetPath) {
      addMaterial(state, {
        kind: 'external_handoff',
        fileName: cleanText(hf.label || d.target || hfId || toolName, 120),
        path: assetPath,
        source: toolName,
        title: cleanText(summary || toolName, 120),
        at: now,
      });
    }
    return;
  }

  if (/^zaowu_skill_/i.test(toolName)) {
    const skill = asObject(d.skill);
    const skillName = cleanText(skill.name || skill.id || a.skillId || '', 80);
    if (skillName) {
      addDecision(state, {
        kind: 'skill_selected',
        topic: '垂直导演技能',
        text: cleanText(`已启用垂直技能：${skillName}`, 120),
        status: 'confirmed',
        keywords: [skillName],
        updatedAt: now,
      });
    }
  }
}

const TOOL_STEP_KEYWORDS = [
  [/infinite_build_storyboard|infinite_add_node|infinite_organize_board|infinite_auto_layout/i, /(分镜|建板|画布|排版|卡片|storyboard|canvas)/i],
  [/zaowu_character_turnaround_lock/i, /(角色|三视图|锁角|人设|character|turnaround)/i],
  [/zaowu_director_grid9_previs/i, /(九宫格|9宫格|预演|构图|previs|grid)/i],
  [/infinite_generate_node|generate_media/i, /(生图|生视频|出图|出片|渲染|生成画面|media|video|image)/i],
  [/zaowu_live_artifact_|zaowu_brand_kit_/i, /(设计|原型|海报|品牌|token|design|artifact|brand)/i],
  [/zaowu_timeline_|compose/i, /(时间线|剪辑|精剪|成片|导出|合成|timeline|export|compose)/i],
  [/zaowu_external_handoff_/i, /(接力|回流|handoff)/i],
];

function advancePlanStepsFromTool(state, { toolName = '', args = {}, data = {}, summary = '' } = {}) {
  const steps = Array.isArray(state.plan?.steps) ? state.plan.steps : [];
  if (steps.length === 0) return;

  const a = asObject(args);
  const d = asObject(data);
  const explicitIdx = Number.isInteger(a.stepIndex)
    ? a.stepIndex
    : (Number.isInteger(d.stepIndex) ? d.stepIndex : -1);
  if (explicitIdx >= 0 && explicitIdx < steps.length) {
    steps[explicitIdx].status = 'done';
    return;
  }
  const explicitId = cleanText(a.stepId || d.stepId || '', 60);
  if (explicitId) {
    const hit = steps.find((s) => s.id === explicitId);
    if (hit) {
      hit.status = 'done';
      return;
    }
  }

  const matchedRule = TOOL_STEP_KEYWORDS.find(([toolRe]) => toolRe.test(toolName));
  if (!matchedRule) return;
  const [, stepRe] = matchedRule;
  const target = steps.find((s) => s.status !== 'done' && stepRe.test(String(s.title || '')));
  if (target) {
    target.status = 'done';
  } else if (summary) {
    const bySummary = steps.find((s) => s.status !== 'done' && String(summary).includes(String(s.title || '')));
    if (bySummary) bySummary.status = 'done';
  }
}

function normalKeywordsForQuestion(questionText) {
  const out = normalizeKeywords([], '', questionText);
  return out.slice(0, 8);
}

/* ---------------------------------------------------------------------------
 * 会话摘要（供 session-store 轻量引用，避免会话 meta 膨胀）
 * ------------------------------------------------------------------------- */

function summarizeExecutionState(raw) {
  const state = normalizeExecutionState(raw);
  const boards = Object.values(asObject(state.canvas.boards));
  const nodeCount = boards.reduce((sum, b) => sum + (Array.isArray(b?.nodes) ? b.nodes.length : 0), 0);
  return {
    version: STATE_VERSION,
    updatedAt: cleanText(state.updatedAt, 40),
    goalTitle: cleanText(state.goal?.title || '', 80),
    planTitle: cleanText(state.plan?.title || '', 80),
    planStepCount: clampInt(state.plan?.steps?.length, LIMITS.planSteps),
    decisionCount: clampInt(state.decisions?.length, LIMITS.decisions),
    nonBlockingDecisionCount: clampInt(state.decisions.filter(isNonBlockingDecision).length, LIMITS.decisions),
    nodeCount: clampInt(nodeCount, LIMITS.nodesPerBoard * LIMITS.boards),
    materialCount: clampInt(state.materials?.length, LIMITS.materials),
  };
}

function normalizeExecutionStateSnapshot(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return null;
  const hasSummaryFields = 'goalTitle' in val || 'planTitle' in val || 'decisionCount' in val
    || 'nodeCount' in val || 'materialCount' in val || 'planStepCount' in val;
  const hasFullFields = 'goal' in val || 'plan' in val || 'canvas' in val || 'decisions' in val
    || 'materials' in val || 'toolLog' in val || 'authorization' in val;
  if (!hasSummaryFields && !hasFullFields) return null;
  if (hasFullFields && !hasSummaryFields) return summarizeExecutionState(val);
  return {
    version: STATE_VERSION,
    updatedAt: cleanText(val.updatedAt || '', 40),
    goalTitle: cleanText(val.goalTitle || val.goal?.title || '', 80),
    planTitle: cleanText(val.planTitle || val.plan?.title || '', 80),
    planStepCount: clampInt(val.planStepCount ?? val.plan?.steps?.length, LIMITS.planSteps),
    decisionCount: clampInt(val.decisionCount ?? val.decisions?.length, LIMITS.decisions),
    nonBlockingDecisionCount: clampInt(
      val.nonBlockingDecisionCount
      ?? (Array.isArray(val.decisions) ? val.decisions.filter(isNonBlockingDecision).length : 0),
      LIMITS.decisions,
    ),
    nodeCount: clampInt(
      val.nodeCount
      ?? Object.values(asObject(val.canvas?.boards)).reduce((sum, b) => sum + (Array.isArray(b?.nodes) ? b.nodes.length : 0), 0),
      LIMITS.nodesPerBoard * LIMITS.boards,
    ),
    materialCount: clampInt(val.materialCount ?? val.materials?.length, LIMITS.materials),
  };
}

module.exports = {
  STATE_VERSION,
  STATE_DIR_NAME,
  MAX_STATE_BYTES,
  LIMITS,
  createEmptyState,
  normalizeExecutionState,
  normalizePermissionMode,
  normalizePlanSteps,
  computePlanSignature,
  normalizeDecision,
  isNonBlockingDecision,
  hasMeaningfulState,
  resolveExecutionStatePath,
  loadExecutionState,
  loadExecutionStateSync,
  saveExecutionState,
  applyUserTurn,
  recordAuthorization,
  recordPlan,
  recordCheckpoint,
  normalizeCheckpoint,
  applyToolResult,
  summarizeExecutionState,
  normalizeExecutionStateSnapshot,
};
