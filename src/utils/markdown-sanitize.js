/**
 * 造物对话消息净化、结构化 Markdown 解析与零依赖轻量语法着色器：
 * 1. 剥离模型内部协议标签（<think> / DSML / <tool_result>）及底层绝对/相对沙盒目录路径；
 * 2. 支持印刷级 H1/H2/H3/H4、表格、嵌套列表、代码块、引用、分隔线与行内 **加粗** / *斜体* / ~~删除线~~ / `代码` / [安全链接](https://...)；
 * 3. 提供零依赖纯 token 语法着色（6 类语义 token，全部映射到 CSS 令牌变量，零硬编码色值）。
 */

import { sanitizeProtocolText } from '../../shared/protocol-sanitizer.cjs';
import { findLocalMediaSpans } from '../../shared/local-media-links.cjs';

const SANDBOX_CODE_PATH_RE = /`(?:[^`\r\n]*?(?:outputs[\\/]+agent-[^`\r\n\\\/]+|deliverables|attachments|[A-Za-z]:\\Users\\[^`\r\n]+)[\\/]+)+([^`\\\r\n/]+\.[a-zA-Z0-9]{1,8})`/gi;
const RAW_SANDBOX_PATH_RE = /(?:[A-Za-z]:[\\/]+Users[\\/]+[^\r\n`'"<>|，。；！？、（）【】]+?[\\/]+|(?:…|\.\.\.)[\\/]+outputs[\\/]+agent-[^\r\n`'"<>|，。；！？、（）【】]+?[\\/]+)([^\s\\\/`'"<>|，。；！？、（）【】]+\.[a-zA-Z0-9]{1,8})/gi;

export function sanitizeUiText(raw) {
  const s = sanitizeProtocolText(raw);
  const scrub = (value) => value.replace(SANDBOX_CODE_PATH_RE, '`$1`').replace(RAW_SANDBOX_PATH_RE, '`$1`');
  let result = '';
  let cursor = 0;
  for (const span of findLocalMediaSpans(s)) {
    if (s[span.start] === '`' && /[/\\]outputs[/\\]+agent-/.test(span.path)) continue;
    result += scrub(s.slice(cursor, span.start)) + s.slice(span.start, span.end);
    cursor = span.end;
  }
  return (result + scrub(s.slice(cursor))).trim();
}

export function isSafeHttpUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return false;
  try {
    const parsed = new URL(s);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function tokenizeInlineMarkdown(text) {
  const src = String(text || '');
  const tokens = [];
  let cursor = 0;
  for (const span of findLocalMediaSpans(src)) {
    tokens.push(...tokenizeInlineNonMedia(src.slice(cursor, span.start)));
    tokens.push({ type: 'localMedia', path: span.path, label: span.label });
    cursor = span.end;
  }
  tokens.push(...tokenizeInlineNonMedia(src.slice(cursor)));
  return tokens;
}

function tokenizeInlineNonMedia(text) {
  const tokens = [];
  const src = String(text || '');
  // 匹配顺序：行内代码 -> 安全链接 -> 加粗 -> 删除线 -> 斜体（避免跨行/误匹配列表星号）
  const re = /(`[^`\n]+?`|\[[^\]\n]+?\]\((https?:\/\/[^\s)<>]+)\)|\*\*[^*\n]+?\*\*|~~[^~\n]+?~~|(?<![*\w])\*[^*\s\n](?:[^*\n]*?[^*\s\n])?\*(?![*\w]))/g;
  let lastIdx = 0;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m.index > lastIdx) {
      tokens.push({ type: 'text', value: src.slice(lastIdx, m.index) });
    }
    const seg = m[0];
    if (seg.startsWith('`') && seg.endsWith('`')) {
      tokens.push({ type: 'code', value: seg.slice(1, -1) });
    } else if (seg.startsWith('[') && m[2]) {
      const linkMatch = /^\[([^\]\n]+?)\]\((https?:\/\/[^\s)<>]+)\)$/.exec(seg);
      if (linkMatch && isSafeHttpUrl(linkMatch[2])) {
        tokens.push({ type: 'link', label: linkMatch[1], href: linkMatch[2] });
      } else {
        tokens.push({ type: 'text', value: seg });
      }
    } else if (seg.startsWith('**') && seg.endsWith('**')) {
      tokens.push({ type: 'bold', value: seg.slice(2, -2) });
    } else if (seg.startsWith('~~') && seg.endsWith('~~')) {
      tokens.push({ type: 'strike', value: seg.slice(2, -2) });
    } else if (seg.startsWith('*') && seg.endsWith('*') && seg.length >= 3) {
      tokens.push({ type: 'italic', value: seg.slice(1, -1) });
    } else {
      tokens.push({ type: 'text', value: seg });
    }
    lastIdx = re.lastIndex;
  }
  if (lastIdx < src.length) {
    tokens.push({ type: 'text', value: src.slice(lastIdx) });
  }
  return tokens;
}

function splitTableRow(line) {
  let s = String(line || '').trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

function isTableDividerLine(line) {
  const s = String(line || '').trim();
  if (!s.includes('|')) return false;
  const cells = splitTableRow(s);
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function getIndentWidth(line) {
  let w = 0;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === ' ') w += 1;
    else if (line[i] === '\t') w += 2;
    else break;
  }
  return w;
}

function matchListItem(line) {
  const ulMatch = /^([ \t]*)([-*•])\s+(.*)$/.exec(line);
  if (ulMatch) {
    return {
      listType: 'ul',
      indent: getIndentWidth(ulMatch[1]),
      text: ulMatch[3],
    };
  }
  const olMatch = /^([ \t]*)(\d+)\.\s+(.*)$/.exec(line);
  if (olMatch) {
    return {
      listType: 'ol',
      indent: getIndentWidth(olMatch[1]),
      num: Number(olMatch[2]) || 1,
      text: olMatch[3],
    };
  }
  return null;
}

function parseListBlock(lines, startIdx, baseIndent, listType) {
  const items = [];
  let i = startIdx;
  let firstNum = 1;
  let hasFirstNum = false;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) break;
    const hit = matchListItem(rawLine);
    if (!hit) break;
    if (hit.indent < baseIndent) break;
    if (hit.indent > baseIndent) {
      // 子列表挂接到前一项的 children
      const sub = parseListBlock(lines, i, hit.indent, hit.listType);
      if (items.length > 0) {
        const last = items[items.length - 1];
        last.children = last.children || [];
        last.children.push(sub.block);
      }
      i = sub.nextIdx;
      continue;
    }
    if (hit.listType !== listType) break;
    if (!hasFirstNum && listType === 'ol') {
      firstNum = Number(hit.num) || 1;
      hasFirstNum = true;
    }

    const itemLines = [hit.text];
    i += 1;
    const children = [];

    while (i < lines.length) {
      const nextRaw = lines[i];
      const nextTrim = nextRaw.trim();
      if (!nextTrim) break;
      const nextHit = matchListItem(nextRaw);
      if (nextHit) {
        if (nextHit.indent > baseIndent) {
          const sub = parseListBlock(lines, i, nextHit.indent, nextHit.listType);
          children.push(sub.block);
          i = sub.nextIdx;
          continue;
        }
        break;
      }
      if (
        nextTrim.startsWith('|')
        || nextTrim.startsWith('#')
        || nextTrim.startsWith('```')
        || nextTrim.startsWith('~~~')
        || nextTrim.startsWith('>')
      ) {
        break;
      }
      itemLines.push(nextTrim);
      i += 1;
    }

    items.push({
      text: itemLines.join('\n'),
      ...(children.length > 0 ? { children } : {}),
    });
  }

  return {
    block: listType === 'ol' && firstNum > 1
      ? { type: listType, start: firstNum, items }
      : { type: listType, items },
    nextIdx: i,
  };
}

export function parseMarkdownBlocks(rawText) {
  const clean = String(rawText || '').replace(/\r\n/g, '\n');
  if (!clean.trim()) return [];
  const lines = clean.split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i++;
      continue;
    }

    // 围栏代码块（支持 ``` 与 ~~~）
    const fenceMatch = /^(`{3,}|~{3,})([a-zA-Z0-9_-]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const markerChar = fenceMatch[1][0];
      const lang = fenceMatch[2] || '';
      const closeRe = markerChar === '~' ? /^~{3,}\s*$/ : /^`{3,}\s*$/;
      const codeLines = [];
      i++;
      while (i < lines.length && !closeRe.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: 'code', lang, content: codeLines.join('\n') });
      continue;
    }

    // Markdown 表格（当前行含 | 且下一行是 |---| 分隔行）
    if (trimmed.includes('|') && i + 1 < lines.length && isTableDividerLine(lines[i + 1])) {
      const headers = splitTableRow(trimmed);
      i += 2;
      const rows = [];
      while (i < lines.length) {
        const rowTrim = lines[i].trim();
        if (!rowTrim || !rowTrim.includes('|')) break;
        rows.push(splitTableRow(rowTrim));
        i++;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // 标题
    const hMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (hMatch) {
      blocks.push({ type: 'heading', level: hMatch[1].length, text: hMatch[2].trim() });
      i++;
      continue;
    }

    // 分隔线
    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // 引用块
    if (trimmed.startsWith('>')) {
      const qLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'quote', text: qLines.join('\n') });
      continue;
    }

    // 无序 / 有序列表（支持缩进嵌套）
    const listHit = matchListItem(line);
    if (listHit) {
      const parsed = parseListBlock(lines, i, listHit.indent, listHit.listType);
      blocks.push(parsed.block);
      i = parsed.nextIdx;
      continue;
    }

    // 普通段落（合并连续非特殊行）
    const pLines = [];
    while (i < lines.length) {
      const t = lines[i].trim();
      if (
        !t
        || /^(`{3,}|~{3,})/.test(t)
        || /^#{1,4}\s+/.test(t)
        || /^(-{3,}|\*{3,})$/.test(t)
        || Boolean(matchListItem(lines[i]))
        || /^>/.test(t)
        || (t.includes('|') && i + 1 < lines.length && isTableDividerLine(lines[i + 1]))
      ) {
        break;
      }
      pLines.push(lines[i]);
      i++;
    }
    if (pLines.length > 0) {
      blocks.push({ type: 'paragraph', text: pLines.join('\n') });
    } else {
      i++;
    }
  }

  return blocks;
}

// ==========================================================================
// 零依赖轻量代码块语法着色器（覆盖 JS/TS/JSON/Python/Bash/CSS/HTML/SQL）
// 返回 [{ type: 'plain'|'kw'|'str'|'cmt'|'num'|'fn'|'tag', value }]
// ==========================================================================
const CODE_KW_RE_BY_FAMILY = {
  js: /\b(?:const|let|var|function|return|if|else|for|while|switch|case|break|continue|new|class|extends|import|export|from|default|async|await|try|catch|finally|throw|typeof|instanceof|in|of|true|false|null|undefined|this|super|interface|type|enum|implements)\b/,
  py: /\b(?:def|class|return|if|elif|else|for|while|break|continue|import|from|as|try|except|finally|raise|with|yield|lambda|pass|and|or|not|in|is|True|False|None|async|await)\b/,
  sh: /\b(?:if|then|else|elif|fi|for|do|done|while|case|esac|export|local|return|exit|echo|cd|ls|cat|grep|git|npm|node|python|pnpm|yarn|curl|mkdir|rm|cp|mv)\b/,
  sql: /\b(?:SELECT|FROM|WHERE|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|ALTER|DROP|JOIN|LEFT|RIGHT|INNER|ON|GROUP|BY|ORDER|LIMIT|AS|AND|OR|NOT|NULL|TRUE|FALSE|DISTINCT|COUNT|INDEX)\b/i,
  json: /\b(?:true|false|null)\b/,
  css: /\b(?:important|px|rem|em|vh|vw|flex|grid|none|auto|block|inline|solid|transparent)\b/,
  html: /\b(?:class|id|href|src|alt|type|style|name|value|data-[a-z-]+)\b/,
};

function resolveLangFamily(lang) {
  const l = String(lang || '').trim().toLowerCase();
  if (!l || l === 'text' || l === 'txt' || l === 'plain') return '';
  if (/^(js|jsx|ts|tsx|mjs|cjs|javascript|typescript|java|go|rust|c|cpp|cs)$/.test(l)) return 'js';
  if (/^(py|python)$/.test(l)) return 'py';
  if (/^(sh|bash|zsh|shell|powershell|ps1|cmd)$/.test(l)) return 'sh';
  if (/^(json|jsonc)$/.test(l)) return 'json';
  if (/^(css|scss|less)$/.test(l)) return 'css';
  if (/^(html|xml|svg|vue)$/.test(l)) return 'html';
  if (/^(sql|sqlite|postgres|mysql)$/.test(l)) return 'sql';
  return 'js';
}

export function tokenizeCode(code, lang) {
  const src = String(code ?? '');
  const family = resolveLangFamily(lang);
  if (!family || src.length > 24000) {
    return [{ type: 'plain', value: src }];
  }

  const parts = [];
  if (family === 'py' || family === 'sh') {
    parts.push('(?<cmt>#[^\\n]*)');
  } else if (family === 'sql') {
    parts.push('(?<cmt>--[^\\n]*|/\\*[\\s\\S]*?\\*/)');
  } else if (family === 'html') {
    parts.push('(?<cmt><!--[\\s\\S]*?-->)');
  } else if (family === 'css') {
    parts.push('(?<cmt>/\\*[\\s\\S]*?\\*/)');
  } else {
    parts.push('(?<cmt>//[^\\n]*|/\\*[\\s\\S]*?\\*/)');
  }

  parts.push('(?<str>"(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\'|`(?:\\\\.|[^`\\\\])*`)');
  if (family === 'html') {
    parts.push('(?<tag><\\/?[a-zA-Z][a-zA-Z0-9:-]*|\\/?\\s*>)');
  }
  if (family === 'css') {
    parts.push('(?<tag>--[a-zA-Z0-9-]+|@[a-zA-Z-]+)');
  }
  if (family === 'json') {
    parts.push('(?<tag>"(?:\\\\.|[^"\\\\\\n])*"(?=\\s*:))');
  }
  parts.push('(?<num>\\b0x[0-9a-fA-F]+\\b|\\b\\d+(?:\\.\\d+)?\\b)');
  const kwSrc = CODE_KW_RE_BY_FAMILY[family]?.source;
  if (kwSrc) {
    parts.push(`(?<kw>${kwSrc})`);
  }
  if (family !== 'json' && family !== 'html' && family !== 'css') {
    parts.push('(?<fn>\\b[a-zA-Z_$][a-zA-Z0-9_$]*(?=\\s*\\())');
  }

  const flags = family === 'sql' ? 'gi' : 'g';
  const masterRe = new RegExp(parts.join('|'), flags);
  const tokens = [];
  let lastIdx = 0;
  let m;
  while ((m = masterRe.exec(src)) !== null) {
    if (m.index > lastIdx) {
      tokens.push({ type: 'plain', value: src.slice(lastIdx, m.index) });
    }
    const g = m.groups || {};
    let tokType = 'plain';
    if (g.cmt !== undefined) tokType = 'cmt';
    else if (g.str !== undefined) tokType = 'str';
    else if (g.tag !== undefined) tokType = 'tag';
    else if (g.num !== undefined) tokType = 'num';
    else if (g.kw !== undefined) tokType = 'kw';
    else if (g.fn !== undefined) tokType = 'fn';
    tokens.push({ type: tokType, value: m[0] });
    lastIdx = masterRe.lastIndex;
  }
  if (lastIdx < src.length) {
    tokens.push({ type: 'plain', value: src.slice(lastIdx) });
  }
  return tokens;
}
