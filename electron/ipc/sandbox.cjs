'use strict';
/**
 * 主进程 IPC 通道域：离线沙盒（零密钥全链路可审计体验）
 */
function registerSandboxIpc(ctx) {
  const { ipcMain, sandboxService } = ctx;
  const channels = [
    ['sandbox:start', (payload) => sandboxService.start(payload)],
    ['sandbox:get', (payload) => sandboxService.get(payload)],
    ['sandbox:prepare', (payload) => sandboxService.prepare(payload)],
    ['sandbox:reject', (payload) => sandboxService.reject(payload)],
    ['sandbox:approve', (payload) => sandboxService.approve(payload)],
    ['sandbox:compose', (payload) => sandboxService.compose(payload)],
    ['sandbox:quickCompose', (payload) => sandboxService.quickCompose(payload)],
    ['sandbox:redoShot', (payload) => sandboxService.redoShot(payload)],
    ['sandbox:applyShotAsset', (payload) => sandboxService.applyShotAsset(payload)],
    ['sandbox:undoShotAsset', (payload) => sandboxService.undoShotAsset(payload)],
    ['sandbox:listShotAssets', (payload) => sandboxService.listShotAssets(payload)],
    ['sandbox:complianceCheck', (payload) => sandboxService.checkCompliance(payload)],
    ['sandbox:export', (payload) => sandboxService.exportPack(payload)],
  ];
  for (const [channel, handler] of channels) {
    ipcMain.removeHandler?.(channel);
    ipcMain.handle(channel, async (_event, payload = {}) => {
      try {
        return await handler(payload || {});
      } catch (err) {
        return { ok: false, error: String(err?.message || err || '离线沙盒执行出错') };
      }
    });
  }
}

module.exports = { registerSandboxIpc };
