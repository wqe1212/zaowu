'use strict';
/**
 * 兼容 W3C Design Tokens Format Module (DTCG 2025.10) 的 Design Tokens 引擎。
 * 100% 浏览器与 Node 同构兼容，零外部依赖，支持与造物扁平 Token 契约双向无损互转。
 */

const { TOKEN_SCHEMA, normalizeTokens } = require('./design-token-contract.cjs');

const DTCG_SCHEMA_VERSION = '2025.10';

const TOKEN_REF_EXACT_RE = /^\{([^{}]+)\}$/;
const TOKEN_REF_GLOBAL_RE = /\{([^{}]+)\}/g;

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const CSS_FUNC_COLOR_RE = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]+\)$/i;
const CSS_NAMED_COLORS = new Set([
  'transparent', 'currentcolor', 'inherit', 'initial', 'unset',
  'black', 'white', 'red', 'green', 'blue', 'yellow', 'cyan', 'magenta',
  'gray', 'grey', 'orange', 'purple', 'pink', 'brown', 'silver', 'gold',
  'navy', 'teal', 'olive', 'maroon', 'lime', 'aqua', 'fuchsia',
]);
const CSS_DIMENSION_RE = /^-?(?:\d+|\d*\.\d+)(?:px|rem|em|%|vw|vh|vmin|vmax|ch|ex|pt|pc|cm|mm|in|q)$/i;
const CSS_DURATION_RE = /^(?:\d+|\d*\.\d+)(?:ms|s)$/i;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isTokenNode(node) {
  return isPlainObject(node) && Object.prototype.hasOwnProperty.call(node, '$value') && node.$value !== undefined;
}

/**
 * 递归收集 DTCG 树中所有带 $value 的叶子节点，继承组级 $type 与 $description。
 */
function collectDtcgNodes(node, prefix, inheritedType, outMap) {
  if (!isPlainObject(node)) return;

  const groupType = typeof node.$type === 'string' && node.$type.trim()
    ? node.$type.trim()
    : inheritedType;

  for (const [key, child] of Object.entries(node)) {
    if (key.startsWith('$')) continue;
    if (!isPlainObject(child)) continue;

    const nextPath = prefix ? `${prefix}.${key}` : key;
    if (isTokenNode(child)) {
      const tokenType = typeof child.$type === 'string' && child.$type.trim()
        ? child.$type.trim()
        : groupType;
      outMap.set(nextPath, {
        path: nextPath,
        rawValue: child.$value,
        type: tokenType || null,
        description: typeof child.$description === 'string' ? child.$description : '',
      });
    } else {
      collectDtcgNodes(child, nextPath, groupType, outMap);
    }
  }
}

/**
 * 递归解析单个值（字符串精确引用、字符串内嵌插值、数组或复合对象），并检测循环/缺失引用。
 */
function resolveAnyValue(rawVal, tokenPath, tokenMap, visiting, resolvedCache) {
  if (typeof rawVal === 'string') {
    const trimmed = rawVal.trim();
    const exactMatch = trimmed.match(TOKEN_REF_EXACT_RE);
    if (exactMatch) {
      const refPath = exactMatch[1].trim();
      const targetRes = resolveSingleToken(refPath, tokenPath, tokenMap, visiting, resolvedCache);
      if (!targetRes.ok) return targetRes;
      return { ok: true, value: targetRes.value };
    }

    if (TOKEN_REF_GLOBAL_RE.test(rawVal)) {
      TOKEN_REF_GLOBAL_RE.lastIndex = 0;
      let match;
      let out = '';
      let lastIdx = 0;
      while ((match = TOKEN_REF_GLOBAL_RE.exec(rawVal)) !== null) {
        out += rawVal.slice(lastIdx, match.index);
        const refPath = match[1].trim();
        const targetRes = resolveSingleToken(refPath, tokenPath, tokenMap, visiting, resolvedCache);
        if (!targetRes.ok) return targetRes;
        out += formatValueForInterpolation(targetRes.value);
        lastIdx = match.index + match[0].length;
      }
      out += rawVal.slice(lastIdx);
      return { ok: true, value: out };
    }
    return { ok: true, value: rawVal };
  }

  if (Array.isArray(rawVal)) {
    const resolvedArr = [];
    for (const item of rawVal) {
      const itemRes = resolveAnyValue(item, tokenPath, tokenMap, visiting, resolvedCache);
      if (!itemRes.ok) return itemRes;
      resolvedArr.push(itemRes.value);
    }
    return { ok: true, value: resolvedArr };
  }

  if (isPlainObject(rawVal)) {
    const resolvedObj = {};
    for (const [k, v] of Object.entries(rawVal)) {
      const fieldRes = resolveAnyValue(v, tokenPath, tokenMap, visiting, resolvedCache);
      if (!fieldRes.ok) return fieldRes;
      resolvedObj[k] = fieldRes.value;
    }
    return { ok: true, value: resolvedObj };
  }

  return { ok: true, value: rawVal };
}

