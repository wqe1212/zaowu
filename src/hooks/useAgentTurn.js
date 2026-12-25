import { useCallback, useMemo, useEffect, useRef } from 'react';
import { EMPTY_AGENT_STATE } from '../app/flow-helpers.js';
import { clearInteractionDraft } from '../components/DirectorGuidedCards.jsx';
import { createAdaptiveStreamBuffer } from '../utils/adaptive-stream-buffer.js';
import {
  patchChatStreamSnapshot,
  patchChatToolProgress,
  resetChatStreamSnapshot,
} from '../state/chatStreamStore.js';
import {
  formatAskResolvedSummary,
  appendTimelineThinking,
  appendTimelineText,
  appendTimelineUserSteer,
  upsertTimelineToolStep,
  upsertTimelinePlanBoard,
  upsertTimelineGuidedCard,
  resolveTimelineGuidedCard,
  cancelTimelineGuidedCards,
  upsertTimelineSopEntry,
  finalizeStaleToolSteps,
  finalizeStalePlan,
  finalizeStaleTimeline,
  buildFallbackTimeline,
  normalizeChatMode,
} from '../../shared/director-ui-helpers.cjs';

const EXPERT_CANVAS_WRITE_TOOLS = new Set([
  'design_or_patch_sop',
  'patch_workflow_nodes',
  'execute_workflow_run',
]);

const INFINITE_CANVAS_WRITE_TOOLS = new Set([
  'infinite_add_node',
  'infinite_generate_node',
]);

function formatShortModelName(rawModel = '') {
  const s = String(rawModel || '').trim();
  if (!s) return '';
  const parts = s.split('/').filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : s;
}

function stripIpcErrorPrefix(raw = '') {
  return String(raw || '')
    .replace(/^(?:Error invoking remote method '[^']+':\s*)+/i, '')
    .replace(/^(?:Error:\s*)+/i, '')
    .trim();
}

function upsertGuidedCard(cards = [], nextCard) {
  if (!nextCard || !nextCard.interactionId) return Array.isArray(cards) ? cards : [];
  const list = Array.isArray(cards) ? cards.slice() : [];
  const idx = list.findIndex((c) => c && c.interactionId === nextCard.interactionId);
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...nextCard };
  } else {
    list.push(nextCard);
  }
  return list;
}

function resolveGuidedCardInList(cards = [], { interactionId, kind, source = 'card', response = null }) {
  if (!interactionId) return Array.isArray(cards) ? cards : [];
  const list = Array.isArray(cards) ? cards.slice() : [];
  const idx = list.findIndex((c) => c && c.interactionId === interactionId);
  if (idx < 0) return list;
  const existing = list[idx];
  const cardKind = kind || existing.kind;
  if (cardKind === 'present_production_plan') {
    const approved = Boolean(response?.approved);
    const feedback = String(response?.feedback || response?.freeText || response?.text || '').trim();
    list[idx] = {
      ...existing,
      status: approved ? 'approved' : (source === 'free_text' ? 'free_text' : 'revised'),
      source,
      response,
      feedback,
      submittedText: feedback,
    };
  } else if (response?.cancelled) {
    list[idx] = {
      ...existing,
      status: 'cancelled',
      source,
      response,
      submittedSummary: String(response?.summaryText || '已取消本次确认').trim(),
      submittedText: '',
    };
  } else {
    const summary = formatAskResolvedSummary(existing, response)
      || String(response?.freeText || response?.customText || response?.text || '').trim();
    list[idx] = {
      ...existing,
      status: source === 'free_text' ? 'free_text' : 'submitted',
      source,
      response,
      submittedSummary: summary,
      submittedText: String(response?.freeText || response?.customText || '').trim(),
    };
  }
  return list;
}

function cancelGuidedCardInList(cards = [], interactionId = '', reason = '') {
  const list = Array.isArray(cards) ? cards.slice() : [];
  const nextStatus = reason === 'user_cancelled' ? 'cancelled' : 'aborted';
  return list.map((c) => {
    if (!c) return c;
    if (interactionId && c.interactionId !== interactionId) return c;
    if (c.status && c.status !== 'pending') return c;
    return {
      ...c,
      status: nextStatus,
      ...(reason === 'user_cancelled' ? { submittedSummary: '已取消本次确认' } : (reason === 'superseded' ? { submittedSummary: '已被新的确认项替代' } : {})),
    };
  });
}

function normalizeArchivedGuidedCards(resInteractions, liveCards = []) {
  const merged = [];
  const seen = new Set();
  const addNormalized = (raw) => {
    if (!raw || typeof raw !== 'object') return;
    const id = String(raw.interactionId || raw.id || `ic_${merged.length + 1}`);
    if (seen.has(id)) return;
    seen.add(id);
    const cardData = raw.card && typeof raw.card === 'object' ? { ...raw.card, ...raw } : { ...raw };
    const kind = cardData.kind || (Array.isArray(cardData.questions) ? 'ask_user_choices' : 'present_production_plan');
    const source = cardData.source || 'card';
    const response = cardData.response || null;
    let status = cardData.status || '';
    if (!status || status === 'pending') {
      if (kind === 'present_production_plan') {
        status = response?.approved ? 'approved' : (source === 'free_text' ? 'free_text' : (response ? 'revised' : 'aborted'));
      } else if (response?.cancelled) {
        status = 'cancelled';
      } else {
        status = source === 'free_text' ? 'free_text' : (response ? 'submitted' : 'aborted');
      }
    }
    const submittedSummary = cardData.submittedSummary
      || (kind === 'ask_user_choices' ? formatAskResolvedSummary(cardData, response) : '');
    const feedback = cardData.feedback || String(response?.feedback || '').trim();
    merged.push({
      ...cardData,
      interactionId: id,
      kind,
      status,
      source,
      response,
      submittedSummary,
      feedback,
    });
  };
  if (Array.isArray(liveCards)) {
    for (const c of liveCards) addNormalized(c);
  }
  if (Array.isArray(resInteractions)) {
    for (const c of resInteractions) addNormalized(c);
  }
  return merged;
}

function resetTrailingTextSegment(timeline = []) {
  const list = Array.isArray(timeline) ? timeline.slice() : [];
  if (list.length > 0 && list[list.length - 1]?.kind === 'text') {
    list.pop();
  }
  return list;
}

function resetTrailingThinkingSegment(timeline = []) {
  const list = Array.isArray(timeline) ? timeline.slice() : [];
  if (list.length > 0 && list[list.length - 1]?.kind === 'thinking') {
    list.pop();
  }
  return list;
}

function applyStreamEventToAgentState(cur, ev) {
  if (!ev) return cur;
  if (ev.type === 'agent:thinking_delta') {
    const delta = ev.delta || '';
    if (!delta) return cur;
    return {
      ...cur,
      liveThinking: (cur.liveThinking || '') + delta,
      liveTimeline: appendTimelineThinking(cur.liveTimeline, delta),
    };
  }
  if (ev.type === 'agent:text_delta') {
    const delta = ev.delta || '';
    if (!delta) return cur;
    // 忽略纯换行且无前置内容的盲塞分段事件，杜绝 liveText 与 liveTimeline 分叉
    if (ev.newSegment && !delta.trim()) return cur;
    return {
      ...cur,
      liveText: (cur.liveText || '') + delta,
      liveTimeline: appendTimelineText(cur.liveTimeline, delta, Boolean(ev.newSegment)),
    };
  }
  if (ev.type === 'agent:stream_reset' || ev.type === 'stream:reset') {
    const nextTl = resetTrailingThinkingSegment(resetTrailingTextSegment(cur.liveTimeline));
    const committedText = nextTl
      .filter((it) => it && it.kind === 'text' && it.text)
      .map((it) => String(it.text))
      .join('\n\n');
    const committedThinking = nextTl
      .filter((it) => it && it.kind === 'thinking' && it.text)
      .map((it) => String(it.text))
      .join('\n\n');
    return {
      ...cur,
      liveText: committedText,
      liveThinking: committedThinking,
      liveTimeline: nextTl,
    };
  }
  if (ev.type === 'agent:tool_start' && ev.step) {
    const curTools = Array.isArray(cur.liveTools) ? cur.liveTools : [];
    const existing = curTools.find((t) => t.id === ev.step.id);
    const isTerminal = (st) => ['done', 'error', 'denied', 'cancelled', 'canceled', 'aborted'].includes(String(st?.status || '').toLowerCase());
    // 乱序保护：已终态步骤不被迟到的 tool_start(running) 覆盖
    const effectiveStep = existing && isTerminal(existing) && !isTerminal(ev.step) ? existing : ev.step;
    const nextTools = existing
      ? curTools.map((t) => (t.id === ev.step.id ? effectiveStep : t))
      : [...curTools, effectiveStep];
    return {
      ...cur,
      liveTools: nextTools,
      liveTimeline: upsertTimelineToolStep(cur.liveTimeline, effectiveStep),
    };
  }
  if (ev.type === 'agent:user_steer') {
    const steerObj = ev.steer || { id: ev.id, text: ev.text, createdAt: ev.createdAt };
    return {
      ...cur,
      liveTimeline: appendTimelineUserSteer(cur.liveTimeline, steerObj),
    };
  }
  if (ev.type === 'agent:plan_update' && ev.plan) {
    return {
      ...cur,
      livePlan: ev.plan,
      liveTimeline: upsertTimelinePlanBoard(cur.liveTimeline, ev.plan),
    };
  }
  if (ev.type === 'agent:tool_done' && ev.step) {
    const curTools = Array.isArray(cur.liveTools) ? cur.liveTools : [];
    const exists = curTools.some((t) => t.id === ev.step.id);
    const nextTools = exists
      ? curTools.map((t) => (t.id === ev.step.id ? ev.step : t))
      : [...curTools, ev.step];
    let nextTimeline = upsertTimelineToolStep(cur.liveTimeline, ev.step);
    if (ev.step.sopEntry) {
      nextTimeline = upsertTimelineSopEntry(nextTimeline, ev.step.sopEntry);
    }
    return {
      ...cur,
      liveTools: nextTools,
      liveTimeline: nextTimeline,
      ...(ev.step.sopEntry ? { liveSopEntry: ev.step.sopEntry } : {}),
    };
  }
  return cur;
}

