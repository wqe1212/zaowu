import React, { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import { emptyRunState } from './app/flow-helpers.js';
import { extractEnvelopeSessionId, shouldApplyRemoteCommandEnvelope } from './app/run-reducer.js';
import { useToast } from './hooks/useToast.js';
import { usePresence } from './hooks/usePresence.js';
import { useAppearance } from './hooks/useAppearance.js';
import { useI18n } from './hooks/useI18n.js';
import { useShellLayout } from './hooks/useShellLayout.js';
import { useSopLibrary } from './hooks/useSopLibrary.js';
import { localizeSop } from '../shared/sop-localize.cjs';
import { useWorkflowRun } from './hooks/useWorkflowRun.js';
import { useSessions } from './hooks/useSessions.js';
import { useAgentTurn } from './hooks/useAgentTurn.js';
import { ZwIcon } from './components/Icons.jsx';
import Sidebar from './components/Sidebar.jsx';
import DirectorPanel from './components/DirectorPanel.jsx';
// 启动段瘦身（工单 47）：非首屏重模块按需拆分，主包只保留首屏外壳；各模块在首次需要时才加载。
const ExpertCanvasPanel = lazy(() => import('./components/ExpertCanvasPanel.jsx'));
const InfiniteCanvasView = lazy(() => import('./components/InfiniteCanvasView.jsx'));
const SopNode = lazy(() => import('./components/SopNode.jsx'));
const OnboardingModal = lazy(() => import('./components/OnboardingModal.jsx'));
const OnboardingStudio = lazy(() => import('./components/OnboardingStudio.jsx'));
const LongformWorkbench = lazy(() => import('./components/LongformWorkbench.jsx'));
const SopMarketplaceModal = lazy(() => import('./components/SopMarketplaceModal.jsx'));
const SettingsModal = lazy(() => import('./components/SettingsModal.jsx'));
const CommandPalette = lazy(() => import('./components/CommandPalette.jsx'));
const EmployeeFormView = lazy(() => import('./components/EmployeeFormView.jsx'));
const DesignSystemShowcase = lazy(() => import('./components/DesignSystemShowcase.jsx'));
const ProjectDrawerModal = lazy(() => import('./components/ProjectDrawerModal.jsx'));
const ConfirmDialog = lazy(() => import('./components/ConfirmDialog.jsx'));
const DesignStudioPanel = lazy(() => import('./components/DesignStudioPanel.jsx'));
const EditorTimelinePanel = lazy(() => import('./components/EditorTimelinePanel.jsx'));
const HitlDecisionCard = lazy(() => import('./components/HitlDecisionCard.jsx'));
import {
  workspaceStore,
  useWorkspaceSelector,
  setPrimaryFlow,
  setTimelineExpanded,
  setDesignStudioOpen,
  setActiveHitlGate,
  patchUpdaterState,
} from './state/workspaceStore.js';
import { createRendererCommandClient } from './commands/registry.js';
import { markStartup } from './startup-marks.js';

// 记录“曾打开过”的浮层：首次打开前不加载代码，打开后保留挂载以维持原有退场动画与内部状态。
function useEverOpened(key, value) {
  const seenRef = useRef({});
  if (value) seenRef.current[key] = true;
  return Boolean(seenRef.current[key]);
}

export default function App() {
  const hasElectron = typeof window !== 'undefined' && Boolean(window.zaowuAPI);
  const nodeTypes = useMemo(() => ({ sopNode: SopNode }), []);

  // 应用基础状态、按会话隔离的运行态、弹窗态及跨 Hook 共享 Refs
  const [appState, setAppState] = useState(null);
  const [projects, setProjects] = useState([]);
  const [activeProjectId, setActiveProjectId] = useState('');
  const [activeSession, setActiveSession] = useState({
    id: 'chat_default',
    title: '新建创作对话',
    messages: [],
    sopId: '',
    sopName: '',
    sopPath: '',
    sopInputs: {},
    sopSnapshot: null,
    directorSkillIds: [],
  });
  const [runStatesBySession, setRunStatesBySession] = useState({});
  const [collabState, setCollabState] = useState({ host: { running: false }, client: { connected: false, snapshot: null } });
  const [agentStatesBySession, setAgentStatesBySession] = useState({});

  const [settingsModal, setSettingsModal] = useState({ open: false, page: 'general', teamTab: 'connect' });
  const [sopMarketModal, setSopMarketModal] = useState({ open: false, tab: 'local' });
  const [formOpen, setFormOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [firstRunOpen, setFirstRunOpen] = useState(false);
  const [studioEntry, setStudioEntry] = useState({ mode: 'gallery', sceneId: '' });
  const [longformOpen, setLongformOpen] = useState(false);
  const [showcaseOpen, setShowcaseOpen] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState({ open: false });
  const confirmResolverRef = useRef(null);
  const [projectDrawer, setProjectDrawer] = useState({ open: false, tab: 'artifacts', project: null });
  // 浮层首次打开前不渲染、不下载对应代码块；首次打开后一直保留挂载（与原先常驻挂载行为一致）。
  const sopMarketSeen = useEverOpened('sopMarket', sopMarketModal.open);
  const formSeen = useEverOpened('form', formOpen);
  const cmdSeen = useEverOpened('cmd', cmdOpen);
  const onboardingSeen = useEverOpened('onboarding', onboardingOpen);
  const settingsSeen = useEverOpened('settings', settingsModal.open);
  const projectDrawerSeen = useEverOpened('projectDrawer', projectDrawer.open);
  const confirmSeen = useEverOpened('confirm', Boolean(confirmDialog.open));
  const primaryFlow = useWorkspaceSelector((s) => s.primaryFlow);
  const timelineExpanded = useWorkspaceSelector((s) => s.timelineExpanded);
  const designStudioOpen = useWorkspaceSelector((s) => s.designStudioOpen);
  const activeHitlGate = useWorkspaceSelector((s) => s.activeHitlGate);
  const updaterState = useWorkspaceSelector((s) => s.updater);
  const designStudioSeen = useEverOpened('designStudio', designStudioOpen);
  const [topMoreOpen, setTopMoreOpen] = useState(false);
  const [drillContext, setDrillContext] = useState(null);
  const [openInspectorSignal, setOpenInspectorSignal] = useState(0);
  const [openFormBuilderSignal, setOpenFormBuilderSignal] = useState(0);
  const [syncImagesBatch, setSyncImagesBatch] = useState(null);
  const [sopBoardSyncSignal, setSopBoardSyncSignal] = useState({ seq: 0, boardId: '' });
  const [agentCanvasFocus, setAgentCanvasFocus] = useState({ targetCanvas: '', boardId: '', boardTitle: '', nodeId: '', nodeTitle: '', actionLabel: '', seq: 0 });
  const [followAgent, setFollowAgent] = useState(true);

  const onboardingCheckedRef = useRef(false);
  const followAgentRef = useRef(followAgent);
  followAgentRef.current = followAgent;
  const activeSessionRef = useRef(activeSession);
  activeSessionRef.current = activeSession;
  const activeSessionId = activeSession?.id || 'chat_default';
  const runStatesBySessionRef = useRef(runStatesBySession);
  runStatesBySessionRef.current = runStatesBySession;
  const sessionDataCacheRef = useRef(new Map());
  const agentStatesRef = useRef(agentStatesBySession);
  agentStatesRef.current = agentStatesBySession;
  const startRunRef = useRef(null);
  const restoreRunRef = useRef(null);
  const refreshAllRef = useRef(null);
  const loadSessionWithPagingRef = useRef(null);
  const persistSessionNowRef = useRef(null);
  const appendMessagesToTargetSessionRef = useRef(null);
  const updateChatAgentStateRef = useRef(null);
  const directorFocusRef = useRef(null);

  const runState = useMemo(
    () => runStatesBySession[activeSessionId] || emptyRunState(),
    [runStatesBySession, activeSessionId],
  );

  const setRunStateForSession = useCallback((targetSessionId, updater) => {
    const sid = targetSessionId || activeSessionRef.current?.id || 'chat_default';
    setRunStatesBySession((prev) => {
      const cur = prev[sid] || emptyRunState();
      const next = typeof updater === 'function' ? updater(cur) : updater;
      if (next === cur) return prev;
      return { ...prev, [sid]: next };
    });
  }, []);

  const setRunState = useCallback((updater) => {
    setRunStateForSession(activeSessionRef.current?.id || 'chat_default', updater);
  }, [setRunStateForSession]);

  // 一屏式场景引导与主画布：从工作台入口打开时直接进入电商场景导演台；技能卡入口也走同一内联 Studio。
  const openOfflineSandbox = useCallback(() => {
    setStudioEntry({ mode: 'studio', sceneId: 'ecommerce' });
    setFirstRunOpen(true);
  }, []);
  const openOnboardingStudio = useCallback(() => {
    setStudioEntry({ mode: 'gallery', sceneId: '' });
    setFirstRunOpen(true);
  }, []);
  const openLongformWorkbench = useCallback(() => {
    setFirstRunOpen(false);
    setOnboardingOpen(false);
    setLongformOpen(true);
  }, []);

  const openSopMarket = useCallback((rawTab = 'market') => {
    const validTabs = new Set(['local', 'new', 'market']);
    const tab = validTabs.has(rawTab) ? rawTab : 'market';
    setSopMarketModal({ open: true, tab });
  }, []);

  const { toast, lastToast, showToast } = useToast();
  const toastPresence = usePresence(Boolean(toast.text), 170);

  const resolveConfirmDialog = useCallback((accepted) => {
    const resolve = confirmResolverRef.current;
    confirmResolverRef.current = null;
    setConfirmDialog((prev) => (prev.open ? { ...prev, open: false } : prev));
    if (resolve) resolve(Boolean(accepted));
  }, []);

  const requestConfirm = useCallback((options = {}) => {
    if (confirmResolverRef.current) {
      confirmResolverRef.current(false);
      confirmResolverRef.current = null;
    }
    return new Promise((resolve) => {
      confirmResolverRef.current = resolve;
      setConfirmDialog({
        open: true,
        title: options.title || '请确认操作',
        message: options.message || '',
        detail: options.detail || '',
        confirmLabel: options.confirmLabel || '确认',
        cancelLabel: options.cancelLabel || '取消',
        tone: options.tone || 'primary',
      });
    });
  }, []);

  useEffect(() => () => {
    if (confirmResolverRef.current) {
      confirmResolverRef.current(false);
      confirmResolverRef.current = null;
    }
  }, []);
  const { uiPrefs, slots, slotsRef, blocks, themePrefs, ideLayout, updateUiPrefs, handleToggleTheme } = useAppearance({ appState, setAppState, hasElectron, showToast });
  const resolvedLanguage = uiPrefs?.language === 'system'
    ? (/^en/i.test((typeof navigator !== 'undefined' && navigator.language) || '') ? 'en-US' : 'zh-CN')
    : uiPrefs?.language;
  const { language, t } = useI18n(resolvedLanguage);
  const { sidebarOpen, setSidebarOpen, openLeft, setOpenLeft, openRight, setOpenRight, maxPanel, setMaxPanel, activeCanvasTarget, setActiveCanvasTarget, panelPx, isResizing, startSplitDrag, resetSplitRatio, stageRef, toggleLeftCanvas, toggleRightCanvas, stageClass, expertActive, infiniteActive } = useShellLayout({ blocks, updateUiPrefs });
  // 左右重画布首屏默认收起：首次真正打开前不加载（InfiniteCanvasView 单独约 875KB），打开后保留挂载。
  const expertPanelSeen = useEverOpened('expertPanel', openLeft || maxPanel === 'L');
  const infinitePanelSeen = useEverOpened('infinitePanel', openRight || maxPanel === 'R');
  const [focusedInfiniteNode, setFocusedInfiniteNode] = useState(null);
  const [clearInfiniteSelSeq, setClearInfiniteSelSeq] = useState(0);

  const {
    workflowItems, setWorkflowItems, workflowItemsRef, activePath, setActivePath, activeSop, setActiveSop, activeSopRef,
    sopInputs, setSopInputs, flowNodes, setFlowNodes, flowEdges, setFlowEdges, selectedNodeId, setSelectedNodeId,
    dirty, saving, activeItem, selectedNodeIndex, selectedNode, applyPatchedSopRef,
    handleQuickRerunNode, clearActiveSop, selectWorkflowItem, updateSopInputs, saveCurrentSopDraft, resetSopInputsToDefault,
    onNodesChange, onEdgesChange, onConnect,
    handleChangeNode, handleAddNode, handleDuplicateNode, handleDeleteNode, handleAutoLayout,
    handleToggleEdgeType, handleDeleteEdge, handleSaveSop, handleCloneSop, handleImportSop,
    handleExportSop, handleCreateBlankSop, handleImportSopUrl, handleShareSop, handleDeleteSop,
    handleAutoFixSop, handleApplyBlueprint, handleApplyPatchedSop, handleSaveWorkflowAsSop, handleUseSharedSop,
  } = useSopLibrary({ hasElectron, slots, ideLayout, runState, setRunState, startRunRef, refreshAllRef, toggleLeftCanvas, setActiveCanvasTarget, setFormOpen, showToast });

  const {
    runRecords, setRunRecords, refreshRunRecords, runningRunsBySopId = {}, handleStartRun, handleRestoreRunRecord, handleDeleteRunRecord,
    handleRerunFailedNode, handleSkipFailedNode, handleFallbackLocalFailedNode, handleSyncImagesToInfinite, handleRunSingleNode, handleResumeReview,
    handleCancelRun, handleCopyMarkdown, handleExportMarkdown, handleDrillToInfiniteCanvas, handleCommitFromInfinite,
  } = useWorkflowRun({
    hasElectron, activeProjectId, runState, setRunState, runStatesBySessionRef, setRunStatesBySession, setRunStateForSession,
    activeSop, activeSopRef, sopInputs, setSopInputs,
    setActiveSop, workflowItemsRef, slotsRef, activeSessionRef,
    sessionDataCacheRef, appendMessagesToTargetSessionRef, loadSessionWithPagingRef, setFlowNodes, setFlowEdges, setSelectedNodeId,
    handleQuickRerunNode, handleChangeNode, toggleLeftCanvas, toggleRightCanvas, setActiveCanvasTarget,
    setSyncImagesBatch, drillContext, setDrillContext, startRunRef, restoreRunRef, requestConfirm, showToast,
  });

  const handleSyncSopToInfinite = useCallback(async () => {
    if (!activeSop || !window.zaowuAPI?.syncSopToInfiniteBoard) {
      showToast(language === 'en-US' ? 'Save a workflow first, then sync it to the canvas.' : '请先保存工作流，再同步到无限画布', 'info');
      return;
    }
    const res = await window.zaowuAPI.syncSopToInfiniteBoard({
      sop: activeSop,
      sopPath: activePath || '',
      nodeOutputs: runState?.nodeOutputs || {},
    });
    if (!res?.ok) {
      showToast((res?.errors || []).join('；') || (language === 'en-US' ? 'Canvas sync failed' : '同步到无限画布失败'), 'err');
      return;
    }
    setActiveCanvasTarget('infinite');
    toggleRightCanvas(true);
    setSopBoardSyncSignal({ seq: Date.now(), boardId: res.boardId || '' });
    showToast(
      language === 'en-US'
        ? `Workflow synced to canvas "${res.board?.title || res.boardId}"`
        : `已将「${activeSop.meta?.name || '当前工作流'}」同步到无限画布，卡片修改会自动回写`,
      'ok',
    );
  }, [activeSop, activePath, runState, language, setActiveCanvasTarget, toggleRightCanvas, showToast]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.zaowuAPI?.readSopFile) return undefined;
    const onPatched = async (event) => {
      const detail = event?.detail || {};
      if (!detail.filePath || !window.zaowuAPI?.readSopFile) return;
      const fresh = await window.zaowuAPI.readSopFile({ sopPath: detail.filePath });
      if (fresh?.ok && fresh.sop) {
        applyPatchedSopRef.current?.(fresh.sop, { persistedFilePath: detail.filePath, silent: true });
      }
    };
    window.addEventListener('zaowu:sop-patched', onPatched);
    return () => window.removeEventListener('zaowu:sop-patched', onPatched);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onRunNode = (event) => {
      const nodeId = String(event?.detail?.nodeId || '').trim();
      if (!nodeId) return;
      const exists = (activeSop?.nodes || []).some((n) => n.id === nodeId);
      if (!exists) {
        showToast(language === 'en-US' ? 'This step is not in the current workflow.' : '这个环节不在当前工作流里，请先在专家画布打开对应工作流', 'info');
        return;
      }
      handleRunSingleNode(nodeId, true);
    };
    window.addEventListener('zaowu:run-sop-node', onRunNode);
    return () => window.removeEventListener('zaowu:run-sop-node', onRunNode);
  }, [activeSop, handleRunSingleNode, language, showToast]);

  const {
    sessionsList, persistSessionNow,
    appendMessagesToTargetSession, loadSessionWithPaging, handleCompressMemory, handleCreateSession,
    handleDeleteSession, handleSelectProject,
  } = useSessions({
    hasElectron, appState, projects, activeProjectId, setActiveProjectId, activeSession, setActiveSession, language,
    setRunRecords, runStatesBySessionRef, setRunStatesBySession, setRunStateForSession, setRunState,
    setAgentCanvasFocus, setActiveCanvasTarget, setActivePath, setActiveSop, setSopInputs, setFlowNodes, setFlowEdges,
    setSelectedNodeId, clearActiveSop, workflowItemsRef, handleQuickRerunNode, slotsRef, restoreRunRef, agentStatesRef,
    updateChatAgentStateRef, directorFocusRef, activeSessionRef, loadSessionWithPagingRef,
    persistSessionNowRef, appendMessagesToTargetSessionRef, sessionDataCacheRef, showToast,
  });

  const handleSessionChatModeChange = useCallback((targetChatId, nextMode, persistToDefault = false) => {
    const cleanMode = ['agent', 'plan', 'ask'].includes(nextMode) ? nextMode : 'agent';
    const targetId = targetChatId || activeSessionRef.current?.id || '';
    if (targetId) {
      const baseSess = activeSessionRef.current?.id === targetId
        ? activeSessionRef.current
        : sessionDataCacheRef.current.get(targetId);
      if (baseSess) {
        const updated = { ...baseSess, chatMode: cleanMode };
        sessionDataCacheRef.current.set(targetId, updated);
        if (activeSessionRef.current?.id === targetId) {
          activeSessionRef.current = updated;
          setActiveSession(updated);
        }
        persistSessionNow(updated, true);
      }
    }
    if (persistToDefault) {
      updateUiPrefs({ agentPrefs: { chatMode: cleanMode } });
    }
  }, [activeSessionRef, sessionDataCacheRef, setActiveSession, persistSessionNow, updateUiPrefs]);

  const {
    agentState, queuedMessages, runningChatIds, updateChatAgentState, handleSendAgentMessage, handleRespondInteraction,
    handleResolvePermission, handleSteerAgent, handleQueueMessage, handleCancelQueuedMessage, handleAbortAgent,
  } = useAgentTurn({
    hasElectron, setAppState, activeProjectId, activeSessionRef, setActiveSession, activeSessionId, language,
    defaultChatMode: uiPrefs?.agentPrefs?.chatMode || 'agent',
    onSessionChatModeChange: (cid, mode) => handleSessionChatModeChange(cid, mode, false),
    activeSopRef, sopInputs, setSopInputs, slots, ideLayout, agentStatesBySession, setAgentStatesBySession,
    agentStatesRef, updateChatAgentStateRef, sessionDataCacheRef, persistSessionNow, appendMessagesToTargetSession,
    toggleLeftCanvas, toggleRightCanvas, setActiveCanvasTarget, setSelectedNodeId, setAgentCanvasFocus,
    followAgentRef, handleApplyPatchedSop, handleApplyBlueprint, handleStartRun, refreshAllRef, showToast,
  });

  const rawWorkflowItemsRef = useRef([]);
  const refreshAll = useCallback(async (keepPath = '', preserveSession = false) => {
    if (!hasElectron) return;
    markStartup('refreshAllStart');
    // 与状态/工作流 IPC 并行预热首启画廊代码块，避免串行等待（首次失败不影响主流程，后续仍由 Suspense 按需加载）。
    import('./components/OnboardingStudio.jsx').catch(() => {});
    const [st, sopRes, projList] = await Promise.all([
      window.zaowuAPI.getState(),
      window.zaowuAPI.listSops(),
      window.zaowuAPI.listProjects?.().catch(() => []) || [],
    ]);
    markStartup('refreshAllIpcResolved');
    const rawItems = sopRes?.items || [];
    rawWorkflowItemsRef.current = rawItems;
    const effectiveLanguage = st?.uiPrefs ? (() => {
      const pref = String(st.uiPrefs.language || '');
      if (pref === 'system') return (/^en/i.test((typeof navigator !== 'undefined' && navigator.language) || '') ? 'en-US' : 'zh-CN');
      return /^en/i.test(pref) ? 'en-US' : 'zh-CN';
    })() : resolvedLanguage;
    const items = rawItems.map((item) => (
      item?.sop ? { ...item, sop: localizeSop(item.sop, effectiveLanguage) } : item
    ));
    workflowItemsRef.current = items;
    setWorkflowItems(items);
    setAppState(st);
    const safeProjs = Array.isArray(projList) && projList.length > 0 ? projList : (st?.projects || []);
    setProjects(safeProjs);
    if (safeProjs.length > 0 && !activeProjectId) setActiveProjectId(safeProjs[0].id);

    if (!onboardingCheckedRef.current && st?.uiPrefs) {
      onboardingCheckedRef.current = true;
      if (!st.uiPrefs.onboarded) {
        setStudioEntry({ mode: 'gallery', sceneId: '' });
        setFirstRunOpen(true);
        markStartup('firstRunFlagSet');
      }
      if (typeof st.uiPrefs.ideLayout?.sidebarOpen === 'boolean') setSidebarOpen(st.uiPrefs.ideLayout.sidebarOpen);
    }

    if (keepPath && !preserveSession) {
      const target = items.find((i) => i.filePath === keepPath);
      if (target) selectWorkflowItem(target, st?.slots);
    } else if (!preserveSession && activePath && !items.some((i) => i.filePath === activePath)) {
      clearActiveSop();
    }
    refreshRunRecords();
  }, [hasElectron, activeProjectId, activePath, workflowItemsRef, setWorkflowItems, setSidebarOpen, selectWorkflowItem, clearActiveSop, refreshRunRecords, resolvedLanguage]);
  refreshAllRef.current = refreshAll;

  const languageRef = useRef(resolvedLanguage);
  useEffect(() => {
    workspaceStore.setState({
      activeSessionId,
      activeProjectId,
      followAgent,
    });
  }, [activeSessionId, activeProjectId, followAgent]);

  useEffect(() => {
    if (!hasElectron) return undefined;
    const unsubs = [
      workspaceStore.registerAction('startRun', (...args) => startRunRef.current?.(...args)),
      workspaceStore.registerAction('restoreRun', (...args) => restoreRunRef.current?.(...args)),
      workspaceStore.registerAction('refreshAll', (...args) => refreshAllRef.current?.(...args)),
      workspaceStore.registerAction('loadSession', (...args) => loadSessionWithPagingRef.current?.(...args)),
      workspaceStore.registerAction('persistSession', (...args) => persistSessionNowRef.current?.(...args)),
    ];
    return () => { unsubs.forEach((fn) => fn?.()); };
  }, [hasElectron]);

  // 订阅线上更新状态（含同版本 0.0.8 sha512 热更新 sameVersionRefresh）
  useEffect(() => {
    if (!hasElectron) return undefined;
    const applyUpd = (st) => {
      if (!st || typeof st !== 'object') return;
      patchUpdaterState({
        status: st.status || 'idle',
        version: st.version || '',
        currentVersion: st.currentVersion || '',
        sameVersionRefresh: Boolean(st.sameVersionRefresh),
        releaseDate: st.releaseDate || '',
        remoteSha512: st.remoteSha512 || '',
        progress: Number(st.percent ?? st.progress ?? 0) || 0,
        error: st.error || '',
        ...(st.status === 'available' || st.status === 'downloaded' ? { dismissed: false } : {}),
      });
    };
    window.zaowuAPI?.getUpdateState?.().then(applyUpd).catch(() => {});
    if (typeof window.zaowuAPI?.onUpdateStatus === 'function') {
      return window.zaowuAPI.onUpdateStatus(applyUpd);
    }
    return undefined;
  }, [hasElectron]);

  useEffect(() => {
    const prev = languageRef.current;
    languageRef.current = resolvedLanguage;
    if (!hasElectron || prev === resolvedLanguage) return;
    const raw = rawWorkflowItemsRef.current || [];
    if (!raw.length) return;
    const items = raw.map((item) => (
      item?.sop ? { ...item, sop: localizeSop(item.sop, resolvedLanguage) } : item
    ));
    workflowItemsRef.current = items;
    setWorkflowItems(items);
    const target = items.find((item) => item.filePath === activePath);
    if (target?.sop) {
      selectWorkflowItem(target, appState?.slots, { preserveRunningState: true });
    }
  }, [resolvedLanguage, hasElectron, activePath, appState?.slots, selectWorkflowItem, setWorkflowItems]);

  useEffect(() => {
    refreshAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!hasElectron || !window.zaowuAPI.onProjectsUpdated) return undefined;
    return window.zaowuAPI.onProjectsUpdated((nextProjects) => {
      if (Array.isArray(nextProjects)) setProjects(nextProjects);
    });
  }, [hasElectron]);

  const refreshCollabStatus = useCallback(async () => {
    if (!hasElectron || !window.zaowuAPI.getCollabStatus) return;
    try { setCollabState(await window.zaowuAPI.getCollabStatus()); } catch {}
  }, [hasElectron]);

  useEffect(() => {
    refreshCollabStatus();
    if (!hasElectron || !window.zaowuAPI.onCollabEvent) return undefined;
    return window.zaowuAPI.onCollabEvent((ev) => {
      if (!ev) return;
      if (ev.type === 'collab:sync') {
        setCollabState((prev) => ({ ...prev, client: { connected: true, connInfo: ev.connInfo || prev.client?.connInfo, snapshot: ev.snapshot || prev.client?.snapshot } }));
      } else if (ev.type === 'collab:disconnected') {
        setCollabState((prev) => ({ ...prev, client: { connected: false, snapshot: null } }));
      }
    });
  }, [hasElectron, refreshCollabStatus]);

  useEffect(() => {
    if (!hasElectron || !window.zaowuAPI) return undefined;
    const cmdClient = createRendererCommandClient({ zaowuAPI: window.zaowuAPI });
    return cmdClient.subscribeRemoteExecutions((envelope) => {
      // SH07: 严格校验 command-bus 广播归属会话，非前台会话绝不改写前台画布或强拽切视图
      const envSessionId = extractEnvelopeSessionId(envelope);
      const isForegroundEnvelope = shouldApplyRemoteCommandEnvelope(envelope, activeSessionRef.current?.id || '');
      if (envelope.commandId === 'workflow.patchNodes' && envelope.data?.sop && applyPatchedSopRef.current) {
        if (!isForegroundEnvelope) return;
        applyPatchedSopRef.current(envelope.data.sop);
      } else if (envelope.source === 'agent' && String(envelope.commandId || '').startsWith('infinite.')) {
        const isTurnRunning = envSessionId
          ? Boolean(agentStatesRef.current?.[envSessionId]?.assisting)
          : Object.values(agentStatesRef.current || {}).some((s) => Boolean(s?.assisting));
        if (!isTurnRunning) return;
        const focusObj = {
          targetCanvas: 'infinite',
          boardId: envelope.data?.board?.id || envelope.args?.boardId || '',
          nodeId: envelope.data?.node?.id || envelope.args?.nodeId || envelope.args?.targetNodeId || '',
          nodeTitle: envelope.data?.node?.data?.title || envelope.data?.board?.title || '',
          seq: Date.now(),
        };
        if (envSessionId) {
          updateChatAgentStateRef.current?.(envSessionId, (prev) => ({ ...prev, lastCanvasFocus: focusObj }));
        }
        if (!isForegroundEnvelope) return;
        setAgentCanvasFocus(focusObj);
        if (followAgentRef.current) { setActiveCanvasTarget('infinite'); toggleRightCanvas(true); }
      } else if (envelope.commandId === 'theme.toggle' && envelope.data?.state) {
        setAppState(envelope.data.state);
      } else if (envelope.commandId === 'view.switch' && envelope.args?.viewMode) {
        if (!isForegroundEnvelope) return;
        const vm = envelope.args.viewMode;
        if (vm === 'canvas') toggleLeftCanvas(true);
        else if (vm === 'infinite') toggleRightCanvas(true);
        else if (vm === 'form') setFormOpen(true);
        else if (vm === 'agent') { setOpenLeft(false); setOpenRight(false); setMaxPanel(''); }
      }
    });
  }, [hasElectron, applyPatchedSopRef, setActiveCanvasTarget, setOpenLeft, setOpenRight, setMaxPanel, toggleLeftCanvas, toggleRightCanvas]);

  const activeProject = useMemo(() => projects.find((p) => p.id === activeProjectId) || projects[0] || { id: 'proj_ungrouped', name: '未分组项目' }, [projects, activeProjectId]);
  const sidebarTodos = useMemo(() => {
    const items = [];
    for (const [sid, st] of Object.entries(runStatesBySession)) {
      if (st?.reviewPending) {
        const sessTitle = sessionsList.find((s) => s.id === sid)?.title || (sid === activeSessionId ? activeSession?.title : '') || '创作对话';
        items.push({
          id: `local_rev_${sid}_${st.reviewPending.nodeId}`,
          sessionId: sid,
          title: `${sid === activeSessionId ? (activeSop?.meta?.name || '工作流') : sessTitle} · ${st.reviewPending.nodeTitle}`,
          meta: 'Agent 发起人工确认卡点 · 待审批',
          kind: 'local_review',
        });
      }
    }
    (collabState?.client?.snapshot?.tasks || []).filter((t) => t.status === 'pending').forEach((t) => {
      items.push({ id: `collab_${t.taskId}`, title: `${t.sopName} · ${t.nodeTitle}`, meta: `${t.initiatorName} 指派给 ${t.requiredRole}`, kind: 'collab_task' });
    });
    return items;
  }, [runStatesBySession, sessionsList, activeSessionId, activeSession?.title, activeSop?.meta?.name, collabState?.client?.snapshot?.tasks]);

  const directorSkills = useMemo(
    () => (Array.isArray(appState?.extensions) ? appState.extensions.filter((e) => e && e.type === 'agent_skill') : []),
    [appState?.extensions],
  );

  const handleToggleDirectorSkill = useCallback((skillId) => {
    if (!skillId) return;
    const cur = activeSessionRef.current;
    if (!cur?.id) return;
    const prevIds = Array.isArray(cur.directorSkillIds) ? cur.directorSkillIds : [];
    const exists = prevIds.includes(skillId);
    const nextIds = exists ? prevIds.filter((id) => id !== skillId) : [...prevIds, skillId];
    const nextSess = { ...cur, directorSkillIds: nextIds, updatedAt: new Date().toISOString() };
    activeSessionRef.current = nextSess;
    setActiveSession(nextSess);
    persistSessionNow(nextSess, true);
  }, [persistSessionNow]);

  const handleSelectSopForSession = useCallback((item, options = {}) => {
    if (!item) return;
    const selected = selectWorkflowItem(item, slots, options);
    const cur = activeSessionRef.current;
    if (cur?.id) {
      const nextSop = selected?.sop || item.sop || null;
      const nextInputs = selected?.inputs || {};
      const nextSess = {
        ...cur,
        sopPath: item.filePath || '',
        sopId: nextSop?.meta?.id || '',
        sopName: nextSop?.meta?.name || item.fileName || '',
        sopInputs: nextInputs,
        sopSnapshot: nextSop ? JSON.parse(JSON.stringify(nextSop)) : null,
        updatedAt: new Date().toISOString(),
      };
      activeSessionRef.current = nextSess;
      setActiveSession(nextSess);
      persistSessionNow(nextSess, true);
    }
  }, [selectWorkflowItem, slots, persistSessionNow]);

  const handleClearSopForSession = useCallback(() => {
    clearActiveSop();
    const cur = activeSessionRef.current;
    if (cur?.id) {
      const nextSess = {
        ...cur,
        sopPath: '',
        sopId: '',
        sopName: '',
        sopInputs: {},
        sopSnapshot: null,
        updatedAt: new Date().toISOString(),
      };
      activeSessionRef.current = nextSess;
      setActiveSession(nextSess);
      persistSessionNow(nextSess, true);
    }
  }, [clearActiveSop, persistSessionNow]);

  const handleInputsChangeForSession = useCallback((nextInputsOrUpdater) => {
    setSopInputs((prev) => {
      const next = typeof nextInputsOrUpdater === 'function' ? nextInputsOrUpdater(prev) : nextInputsOrUpdater;
      const safeNext = next || {};
      saveCurrentSopDraft(safeNext, activeSopRef.current);
      const cur = activeSessionRef.current;
      if (cur?.id && (cur.sopPath || cur.sopId || cur.sopSnapshot || activeSopRef.current)) {
        const nextSess = { ...cur, sopInputs: safeNext, updatedAt: new Date().toISOString() };
        activeSessionRef.current = nextSess;
        setActiveSession(nextSess);
        persistSessionNow(nextSess);
      }
      return safeNext;
    });
  }, [setSopInputs, saveCurrentSopDraft, activeSopRef, persistSessionNow]);

  const handleResetSopInputsForSession = useCallback(() => {
    const defaults = resetSopInputsToDefault(activeSopRef.current);
    const cur = activeSessionRef.current;
    if (cur?.id && (cur.sopPath || cur.sopId || cur.sopSnapshot || activeSopRef.current)) {
      const nextSess = { ...cur, sopInputs: defaults || {}, updatedAt: new Date().toISOString() };
      activeSessionRef.current = nextSess;
      setActiveSession(nextSess);
      persistSessionNow(nextSess, true);
    }
  }, [resetSopInputsToDefault, activeSopRef, persistSessionNow]);

  const handleOpenSopForm = useCallback(async (item = null, runningMeta = null) => {
    const switchedSession = Boolean(runningMeta?.sessionId && runningMeta.sessionId !== activeSessionRef.current?.id);
    if (switchedSession) {
      await loadSessionWithPaging(runningMeta.sessionId);
    }
    if (item) {
      const curSopPath = switchedSession ? (activeSessionRef.current?.sopPath || '') : activePath;
      const curSopId = activeSopRef.current?.meta?.id || activeSessionRef.current?.sopId || '';
      const isSameSop = Boolean(
        (item.filePath && curSopPath && item.filePath === curSopPath)
        || (switchedSession && item.sop?.meta?.id && curSopId === item.sop.meta.id),
      );
      if (!isSameSop) {
        if (!switchedSession && dirty) {
          const ok = await requestConfirm({
            title: language === 'en-US' ? 'Switch workflow?' : '切换工作流？',
            message: language === 'en-US'
              ? 'The current canvas has unsaved changes. Switching will lose them. Continue?'
              : '当前画布有未保存改动，切换后未保存修改将丢失，确定切换吗？',
            detail: language === 'en-US'
              ? `Target workflow: ${item.sop?.meta?.name || item.fileName || 'Untitled SOP'}`
              : `目标工作流：${item.sop?.meta?.name || item.fileName || '未命名 SOP'}`,
            confirmLabel: language === 'en-US' ? 'Switch' : '确定切换',
            cancelLabel: language === 'en-US' ? 'Keep editing' : '继续编辑',
            tone: 'warn',
          });
          if (!ok) return;
        }
        handleSelectSopForSession(item, { preserveRunningState: true });
      }
    } else if (!activeSopRef.current) {
      const firstValid = workflowItemsRef.current.find((w) => w.ok && w.sop);
      if (firstValid) handleSelectSopForSession(firstValid, { preserveRunningState: true });
    }
    setFormOpen(true);
  }, [activePath, dirty, requestConfirm, loadSessionWithPaging, handleSelectSopForSession, activeSopRef, workflowItemsRef]);

  const handleOpenSopFromCardInExpert = useCallback(async (entry) => {
    if (!entry) return;
    let matched = workflowItemsRef.current.find((w) => (entry.filePath && w.filePath === entry.filePath) || (entry.sopId && w.sop?.meta?.id === entry.sopId));
    if (!matched && hasElectron) {
      await refreshAll(entry.filePath || '', true);
      matched = workflowItemsRef.current.find((w) => (entry.filePath && w.filePath === entry.filePath) || (entry.sopId && w.sop?.meta?.id === entry.sopId));
    }
    if (matched) {
      handleSelectSopForSession(matched);
    } else if (entry.sop) {
      if (entry.fromBlueprint) handleApplyBlueprint(entry.sop);
      else handleApplyPatchedSop(entry.sop);
    }
    setActiveCanvasTarget('expert');
    toggleLeftCanvas(true);
  }, [hasElectron, workflowItemsRef, refreshAll, handleSelectSopForSession, handleApplyBlueprint, handleApplyPatchedSop, setActiveCanvasTarget, toggleLeftCanvas]);

  const handleOpenSopFromCardInForm = useCallback(async (entry) => {
    if (!entry) return;
    let matched = workflowItemsRef.current.find((w) => (entry.filePath && w.filePath === entry.filePath) || (entry.sopId && w.sop?.meta?.id === entry.sopId));
    if (!matched && hasElectron) {
      await refreshAll(entry.filePath || '', true);
      matched = workflowItemsRef.current.find((w) => (entry.filePath && w.filePath === entry.filePath) || (entry.sopId && w.sop?.meta?.id === entry.sopId));
    }
    if (matched) {
      await handleOpenSopForm(matched);
      return;
    }
    if (entry.sop) {
      if (entry.fromBlueprint) handleApplyBlueprint(entry.sop);
      else handleApplyPatchedSop(entry.sop);
    }
    setFormOpen(true);
  }, [hasElectron, workflowItemsRef, refreshAll, handleOpenSopForm, handleApplyBlueprint, handleApplyPatchedSop]);

  const globalCommands = useMemo(() => [
    { id: 'view-expert', title: '滑出 / 聚焦「专家画布」（工作流编排与节点编辑）', group: '视图', keywords: 'expert canvas workflow 专家 画布 流程', shortcut: 'Ctrl [', run: () => toggleLeftCanvas() },
    { id: 'view-inf', title: '滑出 / 聚焦「无限画布 · 3D 导演台」', group: '视图', keywords: 'infinite canvas 3d 无限 画布 导演', shortcut: 'Ctrl ]', run: () => toggleRightCanvas() },
    { id: 'view-3d', title: '打开 3D 导演台（双视图 14m 场记沙盘）', group: '视图', keywords: '3d stage director 导演台 机位', run: () => { toggleRightCanvas(true); showToast('请在右侧无限画布双击 3D 卡或点击工具条「全屏摆机位」进入 3D 导演台', 'info'); } },
    ...(blocks.employeeForm !== false ? [{ id: 'view-form', title: '打开「发起与审批」固定 SOP 员工填单模式', group: '视图', keywords: 'form employee approval 发起 审批 表单', run: () => handleOpenSopForm(null, null) }] : []),
    { id: 'chat-new', title: '开启全新造物 Agent 对话', group: '对话', keywords: 'new chat 新建 对话', shortcut: 'Ctrl N', run: () => handleCreateSession() },
    { id: 'sop-new', title: 'SOP · 新建空白工作流或打开社区市场', group: 'SOP', keywords: 'sop 新建 导入 市场', run: () => openSopMarket('market') },
    { id: 'sop-clone', title: '复制当前 SOP 为自定义副本', group: 'SOP', keywords: 'clone 复制 克隆', run: handleCloneSop },
    { id: 'sop-save', title: '保存当前 SOP 到本地工作流文件', group: 'SOP', keywords: 'save 保存', shortcut: 'Ctrl S', run: handleSaveSop },
    { id: 'canvas-add', title: '在专家画布新建环节节点', group: '画布', keywords: 'add node 新建 节点', run: () => { toggleLeftCanvas(true); handleAddNode({}); } },
    { id: 'canvas-layout', title: '自动整理专家画布节点排版', group: '画布', keywords: 'layout 整理 排版', run: () => { toggleLeftCanvas(true); handleAutoLayout(); } },
    { id: 'cfg-model', title: '打开模型中心与聚合中转配置', group: '设置', keywords: 'model api 密钥 中转', run: () => setSettingsModal({ open: true, page: 'model', teamTab: 'connect' }) },
    { id: 'cfg-blocks', title: '打开界面布局设置', group: '设置', keywords: 'layout 界面 布局 自定义', run: () => setSettingsModal({ open: true, page: 'layout', teamTab: 'connect' }) },
    { id: 'cfg-team', title: '打开团队与企业协作中心（局域网 / 私有服务器）', group: '设置', keywords: 'team collab lan server 团队 协作 局域网', run: () => setSettingsModal({ open: true, page: 'team', teamTab: 'connect' }) },
    { id: 'cfg-settings', title: '打开主题、创作者规则、飞书与高阶设置', group: '设置', keywords: 'settings feishu theme 飞书 主题 规则', run: () => setSettingsModal({ open: true, page: 'general', teamTab: 'connect' }) },
    { id: 'cfg-theme', title: `切换${themePrefs.mode === 'dark' ? '清透浅色' : '沉浸暗夜'}主题`, group: '外观', keywords: 'dark light theme 暗夜 浅色', run: handleToggleTheme },
    { id: 'cfg-showcase', title: '打开设计系统与基础组件展示页', group: '外观', keywords: 'design system tokens showcase 展示 组件', run: () => setShowcaseOpen(true) },
    { id: 'cfg-design-studio', title: '打开 ZaoWu Design Studio（活交互产物与品牌令牌）', group: '视图', keywords: 'design studio artifact tokens 设计 工作室', run: () => setDesignStudioOpen(true) },
    { id: 'cfg-timeline', title: '展开 / 折叠轻量多轨时间线', group: '视图', keywords: 'timeline jianying fcpxml 时间线 剪映', run: () => setTimelineExpanded() },
    { id: 'cfg-gift', title: '打开共创码与开源 GitHub 支持', group: '社区', keywords: 'gift 共创码 github', run: () => setSettingsModal({ open: true, page: 'about', teamTab: 'connect' }) },
  ], [blocks.employeeForm, themePrefs.mode, toggleLeftCanvas, toggleRightCanvas, showToast, handleOpenSopForm, handleCreateSession, handleCloneSop, handleSaveSop, handleAddNode, handleAutoLayout, handleToggleTheme, openSopMarket]);

  useEffect(() => {
    const onKeyDown = (e) => {
      const mod = e.metaKey || e.ctrlKey;
      const inEditable = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '');
      if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); setCmdOpen((v) => !v); }
      else if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); handleSaveSop(); }
      else if (mod && e.key.toLowerCase() === 'b' && !inEditable) { e.preventDefault(); setSidebarOpen((v) => !v); }
      else if (mod && e.key.toLowerCase() === 'n' && !inEditable) { e.preventDefault(); handleCreateSession(); }
      else if (mod && e.key === '[') { e.preventDefault(); toggleLeftCanvas(); }
      else if (mod && e.key === ']') { e.preventDefault(); toggleRightCanvas(); }
      else if (e.key === 'Escape') {
        if (confirmDialog.open || document.querySelector('[role="alertdialog"]')) return;
        if (topMoreOpen) { setTopMoreOpen(false); return; }
        if (designStudioOpen) { setDesignStudioOpen(false); setPrimaryFlow('studio'); return; }
        if (document.querySelector('[aria-label="双视图 3D 导演舞台"]')) return;
        if (!cmdOpen && !settingsModal.open && !sopMarketModal.open && !formOpen && !projectDrawer.open && !onboardingOpen && showcaseOpen) {
          setShowcaseOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSaveSop, handleCreateSession, setSidebarOpen, toggleLeftCanvas, toggleRightCanvas, confirmDialog.open, topMoreOpen, designStudioOpen, cmdOpen, settingsModal.open, sopMarketModal.open, formOpen, projectDrawer.open, onboardingOpen, showcaseOpen]);

  const isTeamOnline = Boolean(collabState?.host?.running || collabState?.client?.connected);
  const showUpdateBanner = Boolean(
    !updaterState.dismissed
    && ['available', 'downloading', 'downloaded', 'error'].includes(updaterState.status),
  );
  const pendingHitlNode = useMemo(() => {
    if (activeHitlGate) return activeHitlGate;
    if (!runState?.reviewPending) return null;
    const nodeTitle = String(runState.reviewPending.nodeTitle || '');
    const inferredGate = /gate\s*1|提案|创意/i.test(nodeTitle)
      ? 1
      : /gate\s*2|视觉|设计|design/i.test(nodeTitle)
        ? 2
        : /gate\s*4|终审|签字|合规|交付/i.test(nodeTitle)
          ? 4
          : 3;
    return {
      gate: inferredGate,
      runId: runState.runId || '',
      nodeId: runState.reviewPending.nodeId || '',
      title: nodeTitle,
    };
  }, [activeHitlGate, runState?.reviewPending, runState?.runId]);

  const handleSwitchPrimaryFlow = useCallback((flow) => {
    setPrimaryFlow(flow);
    if (flow === 'studio') {
      setDesignStudioOpen(false);
      setOpenLeft(false);
      setOpenRight(false);
      setMaxPanel('');
    } else if (flow === 'workspace') {
      if (!openLeft && !openRight && !designStudioOpen) {
        setActiveCanvasTarget('infinite');
        toggleRightCanvas(true);
      }
    } else if (flow === 'delivery') {
      setProjectDrawer({ open: true, tab: 'artifacts', project: activeProject });
    }
  }, [openLeft, openRight, designStudioOpen, activeProject, setOpenLeft, setOpenRight, setMaxPanel, setActiveCanvasTarget, toggleRightCanvas]);

  const handleDownloadUpdateClick = useCallback(async () => {
    try {
      if (window.zaowuAPI?.downloadUpdate) {
        patchUpdaterState({ status: 'downloading', progress: 1 });
        await window.zaowuAPI.downloadUpdate();
      }
    } catch (err) {
      patchUpdaterState({ status: 'error', error: String(err?.message || err) });
    }
  }, []);

  const handleInstallUpdateClick = useCallback(async () => {
    try {
      await window.zaowuAPI?.installUpdate?.();
    } catch (err) {
      showToast(String(err?.message || err), 'err');
    }
  }, [showToast]);

  const handleSubmitHitlDecision = useCallback(async (payload = {}) => {
    try {
      if (window.zaowuAPI?.hitlSubmitDecision) {
        await window.zaowuAPI.hitlSubmitDecision(payload);
      }
      if (payload.decision === 'approve' && runState?.reviewPending) {
        await handleResumeReview?.({ decision: 'approve', note: payload.note || '' });
      }
      setActiveHitlGate(null);
      showToast(language === 'en-US' ? 'Decision recorded.' : '已记录审批拍板并继续流程', 'ok');
    } catch (err) {
      showToast(String(err?.message || err), 'err');
    }
  }, [runState?.reviewPending, handleResumeReview, language, showToast]);

  const handleRejectHitlShot = useCallback(async (payload = {}) => {
    try {
      if (window.zaowuAPI?.hitlSubmitDecision) {
        await window.zaowuAPI.hitlSubmitDecision({ ...payload, decision: 'reject' });
      }
      if (runState?.reviewPending) {
        await handleResumeReview?.({ decision: 'reject', note: payload.note || '', shotIndex: payload.shotIndex });
      }
      showToast(language === 'en-US' ? 'Single-shot recompute triggered.' : '已打回该异常镜头，仅重算单镜', 'info');
    } catch (err) {
      showToast(String(err?.message || err), 'err');
    }
  }, [runState?.reviewPending, handleResumeReview, language, showToast]);

  // 组件展示页优先视图 (B-12)。必须放在所有 hook 之后：提前 return 会让后面的 hook 少执行一次，React 直接报错，整个窗口白屏
  if (showcaseOpen) {
    return (
      <Suspense fallback={null}>
        <DesignSystemShowcase
          themeMode={themePrefs.mode === 'dark' ? 'dark' : 'light'}
          onToggleTheme={handleToggleTheme}
          onBack={() => setShowcaseOpen(false)}
        />
      </Suspense>
    );
  }

  return (
    <div className={`zw-app${sidebarOpen ? ' sb-open' : ''}${firstRunOpen ? ' is-studio' : ''}`}>
      <Sidebar
        open={sidebarOpen}
        onToggleOpen={() => setSidebarOpen((v) => !v)}
        onNewChat={() => handleCreateSession()}
        onOpenPalette={() => setCmdOpen(true)}
        todos={sidebarTodos}
        onClickTodo={async (todo) => {
          if (todo.kind === 'collab_task') {
            setSettingsModal({ open: true, page: 'team', teamTab: 'tickets' });
          } else {
            if (todo.sessionId && todo.sessionId !== activeSessionRef.current?.id) {
              await loadSessionWithPaging(todo.sessionId);
            }
            setFormOpen(true);
          }
        }}
        projects={projects}
        activeProjectId={activeProjectId}
        onSelectProject={handleSelectProject}
        onCreateProject={async (cleanName) => {
          const name = typeof cleanName === 'string' ? cleanName.trim() : '';
          if (!name || !window.zaowuAPI?.createProject) return;
          const created = await window.zaowuAPI.createProject({ name });
          await refreshAll('', true);
          if (created?.id) { setActiveProjectId(created.id); await handleCreateSession(created.id); showToast(`已创建项目「${created.name}」并开启独立新对话`, 'ok'); }
        }}
        onOpenProjectTab={(projOrId, tab) => {
          const targetProj = typeof projOrId === 'string'
            ? (projects.find((p) => p.id === projOrId) || activeProject)
            : (projOrId || activeProject);
          setProjectDrawer({ open: true, tab, project: targetProj });
        }}
        sops={workflowItems}
        activeSopPath={activePath}
        runningRunsBySopId={runningRunsBySopId}
        onSelectSop={async (item) => {
          if (dirty) {
            const ok = await requestConfirm({
              title: language === 'en-US' ? 'Switch workflow?' : '切换工作流？',
              message: language === 'en-US'
                ? 'Unsaved changes will be lost. Switch workflows anyway?'
                : '未保存改动将丢失，确定切换工作流吗？',
              detail: language === 'en-US'
                ? `Target workflow: ${item.sop?.meta?.name || item.fileName || 'Untitled SOP'}`
                : `目标工作流：${item.sop?.meta?.name || item.fileName || '未命名 SOP'}`,
              confirmLabel: language === 'en-US' ? 'Switch' : '确定切换',
              cancelLabel: language === 'en-US' ? 'Keep editing' : '继续编辑',
              tone: 'warn',
            });
            if (!ok) return;
          }
          handleSelectSopForSession(item); setActiveCanvasTarget('expert'); toggleLeftCanvas(true);
          showToast(language === 'en-US' ? `SOP loaded: "${item.sop?.meta?.name || item.fileName}"` : `已载入 SOP「${item.sop?.meta?.name || item.fileName}」`, 'ok');
        }}
        onOpenSopForm={handleOpenSopForm}
        onDeleteSop={handleDeleteSop}
        onOpenMarket={(tab = 'market') => openSopMarket(tab)}
        sessions={sessionsList}
        activeSessionId={activeSessionId}
        runningChatIds={runningChatIds}
        runStatesBySession={runStatesBySession}
        onSelectSession={(id) => loadSessionWithPaging(id)}
        onDeleteSession={handleDeleteSession}
        runRecords={runRecords}
        activeRunId={runState.runId}
        onSelectRunRecord={(rec) => handleRestoreRunRecord(rec)}
        onDeleteRunRecord={handleDeleteRunRecord}
        userProfile={uiPrefs.userProfile}
        teamOnline={isTeamOnline}
        language={language}
        onOpenSettings={(pageId = 'general', teamTab = 'connect') => setSettingsModal({ open: true, page: pageId, teamTab })}
        onRequestConfirm={requestConfirm}
      />

      <div className="zw-main">
        {showUpdateBanner && (
          <div
            className={`zw-update-banner${updaterState.status === 'downloaded' ? ' is-ready' : (updaterState.status === 'error' ? ' is-err' : '')}`}
            role="status"
            data-testid="updater-banner"
          >
            <ZwIcon name={updaterState.status === 'error' ? 'triangle-alert' : 'refresh-cw'} size={13} />
            <span className="zw-update-msg">
              {updaterState.status === 'downloading'
                ? t('updater.downloading', { percent: Math.round(updaterState.progress || 0) })
                : updaterState.status === 'downloaded'
                  ? t('updater.readyToInstall')
                  : updaterState.status === 'error'
                    ? (updaterState.error || (language === 'en-US' ? 'Update check failed' : '更新异常'))
                    : updaterState.sameVersionRefresh
                      ? t('updater.hotfixAvailable', { version: updaterState.version || updaterState.currentVersion || '0.0.8' })
                      : t('updater.versionAvailable', { version: updaterState.version || '' })}
            </span>
            {updaterState.status === 'available' && (
              <button type="button" className="zw-btn sm pri" onClick={handleDownloadUpdateClick}>
                {t('updater.downloadBtn')}
              </button>
            )}
            {updaterState.status === 'downloaded' && (
              <button type="button" className="zw-btn sm pri" onClick={handleInstallUpdateClick}>
                {t('updater.installBtn')}
              </button>
            )}
            <button type="button" className="zw-btn sm ghost" onClick={() => patchUpdaterState({ dismissed: true })}>
              {t('updater.dismiss')}
            </button>
          </div>
        )}

        <header className="zw-top">
          <nav className="zw-crumb" aria-label={t('nav.appBrand') || 'Navigation'}>
            <button type="button" className="zw-crumb-proj c1" onClick={() => setProjectDrawer({ open: true, tab: 'artifacts', project: activeProject })} title={t('nav.projectTooltip')}>
              {(!activeProject || activeProject.id === 'proj_ungrouped' || activeProject.isDefaultUngrouped || activeProject.name === '未分组项目')
                ? t('nav.ungroupedProject')
                : activeProject.name}
            </button>
            <ZwIcon name="chevron-right" size={14} className="c1" />
            <b>{activeSession?.title || t('nav.newChatTitle')}</b>
          </nav>

          <span className="sp" />

          {/* 极简互斥 4 项主导航 + 更多进阶工具菜单 */}
          <nav className="zw-flow-nav" aria-label={language === 'en-US' ? 'Primary navigation' : '主导航'} data-testid="primary-flow-nav">
            <button
              type="button"
              className={`zw-flow-tab${!designStudioOpen && !projectDrawer.open && !openLeft && !openRight && !firstRunOpen && !longformOpen ? ' is-active' : ''}`}
              title={language === 'en-US' ? 'Clean chat home' : '回到简洁创作对话首页'}
              data-testid="flow-tab-studio"
              onClick={() => {
                setTopMoreOpen(false);
                setFirstRunOpen(false);
                setLongformOpen(false);
                setProjectDrawer((p) => ({ ...p, open: false }));
                handleSwitchPrimaryFlow('studio');
              }}
            >
              <ZwIcon name="message-square" size={13} />
              <span>{language === 'en-US' ? 'Home' : '创作台'}</span>
            </button>
            <button
              type="button"
              className={`zw-flow-tab${firstRunOpen ? ' is-active' : ''}`}
              title={language === 'en-US' ? 'Open the 6-scene commercial studio gallery' : '免配置 6 大商业场景画廊：选场景 → 改词 → 直出 1080P'}
              data-testid="top-open-gallery-btn"
              onClick={() => {
                setTopMoreOpen(false);
                setDesignStudioOpen(false);
                openOnboardingStudio();
              }}
            >
              <ZwIcon name="video" size={13} />
              <span>{language === 'en-US' ? 'Make Video' : '做视频'}</span>
            </button>
            <button
              type="button"
              className={`zw-flow-tab${designStudioOpen ? ' is-active' : ''}`}
              title={t('flow.designStudioTitle')}
              data-testid="top-open-design-studio-btn"
              onClick={() => {
                setTopMoreOpen(false);
                setFirstRunOpen(false);
                setLongformOpen(false);
                setDesignStudioOpen(true);
              }}
            >
              <ZwIcon name="palette" size={13} />
              <span>{language === 'en-US' ? 'Design Studio' : '设计工作室'}</span>
            </button>
            <button
              type="button"
              className={`zw-flow-tab${projectDrawer.open && !designStudioOpen ? ' is-active' : ''}`}
              title={t('flow.deliveryTitle')}
              data-testid="flow-tab-delivery"
              onClick={() => {
                setTopMoreOpen(false);
                setDesignStudioOpen(false);
                handleSwitchPrimaryFlow('delivery');
              }}
            >
              <ZwIcon name="folder" size={13} />
              <span>{language === 'en-US' ? 'Projects' : '项目交付'}</span>
            </button>
          </nav>

          <div className="zw-top-more-wrap">
            <button
              type="button"
              className={`zw-tbtn${topMoreOpen || openLeft || openRight || longformOpen ? ' on' : ''}`}
              data-testid="top-more-tools-btn"
              aria-expanded={topMoreOpen}
              onClick={() => setTopMoreOpen((v) => !v)}
              title={language === 'en-US' ? 'Advanced tools' : '展开进阶工具'}
            >
              <ZwIcon name="sliders-horizontal" size={14} />
              <span className="lb">{language === 'en-US' ? 'Tools' : '工具'}</span>
              <ZwIcon name="chevron-down" size={12} />
            </button>
            {topMoreOpen && (
              <>
                <div className="zw-top-more-backdrop" onClick={() => setTopMoreOpen(false)} aria-hidden="true" />
                <div className="zw-top-more-menu" role="menu" data-testid="top-more-tools-menu">
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="top-open-longform-btn"
                    onClick={() => { setTopMoreOpen(false); openLongformWorkbench(); }}
                  >
                    <ZwIcon name="file-text" size={14} />
                    <span>
                      <b>{language === 'en-US' ? 'Longform Clips' : '长文口播切片'}</b>
                      <small>{language === 'en-US' ? 'Paste 2000+ chars to split into 1080P clips' : '长文拆成 3–6 条切片并支持单段重做'}</small>
                    </span>
                  </button>
                  {blocks.expertCanvas !== false && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => { setTopMoreOpen(false); setPrimaryFlow('workspace'); toggleLeftCanvas(); }}
                    >
                      <ZwIcon name="zw-expert" size={14} />
                      <span>
                        <b>{t('nav.expertCanvas')}</b>
                        <small>{language === 'en-US' ? 'SOP workflow graph with review gates' : '可改可审的 .sop.json 专家工作流'}</small>
                      </span>
                    </button>
                  )}
                  {blocks.infiniteCanvas !== false && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => { setTopMoreOpen(false); setPrimaryFlow('workspace'); toggleRightCanvas(); }}
                    >
                      <ZwIcon name="zw-infinite" size={14} />
                      <span>
                        <b>{t('nav.infiniteCanvas')}</b>
                        <small>{language === 'en-US' ? 'Freeform storyboard, 3D stage & variants' : '分镜卡、3D 机位台与多版本抽卡对比'}</small>
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setTopMoreOpen(false); setTimelineExpanded(!timelineExpanded); }}
                  >
                    <ZwIcon name="video" size={14} />
                    <span>
                      <b>{timelineExpanded ? (language === 'en-US' ? 'Hide Timeline' : '收起多轨时间线') : (language === 'en-US' ? 'Open Timeline' : '展开多轨时间线')}</b>
                      <small>{language === 'en-US' ? 'Export MP4, JianYing draft or FCPXML' : '按需剪辑并导出剪映草稿 / FCPXML'}</small>
                    </span>
                  </button>
                </div>
              </>
            )}
          </div>
        </header>

        <div
          ref={stageRef}
          className={stageClass}
          style={{ '--panel-px': `${panelPx}px`, '--panel-basis': `${panelPx}px` }}
        >
          <div className="zw-slot zw-slot-l" aria-hidden={!openLeft && maxPanel !== 'L'}>
            <div className="zw-panel">
              {expertPanelSeen && (
              <Suspense fallback={null}>
              <ExpertCanvasPanel
                activeSop={activeSop} activeItem={activeItem} nodeTypes={nodeTypes} flowNodes={flowNodes} flowEdges={flowEdges}
                onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect}
                onSelectNode={(id) => setSelectedNodeId(id)} selectedNode={selectedNode} selectedNodeIndex={selectedNodeIndex}
                openInspectorSignal={openInspectorSignal} openFormBuilderSignal={openFormBuilderSignal}
                runState={runState} slots={slots} uiPrefs={uiPrefs} language={language} dirty={dirty} saving={saving}
                maximized={maxPanel === 'L'} isTriMode={false} canDrillInfinite={blocks.infiniteCanvas !== false} runRecords={runRecords}
                onToggleMax={() => setMaxPanel((m) => (m === 'L' ? '' : 'L'))}
                onClosePanel={() => { setMaxPanel(''); setOpenLeft(false); }}
                onAddNodePreset={handleAddNode} onAutoLayout={handleAutoLayout} onAutoFixSop={handleAutoFixSop}
                onOpenWorkflowsDir={() => window.zaowuAPI?.openWorkflowsDir?.()} onSaveSop={handleSaveSop} onCloneSop={handleCloneSop}
                onOpenMarket={(tab = 'local') => openSopMarket(tab)} onImportLocalSop={handleImportSop} onExportSop={handleExportSop}
                onPublishToTeam={async () => {
                  if (!activeSop || !window.zaowuAPI?.publishCollabSop) return;
                  if (!collabState?.client?.connected) { setSettingsModal({ open: true, page: 'team', teamTab: 'runs' }); showToast('请先在设置中连接团队协作房间或服务器', 'info'); return; }
                  await window.zaowuAPI.publishCollabSop(activeSop);
                  showToast(`已将「${activeSop.meta?.name}」发布至团队共享 SOP 库`, 'ok');
                }}
                onShareToCommunity={() => activeSop && handleShareSop(activeSop)} onOpenFormRun={() => setFormOpen(true)}
                onStartRun={() => handleStartRun('')} onCancelRun={handleCancelRun} onChangeNode={handleChangeNode}
                onUpdateSopInputs={updateSopInputs} onDeleteNode={handleDeleteNode}
                onRerunFromNode={(id) => handleStartRun(id)} onRetryNodeWithOptions={handleRerunFailedNode} onRunSingleNode={handleRunSingleNode}
                onDrillToInfinite={handleDrillToInfiniteCanvas} onToggleEdgeType={handleToggleEdgeType} onDeleteEdge={handleDeleteEdge}
                onSyncToInfinite={handleSyncSopToInfinite}
                onDuplicateNode={handleDuplicateNode}
                onOpenSettings={(pageId = 'model') => setSettingsModal({ open: true, page: pageId, teamTab: 'connect' })}
                onShowToast={showToast}
                onDismissHint={(hintKey) => updateUiPrefs({ dismissedHints: [...(uiPrefs.dismissedHints || []), hintKey] })}
                onMuteHints={() => updateUiPrefs({ muteHints: true })}
                onSelectedNodeChange={setFocusedInfiniteNode}
                clearSelectionSignal={clearInfiniteSelSeq}
              />
              </Suspense>
              )}
            </div>
          </div>

          {openLeft && !maxPanel && (
            <div
              className={`zw-splitter${isResizing ? ' is-dragging' : ''}`}
              role="separator"
              aria-orientation="vertical"
              aria-label={language === 'en-US' ? 'Resize expert canvas split' : '左右拖拽调整专家画布与对话区比例，双击复位'}
              title={language === 'en-US' ? 'Drag to resize · Double-click to reset' : '拖拽调整分栏宽度 · 双击复位'}
              onPointerDown={(e) => startSplitDrag(e, 'L')}
              onDoubleClick={resetSplitRatio}
            />
          )}

          <DirectorPanel
            sop={activeSop} appState={appState} runState={runState} inputs={sopInputs} uiPrefs={uiPrefs}
            sessionsList={sessionsList} activeSession={activeSession} agentState={agentState}
            selectedNodeId={selectedNodeId}
            focusedInfiniteNode={focusedInfiniteNode}
            onClearFocusedNode={() => {
              setFocusedInfiniteNode(null);
              setSelectedNodeId('');
              setClearInfiniteSelSeq((n) => n + 1);
            }}
            chatMode={activeSession?.chatMode || uiPrefs?.agentPrefs?.chatMode || 'agent'}
            onChangeChatMode={(mode) => handleSessionChatModeChange(activeSession?.id || activeSessionId, mode, true)}
            onNewSession={() => handleCreateSession()}
            workflowItems={workflowItems}
            directorSkills={directorSkills}
            extensionsList={appState?.extensions || []}
            activeProject={activeProject}
            activeDirectorSkillIds={Array.isArray(activeSession?.directorSkillIds) ? activeSession.directorSkillIds : []}
            onToggleDirectorSkill={handleToggleDirectorSkill}
            onSelectSopForSession={handleSelectSopForSession}
            onClearSopForSession={handleClearSopForSession}
            onCompressMemory={handleCompressMemory} onSelectSession={(id) => loadSessionWithPaging(id)}
            onSendMessage={handleSendAgentMessage} onSteerAgent={handleSteerAgent} queuedMessages={queuedMessages}
            onQueueMessage={handleQueueMessage} onCancelQueuedMessage={handleCancelQueuedMessage} onAbortAgent={handleAbortAgent}
            onRespondInteraction={handleRespondInteraction}
            onResolvePermission={handleResolvePermission} onAttachmentsChange={(atts) => updateChatAgentState(activeSessionId, { attachments: atts })}
            onOpenSopInExpertCanvas={handleOpenSopFromCardInExpert}
            onOpenSopForm={handleOpenSopFromCardInForm}
            onSaveUiPrefs={updateUiPrefs}
            onSaveSlots={async (nextSlots) => { const nextState = await window.zaowuAPI?.saveSlots?.(nextSlots); if (nextState) setAppState(nextState); }}
            onStateChange={(nextState) => { if (nextState) setAppState(nextState); }}
            onShowToast={showToast} onInputsChange={handleInputsChangeForSession} onStartRun={handleStartRun} onResumeReview={handleResumeReview}
            onCancelRun={handleCancelRun} onRerunFailedNode={handleRerunFailedNode}
            onCopyMarkdown={handleCopyMarkdown} onExportMarkdown={handleExportMarkdown}
            onOpenSettings={(pageId = 'model') => setSettingsModal({ open: true, page: pageId, teamTab: 'connect' })}
            onOpenFirstRun={openOnboardingStudio}
            onOpenLongform={openLongformWorkbench}
            onOpenDesignStudio={() => setDesignStudioOpen(true)}
            onOpenSandbox={openOfflineSandbox}
            onOpenCanvasSide={(side) => ((side === 'R' || side === 'infinite') ? toggleRightCanvas(true) : toggleLeftCanvas(true))}
            onInspectWorkflowNode={(nodeId) => { toggleLeftCanvas(true); setSelectedNodeId(nodeId); setOpenInspectorSignal((n) => n + 1); }}
            onSyncImagesToInfinite={handleSyncImagesToInfinite} onSaveWorkflowAsSop={handleSaveWorkflowAsSop}
            onApplyBlueprint={handleApplyBlueprint} onApplyPatchedSop={handleApplyPatchedSop}
            onRefreshProject={async () => { await refreshAll('', true); }}
            registerFocusHandler={(fn) => { directorFocusRef.current = fn; }}
          />

          {openRight && !maxPanel && (
            <div
              className={`zw-splitter${isResizing ? ' is-dragging' : ''}`}
              role="separator"
              aria-orientation="vertical"
              aria-label={language === 'en-US' ? 'Resize infinite canvas split' : '左右拖拽调整对话区与无限画布比例，双击复位'}
              title={language === 'en-US' ? 'Drag to resize · Double-click to reset' : '拖拽调整分栏宽度 · 双击复位'}
              onPointerDown={(e) => startSplitDrag(e, 'R')}
              onDoubleClick={resetSplitRatio}
            />
          )}

          <div className="zw-slot zw-slot-r" aria-hidden={!openRight && maxPanel !== 'R'}>
            <div className="zw-panel">
              {infinitePanelSeen && (
              <Suspense fallback={null}>
              <InfiniteCanvasView
                appState={appState} uiPrefs={uiPrefs} drillContext={drillContext} syncImagesBatch={syncImagesBatch}
                sopSyncSignal={sopBoardSyncSignal}
                agentFocus={agentCanvasFocus} agentAssisting={Boolean(agentState?.assisting)} followAgent={followAgent} onToggleFollowAgent={() => setFollowAgent((v) => !v)}
                maximized={maxPanel === 'R'} isTriMode={false}
                onToggleMax={() => setMaxPanel((m) => (m === 'R' ? '' : 'R'))}
                onClosePanel={() => { setMaxPanel(''); setOpenRight(false); }}
                onClearDrill={() => setDrillContext(null)} onCommitToExpertNode={handleCommitFromInfinite}
                onOpenSettings={(pageId = 'model') => setSettingsModal({ open: true, page: pageId, teamTab: 'connect' })}
                onRequestConfirm={requestConfirm}
                onDismissHint={(hintKey) => updateUiPrefs({ dismissedHints: [...(uiPrefs.dismissedHints || []), hintKey] })}
                onMuteHints={() => updateUiPrefs({ muteHints: true })}
                onSelectedNodeChange={setFocusedInfiniteNode}
                clearSelectionSignal={clearInfiniteSelSeq}
              />
              </Suspense>
              )}
            </div>
          </div>
        </div>

        {timelineExpanded && (
          <Suspense fallback={null}>
            <EditorTimelinePanel
              expanded={timelineExpanded}
              onToggleExpanded={(next) => setTimelineExpanded(next)}
              language={language}
              projectTitle={activeProject?.name || 'zaowu-timeline'}
              onShowToast={showToast}
            />
          </Suspense>
        )}
      </div>

      {pendingHitlNode && (
        <div className="zw-hitl-overlay">
          <Suspense fallback={null}>
            <HitlDecisionCard
              gate={pendingHitlNode.gate}
              title={pendingHitlNode.title}
              runId={pendingHitlNode.runId}
              nodeId={pendingHitlNode.nodeId}
              language={language}
              proposals={pendingHitlNode.proposals}
              brandTokens={pendingHitlNode.brandTokens}
              flaggedShots={pendingHitlNode.flaggedShots}
              complianceSummary={pendingHitlNode.complianceSummary}
              costSummary={pendingHitlNode.costSummary}
              onOpenDesignStudio={() => setDesignStudioOpen(true)}
              onApprove={handleSubmitHitlDecision}
              onRejectShot={handleRejectHitlShot}
              onSignDelivery={(info) => showToast(language === 'en-US' ? 'Delivery sign-off recorded.' : '已完成双水印核验与终审签字', 'ok')}
            />
          </Suspense>
        </div>
      )}

      {designStudioSeen && designStudioOpen && (
        <div className="zw-ds-overlay" role="dialog" aria-label="ZaoWu Design Studio" data-testid="design-studio-overlay">
          <div className="zw-ds-topbar">
            <button
              type="button"
              className="zw-ds-back-btn"
              onClick={() => {
                setDesignStudioOpen(false);
                setPrimaryFlow('studio');
              }}
              data-testid="design-studio-close-btn"
              title={language === 'en-US' ? 'Back to Home (Esc)' : '返回创作台（Esc）'}
            >
              <ZwIcon name="arrow-left" size={14} />
              <span>{language === 'en-US' ? 'Back' : '返回创作台'}</span>
            </button>
            <span className="zw-ds-topbar-sep" aria-hidden="true" />
            <ZwIcon name="palette" size={15} />
            <b>{t('designStudio.title')}</b>
            <span className="zw-ds-topbar-hint">{language === 'en-US' ? 'Chat to design · Click canvas to tweak' : '对话自然制作 · 点画布可定点微调'}</span>
            <span className="sp" />
            <span className="zw-ds-topbar-esc">Esc</span>
          </div>
          <Suspense fallback={null}>
            <DesignStudioPanel
              active={designStudioOpen}
              onClose={() => {
                setDesignStudioOpen(false);
                setPrimaryFlow('studio');
              }}
              onToast={(msg, kind) => showToast(msg, kind || 'info')}
            />
          </Suspense>
        </div>
      )}

      {toastPresence.mounted && lastToast.text && (
        <div
          className={`zw-toast is-${lastToast.type || 'info'}`}
          data-state={toastPresence.state}
          role="status"
          aria-live="polite"
        >
          <ZwIcon
            name={
              lastToast.type === 'ok'
                ? 'circle-check'
                : lastToast.type === 'err'
                  ? 'circle-x'
                  : lastToast.type === 'warn'
                    ? 'triangle-alert'
                    : 'info'
            }
            size={15}
          />
          <span>{lastToast.text}</span>
        </div>
      )}

      {formSeen && (
        <Suspense fallback={null}>
        <EmployeeFormView
          open={formOpen} sop={activeSop} sops={workflowItems} activeSopPath={activePath}
        slots={slots} ffmpegInfo={appState?.ffmpeg}
        projectId={activeProjectId}
        collabConnected={Boolean(collabState?.client?.connected)}
        pendingTaskCount={sidebarTodos.filter((t) => t.kind === 'collab_task').length}
        language={language}
        inputs={sopInputs} runState={runState} runningRunsBySopId={runningRunsBySopId}
        onInputsChange={handleInputsChangeForSession}
        onSwitchSop={handleOpenSopForm}
        onResetInputs={handleResetSopInputsForSession}
        onConfigureSopForm={() => {
          setFormOpen(false);
          setActiveCanvasTarget('expert');
          toggleLeftCanvas(true);
          setOpenFormBuilderSignal((n) => n + 1);
        }}
        onStartRun={handleStartRun} onResumeReview={handleResumeReview} onCancelRun={handleCancelRun}
        onRetryFailedNode={handleRerunFailedNode}
        onFallbackLocalFailedNode={handleFallbackLocalFailedNode}
        onSkipFailedNode={handleSkipFailedNode}
        onInspectNode={(nodeId) => {
          setActiveCanvasTarget('expert');
          toggleLeftCanvas(true);
          setSelectedNodeId(nodeId);
          setOpenInspectorSignal((n) => n + 1);
        }}
        onOpenModelSettings={() => setSettingsModal({ open: true, page: 'model', teamTab: 'connect' })}
        onCopyMarkdown={handleCopyMarkdown} onExportMarkdown={handleExportMarkdown}
        onOpenCollabTasks={() => { setFormOpen(false); setSettingsModal({ open: true, page: 'team', teamTab: 'tickets' }); }}
        onClose={() => setFormOpen(false)}
        />
        </Suspense>
      )}

      {longformOpen && (
        <Suspense fallback={null}>
        <LongformWorkbench
          open={longformOpen}
          language={language}
          appState={appState}
          onClose={() => setLongformOpen(false)}
          onShowToast={showToast}
        />
        </Suspense>
      )}

      {firstRunOpen && (
        <Suspense fallback={null}>
        <OnboardingStudio
          open={firstRunOpen}
          language={language}
          appState={appState}
          initialView={studioEntry.mode}
          initialSceneId={studioEntry.sceneId}
          onOpenSettings={(pageId = 'model') => setSettingsModal({ open: true, page: pageId, teamTab: 'connect' })}
          onOpenInfiniteCanvas={() => {
            setFirstRunOpen(false);
            setActiveCanvasTarget('infinite');
            toggleRightCanvas(true);
          }}
          onAppStateChange={(nextState) => { if (nextState) setAppState(nextState); }}
          onShowToast={showToast}
          onDone={async () => { setFirstRunOpen(false); await updateUiPrefs({ onboarded: true }); }}
        />
        </Suspense>
      )}

      {sopMarketSeen && (
        <Suspense fallback={null}>
        <SopMarketplaceModal
        open={sopMarketModal.open} initialTab={sopMarketModal.tab} workflowItems={workflowItems}
        activeSop={activeSop} activePath={activePath}
        onSelectWorkflow={(item) => { handleSelectSopForSession(item); toggleLeftCanvas(true); }}
        onCreateBlank={handleCreateBlankSop} onImportLocalFile={handleImportSop}
        onImportFromUrl={handleImportSopUrl} onShareCurrent={handleShareSop}
        onInstalledSop={async (res) => { if (res?.filePath) { await refreshAll(res.filePath); toggleLeftCanvas(true); } }}
        onClose={() => setSopMarketModal({ open: false, tab: 'local' })}
        language={language}
      />
        </Suspense>
      )}

      {settingsSeen && (
        <Suspense fallback={null}>
        <SettingsModal
        open={settingsModal.open} initialPage={settingsModal.page} initialTeamTab={settingsModal.teamTab}
        appState={appState} uiPrefs={uiPrefs} projects={projects} activeProjectId={activeProjectId}
        collabState={collabState} activeSop={activeSop} onStateChange={setAppState} onSaveUiPrefs={updateUiPrefs}
        onSaveTeamCollab={async (patch) => { const next = await window.zaowuAPI?.saveTeamCollab?.(patch); if (next) setAppState(next); }}
        onRefreshCollab={refreshCollabStatus} onUseSharedSop={handleUseSharedSop}
        onSaveFeishu={async (patch) => { const next = await window.zaowuAPI?.saveFeishuConfig?.(patch); if (next) setAppState(next); }}
        onApplyTier={async (tierKey) => { await updateUiPrefs({ applyTier: tierKey, onboarded: true }); showToast(t('tier.switchedToast', { name: t(`tier.${tierKey}.name`) }), 'ok'); }}
        onToggleBlock={async (blockKey, enabled) => { await updateUiPrefs({ blocks: { [blockKey]: enabled }, onboarded: true }); }}
        onOpenOnboarding={() => { setSettingsModal((s) => ({ ...s, open: false })); setOnboardingOpen(true); }} onAskAgentCreateExt={(promptText) => handleSendAgentMessage(promptText)}
        onRefreshState={() => refreshAll('', true)} onShowToast={showToast}
        onRequestConfirm={requestConfirm}
        onClose={() => setSettingsModal((s) => ({ ...s, open: false }))}
      />
        </Suspense>
      )}

      {cmdSeen && (
        <Suspense fallback={null}>
        <CommandPalette
        open={cmdOpen} commands={globalCommands} projects={projects} sessions={sessionsList} sops={workflowItems}
        onSelectProject={handleSelectProject} onSelectSession={(id) => loadSessionWithPaging(id)}
        onSelectSop={(item) => { handleSelectSopForSession(item); toggleLeftCanvas(true); }}
        onClose={() => setCmdOpen(false)}
        language={language}
      />
        </Suspense>
      )}

      {onboardingSeen && (
        <Suspense fallback={null}>
        <OnboardingModal
        open={onboardingOpen} currentTier={uiPrefs.tier} language={language}
        onSelectTier={async (tierKey) => { await updateUiPrefs({ applyTier: tierKey, onboarded: true }); setOnboardingOpen(false); showToast(t('tier.enabledToast', { name: t(`tier.${tierKey}.name`) }), 'ok'); }}
        onOpenBlocks={() => { setOnboardingOpen(false); setSettingsModal({ open: true, page: 'layout', teamTab: 'connect' }); }}
        onDismiss={async () => { setOnboardingOpen(false); await updateUiPrefs({ onboarded: true }); }}
      />
        </Suspense>
      )}

      {projectDrawerSeen && (
        <Suspense fallback={null}>
        <ProjectDrawerModal
        projectDrawer={projectDrawer} activeProject={activeProject} projects={projects} runRecords={runRecords}
        onChangeTab={(tab) => setProjectDrawer((p) => ({ ...p, tab }))}
        onOpenRules={(pid) => { setProjectDrawer({ open: false, tab: 'artifacts', project: null }); setSettingsModal({ open: true, page: 'rules', teamTab: 'connect' }); if (pid) setActiveProjectId(pid); }}
        onClose={() => setProjectDrawer((p) => ({ ...p, open: false }))}
      />
        </Suspense>
      )}

      {confirmSeen && (
        <Suspense fallback={null}>
        <ConfirmDialog
        open={Boolean(confirmDialog.open)}
        title={confirmDialog.title}
        message={confirmDialog.message}
        detail={confirmDialog.detail}
        confirmLabel={confirmDialog.confirmLabel}
        cancelLabel={confirmDialog.cancelLabel}
        tone={confirmDialog.tone}
        onConfirm={() => resolveConfirmDialog(true)}
        onCancel={() => resolveConfirmDialog(false)}
      />
        </Suspense>
      )}
    </div>
  );
}
