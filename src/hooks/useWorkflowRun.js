import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { emptyRunState, estimateWorkflowCalls, toFlowNodes, toFlowEdges, buildDefaultInputs } from '../app/flow-helpers.js';
import { resolveEventSessionId, reduceSessionRunEvent } from '../app/run-reducer.js';
import { formatRunToMarkdown, extractFinalHighlight } from '../utils/output-format.js';
import { buildRunCompletionSummary, buildCompletionText } from '../../shared/run-outcome.cjs';

function computeRunCounts(state, sopNodeCount = 0, fallbackTotal = 0) {
  const nodeStates = state?.nodeStates && typeof state.nodeStates === 'object' ? state.nodeStates : {};
  const keys = Object.keys(nodeStates);
  const completedCount = keys.filter((k) => nodeStates[k] === 'done').length;
  const totalCount = Math.max(
    Number(sopNodeCount) || 0,
    Number(state?.totalCount) || 0,
    Number(fallbackTotal) || 0,
    keys.length,
  );
  return { completedCount, totalCount };
}

function isProgressEventType(type) {
  return type === 'node:progress' || type === 'node-progress';
}

function resolveSopPathById(sopId, workflowItems = [], fallbackPath = '') {
  if (fallbackPath) return String(fallbackPath);
  if (!sopId || !Array.isArray(workflowItems)) return '';
  const hit = workflowItems.find((w) => w && w.sop?.meta?.id === sopId);
  return hit?.filePath ? String(hit.filePath) : '';
}

/**
 * 纯函数：校验 SOP 表单必填项，返回缺失字段清单与可读中文提示。
 */
export function validateSopFormInputs(sop, values = {}) {
  const inputDefs = Array.isArray(sop?.inputs) ? sop.inputs : [];
  const safeValues = values && typeof values === 'object' ? values : {};
  const missingFields = [];
  for (const field of inputDefs) {
    if (!field || !field.required) continue;
    const raw = safeValues[field.key] !== undefined ? safeValues[field.key] : (field.defaultValue ?? '');
    if (!String(raw ?? '').trim()) {
      missingFields.push({ key: field.key, label: field.label || field.key });
    }
  }
  const missingLabels = missingFields.map((m) => m.label);
  return {
    ok: missingFields.length === 0,
    missingFields,
    missingLabels,
    errorMessage: missingLabels.length > 0 ? `请先填写必填项：${missingLabels.join('、')}` : '',
  };
}

/**
 * 纯函数：将 SOP 默认值与上次保存草稿合并回填（自动过滤已删除的旧字段，保留新增字段默认值）。
 */
export function mergeSopDraftInputs(sop, savedDraft = null) {
  const defaults = buildDefaultInputs(sop);
  if (!savedDraft || typeof savedDraft !== 'object') return defaults;
  const merged = { ...defaults };
  const inputDefs = Array.isArray(sop?.inputs) ? sop.inputs : [];
  for (const field of inputDefs) {
    if (!field || !field.key) continue;
    if (Object.prototype.hasOwnProperty.call(savedDraft, field.key)) {
      const val = savedDraft[field.key];
      if (val !== undefined && val !== null) {
        merged[field.key] = val;
      }
    }
  }
  return merged;
}

/**
 * 纯函数：扫描 SOP 中各节点对 {{inputs.<key>}} 的模板变量绑定情况。
 */
export function inspectSopInputBindings(sop) {
  const inputDefs = Array.isArray(sop?.inputs) ? sop.inputs : [];
  const validKeys = new Set(inputDefs.map((f) => f?.key).filter(Boolean));
  const bindingsByKey = {};
  for (const key of validKeys) bindingsByKey[key] = [];
  const unboundNodeRefs = [];

  const nodes = Array.isArray(sop?.nodes) ? sop.nodes : [];
  const exprRe = /\{\{\s*inputs\.([a-zA-Z0-9_-]+)\s*\}\}/g;

  for (const node of nodes) {
    if (!node || !node.id) continue;
    const texts = [String(node.systemPrompt || '')];
    if (Array.isArray(node.inputMapping)) {
      node.inputMapping.forEach((m) => {
        if (m && m.source) texts.push(String(m.source));
      });
    }
    const seenForNode = new Set();
    for (const txt of texts) {
      exprRe.lastIndex = 0;
      let match;
      while ((match = exprRe.exec(txt)) !== null) {
        const key = match[1];
        if (!key || seenForNode.has(key)) continue;
        seenForNode.add(key);
        if (validKeys.has(key)) {
          bindingsByKey[key].push(node.id);
        } else {
          unboundNodeRefs.push({ nodeId: node.id, nodeTitle: node.title || node.id, key });
        }
      }
    }
  }

  return { bindingsByKey, unboundNodeRefs };
}

/**
 * 纯函数：从某会话的 runState 派生标准化进度摘要（总进度 + 当前节点分镜级子进度）。
 */
export function buildRunProgressSummary(runState, sop = null) {
  const safe = runState && typeof runState === 'object' ? runState : emptyRunState();
  const sopNodesCount = Array.isArray(sop?.nodes) ? sop.nodes.length : 0;
  const { completedCount, totalCount } = computeRunCounts(safe, sopNodesCount);
  const status = safe.status || 'idle';
  const isWaitingReview = status === 'waiting_review' || Boolean(safe.reviewPending);
  const isRunning = status === 'running' || isWaitingReview;
  const nodeProgress = safe.nodeProgress && typeof safe.nodeProgress === 'object' ? safe.nodeProgress : {};
  const currentNodeId = safe.currentNodeId
    || safe.reviewPending?.nodeId
    || Object.entries(safe.nodeStates || {}).find(([, st]) => st === 'running' || st === 'waiting_review')?.[0]
    || '';
  const currentNode = (sop?.nodes || []).find((n) => n.id === currentNodeId) || null;
  const currentNodeTitle = safe.currentNodeTitle || safe.reviewPending?.nodeTitle || currentNode?.title || '';
  const activeProgress = safe.activeProgress
    || (currentNodeId && nodeProgress[currentNodeId] ? nodeProgress[currentNodeId] : null);

  let percent = 0;
  if (status === 'completed') {
    percent = 100;
  } else if (totalCount > 0) {
    const partialFraction = activeProgress && activeProgress.total > 0
      ? Math.min(0.95, Math.max(0, (Number(activeProgress.current) || 0) / activeProgress.total))
      : 0;
    percent = Math.min(99, Math.round(((completedCount + partialFraction) / totalCount) * 100));
  }

  return {
    sopId: safe.sopId || sop?.meta?.id || '',
    sopName: safe.sopName || sop?.meta?.name || '',
    sopPath: safe.sopPath || '',
    status,
    isRunning,
    isWaitingReview,
    completedCount,
    totalCount,
    percent,
    stepText: totalCount > 0 ? `${completedCount}/${totalCount} ${/^en/i.test(String(typeof document !== 'undefined' ? document.documentElement.lang : '')) ? 'steps' : '步'}` : '',
    shortStepText: totalCount > 0 ? `${completedCount}/${totalCount}` : '',
    currentNodeId,
    currentNodeTitle,
    nodeProgress,
    activeProgress,
    skippedNodeIds: Array.isArray(safe.skippedNodeIds) ? safe.skippedNodeIds : [],
  };
}

