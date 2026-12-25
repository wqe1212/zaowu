'use strict';
// 工单 47 启动段剖析：仅当 ZAOWU_STARTUP_TRACE=1 时向主进程 stdout 打印阶段时间戳，平时零输出、零额外开销。
const __zwStartupTraceOn = process.env.ZAOWU_STARTUP_TRACE === '1';
const __zwStartupTrace = (name, extra) => {
  if (!__zwStartupTraceOn) return;
  try {
    console.log('[zw-startup] ' + JSON.stringify({ name, at: Date.now(), uptimeMs: Math.round(process.uptime() * 1000), ...(extra || {}) }));
  } catch { /* ignore */ }
};
__zwStartupTrace('main-entry');
/**
 * Electron 主进程入口：安全协议、离屏电影分镜帧渲染、密钥加解密与全链路 IPC 调度。
 */
const { app, BrowserWindow, ipcMain, safeStorage, shell, dialog, protocol, net, clipboard, session, nativeTheme } = require('electron');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { toSizedPng, renderHtmlToPngWithWindow, captureHtmlAnimationFrames, registerLocalAssetProtocol } = require('./services/html-renderer.cjs');
const { buildSplashHtml } = require('./splash-html.cjs');
const { createSplashFailureRelay } = require('./splash-failure-relay.cjs');

const gift = require('../shared/giftcode.cjs');
const schema = require('../shared/sop-schema.cjs');
const { topoSortNodes, sliceSubgraphFrom } = require('../shared/template-engine.cjs');
const configStore = require('./services/config-store.cjs');
const modelHub = require('./services/model-hub.cjs');
const acpRegistry = require('./services/acp-registry.cjs');
const acpClient = require('./services/acp-client.cjs');
const modelCapabilities = require('./services/model-capabilities.cjs');
const quotaProbe = require('./services/quota-probe.cjs');
const usageLedger = require('./services/usage-ledger.cjs');
const cliBridge = require('./services/cli-subscription-bridge.cjs');
const sopRepo = require('./services/sop-repo.cjs');
const workflowRunner = require('./services/workflow-runner.cjs');
const ffmpegFinder = require('./services/ffmpeg-finder.cjs');
const infiniteBoardRepo = require('./services/infinite-board-repo.cjs');
const infiniteRunner = require('./services/infinite-runner.cjs');
const architectDirector = require('./services/architect-director.cjs');
const contextIngest = require('./services/context-ingest.cjs');
const textCreativeEngine = require('./services/text-creative-engine.cjs');
const extensionHost = require('./services/extension-host.cjs');
const sopMarketplace = require('./services/sop-marketplace.cjs');
const sessionStore = require('./services/session-store.cjs');
const projectStore = require('./services/project-store.cjs');
const { createRunHistoryStore } = require('./services/run-history-store.cjs');
const { createCommandBus } = require('./services/command-bus.cjs');
const { createM2CommandHandlers } = require('./services/command-handlers.cjs');
const { createAgentOrchestrator, getAgentToolsCatalog } = require('./services/agent-orchestrator.cjs');
const { createIpcStreamCoalescer } = require('./services/ipc-stream-coalescer.cjs');
const { createLanHostManager, discoverLanRooms } = require('./services/collab-host.cjs');
const { createCollabClient } = require('./services/collab-client.cjs');
const outputPaths = require('./services/output-paths.cjs');
const { createLocalTranslatorEngine } = require('./services/local-translator-engine.cjs');
const { createFfmpegInstaller } = require('./services/ffmpeg-installer.cjs');
const { createBatchManager } = require('./services/batch-runner.cjs');
const { registerExtIpc } = require('./ipc/ext.cjs');
const { registerSessionsIpc } = require('./ipc/sessions.cjs');
const { registerConfigIpc } = require('./ipc/config.cjs');
const { registerSopIpc } = require('./ipc/sop.cjs');
const { registerInfiniteIpc } = require('./ipc/infinite.cjs');
const { registerDualLoopIpc } = require('./ipc/dual-loop.cjs');
const { registerCollabIpc } = require('./ipc/collab.cjs');
const { registerRunIpc } = require('./ipc/run.cjs');
const { registerMediaIpc } = require('./ipc/media.cjs');
const { registerOnboardingIpc } = require('./services/onboarding.cjs');
const { createUpdateService } = require('./services/updater.cjs');
const netGuard = require('./services/net-guard.cjs');
const { createDesignStudioService } = require('./services/design-studio-service.cjs');
const { registerDesignIpc } = require('./ipc/design.cjs');
const { createSkillRegistry } = require('./services/skill-registry.cjs');
const { createDirectorPrevisService } = require('./services/director-previs-service.cjs');
const { createExternalHandoffService } = require('./services/external-handoff-service.cjs');
const { registerHandoffIpc } = require('./ipc/handoff.cjs');
const { createSqliteStore } = require('./services/sqlite-store.cjs');
const { startZaowuDaemon, stopZaowuDaemon, getDaemonStatus } = require('./services/zaowu-daemon.cjs');
const { runVisualQaCheck } = require('./services/vlm-qa-service.cjs');
const { exportJianyingDraft, exportFcpxml } = require('./services/nle-exporter.cjs');
__zwStartupTrace('main-requires-done', { rssMb: Math.round(process.memoryUsage().rss / 1048576) });

// U203 便携模式：必须在任何 app.getPath('userData') 与单实例锁之前重定向用户数据目录
if (process.env.PORTABLE_EXECUTABLE_DIR) {
  app.setPath('userData', path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'ZaoWuData'));
}
const customDataArg = process.argv.find((a) => a.startsWith('--user-data-dir='));
if (customDataArg) {
  const dir = path.resolve(customDataArg.slice('--user-data-dir='.length));
  app.setPath('userData', dir);
}

const activeRuns = new Map();
const agentStreamCoalescer = createIpcStreamCoalescer((ev) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('agent:event', ev);
  }
});
const batchManager = createBatchManager();
let updateService = null;
const mediaAllowlist = outputPaths.createMediaAllowlist();
const ALLOWED_MEDIA_EXT = /\.(mp4|webm|mov|png|jpe?g|webp|wav|mp3|vtt|srt|glb|gltf|obj|fbx)$/i;
const ALLOWED_ARTIFACT_SAVE_EXT = new Set(['.md', '.txt', '.json', '.html', '.vtt', '.srt', '.csv']);
const ALLOWED_MAIN_PERMISSIONS = new Set([
  'clipboard-read',
  'clipboard-sanitized-write',
  'media',
  'fullscreen',
]);

const lanHost = createLanHostManager({
  getUserDataDir: () => app.getPath('userData'),
});
const collabClient = createCollabClient({
  onEvent: (ev) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('collab:event', ev);
    }
  },
});

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'zaowu-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
  {
    scheme: 'zaowu-asset',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
  {
    scheme: 'zaowu-design',
    privileges: { standard: true, secure: true },
  },
]);

let mainWindow = null;
let localTranslatorEngine = null;
let ffmpegInstaller = null;
let sqliteStore = null;
let daemonInstance = null;
let externalHandoffService = null;
let latestCommandBus = null;

// 同一份用户数据目录只允许开一个实例：两个实例同时写配置与会话文件会互相覆盖。
// 这段必须放在上面处理 --user-data-dir 之后，这样指定了不同数据目录的实例（开发调试、自动化验收）仍然可以并行。
const hasInstanceLock = app.requestSingleInstanceLock();
if (!hasInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
}

function getConfigPath() {
  return path.join(app.getPath('userData'), 'zaowu-config.json');
}

function getUserWorkflowsDir() {
  return path.join(app.getPath('userData'), 'workflows');
}

function getDefaultOutputBaseDir() {
  return path.join(app.getPath('userData'), 'outputs');
}

function getOutputBaseDir() {
  const userDataDir = app.getPath('userData');
  const storagePrefs = outputPaths.loadStoragePrefs(userDataDir);
  return outputPaths.getOutputBaseDir({
    config: storagePrefs,
    defaultBaseDir: getDefaultOutputBaseDir(),
  });
}

function allowMediaRoot(dirOrFile) {
  return mediaAllowlist.allowMediaRoot(dirOrFile);
}

