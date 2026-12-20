'use strict';
/**
 * 造物 ZaoWu 统一文档与场景图内核（Document Tree & Scene Graph Core）。
 *
 * 设计原则：
 * 1. 100% 浏览器（Vite/React）与 Node.js 同构兼容，零 Node 专属依赖、零外部依赖；
 * 2. 所有变更接口均为纯函数不可变更新，自动递增 revision 并刷新 updatedAt；
 * 3. 提供递归不可克隆字段剥离、确定性 SHA-256 实体哈希、资产依赖反查与旧版画板双向无损转换。
 */

const DOCUMENT_SCHEMA_VERSION = '1.0';
const ASSET_CATEGORIES = Object.freeze(['characters', 'scenes', 'voices', 'tokens']);
const SINGLE_ASSET_REF_FIELDS = Object.freeze(['characterId', 'sceneId', 'voiceId', 'tokenId']);
const MULTI_ASSET_REF_FIELDS = Object.freeze(['characterIds', 'sceneIds', 'voiceIds', 'tokenIds']);

// 标准 SHA-256（FIPS 180-4）常量
const SHA256_K = Object.freeze([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_INIT = Object.freeze([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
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

function utf8ToBytes(input) {
  const str = String(input == null ? '' : input);
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str);
  }
  const bytes = [];
  for (let i = 0; i < str.length; i += 1) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
        bytes.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f),
        );
      } else {
        bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      }
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(bytes);
}

function rotr(value, bits) {
  return ((value >>> bits) | (value << (32 - bits))) >>> 0;
}

function sha256Hex(input) {
  const src = utf8ToBytes(input);
  const byteLen = src.length;
  const totalLen = ((byteLen + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(totalLen);
  padded.set(src, 0);
  padded[byteLen] = 0x80;

  const bitLenHi = Math.floor((byteLen * 8) / 0x100000000) >>> 0;
  const bitLenLo = (byteLen * 8) >>> 0;
  padded[totalLen - 8] = (bitLenHi >>> 24) & 0xff;
  padded[totalLen - 7] = (bitLenHi >>> 16) & 0xff;
  padded[totalLen - 6] = (bitLenHi >>> 8) & 0xff;
  padded[totalLen - 5] = bitLenHi & 0xff;
  padded[totalLen - 4] = (bitLenLo >>> 24) & 0xff;
  padded[totalLen - 3] = (bitLenLo >>> 16) & 0xff;
  padded[totalLen - 2] = (bitLenLo >>> 8) & 0xff;
  padded[totalLen - 1] = bitLenLo & 0xff;

  const h = new Uint32Array(SHA256_INIT);
  const w = new Uint32Array(64);

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      const idx = offset + i * 4;
      w[i] = (
        ((padded[idx] << 24) |
          (padded[idx + 1] << 16) |
          (padded[idx + 2] << 8) |
          padded[idx + 3]) >>> 0
      );
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
      const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h[0];
    let b = h[1];
    let c = h[2];
    let d = h[3];
    let e = h[4];
    let f = h[5];
    let g = h[6];
    let hh = h[7];

    for (let i = 0; i < 64; i += 1) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ ((~e) & g)) >>> 0;
      const temp1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;

      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }

  let out = '';
  for (let i = 0; i < 8; i += 1) {
    out += h[i].toString(16).padStart(8, '0');
  }
  return out;
}

/**
 * 递归剥离函数 / Symbol / undefined / 循环引用 / 非纯数据对象，返回可安全克隆的值。
 */
