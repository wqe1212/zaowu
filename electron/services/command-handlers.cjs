const path = require('path');
const fs = require('fs');
const os = require('os');
const { patchSopIncrementally } = require('../../shared/sop-patch.cjs');
const { normalizeArtifactKind } = require('../../shared/live-artifact-contract.cjs');
const {
  normalizeTokens,
  serializeDesignMarkdown,
  tokensToSubtitleStyle,
} = require('../../shared/design-token-contract.cjs');
const {
  createEmptyTimelineState,
  normalizeTimelineClip,
  normalizeTimelineState,
} = require('../../shared/timeline-contract.cjs');
const {
  splitClipAtTime,
  rippleCompactVideoTrack,
  deleteClipFromTimeline,
  checkTimelineSources,
  missingClipMessage,
  timelineToEditorialDoc,
} = require('../../shared/timeline-engine.cjs');
const {
  documentToTimelineIR,
  validateEditorialExport,
  exportOpenTimelineIO,
  exportCmx3600Edl,
} = require('../../shared/editorial-interchange.cjs');
const mediaCapabilities = require('../../shared/media-capabilities.cjs');
const cliBridge = require('./cli-subscription-bridge.cjs');
const mediaGen = require('./media-gen.cjs');
const { providerQueue, resolveProviderEndpoint, shouldQueueProviderRequest } = require('./provider-queue.cjs');
const { createRemoteTaskService } = require('./remote-task-service.cjs');
const sopHistory = require('./sop-history.cjs');
const deliveryPackage = require('./delivery-package.cjs');
const boardCatalog = require('./board-catalog.cjs');
const localMediaDelivery = require('./local-media-delivery.cjs');
const { createMediaAllowlist } = require('./output-paths.cjs');
const { resolveVoiceForShot, normalizeVoiceCast } = require('../../shared/voice-cast.cjs');
const {
  executeBuildStoryboardTransaction,
  executeAutoLayoutTransaction,
  INFINITE_LANE_X,
  normalizeInfiniteKind,
  getInfiniteCardSize,
  nextBoardNodePosition,
  computeStoryboardAutoLayout,
} = require('./storyboard-transaction.cjs');

const { orderedUpstream } = require('../../shared/upstream-order.cjs');

function findInfiniteUpstream(board, targetId) {
  const edges = Array.isArray(board?.edges) ? board.edges : [];
  const nodes = Array.isArray(board?.nodes) ? board.nodes : [];
  const upNodes = orderedUpstream(nodes, edges, targetId);

  const resolveNodeImagePath = (n) => {
    if (!n) return '';
    if (n.data?.imagePath) return String(n.data.imagePath);
    if (Array.isArray(n.data?.variants) && n.data.variants.length > 0) {
      const idx = Math.min(Math.max(0, Number(n.data.selectedVariantIndex) || 0), n.data.variants.length - 1);
      if (n.data.variants[idx]?.path) return String(n.data.variants[idx].path);
    }
    if ((n.type === 'infStage3d' || n.type === 'stage3d') && n.data?.snapshotPath) {
      return String(n.data.snapshotPath);
    }
    return '';
  };

  const notes = upNodes
    .filter((n) => n.type === 'infNote' || n.type === 'note' || n.type === 'text')
    .map((n) => n.data?.content || n.data?.textResult || n.data?.prompt || '')
    .filter(Boolean);
  const refImagePaths = Array.from(new Set(
    upNodes
      .filter((n) => ['infRefImage', 'infImageGen', 'image', 'character', 'infStage3d', 'stage3d'].includes(n.type))
      .map(resolveNodeImagePath)
      .filter(Boolean),
  ));
  const videoPaths = upNodes
    .filter((n) => (n.type === 'video' || n.type === 'infVideoGen') && n.data?.videoPath)
    .map((n) => n.data.videoPath);
  const audioPaths = upNodes
    .filter((n) => n.type === 'audio' && n.data?.audioPath)
    .map((n) => n.data.audioPath);
  const upstreamAudioMode = upNodes.find((n) => n?.data?.audioMode)?.data?.audioMode || '';
  const stage3dNode = upNodes.find((n) => n.type === 'infStage3d' || n.type === 'stage3d');
  const genNode = upNodes.find((n) => n.type === 'infImageGen' || n.type === 'image' || n.type === 'character');

  let selectedGenImage = '';
  if (genNode) {
    selectedGenImage = resolveNodeImagePath(genNode);
  }

  return {
    notes,
    refImagePaths,
    videoPaths,
    audioPaths,
    audioMode: upstreamAudioMode,
    stage3d: stage3dNode ? {
      shotType: stage3dNode.data?.shotType,
      focalMm: stage3dNode.data?.focalMm,
      cameraMove: stage3dNode.data?.cameraMove,
      subjectPose: stage3dNode.data?.subjectPose,
      snapshotPath: stage3dNode.data?.snapshotPath,
      previsMp4Path: stage3dNode.data?.previsMp4Path,
      durationSec: stage3dNode.data?.durationSec,
    } : null,
    selectedGenImage,
  };
}

function createDefaultTimelineStore({ baseDir = '' } = {}) {
  const mem = new Map();
  const timelinesDir = baseDir ? path.join(path.resolve(baseDir), 'timelines') : '';

  const safeId = (projectId) => String(projectId || 'default').trim().replace(/[^a-zA-Z0-9_-]/g, '_') || 'default';
  const filePathFor = (projectId) => (timelinesDir ? path.join(timelinesDir, `${safeId(projectId)}.json`) : '');

  return {
    get(projectId = 'default') {
      const key = safeId(projectId);
      if (mem.has(key)) return JSON.parse(JSON.stringify(mem.get(key)));
      const fp = filePathFor(key);
      if (fp && fs.existsSync(fp)) {
        try {
          const parsed = normalizeTimelineState(JSON.parse(fs.readFileSync(fp, 'utf8')));
          mem.set(key, parsed);
          return JSON.parse(JSON.stringify(parsed));
        } catch {
          // 损坏文件优雅回退为空时间线
        }
      }
      const empty = createEmptyTimelineState({ projectId: key });
      mem.set(key, empty);
      return JSON.parse(JSON.stringify(empty));
    },
    set(projectId = 'default', state = {}) {
      const key = safeId(projectId);
      const next = normalizeTimelineState({ ...state, projectId: key, updatedAt: new Date().toISOString() });
      mem.set(key, next);
      const fp = filePathFor(key);
      if (fp) {
        try {
          fs.mkdirSync(path.dirname(fp), { recursive: true });
          fs.writeFileSync(fp, JSON.stringify(next, null, 2), 'utf8');
        } catch {
          // 磁盘持久化失败不阻塞内存事务
        }
      }
      return JSON.parse(JSON.stringify(next));
    },
  };
}

