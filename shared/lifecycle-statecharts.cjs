'use strict';

/**
 * 显式声明式状态机（Statecharts）基础引擎与核心业务状态机。
 * 纯同构 CommonJS 模块，100% 兼容浏览器（Vite/React）与 Node.js，零外部依赖。
 */

const STATECHART_ERROR_CODES = Object.freeze({
  FINAL_STATE_LOCKED: 'FINAL_STATE_LOCKED',
  INVALID_TRANSITION: 'INVALID_TRANSITION',
  STALE_TURN_OR_SESSION_MISMATCH: 'STALE_TURN_OR_SESSION_MISMATCH',
  BOARD_MISMATCH: 'BOARD_MISMATCH',
  STALE_RUN_TOKEN: 'STALE_RUN_TOKEN',
});

const TOKEN_GUARDED_NODE_EVENTS = new Set([
  'PROGRESS',
  'ENTER_REMOTE_PENDING',
  'ENTER_REVIEW',
  'SUCCEED',
  'FAIL',
]);

let globalRunTokenSeq = 0;

/**
 * 深拷贝普通数据对象与数组，隔离内部状态引用。
 */
function cloneValue(value, seen = new WeakMap()) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return seen.get(value);
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (Array.isArray(value)) {
    const arr = [];
    seen.set(value, arr);
    for (let i = 0; i < value.length; i += 1) {
      arr.push(cloneValue(value[i], seen));
    }
    return arr;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) {
    return value;
  }
  const copy = {};
  seen.set(value, copy);
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    copy[key] = cloneValue(value[key], seen);
  }
  return copy;
}

/**
 * 递归冻结快照数据，确保对外暴露的 state/history 不可变。
 */
function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object' || seen.has(value)) {
    return value;
  }
  if (!Array.isArray(value)) {
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && proto !== Object.prototype) {
      return value;
    }
  }
  seen.add(value);
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    deepFreeze(value[keys[i]], seen);
  }
  return Object.freeze(value);
}

function hasOwn(obj, key) {
  return Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);
}

function normalizePayload(payload) {
  return payload === undefined ? {} : payload;
}

/**
 * 统一解析 guard 返回值，支持 boolean、错误码字符串或 { ok, code } 对象。
 */
function interpretGuardResult(result, defaultCode) {
  if (result === true || result === undefined) {
    return { ok: true, code: '' };
  }
  if (result === false) {
    return { ok: false, code: defaultCode || STATECHART_ERROR_CODES.INVALID_TRANSITION };
  }
  if (typeof result === 'string') {
    return result
      ? { ok: false, code: result }
      : { ok: false, code: defaultCode || STATECHART_ERROR_CODES.INVALID_TRANSITION };
  }
  if (result && typeof result === 'object') {
    if (result.ok === true) {
      return { ok: true, code: '' };
    }
    return {
      ok: false,
      code: result.code || defaultCode || STATECHART_ERROR_CODES.INVALID_TRANSITION,
    };
  }
  return {
    ok: Boolean(result),
    code: Boolean(result) ? '' : (defaultCode || STATECHART_ERROR_CODES.INVALID_TRANSITION),
  };
}

function normalizeTransitions(rawTransition) {
  if (!rawTransition) {
    return [];
  }
  const list = Array.isArray(rawTransition) ? rawTransition : [rawTransition];
  const normalized = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (typeof item === 'string') {
      normalized.push({ target: item });
    } else if (item && typeof item === 'object') {
      normalized.push(item);
    }
  }
  return normalized;
}

/**
 * 创建通用声明式有限状态机（Statechart）。
 */
