const path = require('path');
const fs = require('fs');
const { patchSopIncrementally } = require('../../shared/sop-patch.cjs');
const mediaCapabilities = require('../../shared/media-capabilities.cjs');
const cliBridge = require('./cli-subscription-bridge.cjs');
const mediaGen = require('./media-gen.cjs');
const { providerQueue, resolveProviderEndpoint, shouldQueueProviderRequest } = require('./provider-queue.cjs');
const { createRemoteTaskService } = require('./remote-task-service.cjs');
const sopHistory = require('./sop-history.cjs');
const deliveryPackage = require('./delivery-package.cjs');
const { resolveVoiceForShot, normalizeVoiceCast } = require('../../shared/voice-cast.cjs');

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
  stage3d: 440,
  image: 820,
  video: 1220,
  audio: 1620,
  compose: 1620,
};

const INFINITE_DEFAULT_TITLES = {
  text: '文本脚本',
  image: '分镜画面',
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

const LAYOUT_COL_GAP = 80;
const LAYOUT_ROW_GAP = 48;
const LAYOUT_MIN_GAP = 40;
const LAYOUT_START_X = 80;
const LAYOUT_START_Y = 80;
const LAYOUT_MAX_ROWS_PER_COL = 3;

function boxesCollideWithGap(ax, ay, aw, ah, bx, by, bw, bh, gap = LAYOUT_MIN_GAP) {
  const overlapX = ax < bx + bw + gap && ax + aw + gap > bx;
  const overlapY = ay < by + bh + gap && ay + ah + gap > by;
  return overlapX && overlapY;
}

function nextBoardNodePosition(nodes, explicitPos, nodeType = 'image', ratio = '16:9') {
  const list = Array.isArray(nodes) ? nodes : [];
  const normKind = normalizeInfiniteKind(nodeType);
  const newSize = getInfiniteCardSize(normKind, ratio);

  const rects = list
    .map((n) => {
      const nx = Number(n?.position?.x);
      const ny = Number(n?.position?.y);
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) return null;
      const existSize = getInfiniteCardSize(normalizeInfiniteKind(n.type), n?.data?.ratio || '16:9');
      return { x: nx, y: ny, w: existSize.w, h: existSize.h };
    })
    .filter(Boolean);

  const collides = (x, y) => rects.some((r) => (
    boxesCollideWithGap(x, y, newSize.w, newSize.h, r.x, r.y, r.w, r.h, LAYOUT_MIN_GAP)
  ));

  if (explicitPos && Number.isFinite(Number(explicitPos.x)) && Number.isFinite(Number(explicitPos.y))) {
    const px = Number(explicitPos.x);
    const py = Number(explicitPos.y);
    if (!collides(px, py)) {
      return { x: Math.round(px), y: Math.round(py) };
    }
  }

  const baseLaneX = INFINITE_LANE_X[normKind] ?? 820;
  const colStride = Math.max(newSize.w, 300) + LAYOUT_COL_GAP;

  // 先尝试基础列及其向右展开的网格列（每列最多 3 个节点时优先自动扩列）
  for (let colOffset = 0; colOffset < 12; colOffset++) {
    const colX = baseLaneX + colOffset * colStride;
    const sameColRects = rects.filter((r) => r.x < colX + newSize.w + LAYOUT_MIN_GAP && r.x + r.w + LAYOUT_MIN_GAP > colX);

    if (sameColRects.length >= LAYOUT_MAX_ROWS_PER_COL) {
      continue;
    }

    // 优先在当前列中寻找不重叠的行位（最多 3 个槽位）
    let candidateY = LAYOUT_START_Y;
    for (let slot = 0; slot < LAYOUT_MAX_ROWS_PER_COL; slot++) {
      if (!collides(colX, candidateY)) {
        return { x: Math.round(colX), y: Math.round(candidateY) };
      }
      const blockerBottom = sameColRects.reduce((mx, r) => (
        boxesCollideWithGap(colX, candidateY, newSize.w, newSize.h, r.x, r.y, r.w, r.h, LAYOUT_MIN_GAP)
          ? Math.max(mx, r.y + r.h)
          : mx
      ), candidateY + newSize.h);
      candidateY = blockerBottom + LAYOUT_ROW_GAP;
    }
  }

  // 兜底：从所有现有卡片最右侧再留足间距开辟新列，数学保证绝对 0 重叠
  const maxRight = rects.reduce((mx, r) => Math.max(mx, r.x + r.w), LAYOUT_START_X - LAYOUT_COL_GAP);
  const safeX = Math.round(maxRight + LAYOUT_COL_GAP);
  return { x: safeX, y: LAYOUT_START_Y };
}

