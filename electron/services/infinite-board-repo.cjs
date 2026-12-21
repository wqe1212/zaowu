'use strict';
/**
 * AIGC 无限画布工程文件仓库（M4.1 起启用，存放在 userData/infinite-boards/）。
 * 支持自由创建画板、保存节点摆位/连线、3D 机位配置快照与版本对比结果。
 *
 * 性能说明（v6 模块三）：
 * - 主进程 IPC 走 *Async 版本，内部全部使用 fs.promises + 原子 rename，热路径零同步 IO；
 * - 旧的同步 API 作为单测/历史调用方兼容层保留，统一标注 [legacy-sync]。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const {
  DEFAULT_AUDIO_MODE,
  normalizeAudioMode,
  normalizeVoiceCast,
} = require('../../shared/voice-cast.cjs');

function safeBoardId(raw) {
  return String(raw || 'default-board')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64) || 'default-board';
}

function createDefaultBoard(boardId = 'default-board', title = '', locale = 'zh-CN') {
  const en = /^en(-|$)/i.test(String(locale || ''));
  const defaultTitle = en ? 'Main visual board' : '主视觉创作无限画布';
  return {
    id: safeBoardId(boardId),
    title: title || defaultTitle,
    updatedAt: new Date().toISOString(),
    linkedSopId: '',
    linkedNodeId: '',
    linkedNodeTitle: '',
    voiceCast: [],
    audioMode: DEFAULT_AUDIO_MODE,
    nodes: [
      {
        id: 'inf_note_1',
        type: 'infNote',
        position: { x: 60, y: 110 },
        data: {
          title: en ? 'Creative direction' : '创作灵感与基调',
          content: en
            ? 'Natural, cinematic texture. Skip heavy filters. Keep the everyday detail and catchlight.'
            : '自然真实电影质感，避免夸张滤镜，突出生活细节与眼神光。',
          color: '#EEF4FF',
        },
      },
      {
        id: 'inf_3d_1',
        type: 'infStage3d',
        position: { x: 460, y: 80 },
        data: {
          title: en ? '3D camera stage' : '3D 导演机位台',
          shotType: en ? 'Medium close-up · Eye level' : '中近景 · 平视',
          focalMm: 35,
          cameraMove: en ? 'Slow dolly in' : '缓慢前推（Dolly In）',
          subjectPose: en ? 'Seated · hands slightly low' : '坐姿 · 手持物品略低头',
          note: en
            ? 'Drag the mannequin in real time and export wireframe reference frames.'
            : 'M4.3 接入 Three.js 实时拖拉人偶与导出线框参考帧',
        },
      },
      {
        id: 'inf_gen_1',
        type: 'infImageGen',
        position: { x: 960, y: 110 },
        data: {
          title: en ? 'Visual variants (2)' : '视觉抽卡对比（2 版）',
          prompt: en
            ? 'Warm kitchen window light, real film grain, natural movement'
            : '温暖厨房窗边光线，真实胶片颗粒感，人物自然动作',
          variants: [],
          selectedVariantIndex: 0,
        },
      },
    ],
    edges: [
      { id: 'ie_note_gen', source: 'inf_note_1', target: 'inf_gen_1', label: en ? 'Style prompt' : '风格提示词' },
      { id: 'ie_3d_gen', source: 'inf_3d_1', target: 'inf_gen_1', label: en ? 'Camera & framing reference' : '机位与构图参考' },
    ],
  };
}

function normalizeBoardMeta(board) {
  const raw = board && typeof board === 'object' ? board : {};
  return {
    ...raw,
    voiceCast: normalizeVoiceCast(raw.voiceCast),
    audioMode: normalizeAudioMode(raw.audioMode),
  };
}

function normalizeBoardForSave(board) {
  const cleanId = safeBoardId(board?.id || 'default-board');
  return {
    ...normalizeBoardMeta(board),
    id: cleanId,
    title: String(board?.title || '未命名视觉画布'),
    updatedAt: new Date().toISOString(),
    nodes: Array.isArray(board?.nodes) ? board.nodes : [],
    edges: Array.isArray(board?.edges) ? board.edges : [],
  };
}

function normalizePersistedRevision(raw) {
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? Math.floor(num) : 0;
}

/**
 * 合并持久化元信息：
 * - revision 单调递增（旧画布文件无 revision 视为 0），供乐观锁 expectedRevision 校验；
 * - _storyboardLedger 为故事板批处理幂等账本，UI 轻量保存（仅回传 id/title/nodes/edges）时
 *   自动沿用磁盘已有账本，避免跨重启幂等记录被旧版保存链路抹掉。
 */
