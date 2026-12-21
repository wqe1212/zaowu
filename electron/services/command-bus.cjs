const {
  COMMAND_REGISTRY,
  getCommandDescriptor,
  listCommandDescriptors,
} = require('../../shared/command-registry.cjs');
const { createTransactionManager } = require('../../shared/command-transaction.cjs');

const WRITE_SCOPE_CATEGORIES = new Set([
  'canvas',
  'infinite',
  'timeline',
  'director',
  'handoff',
  'sop',
  'project',
  'design',
  'workflow',
  'session',
]);
const WRITE_VERB_RE = /\.(save|update|delete|add|patch|write|connect|build|layout|commit|undo|redo|mutate|create|rename|organize|generate|prepare|ingest|previs|turnaround|apply|sync|refresh|export)/i;

function resolveCommandScopeKey(commandId, descriptor, args = {}, context = {}) {
  const category = String(descriptor?.category || '').trim().toLowerCase();
  if (!WRITE_SCOPE_CATEGORIES.has(category) && !WRITE_VERB_RE.test(commandId)) {
    return '';
  }
  if (args && args.boardId) return `board:${String(args.boardId)}`;
  if (args && args.sopPath) return `sop:${String(args.sopPath)}`;
  if (args && args.sopId) return `sop:${String(args.sopId)}`;
  if (args && args.projectId) return `project:${String(args.projectId)}`;
  if (args && args.handoffId) return `handoff:${String(args.handoffId)}`;
  if (context && context.sessionId) return `session:${String(context.sessionId)}`;
  return `category:${category || 'global'}`;
}

function isNonCloneableSignal(val) {
  return Boolean(
    val
    && typeof val === 'object'
    && typeof val.aborted === 'boolean'
    && typeof val.addEventListener === 'function',
  );
}

/**
 * 递归剥离函数、Symbol、AbortSignal 等 Electron IPC 结构化克隆不支持的字段，保证 command:executed 广播零异常。
 */
function sanitizeCloneableValue(val, seen = new WeakSet()) {
  if (val === null || val === undefined) return val;
  const t = typeof val;
  if (t === 'string' || t === 'number' || t === 'boolean') return val;
  if (t === 'bigint') return Number(val);
  if (t === 'function' || t === 'symbol') return undefined;
  if (isNonCloneableSignal(val)) return undefined;
  if (val instanceof Date) return new Date(val.getTime());
  if (val instanceof RegExp) return new RegExp(val.source, val.flags);
  if (Buffer.isBuffer(val)) return undefined;
  if (val instanceof Error) {
    return {
      name: String(val.name || 'Error'),
      message: String(val.message || ''),
      ...(val.code ? { code: String(val.code) } : {}),
    };
  }
  if (Array.isArray(val)) {
    if (seen.has(val)) return [];
    seen.add(val);
    try {
      const out = [];
      for (const item of val) {
        const cleaned = sanitizeCloneableValue(item, seen);
        if (cleaned !== undefined) out.push(cleaned);
      }
      return out;
    } finally {
      seen.delete(val);
    }
  }
  if (t === 'object') {
    if (seen.has(val)) return undefined;
    seen.add(val);
    try {
      const out = {};
      const entries = val instanceof Map ? val.entries() : Object.entries(val);
      for (const [k, v] of entries) {
        if (typeof k === 'symbol') continue;
        const cleaned = sanitizeCloneableValue(v, seen);
        if (cleaned !== undefined) {
          out[String(k)] = cleaned;
        }
      }
      return out;
    } finally {
      seen.delete(val);
    }
  }
  return undefined;
}

/**
 * 造物主进程统一命令总线（P-01 / E-03）：
 * 所有 UI / IPC / Agent 动作均通过 dispatch(commandId, args, context) 触发，
 * 执行完毕后通过 onCommandExecuted 向渲染层广播增量同步事件。
 */
function createCommandBus({
  handlers = {},
  onCommandExecuted = () => {},
} = {}) {
  const registeredHandlers = new Map(Object.entries(handlers || {}));
  const scopeTx = createTransactionManager({ initialDoc: { docId: 'command-bus', revision: 0 }, maxHistory: 0 });

  function registerHandler(commandId, fn) {
    if (typeof fn !== 'function') {
      throw new Error(`命令处理器必须是函数: ${commandId}`);
    }
    registeredHandlers.set(String(commandId), fn);
  }

  function listCommands(category = '') {
    return listCommandDescriptors(category).map((cmd) => ({
      ...cmd,
      hasMainHandler: registeredHandlers.has(cmd.id),
    }));
  }

  async function dispatch(commandId, args = {}, context = {}) {
    const id = String(commandId || '').trim();
    const descriptor = getCommandDescriptor(id);
    if (!descriptor) {
      throw new Error(`未注册的命令 ID: ${id}`);
    }

    const executeInner = async () => {
      const source = context.source || 'ui';
      const startedAt = Date.now();
      const handler = registeredHandlers.get(id);

      let data = null;
      let handledInMain = false;

      if (typeof handler === 'function') {
        data = await handler(args || {}, { ...context, commandId: id, descriptor });
        handledInMain = true;
      } else if (descriptor.side === 'main') {
        throw new Error(`命令 ${id} 缺少主进程处理器`);
      } else {
        // 纯渲染层意向命令（如 view.switch / view.openSettings），经总线广播同步到前端渲染器
        data = { forwardedToRenderer: true, args: sanitizeCloneableValue(args || {}) || {} };
      }

      const durationMs = Date.now() - startedAt;
      const sessionId = typeof context?.sessionId === 'string'
        ? context.sessionId
        : (context?.sessionId !== undefined && context?.sessionId !== null ? String(context.sessionId) : '');
      const envelope = {
        ok: true,
        commandId: id,
        category: descriptor.category,
        riskLevel: descriptor.riskLevel,
        source,
        sessionId,
        handledInMain,
        durationMs,
        args: sanitizeCloneableValue(args || {}) || {},
        data: sanitizeCloneableValue(data),
        timestamp: new Date().toISOString(),
      };

      try {
        onCommandExecuted(envelope);
      } catch (err) {
        const msg = String(err?.message || err || 'unknown error').slice(0, 240);
        console.error(`[command-bus] broadcast failed for ${id}: ${msg}`);
      }

      return envelope;
    };

    const scopeKey = context?.skipScopeQueue
      ? ''
      : resolveCommandScopeKey(id, descriptor, args, context);
    if (scopeKey) {
      return scopeTx.enqueueScopeWrite(scopeKey, executeInner);
    }
    return executeInner();
  }

  return {
    registerHandler,
    getCommand: getCommandDescriptor,
    listCommands,
    dispatch,
    enqueueScopeWrite: scopeTx.enqueueScopeWrite,
    COMMAND_REGISTRY,
  };
}

module.exports = {
  createCommandBus,
  sanitizeCloneableValue,
};
