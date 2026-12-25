'use strict';
/**
 * 造物多协议大模型通信客户端与 SSE/DSML/ACP 流式引擎：
 * - 支持标准 ACP 通道（经由 acp-client + acp-mcp-bridge 实现原生工具透传与流式思考）；
 * - 支持 OpenAI Chat / Responses、Anthropic Messages、Google Gemini 原生四协议；
 * - 真实透传思考程度参数，遇网关 400 不支持参数自动静默剥离重试并标记 thoughtUnsupported；
 * - 每次调用自动向 usage-ledger 记账，遇 429 记录冷却窗口。
 */
const os = require('os');
const cliBridge = require('./cli-subscription-bridge.cjs');
const acpRegistry = require('./acp-registry.cjs');
const acpClient = require('./acp-client.cjs');
const modelCapabilities = require('./model-capabilities.cjs');
const quotaProbe = require('./quota-probe.cjs');
const usageLedger = require('./usage-ledger.cjs');
const {
  getStableSessionId,
  stripKnownEndpointSuffix,
  parseCustomHeaders,
  applyGatewayHeaders,
} = require('../../shared/gateway-headers.cjs');
const { sanitizeProtocolText } = require('../../shared/protocol-sanitizer.cjs');
const { createStreamTagSplitter } = require('../../shared/stream-tag-splitter.cjs');

function createAbortError(message = '已由用户中止当前模型请求。') {
  const err = new Error(message);
  err.name = 'AbortError';
  err.aborted = true;
  return err;
}

function isAbortErrorLike(err) {
  return Boolean(err && (err.name === 'AbortError' || err.aborted === true || err.code === 'ABORT_ERR'));
}

function abortableSleep(ms, abortSignal = null) {
  const delay = Math.max(0, Number(ms) || 0);
  if (!delay) return Promise.resolve();
  if (abortSignal?.aborted) return Promise.reject(createAbortError('已取消本次模型执行。'));
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(createAbortError('已取消本次模型执行。'));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (abortSignal) abortSignal.removeEventListener('abort', onAbort);
      resolve();
    }, delay);
    if (abortSignal) {
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function extractSseEventError(evt) {
  if (!evt || typeof evt !== 'object') return '';
  if (evt.type === 'error' && evt.error) {
    return typeof evt.error === 'string'
      ? evt.error
      : (evt.error?.message || JSON.stringify(evt.error));
  }
  if (evt.error && !evt.choices && !evt.content && !evt.candidates && !evt.output && !evt.delta) {
    return typeof evt.error === 'string'
      ? evt.error
      : (evt.error?.message || JSON.stringify(evt.error));
  }
  return '';
}

function isStreamOptionsRejection(status, errText = '') {
  if (status !== 400 && status !== 422) return false;
  return /stream_options|include_usage|unknown field|unrecognized|extra inputs are not permitted|unsupported.*param/i.test(String(errText || ''));
}

const PROTOCOL_LABELS = {
  acp: 'ACP 标准助手协议 (stdio + MCP)',
  openai_chat: 'OpenAI Chat (/chat/completions)',
  openai_responses: 'OpenAI Responses (/responses)',
  anthropic_messages: 'Anthropic Messages (/messages)',
  gemini_native: 'Google Gemini (/models/*:generateContent)',
  cli_subscription: '本机 CLI 通道',
};

function splitBasePrefixes(baseUrl) {
  const clean = stripKnownEndpointSuffix(baseUrl);
  if (!clean) throw new Error('尚未配置服务商 Base URL。');
  const vMatch = /^(.*?)(\/v\d+(?:alpha\d*|beta\d*)?|\/api\/v\d+)$/i.exec(clean);
  if (vMatch) {
    return {
      v1Base: clean,
      rootBase: vMatch[1] || clean,
      hasExplicitVersion: true,
    };
  }
  return {
    v1Base: `${clean}/v1`,
    rootBase: clean,
    hasExplicitVersion: false,
  };
}

function buildGeminiUrls(baseUrl, model, streaming = false) {
  const cleanModel = String(model || '').replace(/^models\//i, '').trim() || 'gemini-2.5-flash';
  const clean = stripKnownEndpointSuffix(baseUrl);
  const action = streaming ? 'streamGenerateContent?alt=sse' : 'generateContent';
  if (/\/openai$/i.test(clean)) {
    const parent = clean.replace(/\/openai$/i, '');
    return [`${parent}/models/${cleanModel}:${action}`];
  }
  if (/\/v1beta$/i.test(clean) || /\/v1alpha$/i.test(clean) || /\/v1$/i.test(clean)) {
    return [`${clean}/models/${cleanModel}:${action}`];
  }
  return [`${clean}/v1beta/models/${cleanModel}:${action}`];
}

function buildChatCandidateUrls(baseUrl, model = '', preferredProtocol = 'auto', customChatPath = '') {
  const raw = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!raw && !String(customChatPath || '').trim()) throw new Error('尚未配置服务商 Base URL。');

  const { v1Base, rootBase } = splitBasePrefixes(raw || customChatPath);
  const candidates = [];
  const pushUnique = (protocol, url) => {
    if (!url || candidates.some((c) => c.protocol === protocol && c.url === url)) return;
    candidates.push({ protocol, url });
  };

  const customRaw = String(customChatPath || '').trim();
  if (customRaw) {
    const targetProto = preferredProtocol && preferredProtocol !== 'auto'
      ? preferredProtocol
      : (/\/messages$/i.test(customRaw) ? 'anthropic_messages'
        : /\/responses$/i.test(customRaw) ? 'openai_responses'
          : /:generateContent/i.test(customRaw) ? 'gemini_native'
            : 'openai_chat');
    if (/^https?:\/\//i.test(customRaw)) {
      pushUnique(targetProto, customRaw);
    } else {
      const rel = customRaw.startsWith('/') ? customRaw : `/${customRaw}`;
      pushUnique(targetProto, `${v1Base}${rel}`);
      if (rootBase !== v1Base) pushUnique(targetProto, `${rootBase}${rel}`);
    }
  }

  if (preferredProtocol && preferredProtocol !== 'auto') {
    if (preferredProtocol === 'openai_chat') {
      if (/\/chat\/completions$/i.test(raw)) pushUnique('openai_chat', raw);
      pushUnique('openai_chat', `${v1Base}/chat/completions`);
      if (rootBase !== v1Base) pushUnique('openai_chat', `${rootBase}/chat/completions`);
      return candidates;
    }
    if (preferredProtocol === 'openai_responses') {
      if (/\/responses$/i.test(raw)) pushUnique('openai_responses', raw);
      pushUnique('openai_responses', `${v1Base}/responses`);
      if (rootBase !== v1Base) pushUnique('openai_responses', `${rootBase}/responses`);
      pushUnique('openai_chat', `${v1Base}/chat/completions`);
      return candidates;
    }
    if (preferredProtocol === 'anthropic_messages') {
      if (/\/messages$/i.test(raw)) pushUnique('anthropic_messages', raw);
      const anthBase = /\/openai(\/v\d+)?$/i.test(v1Base)
        ? v1Base.replace(/\/openai(\/v\d+)?$/i, '/anthropic$1')
        : v1Base;
      pushUnique('anthropic_messages', `${anthBase}/messages`);
      if (anthBase !== v1Base) pushUnique('anthropic_messages', `${v1Base}/messages`);
      pushUnique('anthropic_messages', `${rootBase.replace(/\/openai$/i, '')}/messages`);
      if (!/api\.anthropic\.com/i.test(raw)) {
        pushUnique('openai_chat', `${v1Base}/chat/completions`);
      }
      return candidates;
    }
    if (preferredProtocol === 'gemini_native') {
      for (const u of buildGeminiUrls(raw, model, false)) pushUnique('gemini_native', u);
      return candidates;
    }
  }

  if (/\/chat\/completions$/i.test(raw)) pushUnique('openai_chat', raw);
  else if (/\/messages$/i.test(raw)) pushUnique('anthropic_messages', raw);
  else if (/\/responses$/i.test(raw)) pushUnique('openai_responses', raw);
  else if (/:(?:stream)?generateContent$/i.test(raw)) pushUnique('gemini_native', raw);

  const modelLower = String(model || '').toLowerCase();
  const isClaudeModel = /claude|anthropic/i.test(modelLower);
  const isGeminiModel = /gemini/i.test(modelLower);
  const isResponsesPreferred = /(codex|^o1\b|^o3\b|^o4\b|gpt-5)/i.test(modelLower);
  const hasExplicitOpenAiNamespace = /\/openai(?:\/v\d+)?$/i.test(stripKnownEndpointSuffix(raw));
  const isNativeGeminiHost = /generativelanguage\.googleapis\.com/i.test(raw) && !/\/openai/i.test(raw);
  const isNativeAnthropicHost = /api\.anthropic\.com/i.test(raw);

  if (isNativeGeminiHost) {
    for (const u of buildGeminiUrls(raw, model, false)) pushUnique('gemini_native', u);
    pushUnique('openai_chat', `${v1Base}/openai/chat/completions`);
    return candidates;
  }

  if (isNativeAnthropicHost) {
    pushUnique('anthropic_messages', `${v1Base}/messages`);
    pushUnique('openai_chat', `${v1Base}/chat/completions`);
    return candidates;
  }

  if (hasExplicitOpenAiNamespace) {
    if (isResponsesPreferred) {
      pushUnique('openai_responses', `${v1Base}/responses`);
      pushUnique('openai_chat', `${v1Base}/chat/completions`);
    } else {
      pushUnique('openai_chat', `${v1Base}/chat/completions`);
      pushUnique('openai_responses', `${v1Base}/responses`);
    }
    const siblingRoot = stripKnownEndpointSuffix(raw).replace(/\/openai(\/v\d+)?$/i, '');
    if (siblingRoot && siblingRoot !== raw && !/generativelanguage\.googleapis\.com/i.test(siblingRoot)) {
      if (isClaudeModel) {
        pushUnique('anthropic_messages', `${siblingRoot}/anthropic/v1/messages`);
        pushUnique('anthropic_messages', `${siblingRoot}/v1/messages`);
      }
    }
    if (isGeminiModel && /generativelanguage\.googleapis\.com/i.test(raw)) {
      for (const u of buildGeminiUrls(raw, model, false)) pushUnique('gemini_native', u);
    }
    return candidates;
  }

  if (isClaudeModel) {
    pushUnique('openai_chat', `${v1Base}/chat/completions`);
    pushUnique('anthropic_messages', `${v1Base}/messages`);
    if (rootBase !== v1Base) {
      pushUnique('openai_chat', `${rootBase}/chat/completions`);
      pushUnique('anthropic_messages', `${rootBase}/messages`);
    }
    pushUnique('openai_responses', `${v1Base}/responses`);
  } else if (isGeminiModel) {
    pushUnique('openai_chat', `${v1Base}/chat/completions`);
    for (const u of buildGeminiUrls(raw, model, false)) pushUnique('gemini_native', u);
    pushUnique('openai_responses', `${v1Base}/responses`);
  } else if (isResponsesPreferred) {
    pushUnique('openai_chat', `${v1Base}/chat/completions`);
    pushUnique('openai_responses', `${v1Base}/responses`);
    if (rootBase !== v1Base) {
      pushUnique('openai_chat', `${rootBase}/chat/completions`);
      pushUnique('openai_responses', `${rootBase}/responses`);
    }
    pushUnique('anthropic_messages', `${v1Base}/messages`);
  } else {
    pushUnique('openai_chat', `${v1Base}/chat/completions`);
    pushUnique('openai_responses', `${v1Base}/responses`);
    pushUnique('anthropic_messages', `${v1Base}/messages`);
    if (rootBase !== v1Base) {
      pushUnique('openai_chat', `${rootBase}/chat/completions`);
      pushUnique('anthropic_messages', `${rootBase}/messages`);
    }
  }

  return candidates;
}

function extractTextFromApiResponse(protocol, json) {
  if (!json || typeof json !== 'object') return '';
  if (protocol === 'gemini_native') {
    const parts = json?.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
      const visible = parts.filter((p) => p && typeof p.text === 'string' && !p.thought).map((p) => p.text);
      if (visible.length > 0) return visible.join('\n');
      return parts.filter((p) => p && typeof p.text === 'string').map((p) => p.text).join('\n');
    }
    return '';
  }
  if (protocol === 'anthropic_messages') {
    if (Array.isArray(json.content)) {
      const textBlocks = json.content
        .filter((b) => b && (b.type === 'text' || (b.type !== 'thinking' && typeof b.text === 'string')))
        .map((b) => b.text || '');
      if (textBlocks.length > 0) return textBlocks.join('\n');
    }
    return json.completion || '';
  }
  if (protocol === 'openai_responses') {
    if (typeof json.output_text === 'string' && json.output_text) return json.output_text;
    if (Array.isArray(json.output)) {
      const parts = [];
      for (const item of json.output) {
        if (Array.isArray(item?.content)) {
          for (const c of item.content) {
            if (typeof c?.text === 'string') parts.push(c.text);
          }
        } else if (typeof item?.text === 'string') {
          parts.push(item.text);
        }
      }
      if (parts.length > 0) return parts.join('\n');
    }
  }
  const msgContent = json?.choices?.[0]?.message?.content;
  if (Array.isArray(msgContent)) {
    return msgContent.map((p) => (typeof p === 'string' ? p : (p?.text || ''))).join('\n');
  }
  return String(msgContent ?? json?.choices?.[0]?.text ?? '');
}

