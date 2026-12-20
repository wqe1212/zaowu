'use strict';
/**
 * 造物 ZaoWu 内容寻址动作缓存与增量 DAG 调度内核
 * (Content-Addressed Action Cache & Incremental DAG Scheduler)
 *
 * 设计原则：
 * 1. 100% 浏览器（Vite/React）与 Node.js 同构兼容，零 Node 专属依赖、零外部依赖；
 * 2. 所有缓存键均基于剥离 UI 坐标与瞬态字段后的纯语义实体，经 SHA-256 确定性哈希生成；
 * 3. 基于有向无环图拓扑分层实现最小脏子图裁剪、locked 节点保护与 0 成本缓存复用。
 */

const {
  computeEntityHash,
  listDependentsOfAsset,
} = require('./document-graph.cjs');

const ASSET_CATEGORIES = Object.freeze(['characters', 'scenes', 'voices', 'tokens']);
const SINGLE_ASSET_REF_FIELDS = Object.freeze(['characterId', 'sceneId', 'voiceId', 'tokenId']);
const MULTI_ASSET_REF_FIELDS = Object.freeze(['characterIds', 'sceneIds', 'voiceIds', 'tokenIds']);

// 节点顶层剥离的 UI 坐标、测量尺寸与瞬态状态字段
const TOP_TRANSIENT_FIELDS = new Set([
  'position',
  'positionAbsolute',
  'x',
  'y',
  'width',
  'height',
  'measured',
  'measuredWidth',
  'measuredHeight',
  'internals',
  'bounds',
  'selected',
  'dragging',
  'resizing',
  'draggable',
  'selectable',
  'connectable',
  'deletable',
  'focusable',
  'zIndex',
  'className',
  'style',
  'hidden',
  'ariaLabel',
  'isBusy',
  'busyPercent',
  'busyText',
  'busyStage',
  'status',
  'isAgentFocus',
  'agentActionLabel',
  'remoteTask',
  'error',
  'errorMessage',
  'progress',
  'updatedAt',
  'createdAt',
  'locked',
  'handles',
  'sourcePosition',
  'targetPosition',
  'parentNode',
  'parentId',
  'extent',
  'expandParent',
]);

// node.data 内部剥离的 UI 瞬态与运行态进度字段
const DATA_TRANSIENT_FIELDS = new Set([
  'isBusy',
  'busyPercent',
  'busyText',
  'busyStage',
  'status',
  'isAgentFocus',
  'agentActionLabel',
  'selected',
  'dragging',
  'resizing',
  'remoteTask',
  'error',
  'errorMessage',
  'progress',
  'loading',
  'isLoading',
  'locked',
  'measured',
  'measuredWidth',
  'measuredHeight',
  'width',
  'height',
  'position',
  'positionAbsolute',
  'x',
  'y',
  'ui',
  'uiState',
  'viewport',
  'collapsed',
  'expanded',
  'hover',
  'hovered',
  'focused',
  'lastRunAt',
  'lastUpdatedAt',
  'updatedAt',
  'createdAt',
  'runId',
  'taskId',
  'jobId',
]);

// 资产对象中剥离的时间戳与瞬态字段
const ASSET_TRANSIENT_FIELDS = new Set([
  'isBusy',
  'busyPercent',
  'busyText',
  'busyStage',
  'status',
  'selected',
  'dragging',
  'remoteTask',
  'error',
  'updatedAt',
  'createdAt',
]);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const tag = Object.prototype.toString.call(value);
  if (tag !== '[object Object]') return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  if (typeof value.then === 'function') return false;
  return true;
}

function clonePlainData(value, seen = new WeakSet()) {
  if (value === null) return null;
  const t = typeof value;
  if (t === 'undefined' || t === 'function' || t === 'symbol') return undefined;
  if (t === 'boolean' || t === 'string') return value;
  if (t === 'number') {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  if (t === 'bigint') return String(value);
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (seen.has(value)) return undefined;

  if (Array.isArray(value)) {
    seen.add(value);
    const out = [];
    for (let i = 0; i < value.length; i += 1) {
      const item = clonePlainData(value[i], seen);
      out.push(item === undefined ? null : item);
    }
    seen.delete(value);
    return out;
  }

  if (!isPlainObject(value)) return undefined;

  seen.add(value);
  const out = {};
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    const cleaned = clonePlainData(value[k], seen);
    if (cleaned !== undefined) {
      out[k] = cleaned;
    }
  }
  seen.delete(value);
  return out;
}

