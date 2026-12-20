'use strict';
/**
 * 品牌设计 Token 证据链反向提取引擎。
 * 支持从：
 * 1. 本地项目目录（CSS/SCSS 自定义属性、Tailwind 配置、JSON Token、DESIGN.md）；
 * 2. 品牌说明书 / HTML / CSS 文本；
 * 3. URL HTML/CSS（带安全边界校验，拦截私网与非 HTTP(S) 协议）；
 * 4. 截图色板数组（[{ hex, ratio, role }] 或 ['#112233', ...]）
 * 反向提取带文件来源、行号、覆盖率、冲突告警与合规分的完整证据链。
 */
const fs = require('fs');
const path = require('path');
const {
  TOKEN_SCHEMA,
  expandHex,
  normalizeTokens,
  validateTokenContrast,
  serializeDesignMarkdown,
  parseDesignMarkdown,
} = require('./design-token-contract.cjs');

const IGNORE_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'release',
  '.next',
  '.nuxt',
  'coverage',
  '.cache',
]);

const SUPPORTED_EXTS = new Set(['.css', '.scss', '.json', '.md', '.js', '.cjs', '.mjs', '.ts']);

const CSS_VAR_SEMANTIC_MAP = [
  { pattern: /^--(?:zw-ds-)?(?:bg|background|canvas|page-bg)$/i, target: 'colors.bg' },
  { pattern: /^--(?:zw-ds-)?(?:surface|card-bg|panel-bg|elevated)$/i, target: 'colors.surface' },
  { pattern: /^--(?:zw-ds-)?(?:surface-2|surface-muted|muted-bg|subtle-bg)$/i, target: 'colors.surfaceMuted' },
  { pattern: /^--(?:zw-ds-)?(?:line|border|divider|hairline)$/i, target: 'colors.border' },
  { pattern: /^--(?:zw-ds-)?(?:text|text-primary|foreground|ink|fg)$/i, target: 'colors.text' },
  { pattern: /^--(?:zw-ds-)?(?:text-2|text-secondary|text-muted|muted-fg)$/i, target: 'colors.textMuted' },
  { pattern: /^--(?:zw-ds-)?(?:text-3|text-tertiary|text-subtle)$/i, target: 'colors.textSubtle' },
  { pattern: /^--(?:zw-ds-)?(?:primary|brand|accent|theme-color)$/i, target: 'colors.primary' },
  { pattern: /^--(?:zw-ds-)?(?:primary-hover|accent-hover|brand-hover)$/i, target: 'colors.primaryHover' },
  { pattern: /^--(?:zw-ds-)?(?:on-primary|text-on-ink|text-inverse)$/i, target: 'colors.onPrimary' },
  { pattern: /^--(?:zw-ds-)?(?:warm|secondary|highlight|accent-2)$/i, target: 'colors.accent' },
  { pattern: /^--(?:zw-ds-)?(?:ok|success|green)$/i, target: 'colors.success' },
  { pattern: /^--(?:zw-ds-)?(?:warn|warning|amber)$/i, target: 'colors.warning' },
  { pattern: /^--(?:zw-ds-)?(?:err|error|danger|red)$/i, target: 'colors.danger' },
  { pattern: /^--(?:zw-ds-)?(?:font-sans|zw-font|font-family)$/i, target: 'typography.fontSans' },
  { pattern: /^--(?:zw-ds-)?(?:font-display|font-serif|zw-font-serif)$/i, target: 'typography.fontDisplay' },
  { pattern: /^--(?:zw-ds-)?(?:font-mono|zw-font-mono)$/i, target: 'typography.fontMono' },
  { pattern: /^--(?:zw-ds-)?(?:r-sm|radius-sm)$/i, target: 'radius.sm' },
  { pattern: /^--(?:zw-ds-)?(?:r-md|radius-md|radius)$/i, target: 'radius.md' },
  { pattern: /^--(?:zw-ds-)?(?:r-lg|radius-lg)$/i, target: 'radius.lg' },
  { pattern: /^--(?:zw-ds-)?(?:r-xl|radius-xl)$/i, target: 'radius.xl' },
  { pattern: /^--(?:zw-ds-)?(?:shadow-sm)$/i, target: 'shadows.sm' },
  { pattern: /^--(?:zw-ds-)?(?:shadow-md|shadow)$/i, target: 'shadows.md' },
  { pattern: /^--(?:zw-ds-)?(?:shadow-lg)$/i, target: 'shadows.lg' },
];

