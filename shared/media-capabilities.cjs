'use strict';
/**
 * 前后端同构媒体模型能力注册表（切片卡 4 · 模块 B）：
 * - 统一管理生图/生视频模型的功能模式、最大参考图数、画幅比例、分辨率/清晰度、时长与协议族；
 * - 统一提供标准像素换算 resolvePixelDimensions，确保无限画布、主对话与 SOP 表单三端口径一致；
 * - 零新增外部依赖，支持厂商元数据覆写与未知自定义模型安全默认画像。
 */

const IMAGE_MODE_LABELS = {
  t2i: '文生图',
  i2i_ref: '参考图生图',
  image_edit: '图片编辑',
  inpaint_outpaint: '局部重绘',
};

const IMAGE_MODE_OPTIONS = [
  { value: 't2i', label: '文生图' },
  { value: 'i2i_ref', label: '参考图生图' },
  { value: 'image_edit', label: '图片编辑' },
  { value: 'inpaint_outpaint', label: '局部重绘' },
];

const IMAGE_ASPECT_RATIOS = [
  'match_input',
  '16:9',
  '9:16',
  '1:1',
  '3:4',
  '4:3',
  '2:3',
  '3:2',
];

const IMAGE_ASPECT_RATIO_OPTIONS = [
  { value: 'match_input', label: '跟随原图', desc: '按输入参考图比例自动匹配' },
  { value: '16:9', label: '16:9 横屏', desc: '电影宽屏 / B站横版' },
  { value: '9:16', label: '9:16 竖屏', desc: '抖音 / 小红书竖版视频' },
  { value: '1:1', label: '1:1 方图', desc: '头像 / 社交方图' },
  { value: '3:4', label: '3:4 竖图', desc: '证件照 / 电商主图 / 小红书' },
  { value: '4:3', label: '4:3 横图', desc: '经典摄影画幅' },
  { value: '2:3', label: '2:3 海报', desc: '竖版海报 / 写真' },
  { value: '3:2', label: '3:2 相机', desc: '单反全画幅比例' },
];

const IMAGE_RESOLUTION_OPTIONS = ['1K', '2K', '4K'];

const VIDEO_MODE_LABELS = {
  t2v: '文生视频',
  i2v_first: '首帧生视频',
  i2v_first_last: '首尾帧生视频',
  ref2v: '参考图生视频',
};

const VIDEO_MODE_OPTIONS = [
  { value: 't2v', label: '文生视频' },
  { value: 'i2v_first', label: '首帧生视频' },
  { value: 'i2v_first_last', label: '首尾帧生视频' },
  { value: 'ref2v', label: '参考图生视频' },
];

const VIDEO_ASPECT_RATIOS = ['adaptive', '16:9', '9:16', '1:1', '3:4', '4:3'];

const VIDEO_ASPECT_RATIO_OPTIONS = [
  { value: 'adaptive', label: '跟随首帧', desc: '按首帧画面比例自动适配' },
  { value: '16:9', label: '16:9 横屏', desc: '宽屏成片' },
  { value: '9:16', label: '9:16 竖屏', desc: '竖屏短视频' },
  { value: '1:1', label: '1:1 方画幅', desc: '方形成片' },
  { value: '3:4', label: '3:4 竖画幅', desc: '竖向展示' },
  { value: '4:3', label: '4:3 横画幅', desc: '标准横向' },
];

const VIDEO_RESOLUTION_OPTIONS = ['480p', '720p', '1080p'];
const VIDEO_DURATION_OPTIONS = ['auto', 4, 5, 6, 7, 8, 10, 15];

const PIXEL_TABLE = {
  '1K': {
    '1:1': [1024, 1024],
    '16:9': [1344, 768],
    '9:16': [768, 1344],
    '3:4': [768, 1024],
    '4:3': [1024, 768],
    '2:3': [832, 1248],
    '3:2': [1248, 832],
  },
  '2K': {
    '1:1': [2048, 2048],
    '16:9': [2048, 1152],
    '9:16': [1152, 2048],
    '3:4': [1536, 2048],
    '4:3': [2048, 1536],
    '2:3': [1360, 2040],
    '3:2': [2040, 1360],
  },
  '4K': {
    '1:1': [4096, 4096],
    '16:9': [4096, 2304],
    '9:16': [2304, 4096],
    '3:4': [3072, 4096],
    '4:3': [4096, 3072],
    '2:3': [2720, 4080],
    '3:2': [4080, 2720],
  },
};

