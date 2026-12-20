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
const { extractTokens } = require('../../shared/design-token-evidence.cjs');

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
]);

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

function buildTweaksManifest(designSystem) {
  const tokens = normalizeTokens(designSystem?.tokens || {});
  const paletteOptions = Array.isArray(designSystem?.paletteOptions) && designSystem.paletteOptions.length > 0
    ? designSystem.paletteOptions
    : [
      { id: 'brand-default', label: '品牌默认', primary: tokens.colors.primary, accent: tokens.colors.accent },
      { id: 'ink-warm', label: '墨炭暖橙', primary: '#18181B', accent: '#D9774F' },
      { id: 'celadon-slate', label: '青瓷石板', primary: '#2C6E69', accent: '#3E7FA6' },
    ];
  return {
    version: '1.0.0',
    designSystemId: designSystem?.id || 'custom',
    controls: [
      {
        id: 'palette',
        type: 'palette',
        label: '主辅色组合',
        cssVars: ['--zw-ds-primary', '--zw-ds-accent'],
        value: paletteOptions[0].id,
        options: paletteOptions,
      },
      {
        id: 'baseSize',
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
        id: 'radiusLg',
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
        id: 'lineHeightBody',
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
        id: 'surfaceMode',
        type: 'segmented',
        label: '画布明暗',
        value: 'system',
        options: [
          { id: 'system', label: '跟随预设' },
          { id: 'light', label: '浅色纸感' },
          { id: 'dark', label: '深邃暗场' },
        ],
      },
    ],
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
  document.addEventListener('DOMContentLoaded', function () { document.body.appendChild(overlay); });
  if (document.body) { document.body.appendChild(overlay); }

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
    if (data.type === 'zw-design:apply-tweaks') {
      var vars = data.vars || {};
      var root = document.documentElement;
      Object.keys(vars).forEach(function (k) {
        if (k.indexOf('--') === 0) root.style.setProperty(k, String(vars[k]));
      });
      if (data.surfaceMode) {
        root.setAttribute('data-zw-surface', String(data.surfaceMode));
      }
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

function renderArtifactHtml({ templateId, title, brief, designSystem }) {
  const tokens = normalizeTokens(designSystem?.tokens || {});
  const styles = buildSharedStyles(tokens);
  const safeTitle = escapeHtml(title || '未命名设计产物');
  const safeBrief = escapeHtml(brief || '以统一 DESIGN.md 令牌构建的高审美活交互产物，支持实时调优与元素级定点批注。');
  const safeBrand = escapeHtml(designSystem?.name || 'ZaoWu Design');
  const bridge = buildBridgeScript();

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
  if (effectiveText && dataZwId) {
    const safeIdPat = escapeRegExp(dataZwId);
    const re = new RegExp(`(<([a-zA-Z0-9-]+)[^>]*\\bdata-zw-id=["']${safeIdPat}["'][^>]*>)([\\s\\S]*?)(<\\/\\2>)`, 'i');
    if (re.test(nextHtml)) {
      nextHtml = nextHtml.replace(re, `$1${escapeHtml(effectiveText)}$4`);
      textReplaced = true;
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

  const origLines = String(html || '').split('\n').length;
  const changedUnits = (textReplaced ? 1 : 0) + (stylePatched ? 1 : 0);
  const preservedPct = Math.max(92, Math.min(100, Number((100 - (changedUnits / Math.max(10, origLines)) * 100).toFixed(1))));

  return {
    html: nextHtml,
    targetSelector,
    textReplaced,
    stylePatched,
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

/**
 * 五维设计自评审门禁（满分 50 分）。
 */
function evaluateDesignArtifact({ html = '', tokens = {}, designMd = '' }) {
  const norm = normalizeTokens(tokens);
  const contrast = validateTokenContrast(norm);
  const src = String(html || '');
  const issues = [];

  // 1. 品牌 Token 一致性（0-10）
  const varRefs = (src.match(/var\(--zw-ds-/g) || []).length;
  const bodyOnly = src.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<script[\s\S]*?<\/script>/gi, '');
  const inlineHexCount = (bodyOnly.match(/#[0-9a-fA-F]{3,6}\b/g) || []).length;
  let tokenScore = 6;
  if (varRefs >= 8) tokenScore += 2;
  if (varRefs >= 16) tokenScore += 1;
  if (inlineHexCount === 0 && designMd.includes('zaowu-tokens')) tokenScore += 1;
  if (inlineHexCount > 0) {
    tokenScore = Math.max(4, tokenScore - Math.min(3, inlineHexCount));
    issues.push({
      id: 'inline-hex',
      dimension: 'tokenConsistency',
      severity: 'warning',
      message: `正文模板中检测到 ${inlineHexCount} 处内联硬编码色值，建议收敛为 CSS 变量令牌。`,
      fixAction: 'tokenize-colors',
    });
  }
  tokenScore = Math.min(10, tokenScore);

  // 2. 视觉信息层级（0-10）
  const hasH1 = /<h1\b/i.test(src);
  const hasH2OrH3 = /<h[23]\b/i.test(src);
  const hasCta = /zw-btn-primary|zw-btn-accent/i.test(src);
  const hasPill = /zw-pill/i.test(src);
  let hierarchyScore = 5 + (hasH1 ? 2 : 0) + (hasH2OrH3 ? 1 : 0) + (hasCta ? 1 : 0) + (hasPill ? 1 : 0);
  if (!hasH1) {
    issues.push({
      id: 'missing-h1',
      dimension: 'visualHierarchy',
      severity: 'warning',
      message: '缺少清晰的一级标题 <h1>，首屏视觉锚点不够突出。',
      fixAction: 'ensure-heading-meta',
    });
  }
  hierarchyScore = Math.min(10, hierarchyScore);

  // 3. 细节排版对齐（0-10）
  const hasGridOrFlex = /display\s*:\s*(?:grid|flex)/i.test(src);
  const hasLineHeight = /line-height/i.test(src);
  const contrastGood = contrast.score >= 80;
  let layoutScore = 5 + (hasGridOrFlex ? 2 : 0) + (hasLineHeight ? 1 : 0) + (contrastGood ? 2 : 0);
  if (!contrastGood) {
    issues.push({
      id: 'low-contrast',
      dimension: 'layoutAlignment',
      severity: 'error',
      message: `WCAG 对比度合规分仅 ${contrast.score}%，建议调整文本色或主色提高可读性。`,
      fixAction: 'boost-contrast',
    });
  }
  layoutScore = Math.min(10, layoutScore);

  // 4. 交互功能完整性（0-10）
  const dataZwIds = (src.match(/data-zw-id=/g) || []).length;
  const hasResponsive = /@media\s*\(max-width/i.test(src);
  const hasAria = /aria-label=/i.test(src);
  const hasBridge = /data-zw-bridge="1"/i.test(src);
  let interactScore = 4 + (dataZwIds >= 4 ? 2 : 0) + (hasResponsive ? 1 : 0) + (hasAria ? 1 : 0) + (hasBridge ? 2 : 0);
  if (!hasAria) {
    issues.push({
      id: 'missing-aria',
      dimension: 'interactivity',
      severity: 'info',
      message: '部分交互元素缺少 aria-label 无障碍标注，可一键补齐。',
      fixAction: 'add-aria',
    });
  }
  interactScore = Math.min(10, interactScore);

  // 5. 审美独特性（0-10）
  const hasCjkFont = /Noto Sans CJK|Noto Serif CJK|PingFang|Songti|MiSans|HarmonyOS/i.test(norm.typography.fontSans + norm.typography.fontDisplay);
  const hasRadiusScale = norm.radius.lg > norm.radius.sm;
  const hasShadow = Boolean(norm.shadows.sm && norm.shadows.md);
  const hasMotion = Boolean(norm.motion.easeStandard);
  let aestheticScore = 5 + (hasCjkFont ? 2 : 0) + (hasRadiusScale ? 1 : 0) + (hasShadow ? 1 : 0) + (hasMotion ? 1 : 0);
  aestheticScore = Math.min(10, aestheticScore);

  const dimensions = [
    { key: 'tokenConsistency', label: '品牌 Token 一致性', score: tokenScore, max: 10 },
    { key: 'visualHierarchy', label: '视觉信息层级', score: hierarchyScore, max: 10 },
    { key: 'layoutAlignment', label: '细节排版对齐', score: layoutScore, max: 10 },
    { key: 'interactivity', label: '交互功能完整性', score: interactScore, max: 10 },
    { key: 'aestheticDistinctiveness', label: '审美独特性', score: aestheticScore, max: 10 },
  ];
  const totalScore = dimensions.reduce((sum, d) => sum + d.score, 0);

  return {
    totalScore,
    maxScore: 50,
    grade: totalScore >= 45 ? '卓越' : totalScore >= 38 ? '良好' : totalScore >= 30 ? '合格' : '待优化',
    contrast,
    dimensions,
    issues,
    reviewedAt: new Date().toISOString(),
  };
}

function applyAutoFixes(html, tokens) {
  let fixedHtml = String(html || '');
  const nextTokens = normalizeTokens(tokens);
  const appliedFixes = [];

  // 1. 若对比度偏低，微调文本色至高对比
  const contrast = validateTokenContrast(nextTokens);
  if (contrast.score < 80) {
    nextTokens.colors.onPrimary = '#FFFFFF';
    fixedHtml = updateRootCssVar(fixedHtml, '--zw-ds-on-primary', '#FFFFFF');
    appliedFixes.push('提升主色反色文字对比度');
  }

  // 2. 为无 aria-label 的 button 补齐基础可读标注
  const beforeAria = fixedHtml;
  fixedHtml = fixedHtml.replace(/<button(?![^>]*aria-label=)([^>]*)>([^<]+)<\/button>/gi, (m, attrs, text) => {
    const clean = text.trim();
    if (!clean) return m;
    return `<button${attrs} aria-label="${escapeHtml(clean)}">${text}</button>`;
  });
  if (fixedHtml !== beforeAria) {
    appliedFixes.push('补齐按钮 aria-label 无障碍标注');
  }

  // 3. 若缺少行高约束则补充
  if (!/line-height\s*:/i.test(fixedHtml) && fixedHtml.includes('</style>')) {
    fixedHtml = fixedHtml.replace('</style>', 'body { line-height: var(--zw-ds-lh-body, 1.6); }\n</style>');
    appliedFixes.push('注入全局正文行高规范');
  }

  // 4. 确保存在响应式规则
  if (!/@media\s*\(max-width/i.test(fixedHtml) && fixedHtml.includes('</style>')) {
    fixedHtml = fixedHtml.replace('</style>', '@media (max-width: 760px) { .zw-shell { padding: 16px; } }\n</style>');
    appliedFixes.push('补充移动端响应式断点');
  }

  return { html: fixedHtml, tokens: nextTokens, appliedFixes };
}

/**
 * 构建真实可编辑的 OpenXML PPTX（基于 JSZip）。
 * 16:9 宽屏画布（12192000 x 6858000 EMU），含真实可编辑文本框、色块形状与当前设计系统 Theme。
 */
async function buildRealPptxBuffer({ title, brief, designSystem, templateId }) {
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

  const deckSlides = buildDeckSlides(title || 'ZaoWu Design Deck', brief, designSystem);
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
  zip.file(`${compName}.jsx`, `import React from 'react';
import './tokens.css';

/**
 * 由 ZaoWu Design Studio 无损导出的 React + Tailwind 组件骨架。
 * 标题：${meta.title}
 * 模板：${meta.templateId}
 */
export default function ${compName}({ title = ${JSON.stringify(meta.title)}, brief = ${JSON.stringify(meta.brief || '')} }) {
  return (
    <section className="min-h-screen bg-[var(--zw-ds-bg)] text-[var(--zw-ds-text)] p-6">
      <div className="mx-auto max-w-5xl rounded-lg border border-[var(--zw-ds-border)] bg-[var(--zw-ds-surface)] p-8">
        <span className="inline-flex rounded-full bg-[var(--zw-ds-surface-muted)] px-3 py-1 text-xs">
          ${meta.designSystemName}
        </span>
        <h1 className="mt-4 text-3xl font-semibold">{title}</h1>
        <p className="mt-3 text-[var(--zw-ds-text-muted)]">{brief}</p>
        <div className="mt-6 flex gap-3">
          <button type="button" className="rounded-md bg-[var(--zw-ds-primary)] px-5 py-2.5 text-[var(--zw-ds-on-primary)]">
            主要操作
          </button>
          <button type="button" className="rounded-md border border-[var(--zw-ds-border)] px-5 py-2.5">
            查看详情
          </button>
        </div>
      </div>
    </section>
  );
}
`);
  zip.file('preview.html', html);
  zip.file('README.md', `# ${meta.title} (React + Tailwind Handoff)\n\n包含：\n- \`${compName}.jsx\`\n- \`tailwind.config.js\`\n- \`tokens.css\` / \`tokens.json\`\n- \`DESIGN.md\`\n- \`preview.html\`（完整离线交互参考稿）\n`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function buildVue3Zip({ meta, tokens, designMd, html }) {
  const JSZip = loadJSZip();
  const zip = new JSZip();
  const cssVars = tokensToCssVariables(tokens, ':root');
  zip.file('tokens.css', `${cssVars}\n`);
  zip.file('tokens.json', JSON.stringify(tokens, null, 2));
  zip.file('DESIGN.md', designMd);
  zip.file('ZaoWuArtifact.vue', `<script setup>
defineProps({
  title: { type: String, default: ${JSON.stringify(meta.title)} },
  brief: { type: String, default: ${JSON.stringify(meta.brief || '')} },
});
</script>

<template>
  <section class="zw-export-shell">
    <div class="zw-export-card">
      <span class="zw-export-pill">${escapeHtml(meta.designSystemName)}</span>
      <h1>{{ title }}</h1>
      <p>{{ brief }}</p>
      <div class="zw-export-actions">
        <button type="button" class="zw-export-btn-primary">主要操作</button>
        <button type="button" class="zw-export-btn-ghost">查看详情</button>
      </div>
    </div>
  </section>
</template>

<style scoped>
@import './tokens.css';
.zw-export-shell { min-height: 100vh; background: var(--zw-ds-bg); color: var(--zw-ds-text); padding: 24px; }
.zw-export-card { max-width: 980px; margin: 0 auto; background: var(--zw-ds-surface); border: 1px solid var(--zw-ds-border); border-radius: var(--zw-ds-r-lg); padding: 32px; }
.zw-export-pill { display: inline-flex; padding: 4px 10px; border-radius: 999px; background: var(--zw-ds-surface-muted); font-size: 12px; }
.zw-export-actions { display: flex; gap: 12px; margin-top: 24px; }
.zw-export-btn-primary { background: var(--zw-ds-primary); color: var(--zw-ds-on-primary); border: none; border-radius: var(--zw-ds-r-md); padding: 10px 18px; }
.zw-export-btn-ghost { background: transparent; color: var(--zw-ds-text); border: 1px solid var(--zw-ds-border); border-radius: var(--zw-ds-r-md); padding: 10px 18px; }
</style>
`);
  zip.file('preview.html', html);
  zip.file('README.md', `# ${meta.title} (Vue 3 Handoff)\n\n包含：\n- \`ZaoWuArtifact.vue\`\n- \`tokens.css\` / \`tokens.json\`\n- \`DESIGN.md\`\n- \`preview.html\`\n`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function createDesignStudioService(options = {}) {
  const baseDir = path.resolve(options.baseDir || path.join(process.cwd(), 'outputs', 'design-studio'));
  const systemsDir = path.join(baseDir, 'systems');
  const artifactsDir = path.join(baseDir, 'artifacts');
  const exportsDir = path.join(baseDir, 'exports');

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
      contrast: validateTokenContrast(p.tokens),
    }));
    const customs = getCustomSystems().map((c) => ({
      ...c,
      builtin: false,
      contrast: validateTokenContrast(c.tokens),
    }));
    return {
      ok: true,
      systems: [...presets, ...customs],
      templates: TEMPLATE_CATALOG,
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
          templateId: meta.templateId,
          designSystemId: meta.designSystemId,
          designSystemName: meta.designSystemName,
          updatedAt: meta.updatedAt,
          createdAt: meta.createdAt,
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
    return {
      ok: true,
      artifact: {
        ...meta,
        dir,
        htmlPath,
        html: fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, 'utf8') : '',
        designMd: fs.existsSync(mdPath) ? fs.readFileSync(mdPath, 'utf8') : '',
        tokens: readJsonSafe(tokensPath, {}),
        tweaksManifest: readJsonSafe(manifestPath, { controls: [] }),
        subtitleStyle: tokensToSubtitleStyle(readJsonSafe(tokensPath, {})),
      },
    };
  };

  const createArtifact = async (payload = {}) => {
    ensureWorkspace();
    const templateId = TEMPLATE_CATALOG.some((t) => t.id === payload.templateId) ? payload.templateId : 'prototype';
    const system = payload.designSystem
      ? payload.designSystem
      : (findSystemById(payload.designSystemId) || { id: 'default', name: '默认设计系统', tokens: normalizeTokens({}) });
    const title = String(payload.title || `${TEMPLATE_CATALOG.find((t) => t.id === templateId).label}`).trim();
    const brief = String(payload.brief || '').trim();
    const id = safeId(payload.id || `${templateId}-${crypto.randomBytes(3).toString('hex')}`, `art-${Date.now().toString(36)}`);
    const dir = getArtifactDir(id);
    ensureDir(dir);

    const tokens = normalizeTokens(system.tokens || {});
    const designMd = payload.designMd
      ? String(payload.designMd)
      : serializeDesignMarkdown({ ...system, tokens });
    const tweaksManifest = buildTweaksManifest({ ...system, tokens });
    const html = payload.html
      ? String(payload.html)
      : renderArtifactHtml({ templateId, title, brief, designSystem: { ...system, tokens } });

    const review = evaluateDesignArtifact({ html, tokens, designMd });
    const now = new Date().toISOString();
    const meta = {
      id,
      title,
      brief,
      templateId,
      designSystemId: system.id || 'custom',
      designSystemName: system.name || '自定义设计系统',
      createdAt: now,
      updatedAt: now,
      version: 1,
      pins: [],
      history: [{ version: 1, action: 'create', summary: `基于「${system.name || '预设'}」创建「${title}」`, at: now }],
      latestReview: review,
    };

    fs.writeFileSync(path.join(dir, 'index.html'), html, 'utf8');
    fs.writeFileSync(path.join(dir, 'DESIGN.md'), designMd, 'utf8');
    writeJsonAtomic(path.join(dir, 'tokens.json'), tokens);
    writeJsonAtomic(path.join(dir, 'tweaks.manifest.json'), tweaksManifest);
    writeJsonAtomic(path.join(dir, 'reviews.json'), [review]);
    writeJsonAtomic(path.join(dir, 'meta.json'), meta);

    return getArtifact({ artifactId: id });
  };

  const patchElement = async (payload = {}) => {
    const dir = getArtifactDir(payload.artifactId);
    const meta = readJsonSafe(path.join(dir, 'meta.json'));
    if (!meta) return { ok: false, error: '未找到目标产物' };

    const htmlPath = path.join(dir, 'index.html');
    const currentHtml = fs.readFileSync(htmlPath, 'utf8');
    // 备份上一版本便于回滚
    const histDir = ensureDir(path.join(dir, 'history'));
    fs.writeFileSync(path.join(histDir, `v${meta.version}.html`), currentHtml, 'utf8');

    const patchResult = applySurgicalPatchToHtml(currentHtml, {
      dataZwId: payload.dataZwId || '',
      selector: payload.selector || '',
      instruction: payload.instruction || '',
      stylePatch: payload.stylePatch || null,
      textPatch: payload.textPatch || '',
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
      preservedPct: patchResult.preservedPct,
      appliedCss: patchResult.appliedCss,
      appliedText: patchResult.appliedText,
      createdAt: now,
    };

    const tokens = readJsonSafe(path.join(dir, 'tokens.json'), {});
    const designMd = fs.existsSync(path.join(dir, 'DESIGN.md')) ? fs.readFileSync(path.join(dir, 'DESIGN.md'), 'utf8') : '';
    const nextReview = evaluateDesignArtifact({ html: patchResult.html, tokens, designMd });

    meta.version = (meta.version || 1) + 1;
    meta.updatedAt = now;
    meta.pins = [...(meta.pins || []), pinRecord];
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
    writeJsonAtomic(path.join(dir, 'meta.json'), meta);

    const loaded = await getArtifact({ artifactId: meta.id });
    return {
      ...loaded,
      patch: patchResult,
      pin: pinRecord,
    };
  };

  const applyTweaks = async (payload = {}) => {
    const dir = getArtifactDir(payload.artifactId);
    const meta = readJsonSafe(path.join(dir, 'meta.json'));
    if (!meta) return { ok: false, error: '未找到目标产物' };

    const htmlPath = path.join(dir, 'index.html');
    const tokensPath = path.join(dir, 'tokens.json');
    let html = fs.readFileSync(htmlPath, 'utf8');
    const tokens = normalizeTokens(readJsonSafe(tokensPath, {}));
    const vars = payload.vars && typeof payload.vars === 'object' ? payload.vars : {};

    for (const [varName, rawVal] of Object.entries(vars)) {
      if (!varName.startsWith('--')) continue;
      html = updateRootCssVar(html, varName, String(rawVal));
      if (varName === '--zw-ds-primary') tokens.colors.primary = String(rawVal);
      if (varName === '--zw-ds-accent') tokens.colors.accent = String(rawVal);
      if (varName === '--zw-ds-fs-base') tokens.typography.baseSize = Number(String(rawVal).replace(/px$/i, '')) || tokens.typography.baseSize;
      if (varName === '--zw-ds-r-lg') tokens.radius.lg = Number(String(rawVal).replace(/px$/i, '')) || tokens.radius.lg;
      if (varName === '--zw-ds-density') tokens.spacing.density = Number(rawVal) || tokens.spacing.density;
      if (varName === '--zw-ds-lh-body') tokens.typography.lineHeightBody = Number(rawVal) || tokens.typography.lineHeightBody;
    }

    if (payload.surfaceMode === 'light' || payload.surfaceMode === 'dark') {
      if (/data-zw-surface="[^"]*"/i.test(html)) {
        html = html.replace(/data-zw-surface="[^"]*"/i, `data-zw-surface="${payload.surfaceMode}"`);
      } else {
        html = html.replace('<html ', `<html data-zw-surface="${payload.surfaceMode}" `);
      }
    }

    const designMd = serializeDesignMarkdown({
      id: meta.designSystemId,
      name: meta.designSystemName,
      tokens,
    });
    const nextReview = evaluateDesignArtifact({ html, tokens, designMd });
    const now = new Date().toISOString();
    meta.updatedAt = now;
    meta.latestReview = nextReview;
    meta.history = [
      ...(meta.history || []),
      { version: meta.version, action: 'tweaks', summary: `零 Token 实时调优保存（更新 ${Object.keys(vars).length} 项变量）`, at: now },
    ];

    fs.writeFileSync(htmlPath, html, 'utf8');
    writeJsonAtomic(tokensPath, tokens);
    fs.writeFileSync(path.join(dir, 'DESIGN.md'), designMd, 'utf8');
    writeJsonAtomic(path.join(dir, 'meta.json'), meta);

    return getArtifact({ artifactId: meta.id });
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

  const exportHandoff = async (payload = {}) => {
    ensureWorkspace();
    const loaded = await getArtifact({ artifactId: payload.artifactId });
    if (!loaded.ok) return loaded;
    const art = loaded.artifact;
    const format = String(payload.format || 'html').toLowerCase();
    const stamp = Date.now().toString(36);
    const baseName = `${safeId(art.id)}-${stamp}`;

    if (format === 'html') {
      const fileName = `${baseName}.html`;
      const outputPath = path.join(exportsDir, fileName);
      fs.writeFileSync(outputPath, art.html, 'utf8');
      return { ok: true, format, outputPath, fileName, size: Buffer.byteLength(art.html, 'utf8') };
    }

    if (format === 'pdf-pack' || format === 'pdf') {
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
        tip: '已导出打印级 HTML/PDF 规范册，用浏览器打印为 PDF 即可获得矢量印刷级文件。',
      };
    }

    if (format === 'pptx') {
      const system = findSystemById(art.designSystemId) || { id: art.designSystemId, name: art.designSystemName, tokens: art.tokens };
      const buf = await buildRealPptxBuffer({
        title: art.title,
        brief: art.brief,
        designSystem: { ...system, tokens: art.tokens },
        templateId: art.templateId,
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

  return {
    baseDir,
    listSystems,
    extractTokens: handleExtractTokens,
    listArtifacts,
    createArtifact,
    getArtifact,
    patchElement,
    applyTweaks,
    selfReview,
    exportHandoff,
    parseDesignMarkdown,
  };
}

module.exports = {
  createDesignStudioService,
  TEMPLATE_CATALOG,
  evaluateDesignArtifact,
  applySurgicalPatchToHtml,
  buildRealPptxBuffer,
};