function normalizeIdList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    const id = typeof item === 'string'
      ? item.trim()
      : (isPlainObject(item) ? String(item.id || item.assetId || '').trim() : '');
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function stripTransientFields(obj, transientSet) {
  if (!isPlainObject(obj)) return {};
  const out = {};
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (transientSet.has(key)) continue;
    const val = obj[key];
    if (val === undefined) continue;
    const cleaned = clonePlainData(val);
    if (cleaned !== undefined) {
      out[key] = cleaned;
    }
  }
  return out;
}

function extractSemanticNode(node) {
  if (!isPlainObject(node)) return {};
  const semantic = stripTransientFields(node, TOP_TRANSIENT_FIELDS);
  semantic.id = typeof semantic.id === 'string' ? semantic.id.trim() : String(semantic.id || '');
  semantic.type = typeof semantic.type === 'string' && semantic.type.trim()
    ? semantic.type.trim()
    : 'note';

  const rawData = isPlainObject(node.data) ? node.data : {};
  const cleanData = stripTransientFields(rawData, DATA_TRANSIENT_FIELDS);

  if (Array.isArray(cleanData.assetRefs)) {
    cleanData.assetRefs = normalizeIdList(cleanData.assetRefs);
  }
  for (let i = 0; i < MULTI_ASSET_REF_FIELDS.length; i += 1) {
    const field = MULTI_ASSET_REF_FIELDS[i];
    if (Array.isArray(cleanData[field])) {
      cleanData[field] = normalizeIdList(cleanData[field]);
    }
  }

  if (Array.isArray(semantic.assetRefs)) {
    semantic.assetRefs = normalizeIdList(semantic.assetRefs);
  }

  semantic.data = cleanData;
  return semantic;
}

function normalizeUpstreamHashes(upstreamHashes) {
  if (!upstreamHashes) return {};
  if (Array.isArray(upstreamHashes)) {
    const out = {};
    for (let i = 0; i < upstreamHashes.length; i += 1) {
      const item = upstreamHashes[i];
      if (isPlainObject(item) && item.id) {
        const hash = item.hash !== undefined ? item.hash : item.cacheKey;
        if (hash !== undefined && hash !== null) {
          out[String(item.id).trim()] = String(hash);
        }
      } else if (typeof item === 'string' && item.trim()) {
        out[String(i)] = item.trim();
      }
    }
    return out;
  }
  if (!isPlainObject(upstreamHashes)) return {};
  const out = {};
  const keys = Object.keys(upstreamHashes);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    const v = upstreamHashes[k];
    if (v === undefined || v === null) continue;
    const cleanKey = String(k).trim();
    if (cleanKey) {
      out[cleanKey] = typeof v === 'string' ? v : String(v);
    }
  }
  return out;
}

function normalizeReferencedAssets(referencedAssets) {
  if (!referencedAssets) return [];
  const items = [];
  if (Array.isArray(referencedAssets)) {
    for (let i = 0; i < referencedAssets.length; i += 1) {
      const asset = referencedAssets[i];
      if (isPlainObject(asset)) {
        const cleaned = stripTransientFields(asset, ASSET_TRANSIENT_FIELDS);
        items.push(cleaned);
      } else if (typeof asset === 'string' && asset.trim()) {
        items.push({ id: asset.trim() });
      }
    }
  } else if (isPlainObject(referencedAssets)) {
    const keys = Object.keys(referencedAssets);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      const asset = referencedAssets[key];
      if (isPlainObject(asset)) {
        const cleaned = stripTransientFields(asset, ASSET_TRANSIENT_FIELDS);
        if (!cleaned.id) cleaned.id = String(key).trim();
        items.push(cleaned);
      }
    }
  }

  items.sort((a, b) => {
    const ida = String(a && a.id ? a.id : '');
    const idb = String(b && b.id ? b.id : '');
    if (ida < idb) return -1;
    if (ida > idb) return 1;
    return 0;
  });
  return items;
}