function normalizeResolutionTier(resolution = '') {
  const raw = String(resolution || '').trim().toUpperCase();
  if (raw === '4K' || raw === 'ULTRA' || raw === 'UHD') return '4K';
  if (raw === '2K' || raw === 'HD' || raw === 'HIGH') return '2K';
  if (raw === '1K' || raw === 'SD' || raw === 'FAST') return '1K';
  return '1K';
}

function sanitizeNodeResolution(resolution = '', caps = null) {
  const allowed = Array.isArray(caps?.resolutions) && caps.resolutions.length > 0
    ? caps.resolutions
    : IMAGE_RESOLUTION_OPTIONS;
  const raw = String(resolution || '').trim();
  if (raw) {
    const exact = allowed.find((item) => String(item).toUpperCase() === raw.toUpperCase());
    if (exact) return exact;
    const normalized = normalizeResolutionTier(raw);
    const matched = allowed.find((item) => String(item).toUpperCase() === normalized);
    if (matched) return matched;
  }
  return caps?.defaultResolution || allowed[0] || '1K';
}

function resolveLegacyOrStandardSize({
  aspectRatio = '',
  isVertical = false,
  resolution = '',
  inputDimensions = null,
  delimiter = 'x',
} = {}) {
  const raw = String(aspectRatio || '').trim().toLowerCase();
  const cleanRes = String(resolution || '').trim();
  if (/^\d{3,4}[x×*]\d{3,4}$/i.test(raw)) {
    return raw.replace(/[x×*]/gi, delimiter);
  }
  if (!cleanRes && delimiter === 'x') {
    if (raw === '1:1' || /1\s*[:：]\s*1/.test(raw) || raw === 'square' || raw.includes('方')) {
      return '1024x1024';
    }
    if (raw === '9:16' || /9\s*[:：]\s*16/.test(raw) || raw.includes('竖') || (!raw && isVertical)) {
      return '1024x1792';
    }
    if (!raw || raw === '16:9' || /16\s*[:：]\s*9/.test(raw) || raw.includes('横')) {
      return '1792x1024';
    }
  }
  return resolvePixelDimensions({
    aspectRatio: aspectRatio || (isVertical ? '9:16' : '16:9'),
    resolution: cleanRes || '1K',
    delimiter,
    isVertical,
    inputDimensions,
  }).size;
}

function normalizeAspectRatioKey(aspectRatio = '', isVertical = false) {
  const raw = String(aspectRatio || '').trim().toLowerCase();
  if (!raw) return isVertical ? '9:16' : '16:9';
  if (raw === 'match_input' || raw === 'adaptive' || raw.includes('跟随')) return 'match_input';
  if (raw === 'square' || raw === '1:1' || /1\s*[:：]\s*1/.test(raw) || raw.includes('方')) return '1:1';
  if (raw === '9:16' || /9\s*[:：]\s*16/.test(raw) || raw.includes('竖屏')) return '9:16';
  if (raw === '16:9' || /16\s*[:：]\s*9/.test(raw) || raw.includes('横屏')) return '16:9';
  if (raw === '3:4' || /3\s*[:：]\s*4/.test(raw)) return '3:4';
  if (raw === '4:3' || /4\s*[:：]\s*3/.test(raw)) return '4:3';
  if (raw === '2:3' || /2\s*[:：]\s*3/.test(raw)) return '2:3';
  if (raw === '3:2' || /3\s*[:：]\s*2/.test(raw)) return '3:2';
  return isVertical ? '9:16' : '16:9';
}