function extractOpenAiCompatReasoning(obj) {
  if (!obj || typeof obj !== 'object') return '';
  const parts = [];
  for (const key of ['reasoning_content', 'reasoning', 'thinking', 'thought']) {
    if (typeof obj[key] === 'string' && obj[key]) {
      parts.push(obj[key]);
      break;
    }
  }
  if (parts.length === 0 && Array.isArray(obj.reasoning_details)) {
    const detailTexts = obj.reasoning_details
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          if (typeof item.text === 'string' && item.text) return item.text;
          if (typeof item.summary === 'string' && item.summary) return item.summary;
        }
        return '';
      })
      .filter(Boolean);
    if (detailTexts.length > 0) parts.push(detailTexts.join('\n'));
  }
  return parts.join('\n');
}

function extractResponsesReasoning(json) {
  if (!json || typeof json !== 'object') return '';
  const parts = [];
  if (Array.isArray(json.output)) {
    for (const item of json.output) {
      if (!item || item.type !== 'reasoning') continue;
      if (Array.isArray(item.summary)) {
        for (const s of item.summary) {
          if (typeof s === 'string' && s) parts.push(s);
          else if (typeof s?.text === 'string' && s.text) parts.push(s.text);
        }
      } else if (typeof item.summary === 'string' && item.summary) {
        parts.push(item.summary);
      }
      if (Array.isArray(item.content)) {
        for (const c of item.content) {
          if (typeof c === 'string' && c) parts.push(c);
          else if (typeof c?.text === 'string' && c.text) parts.push(c.text);
        }
      } else if (typeof item.content === 'string' && item.content) {
        parts.push(item.content);
      }
    }
  }
  if (parts.length > 0) return parts.join('\n');
  if (typeof json.reasoning_content === 'string' && json.reasoning_content) return json.reasoning_content;
  if (typeof json.reasoning === 'string' && json.reasoning) return json.reasoning;
  return '';
}

function extractReasoningFromApiResponse(protocol, json) {
  if (!json || typeof json !== 'object') return '';
  if (protocol === 'anthropic_messages' && Array.isArray(json.content)) {
    const t = json.content.filter((b) => b && b.type === 'thinking' && b.thinking).map((b) => b.thinking);
    if (t.length > 0) return t.join('\n');
  }
  if (protocol === 'gemini_native') {
    const parts = json?.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
      const th = parts.filter((p) => p && p.thought && p.text).map((p) => p.text);
      if (th.length > 0) return th.join('\n');
    }
  }
  if (protocol === 'openai_responses') {
    return extractResponsesReasoning(json);
  }
  const msg = json?.choices?.[0]?.message;
  return extractOpenAiCompatReasoning(msg);
}

function extractUsageFromApiResponse(protocol, json) {
  if (!json || typeof json !== 'object') return null;
  if (protocol === 'anthropic_messages' && json.usage) {
    return {
      inputTokens: Number(json.usage.input_tokens || 0),
      outputTokens: Number(json.usage.output_tokens || 0),
    };
  }
  if (protocol === 'gemini_native' && json.usageMetadata) {
    return {
      inputTokens: Number(json.usageMetadata.promptTokenCount || 0),
      outputTokens: Number(json.usageMetadata.candidatesTokenCount || 0),
    };
  }
  if (json.usage) {
    return {
      inputTokens: Number(json.usage.prompt_tokens ?? json.usage.input_tokens ?? 0),
      outputTokens: Number(json.usage.completion_tokens ?? json.usage.output_tokens ?? 0),
    };
  }
  if (json.response?.usage) {
    return {
      inputTokens: Number(json.response.usage.input_tokens ?? json.response.usage.prompt_tokens ?? 0),
      outputTokens: Number(json.response.usage.output_tokens ?? json.response.usage.completion_tokens ?? 0),
    };
  }
  return null;
}

function extractInlineThinkTag(text) {
  const raw = String(text || '');
  const parts = [];
  const re = /<think>([\s\S]*?)(?:<\/think>|$)/gi;
  let m;
  while ((m = re.exec(raw)) !== null) {
    if (m[1]) parts.push(m[1].trim());
  }
  return parts.join('\n');
}

function parseDsmlToolCalls(text) {
  const raw = String(text || '');
  if (!/<[|｜]\s*DSML\s*[|｜]/i.test(raw)) return [];
  const results = [];
  const invokeRe = /<[|｜]\s*DSML\s*[|｜]\s*invoke\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/[|｜]\s*DSML\s*[|｜]\s*invoke>/gi;
  let m;
  while ((m = invokeRe.exec(raw)) !== null) {
    const toolName = String(m[1] || '').trim();
    const body = m[2] || '';
    const args = {};
    const paramRe = /<[|｜]\s*DSML\s*[|｜]\s*parameter\s+name="([^"]+)"(?:\s+string="(true|false)")?[^>]*>([\s\S]*?)<\/[|｜]\s*DSML\s*[|｜]\s*parameter>/gi;
    let pm;
    while ((pm = paramRe.exec(body)) !== null) {
      const pName = String(pm[1] || '').trim();
      const isString = pm[2] === 'true';
      let pVal = (pm[3] || '').trim();
      if (pVal.startsWith('{') || pVal.startsWith('[')) {
        try {
          const parsedObj = JSON.parse(pVal);
          if (parsedObj !== null && typeof parsedObj === 'object') pVal = parsedObj;
        } catch {}
      } else if (!isString && /^(true|false|-?\d+(\.\d+)?)$/i.test(pVal)) {
        try { pVal = JSON.parse(pVal); } catch {}
      }
      if (pName) args[pName] = pVal;
    }
    if (toolName) {
      results.push({
        id: `dsml_${results.length + 1}_${Date.now().toString(36)}`,
        name: toolName,
        args,
      });
    }
  }
  return results;
}

function parseToolArgsStrict(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return { args: {}, rawArgs: '', argsParseError: '' };
  }
  if (typeof raw === 'object') {
    if (Array.isArray(raw)) {
      return {
        args: {},
        rawArgs: JSON.stringify(raw),
        argsParseError: '工具参数必须为 JSON 对象，不能是数组。',
      };
    }
    return { args: raw, rawArgs: '', argsParseError: '' };
  }
  const str = String(raw);
  const trimmed = str.trim();
  if (!trimmed) {
    return { args: {}, rawArgs: str, argsParseError: '' };
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        args: {},
        rawArgs: str,
        argsParseError: '工具参数必须为合法 JSON 对象，当前解析结果不是对象。',
      };
    }
    return { args: parsed, rawArgs: str, argsParseError: '' };
  } catch (err) {
    return {
      args: {},
      rawArgs: str,
      argsParseError: `工具参数 JSON 解析失败（可能被截断或格式非法）：${err?.message || '无效 JSON'}`,
    };
  }
}

function buildToolCallRecord(id, name, rawArgsInput) {
  const parsed = parseToolArgsStrict(rawArgsInput);
  if (parsed.argsParseError) {
    return {
      id,
      name,
      args: {},
      rawArgs: parsed.rawArgs,
      argsParseError: parsed.argsParseError,
    };
  }
  return {
    id,
    name,
    args: parsed.args,
  };
}

function extractToolCallsFromApiResponse(protocol, json) {
  if (!json || typeof json !== 'object') return [];
  const out = [];

  if (protocol === 'anthropic_messages' && Array.isArray(json.content)) {
    for (const blk of json.content) {
      if (blk && blk.type === 'tool_use' && blk.name) {
        out.push(buildToolCallRecord(blk.id || `toolu_${out.length + 1}`, blk.name, blk.input));
      }
    }
    return out;
  }

  if (protocol === 'gemini_native') {
    const parts = json?.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
      for (const p of parts) {
        if (p?.functionCall?.name) {
          out.push(buildToolCallRecord(`gem_fc_${out.length + 1}`, p.functionCall.name, p.functionCall.args));
        }
      }
    }
    return out;
  }

  if (protocol === 'openai_responses' && Array.isArray(json.output)) {
    for (const item of json.output) {
      if (item?.type === 'function_call' && item.name) {
        out.push(buildToolCallRecord(item.call_id || item.id || `resp_fc_${out.length + 1}`, item.name, item.arguments));
      }
    }
    if (out.length > 0) return out;
  }

  const tc = json?.choices?.[0]?.message?.tool_calls;
  if (Array.isArray(tc)) {
    for (const c of tc) {
      const fnName = c?.function?.name || c?.name;
      if (fnName) {
        out.push(buildToolCallRecord(c.id || `call_${out.length + 1}`, fnName, c?.function?.arguments ?? c?.arguments));
      }
    }
  }
  return out;
}