function sanitizeValue(value, seen = new WeakSet()) {
  if (value === null) return null;
  const type = typeof value;
  if (type === 'undefined' || type === 'function' || type === 'symbol') {
    return undefined;
  }
  if (type === 'boolean' || type === 'string') {
    return value;
  }
  if (type === 'number') {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  if (type === 'bigint') {
    return String(value);
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }

  if (seen.has(value)) {
    return undefined;
  }

  if (Array.isArray(value)) {
    seen.add(value);
    const out = [];
    for (let i = 0; i < value.length; i += 1) {
      const cleaned = sanitizeValue(value[i], seen);
      out.push(cleaned === undefined ? null : cleaned);
    }
    seen.delete(value);
    return out;
  }

  const tag = Object.prototype.toString.call(value);
  if (tag === '[object Set]') {
    seen.add(value);
    const out = [];
    for (const item of value) {
      const cleaned = sanitizeValue(item, seen);
      if (cleaned !== undefined) out.push(cleaned);
    }
    seen.delete(value);
    return out;
  }

  if (tag === '[object Map]') {
    seen.add(value);
    const out = {};
    for (const [k, v] of value.entries()) {
      const cleaned = sanitizeValue(v, seen);
      if (cleaned !== undefined) {
        out[String(k)] = cleaned;
      }
    }
    seen.delete(value);
    return out;
  }

  if (!isPlainObject(value)) {
    return undefined;
  }

  seen.add(value);
  const out = {};
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    const cleaned = sanitizeValue(value[k], seen);
    if (cleaned !== undefined) {
      out[k] = cleaned;
    }
  }
  seen.delete(value);
  return out;
}

/**
 * 为确定性哈希递归规范化对象键序。
 */
function canonicalizeForHash(value, seen = new WeakSet()) {
  const cleaned = sanitizeValue(value, seen);
  if (cleaned === undefined) return null;
  return sortKeysRecursive(cleaned);
}

function sortKeysRecursive(value) {
  if (Array.isArray(value)) {
    return value.map(sortKeysRecursive);
  }
  if (isPlainObject(value)) {
    const sorted = {};
    const keys = Object.keys(value).sort();
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      sorted[k] = sortKeysRecursive(value[k]);
    }
    return sorted;
  }
  return value;
}

/**
 * 计算实体的规范化键序 SHA-256 哈希（64 位小写十六进制）。
 */
function computeEntityHash(value) {
  const canonical = canonicalizeForHash(value);
  const serialized = JSON.stringify(canonical);
  return sha256Hex(serialized);
}

function normalizeStringArray(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    const str = typeof item === 'string'
      ? item.trim()
      : (isPlainObject(item) ? String(item.id || item.assetId || '').trim() : '');
    if (str && !seen.has(str)) {
      seen.add(str);
      out.push(str);
    }
  }
  return out;
}

function normalizeAssetEntry(id, rawAsset, category) {
  const safe = isPlainObject(rawAsset) ? sanitizeValue(rawAsset) : {};
  const resolvedId = String(safe.id || id || '').trim();
  const entry = Object.assign({}, safe, { id: resolvedId });

  if (category === 'characters' || category === 'scenes') {
    if (entry.prompt === undefined && typeof entry.desc === 'string') {
      entry.prompt = entry.desc;
    }
    if (!Array.isArray(entry.refImagePaths)) {
      const fallbackImg = entry.img || entry.path || entry.imagePath;
      if (typeof fallbackImg === 'string' && fallbackImg.trim()) {
        entry.refImagePaths = [fallbackImg.trim()];
      } else if (fallbackImg !== undefined) {
        entry.refImagePaths = [];
      }
    } else {
      entry.refImagePaths = entry.refImagePaths
        .map((p) => (typeof p === 'string' ? p.trim() : ''))
        .filter(Boolean);
    }
  }

  return entry;
}

function normalizeAssetMap(rawBucket, category) {
  const out = {};
  if (Array.isArray(rawBucket)) {
    for (let i = 0; i < rawBucket.length; i += 1) {
      const item = rawBucket[i];
      if (!isPlainObject(item)) continue;
      const id = String(item.id || `${category}_${i}`).trim();
      if (!id) continue;
      out[id] = normalizeAssetEntry(id, item, category);
    }
    return out;
  }
  if (!isPlainObject(rawBucket)) return out;
  const keys = Object.keys(rawBucket);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    const item = rawBucket[key];
    if (!isPlainObject(item)) continue;
    const id = String(item.id || key).trim();
    if (!id) continue;
    out[id] = normalizeAssetEntry(id, item, category);
  }
  return out;
}

function normalizeNode(rawNode) {
  const safe = isPlainObject(rawNode) ? sanitizeValue(rawNode) : {};
  const id = String(safe.id || '').trim();
  const pos = isPlainObject(safe.position) ? safe.position : {};
  const x = Number(pos.x);
  const y = Number(pos.y);
  const data = isPlainObject(safe.data) ? safe.data : {};

  return Object.assign({}, safe, {
    id,
    type: typeof safe.type === 'string' && safe.type.trim() ? safe.type.trim() : 'note',
    position: {
      x: Number.isFinite(x) ? x : 0,
      y: Number.isFinite(y) ? y : 0,
    },
    data,
  });
}

