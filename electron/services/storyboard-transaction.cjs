'use strict';
/**
 * 无限画布故事板原子事务服务（Storyboard Transaction）。
 *
 * 职责边界：
 * - 纯函数校验与构建：批量建板前先在内存中完成全部卡片/连线引用校验，
 *   任一引用非法即整批拒绝（抛错），绝不产生半成品落盘；
 * - 防碰撞分列排版与自动串联算法（供 buildStoryboard / autoLayout / addNode 共用）；
 * - 批次幂等账本：按 batchId 持久化内容指纹与结果到画布文件（_storyboardLedger），
 *   跨进程重启后同 batchId + 同内容直接重放，同 batchId + 不同内容冲突拒绝；
 * - 乐观锁：写入前校验 expectedRevision 与画布当前 revision，冲突拒绝覆盖。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { deepClone } = require('../../shared/command-transaction.cjs');
const { normalizeVideoCardDirectorFields } = require('../../shared/director-video-prompt.cjs');

const STORYBOARD_LEDGER_FIELD = '_storyboardLedger';
const STORYBOARD_TX_SCHEMA_VERSION = 1;
const MAX_BATCH_ID_LENGTH = 200;

const INFINITE_DEFAULT_TITLES = {
  text: '文本脚本',
  image: '分镜画面',
  video: '动态视频',
  audio: '配音音频',
  character: '人物形象',
  stage3d: '3D 导演机位台',
  compose: '合成成片',
  note: '创作便签',
  infImageGen: '视觉抽卡对比',
  infVideoGen: '动态视频片',
  infStage3d: '3D 导演机位台',
  infRefImage: '参考画面',
  infNote: '创作灵感便签',
};

const INFINITE_CARD_DIRECT_FIELDS = [
  'title', 'prompt', 'ratio', 'durationSec', 'duration', 'cameraMove',
  'shotSize', 'scenePrompt', 'moodPrompt', 'actionBeats', 'audioPrompt',
  'fps', 'seed', 'negativePrompt', 'customParams',
  'roleName', 'content', 'voice', 'imagePath', 'videoPath', 'audioPath',
  'mode', 'resolution', 'route', 'model', 'modelProviderId',
  'generateAudio', 'audioMode', 'badgeText', 'status',
];

function createTxError(message, code = 'STORYBOARD_TX_ERROR', extra = {}) {
  const err = new Error(message);
  err.code = code;
  if (extra && typeof extra === 'object') Object.assign(err, extra);
  return err;
}

function normalizeInfiniteKind(rawType) {
  if (rawType === 'infNote') return 'note';
  if (rawType === 'infRefImage' || rawType === 'infImageGen') return 'image';
  if (rawType === 'infStage3d') return 'stage3d';
  if (rawType === 'infVideoGen') return 'video';
  if (['text', 'image', 'video', 'audio', 'character', 'stage3d', 'compose', 'note'].includes(rawType)) {
    return rawType;
  }
  return 'image';
}

function getInfiniteCardSize(kind, ratio = '16:9') {
  if (kind === 'text') return { w: 260, h: 184 + 36 };
  if (kind === 'audio') return { w: 280, h: 86 + 36 };
  if (kind === 'note') return { w: 230, h: 136 + 36 };
  if (ratio === '9:16') return { w: 170, h: 302 + 36 };
  if (ratio === '1:1') return { w: 210, h: 210 + 36 };
  return { w: 300, h: 170 + 36 };
}

const INFINITE_LANE_X = {
  text: 80,
  note: 80,
  character: 440,
  stage3d: 440,
  image: 820,
  video: 1220,
  audio: 1620,
  compose: 1620,
};

const LAYOUT_COL_GAP = 80;
const LAYOUT_ROW_GAP = 48;
const LAYOUT_MIN_GAP = 40;
const LAYOUT_START_X = 80;
const LAYOUT_START_Y = 80;
const LAYOUT_MAX_ROWS_PER_COL = 3;

function boxesCollideWithGap(ax, ay, aw, ah, bx, by, bw, bh, gap = LAYOUT_MIN_GAP) {
  const overlapX = ax < bx + bw + gap && ax + aw + gap > bx;
  const overlapY = ay < by + bh + gap && ay + ah + gap > by;
  return overlapX && overlapY;
}

function nextBoardNodePosition(nodes, explicitPos, nodeType = 'image', ratio = '16:9') {
  const list = Array.isArray(nodes) ? nodes : [];
  const normKind = normalizeInfiniteKind(nodeType);
  const newSize = getInfiniteCardSize(normKind, ratio);

  const rects = list
    .map((n) => {
      const nx = Number(n?.position?.x);
      const ny = Number(n?.position?.y);
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) return null;
      const existSize = getInfiniteCardSize(normalizeInfiniteKind(n.type), n?.data?.ratio || '16:9');
      return { x: nx, y: ny, w: existSize.w, h: existSize.h };
    })
    .filter(Boolean);

  const collides = (x, y) => rects.some((r) => (
    boxesCollideWithGap(x, y, newSize.w, newSize.h, r.x, r.y, r.w, r.h, LAYOUT_MIN_GAP)
  ));

  if (explicitPos && Number.isFinite(Number(explicitPos.x)) && Number.isFinite(Number(explicitPos.y))) {
    const px = Number(explicitPos.x);
    const py = Number(explicitPos.y);
    if (!collides(px, py)) {
      return { x: Math.round(px), y: Math.round(py) };
    }
  }

  const baseLaneX = INFINITE_LANE_X[normKind] ?? 820;
  const colStride = Math.max(newSize.w, 300) + LAYOUT_COL_GAP;

  // 先尝试基础列及其向右展开的网格列（每列最多 3 个节点时优先自动扩列）
  for (let colOffset = 0; colOffset < 12; colOffset++) {
    const colX = baseLaneX + colOffset * colStride;
    const sameColRects = rects.filter((r) => r.x < colX + newSize.w + LAYOUT_MIN_GAP && r.x + r.w + LAYOUT_MIN_GAP > colX);

    if (sameColRects.length >= LAYOUT_MAX_ROWS_PER_COL) {
      continue;
    }

    // 优先在当前列中寻找不重叠的行位（最多 3 个槽位）
    let candidateY = LAYOUT_START_Y;
    for (let slot = 0; slot < LAYOUT_MAX_ROWS_PER_COL; slot++) {
      if (!collides(colX, candidateY)) {
        return { x: Math.round(colX), y: Math.round(candidateY) };
      }
      const blockerBottom = sameColRects.reduce((mx, r) => (
        boxesCollideWithGap(colX, candidateY, newSize.w, newSize.h, r.x, r.y, r.w, r.h, LAYOUT_MIN_GAP)
          ? Math.max(mx, r.y + r.h)
          : mx
      ), candidateY + newSize.h);
      candidateY = blockerBottom + LAYOUT_ROW_GAP;
    }
  }

  // 兜底：从所有现有卡片最右侧再留足间距开辟新列，数学保证绝对 0 重叠
  const maxRight = rects.reduce((mx, r) => Math.max(mx, r.x + r.w), LAYOUT_START_X - LAYOUT_COL_GAP);
  const safeX = Math.round(maxRight + LAYOUT_COL_GAP);
  return { x: safeX, y: LAYOUT_START_Y };
}

function splitIntoBalancedCols(items, maxRows = LAYOUT_MAX_ROWS_PER_COL) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const cols = [];
  for (let i = 0; i < items.length; i += maxRows) {
    cols.push(items.slice(i, i + maxRows));
  }
  return cols;
}

/**
 * 纯函数：按创作阶段分列排版故事板节点，数学保证任意两张卡片 BoundingBox 0 重叠。
 * 列 0：text / note
 * 列 1：character / stage3d
 * 列 2+：image / video（每列最多 3 行，溢出自动扩列；两者并存时分列清晰对齐）
 * 末列：audio / compose（每列最多 3 行，溢出自动扩列）
 */