function formatValueForInterpolation(val) {
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return String(val);
  }
  if (isPlainObject(val) && typeof val.hex === 'string') {
    return val.hex;
  }
  return JSON.stringify(val);
}

function resolveSingleToken(targetPath, fromPath, tokenMap, visiting, resolvedCache) {
  if (!tokenMap.has(targetPath)) {
    return {
      ok: false,
      code: 'MISSING_TOKEN_REF',
      errors: [`Missing token reference "{${targetPath}}" referenced by "${fromPath}"`],
    };
  }

  if (visiting.has(targetPath)) {
    const chain = [...visiting, targetPath].join(' -> ');
    return {
      ok: false,
      code: 'CIRCULAR_TOKEN_REF',
      errors: [`Circular token reference detected: ${chain}`],
    };
  }

  if (resolvedCache.has(targetPath)) {
    return { ok: true, value: resolvedCache.get(targetPath).value };
  }

  const node = tokenMap.get(targetPath);
  visiting.add(targetPath);
  const res = resolveAnyValue(node.rawValue, targetPath, tokenMap, visiting, resolvedCache);
  visiting.delete(targetPath);

  if (!res.ok) return res;

  const entry = {
    value: res.value,
    type: node.type,
    description: node.description,
    rawValue: node.rawValue,
  };
  resolvedCache.set(targetPath, entry);
  return { ok: true, value: res.value };
}

/**
 * 解析 W3C DTCG 嵌套令牌树，展开别名引用并检测循环引用与缺失引用。
 */
function resolveDtcgTokens(dtcgTree) {
  if (!isPlainObject(dtcgTree)) {
    return {
      ok: false,
      code: 'INVALID_DTCG_TREE',
      errors: ['DTCG token tree must be a plain object'],
      flat: {},
      resolvedCount: 0,
    };
  }

  const tokenMap = new Map();
  collectDtcgNodes(dtcgTree, '', null, tokenMap);

  const resolvedCache = new Map();
  const visiting = new Set();

  for (const tokenPath of tokenMap.keys()) {
    if (resolvedCache.has(tokenPath)) continue;
    const node = tokenMap.get(tokenPath);
    visiting.add(tokenPath);
    const res = resolveAnyValue(node.rawValue, tokenPath, tokenMap, visiting, resolvedCache);
    visiting.delete(tokenPath);

    if (!res.ok) {
      return {
        ok: false,
        code: res.code,
        errors: res.errors,
        flat: {},
        resolvedCount: 0,
      };
    }

    resolvedCache.set(tokenPath, {
      value: res.value,
      type: node.type,
      description: node.description,
      rawValue: node.rawValue,
    });
  }

  const flat = {};
  for (const [tokenPath, entry] of resolvedCache.entries()) {
    flat[tokenPath] = entry;
  }

  return {
    ok: true,
    flat,
    resolvedCount: resolvedCache.size,
  };
}

function isValidDtcgColor(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return false;
    if (HEX_COLOR_RE.test(trimmed)) return true;
    if (CSS_FUNC_COLOR_RE.test(trimmed)) return true;
    if (CSS_NAMED_COLORS.has(trimmed.toLowerCase())) return true;
    return false;
  }
  if (isPlainObject(value)) {
    if (typeof value.colorSpace === 'string' && Array.isArray(value.components)) {
      return value.components.length >= 3 && value.components.every((c) => typeof c === 'number' && Number.isFinite(c));
    }
    if (typeof value.hex === 'string' && HEX_COLOR_RE.test(value.hex.trim())) {
      return true;
    }
  }
  return false;
}