function normalizeEdge(rawEdge) {
  const safe = isPlainObject(rawEdge) ? sanitizeValue(rawEdge) : {};
  return Object.assign({}, safe, {
    id: String(safe.id || '').trim(),
    source: String(safe.source || '').trim(),
    target: String(safe.target || '').trim(),
  });
}

function normalizeLayer(rawLayer) {
  const safe = isPlainObject(rawLayer) ? sanitizeValue(rawLayer) : {};
  const out = Object.assign({}, safe, {
    id: String(safe.id || '').trim(),
  });
  if (safe.assetRefs !== undefined) {
    out.assetRefs = normalizeStringArray(safe.assetRefs);
  }
  return out;
}

function normalizeShots(rawShots) {
  const out = {};
  if (!isPlainObject(rawShots)) return out;
  const keys = Object.keys(rawShots);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    const shot = rawShots[key];
    if (!isPlainObject(shot)) continue;
    const id = String(shot.id || key).trim();
    if (!id) continue;
    const rawLayers = Array.isArray(shot.layers) ? shot.layers : [];
    const layers = [];
    for (let j = 0; j < rawLayers.length; j += 1) {
      if (!isPlainObject(rawLayers[j])) continue;
      layers.push(normalizeLayer(rawLayers[j]));
    }
    out[id] = Object.assign({}, shot, { id, layers });
  }
  return out;
}

function createEmptyDocument({ docId, title, sopBinding, meta } = {}) {
  const nowIso = new Date().toISOString();
  const cleanSop = isPlainObject(sopBinding) ? sanitizeValue(sopBinding) : {};
  const cleanMeta = isPlainObject(meta) ? sanitizeValue(meta) : {};

  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    docId: String(docId || '').trim() || 'doc_default',
    title: typeof title === 'string' ? title : String(title || ''),
    revision: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
    assets: {
      characters: {},
      scenes: {},
      voices: {},
      tokens: {},
    },
    canvas: {
      nodes: [],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    },
    shots: {},
    sopBinding: cleanSop,
    meta: cleanMeta,
  };
}

function normalizeDocument(raw) {
  if (!isPlainObject(raw)) {
    return createEmptyDocument();
  }
  const safe = sanitizeValue(raw) || {};
  const nowIso = new Date().toISOString();

  const rawAssets = isPlainObject(safe.assets) ? safe.assets : {};
  const assets = {
    characters: normalizeAssetMap(rawAssets.characters, 'characters'),
    scenes: normalizeAssetMap(rawAssets.scenes, 'scenes'),
    voices: normalizeAssetMap(rawAssets.voices, 'voices'),
    tokens: normalizeAssetMap(rawAssets.tokens, 'tokens'),
  };

  const rawCanvas = isPlainObject(safe.canvas) ? safe.canvas : {};
  const rawNodes = Array.isArray(rawCanvas.nodes) ? rawCanvas.nodes : [];
  const rawEdges = Array.isArray(rawCanvas.edges) ? rawCanvas.edges : [];
  const rawViewport = isPlainObject(rawCanvas.viewport) ? rawCanvas.viewport : {};
  const vx = Number(rawViewport.x);
  const vy = Number(rawViewport.y);
  const vz = Number(rawViewport.zoom);

  const canvas = {
    nodes: rawNodes.filter(isPlainObject).map(normalizeNode),
    edges: rawEdges.filter(isPlainObject).map(normalizeEdge),
    viewport: {
      x: Number.isFinite(vx) ? vx : 0,
      y: Number.isFinite(vy) ? vy : 0,
      zoom: Number.isFinite(vz) && vz > 0 ? vz : 1,
    },
  };

  const revNum = Number(safe.revision);
  const revision = Number.isFinite(revNum) && revNum >= 0 ? Math.floor(revNum) : 0;

  return {
    schemaVersion: typeof safe.schemaVersion === 'string' && safe.schemaVersion.trim()
      ? safe.schemaVersion.trim()
      : DOCUMENT_SCHEMA_VERSION,
    docId: String(safe.docId || safe.id || '').trim() || 'doc_default',
    title: typeof safe.title === 'string' ? safe.title : String(safe.title || ''),
    revision,
    createdAt: typeof safe.createdAt === 'string' && safe.createdAt.trim() ? safe.createdAt : nowIso,
    updatedAt: typeof safe.updatedAt === 'string' && safe.updatedAt.trim() ? safe.updatedAt : nowIso,
    assets,
    canvas,
    shots: normalizeShots(safe.shots),
    sopBinding: isPlainObject(safe.sopBinding) ? safe.sopBinding : {},
    meta: isPlainObject(safe.meta) ? safe.meta : {},
  };
}

