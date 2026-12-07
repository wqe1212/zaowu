'use strict';
/**
 * 项目级「角色音色表（Cast Voice Map）」与音频模式纯函数。
 * - voiceCast: Array<{ id, roleName, providerId?, modelId?, voiceId, speed, emotion?, sampleText?, notes? }>
 * - audioMode: tts_override | keep_native | mix_native_bgm
 * 前后端、项目仓库、无限画布与 TTS 引擎共用同一套规范化规则，确保同一角色声线全剧锁定一致。
 */

const AUDIO_MODES = Object.freeze(['tts_override', 'keep_native', 'mix_native_bgm']);
const DEFAULT_AUDIO_MODE = 'tts_override';
const DEFAULT_SPEECH_SPEED = 1;
const MIN_SPEECH_SPEED = 0.5;
const MAX_SPEECH_SPEED = 2;

function normalizeAudioMode(value, fallback = DEFAULT_AUDIO_MODE) {
  const clean = String(value || '').trim().toLowerCase();
  if (AUDIO_MODES.includes(clean)) return clean;
  const fb = String(fallback || '').trim().toLowerCase();
  return AUDIO_MODES.includes(fb) ? fb : DEFAULT_AUDIO_MODE;
}

function normalizeSpeechSpeed(value, fallback = DEFAULT_SPEECH_SPEED) {
  const raw = value === undefined || value === null || value === '' ? NaN : Number(value);
  const fbRaw = fallback === undefined || fallback === null || fallback === '' ? NaN : Number(fallback);
  const base = Number.isFinite(raw) ? raw : (Number.isFinite(fbRaw) ? fbRaw : DEFAULT_SPEECH_SPEED);
  const clamped = Math.min(MAX_SPEECH_SPEED, Math.max(MIN_SPEECH_SPEED, base));
  return Math.round(clamped * 100) / 100;
}

function speedToEdgeRate(value, fallback = DEFAULT_SPEECH_SPEED) {
  const speed = normalizeSpeechSpeed(value, fallback);
  const percent = Math.round((speed - 1) * 100);
  return `${percent >= 0 ? '+' : ''}${percent}%`;
}

function makeVoiceCastId(roleName, index = 0) {
  const slug = String(roleName || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  return `cast_${slug || 'role'}_${Date.now().toString(36)}_${index}_${Math.random().toString(36).slice(2, 5)}`;
}

function normalizeVoiceCastEntry(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const roleName = String(raw.roleName || raw.role || raw.speaker || '').trim().slice(0, 80);
  const voiceId = String(raw.voiceId || raw.voice || '').trim().slice(0, 256);
  if (!roleName && !voiceId) return null;
  const entry = {
    id: String(raw.id || '').trim().slice(0, 96) || makeVoiceCastId(roleName, index),
    roleName: roleName || '未命名角色',
    providerId: String(raw.providerId || '').trim().slice(0, 96),
    modelId: String(raw.modelId || raw.ttsModel || '').trim().slice(0, 160),
    voiceId,
    speed: normalizeSpeechSpeed(raw.speed, DEFAULT_SPEECH_SPEED),
  };
  const emotion = String(raw.emotion || '').trim().slice(0, 80);
  if (emotion) entry.emotion = emotion;
  const sampleText = String(raw.sampleText || '').trim().slice(0, 500);
  if (sampleText) entry.sampleText = sampleText;
  const notes = String(raw.notes || '').trim().slice(0, 500);
  if (notes) entry.notes = notes;
  return entry;
}

function voiceCastRoleKey(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[\s（）()【】\[\]·、,，:：;；\-—_]/g, '');
}

/** 规范化角色音色表：过滤非法项、按 id 去重，同 roleName 采用后写入项（支持角色改名/换声）。 */
function normalizeVoiceCast(list) {
  const out = [];
  const seenIds = new Set();
  for (let i = 0; i < (Array.isArray(list) ? list.length : 0); i += 1) {
    const entry = normalizeVoiceCastEntry(list[i], i);
    if (!entry) continue;
    if (seenIds.has(entry.id)) continue;
    const roleKey = voiceCastRoleKey(entry.roleName);
    const dupIdx = out.findIndex((x) => voiceCastRoleKey(x.roleName) === roleKey);
    if (dupIdx >= 0) {
      entry.id = out[dupIdx].id || entry.id;
      out[dupIdx] = entry;
    } else {
      out.push(entry);
    }
    seenIds.add(entry.id);
  }
  return out;
}

