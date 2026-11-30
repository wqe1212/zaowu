'use strict';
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
      if (resolved.baseUrl !== undefined) baseCfg.ttsBaseUrl = resolved.baseUrl;
      if (resolved.apiKey !== undefined) baseCfg.ttsApiKey = resolved.apiKey;
      if (resolved.customHeaders !== undefined) baseCfg.ttsCustomHeaders = resolved.customHeaders;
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
    allowMediaRoot,
    allowMediaPathsFromObject,
    getMainWindow,
    getInfiniteBoardsDir,
    getFfmpegInfo,
    getRuntimeProvider,
    renderHtmlToPng,
    captureAnimationFrames,
  } = ctx;

  const activeInfiniteNodes = new Map();

  function makeNodeKey(boardId = 'default-board', nodeId = '') {
    return `${String(boardId || 'default-board')}::${String(nodeId || '')}`;
  }

  ipcMain.handle('stage3d:pickModelFile', async () => {
    const res = await dialog.showOpenDialog(getMainWindow(), {
      title: '导入 3D 人物/商品/场景模型（GLB / GLTF / OBJ / FBX）',
      filters: [{ name: '3D 模型', extensions: ['glb', 'gltf', 'obj', 'fbx'] }],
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

  ipcMain.handle('infinite:listBoards', () => infiniteBoardRepo.listBoards(getInfiniteBoardsDir()));

  ipcMain.handle('infinite:loadBoard', (_event, { boardId, fallbackTitle } = {}) => {
    const board = infiniteBoardRepo.loadBoard(getInfiniteBoardsDir(), boardId, fallbackTitle);
    if (board && allowMediaPathsFromObject) allowMediaPathsFromObject(board);
    return board;
  });

  ipcMain.handle('infinite:saveBoard', (_event, board) => {
    if (board && allowMediaPathsFromObject) allowMediaPathsFromObject(board);
    return infiniteBoardRepo.saveBoard(getInfiniteBoardsDir(), board);
  });

  ipcMain.handle('infinite:renameBoard', (_event, { boardId, title } = {}) => (
    infiniteBoardRepo.renameBoard(getInfiniteBoardsDir(), boardId, title)
  ));

  ipcMain.handle('infinite:deleteBoard', (_event, { boardId } = {}) => (
    infiniteBoardRepo.deleteBoard(getInfiniteBoardsDir(), boardId)
  ));

  ipcMain.handle('infinite:pickImage', async () => {
    const res = await dialog.showOpenDialog(getMainWindow(), {
      title: '添加本地参考图 / 分镜原图',
      filters: [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true, path: '' };
    if (allowMediaRoot) allowMediaRoot(res.filePaths[0]);
    return { canceled: false, path: res.filePaths[0] };
  });

  ipcMain.handle('infinite:saveSnapshot', (_event, payload = {}) => {
    const outPath = infiniteRunner.saveDataUrlSnapshot({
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
        result = await infiniteRunner.runInfiniteAudioGen({
          ...payload,
          outDir,
          providerConfig,
          ffmpegInfo,
          abortSignal: controller.signal,
        });
      } else if (kind === 'video') {
        result = await infiniteRunner.runInfiniteVideoNode({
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
        });
      } else if (kind === 'compose') {
        result = await infiniteRunner.runInfiniteComposeGen({
          ...payload,
          outDir,
          ffmpegInfo,
          abortSignal: controller.signal,
          onProgress: emitNodeProgress,
        });
      } else {
        result = await infiniteRunner.runInfiniteImageDraw({
          ...payload,
          outDir,
          providerConfig,
          renderHtmlToPng,
          sessionObj: session,
          BrowserWindow,
          abortSignal: controller.signal,
          onProgress: emitNodeProgress,
        });
      }
      if (result && allowMediaPathsFromObject) allowMediaPathsFromObject(result);
      return result;
    } finally {
      if (activeInfiniteNodes.get(key) === controller) activeInfiniteNodes.delete(key);
      if (nodeId && activeInfiniteNodes.get(nodeId) === controller) activeInfiniteNodes.delete(nodeId);
    }
  });
}

module.exports = { registerInfiniteIpc, resolveProviderConfigForNode };