function cloneDocument(doc) {
  if (!isPlainObject(doc)) {
    return createEmptyDocument();
  }
  const cloned = sanitizeValue(doc);
  return isPlainObject(cloned) ? cloned : createEmptyDocument();
}

function validateDocumentGraph(doc) {
  const errors = [];
  if (!isPlainObject(doc)) {
    return { ok: false, errors: ['文档必须是有效对象'] };
  }

  if (typeof doc.schemaVersion !== 'string' || !doc.schemaVersion.trim()) {
    errors.push('缺少有效的 schemaVersion');
  }
  if (typeof doc.docId !== 'string' || !doc.docId.trim()) {
    errors.push('缺少有效的 docId');
  }
  if (typeof doc.revision !== 'number' || !Number.isFinite(doc.revision) || doc.revision < 0) {
    errors.push('revision 必须是非负有限数字');
  }

  if (!isPlainObject(doc.assets)) {
    errors.push('assets 必须是对象');
  } else {
    for (let i = 0; i < ASSET_CATEGORIES.length; i += 1) {
      const cat = ASSET_CATEGORIES[i];
      const bucket = doc.assets[cat];
      if (!isPlainObject(bucket)) {
        errors.push(`assets.${cat} 必须是对象`);
        continue;
      }
      const assetKeys = Object.keys(bucket);
      for (let j = 0; j < assetKeys.length; j += 1) {
        const key = assetKeys[j];
        const entry = bucket[key];
        if (!isPlainObject(entry)) {
          errors.push(`assets.${cat}.${key} 必须是对象`);
        } else if (entry.id !== undefined && String(entry.id) !== key) {
          errors.push(`assets.${cat}.${key} 的 id (${entry.id}) 与键名不一致`);
        }
      }
    }
  }

  const nodeIdSet = new Set();
  if (!isPlainObject(doc.canvas)) {
    errors.push('canvas 必须是对象');
  } else {
    if (!Array.isArray(doc.canvas.nodes)) {
      errors.push('canvas.nodes 必须是数组');
    } else {
      for (let i = 0; i < doc.canvas.nodes.length; i += 1) {
        const node = doc.canvas.nodes[i];
        if (!isPlainObject(node)) {
          errors.push(`canvas.nodes[${i}] 必须是对象`);
          continue;
        }
        const nid = typeof node.id === 'string' ? node.id.trim() : '';
        if (!nid) {
          errors.push(`canvas.nodes[${i}] 缺少有效 id`);
          continue;
        }
        if (nodeIdSet.has(nid)) {
          errors.push(`画布节点 ID 重复: ${nid}`);
        } else {
          nodeIdSet.add(nid);
        }
      }
    }

    const edgeIdSet = new Set();
    if (!Array.isArray(doc.canvas.edges)) {
      errors.push('canvas.edges 必须是数组');
    } else {
      for (let i = 0; i < doc.canvas.edges.length; i += 1) {
        const edge = doc.canvas.edges[i];
        if (!isPlainObject(edge)) {
          errors.push(`canvas.edges[${i}] 必须是对象`);
          continue;
        }
        const eid = typeof edge.id === 'string' ? edge.id.trim() : '';
        if (!eid) {
          errors.push(`canvas.edges[${i}] 缺少有效 id`);
        } else if (edgeIdSet.has(eid)) {
          errors.push(`画布边 ID 重复: ${eid}`);
        } else {
          edgeIdSet.add(eid);
        }

        const source = typeof edge.source === 'string' ? edge.source.trim() : '';
        const target = typeof edge.target === 'string' ? edge.target.trim() : '';
        if (!source) {
          errors.push(`边 ${eid || i} 缺少有效 source`);
        } else if (!nodeIdSet.has(source)) {
          errors.push(`边 ${eid || i} 的 source 节点不存在: ${source}`);
        }
        if (!target) {
          errors.push(`边 ${eid || i} 缺少有效 target`);
        } else if (!nodeIdSet.has(target)) {
          errors.push(`边 ${eid || i} 的 target 节点不存在: ${target}`);
        }
      }
    }
  }

  if (!isPlainObject(doc.shots)) {
    errors.push('shots 必须是对象');
  } else {
    const shotIds = Object.keys(doc.shots);
    for (let i = 0; i < shotIds.length; i += 1) {
      const sid = shotIds[i];
      const shot = doc.shots[sid];
      if (!isPlainObject(shot)) {
        errors.push(`shots.${sid} 必须是对象`);
        continue;
      }
      if (shot.layers !== undefined && !Array.isArray(shot.layers)) {
        errors.push(`shots.${sid}.layers 必须是数组`);
      } else if (Array.isArray(shot.layers)) {
        const layerIds = new Set();
        for (let j = 0; j < shot.layers.length; j += 1) {
          const layer = shot.layers[j];
          if (!isPlainObject(layer) || typeof layer.id !== 'string' || !layer.id.trim()) {
            errors.push(`shots.${sid}.layers[${j}] 缺少有效 id`);
          } else if (layerIds.has(layer.id)) {
            errors.push(`shots.${sid} 图层 ID 重复: ${layer.id}`);
          } else {
            layerIds.add(layer.id);
          }
        }
      }
    }
  }

  if (!isPlainObject(doc.sopBinding)) {
    errors.push('sopBinding 必须是对象');
  }

  return {
    ok: errors.length === 0,
    errors,
  };
}