/**
 * 纯函数：按 sopId 汇总各会话中的活跃运行与待处理状态，供侧栏 SOP 列表展示后台运行徽标。
 */
export function collectRunningRunsBySopId(runStatesBySession = {}, workflowItems = []) {
  const safeMap = runStatesBySession && typeof runStatesBySession === 'object' ? runStatesBySession : {};
  const result = {};
  const priorityOf = (st) => {
    if (!st) return 0;
    if (st.status === 'waiting_review' || st.reviewPending) return 4;
    if (st.status === 'running') return 3;
    if (st.status === 'error') return 2;
    if (st.status === 'completed' && st.unreadCompleted) return 1;
    return 0;
  };

  for (const [sessionId, state] of Object.entries(safeMap)) {
    if (!state || typeof state !== 'object') continue;
    const pri = priorityOf(state);
    if (pri <= 0) continue;
    const sopId = String(state.sopId || '').trim();
    if (!sopId) continue;

    const existing = result[sopId];
    if (existing && existing._priority > pri) continue;

    const summary = buildRunProgressSummary(state);
    result[sopId] = {
      sessionId,
      runId: state.runId || '',
      sopId,
      sopName: state.sopName || summary.sopName || '',
      sopPath: resolveSopPathById(sopId, workflowItems, state.sopPath || ''),
      status: summary.status,
      isRunning: summary.isRunning,
      isWaitingReview: summary.isWaitingReview,
      completedCount: summary.completedCount,
      totalCount: summary.totalCount,
      percent: summary.percent,
      stepText: summary.stepText,
      shortStepText: summary.shortStepText,
      currentNodeId: summary.currentNodeId,
      currentNodeTitle: summary.currentNodeTitle,
      activeProgress: summary.activeProgress,
      unreadCompleted: Boolean(state.unreadCompleted),
      errorCode: state.errorCode || '',
      _priority: pri,
    };
  }

  Object.values(result).forEach((entry) => {
    delete entry._priority;
  });
  return result;
}

/**
 * 纯函数：将单条工作流事件（含 node:progress / node:skipped / errorCode / sopId）归约至按会话隔离的运行态表。
 */