function closestStandardRatio(width, height) {
  const w = Number(width);
  const h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return '1:1';
  const target = w / h;
  const candidates = [
    ['1:1', 1],
    ['16:9', 16 / 9],
    ['9:16', 9 / 16],
    ['3:4', 3 / 4],
    ['4:3', 4 / 3],
    ['2:3', 2 / 3],
    ['3:2', 3 / 2],
  ];
  let best = '1:1';
  let bestDiff = Infinity;
  for (const [label, r] of candidates) {
    const diff = Math.abs(target - r);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = label;
    }
  }
  return best;
}

function resolvePixelDimensions({
  aspectRatio = '16:9',
  resolution = '1K',
  delimiter = 'x',
  isVertical = false,
  inputDimensions = null,
} = {}) {
  const explicit = /^(\d{3,4})\s*[x×*]\s*(\d{3,4})$/i.exec(String(aspectRatio || '').trim());
  if (explicit) {
    const w = Math.max(256, Math.round(Number(explicit[1]) / 8) * 8);
    const h = Math.max(256, Math.round(Number(explicit[2]) / 8) * 8);
    return {
      width: w,
      height: h,
      size: `${w}${delimiter}${h}`,
      aspectRatio: closestStandardRatio(w, h),
      resolution: normalizeResolutionTier(resolution),
    };
  }

  const tier = normalizeResolutionTier(resolution);
  let ratioKey = normalizeAspectRatioKey(aspectRatio, isVertical);
  if (ratioKey === 'match_input') {
    if (inputDimensions && inputDimensions.width > 0 && inputDimensions.height > 0) {
      const targetLong = tier === '4K' ? 4096 : (tier === '2K' ? 2048 : 1024);
      const scale = targetLong / Math.max(inputDimensions.width, inputDimensions.height);
      const roundEven8 = (n) => Math.max(256, Math.round((n * scale) / 8) * 8);
      const w = roundEven8(inputDimensions.width);
      const h = roundEven8(inputDimensions.height);
      return {
        width: w,
        height: h,
        size: `${w}${delimiter}${h}`,
        aspectRatio: closestStandardRatio(inputDimensions.width, inputDimensions.height),
        resolution: tier,
      };
    }
    ratioKey = isVertical ? '3:4' : '1:1';
  }

  const pair = (PIXEL_TABLE[tier] && PIXEL_TABLE[tier][ratioKey]) || PIXEL_TABLE['1K']['16:9'];
  return {
    width: pair[0],
    height: pair[1],
    size: `${pair[0]}${delimiter}${pair[1]}`,
    aspectRatio: ratioKey,
    resolution: tier,
  };
}

function mergeProviderCapabilityOverride(base, providerInfo = {}, modelId = '') {
  if (!providerInfo || typeof providerInfo !== 'object') return base;
  const metaMap = providerInfo.modelCapabilities && typeof providerInfo.modelCapabilities === 'object'
    ? providerInfo.modelCapabilities[modelId]
    : null;
  const override = providerInfo.capabilitiesOverride || metaMap || providerInfo.capabilities || null;
  if (!override || typeof override !== 'object' || Array.isArray(override)) return base;
  const out = { ...base };
  if (Array.isArray(override.modes) && override.modes.length > 0) out.modes = [...override.modes];
  if (Number.isFinite(Number(override.maxRefImages))) out.maxRefImages = Math.max(0, Number(override.maxRefImages));
  if (Array.isArray(override.resolutions) && override.resolutions.length > 0) out.resolutions = [...override.resolutions];
  if (Array.isArray(override.durations) && override.durations.length > 0) out.durations = [...override.durations];
  if (Array.isArray(override.aspectRatios) && override.aspectRatios.length > 0) out.aspectRatios = [...override.aspectRatios];
  if (typeof override.supportsAudio === 'boolean') out.supportsAudio = override.supportsAudio;
  if (typeof override.forbidNegativePrompt === 'boolean') out.forbidNegativePrompt = override.forbidNegativePrompt;
  if (typeof override.protocolFamily === 'string' && override.protocolFamily.trim()) out.protocolFamily = override.protocolFamily.trim();
  return out;
}