function createStatechart(definition) {
  if (!definition || typeof definition !== 'object') {
    throw new TypeError('Statechart definition must be an object');
  }
  const id = typeof definition.id === 'string' && definition.id ? definition.id : 'statechart';
  const states = definition.states && typeof definition.states === 'object' ? definition.states : null;
  if (!states) {
    throw new TypeError('Statechart definition.states must be an object');
  }
  const initial = definition.initial;
  if (typeof initial !== 'string' || !hasOwn(states, initial)) {
    throw new Error(`Invalid initial state: ${String(initial)}`);
  }

  const maxHistory = Number.isFinite(definition.maxHistory)
    ? Math.max(0, Math.floor(definition.maxHistory))
    : 100;
  const onTransition = typeof definition.onTransition === 'function' ? definition.onTransition : null;
  const rootGuard = typeof definition.guard === 'function' ? definition.guard : null;

  let currentValue = initial;
  let currentContext = cloneValue(
    definition.context && typeof definition.context === 'object' ? definition.context : {}
  );
  let history = [];
  let historySeq = 0;
  const subscribers = new Set();

  function buildSnapshot() {
    const stateDef = states[currentValue] || {};
    return deepFreeze({
      value: currentValue,
      context: cloneValue(currentContext),
      final: Boolean(stateDef.final),
    });
  }

  function evaluateTransition(eventType, payload) {
    if (typeof eventType !== 'string' || !eventType) {
      return {
        ok: false,
        code: STATECHART_ERROR_CODES.INVALID_TRANSITION,
        from: currentValue,
        event: eventType,
      };
    }

    const safePayload = normalizePayload(payload);
    const stateDef = states[currentValue] || {};

    if (rootGuard) {
      const rootResult = interpretGuardResult(
        rootGuard(cloneValue(currentContext), safePayload, {
          id,
          from: currentValue,
          event: eventType,
          final: Boolean(stateDef.final),
        }),
        STATECHART_ERROR_CODES.INVALID_TRANSITION
      );
      if (!rootResult.ok) {
        return {
          ok: false,
          code: rootResult.code,
          from: currentValue,
          event: eventType,
        };
      }
    }

    if (stateDef.final) {
      return {
        ok: false,
        code: STATECHART_ERROR_CODES.FINAL_STATE_LOCKED,
        from: currentValue,
        event: eventType,
      };
    }

    const onMap = stateDef.on;
    if (!onMap || typeof onMap !== 'object' || !hasOwn(onMap, eventType)) {
      return {
        ok: false,
        code: STATECHART_ERROR_CODES.INVALID_TRANSITION,
        from: currentValue,
        event: eventType,
      };
    }

    const candidates = normalizeTransitions(onMap[eventType]);
    if (candidates.length === 0) {
      return {
        ok: false,
        code: STATECHART_ERROR_CODES.INVALID_TRANSITION,
        from: currentValue,
        event: eventType,
      };
    }

    let firstFailureCode = '';
    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i];
      const target = candidate.target === undefined ? currentValue : candidate.target;
      if (typeof target !== 'string' || !hasOwn(states, target)) {
        continue;
      }

      if (typeof candidate.guard === 'function') {
        const guardResult = interpretGuardResult(
          candidate.guard(cloneValue(currentContext), safePayload, {
            id,
            from: currentValue,
            to: target,
            event: eventType,
          }),
          candidate.guardCode || STATECHART_ERROR_CODES.INVALID_TRANSITION
        );
        if (!guardResult.ok) {
          if (!firstFailureCode) {
            firstFailureCode = guardResult.code;
          }
          continue;
        }
      }

      return {
        ok: true,
        from: currentValue,
        to: target,
        event: eventType,
        transition: candidate,
        safePayload,
      };
    }

    return {
      ok: false,
      code: firstFailureCode || STATECHART_ERROR_CODES.INVALID_TRANSITION,
      from: currentValue,
      event: eventType,
    };
  }

  function getState() {
    return buildSnapshot();
  }

  function getHistory() {
    return deepFreeze(cloneValue(history));
  }

  function can(eventType, payload) {
    return evaluateTransition(eventType, payload).ok;
  }

  function send(eventType, payload) {
    const check = evaluateTransition(eventType, payload);
    if (!check.ok) {
      return {
        ok: false,
        code: check.code,
        from: check.from,
        event: check.event,
      };
    }

    const { from, to, transition, safePayload } = check;
    let nextContext = cloneValue(currentContext);
    if (typeof transition.action === 'function') {
      const produced = transition.action(cloneValue(currentContext), safePayload, {
        id,
        from,
        to,
        event: eventType,
      });
      if (produced !== undefined) {
        nextContext = cloneValue(produced);
      }
    }

    currentValue = to;
    currentContext = nextContext;

    historySeq += 1;
    const historyEntry = {
      seq: historySeq,
      from,
      to,
      event: eventType,
      payload: cloneValue(safePayload),
      timestamp: Date.now(),
    };
    if (maxHistory > 0) {
      history.push(historyEntry);
      if (history.length > maxHistory) {
        history = history.slice(history.length - maxHistory);
      }
    }

    const snapshot = buildSnapshot();
    const transitionInfo = deepFreeze({
      id,
      from,
      to,
      event: eventType,
      payload: cloneValue(safePayload),
      state: snapshot,
      historyEntry: cloneValue(historyEntry),
    });

    if (onTransition) {
      onTransition(transitionInfo);
    }

    if (subscribers.size > 0) {
      const activeListeners = Array.from(subscribers);
      for (let i = 0; i < activeListeners.length; i += 1) {
        activeListeners[i](snapshot, transitionInfo);
      }
    }

    return {
      ok: true,
      from,
      to,
      event: eventType,
      state: snapshot,
    };
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('Statechart subscriber must be a function');
    }
    subscribers.add(listener);
    return function unsubscribe() {
      subscribers.delete(listener);
    };
  }

  return {
    id,
    getState,
    send,
    getHistory,
    can,
    subscribe,
  };
}