function computeStoryboardAutoLayout(nodes, _edges = []) {
  const list = Array.isArray(nodes) ? nodes : [];
  if (list.length === 0) return [];

  const stageText = [];
  const stageRole = [];
  const stageImage = [];
  const stageVideo = [];
  const stageAudio = [];
  const stageCompose = [];

  for (const n of list) {
    if (!n) continue;
    const kind = normalizeInfiniteKind(n.type);
    if (kind === 'text' || kind === 'note') stageText.push(n);
    else if (kind === 'character' || kind === 'stage3d') stageRole.push(n);
    else if (kind === 'image') stageImage.push(n);
    else if (kind === 'video') stageVideo.push(n);
    else if (kind === 'audio') stageAudio.push(n);
    else if (kind === 'compose') stageCompose.push(n);
    else stageImage.push(n);
  }

  const columns = [
    ...splitIntoBalancedCols(stageText, LAYOUT_MAX_ROWS_PER_COL),
    ...splitIntoBalancedCols(stageRole, LAYOUT_MAX_ROWS_PER_COL),
    ...splitIntoBalancedCols(stageImage, LAYOUT_MAX_ROWS_PER_COL),
    ...splitIntoBalancedCols(stageVideo, LAYOUT_MAX_ROWS_PER_COL),
  ];

  const finalStageCombined = [...stageAudio, ...stageCompose];
  if (finalStageCombined.length <= LAYOUT_MAX_ROWS_PER_COL) {
    if (finalStageCombined.length > 0) columns.push(finalStageCombined);
  } else {
    columns.push(...splitIntoBalancedCols(stageAudio, LAYOUT_MAX_ROWS_PER_COL));
    columns.push(...splitIntoBalancedCols(stageCompose, LAYOUT_MAX_ROWS_PER_COL));
  }

  const posById = new Map();
  let curX = LAYOUT_START_X;
  for (const col of columns) {
    if (!col || col.length === 0) continue;
    let curY = LAYOUT_START_Y;
    let maxColW = 0;
    for (const n of col) {
      const kind = normalizeInfiniteKind(n.type);
      const sz = getInfiniteCardSize(kind, n?.data?.ratio || '16:9');
      posById.set(n.id, { x: Math.round(curX), y: Math.round(curY) });
      curY += sz.h + LAYOUT_ROW_GAP;
      if (sz.w > maxColW) maxColW = sz.w;
    }
    curX += maxColW + LAYOUT_COL_GAP;
  }

  return list.map((n) => (
    n && posById.has(n.id)
      ? { ...n, position: posById.get(n.id) }
      : n
  ));
}

