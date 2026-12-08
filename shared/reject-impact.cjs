'use strict';
/**
 * 审核驳回的真实 DAG 影响集计算（前后端共用同一套纯函数，禁止两套口径漂移）。
 *
 * 旧实现直接按拓扑排序区间 [targetIdx, reviewIdx] 重置节点，会把与驳回目标
 * 无依赖关系的并行分支（如 B-roll）一起清缓存并重跑，在 BYOK 场景下白烧模型费用。
 *
 * 本模块只沿正向 flow 边（排除 reject 边）从 targetNodeId 计算下游可达集，
 * 再与本次回跳区间取交集；区间内的独立并行分支与已锁定且有有效产出的节点
 * 归入 reusedNodeIds，不删缓存、不调模型。
 */

const { topoSortNodes } = require('./template-engine.cjs');

/** 判断节点既有输出是否为可复用的非占位有效输出（前后端统一口径） */
function hasReusableNonPlaceholderOutput(val) {
  if (val === null || val === undefined) return false;
  if (typeof val === 'string') return val.trim().length > 0;
  if (Array.isArray(val)) return val.length > 0;
  if (typeof val !== 'object') return true;
  if (val._placeholder === true || val.isPlaceholder === true || val._skipped === true) {
    return false;
  }
  const visibleKeys = Object.keys(val).filter((k) => !k.startsWith('_'));
  return visibleKeys.length > 0;
}

/**
 * 计算一次审核驳回的真实影响集。
 *
 * @param {object} options
 * @param {Array} options.nodes SOP 节点列表
 * @param {Array} options.edges SOP 边列表
 * @param {string} options.targetNodeId 用户选择退回的目标节点
 * @param {string} options.reviewNodeId 当前审核节点
 * @param {boolean} [options.canSelfRedo] 逐镜重做（目标就是审核节点自身）
 * @param {(nodeId: string) => boolean} [options.canReuse] 判断节点是否已有可复用产出
 * @returns {{ok: boolean, error: string, targetNodeId: string, reviewNodeId: string,
 *   canSelfRedo: boolean, resetNodeIds: string[], reusedNodeIds: string[]}}
 */
function computeRejectImpact(options = {}) {
  const nodes = Array.isArray(options.nodes) ? options.nodes : [];
  const edges = Array.isArray(options.edges) ? options.edges : [];
  const targetNodeId = String(options.targetNodeId || '').trim();
  const reviewNodeId = String(options.reviewNodeId || '').trim();
  const canSelfRedo = options.canSelfRedo === true;
  const canReuse = typeof options.canReuse === 'function' ? options.canReuse : () => false;

  const empty = {
    ok: false,
    error: '',
    targetNodeId,
    reviewNodeId,
    canSelfRedo,
    resetNodeIds: [],
    reusedNodeIds: [],
  };

  if (!targetNodeId) {
    return { ...empty, error: '未指定退回目标节点' };
  }

  // 与 workflow-runner 的 targetNodes 使用同一拓扑排序，避免前后端口径漂移。
  const sortRes = topoSortNodes(nodes, edges);
  const ordered = sortRes.ok ? sortRes.orderedNodes : nodes;
  const indexMap = new Map(ordered.map((node, idx) => [node.id, idx]));

  if (!indexMap.has(targetNodeId)) {
    return { ...empty, error: `退回目标节点不存在：${targetNodeId}` };
  }

  // 逐镜重做：只重跑审核节点自身，其上游/并行已有有效产出的节点一律保留复用。
  if (canSelfRedo && targetNodeId === reviewNodeId) {
    const reviewIdxSelf = indexMap.get(reviewNodeId);
    const reusedSelf = ordered
      .slice(0, reviewIdxSelf)
      .filter((node) => node.id !== reviewNodeId && canReuse(node.id))
      .map((node) => node.id);
    return {
      ...empty,
      ok: true,
      resetNodeIds: [targetNodeId],
      reusedNodeIds: reusedSelf,
    };
  }

  // 沿正向 flow 边计算 target 的真实下游可达集（含 target 自身，排除 reject 边）。
  const reach = new Set([targetNodeId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of edges) {
      if (!edge || edge.edgeType === 'reject') continue;
      if (!reach.has(edge.source)) continue;
      if (!indexMap.has(edge.target)) continue;
      if (reach.has(edge.target)) continue;
      reach.add(edge.target);
      changed = true;
    }
  }

  const targetIdx = indexMap.get(targetNodeId);
  const hasReview = Boolean(reviewNodeId) && indexMap.has(reviewNodeId);
  const reviewIdx = hasReview ? indexMap.get(reviewNodeId) : ordered.length - 1;
  // review 位于 target 上游或数据异常时，只处理 target 到图末尾的可达部分。
  const upperIdx = reviewIdx >= targetIdx ? reviewIdx : ordered.length - 1;
  const range = ordered.slice(targetIdx, upperIdx + 1);

  const resetSet = new Set();
  const reuseSet = new Set();

  // 排在 targetIdx 之前且已有有效产出的前置/独立并行节点，在本次回跳中不会被重跑，
  // 同样属于「将复用 · 不重复扣费」集合，彻底消除与拓扑排序相对顺序的耦合。
  for (const node of ordered.slice(0, targetIdx)) {
    if (node.id === targetNodeId || (hasReview && node.id === reviewNodeId)) continue;
    if (canReuse(node.id)) reuseSet.add(node.id);
  }

  for (const node of range) {
    const isTarget = node.id === targetNodeId;
    const isReview = hasReview && node.id === reviewNodeId;
    const downstream = reach.has(node.id);
    if (!isTarget && !isReview && !downstream) {
      // 区间内与 target 无依赖关系的独立并行分支：保留现有产出，不重复扣费。
      if (canReuse(node.id)) reuseSet.add(node.id);
      continue;
    }
    if (!isTarget && !isReview && node.locked === true && canReuse(node.id)) {
      // 已锁定且有有效产出的节点：即使位于 target 下游也保留，不重跑。
      reuseSet.add(node.id);
      continue;
    }
    resetSet.add(node.id);
  }

  // 审核汇聚节点必须重新进入人工审核，不受 locked 影响。
  if (hasReview) {
    resetSet.add(reviewNodeId);
    reuseSet.delete(reviewNodeId);
  }
  // 目标节点必须重跑。
  resetSet.add(targetNodeId);
  reuseSet.delete(targetNodeId);

  const resetNodeIds = ordered.filter((node) => resetSet.has(node.id)).map((node) => node.id);
  const reusedNodeIds = ordered.filter((node) => reuseSet.has(node.id)).map((node) => node.id);

  return {
    ...empty,
    ok: true,
    resetNodeIds,
    reusedNodeIds,
  };
}

module.exports = {
  computeRejectImpact,
  hasReusableNonPlaceholderOutput,
};