function splitIntoBalancedCols(items, maxRows = LAYOUT_MAX_ROWS_PER_COL) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const cols = [];
  for (let i = 0; i < items.length; i += maxRows) {
    cols.push(items.slice(i, i + maxRows));
  }
  return cols;
}

/**
 * 纯函数：按创作阶段分列排版故事板节点，数学保证任意两张卡片 BoundingBox 0 重叠。
 * 列 0：text / note
 * 列 1：character / stage3d
 * 列 2+：image / video（每列最多 3 行，溢出自动扩列；两者并存时分列清晰对齐）
 * 末列：audio / compose（每列最多 3 行，溢出自动扩列）
 */
function computeStoryboardAutoLayout(nodes, _edges = []) {
  const list = Array.isArray(nodes) ? nodes : [];
  if (list.length === 0) return [];

  const stageText = [];
  const stageRole = [];
  const stageImage = [];
  const stageVideo = [];
  const stageAudio = [];
  const stageCompose = [];

  for (const n of list) {
    if (!n) continue;
    const kind = normalizeInfiniteKind(n.type);
    if (kind === 'text' || kind === 'note') stageText.push(n);
    else if (kind === 'character' || kind === 'stage3d') stageRole.push(n);
    else if (kind === 'image') stageImage.push(n);
    else if (kind === 'video') stageVideo.push(n);
    else if (kind === 'audio') stageAudio.push(n);
    else if (kind === 'compose') stageCompose.push(n);
    else stageImage.push(n);
  }

  const columns = [
    ...splitIntoBalancedCols(stageText, LAYOUT_MAX_ROWS_PER_COL),
    ...splitIntoBalancedCols(stageRole, LAYOUT_MAX_ROWS_PER_COL),
    ...splitIntoBalancedCols(stageImage, LAYOUT_MAX_ROWS_PER_COL),
    ...splitIntoBalancedCols(stageVideo, LAYOUT_MAX_ROWS_PER_COL),
  ];

  const finalStageCombined = [...stageAudio, ...stageCompose];
  if (finalStageCombined.length <= LAYOUT_MAX_ROWS_PER_COL) {
    if (finalStageCombined.length > 0) columns.push(finalStageCombined);
  } else {
    columns.push(...splitIntoBalancedCols(stageAudio, LAYOUT_MAX_ROWS_PER_COL));
    columns.push(...splitIntoBalancedCols(stageCompose, LAYOUT_MAX_ROWS_PER_COL));
  }

  const posById = new Map();
  let curX = LAYOUT_START_X;
  for (const col of columns) {
    if (!col || col.length === 0) continue;
    let curY = LAYOUT_START_Y;
    let maxColW = 0;
    for (const n of col) {
      const kind = normalizeInfiniteKind(n.type);
      const sz = getInfiniteCardSize(kind, n?.data?.ratio || '16:9');
      posById.set(n.id, { x: Math.round(curX), y: Math.round(curY) });
      curY += sz.h + LAYOUT_ROW_GAP;
      if (sz.w > maxColW) maxColW = sz.w;
    }
    curX += maxColW + LAYOUT_COL_GAP;
  }

  return list.map((n) => (
    n && posById.has(n.id)
      ? { ...n, position: posById.get(n.id) }
      : n
  ));
}