function normalizeModelConfig(modelConfig) {
  if (!isPlainObject(modelConfig)) return {};
  return clonePlainData(modelConfig) || {};
}

/**
 * 计算内容寻址动作缓存键（64 位小写十六进制 SHA-256）。
 * 剥离坐标、宽高、UI 瞬态字段，仅对节点语义、上游哈希、引用资产内容与模型配置敏感。
 */
function computeActionCacheKey({ node, upstreamHashes, referencedAssets, modelConfig } = {}) {
  const payload = {
    node: extractSemanticNode(node),
    upstreamHashes: normalizeUpstreamHashes(upstreamHashes),
    referencedAssets: normalizeReferencedAssets(referencedAssets),
    modelConfig: normalizeModelConfig(modelConfig),
  };
  return computeEntityHash(payload);
}

function collectNodeAssetRefIds(node) {
  const idSet = new Set();
  const containers = [];
  if (isPlainObject(node)) containers.push(node);
  if (isPlainObject(node?.data)) containers.push(node.data);

  for (let c = 0; c < containers.length; c += 1) {
    const box = containers[c];
    if (Array.isArray(box.assetRefs)) {
      const refs = normalizeIdList(box.assetRefs);
      for (let i = 0; i < refs.length; i += 1) idSet.add(refs[i]);
    }
    for (let i = 0; i < SINGLE_ASSET_REF_FIELDS.length; i += 1) {
      const val = String(box[SINGLE_ASSET_REF_FIELDS[i]] || '').trim();
      if (val) idSet.add(val);
    }
    for (let i = 0; i < MULTI_ASSET_REF_FIELDS.length; i += 1) {
      const field = MULTI_ASSET_REF_FIELDS[i];
      if (Array.isArray(box[field])) {
        const refs = normalizeIdList(box[field]);
        for (let j = 0; j < refs.length; j += 1) idSet.add(refs[j]);
      }
    }
  }
  return Array.from(idSet).sort();
}

function findAssetInDocument(doc, assetId) {
  const assets = isPlainObject(doc?.assets) ? doc.assets : {};
  for (let i = 0; i < ASSET_CATEGORIES.length; i += 1) {
    const cat = ASSET_CATEGORIES[i];
    const bucket = assets[cat];
    if (isPlainObject(bucket) && isPlainObject(bucket[assetId])) {
      return Object.assign({ _category: cat }, bucket[assetId]);
    }
  }
  return null;
}

function collectReferencedAssetsForNode(doc, node) {
  const refIds = collectNodeAssetRefIds(node);
  const resolved = [];
  for (let i = 0; i < refIds.length; i += 1) {
    const id = refIds[i];
    const asset = findAssetInDocument(doc, id);
    if (asset) {
      resolved.push(asset);
    } else {
      resolved.push({ id, _missing: true });
    }
  }
  return resolved;
}

function isNodeLocked(node) {
  return Boolean(node?.data?.locked === true || node?.locked === true);
}