function assertCategory(category) {
  if (!ASSET_CATEGORIES.includes(category)) {
    throw new Error(`不支持的资产类别: ${category}`);
  }
}

function ensureDocBase(doc) {
  if (!isPlainObject(doc) || !isPlainObject(doc.assets) || !isPlainObject(doc.canvas) || !isPlainObject(doc.shots)) {
    return normalizeDocument(doc);
  }
  return cloneDocument(doc);
}

function bumpRevision(next) {
  const cur = Number.isFinite(Number(next.revision)) && Number(next.revision) >= 0
    ? Math.floor(Number(next.revision))
    : 0;
  next.revision = cur + 1;
  next.updatedAt = new Date().toISOString();
  return next;
}

function upsertAsset(doc, category, asset) {
  assertCategory(category);
  if (!isPlainObject(asset)) {
    throw new Error('asset 必须是对象');
  }
  const clean = sanitizeValue(asset);
  const id = String(clean.id || '').trim();
  if (!id) {
    throw new Error('asset.id 不能为空');
  }

  const next = ensureDocBase(doc);
  if (!isPlainObject(next.assets[category])) {
    next.assets[category] = {};
  }
  next.assets[category][id] = normalizeAssetEntry(id, clean, category);
  return bumpRevision(next);
}

function removeAsset(doc, category, assetId) {
  assertCategory(category);
  const id = String(assetId || '').trim();
  const next = ensureDocBase(doc);
  if (!id || !isPlainObject(next.assets[category]) || !Object.prototype.hasOwnProperty.call(next.assets[category], id)) {
    return next;
  }
  delete next.assets[category][id];
  return bumpRevision(next);
}

function upsertCanvasNode(doc, node) {
  if (!isPlainObject(node)) {
    throw new Error('node 必须是对象');
  }
  const normalized = normalizeNode(node);
  if (!normalized.id) {
    throw new Error('node.id 不能为空');
  }

  const next = ensureDocBase(doc);
  if (!Array.isArray(next.canvas.nodes)) {
    next.canvas.nodes = [];
  }
  const idx = next.canvas.nodes.findIndex((n) => n && n.id === normalized.id);
  if (idx >= 0) {
    next.canvas.nodes[idx] = normalized;
  } else {
    next.canvas.nodes.push(normalized);
  }
  return bumpRevision(next);
}

