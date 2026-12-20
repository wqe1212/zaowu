'use strict';
/**
 * 造物 ZaoWu 统一事务命令与全局 Undo/Redo 历史栈引擎（WP-1B）：
 * - 100% 浏览器（Vite/React）与 Node.js 同构兼容，零外部依赖、零 Node 专属模块；
 * - 人类 UI 操作与 Agent 工具写入统一经由事务引擎提交，共享全局 Undo/Redo 栈；
 * - 基于深拷贝隔离 draft 实现抛错 / 校验失败完整原子回滚；
 * - 支持乐观锁 expectedRevision 冲突检测、executeBatch 多步合并原子提交；
 * - 支持按 scopeKey 维护独立 FIFO 异步写串行队列，消除并发竞态。
 */

/**
 * 同构深拷贝工具，支持基本类型、数组、普通对象、Date、RegExp、Map、Set 及循环引用。
 * @template T
 * @param {T} value
 * @param {WeakMap<object, any>} [seen]
 * @returns {T}
 */
function deepClone(value, seen = new WeakMap()) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return seen.get(value);
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (value instanceof RegExp) {
    return new RegExp(value.source, value.flags);
  }
  if (typeof ArrayBuffer !== 'undefined') {
    if (value instanceof ArrayBuffer) {
      return value.slice(0);
    }
    if (ArrayBuffer.isView(value) && typeof value.slice === 'function') {
      return value.slice();
    }
  }
  if (Array.isArray(value)) {
    const arr = new Array(value.length);
    seen.set(value, arr);
    for (let i = 0; i < value.length; i += 1) {
      arr[i] = deepClone(value[i], seen);
    }
    return arr;
  }
  if (value instanceof Map) {
    const map = new Map();
    seen.set(value, map);
    value.forEach((v, k) => {
      map.set(deepClone(k, seen), deepClone(v, seen));
    });
    return map;
  }
  if (value instanceof Set) {
    const set = new Set();
    seen.set(value, set);
    value.forEach((v) => {
      set.add(deepClone(v, seen));
    });
    return set;
  }

  const out = {};
  seen.set(value, out);
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    out[key] = deepClone(value[key], seen);
  }
  return out;
}

/**
 * 规范化文档对象，确保 revision 为有限非负数字。
 * @param {any} rawDoc
 * @param {number} [fallbackRevision=0]
 * @returns {Record<string, any>}
 */
function normalizeDoc(rawDoc, fallbackRevision = 0) {
  const base = rawDoc && typeof rawDoc === 'object' && !Array.isArray(rawDoc)
    ? deepClone(rawDoc)
    : {};
  const rev = typeof base.revision === 'number' && Number.isFinite(base.revision)
    ? base.revision
    : fallbackRevision;
  base.revision = rev;
  return base;
}

/**
 * 创建事务命令与全局 Undo/Redo 管理器。
 * @param {object} [options]
 * @param {Record<string, any>} [options.initialDoc]
 * @param {number} [options.maxHistory=100]
 * @param {((doc: Record<string, any>) => { ok: boolean, errors?: any[] }) | null} [options.validate=null]
 * @param {((event: { type: string, tx: object | null, doc: Record<string, any> }) => void) | null} [options.onCommit=null]
 */
