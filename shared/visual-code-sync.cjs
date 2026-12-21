'use strict';
/**
 * 造物结构化设计场景图编译器 & Visual-to-Code Round-Trip Sync 引擎。
 * 100% 浏览器与 Node 同构兼容，零外部依赖，零外链离线编译，
 * 支持 Direct Manipulation、自然语言设计指令与手改明文 HTML/CSS/SVG 的双向无损同步。
 */

const {
  dtcgToCssVariables,
  resolveDtcgTokens,
  toDtcgTokens,
} = require('./dtcg-tokens.cjs');

const SCENE_SCHEMA_VERSION = '1.0';
const DTCG_CSS_PREFIX = '--zw-dtcg';

const TOKEN_REF_EXACT_RE = /^\{([^{}]+)\}$/;
const TOKEN_REF_GLOBAL_RE = /\{([^{}]+)\}/g;

const PX_NUMBER_STYLE_PROPS = new Set([
  'fontSize',
  'borderRadius',
  'borderWidth',
  'padding',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'margin',
  'marginTop',
  'marginRight',
  'marginBottom',
  'marginLeft',
  'gap',
  'letterSpacing',
  'minWidth',
  'maxWidth',
  'minHeight',
  'maxHeight',
]);

const NUMERIC_STYLE_PROPS = new Set([
  'fontSize',
  'borderRadius',
  'borderWidth',
  'fontWeight',
  'opacity',
  'zIndex',
  'letterSpacing',
  'lineHeight',
  'gap',
  'padding',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'margin',
  'marginTop',
  'marginRight',
  'marginBottom',
  'marginLeft',
]);

const LAYOUT_STYLE_PROPS = new Set(['position', 'left', 'top', 'width', 'height']);

const HTML_VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

const DTCG_GROUP_PREFIXES = [
  ['video-spec', 'videoSpec'],
  ['color', 'color'],
  ['colors', 'color'],
  ['typography', 'typography'],
  ['spacing', 'spacing'],
  ['radius', 'radius'],
  ['shadow', 'shadow'],
  ['motion', 'motion'],
];

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function deepClone(value) {
  if (Array.isArray(value)) {
    return value.map((item) => deepClone(item));
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      out[k] = deepClone(v);
    }
    return out;
  }
  return value;
}

function deepFreeze(value) {
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreeze(item);
    }
    return Object.freeze(value);
  }
  if (isPlainObject(value)) {
    for (const propVal of Object.values(value)) {
      deepFreeze(propVal);
    }
    return Object.freeze(value);
  }
  return value;
}

function toFiniteNumber(value, fallback = 0) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const num = Number(value.trim());
    if (Number.isFinite(num)) return num;
  }
  return fallback;
}

function parsePxNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(-?(?:\d+|\d*\.\d+))(?:px)?$/i);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isFinite(num) ? num : null;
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

function toKebabCase(prop) {
  return String(prop || '')
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase();
}

function toCamelCase(prop) {
  return String(prop || '')
    .trim()
    .toLowerCase()
    .replace(/-([a-z0-9])/g, (_, ch) => ch.toUpperCase());
}

function hasDtcgTokenLeaf(node) {
  if (!isPlainObject(node)) return false;
  if (Object.prototype.hasOwnProperty.call(node, '$value') && node.$value !== undefined) {
    return true;
  }
  for (const [k, v] of Object.entries(node)) {
    if (k.startsWith('$')) continue;
    if (isPlainObject(v) && hasDtcgTokenLeaf(v)) return true;
  }
  return false;
}

function normalizeDtcgInput(dtcgTokens) {
  if (!isPlainObject(dtcgTokens)) return {};
  if (Object.keys(dtcgTokens).length === 0) return {};
  if (hasDtcgTokenLeaf(dtcgTokens)) {
    return deepClone(dtcgTokens);
  }
  const looksFlatLegacy = Boolean(
    dtcgTokens.colors ||
    dtcgTokens.typography ||
    dtcgTokens.spacing ||
    dtcgTokens.radius ||
    dtcgTokens.shadows ||
    dtcgTokens.motion ||
    dtcgTokens.videoSpec
  );
  return looksFlatLegacy ? toDtcgTokens(dtcgTokens) : deepClone(dtcgTokens);
}

function normalizeStyleObject(style) {
  if (!isPlainObject(style)) return {};
  const out = {};
  for (const [k, v] of Object.entries(style)) {
    if (v === undefined || v === null) continue;
    out[k] = typeof v === 'object' ? deepClone(v) : v;
  }
  return out;
}