function buildCombinedThinking(segments, activeSeg) {
  const parts = [];
  if (Array.isArray(segments)) {
    for (let i = 0; i < segments.length; i += 1) {
      const s = String(segments[i] || '').trim();
      if (s) parts.push(s);
    }
  }
  const active = String(activeSeg || '').trim();
  if (active) parts.push(active);
  return parts.join('\n\n');
}

export function useAgentTurn({
  hasElectron,
  setAppState,
  activeProjectId,
  activeSessionRef,
  setActiveSession,
  activeSessionId,
  language = 'zh-CN',
  defaultChatMode = 'agent',
  onSessionChatModeChange,
  activeSopRef,
  sopInputs,
  setSopInputs,
  slots,
  ideLayout,
  agentStatesBySession,
  setAgentStatesBySession,
  agentStatesRef,
  updateChatAgentStateRef,
  sessionDataCacheRef,
  persistSessionNow,
  appendMessagesToTargetSession,
  toggleLeftCanvas,
  toggleRightCanvas,
  setActiveCanvasTarget,
  setSelectedNodeId,
  setAgentCanvasFocus,
  followAgentRef,
  handleApplyPatchedSop,
  handleApplyBlueprint,
  handleStartRun,
  refreshAllRef,
  showToast,
}) {
  const defaultSessionTitle = /^en(-|$)/i.test(String(language || '')) ? 'New creative chat' : '新建创作对话';
  const turnToChatIdRef = useRef(new Map());
  const activeTurnSidRef = useRef(new Map());
  const turnErrorMapRef = useRef(new Map());
  const abortedTurnIdsRef = useRef(new Set());
  const sendAgentMessageRef = useRef(null);
  const steerAgentRef = useRef(null);
  const pendingStreamEventsRef = useRef([]);
  const rafIdRef = useRef(0);
  // 单 rAF 合并驱动的流式字符缓冲池（按 chatId 隔离，每帧最多 1 次 store notify，吐字期间 0 重渲染 App.jsx）
  const streamPoolsRef = useRef(new Map());

  const stopPoolRaf = (pool) => {
    if (!pool || !pool.rafId) return;
    if (pool.rafUsesTimeout) {
      clearTimeout(pool.rafId);
    } else if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pool.rafId);
    } else {
      clearTimeout(pool.rafId);
    }
    pool.rafId = 0;
    pool.rafUsesTimeout = false;
  };

  const commitPoolSnapshot = (chatId, pool) => {
    const segText = pool.textBuf.getDisplayed();
    const fullText = pool.committedText ? `${pool.committedText}${segText}` : segText;
    const activeThink = pool.thinkBuf.getDisplayed();
    const segList = pool.hasThinkSegment
      ? [...pool.committedThinkSegments, activeThink]
      : pool.committedThinkSegments.slice();
    const fullThinking = buildCombinedThinking(pool.committedThinkSegments, pool.hasThinkSegment ? activeThink : '');
    patchChatStreamSnapshot(chatId, {
      text: fullText,
      thinking: fullThinking,
      thinkingSegments: segList.length > 0 ? segList : null,
      lastActivityAt: Date.now(),
    });
  };

  const getOrCreateStreamPool = useCallback((chatId) => {
    const pools = streamPoolsRef.current;
    let pool = pools.get(chatId);
    if (pool) return pool;

    const schedulePoolFrame = () => {
      if (pool.disposed || pool.rafId) return;
      if (!pool.textBuf.hasPending() && !pool.thinkBuf.hasPending()) return;
      const runTick = (now) => {
        pool.rafId = 0;
        pool.rafUsesTimeout = false;
        if (pool.disposed) return;
        const textRes = pool.textBuf.step(now);
        const thinkRes = pool.thinkBuf.step(now);
        if (textRes.delta || thinkRes.delta) {
          commitPoolSnapshot(chatId, pool);
        }
        if (pool.textBuf.hasPending() || pool.thinkBuf.hasPending()) {
          schedulePoolFrame();
        } else if (pool.drainResolvers.length > 0) {
          const resolvers = pool.drainResolvers.splice(0);
          resolvers.forEach((fn) => fn());
        }
      };
      if (typeof requestAnimationFrame === 'function') {
        pool.rafUsesTimeout = false;
        pool.rafId = requestAnimationFrame(runTick);
      } else {
        pool.rafUsesTimeout = true;
        pool.rafId = setTimeout(() => {
          const now = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
          runTick(now);
        }, 16);
      }
    };

    pool = {
      turnId: '',
      messageId: '',
      activeSegmentId: '',
      lastSeq: 0,
      committedText: '',
      rawText: '',
      committedThinkSegments: [],
      rawThinking: '',
      rawTimeline: [],
      hasTextSegment: false,
      hasThinkSegment: false,
      rafId: 0,
      rafUsesTimeout: false,
      disposed: false,
      drainResolvers: [],
      scheduleFrame: schedulePoolFrame,
      textBuf: createAdaptiveStreamBuffer({
        externalScheduler: true,
        onTick: () => {},
      }),
      thinkBuf: createAdaptiveStreamBuffer({
        externalScheduler: true,
        onTick: () => {},
      }),
    };
    pools.set(chatId, pool);
    return pool;
  }, []);

  const commitActiveThinkSegment = (pool) => {
    if (!pool || !pool.hasThinkSegment) return;
    const flushed = pool.thinkBuf.flushNow();
    const clean = String(flushed || '');
    if (clean) {
      pool.committedThinkSegments.push(clean);
    }
    pool.thinkBuf.reset();
    pool.hasThinkSegment = false;
    pool.rawThinking = buildCombinedThinking(pool.committedThinkSegments, '');
  };

  const commitActiveTextSegment = (pool) => {
    if (!pool || !pool.hasTextSegment) return;
    const flushed = pool.textBuf.flushNow();
    if (flushed) {
      pool.committedText = pool.committedText ? `${pool.committedText}${flushed}\n\n` : `${flushed}\n\n`;
      pool.rawText = pool.committedText;
    }
    pool.textBuf.reset();
    pool.hasTextSegment = false;
  };

  const disposeStreamPool = useCallback((chatId) => {
    const pool = streamPoolsRef.current.get(chatId);
    if (pool) {
      pool.disposed = true;
      stopPoolRaf(pool);
      if (pool.drainResolvers.length > 0) {
        const resolvers = pool.drainResolvers.splice(0);
        resolvers.forEach((fn) => fn());
      }
      pool.textBuf.dispose();
      pool.thinkBuf.dispose();
      streamPoolsRef.current.delete(chatId);
    }
    resetChatStreamSnapshot(chatId);
  }, []);

  const resetStreamPoolSegment = useCallback((chatId) => {
    const pool = streamPoolsRef.current.get(chatId);
    if (!pool) {
      patchChatStreamSnapshot(chatId, (cur) => ({
        text: '',
        thinking: '',
        thinkingSegments: null,
        activeToolDelta: null,
        resetSeq: (cur.resetSeq || 0) + 1,
      }));
      return;
    }
    stopPoolRaf(pool);
    pool.textBuf.reset();
    pool.thinkBuf.reset();
    const prevLast = pool.rawTimeline[pool.rawTimeline.length - 1];
    if (prevLast?.kind === 'thinking' && pool.committedThinkSegments.length > 0 && !pool.hasThinkSegment) {
      pool.committedThinkSegments.pop();
    }
    pool.rawTimeline = resetTrailingThinkingSegment(resetTrailingTextSegment(pool.rawTimeline));
    pool.committedText = pool.rawTimeline
      .filter((it) => it && it.kind === 'text' && it.text)
      .map((it) => String(it.text))
      .join('\n\n');
    pool.rawText = pool.committedText;
    pool.committedThinkSegments = pool.rawTimeline
      .filter((it) => it && it.kind === 'thinking' && it.text)
      .map((it) => String(it.text));
    pool.rawThinking = buildCombinedThinking(pool.committedThinkSegments, '');
    pool.hasTextSegment = false;
    pool.hasThinkSegment = false;
    patchChatStreamSnapshot(chatId, (cur) => ({
      text: pool.committedText || '',
      thinking: pool.rawThinking || '',
      thinkingSegments: pool.committedThinkSegments.length > 0 ? pool.committedThinkSegments.slice() : null,
      activeToolDelta: null,
      resetSeq: (cur.resetSeq || 0) + 1,
    }));
  }, []);

  const flushChatStreamPool = useCallback((chatId) => {
    const pool = streamPoolsRef.current.get(chatId);
    if (!pool) return null;
    stopPoolRaf(pool);
    const flushedSeg = pool.textBuf.flushNow();
    const flushedThink = pool.hasThinkSegment ? pool.thinkBuf.flushNow() : '';
    const fullText = pool.committedText ? `${pool.committedText}${flushedSeg}` : flushedSeg;
    const segList = pool.hasThinkSegment
      ? [...pool.committedThinkSegments, flushedThink]
      : pool.committedThinkSegments.slice();
    const fullThinking = buildCombinedThinking(pool.committedThinkSegments, pool.hasThinkSegment ? flushedThink : '');
    pool.rawText = fullText;
    pool.rawThinking = fullThinking;
    patchChatStreamSnapshot(chatId, {
      text: fullText,
      thinking: fullThinking,
      thinkingSegments: segList.length > 0 ? segList : null,
      activeToolDelta: null,
    });
    return {
      liveText: pool.rawText,
      liveThinking: pool.rawThinking,
      liveTimeline: Array.isArray(pool.rawTimeline) ? pool.rawTimeline.slice() : [],
    };
  }, []);

  // 流结束时柔和收尾（残余 <= 60 字符最多等待 80ms 滑完，其余立即 flush）
  const drainStreamPoolGracefully = useCallback((chatId) => {
    const pool = streamPoolsRef.current.get(chatId);
    if (!pool) return Promise.resolve();
    const backlog = pool.textBuf.getBacklog() + pool.thinkBuf.getBacklog();
    if (backlog <= 0) return Promise.resolve();
    const isHidden = typeof document !== 'undefined' && document.hidden;
    if (backlog > 60 || isHidden) {
      flushChatStreamPool(chatId);
      return Promise.resolve();
    }
    pool.textBuf.endStream();
    pool.thinkBuf.endStream();
    pool.scheduleFrame();
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        flushChatStreamPool(chatId);
        done();
      }, 80);
      pool.drainResolvers.push(done);
    });
  }, [flushChatStreamPool]);

  const agentState = agentStatesBySession[activeSessionId] || EMPTY_AGENT_STATE;
  const queuedMessages = agentState.queuedMessages || [];
  const runningChatIds = useMemo(
    () => new Set(Object.entries(agentStatesBySession).filter(([, s]) => Boolean(s?.assisting)).map(([cid]) => cid)),
    [agentStatesBySession],
  );
  const hasAnyAssisting = runningChatIds.size > 0;

  const updateChatAgentState = useCallback((chatId, updater) => {
    if (!chatId) return;
    setAgentStatesBySession((prev) => {
      const cur = prev[chatId] || EMPTY_AGENT_STATE;
      const next = typeof updater === 'function' ? updater(cur) : { ...cur, ...updater };
      return { ...prev, [chatId]: next };
    });
  }, [setAgentStatesBySession]);
  if (updateChatAgentStateRef) updateChatAgentStateRef.current = updateChatAgentState;

  const flushStreamBuffer = useCallback((targetChatId = '') => {
    if (rafIdRef.current) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafIdRef.current);
      else clearTimeout(rafIdRef.current);
      rafIdRef.current = 0;
    }
    const flushedPoolData = new Map();
    const cids = targetChatId ? [targetChatId] : Array.from(streamPoolsRef.current.keys());
    for (const cid of cids) {
      const data = flushChatStreamPool(cid);
      if (data) flushedPoolData.set(cid, data);
    }
    const batch = pendingStreamEventsRef.current;
    pendingStreamEventsRef.current = [];
    const changedByChat = new Map();
    const baseRef = agentStatesRef?.current || {};
    if (batch && batch.length > 0) {
      for (let i = 0; i < batch.length; i += 1) {
        const item = batch[i];
        const cid = item.chatId;
        const cur = changedByChat.has(cid) ? changedByChat.get(cid) : (baseRef[cid] || EMPTY_AGENT_STATE);
        const updated = applyStreamEventToAgentState(cur, item.ev);
        if (updated !== cur) changedByChat.set(cid, updated);
      }
    }
    // 显式使用 !== undefined 与权威时间线数组判断，彻底杜绝 reset 后被旧思考/旧正文/旧时间线复活
    for (const [cid, data] of flushedPoolData.entries()) {
      const cur = changedByChat.has(cid) ? changedByChat.get(cid) : (baseRef[cid] || EMPTY_AGENT_STATE);
      const nextLiveText = data.liveText !== undefined ? data.liveText : (cur.liveText || '');
      const nextLiveThinking = data.liveThinking !== undefined ? data.liveThinking : (cur.liveThinking || '');
      const nextLiveTimeline = Array.isArray(data.liveTimeline) ? data.liveTimeline : (cur.liveTimeline || []);
      if (
        nextLiveText !== cur.liveText
        || nextLiveThinking !== cur.liveThinking
        || nextLiveTimeline !== cur.liveTimeline
      ) {
        changedByChat.set(cid, {
          ...cur,
          liveText: nextLiveText,
          liveThinking: nextLiveThinking,
          liveTimeline: nextLiveTimeline,
        });
      }
    }
    if (changedByChat.size === 0) return baseRef;
    const nextSnapshot = { ...baseRef };
    for (const [cid, updated] of changedByChat.entries()) {
      nextSnapshot[cid] = updated;
    }
    if (agentStatesRef) {
      agentStatesRef.current = nextSnapshot;
    }
    setAgentStatesBySession((prev) => {
      let next = prev;
      for (const [cid, updated] of changedByChat.entries()) {
        if (next[cid] !== updated) {
          if (next === prev) next = { ...prev };
          next[cid] = updated;
        }
      }
      return next;
    });
    return nextSnapshot;
  }, [agentStatesRef, setAgentStatesBySession, flushChatStreamPool]);

  const enqueueStreamEvent = useCallback((chatId, ev) => {
    if (!chatId || !ev) return;
    pendingStreamEventsRef.current.push({ chatId, ev });
    if (rafIdRef.current) return;
    const schedule = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : (cb) => setTimeout(cb, 16);
    rafIdRef.current = schedule(() => {
      rafIdRef.current = 0;
      flushStreamBuffer();
    });
  }, [flushStreamBuffer]);

  useEffect(() => () => {
    if (rafIdRef.current) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafIdRef.current);
      else clearTimeout(rafIdRef.current);
      rafIdRef.current = 0;
    }
    pendingStreamEventsRef.current = [];
    for (const pool of streamPoolsRef.current.values()) {
      pool.disposed = true;
      stopPoolRaf(pool);
      pool.textBuf.dispose();
      pool.thinkBuf.dispose();
    }
    streamPoolsRef.current.clear();
  }, []);

  // 全局订阅主进程 Agent 流式事件（严格按 turnSid -> targetChatId 隔离分流）
  useEffect(() => {
    if (!hasElectron || !window.zaowuAPI.onAgentEvent) return undefined;
    return window.zaowuAPI.onAgentEvent((ev) => {
      if (!ev || !ev.sessionId) return;
      const targetChatId = turnToChatIdRef.current.get(ev.sessionId);
      if (!targetChatId) return;
      const liveTurnSid = activeTurnSidRef.current.get(targetChatId);
      if (liveTurnSid && liveTurnSid !== ev.sessionId) return;
      const isForeground = activeSessionRef.current?.id === targetChatId;

      const eventPool = getOrCreateStreamPool(targetChatId);
      const evTurnId = ev.turnId || ev.sessionId;
      if (eventPool.turnId && eventPool.turnId !== evTurnId) {
        eventPool.turnId = evTurnId;
        eventPool.lastSeq = 0;
        eventPool.activeSegmentId = '';
      } else if (!eventPool.turnId && evTurnId) {
        eventPool.turnId = evTurnId;
      }
      if (typeof ev.seq === 'number' && ev.seq > 0) {
        if (ev.seq <= eventPool.lastSeq) return;
        eventPool.lastSeq = ev.seq;
      }

      if (ev.type === 'agent:text_delta') {
        const delta = ev.delta || '';
        if (!delta) return;
        if (ev.newSegment && !delta.trim()) return;
        const pool = eventPool;
        const segChanged = Boolean(ev.segmentId && pool.activeSegmentId && ev.segmentId !== pool.activeSegmentId);
        const isSplit = Boolean(ev.newSegment || (segChanged && pool.hasTextSegment));
        const needNewSeg = Boolean(isSplit || !pool.hasTextSegment);
        if (ev.segmentId) pool.activeSegmentId = ev.segmentId;
        if (isSplit) {
          const prevFull = pool.textBuf.flushNow();
          const joined = pool.committedText ? `${pool.committedText}${prevFull}` : prevFull;
          pool.committedText = joined ? `${joined}\n\n` : '';
          pool.rawText = pool.committedText;
          pool.textBuf.reset();
        }
        pool.rawText += delta;
        pool.rawTimeline = appendTimelineText(pool.rawTimeline, delta, isSplit);
        pool.textBuf.push(delta);
        if (pool.textBuf.hasPending()) {
          pool.scheduleFrame();
        } else {
          commitPoolSnapshot(targetChatId, pool);
        }
        if (needNewSeg) {
          pool.hasTextSegment = true;
          enqueueStreamEvent(targetChatId, isSplit && !ev.newSegment ? { ...ev, newSegment: true } : ev);
        }
      } else if (ev.type === 'agent:thinking_delta') {
        const delta = ev.delta || '';
        if (!delta) return;
        const pool = eventPool;
        const needNewThink = !pool.hasThinkSegment;
        if (needNewThink) {
          pool.thinkBuf.reset();
        }
        pool.rawThinking = buildCombinedThinking(
          pool.committedThinkSegments,
          (pool.thinkBuf.getDisplayed() + pool.thinkBuf.getPendingText() + delta),
        );
        pool.rawTimeline = appendTimelineThinking(pool.rawTimeline, delta);
        pool.thinkBuf.push(delta);
        if (pool.thinkBuf.hasPending()) {
          pool.scheduleFrame();
        } else {
          commitPoolSnapshot(targetChatId, pool);
        }
        if (needNewThink) {
          pool.hasThinkSegment = true;
          enqueueStreamEvent(targetChatId, ev);
        }
      } else if (ev.type === 'agent:stream_reset' || ev.type === 'stream:reset') {
        if (ev.segmentId) eventPool.activeSegmentId = ev.segmentId;
        resetStreamPoolSegment(targetChatId);
        pendingStreamEventsRef.current = pendingStreamEventsRef.current.filter(
          (item) => !(item.chatId === targetChatId && (item.ev?.type === 'agent:text_delta' || item.ev?.type === 'agent:thinking_delta')),
        );
        enqueueStreamEvent(targetChatId, ev);
      } else if (ev.type === 'agent:tool_delta' || ev.type === 'stream:tool_delta') {
        patchChatStreamSnapshot(targetChatId, {
          activeToolDelta: {
            toolCallId: ev.toolCallId || ev.id || '',
            toolName: ev.toolName || ev.name || '',
            argsBytes: Number(ev.argsBytes || 0) || 0,
          },
        });
      } else if (ev.type === 'agent:tool_start' && ev.step) {
        const pool = eventPool;
        // 多轮工具切换前按段独立提交文本与思考，杜绝跨工具拼接与重复
        commitActiveTextSegment(pool);
        commitActiveThinkSegment(pool);
        pool.rawTimeline = upsertTimelineToolStep(pool.rawTimeline, ev.step);
        patchChatStreamSnapshot(targetChatId, {
          activeToolDelta: null,
          text: pool.rawText,
          thinking: pool.rawThinking,
          thinkingSegments: pool.committedThinkSegments.length > 0 ? pool.committedThinkSegments.slice() : null,
          lastActivityAt: Date.now(),
        });
        enqueueStreamEvent(targetChatId, ev);
        if (isForeground && ideLayout.autoSlideCanvas !== false) {
          const tn = ev.step.toolName || ev.step.tool || '';
          if (EXPERT_CANVAS_WRITE_TOOLS.has(tn)) {
            setActiveCanvasTarget('expert');
            toggleLeftCanvas(true);
          } else if (INFINITE_CANVAS_WRITE_TOOLS.has(tn)) {
            setActiveCanvasTarget('infinite');
            toggleRightCanvas(true);
          }
        }
      } else if (ev.type === 'agent:tool_progress' && (ev.step || ev.stepId)) {
        // 高频工具进展写入 chatStreamStore，流式期间 App.jsx 零重绘！
        const targetId = ev.step?.id || ev.stepId;
        const progressPatch = {
          ...(ev.progressText !== undefined ? { progressText: ev.progressText } : (ev.step?.progressText !== undefined ? { progressText: ev.step.progressText } : {})),
          ...(ev.progressPercent !== undefined ? { progressPercent: ev.progressPercent } : (ev.step?.progressPercent !== undefined ? { progressPercent: ev.step.progressPercent } : {})),
          ...(ev.outputTail !== undefined ? { outputTail: ev.outputTail } : (ev.step?.outputTail !== undefined ? { outputTail: ev.step.outputTail } : {})),
        };
        const pool = streamPoolsRef.current.get(targetChatId);
        if (pool && ev.step) {
          pool.rawTimeline = upsertTimelineToolStep(pool.rawTimeline, ev.step);
        }
        patchChatToolProgress(targetChatId, targetId, progressPatch);
        patchChatStreamSnapshot(targetChatId, { lastActivityAt: Date.now() });
      } else if (ev.type === 'agent:tool_done' && ev.step) {
        const pool = streamPoolsRef.current.get(targetChatId);
        if (pool) {
          pool.rawTimeline = upsertTimelineToolStep(pool.rawTimeline, ev.step);
          if (ev.step.sopEntry) {
            pool.rawTimeline = upsertTimelineSopEntry(pool.rawTimeline, ev.step.sopEntry);
          }
        }
        patchChatStreamSnapshot(targetChatId, (cur) => {
          const prevMap = cur.toolProgressById && typeof cur.toolProgressById === 'object' ? cur.toolProgressById : null;
          if (!prevMap || !Object.prototype.hasOwnProperty.call(prevMap, ev.step.id)) {
            return { lastActivityAt: Date.now() };
          }
          const nextMap = { ...prevMap };
          delete nextMap[ev.step.id];
          return {
            toolProgressById: Object.keys(nextMap).length > 0 ? nextMap : null,
            lastActivityAt: Date.now(),
          };
        });
        enqueueStreamEvent(targetChatId, ev);
      } else if (ev.type === 'agent-ask-choices') {
        const rawCard = ev.card && typeof ev.card === 'object' ? ev.card : ev;
        const cardObj = {
          ...rawCard,
          interactionId: ev.interactionId || rawCard.interactionId || `ask_${Date.now().toString(36)}`,
          kind: 'ask_user_choices',
          sessionId: ev.sessionId,
          chatId: targetChatId,
          status: 'pending',
        };
        const flushedSnapshot = flushStreamBuffer(targetChatId);
        patchChatStreamSnapshot(targetChatId, {
          agentPhase: { phase: 'waiting_user', statusText: '等待你确认创作偏好', estimatedHint: '' },
        });
        updateChatAgentState(targetChatId, (prev) => {
          const base = flushedSnapshot[targetChatId] || prev;
          return {
            ...base,
            pendingInteraction: cardObj,
            liveGuidedCards: upsertGuidedCard(base.liveGuidedCards, cardObj),
            liveTimeline: upsertTimelineGuidedCard(base.liveTimeline, cardObj),
          };
        });
      } else if (ev.type === 'agent-plan-card') {
        const rawCard = ev.card && typeof ev.card === 'object' ? ev.card : ev;
        const cardObj = {
          ...rawCard,
          interactionId: ev.interactionId || rawCard.interactionId || `plan_${Date.now().toString(36)}`,
          kind: 'present_production_plan',
          sessionId: ev.sessionId,
          chatId: targetChatId,
          status: 'pending',
        };
        const flushedSnapshot = flushStreamBuffer(targetChatId);
        patchChatStreamSnapshot(targetChatId, {
          agentPhase: { phase: 'waiting_user', statusText: '等待你确认拍摄制作计划', estimatedHint: '' },
        });
        updateChatAgentState(targetChatId, (prev) => {
          const base = flushedSnapshot[targetChatId] || prev;
          return {
            ...base,
            pendingInteraction: cardObj,
            liveGuidedCards: upsertGuidedCard(base.liveGuidedCards, cardObj),
            liveTimeline: upsertTimelineGuidedCard(base.liveTimeline, cardObj),
          };
        });
      } else if (ev.type === 'agent:interaction_resolved') {
        if (ev.interactionId) clearInteractionDraft(ev.interactionId);
        const resolvedOpts = {
          interactionId: ev.interactionId,
          kind: ev.kind,
          source: ev.source || 'card',
          response: ev.response || null,
        };
        patchChatStreamSnapshot(targetChatId, {
          agentPhase: { phase: 'thinking', statusText: '已收到确认，正在继续推进', estimatedHint: '' },
        });
        updateChatAgentState(targetChatId, (prev) => ({
          ...prev,
          pendingInteraction: prev.pendingInteraction?.interactionId === ev.interactionId ? null : prev.pendingInteraction,
          liveGuidedCards: resolveGuidedCardInList(prev.liveGuidedCards, resolvedOpts),
          liveTimeline: resolveTimelineGuidedCard(prev.liveTimeline, resolvedOpts),
        }));
      } else if (ev.type === 'agent:interaction_cancelled') {
        if (ev.interactionId) clearInteractionDraft(ev.interactionId);
        const cancelReason = ev.reason || '';
        updateChatAgentState(targetChatId, (prev) => ({
          ...prev,
          pendingInteraction: prev.pendingInteraction?.interactionId === ev.interactionId ? null : prev.pendingInteraction,
          liveGuidedCards: cancelGuidedCardInList(prev.liveGuidedCards, ev.interactionId || '', cancelReason),
          liveTimeline: cancelTimelineGuidedCards(prev.liveTimeline, ev.interactionId || ''),
        }));
      } else if (ev.type === 'agent:sop_entry' && ev.sopEntry) {
        updateChatAgentState(targetChatId, (prev) => ({
          ...prev,
          liveSopEntry: ev.sopEntry,
          liveTimeline: upsertTimelineSopEntry(prev.liveTimeline, ev.sopEntry),
        }));
        refreshAllRef.current?.('', true);
      } else if (ev.type === 'agent:chat_mode_changed' && ev.chatMode) {
        onSessionChatModeChange?.(targetChatId, normalizeChatMode(ev.chatMode));
      } else if (ev.type === 'agent:error') {
        turnErrorMapRef.current.set(ev.sessionId, ev);
        patchChatStreamSnapshot(targetChatId, { waitTelemetry: null, agentPhase: null });
        updateChatAgentState(targetChatId, (prev) => ({
          ...prev,
          lastAgentError: ev,
        }));
      } else if (ev.type === 'agent:llm_wait_status') {
        // 高频等待/重试心跳写入 chatStreamStore，流式期间 App.jsx 零重绘！
        patchChatStreamSnapshot(targetChatId, {
          waitTelemetry: ev.state === 'done' ? null : {
            state: ev.state || 'waiting',
            waitTarget: ev.waitTarget || ev.model || '',
            idleSec: Number(ev.idleSec) || 0,
            payloadKb: ev.payloadKb || 0,
            estimatedTokens: ev.estimatedTokens || 0,
            expectedMaxSec: ev.expectedMaxSec || 45,
            elapsedSec: ev.elapsedSec || 0,
            retryRound: ev.retryRound || 0,
            maxRetries: ev.maxRetries || 10,
            roundWaitSec: ev.roundWaitSec || 0,
            roundTotalSec: ev.roundTotalSec || 30,
            remainSec: ev.remainSec || 0,
            lastError: ev.lastError || '',
          },
        });
      } else if (ev.type === 'agent:paused') {
        patchChatStreamSnapshot(targetChatId, {
          agentPhase: { phase: 'paused', statusText: ev.statusText || '已暂停，已完成步骤、画布产物与阶段检查点均已保留', estimatedHint: '' },
          waitTelemetry: null,
        });
      } else if (ev.type === 'agent:phase_change') {
        // 高频阶段变更写入 chatStreamStore，流式期间 App.jsx 零重绘！
        patchChatStreamSnapshot(targetChatId, {
          agentPhase: { phase: ev.phase, statusText: ev.statusText, estimatedHint: ev.estimatedHint },
        });
      } else if (ev.type === 'agent:plan_update' && ev.plan) {
        const pool = streamPoolsRef.current.get(targetChatId);
        if (pool) pool.rawTimeline = upsertTimelinePlanBoard(pool.rawTimeline, ev.plan);
        enqueueStreamEvent(targetChatId, ev);
      } else if (ev.type === 'agent:canvas_focus') {
        const focusObj = {
          targetCanvas: ev.targetCanvas || '',
          boardId: ev.boardId || '',
          boardTitle: ev.boardTitle || '',
          nodeId: ev.nodeId || '',
          nodeTitle: ev.nodeTitle || '',
          actionLabel: ev.actionLabel || '',
          seq: Date.now(),
        };
        updateChatAgentState(targetChatId, (prev) => ({ ...prev, lastCanvasFocus: focusObj }));
        if (isForeground) {
          const tn = ev.toolName || '';
          const allowSlide = ideLayout.autoSlideCanvas !== false
            && followAgentRef.current
            && (!tn || EXPERT_CANVAS_WRITE_TOOLS.has(tn) || INFINITE_CANVAS_WRITE_TOOLS.has(tn));
          setAgentCanvasFocus(focusObj);
          if (allowSlide && ev.targetCanvas) {
            setActiveCanvasTarget(ev.targetCanvas);
            if (ev.targetCanvas === 'infinite') {
              toggleRightCanvas(true);
            } else if (ev.targetCanvas === 'expert') {
              toggleLeftCanvas(true);
              if (ev.nodeId) setSelectedNodeId(ev.nodeId);
            }
          }
        }
      } else if (ev.type === 'agent:permission_request') {
        updateChatAgentState(targetChatId, (prev) => ({ ...prev, pendingPerm: ev }));
      }
    });
  }, [
    hasElectron,
    activeSessionRef,
    ideLayout.autoSlideCanvas,
    followAgentRef,
    toggleLeftCanvas,
    toggleRightCanvas,
    setActiveCanvasTarget,
    setSelectedNodeId,
    setAgentCanvasFocus,
    refreshAllRef,
    updateChatAgentState,
    enqueueStreamEvent,
    flushStreamBuffer,
    getOrCreateStreamPool,
    resetStreamPoolSegment,
    onSessionChatModeChange,
  ]);

  // 订阅主进程实操录屏视图切换通知（ui:switchDemoView）
  useEffect(() => {
    if (!hasElectron || !window.zaowuAPI?.onSwitchDemoView) return undefined;
    return window.zaowuAPI.onSwitchDemoView((payload) => {
      const target = String(payload?.viewTarget || '').trim();
      if (!target || target === 'current') return;
      if (target === 'model_hub') {
        window.dispatchEvent(new CustomEvent('zaowu:demo-open-settings', { detail: { page: 'model' } }));
        return;
      }
      if (document.querySelector('[role="dialog"][aria-label="系统与全局设置"]')) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      }
      if (target === 'expert_canvas') {
        setActiveCanvasTarget?.('expert');
        toggleLeftCanvas?.(true);
      } else if (target === 'infinite_canvas') {
        setActiveCanvasTarget?.('infinite');
        toggleRightCanvas?.(true);
      } else if (target === 'agent') {
        toggleLeftCanvas?.(false);
        toggleRightCanvas?.(false);
        setActiveCanvasTarget?.('director');
      }
    });
  }, [hasElectron, toggleLeftCanvas, toggleRightCanvas, setActiveCanvasTarget]);

  // 主对话发消息（严格按当前发起对话 ID 绑定，同一批 commit 乐观上屏）
  const handleSendAgentMessage = useCallback(async (rawText, forceFallback = false) => {
    const text = String(rawText || '').trim();
    const curSess = activeSessionRef.current || { id: `chat_${Date.now().toString(36)}`, projectId: activeProjectId || 'proj_ungrouped', title: defaultSessionTitle, messages: [] };
    const targetChatId = curSess.id;
    const curAgentState = agentStatesRef.current[targetChatId] || EMPTY_AGENT_STATE;
    const curAtts = curAgentState.attachments || [];
    if (!text && curAtts.length === 0) {
      showToast?.('请输入创意描述或先挂载参考素材后再发送', 'info');
      return;
    }
    if (curAgentState.assisting) {
      if (curAgentState.pendingInteraction && text) {
        await steerAgentRef.current?.(text);
      }
      return;
    }

    const nextTitle = (curSess.title === '新建创作对话' || curSess.title === 'New creative chat') && text
      ? text.replace(/\s+/g, ' ').slice(0, 22)
      : (curSess.title || '新建创作对话');

    const userMsg = {
      id: `user_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      text: text || '（已挂载本地文件 / 图片 / 文件夹，请解析并处理）',
      attachments: curAtts.map((a) => ({ kind: a.kind, name: a.name, path: a.path || '' })),
      createdAt: new Date().toISOString(),
    };

    const nextMessagesBefore = [...(curSess.messages || []), userMsg];
    const updatedSessBefore = {
      ...curSess,
      projectId: curSess.projectId || activeProjectId || 'proj_ungrouped',
      title: nextTitle,
      messages: nextMessagesBefore,
      updatedAt: new Date().toISOString(),
    };

    const turnSid = `turn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const turnMessageId = `msg_${turnSid}`;
    disposeStreamPool(targetChatId);
    const turnPool = getOrCreateStreamPool(targetChatId);
    turnPool.turnId = turnSid;
    turnPool.messageId = turnMessageId;
    turnToChatIdRef.current.set(turnSid, targetChatId);
    activeTurnSidRef.current.set(targetChatId, turnSid);
    turnErrorMapRef.current.delete(turnSid);

    sessionDataCacheRef.current.set(targetChatId, updatedSessBefore);
    // 先批量更新 React 状态，再通知 store，确保同一 commit 渲染「用户气泡 + 流式占位」
    if (activeSessionRef.current?.id === targetChatId) {
      setActiveSession(updatedSessBefore);
    }
    updateChatAgentState(targetChatId, (prev) => ({
      ...prev,
      turnSid,
      messageId: turnMessageId,
      assisting: true,
      startedAt: Date.now(),
      agentPhase: { phase: 'thinking', statusText: '深度思考与解析诉求', estimatedHint: '' },
      elapsedSec: 0,
      liveThinking: '',
      liveText: '',
      liveTools: [],
      liveTimeline: [],
      livePlan: null,
      pendingPerm: null,
      pendingInteraction: null,
      liveGuidedCards: [],
      liveSopEntry: null,
      lastAgentError: null,
      waitTelemetry: null,
      attachments: [],
    }));
    patchChatStreamSnapshot(targetChatId, {
      turnId: turnSid,
      messageId: turnMessageId,
      text: '',
      thinking: '',
      thinkingSegments: null,
      activeToolDelta: null,
      waitTelemetry: null,
      agentPhase: { phase: 'thinking', statusText: '深度思考与解析诉求', estimatedHint: '' },
      toolProgressById: null,
      resetSeq: 0,
    });
    persistSessionNow(updatedSessBefore);

    const originSop = activeSopRef.current || null;
    const originInputs = originSop ? (sopInputs || {}) : {};
    const originDirectorSkillIds = Array.isArray(curSess.directorSkillIds) ? curSess.directorSkillIds : [];
    const originProjectId = updatedSessBefore.projectId || activeProjectId;
    const originChatMode = normalizeChatMode(updatedSessBefore.chatMode || defaultChatMode || 'agent');
    let committedAtomically = false;

    try {
      const apiFn = window.zaowuAPI.runAgentTurn || window.zaowuAPI.assistAgent;
      const res = await apiFn({
        sessionId: turnSid,
        chatSessionId: targetChatId,
        projectId: originProjectId,
        chatMode: originChatMode,
        sop: originSop,
        userMessage: text,
        attachments: curAtts,
        currentInputs: originInputs,
        directorSkillIds: originDirectorSkillIds,
        history: nextMessagesBefore.slice(0, -1).flatMap((m) => {
          const baseItem = { role: m.role, text: m.text };
          if (m.role !== 'assistant' || !Array.isArray(m.timeline)) return [baseItem];
          const steers = m.timeline
            .filter((it) => it && it.kind === 'user_steer' && String(it.text || '').trim())
            .map((it) => ({ role: 'user', text: `[创作者中途实时引导]：${String(it.text).trim()}` }));
          return steers.length > 0 ? [...steers, baseItem] : [baseItem];
        }),
        summaryMemo: updatedSessBefore.summaryMemo || '',
        summaryUpToCount: updatedSessBefore.summaryUpToCount || 0,
        forceFallback,
      });

      if (abortedTurnIdsRef.current.has(turnSid) || activeTurnSidRef.current.get(targetChatId) !== turnSid) {
        abortedTurnIdsRef.current.delete(turnSid);
        return;
      }

      // 先让缓冲中 <= 60 字的尾字在 <= 80ms 内柔和滑完，再提交完成态
      await drainStreamPoolGracefully(targetChatId);

      // SH06 / AG04: await 返回后严格校验前台会话归属，已切走时绝不覆盖前台画布/sopInputs/运行态
      const isStillForeground = targetChatId === activeSessionRef.current?.id;
      const flushedSnapshot = flushStreamBuffer(targetChatId);
      const finalLive = flushedSnapshot[targetChatId] || agentStatesRef.current[targetChatId] || EMPTY_AGENT_STATE;
      let mergedInputs = originInputs;
      let appliedSop = null;

      if (res?.extractedInputs && typeof res.extractedInputs === 'object') {
        mergedInputs = { ...originInputs, ...res.extractedInputs };
        if (isStillForeground) {
          setSopInputs(mergedInputs);
        }
      }
      const rawFinalToolSteps = Array.isArray(res?.toolSteps) && res.toolSteps.length > 0 ? res.toolSteps : finalLive.liveTools;
      const turnInterrupted = Boolean(res?.aborted || res?.modeUsed === 'aborted' || res?.errorInfo);
      const finalizeReason = turnInterrupted ? 'aborted' : 'done';
      const finalToolSteps = finalizeStaleToolSteps(rawFinalToolSteps, finalizeReason);
      const stepSopEntry = Array.isArray(finalToolSteps)
        ? ([...finalToolSteps].reverse().find((s) => s && s.sopEntry)?.sopEntry || null)
        : null;
      const finalSopEntry = res?.sopEntry || finalLive.liveSopEntry || stepSopEntry || null;
      const persistedSopPath = String(finalSopEntry?.filePath || '').trim();

      if (res?.patchedSop) {
        appliedSop = isStillForeground
          ? handleApplyPatchedSop(res.patchedSop, { persistedFilePath: persistedSopPath })
          : res.patchedSop;
      } else if (res?.blueprint) {
        appliedSop = isStillForeground
          ? handleApplyBlueprint(res.blueprint, { persistedFilePath: persistedSopPath })
          : res.blueprint;
      }

      if (finalSopEntry || (res?.modeUsed && res.modeUsed !== 'live')) {
        await refreshAllRef.current?.('', true);
      }
      if (res?.autoStart) {
        const targetSop = appliedSop || (isStillForeground ? activeSopRef.current : originSop);
        await handleStartRun('', targetSop, mergedInputs, {
          sessionId: targetChatId,
          projectId: originProjectId,
        });
      }

      const shortModel = formatShortModelName(res?.modelUsed || slots.llm || '');
      const modeTag = res?.modeUsed === 'live'
        ? shortModel
        : ((res?.modeUsed === 'fallback' || res?.protocolLabel === '离线基础模式') ? '离线基础模式' : '');

      const isPausedResult = Boolean(res?.paused || res?.modeUsed === 'paused');
      const finalReply = res?.reply || (isPausedResult ? '已暂停当前执行；已完成步骤、画布产物与阶段检查点均已保留，可继续未完成节点。' : (finalLive.liveText || '已完成本轮调度。'));
      const finalReasoning = res?.reasoning || finalLive.liveThinking || '';
      const finalPlanSteps = finalizeStalePlan(res?.planSteps || finalLive.livePlan || null, finalizeReason);
      const baseTimeline = Array.isArray(res?.timeline) && res.timeline.length > 0
        ? res.timeline
        : buildFallbackTimeline({
            liveTimeline: finalLive.liveTimeline,
            reasoning: finalReasoning,
            toolSteps: finalToolSteps,
            planSteps: finalPlanSteps,
            reply: finalReply,
          });
      const pendingOptSteers = (Array.isArray(finalLive.liveTimeline) ? finalLive.liveTimeline : [])
        .filter((it) => it && it.kind === 'user_steer' && it.optimistic === true)
        .filter((it) => !baseTimeline.some((b) => b && b.kind === 'user_steer' && String(b.text || '').trim() === String(it.text || '').trim()));
      let mergedTimeline = baseTimeline.slice();
      for (const optItem of pendingOptSteers) {
        mergedTimeline = appendTimelineUserSteer(mergedTimeline, {
          id: optItem.id,
          text: optItem.text,
          createdAt: optItem.createdAt,
        });
      }
      const archivedTimeline = finalizeStaleTimeline(mergedTimeline, finalizeReason);
      const archivedGuidedCards = normalizeArchivedGuidedCards(res?.interactions, finalLive.liveGuidedCards);

      const assistantMsg = {
        id: turnMessageId,
        role: 'assistant',
        text: finalReply,
        reasoning: finalReasoning,
        toolSteps: finalToolSteps,
        timeline: archivedTimeline,
        planSteps: finalPlanSteps,
        guidedCards: archivedGuidedCards.length > 0 ? archivedGuidedCards : undefined,
        sopEntry: finalSopEntry || null,
        fallbackNotice: res?.fallbackNotice || null,
        blueprint: res?.blueprint || null,
        patchedSop: res?.patchedSop || null,
        mediaArtifact: res?.mediaArtifact || null,
        suggestView: res?.suggestView || '',
        suggestLabel: res?.suggestLabel || '',
        quickReplies: Array.isArray(res?.quickReplies) ? res.quickReplies : [],
        modeTag: isPausedResult ? '已暂停' : modeTag,
        paused: isPausedResult || undefined,
        createdAt: new Date().toISOString(),
      };

      const nextSopObj = finalSopEntry?.sop || res?.patchedSop || res?.blueprint || null;
      const sessionPatch = {};
      if (nextSopObj && Array.isArray(nextSopObj.nodes) && nextSopObj.nodes.length > 0) {
        sessionPatch.sopSnapshot = JSON.parse(JSON.stringify(nextSopObj));
        sessionPatch.sopId = nextSopObj.meta?.id || finalSopEntry?.sopId || updatedSessBefore.sopId || '';
        sessionPatch.sopName = nextSopObj.meta?.name || finalSopEntry?.sopName || updatedSessBefore.sopName || '';
        if (finalSopEntry?.filePath) sessionPatch.sopPath = finalSopEntry.filePath;
      }
      if (res?.extractedInputs && typeof res.extractedInputs === 'object') {
        sessionPatch.sopInputs = mergedInputs;
      }

      if (res?.finalChatMode && res.finalChatMode !== originChatMode) {
        sessionPatch.chatMode = normalizeChatMode(res.finalChatMode);
        onSessionChatModeChange?.(targetChatId, sessionPatch.chatMode);
      }

      // 关键：先构造好落盘对象（暂不单独触发前台 setActiveSession），然后在同一同步回调内原子提交，
      // 彻底消灭 turn:done 双份 AI 回复叠闪！
      const savedSess = await appendMessagesToTargetSession(
        targetChatId,
        [assistantMsg],
        updatedSessBefore,
        Object.keys(sessionPatch).length > 0 ? sessionPatch : null,
        { deferForegroundSet: true },
      );

      // 原子交接（1 次 React commit）
      const latestChatState = agentStatesRef.current[targetChatId] || EMPTY_AGENT_STATE;
      const stillFg = targetChatId === activeSessionRef.current?.id;
      const pendingQ = latestChatState.queuedMessages || [];
      const [nextItem, ...restQ] = pendingQ;
      const canSend = Boolean(nextItem?.text) && stillFg;

      if (savedSess && stillFg) {
        setActiveSession(savedSess);
      }
      updateChatAgentState(targetChatId, (prev) => ({
        ...prev,
        turnSid: '',
        messageId: '',
        assisting: false,
        startedAt: 0,
        agentPhase: null,
        liveThinking: '',
        liveText: '',
        liveTools: [],
        liveTimeline: [],
        pendingPerm: null,
        pendingInteraction: null,
        liveGuidedCards: [],
        liveSopEntry: null,
        lastCanvasFocus: null,
        lastAgentError: null,
        waitTelemetry: null,
        queuedMessages: canSend ? restQ : pendingQ,
      }));
      disposeStreamPool(targetChatId);
      committedAtomically = true;
      if (canSend) {
        setTimeout(() => sendAgentMessageRef.current?.(nextItem.text), 40);
      }
    } catch (err) {
      if (abortedTurnIdsRef.current.has(turnSid) || activeTurnSidRef.current.get(targetChatId) !== turnSid) {
        abortedTurnIdsRef.current.delete(turnSid);
        return;
      }
      const errMsgStr = stripIpcErrorPrefix(err?.message || String(err || '')) || '请求异常';
      const isAborted = err?.name === 'AbortError'
        || err?.aborted === true
        || /已由用户中止|用户已取消|已取消该|AbortError|aborted/i.test(errMsgStr);
      const catchReason = isAborted ? 'aborted' : 'error';
      const flushedSnapshot = flushStreamBuffer(targetChatId);
      const finalLive = flushedSnapshot[targetChatId] || agentStatesRef.current[targetChatId] || EMPTY_AGENT_STATE;
      const structuredErr = turnErrorMapRef.current.get(turnSid)
        || finalLive.lastAgentError
        || (err && typeof err === 'object' && (err.errorCode || err.errorTitle || err.errorCategory)
          ? {
              errorCode: err.errorCode || '',
              errorCategory: err.errorCategory || '',
              errorTitle: err.errorTitle || '',
              errorDetail: err.errorDetail || '',
              rawError: err.rawError || errMsgStr,
              fastStopped: Boolean(err.fastStopped),
              hasFallbackModel: Boolean(err.hasFallbackModel),
              suggestedActions: Array.isArray(err.suggestedActions) ? err.suggestedActions : [],
            }
          : null);
      const archivedGuidedCards = normalizeArchivedGuidedCards(
        null,
        cancelGuidedCardInList(finalLive.liveGuidedCards || []),
      );

      const fallbackReply = isAborted
        ? (finalLive.liveText || '已停止当前执行。')
        : (structuredErr?.errorTitle || errMsgStr);
      const cleanedTools = finalizeStaleToolSteps(finalLive.liveTools || [], catchReason);
      const cleanedPlan = finalizeStalePlan(finalLive.livePlan || null, catchReason);
      const fallbackTimeline = finalizeStaleTimeline(
        buildFallbackTimeline({
          liveTimeline: cancelTimelineGuidedCards(finalLive.liveTimeline),
          reasoning: finalLive.liveThinking || '',
          toolSteps: cleanedTools,
          planSteps: cleanedPlan,
          reply: isAborted ? fallbackReply : '',
        }),
        catchReason,
      );
      const fallbackMsg = isAborted
        ? {
            id: turnMessageId,
            role: 'assistant',
            text: fallbackReply,
            reasoning: finalLive.liveThinking || '',
            toolSteps: cleanedTools,
            timeline: fallbackTimeline,
            guidedCards: archivedGuidedCards.length > 0 ? archivedGuidedCards : undefined,
            planSteps: cleanedPlan,
            modeTag: '已手工中止',
            createdAt: new Date().toISOString(),
          }
        : {
            id: turnMessageId,
            role: 'assistant',
            text: fallbackReply,
            reasoning: finalLive.liveThinking || '',
            toolSteps: cleanedTools,
            timeline: fallbackTimeline,
            planSteps: cleanedPlan,
            guidedCards: archivedGuidedCards.length > 0 ? archivedGuidedCards : undefined,
            isError: true,
            errorInfo: structuredErr || { rawError: errMsgStr },
            failedPrompt: text,
            createdAt: new Date().toISOString(),
          };
      const savedSess = await appendMessagesToTargetSession(
        targetChatId,
        [fallbackMsg],
        updatedSessBefore,
        null,
        { deferForegroundSet: true },
      );
      const stillFg = targetChatId === activeSessionRef.current?.id;
      if (savedSess && stillFg) {
        setActiveSession(savedSess);
      }
      updateChatAgentState(targetChatId, (prev) => ({
        ...prev,
        turnSid: '',
        messageId: '',
        assisting: false,
        startedAt: 0,
        agentPhase: null,
        liveThinking: '',
        liveText: '',
        liveTools: [],
        liveTimeline: [],
        pendingPerm: null,
        pendingInteraction: null,
        liveGuidedCards: [],
        liveSopEntry: null,
        lastCanvasFocus: null,
        lastAgentError: null,
        waitTelemetry: null,
      }));
      disposeStreamPool(targetChatId);
      committedAtomically = true;
    } finally {
      turnToChatIdRef.current.delete(turnSid);
      if (activeTurnSidRef.current.get(targetChatId) === turnSid) activeTurnSidRef.current.delete(targetChatId);
      turnErrorMapRef.current.delete(turnSid);
      const latestChatState = agentStatesRef.current[targetChatId] || EMPTY_AGENT_STATE;
      const isForeground = activeSessionRef.current?.id === targetChatId;
      if (!latestChatState.turnSid || latestChatState.turnSid === turnSid) {
        if (isForeground) {
          setAgentCanvasFocus({
            targetCanvas: '',
            boardId: '',
            boardTitle: '',
            nodeId: '',
            nodeTitle: '',
            actionLabel: '',
            seq: Date.now(),
          });
        }
        updateChatAgentState(targetChatId, (prev) => (prev.lastCanvasFocus ? { ...prev, lastCanvasFocus: null } : prev));
      }
      if (!committedAtomically && latestChatState.turnSid === turnSid) {
        disposeStreamPool(targetChatId);
        const pendingQ = latestChatState.queuedMessages || [];
        const [nextItem, ...restQ] = pendingQ;
        const canSend = Boolean(nextItem?.text) && isForeground;
        updateChatAgentState(targetChatId, (prev) => ({
          ...prev,
          turnSid: '',
          messageId: '',
          assisting: false,
          startedAt: 0,
          agentPhase: null,
          liveThinking: '',
          liveText: '',
          liveTools: [],
          liveTimeline: [],
          pendingPerm: null,
          pendingInteraction: null,
          liveGuidedCards: [],
          liveSopEntry: null,
          lastCanvasFocus: null,
          lastAgentError: null,
          waitTelemetry: null,
          queuedMessages: canSend ? restQ : pendingQ,
        }));
        if (canSend) {
          setTimeout(() => sendAgentMessageRef.current?.(nextItem.text), 40);
        }
      }
    }
  }, [
    activeProjectId,
    activeSessionRef,
    setActiveSession,
    agentStatesRef,
    sessionDataCacheRef,
    sopInputs,
    setSopInputs,
    activeSopRef,
    slots.llm,
    persistSessionNow,
    appendMessagesToTargetSession,
    handleApplyPatchedSop,
    handleApplyBlueprint,
    refreshAllRef,
    handleStartRun,
    updateChatAgentState,
    flushStreamBuffer,
    drainStreamPoolGracefully,
    getOrCreateStreamPool,
    disposeStreamPool,
    defaultChatMode,
    defaultSessionTitle,
    onSessionChatModeChange,
    setAgentCanvasFocus,
    showToast,
  ]);

  sendAgentMessageRef.current = handleSendAgentMessage;

  const handleResolvePermission = useCallback(async (requestId, decision) => {
    if (!hasElectron || !window.zaowuAPI.resolveAgentPermission) return;
    const chatId = activeSessionRef.current?.id || 'chat_default';
    await window.zaowuAPI.resolveAgentPermission({ requestId, decision });
    updateChatAgentState(chatId, { pendingPerm: null });
  }, [hasElectron, activeSessionRef, updateChatAgentState]);

  const handleRespondInteraction = useCallback(async (interactionId, payload = {}, meta = {}) => {
    const chatId = activeSessionRef.current?.id || 'chat_default';
    const curState = agentStatesRef.current[chatId] || EMPTY_AGENT_STATE;
    const pending = curState.pendingInteraction;
    if (!pending || (interactionId && pending.interactionId !== interactionId)) {
      return { ok: false, error: '该确认项已失效或已处理' };
    }

    const targetId = pending.interactionId;
    const kind = pending.kind || meta.kind || 'ask_user_choices';
    const source = meta.source || 'card';
    const isCancel = Boolean(payload?.cancelled);

    // 保留回滚快照：仅在主进程确认接收后才清草稿，失败则恢复卡片与草稿
    const rollbackPending = pending;
    const rollbackCards = Array.isArray(curState.liveGuidedCards) ? curState.liveGuidedCards : [];
    const rollbackTimeline = Array.isArray(curState.liveTimeline) ? curState.liveTimeline : [];

    patchChatStreamSnapshot(chatId, {
      agentPhase: {
        phase: 'thinking',
        statusText: isCancel
          ? '已取消确认，正在收口当前步骤'
          : (kind === 'present_production_plan'
            ? (payload?.approved ? '已批准开拍，正在推进制作' : '已提交修改意见，正在更新计划')
            : '已收到选择，正在整理制作方案'),
        estimatedHint: '',
      },
    });
    updateChatAgentState(chatId, (prev) => ({
      ...prev,
      pendingInteraction: prev.pendingInteraction?.interactionId === targetId ? null : prev.pendingInteraction,
      liveGuidedCards: isCancel
        ? cancelGuidedCardInList(prev.liveGuidedCards, targetId, 'user_cancelled')
        : resolveGuidedCardInList(prev.liveGuidedCards, {
            interactionId: targetId,
            kind,
            source,
            response: payload,
          }),
      liveTimeline: isCancel
        ? cancelTimelineGuidedCards(prev.liveTimeline, targetId)
        : resolveTimelineGuidedCard(prev.liveTimeline, {
            interactionId: targetId,
            kind,
            source,
            response: payload,
          }),
    }));

    if (hasElectron && window.zaowuAPI?.respondAgentInteraction) {
      try {
        const res = await window.zaowuAPI.respondAgentInteraction({
          chatId,
          sessionId: curState.turnSid || pending.sessionId || '',
          interactionId: targetId,
          payload,
        });
        if (res && res.ok === false) {
          const errMsg = res.error || '提交交互确认失败，草稿已保留';
          updateChatAgentState(chatId, (prev) => ({
            ...prev,
            pendingInteraction: rollbackPending,
            liveGuidedCards: rollbackCards,
            liveTimeline: rollbackTimeline,
          }));
          showToast?.(errMsg, 'warn');
          return { ok: false, error: errMsg };
        }
      } catch (err) {
        const errMsg = stripIpcErrorPrefix(err?.message) || '提交交互确认失败，草稿已保留';
        updateChatAgentState(chatId, (prev) => ({
          ...prev,
          pendingInteraction: rollbackPending,
          liveGuidedCards: rollbackCards,
          liveTimeline: rollbackTimeline,
        }));
        showToast?.(errMsg, 'err');
        return { ok: false, error: errMsg };
      }
    }

    clearInteractionDraft(targetId);
    if (kind === 'present_production_plan' && payload?.approved) {
      onSessionChatModeChange?.(chatId, 'agent');
    }
    return { ok: true };
  }, [hasElectron, activeSessionRef, agentStatesRef, updateChatAgentState, onSessionChatModeChange, showToast]);

  const handleSteerAgent = useCallback(async (rawText) => {
    const clean = String(rawText || '').trim();
    if (!clean) {
      showToast?.('请输入内容后再发送', 'info');
      return;
    }
    const chatId = activeSessionRef.current?.id || 'chat_default';
    const curState = agentStatesRef.current[chatId] || EMPTY_AGENT_STATE;
    const sid = curState.turnSid;
    if (!sid || !curState.assisting) {
      sendAgentMessageRef.current?.(clean);
      return;
    }

    // 当当前会话正挂起 Ask 问答卡或拍摄计划卡时，0ms 乐观清掉卡片 + 写答复气泡，后台异步落盘！
    const pending = curState.pendingInteraction;
    if (pending && pending.interactionId) {
      const kind = pending.kind || 'ask_user_choices';
      const userAnswerMsg = {
        role: 'user',
        text: clean,
        createdAt: new Date().toISOString(),
      };
      clearInteractionDraft(pending.interactionId);

      const responsePayload = kind === 'present_production_plan'
        ? { approved: false, feedback: clean }
        : { answers: {}, customText: clean, freeText: clean };

      patchChatStreamSnapshot(chatId, {
        agentPhase: {
          phase: 'thinking',
          statusText: kind === 'present_production_plan' ? '已收到修改意见，正在调整拍摄计划' : '已收到文字回答，继续推进',
          estimatedHint: '',
        },
      });
      updateChatAgentState(chatId, (prev) => ({
        ...prev,
        pendingInteraction: prev.pendingInteraction?.interactionId === pending.interactionId ? null : prev.pendingInteraction,
        liveGuidedCards: resolveGuidedCardInList(prev.liveGuidedCards, {
          interactionId: pending.interactionId,
          kind,
          source: 'free_text',
          response: responsePayload,
        }),
        liveTimeline: resolveTimelineGuidedCard(prev.liveTimeline, {
          interactionId: pending.interactionId,
          kind,
          source: 'free_text',
          response: responsePayload,
        }),
      }));

      // 后台落盘（不阻塞 UI 瞬间反馈）
      appendMessagesToTargetSession(chatId, [userAnswerMsg]).catch(() => {
        showToast?.('答复记录落盘失败，请留意历史消息', 'warn');
      });

      let intercepted = false;
      if (hasElectron && window.zaowuAPI?.steerAgentTurn) {
        try {
          const steerRes = await window.zaowuAPI.steerAgentTurn({ sessionId: sid, message: clean });
          intercepted = Boolean(steerRes?.interceptedInteraction);
        } catch {}
      }
      if (!intercepted && hasElectron && window.zaowuAPI?.respondAgentInteraction) {
        await window.zaowuAPI.respondAgentInteraction({
          chatId,
          sessionId: sid,
          interactionId: pending.interactionId,
          payload: responsePayload,
        }).catch(() => {});
      }
      showToast?.(
        kind === 'present_production_plan'
          ? '已将你的文字提交为拍摄计划修改意见'
          : '已将你的文字提交为本次问答答复',
        'ok',
      );
      return;
    }

    const steerCreatedAt = new Date().toISOString();
    const steerUiId = `steer_ui_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    updateChatAgentState(chatId, (prev) => ({
      ...prev,
      liveTimeline: appendTimelineUserSteer(prev.liveTimeline, {
        id: steerUiId,
        text: clean,
        createdAt: steerCreatedAt,
        optimistic: true,
      }),
    }));
    const activePool = streamPoolsRef.current.get(chatId);
    if (activePool) {
      activePool.rawTimeline = appendTimelineUserSteer(activePool.rawTimeline, {
        id: steerUiId,
        text: clean,
        createdAt: steerCreatedAt,
        optimistic: true,
      });
    }
    if (hasElectron && window.zaowuAPI?.steerAgentTurn) {
      await window.zaowuAPI.steerAgentTurn({ sessionId: sid, message: clean }).catch(() => {});
    }
    showToast('已即时注入引导指令，造物 Agent 将按新方向继续执行', 'ok');
  }, [hasElectron, activeSessionRef, agentStatesRef, appendMessagesToTargetSession, updateChatAgentState, showToast]);

  steerAgentRef.current = handleSteerAgent;

  const handleQueueMessage = useCallback((rawText) => {
    const clean = String(rawText || '').trim();
    if (!clean) return;
    const chatId = activeSessionRef.current?.id || 'chat_default';
    updateChatAgentState(chatId, (prev) => ({
      ...prev,
      queuedMessages: [...(prev.queuedMessages || []), { id: `q_${Date.now().toString(36)}`, text: clean }],
    }));
    showToast('已加入发送队列，当前轮次完成后将自动发送', 'info');
  }, [activeSessionRef, updateChatAgentState, showToast]);

  const handleCancelQueuedMessage = useCallback((qid) => {
    const chatId = activeSessionRef.current?.id || 'chat_default';
    updateChatAgentState(chatId, (prev) => ({
      ...prev,
      queuedMessages: (prev.queuedMessages || []).filter((item) => item.id !== qid),
    }));
  }, [activeSessionRef, updateChatAgentState]);

  const handlePauseAgent = useCallback(async () => {
    const chatId = activeSessionRef.current?.id || 'chat_default';
    const curState = agentStatesRef.current[chatId] || EMPTY_AGENT_STATE;
    const sid = curState.turnSid;
    if (!sid || !curState.assisting) return;
    patchChatStreamSnapshot(chatId, {
      agentPhase: { phase: 'paused', statusText: '正在暂停并保留当前进度与检查点...', estimatedHint: '' },
    });
    try {
      const res = hasElectron ? await window.zaowuAPI?.pauseAgentTurn?.({ sessionId: sid }) : null;
      if (res && res.ok === false) {
        patchChatStreamSnapshot(chatId, {
          agentPhase: { phase: 'thinking', statusText: '当前任务已结束，无需暂停', estimatedHint: '' },
        });
      }
    } catch {
      patchChatStreamSnapshot(chatId, {
        agentPhase: { phase: 'thinking', statusText: '暂停请求未送达，当前任务仍在继续', estimatedHint: '' },
      });
    }
  }, [hasElectron, activeSessionRef, agentStatesRef]);

  const handleAbortAgent = useCallback(() => {
    const chatId = activeSessionRef.current?.id || 'chat_default';
    const flushedSnapshot = flushStreamBuffer(chatId);
    const curState = flushedSnapshot[chatId] || agentStatesRef.current[chatId] || EMPTY_AGENT_STATE;
    const sid = curState.turnSid;
    if (sid) {
      abortedTurnIdsRef.current.add(sid);
      activeTurnSidRef.current.delete(chatId);
      turnToChatIdRef.current.delete(sid);
      turnErrorMapRef.current.delete(sid);
    }
    if (curState.pendingInteraction?.interactionId) {
      clearInteractionDraft(curState.pendingInteraction.interactionId);
    }

    if (curState.assisting) {
      const stopReply = curState.liveText || '已停止当前执行。';
      const abortedCards = normalizeArchivedGuidedCards(
        null,
        cancelGuidedCardInList(curState.liveGuidedCards || []),
      );
      const finalizedTools = finalizeStaleToolSteps(curState.liveTools || [], 'aborted');
      const finalizedPlan = finalizeStalePlan(curState.livePlan || null, 'aborted');
      const finalizedTimeline = finalizeStaleTimeline(
        buildFallbackTimeline({
          liveTimeline: cancelTimelineGuidedCards(curState.liveTimeline),
          reasoning: curState.liveThinking || '',
          toolSteps: finalizedTools,
          planSteps: finalizedPlan,
          reply: stopReply,
        }),
        'aborted',
      );
      const stopMsg = {
        id: curState.messageId || `msg_${sid || Date.now().toString(36)}`,
        role: 'assistant',
        text: stopReply,
        reasoning: curState.liveThinking || '',
        toolSteps: finalizedTools,
        timeline: finalizedTimeline,
        guidedCards: abortedCards.length > 0 ? abortedCards : undefined,
        planSteps: finalizedPlan,
        modeTag: '已手工中止',
        createdAt: new Date().toISOString(),
      };
      // 原子交接：先延迟前台写入，待同步清理 assisting 后一并刷新，防停止瞬间闪空
      appendMessagesToTargetSession(chatId, [stopMsg], null, null, { deferForegroundSet: true })
        .then((savedSess) => {
          if (savedSess && activeSessionRef.current?.id === chatId) {
            setActiveSession(savedSess);
          }
        })
        .catch(() => {});
    }

    disposeStreamPool(chatId);

    setAgentCanvasFocus({
      targetCanvas: '',
      boardId: '',
      boardTitle: '',
      nodeId: '',
      nodeTitle: '',
      actionLabel: '',
      seq: Date.now(),
    });

    updateChatAgentState(chatId, (prev) => ({
      ...prev,
      turnSid: '',
      messageId: '',
      assisting: false,
      startedAt: 0,
      agentPhase: null,
      liveThinking: '',
      liveText: '',
      liveTools: [],
      liveTimeline: [],
      pendingPerm: null,
      pendingInteraction: null,
      liveGuidedCards: [],
      liveSopEntry: null,
      lastCanvasFocus: null,
      lastAgentError: null,
      waitTelemetry: null,
    }));

    if (hasElectron && window.zaowuAPI?.abortAgentTurn && sid) {
      window.zaowuAPI.abortAgentTurn({ sessionId: sid }).catch(() => {});
    }
  }, [hasElectron, activeSessionRef, agentStatesRef, appendMessagesToTargetSession, updateChatAgentState, flushStreamBuffer, disposeStreamPool, setAgentCanvasFocus]);

  return {
    agentState,
    queuedMessages,
    runningChatIds,
    hasAnyAssisting,
    updateChatAgentState,
    handleSendAgentMessage,
    handleResolvePermission,
    handleRespondInteraction,
    handleSteerAgent,
    handleQueueMessage,
    handleCancelQueuedMessage,
    handlePauseAgent,
    handleAbortAgent,
  };
}
