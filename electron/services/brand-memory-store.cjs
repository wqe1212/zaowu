'use strict';
/**
 * 跨项目组织品牌记忆库（Brand Memory Store）：
 * 持久化维护风格禁忌、高频胜出钩子、爆款视觉 DNA 与历史审校偏好，
 * 支持 memory_write 节点写入，以及工作流/LLM 节点上下文自动召回注入。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MEMORY_CATEGORIES = Object.freeze([
  'taboo',
  'winning_hook',
  'visual_dna',
  'review_preference',
  'note',
]);

const CATEGORY_LABELS = Object.freeze({
  taboo: '风格与合规禁忌',
  winning_hook: '高频胜出钩子',
  visual_dna: '爆款视觉 DNA',
  review_preference: '历史审校偏好',
  note: '通用组织经验',
});

function resolveMemoryFile(baseDir) {
  const dir = String(baseDir || '').trim() || process.cwd();
  return path.join(dir, 'brand-memory.json');
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const rand = crypto.randomBytes(4).toString('hex');
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${rand}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function emptyStore() {
  return {
    schemaVersion: '1.0',
    updatedAt: new Date().toISOString(),
    entries: [],
  };
}

/** 读取品牌记忆库（损坏时保留 .corrupt 备份并优雅回退为空库）。 */
function readBrandMemory(baseDir) {
  const filePath = resolveMemoryFile(baseDir);
  if (!fs.existsSync(filePath)) return emptyStore();
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.entries)) {
      return emptyStore();
    }
    return parsed;
  } catch {
    try {
      const backup = `${filePath}.corrupt.${Date.now()}`;
      fs.copyFileSync(filePath, backup);
    } catch {}
    return emptyStore();
  }
}

function normalizeCategory(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (MEMORY_CATEGORIES.includes(s)) return s;
  if (/禁忌|规避|禁止|taboo|avoid|ban/.test(s)) return 'taboo';
  if (/钩子|开场|hook|winner|胜出/.test(s)) return 'winning_hook';
  if (/视觉|配色|构图|光影|dna|visual|style|palette/.test(s)) return 'visual_dna';
  if (/审校|审核|偏好|修改|review|prefer/.test(s)) return 'review_preference';
  return 'note';
}