function parseSingleSseEvent(protocol, evt, state = null) {
  let content = '';
  let reasoning = '';
  let modelUsed = evt?.model || evt?.response?.model || '';
  const toolDeltas = [];
  let isTextDelta = false;
  let isFallbackContent = false;
  const usage = extractUsageFromApiResponse(protocol, evt);

  if (protocol === 'openai_chat') {
    const dObj = evt?.choices?.[0]?.delta;
    const deltaReasoning = extractOpenAiCompatReasoning(dObj);
    if (deltaReasoning) reasoning += deltaReasoning;
    const delta = dObj?.content;
    if (typeof delta === 'string') content += delta;
    else if (Array.isArray(delta)) delta.forEach((p) => { if (typeof p?.text === 'string') content += p.text; });
    if (Array.isArray(dObj?.tool_calls)) {
      for (const tc of dObj.tool_calls) {
        toolDeltas.push({
          index: typeof tc.index === 'number' ? tc.index : 0,
          id: tc.id || '',
          name: tc.function?.name || '',
          argumentsDelta: tc.function?.arguments || '',
        });
      }
    }
    const msgFallback = evt?.choices?.[0]?.message;
    if (!delta && typeof msgFallback?.content === 'string') content += msgFallback.content;
    if (!reasoning) {
      const fbReasoning = extractOpenAiCompatReasoning(msgFallback);
      if (fbReasoning) reasoning += fbReasoning;
    }
    if (Array.isArray(msgFallback?.tool_calls)) {
      msgFallback.tool_calls.forEach((tc, idx) => {
        toolDeltas.push({
          index: idx,
          id: tc.id || `call_${idx + 1}`,
          name: tc.function?.name || '',
          argumentsDelta: tc.function?.arguments || '',
          replaceArgs: true,
        });
      });
    }
  } else if (protocol === 'openai_responses') {
    const alreadyHasDelta = Boolean(state && (state.hasReceivedDelta || state.hasTextDelta));
    const alreadyHasFallback = Boolean(state && state.hasFallbackText);
    const alreadyHasReasoningDelta = Boolean(state && state.hasReasoningDelta);
    const alreadyHasFallbackReasoning = Boolean(state && state.hasFallbackReasoning);
    if (evt?.type === 'response.output_text.delta' && typeof evt.delta === 'string') {
      content += evt.delta;
      if (evt.delta.length > 0) {
        isTextDelta = true;
        if (state) {
          state.hasReceivedDelta = true;
          state.hasTextDelta = true;
        }
      }
    } else if (evt?.type === 'response.output_text.done' && typeof evt.text === 'string') {
      if (!alreadyHasDelta && !alreadyHasFallback && evt.text) {
        content += evt.text;
        isFallbackContent = true;
        if (state) state.hasFallbackText = true;
      }
    } else if (
      (evt?.type === 'response.reasoning_summary_text.delta' || evt?.type === 'response.reasoning_text.delta')
      && typeof evt.delta === 'string'
    ) {
      reasoning += evt.delta;
      if (evt.delta.length > 0 && state) {
        state.hasReasoningDelta = true;
      }
    } else if (
      (evt?.type === 'response.reasoning_summary_text.done' || evt?.type === 'response.reasoning_text.done')
      && typeof evt.text === 'string'
    ) {
      if (!alreadyHasReasoningDelta && !alreadyHasFallbackReasoning && evt.text) {
        reasoning += evt.text;
        if (state) state.hasFallbackReasoning = true;
      }
    } else if (evt?.type === 'response.output_item.added' && evt.item?.type === 'function_call') {
      toolDeltas.push({
        index: typeof evt.output_index === 'number' ? evt.output_index : 0,
        id: evt.item.call_id || evt.item.id || '',
        name: evt.item.name || '',
        argumentsDelta: '',
      });
    } else if (evt?.type === 'response.function_call_arguments.delta' && typeof evt.delta === 'string') {
      toolDeltas.push({
        index: typeof evt.output_index === 'number' ? evt.output_index : 0,
        id: evt.item_id || '',
        name: evt.name || '',
        argumentsDelta: evt.delta,
      });
    } else if (evt?.type === 'response.completed' && evt.response) {
      if (!alreadyHasDelta && !alreadyHasFallback) {
        const fallbackTxt = extractTextFromApiResponse('openai_responses', evt.response);
        if (fallbackTxt) {
          content += fallbackTxt;
          isFallbackContent = true;
          if (state) state.hasFallbackText = true;
        }
      }
      if (!alreadyHasReasoningDelta && !alreadyHasFallbackReasoning) {
        const fallbackReason = extractResponsesReasoning(evt.response);
        if (fallbackReason) {
          reasoning += fallbackReason;
          if (state) state.hasFallbackReasoning = true;
        }
      }
      extractToolCallsFromApiResponse('openai_responses', evt.response).forEach((tc, idx) => {
        toolDeltas.push({
          index: idx,
          id: tc.id,
          name: tc.name,
          argumentsDelta: tc.argsParseError ? tc.rawArgs : JSON.stringify(tc.args),
          replaceArgs: true,
        });
      });
    }
  } else if (protocol === 'anthropic_messages') {
    if (evt?.type === 'message_start' && evt.message?.model) modelUsed = evt.message.model;
    if (evt?.type === 'content_block_start' && evt.content_block?.type === 'tool_use') {
      toolDeltas.push({
        index: typeof evt.index === 'number' ? evt.index : 0,
        id: evt.content_block.id || '',
        name: evt.content_block.name || '',
        argumentsDelta: '',
      });
    }
    if (evt?.type === 'content_block_delta') {
      if (evt.delta?.type === 'text_delta' && typeof evt.delta.text === 'string') content += evt.delta.text;
      if (evt.delta?.type === 'thinking_delta' && typeof evt.delta.thinking === 'string') reasoning += evt.delta.thinking;
      if (evt.delta?.type === 'input_json_delta' && typeof evt.delta.partial_json === 'string') {
        toolDeltas.push({
          index: typeof evt.index === 'number' ? evt.index : 0,
          id: '',
          name: '',
          argumentsDelta: evt.delta.partial_json,
        });
      }
    }
  } else if (protocol === 'gemini_native') {
    const parts = evt?.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
      for (const p of parts) {
        if (!p) continue;
        if (p.functionCall?.name) {
          toolDeltas.push({
            index: toolDeltas.length,
            id: `gem_fc_${toolDeltas.length + 1}`,
            name: p.functionCall.name,
            argumentsDelta: JSON.stringify(p.functionCall.args || {}),
            replaceArgs: true,
          });
        } else if (typeof p.text === 'string') {
          if (p.thought) reasoning += p.text;
          else content += p.text;
        }
      }
    }
  }
  return { content, reasoning, modelUsed, toolDeltas, isTextDelta, isFallbackContent, usage };
}

function finalizeSseToolCalls(toolAccMap) {
  const out = [];
  const sorted = [...toolAccMap.entries()].sort((a, b) => a[0] - b[0]);
  for (const [idx, item] of sorted) {
    if (!item.name) continue;
    out.push(buildToolCallRecord(item.id || `call_${idx + 1}`, item.name, item.rawArgs));
  }
  return out;
}

function parseSseResponseText(protocol, rawSse) {
  const lines = String(rawSse || '').split(/\r?\n/);
  const chunks = [];
  const reasoningChunks = [];
  const toolMap = new Map();
  let modelUsed = '';
  let usage = null;
  const sseState = { hasReceivedDelta: false, hasTextDelta: false, hasFallbackText: false };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || !line.startsWith('data:')) continue;
    const dataStr = line.slice(5).trim();
    if (!dataStr || dataStr === '[DONE]') continue;
    let evt;
    try { evt = JSON.parse(dataStr); } catch { continue; }
    const parsed = parseSingleSseEvent(protocol, evt, sseState);
    if (parsed.modelUsed) modelUsed = parsed.modelUsed;
    if (parsed.content) chunks.push(parsed.content);
    if (parsed.reasoning) reasoningChunks.push(parsed.reasoning);
    if (parsed.usage) {
      usage = {
        inputTokens: Math.max(usage?.inputTokens || 0, parsed.usage.inputTokens || 0),
        outputTokens: Math.max(usage?.outputTokens || 0, parsed.usage.outputTokens || 0),
      };
    }
    if (Array.isArray(parsed.toolDeltas)) {
      for (const td of parsed.toolDeltas) {
        const cur = toolMap.get(td.index) || { id: '', name: '', rawArgs: '' };
        if (td.id) cur.id = td.id;
        if (td.name) cur.name = td.name;
        if (td.argumentsDelta) cur.rawArgs = td.replaceArgs ? td.argumentsDelta : (cur.rawArgs + td.argumentsDelta);
        toolMap.set(td.index, cur);
      }
    }
  }

  const joinedContent = chunks.join('');
  const inlineReasoning = extractInlineThinkTag(joinedContent);
  const fullReasoning = [reasoningChunks.join(''), inlineReasoning].filter(Boolean).join('\n').trim();
  const nativeCalls = finalizeSseToolCalls(toolMap);
  const dsmlCalls = nativeCalls.length === 0 ? parseDsmlToolCalls(joinedContent) : [];

  return {
    content: stripReasoningTags(joinedContent),
    reasoning: fullReasoning,
    toolCalls: nativeCalls.length > 0 ? nativeCalls : dsmlCalls,
    modelUsed,
    usage,
  };
}

/**
 * 向后兼容导出：改用 O(1) 状态机分流器，彻底根治 <｜/JSON 代码块/普通 "{" 吞字与 O(N^2) 正则退化。
 * 流式热路径 consumeStreamingBody 不再调用本函数，而是直接持有单一 splitter 实例。
 */
function sanitizeAgentStreamChunk(accRaw) {
  const input = String(accRaw || '');
  if (!input) return '';
  const splitter = createStreamTagSplitter({ suppressLegacyProtocolTags: true });
  let out = '';
  splitter.push(input, (ev) => {
    if (ev.type === 'text' && ev.delta) out += ev.delta;
  });
  return out;
}