export function reduceWorkflowSessionState(prevMap, ev, options = {}) {
  const safeMap = prevMap && typeof prevMap === 'object' ? prevMap : {};
  if (!ev || !ev.type) return safeMap;

  const supersededRunIds = options?.supersededRunIds || null;
  if (ev.runId && supersededRunIds && supersededRunIds.has(ev.runId)) return safeMap;

  const targetSessionId = resolveEventSessionId(ev, options?.runToSessionMap, safeMap);
  if (!targetSessionId) return safeMap;

  const prevState = safeMap[targetSessionId] || emptyRunState();
  if (ev.runId && prevState.runId && ev.runId !== prevState.runId) {
    return safeMap;
  }

  const reducedMap = isProgressEventType(ev.type)
    ? safeMap
    : reduceSessionRunEvent(safeMap, ev, {
        supersededRunIds,
        runToSessionMap: options?.runToSessionMap,
        activeSessionId: options?.activeSessionId || '',
      });

  const baseState = reducedMap[targetSessionId] || prevState;
  const runMeta = options?.runMeta || null;
  const sopId = String(ev.sopId || runMeta?.sopId || baseState.sopId || '');
  const sopName = String(ev.sopName || runMeta?.sopName || baseState.sopName || '');
  const sopPath = String(ev.sopPath || runMeta?.sopPath || baseState.sopPath || '');
  const sopNodeCount = Number(runMeta?.sop?.nodes?.length || 0);

  let patch = {
    ...(sopId ? { sopId } : {}),
    ...(sopName ? { sopName } : {}),
    ...(sopPath ? { sopPath } : {}),
  };

  if (ev.type === 'run:started') {
    const startedNodeIds = Array.isArray(ev.nodeIds) ? ev.nodeIds : [];
    const nextProgress = { ...(baseState.nodeProgress || {}) };
    const nextErrorCodes = { ...(baseState.nodeErrorCodes || {}) };
    let nextSkipped = Array.isArray(baseState.skippedNodeIds) ? baseState.skippedNodeIds.slice() : [];
    startedNodeIds.forEach((nid) => {
      delete nextProgress[nid];
      delete nextErrorCodes[nid];
      nextSkipped = nextSkipped.filter((id) => id !== nid);
    });
    const counts = computeRunCounts(baseState, sopNodeCount, ev.totalNodes || ev.totalSteps || startedNodeIds.length);
    patch = {
      ...patch,
      totalCount: counts.totalCount,
      completedCount: counts.completedCount,
      currentNodeId: '',
      currentNodeTitle: '',
      nodeProgress: nextProgress,
      activeProgress: null,
      skippedNodeIds: nextSkipped,
      errorCode: '',
      errorCategory: '',
      nodeErrorCodes: nextErrorCodes,
      activeReject: null,
    };
  } else if (ev.type === 'node:running') {
    const nextProgress = { ...(baseState.nodeProgress || {}) };
    delete nextProgress[ev.nodeId];
    const nextErrorCodes = { ...(baseState.nodeErrorCodes || {}) };
    delete nextErrorCodes[ev.nodeId];
    const counts = computeRunCounts(baseState, sopNodeCount, ev.totalSteps);
    patch = {
      ...patch,
      totalCount: counts.totalCount,
      completedCount: counts.completedCount,
      currentNodeId: ev.nodeId || '',
      currentNodeTitle: ev.nodeTitle || ev.nodeId || '',
      nodeProgress: nextProgress,
      activeProgress: null,
      nodeErrorCodes: nextErrorCodes,
      ...(baseState.failedNodeId === ev.nodeId ? { errorCode: '', errorCategory: '' } : {}),
    };
  } else if (isProgressEventType(ev.type)) {
    const nodeId = String(ev.nodeId || baseState.currentNodeId || '');
    const safeTotal = Math.max(1, Number(ev.total) || 1);
    const safeCurrent = Math.max(0, Math.min(safeTotal, Number(ev.current) || 0));
    const percent = Number.isFinite(Number(ev.percent))
      ? Math.max(0, Math.min(100, Math.round(Number(ev.percent))))
      : Math.round((safeCurrent / safeTotal) * 100);
    const entry = {
      nodeId,
      nodeTitle: String(ev.nodeTitle || baseState.currentNodeTitle || nodeId),
      current: safeCurrent,
      total: safeTotal,
      percent,
      stage: String(ev.stage || ''),
      label: String(ev.label || (safeTotal > 1
      ? (/^en/i.test(String(typeof document !== 'undefined' ? document.documentElement.lang : '')) ? `Running step ${safeCurrent}/${safeTotal}` : `第 ${safeCurrent}/${safeTotal} 步执行中`)
      : (/^en/i.test(String(typeof document !== 'undefined' ? document.documentElement.lang : '')) ? 'Running' : '执行中'))),
      updatedAt: Date.now(),
    };
    const nextProgress = nodeId
      ? { ...(baseState.nodeProgress || {}), [nodeId]: entry }
      : { ...(baseState.nodeProgress || {}) };
    const counts = computeRunCounts(baseState, sopNodeCount);
    patch = {
      ...patch,
      runId: baseState.runId || ev.runId || '',
      status: baseState.status === 'idle' ? 'running' : baseState.status,
      totalCount: counts.totalCount,
      completedCount: counts.completedCount,
      currentNodeId: nodeId || baseState.currentNodeId || '',
      currentNodeTitle: entry.nodeTitle || baseState.currentNodeTitle || '',
      nodeProgress: nextProgress,
      activeProgress: entry,
    };
  } else if (ev.type === 'node:skipped') {
    const nextProgress = { ...(baseState.nodeProgress || {}) };
    if (ev.nodeId) delete nextProgress[ev.nodeId];
    const prevSkipped = Array.isArray(baseState.skippedNodeIds) ? baseState.skippedNodeIds : [];
    const nextSkipped = ev.nodeId && !prevSkipped.includes(ev.nodeId)
      ? [...prevSkipped, ev.nodeId]
      : prevSkipped;
    patch = {
      ...patch,
      nodeProgress: nextProgress,
      activeProgress: baseState.activeProgress?.nodeId === ev.nodeId ? null : (baseState.activeProgress || null),
      skippedNodeIds: nextSkipped,
    };
  } else if (ev.type === 'node:done') {
    const nextProgress = { ...(baseState.nodeProgress || {}) };
    if (ev.nodeId) delete nextProgress[ev.nodeId];
    const prevSkipped = Array.isArray(baseState.skippedNodeIds) ? baseState.skippedNodeIds : [];
    const nextSkipped = ev.skipped && ev.nodeId && !prevSkipped.includes(ev.nodeId)
      ? [...prevSkipped, ev.nodeId]
      : prevSkipped;
    const counts = computeRunCounts(baseState, sopNodeCount);
    patch = {
      ...patch,
      totalCount: counts.totalCount,
      completedCount: counts.completedCount,
      nodeProgress: nextProgress,
      activeProgress: baseState.activeProgress?.nodeId === ev.nodeId ? null : (baseState.activeProgress || null),
      skippedNodeIds: nextSkipped,
    };
  } else if (ev.type === 'node:waiting_review') {
    const counts = computeRunCounts(baseState, sopNodeCount);
    const shouldClearReject = !baseState.activeReject || baseState.activeReject.fromNodeId === ev.nodeId;
    patch = {
      ...patch,
      totalCount: counts.totalCount,
      completedCount: counts.completedCount,
      currentNodeId: ev.nodeId || '',
      currentNodeTitle: ev.nodeTitle || ev.nodeId || '',
      activeProgress: null,
      ...(shouldClearReject && baseState.activeReject ? { activeReject: null } : {}),
    };
  } else if (ev.type === 'node:rejected_loop') {
    const nextProgress = { ...(baseState.nodeProgress || {}) };
    const nextErrorCodes = { ...(baseState.nodeErrorCodes || {}) };
    const resetIds = Array.isArray(ev.resetNodeIds) ? ev.resetNodeIds : [ev.fromNodeId, ev.targetNodeId];
    let nextSkipped = Array.isArray(baseState.skippedNodeIds) ? baseState.skippedNodeIds.slice() : [];
    resetIds.forEach((nid) => {
      if (!nid) return;
      delete nextProgress[nid];
      delete nextErrorCodes[nid];
      nextSkipped = nextSkipped.filter((id) => id !== nid);
    });
    // 保留复用的节点不清进度、不清产出，只清掉可能残留的错误标记。
    const reusedIds = Array.isArray(ev.reusedNodeIds) ? ev.reusedNodeIds : [];
    reusedIds.forEach((nid) => {
      if (!nid || resetIds.includes(nid)) return;
      delete nextErrorCodes[nid];
    });
    const counts = computeRunCounts(baseState, sopNodeCount);
    patch = {
      ...patch,
      totalCount: counts.totalCount,
      completedCount: counts.completedCount,
      currentNodeId: ev.targetNodeId || '',
      nodeProgress: nextProgress,
      activeProgress: null,
      skippedNodeIds: nextSkipped,
      errorCode: '',
      errorCategory: '',
      nodeErrorCodes: nextErrorCodes,
      activeReject: {
        fromNodeId: ev.fromNodeId || '',
        targetNodeId: ev.targetNodeId || '',
      },
    };
  } else if (ev.type === 'node:error' || ev.type === 'run:failed') {
    const errCode = String(ev.errorCode || ev.code || baseState.errorCode || '');
    const errCategory = String(ev.errorCategory || baseState.errorCategory || '');
    const nextErrorCodes = { ...(baseState.nodeErrorCodes || {}) };
    if (ev.nodeId && errCode) nextErrorCodes[ev.nodeId] = errCode;
    const counts = computeRunCounts(baseState, sopNodeCount);
    patch = {
      ...patch,
      totalCount: counts.totalCount,
      completedCount: counts.completedCount,
      activeProgress: null,
      activeReject: null,
      errorCode: errCode,
      errorCategory: errCategory,
      nodeErrorCodes: nextErrorCodes,
    };
  } else if (ev.type === 'run:completed' || ev.type === 'run:cancelled') {
    const counts = computeRunCounts(baseState, sopNodeCount);
    patch = {
      ...patch,
      totalCount: counts.totalCount,
      completedCount: counts.completedCount,
      currentNodeId: '',
      currentNodeTitle: '',
      nodeProgress: {},
      activeProgress: null,
      activeReject: null,
      ...(ev.type === 'run:completed' ? { errorCode: '', errorCategory: '' } : {}),
    };
  }

  return {
    ...reducedMap,
    [targetSessionId]: {
      ...baseState,
      ...patch,
    },
  };
}

