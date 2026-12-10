import { useState, useCallback, useEffect, useRef } from 'react';
import {
  emptyRunState,
  EMPTY_AGENT_STATE,
  buildDefaultInputs,
  toFlowNodes,
  toFlowEdges,
} from '../app/flow-helpers.js';
import { markSessionRunRead } from '../app/run-reducer.js';

export function useSessions({
  hasElectron,
  appState,
  projects,
  activeProjectId,
  setActiveProjectId,
  activeSession,
  setActiveSession,
  setRunRecords,
  language = 'zh-CN',
  runStatesBySessionRef,
  setRunStatesBySession,
  setRunStateForSession,
  setRunState,
  setAgentCanvasFocus,
  setActiveCanvasTarget,
  setActivePath,
  setActiveSop,
  setSopInputs,
  setFlowNodes,
  setFlowEdges,
  setSelectedNodeId,
  clearActiveSop,
  workflowItemsRef,
  handleQuickRerunNode,
  slotsRef,
  restoreRunRef,
  agentStatesRef,
  updateChatAgentStateRef,
  directorFocusRef,
  activeSessionRef,
  loadSessionWithPagingRef,
  persistSessionNowRef,
  appendMessagesToTargetSessionRef,
  sessionDataCacheRef: externalSessionCacheRef,
  showToast,
}) {
  const defaultSessionTitle = /^en(-|$)/i.test(String(language || '')) ? 'New creative chat' : '新建创作对话';
  const [sessionsList, setSessionsList] = useState([]);

  const startupSessionInitRef = useRef(false);
  const saveSessionTimersRef = useRef(new Map());
  const internalSessionCacheRef = useRef(new Map());
  const sessionDataCacheRef = externalSessionCacheRef || internalSessionCacheRef;

  activeSessionRef.current = activeSession;
  if (activeSession?.id) sessionDataCacheRef.current.set(activeSession.id, activeSession);

  // 会话独立防抖持久化（每个会话 ID 拥有独立定时器，后台并发对话互不取消覆盖）
  const persistSessionNow = useCallback((sess, immediate = false) => {
    if (!sess?.id) return;
    sessionDataCacheRef.current.set(sess.id, sess);
    if (!hasElectron || !window.zaowuAPI.saveSession) return;
    const prevTimer = saveSessionTimersRef.current.get(sess.id);
    if (prevTimer) clearTimeout(prevTimer);
    const execSave = async () => {
      saveSessionTimersRef.current.delete(sess.id);
      try {
        await window.zaowuAPI.saveSession(sess);
        const list = await window.zaowuAPI.listSessions();
        if (Array.isArray(list)) setSessionsList(list);
      } catch {}
    };
    if (immediate) {
      execSave();
      return;
    }
    const timer = setTimeout(execSave, 160);
    saveSessionTimersRef.current.set(sess.id, timer);
  }, [hasElectron]);
  if (persistSessionNowRef) persistSessionNowRef.current = persistSessionNow;

  const appendMessagesToTargetSession = useCallback(async (targetChatId, newMsgs = [], fallbackSessObj = null, sessionPatch = null) => {
    if (!targetChatId || !Array.isArray(newMsgs) || newMsgs.length === 0) return null;
    let baseSess = activeSessionRef.current?.id === targetChatId
      ? activeSessionRef.current
      : sessionDataCacheRef.current.get(targetChatId);
    if (!baseSess && hasElectron && window.zaowuAPI?.loadSession) {
      baseSess = await window.zaowuAPI.loadSession({ sessionId: targetChatId }).catch(() => null);
    }
    if (!baseSess) {
      baseSess = fallbackSessObj || {
        id: targetChatId,
        projectId: activeProjectId || 'proj_ungrouped',
        title: defaultSessionTitle,
        messages: [],
        sopId: '',
        sopName: '',
        sopPath: '',
        sopInputs: {},
        sopSnapshot: null,
        directorSkillIds: [],
      };
    }
    const nextMessages = [...(baseSess.messages || []), ...newMsgs];
    const savedSess = {
      ...baseSess,
      ...(sessionPatch && typeof sessionPatch === 'object' ? sessionPatch : {}),
      messages: nextMessages,
      updatedAt: new Date().toISOString(),
    };
    sessionDataCacheRef.current.set(targetChatId, savedSess);
    if (activeSessionRef.current?.id === targetChatId) {
      setActiveSession(savedSess);
    }
    persistSessionNow(savedSess, true);
    return savedSess;
  }, [hasElectron, activeProjectId, activeSessionRef, persistSessionNow]);
  if (appendMessagesToTargetSessionRef) appendMessagesToTargetSessionRef.current = appendMessagesToTargetSession;

  const loadSessionWithPaging = useCallback(async (sessionId, opts = {}) => {
    if (!hasElectron || !sessionId) return null;
    // 必须整份加载：保存接口是拿内存里的 messages 整份覆盖磁盘的，只读最近一页会让更早的历史在下一次保存时被永久删掉
    let sessObj = await window.zaowuAPI.loadSession({ sessionId });
    if (!sessObj) return null;
    setActiveSession(sessObj);

    if (sessObj) {
      const memCached = sessionDataCacheRef.current.get(sessObj.id);
      if (memCached && (memCached.messages?.length || 0) >= (sessObj.messages?.length || 0) && agentStatesRef.current[sessObj.id]?.assisting) {
        sessObj = memCached;
        setActiveSession(memCached);
      }
      sessionDataCacheRef.current.set(sessObj.id, sessObj);
      const savedFocus = agentStatesRef.current[sessObj.id]?.lastCanvasFocus;
      if (savedFocus) {
        setAgentCanvasFocus(savedFocus);
        if (savedFocus.targetCanvas) setActiveCanvasTarget(savedFocus.targetCanvas);
      } else {
        setAgentCanvasFocus({ targetCanvas: '', boardId: '', boardTitle: '', nodeId: '', nodeTitle: '', actionLabel: '', seq: 0 });
      }
    }

    if (sessObj.projectId) setActiveProjectId(sessObj.projectId);

    if (setRunStatesBySession) {
      setRunStatesBySession((prev) => markSessionRunRead(prev, sessionId));
    }

    const memRunState = runStatesBySessionRef?.current?.[sessionId];
    const hasActiveMemRun = Boolean(
      memRunState && (memRunState.status === 'running' || memRunState.status === 'waiting_review' || memRunState.reviewPending),
    );

    const msgs = Array.isArray(sessObj.messages) ? sessObj.messages : [];
    const bpMsg = [...msgs].reverse().find((m) => m && (m.patchedSop || m.blueprint));
    const snapshotSop = sessObj.sopSnapshot && Array.isArray(sessObj.sopSnapshot.nodes) && sessObj.sopSnapshot.nodes.length > 0
      ? sessObj.sopSnapshot
      : null;
    const msgSop = bpMsg ? (bpMsg.patchedSop || bpMsg.blueprint) : null;
    const embeddedSop = snapshotSop || (msgSop && Array.isArray(msgSop.nodes) && msgSop.nodes.length > 0 ? msgSop : null);

    let matchedItem = null;
    if (!embeddedSop && (sessObj.sopPath || sessObj.sopId)) {
      const wfList = workflowItemsRef?.current || [];
      matchedItem = wfList.find((it) => it?.ok && sessObj.sopPath && it.filePath === sessObj.sopPath)
        || wfList.find((it) => it?.ok && sessObj.sopId && it.sop?.meta?.id === sessObj.sopId)
        || null;
    }

    const restoredSop = embeddedSop || (matchedItem?.sop && Array.isArray(matchedItem.sop.nodes) ? matchedItem.sop : null);
    if (restoredSop) {
      const cloned = JSON.parse(JSON.stringify(restoredSop));
      const savedInputs = sessObj.sopInputs && typeof sessObj.sopInputs === 'object' ? sessObj.sopInputs : {};
      setActivePath?.(sessObj.sopPath || matchedItem?.filePath || '');
      setActiveSop(cloned);
      setSopInputs({ ...buildDefaultInputs(cloned), ...savedInputs });
      setFlowNodes(toFlowNodes(cloned, slotsRef.current || {}, hasActiveMemRun ? memRunState : emptyRunState(), handleQuickRerunNode));
      setFlowEdges(toFlowEdges(cloned));
      setSelectedNodeId('');
    } else if (clearActiveSop) {
      clearActiveSop();
    } else {
      setActivePath?.('');
      setActiveSop(null);
      setSopInputs({});
      setFlowNodes([]);
      setFlowEdges([]);
      setSelectedNodeId('');
    }

    if (!opts?.skipAutoRunRestore && window.zaowuAPI.listRuns && window.zaowuAPI.getRunOutputs) {
      try {
        const runs = await window.zaowuAPI.listRuns({ limit: 50 });
        const safeRuns = Array.isArray(runs) ? runs : [];
        if (safeRuns.length > 0) setRunRecords(safeRuns);
        if (!hasActiveMemRun) {
          // SH09: 严格按 r.sessionId === sessionId 匹配，绝不借用同 sopId 的别会话已完成运行
          const matched = safeRuns.find((r) => r.sessionId === sessionId) || null;
          if (matched && restoreRunRef.current) {
            await restoreRunRef.current(matched, {
              skipSessionSwitch: true,
              skipCanvasSwitch: true,
              suppressToast: true,
              preferredSop: restoredSop,
              sessionId,
            });
          } else if (setRunStateForSession) {
            setRunStateForSession(sessionId, emptyRunState());
          } else {
            setRunState(emptyRunState());
          }
        }
      } catch {}
    }

    return sessObj;
  }, [
    hasElectron,
    agentStatesRef,
    runStatesBySessionRef,
    setRunStatesBySession,
    setRunStateForSession,
    setAgentCanvasFocus,
    setActiveCanvasTarget,
    setActiveProjectId,
    setActiveSession,
    setActivePath,
    setActiveSop,
    setSopInputs,
    setFlowNodes,
    setFlowEdges,
    setSelectedNodeId,
    clearActiveSop,
    workflowItemsRef,
    slotsRef,
    handleQuickRerunNode,
    setRunRecords,
    restoreRunRef,
    setRunState,
  ]);
  if (loadSessionWithPagingRef) loadSessionWithPagingRef.current = loadSessionWithPaging;

  const handleCompressMemory = useCallback(async () => {
    if (!hasElectron || !window.zaowuAPI.compressSessionMemory || !activeSession?.id) return;
    try {
      const res = await window.zaowuAPI.compressSessionMemory({ sessionId: activeSession.id });
      if (res?.session) {
        setActiveSession((prev) => ({
          ...prev,
          summaryMemo: res.session.summaryMemo || '',
          summaryUpToCount: res.session.summaryUpToCount || 0,
        }));
        showToast('已将更早对话提炼为记忆摘要（全部历史分片均完整保留在磁盘）', 'ok');
      }
    } catch (err) {
      showToast(`记忆压缩失败：${err?.message || '未知错误'}`, 'err');
    }
  }, [hasElectron, activeSession?.id, setActiveSession, showToast]);

  const handleCreateSession = useCallback(async (overrideProjectId) => {
    const pid = overrideProjectId || activeProjectId || projects[0]?.id || 'proj_ungrouped';
    const defaultChatMode = ['agent', 'plan', 'ask'].includes(appState?.uiPrefs?.agentPrefs?.chatMode)
      ? appState.uiPrefs.agentPrefs.chatMode
      : 'agent';
    clearActiveSop?.();
    if (!hasElectron || !window.zaowuAPI.createSession) {
      const createdLocal = {
        id: `chat_${Date.now().toString(36)}`,
        projectId: pid,
        chatMode: defaultChatMode,
        title: defaultSessionTitle,
        messages: [],
        sopId: '',
        sopName: '',
        sopPath: '',
        sopInputs: {},
        sopSnapshot: null,
        directorSkillIds: [],
      };
      sessionDataCacheRef.current.set(createdLocal.id, createdLocal);
      setActiveSession(createdLocal);
      setAgentCanvasFocus({ targetCanvas: '', boardId: '', boardTitle: '', nodeId: '', nodeTitle: '', actionLabel: '', seq: 0 });
      if (setRunStateForSession) setRunStateForSession(createdLocal.id, emptyRunState());
      else setRunState(emptyRunState());
      return;
    }
    const createdRaw = await window.zaowuAPI.createSession({ title: defaultSessionTitle, projectId: pid, chatMode: defaultChatMode });
    if (createdRaw) {
      const created = {
        ...createdRaw,
        chatMode: createdRaw.chatMode || defaultChatMode,
        sopId: '',
        sopName: '',
        sopPath: '',
        sopInputs: {},
        sopSnapshot: null,
        directorSkillIds: [],
      };
      sessionDataCacheRef.current.set(created.id, created);
      setActiveSession(created);
      if (window.zaowuAPI.attachSessionToProject && pid) {
        await window.zaowuAPI.attachSessionToProject({ projectId: pid, sessionId: created.id }).catch(() => {});
      }
      const list = await window.zaowuAPI.listSessions();
      if (Array.isArray(list)) setSessionsList(list);
      // 严禁把任何旧对话运行状态继承给新建对话，也不干扰其他会话的后台运行态
      updateChatAgentStateRef.current?.(created.id, EMPTY_AGENT_STATE);
      if (setRunStateForSession) setRunStateForSession(created.id, emptyRunState());
      else setRunState(emptyRunState());
      setAgentCanvasFocus({ targetCanvas: '', boardId: '', boardTitle: '', nodeId: '', nodeTitle: '', actionLabel: '', seq: 0 });
      setActiveCanvasTarget('director');
      directorFocusRef.current?.();
    }
  }, [hasElectron, activeProjectId, projects, clearActiveSop, setActiveSession, updateChatAgentStateRef, setRunStateForSession, setAgentCanvasFocus, setActiveCanvasTarget, setRunState, directorFocusRef]);

  // 初次装载历史对话（根据 startupView 决定打开上次会话还是新会话）
  useEffect(() => {
    if (!hasElectron || !appState || startupSessionInitRef.current) return;
    startupSessionInitRef.current = true;
    (async () => {
      try {
        const list = await window.zaowuAPI.listSessions();
        const safeList = Array.isArray(list) ? list : [];
        setSessionsList(safeList);
        const startupMode = appState.uiPrefs?.ideLayout?.startupView || 'last';
        if (startupMode === 'new') {
          await handleCreateSession();
        } else if (safeList.length > 0) {
          await loadSessionWithPaging(safeList[0].id);
        } else {
          await handleCreateSession();
        }
      } catch {}
    })();
  }, [hasElectron, appState, handleCreateSession, loadSessionWithPaging]);

  const handleDeleteSession = useCallback(async (sessionId) => {
    if (!hasElectron || !window.zaowuAPI.deleteSession || !sessionId) return;
    await window.zaowuAPI.deleteSession({ sessionId });
    const list = await window.zaowuAPI.listSessions();
    const safeList = Array.isArray(list) ? list : [];
    setSessionsList(safeList);
    if (activeSessionRef.current?.id === sessionId) {
      if (safeList.length > 0) {
        await loadSessionWithPaging(safeList[0].id);
      } else {
        await handleCreateSession();
      }
    }
  }, [hasElectron, activeSessionRef, handleCreateSession, loadSessionWithPaging]);

  // 项目选择（同步绑定会话列表）
  const handleSelectProject = useCallback(async (pid) => {
    setActiveProjectId(pid);
    const matching = sessionsList.find((s) => s.projectId === pid);
    if (matching) {
      await loadSessionWithPaging(matching.id);
    } else {
      await handleCreateSession(pid);
    }
  }, [sessionsList, setActiveProjectId, loadSessionWithPaging, handleCreateSession]);

  return {
    sessionsList,
    setSessionsList,
    activeSession,
    setActiveSession,
    sessionDataCacheRef,
    persistSessionNow,
    appendMessagesToTargetSession,
    loadSessionWithPaging,
    handleCompressMemory,
    handleCreateSession,
    handleDeleteSession,
    handleSelectProject,
  };
}