async function consumeStreamingBody(protocol, res, onStreamDelta, {
  sanitizeAgentStream = false,
  suppressLegacyProtocolTags = false,
  streamIdleTimeoutMs = 45000,
  abortSignal = null,
  onActivity = null,
} = {}) {
  const useLegacyProtoSuppress = Boolean(suppressLegacyProtocolTags);
  const splitter = createStreamTagSplitter({ suppressLegacyProtocolTags: useLegacyProtoSuppress });

  let accContent = '';
  let accReasoning = '';
  const emitSplitterEvent = (ev) => {
    if (!ev || !ev.delta) return;
    if (ev.type === 'thinking') {
      accReasoning += ev.delta;
      onStreamDelta?.({ type: 'thinking', delta: ev.delta });
    } else if (ev.type === 'text') {
      accContent += ev.delta;
      onStreamDelta?.({ type: 'text', delta: ev.delta });
    }
  };

  if (!res.body || typeof res.body.getReader !== 'function') {
    const txt = await res.text();
    const parsed = parseSseResponseText(protocol, txt);
    if (parsed.reasoning) {
      accReasoning += parsed.reasoning;
      onStreamDelta?.({ type: 'thinking', delta: parsed.reasoning });
    }
    if (parsed.content) {
      splitter.push(parsed.content, emitSplitterEvent);
      splitter.flush(emitSplitterEvent);
    }
    return {
      ...parsed,
      content: (accContent || parsed.content || '').trim(),
      reasoning: (accReasoning || parsed.reasoning || '').trim(),
      rawText: txt,
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let rawAll = '';
  const toolMap = new Map();
  let modelUsed = '';
  let usage = null;
  let streamFatalErr = null;
  const sseState = { hasReceivedDelta: false, hasTextDelta: false, hasFallbackText: false };

  const processLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line || !line.startsWith('data:')) return;
    const dataStr = line.slice(5).trim();
    if (!dataStr || dataStr === '[DONE]') return;
    let evt;
    try {
      evt = JSON.parse(dataStr);
    } catch {
      return;
    }
    const sseErrMsg = extractSseEventError(evt);
    if (sseErrMsg) {
      const err = new Error(`模型流式网关返回错误：${String(sseErrMsg).slice(0, 240)}`);
      err.isSseError = true;
      err.errorCode = 'SSE_ERROR';
      streamFatalErr = err;
      throw err;
    }
    const piece = parseSingleSseEvent(protocol, evt, sseState);
    if (piece.modelUsed) modelUsed = piece.modelUsed;
    if (piece.usage) {
      usage = {
        inputTokens: Math.max(usage?.inputTokens || 0, piece.usage.inputTokens || 0),
        outputTokens: Math.max(usage?.outputTokens || 0, piece.usage.outputTokens || 0),
      };
    }
    if (piece.reasoning) {
      accReasoning += piece.reasoning;
      onStreamDelta?.({ type: 'thinking', delta: piece.reasoning });
    }
    if (Array.isArray(piece.toolDeltas) && piece.toolDeltas.length > 0) {
      for (const td of piece.toolDeltas) {
        const cur = toolMap.get(td.index) || { id: '', name: '', rawArgs: '', argsBytes: 0 };
        if (td.id) cur.id = td.id;
        if (td.name) cur.name = td.name;
        const deltaStr = typeof td.argumentsDelta === 'string' ? td.argumentsDelta : '';
        if (deltaStr) {
          if (td.replaceArgs) {
            cur.rawArgs = deltaStr;
            cur.argsBytes = Buffer.byteLength(deltaStr, 'utf8');
          } else {
            cur.rawArgs += deltaStr;
            cur.argsBytes += Buffer.byteLength(deltaStr, 'utf8');
          }
        }
        toolMap.set(td.index, cur);
        onStreamDelta?.({
          type: 'tool_delta',
          toolCallIndex: td.index,
          index: td.index,
          toolCallId: cur.id || `call_${td.index + 1}`,
          id: cur.id || `call_${td.index + 1}`,
          toolName: cur.name || '',
          name: cur.name || '',
          argsBytes: cur.argsBytes,
          delta: deltaStr,
        });
      }
    }
    if (piece.content) {
      splitter.push(piece.content, emitSplitterEvent);
    }
  };

  const idleLimit = Math.max(1500, Number(streamIdleTimeoutMs) || 45000);
  try {
    while (true) {
      if (abortSignal?.aborted) {
        const abortErr = createAbortError('已由用户中止当前模型请求。');
        try { await reader.cancel(abortErr); } catch {}
        throw abortErr;
      }
      let idleTimer = null;
      let onOuterAbort = null;
      const readWithIdle = Promise.race([
        reader.read(),
        new Promise((_, reject) => {
          idleTimer = setTimeout(() => {
            const stallErr = new Error(`模型流式响应连续 ${Math.round(idleLimit / 1000)} 秒未输出新内容，确认连接已卡住（Stall）`);
            stallErr.name = 'TimeoutError';
            stallErr.isStalled = true;
            try { reader.cancel(stallErr); } catch {}
            reject(stallErr);
          }, idleLimit);
          if (abortSignal) {
            onOuterAbort = () => {
              const abortErr = createAbortError('已由用户中止当前模型请求。');
              try { reader.cancel(abortErr); } catch {}
              reject(abortErr);
            };
            abortSignal.addEventListener('abort', onOuterAbort, { once: true });
          }
        }),
      ]);
      let value;
      let done;
      try {
        ({ value, done } = await readWithIdle);
      } finally {
        if (idleTimer) clearTimeout(idleTimer);
        if (abortSignal && onOuterAbort) abortSignal.removeEventListener('abort', onOuterAbort);
      }
      if (done) break;
      onActivity?.();
      const chunkStr = decoder.decode(value, { stream: true });
      rawAll += chunkStr;
      buffer += chunkStr;
      let nlIdx;
      while ((nlIdx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nlIdx);
        buffer = buffer.slice(nlIdx + 1);
        processLine(line);
      }
    }
    const decodedTail = decoder.decode();
    if (decodedTail) {
      rawAll += decodedTail;
      buffer += decodedTail;
    }
    if (buffer.trim()) processLine(buffer);
    // 流结束必 flush 尾部缓冲，彻底杜绝最后一个字符/未闭合标签前缀永久丢失。
    splitter.flush(emitSplitterEvent);
  } catch (err) {
    try { await reader.cancel(err); } catch {}
    if (streamFatalErr) throw streamFatalErr;
    throw err;
  } finally {
    try { reader.releaseLock(); } catch {}
  }

  // 兼容：若关闭旧协议抑制导致 accContent 含有完整的 DSML 文本，仍按原生优先、DSML 兜底解析工具调用。
  const nativeCalls = finalizeSseToolCalls(toolMap);
  const dsmlCalls = nativeCalls.length === 0 ? parseDsmlToolCalls(accContent) : [];

  return {
    content: accContent.trim(),
    reasoning: accReasoning.trim(),
    toolCalls: nativeCalls.length > 0 ? nativeCalls : dsmlCalls,
    modelUsed,
    usage,
    rawText: rawAll,
  };
}

function stripReasoningTags(text) {
  return String(text || '').replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim();
}

function stripProtocolMarkers(text, { trim = true } = {}) {
  let s = sanitizeProtocolText(text);
  s = s.replace(/```(?:json)?\s*\{\s*"(?:thoughtSummary|tool|action)"[\s\S]*?```/gi, '');
  s = s.replace(/\n{3,}/g, '\n\n');
  return trim ? s.trim() : s;
}

function extractJsonObject(text) {
  const raw = stripReasoningTags(text);
  if (!raw) return null;
  const fencedMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const candidate = fencedMatch ? fencedMatch[1].trim() : raw;
  try {
    return JSON.parse(candidate);
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * 规范化多轮工具调用历史（覆盖并行多工具、中断缺失返回、孤立 tool 返回、重放与续跑）：
 * - 完整保留全部有效 user/assistant 文本上下文（绝不删历史）；
 * - 仅确保每个 assistant.toolCalls 的 id 都有一一对应的 tool 返回（缺失时补齐中断占位），并隔离没有前置声明的孤立 tool 消息，防止各协议报 HTTP 400 INVALID_ARGUMENT。
 */
function normalizeToolCallMessageHistory(messages = []) {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  const out = [];
  const usedIds = new Set();
  let autoIdSeq = 0;

  let i = 0;
  while (i < messages.length) {
    const m = messages[i];
    if (!m || !m.role || m.role === 'system') {
      i += 1;
      continue;
    }

    if (m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
      const normalizedCalls = m.toolCalls
        .filter((tc) => tc && typeof tc === 'object' && String(tc.name || '').trim())
        .map((tc) => {
          let cid = String(tc.id || '').trim();
          if (!cid || usedIds.has(cid)) {
            autoIdSeq += 1;
            cid = `call_norm_${autoIdSeq}`;
          }
          usedIds.add(cid);
          return {
            ...tc,
            id: cid,
            name: String(tc.name).trim(),
            args: (tc.args && typeof tc.args === 'object') ? tc.args : {},
          };
        });

      if (normalizedCalls.length === 0) {
        if (m.content) out.push({ role: 'assistant', content: String(m.content) });
        i += 1;
        continue;
      }

      // 收集紧随该 assistant 之后的一批 tool 返回，按 id 匹配
      const toolResponsesById = new Map();
      let j = i + 1;
      while (j < messages.length && messages[j] && messages[j].role === 'tool') {
        const tm = messages[j];
        const tid = String(tm.toolCallId || tm.id || '').trim();
        if (tid && normalizedCalls.some((c) => c.id === tid) && !toolResponsesById.has(tid)) {
          toolResponsesById.set(tid, tm);
        }
        j += 1;
      }

      out.push({
        ...m,
        role: 'assistant',
        toolCalls: normalizedCalls,
      });

      for (const tc of normalizedCalls) {
        const matched = toolResponsesById.get(tc.id);
        if (matched) {
          out.push({
            ...matched,
            role: 'tool',
            toolCallId: tc.id,
            name: matched.name || tc.name,
            content: typeof matched.content === 'string' ? matched.content : JSON.stringify(matched.content || { ok: true }),
          });
        } else {
          out.push({
            role: 'tool',
            toolCallId: tc.id,
            name: tc.name,
            content: JSON.stringify({
              ok: false,
              interrupted: true,
              message: '该工具调用因中断或续跑未返回结果，请保留已完成上下文并勿盲目重复执行已完成操作。',
            }),
          });
        }
      }

      i = j;
      continue;
    }

    // 跳过孤立的 tool 消息（没有前置匹配的 assistant.toolCalls），防止 400
    if (m.role === 'tool') {
      i += 1;
      continue;
    }

    out.push(m);
    i += 1;
  }

  return out;
}

const GEMINI_ALLOWED_SCHEMA_KEYS = new Set([
  'type', 'description', 'enum', 'items', 'properties', 'required', 'nullable', 'format',
]);

function sanitizeSchemaForGemini(schema) {
  if (!schema || typeof schema !== 'object') return { type: 'object', properties: {} };
  if (Array.isArray(schema)) return schema.map((x) => sanitizeSchemaForGemini(x));
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (!GEMINI_ALLOWED_SCHEMA_KEYS.has(k)) continue;
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const cleanProps = {};
      for (const [pk, pv] of Object.entries(v)) {
        cleanProps[pk] = sanitizeSchemaForGemini(pv);
      }
      out.properties = cleanProps;
    } else if (k === 'items' && v && typeof v === 'object') {
      out.items = sanitizeSchemaForGemini(v);
    } else if (k === 'required' && Array.isArray(v)) {
      out.required = v.filter((r) => typeof r === 'string' && r);
    } else {
      out[k] = v;
    }
  }
  if (!out.type && out.properties) out.type = 'object';
  if (out.type === 'object' && !out.properties) {
    out.properties = {};
  }
  if (out.required && out.properties) {
    out.required = out.required.filter((r) => Object.prototype.hasOwnProperty.call(out.properties, r));
    if (out.required.length === 0) delete out.required;
  }
  return out;
}

