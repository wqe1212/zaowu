import { ACCENT_PRESETS } from './styles/theme-tokens.js';

export const NODE_KIND_META = {
  input: { label: '需求整理', labelEn: 'Brief intake', color: 'var(--k-input)', tint: 'var(--k-input-soft)' },
  data: { label: '数据与资料', labelEn: 'Data & research', color: 'var(--k-data)', tint: 'var(--k-data-soft)' },
  llm: { label: 'AI 创作思考', labelEn: 'AI creative reasoning', color: 'var(--k-llm)', tint: 'var(--k-llm-soft)' },
  image: { label: '画面与出图', labelEn: 'Visual generation', color: 'var(--k-image)', tint: 'var(--k-image-soft)' },
  video: { label: '动态视频', labelEn: 'Motion video', color: 'var(--k-video)', tint: 'var(--k-video-soft)' },
  motion: { label: 'HTML/SVG 动效', labelEn: 'HTML/SVG motion', color: 'var(--k-video)', tint: 'var(--k-video-soft)' },
  tts: { label: '配音与字幕', labelEn: 'Voice & subtitles', color: 'var(--k-tts)', tint: 'var(--k-tts-soft)' },
  compose: { label: '成片渲染', labelEn: 'Final render', color: 'var(--k-compose)', tint: 'var(--k-compose-soft)' },
  review: { label: '人工审核', labelEn: 'Human review', color: 'var(--k-review)', tint: 'var(--k-review-soft)' },
};

/** 团队自定义工种角色快捷标签，同时也允许用户直接输入任意名称 */
export const ROLE_PRESETS = [
  '编导审核',
  '投流数据校准',
  '老素材叙事升级',
  '需求与脚本统筹',
  '分镜视觉策划',
  '实拍素材装配',
  '配音与字幕校对',
  '1080P 成片剪辑',
];

/** 面向非技术人员的纯中文环节动作选择（对应底层 kind + slot） */
export const ACTION_OPTIONS = [
  { kind: 'llm', slot: 'llm', label: '让 AI 动脑思考与撰写（改写剧本 / 拆戏 / 复盘分析）' },
  { kind: 'data', slot: 'none', label: '读取数据与资料（投流 CSV 表 / 评价表 / 网页 / 经典库）' },
  { kind: 'image', slot: 'image', label: '配图与视觉画面生成（优先用实拍图，缺图自动补画面）' },
  { kind: 'video', slot: 'video', label: '动态视频：视频模型直出，或大模型写动画后渲染' },
  { kind: 'motion', slot: 'none', label: 'HTML/SVG 动效与 3D 白模舞台（不用视频生成模型也能出片）' },
  { kind: 'tts', slot: 'tts', label: '合成本地中文旁白与字幕时间轴' },
  { kind: 'compose', slot: 'none', label: '调用本机 FFmpeg 合成 1080P MP4 成片与通告单' },
  { kind: 'review', slot: 'none', label: '纯人工卡点（暂停等待编导或甲方确认后放行）' },
  { kind: 'input', slot: 'none', label: '整理用户最初提交的参数或剧本原稿' },
];

export const SLOT_META = [
  { key: 'llm', label: '创作大脑', placeholder: '主力对话、策划与工具编排模型' },
  { key: 'image', label: '画面生图', placeholder: '分镜与视觉参考图生成模型' },
  { key: 'video', label: '动态视频', placeholder: '动态视频生成模型（或选用大模型渲染）' },
  { key: 'tts', label: '配音音色', placeholder: '角色配音 TTS 服务商与默认音色（BYOK）' },
];

export const FALLBACK_SLOT_META = {
  key: 'fallbackLlm',
  label: '备用大脑',
  placeholder: '主大脑限流（429/5xx）时自动切换兜底',
};

export const API_PROTOCOL_OPTIONS = [
  { value: 'auto', label: '自动识别（推荐）' },
  { value: 'openai_chat', label: 'OpenAI Chat (/chat/completions)' },
  { value: 'openai_responses', label: 'OpenAI Responses (/responses)' },
  { value: 'anthropic_messages', label: 'Anthropic Messages (/messages)' },
  { value: 'gemini_native', label: 'Google Gemini 原生 (:generateContent)' },
];