export function useWorkflowRun({
  hasElectron,
  activeProjectId,
  runState,
  setRunState,
  runStatesBySessionRef,
  setRunStatesBySession,
  setRunStateForSession,
  activeSop,
  activeSopRef,
  sopInputs,
  setSopInputs,
  setActiveSop,
  workflowItemsRef,
  slotsRef,
  activeSessionRef,
  sessionDataCacheRef,
  appendMessagesToTargetSessionRef,
  loadSessionWithPagingRef,
  setFlowNodes,
  setFlowEdges,
  setSelectedNodeId,
  handleQuickRerunNode,
  handleChangeNode,
  toggleLeftCanvas,
  toggleRightCanvas,
  setActiveCanvasTarget,
  setSyncImagesBatch,
  drillContext,
  setDrillContext,
  startRunRef,
  restoreRunRef,
  requestConfirm,
  showToast,
}) {
  const [runRecords, setRunRecords] = useState([]);
  const [runningRunsBySopId, setRunningRunsBySopId] = useState({});
  const runStateRef = useRef(runState);
  runStateRef.current = runState;
  const supersededRunIdsRef = useRef(new Set());
  const runToSessionRef = useRef(new Map());
  const runMetaByRunIdRef = useRef(new Map());
  const pendingStartSessionQueueRef = useRef([]);

  const syncRunningBySopId = useCallback((nextMap) => {
    setRunningRunsBySopId(collectRunningRunsBySopId(nextMap, workflowItemsRef?.current));
  }, [workflowItemsRef]);

  useEffect(() => {
    syncRunningBySopId(runStatesBySessionRef?.current || {});
  }, [runState, syncRunningBySopId, runStatesBySessionRef]);

  const refreshRunRecords = useCallback(async () => {
    if (!hasElectron || !window.zaowuAPI.listRuns) return;
    try {
      const rows = await window.zaowuAPI.listRuns({ limit: 50 });
      if (Array.isArray(rows)) setRunRecords(rows);
    } catch {}
  }, [hasElectron]);

  const applyRestoredRunDetail = useCallback((detail, sopObj = null, overrideSessionId = '') => {
    if (!detail) return;
    const rawNodeStates = detail.nodeStates || {};
    const mappedStates = {};
    const mappedErrors = {};
    Object.entries(rawNodeStates).forEach(([nid, stObj]) => {
      if (stObj && typeof stObj === 'object') {
        mappedStates[nid] = stObj.status || 'idle';
        if (stObj.error) mappedErrors[nid] = stObj.error;
      } else if (typeof stObj === 'string') {
        mappedStates[nid] = stObj;
      }
    });
    const normStatus = detail.status === 'failed' ? 'error' : (detail.status || 'completed');
    const targetSop = sopObj || activeSopRef.current;
    const sopId = String(detail.sopId || targetSop?.meta?.id || '');
    const sopName = String(detail.sopName || targetSop?.meta?.name || '');
    const sopPath = resolveSopPathById(sopId, workflowItemsRef?.current, targetSop?.filePath || '');
    const reviewNodeId = normStatus === 'waiting_review'
      ? (Object.keys(mappedStates).find((nid) => mappedStates[nid] === 'waiting_review') || '')
      : '';
    const completedCount = Object.values(mappedStates).filter((s) => s === 'done').length;
    const totalCount = Math.max(Array.isArray(targetSop?.nodes) ? targetSop.nodes.length : 0, Object.keys(mappedStates).length);
    const nextRun = {
      status: normStatus,
      runId: detail.runId || '',
      sopId,
      sopName,
      sopPath,
      projectOutDir: detail.projectOutDir || '',
      nodeStates: mappedStates,
      nodeOutputs: detail.nodeOutputs || {},
      nodeErrors: mappedErrors,
      nodeErrorCodes: {},
      nodeProgress: {},
      activeProgress: null,
      skippedNodeIds: [],
      completedCount,
      totalCount,
      currentNodeId: reviewNodeId,
      currentNodeTitle: reviewNodeId ? (rawNodeStates[reviewNodeId]?.title || reviewNodeId) : '',
      failedNodeId: normStatus === 'error'
        ? (Object.keys(mappedErrors)[0] || Object.entries(mappedStates).find(([, s]) => s === 'error')?.[0] || '')
        : '',
      reviewPending: reviewNodeId
        ? {
            nodeId: reviewNodeId,
            nodeTitle: rawNodeStates[reviewNodeId]?.title || reviewNodeId,
            output: (detail.nodeOutputs || {})[reviewNodeId],
            notice: rawNodeStates[reviewNodeId]?.notice || '',
            rejectTargets: rawNodeStates[reviewNodeId]?.rejectTargets || [],
          }
        : null,
      error: detail.error || '',
      errorCode: detail.errorCode || '',
      errorCategory: detail.errorCategory || '',
      unreadCompleted: false,
    };
    const targetSid = overrideSessionId || detail.sessionId || activeSessionRef.current?.id || 'chat_default';
    if (nextRun.runId) {
      runToSessionRef.current.set(nextRun.runId, targetSid);
      if (targetSop) {
        runMetaByRunIdRef.current.set(nextRun.runId, { sessionId: targetSid, sop: targetSop, sopId, sopName, sopPath });
      }
    }
    if (setRunStateForSession) {
      setRunStateForSession(targetSid, nextRun);
    } else {
      setRunState(nextRun);
    }
    syncRunningBySopId({ ...(runStatesBySessionRef?.current || {}), [targetSid]: nextRun });
    if (targetSid === (activeSessionRef.current?.id || 'chat_default')) {
      if (detail.inputs && Object.keys(detail.inputs).length > 0) {
        setSopInputs((prev) => ({ ...prev, ...detail.inputs }));
      }
      if (targetSop) {
        setActiveSop(targetSop);
        setFlowNodes(toFlowNodes(targetSop, slotsRef.current || {}, nextRun, handleQuickRerunNode));
        setFlowEdges(toFlowEdges(targetSop, nextRun));
      }
    }
  }, [activeSopRef, activeSessionRef, workflowItemsRef, runStatesBySessionRef, syncRunningBySopId, setRunStateForSession, setRunState, setSopInputs, setActiveSop, setFlowNodes, setFlowEdges, slotsRef, handleQuickRerunNode]);

  // 订阅主进程工作流实时推送事件（U201/SH05：按 sessionId 严格隔离，绝不串会话或强切前台视图）
  useEffect(() => {
    if (!hasElectron || !window.zaowuAPI.onRunEvent) return undefined;
    return window.zaowuAPI.onRunEvent((ev) => {
      if (!ev || !ev.type) return;
      if (ev.runId && supersededRunIdsRef.current.has(ev.runId)) return;

      let targetSessionId = resolveEventSessionId(ev, runToSessionRef.current, runStatesBySessionRef?.current);
      // 兼容尚未回传 run:start 返回值的极早 run:started 事件：仅认领本端刚登记待配对的会话
      if (!targetSessionId && ev.type === 'run:started' && pendingStartSessionQueueRef.current.length > 0) {
        targetSessionId = pendingStartSessionQueueRef.current.shift() || '';
      }
      if (!targetSessionId) return;

      if (ev.runId) {
        runToSessionRef.current.set(ev.runId, targetSessionId);
      }

      const isForeground = targetSessionId === (activeSessionRef.current?.id || 'chat_default');
      const scopedEvent = ev.sessionId ? ev : { ...ev, sessionId: targetSessionId };

      if (ev.type === 'run:started' && ev.modeUsed === 'local_render' && ev.textNodeCount > 0) {
        if (isForeground) {
          const uiEn = typeof document !== 'undefined' && /^en/i.test(String(document.documentElement.lang || ''));
          showToast(uiEn
            ? 'No text model connected: nothing is called this run. Missing script or narration uses template placeholders (demo mode).'
            : '未接入文本模型：本次不调用模型，缺少的脚本与旁白按模板占位（演示模式）');
        }
      }

      if (ev.type === 'run:completed') {
        refreshRunRecords();
        const runMeta = ev.runId ? runMetaByRunIdRef.current.get(ev.runId) : null;
        const targetSop = runMeta?.sop || (isForeground ? activeSopRef.current : null);
        const targetRunState = runStatesBySessionRef?.current?.[targetSessionId] || (isForeground ? runStateRef.current : emptyRunState());
        const ctxMap = ev.context && typeof ev.context === 'object' ? ev.context : (targetRunState?.nodeOutputs || {});
        const hl = extractFinalHighlight(targetSop, ctxMap);
        const completionSummary = buildRunCompletionSummary({
          sop: targetSop,
          nodeOutputs: ctxMap,
          skippedNodeIds: Array.isArray(ev.skippedNodeIds)
            ? ev.skippedNodeIds
            : (targetRunState?.skippedNodeIds || []),
          modeUsed: ev.modeUsed || '',
          projectOutDir: ev.projectOutDir || targetRunState?.projectOutDir || '',
          sopPath: targetRunState?.sopPath || runMeta?.sopPath || '',
        });
        // 有 compose 环节却没有 MP4 时，必须归档一张“完成但无成片”的结果摘要卡，禁止白屏收场。
        const missingFilmSummary = completionSummary.isMissingFilm && !hl.mp4Path ? completionSummary : null;
        if (targetSessionId && (hl.mp4Path || hl.stylePreviewImages.length > 0 || missingFilmSummary)) {
          (async () => {
            let targetSess = (activeSessionRef.current?.id === targetSessionId ? activeSessionRef.current : null)
              || sessionDataCacheRef?.current?.get?.(targetSessionId)
              || null;
            if (!targetSess && window.zaowuAPI?.loadSession) {
              targetSess = await window.zaowuAPI.loadSession({ sessionId: targetSessionId }).catch(() => null);
            }
            const alreadyArchived = Boolean(targetSess?.messages?.some((m) => m?.archivedRunId === ev.runId));
            if (alreadyArchived) return;
            // 没接文本模型时，用户没提供的脚本与旁白是模板占位内容，必须明说，不能让用户把它当成片交付
            const localTextNodes = Array.isArray(ev.localTextNodes) ? ev.localTextNodes : [];
            const demoNote = localTextNodes.length > 0
              ? `\n\n**提醒：以下环节没有调用模型，产出的是按模板生成的占位内容：${localTextNodes.join('、')}。请核对后再交付。**${ev.modeUsed === 'local_render' ? ' 到「设置 -> 模型中心」接入文本模型后重新运行即可。' : ''}`
              : '';
            let archiveMsg;
            if (missingFilmSummary) {
              const artifactFiles = missingFilmSummary.artifacts.map((item) => {
                const fileName = String(item.path || '').split(/[\\/]/).pop() || item.path;
                return { filePath: item.path, fileName, label: fileName };
              });
              archiveMsg = {
                role: 'assistant',
                archivedRunId: ev.runId || '',
                archivedNodeOutputs: ctxMap,
                runOutcome: missingFilmSummary,
                text: buildCompletionText({
                  summary: missingFilmSummary,
                  sopName: targetSop?.meta?.name || '',
                  demoNote,
                }),
                mediaArtifact: {
                  ...(hl.stylePreviewImages.length > 0 ? { images: hl.stylePreviewImages } : {}),
                  ...(artifactFiles.length > 0 ? { files: artifactFiles } : {}),
                },
                modeTag: '已完成 · 未生成成片',
                createdAt: new Date().toISOString(),
              };
            } else {
              archiveMsg = {
                role: 'assistant',
                archivedRunId: ev.runId || '',
                archivedNodeOutputs: ctxMap,
                text: hl.mp4Path
                  ? `工作流**「${targetSop?.meta?.name || '成片工作流'}」**已全部执行完成（共 ${hl.shots.length || 0} 镜，总时长 ${hl.totalDurationSec || 0}s）。${hl.chosenStyle ? `已选用风格：**${hl.chosenStyle}**。` : ''}${demoNote}`
                  : `工作流已生成 **${hl.stylePreviewImages.length}** 套风格渲染预览方案。${demoNote}`,
                mediaArtifact: {
                  ...(hl.mp4Path ? { mp4Path: hl.mp4Path } : {}),
                  ...(hl.stylePreviewImages.length > 0 ? { images: hl.stylePreviewImages } : {}),
                },
                modeTag: localTextNodes.length === 0
                  ? '工作流成片交付归档'
                  : (ev.modeUsed === 'local_render' ? '演示模式 · 未调用模型' : '含占位内容 · 部分环节未调用模型'),
                createdAt: new Date().toISOString(),
              };
            }
            await appendMessagesToTargetSessionRef?.current?.(targetSessionId, [archiveMsg], targetSess);
          })();
        }
      } else if (ev.type === 'run:cancelled' || ev.type === 'run:failed') {
        refreshRunRecords();
      }

      const runMeta = ev.runId ? runMetaByRunIdRef.current.get(ev.runId) : null;
      setRunStatesBySession((prev) => {
        const nextMap = reduceWorkflowSessionState(prev, scopedEvent, {
          supersededRunIds: supersededRunIdsRef.current,
          runToSessionMap: runToSessionRef.current,
          activeSessionId: activeSessionRef.current?.id || 'chat_default',
          runMeta,
        });
        if (nextMap !== prev) {
          syncRunningBySopId(nextMap);
        }
        return nextMap;
      });
    });
  }, [
    hasElectron,
    refreshRunRecords,
    activeSessionRef,
    activeSopRef,
    runStatesBySessionRef,
    sessionDataCacheRef,
    appendMessagesToTargetSessionRef,
    setRunStatesBySession,
    syncRunningBySopId,
    showToast,
  ]);

  // 工作流全链路或单节点执行（U201 绑定会话、SH11 先真取消旧运行、CV13 支持 singleNodeOnly、U305 高成本前确认）
  const handleStartRun = useCallback(async (startFromNodeId = '', overrideSop = null, overrideInputs = null, runOptions = {}) => {
    const targetSop = overrideSop || activeSop;
    const targetInputs = overrideInputs || sopInputs;
    if (!targetSop || !hasElectron) return;

    const singleNodeOnly = Boolean(runOptions?.singleNodeOnly);
    const skipNodeIds = Array.isArray(runOptions?.skipNodeIds) ? runOptions.skipNodeIds.filter(Boolean) : [];
    const skipFailedNode = Boolean(runOptions?.skipFailedNode);
    const skipVideoFallback = Boolean(runOptions?.skipVideoFallback);
    const offlineRender = Boolean(runOptions?.offlineRender);
    const localTtsOnly = Boolean(runOptions?.localTtsOnly);
    const targetSessionId = runOptions?.sessionId || activeSessionRef.current?.id || 'chat_default';
    const isForeground = targetSessionId === (activeSessionRef.current?.id || 'chat_default');

    // U305: 涉及视频生成或图片数 > 10 时启动前确认（走统一内置确认弹窗）
    if (!runOptions?.skipEstimateConfirm) {
      const est = estimateWorkflowCalls(targetSop, targetInputs, { startFromNodeId, singleNodeOnly });
      if (est.needsConfirm && typeof requestConfirm === 'function') {
        const confirmed = await requestConfirm({
          title: '确认启动高用量工作流？',
          message: est.confirmMessage,
          detail: '将按流程节点调用对应图像或视频生成能力，执行过程中可随时点击中止。',
          confirmLabel: '立即执行',
          cancelLabel: '暂不启动',
          tone: 'warn',
        });
        if (!confirmed) return;
      }
    }

    const curRun = (runStatesBySessionRef?.current?.[targetSessionId])
      || (isForeground ? (runStateRef.current || runState) : emptyRunState());
    const isPartial = Boolean(startFromNodeId);
    const nextOutputs = isPartial ? { ...(curRun.nodeOutputs || {}) } : {};
    const nextStates = isPartial ? { ...(curRun.nodeStates || {}) } : {};
    const nextErrors = isPartial ? { ...(curRun.nodeErrors || {}) } : {};
    const nextErrorCodes = isPartial ? { ...(curRun.nodeErrorCodes || {}) } : {};
    const nextProgress = isPartial ? { ...(curRun.nodeProgress || {}) } : {};
    let nextSkipped = isPartial && Array.isArray(curRun.skippedNodeIds) ? curRun.skippedNodeIds.slice() : [];

    if (!isPartial) {
      (targetSop.nodes || []).forEach((n) => { nextStates[n.id] = 'idle'; });
    } else if (singleNodeOnly) {
      nextStates[startFromNodeId] = 'idle';
      delete nextOutputs[startFromNodeId];
      delete nextErrors[startFromNodeId];
      delete nextErrorCodes[startFromNodeId];
      delete nextProgress[startFromNodeId];
      nextSkipped = nextSkipped.filter((id) => id !== startFromNodeId);
    } else {
      const resetSet = new Set([startFromNodeId]);
      const edges = Array.isArray(targetSop.edges) ? targetSop.edges : [];
      if (edges.length > 0) {
        let changed = true;
        while (changed) {
          changed = false;
          for (const e of edges) {
            if (e && e.edgeType !== 'reject' && resetSet.has(e.source) && !resetSet.has(e.target)) {
              resetSet.add(e.target);
              changed = true;
            }
          }
        }
      } else {
        const startIdx = (targetSop.nodes || []).findIndex((n) => n.id === startFromNodeId);
        if (startIdx >= 0) {
          (targetSop.nodes || []).slice(startIdx).forEach((n) => resetSet.add(n.id));
        }
      }
      resetSet.forEach((nid) => {
        nextStates[nid] = 'idle';
        delete nextOutputs[nid];
        delete nextErrors[nid];
        delete nextErrorCodes[nid];
        delete nextProgress[nid];
      });
      nextSkipped = nextSkipped.filter((id) => !resetSet.has(id));
    }

    const targetSopId = String(targetSop?.meta?.id || '');
    const targetSopName = String(targetSop?.meta?.name || '');
    const targetSopPath = resolveSopPathById(targetSopId, workflowItemsRef?.current, runOptions?.sopPath || targetSop?.filePath || '');
    const totalCount = Array.isArray(targetSop.nodes) ? targetSop.nodes.length : Object.keys(nextStates).length;
    const completedCount = Object.values(nextStates).filter((s) => s === 'done').length;

    const prevRunSnapshot = curRun;
    // SH11: 若本会话存在正在运行或待审核的旧运行，先调用 cancelRun 真取消，避免悬空审核与孤儿任务
    if (curRun.runId) {
      if (supersededRunIdsRef.current.size > 60) supersededRunIdsRef.current.clear();
      supersededRunIdsRef.current.add(curRun.runId);
      if (curRun.status === 'running' || curRun.status === 'waiting_review' || curRun.reviewPending) {
        try {
          await window.zaowuAPI.cancelRun?.({ runId: curRun.runId });
        } catch {}
      }
    }

    const updateTargetRun = (updater) => {
      if (setRunStateForSession) {
        setRunStateForSession(targetSessionId, updater);
      } else if (isForeground) {
        setRunState(updater);
      }
    };

    const optimisticRun = {
      status: 'running',
      runId: '',
      sopId: targetSopId,
      sopName: targetSopName,
      sopPath: targetSopPath,
      projectOutDir: isPartial ? (curRun.projectOutDir || '') : '',
      nodeStates: nextStates,
      nodeOutputs: nextOutputs,
      nodeErrors: nextErrors,
      nodeErrorCodes: nextErrorCodes,
      nodeProgress: nextProgress,
      activeProgress: null,
      skippedNodeIds: nextSkipped,
      completedCount,
      totalCount,
      currentNodeId: startFromNodeId || '',
      currentNodeTitle: '',
      failedNodeId: '',
      reviewPending: null,
      error: '',
      errorCode: '',
      errorCategory: '',
      unreadCompleted: false,
    };

    pendingStartSessionQueueRef.current.push(targetSessionId);
    updateTargetRun(optimisticRun);
    syncRunningBySopId({ ...(runStatesBySessionRef?.current || {}), [targetSessionId]: optimisticRun });

    try {
      const targetSessObj = sessionDataCacheRef?.current?.get?.(targetSessionId);
      const targetProjectId = runOptions?.projectId || targetSessObj?.projectId || activeProjectId || '';
      const res = await window.zaowuAPI.startRun({
        sop: targetSop,
        sopPath: targetSopPath,
        inputs: targetInputs,
        startFromNodeId: startFromNodeId || '',
        singleNodeOnly,
        initialContext: isPartial ? nextOutputs : {},
        existingProjectOutDir: isPartial ? (curRun.projectOutDir || '') : '',
        projectId: targetProjectId,
        sessionId: targetSessionId,
        forceLocalNodeIds: Array.isArray(runOptions?.forceLocalNodeIds) ? runOptions.forceLocalNodeIds : [],
        skipNodeIds,
        skipFailedNode,
        skipVideoFallback,
        offlineRender,
        localTtsOnly,
        nodePromptOverrides: runOptions?.nodePromptOverrides || {},
      });
      const qIdx = pendingStartSessionQueueRef.current.indexOf(targetSessionId);
      if (qIdx >= 0) pendingStartSessionQueueRef.current.splice(qIdx, 1);

      if (res?.runId) {
        runToSessionRef.current.set(res.runId, targetSessionId);
        runMetaByRunIdRef.current.set(res.runId, {
          sessionId: targetSessionId,
          sop: targetSop,
          sopId: targetSopId,
          sopName: targetSopName,
          sopPath: targetSopPath,
        });
      }
      updateTargetRun((prev) => {
        if (prev.runId && res?.runId && prev.runId === res.runId) {
          return {
            ...prev,
            sopId: prev.sopId || targetSopId,
            sopName: prev.sopName || targetSopName,
            sopPath: prev.sopPath || targetSopPath,
            projectOutDir: prev.projectOutDir || res.projectOutDir || '',
          };
        }
        const mergedStates = { ...nextStates };
        Object.entries(prev.nodeStates || {}).forEach(([k, v]) => {
          if (v && v !== 'idle') mergedStates[k] = v;
        });
        const mergedCompleted = Object.values(mergedStates).filter((s) => s === 'done').length;
        return {
          ...prev,
          status: prev.status && prev.status !== 'idle' ? prev.status : 'running',
          runId: res?.runId || prev.runId || '',
          sopId: prev.sopId || targetSopId,
          sopName: prev.sopName || targetSopName,
          sopPath: prev.sopPath || targetSopPath,
          projectOutDir: prev.projectOutDir || res?.projectOutDir || '',
          nodeStates: mergedStates,
          nodeOutputs: { ...nextOutputs, ...(prev.nodeOutputs || {}) },
          nodeErrors: { ...nextErrors, ...(prev.nodeErrors || {}) },
          nodeErrorCodes: { ...nextErrorCodes, ...(prev.nodeErrorCodes || {}) },
          nodeProgress: { ...nextProgress, ...(prev.nodeProgress || {}) },
          completedCount: mergedCompleted,
          totalCount: Math.max(totalCount, Number(prev.totalCount) || 0),
          failedNodeId: prev.failedNodeId || '',
          reviewPending: prev.reviewPending || null,
          error: prev.error || '',
        };
      });
    } catch (err) {
      const qIdx = pendingStartSessionQueueRef.current.indexOf(targetSessionId);
      if (qIdx >= 0) pendingStartSessionQueueRef.current.splice(qIdx, 1);
      updateTargetRun((prev) => (prev.runId ? prev : {
        ...prevRunSnapshot,
        status: prevRunSnapshot.status === 'running' ? 'idle' : prevRunSnapshot.status,
      }));
      syncRunningBySopId(runStatesBySessionRef?.current || {});
      showToast(`启动失败：${err?.message || '未知错误'}`, 'err');
    }
  }, [
    activeSop,
    sopInputs,
    hasElectron,
    activeProjectId,
    activeSessionRef,
    workflowItemsRef,
    runStatesBySessionRef,
    sessionDataCacheRef,
    runState,
    setRunStateForSession,
    setRunState,
    syncRunningBySopId,
    requestConfirm,
    showToast,
  ]);
  if (startRunRef) startRunRef.current = handleStartRun;

  const handleRestoreRunRecord = useCallback(async (runRec, opts = {}) => {
    if (!hasElectron || !runRec?.runId || !window.zaowuAPI?.getRunOutputs) return;
    if (!opts?.skipSessionSwitch && runRec.sessionId && runRec.sessionId !== activeSessionRef.current?.id) {
      await loadSessionWithPagingRef.current?.(runRec.sessionId, { skipAutoRunRestore: true });
    }
    const detail = await window.zaowuAPI.getRunOutputs({ runId: runRec.runId });
    if (!detail) {
      if (!opts?.suppressToast) showToast('未能读取该条运行详情文件', 'err');
      return;
    }
    const outputKeys = Object.keys(detail.nodeOutputs || {});
    const matchCount = (sopObj) => {
      if (!sopObj || !Array.isArray(sopObj.nodes)) return -1;
      const nodeIds = new Set(sopObj.nodes.map((n) => n.id));
      return outputKeys.filter((k) => nodeIds.has(k)).length;
    };
    const candidates = [
      opts?.preferredSop,
      activeSopRef.current,
      ...workflowItemsRef.current.filter((w) => w.ok).map((w) => w.sop),
    ].filter(Boolean);
    let chosenSop = candidates.find((s) => s.meta?.id === detail.sopId && matchCount(s) >= Math.max(1, outputKeys.length - 1));
    if (!chosenSop) {
      chosenSop = candidates.slice().sort((a, b) => matchCount(b) - matchCount(a))[0] || null;
    }
    const targetSid = opts?.sessionId || runRec.sessionId || activeSessionRef.current?.id || 'chat_default';
    applyRestoredRunDetail(detail, chosenSop, targetSid);
    if (!opts?.skipCanvasSwitch && !opts?.suppressToast) {
      setActiveCanvasTarget('expert');
    }
    if (!opts?.suppressToast) {
      showToast(`已恢复历史运行「${detail.sopName || runRec.runId}」`, 'ok');
    }
  }, [hasElectron, activeSessionRef, loadSessionWithPagingRef, activeSopRef, workflowItemsRef, applyRestoredRunDetail, setActiveCanvasTarget, showToast]);
  if (restoreRunRef) restoreRunRef.current = handleRestoreRunRecord;

  const handleDeleteRunRecord = useCallback(async (runRec) => {
    if (!hasElectron || !runRec?.runId || !window.zaowuAPI?.deleteRun) return;
    const res = await window.zaowuAPI.deleteRun({ runId: runRec.runId });
    if (res?.ok) {
      setRunStatesBySession((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const [sid, st] of Object.entries(prev)) {
          if (st?.runId === runRec.runId) {
            next[sid] = emptyRunState();
            changed = true;
          }
        }
        if (changed) syncRunningBySopId(next);
        return changed ? next : prev;
      });
      runToSessionRef.current.delete(runRec.runId);
      runMetaByRunIdRef.current.delete(runRec.runId);
      await refreshRunRecords();
      showToast('已删除运行记录', 'info');
    }
  }, [hasElectron, setRunStatesBySession, syncRunningBySopId, refreshRunRecords, showToast]);

  const handleRerunFailedNode = useCallback((nodeId, {
    forceLocal = false,
    skipVideoFallback = false,
    skipFailedNode = false,
    offlineRender = false,
    localTtsOnly = false,
    promptOverride = '',
    skipEstimateConfirm = true,
    overrideSop = null,
    overrideInputs = null,
  } = {}) => {
    const curSid = activeSessionRef.current?.id || 'chat_default';
    const curRun = runStatesBySessionRef?.current?.[curSid] || runState;
    const targetId = nodeId
      || curRun?.failedNodeId
      || Object.entries(curRun?.nodeStates || {}).find(([, st]) => st === 'error')?.[0]
      || '';
    if (!targetId) {
      handleStartRun('', overrideSop, overrideInputs, { skipEstimateConfirm });
      return;
    }
    const targetSop = overrideSop || activeSop;
    const failedNode = (targetSop?.nodes || []).find((n) => n.id === targetId) || null;
    const effectiveSkipVideo = Boolean(skipVideoFallback || (forceLocal && failedNode?.kind === 'video'));
    handleStartRun(targetId, overrideSop, overrideInputs, {
      forceLocalNodeIds: forceLocal ? [targetId] : [],
      skipNodeIds: skipFailedNode ? [targetId] : [],
      skipFailedNode: Boolean(skipFailedNode),
      skipVideoFallback: effectiveSkipVideo,
      offlineRender: Boolean(offlineRender),
      localTtsOnly: Boolean(localTtsOnly),
      nodePromptOverrides: promptOverride ? { [targetId]: promptOverride } : {},
      skipEstimateConfirm: skipEstimateConfirm !== false,
    });
  }, [activeSessionRef, runStatesBySessionRef, runState, activeSop, handleStartRun]);

  const handleSkipFailedNode = useCallback((nodeId, extraOptions = {}) => {
    handleRerunFailedNode(nodeId, {
      ...extraOptions,
      forceLocal: false,
      skipVideoFallback: false,
      skipFailedNode: true,
      skipEstimateConfirm: true,
    });
  }, [handleRerunFailedNode]);

  const handleFallbackLocalFailedNode = useCallback((nodeId, { promptOverride = '', ...rest } = {}) => {
    handleRerunFailedNode(nodeId, {
      ...rest,
      forceLocal: true,
      skipVideoFallback: true,
      skipFailedNode: false,
      // 「改本机动态预演继续」必须是真离线：后续子图不再调用远端文本/图像/视频/TTS。
      offlineRender: true,
      promptOverride,
      skipEstimateConfirm: true,
    });
  }, [handleRerunFailedNode]);

  const handleSyncImagesToInfinite = useCallback((images = []) => {
    if (!Array.isArray(images) || images.length === 0) return;
    setActiveCanvasTarget('infinite');
    setSyncImagesBatch({ seq: Date.now(), images });
    toggleRightCanvas(true);
    showToast(`已将 ${images.length} 套风格样张平铺到右侧无限画布`, 'ok');
  }, [setActiveCanvasTarget, setSyncImagesBatch, toggleRightCanvas, showToast]);

  // CV13: 单节点执行显式透传 singleNodeOnly（默认 true，同时兼容显式传 boolean）
  const handleRunSingleNode = useCallback((nodeId, singleNodeOnly = true) => {
    if (nodeId) handleStartRun(nodeId, null, null, { singleNodeOnly: singleNodeOnly !== false });
  }, [handleStartRun]);

  // CV38: 审核放行/打回同时传递 runId 与 expectedNodeId，后端拒绝时明确提示
  const handleResumeReview = useCallback(async (editedOutput) => {
    const curSid = activeSessionRef.current?.id || 'chat_default';
    const curRun = runStatesBySessionRef?.current?.[curSid] || runState;
    if (!curRun?.runId) return { ok: false, error: '当前没有进行中的运行会话' };
    const expectedNodeId = curRun.reviewPending?.nodeId || '';
    const res = await window.zaowuAPI.resumeRun({
      runId: curRun.runId,
      expectedNodeId,
      editedOutput,
    });
    if (res && res.ok === false) {
      showToast(res.error || '审核卡点已变更或运行已结束，操作未生效', 'err');
    }
    return res;
  }, [activeSessionRef, runStatesBySessionRef, runState, showToast]);

  const handleCancelRun = useCallback(async () => {
    const curSid = activeSessionRef.current?.id || 'chat_default';
    const curRun = runStatesBySessionRef?.current?.[curSid] || runState;
    if (!curRun?.runId) return;
    await window.zaowuAPI.cancelRun({ runId: curRun.runId });
    const patchCancelled = (prev) => ({
      ...prev,
      status: 'cancelled',
      reviewPending: null,
      activeProgress: null,
      unreadCompleted: false,
    });
    if (setRunStateForSession) {
      setRunStateForSession(curSid, patchCancelled);
    } else {
      setRunState(patchCancelled);
    }
    syncRunningBySopId({
      ...(runStatesBySessionRef?.current || {}),
      [curSid]: patchCancelled(curRun),
    });
  }, [activeSessionRef, runStatesBySessionRef, runState, setRunStateForSession, setRunState, syncRunningBySopId]);

  const handleCopyMarkdown = useCallback(async () => {
    const md = formatRunToMarkdown(activeSop, sopInputs, runState.nodeOutputs);
    try {
      await navigator.clipboard.writeText(md);
      showToast('已复制完整分镜与字幕脚本', 'ok');
    } catch {
      showToast('复制失败，请使用导出功能', 'err');
    }
  }, [activeSop, sopInputs, runState.nodeOutputs, showToast]);

  const handleExportMarkdown = useCallback(async () => {
    const md = formatRunToMarkdown(activeSop, sopInputs, runState.nodeOutputs);
    const res = await window.zaowuAPI.exportMarkdown({
      title: activeSop?.meta?.name || '造物成果',
      markdown: md,
    });
    if (!res.canceled && res.ok) {
      showToast(`已导出到 ${res.filePath}`, 'ok');
    }
  }, [activeSop, sopInputs, runState.nodeOutputs, showToast]);

  // 双画布协同（下钻到无限画布精调 -> 回传定稿）
  const handleDrillToInfiniteCanvas = useCallback((node, nodeOutput) => {
    if (!activeSop || !node) return;
    const frames = Array.isArray(nodeOutput?.visualFrames) ? nodeOutput.visualFrames : [];
    setDrillContext({
      sopId: activeSop.meta?.id || 'workflow',
      nodeId: node.id,
      nodeTitle: node.title,
      prompt: node.systemPrompt || '',
      visualFrames: frames,
    });
    setActiveCanvasTarget('infinite');
    toggleRightCanvas(true);
    showToast(`已进入无限画布精调「${node.title}」`, 'info');
  }, [activeSop, setDrillContext, setActiveCanvasTarget, toggleRightCanvas, showToast]);

  const handleCommitFromInfinite = useCallback(({ prompt, chosenVariant, shotIndex } = {}) => {
    if (!drillContext) return;
    const targetNodeId = drillContext.nodeId;
    const hasExplicitShotIdx = Number.isInteger(shotIndex) && shotIndex >= 0;
    if (chosenVariant) {
      setRunState((prev) => {
        const curOut = prev.nodeOutputs?.[targetNodeId] || {};
        const prevFrames = Array.isArray(curOut.visualFrames) ? curOut.visualFrames : [];
        let nextFrames;
        if (hasExplicitShotIdx) {
          nextFrames = prevFrames.slice();
          nextFrames[shotIndex] = { ...(nextFrames[shotIndex] || {}), ...chosenVariant };
        } else {
          const rest = prevFrames.filter((f) => f.path !== chosenVariant.path);
          nextFrames = [chosenVariant, ...rest];
        }
        return {
          ...prev,
          nodeOutputs: {
            ...prev.nodeOutputs,
            [targetNodeId]: {
              ...curOut,
              selectedFrame: chosenVariant,
              visualFrames: nextFrames,
            },
          },
        };
      });
    }
    // CV18: 传入 shotIndex 按镜原位替换时，绝不覆盖环节 systemPrompt
    if (!hasExplicitShotIdx && prompt && activeSop) {
      const targetNode = activeSop.nodes.find((n) => n.id === targetNodeId);
      if (targetNode) {
        handleChangeNode({ ...targetNode, systemPrompt: prompt });
      }
    }
    toggleLeftCanvas(true);
    setSelectedNodeId(targetNodeId);
    showToast(`已将「${chosenVariant?.label || drillContext.nodeTitle}」作为定稿回传至「${drillContext.nodeTitle}」`, 'ok');
    setDrillContext(null);
  }, [drillContext, activeSop, setRunState, handleChangeNode, toggleLeftCanvas, setSelectedNodeId, setDrillContext, showToast]);

  const progressSummary = useMemo(
    () => buildRunProgressSummary(runState, activeSop),
    [runState, activeSop],
  );
  const isRunning = progressSummary.isRunning;
  const runningSopId = isRunning
    ? (runState?.sopId || activeSop?.meta?.id || '')
    : (Object.values(runningRunsBySopId).find((r) => r?.isRunning)?.sopId || '');

  return {
    runRecords,
    setRunRecords,
    refreshRunRecords,
    applyRestoredRunDetail,
    isRunning,
    runningSopId,
    runningRunsBySopId,
    progressSummary,
    handleStartRun,
    handleRestoreRunRecord,
    handleDeleteRunRecord,
    handleRerunFailedNode,
    handleSkipFailedNode,
    handleFallbackLocalFailedNode,
    handleSyncImagesToInfinite,
    handleRunSingleNode,
    handleResumeReview,
    handleCancelRun,
    handleCopyMarkdown,
    handleExportMarkdown,
    handleDrillToInfiniteCanvas,
    handleCommitFromInfinite,
  };
}
