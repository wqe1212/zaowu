'use strict';
/**
 * 造物工作流核心通用工具（M2）：
 * 1. {{path.to.field}} 模板变量提取与插值
 * 2. DAG 拓扑排序、环路检测及指定起点下游子图切片
 * 3. 轻量稳健 CSV/TSV 解析器（用于数据节点直接读取本地表格）
 */

function resolvePath(context, expr) {
  const clean = String(expr || '').trim();
  if (!clean) return undefined;
  const parts = clean.split('.');
  let cur = context;
  for (const p of parts) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[p];
  }
  return cur;
}

function formatValue(val) {
  if (val === undefined || val === null) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  try {
    return JSON.stringify(val, null, 2);
  } catch {
    return String(val);
  }
}

/** 替换字符串中的 {{expr}}；若找不到字段则保留空串。 */
function interpolate(template, context) {
  const text = String(template || '');
  return text.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, expr) => {
    const val = resolvePath(context, expr);
    return formatValue(val);
  });
}

/** 解析单个节点的 inputMapping 数组，输出键值对象（支持 {{...}} 引用）。 */
function resolveNodeInputs(node, context) {
  const result = {};
  const list = Array.isArray(node && node.inputMapping) ? node.inputMapping : [];
  for (const item of list) {
    if (!item || !item.key) continue;
    const rawSource = String(item.source || '').trim();
    const wholeMatch = /^\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}$/.exec(rawSource);
    if (wholeMatch) {
      const val = resolvePath(context, wholeMatch[1]);
      result[item.key] = val !== undefined ? val : '';
    } else {
      result[item.key] = interpolate(rawSource, context);
    }
  }
  return result;
}

/**
 * 拓扑排序：返回 { ok, orderedNodes, error }。
 * 自动排除用于审校打回重做的边 (edgeType === 'reject')，避免正常的闭环返工流程被误判为死循环。
 * 保持节点在原数组中的相对顺序作为同层级决定顺序。
 */
function topoSortNodes(nodes, edges) {
  const list = Array.isArray(nodes) ? nodes : [];
  const edgeList = Array.isArray(edges) ? edges : [];
  const nodeMap = new Map(list.map((n, idx) => [n.id, { node: n, order: idx }]));
  const inDegree = new Map(list.map((n) => [n.id, 0]));
  const adj = new Map(list.map((n) => [n.id, []]));

  for (const e of edgeList) {
    if (!e || e.edgeType === 'reject' || !nodeMap.has(e.source) || !nodeMap.has(e.target) || e.source === e.target) continue;
    adj.get(e.source).push(e.target);
    inDegree.set(e.target, (inDegree.get(e.target) || 0) + 1);
  }

  const queue = list.filter((n) => inDegree.get(n.id) === 0).map((n) => n.id);
  const ordered = [];

  while (queue.length > 0) {
    queue.sort((a, b) => nodeMap.get(a).order - nodeMap.get(b).order);
    const id = queue.shift();
    ordered.push(nodeMap.get(id).node);
    for (const nextId of adj.get(id)) {
      const deg = inDegree.get(nextId) - 1;
      inDegree.set(nextId, deg);
      if (deg === 0) queue.push(nextId);
    }
  }

  if (ordered.length !== list.length) {
    const stuck = list.filter((n) => !ordered.includes(n)).map((n) => n.title || n.id);
    return {
      ok: false,
      orderedNodes: [],
      error: `工作流主干连线存在循环依赖，无法确定执行顺序，涉及节点：${stuck.join('、')}（若是退回重做线，请在属性中标记为「打回重做线」）`,
    };
  }
  return { ok: true, orderedNodes: ordered, error: '' };
}

/**
 * DAG 拓扑分级（按层返回二维数组 levels），同层节点之间无依赖，可并发调度。
 * 排除 edgeType === 'reject' 边。
 */
