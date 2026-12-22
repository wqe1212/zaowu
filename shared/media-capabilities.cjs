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

const VIDEO_RESOLUTION_OPTIONS = ['480p', '720p', '1080p', '2K', '4K'];
const VIDEO_DURATION_OPTIONS = ['auto', 4, 5, 6, 7, 8, 10, 15];
const VIDEO_FPS_OPTIONS = [24, 25, 30, 48, 50, 60];
const VIDEO_CAMERA_MOVE_OPTIONS = [
  { value: 'auto', label: '智能运镜' },
  { value: 'dolly_in', label: '缓慢推进' },
  { value: 'dolly_out', label: '缓慢拉远' },
  { value: 'pan_left', label: '向左摇镜' },
  { value: 'pan_right', label: '向右摇镜' },
  { value: 'tilt_up', label: '向上仰摇' },
  { value: 'tilt_down', label: '向下俯摇' },
  { value: 'orbit', label: '环绕运镜' },
  { value: 'tracking', label: '平滑跟拍' },
  { value: 'handheld', label: '纪实手持' },
  { value: 'static', label: '固定稳镜' },
];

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

/**
 * 从远端 /v1/models 或自定义模型对象中自动嗅探模型支持的能力与参数（零手工配置）。
 */
function inferProbedCapabilitiesFromModelRecord(rawObj = null) {
  if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) return null;
  const out = {};
  const caps = (rawObj.capabilities && typeof rawObj.capabilities === 'object' && !Array.isArray(rawObj.capabilities))
    ? rawObj.capabilities
    : {};
  const params = (rawObj.supported_parameters && typeof rawObj.supported_parameters === 'object')
    ? rawObj.supported_parameters
    : ((rawObj.parameters && typeof rawObj.parameters === 'object') ? rawObj.parameters : {});

  const pickArr = (...vals) => {
    for (const v of vals) {
      if (Array.isArray(v) && v.length > 0) return v;
    }
    return null;
  };

  const resArr = pickArr(rawObj.resolutions, rawObj.supported_resolutions, caps.resolutions, params.resolutions);
  if (resArr) out.resolutions = Array.from(new Set(resArr.map((x) => String(x).trim()).filter(Boolean)));

  const durArr = pickArr(rawObj.durations, rawObj.supported_durations, caps.durations, params.durations);
  if (durArr) {
    out.durations = Array.from(new Set(durArr.map((x) => (String(x).toLowerCase() === 'auto' ? 'auto' : Number(x))).filter((x) => x === 'auto' || (Number.isFinite(x) && x > 0))));
  } else if (Number.isFinite(Number(rawObj.max_duration || caps.max_duration))) {
    const maxD = Math.min(30, Math.max(4, Math.round(Number(rawObj.max_duration || caps.max_duration))));
    out.durations = ['auto', ...[4, 5, 6, 8, 10, 12, 15, 20].filter((d) => d <= maxD)];
  }

  const fpsArr = pickArr(rawObj.fps_options, rawObj.supported_fps, rawObj.frame_rates, caps.fps, params.fps);
  if (fpsArr) {
    out.fpsOptions = Array.from(new Set(fpsArr.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n >= 12 && n <= 120)));
  }

  const ratioArr = pickArr(rawObj.aspect_ratios, rawObj.supported_aspect_ratios, caps.aspect_ratios, params.aspect_ratios);
  if (ratioArr) out.aspectRatios = Array.from(new Set(ratioArr.map((x) => String(x).trim()).filter(Boolean)));

  const modeArr = pickArr(rawObj.modes, rawObj.supported_modes, caps.modes);
  if (modeArr) out.modes = Array.from(new Set(modeArr.map((x) => String(x).trim()).filter(Boolean)));

  const audioFlag = rawObj.supports_audio ?? rawObj.native_audio ?? caps.audio ?? caps.supports_audio ?? params.generate_audio;
  if (typeof audioFlag === 'boolean') out.supportsAudio = audioFlag;

  const camFlag = rawObj.camera_control ?? caps.camera_control ?? params.camera_control;
  if (typeof camFlag === 'boolean') out.supportsCameraControl = camFlag;

  const maxRef = rawObj.max_ref_images ?? caps.max_ref_images ?? params.max_ref_images;
  if (Number.isFinite(Number(maxRef))) out.maxRefImages = Math.max(0, Number(maxRef));

  const extraParamKeys = pickArr(
    Array.isArray(rawObj.supported_parameters) ? rawObj.supported_parameters : null,
    Array.isArray(rawObj.extra_params) ? rawObj.extra_params : null,
    Array.isArray(caps.extra_params) ? caps.extra_params : null,
  );
  if (extraParamKeys) {
    out.customParameterHints = extraParamKeys.map((k) => String(k).trim()).filter(Boolean).slice(0, 16);
  }

  return Object.keys(out).length > 0 ? out : null;
}

