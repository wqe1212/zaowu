'use strict';
const path = require('path');
const mediaGen = require('../services/media-gen.cjs');
const thumbnailCache = require('../services/thumbnail-cache.cjs');
const boardCatalog = require('../services/board-catalog.cjs');
const mediaCapabilities = require('../../shared/media-capabilities.cjs');
const { verifyLocalMedia, failure } = require('../services/local-media-delivery.cjs');
const { normalizeLocalMediaReference } = require('../../shared/local-media-links.cjs');
const { providerQueue, resolveProviderEndpoint, shouldQueueRemoteVideo, shouldQueueProviderRequest } = require('../services/provider-queue.cjs');
const { createRemoteTaskService } = require('../services/remote-task-service.cjs');
const { resolveVoiceForShot, normalizeVoiceCast } = require('../../shared/voice-cast.cjs');

/**
 * 根据节点选择的模型与 modelProviderId，同步路由目标服务商的 baseUrl / apiKey / customHeaders / apiProtocol。
 */
function resolveProviderConfigForNode(ctx, { kind = 'image', model = '', modelProviderId = '' } = {}) {
  const baseCfg = typeof ctx?.getRuntimeProvider === 'function' ? { ...(ctx.getRuntimeProvider() || {}) } : {};
  const nodeModel = String(model || '').trim();
  const nodePid = String(modelProviderId || '').trim();
  if (!nodeModel && !nodePid) return baseCfg;

  let resolved = null;
  if (typeof ctx?.resolveNodeProviderConfig === 'function') {
    resolved = ctx.resolveNodeProviderConfig({
      kind,
      model: nodeModel,
      modelProviderId: nodePid,
    });
  } else if (nodePid && ctx?.providers && ctx.providers[nodePid]) {
    resolved = {
      ...ctx.providers[nodePid],
      providerId: nodePid,
    };
  }

  if (resolved && typeof resolved === 'object') {
    const targetPid = resolved.providerId || nodePid;
    if (kind === 'image' || kind === 'character') {
      if (targetPid) baseCfg.imageProviderId = targetPid;
      if (resolved.baseUrl !== undefined) baseCfg.imageBaseUrl = resolved.baseUrl;
      if (resolved.apiKey !== undefined) baseCfg.imageApiKey = resolved.apiKey;
      if (resolved.customHeaders !== undefined) baseCfg.imageCustomHeaders = resolved.customHeaders;
      if (resolved.apiProtocol !== undefined) baseCfg.imageApiProtocol = resolved.apiProtocol;
      if (nodeModel) baseCfg.imageModel = nodeModel;
    } else if (kind === 'video') {
      if (targetPid) baseCfg.videoProviderId = targetPid;
      if (resolved.baseUrl !== undefined) baseCfg.videoBaseUrl = resolved.baseUrl;
      if (resolved.apiKey !== undefined) baseCfg.videoApiKey = resolved.apiKey;
      if (resolved.customHeaders !== undefined) baseCfg.videoCustomHeaders = resolved.customHeaders;
      if (resolved.apiProtocol !== undefined) baseCfg.videoApiProtocol = resolved.apiProtocol;
      if (nodeModel) baseCfg.videoModel = nodeModel;
    } else if (kind === 'text') {
      if (targetPid) baseCfg.providerId = targetPid;
      if (resolved.providerType) baseCfg.providerType = resolved.providerType;
      if (resolved.providerName) baseCfg.providerName = resolved.providerName;
      if (resolved.baseUrl !== undefined) baseCfg.baseUrl = resolved.baseUrl;
      if (resolved.apiKey !== undefined) baseCfg.apiKey = resolved.apiKey;
      if (resolved.customHeaders !== undefined) baseCfg.customHeaders = resolved.customHeaders;
      if (resolved.apiProtocol !== undefined) baseCfg.apiProtocol = resolved.apiProtocol;
      if (resolved.customChatPath !== undefined) baseCfg.customChatPath = resolved.customChatPath;
      if (resolved.acpAgentId !== undefined) baseCfg.acpAgentId = resolved.acpAgentId;
      if (resolved.binaryPath !== undefined) baseCfg.binaryPath = resolved.binaryPath;
      if (resolved.acpArgs !== undefined) baseCfg.acpArgs = resolved.acpArgs;
      if (nodeModel) baseCfg.llmModel = nodeModel;
    } else if (kind === 'audio') {
      if (targetPid) baseCfg.ttsProviderId = targetPid;
      if (resolved.providerName) baseCfg.ttsProviderName = resolved.providerName;
      if (resolved.baseUrl !== undefined) baseCfg.ttsBaseUrl = resolved.baseUrl;
      if (resolved.apiKey !== undefined) baseCfg.ttsApiKey = resolved.apiKey;
      if (resolved.customHeaders !== undefined) baseCfg.ttsCustomHeaders = resolved.customHeaders;
      if (resolved.ttsProtocol !== undefined) baseCfg.ttsProtocol = resolved.ttsProtocol;
      if (resolved.ttsVoiceId !== undefined) baseCfg.ttsVoiceId = resolved.ttsVoiceId;
      if (resolved.ttsEndpoint !== undefined) baseCfg.ttsEndpoint = resolved.ttsEndpoint;
      if (resolved.ttsEmotion !== undefined) baseCfg.ttsEmotion = resolved.ttsEmotion;
      if (resolved.defaultVoiceId !== undefined && !baseCfg.ttsVoiceId) baseCfg.ttsVoiceId = resolved.defaultVoiceId;
      if (resolved.speed !== undefined) baseCfg.ttsSpeed = resolved.speed;
      if (nodeModel) baseCfg.ttsModel = nodeModel;
    }
    return baseCfg;
  }

  if (nodeModel) {
    if (kind === 'image' || kind === 'character') baseCfg.imageModel = nodeModel;
    else if (kind === 'video') baseCfg.videoModel = nodeModel;
    else if (kind === 'text') baseCfg.llmModel = nodeModel;
    else if (kind === 'audio') baseCfg.ttsModel = nodeModel;
  }
  return baseCfg;
}