function mapSemanticKey(rawKey) {
  const k = String(rawKey || '').trim();
  for (const rule of CSS_VAR_SEMANTIC_MAP) {
    if (rule.pattern.test(k)) return rule.target;
  }
  const low = k.toLowerCase();
  if (low.includes('primary') || low.includes('brand')) return 'colors.primary';
  if (low.includes('accent') || low.includes('secondary')) return 'colors.accent';
  if (low.includes('surface') || low.includes('card')) return 'colors.surface';
  if (low.includes('background') || low.endsWith('-bg') || low === 'bg') return 'colors.bg';
  if (low.includes('border') || low.includes('line') || low.includes('hairline')) return 'colors.border';
  if (low.includes('success') || low.endsWith('-ok')) return 'colors.success';
  if (low.includes('warn')) return 'colors.warning';
  if (low.includes('danger') || low.includes('error') || low.endsWith('-err')) return 'colors.danger';
  if (low.includes('font-mono')) return 'typography.fontMono';
  if (low.includes('font-serif') || low.includes('font-display')) return 'typography.fontDisplay';
  if (low.includes('font-sans') || low === 'font') return 'typography.fontSans';
  return '';
}

function rgbToHex(r, g, b) {
  const clamp = (n) => Math.max(0, Math.min(255, Math.round(Number(n) || 0)));
  const hex = (n) => clamp(n).toString(16).padStart(2, '0').toUpperCase();
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

function extractColorFromValue(val) {
  const s = String(val || '').trim();
  const hexMatch = s.match(/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/);
  if (hexMatch) return expandHex(hexMatch[0]);
  const rgbMatch = s.match(/rgba?\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbMatch) return rgbToHex(rgbMatch[1], rgbMatch[2], rgbMatch[3]);
  return '';
}

function extractPxNumber(val) {
  const m = String(val || '').match(/(-?\d+(?:\.\d+)?)\s*px/i);
  if (!m) return null;
  const num = Number(m[1]);
  return Number.isFinite(num) ? num : null;
}

function relativeLuminanceSimple(hex) {
  const norm = expandHex(hex);
  if (!norm) return 0.5;
  const n = parseInt(norm.slice(1, 7), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function saturationSimple(hex) {
  const norm = expandHex(hex);
  if (!norm) return 0;
  const n = parseInt(norm.slice(1, 7), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return 0;
  const l = (max + min) / 2;
  return l > 0.5 ? (max - min) / (2 - max - min) : (max - min) / (max + min);
}

function extractTokensFromCssText(text, sourceFile = 'inline.css') {
  const evidences = [];
  const lines = String(text || '').split(/\r?\n/);
  const varRe = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;}{]+);/g;

  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i];
    varRe.lastIndex = 0;
    let m;
    while ((m = varRe.exec(lineText)) !== null) {
      const varName = m[1].trim();
      const rawValue = m[2].trim();
      const target = mapSemanticKey(varName);
      if (!target) continue;
      if (target.startsWith('colors.')) {
        const hex = extractColorFromValue(rawValue);
        if (hex) {
          evidences.push({
            tokenKey: target,
            rawKey: varName,
            value: hex,
            category: 'colors',
            sourceFile,
            line: i + 1,
            snippet: lineText.trim().slice(0, 120),
            confidence: 0.92,
          });
        }
      } else if (target.startsWith('radius.')) {
        const px = extractPxNumber(rawValue);
        if (px !== null) {
          evidences.push({
            tokenKey: target,
            rawKey: varName,
            value: px,
            category: 'radius',
            sourceFile,
            line: i + 1,
            snippet: lineText.trim().slice(0, 120),
            confidence: 0.88,
          });
        }
      } else if (target.startsWith('typography.') || target.startsWith('shadows.')) {
        if (!rawValue.startsWith('var(')) {
          evidences.push({
            tokenKey: target,
            rawKey: varName,
            value: rawValue,
            category: target.split('.')[0],
            sourceFile,
            line: i + 1,
            snippet: lineText.trim().slice(0, 120),
            confidence: 0.85,
          });
        }
      }
    }
  }
  return evidences;
}

