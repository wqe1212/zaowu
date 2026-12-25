'use strict';
const thinkingTranslator = require('../services/thinking-translator.cjs');
const projectExecutionState = require('../services/project-execution-state.cjs');

/**
 * 主进程 IPC 通道域：sessions（会话、项目与 U304 项目级资产库）
 */
function registerSessionsIpc(ctx) {
  const {
    ipcMain,
    architectDirector,
    sessionStore,
    projectStore,
    agentOrchestrator,
    commandBus,
    ensureProjectsBootstrapped,
    allowMediaRoot,
    allowMediaPathsFromObject,
    getMainWindow,
    getOutputBaseDir,
    getSessionsDir,
    getProjectsDir,
    enrichSessionPayload,
    getRuntimeProvider,
    localTranslatorEngine,
  } = ctx;

  const resolveExecutionStateBaseDir = () => {
    try {
      if (typeof getOutputBaseDir === 'function') {
        const dir = getOutputBaseDir();
        if (dir) return dir;
      }
    } catch {}
    try {
      if (typeof getSessionsDir === 'function') {
        const dir = getSessionsDir();
        if (dir) return dir;
      }
    } catch {}
    return '';
  };

  ipcMain.handle('director:agentTurn', async (_event, payload = {}) => {
    if (allowMediaPathsFromObject) allowMediaPathsFromObject(payload);
    const nextPayload = { ...payload };
    const storeSessionId = payload.chatSessionId || payload.sessionId || '';
    if (!nextPayload.chatSessionId && storeSessionId) {
      // 兼容仅传 sessionId 的旧前端/旧会话：显式对齐会话隔离键，确保跨轮记忆按同一会话恢复
      nextPayload.chatSessionId = storeSessionId;
    }
    const needLoadSaved = storeSessionId && (
      nextPayload.summaryMemo === undefined
      || !Array.isArray(nextPayload.history)
      || nextPayload.history.length === 0
      || !nextPayload.projectId
      || nextPayload.directorSkillIds === undefined
      || !nextPayload.chatMode
    );
    if (needLoadSaved) {
      const savedSess = await sessionStore.loadSessionAsync(getSessionsDir(), storeSessionId);
      if (savedSess) {
        if (!Array.isArray(nextPayload.history) || nextPayload.history.length === 0) {
          nextPayload.history = savedSess.messages || [];
        }
        if (nextPayload.summaryMemo === undefined) {
          nextPayload.summaryMemo = savedSess.summaryMemo || '';
          nextPayload.summaryUpToCount = savedSess.summaryUpToCount || 0;
        }
        if (!nextPayload.projectId && savedSess.projectId) {
          nextPayload.projectId = savedSess.projectId;
        }
        if (nextPayload.directorSkillIds === undefined) {
          nextPayload.directorSkillIds = Array.isArray(savedSess.directorSkillIds) ? savedSess.directorSkillIds : [];
        }
        if (!nextPayload.chatMode && savedSess.chatMode) {
          nextPayload.chatMode = savedSess.chatMode;
        }
      }
    }
    if (!nextPayload.projectId && storeSessionId) {
      const owner = projectStore.findProjectBySession(getProjectsDir(), storeSessionId);
      if (owner) nextPayload.projectId = owner.id;
    }
    nextPayload.restoreFacts = state => require('../services/restore-project-facts.cjs').restoreProjectFacts(ctx, nextPayload, state);
    return agentOrchestrator.runAgentTurn(nextPayload);
  });

  ipcMain.handle('director:abortTurn', (_event, { sessionId } = {}) => ({
    ok: agentOrchestrator.abortTurn(sessionId),
  }));

  ipcMain.handle('director:pauseTurn', (_event, { sessionId } = {}) => (typeof agentOrchestrator.pauseTurn === 'function' ? agentOrchestrator.pauseTurn(sessionId) : { ok: false, error: '当前引擎不支持暂停' }));

  ipcMain.handle('director:steerTurn', (_event, { sessionId, message } = {}) => (
    agentOrchestrator.steerTurn(sessionId, message)
  ));

  ipcMain.handle('director:resolvePermission', (_event, { requestId, decision } = {}) => ({
    ok: agentOrchestrator.resolvePermission(requestId, decision),
  }));

  ipcMain.handle('director:getPendingInteraction', (_event, { chatId = '', sessionId = '' } = {}) => (
    typeof agentOrchestrator.getPendingInteraction === 'function'
      ? agentOrchestrator.getPendingInteraction(chatId || sessionId)
      : null
  ));

  ipcMain.handle('sessions:list', () => sessionStore.listSessions(getSessionsDir()));

  ipcMain.handle('sessions:load', async (_event, { sessionId } = {}) => {
    const loaded = await sessionStore.loadSessionAsync(getSessionsDir(), sessionId);
    let enriched = typeof enrichSessionPayload === 'function'
      ? enrichSessionPayload(loaded, getOutputBaseDir())
      : loaded;
    if (enriched && typeof enriched === 'object') {
      const baseDir = resolveExecutionStateBaseDir();
      const chatSessionId = String(sessionId || enriched.id || '').trim();
      if (baseDir && chatSessionId) {
        const liveState = projectExecutionState.loadExecutionState({
          baseDir,
          projectId: enriched.projectId || '',
          chatSessionId,
        });
        if (projectExecutionState.hasMeaningfulState(liveState)) {
          enriched = {
            ...enriched,
            projectExecutionState: projectExecutionState.summarizeExecutionState(liveState),
          };
        }
      }
    }
    if (enriched && allowMediaPathsFromObject) allowMediaPathsFromObject(enriched);
    return enriched;
  });

  ipcMain.handle('sessions:save', async (_event, sessionPayload = {}) => {
    if (allowMediaPathsFromObject) allowMediaPathsFromObject(sessionPayload);
    // 主进程高频保存走异步防抖队列，避免巨型 JSON 同步阻塞窗口
    let payloadToSave = sessionPayload;
    try {
      const baseDir = resolveExecutionStateBaseDir();
      if (baseDir && sessionPayload && typeof sessionPayload === 'object') {
        const previewProjectId = String(
          sessionPayload.projectId
          || projectStore.findProjectBySession(getProjectsDir(), sessionPayload.id)?.id
          || '',
        );
        const liveState = projectExecutionState.loadExecutionState({
          baseDir,
          projectId: previewProjectId,
          chatSessionId: sessionPayload.chatSessionId || sessionPayload.id || '',
        });
        if (projectExecutionState.hasMeaningfulState(liveState)) {
          // 会话 meta 只落有界摘要，完整执行状态仍由 project-execution-state 独立原子落盘
          payloadToSave = {
            ...sessionPayload,
            projectExecutionState: projectExecutionState.summarizeExecutionState(liveState),
          };
        }
      }
    } catch {}
    const saved = await sessionStore.saveSessionAsync(getSessionsDir(), payloadToSave);
    const ownerId = saved.projectId || projectStore.findProjectBySession(getProjectsDir(), saved.id)?.id || projectStore.UNGROUPED_PROJECT_ID;
    projectStore.attachSession(getProjectsDir(), ownerId, saved.id);
    if (getMainWindow() && !getMainWindow().isDestroyed()) {
      getMainWindow().webContents.send('projects:updated', projectStore.listProjects(getProjectsDir()));
    }
    return saved;
  });

  ipcMain.handle('sessions:create', async (_event, opts = {}) => {
    const env = await commandBus.dispatch('session.create', opts, { source: 'ipc' });
    return env.data;
  });

  ipcMain.handle('sessions:compressMemory', async (_event, payload = {}) => {
    const env = await commandBus.dispatch('session.compressMemory', payload, { source: 'ipc' });
    return env.data;
  });

  ipcMain.handle('sessions:delete', async (_event, { sessionId } = {}) => {
    const env = await commandBus.dispatch('session.delete', { sessionId }, { source: 'ipc' });
    return Boolean(env.data?.ok);
  });

  ipcMain.handle('projects:list', () => {
    ensureProjectsBootstrapped();
    const list = projectStore.listProjects(getProjectsDir());
    if (allowMediaPathsFromObject) allowMediaPathsFromObject(list);
    return list;
  });
  ipcMain.handle('projects:get', (_event, { projectId } = {}) => {
    const proj = projectStore.getProject(getProjectsDir(), projectId);
    if (proj && allowMediaPathsFromObject) allowMediaPathsFromObject(proj);
    return proj;
  });
  ipcMain.handle('projects:create', async (_event, payload = {}) => (
    (await commandBus.dispatch('project.create', payload, { source: 'ipc' })).data
  ));
  ipcMain.handle('projects:update', async (_event, payload = {}) => (
    (await commandBus.dispatch('project.update', payload, { source: 'ipc' })).data
  ));
  ipcMain.handle('projects:delete', async (_event, payload = {}) => (
    (await commandBus.dispatch('project.delete', payload, { source: 'ipc' })).data
  ));
  ipcMain.handle('projects:attachSession', async (_event, payload = {}) => (
    (await commandBus.dispatch('project.attachSession', payload, { source: 'ipc' })).data
  ));
  ipcMain.handle('projects:attachBoard', async (_event, payload = {}) => (
    (await commandBus.dispatch('project.attachBoard', payload, { source: 'ipc' })).data
  ));

  // U304 项目级资产库 IPC
  function allowAssetPaths(assets) {
    if (!allowMediaRoot || !assets || typeof assets !== 'object') return;
    for (const bucket of [assets.characters, assets.scenes, assets.props]) {
      for (const item of Array.isArray(bucket) ? bucket : []) {
        if (item?.refImagePath) allowMediaRoot(item.refImagePath);
      }
    }
  }

  ipcMain.handle('project:getAssets', (_event, payload = {}) => {
    ensureProjectsBootstrapped();
    const projectId = typeof payload === 'string'
      ? payload
      : (payload?.projectId || projectStore.UNGROUPED_PROJECT_ID);
    const assets = projectStore.getProjectAssets(getProjectsDir(), projectId);
    allowAssetPaths(assets);
    return {
      ok: true,
      projectId,
      assets,
      characters: assets.characters,
      scenes: assets.scenes,
      props: assets.props,
    };
  });

  ipcMain.handle('project:saveAssets', (_event, payload = {}) => {
    ensureProjectsBootstrapped();
    const projectId = payload?.projectId || projectStore.UNGROUPED_PROJECT_ID;
    const rawAssets = payload?.assets && typeof payload.assets === 'object'
      ? payload.assets
      : {
          characters: payload?.characters,
          scenes: payload?.scenes,
          props: payload?.props,
        };
    const assets = projectStore.saveProjectAssets(getProjectsDir(), projectId, rawAssets);
    allowAssetPaths(assets);
    if (getMainWindow() && !getMainWindow().isDestroyed()) {
      getMainWindow().webContents.send('projects:updated', projectStore.listProjects(getProjectsDir()));
    }
    return {
      ok: true,
      projectId,
      assets,
      characters: assets.characters,
      scenes: assets.scenes,
      props: assets.props,
    };
  });

  ipcMain.handle('commands:dispatch', (_event, { commandId, args, source } = {}) => (
    commandBus.dispatch(commandId, args || {}, { source: source || 'ui' })
  ));
  ipcMain.handle('commands:catalog', (_event, { category } = {}) => (
    commandBus.listCommands(category || '')
  ));
  ipcMain.handle('agent:toolsCatalog', (_event, { permissionMode, chatMode } = {}) => (
    agentOrchestrator.getToolsCatalog(permissionMode, chatMode)
  ));

  ipcMain.handle('agent:translateThinking', async (_event, { text = '' } = {}) => (
    thinkingTranslator.translateThinkingText({
      text,
      targetLang: 'zh-CN',
      localEngine: localTranslatorEngine,
    })
  ));

  ipcMain.handle('translator:getPackStatus', () => (
    localTranslatorEngine ? localTranslatorEngine.getStatus() : { status: 'not_downloaded', percent: 0, downloadedBytes: 0, totalBytes: 0, currentFile: '', diskBytes: 0, error: '' }
  ));

  ipcMain.handle('translator:downloadPack', async () => {
    if (!localTranslatorEngine) {
      return { status: 'error', error: '本地翻译引擎未初始化' };
    }
    return localTranslatorEngine.downloadPack();
  });

  ipcMain.handle('translator:cancelDownload', () => (
    localTranslatorEngine ? localTranslatorEngine.cancelDownload() : { status: 'not_downloaded' }
  ));

  ipcMain.handle('translator:removePack', async () => (
    localTranslatorEngine ? localTranslatorEngine.removePack() : { status: 'not_downloaded', diskBytes: 0 }
  ));

  ipcMain.handle('director:agentChat', async (_event, { sop, userMessage, currentInputs, history, forceMode, forceFallback } = {}) => {
    return architectDirector.assistUnifiedAgent({
      sop,
      userMessage,
      currentInputs,
      history: Array.isArray(history) ? history : [],
      forceMode: forceMode || 'auto',
      forceFallback: Boolean(forceFallback),
      providerConfig: getRuntimeProvider(),
    });
  });
}

module.exports = { registerSessionsIpc };
