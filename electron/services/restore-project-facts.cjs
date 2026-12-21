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
  const first = messages.find(m => m.role === 'user' && m.text);
  if (!state.goal.title && first) state = memory.applyUserTurn(state, { text: first.text });
  if (!state.plan.steps.length) {
    const plans = messages.filter(m => m.role === 'assistant' && m.planSteps?.steps?.length).map(m => m.planSteps);
    const plan = plans.findLast(p => p.steps.some(s => s.status === 'done')) || plans[0];
    if (plan) state = memory.recordPlan(state, plan);
  }
  const titles = new Set();
  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    for (const t of m.toolSteps || []) {
      if (t.toolName !== 'infinite_add_node' || t.status !== 'done') continue;
      const title = /「([^」]+)」/.exec(t.summary)?.[1];
      if (title) titles.add(title);
    }
  }
  const dir = ctx.getInfiniteBoardsDir();
  const candidates = [];
  for (const file of await fs.readdir(dir).catch(() => [])) {
    if (!file.endsWith('.board.json')) continue;
    const id = file.slice(0,-11);
    if (!Object.hasOwn(state.canvas.boards,id) && titles.size < 2) continue;
    let board;
    try { board = JSON.parse(await fs.readFile(path.join(dir,file),'utf8')); } catch { continue; }
    if (board.id !== id || !Array.isArray(board.nodes)) continue;
    const owner = ctx.projectStore.findProjectByBoard(ctx.getProjectsDir(),id);
    if (owner && owner.id !== projectId) continue;
    const matches = new Set(board.nodes.map(n=>n.data?.title).filter(t=>titles.has(t)));
    if (Object.hasOwn(state.canvas.boards,id)) state.canvas.boards[id] = board;
    else if (matches.size >= 3) candidates.push(board);
  }
  if (candidates.length === 1) {
    const board = candidates[0];
    state.canvas.boards[board.id] = board;
    state.canvas.lastBoardId = board.id;
  }
  return memory.normalizeExecutionState(state);
}
module.exports = { restoreProjectFacts };