function resolveImageModelCapabilities(modelId = '', providerInfo = {}) {
  const rawId = String(modelId || '').trim();
  const id = rawId.toLowerCase();
  const baseUrl = String(providerInfo?.baseUrl || '').toLowerCase();
  const isOfficialGeminiOpenAi = /generativelanguage\.googleapis\.com/i.test(baseUrl);
  const isCliAgyChannel = baseUrl.startsWith('acp://gemini')
    || baseUrl.startsWith('cli://gemini')
    || (!baseUrl && (id === 'antigravity-nano-banana' || id === 'agy-image-gen'));

  let profile;
  if (id === 'codex-image-gen' || baseUrl.startsWith('acp://chatgpt') || baseUrl.startsWith('cli://codex')) {
    profile = {
      modelId: rawId || 'codex-image-gen',
      family: 'cli_codex_image',
      modes: ['t2i', 'i2i_ref', 'image_edit'],
      maxRefImages: 4,
      resolutions: ['1K', '2K', '4K'],
      aspectRatios: [...IMAGE_ASPECT_RATIOS],
      defaultMode: 't2i',
      defaultRefMode: 'i2i_ref',
      defaultResolution: '1K',
      protocolFamily: 'cli_codex_image',
      forbidNegativePrompt: false,
      supportsInpaint: false,
      supportsEdits: true,
      capabilityTag: '4K/会员生图/参考图',
      badges: ['4K', '参考图×4', '会员CLI'],
      note: '复用本机 Codex CLI 已登录的 ChatGPT Plus / Pro 会员额度直接生图，支持 1K/2K/4K 与参考图',
    };
  } else if (
    id === 'antigravity-nano-banana'
    || id === 'agy-image-gen'
    || /nano-?banana/i.test(id)
    || baseUrl.startsWith('acp://gemini')
    || baseUrl.startsWith('cli://gemini')
  ) {
    profile = {
      modelId: rawId || 'antigravity-nano-banana',
      family: isCliAgyChannel ? 'cli_agy_image' : 'nano_banana',
      modes: ['t2i', 'i2i_ref', 'image_edit'],
      maxRefImages: 4,
      resolutions: ['1K', '2K', '4K'],
      aspectRatios: [...IMAGE_ASPECT_RATIOS],
      defaultMode: 't2i',
      defaultRefMode: 'i2i_ref',
      defaultResolution: '2K',
      protocolFamily: isCliAgyChannel ? 'cli_agy_image' : 'openai_images',
      forbidNegativePrompt: false,
      supportsInpaint: false,
      supportsEdits: true,
      capabilityTag: isCliAgyChannel ? '4K/Nano Banana/CLI' : '4K/Nano Banana/参考图',
      badges: isCliAgyChannel ? ['4K', '参考图×4', '会员CLI'] : ['4K', '参考图×4', 'Nano Banana'],
      note: isCliAgyChannel
        ? '复用本机 Antigravity CLI（agy）已登录账号额度直接调用 Nano Banana 生图与改图，支持 1K/2K/4K'
        : '支持 Nano Banana Pro / 预览版 1K/2K/4K 高清出图与多图参考编辑',
    };
  } else if (/gemini.*image|flash-image|imagen/i.test(id)) {
    const legacyOfficialT2iOnly = isOfficialGeminiOpenAi && !/gemini-?3/i.test(id);
    if (legacyOfficialT2iOnly) {
      profile = {
        modelId: rawId,
        family: 'gemini_image',
        modes: ['t2i'],
        maxRefImages: 0,
        resolutions: ['1K', '2K', '4K'],
        aspectRatios: [...IMAGE_ASPECT_RATIOS],
        defaultMode: 't2i',
        defaultRefMode: 't2i',
        defaultResolution: '1K',
        protocolFamily: 'gemini_openai_images',
        forbidNegativePrompt: false,
        supportsInpaint: false,
        supportsEdits: false,
        capabilityTag: '4K/文生图',
        badges: ['4K', '文生图'],
        note: 'Google 官方 OpenAI 兼容层当前仅提供文生图；参考图编辑请改用原生通道或支持编辑的代理通道',
      };
    } else {
      profile = {
        modelId: rawId,
        family: 'gemini_image',
        modes: ['t2i', 'i2i_ref', 'image_edit'],
        maxRefImages: 4,
        resolutions: ['1K', '2K', '4K'],
        aspectRatios: [...IMAGE_ASPECT_RATIOS],
        defaultMode: 't2i',
        defaultRefMode: 'i2i_ref',
        defaultResolution: '2K',
        protocolFamily: isOfficialGeminiOpenAi ? 'gemini_openai_images' : 'openai_images',
        forbidNegativePrompt: false,
        supportsInpaint: false,
        supportsEdits: true,
        capabilityTag: '4K/多图参考',
        badges: ['4K', '参考图×4', 'Gemini 图像'],
        note: '支持 1K/2K/4K 高清文生图、多参考图垫图与指令编辑',
      };
    }
  } else if (/qwen-image/i.test(id)) {
    profile = {
      modelId: rawId,
      family: 'qwen_image',
      modes: ['t2i', 'i2i_ref', 'image_edit'],
      maxRefImages: 10,
      resolutions: ['1K', '2K', '4K'],
      aspectRatios: [...IMAGE_ASPECT_RATIOS],
      defaultMode: 't2i',
      defaultRefMode: 'image_edit',
      defaultResolution: '2K',
      protocolFamily: 'dashscope_multimodal',
      forbidNegativePrompt: true,
      supportsInpaint: false,
      supportsEdits: true,
      capabilityTag: '4K/编辑/10图',
      badges: ['4K', '参考图×10', '指令修图'],
      note: '支持多图参考编辑与指令修图，开放 1K/2K/4K 清晰度',
    };
  } else if (/gpt-image/i.test(id)) {
    profile = {
      modelId: rawId,
      family: 'gpt_image',
      modes: ['t2i', 'i2i_ref', 'image_edit'],
      maxRefImages: 4,
      resolutions: ['1K', '2K', '4K'],
      aspectRatios: [...IMAGE_ASPECT_RATIOS],
      defaultMode: 't2i',
      defaultRefMode: 'image_edit',
      defaultResolution: '1K',
      protocolFamily: 'openai_images',
      forbidNegativePrompt: false,
      supportsInpaint: false,
      supportsEdits: true,
      capabilityTag: '4K/编辑/多图',
      badges: ['4K', '参考图×4', 'OpenAI'],
      note: 'OpenAI 图像编辑与参考生成模型，支持 1K/2K/4K',
    };
  } else if (/(?:doubao-)?seedream/i.test(id)) {
    profile = {
      modelId: rawId,
      family: 'seedream',
      modes: ['t2i', 'i2i_ref', 'image_edit'],
      maxRefImages: 6,
      resolutions: ['1K', '2K', '4K'],
      aspectRatios: [...IMAGE_ASPECT_RATIOS],
      defaultMode: 't2i',
      defaultRefMode: 'i2i_ref',
      defaultResolution: '2K',
      protocolFamily: 'volc_ark_images',
      forbidNegativePrompt: false,
      supportsInpaint: false,
      supportsEdits: true,
      capabilityTag: '4K/多图参考',
      badges: ['4K', '参考图×6', '方舟'],
      note: '支持高分辨率 1K/2K/4K 与多参考图一致性出图',
    };
  } else if (/flux.*kontext|kontext|flux[-_.]?2/i.test(id)) {
    profile = {
      modelId: rawId,
      family: 'flux_kontext',
      modes: ['t2i', 'i2i_ref', 'image_edit'],
      maxRefImages: 4,
      resolutions: ['1K', '2K', '4K'],
      aspectRatios: [...IMAGE_ASPECT_RATIOS],
      defaultMode: 't2i',
      defaultRefMode: 'image_edit',
      defaultResolution: '2K',
      protocolFamily: 'openai_images',
      forbidNegativePrompt: false,
      supportsInpaint: false,
      supportsEdits: true,
      capabilityTag: '4K/指令修图',
      badges: ['4K', '参考图×4', 'Flux'],
      note: '支持主体保持、指令级局部编辑与 1K/2K/4K 出图',
    };
  } else if (/dall-e/i.test(id)) {
    profile = {
      modelId: rawId,
      family: 'dalle',
      modes: ['t2i'],
      maxRefImages: 0,
      resolutions: ['1K'],
      aspectRatios: [...IMAGE_ASPECT_RATIOS],
      defaultMode: 't2i',
      defaultRefMode: 't2i',
      defaultResolution: '1K',
      protocolFamily: 'openai_images',
      forbidNegativePrompt: false,
      supportsInpaint: false,
      supportsEdits: false,
      capabilityTag: '仅文生图',
      badges: ['1K', '仅文生图'],
      note: '仅支持文生图（t2i），不支持参考图垫图或图片编辑',
    };
  } else {
    const inferredProtocol = /dashscope\.aliyuncs\.com/.test(baseUrl)
      ? 'dashscope_multimodal'
      : (/volces\.com/.test(baseUrl) ? 'volc_ark_images' : 'openai_images');
    profile = {
      modelId: rawId,
      family: 'generic',
      modes: ['t2i', 'i2i_ref', 'image_edit'],
      maxRefImages: 4,
      resolutions: ['1K', '2K', '4K'],
      aspectRatios: [...IMAGE_ASPECT_RATIOS],
      defaultMode: 't2i',
      defaultRefMode: 'i2i_ref',
      defaultResolution: '1K',
      protocolFamily: inferredProtocol,
      forbidNegativePrompt: false,
      supportsInpaint: false,
      supportsEdits: true,
      capabilityTag: '4K/通用生图',
      badges: ['4K', '参考图×4', '通用'],
      note: '自定义或通用生图模型，默认开放 1K/2K/4K 与参考图，通道不支持时将按比例平滑降级或透明提示',
    };
  }

  return mergeProviderCapabilityOverride({
    ...profile,
    modeLabels: { ...IMAGE_MODE_LABELS },
  }, providerInfo, rawId);
}