function sanitizeCardId(rawId, fallbackId) {
  const cleaned = String(rawId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || fallbackId;
}

function buildStageFallbackEdges(nodes = []) {
  const textNodes = [];
  const roleNodes = [];
  const imageNodes = [];
  const videoNodes = [];
  const audioNodes = [];
  const composeNodes = [];

  for (const n of nodes) {
    const k = normalizeInfiniteKind(n.type);
    if (k === 'text' || k === 'note') textNodes.push(n);
    else if (k === 'character' || k === 'stage3d') roleNodes.push(n);
    else if (k === 'image') imageNodes.push(n);
    else if (k === 'video') videoNodes.push(n);
    else if (k === 'audio') audioNodes.push(n);
    else if (k === 'compose') composeNodes.push(n);
  }

  const pairs = [];
  const addPair = (src, tgt, label) => {
    if (!src || !tgt || src.id === tgt.id) return;
    pairs.push({ source: src.id, target: tgt.id, label });
  };

  // 脚本/便签 -> 人物/3D（无则直连分镜图，再无则直连视频）
  const afterText = roleNodes.length > 0 ? roleNodes : (imageNodes.length > 0 ? imageNodes : videoNodes);
  for (const tn of textNodes) {
    for (const dst of afterText) {
      addPair(tn, dst, roleNodes.length > 0 ? '脚本设定' : '分镜参考');
    }
  }

  // 人物/3D -> 分镜图（无则直连视频）
  const afterRole = imageNodes.length > 0 ? imageNodes : videoNodes;
  for (const rn of roleNodes) {
    for (const dst of afterRole) {
      addPair(rn, dst, '形象与机位参考');
    }
  }

  // 分镜图 -> 视频
  if (imageNodes.length > 0 && videoNodes.length > 0) {
    if (imageNodes.length === videoNodes.length) {
      for (let i = 0; i < imageNodes.length; i++) {
        addPair(imageNodes[i], videoNodes[i], '分镜转视频');
      }
    } else if (imageNodes.length === 1) {
      for (const vn of videoNodes) {
        addPair(imageNodes[0], vn, '主图转视频');
      }
    } else {
      for (let i = 0; i < videoNodes.length; i++) {
        const src = imageNodes[Math.min(i, imageNodes.length - 1)];
        addPair(src, videoNodes[i], '分镜转视频');
      }
    }
  }

  // 视频/分镜图 + 配音 -> 合成成片
  if (composeNodes.length > 0) {
    const visualSources = videoNodes.length > 0 ? videoNodes : imageNodes;
    for (const cn of composeNodes) {
      for (const vs of visualSources) {
        addPair(vs, cn, '镜头汇入成片');
      }
      for (const an of audioNodes) {
        addPair(an, cn, '配音汇入成片');
      }
    }
  }

  return pairs;
}

/* ------------------------------ 幂等 / 乐观锁 ------------------------------ */

function normalizeBatchId(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw createTxError('batchId 无效：必须为字符串', 'INVALID_BATCH_ID');
  }
  const id = String(raw).trim();
  if (!id) return '';
  if (id.length > MAX_BATCH_ID_LENGTH) {
    throw createTxError(`batchId 过长（最多 ${MAX_BATCH_ID_LENGTH} 字符）`, 'INVALID_BATCH_ID');
  }
  return id;
}

