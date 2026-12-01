'use strict';
/**
 * 造物 ZaoWu 全栈统一分镜数据归一化器：
 * 彻底解决大模型输出中文键名（口播文案 / 画面动效要点 / 屏幕字幕 / 时间轴区间）与
 * 下游 TTS 配音、字幕对齐、HTML 动效引擎及审核卡片（ReviewCard）之间的数据断层问题。
 */

const NARRATION_KEYS = [
  'narration',
  '口播文案',
  '口播',
  '旁白',
  '台词',
  '配音文案',
  '配音',
  '解说词',
  '解说',
  'dialogue',
  'voiceover',
  'vo',
  'speech',
  'spokenText',
  'text',
  'script',
  'line',
];

const SUBTITLE_KEYS = [
  'subtitle',
  '屏幕字幕',
  '字幕',
  '画面字幕',
  'caption',
  'onScreenText',
  'textOverlay',
];

const VISUAL_KEYS = [
  'visualPrompt',
  '画面动效要点',
  '画面要点',
  '动效要点',
  '画面描述',
  '画面设计',
  '画面内容',
  '画面',
  '视觉描述',
  '视觉画面',
  '镜头画面',
  '分镜画面',
  'scene',
  'visual',
  'prompt',
  'action',
  'description',
  'motionPrompt',
];

const SHOT_TYPE_KEYS = [
  'shotType',
  '景别',
  '镜头类型',
  '镜头景别',
  '功能模块',
  '主题模块',
  '模块',
  '阶段',
  'type',
  'tag',
];

const CAMERA_KEYS = [
  'camera',
  '运镜',
  '镜头运动',
  '运镜方式',
  '转场',
  'motion',
  'transition',
];

const TIMECODE_KEYS = [
  'timecode',
  '时间轴区间',
  '时间轴',
  '时间段',
  '时间',
  'time',
  'timeRange',
  'span',
];

const SFX_KEYS = [
  'sfx',
  '声效',
  '音效',
  '音效设计',
  '背景音',
  'sound',
];

function pickFirstNonEmpty(obj, keys) {
  if (!obj || typeof obj !== 'object') return '';
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) {
      const s = String(obj[k]).trim();
      if (s) return s;
    }
  }
  return '';
}

function parseSingleClockSec(raw) {
  const s = String(raw || '').trim();
  if (!s) return NaN;
  const mmss = /^(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(s);
  if (mmss) {
    return Number(mmss[1]) * 60 + Number(mmss[2]);
  }
  const num = /(\d+(?:\.\d+)?)/.exec(s);
  return num ? Number(num[1]) : NaN;
}

function parseTimeSpanSec(spanText) {
  const raw = String(spanText || '').trim();
  if (!raw) return 0;
  const parts = raw.split(/\s*(?:-|–|—|~|至|到)\s*/).filter(Boolean);
  if (parts.length >= 2) {
    const start = parseSingleClockSec(parts[0]);
    const end = parseSingleClockSec(parts[1]);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      return Math.max(2, Math.min(45, Number((end - start).toFixed(1))));
    }
  }
  const single = /(\d+(?:\.\d+)?)\s*(?:秒|s\b)/i.exec(raw);
  if (single) {
    const val = Number(single[1]);
    if (Number.isFinite(val) && val > 0) return Math.max(2, Math.min(45, val));
  }
  return 0;
}

function inferShotType(rawShot, index, total, visualPrompt, narration) {
  const combined = `${visualPrompt} ${narration}`;
  if (index === 0 || /痛点|卡在哪|繁琐|半途而废|钩子|为什么/.test(combined)) return '痛点钩子';
  if (index === total - 1 || /现在就|打开|下载|立即|开始创作|github/i.test(combined)) return '行动落版';
  if (/开源|代码|源码|节点|配置|插件|文件树|cli|api/i.test(combined)) return '开源代码动效';
  if (/录屏|实操|拖进|工作台|参数面板|按钮|点击|画布|流水线/.test(combined)) return '实操录屏演示';
  if (/数据|指标|效率|提升|对比|秒|倍/.test(combined)) return '数据动效对比';
  return '动态演示';
}