function allowMediaPathsFromObject(obj) {
  return mediaAllowlist.allowMediaPathsFromObject(obj);
}

function syncBaseMediaRoots() {
  try {
    const userDataDir = app.getPath('userData');
    mediaAllowlist.allowMediaRoot(userDataDir);
    mediaAllowlist.allowMediaRoot(getDefaultOutputBaseDir());
    mediaAllowlist.allowMediaRoot(getOutputBaseDir());
    mediaAllowlist.allowMediaRoot(getInfiniteBoardsDir());
    mediaAllowlist.allowMediaRoot(getSeedWorkflowsDir());
    const storagePrefs = outputPaths.loadStoragePrefs(userDataDir);
    for (const oldDir of storagePrefs.legacyOutputBaseDirs || []) {
      mediaAllowlist.allowMediaRoot(oldDir);
    }
  } catch {
    // 忽略启动早期目录同步异常
  }
}

function getInfiniteBoardsDir() {
  return path.join(app.getPath('userData'), 'infinite-boards');
}

function getExtensionsDir() {
  return path.join(app.getPath('userData'), 'extensions');
}

function getSessionsDir() {
  return path.join(app.getPath('userData'), 'sessions');
}

function getProjectsDir() {
  return path.join(app.getPath('userData'), 'projects');
}

function getRunsDir() {
  return path.join(app.getPath('userData'), 'runs');
}

function isPathInsideDir(baseDir, targetPath) {
  if (!baseDir || !targetPath) return false;
  const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
  return rel !== '' ? !rel.startsWith('..') && !path.isAbsolute(rel) : true;
}

function resolvePathWithExistingAncestor(targetPath) {
  const resolved = path.resolve(targetPath);
  const parts = [];
  let cur = resolved;
  while (cur && !fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    parts.unshift(path.basename(cur));
    cur = parent;
  }
  try {
    const realBase = fs.existsSync(cur) ? fs.realpathSync(cur) : cur;
    return parts.length > 0 ? path.join(realBase, ...parts) : realBase;
  } catch {
    return resolved;
  }
}

function resolveRealDir(dirPath) {
  const resolved = path.resolve(dirPath);
  try {
    if (fs.existsSync(resolved)) return fs.realpathSync(resolved);
  } catch {}
  return resolvePathWithExistingAncestor(resolved);
}

function inferStyleImageLabel(fileName = '') {
  const base = path.basename(String(fileName || ''), path.extname(String(fileName || '')));
  if (/style_A/i.test(base)) return '方案 A · 深色科技胶片';
  if (/style_B/i.test(base)) return '方案 B · 极简工程蓝图';
  if (/style_C/i.test(base)) return '方案 C · 暖色手作质感';
  return base || '视觉样张';
}

function enrichMessageArtifacts(msg, outputBaseDir) {
  if (!msg || msg.role !== 'assistant') return msg;
  const dirsToScan = new Set();
  const addDirFromPath = (p) => {
    if (!p || typeof p !== 'string') return;
    const norm = p.replace(/\//g, path.sep);
    const m = /(.*[\\/]agent-[^\\/]+)(?:[\\/]|$)/i.exec(norm);
    if (m && fs.existsSync(m[1])) {
      dirsToScan.add(path.resolve(m[1]));
      return;
    }
    const dir = path.dirname(norm);
    if (/agent-/i.test(path.basename(dir)) && fs.existsSync(dir)) {
      dirsToScan.add(path.resolve(dir));
    }
  };

  if (msg.mediaArtifact?.pngPath) addDirFromPath(msg.mediaArtifact.pngPath);
  if (Array.isArray(msg.mediaArtifact?.images)) {
    msg.mediaArtifact.images.forEach((im) => addDirFromPath(im?.path));
  }
  if (Array.isArray(msg.mediaArtifact?.files)) {
    msg.mediaArtifact.files.forEach((f) => addDirFromPath(f?.filePath));
  }
  if (Array.isArray(msg.toolSteps)) {
    msg.toolSteps.forEach((st) => {
      addDirFromPath(st?.summary);
      addDirFromPath(st?.thoughtSummary);
    });
  }

  if (dirsToScan.size === 0) return msg;

  const imagesMap = new Map();
  const filesMap = new Map();

  if (Array.isArray(msg.mediaArtifact?.images)) {
    for (const im of msg.mediaArtifact.images) {
      if (im?.path && fs.existsSync(im.path)) imagesMap.set(path.resolve(im.path), im);
    }
  }
  if (Array.isArray(msg.mediaArtifact?.files)) {
    for (const f of msg.mediaArtifact.files) {
      if (f?.filePath && fs.existsSync(f.filePath)) filesMap.set(path.resolve(f.filePath), f);
    }
  }

  for (const dir of dirsToScan) {
    if (outputBaseDir && !isPathInsideDir(outputBaseDir, dir)) continue;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        if (ent.isFile() && /\.(png|jpe?g|webp)$/i.test(ent.name)) {
          if (!imagesMap.has(full)) {
            imagesMap.set(full, {
              path: full,
              fileName: ent.name,
              label: inferStyleImageLabel(ent.name),
            });
          }
        } else if (ent.isFile() && /\.(md|txt|json|vtt|srt|csv)$/i.test(ent.name)) {
          if (!filesMap.has(full)) {
            filesMap.set(full, {
              filePath: full,
              fileName: ent.name,
              relPath: ent.name,
              ext: path.extname(ent.name).toLowerCase(),
              sizeBytes: fs.statSync(full).size,
            });
          }
        } else if (ent.isDirectory() && /^(deliverables|docs|scripts|outputs)$/i.test(ent.name)) {
          const subEntries = fs.readdirSync(full, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
          for (const sub of subEntries) {
            if (!sub.isFile() || !/\.(md|txt|json|html|vtt|srt|csv)$/i.test(sub.name)) continue;
            const subFull = path.join(full, sub.name);
            if (!filesMap.has(subFull)) {
              filesMap.set(subFull, {
                filePath: subFull,
                fileName: sub.name,
                relPath: `${ent.name}/${sub.name}`,
                ext: path.extname(sub.name).toLowerCase(),
                sizeBytes: fs.statSync(subFull).size,
              });
            }
          }
        }
      }
    } catch {
      // 忽略单目录扫描异常
    }
  }

  const images = Array.from(imagesMap.values());
  const files = Array.from(filesMap.values());
  if (images.length === 0 && files.length === 0) return msg;

  return {
    ...msg,
    mediaArtifact: {
      ...(msg.mediaArtifact || {}),
      ...(images.length > 0 ? { pngPath: msg.mediaArtifact?.pngPath || images[0].path, images } : {}),
      ...(files.length > 0 ? { files } : {}),
    },
  };
}

function enrichSessionPayload(payload, outputBaseDir) {
  if (!payload || !Array.isArray(payload.messages)) return payload;
  return {
    ...payload,
    messages: payload.messages.map((m) => enrichMessageArtifacts(m, outputBaseDir)),
  };
}

let projectsBootstrapped = false;
function ensureProjectsBootstrapped() {
  if (projectsBootstrapped) return;
  projectsBootstrapped = true;
  try {
    projectStore.ensureMigrated({
      projectsDir: getProjectsDir(),
      sessionsDir: getSessionsDir(),
      boardsDir: getInfiniteBoardsDir(),
    });
  } catch {
    // 忽略初次启动前的目录检测异常
  }
}

function applyThemeOverlay(payload = {}, win = mainWindow) {
  const isDark = Boolean(payload?.dark || payload?.theme === 'dark');
  const overlay = {
    color: isDark ? '#0E0F11' : '#F6F6F4',
    symbolColor: isDark ? '#EDEDEF' : '#18181B',
    height: 44,
  };
  try {
    if (win && !win.isDestroyed()) {
      if (typeof win.setBackgroundColor === 'function') {
        win.setBackgroundColor(overlay.color);
      }
      if (typeof win.setTitleBarOverlay === 'function') {
        win.setTitleBarOverlay(overlay);
      }
    }
  } catch {}
  return { ok: true, isDark, overlay };
}