function mergeProviderCapabilityOverride(base, providerInfo = {}, modelId = '') {
  if (!providerInfo || typeof providerInfo !== 'object') return base;
  const cachedMatch = Array.isArray(providerInfo.cachedModels)
    ? providerInfo.cachedModels.find((m) => m && String(m.id || '').trim().toLowerCase() === String(modelId || '').trim().toLowerCase())
    : null;
  const probed = cachedMatch?.probedCapabilities && typeof cachedMatch.probedCapabilities === 'object'
    ? cachedMatch.probedCapabilities
    : null;
  const metaMap = providerInfo.modelCapabilities && typeof providerInfo.modelCapabilities === 'object'
    ? providerInfo.modelCapabilities[modelId]
    : null;
  const override = providerInfo.capabilitiesOverride || metaMap || providerInfo.capabilities || null;
  if (!probed && (!override || typeof override !== 'object' || Array.isArray(override))) return base;

  const mergedSource = {
    ...(probed || {}),
    ...(override && typeof override === 'object' && !Array.isArray(override) ? override : {}),
  };
  const out = { ...base, autoProbed: Boolean(probed) };
  if (Array.isArray(mergedSource.modes) && mergedSource.modes.length > 0) out.modes = [...mergedSource.modes];
  if (Number.isFinite(Number(mergedSource.maxRefImages))) out.maxRefImages = Math.max(0, Number(mergedSource.maxRefImages));
  if (Array.isArray(mergedSource.resolutions) && mergedSource.resolutions.length > 0) out.resolutions = [...mergedSource.resolutions];
  if (Array.isArray(mergedSource.durations) && mergedSource.durations.length > 0) out.durations = [...mergedSource.durations];
  if (Array.isArray(mergedSource.fpsOptions) && mergedSource.fpsOptions.length > 0) out.fpsOptions = [...mergedSource.fpsOptions];
  if (Array.isArray(mergedSource.aspectRatios) && mergedSource.aspectRatios.length > 0) out.aspectRatios = [...mergedSource.aspectRatios];
  if (typeof mergedSource.supportsAudio === 'boolean') out.supportsAudio = mergedSource.supportsAudio;
  if (typeof mergedSource.supportsCameraControl === 'boolean') out.supportsCameraControl = mergedSource.supportsCameraControl;
  if (typeof mergedSource.supportsSeed === 'boolean') out.supportsSeed = mergedSource.supportsSeed;
  if (typeof mergedSource.supportsCustomParams === 'boolean') out.supportsCustomParams = mergedSource.supportsCustomParams;
  if (Array.isArray(mergedSource.customParameterHints) && mergedSource.customParameterHints.length > 0) {
    out.customParameterHints = [...mergedSource.customParameterHints];
  }
  if (typeof mergedSource.forbidNegativePrompt === 'boolean') out.forbidNegativePrompt = mergedSource.forbidNegativePrompt;
  if (typeof mergedSource.protocolFamily === 'string' && mergedSource.protocolFamily.trim()) out.protocolFamily = mergedSource.protocolFamily.trim();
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
    const isLtx25 = /ltx[-_.\s]?2\.5|ltx25/i.test(id);
    const inferredProtocol = /volces\.com/.test(baseUrl)
      ? 'volc_ark_tasks'
      : (/dashscope\.aliyuncs\.com/.test(baseUrl) ? 'dashscope_video' : 'openai_videos');
    profile = {
      modelId: rawId,
      family: isLtx25 ? 'ltx_2_5' : 'ltx',
      modes: isLtx25 ? ['t2v', 'i2v_first', 'i2v_first_last'] : ['t2v', 'i2v_first'],
      durations: isLtx25 ? ['auto', 5, 6, 8, 10, 15, 20] : ['auto', 4, 5, 8],
      resolutions: isLtx25 ? ['720p', '1080p', '2K', '4K'] : ['480p', '720p', '1080p'],
      fpsOptions: isLtx25 ? [24, 25, 30, 48, 50] : [24, 25, 30],
      aspectRatios: [...VIDEO_ASPECT_RATIOS],
      supportsAudio: true,
      supportsCameraControl: true,
      supportsSeed: true,
      supportsNegativePrompt: true,
      supportsCustomParams: true,
      maxRefImages: isLtx25 ? 2 : 1,
      protocolFamily: inferredProtocol,
      defaultMode: 't2v',
      defaultDuration: isLtx25 ? 6 : 5,
      defaultResolution: isLtx25 ? '1080p' : '720p',
      defaultFps: 25,
      badges: isLtx25 ? ['4K', '5-20s', '50fps', '首尾帧', '原生伴音', '运镜'] : ['1080p', '原生伴音', '运镜'],
      capabilityTag: isLtx25 ? '4K/50fps/首尾帧/原生伴音/运镜' : '首帧/原生伴音/运镜',
      note: isLtx25
        ? '已自动探测 LTX-2.5 完整能力：支持最高 4K、50fps、5-20s、首尾帧、原生音画同步、运镜控制与自定义参数'
        : '已自动探测 LTX 音画同步文生与首帧生视频能力',
    };
  } else if (/sora/i.test(id)) {
    profile = {
      modelId: rawId,
      family: 'sora',
      modes: ['t2v', 'i2v_first', 'i2v_first_last'],
      durations: ['auto', 5, 8, 10, 15, 20],
      resolutions: ['720p', '1080p'],
      fpsOptions: [24, 30],
      aspectRatios: [...VIDEO_ASPECT_RATIOS],
      supportsAudio: true,
      supportsCameraControl: true,
      supportsSeed: true,
      supportsCustomParams: true,
      maxRefImages: 2,
      protocolFamily: 'openai_videos',
      defaultMode: 't2v',
      defaultDuration: 8,
      defaultResolution: '1080p',
      defaultFps: 24,
      badges: ['1080p', '5-20s', '首尾帧', '原生伴音'],
      capabilityTag: '1080p/20s/原生伴音',
      note: '已自动探测 Sora 视频模型：支持 5-20s、首尾帧与原生伴音',
    };
  } else if (/hailuo|minimax|runway|gen-?4|vidu|pixverse/i.test(id)) {
    profile = {
      modelId: rawId,
      family: 'pro_video',
      modes: ['t2v', 'i2v_first', 'i2v_first_last'],
      durations: ['auto', 5, 6, 8, 10],
      resolutions: ['720p', '1080p'],
      fpsOptions: [24, 25, 30],
      aspectRatios: [...VIDEO_ASPECT_RATIOS],
      supportsAudio: /vidu|minimax|hailuo/i.test(id),
      supportsCameraControl: true,
      supportsSeed: true,
      supportsCustomParams: true,
      maxRefImages: 2,
      protocolFamily: 'openai_videos',
      defaultMode: 't2v',
      defaultDuration: 6,
      defaultResolution: '1080p',
      defaultFps: 24,
      badges: ['1080p', '首尾帧', '运镜'],
      capabilityTag: '1080p/首尾帧/运镜',
      note: '已自动探测主流商业视频模型能力与运镜控制',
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
      resolutions: ['480p', '720p', '1080p', '2K', '4K'],
      fpsOptions: [24, 25, 30, 48, 50],
      aspectRatios: [...VIDEO_ASPECT_RATIOS],
      supportsAudio: true,
      supportsCameraControl: true,
      supportsSeed: true,
      supportsNegativePrompt: true,
      supportsCustomParams: true,
      maxRefImages: 2,
      protocolFamily: inferredProtocol,
      defaultMode: 't2v',
      defaultDuration: 5,
      defaultResolution: '1080p',
      defaultFps: 24,
      capabilityTag: '通用全能力/自定义参数',
      note: '自定义视频模型：已默认开放分辨率/时长/帧率/伴音/运镜及自定义扩展参数透传',
    };
  }

  const merged = mergeProviderCapabilityOverride({
    fpsOptions: [24, 30],
    defaultFps: 24,
    supportsCameraControl: true,
    supportsSeed: true,
    supportsNegativePrompt: true,
    supportsCustomParams: true,
    ...profile,
    badges: Array.isArray(profile.badges) && profile.badges.length > 0
      ? profile.badges
      : [
          profile.resolutions?.includes('4K') ? '4K' : (profile.resolutions?.includes('1080p') ? '1080p' : (profile.defaultResolution || '720p')),
          ...(profile.modes?.includes('i2v_first_last') ? ['首尾帧'] : []),
          ...(profile.supportsAudio ? ['伴音'] : []),
          ...(profile.supportsCameraControl ? ['运镜'] : []),
        ],
    modeLabels: { ...VIDEO_MODE_LABELS },
  }, providerInfo, rawId);

  merged.parameterSchema = buildModelParameterSchema(merged, 'video');
  return merged;
}