function resolveVideoModelCapabilities(modelId = '', providerInfo = {}) {
  const rawId = String(modelId || '').trim();
  const id = rawId.toLowerCase();
  const baseUrl = String(providerInfo?.baseUrl || '').toLowerCase();

  let profile;
  if (/seedance/i.test(id)) {
    profile = {
      modelId: rawId,
      family: 'seedance',
      modes: ['t2v', 'i2v_first', 'i2v_first_last', 'ref2v'],
      durations: ['auto', 5, 10],
      resolutions: ['480p', '720p', '1080p'],
      aspectRatios: [...VIDEO_ASPECT_RATIOS],
      supportsAudio: true,
      maxRefImages: 4,
      protocolFamily: 'volc_ark_tasks',
      defaultMode: 't2v',
      defaultDuration: 'auto',
      defaultResolution: '720p',
      capabilityTag: '首尾帧/参考/伴音',
      note: '支持文生、首帧、首尾帧、参考图及原生伴音与自动时长',
    };
  } else if (/kling/i.test(id)) {
    profile = {
      modelId: rawId,
      family: 'kling',
      modes: ['t2v', 'i2v_first', 'i2v_first_last'],
      durations: [5, 10],
      resolutions: ['720p', '1080p'],
      aspectRatios: [...VIDEO_ASPECT_RATIOS],
      supportsAudio: false,
      maxRefImages: 2,
      protocolFamily: 'openai_videos',
      defaultMode: 't2v',
      defaultDuration: 5,
      defaultResolution: '720p',
      capabilityTag: '首尾帧/1080p',
      note: '支持 5s/10s 与首帧/首尾帧生视频',
    };
  } else if (/veo/i.test(id)) {
    const isVeo3 = /veo-?3/i.test(id);
    profile = {
      modelId: rawId,
      family: 'veo',
      modes: ['t2v', 'i2v_first', 'i2v_first_last'],
      durations: [4, 6, 8],
      resolutions: ['720p', '1080p'],
      aspectRatios: [...VIDEO_ASPECT_RATIOS],
      supportsAudio: isVeo3,
      maxRefImages: 2,
      protocolFamily: 'openai_videos',
      defaultMode: 't2v',
      defaultDuration: 6,
      defaultResolution: '720p',
      capabilityTag: isVeo3 ? '首尾帧/伴音' : '首尾帧/4-8s',
      note: isVeo3 ? '支持 4/6/8s、首尾帧与原生伴音' : '支持 4/6/8s 与首尾帧生视频',
    };
  } else if (/wanx?|wan2/i.test(id)) {
    profile = {
      modelId: rawId,
      family: 'wan',
      modes: ['t2v', 'i2v_first', 'i2v_first_last'],
      durations: [5, 10],
      resolutions: ['480p', '720p', '1080p'],
      aspectRatios: [...VIDEO_ASPECT_RATIOS],
      supportsAudio: false,
      maxRefImages: 2,
      protocolFamily: 'dashscope_video',
      defaultMode: 't2v',
      defaultDuration: 5,
      defaultResolution: '720p',
      capabilityTag: '首尾帧/5-10s',
      note: '支持文生、首帧与首尾帧视频生成',
    };
  } else if (/ltx/i.test(id)) {
    const inferredProtocol = /volces\.com/.test(baseUrl)
      ? 'volc_ark_tasks'
      : (/dashscope\.aliyuncs\.com/.test(baseUrl) ? 'dashscope_video' : 'openai_videos');
    profile = {
      modelId: rawId,
      family: 'ltx',
      modes: ['t2v', 'i2v_first'],
      durations: ['auto', 4, 5, 8],
      resolutions: ['480p', '720p', '1080p'],
      aspectRatios: [...VIDEO_ASPECT_RATIOS],
      supportsAudio: true,
      maxRefImages: 1,
      protocolFamily: inferredProtocol,
      defaultMode: 't2v',
      defaultDuration: 'auto',
      defaultResolution: '720p',
      capabilityTag: '首帧/伴音',
      note: '支持 LTX 音画同步文生与首帧生视频',
    };
  } else {
    const inferredProtocol = /volces\.com/.test(baseUrl)
      ? 'volc_ark_tasks'
      : (/dashscope\.aliyuncs\.com/.test(baseUrl) ? 'dashscope_video' : 'openai_videos');
    profile = {
      modelId: rawId,
      family: 'generic',
      modes: ['t2v', 'i2v_first', 'i2v_first_last'],
      durations: ['auto', 4, 5, 6, 7, 8, 10, 15],
      resolutions: ['480p', '720p', '1080p'],
      aspectRatios: [...VIDEO_ASPECT_RATIOS],
      supportsAudio: false,
      maxRefImages: 2,
      protocolFamily: inferredProtocol,
      defaultMode: 't2v',
      defaultDuration: 5,
      defaultResolution: '720p',
      capabilityTag: '通用视频直出',
      note: '通用自定义视频模型能力画像',
    };
  }

  return mergeProviderCapabilityOverride({
    ...profile,
    badges: Array.isArray(profile.badges) && profile.badges.length > 0
      ? profile.badges
      : [
          profile.resolutions?.includes('1080p') ? '1080p' : (profile.defaultResolution || '720p'),
          ...(profile.modes?.includes('i2v_first_last') ? ['首尾帧'] : []),
          ...(profile.supportsAudio ? ['伴音'] : []),
        ],
    modeLabels: { ...VIDEO_MODE_LABELS },
  }, providerInfo, rawId);
}

module.exports = {
  IMAGE_MODE_LABELS,
  IMAGE_MODE_OPTIONS,
  IMAGE_ASPECT_RATIOS,
  IMAGE_ASPECT_RATIO_OPTIONS,
  IMAGE_RESOLUTION_OPTIONS,
  VIDEO_MODE_LABELS,
  VIDEO_MODE_OPTIONS,
  VIDEO_ASPECT_RATIOS,
  VIDEO_ASPECT_RATIO_OPTIONS,
  VIDEO_RESOLUTION_OPTIONS,
  VIDEO_DURATION_OPTIONS,
  normalizeResolutionTier,
  sanitizeNodeResolution,
  normalizeAspectRatioKey,
  closestStandardRatio,
  resolvePixelDimensions,
  resolveLegacyOrStandardSize,
  resolveImageModelCapabilities,
  resolveVideoModelCapabilities,
};
