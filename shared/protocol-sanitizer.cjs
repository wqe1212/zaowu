'use strict';
/**
 * 模型原始协议清洗器：
 * - 静态清洗：一次处理完整文本（落盘/历史消息/最终回复）。
 * - 流式状态机：跨 chunk 拆分也能拦截 <｜DSML｜invoke>、<|DSML|...>、<tool_call> 等标签。
 *
 * 设计原则：只删除明确的协议块，不误伤正常文本里的 < >。
 */

const COMPLETE_BLOCK_PATTERNS = [
  /<[|｜]\s*DSML\s*[|｜]\s*calls[^>]*>[\s\S]*?<\/[|｜]\s*DSML\s*[|｜]\s*calls>/gi,
  /<[|｜]\s*DSML\s*[|｜]\s*invoke[^>]*>[\s\S]*?<\/[|｜]\s*DSML\s*[|｜]\s*invoke>/gi,
  /<｜DSML｜[^>]*>[\s\S]*?<\/｜DSML｜invoke>/gi,
  /<tool_call[^>]*>[\s\S]*?<\/tool_call>/gi,
  /<tool_calls[^>]*>[\s\S]*?<\/tool_calls>/gi,
  /<function_calls[^>]*>[\s\S]*?<\/function_calls>/gi,
  /<tool_result[^>]*>[\s\S]*?<\/tool_result>/gi,
];

const RESIDUAL_TAG_PATTERNS = [
  /<\/?[|｜]\s*DSML\s*[|｜][^>\n]*>/gi,
  /<\|?\s*DSML\s*\|?[^>\n]*>/gi,
  /<｜DSML｜[^>]*>/gi,
  /<\/?(?:tool_call|tool_calls|function_calls|invoke|parameter)[^>]*>/gi,
];

const OPENERS = [
  '<|dsml|',
  '<|dsml',
  '<dsml',
  '<tool_call',
  '<tool_calls',
  '<function_calls',
  '<tool_result',
];

const PARTIAL_SUFFIXES = [
  '<', '<|', '<|d', '<|ds', '<|dsm', '<|dsml', '<|dsml|',
  '<d', '<ds', '<dsm', '<dsml', '<dsml ', '<dsml i', '<dsml in',
  '<t', '<to', '<too', '<tool', '<tool_', '<tool_c', '<tool_ca', '<tool_cal', '<tool_call',
  '<tool_r', '<tool_re', '<tool_res', '<tool_resu', '<tool_resul', '<tool_result',
  '<f', '<fu', '<fun', '<func', '<funct', '<functi', '<functio', '<function', '<function_',
  '<function_c', '<function_ca', '<function_cal', '<function_call', '<function_calls',
];

function normalizeForMatch(value) {
  return String(value || '').toLowerCase().replace(/｜/g, '|');
}

function stripReasoning(text) {
  return String(text || '').replace(/<think\b[^>]*>[\s\S]*?(?:<\/think>|$)/gi, '');
}

function removeCompleteProtocolBlocks(text) {
  let s = String(text || '');
  for (const pattern of COMPLETE_BLOCK_PATTERNS) s = s.replace(pattern, '');
  return s;
}

function sanitizeProtocolText(text) {
  let s = stripReasoning(text);
  s = removeCompleteProtocolBlocks(s);
  for (const pattern of RESIDUAL_TAG_PATTERNS) s = s.replace(pattern, '');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s;
}

function findUnclosedOpener(buffer) {
  const lower = normalizeForMatch(buffer);
  let hit = -1;
  for (const opener of OPENERS) {
    const idx = lower.indexOf(opener);
    if (idx >= 0 && (hit < 0 || idx < hit)) hit = idx;
  }
  return hit;
}

function endsWithPartialOpener(buffer) {
  const lower = normalizeForMatch(buffer);
  return PARTIAL_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

function createProtocolStreamGuard() {
  let buffer = '';
  let flushed = false;

  function push(chunk) {
    if (flushed) return '';
    const incoming = String(chunk || '');
    if (!incoming) return '';
    buffer += incoming;
    buffer = removeCompleteProtocolBlocks(buffer);

    const openerIdx = findUnclosedOpener(buffer);
    if (openerIdx >= 0) {
      const visible = sanitizeProtocolText(buffer.slice(0, openerIdx));
      buffer = buffer.slice(openerIdx);
      return visible;
    }

    if (endsWithPartialOpener(buffer)) {
      // 把末尾可能是协议标签前缀的部分留在缓冲区，等下一个 chunk 拼完整。
      let cut = buffer.length;
      const normalizedBuffer = normalizeForMatch(buffer);
      for (const suffix of PARTIAL_SUFFIXES) {
        if (normalizedBuffer.endsWith(suffix)) {
          cut = Math.min(cut, buffer.length - suffix.length);
        }
      }
      const visible = sanitizeProtocolText(buffer.slice(0, cut));
      buffer = buffer.slice(cut);
      return visible;
    }

    const visible = sanitizeProtocolText(buffer);
    buffer = '';
    return visible;
  }

  function flush() {
    if (flushed) return '';
    flushed = true;
    // 未闭合的协议块一律丢弃，不把内部参数漏给用户。
    if (findUnclosedOpener(buffer) >= 0) {
      buffer = '';
      return '';
    }
    const visible = sanitizeProtocolText(buffer);
    buffer = '';
    return visible;
  }

  return { push, flush };
}

module.exports = {
  sanitizeProtocolText,
  createProtocolStreamGuard,
  OPENERS,
  PARTIAL_SUFFIXES,
  normalizeForMatch,
  endsWithPartialOpener,
  findUnclosedOpener,
};