/**
 * 自动生成可供无限画布 PromptToolbar 直接动态渲染的模型能力参数面 Schema。
 */
function buildModelParameterSchema(profile = {}, kind = 'video') {
  if (kind === 'image') {
    return [
      { key: 'ratio', label: '画幅比例', type: 'select', options: profile.aspectRatios || IMAGE_ASPECT_RATIOS, defaultValue: '16:9' },
      { key: 'resolution', label: '清晰度', type: 'select', options: profile.resolutions || IMAGE_RESOLUTION_OPTIONS, defaultValue: profile.defaultResolution || '2K' },
      { key: 'count', label: '生成张数', type: 'select', options: [1, 2, 4], defaultValue: 1 },
      { key: 'seed', label: '随机种子', type: 'number', optional: true },
      { key: 'customParams', label: '自定义模型参数', type: 'json', optional: true },
    ];
  }
  return [
    { key: 'videoMode', label: '生成模式', type: 'select', options: profile.modes || ['t2v', 'i2v_first'], defaultValue: profile.defaultMode || 't2v' },
    { key: 'duration', label: '视频时长(秒)', type: 'select', options: profile.durations || ['auto', 5, 8], defaultValue: profile.defaultDuration ?? 5 },
    { key: 'resolution', label: '视频清晰度', type: 'select', options: profile.resolutions || ['720p', '1080p'], defaultValue: profile.defaultResolution || '1080p' },
    { key: 'ratio', label: '画幅比例', type: 'select', options: profile.aspectRatios || VIDEO_ASPECT_RATIOS, defaultValue: '16:9' },
    ...(Array.isArray(profile.fpsOptions) && profile.fpsOptions.length > 0
      ? [{ key: 'fps', label: '帧率 (FPS)', type: 'select', options: profile.fpsOptions, defaultValue: profile.defaultFps || profile.fpsOptions[0] }]
      : []),
    ...(profile.supportsCameraControl
      ? [{ key: 'cameraMove', label: '运镜轨迹', type: 'select', options: VIDEO_CAMERA_MOVE_OPTIONS.map((o) => o.value), defaultValue: 'auto' }]
      : []),
    ...(profile.supportsAudio
      ? [{ key: 'generateAudio', label: '原生伴音', type: 'boolean', defaultValue: true }]
      : []),
    ...(profile.supportsSeed
      ? [{ key: 'seed', label: '随机种子', type: 'number', optional: true }]
      : []),
    ...(profile.supportsCustomParams !== false
      ? [{ key: 'customParams', label: '自定义扩展参数', type: 'json', optional: true, hints: profile.customParameterHints || [] }]
      : []),
  ];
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
  VIDEO_FPS_OPTIONS,
  VIDEO_CAMERA_MOVE_OPTIONS,
  inferProbedCapabilitiesFromModelRecord,
  buildModelParameterSchema,
  normalizeResolutionTier,
  sanitizeNodeResolution,
  normalizeAspectRatioKey,
  closestStandardRatio,
  resolvePixelDimensions,
  resolveLegacyOrStandardSize,
  resolveImageModelCapabilities,
  resolveVideoModelCapabilities,
};
