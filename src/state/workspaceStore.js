import { useSyncExternalStore } from 'react';
import documentGraph from '../../shared/document-graph.cjs';
import commandTransaction from '../../shared/command-transaction.cjs';
import lifecycleStatecharts from '../../shared/lifecycle-statecharts.cjs';
import { createExecutionProjection } from './executionProjection.js';

const {
  createEmptyDocument,
  fromLegacyBoard,
  toLegacyBoard,
  validateDocumentGraph,
} = documentGraph;
const { createTransactionManager } = commandTransaction;
const {
  createTurnStatechart,
  createNodeExecutionStatechart,
} = lifecycleStatecharts;

/**
 * 造物 ZaoWu 统一工作区与文档状态内核（基于 React 18+ useSyncExternalStore，零外部依赖）。
 * 1. 收敛 App.jsx 中跨 Hook Ref 桥接与顶层高频 UI 状态；
 * 2. 挂载单一 Document Tree / Scene Graph + Transactional History（人类/Agent 统一 Undo/Redo）；
 * 3. 以显式 Statecharts 接管会话回合与画布节点异步执行生命周期，杜绝串台与晚到写回污染。
 */

const DEFAULT_STATE = {
  // 3 个居中互斥主 Tab：workflow（专家工作流） | studio（创作台） | design（设计工作室）
  primaryFlow: 'studio',
  // 工作室子视图：infinite | expert | design
  workspaceTab: 'infinite',
  // Design Studio 面板开关
  designStudioOpen: false,
  // 4-Gate HITL 当前聚焦的待决策门（null | { gate, runId, nodeId, title, payload }）
  activeHitlGate: null,
  // 自动跟随 Agent 视角
  followAgent: true,
  // 当前会话与运行态快照镜像（供非直接子组件与命令桥安全读取）
  activeSessionId: 'chat_default',
  activeProjectId: '',
  // 统一文档与事务历史切片（供任意组件响应式订阅 Undo/Redo 与版本）
  activeDocumentId: 'default-board',
  documentRevision: 0,
  canUndo: false,
  canRedo: false,
  lastUndoLabel: '',
  // 线上热更新（含同版本 0.0.8 sha512 热更新）
  updater: {
    status: 'idle',
    version: '',
    currentVersion: '',
    sameVersionRefresh: false,
    releaseDate: '',
    remoteSha512: '',
    progress: 0,
    error: '',
    dismissed: false,
  },
};

