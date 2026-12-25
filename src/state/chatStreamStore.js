/**
 * 外部订阅式流式状态仓库（chatStreamStore）：
 * 将 60/120fps 吐字更新以及高频 waitTelemetry / agentPhase / tool_progress
 * 物理隔离出 App.jsx 与历史消息树，仅由当前活跃轮次组件通过 useSyncExternalStore 精准订阅。
 */
import { useSyncExternalStore } from 'react';

const EMPTY_STREAM_SNAPSHOT = Object.freeze({
  turnId: '',
  messageId: '',
  text: '',
  thinking: '',
  thinkingSegments: null, // Array<string> | null，按思考段独立维护
  activeToolDelta: null,  // { toolName, argsBytes, toolCallId } | null
  waitTelemetry: null,    // 高频 LLM 等待/重试心跳（不再击穿 App.jsx）
  agentPhase: null,       // 高频运行阶段状态（不再击穿 App.jsx）
  toolProgressById: null, // { [stepId]: { progressText, progressPercent, outputTail } }
  resetSeq: 0,
  lastActivityAt: 0,      // 最近一次真实文本/思考/工具增量时间戳
  updatedAt: 0,
});

const snapshots = new Map(); // chatId -> snapshot
const listenersByChat = new Map(); // chatId -> Set<fn>

function notify(chatId) {
  const subs = listenersByChat.get(chatId);
  if (!subs || subs.size === 0) return;
  subs.forEach((fn) => {
    try {
      fn();
    } catch {}
  });
}

export function getChatStreamSnapshot(chatId) {
  if (!chatId) return EMPTY_STREAM_SNAPSHOT;
  return snapshots.get(chatId) || EMPTY_STREAM_SNAPSHOT;
}

export function patchChatStreamSnapshot(chatId, patch) {
  if (!chatId) return EMPTY_STREAM_SNAPSHOT;
  const cur = snapshots.get(chatId) || EMPTY_STREAM_SNAPSHOT;
  const nextPatch = typeof patch === 'function' ? patch(cur) : patch;
  if (!nextPatch || typeof nextPatch !== 'object') return cur;
  const next = {
    ...cur,
    ...nextPatch,
    updatedAt: Date.now(),
  };
  if (
    next.turnId === cur.turnId
    && next.messageId === cur.messageId
    && next.text === cur.text
    && next.thinking === cur.thinking
    && next.thinkingSegments === cur.thinkingSegments
    && next.activeToolDelta === cur.activeToolDelta
    && next.waitTelemetry === cur.waitTelemetry
    && next.agentPhase === cur.agentPhase
    && next.toolProgressById === cur.toolProgressById
    && next.resetSeq === cur.resetSeq
    && next.lastActivityAt === cur.lastActivityAt
  ) {
    return cur;
  }
  snapshots.set(chatId, next);
  notify(chatId);
  return next;
}

export function patchChatToolProgress(chatId, stepId, progressPatch) {
  if (!chatId || !stepId || !progressPatch) return EMPTY_STREAM_SNAPSHOT;
  return patchChatStreamSnapshot(chatId, (cur) => {
    const prevMap = cur.toolProgressById && typeof cur.toolProgressById === 'object'
      ? cur.toolProgressById
      : {};
    const prevEntry = prevMap[stepId] || {};
    const nextEntry = { ...prevEntry, ...progressPatch };
    if (
      nextEntry.progressText === prevEntry.progressText
      && nextEntry.progressPercent === prevEntry.progressPercent
      && nextEntry.outputTail === prevEntry.outputTail
    ) {
      return cur;
    }
    return {
      toolProgressById: {
        ...prevMap,
        [stepId]: nextEntry,
      },
    };
  });
}

export function resetChatStreamSnapshot(chatId) {
  if (!chatId) return;
  if (!snapshots.has(chatId)) return;
  snapshots.delete(chatId);
  notify(chatId);
}

export function subscribeChatStream(chatId, listener) {
  if (!chatId || typeof listener !== 'function') return () => {};
  let subs = listenersByChat.get(chatId);
  if (!subs) {
    subs = new Set();
    listenersByChat.set(chatId, subs);
  }
  subs.add(listener);
  return () => {
    const cur = listenersByChat.get(chatId);
    if (!cur) return;
    cur.delete(listener);
    if (cur.size === 0) listenersByChat.delete(chatId);
  };
}

export function useChatStreamSnapshot(chatId) {
  return useSyncExternalStore(
    (cb) => subscribeChatStream(chatId, cb),
    () => getChatStreamSnapshot(chatId),
    () => EMPTY_STREAM_SNAPSHOT,
  );
}

export { EMPTY_STREAM_SNAPSHOT };