function normalizeNode(rawNode, index = 0) {
  const src = isPlainObject(rawNode) ? rawNode : {};
  const id = typeof src.id === 'string' && src.id.trim()
    ? src.id.trim()
    : `node_${index + 1}`;
  const kind = typeof src.kind === 'string' && src.kind.trim()
    ? src.kind.trim().toLowerCase()
    : 'rect';
  const name = typeof src.name === 'string' && src.name.trim()
    ? src.name.trim()
    : id;

  return {
    id,
    kind,
    name,
    x: toFiniteNumber(src.x, 0),
    y: toFiniteNumber(src.y, 0),
    width: toFiniteNumber(src.width, 0),
    height: toFiniteNumber(src.height, 0),
    text: src.text !== undefined && src.text !== null ? String(src.text) : '',
    svgContent: src.svgContent !== undefined && src.svgContent !== null ? String(src.svgContent) : '',
    style: normalizeStyleObject(src.style),
  };
}

/**
 * 创建规范化不可变设计场景图。
 */
function createDesignScene({
  id = 'scene_untitled',
  title = '',
  width = 960,
  height = 540,
  dtcgTokens = {},
  nodes = [],
} = {}) {
  const safeId = typeof id === 'string' && id.trim() ? id.trim() : 'scene_untitled';
  const safeTitle = title !== undefined && title !== null ? String(title) : '';
  const safeWidth = toFiniteNumber(width, 960);
  const safeHeight = toFiniteNumber(height, 540);
  const normalizedTokens = normalizeDtcgInput(dtcgTokens);
  const normalizedNodes = Array.isArray(nodes)
    ? nodes.map((node, idx) => normalizeNode(node, idx))
    : [];

  return deepFreeze({
    schemaVersion: SCENE_SCHEMA_VERSION,
    id: safeId,
    title: safeTitle,
    width: safeWidth,
    height: safeHeight,
    dtcgTokens: normalizedTokens,
    nodes: normalizedNodes,
  });
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(text) {
  return escapeHtml(text);
}

function unescapeHtml(text) {
  return String(text ?? '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&gt;/gi, '>')
    .replace(/&lt;/gi, '<')
    .replace(/&amp;/gi, '&');
}

function tokenPathToCssVarName(tokenPath, prefix = DTCG_CSS_PREFIX) {
  const cleanPrefix = String(prefix || DTCG_CSS_PREFIX).replace(/-+$/, '');
  const kebabPath = String(tokenPath || '')
    .split('.')
    .map(toKebabSegment)
    .filter(Boolean)
    .join('-');
  return kebabPath ? `${cleanPrefix}-${kebabPath}` : '';
}

function compileTokenReferences(rawValue, prefix = DTCG_CSS_PREFIX) {
  const str = String(rawValue ?? '');
  if (!str.includes('{')) return str;
  const trimmed = str.trim();
  const exact = trimmed.match(TOKEN_REF_EXACT_RE);
  if (exact) {
    const varName = tokenPathToCssVarName(exact[1], prefix);
    return varName ? `var(${varName})` : str;
  }
  TOKEN_REF_GLOBAL_RE.lastIndex = 0;
  return str.replace(TOKEN_REF_GLOBAL_RE, (full, pathExpr) => {
    const varName = tokenPathToCssVarName(pathExpr, prefix);
    return varName ? `var(${varName})` : full;
  });
}

function buildCssVarReverseMap(dtcgTokens, prefix = DTCG_CSS_PREFIX) {
  const reverseMap = new Map();
  if (!isPlainObject(dtcgTokens) || Object.keys(dtcgTokens).length === 0) {
    return reverseMap;
  }
  const resolved = resolveDtcgTokens(dtcgTokens);
  if (!resolved.ok) return reverseMap;

  for (const tokenPath of Object.keys(resolved.flat)) {
    const varName = tokenPathToCssVarName(tokenPath, prefix);
    if (varName) {
      reverseMap.set(varName.toLowerCase(), tokenPath);
    }
  }
  return reverseMap;
}

function inferTokenPathFromVarName(varName, prefix = DTCG_CSS_PREFIX) {
  const cleanPrefix = String(prefix || DTCG_CSS_PREFIX).replace(/-+$/, '').toLowerCase();
  const lower = String(varName || '').trim().toLowerCase();
  if (!lower.startsWith(`${cleanPrefix}-`)) return '';
  const body = lower.slice(cleanPrefix.length + 1);
  if (!body) return '';

  for (const [kebabGroup, camelGroup] of DTCG_GROUP_PREFIXES) {
    if (body.startsWith(`${kebabGroup}-`)) {
      const rest = body.slice(kebabGroup.length + 1);
      if (rest) {
        return `${camelGroup}.${toCamelCase(rest)}`;
      }
    }
  }
  const firstDash = body.indexOf('-');
  if (firstDash > 0 && firstDash < body.length - 1) {
    return `${body.slice(0, firstDash)}.${toCamelCase(body.slice(firstDash + 1))}`;
  }
  return body;
}

function restoreTokenReferences(cssValue, reverseMap, prefix = DTCG_CSS_PREFIX) {
  const str = String(cssValue ?? '').trim();
  if (!str) return '';
  const varRe = /var\(\s*(--[a-z0-9-]+)\s*(?:,\s*[^)]+)?\)/gi;
  return str.replace(varRe, (full, varName) => {
    const lowerVar = varName.toLowerCase();
    if (reverseMap && reverseMap.has(lowerVar)) {
      return `{${reverseMap.get(lowerVar)}}`;
    }
    const inferred = inferTokenPathFromVarName(lowerVar, prefix);
    return inferred ? `{${inferred}}` : full;
  });
}

function serializeNodeStyle(node) {
  const parts = [
    'position:absolute',
    `left:${toFiniteNumber(node.x, 0)}px`,
    `top:${toFiniteNumber(node.y, 0)}px`,
    `width:${toFiniteNumber(node.width, 0)}px`,
    `height:${toFiniteNumber(node.height, 0)}px`,
  ];

  const style = isPlainObject(node.style) ? node.style : {};
  for (const [key, rawVal] of Object.entries(style)) {
    if (LAYOUT_STYLE_PROPS.has(key)) continue;
    if (rawVal === undefined || rawVal === null || rawVal === '') continue;

    const cssProp = toKebabCase(key);
    if (!cssProp) continue;

    let cssVal;
    if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
      cssVal = PX_NUMBER_STYLE_PROPS.has(key) ? `${rawVal}px` : String(rawVal);
    } else {
      cssVal = compileTokenReferences(String(rawVal));
    }

    if (cssVal !== '') {
      parts.push(`${cssProp}:${cssVal}`);
    }
  }

  return parts.join(';');
}

