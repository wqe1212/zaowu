'use strict';
/**
 * 开放复合型 Skill 技能底座与声明式技能注册引擎（零第三方依赖）。
 * 范式灵感源自 nexu-io/opentv (Apache-2.0)，并兼容 MIT 社区复合型 Skill 包结构（如 UI UX Pro Max）：
 * - 多根扫描：内置 skills/ + userData/skills/ + 用户导入的外部自定义 Skill 目录（持久化路径列表）；
 * - 复合目录探测：支持单技能目录（直接含 SKILL.md）与多技能仓库（含 skills/ 或 .claude/skills/ 子目录）；
 * - 资源索引：自动索引 data/(.csv/.json)、references/(.md/.txt)、scripts/(.py/.js/.mjs/.cjs) 相对路径清单（严格防路径穿越）；
 * - 安全只读检索：内置零依赖 CSV/JSON 解析器与中英文 BM25 相关性检索，Top-K 精简返回严禁整表爆上下文；
 * - 分段参考读取：支持 offset/limit 与按关键词过滤段落；
 * - 受控子进程执行器：独立于 extension-host VM 沙盒之外，必须显式 authorized: true，execFile 参数数组禁 shell 拼接、固定 cwd、超时与输出上限、敏感环境变量裁剪。
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const DEFAULT_SKILLS_DIR = path.resolve(__dirname, '../../skills');

const DATA_EXTS = new Set(['.csv', '.json']);
const REF_EXTS = new Set(['.md', '.txt']);
const SCRIPT_EXTS = new Set(['.py', '.js', '.mjs', '.cjs']);
const IGNORED_DIRS = new Set(['node_modules', '.git', '__pycache__', '.pytest_cache', 'dist', 'build', '.venv', 'venv']);
const MAX_INDEX_DEPTH = 4;
const MAX_DATA_FILE_BYTES = 4 * 1024 * 1024;
const MAX_REF_FILE_BYTES = 2 * 1024 * 1024;
const MAX_RESPONSE_CHARS = 7800;
const MAX_FIELD_CHARS = 360;
const SENSITIVE_ENV_RE = /(?:api[_-]?key|secret|token|password|passwd|credential|private[_-]?key|auth|cookie|session)/i;

// 轻量中英文设计领域同义词桥接，让中文自然语言需求也能精准召回英文 CSV 设计系统（如 UI UX Pro Max）
const ZH_TO_EN_HINTS = [
  ['医疗', ['healthcare', 'medical', 'health', 'clinic', 'calm']],
  ['健康', ['health', 'healthcare', 'wellness']],
  ['咖啡', ['coffee', 'cafe', 'bakery', 'artisan', 'warm']],
  ['茶', ['tea', 'wellness', 'organic', 'calm', 'zen']],
  ['电商', ['e-commerce', 'ecommerce', 'shop', 'store', 'retail', 'product']],
  ['奢华', ['luxury', 'premium', 'elegant', 'fashion']],
  ['高端', ['luxury', 'premium', 'editorial', 'minimal']],
  ['美妆', ['beauty', 'spa', 'cosmetic', 'luxury']],
  ['金融', ['financial', 'fintech', 'finance', 'banking', 'trust']],
  ['看板', ['dashboard', 'analytics', 'chart', 'data']],
  ['仪表盘', ['dashboard', 'analytics', 'metrics']],
  ['数据', ['data', 'analytics', 'chart', 'dashboard']],
  ['官网', ['landing', 'hero', 'marketing', 'saas']],
  ['落地页', ['landing', 'hero', 'conversion', 'cta']],
  ['定价', ['pricing', 'plan', 'saas', 'tier']],
  ['教育', ['education', 'educational', 'learning', 'course']],
  ['儿童', ['children', 'kids', 'playful', 'educational']],
  ['极简', ['minimal', 'minimalism', 'clean', 'swiss']],
  ['暗夜', ['dark', 'oled', 'obsidian', 'night']],
  ['深色', ['dark', 'oled', 'mode']],
  ['浅色', ['light', 'minimal', 'paper']],
  ['配色', ['color', 'palette', 'primary', 'accent']],
  ['颜色', ['color', 'palette', 'contrast']],
  ['字体', ['font', 'typography', 'pairing', 'serif']],
  ['排版', ['typography', 'hierarchy', 'spacing', 'layout']],
  ['动效', ['motion', 'animation', 'gsap', 'transition']],
  ['无障碍', ['accessibility', 'wcag', 'contrast', 'aria']],
  ['反坑', ['anti-pattern', 'avoid', 'ux', 'guidelines']],
  ['避坑', ['anti-pattern', 'avoid', 'ux', 'guidelines']],
  ['规范', ['guidelines', 'rules', 'ux', 'accessibility']],
  ['图表', ['chart', 'graph', 'visualization', 'analytics']],
  ['科技', ['tech', 'startup', 'ai', 'modern']],
  ['AI', ['ai', 'startup', 'tech', 'saas']],
  ['海报', ['banner', 'poster', 'editorial', 'typography']],
  ['原型', ['prototype', 'interaction', 'app', 'ui']],
  ['表单', ['form', 'validation', 'input', 'ux']],
  ['导航', ['navigation', 'nav', 'sidebar', 'menu']],
  ['移动', ['mobile', 'responsive', 'touch', 'app']],
  ['响应式', ['responsive', 'mobile', 'breakpoint', 'layout']],
];

function stripQuotes(raw) {
  const s = String(raw || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function parseInlineArray(raw) {
  const inner = String(raw || '').trim().slice(1, -1).trim();
  if (!inner) return [];
  return inner
    .split(',')
    .map((item) => stripQuotes(item))
    .filter(Boolean);
}

/**
 * 轻量 YAML frontmatter 解析器：支持标量、行内数组（[a, b]）与块列表（- item）。
 */