function isValidDtcgDimension(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '0' || CSS_DIMENSION_RE.test(trimmed);
  }
  if (isPlainObject(value)) {
    return typeof value.value === 'number' && Number.isFinite(value.value) && typeof value.unit === 'string' && value.unit.trim().length > 0;
  }
  return false;
}

function isValidDtcgDuration(value) {
  if (typeof value === 'string') {
    return CSS_DURATION_RE.test(value.trim());
  }
  if (isPlainObject(value)) {
    return typeof value.value === 'number' && Number.isFinite(value.value) && (value.unit === 'ms' || value.unit === 's');
  }
  return false;
}

function isValidDtcgNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string' && value.trim()) {
    return Number.isFinite(Number(value.trim()));
  }
  return false;
}

function isValidDtcgFontFamily(value) {
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) {
    return value.length > 0 && value.every((item) => typeof item === 'string' && item.trim().length > 0);
  }
  return false;
}

/**
 * 校验 W3C DTCG 令牌树的引用完整性与各类型 $value 合法性。
 */
function validateDtcgTokens(dtcgTree) {
  const resolved = resolveDtcgTokens(dtcgTree);
  if (!resolved.ok) {
    return {
      ok: false,
      code: resolved.code,
      errors: resolved.errors,
      resolvedCount: 0,
    };
  }

  const errors = [];
  for (const [tokenPath, entry] of Object.entries(resolved.flat)) {
    const { value, type } = entry;
    if (type === 'color' && !isValidDtcgColor(value)) {
      errors.push(`Invalid color value "${String(value)}" at token "${tokenPath}"`);
    } else if (type === 'dimension' && !isValidDtcgDimension(value)) {
      errors.push(`Invalid dimension value "${String(value)}" at token "${tokenPath}"`);
    } else if (type === 'duration' && !isValidDtcgDuration(value)) {
      errors.push(`Invalid duration value "${String(value)}" at token "${tokenPath}"`);
    } else if (type === 'number' && !isValidDtcgNumber(value)) {
      errors.push(`Invalid number value "${String(value)}" at token "${tokenPath}"`);
    } else if (type === 'fontFamily' && !isValidDtcgFontFamily(value)) {
      errors.push(`Invalid fontFamily value at token "${tokenPath}"`);
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      code: 'INVALID_TOKEN_VALUE',
      errors,
      resolvedCount: resolved.resolvedCount,
    };
  }

  return {
    ok: true,
    code: 'OK',
    errors: [],
    resolvedCount: resolved.resolvedCount,
  };
}

function formatWithUnit(val, unit) {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return `${val}${unit}`;
  }
  const s = String(val ?? '').trim();
  if (!s) return `0${unit}`;
  if (s.endsWith(unit)) return s;
  const num = Number(s);
  if (Number.isFinite(num)) return `${num}${unit}`;
  return s;
}

function parseNumericUnit(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (isPlainObject(val) && typeof val.value === 'number' && Number.isFinite(val.value)) {
    if (val.unit === 's') return val.value * 1000;
    return val.value;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    const sMatch = trimmed.match(/^(-?(?:\d+|\d*\.\d+))s$/i);
    if (sMatch) return Number(sMatch[1]) * 1000;
    const match = trimmed.match(/^(-?(?:\d+|\d*\.\d+))/);
    if (match) return Number(match[1]);
  }
  return undefined;
}

function formatFontFamilyValue(val) {
  if (Array.isArray(val)) {
    return val.map((item) => String(item).trim()).filter(Boolean).join(', ');
  }
  return typeof val === 'string' ? val.trim() : undefined;
}

function formatShadowValue(val) {
  if (typeof val === 'string') return val.trim();
  if (Array.isArray(val)) {
    return val.map((item) => formatShadowValue(item)).filter(Boolean).join(', ');
  }
  if (isPlainObject(val)) {
    const x = formatWithUnit(val.offsetX ?? 0, 'px');
    const y = formatWithUnit(val.offsetY ?? 0, 'px');
    const blur = formatWithUnit(val.blur ?? 0, 'px');
    const spread = val.spread !== undefined ? ` ${formatWithUnit(val.spread, 'px')}` : '';
    const color = val.color || 'rgba(0,0,0,0.1)';
    const inset = val.inset ? 'inset ' : '';
    return `${inset}${x} ${y} ${blur}${spread} ${color}`.trim();
  }
  return undefined;
}