function topoSortLevels(nodes, edges) {
  const list = Array.isArray(nodes) ? nodes : [];
  const edgeList = Array.isArray(edges) ? edges : [];
  const nodeMap = new Map(list.map((n, idx) => [n.id, { node: n, order: idx }]));
  const inDegree = new Map(list.map((n) => [n.id, 0]));
  const adj = new Map(list.map((n) => [n.id, []]));

  for (const e of edgeList) {
    if (!e || e.edgeType === 'reject' || !nodeMap.has(e.source) || !nodeMap.has(e.target) || e.source === e.target) continue;
    adj.get(e.source).push(e.target);
    inDegree.set(e.target, (inDegree.get(e.target) || 0) + 1);
  }

  let current = list.filter((n) => inDegree.get(n.id) === 0).map((n) => n.id);
  const levels = [];
  let visitedCount = 0;

  while (current.length > 0) {
    current.sort((a, b) => nodeMap.get(a).order - nodeMap.get(b).order);
    levels.push(current.map((id) => nodeMap.get(id).node));
    visitedCount += current.length;
    const next = [];
    for (const id of current) {
      for (const nextId of adj.get(id)) {
        const deg = inDegree.get(nextId) - 1;
        inDegree.set(nextId, deg);
        if (deg === 0) next.push(nextId);
      }
    }
    current = next;
  }

  if (visitedCount !== list.length) {
    const seen = new Set(levels.flat().map((n) => n.id));
    const stuck = list.filter((n) => !seen.has(n.id)).map((n) => n.title || n.id);
    return {
      ok: false,
      levels: [],
      orderedNodes: [],
      error: `工作流主干连线存在循环依赖，无法确定分层执行顺序，涉及节点：${stuck.join('、')}`,
    };
  }
  return {
    ok: true,
    levels,
    orderedNodes: levels.flat(),
    error: '',
  };
}

/** 计算从 startNodeId 出发可达的所有下游节点集合（含自身），仅沿主干流向，保持拓扑顺序。 */
function sliceSubgraphFrom(orderedNodes, edges, startNodeId) {
  if (!startNodeId) return orderedNodes;
  const reach = new Set([startNodeId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const e of edges || []) {
      if (e && e.edgeType !== 'reject' && reach.has(e.source) && !reach.has(e.target)) {
        reach.add(e.target);
        changed = true;
      }
    }
  }
  return orderedNodes.filter((n) => reach.has(n.id));
}

/** 解析 CSV / TSV 文本为对象数组（含列头），默认最多取前 maxRows 条记录。 */
function parseCsvRows(text, maxRows = 30) {
  const clean = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const firstLineEnd = clean.indexOf('\n');
  const headerLine = firstLineEnd >= 0 ? clean.slice(0, firstLineEnd) : clean;
  const delimiter = headerLine.includes('\t') && !headerLine.includes(',') ? '\t' : ',';

  const table = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '"') {
      if (inQuotes && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n' && !inQuotes) {
      row.push(cell.trim());
      if (row.some((c) => c !== '')) table.push(row);
      row = [];
      cell = '';
      if (table.length >= maxRows + 1) break;
    } else {
      cell += ch;
    }
  }
  if ((cell !== '' || row.length > 0) && table.length < maxRows + 1) {
    row.push(cell.trim());
    if (row.some((c) => c !== '')) table.push(row);
  }
  if (table.length === 0) return { headers: [], rows: [], totalLines: 0 };

  const headers = table[0].map((h, i) => h || `col_${i + 1}`);
  const rows = [];
  for (let r = 1; r < table.length && rows.length < maxRows; r++) {
    const cols = table[r];
    const obj = {};
    headers.forEach((h, idx) => { obj[h] = cols[idx] !== undefined ? cols[idx] : ''; });
    rows.push(obj);
  }
  return { headers, rows, totalLines: Math.max(0, table.length - 1) };
}

module.exports = {
  resolvePath,
  formatValue,
  interpolate,
  resolveNodeInputs,
  topoSortNodes,
  topoSortLevels,
  sliceSubgraphFrom,
  parseCsvRows,
};