/**
 * 主进程 IPC 通道域：infinite（无限画布与 3D 导演台，含批次 4 单卡真取消、U205 媒体白名单与切片卡 4 跨服务商路由）
 */
function registerInfiniteIpc(ctx) {
  const {
    BrowserWindow,
    ipcMain,
    dialog,
    session,
    path,
    fs,
    infiniteBoardRepo,
    infiniteRunner,
    projectStore,
    allowMediaRoot,
    allowMediaPathsFromObject,
    mediaAllowlist,
    syncBaseMediaRoots,
    getMainWindow,
    getInfiniteBoardsDir,
    getProjectsDir,
    getFfmpegInfo,
    getRuntimeProvider,
    renderHtmlToPng,
    captureAnimationFrames,
    getPublicAppState,
    commandBus = null,
  } = ctx;

  const uiLocale = () => {
    try { return getPublicAppState?.()?.uiPrefs?.language || 'zh-CN'; } catch { return 'zh-CN'; }
  };
  const isEnUi = () => /^en(-|$)/i.test(String(uiLocale()));

  const activeInfiniteNodes = new Map();
  const remoteTaskService = createRemoteTaskService({
    infiniteBoardRepo,
    getBoardsDir: getInfiniteBoardsDir,
    allowMediaPathsFromObject,
    allowMediaRoot,
  });

  function makeNodeKey(boardId = 'default-board', nodeId = '') {
    return `${String(boardId || 'default-board')}::${String(nodeId || '')}`;
  }

  ipcMain.handle('stage3d:pickModelFile', async () => {
    const res = await dialog.showOpenDialog(getMainWindow(), {
      title: isEnUi() ? 'Import a 3D character, prop, or scene (GLB / GLTF / OBJ / FBX)' : '导入 3D 人物/商品/场景模型（GLB / GLTF / OBJ / FBX）',
      filters: [{ name: isEnUi() ? '3D models' : '3D 模型', extensions: ['glb', 'gltf', 'obj', 'fbx'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true, path: '' };
    const p = res.filePaths[0];
    if (allowMediaRoot) allowMediaRoot(p);
    return { canceled: false, path: p, name: path.basename(p), ext: path.extname(p).toLowerCase() };
  });

  ipcMain.handle('stage3d:exportPackage', async (_event, { name = 'stage3d', frameDataUrls = [], startDataUrl = '', endDataUrl = '', cameraSpec = {}, fps = 12 } = {}) => {
    const safeBaseName = String(name || 'stage3d').replace(/[^a-zA-Z0-9_-]/g, '_') || 'stage3d';
    const boardsDir = getInfiniteBoardsDir();
    const batchDir = path.join(boardsDir, `previs-${Date.now().toString(36)}`);
    fs.mkdirSync(batchDir, { recursive: true });
    if (allowMediaRoot) allowMediaRoot(batchDir);
    let startPngPath = '';
    let endPngPath = '';
    if (startDataUrl && String(startDataUrl).includes(',')) {
      const startB64 = String(startDataUrl).split(',')[1] || '';
      if (startB64) {
        startPngPath = path.join(batchDir, `${safeBaseName}-start.png`);
        fs.writeFileSync(startPngPath, Buffer.from(startB64, 'base64'));
      }
    }
    if (endDataUrl && String(endDataUrl).includes(',')) {
      const endB64 = String(endDataUrl).split(',')[1] || '';
      if (endB64) {
        endPngPath = path.join(batchDir, `${safeBaseName}-end.png`);
        fs.writeFileSync(endPngPath, Buffer.from(endB64, 'base64'));
      }
    }
    const cameraJsonPath = path.join(batchDir, `${safeBaseName}-camera.json`);
    fs.writeFileSync(cameraJsonPath, JSON.stringify(cameraSpec || {}, null, 2), 'utf8');

    let mp4Path = '';
    const ff = typeof getFfmpegInfo === 'function' ? getFfmpegInfo() : { ok: false };
    if (ff && ff.ok && ff.ffmpegPath) {
      try {
        const validFrames = Array.isArray(frameDataUrls)
          ? frameDataUrls.map((d) => (String(d || '').includes(',') ? String(d).split(',')[1] : '')).filter(Boolean)
          : [];
        if (validFrames.length >= 2) {
          const seqDir = path.join(batchDir, 'seq');
          fs.mkdirSync(seqDir, { recursive: true });
          validFrames.forEach((b64, idx) => {
            fs.writeFileSync(path.join(seqDir, `frame-${String(idx + 1).padStart(4, '0')}.png`), Buffer.from(b64, 'base64'));
          });
          const candidateMp4 = path.join(batchDir, `${safeBaseName}-motion.mp4`);
          const { execFile } = require('child_process');
          await new Promise((resolve, reject) => {
            execFile(ff.ffmpegPath, [
              '-y', '-framerate', String(Math.max(1, Number(fps) || 12)),
              '-i', path.join(seqDir, 'frame-%04d.png'),
              '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
              '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
              candidateMp4,
            ], { windowsHide: true, timeout: 60000 }, (err) => (err ? reject(err) : resolve()));
          });
          if (fs.existsSync(candidateMp4) && fs.statSync(candidateMp4).size > 256) {
            mp4Path = candidateMp4;
          }
        }
        if (!mp4Path && startPngPath) {
          const fallbackVid = await infiniteRunner.runInfiniteVideoClip({
            sourceImagePath: startPngPath,
            cameraMove: cameraSpec?.motionLabel || '缓慢前推（Dolly In）',
            prompt: cameraSpec?.summary || '3D 导演台运镜预演',
            durationSec: Number(cameraSpec?.durationSec) || 4,
            outDir: batchDir,
            ffmpegInfo: ff,
            renderHtmlToPng,
          });
          const fbPath = fallbackVid?.mp4Path || fallbackVid?.videoPath || '';
          if (fbPath && fs.existsSync(fbPath)) {
            mp4Path = fbPath;
          }
        }
      } catch {
        mp4Path = '';
      }
    }

    return {
      ok: true,
      startPngPath,
      endPngPath,
      mp4Path,
      cameraJsonPath,
      ffmpegAvailable: Boolean(ff?.ok),
    };
  });

  ipcMain.handle('infinite:listBoards', async (_event, payload = {}) => {
    const { projectId = '', boardId = '' } = payload && typeof payload === 'object' ? payload : {};
    if (projectId) {
      return boardCatalog.listBoards({
        boardsDir: getInfiniteBoardsDir(),
        boardId,
        projectId,
        projectsDir: typeof getProjectsDir === 'function' ? getProjectsDir() : '',
        projectStore: projectStore || null,
        locale: uiLocale(),
      }).boards;
    }
    return infiniteBoardRepo.listBoardsAsync(getInfiniteBoardsDir(), uiLocale());
  });

  ipcMain.handle('infinite:loadBoard', async (_event, { boardId, fallbackTitle } = {}) => {
    const board = await infiniteBoardRepo.loadBoardAsync(getInfiniteBoardsDir(), boardId, fallbackTitle, uiLocale());
    if (board && allowMediaPathsFromObject) allowMediaPathsFromObject(board);
    for (const node of board?.nodes || []) {
      if (!node.data?.localFilm) continue;
      try {
        const film = await verifyLocalMedia(node.data.localFilm.filePath, { allowlist: mediaAllowlist, ffmpegInfo: getFfmpegInfo?.() || {}, videoOnly: true });
        if (film.fingerprint !== node.data.localFilm.fingerprint) throw failure('MEDIA_CHANGED', '归档文件已变化，请重新归档验证已有文件，无需重新生成。');
      } catch (err) {
        node.data = { ...node.data, videoPath: '', status: 'error', badgeText: '归档文件待恢复', errorText: err.message, localFilm: { ...node.data.localFilm, availability: err.code || 'MEDIA_VERIFY_FAILED' } };
      }
    }
    return board;
  });

  ipcMain.handle('infinite:archiveLocalFilm', async (_event, payload = {}) => {
    try {
      if (!commandBus) throw failure('ARCHIVE_UNAVAILABLE', '归档服务尚未就绪，请稍后重试。');
      let filePath = normalizeLocalMediaReference(payload.filePath);
      if (payload.filePath) {
        syncBaseMediaRoots?.();
        if (!filePath || !mediaAllowlist?.isAllowedMediaPath(filePath)) throw failure('MEDIA_PATH_BLOCKED', '文件超出可信目录，请通过归档文件选择器重新选择。');
      } else {
        const picked = await dialog.showOpenDialog(getMainWindow(), {
          title: '验证并归档已有本地成片',
          properties: ['openFile'],
          filters: [{ name: '本地视频', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi'] }],
        });
        if (picked.canceled || !picked.filePaths?.length) return { canceled: true };
        filePath = picked.filePaths[0];
      }
      const env = await commandBus.dispatch('infinite.generateNode', { boardId: payload.boardId, nodeId: payload.nodeId, mode: 'compose', localVideoPath: filePath }, { source: 'ui', approvedFilePath: filePath });
      return env.data;
    } catch (err) {
      return { ok: false, code: err.code || 'ARCHIVE_FAILED', error: err.message || '归档失败，请重试已有文件。' };
    }
  });

  ipcMain.handle('infinite:saveBoard', async (_event, board) => {
    if (board && allowMediaPathsFromObject) allowMediaPathsFromObject(board);
    return infiniteBoardRepo.saveBoardAsync(getInfiniteBoardsDir(), board);
  });

  ipcMain.handle('infinite:renameBoard', async (_event, { boardId, title, projectId = '' } = {}) => {
    if (commandBus && typeof commandBus.dispatch === 'function') {
      const env = await commandBus.dispatch('infinite.renameBoard', { boardId, title, projectId }, { source: 'ui' });
      return env?.data || env;
    }
    return infiniteBoardRepo.renameBoardAsync(getInfiniteBoardsDir(), boardId, title, { source: 'ui' });
  });

  ipcMain.handle('infinite:deleteBoard', async (_event, { boardId } = {}) => {
    if (commandBus && typeof commandBus.dispatch === 'function') {
      const env = await commandBus.dispatch('infinite.deleteBoard', { boardId }, { source: 'ui' });
      return env?.data || env;
    }
    return infiniteBoardRepo.deleteBoardAsync(getInfiniteBoardsDir(), boardId);
  });

  // 画布卡片缩略图：原生异步压缩 + 内容哈希缓存；无 nativeImage 时回退原图
  ipcMain.handle('infinite:thumbnail', async (_event, { filePath = '', maxEdge = 640 } = {}) => {
    const p = String(filePath || '').trim();
    if (!p) return { ok: false, path: '', cached: false, reason: '缺少图片路径' };
    if (allowMediaRoot) allowMediaRoot(p);
    let cacheDir = '';
    try {
      const { app } = require('electron');
      cacheDir = path.join(app.getPath('userData'), 'assets', '.thumbs');
    } catch {
      cacheDir = path.join(path.dirname(p), '.thumbs');
    }
    return thumbnailCache.getThumbnail(p, { cacheDir, maxEdge });
  });

  ipcMain.handle('infinite:pickImage', async () => {
    const res = await dialog.showOpenDialog(getMainWindow(), {
      title: '添加本地参考图 / 分镜原图',
      filters: [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true, path: '' };
    const pickedPath = res.filePaths[0];
    if (allowMediaRoot) allowMediaRoot(pickedPath);
    const dims = mediaGen.probeLocalImageDimensions(pickedPath);
    const ratio = dims ? mediaCapabilities.closestStandardRatio(dims.width, dims.height) : '';
    return {
      canceled: false,
      path: pickedPath,
      width: dims?.width || 0,
      height: dims?.height || 0,
      ratio,
    };
  });

  ipcMain.handle('infinite:probeImage', (_event, { filePath = '' } = {}) => {
    const p = String(filePath || '').trim();
    if (!p || !fs.existsSync(p)) return { ok: false, width: 0, height: 0, ratio: '' };
    const dims = mediaGen.probeLocalImageDimensions(p);
    if (!dims) return { ok: false, width: 0, height: 0, ratio: '' };
    if (allowMediaRoot) allowMediaRoot(p);
    return {
      ok: true,
      width: dims.width,
      height: dims.height,
      ratio: mediaCapabilities.closestStandardRatio(dims.width, dims.height),
    };
  });

  ipcMain.handle('infinite:saveSnapshot', async (_event, payload = {}) => {
    const outPath = await infiniteRunner.saveDataUrlSnapshotAsync({
      ...payload,
      outDir: getInfiniteBoardsDir(),
    });
    if (outPath && allowMediaRoot) allowMediaRoot(outPath);
    return { ok: true, path: outPath };
  });

  // 批次 4：无限画布单卡真取消
  ipcMain.handle('infinite:cancelNode', (_event, { boardId = 'default-board', nodeId = '' } = {}) => {
    const cleanNodeId = String(nodeId || '').trim();
    const key = makeNodeKey(boardId, cleanNodeId);
    let cancelled = false;

    const controller = activeInfiniteNodes.get(key) || (cleanNodeId ? activeInfiniteNodes.get(cleanNodeId) : null);
    if (controller) {
      try { controller.abort(new Error('用户已取消该卡片生成任务。')); } catch {}
      activeInfiniteNodes.delete(key);
      if (cleanNodeId) activeInfiniteNodes.delete(cleanNodeId);
      cancelled = true;
    }

    const cancelFn = infiniteRunner.cancelInfiniteNode
      || infiniteRunner.cancelNode
      || infiniteRunner.cancelRunningNode
      || infiniteRunner.abortNode;
    if (typeof cancelFn === 'function') {
      try {
        const res = cancelFn({ boardId, nodeId: cleanNodeId }) || cancelFn(cleanNodeId);
        if (res === true || res?.ok || res?.cancelled) cancelled = true;
      } catch {}
    }

    return { ok: true, cancelled, boardId, nodeId: cleanNodeId };
  });

  function sendInfiniteProgress(boardId = 'default-board', nodeId = '', payload = {}) {
    const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return;
    try {
      win.webContents?.send?.('infinite:node_progress', { boardId, nodeId, ...payload });
    } catch {}
  }

  function resolveRemoteProviderForNode(rt = {}, node = {}) {
    const kind = String(rt.kind || '').toLowerCase() === 'video' ? 'video' : 'image';
    return resolveProviderConfigForNode(ctx, {
      kind,
      model: rt.model || node?.data?.model || '',
      modelProviderId: rt.providerId || node?.data?.modelProviderId || '',
    });
  }

  ipcMain.handle('infinite:refreshRemoteTask', async (_event, { boardId = 'default-board', nodeId = '' } = {}) => {
    const cleanNodeId = String(nodeId || '').trim();
    const board = await infiniteBoardRepo.loadBoardAsync(getInfiniteBoardsDir(), boardId);
    const node = (board.nodes || []).find((n) => n.id === cleanNodeId) || null;
    if (!node) throw new Error(`未找到画布节点 ${cleanNodeId}`);
    const rt = node.data?.remoteTask;
    if (!rt || !String(rt.taskId || '').trim()) {
      return { ok: false, state: 'none', boardId, nodeId: cleanNodeId, board, node };
    }
    const providerConfig = resolveRemoteProviderForNode(rt, node);
    const res = await remoteTaskService.refreshRemoteTask({
      boardId,
      nodeId: cleanNodeId,
      providerConfig,
      outDir: getInfiniteBoardsDir(),
      ffprobePath: typeof getFfmpegInfo === 'function' ? (getFfmpegInfo()?.ffprobePath || '') : '',
      emit: (payload) => sendInfiniteProgress(boardId, cleanNodeId, payload),
    });
    if (res?.board && allowMediaPathsFromObject) {
      try { allowMediaPathsFromObject(res.board); } catch {}
    }
    return res;
  });

  ipcMain.handle('infinite:abandonRemoteTask', async (_event, { boardId = 'default-board', nodeId = '' } = {}) => {
    const cleanNodeId = String(nodeId || '').trim();
    const board = await infiniteBoardRepo.loadBoardAsync(getInfiniteBoardsDir(), boardId);
    const node = (board.nodes || []).find((n) => n.id === cleanNodeId) || null;
    if (!node) throw new Error(`未找到画布节点 ${cleanNodeId}`);
    const rt = node.data?.remoteTask;
    const providerConfig = rt ? resolveRemoteProviderForNode(rt, node) : {};
    const res = await remoteTaskService.abandonRemoteTask({
      boardId,
      nodeId: cleanNodeId,
      providerConfig,
      emit: (payload) => sendInfiniteProgress(boardId, cleanNodeId, payload),
    });
    if (res?.board && allowMediaPathsFromObject) {
      try { allowMediaPathsFromObject(res.board); } catch {}
    }
    return res;
  });

  ipcMain.handle('infinite:runNode', async (_event, payload = {}) => {
    const kind = String(payload.nodeType || 'image');
    const boardId = String(payload.boardId || 'default-board');
    const nodeId = String(payload.nodeId || '');
    const outDir = getInfiniteBoardsDir();
    if (allowMediaRoot) allowMediaRoot(outDir);
    if (allowMediaPathsFromObject) allowMediaPathsFromObject(payload);

    const nodeModel = String(payload.model || '').trim();
    const nodeProviderId = String(payload.modelProviderId || payload.providerId || '').trim();
    const providerConfig = resolveProviderConfigForNode(ctx, {
      kind,
      model: nodeModel,
      modelProviderId: nodeProviderId,
    });
    const ffmpegInfo = getFfmpegInfo();

    const forceNewSubmit = payload.forceNewSubmit === true;
    const existingKey = makeNodeKey(boardId, nodeId);
    const runningController = activeInfiniteNodes.get(existingKey);
    if (runningController) {
      try { runningController.abort(new Error('同卡片新任务启动，自动取消旧任务。')); } catch {}
      activeInfiniteNodes.delete(existingKey);
    }
    if (!forceNewSubmit && nodeId) {
      const existingBoard = await infiniteBoardRepo.loadBoardAsync(outDir, boardId);
      const existingNode = (existingBoard.nodes || []).find((n) => n.id === nodeId) || null;
      const existingRt = existingNode?.data?.remoteTask;
      if (existingRt && String(existingRt.taskId || '').trim()) {
        let refreshed;
        try {
          refreshed = await remoteTaskService.refreshRemoteTask({
            boardId,
            nodeId,
            providerConfig: providerConfig,
            outDir,
            ffprobePath: ffmpegInfo?.ffprobePath || '',
            emit: (p) => sendInfiniteProgress(boardId, nodeId, p),
          });
        } catch {
          return { ok: true, pendingRemote: true, status: 'remote_pending', boardId, nodeId, taskId: existingRt.taskId, remoteTask: existingRt, message: '只读续查暂时失败，保留原任务编号，不重复提交。' };
        }
        if (refreshed.state === 'done') {
          return {
            ...refreshed,
            ok: true,
            pendingRemote: false,
            status: 'done',
            boardId,
            nodeId,
            alreadyCommitted: true,
          };
        }
        if (refreshed.state === 'pending') {
          const rt = refreshed.remoteTask || existingRt;
          return {
            ok: true,
            pendingRemote: true,
            status: 'remote_pending',
            boardId,
            nodeId,
            taskId: rt.taskId,
            queuePosition: rt.queuePosition ?? null,
            elapsedSec: rt.elapsedSec ?? 0,
            progress: rt.progress ?? null,
            remoteTask: rt,
            board: refreshed.board,
            message: '上游处理中，正在续查原任务，未重复提交。',
          };
        }
        // 已有远程编号时只做只读查询：查询失败/过期/渠道切换也绝不自动重新 POST 付费任务。
        throw new Error(refreshed.state === 'stale'
          ? '检测到渠道或模型已切换，旧上游任务已作废；请手动重新生成。'
          : (refreshed.error || '上游任务查询未完成，已保留只读状态，未重复提交。'));
      }
    }

    const key = makeNodeKey(boardId, nodeId);
    const prevController = activeInfiniteNodes.get(key);
    if (prevController) {
      try { prevController.abort(new Error('同卡片新任务启动，自动取消旧任务。')); } catch {}
    }
    const controller = new AbortController();
    activeInfiniteNodes.set(key, controller);
    if (nodeId) activeInfiniteNodes.set(nodeId, controller);

    const runToken = String(payload.runToken || '').trim();
    const emitNodeProgress = (info = {}) => {
      const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
      if (!win || win.isDestroyed()) return;
      const body = typeof info === 'string' ? { message: info } : (info && typeof info === 'object' ? info : {});
      try {
        win.webContents.send('infinite:node_progress', {
          boardId,
          nodeId,
          ...(runToken ? { runToken } : {}),
          ...body,
        });
      } catch {}
    };

    const handleTaskSubmitted = async (meta = {}) => {
      const rt = mediaGen.normalizeRemoteTask(meta);
      if (!rt.taskId) return;
      try {
        await remoteTaskService.commitNode(boardId, nodeId, { remoteTask: rt });
      } catch {}
      emitNodeProgress({
        status: 'running',
        isBusy: true,
        stage: 'submitted',
        progress: rt.progress ?? null,
        ...(rt.queuePosition !== undefined ? { queuePosition: rt.queuePosition } : {}),
        message: `上游任务已受理（任务号 ${String(rt.taskId).slice(-6)}），正在排队 / 渲染…`,
        remoteTask: rt,
      });
    };

    const queueTarget = resolveProviderEndpoint({
      kind: kind === 'video' ? 'video' : 'image',
      providerConfig,
    });
    const runWithLocalQueue = (shouldQueue, runFn) => {
      if (!shouldQueue) return runFn();
      return providerQueue.run({
        providerKey: queueTarget.providerKey,
        maxConcurrency: queueTarget.maxConcurrency,
        signal: controller.signal,
        onQueued: ({ ahead }) => emitNodeProgress({
          status: 'running',
          isBusy: true,
          stage: 'local_queued',
          progress: null,
          message: `本机单卡排队中（前方 ${ahead} 个任务）…`,
        }),
        taskFn: runFn,
      });
    };

    try {
      let result;
      if (kind === 'text') {
        emitNodeProgress({ phase: 'text', message: '正在生成文案脚本...' });
        result = await infiniteRunner.runInfiniteTextGen({
          ...payload,
          providerConfig,
          abortSignal: controller.signal,
        });
      } else if (kind === 'audio') {
        emitNodeProgress({ phase: 'audio', message: '正在生成语音配音...' });
        const audioBoard = await infiniteBoardRepo.loadBoardAsync(outDir, boardId);
        const audioNode = (audioBoard?.nodes || []).find((n) => n.id === nodeId) || null;
        const linkedProject = (typeof projectStore?.findProjectByBoard === 'function' && typeof getProjectsDir === 'function')
          ? projectStore.findProjectByBoard(getProjectsDir(), boardId)
          : null;
        const projCast = normalizeVoiceCast(linkedProject?.voiceCast);
        const boardCast = normalizeVoiceCast(audioBoard?.voiceCast);
        const effectiveCast = projCast.length > 0 ? projCast : boardCast;
        const roleHint = payload.roleName || payload.speaker || audioNode?.data?.roleName || audioNode?.data?.speaker || audioNode?.data?.title || payload.title || '';
        const castHit = resolveVoiceForShot({ roleName: roleHint, voice: payload.voice || '' }, effectiveCast);
        const audioProviderCfg = (!nodeProviderId && castHit.matched && castHit.providerId)
          ? resolveProviderConfigForNode(ctx, {
              kind: 'audio',
              model: castHit.modelId || nodeModel,
              modelProviderId: castHit.providerId,
            })
          : providerConfig;
        result = await infiniteRunner.runInfiniteAudioGen({
          ...payload,
          roleName: roleHint,
          voiceCast: effectiveCast,
          outDir,
          providerConfig: audioProviderCfg,
          ffmpegInfo,
          abortSignal: controller.signal,
        });
      } else if (kind === 'video') {
        const shouldQueueVideo = shouldQueueProviderRequest({
          kind: 'video',
          providerConfig,
          forceLocal: payload.forceLocal,
        });
        result = await runWithLocalQueue(
          shouldQueueVideo,
          () => infiniteRunner.runInfiniteVideoNode({
            ...payload,
            outDir,
            providerConfig,
            ffmpegInfo,
            renderHtmlToPng,
            captureAnimationFrames,
            sessionObj: session,
            BrowserWindow,
            abortSignal: controller.signal,
            onProgress: emitNodeProgress,
            onTaskSubmitted: handleTaskSubmitted,
          }),
        );
      } else if (kind === 'compose') {
        const composeBoard = await infiniteBoardRepo.loadBoardAsync(outDir, boardId);
        const composeNode = (composeBoard?.nodes || []).find((n) => n.id === nodeId) || null;
        const linkedProject = (typeof projectStore?.findProjectByBoard === 'function' && typeof getProjectsDir === 'function')
          ? projectStore.findProjectByBoard(getProjectsDir(), boardId)
          : null;
        const effectiveAudioMode = payload.audioMode
          || composeNode?.data?.audioMode
          || linkedProject?.audioMode
          || composeBoard?.audioMode
          || '';
        result = await infiniteRunner.runInfiniteComposeGen({
          ...payload,
          audioMode: effectiveAudioMode,
          outDir,
          ffmpegInfo,
          abortSignal: controller.signal,
          onProgress: emitNodeProgress,
        });
      } else {
        result = await runWithLocalQueue(
          shouldQueueProviderRequest({
            kind: 'image',
            providerConfig,
            forceLocal: payload.forceLocal,
          }),
          () => infiniteRunner.runInfiniteImageDraw({
            ...payload,
            outDir,
            providerConfig,
            renderHtmlToPng,
            sessionObj: session,
            BrowserWindow,
            abortSignal: controller.signal,
            onProgress: emitNodeProgress,
            onTaskSubmitted: handleTaskSubmitted,
          }),
        );
      }
      if (result && allowMediaPathsFromObject) allowMediaPathsFromObject(result);
      return result;
    } catch (err) {
      if (mediaGen.isRemotePendingError(err) || err?.pendingRemote === true) {
        const rt = mediaGen.normalizeRemoteTask(err.remoteTask || {});
        try {
          const saved = await remoteTaskService.commitNode(boardId, nodeId, {
            status: 'remote_pending',
            isBusy: false,
            busyText: '',
            busyPercent: null,
            busyStage: '',
            errorText: '',
            remoteTask: rt,
          });
          emitNodeProgress({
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
            boardId,
            nodeId,
            taskId: rt.taskId,
            queuePosition: rt.queuePosition ?? null,
            elapsedSec: rt.elapsedSec || 0,
            progress: rt.progress ?? null,
            remoteTask: rt,
            board: saved.board,
            message: '任务已提交，正在等待上游返回。',
          };
        } catch {}
      }
      let upstreamHost = '';
      try {
        upstreamHost = mediaGen.originOfUrl(mediaGen.providerBaseUrlFor(kind === 'video' ? 'video' : 'image', providerConfig)).replace(/^https?:\/\//, '');
      } catch {}
      const rawErrText = String(err?.message || '生成失败').trim();
      if (upstreamHost && !rawErrText.includes(upstreamHost)) {
        const errStatus = Number(err?.httpStatus || err?.status || 0);
        const wrapped = new Error(`${rawErrText}（渠道：${upstreamHost}${errStatus > 0 ? ` · HTTP ${errStatus}` : ''}）`);
        wrapped.code = err?.code;
        wrapped.httpStatus = err?.httpStatus;
        wrapped.aborted = err?.aborted;
        throw wrapped;
      }
      throw err;
    } finally {
      if (activeInfiniteNodes.get(key) === controller) activeInfiniteNodes.delete(key);
      if (nodeId && activeInfiniteNodes.get(nodeId) === controller) activeInfiniteNodes.delete(nodeId);
    }
  });
}

module.exports = { registerInfiniteIpc, resolveProviderConfigForNode };
