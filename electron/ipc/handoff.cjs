'use strict';
/**
 * 主进程 IPC 通道域：合规双轨外部网页会员接力与回流（轨道 B）。
 * 只做参数透传、系统剪贴板/目录安全桥接与统一异常兜底；全部业务逻辑位于 external-handoff-service.cjs。
 */

function extractHandoffId(payload) {
  if (typeof payload === 'string') return payload.trim();
  return String((payload && (payload.handoffId || payload.id)) || '').trim();
}

function registerHandoffIpc({ ipcMain, service, clipboard, shell, commandBus = null } = {}) {
  if (!ipcMain) throw new Error('registerHandoffIpc 需要 ipcMain 实例');
  if (!service) throw new Error('registerHandoffIpc 需要 service 实例');

  const dispatchOrDirect = async (commandId, payload, fallbackFn) => {
    if (commandBus && typeof commandBus.dispatch === 'function') {
      const env = await commandBus.dispatch(commandId, payload || {}, { source: 'ui' });
      return env?.data !== undefined ? env.data : env;
    }
    return fallbackFn(payload || {});
  };

  const channels = [
    ['handoff:prepare', (payload) => dispatchOrDirect('handoff.prepare', payload, (p) => service.prepareHandoff(p))],
    ['handoff:list', () => service.listHandoffs()],
    ['handoff:get', (payload) => service.getHandoff(extractHandoffId(payload))],
    ['handoff:ingestFile', (payload) => dispatchOrDirect('handoff.ingest', { ...(payload || {}), mode: 'file' }, (p) => service.ingestFile(p))],
    ['handoff:ingestClipboard', async (payload = {}) => {
      const handoffId = extractHandoffId(payload);
      let imageBuffer = payload.imageBuffer;
      const ext = payload.ext || '.png';
      if (!imageBuffer && clipboard && typeof clipboard.readImage === 'function') {
        const img = clipboard.readImage();
        if (img && typeof img.isEmpty === 'function' && !img.isEmpty() && typeof img.toPNG === 'function') {
          imageBuffer = img.toPNG();
        }
      }
      return dispatchOrDirect(
        'handoff.ingest',
        { handoffId, imageBuffer, ext, mode: 'clipboard' },
        () => service.ingestClipboardImage({ handoffId, imageBuffer, ext }),
      );
    }],
    ['handoff:cancel', (payload) => service.cancelHandoff(extractHandoffId(payload))],
    ['handoff:openWatchDir', async (payload = {}) => {
      const handoffId = extractHandoffId(payload);
      const res = await service.getHandoff(handoffId);
      if (!res || !res.ok || !res.handoff) {
        return res || { ok: false, code: 'HANDOFF_NOT_FOUND', error: `未找到接力任务：${handoffId}` };
      }
      const dirPath = payload.kind === 'refs' ? res.handoff.refsDir : res.handoff.watchDir;
      if (!dirPath) {
        return { ok: false, code: 'DIR_NOT_AVAILABLE', error: '接力目录不可用' };
      }
      if (!shell || typeof shell.openPath !== 'function') {
        return { ok: false, code: 'SHELL_UNAVAILABLE', error: '当前环境不支持直接打开系统文件夹', dirPath };
      }
      const errMsg = await shell.openPath(dirPath);
      if (errMsg) {
        return { ok: false, code: 'OPEN_DIR_FAILED', error: String(errMsg), dirPath };
      }
      return { ok: true, dirPath };
    }],
  ];

  for (const [channel, handler] of channels) {
    ipcMain.removeHandler?.(channel);
    ipcMain.handle(channel, async (_event, payload = {}) => {
      try {
        return await handler(payload);
      } catch (err) {
        return {
          ok: false,
          code: (err && err.code) || 'HANDOFF_IPC_ERROR',
          error: String((err && err.message) || err || '外部网页接力执行出错'),
        };
      }
    });
  }
}

module.exports = { registerHandoffIpc };
