import { emptyRunState } from './flow-helpers.js';

export function reduceRunEvent(prev, ev, supersededRunIds = null) {
  if (!ev || !ev.type) return prev;
  if (ev.runId && supersededRunIds && supersededRunIds.has(ev.runId)) return prev;
  if (ev.runId && prev.runId && ev.runId !== prev.runId) return prev;
  const nextRunId = prev.runId || ev.runId || '';
  if (ev.type === 'run:started') {
    const nodeIds = Array.isArray(ev.nodeIds) ? ev.nodeIds : [];
    const nextStates = { ...(prev.nodeStates || {}) };
    const nextErrors = { ...(prev.nodeErrors || {}) };
    nodeIds.forEach((id) => {
      const isDone = nextStates[id] === 'done' || Boolean(prev.nodeOutputs?.[id]);
      if (!isDone) {
        nextStates[id] = 'idle';
        delete nextErrors[id];
      } else {
        nextStates[id] = 'done';
      }
    });
    return {
      ...prev,
      runId: nextRunId,
      status: 'running',
      projectOutDir: ev.projectOutDir || prev.projectOutDir,
      nodeStates: nextStates,
      nodeErrors: nextErrors,
      failedNodeId: nodeIds.includes(prev.failedNodeId) || Object.keys(nextErrors).length === 0 ? '' : prev.failedNodeId,
      reviewPending: null,
      error: '',
      unreadCompleted: false,
    };
  }
  if (ev.type === 'node:running') {
    const nextErrors = { ...(prev.nodeErrors || {}) };
    delete nextErrors[ev.nodeId];
    return {
      ...prev,
      runId: nextRunId,
      status: 'running',
      nodeStates: { ...prev.nodeStates, [ev.nodeId]: 'running' },
      nodeErrors: nextErrors,
      error: prev.failedNodeId === ev.nodeId ? '' : prev.error,
      unreadCompleted: false,
    };
  }
  if (ev.type === 'node:waiting_review') {
    return {
      ...prev,
      runId: nextRunId,
      status: 'waiting_review',
      nodeStates: { ...prev.nodeStates, [ev.nodeId]: 'waiting_review' },
      nodeOutputs: { ...prev.nodeOutputs, [ev.nodeId]: ev.output },
      reviewPending: {
        nodeId: ev.nodeId,
        nodeTitle: ev.nodeTitle,
        output: ev.output,
        notice: ev.notice || '',
        rejectTargets: ev.rejectTargets || [],
      },
      unreadCompleted: false,
    };
  }
  if (ev.type === 'node:rejected_loop') {
    const nextStates = { ...prev.nodeStates };
    const nextOutputs = { ...prev.nodeOutputs };
    const resetIds = Array.isArray(ev.resetNodeIds) && ev.resetNodeIds.length > 0
      ? ev.resetNodeIds
      : [ev.fromNodeId, ev.targetNodeId];
    resetIds.forEach((nid) => {
      if (!nid) return;
      nextStates[nid] = 'idle';
      delete nextOutputs[nid];
    });
    // 本次保留复用的节点（独立并行分支 / 已锁定节点）不能被清回 pending，已有产出保持 done。
    const reusedIds = Array.isArray(ev.reusedNodeIds) ? ev.reusedNodeIds : [];
    reusedIds.forEach((nid) => {
      if (!nid || resetIds.includes(nid)) return;
      if (nextOutputs[nid] !== undefined) nextStates[nid] = 'done';
    });
    if (ev.targetNodeId) nextStates[ev.targetNodeId] = 'running';
    return {
      ...prev,
      runId: nextRunId,
      status: 'running',
      reviewPending: null,
      failedNodeId: '',
      error: '',
      nodeStates: nextStates,
      nodeOutputs: nextOutputs,
      unreadCompleted: false,
    };
  }
  if (ev.type === 'node:done') {
    return {
      ...prev,
      runId: nextRunId,
      status: 'running',
      reviewPending: prev.reviewPending?.nodeId === ev.nodeId ? null : prev.reviewPending,
      nodeStates: { ...prev.nodeStates, [ev.nodeId]: 'done' },
      nodeOutputs: { ...prev.nodeOutputs, [ev.nodeId]: ev.output },
    };
  }
  if (ev.type === 'node:error') {
    return {
      ...prev,
      runId: nextRunId,
      status: 'error',
      failedNodeId: ev.nodeId || prev.failedNodeId || '',
      nodeStates: { ...prev.nodeStates, [ev.nodeId]: 'error' },
      nodeErrors: { ...(prev.nodeErrors || {}), [ev.nodeId]: ev.error || '节点执行失败' },
      error: ev.error || '节点执行失败',
      unreadCompleted: false,
    };
  }
  if (ev.type === 'run:completed') {
    return { ...prev, runId: nextRunId, status: 'completed', reviewPending: null, failedNodeId: '', error: '' };
  }
  if (ev.type === 'run:cancelled') {
    return { ...prev, runId: nextRunId, status: 'cancelled', reviewPending: null, unreadCompleted: false };
  }
  if (ev.type === 'run:failed') {
    return {
      ...prev,
      runId: nextRunId,
      status: 'error',
      reviewPending: null,
      failedNodeId: ev.nodeId || prev.failedNodeId || '',
      error: ev.error || prev.error,
      unreadCompleted: false,
    };
  }
  return prev;
}

