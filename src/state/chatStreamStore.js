/**
 * 外部订阅式流式状态仓库（chatStreamStore）：
 * 将 60fps 吐字更新物理隔离出 App.jsx 与历史消息树，仅由当前活跃轮次组件
 * 通过 useSyncExternalStore 精准订阅。
 */
import { useSyncExternalStore } from 'react';

const EMPTY_STREAM_SNAPSHOT = Object.freeze({
  turnId: '',
  messageId: '',
  text: '',
  thinking: '',
  activeToolDelta: null, // { toolName, argsBytes, toolCallId } | null
  resetSeq: 0,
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
    && next.activeToolDelta === cur.activeToolDelta
    && next.resetSeq === cur.resetSeq
  ) {
    return cur;
  }
  snapshots.set(chatId, next);
  notify(chatId);
  return next;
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
