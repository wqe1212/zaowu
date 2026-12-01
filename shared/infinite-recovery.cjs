'use strict';
/**
 * 无限画布节点恢复与远端任务展示的纯函数（v0.0.03）。
 * 只做数据推导，不触碰 IPC / 文件系统，便于 Node 单测直接覆盖。
 */

const BUSY_STATUSES = new Set(['running', 'queued']);

function hasPendingRemoteTask(nodeData = {}) {
  const task = nodeData?.remoteTask;
  return Boolean(task && typeof task === 'object' && String(task.taskId || '').trim());
}

/**
 * 判断节点是否仍处于本进程的活跃运行态。
 * 运行期广播刷新时据此避免把正在生成的卡片误判为重启遗留僵尸。
 */
function hasLiveRunToken(runTokenMap, boardId = 'default-board', nodeId = '', nodeData = {}) {
  const token = runTokenMap?.get?.(`${boardId}::${nodeId}`);
  if (!token || String(token).startsWith('cancelled_')) return false;
  return nodeData?.isBusy === true
    || nodeData?.status === 'running'
    || nodeData?.status === 'queued';
}

/**
 * 软件重启 / 切板加载磁盘节点时的状态收敛：
 * - 遗留 isBusy 且带 remoteTask.taskId：转为 remote_pending，交给后台低频续查；
 * - 遗留 isBusy 但没有任何上游凭证：清掉僵尸转圈，恢复 prompted；
 * - 正常节点原样返回。
 */
function reconcileRestoredNodeData(nodeData = {}) {
  const raw = (nodeData && typeof nodeData === 'object') ? { ...nodeData } : {};
  const looksBusy = raw.isBusy === true || BUSY_STATUSES.has(String(raw.status || ''));
  if (!looksBusy) {
    return { changed: false, reason: '', data: raw };
  }
  if (hasPendingRemoteTask(raw)) {
    return {
      changed: true,
      reason: 'remote_pending',
      data: {
        ...raw,
        status: 'remote_pending',
        isBusy: false,
        busyText: '',
        busyPercent: null,
        busyStage: '',
        errorText: '',
      },
    };
  }
  return {
    changed: true,
    reason: 'zombie_busy',
    data: {
      ...raw,
      status: 'prompted',
      isBusy: false,
      busyText: '',
      busyPercent: null,
      busyStage: '',
      errorText: '',
    },
  };
}

function reconcileRestoredBoard(board = {}) {
  const nodes = Array.isArray(board?.nodes) ? board.nodes : [];
  let recoveredCount = 0;
  let zombieCount = 0;
  let changed = false;
  const nextNodes = nodes.map((node) => {
    if (!node || typeof node !== 'object') return node;
    const res = reconcileRestoredNodeData(node.data || {});
    if (!res.changed) return node;
    changed = true;
    if (res.reason === 'remote_pending') recoveredCount += 1;
    else zombieCount += 1;
    return { ...node, data: res.data };
  });
  return {
    changed,
    recoveredCount,
    zombieCount,
    board: changed ? { ...board, nodes: nextNodes } : board,
  };
}

/** 超长排队时长文案：>= 1 小时显示「X小时Y分」，其余显示「X分Y秒」。 */
function formatRemoteWaitDuration(seconds = 0, isEn = false) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (isEn) {
    if (hours > 0) return `${hours}h ${mins}m`;
    if (mins > 0) return `${mins}m ${secs}s`;
    return `${secs}s`;
  }
  if (hours > 0) return `${hours}小时${mins}分`;
  if (mins > 0) return `${mins}分${secs}秒`;
  return `${secs}秒`;
}

/** 任务号末 6 位，用于卡片上肉眼核对同一上游任务。 */
function shortRemoteTaskId(remoteTask = {}) {
  const id = String(remoteTask?.taskId || '').trim();
  if (!id) return '';
  return id.length > 6 ? id.slice(-6) : id;
}

module.exports = {
  hasPendingRemoteTask,
  hasLiveRunToken,
  reconcileRestoredNodeData,
  reconcileRestoredBoard,
  formatRemoteWaitDuration,
  shortRemoteTaskId,
};