function formatMotionEaseValue(val) {
  if (typeof val === 'string') return val.trim();
  if (Array.isArray(val) && val.length === 4) {
    return `cubic-bezier(${val.join(', ')})`;
  }
  return undefined;
}

/**
 * 将造物既有扁平 Design Tokens 结构转为标准 W3C DTCG 嵌套结构。
 */
function toDtcgTokens(legacyTokens = {}) {
  const src = isPlainObject(legacyTokens) ? legacyTokens : {};
  const dtcg = {};

  const colorSrc = src.colors || src.color;
  if (isPlainObject(colorSrc)) {
    dtcg.color = {};
    for (const [key, val] of Object.entries(colorSrc)) {
      if (val === undefined || val === null) continue;
      const spec = TOKEN_SCHEMA.colors[key];
      const node = { $type: 'color', $value: String(val).trim() };
      if (spec && spec.label) node.$description = spec.label;
      dtcg.color[key] = node;
    }
  }

  const typoSrc = src.typography || src.font;
  if (isPlainObject(typoSrc)) {
    dtcg.typography = {};
    for (const [key, val] of Object.entries(typoSrc)) {
      if (val === undefined || val === null) continue;
      const spec = TOKEN_SCHEMA.typography[key];
      let node;
      if (key === 'fontSans' || key === 'fontDisplay' || key === 'fontMono') {
        node = { $type: 'fontFamily', $value: String(val).trim() };
      } else if (key === 'baseSize') {
        node = { $type: 'dimension', $value: formatWithUnit(val, 'px') };
      } else if (typeof val === 'number' || (spec && spec.type === 'number')) {
        node = { $type: 'number', $value: Number(val) };
      } else {
        node = { $type: 'string', $value: String(val).trim() };
      }
      if (spec && spec.label) node.$description = spec.label;
      dtcg.typography[key] = node;
    }
  }

  if (isPlainObject(src.spacing)) {
    dtcg.spacing = {};
    for (const [key, val] of Object.entries(src.spacing)) {
      if (val === undefined || val === null) continue;
      const spec = TOKEN_SCHEMA.spacing[key];
      let node;
      if (key === 'density') {
        node = { $type: 'number', $value: Number(val) };
      } else if (key === 'unit' || key === 'sectionGap' || key === 'cardPadding') {
        node = { $type: 'dimension', $value: formatWithUnit(val, 'px') };
      } else if (typeof val === 'number') {
        node = { $type: 'dimension', $value: formatWithUnit(val, 'px') };
      } else {
        node = { $type: 'dimension', $value: String(val).trim() };
      }
      if (spec && spec.label) node.$description = spec.label;
      dtcg.spacing[key] = node;
    }
  }

  if (isPlainObject(src.radius)) {
    dtcg.radius = {};
    for (const [key, val] of Object.entries(src.radius)) {
      if (val === undefined || val === null) continue;
      const spec = TOKEN_SCHEMA.radius[key];
      const node = { $type: 'dimension', $value: formatWithUnit(val, 'px') };
      if (spec && spec.label) node.$description = spec.label;
      dtcg.radius[key] = node;
    }
  }

  const shadowSrc = src.shadows || src.shadow;
  if (isPlainObject(shadowSrc)) {
    dtcg.shadow = {};
    for (const [key, val] of Object.entries(shadowSrc)) {
      if (val === undefined || val === null) continue;
      const spec = TOKEN_SCHEMA.shadows[key];
      const node = { $type: 'shadow', $value: String(val).trim() };
      if (spec && spec.label) node.$description = spec.label;
      dtcg.shadow[key] = node;
    }
  }

  if (isPlainObject(src.motion)) {
    dtcg.motion = {};
    for (const [key, val] of Object.entries(src.motion)) {
      if (val === undefined || val === null) continue;
      const spec = TOKEN_SCHEMA.motion[key];
      let node;
      if (/^duration/i.test(key)) {
        node = { $type: 'duration', $value: formatWithUnit(val, 'ms') };
      } else if (/^ease/i.test(key)) {
        node = { $type: 'cubicBezier', $value: String(val).trim() };
      } else if (typeof val === 'number') {
        node = { $type: 'number', $value: val };
      } else {
        node = { $type: 'string', $value: String(val).trim() };
      }
      if (spec && spec.label) node.$description = spec.label;
      dtcg.motion[key] = node;
    }
  }

  const videoSrc = src.videoSpec || src.video;
  if (isPlainObject(videoSrc)) {
    dtcg.videoSpec = {};
    for (const [key, val] of Object.entries(videoSrc)) {
      if (val === undefined || val === null) continue;
      const spec = TOKEN_SCHEMA.videoSpec[key];
      let node;
      if (key === 'safeMarginTopPct' || key === 'safeMarginBottomPct' || key === 'safeMarginSidePct') {
        node = { $type: 'dimension', $value: formatWithUnit(val, '%') };
      } else if (key === 'subtitleSizePx') {
        node = { $type: 'dimension', $value: formatWithUnit(val, 'px') };
      } else if (key === 'subtitleFont') {
        node = { $type: 'fontFamily', $value: String(val).trim() };
      } else if (key === 'subtitleColor' || key === 'subtitleBg') {
        node = { $type: 'color', $value: String(val).trim() };
      } else if (typeof val === 'number' || (spec && spec.type === 'number')) {
        node = { $type: 'number', $value: Number(val) };
      } else {
        node = { $type: 'string', $value: String(val).trim() };
      }
      if (spec && spec.label) node.$description = spec.label;
      dtcg.videoSpec[key] = node;
    }
  }

  return dtcg;
}

