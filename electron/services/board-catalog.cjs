'use strict';
/**
 * 无限画布主题目录服务（P1 多画布管理）：
 * - 主题命名创建（自动去重）、分类、切换活跃画布、手改命名锁；
 * - 项目隔离过滤与旧画布兼容（缺省字段由仓库层补齐）。
 * 仅复用 infinite-board-repo 的落盘能力，不引入新存储格式。
 */
const fs = require('fs');
const path = require('path');
const repo = require('./infinite-board-repo.cjs');

function boardExists(boardsDir, boardId) {
  try {
    return fs.existsSync(path.join(boardsDir, `${repo.safeBoardId(boardId)}.board.json`));
  } catch {
    return false;
  }
}

function uniqueBoardTitle(existingBoards, desired) {
  const base = String(desired || '').trim() || '未命名视觉画布';
  const used = new Set((Array.isArray(existingBoards) ? existingBoards : []).map((b) => String(b.title || '').trim()));
  if (!used.has(base)) return base;
  let suffix = 2;
  while (used.has(`${base}（${suffix}）`)) suffix += 1;
  return `${base}（${suffix}）`;
}

function createBoard(boardsDir, {
  boardId = '',
  theme = '',
  title = '',
  category = '',
  projectId = '',
  locale = 'zh-CN',
} = {}) {
  fs.mkdirSync(boardsDir, { recursive: true });
  const generatedId = `board_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const cleanId = repo.safeBoardId(boardId || generatedId);
  if (boardExists(boardsDir, cleanId)) {
    const err = new Error(`画布已存在：${cleanId}`);
    err.code = 'BOARD_EXISTS';
    throw err;
  }
  const existingBoards = repo.listBoards(boardsDir, locale, { ensureDefault: false });
  const seedTitle = String(title || theme || '').trim();
  const finalTitle = uniqueBoardTitle(existingBoards, seedTitle);
  const finalCategory = repo.normalizeBoardCategory(category || 'scene');
  const base = repo.createDefaultBoard(cleanId, finalTitle, locale);
  base.title = finalTitle;
  base.theme = String(theme || finalTitle).trim();
  base.category = finalCategory;
  base.titleLocked = false;
  base.nodes = [];
  base.edges = [];
  if (projectId) base.projectId = String(projectId).trim();
  const saved = repo.saveBoard(boardsDir, base);
  return {
    ok: true,
    boardId: saved.id,
    title: saved.title,
    theme: saved.theme,
    category: saved.category,
    board: saved,
    boards: repo.listBoards(boardsDir, locale, { ensureDefault: false }),
  };
}

function listBoards({
  boardsDir,
  boardId = '',
  projectId = '',
  projectsDir = '',
  projectStore = null,
  locale = 'zh-CN',
} = {}) {
  const pid = String(projectId || '').trim();
  let boards = repo.listBoards(boardsDir, locale, { ensureDefault: !pid });
  if (pid && projectStore && projectsDir) {
    const project = typeof projectStore.getProject === 'function'
      ? projectStore.getProject(projectsDir, pid)
      : null;
    const owned = new Set(Array.isArray(project?.boardIds) ? project.boardIds : []);
    boards = boards.filter((b) => owned.has(b.id) || b.projectId === pid);
  }
  const state = repo.readCatalogState(boardsDir);
  let activeId = (pid && state.activeByProject[pid]) || state.activeBoardId || '';
  if (!boards.some((b) => b.id === activeId)) activeId = boards[0]?.id || '';
  const decorated = boards.map((b) => ({
    ...b,
    isActive: b.id === activeId,
    active: b.id === activeId,
  }));
  const targetId = boardId ? repo.safeBoardId(boardId) : activeId;
  const activeBoard = targetId && decorated.some((b) => b.id === targetId)
    ? repo.loadBoard(boardsDir, targetId)
    : null;
  return {
    boards: decorated,
    activeBoard,
    activeBoardId: activeBoard?.id || activeId || '',
    projectId: pid,
  };
}

function organizeBoard(boardsDir, { boardId = '', category = '' } = {}) {
  const cleanId = repo.safeBoardId(boardId);
  if (!boardExists(boardsDir, cleanId)) {
    const err = new Error(`画布不存在：${cleanId}`);
    err.code = 'BOARD_NOT_FOUND';
    throw err;
  }
  const board = repo.loadBoard(boardsDir, cleanId);
  board.category = repo.normalizeBoardCategory(category || board.category);
  const saved = repo.saveBoard(boardsDir, board);
  return {
    ok: true,
    boardId: saved.id,
    title: saved.title,
    category: saved.category,
    board: saved,
  };
}

function switchBoard(boardsDir, { boardId = '', projectId = '' } = {}) {
  const cleanId = repo.safeBoardId(boardId);
  if (!boardExists(boardsDir, cleanId)) {
    const err = new Error(`画布不存在：${cleanId}`);
    err.code = 'BOARD_NOT_FOUND';
    throw err;
  }
  const board = repo.loadBoard(boardsDir, cleanId);
  const pid = String(projectId || board.projectId || '').trim();
  const state = repo.readCatalogState(boardsDir);
  state.activeBoardId = cleanId;
  if (pid) state.activeByProject[pid] = cleanId;
  state.updatedAt = new Date().toISOString();
  repo.saveCatalogState(boardsDir, state);
  return {
    ok: true,
    boardId: cleanId,
    activeBoardId: cleanId,
    projectId: pid,
    title: board.title,
    board,
  };
}

function renameBoard(boardsDir, { boardId = '', title = '', source = 'agent' } = {}) {
  const cleanId = repo.safeBoardId(boardId);
  if (!boardExists(boardsDir, cleanId)) {
    const err = new Error(`画布不存在：${cleanId}`);
    err.code = 'BOARD_NOT_FOUND';
    throw err;
  }
  const res = repo.renameBoard(boardsDir, cleanId, title, { source });
  return {
    ok: true,
    boardId: res.board.id,
    title: res.board.title,
    titleLocked: res.board.titleLocked === true,
    board: res.board,
    boards: res.boards,
  };
}

module.exports = {
  boardExists,
  uniqueBoardTitle,
  createBoard,
  listBoards,
  organizeBoard,
  switchBoard,
  renameBoard,
};