function renderNodeHtml(node, frameMode) {
  const idAttr = escapeAttr(node.id);
  const frameClass = frameMode ? ` class="${idAttr}"` : '';
  const kindAttr = escapeAttr(node.kind);
  const nameAttr = node.name && node.name !== node.id ? ` data-zw-name="${escapeAttr(node.name)}"` : '';
  const styleAttr = escapeAttr(serializeNodeStyle(node));

  if (node.kind === 'svg') {
    const vbWidth = Math.max(1, toFiniteNumber(node.width, 100));
    const vbHeight = Math.max(1, toFiniteNumber(node.height, 100));
    return `<svg data-zw-node="${idAttr}"${frameClass} data-zw-kind="svg"${nameAttr} viewBox="0 0 ${vbWidth} ${vbHeight}" style="${styleAttr}">${node.svgContent || ''}</svg>`;
  }

  if (node.kind === 'button') {
    return `<button type="button" data-zw-node="${idAttr}"${frameClass} data-zw-kind="button"${nameAttr} style="${styleAttr}">${escapeHtml(node.text)}</button>`;
  }

  const tagKind = kindAttr || 'rect';
  return `<div data-zw-node="${idAttr}"${frameClass} data-zw-kind="${tagKind}"${nameAttr} style="${styleAttr}">${escapeHtml(node.text)}</div>`;
}

/**
 * 将结构化设计场景图编译为 100% 离线、零外部依赖的明文 HTML/CSS/SVG 单文件代码。
 */