function parseFrontmatter(markdown) {
  const text = String(markdown || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) {
    return { data: {}, body: text };
  }
  const endIdx = text.indexOf('\n---\n', 4);
  const altEndIdx = endIdx === -1 ? text.indexOf('\n---', 4) : -1;
  const closeIdx = endIdx !== -1 ? endIdx : altEndIdx;
  if (closeIdx === -1) {
    return { data: {}, body: text };
  }

  const rawYaml = text.slice(4, closeIdx);
  const bodyStart = endIdx !== -1 ? endIdx + 5 : closeIdx + 4;
  const body = text.slice(bodyStart).replace(/^\n+/, '');

  const data = {};
  let currentKey = null;

  for (const line of rawYaml.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // 块列表项：  - value
    const listMatch = line.match(/^\s*-\s+(.*)$/);
    if (listMatch && currentKey) {
      if (!Array.isArray(data[currentKey])) data[currentKey] = [];
      const val = stripQuotes(listMatch[1]);
      if (val) data[currentKey].push(val);
      continue;
    }

    // 键值对：key: value
    const kvMatch = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kvMatch) continue;
    const key = kvMatch[1];
    const value = kvMatch[2].trim();
    currentKey = key;

    if (!value) {
      data[key] = [];
    } else if (value.startsWith('[') && value.endsWith(']')) {
      data[key] = parseInlineArray(value);
    } else {
      data[key] = stripQuotes(value);
    }
  }

  return { data, body };
}

function uniqueStrings(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const s = String(item || '').trim();
      if (!s) continue;
      const key = s.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(s);
    }
  }
  return out;
}

function normalizePosixRel(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

function normalizeDirPath(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return path.resolve(s);
}

/**
 * 严格防路径穿越校验（同时校验 lexical path 与 realpath，阻止 ..、绝对路径与符号链接逃逸）。
 */
function resolveInsideRoot(rootDir, relPath) {
  const rawRel = String(relPath || '').trim();
  if (!rawRel || rawRel.includes('\0')) return null;
  if (path.isAbsolute(rawRel) || /^[a-zA-Z]:[\\/]/.test(rawRel)) return null;
  const resolvedRoot = path.resolve(rootDir);
  const candidate = path.resolve(resolvedRoot, rawRel);
  const rel = path.relative(resolvedRoot, candidate);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  if (!fs.existsSync(candidate)) return null;
  try {
    const realRoot = fs.realpathSync(resolvedRoot);
    const realCand = fs.realpathSync(candidate);
    const realRel = path.relative(realRoot, realCand);
    if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) return null;
    return realCand;
  } catch {
    return null;
  }
}

function collectFilesInSubdir(skillRoot, subdirName, extSet, { skipTests = false, maxFiles = 120 } = {}) {
  const startDir = path.join(skillRoot, subdirName);
  if (!fs.existsSync(startDir)) return [];
  const results = [];

  const walk = (dir, depth) => {
    if (depth > MAX_INDEX_DEPTH || results.length >= maxFiles) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (results.length >= maxFiles) break;
      if (ent.name.startsWith('.')) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (IGNORED_DIRS.has(ent.name.toLowerCase())) continue;
        if (skipTests && (ent.name.toLowerCase() === 'tests' || ent.name.toLowerCase() === 'test' || ent.name.toLowerCase() === 'fixtures')) continue;
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (!extSet.has(ext)) continue;
        if (skipTests && (/^test[_-]/i.test(ent.name) || /[_.]test\.[a-z]+$/i.test(ent.name))) continue;
        const safeReal = resolveInsideRoot(skillRoot, path.relative(skillRoot, full));
        if (!safeReal) continue;
        let size = 0;
        try { size = fs.statSync(safeReal).size; } catch {}
        results.push({
          path: normalizePosixRel(path.relative(skillRoot, full)),
          name: ent.name,
          ext,
          size,
        });
      }
    }
  };

  walk(startDir, 0);
  return results;
}

function indexSkillResources(skillRoot) {
  const dataFiles = collectFilesInSubdir(skillRoot, 'data', DATA_EXTS, { skipTests: true, maxFiles: 120 });
  const referenceFiles = collectFilesInSubdir(skillRoot, 'references', REF_EXTS, { skipTests: true, maxFiles: 80 });
  const scriptFiles = collectFilesInSubdir(skillRoot, 'scripts', SCRIPT_EXTS, { skipTests: true, maxFiles: 60 });
  return {
    dataFiles: dataFiles.map((f) => f.path),
    referenceFiles: referenceFiles.map((f) => f.path),
    scriptFiles: scriptFiles.map((f) => f.path),
    dataEntries: dataFiles,
    referenceEntries: referenceFiles,
    scriptEntries: scriptFiles,
    counts: {
      data: dataFiles.length,
      references: referenceFiles.length,
      scripts: scriptFiles.length,
    },
  };
}

function loadCatalogMap(skillsDir) {
  const catalogPath = path.join(skillsDir, 'catalog.json');
  const map = new Map();
  if (!fs.existsSync(catalogPath)) return map;
  try {
    const parsed = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    const entries = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.skills) ? parsed.skills : [];
    for (const entry of entries) {
      const id = String(entry?.id || entry?.name || '').trim();
      if (id) map.set(id, entry);
    }
  } catch {
    // catalog.json 异常时退回纯 SKILL.md 扫描，不阻塞注册引擎启动
  }
  return map;
}

/**
 * 探测指定目录下所有包含 SKILL.md 的技能根目录。
 * 兼容：
 * 1. 直接单技能目录：<dir>/SKILL.md
 * 2. 标准集合目录：<dir>/<id>/SKILL.md
 * 3. 开源复合技能仓库：<dir>/.claude/skills/<id>/SKILL.md 或 <dir>/skills/<id>/SKILL.md
 */
