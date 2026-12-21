'use strict';
/**
 * 本机配置持久化与密钥脱敏管理（多服务商独立存储版）。
 * - providers 对象按 providerId 独立保存各服务商配置、密钥密文、模型缓存、思考能力实测缓存与额度快照；
 * - slotBindings 为 { llm, fallbackLlm, image, video, tts }，TTS 作为与 AI 模型平级的 BYOK 服务商槽位；
 * - TTS 服务商记录 type='tts'，首期支持 openai_tts / fish_audio / minimax_tts / edge_tts_free 四种协议；
 * - 向下兼容导出 toPublicState 的扁平 provider 与 slots 视图，以及 saveConfigPatch 对旧单服务商补丁的迁移兼容。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { defaultUiPrefs, normalizeUiPrefs } = require('../../shared/ui-presets.cjs');

const SENSITIVE_HEADER_RE = /(?:authorization|token|secret|key|cookie)/i;

function parseCustomHeadersEntries(raw) {
  const entries = [];
  if (!raw) return entries;
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      if (k) entries.push([String(k).trim(), String(v ?? '').trim()]);
    }
    return entries;
  }
  const text = String(raw || '').trim();
  if (!text) return entries;
  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const [k, v] of Object.entries(obj)) {
          if (k) entries.push([String(k).trim(), String(v ?? '').trim()]);
        }
        return entries;
      }
    } catch {}
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf(':');
    if (idx <= 0) continue;
    entries.push([trimmed.slice(0, idx).trim(), trimmed.slice(idx + 1).trim()]);
  }
  return entries;
}

function serializeHeaderEntries(entries, format = 'lines') {
  if (!entries.length) return '';
  if (format === 'json') {
    const obj = {};
    for (const [k, v] of entries) obj[k] = v;
    return JSON.stringify(obj);
  }
  return entries.map(([k, v]) => `${k}: ${v}`).join('\n');
}

function splitAndEncryptCustomHeaders(raw, codec, existingEncrypted = '', existingHints = {}) {
  const text = String(raw || '').trim();
  if (!text) return { publicHeaders: '', encryptedSensitiveHeaders: '', headerHints: {} };
  const format = text.startsWith('{') ? 'json' : 'lines';
  const entries = parseCustomHeadersEntries(text);
  if (!entries.length) return { publicHeaders: text, encryptedSensitiveHeaders: existingEncrypted, headerHints: existingHints };

  const publicEntries = [];
  const secretEntries = [];
  const hints = {};
  let hasSensitive = false;
  for (const [k, v] of entries) {
    if (SENSITIVE_HEADER_RE.test(k)) {
      hasSensitive = true;
      // 如果传入的是脱敏占位值，保留已有密文值避免误覆盖
      if (v.startsWith('••••')) {
        hints[k] = v;
        continue;
      }
      secretEntries.push([k, v]);
      hints[k] = maskKey(v);
      publicEntries.push([k, maskKey(v)]);
    } else {
      publicEntries.push([k, v]);
    }
  }
  if (!hasSensitive) {
    return { publicHeaders: serializeHeaderEntries(publicEntries, format), encryptedSensitiveHeaders: '', headerHints: {} };
  }
  let mergedSecrets = secretEntries;
  if (existingEncrypted && codec?.isAvailable?.() && typeof codec.decrypt === 'function') {
    try {
      const prevRaw = codec.decrypt(existingEncrypted);
      const prevEntries = parseCustomHeadersEntries(prevRaw);
      const map = new Map(prevEntries);
      for (const [k, v] of secretEntries) map.set(k, v);
      mergedSecrets = Array.from(map.entries());
    } catch {}
  }
  if (mergedSecrets.length > 0) {
    if (!codec || typeof codec.encrypt !== 'function' || !codec.isAvailable()) {
      throw new Error('当前系统密钥存储不可用，已拒绝明文保存敏感自定义请求头。');
    }
    const encryptedSensitiveHeaders = codec.encrypt(serializeHeaderEntries(mergedSecrets, 'json'));
    // 对齐 publicEntries 占位脱敏
    const maskedEntries = entries.map(([k, v]) => (SENSITIVE_HEADER_RE.test(k) ? [k, hints[k] || maskKey(v)] : [k, v]));
    return {
      publicHeaders: serializeHeaderEntries(maskedEntries, format),
      encryptedSensitiveHeaders,
      headerHints: hints,
    };
  }
  return {
    publicHeaders: serializeHeaderEntries(publicEntries, format),
    encryptedSensitiveHeaders: existingEncrypted || '',
    headerHints: { ...(existingHints || {}), ...hints },
  };
}

function restoreCustomHeadersWithSecrets(publicHeaders, encryptedSensitiveHeaders, codec) {
  if (!encryptedSensitiveHeaders) return String(publicHeaders || '');
  if (!codec || typeof codec.decrypt !== 'function' || !codec.isAvailable()) return String(publicHeaders || '');
  try {
    const decrypted = codec.decrypt(encryptedSensitiveHeaders);
    const secretMap = new Map(parseCustomHeadersEntries(decrypted));
    const text = String(publicHeaders || '').trim();
    const format = text.startsWith('{') ? 'json' : 'lines';
    const entries = parseCustomHeadersEntries(text);
    const seen = new Set();
    const merged = entries.map(([k, v]) => {
      seen.add(k);
      if (SENSITIVE_HEADER_RE.test(k) && secretMap.has(k)) {
        return [k, secretMap.get(k)];
      }
      return [k, v];
    });
    for (const [k, v] of secretMap.entries()) {
      if (!seen.has(k)) merged.push([k, v]);
    }
    return serializeHeaderEntries(merged, format);
  } catch {
    return String(publicHeaders || '');
  }
}

function redactCustomHeadersForPublic(raw, hints = {}) {
  const text = String(raw || '').trim();
  if (!text) return '';
  const format = text.startsWith('{') ? 'json' : 'lines';
  const entries = parseCustomHeadersEntries(text);
  if (!entries.length) return text;
  const masked = entries.map(([k, v]) => {
    if (SENSITIVE_HEADER_RE.test(k)) {
      return [k, hints?.[k] || (v.startsWith('••••') ? v : maskKey(v))];
    }
    return [k, v];
  });
  return serializeHeaderEntries(masked, format);
}

const DEFAULT_SLOTS = {
  llm: '',
  workerLlm: '',
  image: '',
  video: '',
  tts: '',
};

const DEFAULT_SLOT_BINDINGS = {
  llm: { providerId: '', modelId: '', thoughtLevel: '' },
  fallbackLlm: { providerId: '', modelId: '', thoughtLevel: '' },
  image: { providerId: '', modelId: '' },
  video: { providerId: '', modelId: '' },
  tts: { providerId: '', modelId: '', defaultVoiceId: '', speed: 1 },
};

const TTS_PROTOCOLS = Object.freeze(['openai_tts', 'fish_audio', 'minimax_tts', 'edge_tts_free']);

/** TTS 协议目录：供模型中心/设置页渲染 BYOK TTS 服务商选项，不含任何密钥。 */
const TTS_PROTOCOL_SPECS = Object.freeze([
  {
    id: 'openai_tts',
    name: 'OpenAI 兼容 TTS',
    subtitle: 'POST /v1/audio/speech · 兼容 OpenAI / OneAPI / NewAPI / Fish 转接层',
    defaultModel: 'tts-1',
    defaultVoiceId: '',
    needsBaseUrl: true,
    needsApiKey: true,
  },
  {
    id: 'fish_audio',
    name: 'Fish Audio 原生',
    subtitle: 'POST /v1/tts · model header + reference_id 音色',
    defaultBaseUrl: 'https://api.fish.audio',
    defaultModel: 's3-pro-free',
    defaultVoiceId: '',
    needsBaseUrl: false,
    needsApiKey: true,
  },
  {
    id: 'minimax_tts',
    name: 'MiniMax Speech',
    subtitle: '可配置 endpoint 的 MiniMax 兼容语音合成（voice_id / speed / emotion）',
    defaultModel: 'speech-02-hd',
    defaultVoiceId: '',
    needsBaseUrl: true,
    needsApiKey: true,
  },
  {
    id: 'edge_tts_free',
    name: 'Edge TTS 免费内置',
    subtitle: '显式选择的免费兜底通道，零密钥；失败时可回落本机 Windows 语音',
    defaultModel: 'edge-tts-free',
    defaultVoiceId: 'zh-CN-YunxiNeural',
    needsBaseUrl: false,
    needsApiKey: false,
  },
]);