function compileSceneToCode(scene, options = {}) {
  const normalizedScene = createDesignScene(isPlainObject(scene) ? scene : {});
  const opts = isPlainObject(options) ? options : {};
  const effectiveTokens = normalizeDtcgInput(
    opts.dtcgTokens !== undefined ? opts.dtcgTokens : normalizedScene.dtcgTokens
  );

  const dtcgCss = dtcgToCssVariables(effectiveTokens, {
    prefix: DTCG_CSS_PREFIX,
    selector: ':root',
  });

  const indentedDtcgCss = dtcgCss
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n');

  const nodesHtml = normalizedScene.nodes
    .map((node) => `    ${renderNodeHtml(node, opts.frameMode)}`)
    .join('\n');

  const astPayload = {
    schemaVersion: normalizedScene.schemaVersion,
    id: normalizedScene.id,
    title: normalizedScene.title,
    width: normalizedScene.width,
    height: normalizedScene.height,
    dtcgTokens: effectiveTokens,
    nodes: normalizedScene.nodes,
  };

  const safeJson = JSON.stringify(astPayload)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e');

  return [
    '<!DOCTYPE html>',
    '<html lang="zh-CN">',
    '<head>',
    '  <meta charset="UTF-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `  <title>${escapeHtml(normalizedScene.title || normalizedScene.id)}</title>`,
    '  <style>',
    indentedDtcgCss,
    '    * { box-sizing: border-box; }',
    '    body {',
    '      margin: 0;',
    opts.frameMode ? '      padding: 0;' : '      padding: 24px;',
    '      min-height: 100vh;',
    '      display: flex;',
    '      align-items: center;',
    '      justify-content: center;',
    '      background: #ecece8;',
    '      font-family: var(--zw-dtcg-typography-font-sans, "Inter", "PingFang SC", "Microsoft YaHei", sans-serif);',
    '    }',
    '    .zw-scene-canvas {',
    '      position: relative;',
    '      overflow: hidden;',
    '      background: var(--zw-dtcg-color-bg, #ffffff);',
    '      color: var(--zw-dtcg-color-text, #18181b);',
    '      box-shadow: 0 12px 36px rgba(0, 0, 0, 0.08);',
    '    }',
    '    [data-zw-kind="button"] {',
    '      border: none;',
    '      cursor: pointer;',
    '      display: inline-flex;',
    '      align-items: center;',
    '      justify-content: center;',
    '      font-family: inherit;',
    '    }',
    '    [data-zw-kind="text"] {',
    '      line-height: 1.25;',
    '      word-break: break-word;',
    '    }',
    '  </style>',
    '</head>',
    '<body>',
    `  <main class="zw-scene-canvas" data-zw-scene="${escapeAttr(normalizedScene.id)}" data-zw-scene-width="${normalizedScene.width}" data-zw-scene-height="${normalizedScene.height}" style="width:${normalizedScene.width}px;height:${normalizedScene.height}px">`,
    nodesHtml,
    '  </main>',
    `  <script type="application/json" id="zw-scene-ast">${safeJson}</script>`,
    '</body>',
    '</html>',
  ].join('\n');
}

function parseAttributes(attrString) {
  const attrs = {};
  const str = String(attrString || '');
  let i = 0;
  const len = str.length;

  while (i < len) {
    while (i < len && /[\s/]/.test(str[i])) i += 1;
    if (i >= len) break;

    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(str[i])) i += 1;
    const rawName = str.slice(nameStart, i).toLowerCase();
    if (!rawName) break;

    while (i < len && /\s/.test(str[i])) i += 1;
    let value = '';
    if (i < len && str[i] === '=') {
      i += 1;
      while (i < len && /\s/.test(str[i])) i += 1;
      if (i < len && (str[i] === '"' || str[i] === "'")) {
        const quote = str[i];
        i += 1;
        const valStart = i;
        while (i < len && str[i] !== quote) i += 1;
        value = unescapeHtml(str.slice(valStart, i));
        if (i < len && str[i] === quote) i += 1;
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(str[i])) i += 1;
        value = unescapeHtml(str.slice(valStart, i));
      }
    }
    attrs[rawName] = value;
  }

  return attrs;
}

function findTagEnd(html, startIndex) {
  let i = startIndex;
  const len = html.length;
  let quote = null;
  while (i < len) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
    i += 1;
  }
  return -1;
}

function findMatchingClosingTag(html, searchStart, targetTagLower) {
  let pos = searchStart;
  const len = html.length;
  let depth = 1;

  while (pos < len) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) return { contentEnd: len, nextPos: len };

    if (html.startsWith('<!--', lt)) {
      const commentEnd = html.indexOf('-->', lt + 4);
      pos = commentEnd === -1 ? len : commentEnd + 3;
      continue;
    }

    if (html[lt + 1] === '/') {
      const gt = findTagEnd(html, lt + 2);
      if (gt === -1) return { contentEnd: len, nextPos: len };
      const closeName = html.slice(lt + 2, gt).trim().toLowerCase();
      if (closeName === targetTagLower) {
        depth -= 1;
        if (depth === 0) {
          return { contentEnd: lt, nextPos: gt + 1 };
        }
      }
      pos = gt + 1;
      continue;
    }

    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const gt = findTagEnd(html, lt + 2);
      pos = gt === -1 ? len : gt + 1;
      continue;
    }

    const gt = findTagEnd(html, lt + 1);
    if (gt === -1) return { contentEnd: len, nextPos: len };

    const rawTagBody = html.slice(lt + 1, gt);
    const nameMatch = rawTagBody.match(/^([a-zA-Z][a-zA-Z0-9:-]*)/);
    if (nameMatch) {
      const tagLower = nameMatch[1].toLowerCase();
      const selfClosing = rawTagBody.trimEnd().endsWith('/') || HTML_VOID_TAGS.has(tagLower);
      if (!selfClosing && tagLower === targetTagLower) {
        depth += 1;
      }
    }
    pos = gt + 1;
  }

  return { contentEnd: len, nextPos: len };
}

