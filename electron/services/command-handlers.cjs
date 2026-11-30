const path = require('path');
const { patchSopIncrementally } = require('../../shared/sop-patch.cjs');
const cliBridge = require('./cli-subscription-bridge.cjs');

function findInfiniteUpstream(board, targetId) {
  const edges = Array.isArray(board?.edges) ? board.edges : [];
  const nodes = Array.isArray(board?.nodes) ? board.nodes : [];
  const sourceIds = edges.filter((e) => e.target === targetId).map((e) => e.source);
  const upNodes = nodes
    .filter((n) => sourceIds.includes(n.id))
    .sort((a, b) => ((Number(a?.position?.y) || 0) - (Number(b?.position?.y) || 0)) || ((Number(a?.position?.x) || 0) - (Number(b?.position?.x) || 0)));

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

function normalizeInfiniteKind(rawType) {
  if (rawType === 'infNote') return 'note';
  if (rawType === 'infRefImage' || rawType === 'infImageGen') return 'image';
  if (rawType === 'infStage3d') return 'stage3d';
  if (rawType === 'infVideoGen') return 'video';
  if (['text', 'image', 'video', 'audio', 'character', 'stage3d', 'compose', 'note'].includes(rawType)) {
    return rawType;
  }
  return 'image';
}

function getInfiniteCardSize(kind, ratio = '16:9') {
  if (kind === 'text') return { w: 260, h: 184 + 36 };
  if (kind === 'audio') return { w: 280, h: 86 + 36 };
  if (kind === 'note') return { w: 230, h: 136 + 36 };
  if (ratio === '9:16') return { w: 170, h: 302 + 36 };
  if (ratio === '1:1') return { w: 210, h: 210 + 36 };
  return { w: 300, h: 170 + 36 };
}

const INFINITE_LANE_X = {
  text: 80,
  note: 80,
  character: 440,
  image: 820,
  stage3d: 820,
  video: 1200,
  compose: 1580,
  audio: 1580,
};

function nextBoardNodePosition(nodes, explicitPos, nodeType = 'image', ratio = '16:9') {
  const list = Array.isArray(nodes) ? nodes : [];
  const normKind = normalizeInfiniteKind(nodeType);
  const newSize = getInfiniteCardSize(normKind, ratio);

  const collides = (x, y) => list.some((n) => {
    const nx = Number(n?.position?.x);
    const ny = Number(n?.position?.y);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return false;
    const existKind = normalizeInfiniteKind(n.type);
    const existSize = getInfiniteCardSize(existKind, n?.data?.ratio || '16:9');
    const padX = 24;
    const padY = 24;
    const overlapX = x < nx + existSize.w + padX && x + newSize.w + padX > nx;
    const overlapY = y < ny + existSize.h + padY && y + newSize.h + padY > ny;
    return overlapX && overlapY;
  });

  if (explicitPos && Number.isFinite(Number(explicitPos.x)) && Number.isFinite(Number(explicitPos.y))) {
    const px = Number(explicitPos.x);
    const py = Number(explicitPos.y);
    if (!collides(px, py)) {
      return { x: px, y: py };
    }
  }

  const laneX = INFINITE_LANE_X[normKind] ?? 820;
  const laneGap = 48;
  const sameLaneNodes = list.filter((n) => {
    const nx = Number(n?.position?.x);
    if (!Number.isFinite(nx)) return false;
    const existKind = normalizeInfiniteKind(n.type);
    const existLaneX = INFINITE_LANE_X[existKind] ?? 820;
    return existLaneX === laneX || Math.abs(nx - laneX) < 300;
  });

  let py = 80;
  if (sameLaneNodes.length > 0) {
    const maxBottom = sameLaneNodes.reduce((mx, n) => {
      const ny = Number(n?.position?.y);
      if (!Number.isFinite(ny)) return mx;
      const existSize = getInfiniteCardSize(normalizeInfiniteKind(n.type), n?.data?.ratio || '16:9');
      return Math.max(mx, ny + existSize.h);
    }, 80);
    py = maxBottom + laneGap;
  }

  for (let guard = 0; guard < 32 && collides(laneX, py); guard++) {
    py += newSize.h + laneGap;
  }
  return { x: laneX, y: Math.round(py) };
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
}) {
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
    'workflow.save': ({ filePath, sop } = {}) => {
      const targetPath = filePath || path.join(getUserWorkflowsDir(), `${sop?.meta?.id || `sop_${Date.now()}`}.sop.json`);
      return sopRepo.saveWorkflow(targetPath, sop);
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
    'infinite.listBoards': ({ boardId } = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      const boards = infiniteBoardRepo.listBoards(boardsDir);
      const targetId = boardId || boards[0]?.id || 'default-board';
      const activeBoard = infiniteBoardRepo.loadBoard(boardsDir, targetId);
      return {
        boards,
        activeBoard,
      };
    },
    'infinite.renameBoard': ({ boardId, title } = {}) => (
      infiniteBoardRepo.renameBoard(getInfiniteBoardsDir(), boardId, title)
    ),
    'infinite.deleteBoard': ({ boardId } = {}) => (
      infiniteBoardRepo.deleteBoard(getInfiniteBoardsDir(), boardId)
    ),
    'infinite.addNode': ({ boardId = 'default-board', node = {}, projectId = '' } = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      const board = infiniteBoardRepo.loadBoard(boardsDir, boardId);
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
    'infinite.updateNode': ({ boardId = 'default-board', nodeId, patch = {} } = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      const board = infiniteBoardRepo.loadBoard(boardsDir, boardId);
      const idx = (board.nodes || []).findIndex((n) => n.id === nodeId);
      if (idx < 0) throw new Error(`无限画布 ${board.id} 中未找到节点 ${nodeId}`);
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
      board.nodes[idx] = nextNode;
      const saved = infiniteBoardRepo.saveBoard(boardsDir, board);
      return { ok: true, boardId: saved.id, node: nextNode, board: saved };
    },
    'infinite.deleteNode': ({ boardId = 'default-board', nodeId } = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      const board = infiniteBoardRepo.loadBoard(boardsDir, boardId);
      const before = (board.nodes || []).length;
      board.nodes = (board.nodes || []).filter((n) => n.id !== nodeId);
      if (board.nodes.length === before) throw new Error(`未找到待删除节点 ${nodeId}`);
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
      if (!dup) {
        const edge = {
          id: `ie_${sourceNodeId}_${targetNodeId}_${Date.now().toString(36)}`,
          source: sourceNodeId,
          target: targetNodeId,
          label: String(label || ''),
        };
        board.edges = [...(board.edges || []), edge];
      }
      const saved = infiniteBoardRepo.saveBoard(boardsDir, board);
      return { ok: true, boardId: saved.id, board: saved };
    },
    'infinite.generateNode': async ({
      boardId = 'default-board',
      nodeId,
      mode = '',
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
      onProgress = null,
      fetchImpl = undefined,
    } = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      const board = infiniteBoardRepo.loadBoard(boardsDir, boardId);
      const idx = (board.nodes || []).findIndex((n) => n.id === nodeId);
      if (idx < 0) throw new Error(`未找到目标画布节点 ${nodeId}`);
      const target = board.nodes[idx];
      const up = findInfiniteUpstream(board, nodeId);
      const commitNode = (dataPatch) => {
        const fresh = infiniteBoardRepo.loadBoard(boardsDir, boardId);
        const i = (fresh.nodes || []).findIndex((n) => n.id === nodeId);
        if (i < 0) throw new Error(`目标画布节点 ${nodeId} 已被删除，生成结果未写入`);
        fresh.nodes[i] = { ...fresh.nodes[i], data: { ...(fresh.nodes[i].data || {}), ...dataPatch } };
        return infiniteBoardRepo.saveBoard(boardsDir, fresh);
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
            Object.assign(base, resolved);
          }
        }
        if (effectiveModel) {
          if (kind === 'video') base.videoModel = effectiveModel;
          else base.imageModel = effectiveModel;
        }
        return base;
      };

      if (resolvedMode === 'text') {
        const res = await infiniteRunner.runInfiniteTextGen({
          prompt: effectivePrompt || target.data?.content || '',
          refTexts: up.notes,
          providerConfig: getRuntimeProvider ? getRuntimeProvider() : {},
        });
        const saved = commitNode({ status: 'done', textResult: res.text, modelUsed: res.modelUsed });
        return { ...res, boardId: saved.id, nodeId, board: saved };
      }

      if (resolvedMode === 'audio') {
        const res = await infiniteRunner.runInfiniteAudioGen({
          boardId: board.id,
          nodeId,
          text: effectivePrompt || up.notes.join('；'),
          outDir: boardsDir,
          providerConfig: getRuntimeProvider ? getRuntimeProvider() : {},
          ffmpegInfo: getFfmpegInfo ? getFfmpegInfo() : { ok: false },
        });
        const saved = commitNode({ status: 'done', audioPath: res.audioPath, durationSec: res.durationSec, engineUsed: res.engineUsed });
        return { ...res, boardId: saved.id, nodeId, board: saved };
      }

      if (resolvedMode === 'compose') {
        const res = await infiniteRunner.runInfiniteComposeGen({
          boardId: board.id,
          nodeId,
          videoPaths: up.videoPaths,
          audioPaths: up.audioPaths,
          outDir: boardsDir,
          ffmpegInfo: getFfmpegInfo ? getFfmpegInfo() : { ok: false },
        });
        const saved = commitNode({ status: 'done', videoPath: res.videoPath });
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
        const res = await infiniteRunner.runInfiniteVideoNode({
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
          onProgress,
          ...(fetchImpl ? { fetchImpl } : {}),
        });
        const saved = commitNode({
          status: 'done',
          isBusy: false,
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
      const res = await infiniteRunner.runInfiniteImageDraw({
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
        onProgress,
        ...(fetchImpl ? { fetchImpl } : {}),
      });
      const saved = commitNode({
        status: 'done',
        prompt: combinedPrompt || target.data?.prompt || '',
        isBusy: false,
        imagePath: res.variants?.[0]?.path || target.data?.imagePath || '',
        variants: res.variants || [],
        selectedVariantIndex: 0,
        ratio: effectiveRatio,
        resolution: effectiveResolution || target.data?.resolution || '',
        mode: effectiveGenMode || target.data?.mode || '',
        model: effectiveModel || target.data?.model || '',
        modelProviderId: effectiveProviderId || target.data?.modelProviderId || '',
      });
      return { ...res, boardId: saved.id, nodeId, board: saved };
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
  };
}

module.exports = {
  createM2CommandHandlers,
};
