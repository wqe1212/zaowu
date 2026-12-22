'use strict';
/**
 * ZaoWu Design Studio 五维设计自评审与自动修复模块（零保底注水）。
 */
const {
  normalizeTokens,
  validateTokenContrast,
  tokensToCssVariables,
} = require('../../../shared/design-token-contract.cjs');

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function updateRootCssVar(html, varName, value) {
  const esc = String(varName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(${esc}\\s*:\\s*)([^;}\\n]+)(;?)`);
  if (re.test(html)) {
    return html.replace(re, `$1${value}$3`);
  }
  const rootMatch = html.match(/:root\s*\{/);
  if (rootMatch) {
    return html.replace(/:root\s*\{/, `:root {\n  ${varName}: ${value};`);
  }
  return html;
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

module.exports = {
  calcHexRelativeLuminance,
  extractVisiblePlainText,
  extractBriefKeywords,
  evaluateDesignArtifact,
  calcWcagContrastRatio,
  applyAutoFixes,
};
