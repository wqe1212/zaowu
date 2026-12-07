'use strict';
/**
 * 无限画布远程任务续查 / 放弃服务（v0.0.03）。
 * 统一供 IPC 与 Agent 命令入口使用，保证「一个上游 taskId 只对应一次付费提交」。
 */
const mediaGen = require('./media-gen.cjs');

function createRemoteTaskService({
  infiniteBoardRepo,
  getBoardsDir,
  allowMediaPathsFromObject = null,
  allowMediaRoot = null,
} = {}) {
  if (!infiniteBoardRepo || typeof getBoardsDir !== 'function') {
    throw new Error('remoteTaskService 需要 infiniteBoardRepo 与 getBoardsDir');
  }
  const inflight = new Map();

  function markMedia(saved) {
    if (typeof allowMediaPathsFromObject === 'function') {
      try { allowMediaPathsFromObject(saved); } catch {}
    }
  }

  async function loadNode(boardId = 'default-board', nodeId = '') {
    const board = typeof infiniteBoardRepo.loadBoardAsync === 'function'
      ? await infiniteBoardRepo.loadBoardAsync(getBoardsDir(), boardId)
      : infiniteBoardRepo.loadBoard(getBoardsDir(), boardId);
    const node = (board.nodes || []).find((n) => n && n.id === nodeId) || null;
    return { board, node };
  }

  async function commitNode(boardId = 'default-board', nodeId = '', patch = {}) {
    const fresh = typeof infiniteBoardRepo.loadBoardAsync === 'function'
      ? await infiniteBoardRepo.loadBoardAsync(getBoardsDir(), boardId)
      : infiniteBoardRepo.loadBoard(getBoardsDir(), boardId);
    const idx = (fresh.nodes || []).findIndex((n) => n && n.id === nodeId);
    if (idx < 0) throw new Error(`目标画布节点 ${nodeId} 已被删除，后台结果未写入`);
    fresh.nodes[idx] = {
      ...fresh.nodes[idx],
      data: { ...(fresh.nodes[idx].data || {}), ...patch },
    };
    const saved = typeof infiniteBoardRepo.saveBoardAsync === 'function'
      ? await infiniteBoardRepo.saveBoardAsync(getBoardsDir(), fresh)
      : infiniteBoardRepo.saveBoard(getBoardsDir(), fresh);
    markMedia(saved);
    return { board: saved, node: saved.nodes.find((n) => n.id === nodeId) || null };
  }

  function emitProgress(emit, payload) {
    if (typeof emit !== 'function') return;
    try { emit(payload); } catch {}
  }

  async function doRefresh({
    boardId = 'default-board',
    nodeId = '',
    providerConfig = {},
    outDir = '',
    ffprobePath = '',
    fetchImpl = undefined,
    abortSignal = null,
    emit = null,
  } = {}) {
    const { node } = await loadNode(boardId, nodeId);
    if (!node) throw new Error(`未找到画布节点 ${nodeId}`);
    const remoteTask = node.data?.remoteTask;
    if (!remoteTask || !String(remoteTask.taskId || '').trim()) {
      return { ok: false, state: 'none', boardId, nodeId, node };
    }

    if (mediaGen.isRemoteTaskExpired(remoteTask)) {
      const errText = mediaGen.remoteTaskExpiredMessage(remoteTask);
      const { board, node: savedNode } = await commitNode(boardId, nodeId, {
        status: 'error',
        isBusy: false,
        busyText: '',
        busyPercent: null,
        busyStage: '',
        errorText: errText,
        remoteTask: null,
      });
      emitProgress(emit, { status: 'error', isBusy: false, stage: 'expired', progress: null, message: errText });
      return { ok: false, state: 'expired', boardId, nodeId, board, node: savedNode, error: errText, remoteTask: null };
    }

    if (mediaGen.isRemoteTaskProviderMismatch(remoteTask, providerConfig, remoteTask.kind)) {
      const errText = '检测到渠道 / 模型已切换，旧上游任务已自动作废，正在按当前渠道重新提交。';
      const { board, node: savedNode } = await commitNode(boardId, nodeId, {
        status: 'prompted',
        isBusy: false,
        busyText: '',
        busyPercent: null,
        busyStage: '',
        errorText: '',
        remoteTask: null,
      });
      emitProgress(emit, { status: 'prompted', isBusy: false, stage: 'stale', progress: null, message: errText });
      return { ok: false, state: 'stale', boardId, nodeId, board, node: savedNode, error: errText, remoteTask: null };
    }

    const res = await mediaGen.pollRemoteMediaTaskOnce({
      remoteTask,
      providerConfig,
      outDir: outDir || getBoardsDir(),
      outPngPath: remoteTask.kind === 'video' ? '' : (remoteTask.outPath || ''),
      outMp4Path: remoteTask.kind === 'video' ? (remoteTask.outPath || '') : '',
      boardId,
      nodeId,
      fetchImpl: fetchImpl || globalThis.fetch,
      abortSignal,
      ffprobePath,
      onProgress: (prog) => emitProgress(emit, {
        ...prog,
        status: 'remote_pending',
        isBusy: false,
        remoteTask,
        stage: prog?.stage || 'downloading',
      }),
    });

    if (res.state === 'done') {
      const completed = Array.isArray(remoteTask.completedVariants) ? remoteTask.completedVariants : [];
      if (remoteTask.kind === 'video' && res.videoPath) {
        const { board, node: savedNode } = await commitNode(boardId, nodeId, {
          status: 'done',
          isBusy: false,
          busyText: '',
          busyPercent: null,
          busyStage: '',
          errorText: '',
          remoteTask: null,
          videoPath: res.videoPath,
          ...(Number(res.durationSec) > 0 ? { durationSec: Number(res.durationSec) } : {}),
          ...(Number(res.actualWidth) > 0 && Number(res.actualHeight) > 0
            ? { actualWidth: Number(res.actualWidth), actualHeight: Number(res.actualHeight) }
            : {}),
        });
        emitProgress(emit, { status: 'done', isBusy: false, stage: 'done', progress: 100, message: '上游视频已完成并拉回画布' });
        return { ok: true, state: 'done', boardId, nodeId, board, node: savedNode, videoPath: res.videoPath };
      }

      if (res.imagePath) {
        if (typeof allowMediaRoot === 'function') {
          try { allowMediaRoot(res.imagePath); } catch {}
        }
        const newVariant = {
          shotNo: completed.length + 1,
          label: '后台续查',
          mediaKind: 'image',
          path: res.imagePath,
          source: 'remote_image',
          note: remoteTask.model || '',
          ...(Number(res.actualWidth) > 0 && Number(res.actualHeight) > 0
            ? { actualWidth: Number(res.actualWidth), actualHeight: Number(res.actualHeight) }
            : {}),
          ...(res.inferredRatio ? { ratio: res.inferredRatio } : {}),
        };
        const variants = [...completed, newVariant].filter((v) => v && v.path);
        const uniqueVariants = [];
        const seen = new Set();
        for (const v of variants) {
          if (seen.has(v.path)) continue;
          seen.add(v.path);
          uniqueVariants.push(v);
        }
        const patch = {
          status: 'done',
          isBusy: false,
          busyText: '',
          busyPercent: null,
          busyStage: '',
          errorText: '',
          remoteTask: null,
          imagePath: uniqueVariants[0]?.path || res.imagePath,
          variants: uniqueVariants,
          selectedVariantIndex: 0,
          ...(Number(res.actualWidth) > 0 && Number(res.actualHeight) > 0
            ? { actualWidth: Number(res.actualWidth), actualHeight: Number(res.actualHeight) }
            : {}),
          ...(res.inferredRatio ? { ratio: res.inferredRatio } : {}),
        };
        const { board, node: savedNode } = await commitNode(boardId, nodeId, patch);
        emitProgress(emit, { status: 'done', isBusy: false, stage: 'done', progress: 100, message: '上游图片已完成并拉回画布' });
        return {
          ok: true,
          state: 'done',
          boardId,
          nodeId,
          board,
          node: savedNode,
          imagePath: patch.imagePath,
          variants: uniqueVariants,
          actualWidth: res.actualWidth || 0,
          actualHeight: res.actualHeight || 0,
        };
      }
    }

    if (res.state === 'pending') {
      const nextTask = res.remoteTask || remoteTask;
      const { board, node: savedNode } = await commitNode(boardId, nodeId, {
        status: 'remote_pending',
        isBusy: false,
        busyText: '',
        busyPercent: null,
        busyStage: '',
        errorText: '',
        remoteTask: nextTask,
      });
      emitProgress(emit, {
        status: 'remote_pending',
        isBusy: false,
        stage: 'remote_pending',
        progress: nextTask?.progress ?? null,
        queuePosition: nextTask?.queuePosition ?? null,
        elapsedSec: nextTask?.elapsedSec ?? null,
        message: '上游仍在排队 / 渲染中，画布会在后台低频自动跟踪',
        remoteTask: nextTask,
      });
      return { ok: true, state: 'pending', boardId, nodeId, board, node: savedNode, remoteTask: nextTask };
    }

    // failed / expired：只有上游明确失败或查询地址彻底过期才标红。
    const errText = String(res.error?.message || '上游任务已失败').trim();
    const { board, node: savedNode } = await commitNode(boardId, nodeId, {
      status: 'error',
      isBusy: false,
      busyText: '',
      busyPercent: null,
      busyStage: '',
      errorText: errText,
      remoteTask: null,
    });
    emitProgress(emit, { status: 'error', isBusy: false, stage: 'error', progress: null, message: errText });
    return { ok: false, state: res.state || 'failed', boardId, nodeId, board, node: savedNode, error: errText };
  }

  function refreshRemoteTask(args = {}) {
    const key = `${args.boardId || 'default-board'}::${args.nodeId || ''}`;
    if (inflight.has(key)) return inflight.get(key);
    const promise = doRefresh(args).finally(() => inflight.delete(key));
    inflight.set(key, promise);
    return promise;
  }

  async function abandonRemoteTask({
    boardId = 'default-board',
    nodeId = '',
    providerConfig = {},
    fetchImpl = undefined,
    emit = null,
  } = {}) {
    const { node } = await loadNode(boardId, nodeId);
    if (!node) throw new Error(`未找到画布节点 ${nodeId}`);
    const remoteTask = node.data?.remoteTask;
    let cancelRes = { supported: false, cancelled: false, note: '本地没有待跟踪的上游任务。' };
    if (remoteTask && String(remoteTask.taskId || '').trim()) {
      cancelRes = await mediaGen.cancelRemoteMediaTask({
        remoteTask,
        providerConfig,
        fetchImpl: fetchImpl || globalThis.fetch,
      });
    }
    const { board, node: savedNode } = await commitNode(boardId, nodeId, {
      status: 'prompted',
      isBusy: false,
      busyText: '',
      busyPercent: null,
      busyStage: '',
      errorText: '',
      remoteTask: null,
    });
    emitProgress(emit, {
      status: 'prompted',
      isBusy: false,
      stage: 'cancelled',
      progress: null,
      message: cancelRes.note || '',
    });
    return {
      ok: true,
      boardId,
      nodeId,
      board,
      node: savedNode,
      supported: Boolean(cancelRes.supported),
      cancelled: Boolean(cancelRes.cancelled),
      note: cancelRes.note || '',
    };
  }

  return {
    refreshRemoteTask,
    abandonRemoteTask,
    loadNode,
    commitNode,
  };
}

module.exports = { createRemoteTaskService };