function createM2CommandHandlers({
  getProjectsDir,
  getSessionsDir,
  getInfiniteBoardsDir,
  getUserWorkflowsDir,
  getCustomWorkflowDir = () => '',
  getSeedWorkflowsDir = () => '',
  getConfigPath,
  cryptoCodec,
  configStore,
  getRuntimeProvider,
  resolveNodeProviderConfig = null,
  getFfmpegInfo,
  renderHtmlToPng,
  sessionObj = null,
  BrowserWindow = null,
  getMainWindow = null,
  allowMediaPathsFromObject = null,
  getPublicAppState,
  onThemeOverlay = () => {},
  projectStore,
  sessionStore,
  infiniteBoardRepo,
  infiniteRunner,
  sopRepo,
  sopMarketplace,
  runHistoryStore,
  workflowRunner,
  activeRuns = new Map(),
  onProjectsChanged = () => {},
  designStudioService = null,
  externalHandoffService = null,
  skillRegistry = null,
  directorPrevisService = null,
  timelineStore = null,
  readClipboardImage = null,
  defaultDataDir = '',
} = {}) {
  const resolveDefaultBaseDir = () => (
    defaultDataDir
      ? path.resolve(defaultDataDir)
      : path.join(os.tmpdir(), 'zaowu-command-runtime')
  );

  let lazyDesignStudio = designStudioService || null;
  let lazyHandoff = externalHandoffService || null;
  let lazySkillRegistry = skillRegistry || null;
  let lazyDirectorPrevis = directorPrevisService || null;
  let lazyTimelineStore = timelineStore || null;
  const createdLazyServices = [];

  const getDesignStudio = () => {
    if (!lazyDesignStudio) {
      const { createDesignStudioService } = require('./design-studio-service.cjs');
      lazyDesignStudio = createDesignStudioService({
        baseDir: path.join(resolveDefaultBaseDir(), 'design-studio'),
      });
    }
    return lazyDesignStudio;
  };

  const getHandoffService = () => {
    if (!lazyHandoff) {
      const { createExternalHandoffService } = require('./external-handoff-service.cjs');
      const base = path.join(resolveDefaultBaseDir(), 'handoffs');
      lazyHandoff = createExternalHandoffService({
        baseDir: base,
        assetsDir: path.join(base, '_assets'),
      });
      createdLazyServices.push(lazyHandoff);
    }
    return lazyHandoff;
  };

  const getSkillRegistry = () => {
    if (!lazySkillRegistry) {
      const { createSkillRegistry } = require('./skill-registry.cjs');
      lazySkillRegistry = createSkillRegistry({
        skillsDir: path.resolve(__dirname, '../../skills'),
      });
    }
    return lazySkillRegistry;
  };

  const getDirectorPrevis = () => {
    if (!lazyDirectorPrevis) {
      const { createDirectorPrevisService } = require('./director-previs-service.cjs');
      lazyDirectorPrevis = createDirectorPrevisService({
        baseDir: path.join(resolveDefaultBaseDir(), 'director-previs'),
      });
    }
    return lazyDirectorPrevis;
  };

  const getTimelineStore = () => {
    if (!lazyTimelineStore) {
      lazyTimelineStore = createDefaultTimelineStore({ baseDir: resolveDefaultBaseDir() });
    }
    return lazyTimelineStore;
  };

  // 真实画板 / 时间线事务快照栈（最大 50 步）
  const MAX_TX_HISTORY = 50;
  const undoStack = [];
  const redoStack = [];
  const cloneSnapshot = (val) => (val === undefined ? undefined : JSON.parse(JSON.stringify(val)));

  const pushUndoSnapshot = (entry) => {
    undoStack.push({
      scope: entry.scope,
      key: entry.key,
      label: entry.label || entry.scope,
      snapshot: cloneSnapshot(entry.snapshot),
      timestamp: new Date().toISOString(),
    });
    if (undoStack.length > MAX_TX_HISTORY) undoStack.shift();
    redoStack.length = 0;
  };

  const readScopeState = (scope, key) => {
    if (scope === 'timeline') {
      return getTimelineStore().get(key);
    }
    if (scope === 'canvas' && infiniteBoardRepo && typeof getInfiniteBoardsDir === 'function') {
      return infiniteBoardRepo.loadBoard(getInfiniteBoardsDir(), key);
    }
    return null;
  };

  const writeScopeState = (scope, key, snapshot) => {
    if (scope === 'timeline') {
      return getTimelineStore().set(key, snapshot);
    }
    if (scope === 'canvas' && infiniteBoardRepo && typeof getInfiniteBoardsDir === 'function') {
      return infiniteBoardRepo.saveBoard(getInfiniteBoardsDir(), snapshot);
    }
    return snapshot;
  };

  const recordCanvasSnapshotIfPossible = (boardId, label = 'canvas.mutate') => {
    if (!infiniteBoardRepo || typeof getInfiniteBoardsDir !== 'function') return;
    try {
      const board = infiniteBoardRepo.loadBoard(getInfiniteBoardsDir(), boardId || 'default-board');
      pushUndoSnapshot({ scope: 'canvas', key: board.id || boardId || 'default-board', label, snapshot: board });
    } catch {
      // 忽略快照读取异常
    }
  };
  const listAllSops = () => {
    const userDir = getUserWorkflowsDir();
    const seedDir = typeof getSeedWorkflowsDir === 'function' ? getSeedWorkflowsDir() : '';
    if (seedDir && sopRepo.syncSeedWorkflows) {
      sopRepo.syncSeedWorkflows(seedDir, userDir);
    }
    const dirs = [userDir];
    const customDir = typeof getCustomWorkflowDir === 'function' ? getCustomWorkflowDir() : '';
    if (customDir) dirs.push(customDir);
    return sopRepo.listWorkflows(dirs);
  };

  const resolveWorkflowFile = (filePath) => {
    const resolved = path.resolve(String(filePath || ''));
    if (!/\.sop\.json$/i.test(resolved)) throw new Error('只能操作 .sop.json 工作流文件');
    const dirs = [getUserWorkflowsDir(), typeof getCustomWorkflowDir === 'function' ? getCustomWorkflowDir() : ''].filter(Boolean);
    const inside = dirs.some((dir) => {
      const rel = path.relative(path.resolve(dir), resolved);
      return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
    });
    if (!inside) throw new Error('只能操作工作流目录内的 .sop.json 文件');
    if (!fs.existsSync(resolved)) throw new Error('工作流文件不存在');
    return resolved;
  };

  const remoteTaskService = (infiniteBoardRepo && typeof getInfiniteBoardsDir === 'function')
    ? createRemoteTaskService({
      infiniteBoardRepo,
      getBoardsDir: getInfiniteBoardsDir,
      allowMediaPathsFromObject,
    })
    : null;

  const listInfiniteBoardCatalog = ({ boardId = '', projectId = '' } = {}) => boardCatalog.listBoards({
    boardsDir: getInfiniteBoardsDir(),
    boardId,
    projectId,
    projectsDir: typeof getProjectsDir === 'function' ? getProjectsDir() : '',
    projectStore: projectStore || null,
  });

  const ensureBoardProjectAccess = (boardId, projectId = '', { attach = true } = {}) => {
    if (!projectId || !projectStore || typeof getProjectsDir !== 'function') return;
    const cleanId = infiniteBoardRepo.safeBoardId(boardId);
    const projectsDir = getProjectsDir();
    const project = projectStore.getProject(projectsDir, projectId);
    if (!project) throw new Error(`项目不存在: ${projectId}`);
    if (project.boardIds.includes(cleanId)) return;
    const owner = projectStore.findProjectByBoard(projectsDir, cleanId);
    if (owner && owner.id !== project.id) {
      throw new Error(`画布「${cleanId}」属于其他项目，禁止跨项目访问`);
    }
    const boardsDir = getInfiniteBoardsDir();
    if (fs.existsSync(path.join(boardsDir, `${cleanId}.board.json`))) {
      const board = infiniteBoardRepo.loadBoard(boardsDir, cleanId);
      if (board.projectId && board.projectId !== project.id) {
        throw new Error(`画布「${cleanId}」属于其他项目，禁止跨项目访问`);
      }
    }
    if (attach) {
      projectStore.attachBoard(projectsDir, project.id, cleanId);
      if (typeof onProjectsChanged === 'function') onProjectsChanged();
    }
  };

  return {
    // ───────── 项目管理 ─────────
    'project.list': () => projectStore.listProjects(getProjectsDir()),
    'project.get': ({ projectId }) => projectStore.getProject(getProjectsDir(), projectId),
    'project.create': (args = {}) => {
      const created = projectStore.createProject(getProjectsDir(), args);
      onProjectsChanged();
      return created;
    },
    'project.update': ({ projectId, patch } = {}) => {
      const updated = projectStore.updateProject(getProjectsDir(), projectId, patch);
      onProjectsChanged();
      return updated;
    },
    'project.delete': ({ projectId } = {}) => {
      const res = projectStore.deleteProject(getProjectsDir(), projectId);
      onProjectsChanged();
      return res;
    },
    'project.attachSession': ({ projectId, sessionId } = {}) => {
      const updated = projectStore.attachSession(getProjectsDir(), projectId, sessionId);
      const sess = sessionStore.loadSession(getSessionsDir(), sessionId);
      if (sess) {
        sessionStore.saveSession(getSessionsDir(), { ...sess, projectId: updated.id });
      }
      onProjectsChanged();
      return updated;
    },
    'project.attachBoard': ({ projectId, boardId } = {}) => {
      const updated = projectStore.attachBoard(getProjectsDir(), projectId, boardId);
      onProjectsChanged();
      return updated;
    },

    // ───────── 会话与记忆 ─────────
    'session.list': () => sessionStore.listSessions(getSessionsDir()),
    'session.create': (args = {}) => {
      const created = sessionStore.createNewSession(getSessionsDir(), args);
      const targetProjId = args.projectId || projectStore.UNGROUPED_PROJECT_ID;
      projectStore.attachSession(getProjectsDir(), targetProjId, created.id);
      onProjectsChanged();
      return created;
    },
    'session.loadPage': ({ sessionId, beforeIndex, limit } = {}) => (
      sessionStore.loadSessionPage(getSessionsDir(), sessionId, { beforeIndex, limit })
    ),
    'session.compressMemory': async ({ sessionId, keepRecent } = {}) => {
      const providerConfig = getRuntimeProvider ? getRuntimeProvider() : {};
      const targetModel = providerConfig?.workerLlmModel || providerConfig?.llmModel || '';
      const hasLive = Boolean(
        targetModel
        && (providerConfig?.baseUrl || cliBridge.parseCliTarget(providerConfig?.baseUrl, targetModel, providerConfig?.apiProtocol))
      );
      const summarizer = hasLive && workflowRunner?.callChatCompletion
        ? async ({ previousSummary, olderMessages }) => {
          const textLines = olderMessages
            .filter((m) => m && m.text)
            .map((m) => `[${m.role === 'user' ? '用户' : '助手'}]: ${String(m.text).slice(0, 600)}`)
            .join('\n');
          const res = await workflowRunner.callChatCompletion({
            baseUrl: providerConfig.baseUrl,
            apiKey: providerConfig.apiKey || '',
            model: providerConfig.workerLlmModel || providerConfig.llmModel,
            apiProtocol: providerConfig.apiProtocol || 'auto',
            customChatPath: providerConfig.customChatPath || '',
            customHeaders: providerConfig.customHeaders || '',
            sessionKey: `memo_${sessionId}`,
            systemPrompt: '你是造物对话记忆整理器。请将以下较早的创作对话历史合并压缩为简洁精准的中文记忆备忘录（保留关键项目决策、人物/画面风格要求、产出文件路径与待办事项），控制在 800 字以内。',
            userPrompt: `${previousSummary ? `【此前已有摘要】\n${previousSummary}\n\n` : ''}【新增待归档轮次】\n${textLines.slice(0, 18000)}`,
            expectJson: false,
            preferStream: false,
          });
          return workflowRunner.stripProtocolMarkers(res?.content || '').trim();
        }
        : null;

      return sessionStore.compressSessionMemory(getSessionsDir(), sessionId, {
        keepRecent,
        summarizer,
      });
    },
    'session.delete': ({ sessionId } = {}) => {
      const ok = sessionStore.deleteSession(getSessionsDir(), sessionId);
      const owner = projectStore.findProjectBySession(getProjectsDir(), sessionId);
      if (owner) {
        projectStore.detachSession(getProjectsDir(), owner.id, sessionId);
        onProjectsChanged();
      }
      return { ok };
    },

    // ───────── SOP 工作流与增量修改 (P-03 / X-24) ─────────
    'workflow.list': () => listAllSops(),
    'workflow.get': ({ sopId, sopPath } = {}) => {
      const items = listAllSops();
      const found = items.find((item) => (
        (sopPath && item.filePath === sopPath)
        || (sopId && (item.sop?.meta?.id === sopId || item.id === sopId))
      ));
      if (!found) throw new Error(`未找到工作流: ${sopId || sopPath}`);
      return found;
    },
    'workflow.createBlank': ({ name, category } = {}) => sopMarketplace.createBlankSop({
      userDir: getUserWorkflowsDir(),
      name: name || '自定义工作流',
      category: category || '自定义',
    }),
    'workflow.save': ({ filePath, sop, note } = {}) => {
      const targetPath = filePath || path.join(getUserWorkflowsDir(), `${sop?.meta?.id || `sop_${Date.now()}`}.sop.json`);
      return sopRepo.saveWorkflow(targetPath, sop, { note });
    },
    'workflow.history.list': ({ filePath } = {}) => sopHistory.listVersions(resolveWorkflowFile(filePath)),
    'workflow.history.diff': ({ filePath, fromVersion, toVersion } = {}) => (
      sopHistory.diffVersions(resolveWorkflowFile(filePath), fromVersion, toVersion)
    ),
    'workflow.history.restore': ({ filePath, version } = {}) => {
      const targetPath = resolveWorkflowFile(filePath);
      const restored = sopHistory.restoreVersion(targetPath, version);
      if (!restored.ok) return restored;
      return sopRepo.saveWorkflow(targetPath, restored.sop, { note: `回滚到 v${restored.version}` });
    },
    'workflow.delivery.export': async ({ filePath, version, artifacts = [], projectTitle = '', outDir = '', locale = '' } = {}) => {
      const targetPath = resolveWorkflowFile(filePath);
      const resolvedLocale = /^en/i.test(String(locale)) ? 'en-US' : 'zh-CN';
      const v = Number(version) || sopHistory.getLatestVersion(targetPath);
      if (!v) return { ok: false, error: resolvedLocale === 'en-US' ? 'No version snapshot yet. Save the SOP once first.' : '还没有版本快照，请先保存一次 SOP' };
      const versionRes = sopHistory.readVersion(targetPath, v);
      if (!versionRes.ok) return versionRes;
      return deliveryPackage.exportDeliveryPackage({
        projectTitle: projectTitle || versionRes.sop?.meta?.name || (resolvedLocale === 'en-US' ? 'ZaoWu Delivery' : '造物交付包'),
        sop: versionRes.sop,
        sopVersion: v,
        manifest: versionRes.manifest,
        reviewLog: sopHistory.readReviewLog(targetPath, v),
        artifacts,
        outDir: outDir || path.join(getUserWorkflowsDir(), 'deliveries'),
        locale: resolvedLocale,
      });
    },
    'workflow.patchNodes': ({ sop, sopId, sopPath, operations, persist = false } = {}) => {
      let targetSop = sop;
      let resolvedPath = sopPath || '';
      if (!targetSop && (sopId || sopPath)) {
        const items = listAllSops();
        const found = items.find((item) => (
          (sopPath && item.filePath === sopPath)
          || (sopId && (item.sop?.meta?.id === sopId || item.id === sopId))
        ));
        if (found) {
          targetSop = found.sop;
          resolvedPath = resolvedPath || found.filePath;
        }
      }
      const res = patchSopIncrementally(targetSop, operations);
      if (!res.ok) {
        throw new Error(`工作流增量修改失败：${(res.errors || []).join('；')}`);
      }
      let saveResult = null;
      if (persist && resolvedPath) {
        saveResult = sopRepo.saveWorkflow(resolvedPath, res.sop);
      }
      return {
        ok: true,
        sop: res.sop,
        changes: res.changes,
        warnings: res.warnings,
        persisted: Boolean(saveResult?.ok),
        filePath: resolvedPath,
      };
    },

    // ───────── 无限画布 CRUD 与节点执行 (P-02) ─────────
    'infinite.listBoards': ({ boardId = '', projectId = '' } = {}) => (
      listInfiniteBoardCatalog({ boardId, projectId })
    ),
    'infinite.createBoard': ({
      boardId = '',
      theme = '',
      title = '',
      category = '',
      projectId = '',
    } = {}) => {
      if (projectId && projectStore && typeof getProjectsDir === 'function') {
        if (!projectStore.getProject(getProjectsDir(), projectId)) {
          throw new Error(`项目不存在: ${projectId}`);
        }
      }
      const created = boardCatalog.createBoard(getInfiniteBoardsDir(), {
        boardId,
        theme,
        title,
        category,
        projectId,
      });
      if (projectId && projectStore && typeof getProjectsDir === 'function') {
        projectStore.attachBoard(getProjectsDir(), projectId, created.boardId);
        if (typeof onProjectsChanged === 'function') onProjectsChanged();
      }
      return { ...created, boards: listInfiniteBoardCatalog({ projectId }).boards };
    },
    'infinite.organizeBoard': ({ boardId, category = '', projectId = '' } = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      if (!boardCatalog.boardExists(boardsDir, boardId)) throw new Error(`画布不存在: ${boardId}`);
      ensureBoardProjectAccess(boardId, projectId);
      const res = boardCatalog.organizeBoard(boardsDir, { boardId, category });
      return { ...res, boards: listInfiniteBoardCatalog({ projectId }).boards };
    },
    'infinite.switchBoard': ({ boardId, projectId = '' } = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      if (!boardCatalog.boardExists(boardsDir, boardId)) throw new Error(`画布不存在: ${boardId}`);
      ensureBoardProjectAccess(boardId, projectId);
      const res = boardCatalog.switchBoard(boardsDir, { boardId, projectId });
      return { ...res, boards: listInfiniteBoardCatalog({ projectId }).boards };
    },
    'infinite.renameBoard': ({ boardId, title, projectId = '' } = {}, context = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      if (!boardCatalog.boardExists(boardsDir, boardId)) throw new Error(`画布不存在: ${boardId}`);
      ensureBoardProjectAccess(boardId, projectId);
      const source = context && context.source ? String(context.source) : 'ui';
      const res = boardCatalog.renameBoard(boardsDir, { boardId, title, source });
      return { ...res, boards: listInfiniteBoardCatalog({ projectId }).boards };
    },
    'infinite.deleteBoard': ({ boardId } = {}) => (
      infiniteBoardRepo.deleteBoard(getInfiniteBoardsDir(), boardId)
    ),
    'infinite.buildStoryboard': ({
      boardId = 'default-board',
      boardTitle = '',
      resetBoard = false,
      cards = [],
      connections = [],
      projectId = '',
      batchId = '',
      expectedRevision,
    } = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      if (projectId && projectStore) {
        ensureBoardProjectAccess(boardId, projectId, { attach: false });
      }
      const safeId = typeof infiniteBoardRepo.safeBoardId === 'function'
        ? infiniteBoardRepo.safeBoardId(boardId)
        : String(boardId || 'default-board').replace(/[^a-zA-Z0-9_-]/g, '_') || 'default-board';
      const boardFile = typeof infiniteBoardRepo.boardFilePath === 'function'
        ? infiniteBoardRepo.boardFilePath(boardsDir, safeId)
        : path.join(boardsDir, `${safeId}.board.json`);
      const prevBoard = fs.existsSync(boardFile)
        ? infiniteBoardRepo.loadBoard(boardsDir, safeId)
        : { id: safeId, title: '', nodes: [], edges: [] };
      const result = executeBuildStoryboardTransaction({
        boardsDir,
        boardId,
        repo: infiniteBoardRepo,
        payload: {
          boardTitle,
          resetBoard,
          cards,
          connections,
          projectId,
          batchId,
          expectedRevision,
        },
      });
      if (!result.idempotentReplay) {
        pushUndoSnapshot({
          scope: 'canvas',
          key: result.boardId || safeId,
          label: 'infinite.buildStoryboard',
          snapshot: prevBoard,
        });
      }
      if (!result.idempotentReplay && projectId) {
        projectStore.attachBoard(getProjectsDir(), projectId, result.boardId);
        onProjectsChanged();
      }
      return result;
    },
    'infinite.autoLayout': ({
      boardId = 'default-board',
      batchId = '',
      expectedRevision,
    } = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      const safeId = typeof infiniteBoardRepo.safeBoardId === 'function'
        ? infiniteBoardRepo.safeBoardId(boardId)
        : String(boardId || 'default-board').replace(/[^a-zA-Z0-9_-]/g, '_') || 'default-board';
      const boardFile = typeof infiniteBoardRepo.boardFilePath === 'function'
        ? infiniteBoardRepo.boardFilePath(boardsDir, safeId)
        : path.join(boardsDir, `${safeId}.board.json`);
      const prevBoard = fs.existsSync(boardFile)
        ? infiniteBoardRepo.loadBoard(boardsDir, safeId)
        : { id: safeId, title: '', nodes: [], edges: [] };
      const result = executeAutoLayoutTransaction({
        boardsDir,
        boardId,
        repo: infiniteBoardRepo,
        payload: { batchId, expectedRevision },
      });
      if (!result.idempotentReplay) {
        pushUndoSnapshot({
          scope: 'canvas',
          key: result.boardId || safeId,
          label: 'infinite.autoLayout',
          snapshot: prevBoard,
        });
      }
      return result;
    },
    'infinite.addNode': ({ boardId = 'default-board', node = {}, projectId = '' } = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      const board = infiniteBoardRepo.loadBoard(boardsDir, boardId);
      pushUndoSnapshot({ scope: 'canvas', key: board.id || boardId, label: 'infinite.addNode', snapshot: board });
      const existingIds = new Set((board.nodes || []).map((n) => n.id));
      const baseId = String(node.id || `${node.type || 'infNote'}_${Date.now().toString(36)}`);
      let id = baseId;
      let c = 2;
      while (existingIds.has(id)) {
        id = `${baseId}_${c++}`;
      }
      const allowedTypes = [
        'infNote', 'infRefImage', 'infStage3d', 'infImageGen', 'infVideoGen',
        'text', 'image', 'video', 'audio', 'character', 'stage3d', 'compose', 'note',
      ];
      const type = allowedTypes.includes(node.type) ? node.type : 'image';
      const defaultTitleMap = {
        text: '文本设定',
        image: '图片画面',
        video: '动态视频',
        audio: '配音音频',
        character: '人物形象',
        stage3d: '3D 导演机位台',
        compose: '合成成片',
        note: '创作便签',
        infImageGen: '视觉抽卡对比',
        infVideoGen: '动态视频片',
        infStage3d: '3D 导演机位台',
        infRefImage: '参考画面',
        infNote: '创作灵感便签',
      };
      const newNode = {
        id,
        type,
        position: nextBoardNodePosition(board.nodes, node.position, type, node.data?.ratio),
        data: {
          ...(type === 'compose' ? { clipOrder: 'connections' } : {}),
          title: node.data?.title || defaultTitleMap[type] || '创作节点',
          ...(node.data || {}),
        },
      };
      board.nodes = [...(board.nodes || []), newNode];
      const saved = infiniteBoardRepo.saveBoard(boardsDir, board);
      if (projectId) {
        projectStore.attachBoard(getProjectsDir(), projectId, saved.id);
        onProjectsChanged();
      }
      return { ok: true, boardId: saved.id, node: newNode, board: saved };
    },
    'infinite.updateBoardMeta': async ({ boardId = 'default-board', patch = {} } = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      const board = await infiniteBoardRepo.loadBoardAsync(boardsDir, boardId);
      const next = { ...board };
      if (patch && typeof patch === 'object') {
        if (patch.voiceCast !== undefined) next.voiceCast = patch.voiceCast;
        if (patch.audioMode !== undefined) next.audioMode = patch.audioMode;
        if (patch.title !== undefined) {
          const nextTitle = String(patch.title || next.title || '');
          if (next.titleLocked === true && nextTitle !== String(next.title || '')) {
            const err = new Error('画布标题已由创作者手动锁定，禁止覆盖');
            err.code = 'BOARD_TITLE_LOCKED';
            throw err;
          }
          if (next.titleLocked !== true) next.title = nextTitle;
        }
      }
      const saved = await infiniteBoardRepo.saveBoardAsync(boardsDir, next);
      return { ok: true, boardId: saved.id, board: saved };
    },
    'infinite.updateNode': ({ boardId = 'default-board', nodeId, patch = {} } = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      const board = infiniteBoardRepo.loadBoard(boardsDir, boardId);
      const idx = (board.nodes || []).findIndex((n) => n.id === nodeId);
      if (idx < 0) throw new Error(`无限画布 ${board.id} 中未找到节点 ${nodeId}`);
      pushUndoSnapshot({ scope: 'canvas', key: board.id || boardId, label: 'infinite.updateNode', snapshot: board });
      const cur = board.nodes[idx];
      const nextPosition = patch.position && Number.isFinite(Number(patch.position.x)) && Number.isFinite(Number(patch.position.y))
        ? { x: Number(patch.position.x), y: Number(patch.position.y) }
        : cur.position;
      const { position: _p, data: patchData, ...restFlat } = patch || {};
      const nextNode = {
        ...cur,
        position: nextPosition,
        data: {
          ...(cur.data || {}),
          ...restFlat,
          ...(patchData && typeof patchData === 'object' ? patchData : {}),
        },
      };
      if (cur.type === 'compose') {
        if (nextNode.data.videoPath !== cur.data?.videoPath || nextNode.data.localFilm !== cur.data?.localFilm) {
          throw localMediaDelivery.failure('ARCHIVE_VERIFICATION_REQUIRED', '已有成片请使用 compose + localVideoPath 验证归档，不能仅修改路径或完成文案。');
        }
        if (nextNode.data.status === 'done' && !nextNode.data.videoPath) {
          throw localMediaDelivery.failure('ARCHIVE_VERIFICATION_REQUIRED', '尚无已验证成片，请提供 localVideoPath 归档已有视频，或连入视频卡合成。');
        }
      }
      board.nodes[idx] = nextNode;
      const saved = infiniteBoardRepo.saveBoard(boardsDir, board);
      return { ok: true, boardId: saved.id, node: nextNode, board: saved };
    },
    'infinite.deleteNode': ({ boardId = 'default-board', nodeId } = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      const board = infiniteBoardRepo.loadBoard(boardsDir, boardId);
      const before = (board.nodes || []).length;
      const nextNodes = (board.nodes || []).filter((n) => n.id !== nodeId);
      if (nextNodes.length === before) throw new Error(`未找到待删除节点 ${nodeId}`);
      pushUndoSnapshot({ scope: 'canvas', key: board.id || boardId, label: 'infinite.deleteNode', snapshot: board });
      board.nodes = nextNodes;
      board.edges = (board.edges || []).filter((e) => e.source !== nodeId && e.target !== nodeId);
      const saved = infiniteBoardRepo.saveBoard(boardsDir, board);
      return { ok: true, boardId: saved.id, deletedNodeId: nodeId, board: saved };
    },
    'infinite.connectNodes': ({ boardId = 'default-board', sourceNodeId, targetNodeId, label = '' } = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      const board = infiniteBoardRepo.loadBoard(boardsDir, boardId);
      const hasSrc = (board.nodes || []).some((n) => n.id === sourceNodeId);
      const hasTgt = (board.nodes || []).some((n) => n.id === targetNodeId);
      if (!hasSrc || !hasTgt) {
        throw new Error(`连线端点不存在：${!hasSrc ? sourceNodeId : targetNodeId}`);
      }
      if (sourceNodeId === targetNodeId) {
        throw new Error('不能把节点连向自身');
      }
      const dup = (board.edges || []).find((e) => e.source === sourceNodeId && e.target === targetNodeId);
      let createdEdge = null;
      if (!dup) {
        pushUndoSnapshot({ scope: 'canvas', key: board.id || boardId, label: 'infinite.connectNodes', snapshot: board });
        createdEdge = {
          id: `ie_${sourceNodeId}_${targetNodeId}_${Date.now().toString(36)}`,
          source: sourceNodeId,
          target: targetNodeId,
          label: String(label || ''),
        };
        board.edges = [...(board.edges || []), createdEdge];
      }
      const saved = infiniteBoardRepo.saveBoard(boardsDir, board);
      return {
        ok: true,
        alreadyConnected: Boolean(dup),
        edge: dup || createdEdge,
        boardId: saved.id,
        board: saved,
      };
    },
    'infinite.generateNode': async ({
      boardId = 'default-board',
      nodeId,
      mode = '',
      localVideoPath = '',
      generationMode = '',
      route = '',
      prompt = '',
      cameraMove = '',
      count = 1,
      ratio = '',
      resolution = '',
      duration,
      generateAudio,
      model = '',
      modelProviderId = '',
      forceLocal = false,
      forceNewSubmit = false,
      maxAsyncBudgetMs = undefined,
      onProgress = null,
      fetchImpl = undefined,
      abortSignal = null,
    } = {}, context = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      const board = infiniteBoardRepo.loadBoard(boardsDir, boardId);
      const idx = (board.nodes || []).findIndex((n) => n.id === nodeId);
      if (idx < 0) throw new Error(`未找到目标画布节点 ${nodeId}`);
      const target = board.nodes[idx];
      if (localVideoPath) {
        let sourceSessionId = '';
        let allowlist;
        if (context.source === 'agent') {
          sourceSessionId = String(context.chatId || '').trim();
          if (!sourceSessionId || !context.outDir) throw localMediaDelivery.failure('ARCHIVE_SCOPE_MISSING', '归档缺少原会话与输出目录，请回到原会话重试。');
          const sourceSession = sessionStore?.loadSession(getSessionsDir(), sourceSessionId);
          if (!sourceSession || !board.projectId || sourceSession.projectId !== board.projectId) throw localMediaDelivery.failure('PROJECT_MISMATCH', '会话与画布不属于同一项目，已阻止跨项目归档。');
          allowlist = createMediaAllowlist([context.outDir]);
        } else {
          if (context.source !== 'ui' || path.resolve(context.approvedFilePath || '') !== path.resolve(localVideoPath)) throw localMediaDelivery.failure('ARCHIVE_SCOPE_MISSING', '请通过桌面文件选择器选择要归档的本地成片。');
          allowlist = createMediaAllowlist([context.approvedFilePath]);
        }
        const result = await localMediaDelivery.archiveLocalFilm({ boardsDir, boardId: board.id, nodeId, filePath: localVideoPath, projectId: board.projectId || '', sourceSessionId, allowlist, ffmpegInfo: getFfmpegInfo?.() || {}, repo: infiniteBoardRepo });
        allowMediaPathsFromObject?.(result);
        return result;
      }
      const up = findInfiniteUpstream(board, nodeId);
      if (typeof allowMediaPathsFromObject === 'function') {
        try {
          allowMediaPathsFromObject(target);
          allowMediaPathsFromObject(up);
        } catch {}
      }

      const effOnProgress = typeof context?.onProgress === 'function'
        ? context.onProgress
        : (typeof onProgress === 'function' ? onProgress : null);
      const effAbortSignal = context?.abortSignal || abortSignal || null;

      const sendWindowProgress = (payload = {}) => {
        const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
        if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return;
        try {
          win.webContents?.send?.('infinite:node_progress', {
            boardId,
            nodeId,
            ...payload,
          });
        } catch {}
      };

      const emitNodeProgress = (prog = {}) => {
        const raw = typeof prog === 'string'
          ? { message: prog }
          : (prog && typeof prog === 'object' ? prog : {});
        const normPct = typeof raw.progress === 'number'
          ? raw.progress
          : (typeof raw.percent === 'number'
            ? raw.percent
            : (typeof raw.progressPercent === 'number' ? raw.progressPercent : null));
        const normStage = String(raw.stage || raw.phase || 'processing').trim();
        const normMsg = String(raw.message || raw.progressText || '').trim();
        sendWindowProgress({
          status: 'running',
          isBusy: true,
          stage: normStage,
          progress: normPct,
          ...(raw.queuePosition !== undefined ? { queuePosition: raw.queuePosition } : {}),
          ...(raw.elapsedSec !== undefined ? { elapsedSec: raw.elapsedSec } : {}),
          message: normMsg,
        });
        if (typeof effOnProgress === 'function') {
          try {
            effOnProgress({
              stage: normStage,
              progress: normPct,
              ...(raw.queuePosition !== undefined ? { queuePosition: raw.queuePosition } : {}),
              ...(raw.elapsedSec !== undefined ? { elapsedSec: raw.elapsedSec } : {}),
              message: normMsg,
              progressText: normMsg,
              progressPercent: normPct,
            });
          } catch {}
        }
      };

      const commitNode = (dataPatch) => {
        const fresh = infiniteBoardRepo.loadBoard(boardsDir, boardId);
        const i = (fresh.nodes || []).findIndex((n) => n.id === nodeId);
        if (i < 0) throw new Error(`目标画布节点 ${nodeId} 已被删除，生成结果未写入`);
        fresh.nodes[i] = { ...fresh.nodes[i], data: { ...(fresh.nodes[i].data || {}), ...dataPatch } };
        const saved = infiniteBoardRepo.saveBoard(boardsDir, fresh);
        if (typeof allowMediaPathsFromObject === 'function') {
          try { allowMediaPathsFromObject(saved); } catch {}
        }
        return saved;
      };
      const resolvedMode = mode || (target.type === 'video' || target.type === 'infVideoGen'
        ? 'video'
        : target.type === 'text'
          ? 'text'
          : target.type === 'audio'
            ? 'audio'
            : target.type === 'compose'
              ? 'compose'
              : 'image');

      const effectivePrompt = prompt || target.data?.prompt || '';
      const effectiveRatio = String(ratio || target.data?.ratio || '16:9').trim() || '16:9';
      const effectiveResolution = String(resolution || target.data?.resolution || '').trim();
      const effectiveGenMode = String(generationMode || target.data?.mode || '').trim();
      const effectiveModel = String(model || target.data?.model || '').trim();
      const effectiveProviderId = String(modelProviderId || target.data?.modelProviderId || '').trim();
      const effectiveDuration = (duration !== undefined && duration !== null && duration !== '')
        ? Number(duration)
        : (target.data?.duration !== undefined ? Number(target.data.duration) : 4);
      const effectiveGenerateAudio = generateAudio !== undefined
        ? Boolean(generateAudio)
        : Boolean(target.data?.generateAudio);

      const buildNodeProviderCfg = (kind) => {
        const base = { ...(getRuntimeProvider ? getRuntimeProvider() : {}) };
        if (typeof resolveNodeProviderConfig === 'function' && (effectiveModel || effectiveProviderId)) {
          const resolved = resolveNodeProviderConfig({
            kind,
            model: effectiveModel,
            modelProviderId: effectiveProviderId,
          });
          if (resolved && typeof resolved === 'object') {
            if (kind === 'audio') {
              if (resolved.providerId || effectiveProviderId) base.ttsProviderId = resolved.providerId || effectiveProviderId;
              if (resolved.providerName) base.ttsProviderName = resolved.providerName;
              if (resolved.baseUrl !== undefined) base.ttsBaseUrl = resolved.baseUrl;
              if (resolved.apiKey !== undefined) base.ttsApiKey = resolved.apiKey;
              if (resolved.customHeaders !== undefined) base.ttsCustomHeaders = resolved.customHeaders;
              if (resolved.ttsProtocol !== undefined) base.ttsProtocol = resolved.ttsProtocol;
              if (resolved.ttsVoiceId !== undefined) base.ttsVoiceId = resolved.ttsVoiceId;
              if (resolved.ttsEndpoint !== undefined) base.ttsEndpoint = resolved.ttsEndpoint;
              if (resolved.ttsEmotion !== undefined) base.ttsEmotion = resolved.ttsEmotion;
              if (resolved.defaultVoiceId !== undefined && !base.ttsVoiceId) base.ttsVoiceId = resolved.defaultVoiceId;
              if (resolved.speed !== undefined) base.ttsSpeed = resolved.speed;
            } else {
              Object.assign(base, resolved);
            }
          }
        }
        if (effectiveModel) {
          if (kind === 'video') base.videoModel = effectiveModel;
          else if (kind === 'audio') base.ttsModel = effectiveModel;
          else base.imageModel = effectiveModel;
        }
        return base;
      };

      const existingRemoteTask = target.data?.remoteTask;
      if (!forceNewSubmit && existingRemoteTask && String(existingRemoteTask.taskId || '').trim()) {
        const refreshKind = resolvedMode === 'video' ? 'video' : 'image';
        const refreshed = await remoteTaskService.refreshRemoteTask({
          boardId: board.id,
          nodeId,
          providerConfig: buildNodeProviderCfg(refreshKind),
          outDir: boardsDir,
          ffprobePath: getFfmpegInfo ? (getFfmpegInfo()?.ffprobePath || '') : '',
          ...(fetchImpl ? { fetchImpl } : {}),
          emit: (payload) => sendWindowProgress(payload),
        });
        if (refreshed.state === 'done') {
          return {
            ...refreshed,
            ok: true,
            pendingRemote: false,
            status: 'done',
            boardId: board.id,
            nodeId,
            board: refreshed.board,
            alreadyCommitted: true,
          };
        }
        if (refreshed.state === 'pending') {
          const rt = refreshed.remoteTask || existingRemoteTask;
          return {
            ok: true,
            pendingRemote: true,
            status: 'remote_pending',
            boardId: board.id,
            nodeId,
            taskId: rt.taskId || existingRemoteTask.taskId,
            queuePosition: rt.queuePosition ?? null,
            elapsedSec: rt.elapsedSec ?? 0,
            progress: rt.progress ?? null,
            model: rt.model || effectiveModel,
            remoteTask: rt,
            message: '该节点已有上游任务正在排队/渲染，已续查原任务，未重复提交。',
            board: refreshed.board,
          };
        }
        if (refreshed.state === 'stale') {
          throw new Error('检测到渠道或模型已切换，旧上游任务已作废；请手动重新生成。');
        }
        // failed / expired 已由服务清理 remoteTask，继续允许用户重新提交。
      }

      const handleTaskSubmitted = (meta = {}) => {
        try {
          const rt = mediaGen.normalizeRemoteTask(meta);
          if (!rt.taskId) return;
          commitNode({ remoteTask: rt });
          sendWindowProgress({
            status: 'running',
            isBusy: true,
            stage: 'submitted',
            progress: rt.progress ?? null,
            ...(rt.queuePosition !== undefined ? { queuePosition: rt.queuePosition } : {}),
            ...(rt.elapsedSec !== undefined ? { elapsedSec: rt.elapsedSec } : {}),
            message: `上游任务已受理（任务号 ${String(rt.taskId).slice(-6)}），正在排队 / 渲染…`,
            remoteTask: rt,
          });
        } catch {}
      };

      const useMediaQueue = (kind, providerCfg, runFn) => {
        const targetInfo = resolveProviderEndpoint({ kind, providerConfig: providerCfg });
        return providerQueue.run({
          providerKey: targetInfo.providerKey,
          maxConcurrency: targetInfo.maxConcurrency,
          signal: effAbortSignal,
          onQueued: ({ ahead }) => {
            const text = `本机单卡排队中（前方 ${ahead} 个任务）…`;
            try {
              commitNode({
                status: 'running',
                isBusy: true,
                busyText: text,
                busyPercent: null,
                busyStage: 'local_queued',
                errorText: '',
              });
            } catch {}
            sendWindowProgress({
              status: 'running',
              isBusy: true,
              stage: 'local_queued',
              progress: null,
              message: text,
            });
          },
          taskFn: runFn,
        });
      };

      const initBusyText = resolvedMode === 'video'
        ? '已提交视频生成任务…'
        : resolvedMode === 'audio'
          ? '正在生成语音配音…'
          : resolvedMode === 'compose'
            ? '正在拼接合成成片…'
            : resolvedMode === 'text'
              ? '正在生成文案脚本…'
              : '已提交生成任务…';

      commitNode({
        status: 'running',
        isBusy: true,
        busyText: initBusyText,
        busyPercent: null,
        busyStage: 'submitted',
        errorText: '',
        remoteTask: null,
      });
      sendWindowProgress({
        status: 'running',
        isBusy: true,
        stage: 'submitted',
        progress: null,
        message: initBusyText,
      });

      try {
        if (resolvedMode === 'text') {
          const res = await infiniteRunner.runInfiniteTextGen({
            prompt: effectivePrompt || target.data?.content || '',
            refTexts: up.notes,
            providerConfig: getRuntimeProvider ? getRuntimeProvider() : {},
            ...(effAbortSignal ? { abortSignal: effAbortSignal } : {}),
          });
          const saved = commitNode({
            status: 'done',
            isBusy: false,
            busyText: '',
            busyPercent: null,
            busyStage: '',
            errorText: '',
            textResult: res.text,
            modelUsed: res.modelUsed,
          });
          return { ...res, boardId: saved.id, nodeId, board: saved };
        }

        if (resolvedMode === 'audio') {
          const linkedProject = (typeof projectStore?.findProjectByBoard === 'function' && typeof getProjectsDir === 'function')
            ? projectStore.findProjectByBoard(getProjectsDir(), board.id)
            : null;
          const projCast = normalizeVoiceCast(linkedProject?.voiceCast);
          const boardCast = normalizeVoiceCast(board?.voiceCast);
          const effectiveCast = projCast.length > 0 ? projCast : boardCast;
          const roleHint = target.data?.roleName || target.data?.speaker || target.data?.title || '';
          const castHit = resolveVoiceForShot({ roleName: roleHint, voice: target.data?.voice || '' }, effectiveCast);
          let audioCfg = buildNodeProviderCfg('audio');
          if (!effectiveProviderId && castHit.matched && castHit.providerId && typeof resolveNodeProviderConfig === 'function') {
            const castResolved = resolveNodeProviderConfig({
              kind: 'audio',
              model: castHit.modelId || effectiveModel,
              modelProviderId: castHit.providerId,
            });
            if (castResolved && typeof castResolved === 'object') {
              audioCfg = {
                ...audioCfg,
                ttsProviderId: castResolved.providerId || castHit.providerId,
                ...(castResolved.providerName ? { ttsProviderName: castResolved.providerName } : {}),
                ...(castResolved.baseUrl !== undefined ? { ttsBaseUrl: castResolved.baseUrl } : {}),
                ...(castResolved.apiKey !== undefined ? { ttsApiKey: castResolved.apiKey } : {}),
                ...(castResolved.customHeaders !== undefined ? { ttsCustomHeaders: castResolved.customHeaders } : {}),
                ...(castResolved.ttsProtocol !== undefined ? { ttsProtocol: castResolved.ttsProtocol } : {}),
                ...(castResolved.ttsVoiceId !== undefined ? { ttsVoiceId: castResolved.ttsVoiceId } : {}),
                ...(castResolved.ttsEndpoint !== undefined ? { ttsEndpoint: castResolved.ttsEndpoint } : {}),
                ...(castResolved.ttsEmotion !== undefined ? { ttsEmotion: castResolved.ttsEmotion } : {}),
                ...(castHit.modelId ? { ttsModel: castHit.modelId } : {}),
              };
            }
          }
          const res = await infiniteRunner.runInfiniteAudioGen({
            forceNewSubmit,
            boardId: board.id,
            nodeId,
            text: effectivePrompt || up.notes.join('；'),
            voice: target.data?.voice || '',
            roleName: roleHint,
            voiceCast: effectiveCast,
            outDir: boardsDir,
            providerConfig: audioCfg,
            ffmpegInfo: getFfmpegInfo ? getFfmpegInfo() : { ok: false },
            ...(effAbortSignal ? { abortSignal: effAbortSignal } : {}),
          });
          if (typeof allowMediaPathsFromObject === 'function') {
            try { allowMediaPathsFromObject(res); } catch {}
          }
          const saved = commitNode({
            status: 'done',
            isBusy: false,
            busyText: '',
            busyPercent: null,
            busyStage: '',
            errorText: '',
            audioPath: res.audioPath,
            durationSec: res.durationSec,
            engineUsed: res.engineUsed,
          });
          return { ...res, boardId: saved.id, nodeId, board: saved };
        }

        if (resolvedMode === 'compose') {
          const linkedProject = (typeof projectStore?.findProjectByBoard === 'function' && typeof getProjectsDir === 'function')
            ? projectStore.findProjectByBoard(getProjectsDir(), board.id)
            : null;
          const composeAudioMode = target.data?.audioMode
            || up.audioMode
            || linkedProject?.audioMode
            || board?.audioMode
            || '';
          const hdSize = { '16:9': '1920x1080', '9:16': '1080x1920', '1:1': '1080x1080',
            '4:3': '1440x1080', '3:4': '1080x1440' }[effectiveRatio];
          const res = await infiniteRunner.runInfiniteComposeGen({
            boardId: board.id,
            nodeId,
            videoPaths: up.videoPaths,
            audioPaths: up.audioPaths,
            audioMode: composeAudioMode,
            aspectRatio: /^1080p$/i.test(effectiveResolution) && hdSize ? hdSize : effectiveRatio,
            outDir: boardsDir,
            ffmpegInfo: getFfmpegInfo ? getFfmpegInfo() : { ok: false },
            ...(effAbortSignal ? { abortSignal: effAbortSignal } : {}),
            onProgress: emitNodeProgress,
          });
          if (typeof allowMediaPathsFromObject === 'function') {
            try { allowMediaPathsFromObject(res); } catch {}
          }
          const saved = commitNode({
            status: 'done',
            isBusy: false,
            busyText: '',
            busyPercent: null,
            busyStage: '',
            errorText: '',
            remoteTask: null,
            videoPath: res.videoPath,
          });
          return { ...res, boardId: saved.id, nodeId, board: saved };
        }

        if (resolvedMode === 'video') {
          let orderedImgs = up.refImagePaths.length > 0
            ? [...up.refImagePaths]
            : (up.selectedGenImage ? [up.selectedGenImage] : []);
          if (target.data?.swapFrames && orderedImgs.length >= 2) {
            orderedImgs = [orderedImgs[1], orderedImgs[0], ...orderedImgs.slice(2)];
          }
          const firstFramePath = orderedImgs[0] || up.stage3d?.snapshotPath || '';
          const lastFramePath = (effectiveGenMode === 'i2v_first_last' && orderedImgs.length >= 2) ? orderedImgs[1] : '';
          const providerCfg = buildNodeProviderCfg('video');
          const resolvedVideoRoute = String(
            route || target.data?.route || ((effectiveModel || effectiveGenMode) ? 'model' : 'motion'),
          ).trim() || 'motion';
          const runVideoOnce = () => infiniteRunner.runInfiniteVideoNode({
            forceNewSubmit,
            boardId: board.id,
            nodeId,
            route: resolvedVideoRoute,
            videoMode: effectiveGenMode,
            sourceImagePath: firstFramePath,
            firstFramePath,
            lastFramePath,
            refImagePaths: orderedImgs,
            cameraMove: cameraMove || up.stage3d?.cameraMove || '缓慢前推（Dolly In）',
            prompt: [effectivePrompt, ...up.notes].filter(Boolean).join('；'),
            aspectRatio: effectiveRatio,
            resolution: effectiveResolution || '720p',
            duration: effectiveDuration,
            generateAudio: effectiveGenerateAudio,
            modelProviderId: effectiveProviderId,
            forceLocal: Boolean(forceLocal),
            outDir: boardsDir,
            providerConfig: providerCfg,
            ffmpegInfo: getFfmpegInfo ? getFfmpegInfo() : { ok: false },
            renderHtmlToPng,
            sessionObj,
            BrowserWindow,
            ...(effAbortSignal ? { abortSignal: effAbortSignal } : {}),
            onProgress: emitNodeProgress,
            onTaskSubmitted: handleTaskSubmitted,
            ...(fetchImpl ? { fetchImpl } : {}),
            ...(Number(maxAsyncBudgetMs) > 0 ? { maxAsyncBudgetMs: Number(maxAsyncBudgetMs) } : {}),
          });
          const res = (resolvedVideoRoute === 'model' && !forceLocal && shouldQueueProviderRequest({ kind: 'video', providerConfig: providerCfg }))
            ? await useMediaQueue('video', providerCfg, runVideoOnce)
            : await runVideoOnce();
          if (typeof allowMediaPathsFromObject === 'function') {
            try { allowMediaPathsFromObject(res); } catch {}
          }
          const saved = commitNode({
            status: 'done',
            isBusy: false,
            busyText: '',
            busyPercent: null,
            busyStage: '',
            errorText: '',
            remoteTask: null,
            videoPath: res.videoPath,
            durationSec: res.durationSec,
            badgeText: res.badgeText || '',
            ratio: effectiveRatio,
            resolution: effectiveResolution || target.data?.resolution || '720p',
            mode: effectiveGenMode || target.data?.mode || '',
            model: effectiveModel || target.data?.model || '',
            modelProviderId: effectiveProviderId || target.data?.modelProviderId || '',
            generateAudio: effectiveGenerateAudio,
            route: resolvedVideoRoute,
          });
          return { ...res, boardId: saved.id, nodeId, board: saved };
        }

        const combinedPrompt = [effectivePrompt, ...up.notes].filter(Boolean).join('；');
        const imgProviderCfg = buildNodeProviderCfg('image');
        const runImageOnce = () => infiniteRunner.runInfiniteImageDraw({
          forceNewSubmit,
          boardId: board.id,
          nodeId,
          prompt: combinedPrompt,
          mode: effectiveGenMode,
          refImagePaths: up.refImagePaths,
          stage3d: up.stage3d,
          count: Number(count) > 0 ? Number(count) : 2,
          aspectRatio: effectiveRatio,
          resolution: effectiveResolution,
          modelProviderId: effectiveProviderId,
          forceLocal: Boolean(forceLocal),
          outDir: boardsDir,
          providerConfig: imgProviderCfg,
          renderHtmlToPng,
          sessionObj,
          BrowserWindow,
          ...(effAbortSignal ? { abortSignal: effAbortSignal } : {}),
          onProgress: emitNodeProgress,
          onTaskSubmitted: handleTaskSubmitted,
          ...(fetchImpl ? { fetchImpl } : {}),
          ...(Number(maxAsyncBudgetMs) > 0 ? { maxAsyncBudgetMs: Number(maxAsyncBudgetMs) } : {}),
        });
        const hasRemoteImageTarget = Boolean(
          !forceLocal
          && (effectiveModel || imgProviderCfg.imageModel)
          && (imgProviderCfg.imageBaseUrl || imgProviderCfg.baseUrl || cliBridge.parseWebSessionTarget(imgProviderCfg.imageBaseUrl || imgProviderCfg.baseUrl, effectiveModel || imgProviderCfg.imageModel)),
        );
        const res = (hasRemoteImageTarget && shouldQueueProviderRequest({ kind: 'image', providerConfig: imgProviderCfg }))
          ? await useMediaQueue('image', imgProviderCfg, runImageOnce)
          : await runImageOnce();
        if (typeof allowMediaPathsFromObject === 'function') {
          try { allowMediaPathsFromObject(res); } catch {}
        }
        const firstImgPath = res.variants?.[0]?.path || target.data?.imagePath || '';
        const probedDims = (Number(res.actualWidth) > 0 && Number(res.actualHeight) > 0)
          ? { width: Number(res.actualWidth), height: Number(res.actualHeight) }
          : (firstImgPath ? mediaGen.probeLocalImageDimensions(firstImgPath) : null);
        const actualWidth = Number(probedDims?.width) || 0;
        const actualHeight = Number(probedDims?.height) || 0;
        const persistedRatio = (effectiveRatio === 'match_input' && actualWidth > 0 && actualHeight > 0)
          ? mediaCapabilities.closestStandardRatio(actualWidth, actualHeight)
          : effectiveRatio;
        const saved = commitNode({
          status: 'done',
          prompt: combinedPrompt || target.data?.prompt || '',
          isBusy: false,
          busyText: '',
          busyPercent: null,
          busyStage: '',
          errorText: '',
          remoteTask: null,
          imagePath: firstImgPath,
          variants: res.variants || [],
          selectedVariantIndex: 0,
          ratio: persistedRatio,
          ...(actualWidth > 0 && actualHeight > 0 ? { actualWidth, actualHeight } : {}),
          resolution: effectiveResolution || target.data?.resolution || '',
          mode: effectiveGenMode || target.data?.mode || '',
          model: effectiveModel || target.data?.model || '',
          modelProviderId: effectiveProviderId || target.data?.modelProviderId || '',
        });
        return {
          ...res,
          ...(actualWidth > 0 && actualHeight > 0 ? { actualWidth, actualHeight } : {}),
          boardId: saved.id,
          nodeId,
          board: saved,
        };
      } catch (err) {
        const pendingRemote = mediaGen.isRemotePendingError(err) || err?.pendingRemote === true;
        const isAbort = Boolean(err?.aborted || err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || effAbortSignal?.aborted);
        let upstreamHost = '';
        try {
          const cfgForErr = buildNodeProviderCfg(resolvedMode === 'video' ? 'video' : 'image');
          const raw = cfgForErr?.videoBaseUrl || cfgForErr?.imageBaseUrl || cfgForErr?.baseUrl || '';
          upstreamHost = raw ? new URL(raw).host : '';
        } catch {}
        const rawErrText = String(err?.message || '生成失败').trim();
        const errStatus = Number(err?.httpStatus || err?.status || 0);
        const cleanErr = (!upstreamHost || rawErrText.includes(upstreamHost))
          ? rawErrText
          : `${rawErrText}（渠道：${upstreamHost}${errStatus > 0 ? ` · HTTP ${errStatus}` : ''}）`;
        if (pendingRemote && !isAbort) {
          const rt = mediaGen.normalizeRemoteTask(err.remoteTask || target.data?.remoteTask || {});
          try {
            const saved = commitNode({
              status: 'remote_pending',
              isBusy: false,
              busyText: '',
              busyPercent: null,
              busyStage: '',
              errorText: '',
              remoteTask: rt,
            });
            sendWindowProgress({
              status: 'remote_pending',
              isBusy: false,
              stage: 'remote_pending',
              progress: rt.progress ?? null,
              ...(rt.queuePosition !== undefined ? { queuePosition: rt.queuePosition } : {}),
              ...(rt.elapsedSec !== undefined ? { elapsedSec: rt.elapsedSec } : {}),
              message: '上游处理中，已自动继续跟踪。',
              remoteTask: rt,
            });
            return {
              ok: true,
              pendingRemote: true,
              status: 'remote_pending',
              boardId: board.id,
              nodeId,
              taskId: rt.taskId,
              queuePosition: rt.queuePosition ?? null,
              elapsedSec: rt.elapsedSec || 0,
              progress: rt.progress ?? null,
              model: rt.model || effectiveModel,
              remoteTask: rt,
              message: '任务已提交，正在等待上游返回。',
              board: saved,
            };
          } catch {}
        }
        try {
          commitNode({
            status: isAbort ? 'prompted' : 'error',
            isBusy: false,
            busyText: '',
            busyPercent: null,
            busyStage: '',
            errorText: isAbort ? '' : cleanErr,
            remoteTask: null,
          });
        } catch {}
        sendWindowProgress({
          status: isAbort ? 'prompted' : 'error',
          isBusy: false,
          stage: isAbort ? 'cancelled' : 'error',
          progress: null,
          message: isAbort ? '' : cleanErr,
        });
        throw err;
      }
    },
    'infinite.readNodeResult': ({ boardId = 'default-board', nodeId = '' } = {}) => {
      const board = infiniteBoardRepo.loadBoard(getInfiniteBoardsDir(), boardId);
      if (nodeId) {
        const node = (board.nodes || []).find((n) => n.id === nodeId);
        if (!node) throw new Error(`未找到画布节点 ${nodeId}`);
        return {
          boardId: board.id,
          node,
          variants: node.data?.variants || [],
          videoPath: node.data?.videoPath || '',
          snapshotPath: node.data?.snapshotPath || '',
          imagePath: node.data?.imagePath || '',
        };
      }
      return {
        boardId: board.id,
        title: board.title,
        nodes: (board.nodes || []).map((n) => ({
          id: n.id,
          type: n.type,
          title: n.data?.title || n.id,
          variants: n.data?.variants || [],
          videoPath: n.data?.videoPath || '',
          imagePath: n.data?.imagePath || '',
          snapshotPath: n.data?.snapshotPath || '',
        })),
      };
    },

    // ───────── 工作流运行监控与全量产物 读取 (P-04 / X-25) ─────────
    'run.list': ({ limit } = {}) => runHistoryStore.listRuns(limit || 50),
    'run.getStatus': ({ runId } = {}) => {
      const st = runHistoryStore.getRunStatus(runId);
      if (!st) throw new Error(`未找到运行实例 ${runId}`);
      return st;
    },
    'run.getOutputs': ({ runId, nodeId } = {}) => {
      const out = runHistoryStore.getRunOutputs(runId, { nodeId: nodeId || '' });
      if (!out) throw new Error(`未找到运行实例 ${runId}`);
      return out;
    },
    'run.cancel': ({ runId } = {}) => {
      const sess = activeRuns.get(runId);
      if (!sess) return { ok: false, error: '当前运行会话已结束或不存在' };
      sess.cancel();
      return { ok: true, runId };
    },
    'run.resumeReview': ({ runId, editedOutput } = {}) => {
      const sess = activeRuns.get(runId);
      if (!sess) return { ok: false, error: '当前运行会话已结束或不存在' };
      return { ok: sess.resumeReview(editedOutput), runId };
    },

    // ───────── 系统主题与偏好 ─────────
    'theme.toggle': ({ theme } = {}) => {
      const cfgPath = getConfigPath();
      const raw = configStore.loadRawConfig(cfgPath);
      const curDark = raw.uiPrefs?.themePrefs?.mode === 'dark';
      const nextMode = theme === 'dark' || theme === 'light' ? theme : (curDark ? 'light' : 'dark');
      configStore.saveConfigPatch(cfgPath, { uiPrefs: { themePrefs: { mode: nextMode } } }, cryptoCodec);
      onThemeOverlay({ dark: nextMode === 'dark', theme: nextMode });
      return { mode: nextMode, state: getPublicAppState() };
    },
    'settings.getState': () => getPublicAppState(),
    'settings.updateUiPrefs': ({ uiPrefs } = {}) => {
      configStore.saveConfigPatch(getConfigPath(), { uiPrefs: uiPrefs || {} }, cryptoCodec);
      return getPublicAppState();
    },

    // ───────── Design Studio 活产物 / Touch Edit / Brand Kit ─────────
    'design.liveArtifact.create': async (args = {}) => {
      const ds = getDesignStudio();
      const kind = normalizeArtifactKind(args.kind || args.templateId || 'prototype');
      return ds.createArtifact({
        ...args,
        kind,
        templateId: args.templateId || kind,
      });
    },
    'design.liveArtifact.list': async (args = {}) => {
      const ds = getDesignStudio();
      const res = await ds.listArtifacts(args || {});
      if (!res || res.ok === false) return res;
      let artifacts = Array.isArray(res.artifacts) ? res.artifacts : [];
      if (args.kind) {
        const wantKind = normalizeArtifactKind(args.kind);
        artifacts = artifacts.filter((a) => normalizeArtifactKind(a.kind || a.templateId) === wantKind);
      }
      if (args.compact) {
        artifacts = artifacts.map((a) => ({
          id: a.id,
          title: a.title,
          kind: normalizeArtifactKind(a.kind || a.templateId),
          templateId: a.templateId,
          designSystemId: a.designSystemId,
          version: a.version,
          updatedAt: a.updatedAt,
        }));
      }
      return { ...res, count: artifacts.length, artifacts };
    },
    'design.liveArtifact.update': async (args = {}) => {
      const ds = getDesignStudio();
      return ds.updateArtifact(args || {});
    },
    'design.liveArtifact.refresh': async (args = {}) => {
      const ds = getDesignStudio();
      return ds.refreshArtifact(args || {});
    },
    'design.touchEditQueue.apply': async (args = {}) => {
      const ds = getDesignStudio();
      return ds.applyTouchEditQueue(args || {});
    },
    'design.brandKit.get': async (args = {}) => {
      const ds = getDesignStudio();
      const res = await ds.listSystems();
      if (!res || res.ok === false) return res || { ok: false, error: '无法读取设计系统列表' };
      const systems = Array.isArray(res.systems) ? res.systems : [];
      const targetId = String(args.designSystemId || '').trim();
      const system = targetId
        ? systems.find((s) => s.id === targetId)
        : systems[0];
      if (!system) {
        return { ok: false, code: 'BRAND_KIT_NOT_FOUND', error: `未找到 Brand Kit：${targetId}` };
      }
      const tokens = normalizeTokens(system.tokens || {});
      return {
        ok: true,
        system: { ...system, tokens },
        tokens,
        subtitleStyle: tokensToSubtitleStyle(tokens),
        designMd: serializeDesignMarkdown({ id: system.id, name: system.name, tokens }),
      };
    },
    'design.brandKit.update': async (args = {}) => {
      const ds = getDesignStudio();
      let markdown = String(args.markdown || '').trim();
      const name = String(args.name || '项目 Brand Kit').trim();
      if (!markdown && args.tokens && typeof args.tokens === 'object') {
        const tokens = normalizeTokens(args.tokens);
        markdown = serializeDesignMarkdown({
          id: args.designSystemId || 'custom-brand-kit',
          name,
          tokens,
        });
      }
      if (!markdown) {
        return { ok: false, code: 'BRAND_KIT_EMPTY', error: '请提供 markdown 或 tokens 以更新 Brand Kit' };
      }
      const imp = await ds.importDesignMarkdown({ markdown, name });
      if (!imp || imp.ok === false) return imp;
      const tokens = normalizeTokens(imp.system?.tokens || {});
      return {
        ...imp,
        tokens,
        subtitleStyle: tokensToSubtitleStyle(tokens),
      };
    },

    // ───────── 多轨时间线（契约 + 纯核引擎 + 互操作） ─────────
    'timeline.get': async (args = {}) => {
      const projectId = String(args.projectId || 'default').trim() || 'default';
      const timeline = getTimelineStore().get(projectId);
      return {
        ok: true,
        projectId,
        timeline,
        undoDepth: undoStack.filter((e) => e.scope === 'timeline' && e.key === projectId).length,
        redoDepth: redoStack.filter((e) => e.scope === 'timeline' && e.key === projectId).length,
      };
    },
    'timeline.mutate': async (args = {}) => {
      const projectId = String(args.projectId || 'default').trim() || 'default';
      const action = String(args.action || '').trim();
      const store = getTimelineStore();
      const current = store.get(projectId);
      let next = current;

      if (action === 'split') {
        if (!args.clipId || !Number.isFinite(Number(args.splitSec))) {
          return { ok: false, code: 'INVALID_ARGS', error: 'split 操作需要 clipId 与 splitSec' };
        }
        next = splitClipAtTime(current, String(args.clipId), Number(args.splitSec));
      } else if (action === 'delete') {
        if (!args.clipId) {
          return { ok: false, code: 'INVALID_ARGS', error: 'delete 操作需要 clipId' };
        }
        next = deleteClipFromTimeline(current, String(args.clipId), { ripple: Boolean(args.ripple) });
      } else if (action === 'ripple') {
        next = rippleCompactVideoTrack(current);
      } else if (action === 'replace') {
        if (!args.timeline || typeof args.timeline !== 'object') {
          return { ok: false, code: 'INVALID_ARGS', error: 'replace 操作需要 timeline 对象' };
        }
        next = normalizeTimelineState({ ...args.timeline, projectId });
      } else if (action === 'addClip') {
        const clip = normalizeTimelineClip(args.clip || {}, (current.clips || []).length);
        next = { ...current, clips: [...(current.clips || []), clip] };
      } else if (action === 'updateClip') {
        if (!args.clipId || !args.patch || typeof args.patch !== 'object') {
          return { ok: false, code: 'INVALID_ARGS', error: 'updateClip 操作需要 clipId 与 patch' };
        }
        next = {
          ...current,
          clips: (current.clips || []).map((c) => (c.id === args.clipId ? normalizeTimelineClip({ ...c, ...args.patch, id: c.id }) : c)),
        };
      } else {
        return { ok: false, code: 'UNKNOWN_TIMELINE_ACTION', error: `不支持的时间线动作：${action}` };
      }

      pushUndoSnapshot({
        scope: 'timeline',
        key: projectId,
        label: `timeline.${action}`,
        snapshot: current,
      });
      const saved = store.set(projectId, next);
      return {
        ok: true,
        projectId,
        action,
        timeline: saved,
        undoDepth: undoStack.length,
        redoDepth: redoStack.length,
      };
    },
    'timeline.preflight': async (args = {}) => {
      const projectId = String(args.projectId || 'default').trim() || 'default';
      const timeline = args.timeline && typeof args.timeline === 'object'
        ? normalizeTimelineState({ ...args.timeline, projectId })
        : getTimelineStore().get(projectId);
      const existsFn = typeof args.existsFn === 'function'
        ? args.existsFn
        : async (_owner, assetPath) => {
          const p = String(assetPath || '').trim();
          if (!p) return false;
          if (/^https?:\/\//i.test(p)) return true;
          return fs.existsSync(p);
        };
      const { missing, affected } = await checkTimelineSources(projectId, timeline, existsFn);
      return {
        ok: affected.length === 0,
        projectId,
        missingCount: missing.size,
        affectedCount: affected.length,
        missing: Array.from(missing),
        affected,
        message: missingClipMessage(affected, timeline.fps, true),
      };
    },
    'timeline.export': async (args = {}) => {
      const projectId = String(args.projectId || 'default').trim() || 'default';
      const format = String(args.format || 'otio').trim().toLowerCase();
      const timeline = args.timeline && typeof args.timeline === 'object'
        ? normalizeTimelineState({ ...args.timeline, projectId })
        : getTimelineStore().get(projectId);
      const doc = timelineToEditorialDoc({ ...timeline, projectId });
      const ir = documentToTimelineIR(doc, { fps: timeline.fps, title: args.title || projectId });
      const validation = validateEditorialExport(ir);

      if (format === 'edl') {
        const edl = exportCmx3600Edl(ir, { title: args.title || projectId, fps: timeline.fps });
        return { ok: true, format: 'edl', projectId, content: edl, validation };
      }
      if (format === 'ir' || format === 'compose') {
        return { ok: true, format, projectId, timelineIR: ir, timeline, validation };
      }
      const otio = exportOpenTimelineIO(ir, { name: args.title || projectId });
      return { ok: true, format: 'otio', projectId, otio, validation };
    },

    // ───────── 垂直导演预演与角色锁角 ─────────
    'director.previs.grid9': async (args = {}) => {
      const previsSvc = getDirectorPrevis();
      const action = String(args.action || 'create').trim().toLowerCase();
      if (action === 'approve') {
        return previsSvc.approveGrid9ForVideoGeneration(args);
      }
      if (action === 'check') {
        return previsSvc.assertVideoGenerationAllowed(args.previsId);
      }
      if (action === 'get') {
        const previs = previsSvc.getPrevis(args.previsId);
        return previs ? { ok: true, previs } : { ok: false, code: 'GRID9_NOT_FOUND', error: `未找到预演记录：${args.previsId || ''}` };
      }
      if (action === 'list') {
        const items = previsSvc.listPrevis(args.projectId);
        return { ok: true, count: items.length, previsList: items };
      }
      return previsSvc.createGrid9Previs(args);
    },
    'director.character.turnaround': async (args = {}) => {
      const previsSvc = getDirectorPrevis();
      return previsSvc.buildCharacterTurnaroundSpec(args);
    },

    // ───────── 合规外部网页会员接力 ─────────
    'handoff.prepare': async (args = {}) => {
      const svc = getHandoffService();
      return svc.prepareHandoff(args);
    },
    'handoff.ingest': async (args = {}) => {
      const svc = getHandoffService();
      if (args.imageBuffer || args.mode === 'clipboard') {
        let imageBuffer = args.imageBuffer;
        if (!imageBuffer) {
          if (typeof readClipboardImage === 'function') {
            imageBuffer = await readClipboardImage();
          } else {
            try {
              const { clipboard } = require('electron');
              if (clipboard && typeof clipboard.readImage === 'function') {
                const img = clipboard.readImage();
                if (img && typeof img.isEmpty === 'function' && !img.isEmpty() && typeof img.toPNG === 'function') {
                  imageBuffer = img.toPNG();
                }
              }
            } catch {
              // 非 Electron 运行时忽略
            }
          }
        }
        return svc.ingestClipboardImage({
          handoffId: args.handoffId,
          imageBuffer,
          ext: args.ext || '.png',
        });
      }
      return svc.ingestFile({
        handoffId: args.handoffId,
        filePath: args.filePath,
      });
    },

    // ───────── 声明式垂直导演 Skills ─────────
    'skill.list': async () => {
      const reg = getSkillRegistry();
      const skills = reg.listSkills();
      return { ok: true, count: skills.length, skills };
    },
    'skill.invoke': async (args = {}) => {
      const reg = getSkillRegistry();
      const explicitId = String(args.skillId || args.id || '').trim();
      const matched = explicitId
        ? reg.resolveSkill(explicitId)
        : reg.matchSkillForPrompt(args.prompt || args.userInput || '');
      if (!matched) {
        return { ok: false, code: 'SKILL_NOT_FOUND', error: explicitId ? `未找到 Skill：${explicitId}` : '未能匹配到合适的垂直导演 Skill' };
      }
      const promptContext = reg.buildSkillPromptContext(matched.id, args.userInput || args.prompt || '');
      return { ok: true, skill: matched, context: promptContext };
    },
    'skill.searchData': async (args = {}) => {
      const reg = getSkillRegistry();
      if (typeof reg.searchSkillData !== 'function') {
        return { ok: false, code: 'SKILL_SEARCH_UNAVAILABLE', error: '当前技能引擎不支持表格检索' };
      }
      return reg.searchSkillData(args.skillId || args.id, args.query || '', {
        domain: args.domain || '',
        topK: args.topK || args.limit || 5,
      });
    },
    'skill.readRef': async (args = {}) => {
      const reg = getSkillRegistry();
      if (typeof reg.readSkillReference !== 'function') {
        return { ok: false, code: 'SKILL_REF_UNAVAILABLE', error: '当前技能引擎不支持参考文档读取' };
      }
      return reg.readSkillReference(args.skillId || args.id, args.path || 'SKILL.md', {
        query: args.query || '',
        offset: args.offset || 0,
        limit: args.limit || 4000,
      });
    },

    // ───────── 画板与时间线真实事务栈 undo / redo ─────────
    'canvas.undo': async (args = {}) => {
      const wantScope = args.scope ? String(args.scope).trim() : '';
      const wantKey = args.boardId || args.projectId || '';
      let idx = -1;
      for (let i = undoStack.length - 1; i >= 0; i -= 1) {
        const entry = undoStack[i];
        if (wantScope && entry.scope !== wantScope) continue;
        if (wantKey && entry.key !== wantKey) continue;
        idx = i;
        break;
      }
      if (idx < 0) {
        return { ok: false, code: 'UNDO_EMPTY', error: '当前没有可撤销的操作快照', undoDepth: undoStack.length, redoDepth: redoStack.length };
      }
      const [entry] = undoStack.splice(idx, 1);
      const current = readScopeState(entry.scope, entry.key);
      if (current !== null && current !== undefined) {
        redoStack.push({
          scope: entry.scope,
          key: entry.key,
          label: entry.label,
          snapshot: cloneSnapshot(current),
          timestamp: new Date().toISOString(),
        });
      }
      const restored = writeScopeState(entry.scope, entry.key, entry.snapshot);
      return {
        ok: true,
        scope: entry.scope,
        key: entry.key,
        label: entry.label,
        restored,
        undoDepth: undoStack.length,
        redoDepth: redoStack.length,
      };
    },
    'canvas.redo': async (args = {}) => {
      const wantScope = args.scope ? String(args.scope).trim() : '';
      const wantKey = args.boardId || args.projectId || '';
      let idx = -1;
      for (let i = redoStack.length - 1; i >= 0; i -= 1) {
        const entry = redoStack[i];
        if (wantScope && entry.scope !== wantScope) continue;
        if (wantKey && entry.key !== wantKey) continue;
        idx = i;
        break;
      }
      if (idx < 0) {
        return { ok: false, code: 'REDO_EMPTY', error: '当前没有可重做的操作快照', undoDepth: undoStack.length, redoDepth: redoStack.length };
      }
      const [entry] = redoStack.splice(idx, 1);
      const current = readScopeState(entry.scope, entry.key);
      if (current !== null && current !== undefined) {
        undoStack.push({
          scope: entry.scope,
          key: entry.key,
          label: entry.label,
          snapshot: cloneSnapshot(current),
          timestamp: new Date().toISOString(),
        });
      }
      const restored = writeScopeState(entry.scope, entry.key, entry.snapshot);
      return {
        ok: true,
        scope: entry.scope,
        key: entry.key,
        label: entry.label,
        restored,
        undoDepth: undoStack.length,
        redoDepth: redoStack.length,
      };
    },
  };
}

module.exports = {
  createM2CommandHandlers,
  createCommandHandlers: createM2CommandHandlers,
  normalizeInfiniteKind,
  getInfiniteCardSize,
  nextBoardNodePosition,
  computeStoryboardAutoLayout,
  INFINITE_LANE_X,
};