function buildCanvasGraph(doc) {
  const rawNodes = Array.isArray(doc?.canvas?.nodes) ? doc.canvas.nodes : [];
  const rawEdges = Array.isArray(doc?.canvas?.edges) ? doc.canvas.edges : [];

  const nodeMap = new Map();
  const nodeOrder = [];
  const orderIndex = new Map();
  const adj = new Map();
  const parents = new Map();
  const inDegree = new Map();

  for (let i = 0; i < rawNodes.length; i += 1) {
    const node = rawNodes[i];
    if (!isPlainObject(node)) continue;
    const id = String(node.id || '').trim();
    if (!id || nodeMap.has(id)) continue;
    nodeMap.set(id, node);
    orderIndex.set(id, nodeOrder.length);
    nodeOrder.push(id);
    adj.set(id, new Set());
    parents.set(id, new Set());
    inDegree.set(id, 0);
  }

  for (let i = 0; i < rawEdges.length; i += 1) {
    const edge = rawEdges[i];
    if (!isPlainObject(edge)) continue;
    const source = String(edge.source || '').trim();
    const target = String(edge.target || '').trim();
    if (!source || !target || source === target) continue;
    if (!nodeMap.has(source) || !nodeMap.has(target)) continue;
    const targets = adj.get(source);
    if (!targets.has(target)) {
      targets.add(target);
      parents.get(target).add(source);
      inDegree.set(target, inDegree.get(target) + 1);
    }
  }

  // Kahn 算法进行拓扑分层
  const remainingDeg = new Map(inDegree);
  let currentLevel = [];
  for (let i = 0; i < nodeOrder.length; i += 1) {
    const id = nodeOrder[i];
    if (remainingDeg.get(id) === 0) {
      currentLevel.push(id);
    }
  }

  const levels = [];
  const orderedNodeIds = [];
  const visited = new Set();

  while (currentLevel.length > 0) {
    levels.push(currentLevel);
    const nextCandidateSet = new Set();
    for (let i = 0; i < currentLevel.length; i += 1) {
      const id = currentLevel[i];
      visited.add(id);
      orderedNodeIds.push(id);
      for (const target of adj.get(id)) {
        const nextDeg = remainingDeg.get(target) - 1;
        remainingDeg.set(target, nextDeg);
        if (nextDeg === 0) {
          nextCandidateSet.add(target);
        }
      }
    }
    currentLevel = Array.from(nextCandidateSet).sort(
      (a, b) => orderIndex.get(a) - orderIndex.get(b),
    );
  }

  // 若存在环路导致部分节点未能通过 Kahn 算法入队，兜底追加以确保不遗漏节点
  if (visited.size < nodeOrder.length) {
    const leftover = [];
    for (let i = 0; i < nodeOrder.length; i += 1) {
      const id = nodeOrder[i];
      if (!visited.has(id)) {
        leftover.push(id);
        orderedNodeIds.push(id);
      }
    }
    if (leftover.length > 0) {
      levels.push(leftover);
    }
  }

  return {
    nodeMap,
    nodeOrder,
    orderIndex,
    adj,
    parents,
    levels,
    orderedNodeIds,
  };
}

/**
 * 计算最小脏子图、可复用节点集合、锁定跳过节点与拓扑波次。
 */
function computeDirtySubgraph(doc, { changedNodeIds = [], changedAssetIds = [] } = {}) {
  const graph = buildCanvasGraph(doc);
  const { nodeMap, parents, levels, orderedNodeIds } = graph;

  const rootDirtySet = new Set();
  const assetIds = normalizeIdList(changedAssetIds);
  for (let i = 0; i < assetIds.length; i += 1) {
    const deps = listDependentsOfAsset(doc, assetIds[i]);
    const depNodeIds = Array.isArray(deps?.nodeIds) ? deps.nodeIds : [];
    for (let j = 0; j < depNodeIds.length; j += 1) {
      const nid = String(depNodeIds[j] || '').trim();
      if (nid && nodeMap.has(nid)) {
        rootDirtySet.add(nid);
      }
    }
  }

  const explicitNodeIds = normalizeIdList(changedNodeIds);
  for (let i = 0; i < explicitNodeIds.length; i += 1) {
    const nid = explicitNodeIds[i];
    if (nodeMap.has(nid)) {
      rootDirtySet.add(nid);
    }
  }

  const dirtySet = new Set();
  const dirtyNodeIds = [];
  const reusableNodeIds = [];
  const lockedSkippedNodeIds = [];

  for (let i = 0; i < orderedNodeIds.length; i += 1) {
    const nid = orderedNodeIds[i];
    const node = nodeMap.get(nid);
    let hasDirtyParent = false;
    for (const pid of parents.get(nid)) {
      if (dirtySet.has(pid)) {
        hasDirtyParent = true;
        break;
      }
    }

    const isAffected = rootDirtySet.has(nid) || hasDirtyParent;
    if (isAffected) {
      if (isNodeLocked(node)) {
        // 锁定节点不放入 dirtySet，不覆盖自身且阻断由自身向下的新脏传播；
        // 若下游依赖其他未锁定的脏节点，下游仍可通过那些脏节点传播。
        lockedSkippedNodeIds.push(nid);
      } else {
        dirtySet.add(nid);
        dirtyNodeIds.push(nid);
      }
    } else {
      reusableNodeIds.push(nid);
    }
  }

  return {
    dirtyNodeIds,
    reusableNodeIds,
    lockedSkippedNodeIds,
    levels,
    orderedNodeIds,
  };
}

