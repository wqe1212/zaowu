'use strict';
/**
 * 单遍、摊还 O(1) 的流式标签分流器：
 * 1. 默认仅分流 <think>...</think>（支持任意跨 chunk 拆分，如 "<thi" + "nk>"）；
 * 2. 对原生 Function Calling 通道默认关闭 suppressLegacyProtocolTags，绝不误伤
 *    普通文本中的 "<|"、Markdown JSON 代码块、{"action":...}、比较运算符 "<" 或 HTML 片段；
 * 3. 可选开启 suppressLegacyProtocolTags，仅在命中明确旧协议完整开标签时才转入静默抑制态。
 *
 * 注意：本文件严格遵守全仓零 Emoji 约束。
 */

const THINK_OPEN = '<think>';
const THINK_CLOSE = '</think>';

// 按最长前缀优先排列，避免短前缀抢先匹配导致闭合标签错配。
// 对 <|dsml| 后缀不设无条件抢先匹配，而是先通过前缀 holdback 等待 calls/invoke/parameter 明确出现，
// 仅在后续字符确定不是上述子标签时才兜底回退到 </|dsml|calls>。
const LEGACY_PROTO_TAGS = Object.freeze([
  Object.freeze({ open: '<|dsml|calls>', close: '</|dsml|calls>', requireBoundary: false }),
  Object.freeze({ open: '<|dsml|calls', close: '</|dsml|calls>', requireBoundary: true }),
  Object.freeze({ open: '<|dsml|invoke', close: '</|dsml|invoke>', requireBoundary: true }),
  Object.freeze({ open: '<|dsml|parameter', close: '</|dsml|parameter>', requireBoundary: true }),
  Object.freeze({ open: '<function_calls', close: '</function_calls>', requireBoundary: true }),
  Object.freeze({ open: '<tool_calls', close: '</tool_calls>', requireBoundary: true }),
  Object.freeze({ open: '<tool_call', close: '</tool_call>', requireBoundary: true }),
  Object.freeze({ open: '<tool_result', close: '</tool_result>', requireBoundary: true }),
]);

const DSML_PREFIX = '<|dsml|';

function normalizeCode(code) {
  // 全角竖线 '｜' (0xFF5C) 归一化为半角 '|' (0x7C)
  if (code === 0xFF5C) return 0x7C;
  // ASCII 大写 A-Z 转为小写 a-z
  if (code >= 0x41 && code <= 0x5A) return code + 32;
  return code;
}

function isTagBoundaryChar(code) {
  return code === 0x3E // '>'
    || code === 0x20 // ' '
    || code === 0x09 // '\t'
    || code === 0x0A // '\n'
    || code === 0x0D // '\r'
    || code === 0x2F; // '/'
}

function startsWithNormalized(buf, startIdx, pattern) {
  const patLen = pattern.length;
  if (startIdx + patLen > buf.length) return false;
  for (let j = 0; j < patLen; j++) {
    if (normalizeCode(buf.charCodeAt(startIdx + j)) !== pattern.charCodeAt(j)) {
      return false;
    }
  }
  return true;
}

function endsWithNormalizedPrefix(buf, startIdx, pattern) {
  const remLen = buf.length - startIdx;
  if (remLen <= 0 || remLen >= pattern.length) return false;
  for (let j = 0; j < remLen; j++) {
    if (normalizeCode(buf.charCodeAt(startIdx + j)) !== pattern.charCodeAt(j)) {
      return false;
    }
  }
  return true;
}

function isCompleteOpenMatch(buf, startIdx, spec) {
  if (!startsWithNormalized(buf, startIdx, spec.open)) return false;
  if (!spec.requireBoundary) return true;
  const nextIdx = startIdx + spec.open.length;
  if (nextIdx >= buf.length) return null; // 边界字符尚未到达，需 holdback 等待下一 chunk
  return isTagBoundaryChar(buf.charCodeAt(nextIdx));
}

function computeHoldbackLength(buf, outStart, candidates) {
  const available = buf.length - outStart;
  if (available <= 0 || !candidates.length) return 0;

  let maxPatLen = 0;
  for (let c = 0; c < candidates.length; c++) {
    const patLen = candidates[c].open.length;
    if (patLen > maxPatLen) maxPatLen = patLen;
  }
  const scanFrom = Math.max(outStart, buf.length - maxPatLen);
  let idx = buf.indexOf('<', scanFrom);
  while (idx >= 0 && idx < buf.length) {
    for (let c = 0; c < candidates.length; c++) {
      const cand = candidates[c];
      if (cand.requireBoundary && startsWithNormalized(buf, idx, cand.open) && idx + cand.open.length === buf.length) {
        return buf.length - idx;
      }
      if (endsWithNormalizedPrefix(buf, idx, cand.open)) {
        return buf.length - idx;
      }
    }
    idx = buf.indexOf('<', idx + 1);
  }
  return 0;
}