function normalizeTtsProtocol(val, fallback = 'openai_tts') {
  const s = String(val || '').trim().toLowerCase();
  if (TTS_PROTOCOLS.includes(s)) return s;
  const fb = String(fallback || '').trim().toLowerCase();
  return TTS_PROTOCOLS.includes(fb) ? fb : '';
}

const DEFAULT_LOCAL_DETECTION = {
  enabled: true,
  extraServerUrls: [],
  customAcpAgents: [],
};

const DEFAULT_TEAM_COLLAB = {
  mode: 'lan',
  lanHostPort: 19620,
  lanRoomCode: '',
  serverUrl: '',
  memberName: '总编导',
  memberRole: '总编导 / 流程负责人',
};

const ALLOWED_PROTOCOLS = new Set([
  'auto',
  'acp',
  'openai_chat',
  'openai_responses',
  'anthropic_messages',
  'gemini_native',
  'cli_subscription',
]);

/**
 * 内置服务商标准目录（直白中文命名，与前端服务商列表严格对齐）。
 */
const BUILTIN_PROVIDER_SPECS = [
  {
    id: 'gemini',
    type: 'acp',
    name: 'Gemini',
    subtitle: 'Google Antigravity / Gemini 账户直连',
    acpAgentId: 'antigravity-acp',
    binaryNames: ['agy', 'gemini'],
    acpArgs: ['acp'],
    fallbackCliArgs: ['--acp'],
    officialUrl: 'https://antigravity.google',
    consoleUrl: 'https://aistudio.google.com',
    baseUrl: 'acp://gemini',
    apiProtocol: 'acp',
    needsApiKey: false,
    supportsManagedDownload: true,
  },
  {
    id: 'opencode',
    type: 'acp',
    name: 'OpenCode',
    subtitle: '内置免费模型与多模型本地 ACP 助手',
    acpAgentId: 'opencode',
    binaryNames: ['opencode'],
    acpArgs: ['acp'],
    officialUrl: 'https://opencode.ai',
    consoleUrl: 'https://opencode.ai',
    baseUrl: 'acp://opencode',
    apiProtocol: 'acp',
    needsApiKey: false,
    supportsManagedDownload: true,
  },
  {
    id: 'claude',
    type: 'acp',
    name: 'Claude',
    subtitle: 'Claude Code 桌面与会员账号直连',
    acpAgentId: 'claude-acp',
    binaryNames: ['claude-agent-acp', 'claude'],
    acpArgs: [],
    officialUrl: 'https://claude.ai',
    consoleUrl: 'https://claude.ai/settings/usage',
    baseUrl: 'acp://claude',
    apiProtocol: 'acp',
    needsApiKey: false,
    supportsManagedDownload: true,
  },
  {
    id: 'chatgpt',
    type: 'acp',
    name: 'ChatGPT',
    subtitle: 'Codex / ChatGPT 会员账号直连',
    acpAgentId: 'codex-acp',
    binaryNames: ['codex-acp', 'codex'],
    acpArgs: [],
    officialUrl: 'https://chatgpt.com',
    consoleUrl: 'https://chatgpt.com',
    baseUrl: 'acp://chatgpt',
    apiProtocol: 'acp',
    needsApiKey: false,
    supportsManagedDownload: true,
  },
  {
    id: 'deepseek',
    type: 'api',
    name: 'DeepSeek',
    subtitle: 'DeepSeek 官方开放平台',
    baseUrl: 'https://api.deepseek.com/v1',
    apiProtocol: 'openai_chat',
    consoleUrl: 'https://platform.deepseek.com/usage',
    officialUrl: 'https://platform.deepseek.com',
    needsApiKey: true,
    quotaKind: 'deepseek',
  },
  {
    id: 'volcengine',
    type: 'api',
    name: '火山方舟',
    subtitle: '豆包大模型 · Seedream 生图 · Seedance 视频',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    apiProtocol: 'openai_chat',
    consoleUrl: 'https://console.volcengine.com/ark',
    officialUrl: 'https://www.volcengine.com/product/ark',
    needsApiKey: true,
    quotaKind: 'console_only',
  },
  {
    id: 'dashscope',
    type: 'api',
    name: '阿里云百炼',
    subtitle: '通义千问 · 通义万相生图与视频',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    apiProtocol: 'openai_chat',
    consoleUrl: 'https://bailian.console.aliyun.com',
    officialUrl: 'https://bailian.console.aliyun.com',
    needsApiKey: true,
    quotaKind: 'console_only',
  },
  {
    id: 'openrouter',
    type: 'api',
    name: 'OpenRouter',
    subtitle: '全球多厂商模型统一路由与免费额度通道',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiProtocol: 'openai_chat',
    consoleUrl: 'https://openrouter.ai/credits',
    officialUrl: 'https://openrouter.ai',
    needsApiKey: true,
    quotaKind: 'openrouter',
  },
  {
    id: 'siliconflow',
    type: 'api',
    name: '硅基流动',
    subtitle: 'SiliconFlow 高速推理与开源多模态',
    baseUrl: 'https://api.siliconflow.cn/v1',
    apiProtocol: 'openai_chat',
    consoleUrl: 'https://cloud.siliconflow.cn/account/ak',
    officialUrl: 'https://cloud.siliconflow.cn',
    needsApiKey: true,
    quotaKind: 'siliconflow',
  },
  {
    id: 'google_aistudio',
    type: 'api',
    name: 'Google Gemini API',
    subtitle: 'Google AI Studio 官方 API Key 直连',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    apiProtocol: 'gemini_native',
    consoleUrl: 'https://aistudio.google.com/apikey',
    officialUrl: 'https://aistudio.google.com',
    needsApiKey: true,
    quotaKind: 'console_only',
  },
  {
    id: 'openai',
    type: 'api',
    name: 'OpenAI',
    subtitle: 'OpenAI 官方 API',
    baseUrl: 'https://api.openai.com/v1',
    apiProtocol: 'openai_chat',
    consoleUrl: 'https://platform.openai.com/usage',
    officialUrl: 'https://platform.openai.com',
    needsApiKey: true,
    quotaKind: 'console_only',
  },
  {
    id: 'anthropic',
    type: 'api',
    name: 'Anthropic',
    subtitle: 'Claude 官方 API',
    baseUrl: 'https://api.anthropic.com/v1',
    apiProtocol: 'anthropic_messages',
    consoleUrl: 'https://console.anthropic.com/settings/billing',
    officialUrl: 'https://console.anthropic.com',
    needsApiKey: true,
    quotaKind: 'console_only',
  },
  {
    id: 'moonshot',
    type: 'api',
    name: 'Kimi / Moonshot',
    subtitle: '月之暗面开放平台',
    baseUrl: 'https://api.moonshot.cn/v1',
    apiProtocol: 'openai_chat',
    consoleUrl: 'https://platform.moonshot.cn/console/account',
    officialUrl: 'https://platform.moonshot.cn',
    needsApiKey: true,
    quotaKind: 'moonshot',
  },
  {
    id: 'ollama',
    type: 'local',
    name: 'Ollama',
    subtitle: '本机离线开源大模型引擎',
    baseUrl: 'http://127.0.0.1:11434/v1',
    apiProtocol: 'openai_chat',
    consoleUrl: 'https://ollama.com',
    officialUrl: 'https://ollama.com',
    needsApiKey: false,
    quotaKind: 'local',
  },
  {
    id: 'custom',
    type: 'api',
    name: '自定义服务商',
    subtitle: '任意兼容 OpenAI / Responses / Anthropic / Gemini 的接口',
    baseUrl: '',
    apiProtocol: 'auto',
    consoleUrl: '',
    officialUrl: '',
    needsApiKey: true,
    quotaKind: 'newapi',
  },
];

const BUILTIN_SPEC_MAP = new Map(BUILTIN_PROVIDER_SPECS.map((s) => [s.id, s]));

function normalizeProtocol(val) {
  const s = String(val || 'auto').trim();
  if (s === 'web_session') return 'auto';
  return ALLOWED_PROTOCOLS.has(s) ? s : 'auto';
}