function discoverSkillDirs(rootDir) {
  const resolved = normalizeDirPath(rootDir);
  if (!resolved || !fs.existsSync(resolved)) return [];
  let stat;
  try { stat = fs.statSync(resolved); } catch { return []; }
  if (!stat.isDirectory()) return [];

  const found = [];
  const seen = new Set();
  const pushIfValid = (dirPath) => {
    const norm = path.resolve(dirPath);
    if (seen.has(norm.toLowerCase())) return;
    const skillMd = path.join(norm, 'SKILL.md');
    if (fs.existsSync(skillMd)) {
      try {
        if (fs.statSync(skillMd).isFile()) {
          seen.add(norm.toLowerCase());
          found.push(norm);
        }
      } catch {}
    }
  };

  // 1. 自身就是单技能包
  pushIfValid(resolved);
  if (found.length > 0) return found;

  // 2. 直接子目录（skills/<id>/SKILL.md）
  try {
    const entries = fs.readdirSync(resolved, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('.') || IGNORED_DIRS.has(ent.name.toLowerCase())) continue;
      pushIfValid(path.join(resolved, ent.name));
    }
  } catch {}

  // 3. 复合仓库嵌套目录（.claude/skills/*/SKILL.md, .agents/skills/*/SKILL.md, skills/*/SKILL.md）
  const nestedContainers = [
    path.join(resolved, '.claude', 'skills'),
    path.join(resolved, '.agents', 'skills'),
    path.join(resolved, 'skills'),
  ];
  for (const container of nestedContainers) {
    if (!fs.existsSync(container)) continue;
    try {
      const entries = fs.readdirSync(container, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
        pushIfValid(path.join(container, ent.name));
      }
    } catch {}
  }

  // 4. 若仍未发现，兜底检查 src/*/SKILL.md 一层
  if (found.length === 0) {
    const srcDir = path.join(resolved, 'src');
    if (fs.existsSync(srcDir)) {
      try {
        const entries = fs.readdirSync(srcDir, { withFileTypes: true });
        for (const ent of entries) {
          if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
          pushIfValid(path.join(srcDir, ent.name));
        }
      } catch {}
    }
  }

  return found;
}

/**
 * 零第三方依赖 CSV 解析器（RFC 4180：支持双引号包裹、"" 转义、字段内逗号与换行、BOM 剥离）。
 */
function parseCsvRows(csvText, maxRows = 5000) {
  const input = String(csvText || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
      if (rows.length >= maxRows + 1) break;
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
      if (rows.length >= maxRows + 1) break;
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== '')) rows.push(row);
  }
  if (rows.length === 0) return { headers: [], records: [] };

  const headers = rows[0].map((h, idx) => String(h || '').trim() || `col_${idx + 1}`);
  const records = [];
  for (let r = 1; r < rows.length; r += 1) {
    const vals = rows[r];
    const obj = {};
    for (let c = 0; c < headers.length; c += 1) {
      obj[headers[c]] = String(vals[c] ?? '').trim();
    }
    records.push(obj);
  }
  return { headers, records };
}

/**
 * 轻量中英文混合分词（支持英文词、连字符拆分、中文 2-gram 与中文常见设计词英文扩展）。
 */
function tokenizeQueryText(text, { expandHints = false } = {}) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const lower = raw.toLowerCase();
  const tokens = [];
  const seen = new Set();
  const push = (tok) => {
    const s = String(tok || '').trim().toLowerCase();
    if (!s || s.length < 2 || seen.has(s)) return;
    seen.add(s);
    tokens.push(s);
  };

  // 英文/数字词
  const latinMatches = lower.match(/[a-z0-9][a-z0-9+#._-]{1,}/g) || [];
  for (const m of latinMatches) {
    push(m);
    if (/[-._]/.test(m)) {
      for (const part of m.split(/[-._]+/)) {
        push(part);
      }
    }
  }

  // 中文连续片段切 2-gram
  const zhMatches = raw.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  for (const seg of zhMatches) {
    if (seg.length <= 4) push(seg);
    for (let i = 0; i <= seg.length - 2; i += 1) {
      push(seg.slice(i, i + 2));
    }
  }

  // 中英文设计意图桥接（仅用于查询侧扩展）
  if (expandHints) {
    for (const [zhKey, enList] of ZH_TO_EN_HINTS) {
      if (raw.includes(zhKey) || lower.includes(zhKey.toLowerCase())) {
        for (const en of enList) push(en);
      }
    }
  }

  return tokens;
}

function truncateCellValues(record, maxChars = MAX_FIELD_CHARS) {
  const out = {};
  for (const [k, v] of Object.entries(record || {})) {
    if (v === null || v === undefined || v === '') continue;
    const str = typeof v === 'string' ? v : JSON.stringify(v);
    out[k] = str.length > maxChars ? `${str.slice(0, maxChars)}…` : str;
  }
  return out;
}

function extractRecordsFromJson(parsed) {
  if (Array.isArray(parsed)) {
    return parsed
      .filter((item) => item !== null && item !== undefined)
      .map((item) => (typeof item === 'object' && !Array.isArray(item) ? item : { value: item }));
  }
  if (parsed && typeof parsed === 'object') {
    const out = [];
    for (const [k, v] of Object.entries(parsed)) {
      if (Array.isArray(v)) {
        for (const item of v.slice(0, 600)) {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            out.push({ _group: k, ...item });
          } else {
            out.push({ _group: k, value: String(item ?? '') });
          }
        }
      } else if (v && typeof v === 'object') {
        out.push({ _key: k, ...v });
      } else {
        out.push({ key: k, value: String(v ?? '') });
      }
    }
    return out;
  }
  return [];
}

function detectSkillKeywords(id, title, description, frontmatterKeywords, catKeywords) {
  const auto = [];
  const hay = `${id} ${title} ${description}`.toLowerCase();
  if (/ui-?ux|design-?system|pro-?max|banner|brand|typography|palette/.test(hay)) {
    auto.push('ui', 'ux', 'design', '设计', '界面', '配色', '字体', '排版', '规范', 'Landing', 'SaaS', 'Dashboard', '海报', '原型', '官网', '看板');
  }
  if (/banner|poster/.test(hay)) auto.push('海报', 'banner', '主视觉');
  if (/brand/.test(hay)) auto.push('品牌', 'brand', '规范');
  return uniqueStrings(catKeywords, Array.isArray(frontmatterKeywords) ? frontmatterKeywords : [], auto);
}

