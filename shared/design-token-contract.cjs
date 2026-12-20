'use strict';
/**
 * 品牌设计系统契约（DESIGN.md 解析/序列化器 与 TOKEN_SCHEMA）。
 * 同时约束 UI 设计产物（Web/App/Deck/矩阵）与视频画面/字幕安全区规范。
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

function parseDesignMarkdown(markdown = '') {
  const text = String(markdown || '');
  const meta = {};
  const fmMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fmMatch) {
    for (const line of fmMatch[1].split(/\r?\n/)) {
      const idx = line.indexOf(':');
      if (idx > 0) {
        const key = line.slice(0, idx).trim();
        const val = line.slice(idx + 1).trim();
        if (key) meta[key] = val;
      }
    }
  }

  let parsedTokens = null;
  const jsonBlockMatch = text.match(/```json(?:\s+zaowu-tokens)?\r?\n([\s\S]*?)```/i);
  if (jsonBlockMatch) {
    try {
      const obj = JSON.parse(jsonBlockMatch[1]);
      if (obj && typeof obj === 'object') {
        parsedTokens = obj.tokens || obj;
      }
    } catch {
      parsedTokens = null;
    }
  }

  if (!parsedTokens) {
    const colorMap = {};
    const tableRowRe = /\|\s*`?colors\.([a-zA-Z0-9_]+)`?\s*\|[^|]*\|\s*`?(#[0-9a-fA-F]{3,8})`?\s*\|/g;
    let m;
    while ((m = tableRowRe.exec(text)) !== null) {
      colorMap[m[1]] = expandHex(m[2]);
    }
    const kvColorRe = /[-*]\s*([a-zA-Z0-9_.-]+)\s*[:：]\s*`?(#[0-9a-fA-F]{3,8})`?/g;
    while ((m = kvColorRe.exec(text)) !== null) {
      const key = m[1].replace(/^colors\./, '');
      if (TOKEN_SCHEMA.colors[key] && !colorMap[key]) {
        colorMap[key] = expandHex(m[2]);
      }
    }
    parsedTokens = { colors: colorMap };
  }

  const rules = [];
  const rulesSection = text.match(/##\s*一[、. ]*品牌调性与核心规则\r?\n([\s\S]*?)(?:\r?\n##\s|$)/);
  if (rulesSection) {
    for (const line of rulesSection[1].split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.startsWith('- ')) rules.push(trimmed.slice(2).trim());
    }
  }

  const titleMatch = text.match(/^#\s+(.+?)(?:\s*·\s*DESIGN\.md)?\s*$/m);
  const descMatch = text.match(/^>\s+(.+)$/m);
  const tokens = normalizeTokens(parsedTokens);

  return {
    id: meta.id || 'parsed-design-system',
    name: meta.name || (titleMatch ? titleMatch[1].trim() : '解析设计系统'),
    category: meta.category || '解析导入',
    brandTone: meta.brandTone || '清晰克制',
    description: descMatch ? descMatch[1].trim() : '',
    schemaVersion: meta.schemaVersion || TOKEN_SCHEMA.version,
    tokens,
    rules,
    contrast: validateTokenContrast(tokens),
  };
}

module.exports = {
  TOKEN_SCHEMA,
  expandHex,
  contrastRatio,
  getDefaultTokens,
  normalizeTokens,
  validateTokenContrast,
  tokensToCssVariables,
  tokensToSubtitleStyle,
  serializeDesignMarkdown,
  parseDesignMarkdown,
};
