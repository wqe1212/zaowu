'use strict';
/**
 * ZaoWu Design Studio 核心后端服务。
 * 提供：
 * 1. 设计系统预设与自定义提取系统管理（DESIGN.md / tokens.json 持久化）；
 * 2. 5 类活交互产物生成与持久化（prototype / dashboard / deck / matrix / landing）；
 * 3. DOM 元素级定点修改（Surgical Patch），精准改动目标节点并保留其余结构；
 * 4. 零 Token 实时 Tweaks 写回磁盘；
 * 5. 五维设计自评审门禁与一键修复（满分 50）；
 * 6. 工程级无损 Handoff 导出（单文件 HTML / 打印级 PDF 规范包 / 真实可编辑 PPTX / React+Tailwind / Vue 3 / MCP Payload）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  normalizeTokens,
  validateTokenContrast,
  tokensToCssVariables,
  tokensToSubtitleStyle,
  serializeDesignMarkdown,
  parseDesignMarkdown,
} = require('../../shared/design-token-contract.cjs');
const {
  toDtcgTokens,
  fromDtcgTokens,
  resolveDtcgTokens,
  validateDtcgTokens,
  dtcgToCssVariables,
} = require('../../shared/dtcg-tokens.cjs');
const {
  createDesignScene,
  compileSceneToCode,
  parseCodeToScene,
  applyDirectManipulation,
  applyDesignCommand,
} = require('../../shared/visual-code-sync.cjs');
const {
  DESIGN_AGENTS,
  getDesignAgentById,
  buildLlmCallParams,
  pushArtifactRevision,
  getRevisionState,
  stepArtifactRevision,
  extractValidImageDataUrls,
  runDesignAgentTurn,
} = require('./design-agent-loop.cjs');
const { createSkillRegistry } = require('./skill-registry.cjs');
const { extractTokens } = require('../../shared/design-token-evidence.cjs');
const {
  FIRST_CLASS_ARTIFACT_KINDS,
  TWEAK_CATEGORIES,
  BRIDGE_MESSAGE_TYPES,
  normalizeArtifactKind,
  normalizeTouchEditQueueItem,
  normalizePinnedAnnotation,
  cssDeclarationsToStylePatch,
} = require('../../shared/live-artifact-contract.cjs');
const {
  renderHyperframesHtml,
  parseHyperframesComposition,
  buildArtifactSvgSnapshot,
  buildDeterministicPngBuffer,
} = require('./hyperframes-adapter.cjs');

// 启动段瘦身：JSZip 延后到首次打包/导出时再加载。
let __zwJSZip = null;
function loadJSZip() {
  if (!__zwJSZip) __zwJSZip = require('jszip');
  return __zwJSZip;
}

const PRESETS_PATH = path.resolve(__dirname, '../../shared/design-systems/presets.json');

const TEMPLATE_CATALOG = Object.freeze([
  { id: 'prototype', label: 'Web/App 交互原型', description: '带导航、筛选、切换与抽屉详情的高保真可点原型' },
  { id: 'dashboard', label: '实时数据看板', description: 'KPI 指标卡、周期切换与交互式 SVG 图表和明细表' },
  { id: 'deck', label: '杂志级 Web Deck', description: '6 页可键盘翻页的演示文稿，支持一键导出真实可编辑 PPTX' },
  { id: 'matrix', label: '电商/社媒视觉矩阵', description: '同屏联排 1:1 主图、9:16 竖屏、16:9 横幅与 3:4 图文卡' },
  { id: 'landing', label: '品牌营销落地页', description: '高审美 Hero、核心价值三栏、对比表、FAQ 手风琴与转化表单' },
  { id: 'social-pack', label: '小红书/社媒多图套装', description: '4 页 3:4 高质感轮播卡片套装，支持一键切页与文案同步' },
  { id: 'poster', label: '商业活动主视觉海报', description: '强冲击力排版结构、日期地点信息锚点与几何 SVG 装饰' },
  { id: 'pricing', label: 'SaaS 阶梯定价页', description: '月付/年付动态切换、推荐方案高光、权益对比与常见问答' },
  { id: 'email-edm', label: '高转化营销邮件 EDM', description: '邮件客户端兼容窄版高可读结构，适配新品发布与会员召回' },
  { id: 'brand-guide', label: '可视化品牌规范手册', description: '活体展示色彩令牌、字阶比例、圆角间距与视频字幕安全区' },
]);

const HYPERFRAMES_TEMPLATE = Object.freeze({
  id: 'hyperframes',
  kind: 'hyperframes',
  label: 'HyperFrames 动效短片',
  description: '声明式时间轴 60fps 动效合成稿，支持播放/拖拽预览与 PNG/SVG/MP4 确定性导出',
});

const ALL_TEMPLATES = Object.freeze([...TEMPLATE_CATALOG, HYPERFRAMES_TEMPLATE]);
const TEMPLATE_IDS = Object.freeze(ALL_TEMPLATES.map((t) => t.id));

let __zwLlmClient = null;
function loadLlmClientSafe() {
  if (__zwLlmClient) return __zwLlmClient;
  try {
    __zwLlmClient = require('./llm-client.cjs');
    return __zwLlmClient;
  } catch {
    return null;
  }
}

let __zwNetGuard = null;
function loadNetGuardSafe() {
  if (__zwNetGuard) return __zwNetGuard;
  try {
    __zwNetGuard = require('./net-guard.cjs');
    return __zwNetGuard;
  } catch {
    return null;
  }
}

function buildSystemSwatches(system) {
  const tokens = normalizeTokens(system?.tokens || {});
  return [
    tokens.colors.bg,
    tokens.colors.surface,
    tokens.colors.primary,
    tokens.colors.accent,
    tokens.colors.text,
  ].filter(Boolean);
}

function stripMarkdownCodeFence(rawText) {
  let s = String(rawText || '').trim();
  const fenced = s.match(/^```(?:html|htm|xml)?\s*\r?\n([\s\S]*?)```\s*$/i);
  if (fenced) return fenced[1].trim();
  if (/^```(?:html|htm|xml)?/i.test(s)) {
    s = s.replace(/^```(?:html|htm|xml)?\s*\r?\n?/i, '');
    s = s.replace(/\r?\n?```\s*$/, '');
  }
  const docIdx = s.search(/<!doctype\s+html|<html\b/i);
  if (docIdx > 0) s = s.slice(docIdx);
  return s.trim();
}

function buildStreamingPreviewHtml(rawBuffer, tokens, stageLabel = '正在实时绘制界面…') {
  const cleaned = stripMarkdownCodeFence(rawBuffer);
  const cssVars = tokensToCssVariables(tokens, ':root');
  const charCount = cleaned.length;
  const hasStyleEnd = /<\/style>/i.test(cleaned);
  const hasBodyStart = /<body\b/i.test(cleaned);
  if (hasStyleEnd || hasBodyStart) {
    let safeFrag = cleaned;
    const lastScriptOpen = safeFrag.lastIndexOf('<script');
    const lastScriptClose = safeFrag.lastIndexOf('</script>');
    if (lastScriptOpen > lastScriptClose) {
      safeFrag = safeFrag.slice(0, lastScriptOpen);
    }
    const lastLt = safeFrag.lastIndexOf('<');
    const lastGt = safeFrag.lastIndexOf('>');
    if (lastLt > lastGt) {
      safeFrag = safeFrag.slice(0, lastLt);
    }
    if (!/<html\b/i.test(safeFrag)) {
      safeFrag = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/><style>${cssVars}\nhtml,body{margin:0;background:var(--zw-ds-bg);color:var(--zw-ds-text);font-family:var(--zw-ds-font-sans);}</style></head><body>${safeFrag}`;
    }
    if (!/<\/body>/i.test(safeFrag)) safeFrag += '</body>';
    if (!/<\/html>/i.test(safeFrag)) safeFrag += '</html>';
    return safeFrag;
  }
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8"/>
<style>
${cssVars}
* { box-sizing: border-box; }
body {
  margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
  background: var(--zw-ds-bg); color: var(--zw-ds-text); font-family: var(--zw-ds-font-sans);
  padding: 32px;
}
.shell {
  width: min(640px, 100%); background: var(--zw-ds-surface); border: 1px solid var(--zw-ds-border);
  border-radius: var(--zw-ds-r-lg); padding: 28px; box-shadow: var(--zw-ds-shadow-md);
}
.pill {
  display: inline-flex; padding: 4px 10px; border-radius: 999px; font-size: 12px;
  background: var(--zw-ds-surface-muted); color: var(--zw-ds-primary); font-weight: 600;
}
h2 { margin: 14px 0 8px; font-size: 20px; font-family: var(--zw-ds-font-display); }
p { margin: 0 0 18px; color: var(--zw-ds-text-muted); font-size: 13px; }
.sk { height: 14px; border-radius: 6px; background: var(--zw-ds-surface-muted); margin-bottom: 10px; }
.sk.w80 { width: 80%; }
.sk.w60 { width: 60%; }
.grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-top: 18px; }
.card { height: 84px; border-radius: var(--zw-ds-r-md); background: var(--zw-ds-surface-muted); border: 1px solid var(--zw-ds-border); }
</style>
</head>
<body>
  <div class="shell">
    <span class="pill">AI 实时构建 · 已接收 ${charCount} 字符</span>
    <h2>${escapeHtml(stageLabel)}</h2>
    <p>正在注入品牌色板、字体阶梯与响应式网格样式，即将开始实时渲染页面结构。</p>
    <div class="sk w80"></div>
    <div class="sk w60"></div>
    <div class="grid"><div class="card"></div><div class="card"></div><div class="card"></div></div>
  </div>
</body>
</html>`;
}

function finalizeLlmHtml(rawHtml, { title, tokens, designSystem }) {
  let html = stripMarkdownCodeFence(rawHtml);
  if (!html || html.length < 200) return '';
  if (!/<(html|body|main|section|div|header|article)\b/i.test(html)) return '';
  html = html.replace(/<script[^>]+src=["']https?:\/\/[^"']+["'][^>]*><\/script>/gi, '');
  html = html.replace(/<link[^>]+href=["']https?:\/\/[^"']+["'][^>]*>/gi, '');

  const cssVars = tokensToCssVariables(tokens, ':root');
  if (!/<html\b/i.test(html)) {
    html = `<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="UTF-8" />\n<meta name="viewport" content="width=device-width, initial-scale=1.0" />\n<title>${escapeHtml(title || 'ZaoWu Design')}</title>\n<style>\n${cssVars}\n</style>\n</head>\n<body>\n${html}\n</body>\n</html>`;
  } else if (!html.includes('--zw-ds-primary')) {
    const injectStyle = `<style data-zw-tokens="1">\n${cssVars}\n</style>\n`;
    if (/<\/head>/i.test(html)) {
      html = html.replace(/<\/head>/i, `${injectStyle}</head>`);
    } else if (/<head[^>]*>/i.test(html)) {
      html = html.replace(/<head[^>]*>/i, (m) => `${m}\n${injectStyle}`);
    }
  }
  if (!html.includes('data-zw-bridge="1"')) {
    const bridge = buildBridgeScript();
    if (/<\/body>/i.test(html)) {
      html = html.replace(/<\/body>/i, `${bridge}\n</body>`);
    } else {
      html += `\n${bridge}`;
    }
  }
  if (!/<!--\s*zw-design-system:/i.test(html)) {
    html = html.replace(/<body[^>]*>/i, (m) => `${m}\n<!-- zw-design-system: ${escapeHtml(designSystem?.id || 'custom')} -->`);
  }
  return html;
}

function extractUrlsFromText(text = '') {
  const raw = String(text || '');
  const matches = raw.match(/https?:\/\/[^\s"'<>()（）【】\[\]，。；;、]+/gi) || [];
  const cleaned = matches.map((u) => u.replace(/[.,;:!?，。；：！？]+$/, '')).filter(Boolean);
  return Array.from(new Set(cleaned)).slice(0, 3);
}

function deriveSafeTitle(rawTitle, brief, fallbackLabel = '活交互设计稿') {
  const stripUrls = (s) => String(s || '').replace(/https?:\/\/[^\s"'<>()（）【】\[\]，。；;、]+/gi, ' ').replace(/\s+/g, ' ').trim();
  const explicit = stripUrls(rawTitle);
  if (explicit && explicit.length >= 2 && explicit.length <= 48 && !/^参考$/i.test(explicit)) {
    return explicit;
  }
  const fromBrief = stripUrls(brief)
    .replace(/^(请|帮我|给我|我要|想|麻烦|参考|根据|按照|仿照|生成|设计|做|制作|创建)+(一个|一份|一套|个|张|款)?/g, '')
    .split(/[，。；;\n]/)[0]
    .trim();
  if (fromBrief && fromBrief.length >= 2 && fromBrief.length <= 36) return fromBrief;
  return fallbackLabel || '活交互设计稿';
}

async function fetchUrlContexts(urls = [], fetchImpl = null) {
  const list = Array.isArray(urls) ? urls.slice(0, 3) : [];
  if (list.length === 0) return { contexts: [], warnings: [] };
  const netGuard = loadNetGuardSafe();
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : (typeof globalThis.fetch === 'function' ? globalThis.fetch : null);
  const contexts = [];
  const warnings = [];

  for (const url of list) {
    if (!doFetch) {
      warnings.push(`运行环境缺少 fetch 能力，无法读取参考链接：${url}`);
      continue;
    }
    try {
      if (netGuard && typeof netGuard.assertSafeExternalUrl === 'function') {
        await netGuard.assertSafeExternalUrl(url);
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      let resp;
      try {
        resp = await doFetch(url, {
          method: 'GET',
          headers: { 'User-Agent': 'ZaoWu-DesignStudio/1.0' },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (!resp || !resp.ok) {
        warnings.push(`参考链接访问失败（HTTP ${resp?.status || 'ERR'}）：${url}`);
        continue;
      }
      const rawBody = (await resp.text()).slice(0, 256 * 1024);
      const titleMatch = rawBody.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const descMatch = rawBody.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)
        || rawBody.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i);
      const headings = [];
      const hRe = /<h[12][^>]*>([\s\S]*?)<\/h[12]>/gi;
      let hm;
      while ((hm = hRe.exec(rawBody)) !== null && headings.length < 6) {
        const cleanH = hm[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        if (cleanH && cleanH.length >= 2) headings.push(cleanH.slice(0, 80));
      }
      let paletteHint = [];
      try {
        const extracted = await extractTokens({ mode: 'html', html: rawBody, sourceUrl: url });
        const cols = extracted?.tokens?.colors || {};
        paletteHint = [cols.bg, cols.surface, cols.primary, cols.accent, cols.text].filter(Boolean);
      } catch {}
      const pageTitle = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim().slice(0, 100) : '';
      const metaDesc = descMatch ? descMatch[1].replace(/\s+/g, ' ').trim().slice(0, 180) : '';
      contexts.push({
        url,
        title: pageTitle,
        description: metaDesc,
        headings,
        paletteHint,
      });
    } catch (err) {
      warnings.push(`参考链接抓取失败（${String(err?.message || err).slice(0, 80)}）：${url}`);
    }
  }
  return { contexts, warnings };
}

function buildDesignSystemPrompt({ templateId, title, brief, designSystem, tokens, urlContexts = [], skillPromptBlock = '' }) {
  const tplMeta = ALL_TEMPLATES.find((t) => t.id === templateId) || TEMPLATE_CATALOG[0];
  const cssVars = tokensToCssVariables(tokens, ':root');
  const rulesList = Array.isArray(designSystem?.rules) && designSystem.rules.length > 0
    ? designSystem.rules.map((r, i) => `${i + 1}. ${r}`).join('\n')
    : '1. 保持克制留白、清晰字阶层级与高对比度可读性。\n2. 全部颜色、字号、圆角、阴影优先引用 CSS 变量。';

  const systemPrompt = [
    '你是世界顶级数字产品与品牌视觉设计师兼前端工程师，正在 ZaoWu Design Studio 中实时创作可交互单文件 HTML 设计稿。',
    '',
    '【硬性技术规范】',
    '1. 只输出一份完整、可直接双击运行的单文件 HTML 文档（从 <!DOCTYPE html> 开始到 </html> 结束），不要输出任何额外解释或 Markdown 代码围栏以外的文字。',
    '2. 严禁引用任何外部 CDN、外链 CSS/JS、Google Fonts 或远程图片 URL（沙盒 CSP connect-src none）。图形插画与图表统一用精致内联 SVG 与 CSS 几何质感呈现。',
    '3. 必须在 <style> 中原样包含下方提供的 :root 设计令牌变量，并让页面背景、卡片、文字、按钮、强调色全部通过 var(--zw-ds-*) 驱动，不得随意偏离品牌色板。',
    '4. 关键视觉模块、标题、按钮、卡片必须添加唯一语义化 data-zw-id 属性（如 data-zw-id="hero-title"），方便用户点击画布任意位置进行定点修改。',
    '5. 全部界面文案使用自然高级的简体中文，严禁使用任何 Emoji 或装饰性符号字符，需要图标请用简洁几何内联 SVG。',
    '6. 添加适度的轻量原生 JS 交互（如 Tab 切换、周期切换、翻页、FAQ 手风琴、年付/月付切换、复制色值等），确保作品是活的可交互设计稿。',
    '7. 末尾保留 /* __ZW_SURGICAL_PATCHES__ */ 注释在 <style> 结尾，方便后续局部样式补丁精准注入。',
    '8. 兼顾响应式（含 @media (max-width: 760px) 规则）与无障碍（按钮具备 aria-label）。',
    '',
    `【当前激活品牌设计系统：${designSystem?.name || '自定义品牌'}（${designSystem?.englishName || designSystem?.id || ''}）】`,
    `品牌气质：${designSystem?.brandTone || '克制、精致、高辨识度'}`,
    `设计原则：\n${rulesList}`,
    '',
    '【必须内联的 DESIGN.md CSS 令牌变量】',
    cssVars,
    ...(skillPromptBlock ? ['', skillPromptBlock] : []),
  ].join('\n');

  const urlSection = Array.isArray(urlContexts) && urlContexts.length > 0
    ? [
      '',
      '【已真实抓取的参考网页上下文】',
      ...urlContexts.map((ctx, idx) => [
        `${idx + 1}. 网址：${ctx.url}`,
        ctx.title ? `   网页标题：${ctx.title}` : '',
        ctx.description ? `   网页描述：${ctx.description}` : '',
        ctx.headings?.length ? `   主标题结构：${ctx.headings.join(' / ')}` : '',
        ctx.paletteHint?.length ? `   提取参考色板：${ctx.paletteHint.join(', ')}` : '',
      ].filter(Boolean).join('\n')),
    ].join('\n')
    : '';

  const userPrompt = [
    `产物类型：${tplMeta.label}（${tplMeta.id}）— ${tplMeta.description}`,
    `作品标题：${title}`,
    `创意需求与业务背景：${brief || title}`,
    urlSection,
    '',
    '请直接开始输出高质量、杂志级审美、排版呼吸感极强、结构丰富饱满的单文件 HTML：',
  ].join('\n');

  return { systemPrompt, userPrompt };
}

function isUsableLlmConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return false;
  const baseUrl = String(cfg.baseUrl || '').trim();
  const model = String(cfg.model || '').trim();
  const apiKey = String(cfg.apiKey || '').trim();
  const providerId = String(cfg.providerId || '').trim().toLowerCase();
  const proto = String(cfg.providerType || cfg.apiProtocol || cfg.protocol || '').trim().toLowerCase();
  const isTrackA = proto === 'acp'
    || proto === 'cli'
    || /^(?:acp|cli):\/\//i.test(baseUrl)
    || (['claude', 'codex', 'gemini', 'chatgpt'].includes(providerId) && (proto === 'acp' || Boolean(model)));
  if (isTrackA) return Boolean(baseUrl || providerId || model);
  const isLocal = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?/i.test(baseUrl);
  if (isLocal) return Boolean(baseUrl && model);
  return Boolean(baseUrl && model && apiKey);
}

function loadBuiltinPresets() {
  try {
    const raw = JSON.parse(fs.readFileSync(PRESETS_PATH, 'utf8'));
    return Array.isArray(raw.presets) ? raw.presets : [];
  } catch {
    return [];
  }
}

function safeId(raw, fallback = 'artifact') {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || fallback;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function hexNoHash(hex, fallback = '2C6E69') {
  const m = String(hex || '').trim().match(/^#?([0-9a-fA-F]{6})/);
  return m ? m[1].toUpperCase() : fallback;
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeJsonAtomic(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.copyFileSync(tmp, filePath);
    try { fs.unlinkSync(tmp); } catch {}
  }
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function buildTweaksManifest(designSystem, extra = {}) {
  const tokens = normalizeTokens(designSystem?.tokens || {});
  const paletteOptions = Array.isArray(designSystem?.paletteOptions) && designSystem.paletteOptions.length > 0
    ? designSystem.paletteOptions
    : [
      { id: 'brand-default', label: '品牌默认', primary: tokens.colors.primary, accent: tokens.colors.accent },
      { id: 'ink-warm', label: '墨炭暖橙', primary: '#18181B', accent: '#D9774F' },
      { id: 'celadon-slate', label: '青瓷石板', primary: '#2C6E69', accent: '#3E7FA6' },
    ];
  const baseControls = [
    {
      id: 'palette',
      category: 'color',
      type: 'palette',
      label: '主辅色组合',
      cssVars: ['--zw-ds-primary', '--zw-ds-accent'],
      value: paletteOptions[0].id,
      options: paletteOptions,
    },
    {
      id: 'surfaceMode',
      category: 'color',
      type: 'segmented',
      label: '画布明暗',
      value: 'system',
      options: [
        { id: 'system', label: '跟随预设' },
        { id: 'light', label: '浅色纸感' },
        { id: 'dark', label: '深邃暗场' },
      ],
    },
    {
      id: 'baseSize',
      category: 'typography',
      type: 'range',
      label: '基准字号',
      unit: 'px',
      cssVar: '--zw-ds-fs-base',
      min: 12,
      max: 18,
      step: 1,
      value: tokens.typography.baseSize,
    },
    {
      id: 'lineHeightBody',
      category: 'typography',
      type: 'range',
      label: '正文行高',
      unit: '',
      cssVar: '--zw-ds-lh-body',
      min: 1.3,
      max: 2.0,
      step: 0.04,
      value: tokens.typography.lineHeightBody,
    },
    {
      id: 'radiusLg',
      category: 'radius',
      type: 'range',
      label: '卡片圆角',
      unit: 'px',
      cssVar: '--zw-ds-r-lg',
      min: 2,
      max: 28,
      step: 1,
      value: tokens.radius.lg,
    },
    {
      id: 'density',
      category: 'spacing',
      type: 'range',
      label: '留白密度',
      unit: 'x',
      cssVar: '--zw-ds-density',
      min: 0.78,
      max: 1.38,
      step: 0.04,
      value: tokens.spacing.density,
    },
    {
      id: 'motionDurationBase',
      category: 'motion',
      type: 'range',
      label: '动效基准时长',
      unit: 'ms',
      cssVar: '--zw-ds-duration-base',
      min: 120,
      max: 900,
      step: 20,
      value: tokens.motion.durationBase,
    },
    {
      id: 'motionScale',
      category: 'motion',
      type: 'range',
      label: '动效播放速率',
      unit: 'x',
      cssVar: '--zw-ds-motion-scale',
      min: 0.25,
      max: 2.0,
      step: 0.05,
      value: 1,
    },
    {
      id: 'copyTitle',
      category: 'copy',
      type: 'text',
      label: '主标题文案',
      dataZwId: extra.titleZwId || 'hero-title',
      selector: extra.titleSelector || '[data-zw-id="hero-title"], h1',
      value: String(extra.title || ''),
    },
    {
      id: 'copySubtitle',
      category: 'copy',
      type: 'text',
      label: '副标题文案',
      dataZwId: extra.subtitleZwId || 'hero-sub',
      selector: extra.subtitleSelector || '[data-zw-id="hero-sub"], p',
      value: String(extra.brief || ''),
    },
  ];
  const customControls = Array.isArray(extra.customManifest?.controls) ? extra.customManifest.controls : [];
  const byId = new Map(baseControls.map((c) => [c.id, c]));
  for (const ctrl of customControls) {
    if (ctrl && ctrl.id) byId.set(ctrl.id, { ...byId.get(ctrl.id), ...ctrl });
  }
  const controls = Array.from(byId.values());
  const presentCats = new Set(controls.map((c) => c.category));
  for (const reqCat of TWEAK_CATEGORIES) {
    if (!presentCats.has(reqCat)) {
      const fallback = baseControls.find((c) => c.category === reqCat);
      if (fallback) controls.push(fallback);
    }
  }
  return {
    version: '2.0.0',
    designSystemId: designSystem?.id || 'custom',
    categories: [...TWEAK_CATEGORIES],
    controls,
  };
}

/**
 * 注入沙盒 iframe 双向桥接脚本：
 * 1. 响应 zw-design:set-pin-mode，在画布内悬停高亮任意元素，点击后回传 data-zw-id / selector / boundingBox；
 * 2. 响应 zw-design:apply-tweaks，零 Token 实时更新 :root CSS 变量与明暗模式；
 * 3. 响应 zw-design:highlight-element，短暂高亮指定元素。
 */
function buildBridgeScript() {
  return `<script data-zw-bridge="1">
(function () {
  var pinMode = false;
  var hoverEl = null;
  var overlay = document.createElement('div');
  overlay.id = '__zw_pin_overlay';
  overlay.style.cssText = 'position:fixed;pointer-events:none;z-index:99999;border:2px solid var(--zw-ds-accent);border-radius:6px;display:none;transition:all 80ms ease;box-sizing:border-box;';
  var pinLayer = document.createElement('div');
  pinLayer.id = '__zw_pin_badges_layer';
  pinLayer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:99998;';
  document.addEventListener('DOMContentLoaded', function () {
    document.body.appendChild(overlay);
    document.body.appendChild(pinLayer);
  });
  if (document.body) {
    document.body.appendChild(overlay);
    document.body.appendChild(pinLayer);
  }

  function buildSelector(el) {
    if (!el || el === document.body) return 'body';
    var zwId = el.getAttribute && el.getAttribute('data-zw-id');
    if (zwId) return '[data-zw-id="' + zwId + '"]';
    if (el.id) return '#' + el.id;
    var tag = (el.tagName || 'div').toLowerCase();
    var cls = (el.className && typeof el.className === 'string')
      ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2).join('.')
      : '';
    return cls ? tag + '.' + cls : tag;
  }

  function findTarget(node) {
    var cur = node;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (cur.id === '__zw_pin_overlay') return null;
      if (cur.getAttribute && cur.getAttribute('data-zw-id')) return cur;
      cur = cur.parentElement;
    }
    if (node && node !== document.body && node !== document.documentElement && node.id !== '__zw_pin_overlay') {
      return node;
    }
    return null;
  }

  function showOverlay(el) {
    if (!el) { overlay.style.display = 'none'; return; }
    var r = el.getBoundingClientRect();
    overlay.style.left = Math.max(0, r.left - 2) + 'px';
    overlay.style.top = Math.max(0, r.top - 2) + 'px';
    overlay.style.width = Math.max(8, r.width + 4) + 'px';
    overlay.style.height = Math.max(8, r.height + 4) + 'px';
    overlay.style.display = 'block';
  }

  document.addEventListener('mousemove', function (e) {
    if (!pinMode) return;
    var target = findTarget(e.target);
    hoverEl = target;
    showOverlay(target);
  }, true);

  document.addEventListener('mouseleave', function () {
    if (!pinMode) return;
    overlay.style.display = 'none';
  }, true);

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      window.parent.postMessage({ type: 'zw-design:escape' }, '*');
    }
  });

  document.addEventListener('click', function (e) {
    if (!pinMode) return;
    var target = findTarget(e.target);
    if (!target) return;
    e.preventDefault();
    e.stopPropagation();
    var r = target.getBoundingClientRect();
    var vw = Math.max(1, window.innerWidth || 1);
    var vh = Math.max(1, window.innerHeight || 1);
    window.parent.postMessage({
      type: 'zw-design:element-picked',
      dataZwId: target.getAttribute('data-zw-id') || '',
      selector: buildSelector(target),
      tagName: (target.tagName || 'div').toLowerCase(),
      textPreview: (target.innerText || target.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 80),
      rect: {
        x: r.left,
        y: r.top,
        width: r.width,
        height: r.height,
        xPct: Number(((r.left + r.width / 2) / vw * 100).toFixed(2)),
        yPct: Number(((r.top + r.height / 2) / vh * 100).toFixed(2))
      }
    }, '*');
  }, true);

  window.addEventListener('message', function (event) {
    var data = event && event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'zw-design:set-pin-mode') {
      pinMode = Boolean(data.enabled);
      document.body.style.cursor = pinMode ? 'crosshair' : '';
      if (!pinMode) overlay.style.display = 'none';
      return;
    }
    if (data.type === '${BRIDGE_MESSAGE_TYPES.APPLY_TWEAKS}') {
      var vars = data.vars || {};
      var root = document.documentElement;
      Object.keys(vars).forEach(function (k) {
        if (k.indexOf('--') === 0) {
          root.style.setProperty(k, String(vars[k]));
          if (k === '--zw-ds-duration-base') root.style.setProperty('--zw-ds-dur-base', String(vars[k]));
          if (k === '--zw-ds-motion-scale' && window.__timelines && window.__timelines.main && typeof window.__timelines.main.timeScale === 'function') {
            window.__timelines.main.timeScale(Number(vars[k]) || 1);
          }
        }
      });
      if (data.motionScale !== undefined) {
        var ms = Number(data.motionScale) || 1;
        root.style.setProperty('--zw-ds-motion-scale', String(ms));
        if (window.__timelines && window.__timelines.main && typeof window.__timelines.main.timeScale === 'function') {
          window.__timelines.main.timeScale(ms);
        }
      }
      if (data.copy && typeof data.copy === 'object') {
        var copyItems = Array.isArray(data.copy)
          ? data.copy
          : Object.keys(data.copy).map(function (key) { return { dataZwId: key, value: data.copy[key] }; });
        copyItems.forEach(function (slot) {
          if (!slot || slot.value === undefined) return;
          var cSel = slot.selector || (slot.dataZwId ? '[data-zw-id="' + slot.dataZwId + '"]' : '');
          if (!cSel) return;
          try {
            var cEl = document.querySelector(cSel);
            if (cEl) cEl.textContent = String(slot.value);
          } catch (_err) {}
        });
      }
      if (data.surfaceMode) {
        root.setAttribute('data-zw-surface', String(data.surfaceMode));
      }
      return;
    }
    if (data.type === '${BRIDGE_MESSAGE_TYPES.APPLY_DOM_PATCH}') {
      var t0 = (window.performance && window.performance.now) ? window.performance.now() : Date.now();
      var patchList = Array.isArray(data.patches) ? data.patches : [data];
      var patchedOk = false;
      var appliedCount = 0;
      try {
        for (var pi = 0; pi < patchList.length; pi++) {
          var item = patchList[pi];
          if (!item || typeof item !== 'object') continue;
          if (item.vars && typeof item.vars === 'object') {
            Object.keys(item.vars).forEach(function (vk) {
              if (vk.indexOf('--') === 0) document.documentElement.style.setProperty(vk, String(item.vars[vk]));
            });
            patchedOk = true;
          }
          var pSel = item.selector || (item.dataZwId ? '[data-zw-id="' + item.dataZwId + '"]' : '');
          var pEl = pSel ? document.querySelector(pSel) : null;
          if (pEl) {
            if (item.textContent !== undefined && item.textContent !== null) pEl.textContent = String(item.textContent);
            else if (item.textPatch) pEl.textContent = String(item.textPatch);
            if (item.innerHTML !== undefined && item.innerHTML !== null) pEl.innerHTML = String(item.innerHTML);
            var pStyle = item.style || item.stylePatch;
            if (pStyle && typeof pStyle === 'object') {
              Object.keys(pStyle).forEach(function (sk) {
                var cssKey = sk.replace(/[A-Z]/g, function (m) { return '-' + m.toLowerCase(); });
                pEl.style.setProperty(cssKey, String(pStyle[sk]).replace(/\\s*!important\\s*$/i, ''));
              });
            }
            if (Array.isArray(item.appliedCss)) {
              for (var ci = 0; ci < item.appliedCss.length; ci++) {
                var decl = String(item.appliedCss[ci] || '');
                var colIdx = decl.indexOf(':');
                if (colIdx > 0) {
                  var dk = decl.slice(0, colIdx).trim();
                  var dv = decl.slice(colIdx + 1).replace(/\\s*!important\\s*$/i, '').trim();
                  if (dk && dv) pEl.style.setProperty(dk, dv);
                }
              }
            }
            patchedOk = true;
            appliedCount++;
          }
        }
      } catch (_err) {}
      var t1 = (window.performance && window.performance.now) ? window.performance.now() : Date.now();
      window.parent.postMessage({
        type: '${BRIDGE_MESSAGE_TYPES.DOM_PATCH_ACK}',
        id: data.id || '',
        selector: pSel,
        dataZwId: data.dataZwId || '',
        ok: patchedOk,
        durationMs: Number((t1 - t0).toFixed(2))
      }, '*');
      return;
    }
    if (data.type === '${BRIDGE_MESSAGE_TYPES.SYNC_PINS}') {
      pinLayer.innerHTML = '';
      var pinsList = Array.isArray(data.pins) ? data.pins : [];
      pinsList.forEach(function (pin, idx) {
        if (!pin || pin.resolved) return;
        var badge = document.createElement('button');
        badge.type = 'button';
        badge.textContent = String(idx + 1);
        badge.title = String(pin.comment || pin.label || pin.instruction || ('批注 #' + (idx + 1)));
        badge.style.cssText = 'position:absolute;pointer-events:auto;width:22px;height:22px;border-radius:999px;border:2px solid #fff;background:var(--zw-ds-accent,#D9774F);color:#fff;font-size:11px;font-weight:700;cursor:pointer;transform:translate(-50%,-50%);box-shadow:0 2px 8px rgba(0,0,0,0.22);display:flex;align-items:center;justify-content:center;padding:0;';
        badge.style.left = (Number(pin.xPct) || 50) + '%';
        badge.style.top = (Number(pin.yPct) || 50) + '%';
        badge.addEventListener('click', function () {
          window.parent.postMessage({
            type: '${BRIDGE_MESSAGE_TYPES.HIGHLIGHT_ELEMENT}',
            dataZwId: pin.dataZwId || '',
            selector: pin.selector || ''
          }, '*');
        });
        pinLayer.appendChild(badge);
      });
      return;
    }
    if (data.type === 'zw-design:highlight-element') {
      var sel = data.selector || (data.dataZwId ? '[data-zw-id="' + data.dataZwId + '"]' : '');
      if (!sel) return;
      try {
        var el = document.querySelector(sel);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          showOverlay(el);
          setTimeout(function () { if (!pinMode) overlay.style.display = 'none'; }, 1400);
        }
      } catch (_err) {}
    }
  });
})();
</script>`;
}

const {
  evaluateDesignArtifact,
  applyAutoFixes,
} = require('./design/review-auditor.cjs');
const {
  extractDocumentStructureFromHtml,
  buildRealPptxBuffer,
  buildPrintSpecHtml,
  buildReactTailwindZip,
  buildVue3Zip,
} = require('./design/exporters.cjs');
const {
  listShowcaseReplays,
  getShowcaseReplayById,
} = require('./design/showcase-replay.cjs');

/**
 * 基于中文自然语言指令解析局部样式或文本补丁（零密钥离线兜底）。
 */
function parseInstructionToPatch(instruction = '') {
  const text = String(instruction || '').trim();
  const cssProps = [];
  let newText = '';

  // 文案替换：识别“改为/改成/换成”后紧跟的引号内容或短句
  const quotedMatch = text.match(/(?:改为|改成|换成|替换为)\s*[“"'「]([^”"'」]+)[”"'」]/);
  if (quotedMatch) {
    newText = quotedMatch[1].trim();
  }

  // 字号
  const pxMatch = text.match(/字号[^\d]{0,4}(\d{2,3})\s*(?:px)?/i);
  if (pxMatch) cssProps.push(`font-size: ${pxMatch[1]}px !important`);
  else if (/放大|字大|更大|加大/.test(text)) cssProps.push('font-size: 1.25em !important');
  else if (/缩小|字小|更小|减小/.test(text)) cssProps.push('font-size: 0.88em !important');

  // 字重
  if (/加粗|粗体|更醒目/.test(text)) cssProps.push('font-weight: 700 !important');
  if (/变细|常规字重|取消加粗/.test(text)) cssProps.push('font-weight: 400 !important');

  // 对齐
  if (/居中/.test(text)) cssProps.push('text-align: center !important');
  if (/左对齐/.test(text)) cssProps.push('text-align: left !important');
  if (/右对齐/.test(text)) cssProps.push('text-align: right !important');

  // 显式色值或语义色
  const hexMatch = text.match(/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b/);
  if (hexMatch) {
    if (/背景|底色/.test(text)) cssProps.push(`background-color: ${hexMatch[0]} !important`);
    else if (/边框|描边/.test(text)) cssProps.push(`border-color: ${hexMatch[0]} !important`);
    else cssProps.push(`color: ${hexMatch[0]} !important`);
  } else if (/强调色|主色/.test(text)) {
    if (/背景|底色/.test(text)) {
      cssProps.push('background-color: var(--zw-ds-accent) !important');
      cssProps.push('color: var(--zw-ds-on-primary) !important');
    } else {
      cssProps.push('color: var(--zw-ds-accent) !important');
    }
  } else if (/品牌色/.test(text)) {
    if (/背景|底色/.test(text)) {
      cssProps.push('background-color: var(--zw-ds-primary) !important');
      cssProps.push('color: var(--zw-ds-on-primary) !important');
    } else {
      cssProps.push('color: var(--zw-ds-primary) !important');
    }
  }

  // 圆角 / 留白 / 隐藏
  const radiusMatch = text.match(/圆角[^\d]{0,4}(\d{1,3})\s*(?:px)?/i);
  if (radiusMatch) cssProps.push(`border-radius: ${radiusMatch[1]}px !important`);
  if (/更宽松|增加留白|加大内边距/.test(text)) cssProps.push('padding: 28px !important');
  if (/更紧凑|减小内边距/.test(text)) cssProps.push('padding: 12px !important');
  if (/隐藏|去掉|移除/.test(text)) cssProps.push('display: none !important');

  // 若只写了很明确的指令但未命中规则，添加可见强调标注作为回退，确保用户能感知批注已生效
  if (cssProps.length === 0 && !newText && /突出|强调|醒目|高亮/.test(text)) {
    cssProps.push('border-left: 3px solid var(--zw-ds-accent) !important');
    cssProps.push('padding-left: 12px !important');
  }

  return { cssProps, newText };
}

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function applySurgicalPatchToHtml(html, { dataZwId = '', selector = '', instruction = '', stylePatch = null, textPatch = '' }) {
  let nextHtml = String(html || '');
  // Strangler Fig 升级路径：若目标 HTML 是带 data-zw-node 锚点的结构化场景图产物，优先走 AST 级 Visual-to-Code Round-Trip Sync
  if (dataZwId && nextHtml.includes(`data-zw-node="${dataZwId}"`)) {
    const parsedScene = parseCodeToScene(nextHtml);
    if (parsedScene.ok && parsedScene.scene) {
      const cmdRes = applyDesignCommand(parsedScene.scene, {
        nodeId: dataZwId,
        instruction,
        stylePatch,
        text: typeof textPatch === 'string' && textPatch.trim() ? textPatch.trim() : undefined,
      });
      if (cmdRes.ok && cmdRes.scene) {
        const recompiled = compileSceneToCode(cmdRes.scene, { dtcgTokens: cmdRes.scene.dtcgTokens });
        return {
          html: recompiled,
          targetSelector: `[data-zw-node="${dataZwId}"]`,
          textReplaced: Boolean(typeof textPatch === 'string' && textPatch.trim()),
          stylePatched: true,
          appliedCss: Object.entries(cmdRes.appliedPatch?.style || {}).map(([k, v]) => `${k}: ${v}`),
          appliedText: typeof textPatch === 'string' ? textPatch.trim() : '',
          preservedPct: 100,
          roundTripAst: true,
        };
      }
    }
  }
  const targetSelector = dataZwId ? `[data-zw-id="${dataZwId}"]` : selector;
  if (!targetSelector) {
    throw new Error('缺少目标元素 selector 或 dataZwId');
  }

  const parsed = parseInstructionToPatch(instruction);
  const effectiveText = typeof textPatch === 'string' && textPatch.trim() ? textPatch.trim() : parsed.newText;
  const cssList = [...parsed.cssProps];
  if (stylePatch && typeof stylePatch === 'object') {
    for (const [k, v] of Object.entries(stylePatch)) {
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        cssList.push(`${k}: ${String(v).trim()} !important`);
      }
    }
  }

  let textReplaced = false;
  if (effectiveText) {
    if (dataZwId) {
      const safeIdPat = escapeRegExp(dataZwId);
      const re = new RegExp(`(<([a-zA-Z0-9-]+)[^>]*\\bdata-zw-id=["']${safeIdPat}["'][^>]*>)([\\s\\S]*?)(<\\/\\2>)`, 'i');
      if (re.test(nextHtml)) {
        nextHtml = nextHtml.replace(re, `$1${escapeHtml(effectiveText)}$4`);
        textReplaced = true;
      }
    } else if (selector) {
      const trimmedSel = String(selector).trim();
      const idMatch = trimmedSel.match(/^#([a-zA-Z0-9_-]+)$/);
      const tagClassMatch = trimmedSel.match(/^([a-zA-Z0-9-]+)\.([a-zA-Z0-9_-]+)$/);
      const tagOnlyMatch = trimmedSel.match(/^(h1|h2|h3|p|button|a|span|title)$/i);
      if (idMatch) {
        const re = new RegExp(`(<([a-zA-Z0-9-]+)[^>]*\\bid=["']${escapeRegExp(idMatch[1])}["'][^>]*>)([\\s\\S]*?)(<\\/\\2>)`, 'i');
        if (re.test(nextHtml)) {
          nextHtml = nextHtml.replace(re, `$1${escapeHtml(effectiveText)}$4`);
          textReplaced = true;
        }
      } else if (tagClassMatch) {
        const re = new RegExp(`(<${escapeRegExp(tagClassMatch[1])}[^>]*\\bclass=["'][^"']*\\b${escapeRegExp(tagClassMatch[2])}\\b[^"']*["'][^>]*>)([\\s\\S]*?)(<\\/${escapeRegExp(tagClassMatch[1])}>)`, 'i');
        if (re.test(nextHtml)) {
          nextHtml = nextHtml.replace(re, `$1${escapeHtml(effectiveText)}$3`);
          textReplaced = true;
        }
      } else if (tagOnlyMatch) {
        const tg = escapeRegExp(tagOnlyMatch[1]);
        const re = new RegExp(`(<${tg}\\b[^>]*>)([\\s\\S]*?)(<\\/${tg}>)`, 'i');
        if (re.test(nextHtml)) {
          nextHtml = nextHtml.replace(re, `$1${escapeHtml(effectiveText)}$3`);
          textReplaced = true;
        }
      }
    }
  }

  let stylePatched = false;
  if (cssList.length > 0) {
    const rule = `${targetSelector} { ${cssList.join('; ')}; }`;
    const marker = '/* __ZW_SURGICAL_PATCHES__ */';
    if (nextHtml.includes(marker)) {
      nextHtml = nextHtml.replace(marker, `${rule}\n${marker}`);
    } else if (nextHtml.includes('</style>')) {
      nextHtml = nextHtml.replace('</style>', `${rule}\n</style>`);
    } else if (nextHtml.includes('</head>')) {
      nextHtml = nextHtml.replace('</head>', `<style>${rule}</style>\n</head>`);
    }
    stylePatched = true;
  }

  const normalizedStylePatch = {
    ...cssDeclarationsToStylePatch(cssList),
    ...(stylePatch && typeof stylePatch === 'object' ? stylePatch : {}),
  };
  const origLines = String(html || '').split('\n').length;
  const changedUnits = (textReplaced ? 1 : 0) + (stylePatched ? 1 : 0);
  const preservedPct = Math.max(92, Math.min(100, Number((100 - (changedUnits / Math.max(10, origLines)) * 100).toFixed(1))));

  return {
    html: nextHtml,
    targetSelector,
    textReplaced,
    stylePatched,
    stylePatch: Object.keys(normalizedStylePatch).length > 0 ? normalizedStylePatch : null,
    appliedCss: cssList,
    appliedText: textReplaced ? effectiveText : '',
    preservedPct,
  };
}

function updateRootCssVar(html, varName, value) {
  let out = String(html || '');
  const re = new RegExp(`(${escapeRegExp(varName)}\\s*:\\s*)([^;}{]+)(;)`, 'i');
  if (re.test(out)) {
    return out.replace(re, `$1${value}$3`);
  }
  const rootMatch = out.match(/(:root\s*\{)/i);
  if (rootMatch) {
    return out.replace(rootMatch[1], `${rootMatch[1]}\n  ${varName}: ${value};`);
  }
  return out;
}


function createDesignStudioService(options = {}) {
  const baseDir = path.resolve(options.baseDir || path.join(process.cwd(), 'outputs', 'design-studio'));
  const systemsDir = path.join(baseDir, 'systems');
  const artifactsDir = path.join(baseDir, 'artifacts');
  const exportsDir = path.join(baseDir, 'exports');
  const conversationPath = path.join(baseDir, 'conversation.json');
  const getLlmConfig = typeof options.getLlmConfig === 'function' ? options.getLlmConfig : null;
  const onStreamEvent = typeof options.onStreamEvent === 'function' ? options.onStreamEvent : null;
  let lazySkillRegistry = options.skillRegistry || null;
  const getSkillRegistry = () => {
    if (!lazySkillRegistry) {
      lazySkillRegistry = createSkillRegistry({
        skillsDir: path.resolve(__dirname, '../../skills'),
        userSkillsDir: path.join(baseDir, 'skills'),
        configPath: path.join(baseDir, 'skills-registry.json'),
      });
    }
    return lazySkillRegistry;
  };

  const emitStream = (ev) => {
    if (!onStreamEvent) return;
    try {
      onStreamEvent({ timestamp: Date.now(), ...ev });
    } catch {}
  };

  const resolveLlmConfigSafe = async (modelOverride = null) => {
    if (!getLlmConfig) return null;
    try {
      const cfg = await getLlmConfig(modelOverride || undefined);
      return isUsableLlmConfig(cfg) ? cfg : null;
    } catch {
      return null;
    }
  };

  const ensureWorkspace = () => {
    ensureDir(systemsDir);
    ensureDir(artifactsDir);
    ensureDir(exportsDir);
  };

  const getCustomSystems = () => {
    ensureWorkspace();
    const out = [];
    for (const ent of fs.readdirSync(systemsDir, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
      const item = readJsonSafe(path.join(systemsDir, ent.name));
      if (item && item.id) out.push(item);
    }
    return out;
  };

  const findSystemById = (id) => {
    const presets = loadBuiltinPresets();
    const customs = getCustomSystems();
    const all = [...customs, ...presets];
    return all.find((s) => s.id === id) || presets[0] || null;
  };

  const matchSystemByBrief = (briefText = '') => {
    const presets = loadBuiltinPresets();
    const customs = getCustomSystems();
    const all = [...customs, ...presets];
    const q = String(briefText || '').toLowerCase();
    if (!q) return presets[0] || null;
    const rules = [
      [/apple|苹果|极简硬件|旗舰手机/, /apple/],
      [/linear|暗夜|极客|研发工具|代码/, /linear/],
      [/stripe|支付|清算|计费|saas 定价|定价/, /stripe/],
      [/notion|暖纸|知识|协作|笔记/, /notion/],
      [/vercel|单色|瑞士|开发者/, /vercel/],
      [/airbnb|民宿|旅行|温暖生活/, /airbnb/],
      [/美妆|奢华|香氛|高定|luxury/, /luxury/],
      [/咖啡|烘焙|手冲|coffee/, /coffee/],
      [/医疗|健康|生物|health|诊所/, /health/],
      [/ai|大模型|路演|独角兽|deck|pitch/, /ai-startup/],
      [/茶|东方|瓷|国风|文旅|oriental/, /oriental/],
      [/金融|投研|银行|fintech/, /fintech/],
      [/硬件|工业|数码|电子/, /hardware/],
      [/看板|中台|数据|dashboard|b2b/, /saas-data/],
      [/电商|大促|转化|promo/, /ecommerce/],
    ];
    for (const [kwRe, idRe] of rules) {
      if (kwRe.test(q)) {
        const hit = all.find((s) => idRe.test(`${s.id} ${s.name} ${s.category || ''}`.toLowerCase()));
        if (hit) return hit;
      }
    }
    return presets[0] || null;
  };

  const listSystems = async () => {
    const presets = loadBuiltinPresets().map((p) => ({
      ...p,
      builtin: true,
      swatches: buildSystemSwatches(p),
      contrast: validateTokenContrast(p.tokens),
    }));
    const customs = getCustomSystems().map((c) => ({
      ...c,
      builtin: false,
      swatches: buildSystemSwatches(c),
      contrast: validateTokenContrast(c.tokens),
    }));
    return {
      ok: true,
      systems: [...presets, ...customs],
      templates: ALL_TEMPLATES,
      firstClassKinds: FIRST_CLASS_ARTIFACT_KINDS,
    };
  };

  const importDesignMarkdown = async (payload = {}) => {
    ensureWorkspace();
    let rawMarkdown = String(payload.markdown || '').trim();
    const sourceUrl = String(payload.sourceUrl || '').trim();
    const fileName = String(payload.fileName || '').trim();

    if (!rawMarkdown && sourceUrl) {
      const guard = loadNetGuardSafe();
      if (guard && typeof guard.assertSafeUrlAsync === 'function') {
        await guard.assertSafeUrlAsync(sourceUrl);
      } else {
        let parsedUrl;
        try {
          parsedUrl = new URL(sourceUrl);
        } catch {
          return { ok: false, error: '无效的 DESIGN.md 网址格式' };
        }
        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
          return { ok: false, error: '仅支持 http/https 协议的 DESIGN.md 链接' };
        }
      }
      const fetchFn = options.fetchImpl || globalThis.fetch;
      if (typeof fetchFn !== 'function') {
        return { ok: false, error: '当前运行环境不支持网络拉取 DESIGN.md' };
      }
      const resp = await fetchFn(sourceUrl, {
        method: 'GET',
        headers: { Accept: 'text/markdown,text/plain,*/*' },
        signal: AbortSignal.timeout ? AbortSignal.timeout(12000) : undefined,
      });
      if (!resp.ok) {
        return { ok: false, error: `拉取 DESIGN.md 失败（HTTP ${resp.status}）` };
      }
      rawMarkdown = (await resp.text()).slice(0, 512 * 1024);
    }

    if (!rawMarkdown) {
      return { ok: false, error: '请粘贴 DESIGN.md 内容、选择文件或输入有效网址' };
    }

    const parsed = parseDesignMarkdown(rawMarkdown);
    const preferredName = String(payload.name || '').trim()
      || (parsed.name && parsed.name !== '导入设计系统' ? parsed.name : '')
      || (fileName ? path.basename(fileName, path.extname(fileName)) : '')
      || '自定义品牌设计系统';
    const sysId = safeId(payload.id || parsed.id || preferredName, `custom-${Date.now().toString(36)}`);
    const tokens = normalizeTokens(parsed.tokens || {});
    const contrast = validateTokenContrast(tokens);
    const sysRecord = {
      id: sysId,
      name: preferredName,
      englishName: parsed.id || sysId,
      category: parsed.category || '外部导入',
      brandTone: parsed.brandTone || '自 DESIGN.md 导入',
      description: parsed.description || `从 ${fileName || sourceUrl || '粘贴文本'} 导入`,
      rules: Array.isArray(parsed.rules) ? parsed.rules : [],
      tokens,
      paletteOptions: [
        { id: 'imported-main', label: '导入主色', primary: tokens.colors.primary, accent: tokens.colors.accent },
      ],
      swatches: buildSystemSwatches({ tokens }),
      sourceUrl: sourceUrl || '',
      fileName: fileName || '',
      parsedSummary: parsed.parsedSummary || {},
      savedAt: new Date().toISOString(),
      builtin: false,
    };
    const designMd = serializeDesignMarkdown(sysRecord);
    writeJsonAtomic(path.join(systemsDir, `${sysId}.json`), sysRecord);
    fs.writeFileSync(path.join(systemsDir, `${sysId}.DESIGN.md`), designMd, 'utf8');

    return {
      ok: true,
      system: { ...sysRecord, contrast },
      contrast,
      parsedSummary: parsed.parsedSummary || {},
      designMd,
    };
  };

  const exportDesignMarkdown = async (payload = {}) => {
    ensureWorkspace();
    const targetId = payload.designSystemId || payload.id || '';
    const sys = findSystemById(targetId);
    if (!sys) {
      return { ok: false, error: '未找到指定设计系统' };
    }
    const markdown = serializeDesignMarkdown(sys);
    return {
      ok: true,
      id: sys.id,
      name: sys.name,
      markdown,
    };
  };

  const handleExtractTokens = async (payload = {}) => {
    ensureWorkspace();
    const report = await extractTokens(payload, { fetchImpl: options.fetchImpl });
    if (payload.saveSystem !== false && report.designSystem) {
      const sysId = safeId(report.designSystem.id, `extracted-${Date.now().toString(36)}`);
      const sysRecord = {
        ...report.designSystem,
        id: sysId,
        savedAt: new Date().toISOString(),
        evidenceSummary: {
          evidenceCount: report.evidenceCount,
          coveragePct: report.coveragePct,
          conflictCount: report.conflicts.length,
          complianceScore: report.complianceScore,
        },
      };
      writeJsonAtomic(path.join(systemsDir, `${sysId}.json`), sysRecord);
      fs.writeFileSync(path.join(systemsDir, `${sysId}.DESIGN.md`), report.designMd, 'utf8');
      report.designSystem = sysRecord;
    }
    return report;
  };

  const getArtifactDir = (artifactId) => {
    const clean = safeId(artifactId, '');
    if (!clean) throw new Error('无效的产物 ID');
    const dir = path.resolve(artifactsDir, clean);
    if (!dir.startsWith(path.resolve(artifactsDir))) {
      throw new Error('检测到非法产物路径');
    }
    return dir;
  };

  const listArtifacts = async () => {
    ensureWorkspace();
    const list = [];
    for (const ent of fs.readdirSync(artifactsDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const meta = readJsonSafe(path.join(artifactsDir, ent.name, 'meta.json'));
      if (meta && meta.id) {
        list.push({
          id: meta.id,
          title: meta.title,
          kind: normalizeArtifactKind(meta.kind || meta.templateId),
          templateId: meta.templateId,
          designSystemId: meta.designSystemId,
          designSystemName: meta.designSystemName,
          updatedAt: meta.updatedAt,
          createdAt: meta.createdAt,
          refreshedAt: meta.refreshedAt || null,
          pinCount: Array.isArray(meta.pins) ? meta.pins.length : 0,
          reviewScore: meta.latestReview?.totalScore ?? null,
          reviewGrade: meta.latestReview?.grade || '',
        });
      }
    }
    list.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return { ok: true, artifacts: list };
  };

  const getArtifact = async ({ artifactId } = {}) => {
    const dir = getArtifactDir(artifactId);
    const meta = readJsonSafe(path.join(dir, 'meta.json'));
    if (!meta) return { ok: false, error: `未找到产物：${artifactId}` };
    const htmlPath = path.join(dir, 'index.html');
    const mdPath = path.join(dir, 'DESIGN.md');
    const tokensPath = path.join(dir, 'tokens.json');
    const manifestPath = path.join(dir, 'tweaks.manifest.json');
    const tweaksStatePath = path.join(dir, 'tweaks.state.json');
    const pinsPath = path.join(dir, 'pins.json');
    const tokensObj = readJsonSafe(tokensPath, {});
    const tweaksState = readJsonSafe(tweaksStatePath, { currentVars: {}, surfaceMode: 'system', copy: {} });
    const persistedPins = readJsonSafe(pinsPath, null);
    const pins = Array.isArray(persistedPins) ? persistedPins : (Array.isArray(meta.pins) ? meta.pins : []);
    return {
      ok: true,
      artifact: {
        ...meta,
        pins,
        kind: normalizeArtifactKind(meta.kind || meta.templateId),
        dir,
        htmlPath,
        html: fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, 'utf8') : '',
        designMd: fs.existsSync(mdPath) ? fs.readFileSync(mdPath, 'utf8') : '',
        tokens: tokensObj,
        tweaksManifest: readJsonSafe(manifestPath, { controls: [] }),
        tweaks: {
          currentVars: tweaksState?.currentVars && typeof tweaksState.currentVars === 'object' ? tweaksState.currentVars : {},
          surfaceMode: tweaksState?.surfaceMode || 'system',
          copy: tweaksState?.copy && typeof tweaksState.copy === 'object' ? tweaksState.copy : {},
        },
        revisionState: getRevisionState(dir),
        subtitleStyle: tokensToSubtitleStyle(tokensObj),
      },
    };
  };

  const createArtifact = async (payload = {}) => {
    ensureWorkspace();
    const rawTpl = payload.templateId || payload.kind || 'prototype';
    const templateId = ALL_TEMPLATES.some((t) => t.id === rawTpl) ? rawTpl : 'prototype';
    const kind = normalizeArtifactKind(payload.kind || templateId);
    const tplLabel = (ALL_TEMPLATES.find((t) => t.id === templateId) || ALL_TEMPLATES[0]).label;
    const brief = String(payload.brief || payload.prompt || '').trim();
    const explicitSysId = String(payload.designSystemId || '').trim();
    const system = payload.designSystem
      ? payload.designSystem
      : ((explicitSysId ? findSystemById(explicitSysId) : matchSystemByBrief(brief))
        || { id: 'default', name: '默认设计系统', tokens: normalizeTokens({}) });
    const title = deriveSafeTitle(payload.title, brief, tplLabel);
    const durationSec = Math.max(1, Math.min(120, Number(payload.durationSec) || 4));
    const fps = Math.max(12, Math.min(60, Number(payload.fps) || 60));
    const requestId = String(payload.requestId || `ds-${crypto.randomBytes(4).toString('hex')}`);
    const id = safeId(payload.id || `${templateId}-${crypto.randomBytes(3).toString('hex')}`, `art-${Date.now().toString(36)}`);
    const dir = getArtifactDir(id);

    const tokens = normalizeTokens(system.tokens || {});
    const designMd = payload.designMd
      ? String(payload.designMd)
      : serializeDesignMarkdown({ ...system, tokens });
    const tweaksManifest = buildTweaksManifest({ ...system, tokens }, {
      title,
      brief,
      customManifest: payload.tweaksManifest,
    });

    const rawCustomHtml = payload.html || payload.templateHtml;
    let html = '';
    let usedLlm = false;
    let mode = 'llm-stream';
    let modelUsed = '';
    let urlContexts = [];
    let urlContextWarnings = [];

    if (rawCustomHtml) {
      html = String(rawCustomHtml);
      mode = 'custom-html';
    } else {
      const llmCfg = await resolveLlmConfigSafe(payload.modelOverride || null);
      const llmClient = llmCfg ? (options.llmClient || loadLlmClientSafe()) : null;
      if (!llmCfg || !llmClient || typeof llmClient.callChatCompletion !== 'function') {
        const errMsg = '尚未配置可用的大模型或官方 CLI 订阅，请前往「设置 → 模型中心」配置后再生成设计稿。';
        emitStream({
          requestId,
          artifactId: id,
          stage: 'error',
          label: errMsg,
          progress: 0,
          usedLlm: false,
          mode: 'error',
          errorCode: 'LLM_NOT_CONFIGURED',
          error: errMsg,
        });
        return {
          ok: false,
          errorCode: 'LLM_NOT_CONFIGURED',
          error: errMsg,
          requestId,
        };
      }

      // 真实提取并抓取需求中的参考网页 URL 上下文（防 SSRF + 超时限制）
      const urls = extractUrlsFromText(brief);
      if (urls.length > 0) {
        emitStream({
          requestId,
          artifactId: id,
          stage: 'planning',
          label: `正在抓取参考网页上下文（${urls.length} 个链接）…`,
          progress: 10,
          usedLlm: true,
          mode: 'llm-stream',
          model: llmCfg.model || '',
        });
        const fetched = await fetchUrlContexts(urls, options.fetchImpl);
        urlContexts = fetched.contexts;
        urlContextWarnings = fetched.warnings;
      }

      emitStream({
        requestId,
        artifactId: id,
        stage: 'planning',
        label: '正在解析创意需求并注入 DESIGN.md 品牌令牌…',
        progress: 18,
        usedLlm: true,
        mode: 'llm-stream',
        model: llmCfg.model || '',
        urlContextWarnings,
      });

      const skillReg = getSkillRegistry();
      const skillIds = Array.isArray(payload.skillIds) ? payload.skillIds : [];
      const skillSummary = skillReg && typeof skillReg.buildMultiSkillSummary === 'function'
        ? skillReg.buildMultiSkillSummary(skillIds, brief, { autoMatch: payload.autoMatchSkills !== false, limit: 3 })
        : { skills: [], promptBlock: '' };
      const builtPrompt = buildDesignSystemPrompt({
        templateId,
        title,
        brief,
        designSystem: { ...system, tokens },
        tokens,
        urlContexts,
        skillPromptBlock: skillSummary.promptBlock,
      });
      const activeAgent = payload.agentId ? getDesignAgentById(payload.agentId) : null;
      const refAttachments = Array.isArray(payload.attachments) ? payload.attachments.slice(0, 4) : [];
      const imageDataUrls = extractValidImageDataUrls(refAttachments, 4);
      const systemPrompt = activeAgent
        ? `${activeAgent.systemDirective}\n\n${builtPrompt.systemPrompt}`
        : builtPrompt.systemPrompt;
      const userPrompt = refAttachments.length > 0
        ? `${builtPrompt.userPrompt}\n\n用户附带参考图（${refAttachments.length} 张）：${refAttachments.map((a, idx) => `图${idx + 1}(${a.name || 'ref'})`).join('、')}，请呼应其构图比例与视觉调性。`
        : builtPrompt.userPrompt;
      const llmMessages = imageDataUrls.length > 0
        ? [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt, images: imageDataUrls },
        ]
        : null;

      const DESIGN_STREAM_FLUSH_MS = 40;
      let rawBuffer = '';
      let lastEmitAt = 0;
      let lastEmittedChars = 0;
      let flushTimer = null;

      const emitDesignFrame = () => {
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        if (rawBuffer.length <= lastEmittedChars) return;
        const deltaChunk = rawBuffer.slice(lastEmittedChars);
        lastEmittedChars = rawBuffer.length;
        lastEmitAt = Date.now();
        const progress = Math.min(92, 22 + Math.round((rawBuffer.length / 6000) * 68));
        emitStream({
          requestId,
          artifactId: id,
          stage: 'streaming',
          label: '正在实时绘制界面…',
          progress,
          charCount: rawBuffer.length,
          htmlDelta: deltaChunk,
          deltaChunk,
          partialSnippet: rawBuffer.slice(-600),
          previewHtml: buildStreamingPreviewHtml(rawBuffer, tokens, 'AI 正在实时绘制界面…'),
          usedLlm: true,
          mode: 'llm-stream',
          model: llmCfg.model || '',
        });
      };

      try {
        const llmRes = await llmClient.callChatCompletion(buildLlmCallParams(llmCfg, {
          systemPrompt,
          userPrompt,
          ...(llmMessages ? { messages: llmMessages } : {}),
          expectJson: false,
          preferStream: true,
          maxTokens: 8192,
          timeoutMs: 120000,
          onStreamDelta: (ev) => {
            if (!ev || ev.type !== 'text' || !ev.delta) return;
            rawBuffer += ev.delta;
            const nowMs = Date.now();
            // 首包 0ms 直推，后续按约 40ms 低延迟微合批推送，消除 400字/300ms 一卡一蹦。
            if (lastEmittedChars === 0 || (nowMs - lastEmitAt) >= DESIGN_STREAM_FLUSH_MS) {
              emitDesignFrame();
            } else if (!flushTimer) {
              flushTimer = setTimeout(emitDesignFrame, DESIGN_STREAM_FLUSH_MS);
              if (flushTimer && typeof flushTimer.unref === 'function') flushTimer.unref();
            }
          },
        }));
        emitDesignFrame();
        const finalRaw = llmRes?.content || llmRes?.cleanText || llmRes?.text || rawBuffer;
        const finalized = finalizeLlmHtml(finalRaw, { title, tokens, designSystem: system });
        if (!finalized) {
          const emptyErr = '大模型返回的设计稿 HTML 内容不完整或为空，未生成伪造模板，请检查模型配置后重试。';
          emitStream({
            requestId,
            artifactId: id,
            stage: 'error',
            label: emptyErr,
            progress: 0,
            usedLlm: false,
            mode: 'error',
            errorCode: 'LLM_GENERATION_FAILED',
            error: emptyErr,
          });
          return {
            ok: false,
            errorCode: 'LLM_GENERATION_FAILED',
            error: emptyErr,
            requestId,
            urlContextWarnings,
          };
        }
        html = finalized;
        usedLlm = true;
        mode = 'llm-stream';
        modelUsed = llmRes?.modelUsed || llmCfg.model || '';
      } catch (err) {
        const failErr = `大模型生成设计稿失败：${String(err?.message || err)}`;
        emitStream({
          requestId,
          artifactId: id,
          stage: 'error',
          label: failErr,
          progress: 0,
          usedLlm: false,
          mode: 'error',
          errorCode: 'LLM_GENERATION_FAILED',
          error: failErr,
        });
        return {
          ok: false,
          errorCode: 'LLM_GENERATION_FAILED',
          error: failErr,
          requestId,
          urlContextWarnings,
        };
      } finally {
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
      }
    }

    ensureDir(dir);
    const review = evaluateDesignArtifact({ html, tokens, rawTokens: system.tokens, designMd, brief, targetUrl: urlContexts[0]?.url || '' });
    const now = new Date().toISOString();
    const meta = {
      id,
      title,
      brief,
      kind,
      templateId,
      designSystemId: system.id || 'custom',
      designSystemName: system.name || '自定义设计系统',
      durationSec: kind === 'hyperframes' ? durationSec : undefined,
      fps: kind === 'hyperframes' ? fps : undefined,
      createdAt: now,
      updatedAt: now,
      version: 1,
      usedLlm,
      isScaffold: mode === 'offline-scaffold',
      mode,
      modelUsed,
      urlContexts,
      urlContextWarnings,
      pins: [],
      history: [{
        version: 1,
        action: 'create',
        summary: `基于「${system.name || '预设'}」创建「${title}」（${usedLlm ? 'AI 实时生成' : (mode === 'custom-html' ? '自定义源码导入' : '离线结构骨架')}）`,
        at: now,
      }],
      latestReview: review,
    };

    fs.writeFileSync(path.join(dir, 'index.html'), html, 'utf8');
    fs.writeFileSync(path.join(dir, 'DESIGN.md'), designMd, 'utf8');
    writeJsonAtomic(path.join(dir, 'tokens.json'), tokens);
    writeJsonAtomic(path.join(dir, 'tweaks.manifest.json'), tweaksManifest);
    writeJsonAtomic(path.join(dir, 'tweaks.state.json'), { currentVars: {}, surfaceMode: 'system', copy: {} });
    writeJsonAtomic(path.join(dir, 'pins.json'), []);
    writeJsonAtomic(path.join(dir, 'reviews.json'), [review]);
    writeJsonAtomic(path.join(dir, 'meta.json'), meta);
    pushArtifactRevision(dir, {
      label: `初始版本 · ${title}`,
      source: usedLlm ? 'agent-create' : mode,
      version: 1,
      html,
      tokens,
      tweaks: { currentVars: {}, surfaceMode: 'system', copy: {} },
    });

    const result = await getArtifact({ artifactId: id });
    emitStream({
      requestId,
      artifactId: id,
      stage: 'done',
      label: usedLlm ? 'AI 实时生成已完成' : (mode === 'custom-html' ? '自定义设计稿已载入' : '离线骨架已生成'),
      progress: 100,
      usedLlm,
      mode,
      model: modelUsed,
      urlContextWarnings,
      artifact: result.artifact,
    });
    return { ...result, requestId, usedLlm, mode, urlContexts, urlContextWarnings };
  };

  const patchElement = async (payload = {}) => {
    const dir = getArtifactDir(payload.artifactId);
    const meta = readJsonSafe(path.join(dir, 'meta.json'));
    if (!meta) return { ok: false, error: '未找到目标产物' };

    const htmlPath = path.join(dir, 'index.html');
    const currentHtml = fs.readFileSync(htmlPath, 'utf8');
    const histDir = ensureDir(path.join(dir, 'history'));
    fs.writeFileSync(path.join(histDir, `v${meta.version}.html`), currentHtml, 'utf8');

    let effectiveStylePatch = payload.stylePatch || null;
    let effectiveTextPatch = payload.textPatch || '';
    let patchSource = 'direct-patch';

    if (
      payload.offlineOnly !== true
      && !payload.stylePatch
      && !payload.textPatch
      && String(payload.instruction || '').trim()
    ) {
      const llmCfg = await resolveLlmConfigSafe(payload.modelOverride || null);
      const llmClient = llmCfg ? (options.llmClient || loadLlmClientSafe()) : null;
      if (llmCfg && llmClient && typeof llmClient.callChatCompletion === 'function') {
        try {
          const targetDesc = payload.dataZwId || payload.selector || '页面主区域';
          const llmRes = await llmClient.callChatCompletion(buildLlmCallParams(llmCfg, {
            systemPrompt: '你是精准 DOM 局部补丁引擎。只输出合法 JSON：{"textPatch":"新的纯文本(不改则留空)","stylePatch":{"css属性名":"属性值"}}。严禁输出 script、外链 URL 或多余文字。',
            userPrompt: `目标元素：${targetDesc}\n当前元素文本预览：${payload.pin?.textPreview || ''}\n用户修改要求：${payload.instruction}`,
            expectJson: true,
            preferStream: false,
            maxTokens: 512,
            timeoutMs: 25000,
          }));
          const rawJson = String(llmRes?.cleanText || llmRes?.content || llmRes?.text || '').trim();
          const mJson = rawJson.match(/\{[\s\S]*\}/);
          if (mJson) {
            const parsedPatch = JSON.parse(mJson[0]);
            if (parsedPatch && typeof parsedPatch === 'object') {
              if (typeof parsedPatch.textPatch === 'string' && parsedPatch.textPatch.trim() && parsedPatch.textPatch.length <= 240) {
                effectiveTextPatch = parsedPatch.textPatch.trim();
              }
              if (parsedPatch.stylePatch && typeof parsedPatch.stylePatch === 'object') {
                const safeStyles = {};
                for (const [k, v] of Object.entries(parsedPatch.stylePatch)) {
                  if (/^[a-zA-Z-]+$/.test(k) && typeof v === 'string' && !/url\s*\(|expression|javascript:/i.test(v)) {
                    safeStyles[k] = v.trim();
                  }
                }
                if (Object.keys(safeStyles).length > 0) effectiveStylePatch = safeStyles;
              }
              patchSource = 'llm-surgical';
            }
          }
        } catch (err) {
          if (payload.requireLlm === true) {
            return { ok: false, errorCode: 'LLM_PATCH_FAILED', error: `AI 定点改稿失败：${String(err?.message || err)}` };
          }
          patchSource = 'local-rule';
        }
      } else {
        const localCheck = parseInstructionToPatch(payload.instruction || '');
        if (!localCheck.newText && localCheck.cssProps.length === 0) {
          return {
            ok: false,
            errorCode: 'LLM_NOT_CONFIGURED',
            error: '当前未配置可用大模型，无法理解复杂自然语言精修指令，请先在「设置 → 模型中心」配置模型。',
          };
        }
        patchSource = 'local-rule';
      }
    }

    const patchResult = applySurgicalPatchToHtml(currentHtml, {
      dataZwId: payload.dataZwId || '',
      selector: payload.selector || '',
      instruction: payload.instruction || '',
      stylePatch: effectiveStylePatch,
      textPatch: effectiveTextPatch,
    });

    const now = new Date().toISOString();
    const pinRecord = {
      id: `pin-${crypto.randomBytes(3).toString('hex')}`,
      dataZwId: payload.dataZwId || '',
      selector: patchResult.targetSelector,
      instruction: String(payload.instruction || '').trim(),
      xPct: payload.pin?.xPct ?? 50,
      yPct: payload.pin?.yPct ?? 50,
      textPreview: payload.pin?.textPreview || '',
      status: 'applied',
      patchSource,
      preservedPct: patchResult.preservedPct,
      stylePatch: patchResult.stylePatch,
      appliedCss: patchResult.appliedCss,
      appliedText: patchResult.appliedText,
      createdAt: now,
    };

    const tokens = readJsonSafe(path.join(dir, 'tokens.json'), {});
    const designMd = fs.existsSync(path.join(dir, 'DESIGN.md')) ? fs.readFileSync(path.join(dir, 'DESIGN.md'), 'utf8') : '';
    const nextReview = evaluateDesignArtifact({ html: patchResult.html, tokens, designMd, brief: meta.brief });
    const existingPins = readJsonSafe(path.join(dir, 'pins.json'), Array.isArray(meta.pins) ? meta.pins : []);
    const nextPins = [...existingPins, pinRecord];

    meta.version = (meta.version || 1) + 1;
    meta.updatedAt = now;
    meta.pins = nextPins;
    meta.history = [
      ...(meta.history || []),
      {
        version: meta.version,
        action: 'surgical-patch',
        summary: `定点修改 ${patchResult.targetSelector}（保留 ${patchResult.preservedPct}% 结构）`,
        at: now,
      },
    ];
    meta.latestReview = nextReview;

    fs.writeFileSync(htmlPath, patchResult.html, 'utf8');
    writeJsonAtomic(path.join(dir, 'pins.json'), nextPins);
    writeJsonAtomic(path.join(dir, 'meta.json'), meta);
    pushArtifactRevision(dir, {
      label: `局部精修 · ${patchResult.targetSelector}`,
      source: 'surgical-patch',
      version: meta.version,
      html: patchResult.html,
    });

    const loaded = await getArtifact({ artifactId: meta.id });
    return {
      ...loaded,
      patch: { ...patchResult, patchSource },
      pin: pinRecord,
    };
  };

  const applyTweaks = async (payload = {}) => {
    const dir = getArtifactDir(payload.artifactId);
    const meta = readJsonSafe(path.join(dir, 'meta.json'));
    if (!meta) return { ok: false, error: '未找到目标产物' };

    const htmlPath = path.join(dir, 'index.html');
    const tokensPath = path.join(dir, 'tokens.json');
    const tweaksStatePath = path.join(dir, 'tweaks.state.json');
    let html = fs.readFileSync(htmlPath, 'utf8');
    const tokens = normalizeTokens(readJsonSafe(tokensPath, {}));
    const prevTweaksState = readJsonSafe(tweaksStatePath, { currentVars: {}, surfaceMode: 'system', copy: {} });
    const vars = payload.vars && typeof payload.vars === 'object' ? payload.vars : {};
    const nextCurrentVars = { ...(prevTweaksState?.currentVars || {}) };

    for (const [varName, rawVal] of Object.entries(vars)) {
      if (!varName.startsWith('--')) continue;
      const valStr = String(rawVal);
      nextCurrentVars[varName] = valStr;
      html = updateRootCssVar(html, varName, valStr);
      if (varName === '--zw-ds-primary') tokens.colors.primary = valStr;
      if (varName === '--zw-ds-accent') tokens.colors.accent = valStr;
      if (varName === '--zw-ds-bg') tokens.colors.bg = valStr;
      if (varName === '--zw-ds-surface') tokens.colors.surface = valStr;
      if (varName === '--zw-ds-text') tokens.colors.text = valStr;
      if (varName === '--zw-ds-fs-base') tokens.typography.baseSize = Number(valStr.replace(/px$/i, '')) || tokens.typography.baseSize;
      if (varName === '--zw-ds-r-md') tokens.radius.md = Number(valStr.replace(/px$/i, '')) || tokens.radius.md;
      if (varName === '--zw-ds-r-lg') tokens.radius.lg = Number(valStr.replace(/px$/i, '')) || tokens.radius.lg;
      if (varName === '--zw-ds-density') tokens.spacing.density = Number(valStr) || tokens.spacing.density;
      if (varName === '--zw-ds-section-gap') tokens.spacing.sectionGap = Number(valStr.replace(/px$/i, '')) || tokens.spacing.sectionGap;
      if (varName === '--zw-ds-lh-body') tokens.typography.lineHeightBody = Number(valStr) || tokens.typography.lineHeightBody;
      if (varName === '--zw-ds-duration-base' || varName === '--zw-ds-dur-base') {
        tokens.motion.durationBase = Number(valStr.replace(/ms$/i, '')) || tokens.motion.durationBase;
      }
      if (varName === '--zw-ds-motion-scale') {
        tokens.motion.motionScale = Number(valStr) || 1;
      }
    }

    const nextCopy = { ...(prevTweaksState?.copy || {}) };
    if (payload.copy && typeof payload.copy === 'object') {
      const entries = Array.isArray(payload.copy)
        ? payload.copy.map((c) => [c.dataZwId || c.id, c.value])
        : Object.entries(payload.copy);
      for (const [slotId, slotVal] of entries) {
        if (!slotId || slotVal === undefined || slotVal === null) continue;
        const cleanVal = String(slotVal);
        nextCopy[slotId] = cleanVal;
        const patched = applySurgicalPatchToHtml(html, { dataZwId: slotId, textPatch: cleanVal });
        html = patched.html;
      }
    }

    const nextSurfaceMode = (payload.surfaceMode === 'light' || payload.surfaceMode === 'dark' || payload.surfaceMode === 'system')
      ? payload.surfaceMode
      : (prevTweaksState?.surfaceMode || 'system');
    if (nextSurfaceMode === 'light' || nextSurfaceMode === 'dark') {
      if (/data-zw-surface="[^"]*"/i.test(html)) {
        html = html.replace(/data-zw-surface="[^"]*"/i, `data-zw-surface="${nextSurfaceMode}"`);
      } else {
        html = html.replace('<html ', `<html data-zw-surface="${nextSurfaceMode}" `);
      }
    }

    const designMd = serializeDesignMarkdown({
      id: meta.designSystemId,
      name: meta.designSystemName,
      tokens,
    });
    const nextReview = evaluateDesignArtifact({ html, tokens, designMd, brief: meta.brief });
    const now = new Date().toISOString();
    meta.updatedAt = now;
    meta.latestReview = nextReview;
    meta.history = [
      ...(meta.history || []),
      { version: meta.version, action: 'tweaks', summary: `零 Token 实时调优保存（更新 ${Object.keys(vars).length} 项变量）`, at: now },
    ];

    fs.writeFileSync(htmlPath, html, 'utf8');
    writeJsonAtomic(tokensPath, tokens);
    writeJsonAtomic(tweaksStatePath, { currentVars: nextCurrentVars, surfaceMode: nextSurfaceMode, copy: nextCopy });
    fs.writeFileSync(path.join(dir, 'DESIGN.md'), designMd, 'utf8');
    writeJsonAtomic(path.join(dir, 'meta.json'), meta);
    pushArtifactRevision(dir, {
      label: '实时微调保存',
      source: 'tweaks',
      version: meta.version,
      html,
      tokens,
      tweaks: { currentVars: nextCurrentVars, surfaceMode: nextSurfaceMode, copy: nextCopy },
    });

    return getArtifact({ artifactId: meta.id });
  };

  const savePins = async (payload = {}) => {
    const dir = getArtifactDir(payload.artifactId);
    const meta = readJsonSafe(path.join(dir, 'meta.json'));
    if (!meta) return { ok: false, error: '未找到目标产物' };
    const rawPins = Array.isArray(payload.pins) ? payload.pins : [];
    const normalized = rawPins.map((p, idx) => normalizePinnedAnnotation(p, idx));
    meta.pins = normalized;
    meta.updatedAt = new Date().toISOString();
    writeJsonAtomic(path.join(dir, 'pins.json'), normalized);
    writeJsonAtomic(path.join(dir, 'meta.json'), meta);
    return { ok: true, artifactId: meta.id, pins: normalized };
  };

  const selfReview = async (payload = {}) => {
    const dir = getArtifactDir(payload.artifactId);
    const meta = readJsonSafe(path.join(dir, 'meta.json'));
    if (!meta) return { ok: false, error: '未找到目标产物' };

    const htmlPath = path.join(dir, 'index.html');
    const tokensPath = path.join(dir, 'tokens.json');
    const mdPath = path.join(dir, 'DESIGN.md');
    let html = fs.readFileSync(htmlPath, 'utf8');
    let tokens = readJsonSafe(tokensPath, {});
    let designMd = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, 'utf8') : '';
    let appliedFixes = [];

    if (payload.autoFix) {
      const fixed = applyAutoFixes(html, tokens);
      html = fixed.html;
      tokens = fixed.tokens;
      appliedFixes = fixed.appliedFixes;
      designMd = serializeDesignMarkdown({ id: meta.designSystemId, name: meta.designSystemName, tokens });
      fs.writeFileSync(htmlPath, html, 'utf8');
      writeJsonAtomic(tokensPath, tokens);
      fs.writeFileSync(mdPath, designMd, 'utf8');
    }

    const review = evaluateDesignArtifact({ html, tokens, rawTokens: tokens, designMd, brief: meta.brief || '' });
    const reviews = readJsonSafe(path.join(dir, 'reviews.json'), []);
    reviews.push({ ...review, appliedFixes });
    writeJsonAtomic(path.join(dir, 'reviews.json'), reviews.slice(-30));

    meta.latestReview = review;
    meta.updatedAt = new Date().toISOString();
    writeJsonAtomic(path.join(dir, 'meta.json'), meta);

    return {
      ok: true,
      artifactId: meta.id,
      review,
      appliedFixes,
      ...(payload.autoFix ? { html, tokens, designMd } : {}),
    };
  };

  const extractZwNodeContents = (htmlStr) => {
    const map = new Map();
    const src = String(htmlStr || '');
    const openRe = /<([a-zA-Z0-9-]+)[^>]*\bdata-zw-id=["']([^"']+)["'][^>]*>/gi;
    let m;
    while ((m = openRe.exec(src)) !== null) {
      const tag = m[1];
      const id = m[2];
      const startContent = m.index + m[0].length;
      const closeTag = `</${tag}>`;
      const endIdx = src.toLowerCase().indexOf(closeTag.toLowerCase(), startContent);
      if (endIdx >= startContent) {
        map.set(id, src.slice(startContent, endIdx));
      }
    }
    return map;
  };

  const updateArtifact = async (payload = {}) => {
    const dir = getArtifactDir(payload.artifactId);
    const meta = readJsonSafe(path.join(dir, 'meta.json'));
    if (!meta) return { ok: false, error: '未找到目标产物' };

    const htmlPath = path.join(dir, 'index.html');
    const tokensPath = path.join(dir, 'tokens.json');
    const mdPath = path.join(dir, 'DESIGN.md');
    const manifestPath = path.join(dir, 'tweaks.manifest.json');
    let html = payload.templateHtml !== undefined
      ? String(payload.templateHtml)
      : (fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, 'utf8') : '');
    const tokens = normalizeTokens(readJsonSafe(tokensPath, {}));

    if (payload.vars && typeof payload.vars === 'object') {
      for (const [k, v] of Object.entries(payload.vars)) {
        if (!k.startsWith('--')) continue;
        html = updateRootCssVar(html, k, String(v));
        if (k === '--zw-ds-primary') tokens.colors.primary = String(v);
        if (k === '--zw-ds-accent') tokens.colors.accent = String(v);
        if (k === '--zw-ds-bg') tokens.colors.bg = String(v);
        if (k === '--zw-ds-surface') tokens.colors.surface = String(v);
        if (k === '--zw-ds-text') tokens.colors.text = String(v);
      }
    }

    if (Array.isArray(payload.domPatches)) {
      for (const dp of payload.domPatches) {
        if (!dp || (!dp.dataZwId && !dp.selector)) continue;
        const pRes = applySurgicalPatchToHtml(html, {
          dataZwId: dp.dataZwId || '',
          selector: dp.selector || '',
          instruction: dp.instruction || '',
          stylePatch: dp.stylePatch || dp.style || null,
          textPatch: dp.textPatch !== undefined ? dp.textPatch : (dp.textContent || ''),
        });
        html = pRes.html;
      }
    }

    if (typeof payload.title === 'string' && payload.title.trim()) meta.title = payload.title.trim();
    if (typeof payload.brief === 'string') meta.brief = payload.brief.trim();
    if (Array.isArray(payload.pins)) {
      const normalizedPins = payload.pins.map((p, idx) => normalizePinnedAnnotation(p, idx));
      meta.pins = normalizedPins;
      writeJsonAtomic(path.join(dir, 'pins.json'), normalizedPins);
    }
    meta.kind = normalizeArtifactKind(meta.kind || meta.templateId);

    const existingManifest = readJsonSafe(manifestPath, null);
    const nextManifest = buildTweaksManifest(
      { id: meta.designSystemId, name: meta.designSystemName, tokens },
      { title: meta.title, brief: meta.brief, customManifest: payload.tweaksManifest || existingManifest }
    );
    const designMd = serializeDesignMarkdown({ id: meta.designSystemId, name: meta.designSystemName, tokens });
    const nextReview = evaluateDesignArtifact({ html, tokens, rawTokens: tokens, designMd, brief: meta.brief || '' });
    const now = new Date().toISOString();
    meta.version = (meta.version || 1) + 1;
    meta.updatedAt = now;
    meta.latestReview = nextReview;
    meta.history = [
      ...(meta.history || []),
      { version: meta.version, action: 'update', summary: `增量更新产物「${meta.title}」`, at: now },
    ];

    fs.writeFileSync(htmlPath, html, 'utf8');
    writeJsonAtomic(tokensPath, tokens);
    fs.writeFileSync(mdPath, designMd, 'utf8');
    writeJsonAtomic(manifestPath, nextManifest);
    writeJsonAtomic(path.join(dir, 'meta.json'), meta);
    pushArtifactRevision(dir, {
      label: '精修画布同步',
      source: 'direct-manipulation',
      version: meta.version,
      html,
      tokens,
    });
    return getArtifact({ artifactId: meta.id });
  };

  const refreshArtifact = async (payload = {}) => {
    const dir = getArtifactDir(payload.artifactId);
    const meta = readJsonSafe(path.join(dir, 'meta.json'));
    if (!meta) return { ok: false, error: '未找到目标产物' };

    const targetSysId = payload.designSystemId || meta.designSystemId;
    const foundSys = findSystemById(targetSysId);
    const existingTokens = readJsonSafe(path.join(dir, 'tokens.json'), {});
    const incomingTokens = payload.tokens && typeof payload.tokens === 'object' && Object.keys(payload.tokens).length > 0
      ? payload.tokens
      : null;
    const parsedFromMd = typeof payload.designMd === 'string' && payload.designMd.trim()
      ? parseDesignMarkdown(payload.designMd).tokens
      : null;
    const chosenRawTokens = incomingTokens || parsedFromMd || (payload.designSystemId && foundSys ? foundSys.tokens : existingTokens);
    const system = {
      id: targetSysId || foundSys?.id || meta.designSystemId || 'custom',
      name: payload.designSystemName || foundSys?.name || meta.designSystemName || '自定义设计系统',
      tokens: chosenRawTokens,
    };
    const tokens = normalizeTokens(chosenRawTokens || {});
    const htmlPath = path.join(dir, 'index.html');
    let html = fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, 'utf8') : '';
    const cssVarsBlock = tokensToCssVariables(tokens, ':root');
    const varDeclRe = /(--zw-ds-[a-z0-9-]+)\s*:\s*([^;}{]+);/gi;
    let varMatch;
    while ((varMatch = varDeclRe.exec(cssVarsBlock)) !== null) {
      html = updateRootCssVar(html, varMatch[1], varMatch[2].trim());
    }

    const designMd = (typeof payload.designMd === 'string' && payload.designMd.trim())
      ? payload.designMd
      : serializeDesignMarkdown({ ...system, tokens });
    const manifest = buildTweaksManifest({ ...system, tokens }, { title: meta.title, brief: meta.brief });
    const nextReview = evaluateDesignArtifact({ html, tokens, rawTokens: chosenRawTokens, designMd, brief: meta.brief });
    const now = new Date().toISOString();

    meta.designSystemId = system.id || meta.designSystemId;
    meta.designSystemName = system.name || meta.designSystemName;
    meta.kind = normalizeArtifactKind(meta.kind || meta.templateId);
    meta.refreshedAt = now;
    meta.updatedAt = now;
    meta.latestReview = nextReview;
    meta.history = [
      ...(meta.history || []),
      { version: meta.version || 1, action: 'refresh', summary: `刷新品牌系统令牌（${meta.designSystemName}）`, at: now },
    ];

    fs.writeFileSync(htmlPath, html, 'utf8');
    writeJsonAtomic(path.join(dir, 'tokens.json'), tokens);
    fs.writeFileSync(path.join(dir, 'DESIGN.md'), designMd, 'utf8');
    writeJsonAtomic(path.join(dir, 'tweaks.manifest.json'), manifest);
    writeJsonAtomic(path.join(dir, 'meta.json'), meta);

    let syncedArtifactIds = [meta.id];
    if (payload.syncAllArtifacts === true) {
      const listRes = await listArtifacts();
      for (const item of (listRes.artifacts || [])) {
        if (!item?.id || item.id === meta.id) continue;
        await refreshArtifact({
          artifactId: item.id,
          designSystemId: system.id,
          designSystemName: system.name,
          tokens,
          designMd,
          syncBrandKit: false,
          syncAllArtifacts: false,
        });
        syncedArtifactIds.push(item.id);
      }
    }

    const loaded = await getArtifact({ artifactId: meta.id });
    const subtitleStyle = tokensToSubtitleStyle(tokens);
    return {
      ...loaded,
      tokens,
      syncedArtifactIds,
      ...(payload.syncBrandKit ? { subtitleStyle, brandKitSynced: true } : {}),
    };
  };

  const syncBrandKitToAllArtifacts = async (payload = {}) => {
    ensureWorkspace();
    const listRes = await listArtifacts();
    const list = listRes.artifacts || [];
    const tokens = normalizeTokens(
      payload.tokens && Object.keys(payload.tokens).length > 0
        ? payload.tokens
        : (payload.designMd ? parseDesignMarkdown(payload.designMd).tokens : {}),
    );
    const designMd = (typeof payload.designMd === 'string' && payload.designMd.trim())
      ? payload.designMd
      : serializeDesignMarkdown({ id: payload.designSystemId || 'brand-kit', name: payload.designSystemName || '项目品牌规范', tokens });
    const updatedIds = [];
    for (const item of list) {
      const r = await refreshArtifact({
        artifactId: item.id,
        designSystemId: payload.designSystemId || item.designSystemId,
        designSystemName: payload.designSystemName || item.designSystemName,
        tokens,
        designMd,
        syncBrandKit: false,
        syncAllArtifacts: false,
      });
      if (r.ok) updatedIds.push(item.id);
    }
    return {
      ok: true,
      updatedCount: updatedIds.length,
      updatedArtifactIds: updatedIds,
      tokens,
      designMd,
      subtitleStyle: tokensToSubtitleStyle(tokens),
    };
  };

  const applyTouchEditQueue = async (payload = {}) => {
    const dir = getArtifactDir(payload.artifactId);
    const meta = readJsonSafe(path.join(dir, 'meta.json'));
    if (!meta) return { ok: false, error: '未找到目标产物' };

    const rawItems = Array.isArray(payload.items) ? payload.items : [];
    const htmlPath = path.join(dir, 'index.html');
    const origHtml = fs.readFileSync(htmlPath, 'utf8');
    const histDir = ensureDir(path.join(dir, 'history'));
    fs.writeFileSync(path.join(histDir, `v${meta.version || 1}.html`), origHtml, 'utf8');

    const beforeNodes = extractZwNodeContents(origHtml);
    const touchedIds = new Set();
    const domPatches = [];
    const appliedItems = [];
    let currentHtml = origHtml;

    const llmCfg = payload.offlineOnly !== true ? await resolveLlmConfigSafe(payload.modelOverride || null) : null;
    const llmClient = llmCfg ? (options.llmClient || loadLlmClientSafe()) : null;

    for (let i = 0; i < rawItems.length; i++) {
      const item = normalizeTouchEditQueueItem(rawItems[i], i);
      if (!item.dataZwId && !item.selector) continue;
      if (item.dataZwId) touchedIds.add(item.dataZwId);

      let effText = item.textPatch;
      let effStyle = item.stylePatch;
      if (!effText && !effStyle && item.instruction && llmCfg && llmClient && typeof llmClient.callChatCompletion === 'function') {
        try {
          const llmRes = await llmClient.callChatCompletion(buildLlmCallParams(llmCfg, {
            systemPrompt: '你是精准 DOM 局部补丁引擎。只输出合法 JSON：{"textPatch":"新的纯文本(不改则留空)","stylePatch":{"css属性名":"属性值"}}。',
            userPrompt: `目标元素：${item.dataZwId || item.selector}\n用户指令：${item.instruction}`,
            expectJson: true,
            preferStream: false,
            maxTokens: 384,
            timeoutMs: 25000,
          }));
          const rawJson = String(llmRes?.cleanText || llmRes?.content || llmRes?.text || '').trim();
          const mJson = rawJson.match(/\{[\s\S]*\}/);
          if (mJson) {
            const parsed = JSON.parse(mJson[0]);
            if (typeof parsed?.textPatch === 'string' && parsed.textPatch.trim()) effText = parsed.textPatch.trim();
            if (parsed?.stylePatch && typeof parsed.stylePatch === 'object') {
              const safeS = {};
              for (const [k, v] of Object.entries(parsed.stylePatch)) {
                if (/^[a-zA-Z-]+$/.test(k) && typeof v === 'string' && !/url\s*\(|expression|javascript:/i.test(v)) {
                  safeS[k] = v.trim();
                }
              }
              if (Object.keys(safeS).length > 0) effStyle = safeS;
            }
          }
        } catch {}
      }

      const patchResult = applySurgicalPatchToHtml(currentHtml, {
        dataZwId: item.dataZwId,
        selector: item.selector,
        instruction: item.instruction,
        stylePatch: effStyle,
        textPatch: effText,
      });
      currentHtml = patchResult.html;

      const patchMsg = {
        type: BRIDGE_MESSAGE_TYPES.APPLY_DOM_PATCH,
        id: item.id,
        dataZwId: item.dataZwId,
        selector: patchResult.targetSelector,
        textContent: patchResult.textReplaced ? patchResult.appliedText : undefined,
        stylePatch: patchResult.stylePatch || null,
        appliedCss: patchResult.appliedCss,
        preservedPct: patchResult.preservedPct,
      };
      domPatches.push(patchMsg);
      appliedItems.push({ ...item, stylePatch: patchResult.stylePatch, status: 'applied' });
    }

    const afterNodes = extractZwNodeContents(currentHtml);
    let lockedIntact = true;
    for (const [nodeId, beforeContent] of beforeNodes.entries()) {
      if (touchedIds.has(nodeId)) continue;
      let isAncestorOfTouched = false;
      for (const tid of touchedIds) {
        if (
          beforeContent.includes(`data-zw-id="${tid}"`)
          || beforeContent.includes(`data-zw-id='${tid}'`)
        ) {
          isAncestorOfTouched = true;
          break;
        }
      }
      if (isAncestorOfTouched) continue;
      if (afterNodes.get(nodeId) !== beforeContent) {
        lockedIntact = false;
        break;
      }
    }

    const now = new Date().toISOString();
    const tokens = readJsonSafe(path.join(dir, 'tokens.json'), {});
    const designMd = fs.existsSync(path.join(dir, 'DESIGN.md')) ? fs.readFileSync(path.join(dir, 'DESIGN.md'), 'utf8') : '';
    const nextReview = evaluateDesignArtifact({ html: currentHtml, tokens, designMd, brief: meta.brief });
    const newPins = appliedItems.map((it, idx) => normalizePinnedAnnotation({
      id: it.id,
      dataZwId: it.dataZwId,
      selector: it.selector,
      label: it.label,
      comment: it.instruction,
      xPct: it.rect?.xPct,
      yPct: it.rect?.yPct,
      resolved: true,
    }, idx));

    const existingPins = readJsonSafe(path.join(dir, 'pins.json'), Array.isArray(meta.pins) ? meta.pins : []);
    const nextPins = [...existingPins, ...newPins];

    meta.version = (meta.version || 1) + 1;
    meta.updatedAt = now;
    meta.pins = nextPins;
    meta.touchEditQueue = appliedItems;
    meta.latestReview = nextReview;
    meta.history = [
      ...(meta.history || []),
      { version: meta.version, action: 'touch-edit-queue', summary: `批量应用 ${domPatches.length} 条定点修改队列（锁定区 intact=${lockedIntact}）`, at: now },
    ];

    fs.writeFileSync(htmlPath, currentHtml, 'utf8');
    writeJsonAtomic(path.join(dir, 'pins.json'), nextPins);
    writeJsonAtomic(path.join(dir, 'meta.json'), meta);
    const loaded = await getArtifact({ artifactId: meta.id });

    return {
      ok: true,
      artifact: loaded.artifact,
      domPatches,
      lockedIntact,
      appliedCount: domPatches.length,
    };
  };

  const resolveFfmpegPath = () => {
    if (typeof options.getFfmpegPath === 'function') {
      try { return options.getFfmpegPath() || ''; } catch { return ''; }
    }
    return String(options.ffmpegPath || '').trim();
  };

  const exportHandoff = async (payload = {}) => {
    ensureWorkspace();
    const loaded = await getArtifact({ artifactId: payload.artifactId });
    if (!loaded.ok) return loaded;
    const art = loaded.artifact;
    const format = String(payload.format || 'html').toLowerCase();
    const stamp = Date.now().toString(36);
    const baseName = `${safeId(art.id)}-${stamp}`;

    if (format === 'svg') {
      const svgContent = buildArtifactSvgSnapshot({
        title: art.title,
        brief: art.brief,
        tokens: art.tokens,
        html: art.html,
        kind: normalizeArtifactKind(art.kind || art.templateId),
        width: payload.width,
        height: payload.height,
      });
      const fileName = `${baseName}.svg`;
      const outputPath = path.join(exportsDir, fileName);
      fs.writeFileSync(outputPath, svgContent, 'utf8');
      return { ok: true, format: 'svg', outputPath, fileName, size: Buffer.byteLength(svgContent, 'utf8') };
    }

    if (format === 'png') {
      const pngBuf = await buildDeterministicPngBuffer({
        width: payload.width || (art.kind === 'poster' ? 900 : 1280),
        height: payload.height || (art.kind === 'poster' ? 1200 : 720),
        tokens: art.tokens,
        title: art.title,
        html: art.html,
        offscreenCapture: options.capturePngBuffer || null,
        allowPlaceholder: false,
      });
      if (!pngBuf) {
        return {
          ok: false,
          format: 'png',
          errorCode: 'RENDERER_UNAVAILABLE',
          error: '当前运行环境未注入 Electron 离屏渲染器，无法导出真实页面 PNG 截图（已拒绝生成占位色块）。',
        };
      }
      const fileName = `${baseName}.png`;
      const outputPath = path.join(exportsDir, fileName);
      fs.writeFileSync(outputPath, pngBuf);
      return { ok: true, format: 'png', outputPath, fileName, size: pngBuf.length };
    }

    if (format === 'mp4') {
      const fps = Math.max(12, Math.min(60, Number(payload.fps || art.fps) || 60));
      const durationSec = Math.max(1, Math.min(120, Number(payload.durationSec || art.durationSec) || 4));
      const composition = parseHyperframesComposition(art.html, { fps, durationSec });
      const fileName = `${baseName}.mp4`;
      const outputPath = path.join(exportsDir, fileName);
      const ffmpegPath = resolveFfmpegPath();

      if (typeof options.renderMp4 === 'function') {
        const customRes = await options.renderMp4({ artifact: art, composition, outputPath, fps, durationSec });
        return { ok: true, format: 'mp4', outputPath: customRes?.outputPath || outputPath, fileName, composition, ...(customRes || {}) };
      }

      if (typeof options.captureAnimationFrames === 'function' && ffmpegPath) {
        const motionRenderer = require('./html-motion-renderer.cjs');
        const renderRes = await motionRenderer.renderMotionScenes(
          [{ shotNo: 1, title: art.title, html: art.html, durationSec: composition.durationSec }],
          {
            captureAnimationFrames: options.captureAnimationFrames,
            ffmpegPath,
            width: payload.width || 1280,
            height: payload.height || 720,
            fps: composition.fps,
            outDir: path.join(exportsDir, `${baseName}-mp4-work`),
          }
        );
        const clipPath = renderRes.clips?.[0]?.videoPath;
        if (clipPath && fs.existsSync(clipPath)) {
          fs.copyFileSync(clipPath, outputPath);
          return { ok: true, format: 'mp4', outputPath, fileName, size: fs.statSync(outputPath).size, composition };
        }
      }

      const manifestFileName = `${baseName}.hyperframes-manifest.json`;
      const manifestPath = path.join(exportsDir, manifestFileName);
      const manifest = {
        protocol: 'zaowu.hyperframes.export/v1',
        artifactId: art.id,
        title: art.title,
        status: 'encoder-unavailable',
        reason: '当前运行环境未注入 Electron 离屏帧捕获器或未检测到 FFmpeg，无法输出真实 MP4 视频',
        composition,
        generatedAt: new Date().toISOString(),
      };
      writeJsonAtomic(manifestPath, manifest);
      return {
        ok: false,
        format: 'mp4',
        errorCode: 'MP4_ENCODER_UNAVAILABLE',
        error: '无法导出真实 MP4：当前环境缺少离屏帧捕获器或 FFmpeg（已将诊断帧清单写入磁盘，未冒充视频成功）。',
        manifestPath,
        composition,
      };
    }

    if (format === 'html') {
      const fileName = `${baseName}.html`;
      const outputPath = path.join(exportsDir, fileName);
      fs.writeFileSync(outputPath, art.html, 'utf8');
      return { ok: true, format, outputPath, fileName, size: Buffer.byteLength(art.html, 'utf8') };
    }

    if (format === 'pdf-pack' || format === 'pdf') {
      if (typeof options.printToPdf === 'function') {
        const pdfBuf = await options.printToPdf({ html: art.html, title: art.title });
        if (Buffer.isBuffer(pdfBuf) && pdfBuf.length > 100) {
          const fileName = `${baseName}.pdf`;
          const outputPath = path.join(exportsDir, fileName);
          fs.writeFileSync(outputPath, pdfBuf);
          return { ok: true, format: 'pdf', outputPath, fileName, size: pdfBuf.length };
        }
      }
      const fileName = `${baseName}-print-spec.html`;
      const outputPath = path.join(exportsDir, fileName);
      const specHtml = buildPrintSpecHtml({
        meta: art,
        tokens: normalizeTokens(art.tokens),
        designMd: art.designMd,
        html: art.html,
      });
      fs.writeFileSync(outputPath, specHtml, 'utf8');
      return {
        ok: true,
        format: 'pdf-pack',
        outputPath,
        fileName,
        size: Buffer.byteLength(specHtml, 'utf8'),
        tip: '已导出打印级 HTML 规范册，可在浏览器中按 Ctrl+P 打印保存为矢量 PDF。',
      };
    }

    if (format === 'pptx') {
      const system = findSystemById(art.designSystemId) || { id: art.designSystemId, name: art.designSystemName, tokens: art.tokens };
      const buf = await buildRealPptxBuffer({
        title: art.title,
        brief: art.brief,
        designSystem: { ...system, tokens: art.tokens },
        templateId: art.templateId,
        html: art.html,
      });
      const fileName = `${baseName}.pptx`;
      const outputPath = path.join(exportsDir, fileName);
      fs.writeFileSync(outputPath, buf);
      return { ok: true, format: 'pptx', outputPath, fileName, size: buf.length };
    }

    if (format === 'react-tailwind' || format === 'react') {
      const buf = await buildReactTailwindZip({
        meta: art,
        tokens: normalizeTokens(art.tokens),
        designMd: art.designMd,
        html: art.html,
      });
      const fileName = `${baseName}-react-tailwind.zip`;
      const outputPath = path.join(exportsDir, fileName);
      fs.writeFileSync(outputPath, buf);
      return { ok: true, format: 'react-tailwind', outputPath, fileName, size: buf.length };
    }

    if (format === 'vue3' || format === 'vue') {
      const buf = await buildVue3Zip({
        meta: art,
        tokens: normalizeTokens(art.tokens),
        designMd: art.designMd,
        html: art.html,
      });
      const fileName = `${baseName}-vue3.zip`;
      const outputPath = path.join(exportsDir, fileName);
      fs.writeFileSync(outputPath, buf);
      return { ok: true, format: 'vue3', outputPath, fileName, size: buf.length };
    }

    if (format === 'mcp-handoff' || format === 'mcp') {
      const zwIds = Array.from(new Set((art.html.match(/data-zw-id="([^"]+)"/g) || []).map((s) => s.slice(12, -1))));
      const handoffPayload = {
        protocol: 'zaowu.design.mcp-handoff/v1',
        generatedAt: new Date().toISOString(),
        artifact: {
          id: art.id,
          title: art.title,
          templateId: art.templateId,
          version: art.version,
          dir: art.dir,
          htmlPath: art.htmlPath,
        },
        designSystem: {
          id: art.designSystemId,
          name: art.designSystemName,
          tokens: normalizeTokens(art.tokens),
          cssVariables: tokensToCssVariables(art.tokens, ':root'),
          subtitleStyle: tokensToSubtitleStyle(art.tokens),
          designMd: art.designMd,
        },
        domAnchors: zwIds,
        pins: art.pins || [],
        latestReview: art.latestReview || null,
        agentInstructions: [
          '1. 将 cssVariables 合并到项目全局 tokens.css；',
          '2. 依据 domAnchors 对应区块落地 React/Vue 组件，严禁硬编码十六进制色值；',
          '3. 检查 pins 记录中的定点修订意见，确保最终代码与审定稿一致。',
        ],
      };
      const fileName = `${baseName}-mcp-handoff.json`;
      const outputPath = path.join(exportsDir, fileName);
      writeJsonAtomic(outputPath, handoffPayload);
      return {
        ok: true,
        format: 'mcp-handoff',
        outputPath,
        fileName,
        size: Buffer.byteLength(JSON.stringify(handoffPayload, null, 2), 'utf8'),
        payload: handoffPayload,
      };
    }

    return { ok: false, error: `不支持的导出格式：${format}` };
  };

  const listAgents = async () => ({
    ok: true,
    agents: DESIGN_AGENTS.map((a) => ({
      id: a.id,
      name: a.name,
      shortName: a.shortName,
      role: a.role,
      badge: a.badge,
      defaultTemplateId: a.defaultTemplateId,
      recommendedMode: a.recommendedMode,
    })),
  });

  const agentChatTurn = async (payload = {}) => runDesignAgentTurn(payload, {
    resolveLlmConfigSafe,
    loadLlmClientSafe,
    findSystemById,
    listSystems,
    listShowcaseReplays: async () => ({ ok: true, replays: listShowcaseReplays() }),
    loadShowcaseReplay: async (payload = {}) => {
      const item = getShowcaseReplayById(payload.id || payload.replayId);
      if (!item) return { ok: false, error: '未找到指定的样例回放' };
      return { ok: true, replay: item };
    },
    getArtifact,
    createArtifact,
    patchElement,
    applyTweaks,
    selfReview,
    exportHandoff,
    fetchUrlContexts,
    emitStream,
    skillRegistry: getSkillRegistry(),
    templateIds: TEMPLATE_IDS,
    llmClientOverride: options.llmClient || null,
    fetchImpl: options.fetchImpl || null,
  });

  // ───────── 开放复合型 Skill 技能底座代理 ─────────
  const listSkills = async () => {
    const reg = getSkillRegistry();
    return {
      ok: true,
      skills: reg.listSkills(),
      dirs: reg.listSkillDirs(),
      userSkillsDir: reg.userSkillsDir || '',
    };
  };
  const importSkillDir = async (payload = {}) => {
    const reg = getSkillRegistry();
    return reg.importSkillDir(payload.dirPath || payload.path || '');
  };
  const removeSkillDir = async (payload = {}) => {
    const reg = getSkillRegistry();
    return reg.removeSkillDir(payload.dirPath || payload.path || '');
  };
  const reloadSkills = async () => {
    const reg = getSkillRegistry();
    const skills = reg.reload();
    return { ok: true, skills, dirs: reg.listSkillDirs() };
  };
  const searchSkillData = async (payload = {}) => {
    const reg = getSkillRegistry();
    return reg.searchSkillData(payload.skillId || payload.id, payload.query || '', {
      domain: payload.domain || '',
      file: payload.file || '',
      topK: payload.topK || payload.limit || 5,
    });
  };
  const readSkillRef = async (payload = {}) => {
    const reg = getSkillRegistry();
    return reg.readSkillReference(payload.skillId || payload.id, payload.path || 'SKILL.md', {
      query: payload.query || '',
      offset: payload.offset || 0,
      limit: payload.limit || 4000,
    });
  };
  const runSkillScript = async (payload = {}) => {
    const reg = getSkillRegistry();
    return reg.runSkillScript(payload.skillId || payload.id, payload.scriptPath || payload.path, payload.args || [], {
      authorized: payload.authorized === true,
      timeoutMs: payload.timeoutMs || 15000,
    });
  };

  // ───────── 设计工作室对话与工作态本地持久化（防切 Tab / 重启丢失） ─────────
  const sanitizeMessagesForDisk = (rawList) => {
    if (!Array.isArray(rawList)) return [];
    return rawList.slice(-80).map((m) => {
      if (!m || typeof m !== 'object') return null;
      return {
        id: String(m.id || `m-${Date.now().toString(36)}`),
        role: m.role === 'user' ? 'user' : 'assistant',
        kind: String(m.kind || ''),
        text: String(m.text || '').slice(0, 12000),
        thinking: String(m.thinking || '').slice(0, 16000),
        thinkingDurationMs: Number(m.thinkingDurationMs) || 0,
        engineTag: String(m.engineTag || ''),
        pinLabel: String(m.pinLabel || ''),
        errorCode: String(m.errorCode || ''),
        attachmentNames: Array.isArray(m.attachmentNames) ? m.attachmentNames.slice(0, 4).map(String) : [],
        activatedSkills: Array.isArray(m.activatedSkills)
          ? m.activatedSkills.slice(0, 6).map((s) => ({ id: String(s?.id || ''), title: String(s?.title || ''), source: String(s?.source || '') }))
          : [],
        toolSteps: Array.isArray(m.toolSteps)
          ? m.toolSteps.slice(0, 30).map((st) => ({
            id: String(st?.id || ''),
            tool: String(st?.tool || ''),
            toolLabel: String(st?.toolLabel || st?.label || ''),
            label: String(st?.label || ''),
            status: String(st?.status || 'done'),
            summary: String(st?.summary || st?.detail || '').slice(0, 300),
            detail: String(st?.detail || '').slice(0, 180),
            argsPreview: String(st?.argsPreview || '').slice(0, 600),
            outputTail: String(st?.outputTail || '').slice(0, 800),
            durationMs: Number(st?.durationMs) || 0,
            artifactId: String(st?.artifactId || ''),
          }))
          : [],
        clarification: m.clarification && typeof m.clarification === 'object' ? m.clarification : null,
        createdAt: Number(m.createdAt) || Date.now(),
      };
    }).filter(Boolean);
  };

  const loadConversation = async () => {
    ensureWorkspace();
    const saved = readJsonSafe(conversationPath, null);
    if (!saved || typeof saved !== 'object') {
      return { ok: true, state: null };
    }
    return {
      ok: true,
      state: {
        messages: sanitizeMessagesForDisk(saved.messages),
        activeArtifactId: String(saved.activeArtifactId || ''),
        selectedSystemId: String(saved.selectedSystemId || ''),
        selectedAgentId: String(saved.selectedAgentId || 'design-director'),
        selectedTemplateId: String(saved.selectedTemplateId || 'landing'),
        designChatMode: saved.designChatMode === 'plan' ? 'plan' : 'agent',
        selectedModelKey: String(saved.selectedModelKey || ''),
        activeSkillIds: Array.isArray(saved.activeSkillIds) ? saved.activeSkillIds.map(String).filter(Boolean) : [],
        autoMatchSkills: saved.autoMatchSkills !== false,
        queueItems: Array.isArray(saved.queueItems) ? saved.queueItems.slice(0, 30) : [],
        pickedElement: saved.pickedElement && typeof saved.pickedElement === 'object' ? saved.pickedElement : null,
        updatedAt: saved.updatedAt || null,
      },
    };
  };

  const saveConversation = async (payload = {}) => {
    ensureWorkspace();
    const state = {
      version: 1,
      updatedAt: new Date().toISOString(),
      messages: sanitizeMessagesForDisk(payload.messages),
      activeArtifactId: String(payload.activeArtifactId || ''),
      selectedSystemId: String(payload.selectedSystemId || ''),
      selectedAgentId: String(payload.selectedAgentId || 'design-director'),
      selectedTemplateId: String(payload.selectedTemplateId || 'landing'),
      designChatMode: payload.designChatMode === 'plan' ? 'plan' : 'agent',
      selectedModelKey: String(payload.selectedModelKey || ''),
      activeSkillIds: Array.isArray(payload.activeSkillIds) ? payload.activeSkillIds.map(String).filter(Boolean) : [],
      autoMatchSkills: payload.autoMatchSkills !== false,
      queueItems: Array.isArray(payload.queueItems) ? payload.queueItems.slice(0, 30) : [],
      pickedElement: payload.pickedElement && typeof payload.pickedElement === 'object' ? payload.pickedElement : null,
    };
    writeJsonAtomic(conversationPath, state);
    return { ok: true, updatedAt: state.updatedAt };
  };

  const clearConversation = async () => {
    ensureWorkspace();
    if (fs.existsSync(conversationPath)) {
      try { fs.unlinkSync(conversationPath); } catch {}
    }
    return { ok: true };
  };

  const undoArtifactRevision = async (payload = {}) => {
    const dir = getArtifactDir(payload.artifactId);
    if (!fs.existsSync(path.join(dir, 'meta.json'))) return { ok: false, error: '未找到目标产物' };
    const step = stepArtifactRevision(dir, -1, { getArtifact, writeJsonAtomic });
    if (!step.ok) return step;
    const loaded = await getArtifact({ artifactId: payload.artifactId });
    return { ...loaded, restoredLabel: step.restoredLabel, revisionState: step.revisionState };
  };

  const redoArtifactRevision = async (payload = {}) => {
    const dir = getArtifactDir(payload.artifactId);
    if (!fs.existsSync(path.join(dir, 'meta.json'))) return { ok: false, error: '未找到目标产物' };
    const step = stepArtifactRevision(dir, 1, { getArtifact, writeJsonAtomic });
    if (!step.ok) return step;
    const loaded = await getArtifact({ artifactId: payload.artifactId });
    return { ...loaded, restoredLabel: step.restoredLabel, revisionState: step.revisionState };
  };

  return {
    baseDir,
    listSystems,
    listShowcaseReplays: async () => ({ ok: true, replays: listShowcaseReplays() }),
    loadShowcaseReplay: async (payload = {}) => {
      const item = getShowcaseReplayById(payload.id || payload.replayId);
      if (!item) return { ok: false, error: '未找到指定的样例回放' };
      return { ok: true, replay: item };
    },
    listAgents,
    agentChatTurn,
    listSkills,
    importSkillDir,
    removeSkillDir,
    reloadSkills,
    searchSkillData,
    readSkillRef,
    runSkillScript,
    loadConversation,
    saveConversation,
    clearConversation,
    undoArtifactRevision,
    redoArtifactRevision,
    extractTokens: handleExtractTokens,
    importDesignMarkdown,
    exportDesignMarkdown,
    listArtifacts,
    createArtifact,
    updateArtifact,
    refreshArtifact,
    syncBrandKitToAllArtifacts,
    savePins,
    applyTouchEditQueue,
    generateStream: createArtifact,
    getArtifact,
    patchElement,
    applyTweaks,
    selfReview,
    exportHandoff,
    parseDesignMarkdown,
    toDtcgTokens,
    fromDtcgTokens,
    resolveDtcgTokens,
    validateDtcgTokens,
    dtcgToCssVariables,
    createDesignScene,
    compileSceneToCode,
    parseCodeToScene,
    applyDirectManipulation,
    applyDesignCommand,
  };
}

module.exports = {
  createDesignStudioService,
  DESIGN_AGENTS,
  TEMPLATE_CATALOG,
  ALL_TEMPLATES,
  TEMPLATE_IDS,
  evaluateDesignArtifact,
  applyAutoFixes,
  applySurgicalPatchToHtml,
  buildRealPptxBuffer,
  deriveSafeTitle,
  extractUrlsFromText,
  toDtcgTokens,
  fromDtcgTokens,
  createDesignScene,
  compileSceneToCode,
  parseCodeToScene,
  applyDirectManipulation,
  applyDesignCommand,
};