function extractZwNodesFromHtml(html) {
  const found = [];
  const len = html.length;
  let pos = 0;

  while (pos < len) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) break;

    if (html.startsWith('<!--', lt)) {
      const commentEnd = html.indexOf('-->', lt + 4);
      pos = commentEnd === -1 ? len : commentEnd + 3;
      continue;
    }

    if (html[lt + 1] === '!' || html[lt + 1] === '?' || html[lt + 1] === '/') {
      const gt = findTagEnd(html, lt + 2);
      pos = gt === -1 ? len : gt + 1;
      continue;
    }

    const gt = findTagEnd(html, lt + 1);
    if (gt === -1) break;

    const rawTagBody = html.slice(lt + 1, gt);
    const nameMatch = rawTagBody.match(/^([a-zA-Z][a-zA-Z0-9:-]*)([\s\S]*)$/);
    if (!nameMatch) {
      pos = gt + 1;
      continue;
    }

    const tagName = nameMatch[1].toLowerCase();
    const trimmedAttrPart = nameMatch[2];
    const selfClosing = rawTagBody.trimEnd().endsWith('/') || HTML_VOID_TAGS.has(tagName);

    if (tagName === 'script' || tagName === 'style') {
      if (selfClosing) {
        pos = gt + 1;
      } else {
        const closeMatch = html.slice(gt + 1).match(new RegExp(`<\\/${tagName}\\s*>`, 'i'));
        pos = closeMatch ? gt + 1 + closeMatch.index + closeMatch[0].length : len;
      }
      continue;
    }

    const attrs = parseAttributes(
      selfClosing ? trimmedAttrPart.replace(/\/\s*$/, '') : trimmedAttrPart
    );

    if (Object.prototype.hasOwnProperty.call(attrs, 'data-zw-node') && attrs['data-zw-node'].trim()) {
      if (selfClosing) {
        found.push({ tagName, attrs, innerHTML: '' });
        pos = gt + 1;
      } else {
        const { contentEnd, nextPos } = findMatchingClosingTag(html, gt + 1, tagName);
        found.push({
          tagName,
          attrs,
          innerHTML: html.slice(gt + 1, contentEnd),
        });
        pos = nextPos;
      }
      continue;
    }

    pos = gt + 1;
  }

  return found;
}

function parseInlineStyle(styleStr) {
  const map = new Map();
  const str = String(styleStr || '');
  let start = 0;
  let quote = null;
  let parenDepth = 0;

  const pushDecl = (rawDecl) => {
    const decl = rawDecl.trim();
    if (!decl) return;
    const colonIdx = decl.indexOf(':');
    if (colonIdx <= 0) return;
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    const val = decl.slice(colonIdx + 1).trim();
    if (prop) map.set(prop, val);
  };

  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1;
    } else if (ch === ';' && parenDepth === 0) {
      pushDecl(str.slice(start, i));
      start = i + 1;
    }
  }
  pushDecl(str.slice(start));
  return map;
}

function parseDtcgCssVariablesFromStyle(html) {
  const dtcg = {};
  const styleBlocks = html.match(/<style\b[^>]*>([\s\S]*?)<\/style>/gi) || [];
  const varRe = /--zw-dtcg-([a-z0-9-]+)\s*:\s*([^;}\n]+)\s*;/gi;

  for (const block of styleBlocks) {
    varRe.lastIndex = 0;
    let m;
    while ((m = varRe.exec(block)) !== null) {
      const tokenPath = inferTokenPathFromVarName(`${DTCG_CSS_PREFIX}-${m[1]}`, DTCG_CSS_PREFIX);
      const rawVal = m[2].trim();
      const segments = tokenPath.split('.');
      if (segments.length < 2) continue;
      const [group, ...rest] = segments;
      const key = rest.join('.');
      if (!dtcg[group]) dtcg[group] = {};
      const type = group === 'color'
        ? 'color'
        : (group === 'radius' || group === 'spacing' ? 'dimension' : 'string');
      dtcg[group][key] = { $type: type, $value: rawVal };
    }
  }
  return dtcg;
}

function extractEmbeddedAst(html) {
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = scriptRe.exec(html)) !== null) {
    const attrs = parseAttributes(match[1]);
    if (attrs.id === 'zw-scene-ast') {
      try {
        const parsed = JSON.parse(match[2].trim());
        if (isPlainObject(parsed)) return parsed;
      } catch (_) {
        return null;
      }
    }
  }
  return null;
}

