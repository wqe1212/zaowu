'use strict';
/**
 * 明文 SOP 版本化：稳定哈希、manifest、节点/字段级 diff。
 * 只做纯函数，不碰文件系统，方便主进程、测试和未来的 CLI 共用。
 */

const crypto = require('crypto');

function stableValue(value, depth = 0) {
  if (depth > 20) return '[depth-limit]';
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map((item) => stableValue(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    Object.keys(value).sort().forEach((key) => {
      out[key] = stableValue(value[key], depth + 1);
    });
    return out;
  }
  return value;
}

function canonicalJson(value) {
  return JSON.stringify(stableValue(value));
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function hashSop(sop) {
  return sha256(canonicalJson(sop));
}

function hashOutput(output) {
  return sha256(canonicalJson(output));
}

function shortHash(text, len = 12) {
  return String(text || '').slice(0, len);
}

function collectModelSlots(sop) {
  const slots = new Set();
  (Array.isArray(sop?.nodes) ? sop.nodes : []).forEach((node) => {
    const slot = String(node?.slot || '').trim();
    if (slot && slot !== 'none') slots.add(slot);
    const model = String(node?.model || node?.modelId || '').trim();
    if (model) slots.add(model);
  });
  return Array.from(slots);
}

function createManifest({
  sop,
  version,
  parentVersion = 0,
  createdAt = new Date().toISOString(),
  createdBy = '本地用户',
  note = '',
  estimatedCost = null,
  sourceFile = '',
}) {
  const safeSop = sop && typeof sop === 'object' ? sop : {};
  return {
    schemaVersion: '1.0',
    sopId: String(safeSop?.meta?.id || ''),
    sopName: String(safeSop?.meta?.name || ''),
    version: Number(version) || 1,
    parentVersion: Number(parentVersion) || 0,
    sha256: hashSop(safeSop),
    createdAt,
    createdBy: String(createdBy || '本地用户'),
    note: String(note || ''),
    estimatedCost: estimatedCost === null || estimatedCost === undefined ? null : Number(estimatedCost),
    sourceFile: String(sourceFile || ''),
    nodeCount: Array.isArray(safeSop.nodes) ? safeSop.nodes.length : 0,
    edgeCount: Array.isArray(safeSop.edges) ? safeSop.edges.length : 0,
    modelSlots: collectModelSlots(safeSop),
  };
}

const NODE_COMPARE_FIELDS = [
  'title',
  'kind',
  'roleLabel',
  'slot',
  'requiresReview',
  'locked',
  'systemPrompt',
  'prompt',
  'userPrompt',
  'model',
  'modelId',
  'maxRetries',
  'params',
  'outputSchema',
  'inputMapping',
];

function isEmptyValue(value) {
  return value === undefined || value === null || value === '';
}

function diffValue(before, after, path, out, depth = 0) {
  if (depth > 4) return;
  if (canonicalJson(before) === canonicalJson(after)) return;
  const beforeIsObj = before && typeof before === 'object';
  const afterIsObj = after && typeof after === 'object';
  if (beforeIsObj && afterIsObj && !Array.isArray(before) && !Array.isArray(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    keys.forEach((key) => {
      diffValue(before[key], after[key], path ? `${path}.${key}` : key, out, depth + 1);
    });
    return;
  }
  out.push({
    path,
    before: before === undefined ? null : before,
    after: after === undefined ? null : after,
    beforeType: before === undefined ? 'missing' : (Array.isArray(before) ? 'array' : typeof before),
    afterType: after === undefined ? 'missing' : (Array.isArray(after) ? 'array' : typeof after),
  });
}

function indexBy(list, keyFn) {
  const map = new Map();
  (Array.isArray(list) ? list : []).forEach((item, index) => {
    const key = String(keyFn(item, index) || '').trim();
    if (key) map.set(key, item);
  });
  return map;
}

function diffSop(before, after) {
  const prev = before && typeof before === 'object' ? before : {};
  const next = after && typeof after === 'object' ? after : {};
  const metaFields = ['id', 'name', 'category', 'version', 'author', 'description', 'tier'];
  const metaChanges = [];
  metaFields.forEach((field) => {
    if (!isEmptyValue(prev?.meta?.[field]) || !isEmptyValue(next?.meta?.[field])) {
      if (canonicalJson(prev?.meta?.[field]) !== canonicalJson(next?.meta?.[field])) {
        metaChanges.push({
          field,
          before: prev?.meta?.[field] === undefined ? null : prev?.meta?.[field],
          after: next?.meta?.[field] === undefined ? null : next?.meta?.[field],
        });
      }
    }
  });

  const prevInputs = indexBy(prev.inputs, (item) => item?.key);
  const nextInputs = indexBy(next.inputs, (item) => item?.key);
  const inputsAdded = [];
  const inputsRemoved = [];
  const inputsChanged = [];
  nextInputs.forEach((item, key) => {
    if (!prevInputs.has(key)) inputsAdded.push(item);
  });
  prevInputs.forEach((item, key) => {
    if (!nextInputs.has(key)) inputsRemoved.push(item);
  });
  nextInputs.forEach((item, key) => {
    if (!prevInputs.has(key)) return;
    const fields = [];
    diffValue(prevInputs.get(key), item, '', fields);
    if (fields.length > 0) inputsChanged.push({ key, label: item?.label || key, fields });
  });

  const prevNodes = indexBy(prev.nodes, (node) => node?.id);
  const nextNodes = indexBy(next.nodes, (node) => node?.id);
  const nodesAdded = [];
  const nodesRemoved = [];
  const nodesChanged = [];
  nextNodes.forEach((node, id) => {
    if (!prevNodes.has(id)) nodesAdded.push(node);
  });
  prevNodes.forEach((node, id) => {
    if (!nextNodes.has(id)) nodesRemoved.push(node);
  });
  nextNodes.forEach((node, id) => {
    if (!prevNodes.has(id)) return;
    const prevNode = prevNodes.get(id);
    const fields = [];
    NODE_COMPARE_FIELDS.forEach((field) => {
      diffValue(prevNode?.[field], node?.[field], field, fields);
    });
    // 坐标变化单独标记，但不作为“内容改动”的主摘要
    if (canonicalJson(prevNode?.position) !== canonicalJson(node?.position)) {
      fields.push({ path: 'position', before: prevNode?.position || null, after: node?.position || null, beforeType: 'object', afterType: 'object' });
    }
    if (fields.length > 0) {
      nodesChanged.push({
        id,
        title: node?.title || prevNode?.title || id,
        fields,
      });
    }
  });

  const edgeKey = (edge) => `${edge?.source || ''}->${edge?.target || ''}:${edge?.edgeType || 'flow'}`;
  const prevEdges = indexBy(prev.edges, edgeKey);
  const nextEdges = indexBy(next.edges, edgeKey);
  const edgesAdded = [];
  const edgesRemoved = [];
  const edgesChanged = [];
  nextEdges.forEach((edge, key) => {
    if (!prevEdges.has(key)) edgesAdded.push(edge);
  });
  prevEdges.forEach((edge, key) => {
    if (!nextEdges.has(key)) edgesRemoved.push(edge);
  });
  nextEdges.forEach((edge, key) => {
    if (!prevEdges.has(key)) return;
    const fields = [];
    diffValue(prevEdges.get(key)?.label, edge?.label, 'label', fields);
    diffValue(prevEdges.get(key)?.maxRetries, edge?.maxRetries, 'maxRetries', fields);
    if (fields.length > 0) {
      edgesChanged.push({ key, edge, fields });
    }
  });

  const summary = {
    meta: metaChanges.length,
    inputsAdded: inputsAdded.length,
    inputsRemoved: inputsRemoved.length,
    inputsChanged: inputsChanged.length,
    nodesAdded: nodesAdded.length,
    nodesRemoved: nodesRemoved.length,
    nodesChanged: nodesChanged.length,
    edgesAdded: edgesAdded.length,
    edgesRemoved: edgesRemoved.length,
    edgesChanged: edgesChanged.length,
    total: metaChanges.length + inputsAdded.length + inputsRemoved.length + inputsChanged.length
      + nodesAdded.length + nodesRemoved.length + nodesChanged.length
      + edgesAdded.length + edgesRemoved.length + edgesChanged.length,
  };

  return {
    summary,
    hasChanges: summary.total > 0,
    metaChanges,
    inputsAdded,
    inputsRemoved,
    inputsChanged,
    nodesAdded,
    nodesRemoved,
    nodesChanged,
    edgesAdded,
    edgesRemoved,
    edgesChanged,
  };
}

function formatDiffSummary(diff) {
  const s = diff?.summary || {};
  const parts = [];
  if (s.nodesAdded) parts.push(`节点 +${s.nodesAdded}`);
  if (s.nodesRemoved) parts.push(`节点 -${s.nodesRemoved}`);
  if (s.nodesChanged) parts.push(`节点 ~${s.nodesChanged}`);
  if (s.edgesAdded) parts.push(`连线 +${s.edgesAdded}`);
  if (s.edgesRemoved) parts.push(`连线 -${s.edgesRemoved}`);
  if (s.edgesChanged) parts.push(`连线 ~${s.edgesChanged}`);
  if (s.inputsChanged || s.inputsAdded || s.inputsRemoved) {
    parts.push(`表单 ${[s.inputsAdded ? `+${s.inputsAdded}` : '', s.inputsRemoved ? `-${s.inputsRemoved}` : '', s.inputsChanged ? `~${s.inputsChanged}` : ''].filter(Boolean).join('/')}`);
  }
  if (s.meta) parts.push(`元数据 ~${s.meta}`);
  return parts.length ? parts.join('，') : '无内容变化';
}

function describeNodeChange(change) {
  const fields = (change?.fields || []).map((field) => field.path).filter(Boolean);
  const unique = Array.from(new Set(fields));
  return `${change?.title || change?.id || '节点'}：${unique.slice(0, 6).join('、')}${unique.length > 6 ? ' 等' : ''}`;
}

module.exports = {
  stableValue,
  canonicalJson,
  sha256,
  hashSop,
  hashOutput,
  shortHash,
  collectModelSlots,
  createManifest,
  diffSop,
  formatDiffSummary,
  describeNodeChange,
};
