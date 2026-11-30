'use strict';
/**
 * AIGC 无限画布工程文件仓库（M4.1 起启用，存放在 userData/infinite-boards/）。
 * 支持自由创建画板、保存节点摆位/连线、3D 机位配置快照与版本对比结果。
 */
const fs = require('fs');
const path = require('path');

function safeBoardId(raw) {
  return String(raw || 'default-board')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64) || 'default-board';
}

function createDefaultBoard(boardId = 'default-board', title = '主视觉创作无限画布') {
  return {
    id: safeBoardId(boardId),
    title,
    updatedAt: new Date().toISOString(),
    linkedSopId: '',
    linkedNodeId: '',
    linkedNodeTitle: '',
    nodes: [
      {
        id: 'inf_note_1',
        type: 'infNote',
        position: { x: 80, y: 120 },
        data: {
          title: '创作灵感与基调',
          content: '自然真实电影质感，避免夸张滤镜，突出生活细节与眼神光。',
          color: '#EEF4FF',
        },
      },
      {
        id: 'inf_3d_1',
        type: 'infStage3d',
        position: { x: 390, y: 90 },
        data: {
          title: '3D 导演机位台',
          shotType: '中近景 · 平视',
          focalMm: 35,
          cameraMove: '缓慢前推（Dolly In）',
          subjectPose: '坐姿 · 手持物品略低头',
          note: 'M4.3 接入 Three.js 实时拖拉人偶与导出线框参考帧',
        },
      },
      {
        id: 'inf_gen_1',
        type: 'infImageGen',
        position: { x: 760, y: 110 },
        data: {
          title: '视觉抽卡对比（2 版）',
          prompt: '温暖厨房窗边光线，真实胶片颗粒感，人物自然动作',
          variants: [],
          selectedVariantIndex: 0,
        },
      },
    ],
    edges: [
      { id: 'ie_note_gen', source: 'inf_note_1', target: 'inf_gen_1', label: '风格提示词' },
      { id: 'ie_3d_gen', source: 'inf_3d_1', target: 'inf_gen_1', label: '机位与构图参考' },
    ],
  };
}

function listBoards(boardsDir) {
  fs.mkdirSync(boardsDir, { recursive: true });
  const files = fs.readdirSync(boardsDir).filter((f) => f.endsWith('.board.json'));
  const items = [];
  for (const f of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(boardsDir, f), 'utf8'));
      if (parsed && parsed.id) {
        items.push({
          id: parsed.id,
          title: parsed.title || parsed.id,
          updatedAt: parsed.updatedAt || '',
          nodeCount: Array.isArray(parsed.nodes) ? parsed.nodes.length : 0,
          linkedNodeTitle: parsed.linkedNodeTitle || '',
        });
      }
    } catch {}
  }
  if (items.length === 0) {
    const def = saveBoard(boardsDir, createDefaultBoard());
    items.push({
      id: def.id,
      title: def.title,
      updatedAt: def.updatedAt,
      nodeCount: def.nodes.length,
      linkedNodeTitle: '',
    });
  }
  return items.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

function loadBoard(boardsDir, boardId, fallbackTitle = '') {
  fs.mkdirSync(boardsDir, { recursive: true });
  const cleanId = safeBoardId(boardId);
  const filePath = path.join(boardsDir, `${cleanId}.board.json`);
  if (!fs.existsSync(filePath)) {
    return saveBoard(boardsDir, createDefaultBoard(cleanId, fallbackTitle || '主视觉创作无限画布'));
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (parsed && Array.isArray(parsed.nodes) && Array.isArray(parsed.edges)) {
      return parsed;
    }
  } catch {}
  try { fs.renameSync(filePath, `${filePath}.corrupt-${Date.now()}`); } catch {}
  return saveBoard(boardsDir, createDefaultBoard(cleanId, fallbackTitle || '主视觉创作无限画布'));
}

function saveBoard(boardsDir, board) {
  fs.mkdirSync(boardsDir, { recursive: true });
  const cleanId = safeBoardId(board?.id || 'default-board');
  const next = {
    ...board,
    id: cleanId,
    title: String(board?.title || '未命名视觉画布'),
    updatedAt: new Date().toISOString(),
    nodes: Array.isArray(board?.nodes) ? board.nodes : [],
    edges: Array.isArray(board?.edges) ? board.edges : [],
  };
  const dest = path.join(boardsDir, `${cleanId}.board.json`);
  const tmp = `${dest}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  try {
    fs.renameSync(tmp, dest);
  } catch {
    fs.copyFileSync(tmp, dest);
    try { fs.unlinkSync(tmp); } catch {}
  }
  return next;
}

function renameBoard(boardsDir, boardId, newTitle) {
  fs.mkdirSync(boardsDir, { recursive: true });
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
  fs.mkdirSync(boardsDir, { recursive: true });
  const cleanId = safeBoardId(boardId);
  const filePath = path.join(boardsDir, `${cleanId}.board.json`);
  const existed = fs.existsSync(filePath);
  if (existed) {
    try { fs.unlinkSync(filePath); } catch {}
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
  listBoards,
  loadBoard,
  saveBoard,
  renameBoard,
  deleteBoard,
};