function findNextClosingTag(buf, startIdx, closeTag) {
  let idx = buf.indexOf('<', startIdx);
  while (idx >= 0) {
    if (startsWithNormalized(buf, idx, closeTag)) {
      return idx;
    }
    idx = buf.indexOf('<', idx + 1);
  }
  return -1;
}

/**
 * 创建流式标签分流器实例。
 * @param {object} [options]
 * @param {boolean} [options.suppressLegacyProtocolTags=false] 是否启用旧协议控制标签抑制
 */
function createStreamTagSplitter({ suppressLegacyProtocolTags = false } = {}) {
  let state = 'text'; // 'text' | 'think' | 'proto'
  let protoClose = '';
  let hold = '';

  const thinkOpenSpec = Object.freeze({ open: THINK_OPEN, close: THINK_CLOSE, requireBoundary: false });
  const thinkCloseSpec = Object.freeze({ open: THINK_CLOSE, close: '', requireBoundary: false });
  const textCandidates = suppressLegacyProtocolTags
    ? [thinkOpenSpec, ...LEGACY_PROTO_TAGS]
    : [thinkOpenSpec];

  function emitSlice(buf, start, end, emit) {
    if (end <= start) return;
    if (state === 'proto') return;
    const piece = buf.slice(start, end);
    if (!piece) return;
    emit({ type: state === 'think' ? 'thinking' : 'text', delta: piece });
  }

  function push(chunk, emit) {
    if (!chunk || typeof emit !== 'function') return;
    const buf = hold ? (hold + String(chunk)) : String(chunk);
    hold = '';

    let i = 0;
    let outStart = 0;
    let waitForBoundaryAt = -1;

    while (i < buf.length) {
      const nextLt = buf.indexOf('<', i);
      if (nextLt < 0) break;
      i = nextLt;

      if (state === 'text') {
        if (startsWithNormalized(buf, i, THINK_OPEN)) {
          emitSlice(buf, outStart, i, emit);
          state = 'think';
          i += THINK_OPEN.length;
          outStart = i;
          continue;
        }
        if (suppressLegacyProtocolTags) {
          let matched = false;
          for (let t = 0; t < LEGACY_PROTO_TAGS.length; t++) {
            const spec = LEGACY_PROTO_TAGS[t];
            const res = isCompleteOpenMatch(buf, i, spec);
            if (res === true) {
              emitSlice(buf, outStart, i, emit);
              state = 'proto';
              protoClose = spec.close;
              i += spec.open.length;
              outStart = i;
              matched = true;
              break;
            }
            if (res === null) {
              waitForBoundaryAt = i;
              break;
            }
          }
          if (waitForBoundaryAt >= 0) break;
          if (matched) continue;
          // 恰好停在 "<|dsml|" 时先暂扣等待后续字符确认子标签（calls / invoke / parameter）
          if (startsWithNormalized(buf, i, DSML_PREFIX) && i + DSML_PREFIX.length === buf.length) {
            waitForBoundaryAt = i;
            break;
          }
        }
      } else if (state === 'think') {
        if (startsWithNormalized(buf, i, THINK_CLOSE)) {
          emitSlice(buf, outStart, i, emit);
          state = 'text';
          i += THINK_CLOSE.length;
          outStart = i;
          continue;
        }
      } else if (state === 'proto') {
        if (protoClose) {
          const closeIdx = findNextClosingTag(buf, i, protoClose);
          if (closeIdx >= 0) {
            state = 'text';
            i = closeIdx + protoClose.length;
            outStart = i;
            protoClose = '';
            continue;
          }
          break;
        }
      }

      i += 1;
    }

    if (waitForBoundaryAt >= 0) {
      emitSlice(buf, outStart, waitForBoundaryAt, emit);
      hold = buf.slice(waitForBoundaryAt);
      return;
    }

    const candidates = state === 'text'
      ? textCandidates
      : (state === 'think'
          ? [thinkCloseSpec]
          : (protoClose ? [{ open: protoClose, close: '', requireBoundary: false }] : []));

    const tailKeep = computeHoldbackLength(buf, outStart, candidates);
    const emitEnd = buf.length - tailKeep;
    emitSlice(buf, outStart, emitEnd, emit);
    hold = tailKeep > 0 ? buf.slice(emitEnd) : '';
  }

  function flush(emit) {
    if (!hold) return;
    const tail = hold;
    hold = '';
    if (typeof emit !== 'function') return;
    if (state === 'text') emit({ type: 'text', delta: tail });
    else if (state === 'think') emit({ type: 'thinking', delta: tail });
    // 'proto' 状态下的未闭合内部协议残片直接丢弃，不向用户泄露参数
  }

  function reset() {
    state = 'text';
    protoClose = '';
    hold = '';
  }

  function getState() {
    return state;
  }

  return { push, flush, reset, getState };
}

module.exports = {
  createStreamTagSplitter,
  THINK_OPEN,
  THINK_CLOSE,
  LEGACY_PROTO_TAGS,
};