function extractTokensFromJsonText(text, sourceFile = 'tokens.json') {
  const evidences = [];
  let parsed;
  try {
    parsed = JSON.parse(String(text || ''));
  } catch {
    return evidences;
  }
  const lines = String(text || '').split(/\r?\n/);
  const findLine = (needle) => {
    if (!needle) return 1;
    const idx = lines.findIndex((ln) => ln.includes(needle));
    return idx >= 0 ? idx + 1 : 1;
  };

  const walk = (node, keyPath) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return;
    if (node.$value !== undefined || node.value !== undefined) {
      const val = node.$value !== undefined ? node.$value : node.value;
      const keyName = keyPath[keyPath.length - 1] || '';
      const mapped = mapSemanticKey(keyPath.join('.')) || mapSemanticKey(keyName);
      const hex = extractColorFromValue(String(val));
      if (mapped && mapped.startsWith('colors.') && hex) {
        evidences.push({
          tokenKey: mapped,
          rawKey: keyPath.join('.'),
          value: hex,
          category: 'colors',
          sourceFile,
          line: findLine(keyName),
          snippet: `"${keyName}": ${JSON.stringify(val)}`,
          confidence: 0.94,
        });
      }
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      const nextPath = keyPath.concat(k);
      if (typeof v === 'string') {
        const joined = nextPath.join('.');
        const mapped = mapSemanticKey(joined) || mapSemanticKey(k);
        const fullKey = `${joined}`;
        if (TOKEN_SCHEMA.colors[k] && fullKey.toLowerCase().includes('color')) {
          const hex = extractColorFromValue(v);
          if (hex) {
            evidences.push({
              tokenKey: `colors.${k}`,
              rawKey: joined,
              value: hex,
              category: 'colors',
              sourceFile,
              line: findLine(`"${k}"`),
              snippet: `"${k}": "${v}"`,
              confidence: 0.95,
            });
            continue;
          }
        }
        if (mapped && mapped.startsWith('colors.')) {
          const hex = extractColorFromValue(v);
          if (hex) {
            evidences.push({
              tokenKey: mapped,
              rawKey: joined,
              value: hex,
              category: 'colors',
              sourceFile,
              line: findLine(`"${k}"`),
              snippet: `"${k}": "${v}"`,
              confidence: 0.88,
            });
          }
        } else if (mapped && mapped.startsWith('typography.')) {
          evidences.push({
            tokenKey: mapped,
            rawKey: joined,
            value: v,
            category: 'typography',
            sourceFile,
            line: findLine(`"${k}"`),
            snippet: `"${k}": "${v}"`,
            confidence: 0.86,
          });
        }
      } else if (typeof v === 'number') {
        if (keyPath[keyPath.length - 1] === 'radius' && TOKEN_SCHEMA.radius[k]) {
          evidences.push({
            tokenKey: `radius.${k}`,
            rawKey: nextPath.join('.'),
            value: v,
            category: 'radius',
            sourceFile,
            line: findLine(`"${k}"`),
            snippet: `"${k}": ${v}`,
            confidence: 0.95,
          });
        } else if (keyPath[keyPath.length - 1] === 'spacing' && TOKEN_SCHEMA.spacing[k]) {
          evidences.push({
            tokenKey: `spacing.${k}`,
            rawKey: nextPath.join('.'),
            value: v,
            category: 'spacing',
            sourceFile,
            line: findLine(`"${k}"`),
            snippet: `"${k}": ${v}`,
            confidence: 0.95,
          });
        } else if (keyPath[keyPath.length - 1] === 'typography' && TOKEN_SCHEMA.typography[k]) {
          evidences.push({
            tokenKey: `typography.${k}`,
            rawKey: nextPath.join('.'),
            value: v,
            category: 'typography',
            sourceFile,
            line: findLine(`"${k}"`),
            snippet: `"${k}": ${v}`,
            confidence: 0.95,
          });
        }
      } else if (v && typeof v === 'object') {
        walk(v, nextPath);
      }
    }
  };

  walk(parsed, []);
  return evidences;
}