/**
 * 解析 W3C DTCG 树并还原为造物既有扁平结构，配合 normalizeTokens 保障无损往返。
 */
function fromDtcgTokens(dtcgTree) {
  const resolved = resolveDtcgTokens(dtcgTree);
  if (!resolved.ok) {
    const err = new Error(resolved.errors.join('; ') || 'Failed to resolve DTCG tokens');
    err.code = resolved.code;
    err.errors = resolved.errors;
    throw err;
  }

  const extracted = {
    colors: {},
    typography: {},
    spacing: {},
    radius: {},
    shadows: {},
    motion: {},
    videoSpec: {},
  };

  for (const [tokenPath, entry] of Object.entries(resolved.flat)) {
    const segments = tokenPath.split('.');
    if (segments.length < 2) continue;

    const root = segments[0];
    const leaf = segments[segments.length - 1];
    const val = entry.value;

    if (root === 'color' || root === 'colors') {
      const targetKey = segments.length === 2 ? segments[1] : (TOKEN_SCHEMA.colors[leaf] ? leaf : null);
      if (targetKey && (segments.length === 2 || extracted.colors[targetKey] === undefined)) {
        const colorStr = isPlainObject(val) && typeof val.hex === 'string' ? val.hex : val;
        if (typeof colorStr === 'string' && colorStr.trim()) {
          extracted.colors[targetKey] = colorStr.trim();
        }
      }
    } else if (root === 'typography' || root === 'font') {
      const targetKey = segments.length === 2 ? segments[1] : (TOKEN_SCHEMA.typography[leaf] ? leaf : null);
      if (targetKey) {
        const spec = TOKEN_SCHEMA.typography[targetKey];
        if (targetKey === 'fontSans' || targetKey === 'fontDisplay' || targetKey === 'fontMono') {
          const fontStr = formatFontFamilyValue(val);
          if (fontStr) extracted.typography[targetKey] = fontStr;
        } else if (spec && spec.type === 'number') {
          const num = parseNumericUnit(val);
          if (num !== undefined) extracted.typography[targetKey] = num;
        } else if (typeof val === 'string' && val.trim()) {
          extracted.typography[targetKey] = val.trim();
        }
      }
    } else if (root === 'spacing') {
      const targetKey = segments.length === 2 ? segments[1] : (TOKEN_SCHEMA.spacing[leaf] ? leaf : null);
      if (targetKey) {
        const num = parseNumericUnit(val);
        if (num !== undefined) extracted.spacing[targetKey] = num;
      }
    } else if (root === 'radius') {
      const targetKey = segments.length === 2 ? segments[1] : (TOKEN_SCHEMA.radius[leaf] ? leaf : null);
      if (targetKey) {
        const num = parseNumericUnit(val);
        if (num !== undefined) extracted.radius[targetKey] = num;
      }
    } else if (root === 'shadow' || root === 'shadows') {
      const targetKey = segments.length === 2 ? segments[1] : (TOKEN_SCHEMA.shadows[leaf] ? leaf : null);
      if (targetKey) {
        const shadowStr = formatShadowValue(val);
        if (shadowStr) extracted.shadows[targetKey] = shadowStr;
      }
    } else if (root === 'motion') {
      const targetKey = segments.length === 2 ? segments[1] : (TOKEN_SCHEMA.motion[leaf] ? leaf : null);
      if (targetKey) {
        const spec = TOKEN_SCHEMA.motion[targetKey];
        if (spec && spec.type === 'number') {
          const num = parseNumericUnit(val);
          if (num !== undefined) extracted.motion[targetKey] = num;
        } else {
          const easeStr = formatMotionEaseValue(val);
          if (easeStr) extracted.motion[targetKey] = easeStr;
        }
      }
    } else if (root === 'videoSpec' || root === 'video') {
      const targetKey = segments.length === 2 ? segments[1] : (TOKEN_SCHEMA.videoSpec[leaf] ? leaf : null);
      if (targetKey) {
        const spec = TOKEN_SCHEMA.videoSpec[targetKey];
        if (spec && spec.type === 'number') {
          const num = parseNumericUnit(val);
          if (num !== undefined) extracted.videoSpec[targetKey] = num;
        } else if (spec && spec.type === 'color') {
          const colorStr = isPlainObject(val) && typeof val.hex === 'string' ? val.hex : val;
          if (typeof colorStr === 'string' && colorStr.trim()) {
            extracted.videoSpec[targetKey] = colorStr.trim();
          }
        } else if (targetKey === 'subtitleFont') {
          const fontStr = formatFontFamilyValue(val);
          if (fontStr) extracted.videoSpec[targetKey] = fontStr;
        } else if (typeof val === 'string' && val.trim()) {
          extracted.videoSpec[targetKey] = val.trim();
        }
      }
    }
  }

  return normalizeTokens(extracted);
}