function isGhostModelOrUrl(val = '') {
  const s = String(val || '').trim();
  if (!s) return false;
  return /^(?:gemini-web-|google-flow-|sora-web-|chatgpt-web-)/i.test(s) || /^web-session:\/\//i.test(s);
}

function sanitizeGhostModelId(modelId = '') {
  const s = String(modelId || '').trim();
  return isGhostModelOrUrl(s) ? '' : s;
}

function normalizeManualModelEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = sanitizeGhostModelId(raw.id || raw.modelId);
  if (!id) return null;
  const rawKind = String(raw.kind || 'llm').trim().toLowerCase();
  const kind = ['llm', 'image', 'video'].includes(rawKind) ? rawKind : 'llm';
  const label = String(raw.label || raw.name || id).trim() || id;
  return {
    id,
    label,
    kind,
    manual: true,
    ...(raw.isFree ? { isFree: true } : {}),
  };
}

function mergeCachedWithManualModels(existingModels = [], incomingModels = [], { replaceManual = false } = {}) {
  const cleanIncoming = (Array.isArray(incomingModels) ? incomingModels : [])
    .filter((m) => m && !isGhostModelOrUrl(m.id));
  if (replaceManual) return cleanIncoming;

  const manualMap = new Map();
  for (const m of (Array.isArray(existingModels) ? existingModels : [])) {
    if (m && m.manual && !isGhostModelOrUrl(m.id)) {
      const norm = normalizeManualModelEntry(m);
      if (norm) manualMap.set(norm.id, norm);
    }
  }
  for (const m of cleanIncoming) {
    if (m && m.manual) {
      const norm = normalizeManualModelEntry(m);
      if (norm) manualMap.set(norm.id, norm);
    }
  }
  if (manualMap.size === 0) return cleanIncoming;

  const merged = [];
  const seen = new Set();
  for (const manualItem of manualMap.values()) {
    const remoteHit = cleanIncoming.find((x) => x.id === manualItem.id);
    merged.push({
      ...(remoteHit || {}),
      ...manualItem,
      manual: true,
    });
    seen.add(manualItem.id);
  }
  for (const item of cleanIncoming) {
    if (!item?.id || seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  return merged;
}

function createEmptyProviderEntry(specOrId, overrides = {}) {
  const id = typeof specOrId === 'string' ? specOrId : (specOrId?.id || 'custom');
  const spec = BUILTIN_SPEC_MAP.get(id);
  const type = overrides.type || spec?.type || 'api';
  const isTts = type === 'tts';
  const fallbackName = spec?.name || (/^custom[_-]/i.test(id) ? '自定义服务商' : (isTts ? '自定义 TTS 服务商' : id));
  const rawCached = Array.isArray(overrides.cachedModels) ? overrides.cachedModels : [];
  const seededCached = (() => {
    if (type !== 'acp' || (id !== 'chatgpt' && id !== 'gemini')) return rawCached;
    const nativeImg = id === 'chatgpt'
      ? { id: 'codex-image-gen', name: 'ChatGPT / Codex 原生生图（会员额度）', label: 'ChatGPT / Codex 原生生图（会员额度）', kind: 'image', owner: 'chatgpt' }
      : { id: 'antigravity-nano-banana', name: 'Antigravity Nano Banana 生图（会员额度）', label: 'Antigravity Nano Banana 生图（会员额度）', kind: 'image', owner: 'gemini' };
    return rawCached.some((m) => m && m.id === nativeImg.id) ? rawCached : [...rawCached, nativeImg];
  })();
  return {
    id,
    type: ['acp', 'api', 'local', 'tts'].includes(type) ? type : 'api',
    name: (typeof overrides.name === 'string' && overrides.name.trim()) ? overrides.name.trim() : fallbackName,
    subtitle: typeof overrides.subtitle === 'string' ? overrides.subtitle.trim() : (spec?.subtitle || ''),
    enabled: Boolean(overrides.enabled),
    baseUrl: overrides.baseUrl !== undefined ? String(overrides.baseUrl) : (spec?.baseUrl || ''),
    apiProtocol: normalizeProtocol(overrides.apiProtocol || spec?.apiProtocol || (type === 'acp' ? 'acp' : 'auto')),
    ttsProtocol: isTts ? normalizeTtsProtocol(overrides.ttsProtocol || 'openai_tts') : '',
    ttsVoiceId: isTts ? String(overrides.ttsVoiceId || '') : '',
    ttsModelId: isTts ? String(overrides.ttsModelId || overrides.ttsModel || '') : '',
    ttsEndpoint: isTts ? String(overrides.ttsEndpoint || '') : '',
    ttsEmotion: isTts ? String(overrides.ttsEmotion || '') : '',
    customChatPath: String(overrides.customChatPath || ''),
    customHeaders: String(overrides.customHeaders || ''),
    encryptedCustomHeaders: String(overrides.encryptedCustomHeaders || ''),
    customHeadersHints: overrides.customHeadersHints && typeof overrides.customHeadersHints === 'object' ? { ...overrides.customHeadersHints } : {},
    encryptedKey: String(overrides.encryptedKey || ''),
    keyHint: String(overrides.keyHint || ''),
    acpAgentId: String(overrides.acpAgentId !== undefined ? overrides.acpAgentId : (spec?.acpAgentId || '')),
    binaryPath: String(overrides.binaryPath || ''),
    args: Array.isArray(overrides.args) ? overrides.args.map(String) : (Array.isArray(spec?.acpArgs) ? [...spec.acpArgs] : []),
    accountLabel: String(overrides.accountLabel || ''),
    tierLabel: String(overrides.tierLabel || ''),
    cachedModels: seededCached,
    thoughtCache: overrides.thoughtCache && typeof overrides.thoughtCache === 'object' ? { ...overrides.thoughtCache } : {},
    quota: overrides.quota && typeof overrides.quota === 'object' ? { ...overrides.quota } : null,
    fetchedAt: typeof overrides.fetchedAt === 'string' ? overrides.fetchedAt : '',
    consoleUrl: String(overrides.consoleUrl !== undefined ? overrides.consoleUrl : (spec?.consoleUrl || '')),
  };
}

function buildDefaultProviders() {
  const providers = {};
  for (const spec of BUILTIN_PROVIDER_SPECS) {
    providers[spec.id] = createEmptyProviderEntry(spec, {
      enabled: false,
    });
  }
  return providers;
}

function inferProviderIdFromLegacy(legacyProvider = {}, legacySlots = {}) {
  const rawBase = String(legacyProvider.baseUrl || '').trim().toLowerCase();
  const proto = String(legacyProvider.apiProtocol || '').trim().toLowerCase();
  const llm = String(legacySlots.llm || '').trim().toLowerCase();

  if (rawBase.startsWith('cli://claude') || rawBase.startsWith('acp://claude')) return 'claude';
  if (rawBase.startsWith('cli://codex') || rawBase.startsWith('acp://chatgpt')) return 'chatgpt';
  if (rawBase.startsWith('cli://gemini') || rawBase.startsWith('acp://gemini')) return 'gemini';
  if (rawBase.startsWith('acp://opencode')) return 'opencode';
  if (proto === 'cli_subscription') {
    if (llm.includes('codex') || llm.includes('gpt')) return 'chatgpt';
    if (llm.includes('gemini')) return 'gemini';
    return 'claude';
  }
  if (rawBase.includes('api.deepseek.com')) return 'deepseek';
  if (rawBase.includes('volces.com')) return 'volcengine';
  if (rawBase.includes('dashscope.aliyuncs.com')) return 'dashscope';
  if (rawBase.includes('openrouter.ai')) return 'openrouter';
  if (rawBase.includes('siliconflow.cn')) return 'siliconflow';
  if (rawBase.includes('generativelanguage.googleapis.com')) return 'google_aistudio';
  if (rawBase.includes('api.openai.com')) return 'openai';
  if (rawBase.includes('api.anthropic.com')) return 'anthropic';
  if (rawBase.includes('api.moonshot.cn')) return 'moonshot';
  if (rawBase.includes('127.0.0.1:11434') || rawBase.includes('localhost:11434')) return 'ollama';
  if (!rawBase && !legacyProvider.encryptedKey) return 'deepseek';
  return 'custom';
}

function defaultConfig() {
  return {
    providers: buildDefaultProviders(),
    activeProviderId: 'deepseek',
    slotBindings: {
      llm: { ...DEFAULT_SLOT_BINDINGS.llm },
      fallbackLlm: { ...DEFAULT_SLOT_BINDINGS.fallbackLlm },
      image: { ...DEFAULT_SLOT_BINDINGS.image },
      video: { ...DEFAULT_SLOT_BINDINGS.video },
      tts: { ...DEFAULT_SLOT_BINDINGS.tts },
    },
    localDetection: { ...DEFAULT_LOCAL_DETECTION },
    giftCode: {
      verified: false,
      code: '',
      verifiedAt: '',
    },
    customWorkflowDir: '',
    ffmpegPath: '',
    uiPrefs: defaultUiPrefs(),
    teamCollab: { ...DEFAULT_TEAM_COLLAB },
    feishu: { appId: '', encryptedSecret: '', secretHint: '' },
    sopMarketUrl: 'https://raw.githubusercontent.com/wqe1212/zaowu/main/zaowu-marketplace/registry.json',
  };
}

function maskKey(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.length <= 4) return '••••';
  return `••••${s.slice(-4)}`;
}

function normalizeProviderRecord(id, raw = {}) {
  const base = createEmptyProviderEntry(id);
  const merged = {
    ...base,
    ...(raw && typeof raw === 'object' ? raw : {}),
    id,
  };
  if (normalizeTtsProtocol(merged.ttsProtocol, '')) {
    // 旧记录或手写配置只带 ttsProtocol 时，自动识别为独立 TTS 服务商
    if (merged.type !== 'tts') merged.type = 'tts';
    merged.ttsProtocol = normalizeTtsProtocol(merged.ttsProtocol);
  }
  if (!['acp', 'api', 'local', 'tts'].includes(merged.type)) {
    merged.type = base.type;
  }
  if (merged.type === 'tts') {
    merged.ttsProtocol = normalizeTtsProtocol(merged.ttsProtocol || 'openai_tts');
    merged.ttsVoiceId = String(merged.ttsVoiceId || '').trim();
    merged.ttsModelId = String(merged.ttsModelId || merged.ttsModel || '').trim();
    merged.ttsEndpoint = String(merged.ttsEndpoint || '').trim();
    merged.ttsEmotion = String(merged.ttsEmotion || '').trim();
  } else {
    merged.ttsProtocol = '';
    merged.ttsVoiceId = '';
    merged.ttsModelId = '';
    merged.ttsEndpoint = '';
    merged.ttsEmotion = '';
  }
  merged.apiProtocol = normalizeProtocol(merged.apiProtocol);
  merged.cachedModels = Array.isArray(merged.cachedModels)
    ? merged.cachedModels.filter((m) => m && !isGhostModelOrUrl(m.id))
    : [];
  // 为官方 ACP 订阅通道（ChatGPT Codex CLI / Antigravity agy CLI）自动补齐原生 CLI 生图模型，
  // 让用户在「设置 -> 模型中心 -> 图像模型」中无需填 API Key 即可直接选用会员额度生图。
  if (merged.type === 'acp' && (id === 'chatgpt' || id === 'gemini')) {
    const nativeImg = id === 'chatgpt'
      ? { id: 'codex-image-gen', name: 'ChatGPT / Codex 原生生图（会员额度）', label: 'ChatGPT / Codex 原生生图（会员额度）', kind: 'image', owner: 'chatgpt' }
      : { id: 'antigravity-nano-banana', name: 'Antigravity Nano Banana 生图（会员额度）', label: 'Antigravity Nano Banana 生图（会员额度）', kind: 'image', owner: 'gemini' };
    if (!merged.cachedModels.some((m) => m && m.id === nativeImg.id)) {
      merged.cachedModels = [...merged.cachedModels, nativeImg];
    }
  }
  merged.thoughtCache = merged.thoughtCache && typeof merged.thoughtCache === 'object'
    ? merged.thoughtCache
    : {};
  merged.args = Array.isArray(merged.args) ? merged.args.map(String) : base.args;
  return merged;
}

function normalizeSlotBindings(rawBindings, fallbackProviderId = '') {
  const out = {
    llm: { ...DEFAULT_SLOT_BINDINGS.llm },
    fallbackLlm: { ...DEFAULT_SLOT_BINDINGS.fallbackLlm },
    image: { ...DEFAULT_SLOT_BINDINGS.image },
    video: { ...DEFAULT_SLOT_BINDINGS.video },
    tts: { ...DEFAULT_SLOT_BINDINGS.tts },
  };
  if (rawBindings && typeof rawBindings === 'object') {
    for (const key of ['llm', 'fallbackLlm', 'image', 'video']) {
      const b = rawBindings[key];
      if (!b || typeof b !== 'object') continue;
      const modelId = sanitizeGhostModelId(b.modelId);
      const providerId = modelId || !isGhostModelOrUrl(b.providerId)
        ? String(b.providerId || '').trim()
        : '';
      out[key] = {
        providerId: modelId ? (providerId || fallbackProviderId) : providerId,
        modelId,
        ...(key === 'llm' || key === 'fallbackLlm'
          ? { thoughtLevel: String(b.thoughtLevel || '').trim() }
          : {}),
      };
    }
    const rawTts = rawBindings.tts;
    if (rawTts && typeof rawTts === 'object') {
      out.tts = {
        providerId: isGhostModelOrUrl(rawTts.providerId) ? '' : String(rawTts.providerId || '').trim(),
        modelId: sanitizeGhostModelId(rawTts.modelId),
        defaultVoiceId: String(rawTts.defaultVoiceId || '').trim(),
        speed: normalizeTtsSpeed(rawTts.speed),
      };
    }
  }
  return out;
}

function normalizeTtsSpeed(value, fallback = 1) {
  const raw = value === undefined || value === null || value === '' ? NaN : Number(value);
  const fb = Number(fallback);
  const base = Number.isFinite(raw) ? raw : (Number.isFinite(fb) ? fb : 1);
  return Math.round(Math.min(2, Math.max(0.5, base)) * 100) / 100;
}

function deriveLegacySlots(slotBindings = {}) {
  return {
    llm: sanitizeGhostModelId(slotBindings.llm?.modelId),
    workerLlm: sanitizeGhostModelId(slotBindings.fallbackLlm?.modelId),
    image: sanitizeGhostModelId(slotBindings.image?.modelId),
    video: sanitizeGhostModelId(slotBindings.video?.modelId),
    tts: sanitizeGhostModelId(slotBindings.tts?.modelId),
  };
}

function getEffectiveProviderId(cfg) {
  const llmPid = cfg.slotBindings?.llm?.providerId;
  if (llmPid && cfg.providers?.[llmPid]) return llmPid;
  if (cfg.activeProviderId && cfg.providers?.[cfg.activeProviderId]) return cfg.activeProviderId;
  return 'deepseek';
}

function loadRawConfig(configPath) {
  const base = defaultConfig();
  try {
    if (!fs.existsSync(configPath)) return base;
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return base;

    const providers = buildDefaultProviders();

    // 新格式读取
    if (parsed.providers && typeof parsed.providers === 'object') {
      for (const [pid, pObj] of Object.entries(parsed.providers)) {
        if (!pid || isGhostModelOrUrl(pid)) continue;
        providers[pid] = normalizeProviderRecord(pid, pObj);
      }
    } else if (parsed.provider && typeof parsed.provider === 'object') {
      // 老单 provider 自动迁移到对应多服务商记录中
      const legacyProv = parsed.provider;
      const legacySlots = parsed.slots || {};
      const targetId = inferProviderIdFromLegacy(legacyProv, legacySlots);
      const migratedUrl = isGhostModelOrUrl(legacyProv.baseUrl)
        ? (BUILTIN_SPEC_MAP.get(targetId)?.baseUrl || '')
        : (legacyProv.baseUrl ?? BUILTIN_SPEC_MAP.get(targetId)?.baseUrl ?? '');
      const hasLegacyData = Boolean(
        legacyProv.encryptedKey
        || (legacyProv.baseUrl && legacyProv.baseUrl !== 'https://api.deepseek.com/v1')
        || (Array.isArray(parsed.cachedModels) && parsed.cachedModels.length > 0),
      );
      providers[targetId] = normalizeProviderRecord(targetId, {
        ...providers[targetId],
        enabled: hasLegacyData || Boolean(legacyProv.encryptedKey),
        baseUrl: migratedUrl,
        apiProtocol: legacyProv.apiProtocol || providers[targetId].apiProtocol,
        customChatPath: legacyProv.customChatPath || '',
        customHeaders: legacyProv.customHeaders || '',
        encryptedKey: legacyProv.encryptedKey || '',
        keyHint: legacyProv.keyHint || '',
        cachedModels: Array.isArray(parsed.cachedModels) ? parsed.cachedModels : [],
        fetchedAt: typeof parsed.fetchedAt === 'string' ? parsed.fetchedAt : '',
      });
      base.activeProviderId = targetId;
    }

    const activeProviderId = (typeof parsed.activeProviderId === 'string' && providers[parsed.activeProviderId])
      ? parsed.activeProviderId
      : base.activeProviderId;

    let slotBindings;
    if (parsed.slotBindings && typeof parsed.slotBindings === 'object') {
      slotBindings = normalizeSlotBindings(parsed.slotBindings, activeProviderId);
      // 兼容「旧版 slotBindings 已移除 tts、但历史扁平 slots.tts 仍在」的中间版本配置
      if (!parsed.slotBindings.tts && parsed.slots && parsed.slots.tts) {
        slotBindings.tts.modelId = sanitizeGhostModelId(parsed.slots.tts);
      }
    } else {
      // 从老 slots 迁移
      const oldSlots = parsed.slots || {};
      const llmModel = sanitizeGhostModelId(oldSlots.llm);
      const workerModel = sanitizeGhostModelId(oldSlots.workerLlm);
      const imgModel = sanitizeGhostModelId(oldSlots.image);
      const vidModel = sanitizeGhostModelId(oldSlots.video);
      const ttsModel = sanitizeGhostModelId(oldSlots.tts);
      const inferredPid = parsed.provider ? inferProviderIdFromLegacy(parsed.provider, oldSlots) : activeProviderId;
      slotBindings = normalizeSlotBindings({
        llm: { providerId: llmModel ? inferredPid : '', modelId: llmModel, thoughtLevel: '' },
        fallbackLlm: { providerId: workerModel ? inferredPid : '', modelId: workerModel, thoughtLevel: '' },
        image: { providerId: imgModel ? inferredPid : '', modelId: imgModel },
        video: { providerId: vidModel ? inferredPid : '', modelId: vidModel },
        tts: { providerId: '', modelId: ttsModel, defaultVoiceId: '', speed: 1 },
      }, activeProviderId);
    }

    const rawLocal = parsed.localDetection && typeof parsed.localDetection === 'object'
      ? parsed.localDetection
      : {};
    const localDetection = {
      enabled: rawLocal.enabled !== false,
      extraServerUrls: Array.isArray(rawLocal.extraServerUrls)
        ? Array.from(new Set(rawLocal.extraServerUrls.map((u) => String(u || '').trim()).filter(Boolean)))
        : [],
      customAcpAgents: Array.isArray(rawLocal.customAcpAgents)
        ? rawLocal.customAcpAgents.filter((a) => a && typeof a === 'object' && a.id && a.binaryPath)
        : [],
    };

    const effectivePid = slotBindings.llm?.providerId || activeProviderId;
    const effectiveProv = providers[effectivePid] || providers.deepseek;

    return {
      providers,
      activeProviderId,
      slotBindings,
      localDetection,
      // 保留动态视图方便未改动的旧调用方读取 rawCfg.provider / rawCfg.slots / rawCfg.cachedModels
      provider: {
        id: effectiveProv.id,
        baseUrl: effectiveProv.baseUrl || '',
        apiProtocol: normalizeProtocol(effectiveProv.apiProtocol),
        customChatPath: effectiveProv.customChatPath || '',
        customHeaders: effectiveProv.customHeaders || '',
        encryptedKey: effectiveProv.encryptedKey || '',
        keyHint: effectiveProv.keyHint || '',
      },
      slots: deriveLegacySlots(slotBindings),
      cachedModels: Array.isArray(effectiveProv.cachedModels) ? effectiveProv.cachedModels : [],
      fetchedAt: effectiveProv.fetchedAt || '',
      giftCode: { ...base.giftCode, ...(parsed.giftCode || {}) },
      customWorkflowDir: typeof parsed.customWorkflowDir === 'string' ? parsed.customWorkflowDir : '',
      ffmpegPath: typeof parsed.ffmpegPath === 'string' ? parsed.ffmpegPath : '',
      uiPrefs: normalizeUiPrefs(parsed.uiPrefs),
      teamCollab: { ...DEFAULT_TEAM_COLLAB, ...(parsed.teamCollab || {}) },
      feishu: { ...base.feishu, ...(parsed.feishu || {}) },
      sopMarketUrl: typeof parsed.sopMarketUrl === 'string' && parsed.sopMarketUrl ? parsed.sopMarketUrl : base.sopMarketUrl,
    };
  } catch {
    const backupPath = `${configPath}.corrupt.bak`;
    try {
      if (!fs.existsSync(backupPath)) fs.copyFileSync(configPath, backupPath);
    } catch {}
    return base;
  }
}

function stripEphemeralFieldsForDisk(cfg) {
  const { provider: _p, slots: _s, cachedModels: _cm, fetchedAt: _fa, ...persisted } = cfg;
  return persisted;
}

function writeRawConfig(configPath, cfg) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const toSave = stripEphemeralFieldsForDisk(cfg);
  const tmpPath = `${configPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(toSave, null, 2), 'utf8');
  try {
    fs.renameSync(tmpPath, configPath);
  } catch {
    try {
      fs.copyFileSync(tmpPath, configPath);
    } finally {
      try { fs.unlinkSync(tmpPath); } catch {}
    }
  }
}

function sanitizeProviderPublic(p) {
  const spec = BUILTIN_SPEC_MAP.get(p.id);
  const isTts = p.type === 'tts';
  return {
    id: p.id,
    type: p.type,
    isCustom: !spec || p.id === 'custom',
    name: p.name || spec?.name || p.id,
    subtitle: p.subtitle || spec?.subtitle || (!spec ? (isTts ? '自定义 TTS 语音服务商' : '自定义兼容接口服务商') : ''),
    enabled: Boolean(p.enabled),
    baseUrl: p.baseUrl || '',
    apiProtocol: normalizeProtocol(p.apiProtocol),
    ttsProtocol: isTts ? normalizeTtsProtocol(p.ttsProtocol || 'openai_tts') : '',
    ttsVoiceId: isTts ? String(p.ttsVoiceId || '') : '',
    ttsModelId: isTts ? String(p.ttsModelId || '') : '',
    ttsEndpoint: isTts ? String(p.ttsEndpoint || '') : '',
    ttsEmotion: isTts ? String(p.ttsEmotion || '') : '',
    customChatPath: p.customChatPath || '',
    customHeaders: redactCustomHeadersForPublic(p.customHeaders || '', p.customHeadersHints),
    hasSavedKey: Boolean(p.encryptedKey),
    keyHint: p.keyHint || '',
    acpAgentId: p.acpAgentId || '',
    binaryPath: p.binaryPath || '',
    args: Array.isArray(p.args) ? p.args : [],
    accountLabel: p.accountLabel || '',
    tierLabel: p.tierLabel || '',
    cachedModels: Array.isArray(p.cachedModels) ? p.cachedModels : [],
    thoughtCache: p.thoughtCache && typeof p.thoughtCache === 'object' ? p.thoughtCache : {},
    quota: p.quota || null,
    fetchedAt: p.fetchedAt || '',
    consoleUrl: p.consoleUrl || spec?.consoleUrl || '',
    officialUrl: spec?.officialUrl || '',
    needsApiKey: spec ? spec.needsApiKey !== false : (isTts ? normalizeTtsProtocol(p.ttsProtocol || 'openai_tts') !== 'edge_tts_free' : p.type === 'api'),
    supportsManagedDownload: Boolean(spec?.supportsManagedDownload),
    quotaKind: spec?.quotaKind || (p.type === 'acp' ? 'acp' : (isTts ? 'tts_byok' : 'newapi')),
  };
}

function toPublicState(cfg, encryptionAvailable = true) {
  const providersPublic = {};
  for (const [pid, pObj] of Object.entries(cfg.providers || {})) {
    providersPublic[pid] = sanitizeProviderPublic(pObj);
  }
  const effectivePid = getEffectiveProviderId(cfg);
  const activeProv = providersPublic[effectivePid] || sanitizeProviderPublic(createEmptyProviderEntry('deepseek'));
  const slotBindings = normalizeSlotBindings(cfg.slotBindings, effectivePid);

  return {
    encryptionAvailable: !!encryptionAvailable,
    providers: providersPublic,
    providerCatalog: BUILTIN_PROVIDER_SPECS.map((s) => ({
      id: s.id,
      type: s.type,
      name: s.name,
      subtitle: s.subtitle,
      baseUrl: s.baseUrl,
      apiProtocol: s.apiProtocol,
      acpAgentId: s.acpAgentId || '',
      consoleUrl: s.consoleUrl || '',
      officialUrl: s.officialUrl || '',
      needsApiKey: s.needsApiKey !== false,
      supportsManagedDownload: Boolean(s.supportsManagedDownload),
    })),
    ttsProtocolCatalog: TTS_PROTOCOL_SPECS.map((s) => ({ ...s })),
    activeProviderId: cfg.activeProviderId || effectivePid,
    slotBindings,
    localDetection: cfg.localDetection || { ...DEFAULT_LOCAL_DETECTION },
    // 向后兼容的扁平脱敏视图
    provider: {
      id: activeProv.id,
      type: activeProv.type,
      name: activeProv.name,
      baseUrl: activeProv.baseUrl,
      apiProtocol: activeProv.apiProtocol,
      customChatPath: activeProv.customChatPath,
      customHeaders: activeProv.customHeaders,
      hasSavedKey: activeProv.hasSavedKey,
      keyHint: activeProv.keyHint,
    },
    slots: deriveLegacySlots(slotBindings),
    cachedModels: activeProv.cachedModels || [],
    fetchedAt: activeProv.fetchedAt || '',
    giftCode: {
      verified: Boolean(cfg.giftCode && cfg.giftCode.verified),
      code: (cfg.giftCode && cfg.giftCode.code) || '',
      verifiedAt: (cfg.giftCode && cfg.giftCode.verifiedAt) || '',
    },
    customWorkflowDir: cfg.customWorkflowDir || '',
    ffmpegPath: cfg.ffmpegPath || '',
    uiPrefs: normalizeUiPrefs(cfg.uiPrefs),
    teamCollab: { ...DEFAULT_TEAM_COLLAB, ...(cfg.teamCollab || {}) },
    feishu: {
      appId: cfg.feishu?.appId || '',
      hasSecret: Boolean(cfg.feishu?.encryptedSecret),
      secretHint: cfg.feishu?.secretHint || '',
    },
    sopMarketUrl: cfg.sopMarketUrl || '',
  };
}

function applyProviderUpdate(target, updateObj, codec) {
  if (!updateObj || typeof updateObj !== 'object') return target;
  const hasTtsProtocolPatch = typeof updateObj.ttsProtocol === 'string'
    && Boolean(normalizeTtsProtocol(updateObj.ttsProtocol, ''));
  if (typeof updateObj.name === 'string' && updateObj.name.trim()) {
    target.name = updateObj.name.trim();
  }
  if (typeof updateObj.subtitle === 'string') {
    target.subtitle = updateObj.subtitle.trim();
  }
  if (['acp', 'api', 'local', 'tts'].includes(updateObj.type)) {
    target.type = updateObj.type;
  } else if (hasTtsProtocolPatch) {
    target.type = 'tts';
  }
  if (typeof updateObj.enabled === 'boolean') {
    target.enabled = updateObj.enabled;
  }
  if (typeof updateObj.baseUrl === 'string') {
    target.baseUrl = isGhostModelOrUrl(updateObj.baseUrl) ? '' : updateObj.baseUrl.trim();
  }
  if (typeof updateObj.apiProtocol === 'string') {
    target.apiProtocol = normalizeProtocol(updateObj.apiProtocol);
  }
  if (hasTtsProtocolPatch) {
    target.ttsProtocol = normalizeTtsProtocol(updateObj.ttsProtocol);
  }
  if (target.type === 'tts') {
    if (!normalizeTtsProtocol(target.ttsProtocol, '')) target.ttsProtocol = 'openai_tts';
    if (typeof updateObj.ttsVoiceId === 'string') target.ttsVoiceId = updateObj.ttsVoiceId.trim();
    if (typeof updateObj.ttsModelId === 'string') target.ttsModelId = updateObj.ttsModelId.trim();
    else if (typeof updateObj.ttsModel === 'string') target.ttsModelId = updateObj.ttsModel.trim();
    if (typeof updateObj.ttsEndpoint === 'string') target.ttsEndpoint = updateObj.ttsEndpoint.trim();
    if (typeof updateObj.ttsEmotion === 'string') target.ttsEmotion = updateObj.ttsEmotion.trim();
  } else {
    target.ttsProtocol = '';
    target.ttsVoiceId = '';
    target.ttsModelId = '';
    target.ttsEndpoint = '';
    target.ttsEmotion = '';
  }
  if (typeof updateObj.customChatPath === 'string') {
    target.customChatPath = updateObj.customChatPath.trim();
  }
  if (typeof updateObj.customHeaders === 'string') {
    const secured = splitAndEncryptCustomHeaders(
      updateObj.customHeaders,
      codec,
      target.encryptedCustomHeaders || '',
      target.customHeadersHints || {},
    );
    target.customHeaders = secured.publicHeaders;
    target.encryptedCustomHeaders = secured.encryptedSensitiveHeaders;
    target.customHeadersHints = secured.headerHints;
  }
  if (typeof updateObj.acpAgentId === 'string') {
    target.acpAgentId = updateObj.acpAgentId.trim();
  }
  if (typeof updateObj.binaryPath === 'string') {
    target.binaryPath = updateObj.binaryPath.trim();
  }
  if (Array.isArray(updateObj.args)) {
    target.args = updateObj.args.map(String);
  }
  if (typeof updateObj.accountLabel === 'string') {
    target.accountLabel = updateObj.accountLabel.trim();
  }
  if (typeof updateObj.tierLabel === 'string') {
    target.tierLabel = updateObj.tierLabel.trim();
  }
  if (Array.isArray(updateObj.cachedModels)) {
    target.cachedModels = mergeCachedWithManualModels(
      target.cachedModels,
      updateObj.cachedModels,
      { replaceManual: Boolean(updateObj.replaceManualModels) },
    );
  }
  const manualAdditions = [
    ...(updateObj.addManualModel ? [updateObj.addManualModel] : []),
    ...(Array.isArray(updateObj.addManualModels) ? updateObj.addManualModels : []),
  ];
  if (manualAdditions.length > 0) {
    const curList = Array.isArray(target.cachedModels) ? [...target.cachedModels] : [];
    for (const rawAdd of manualAdditions) {
      const entry = normalizeManualModelEntry(rawAdd);
      if (!entry) continue;
      const filtered = curList.filter((m) => m && m.id !== entry.id);
      curList.length = 0;
      curList.push(entry, ...filtered);
      target.enabled = true;
    }
    target.cachedModels = curList;
  }
  if (updateObj.removeManualModel !== undefined && updateObj.removeManualModel !== null) {
    const remId = typeof updateObj.removeManualModel === 'string'
      ? updateObj.removeManualModel.trim()
      : String(updateObj.removeManualModel?.id || updateObj.removeManualModel?.modelId || '').trim();
    if (remId && Array.isArray(target.cachedModels)) {
      target.cachedModels = target.cachedModels.filter((m) => m && m.id !== remId);
    }
  }
  if (updateObj.thoughtCache && typeof updateObj.thoughtCache === 'object') {
    target.thoughtCache = { ...(target.thoughtCache || {}), ...updateObj.thoughtCache };
  }
  if (updateObj.quota !== undefined) {
    target.quota = updateObj.quota;
  }
  if (typeof updateObj.fetchedAt === 'string') {
    target.fetchedAt = updateObj.fetchedAt;
  }
  if (typeof updateObj.consoleUrl === 'string') {
    target.consoleUrl = updateObj.consoleUrl.trim();
  }
  if (updateObj.clearKey) {
    target.encryptedKey = '';
    target.keyHint = '';
  } else if (typeof updateObj.apiKey === 'string' && updateObj.apiKey.trim()) {
    const cleanKey = updateObj.apiKey.trim();
    if (!codec || typeof codec.encrypt !== 'function' || !codec.isAvailable()) {
      throw new Error('当前系统密钥存储不可用，已拒绝明文保存 API Key。');
    }
    target.encryptedKey = codec.encrypt(cleanKey);
    target.keyHint = maskKey(cleanKey);
    target.enabled = true;
  }
  return target;
}

function saveConfigPatch(configPath, patch = {}, codec) {
  const current = loadRawConfig(configPath);
  if (!current.providers || typeof current.providers !== 'object') {
    current.providers = buildDefaultProviders();
  }

  const removedModelsByProvider = [];
  const collectRemovedModel = (pid, pPatch) => {
    if (!pid || !pPatch || pPatch.removeManualModel === undefined || pPatch.removeManualModel === null) return;
    const remId = typeof pPatch.removeManualModel === 'string'
      ? pPatch.removeManualModel.trim()
      : String(pPatch.removeManualModel?.id || pPatch.removeManualModel?.modelId || '').trim();
    if (remId) removedModelsByProvider.push({ pid, remId });
  };

  // 1. 显式多服务商批量更新
  if (patch.providers && typeof patch.providers === 'object') {
    for (const [pid, pPatch] of Object.entries(patch.providers)) {
      if (!pid || isGhostModelOrUrl(pid) || !pPatch || typeof pPatch !== 'object') continue;
      if (!current.providers[pid]) {
        current.providers[pid] = createEmptyProviderEntry(pid, pPatch);
      }
      applyProviderUpdate(current.providers[pid], pPatch, codec);
      collectRemovedModel(pid, pPatch);
    }
  }

  // 2. 单个服务商快捷更新
  if (patch.upsertProvider && typeof patch.upsertProvider === 'object') {
    const pid = String(patch.upsertProvider.id || current.activeProviderId || 'custom').trim();
    if (pid && !isGhostModelOrUrl(pid)) {
      if (!current.providers[pid]) {
        current.providers[pid] = createEmptyProviderEntry(pid, patch.upsertProvider);
      }
      applyProviderUpdate(current.providers[pid], patch.upsertProvider, codec);
      collectRemovedModel(pid, patch.upsertProvider);
      if (patch.setActive !== false && patch.upsertProvider.setActive) {
        current.activeProviderId = pid;
      }
    }
  }

  for (const { pid, remId } of removedModelsByProvider) {
    for (const key of ['llm', 'fallbackLlm', 'image', 'video', 'tts']) {
      if (current.slotBindings[key]?.providerId === pid && current.slotBindings[key]?.modelId === remId) {
        current.slotBindings[key] = { ...DEFAULT_SLOT_BINDINGS[key] };
      }
    }
  }

  if (typeof patch.removeProviderId === 'string' && patch.removeProviderId.trim()) {
    const remId = patch.removeProviderId.trim();
    if (!BUILTIN_SPEC_MAP.has(remId)) {
      delete current.providers[remId];
    } else if (current.providers[remId]) {
      current.providers[remId] = createEmptyProviderEntry(remId);
    }
    for (const key of ['llm', 'fallbackLlm', 'image', 'video', 'tts']) {
      if (current.slotBindings[key]?.providerId === remId) {
        current.slotBindings[key] = { ...DEFAULT_SLOT_BINDINGS[key] };
      }
    }
  }

  if (typeof patch.activeProviderId === 'string' && patch.activeProviderId.trim()) {
    const nextPid = patch.activeProviderId.trim();
    if (!current.providers[nextPid]) {
      current.providers[nextPid] = createEmptyProviderEntry(nextPid);
    }
    current.activeProviderId = nextPid;
  }

  // 3. 向下兼容：旧单 provider 补丁映射到对应 providerId，绝不覆盖其他服务商
  if (patch.provider && typeof patch.provider === 'object') {
    const targetPid = String(
      patch.provider.id
      || patch.activeProviderId
      || (patch.provider.baseUrl ? inferProviderIdFromLegacy(patch.provider, patch.slots || {}) : '')
      || getEffectiveProviderId(current)
      || 'custom',
    ).trim();
    if (!current.providers[targetPid]) {
      current.providers[targetPid] = createEmptyProviderEntry(targetPid, patch.provider);
    }
    applyProviderUpdate(current.providers[targetPid], patch.provider, codec);
    current.activeProviderId = targetPid;
  }

  // 4. 顶层 cachedModels / fetchedAt 兼容写入当前 activeProviderId
  const targetForCache = current.providers[current.activeProviderId] || current.providers[getEffectiveProviderId(current)];
  if (targetForCache) {
    if (Array.isArray(patch.cachedModels)) {
      targetForCache.cachedModels = mergeCachedWithManualModels(
        targetForCache.cachedModels,
        patch.cachedModels,
        { replaceManual: Boolean(patch.replaceManualModels) },
      );
    }
    if (typeof patch.fetchedAt === 'string') {
      targetForCache.fetchedAt = patch.fetchedAt;
    }
  }

  // 5. 新版跨服务商槽位绑定
  if (patch.slotBindings && typeof patch.slotBindings === 'object') {
    const mergedBindings = { ...current.slotBindings };
    for (const key of ['llm', 'fallbackLlm', 'image', 'video', 'tts']) {
      if (patch.slotBindings[key] && typeof patch.slotBindings[key] === 'object') {
        const nextB = {
          ...(mergedBindings[key] || DEFAULT_SLOT_BINDINGS[key]),
          ...patch.slotBindings[key],
        };
        nextB.modelId = sanitizeGhostModelId(nextB.modelId);
        if (!nextB.modelId && isGhostModelOrUrl(nextB.providerId)) {
          nextB.providerId = '';
        }
        if (key === 'tts') {
          nextB.defaultVoiceId = String(nextB.defaultVoiceId || '').trim();
          nextB.speed = normalizeTtsSpeed(nextB.speed);
        }
        mergedBindings[key] = nextB;
      }
    }
    current.slotBindings = normalizeSlotBindings(mergedBindings, current.activeProviderId);
  }

  // 6. 向下兼容：旧扁平 slots 同步更新 slotBindings
  if (patch.slots && typeof patch.slots === 'object') {
    const fallbackPid = current.activeProviderId || getEffectiveProviderId(current);
    const applyLegacySlot = (bindingKey, modelVal, fallbackToActive = true) => {
      if (modelVal === undefined) return;
      const cleanModel = sanitizeGhostModelId(modelVal);
      const curB = current.slotBindings[bindingKey] || {};
      current.slotBindings[bindingKey] = {
        ...curB,
        providerId: cleanModel ? (curB.providerId || (fallbackToActive ? fallbackPid : '')) : '',
        modelId: cleanModel,
      };
    };
    applyLegacySlot('llm', patch.slots.llm);
    applyLegacySlot('fallbackLlm', patch.slots.workerLlm);
    applyLegacySlot('image', patch.slots.image);
    applyLegacySlot('video', patch.slots.video);
    applyLegacySlot('tts', patch.slots.tts, false);
  }

  // 7. 本地检测配置
  if (patch.localDetection && typeof patch.localDetection === 'object') {
    const curLd = current.localDetection || { ...DEFAULT_LOCAL_DETECTION };
    current.localDetection = {
      enabled: patch.localDetection.enabled !== undefined ? Boolean(patch.localDetection.enabled) : curLd.enabled,
      extraServerUrls: Array.isArray(patch.localDetection.extraServerUrls)
        ? Array.from(new Set(patch.localDetection.extraServerUrls.map((u) => String(u || '').trim()).filter(Boolean)))
        : curLd.extraServerUrls,
      customAcpAgents: Array.isArray(patch.localDetection.customAcpAgents)
        ? patch.localDetection.customAcpAgents.filter((a) => a && typeof a === 'object' && a.id && a.binaryPath)
        : curLd.customAcpAgents,
    };
  }

  if (patch.giftCode && typeof patch.giftCode === 'object') {
    current.giftCode = { ...current.giftCode, ...patch.giftCode };
  }
  if (typeof patch.customWorkflowDir === 'string') {
    current.customWorkflowDir = patch.customWorkflowDir.trim();
  }
  if (typeof patch.ffmpegPath === 'string') {
    current.ffmpegPath = patch.ffmpegPath.trim();
  }
  if (patch.uiPrefs && typeof patch.uiPrefs === 'object') {
    current.uiPrefs = normalizeUiPrefs(current.uiPrefs, patch.uiPrefs);
  }
  if (patch.teamCollab && typeof patch.teamCollab === 'object') {
    current.teamCollab = { ...DEFAULT_TEAM_COLLAB, ...current.teamCollab, ...patch.teamCollab };
  }
  if (patch.feishu && typeof patch.feishu === 'object') {
    if (typeof patch.feishu.appId === 'string') current.feishu.appId = patch.feishu.appId.trim();
    if (patch.feishu.clearSecret) {
      current.feishu.encryptedSecret = '';
      current.feishu.secretHint = '';
    } else if (typeof patch.feishu.appSecret === 'string' && patch.feishu.appSecret.trim()) {
      const s = patch.feishu.appSecret.trim();
      if (!codec || typeof codec.encrypt !== 'function' || !codec.isAvailable()) {
        throw new Error('当前系统密钥存储不可用，已拒绝明文保存飞书密钥。');
      }
      current.feishu.encryptedSecret = codec.encrypt(s);
      current.feishu.secretHint = maskKey(s);
    }
  }
  if (typeof patch.sopMarketUrl === 'string' && patch.sopMarketUrl.trim()) {
    current.sopMarketUrl = patch.sopMarketUrl.trim();
  }

  writeRawConfig(configPath, current);
  return loadRawConfig(configPath);
}

function decryptWithCodec(cipher, codec) {
  if (!cipher || !codec || typeof codec.decrypt !== 'function' || !codec.isAvailable()) return '';
  try {
    return codec.decrypt(cipher);
  } catch {
    return '';
  }
}

function resolveRawKey(configPath, overrideKey, codec, providerId = '') {
  if (typeof overrideKey === 'string' && overrideKey.trim()) {
    return overrideKey.trim();
  }
  const cfg = loadRawConfig(configPath);
  const pid = providerId || getEffectiveProviderId(cfg);
  const prov = cfg.providers?.[pid];
  return decryptWithCodec(prov?.encryptedKey || cfg.provider?.encryptedKey, codec);
}

/**
 * 解析指定槽位或指定服务商的完整运行时配置（含解密后 apiKey）。
 */
function resolveProviderRuntimeConfig(configPath, { slot = 'llm', providerId = '', codec = null, userDataDir = '' } = {}) {
  const cfg = loadRawConfig(configPath);
  const binding = cfg.slotBindings?.[slot] || {};
  const isTts = slot === 'tts';
  const pid = providerId || binding.providerId || (isTts ? '' : getEffectiveProviderId(cfg));
  const prov = pid
    ? (cfg.providers?.[pid] || createEmptyProviderEntry(pid))
    : {
      id: '',
      type: isTts ? 'tts' : 'api',
      name: '',
      baseUrl: '',
      apiProtocol: 'auto',
      encryptedKey: '',
      cachedModels: [],
      thoughtCache: {},
      args: [],
      ttsProtocol: '',
      ttsVoiceId: '',
      ttsModelId: '',
      ttsEndpoint: '',
      ttsEmotion: '',
    };
  const apiKey = decryptWithCodec(prov.encryptedKey, codec);
  return {
    providerId: pid,
    providerType: prov.type || 'api',
    providerName: prov.name || pid,
    baseUrl: prov.baseUrl || '',
    apiProtocol: normalizeProtocol(prov.apiProtocol),
    customChatPath: prov.customChatPath || '',
    customHeaders: restoreCustomHeadersWithSecrets(prov.customHeaders || '', prov.encryptedCustomHeaders || '', codec),
    apiKey,
    acpAgentId: prov.acpAgentId || '',
    binaryPath: prov.binaryPath || '',
    acpArgs: Array.isArray(prov.args) ? prov.args : [],
    modelId: isTts
      ? (binding.modelId || prov.ttsModelId || '')
      : (binding.modelId || ''),
    thoughtLevel: binding.thoughtLevel || '',
    thoughtCache: prov.thoughtCache || {},
    ...(isTts ? {
      ttsProtocol: prov.ttsProtocol || '',
      ttsVoiceId: prov.ttsVoiceId || '',
      ttsModelId: prov.ttsModelId || '',
      ttsEndpoint: prov.ttsEndpoint || '',
      ttsEmotion: prov.ttsEmotion || '',
      defaultVoiceId: binding.defaultVoiceId || '',
      speed: normalizeTtsSpeed(binding.speed),
    } : {}),
    userDataDir,
  };
}

function resolveProviderForMediaNode(configPath, {
  kind = 'image',
  model = '',
  modelProviderId = '',
  codec = null,
  userDataDir = '',
} = {}) {
  const cfg = loadRawConfig(configPath);
  const slot = kind === 'video'
    ? 'video'
    : (kind === 'text' ? 'llm' : (kind === 'audio' ? 'tts' : 'image'));
  const cleanModel = String(model || '').trim();
  const cleanPid = String(modelProviderId || '').trim();
  const slotRt = resolveProviderRuntimeConfig(configPath, {
    slot,
    codec,
    userDataDir,
  });

  if (cleanPid && cfg.providers?.[cleanPid]) {
    const rt = resolveProviderRuntimeConfig(configPath, {
      slot,
      providerId: cleanPid,
      codec,
      userDataDir,
    });
    return {
      ...rt,
      modelId: cleanModel || rt.modelId,
    };
  }

  if (cleanModel) {
    const slotProv = cfg.providers?.[slotRt.providerId];
    const slotHasModel = Boolean(
      slotProv
      && slotProv.enabled !== false
      && (
        cleanModel === slotRt.modelId
        || (Array.isArray(slotProv.cachedModels) && slotProv.cachedModels.some((m) => m && m.id === cleanModel))
      ),
    );
    if (slotHasModel) {
      return {
        ...slotRt,
        modelId: cleanModel,
      };
    }

    const allowAcp = kind === 'text' || kind === 'image';
    for (const [pid, prov] of Object.entries(cfg.providers || {})) {
      if (!prov || prov.enabled === false) continue;
      if (!allowAcp && prov.type === 'acp') continue;
      const hasMatch = Array.isArray(prov.cachedModels) && prov.cachedModels.some((m) => m && m.id === cleanModel);
      if (hasMatch) {
        const rt = resolveProviderRuntimeConfig(configPath, {
          slot,
          providerId: pid,
          codec,
          userDataDir,
        });
        return {
          ...rt,
          modelId: cleanModel,
        };
      }
    }
  }

  return {
    ...slotRt,
    modelId: cleanModel || slotRt.modelId,
  };
}

function resolveFeishuSecret(configPath, overrideSecret, codec) {
  if (typeof overrideSecret === 'string' && overrideSecret.trim()) {
    return overrideSecret.trim();
  }
  const cfg = loadRawConfig(configPath);
  return decryptWithCodec(cfg.feishu?.encryptedSecret, codec);
}

function redactSecrets(text, secrets = []) {
  let out = String(text ?? '');
  for (const s of secrets) {
    const clean = String(s || '').trim();
    if (clean.length >= 4) {
      out = out.split(clean).join(maskKey(clean));
    }
  }
  return out;
}

function resetUiPrefs(configPath) {
  const current = loadRawConfig(configPath);
  current.uiPrefs = { ...defaultUiPrefs(), onboarded: true };
  writeRawConfig(configPath, current);
  return current;
}

module.exports = {
  DEFAULT_SLOTS,
  DEFAULT_SLOT_BINDINGS,
  DEFAULT_LOCAL_DETECTION,
  TTS_PROTOCOLS,
  TTS_PROTOCOL_SPECS,
  BUILTIN_PROVIDER_SPECS,
  BUILTIN_SPEC_MAP,
  maskKey,
  redactSecrets,
  isGhostModelOrUrl,
  normalizeProtocol,
  normalizeTtsProtocol,
  normalizeTtsSpeed,
  createEmptyProviderEntry,
  loadRawConfig,
  writeRawConfig,
  toPublicState,
  saveConfigPatch,
  resetUiPrefs,
  resolveRawKey,
  resolveProviderRuntimeConfig,
  resolveProviderForMediaNode,
  resolveFeishuSecret,
};