function removeCanvasNode(doc, nodeId) {
  const id = String(nodeId || '').trim();
  const next = ensureDocBase(doc);
  if (!id) return next;

  const prevNodes = Array.isArray(next.canvas.nodes) ? next.canvas.nodes : [];
  const prevEdges = Array.isArray(next.canvas.edges) ? next.canvas.edges : [];
  const filteredNodes = prevNodes.filter((n) => n && n.id !== id);
  const filteredEdges = prevEdges.filter((e) => e && e.source !== id && e.target !== id);

  if (filteredNodes.length === prevNodes.length && filteredEdges.length === prevEdges.length) {
    return next;
  }
  next.canvas.nodes = filteredNodes;
  next.canvas.edges = filteredEdges;
  return bumpRevision(next);
}

function upsertCanvasEdge(doc, edge) {
  if (!isPlainObject(edge)) {
    throw new Error('edge 必须是对象');
  }
  const normalized = normalizeEdge(edge);
  if (!normalized.id) {
    throw new Error('edge.id 不能为空');
  }
  if (!normalized.source || !normalized.target) {
    throw new Error('edge.source 和 edge.target 不能为空');
  }

  const next = ensureDocBase(doc);
  if (!Array.isArray(next.canvas.edges)) {
    next.canvas.edges = [];
  }
  const idx = next.canvas.edges.findIndex((e) => e && e.id === normalized.id);
  if (idx >= 0) {
    next.canvas.edges[idx] = normalized;
  } else {
    next.canvas.edges.push(normalized);
  }
  return bumpRevision(next);
}

function removeCanvasEdge(doc, edgeId) {
  const id = String(edgeId || '').trim();
  const next = ensureDocBase(doc);
  if (!id) return next;

  const prevEdges = Array.isArray(next.canvas.edges) ? next.canvas.edges : [];
  const filteredEdges = prevEdges.filter((e) => e && e.id !== id);
  if (filteredEdges.length === prevEdges.length) {
    return next;
  }
  next.canvas.edges = filteredEdges;
  return bumpRevision(next);
}

function upsertShotLayer(doc, shotId, layer) {
  const sid = String(shotId || '').trim();
  if (!sid) {
    throw new Error('shotId 不能为空');
  }
  if (!isPlainObject(layer)) {
    throw new Error('layer 必须是对象');
  }
  const normalized = normalizeLayer(layer);
  if (!normalized.id) {
    throw new Error('layer.id 不能为空');
  }

  const next = ensureDocBase(doc);
  if (!isPlainObject(next.shots[sid])) {
    next.shots[sid] = { id: sid, layers: [] };
  }
  if (!Array.isArray(next.shots[sid].layers)) {
    next.shots[sid].layers = [];
  }
  const idx = next.shots[sid].layers.findIndex((l) => l && l.id === normalized.id);
  if (idx >= 0) {
    next.shots[sid].layers[idx] = normalized;
  } else {
    next.shots[sid].layers.push(normalized);
  }
  return bumpRevision(next);
}

function removeShotLayer(doc, shotId, layerId) {
  const sid = String(shotId || '').trim();
  const lid = String(layerId || '').trim();
  const next = ensureDocBase(doc);
  if (!sid || !lid || !isPlainObject(next.shots[sid]) || !Array.isArray(next.shots[sid].layers)) {
    return next;
  }
  const prevLayers = next.shots[sid].layers;
  const filtered = prevLayers.filter((l) => l && l.id !== lid);
  if (filtered.length === prevLayers.length) {
    return next;
  }
  next.shots[sid].layers = filtered;
  return bumpRevision(next);
}

function objectMatchesAssetRef(container, targetId) {
  if (!isPlainObject(container)) return false;
  if (Array.isArray(container.assetRefs)) {
    const refs = normalizeStringArray(container.assetRefs);
    if (refs.includes(targetId)) return true;
  }
  for (let i = 0; i < SINGLE_ASSET_REF_FIELDS.length; i += 1) {
    const field = SINGLE_ASSET_REF_FIELDS[i];
    if (String(container[field] || '').trim() === targetId) {
      return true;
    }
  }
  for (let i = 0; i < MULTI_ASSET_REF_FIELDS.length; i += 1) {
    const field = MULTI_ASSET_REF_FIELDS[i];
    if (Array.isArray(container[field]) && normalizeStringArray(container[field]).includes(targetId)) {
      return true;
    }
  }
  return false;
}