function toKebabSegment(segment) {
  return String(segment || '')
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[_\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

function formatCssValue(entry) {
  const { value, type } = entry;
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) {
    if (type === 'cubicBezier' && value.length === 4) {
      return `cubic-bezier(${value.join(', ')})`;
    }
    if (type === 'shadow') {
      return formatShadowValue(value) || '';
    }
    return value.map((item) => String(item).trim()).filter(Boolean).join(', ');
  }
  if (isPlainObject(value)) {
    if (type === 'dimension' || (typeof value.value === 'number' && typeof value.unit === 'string')) {
      return `${value.value}${value.unit}`;
    }
    if (type === 'shadow') {
      return formatShadowValue(value) || '';
    }
    if (typeof value.hex === 'string') {
      return value.hex.trim();
    }
    return JSON.stringify(value);
  }
  return String(value);
}

/**
 * 将 W3C DTCG 令牌树解析并序列化为标准 CSS Variables 字符串。
 */
function dtcgToCssVariables(dtcgTree, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const rawPrefix = typeof opts.prefix === 'string' && opts.prefix.trim() ? opts.prefix.trim() : '--zw-dtcg';
  const prefix = rawPrefix.replace(/-+$/, '');
  const selector = typeof opts.selector === 'string' && opts.selector.trim() ? opts.selector.trim() : ':root';

  const resolved = resolveDtcgTokens(dtcgTree);
  if (!resolved.ok) {
    const err = new Error(resolved.errors.join('; ') || 'Failed to resolve DTCG tokens');
    err.code = resolved.code;
    err.errors = resolved.errors;
    throw err;
  }

  const lines = [`${selector} {`];
  for (const [tokenPath, entry] of Object.entries(resolved.flat)) {
    const kebabPath = tokenPath
      .split('.')
      .map(toKebabSegment)
      .filter(Boolean)
      .join('-');
    if (!kebabPath) continue;
    const cssVal = formatCssValue(entry);
    if (!cssVal) continue;
    lines.push(`  ${prefix}-${kebabPath}: ${cssVal};`);
  }
  lines.push('}');
  return lines.join('\n');
}

module.exports = {
  DTCG_SCHEMA_VERSION,
  resolveDtcgTokens,
  validateDtcgTokens,
  toDtcgTokens,
  fromDtcgTokens,
  dtcgToCssVariables,
};