/**
 * 创建基于 LRU 淘汰策略的内存动作缓存存储，支持快照导出与恢复。
 */
function createActionCacheStore({ maxEntries = 500 } = {}) {
  const limit = Number.isFinite(Number(maxEntries)) && Number(maxEntries) >= 0
    ? Math.floor(Number(maxEntries))
    : 500;
  const entries = new Map();
  let hits = 0;
  let misses = 0;

  function normalizeKey(key) {
    return typeof key === 'string' ? key.trim() : String(key || '').trim();
  }

  function evictOverflow() {
    while (entries.size > limit) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
  }

  function get(key) {
    const k = normalizeKey(key);
    if (!k || !entries.has(k)) {
      misses += 1;
      return undefined;
    }
    const val = entries.get(k);
    entries.delete(k);
    entries.set(k, val);
    hits += 1;
    return val;
  }

  function set(key, value) {
    const k = normalizeKey(key);
    if (!k || limit <= 0) return false;
    if (entries.has(k)) {
      entries.delete(k);
    }
    entries.set(k, value);
    evictOverflow();
    return true;
  }

  function has(key) {
    const k = normalizeKey(key);
    return Boolean(k && entries.has(k));
  }

  function del(key) {
    const k = normalizeKey(key);
    if (!k) return false;
    return entries.delete(k);
  }

  function clear() {
    entries.clear();
    hits = 0;
    misses = 0;
  }

  function stats() {
    const total = hits + misses;
    return {
      hits,
      misses,
      size: entries.size,
      maxEntries: limit,
      hitRate: total > 0 ? hits / total : 0,
    };
  }

  function exportSnapshot() {
    const list = [];
    for (const [k, v] of entries.entries()) {
      const cleaned = clonePlainData(v);
      list.push({
        key: k,
        value: cleaned === undefined ? null : cleaned,
      });
    }
    return {
      version: 1,
      maxEntries: limit,
      entries: list,
    };
  }

  function importSnapshot(snapshot) {
    entries.clear();
    hits = 0;
    misses = 0;
    if (!isPlainObject(snapshot)) return 0;

    if (Array.isArray(snapshot.entries)) {
      for (let i = 0; i < snapshot.entries.length; i += 1) {
        const item = snapshot.entries[i];
        if (isPlainObject(item) && item.key) {
          set(item.key, clonePlainData(item.value));
        } else if (Array.isArray(item) && item.length >= 2 && item[0]) {
          set(item[0], clonePlainData(item[1]));
        }
      }
    } else if (isPlainObject(snapshot.entries)) {
      const keys = Object.keys(snapshot.entries);
      for (let i = 0; i < keys.length; i += 1) {
        const k = keys[i];
        set(k, clonePlainData(snapshot.entries[k]));
      }
    }
    return entries.size;
  }

  return {
    get,
    set,
    has,
    delete: del,
    clear,
    stats,
    exportSnapshot,
    importSnapshot,
  };
}

/**
 * 按拓扑波次执行增量 DAG 调度。
 * 通过内容寻址缓存键自动判定命中或失效，对未受影响节点实现 0 成本复用，对锁定节点实施保护。
 */