function mergePersistedBoardMeta(next, incomingBoard, existingBoard) {
  const incomingHasLedger = Boolean(
    incomingBoard
    && Object.prototype.hasOwnProperty.call(incomingBoard, '_storyboardLedger')
    && Array.isArray(incomingBoard._storyboardLedger),
  );
  if (incomingHasLedger) {
    next._storyboardLedger = incomingBoard._storyboardLedger;
  } else if (existingBoard && Array.isArray(existingBoard._storyboardLedger)) {
    next._storyboardLedger = existingBoard._storyboardLedger;
  }
  next.revision = Math.max(
    normalizePersistedRevision(existingBoard && existingBoard.revision),
    normalizePersistedRevision(incomingBoard && incomingBoard.revision),
  ) + 1;
  return next;
}

async function readExistingBoardFileAsync(filePath) {
  try {
    return JSON.parse(await fsp.readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function readExistingBoardFileSync(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')); // [legacy-sync] 兼容层
  } catch {
    return null;
  }
}

function toBoardSummary(parsed) {
  const meta = normalizeBoardMeta(parsed);
  return {
    id: meta.id,
    title: meta.title || meta.id,
    updatedAt: meta.updatedAt || '',
    nodeCount: Array.isArray(meta.nodes) ? meta.nodes.length : 0,
    linkedNodeTitle: meta.linkedNodeTitle || '',
    voiceCastCount: meta.voiceCast.length,
    audioMode: meta.audioMode,
  };
}

/* ------------------------------- 异步主路径 ------------------------------- */

async function listBoardsAsync(boardsDir, locale = 'zh-CN') {
  await fsp.mkdir(boardsDir, { recursive: true });
  const files = (await fsp.readdir(boardsDir)).filter((f) => f.endsWith('.board.json'));
  const items = [];
  for (const f of files) {
    try {
      const parsed = JSON.parse(await fsp.readFile(path.join(boardsDir, f), 'utf8'));
      if (parsed && parsed.id) items.push(toBoardSummary(parsed));
    } catch {}
  }
  if (items.length === 0) {
    const def = await saveBoardAsync(boardsDir, createDefaultBoard('default-board', '', locale));
    items.push(toBoardSummary(def));
  }
  return items.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

async function loadBoardAsync(boardsDir, boardId, fallbackTitle = '', locale = 'zh-CN') {
  await fsp.mkdir(boardsDir, { recursive: true });
  const cleanId = safeBoardId(boardId);
  const filePath = path.join(boardsDir, `${cleanId}.board.json`);
  try {
    const parsed = JSON.parse(await fsp.readFile(filePath, 'utf8'));
    if (parsed && Array.isArray(parsed.nodes) && Array.isArray(parsed.edges)) {
      return normalizeBoardMeta(parsed);
    }
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return saveBoardAsync(boardsDir, createDefaultBoard(cleanId, fallbackTitle, locale));
    }
  }
  try { await fsp.rename(filePath, `${filePath}.corrupt-${Date.now()}`); } catch {}
  return saveBoardAsync(boardsDir, createDefaultBoard(cleanId, fallbackTitle, locale));
}

async function saveBoardAsync(boardsDir, board) {
  await fsp.mkdir(boardsDir, { recursive: true });
  const next = normalizeBoardForSave(board);
  const dest = path.join(boardsDir, `${next.id}.board.json`);
  const existingBoard = await readExistingBoardFileAsync(dest);
  mergePersistedBoardMeta(next, board, existingBoard);
  const tmp = `${dest}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  const payload = JSON.stringify(next); // 紧凑 JSON，去掉缩进冗余
  await fsp.writeFile(tmp, payload, 'utf8');
  try {
    await fsp.rename(tmp, dest);
  } catch {
    await fsp.copyFile(tmp, dest);
    try { await fsp.unlink(tmp); } catch {}
  }
  return next;
}

async function renameBoardAsync(boardsDir, boardId, newTitle) {
  await fsp.mkdir(boardsDir, { recursive: true });
  const cleanId = safeBoardId(boardId);
  const existing = await loadBoardAsync(boardsDir, cleanId);
  const nextTitle = String(newTitle || '').trim() || '未命名视觉画布';
  const saved = await saveBoardAsync(boardsDir, { ...existing, title: nextTitle });
  return {
    ok: true,
    board: saved,
    boards: await listBoardsAsync(boardsDir),
  };
}

async function deleteBoardAsync(boardsDir, boardId) {
  await fsp.mkdir(boardsDir, { recursive: true });
  const cleanId = safeBoardId(boardId);
  const filePath = path.join(boardsDir, `${cleanId}.board.json`);
  let existed = false;
  try {
    await fsp.access(filePath);
    existed = true;
  } catch {}
  if (existed) {
    try { await fsp.unlink(filePath); } catch {}
  }
  const boards = await listBoardsAsync(boardsDir);
  const fallbackId = boards[0]?.id || 'default-board';
  const nextBoard = await loadBoardAsync(boardsDir, fallbackId);
  return {
    ok: true,
    deletedId: cleanId,
    existed,
    boards: await listBoardsAsync(boardsDir),
    nextBoard,
  };
}

/* ------------------------- 同步兼容层（单测/旧调用方） ------------------------- */

function listBoards(boardsDir, locale = 'zh-CN') {
  fs.mkdirSync(boardsDir, { recursive: true }); // [legacy-sync] 兼容层
  const files = fs.readdirSync(boardsDir).filter((f) => f.endsWith('.board.json')); // [legacy-sync]
  const items = [];
  for (const f of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(boardsDir, f), 'utf8')); // [legacy-sync]
      if (parsed && parsed.id) items.push(toBoardSummary(parsed));
    } catch {}
  }
  if (items.length === 0) {
    const def = saveBoard(boardsDir, createDefaultBoard('default-board', '', locale));
    items.push(toBoardSummary(def));
  }
  return items.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

function loadBoard(boardsDir, boardId, fallbackTitle = '') {
  fs.mkdirSync(boardsDir, { recursive: true }); // [legacy-sync] 兼容层
  const cleanId = safeBoardId(boardId);
  const filePath = path.join(boardsDir, `${cleanId}.board.json`);
  if (!fs.existsSync(filePath)) { // [legacy-sync]
    return saveBoard(boardsDir, createDefaultBoard(cleanId, fallbackTitle || '主视觉创作无限画布'));
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')); // [legacy-sync]
    if (parsed && Array.isArray(parsed.nodes) && Array.isArray(parsed.edges)) {
      return normalizeBoardMeta(parsed);
    }
  } catch {}
  try { fs.renameSync(filePath, `${filePath}.corrupt-${Date.now()}`); } catch {} // [legacy-sync]
  return saveBoard(boardsDir, createDefaultBoard(cleanId, fallbackTitle || '主视觉创作无限画布'));
}

function saveBoard(boardsDir, board) {
  fs.mkdirSync(boardsDir, { recursive: true }); // [legacy-sync] 兼容层
  const next = normalizeBoardForSave(board);
  const dest = path.join(boardsDir, `${next.id}.board.json`);
  const existingBoard = readExistingBoardFileSync(dest);
  mergePersistedBoardMeta(next, board, existingBoard);
  const tmp = `${dest}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next), 'utf8'); // [legacy-sync]
  try {
    fs.renameSync(tmp, dest); // [legacy-sync]
  } catch {
    fs.copyFileSync(tmp, dest); // [legacy-sync]
    try { fs.unlinkSync(tmp); } catch {} // [legacy-sync]
  }
  return next;
}