function sanitizeCardId(rawId, fallbackId) {
  const cleaned = String(rawId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || fallbackId;
}

function buildStageFallbackEdges(nodes = []) {
  const textNodes = [];
  const roleNodes = [];
  const imageNodes = [];
  const videoNodes = [];
  const audioNodes = [];
  const composeNodes = [];

  for (const n of nodes) {
    const k = normalizeInfiniteKind(n.type);
    if (k === 'text' || k === 'note') textNodes.push(n);
    else if (k === 'character' || k === 'stage3d') roleNodes.push(n);
    else if (k === 'image') imageNodes.push(n);
    else if (k === 'video') videoNodes.push(n);
    else if (k === 'audio') audioNodes.push(n);
    else if (k === 'compose') composeNodes.push(n);
  }

  const pairs = [];
  const addPair = (src, tgt, label) => {
    if (!src || !tgt || src.id === tgt.id) return;
    pairs.push({ source: src.id, target: tgt.id, label });
  };

  // 脚本/便签 -> 人物/3D（无则直连分镜图，再无则直连视频）
  const afterText = roleNodes.length > 0 ? roleNodes : (imageNodes.length > 0 ? imageNodes : videoNodes);
  for (const tn of textNodes) {
    for (const dst of afterText) {
      addPair(tn, dst, roleNodes.length > 0 ? '脚本设定' : '分镜参考');
    }
  }

  // 人物/3D -> 分镜图（无则直连视频）
  const afterRole = imageNodes.length > 0 ? imageNodes : videoNodes;
  for (const rn of roleNodes) {
    for (const dst of afterRole) {
      addPair(rn, dst, '形象与机位参考');
    }
  }

  // 分镜图 -> 视频
  if (imageNodes.length > 0 && videoNodes.length > 0) {
    if (imageNodes.length === videoNodes.length) {
      for (let i = 0; i < imageNodes.length; i++) {
        addPair(imageNodes[i], videoNodes[i], '分镜转视频');
      }
    } else if (imageNodes.length === 1) {
      for (const vn of videoNodes) {
        addPair(imageNodes[0], vn, '主图转视频');
      }
    } else {
      for (let i = 0; i < videoNodes.length; i++) {
        const src = imageNodes[Math.min(i, imageNodes.length - 1)];
        addPair(src, videoNodes[i], '分镜转视频');
      }
    }
  }

  // 视频/分镜图 + 配音 -> 合成成片
  if (composeNodes.length > 0) {
    const visualSources = videoNodes.length > 0 ? videoNodes : imageNodes;
    for (const cn of composeNodes) {
      for (const vs of visualSources) {
        addPair(vs, cn, '镜头汇入成片');
      }
      for (const an of audioNodes) {
        addPair(an, cn, '配音汇入成片');
      }
    }
  }

  return pairs;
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

  const remoteTaskService = createRemoteTaskService({
    infiniteBoardRepo,
    getBoardsDir: getInfiniteBoardsDir,
    allowMediaPathsFromObject,
  });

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
    'infinite.buildStoryboard': ({
      boardId = 'default-board',
      boardTitle = '',
      resetBoard = false,
      cards = [],
      connections = [],
      projectId = '',
    } = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      const board = infiniteBoardRepo.loadBoard(boardsDir, boardId);
      if (String(boardTitle || '').trim()) {
        board.title = String(boardTitle).trim();
      }
      if (resetBoard) {
        board.nodes = [];
        board.edges = [];
      }

      const existingNodes = Array.isArray(board.nodes) ? [...board.nodes] : [];
      const existingById = new Map(existingNodes.map((n) => [n.id, n]));
      const usedIds = new Set(resetBoard ? [] : existingNodes.map((n) => n.id));
      const aliasToId = new Map();
      const createdNodeIds = [];
      const inputCards = Array.isArray(cards) ? cards : [];

      inputCards.forEach((rawCard, idx) => {
        if (!rawCard || typeof rawCard !== 'object') return;
        const normType = normalizeInfiniteKind(rawCard.type || rawCard.kind || 'image');
        const nested = rawCard.data && typeof rawCard.data === 'object' ? rawCard.data : {};
        const rawIdStr = String(rawCard.id || '').trim();
        const fallbackId = `${normType}_${idx + 1}`;
        let nodeId = sanitizeCardId(rawIdStr, fallbackId);

        const mergedFields = {
          ...(nested || {}),
        };
        const fieldNames = [
          'title', 'prompt', 'ratio', 'durationSec', 'duration', 'cameraMove',
          'roleName', 'content', 'voice', 'imagePath', 'videoPath', 'audioPath',
          'mode', 'resolution', 'route', 'model', 'modelProviderId',
          'generateAudio', 'audioMode', 'badgeText', 'status',
        ];
        for (const fn of fieldNames) {
          if (rawCard[fn] !== undefined) {
            mergedFields[fn] = rawCard[fn];
          }
        }
        if (mergedFields.ratio === undefined || !String(mergedFields.ratio || '').trim()) {
          mergedFields.ratio = '16:9';
        }
        if (!mergedFields.title) {
          mergedFields.title = `${INFINITE_DEFAULT_TITLES[normType] || '创作节点'} ${idx + 1}`;
        }

        if (!resetBoard && existingById.has(nodeId) && rawIdStr) {
          const prev = existingById.get(nodeId);
          const updated = {
            ...prev,
            type: normType,
            data: {
              ...(prev.data || {}),
              ...mergedFields,
              status: mergedFields.status || prev.data?.status || 'idle',
            },
          };
          existingById.set(nodeId, updated);
          const posIdx = existingNodes.findIndex((n) => n.id === nodeId);
          if (posIdx >= 0) existingNodes[posIdx] = updated;
          if (rawIdStr) aliasToId.set(rawIdStr, nodeId);
          aliasToId.set(nodeId, nodeId);
          createdNodeIds.push(nodeId);
          return;
        }

        let dedupId = nodeId;
        let suffix = 2;
        while (usedIds.has(dedupId)) {
          dedupId = `${nodeId}_${suffix++}`;
        }
        usedIds.add(dedupId);
        if (rawIdStr && !aliasToId.has(rawIdStr)) aliasToId.set(rawIdStr, dedupId);
        aliasToId.set(dedupId, dedupId);

        const newNode = {
          id: dedupId,
          type: normType,
          position: { x: LAYOUT_START_X, y: LAYOUT_START_Y },
          data: {
            ...mergedFields,
            status: mergedFields.status || 'idle',
          },
        };
        existingNodes.push(newNode);
        existingById.set(dedupId, newNode);
        createdNodeIds.push(dedupId);
      });

      const validNodeIds = new Set(existingNodes.map((n) => n.id));
      const existingEdges = Array.isArray(board.edges) ? [...board.edges] : [];
      const edgePairSet = new Set(existingEdges.map((e) => `${e.source}::${e.target}`));
      const createdEdges = [];

      const pushEdge = (rawSrc, rawTgt, label = '') => {
        const src = aliasToId.get(String(rawSrc || '').trim()) || String(rawSrc || '').trim();
        const tgt = aliasToId.get(String(rawTgt || '').trim()) || String(rawTgt || '').trim();
        if (!src || !tgt || src === tgt) return;
        if (!validNodeIds.has(src) || !validNodeIds.has(tgt)) return;
        const pairKey = `${src}::${tgt}`;
        if (edgePairSet.has(pairKey)) return;
        edgePairSet.add(pairKey);
        const edge = {
          id: `ie_${src}_${tgt}_${createdEdges.length + 1}`,
          source: src,
          target: tgt,
          label: String(label || ''),
        };
        existingEdges.push(edge);
        createdEdges.push(edge);
      };

      const explicitConns = Array.isArray(connections) ? connections : [];
      if (explicitConns.length > 0) {
        for (const conn of explicitConns) {
          if (!conn || typeof conn !== 'object') continue;
          const src = conn.source || conn.sourceNodeId || conn.from || '';
          const tgt = conn.target || conn.targetNodeId || conn.to || '';
          pushEdge(src, tgt, conn.label || '');
        }
      } else {
        const autoPairs = buildStageFallbackEdges(existingNodes);
        for (const p of autoPairs) {
          pushEdge(p.source, p.target, p.label);
        }
      }

      board.nodes = computeStoryboardAutoLayout(existingNodes, existingEdges);
      board.edges = existingEdges;
      const saved = infiniteBoardRepo.saveBoard(boardsDir, board);
      if (projectId) {
        projectStore.attachBoard(getProjectsDir(), projectId, saved.id);
        onProjectsChanged();
      }
      return {
        ok: true,
        boardId: saved.id,
        board: saved,
        createdNodeIds,
        createdEdges,
      };
    },
    'infinite.autoLayout': ({ boardId = 'default-board' } = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      const board = infiniteBoardRepo.loadBoard(boardsDir, boardId);
      const laidOut = computeStoryboardAutoLayout(board.nodes || [], board.edges || []);
      board.nodes = laidOut;
      const saved = infiniteBoardRepo.saveBoard(boardsDir, board);
      return {
        ok: true,
        boardId: saved.id,
        board: saved,
        nodeCount: laidOut.length,
      };
    },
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
    'infinite.updateBoardMeta': async ({ boardId = 'default-board', patch = {} } = {}) => {
      const boardsDir = getInfiniteBoardsDir();
      const board = await infiniteBoardRepo.loadBoardAsync(boardsDir, boardId);
      const next = { ...board };
      if (patch && typeof patch === 'object') {
        if (patch.voiceCast !== undefined) next.voiceCast = patch.voiceCast;
        if (patch.audioMode !== undefined) next.audioMode = patch.audioMode;
        if (patch.title !== undefined) next.title = String(patch.title || next.title || '');
      }
      const saved = await infiniteBoardRepo.saveBoardAsync(boardsDir, next);
      return { ok: true, boardId: saved.id, board: saved };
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
      let createdEdge = null;
      if (!dup) {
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
          const res = await infiniteRunner.runInfiniteComposeGen({
            boardId: board.id,
            nodeId,
            videoPaths: up.videoPaths,
            audioPaths: up.audioPaths,
            audioMode: composeAudioMode,
            aspectRatio: effectiveRatio,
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
  };
}

module.exports = {
  createM2CommandHandlers,
  normalizeInfiniteKind,
  getInfiniteCardSize,
  nextBoardNodePosition,
  computeStoryboardAutoLayout,
  INFINITE_LANE_X,
};
