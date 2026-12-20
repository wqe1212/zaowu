import { useSyncExternalStore } from 'react';

/**
 * 造物 ZaoWu 轻量工作区状态库（基于 React 18+ useSyncExternalStore，零外部依赖）。
 * 用来收敛 App.jsx 中易断裂的跨 Hook Ref 桥接与顶层高频 UI 状态，
 * 支持任意子组件按 selector 订阅切片，避免无谓的整树重渲染。
 */

const DEFAULT_STATE = {
  // 3 层主心流导航状态：studio（创作台） | workspace（画布与设计工作室） | delivery（项目与交付中心）
  primaryFlow: 'studio',
  // 工作室子视图：infinite | expert | design
  workspaceTab: 'infinite',
  // 多轨时间线默认折叠，不占首屏
  timelineExpanded: false,
  // Design Studio 面板开关
  designStudioOpen: false,
  // 4-Gate HITL 当前聚焦的待决策门（null | { gate, runId, nodeId, title, payload }）
  activeHitlGate: null,
  // 自动跟随 Agent 视角
  followAgent: true,
  // 当前会话与运行态快照镜像（供非直接子组件与命令桥安全读取）
  activeSessionId: 'chat_default',
  activeProjectId: '',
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

  const emit = () => {
    listeners.forEach((fn) => {
      try {
        fn();
      } catch {}
    });
  };

  return {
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
  const valid = flow === 'workspace' || flow === 'delivery' ? flow : 'studio';
  workspaceStore.setState({ primaryFlow: valid });
}

export function setTimelineExpanded(expanded) {
  workspaceStore.setState((prev) => ({
    ...prev,
    timelineExpanded: typeof expanded === 'boolean' ? expanded : !prev.timelineExpanded,
  }));
}

export function setDesignStudioOpen(open) {
  workspaceStore.setState((prev) => ({
    ...prev,
    designStudioOpen: typeof open === 'boolean' ? open : !prev.designStudioOpen,
    ...(open ? { primaryFlow: 'workspace', workspaceTab: 'design' } : {}),
  }));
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
