/**
 * 流式增量 Markdown 块切片与尾块语法稳定化工具：
 * 1. createIncrementalMarkdownSplitter：真正 O(tail) 增量块切片器，维护已定稿前缀缓存，
 *    每帧仅扫描未定稿尾块 text.slice(stableOffset)，20,000 字长输出也保持恒定帧耗时；
 * 2. splitStableAndTail：兼容无状态调用；
 * 3. stabilizeStreamingTail：轻量补齐未闭合围栏代码块、行内反引号、加粗、斜体、删除线及残缺表格分隔行。
 */

export function createIncrementalMarkdownSplitter() {
  let prevRaw = '';
  let stableChunks = [];
  let stableOffset = 0;

  return {
    reset() {
      prevRaw = '';
      stableChunks = [];
      stableOffset = 0;
    },
    split(rawText) {
      const src = String(rawText || '').replace(/\r\n/g, '\n');
      if (!src) {
        this.reset();
        return { stableChunks: [], tail: '' };
      }

      // 仅在追加增长时复用已定稿前缀；发生回退或重置则从头切分
      if (!src.startsWith(prevRaw.slice(0, stableOffset))) {
        stableChunks = [];
        stableOffset = 0;
      }

      const rest = src.slice(stableOffset);
      if (!rest) {
        prevRaw = src;
        return { stableChunks, tail: '' };
      }

      const lines = rest.split('\n');
      let inFence = false;
      let fenceChar = '';
      let blockStartLine = 0;
      let blockStartOffset = stableOffset;
      let cursorOffset = stableOffset;
      let appended = false;

      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const trimmed = line.trim();
        const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);

        if (fenceMatch) {
          const marker = fenceMatch[1][0];
          if (!inFence) {
            inFence = true;
            fenceChar = marker;
          } else if (marker === fenceChar && /^(`{3,}|~{3,})\s*$/.test(trimmed)) {
            inFence = false;
            fenceChar = '';
          }
        }

        const isLastLine = i === lines.length - 1;
        if (!inFence && trimmed === '' && !isLastLine && i > blockStartLine) {
          const chunkText = lines.slice(blockStartLine, i).join('\n');
          if (chunkText.trim()) {
            if (!appended) {
              stableChunks = stableChunks.slice();
              appended = true;
            }
            stableChunks.push({
              key: `blk_${blockStartOffset}`,
              text: chunkText,
            });
          }
          blockStartLine = i + 1;
          blockStartOffset = cursorOffset + line.length + 1;
          stableOffset = blockStartOffset;
        }

        cursorOffset += line.length + 1;
      }

      const tail = lines.slice(blockStartLine).join('\n');
      prevRaw = src;
      return { stableChunks, tail };
    },
  };
}

export function splitStableAndTail(rawText) {
  const src = String(rawText || '').replace(/\r\n/g, '\n');
  if (!src) return { stableChunks: [], tail: '' };

  const splitter = createIncrementalMarkdownSplitter();
  return splitter.split(src);
}

function countTableColumns(rowLine) {
  let s = String(rowLine || '').trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  if (!s) return 0;
  return s.split('|').length;
}

export function stabilizeStreamingTail(rawTail) {
  const tail = String(rawTail || '');
  if (!tail) return '';

  // 1. 未闭合围栏代码块：补齐虚拟闭合，保持 <pre> 与顶栏稳定展开
  const lines = tail.split('\n');
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 3;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    const m = /^(`{3,}|~{3,})/.exec(trimmed);
    if (!m) continue;
    const ch = m[1][0];
    if (!inFence) {
      inFence = true;
      fenceChar = ch;
      fenceLen = m[1].length;
    } else if (ch === fenceChar && /^(`{3,}|~{3,})\s*$/.test(trimmed)) {
      inFence = false;
      fenceChar = '';
      fenceLen = 3;
    }
  }
  if (inFence) {
    return `${tail}\n${fenceChar.repeat(fenceLen)}`;
  }

  // 2. 流式表格容错：当表头已完整且下一行正输入 `| ---` 残缺分隔线时，先隐藏残缺行防止先露竖线再跳变
  if (lines.length === 2) {
    const header = lines[0].trim();
    const sep = lines[1].trim();
    if (
      header.includes('|')
      && countTableColumns(header) >= 2
      && /^\|?[\s:|-]+$/.test(sep)
      && /[-:]/.test(sep)
      && !/^\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(sep)
    ) {
      return header;
    }
  }

  // 3. 尾行未闭合行内标记平滑稳定（仅处理最后一行，绝不篡改已定稿段落）
  const lastNl = tail.lastIndexOf('\n');
  const prefix = lastNl >= 0 ? tail.slice(0, lastNl + 1) : '';
  let lastLine = lastNl >= 0 ? tail.slice(lastNl + 1) : tail;

  // 末尾刚出现孤立的 '**'、'*' 或 '~~'（尚未输入文字）先不暴露裸符号
  lastLine = lastLine.replace(/(^|\s)(?:\*\*?|~~)$/, '$1');

  // 对尚未闭合的 `code`（至少已有 1 个非空字符）做虚拟闭合
  const tickCount = (lastLine.match(/`/g) || []).length;
  if (tickCount % 2 === 1 && /`[^`\s][^`]*$/.test(lastLine)) {
    lastLine += '`';
  }

  // 对尚未闭合的 **bold** 做虚拟闭合
  const boldCount = (lastLine.match(/\*\*/g) || []).length;
  if (boldCount % 2 === 1 && /\*\*[^*\s][^*]*$/.test(lastLine)) {
    lastLine += '**';
  } else {
    // 对尚未闭合的 *italic* 做虚拟闭合（忽略 **bold** 与行首列表符号）
    const withoutBold = lastLine.replace(/\*\*/g, '');
    const strippedBullet = withoutBold.replace(/^\s*\*\s+/, '');
    const starCount = (strippedBullet.match(/\*/g) || []).length;
    if (starCount % 2 === 1 && /(?:^|[\s(（])\*[^*\s][^*]*$/.test(strippedBullet)) {
      lastLine += '*';
    }
  }

  // 对尚未闭合的 ~~strike~~ 做虚拟闭合
  const strikeCount = (lastLine.match(/~~/g) || []).length;
  if (strikeCount % 2 === 1 && /~~[^~\s][^~]*$/.test(lastLine)) {
    lastLine += '~~';
  }

  return prefix + lastLine;
}