function createWorkspaceStore(initial = DEFAULT_STATE) {
  let state = { ...DEFAULT_STATE, ...initial };
  const listeners = new Set();
  // 命令/动作注册表，取代 App.jsx 散落的 startRunRef / refreshAllRef 等桥接 Ref
  const handlers = new Map();
  // 显式 Statecharts 注册表
  const turnMachines = new Map();
  const nodeMachines = new Map();
  const executionProjection = createExecutionProjection();

  const emit = () => {
    listeners.forEach((fn) => {
      try {
        fn();
      } catch {}
    });
  };

  function syncHistoryMetaFromTx(txMgr) {
    const doc = txMgr.getDocument();
    const summary = txMgr.getHistorySummary(1);
    const nextUndoLabel = summary.recent?.[0]?.label || '';
    const nextDocId = String(doc?.docId || state.activeDocumentId || 'default-board');
    if (
      state.activeDocumentId === nextDocId
      && state.documentRevision === doc.revision
      && state.canUndo === txMgr.canUndo()
      && state.canRedo === txMgr.canRedo()
      && state.lastUndoLabel === nextUndoLabel
    ) {
      return;
    }
    state = {
      ...state,
      activeDocumentId: nextDocId,
      documentRevision: doc.revision,
      canUndo: txMgr.canUndo(),
      canRedo: txMgr.canRedo(),
      lastUndoLabel: nextUndoLabel,
    };
    emit();
  }

  const txManager = createTransactionManager({
    initialDoc: createEmptyDocument({ docId: 'default-board', title: '默认创作画板' }),
    maxHistory: 100,
    validate: (doc) => validateDocumentGraph(doc),
    onCommit: () => {
      syncHistoryMetaFromTx(txManager);
    },
  });

  return {
    executionProjection,

    getState() {
      return state;
    },

    setState(patchOrUpdater) {
      const next = typeof patchOrUpdater === 'function'
        ? patchOrUpdater(state)
        : { ...state, ...(patchOrUpdater || {}) };
      if (!next || next === state) return state;
      state = next;
      emit();
      return state;
    },

    reset() {
      turnMachines.clear();
      nodeMachines.clear();
      executionProjection.clear();
      txManager.replaceDocument(
        createEmptyDocument({ docId: 'default-board', title: '默认创作画板' }),
        { resetHistory: true },
      );
      state = { ...DEFAULT_STATE };
      emit();
    },

    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    registerAction(name, fn) {
      if (!name) return () => {};
      if (typeof fn === 'function') {
        handlers.set(name, fn);
      } else {
        handlers.delete(name);
      }
      return () => {
        if (handlers.get(name) === fn) handlers.delete(name);
      };
    },

    invokeAction(name, ...args) {
      const fn = handlers.get(name);
      if (typeof fn !== 'function') return undefined;
      return fn(...args);
    },

    hasAction(name) {
      return typeof handlers.get(name) === 'function';
    },

    // --- 统一文档内核与事务历史 API ---
    hydrateBoardDocument(legacyBoard, opts = {}) {
      const normalized = fromLegacyBoard(legacyBoard || {}, {
        characterBank: opts.characterBank,
        projectAssets: opts.projectAssets,
        sopBinding: opts.sopBinding,
      });
      return txManager.replaceDocument(normalized, {
        resetHistory: opts.resetHistory !== false,
      });
    },

    commitDocumentTx(txSpec = {}) {
      return txManager.execute(txSpec);
    },

    commitDocumentBatch(batchSpec = {}) {
      return txManager.executeBatch(batchSpec);
    },

    undoDocument() {
      return txManager.undo();
    },

    redoDocument() {
      return txManager.redo();
    },

    getDocument() {
      return txManager.getDocument();
    },

    exportLegacyBoard() {
      return toLegacyBoard(txManager.getDocument());
    },

    getDocumentHistory(limit = 20) {
      return txManager.getHistorySummary(limit);
    },

    enqueueScopeWrite(scopeKey, asyncFn) {
      return txManager.enqueueScopeWrite(scopeKey, asyncFn);
    },

    // --- 显式 Statecharts（会话回合 & 节点异步执行） ---
    ensureTurnMachine(sessionId, turnId, { reset = false } = {}) {
      const sid = String(sessionId || 'chat_default');
      const tid = String(turnId || '');
      const existing = turnMachines.get(sid);
      if (!reset && existing && (!tid || existing.getState().context.turnId === tid)) {
        return existing;
      }
      const next = createTurnStatechart({ sessionId: sid, turnId: tid || `turn_${Date.now()}` });
      turnMachines.set(sid, next);
      return next;
    },

    sendTurnEvent(sessionId, turnId, eventType, payload = {}) {
      const machine = this.ensureTurnMachine(sessionId, turnId, {
        reset: eventType === 'START',
      });
      return machine.send(eventType, {
        sessionId: String(sessionId || 'chat_default'),
        ...(turnId ? { turnId: String(turnId) } : {}),
        ...(payload || {}),
      });
    },

    getTurnState(sessionId) {
      const sid = String(sessionId || 'chat_default');
      const existing = turnMachines.get(sid);
      return existing ? existing.getState() : null;
    },

    ensureNodeMachine(boardId, nodeId) {
      const bid = String(boardId || 'default-board');
      const nid = String(nodeId || '');
      const key = `${bid}::${nid}`;
      let existing = nodeMachines.get(key);
      if (!existing) {
        existing = createNodeExecutionStatechart({ boardId: bid, nodeId: nid });
        nodeMachines.set(key, existing);
      }
      return existing;
    },

    sendNodeEvent(boardId, nodeId, eventType, payload = {}) {
      const machine = this.ensureNodeMachine(boardId, nodeId);
      return machine.send(eventType, {
        boardId: String(boardId || 'default-board'),
        ...(payload || {}),
      });
    },

    getNodeState(boardId, nodeId) {
      const key = `${String(boardId || 'default-board')}::${String(nodeId || '')}`;
      const existing = nodeMachines.get(key);
      return existing ? existing.getState() : null;
    },
  };
}

export const workspaceStore = createWorkspaceStore();

/**
 * 订阅工作区状态的指定切片。
 * @param {(s: typeof DEFAULT_STATE) => any} selector 选择器函数
 * @param {(a: any, b: any) => boolean} [isEqual] 可选相等比较器
 */
export function useWorkspaceSelector(selector, isEqual = Object.is) {
  const selectFn = typeof selector === 'function' ? selector : (s) => s;
  return useSyncExternalStore(
    workspaceStore.subscribe,
    () => selectFn(workspaceStore.getState()),
    () => selectFn(DEFAULT_STATE),
  );
  // 注：React useSyncExternalStore 内部基于 Object.is 比较返回值，
  // 调用方若返回对象/数组应直接读取原始字段或使用轻量稳定引用。
  void isEqual;
}

export function setPrimaryFlow(flow) {
  const valid = flow === 'workflow' || flow === 'design' || flow === 'workspace' || flow === 'delivery' ? flow : 'studio';
  workspaceStore.setState({ primaryFlow: valid });
}

export function setDesignStudioOpen(open) {
  workspaceStore.setState((prev) => {
    const nextOpen = typeof open === 'boolean' ? open : !prev.designStudioOpen;
    return {
      ...prev,
      designStudioOpen: nextOpen,
      ...(nextOpen ? { primaryFlow: 'design', workspaceTab: 'design' } : {}),
    };
  });
}

export function setActiveHitlGate(gateInfo) {
  workspaceStore.setState({ activeHitlGate: gateInfo || null });
}

export function patchUpdaterState(patch) {
  workspaceStore.setState((prev) => ({
    ...prev,
    updater: {
      ...prev.updater,
      ...(patch || {}),
    },
  }));
}

export { createWorkspaceStore, DEFAULT_STATE };
