import { COMMAND_REGISTRY, getCommandDescriptor } from '../../shared/command-registry.cjs';

/**
 * 渲染层命令调度适配器（P-01）：
 * 将 UI 按钮 / 快捷键 / 全局命令面板统一接入命令总线，
 * 并在收到主进程 command:executed 广播时自动同步本地前端状态。
 */
export function listUiCommands(category = '') {
  if (!category) return COMMAND_REGISTRY;
  return COMMAND_REGISTRY.filter((c) => c.category === category);
}

export function createRendererCommandClient({ zaowuAPI, localHandlers = {} } = {}) {
  const handlers = new Map(Object.entries(localHandlers || {}));

  function registerLocalHandler(commandId, fn) {
    if (typeof fn === 'function') {
      handlers.set(String(commandId), fn);
    }
  }

  async function dispatch(commandId, args = {}, context = {}) {
    const id = String(commandId || '').trim();
    const desc = getCommandDescriptor(id);
    if (!desc) {
      throw new Error(`未知命令: ${id}`);
    }

    const source = context.source || 'ui';
    const localFn = handlers.get(id);

    if (desc.side === 'renderer' && typeof localFn === 'function') {
      const localRes = await localFn(args, { commandId: id, source });
      return { ok: true, commandId: id, source, handledLocally: true, data: localRes };
    }

    if (zaowuAPI?.dispatchCommand) {
      const env = await zaowuAPI.dispatchCommand(id, args, source);
      if (typeof localFn === 'function' && env?.ok) {
        await localFn(args, { commandId: id, source, envelope: env });
      }
      return env;
    }

    if (typeof localFn === 'function') {
      const localRes = await localFn(args, { commandId: id, source });
      return { ok: true, commandId: id, source, handledLocally: true, data: localRes };
    }

    throw new Error(`当前环境无法执行命令: ${id}`);
  }

  function subscribeRemoteExecutions(onEvent) {
    if (!zaowuAPI?.onCommandExecuted) return () => {};
    return zaowuAPI.onCommandExecuted((envelope) => {
      if (!envelope || !envelope.commandId) return;
      if (typeof onEvent === 'function') {
        onEvent(envelope);
      }
    });
  }

  return {
    listCommands: listUiCommands,
    getCommand: getCommandDescriptor,
    registerLocalHandler,
    dispatch,
    subscribeRemoteExecutions,
  };
}
