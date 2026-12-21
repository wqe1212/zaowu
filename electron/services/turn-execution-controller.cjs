'use strict';
/** P0-1C 轮次生命周期控制器：区分暂停与停止，保存阶段检查点并隔离旧轮次迟到回调。 */
function createAbortError(message, paused) {
  const err = new Error(message || (paused ? '已暂停当前执行。' : '已由用户中止当前执行。'));
  err.aborted = true; err.paused = Boolean(paused);
  if (!paused) err.name = 'AbortError';
  return err;
}

function createTurnExecutionController() {
  const bySession = new Map(), byChat = new Map();
  let seq = 0;
  const keyOf = (key) => String(key || '').trim();
  function begin({ sessionId, chatKey = '' } = {}) {
    const turn = { turnId: `turn_${++seq}`, sessionId, chatKey: chatKey || sessionId, status: 'running', controller: new AbortController(), pendingSteering: [], startedAt: Date.now() };
    if (bySession.size > 200) { const oldest = bySession.keys().next().value; if (oldest && oldest !== sessionId) bySession.delete(oldest); }
    bySession.set(sessionId, turn); byChat.set(turn.chatKey, turn);
    return turn;
  }
  function resolve(key) { const k = keyOf(key); return k ? (byChat.get(k) || bySession.get(k) || null) : null; }
  function session(sessionId) { return bySession.get(keyOf(sessionId)) || null; }
  function isCurrent(turn) { return Boolean(turn && turn.status === 'running' && bySession.get(turn.sessionId) === turn); }
  function isLatest(turn) { return Boolean(turn && byChat.get(turn.chatKey) === turn); }
  function transition(key, status, paused, message) {
    const turn = resolve(key);
    if (!turn || turn.status !== 'running') return null;
    turn.status = status; turn[paused ? 'pausedAt' : 'stoppedAt'] = Date.now();
    if (!paused) turn.pendingSteering = [];
    turn.controller.abort(createAbortError(message, paused));
    return turn;
  }
  function finish(turn) {
    if (!turn) return;
    if (turn.status === 'running') turn.status = 'completed';
    if (turn.status !== 'paused' && byChat.get(turn.chatKey) === turn) byChat.delete(turn.chatKey);
  }
  return {
    begin, resolve, session, isCurrent, isLatest, finish,
    requestPause: (key) => transition(key, 'paused', true, '已暂停当前执行，已完成步骤与检查点已保留。'),
    requestStop: (key) => transition(key, 'stopped', false, '已由用户中止当前执行。'),
  };
}

module.exports = { createTurnExecutionController, createAbortError };
