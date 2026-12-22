'use strict';
/**
 * 主进程 IPC 通道域：ZaoWu Design Studio（品牌设计系统、活交互产物、定点批注、自评审与无损交付）。
 * 只做参数透传与统一异常兜底；全部业务逻辑位于 design-studio-service.cjs。
 */
function registerDesignIpc({ ipcMain, service, commandBus = null } = {}) {
  if (!ipcMain) throw new Error('registerDesignIpc 需要 ipcMain 实例');
  if (!service) throw new Error('registerDesignIpc 需要 service 实例');

  const dispatchOrDirect = async (commandId, payload, fallbackFn) => {
    if (commandBus && typeof commandBus.dispatch === 'function') {
      const env = await commandBus.dispatch(commandId, payload || {}, { source: 'ui' });
      return env?.data !== undefined ? env.data : env;
    }
    return fallbackFn(payload || {});
  };

  const channels = [
    ['design:listSystems', (payload) => service.listSystems(payload || {})],
    ['design:loadShowcaseReplay', (payload) => (service.loadShowcaseReplay ? service.loadShowcaseReplay(payload || {}) : { ok: false, error: '当前版本不支持样例回放' })],
    ['design:listAgents', (payload) => (service.listAgents ? service.listAgents(payload || {}) : { ok: true, agents: [] })],
    ['design:agentTurn', (payload) => (service.agentChatTurn ? service.agentChatTurn(payload || {}) : service.createArtifact(payload || {}))],
    ['design:undo', (payload) => (service.undoArtifactRevision ? service.undoArtifactRevision(payload || {}) : { ok: false, error: '当前版本不支持撤销' })],
    ['design:redo', (payload) => (service.redoArtifactRevision ? service.redoArtifactRevision(payload || {}) : { ok: false, error: '当前版本不支持重做' })],
    ['design:extractTokens', (payload) => service.extractTokens(payload || {})],
    ['design:importMarkdown', (payload) => service.importDesignMarkdown(payload || {})],
    ['design:exportDesignMarkdown', (payload) => service.exportDesignMarkdown(payload || {})],
    ['design:listArtifacts', (payload) => dispatchOrDirect('design.liveArtifact.list', payload, (p) => service.listArtifacts(p))],
    ['design:createArtifact', (payload) => dispatchOrDirect('design.liveArtifact.create', payload, (p) => service.createArtifact(p))],
    ['design:updateArtifact', (payload) => dispatchOrDirect('design.liveArtifact.update', payload, (p) => service.updateArtifact(p))],
    ['design:refreshArtifact', (payload) => dispatchOrDirect('design.liveArtifact.refresh', payload, (p) => service.refreshArtifact(p))],
    ['design:applyTouchEditQueue', (payload) => dispatchOrDirect('design.touchEditQueue.apply', payload, (p) => service.applyTouchEditQueue(p))],
    ['design:generateStream', (payload) => (service.generateStream ? service.generateStream(payload || {}) : dispatchOrDirect('design.liveArtifact.create', payload, (p) => service.createArtifact(p)))],
    ['design:getArtifact', (payload) => service.getArtifact(payload || {})],
    ['design:patchElement', (payload) => service.patchElement(payload || {})],
    ['design:applyTweaks', (payload) => service.applyTweaks(payload || {})],
    ['design:selfReview', (payload) => service.selfReview(payload || {})],
    ['design:exportHandoff', (payload) => service.exportHandoff(payload || {})],
  ];

  for (const [channel, handler] of channels) {
    ipcMain.removeHandler?.(channel);
    ipcMain.handle(channel, async (_event, payload = {}) => {
      try {
        return await handler(payload || {});
      } catch (err) {
        return {
          ok: false,
          code: (err && err.code) || 'DESIGN_IPC_ERROR',
          error: String((err && err.message) || err || 'Design Studio 执行出错'),
        };
      }
    });
  }
}

module.exports = { registerDesignIpc };