function normalizeExpectedRevision(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const text = typeof raw === 'number' ? String(raw) : String(raw).trim();
  if (!/^\d+$/.test(text)) {
    throw createTxError(`expectedRevision 无效：必须为非负整数，收到 ${String(raw)}`, 'INVALID_EXPECTED_REVISION');
  }
  const num = Number(text);
  if (!Number.isSafeInteger(num) || num < 0) {
    throw createTxError(`expectedRevision 无效：必须为非负整数，收到 ${String(raw)}`, 'INVALID_EXPECTED_REVISION');
  }
  return num;
}

function getBoardRevision(board) {
  const raw = board && typeof board === 'object' ? board.revision : undefined;
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? Math.floor(num) : 0;
}

function assertExpectedRevision(board, expectedRevision) {
  if (expectedRevision === null) return;
  const current = getBoardRevision(board);
  if (current !== expectedRevision) {
    throw createTxError(
      `画布版本冲突：expectedRevision=${expectedRevision} 与当前 revision=${current} 不一致，拒绝覆盖`,
      'REVISION_CONFLICT',
      { expectedRevision, currentRevision: current },
    );
  }
}

function getLedger(board) {
  const raw = board && typeof board === 'object' ? board[STORYBOARD_LEDGER_FIELD] : undefined;
  if (!Array.isArray(raw)) return [];
  return raw.filter((rec) => (
    rec
    && typeof rec === 'object'
    && typeof rec.batchId === 'string'
    && rec.batchId
    && typeof rec.fingerprint === 'string'
    && rec.fingerprint
  ));
}

function findLedgerRecord(board, batchId) {
  if (!batchId) return null;
  const list = getLedger(board);
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i].batchId === batchId) return list[i];
  }
  return null;
}

const MAX_STORYBOARD_LEDGER_RECORDS = 50;

function withAppendedLedgerRecord(board, record) {
  const ledger = getLedger(board).map((rec) => deepClone(rec));
  ledger.push(deepClone(record));
  const bounded = ledger.length > MAX_STORYBOARD_LEDGER_RECORDS
    ? ledger.slice(-MAX_STORYBOARD_LEDGER_RECORDS)
    : ledger;
  return { ...board, [STORYBOARD_LEDGER_FIELD]: bounded };
}

/* ------------------------------ 稳定指纹 ------------------------------ */

function canonicalizeForFingerprint(value, seen = new Set()) {
  if (value === null) return null;
  const t = typeof value;
  if (t === 'string' || t === 'boolean') return value;
  if (t === 'number') return Number.isFinite(value) ? value : null;
  if (t === 'bigint') return String(value);
  if (t === 'undefined' || t === 'function' || t === 'symbol') return undefined;
  if (t === 'object') {
    if (value instanceof Date) return value.toISOString();
    if (seen.has(value)) throw new Error('数据存在循环引用');
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        return value.map((item) => {
          const cleaned = canonicalizeForFingerprint(item, seen);
          return cleaned === undefined ? null : cleaned;
        });
      }
      const out = {};
      const keys = Object.keys(value).sort();
      for (const key of keys) {
        const cleaned = canonicalizeForFingerprint(value[key], seen);
        if (cleaned !== undefined) out[key] = cleaned;
      }
      return out;
    } finally {
      seen.delete(value);
    }
  }
  return String(value);
}