/** 写入或更新一条品牌记忆（同品牌+同分类+同内容去重并累加 hitCount）。 */
function writeBrandMemoryEntry(baseDir, entry = {}) {
  const content = String(entry.content || entry.text || entry.value || '').trim();
  if (!content) {
    return { ok: false, error: '记忆内容不能为空。' };
  }
  const store = readBrandMemory(baseDir);
  const category = normalizeCategory(entry.category || entry.type);
  const brand = String(entry.brand || entry.brandName || 'default').trim() || 'default';
  const projectId = String(entry.projectId || '').trim();
  const tags = Array.isArray(entry.tags)
    ? Array.from(new Set(entry.tags.map((t) => String(t || '').trim()).filter(Boolean))).slice(0, 12)
    : [];
  const score = Number.isFinite(Number(entry.score)) ? Number(entry.score) : 1;
  const nowIso = new Date().toISOString();

  const existing = store.entries.find(
    (e) => e.brand === brand && e.category === category && e.content === content,
  );
  if (existing) {
    existing.hitCount = (Number(existing.hitCount) || 1) + 1;
    existing.score = Math.max(Number(existing.score) || 0, score);
    existing.tags = Array.from(new Set([...(existing.tags || []), ...tags])).slice(0, 16);
    existing.updatedAt = nowIso;
    if (entry.source) existing.source = String(entry.source);
    if (entry.evidence) existing.evidence = entry.evidence;
    store.updatedAt = nowIso;
    writeJsonAtomic(resolveMemoryFile(baseDir), store);
    return { ok: true, updated: true, entry: existing, total: store.entries.length };
  }

  const created = {
    id: String(entry.id || `mem_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`),
    brand,
    category,
    categoryLabel: CATEGORY_LABELS[category] || CATEGORY_LABELS.note,
    content: content.slice(0, 2000),
    tags,
    score,
    hitCount: 1,
    projectId,
    source: String(entry.source || 'workflow'),
    evidence: entry.evidence && typeof entry.evidence === 'object' ? entry.evidence : null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  store.entries.unshift(created);
  // 控制上限避免单文件无限膨胀
  if (store.entries.length > 500) {
    store.entries = store.entries.slice(0, 500);
  }
  store.updatedAt = nowIso;
  writeJsonAtomic(resolveMemoryFile(baseDir), store);
  return { ok: true, updated: false, entry: created, total: store.entries.length };
}

/** 批量写入多条记忆（用于工作流复盘或 memory_write 节点）。 */
function writeBrandMemoryBatch(baseDir, entries = []) {
  const list = Array.isArray(entries) ? entries : [];
  const results = [];
  for (const item of list) {
    results.push(writeBrandMemoryEntry(baseDir, item));
  }
  const okCount = results.filter((r) => r.ok).length;
  return { ok: okCount > 0 || list.length === 0, written: okCount, total: list.length, results };
}

/** 查询与召回品牌记忆，按相关性、命中次数、评分与更新时间排序。 */
function queryBrandMemory(baseDir, query = {}) {
  const store = readBrandMemory(baseDir);
  const brand = String(query.brand || query.brandName || '').trim();
  const category = query.category ? normalizeCategory(query.category) : '';
  const keyword = String(query.keyword || query.q || '').trim().toLowerCase();
  const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
  const tags = Array.isArray(query.tags)
    ? query.tags.map((t) => String(t || '').trim().toLowerCase()).filter(Boolean)
    : [];

  const filtered = store.entries.filter((e) => {
    if (brand && e.brand !== brand && e.brand !== 'default') return false;
    if (category && e.category !== category) return false;
    if (keyword) {
      const hay = `${e.content} ${(e.tags || []).join(' ')} ${e.brand} ${e.categoryLabel || ''}`.toLowerCase();
      if (!hay.includes(keyword)) return false;
    }
    if (tags.length > 0) {
      const eTags = new Set((e.tags || []).map((t) => String(t).toLowerCase()));
      if (!tags.some((t) => eTags.has(t))) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    const scoreA = (Number(a.hitCount) || 1) * 1.5 + (Number(a.score) || 0);
    const scoreB = (Number(b.hitCount) || 1) * 1.5 + (Number(b.score) || 0);
    if (scoreB !== scoreA) return scoreB - scoreA;
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });

  return {
    ok: true,
    entries: filtered.slice(0, limit),
    total: filtered.length,
    updatedAt: store.updatedAt,
  };
}

/** 删除指定 id 的品牌记忆条目。 */
function deleteBrandMemoryEntry(baseDir, id) {
  const targetId = String(id || '').trim();
  if (!targetId) return { ok: false, error: '缺少记忆条目 id。' };
  const store = readBrandMemory(baseDir);
  const before = store.entries.length;
  store.entries = store.entries.filter((e) => e.id !== targetId);
  if (store.entries.length === before) {
    return { ok: false, error: `未找到记忆条目：${targetId}` };
  }
  store.updatedAt = new Date().toISOString();
  writeJsonAtomic(resolveMemoryFile(baseDir), store);
  return { ok: true, deletedId: targetId, remaining: store.entries.length };
}

/** 生成用于自动注入 LLM / 分镜节点的品牌记忆上下文文本与结构化摘要。 */
function buildBrandMemoryContext(baseDir, options = {}) {
  const res = queryBrandMemory(baseDir, {
    brand: options.brand || options.brandName || '',
    limit: options.limit || 16,
  });
  const grouped = {
    taboo: [],
    winning_hook: [],
    visual_dna: [],
    review_preference: [],
    note: [],
  };
  for (const e of res.entries) {
    const cat = grouped[e.category] ? e.category : 'note';
    grouped[cat].push(e.content);
  }
  const sections = [];
  for (const cat of MEMORY_CATEGORIES) {
    if (grouped[cat].length === 0) continue;
    sections.push(`- ${CATEGORY_LABELS[cat]}：${grouped[cat].slice(0, 5).join('；')}`);
  }
  return {
    ok: true,
    count: res.entries.length,
    grouped,
    promptBlock: sections.length > 0 ? `【组织品牌记忆自动召回】\n${sections.join('\n')}` : '',
    entries: res.entries,
  };
}

/** 工厂函数：绑定固定存储目录，方便注入到工作流运行器与 IPC。 */
function createBrandMemoryStore(baseDir) {
  return {
    baseDir,
    read: () => readBrandMemory(baseDir),
    write: (entry) => writeBrandMemoryEntry(baseDir, entry),
    writeBatch: (entries) => writeBrandMemoryBatch(baseDir, entries),
    query: (query) => queryBrandMemory(baseDir, query),
    remove: (id) => deleteBrandMemoryEntry(baseDir, id),
    buildContext: (options) => buildBrandMemoryContext(baseDir, options),
  };
}

module.exports = {
  MEMORY_CATEGORIES,
  CATEGORY_LABELS,
  resolveMemoryFile,
  readBrandMemory,
  writeBrandMemoryEntry,
  writeBrandMemoryBatch,
  queryBrandMemory,
  deleteBrandMemoryEntry,
  buildBrandMemoryContext,
  createBrandMemoryStore,
};
