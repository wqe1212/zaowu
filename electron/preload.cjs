'use strict';
/**
 * 渲染进程与主进程之间唯一的白名单桥接接口（仅依赖 contextBridge / ipcRenderer / webUtils，兼容沙盒模式）。
 */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const api = {
  // Electron 32 起 File.path 已移除，拖进来的文件要用 webUtils 换成本机路径
  getPathForFile: (file) => webUtils.getPathForFile(file),
  getState: () => ipcRenderer.invoke('app:getState'),
  probeOnboarding: () => ipcRenderer.invoke('onboarding:probe'),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  openFile: (filePath) => ipcRenderer.invoke('app:openFile', filePath),
  openLocalMedia: (filePath) => ipcRenderer.invoke('app:openLocalMedia', filePath),
  showInFolder: (filePath) => ipcRenderer.invoke('app:showInFolder', filePath),
  saveFileAs: (payload) => ipcRenderer.invoke('app:saveFileAs', payload || {}),
  openWorkflowsDir: () => ipcRenderer.invoke('app:openWorkflowsDir'),
  openDataDir: () => ipcRenderer.invoke('app:openDataDir'),
  pickFfmpeg: () => ipcRenderer.invoke('app:pickFfmpeg'),
  pickFfmpegPath: () => ipcRenderer.invoke('config:pickFfmpegPath'),
  getFfmpegStatus: () => ipcRenderer.invoke('config:getFfmpegStatus'),
  getFfmpegInstallState: () => ipcRenderer.invoke('config:getFfmpegInstallState'),
  installFfmpeg: (payload) => ipcRenderer.invoke('config:installFfmpeg', payload || {}),
  cancelFfmpegInstall: () => ipcRenderer.invoke('config:cancelFfmpegInstall'),
  redetectFfmpeg: () => ipcRenderer.invoke('config:redetectFfmpeg'),
  onFfmpegInstallProgress: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('ffmpeg:installProgress', handler);
    return () => ipcRenderer.removeListener('ffmpeg:installProgress', handler);
  },
  previewTtsVoice: (payload) => ipcRenderer.invoke('tts:preview', payload || {}),
  pickDir: (title) => ipcRenderer.invoke('app:pickDir', title),
  pickOutputDir: () => ipcRenderer.invoke('dialog:pickOutputDir'),
  resetOutputDir: () => ipcRenderer.invoke('config:resetOutputDir'),
  openLegacyOutputDir: (payload) => ipcRenderer.invoke(
    'config:openLegacyOutputDir',
    typeof payload === 'string' ? { dir: payload } : (payload || {}),
  ),

  saveProvider: (payload) => ipcRenderer.invoke('config:saveProvider', payload),
  saveSlots: (slots) => ipcRenderer.invoke('config:saveSlots', slots),
  saveUiPrefs: (patch) => ipcRenderer.invoke('config:saveUiPrefs', patch),
  resetUiPrefs: () => ipcRenderer.invoke('config:resetUiPrefs'),
  saveTeamCollab: (patch) => ipcRenderer.invoke('config:saveTeamCollab', patch),
  saveFeishuConfig: (patch) => ipcRenderer.invoke('feishu:saveConfig', patch),
  testFeishuConnection: (patch) => ipcRenderer.invoke('feishu:testConnection', patch),
  fetchModels: (payload) => ipcRenderer.invoke('models:fetch', payload),
  recommendDualModels: (models) => ipcRenderer.invoke('models:recommendDual', models),
  testModelChat: (payload) => ipcRenderer.invoke('models:testChat', payload),

  ingestContext: (payload) => ipcRenderer.invoke('context:ingest', payload),
  pickAnyFiles: (opts) => ipcRenderer.invoke('dialog:pickAnyFiles', opts),
  setWindowThemeOverlay: (opts) => ipcRenderer.invoke('theme:setOverlay', opts),

  listSessions: () => ipcRenderer.invoke('sessions:list'),
  loadSession: (payload) => ipcRenderer.invoke('sessions:load', payload),
  saveSession: (payload) => ipcRenderer.invoke('sessions:save', payload),
  createSession: (payload) => ipcRenderer.invoke('sessions:create', payload),
  deleteSession: (payload) => ipcRenderer.invoke('sessions:delete', payload),
  compressSessionMemory: (payload) => ipcRenderer.invoke('sessions:compressMemory', payload),

  listProjects: () => ipcRenderer.invoke('projects:list'),
  getProject: (payload) => ipcRenderer.invoke('projects:get', payload),
  createProject: (payload) => ipcRenderer.invoke('projects:create', payload),
  updateProject: (payload) => ipcRenderer.invoke('projects:update', payload),
  deleteProject: (payload) => ipcRenderer.invoke('projects:delete', payload),
  attachSessionToProject: (payload) => ipcRenderer.invoke('projects:attachSession', payload),
  attachBoardToProject: (payload) => ipcRenderer.invoke('projects:attachBoard', payload),
  getProjectAssets: (payload) => ipcRenderer.invoke(
    'project:getAssets',
    typeof payload === 'string' ? { projectId: payload } : (payload || {}),
  ),
  saveProjectAssets: (projectIdOrPayload, assets) => ipcRenderer.invoke(
    'project:saveAssets',
    typeof projectIdOrPayload === 'string' ? { projectId: projectIdOrPayload, assets } : (projectIdOrPayload || {}),
  ),

  dispatchCommand: (commandId, args, source) => ipcRenderer.invoke('commands:dispatch', { commandId, args, source }),
  listCommands: (category) => ipcRenderer.invoke('commands:catalog', { category }),
  getAgentToolsCatalog: (permissionMode, chatMode) => ipcRenderer.invoke('agent:toolsCatalog', { permissionMode, chatMode }),
  onCommandExecuted: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('command:executed', handler);
    return () => ipcRenderer.removeListener('command:executed', handler);
  },
  onProjectsUpdated: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('projects:updated', handler);
    return () => ipcRenderer.removeListener('projects:updated', handler);
  },

  listInfiniteBoards: () => ipcRenderer.invoke('infinite:listBoards'),
  loadInfiniteBoard: (payload) => ipcRenderer.invoke('infinite:loadBoard', payload),
  saveInfiniteBoard: (board) => ipcRenderer.invoke('infinite:saveBoard', board),
  renameInfiniteBoard: (payload) => ipcRenderer.invoke('infinite:renameBoard', payload),
  deleteInfiniteBoard: (payload) => ipcRenderer.invoke('infinite:deleteBoard', payload),
  getInfiniteThumbnail: (payload) => ipcRenderer.invoke('infinite:thumbnail', payload),
  pickInfiniteImage: () => ipcRenderer.invoke('infinite:pickImage'),
  probeInfiniteImage: (payload) => ipcRenderer.invoke('infinite:probeImage', payload),
  runInfiniteNode: (payload) => ipcRenderer.invoke('infinite:runNode', payload),
  archiveInfiniteLocalFilm: (payload) => ipcRenderer.invoke('infinite:archiveLocalFilm', payload),
  refreshInfiniteRemoteTask: (payload) => ipcRenderer.invoke('infinite:refreshRemoteTask', payload),
  abandonInfiniteRemoteTask: (payload) => ipcRenderer.invoke('infinite:abandonRemoteTask', payload),
  cancelInfiniteNode: (payload) => ipcRenderer.invoke('infinite:cancelNode', payload),
  onInfiniteNodeProgress: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('infinite:node_progress', handler);
    return () => ipcRenderer.removeListener('infinite:node_progress', handler);
  },
  saveInfiniteSnapshot: (payload) => ipcRenderer.invoke('infinite:saveSnapshot', payload),
  pickStage3dModel: () => ipcRenderer.invoke('stage3d:pickModelFile'),
  exportStage3dPackage: (payload) => ipcRenderer.invoke('stage3d:exportPackage', payload),
  syncSopToInfiniteBoard: (payload) => ipcRenderer.invoke('dual-loop:syncSopToBoard', payload || {}),
  writeBackInfiniteCards: (payload) => ipcRenderer.invoke('dual-loop:writeBackCards', payload || {}),
  readSopFile: (payload) => ipcRenderer.invoke('dual-loop:readSopFile', payload || {}),

  listSops: () => ipcRenderer.invoke('sop:list'),
  saveSop: (payload) => ipcRenderer.invoke('sop:save', payload),
  cloneSop: (payload) => ipcRenderer.invoke('sop:clone', payload),
  deleteSop: (payload) => ipcRenderer.invoke('sop:delete', payload),
  createBlankSop: (payload) => ipcRenderer.invoke('sop:createBlank', payload),
  importSopFile: () => ipcRenderer.invoke('sop:importFile'),
  exportSopFile: (payload) => ipcRenderer.invoke('sop:exportFile', payload),
  pickCustomWorkflowDir: () => ipcRenderer.invoke('sop:pickCustomDir'),
  listMarketplaceSops: () => ipcRenderer.invoke('sop:marketList'),
  installMarketplaceSop: (payload) => ipcRenderer.invoke('sop:marketInstall', payload),
  getSopShareUrl: (payload) => ipcRenderer.invoke('sop:shareUrl', payload),
  listSopVersions: (payload) => ipcRenderer.invoke('sop:history:list', payload || {}),
  snapshotSopVersion: (payload) => ipcRenderer.invoke('sop:history:snapshot', payload || {}),
  diffSopVersions: (payload) => ipcRenderer.invoke('sop:history:diff', payload || {}),
  restoreSopVersion: (payload) => ipcRenderer.invoke('sop:history:restore', payload || {}),
  getSopReviewLog: (payload) => ipcRenderer.invoke('sop:history:reviewLog', payload || {}),
  setSopVersionEstimatedCost: (payload) => ipcRenderer.invoke('sop:history:setEstimatedCost', payload || {}),
  exportSopDeliveryPackage: (payload) => ipcRenderer.invoke('sop:delivery:export', payload || {}),

  listExtensions: () => ipcRenderer.invoke('ext:list'),
  installExtension: (payload) => ipcRenderer.invoke('ext:install', payload),
  pickAndInstallExtension: () => ipcRenderer.invoke('ext:pickAndInstall'),
  toggleExtension: (payload) => ipcRenderer.invoke('ext:toggle', payload),
  removeExtension: (payload) => ipcRenderer.invoke('ext:remove', payload),

  verifyGiftCode: (code) => ipcRenderer.invoke('gift:verify', code),
  clearGiftCode: () => ipcRenderer.invoke('gift:clear'),

  assistAgent: (payload) => ipcRenderer.invoke('director:agentChat', payload),
  runAgentTurn: (payload) => ipcRenderer.invoke('director:agentTurn', payload),
  abortAgentTurn: (payload) => ipcRenderer.invoke('director:abortTurn', payload),
  pauseAgentTurn: (payload) => ipcRenderer.invoke('director:pauseTurn', payload),
  steerAgentTurn: (payload) => ipcRenderer.invoke('director:steerTurn', payload),
  resolveAgentPermission: (payload) => ipcRenderer.invoke('director:resolvePermission', payload),
  respondAgentInteraction: (payload) => ipcRenderer.invoke('director:respondInteraction', payload || {}),
  getPendingAgentInteraction: (payload) => ipcRenderer.invoke('director:getPendingInteraction', payload || {}),
  translateThinking: (payload) => ipcRenderer.invoke('agent:translateThinking', payload || {}),
  getTranslatorPackStatus: () => ipcRenderer.invoke('translator:getPackStatus'),
  downloadTranslatorPack: () => ipcRenderer.invoke('translator:downloadPack'),
  cancelTranslatorPackDownload: () => ipcRenderer.invoke('translator:cancelDownload'),
  removeTranslatorPack: () => ipcRenderer.invoke('translator:removePack'),
  onTranslatorPackProgress: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('translator:packProgress', handler);
    return () => ipcRenderer.removeListener('translator:packProgress', handler);
  },
  onAgentEvent: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('agent:event', handler);
    return () => ipcRenderer.removeListener('agent:event', handler);
  },

  getCollabStatus: () => ipcRenderer.invoke('collab:getStatus'),
  startLanHost: (payload) => ipcRenderer.invoke('collab:startLanHost', payload),
  stopLanHost: () => ipcRenderer.invoke('collab:stopLanHost'),
  discoverLanRooms: () => ipcRenderer.invoke('collab:discoverLanRooms'),
  connectCollab: (payload) => ipcRenderer.invoke('collab:connect', payload),
  disconnectCollab: () => ipcRenderer.invoke('collab:disconnect'),
  saveCollabRole: (role) => ipcRenderer.invoke('collab:saveRole', role),
  publishCollabSop: (sop) => ipcRenderer.invoke('collab:publishSop', sop),
  submitCollabTask: (payload) => ipcRenderer.invoke('collab:submitTask', payload),
  onCollabEvent: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('collab:event', handler);
    return () => ipcRenderer.removeListener('collab:event', handler);
  },

  startRun: (payload) => ipcRenderer.invoke('run:start', payload),
  resumeRun: (payload) => ipcRenderer.invoke('run:resume', payload),
  cancelRun: (payload) => ipcRenderer.invoke('run:cancel', payload),
  getRunOutputs: (payload) => ipcRenderer.invoke('run:getOutputs', payload),
  listRuns: (payload) => ipcRenderer.invoke('run:list', payload),
  deleteRun: (payload) => ipcRenderer.invoke('run:delete', payload),
  pickDataFile: () => ipcRenderer.invoke('run:pickDataFile'),
  pickFolder: () => ipcRenderer.invoke('run:pickFolder'),
  exportMarkdown: (payload) => ipcRenderer.invoke('run:exportMarkdown', payload),
  onRunEvent: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('run:event', handler);
    return () => ipcRenderer.removeListener('run:event', handler);
  },

  previewBatchCsv: (payload) => ipcRenderer.invoke('batch:previewCsv', payload || {}),
  startBatchRun: (payload) => ipcRenderer.invoke('batch:start', payload || {}),
  cancelBatchRun: (payload) => ipcRenderer.invoke(
    'batch:cancel',
    typeof payload === 'string' ? { batchId: payload } : (payload || {}),
  ),
  getBatchStatus: (payload) => ipcRenderer.invoke(
    'batch:status',
    typeof payload === 'string' ? { batchId: payload } : (payload || {}),
  ),
  onBatchEvent: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('batch:event', handler);
    return () => ipcRenderer.removeListener('batch:event', handler);
  },

  readArtifactFile: (payload) => ipcRenderer.invoke('artifact:readFile', payload),
  saveArtifactFile: (payload) => ipcRenderer.invoke('artifact:saveFile', payload),

  detectCliSubscriptions: () => ipcRenderer.invoke('cli:detect'),
  launchCliLogin: (payload) => ipcRenderer.invoke('cli:login', payload),

  listProviders: () => ipcRenderer.invoke('providers:list'),
  probeProvider: (payload) => ipcRenderer.invoke('providers:probe', payload || {}),
  probeModelThinking: (payload) => ipcRenderer.invoke('providers:probeModelThinking', payload || {}),
  saveProviderConfig: (payload) => ipcRenderer.invoke('providers:saveConfig', payload || {}),
  disconnectProvider: (payload) => ipcRenderer.invoke(
    'providers:disconnect',
    typeof payload === 'string' ? { providerId: payload } : (payload || {}),
  ),
  installAcpRuntime: (payload) => ipcRenderer.invoke('providers:installAcp', payload || {}),
  loginAcpProvider: (payload) => ipcRenderer.invoke('providers:loginAcp', payload || {}),
  fetchProviderQuota: (payload) => ipcRenderer.invoke(
    'providers:fetchQuota',
    typeof payload === 'string' ? { providerId: payload } : (payload || {}),
  ),
  saveSlotBindings: (slotBindings) => ipcRenderer.invoke('providers:saveSlotBindings', slotBindings || {}),
  searchAcpRegistry: (payload) => ipcRenderer.invoke('providers:searchRegistry', payload || {}),
  saveLocalDetection: (payload) => ipcRenderer.invoke('providers:saveLocalDetection', payload || {}),
  detectLocalServices: () => ipcRenderer.invoke('providers:detectLocal'),
  getUsageSummary: (payload) => ipcRenderer.invoke(
    'usage:getSummary',
    typeof payload === 'string' ? { providerId: payload } : (payload || {}),
  ),
  onAcpInstallProgress: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('acp:installProgress', handler);
    return () => ipcRenderer.removeListener('acp:installProgress', handler);
  },
  onSwitchDemoView: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('ui:switchDemoView', handler);
    return () => ipcRenderer.removeListener('ui:switchDemoView', handler);
  },
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  getUpdateState: () => ipcRenderer.invoke('update:getState'),
  onUpdateStatus: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('update:status', handler);
    return () => ipcRenderer.removeListener('update:status', handler);
  },

  // NetGuard 出站网络守卫、Daemon、VLM 质检、NLE 导出与成本账本中心
  netGuardGet: () => ipcRenderer.invoke('netGuard:get'),
  netGuardSet: (patch) => ipcRenderer.invoke('netGuard:set', patch || {}),
  costLedgerSummary: (opts) => ipcRenderer.invoke('costLedger:summary', opts || {}),
  daemonStatus: () => ipcRenderer.invoke('daemon:status'),
  vlmQaRun: (payload) => ipcRenderer.invoke('vlm:qaRun', payload || {}),
  exportJianying: (payload) => ipcRenderer.invoke('nle:exportJianying', payload || {}),
  exportFcpxml: (payload) => ipcRenderer.invoke('nle:exportFcpxml', payload || {}),

  // ZaoWu Design Studio（品牌设计系统、活交互产物、定点批注、自评审与无损交付）
  designListSystems: (payload) => ipcRenderer.invoke('design:listSystems', payload || {}),
  designLoadShowcaseReplay: (payload) => ipcRenderer.invoke('design:loadShowcaseReplay', payload || {}),
  designListAgents: (payload) => ipcRenderer.invoke('design:listAgents', payload || {}),
  designAgentTurn: (payload) => ipcRenderer.invoke('design:agentTurn', payload || {}),
  designListSkills: (payload) => ipcRenderer.invoke('design:listSkills', payload || {}),
  designImportSkillDir: (payload) => ipcRenderer.invoke('design:importSkillDir', payload || {}),
  designPickAndImportSkillDir: () => ipcRenderer.invoke('design:pickAndImportSkillDir'),
  designRemoveSkillDir: (payload) => ipcRenderer.invoke('design:removeSkillDir', payload || {}),
  designReloadSkills: () => ipcRenderer.invoke('design:reloadSkills'),
  designSearchSkillData: (payload) => ipcRenderer.invoke('design:searchSkillData', payload || {}),
  designReadSkillRef: (payload) => ipcRenderer.invoke('design:readSkillRef', payload || {}),
  designRunSkillScript: (payload) => ipcRenderer.invoke('design:runSkillScript', payload || {}),
  designLoadConversation: () => ipcRenderer.invoke('design:loadConversation'),
  designSaveConversation: (payload) => ipcRenderer.invoke('design:saveConversation', payload || {}),
  designClearConversation: () => ipcRenderer.invoke('design:clearConversation'),
  designUndo: (payload) => ipcRenderer.invoke('design:undo', payload || {}),
  designRedo: (payload) => ipcRenderer.invoke('design:redo', payload || {}),
  designPickReferenceImages: () => ipcRenderer.invoke('design:pickReferenceImages'),
  designExtractTokens: (payload) => ipcRenderer.invoke('design:extractTokens', payload || {}),
  designListArtifacts: (payload) => ipcRenderer.invoke('design:listArtifacts', payload || {}),
  designCreateArtifact: (payload) => ipcRenderer.invoke('design:createArtifact', payload || {}),
  designUpdateArtifact: (payload) => ipcRenderer.invoke('design:updateArtifact', payload || {}),
  designRefreshArtifact: (payload) => ipcRenderer.invoke('design:refreshArtifact', payload || {}),
  designApplyTouchEditQueue: (payload) => ipcRenderer.invoke('design:applyTouchEditQueue', payload || {}),
  designGetArtifact: (payload) => ipcRenderer.invoke('design:getArtifact', payload || {}),
  designPatchElement: (payload) => ipcRenderer.invoke('design:patchElement', payload || {}),
  designApplyTweaks: (payload) => ipcRenderer.invoke('design:applyTweaks', payload || {}),
  designSelfReview: (payload) => ipcRenderer.invoke('design:selfReview', payload || {}),
  designExportHandoff: (payload) => ipcRenderer.invoke('design:exportHandoff', payload || {}),
  designImportMarkdown: (payload) => ipcRenderer.invoke('design:importMarkdown', payload || {}),
  designExportMarkdown: (payload) => ipcRenderer.invoke('design:exportDesignMarkdown', payload || {}),
  designPickMarkdownFile: () => ipcRenderer.invoke('design:pickMarkdownFile'),
  onDesignStream: (cb) => {
    const h = (_e, p) => cb?.(p);
    ipcRenderer.on('design:stream', h);
    return () => ipcRenderer.removeListener('design:stream', h);
  },

  // 合规双轨外部网页会员接力与回流（轨道 B）
  handoffPrepare: (payload) => ipcRenderer.invoke('handoff:prepare', payload || {}),
  handoffList: () => ipcRenderer.invoke('handoff:list'),
  handoffGet: (payload) => ipcRenderer.invoke('handoff:get', payload),
  handoffIngestFile: (payload) => ipcRenderer.invoke('handoff:ingestFile', payload || {}),
  handoffIngestClipboard: (payload) => ipcRenderer.invoke('handoff:ingestClipboard', payload || {}),
  handoffCancel: (payload) => ipcRenderer.invoke('handoff:cancel', payload),
  handoffOpenWatchDir: (payload) => ipcRenderer.invoke('handoff:openWatchDir', payload || {}),
  onHandoffIngested: (cb) => {
    const h = (_e, p) => cb?.(p);
    ipcRenderer.on('handoff:ingested', h);
    return () => ipcRenderer.removeListener('handoff:ingested', h);
  },
};

contextBridge.exposeInMainWorld('zaowuAPI', api);
contextBridge.exposeInMainWorld('zaowu', api);
