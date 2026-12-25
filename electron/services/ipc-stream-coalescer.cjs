'use strict';
/**
 * 主进程 IPC 流式事件微合批器：
 * - 首包 0ms 直推，确保最低首字延迟（TTFT）；
 * - 后续在 16ms（约 1 帧）窗口内合并同会话、同 turn、同 segment、同类型的增量事件；
 * - 遇到任何非文本边界事件（tool / reset / done / error / aborted / phase 等），立即先 flush 再透传；
 * - 兼容现有 agent:* 事件名与 v2 stream:* 事件名。
 *
 * 注意：本文件严格遵守全仓零 Emoji 约束。
 */

const FLUSH_INTERVAL_MS = 16;

const COALESCABLE_EVENT_TYPES = new Set([
  'agent:text_delta',
  'agent:thinking_delta',
  'stream:text_delta',
  'stream:reasoning_delta',
]);

const RESET_FIRST_DELTA_TYPES = new Set([
  'turn:start',
  'agent:stream_reset',
  'stream:reset',
]);

const CLEANUP_TURN_TYPES = new Set([
  'turn:done',
  'turn:aborted',
  'turn:error',
  'agent:error',
  'agent:paused',
]);

function getTurnScopeKey(ev) {
  const scope = ev.sessionId || ev.chatId || '';
  const turn = ev.turnId || '';
  return `${scope}::${turn}`;
}

function getBucketKey(ev) {
  const scope = ev.sessionId || ev.chatId || '';
  const turn = ev.turnId || '';
  const seg = ev.segmentId || '';
  return `${scope}::${turn}::${seg}::${ev.type}`;
}

function createIpcStreamCoalescer(sendFn, options = {}) {
  const intervalMs = Math.max(1, Number(options.intervalMs) || FLUSH_INTERVAL_MS);
  const emitNow = typeof sendFn === 'function' ? sendFn : () => {};

  let timer = null;
  let disposed = false;
  let inputCount = 0;
  let emittedCount = 0;
  let mergedCount = 0;

  /** @type {Set<string>} */
  const firstDeltaSentTurns = new Set();
  /** @type {Map<string, object>} */
  const buckets = new Map();

  const dispatch = (ev) => {
    if (!ev || disposed) return;
    emittedCount += 1;
    emitNow(ev);
  };

  const clearTimer = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const flush = () => {
    clearTimer();
    if (buckets.size === 0) return;
    const pending = Array.from(buckets.values());
    buckets.clear();
    for (let i = 0; i < pending.length; i++) {
      dispatch(pending[i]);
    }
  };

  const push = (ev) => {
    if (!ev || typeof ev !== 'object' || !ev.type || disposed) return;
    inputCount += 1;

    const isCoalescable = COALESCABLE_EVENT_TYPES.has(ev.type);
    const turnKey = getTurnScopeKey(ev);

    // 边界事件与显式新段标记均先 flush 再透传，保证严格顺序与分段语义完整。
    if (!isCoalescable) {
      flush();
      if (RESET_FIRST_DELTA_TYPES.has(ev.type)) {
        firstDeltaSentTurns.delete(turnKey);
      } else if (
        CLEANUP_TURN_TYPES.has(ev.type)
        || (ev.type === 'agent:phase_change' && (ev.phase === 'done' || ev.phase === 'idle'))
      ) {
        firstDeltaSentTurns.delete(turnKey);
      }
      dispatch(ev);
      return;
    }

    if (ev.newSegment) {
      flush();
      dispatch(ev);
      firstDeltaSentTurns.add(turnKey);
      return;
    }

    const deltaStr = typeof ev.delta === 'string' ? ev.delta : '';
    if (!firstDeltaSentTurns.has(turnKey) && deltaStr.length > 0) {
      firstDeltaSentTurns.add(turnKey);
      dispatch(ev);
      return;
    }

    const key = getBucketKey(ev);
    const existing = buckets.get(key);
    if (existing) {
      existing.delta = `${typeof existing.delta === 'string' ? existing.delta : ''}${deltaStr}`;
      if (ev.seq !== undefined) existing.seq = ev.seq;
      if (ev.ts !== undefined) existing.ts = ev.ts;
      if (ev.stepIndex !== undefined) existing.stepIndex = ev.stepIndex;
      mergedCount += 1;
    } else {
      buckets.set(key, { ...ev, delta: deltaStr });
    }

    if (!timer) {
      timer = setTimeout(flush, intervalMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }
  };

  const dispose = () => {
    disposed = true;
    clearTimer();
    buckets.clear();
    firstDeltaSentTurns.clear();
  };

  const getStats = () => ({
    inputCount,
    emittedCount,
    mergedCount,
    pendingBuckets: buckets.size,
  });

  return {
    push,
    flush,
    dispose,
    getStats,
  };
}

module.exports = {
  createIpcStreamCoalescer,
  FLUSH_INTERVAL_MS,
  COALESCABLE_EVENT_TYPES,
};
