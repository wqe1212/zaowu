'use strict';
/**
 * 专家画布 SOP 增量局域修改器（P-03 / X-24）：
 * - 对现有工作流执行原子级 add_node / update_node / delete_node / add_edge / update_edge / delete_edge 操作；
 * - 严格保留未修改节点的坐标 position、Prompt、槽位、锁定标记 locked 与自定义字段，不整张清空覆盖。
 */

const { NODE_KINDS, NODE_KIND_LABELS, VALID_SLOTS, validateSop } = require('./sop-schema.cjs');

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function makeUniqueNodeId(existingIds, hint = 'step') {
  const base = String(hint || 'step')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/^_+|_+$/g, '') || 'step';
  if (!existingIds.has(base)) return base;
  let i = 2;
  while (existingIds.has(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}

function makeUniqueEdgeId(existingEdgeIds, source, target) {
  const base = `e_${source}_${target}`;
  if (!existingEdgeIds.has(base)) return base;
  let i = 2;
  while (existingEdgeIds.has(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}

function computeNonOverlappingPosition(nodes, desired) {
  let x = Number(desired?.x);
  let y = Number(desired?.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    const maxX = nodes.reduce((acc, n) => Math.max(acc, Number(n?.position?.x) || 0), 40);
    x = maxX + 320;
    y = 140;
  }
  const hasConflict = (cx, cy) => nodes.some(
    (n) => Math.abs((Number(n?.position?.x) || 0) - cx) < 120 && Math.abs((Number(n?.position?.y) || 0) - cy) < 80,
  );
  let attempts = 0;
  while (hasConflict(x, y) && attempts < 12) {
    y += 180;
    attempts++;
  }
  return { x: Math.round(x), y: Math.round(y) };
}

function normalizeNewNode(rawNode, nodes) {
  const existingIds = new Set(nodes.map((n) => n.id));
  const id = rawNode.id && !existingIds.has(rawNode.id)
    ? String(rawNode.id).trim()
    : makeUniqueNodeId(existingIds, rawNode.id || rawNode.kind || 'node');
  const kind = NODE_KINDS.includes(rawNode.kind) ? rawNode.kind : 'llm';
  const defaultSlot = ['llm', 'image', 'video', 'tts'].includes(kind) ? kind : 'none';
  const slot = VALID_SLOTS.includes(rawNode.slot) ? rawNode.slot : defaultSlot;

  return {
    ...deepClone(rawNode),
    id,
    title: String(rawNode.title || '新增环节').trim(),
    kind,
    slot,
    roleLabel: rawNode.roleLabel || NODE_KIND_LABELS[kind] || '自定义环节',
    systemPrompt: rawNode.systemPrompt !== undefined ? String(rawNode.systemPrompt) : '',
    inputMapping: Array.isArray(rawNode.inputMapping) ? deepClone(rawNode.inputMapping) : [],
    outputSchema: Array.isArray(rawNode.outputSchema) ? deepClone(rawNode.outputSchema) : [],
    requiresReview: rawNode.requiresReview !== undefined ? Boolean(rawNode.requiresReview) : kind === 'review',
    position: computeNonOverlappingPosition(nodes, rawNode.position),
  };
}

function normalizeNewEdge(rawEdge, edges) {
  const existingEdgeIds = new Set(edges.map((e) => e.id).filter(Boolean));
  const label = String(rawEdge.label || '');
  const inferredReject = rawEdge.edgeType === 'reject'
    || /驳回|退回|打回|重做|返工|不通过/.test(label);
  const edgeType = rawEdge.edgeType === 'reject' || inferredReject ? 'reject' : 'flow';
  return {
    ...deepClone(rawEdge),
    id: rawEdge.id && !existingEdgeIds.has(rawEdge.id)
      ? String(rawEdge.id)
      : makeUniqueEdgeId(existingEdgeIds, rawEdge.source, rawEdge.target),
    source: String(rawEdge.source),
    target: String(rawEdge.target),
    label,
    edgeType,
    ...(edgeType === 'reject' ? { maxRetries: Number(rawEdge.maxRetries) > 0 ? Number(rawEdge.maxRetries) : 3 } : {}),
  };
}

/**
 * 对已有 SOP 执行一组局域补丁操作，保证未触及节点的坐标、提示词和锁定配置 100% 原样保持。
 * @param {object} baseSop 原始 SOP 对象
 * @param {Array|object} operations 单条操作或操作数组
 * @returns {{ ok: boolean, sop?: object, changes?: string[], errors?: string[] }}
 */
function patchSopIncrementally(baseSop, operations = []) {
  if (!baseSop || typeof baseSop !== 'object') {
    return { ok: false, errors: ['缺少待修改的基础 SOP 对象'] };
  }
  const opList = Array.isArray(operations) ? operations : [operations];
  if (opList.length === 0) {
    return { ok: false, errors: ['补丁操作列表不能为空'] };
  }

  const draft = deepClone(baseSop);
  draft.meta = draft.meta || { id: 'custom-sop', name: '自定义工作流' };
  draft.inputs = Array.isArray(draft.inputs) ? draft.inputs : [];
  draft.nodes = Array.isArray(draft.nodes) ? draft.nodes : [];
  draft.edges = Array.isArray(draft.edges) ? draft.edges : [];

  const changes = [];
  const warnings = [];

  for (let i = 0; i < opList.length; i++) {
    const op = opList[i];
    if (!op || typeof op !== 'object' || !op.op) {
      return { ok: false, errors: [`第 ${i + 1} 条操作缺少有效的 op 类型`] };
    }

    if (op.op === 'add_node') {
      const rawNode = op.node && typeof op.node === 'object' ? op.node : op;
      if (!rawNode.title && !rawNode.id) {
        return { ok: false, errors: [`第 ${i + 1} 条 add_node 缺少 node.title`] };
      }

      const afterNode = op.afterNodeId ? draft.nodes.find((n) => n.id === op.afterNodeId) : null;
      const beforeNode = op.beforeNodeId ? draft.nodes.find((n) => n.id === op.beforeNodeId) : null;

      let suggestedPos = rawNode.position;
      if (!suggestedPos) {
        if (afterNode && beforeNode) {
          suggestedPos = {
            x: Math.round(((afterNode.position?.x || 0) + (beforeNode.position?.x || 320)) / 2),
            y: Math.round(((afterNode.position?.y || 140) + (beforeNode.position?.y || 140)) / 2),
          };
        } else if (afterNode) {
          suggestedPos = {
            x: (Number(afterNode.position?.x) || 40) + 320,
            y: Number(afterNode.position?.y) || 140,
          };
        } else if (beforeNode) {
          suggestedPos = {
            x: Math.max(20, (Number(beforeNode.position?.x) || 360) - 320),
            y: Number(beforeNode.position?.y) || 140,
          };
        }
      }

      const newNode = normalizeNewNode({ ...rawNode, position: suggestedPos }, draft.nodes);

      // 按拓扑直观位置插入数组顺序，不重排原有节点位置
      let insertIdx = draft.nodes.length;
      if (afterNode) {
        insertIdx = draft.nodes.findIndex((n) => n.id === afterNode.id) + 1;
      } else if (beforeNode) {
        insertIdx = Math.max(0, draft.nodes.findIndex((n) => n.id === beforeNode.id));
      }
      draft.nodes.splice(insertIdx, 0, newNode);

      // 自动插边：若指定了 insertInChain（或同时指定前后节点），桥接原有主流程连线
      if (afterNode && beforeNode) {
        const directEdgeIdx = draft.edges.findIndex(
          (e) => e.source === afterNode.id && e.target === beforeNode.id && e.edgeType !== 'reject',
        );
        if (directEdgeIdx >= 0) {
          const oldLabel = draft.edges[directEdgeIdx].label || '';
          draft.edges.splice(directEdgeIdx, 1);
          draft.edges.push(normalizeNewEdge({ source: afterNode.id, target: newNode.id, label: oldLabel, edgeType: 'flow' }, draft.edges));
          draft.edges.push(normalizeNewEdge({ source: newNode.id, target: beforeNode.id, label: '', edgeType: 'flow' }, draft.edges));
        } else {
          draft.edges.push(normalizeNewEdge({ source: afterNode.id, target: newNode.id, edgeType: 'flow' }, draft.edges));
          draft.edges.push(normalizeNewEdge({ source: newNode.id, target: beforeNode.id, edgeType: 'flow' }, draft.edges));
        }
      } else if (afterNode) {
        if (op.insertInChain) {
          const outgoingFlow = draft.edges.filter((e) => e.source === afterNode.id && e.edgeType !== 'reject');
          for (const edge of outgoingFlow) {
            edge.source = newNode.id;
          }
        }
        draft.edges.push(normalizeNewEdge({ source: afterNode.id, target: newNode.id, edgeType: 'flow', label: op.edgeLabel || '' }, draft.edges));
      } else if (beforeNode) {
        if (op.insertInChain) {
          const incomingFlow = draft.edges.filter((e) => e.target === beforeNode.id && e.edgeType !== 'reject');
          for (const edge of incomingFlow) {
            edge.target = newNode.id;
          }
        }
        draft.edges.push(normalizeNewEdge({ source: newNode.id, target: beforeNode.id, edgeType: 'flow', label: op.edgeLabel || '' }, draft.edges));
      }

      changes.push(`新增环节「${newNode.title}」(${newNode.id})`);
      continue;
    }

    if (op.op === 'update_node') {
      const targetId = op.nodeId || op.id;
      const idx = draft.nodes.findIndex((n) => n.id === targetId);
      if (idx < 0) {
        return { ok: false, errors: [`未找到待修改节点：${targetId}`] };
      }
      const existing = draft.nodes[idx];
      if (existing.locked && !op.force) {
        return { ok: false, errors: [`节点「${existing.title}」(${existing.id}) 已锁定，若确实要覆盖请显式传入 force: true`] };
      }
      const patch = op.patch && typeof op.patch === 'object' ? op.patch : {};
      const updated = {
        ...existing,
        ...deepClone(patch),
        id: existing.id, // 禁止篡改 id 破坏既有连线引用
        position: patch.position && Number.isFinite(Number(patch.position.x)) && Number.isFinite(Number(patch.position.y))
          ? { x: Number(patch.position.x), y: Number(patch.position.y) }
          : existing.position,
      };
      if (!NODE_KINDS.includes(updated.kind)) {
        return { ok: false, errors: [`不支持的节点类型 kind="${updated.kind}"`] };
      }
      if (updated.slot !== undefined && !VALID_SLOTS.includes(updated.slot)) {
        return { ok: false, errors: [`不支持的模型槽位 slot="${updated.slot}"`] };
      }
      draft.nodes[idx] = updated;
      changes.push(`更新环节「${updated.title}」(${updated.id})`);
      continue;
    }

    if (op.op === 'delete_node') {
      const targetId = op.nodeId || op.id;
      const idx = draft.nodes.findIndex((n) => n.id === targetId);
      if (idx < 0) {
        return { ok: false, errors: [`未找到待删除节点：${targetId}`] };
      }
      const existing = draft.nodes[idx];
      if (existing.locked && !op.force) {
        return { ok: false, errors: [`节点「${existing.title}」(${existing.id}) 已锁定，不可直接删除`] };
      }
      if (draft.nodes.length <= 1) {
        return { ok: false, errors: ['工作流至少需保留 1 个环节，无法删除最后一个节点'] };
      }

      const incoming = draft.edges.filter((e) => e.target === targetId && e.edgeType !== 'reject');
      const outgoing = draft.edges.filter((e) => e.source === targetId && e.edgeType !== 'reject');
      draft.nodes.splice(idx, 1);
      draft.edges = draft.edges.filter((e) => e.source !== targetId && e.target !== targetId);

      if (op.reconnect) {
        for (const inc of incoming) {
          for (const out of outgoing) {
            if (inc.source !== out.target) {
              const dup = draft.edges.some((e) => e.source === inc.source && e.target === out.target && e.edgeType !== 'reject');
              if (!dup) {
                draft.edges.push(normalizeNewEdge({ source: inc.source, target: out.target, edgeType: 'flow' }, draft.edges));
              }
            }
          }
        }
      }
      changes.push(`删除环节「${existing.title}」(${existing.id})`);
      continue;
    }

    if (op.op === 'add_edge') {
      const rawEdge = op.edge && typeof op.edge === 'object' ? op.edge : op;
      if (!rawEdge.source || !rawEdge.target) {
        return { ok: false, errors: [`第 ${i + 1} 条 add_edge 缺少 source 或 target`] };
      }
      const edgeType = rawEdge.edgeType === 'reject' ? 'reject' : 'flow';
      const dup = draft.edges.find(
        (e) => e.source === rawEdge.source && e.target === rawEdge.target && (e.edgeType || 'flow') === edgeType,
      );
      if (dup) {
        warnings.push(`连线 ${rawEdge.source} -> ${rawEdge.target} (${edgeType}) 已存在，已跳过重复创建`);
      } else {
        const added = normalizeNewEdge(rawEdge, draft.edges);
        draft.edges.push(added);
        changes.push(`新增连线 ${added.source} -> ${added.target} (${added.edgeType})`);
      }
      continue;
    }

    if (op.op === 'update_edge') {
      const idx = draft.edges.findIndex((e) => (
        (op.edgeId && e.id === op.edgeId)
        || (op.source && op.target && e.source === op.source && e.target === op.target)
      ));
      if (idx < 0) {
        return { ok: false, errors: [`未找到待修改连线`] };
      }
      const patch = op.patch && typeof op.patch === 'object' ? op.patch : {};
      draft.edges[idx] = { ...draft.edges[idx], ...deepClone(patch), id: draft.edges[idx].id };
      changes.push(`更新连线 ${draft.edges[idx].source} -> ${draft.edges[idx].target}`);
      continue;
    }

    if (op.op === 'delete_edge') {
      const beforeLen = draft.edges.length;
      draft.edges = draft.edges.filter((e) => {
        if (op.edgeId && e.id === op.edgeId) return false;
        if (op.source && op.target && e.source === op.source && e.target === op.target) {
          if (!op.edgeType || (e.edgeType || 'flow') === op.edgeType) return false;
        }
        return true;
      });
      if (draft.edges.length === beforeLen) {
        warnings.push('未匹配到可删除的连线');
      } else {
        changes.push(`移除连线 ${op.edgeId || `${op.source} -> ${op.target}`}`);
      }
      continue;
    }

    if (op.op === 'update_meta') {
      const patch = op.patch && typeof op.patch === 'object' ? op.patch : {};
      draft.meta = { ...draft.meta, ...deepClone(patch), id: draft.meta.id };
      changes.push('更新工作流元信息');
      continue;
    }

    return { ok: false, errors: [`未知的 SOP 补丁操作 op="${op.op}"`] };
  }

  const check = validateSop(draft);
  if (!check.ok) {
    return { ok: false, errors: check.errors };
  }

  return {
    ok: true,
    sop: draft,
    changes,
    warnings,
  };
}

module.exports = {
  patchSopIncrementally,
};