export const PROVIDER_PRESET_GROUPS = [
  {
    group: '本地助手 (ACP)',
    items: [
      { id: 'gemini', name: 'Gemini', type: 'acp', acpAgentId: 'antigravity-acp', baseUrl: '', protocol: 'auto', consoleUrl: 'https://aistudio.google.com/' },
      { id: 'opencode', name: 'OpenCode', type: 'acp', acpAgentId: 'opencode', baseUrl: '', protocol: 'auto', consoleUrl: 'https://opencode.ai/' },
      { id: 'claude', name: 'Claude', type: 'acp', acpAgentId: 'claude-acp', baseUrl: '', protocol: 'auto', consoleUrl: 'https://console.anthropic.com/' },
      { id: 'chatgpt', name: 'ChatGPT', type: 'acp', acpAgentId: 'codex-acp', baseUrl: '', protocol: 'auto', consoleUrl: 'https://platform.openai.com/' },
    ],
  },
  {
    group: '主流模型服务商',
    items: [
      { id: 'deepseek', name: 'DeepSeek', type: 'api', baseUrl: 'https://api.deepseek.com/v1', protocol: 'openai_chat', consoleUrl: 'https://platform.deepseek.com/' },
      { id: 'volcengine', name: '火山方舟', type: 'api', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', protocol: 'openai_chat', consoleUrl: 'https://console.volcengine.com/ark' },
      { id: 'dashscope', name: '阿里云百炼', type: 'api', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', protocol: 'openai_chat', consoleUrl: 'https://bailian.console.aliyun.com/' },
      { id: 'openrouter', name: 'OpenRouter', type: 'api', baseUrl: 'https://openrouter.ai/api/v1', protocol: 'openai_chat', consoleUrl: 'https://openrouter.ai/settings/keys' },
      { id: 'siliconflow', name: '硅基流动', type: 'api', baseUrl: 'https://api.siliconflow.cn/v1', protocol: 'openai_chat', consoleUrl: 'https://cloud.siliconflow.cn/' },
      { id: 'google_aistudio', name: 'Google AI Studio', type: 'api', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', protocol: 'gemini_native', consoleUrl: 'https://aistudio.google.com/apikey' },
      { id: 'openai', name: 'OpenAI', type: 'api', baseUrl: 'https://api.openai.com/v1', protocol: 'openai_chat', consoleUrl: 'https://platform.openai.com/' },
      { id: 'anthropic', name: 'Anthropic', type: 'api', baseUrl: 'https://api.anthropic.com/v1', protocol: 'anthropic_messages', consoleUrl: 'https://console.anthropic.com/' },
      { id: 'ollama', name: 'Ollama', type: 'local', baseUrl: 'http://127.0.0.1:11434/v1', protocol: 'openai_chat', consoleUrl: '' },
      { id: 'custom', name: '自定义兼容服务商', type: 'api', baseUrl: '', protocol: 'auto', consoleUrl: '' },
    ],
  },
];

export const PROVIDER_PRESETS = PROVIDER_PRESET_GROUPS.flatMap((g) => g.items);

/** 三档入门方式预设（与 shared/ui-presets.cjs 严格对齐） */
export const TIER_PRESETS = {
  lite: {
    id: 'lite',
    name: 'AIGC 创作',
    subtitle: '极简对话 · 零门槛直出成片',
    badge: '轻量推荐',
    description: '打开即居全屏「造物 Agent」对话，按需要一键导引进入画布或直接出片。',
    defaultView: 'agent',
    blocks: {
      directorPanel: true,
      expertCanvas: false,
      infiniteCanvas: false,
      employeeForm: true,
      teamSync: false,
      modelHub: true,
      sopPortal: true,
      themeSwitcher: true,
      giftCode: true,
    },
  },
  pro: {
    id: 'pro',
    name: '高阶 AIGC 创作',
    subtitle: '造物 Agent + 专家流程画布 + 无限画布（3D 导演台）',
    badge: '导演主推',
    description: '居中全屏 Agent 对话起步，按任务导引进入专家画布排流程或无限画布 3D 摆机位。',
    defaultView: 'agent',
    blocks: {
      directorPanel: true,
      expertCanvas: true,
      infiniteCanvas: true,
      employeeForm: true,
      teamSync: false,
      modelHub: true,
      sopPortal: true,
      themeSwitcher: true,
      giftCode: true,
    },
  },
  enterprise: {
    id: 'enterprise',
    name: '企业超高阶 AIGC 创作',
    subtitle: '全能力双画布 + 局域网/服务器协同',
    badge: '团队协同版',
    description: '开放全部画布组件、多人局域网/私有服务器接力与团队流程协同。',
    defaultView: 'agent',
    blocks: {
      directorPanel: true,
      expertCanvas: true,
      infiniteCanvas: true,
      employeeForm: true,
      teamSync: true,
      modelHub: true,
      sopPortal: true,
      themeSwitcher: true,
      giftCode: true,
    },
  },
};

export const THEME_ACCENTS = ACCENT_PRESETS;