function extractTokensFromTailwindText(text, sourceFile = 'tailwind.config.js') {
  const evidences = [];
  const lines = String(text || '').split(/\r?\n/);
  const kvColorRe = /['"]?([a-zA-Z][a-zA-Z0-9_-]*)['"]?\s*:\s*['"](#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}))['"]/g;
  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i];
    kvColorRe.lastIndex = 0;
    let m;
    while ((m = kvColorRe.exec(ln)) !== null) {
      const mapped = mapSemanticKey(m[1]);
      if (!mapped || !mapped.startsWith('colors.')) continue;
      evidences.push({
        tokenKey: mapped,
        rawKey: m[1],
        value: expandHex(m[2]),
        category: 'colors',
        sourceFile,
        line: i + 1,
        snippet: ln.trim().slice(0, 120),
        confidence: 0.84,
      });
    }
  }
  return evidences;
}

function extractTokensFromHtmlCss(content, sourceLabel = 'brand-input') {
  const text = String(content || '');
  const evidences = [];
  evidences.push(...extractTokensFromCssText(text, sourceLabel));

  // 同时从自由文本 / HTML style 属性 / 品牌说明书里抓取色值候选
  const colorCount = new Map();
  const hexRe = /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b/g;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i];
    let m;
    while ((m = hexRe.exec(ln)) !== null) {
      const hex = expandHex(m[0]);
      if (!hex) continue;
      const entry = colorCount.get(hex) || { hex, count: 0, line: i + 1, snippet: ln.trim().slice(0, 120) };
      entry.count += 1;
      colorCount.set(hex, entry);
    }
  }

  // 若 CSS 变量证据较少，自动用频次+亮度推理色板角色
  if (evidences.filter((e) => e.category === 'colors').length < 3 && colorCount.size > 0) {
    const paletteEv = extractTokensFromPalette(
      Array.from(colorCount.values()).map((it) => ({ hex: it.hex, ratio: it.count, line: it.line, snippet: it.snippet })),
      sourceLabel,
    );
    evidences.push(...paletteEv);
  }

  // 检查是否内嵌 DESIGN.md
  if (text.includes('zaowu-tokens') || text.includes('colors.primary')) {
    const parsed = parseDesignMarkdown(text);
    for (const [k, v] of Object.entries(parsed.tokens.colors || {})) {
      evidences.push({
        tokenKey: `colors.${k}`,
        rawKey: `DESIGN.md:colors.${k}`,
        value: v,
        category: 'colors',
        sourceFile: sourceLabel,
        line: 1,
        snippet: `colors.${k} = ${v}`,
        confidence: 0.96,
      });
    }
  }

  return buildTokenEvidenceReport(evidences, { sourceLabel });
}

