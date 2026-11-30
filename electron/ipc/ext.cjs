'use strict';
/**
 * 主进程 IPC 通道域：ext
 */
function registerExtIpc(ctx) {
  const {
    ipcMain,
    dialog,
    path,
    fs,
    contextIngest,
    textCreativeEngine,
    extensionHost,
    outputPaths,
    allowMediaRoot,
    allowMediaPathsFromObject,
    captureWebPage,
    getMainWindow,
    getOutputBaseDir,
    getExtensionsDir,
    getFeishuConfig,
    getPublicAppState,
  } = ctx;

  ipcMain.handle('context:ingest', async (_event, { target } = {}) => {
    if (typeof target === 'string' && path.isAbsolute(target.trim()) && allowMediaRoot) {
      allowMediaRoot(target.trim());
    }
    const outDir = outputPaths.resolveOutputDir({
      baseDir: getOutputBaseDir(),
      sessionId: '',
      runId: 'ingested',
    });
    if (allowMediaRoot) allowMediaRoot(outDir);
    const res = await contextIngest.ingestContextSource({
      target,
      outDir,
      feishu: getFeishuConfig(),
      captureWebPage,
    });
    if (res && allowMediaPathsFromObject) allowMediaPathsFromObject(res);
    return res;
  });


  ipcMain.handle('ext:list', () => extensionHost.listExtensions(getExtensionsDir()));

  ipcMain.handle('ext:install', (_event, payload = {}) => {
    const res = extensionHost.installExtension(getExtensionsDir(), payload);
    extensionHost.loadEnabledRuntimeAdapters(getExtensionsDir(), {
      registerIngestAdapter: contextIngest.registerIngestAdapter,
      registerRenderSkill: textCreativeEngine.registerRenderSkill,
    });
    return { ...res, state: getPublicAppState() };
  });

  ipcMain.handle('ext:pickAndInstall', async () => {
    const picked = await dialog.showOpenDialog(getMainWindow(), {
      title: '选择造物热扩展清单 (manifest.json)',
      filters: [{ name: '扩展清单 JSON', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (picked.canceled || !picked.filePaths.length) return { canceled: true };
    const manifestPath = picked.filePaths[0];
    const dir = path.dirname(manifestPath);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const widgetHtml = manifest.widgetFile && fs.existsSync(path.join(dir, manifest.widgetFile))
      ? fs.readFileSync(path.join(dir, manifest.widgetFile), 'utf8')
      : (manifest.widgetHtml || '');
    const scriptCode = manifest.entryFile && fs.existsSync(path.join(dir, manifest.entryFile))
      ? fs.readFileSync(path.join(dir, manifest.entryFile), 'utf8')
      : (manifest.scriptCode || '');
    const res = extensionHost.installExtension(getExtensionsDir(), {
      id: manifest.id || path.basename(dir),
      name: manifest.name || path.basename(dir),
      type: manifest.type || 'magic_widget',
      description: manifest.description || '',
      promptAddon: manifest.promptAddon || '',
      widgetHtml,
      scriptCode,
    });
    extensionHost.loadEnabledRuntimeAdapters(getExtensionsDir(), {
      registerIngestAdapter: contextIngest.registerIngestAdapter,
      registerRenderSkill: textCreativeEngine.registerRenderSkill,
    });
    return { canceled: false, ...res, state: getPublicAppState() };
  });

  ipcMain.handle('ext:toggle', (_event, { id, enabled } = {}) => {
    const res = extensionHost.toggleExtension(getExtensionsDir(), id, enabled);
    return { ...res, state: getPublicAppState() };
  });

  ipcMain.handle('ext:remove', (_event, { id } = {}) => {
    const res = extensionHost.removeExtension(getExtensionsDir(), id);
    return { ...res, state: getPublicAppState() };
  });

}

module.exports = { registerExtIpc };
