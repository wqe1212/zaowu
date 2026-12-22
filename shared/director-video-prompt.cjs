'use strict';

/**
 * 造物（ZaoWu）电影级视频分镜导演提示词单一真源编排器（对标 OpenTV / LibTV 专业导演助手）。
 *
 * 解决痛点：
 * - 杜绝视频提示词卡片缺秒数、只有干瘪一句话导致新一代视频模型（LTX-2.5 / Seedance / Veo 3 / Kling）表现力被浪费；
 * - 统一结构化 6 大导演要素（精确秒数、景别焦段、运镜轨迹、场景时空与光影、情绪与色调、按秒动作节拍、声景/音效/对白）；
 * - 自动把结构化要素拼装成高表现力完整视频提示词，同时保留原结构化字段供卡片展示与创作者随时微调。
 */

const CAMERA_MOVE_LABELS = Object.freeze({
  auto: '智能运镜',
  dolly_in: '缓慢推进 (Dolly In)',
  dolly_out: '缓慢拉远 (Dolly Out)',
  pan_left: '向左平移摇镜 (Pan Left)',
  pan_right: '向右平移摇镜 (Pan Right)',
  tilt_up: '向上仰摇 (Tilt Up)',
  tilt_down: '向下俯摇 (Tilt Down)',
  orbit: '环绕弧形运镜 (Orbit)',
  tracking: '平滑跟拍 (Tracking)',
  handheld: '纪实手持微晃 (Handheld)',
  static: '固定稳镜 (Locked-off)',
});

function pickBestDurationSec(rawDuration, videoCaps = null) {
  const numeric = Number(rawDuration);
  const allowedNumeric = Array.isArray(videoCaps?.durations)
    ? videoCaps.durations.map((d) => Number(d)).filter((n) => Number.isFinite(n) && n > 0)
    : [];

  if (Number.isFinite(numeric) && numeric > 0) {
    const clamped = Math.max(2, Math.min(30, Math.round(numeric)));
    if (allowedNumeric.length === 0) return clamped;
    // 贴合最接近当前视频模型支持的合法秒数档位
    let best = allowedNumeric[0];
    let bestDiff = Math.abs(best - clamped);
    for (const candidate of allowedNumeric) {
      const diff = Math.abs(candidate - clamped);
      if (diff < bestDiff) {
        best = candidate;
        bestDiff = diff;
      }
    }
    return best;
  }

  const defNum = Number(videoCaps?.defaultDuration);
  if (Number.isFinite(defNum) && defNum > 0) return defNum;
  if (allowedNumeric.length > 0) {
    if (allowedNumeric.includes(5)) return 5;
    if (allowedNumeric.includes(6)) return 6;
    return allowedNumeric[0];
  }
  return 5;
}

function cleanStr(val) {
  return typeof val === 'string' ? val.trim() : '';
}

/**
 * 将结构化电影导演要素合成为新一代视频模型（LTX-2.5 / Seedance / Veo / Kling）可直接吃透的高表现力提示词。
 */
function composeCinematicVideoPrompt(data = {}) {
  const rawPrompt = cleanStr(data.prompt);
  const dur = Number(data.durationSec || data.duration);
  const shotSize = cleanStr(data.shotSize);
  const cameraRaw = cleanStr(data.cameraMove);
  const cameraLabel = CAMERA_MOVE_LABELS[cameraRaw] || cameraRaw;
  const scenePrompt = cleanStr(data.scenePrompt);
  const moodPrompt = cleanStr(data.moodPrompt);
  const actionBeats = cleanStr(data.actionBeats);
  const audioPrompt = cleanStr(data.audioPrompt);

  const hasStructured = Boolean(shotSize || cameraLabel || scenePrompt || moodPrompt || actionBeats || audioPrompt);
  if (!hasStructured) {
    if (rawPrompt && Number.isFinite(dur) && dur > 0 && !/\d+\s*(?:秒|s\b)/i.test(rawPrompt)) {
      return `[${Math.round(dur)}s] ${rawPrompt}`;
    }
    return rawPrompt;
  }

  const parts = [];
  if (Number.isFinite(dur) && dur > 0) parts.push(`【时长】${Math.round(dur)}s`);
  if (shotSize) parts.push(`【景别镜头】${shotSize}`);
  if (cameraLabel && cameraLabel !== '智能运镜') parts.push(`【运镜】${cameraLabel}`);
  if (scenePrompt) parts.push(`【场景与光影】${scenePrompt}`);
  if (moodPrompt) parts.push(`【情绪与色调】${moodPrompt}`);
  if (actionBeats) parts.push(`【分秒动作节拍】${actionBeats}`);
  else if (rawPrompt) parts.push(`【核心画面】${rawPrompt}`);
  if (audioPrompt) parts.push(`【声景与音效对白】${audioPrompt}`);

  // 如果同时存在独立的原始 prompt 且未被包含在结构化内容里，追加作为主体补充
  if (rawPrompt && actionBeats && !actionBeats.includes(rawPrompt) && !rawPrompt.includes('【场景与光影】')) {
    parts.push(`【补充描述】${rawPrompt}`);
  }
  return parts.join('；');
}

/**
 * 标准化视频分镜卡片数据：保证秒数永不缺失、结构化字段完整落盘、并自动补齐电影级合成 prompt。
 */
function normalizeVideoCardDirectorFields(rawData = {}, videoCaps = null) {
  const data = rawData && typeof rawData === 'object' ? { ...rawData } : {};
  const rawDur = data.durationSec !== undefined && data.durationSec !== '' ? data.durationSec : data.duration;
  const dur = pickBestDurationSec(rawDur, videoCaps);

  data.durationSec = dur;
  if (data.duration === undefined || data.duration === '' || data.duration === 'auto') {
    data.duration = dur;
  }

  if (data.shotSize !== undefined) data.shotSize = cleanStr(data.shotSize);
  if (data.cameraMove !== undefined) data.cameraMove = cleanStr(data.cameraMove);
  if (data.scenePrompt !== undefined) data.scenePrompt = cleanStr(data.scenePrompt);
  if (data.moodPrompt !== undefined) data.moodPrompt = cleanStr(data.moodPrompt);
  if (data.actionBeats !== undefined) data.actionBeats = cleanStr(data.actionBeats);
  if (data.audioPrompt !== undefined) data.audioPrompt = cleanStr(data.audioPrompt);

  // 自动若模型支持原生伴音且填写了 audioPrompt，默认开启 generateAudio
  if (data.audioPrompt && data.generateAudio === undefined && videoCaps?.supportsAudio !== false) {
    data.generateAudio = true;
  }

  // 若存在结构化导演要素，确保 prompt 字段具备完整高表现力内容（避免卡片只有干瘪半句）
  const hasAnyStructured = Boolean(data.scenePrompt || data.moodPrompt || data.actionBeats || data.audioPrompt || data.shotSize);
  if (hasAnyStructured) {
    const existing = cleanStr(data.prompt);
    if (!existing || !existing.includes('【场景与光影】')) {
      data.prompt = composeCinematicVideoPrompt(data);
    }
  } else if (!cleanStr(data.prompt) && cleanStr(data.title)) {
    data.prompt = `[${dur}s] ${cleanStr(data.title)}`;
  }

  return data;
}

module.exports = {
  CAMERA_MOVE_LABELS,
  pickBestDurationSec,
  composeCinematicVideoPrompt,
  normalizeVideoCardDirectorFields,
};