function extractTokensFromPalette(swatches = [], sourceLabel = 'screenshot-palette') {
  const normalized = [];
  for (const item of Array.isArray(swatches) ? swatches : []) {
    if (typeof item === 'string') {
      const hex = expandHex(item);
      if (hex) normalized.push({ hex, ratio: 1, role: '', line: 1, snippet: hex });
    } else if (item && typeof item === 'object') {
      const hex = expandHex(item.hex || item.color || '');
      if (hex) {
        normalized.push({
          hex,
          ratio: Number(item.ratio || item.weight || item.count || 1) || 1,
          role: String(item.role || '').trim(),
          line: Number(item.line) || 1,
          snippet: item.snippet || `${hex} (ratio=${item.ratio || 1})`,
        });
      }
    }
  }

  if (normalized.length === 0) return [];

  const sortedByLum = [...normalized].sort((a, b) => relativeLuminanceSimple(b.hex) - relativeLuminanceSimple(a.hex));
  const sortedBySat = [...normalized].sort((a, b) => saturationSimple(b.hex) - saturationSimple(a.hex));

  const evidences = [];
  const push = (tokenKey, item, confidence = 0.72) => {
    if (!item) return;
    evidences.push({
      tokenKey,
      rawKey: item.role || 'palette-inference',
      value: item.hex,
      category: 'colors',
      sourceFile: sourceLabel,
      line: item.line || 1,
      snippet: item.snippet || item.hex,
      confidence,
    });
  };

  // 先尊重显式 role
  const used = new Set();
  for (const item of normalized) {
    const mapped = item.role ? mapSemanticKey(item.role) : '';
    if (mapped && mapped.startsWith('colors.') && !used.has(mapped)) {
      used.add(mapped);
      push(mapped, item, 0.9);
    }
  }

  if (!used.has('colors.bg')) {
    const bgCandidate = sortedByLum[0];
    push('colors.bg', bgCandidate, 0.74);
  }
  if (!used.has('colors.surface')) {
    const surfaceCandidate = sortedByLum[1] || sortedByLum[0];
    push('colors.surface', surfaceCandidate, 0.68);
  }
  if (!used.has('colors.text')) {
    const textCandidate = sortedByLum[sortedByLum.length - 1];
    push('colors.text', textCandidate, 0.76);
  }
  if (!used.has('colors.primary')) {
    const primaryCandidate = sortedBySat[0];
    push('colors.primary', primaryCandidate, 0.72);
  }
  if (!used.has('colors.accent') && sortedBySat.length > 1) {
    const accentCandidate = sortedBySat.find((c) => c.hex !== (sortedBySat[0] && sortedBySat[0].hex));
    if (accentCandidate) push('colors.accent', accentCandidate, 0.66);
  }

  return evidences;
}

function collectFiles(rootDir, maxFiles = 160) {
  const results = [];
  const stack = [path.resolve(rootDir)];
  while (stack.length > 0 && results.length < maxFiles) {
    const current = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (results.length >= maxFiles) break;
      if (ent.name.startsWith('.') && ent.name !== '.design') continue;
      const full = path.join(current, ent.name);
      if (ent.isDirectory()) {
        if (!IGNORE_DIRS.has(ent.name)) stack.push(full);
      } else {
        const ext = path.extname(ent.name).toLowerCase();
        const isInteresting = SUPPORTED_EXTS.has(ext)
          && (ext === '.css'
            || ext === '.scss'
            || /token|theme|design|tailwind/i.test(ent.name));
        if (isInteresting) results.push(full);
      }
    }
  }
  return results;
}

