'use strict';
/**
 * 主进程 IPC 通道域：media & providers（多服务商、模型探测、ACP 托管安装/登录、思考能力探测与额度查询）
 */
function registerMediaIpc(ctx) {
  const {
    app,
    ipcMain,
    shell,
    configStore,
    modelHub,
    acpRegistry,
    modelCapabilities,
    quotaProbe,
    usageLedger,
    cliBridge,
    workflowRunner,
    getMainWindow,
    getConfigPath,
    cryptoCodec,
    getPublicAppState,
  } = ctx;

  function resolveEffectiveProvider(cfg, payload = {}) {
    const pid = String(
      payload.providerId
      || payload.id
      || cfg.activeProviderId
      || cfg.slotBindings?.llm?.providerId
      || 'deepseek',
    ).trim();
    const stored = cfg.providers?.[pid] || configStore.createEmptyProviderEntry(pid);
    return {
      pid,
      provider: {
        ...stored,
        id: pid,
        ...(typeof payload.type === 'string' && ['acp', 'api', 'local'].includes(payload.type) ? { type: payload.type } : {}),
        ...(typeof payload.name === 'string' && payload.name.trim() ? { name: payload.name.trim() } : {}),
        ...(typeof payload.baseUrl === 'string' && payload.baseUrl.trim() ? { baseUrl: payload.baseUrl.trim() } : {}),
        ...(typeof payload.apiProtocol === 'string' && payload.apiProtocol.trim() ? { apiProtocol: payload.apiProtocol.trim() } : {}),
        ...(typeof payload.customChatPath === 'string' ? { customChatPath: payload.customChatPath.trim() } : {}),
        ...(typeof payload.customHeaders === 'string' ? { customHeaders: payload.customHeaders.trim() } : {}),
        ...(typeof payload.binaryPath === 'string' && payload.binaryPath.trim() ? { binaryPath: payload.binaryPath.trim() } : {}),
        ...(Array.isArray(payload.args) ? { args: payload.args.map(String) } : {}),
      },
    };
  }

  function syncAcpRuntimesIntoConfig(cfgPath, acpRuntimes = []) {
    if (!Array.isArray(acpRuntimes) || acpRuntimes.length === 0) return;
    const current = configStore.loadRawConfig(cfgPath);
    const patchProviders = {};
    for (const rt of acpRuntimes) {
      if (!rt || !rt.id || !current.providers?.[rt.id]) continue;
      const curProv = current.providers[rt.id];
      patchProviders[rt.id] = {
        ...(rt.binaryPath ? { binaryPath: rt.binaryPath } : {}),
        ...(Array.isArray(rt.args) ? { args: rt.args } : {}),
        ...(rt.accountLabel ? { accountLabel: rt.accountLabel } : {}),
        ...(rt.tierLabel ? { tierLabel: rt.tierLabel } : {}),
        ...(rt.installed && (rt.loggedIn || rt.id === 'opencode' || curProv.enabled) ? { enabled: true } : {}),
      };
    }
    if (Object.keys(patchProviders).length > 0) {
      configStore.saveConfigPatch(cfgPath, { providers: patchProviders }, cryptoCodec);
    }
  }

  ipcMain.handle('providers:list', () => {
    const state = getPublicAppState();
    return {
      ok: true,
      providers: state.providers,
      providerCatalog: state.providerCatalog,
      slotBindings: state.slotBindings,
      activeProviderId: state.activeProviderId,
      localDetection: state.localDetection,
      usageSummary: state.usageSummary,
    };
  });

  ipcMain.handle('providers:saveConfig', (_event, payload = {}) => {
    const cfgPath = getConfigPath();
    let savedPid = '';
    if (payload.providers && typeof payload.providers === 'object') {
      configStore.saveConfigPatch(cfgPath, payload, cryptoCodec);
    } else if (typeof payload.removeProviderId === 'string' && payload.removeProviderId.trim()) {
      savedPid = payload.removeProviderId.trim();
      configStore.saveConfigPatch(cfgPath, { removeProviderId: savedPid }, cryptoCodec);
    } else {
      const rawPid = String(payload.providerId || payload.id || '').trim();
      const pid = rawPid || (payload.isNewCustom || payload.name ? `custom_${Date.now().toString(36)}` : '');
      if (!pid) throw new Error('缺少服务商标识 providerId。');
      savedPid = pid;
      const { providerId: _pid, setActive, slotBindings, ...rest } = payload;
      configStore.saveConfigPatch(cfgPath, {
        upsertProvider: { id: pid, ...rest, setActive: Boolean(setActive) },
        setActive: Boolean(setActive),
        ...(slotBindings && typeof slotBindings === 'object' ? { slotBindings } : {}),
      }, cryptoCodec);
    }
    return { ok: true, ...(savedPid ? { providerId: savedPid } : {}), state: getPublicAppState() };
  });

  ipcMain.handle('providers:disconnect', (_event, payload = {}) => {
    const pid = typeof payload === 'string' ? payload : String(payload?.providerId || payload?.id || '').trim();
    if (!pid) return { ok: false, error: '缺少服务商标识 providerId。' };
    const cfgPath = getConfigPath();
    const current = configStore.loadRawConfig(cfgPath);

    if (payload?.removeCustom && !configStore.BUILTIN_SPEC_MAP.has(pid)) {
      configStore.saveConfigPatch(cfgPath, { removeProviderId: pid }, cryptoCodec);
      return { ok: true, state: getPublicAppState() };
    }

    const nextBindings = { ...current.slotBindings };
    for (const slotKey of ['llm', 'fallbackLlm', 'image', 'video']) {
      if (nextBindings[slotKey]?.providerId === pid) {
        nextBindings[slotKey] = { ...configStore.DEFAULT_SLOT_BINDINGS[slotKey] };
      }
    }

    configStore.saveConfigPatch(cfgPath, {
      providers: {
        [pid]: {
          enabled: false,
          clearKey: true,
          accountLabel: '',
          tierLabel: '',
          quota: null,
        },
      },
      slotBindings: nextBindings,
    }, cryptoCodec);

    return { ok: true, state: getPublicAppState() };
  });

  ipcMain.handle('providers:probe', async (_event, payload = {}) => {
    const cfgPath = getConfigPath();
    const userDataDir = app.getPath('userData');
    const current = configStore.loadRawConfig(cfgPath);
    const { pid, provider } = resolveEffectiveProvider(current, payload);
    const rawKey = configStore.resolveRawKey(cfgPath, payload.apiKey, cryptoCodec, pid);

    const res = await modelHub.fetchProviderModels({
      provider,
      apiKey: rawKey,
      userDataDir,
      customAcpAgents: current.localDetection?.customAcpAgents || [],
    });

    if (res.ok) {
      const thoughtCachePatch = {};
      if (res.thoughtLevel && res.models?.[0]?.id) {
        thoughtCachePatch[res.models[0].id] = {
          ...res.thoughtLevel,
          updatedAt: new Date().toISOString(),
        };
      }
      const nextBindings = { ...current.slotBindings };
      if (payload.autoBindIfEmpty) {
        const dual = modelHub.recommendDualLlmSlots(res.models);
        if (!nextBindings.llm?.modelId && dual.llm) {
          nextBindings.llm = { providerId: pid, modelId: dual.llm, thoughtLevel: '' };
        }
        if (!nextBindings.fallbackLlm?.modelId && (dual.fallbackLlm || dual.workerLlm)) {
          nextBindings.fallbackLlm = { providerId: pid, modelId: dual.fallbackLlm || dual.workerLlm, thoughtLevel: '' };
        }
        if (!nextBindings.image?.modelId && dual.image) {
          nextBindings.image = { providerId: pid, modelId: dual.image };
        }
        if (!nextBindings.video?.modelId && dual.video) {
          nextBindings.video = { providerId: pid, modelId: dual.video };
        }
      }

      configStore.saveConfigPatch(cfgPath, {
        upsertProvider: {
          id: pid,
          enabled: true,
          baseUrl: provider.baseUrl,
          apiProtocol: provider.apiProtocol,
          customChatPath: provider.customChatPath,
          customHeaders: provider.customHeaders,
          ...(typeof payload.apiKey === 'string' && payload.apiKey.trim() ? { apiKey: payload.apiKey.trim() } : {}),
          ...(res.binaryPath ? { binaryPath: res.binaryPath } : {}),
          ...(Array.isArray(res.args) ? { args: res.args } : {}),
          ...(res.accountLabel ? { accountLabel: res.accountLabel } : {}),
          ...(res.tierLabel ? { tierLabel: res.tierLabel } : {}),
          cachedModels: res.models,
          ...(Object.keys(thoughtCachePatch).length > 0 ? { thoughtCache: thoughtCachePatch } : {}),
          fetchedAt: new Date().toISOString(),
          setActive: Boolean(payload.setActive),
        },
        slotBindings: nextBindings,
      }, cryptoCodec);
    }

    return { ...res, providerId: pid, state: getPublicAppState() };
  });

  ipcMain.handle('providers:probeModelThinking', async (_event, payload = {}) => {
    const cfgPath = getConfigPath();
    const userDataDir = app.getPath('userData');
    const current = configStore.loadRawConfig(cfgPath);
    const pid = String(payload.providerId || current.slotBindings?.llm?.providerId || current.activeProviderId || '').trim();
    const modelId = String(payload.modelId || current.slotBindings?.llm?.modelId || '').trim();
    const provider = current.providers?.[pid] || configStore.createEmptyProviderEntry(pid);

    const probe = await modelCapabilities.probeModelCapabilities({
      provider,
      modelId,
      userDataDir,
      forceRefresh: Boolean(payload.forceRefresh),
    });

    if (pid && modelId && probe && probe.ok !== false && !probe.fromCache) {
      configStore.saveConfigPatch(cfgPath, {
        providers: {
          [pid]: {
            thoughtCache: {
              [modelId]: {
                supported: Boolean(probe.supported),
                fixedReasoning: Boolean(probe.fixedReasoning),
                source: probe.source || '',
                paramStyle: probe.paramStyle || '',
                configId: probe.configId || '',
                name: probe.name || '',
                currentValue: probe.currentValue || '',
                options: Array.isArray(probe.options) ? probe.options : [],
                note: probe.note || '',
                updatedAt: probe.updatedAt || new Date().toISOString(),
              },
            },
          },
        },
      }, cryptoCodec);
    }

    return { ...probe, providerId: pid, modelId, state: getPublicAppState() };
  });

  ipcMain.handle('providers:installAcp', async (_event, payload = {}) => {
    const cfgPath = getConfigPath();
    const userDataDir = app.getPath('userData');
    const agentId = String(payload.agentId || '').trim();
    if (!agentId) return { ok: false, error: '缺少 ACP 运行时标识 agentId。' };

    const res = await acpRegistry.installRegistryAgent({
      agentId,
      userDataDir,
      onProgress: (prog) => {
        const win = getMainWindow();
        if (win && !win.isDestroyed()) {
          win.webContents.send('acp:installProgress', {
            ...prog,
            providerId: payload.providerId || '',
          });
        }
      },
    });

    const detected = await acpRegistry.detectAllAcpRuntimes({ userDataDir, skipVersionProbe: true });
    syncAcpRuntimesIntoConfig(cfgPath, detected);

    const matchedProvider = payload.providerId
      || detected.find((d) => d.acpAgentId === agentId)?.id
      || '';
    if (matchedProvider && res?.manifest?.binaryPath) {
      configStore.saveConfigPatch(cfgPath, {
        providers: {
          [matchedProvider]: {
            enabled: true,
            binaryPath: res.manifest.binaryPath,
            ...(Array.isArray(res.manifest.args) ? { args: res.manifest.args } : {}),
          },
        },
      }, cryptoCodec);
    }

    return {
      ok: true,
      agentId,
      providerId: matchedProvider,
      manifest: res.manifest,
      state: getPublicAppState(),
    };
  });

  ipcMain.handle('providers:loginAcp', async (_event, payload = {}) => {
    const cfgPath = getConfigPath();
    const userDataDir = app.getPath('userData');
    const pid = String(payload.providerId || '').trim();
    const detected = await acpRegistry.detectAllAcpRuntimes({ userDataDir, skipVersionProbe: true });
    const rt = detected.find((d) => d.id === pid || (payload.acpAgentId && d.acpAgentId === payload.acpAgentId));
    const binaryPath = String(payload.binaryPath || rt?.binaryPath || '').trim();

    let loginRes = { ok: false, error: '暂不支持该服务商的自动登录引导。' };
    if (pid === 'claude' || pid === 'chatgpt') {
      const cliId = pid === 'chatgpt' ? 'codex' : 'claude';
      loginRes = cliBridge.launchCliLogin(cliId, { shell });
    } else if (pid === 'gemini') {
      if (binaryPath && /antigravity-acp/i.test(binaryPath)) {
        loginRes = cliBridge.launchCliLogin('gemini', { shell });
      } else {
        loginRes = cliBridge.launchCliLogin('gemini', { shell });
      }
    } else if (pid === 'opencode') {
      if (binaryPath) {
        const { spawn } = require('child_process');
        if (process.platform === 'win32') {
          spawn('cmd.exe', ['/c', 'start', '""', 'cmd.exe', '/k', `"${binaryPath}" auth login`], {
            detached: true,
            windowsHide: false,
            stdio: 'ignore',
          }).unref();
          loginRes = { ok: true, message: '已弹出终端启动 OpenCode 登录向导，完成后请点击刷新探测。' };
        }
      } else {
        await shell.openExternal('https://opencode.ai');
        loginRes = { ok: true, message: '已打开 OpenCode 官网；你也可直接安装 ACP 运行时并使用内置免费模型。' };
      }
    }

    const refreshed = await acpRegistry.detectAllAcpRuntimes({ userDataDir, skipVersionProbe: true });
    syncAcpRuntimesIntoConfig(cfgPath, refreshed);
    return { ...loginRes, state: getPublicAppState() };
  });

  ipcMain.handle('providers:fetchQuota', async (_event, payload = {}) => {
    const cfgPath = getConfigPath();
    const userDataDir = app.getPath('userData');
    const pid = typeof payload === 'string'
      ? payload
      : String(payload?.providerId || '').trim();
    const current = configStore.loadRawConfig(cfgPath);
    const effectivePid = pid || current.activeProviderId || current.slotBindings?.llm?.providerId || 'deepseek';
    const provider = current.providers?.[effectivePid] || configStore.createEmptyProviderEntry(effectivePid);
    const rawKey = configStore.resolveRawKey(cfgPath, '', cryptoCodec, effectivePid);

    const quotaRes = await quotaProbe.probeProviderQuota({
      provider,
      apiKey: rawKey,
      userDataDir,
    });

    configStore.saveConfigPatch(cfgPath, {
      providers: {
        [effectivePid]: {
          quota: quotaRes,
        },
      },
    }, cryptoCodec);

    return {
      ok: Boolean(quotaRes.ok),
      providerId: effectivePid,
      quota: quotaRes,
      usageSummary: usageLedger.getUsageSummary(userDataDir, { providerId: effectivePid }),
      state: getPublicAppState(),
    };
  });

  ipcMain.handle('providers:searchRegistry', async (_event, payload = {}) => {
    const userDataDir = app.getPath('userData');
    const query = String(payload?.query || '').trim().toLowerCase();
    const reg = await acpRegistry.fetchRegistry({
      userDataDir,
      forceRefresh: Boolean(payload?.forceRefresh),
    });
    const allAgents = Array.isArray(reg.agents) ? reg.agents : [];
    const agents = query
      ? allAgents.filter((a) => (
          String(a.id || '').toLowerCase().includes(query)
          || String(a.name || '').toLowerCase().includes(query)
          || String(a.description || '').toLowerCase().includes(query)
        ))
      : allAgents;
    return {
      ok: Boolean(reg.ok),
      version: reg.version || '',
      fromCache: Boolean(reg.fromCache),
      agents,
      error: reg.error || '',
    };
  });

  ipcMain.handle('providers:detectLocal', async () => {
    const cfgPath = getConfigPath();
    const userDataDir = app.getPath('userData');
    const current = configStore.loadRawConfig(cfgPath);
    const res = await modelHub.detectLocalServices({
      userDataDir,
      localDetection: current.localDetection,
    });
    syncAcpRuntimesIntoConfig(cfgPath, res.acpRuntimes);
    return {
      ...res,
      state: getPublicAppState(),
    };
  });

  // 向后兼容旧 IPC：models:recommendDual / models:fetch / models:testChat / cli:detect / cli:login
  ipcMain.handle('models:recommendDual', (_event, models = []) => {
    const cfg = configStore.loadRawConfig(getConfigPath());
    return modelHub.recommendDualLlmSlots(Array.isArray(models) && models.length > 0 ? models : cfg.cachedModels);
  });

  ipcMain.handle('models:fetch', async (_event, payload = {}) => {
    const cfgPath = getConfigPath();
    const userDataDir = app.getPath('userData');
    const current = configStore.loadRawConfig(cfgPath);
    const { pid, provider } = resolveEffectiveProvider(current, payload);
    const rawKey = configStore.resolveRawKey(cfgPath, payload.apiKey, cryptoCodec, pid);
    const res = await modelHub.fetchProviderModels({
      provider,
      apiKey: rawKey,
      userDataDir,
      customAcpAgents: current.localDetection?.customAcpAgents || [],
    });
    if (res.ok) {
      const nextSlots = { ...current.slots };
      const dual = modelHub.recommendDualLlmSlots(res.models);
      if (!nextSlots.llm && dual.llm) nextSlots.llm = dual.llm;
      if (!nextSlots.workerLlm && dual.workerLlm) nextSlots.workerLlm = dual.workerLlm;
      for (const slotKey of ['image', 'video']) {
        if (!nextSlots[slotKey]) {
          const hit = res.models.find((m) => m.kind === slotKey);
          if (hit) nextSlots[slotKey] = hit.id;
        }
      }
      configStore.saveConfigPatch(cfgPath, {
        upsertProvider: {
          id: pid,
          enabled: true,
          baseUrl: provider.baseUrl,
          customHeaders: provider.customHeaders,
          apiProtocol: provider.apiProtocol,
          customChatPath: provider.customChatPath,
          ...(typeof payload.apiKey === 'string' && payload.apiKey.trim() ? { apiKey: payload.apiKey.trim() } : {}),
          cachedModels: res.models,
          fetchedAt: new Date().toISOString(),
          setActive: true,
        },
        slots: nextSlots,
      }, cryptoCodec);
    }
    return { ...res, state: getPublicAppState() };
  });

  ipcMain.handle('models:testChat', async (_event, payload = {}) => {
    const cfgPath = getConfigPath();
    const userDataDir = app.getPath('userData');
    const current = configStore.loadRawConfig(cfgPath);
    const { pid, provider } = resolveEffectiveProvider(current, payload);
    const rawKey = configStore.resolveRawKey(cfgPath, payload.apiKey, cryptoCodec, pid);
    const model = typeof payload.model === 'string' && payload.model.trim()
      ? payload.model.trim()
      : (current.slotBindings?.llm?.modelId || current.slots.llm);
    const res = await workflowRunner.testLlmConnection({
      baseUrl: provider.baseUrl,
      apiKey: rawKey,
      model,
      apiProtocol: provider.apiProtocol,
      providerType: provider.type,
      providerId: pid,
      acpAgentId: provider.acpAgentId,
      binaryPath: provider.binaryPath,
      acpArgs: provider.args,
      userDataDir,
      customChatPath: provider.customChatPath,
      customHeaders: provider.customHeaders,
    });
    if (res.ok) {
      configStore.saveConfigPatch(cfgPath, {
        upsertProvider: {
          id: pid,
          enabled: true,
          baseUrl: provider.baseUrl,
          apiProtocol: provider.apiProtocol,
          customChatPath: provider.customChatPath,
          customHeaders: provider.customHeaders,
          ...(typeof payload.apiKey === 'string' && payload.apiKey.trim() ? { apiKey: payload.apiKey.trim() } : {}),
          setActive: true,
        },
        ...(model ? { slotBindings: { llm: { providerId: pid, modelId: model } } } : {}),
      }, cryptoCodec);
      return { ...res, state: getPublicAppState() };
    }
    return res;
  });

  ipcMain.handle('cli:detect', async () => {
    const userDataDir = app.getPath('userData');
    const current = configStore.loadRawConfig(getConfigPath());
    const [cliTools, localSvc] = await Promise.all([
      cliBridge.detectCliToolsAsync(),
      modelHub.detectLocalServices({ userDataDir, localDetection: current.localDetection }),
    ]);
    syncAcpRuntimesIntoConfig(getConfigPath(), localSvc.acpRuntimes);
    return cliTools;
  });

  ipcMain.handle('cli:login', (_event, { cliId } = {}) => cliBridge.launchCliLogin(cliId, { shell }));
}

module.exports = { registerMediaIpc };