function extractSceneCanvasMetadata(html, astMeta) {
  let id = astMeta && typeof astMeta.id === 'string' ? astMeta.id : 'scene_parsed';
  let title = astMeta && typeof astMeta.title === 'string' ? astMeta.title : '';
  let width = astMeta && Number.isFinite(Number(astMeta.width)) ? Number(astMeta.width) : 960;
  let height = astMeta && Number.isFinite(Number(astMeta.height)) ? Number(astMeta.height) : 540;

  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch) {
    const htmlTitle = unescapeHtml(titleMatch[1]).trim();
    if (htmlTitle) title = htmlTitle;
  }

  const tagRe = /<([a-zA-Z][a-zA-Z0-9:-]*)\b([^>]*)>/g;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const attrs = parseAttributes(m[2]);
    const hasSceneAttr = Object.prototype.hasOwnProperty.call(attrs, 'data-zw-scene');
    const isCanvasClass = typeof attrs.class === 'string' && attrs.class.split(/\s+/).includes('zw-scene-canvas');
    if (!hasSceneAttr && !isCanvasClass) continue;

    if (attrs['data-zw-scene']) id = attrs['data-zw-scene'].trim();
    const wAttr = parsePxNumber(attrs['data-zw-scene-width']);
    const hAttr = parsePxNumber(attrs['data-zw-scene-height']);
    const styleMap = parseInlineStyle(attrs.style || '');
    const wStyle = parsePxNumber(styleMap.get('width'));
    const hStyle = parsePxNumber(styleMap.get('height'));
    if (wStyle !== null) width = wStyle;
    else if (wAttr !== null) width = wAttr;
    if (hStyle !== null) height = hStyle;
    else if (hAttr !== null) height = hAttr;
    break;
  }

  return { id, title, width, height };
}

function extractPlainTextFromInnerHtml(innerHtml) {
  const raw = String(innerHtml ?? '');
  const withNewlines = raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  const cleaned = withNewlines.replace(/^\s*\r?\n\s*|\s*\r?\n\s*$/g, '');
  return unescapeHtml(cleaned);
}

function parseStyleValue(jsKey, cssRawValue, reverseMap) {
  const restored = restoreTokenReferences(cssRawValue, reverseMap, DTCG_CSS_PREFIX);
  if (restored.includes('{')) {
    return restored;
  }
  if (NUMERIC_STYLE_PROPS.has(jsKey)) {
    const num = parsePxNumber(restored);
    if (num !== null) return num;
  }
  return restored;
}

/**
 * 将编译出（或经手改）的 HTML/CSS/SVG 明文代码反向解析为设计场景图。
 * 强制以实际 HTML DOM 属性、内联样式与元素文本/SVG 为准覆盖内嵌 AST 元数据。
 */
