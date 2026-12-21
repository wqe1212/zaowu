'use strict';
/**
 * 品牌设计系统契约（DESIGN.md 解析/序列化器 与 TOKEN_SCHEMA）。
 * 同时约束 UI 设计产物（Web/App/Deck/矩阵）与视频画面/字幕安全区规范。
 *
 * Adapted from:
 * - nexu-io/open-design (Apache-2.0): apps/daemon/src/design-systems/token-contract.ts
 *   TOKEN_SCHEMA A1/A2/B layered coverage evaluation, self-check errors/warnings,
 *   grade thresholds (excellent/usable/needs-review/needs-rebuild), and recommendRebuild.
 * Modifications for ZaoWu:
 * - Unified with ZaoWu TOKEN_SCHEMA sections (colors/typography/spacing/radius/shadows/motion/videoSpec)
 *   and WCAG contrast scoring for both UI and video subtitle safe zones.
 */

const TOKEN_SCHEMA = Object.freeze({
  version: '1.0.0',
  colors: Object.freeze({
    bg: { type: 'color', label: '画布背景色', required: true, default: '#F6F6F4' },
    surface: { type: 'color', label: '卡片表面色', required: true, default: '#FFFFFF' },
    surfaceMuted: { type: 'color', label: '次级表面色', required: false, default: '#F0F0EE' },
    border: { type: 'color', label: '边框分隔线色', required: false, default: '#E2E2DE' },
    text: { type: 'color', label: '主文本色', required: true, default: '#18181B' },
    textMuted: { type: 'color', label: '次要文本色', required: false, default: '#52525B' },
    textSubtle: { type: 'color', label: '弱化文本色', required: false, default: '#8A8A93' },
    primary: { type: 'color', label: '品牌主色', required: true, default: '#2C6E69' },
    primaryHover: { type: 'color', label: '品牌主色悬停', required: false, default: '#235854' },
    onPrimary: { type: 'color', label: '主色上文字色', required: true, default: '#FFFFFF' },
    accent: { type: 'color', label: '辅助强调色', required: true, default: '#D9774F' },
    success: { type: 'color', label: '成功语义色', required: false, default: '#2F8F62' },
    warning: { type: 'color', label: '警示语义色', required: false, default: '#B7801C' },
    danger: { type: 'color', label: '危险语义色', required: false, default: '#C2503F' },
  }),
  typography: Object.freeze({
    fontSans: {
      type: 'string',
      label: '无衬线字体栈',
      required: true,
      default: '"Inter", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    },
    fontDisplay: {
      type: 'string',
      label: '标题展示字体栈',
      required: false,
      default: '"Noto Serif CJK SC", "Songti SC", "Georgia", serif',
    },
    fontMono: {
      type: 'string',
      label: '等宽字体栈',
      required: false,
      default: '"Geist Mono", "JetBrains Mono", "Cascadia Mono", Consolas, monospace',
    },
    baseSize: { type: 'number', label: '基准字号 (px)', min: 12, max: 20, default: 14 },
    scaleRatio: { type: 'number', label: '字阶比例', min: 1.12, max: 1.5, default: 1.25 },
    lineHeightBody: { type: 'number', label: '正文行高', min: 1.2, max: 2.0, default: 1.6 },
    lineHeightHeading: { type: 'number', label: '标题行高', min: 1.05, max: 1.5, default: 1.22 },
  }),
  spacing: Object.freeze({
    unit: { type: 'number', label: '基础间距步进 (px)', min: 2, max: 8, default: 4 },
    density: { type: 'number', label: '留白密度系数', min: 0.75, max: 1.5, default: 1 },
    sectionGap: { type: 'number', label: '区块间距 (px)', min: 16, max: 96, default: 48 },
    cardPadding: { type: 'number', label: '卡片内边距 (px)', min: 12, max: 48, default: 24 },
  }),
  radius: Object.freeze({
    sm: { type: 'number', label: '小圆角 (px)', min: 0, max: 16, default: 6 },
    md: { type: 'number', label: '中圆角 (px)', min: 0, max: 24, default: 10 },
    lg: { type: 'number', label: '大圆角 (px)', min: 0, max: 32, default: 16 },
    xl: { type: 'number', label: '超大圆角 (px)', min: 0, max: 48, default: 24 },
    pill: { type: 'number', label: '胶囊圆角 (px)', min: 999, max: 999, default: 999 },
  }),
  shadows: Object.freeze({
    sm: { type: 'string', label: '微弱阴影', default: '0 1px 2px rgba(16, 16, 20, 0.05)' },
    md: { type: 'string', label: '中层阴影', default: '0 8px 24px rgba(16, 16, 20, 0.08)' },
    lg: { type: 'string', label: '浮层阴影', default: '0 20px 48px rgba(16, 16, 20, 0.14)' },
  }),
  motion: Object.freeze({
    easeStandard: { type: 'string', label: '标准缓动曲线', default: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    easeSpring: { type: 'string', label: '弹性缓动曲线', default: 'cubic-bezier(0.32, 0.72, 0, 1)' },
    durationFast: { type: 'number', label: '快捷过渡 (ms)', min: 80, max: 400, default: 160 },
    durationBase: { type: 'number', label: '常规过渡 (ms)', min: 150, max: 700, default: 280 },
    durationPanel: { type: 'number', label: '面板过渡 (ms)', min: 250, max: 900, default: 480 },
  }),
  videoSpec: Object.freeze({
    safeMarginTopPct: { type: 'number', label: '顶部安全区 (%)', min: 4, max: 20, default: 10 },
    safeMarginBottomPct: { type: 'number', label: '底部安全区 (%)', min: 8, max: 28, default: 14 },
    safeMarginSidePct: { type: 'number', label: '左右安全区 (%)', min: 4, max: 16, default: 6 },
    subtitleFont: { type: 'string', label: '字幕字体栈', default: '"Noto Sans CJK SC", "PingFang SC", sans-serif' },
    subtitleSizePx: { type: 'number', label: '字幕字号 (1080p px)', min: 24, max: 72, default: 42 },
    subtitleColor: { type: 'color', label: '字幕文字色', default: '#FFFFFF' },
    subtitleBg: { type: 'color', label: '字幕底框色', default: '#141418' },
    subtitleBgOpacity: { type: 'number', label: '字幕底框不透明度', min: 0, max: 1, default: 0.72 },
    maxCharsPerLine: { type: 'number', label: '单行最大字数', min: 10, max: 26, default: 18 },
    maxLines: { type: 'number', label: '最大行数', min: 1, max: 3, default: 2 },
  }),
});

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

function expandHex(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!HEX_COLOR_RE.test(trimmed)) return '';
  if (trimmed.length === 4) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`.toUpperCase();
  }
  return trimmed.slice(0, 7).toUpperCase();
}

function clampNumber(val, min, max, fallback) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  if (typeof min === 'number' && num < min) return min;
  if (typeof max === 'number' && num > max) return max;
  return num;
}

function normalizeSection(sectionSchema, source = {}) {
  const out = {};
  for (const [key, spec] of Object.entries(sectionSchema)) {
    const raw = source && source[key] !== undefined ? source[key] : undefined;
    if (spec.type === 'color') {
      const hex = expandHex(raw);
      out[key] = hex || expandHex(spec.default) || spec.default;
    } else if (spec.type === 'number') {
      out[key] = clampNumber(raw, spec.min, spec.max, spec.default);
    } else {
      out[key] = typeof raw === 'string' && raw.trim() ? raw.trim() : spec.default;
    }
  }
  return out;
}

function getDefaultTokens() {
  return normalizeTokens({});
}

function normalizeTokens(input = {}) {
  const src = input && typeof input === 'object' ? input : {};
  return {
    colors: normalizeSection(TOKEN_SCHEMA.colors, src.colors || src.color || {}),
    typography: normalizeSection(TOKEN_SCHEMA.typography, src.typography || src.font || {}),
    spacing: normalizeSection(TOKEN_SCHEMA.spacing, src.spacing || {}),
    radius: normalizeSection(TOKEN_SCHEMA.radius, src.radius || {}),
    shadows: normalizeSection(TOKEN_SCHEMA.shadows, src.shadows || src.shadow || {}),
    motion: normalizeSection(TOKEN_SCHEMA.motion, src.motion || {}),
    videoSpec: normalizeSection(TOKEN_SCHEMA.videoSpec, src.videoSpec || src.video || {}),
  };
}

function parseHexToRgb(hex) {
  const norm = expandHex(hex);
  if (!norm) return null;
  const n = parseInt(norm.slice(1, 7), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function relativeLuminance(hex) {
  const rgb = parseHexToRgb(hex);
  if (!rgb) return 0;
  const channel = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const bright = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return Number(((bright + 0.05) / (dark + 0.05)).toFixed(2));
}

function validateTokenContrast(rawTokens) {
  const tokens = normalizeTokens(rawTokens);
  const c = tokens.colors;
  const v = tokens.videoSpec;
  const pairs = [
    { id: 'bg-text', label: '画布背景与主文本', fg: c.text, bg: c.bg, minRatio: 4.5 },
    { id: 'surface-text', label: '卡片表面与主文本', fg: c.text, bg: c.surface, minRatio: 4.5 },
    { id: 'surface-muted-text', label: '卡片表面与次要文本', fg: c.textMuted, bg: c.surface, minRatio: 3.0 },
    { id: 'primary-on', label: '品牌主色与反色文字', fg: c.onPrimary, bg: c.primary, minRatio: 4.5 },
    { id: 'subtitle', label: '视频字幕文字与底框', fg: v.subtitleColor, bg: v.subtitleBg, minRatio: 4.5 },
  ];
  const checks = pairs.map((p) => {
    const ratio = contrastRatio(p.fg, p.bg);
    return { ...p, ratio, pass: ratio >= p.minRatio };
  });
  const passedCount = checks.filter((item) => item.pass).length;
  const score = Math.round((passedCount / checks.length) * 100);
  return { score, passedCount, totalCount: checks.length, checks };
}

function tokensToCssVariables(rawTokens, selector = ':root') {
  const t = normalizeTokens(rawTokens);
  const density = t.spacing.density || 1;
  const base = t.typography.baseSize || 14;
  const ratio = t.typography.scaleRatio || 1.25;
  const lines = [
    `${selector} {`,
    `  --zw-ds-bg: ${t.colors.bg};`,
    `  --zw-ds-surface: ${t.colors.surface};`,
    `  --zw-ds-surface-muted: ${t.colors.surfaceMuted};`,
    `  --zw-ds-border: ${t.colors.border};`,
    `  --zw-ds-text: ${t.colors.text};`,
    `  --zw-ds-text-muted: ${t.colors.textMuted};`,
    `  --zw-ds-text-subtle: ${t.colors.textSubtle};`,
    `  --zw-ds-primary: ${t.colors.primary};`,
    `  --zw-ds-primary-hover: ${t.colors.primaryHover};`,
    `  --zw-ds-on-primary: ${t.colors.onPrimary};`,
    `  --zw-ds-accent: ${t.colors.accent};`,
    `  --zw-ds-success: ${t.colors.success};`,
    `  --zw-ds-warning: ${t.colors.warning};`,
    `  --zw-ds-danger: ${t.colors.danger};`,
    `  --zw-ds-font-sans: ${t.typography.fontSans};`,
    `  --zw-ds-font-display: ${t.typography.fontDisplay};`,
    `  --zw-ds-font-mono: ${t.typography.fontMono};`,
    `  --zw-ds-fs-base: ${base}px;`,
    `  --zw-ds-fs-sm: ${Math.max(11, Math.round(base / ratio))}px;`,
    `  --zw-ds-fs-lg: ${Math.round(base * ratio)}px;`,
    `  --zw-ds-fs-xl: ${Math.round(base * Math.pow(ratio, 2))}px;`,
    `  --zw-ds-fs-2xl: ${Math.round(base * Math.pow(ratio, 3))}px;`,
    `  --zw-ds-fs-display: ${Math.round(base * Math.pow(ratio, 4))}px;`,
    `  --zw-ds-lh-body: ${t.typography.lineHeightBody};`,
    `  --zw-ds-lh-heading: ${t.typography.lineHeightHeading};`,
    `  --zw-ds-sp-unit: ${t.spacing.unit}px;`,
    `  --zw-ds-density: ${density};`,
    `  --zw-ds-section-gap: ${Math.round(t.spacing.sectionGap * density)}px;`,
    `  --zw-ds-card-pad: ${Math.round(t.spacing.cardPadding * density)}px;`,
    `  --zw-ds-r-sm: ${t.radius.sm}px;`,
    `  --zw-ds-r-md: ${t.radius.md}px;`,
    `  --zw-ds-r-lg: ${t.radius.lg}px;`,
    `  --zw-ds-r-xl: ${t.radius.xl}px;`,
    `  --zw-ds-r-pill: ${t.radius.pill}px;`,
    `  --zw-ds-shadow-sm: ${t.shadows.sm};`,
    `  --zw-ds-shadow-md: ${t.shadows.md};`,
    `  --zw-ds-shadow-lg: ${t.shadows.lg};`,
    `  --zw-ds-ease: ${t.motion.easeStandard};`,
    `  --zw-ds-ease-spring: ${t.motion.easeSpring};`,
    `  --zw-ds-dur-fast: ${t.motion.durationFast}ms;`,
    `  --zw-ds-dur-base: ${t.motion.durationBase}ms;`,
    `  --zw-ds-dur-panel: ${t.motion.durationPanel}ms;`,
    `  --zw-ds-video-safe-top: ${t.videoSpec.safeMarginTopPct}%;`,
    `  --zw-ds-video-safe-bottom: ${t.videoSpec.safeMarginBottomPct}%;`,
    `  --zw-ds-video-safe-side: ${t.videoSpec.safeMarginSidePct}%;`,
    `  --zw-ds-subtitle-font: ${t.videoSpec.subtitleFont};`,
    `  --zw-ds-subtitle-size: ${t.videoSpec.subtitleSizePx}px;`,
    `  --zw-ds-subtitle-color: ${t.videoSpec.subtitleColor};`,
    `  --zw-ds-subtitle-bg: ${t.videoSpec.subtitleBg};`,
    '}',
  ];
  return lines.join('\n');
}

function tokensToSubtitleStyle(rawTokens) {
  const t = normalizeTokens(rawTokens);
  return {
    safeZone: {
      topPct: t.videoSpec.safeMarginTopPct,
      bottomPct: t.videoSpec.safeMarginBottomPct,
      leftPct: t.videoSpec.safeMarginSidePct,
      rightPct: t.videoSpec.safeMarginSidePct,
    },
    subtitle: {
      fontFamily: t.videoSpec.subtitleFont,
      fontSizePx: t.videoSpec.subtitleSizePx,
      color: t.videoSpec.subtitleColor,
      backgroundColor: t.videoSpec.subtitleBg,
      backgroundOpacity: t.videoSpec.subtitleBgOpacity,
      maxCharsPerLine: t.videoSpec.maxCharsPerLine,
      maxLines: t.videoSpec.maxLines,
      accentHighlight: t.colors.accent,
    },
  };
}

function serializeDesignMarkdown(designSystem = {}) {
  const id = String(designSystem.id || 'custom-design-system').trim();
  const name = String(designSystem.name || '自定义品牌设计系统').trim();
  const category = String(designSystem.category || '自定义').trim();
  const brandTone = String(designSystem.brandTone || '克制、清晰、高可读性').trim();
  const description = String(designSystem.description || '基于 TOKEN_SCHEMA 的统一品牌设计与视频视觉规范。').trim();
  const tokens = normalizeTokens(designSystem.tokens || {});
  const rules = Array.isArray(designSystem.rules) && designSystem.rules.length > 0
    ? designSystem.rules
    : [
      '所有页面背景、文字、强调色必须引用 CSS 变量令牌，禁止散落硬编码色值。',
      '正文保持清晰行高与充足留白，单行阅读宽度不超过 68 个字符或等宽中文约 36 字。',
      '视频画面关键标题与字幕必须严格落在安全区内，并与品牌主辅色保持一致。',
    ];
  const contrast = validateTokenContrast(tokens);

  const colorRows = Object.entries(TOKEN_SCHEMA.colors)
    .map(([k, spec]) => `| \`colors.${k}\` | ${spec.label} | \`${tokens.colors[k]}\` |`)
    .join('\n');

  const lines = [
    '---',
    `id: ${id}`,
    `name: ${name}`,
    `category: ${category}`,
    `brandTone: ${brandTone}`,
    `schemaVersion: ${TOKEN_SCHEMA.version}`,
    `contrastScore: ${contrast.score}`,
    '---',
    '',
    `# ${name} · DESIGN.md`,
    '',
    `> ${description}`,
    '',
    '## 一、品牌调性与核心规则',
    '',
    ...rules.map((r) => `- ${r}`),
    '',
    '## 二、色彩语义令牌',
    '',
    '| 令牌键名 | 语义说明 | 色值 |',
    '| :--- | :--- | :--- |',
    colorRows,
    '',
    '## 三、字体阶梯与间距',
    '',
    `- 无衬线字体栈：\`${tokens.typography.fontSans}\``,
    `- 标题展示字体栈：\`${tokens.typography.fontDisplay}\``,
    `- 等宽字体栈：\`${tokens.typography.fontMono}\``,
    `- 基准字号 / 字阶比例：\`${tokens.typography.baseSize}px\` / \`${tokens.typography.scaleRatio}\``,
    `- 正文行高 / 标题行高：\`${tokens.typography.lineHeightBody}\` / \`${tokens.typography.lineHeightHeading}\``,
    `- 间距步进 / 密度 / 区块间距：\`${tokens.spacing.unit}px\` / \`${tokens.spacing.density}\` / \`${tokens.spacing.sectionGap}px\``,
    `- 圆角体系：sm=\`${tokens.radius.sm}px\` md=\`${tokens.radius.md}px\` lg=\`${tokens.radius.lg}px\` xl=\`${tokens.radius.xl}px\` pill=\`${tokens.radius.pill}px\``,
    '',
    '## 四、视频安全区与字幕规范',
    '',
    `- 安全区：上 \`${tokens.videoSpec.safeMarginTopPct}%\` / 下 \`${tokens.videoSpec.safeMarginBottomPct}%\` / 左右 \`${tokens.videoSpec.safeMarginSidePct}%\``,
    `- 字幕字号与配色：\`${tokens.videoSpec.subtitleSizePx}px\` · 文字 \`${tokens.videoSpec.subtitleColor}\` · 底框 \`${tokens.videoSpec.subtitleBg}\`（不透明度 \`${tokens.videoSpec.subtitleBgOpacity}\`）`,
    `- 字幕折行约束：单行最多 \`${tokens.videoSpec.maxCharsPerLine}\` 字，最多 \`${tokens.videoSpec.maxLines}\` 行`,
    '',
    '## 五、结构化 Token JSON（机器可读真源）',
    '',
    '```json zaowu-tokens',
    JSON.stringify(tokens, null, 2),
    '```',
    '',
  ];
  return lines.join('\n');
}

const COLOR_ALIAS_ENTRIES = [
  ['bg', ['bg', 'background', 'canvas', 'page-bg', 'pagebackground', 'color-bg', 'color-background', 'bgcolor', 'bg-primary', 'bg-canvas', 'backdrop', 'paper', '画布背景', '画布背景色', '背景色', '背景', '底色', '主背景', '页面背景']],
  ['surface', ['surface', 'card', 'card-bg', 'cardbackground', 'panel', 'elevated', 'bg-surface', 'bg-card', 'bg-elevated', 'color-surface', 'surface-primary', '卡片表面', '卡片表面色', '卡片底色', '表面色', '容器背景', '面板背景']],
  ['surfaceMuted', ['surfacemuted', 'surface-muted', 'surface2', 'surface-2', 'bg-muted', 'bg-secondary', 'muted-bg', 'subtle-bg', 'surface-alt', 'surface-secondary', 'tint', '次级表面', '次级表面色', '浅底色', '弱背景']],
  ['border', ['border', 'line', 'divider', 'hairline', 'stroke', 'outline', 'color-border', 'border-color', 'border-default', '边框', '边框色', '边框分隔线', '边框分隔线色', '分割线', '分隔线', '描边']],
  ['text', ['text', 'foreground', 'fg', 'ink', 'text-primary', 'color-text', 'text-default', 'body-text', 'content', '主文本', '主文本色', '正文色', '文字色', '主文字', '前景色', '标题色']],
  ['textMuted', ['textmuted', 'text-muted', 'text2', 'text-2', 'text-secondary', 'muted-text', 'fg-muted', 'secondary-text', 'color-text-muted', '次要文本', '次要文本色', '辅助文字', '次文字', '副文本']],
  ['textSubtle', ['textsubtle', 'text-subtle', 'text3', 'text-3', 'text-tertiary', 'subtle-text', 'placeholder', 'caption', 'muted', '弱化文本', '弱化文本色', '占位文字', '提示文字', '弱文字']],
  ['primary', ['primary', 'brand', 'brand-primary', 'color-primary', 'main', 'theme', 'theme-color', 'cta', 'action', 'key-color', '品牌主色', '主色', '主题色', '主品牌色', '行动色', '主按钮色']],
  ['primaryHover', ['primaryhover', 'primary-hover', 'brand-hover', 'color-primary-hover', 'hover', '主色悬停', '品牌主色悬停', '悬停色']],
  ['onPrimary', ['onprimary', 'on-primary', 'primary-foreground', 'text-on-primary', 'on-brand', 'primary-text', '主色上文字', '主色上文字色', '反色文字', '按钮文字色']],
  ['accent', ['accent', 'secondary', 'brand-accent', 'color-accent', 'highlight', 'warm', 'emphasis', 'brand-secondary', '辅助强调色', '强调色', '辅色', '辅助色', '点缀色', '高亮色']],
  ['success', ['success', 'ok', 'positive', 'green', 'color-success', '成功色', '成功语义色', '正向色']],
  ['warning', ['warning', 'warn', 'caution', 'amber', 'color-warning', '警示色', '警示语义色', '警告色']],
  ['danger', ['danger', 'error', 'err', 'destructive', 'negative', 'red', 'color-danger', 'color-error', '危险色', '危险语义色', '错误色', '告警色']],
];

function normalizeAliasKey(rawKey) {
  return String(rawKey || '')
    .trim()
    .replace(/^`+|`+$/g, '')
    .replace(/^\*\*|\*\*$/g, '')
    .replace(/^--(?:zw-ds-|color-|brand-|theme-)?/i, '')
    .replace(/^colors?\./i, '')
    .toLowerCase()
    .replace(/[_\s]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function matchColorTokenKey(rawKey) {
  const raw = String(rawKey || '').trim().replace(/^`+|`+$/g, '').replace(/^\*\*|\*\*$/g, '').trim();
  if (!raw) return '';
  const direct = raw.replace(/^colors?\./i, '').trim();
  if (TOKEN_SCHEMA.colors[direct]) return direct;

  const norm = normalizeAliasKey(raw);
  const compact = norm.replace(/-/g, '');
  for (const [tokenKey, aliases] of COLOR_ALIAS_ENTRIES) {
    for (const alias of aliases) {
      const aNorm = alias.toLowerCase();
      if (norm === aNorm || compact === aNorm.replace(/-/g, '')) return tokenKey;
    }
  }
  // 中文模糊键名兜底
  const lower = raw.toLowerCase();
  if (/主色|品牌色|theme|brand/.test(lower) && !/悬停|hover|文字|on-/.test(lower)) return 'primary';
  if (/强调|辅色|点缀|accent|highlight/.test(lower)) return 'accent';
  if (/背景|画布|底色|background|canvas/.test(lower) && !/卡片|card|次级|muted/.test(lower)) return 'bg';
  if (/卡片|表面|surface|card/.test(lower) && !/次级|muted/.test(lower)) return 'surface';
  if (/边框|分割|分隔|border|divider/.test(lower)) return 'border';
  if (/主文|正文|文字色|foreground/.test(lower) && !/次|弱|muted|subtle|主色上/.test(lower)) return 'text';
  if (/次要文|辅助文|副文|text-muted|text-secondary/.test(lower)) return 'textMuted';
  if (/成功|正向|success/.test(lower)) return 'success';
  if (/警示|警告|warning/.test(lower)) return 'warning';
  if (/危险|错误|danger|error/.test(lower)) return 'danger';
  return '';
}

function isDarkHex(hex) {
  return relativeLuminance(hex) < 0.2;
}

function pickAutoOnPrimary(primaryHex) {
  const lum = relativeLuminance(primaryHex);
  return lum > 0.45 ? '#18181B' : '#FFFFFF';
}

function extractRgbOrHslHex(rawValue) {
  const s = String(rawValue || '').trim();
  const hexMatch = s.match(/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/);
  if (hexMatch) return expandHex(hexMatch[0]);
  const rgbMatch = s.match(/rgba?\s*\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i);
  if (rgbMatch) {
    const toHex = (n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0');
    return `#${toHex(rgbMatch[1])}${toHex(rgbMatch[2])}${toHex(rgbMatch[3])}`.toUpperCase();
  }
  return '';
}

function sanitizeFontStack(rawFont) {
  const clean = String(rawFont || '')
    .trim()
    .replace(/^`+|`+$/g, '')
    .replace(/[;]+$/g, '')
    .replace(/\s*\(.*?\)\s*$/, '')
    .trim();
  if (!clean || clean.length > 140) return '';
  if (/^#[0-9a-f]{3,8}$/i.test(clean)) return '';
  return clean;
}

function parseDesignMarkdown(markdown = '') {
  const text = String(markdown || '').trim();
  const meta = {};
  const fmMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fmMatch) {
    for (const line of fmMatch[1].split(/\r?\n/)) {
      const idx = line.indexOf(':');
      if (idx > 0) {
        const key = line.slice(0, idx).trim();
        const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
        if (key) meta[key] = val;
      }
    }
  }

  let parsedTokens = null;
  let sourceFormat = 'auto-markdown';
  const jsonBlockMatch = text.match(/```json(?:\s+zaowu-tokens)?\r?\n([\s\S]*?)```/i);
  if (jsonBlockMatch) {
    try {
      const obj = JSON.parse(jsonBlockMatch[1]);
      if (obj && typeof obj === 'object') {
        parsedTokens = obj.tokens || obj;
        sourceFormat = 'zaowu-json';
      }
    } catch {
      parsedTokens = null;
    }
  }

  const colorMap = {};
  const typographyMap = {};
  const radiusMap = {};
  const spacingMap = {};
  const matchedSources = new Set();

  if (parsedTokens && typeof parsedTokens === 'object') {
    if (parsedTokens.colors && typeof parsedTokens.colors === 'object') {
      Object.assign(colorMap, parsedTokens.colors);
      matchedSources.add('json-tokens');
    }
    if (parsedTokens.typography && typeof parsedTokens.typography === 'object') {
      Object.assign(typographyMap, parsedTokens.typography);
    }
    if (parsedTokens.radius && typeof parsedTokens.radius === 'object') {
      Object.assign(radiusMap, parsedTokens.radius);
    }
    if (parsedTokens.spacing && typeof parsedTokens.spacing === 'object') {
      Object.assign(spacingMap, parsedTokens.spacing);
    }
  }

  // 1. 解析 CSS 变量（兼容 :root { --color-primary: #xxx; } 或正文代码块中散落的 --xxx: #xxx）
  const cssVarRe = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;\r\n}]+)/g;
  let m;
  while ((m = cssVarRe.exec(text)) !== null) {
    const varName = m[1];
    const varVal = m[2].trim();
    const colorKey = matchColorTokenKey(varName);
    if (colorKey && !colorMap[colorKey]) {
      const hex = extractRgbOrHslHex(varVal);
      if (hex) {
        colorMap[colorKey] = hex;
        matchedSources.add('css-vars');
        continue;
      }
    }
    if (/font-?(?:display|heading|title)/i.test(varName) && !typographyMap.fontDisplay) {
      const f = sanitizeFontStack(varVal);
      if (f) { typographyMap.fontDisplay = f; matchedSources.add('css-vars'); }
    } else if (/font-?mono/i.test(varName) && !typographyMap.fontMono) {
      const f = sanitizeFontStack(varVal);
      if (f) typographyMap.fontMono = f;
    } else if (/font-?(?:sans|body|family)/i.test(varName) && !typographyMap.fontSans) {
      const f = sanitizeFontStack(varVal);
      if (f) { typographyMap.fontSans = f; matchedSources.add('css-vars'); }
    }
    const rPx = varVal.match(/(\d+(?:\.\d+)?)\s*px/i);
    if (rPx && /radius/i.test(varName)) {
      const n = Number(rPx[1]);
      if (/-sm\b/i.test(varName) && radiusMap.sm === undefined) radiusMap.sm = n;
      else if (/-xl\b/i.test(varName) && radiusMap.xl === undefined) radiusMap.xl = n;
      else if (/-lg\b/i.test(varName) && radiusMap.lg === undefined) radiusMap.lg = n;
      else if (radiusMap.md === undefined) radiusMap.md = n;
    }
  }

  // 2. 解析 Markdown 表格（支持 2 列/3 列/4 列任意排列，如 | Primary | #2563EB | ... | 或 | 令牌 | 说明 | #xxx |）
  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith('|') || !line.includes('|')) continue;
    if (/^\|[\s:|-]+\|?$/.test(line)) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 2) continue;
    const hexCellIdx = cells.findIndex((c) => Boolean(extractRgbOrHslHex(c)));
    if (hexCellIdx === -1) continue;
    const hex = extractRgbOrHslHex(cells[hexCellIdx]);
    if (!hex) continue;
    for (let i = 0; i < cells.length; i++) {
      if (i === hexCellIdx) continue;
      const key = matchColorTokenKey(cells[i]);
      if (key && !colorMap[key]) {
        colorMap[key] = hex;
        matchedSources.add('md-table');
        break;
      }
    }
  }

  // 3. 解析列表与键值行（兼容 `- Background: #F6F4EF`、`**Primary**: \`#3B82F6\``、`主色：#2C6E69`、`Primary — #5E6AD2`）
  const kvLineRe = /^(?:[-*•]\s+|\d+\.\s+)?\*{0,2}`?([a-zA-Z0-9_\u4e00-\u9fa5.\s/-]{1,36})`?\*{0,2}\s*(?:[:：=]|—|–|-\s+)\s*([^\r\n]+)/;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('|') || line.startsWith('```')) continue;
    const kv = line.match(kvLineRe);
    if (!kv) continue;
    const kRaw = kv[1].trim();
    const vRaw = kv[2].trim();

    const colorKey = matchColorTokenKey(kRaw);
    if (colorKey && !colorMap[colorKey]) {
      const hex = extractRgbOrHslHex(vRaw);
      if (hex) {
        colorMap[colorKey] = hex;
        matchedSources.add('md-list');
        continue;
      }
    }

    // 字体识别
    if (/展示字体|标题字体|display\s*font|heading\s*font|font[- ]?display/i.test(kRaw) && !typographyMap.fontDisplay) {
      const f = sanitizeFontStack(vRaw);
      if (f) { typographyMap.fontDisplay = f; matchedSources.add('typography'); }
    } else if (/等宽字体|mono\s*font|code\s*font|font[- ]?mono/i.test(kRaw) && !typographyMap.fontMono) {
      const f = sanitizeFontStack(vRaw);
      if (f) { typographyMap.fontMono = f; matchedSources.add('typography'); }
    } else if (/无衬线|正文字体|body\s*font|sans\s*font|font[- ]?family|primary\s*font|字体栈|字体/i.test(kRaw) && !typographyMap.fontSans) {
      const f = sanitizeFontStack(vRaw);
      if (f) { typographyMap.fontSans = f; matchedSources.add('typography'); }
    }

    // 基准字号 / 行高
    if (/base\s*size|基准字号|正文字号|body\s*size/i.test(kRaw) && typographyMap.baseSize === undefined) {
      const px = vRaw.match(/(\d{2})(?:\.\d+)?\s*px/i);
      if (px) typographyMap.baseSize = Number(px[1]);
    }
    if (/line[- ]?height|正文行高|行高/i.test(kRaw) && typographyMap.lineHeightBody === undefined) {
      const lh = vRaw.match(/(1\.\d{1,2})/);
      if (lh) typographyMap.lineHeightBody = Number(lh[1]);
    }

    // 间距
    if (/section\s*gap|区块间距/i.test(kRaw) && spacingMap.sectionGap === undefined) {
      const px = vRaw.match(/(\d{2})\s*px/i);
      if (px) spacingMap.sectionGap = Number(px[1]);
    }
    if (/card\s*padding|卡片内边距/i.test(kRaw) && spacingMap.cardPadding === undefined) {
      const px = vRaw.match(/(\d{2})\s*px/i);
      if (px) spacingMap.cardPadding = Number(px[1]);
    }
  }

  // 4. 解析圆角行内写法（`sm=4px md=8px lg=14px` 或 `Border Radius: 12px`）
  const rSm = text.match(/(?:radius[._-]?sm|\bsm\s*[:=]\s*)`?(\d{1,2})\s*px/i);
  const rMd = text.match(/(?:radius[._-]?md|\bmd\s*[:=]\s*)`?(\d{1,2})\s*px/i);
  const rLg = text.match(/(?:radius[._-]?lg|\blg\s*[:=]\s*)`?(\d{1,2})\s*px/i);
  const rXl = text.match(/(?:radius[._-]?xl|\bxl\s*[:=]\s*)`?(\d{1,2})\s*px/i);
  if (rSm && radiusMap.sm === undefined) radiusMap.sm = Number(rSm[1]);
  if (rMd && radiusMap.md === undefined) radiusMap.md = Number(rMd[1]);
  if (rLg && radiusMap.lg === undefined) radiusMap.lg = Number(rLg[1]);
  if (rXl && radiusMap.xl === undefined) radiusMap.xl = Number(rXl[1]);
  if (radiusMap.md === undefined) {
    const genericR = text.match(/(?:border[- ]?radius|圆角(?:体系|大小|规范)?)[^\r\n\d]{0,16}(\d{1,2})\s*px/i);
    if (genericR) {
      const baseR = Number(genericR[1]);
      radiusMap.md = baseR;
      if (radiusMap.sm === undefined) radiusMap.sm = Math.max(0, Math.round(baseR * 0.5));
      if (radiusMap.lg === undefined) radiusMap.lg = Math.min(32, Math.round(baseR * 1.4));
    }
  }

  // 5. 解析 Tailwind theme.extend.colors 风格（`primary: '#xxx'` / `"accent": "#xxx"`）
  const twColorRe = /["']?([a-zA-Z0-9_-]{2,24})["']?\s*:\s*["'](#[0-9a-fA-F]{3,8})["']/g;
  while ((m = twColorRe.exec(text)) !== null) {
    const key = matchColorTokenKey(m[1]);
    if (key && !colorMap[key]) {
      colorMap[key] = expandHex(m[2]);
      matchedSources.add('tailwind-json');
    }
  }

  // 6. 兜底提取文中出现的高频 Hex（当一份外部 DESIGN.md 写了非标准命名但包含色板时）
  const extractedColorCount = Object.keys(colorMap).length;
  if (extractedColorCount === 0) {
    const hexes = [];
    const anyHexRe = /#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g;
    while ((m = anyHexRe.exec(text)) !== null) {
      const norm = expandHex(m[0]);
      if (norm && !hexes.includes(norm)) hexes.push(norm);
      if (hexes.length >= 6) break;
    }
    if (hexes.length > 0) {
      colorMap.primary = hexes[0];
      if (hexes[1]) colorMap.accent = hexes[1];
      if (hexes[2]) colorMap.bg = hexes[2];
      if (hexes[3]) colorMap.surface = hexes[3];
      if (hexes[4]) colorMap.text = hexes[4];
      matchedSources.add('hex-fallback');
    }
  }

  // 7. 智能派生缺失的伴生色，保证暗夜/浅色外部 DESIGN.md 渲染协调且可读
  if (colorMap.bg && !colorMap.text) {
    colorMap.text = isDarkHex(colorMap.bg) ? '#F2F4F8' : '#18181B';
  }
  if (colorMap.bg && !colorMap.surface) {
    colorMap.surface = isDarkHex(colorMap.bg) ? '#151924' : '#FFFFFF';
  }
  if (colorMap.bg && !colorMap.textMuted) {
    colorMap.textMuted = isDarkHex(colorMap.bg) ? '#A3ADC2' : '#52525B';
  }
  if (colorMap.bg && !colorMap.border) {
    colorMap.border = isDarkHex(colorMap.bg) ? '#293042' : '#DFDFDA';
  }
  if (colorMap.primary && !colorMap.onPrimary) {
    colorMap.onPrimary = pickAutoOnPrimary(colorMap.primary);
  }
  if (colorMap.primary && !colorMap.primaryHover) {
    colorMap.primaryHover = colorMap.primary;
  }

  // 8. 提取设计原则/规范条款（兼容中英文小节名）
  const rules = [];
  const rulesSectionRe = /^##+\s*(?:[一二三四五六七八九十\d]+[、.\s]*)?(?:品牌调性|核心规则|设计原则|视觉规范|规范条款|design\s*principles?|rules?|guidelines?|do'?s?\s*&\s*don'?ts?|visual\s*direction|aesthetic|brand\s*voice)[^\r\n]*\r?\n([\s\S]*?)(?:\r?\n##+\s|$)/gim;
  let secMatch;
  while ((secMatch = rulesSectionRe.exec(text)) !== null) {
    for (const line of secMatch[1].split(/\r?\n/)) {
      const cleaned = line.trim().replace(/^[-*•]\s+/, '').replace(/^\d+\.\s+/, '').trim();
      if (cleaned && cleaned.length >= 6 && cleaned.length <= 160 && !cleaned.startsWith('|') && !cleaned.startsWith('```')) {
        if (!rules.includes(cleaned)) rules.push(cleaned);
      }
      if (rules.length >= 8) break;
    }
    if (rules.length >= 8) break;
  }

  if (rules.length === 0) {
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (/^[-*•]\s+/.test(line)) {
        const cleaned = line.replace(/^[-*•]\s+/, '').trim();
        if (cleaned.length >= 12 && cleaned.length <= 120 && !/#[0-9a-f]{3,6}/i.test(cleaned) && !cleaned.includes('```')) {
          rules.push(cleaned);
          if (rules.length >= 5) break;
        }
      }
    }
  }

  const titleMatch = text.match(/^#\s+(.+?)(?:\s*[·|—-]\s*DESIGN\.md)?\s*$/im);
  const descMatch = text.match(/^>\s+(.+)$/m);

  const mergedRawTokens = {
    ...(parsedTokens && typeof parsedTokens === 'object' ? parsedTokens : {}),
    colors: colorMap,
    typography: typographyMap,
    radius: radiusMap,
    spacing: spacingMap,
  };
  const tokens = normalizeTokens(mergedRawTokens);
  const contrast = validateTokenContrast(tokens);

  const detectedName = meta.name || (titleMatch ? titleMatch[1].replace(/\s*DESIGN\.md$/i, '').trim() : '导入设计系统');
  const safeSlug = String(meta.id || detectedName || 'imported-design')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36) || `imported-${Date.now().toString(36).slice(-6)}`;

  return {
    id: meta.id || safeSlug,
    name: detectedName,
    category: meta.category || '外部导入',
    brandTone: meta.brandTone || (isDarkHex(tokens.colors.bg) ? '深邃暗场 · 高对比现代质感' : '清晰克制 · 高可读品牌质感'),
    description: descMatch ? descMatch[1].trim() : `自 DESIGN.md 智能解析（提取 ${Object.keys(colorMap).length} 个颜色令牌、${rules.length} 条设计规则）`,
    schemaVersion: meta.schemaVersion || TOKEN_SCHEMA.version,
    tokens,
    rules,
    contrast,
    parsedSummary: {
      sourceFormat,
      matchedSources: Array.from(matchedSources),
      extractedColorCount: Object.keys(colorMap).length,
      extractedColorKeys: Object.keys(colorMap),
      extractedFontCount: Object.keys(typographyMap).length,
      extractedRadiusCount: Object.keys(radiusMap).length,
      rulesCount: rules.length,
    },
  };
}