function mapMessagesForGemini(userPrompt, messages = null) {
  const normalized = normalizeToolCallMessageHistory(messages);
  if (normalized.length === 0) {
    return [{ role: 'user', parts: [{ text: String(userPrompt || '') }] }];
  }
  // 无工具历史时保留单条 user 多 part 映射（兼容既有 UX-05 分段契约与普通多轮/引导）；
  // 一旦含工具调用或返回，立即升级为严格交替 user/model + functionCall/functionResponse 防 HTTP 400。
  const hasAnyTool = normalized.some((m) => (m.role === 'tool') || (Array.isArray(m.toolCalls) && m.toolCalls.length > 0));
  if (!hasAnyTool) {
    const parts = [];
    for (const m of normalized) {
      const rolePrefix = m.role === 'assistant' ? '[Assistant]\n' : '';
      const text = `${rolePrefix}${String(m.content || '')}`.trim();
      if (text) parts.push({ text });
      if (Array.isArray(m.images) && m.images.length > 0) {
        for (const imgUrl of m.images.slice(0, 4)) {
          const match = /^data:(image\/[^;]+);base64,(.+)$/i.exec(String(imgUrl || ''));
          if (match) parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
        }
      }
    }
    return [{ role: 'user', parts: parts.length > 0 ? parts : [{ text: String(userPrompt || '') }] }];
  }
  const contents = [];
  const pushTurn = (role, parts) => {
    const validParts = (Array.isArray(parts) ? parts : []).filter(Boolean);
    if (validParts.length === 0) return;
    const prev = contents[contents.length - 1];
    if (prev && prev.role === role) {
      prev.parts.push(...validParts);
    } else {
      contents.push({ role, parts: validParts });
    }
  };

  for (const m of normalized) {
    if (m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
      const parts = [];
      if (m.content) parts.push({ text: String(m.content) });
      for (const tc of m.toolCalls) {
        const callPart = {
          functionCall: {
            name: tc.name,
            args: (tc.args && typeof tc.args === 'object' && !Array.isArray(tc.args)) ? tc.args : {},
          },
        };
        if (tc.thoughtSignature) callPart.thoughtSignature = String(tc.thoughtSignature);
        parts.push(callPart);
      }
      pushTurn('model', parts);
    } else if (m.role === 'tool') {
      let respObj;
      if (typeof m.content === 'string') {
        try {
          const parsed = JSON.parse(m.content);
          respObj = (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
            ? parsed
            : { result: parsed };
        } catch {
          respObj = { result: m.content };
        }
      } else if (m.content && typeof m.content === 'object' && !Array.isArray(m.content)) {
        respObj = m.content;
      } else {
        respObj = { result: m.content ?? null };
      }
      pushTurn('user', [{
        functionResponse: {
          name: m.name || 'tool',
          response: respObj,
        },
      }]);
    } else if (Array.isArray(m.images) && m.images.length > 0) {
      const parts = [{ text: String(m.content || '') }];
      for (const imgUrl of m.images.slice(0, 4)) {
        const match = /^data:(image\/[^;]+);base64,(.+)$/i.exec(String(imgUrl || ''));
        if (match) parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
      }
      pushTurn(m.role === 'assistant' ? 'model' : 'user', parts);
    } else {
      pushTurn(m.role === 'assistant' ? 'model' : 'user', [{ text: String(m.content || '') }]);
    }
  }

  return contents.length > 0 ? contents : [{ role: 'user', parts: [{ text: String(userPrompt || '') }] }];
}

function mapMessagesForOpenAiResponses(userPrompt, messages = null) {
  const normalized = normalizeToolCallMessageHistory(messages);
  if (normalized.length === 0) return String(userPrompt || '');
  const hasAnyTool = normalized.some((m) => (m.role === 'tool') || (Array.isArray(m.toolCalls) && m.toolCalls.length > 0));
  const hasAnyImages = normalized.some((m) => Array.isArray(m.images) && m.images.length > 0);
  if (!hasAnyTool && !hasAnyImages) {
    return normalized.map((m) => {
      const roleTag = m.role === 'user' ? '[User]' : `[${m.role}]`;
      return `${roleTag}\n${String(m.content || '')}`;
    }).join('\n\n---\n\n');
  }
  const input = [];
  for (const m of normalized) {
    if (m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
      if (m.content) {
        input.push({ role: 'assistant', content: String(m.content) });
      }
      for (const tc of m.toolCalls) {
        input.push({
          type: 'function_call',
          call_id: tc.id,
          name: tc.name,
          arguments: typeof tc.args === 'string' ? tc.args : JSON.stringify(tc.args || {}),
        });
      }
    } else if (m.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: m.toolCallId || m.id || 'call_1',
        output: typeof m.content === 'string' ? m.content : JSON.stringify(m.content || {}),
      });
    } else if (Array.isArray(m.images) && m.images.length > 0) {
      const parts = [{ type: 'input_text', text: String(m.content || '') }];
      for (const imgUrl of m.images.slice(0, 4)) {
        if (imgUrl) parts.push({ type: 'input_image', image_url: imgUrl });
      }
      input.push({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: parts,
      });
    } else {
      input.push({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: String(m.content || ''),
      });
    }
  }
  return input;
}

function mapMessagesForOpenAiChat(systemPrompt, userPrompt, messages = null) {
  const out = [];
  if (systemPrompt) out.push({ role: 'system', content: systemPrompt });
  const normalized = normalizeToolCallMessageHistory(messages);
  if (normalized.length > 0) {
    for (const m of normalized) {
      if (m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
        out.push({
          role: 'assistant',
          content: m.content || null,
          tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: typeof tc.args === 'string' ? tc.args : JSON.stringify(tc.args || {}) },
          })),
        });
      } else if (m.role === 'tool') {
        out.push({
          role: 'tool',
          tool_call_id: m.toolCallId || m.id || 'call_1',
          content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content || {}),
        });
      } else if (Array.isArray(m.images) && m.images.length > 0) {
        const parts = [{ type: 'text', text: String(m.content || '') }];
        for (const imgUrl of m.images.slice(0, 4)) {
          if (imgUrl) parts.push({ type: 'image_url', image_url: { url: imgUrl } });
        }
        out.push({ role: m.role, content: parts });
      } else {
        out.push({ role: m.role, content: String(m.content || '') });
      }
    }
    return out;
  }
  out.push({ role: 'user', content: userPrompt || '' });
  return out;
}

function mapMessagesForAnthropic(userPrompt, messages = null) {
  const normalized = normalizeToolCallMessageHistory(messages);
  if (normalized.length === 0) {
    return [{ role: 'user', content: userPrompt || '' }];
  }
  const out = [];
  for (const m of normalized) {
    if (m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
      const blocks = [];
      if (m.content) blocks.push({ type: 'text', text: String(m.content) });
      for (const tc of m.toolCalls) {
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.args || {} });
      }
      out.push({ role: 'assistant', content: blocks });
    } else if (m.role === 'tool') {
      const prev = out[out.length - 1];
      const block = {
        type: 'tool_result',
        tool_use_id: m.toolCallId || m.id || 'call_1',
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content || {}),
      };
      if (prev && prev.role === 'user' && Array.isArray(prev.content)) {
        prev.content.push(block);
      } else {
        out.push({ role: 'user', content: [block] });
      }
    } else if (Array.isArray(m.images) && m.images.length > 0) {
      const blocks = [];
      for (const imgUrl of m.images.slice(0, 4)) {
        const match = /^data:(image\/[^;]+);base64,(.+)$/i.exec(String(imgUrl || ''));
        if (match) {
          blocks.push({ type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } });
        }
      }
      blocks.push({ type: 'text', text: String(m.content || '') });
      out.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: blocks });
    } else {
      out.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') });
    }
  }
  return out.length > 0 ? out : [{ role: 'user', content: userPrompt || '' }];
}

function stripThinkingFieldsFromPayload(protocol, payload) {
  const clone = { ...payload };
  delete clone.reasoning_effort;
  delete clone.reasoning;
  delete clone.thinking;
  if (protocol === 'gemini_native' && clone.generationConfig) {
    const gc = { ...clone.generationConfig };
    delete gc.thinkingConfig;
    clone.generationConfig = gc;
  }
  return clone;
}

function buildProtocolPayloads({
  protocol,
  model,
  providerId = '',
  thoughtLevel = '',
  systemPrompt,
  userPrompt,
  messages = null,
  tools = null,
  expectJson,
  preferStream = false,
  maxTokens = 0,
}) {
  const isReasoningModel = /(^o1\b|^o3\b|^o4\b|reasoner|-r1\b|gpt-5)/i.test(String(model || ''));
  const hasTools = Array.isArray(tools) && tools.length > 0;
  const orderVariants = (nonStreamList, streamItem) => (preferStream ? [streamItem, ...nonStreamList] : [...nonStreamList, streamItem]);
  const thinkingParams = thoughtLevel
    ? modelCapabilities.buildApiThinkingParams({ protocol, providerId, modelId: model, thoughtLevel })
    : null;

  const resolveToolSchema = (tool) => (
    tool?.parameters && typeof tool.parameters === 'object'
      ? tool.parameters
      : (tool?.inputSchema && typeof tool.inputSchema === 'object'
        ? tool.inputSchema
        : { type: 'object', properties: {} })
  );

  if (protocol === 'anthropic_messages') {
    const resolvedMaxTokens = Number(maxTokens) > 0 ? Math.floor(Number(maxTokens)) : 8192;
    const base = {
      model,
      max_tokens: resolvedMaxTokens,
      ...(thinkingParams ? thinkingParams : { temperature: 0.7 }),
      system: systemPrompt || 'You are a helpful director assistant.',
      messages: mapMessagesForAnthropic(userPrompt, messages),
      ...(hasTools
        ? {
            tools: tools.map((t) => ({
              name: t.name,
              description: t.description || '',
              input_schema: resolveToolSchema(t),
            })),
          }
        : {}),
    };
    return orderVariants([base], { ...base, stream: true });
  }
  if (protocol === 'openai_responses') {
    const inputPayload = mapMessagesForOpenAiResponses(userPrompt, messages);
    const base = {
      model,
      instructions: systemPrompt || '',
      input: inputPayload,
      ...(thinkingParams || {}),
      ...(hasTools
        ? {
            tools: tools.map((t) => ({
              type: 'function',
              name: t.name,
              description: t.description || '',
              parameters: resolveToolSchema(t),
            })),
          }
        : {}),
    };
    return orderVariants([base], { ...base, stream: true });
  }
  if (protocol === 'gemini_native') {
    const contents = mapMessagesForGemini(userPrompt, messages);
    const base = {
      contents,
      ...(systemPrompt ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
      ...(hasTools ? {
        tools: [{
          functionDeclarations: tools.map((t) => ({
            name: t.name,
            description: t.description || '',
            parameters: sanitizeSchemaForGemini(resolveToolSchema(t)),
          })),
        }],
      } : {}),
      generationConfig: {
        temperature: 0.7,
        ...(thinkingParams || {}),
      },
    };
    return orderVariants([base], { ...base, __geminiStream: true });
  }

  const chatMessages = mapMessagesForOpenAiChat(systemPrompt, userPrompt, messages);
  const openAiTools = hasTools
    ? tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description || '', parameters: resolveToolSchema(t) } }))
    : null;
  const chatBase = {
    model,
    messages: chatMessages,
    ...(thinkingParams || {}),
    ...(openAiTools ? { tools: openAiTools, tool_choice: 'auto' } : {}),
  };
  const chatPlainNoTools = { model, messages: chatMessages };
  const chatWithTemp = isReasoningModel ? chatBase : { ...chatBase, temperature: 0.7 };
  const streamOptions = { include_usage: true };
  if (hasTools) {
    return orderVariants([chatWithTemp, chatBase, chatPlainNoTools], { ...chatWithTemp, stream: true, stream_options: streamOptions });
  }
  if (expectJson && !isReasoningModel) {
    return orderVariants(
      [{ ...chatWithTemp, response_format: { type: 'json_object' } }, chatWithTemp, chatBase],
      { ...chatBase, stream: true, stream_options: streamOptions },
    );
  }
  return orderVariants([chatWithTemp, chatBase], { ...chatBase, stream: true, stream_options: streamOptions });
}

function extractReadableApiError(rawText = '') {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed);
    const msg = parsed?.error?.message
      || (typeof parsed?.error === 'string' ? parsed.error : '')
      || parsed?.message
      || parsed?.detail
      || '';
    if (msg) return String(msg).replace(/\s+/g, ' ').trim();
  } catch {}
  return trimmed.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function isProtocolDispatchUnsupported(status, errText = '') {
  if (![400, 401, 403, 404, 405, 415, 422, 501].includes(Number(status))) return false;
  return /does not allow \/|not allow .* dispatch|disallow.*dispatch|unsupported protocol|protocol .* not (?:allowed|supported)|endpoint .* not (?:allowed|supported)|route .* not (?:allowed|supported)|path .* not (?:allowed|supported)|only support .* completions|<!doctype html|<html[\s>]/i.test(String(errText || ''));
}

