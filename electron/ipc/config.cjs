'use strict';
/**
 * 主进程 IPC 通道域：config（配置持久化、U202 产物目录切换、U604 FFmpeg 检测与选择、文件选择白名单登记）
 */
const fileExport = require('../services/file-export.cjs');
const ttsEngine = require('../services/tts-engine.cjs');
const { verifyLocalMedia } = require('../services/local-media-delivery.cjs');

function registerConfigIpc(ctx) {
  const {
    app,
    ipcMain,
    dialog,
    shell,
    path,
    fs,
    gift,
    configStore,
    modelHub,
    usageLedger,
    ffmpegFinder,
    ffmpegInstaller,
    outputPaths,
    mediaAllowlist,
    allowMediaRoot,
    syncBaseMediaRoots,
    getMainWindow,
    getConfigPath,
    getUserWorkflowsDir,
    getOutputBaseDir,
    getDefaultOutputBaseDir,
    getFfmpegInfo,
    applyThemeOverlay,
    getFeishuConfig,
    cryptoCodec,
    getPublicAppState,
  } = ctx;

  ipcMain.handle('app:getState', () => getPublicAppState());

  ipcMain.handle('app:pickDir', async (_event, title = '选择文件夹') => {
    const res = await dialog.showOpenDialog(getMainWindow(), {
      title,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true, path: '' };
    if (allowMediaRoot) allowMediaRoot(res.filePaths[0]);
    return { canceled: false, path: res.filePaths[0] };
  });

  // U202：选择新的产物保存目录（不自动迁移旧产物，仅记录旧目录方便查看）
  ipcMain.handle('dialog:pickOutputDir', async () => {
    const previousDir = getOutputBaseDir();
    const res = await dialog.showOpenDialog(getMainWindow(), {
      title: '选择造物产物保存目录（视频 / 图片 / 字幕 / 批量清单）',
      defaultPath: previousDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true, path: '' };
    const picked = path.resolve(res.filePaths[0]);
    if (!outputPaths.isWritableDir(picked)) {
      return { canceled: false, ok: false, error: '所选目录不可写或无权限创建，请换一个本机磁盘目录。' };
    }
    const userDataDir = app.getPath('userData');
    const prefs = outputPaths.loadStoragePrefs(userDataDir);
    const nextLegacy = Array.from(new Set([
      ...(prefs.legacyOutputBaseDirs || []),
      previousDir,
      getDefaultOutputBaseDir(),
    ].filter((d) => d && path.resolve(d) !== picked)));
    outputPaths.saveStoragePrefs(userDataDir, {
      outputBaseDir: picked,
      legacyOutputBaseDirs: nextLegacy,
    });
    if (allowMediaRoot) allowMediaRoot(picked);
    if (syncBaseMediaRoots) syncBaseMediaRoots();
    return {
      canceled: false,
      ok: true,
      path: picked,
      previousDir,
      note: '修改后旧产物仍保留在原位置，不会自动迁移。',
      state: getPublicAppState(),
    };
  });

  ipcMain.handle('config:resetOutputDir', () => {
    const previousDir = getOutputBaseDir();
    const defaultDir = getDefaultOutputBaseDir();
    const userDataDir = app.getPath('userData');
    const prefs = outputPaths.loadStoragePrefs(userDataDir);
    const nextLegacy = Array.from(new Set([
      ...(prefs.legacyOutputBaseDirs || []),
      previousDir,
    ].filter((d) => d && path.resolve(d) !== path.resolve(defaultDir))));
    outputPaths.saveStoragePrefs(userDataDir, {
      outputBaseDir: '',
      legacyOutputBaseDirs: nextLegacy,
    });
    if (syncBaseMediaRoots) syncBaseMediaRoots();
    return {
      ok: true,
      path: getOutputBaseDir(),
      previousDir,
      note: '已恢复默认产物目录；旧位置已有产物保留不变。',
      state: getPublicAppState(),
    };
  });

  ipcMain.handle('config:openLegacyOutputDir', async (_event, { dir = '' } = {}) => {
    const userDataDir = app.getPath('userData');
    const prefs = outputPaths.loadStoragePrefs(userDataDir);
    const candidates = [
      String(dir || '').trim(),
      ...(prefs.legacyOutputBaseDirs || []).slice().reverse(),
      getDefaultOutputBaseDir(),
      getOutputBaseDir(),
    ].filter(Boolean);
    const target = candidates.find((p) => fs.existsSync(p)) || getDefaultOutputBaseDir();
    fs.mkdirSync(target, { recursive: true });
    await shell.openPath(target);
    return { ok: true, dir: target };
  });

  ipcMain.handle('feishu:saveConfig', (_event, payload = {}) => {
    configStore.saveConfigPatch(getConfigPath(), { feishu: payload }, cryptoCodec);
    return getPublicAppState();
  });

  ipcMain.handle('feishu:testConnection', async (_event, payload = {}) => {
    const saved = getFeishuConfig();
    const appId = String(payload.appId || saved.appId || '').trim();
    const appSecret = String(payload.appSecret || saved.appSecret || '').trim();
    if (!appId || !appSecret) {
      return { ok: false, error: '请先填写飞书 App ID 与 App Secret' };
    }
    try {
      const res = await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
        signal: AbortSignal.timeout(12000),
      });
      const json = await res.json().catch(() => ({}));
      if (!json.tenant_access_token) {
        return { ok: false, error: json.msg || `HTTP ${res.status}` };
      }
      return {
        ok: true,
        expire: Number(json.expire) || 7200,
        message: '飞书自建应用凭证连通成功（已真实换取 tenant_access_token）',
      };
    } catch (err) {
      return { ok: false, error: err?.message || '网络请求失败' };
    }
  });

  ipcMain.handle('app:openDataDir', () => {
    const dir = app.getPath('userData');
    shell.openPath(dir);
    return { ok: true, dir };
  });

  ipcMain.handle('config:resetUiPrefs', () => {
    configStore.resetUiPrefs(getConfigPath());
    return getPublicAppState();
  });

  ipcMain.handle('theme:setOverlay', (_event, payload = {}) => applyThemeOverlay(payload));

  ipcMain.handle('dialog:pickAnyFiles', async (_event, { mode = 'files' } = {}) => {
    const isFolder = mode === 'folder';
    const res = await dialog.showOpenDialog(getMainWindow(), {
      title: isFolder ? '选择项目素材或剧本文档文件夹' : '挂载文件（图片 / 视频 / Word / PPT / Excel / PDF / MD / CSV）',
      properties: isFolder ? ['openDirectory'] : ['openFile', 'multiSelections'],
      ...(isFolder ? {} : {
        filters: [
          { name: '全模态创作素材（文档 / 图片 / 视频 / 音频）', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'mov', 'webm', 'mkv', 'mp3', 'wav', 'docx', 'pptx', 'xlsx', 'pdf', 'md', 'csv', 'json', 'txt', 'srt', 'vtt'] },
          { name: '图片与视觉稿', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] },
          { name: '视频与音频素材', extensions: ['mp4', 'mov', 'webm', 'mkv', 'avi', 'mp3', 'wav'] },
          { name: '文档与数据表', extensions: ['docx', 'pptx', 'xlsx', 'pdf', 'md', 'csv', 'tsv', 'json', 'txt'] },
          { name: '全部文件', extensions: ['*'] },
        ],
      }),
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true, paths: [] };
    if (allowMediaRoot) {
      for (const p of res.filePaths) allowMediaRoot(p);
    }
    return {
      canceled: false,
      mode,
      paths: res.filePaths,
    };
  });

  ipcMain.handle('app:openExternal', async (_event, url) => {
    const clean = String(url || '').trim();
    if (/^https?:\/\//i.test(clean)) {
      await shell.openExternal(clean);
      return true;
    }
    return false;
  });

  ipcMain.handle('app:openFile', async (_event, filePath) => {
    const clean = String(filePath || '').trim();
    // 界面层传来的路径不可信：只接受绝对路径，可执行文件与脚本一律不打开（确实要看可以用「在文件夹中显示」）
    const isExecutable = /\.(exe|com|scr|pif|msi|msp|bat|cmd|ps1|py|pyw|vbs|vbe|js|jse|wsf|wsh|hta|lnk|url|reg|cpl|jar|dll)$/i.test(clean);
    if (!path.isAbsolute(clean) || isExecutable || !fs.existsSync(clean)) return false;
    await shell.openPath(clean);
    return true;
  });

  ipcMain.handle('app:openLocalMedia', async (_event, filePath) => {
    try {
      syncBaseMediaRoots?.();
      const media = await verifyLocalMedia(filePath, { allowlist: mediaAllowlist, ffmpegInfo: getFfmpegInfo?.() || {} });
      const error = await shell.openPath(media.filePath);
      if (error) return { ok: false, code: 'MEDIA_OPEN_FAILED', error: '系统未能打开媒体文件，请检查是否已安装并设置默认播放程序，然后重试。' };
      return { ok: true };
    } catch (err) {
      return { ok: false, code: err.code || 'MEDIA_OPEN_FAILED', error: err.message || '媒体无法打开，请重新选择已有文件。' };
    }
  });

  ipcMain.handle('app:showInFolder', (_event, filePath) => {
    const clean = String(filePath || '').trim();
    if (clean && !outputPaths.isUncNetworkPath(clean) && fs.existsSync(clean)) {
      shell.showItemInFolder(clean);
      return true;
    }
    return false;
  });

  ipcMain.handle('app:saveFileAs', async (_event, payload = {}) => (
    fileExport.exportLocalOrTextFile({
      payload,
      dialog,
      app,
      getMainWindow,
      mediaAllowlist,
      syncBaseMediaRoots,
    })
  ));

  ipcMain.handle('app:openWorkflowsDir', async () => {
    const cfg = configStore.loadRawConfig(getConfigPath());
    const target = cfg.customWorkflowDir && fs.existsSync(cfg.customWorkflowDir)
      ? cfg.customWorkflowDir
      : getUserWorkflowsDir();
    await shell.openPath(target);
    return target;
  });

  async function pickAndSaveFfmpegPath() {
    const res = await dialog.showOpenDialog(getMainWindow(), {
      title: '选择本机 ffmpeg.exe 可执行文件',
      filters: [{ name: 'FFmpeg 可执行文件', extensions: process.platform === 'win32' ? ['exe'] : ['*'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true, ok: false };
    const picked = path.resolve(res.filePaths[0]);
    if (!fs.existsSync(picked) || !fs.statSync(picked).isFile()) {
      return { canceled: false, ok: false, error: '所选 FFmpeg 文件不存在，请重新选择。' };
    }
    if (ffmpegFinder && typeof ffmpegFinder.checkBinary === 'function') {
      const check = ffmpegFinder.checkBinary(picked);
      if (!check || !check.ok) {
        return {
          canceled: false,
          ok: false,
          path: picked,
          error: '所选文件无法正常执行 ffmpeg -version，请确认选择的是有效的 ffmpeg.exe。',
        };
      }
    }
    configStore.saveConfigPatch(getConfigPath(), { ffmpegPath: picked }, cryptoCodec);
    ffmpegFinder?.clearFfmpegDetectCache?.();
    const ffInfo = getFfmpegInfo();
    return { canceled: false, ok: Boolean(ffInfo?.ok), path: picked, ffmpeg: ffInfo, state: getPublicAppState() };
  }

  ipcMain.handle('app:pickFfmpeg', pickAndSaveFfmpegPath);
  ipcMain.handle('config:pickFfmpegPath', pickAndSaveFfmpegPath);

  ipcMain.handle('config:getFfmpegStatus', () => {
    const userDataDir = app.getPath('userData');
    const recommendedDir = path.join(userDataDir, 'bin');
    const recommendedPath = path.join(recommendedDir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
    const info = getFfmpegInfo();
    return {
      ...info,
      recommendedDir,
      recommendedPath,
      installState: ffmpegInstaller?.getStatus?.() || null,
      guide: `造物安装包不内置 FFmpeg 以控制体积。你可以直接点击「一键下载并校验官方 FFmpeg」安装到应用私有目录：${recommendedPath}，或点击「选择 ffmpeg.exe」手动指定已有路径。`,
    };
  });

  ipcMain.handle('config:getFfmpegInstallState', () => {
    const info = getFfmpegInfo();
    const base = ffmpegInstaller?.getStatus?.() || {
      phase: 'idle',
      supported: false,
      percent: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      sources: [],
      installDir: path.join(app.getPath('userData'), 'bin'),
    };
    return { ...base, ffmpeg: info };
  });

  ipcMain.handle('config:installFfmpeg', async (_event, payload = {}) => {
    if (!ffmpegInstaller || typeof ffmpegInstaller.startInstall !== 'function') {
      return {
        ok: false,
        cancelled: false,
        error: '当前运行环境未初始化 FFmpeg 安装服务',
        errorCode: 'INSTALLER_UNAVAILABLE',
        ffmpeg: getFfmpegInfo(),
        state: getPublicAppState(),
      };
    }
    const res = await ffmpegInstaller.startInstall(payload && typeof payload === 'object' ? payload : {});
    if (res?.ok) {
      ffmpegFinder?.clearFfmpegDetectCache?.();
    }
    const ffInfo = getFfmpegInfo();
    return {
      ...res,
      ffmpeg: ffInfo,
      state: getPublicAppState(),
    };
  });

  ipcMain.handle('config:cancelFfmpegInstall', () => {
    if (!ffmpegInstaller || typeof ffmpegInstaller.cancelInstall !== 'function') {
      return { ok: true, cancelled: false };
    }
    return ffmpegInstaller.cancelInstall();
  });

  ipcMain.handle('config:redetectFfmpeg', () => {
    ffmpegFinder?.clearFfmpegDetectCache?.();
    const ffInfo = getFfmpegInfo();
    return {
      ok: Boolean(ffInfo?.ok),
      ffmpeg: ffInfo,
      state: getPublicAppState(),
    };
  });

  ipcMain.handle('config:saveProvider', (_event, payload = {}) => {    const explicitPid = String(payload.providerId || payload.id || '').trim();
    configStore.saveConfigPatch(getConfigPath(), {
      provider: {
        ...(explicitPid ? { id: explicitPid } : {}),
        ...(typeof payload.type === 'string' ? { type: payload.type } : {}),
        ...(typeof payload.name === 'string' ? { name: payload.name } : {}),
        baseUrl: typeof payload.baseUrl === 'string' ? payload.baseUrl : undefined,
        apiProtocol: typeof payload.apiProtocol === 'string' ? payload.apiProtocol : undefined,
        ...(typeof payload.ttsProtocol === 'string' ? { ttsProtocol: payload.ttsProtocol } : {}),
        ...(typeof payload.ttsEndpoint === 'string' ? { ttsEndpoint: payload.ttsEndpoint } : {}),
        ...(typeof payload.ttsVoiceId === 'string' ? { ttsVoiceId: payload.ttsVoiceId } : {}),
        ...(typeof payload.ttsModelId === 'string' ? { ttsModelId: payload.ttsModelId } : {}),
        ...(typeof payload.ttsEmotion === 'string' ? { ttsEmotion: payload.ttsEmotion } : {}),
        customChatPath: typeof payload.customChatPath === 'string' ? payload.customChatPath : undefined,
        customHeaders: typeof payload.customHeaders === 'string' ? payload.customHeaders : undefined,
        apiKey: typeof payload.apiKey === 'string' ? payload.apiKey : undefined,
        clearKey: Boolean(payload.clearKey),
        ...(payload.addManualModel ? { addManualModel: payload.addManualModel } : {}),
        ...(payload.removeManualModel !== undefined ? { removeManualModel: payload.removeManualModel } : {}),
      },
      slots: payload.slots,
      customWorkflowDir: typeof payload.customWorkflowDir === 'string' ? payload.customWorkflowDir : undefined,
      ffmpegPath: typeof payload.ffmpegPath === 'string' ? payload.ffmpegPath : undefined,
    }, cryptoCodec);
    return getPublicAppState();
  });

  ipcMain.handle('tts:preview', async (_event, payload = {}) => {
    const text = String(payload.text || '你好，我是造物角色音色试听。').trim();
    if (!text) return { ok: false, error: '试听文本不能为空' };
    const cfgPath = getConfigPath();
    const userDataDir = app.getPath('userData');
    const rt = configStore.resolveProviderRuntimeConfig(cfgPath, {
      slot: 'tts',
      providerId: String(payload.providerId || '').trim(),
      codec: cryptoCodec,
      userDataDir,
    });
    const providerConfig = {
      ...rt,
      ttsModel: String(payload.modelId || rt.modelId || rt.ttsModelId || '').trim(),
      ttsVoiceId: String(payload.voiceId || rt.ttsVoiceId || '').trim(),
      defaultVoiceId: String(payload.voiceId || rt.defaultVoiceId || '').trim(),
      ttsSpeed: payload.speed !== undefined ? Number(payload.speed) : rt.speed,
      ttsProtocol: String(payload.ttsProtocol || rt.ttsProtocol || '').trim(),
      ttsEmotion: String(payload.emotion || rt.ttsEmotion || '').trim(),
      // 设置页“未保存即试听”：表单当前值优先于磁盘旧配置。
      baseUrl: String(payload.baseUrl || rt.baseUrl || '').trim(),
      apiKey: String(payload.apiKey || rt.apiKey || '').trim(),
      ttsEndpoint: String(payload.ttsEndpoint || rt.ttsEndpoint || '').trim(),
      ttsCustomHeaders: payload.customHeaders !== undefined ? payload.customHeaders : (rt.customHeaders || ''),
    };
    const ff = getFfmpegInfo();
    const outDir = path.join(getOutputBaseDir(), 'tts-preview');
    if (allowMediaRoot) allowMediaRoot(outDir);
    const res = await ttsEngine.synthesizeShotAudio({
      shot: {
        shotNo: 1,
        narration: text,
        voice: providerConfig.ttsVoiceId || providerConfig.defaultVoiceId,
        emotion: providerConfig.ttsEmotion,
        durationSec: 3,
      },
      index: 0,
      outDir,
      providerConfig,
      ffmpegPath: ff?.ffmpegPath || '',
      ffprobePath: ff?.ffprobePath || '',
    });
    return { ok: true, ...res };
  });

  ipcMain.handle('config:saveSlots', (_event, slots = {}) => {
    configStore.saveConfigPatch(getConfigPath(), { slots }, cryptoCodec);
    return getPublicAppState();
  });

  ipcMain.handle('providers:saveSlotBindings', (_event, payload = {}) => {
    const slotBindings = payload?.slotBindings && typeof payload.slotBindings === 'object'
      ? payload.slotBindings
      : payload;
    configStore.saveConfigPatch(getConfigPath(), { slotBindings }, cryptoCodec);
    return { ok: true, state: getPublicAppState() };
  });

  ipcMain.handle('providers:saveLocalDetection', async (_event, payload = {}) => {
    const cfgPath = getConfigPath();
    const { detectNow, ...localDetectionPatch } = payload && typeof payload === 'object' ? payload : {};
    configStore.saveConfigPatch(cfgPath, { localDetection: localDetectionPatch }, cryptoCodec);
    let detected = null;
    if (detectNow && modelHub && typeof modelHub.detectLocalServices === 'function') {
      const cfg = configStore.loadRawConfig(cfgPath);
      detected = await modelHub.detectLocalServices({
        userDataDir: app.getPath('userData'),
        localDetection: cfg.localDetection,
      });
    }
    const state = getPublicAppState();
    return { ok: true, localDetection: state.localDetection, detected, state };
  });

  ipcMain.handle('usage:getSummary', (_event, payload = {}) => {
    const providerId = typeof payload === 'string' ? payload : String(payload?.providerId || '');
    return usageLedger.getUsageSummary(app.getPath('userData'), { providerId });
  });

  ipcMain.handle('config:saveUiPrefs', (_event, uiPrefsPatch = {}) => {
    configStore.saveConfigPatch(getConfigPath(), { uiPrefs: uiPrefsPatch }, cryptoCodec);
    return getPublicAppState();
  });

  ipcMain.handle('config:saveTeamCollab', (_event, collabPatch = {}) => {
    configStore.saveConfigPatch(getConfigPath(), { teamCollab: collabPatch }, cryptoCodec);
    return getPublicAppState();
  });

  ipcMain.handle('gift:verify', (_event, codeInput) => {
    const res = gift.verify(codeInput);
    if (res.ok) {
      configStore.saveConfigPatch(getConfigPath(), {
        giftCode: { verified: true, code: res.code, verifiedAt: new Date().toISOString() },
      }, cryptoCodec);
    }
    return { ...res, state: getPublicAppState() };
  });

  ipcMain.handle('gift:clear', () => {
    configStore.saveConfigPatch(getConfigPath(), {
      giftCode: { verified: false, code: '', verifiedAt: '' },
    }, cryptoCodec);
    return getPublicAppState();
  });
}

module.exports = { registerConfigIpc };