async function executeIncrementalDag({
  doc,
  changedNodeIds = [],
  changedAssetIds = [],
  cacheStore,
  runner,
  modelConfigByNode = {},
  forceNodeIds = [],
  force = false,
  previousOutputsByNode = {},
} = {}) {
  const store = cacheStore && typeof cacheStore.has === 'function' && typeof cacheStore.get === 'function' && typeof cacheStore.set === 'function'
    ? cacheStore
    : createActionCacheStore();

  const graph = buildCanvasGraph(doc);
  const { nodeMap, parents, orderIndex, levels } = graph;
  // 触发一次脏子图分析以获取受保护的锁定跳过列表与波次约束
  const dirtyPlan = computeDirtySubgraph(doc, { changedNodeIds, changedAssetIds });
  const lockedSkippedSet = new Set(dirtyPlan.lockedSkippedNodeIds);
  const forceSet = new Set(normalizeIdList(forceNodeIds));

  const executedNodeIds = [];
  const cachedNodeIds = [];
  const lockedNodeIds = [];
  const outputsByNode = {};
  const cacheKeysByNode = {};

  for (let w = 0; w < levels.length; w += 1) {
    const levelIds = levels[w];
    const pendingTasks = [];

    for (let i = 0; i < levelIds.length; i += 1) {
      const nodeId = levelIds[i];
      const node = nodeMap.get(nodeId);
      if (!node) continue;

      const parentIds = Array.from(parents.get(nodeId)).sort(
        (a, b) => orderIndex.get(a) - orderIndex.get(b),
      );
      const upstreamHashes = {};
      const upstreamOutputs = {};
      for (let p = 0; p < parentIds.length; p += 1) {
        const pid = parentIds[p];
        if (Object.prototype.hasOwnProperty.call(outputsByNode, pid) && outputsByNode[pid] !== undefined) {
          upstreamOutputs[pid] = outputsByNode[pid];
          upstreamHashes[pid] = computeEntityHash(outputsByNode[pid]);
        } else if (cacheKeysByNode[pid]) {
          upstreamHashes[pid] = cacheKeysByNode[pid];
        }
      }

      const referencedAssets = collectReferencedAssetsForNode(doc, node);
      const modelConfig = isPlainObject(modelConfigByNode?.[nodeId]) ? modelConfigByNode[nodeId] : {};
      const cacheKey = computeActionCacheKey({
        node,
        upstreamHashes,
        referencedAssets,
        modelConfig,
      });

      const locked = isNodeLocked(node) || lockedSkippedSet.has(nodeId);
      if (locked) {
        if (!force && !forceSet.has(nodeId) && store.has(cacheKey)) {
          outputsByNode[nodeId] = store.get(cacheKey);
          cacheKeysByNode[nodeId] = cacheKey;
        } else if (isPlainObject(previousOutputsByNode) && previousOutputsByNode[nodeId] !== undefined) {
          outputsByNode[nodeId] = previousOutputsByNode[nodeId];
        }
        lockedNodeIds.push(nodeId);
        continue;
      }

      if (!force && !forceSet.has(nodeId) && store.has(cacheKey)) {
        const cachedOutput = store.get(cacheKey);
        outputsByNode[nodeId] = cachedOutput;
        cacheKeysByNode[nodeId] = cacheKey;
        cachedNodeIds.push(nodeId);
        continue;
      }

      if (typeof runner !== 'function') {
        throw new Error(`executeIncrementalDag 需要有效的 runner 函数以执行节点: ${nodeId}`);
      }

      pendingTasks.push({
        nodeId,
        cacheKey,
        promise: Promise.resolve().then(() => runner({
          node,
          cacheKey,
          upstreamHashes,
          upstreamOutputs,
          referencedAssets,
          modelConfig,
          doc,
        })),
      });
    }

    if (pendingTasks.length > 0) {
      const results = await Promise.all(pendingTasks.map((task) => task.promise));
      for (let i = 0; i < pendingTasks.length; i += 1) {
        const task = pendingTasks[i];
        const output = results[i];
        store.set(task.cacheKey, output);
        outputsByNode[task.nodeId] = output;
        cacheKeysByNode[task.nodeId] = task.cacheKey;
        executedNodeIds.push(task.nodeId);
      }
    }
  }

  return {
    ok: true,
    executedNodeIds,
    cachedNodeIds,
    lockedNodeIds,
    outputsByNode,
    cacheKeysByNode,
  };
}

module.exports = {
  computeActionCacheKey,
  computeDirtySubgraph,
  createActionCacheStore,
  executeIncrementalDag,
};
