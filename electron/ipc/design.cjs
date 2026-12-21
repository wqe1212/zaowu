'use strict';
/**
 * 主进程 IPC 通道域：ZaoWu Design Studio（品牌设计系统、活交互产物、定点批注、自评审与无损交付）。
 * 只做参数透传与统一异常兜底；全部业务逻辑位于 design-studio-service.cjs。
 */
function registerDesignIpc({ ipcMain, service } = {}) {
  if (!ipcMain) throw new Error('registerDesignIpc 需要 ipcMain 实例');
  if (!service) throw new Error('registerDesignIpc 需要 service 实例');

  const channels = [
    ['design:listSystems', (payload) => service.listSystems(payload || {})],
    ['design:extractTokens', (payload) => service.extractTokens(payload || {})],
    ['design:importMarkdown', (payload) => service.importDesignMarkdown(payload || {})],
    ['design:exportDesignMarkdown', (payload) => service.exportDesignMarkdown(payload || {})],
    ['design:listArtifacts', (payload) => service.listArtifacts(payload || {})],
    ['design:createArtifact', (payload) => service.createArtifact(payload || {})],
    ['design:updateArtifact', (payload) => service.updateArtifact(payload || {})],
    ['design:refreshArtifact', (payload) => service.refreshArtifact(payload || {})],
    ['design:applyTouchEditQueue', (payload) => service.applyTouchEditQueue(payload || {})],
    ['design:generateStream', (payload) => (service.generateStream ? service.generateStream(payload || {}) : service.createArtifact(payload || {}))],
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