/**
 * 创建会话回合生命周期状态机，严格隔离 sessionId 与 turnId。
 */
function createTurnStatechart(options = {}) {
  const safeOptions = options && typeof options === 'object' ? options : {};
  const sessionId = safeOptions.sessionId !== undefined && safeOptions.sessionId !== null
    ? String(safeOptions.sessionId)
    : '';
  const turnId = safeOptions.turnId !== undefined && safeOptions.turnId !== null
    ? String(safeOptions.turnId)
    : '';

  function verifyTurnIdentity(_ctx, payload) {
    if (!payload || typeof payload !== 'object') {
      return true;
    }
    if (hasOwn(payload, 'sessionId') && payload.sessionId !== undefined) {
      if (String(payload.sessionId) !== sessionId) {
        return STATECHART_ERROR_CODES.STALE_TURN_OR_SESSION_MISMATCH;
      }
    }
    if (hasOwn(payload, 'turnId') && payload.turnId !== undefined) {
      if (String(payload.turnId) !== turnId) {
        return STATECHART_ERROR_CODES.STALE_TURN_OR_SESSION_MISMATCH;
      }
    }
    return true;
  }

  const abortTransition = {
    target: 'aborted',
    action: (ctx, payload) => ({
      ...ctx,
      activeTool: null,
      pendingPermission: null,
      pendingUserChoice: null,
      abortReason: payload && payload.reason ? String(payload.reason) : 'aborted',
      finishedAt: Date.now(),
    }),
  };

  const failTransition = {
    target: 'error',
    action: (ctx, payload) => ({
      ...ctx,
      activeTool: null,
      pendingPermission: null,
      pendingUserChoice: null,
      error: payload && (payload.error !== undefined ? cloneValue(payload.error) : payload.message)
        ? (payload.error !== undefined ? cloneValue(payload.error) : String(payload.message))
        : 'turn_failed',
      finishedAt: Date.now(),
    }),
  };

  const toolCallTransition = {
    target: 'awaiting_tool',
    action: (ctx, payload) => ({
      ...ctx,
      activeTool: {
        toolName: payload && payload.toolName ? String(payload.toolName) : '',
        toolCallId: payload && payload.toolCallId ? String(payload.toolCallId) : '',
      },
      toolCallCount: ctx.toolCallCount + 1,
    }),
  };

  function makePermissionTransition(sourceState) {
    return {
      target: 'awaiting_permission',
      action: (ctx, payload) => ({
        ...ctx,
        returnStateAfterPermission: sourceState,
        pendingPermission: {
          requestId: payload && payload.requestId ? String(payload.requestId) : '',
          scope: payload && payload.scope ? String(payload.scope) : '',
        },
      }),
    };
  }

  function makeUserChoiceTransition(sourceState) {
    return {
      target: 'awaiting_user_choice',
      action: (ctx, payload) => ({
        ...ctx,
        returnStateAfterUserChoice: sourceState,
        pendingUserChoice: {
          requestId: payload && payload.requestId ? String(payload.requestId) : '',
          prompt: payload && payload.prompt ? String(payload.prompt) : '',
        },
      }),
    };
  }

  const resolvePermissionAction = (ctx, payload) => ({
    ...ctx,
    pendingPermission: null,
    returnStateAfterPermission: null,
    lastPermissionResolution: {
      approved: Boolean(payload && payload.approved),
      requestId: payload && payload.requestId ? String(payload.requestId) : '',
      resolvedAt: Date.now(),
    },
  });

  const resolveUserChoiceAction = (ctx, payload) => ({
    ...ctx,
    pendingUserChoice: null,
    returnStateAfterUserChoice: null,
    lastUserChoice: {
      choice: payload && payload.choice !== undefined ? cloneValue(payload.choice) : null,
      requestId: payload && payload.requestId ? String(payload.requestId) : '',
      resolvedAt: Date.now(),
    },
  });

  return createStatechart({
    id: `turn:${sessionId}:${turnId}`,
    initial: 'idle',
    maxHistory: safeOptions.maxHistory,
    onTransition: safeOptions.onTransition,
    guard: verifyTurnIdentity,
    context: {
      sessionId,
      turnId,
      deltaCount: 0,
      toolCallCount: 0,
      lastDelta: null,
      activeTool: null,
      pendingPermission: null,
      pendingUserChoice: null,
      returnStateAfterPermission: null,
      returnStateAfterUserChoice: null,
      lastPermissionResolution: null,
      lastUserChoice: null,
      abortReason: null,
      error: null,
      startedAt: null,
      finishedAt: null,
    },
    states: {
      idle: {
        on: {
          START: {
            target: 'streaming',
            action: (ctx) => ({
              ...ctx,
              startedAt: Date.now(),
            }),
          },
          ABORT: abortTransition,
          FAIL: failTransition,
        },
      },
      streaming: {
        on: {
          STREAM_DELTA: {
            target: 'streaming',
            action: (ctx, payload) => ({
              ...ctx,
              deltaCount: ctx.deltaCount + 1,
              lastDelta: payload && payload.delta !== undefined ? payload.delta : null,
            }),
          },
          TOOL_CALL: toolCallTransition,
          REQUEST_PERMISSION: makePermissionTransition('streaming'),
          REQUEST_USER_CHOICE: makeUserChoiceTransition('streaming'),
          COMPLETING: {
            target: 'completing',
          },
          COMPLETE: {
            target: 'completed',
            action: (ctx) => ({
              ...ctx,
              finishedAt: Date.now(),
            }),
          },
          ABORT: abortTransition,
          FAIL: failTransition,
        },
      },
      awaiting_tool: {
        on: {
          TOOL_CALL: toolCallTransition,
          TOOL_RESULT: {
            target: 'streaming',
            action: (ctx) => ({
              ...ctx,
              activeTool: null,
            }),
          },
          REQUEST_PERMISSION: makePermissionTransition('awaiting_tool'),
          REQUEST_USER_CHOICE: makeUserChoiceTransition('awaiting_tool'),
          ABORT: abortTransition,
          FAIL: failTransition,
        },
      },
      awaiting_permission: {
        on: {
          RESOLVE_PERMISSION: [
            {
              target: 'streaming',
              guard: (ctx) => ctx.returnStateAfterPermission === 'streaming',
              action: resolvePermissionAction,
            },
            {
              target: 'awaiting_tool',
              action: resolvePermissionAction,
            },
          ],
          ABORT: abortTransition,
          FAIL: failTransition,
        },
      },
      awaiting_user_choice: {
        on: {
          RESOLVE_USER_CHOICE: [
            {
              target: 'awaiting_tool',
              guard: (ctx) => ctx.returnStateAfterUserChoice === 'awaiting_tool',
              action: resolveUserChoiceAction,
            },
            {
              target: 'streaming',
              action: resolveUserChoiceAction,
            },
          ],
          ABORT: abortTransition,
          FAIL: failTransition,
        },
      },
      completing: {
        on: {
          COMPLETE: {
            target: 'completed',
            action: (ctx) => ({
              ...ctx,
              finishedAt: Date.now(),
            }),
          },
          ABORT: abortTransition,
          FAIL: failTransition,
        },
      },
      completed: { final: true },
      aborted: { final: true },
      error: { final: true },
    },
  });
}