function stableStringify(value) {
  return JSON.stringify(canonicalizeForFingerprint(value));
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

function computeBuildFingerprint({ boardId, boardTitle, resetBoard, projectId, cards, connections }) {
  const payload = {
    schema: STORYBOARD_TX_SCHEMA_VERSION,
    action: 'buildStoryboard',
    boardId,
    boardTitle,
    resetBoard,
    projectId,
    cards: cards.map((c) => ({ id: c.rawIdStr, type: c.type, data: c.data })),
    connections: connections.map((c) => ({ source: c.source, target: c.target, label: c.label })),
  };
  try {
    return sha256Hex(stableStringify(payload));
  } catch (err) {
    throw createTxError(
      `故事板构建被拒绝：卡片或连线参数无法序列化（${err && err.message ? err.message : String(err)}）`,
      'INVALID_STORYBOARD_INPUT',
    );
  }
}

function computeAutoLayoutFingerprint(boardId) {
  return sha256Hex(stableStringify({
    schema: STORYBOARD_TX_SCHEMA_VERSION,
    action: 'autoLayout',
    boardId,
  }));
}

/* ------------------------------ 输入规范化 ------------------------------ */

function normalizeBuildCard(rawCard, idx) {
  if (!rawCard || typeof rawCard !== 'object' || Array.isArray(rawCard)) {
    throw createTxError(`故事板构建被拒绝：cards[${idx}] 必须为对象`, 'INVALID_STORYBOARD_INPUT');
  }
  const rawType = rawCard.type || rawCard.kind || 'image';
  const normType = normalizeInfiniteKind(rawType);
  const nested = rawCard.data && typeof rawCard.data === 'object' && !Array.isArray(rawCard.data)
    ? rawCard.data
    : {};
  const mergedFields = {};
  for (const [k, v] of Object.entries(nested)) {
    if (v !== undefined) mergedFields[k] = deepClone(v);
  }
  for (const fn of INFINITE_CARD_DIRECT_FIELDS) {
    if (rawCard[fn] !== undefined) mergedFields[fn] = deepClone(rawCard[fn]);
  }
  if (mergedFields.ratio === undefined || !String(mergedFields.ratio || '').trim()) {
    mergedFields.ratio = '16:9';
  }
  if (!mergedFields.title) {
    mergedFields.title = `${INFINITE_DEFAULT_TITLES[normType] || '创作节点'} ${idx + 1}`;
  }
  const finalFields = normType === 'video'
    ? normalizeVideoCardDirectorFields(mergedFields)
    : mergedFields;
  const rawIdStr = String(rawCard.id || '').trim();
  return {
    rawIdStr,
    fallbackId: `${normType}_${idx + 1}`,
    type: normType,
    data: finalFields,
  };
}

function normalizeBuildInput(payload = {}, cleanBoardId = 'default-board') {
  const boardTitle = String(payload.boardTitle || '').trim();
  const resetBoard = Boolean(payload.resetBoard);
  const projectId = String(payload.projectId || '').trim();
  if (projectId && !projectId.replace(/[^a-zA-Z0-9_-]/g, '')) {
    throw createTxError('故事板构建被拒绝：projectId 无效', 'INVALID_PROJECT_ID');
  }

  const cardsRaw = payload.cards;
  if (cardsRaw !== undefined && cardsRaw !== null && !Array.isArray(cardsRaw)) {
    throw createTxError('故事板构建被拒绝：cards 必须为数组', 'INVALID_STORYBOARD_INPUT');
  }
  const cards = (Array.isArray(cardsRaw) ? cardsRaw : []).map((rawCard, idx) => normalizeBuildCard(rawCard, idx));

  const seenExplicitIds = new Map();
  for (let i = 0; i < cards.length; i += 1) {
    const card = cards[i];
    if (!card.rawIdStr) continue;
    const sanitized = sanitizeCardId(card.rawIdStr, card.fallbackId);
    if (seenExplicitIds.has(sanitized)) {
      throw createTxError(
        `故事板构建被拒绝：cards 中存在重复卡片 ID「${sanitized}」`,
        'INVALID_STORYBOARD_INPUT',
      );
    }
    seenExplicitIds.set(sanitized, i);
  }

  const connectionsRaw = payload.connections;
  if (connectionsRaw !== undefined && connectionsRaw !== null && !Array.isArray(connectionsRaw)) {
    throw createTxError('故事板构建被拒绝：connections 必须为数组', 'INVALID_STORYBOARD_INPUT');
  }
  const connections = (Array.isArray(connectionsRaw) ? connectionsRaw : []).map((conn, idx) => {
    if (!conn || typeof conn !== 'object' || Array.isArray(conn)) {
      throw createTxError(`故事板构建被拒绝：connections[${idx}] 必须为对象`, 'INVALID_STORYBOARD_INPUT');
    }
    const source = String(conn.source ?? conn.sourceNodeId ?? conn.from ?? '').trim();
    const target = String(conn.target ?? conn.targetNodeId ?? conn.to ?? '').trim();
    if (!source || !target) {
      throw createTxError(`故事板构建被拒绝：connections[${idx}] 缺少有效的 source/target 引用`, 'INVALID_STORYBOARD_INPUT');
    }
    const label = conn.label === undefined || conn.label === null ? '' : String(conn.label);
    return { source, target, label };
  });

  const fingerprint = computeBuildFingerprint({
    boardId: cleanBoardId,
    boardTitle,
    resetBoard,
    projectId,
    cards,
    connections,
  });

  return {
    boardTitle,
    resetBoard,
    projectId,
    cards,
    connections,
    fingerprint,
  };
}

/* ------------------------------ 纯内存计划构建 ------------------------------ */

function applyBuildPlan(board, input) {
  const nextBoard = deepClone(board && typeof board === 'object' ? board : {});
  if (input.boardTitle) {
    if (nextBoard.titleLocked === true && String(nextBoard.title || '').trim() !== input.boardTitle) {
      throw createTxError(
        `画布「${nextBoard.title || nextBoard.id || ''}」标题已由创作者手动锁定，禁止 Agent 覆盖`,
        'BOARD_TITLE_LOCKED',
      );
    }
    nextBoard.title = input.boardTitle;
  }
  if (input.projectId && !nextBoard.projectId) nextBoard.projectId = input.projectId;

  const baseNodes = input.resetBoard ? [] : (Array.isArray(nextBoard.nodes) ? nextBoard.nodes : []);
  const existingNodes = baseNodes.slice();
  const existingById = new Map(existingNodes.map((n) => [n.id, n]));
  const usedIds = new Set(existingNodes.map((n) => n.id));
  const aliasToId = new Map();
  const createdNodeIds = [];

  for (const card of input.cards) {
    const normType = card.type;
    const mergedFields = card.data;
    const rawIdStr = card.rawIdStr;
    let nodeId = sanitizeCardId(rawIdStr, card.fallbackId);

    if (!input.resetBoard && rawIdStr && existingById.has(nodeId)) {
      const prev = existingById.get(nodeId);
      const updated = {
        ...prev,
        type: normType,
        data: {
          ...(prev.data || {}),
          ...mergedFields,
          status: mergedFields.status || prev.data?.status || 'idle',
        },
      };
      existingById.set(nodeId, updated);
      const posIdx = existingNodes.findIndex((n) => n.id === nodeId);
      if (posIdx >= 0) existingNodes[posIdx] = updated;
      aliasToId.set(rawIdStr, nodeId);
      aliasToId.set(nodeId, nodeId);
      createdNodeIds.push(nodeId);
      continue;
    }

    let dedupId = nodeId;
    let suffix = 2;
    while (usedIds.has(dedupId)) {
      dedupId = `${nodeId}_${suffix++}`;
    }
    usedIds.add(dedupId);
    if (rawIdStr) {
      if (!aliasToId.has(rawIdStr)) aliasToId.set(rawIdStr, dedupId);
      if (nodeId && !aliasToId.has(nodeId)) aliasToId.set(nodeId, dedupId);
    }
    aliasToId.set(dedupId, dedupId);

    const newNode = {
      id: dedupId,
      type: normType,
      position: { x: LAYOUT_START_X, y: LAYOUT_START_Y },
      data: {
        ...mergedFields,
        status: mergedFields.status || 'idle',
      },
    };
    existingNodes.push(newNode);
    existingById.set(dedupId, newNode);
    createdNodeIds.push(dedupId);
  }

  nextBoard.nodes = existingNodes;
  const validNodeIds = new Set(existingNodes.map((n) => n.id));
  const baseEdges = input.resetBoard ? [] : (Array.isArray(nextBoard.edges) ? nextBoard.edges : []);
  const existingEdges = baseEdges.map((e) => deepClone(e));

  const resolveEndpoint = (raw) => {
    const key = String(raw ?? '').trim();
    if (!key) return '';
    if (aliasToId.has(key)) return aliasToId.get(key);
    const sanitized = sanitizeCardId(key, '');
    if (sanitized && aliasToId.has(sanitized)) return aliasToId.get(sanitized);
    if (validNodeIds.has(key)) return key;
    return '';
  };

  const errors = [];
  const plannedPairs = [];
  if (input.connections.length > 0) {
    for (let i = 0; i < input.connections.length; i += 1) {
      const conn = input.connections[i];
      const src = resolveEndpoint(conn.source);
      const tgt = resolveEndpoint(conn.target);
      const missing = [];
      if (!src) missing.push(`source「${conn.source}」`);
      if (!tgt) missing.push(`target「${conn.target}」`);
      if (missing.length > 0) {
        errors.push(`connections[${i}] 引用了不存在的节点：${missing.join('、')}`);
        continue;
      }
      if (src === tgt) {
        errors.push(`connections[${i}] 非法自连：${src} -> ${src}`);
        continue;
      }
      plannedPairs.push({ source: src, target: tgt, label: String(conn.label || '') });
    }
  } else {
    const autoPairs = buildStageFallbackEdges(existingNodes);
    for (let i = 0; i < autoPairs.length; i += 1) {
      const p = autoPairs[i];
      const src = resolveEndpoint(p.source);
      const tgt = resolveEndpoint(p.target);
      if (!src || !tgt || src === tgt) {
        errors.push(`自动连线[${i}] 生成了非法引用：${p.source} -> ${p.target}`);
        continue;
      }
      plannedPairs.push({ source: src, target: tgt, label: String(p.label || '') });
    }
  }

  if (errors.length > 0) {
    throw createTxError(
      `故事板构建被拒绝（整批未写入）：${errors.join('；')}`,
      'INVALID_REFERENCE',
      { errors },
    );
  }

  const edgePairSet = new Set(existingEdges.map((e) => `${e.source}::${e.target}`));
  const edgeIdSet = new Set(existingEdges.map((e) => String(e.id || '')));
  const createdEdges = [];
  for (const pair of plannedPairs) {
    const pairKey = `${pair.source}::${pair.target}`;
    if (edgePairSet.has(pairKey)) continue;
    edgePairSet.add(pairKey);
    const baseEdgeId = `ie_${pair.source}_${pair.target}_${createdEdges.length + 1}`;
    let edgeId = baseEdgeId;
    let suffix = 2;
    while (edgeIdSet.has(edgeId)) {
      edgeId = `${baseEdgeId}_${suffix++}`;
    }
    edgeIdSet.add(edgeId);
    const edge = {
      id: edgeId,
      source: pair.source,
      target: pair.target,
      label: String(pair.label || ''),
    };
    existingEdges.push(edge);
    createdEdges.push(edge);
  }

  nextBoard.nodes = computeStoryboardAutoLayout(existingNodes, existingEdges);
  nextBoard.edges = existingEdges;
  return {
    board: nextBoard,
    createdNodeIds,
    createdEdges,
  };
}

/* ------------------------------ 落盘事务执行 ------------------------------ */

function resolveBoardId(repo, rawBoardId) {
  const raw = rawBoardId || 'default-board';
  if (repo && typeof repo.safeBoardId === 'function') return repo.safeBoardId(raw);
  return String(raw)
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64) || 'default-board';
}

