/**
 * 造物对话消息净化与结构化 Markdown 解析器：
 * 1. 剥离模型内部协议标签（<think> / DSML / <tool_result>）及底层绝对/相对沙盒目录路径，只保留对用户友好、可点击的文件名；
 * 2. 将 Markdown 文本拆解为标题、表格、列表、代码块、引用和段落，供界面做 AI IDE 级整洁排版渲染。
 */

const SANDBOX_CODE_PATH_RE = /`(?:[^`\r\n]*?(?:outputs[\\/]+agent-[^`\r\n\\\/]+|deliverables|attachments|[A-Za-z]:\\Users\\[^`\r\n]+)[\\/]+)+([^`\\\r\n/]+\.[a-zA-Z0-9]{1,8})`/gi;
const RAW_SANDBOX_PATH_RE = /(?:[A-Za-z]:[\\/]+Users[\\/]+[^\r\n`'"<>|，。；！？、（）【】]+?[\\/]+|(?:…|\.\.\.)[\\/]+outputs[\\/]+agent-[^\r\n`'"<>|，。；！？、（）【】]+?[\\/]+)([^\s\\\/`'"<>|，。；！？、（）【】]+\.[a-zA-Z0-9]{1,8})/gi;

export function sanitizeUiText(raw) {
  let s = String(raw || '');
  s = s.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '');
  s = s.replace(/<[|｜]\s*DSML\s*[|｜]\s*calls>[\s\S]*?(?:<\/[|｜]\s*DSML\s*[|｜]\s*calls>|$)/gi, '');
  s = s.replace(/<[|｜]\s*DSML\s*[|｜]\s*invoke[^>]*>[\s\S]*?(?:<\/[|｜]\s*DSML\s*[|｜]\s*invoke>|$)/gi, '');
  s = s.replace(/<\/?[|｜]\s*DSML\s*[|｜][^>\n]*>?/gi, '');
  s = s.replace(/<tool_result>[\s\S]*?(?:<\/tool_result>|$)/gi, '');
  s = s.replace(/<\/?(?:tool_call|tool_calls|function_calls|invoke|parameter)[^>]*>/gi, '');
  s = s.replace(/```(?:json)?\s*\{\s*"(?:thoughtSummary|tool|action)"[\s\S]*?```/gi, '');
  // 脱敏底层临时工作路径（保留文件名并保持反引号供预览芯片识别）
  s = s.replace(SANDBOX_CODE_PATH_RE, '`$1`');
  s = s.replace(RAW_SANDBOX_PATH_RE, '`$1`');
  return s.trim();
}

export function tokenizeInlineMarkdown(text) {
  const tokens = [];
  const src = String(text || '');
  const re = /(\*\*[^*\n]+?\*\*|`[^`\n]+?`)/g;
  let lastIdx = 0;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m.index > lastIdx) {
      tokens.push({ type: 'text', value: src.slice(lastIdx, m.index) });
    }
    const seg = m[0];
    if (seg.startsWith('**') && seg.endsWith('**')) {
      tokens.push({ type: 'bold', value: seg.slice(2, -2) });
    } else if (seg.startsWith('`') && seg.endsWith('`')) {
      tokens.push({ type: 'code', value: seg.slice(1, -1) });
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

    // 围栏代码块
    const fenceMatch = /^```([a-zA-Z0-9_-]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      const codeLines = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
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

    // 无序列表
    if (/^[-*•]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        const itemLines = [lines[i].trim().replace(/^[-*•]\s+/, '')];
        i++;
        while (
          i < lines.length
          && lines[i].trim()
          && !/^[-*•]\s+/.test(lines[i].trim())
          && !/^\d+\.\s+/.test(lines[i].trim())
          && !lines[i].trim().startsWith('|')
          && !lines[i].trim().startsWith('#')
          && !lines[i].trim().startsWith('```')
        ) {
          itemLines.push(lines[i].trim());
          i++;
        }
        items.push(itemLines.join('\n'));
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // 有序列表
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        const itemLines = [lines[i].trim().replace(/^\d+\.\s+/, '')];
        i++;
        while (
          i < lines.length
          && lines[i].trim()
          && !/^\d+\.\s+/.test(lines[i].trim())
          && !/^[-*•]\s+/.test(lines[i].trim())
          && !lines[i].trim().startsWith('|')
          && !lines[i].trim().startsWith('#')
        ) {
          itemLines.push(lines[i].trim());
          i++;
        }
        items.push(itemLines.join('\n'));
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // 普通段落（合并连续非特殊行）
    const pLines = [];
    while (i < lines.length) {
      const t = lines[i].trim();
      if (
        !t
        || /^```/.test(t)
        || /^#{1,4}\s+/.test(t)
        || /^(-{3,}|\*{3,})$/.test(t)
        || /^[-*•]\s+/.test(t)
        || /^\d+\.\s+/.test(t)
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