/**
 * 创建画布节点异步执行状态机，单调签发 runToken 防止取消或重跑后的过期回调倒灌。
 */
function createNodeExecutionStatechart(options = {}) {
  const safeOptions = options && typeof options === 'object' ? options : {};
  const boardId = safeOptions.boardId !== undefined && safeOptions.boardId !== null
    ? String(safeOptions.boardId)
    : '';
  const nodeId = safeOptions.nodeId !== undefined && safeOptions.nodeId !== null
    ? String(safeOptions.nodeId)
    : '';

  function verifyNodeGuards(ctx, payload, meta) {
    if (payload && typeof payload === 'object') {
      if (hasOwn(payload, 'boardId') && payload.boardId !== undefined) {
        if (String(payload.boardId) !== boardId) {
          return STATECHART_ERROR_CODES.BOARD_MISMATCH;
        }
      }
    }

    if (TOKEN_GUARDED_NODE_EVENTS.has(meta.event)) {
      const incomingToken = payload && typeof payload === 'object' ? payload.runToken : undefined;
      if (!ctx.activeRunToken || !incomingToken || incomingToken !== ctx.activeRunToken) {
        return STATECHART_ERROR_CODES.STALE_RUN_TOKEN;
      }
    }

    if (meta.event === 'CANCEL' && payload && typeof payload === 'object') {
      if (hasOwn(payload, 'runToken') && payload.runToken !== undefined) {
        if (!ctx.activeRunToken || payload.runToken !== ctx.activeRunToken) {
          return STATECHART_ERROR_CODES.STALE_RUN_TOKEN;
        }
      }
    }

    return true;
  }

  const startTransition = {
    target: 'running',
    action: (ctx) => {
      globalRunTokenSeq += 1;
      const nextLocalSeq = ctx.runSeq + 1;
      const nextToken = `rtok_${nextLocalSeq}_${globalRunTokenSeq}_${Date.now()}`;
      return {
        ...ctx,
        runSeq: nextLocalSeq,
        runToken: nextToken,
        activeRunToken: nextToken,
        error: null,
        output: null,
        remoteTask: null,
        cacheKey: null,
        cancelReason: null,
        percent: 0,
        stage: 'running',
        startedAt: Date.now(),
        finishedAt: null,
      };
    },
  };

  const queueTransition = {
    target: 'queued',
    action: (ctx) => ({
      ...ctx,
      activeRunToken: null,
      error: null,
      output: null,
      remoteTask: null,
      cacheKey: null,
      cancelReason: null,
      percent: 0,
      stage: 'queued',
      finishedAt: null,
    }),
  };

  const cacheHitTransition = {
    target: 'reused_cache',
    action: (ctx, payload) => ({
      ...ctx,
      activeRunToken: null,
      error: null,
      remoteTask: null,
      cancelReason: null,
      cacheKey: payload && payload.cacheKey ? String(payload.cacheKey) : null,
      output: payload && payload.output !== undefined ? cloneValue(payload.output) : null,
      percent: 100,
      stage: 'reused_cache',
      finishedAt: Date.now(),
    }),
  };

  const resetTransition = {
    target: 'idle',
    action: (ctx) => ({
      ...ctx,
      runToken: null,
      activeRunToken: null,
      error: null,
      output: null,
      remoteTask: null,
      cacheKey: null,
      cancelReason: null,
      percent: 0,
      stage: 'idle',
      startedAt: null,
      finishedAt: null,
    }),
  };

  const progressTransition = {
    action: (ctx, payload) => ({
      ...ctx,
      percent: payload && typeof payload.percent === 'number' ? payload.percent : ctx.percent,
      stage: payload && payload.stage ? String(payload.stage) : ctx.stage,
    }),
  };

  const enterRemotePendingTransition = {
    target: 'remote_pending',
    action: (ctx, payload) => ({
      ...ctx,
      remoteTask: payload && payload.remoteTask !== undefined
        ? cloneValue(payload.remoteTask)
        : ctx.remoteTask,
      percent: payload && typeof payload.percent === 'number' ? payload.percent : ctx.percent,
      stage: payload && payload.stage ? String(payload.stage) : 'remote_pending',
    }),
  };

  const enterReviewTransition = {
    target: 'awaiting_review',
    action: (ctx, payload) => ({
      ...ctx,
      output: payload && payload.output !== undefined ? cloneValue(payload.output) : ctx.output,
      stage: payload && payload.stage ? String(payload.stage) : 'awaiting_review',
    }),
  };

  const succeedTransition = {
    target: 'succeeded',
    action: (ctx, payload) => ({
      ...ctx,
      activeRunToken: null,
      output: payload && payload.output !== undefined ? cloneValue(payload.output) : ctx.output,
      error: null,
      percent: 100,
      stage: 'succeeded',
      finishedAt: Date.now(),
    }),
  };

  const failTransition = {
    target: 'failed',
    action: (ctx, payload) => ({
      ...ctx,
      activeRunToken: null,
      error: payload && (payload.error !== undefined ? cloneValue(payload.error) : payload.message)
        ? (payload.error !== undefined ? cloneValue(payload.error) : String(payload.message))
        : 'node_execution_failed',
      stage: 'failed',
      finishedAt: Date.now(),
    }),
  };

  const cancelTransition = {
    target: 'cancelled',
    action: (ctx, payload) => ({
      ...ctx,
      activeRunToken: null,
      cancelReason: payload && payload.reason ? String(payload.reason) : 'cancelled',
      stage: 'cancelled',
      finishedAt: Date.now(),
    }),
  };

  return createStatechart({
    id: `node:${boardId}:${nodeId}`,
    initial: 'idle',
    maxHistory: safeOptions.maxHistory,
    onTransition: safeOptions.onTransition,
    guard: verifyNodeGuards,
    context: {
      boardId,
      nodeId,
      runSeq: 0,
      runToken: null,
      activeRunToken: null,
      percent: 0,
      stage: 'idle',
      remoteTask: null,
      output: null,
      error: null,
      cacheKey: null,
      cancelReason: null,
      startedAt: null,
      finishedAt: null,
    },
    states: {
      idle: {
        on: {
          QUEUE: queueTransition,
          START: startTransition,
          CACHE_HIT: cacheHitTransition,
          RESET: resetTransition,
        },
      },
      queued: {
        on: {
          START: startTransition,
          CANCEL: cancelTransition,
          CACHE_HIT: cacheHitTransition,
          RESET: resetTransition,
        },
      },
      running: {
        on: {
          PROGRESS: progressTransition,
          ENTER_REMOTE_PENDING: enterRemotePendingTransition,
          ENTER_REVIEW: enterReviewTransition,
          SUCCEED: succeedTransition,
          FAIL: failTransition,
          CANCEL: cancelTransition,
          RESET: resetTransition,
        },
      },
      remote_pending: {
        on: {
          PROGRESS: progressTransition,
          ENTER_REMOTE_PENDING: enterRemotePendingTransition,
          ENTER_REVIEW: enterReviewTransition,
          SUCCEED: succeedTransition,
          FAIL: failTransition,
          CANCEL: cancelTransition,
          RESET: resetTransition,
        },
      },
      awaiting_review: {
        on: {
          SUCCEED: succeedTransition,
          FAIL: failTransition,
          CANCEL: cancelTransition,
          RESET: resetTransition,
        },
      },
      succeeded: {
        on: {
          QUEUE: queueTransition,
          START: startTransition,
          CACHE_HIT: cacheHitTransition,
          RESET: resetTransition,
        },
      },
      failed: {
        on: {
          QUEUE: queueTransition,
          START: startTransition,
          CACHE_HIT: cacheHitTransition,
          RESET: resetTransition,
        },
      },
      cancelled: {
        on: {
          QUEUE: queueTransition,
          START: startTransition,
          CACHE_HIT: cacheHitTransition,
          RESET: resetTransition,
        },
      },
      reused_cache: {
        on: {
          QUEUE: queueTransition,
          START: startTransition,
          CACHE_HIT: cacheHitTransition,
          RESET: resetTransition,
        },
      },
    },
  });
}

module.exports = {
  STATECHART_ERROR_CODES,
  createStatechart,
  createTurnStatechart,
  createNodeExecutionStatechart,
};