function listDependentsOfAsset(doc, assetId) {
  const targetId = String(assetId || '').trim();
  if (!targetId || !isPlainObject(doc)) {
    return { nodeIds: [], shotIds: [], layerRefs: [] };
  }

  const nodeIdSet = new Set();
  const nodes = Array.isArray(doc.canvas?.nodes) ? doc.canvas.nodes : [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isPlainObject(node)) continue;
    const nid = String(node.id || '').trim();
    if (!nid) continue;
    if (objectMatchesAssetRef(node.data, targetId) || objectMatchesAssetRef(node, targetId)) {
      nodeIdSet.add(nid);
    }
  }

  const shotIdSet = new Set();
  const layerRefKeys = new Set();
  const layerRefs = [];
  const shots = isPlainObject(doc.shots) ? doc.shots : {};
  const shotKeys = Object.keys(shots);
  for (let i = 0; i < shotKeys.length; i += 1) {
    const key = shotKeys[i];
    const shot = shots[key];
    if (!isPlainObject(shot)) continue;
    const sid = String(shot.id || key).trim();
    const layers = Array.isArray(shot.layers) ? shot.layers : [];
    for (let j = 0; j < layers.length; j += 1) {
      const layer = layers[j];
      if (!isPlainObject(layer)) continue;
      if (objectMatchesAssetRef(layer, targetId)) {
        const lid = String(layer.id || '').trim();
        shotIdSet.add(sid);
        const refKey = `${sid}\0${lid}`;
        if (!layerRefKeys.has(refKey)) {
          layerRefKeys.add(refKey);
          layerRefs.push({ shotId: sid, layerId: lid });
        }
      }
    }
  }

  return {
    nodeIds: Array.from(nodeIdSet),
    shotIds: Array.from(shotIdSet),
    layerRefs,
  };
}

function inferProjectAssetCategory(item) {
  const raw = String(item?.category || item?.kind || item?.type || '').trim().toLowerCase();
  if (raw === 'character' || raw === 'characters' || raw === 'role') return 'characters';
  if (raw === 'scene' || raw === 'scenes' || raw === 'background' || raw === 'bg') return 'scenes';
  if (raw === 'voice' || raw === 'voices' || raw === 'tts' || raw === 'audio') return 'voices';
  if (raw === 'token' || raw === 'tokens' || raw === 'design_token') return 'tokens';
  if (item?.voiceId || item?.voice_id) return 'voices';
  if (item?.values && isPlainObject(item.values)) return 'tokens';
  return 'scenes';
}

function mergeProjectAssetsIntoDocAssets(assets, projectAssets) {
  if (!projectAssets) return;
  if (Array.isArray(projectAssets)) {
    for (let i = 0; i < projectAssets.length; i += 1) {
      const item = projectAssets[i];
      if (!isPlainObject(item)) continue;
      const cat = inferProjectAssetCategory(item);
      const id = String(item.id || `${cat}_${i}`).trim();
      if (!id) continue;
      assets[cat][id] = normalizeAssetEntry(id, item, cat);
    }
    return;
  }
  if (!isPlainObject(projectAssets)) return;
  for (let i = 0; i < ASSET_CATEGORIES.length; i += 1) {
    const cat = ASSET_CATEGORIES[i];
    if (projectAssets[cat] !== undefined) {
      const normalized = normalizeAssetMap(projectAssets[cat], cat);
      Object.assign(assets[cat], normalized);
    }
  }
}