function getFeishuConfig() {
  const cfgPath = getConfigPath();
  const cfg = configStore.loadRawConfig(cfgPath);
  return {
    appId: cfg.feishu?.appId || '',
    appSecret: configStore.resolveFeishuSecret(cfgPath, '', cryptoCodec),
  };
}

function getSeedWorkflowsDir() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'workflows');
  }
  return path.resolve(__dirname, '../workflows');
}

const cryptoCodec = {
  isAvailable: () => {
    try { return safeStorage.isEncryptionAvailable(); } catch { return false; }
  },
  encrypt: (plain) => {
    if (!safeStorage.isEncryptionAvailable()) {
      const err = new Error('系统密钥环不可用：请在图形桌面会话中运行造物；Linux 请安装并解锁 gnome-keyring / libsecret 后重启。为安全起见，Key 不会以明文写入磁盘。');
      err.code = 'KEYRING_UNAVAILABLE';
      throw err;
    }
    return safeStorage.encryptString(plain).toString('base64');
  },
  decrypt: (cipherB64) => {
    if (!safeStorage.isEncryptionAvailable()) {
      const err = new Error('系统密钥环不可用，无法解密已保存的 Key。请先恢复系统密钥环后重启造物。');
      err.code = 'KEYRING_UNAVAILABLE';
      throw err;
    }
    return safeStorage.decryptString(Buffer.from(cipherB64, 'base64'));
  },
};

function getFfmpegInfo() {
  const cfg = configStore.loadRawConfig(getConfigPath());
  try {
    if (!process.env.ZAOWU_USER_DATA_DIR) {
      process.env.ZAOWU_USER_DATA_DIR = app.getPath('userData');
    }
  } catch {}
  return ffmpegFinder.detectFfmpeg(cfg.ffmpegPath || '');
}

function getRuntimeProvider() {
  const cfgPath = getConfigPath();
  const userDataDir = app.getPath('userData');
  const llmRt = configStore.resolveProviderRuntimeConfig(cfgPath, { slot: 'llm', codec: cryptoCodec, userDataDir });
  const fbRt = configStore.resolveProviderRuntimeConfig(cfgPath, { slot: 'fallbackLlm', codec: cryptoCodec, userDataDir });
  const imgRt = configStore.resolveProviderRuntimeConfig(cfgPath, { slot: 'image', codec: cryptoCodec, userDataDir });
  const vidRt = configStore.resolveProviderRuntimeConfig(cfgPath, { slot: 'video', codec: cryptoCodec, userDataDir });
  const ttsRt = configStore.resolveProviderRuntimeConfig(cfgPath, { slot: 'tts', codec: cryptoCodec, userDataDir });
  // 本地演示/CI：允许用环境变量安全注入 TTS 凭据，不落盘、不写日志。
  const envFishKey = String(process.env.FISH_AUDIO_API_KEY || '').trim();
  const envFishVoice = String(process.env.FISH_AUDIO_VOICE_ID || '').trim();
  const envFishBaseUrl = String(process.env.FISH_AUDIO_BASE_URL || (envFishKey ? 'https://api.fish.audio' : '')).trim();
  const envFishModel = String(process.env.FISH_AUDIO_MODEL || (envFishKey ? 's3-pro-free' : '')).trim();
  return {
    providerId: llmRt.providerId,
    providerType: llmRt.providerType,
    providerName: llmRt.providerName,
    baseUrl: llmRt.baseUrl,
    apiProtocol: llmRt.apiProtocol || 'auto',
    customChatPath: llmRt.customChatPath || '',
    customHeaders: llmRt.customHeaders || '',
    apiKey: llmRt.apiKey || '',
    acpAgentId: llmRt.acpAgentId || '',
    binaryPath: llmRt.binaryPath || '',
    acpArgs: Array.isArray(llmRt.acpArgs) ? llmRt.acpArgs : [],
    thoughtLevel: llmRt.thoughtLevel || '',
    thoughtCache: llmRt.thoughtCache || {},
    llmModel: llmRt.modelId || '',
    workerLlmModel: fbRt.modelId || '',
    fallbackLlm: fbRt.modelId ? fbRt : null,
    imageModel: imgRt.modelId || '',
    imageProviderId: imgRt.providerId || '',
    imageBaseUrl: imgRt.baseUrl || '',
    imageApiKey: imgRt.apiKey || '',
    imageCustomHeaders: imgRt.customHeaders || '',
    imageApiProtocol: imgRt.apiProtocol || 'auto',
    videoModel: vidRt.modelId || '',
    videoProviderId: vidRt.providerId || '',
    videoBaseUrl: vidRt.baseUrl || '',
    videoApiKey: vidRt.apiKey || '',
    videoCustomHeaders: vidRt.customHeaders || '',
    videoApiProtocol: vidRt.apiProtocol || 'auto',
    ttsModel: ttsRt.modelId || envFishModel,
    ttsProviderId: ttsRt.providerId || (envFishKey ? 'env-fish-audio' : ''),
    ttsProviderName: ttsRt.providerName || (envFishKey ? 'Fish Audio (env)' : ''),
    ttsBaseUrl: ttsRt.baseUrl || envFishBaseUrl,
    ttsApiKey: ttsRt.apiKey || envFishKey,
    ttsCustomHeaders: ttsRt.customHeaders || '',
    ttsProtocol: ttsRt.ttsProtocol || (envFishKey ? 'fish_audio' : ''),
    ttsVoiceId: ttsRt.ttsVoiceId || envFishVoice,
    ttsDefaultVoiceId: ttsRt.defaultVoiceId || envFishVoice,
    ttsEndpoint: ttsRt.ttsEndpoint || '',
    ttsEmotion: ttsRt.ttsEmotion || '',
    ttsSpeed: ttsRt.speed !== undefined ? ttsRt.speed : 1,
    userDataDir,
  };
}

function resolveNodeProviderConfig({ kind = 'image', model = '', modelProviderId = '' } = {}) {
  const cfgPath = getConfigPath();
  const userDataDir = app.getPath('userData');
  return configStore.resolveProviderForMediaNode(cfgPath, {
    kind,
    model,
    modelProviderId,
    codec: cryptoCodec,
    userDataDir,
  });
}

