'use strict';
/**
 * 项目制片圣经（Project Bible）：把片名、风格、角色音色、时长规范、
 * 已配置模型白名单、画布节点摘要和用户硬偏好压成一份 ≤2KB 的上下文。
 *
 * 目标：让主 Agent 每轮都记得项目设定，不被超长工具 JSON 和历史对话淹没。
 */

function cleanText(value, max = 240) {
  const s = String(value || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function pickModelWhitelist(providerConfig = {}) {
  const items = [
    ['LLM', providerConfig.llmModel],
    ['备用LLM', providerConfig.workerLlmModel || providerConfig.fallbackLlm?.modelId],
    ['生图', providerConfig.imageModel],
    ['生视频', providerConfig.videoModel],
    ['TTS', providerConfig.ttsModel || providerConfig.ttsVoiceModel],
  ];
  return items
    .filter(([, value]) => String(value || '').trim())
    .map(([label, value]) => `${label}=${cleanText(value, 80)}`);
}

function extractHardPreferences(history = []) {
  const found = [];
  for (const msg of asArray(history).slice(-12)) {
    if (!msg || msg.role !== 'user') continue;
    const text = String(msg.text || msg.content || '').trim();
    if (!text) continue;
    if (/(只用|必须|不要|禁止|务必|一定要|只能|统一|锁定|不启用|别用)/.test(text)) {
      found.push(cleanText(text, 180));
    }
  }
  return Array.from(new Set(found)).slice(-4);
}

function buildProjectBible({
  project = null,
  sop = null,
  inputs = {},
  providerConfig = {},
  history = [],
  existingBible = null,
} = {}) {
  const safeProject = project && typeof project === 'object' ? project : {};
  const safeInputs = inputs && typeof inputs === 'object' ? inputs : {};
  const cast = asArray(safeProject.voiceCast).length
    ? safeProject.voiceCast
    : asArray(existingBible?.cast);
  const nodes = asArray(sop?.nodes).slice(0, 24);
  return {
    schemaVersion: '1.0',
    title: cleanText(safeProject.name || safeProject.title || safeInputs.projectTitle || sop?.meta?.name || '未命名项目', 80),
    style: cleanText(safeProject.style || safeProject.visualStyle || safeInputs.style || sop?.meta?.category || '', 120),
    logline: cleanText(safeProject.description || safeInputs.logline || safeInputs.topic || '', 220),
    cast: cast.slice(0, 12).map((item) => ({
      roleName: cleanText(item?.roleName || item?.name || item?.id || '角色', 40),
      voiceId: cleanText(item?.voiceId || item?.voice_id || '', 80),
      providerId: cleanText(item?.providerId || '', 60),
      modelId: cleanText(item?.modelId || '', 60),
      speed: Number(item?.speed) || 1,
      emotion: cleanText(item?.emotion || '', 40),
    })),
    shotDuration: cleanText(
      safeProject.shotDuration
      || safeInputs.durationSec
      || safeInputs.shotDuration
      || existingBible?.shotDuration
      || '',
      40,
    ),
    audioMode: cleanText(safeProject.audioMode || existingBible?.audioMode || 'tts_override', 30),
    modelWhitelist: pickModelWhitelist(providerConfig),
    nodeSummary: nodes.map((node) => ({
      id: String(node?.id || ''),
      title: cleanText(node?.title || node?.id || '', 50),
      kind: cleanText(node?.kind || '', 20),
      review: Boolean(node?.requiresReview || node?.kind === 'review'),
    })),
    userPreferences: [
      ...extractHardPreferences(history),
      ...(safeProject.rules ? [cleanText(safeProject.rules, 180)] : []),
    ].slice(-6),
    updatedAt: new Date().toISOString(),
  };
}

function formatProjectBiblePrompt(bible, { maxChars = 2000, maxBytes = 2048 } = {}) {
  if (!bible || typeof bible !== 'object') return '';
  // 空项目（无风格/角色/画布/硬偏好）时不注入整段长纪律，避免拖慢首字响应、撑爆 S6-10 的 650 字符预算
  const sparse = !bible.style
    && !bible.logline
    && !bible.shotDuration
    && (!bible.cast || bible.cast.length === 0)
    && (!bible.nodeSummary || bible.nodeSummary.length === 0)
    && (!bible.userPreferences || bible.userPreferences.length === 0)
    && (!bible.title || bible.title === '未命名项目');
  if (sparse) {
    // 空项目没有任何可记忆设定，注入整段圣经只会拖慢首字响应，直接省略
    return '';
  }
  const lines = [
    '【项目制片圣经（每轮必须遵守）】',
    `片名：${bible.title || '未命名'}`,
    bible.style ? `风格：${bible.style}` : '',
    bible.logline ? `一句话：${bible.logline}` : '',
    bible.shotDuration ? `单镜时长规范：${bible.shotDuration}` : '',
    bible.audioMode ? `音频模式：${bible.audioMode}` : '',
    bible.modelWhitelist?.length ? `已配置可用模型（只许用这些）：${bible.modelWhitelist.join('；')}` : '已配置可用模型：未读取到，先询问用户，禁止臆造模型 ID',
    bible.cast?.length
      ? `角色音色表：${bible.cast.map((c) => `${c.roleName}${c.voiceId ? `=${c.voiceId}` : ''}${c.speed !== 1 ? `@${c.speed}x` : ''}`).join('；')}`
      : '角色音色表：未建立；短剧/多角色项目先向出品人确认是否按角色锁定音色',
    bible.nodeSummary?.length
      ? `画布节点：${bible.nodeSummary.map((n) => `${n.id}:${n.title}${n.review ? '[审校]' : ''}`).join('；')}`
      : '画布节点：暂无',
    bible.userPreferences?.length
      ? `出品人硬偏好：${bible.userPreferences.join(' / ')}`
      : '',
    '交互纪律：先给 1–3 个轻量拍板项；用户批准或说“你定”后再全权执行；禁止调用未配置模型；禁止长篇官腔。',
  ].filter(Boolean);
  let text = lines.join('\n');
  if (text.length > maxChars) {
    text = `${text.slice(0, Math.max(0, maxChars - 1))}…`;
  }
  while (Buffer.byteLength(text, 'utf8') > maxBytes && text.length > 1) {
    text = `${text.slice(0, -2)}…`;
  }
  return text;
}

function mergeProjectBible(previous, next) {
  if (!previous || typeof previous !== 'object') return next || null;
  if (!next || typeof next !== 'object') return previous;
  return {
    ...previous,
    ...next,
    cast: asArray(next.cast).length ? next.cast : asArray(previous.cast),
    userPreferences: Array.from(new Set([
      ...asArray(previous.userPreferences),
      ...asArray(next.userPreferences),
    ])).slice(-8),
    updatedAt: new Date().toISOString(),
  };
}

module.exports = {
  buildProjectBible,
  formatProjectBiblePrompt,
  mergeProjectBible,
  pickModelWhitelist,
  extractHardPreferences,
};