function cloneSummary(skill) {
  return {
    id: skill.id,
    name: skill.name,
    title: skill.title,
    description: skill.description,
    category: skill.category,
    keywords: [...skill.keywords],
    steps: [...skill.steps],
    tools: [...skill.tools],
    entry: skill.entry,
    filePath: skill.filePath,
    source: skill.source,
    sourceDir: skill.sourceDir,
    rootDir: skill.rootDir,
    resources: {
      dataFiles: [...skill.resources.dataFiles],
      referenceFiles: [...skill.resources.referenceFiles],
      scriptFiles: [...skill.resources.scriptFiles],
      counts: { ...skill.resources.counts },
    },
  };
}

function cloneDetail(skill) {
  return {
    ...cloneSummary(skill),
    frontmatter: { ...skill.frontmatter },
    markdown: skill.markdown,
    body: skill.body,
  };
}

function readJsonFileSafe(filePath, fallback) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  if (!filePath) return;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.copyFileSync(tmp, filePath);
    try { fs.unlinkSync(tmp); } catch {}
  }
}

function detectPythonCandidates() {
  const candidates = [];
  if (process.platform === 'win32') {
    if (fs.existsSync('C:\\Python314\\python.exe')) candidates.push({ cmd: 'C:\\Python314\\python.exe', prefix: [] });
    candidates.push({ cmd: 'python', prefix: [] });
    candidates.push({ cmd: 'python3', prefix: [] });
    candidates.push({ cmd: 'py', prefix: ['-3'] });
  } else {
    candidates.push({ cmd: 'python3', prefix: [] });
    candidates.push({ cmd: 'python', prefix: [] });
  }
  return candidates;
}

function buildSanitizedEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (SENSITIVE_ENV_RE.test(k)) continue;
    env[k] = v;
  }
  env.PYTHONUTF8 = '1';
  env.PYTHONIOENCODING = 'utf-8';
  return env;
}