function boardFileExists(boardsDir, cleanBoardId) {
  try {
    return fs.existsSync(path.join(boardsDir, `${cleanBoardId}.board.json`));
  } catch {
    return false;
  }
}

function createBlankBoardForNewStoryboard(repo, cleanBoardId, boardTitle = '') {
  let base = null;
  if (repo && typeof repo.createDefaultBoard === 'function') {
    base = repo.createDefaultBoard(cleanBoardId, boardTitle || '');
  } else {
    base = {
      id: cleanBoardId,
      title: boardTitle || '主视觉创作无限画布',
      updatedAt: new Date().toISOString(),
      linkedSopId: '',
      linkedNodeId: '',
      linkedNodeTitle: '',
      voiceCast: [],
      audioMode: 'tts_override',
      nodes: [],
      edges: [],
    };
  }
  const blank = deepClone(base);
  blank.id = cleanBoardId;
  if (boardTitle && String(boardTitle).trim()) blank.title = String(boardTitle).trim();
  blank.nodes = [];
  blank.edges = [];
  return blank;
}

function createDefaultBoardInMemory(repo, cleanBoardId) {
  if (repo && typeof repo.createDefaultBoard === 'function') {
    return deepClone(repo.createDefaultBoard(cleanBoardId, ''));
  }
  return {
    id: cleanBoardId,
    title: '主视觉创作无限画布',
    updatedAt: new Date().toISOString(),
    linkedSopId: '',
    linkedNodeId: '',
    linkedNodeTitle: '',
    voiceCast: [],
    audioMode: 'tts_override',
    nodes: [],
    edges: [],
  };
}

