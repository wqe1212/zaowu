'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const memory = require('./project-execution-state.cjs');

// 只从已保存的会话推导归属，不信任渲染器传来的历史、推理文本或重名画板。
async function restoreProjectFacts(ctx, payload, state) {
  const { chatSessionId, projectId } = payload;
  if (!chatSessionId || !projectId || !ctx.getInfiniteBoardsDir) return state;
  const saved = await ctx.sessionStore.loadSessionAsync(ctx.getSessionsDir(), chatSessionId);
  if (!saved || saved.projectId !== projectId) return state;
  const messages = saved.messages || [];
  const first = messages.find((m) => m.role === 'user' && m.text);
  if (!state.goal.title && first) state = memory.applyUserTurn(state, { text: first.text });
  if (!state.plan.steps.length) {
    const plans = messages.filter((m) => m.role === 'assistant' && m.planSteps?.steps?.length).map((m) => m.planSteps);
    const plan = plans.findLast((p) => p.steps.some((s) => s.status === 'done')) || plans[0];
    if (plan) state = memory.recordPlan(state, plan);
  }

  const titles = new Set();
  const nodeIds = new Set();
  const hintedBoardIds = new Set();
  const collectCardHints = (item) => {
    if (!item || typeof item !== 'object') return;
    const t = item.title || item.data?.title || '';
    if (typeof t === 'string' && t.trim()) titles.add(t.trim());
    const nid = item.id || item.nodeId || '';
    if (typeof nid === 'string' && nid.trim()) nodeIds.add(nid.trim());
  };

  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    for (const t of m.toolSteps || []) {
      if (t.status !== 'done') continue;
      if (t.toolName !== 'infinite_add_node' && t.toolName !== 'infinite_build_storyboard') continue;
      const summary = String(t.summary || '');
      for (const match of summary.matchAll(/「([^」]+)」/g)) {
        if (match[1]?.trim()) titles.add(match[1].trim());
      }
      const args = t.args && typeof t.args === 'object' ? t.args : {};
      const data = t.data && typeof t.data === 'object' ? t.data : (t.result && typeof t.result === 'object' ? t.result : {});
      if (typeof args.boardId === 'string' && args.boardId.trim()) hintedBoardIds.add(args.boardId.trim());
      if (typeof data.boardId === 'string' && data.boardId.trim()) hintedBoardIds.add(data.boardId.trim());
      if (typeof args.title === 'string' && args.title.trim()) titles.add(args.title.trim());
      if (typeof data.title === 'string' && data.title.trim()) titles.add(data.title.trim());
      if (typeof args.nodeId === 'string' && args.nodeId.trim()) nodeIds.add(args.nodeId.trim());
      if (typeof data.nodeId === 'string' && data.nodeId.trim()) nodeIds.add(data.nodeId.trim());
      if (Array.isArray(args.cards)) args.cards.forEach(collectCardHints);
      if (Array.isArray(args.nodes)) args.nodes.forEach(collectCardHints);
      if (Array.isArray(data.cards)) data.cards.forEach(collectCardHints);
      if (Array.isArray(data.nodes)) data.nodes.forEach(collectCardHints);
      if (Array.isArray(data.board?.nodes)) data.board.nodes.forEach(collectCardHints);
      if (Array.isArray(data.createdNodeIds)) {
        data.createdNodeIds.forEach((cid) => { if (typeof cid === 'string' && cid.trim()) nodeIds.add(cid.trim()); });
      }
    }
  }

  const hasHints = titles.size > 0 || nodeIds.size > 0 || hintedBoardIds.size > 0;
  const dir = ctx.getInfiniteBoardsDir();
  const candidates = [];
  for (const file of await fs.readdir(dir).catch(() => [])) {
    if (!file.endsWith('.board.json')) continue;
    const id = file.slice(0, -11);
    const alreadyTracked = Object.hasOwn(state.canvas.boards, id);
    if (!alreadyTracked && !hasHints) continue;
    let board;
    try { board = JSON.parse(await fs.readFile(path.join(dir, file), 'utf8')); } catch { continue; }
    if (board.id !== id || !Array.isArray(board.nodes)) continue;
    const owner = ctx.projectStore.findProjectByBoard(ctx.getProjectsDir(), id);
    if (owner && owner.id !== projectId) continue;

    let matchCount = 0;
    for (const n of board.nodes) {
      if ((n?.data?.title && titles.has(String(n.data.title).trim()))
        || (n?.title && titles.has(String(n.title).trim()))
        || (n?.id && nodeIds.has(String(n.id).trim()))) {
        matchCount += 1;
      }
    }
    const boardHintHit = hintedBoardIds.has(id);
    if (alreadyTracked) {
      state.canvas.boards[id] = board;
    } else if (matchCount >= 1 || (boardHintHit && board.nodes.length >= 1)) {
      candidates.push({ board, score: matchCount + (boardHintHit ? 10 : 0) });
    }
  }

  if (candidates.length === 1) {
    const board = candidates[0].board;
    state.canvas.boards[board.id] = board;
    state.canvas.lastBoardId = board.id;
  } else if (candidates.length > 1) {
    candidates.sort((a, b) => b.score - a.score);
    if (candidates[0].score > candidates[1].score) {
      const board = candidates[0].board;
      state.canvas.boards[board.id] = board;
      state.canvas.lastBoardId = board.id;
    }
  }
  return memory.normalizeExecutionState(state);
}
module.exports = { restoreProjectFacts };