function getPublicAppState() {
  const __zwStateT0 = Date.now();
  ensureProjectsBootstrapped();
  const cfg = configStore.loadRawConfig(getConfigPath());
  const pub = configStore.toPublicState(cfg, cryptoCodec.isAvailable());
  const permMode = cfg.uiPrefs?.agentPrefs?.permissionMode || 'auto';
  const defaultChatMode = cfg.uiPrefs?.agentPrefs?.chatMode || 'agent';
  __zwStartupTrace('state-config-loaded', { ms: Date.now() - __zwStateT0 });
  const ffInfo = getFfmpegInfo();
  __zwStartupTrace('state-ffmpeg-detected', { ms: Date.now() - __zwStateT0 });
  const userDataDir = app.getPath('userData');
  const storagePrefs = outputPaths.loadStoragePrefs(userDataDir);
  const currentOutputBaseDir = getOutputBaseDir();
  const defaultOutputBaseDir = getDefaultOutputBaseDir();
  const ffmpegRecommendedDir = path.join(userDataDir, 'bin');
  const ffmpegRecommendedPath = path.join(ffmpegRecommendedDir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  const usageSummary = usageLedger.getUsageSummary(userDataDir);
  __zwStartupTrace('state-usage-loaded', { ms: Date.now() - __zwStateT0 });
  const projectsList = projectStore.listProjects(getProjectsDir());
  const extensionsList = extensionHost.listExtensions(getExtensionsDir());
  const agentTools = getAgentToolsCatalog(permMode, {
    providerConfig: getRuntimeProvider(),
    outputBaseDir: currentOutputBaseDir,
    chatMode: defaultChatMode,
  });
  __zwStartupTrace('state-assembled', { ms: Date.now() - __zwStateT0 });
  return {
    ...pub,
    userDataDir,
    userWorkflowsDir: getUserWorkflowsDir(),
    seedWorkflowsDir: getSeedWorkflowsDir(),
    outputBaseDir: currentOutputBaseDir,
    defaultOutputBaseDir,
    customOutputBaseDir: storagePrefs.outputBaseDir || '',
    legacyOutputBaseDirs: storagePrefs.legacyOutputBaseDirs || [],
    ffmpegRecommendedDir,
    ffmpegRecommendedPath,
    extensionsDir: getExtensionsDir(),
    projectsDir: getProjectsDir(),
    projects: projectsList,
    extensions: extensionsList,
    agentTools,
    ffmpeg: ffInfo,
    usageSummary,
    appVersion: app.getVersion(),
  };
}

/** 离屏利用 Chromium 渲染高清晰度中文电影分镜卡 PNG（临时文件 + loadFile，杜绝 data URL 长度截断乱码） */
async function renderHtmlToPng(html, outPngPath, width = 1920, height = 1080) {
  return renderHtmlToPngWithWindow(html, outPngPath, width, height, {
    BrowserWindow,
    fs,
    os,
    path,
  });
}

/** 离屏浏览器抓取网页正文与实景高清截图（零额外浏览器依赖，直接复用 Electron Chromium） */
async function captureWebPage(url, outDir = '') {
  const win = new BrowserWindow({
    show: false,
    width: 1440,
    height: 900,
    useContentSize: true,
    backgroundColor: '#FFFFFF',
    webPreferences: {
      offscreen: true,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  try {
    await Promise.race([
      win.loadURL(url, { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' }),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`加载网页超时（30s）：${url}`)), 30000)),
    ]);
    await new Promise((r) => setTimeout(r, 1400));
    const extracted = await win.webContents.executeJavaScript(`(() => {
      return {
        title: document.title || '',
        text: (document.body && document.body.innerText) ? document.body.innerText : '',
      };
    })()`).catch(() => ({ title: url, text: '' }));
    const screenshots = [];
    if (outDir) {
      fs.mkdirSync(outDir, { recursive: true });
      const shotPath = path.join(outDir, `web-${Date.now().toString(36)}.png`);
      const img = await win.webContents.capturePage();
      fs.writeFileSync(shotPath, toSizedPng(img, 1440, 900));
      screenshots.push(shotPath);
    }
    return { title: extracted.title || url, text: extracted.text || '', screenshots };
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

/** 离屏逐帧推进文本大模型编写的 HTML5/CSS/SVG 动画，导出连续 PNG/JPEG 序列喂给 FFmpeg 压制 1080P MP4 */
async function captureAnimationFrames(html, options = {}) {
  const { onProgress = null, ...frameOptions } = options && typeof options === 'object' ? options : {};
  const result = await captureHtmlAnimationFrames(html, {
    width: 1920,
    height: 1080,
    durationSec: 6,
    fps: 24,
    ...frameOptions,
  }, {
    BrowserWindow,
    fs,
    path,
    onProgress: (prog) => {
      if (typeof onProgress !== 'function') return;
      try {
        onProgress({
          stage: 'render_frames',
          progressText: `渲染帧 ${prog.current} / ${prog.total} (${prog.percent}%)`,
          progressPercent: prog.percent,
        });
      } catch {}
    },
  });
  return result.files;
}

/** 自动打开官网/GitHub 页平滑滚动录屏抓帧，作为产品宣传真实演示视频素材 */
async function captureWebMotionFrames(url, { width = 1440, height = 810, durationSec = 6, fps = 12, outDir }) {
  fs.mkdirSync(outDir, { recursive: true });
  const totalFrames = Math.max(2, Math.round(durationSec * fps));
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    backgroundColor: '#FFFFFF',
    webPreferences: {
      offscreen: true,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  try {
    await win.loadURL(url, { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36' });
    await new Promise((r) => setTimeout(r, 1200));
    const maxScroll = await win.webContents.executeJavaScript(`Math.max(0, (document.documentElement.scrollHeight || 900) - window.innerHeight)`).catch(() => 800);
    const files = [];
    for (let f = 0; f < totalFrames; f++) {
      const ratio = totalFrames > 1 ? f / (totalFrames - 1) : 0;
      const y = Math.round(maxScroll * Math.min(1, ratio));
      await win.webContents.executeJavaScript(`window.scrollTo({ top: ${y}, behavior: 'instant' })`).catch(() => {});
      await new Promise((r) => setTimeout(r, 35));
      const img = await win.webContents.capturePage();
      const outPath = path.join(outDir, `frame-${String(f + 1).padStart(4, '0')}.png`);
      fs.writeFileSync(outPath, toSizedPng(img, width, height));
      files.push(outPath);
    }
    return files;
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

/** 直接录制当前真实造物工作台主窗口交互序列帧（支持按 viewTarget 切换视图并稳定后再抓帧） */
async function captureWorkspaceMotionFrames({
  width = 1920,
  height = 1080,
  durationSec = 5,
  fps = 16,
  outDir,
  viewTarget = 'current',
} = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  const safeFps = Math.max(6, Math.min(30, Number(fps) || 16));
  const totalFrames = Math.max(8, Math.round((Number(durationSec) || 5) * safeFps));
  const frameIntervalMs = Math.max(25, Math.round(1000 / safeFps));
  const cleanView = String(viewTarget || 'current').trim();
  const files = [];
  const targetWin = (mainWindow && !mainWindow.isDestroyed()) ? mainWindow : null;
  if (targetWin) {
    if (cleanView && cleanView !== 'current') {
      try {
        targetWin.webContents.send('ui:switchDemoView', { viewTarget: cleanView });
        await new Promise((r) => setTimeout(r, 520));
      } catch {}
    }
    for (let f = 0; f < totalFrames; f++) {
      const img = await targetWin.webContents.capturePage();
      const outPath = path.join(outDir, `ws-frame-${String(f + 1).padStart(4, '0')}.png`);
      fs.writeFileSync(outPath, toSizedPng(img, width, height));
      files.push(outPath);
      await new Promise((r) => setTimeout(r, frameIntervalMs));
    }
    return files;
  }
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    backgroundColor: '#14171A',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  try {
    if (process.env.VITE_DEV_SERVER_URL) {
      await win.loadURL(process.env.VITE_DEV_SERVER_URL);
    } else {
      await win.loadFile(path.resolve(__dirname, '../dist/index.html'));
    }
    await new Promise((r) => setTimeout(r, 900));
    if (cleanView && cleanView !== 'current') {
      try {
        win.webContents.send('ui:switchDemoView', { viewTarget: cleanView });
        await new Promise((r) => setTimeout(r, 520));
      } catch {}
    }
    for (let f = 0; f < totalFrames; f++) {
      const img = await win.webContents.capturePage();
      const outPath = path.join(outDir, `ws-frame-${String(f + 1).padStart(4, '0')}.png`);
      fs.writeFileSync(outPath, toSizedPng(img, width, height));
      files.push(outPath);
      await new Promise((r) => setTimeout(r, frameIntervalMs));
    }
    return files;
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

function registerIpc() {
  const __zwIpcT0 = Date.now();
  __zwStartupTrace('ipc-start');
  ensureProjectsBootstrapped();
  syncBaseMediaRoots();
  __zwStartupTrace('ipc-boot-sync', { ms: Date.now() - __zwIpcT0 });
  if (!localTranslatorEngine) {
    localTranslatorEngine = createLocalTranslatorEngine({
      userDataDir: app.getPath('userData'),
      onProgress: (status) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('translator:packProgress', status);
        }
      },
    });
  }
  const runHistoryStore = createRunHistoryStore({ runsDir: getRunsDir() });
  if (typeof runHistoryStore.cleanupStaleRuns === 'function') {
    try { runHistoryStore.cleanupStaleRuns(); } catch {}
  }
  __zwStartupTrace('ipc-stale-runs-cleaned', { sinceIpcStartMs: Date.now() - __zwIpcT0 });
  let commandBus = null;

  const agentOrchestrator = createAgentOrchestrator({
    getProviderConfig: getRuntimeProvider,
    getFeishuConfig,
    getFfmpegInfo,
    getOutputBaseDir,
    getUserWorkflowsDir,
    getExtensionsDir,
    getUiPrefs: () => configStore.loadRawConfig(getConfigPath()).uiPrefs,
    getCommandBus: () => commandBus,
    getProjectStore: () => projectStore,
    getProjectsDir,
    renderHtmlToPng,
    sessionObj: session,
    BrowserWindow,
    captureWebPage,
    captureAnimationFrames,
    captureWebMotionFrames,
    captureWorkspaceMotionFrames,
    onThoughtUnsupported: ({ providerId, model, reason }) => {
      if (!providerId || !model) return;
      try {
        configStore.saveConfigPatch(getConfigPath(), {
          providers: {
            [providerId]: {
              thoughtCache: {
                [model]: {
                  supported: false,
                  unsupportedReason: 'api_400',
                  note: reason || '网关返回不支持思考强度参数',
                  updatedAt: new Date().toISOString(),
                },
              },
            },
          },
        }, cryptoCodec);
      } catch {}
    },
    onAgentEvent: (ev) => {
      agentStreamCoalescer.push(ev);
    },
  });

  __zwStartupTrace('ipc-orchestrator-created', { sinceIpcStartMs: Date.now() - __zwIpcT0 });
  const skillRegistry = createSkillRegistry({
    skillsDir: path.resolve(__dirname, '../skills'),
    userSkillsDir: path.join(app.getPath('userData'), 'skills'),
    configPath: path.join(app.getPath('userData'), 'skills-registry.json'),
  });
  const designStudioService = createDesignStudioService({
    baseDir: path.join(app.getPath('userData'), 'design-studio'),
    skillRegistry,
    getLlmConfig: (override = null) => {
      try {
        const userDataDir = app.getPath('userData');
        const ov = override && typeof override === 'object' ? override : {};
        const reqProviderId = String(ov.providerId || '').trim();
        const reqModel = String(ov.model || ov.modelId || '').trim();
        const reqThought = String(ov.thoughtLevel || '').trim();

        let rt = null;
        if (reqProviderId) {
          rt = configStore.resolveProviderRuntimeConfig(getConfigPath(), {
            slot: 'llm',
            providerId: reqProviderId,
            codec: cryptoCodec,
            userDataDir,
          });
        }
        if (!rt) {
          rt = getRuntimeProvider();
        }
        if (!rt) return null;

        const providerType = String(rt.providerType || '').trim().toLowerCase();
        const providerId = String(reqProviderId || rt.providerId || rt.id || '').trim();
        const baseUrl = String(rt.baseUrl || '').trim();
        const apiKey = String(rt.apiKey || '').trim();
        const model = reqModel || String(rt.llmModel || rt.model || '').trim();
        const thoughtLevel = reqThought || String(rt.thoughtLevel || '').trim();
        const thoughtConfigId = String(rt.thoughtConfigId || '').trim();
        const acpArgs = Array.isArray(rt.acpArgs) ? rt.acpArgs : (Array.isArray(rt.args) ? rt.args : []);
        const isAcpOrCli = providerType === 'acp' || baseUrl.startsWith('acp://') || baseUrl.startsWith('cli://');

        if (isAcpOrCli) {
          return {
            providerType: providerType || 'acp',
            providerId,
            acpAgentId: String(rt.acpAgentId || providerId).trim(),
            baseUrl: baseUrl || (providerId ? `acp://${providerId}` : ''),
            apiKey: '',
            model,
            thoughtLevel,
            thoughtConfigId,
            binaryPath: String(rt.binaryPath || '').trim(),
            args: acpArgs,
            acpArgs,
            protocol: rt.apiProtocol || 'acp',
            apiProtocol: rt.apiProtocol || 'acp',
            userDataDir,
            cwd: path.join(userDataDir, 'design-studio'),
          };
        }
        if (!baseUrl || !model) return null;
        const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(baseUrl);
        if (!apiKey && !isLocal) return null;
        return {
          providerType: providerType || 'api',
          providerId,
          baseUrl,
          apiKey,
          model,
          thoughtLevel,
          thoughtConfigId,
          protocol: rt.apiProtocol || 'auto',
          apiProtocol: rt.apiProtocol || 'auto',
          customChatPath: String(rt.customChatPath || '').trim(),
          customHeaders: rt.customHeaders || '',
          userDataDir,
          cwd: path.join(userDataDir, 'design-studio'),
        };
      } catch {
        return null;
      }
    },
    capturePngBuffer: async (htmlOrOpts, maybeOpts = {}) => {
      const isObj = htmlOrOpts && typeof htmlOrOpts === 'object';
      const html = isObj ? String(htmlOrOpts.html || '') : String(htmlOrOpts || '');
      const opts = isObj ? htmlOrOpts : (maybeOpts || {});
      const width = Math.max(320, Number(opts.width) || 1280);
      const height = Math.max(240, Number(opts.height) || 800);
      if (!html.trim()) return null;
      const tmpPng = path.join(os.tmpdir(), `zw-ds-cap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`);
      try {
        await renderHtmlToPng(html, tmpPng, width, height);
        return fs.readFileSync(tmpPng);
      } finally {
        try { fs.unlinkSync(tmpPng); } catch {}
      }
    },
    captureAnimationFrames,
    getFfmpegPath: () => String(getFfmpegInfo()?.ffmpegPath || '').trim(),
    onStreamEvent: (payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('design:stream', payload);
      }
    },
  });
  const directorPrevisService = createDirectorPrevisService({
    baseDir: path.join(app.getPath('userData'), 'director-previs'),
  });
  if (externalHandoffService) {
    try { externalHandoffService.dispose?.(); } catch {}
  }
  externalHandoffService = createExternalHandoffService({
    baseDir: path.join(app.getPath('userData'), 'handoffs'),
    assetsDir: path.join(getOutputBaseDir(), 'handoff-assets'),
    writeClipboardText: (txt) => clipboard.writeText(String(txt || '')),
    openExternalUrl: (url) => shell.openExternal(String(url || '')),
    onBindCardAsset: async ({ cardId, boardId = '', assetPath = '', mediaKind = 'image', handoffId = '' } = {}) => {
      if (!assetPath || !cardId) return { ok: false, reason: 'MISSING_ASSET_OR_CARD' };
      try {
        mediaAllowlist.allowMediaRoot(path.dirname(assetPath));
        const boardsDir = getInfiniteBoardsDir();
        const candidateIds = [];
        if (boardId) candidateIds.push(boardId);
        const listed = infiniteBoardRepo.listBoards(boardsDir);
        const summaries = Array.isArray(listed?.boards) ? listed.boards : (Array.isArray(listed) ? listed : []);
        for (const b of summaries) {
          if (b?.id && !candidateIds.includes(b.id)) candidateIds.push(b.id);
        }
        const isVideo = mediaKind === 'video' || /\.(mp4|webm|mov)$/i.test(assetPath);
        for (const bid of candidateIds) {
          const board = infiniteBoardRepo.loadBoard(boardsDir, bid);
          if (!board || !Array.isArray(board.nodes)) continue;
          const idx = board.nodes.findIndex((n) => n && n.id === cardId);
          if (idx < 0) continue;
          const node = board.nodes[idx];
          const prevData = node.data && typeof node.data === 'object' ? node.data : {};
          const prevVariants = Array.isArray(prevData.variants) ? prevData.variants : [];
          const nextVariant = {
            id: `handoff_${Date.now().toString(36)}`,
            path: assetPath,
            createdAt: new Date().toISOString(),
            source: 'external_handoff',
            handoffId,
          };
          const nextData = {
            ...prevData,
            status: 'done',
            updatedAt: new Date().toISOString(),
            ...(isVideo
              ? { videoUrl: assetPath, videoPath: assetPath }
              : { imagePath: assetPath, previewPath: assetPath }),
            variants: [nextVariant, ...prevVariants.filter((v) => v?.path !== assetPath)].slice(0, 12),
          };
          board.nodes[idx] = { ...node, data: nextData };
          infiniteBoardRepo.saveBoard(boardsDir, board);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('infinite:boardUpdated', {
              boardId: bid,
              cardId,
              assetPath,
              source: 'external_handoff',
            });
          }
          return { ok: true, boardId: bid, cardId, assetPath };
        }
        return { ok: false, reason: 'CARD_NOT_FOUND', cardId };
      } catch (err) {
        return { ok: false, error: String(err?.message || err) };
      }
    },
    onIngested: (evt) => {
      if (evt?.assetPath) {
        try { mediaAllowlist.allowMediaRoot(path.dirname(evt.assetPath)); } catch {}
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('handoff:ingested', evt);
      }
    },
  });

  const commandHandlers = createM2CommandHandlers({
    getProjectsDir,
    getSessionsDir,
    getInfiniteBoardsDir,
    getUserWorkflowsDir,
    getCustomWorkflowDir: () => configStore.loadRawConfig(getConfigPath()).customWorkflowDir || '',
    getSeedWorkflowsDir,
    getConfigPath,
    cryptoCodec,
    configStore,
    getRuntimeProvider,
    resolveNodeProviderConfig,
    getFfmpegInfo,
    renderHtmlToPng,
    sessionObj: session,
    BrowserWindow,
    getMainWindow: () => mainWindow,
    allowMediaPathsFromObject,
    getPublicAppState,
    onThemeOverlay: (payload) => applyThemeOverlay(payload),
    projectStore,
    sessionStore,
    infiniteBoardRepo,
    infiniteRunner,
    sopRepo,
    sopMarketplace,
    runHistoryStore,
    workflowRunner,
    activeRuns,
    designStudioService,
    externalHandoffService,
    skillRegistry,
    directorPrevisService,
    defaultDataDir: app.getPath('userData'),
    onProjectsChanged: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('projects:updated', projectStore.listProjects(getProjectsDir()));
      }
    },
  });

  commandBus = createCommandBus({
    handlers: commandHandlers,
    onCommandExecuted: (envelope) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('command:executed', envelope);
      }
    },
  });
  latestCommandBus = commandBus;
  if (daemonInstance?.daemon?.setCommandBus) {
    daemonInstance.daemon.setCommandBus(commandBus);
  }


  if (!ffmpegInstaller) {
    ffmpegInstaller = createFfmpegInstaller({
      userDataDir: app.getPath('userData'),
      onProgress: (payload) => {
        try {
          if (mainWindow && !mainWindow.isDestroyed()) {
            const enriched = payload?.phase === 'ready'
              ? { ...payload, ffmpeg: getFfmpegInfo(), state: getPublicAppState() }
              : payload;
            mainWindow.webContents.send('ffmpeg:installProgress', enriched);
          }
        } catch {}
      },
      onInstalled: async ({ ffmpegPath }) => {
        if (ffmpegPath) {
          configStore.saveConfigPatch(getConfigPath(), { ffmpegPath }, cryptoCodec);
        }
        ffmpegFinder.clearFfmpegDetectCache();
        getFfmpegInfo();
      },
    });
  }

  __zwStartupTrace('ipc-ffmpeg-installer-created', { sinceIpcStartMs: Date.now() - __zwIpcT0 });
  const ipcCtx = {
    app, BrowserWindow, ipcMain, dialog, shell, session, clipboard, path, fs, gift, schema,
    topoSortNodes, sliceSubgraphFrom,
    configStore, modelHub, acpRegistry, acpClient, modelCapabilities, quotaProbe, usageLedger,
    cliBridge, sopRepo, workflowRunner, ffmpegFinder,
    infiniteBoardRepo, infiniteRunner, architectDirector, contextIngest, textCreativeEngine,
    extensionHost, sopMarketplace, sessionStore, projectStore, discoverLanRooms,
    activeRuns, batchManager, outputPaths, mediaAllowlist, ALLOWED_ARTIFACT_SAVE_EXT,
    lanHost, collabClient, runHistoryStore, agentOrchestrator, commandBus, localTranslatorEngine, ffmpegInstaller,
    getMainWindow: () => mainWindow,
    ensureProjectsBootstrapped,
    getConfigPath, getUserWorkflowsDir, getOutputBaseDir, getDefaultOutputBaseDir,
    getInfiniteBoardsDir, getExtensionsDir, getSessionsDir, getProjectsDir, getRunsDir,
    allowMediaRoot, allowMediaPathsFromObject, syncBaseMediaRoots,
    isPathInsideDir, resolvePathWithExistingAncestor, resolveRealDir, enrichSessionPayload,
    applyThemeOverlay, getFeishuConfig, getSeedWorkflowsDir, cryptoCodec,
    getFfmpegInfo, getRuntimeProvider, resolveNodeProviderConfig, getPublicAppState,
    renderHtmlToPng, captureWebPage, captureAnimationFrames, captureWebMotionFrames, captureWorkspaceMotionFrames,
  };

  registerExtIpc(ipcCtx);
  registerSessionsIpc(ipcCtx);
  registerConfigIpc(ipcCtx);
  registerSopIpc(ipcCtx);
  registerInfiniteIpc(ipcCtx);
  registerDualLoopIpc(ipcCtx);
  registerCollabIpc(ipcCtx);
  registerRunIpc(ipcCtx);
  registerMediaIpc(ipcCtx);
  registerOnboardingIpc({ ipcMain, configStore, getConfigPath });
  registerDesignIpc({ ipcMain, service: designStudioService, commandBus });
  registerHandoffIpc({ ipcMain, service: externalHandoffService, clipboard, shell, commandBus });
  ipcMain.removeHandler('design:pickMarkdownFile');
  ipcMain.handle('design:pickMarkdownFile', async () => {
    try {
      const parentWin = (mainWindow && !mainWindow.isDestroyed()) ? mainWindow : undefined;
      const result = await dialog.showOpenDialog(parentWin, {
        title: '导入设计规范文档（DESIGN.md）',
        properties: ['openFile'],
        filters: [
          { name: 'Markdown / 文本 / JSON', extensions: ['md', 'markdown', 'txt', 'json'] },
        ],
      });
      if (!result || result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) {
        return { ok: false, canceled: true };
      }
      const filePath = result.filePaths[0];
      const stat = fs.statSync(filePath);
      const maxBytes = 2 * 1024 * 1024;
      if (!stat.isFile() || stat.size > maxBytes) {
        return { ok: false, error: '文件过大或不是有效文件（最大支持 2MB）' };
      }
      const content = fs.readFileSync(filePath, 'utf8');
      return {
        ok: true,
        fileName: path.basename(filePath),
        filePath,
        content,
      };
    } catch (err) {
      return { ok: false, error: String(err?.message || err || '读取文件失败') };
    }
  });
  ipcMain.removeHandler('design:pickAndImportSkillDir');
  ipcMain.handle('design:pickAndImportSkillDir', async () => {
    try {
      const parentWin = (mainWindow && !mainWindow.isDestroyed()) ? mainWindow : undefined;
      const result = await dialog.showOpenDialog(parentWin, {
        title: '选择本地复合型 Skill 技能包目录（含 SKILL.md）',
        properties: ['openDirectory'],
      });
      if (!result || result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) {
        return { ok: false, canceled: true };
      }
      return await designStudioService.importSkillDir({ dirPath: result.filePaths[0] });
    } catch (err) {
      return { ok: false, error: String(err?.message || err || '导入技能目录失败') };
    }
  });
  ipcMain.removeHandler('design:pickReferenceImages');
  ipcMain.handle('design:pickReferenceImages', async () => {
    try {
      const parentWin = (mainWindow && !mainWindow.isDestroyed()) ? mainWindow : undefined;
      const result = await dialog.showOpenDialog(parentWin, {
        title: '选择设计参考图或界面截图（最多 4 张）',
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp'] },
        ],
      });
      if (!result || result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) {
        return { ok: false, canceled: true, items: [] };
      }
      const maxBytes = 6 * 1024 * 1024;
      const items = [];
      for (const fp of result.filePaths.slice(0, 4)) {
        const stat = fs.statSync(fp);
        if (!stat.isFile() || stat.size > maxBytes) continue;
        const ext = path.extname(fp).toLowerCase().replace('.', '');
        const mime = ext === 'png' ? 'image/png' : (ext === 'webp' ? 'image/webp' : 'image/jpeg');
        const buf = fs.readFileSync(fp);
        items.push({
          id: `ref-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          name: path.basename(fp),
          filePath: fp,
          mime,
          size: stat.size,
          dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
        });
      }
      return { ok: true, items };
    } catch (err) {
      return { ok: false, error: String(err?.message || err || '选择参考图失败'), items: [] };
    }
  });
  protocol.handle('zaowu-design', async (request) => {
    try {
      const parsed = new URL(request.url);
      if (parsed.hostname !== 'artifact') {
        return new Response('Forbidden', { status: 403 });
      }
      const rawId = decodeURIComponent(String(parsed.pathname || '').replace(/^\/+/, ''));
      const cleanId = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
      if (!cleanId || cleanId !== rawId) {
        return new Response('Invalid artifact id', { status: 400 });
      }
      const loaded = await designStudioService.getArtifact({ artifactId: cleanId });
      const html = loaded?.artifact?.html || loaded?.html || '';
      if (!html) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(html, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: zaowu-media:; font-src data:; connect-src 'none';",
        },
      });
    } catch (err) {
      return new Response(String(err?.message || err || 'Internal Error'), { status: 500 });
    }
  });
  __zwStartupTrace('ipc-handlers-registered', { sinceIpcStartMs: Date.now() - __zwIpcT0 });

  updateService = createUpdateService({ app, getWindow: () => mainWindow });
  for (const channel of [
    'update:check', 'update:download', 'update:install', 'update:getState',
    'netGuard:get', 'netGuard:set', 'costLedger:summary',
    'daemon:status', 'vlm:qaRun', 'nle:exportJianying', 'nle:exportFcpxml',
  ]) {
    ipcMain.removeHandler(channel);
  }
  ipcMain.handle('update:check', () => updateService.check());
  ipcMain.handle('update:download', () => updateService.download());
  ipcMain.handle('update:install', () => updateService.install());
  ipcMain.handle('update:getState', () => updateService.getState());
  ipcMain.handle('netGuard:get', () => ({ ok: true, policy: netGuard.getPolicy() }));
  ipcMain.handle('netGuard:set', (_event, patch = {}) => ({ ok: true, policy: netGuard.setPolicy(patch || {}) }));
  ipcMain.handle('costLedger:summary', (_event, opts = {}) => (
    usageLedger.getUsageSummary(app.getPath('userData'), opts && typeof opts === 'object' ? opts : {})
  ));
  ipcMain.handle('daemon:status', () => getDaemonStatus({ userDataDir: app.getPath('userData') }));
  ipcMain.handle('vlm:qaRun', async (_event, payload = {}) => {
    try {
      const ff = getFfmpegInfo();
      return await runVisualQaCheck({
        ...(payload && typeof payload === 'object' ? payload : {}),
        ffmpegPath: payload?.ffmpegPath || ff?.ffmpegPath || '',
        ffprobePath: payload?.ffprobePath || ff?.ffprobePath || '',
      });
    } catch (err) {
      return { ok: false, error: String(err?.message || err || 'VLM 质检失败') };
    }
  });
  ipcMain.handle('nle:exportJianying', (_event, payload = {}) => {
    try {
      const outDir = payload?.outDir || path.join(getOutputBaseDir(), 'nle-exports', `jianying-${Date.now().toString(36)}`);
      return exportJianyingDraft({ ...(payload && typeof payload === 'object' ? payload : {}), outDir });
    } catch (err) {
      return { ok: false, error: String(err?.message || err || '剪映草稿导出失败') };
    }
  });
  ipcMain.handle('nle:exportFcpxml', (_event, payload = {}) => {
    try {
      const outPath = payload?.outPath || path.join(getOutputBaseDir(), 'nle-exports', `timeline-${Date.now().toString(36)}.fcpxml`);
      return exportFcpxml({ ...(payload && typeof payload === 'object' ? payload : {}), outPath });
    } catch (err) {
      return { ok: false, error: String(err?.message || err || 'FCPXML 导出失败') };
    }
  });
  updateService.startAutoCheck();
  __zwStartupTrace('ipc-registered', { sinceIpcStartMs: Date.now() - __zwIpcT0 });
}

function resolveWindowIconPath() {
  const candidates = [
    path.resolve(__dirname, '../build/icon.png'),
    path.join(app.getAppPath(), 'build', 'icon.png'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || undefined;
}

function createSplashWindow({ dark = false } = {}) {
  const splash = new BrowserWindow({
    width: 380,
    height: 250,
    frame: false,
    resizable: false,
    movable: true,
    show: true,
    alwaysOnTop: true,
    skipTaskbar: false,
    backgroundColor: dark ? '#0E0F11' : '#F6F6F4',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  splash.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildSplashHtml({ dark }))}`);
  return splash;
}

function createWindow() {
  const initialPrefs = configStore.loadRawConfig(getConfigPath()).uiPrefs || {};
  const modeInit = initialPrefs.themePrefs?.mode || 'light';
  const isDarkInit = modeInit === 'dark' || (modeInit === 'system' && Boolean(nativeTheme?.shouldUseDarkColors));
  const winIcon = resolveWindowIconPath();
  const hideWindow = process.env.ZAOWU_HIDE_WINDOW === '1';

  mainWindow = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 1080,
    minHeight: 700,
    title: '造物 ZaoWu',
    show: false,
    ...(winIcon ? { icon: winIcon } : {}),
    backgroundColor: isDarkInit ? '#0E0F11' : '#F6F6F4',
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: applyThemeOverlay({ dark: isDarkInit }, null).overlay,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // U206：主窗口会话权限白名单（仅放行剪贴板、音视频媒体与全屏，会员独立 partition 单独管理不混用）
  const mainSession = mainWindow.webContents.session;
  mainSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(ALLOWED_MAIN_PERMISSIONS.has(permission));
  });
  if (typeof mainSession.setPermissionCheckHandler === 'function') {
    mainSession.setPermissionCheckHandler((_webContents, permission) => (
      ALLOWED_MAIN_PERMISSIONS.has(permission)
    ));
  }

  // 主窗口严格 CSP 响应头（兼容本地 file/zaowu-media/zaowu-asset/data/blob/inline style 与必要本地开发源）
  if (mainSession.webRequest && typeof mainSession.webRequest.onHeadersReceived === 'function') {
    const devOrigin = (() => {
      try {
        if (!process.env.VITE_DEV_SERVER_URL) return '';
        const u = new URL(process.env.VITE_DEV_SERVER_URL);
        return `${u.origin} ws://${u.host} wss://${u.host}`;
      } catch {
        return '';
      }
    })();
    const scriptSrc = devOrigin
      ? `script-src 'self' 'unsafe-inline' 'unsafe-eval' file: blob: ${devOrigin}`
      : "script-src 'self' file: blob:";
    const connectSrc = devOrigin
      ? `connect-src 'self' file: zaowu-media: zaowu-asset: data: blob: http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:* ${devOrigin}`
      : "connect-src 'self' file: zaowu-media: zaowu-asset: data: blob: http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*";
    const mainCsp = [
      "default-src 'self' file: zaowu-media: zaowu-asset: data: blob:",
      scriptSrc,
      "style-src 'self' 'unsafe-inline' file: data:",
      "img-src 'self' file: zaowu-media: zaowu-asset: data: blob:",
      "media-src 'self' file: zaowu-media: zaowu-asset: data: blob:",
      "font-src 'self' file: data:",
      connectSrc,
      "frame-src 'self' zaowu-design: blob: data:",
      "object-src 'none'",
      "base-uri 'self'",
    ].join('; ');
    mainSession.webRequest.onHeadersReceived((details, callback) => {
      const responseHeaders = { ...(details.responseHeaders || {}) };
      if (!details.url || /^(?:file:|http:\/\/(?:127\.0\.0\.1|localhost))/i.test(details.url)) {
        responseHeaders['Content-Security-Policy'] = [mainCsp];
      }
      callback({ responseHeaders });
    });
  }

  const splash = hideWindow ? null : createSplashWindow({ dark: isDarkInit });
  let mainWindowReady = false;
  let splashReady = false;
  const splashFailureRelay = (splash && !splash.isDestroyed())
    ? createSplashFailureRelay({
      isReady: () => splashReady,
      isAlive: () => splash && !splash.isDestroyed(),
      send: (message) => {
        splash.webContents.executeJavaScript(
          `window.__zwShowFailure(${JSON.stringify(message)});`,
        ).catch(() => {});
      },
    })
    : null;
  if (splash && !splash.isDestroyed()) {
    // 主窗口可能早于加载窗首帧失败：先缓冲提示，DOM 就绪后再补发，避免静默丢失。
    const markSplashReady = () => {
      splashReady = true;
      if (splashFailureRelay) splashFailureRelay.markReady();
    };
    splash.webContents.on('dom-ready', markSplashReady);
    splash.webContents.on('did-finish-load', markSplashReady);
    // 用户在主窗口就绪前手动关闭加载窗，说明放弃启动：连同隐藏主窗口一起退出，避免僵尸进程。
    splash.once('closed', () => {
      if (mainWindowReady) return;
      app.quit();
    });
  }

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.resolve(__dirname, '../dist/index.html'));
  }

  mainWindow.once('ready-to-show', () => {
    __zwStartupTrace('window-ready-to-show');
    mainWindowReady = true;
    if (splash && !splash.isDestroyed()) splash.destroy();
    if (!hideWindow && mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
    if (!isMainFrame) return;
    if (splashFailureRelay) {
      const reason = errorDescription || `错误码 ${errorCode}`;
      const message = `工作台没能加载完成（${reason}）。请点「关闭退出」，然后重新打开造物。`;
      splashFailureRelay.push(message);
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // 主窗口永远只显示应用自己的页面：放行同源与本地入口页内跳转（含 hash / Vite HMR），跨源外链交给系统浏览器
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const currentUrl = mainWindow.webContents.getURL();
    if (url === currentUrl) return;
    try {
      const curParsed = new URL(currentUrl);
      const nextParsed = new URL(url);
      const sameFileEntry = curParsed.protocol === 'file:'
        && nextParsed.protocol === 'file:'
        && curParsed.pathname === nextParsed.pathname;
      const sameDevOrigin = /^https?:$/i.test(curParsed.protocol)
        && curParsed.origin === nextParsed.origin;
      if (sameFileEntry || sameDevOrigin) return;
    } catch {}
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });

  // 主窗口关掉后，把还活着的隐藏窗口（离屏渲染、会员通道工作窗口）一并关掉，否则 window-all-closed 永远不触发，进程变僵尸
  mainWindow.on('closed', () => {
    mainWindow = null;
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
  });
}

app.whenReady().then(() => {
  if (!hasInstanceLock) return;
  __zwStartupTrace('app-whenReady');
  // 安全媒体流协议：仅允许加载本机已存在的受支持图片/音视频资源，完整支持单区间 HTTP Range 206 字节流，确保多视频首帧秒出不卡顿
  const MIME_BY_EXT = {
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.vtt': 'text/vtt; charset=utf-8',
    '.srt': 'text/plain; charset=utf-8',
  };
  const { Readable } = require('stream');

  protocol.handle('zaowu-media', (request) => {
    try {
      syncBaseMediaRoots();
      const url = new URL(request.url);
      const targetPath = url.searchParams.get('path') || '';
      if (!targetPath) {
        return new Response('Not Found', { status: 404 });
      }
      const resolved = path.resolve(targetPath);
      // 拒绝 \\服务器\共享 这类网络路径：否则一个外部地址就能让本机向任意主机发起文件共享认证
      const isNetworkPath = outputPaths.isUncNetworkPath(targetPath) || resolved.startsWith('\\\\');
      // U205：拒绝网络共享路径以及允许目录外的越界路径（含 .. 穿越与软链逃逸）
      if (isNetworkPath || !mediaAllowlist.isAllowedMediaPath(resolved)) {
        return new Response('Forbidden', { status: 403 });
      }
      if (!ALLOWED_MEDIA_EXT.test(resolved) || !fs.existsSync(resolved)) {
        return new Response('Not Found', { status: 404 });
      }
      const stat = fs.statSync(resolved);
      const ext = path.extname(resolved).toLowerCase();
      const mime = MIME_BY_EXT[ext] || 'application/octet-stream';
      const total = stat.size;
      const rangeHeader = request.headers.get('range');

      if (rangeHeader && total > 0) {
        const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
        if (!m) {
          return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
        }
        let start = m[1] ? Number(m[1]) : 0;
        let end = m[2] ? Number(m[2]) : total - 1;
        if (!m[1] && m[2]) {
          start = Math.max(0, total - Number(m[2]));
          end = total - 1;
        }
        end = Math.min(end, total - 1);
        if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
          return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
        }
        const chunkLen = end - start + 1;
        const stream = Readable.toWeb(fs.createReadStream(resolved, { start, end }));
        return new Response(stream, {
          status: 206,
          headers: {
            'Content-Type': mime,
            'Content-Length': String(chunkLen),
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Accept-Ranges': 'bytes',
          },
        });
      }

      if (ext === '.mp4' || ext === '.webm' || ext === '.mov' || ext === '.mp3' || ext === '.wav') {
        const stream = Readable.toWeb(fs.createReadStream(resolved));
        return new Response(stream, {
          status: 200,
          headers: {
            'Content-Type': mime,
            'Content-Length': String(total),
            'Accept-Ranges': 'bytes',
          },
        });
      }
      return net.fetch(pathToFileURL(resolved).toString());
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
  });

  registerLocalAssetProtocol(protocol, [
    path.resolve(__dirname, '../node_modules/three'),
    path.resolve(__dirname, '..'),
    app.getPath('userData'),
    getOutputBaseDir(),
  ]);

  // 初始化本地持久化 SQLite/WAL 存储并按需拉起常驻 Daemon（失败不阻断桌面端启动）
  try {
    sqliteStore = createSqliteStore({ userDataDir: app.getPath('userData') });
    Promise.resolve(startZaowuDaemon({
      userDataDir: app.getPath('userData'),
      store: sqliteStore,
      commandBus: latestCommandBus,
    })).then((d) => {
      daemonInstance = d;
      if (latestCommandBus && d?.daemon?.setCommandBus) d.daemon.setCommandBus(latestCommandBus);
    }).catch(() => {});
  } catch {}

  sopRepo.syncSeedWorkflows(getSeedWorkflowsDir(), getUserWorkflowsDir());
  // 老版本安装可能把旧模板留在用户工作流目录；启动时静默清理，先备份再移除并防止种子同步复活。
  try { sopRepo.cleanupLegacyWorkflows(getUserWorkflowsDir()); } catch {}
  extensionHost.ensureBuiltInDirectorSkills(getExtensionsDir());
  extensionHost.loadEnabledRuntimeAdapters(getExtensionsDir(), {
    registerIngestAdapter: contextIngest.registerIngestAdapter,
    registerRenderSkill: textCreativeEngine.registerRenderSkill,
  });
  __zwStartupTrace('before-registerIpc');
  registerIpc();
  __zwStartupTrace('before-createWindow');
  createWindow();
  __zwStartupTrace('after-createWindow');

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

let sessionFlushPending = false;
app.on('before-quit', (event) => {
  try { agentStreamCoalescer?.dispose?.(); } catch {}
  try { localTranslatorEngine?.dispose?.(); } catch {}
  try { ffmpegInstaller?.dispose?.(); } catch {}
  try { externalHandoffService?.dispose?.(); } catch {}
  // 关窗前统一 flush 防抖写盘队列；最多等 1.5 秒，绝不让落盘失败卡住退出
  if (!sessionFlushPending) {
    sessionFlushPending = true;
    try { event.preventDefault(); } catch {}
    Promise.race([
      sessionStore.flushSessionWrites(),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]).catch(() => {}).finally(() => {
      try { app.quit(); } catch {}
    });
  }
});

app.on('window-all-closed', async () => {
  // 退出前先停掉仍在跑的工作流（否则 FFmpeg 和模型请求会在后台继续跑）；收尾最多等 2 秒，任何一步出错都不能挡住退出
  try {
    agentStreamCoalescer?.dispose?.();
    localTranslatorEngine?.dispose?.();
    ffmpegInstaller?.dispose?.();
    for (const session of activeRuns.values()) session.cancel();
    batchManager.cancelAll();
    acpClient.closeAllConnections();
    collabClient.disconnect();
    await Promise.race([
      Promise.resolve(daemonInstance?.stop ? daemonInstance.stop() : stopZaowuDaemon()).catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
    try { sqliteStore?.close?.(); } catch {}
    await Promise.race([lanHost.stopHost(), new Promise((resolve) => setTimeout(resolve, 2000))]);
  } catch {}
  if (process.platform !== 'darwin') app.quit();
});