function splitVoScriptForFallback(voScript, count) {
  const raw = String(voScript || '').trim();
  if (!raw || count <= 0) return [];
  const sentences = raw
    .split(/(?<=[。！？!?；;])\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length === 0) return [];
  if (sentences.length >= count) {
    const groups = Array.from({ length: count }, () => []);
    sentences.forEach((sent, idx) => {
      const bucket = Math.min(count - 1, Math.floor((idx * count) / sentences.length));
      groups[bucket].push(sent);
    });
    return groups.map((g) => g.join(''));
  }
  return Array.from({ length: count }, (_, idx) => sentences[idx] || '');
}

function normalizeShot(rawShot, index = 0, total = 1, fallbackVoText = '') {
  const src = rawShot && typeof rawShot === 'object' ? rawShot : { narration: String(rawShot || '') };
  const rawNo = src.shotNo ?? src['镜号'] ?? src['序号'] ?? src.id;
  let shotNo = index + 1;
  if (typeof rawNo === 'number' && Number.isFinite(rawNo) && rawNo > 0) {
    shotNo = rawNo;
  } else if (typeof rawNo === 'string') {
    const m = /(\d+)/.exec(rawNo);
    if (m) shotNo = Number(m[1]) || (index + 1);
  }

  const timecode = pickFirstNonEmpty(src, TIMECODE_KEYS);
  const cleanLine = (s) => String(s || '').replace(/\\n/g, '\n').replace(/\r\n/g, '\n').trim();
  let narration = cleanLine(pickFirstNonEmpty(src, NARRATION_KEYS));
  if (!narration && fallbackVoText) narration = cleanLine(fallbackVoText);
  let subtitle = cleanLine(pickFirstNonEmpty(src, SUBTITLE_KEYS));
  if (!subtitle) subtitle = narration;
  if (!narration && subtitle) narration = subtitle;

  let visualPrompt = pickFirstNonEmpty(src, VISUAL_KEYS);
  if (!visualPrompt) visualPrompt = subtitle || narration || `第 ${shotNo} 镜主体视觉呈现`;

  const shotType = pickFirstNonEmpty(src, SHOT_TYPE_KEYS) || inferShotType(src, index, total, visualPrompt, narration);
  const camera = pickFirstNonEmpty(src, CAMERA_KEYS) || '平滑推镜 + 局部特写';
  const sfx = pickFirstNonEmpty(src, SFX_KEYS);

  let durationSec = 0;
  const rawDur = src.durationSec ?? src.duration ?? src['时长'] ?? src['秒数'];
  if (typeof rawDur === 'number' && Number.isFinite(rawDur) && rawDur > 0) {
    durationSec = rawDur;
  } else if (typeof rawDur === 'string' && rawDur.trim()) {
    const parsed = parseSingleClockSec(rawDur);
    if (Number.isFinite(parsed) && parsed > 0) durationSec = parsed;
  }
  if (!durationSec && timecode) {
    durationSec = parseTimeSpanSec(timecode);
  }
  if (!durationSec) {
    const charLen = narration.replace(/[\s，。！？、,.!?:;"'“”]/g, '').length;
    durationSec = charLen > 0 ? Math.max(4, Math.min(16, Math.round(charLen / 4.2))) : 5;
  }

  return {
    ...src,
    shotNo,
    timecode: timecode || src.timecode || '',
    shotType,
    camera,
    durationSec,
    visualPrompt,
    narration,
    subtitle,
    ...(sfx ? { sfx } : {}),
  };
}

function normalizeShotsList(rawShots, voScript = '') {
  if (!Array.isArray(rawShots) || rawShots.length === 0) return [];
  const total = rawShots.length;
  const voSlices = splitVoScriptForFallback(voScript, total);
  return rawShots.map((s, idx) => normalizeShot(s, idx, total, voSlices[idx] || ''));
}

module.exports = {
  parseTimeSpanSec,
  normalizeShot,
  normalizeShotsList,
};