function parseCodeToScene(htmlCode) {
  if (typeof htmlCode !== 'string' || !htmlCode.trim()) {
    return {
      ok: false,
      scene: null,
      errors: ['HTML code is empty or not a string'],
    };
  }

  const astMeta = extractEmbeddedAst(htmlCode);
  const domNodes = extractZwNodesFromHtml(htmlCode);

  if (domNodes.length === 0) {
    return {
      ok: false,
      scene: null,
      errors: ['No scene nodes with data-zw-node attribute found in HTML'],
    };
  }

  const dtcgTokens = astMeta && isPlainObject(astMeta.dtcgTokens)
    ? normalizeDtcgInput(astMeta.dtcgTokens)
    : parseDtcgCssVariablesFromStyle(htmlCode);

  const reverseMap = buildCssVarReverseMap(dtcgTokens, DTCG_CSS_PREFIX);
  const canvasMeta = extractSceneCanvasMetadata(htmlCode, astMeta);

  const astNodeMap = new Map();
  if (astMeta && Array.isArray(astMeta.nodes)) {
    for (const item of astMeta.nodes) {
      if (isPlainObject(item) && typeof item.id === 'string' && item.id.trim()) {
        astNodeMap.set(item.id.trim(), item);
      }
    }
  }

  const mergedNodes = domNodes.map((domNode, index) => {
    const id = domNode.attrs['data-zw-node'].trim();
    const astNode = astNodeMap.get(id) || null;

    let kind = domNode.attrs['data-zw-kind']
      ? domNode.attrs['data-zw-kind'].trim().toLowerCase()
      : '';
    if (!kind) {
      if (domNode.tagName === 'svg') kind = 'svg';
      else if (domNode.tagName === 'button') kind = 'button';
      else if (astNode && astNode.kind) kind = String(astNode.kind).trim().toLowerCase();
      else kind = 'rect';
    }

    const name = domNode.attrs['data-zw-name']
      ? domNode.attrs['data-zw-name'].trim()
      : (astNode && typeof astNode.name === 'string' && astNode.name.trim() ? astNode.name.trim() : id);

    let x = astNode ? toFiniteNumber(astNode.x, 0) : 0;
    let y = astNode ? toFiniteNumber(astNode.y, 0) : 0;
    let width = astNode ? toFiniteNumber(astNode.width, 0) : 0;
    let height = astNode ? toFiniteNumber(astNode.height, 0) : 0;

    const style = astNode ? normalizeStyleObject(astNode.style) : {};
    const domStyleMap = parseInlineStyle(domNode.attrs.style || '');

    for (const [cssProp, cssVal] of domStyleMap.entries()) {
      if (cssProp === 'position') continue;
      if (cssProp === 'left') {
        const px = parsePxNumber(cssVal);
        if (px !== null) x = px;
        continue;
      }
      if (cssProp === 'top') {
        const px = parsePxNumber(cssVal);
        if (px !== null) y = px;
        continue;
      }
      if (cssProp === 'width') {
        const px = parsePxNumber(cssVal);
        if (px !== null) width = px;
        continue;
      }
      if (cssProp === 'height') {
        const px = parsePxNumber(cssVal);
        if (px !== null) height = px;
        continue;
      }

      let jsKey = toCamelCase(cssProp);
      if (cssProp === 'background-color' && Object.prototype.hasOwnProperty.call(style, 'background') && !Object.prototype.hasOwnProperty.call(style, 'backgroundColor')) {
        jsKey = 'background';
      }
      style[jsKey] = parseStyleValue(jsKey, cssVal, reverseMap);
    }

    let text = '';
    let svgContent = '';
    if (kind === 'svg' || domNode.tagName === 'svg') {
      svgContent = domNode.innerHTML.trim();
      text = astNode && typeof astNode.text === 'string' ? astNode.text : '';
    } else {
      text = extractPlainTextFromInnerHtml(domNode.innerHTML);
      svgContent = astNode && typeof astNode.svgContent === 'string' ? astNode.svgContent : '';
    }

    return normalizeNode({
      id,
      kind,
      name,
      x,
      y,
      width,
      height,
      text,
      svgContent,
      style,
    }, index);
  });

  const scene = createDesignScene({
    id: canvasMeta.id,
    title: canvasMeta.title,
    width: canvasMeta.width,
    height: canvasMeta.height,
    dtcgTokens,
    nodes: mergedNodes,
  });

  return {
    ok: true,
    scene,
    errors: [],
  };
}

/**
 * 纯函数不可变更新指定节点的几何属性、文本内容、SVG 内容及样式。
 */
function applyDirectManipulation(scene, { nodeId, patch } = {}) {
  const baseScene = createDesignScene(isPlainObject(scene) ? scene : {});
  const safePatch = isPlainObject(patch) ? patch : null;
  if (!nodeId || !safePatch) return baseScene;

  let changed = false;
  const nextNodes = baseScene.nodes.map((node) => {
    if (node.id !== nodeId) return node;
    changed = true;

    const nextStyle = normalizeStyleObject(node.style);
    if (isPlainObject(safePatch.style)) {
      for (const [k, v] of Object.entries(safePatch.style)) {
        if (v === undefined) continue;
        if (v === null) {
          delete nextStyle[k];
        } else {
          nextStyle[k] = typeof v === 'object' ? deepClone(v) : v;
        }
      }
    }

    return {
      id: node.id,
      kind: safePatch.kind !== undefined && safePatch.kind !== null ? String(safePatch.kind).trim().toLowerCase() : node.kind,
      name: safePatch.name !== undefined && safePatch.name !== null ? String(safePatch.name) : node.name,
      x: safePatch.x !== undefined ? toFiniteNumber(safePatch.x, node.x) : node.x,
      y: safePatch.y !== undefined ? toFiniteNumber(safePatch.y, node.y) : node.y,
      width: safePatch.width !== undefined ? toFiniteNumber(safePatch.width, node.width) : node.width,
      height: safePatch.height !== undefined ? toFiniteNumber(safePatch.height, node.height) : node.height,
      text: safePatch.text !== undefined && safePatch.text !== null ? String(safePatch.text) : node.text,
      svgContent: safePatch.svgContent !== undefined && safePatch.svgContent !== null ? String(safePatch.svgContent) : node.svgContent,
      style: nextStyle,
    };
  });

  if (!changed) return baseScene;

  return createDesignScene({
    id: baseScene.id,
    title: baseScene.title,
    width: baseScene.width,
    height: baseScene.height,
    dtcgTokens: baseScene.dtcgTokens,
    nodes: nextNodes,
  });
}