function extractTokensFromDirectory(dirPath, options = {}) {
  const resolved = path.resolve(String(dirPath || '').trim());
  if (!resolved || !fs.existsSync(resolved)) {
    throw new Error(`目标目录不存在：${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`目标路径不是目录：${resolved}`);
  }

  const files = collectFiles(resolved, options.maxFiles || 160);
  const evidences = [];
  const scannedFiles = [];

  for (const filePath of files) {
    let raw = '';
    try {
      const fStat = fs.statSync(filePath);
      if (fStat.size > 512 * 1024) continue;
      raw = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }
    const rel = path.relative(resolved, filePath).replace(/\\/g, '/');
    const ext = path.extname(filePath).toLowerCase();
    scannedFiles.push(rel);

    if (ext === '.css' || ext === '.scss') {
      evidences.push(...extractTokensFromCssText(raw, rel));
    } else if (ext === '.json') {
      evidences.push(...extractTokensFromJsonText(raw, rel));
    } else if (ext === '.md' && /design/i.test(path.basename(filePath))) {
      const parsed = parseDesignMarkdown(raw);
      for (const [k, v] of Object.entries(parsed.tokens.colors || {})) {
        evidences.push({
          tokenKey: `colors.${k}`,
          rawKey: `DESIGN.md:${k}`,
          value: v,
          category: 'colors',
          sourceFile: rel,
          line: 1,
          snippet: `colors.${k}: ${v}`,
          confidence: 0.96,
        });
      }
    } else if (/tailwind/i.test(path.basename(filePath))) {
      evidences.push(...extractTokensFromTailwindText(raw, rel));
    }
  }

  return buildTokenEvidenceReport(evidences, {
    sourceLabel: path.basename(resolved) || resolved,
    dirPath: resolved,
    scannedFiles,
  });
}

function buildTokenEvidenceReport(evidences = [], options = {}) {
  const byKey = new Map();
  for (const ev of Array.isArray(evidences) ? evidences : []) {
    if (!ev || !ev.tokenKey) continue;
    const list = byKey.get(ev.tokenKey) || [];
    list.push(ev);
    byKey.set(ev.tokenKey, list);
  }

  const resolvedPatch = { colors: {}, typography: {}, spacing: {}, radius: {}, shadows: {} };
  const conflicts = [];

  for (const [tokenKey, list] of byKey.entries()) {
    const sorted = [...list].sort((a, b) => (b.confidence || 0) - (a.confidence || 0));
    const uniqueValues = new Set(sorted.map((it) => String(it.value).toUpperCase()));
    if (uniqueValues.size > 1) {
      conflicts.push({
        tokenKey,
        values: Array.from(new Set(sorted.map((it) => it.value))),
        sources: sorted.slice(0, 5).map((it) => `${it.sourceFile}:${it.line}`),
        severity: tokenKey.startsWith('colors.') ? 'warning' : 'info',
        message: `令牌 ${tokenKey} 在不同文件中存在 ${uniqueValues.size} 个候选值，已优先采纳高置信度来源。`,
      });
    }
    const [section, field] = tokenKey.split('.');
    if (section && field && resolvedPatch[section]) {
      resolvedPatch[section][field] = sorted[0].value;
    }
  }

  const requiredKeys = [];
  for (const [secName, secSpec] of Object.entries(TOKEN_SCHEMA)) {
    if (typeof secSpec !== 'object' || secSpec === null) continue;
    for (const [field, spec] of Object.entries(secSpec)) {
      if (spec && spec.required) requiredKeys.push(`${secName}.${field}`);
    }
  }
  const hitRequired = requiredKeys.filter((k) => byKey.has(k));
  const coveragePct = requiredKeys.length > 0 ? Math.round((hitRequired.length / requiredKeys.length) * 100) : 0;

  const tokens = normalizeTokens(resolvedPatch);
  const contrast = validateTokenContrast(tokens);
  const complianceScore = Math.max(0, Math.min(100, Math.round(contrast.score * 0.6 + coveragePct * 0.4 - Math.min(15, conflicts.length * 3))));

  const designSystem = {
    id: `extracted-${String(options.sourceLabel || 'brand').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').slice(0, 32) || 'brand'}`,
    name: `${options.sourceLabel || '本地项目'} 提取设计系统`,
    category: '证据链提取',
    brandTone: '从既有设计资产与代码库反向提炼的统一品牌规范',
    description: `共扫描 ${(options.scannedFiles || []).length || 1} 份资产，采集 ${evidences.length} 条 Token 证据，必填覆盖率 ${coveragePct}%，合规分 ${complianceScore}。`,
    tokens,
    rules: [
      `本次共提取 ${evidences.length} 条 Token 证据，建议人工核验 ${conflicts.length} 处多值冲突项。`,
      '所有新页面与视频字幕模板应优先复用本文件定义的 CSS 变量令牌。',
      '若对比度低于 4.5:1，请优先微调文本色或主色亮度以符合无障碍阅读标准。',
    ],
  };

  return {
    ok: true,
    sourceLabel: options.sourceLabel || '未知来源',
    dirPath: options.dirPath || '',
    scannedFiles: options.scannedFiles || [],
    evidenceCount: evidences.length,
    evidences: evidences.slice(0, 200),
    coveragePct,
    hitRequiredKeys: hitRequired,
    missingRequiredKeys: requiredKeys.filter((k) => !byKey.has(k)),
    conflicts,
    contrast,
    complianceScore,
    tokens,
    designSystem,
    designMd: serializeDesignMarkdown(designSystem),
  };
}

function isPrivateIpv4(ipv4) {
  const m = String(ipv4 || '').match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b, c, d] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if ([a, b, c, d].some((n) => n < 0 || n > 255)) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isBlockedPrivateUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    return { blocked: true, reason: '无效的 URL 地址' };
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { blocked: true, reason: '仅支持 http/https 协议' };
  }
  const rawHost = parsed.hostname.toLowerCase();
  const host = rawHost.replace(/^\[|\]$/g, '');
  if (
    host === 'localhost'
    || host === 'metadata.google.internal'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.internal')
  ) {
    return { blocked: true, reason: '安全策略拦截内网与回环地址抓取' };
  }
  if (isPrivateIpv4(host)) {
    return { blocked: true, reason: '安全策略拦截私网、链路本地与云元数据地址抓取' };
  }
  // IPv6 特殊与私网段（::、::1、fc00::/7、fe80::/10、::ffff:<ipv4>）
  if (host.includes(':')) {
    if (
      host === '::'
      || host === '::1'
      || /^0{1,4}(?::0{1,4}){0,6}:0{0,3}1$/.test(host)
      || /^f[cd][0-9a-f]{2}:/.test(host)
      || /^fe[89ab][0-9a-f]:/.test(host)
    ) {
      return { blocked: true, reason: '安全策略拦截 IPv6 内网与回环地址抓取' };
    }
    const mappedV4 = host.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
    if (mappedV4 && isPrivateIpv4(mappedV4[1])) {
      return { blocked: true, reason: '安全策略拦截 IPv4 映射私网地址抓取' };
    }
    const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      if (isPrivateIpv4(ipv4)) {
        return { blocked: true, reason: '安全策略拦截 IPv4 映射私网地址抓取' };
      }
    }
  }
  return { blocked: false, url: parsed.toString() };
}

