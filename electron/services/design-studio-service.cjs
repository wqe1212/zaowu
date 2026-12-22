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
  runDesignAgentTurn,
} = require('./design-agent-loop.cjs');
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

function buildDesignSystemPrompt({ templateId, title, brief, designSystem, tokens, urlContexts = [] }) {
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

function buildSharedStyles(tokens) {
  const cssVars = tokensToCssVariables(tokens, ':root');
  return `${cssVars}
:root[data-zw-surface="light"] {
  --zw-ds-bg: #F6F6F4;
  --zw-ds-surface: #FFFFFF;
  --zw-ds-surface-muted: #EFEFED;
  --zw-ds-border: #DCDCD8;
  --zw-ds-text: #18181B;
  --zw-ds-text-muted: #52525B;
}
:root[data-zw-surface="dark"] {
  --zw-ds-bg: #0E1014;
  --zw-ds-surface: #171A21;
  --zw-ds-surface-muted: #20242E;
  --zw-ds-border: #2F3544;
  --zw-ds-text: #F0F2F5;
  --zw-ds-text-muted: #A6B0BF;
}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--zw-ds-bg);
  color: var(--zw-ds-text);
  font-family: var(--zw-ds-font-sans);
  font-size: var(--zw-ds-fs-base);
  line-height: var(--zw-ds-lh-body);
  -webkit-font-smoothing: antialiased;
}
h1, h2, h3, h4 {
  font-family: var(--zw-ds-font-display);
  line-height: var(--zw-ds-lh-heading);
  margin: 0;
  letter-spacing: -0.02em;
}
.zw-shell {
  max-width: 1120px;
  margin: 0 auto;
  padding: calc(24px * var(--zw-ds-density)) calc(24px * var(--zw-ds-density));
}
.zw-card {
  background: var(--zw-ds-surface);
  border: 1px solid var(--zw-ds-border);
  border-radius: var(--zw-ds-r-lg);
  padding: calc(20px * var(--zw-ds-density));
  box-shadow: var(--zw-ds-shadow-sm);
}
.zw-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 10px 18px;
  border-radius: var(--zw-ds-r-md);
  border: 1px solid transparent;
  font-family: inherit;
  font-size: var(--zw-ds-fs-base);
  font-weight: 500;
  cursor: pointer;
  transition: transform var(--zw-ds-dur-fast) var(--zw-ds-ease), opacity var(--zw-ds-dur-fast) var(--zw-ds-ease);
}
.zw-btn:active { transform: scale(0.98); }
.zw-btn-primary { background: var(--zw-ds-primary); color: var(--zw-ds-on-primary); }
.zw-btn-ghost { background: transparent; color: var(--zw-ds-text); border-color: var(--zw-ds-border); }
.zw-btn-accent { background: var(--zw-ds-accent); color: var(--zw-ds-on-primary); }
.zw-pill {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border-radius: var(--zw-ds-r-pill);
  background: var(--zw-ds-surface-muted);
  color: var(--zw-ds-text-muted);
  font-size: calc(var(--zw-ds-fs-base) * 0.85);
  font-weight: 500;
}
.zw-num { font-family: var(--zw-ds-font-mono); font-variant-numeric: tabular-nums; }
@media (max-width: 760px) {
  .zw-grid-3 { grid-template-columns: 1fr !important; }
  .zw-grid-2 { grid-template-columns: 1fr !important; }
  .zw-grid-4 { grid-template-columns: repeat(2, 1fr) !important; }
}
/* __ZW_SURGICAL_PATCHES__ */`;
}

function buildDeckSlides(title, brief, designSystem) {
  const brand = designSystem?.name || '品牌设计系统';
  const summary = brief || '以数据驱动与极简审美重塑企业内容生产与决策效率。';
  return [
    {
      layout: 'cover',
      kicker: `${brand} · 提案演示`,
      title,
      subtitle: summary,
      meta: '版本 1.0 · 可编辑演示文稿',
      notes: '开场明确项目定位与核心价值主张。',
    },
    {
      layout: 'bullets',
      kicker: '01 · 现状洞察',
      title: '传统内容链路的三重效率瓶颈',
      bullets: [
        '品牌规范散落在文档与设计稿中，执行阶段频繁偏离调性。',
        '视觉初稿与数据看板需要反复跨工具修改，返工成本高。',
        '定稿后的工程落地与演示交付断层，难以一键复用到多端。',
      ],
      notes: '引导听众对齐要解决的核心痛点。',
    },
    {
      layout: 'metrics',
      kicker: '02 · 核心收益',
      title: '统一 Design Token 后的量化提升',
      metrics: [
        { label: '出稿效率提升', value: '3.8x', note: '从需求到可交互初稿仅需数分钟' },
        { label: '品牌一致率', value: '96%', note: 'UI 与视频字幕共用一套设计契约' },
        { label: '局部返工耗时', value: '-72%', note: 'Pin 定点修改避免整页推倒重来' },
      ],
      notes: '突出投资回报率与工程可量化结果。',
    },
    {
      layout: 'bullets',
      kicker: '03 · 方案架构',
      title: '三层闭环：契约 · 活画布 · 无损交付',
      bullets: [
        '契约层：以 DESIGN.md 与 tokens.json 作为人与 Agent 唯一真源。',
        '画布层：实时 Tweaks 调优与元素级批注，零 Token 消耗完成审美打磨。',
        '交付层：同步输出离线 HTML、打印规范、可编辑 PPTX 与 React/Vue 源码包。',
      ],
      notes: '说明架构的开放性与无锁定优势。',
    },
    {
      layout: 'roadmap',
      kicker: '04 · 实施路径',
      title: '四周完成品牌设计资产全面数字化',
      steps: [
        { phase: '第 1 周', label: '反向提取', desc: '扫描既有代码库与品牌手册，产出初版 DESIGN.md' },
        { phase: '第 2 周', label: '模板沉淀', desc: '搭建原型、看板、演示与多尺寸矩阵标准模版' },
        { phase: '第 3 周', label: '评审闭环', desc: '启用五维自评审门禁与画布定点协作流程' },
        { phase: '第 4 周', label: '工程对接', desc: '接入 MCP Payload 实现研发代码自动同步' },
      ],
      notes: '给出清晰低风险的落地节奏。',
    },
    {
      layout: 'closing',
      kicker: '05 · 结语',
      title: '把繁琐执行交还工具，把时间留给创意',
      subtitle: `${brand} · 期待与团队共创下一份标杆作品`,
      meta: '可通过 ZaoWu Design Studio 直接导出并二次编辑',
      notes: '收尾呼吁明确下一步决策动作。',
    },
  ];
}

function renderArtifactHtml({ templateId, title, brief, designSystem, durationSec, fps }) {
  const tokens = normalizeTokens(designSystem?.tokens || {});
  const styles = buildSharedStyles(tokens);
  const safeTitle = escapeHtml(title || '未命名设计产物');
  const safeBrief = escapeHtml(brief || '以统一 DESIGN.md 令牌构建的高审美活交互产物，支持实时调优与元素级定点批注。');
  const safeBrand = escapeHtml(designSystem?.name || 'ZaoWu Design');
  const bridge = buildBridgeScript();

  if (templateId === 'hyperframes') {
    return renderHyperframesHtml({
      title: title || 'HyperFrames 动效短片',
      brief,
      designSystem: { ...designSystem, tokens },
      durationSec,
      fps,
      bridgeScript: bridge,
      sharedStyles: styles,
    });
  }

  let bodyHtml = '';
  let inlineScript = '';

  if (templateId === 'dashboard') {
    bodyHtml = `
<div class="zw-shell">
  <header data-zw-id="dash-header" style="display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:24px;">
    <div>
      <span class="zw-pill" data-zw-id="dash-badge">${safeBrand}</span>
      <h1 data-zw-id="dash-title" style="font-size:calc(var(--zw-ds-fs-base)*2.0);margin-top:8px;">${safeTitle}</h1>
      <p data-zw-id="dash-sub" style="margin:6px 0 0;color:var(--zw-ds-text-muted);">${safeBrief}</p>
    </div>
    <div data-zw-id="dash-range-tabs" style="display:flex;gap:6px;background:var(--zw-ds-surface-muted);padding:4px;border-radius:var(--zw-ds-r-md);">
      <button type="button" class="zw-btn zw-btn-ghost range-btn" data-range="today" aria-label="切换至今日" style="padding:6px 12px;border:none;">今日</button>
      <button type="button" class="zw-btn zw-btn-primary range-btn" data-range="week" aria-label="切换至本周" style="padding:6px 12px;">本周</button>
      <button type="button" class="zw-btn zw-btn-ghost range-btn" data-range="month" aria-label="切换至本月" style="padding:6px 12px;border:none;">本月</button>
    </div>
  </header>
  <section class="zw-grid-4" style="display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin-bottom:18px;">
    <div class="zw-card" data-zw-id="kpi-1"><div style="color:var(--zw-ds-text-muted);font-size:12px;">核心转化率</div><div class="zw-num" id="kpi-conv" style="font-size:28px;font-weight:700;margin:8px 0 4px;">24.8%</div><div style="color:var(--zw-ds-success);font-size:12px;">较上期 +3.2%</div></div>
    <div class="zw-card" data-zw-id="kpi-2"><div style="color:var(--zw-ds-text-muted);font-size:12px;">活跃项目数</div><div class="zw-num" id="kpi-proj" style="font-size:28px;font-weight:700;margin:8px 0 4px;">128</div><div style="color:var(--zw-ds-success);font-size:12px;">较上期 +14 项</div></div>
    <div class="zw-card" data-zw-id="kpi-3"><div style="color:var(--zw-ds-text-muted);font-size:12px;">品牌一致分</div><div class="zw-num" id="kpi-score" style="font-size:28px;font-weight:700;margin:8px 0 4px;">46/50</div><div style="color:var(--zw-ds-accent);font-size:12px;">达到上线门槛</div></div>
    <div class="zw-card" data-zw-id="kpi-4"><div style="color:var(--zw-ds-text-muted);font-size:12px;">平均出稿耗时</div><div class="zw-num" id="kpi-time" style="font-size:28px;font-weight:700;margin:8px 0 4px;">3.4m</div><div style="color:var(--zw-ds-success);font-size:12px;">较基准 -68%</div></div>
  </section>
  <section class="zw-grid-2" style="display:grid;grid-template-columns:1.6fr 1fr;gap:16px;">
    <div class="zw-card" data-zw-id="chart-card">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;">
        <h2 style="font-size:calc(var(--zw-ds-fs-base)*1.2);">产出效率与质量趋势</h2>
        <span class="zw-pill">SVG 实时图表</span>
      </div>
      <svg id="trend-svg" viewBox="0 0 600 220" width="100%" height="220" role="img" aria-label="趋势柱状图"></svg>
    </div>
    <div class="zw-card" data-zw-id="table-card">
      <h2 style="font-size:calc(var(--zw-ds-fs-base)*1.2);margin-bottom:12px;">渠道贡献明细</h2>
      <div id="channel-list" style="display:grid;gap:10px;"></div>
    </div>
  </section>
</div>`;
    inlineScript = `<script>
(function () {
  var data = {
    today: { conv: '22.4%', proj: '42', score: '45/50', time: '3.9m', bars: [42, 58, 52, 74, 68, 86], labels: ['09:00','11:00','13:00','15:00','17:00','19:00'], channels: [['官网直达','38%'],['内容矩阵','29%'],['社媒投放','21%'],['合作引流','12%']] },
    week: { conv: '24.8%', proj: '128', score: '46/50', time: '3.4m', bars: [55, 64, 72, 69, 88, 94], labels: ['周一','周二','周三','周四','周五','周六'], channels: [['内容矩阵','41%'],['官网直达','28%'],['社媒投放','19%'],['合作引流','12%']] },
    month: { conv: '27.1%', proj: '496', score: '48/50', time: '2.8m', bars: [62, 71, 79, 84, 91, 98], labels: ['第1周','第2周','第3周','第4周','第5周','当前'], channels: [['内容矩阵','45%'],['官网直达','24%'],['私域复购','18%'],['合作引流','13%']] }
  };
  function render(key) {
    var d = data[key] || data.week;
    document.getElementById('kpi-conv').textContent = d.conv;
    document.getElementById('kpi-proj').textContent = d.proj;
    document.getElementById('kpi-score').textContent = d.score;
    document.getElementById('kpi-time').textContent = d.time;
    var svg = document.getElementById('trend-svg');
    var barsHtml = d.bars.map(function (v, idx) {
      var x = 40 + idx * 88;
      var h = Math.round(v * 1.65);
      var y = 185 - h;
      var fill = idx === d.bars.length - 1 ? 'var(--zw-ds-accent)' : 'var(--zw-ds-primary)';
      return '<rect x="' + x + '" y="' + y + '" width="48" height="' + h + '" rx="6" fill="' + fill + '" opacity="0.9"></rect>'
        + '<text x="' + (x + 24) + '" y="' + (y - 6) + '" text-anchor="middle" font-size="11" fill="var(--zw-ds-text-muted)">' + v + '</text>'
        + '<text x="' + (x + 24) + '" y="206" text-anchor="middle" font-size="11" fill="var(--zw-ds-text-muted)">' + d.labels[idx] + '</text>';
    }).join('');
    svg.innerHTML = '<line x1="20" y1="185" x2="580" y2="185" stroke="var(--zw-ds-border)" stroke-width="1"></line>' + barsHtml;
    document.getElementById('channel-list').innerHTML = d.channels.map(function (row) {
      return '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-radius:var(--zw-ds-r-md);background:var(--zw-ds-surface-muted);">'
        + '<span>' + row[0] + '</span><strong class="zw-num" style="color:var(--zw-ds-primary);">' + row[1] + '</strong></div>';
    }).join('');
  }
  document.querySelectorAll('.range-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.range-btn').forEach(function (b) {
        b.className = 'zw-btn zw-btn-ghost range-btn';
        b.style.border = 'none';
      });
      btn.className = 'zw-btn zw-btn-primary range-btn';
      btn.style.border = '';
      render(btn.getAttribute('data-range'));
    });
  });
  render('week');
})();
</script>`;
  } else if (templateId === 'deck') {
    const slides = buildDeckSlides(title || '品牌视觉与效率升级方案', brief, designSystem);
    const slidesJson = JSON.stringify(slides).replace(/</g, '\\u003c');
    bodyHtml = `
<div class="zw-shell" style="max-width:980px;">
  <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;">
    <span class="zw-pill" data-zw-id="deck-brand">${safeBrand} · Web Deck</span>
    <div style="display:flex;align-items:center;gap:8px;">
      <button type="button" class="zw-btn zw-btn-ghost" id="prev-btn" aria-label="上一页" style="padding:6px 12px;">上一页</button>
      <span class="zw-num" id="page-ind" style="font-size:13px;color:var(--zw-ds-text-muted);">1 / ${slides.length}</span>
      <button type="button" class="zw-btn zw-btn-primary" id="next-btn" aria-label="下一页" style="padding:6px 12px;">下一页</button>
    </div>
  </div>
  <main class="zw-card" data-zw-id="deck-stage" id="deck-stage" style="min-height:460px;display:flex;flex-direction:column;justify-content:center;padding:calc(36px * var(--zw-ds-density));position:relative;overflow:hidden;">
  </main>
  <footer class="zw-card" data-zw-id="deck-notes" style="margin-top:12px;padding:12px 18px;font-size:13px;color:var(--zw-ds-text-muted);">
    <strong>演讲备注：</strong><span id="notes-text"></span>
  </footer>
</div>`;
    inlineScript = `<script>
(function () {
  var slides = ${slidesJson};
  var idx = 0;
  function esc(s) { return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
  function render() {
    var s = slides[idx];
    document.getElementById('page-ind').textContent = (idx + 1) + ' / ' + slides.length;
    document.getElementById('notes-text').textContent = s.notes || '';
    var stage = document.getElementById('deck-stage');
    if (s.layout === 'cover' || s.layout === 'closing') {
      stage.innerHTML = '<div style="position:absolute;right:0;top:0;bottom:0;width:10px;background:var(--zw-ds-accent);"></div>'
        + '<span class="zw-pill" data-zw-id="slide-kicker" style="align-self:flex-start;margin-bottom:20px;">' + esc(s.kicker) + '</span>'
        + '<h1 data-zw-id="slide-title" style="font-size:calc(var(--zw-ds-fs-base)*2.7);max-width:760px;">' + esc(s.title) + '</h1>'
        + '<p data-zw-id="slide-sub" style="font-size:calc(var(--zw-ds-fs-base)*1.2);color:var(--zw-ds-text-muted);max-width:660px;margin-top:18px;">' + esc(s.subtitle) + '</p>'
        + '<div style="margin-top:36px;color:var(--zw-ds-text-subtle);font-size:13px;">' + esc(s.meta) + '</div>';
    } else if (s.layout === 'metrics') {
      stage.innerHTML = '<span class="zw-pill" style="align-self:flex-start;margin-bottom:16px;">' + esc(s.kicker) + '</span>'
        + '<h2 data-zw-id="slide-title" style="font-size:calc(var(--zw-ds-fs-base)*2.1);margin-bottom:28px;">' + esc(s.title) + '</h2>'
        + '<div class="zw-grid-3" style="display:grid;grid-template-columns:repeat(3,1fr);gap:16px;">'
        + s.metrics.map(function (m, i) {
          return '<div data-zw-id="metric-' + i + '" style="padding:20px;border-radius:var(--zw-ds-r-md);background:var(--zw-ds-surface-muted);">'
            + '<div style="font-size:13px;color:var(--zw-ds-text-muted);">' + esc(m.label) + '</div>'
            + '<div class="zw-num" style="font-size:40px;font-weight:700;color:var(--zw-ds-primary);margin:10px 0;">' + esc(m.value) + '</div>'
            + '<div style="font-size:13px;color:var(--zw-ds-text-muted);">' + esc(m.note) + '</div></div>';
        }).join('') + '</div>';
    } else if (s.layout === 'roadmap') {
      stage.innerHTML = '<span class="zw-pill" style="align-self:flex-start;margin-bottom:16px;">' + esc(s.kicker) + '</span>'
        + '<h2 data-zw-id="slide-title" style="font-size:calc(var(--zw-ds-fs-base)*2.1);margin-bottom:28px;">' + esc(s.title) + '</h2>'
        + '<div class="zw-grid-4" style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px;">'
        + s.steps.map(function (st) {
          return '<div style="padding:18px;border:1px solid var(--zw-ds-border);border-top:3px solid var(--zw-ds-primary);border-radius:var(--zw-ds-r-md);">'
            + '<div class="zw-num" style="font-size:12px;color:var(--zw-ds-accent);font-weight:600;">' + esc(st.phase) + '</div>'
            + '<h3 style="font-size:17px;margin:8px 0 6px;">' + esc(st.label) + '</h3>'
            + '<p style="margin:0;font-size:13px;color:var(--zw-ds-text-muted);">' + esc(st.desc) + '</p></div>';
        }).join('') + '</div>';
    } else {
      stage.innerHTML = '<span class="zw-pill" style="align-self:flex-start;margin-bottom:16px;">' + esc(s.kicker) + '</span>'
        + '<h2 data-zw-id="slide-title" style="font-size:calc(var(--zw-ds-fs-base)*2.1);margin-bottom:24px;">' + esc(s.title) + '</h2>'
        + '<div style="display:grid;gap:14px;">'
        + (s.bullets || []).map(function (b, i) {
          return '<div data-zw-id="bullet-' + i + '" style="display:flex;align-items:flex-start;gap:12px;padding:14px 16px;border-radius:var(--zw-ds-r-md);background:var(--zw-ds-surface-muted);">'
            + '<span class="zw-num" style="color:var(--zw-ds-accent);font-weight:700;">0' + (i + 1) + '</span>'
            + '<span>' + esc(b) + '</span></div>';
        }).join('') + '</div>';
    }
  }
  document.getElementById('prev-btn').addEventListener('click', function () { idx = (idx - 1 + slides.length) % slides.length; render(); });
  document.getElementById('next-btn').addEventListener('click', function () { idx = (idx + 1) % slides.length; render(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowRight') { idx = (idx + 1) % slides.length; render(); }
    if (e.key === 'ArrowLeft') { idx = (idx - 1 + slides.length) % slides.length; render(); }
  });
  render();
})();
</script>`;
  } else if (templateId === 'matrix') {
    bodyHtml = `
<div class="zw-shell">
  <header data-zw-id="matrix-header" style="display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:22px;">
    <div>
      <span class="zw-pill">${safeBrand} · 多尺寸视觉矩阵</span>
      <h1 data-zw-id="matrix-title" style="font-size:calc(var(--zw-ds-fs-base)*2.0);margin-top:8px;">${safeTitle}</h1>
      <p data-zw-id="matrix-sub" style="margin:6px 0 0;color:var(--zw-ds-text-muted);">${safeBrief}</p>
    </div>
    <button type="button" class="zw-btn zw-btn-primary" id="sync-copy-btn" aria-label="同步统一文案">同步统一卖点</button>
  </header>
  <section class="zw-grid-2" style="display:grid;grid-template-columns:1fr 1fr;gap:18px;align-items:start;">
    <article class="zw-card" data-zw-id="matrix-1x1" style="aspect-ratio:1/1;display:flex;flex-direction:column;justify-content:space-between;background:var(--zw-ds-primary);color:var(--zw-ds-on-primary);">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <span style="font-size:12px;opacity:0.85;">电商主图 · 1:1</span>
        <span class="zw-num" style="font-size:12px;padding:3px 10px;border-radius:999px;background:var(--zw-ds-accent);">限时首发</span>
      </div>
      <div>
        <h2 data-zw-id="m1-title" style="font-size:calc(var(--zw-ds-fs-base)*2.0);">${safeTitle}</h2>
        <p data-zw-id="m1-desc" style="opacity:0.9;margin:10px 0 0;">${safeBrief}</p>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;border-top:1px solid rgba(255,255,255,0.2);padding-top:12px;">
        <span class="zw-num" style="font-size:24px;font-weight:700;">¥ 299</span>
        <span style="font-size:13px;">点击了解详情</span>
      </div>
    </article>
    <div style="display:grid;gap:18px;">
      <article class="zw-card" data-zw-id="matrix-16x9" style="aspect-ratio:16/9;display:flex;flex-direction:column;justify-content:space-between;">
        <span class="zw-pill" style="align-self:flex-start;">横幅头图 · 16:9</span>
        <div>
          <h2 data-zw-id="m2-title" style="font-size:calc(var(--zw-ds-fs-base)*1.6);">${safeTitle}</h2>
          <p data-zw-id="m2-desc" style="color:var(--zw-ds-text-muted);margin:8px 0 0;">${safeBrief}</p>
        </div>
        <button type="button" class="zw-btn zw-btn-accent" style="align-self:flex-start;">立即预约体验</button>
      </article>
      <div class="zw-grid-2" style="display:grid;grid-template-columns:1fr 1fr;gap:14px;">
        <article class="zw-card" data-zw-id="matrix-3x4" style="aspect-ratio:3/4;display:flex;flex-direction:column;justify-content:space-between;background:var(--zw-ds-surface-muted);">
          <span class="zw-pill" style="align-self:flex-start;">图文 · 3:4</span>
          <h3 data-zw-id="m3-title" style="font-size:calc(var(--zw-ds-fs-base)*1.25);">${safeTitle}</h3>
          <span style="font-size:12px;color:var(--zw-ds-accent);font-weight:600;">${safeBrand}</span>
        </article>
        <article class="zw-card" data-zw-id="matrix-9x16" style="aspect-ratio:9/16;display:flex;flex-direction:column;justify-content:space-between;border:2px solid var(--zw-ds-primary);">
          <span class="zw-pill" style="align-self:flex-start;">竖版 · 9:16</span>
          <div>
            <h3 data-zw-id="m4-title" style="font-size:calc(var(--zw-ds-fs-base)*1.15);">${safeTitle}</h3>
            <div style="margin-top:10px;padding:6px 8px;border-radius:6px;background:var(--zw-ds-subtitle-bg);color:var(--zw-ds-subtitle-color);font-size:11px;text-align:center;">字幕安全区示意</div>
          </div>
          <span style="font-size:12px;color:var(--zw-ds-text-muted);">底部预留 14% 安全区</span>
        </article>
      </div>
    </div>
  </section>
</div>`;
    inlineScript = `<script>
(function () {
  var btn = document.getElementById('sync-copy-btn');
  if (btn) {
    btn.addEventListener('click', function () {
      var master = document.querySelector('[data-zw-id="matrix-title"]').textContent;
      ['m1-title','m2-title','m3-title','m4-title'].forEach(function (id) {
        var el = document.querySelector('[data-zw-id="' + id + '"]');
        if (el) el.textContent = master;
      });
      btn.textContent = '已同步 4 个尺寸';
      setTimeout(function () { btn.textContent = '同步统一卖点'; }, 1600);
    });
  }
})();
</script>`;
  } else if (templateId === 'landing') {
    bodyHtml = `
<div class="zw-shell">
  <nav data-zw-id="lp-nav" style="display:flex;align-items:center;justify-content:space-between;padding:8px 0 28px;">
    <strong style="font-size:16px;">${safeBrand}</strong>
    <div style="display:flex;gap:12px;align-items:center;">
      <a href="#features" style="color:var(--zw-ds-text-muted);text-decoration:none;font-size:14px;">核心优势</a>
      <a href="#faq" style="color:var(--zw-ds-text-muted);text-decoration:none;font-size:14px;">常见问题</a>
      <a href="#cta" class="zw-btn zw-btn-primary" style="text-decoration:none;padding:8px 14px;">立即开始</a>
    </div>
  </nav>
  <section class="zw-card" data-zw-id="lp-hero" style="padding:calc(44px * var(--zw-ds-density));text-align:center;margin-bottom:24px;">
    <span class="zw-pill" data-zw-id="lp-kicker">新一代品牌视觉与内容工作台</span>
    <h1 data-zw-id="lp-hero-title" style="font-size:calc(var(--zw-ds-fs-base)*2.8);max-width:780px;margin:18px auto 14px;">${safeTitle}</h1>
    <p data-zw-id="lp-hero-desc" style="max-width:620px;margin:0 auto 24px;color:var(--zw-ds-text-muted);font-size:calc(var(--zw-ds-fs-base)*1.12);">${safeBrief}</p>
    <div style="display:flex;justify-content:center;gap:12px;flex-wrap:wrap;">
      <a href="#cta" class="zw-btn zw-btn-primary" style="text-decoration:none;">免费试用方案</a>
      <a href="#features" class="zw-btn zw-btn-ghost" style="text-decoration:none;">查看规范细节</a>
    </div>
  </section>
  <section id="features" class="zw-grid-3" style="display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-bottom:24px;">
    <div class="zw-card" data-zw-id="feat-1"><div class="zw-num" style="color:var(--zw-ds-accent);font-weight:700;margin-bottom:8px;">01</div><h3 style="font-size:18px;margin-bottom:8px;">统一品牌真源</h3><p style="margin:0;color:var(--zw-ds-text-muted);">一份 DESIGN.md 同步约束 UI 页面、演示文稿与视频字幕安全区。</p></div>
    <div class="zw-card" data-zw-id="feat-2"><div class="zw-num" style="color:var(--zw-ds-accent);font-weight:700;margin-bottom:8px;">02</div><h3 style="font-size:18px;margin-bottom:8px;">定点微调零返工</h3><p style="margin:0;color:var(--zw-ds-text-muted);">点击画面任意元素原位打点修改，保留其余结构百分之百不动。</p></div>
    <div class="zw-card" data-zw-id="feat-3"><div class="zw-num" style="color:var(--zw-ds-accent);font-weight:700;margin-bottom:8px;">03</div><h3 style="font-size:18px;margin-bottom:8px;">工程级无损导出</h3><p style="margin:0;color:var(--zw-ds-text-muted);">一键导出离线 HTML、真实可编辑 PPTX、React/Vue 源码包与 MCP 指令。</p></div>
  </section>
  <section id="faq" class="zw-card" data-zw-id="lp-faq" style="margin-bottom:24px;">
    <h2 style="font-size:calc(var(--zw-ds-fs-base)*1.4);margin-bottom:14px;">常见问题</h2>
    <details open style="padding:10px 0;border-bottom:1px solid var(--zw-ds-border);"><summary style="cursor:pointer;font-weight:600;">导出的 PPTX 可以直接编辑文字和颜色吗？</summary><p style="color:var(--zw-ds-text-muted);margin:8px 0 0;">可以。导出文件遵循标准 OpenXML 结构，所有标题、正文与色块均为原生可编辑对象。</p></details>
    <details style="padding:10px 0;"><summary style="cursor:pointer;font-weight:600;">零 LLM 密钥时是否仍可调整视觉风格？</summary><p style="color:var(--zw-ds-text-muted);margin:8px 0 0;">可以。AI Tweaks 滑块与配色切换完全基于 CSS 变量实时驱动，不消耗任何模型 Token。</p></details>
  </section>
  <section id="cta" class="zw-card" data-zw-id="lp-cta" style="display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;background:var(--zw-ds-primary);color:var(--zw-ds-on-primary);">
    <div><h2 style="font-size:calc(var(--zw-ds-fs-base)*1.4);">立即开启品牌设计提效</h2><p style="margin:6px 0 0;opacity:0.88;">输入邮箱领取离线设计规范模板包</p></div>
    <form id="lead-form" style="display:flex;gap:8px;flex-wrap:wrap;">
      <input id="lead-email" type="email" required placeholder="输入工作邮箱" aria-label="工作邮箱" style="padding:10px 14px;border-radius:var(--zw-ds-r-md);border:none;min-width:220px;font-family:inherit;" />
      <button type="submit" class="zw-btn zw-btn-accent">获取规范包</button>
    </form>
  </section>
</div>`;
    inlineScript = `<script>
(function () {
  var form = document.getElementById('lead-form');
  if (form) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var btn = form.querySelector('button');
      if (btn) btn.textContent = '已登记（本地演示）';
    });
  }
})();
</script>`;
  } else if (templateId === 'social-pack') {
    bodyHtml = `
<div class="zw-shell">
  <header data-zw-id="social-header" style="display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:22px;">
    <div>
      <span class="zw-pill">${safeBrand} · 社媒多图套装</span>
      <h1 data-zw-id="social-title" style="font-size:calc(var(--zw-ds-fs-base)*2.0);margin-top:8px;">${safeTitle}</h1>
      <p data-zw-id="social-sub" style="margin:6px 0 0;color:var(--zw-ds-text-muted);">${safeBrief}</p>
    </div>
    <div style="display:flex;gap:8px;">
      <button type="button" class="zw-btn zw-btn-ghost" id="sp-prev" aria-label="上一张卡片">上一张</button>
      <span class="zw-pill zw-num" id="sp-counter">1 / 4</span>
      <button type="button" class="zw-btn zw-btn-primary" id="sp-next" aria-label="下一张卡片">下一张</button>
    </div>
  </header>
  <section class="zw-grid-4" data-zw-id="social-grid" style="display:grid;grid-template-columns:repeat(4,1fr);gap:16px;">
    <article class="zw-card sp-card" data-idx="0" data-zw-id="social-card-1" style="aspect-ratio:3/4;display:flex;flex-direction:column;justify-content:space-between;background:var(--zw-ds-primary);color:var(--zw-ds-on-primary);cursor:pointer;">
      <div style="display:flex;justify-content:space-between;font-size:12px;opacity:0.85;"><span>封面 · 01</span><span>3:4</span></div>
      <div>
        <span style="display:inline-block;padding:3px 10px;border-radius:999px;background:var(--zw-ds-accent);color:var(--zw-ds-on-primary);font-size:11px;margin-bottom:12px;">精选企划</span>
        <h2 style="font-size:24px;line-height:1.2;">${safeTitle}</h2>
        <p style="font-size:13px;opacity:0.88;margin:10px 0 0;">滑动查看完整 4 张高转化种草卡片</p>
      </div>
      <div style="border-top:1px solid var(--zw-ds-border);opacity:0.75;padding-top:10px;font-size:12px;">${safeBrand}</div>
    </article>
    <article class="zw-card sp-card" data-idx="1" data-zw-id="social-card-2" style="aspect-ratio:3/4;display:flex;flex-direction:column;justify-content:space-between;cursor:pointer;">
      <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--zw-ds-text-subtle);"><span>痛点洞察 · 02</span><span>3:4</span></div>
      <div>
        <div class="zw-num" style="font-size:36px;font-weight:700;color:var(--zw-ds-accent);line-height:1;">78%</div>
        <h3 style="font-size:19px;margin:10px 0 8px;">为什么视觉统一决定转化率？</h3>
        <p style="margin:0;font-size:13px;color:var(--zw-ds-text-muted);">读者在 1.5 秒内判断品牌质感，零散配色与字号会显著降低信任感。</p>
      </div>
      <span class="zw-pill" style="align-self:flex-start;">点击高亮预览</span>
    </article>
    <article class="zw-card sp-card" data-idx="2" data-zw-id="social-card-3" style="aspect-ratio:3/4;display:flex;flex-direction:column;justify-content:space-between;background:var(--zw-ds-surface-muted);cursor:pointer;">
      <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--zw-ds-text-subtle);"><span>核心亮点 · 03</span><span>3:4</span></div>
      <div style="display:grid;gap:10px;">
        <div style="padding:12px;border-radius:var(--zw-ds-r-md);background:var(--zw-ds-surface);border:1px solid var(--zw-ds-border);"><strong style="color:var(--zw-ds-primary);">01 统一真源</strong><p style="margin:4px 0 0;font-size:12px;color:var(--zw-ds-text-muted);">一份 DESIGN.md 驱动图文与视频字幕</p></div>
        <div style="padding:12px;border-radius:var(--zw-ds-r-md);background:var(--zw-ds-surface);border:1px solid var(--zw-ds-border);"><strong style="color:var(--zw-ds-primary);">02 快速出稿</strong><p style="margin:4px 0 0;font-size:12px;color:var(--zw-ds-text-muted);">同风格批量生成 4 联高颜值卡片</p></div>
        <div style="padding:12px;border-radius:var(--zw-ds-r-md);background:var(--zw-ds-surface);border:1px solid var(--zw-ds-border);"><strong style="color:var(--zw-ds-primary);">03 定点微调</strong><p style="margin:4px 0 0;font-size:12px;color:var(--zw-ds-text-muted);">单张文案与色阶实时调整</p></div>
      </div>
      <span style="font-size:12px;color:var(--zw-ds-accent);font-weight:600;">${safeBrand}</span>
    </article>
    <article class="zw-card sp-card" data-idx="3" data-zw-id="social-card-4" style="aspect-ratio:3/4;display:flex;flex-direction:column;justify-content:space-between;border:2px solid var(--zw-ds-primary);cursor:pointer;">
      <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--zw-ds-text-subtle);"><span>行动号召 · 04</span><span>3:4</span></div>
      <div style="text-align:center;">
        <svg viewBox="0 0 120 120" width="92" height="92" role="img" aria-label="品牌徽记"><circle cx="60" cy="60" r="50" fill="none" stroke="var(--zw-ds-primary)" stroke-width="2" stroke-dasharray="6 4"/><circle cx="60" cy="60" r="28" fill="var(--zw-ds-accent)" opacity="0.22"/><path d="M46 60 L56 70 L76 48" fill="none" stroke="var(--zw-ds-primary)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <h3 style="font-size:20px;margin:12px 0 6px;">收藏这份高转化模板</h3>
        <p style="margin:0;font-size:13px;color:var(--zw-ds-text-muted);">评论区留下你的行业，生成专属品牌套装</p>
      </div>
      <button type="button" class="zw-btn zw-btn-accent" style="width:100%;" aria-label="复制爆款配文">复制发布配文</button>
    </article>
  </section>
</div>`;
    inlineScript = `<script>
(function () {
  var cur = 0;
  var cards = Array.prototype.slice.call(document.querySelectorAll('.sp-card'));
  var counter = document.getElementById('sp-counter');
  function sync() {
    cards.forEach(function (c, i) {
      c.style.outline = i === cur ? '3px solid var(--zw-ds-accent)' : 'none';
      c.style.outlineOffset = '3px';
      c.style.transform = i === cur ? 'translateY(-4px)' : '';
    });
    if (counter) counter.textContent = (cur + 1) + ' / ' + cards.length;
  }
  cards.forEach(function (c, i) { c.addEventListener('click', function () { cur = i; sync(); }); });
  var prev = document.getElementById('sp-prev');
  var next = document.getElementById('sp-next');
  if (prev) prev.addEventListener('click', function () { cur = (cur - 1 + cards.length) % cards.length; sync(); });
  if (next) next.addEventListener('click', function () { cur = (cur + 1) % cards.length; sync(); });
  sync();
})();
</script>`;
  } else if (templateId === 'poster') {
    bodyHtml = `
<div class="zw-shell" style="max-width:760px;">
  <article data-zw-id="poster-canvas" style="position:relative;overflow:hidden;border-radius:var(--zw-ds-r-xl);background:var(--zw-ds-primary);color:var(--zw-ds-on-primary);padding:calc(48px * var(--zw-ds-density));min-height:680px;display:flex;flex-direction:column;justify-content:space-between;box-shadow:var(--zw-ds-shadow-lg);">
    <svg viewBox="0 0 600 600" style="position:absolute;right:-120px;top:-80px;width:440px;height:440px;opacity:0.18;pointer-events:none;" aria-hidden="true">
      <circle cx="300" cy="300" r="240" fill="none" stroke="currentColor" stroke-width="2"/>
      <circle cx="300" cy="300" r="175" fill="none" stroke="var(--zw-ds-accent)" stroke-width="32"/>
      <circle cx="300" cy="300" r="88" fill="currentColor"/>
    </svg>
    <header style="display:flex;justify-content:space-between;align-items:center;position:relative;z-index:1;">
      <span class="zw-num" style="letter-spacing:0.16em;font-size:12px;text-transform:uppercase;opacity:0.9;">${safeBrand}</span>
      <span class="zw-num" style="padding:5px 12px;border-radius:999px;background:var(--zw-ds-accent);color:var(--zw-ds-on-primary);font-size:12px;font-weight:600;">2026 年度特展</span>
    </header>
    <main style="position:relative;z-index:1;margin:48px 0;">
      <div data-zw-id="poster-kicker" style="font-size:14px;letter-spacing:0.18em;text-transform:uppercase;color:var(--zw-ds-accent);font-weight:700;margin-bottom:16px;">KEYNOTE &amp; LAUNCH EVENT</div>
      <h1 data-zw-id="poster-title" style="font-size:calc(var(--zw-ds-fs-base)*3.6);line-height:1.06;letter-spacing:-0.03em;max-width:560px;">${safeTitle}</h1>
      <p data-zw-id="poster-desc" style="font-size:calc(var(--zw-ds-fs-base)*1.18);line-height:1.68;max-width:500px;margin:20px 0 0;opacity:0.88;">${safeBrief}</p>
    </main>
    <footer data-zw-id="poster-meta" style="position:relative;z-index:1;display:grid;grid-template-columns:repeat(3,1fr);gap:16px;padding-top:24px;border-top:1px solid var(--zw-ds-border);">
      <div><div style="font-size:11px;opacity:0.7;letter-spacing:0.08em;">活动日期</div><div class="zw-num" style="font-size:16px;font-weight:700;margin-top:4px;">2026.10.24</div></div>
      <div><div style="font-size:11px;opacity:0.7;letter-spacing:0.08em;">举办地点</div><div style="font-size:16px;font-weight:700;margin-top:4px;">上海 · 西岸艺术中心</div></div>
      <div style="text-align:right;"><button type="button" class="zw-btn zw-btn-accent" id="poster-rsvp" aria-label="立即预约席位">立即预约席位</button></div>
    </footer>
  </article>
</div>`;
    inlineScript = `<script>
(function () {
  var btn = document.getElementById('poster-rsvp');
  if (btn) {
    btn.addEventListener('click', function () {
      btn.textContent = btn.textContent === '已登记席位' ? '立即预约席位' : '已登记席位';
    });
  }
})();
</script>`;
  } else if (templateId === 'pricing') {
    bodyHtml = `
<div class="zw-shell">
  <header data-zw-id="pricing-header" style="text-align:center;max-width:680px;margin:0 auto 28px;">
    <span class="zw-pill">${safeBrand} · 透明定价</span>
    <h1 data-zw-id="pricing-title" style="font-size:calc(var(--zw-ds-fs-base)*2.5);margin:14px 0 10px;">${safeTitle}</h1>
    <p data-zw-id="pricing-sub" style="margin:0 0 18px;color:var(--zw-ds-text-muted);">${safeBrief}</p>
    <div style="display:inline-flex;gap:6px;padding:4px;border-radius:var(--zw-ds-r-pill);background:var(--zw-ds-surface-muted);border:1px solid var(--zw-ds-border);">
      <button type="button" class="zw-btn zw-btn-ghost bill-btn" data-cycle="monthly" aria-label="按月计费" style="padding:6px 16px;border-radius:999px;border:none;">按月付</button>
      <button type="button" class="zw-btn zw-btn-primary bill-btn" data-cycle="yearly" aria-label="按年计费立省20%" style="padding:6px 16px;border-radius:999px;">按年付 · 省 20%</button>
    </div>
  </header>
  <section class="zw-grid-3" data-zw-id="pricing-grid" style="display:grid;grid-template-columns:repeat(3,1fr);gap:18px;align-items:stretch;">
    <article class="zw-card" data-zw-id="plan-starter" style="display:flex;flex-direction:column;">
      <div style="font-size:13px;color:var(--zw-ds-text-muted);font-weight:600;">入门版 Starter</div>
      <div style="margin:14px 0;"><span class="zw-num price-val" data-monthly="¥ 199" data-yearly="¥ 159" style="font-size:38px;font-weight:700;">¥ 159</span><span style="color:var(--zw-ds-text-subtle);font-size:13px;"> / 月</span></div>
      <p style="margin:0 0 18px;font-size:13px;color:var(--zw-ds-text-muted);">适合独立创作者与小型设计团队快速起步。</p>
      <ul style="margin:0 0 24px;padding-left:18px;font-size:13px;line-height:1.9;color:var(--zw-ds-text-muted);flex:1;">
        <li>内置 16 套品牌设计系统</li>
        <li>每日 30 次实时生成与定点修改</li>
        <li>支持单文件 HTML 与 PDF 规范导出</li>
      </ul>
      <button type="button" class="zw-btn zw-btn-ghost" aria-label="选择入门版">选择入门版</button>
    </article>
    <article class="zw-card" data-zw-id="plan-pro" style="display:flex;flex-direction:column;border:2px solid var(--zw-ds-primary);box-shadow:var(--zw-ds-shadow-md);position:relative;">
      <span style="position:absolute;right:18px;top:18px;padding:3px 10px;border-radius:999px;background:var(--zw-ds-accent);color:var(--zw-ds-on-primary);font-size:11px;font-weight:600;">最受欢迎</span>
      <div style="font-size:13px;color:var(--zw-ds-primary);font-weight:700;">专业版 Pro</div>
      <div style="margin:14px 0;"><span class="zw-num price-val" data-monthly="¥ 599" data-yearly="¥ 479" style="font-size:38px;font-weight:700;color:var(--zw-ds-primary);">¥ 479</span><span style="color:var(--zw-ds-text-subtle);font-size:13px;"> / 月</span></div>
      <p style="margin:0 0 18px;font-size:13px;color:var(--zw-ds-text-muted);">适合成长型品牌与全案营销交付团队。</p>
      <ul style="margin:0 0 24px;padding-left:18px;font-size:13px;line-height:1.9;flex:1;">
        <li>无限导入外部 DESIGN.md 品牌规范</li>
        <li>无限次流式创作与 10 类商业模板</li>
        <li>可编辑 PPTX / React / Vue 无损交付</li>
        <li>五维设计自评审与一键自动修复</li>
      </ul>
      <button type="button" class="zw-btn zw-btn-primary" aria-label="立即升级专业版">立即升级专业版</button>
    </article>
    <article class="zw-card" data-zw-id="plan-enterprise" style="display:flex;flex-direction:column;">
      <div style="font-size:13px;color:var(--zw-ds-text-muted);font-weight:600;">企业版 Enterprise</div>
      <div style="margin:14px 0;"><span class="zw-num" style="font-size:34px;font-weight:700;">定制报价</span></div>
      <p style="margin:0 0 18px;font-size:13px;color:var(--zw-ds-text-muted);">面向多品牌集团与私有化安全合规部署。</p>
      <ul style="margin:0 0 24px;padding-left:18px;font-size:13px;line-height:1.9;color:var(--zw-ds-text-muted);flex:1;">
        <li>私有化 LLM 网关与内网白名单</li>
        <li>多团队品牌记忆库与权限审计</li>
        <li>MCP 自动化接入研发与投放系统</li>
      </ul>
      <button type="button" class="zw-btn zw-btn-ghost" aria-label="联系企业顾问">联系企业顾问</button>
    </article>
  </section>
</div>`;
    inlineScript = `<script>
(function () {
  document.querySelectorAll('.bill-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var cycle = btn.getAttribute('data-cycle');
      document.querySelectorAll('.bill-btn').forEach(function (b) {
        b.className = b === btn ? 'zw-btn zw-btn-primary bill-btn' : 'zw-btn zw-btn-ghost bill-btn';
        if (b !== btn) b.style.border = 'none';
        else b.style.border = '';
      });
      document.querySelectorAll('.price-val').forEach(function (el) {
        el.textContent = el.getAttribute('data-' + cycle) || el.textContent;
      });
    });
  });
})();
</script>`;
  } else if (templateId === 'email-edm') {
    bodyHtml = `
<div class="zw-shell" style="max-width:640px;">
  <div class="zw-card" data-zw-id="edm-frame" style="padding:0;overflow:hidden;border-radius:var(--zw-ds-r-xl);">
    <div data-zw-id="edm-hero" style="background:var(--zw-ds-primary);color:var(--zw-ds-on-primary);padding:40px 36px;text-align:center;">
      <span style="display:inline-block;padding:4px 12px;border-radius:999px;background:var(--zw-ds-accent);color:var(--zw-ds-on-primary);font-size:12px;font-weight:600;margin-bottom:14px;">${safeBrand} · 会员专属</span>
      <h1 data-zw-id="edm-title" style="font-size:30px;line-height:1.22;margin:0 0 12px;">${safeTitle}</h1>
      <p data-zw-id="edm-sub" style="margin:0 auto;max-width:460px;font-size:14px;opacity:0.9;">${safeBrief}</p>
    </div>
    <div style="padding:32px 36px;">
      <p style="margin:0 0 18px;font-size:14px;">你好，</p>
      <p style="margin:0 0 22px;font-size:14px;color:var(--zw-ds-text-muted);">我们刚刚完成了本季度核心体验升级。现在，只需粘贴任意一份 DESIGN.md，即可让你的产品页面、海报与演示文稿保持完全一致的高级品牌调性。</p>
      <div style="display:grid;gap:12px;margin-bottom:26px;">
        <div style="padding:14px 16px;border-radius:var(--zw-ds-r-md);background:var(--zw-ds-surface-muted);border-left:3px solid var(--zw-ds-accent);">
          <strong>亮点一 · 16 套顶级设计系统即选即用</strong>
          <p style="margin:4px 0 0;font-size:13px;color:var(--zw-ds-text-muted);">覆盖极简科技、暗夜工具、奢华杂志与医疗健康全场景。</p>
        </div>
        <div style="padding:14px 16px;border-radius:var(--zw-ds-r-md);background:var(--zw-ds-surface-muted);border-left:3px solid var(--zw-ds-primary);">
          <strong>亮点二 · 实时流式预览与无损交付</strong>
          <p style="margin:4px 0 0;font-size:13px;color:var(--zw-ds-text-muted);">边生成边渲染，一键导出真实可编辑 PPTX 与代码包。</p>
        </div>
      </div>
      <div style="text-align:center;">
        <button type="button" class="zw-btn zw-btn-accent" id="edm-cta" aria-label="立即体验新版本" style="padding:12px 28px;font-size:15px;">立即体验新版本</button>
      </div>
    </div>
    <footer style="padding:20px 36px;background:var(--zw-ds-surface-muted);border-top:1px solid var(--zw-ds-border);font-size:12px;color:var(--zw-ds-text-subtle);display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;">
      <span>© 2026 ${safeBrand}</span>
      <span>管理订阅偏好 · 取消订阅</span>
    </footer>
  </div>
</div>`;
    inlineScript = `<script>
(function () {
  var btn = document.getElementById('edm-cta');
  if (btn) {
    btn.addEventListener('click', function () { btn.textContent = '已记录点击事件（本地预览）'; });
  }
})();
</script>`;
  } else if (templateId === 'brand-guide') {
    const colorEntries = Object.entries(tokens.colors).slice(0, 10);
    const swatchesHtml = colorEntries.map(([k, hex]) => `
      <button type="button" class="bg-swatch-btn" data-copy="${escapeHtml(hex)}" aria-label="复制 ${escapeHtml(k)} 色值 ${escapeHtml(hex)}" style="text-align:left;padding:0;border:1px solid var(--zw-ds-border);border-radius:var(--zw-ds-r-md);overflow:hidden;background:var(--zw-ds-surface);cursor:pointer;font-family:inherit;color:var(--zw-ds-text);">
        <div style="height:64px;background:var(--zw-ds-${k.replace(/([A-Z])/g, '-$1').toLowerCase()}, ${escapeHtml(hex)});border-bottom:1px solid var(--zw-ds-border);"></div>
        <div style="padding:10px 12px;"><div style="font-size:12px;font-weight:600;">${escapeHtml(k)}</div><div class="zw-num" style="font-size:11px;color:var(--zw-ds-text-muted);margin-top:2px;">${escapeHtml(hex)}</div></div>
      </button>`).join('');
    bodyHtml = `
<div class="zw-shell">
  <header data-zw-id="bg-header" class="zw-card" style="padding:calc(36px * var(--zw-ds-density));margin-bottom:20px;display:flex;justify-content:space-between;align-items:flex-end;gap:16px;flex-wrap:wrap;">
    <div>
      <span class="zw-pill">${safeBrand} · 品牌设计规范手册</span>
      <h1 data-zw-id="bg-title" style="font-size:calc(var(--zw-ds-fs-base)*2.3);margin:12px 0 8px;">${safeTitle}</h1>
      <p data-zw-id="bg-sub" style="margin:0;color:var(--zw-ds-text-muted);max-width:620px;">${safeBrief}</p>
    </div>
    <span class="zw-pill zw-num" id="copy-toast">点击任意色块复制 Hex</span>
  </header>
  <section class="zw-card" data-zw-id="bg-colors" style="margin-bottom:20px;">
    <h2 style="font-size:calc(var(--zw-ds-fs-base)*1.3);margin-bottom:14px;">01 · 色彩语义令牌</h2>
    <div style="display:grid;grid-template-columns:repeat(5,1fr);gap:12px;">${swatchesHtml}</div>
  </section>
  <section class="zw-grid-2" style="display:grid;grid-template-columns:1.2fr 1fr;gap:16px;">
    <div class="zw-card" data-zw-id="bg-type">
      <h2 style="font-size:calc(var(--zw-ds-fs-base)*1.3);margin-bottom:14px;">02 · 字阶与排版层级</h2>
      <div style="display:grid;gap:12px;">
        <div style="font-family:var(--zw-ds-font-display);font-size:32px;font-weight:700;line-height:1.15;">Display · 品牌主张大标题</div>
        <div style="font-family:var(--zw-ds-font-display);font-size:22px;font-weight:600;">Heading · 模块核心导语</div>
        <div style="font-size:var(--zw-ds-fs-base);color:var(--zw-ds-text-muted);line-height:var(--zw-ds-lh-body);">Body · 正文基准字号 ${tokens.typography.baseSize}px，行高 ${tokens.typography.lineHeightBody}，确保长文舒展清晰。</div>
        <div class="zw-num" style="font-size:13px;color:var(--zw-ds-primary);">Mono · 0123456789 · ¥ 12,480.00 · +24.8%</div>
      </div>
    </div>
    <div class="zw-card" data-zw-id="bg-video">
      <h2 style="font-size:calc(var(--zw-ds-fs-base)*1.3);margin-bottom:14px;">03 · 视频安全区与字幕</h2>
      <div style="position:relative;aspect-ratio:16/9;background:var(--zw-ds-surface-muted);border-radius:var(--zw-ds-r-md);border:1px solid var(--zw-ds-border);overflow:hidden;">
        <div style="position:absolute;top:${tokens.videoSpec.safeMarginTopPct}%;bottom:${tokens.videoSpec.safeMarginBottomPct}%;left:${tokens.videoSpec.safeMarginSidePct}%;right:${tokens.videoSpec.safeMarginSidePct}%;border:1px dashed var(--zw-ds-primary);display:flex;align-items:flex-end;justify-content:center;padding:8px;">
          <span style="background:var(--zw-ds-subtitle-bg);color:var(--zw-ds-subtitle-color);padding:5px 12px;border-radius:6px;font-size:12px;">字幕示例：保持品牌视觉高度统一</span>
        </div>
      </div>
      <div class="zw-num" style="margin-top:10px;font-size:12px;color:var(--zw-ds-text-muted);">上 ${tokens.videoSpec.safeMarginTopPct}% · 下 ${tokens.videoSpec.safeMarginBottomPct}% · 左右 ${tokens.videoSpec.safeMarginSidePct}% · 单行最多 ${tokens.videoSpec.maxCharsPerLine} 字</div>
    </div>
  </section>
</div>`;
    inlineScript = `<script>
(function () {
  var toast = document.getElementById('copy-toast');
  document.querySelectorAll('.bg-swatch-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var val = btn.getAttribute('data-copy');
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(val).catch(function () {});
      }
      if (toast) toast.textContent = '已复制：' + val;
    });
  });
})();
</script>`;
  } else {
    // 默认 prototype：Web/App 交互原型
    bodyHtml = `
<div class="zw-shell">
  <header data-zw-id="proto-header" style="display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:20px;">
    <div>
      <span class="zw-pill" data-zw-id="proto-brand">${safeBrand} · 交互原型</span>
      <h1 data-zw-id="proto-title" style="font-size:calc(var(--zw-ds-fs-base)*2.0);margin-top:8px;">${safeTitle}</h1>
      <p data-zw-id="proto-sub" style="margin:6px 0 0;color:var(--zw-ds-text-muted);">${safeBrief}</p>
    </div>
    <button type="button" class="zw-btn zw-btn-primary" id="new-item-btn" aria-label="新建方案卡片">新建提案</button>
  </header>
  <div data-zw-id="proto-toolbar" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:16px;">
    <div style="display:flex;gap:8px;">
      <button type="button" class="zw-btn zw-btn-primary tab-btn" data-tab="all" style="padding:7px 14px;">全部</button>
      <button type="button" class="zw-btn zw-btn-ghost tab-btn" data-tab="review" style="padding:7px 14px;">待评审</button>
      <button type="button" class="zw-btn zw-btn-ghost tab-btn" data-tab="done" style="padding:7px 14px;">已定稿</button>
    </div>
    <input id="search-input" type="search" placeholder="筛选模块名称..." aria-label="筛选模块名称" style="padding:8px 12px;border-radius:var(--zw-ds-r-md);border:1px solid var(--zw-ds-border);background:var(--zw-ds-surface);color:var(--zw-ds-text);font-family:inherit;min-width:220px;" />
  </div>
  <section id="card-grid" class="zw-grid-3" data-zw-id="proto-grid" style="display:grid;grid-template-columns:repeat(3,1fr);gap:16px;"></section>
</div>
<aside id="detail-drawer" class="zw-card" style="position:fixed;right:20px;bottom:20px;width:320px;display:none;box-shadow:var(--zw-ds-shadow-lg);z-index:50;">
  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
    <strong id="drawer-title">详情预览</strong>
    <button type="button" class="zw-btn zw-btn-ghost" id="drawer-close" style="padding:4px 10px;">关闭</button>
  </div>
  <p id="drawer-desc" style="margin:0 0 12px;color:var(--zw-ds-text-muted);font-size:13px;"></p>
  <button type="button" class="zw-btn zw-btn-accent" id="drawer-approve" style="width:100%;">标记为已定稿</button>
</aside>`;
    inlineScript = `<script>
(function () {
  var items = [
    { id: 1, title: '首页视觉定调', status: 'done', score: 47, desc: '主辅色对比度达标，衬线标题与正文层次清晰。' },
    { id: 2, title: '数据总览看板', status: 'review', score: 43, desc: '待核验移动端 9:16 视口下图表标签间距。' },
    { id: 3, title: '活动转化落地页', status: 'review', score: 45, desc: '已对齐品牌赤红行动点与 FAQ 手风琴交互。' }
  ];
  var activeTab = 'all';
  var selectedId = null;
  function render() {
    var kw = (document.getElementById('search-input').value || '').trim().toLowerCase();
    var filtered = items.filter(function (it) {
      if (activeTab !== 'all' && it.status !== activeTab) return false;
      if (kw && it.title.toLowerCase().indexOf(kw) === -1) return false;
      return true;
    });
    document.getElementById('card-grid').innerHTML = filtered.map(function (it) {
      var badge = it.status === 'done' ? '已定稿' : '待评审';
      return '<article class="zw-card" data-zw-id="proto-card-' + it.id + '" style="cursor:pointer;" data-id="' + it.id + '">'
        + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">'
        + '<span class="zw-pill">' + badge + '</span><span class="zw-num" style="color:var(--zw-ds-primary);font-weight:700;">' + it.score + '/50</span></div>'
        + '<h3 style="font-size:17px;margin-bottom:8px;">' + it.title + '</h3>'
        + '<p style="margin:0;color:var(--zw-ds-text-muted);font-size:13px;">' + it.desc + '</p></article>';
    }).join('') || '<div class="zw-card" style="grid-column:1/-1;text-align:center;color:var(--zw-ds-text-muted);">未匹配到相关提案</div>';
    document.querySelectorAll('#card-grid [data-id]').forEach(function (card) {
      card.addEventListener('click', function () {
        selectedId = Number(card.getAttribute('data-id'));
        var found = items.find(function (x) { return x.id === selectedId; });
        if (!found) return;
        document.getElementById('drawer-title').textContent = found.title;
        document.getElementById('drawer-desc').textContent = found.desc;
        document.getElementById('detail-drawer').style.display = 'block';
      });
    });
  }
  document.querySelectorAll('.tab-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      activeTab = btn.getAttribute('data-tab');
      document.querySelectorAll('.tab-btn').forEach(function (b) {
        b.className = b === btn ? 'zw-btn zw-btn-primary tab-btn' : 'zw-btn zw-btn-ghost tab-btn';
      });
      render();
    });
  });
  document.getElementById('search-input').addEventListener('input', render);
  document.getElementById('drawer-close').addEventListener('click', function () { document.getElementById('detail-drawer').style.display = 'none'; });
  document.getElementById('drawer-approve').addEventListener('click', function () {
    var found = items.find(function (x) { return x.id === selectedId; });
    if (found) { found.status = 'done'; render(); document.getElementById('detail-drawer').style.display = 'none'; }
  });
  document.getElementById('new-item-btn').addEventListener('click', function () {
    items.unshift({ id: Date.now(), title: '新增模块 #' + (items.length + 1), status: 'review', score: 42, desc: '由画布新建的提案模块，等待五维自评审。' });
    render();
  });
  render();
})();
</script>`;
  }

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle} · ZaoWu Design Studio</title>
  <style>
${styles}
  </style>
</head>
<body>
${bodyHtml}
${inlineScript}
${bridge}
</body>
</html>
`;
}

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

function calcHexRelativeLuminance(hex) {
  const m = String(hex || '').trim().match(/^#?([0-9a-fA-F]{6})$/);
  if (!m) return 0.5;
  const n = parseInt(m[1], 16);
  const toLinear = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const r = toLinear((n >> 16) & 255);
  const g = toLinear((n >> 8) & 255);
  const b = toLinear(n & 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function extractVisiblePlainText(html = '') {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractBriefKeywords(brief = '') {
  const cleaned = String(brief || '')
    .replace(/https?:\/\/[^\s"'<>]+/gi, ' ')
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9\s]/g, ' ');
  const stopWords = new Set(['设计', '一个', '一份', '一套', '帮我', '参考', '制作', '生成', '页面', '官网', '海报', '原型', '使用', '需要', '进行', '以及', '我们']);
  const tokens = [];
  for (const part of cleaned.split(/\s+/)) {
    const p = part.trim();
    if (!p || p.length < 2) continue;
    if (/^[a-zA-Z0-9]+$/.test(p)) {
      if (p.length >= 3 && !stopWords.has(p.toLowerCase())) tokens.push(p.toLowerCase());
    } else {
      // 中文按 2~4 字片段切词提取核心业务词
      if (p.length <= 6 && !stopWords.has(p)) {
        tokens.push(p);
      } else {
        for (let i = 0; i <= p.length - 2 && tokens.length < 12; i += 2) {
          const seg = p.slice(i, i + 2);
          if (!stopWords.has(seg)) tokens.push(seg);
        }
      }
    }
  }
  return Array.from(new Set(tokens)).slice(0, 8);
}

/**
 * 真实可验证的五维设计自评审门禁（满分 50 分，零保底注水）。
 */
function evaluateDesignArtifact({ html = '', tokens = {}, rawTokens = null, designMd = '', brief = '', targetUrl = '' } = {}) {
  const src = String(html || '').trim();
  const hasContent = src.length >= 40;
  const effectiveRawTokens = rawTokens && typeof rawTokens === 'object' ? rawTokens : (tokens && typeof tokens === 'object' ? tokens : {});
  const hasRealTokens = Boolean(effectiveRawTokens?.colors && Object.keys(effectiveRawTokens.colors).length > 0);
  const norm = normalizeTokens(tokens || {});
  const contrast = validateTokenContrast(norm);
  const issues = [];

  const bodyOnly = src.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<script[\s\S]*?<\/script>/gi, '');
  const plainText = extractVisiblePlainText(src);

  // 1. 品牌 Token 覆盖（0-10，零保底）
  let tokenScore = 0;
  if (hasContent) {
    const varRefs = (src.match(/var\(--zw-ds-/g) || []).length;
    const inlineHexCount = (bodyOnly.match(/#[0-9a-fA-F]{3,6}\b/g) || []).length;
    if (varRefs >= 2) tokenScore += 3;
    if (varRefs >= 8) tokenScore += 2;
    if (varRefs >= 16) tokenScore += 2;
    if (hasRealTokens) tokenScore += 2;
    if (inlineHexCount === 0 && (String(designMd || '').includes('zaowu-tokens') || varRefs >= 4)) tokenScore += 1;
    if (inlineHexCount > 0) {
      tokenScore = Math.max(0, tokenScore - Math.min(4, inlineHexCount));
      issues.push({
        id: 'inline-hex',
        dimension: 'tokenConsistency',
        severity: 'warning',
        message: `正文模板中检测到 ${inlineHexCount} 处内联硬编码色值，建议收敛为 CSS 变量令牌。`,
        fixAction: 'tokenize-colors',
      });
    }
    if (varRefs === 0) {
      issues.push({
        id: 'missing-token-vars',
        dimension: 'tokenConsistency',
        severity: 'error',
        message: 'HTML 中未引用任何 --zw-ds-* 品牌令牌变量，无法支持全局换肤。',
        fixAction: 'tokenize-colors',
      });
    }
  } else {
    issues.push({
      id: 'empty-html',
      dimension: 'tokenConsistency',
      severity: 'error',
      message: '当前设计稿 HTML 为空或内容不足，无法通过质量审计。',
    });
  }
  tokenScore = Math.max(0, Math.min(10, tokenScore));

  // 2. 语义结构与信息层级（0-10，不偏向任何造物私有 class 名）
  let hierarchyScore = 0;
  if (hasContent) {
    const hasH1 = /<h1\b/i.test(src);
    const hasSubHeading = /<h[23]\b/i.test(src);
    const hasLandmarks = /<(?:header|main|section|article|nav|footer)\b/i.test(src);
    const hasInteractiveCta = /<(?:button|a\s+[^>]*href=|form\b)/i.test(src);
    const hasParagraphOrList = /<(?:p|ul|ol|dl|table)\b/i.test(src);
    if (hasH1) hierarchyScore += 3;
    if (hasSubHeading) hierarchyScore += 2;
    if (hasLandmarks) hierarchyScore += 2;
    if (hasInteractiveCta) hierarchyScore += 2;
    if (hasParagraphOrList) hierarchyScore += 1;
    if (!hasH1) {
      issues.push({
        id: 'missing-h1',
        dimension: 'visualHierarchy',
        severity: 'warning',
        message: '缺少清晰的一级标题 <h1>，首屏视觉锚点不够突出。',
        fixAction: 'ensure-heading-meta',
      });
    }
  }
  hierarchyScore = Math.max(0, Math.min(10, hierarchyScore));

  // 3. 布局与可访问性健康度（0-10）
  let layoutScore = 0;
  if (hasContent) {
    const hasViewportMeta = /<meta[^>]+name=["']viewport["']/i.test(src);
    const hasGridOrFlex = /display\s*:\s*(?:grid|flex)/i.test(src);
    const hasResponsive = /@media\s*\([^)]*(?:max-width|min-width)|clamp\s*\(|minmax\s*\(/i.test(src);
    const hasLineHeight = /line-height\s*:/i.test(src);
    const hasA11yAttrs = /(?:aria-label|alt)=["'][^"']+["']/i.test(src);
    const contrastGood = contrast.score >= 80;
    const hasRiskyFixedWidth = /width\s*:\s*(?:1[4-9]\d{2}|[2-9]\d{3})px/i.test(src);
    if (hasViewportMeta) layoutScore += 2;
    if (hasGridOrFlex) layoutScore += 2;
    if (hasResponsive) layoutScore += 2;
    if (hasLineHeight) layoutScore += 1;
    if (hasA11yAttrs) layoutScore += 1;
    if (contrastGood) layoutScore += 2;
    if (hasRiskyFixedWidth) {
      layoutScore = Math.max(0, layoutScore - 2);
      issues.push({
        id: 'fixed-wide-width',
        dimension: 'layoutAlignment',
        severity: 'warning',
        message: '检测到超大固定像素宽度声明，可能导致窄屏水平溢出。',
      });
    }
    if (!hasViewportMeta) {
      issues.push({
        id: 'missing-viewport',
        dimension: 'layoutAlignment',
        severity: 'warning',
        message: '缺少 <meta name="viewport"> 响应式视口声明。',
        fixAction: 'ensure-heading-meta',
      });
    }
    if (!contrastGood) {
      issues.push({
        id: 'low-contrast',
        dimension: 'layoutAlignment',
        severity: 'error',
        message: `WCAG 对比度合规分仅 ${contrast.score}%，建议调整文本色或主色提高可读性。`,
        fixAction: 'boost-contrast',
      });
    }
  }
  layoutScore = Math.max(0, Math.min(10, layoutScore));

  // 4. 交互与活产物就绪度（0-10，不再给系统注入的 data-zw-bridge 白送分）
  let interactScore = 0;
  if (hasContent) {
    const dataZwIds = (src.match(/data-zw-id=/g) || []).length;
    const interactiveEls = (src.match(/<(?:button|input|select|textarea|details|a\s+[^>]*href=)/gi) || []).length;
    const userScriptHtml = src.replace(/<script[^>]*data-zw-bridge="1"[\s\S]*?<\/script>/gi, '');
    const hasBehavior = /addEventListener|onclick=|window\.__timelines|@keyframes|transition\s*:/i.test(userScriptHtml);
    const hasAria = /aria-label=/i.test(src);
    if (dataZwIds >= 2) interactScore += 2;
    if (dataZwIds >= 6) interactScore += 2;
    if (interactiveEls >= 2) interactScore += 2;
    if (hasBehavior) interactScore += 3;
    if (hasAria) interactScore += 1;
    if (!hasAria && interactiveEls > 0) {
      issues.push({
        id: 'missing-aria',
        dimension: 'interactivity',
        severity: 'info',
        message: '部分交互元素缺少 aria-label 无障碍标注，可一键补齐。',
        fixAction: 'add-aria',
      });
    }
  }
  interactScore = Math.max(0, Math.min(10, interactScore));

  // 5. 需求覆盖与内容真实度（0-10，必须读取真实 HTML 文本）
  let contentScore = 0;
  if (hasContent && plainText.length >= 20) {
    if (plainText.length >= 40) contentScore += 2;
    if (plainText.length >= 160) contentScore += 2;
    const hasTypographyScale = /font-size\s*:/i.test(src) && /(?:border-radius|box-shadow)/i.test(src);
    if (hasTypographyScale) contentScore += 2;

    const briefKeywords = extractBriefKeywords(brief);
    if (briefKeywords.length > 0) {
      const lowerPlain = plainText.toLowerCase();
      const hits = briefKeywords.filter((kw) => lowerPlain.includes(kw.toLowerCase())).length;
      const ratio = hits / briefKeywords.length;
      if (ratio >= 0.5) contentScore += 4;
      else if (ratio >= 0.25) contentScore += 2;
      else if (hits >= 1) contentScore += 1;
      else {
        issues.push({
          id: 'brief-mismatch',
          dimension: 'contentFidelity',
          severity: 'warning',
          message: '页面文案与用户输入需求关键词重合度偏低，请检查是否偏题。',
        });
      }
    } else if (plainText.length >= 80) {
      // 无显式 brief 时按真实内容丰富度评分
      contentScore += 3;
    }

    // 检测到明显占位死文案直接扣分
    const placeholderHits = (plainText.match(/lorem ipsum|上海\s*·\s*西岸艺术中心|TODO|TBD|参考\s*https?:\/\/www\b/gi) || []).length;
    if (placeholderHits > 0) {
      contentScore = Math.max(0, contentScore - Math.min(5, placeholderHits * 3));
      issues.push({
        id: 'placeholder-copy',
        dimension: 'contentFidelity',
        severity: 'error',
        message: `检测到 ${placeholderHits} 处硬编码占位文案或残缺 URL，需替换为真实业务内容。`,
      });
    }
  } else if (hasContent) {
    issues.push({
      id: 'thin-content',
      dimension: 'contentFidelity',
      severity: 'warning',
      message: '页面可见文本内容过少，信息表达不完整。',
    });
  }
  contentScore = Math.max(0, Math.min(10, contentScore));

  const dimensions = [
    { key: 'tokenConsistency', label: '品牌 Token 覆盖', score: tokenScore, max: 10 },
    { key: 'visualHierarchy', label: '语义结构与信息层级', score: hierarchyScore, max: 10 },
    { key: 'layoutAlignment', label: '布局与可访问性健康度', score: layoutScore, max: 10 },
    { key: 'interactivity', label: '交互与活产物就绪度', score: interactScore, max: 10 },
    { key: 'contentFidelity', label: '需求覆盖与内容真实度', score: contentScore, max: 10 },
  ];
  const totalScore = dimensions.reduce((sum, d) => sum + d.score, 0);

  return {
    totalScore,
    score: totalScore,
    maxScore: 50,
    grade: totalScore >= 44 ? '卓越' : totalScore >= 36 ? '良好' : totalScore >= 26 ? '合格' : '待优化',
    contrast,
    targetUrl: targetUrl || '',
    dimensions,
    issues,
    reviewedAt: new Date().toISOString(),
  };
}

function calcWcagContrastRatio(hexA, hexB) {
  const l1 = calcHexRelativeLuminance(hexA);
  const l2 = calcHexRelativeLuminance(hexB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function applyAutoFixes(html, tokens) {
  let fixedHtml = String(html || '');
  const nextTokens = normalizeTokens(tokens);
  const appliedFixes = [];

  // 1. 精确逐对 WCAG 对比度修复（按主色/背景相对亮度智能选择深字或白字，严禁盲目改白）
  const onPrimaryRatio = calcWcagContrastRatio(nextTokens.colors.primary, nextTokens.colors.onPrimary);
  if (onPrimaryRatio < 4.5) {
    const darkRatio = calcWcagContrastRatio(nextTokens.colors.primary, '#18181B');
    const lightRatio = calcWcagContrastRatio(nextTokens.colors.primary, '#FFFFFF');
    const idealOnPrimary = darkRatio >= lightRatio ? '#18181B' : '#FFFFFF';
    if (nextTokens.colors.onPrimary.toUpperCase() !== idealOnPrimary) {
      nextTokens.colors.onPrimary = idealOnPrimary;
      fixedHtml = updateRootCssVar(fixedHtml, '--zw-ds-on-primary', idealOnPrimary);
      appliedFixes.push(`提升主色按钮反色文字对比度为 ${idealOnPrimary}`);
    }
  }
  const bodyTextRatio = calcWcagContrastRatio(nextTokens.colors.bg, nextTokens.colors.text);
  if (bodyTextRatio < 4.5) {
    const darkRatio = calcWcagContrastRatio(nextTokens.colors.bg, '#18181B');
    const lightRatio = calcWcagContrastRatio(nextTokens.colors.bg, '#F4F6FB');
    const idealText = darkRatio >= lightRatio ? '#18181B' : '#F4F6FB';
    nextTokens.colors.text = idealText;
    fixedHtml = updateRootCssVar(fixedHtml, '--zw-ds-text', idealText);
    appliedFixes.push(`提升正文与背景对比度（文本色调整为 ${idealText}）`);
  }

  // 2. tokenize-colors：将正文内联 style 中匹配品牌色板的硬编码 Hex 替换为 CSS 变量
  const colorVarPairs = [
    [nextTokens.colors.primary, 'var(--zw-ds-primary)'],
    [nextTokens.colors.accent, 'var(--zw-ds-accent)'],
    [nextTokens.colors.bg, 'var(--zw-ds-bg)'],
    [nextTokens.colors.surface, 'var(--zw-ds-surface)'],
    [nextTokens.colors.text, 'var(--zw-ds-text)'],
    [nextTokens.colors.textMuted, 'var(--zw-ds-text-muted)'],
    [nextTokens.colors.border, 'var(--zw-ds-border)'],
  ];
  let tokenizedCount = 0;
  fixedHtml = fixedHtml.replace(/\bstyle=(["'])([^"']*)\1/gi, (full, quote, styleContent) => {
    let nextStyle = styleContent;
    for (const [hex, varExpr] of colorVarPairs) {
      if (!hex) continue;
      const re = new RegExp(escapeRegExp(hex), 'gi');
      if (re.test(nextStyle)) {
        nextStyle = nextStyle.replace(re, varExpr);
        tokenizedCount += 1;
      }
    }
    return `style=${quote}${nextStyle}${quote}`;
  });
  if (tokenizedCount > 0) {
    appliedFixes.push(`收敛 ${tokenizedCount} 处正文硬编码色值为品牌 CSS 变量`);
  }

  // 3. ensure-heading-meta：补齐 meta viewport 与一级标题 <h1>
  if (!/<meta[^>]+name=["']viewport["']/i.test(fixedHtml) && /<head[^>]*>/i.test(fixedHtml)) {
    fixedHtml = fixedHtml.replace(/<head[^>]*>/i, (m) => `${m}\n<meta name="viewport" content="width=device-width, initial-scale=1.0" />`);
    appliedFixes.push('补齐响应式 <meta name="viewport"> 声明');
  }
  if (!/<h1\b/i.test(fixedHtml)) {
    if (/<h2\b([^>]*)>([\s\S]*?)<\/h2>/i.test(fixedHtml)) {
      fixedHtml = fixedHtml.replace(/<h2\b([^>]*)>([\s\S]*?)<\/h2>/i, '<h1$1>$2</h1>');
      appliedFixes.push('将首个二级标题升级为语义化 <h1> 主锚点');
    } else if (/<body[^>]*>/i.test(fixedHtml)) {
      const titleM = fixedHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const h1Text = titleM ? titleM[1].trim() : '品牌设计稿';
      fixedHtml = fixedHtml.replace(/<body[^>]*>/i, (m) => `${m}\n<header><h1 data-zw-id="auto-hero-title">${escapeHtml(h1Text)}</h1></header>`);
      appliedFixes.push('补齐首屏语义化 <h1> 标题锚点');
    }
  }

  // 4. 为无 aria-label 的 button 补齐基础可读标注
  const beforeAria = fixedHtml;
  fixedHtml = fixedHtml.replace(/<button(?![^>]*aria-label=)([^>]*)>([^<]+)<\/button>/gi, (m, attrs, text) => {
    const clean = text.trim();
    if (!clean) return m;
    return `<button${attrs} aria-label="${escapeHtml(clean)}">${text}</button>`;
  });
  if (fixedHtml !== beforeAria) {
    appliedFixes.push('补齐按钮 aria-label 无障碍标注');
  }

  // 5. 若缺少行高约束则补充
  if (!/line-height\s*:/i.test(fixedHtml) && fixedHtml.includes('</style>')) {
    fixedHtml = fixedHtml.replace('</style>', 'body { line-height: var(--zw-ds-lh-body, 1.6); }\n</style>');
    appliedFixes.push('注入全局正文行高规范');
  }

  // 6. 确保存在响应式规则
  if (!/@media\s*\(max-width/i.test(fixedHtml) && fixedHtml.includes('</style>')) {
    fixedHtml = fixedHtml.replace('</style>', '@media (max-width: 760px) { body { padding: 16px; } }\n</style>');
    appliedFixes.push('补充移动端响应式断点');
  }

  return { html: fixedHtml, tokens: nextTokens, appliedFixes };
}

function extractDocumentStructureFromHtml(html = '', meta = {}) {
  const src = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '');
  const cleanText = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();

  const h1Match = src.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const heroTitle = cleanText(h1Match?.[1]) || String(meta.title || 'ZaoWu Design');

  const paragraphs = [];
  const pRe = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  let pm;
  while ((pm = pRe.exec(src)) !== null && paragraphs.length < 16) {
    const t = cleanText(pm[1]);
    if (t && t.length >= 4) paragraphs.push(t);
  }
  const heroSubtitle = paragraphs[0] || String(meta.brief || '');

  const buttons = [];
  const btnRe = /<(?:button|a)\b[^>]*>([\s\S]*?)<\/(?:button|a)>/gi;
  let bm;
  while ((bm = btnRe.exec(src)) !== null && buttons.length < 8) {
    const t = cleanText(bm[1]);
    if (t && t.length >= 2 && t.length <= 28 && !buttons.includes(t)) buttons.push(t);
  }

  const sections = [];
  const secRe = /<(?:section|article)\b[^>]*>([\s\S]*?)<\/(?:section|article)>/gi;
  let sm;
  while ((sm = secRe.exec(src)) !== null && sections.length < 8) {
    const block = sm[1];
    const headM = block.match(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i);
    const secTitle = cleanText(headM?.[1]);
    const secBullets = [];
    const itemRe = /<(?:p|li|h3|h4)\b[^>]*>([\s\S]*?)<\/(?:p|li|h3|h4)>/gi;
    let im;
    while ((im = itemRe.exec(block)) !== null && secBullets.length < 4) {
      const txt = cleanText(im[1]);
      if (txt && txt.length >= 4 && txt !== secTitle && !secBullets.includes(txt)) {
        secBullets.push(txt.slice(0, 120));
      }
    }
    if (secTitle || secBullets.length > 0) {
      sections.push({
        title: secTitle || `核心模块 ${sections.length + 1}`,
        bullets: secBullets.length > 0 ? secBullets : [heroSubtitle || heroTitle],
      });
    }
  }

  if (sections.length === 0) {
    const headings = [];
    const hRe = /<h[23]\b[^>]*>([\s\S]*?)<\/h[23]>/gi;
    let hm;
    while ((hm = hRe.exec(src)) !== null && headings.length < 6) {
      const t = cleanText(hm[1]);
      if (t) headings.push(t);
    }
    if (headings.length > 0 || paragraphs.length > 1) {
      sections.push({
        title: headings[0] || '核心要点',
        bullets: (paragraphs.slice(1, 5).length > 0 ? paragraphs.slice(1, 5) : headings.slice(0, 4)).map((s) => s.slice(0, 120)),
      });
    }
  }

  return {
    heroTitle,
    heroSubtitle,
    buttons: buttons.length > 0 ? buttons : ['开始体验'],
    sections,
  };
}

/**
 * 构建真实可编辑的 OpenXML PPTX（基于 JSZip）。
 * 16:9 宽屏画布（12192000 x 6858000 EMU），从当前真实 HTML 提取页面结构生成可编辑幻灯片与色板页。
 */
async function buildRealPptxBuffer({ title, brief, designSystem, templateId, html = '' }) {
  const JSZip = loadJSZip();
  const zip = new JSZip();
  const tokens = normalizeTokens(designSystem?.tokens || {});
  const c = tokens.colors;
  const bgHex = hexNoHash(c.bg, 'F6F6F4');
  const surfaceHex = hexNoHash(c.surface, 'FFFFFF');
  const textHex = hexNoHash(c.text, '18181B');
  const mutedHex = hexNoHash(c.textMuted, '52525B');
  const primaryHex = hexNoHash(c.primary, '2C6E69');
  const accentHex = hexNoHash(c.accent, 'D9774F');
  const onPrimaryHex = hexNoHash(c.onPrimary, 'FFFFFF');

  const docStruct = extractDocumentStructureFromHtml(html, { title, brief });
  const deckSlides = [];
  if (String(html || '').trim().length >= 40) {
    deckSlides.push({
      layout: 'cover',
      kicker: `${designSystem?.name || 'DESIGN STUDIO'} · LIVE ARTIFACT`,
      title: docStruct.heroTitle,
      subtitle: docStruct.heroSubtitle,
      meta: `模板类型：${templateId || 'prototype'} · 交互动作：${docStruct.buttons.slice(0, 3).join(' / ')}`,
    });
    docStruct.sections.slice(0, 5).forEach((sec, idx) => {
      deckSlides.push({
        layout: 'bullets',
        kicker: `SECTION 0${idx + 1}`,
        title: sec.title,
        bullets: sec.bullets.slice(0, 4),
      });
    });
  } else {
    deckSlides.push({
      layout: 'cover',
      kicker: `${designSystem?.name || 'DESIGN STUDIO'} · DECK`,
      title: title || 'ZaoWu Design Deck',
      subtitle: brief || '',
      meta: `模板类型：${templateId || 'deck'}`,
    });
  }
  // 追加一页真实 Token 色板规范页，确保 PPTX 与设计系统无缝同步
  deckSlides.push({
    layout: 'tokens',
    kicker: 'DESIGN TOKENS · 色板规范',
    title: `${designSystem?.name || '品牌设计系统'} 核心色彩令牌`,
    swatches: [
      { label: '画布背景 bg', hex: c.bg },
      { label: '卡片表面 surface', hex: c.surface },
      { label: '主文本 text', hex: c.text },
      { label: '品牌主色 primary', hex: c.primary },
      { label: '辅助强调 accent', hex: c.accent },
      { label: '成功语义 success', hex: c.success },
    ],
    notes: `对应产物模板：${templateId}`,
  });

  const shapeRect = (id, name, x, y, cx, cy, fillHex, lineHex = null) => `
    <p:sp>
      <p:nvSpPr><p:cNvPr id="${id}" name="${escapeXml(name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr>
        <a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        <a:solidFill><a:srgbClr val="${fillHex}"/></a:solidFill>
        ${lineHex ? `<a:ln w="12700"><a:solidFill><a:srgbClr val="${lineHex}"/></a:solidFill></a:ln>` : '<a:ln><a:noFill/></a:ln>'}
      </p:spPr>
    </p:sp>`;

  const shapeText = (id, name, x, y, cx, cy, text, { sizePt = 18, bold = false, color = textHex, align = 'l' } = {}) => `
    <p:sp>
      <p:nvSpPr><p:cNvPr id="${id}" name="${escapeXml(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
      <p:spPr>
        <a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        <a:noFill/>
      </p:spPr>
      <p:txBody>
        <a:bodyPr wrap="square" lIns="63500" tIns="38100" rIns="63500" bIns="38100"/>
        <a:lstStyle/>
        <a:p>
          <a:pPr algn="${align}"/>
          <a:r>
            <a:rPr lang="zh-CN" sz="${Math.round(sizePt * 100)}" b="${bold ? '1' : '0'}" dirty="0">
              <a:solidFill><a:srgbClr val="${color}"/></a:solidFill>
              <a:latin typeface="Microsoft YaHei"/>
              <a:ea typeface="Microsoft YaHei"/>
            </a:rPr>
            <a:t>${escapeXml(text)}</a:t>
          </a:r>
        </a:p>
      </p:txBody>
    </p:sp>`;

  const buildSlideXml = (slide, index) => {
    const shapes = [];
    let sid = 2;
    // 顶部细强调条
    shapes.push(shapeRect(sid++, 'AccentBar', 0, 0, 12192000, 114300, primaryHex));
    shapes.push(shapeRect(sid++, 'AccentDot', 0, 0, 2600000, 114300, accentHex));

    if (slide.layout === 'cover' || slide.layout === 'closing') {
      shapes.push(shapeText(sid++, 'Kicker', 762000, 1400000, 9000000, 480000, slide.kicker, { sizePt: 14, bold: true, color: accentHex }));
      shapes.push(shapeText(sid++, 'Title', 762000, 1980000, 10200000, 1700000, slide.title, { sizePt: 40, bold: true, color: textHex }));
      shapes.push(shapeText(sid++, 'Subtitle', 762000, 3850000, 9600000, 900000, slide.subtitle || '', { sizePt: 18, color: mutedHex }));
      shapes.push(shapeText(sid++, 'Meta', 762000, 5600000, 9000000, 450000, slide.meta || '', { sizePt: 12, color: mutedHex }));
    } else if (slide.layout === 'metrics') {
      shapes.push(shapeText(sid++, 'Kicker', 762000, 560000, 9000000, 420000, slide.kicker, { sizePt: 13, bold: true, color: accentHex }));
      shapes.push(shapeText(sid++, 'Title', 762000, 980000, 10600000, 820000, slide.title, { sizePt: 30, bold: true, color: textHex }));
      (slide.metrics || []).forEach((m, i) => {
        const x = 762000 + i * 3650000;
        shapes.push(shapeRect(sid++, `MetricCard${i}`, x, 2200000, 3360000, 2900000, surfaceHex, primaryHex));
        shapes.push(shapeText(sid++, `MetricLabel${i}`, x + 220000, 2480000, 2900000, 450000, m.label, { sizePt: 14, color: mutedHex }));
        shapes.push(shapeText(sid++, `MetricVal${i}`, x + 220000, 3020000, 2900000, 1000000, m.value, { sizePt: 44, bold: true, color: primaryHex }));
        shapes.push(shapeText(sid++, `MetricNote${i}`, x + 220000, 4120000, 2900000, 700000, m.note, { sizePt: 13, color: mutedHex }));
      });
    } else if (slide.layout === 'roadmap') {
      shapes.push(shapeText(sid++, 'Kicker', 762000, 560000, 9000000, 420000, slide.kicker, { sizePt: 13, bold: true, color: accentHex }));
      shapes.push(shapeText(sid++, 'Title', 762000, 980000, 10600000, 820000, slide.title, { sizePt: 30, bold: true, color: textHex }));
      (slide.steps || []).forEach((st, i) => {
        const x = 762000 + i * 2720000;
        shapes.push(shapeRect(sid++, `StepCard${i}`, x, 2250000, 2480000, 3000000, surfaceHex, primaryHex));
        shapes.push(shapeRect(sid++, `StepTop${i}`, x, 2250000, 2480000, 95000, i % 2 === 0 ? primaryHex : accentHex));
        shapes.push(shapeText(sid++, `StepPhase${i}`, x + 160000, 2520000, 2160000, 400000, st.phase, { sizePt: 13, bold: true, color: accentHex }));
        shapes.push(shapeText(sid++, `StepLabel${i}`, x + 160000, 2960000, 2160000, 540000, st.label, { sizePt: 20, bold: true, color: textHex }));
        shapes.push(shapeText(sid++, `StepDesc${i}`, x + 160000, 3600000, 2160000, 1300000, st.desc, { sizePt: 13, color: mutedHex }));
      });
    } else if (slide.layout === 'tokens') {
      shapes.push(shapeText(sid++, 'Kicker', 762000, 560000, 9000000, 420000, slide.kicker, { sizePt: 13, bold: true, color: accentHex }));
      shapes.push(shapeText(sid++, 'Title', 762000, 980000, 10600000, 820000, slide.title, { sizePt: 28, bold: true, color: textHex }));
      (slide.swatches || []).forEach((sw, i) => {
        const col = i % 3;
        const row = Math.floor(i / 3);
        const x = 762000 + col * 3650000;
        const y = 2150000 + row * 1850000;
        shapes.push(shapeRect(sid++, `Swatch${i}`, x, y, 3360000, 1050000, hexNoHash(sw.hex, primaryHex), textHex));
        shapes.push(shapeRect(sid++, `SwatchMetaBg${i}`, x, y + 1050000, 3360000, 580000, surfaceHex, primaryHex));
        shapes.push(shapeText(sid++, `SwatchMeta${i}`, x + 160000, y + 1120000, 3040000, 440000, `${sw.label}  ${sw.hex}`, { sizePt: 13, bold: true, color: textHex }));
      });
    } else {
      shapes.push(shapeText(sid++, 'Kicker', 762000, 560000, 9000000, 420000, slide.kicker, { sizePt: 13, bold: true, color: accentHex }));
      shapes.push(shapeText(sid++, 'Title', 762000, 980000, 10600000, 820000, slide.title, { sizePt: 30, bold: true, color: textHex }));
      (slide.bullets || []).forEach((b, i) => {
        const y = 2150000 + i * 1180000;
        shapes.push(shapeRect(sid++, `BulletBg${i}`, 762000, y, 10600000, 960000, surfaceHex, primaryHex));
        shapes.push(shapeRect(sid++, `BulletNoBg${i}`, 762000, y, 760000, 960000, i === 0 ? accentHex : primaryHex));
        shapes.push(shapeText(sid++, `BulletNo${i}`, 762000, y + 220000, 760000, 500000, `0${i + 1}`, { sizePt: 18, bold: true, color: onPrimaryHex, align: 'ctr' }));
        shapes.push(shapeText(sid++, `BulletText${i}`, 1720000, y + 220000, 9300000, 540000, b, { sizePt: 17, color: textHex }));
      });
    }

    // 页脚编号
    shapes.push(shapeText(sid++, 'Footer', 762000, 6320000, 8000000, 360000, `${designSystem?.name || 'ZaoWu Design Studio'}`, { sizePt: 10, color: mutedHex }));
    shapes.push(shapeText(sid++, 'PageNum', 10200000, 6320000, 1200000, 360000, `${index + 1} / ${deckSlides.length}`, { sizePt: 10, color: mutedHex, align: 'r' }));

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgHex}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${shapes.join('\n')}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
  };

  const slideContentTypes = deckSlides.map((_, i) =>
    `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('\n  ');

  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  <Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>
  <Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>
  <Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
  ${slideContentTypes}
</Types>`);

  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`);

  const nowIso = new Date().toISOString();
  zip.file('docProps/core.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${escapeXml(title || 'ZaoWu Design Deck')}</dc:title>
  <dc:creator>ZaoWu Design Studio</dc:creator>
  <dcterms:created xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:modified>
</cp:coreProperties>`);

  zip.file('docProps/app.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Application>ZaoWu Design Studio</Application>
  <Slides>${deckSlides.length}</Slides>
</Properties>`);

  const sldIds = deckSlides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('\n    ');
  zip.file('ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" saveSubsetFonts="1">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>
    ${sldIds}
  </p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`);

  const slideRels = deckSlides.map((_, i) =>
    `<Relationship Id="rId${i + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`).join('\n  ');
  const nextBase = deckSlides.length + 2;
  zip.file('ppt/_rels/presentation.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  ${slideRels}
  <Relationship Id="rId${nextBase}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/presProps" Target="presProps.xml"/>
  <Relationship Id="rId${nextBase + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/viewProps" Target="viewProps.xml"/>
  <Relationship Id="rId${nextBase + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
  <Relationship Id="rId${nextBase + 3}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/tableStyles" Target="tableStyles.xml"/>
</Relationships>`);

  zip.file('ppt/presProps.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentationPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>`);
  zip.file('ppt/viewProps.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:viewPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>`);
  zip.file('ppt/tableStyles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`);

  zip.file('ppt/theme/theme1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="ZaoWuTheme">
  <a:themeElements>
    <a:clrScheme name="ZaoWuColors">
      <a:dk1><a:srgbClr val="${textHex}"/></a:dk1>
      <a:lt1><a:srgbClr val="${surfaceHex}"/></a:lt1>
      <a:dk2><a:srgbClr val="${mutedHex}"/></a:dk2>
      <a:lt2><a:srgbClr val="${bgHex}"/></a:lt2>
      <a:accent1><a:srgbClr val="${primaryHex}"/></a:accent1>
      <a:accent2><a:srgbClr val="${accentHex}"/></a:accent2>
      <a:accent3><a:srgbClr val="2F8F62"/></a:accent3>
      <a:accent4><a:srgbClr val="B7801C"/></a:accent4>
      <a:accent5><a:srgbClr val="3E7FA6"/></a:accent5>
      <a:accent6><a:srgbClr val="7462B0"/></a:accent6>
      <a:hlink><a:srgbClr val="${primaryHex}"/></a:hlink>
      <a:folHlink><a:srgbClr val="${accentHex}"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="ZaoWuFonts">
      <a:majorFont><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Microsoft YaHei"/></a:majorFont>
      <a:minorFont><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Microsoft YaHei"/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="ZaoWuFmt">
      <a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
      <a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="25400"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="38100"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
      <a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
      <a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>`);

  zip.file('ppt/slideMasters/slideMaster1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`);

  zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`);

  zip.file('ppt/slideLayouts/slideLayout1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">
  <p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`);

  zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`);

  deckSlides.forEach((sl, i) => {
    zip.file(`ppt/slides/slide${i + 1}.xml`, buildSlideXml(sl, i));
    zip.file(`ppt/slides/_rels/slide${i + 1}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`);
  });

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function buildPrintSpecHtml({ meta, tokens, designMd, html }) {
  const swatches = Object.entries(tokens.colors).map(([k, v]) => `
    <div style="border:1px solid #DDD;border-radius:8px;overflow:hidden;">
      <div style="height:56px;background:${v};"></div>
      <div style="padding:8px;font-size:12px;"><strong>${escapeHtml(k)}</strong><br/><code>${escapeHtml(v)}</code></div>
    </div>`).join('');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(meta.title)} · 打印级 PDF 设计规范包</title>
  <style>
    @page { size: A4; margin: 16mm; }
    body { font-family: "Inter", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif; color: #18181B; margin: 0; padding: 24px; line-height: 1.6; }
    h1, h2 { margin: 0 0 12px; }
    .page-break { page-break-before: always; margin-top: 32px; padding-top: 24px; border-top: 1px solid #E5E5E5; }
    .swatch-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin: 16px 0; }
    pre { background: #F5F5F3; padding: 14px; border-radius: 8px; overflow-x: auto; font-size: 12px; }
    @media print { .no-print { display: none; } body { padding: 0; } }
  </style>
</head>
<body>
  <div class="no-print" style="margin-bottom:16px;padding:10px 14px;background:#F0F0EE;border-radius:8px;">
    提示：在浏览器中按 Ctrl+P / Cmd+P 选择「另存为 PDF」即可输出标准打印级规范册。
  </div>
  <h1>${escapeHtml(meta.title)} · 品牌设计规范包</h1>
  <p>设计系统：<strong>${escapeHtml(meta.designSystemName)}</strong> · 模板：${escapeHtml(meta.templateId)} · 生成时间：${escapeHtml(new Date().toLocaleString('zh-CN'))}</p>
  <h2>一、色彩语义令牌</h2>
  <div class="swatch-grid">${swatches}</div>
  <h2>二、排版、间距与视频字幕规范</h2>
  <ul>
    <li>基准字号：${tokens.typography.baseSize}px / 字阶比例：${tokens.typography.scaleRatio} / 正文行高：${tokens.typography.lineHeightBody}</li>
    <li>圆角体系：sm=${tokens.radius.sm}px · md=${tokens.radius.md}px · lg=${tokens.radius.lg}px · xl=${tokens.radius.xl}px</li>
    <li>视频安全区：上 ${tokens.videoSpec.safeMarginTopPct}% / 下 ${tokens.videoSpec.safeMarginBottomPct}% / 左右 ${tokens.videoSpec.safeMarginSidePct}%</li>
    <li>字幕规范：${tokens.videoSpec.subtitleSizePx}px · 单行最多 ${tokens.videoSpec.maxCharsPerLine} 字</li>
  </ul>
  <div class="page-break">
    <h2>三、DESIGN.md 完整契约</h2>
    <pre>${escapeHtml(designMd)}</pre>
  </div>
  <div class="page-break">
    <h2>四、源码快照大小</h2>
    <p>内联活交互 HTML 总字节数：${Buffer.byteLength(html || '', 'utf8')} Bytes</p>
  </div>
</body>
</html>`;
}

function buildReactTailwindZip({ meta, tokens, designMd, html }) {
  const JSZip = loadJSZip();
  const zip = new JSZip();
  const compName = safeId(meta.id, 'ZaoWuArtifact').split('-').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('') || 'ZaoWuArtifact';
  const cssVars = tokensToCssVariables(tokens, ':root');
  const docStruct = extractDocumentStructureFromHtml(html, meta);

  zip.file('tokens.css', `${cssVars}\n`);
  zip.file('tokens.json', JSON.stringify(tokens, null, 2));
  zip.file('DESIGN.md', designMd);
  zip.file('tailwind.config.js', `/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./**/*.{js,jsx,ts,tsx,html}'],
  theme: {
    extend: {
      colors: {
        brand: {
          bg: 'var(--zw-ds-bg)',
          surface: 'var(--zw-ds-surface)',
          text: 'var(--zw-ds-text)',
          primary: 'var(--zw-ds-primary)',
          accent: 'var(--zw-ds-accent)',
        },
      },
      borderRadius: {
        sm: '${tokens.radius.sm}px',
        md: '${tokens.radius.md}px',
        lg: '${tokens.radius.lg}px',
      },
    },
  },
  plugins: [],
};
`);
  zip.file(`${compName}.jsx`, `import React, { useState } from 'react';
import './tokens.css';

const SECTIONS = ${JSON.stringify(docStruct.sections, null, 2)};
const ACTIONS = ${JSON.stringify(docStruct.buttons, null, 2)};

/**
 * 由 ZaoWu Design Studio 从真实设计稿结构提取生成的 React + Tailwind 组件。
 * 标题：${meta.title}
 * 模板：${meta.templateId}
 */
export default function ${compName}({
  title = ${JSON.stringify(docStruct.heroTitle)},
  subtitle = ${JSON.stringify(docStruct.heroSubtitle)},
}) {
  const [activeIdx, setActiveIdx] = useState(0);
  return (
    <main className="min-h-screen bg-[var(--zw-ds-bg)] text-[var(--zw-ds-text)] p-6">
      <section className="mx-auto max-w-5xl rounded-lg border border-[var(--zw-ds-border)] bg-[var(--zw-ds-surface)] p-8">
        <span className="inline-flex rounded-full bg-[var(--zw-ds-surface-muted)] px-3 py-1 text-xs">
          ${meta.designSystemName}
        </span>
        <h1 className="mt-4 text-3xl font-semibold">{title}</h1>
        {subtitle && <p className="mt-3 text-[var(--zw-ds-text-muted)]">{subtitle}</p>}
        <div className="mt-6 flex flex-wrap gap-3">
          {ACTIONS.slice(0, 4).map((label, i) => (
            <button
              key={label + i}
              type="button"
              onClick={() => setActiveIdx(i % Math.max(1, SECTIONS.length))}
              className={i === 0
                ? 'rounded-md bg-[var(--zw-ds-primary)] px-5 py-2.5 text-[var(--zw-ds-on-primary)]'
                : 'rounded-md border border-[var(--zw-ds-border)] px-5 py-2.5'}
            >
              {label}
            </button>
          ))}
        </div>
      </section>
      {SECTIONS.length > 0 && (
        <section className="mx-auto mt-6 grid max-w-5xl gap-4 md:grid-cols-2">
          {SECTIONS.map((sec, idx) => (
            <article
              key={sec.title + idx}
              className={\`rounded-lg border p-6 \${idx === activeIdx ? 'border-[var(--zw-ds-accent)]' : 'border-[var(--zw-ds-border)]'} bg-[var(--zw-ds-surface)]\`}
            >
              <h2 className="text-lg font-semibold">{sec.title}</h2>
              <ul className="mt-3 space-y-2 text-sm text-[var(--zw-ds-text-muted)]">
                {(sec.bullets || []).map((b, bi) => <li key={bi}>{b}</li>)}
              </ul>
            </article>
          ))}
        </section>
      )}
    </main>
  );
}
`);
  zip.file('preview.html', html);
  zip.file('README.md', `# ${meta.title} (React + Tailwind Handoff)\n\n包含：\n- \`${compName}.jsx\`（基于当前设计稿真实区块提取）\n- \`tailwind.config.js\`\n- \`tokens.css\` / \`tokens.json\`\n- \`DESIGN.md\`\n- \`preview.html\`（完整离线交互参考稿）\n`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function buildVue3Zip({ meta, tokens, designMd, html }) {
  const JSZip = loadJSZip();
  const zip = new JSZip();
  const cssVars = tokensToCssVariables(tokens, ':root');
  const docStruct = extractDocumentStructureFromHtml(html, meta);
  zip.file('tokens.css', `${cssVars}\n`);
  zip.file('tokens.json', JSON.stringify(tokens, null, 2));
  zip.file('DESIGN.md', designMd);
  zip.file('ZaoWuArtifact.vue', `<script setup>
import { ref } from 'vue';
defineProps({
  title: { type: String, default: ${JSON.stringify(docStruct.heroTitle)} },
  subtitle: { type: String, default: ${JSON.stringify(docStruct.heroSubtitle)} },
});
const sections = ${JSON.stringify(docStruct.sections, null, 2)};
const actions = ${JSON.stringify(docStruct.buttons.slice(0, 4), null, 2)};
const activeIdx = ref(0);
</script>

<template>
  <main class="zw-export-shell">
    <section class="zw-export-card">
      <span class="zw-export-pill">${escapeHtml(meta.designSystemName)}</span>
      <h1>{{ title }}</h1>
      <p v-if="subtitle">{{ subtitle }}</p>
      <div class="zw-export-actions">
        <button
          v-for="(label, idx) in actions"
          :key="label + idx"
          type="button"
          :class="idx === 0 ? 'zw-export-btn-primary' : 'zw-export-btn-ghost'"
          @click="activeIdx = idx % Math.max(1, sections.length)"
        >
          {{ label }}
        </button>
      </div>
    </section>
    <section v-if="sections.length" class="zw-export-grid">
      <article
        v-for="(sec, idx) in sections"
        :key="sec.title + idx"
        class="zw-export-card"
        :data-active="idx === activeIdx"
      >
        <h2>{{ sec.title }}</h2>
        <ul>
          <li v-for="(b, bi) in sec.bullets" :key="bi">{{ b }}</li>
        </ul>
      </article>
    </section>
  </main>
</template>

<style scoped>
@import './tokens.css';
.zw-export-shell { min-height: 100vh; background: var(--zw-ds-bg); color: var(--zw-ds-text); padding: 24px; }
.zw-export-card { max-width: 980px; margin: 0 auto; background: var(--zw-ds-surface); border: 1px solid var(--zw-ds-border); border-radius: var(--zw-ds-r-lg); padding: 28px; }
.zw-export-grid { max-width: 980px; margin: 20px auto 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; }
.zw-export-pill { display: inline-flex; padding: 4px 10px; border-radius: 999px; background: var(--zw-ds-surface-muted); font-size: 12px; }
.zw-export-actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 24px; }
.zw-export-btn-primary { background: var(--zw-ds-primary); color: var(--zw-ds-on-primary); border: none; border-radius: var(--zw-ds-r-md); padding: 10px 18px; }
.zw-export-btn-ghost { background: transparent; color: var(--zw-ds-text); border: 1px solid var(--zw-ds-border); border-radius: var(--zw-ds-r-md); padding: 10px 18px; }
</style>
`);
  zip.file('preview.html', html);
  zip.file('README.md', `# ${meta.title} (Vue 3 Handoff)\n\n包含：\n- \`ZaoWuArtifact.vue\`（基于当前设计稿真实区块提取）\n- \`tokens.css\` / \`tokens.json\`\n- \`DESIGN.md\`\n- \`preview.html\`\n`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function createDesignStudioService(options = {}) {
  const baseDir = path.resolve(options.baseDir || path.join(process.cwd(), 'outputs', 'design-studio'));
  const systemsDir = path.join(baseDir, 'systems');
  const artifactsDir = path.join(baseDir, 'artifacts');
  const exportsDir = path.join(baseDir, 'exports');
  const getLlmConfig = typeof options.getLlmConfig === 'function' ? options.getLlmConfig : null;
  const onStreamEvent = typeof options.onStreamEvent === 'function' ? options.onStreamEvent : null;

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
    const system = payload.designSystem
      ? payload.designSystem
      : (findSystemById(payload.designSystemId) || { id: 'default', name: '默认设计系统', tokens: normalizeTokens({}) });
    const tplLabel = (ALL_TEMPLATES.find((t) => t.id === templateId) || ALL_TEMPLATES[0]).label;
    const brief = String(payload.brief || payload.prompt || '').trim();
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
    const allowOfflineScaffold = payload.allowOfflineScaffold === true || payload.offlineOnly === true;
    let html = '';
    let usedLlm = false;
    let mode = 'llm-stream';
    let modelUsed = '';
    let urlContexts = [];
    let urlContextWarnings = [];

    if (rawCustomHtml) {
      html = String(rawCustomHtml);
      mode = 'custom-html';
    } else if (allowOfflineScaffold) {
      mode = 'offline-scaffold';
      emitStream({
        requestId,
        artifactId: id,
        stage: 'planning',
        label: '正在生成离线结构骨架（非 AI 创作模式）…',
        progress: 40,
        usedLlm: false,
        mode,
      });
      html = renderArtifactHtml({
        templateId,
        title,
        brief,
        designSystem: { ...system, tokens },
        durationSec,
        fps,
      });
      emitStream({
        requestId,
        artifactId: id,
        stage: 'streaming',
        label: '正在装配骨架交互脚本与品牌令牌…',
        progress: 82,
        charCount: html.length,
        partialSnippet: html.slice(0, 600),
        previewHtml: html,
        usedLlm: false,
        mode,
      });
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

      const builtPrompt = buildDesignSystemPrompt({
        templateId,
        title,
        brief,
        designSystem: { ...system, tokens },
        tokens,
        urlContexts,
      });
      const activeAgent = payload.agentId ? getDesignAgentById(payload.agentId) : null;
      const refAttachments = Array.isArray(payload.attachments) ? payload.attachments.slice(0, 4) : [];
      const systemPrompt = activeAgent
        ? `${activeAgent.systemDirective}\n\n${builtPrompt.systemPrompt}`
        : builtPrompt.systemPrompt;
      const userPrompt = refAttachments.length > 0
        ? `${builtPrompt.userPrompt}\n\n用户附带参考图（${refAttachments.length} 张）：${refAttachments.map((a, idx) => `图${idx + 1}(${a.name || 'ref'})`).join('、')}，请呼应其构图比例与视觉调性。`
        : builtPrompt.userPrompt;

      let rawBuffer = '';
      let lastEmitAt = 0;
      let lastEmitChars = 0;
      try {
        const llmRes = await llmClient.callChatCompletion(buildLlmCallParams(llmCfg, {
          systemPrompt,
          userPrompt,
          expectJson: false,
          preferStream: true,
          maxTokens: 8192,
          timeoutMs: 120000,
          onStreamDelta: (ev) => {
            if (!ev || ev.type !== 'text' || !ev.delta) return;
            rawBuffer += ev.delta;
            const nowMs = Date.now();
            if ((rawBuffer.length - lastEmitChars) >= 400 || (nowMs - lastEmitAt) >= 300) {
              lastEmitAt = nowMs;
              lastEmitChars = rawBuffer.length;
              const progress = Math.min(92, 22 + Math.round((rawBuffer.length / 6000) * 68));
              emitStream({
                requestId,
                artifactId: id,
                stage: 'streaming',
                label: '正在实时绘制界面…',
                progress,
                charCount: rawBuffer.length,
                partialSnippet: rawBuffer.slice(-600),
                previewHtml: buildStreamingPreviewHtml(rawBuffer, tokens, 'AI 正在实时绘制界面…'),
                usedLlm: true,
                mode: 'llm-stream',
                model: llmCfg.model || '',
              });
            }
          },
        }));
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

    const review = evaluateDesignArtifact({ html, tokens, designMd });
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
    const nextReview = evaluateDesignArtifact({ html, tokens, designMd });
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
    getArtifact,
    createArtifact,
    patchElement,
    applyTweaks,
    selfReview,
    exportHandoff,
    fetchUrlContexts,
    emitStream,
    llmClientOverride: options.llmClient || null,
    fetchImpl: options.fetchImpl || null,
  });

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
    listAgents,
    agentChatTurn,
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