function renameBoard(boardsDir, boardId, newTitle) {
  fs.mkdirSync(boardsDir, { recursive: true }); // [legacy-sync]
  const cleanId = safeBoardId(boardId);
  const existing = loadBoard(boardsDir, cleanId);
  const nextTitle = String(newTitle || '').trim() || '未命名视觉画布';
  const saved = saveBoard(boardsDir, { ...existing, title: nextTitle });
  return {
    ok: true,
    board: saved,
    boards: listBoards(boardsDir),
  };
}

function deleteBoard(boardsDir, boardId) {
  fs.mkdirSync(boardsDir, { recursive: true }); // [legacy-sync]
  const cleanId = safeBoardId(boardId);
  const filePath = path.join(boardsDir, `${cleanId}.board.json`);
  const existed = fs.existsSync(filePath); // [legacy-sync]
  if (existed) {
    try { fs.unlinkSync(filePath); } catch {} // [legacy-sync]
  }
  const boards = listBoards(boardsDir);
  const fallbackId = boards[0]?.id || 'default-board';
  const nextBoard = loadBoard(boardsDir, fallbackId);
  return {
    ok: true,
    deletedId: cleanId,
    existed,
    boards: listBoards(boardsDir),
    nextBoard,
  };
}

module.exports = {
  safeBoardId,
  createDefaultBoard,
  normalizeBoardMeta,
  // 异步主路径（IPC 优先使用）
  listBoardsAsync,
  loadBoardAsync,
  saveBoardAsync,
  renameBoardAsync,
  deleteBoardAsync,
  // 同步兼容层
  listBoards,
  loadBoard,
  saveBoard,
  renameBoard,
  deleteBoard,
};
