'use strict';
/**
 * 模型分类与规范化：
 * - 根据接口返回的模型 ID 与元数据，推断其适配的创作槽位：llm（创作大脑）、image（画面生图）、video（动态视频）、other（向量/语音/识别等）。
 * - 兼容保留对音频/配音类模型 id 的 kind 识别（'tts'），供旧测试与模型筛选标识使用；对外主创作槽位仅包含 ['llm', 'image', 'video']。
 */

const SLOTS = ['llm', 'image', 'video'];
const ALL_MODEL_KINDS = ['llm', 'image', 'video', 'tts', 'other'];

const SLOT_LABELS = {
  llm: '创作大脑',
  image: '画面生图',
  video: '动态视频',
  tts: '音频识别/语音',
  other: '其他',
};

const RULES = [
  ['other', /(embed|embedding|rerank|moderation|whisper|asr|transcri|ocr|bge-|m3e|text-search)/i],
  ['video', /(seedance|kling|veo|sora|hailuo|vidu|runway|pixverse|wan2|wanx.*video|hunyuan-?video|cogvideo|luma|t2v|i2v|video)/i],
  ['tts', /(tts|speech|cosyvoice|voice|fish-?audio|minimax-?audio|edge-tts|sambert|audio-gen)/i],
  ['image', /(seedream|dall-?e|gpt-image|flux|stable-?diffusion|sdxl|sd3|midjourney|imagen|kolors|cogview|jimeng|recraft|ideogram|qwen-image|wanx|hunyuan-?image|image|janus|playground)/i],
];

/** 当模型 ID 未命中明确模态关键词时，采信模型对象里的显式类型字段。 */
function typeFromMeta(model) {
  const hints = [model && model.type, model && model.task, model && model.category]
    .concat(Array.isArray(model && model.capabilities) ? model.capabilities : [])
    .concat(Array.isArray(model && model.supported_endpoint_types) ? model.supported_endpoint_types : [])
    .concat(Array.isArray(model && model.supportedGenerationMethods) ? model.supportedGenerationMethods : [])
    .filter(Boolean)
    .map((s) => String(s).toLowerCase());
  for (const h of hints) {
    if (/video/.test(h)) return 'video';
    if (/(image|text-to-image|t2i)/.test(h)) return 'image';
    if (/(tts|speech|audio)/.test(h)) return 'tts';
    if (/(embed|rerank)/.test(h)) return 'other';
    if (/(chat|completion|text|llm)/.test(h)) return 'llm';
  }
  return '';
}

function classify(model) {
  const rawId = typeof model === 'string' ? model : String((model && (model.id || model.name || model.model)) || '');
  const id = rawId.replace(/^models\//i, '');
  for (const [slot, re] of RULES) if (re.test(id)) return slot;
  const meta = typeof model === 'object' ? typeFromMeta(model) : '';
  if (meta) return meta;
  return 'llm';
}

function detectIsFreeModel(id, rawObj) {
  if (rawObj && typeof rawObj.isFree === 'boolean') return rawObj.isFree;
  const cleanId = String(id || '').toLowerCase();
  if (/(?:^|[/:_-])free$/.test(cleanId) || cleanId.includes('-free/') || cleanId.includes(':free')) return true;
  if (rawObj && rawObj.pricing && Number(rawObj.pricing.prompt) === 0 && Number(rawObj.pricing.completion) === 0) {
    return true;
  }
  return false;
}

/** 把接口返回的各种形态整理成 [{ id, name?, owner, kind, isFree? }]，去重并按 id 排序。 */
function normalizeModelList(payload) {
  const arr = Array.isArray(payload) ? payload
    : Array.isArray(payload && payload.data) ? payload.data
      : Array.isArray(payload && payload.models) ? payload.models
        : null;
  if (!arr) return null;
  const seen = new Set();
  const out = [];
  for (const m of arr) {
    const rawId = typeof m === 'string' ? m : (m && (m.id || m.value || m.name || m.model));
    if (!rawId) continue;
    const id = String(rawId).replace(/^models\//i, '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const obj = typeof m === 'object' && m ? m : null;
    const item = {
      id,
      owner: (obj && (obj.owned_by || obj.owner)) || '',
      kind: classify(obj || id),
    };
    if (obj && typeof obj.name === 'string' && obj.name && obj.name !== id) {
      item.label = obj.name;
    }
    if (detectIsFreeModel(id, obj)) {
      item.isFree = true;
    }
    if (obj && obj.thoughtLevels) {
      item.thoughtLevels = obj.thoughtLevels;
    }
    if (obj) {
      try {
        const { inferProbedCapabilitiesFromModelRecord } = require('./media-capabilities.cjs');
        const probed = inferProbedCapabilitiesFromModelRecord(obj);
        if (probed) item.probedCapabilities = probed;
      } catch {}
    }
    out.push(item);
  }
  out.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}

module.exports = {
  SLOTS,
  ALL_MODEL_KINDS,
  SLOT_LABELS,
  classify,
  detectIsFreeModel,
  normalizeModelList,
};