function createTransactionManager(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const maxHistory = (
    typeof opts.maxHistory === 'number'
    && Number.isFinite(opts.maxHistory)
    && opts.maxHistory >= 0
  )
    ? Math.floor(opts.maxHistory)
    : 100;
  const validate = typeof opts.validate === 'function' ? opts.validate : null;
  const onCommit = typeof opts.onCommit === 'function' ? opts.onCommit : null;

  let doc = normalizeDoc(opts.initialDoc, 0);
  let undoStack = [];
  let redoStack = [];
  let txSeq = 0;
  const scopeQueues = new Map();

  function createTxMeta({ label, actor, source, baseRevision, revision, extra = {} }) {
    txSeq += 1;
    return {
      id: `tx_${txSeq}_${Date.now().toString(36)}`,
      label: typeof label === 'string' && label.trim() ? label : 'transaction',
      actor: typeof actor === 'string' && actor.trim() ? actor : 'system',
      source: typeof source === 'string' && source.trim() ? source : 'unknown',
      timestamp: Date.now(),
      baseRevision,
      revision,
      ...extra,
    };
  }

  function pushUndoEntry(entry) {
    if (maxHistory === 0) {
      undoStack = [];
      return;
    }
    undoStack.push(entry);
    if (undoStack.length > maxHistory) {
      undoStack.splice(0, undoStack.length - maxHistory);
    }
  }

  function emitCommit(type, tx) {
    if (!onCommit) return;
    onCommit({
      type,
      tx: tx ? deepClone(tx) : null,
      doc: deepClone(doc),
    });
  }

  /**
   * 执行单笔原子事务。
   * @param {object} params
   * @param {string} [params.label]
   * @param {string} [params.actor]
   * @param {string} [params.source]
   * @param {number | null} [params.expectedRevision]
   * @param {(draft: Record<string, any>) => any} params.mutate
   * @param {object} [params._metaExtra]
   */
  function execute(params = {}) {
    const {
      label,
      actor,
      source,
      expectedRevision,
      mutate,
      _metaExtra,
    } = params && typeof params === 'object' ? params : {};

    if (
      expectedRevision !== undefined
      && expectedRevision !== null
      && expectedRevision !== doc.revision
    ) {
      return {
        ok: false,
        code: 'REVISION_CONFLICT',
        currentRevision: doc.revision,
      };
    }

    if (typeof mutate !== 'function') {
      return {
        ok: false,
        code: 'TRANSACTION_ABORTED',
        error: 'mutate must be a function',
        revision: doc.revision,
      };
    }

    const baseRevision = doc.revision;
    const beforeDoc = deepClone(doc);
    const draft = deepClone(doc);
    let nextDoc;

    try {
      const returned = mutate(draft);
      if (returned && typeof returned === 'object' && !Array.isArray(returned)) {
        nextDoc = deepClone(returned);
      } else {
        nextDoc = draft;
      }
    } catch (err) {
      return {
        ok: false,
        code: 'TRANSACTION_ABORTED',
        error: err && err.message ? err.message : String(err),
        revision: doc.revision,
      };
    }

    const nextRevision = baseRevision + 1;
    nextDoc.revision = nextRevision;

    if (validate) {
      let validationResult;
      try {
        validationResult = validate(deepClone(nextDoc));
      } catch (err) {
        return {
          ok: false,
          code: 'TRANSACTION_ABORTED',
          error: err && err.message ? err.message : String(err),
          revision: doc.revision,
        };
      }
      if (validationResult && validationResult.ok === false) {
        return {
          ok: false,
          code: 'VALIDATION_FAILED',
          errors: Array.isArray(validationResult.errors)
            ? deepClone(validationResult.errors)
            : [String(validationResult.errors || 'Validation failed')],
          revision: doc.revision,
        };
      }
    }

    const committedDoc = deepClone(nextDoc);
    const tx = createTxMeta({
      label,
      actor,
      source,
      baseRevision,
      revision: nextRevision,
      extra: _metaExtra,
    });

    doc = committedDoc;
    pushUndoEntry({
      tx,
      beforeDoc,
      afterDoc: deepClone(committedDoc),
    });
    redoStack = [];

    emitCommit('execute', tx);

    return {
      ok: true,
      tx: deepClone(tx),
      revision: doc.revision,
      doc: deepClone(doc),
    };
  }

  /**
   * 将多步变更合并为一笔原子事务与单条 Undo 记录。
   * @param {object} params
   * @param {string} [params.label]
   * @param {string} [params.actor]
   * @param {string} [params.source]
   * @param {number | null} [params.expectedRevision]
   * @param {Array<(draft: Record<string, any>) => any>} params.steps
   */
  function executeBatch(params = {}) {
    const {
      label,
      actor,
      source,
      expectedRevision,
      steps,
    } = params && typeof params === 'object' ? params : {};

    return execute({
      label,
      actor,
      source,
      expectedRevision,
      _metaExtra: {
        batch: true,
        stepCount: Array.isArray(steps) ? steps.length : 0,
      },
      mutate(draft) {
        if (!Array.isArray(steps)) {
          throw new Error('executeBatch steps must be an array');
        }
        let current = draft;
        for (let i = 0; i < steps.length; i += 1) {
          const step = steps[i];
          if (typeof step !== 'function') {
            throw new Error(`executeBatch step[${i}] must be a function`);
          }
          const returned = step(current);
          if (returned && typeof returned === 'object' && !Array.isArray(returned)) {
            current = deepClone(returned);
          }
        }
        return current;
      },
    });
  }

  /**
   * 撤回最近一笔已提交事务。
   */
  function undo() {
    if (undoStack.length === 0) {
      return { ok: false, code: 'EMPTY_STACK' };
    }
    const entry = undoStack.pop();
    const nextRevision = doc.revision + 1;
    const restored = deepClone(entry.beforeDoc);
    restored.revision = nextRevision;

    doc = restored;
    redoStack.push(entry);

    emitCommit('undo', entry.tx);

    return {
      ok: true,
      undoneTx: deepClone(entry.tx),
      revision: doc.revision,
      doc: deepClone(doc),
    };
  }

  /**
   * 重做最近一次撤回的事务。
   */
  function redo() {
    if (redoStack.length === 0) {
      return { ok: false, code: 'EMPTY_STACK' };
    }
    const entry = redoStack.pop();
    const nextRevision = doc.revision + 1;
    const restored = deepClone(entry.afterDoc);
    restored.revision = nextRevision;

    doc = restored;
    undoStack.push(entry);

    emitCommit('redo', entry.tx);

    return {
      ok: true,
      redoneTx: deepClone(entry.tx),
      revision: doc.revision,
      doc: deepClone(doc),
    };
  }

  function canUndo() {
    return undoStack.length > 0;
  }

  function canRedo() {
    return redoStack.length > 0;
  }

  function getDocument() {
    return deepClone(doc);
  }

  function getRevision() {
    return doc.revision;
  }

  function getHistorySummary(limit = 20) {
    const safeLimit = (
      typeof limit === 'number' && Number.isFinite(limit) && limit >= 0
    )
      ? Math.floor(limit)
      : 20;
    const recent = safeLimit === 0
      ? []
      : undoStack
        .slice(-safeLimit)
        .reverse()
        .map((entry) => deepClone(entry.tx));

    return {
      undoCount: undoStack.length,
      redoCount: redoStack.length,
      revision: doc.revision,
      recent,
    };
  }

  /**
   * 替换当前文档快照。
   * @param {Record<string, any>} nextDoc
   * @param {{ resetHistory?: boolean }} [replaceOptions]
   */
  function replaceDocument(nextDoc, replaceOptions = {}) {
    if (!nextDoc || typeof nextDoc !== 'object' || Array.isArray(nextDoc)) {
      return {
        ok: false,
        code: 'INVALID_DOCUMENT',
        revision: doc.revision,
      };
    }
    const { resetHistory = true } = (
      replaceOptions && typeof replaceOptions === 'object'
        ? replaceOptions
        : {}
    );
    doc = normalizeDoc(nextDoc, doc.revision);
    if (resetHistory) {
      undoStack = [];
      redoStack = [];
    }
    emitCommit('replace', null);
    return {
      ok: true,
      revision: doc.revision,
      doc: deepClone(doc),
    };
  }

  /**
   * 按 scopeKey 维护独立 FIFO Promise 串行写队列。
   * 同一 scope 严格串行，单次失败不破坏后续队列；不同 scope 互不阻塞并发执行。
   * @template T
   * @param {string} scopeKey
   * @param {() => Promise<T> | T} asyncFn
   * @returns {Promise<T>}
   */
  function enqueueScopeWrite(scopeKey, asyncFn) {
    if (typeof asyncFn !== 'function') {
      return Promise.reject(new TypeError('enqueueScopeWrite: asyncFn must be a function'));
    }
    const key = scopeKey == null ? '__default__' : String(scopeKey);
    const prevTail = scopeQueues.get(key) || Promise.resolve();

    const runPromise = prevTail.then(
      () => asyncFn(),
      () => asyncFn()
    );

    const nextTail = runPromise
      .then(
        () => undefined,
        () => undefined
      )
      .finally(() => {
        if (scopeQueues.get(key) === nextTail) {
          scopeQueues.delete(key);
        }
      });

    scopeQueues.set(key, nextTail);
    return runPromise;
  }

  return {
    execute,
    executeBatch,
    undo,
    redo,
    canUndo,
    canRedo,
    getDocument,
    getRevision,
    getHistorySummary,
    replaceDocument,
    enqueueScopeWrite,
  };
}

module.exports = {
  createTransactionManager,
  deepClone,
};