function fromLegacyBoard(board, { characterBank, projectAssets, sopBinding } = {}) {
  const safeBoard = isPlainObject(board) ? sanitizeValue(board) : {};
  const rawNodes = Array.isArray(safeBoard.nodes)
    ? safeBoard.nodes
    : (Array.isArray(safeBoard.canvas?.nodes) ? safeBoard.canvas.nodes : []);
  const rawEdges = Array.isArray(safeBoard.edges)
    ? safeBoard.edges
    : (Array.isArray(safeBoard.canvas?.edges) ? safeBoard.canvas.edges : []);
  const rawViewport = isPlainObject(safeBoard.viewport)
    ? safeBoard.viewport
    : (isPlainObject(safeBoard.canvas?.viewport) ? safeBoard.canvas.viewport : {});

  const assets = {
    characters: {},
    scenes: {},
    voices: {},
    tokens: {},
  };

  if (projectAssets !== undefined) {
    mergeProjectAssetsIntoDocAssets(assets, projectAssets);
  }
  if (safeBoard.projectAssets !== undefined) {
    mergeProjectAssetsIntoDocAssets(assets, safeBoard.projectAssets);
  }

  const bankList = Array.isArray(characterBank)
    ? characterBank
    : (Array.isArray(safeBoard.characterBank) ? safeBoard.characterBank : []);
  for (let i = 0; i < bankList.length; i += 1) {
    const ch = bankList[i];
    if (!isPlainObject(ch)) continue;
    const cleanCh = sanitizeValue(ch);
    const id = String(cleanCh.id || `char_${i}`).trim();
    if (!id) continue;
    assets.characters[id] = normalizeAssetEntry(id, cleanCh, 'characters');
  }

  const resolvedSopBinding = isPlainObject(sopBinding)
    ? sopBinding
    : (isPlainObject(safeBoard.sopBinding) ? safeBoard.sopBinding : {});

  const resolvedMeta = isPlainObject(safeBoard.meta) ? Object.assign({}, safeBoard.meta) : {};

  return normalizeDocument({
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    docId: String(safeBoard.id || safeBoard.docId || '').trim() || 'board_default',
    title: typeof safeBoard.title === 'string'
      ? safeBoard.title
      : (typeof safeBoard.name === 'string' ? safeBoard.name : ''),
    revision: Number.isFinite(Number(safeBoard.revision)) && Number(safeBoard.revision) >= 0
      ? Math.floor(Number(safeBoard.revision))
      : 0,
    createdAt: safeBoard.createdAt,
    updatedAt: safeBoard.updatedAt,
    assets,
    canvas: {
      nodes: rawNodes,
      edges: rawEdges,
      viewport: rawViewport,
    },
    shots: isPlainObject(safeBoard.shots) ? safeBoard.shots : {},
    sopBinding: resolvedSopBinding,
    meta: resolvedMeta,
  });
}

function toLegacyBoard(doc) {
  const normalized = normalizeDocument(doc);
  const chars = normalized.assets.characters;
  const charKeys = Object.keys(chars);
  const characterBank = [];

  for (let i = 0; i < charKeys.length; i += 1) {
    const ch = chars[charKeys[i]];
    if (!isPlainObject(ch)) continue;
    const refImagePaths = Array.isArray(ch.refImagePaths) ? ch.refImagePaths.slice() : [];
    const primaryImg = typeof ch.img === 'string' && ch.img
      ? ch.img
      : (refImagePaths[0] || (typeof ch.path === 'string' ? ch.path : ''));
    const entry = Object.assign({}, sanitizeValue(ch) || {}, {
      id: ch.id,
      name: typeof ch.name === 'string' ? ch.name : '',
      desc: typeof ch.desc === 'string' ? ch.desc : (typeof ch.prompt === 'string' ? ch.prompt : ''),
      prompt: typeof ch.prompt === 'string' ? ch.prompt : (typeof ch.desc === 'string' ? ch.desc : ''),
      img: primaryImg,
      refImagePaths,
    });
    characterBank.push(entry);
  }

  return {
    id: normalized.docId,
    title: normalized.title,
    nodes: sanitizeValue(normalized.canvas.nodes) || [],
    edges: sanitizeValue(normalized.canvas.edges) || [],
    viewport: sanitizeValue(normalized.canvas.viewport) || { x: 0, y: 0, zoom: 1 },
    characterBank,
    projectAssets: sanitizeValue(normalized.assets) || {
      characters: {},
      scenes: {},
      voices: {},
      tokens: {},
    },
    shots: sanitizeValue(normalized.shots) || {},
    sopBinding: sanitizeValue(normalized.sopBinding) || {},
    meta: sanitizeValue(normalized.meta) || {},
    revision: normalized.revision,
    createdAt: normalized.createdAt,
    updatedAt: normalized.updatedAt,
  };
}

module.exports = {
  DOCUMENT_SCHEMA_VERSION,
  createEmptyDocument,
  normalizeDocument,
  validateDocumentGraph,
  upsertAsset,
  removeAsset,
  upsertCanvasNode,
  removeCanvasNode,
  upsertCanvasEdge,
  removeCanvasEdge,
  upsertShotLayer,
  removeShotLayer,
  listDependentsOfAsset,
  computeEntityHash,
  fromLegacyBoard,
  toLegacyBoard,
  cloneDocument,
};