function findVoiceCastEntry(shot, voiceCast) {
  const raw = shot && typeof shot === 'object' ? shot : {};
  const keys = [raw.roleName, raw.speaker, raw.castRoleName, raw.character]
    .map(voiceCastRoleKey)
    .filter(Boolean);
  if (keys.length === 0) return null;
  for (const entry of Array.isArray(voiceCast) ? voiceCast : []) {
    if (!entry || typeof entry !== 'object') continue;
    if (keys.includes(voiceCastRoleKey(entry.roleName))) return entry;
    if (entry.id && keys.includes(voiceCastRoleKey(entry.id))) return entry;
  }
  return null;
}

/**
 * 解析单镜角色音色：优先按 speaker / roleName 命中 voiceCast，未命中回落到 shot.voice / 默认音色。
 * 纯函数，不修改输入；voiceId 为空时保持空，绝不在此处写死 alloy。
 */
function resolveVoiceForShot(shot, voiceCast, defaults = {}) {
  const raw = shot && typeof shot === 'object' ? shot : {};
  const defaultVoiceId = String(defaults.voiceId || defaults.defaultVoiceId || '').trim();
  const defaultSpeed = normalizeSpeechSpeed(
    defaults.speed !== undefined ? defaults.speed : DEFAULT_SPEECH_SPEED,
    DEFAULT_SPEECH_SPEED,
  );
  const defaultEmotion = String(defaults.emotion || '').trim();
  const hit = findVoiceCastEntry(raw, voiceCast);
  if (hit) {
    return {
      matched: true,
      source: 'voiceCast',
      id: String(hit.id || ''),
      roleName: String(hit.roleName || ''),
      voiceId: String(hit.voiceId || '').trim() || String(raw.voice || '').trim() || defaultVoiceId,
      speed: normalizeSpeechSpeed(hit.speed, defaultSpeed),
      emotion: String(hit.emotion || '').trim() || defaultEmotion,
      providerId: String(hit.providerId || '').trim(),
      modelId: String(hit.modelId || '').trim(),
    };
  }
  return {
    matched: false,
    source: 'default',
    id: '',
    roleName: '',
    voiceId: String(raw.voice || '').trim() || defaultVoiceId,
    speed: normalizeSpeechSpeed(
      raw.voiceCastSpeed !== undefined ? raw.voiceCastSpeed : defaultSpeed,
      defaultSpeed,
    ),
    emotion: String(raw.emotion || raw.voiceEmotion || '').trim() || defaultEmotion,
    providerId: String(raw.ttsProviderId || '').trim(),
    modelId: String(raw.ttsModel || '').trim(),
  };
}

/** 批量把角色音色应用到分镜：返回新数组，不修改原始 shots；未命中的镜头保持原样。 */
function applyVoiceCastToShots(shots, voiceCast, defaults = {}) {
  const cast = normalizeVoiceCast(voiceCast);
  return (Array.isArray(shots) ? shots : []).map((shot) => {
    const base = shot && typeof shot === 'object' ? shot : {};
    const resolved = resolveVoiceForShot(base, cast, defaults);
    if (!resolved.matched) return { ...base };
    const next = {
      ...base,
      castRoleName: resolved.roleName,
      voiceCastSpeed: resolved.speed,
    };
    if (resolved.voiceId) next.voice = resolved.voiceId;
    if (resolved.emotion) next.emotion = resolved.emotion;
    if (resolved.providerId) next.ttsProviderId = resolved.providerId;
    if (resolved.modelId) next.ttsModel = resolved.modelId;
    if (!next.speechRate) next.speechRate = speedToEdgeRate(resolved.speed);
    return next;
  });
}

module.exports = {
  AUDIO_MODES,
  DEFAULT_AUDIO_MODE,
  DEFAULT_SPEECH_SPEED,
  MIN_SPEECH_SPEED,
  MAX_SPEECH_SPEED,
  normalizeAudioMode,
  normalizeSpeechSpeed,
  speedToEdgeRate,
  normalizeVoiceCastEntry,
  normalizeVoiceCast,
  voiceCastRoleKey,
  findVoiceCastEntry,
  resolveVoiceForShot,
  applyVoiceCastToShots,
};
