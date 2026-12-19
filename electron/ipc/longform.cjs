'use strict';
/**
 * 主进程 IPC 通道域：长文口播切片桌面工作台（工单 35 / ZW-P2-LONGFORM-WORKBENCH）。
 * 只做参数透传与异常兜底；全部业务/路径/合规校验在 longform-workbench-service.cjs 与 longform-service.cjs。
 */
function registerLongformIpc(ctx) {
  const { ipcMain, workbench } = ctx;
  if (!workbench) throw new Error('registerLongformIpc 需要 workbench 实例');
  const channels = [
    ['longform:analyze', (payload) => workbench.analyze(payload || {})],
    ['longform:get', (payload) => workbench.get(payload || {})],
    ['longform:compose', (payload) => workbench.compose(payload || {})],
    ['longform:redo', (payload) => workbench.redo(payload || {})],
    ['longform:review', (payload) => workbench.review(payload || {})],
    ['longform:export', (payload) => workbench.exportPack(payload || {})],
  ];
  for (const [channel, handler] of channels) {
    ipcMain.removeHandler?.(channel);
    ipcMain.handle(channel, async (_event, payload = {}) => {
      try {
        return await handler(payload || {});
      } catch (err) {
        return { ok: false, code: (err && err.code) || 'LONGFORM_IPC_ERROR', error: String((err && err.message) || err || '长文切片工作台执行出错') };
      }
    });
  }
}

module.exports = { registerLongformIpc };