function executeBuildStoryboardTransaction({ boardsDir, boardId = 'default-board', repo, payload = {} } = {}) {
  if (!repo || typeof repo.loadBoard !== 'function' || typeof repo.saveBoard !== 'function') {
    throw new Error('缺少 infiniteBoardRepo，无法执行故事板事务');
  }
  const cleanBoardId = resolveBoardId(repo, boardId);
  const batchId = normalizeBatchId(payload.batchId);
  const expectedRevision = normalizeExpectedRevision(payload.expectedRevision);
  const input = normalizeBuildInput(payload, cleanBoardId);

  const existed = boardFileExists(boardsDir, cleanBoardId);
  const board = existed
    ? repo.loadBoard(boardsDir, cleanBoardId)
    : createBlankBoardForNewStoryboard(repo, cleanBoardId, input.boardTitle);

  if (batchId) {
    const existingRecord = findLedgerRecord(board, batchId);
    if (existingRecord) {
      if (existingRecord.action === 'buildStoryboard' && existingRecord.fingerprint === input.fingerprint) {
        return {
          ok: true,
          boardId: board.id || cleanBoardId,
          board,
          batchId,
          fingerprint: input.fingerprint,
          expectedRevision,
          revision: getBoardRevision(board),
          idempotentReplay: true,
          createdNodeIds: Array.isArray(existingRecord.createdNodeIds) ? deepClone(existingRecord.createdNodeIds) : [],
          createdEdges: Array.isArray(existingRecord.createdEdges) ? deepClone(existingRecord.createdEdges) : [],
          projectId: input.projectId,
        };
      }
      throw createTxError(
        `批次冲突：batchId「${batchId}」已提交过不同内容，拒绝重复执行`,
        'BATCH_CONFLICT',
        { batchId, existingAction: existingRecord.action || '' },
      );
    }
  }

  assertExpectedRevision(board, expectedRevision);

  const plan = applyBuildPlan(board, input);
  let nextBoard = plan.board;
  if (batchId) {
    nextBoard = withAppendedLedgerRecord(nextBoard, {
      batchId,
      action: 'buildStoryboard',
      fingerprint: input.fingerprint,
      baseRevision: getBoardRevision(board),
      createdAt: new Date().toISOString(),
      createdNodeIds: deepClone(plan.createdNodeIds),
      createdEdges: deepClone(plan.createdEdges),
      nodeCount: nextBoard.nodes.length,
      edgeCount: nextBoard.edges.length,
    });
  }
  const saved = repo.saveBoard(boardsDir, nextBoard);
  return {
    ok: true,
    boardId: saved.id,
    board: saved,
    batchId,
    fingerprint: input.fingerprint,
    expectedRevision,
    revision: getBoardRevision(saved),
    idempotentReplay: false,
    createdNodeIds: plan.createdNodeIds,
    createdEdges: plan.createdEdges,
    projectId: input.projectId,
  };
}