function formatAttemptDiagnostics(attemptErrors) {
  if (!Array.isArray(attemptErrors) || attemptErrors.length === 0) {
    return '请求模型接口失败。';
  }
  const primaryReal = attemptErrors.find((e) => !e.isNotFound && !e.isProtocolUnsupported && !e.isSecondaryAuthBlock);
  if (primaryReal) {
    return `${primaryReal.detail}（已探测协议：${PROTOCOL_LABELS[primaryReal.protocol] || primaryReal.protocol}）`;
  }
  const protoBlocked = attemptErrors.find((e) => e.isProtocolUnsupported);
  if (protoBlocked) {
    const reason = protoBlocked.snippet || protoBlocked.detail;
    return `当前服务商分组不支持该接口协议（${reason}），请在服务商设置中将「接口协议」切换为「自动探测」或「OpenAI Chat (/v1/chat/completions)」。`;
  }
  const non404 = attemptErrors.find((e) => !e.isNotFound);
  if (non404) {
    return `${non404.detail}（已探测协议：${PROTOCOL_LABELS[non404.protocol] || non404.protocol}）`;
  }
  const summary = attemptErrors
    .slice(0, 3)
    .map((e) => `[${e.protocol}] ${e.url} (HTTP ${e.status})`)
    .join('；');
  const firstSnippet = attemptErrors[0]?.snippet ? `；返回片段：${attemptErrors[0].snippet}` : '';
  return `所配置地址下以下端点均返回路径不存在（HTTP 404）：${summary}${firstSnippet}。请在服务商详情页切换「接口协议」或核对 Base URL。`;
}

