'use strict';
/**
 * 应用侧独立思考过程翻译器（切片卡 6 · 方案 A 本地离线神经翻译升级版）：
 * - 默认唯一翻译引擎：Mozilla Firefox 同款 Bergamot WASM 本地离线神经翻译引擎（0 联网、0 耗 API Token、永不 429）；
 * - 彻底移除默认调用户付费 HTTP LLM 与 translate.googleapis.com 免费网页接口；
 * - 内置按内容哈希的 LRU 缓存（上限 200 条）；
 * - 保留多行代码块、行内 `code`、URL 与文件路径结构不被翻歪。
 */
const crypto = require('node:crypto');
const { shouldTranslateThinkingText } = require('../../shared/director-ui-helpers.cjs');

const MAX_CACHE_SIZE = 200;
const DEFAULT_TIMEOUT_MS = 45000;
const TRANSLATE_BATCH_SIZE = 3;
const thinkingTranslationCache = new Map();

function makeCacheKey(text, targetLang = 'zh-CN') {
  const hash = crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 24);
  return `${targetLang}:${hash}`;
}

function getCachedTranslation(key) {
  if (!thinkingTranslationCache.has(key)) return null;
  const val = thinkingTranslationCache.get(key);
  thinkingTranslationCache.delete(key);
  thinkingTranslationCache.set(key, val);
  return val;
}

function setCachedTranslation(key, val) {
  if (!key || !val) return;
  if (thinkingTranslationCache.has(key)) {
    thinkingTranslationCache.delete(key);
  } else if (thinkingTranslationCache.size >= MAX_CACHE_SIZE) {
    const oldestKey = thinkingTranslationCache.keys().next().value;
    if (oldestKey !== undefined) thinkingTranslationCache.delete(oldestKey);
  }
  thinkingTranslationCache.set(key, val);
}

function clearTranslationCache() {
  thinkingTranslationCache.clear();
}

function isAcpProvider(cfg = {}) {
  return Boolean(
    cfg.providerType === 'acp'
    || cfg.apiProtocol === 'acp'
    || /^acp:\/\//i.test(String(cfg.baseUrl || '').trim()),
  );
}

function resolveTranslatorHttpConfig(providerConfig = {}) {
  const cfg = providerConfig && typeof providerConfig === 'object' ? providerConfig : {};
  const fb = cfg.fallbackLlm && typeof cfg.fallbackLlm === 'object' ? cfg.fallbackLlm : null;
  if (fb && fb.baseUrl && (fb.modelId || fb.model) && !isAcpProvider(fb)) {
    return {
      baseUrl: fb.baseUrl,
      apiKey: fb.apiKey || '',
      model: fb.modelId || fb.model,
      apiProtocol: fb.apiProtocol || 'openai_chat',
      customHeaders: fb.customHeaders || '',
      customChatPath: fb.customChatPath || '',
    };
  }
  if (cfg.baseUrl && cfg.llmModel && !isAcpProvider(cfg)) {
    return {
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey || '',
      model: cfg.llmModel,
      apiProtocol: cfg.apiProtocol || 'openai_chat',
      customHeaders: cfg.customHeaders || '',
      customChatPath: cfg.customChatPath || '',
    };
  }
  return null;
}

function splitPreservingCodeBlocks(rawText = '') {
  const src = String(rawText || '').replace(/\r\n/g, '\n');
  const blocks = [];
  const fenceRe = /```[\s\S]*?```/g;
  let lastIdx = 0;
  let match;
  while ((match = fenceRe.exec(src)) !== null) {
    if (match.index > lastIdx) {
      blocks.push({ isCode: false, text: src.slice(lastIdx, match.index) });
    }
    blocks.push({ isCode: true, text: match[0] });
    lastIdx = fenceRe.lastIndex;
  }
  if (lastIdx < src.length) {
    blocks.push({ isCode: false, text: src.slice(lastIdx) });
  }
  return blocks;
}

/**
 * 保护段落中的行内反引号代码、URL 与文件路径，替换为实测 Bergamot 原位保留率 100% 的稳定占位标识。
 */
function maskInlineTechnicalTokens(segment = '') {
  const src = String(segment || '');
  const tokens = [];
  let prefix = 'ZXQP';
  while (src.includes(prefix)) {
    prefix += 'X';
  }
  // 按优先级匹配：1. 行内反引号 `...`；2. URL；3. Windows 盘符路径；4. POSIX/相对路径（至少两段斜杠，含文件扩展名或常见目录）
  const techRe = /`[^`\n]+`|https?:\/\/[^\s)）\]】"'`<>]+|[A-Za-z]:\\[^\s"'`<>|*?]+|(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+(?:\.[A-Za-z0-9_-]+)?/g;
  const masked = src.replace(techRe, (match) => {
    const id = tokens.length;
    tokens.push(match);
    return `${prefix}${String(id).padStart(3, '0')}`;
  });
  return { masked, tokens, prefix };
}