function executeAutoLayoutTransaction({ boardsDir, boardId = 'default-board', repo, payload = {} } = {}) {
  if (!repo || typeof repo.loadBoard !== 'function' || typeof repo.saveBoard !== 'function') {
    throw new Error('缺少 infiniteBoardRepo，无法执行自动排版事务');
  }
  const cleanBoardId = resolveBoardId(repo, boardId);
  const batchId = normalizeBatchId(payload.batchId);
  const expectedRevision = normalizeExpectedRevision(payload.expectedRevision);
  const fingerprint = computeAutoLayoutFingerprint(cleanBoardId);

  const existed = boardFileExists(boardsDir, cleanBoardId);
  const board = existed
    ? repo.loadBoard(boardsDir, cleanBoardId)
    : createDefaultBoardInMemory(repo, cleanBoardId);

  if (batchId) {
    const existingRecord = findLedgerRecord(board, batchId);
    if (existingRecord) {
      if (existingRecord.action === 'autoLayout' && existingRecord.fingerprint === fingerprint) {
        return {
          ok: true,
          boardId: board.id || cleanBoardId,
          board,
          batchId,
          fingerprint,
          expectedRevision,
          revision: getBoardRevision(board),
          idempotentReplay: true,
          nodeCount: Array.isArray(board.nodes) ? board.nodes.length : 0,
        };
      }
      throw createTxError(
        `批次冲突：batchId「${batchId}」已提交过不同内容，拒绝重复执行`,
        'BATCH_CONFLICT',
        { batchId, existingAction: existingRecord.action || '' },
      );
    }
  }

  assertExpectedRevision(board, expectedRevision);

  const next = deepClone(board);
  const nodes = Array.isArray(next.nodes) ? next.nodes : [];
  next.nodes = computeStoryboardAutoLayout(nodes, next.edges || []);
  if (!Array.isArray(next.edges)) next.edges = [];

  let nextBoard = next;
  if (batchId) {
    nextBoard = withAppendedLedgerRecord(next, {
      batchId,
      action: 'autoLayout',
      fingerprint,
      baseRevision: getBoardRevision(board),
      createdAt: new Date().toISOString(),
      nodeCount: next.nodes.length,
    });
  }
  const saved = repo.saveBoard(boardsDir, nextBoard);
  return {
    ok: true,
    boardId: saved.id,
    board: saved,
    batchId,
    fingerprint,
    expectedRevision,
    revision: getBoardRevision(saved),
    idempotentReplay: false,
    nodeCount: Array.isArray(saved.nodes) ? saved.nodes.length : 0,
  };
}

module.exports = {
  INFINITE_LANE_X,
  normalizeInfiniteKind,
  getInfiniteCardSize,
  nextBoardNodePosition,
  computeStoryboardAutoLayout,
  executeBuildStoryboardTransaction,
  executeAutoLayoutTransaction,
};