async function fetchWithTransientRetry(fetchImpl, url, options, { abortSignal = null, maxRetries = 2 } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (abortSignal?.aborted) throw createAbortError('已取消本次模型执行。');
    try {
      const res = await fetchImpl(url, options);
      const isTransientStatus = res && (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504);
      if (isTransientStatus && attempt < maxRetries) {
        await abortableSleep(1200 * (attempt + 1), abortSignal);
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (abortSignal?.aborted || isAbortErrorLike(err)) {
        if (isAbortErrorLike(err)) {
          if (err && typeof err === 'object' && err.aborted !== true) err.aborted = true;
          throw err;
        }
        throw createAbortError('已取消本次模型执行。');
      }
      const errMsg = String(err?.message || err?.code || '');
      const isTransientNet = err?.name === 'TimeoutError'
        || /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR_|socket hang up|network/i.test(errMsg);
      if (isTransientNet && attempt < maxRetries) {
        await abortableSleep(1200 * (attempt + 1), abortSignal);
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error('网络请求失败');
}

function recordLlmUsageSafe({ userDataDir, providerId, model, usage, promptBytes = 0, responseText = '' }) {
  if (!userDataDir || !providerId) return;
  try {
    const inTok = usage?.inputTokens > 0 ? usage.inputTokens : Math.max(1, Math.round(promptBytes / 3.5));
    const outTok = usage?.outputTokens > 0 ? usage.outputTokens : Math.max(1, Math.round(String(responseText || '').length / 3.5));
    usageLedger.recordUsage(userDataDir, {
      providerId,
      modelId: model || '',
      inputTokens: inTok,
      outputTokens: outTok,
      requests: 1,
    });
  } catch {}
}

function isThinkingParamRejection(status, errText = '') {
  if (status !== 400 && status !== 422) return false;
  return /reasoning_effort|reasoning\.effort|thinking|thinkingConfig|thinking_budget|unsupported.*param|unknown field|extra inputs are not permitted/i.test(errText);
}

async function resolveAcpRuntimeForCall({ providerId = '', acpAgentId = '', binaryPath = '', acpArgs = [], baseUrl = '', userDataDir = '' }) {
  const pid = providerId || String(baseUrl || '').replace(/^acp:\/\//i, '').trim() || 'opencode';
  if (binaryPath) {
    return { providerId: pid, binaryPath, args: Array.isArray(acpArgs) ? acpArgs : [] };
  }
  const detected = await acpRegistry.detectAllAcpRuntimes({ userDataDir, skipVersionProbe: true });
  const hit = detected.find((d) => d.id === pid || (acpAgentId && d.acpAgentId === acpAgentId));
  if (hit?.installed && hit.binaryPath) {
    return { providerId: pid, binaryPath: hit.binaryPath, args: hit.args || [] };
  }
  throw new Error(`未找到「${pid}」ACP 运行时，请在「服务商」详情页下载或配置可执行路径。`);
}

async function callChatCompletion({
  baseUrl,
  apiKey,
  model,
  apiProtocol = 'auto',
  providerType = '',
  providerId = '',
  acpAgentId = '',
  binaryPath = '',
  acpArgs = [],
  thoughtLevel = '',
  thoughtConfigId = '',
  userDataDir = '',
  cwd = os.tmpdir(),
  executeTool = null,
  permissionMode = 'auto',
  onToolEvent = null,
  onPermissionRequest = null,
  onThoughtUnsupported = null,
  customChatPath = '',
  customHeaders = '',
  sessionKey = '',
  systemPrompt,
  systemPromptFactory = null,
  userPrompt,
  messages = null,
  tools = null,
  expectJson = true,
  preferStream = false,
  maxTokens = 0,
  sanitizeAgentStream = false,
  onStreamDelta = null,
  onWaitStatus = null,
  disableInnerRetry = false,
  abortSignal = null,
  timeoutMs = 0,
  maxTotalMs = 0,
  streamIdleTimeoutMs = 45000,
  fetchImpl = globalThis.fetch,
}) {
  // 1. 标准 ACP 通道
  const isAcpChannel = providerType === 'acp'
    || apiProtocol === 'acp'
    || /^acp:\/\//i.test(String(baseUrl || '').trim());
  if (isAcpChannel) {
    const rt = await resolveAcpRuntimeForCall({
      providerId,
      acpAgentId,
      binaryPath,
      acpArgs,
      baseUrl,
      userDataDir,
    });
    try {
      const acpRes = await acpClient.runAcpPrompt({
        binaryPath: rt.binaryPath,
        args: rt.args,
        cwd,
        modelId: model || '',
        thoughtLevel,
        thoughtConfigId,
        systemPrompt,
        systemPromptFactory,
        userPrompt,
        messages,
        tools,
        executeTool,
        expectJson,
        permissionMode,
        abortSignal,
        timeoutMs: Math.max(Number(timeoutMs) || 0, 240000),
        maxTotalMs: Number(maxTotalMs) > 0 ? Number(maxTotalMs) : 0,
        onStreamDelta,
        onToolEvent,
        onPermissionRequest,
      });
      quotaProbe.clearRateLimit(rt.providerId);
      const dsmlCalls = acpRes.usedMcpTools ? [] : parseDsmlToolCalls(acpRes.content);
      const finalOut = {
        ...acpRes,
        cleanText: stripProtocolMarkers(acpRes.content),
        toolCalls: dsmlCalls,
      };
      const promptLen = Buffer.byteLength(String(systemPrompt || '') + String(userPrompt || '') + JSON.stringify(messages || []), 'utf8');
      recordLlmUsageSafe({
        userDataDir,
        providerId: rt.providerId,
        model: finalOut.modelUsed || model,
        usage: acpRes.usage,
        promptBytes: promptLen,
        responseText: finalOut.content,
      });
      return finalOut;
    } catch (err) {
      const msg = String(err?.message || '');
      if (/\b429\b|rate.?limit|quota|too many requests|usage limit|limit reached|exceeded/i.test(msg)) {
        quotaProbe.recordRateLimit(rt.providerId, 60, msg.slice(0, 140));
        err.isRateLimited = true;
      }
      if (err && typeof err === 'object') {
        const code = String(err.code || '');
        if (code === 'ACP_IDLE_TIMEOUT') {
          err.isStalled = true;
          err.errorCode = err.errorCode || 'ACP_IDLE_TIMEOUT';
          err.errorCategory = err.errorCategory || 'timeout';
        } else if (code === 'ACP_TOTAL_TIMEOUT') {
          err.isStalled = true;
          err.errorCode = err.errorCode || 'ACP_TIMEOUT';
          err.errorCategory = err.errorCategory || 'timeout';
        } else if (code === 'ACP_NETWORK_ERROR' || err.isNetworkError) {
          err.isNetworkError = true;
          err.errorCode = err.errorCode || 'NETWORK_ERROR';
          err.errorCategory = err.errorCategory || 'network';
        }
      }
      throw err;
    }
  }

  // 2. 兼容旧 CLI 通道
  const cliTarget = cliBridge.parseCliTarget(baseUrl, model, apiProtocol);
  if (cliTarget) {
    const cliRes = await cliBridge.runCliChatCompletion({
      cliId: cliTarget,
      model: model || '',
      systemPrompt,
      userPrompt,
      messages,
      tools,
      expectJson,
      timeoutMs: Math.max(timeoutMs, 120000),
      abortSignal,
      onStreamDelta,
    });
    recordLlmUsageSafe({
      userDataDir,
      providerId: providerId || cliTarget,
      model: cliRes.modelUsed || model,
      promptBytes: Buffer.byteLength(String(userPrompt || ''), 'utf8'),
      responseText: cliRes.content,
    });
    return cliRes;
  }

  // 3. 标准 HTTP API 通道
  if (!model) throw new Error('未在「服务商」中绑定创作大脑模型。');
  const candidates = buildChatCandidateUrls(baseUrl, model, apiProtocol, customChatPath);
  const cleanKey = apiKey ? String(apiKey).trim() : '';
  const isOpenRouter = /openrouter\.ai/i.test(String(baseUrl || ''));
  const needsOpencodeHeaders = /opencode\.ai/i.test(String(baseUrl || '') + String(customChatPath || ''));
  const userCustomHeaders = parseCustomHeaders(customHeaders);
  const stableSessionId = getStableSessionId(sessionKey);

  const attemptErrors = [];
  let opencodeAutoInjected = needsOpencodeHeaders;
  let thoughtStripped = false;

  for (let i = 0; i < candidates.length; i++) {
    const { protocol, url: baseCandidateUrl } = candidates[i];
    const buildHeaders = (withOpencodeSession) => {
      const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'User-Agent': 'ZaoWu-Studio/1.0 (Desktop; OpenAI-Compatible)',
      };
      if (isOpenRouter) {
        headers['HTTP-Referer'] = 'https://zaowu.studio';
        headers['X-Title'] = 'ZaoWu Studio';
      }
      if (withOpencodeSession) {
        headers['x-opencode-session'] = stableSessionId;
        headers['x-opencode-project'] = 'proj_zaowu_desktop';
        headers['x-opencode-client'] = 'opencode-desktop';
        headers['x-opencode-request'] = `req_${Date.now().toString(36)}`;
      }
      if (cleanKey) {
        if (protocol === 'gemini_native') {
          headers['x-goog-api-key'] = cleanKey;
        } else {
          headers.Authorization = `Bearer ${cleanKey}`;
          if (protocol === 'anthropic_messages') {
            headers['x-api-key'] = cleanKey;
            headers['anthropic-version'] = '2023-06-01';
          }
        }
      }
      return applyGatewayHeaders(headers, {
        baseUrl: String(baseUrl || '') + String(customChatPath || ''),
        customHeaders: userCustomHeaders,
        sessionKey: stableSessionId,
        forceOpencode: withOpencodeSession,
      });
    };

    const payloads = buildProtocolPayloads({
      protocol,
      model,
      providerId,
      thoughtLevel: thoughtStripped ? '' : thoughtLevel,
      systemPrompt,
      userPrompt,
      messages,
      tools,
      expectJson,
      preferStream: Boolean(preferStream || typeof onStreamDelta === 'function'),
      maxTokens,
    });

    for (let t = 0; t < payloads.length; t++) {
      if (abortSignal?.aborted) throw createAbortError('已取消本次模型执行。');
      let payload = { ...payloads[t] };
      const isGeminiStream = Boolean(payload.__geminiStream);
      delete payload.__geminiStream;
      const isStreamingReq = Boolean(payload.stream || isGeminiStream);

      const url = isGeminiStream
        ? baseCandidateUrl.replace(/:generateContent$/i, ':streamGenerateContent?alt=sse')
        : baseCandidateUrl;

      let bodyStr = JSON.stringify(payload);
      const payloadBytes = Buffer.byteLength(bodyStr, 'utf8');
      const payloadKb = Number((payloadBytes / 1024).toFixed(1));
      const estimatedTokens = Math.max(100, Math.round(payloadBytes / 3.2));
      const adaptiveFirstByteMs = payloadBytes > 80 * 1024 ? 120000 : (payloadBytes > 15 * 1024 ? 75000 : 45000);
      const firstByteTimeoutMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : adaptiveFirstByteMs;

      onWaitStatus?.({
        state: 'waiting',
        payloadBytes,
        payloadKb,
        estimatedTokens,
        expectedMaxSec: Math.round(firstByteTimeoutMs / 1000),
      });

      const reqCtrl = new AbortController();
      let headerTimedOut = false;
      const headerTimer = setTimeout(() => {
        headerTimedOut = true;
        const tErr = new Error(`模型首包响应超时（>${Math.round(firstByteTimeoutMs / 1000)} 秒无响应，已确认卡住）`);
        tErr.name = 'TimeoutError';
        tErr.isStalled = true;
        reqCtrl.abort(tErr);
      }, Math.max(1000, firstByteTimeoutMs));
      const onOuterAbort = () => { reqCtrl.abort(abortSignal.reason || createAbortError('已由用户中止当前模型请求。')); };
      if (abortSignal) {
        if (abortSignal.aborted) {
          clearTimeout(headerTimer);
          throw createAbortError('已由用户中止当前模型请求。');
        }
        abortSignal.addEventListener('abort', onOuterAbort, { once: true });
      }

      try {
        let res = await fetchWithTransientRetry(fetchImpl, url, {
          method: 'POST',
          headers: buildHeaders(opencodeAutoInjected),
          body: bodyStr,
          signal: reqCtrl.signal,
        }, { abortSignal, maxRetries: disableInnerRetry ? 0 : (t === 0 ? 1 : 0) });

        if (res.status === 400 && !opencodeAutoInjected) {
          const checkBody = await res.clone().text().catch(() => '');
          if (/x-opencode-session|MissingSessionID/i.test(checkBody)) {
            opencodeAutoInjected = true;
            res = await fetchWithTransientRetry(fetchImpl, url, {
              method: 'POST',
              headers: buildHeaders(true),
              body: bodyStr,
              signal: reqCtrl.signal,
            }, { abortSignal, maxRetries: disableInnerRetry ? 0 : 1 });
          }
        }

        // 若因思考参数被网关 400 拒绝，静默剥离思考参数并重试，同时标记模型不支持思考调节
        if ((res.status === 400 || res.status === 422) && thoughtLevel && !thoughtStripped) {
          const errSnippet = await res.clone().text().catch(() => '');
          if (isThinkingParamRejection(res.status, errSnippet)) {
            thoughtStripped = true;
            payload = stripThinkingFieldsFromPayload(protocol, payload);
            bodyStr = JSON.stringify(payload);
            onThoughtUnsupported?.({ providerId, model, reason: errSnippet.slice(0, 160) });
            res = await fetchWithTransientRetry(fetchImpl, url, {
              method: 'POST',
              headers: buildHeaders(opencodeAutoInjected),
              body: bodyStr,
              signal: reqCtrl.signal,
            }, { abortSignal, maxRetries: 0 });
          }
        }

        // 若网关拒绝 OpenAI stream_options，静默剥离后立即重试一次。
        if ((res.status === 400 || res.status === 422) && payload.stream_options) {
          const errSnippet = await res.clone().text().catch(() => '');
          if (isStreamOptionsRejection(res.status, errSnippet)) {
            const stripped = { ...payload };
            delete stripped.stream_options;
            payload = stripped;
            bodyStr = JSON.stringify(payload);
            res = await fetchWithTransientRetry(fetchImpl, url, {
              method: 'POST',
              headers: buildHeaders(opencodeAutoInjected),
              body: bodyStr,
              signal: reqCtrl.signal,
            }, { abortSignal, maxRetries: 0 });
          }
        }

        clearTimeout(headerTimer);

        if (res.status === 401 || res.status === 403) {
          const authRaw = await res.text().catch(() => '');
          const cleanAuthMsg = extractReadableApiError(authRaw).slice(0, 160);
          const protoUnsupported = isProtocolDispatchUnsupported(res.status, authRaw);
          const hasMoreProtocols = candidates.slice(i + 1).some((c) => c.protocol !== protocol || c.url !== url);
          if (protoUnsupported || (i > 0 && attemptErrors.length > 0) || (protocol !== 'openai_chat' && hasMoreProtocols && res.status === 403)) {
            attemptErrors.push({
              protocol,
              url,
              status: res.status,
              isNotFound: false,
              isProtocolUnsupported: protoUnsupported,
              isSecondaryAuthBlock: !protoUnsupported && i > 0,
              snippet: cleanAuthMsg,
              detail: `模型接口返回权限限制（HTTP ${res.status} @ ${url}）${cleanAuthMsg ? `：${cleanAuthMsg}` : ''}`,
            });
            break;
          }
          throw new Error(`模型接口鉴权或权限失败（HTTP ${res.status} @ ${url}）${cleanAuthMsg ? `：${cleanAuthMsg}` : ''}，请检查 API Key 权限或账户余额。`);
        }

        if (res.status === 404 || res.status === 405) {
          const errSnippet = extractReadableApiError(await res.text().catch(() => ''));
          attemptErrors.push({
            protocol,
            url,
            status: res.status,
            isNotFound: true,
            snippet: errSnippet.slice(0, 100),
            detail: `端点 ${url} 不支持当前路径（HTTP ${res.status}）${errSnippet ? `：${errSnippet.slice(0, 100)}` : ''}`,
          });
          break;
        }

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          const cleanErr = extractReadableApiError(errText).slice(0, 180);
          if (isProtocolDispatchUnsupported(res.status, errText)) {
            attemptErrors.push({
              protocol,
              url,
              status: res.status,
              isNotFound: false,
              isProtocolUnsupported: true,
              snippet: cleanErr,
              detail: `端点 ${url} 不支持当前协议分发（HTTP ${res.status}）${cleanErr ? `：${cleanErr}` : ''}`,
            });
            break;
          }
          if (res.status === 429 && providerId) {
            const retryAfter = Number(res.headers?.get?.('retry-after') || 60);
            quotaProbe.recordRateLimit(providerId, retryAfter, cleanErr);
          }
          const isInvalidArg400 = res.status === 400 && /INVALID_ARGUMENT|invalid argument|invalid_request_error|tool_call_id|function_response/i.test(errText);
          const isQuotaOrAuthFatal = /free-limit|usage[\s_-]*limit|limit reached|quota[\s_-]*exceeded|insufficient_quota|requires active .* quota|authentication required|unauthorized|invalid_api_key/i.test(errText);
          const isRateLimitStatus = res.status === 429;
          const isGatewayRetryable = isRateLimitStatus || res.status >= 500;
          const errDetail = `模型接口异常（HTTP ${res.status} @ ${url}）${cleanErr ? `：${cleanErr}` : ''}`;
          if (isInvalidArg400 || isQuotaOrAuthFatal || isRateLimitStatus) {
            const fastErr = new Error(errDetail);
            fastErr.httpStatus = res.status;
            fastErr.isHardAbort = true;
            fastErr.isInvalidArgument = isInvalidArg400;
            fastErr.isRateLimited = Boolean(isRateLimitStatus || /free-limit|usage[\s_-]*limit|limit reached|quota|rate.?limit|too many requests/i.test(errText));
            throw fastErr;
          }
          attemptErrors.push({
            protocol,
            url,
            status: res.status,
            isNotFound: false,
            isStalled: isGatewayRetryable,
            isRateLimited: isRateLimitStatus,
            snippet: cleanErr,
            detail: errDetail,
          });
          if (res.status >= 500 || /invalid url|route not found|unknown endpoint|unsupported protocol/i.test(errText)) {
            break;
          }
          continue;
        }

        if (providerId) quotaProbe.clearRateLimit(providerId);
        const ctype = String(res.headers?.get?.('content-type') || '').toLowerCase();

        if (isStreamingReq || ctype.includes('text/event-stream')) {
          let notifiedStreaming = false;
          const hasNativeTools = Array.isArray(tools) && tools.length > 0;
          const sse = await consumeStreamingBody(protocol, res, onStreamDelta, {
            sanitizeAgentStream,
            // 原生 Function Calling 通道强制关闭旧协议标签抑制，避免误伤普通正文。
            suppressLegacyProtocolTags: Boolean(sanitizeAgentStream && !hasNativeTools),
            streamIdleTimeoutMs: Number(streamIdleTimeoutMs) || 45000,
            abortSignal,
            onActivity: () => {
              if (!notifiedStreaming) {
                notifiedStreaming = true;
                onWaitStatus?.({ state: 'streaming', payloadBytes, payloadKb, estimatedTokens });
              }
            },
          });
          const hasToolCalls = Array.isArray(sse.toolCalls) && sse.toolCalls.length > 0;
          const hasReasoning = Boolean(sse.reasoning && sse.reasoning.trim());
          if ((sse.content && sse.content.trim()) || hasToolCalls) {
            const cleanContent = stripReasoningTags(sse.content);
            recordLlmUsageSafe({
              userDataDir,
              providerId,
              model: sse.modelUsed || model,
              usage: sse.usage,
              promptBytes: payloadBytes,
              responseText: cleanContent,
            });
            return {
              content: cleanContent,
              cleanText: stripProtocolMarkers(sse.content),
              reasoning: sse.reasoning || '',
              toolCalls: sse.toolCalls || [],
              modelUsed: sse.modelUsed || model,
              endpointUsed: url,
              protocolUsed: protocol,
              streamUsed: true,
              usage: sse.usage || null,
              thoughtUnsupported: thoughtStripped,
            };
          }
          try {
            const fallbackJson = JSON.parse(sse.rawText || '');
            const fallbackText = extractTextFromApiResponse(protocol, fallbackJson);
            const fallbackTools = extractToolCallsFromApiResponse(protocol, fallbackJson);
            const dsmlFallback = fallbackTools.length === 0 ? parseDsmlToolCalls(fallbackText) : [];
            const allTools = fallbackTools.length > 0 ? fallbackTools : dsmlFallback;
            const fallbackReason = [
              extractReasoningFromApiResponse(protocol, fallbackJson),
              extractInlineThinkTag(fallbackText),
            ].filter(Boolean).join('\n');
            const fbUsage = extractUsageFromApiResponse(protocol, fallbackJson);
            if (fallbackText || allTools.length > 0 || fallbackReason) {
              if (fallbackReason) onStreamDelta?.({ type: 'thinking', delta: fallbackReason });
              const cleanFb = stripReasoningTags(fallbackText);
              if (cleanFb) onStreamDelta?.({ type: 'text', delta: cleanFb });
              recordLlmUsageSafe({
                userDataDir,
                providerId,
                model: fallbackJson?.model || model,
                usage: fbUsage,
                promptBytes: payloadBytes,
                responseText: cleanFb,
              });
              return {
                content: cleanFb,
                cleanText: stripProtocolMarkers(fallbackText),
                reasoning: fallbackReason,
                toolCalls: allTools,
                modelUsed: fallbackJson?.model || model,
                endpointUsed: url,
                protocolUsed: protocol,
                streamUsed: false,
                usage: fbUsage,
                thoughtUnsupported: thoughtStripped,
                ...(!cleanFb && allTools.length === 0 && fallbackReason ? { reasoningOnly: true } : {}),
              };
            }
          } catch {}
          if (hasReasoning) {
            recordLlmUsageSafe({
              userDataDir,
              providerId,
              model: sse.modelUsed || model,
              usage: sse.usage,
              promptBytes: payloadBytes,
              responseText: '',
            });
            return {
              content: '',
              cleanText: '',
              reasoning: sse.reasoning.trim(),
              toolCalls: [],
              modelUsed: sse.modelUsed || model,
              endpointUsed: url,
              protocolUsed: protocol,
              streamUsed: true,
              usage: sse.usage || null,
              thoughtUnsupported: thoughtStripped,
              reasoningOnly: true,
            };
          }
          attemptErrors.push({
            protocol,
            url,
            status: res.status,
            isNotFound: false,
            snippet: (sse.rawText || '').slice(0, 100),
            detail: `流式响应未包含有效正文（${url}）`,
          });
          continue;
        }

        const rawText = await res.text();
        if (/^data:\s*/m.test(rawText)) {
          const sse = parseSseResponseText(protocol, rawText);
          const hasToolCalls = Array.isArray(sse.toolCalls) && sse.toolCalls.length > 0;
          const hasReasoning = Boolean(sse.reasoning && sse.reasoning.trim());
          if ((sse.content && sse.content.trim()) || hasToolCalls || hasReasoning) {
            if (sse.reasoning) onStreamDelta?.({ type: 'thinking', delta: sse.reasoning });
            const cleanSse = stripReasoningTags(sse.content);
            if (cleanSse) onStreamDelta?.({ type: 'text', delta: cleanSse });
            recordLlmUsageSafe({
              userDataDir,
              providerId,
              model: sse.modelUsed || model,
              usage: sse.usage,
              promptBytes: payloadBytes,
              responseText: cleanSse,
            });
            return {
              content: cleanSse,
              cleanText: stripProtocolMarkers(sse.content),
              reasoning: sse.reasoning || '',
              toolCalls: sse.toolCalls || [],
              modelUsed: sse.modelUsed || model,
              endpointUsed: url,
              protocolUsed: protocol,
              streamUsed: true,
              usage: sse.usage || null,
              thoughtUnsupported: thoughtStripped,
              ...(!cleanSse && !hasToolCalls && hasReasoning ? { reasoningOnly: true } : {}),
            };
          }
        }

        let json;
        try {
          json = JSON.parse(rawText);
        } catch {
          attemptErrors.push({
            protocol,
            url,
            status: res.status,
            isNotFound: false,
            snippet: rawText.slice(0, 120),
            detail: `接口返回非 JSON 响应（${url}）：${rawText.slice(0, 120)}`,
          });
          continue;
        }

        if (json?.error && !json?.choices && !json?.content && !json?.candidates && !json?.output) {
          const apiMsg = typeof json.error === 'string' ? json.error : (json.error?.message || JSON.stringify(json.error));
          attemptErrors.push({
            protocol,
            url,
            status: 200,
            isNotFound: false,
            snippet: apiMsg.slice(0, 140),
            detail: `网关返回错误（${url}）：${apiMsg.slice(0, 160)}`,
          });
          continue;
        }

        const rawContent = extractTextFromApiResponse(protocol, json);
        const nativeTools = extractToolCallsFromApiResponse(protocol, json);
        const dsmlTools = nativeTools.length === 0 ? parseDsmlToolCalls(rawContent) : [];
        const resolvedTools = nativeTools.length > 0 ? nativeTools : dsmlTools;
        const reasoningText = [
          extractReasoningFromApiResponse(protocol, json),
          extractInlineThinkTag(rawContent),
        ].filter(Boolean).join('\n').trim();
        const content = stripReasoningTags(rawContent);
        const respUsage = extractUsageFromApiResponse(protocol, json);
        if (!content && resolvedTools.length === 0 && t < payloads.length - 1) {
          attemptErrors.push({
            protocol,
            url,
            status: res.status,
            isNotFound: false,
            snippet: '',
            detail: `模型返回空文本（${url}），尝试切换流式/兼容参数`,
          });
          continue;
        }

        if (reasoningText) onStreamDelta?.({ type: 'thinking', delta: reasoningText });
        if (content) onStreamDelta?.({ type: 'text', delta: String(content) });
        recordLlmUsageSafe({
          userDataDir,
          providerId,
          model: json?.model || model,
          usage: respUsage,
          promptBytes: payloadBytes,
          responseText: content,
        });
        return {
          content: String(content),
          cleanText: stripProtocolMarkers(content),
          reasoning: reasoningText,
          toolCalls: resolvedTools,
          modelUsed: json?.model || model,
          endpointUsed: url,
          protocolUsed: protocol,
          streamUsed: false,
          usage: respUsage,
          thoughtUnsupported: thoughtStripped,
        };
      } catch (err) {
        if ((abortSignal?.aborted && !headerTimedOut) || isAbortErrorLike(err)) {
          if (isAbortErrorLike(err)) {
            if (err && typeof err === 'object' && err.aborted !== true) err.aborted = true;
            throw err;
          }
          throw createAbortError('已由用户中止当前模型请求。');
        }
        if (err && (err.isHardAbort || err.isSseError || /鉴权或权限失败/.test(err.message))) throw err;
        const isTimeoutOrStall = headerTimedOut || err?.name === 'TimeoutError' || Boolean(err?.isStalled) || /超时|Stall|卡住|ETIMEDOUT|fetch failed|ECONNRESET|socket hang up/i.test(String(err?.message || ''));
        const msg = headerTimedOut
          ? `模型首包响应超时（>${Math.round(firstByteTimeoutMs / 1000)} 秒无响应 @ ${url}）`
          : (err?.isStalled ? err.message : `连接模型失败（${url}）：${err?.message || '未知错误'}`);
        attemptErrors.push({
          protocol,
          url,
          status: isTimeoutOrStall ? 408 : 0,
          isNotFound: false,
          isStalled: isTimeoutOrStall,
          snippet: '',
          detail: msg,
        });
        if (disableInnerRetry && isTimeoutOrStall) {
          const stallErr = new Error(msg);
          stallErr.isStalled = true;
          throw stallErr;
        }
      } finally {
        clearTimeout(headerTimer);
        if (abortSignal) abortSignal.removeEventListener('abort', onOuterAbort);
      }
    }
  }
  const finalErr = new Error(formatAttemptDiagnostics(attemptErrors));
  finalErr.isStalled = attemptErrors.some((e) => e.isStalled);
  finalErr.isRateLimited = attemptErrors.some((e) => e.isRateLimited);
  throw finalErr;
}

async function testLlmConnection({
  baseUrl,
  apiKey,
  model,
  apiProtocol = 'auto',
  providerType = '',
  providerId = '',
  acpAgentId = '',
  binaryPath = '',
  acpArgs = [],
  userDataDir = '',
  customChatPath = '',
  customHeaders = '',
  fetchImpl = globalThis.fetch,
}) {
  const isAcp = providerType === 'acp' || apiProtocol === 'acp' || /^acp:\/\//i.test(String(baseUrl || ''));
  if (isAcp) {
    try {
      const rt = await resolveAcpRuntimeForCall({ providerId, acpAgentId, binaryPath, acpArgs, baseUrl, userDataDir });
      const probe = await acpClient.probeSessionCapabilities({
        binaryPath: rt.binaryPath,
        args: rt.args,
        modelId: model || '',
        timeoutMs: 25000,
      });
      return {
        ok: true,
        modelUsed: model || probe.models?.[0]?.id || rt.providerId,
        endpointUsed: `acp://${rt.providerId}`,
        protocolUsed: 'acp',
        protocolLabel: PROTOCOL_LABELS.acp,
        streamUsed: true,
        thoughtLevel: probe.thoughtLevel || null,
      };
    } catch (err) {
      return { ok: false, error: err?.message || 'ACP 连接探测失败' };
    }
  }

  const cliTarget = cliBridge.parseCliTarget(baseUrl, model, apiProtocol);
  if (!cliTarget && !baseUrl && !customChatPath) {
    return { ok: false, error: '请先填写服务商 Base URL。' };
  }
  if (!model) return { ok: false, error: '请先在「创作大脑」槽位选择一个模型。' };
  try {
    const res = await callChatCompletion({
      baseUrl,
      apiKey,
      model,
      apiProtocol,
      providerType,
      providerId,
      userDataDir,
      customChatPath,
      customHeaders,
      sessionKey: `probe_${baseUrl || apiProtocol}_${model}`,
      systemPrompt: 'You are a helpful assistant.',
      userPrompt: 'Reply with OK.',
      expectJson: false,
      timeoutMs: 30000,
      fetchImpl,
    });
    return {
      ok: true,
      modelUsed: res.modelUsed,
      endpointUsed: res.endpointUsed,
      protocolUsed: res.protocolUsed,
      protocolLabel: `${PROTOCOL_LABELS[res.protocolUsed] || res.protocolUsed}${res.streamUsed ? ' · 流式 SSE' : ''}`,
      streamUsed: Boolean(res.streamUsed),
    };
  } catch (err) {
    return { ok: false, error: err?.message || '连接测试失败' };
  }
}

module.exports = {
  PROTOCOL_LABELS,
  splitBasePrefixes,
  buildGeminiUrls,
  buildChatCandidateUrls,
  extractTextFromApiResponse,
  extractReasoningFromApiResponse,
  extractOpenAiCompatReasoning,
  extractResponsesReasoning,
  extractUsageFromApiResponse,
  extractInlineThinkTag,
  parseDsmlToolCalls,
  extractToolCallsFromApiResponse,
  parseSingleSseEvent,
  finalizeSseToolCalls,
  parseSseResponseText,
  sanitizeAgentStreamChunk,
  consumeStreamingBody,
  stripReasoningTags,
  stripProtocolMarkers,
  extractJsonObject,
  normalizeToolCallMessageHistory,
  sanitizeSchemaForGemini,
  mapMessagesForGemini,
  mapMessagesForOpenAiResponses,
  mapMessagesForOpenAiChat,
  mapMessagesForAnthropic,
  buildProtocolPayloads,
  formatAttemptDiagnostics,
  fetchWithTransientRetry,
  callChatCompletion,
  testLlmConnection,
  parseCustomHeaders,
  getStableSessionId,
};