async function extractTokens(payload = {}, options = {}) {
  const mode = String(payload.mode || '').toLowerCase();
  if (mode === 'directory' || (!mode && payload.dirPath)) {
    return extractTokensFromDirectory(payload.dirPath, options);
  }
  if (mode === 'palette' || (!mode && Array.isArray(payload.palette))) {
    const ev = extractTokensFromPalette(payload.palette, payload.sourceLabel || '截图色板');
    return buildTokenEvidenceReport(ev, { sourceLabel: payload.sourceLabel || '截图色板' });
  }
  if (mode === 'url' || (!mode && payload.url)) {
    const check = isBlockedPrivateUrl(payload.url);
    if (check.blocked) throw new Error(check.reason);
    const fetchFn = options.fetchImpl || globalThis.fetch;
    if (typeof fetchFn !== 'function') throw new Error('当前环境不支持远程抓取');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const resp = await fetchFn(check.url, { signal: controller.signal });
      if (!resp.ok) throw new Error(`抓取失败：HTTP ${resp.status}`);
      const html = await resp.text();
      return extractTokensFromHtmlCss(html.slice(0, 512 * 1024), check.url);
    } finally {
      clearTimeout(timer);
    }
  }
  return extractTokensFromHtmlCss(payload.content || payload.html || '', payload.sourceLabel || '品牌文本');
}

module.exports = {
  extractTokens,
  extractTokensFromDirectory,
  extractTokensFromHtmlCss,
  extractTokensFromCssText,
  extractTokensFromJsonText,
  extractTokensFromPalette,
  buildTokenEvidenceReport,
  isBlockedPrivateUrl,
};