/**
 * U201: 解析工作流事件归属会话 ID（优先 ev.sessionId，其次 runId -> sessionId 映射，最后按既有运行态表匹配）
 * 若均无法确定归属，返回空字符串，绝不误认领给其他会话。
 */
export function resolveEventSessionId(ev, runToSessionMap = null, stateMap = null) {
  if (!ev || typeof ev !== 'object') return '';
  if (typeof ev.sessionId === 'string' && ev.sessionId.trim()) {
    return ev.sessionId.trim();
  }
  const runId = typeof ev.runId === 'string' ? ev.runId.trim() : '';
  if (!runId) return '';
  if (runToSessionMap) {
    const mapped = typeof runToSessionMap.get === 'function'
      ? runToSessionMap.get(runId)
      : runToSessionMap[runId];
    if (typeof mapped === 'string' && mapped.trim()) return mapped.trim();
  }
  if (stateMap && typeof stateMap === 'object') {
    for (const [sid, st] of Object.entries(stateMap)) {
      if (st && st.runId === runId) return sid;
    }
  }
  return '';
}

/**
 * U201: 按会话严格隔离的工作流事件归约纯函数
 */
export function reduceSessionRunEvent(prevMap, ev, options = {}) {
  const safeMap = prevMap && typeof prevMap === 'object' ? prevMap : {};
  if (!ev || !ev.type) return safeMap;
  const supersededRunIds = options?.supersededRunIds || null;
  if (ev.runId && supersededRunIds && supersededRunIds.has(ev.runId)) return safeMap;

  const sid = resolveEventSessionId(ev, options?.runToSessionMap, safeMap);
  if (!sid) return safeMap;

  const cur = safeMap[sid] || emptyRunState();
  let next = reduceRunEvent(cur, ev, supersededRunIds);
  if (next === cur) return safeMap;

  const activeSessionId = typeof options?.activeSessionId === 'string' ? options.activeSessionId : '';
  if (ev.type === 'run:completed' && activeSessionId && sid !== activeSessionId) {
    next = { ...next, unreadCompleted: true };
  }

  return { ...safeMap, [sid]: next };
}

/**
 * U201: 切入某会话时清除其后台跑完未读角标
 */
export function markSessionRunRead(prevMap, sessionId) {
  const safeMap = prevMap && typeof prevMap === 'object' ? prevMap : {};
  if (!sessionId || !safeMap[sessionId]?.unreadCompleted) return safeMap;
  return {
    ...safeMap,
    [sessionId]: { ...safeMap[sessionId], unreadCompleted: false },
  };
}

/**
 * U201: 计算侧栏会话项状态角标（纯 Token 样式类，零硬编码色值、零 Emoji）
 */
export function getSessionRunBadge(runState, isAgentAssisting = false, isForeground = false) {
  if (runState?.status === 'waiting_review' || Boolean(runState?.reviewPending)) {
    return { kind: 'waiting_review', label: '待审核', badgeCls: 'warn' };
  }
  if (runState?.status === 'running' || isAgentAssisting) {
    return { kind: 'running', label: '运行中', badgeCls: 'acc' };
  }
  if (!isForeground && runState?.status === 'completed' && runState?.unreadCompleted) {
    return { kind: 'unread_completed', label: '已完成', badgeCls: 'ok' };
  }
  return null;
}

/**
 * SH07: 判断 command-bus 远端广播是否属于当前前台会话，防止后台会话改写前台画布或强切视图
 */
export function extractEnvelopeSessionId(envelope) {
  if (!envelope || typeof envelope !== 'object') return '';
  const cand = envelope.sessionId
    || envelope.meta?.sessionId
    || envelope.args?.chatSessionId
    || envelope.args?.sessionId
    || '';
  return typeof cand === 'string' ? cand.trim() : '';
}

export function shouldApplyRemoteCommandEnvelope(envelope, activeSessionId = '') {
  const envSid = extractEnvelopeSessionId(envelope);
  if (!envSid) return true;
  if (!activeSessionId) return true;
  return envSid === activeSessionId;
}
