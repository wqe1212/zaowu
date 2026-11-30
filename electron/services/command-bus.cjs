const {
  COMMAND_REGISTRY,
  getCommandDescriptor,
  listCommandDescriptors,
} = require('../../shared/command-registry.cjs');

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
      data = { forwardedToRenderer: true, args: args || {} };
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
      args: args || {},
      data,
      timestamp: new Date().toISOString(),
    };

    try {
      onCommandExecuted(envelope);
    } catch {
      // 忽略广播回调异常，不影响命令本身返回值
    }

    return envelope;
  }

  return {
    registerHandler,
    getCommand: getCommandDescriptor,
    listCommands,
    dispatch,
    COMMAND_REGISTRY,
  };
}

module.exports = {
  createCommandBus,
};