function getLastMatchIndex(str, re) {
  const globalRe = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  let lastIdx = -1;
  let m;
  while ((m = globalRe.exec(str)) !== null) {
    lastIdx = m.index;
  }
  return lastIdx;
}

/**
 * 解析中英文自然语言设计指令并合并显式 stylePatch/text，通过同一 AST 不可变路径更新场景。
 */
function applyDesignCommand(scene, {
  nodeId,
  instruction = '',
  stylePatch = null,
  text = undefined,
} = {}) {
  if (!isPlainObject(scene) || !Array.isArray(scene.nodes)) {
    return {
      ok: false,
      scene: scene || null,
      appliedPatch: null,
      errors: ['Invalid scene object'],
    };
  }

  const targetNode = scene.nodes.find((n) => n && n.id === nodeId);
  if (!targetNode) {
    return {
      ok: false,
      scene,
      appliedPatch: null,
      errors: [`Node "${String(nodeId || '')}" not found`],
    };
  }

  const cmd = String(instruction || '').trim();
  const currentStyle = isPlainObject(targetNode.style) ? targetNode.style : {};
  const inferredStyle = {};

  if (cmd) {
    // 1) 圆角规则
    if (/胶囊|\bpill\b/i.test(cmd)) {
      const curRadius = parsePxNumber(currentStyle.borderRadius) ?? 0;
      inferredStyle.borderRadius = Math.max(curRadius + 12, 999);
    } else if (/圆角更柔和|大圆角|圆角|rounded/i.test(cmd)) {
      const curRadius = parsePxNumber(currentStyle.borderRadius) ?? 0;
      inferredStyle.borderRadius = Math.max(curRadius + 6, 16);
    } else if (/直角|无圆角|\bsharp\b/i.test(cmd)) {
      inferredStyle.borderRadius = 0;
    }

    // 2) 字号规则
    if (/放大字号|字号更大|更大|大字|加大字体|larger(?:\s*font)?|bigger(?:\s*font)?|increase\s+font/i.test(cmd)) {
      const defaultFs = targetNode.kind === 'button' ? 14 : 16;
      const curFontSize = parsePxNumber(currentStyle.fontSize) ?? defaultFs;
      inferredStyle.fontSize = curFontSize + 4;
    } else if (/缩小字号|字号更小|小字|减小字体|smaller(?:\s*font)?|decrease\s+font/i.test(cmd)) {
      const defaultFs = targetNode.kind === 'button' ? 14 : 16;
      const curFontSize = parsePxNumber(currentStyle.fontSize) ?? defaultFs;
      inferredStyle.fontSize = Math.max(11, curFontSize - 4);
    }

    // 3) 色彩令牌绑定规则（若同时出现，取指令中最后强调的目标色）
    const accentIdx = getLastMatchIndex(cmd, /强调色|\baccent\b/i);
    const primaryIdx = getLastMatchIndex(cmd, /品牌主色|主色|\bprimary\b/i);
    const colorProp = targetNode.kind === 'text' ? 'color' : 'background';

    if (accentIdx >= 0 && accentIdx >= primaryIdx) {
      inferredStyle[colorProp] = '{color.accent}';
    } else if (primaryIdx >= 0) {
      inferredStyle[colorProp] = '{color.primary}';
    }

    // 4) 字重规则
    if (/加粗|\bbold\b/i.test(cmd)) {
      inferredStyle.fontWeight = 700;
    } else if (/取消加粗|常规字重|\bnormal\s+weight\b/i.test(cmd)) {
      inferredStyle.fontWeight = 400;
    }
  }

  const mergedStyle = {
    ...inferredStyle,
    ...(isPlainObject(stylePatch) ? normalizeStyleObject(stylePatch) : {}),
  };

  const appliedPatch = {};
  if (Object.keys(mergedStyle).length > 0) {
    appliedPatch.style = mergedStyle;
  }
  if (text !== undefined) {
    appliedPatch.text = text === null ? '' : String(text);
  }

  const nextScene = applyDirectManipulation(scene, {
    nodeId,
    patch: appliedPatch,
  });

  return {
    ok: true,
    scene: nextScene,
    appliedPatch,
  };
}

module.exports = {
  SCENE_SCHEMA_VERSION,
  createDesignScene,
  compileSceneToCode,
  parseCodeToScene,
  applyDirectManipulation,
  applyDesignCommand,
};