function isValidColorValue(val) {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  return Boolean(expandHex(trimmed)) || /^(?:rgb[a]?\(|hsl[a]?\(|oklch\(|color-mix\(|var\()/i.test(trimmed);
}

function evaluateLayerItems(rawSrc, specs) {
  const missing = [];
  const fallback = [];
  const invalid = [];
  const items = specs.map((spec) => {
    const val = spec.read(rawSrc);
    const present = val !== undefined && val !== null && val !== '';
    const ok = present && spec.validate(val);
    if (!present) {
      missing.push(spec.key);
      fallback.push(spec.key);
    } else if (!ok) {
      invalid.push(spec.key);
    }
    return { key: spec.key, label: spec.label, present, ok, confidence: ok ? 'high' : (present ? 'low' : 'fallback') };
  });
  const total = items.length;
  const valid = items.filter((it) => it.ok).length;
  const coverage = total === 0 ? 1 : valid / total;
  return { total, valid, missing, fallback, invalid, coverage: Number(coverage.toFixed(4)), items };
}

/**
 * 评估品牌设计 Token 契约完整度（A1 核心必需 / A2 结构与层级 / B 增强语义与动效视频规范）。
 * 返回 { ok, score, grade, recommendRebuild, layers: { A1, A2, B }, errors, warnings, contrast }。
 */
function evaluateTokenContract(rawTokens = {}, options = {}) {
  const src = rawTokens && typeof rawTokens === 'object' ? rawTokens : {};
  const colors = src.colors || src.color || {};
  const typography = src.typography || src.font || {};
  const radius = src.radius;
  const spacing = src.spacing;
  const shadows = src.shadows || src.shadow;
  const motion = src.motion;
  const videoSpec = src.videoSpec || src.video;

  const isNonEmptyStr = (v) => typeof v === 'string' && v.trim().length > 0;
  const isNonEmptyObj = (v) => Boolean(v && typeof v === 'object' && Object.keys(v).length > 0);
  const isValidSectionObj = (v, keys) => isNonEmptyObj(v) && keys.some((k) => v[k] !== undefined && v[k] !== null && v[k] !== '');

  const A1 = evaluateLayerItems({ colors, typography }, [
    { key: 'colors.bg', label: '画布背景色', read: (s) => s.colors.bg, validate: isValidColorValue },
    { key: 'colors.surface', label: '卡片表面色', read: (s) => s.colors.surface, validate: isValidColorValue },
    { key: 'colors.text', label: '主文本色', read: (s) => s.colors.text, validate: isValidColorValue },
    { key: 'colors.primary', label: '品牌主色', read: (s) => s.colors.primary, validate: isValidColorValue },
    { key: 'colors.onPrimary', label: '主色上文字色', read: (s) => s.colors.onPrimary, validate: isValidColorValue },
    { key: 'colors.accent', label: '辅助强调色', read: (s) => s.colors.accent, validate: isValidColorValue },
    { key: 'typography.fontSans', label: '无衬线字体栈', read: (s) => s.typography.fontSans, validate: isNonEmptyStr },
  ]);

  const A2 = evaluateLayerItems({ colors, typography, radius, spacing }, [
    { key: 'colors.border', label: '边框分隔线色', read: (s) => s.colors.border, validate: isValidColorValue },
    { key: 'colors.textMuted', label: '次要文本色', read: (s) => s.colors.textMuted, validate: isValidColorValue },
    { key: 'typography.fontDisplay', label: '标题展示字体栈', read: (s) => s.typography.fontDisplay, validate: isNonEmptyStr },
    { key: 'radius', label: '圆角体系', read: (s) => s.radius, validate: (v) => isValidSectionObj(v, ['sm', 'md', 'lg', 'xl']) },
    { key: 'spacing', label: '间距密度体系', read: (s) => s.spacing, validate: (v) => isValidSectionObj(v, ['unit', 'density', 'sectionGap', 'cardPadding']) },
  ]);

  const B = evaluateLayerItems({ colors, shadows, motion, videoSpec }, [
    { key: 'colors.success', label: '成功语义色', read: (s) => s.colors.success, validate: isValidColorValue },
    { key: 'colors.warning', label: '警示语义色', read: (s) => s.colors.warning, validate: isValidColorValue },
    { key: 'colors.danger', label: '危险语义色', read: (s) => s.colors.danger, validate: isValidColorValue },
    { key: 'shadows', label: '阴影层级', read: (s) => s.shadows, validate: (v) => isValidSectionObj(v, ['sm', 'md', 'lg']) },
    { key: 'motion', label: '动效曲线与时长', read: (s) => s.motion, validate: (v) => isValidSectionObj(v, ['easeStandard', 'durationFast', 'durationBase']) },
    { key: 'videoSpec', label: '视频安全区与字幕规范', read: (s) => s.videoSpec, validate: (v) => isValidSectionObj(v, ['safeMarginTopPct', 'safeMarginBottomPct', 'subtitleFont', 'subtitleSizePx']) },
  ]);

  const normalized = normalizeTokens(src);
  const contrast = validateTokenContrast(normalized);
  const errors = [];
  const warnings = [];

  for (const key of A1.invalid) errors.push(`A1 核心令牌格式非法: ${key}`);
  for (const key of A1.missing) {
    if (options.strictA1) errors.push(`缺少 A1 核心必需令牌: ${key}`);
    else warnings.push(`缺少 A1 核心令牌 ${key}，已使用保守默认值`);
  }
  for (const key of A2.missing) warnings.push(`缺少 A2 结构令牌 ${key}，建议补齐`);
  for (const key of A2.invalid) warnings.push(`A2 结构令牌格式异常: ${key}`);
  for (const key of B.missing) warnings.push(`缺少 B 增强令牌 ${key}，动效/视频联动将采用默认规范`);
  for (const key of B.invalid) warnings.push(`B 增强令牌格式异常: ${key}`);

  if (contrast.score < 60) {
    errors.push(`WCAG 对比度评分过低 (${contrast.score}%)，请修正背景/文字配色`);
  } else if (contrast.score < 80) {
    warnings.push(`WCAG 对比度评分偏低 (${contrast.score}%)，建议优化主次文字对比`);
  }

  const rawScore = (A1.coverage * 0.65 + A2.coverage * 0.2 + B.coverage * 0.15) * 100;
  const contrastPenalty = contrast.score < 80 ? Math.round((80 - contrast.score) * 0.25) : 0;
  const score = Math.max(0, Math.min(100, Math.round(rawScore) - contrastPenalty));
  const grade = score >= 80 ? 'excellent' : score >= 60 ? 'usable' : score >= 40 ? 'needs-review' : 'needs-rebuild';
  const ok = errors.length === 0;
  const recommendRebuild = grade === 'needs-review' || grade === 'needs-rebuild' || !ok;

  return {
    ok,
    score,
    grade,
    recommendRebuild,
    layers: { A1, A2, B },
    errors,
    warnings,
    contrast,
  };
}

module.exports = {
  TOKEN_SCHEMA,
  expandHex,
  contrastRatio,
  getDefaultTokens,
  normalizeTokens,
  validateTokenContrast,
  evaluateTokenContract,
  tokensToCssVariables,
  tokensToSubtitleStyle,
  serializeDesignMarkdown,
  parseDesignMarkdown,
};
