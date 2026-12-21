'use strict';
/**
 * 造物 ZaoWu 合规双轨会员额度路由与外部网页接力冻结契约（Single Source of Truth）。
 *
 * 合规红线：
 * - 轨道 A：仅使用官方允许的本地 CLI / OAuth / ACP 协议直连（Claude Code / Codex CLI / Gemini CLI）。
 * - 轨道 B：消费级网页会员仅支持外部官方网页一键带出（Prompt + 锁角参考图）与本地目录/剪贴板主动回流，
 *   严禁任何网页 Cookie 读取、伪装登录窗口或无头反代请求。
 */

const EXTERNAL_HANDOFF_TARGETS = Object.freeze({
  'chatgpt-web': Object.freeze({
    id: 'chatgpt-web',
    label: 'ChatGPT Plus / Pro 网页生图接力',
    officialUrl: 'https://chatgpt.com/',
    capabilities: ['image', 'design-ref'],
    instructionsZh: '已复制结构化 Prompt 并打开参考图目录，请在官方 ChatGPT 网页生成后将图片保存到回流目录或复制图片，造物将自动回流并绑定原卡片。',
  }),
  'google-flow': Object.freeze({
    id: 'google-flow',
    label: 'Google Flow / Gemini 会员生图生视频接力',
    officialUrl: 'https://labs.google/fx/tools/flow',
    capabilities: ['image', 'video'],
    instructionsZh: '已复制结构化 Prompt 并准备好锁角参考图，请在官方 Google Flow 网页生成后将文件保存到回流目录或拖入卡片，造物将自动识别回流并绑定。',
  }),
});

const SUPPORTED_INGEST_EXTENSIONS = Object.freeze([
  '.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mov', '.webm', '.svg',
]);

const HANDOFF_STATUS = Object.freeze({
  WAITING: 'waiting',
  INGESTED: 'ingested',
  CANCELLED: 'cancelled',
  EXPIRED: 'expired',
});

function resolveHandoffTarget(targetId) {
  const key = String(targetId || '').trim().toLowerCase();
  if (key === 'chatgpt' || key === 'chatgpt-web' || key === 'openai-web') {
    return EXTERNAL_HANDOFF_TARGETS['chatgpt-web'];
  }
  if (key === 'flow' || key === 'google-flow' || key === 'gemini-web') {
    return EXTERNAL_HANDOFF_TARGETS['google-flow'];
  }
  return null;
}

function formatStructuredHandoffPrompt({
  prompt = '',
  style = '',
  aspectRatio = '',
  characterAnchor = '',
  negativePrompt = '',
  brandTokensSummary = '',
} = {}) {
  const sections = [];
  if (String(prompt || '').trim()) sections.push(`[核心画面指令]\n${String(prompt).trim()}`);
  if (String(characterAnchor || '').trim()) sections.push(`[角色锁角一致性要求]\n${String(characterAnchor).trim()}`);
  if (String(style || '').trim()) sections.push(`[画风与视觉风格]\n${String(style).trim()}`);
  if (String(brandTokensSummary || '').trim()) sections.push(`[品牌设计系统约束]\n${String(brandTokensSummary).trim()}`);
  if (String(aspectRatio || '').trim()) sections.push(`[画幅比例] ${String(aspectRatio).trim()}`);
  if (String(negativePrompt || '').trim()) sections.push(`[规避项] ${String(negativePrompt).trim()}`);
  return sections.join('\n\n');
}

module.exports = {
  EXTERNAL_HANDOFF_TARGETS,
  SUPPORTED_INGEST_EXTENSIONS,
  HANDOFF_STATUS,
  resolveHandoffTarget,
  formatStructuredHandoffPrompt,
};