function createSkillRegistry({
  skillsDir = DEFAULT_SKILLS_DIR,
  userSkillsDir = '',
  configPath = '',
  extraDirs = [],
} = {}) {
  const resolvedBuiltinDir = path.resolve(skillsDir);
  const resolvedUserDir = userSkillsDir ? path.resolve(userSkillsDir) : '';
  const resolvedConfigPath = configPath ? path.resolve(configPath) : '';

  let skillsMap = new Map();
  let externalDirs = [];

  const loadPersistedExternalDirs = () => {
    const seeded = Array.isArray(extraDirs) ? extraDirs.map(normalizeDirPath).filter(Boolean) : [];
    const saved = resolvedConfigPath
      ? readJsonFileSafe(resolvedConfigPath, { externalDirs: [] })
      : { externalDirs: [] };
    const fromDisk = Array.isArray(saved?.externalDirs) ? saved.externalDirs.map(normalizeDirPath).filter(Boolean) : [];
    const merged = [];
    const seen = new Set();
    for (const d of [...fromDisk, ...seeded]) {
      const key = d.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(d);
    }
    return merged;
  };

  const persistExternalDirs = () => {
    if (!resolvedConfigPath) return;
    writeJsonAtomic(resolvedConfigPath, {
      version: 1,
      updatedAt: new Date().toISOString(),
      externalDirs,
    });
  };

  externalDirs = loadPersistedExternalDirs();

  const registerFromSkillRoot = (nextMap, skillRoot, { source, sourceDir, catalogMap }) => {
    const skillFile = path.join(skillRoot, 'SKILL.md');
    if (!fs.existsSync(skillFile)) return;
    let markdown;
    try {
      markdown = fs.readFileSync(skillFile, 'utf8');
    } catch {
      return;
    }
    const dirName = path.basename(skillRoot);
    const { data, body } = parseFrontmatter(markdown);
    const id = String(data.name || dirName).trim();
    if (!id) return;
    const cat = catalogMap.get(id) || catalogMap.get(dirName) || {};
    const title = String(cat.title || data.title || id).trim();
    const description = String(data.description || cat.description || '').trim();
    const category = String(data.category || cat.category || (source === 'builtin' ? 'general' : 'community')).trim();
    const resources = indexSkillResources(skillRoot);

    const skill = {
      id,
      name: id,
      title,
      description,
      category,
      keywords: detectSkillKeywords(id, title, description, data.keywords, cat.keywords),
      steps: uniqueStrings(Array.isArray(data.steps) ? data.steps : [], cat.steps),
      tools: uniqueStrings(Array.isArray(data.tools) ? data.tools : [], cat.tools),
      entry: normalizePosixRel(cat.entry || `${dirName}/SKILL.md`),
      filePath: skillFile,
      source,
      sourceDir,
      rootDir: skillRoot,
      resources,
      frontmatter: data,
      markdown,
      body,
    };
    nextMap.set(id, skill);
  };

  function reload() {
    const nextMap = new Map();
    const roots = [
      { dir: resolvedBuiltinDir, source: 'builtin' },
      ...(resolvedUserDir ? [{ dir: resolvedUserDir, source: 'user' }] : []),
      ...externalDirs.map((dir) => ({ dir, source: 'external' })),
    ];

    for (const rootSpec of roots) {
      if (!rootSpec.dir || !fs.existsSync(rootSpec.dir)) continue;
      const catalogMap = loadCatalogMap(rootSpec.dir);
      const skillDirs = discoverSkillDirs(rootSpec.dir);
      for (const sd of skillDirs) {
        registerFromSkillRoot(nextMap, sd, {
          source: rootSpec.source,
          sourceDir: rootSpec.dir,
          catalogMap,
        });
      }
    }

    skillsMap = nextMap;
    return listSkills();
  }

  function listSkills() {
    return Array.from(skillsMap.values()).map(cloneSummary);
  }

  function listSkillDirs() {
    const dirs = [
      { path: resolvedBuiltinDir, source: 'builtin', exists: fs.existsSync(resolvedBuiltinDir), removable: false },
    ];
    if (resolvedUserDir) {
      dirs.push({ path: resolvedUserDir, source: 'user', exists: fs.existsSync(resolvedUserDir), removable: false });
    }
    for (const extDir of externalDirs) {
      dirs.push({ path: extDir, source: 'external', exists: fs.existsSync(extDir), removable: true });
    }
    return dirs;
  }

  function importSkillDir(dirPath) {
    const normalized = normalizeDirPath(dirPath);
    if (!normalized) return { ok: false, error: '技能目录路径不能为空' };
    if (!fs.existsSync(normalized)) return { ok: false, error: `目录不存在：${normalized}` };
    let stat;
    try { stat = fs.statSync(normalized); } catch { return { ok: false, error: '无法访问指定目录' }; }
    if (!stat.isDirectory()) return { ok: false, error: '请选择一个包含 SKILL.md 的文件夹' };

    const discovered = discoverSkillDirs(normalized);
    if (discovered.length === 0) {
      return { ok: false, error: '该目录（及其 skills/、.claude/skills/ 子目录）中未检测到任何 SKILL.md' };
    }

    if (!externalDirs.some((d) => d.toLowerCase() === normalized.toLowerCase())) {
      externalDirs.push(normalized);
      persistExternalDirs();
    }
    const allSkills = reload();
    const imported = allSkills.filter((s) => s.sourceDir && path.resolve(s.sourceDir).toLowerCase() === normalized.toLowerCase());
    return {
      ok: true,
      dir: normalized,
      importedCount: imported.length,
      importedSkills: imported,
      skills: allSkills,
      dirs: listSkillDirs(),
    };
  }

  function removeSkillDir(dirPath) {
    const normalized = normalizeDirPath(dirPath);
    if (!normalized) return { ok: false, error: '缺少待移除的目录路径' };
    const before = externalDirs.length;
    externalDirs = externalDirs.filter((d) => d.toLowerCase() !== normalized.toLowerCase());
    if (externalDirs.length === before) {
      return { ok: false, error: '未在已导入外部目录中找到该路径（内置目录不可移除）' };
    }
    persistExternalDirs();
    const allSkills = reload();
    return {
      ok: true,
      removedDir: normalized,
      skills: allSkills,
      dirs: listSkillDirs(),
    };
  }

  function resolveSkill(id) {
    const key = String(id || '').trim();
    if (!key) return null;
    const found = skillsMap.get(key);
    return found ? cloneDetail(found) : null;
  }

  function scoreSkill(skill, normalizedPrompt, queryTokens = []) {
    let score = 0;
    let matchedCount = 0;

    for (const kw of skill.keywords) {
      const normKw = kw.toLowerCase();
      if (!normKw) continue;
      if (normalizedPrompt.includes(normKw)) {
        matchedCount += 1;
        score += 2 + Math.min(normKw.length, 10) * 0.45;
      }
    }

    if (normalizedPrompt.includes(skill.id.toLowerCase())) {
      matchedCount += 1;
      score += 8;
    }
    if (skill.title && normalizedPrompt.includes(skill.title.toLowerCase())) {
      matchedCount += 1;
      score += 6;
    }

    // 复合型技能包含可检索表格时，若命中 description 核心词给予轻量加分
    if (queryTokens.length > 0 && skill.description) {
      const descLower = skill.description.toLowerCase();
      let descHits = 0;
      for (const tok of queryTokens) {
        if (tok.length >= 3 && descLower.includes(tok)) descHits += 1;
      }
      if (descHits >= 2) {
        score += Math.min(descHits * 0.9, 4.5);
        matchedCount += 1;
      }
    }

    if (matchedCount >= 2) {
      score += matchedCount * 1.25;
    }

    return { score, matchedCount };
  }

  function matchSkillsForPrompt(promptText, { limit = 3 } = {}) {
    const text = String(promptText || '').trim().toLowerCase();
    if (!text) return [];
    const qTokens = tokenizeQueryText(text, { expandHints: false });
    const scored = [];
    for (const skill of skillsMap.values()) {
      const { score, matchedCount } = scoreSkill(skill, text, qTokens);
      if (score <= 0) continue;
      scored.push({ skill, score, matchedCount });
    }
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.matchedCount !== a.matchedCount) return b.matchedCount - a.matchedCount;
      if (a.skill.category === 'producer-core' && b.skill.category !== 'producer-core') return 1;
      if (b.skill.category === 'producer-core' && a.skill.category !== 'producer-core') return -1;
      return 0;
    });
    return scored.slice(0, Math.max(1, limit)).map((item) => cloneDetail(item.skill));
  }

  function matchSkillForPrompt(promptText) {
    const matches = matchSkillsForPrompt(promptText, { limit: 1 });
    return matches[0] || null;
  }

  /**
   * 安全的只读复合数据检索器：BM25 相关性评分检索技能包 data/ 下 CSV/JSON 表格，按 Top-K 精简返回。
   */
  function searchSkillData(skillId, query = '', options = {}) {
    const skill = skillsMap.get(String(skillId || '').trim());
    if (!skill) {
      return { ok: false, errorCode: 'SKILL_NOT_FOUND', error: `未找到技能包：${String(skillId || '')}` };
    }
    const dataEntries = skill.resources?.dataEntries || [];
    if (dataEntries.length === 0) {
      return { ok: true, skillId: skill.id, query: String(query || ''), matchedFiles: [], totalScannedRows: 0, results: [], truncated: false };
    }

    const domain = String(options.domain || '').trim().toLowerCase();
    const topK = Math.max(1, Math.min(12, Number(options.topK || options.limit) || 5));
    const qRaw = String(query || '').trim();
    const qTokens = tokenizeQueryText(qRaw, { expandHints: true });

    // 选择目标文件：若指定 domain，优先精确或包含匹配文件名（跳过过大元数据 json）
    let candidateEntries = dataEntries.filter((e) => e.size > 0 && e.size <= MAX_DATA_FILE_BYTES);
    if (domain) {
      const exact = candidateEntries.filter((e) => path.basename(e.name, e.ext).toLowerCase() === domain);
      const fuzzy = candidateEntries.filter((e) => e.path.toLowerCase().includes(domain));
      if (exact.length > 0) candidateEntries = exact;
      else if (fuzzy.length > 0) candidateEntries = fuzzy;
    } else if (options.file) {
      const wanted = normalizePosixRel(options.file).toLowerCase();
      const byFile = candidateEntries.filter((e) => e.path.toLowerCase() === wanted || e.path.toLowerCase().endsWith(wanted));
      if (byFile.length > 0) candidateEntries = byFile;
    } else {
      // 未指定 domain 时优先常见设计表，排除过大的 upstream/license/provenance 元数据 JSON
      candidateEntries = candidateEntries.filter((e) => !/(?:license|provenance|upstream|summary)\.json$/i.test(e.name));
    }

    // 载入文档集合用于 BM25 计算
    const docs = [];
    const matchedFiles = [];
    for (const entry of candidateEntries.slice(0, 40)) {
      const absPath = resolveInsideRoot(skill.rootDir, entry.path);
      if (!absPath) continue;
      let rawText;
      try {
        rawText = fs.readFileSync(absPath, 'utf8');
      } catch {
        continue;
      }
      let records = [];
      if (entry.ext === '.csv') {
        records = parseCsvRows(rawText, 3000).records;
      } else if (entry.ext === '.json') {
        try {
          records = extractRecordsFromJson(JSON.parse(rawText)).slice(0, 1500);
        } catch {
          records = [];
        }
      }
      if (records.length === 0) continue;
      matchedFiles.push(entry.path);
      const fileHint = path.basename(entry.name, entry.ext).toLowerCase();
      for (let i = 0; i < records.length; i += 1) {
        const rec = records[i];
        const joined = Object.entries(rec)
          .map(([k, v]) => `${k} ${typeof v === 'string' ? v : JSON.stringify(v)}`)
          .join(' ')
          .toLowerCase();
        const docTokens = tokenizeQueryText(`${fileHint} ${joined}`, { expandHints: false });
        const tf = new Map();
        for (const tok of docTokens) {
          tf.set(tok, (tf.get(tok) || 0) + 1);
        }
        docs.push({
          file: entry.path,
          rowIndex: i + 1,
          rec,
          hay: joined,
          len: Math.max(1, docTokens.length),
          tf,
        });
      }
    }

    if (docs.length === 0) {
      return { ok: true, skillId: skill.id, query: qRaw, domain, matchedFiles, totalScannedRows: 0, results: [], truncated: false };
    }

    // 无查询词时返回前 Top-K 样本行
    if (qTokens.length === 0) {
      const sampled = docs.slice(0, topK).map((d) => ({
        file: d.file,
        rowIndex: d.rowIndex,
        score: 1,
        data: truncateCellValues(d.rec),
      }));
      return {
        ok: true,
        skillId: skill.id,
        query: qRaw,
        domain,
        matchedFiles,
        totalScannedRows: docs.length,
        results: sampled,
        truncated: docs.length > topK,
      };
    }

    // BM25 参数：k1 = 1.5, b = 0.75
    const N = docs.length;
    const avgdl = docs.reduce((acc, d) => acc + d.len, 0) / Math.max(1, N);
    const dfMap = new Map();
    for (const qt of qTokens) {
      let df = 0;
      for (const d of docs) {
        if (d.tf.has(qt) || d.hay.includes(qt)) df += 1;
      }
      dfMap.set(qt, df);
    }

    const k1 = 1.5;
    const b = 0.75;
    const scored = [];
    for (const d of docs) {
      let score = 0;
      for (const qt of qTokens) {
        let freq = d.tf.get(qt) || 0;
        if (freq === 0 && qt.length >= 3 && d.hay.includes(qt)) freq = 0.65;
        if (freq <= 0) continue;
        const df = dfMap.get(qt) || 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        const denom = freq + k1 * (1 - b + b * (d.len / Math.max(1, avgdl)));
        score += idf * ((freq * (k1 + 1)) / Math.max(0.0001, denom));
      }
      // 精确短语加权
      if (qRaw.length >= 3 && d.hay.includes(qRaw.toLowerCase())) {
        score += 3.2;
      }
      if (score > 0) {
        scored.push({ file: d.file, rowIndex: d.rowIndex, score: Number(score.toFixed(3)), rec: d.rec });
      }
    }

    scored.sort((a, bItem) => bItem.score - a.score);
    const results = [];
    let totalChars = 0;
    let truncated = scored.length > topK;
    for (const item of scored.slice(0, topK)) {
      const compact = truncateCellValues(item.rec);
      const estChars = JSON.stringify(compact).length;
      if (results.length > 0 && totalChars + estChars > MAX_RESPONSE_CHARS) {
        truncated = true;
        break;
      }
      totalChars += estChars;
      results.push({
        file: item.file,
        rowIndex: item.rowIndex,
        score: item.score,
        data: compact,
      });
    }

    return {
      ok: true,
      skillId: skill.id,
      query: qRaw,
      domain,
      matchedFiles,
      totalScannedRows: docs.length,
      results,
      truncated,
    };
  }

  /**
   * 安全的参考文档分段读取器（支持 SKILL.md 与 references/ 下 .md/.txt）。
   */
  function readSkillReference(skillId, relPath = 'SKILL.md', options = {}) {
    const skill = skillsMap.get(String(skillId || '').trim());
    if (!skill) {
      return { ok: false, errorCode: 'SKILL_NOT_FOUND', error: `未找到技能包：${String(skillId || '')}` };
    }
    const cleanRel = normalizePosixRel(relPath || 'SKILL.md');
    const isSkillMd = cleanRel.toLowerCase() === 'skill.md';
    const allowedRefs = new Set((skill.resources?.referenceFiles || []).map((p) => p.toLowerCase()));
    if (!isSkillMd && !allowedRefs.has(cleanRel.toLowerCase())) {
      return { ok: false, errorCode: 'REF_PATH_DENIED', error: `不允许读取非白名单参考路径：${cleanRel}` };
    }
    const absPath = resolveInsideRoot(skill.rootDir, cleanRel);
    if (!absPath) {
      return { ok: false, errorCode: 'REF_NOT_FOUND', error: `未找到参考文档或路径越界：${cleanRel}` };
    }
    let stat;
    try { stat = fs.statSync(absPath); } catch { return { ok: false, error: '无法读取文件状态' }; }
    if (stat.size > MAX_REF_FILE_BYTES) {
      return { ok: false, error: '参考文档超出 2MB 安全读取上限' };
    }

    const fullText = fs.readFileSync(absPath, 'utf8');
    const query = String(options.query || '').trim();
    const maxChars = Math.max(400, Math.min(12000, Number(options.limit || options.maxChars) || 4000));
    const offset = Math.max(0, Number(options.offset) || 0);

    if (query) {
      const qTokens = tokenizeQueryText(query, { expandHints: true });
      const blocks = fullText.split(/\n(?=#{1,3}\s|\r?\n)/);
      const ranked = blocks
        .map((blk, idx) => {
          const lower = blk.toLowerCase();
          let score = 0;
          for (const qt of qTokens) {
            if (lower.includes(qt)) score += 1;
          }
          if (lower.includes(query.toLowerCase())) score += 3;
          return { blk: blk.trim(), idx, score };
        })
        .filter((x) => x.score > 0 && x.blk)
        .sort((a, bItem) => bItem.score - a.score || a.idx - b.idx);

      let out = '';
      for (const item of ranked) {
        if (out && out.length + item.blk.length + 2 > maxChars) break;
        out += `${out ? '\n\n' : ''}${item.blk}`;
      }
      return {
        ok: true,
        skillId: skill.id,
        path: cleanRel,
        query,
        content: out.slice(0, maxChars),
        totalChars: fullText.length,
        offset: 0,
        hasMore: out.length > maxChars,
      };
    }

    const slice = fullText.slice(offset, offset + maxChars);
    return {
      ok: true,
      skillId: skill.id,
      path: cleanRel,
      content: slice,
      totalChars: fullText.length,
      offset,
      hasMore: offset + slice.length < fullText.length,
    };
  }

  /**
   * 显式授权受控子进程脚本执行器（独立于 extension-host VM 沙盒之外）。
   * - 强制要求 authorized === true；
   * - 强制校验脚本位于该技能 scripts/ 白名单索引内且防路径穿越；
   * - 使用 execFile 参数数组（绝不开启 shell: true）；
   * - 固定 cwd 为 skill.rootDir，限制超时、输出上限与环境变量白名单。
   */
  async function runSkillScript(skillId, relScriptPath, args = [], options = {}) {
    if (options?.authorized !== true) {
      return {
        ok: false,
        errorCode: 'SCRIPT_AUTH_REQUIRED',
        error: '运行技能脚本需要用户显式授权（authorized: true）。当前已拦截未授权执行。',
      };
    }
    const skill = skillsMap.get(String(skillId || '').trim());
    if (!skill) {
      return { ok: false, errorCode: 'SKILL_NOT_FOUND', error: `未找到技能包：${String(skillId || '')}` };
    }
    const cleanRel = normalizePosixRel(relScriptPath);
    const allowedScripts = new Set((skill.resources?.scriptFiles || []).map((p) => p.toLowerCase()));
    if (!cleanRel || !allowedScripts.has(cleanRel.toLowerCase())) {
      return { ok: false, errorCode: 'SCRIPT_PATH_DENIED', error: `脚本不在技能包受信任白名单内：${cleanRel}` };
    }
    const absScript = resolveInsideRoot(skill.rootDir, cleanRel);
    if (!absScript) {
      return { ok: false, errorCode: 'SCRIPT_NOT_FOUND', error: `脚本不存在或路径越界：${cleanRel}` };
    }

    const safeArgs = (Array.isArray(args) ? args : []).map((a) => String(a ?? '')).slice(0, 24);
    const timeoutMs = Math.max(1000, Math.min(30000, Number(options.timeoutMs) || 15000));
    const maxBuffer = Math.max(16 * 1024, Math.min(1024 * 1024, Number(options.maxBuffer) || 512 * 1024));
    const ext = path.extname(absScript).toLowerCase();
    const env = buildSanitizedEnv();

    const execOnce = (cmd, argv, extraEnv = {}) => new Promise((resolve) => {
      execFile(
        cmd,
        argv,
        {
          cwd: skill.rootDir,
          timeout: timeoutMs,
          maxBuffer,
          shell: false,
          windowsHide: true,
          env: { ...env, ...extraEnv },
        },
        (err, stdout, stderr) => {
          resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') });
        },
      );
    });

    if (ext === '.py') {
      const candidates = detectPythonCandidates();
      let lastRes = null;
      for (const cand of candidates) {
        const res = await execOnce(cand.cmd, [...cand.prefix, absScript, ...safeArgs]);
        if (res.err && (res.err.code === 'ENOENT' || /not found/i.test(String(res.err.message || '')))) {
          lastRes = res;
          continue;
        }
        const ok = !res.err;
        return {
          ok,
          skillId: skill.id,
          script: cleanRel,
          runner: cand.cmd,
          exitCode: res.err ? (typeof res.err.code === 'number' ? res.err.code : 1) : 0,
          stdout: res.stdout.slice(0, MAX_RESPONSE_CHARS),
          stderr: res.stderr.slice(0, 2000),
          truncated: res.stdout.length > MAX_RESPONSE_CHARS,
          ...(ok ? {} : { error: res.stderr.trim() || String(res.err?.message || '脚本执行失败') }),
        };
      }
      return {
        ok: false,
        errorCode: 'PYTHON_UNAVAILABLE',
        error: `未检测到可用 Python 解释器：${String(lastRes?.err?.message || 'ENOENT')}`,
      };
    }

    // Node 脚本：Electron 运行时必须注入 ELECTRON_RUN_AS_NODE=1，避免误拉起新桌面窗口
    const nodeRes = await execOnce(process.execPath, [absScript, ...safeArgs], { ELECTRON_RUN_AS_NODE: '1' });
    const ok = !nodeRes.err;
    return {
      ok,
      skillId: skill.id,
      script: cleanRel,
      runner: 'node',
      exitCode: nodeRes.err ? (typeof nodeRes.err.code === 'number' ? nodeRes.err.code : 1) : 0,
      stdout: nodeRes.stdout.slice(0, MAX_RESPONSE_CHARS),
      stderr: nodeRes.stderr.slice(0, 2000),
      truncated: nodeRes.stdout.length > MAX_RESPONSE_CHARS,
      ...(ok ? {} : { error: nodeRes.stderr.trim() || String(nodeRes.err?.message || '脚本执行失败') }),
    };
  }

  function buildSkillPromptContext(id, userInput = '') {
    const skill = resolveSkill(id);
    if (!skill) {
      throw new Error(`SKILL_NOT_FOUND: ${String(id || '')}`);
    }

    const lines = [
      `# 已激活技能：${skill.title} (${skill.id})`,
      '',
      skill.description ? `> ${skill.description}` : '',
    ];

    if (skill.steps.length > 0) {
      lines.push('', '## 标准步进流程', ...skill.steps.map((step, i) => `${i + 1}. ${step}`));
    }

    if (skill.tools.length > 0) {
      lines.push('', '## 推荐工具', skill.tools.map((t) => `- \`${t}\``).join('\n'));
    }

    const res = skill.resources;
    if (res && (res.counts.data > 0 || res.counts.references > 0 || res.counts.scripts > 0)) {
      lines.push('', '## 复合技能资源索引（严禁整表塞入上下文，请按需调用检索工具）');
      if (res.counts.data > 0) {
        const preview = res.dataFiles.slice(0, 14).join(', ');
        lines.push(`- 数据表 data/（共 ${res.counts.data} 个）：${preview}${res.counts.data > 14 ? ' …' : ''}`);
        lines.push(`  检索方式：调用 \`skill_search_data\`（skillId="${skill.id}", query="关键词", domain="表名"）`);
      }
      if (res.counts.references > 0) {
        const preview = res.referenceFiles.slice(0, 10).join(', ');
        lines.push(`- 参考文档 references/（共 ${res.counts.references} 个）：${preview}${res.counts.references > 10 ? ' …' : ''}`);
        lines.push(`  读取方式：调用 \`skill_read_ref\`（skillId="${skill.id}", path="相对路径", query="关键词"）`);
      }
      if (res.counts.scripts > 0) {
        const preview = res.scriptFiles.slice(0, 8).join(', ');
        lines.push(`- 脚本 scripts/（共 ${res.counts.scripts} 个）：${preview}（需用户显式授权才可执行）`);
      }
    }

    const bodyTrimmed = skill.body.trim();
    const maxBodyChars = 3200;
    const bodyExcerpt = bodyTrimmed.length > maxBodyChars
      ? `${bodyTrimmed.slice(0, maxBodyChars)}\n\n…（正文过长已截断，完整内容请调用 skill_read_ref 读取 path="SKILL.md"）`
      : bodyTrimmed;
    if (bodyExcerpt) {
      lines.push('', '## 技能规范正文', bodyExcerpt);
    }

    const inputText = String(userInput || '').trim();
    if (inputText) {
      lines.push('', '## 当前用户指令', inputText);
    }

    return lines.filter((line) => line !== undefined).join('\n');
  }

  function buildMultiSkillSummary(skillIds = [], promptText = '', { autoMatch = true, limit = 3 } = {}) {
    const selected = [];
    const seen = new Set();
    for (const rawId of Array.isArray(skillIds) ? skillIds : []) {
      const s = resolveSkill(rawId);
      if (s && !seen.has(s.id)) {
        seen.add(s.id);
        selected.push(s);
      }
    }
    if (autoMatch && promptText && selected.length < limit) {
      for (const hit of matchSkillsForPrompt(promptText, { limit })) {
        if (!seen.has(hit.id) && selected.length < limit) {
          seen.add(hit.id);
          selected.push(hit);
        }
      }
    }
    if (selected.length === 0) return { skills: [], promptBlock: '' };

    const blocks = selected.map((sk) => {
      const rc = sk.resources?.counts || { data: 0, references: 0, scripts: 0 };
      const lines = [
        `### ${sk.title} (\`${sk.id}\` · ${sk.source})`,
        sk.description ? sk.description.slice(0, 260) : '',
      ];
      if (rc.data > 0) {
        lines.push(`- 可检索 CSV/JSON 数据（${rc.data} 份）：${sk.resources.dataFiles.slice(0, 12).join('、')}`);
        lines.push(`- 建议先调 \`skill_search_data\`（skillId="${sk.id}"）按关键词查询配色/字体/行业规则/反坑清单。`);
      }
      if (rc.references > 0) {
        lines.push(`- 参考文档（${rc.references} 份）：${sk.resources.referenceFiles.slice(0, 8).join('、')}（用 \`skill_read_ref\` 按需分段读取）。`);
      }
      if (rc.scripts > 0) {
        lines.push(`- 脚本资源（${rc.scripts} 份）：${sk.resources.scriptFiles.slice(0, 6).join('、')}（受控，需用户显式授权）。`);
      }
      return lines.filter(Boolean).join('\n');
    });

    return {
      skills: selected.map(cloneSummary),
      promptBlock: [
        '## 已激活复合型 Skill 技能指引',
        '以下是与本次任务匹配的技能包摘要；数据表较大时请按需调用 `skill_search_data` / `skill_read_ref` 精简查询，并将查到的配色、字体、结构与反坑清单真实落地到作品中：',
        '',
        blocks.join('\n\n'),
      ].join('\n'),
    };
  }

  reload();

  return {
    skillsDir: resolvedBuiltinDir,
    userSkillsDir: resolvedUserDir,
    configPath: resolvedConfigPath,
    reload,
    listSkills,
    listSkillDirs,
    importSkillDir,
    removeSkillDir,
    resolveSkill,
    matchSkillForPrompt,
    matchSkillsForPrompt,
    searchSkillData,
    readSkillReference,
    runSkillScript,
    buildSkillPromptContext,
    buildMultiSkillSummary,
  };
}

module.exports = {
  createSkillRegistry,
  parseFrontmatter,
  parseCsvRows,
  discoverSkillDirs,
  resolveInsideRoot,
};