function restoreInlineTechnicalTokens(translated = '', tokens = [], prefix = 'ZXQP') {
  let out = String(translated || '');
  if (!Array.isArray(tokens) || tokens.length === 0) return out;
  const used = new Set();
  const tokenRe = new RegExp(`${prefix}(\\d{3})`, 'g');
  out = out.replace(tokenRe, (full, idxStr) => {
    const idx = Number(idxStr);
    if (Number.isInteger(idx) && idx >= 0 && idx < tokens.length) {
      used.add(idx);
      return tokens[idx];
    }
    return full;
  });
  // 极罕见边界兜底：若有技术片段未在译文中出现，追加至句末保证文件路径与命令永不丢失
  const missing = [];
  for (let i = 0; i < tokens.length; i++) {
    if (!used.has(i)) missing.push(tokens[i]);
  }
  if (missing.length > 0) {
    out = `${out.trim()}（${missing.join(' ')}）`;
  }
  return out;
}

async function translateSegmentViaHttpLlm(segment, httpCfg, { fetchImpl = globalThis.fetch, abortSignal = null, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const llmClient = require('./llm-client.cjs');
  const res = await llmClient.callChatCompletion({
    baseUrl: httpCfg.baseUrl,
    apiKey: httpCfg.apiKey,
    model: httpCfg.model,
    apiProtocol: httpCfg.apiProtocol || 'openai_chat',
    customChatPath: httpCfg.customChatPath || '',
    customHeaders: httpCfg.customHeaders || '',
    sessionKey: 'thinking_translator',
    systemPrompt: 'Translate the reasoning notes faithfully into concise Simplified Chinese. Keep code, commands, file paths, and tool names intact. Output only the translation.',
    userPrompt: segment,
    expectJson: false,
    preferStream: false,
    disableInnerRetry: true,
    timeoutMs,
    abortSignal,
    fetchImpl,
  });
  const cleaned = String(res?.content || '').trim();
  if (!cleaned) throw new Error('翻译接口返回空内容');
  return cleaned;
}

async function translateThinkingText({
  text = '',
  targetLang = 'zh-CN',
  localEngine = null,
  providerConfig = {},
  allowLegacyHttpFallback = false,
  fetchImpl = globalThis.fetch,
  abortSignal = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const raw = String(text || '');
  if (!raw.trim()) {
    return { ok: true, skipped: true, translatedText: raw, fallbackOriginal: false };
  }
  if (targetLang !== 'zh-CN') {
    return { ok: true, skipped: true, translatedText: raw, fallbackOriginal: false };
  }
  if (!shouldTranslateThinkingText(raw)) {
    return { ok: true, skipped: true, translatedText: raw, fallbackOriginal: false };
  }

  const cacheKey = makeCacheKey(raw, targetLang);
  const cached = getCachedTranslation(cacheKey);
  if (cached) {
    return { ok: true, translatedText: cached, cached: true, source: 'cache', fallbackOriginal: false };
  }

  const blocks = splitPreservingCodeBlocks(raw);

  // 收集待翻译段落，保留代码块与纯非英文段落的原始排版结构
  const slots = [];
  const jobs = [];
  for (const blk of blocks) {
    if (blk.isCode || !blk.text.trim() || !shouldTranslateThinkingText(blk.text)) {
      slots.push({ type: 'literal', text: blk.text });
      continue;
    }
    const paragraphs = blk.text.split(/(\n{2,})/);
    for (const p of paragraphs) {
      if (!p.trim() || /^\n+$/.test(p) || !shouldTranslateThinkingText(p.trim())) {
        slots.push({ type: 'literal', text: p });
        continue;
      }
      const leadingWs = /^\s*/.exec(p)?.[0] || '';
      const trailingWs = /\s*$/.exec(p)?.[0] || '';
      const trimmed = p.trim();
      const { masked, tokens, prefix } = maskInlineTechnicalTokens(trimmed);
      const jobIndex = jobs.length;
      jobs.push({ masked, tokens, prefix, leadingWs, trailingWs });
      slots.push({ type: 'job', jobIndex });
    }
  }

  const assembleOutput = (translatedList) => slots.map((slot) => {
    if (slot.type === 'literal') return slot.text;
    const job = jobs[slot.jobIndex];
    const restored = restoreInlineTechnicalTokens(translatedList[slot.jobIndex] || '', job.tokens, job.prefix);
    return `${job.leadingWs}${restored}${job.trailingWs}`;
  }).join('').trim();

  // 1. 主通道：本地离线 Bergamot 神经翻译引擎（0 Token、0 网络、永不 429）
  if (localEngine && typeof localEngine.isReady === 'function') {
    if (!localEngine.isReady()) {
      // 可选显式旧 HTTP 回退（默认恒为 false）
      if (allowLegacyHttpFallback) {
        const httpCfg = resolveTranslatorHttpConfig(providerConfig);
        if (httpCfg) {
          try {
            const outs = [];
            for (const job of jobs) {
              outs.push(await translateSegmentViaHttpLlm(job.masked, httpCfg, { fetchImpl, abortSignal, timeoutMs }));
            }
            const translatedText = assembleOutput(outs);
            if (translatedText) {
              setCachedTranslation(cacheKey, translatedText);
              return { ok: true, translatedText, cached: false, source: 'http_llm', fallbackOriginal: false };
            }
          } catch {}
        }
      }
      const packStatus = typeof localEngine.getStatus === 'function'
        ? localEngine.getStatus()
        : { status: 'not_downloaded', percent: 0, downloadedBytes: 0, totalBytes: 37434000, currentFile: '', diskBytes: 0, error: '' };
      return {
        ok: false,
        needsDownload: true,
        packStatus,
        translatedText: raw,
        fallbackOriginal: true,
        cached: false,
        source: 'pack_not_ready',
      };
    }

    try {
      const inputs = jobs.map((j) => j.masked);
      const outputs = [];
      let succeededCount = 0;
      const batchTimeoutMs = Math.max(Number(timeoutMs) || DEFAULT_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
      for (let i = 0; i < inputs.length; i += TRANSLATE_BATCH_SIZE) {
        if (abortSignal?.aborted) break;
        const chunk = inputs.slice(i, i + TRANSLATE_BATCH_SIZE);
        try {
          const batchOut = await localEngine.translateBatch(chunk, {
            html: false,
            abortSignal,
            timeoutMs: batchTimeoutMs,
          });
          if (Array.isArray(batchOut) && batchOut.length === chunk.length) {
            outputs.push(...batchOut);
            succeededCount += chunk.length;
          } else {
            outputs.push(...chunk);
          }
        } catch {
          if (abortSignal?.aborted) break;
          outputs.push(...chunk);
        }
      }
      if (inputs.length === 0) {
        return { ok: true, translatedText: raw, cached: false, source: 'local_bergamot', fallbackOriginal: false };
      }
      if (succeededCount > 0 && outputs.length === inputs.length) {
        const translatedText = assembleOutput(outputs);
        if (translatedText) {
          if (succeededCount === inputs.length) {
            setCachedTranslation(cacheKey, translatedText);
          }
          return {
            ok: true,
            translatedText,
            cached: false,
            source: 'local_bergamot',
            fallbackOriginal: false,
            ...(succeededCount < inputs.length ? { partial: true } : {}),
          };
        }
      }
    } catch {
      // 本地推理报错或取消时降级返回原文，不阻断主流程
    }
  } else if (allowLegacyHttpFallback) {
    const httpCfg = resolveTranslatorHttpConfig(providerConfig);
    if (httpCfg) {
      try {
        const outs = [];
        for (const job of jobs) {
          outs.push(await translateSegmentViaHttpLlm(job.masked, httpCfg, { fetchImpl, abortSignal, timeoutMs }));
        }
        const translatedText = assembleOutput(outs);
        if (translatedText) {
          setCachedTranslation(cacheKey, translatedText);
          return { ok: true, translatedText, cached: false, source: 'http_llm', fallbackOriginal: false };
        }
      } catch {}
    }
  } else {
    return {
      ok: false,
      needsDownload: true,
      packStatus: { status: 'not_downloaded', percent: 0, downloadedBytes: 0, totalBytes: 37434000, currentFile: '', diskBytes: 0, error: '' },
      translatedText: raw,
      fallbackOriginal: true,
      cached: false,
      source: 'pack_not_ready',
    };
  }

  return {
    ok: false,
    translatedText: raw,
    fallbackOriginal: true,
    cached: false,
  };
}

module.exports = {
  MAX_CACHE_SIZE,
  DEFAULT_TIMEOUT_MS,
  shouldTranslateThinkingText,
  resolveTranslatorHttpConfig,
  maskInlineTechnicalTokens,
  restoreInlineTechnicalTokens,
  splitPreservingCodeBlocks,
  translateThinkingText,
  clearTranslationCache,
};
