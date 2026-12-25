import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { ZwIcon } from './Icons.jsx';
import { ZwSelect, ZwModelPicker, ZwPopover } from './ui/index.js';
import DirectManipulationCanvas from './design/DirectManipulationCanvas.jsx';
import BrandKitDrawer from './design/BrandKitDrawer.jsx';
import TouchEditQueueBar from './design/TouchEditQueueBar.jsx';
import ExecutionFeed from './director/ExecutionFeed.jsx';
import ThinkingFold from './director/ThinkingFold.jsx';
import LiveStatusFooter from './director/LiveStatusFooter.jsx';
import { DirectorAskChoicesCard } from './DirectorGuidedCards.jsx';
import MarkdownMessageView from './MarkdownMessageView.jsx';
import {
  buildSanitizedDiagnosticsReport,
  copyDiagnosticsText,
  openFeedbackIssue,
} from '../utils/diagnostics.js';
import visualCodeSync from '../../shared/visual-code-sync.cjs';
import dtcgTokensMod from '../../shared/dtcg-tokens.cjs';
import commandTransaction from '../../shared/command-transaction.cjs';
import liveArtifactContractMod from '../../shared/live-artifact-contract.cjs';

const { createDesignScene, compileSceneToCode, parseCodeToScene } = visualCodeSync;
const { toDtcgTokens } = dtcgTokensMod;
const { createTransactionManager } = commandTransaction;
const liveContract = liveArtifactContractMod?.default || liveArtifactContractMod || {};
const {
  TWEAK_CATEGORIES = ['color', 'typography', 'radius', 'spacing', 'motion', 'copy'],
  BRIDGE_MESSAGE_TYPES = {
    SET_PIN_MODE: 'zw-design:set-pin-mode',
    ELEMENT_PICKED: 'zw-design:element-picked',
    ESCAPE: 'zw-design:escape',
    APPLY_TWEAKS: 'zw-design:apply-tweaks',
    APPLY_DOM_PATCH: 'zw-design:apply-dom-patch',
    DOM_PATCH_ACK: 'zw-design:dom-patch-ack',
    HIGHLIGHT_ELEMENT: 'zw-design:highlight-element',
    SYNC_PINS: 'zw-design:sync-pins',
    HYPERFRAMES_CONTROL: 'zw-design:hyperframes-control',
    HYPERFRAMES_STATE: 'zw-design:hyperframes-state',
  },
  normalizeArtifactKind = (raw) => String(raw || 'prototype').toLowerCase(),
} = liveContract;

const VIEWPORTS = [
  { id: 'desktop', label: '桌面', width: 1200, height: 760, ratioLabel: '16:10' },
  { id: 'mobile', label: '手机', width: 390, height: 693, ratioLabel: '9:16' },
  { id: 'square', label: '主图', width: 640, height: 640, ratioLabel: '1:1' },
  { id: 'deck', label: '演示', width: 960, height: 540, ratioLabel: '16:9' },
];

const TEMPLATE_ITEMS = [
  { id: 'prototype', kind: 'prototype', label: '交互原型', icon: 'layers', firstClass: true },
  { id: 'deck', kind: 'deck', label: '演示 Deck', icon: 'columns-3', firstClass: true },
  { id: 'poster', kind: 'poster', label: '平面/电商海报', icon: 'sparkles', firstClass: true },
  { id: 'hyperframes', kind: 'hyperframes', label: 'HyperFrames 动效', icon: 'film', firstClass: true },
  { id: 'landing', kind: 'prototype', label: '品牌营销落地页', icon: 'layout-grid' },
  { id: 'dashboard', kind: 'prototype', label: '实时数据看板', icon: 'sliders-horizontal' },
  { id: 'matrix', kind: 'poster', label: '多尺寸视觉矩阵', icon: 'image' },
  { id: 'social-pack', kind: 'poster', label: '小红书多图套装', icon: 'copy' },
  { id: 'pricing', kind: 'prototype', label: 'SaaS 阶梯定价页', icon: 'scale' },
  { id: 'email-edm', kind: 'prototype', label: '营销邮件 EDM', icon: 'file-text' },
  { id: 'brand-guide', kind: 'prototype', label: '品牌规范手册', icon: 'book-open' },
];

const HANDOFF_FORMATS = [
  { id: 'png', label: '高清 PNG', desc: '确定性静态画面快照（PNG）', icon: 'image' },
  { id: 'svg', label: '矢量 SVG', desc: '无损可缩放矢量快照（SVG）', icon: 'sparkles' },
  { id: 'mp4', label: '1080P MP4 动效', desc: 'HyperFrames 确定性 1080P MP4 视频', icon: 'video' },
  { id: 'pptx', label: '可编辑 PPTX', desc: '标准 OpenXML 原生文本框与主题色', icon: 'columns-3' },
  { id: 'pdf-pack', label: 'PDF 规范手册', desc: '打印级设计系统与色板文档', icon: 'book-open' },
  { id: 'html', label: '单文件 HTML', desc: '完全内联，离线双击可交互打开', icon: 'file-text' },
  { id: 'react-tailwind', label: 'React + Tailwind', desc: '组件与 Token 源码 ZIP', icon: 'code-xml' },
  { id: 'vue3', label: 'Vue 3 源码包', desc: 'SFC 与 CSS 变量 ZIP', icon: 'layers' },
  { id: 'mcp-handoff', label: 'MCP Payload', desc: '供 Coding Agent 直接读取落地', icon: 'plug' },
];

const TWEAK_CATEGORY_LABELS = {
  color: '色彩',
  typography: '字体',
  radius: '圆角',
  spacing: '间距',
  motion: '动效',
  copy: '文案',
};

const HYPERFRAMES_RATES = [0.5, 1, 1.5, 2];

const ZOOM_OPTIONS = [
  { value: 'fit', label: '适应' },
  { value: '0.5', label: '50%' },
  { value: '0.75', label: '75%' },
  { value: '1', label: '100%' },
];

// 与 6 维内置精修控件一一对应的变量集合，避免与 tweaksManifest.controls 重复渲染双份滑块
const BUILTIN_TWEAK_VARS = new Set([
  '--zw-ds-primary',
  '--zw-ds-accent',
  '--zw-ds-bg',
  '--zw-ds-surface',
  '--zw-ds-fs-base',
  '--zw-ds-lh-body',
  '--zw-ds-r-md',
  '--zw-ds-r-lg',
  '--zw-ds-density',
  '--zw-ds-section-gap',
  '--zw-ds-motion-scale',
  '--zw-ds-duration-base',
  '--zw-ds-dur-base',
]);

const QUICK_PROMPTS = [
  {
    id: 'hf-launch',
    tag: 'HyperFrames 动效',
    label: '60fps 新品发布片头动效',
    templateId: 'hyperframes',
    systemHint: 'ai-startup',
    prompt: '设计一段 60fps 商业发布会 HyperFrames 声明式时间轴片头动效短片，可导出 1080P MP4',
  },
  {
    id: 'apple-landing',
    tag: '落地页',
    label: 'Apple 极简新品官网',
    templateId: 'landing',
    systemHint: 'apple',
    prompt: '设计一个极简高端旗舰硬件新品官网，大字阶克制留白，科技蓝行动点清晰',
  },
  {
    id: 'ai-deck',
    tag: '路演 PPT',
    label: 'AI 独角兽融资路演 Deck',
    templateId: 'deck',
    systemHint: 'ai-startup',
    prompt: '生成一份 6 页 AI Agent 独角兽融资路演 Web Deck，暗夜未来感，可导出 PPTX',
  },
  {
    id: 'social-tea',
    tag: '小红书套装',
    label: '东方茶器社媒多图套装',
    templateId: 'social-pack',
    systemHint: 'oriental',
    prompt: '做一套 4 张 3:4 东方茶器冷萃新品小红书多图套装，宋式瓷白与朱砂点睛',
  },
  {
    id: 'stripe-pricing',
    tag: '定价页',
    label: 'Stripe 质感 SaaS 定价页',
    templateId: 'pricing',
    systemHint: 'stripe',
    prompt: '设计一套支持月付和年付切换的 SaaS 阶梯定价页，深靛蓝墨色与清晰权益对比',
  },
  {
    id: 'coffee-poster',
    tag: '主视觉海报',
    label: '精品咖啡秋季特展海报',
    templateId: 'poster',
    systemHint: 'coffee',
    prompt: '设计一张精品咖啡烘焙秋季特展主视觉海报，燕麦奶与焦糖暖香氛围',
  },
  {
    id: 'linear-dash',
    tag: '数据看板',
    label: 'Linear 暗夜投放复盘看板',
    templateId: 'dashboard',
    systemHint: 'linear',
    prompt: '做一个暗夜极客风投放复盘实时数据看板，包含 ROI、转化趋势图与渠道明细',
  },
];

const FOLLOWUP_CHIPS = [
  '把主标题改得更有品牌质感',
  '圆角更柔和，留白加大',
  '帮我做五维设计自评审',
  '导出可编辑 PPTX',
];

const STREAM_STEPS = [
  { id: 'planning', label: '规划' },
  { id: 'tokens', label: '注入令牌' },
  { id: 'streaming', label: '实时绘制' },
  { id: 'done', label: '完稿' },
];

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

const DEFAULT_DESIGN_AGENTS = [
  { id: 'design-director', name: '全案设计总监', shortName: '设计总监', role: '综合策划 · 原型 / 海报 / Deck 统筹', badge: '综合', defaultTemplateId: 'landing' },
  { id: 'ui-prototyper', name: '交互原型师', shortName: '原型师', role: '高保真 Web / App 交互原型与组件状态', badge: '原型', defaultTemplateId: 'prototype' },
  { id: 'brand-visual', name: '品牌视觉官', shortName: '视觉官', role: '主视觉海报 · 社媒套图 · DESIGN.md 令牌严控', badge: '品牌', defaultTemplateId: 'poster' },
  { id: 'motion-director', name: 'HyperFrames 动效导演', shortName: '动效师', role: '60fps 声明式时间轴发布片头与动态图形', badge: '60fps', defaultTemplateId: 'hyperframes' },
  { id: 'design-critic', name: '视觉评审官', shortName: '评审官', role: '真实 WCAG / 布局 / 需求覆盖审计与精准修复', badge: '评审', defaultTemplateId: 'landing' },
];

function extractSafeModelText(raw) {
  if (!raw) return '';
  if (typeof raw === 'string') return raw.trim();
  if (typeof raw === 'object') return String(raw.modelId || raw.model || raw.id || raw.name || '').trim();
  return String(raw).trim();
}

function resolveDesignApi() {
  const api = typeof window !== 'undefined' ? window.zaowuAPI : null;
  if (!api) return null;
  return {
    listSystems: api.designListSystems,
    listAgents: api.designListAgents,
    agentTurn: api.designAgentTurn,
    listSkills: api.designListSkills,
    importSkillDir: api.designImportSkillDir,
    pickAndImportSkillDir: api.designPickAndImportSkillDir,
    removeSkillDir: api.designRemoveSkillDir,
    reloadSkills: api.designReloadSkills,
    searchSkillData: api.designSearchSkillData,
    readSkillRef: api.designReadSkillRef,
    runSkillScript: api.designRunSkillScript,
    loadConversation: api.designLoadConversation,
    saveConversation: api.designSaveConversation,
    clearConversation: api.designClearConversation,
    undoRevision: api.designUndo,
    redoRevision: api.designRedo,
    pickReferenceImages: api.designPickReferenceImages,
    extractTokens: api.designExtractTokens,
    importMarkdown: api.designImportMarkdown,
    exportMarkdown: api.designExportMarkdown,
    pickMarkdownFile: api.designPickMarkdownFile,
    onStream: api.onDesignStream,
    listArtifacts: api.designListArtifacts,
    createArtifact: api.designCreateArtifact,
    updateArtifact: api.designUpdateArtifact,
    getArtifact: api.designGetArtifact,
    patchElement: api.designPatchElement,
    applyTouchEditQueue: api.designApplyTouchEditQueue,
    refreshArtifact: api.designRefreshArtifact,
    applyTweaks: api.designApplyTweaks,
    selfReview: api.designSelfReview,
    exportHandoff: api.designExportHandoff,
    pickDir: api.pickDir,
    showInFolder: api.showInFolder,
  };
}

function stripUrlsFromPrompt(text) {
  return String(text || '')
    .replace(/https?:\/\/[^\s，。；;、！？!?"'<>()（）【】]+/gi, ' ')
    .replace(/\bwww\.[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\s，。；;、！？!?"'<>()（）【】]*)?/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function inferTemplateFromPrompt(text) {
  const s = stripUrlsFromPrompt(text).toLowerCase();
  if (/hyperframes|动效|片头|动画短片|转场|60fps|motion/.test(s)) return 'hyperframes';
  if (/小红书|多图|轮播|种草卡片|social/.test(s)) return 'social-pack';
  if (/海报|主视觉|特展|峰会|poster/.test(s)) return 'poster';
  if (/定价|价格表|套餐|pricing/.test(s)) return 'pricing';
  if (/邮件|edm|newsletter|营销信/.test(s)) return 'email-edm';
  if (/品牌手册|规范手册|设计规范|brand-guide/.test(s)) return 'brand-guide';
  if (/ppt|deck|路演|演示|幻灯片|汇报|slide/.test(s)) return 'deck';
  if (/看板|仪表盘|报表|dashboard|数据|roi|统计/.test(s)) return 'dashboard';
  if (/矩阵|主图|banner|社媒|多尺寸|电商图|matrix/.test(s)) return 'matrix';
  if (/原型|app|后台|页面交互|prototype|产品界面/.test(s)) return 'prototype';
  return 'landing';
}

function inferTitleFromPrompt(text, templateId) {
  const cleaned = stripUrlsFromPrompt(text)
    .replace(/^(请|帮我|给我|我要|想|麻烦|参考|仿照|模仿|照着|根据|按照|基于|生成|设计|做|制作|创建)+/g, '')
    .replace(/^(一个|一份|一套|个|张|款|的)+/g, '')
    .trim();
  const raw = cleaned
    .split(/[，。；;\n！？!?]/)[0]
    .trim();
  if (raw && raw.length >= 2 && raw.length <= 24) return raw;
  if (raw && raw.length > 24) return raw.slice(0, 24).trim();
  const found = TEMPLATE_ITEMS.find((t) => t.id === templateId);
  return found ? found.label : '活交互设计稿';
}

function matchSystemByHint(systems, hint, text) {
  if (!Array.isArray(systems) || systems.length === 0) return null;
  const query = `${hint || ''} ${stripUrlsFromPrompt(text)}`.toLowerCase();
  const findBy = (re) => systems.find((s) => re.test(`${s.id} ${s.name} ${s.englishName || ''} ${s.category || ''} ${s.description || ''}`.toLowerCase()));
  if (/apple|苹果|发布|极简新品/.test(query)) return findBy(/apple|极简产品/);
  if (/linear|极客暗夜|研发工具/.test(query)) return findBy(/linear|极客暗夜/);
  if (/stripe|支付|清算/.test(query)) return findBy(/stripe/);
  if (/notion|暖纸|知识协作/.test(query)) return findBy(/notion|暖纸/);
  if (/vercel|单色|瑞士网格/.test(query)) return findBy(/vercel|单色/);
  if (/airbnb|民宿|温暖生活/.test(query)) return findBy(/airbnb|温暖生活/);
  if (/美妆|奢华|香氛|高定|luxury/.test(query)) return findBy(/luxury|美妆|奢华/);
  if (/咖啡|烘焙|手冲|coffee/.test(query)) return findBy(/coffee|咖啡|烘焙/);
  if (/医疗|健康|生物|health/.test(query)) return findBy(/health|医疗|健康/);
  if (/ai-startup|独角兽|大模型路演/.test(query)) return findBy(/ai-startup|独角兽/);
  if (/茶|东方|瓷|国风|文旅|oriental/.test(query)) return findBy(/茶|东方|瓷|oriental|tea/);
  if (/金融|投研|银行|理性|fintech/.test(query)) return findBy(/金融|fintech|finance/);
  if (/极客|工业|硬件|数码|消费电子/.test(query)) return findBy(/工业|极客|硬件|电子/);
  if (/saas|中台|数据|b2b|企业服务/.test(query)) return findBy(/saas|中台|b2b|企业/);
  if (/大促|电商|转化|promo|ecommerce/.test(query)) return findBy(/大促|电商|转化/);
  if (/新消费|编辑|生活方式/.test(query)) return findBy(/新消费|编辑/);
  return null;
}

function buildExportFormatFromPrompt(text) {
  const s = String(text || '').toLowerCase();
  if (/pptx|ppt/.test(s)) return 'pptx';
  if (/react|tailwind/.test(s)) return 'react-tailwind';
  if (/vue/.test(s)) return 'vue3';
  if (/pdf|手册|规范/.test(s)) return 'pdf-pack';
  if (/mcp|cursor|claude/.test(s)) return 'mcp-handoff';
  if (/html|离线|单文件/.test(s)) return 'html';
  return '';
}

function buildTweakPatchFromPrompt(text, currentVars = {}) {
  const s = String(text || '').toLowerCase();
  const vars = {};
  const notes = [];
  if (/圆角.*(大|柔和|圆润|更圆)/.test(s) || /更圆润|更柔和/.test(s)) {
    vars['--zw-ds-r-md'] = '16px';
    vars['--zw-ds-r-lg'] = '24px';
    notes.push('圆角已调柔和');
  } else if (/圆角.*(小|方|硬朗|直角|锐利)/.test(s)) {
    vars['--zw-ds-r-md'] = '4px';
    vars['--zw-ds-r-lg'] = '8px';
    notes.push('圆角已收紧偏硬朗');
  }
  if (/留白.*(大|宽|松|舒展|呼吸)/.test(s) || /更透气|更宽松/.test(s)) {
    vars['--zw-ds-density'] = '1.25';
    notes.push('留白密度已加大');
  } else if (/紧凑|密度高|信息更多/.test(s)) {
    vars['--zw-ds-density'] = '0.88';
    notes.push('版面已调为紧凑高密度');
  }
  if (/字.*(大|醒目)/.test(s)) {
    const prev = parseFloat(currentVars['--zw-ds-fs-base'] || '14') || 14;
    vars['--zw-ds-fs-base'] = `${Math.min(18, Math.round(prev + 1))}px`;
    notes.push('基准字号已放大');
  } else if (/字.*(小|精致|细腻)/.test(s)) {
    const prev = parseFloat(currentVars['--zw-ds-fs-base'] || '14') || 14;
    vars['--zw-ds-fs-base'] = `${Math.max(12, Math.round(prev - 1))}px`;
    notes.push('基准字号已调精致');
  }
  return { vars, notes };
}

function extractQuotedText(text) {
  const m = String(text || '').match(/[「“"']([^」”"']{1,60})[」”"']/);
  return m ? m[1].trim() : '';
}

function parseDesignMarkdownPreview(markdownText) {
  const src = String(markdownText || '').trim();
  if (!src) return null;
  const colors = [];
  const hexMatchRe = new RegExp('#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![0-9a-fA-F])', 'g');
  let m;
  while ((m = hexMatchRe.exec(src)) !== null) {
    let val = m[0].toUpperCase();
    if (val.length === 4) {
      val = `#${val[1]}${val[1]}${val[2]}${val[2]}${val[3]}${val[3]}`;
    }
    if (!colors.includes(val)) colors.push(val);
    if (colors.length >= 8) break;
  }
  const titleMatch = src.match(/^#\s+(.+?)(?:\s*[·|—-]\s*DESIGN\.md)?\s*$/im);
  const nameMeta = src.match(/^name\s*:\s*(.+)$/im);
  const fontMatch = src.match(/(?:font(?:-sans|-display|-family)?|字体(?:栈)?)\s*[:：]\s*`?([^`\r\n;]{3,64})/i);
  const radiusMatch = src.match(/(?:border[- ]?radius|圆角)\s*[:：]?\s*(\d{1,2}\s*px)/i);
  return {
    name: (nameMeta ? nameMeta[1].trim() : (titleMatch ? titleMatch[1].trim() : '')),
    colors,
    fontHint: fontMatch ? fontMatch[1].trim() : '',
    radiusHint: radiusMatch ? radiusMatch[1].trim() : '',
  };
}

function injectIframeBridge(rawHtml, pinEnabled) {
  const html = String(rawHtml || '');
  if (!html) return '';
  if (html.includes('data-zw-bridge="1"')) return html;
  const bridge = `<script data-zw-bridge="1">(function(){
    var pinOn = ${pinEnabled ? 'true' : 'false'};
    var hl = null;
    var pinLayer = null;
    function ensureHl(){
      if(hl) return hl;
      hl = document.createElement('div');
      hl.id = '__zw_pin_hl';
      hl.style.cssText = 'position:fixed;pointer-events:none;z-index:99999;border:2px solid currentColor;border-radius:6px;opacity:0.75;transition:all 80ms ease;display:none;';
      document.body.appendChild(hl);
      return hl;
    }
    function ensurePinLayer(){
      if(pinLayer) return pinLayer;
      pinLayer = document.createElement('div');
      pinLayer.id = '__zw_pin_layer';
      pinLayer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:99998;';
      document.body.appendChild(pinLayer);
      return pinLayer;
    }
    function buildSelector(el){
      if(!el || el === document.body) return 'body';
      var zwId = el.getAttribute && el.getAttribute('data-zw-id');
      if(zwId) return '[data-zw-id="' + zwId + '"]';
      if(el.id) return '#' + el.id;
      var cls = (typeof el.className === 'string' ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0,2) : []);
      return el.tagName.toLowerCase() + (cls.length ? '.' + cls.join('.') : '');
    }
    function applySinglePatch(p){
      if(!p || typeof p !== 'object') return false;
      var patched = false;
      if(p.vars && typeof p.vars === 'object'){
        Object.keys(p.vars).forEach(function(vk){
          if(vk.indexOf('--') === 0) document.documentElement.style.setProperty(vk, String(p.vars[vk]));
        });
        patched = true;
      }
      var sel = p.selector || (p.dataZwId ? '[data-zw-id="' + p.dataZwId + '"]' : '');
      var el = sel ? document.querySelector(sel) : null;
      if(el){
        if(p.textContent !== undefined && p.textContent !== null) el.textContent = String(p.textContent);
        else if(p.textPatch) el.textContent = String(p.textPatch);
        if(p.innerHTML !== undefined && p.innerHTML !== null) el.innerHTML = String(p.innerHTML);
        var styleObj = p.style || p.stylePatch;
        if(styleObj && typeof styleObj === 'object'){
          Object.keys(styleObj).forEach(function(sk){
            var cssKey = sk.replace(/[A-Z]/g, function(m){ return '-' + m.toLowerCase(); });
            el.style.setProperty(cssKey, String(styleObj[sk]));
          });
        }
        if(Array.isArray(p.appliedCss)){
          p.appliedCss.forEach(function(decl){
            var idx = String(decl || '').indexOf(':');
            if(idx > 0){
              var k = String(decl).slice(0, idx).trim();
              var v = String(decl).slice(idx + 1).replace(/;\\s*$/, '').trim();
              if(k && v) el.style.setProperty(k, v);
            }
          });
        }
        patched = true;
      }
      return patched;
    }
    var lastStreamCss = '';
    var lastStreamHtml = '';
    var pendingStreamHtml = '';
    var streamRafId = 0;
    var lastStreamFlushAt = 0;
    function syncAttrs(curEl, nextEl){
      var oldAttrs = curEl.attributes;
      for(var oi = oldAttrs.length - 1; oi >= 0; oi--){
        var oa = oldAttrs[oi].name;
        if(!nextEl.hasAttribute(oa)) curEl.removeAttribute(oa);
      }
      var newAttrs = nextEl.attributes;
      for(var ni = 0; ni < newAttrs.length; ni++){
        var na = newAttrs[ni];
        if(curEl.getAttribute(na.name) !== na.value){
          curEl.setAttribute(na.name, na.value);
        }
      }
    }
    function morphChildren(curParent, nextParent){
      var curIdx = 0;
      var nextChild = nextParent.firstChild;
      while(nextChild){
        var curChild = curParent.childNodes[curIdx];
        if(curChild && (curChild.id === '__zw_pin_hl' || curChild.id === '__zw_pin_layer')){
          curIdx++;
          continue;
        }
        var clonedNext;
        if(!curChild){
          clonedNext = document.importNode(nextChild, true);
          curParent.appendChild(clonedNext);
          curIdx++;
        } else if(curChild.nodeType === nextChild.nodeType && curChild.nodeType === 3){
          if(curChild.nodeValue !== nextChild.nodeValue) curChild.nodeValue = nextChild.nodeValue;
          curIdx++;
        } else if(curChild.nodeType === nextChild.nodeType && curChild.nodeType === 1 && curChild.tagName === nextChild.tagName){
          syncAttrs(curChild, nextChild);
          morphChildren(curChild, nextChild);
          curIdx++;
        } else {
          clonedNext = document.importNode(nextChild, true);
          curParent.replaceChild(clonedNext, curChild);
          curIdx++;
        }
        nextChild = nextChild.nextSibling;
      }
      while(curParent.childNodes.length > curIdx){
        var tail = curParent.childNodes[curIdx];
        if(tail && (tail.id === '__zw_pin_hl' || tail.id === '__zw_pin_layer')){
          curIdx++;
          continue;
        }
        curParent.removeChild(tail);
      }
    }
    function flushStreamHtml(){
      streamRafId = 0;
      var nextHtml = pendingStreamHtml;
      if(!nextHtml || typeof nextHtml !== 'string' || nextHtml === lastStreamHtml) return;
      lastStreamHtml = nextHtml;
      lastStreamFlushAt = Date.now();
      try {
        var keepScrollY = window.scrollY || (document.scrollingElement ? document.scrollingElement.scrollTop : 0);
        var doc = new DOMParser().parseFromString(nextHtml, 'text/html');
        var nextStyles = Array.prototype.map.call(doc.querySelectorAll('style'), function(s){ return s.textContent || ''; }).join('\\n');
        var hostStyle = document.getElementById('__zw_stream_style');
        if(!hostStyle){
          hostStyle = document.createElement('style');
          hostStyle.id = '__zw_stream_style';
          document.head.appendChild(hostStyle);
        }
        if(nextStyles && nextStyles !== lastStreamCss){
          lastStreamCss = nextStyles;
          hostStyle.textContent = nextStyles;
        }
        if(doc.body){
          morphChildren(document.body, doc.body);
          if(hl && hl.parentNode !== document.body) document.body.appendChild(hl);
          if(pinLayer && pinLayer.parentNode !== document.body) document.body.appendChild(pinLayer);
          if(keepScrollY > 0 && document.scrollingElement){
            document.scrollingElement.scrollTop = keepScrollY;
          }
        }
      } catch (e) {}
    }
    function applyStreamHtml(nextHtml){
      if(!nextHtml || typeof nextHtml !== 'string') return;
      pendingStreamHtml = nextHtml;
      var nowTs = Date.now();
      if(!streamRafId){
        if(nowTs - lastStreamFlushAt >= 120){
          streamRafId = (window.requestAnimationFrame || function(cb){ return setTimeout(cb, 16); })(flushStreamHtml);
        } else {
          streamRafId = setTimeout(flushStreamHtml, Math.max(24, 120 - (nowTs - lastStreamFlushAt)));
        }
      }
    }
    window.addEventListener('message', function(ev){
      var d = ev && ev.data;
      if(!d || typeof d !== 'object') return;
      if(d.type === 'zw-design:stream-html'){
        applyStreamHtml(d.html);
        return;
      }
      if(d.type === 'zw-pin-mode' || d.type === 'zw-design:set-pin-mode'){
        pinOn = !!d.enabled;
        if(!pinOn && hl) hl.style.display = 'none';
      } else if(d.type === 'zw-apply-tweaks' || d.type === 'zw-design:apply-tweaks'){
        if(d.vars){
          Object.keys(d.vars).forEach(function(k){
            document.documentElement.style.setProperty(k, String(d.vars[k]));
            if(k === '--zw-ds-duration-base') document.documentElement.style.setProperty('--zw-ds-dur-base', String(d.vars[k]));
          });
        }
        if(d.motionScale !== undefined && window.__timelines && window.__timelines.main && typeof window.__timelines.main.timeScale === 'function'){
          window.__timelines.main.timeScale(Number(d.motionScale) || 1);
        }
        if(d.copy && typeof d.copy === 'object'){
          var list = Array.isArray(d.copy) ? d.copy : Object.keys(d.copy).map(function(k){ return { dataZwId: k, value: d.copy[k] }; });
          list.forEach(function(slot){
            if(!slot || slot.value === undefined) return;
            var cSel = slot.selector || (slot.dataZwId ? '[data-zw-id="' + slot.dataZwId + '"]' : '');
            var cEl = cSel ? document.querySelector(cSel) : null;
            if(cEl) cEl.textContent = String(slot.value);
          });
        }
      } else if(d.type === 'zw-design:apply-dom-patch'){
        var t0 = (window.performance && window.performance.now) ? window.performance.now() : Date.now();
        var ok = false;
        if(Array.isArray(d.patches) && d.patches.length > 0){
          d.patches.forEach(function(item){ if(applySinglePatch(item)) ok = true; });
        } else {
          ok = applySinglePatch(d);
        }
        var t1 = (window.performance && window.performance.now) ? window.performance.now() : Date.now();
        window.parent.postMessage({
          type: 'zw-design:dom-patch-ack',
          id: d.id || '',
          selector: d.selector || '',
          dataZwId: d.dataZwId || '',
          ok: ok,
          durationMs: Number((t1 - t0).toFixed(2)),
        }, '*');
      } else if(d.type === 'zw-design:sync-pins'){
        var layer = ensurePinLayer();
        layer.innerHTML = '';
        var listPins = Array.isArray(d.pins) ? d.pins : [];
        listPins.forEach(function(pin, idx){
          if(!pin || pin.resolved) return;
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = String(idx + 1);
          btn.title = String(pin.comment || pin.label || ('批注 #' + (idx + 1)));
          btn.style.cssText = 'position:absolute;pointer-events:auto;width:22px;height:22px;border-radius:999px;border:2px solid currentColor;background:var(--zw-ds-accent, CanvasText);color:var(--zw-ds-on-primary, Canvas);font-size:11px;font-weight:700;cursor:pointer;transform:translate(-50%,-50%);display:flex;align-items:center;justify-content:center;padding:0;';
          btn.style.left = (Number(pin.xPct) || 50) + '%';
          btn.style.top = (Number(pin.yPct) || 50) + '%';
          btn.addEventListener('click', function(){
            window.parent.postMessage({ type: 'zw-design:highlight-element', dataZwId: pin.dataZwId || '', selector: pin.selector || '' }, '*');
          });
          layer.appendChild(btn);
        });
      } else if(d.type === 'zw-design:highlight-element'){
        var hSel = d.selector || (d.dataZwId ? '[data-zw-id="' + d.dataZwId + '"]' : '');
        var hEl = hSel ? document.querySelector(hSel) : null;
        if(hEl){
          hEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
          var r = hEl.getBoundingClientRect();
          var hBox = ensureHl();
          hBox.style.display = 'block';
          hBox.style.left = Math.max(0, r.left) + 'px';
          hBox.style.top = Math.max(0, r.top) + 'px';
          hBox.style.width = Math.max(4, r.width) + 'px';
          hBox.style.height = Math.max(4, r.height) + 'px';
          setTimeout(function(){ if(!pinOn && hBox) hBox.style.display = 'none'; }, 1400);
        }
      }
    });
    document.addEventListener('keydown', function(ev){
      if(ev.key === 'Escape'){
        window.parent.postMessage({ type: 'zw-design:escape' }, '*');
      }
    });
    document.addEventListener('mousemove', function(ev){
      if(!pinOn) return;
      var target = ev.target && ev.target.closest ? (ev.target.closest('[data-zw-id]') || ev.target) : ev.target;
      if(!target || target === document.documentElement || target === document.body) return;
      var rect = target.getBoundingClientRect();
      var box = ensureHl();
      box.style.display = 'block';
      box.style.left = Math.max(0, rect.left) + 'px';
      box.style.top = Math.max(0, rect.top) + 'px';
      box.style.width = Math.max(4, rect.width) + 'px';
      box.style.height = Math.max(4, rect.height) + 'px';
    }, true);
    document.addEventListener('click', function(ev){
      if(!pinOn) return;
      ev.preventDefault();
      ev.stopPropagation();
      var target = ev.target && ev.target.closest ? (ev.target.closest('[data-zw-id]') || ev.target) : ev.target;
      if(!target || target === document.documentElement) return;
      var rect = target.getBoundingClientRect();
      var zwId = (target.getAttribute && target.getAttribute('data-zw-id')) || '';
      var w = window.innerWidth || 1;
      var h = window.innerHeight || 1;
      window.parent.postMessage({
        type: 'zw-design:element-picked',
        dataZwId: zwId,
        selector: buildSelector(target),
        tag: (target.tagName || '').toLowerCase(),
        textPreview: String(target.innerText || target.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 60),
        xPct: Math.max(0, Math.min(100, Math.round(((rect.left + rect.width / 2) / w) * 100))),
        yPct: Math.max(0, Math.min(100, Math.round(((rect.top + rect.height / 2) / h) * 100))),
      }, '*');
    }, true);
  })();</script>`;
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, `${bridge}</body>`);
  }
  return `${html}${bridge}`;
}

function resolveStageIndex(stage) {
  if (stage === 'planning') return 1;
  if (stage === 'streaming' || stage === 'fallback') return 2;
  if (stage === 'done') return 4;
  return 0;
}

function ensurePerfMetrics() {
  if (typeof window === 'undefined') {
    return {
      lastTweakMs: 0,
      lastDomPatchMs: 0,
      iframeReloadCount: 0,
      tweakCount: 0,
      domPatchCount: 0,
      lastPatchAt: 0,
      lastTweakAt: 0,
    };
  }
  if (!window.__zwDesignPerfMetrics || typeof window.__zwDesignPerfMetrics !== 'object') {
    window.__zwDesignPerfMetrics = {
      lastTweakMs: 0,
      lastDomPatchMs: 0,
      iframeReloadCount: 0,
      tweakCount: 0,
      domPatchCount: 0,
      lastPatchAt: 0,
      lastTweakAt: 0,
    };
  }
  return window.__zwDesignPerfMetrics;
}

function tokensToCssVarMap(tokens = {}) {
  const t = tokens || {};
  const map = {};
  if (t.colors) {
    if (t.colors.bg) map['--zw-ds-bg'] = t.colors.bg;
    if (t.colors.surface) map['--zw-ds-surface'] = t.colors.surface;
    if (t.colors.surfaceMuted) map['--zw-ds-surface-muted'] = t.colors.surfaceMuted;
    if (t.colors.border) map['--zw-ds-border'] = t.colors.border;
    if (t.colors.text) map['--zw-ds-text'] = t.colors.text;
    if (t.colors.textMuted) map['--zw-ds-text-muted'] = t.colors.textMuted;
    if (t.colors.primary) map['--zw-ds-primary'] = t.colors.primary;
    if (t.colors.primaryHover) map['--zw-ds-primary-hover'] = t.colors.primaryHover;
    if (t.colors.onPrimary) map['--zw-ds-on-primary'] = t.colors.onPrimary;
    if (t.colors.accent) map['--zw-ds-accent'] = t.colors.accent;
  }
  if (t.typography) {
    if (t.typography.fontSans) map['--zw-ds-font-sans'] = t.typography.fontSans;
    if (t.typography.fontDisplay) map['--zw-ds-font-display'] = t.typography.fontDisplay;
    if (t.typography.fontMono) map['--zw-ds-font-mono'] = t.typography.fontMono;
    if (t.typography.baseSize) map['--zw-ds-fs-base'] = `${t.typography.baseSize}px`;
    if (t.typography.lineHeightBody) map['--zw-ds-lh-body'] = String(t.typography.lineHeightBody);
  }
  if (t.radius) {
    if (t.radius.sm !== undefined) map['--zw-ds-r-sm'] = `${t.radius.sm}px`;
    if (t.radius.md !== undefined) map['--zw-ds-r-md'] = `${t.radius.md}px`;
    if (t.radius.lg !== undefined) map['--zw-ds-r-lg'] = `${t.radius.lg}px`;
    if (t.radius.xl !== undefined) map['--zw-ds-r-xl'] = `${t.radius.xl}px`;
  }
  if (t.spacing) {
    if (t.spacing.density !== undefined) map['--zw-ds-density'] = String(t.spacing.density);
    if (t.spacing.sectionGap !== undefined) map['--zw-ds-section-gap'] = `${t.spacing.sectionGap}px`;
    if (t.spacing.cardPadding !== undefined) map['--zw-ds-card-pad'] = `${t.spacing.cardPadding}px`;
  }
  if (t.motion) {
    if (t.motion.durationFast !== undefined) map['--zw-ds-dur-fast'] = `${t.motion.durationFast}ms`;
    if (t.motion.durationBase !== undefined) {
      map['--zw-ds-dur-base'] = `${t.motion.durationBase}ms`;
      map['--zw-ds-duration-base'] = `${t.motion.durationBase}ms`;
    }
    if (t.motion.easeStandard) map['--zw-ds-ease'] = t.motion.easeStandard;
  }
  return map;
}

function formatTimeSec(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(2).padStart(5, '0')}`;
}

/**
 * ZaoWu Design Studio（无缝内嵌主舞台 · 4 类核心设计产物 · 增量 DOM Patch · Brand Kit · HyperFrames 60fps）。
 * 严守零硬编码色值、零 Emoji 与 React Hooks 顶层顺序约束。
 */
export default function DesignStudioPanel({
  active = true,
  appState = null,
  slots = null,
  initialArtifactId = '',
  initialDesignSystemId = '',
  initialPrompt = '',
  onSelectDesignSystem,
  onSyncBrandKitToStoryboard,
  onArtifactChange,
  onOpenSettings,
  onStateChange,
  onSaveSlots,
  onToast,
  onClose,
  className = '',
}) {
  const iframeRef = useRef(null);
  const stageRef = useRef(null);
  const bottomBarsRef = useRef(null);
  const chatEndRef = useRef(null);
  const composerRef = useRef(null);
  const fileInputRef = useRef(null);
  const consumedPromptRef = useRef('');
  const pendingPatchTsRef = useRef(new Map());
  const iframeHtmlKeyRef = useRef('');
  const directPersistTimerRef = useRef(null);
  const streamIframeMountedRef = useRef(false);
  const streamHtmlPendingRef = useRef('');
  const streamHtmlFlushTimerRef = useRef(null);
  const convHydratedRef = useRef(false);
  const convSaveTimerRef = useRef(null);
  const [streamBaseDoc, setStreamBaseDoc] = useState('');
  const [bottomBarsHeight, setBottomBarsHeight] = useState(0);
  const [stageError, setStageError] = useState(null);

  const [systems, setSystems] = useState([]);
  const [artifacts, setArtifacts] = useState([]);
  // 零门槛：默认不强制绑定设计系统，留空表示「按需自动匹配，可随时切换」
  const [selectedSystemId, setSelectedSystemId] = useState(initialDesignSystemId || '');
  const [selectedArtifactId, setSelectedArtifactId] = useState(initialArtifactId || '');
  const [selectedTemplateId, setSelectedTemplateId] = useState('landing');
  const [artifact, setArtifact] = useState(null);

  const [loading, setLoading] = useState(false);
  const [busyText, setBusyText] = useState('');
  const [bridgeMissing, setBridgeMissing] = useState(false);

  // 实时流式创作态（右侧画布预览流）
  const [streamState, setStreamState] = useState(null);
  const [stageViewMode, setStageViewMode] = useState('canvas'); // 'canvas' | 'code'

  // 统一实时活动流（左侧对话：实时思考展开 / 无框工具流 / 正文流式 / 等待心跳）
  const [liveTurn, setLiveTurn] = useState(null);

  // 开放复合型 Skill 技能底座状态
  const [skills, setSkills] = useState([]);
  const [skillDirs, setSkillDirs] = useState([]);
  const [activeSkillIds, setActiveSkillIds] = useState([]);
  const [autoMatchSkills, setAutoMatchSkills] = useState(true);
  const [skillPopoverOpen, setSkillPopoverOpen] = useState(false);
  const [manualSkillPath, setManualSkillPath] = useState('');
  const [skillBusy, setSkillBusy] = useState(false);

  // 对话流与输入框（Agentic Design Surface：智能体 + 模型路由 + 多模态参考图 + 三源撤销）
  const [designAgents, setDesignAgents] = useState(DEFAULT_DESIGN_AGENTS);
  const [selectedAgentId, setSelectedAgentId] = useState('design-director');
  const [designChatMode, setDesignChatMode] = useState('agent'); // 'agent' | 'plan'
  const [selectedModelKey, setSelectedModelKey] = useState(''); // '' = 跟随全局创作大脑；否则 'providerId::modelId'
  const [attachments, setAttachments] = useState([]);
  const [revisionState, setRevisionState] = useState({ canUndo: false, canRedo: false });
  const [messages, setMessages] = useState([
    {
      id: 'welcome',
      role: 'assistant',
      text: '直接说出你想做的官网、交互原型、路演 Deck、海报或 60fps 动效（支持贴参考图与网址，无需先选设计系统）。',
      kind: 'welcome',
    },
  ]);
  const [chatInput, setChatInput] = useState('');
  const [pickedElement, setPickedElement] = useState(null);

  // 画布控制
  const [viewportId, setViewportId] = useState('desktop');
  const [zoomMode, setZoomMode] = useState('fit');
  const [stageSize, setStageSize] = useState({ width: 920, height: 640 });
  const [pinMode, setPinMode] = useState(false);
  const [directEditOpen, setDirectEditOpen] = useState(false);
  const [directScene, setDirectScene] = useState(null);
  const directTxRef = useRef(null);
  const [directHistoryMeta, setDirectHistoryMeta] = useState({ canUndo: false, canRedo: false });

  // 按需滑出的右侧辅助抽屉
  const [drawerTab, setDrawerTab] = useState(''); // '' | 'brandkit' | 'tweaks' | 'review' | 'handoff'
  const [tweakCategory, setTweakCategory] = useState('color');
  const [tweakValues, setTweakValues] = useState({});
  const [tweakCopyDrafts, setTweakCopyDrafts] = useState({});
  const [reviewData, setReviewData] = useState(null);
  const [lastExport, setLastExport] = useState(null);

  // 无刷新 DOM Patch 稳定 iframe key（仅切换 artifactId 或显式整稿重建时更新）
  const [iframeDocState, setIframeDocState] = useState({ key: '', src: '', srcDoc: '' });

  // Pinned Review Annotations 与 Touch Edit Queue
  const [pins, setPins] = useState([]);
  const [queueItems, setQueueItems] = useState([]);

  // HyperFrames 60fps 播放状态
  const [hfState, setHfState] = useState({
    currentTime: 0,
    duration: 4,
    fps: 60,
    playing: false,
    rate: 1,
    frame: 0,
    totalFrames: 240,
  });

  // 实测性能指标快照（与 window.__zwDesignPerfMetrics 同步）
  const [perfMetrics, setPerfMetrics] = useState(() => ({ ...ensurePerfMetrics() }));

  // 3 页签导入 DESIGN.md 弹板
  const [showImportModal, setShowImportModal] = useState(false);
  const [importTab, setImportTab] = useState('paste'); // 'paste' | 'file' | 'url'
  const [importName, setImportName] = useState('');
  const [importText, setImportText] = useState('');
  const [importFileName, setImportFileName] = useState('');
  const [importUrl, setImportUrl] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [isDraggingMd, setIsDraggingMd] = useState(false);

  // 查看/复制当前 DESIGN.md 弹板
  const [showViewMdModal, setShowViewMdModal] = useState(false);
  const [viewingMdText, setViewingMdText] = useState('');
  const [viewingMdTitle, setViewingMdTitle] = useState('');

  const notify = useCallback((text, isError = false) => {
    onToast?.(text, isError ? 'err' : 'ok');
  }, [onToast]);

  const appendMsg = useCallback((msg) => {
    setMessages((prev) => [...prev, { id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, ...msg }]);
  }, []);

  const recordPerfMetric = useCallback((patch) => {
    const store = ensurePerfMetrics();
    Object.assign(store, patch);
    setPerfMetrics({ ...store });
  }, []);

  const lockIframeForArtifact = useCallback((loadedArtifact, { forceReload = false } = {}) => {
    if (!loadedArtifact?.id) return;
    const api = resolveDesignApi();
    const hasDesktop = Boolean(api?.createArtifact);
    const nextKey = forceReload
      ? `${loadedArtifact.id}:r${Date.now()}`
      : `${loadedArtifact.id}:init`;

    setIframeDocState((prev) => {
      const sameArtifact = !forceReload && prev.key && prev.key.startsWith(`${loadedArtifact.id}:`);
      if (sameArtifact) return prev;
      iframeHtmlKeyRef.current = nextKey;
      const nextSrc = hasDesktop
        ? `zaowu-design://artifact/${encodeURIComponent(loadedArtifact.id)}?v=${encodeURIComponent(String(loadedArtifact.version || 1))}&k=${encodeURIComponent(nextKey)}`
        : '';
      const nextSrcDoc = !hasDesktop && loadedArtifact.html
        ? injectIframeBridge(loadedArtifact.html, false)
        : '';
      return { key: nextKey, src: nextSrc, srcDoc: nextSrcDoc };
    });
  }, []);

  // 构建与主站同源的多服务商 LLM 模型分组（API + ACP 订阅）
  const providersMap = useMemo(() => {
    const raw = appState?.providers;
    if (!raw || typeof raw !== 'object') return {};
    if (Array.isArray(raw)) {
      const m = {};
      raw.forEach((p) => { if (p?.id) m[p.id] = p; });
      return m;
    }
    return raw;
  }, [appState?.providers]);

  const globalLlmBinding = useMemo(() => {
    const sb = appState?.slotBindings?.llm;
    const rawSlot = slots?.llm ?? appState?.slots?.llm;
    const pid = String(sb?.providerId || (typeof rawSlot === 'object' ? rawSlot?.providerId : '') || appState?.provider?.id || '').trim();
    const mid = extractSafeModelText(sb?.modelId || sb?.model || rawSlot);
    const thoughtLevel = String(sb?.thoughtLevel || '').trim();
    const pvObj = pid ? providersMap[pid] : null;
    return {
      providerId: pid,
      providerName: pvObj?.name || pid || '',
      modelId: mid,
      thoughtLevel,
    };
  }, [appState?.slotBindings?.llm, appState?.slots?.llm, appState?.provider?.id, slots?.llm, providersMap]);

  const activeModelOverride = useMemo(() => {
    if (!selectedModelKey) return null;
    const sep = selectedModelKey.indexOf('::');
    if (sep > 0) {
      return {
        providerId: selectedModelKey.slice(0, sep),
        model: selectedModelKey.slice(sep + 2),
      };
    }
    return { providerId: '', model: selectedModelKey };
  }, [selectedModelKey]);

  const modelPickerGroups = useMemo(() => {
    const groups = [];
    const defaultDesc = globalLlmBinding.modelId
      ? `${globalLlmBinding.providerName ? `${globalLlmBinding.providerName} · ` : ''}${globalLlmBinding.modelId}`
      : '未绑定默认大脑（点击下方选择任意模型）';
    groups.push({
      id: '__default__',
      label: '默认创作大脑',
      items: [
        {
          value: '',
          label: globalLlmBinding.modelId ? `跟随默认（${globalLlmBinding.modelId}）` : '跟随默认创作大脑',
          modelId: globalLlmBinding.modelId || 'default',
          desc: defaultDesc,
          badges: globalLlmBinding.modelId ? ['默认'] : ['待配置'],
        },
      ],
    });

    const seen = new Set();
    const byProvider = new Map();
    const providerList = Object.values(providersMap);
    for (const p of providerList) {
      if (!p?.id) continue;
      const models = Array.isArray(p.cachedModels) ? p.cachedModels : [];
      const llmModels = models.filter((m) => m?.id && (m.kind === 'llm' || !m.kind));
      const isAcp = p.type === 'acp' || String(p.baseUrl || '').startsWith('acp://') || String(p.baseUrl || '').startsWith('cli://');
      // 即使 ACP 暂未刷新模型列表，也保留渠道级入口方便直接直连
      if (llmModels.length === 0 && isAcp && p.enabled) {
        const val = `${p.id}::${p.defaultModel || p.id}`;
        if (!seen.has(val)) {
          seen.add(val);
          byProvider.set(p.id, {
            id: `pv_${p.id}`,
            label: p.name || p.id,
            badge: 'ACP',
            items: [{
              value: val,
              label: `${p.name || p.id}（默认订阅模型）`,
              modelId: p.defaultModel || p.id,
              providerName: p.name || p.id,
              badges: ['ACP', '订阅'],
            }],
          });
        }
        continue;
      }
      for (const m of llmModels) {
        const val = `${p.id}::${m.id}`;
        if (seen.has(val)) continue;
        seen.add(val);
        if (!byProvider.has(p.id)) {
          byProvider.set(p.id, {
            id: `pv_${p.id}`,
            label: p.name || p.id,
            badge: isAcp ? 'ACP' : 'API',
            items: [],
          });
        }
        const badges = [];
        if (isAcp) badges.push('ACP');
        if (m.isFree || /free/i.test(m.id)) badges.push('免费');
        if (/claude|gpt-4o|gpt-5|gemini|vision|vl/i.test(m.id)) badges.push('视觉');
        byProvider.get(p.id).items.push({
          value: val,
          label: m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id,
          modelId: m.id,
          providerName: p.name || p.id,
          badges: badges.slice(0, 2),
        });
      }
    }

    groups.push(...byProvider.values());
    groups.push({
      id: '__manage__',
      label: '模型管理',
      items: [
        {
          value: '__open_settings__',
          label: '前往设置 → 添加或配置更多模型…',
          modelId: 'settings',
          badges: ['设置'],
        },
      ],
    });
    return groups;
  }, [providersMap, globalLlmBinding]);

  const currentAgent = useMemo(
    () => designAgents.find((a) => a.id === selectedAgentId) || designAgents[0] || DEFAULT_DESIGN_AGENTS[0],
    [designAgents, selectedAgentId],
  );

  const agentSelectOptions = useMemo(
    () => designAgents.map((a) => ({
      value: a.id,
      label: a.shortName || a.name,
      desc: a.role,
      badge: a.badge,
    })),
    [designAgents],
  );

  const openModelSettings = useCallback(() => {
    if (typeof onOpenSettings === 'function') {
      onOpenSettings('models');
      return;
    }
    try {
      window.zaowuAPI?.dispatchCommand?.('view.openSettings', { tab: 'models' });
    } catch {}
    try {
      window.dispatchEvent(new CustomEvent('zaowu:open-settings', { detail: { tab: 'models' } }));
    } catch {}
  }, [onOpenSettings]);

  const handleSelectDesignModel = useCallback(async (nextKey) => {
    if (nextKey === '__open_settings__') {
      openModelSettings();
      return;
    }
    setSelectedModelKey(nextKey || '');
    // 如果全局默认创作大脑尚未配置，帮用户顺手同步保存一份，减少来回切设置的阻力
    if (nextKey && !globalLlmBinding.modelId) {
      const sep = nextKey.indexOf('::');
      const pid = sep > 0 ? nextKey.slice(0, sep) : '';
      const mid = sep > 0 ? nextKey.slice(sep + 2) : nextKey;
      try {
        if (window.zaowuAPI?.saveSlotBindings && pid && mid) {
          const res = await window.zaowuAPI.saveSlotBindings({
            ...(appState?.slotBindings || {}),
            llm: { providerId: pid, modelId: mid, thoughtLevel: '' },
          });
          if (res?.state) onStateChange?.(res.state);
        } else if (onSaveSlots && mid) {
          await onSaveSlots({ ...(slots || {}), llm: mid });
        }
      } catch {}
    }
  }, [openModelSettings, globalLlmBinding.modelId, appState?.slotBindings, onStateChange, onSaveSlots, slots]);

  // 拉取后端注册的设计智能体清单
  useEffect(() => {
    const api = resolveDesignApi();
    if (!api?.listAgents) return;
    let alive = true;
    api.listAgents().then((res) => {
      if (!alive) return;
      if (res?.ok && Array.isArray(res.agents) && res.agents.length > 0) {
        setDesignAgents(res.agents);
      }
    }).catch(() => {});
    return () => { alive = false; };
  }, []);

  const handlePickAttachments = useCallback(async () => {
    const api = resolveDesignApi();
    if (api?.pickReferenceImages) {
      const res = await api.pickReferenceImages();
      if (res?.ok && Array.isArray(res.items) && res.items.length > 0) {
        setAttachments((prev) => [...prev, ...res.items].slice(0, 4));
      }
      return;
    }
    notify('当前环境不支持选择本地参考图', true);
  }, [notify]);

  const handleComposerPaste = useCallback((e) => {
    const items = e?.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (!file) continue;
        const reader = new FileReader();
        reader.onload = () => {
          setAttachments((prev) => [
            ...prev,
            {
              id: `paste-${Date.now().toString(36)}`,
              name: file.name || `粘贴截图-${prev.length + 1}.png`,
              mime: file.type || 'image/png',
              dataUrl: String(reader.result || ''),
            },
          ].slice(0, 4));
        };
        reader.readAsDataURL(file);
        break;
      }
    }
  }, []);

  const handleUndoArtifact = useCallback(async () => {
    const api = resolveDesignApi();
    if (!artifact?.id || !api?.undoRevision) return;
    const res = await api.undoRevision({ artifactId: artifact.id });
    if (res?.ok && res.artifact) {
      setArtifact(res.artifact);
      setRevisionState(res.revisionState || res.artifact.revisionState || { canUndo: false, canRedo: true });
      lockIframeForArtifact(res.artifact, { forceReload: true });
      setTweakValues(res.artifact.tweaks?.currentVars || {});
      setTweakCopyDrafts(res.artifact.tweaks?.copy || {});
      notify(`已撤销至：${res.restoredLabel || '上一版本'}`);
    } else if (res?.error) {
      notify(res.error, true);
    }
  }, [artifact?.id, lockIframeForArtifact, notify]);

  const handleRedoArtifact = useCallback(async () => {
    const api = resolveDesignApi();
    if (!artifact?.id || !api?.redoRevision) return;
    const res = await api.redoRevision({ artifactId: artifact.id });
    if (res?.ok && res.artifact) {
      setArtifact(res.artifact);
      setRevisionState(res.revisionState || res.artifact.revisionState || { canUndo: true, canRedo: false });
      lockIframeForArtifact(res.artifact, { forceReload: true });
      setTweakValues(res.artifact.tweaks?.currentVars || {});
      setTweakCopyDrafts(res.artifact.tweaks?.copy || {});
      notify(`已重做至：${res.restoredLabel || '下一版本'}`);
    } else if (res?.error) {
      notify(res.error, true);
    }
  }, [artifact?.id, lockIframeForArtifact, notify]);

  // 同步当前产物的三源版本撤销状态
  useEffect(() => {
    if (artifact?.revisionState) {
      setRevisionState(artifact.revisionState);
    }
  }, [artifact?.id, artifact?.version, artifact?.revisionState]);

  const dispatchDomPatch = useCallback((patchInput) => {
    const win = iframeRef.current?.contentWindow;
    const patches = (Array.isArray(patchInput) ? patchInput : [patchInput]).filter(Boolean);
    if (patches.length === 0) return false;
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const batchId = `dp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    patches.forEach((p, idx) => {
      const pid = String(p.id || `${batchId}_${idx}`);
      pendingPatchTsRef.current.set(pid, now);
    });
    pendingPatchTsRef.current.set(batchId, now);

    if (win) {
      try {
        if (patches.length === 1) {
          const single = patches[0];
          win.postMessage({
            ...single,
            type: BRIDGE_MESSAGE_TYPES.APPLY_DOM_PATCH,
            id: String(single.id || batchId),
            patches,
          }, '*');
        } else {
          // 批量一次原子派发，彻底修复 1..n-1 条被重复派发两次的缺陷
          win.postMessage({
            type: BRIDGE_MESSAGE_TYPES.APPLY_DOM_PATCH,
            id: batchId,
            patches,
          }, '*');
        }
      } catch {}
    }

    const elapsed = Number((((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - now).toFixed(2));
    const store = ensurePerfMetrics();
    recordPerfMetric({
      lastDomPatchMs: store.lastDomPatchMs > 0 ? store.lastDomPatchMs : Math.max(0.1, elapsed),
      domPatchCount: (store.domPatchCount || 0) + patches.length,
      lastPatchAt: Date.now(),
    });
    return true;
  }, [recordPerfMetric]);

  const syncPinsToIframe = useCallback((pinList) => {
    try {
      iframeRef.current?.contentWindow?.postMessage({
        type: BRIDGE_MESSAGE_TYPES.SYNC_PINS,
        pins: Array.isArray(pinList) ? pinList : [],
      }, '*');
    } catch {}
  }, []);

  const highlightElementInIframe = useCallback(({ dataZwId = '', selector = '' } = {}) => {
    if (!dataZwId && !selector) return;
    try {
      iframeRef.current?.contentWindow?.postMessage({
        type: BRIDGE_MESSAGE_TYPES.HIGHLIGHT_ELEMENT,
        dataZwId,
        selector,
      }, '*');
    } catch {}
  }, []);

  const sendHyperframesControl = useCallback((action, payload = {}) => {
    try {
      iframeRef.current?.contentWindow?.postMessage({
        type: BRIDGE_MESSAGE_TYPES.HYPERFRAMES_CONTROL,
        action,
        ...payload,
      }, '*');
    } catch {}
  }, []);

  const loadSkillsList = useCallback(async () => {
    const api = resolveDesignApi();
    if (!api?.listSkills) return;
    try {
      const res = await api.listSkills();
      if (res?.ok) {
        setSkills(Array.isArray(res.skills) ? res.skills : []);
        setSkillDirs(Array.isArray(res.dirs) ? res.dirs : []);
      }
    } catch {}
  }, []);

  const handleToggleSkillId = useCallback((skillId) => {
    const sid = String(skillId || '').trim();
    if (!sid) return;
    setActiveSkillIds((prev) => (prev.includes(sid) ? prev.filter((x) => x !== sid) : [...prev, sid]));
  }, []);

  const handleImportSkillDirPath = useCallback(async (rawPath = '') => {
    const api = resolveDesignApi();
    const targetPath = String(rawPath || '').trim();
    if (!api) return;
    setSkillBusy(true);
    try {
      const res = targetPath && api.importSkillDir
        ? await api.importSkillDir({ dirPath: targetPath })
        : (api.pickAndImportSkillDir ? await api.pickAndImportSkillDir() : { ok: false, error: '当前环境不支持导入本地技能包' });
      if (res?.canceled) return;
      if (!res?.ok) {
        notify(res?.error || '导入技能包失败', true);
        return;
      }
      setSkills(Array.isArray(res.skills) ? res.skills : []);
      setSkillDirs(Array.isArray(res.dirs) ? res.dirs : []);
      if (Array.isArray(res.importedSkills) && res.importedSkills.length > 0) {
        // 默认仅自动勾选最核心的 1 个主技能（其余保持可按需点选或由自动匹配调度，避免喧宾夺主）
        const primary = res.importedSkills.find((s) => s.id === 'ui-ux-pro-max') || res.importedSkills[0];
        if (res.importedSkills.length === 1 || primary) {
          setActiveSkillIds((prev) => Array.from(new Set([...prev, primary.id])));
        }
      }
      setManualSkillPath('');
      notify(`已导入 ${res.importedCount || 0} 个技能包`);
    } catch (err) {
      notify(String(err?.message || err || '导入技能包失败'), true);
    } finally {
      setSkillBusy(false);
    }
  }, [notify]);

  const handleRemoveSkillDir = useCallback(async (dirPath) => {
    const api = resolveDesignApi();
    if (!api?.removeSkillDir || !dirPath) return;
    setSkillBusy(true);
    try {
      const res = await api.removeSkillDir({ dirPath });
      if (!res?.ok) {
        notify(res?.error || '移除技能目录失败', true);
        return;
      }
      const nextSkills = Array.isArray(res.skills) ? res.skills : [];
      const validIds = new Set(nextSkills.map((s) => s.id));
      setSkills(nextSkills);
      setSkillDirs(Array.isArray(res.dirs) ? res.dirs : []);
      setActiveSkillIds((prev) => prev.filter((id) => validIds.has(id)));
      notify('已移除外部技能目录');
    } catch (err) {
      notify(String(err?.message || err || '移除失败'), true);
    } finally {
      setSkillBusy(false);
    }
  }, [notify]);

  const handleReloadSkills = useCallback(async () => {
    const api = resolveDesignApi();
    if (!api?.reloadSkills) return;
    setSkillBusy(true);
    try {
      const res = await api.reloadSkills();
      if (res?.ok) {
        setSkills(Array.isArray(res.skills) ? res.skills : []);
        setSkillDirs(Array.isArray(res.dirs) ? res.dirs : []);
        notify(`已重新扫描（共 ${res.skills?.length || 0} 个技能）`);
      }
    } finally {
      setSkillBusy(false);
    }
  }, [notify]);

  const loadWorkspace = useCallback(async () => {
    const api = resolveDesignApi();
    if (!api || typeof api.listSystems !== 'function') {
      setBridgeMissing(true);
      return;
    }
    setBridgeMissing(false);
    setLoading(true);
    try {
      const [sysRes, artRes, convRes] = await Promise.all([
        api.listSystems(),
        typeof api.listArtifacts === 'function' ? api.listArtifacts() : Promise.resolve({ artifacts: [] }),
        typeof api.loadConversation === 'function' ? api.loadConversation() : Promise.resolve({ ok: true, state: null }),
        loadSkillsList(),
      ]);
      const sysList = Array.isArray(sysRes?.systems) ? sysRes.systems : (Array.isArray(sysRes) ? sysRes : []);
      const artList = Array.isArray(artRes?.artifacts) ? artRes.artifacts : (Array.isArray(artRes) ? artRes : []);
      setSystems(sysList);
      setArtifacts(artList);

      const savedConv = !convHydratedRef.current && convRes?.ok ? convRes.state : null;
      convHydratedRef.current = true;
      if (savedConv) {
        if (Array.isArray(savedConv.messages) && savedConv.messages.length > 0) {
          setMessages(savedConv.messages);
        }
        if (savedConv.selectedSystemId) setSelectedSystemId(savedConv.selectedSystemId);
        if (savedConv.selectedAgentId) setSelectedAgentId(savedConv.selectedAgentId);
        if (savedConv.selectedTemplateId) setSelectedTemplateId(savedConv.selectedTemplateId);
        if (savedConv.designChatMode === 'plan' || savedConv.designChatMode === 'agent') {
          setDesignChatMode(savedConv.designChatMode);
        }
        if (savedConv.selectedModelKey !== undefined) setSelectedModelKey(savedConv.selectedModelKey || '');
        if (Array.isArray(savedConv.activeSkillIds)) setActiveSkillIds(savedConv.activeSkillIds);
        if (typeof savedConv.autoMatchSkills === 'boolean') setAutoMatchSkills(savedConv.autoMatchSkills);
        if (Array.isArray(savedConv.queueItems)) setQueueItems(savedConv.queueItems);
        if (savedConv.pickedElement) setPickedElement(savedConv.pickedElement);
      } else if (initialDesignSystemId) {
        setSelectedSystemId((prev) => prev || initialDesignSystemId);
      }

      // 优先加载显式传入的 initialArtifactId，其次当前已选，其次持久化恢复的 activeArtifactId，最后最新一份产物
      const nextArtId = initialArtifactId || selectedArtifactId || savedConv?.activeArtifactId || artList[0]?.id || '';
      if (nextArtId && typeof api.getArtifact === 'function') {
        const res = await api.getArtifact({ artifactId: nextArtId });
        const loaded = res?.artifact || (res?.html ? res : null);
        if (loaded) {
          setSelectedArtifactId(loaded.id);
          setArtifact(loaded);
          lockIframeForArtifact(loaded);
          setPins(Array.isArray(loaded.pins) ? loaded.pins : []);
          setTweakValues(loaded.tweaks?.currentVars || {});
          setTweakCopyDrafts(loaded.tweaks?.copy && typeof loaded.tweaks.copy === 'object' ? loaded.tweaks.copy : {});
          setReviewData(loaded.latestReview || null);
        }
      }
    } catch (err) {
      notify(String(err?.message || err || '读取设计工作室失败'), true);
    } finally {
      setLoading(false);
    }
  }, [initialDesignSystemId, initialArtifactId, selectedArtifactId, lockIframeForArtifact, loadSkillsList, notify]);

  const workspaceLoadedRef = useRef(false);
  useEffect(() => {
    // 仅在首次打开时加载一次工作区与磁盘会话，切换 Tab 保活不再反复 reset 状态
    if (active && !workspaceLoadedRef.current) {
      workspaceLoadedRef.current = true;
      loadWorkspace();
    }
  }, [active, loadWorkspace]);

  // 自动防抖持久化对话记录、Skill 选中态、待修改队列与当前产物 ID 到本地磁盘
  useEffect(() => {
    if (!convHydratedRef.current) return undefined;
    const api = resolveDesignApi();
    if (!api?.saveConversation) return undefined;
    if (convSaveTimerRef.current) clearTimeout(convSaveTimerRef.current);
    convSaveTimerRef.current = setTimeout(() => {
      api.saveConversation({
        messages,
        activeArtifactId: artifact?.id || selectedArtifactId || '',
        selectedSystemId,
        selectedAgentId,
        selectedTemplateId,
        designChatMode,
        selectedModelKey,
        activeSkillIds,
        autoMatchSkills,
        queueItems,
        pickedElement,
      }).catch(() => {});
    }, 260);
    return () => {
      if (convSaveTimerRef.current) clearTimeout(convSaveTimerRef.current);
    };
  }, [
    messages,
    artifact?.id,
    selectedArtifactId,
    selectedSystemId,
    selectedAgentId,
    selectedTemplateId,
    designChatMode,
    selectedModelKey,
    activeSkillIds,
    autoMatchSkills,
    queueItems,
    pickedElement,
  ]);

  const handleResetConversation = useCallback(async () => {
    const api = resolveDesignApi();
    setMessages([{
      id: `welcome-${Date.now().toString(36)}`,
      role: 'assistant',
      text: '已开启新对话。直接输入新需求或继续微调右侧当前画布作品。',
      kind: 'welcome',
    }]);
    setPickedElement(null);
    setQueueItems([]);
    setLiveTurn(null);
    setStageError(null);
    try { await api?.clearConversation?.(); } catch {}
    notify('已开启新对话（已保存产物与技能包均已保留）');
  }, [notify]);

  // 订阅统一实时活动流 + 右侧无闪白增量 HTML 预览流
  useEffect(() => {
    const api = resolveDesignApi();
    if (!api || typeof api.onStream !== 'function') return undefined;
    const flushStreamPreviewToIframe = () => {
      streamHtmlFlushTimerRef.current = null;
      const html = streamHtmlPendingRef.current;
      if (!html) return;
      if (!streamIframeMountedRef.current) {
        streamIframeMountedRef.current = true;
        setStreamBaseDoc(injectIframeBridge(html, false));
      } else {
        try {
          iframeRef.current?.contentWindow?.postMessage({
            type: 'zw-design:stream-html',
            html,
          }, '*');
        } catch {}
      }
    };
    const dispose = api.onStream((ev) => {
      if (!ev || typeof ev !== 'object') return;
      if (ev.stage === 'wait_status' || ev.stage === 'thinking' || ev.stage === 'tool' || ev.stage === 'assistant_delta') {
        setLiveTurn((prev) => ({
          requestId: ev.requestId || prev?.requestId || '',
          startedAt: ev.startedAt || prev?.startedAt || Date.now(),
          model: ev.model || prev?.model || '',
          thinking: ev.thinking !== undefined ? ev.thinking : (prev?.thinking || ''),
          thinkingDurationMs: Number(ev.thinkingDurationMs ?? prev?.thinkingDurationMs ?? 0),
          toolSteps: Array.isArray(ev.toolSteps) ? ev.toolSteps : (prev?.toolSteps || []),
          replyText: ev.replyText !== undefined ? ev.replyText : (prev?.replyText || ''),
          waitLabel: ev.stage === 'wait_status'
            ? (ev.label || `等待 ${ev.model || '模型'} 响应…`)
            : (ev.stage === 'tool' ? (ev.label || prev?.waitLabel || '') : (prev?.waitLabel || '')),
          activatedSkills: Array.isArray(ev.activatedSkills) ? ev.activatedSkills : (prev?.activatedSkills || []),
          active: true,
        }));
        return;
      }
      if (ev.stage === 'error') {
        if (streamHtmlFlushTimerRef.current) {
          clearTimeout(streamHtmlFlushTimerRef.current);
          streamHtmlFlushTimerRef.current = null;
        }
        streamHtmlPendingRef.current = '';
        streamIframeMountedRef.current = false;
        setStreamBaseDoc('');
        setStreamState(null);
        setLiveTurn((prev) => (prev ? { ...prev, active: false } : null));
        setStageError({
          errorCode: ev.errorCode || 'LLM_GENERATION_FAILED',
          error: ev.error || ev.label || '生成失败，请检查模型配置后重试。',
        });
        return;
      }
      if (ev.stage === 'done') {
        if (streamHtmlFlushTimerRef.current) {
          clearTimeout(streamHtmlFlushTimerRef.current);
          streamHtmlFlushTimerRef.current = null;
        }
        streamHtmlPendingRef.current = '';
        streamIframeMountedRef.current = false;
        setStreamBaseDoc('');
        setStageError(null);
        setLiveTurn(null);
        setStreamState({
          ...ev,
          progress: 100,
          active: false,
        });
        setStageViewMode('canvas');
        if (ev.artifact) {
          setArtifact(ev.artifact);
          setSelectedArtifactId(ev.artifact.id);
          lockIframeForArtifact(ev.artifact, { forceReload: true });
          setPins(Array.isArray(ev.artifact.pins) ? ev.artifact.pins : []);
          setTweakValues(ev.artifact.tweaks?.currentVars || {});
          setTweakCopyDrafts(ev.artifact.tweaks?.copy && typeof ev.artifact.tweaks.copy === 'object' ? ev.artifact.tweaks.copy : {});
          setReviewData(ev.artifact.latestReview || null);
        }
        return;
      }
      if (ev.previewHtml) {
        streamHtmlPendingRef.current = ev.previewHtml;
        if (!streamIframeMountedRef.current) {
          flushStreamPreviewToIframe();
        } else if (!streamHtmlFlushTimerRef.current) {
          streamHtmlFlushTimerRef.current = setTimeout(flushStreamPreviewToIframe, 96);
        }
      }
      setStreamState((prev) => ({
        requestId: ev.requestId || prev?.requestId || '',
        artifactId: ev.artifactId || prev?.artifactId || '',
        stage: ev.stage || prev?.stage || 'planning',
        label: ev.label || prev?.label || '正在创作…',
        progress: Number(ev.progress || prev?.progress || 10),
        charCount: Number(ev.charCount || prev?.charCount || 0),
        partialSnippet: ev.partialSnippet !== undefined ? ev.partialSnippet : (prev?.partialSnippet || ''),
        previewHtml: ev.previewHtml || prev?.previewHtml || '',
        usedLlm: ev.usedLlm !== undefined ? Boolean(ev.usedLlm) : Boolean(prev?.usedLlm),
        mode: ev.mode || prev?.mode || 'llm',
        model: ev.model || prev?.model || '',
        active: true,
      }));
    });
    return () => {
      if (streamHtmlFlushTimerRef.current) {
        clearTimeout(streamHtmlFlushTimerRef.current);
        streamHtmlFlushTimerRef.current = null;
      }
      if (typeof dispose === 'function') dispose();
    };
  }, [lockIframeForArtifact]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'end' });
  }, [messages.length, streamState?.active, liveTurn?.replyText, liveTurn?.toolSteps?.length, liveTurn?.thinking?.length]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver((entries) => {
      const cr = entries[0]?.contentRect;
      if (cr && cr.width > 120 && cr.height > 120) {
        setStageSize({ width: cr.width, height: cr.height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 实时监测底部 HyperFrames 播控条 + TouchEditQueueBar 高度，彻底消灭预览底边裁切
  useEffect(() => {
    const el = bottomBarsRef.current;
    if (!el) {
      setBottomBarsHeight(0);
      return undefined;
    }
    const updateH = () => {
      const rect = el.getBoundingClientRect();
      setBottomBarsHeight(Math.ceil(rect.height || 0));
    };
    updateH();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(updateH);
    ro.observe(el);
    return () => ro.disconnect();
  }, [artifact?.id, Boolean(streamState?.active), Boolean(pickedElement), pins.length, queueItems.length]);

  // 监听 iframe 元素拾取、DOM Patch Ack、HyperFrames 状态、高亮与 Esc 退出消息
  useEffect(() => {
    const onMessage = (ev) => {
      const d = ev?.data;
      if (!d || typeof d !== 'object') return;
      if (d.type === BRIDGE_MESSAGE_TYPES.ESCAPE) {
        if (showImportModal) { setShowImportModal(false); return; }
        if (showViewMdModal) { setShowViewMdModal(false); return; }
        onClose?.();
        return;
      }
      if (d.type === BRIDGE_MESSAGE_TYPES.DOM_PATCH_ACK) {
        const startTs = d.id ? pendingPatchTsRef.current.get(String(d.id)) : null;
        if (d.id) pendingPatchTsRef.current.delete(String(d.id));
        const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const measured = startTs !== null && startTs !== undefined
          ? Math.max(0.1, now - startTs)
          : (Number.isFinite(Number(d.durationMs)) ? Number(d.durationMs) : 0.1);
        recordPerfMetric({
          lastDomPatchMs: Number(measured.toFixed(2)),
          lastPatchAt: Date.now(),
        });
        return;
      }
      if (d.type === BRIDGE_MESSAGE_TYPES.HYPERFRAMES_STATE) {
        setHfState((prev) => ({
          currentTime: Number.isFinite(Number(d.currentTime)) ? Number(d.currentTime) : prev.currentTime,
          duration: Number.isFinite(Number(d.duration)) && Number(d.duration) > 0 ? Number(d.duration) : prev.duration,
          fps: Number.isFinite(Number(d.fps)) && Number(d.fps) > 0 ? Number(d.fps) : prev.fps,
          playing: d.playing !== undefined ? Boolean(d.playing) : prev.playing,
          rate: Number.isFinite(Number(d.rate)) && Number(d.rate) > 0 ? Number(d.rate) : prev.rate,
          frame: Number.isFinite(Number(d.frame)) ? Number(d.frame) : prev.frame,
          totalFrames: Number.isFinite(Number(d.totalFrames)) && Number(d.totalFrames) > 0 ? Number(d.totalFrames) : prev.totalFrames,
        }));
        return;
      }
      if (d.type === BRIDGE_MESSAGE_TYPES.HIGHLIGHT_ELEMENT) {
        highlightElementInIframe({ dataZwId: d.dataZwId || '', selector: d.selector || '' });
        return;
      }
      if (d.type === 'zw-element-picked' || d.type === BRIDGE_MESSAGE_TYPES.ELEMENT_PICKED) {
        setPickedElement({
          dataZwId: d.dataZwId || '',
          selector: d.selector || '',
          tag: d.tag || d.tagName || '',
          textPreview: d.textPreview || '',
          xPct: d.xPct ?? (d.rect?.xPct ?? 50),
          yPct: d.yPct ?? (d.rect?.yPct ?? 50),
          artifactVersion: artifact?.version || 1,
        });
        setPinMode(false);
        composerRef.current?.focus?.();
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [onClose, showImportModal, showViewMdModal, recordPerfMetric, highlightElementInIframe]);

  // 同步 Pin 模式到 iframe
  useEffect(() => {
    try {
      iframeRef.current?.contentWindow?.postMessage({ type: 'zw-pin-mode', enabled: pinMode }, '*');
      iframeRef.current?.contentWindow?.postMessage({ type: 'zw-design:set-pin-mode', enabled: pinMode }, '*');
    } catch {}
  }, [pinMode]);

  const currentViewport = useMemo(
    () => VIEWPORTS.find((v) => v.id === viewportId) || VIEWPORTS[0],
    [viewportId],
  );

  const activeDtcgTokens = useMemo(
    () => toDtcgTokens(artifact?.tokens || {}),
    [artifact?.tokens],
  );

  const persistDirectHtml = useCallback((targetArtifactId, nextHtml) => {
    const api = resolveDesignApi();
    if (!targetArtifactId || !nextHtml || typeof api?.updateArtifact !== 'function') return;
    if (directPersistTimerRef.current) clearTimeout(directPersistTimerRef.current);
    directPersistTimerRef.current = setTimeout(async () => {
      try {
        const res = await api.updateArtifact({ artifactId: targetArtifactId, html: nextHtml });
        const saved = res?.artifact || null;
        if (saved) {
          setArtifact(saved);
          setReviewData(saved.latestReview || null);
        }
      } catch (err) {
        notify(String(err?.message || err || '精修画布保存失败'), true);
      }
    }, 280);
  }, [notify]);

  const persistPins = useCallback((nextPins) => {
    setPins(nextPins);
    const api = resolveDesignApi();
    if (!artifact?.id || typeof api?.updateArtifact !== 'function') return;
    api.updateArtifact({ artifactId: artifact.id, pins: nextPins }).catch((err) => {
      notify(String(err?.message || err || '批注保存失败'), true);
    });
  }, [artifact?.id, notify]);

  useEffect(() => () => {
    if (directPersistTimerRef.current) clearTimeout(directPersistTimerRef.current);
  }, []);

  const openOrToggleDirectEdit = useCallback(() => {
    setDirectEditOpen((prev) => {
      const nextOpen = !prev;
      if (nextOpen && artifact) {
        const parsed = artifact.html ? parseCodeToScene(artifact.html) : { ok: false };
        const initialScene = parsed?.ok && parsed.scene
          ? parsed.scene
          : createDesignScene({
            id: artifact.id || 'design_scene',
            title: artifact.title || '活交互设计稿',
            width: currentViewport.width,
            height: currentViewport.height,
            dtcgTokens: activeDtcgTokens,
            nodes: [
              {
                id: 'n_title',
                kind: 'text',
                name: '主标题',
                x: 64,
                y: 72,
                width: Math.min(560, currentViewport.width - 128),
                height: 76,
                text: artifact.title || '把流程交还造物',
                style: { fontSize: 36, fontWeight: 700, color: '{color.text}' },
              },
              {
                id: 'n_cta',
                kind: 'button',
                name: '主行动按钮',
                x: 64,
                y: 196,
                width: 180,
                height: 44,
                text: '立即体验',
                style: { background: '{color.primary}', color: '{color.onPrimary}', borderRadius: 10, fontSize: 15 },
              },
            ],
          });
        directTxRef.current = createTransactionManager({
          initialDoc: { docId: initialScene.id, revision: 0, scene: initialScene },
          maxHistory: 60,
        });
        setDirectScene(initialScene);
        setDirectHistoryMeta({ canUndo: false, canRedo: false });
      } else if (!nextOpen && artifact?.id) {
        // 退出精修画布后同步强制刷新 iframe，确保展示已落盘的最新精修画面
        if (directPersistTimerRef.current && artifact.html) {
          clearTimeout(directPersistTimerRef.current);
          directPersistTimerRef.current = null;
          const api = resolveDesignApi();
          if (typeof api?.updateArtifact === 'function') {
            api.updateArtifact({ artifactId: artifact.id, html: artifact.html })
              .then((res) => {
                const saved = res?.artifact || artifact;
                setArtifact(saved);
                lockIframeForArtifact(saved, { forceReload: true });
              })
              .catch(() => lockIframeForArtifact(artifact, { forceReload: true }));
          } else {
            lockIframeForArtifact(artifact, { forceReload: true });
          }
        } else {
          lockIframeForArtifact(artifact, { forceReload: true });
        }
      }
      return nextOpen;
    });
  }, [artifact, currentViewport.width, currentViewport.height, activeDtcgTokens, lockIframeForArtifact]);

  const handleDirectSceneChange = useCallback((nextScene, label = '精修画布微调') => {
    if (!nextScene) return;
    if (!directTxRef.current) {
      directTxRef.current = createTransactionManager({
        initialDoc: { docId: nextScene.id || 'design_scene', revision: 0, scene: nextScene },
        maxHistory: 60,
      });
    } else {
      directTxRef.current.execute({
        label,
        actor: 'user',
        source: 'direct-manipulation-canvas',
        mutate: (draft) => { draft.scene = nextScene; },
      });
    }
    setDirectScene(nextScene);
    setDirectHistoryMeta({
      canUndo: directTxRef.current.canUndo(),
      canRedo: directTxRef.current.canRedo(),
    });
    const recompiled = compileSceneToCode(nextScene, { dtcgTokens: activeDtcgTokens });
    setArtifact((cur) => {
      if (!cur) return cur;
      persistDirectHtml(cur.id, recompiled);
      return { ...cur, html: recompiled };
    });
  }, [activeDtcgTokens, persistDirectHtml]);

  const handleDirectUndo = useCallback(() => {
    const tx = directTxRef.current;
    if (!tx) return;
    const res = tx.undo();
    if (!res?.ok || !res.doc?.scene) return;
    setDirectScene(res.doc.scene);
    setDirectHistoryMeta({ canUndo: tx.canUndo(), canRedo: tx.canRedo() });
    const recompiled = compileSceneToCode(res.doc.scene, { dtcgTokens: activeDtcgTokens });
    setArtifact((cur) => {
      if (!cur) return cur;
      persistDirectHtml(cur.id, recompiled);
      return { ...cur, html: recompiled };
    });
  }, [activeDtcgTokens, persistDirectHtml]);

  const handleDirectRedo = useCallback(() => {
    const tx = directTxRef.current;
    if (!tx) return;
    const res = tx.redo();
    if (!res?.ok || !res.doc?.scene) return;
    setDirectScene(res.doc.scene);
    setDirectHistoryMeta({ canUndo: tx.canUndo(), canRedo: tx.canRedo() });
    const recompiled = compileSceneToCode(res.doc.scene, { dtcgTokens: activeDtcgTokens });
    setArtifact((cur) => {
      if (!cur) return cur;
      persistDirectHtml(cur.id, recompiled);
      return { ...cur, html: recompiled };
    });
  }, [activeDtcgTokens, persistDirectHtml]);

  const iframeScale = useMemo(() => {
    if (zoomMode !== 'fit') return Number(zoomMode) || 1;
    const liveBarH = streamState?.active ? 56 : 0;
    const reservedBottom = Math.max(bottomBarsHeight, artifact ? 64 : 0);
    const availW = Math.max(220, stageSize.width - 40);
    const availH = Math.max(180, stageSize.height - reservedBottom - liveBarH - 44);
    return Math.max(0.24, Math.min(1, availW / currentViewport.width, availH / currentViewport.height));
  }, [zoomMode, stageSize, currentViewport, streamState?.active, bottomBarsHeight, artifact]);

  const isHyperframesArtifact = useMemo(() => {
    const kind = normalizeArtifactKind(artifact?.kind || artifact?.templateId || '');
    return kind === 'hyperframes' || artifact?.templateId === 'hyperframes';
  }, [artifact?.kind, artifact?.templateId]);

  const hasDesktopDesignBridge = Boolean(resolveDesignApi()?.createArtifact);
  const iframeHtmlKey = useMemo(() => {
    if (streamState?.active && streamBaseDoc) return `stream:${streamState.requestId || 'live'}`;
    if (iframeDocState.key) return iframeDocState.key;
    if (artifact?.id) return `${artifact.id}:init`;
    return 'empty';
  }, [streamState?.active, streamBaseDoc, streamState?.requestId, iframeDocState.key, artifact?.id]);

  const previewSrc = useMemo(() => {
    if (streamState?.active && streamBaseDoc) return '';
    if (iframeDocState.src) return iframeDocState.src;
    if (!hasDesktopDesignBridge || !artifact?.id) return '';
    return `zaowu-design://artifact/${encodeURIComponent(artifact.id)}?k=${encodeURIComponent(iframeHtmlKey)}`;
  }, [hasDesktopDesignBridge, artifact?.id, iframeDocState.src, iframeHtmlKey, streamState?.active, streamBaseDoc]);

  const liveSrcDoc = useMemo(() => {
    if (streamState?.active && streamBaseDoc) {
      return streamBaseDoc;
    }
    if (iframeDocState.srcDoc) return iframeDocState.srcDoc;
    if (!hasDesktopDesignBridge && artifact?.html) {
      return injectIframeBridge(artifact.html, false);
    }
    return '';
  }, [hasDesktopDesignBridge, artifact?.html, iframeDocState.srcDoc, streamState?.active, streamBaseDoc]);

  const tweakControls = useMemo(() => {
    const list = artifact?.tweaksManifest?.controls || artifact?.tweaks?.controls;
    return Array.isArray(list) ? list : [];
  }, [artifact]);

  const currentSystem = useMemo(
    () => systems.find((s) => s.id === (selectedSystemId || artifact?.designSystemId)) || systems[0] || null,
    [systems, selectedSystemId, artifact?.designSystemId],
  );

  const parsedImportPreview = useMemo(() => {
    if (importTab === 'url') return null;
    return parseDesignMarkdownPreview(importText);
  }, [importTab, importText]);

  const builtinSystems = useMemo(() => systems.filter((s) => s.builtin !== false), [systems]);
  const customSystems = useMemo(() => systems.filter((s) => s.builtin === false), [systems]);

  const selectArtifact = useCallback(async (artId) => {
    const api = resolveDesignApi();
    if (!api?.getArtifact || !artId) return;
    setBusyText('正在切换设计稿…');
    try {
      const res = await api.getArtifact({ artifactId: artId });
      const loaded = res?.artifact || (res?.html ? res : null);
      if (loaded) {
        setSelectedArtifactId(loaded.id);
        setArtifact(loaded);
        setStageError(null);
        lockIframeForArtifact(loaded);
        setPins(Array.isArray(loaded.pins) ? loaded.pins : []);
        setQueueItems([]);
        setSelectedSystemId(loaded.designSystemId || selectedSystemId);
        setTweakValues(loaded.tweaks?.currentVars || {});
        setTweakCopyDrafts(loaded.tweaks?.copy && typeof loaded.tweaks.copy === 'object' ? loaded.tweaks.copy : {});
        setReviewData(loaded.latestReview || null);
        setPickedElement(null);
        setStreamState(null);
        onArtifactChange?.(loaded);
      }
    } catch (err) {
      notify(String(err?.message || err), true);
    } finally {
      setBusyText('');
    }
  }, [selectedSystemId, lockIframeForArtifact, onArtifactChange, notify]);

  const createDesignFromPrompt = useCallback(async ({ prompt, templateId = '', systemHint = '', title = '' }) => {
    const api = resolveDesignApi();
    if (!api?.createArtifact) {
      appendMsg({ role: 'assistant', text: '当前预览环境尚未连接桌面设计服务，请在造物桌面端内使用。', kind: 'error' });
      return null;
    }
    const resolvedTpl = templateId || inferTemplateFromPrompt(prompt);
    const matchedSys = matchSystemByHint(systems, systemHint, prompt);
    // 零门槛：未显式选择设计系统时留空交由后端自动匹配，不再强制绑定第一套预设
    const sysId = matchedSys?.id || selectedSystemId || '';
    const resolvedTitle = title || inferTitleFromPrompt(prompt, resolvedTpl);

    setStageError(null);
    streamIframeMountedRef.current = false;
    setStreamBaseDoc('');
    setBusyText('正在创作设计稿…');
    setStageViewMode('canvas');
    setStreamState({
      stage: 'planning',
      label: '正在解析创意需求并注入 DESIGN.md 品牌令牌…',
      progress: 12,
      charCount: 0,
      partialSnippet: '',
      previewHtml: '',
      usedLlm: true,
      mode: 'llm',
      active: true,
    });

    try {
      const res = await api.createArtifact({
        title: resolvedTitle,
        templateId: resolvedTpl,
        designSystemId: sysId,
        brief: prompt,
        prompt,
        modelOverride: activeModelOverride || undefined,
        agentId: selectedAgentId,
        skillIds: activeSkillIds,
        autoMatchSkills,
        attachments: attachments.map((a) => ({ name: a.name, mime: a.mime, filePath: a.filePath || '', dataUrl: a.dataUrl || '' })),
      });
      if (res && res.ok === false) {
        const errCode = res.errorCode || res.code || 'LLM_GENERATION_FAILED';
        const errText = res.error || '生成失败，请检查模型配置后重试。';
        setStageError({ errorCode: errCode, error: errText });
        appendMsg({ role: 'assistant', kind: 'error', errorCode: errCode, text: errText });
        notify(errText, true);
        return null;
      }
      const created = res?.artifact || (res?.html ? res : null);
      if (!created) {
        throw new Error(res?.error || '生成失败，请重试');
      }
      setStageError(null);
      setArtifact(created);
      setSelectedArtifactId(created.id);
      lockIframeForArtifact(created, { forceReload: true });
      setPins(Array.isArray(created.pins) ? created.pins : []);
      setQueueItems([]);
      if (created.designSystemId) setSelectedSystemId(created.designSystemId);
      setTweakValues(created.tweaks?.currentVars || {});
      setTweakCopyDrafts(created.tweaks?.copy && typeof created.tweaks.copy === 'object' ? created.tweaks.copy : {});
      setReviewData(created.latestReview || null);
      setArtifacts((prev) => [created, ...prev.filter((a) => a.id !== created.id)]);
      if (resolvedTpl === 'deck' || resolvedTpl === 'hyperframes') setViewportId('deck');
      else if (resolvedTpl === 'matrix') setViewportId('square');
      else if (resolvedTpl === 'social-pack' || resolvedTpl === 'poster' || resolvedTpl === 'email-edm') setViewportId('desktop');
      else setViewportId('desktop');
      onArtifactChange?.(created);
      const urlWarnings = res?.urlContextWarnings || created?.urlContextWarnings || [];
      const warnSuffix = Array.isArray(urlWarnings) && urlWarnings.length > 0
        ? `（注意：${urlWarnings.join('；')}）`
        : '';
      const engineTag = (res.usedLlm || created.usedLlm)
        ? (res.model || created.model ? `AI 实时生成 · ${res.model || created.model}` : 'AI 实时生成')
        : '离线脚手架';
      appendMsg({
        role: 'assistant',
        kind: 'created',
        engineTag,
        text: `已按「${created.designSystemName || '当前风格'}」生成第 1 版「${created.title}」（真实自检 ${created.latestReview?.totalScore ?? '--'}/50 分）。${warnSuffix}开启右上角「点选改稿」可指着画布任意区域微调或加入队列。`,
      });
      return created;
    } catch (err) {
      const msg = String(err?.message || err || '创建失败');
      setStageError({ errorCode: 'LLM_GENERATION_FAILED', error: msg });
      appendMsg({ role: 'assistant', kind: 'error', errorCode: 'LLM_GENERATION_FAILED', text: msg });
      notify(msg, true);
      return null;
    } finally {
      setBusyText('');
      streamIframeMountedRef.current = false;
      setStreamBaseDoc('');
      setStreamState((prev) => (prev ? { ...prev, active: false } : null));
    }
  }, [systems, selectedSystemId, lockIframeForArtifact, appendMsg, onArtifactChange, notify]);

  // 响应外部 initialPrompt（如创作台灵感胶囊跳入）
  useEffect(() => {
    const incoming = String(initialPrompt || '').trim();
    if (!active || !incoming || systems.length === 0) return;
    if (consumedPromptRef.current === incoming) return;
    consumedPromptRef.current = incoming;
    appendMsg({ role: 'user', text: incoming });
    createDesignFromPrompt({ prompt: incoming });
  }, [active, initialPrompt, systems.length, appendMsg, createDesignFromPrompt]);

  const handleRunReview = useCallback(async () => {
    const api = resolveDesignApi();
    if (!api?.selfReview || !artifact?.id) return;
    setBusyText('正在执行五维设计自评审…');
    setDrawerTab('review');
    try {
      const res = await api.selfReview({ artifactId: artifact.id, autoFix: false });
      if (res?.review) {
        setReviewData(res.review);
        const issueCount = res.review.issues?.length ?? res.review.fixList?.length ?? 0;
        appendMsg({
          role: 'assistant',
          kind: 'review',
          text: `五维评审完成：总分 ${res.review.totalScore}/50。${issueCount ? `发现 ${issueCount} 条可优化项，已在右侧「评审」面板中展开。` : '各项指标均已达标，可以直接导出交付。'}`,
        });
      }
    } catch (err) {
      notify(String(err?.message || err), true);
    } finally {
      setBusyText('');
    }
  }, [artifact?.id, appendMsg, notify]);

  const handleAutoFixReview = useCallback(async () => {
    const api = resolveDesignApi();
    if (!api?.selfReview || !artifact?.id) return;
    setBusyText('正在应用一键设计修复…');
    try {
      const res = await api.selfReview({ artifactId: artifact.id, autoFix: true });
      if (res?.review) {
        setReviewData(res.review);
        await selectArtifact(artifact.id);
        appendMsg({
          role: 'assistant',
          kind: 'patched',
          text: `已自动修复并完成复审，当前得分 ${res.review.totalScore}/50。`,
        });
      }
    } catch (err) {
      notify(String(err?.message || err), true);
    } finally {
      setBusyText('');
    }
  }, [artifact?.id, selectArtifact, appendMsg, notify]);

  const handleExport = useCallback(async (format) => {
    const api = resolveDesignApi();
    if (!api?.exportHandoff || !artifact?.id) return;
    setBusyText(`正在导出 ${format}…`);
    setDrawerTab('handoff');
    try {
      const res = await api.exportHandoff({ artifactId: artifact.id, format });
      if (res?.ok) {
        setLastExport(res);
        appendMsg({
          role: 'assistant',
          kind: 'exported',
          text: `已导出 ${res.fileName || format}（${formatBytes(res.size)}），点击右侧面板可打开所在目录。`,
        });
        notify(`已导出 ${res.fileName || format}`);
      } else {
        const errMsg = res?.error || `导出 ${format} 失败`;
        appendMsg({ role: 'assistant', kind: 'error', errorCode: res?.errorCode || '', text: errMsg });
        notify(errMsg, true);
      }
    } catch (err) {
      const errMsg = String(err?.message || err);
      appendMsg({ role: 'assistant', kind: 'error', text: errMsg });
      notify(errMsg, true);
    } finally {
      setBusyText('');
    }
  }, [artifact?.id, appendMsg, notify]);

  const handleLiveTweak = useCallback((varName, value, extraPayload = {}) => {
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    setTweakValues((prev) => {
      const next = varName ? { ...prev, [varName]: value } : { ...prev };
      const msgPayload = {
        type: BRIDGE_MESSAGE_TYPES.APPLY_TWEAKS,
        vars: next,
        ...extraPayload,
      };
      if (varName === '--zw-ds-motion-scale') {
        msgPayload.motionScale = Number(value) || 1;
      }
      try {
        iframeRef.current?.contentWindow?.postMessage({ type: 'zw-apply-tweaks', vars: next }, '*');
        iframeRef.current?.contentWindow?.postMessage(msgPayload, '*');
      } catch {}
      return next;
    });
    const t1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const store = ensurePerfMetrics();
    recordPerfMetric({
      lastTweakMs: Number(Math.max(0.1, t1 - t0).toFixed(2)),
      tweakCount: (store.tweakCount || 0) + 1,
      lastTweakAt: Date.now(),
    });
  }, [recordPerfMetric]);

  const handleLiveCopyTweak = useCallback((slotKey, textValue) => {
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    setTweakCopyDrafts((prev) => {
      const next = { ...prev, [slotKey]: textValue };
      try {
        iframeRef.current?.contentWindow?.postMessage({
          type: BRIDGE_MESSAGE_TYPES.APPLY_TWEAKS,
          vars: tweakValues,
          copy: [{ dataZwId: slotKey, selector: slotKey.startsWith('[') || slotKey.startsWith('#') || slotKey.startsWith('.') ? slotKey : '', value: textValue }],
        }, '*');
      } catch {}
      return next;
    });
    const t1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const store = ensurePerfMetrics();
    recordPerfMetric({
      lastTweakMs: Number(Math.max(0.1, t1 - t0).toFixed(2)),
      tweakCount: (store.tweakCount || 0) + 1,
      lastTweakAt: Date.now(),
    });
  }, [tweakValues, recordPerfMetric]);

  const handleApplyBrandKitPreview = useCallback((nextTokens) => {
    const vars = tokensToCssVarMap(nextTokens);
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    try {
      iframeRef.current?.contentWindow?.postMessage({
        type: BRIDGE_MESSAGE_TYPES.APPLY_TWEAKS,
        vars,
      }, '*');
    } catch {}
    dispatchDomPatch({ id: `bk_${Date.now()}`, vars });
    const t1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const store = ensurePerfMetrics();
    recordPerfMetric({
      lastTweakMs: Number(Math.max(0.1, t1 - t0).toFixed(2)),
      tweakCount: (store.tweakCount || 0) + 1,
      lastTweakAt: Date.now(),
    });
    setTweakValues((prev) => ({ ...prev, ...vars }));
  }, [dispatchDomPatch, recordPerfMetric]);

  const handleSyncBrandKit = useCallback(async ({ tokens, rawTokens, subtitleStyle, designMd, name }) => {
    const api = resolveDesignApi();
    const vars = tokensToCssVarMap(tokens);
    dispatchDomPatch({ id: `bk_sync_${Date.now()}`, vars });

    let syncedCount = 1;
    if (artifact?.id) {
      try {
        if (typeof api?.refreshArtifact === 'function') {
          const res = await api.refreshArtifact({
            artifactId: artifact.id,
            designSystemId: selectedSystemId || artifact.designSystemId,
            tokens,
            designMd,
            syncBrandKit: true,
            syncAllArtifacts: true,
          });
          if (res?.artifact) {
            setArtifact({ ...res.artifact, tokens });
            setReviewData(res.artifact.latestReview || null);
          }
          if (Number.isFinite(Number(res?.syncedCount)) && Number(res.syncedCount) > 0) {
            syncedCount = Number(res.syncedCount);
          }
        } else if (typeof api?.applyTweaks === 'function') {
          const res = await api.applyTweaks({ artifactId: artifact.id, vars });
          const updated = res?.artifact || (res?.html ? res : null);
          if (updated) {
            setArtifact({ ...updated, tokens });
            setReviewData(updated.latestReview || null);
          }
        }
      } catch (err) {
        notify(String(err?.message || err || '同步 Brand Kit 失败'), true);
        return;
      }
    }

    if (selectedSystemId) {
      setSystems((prev) => prev.map((sys) => (
        sys.id === selectedSystemId
          ? { ...sys, tokens, rawTokens: rawTokens || tokens, name: name || sys.name }
          : sys
      )));
    }
    onSyncBrandKitToStoryboard?.(tokens, subtitleStyle);
    appendMsg({
      role: 'assistant',
      kind: 'patched',
      engineTag: 'Brand Kit',
      text: `已将「${name || currentSystem?.name || '当前规范'}」同步至 ${syncedCount} 份项目活产物与分镜字幕安全区（subtitleSize=${subtitleStyle?.subtitle?.fontSizePx ?? 42}px）。`,
    });
    notify('已同步 Brand Kit 至全项目产物与分镜标题卡');
  }, [artifact, selectedSystemId, currentSystem?.name, dispatchDomPatch, onSyncBrandKitToStoryboard, appendMsg, notify]);

  const handleApplyQueue = useCallback(async (itemsToApply) => {
    const api = resolveDesignApi();
    if (!artifact?.id || !Array.isArray(itemsToApply) || itemsToApply.length === 0) return;
    setBusyText(`正在原子应用 ${itemsToApply.length} 条队列修改…`);
    try {
      let appliedPatches = [];
      let updatedArtifact = null;

      if (typeof api?.applyTouchEditQueue === 'function') {
        const res = await api.applyTouchEditQueue({ artifactId: artifact.id, items: itemsToApply });
        if (!res?.ok) {
          const errMsg = res?.error || '队列应用失败';
          appendMsg({ role: 'assistant', kind: 'error', errorCode: res?.errorCode || '', text: errMsg });
          notify(errMsg, true);
          return;
        }
        updatedArtifact = res.artifact || null;
        appliedPatches = Array.isArray(res.domPatches) ? res.domPatches : [];
      } else if (typeof api?.patchElement === 'function') {
        for (const item of itemsToApply) {
          const res = await api.patchElement({
            artifactId: artifact.id,
            dataZwId: item.dataZwId || '',
            selector: item.selector || '',
            instruction: item.instruction || '',
            textPatch: item.textPatch || '',
            stylePatch: item.stylePatch || undefined,
          });
          if (res && res.ok === false) {
            throw new Error(res.error || '局部修改失败');
          }
          if (res?.artifact) updatedArtifact = res.artifact;
          appliedPatches.push({
            id: item.id,
            dataZwId: item.dataZwId || '',
            selector: res?.patch?.targetSelector || item.selector || '',
            textContent: item.textPatch || res?.patch?.appliedText || undefined,
            stylePatch: res?.patch?.stylePatch || item.stylePatch || null,
            appliedCss: res?.patch?.appliedCss || [],
          });
        }
      }

      if (appliedPatches.length === 0) {
        appliedPatches = itemsToApply.map((item) => ({
          id: item.id,
          dataZwId: item.dataZwId || '',
          selector: item.selector || '',
          textContent: item.textPatch || undefined,
          stylePatch: item.stylePatch || null,
        }));
      }

      // 关键：通过增量 postMessage DOM Patch 原地热更，绝不触发 iframe 整页 reload
      dispatchDomPatch(appliedPatches);

      if (updatedArtifact) {
        setArtifact(updatedArtifact);
        setReviewData(updatedArtifact.latestReview || null);
      }
      const appliedIdSet = new Set(itemsToApply.map((it) => it.id));
      setQueueItems((prev) => prev.map((it) => (appliedIdSet.has(it.id) ? { ...it, status: 'applied' } : it)));
      appendMsg({
        role: 'assistant',
        kind: 'patched',
        engineTag: '无刷新 DOM Patch',
        text: `已原子应用 ${itemsToApply.length} 条局部修改队列（锁定其余版面，未触发画布整页重载）。`,
      });
      notify(`已原子应用 ${itemsToApply.length} 条修改`);
    } catch (err) {
      const msg = String(err?.message || err || '应用修改队列失败');
      appendMsg({ role: 'assistant', kind: 'error', text: msg });
      notify(msg, true);
    } finally {
      setBusyText('');
    }
  }, [artifact?.id, dispatchDomPatch, appendMsg, notify]);

  const handlePersistTweaks = useCallback(async (overrideVars = null) => {
    const api = resolveDesignApi();
    if (!api?.applyTweaks || !artifact?.id) return null;
    const vars = overrideVars || tweakValues;
    setBusyText('正在保存视觉参数…');
    try {
      const res = await api.applyTweaks({
        artifactId: artifact.id,
        vars,
        copy: tweakCopyDrafts,
      });
      const updated = res?.artifact || (res?.html ? res : null);
      if (updated) {
        setArtifact(updated);
        setTweakValues(updated.tweaks?.currentVars || vars);
        if (updated.tweaks?.copy && typeof updated.tweaks.copy === 'object') {
          setTweakCopyDrafts(updated.tweaks.copy);
        }
        setReviewData(updated.latestReview || null);
      }
      return updated;
    } catch (err) {
      notify(String(err?.message || err), true);
      return null;
    } finally {
      setBusyText('');
    }
  }, [artifact?.id, tweakValues, tweakCopyDrafts, notify]);

  const handleSendChat = useCallback(async (rawText = null, opts = {}) => {
    const text = String(rawText !== null ? rawText : chatInput).trim();
    if (!text || busyText) return;
    const turnAttachments = attachments.slice();
    setChatInput('');
    setAttachments([]);
    if (!opts.skipUserAppend) {
      appendMsg({
        role: 'user',
        text,
        pinLabel: pickedElement ? (pickedElement.textPreview || pickedElement.selector) : '',
        attachmentNames: turnAttachments.map((a) => a.name),
      });
    }

    const api = resolveDesignApi();
    // 优先走真正的后端多轮 Agentic Loop（Tool-Mediated Host + Shared State + 复合 Skill + 实时活动流）
    if (api?.agentTurn) {
      setStageError(null);
      setLiveTurn({
        requestId: '',
        startedAt: Date.now(),
        model: activeModelOverride?.model || globalLlmBinding.modelId || '',
        thinking: '',
        thinkingDurationMs: 0,
        toolSteps: [],
        replyText: '',
        waitLabel: `等待 ${activeModelOverride?.model || globalLlmBinding.modelId || currentAgent.shortName} 响应…`,
        activatedSkills: [],
        active: true,
      });
      setBusyText(`${currentAgent.shortName}正在理解需求…`);
      const historyPayload = messages
        .filter((m) => m && m.kind !== 'welcome' && m.text)
        .slice(-10)
        .map((m) => ({ role: m.role, text: m.text }));
      try {
        const res = await api.agentTurn({
          message: text,
          history: historyPayload,
          artifactId: artifact?.id || '',
          designSystemId: selectedSystemId || '',
          templateId: selectedTemplateId,
          pickedElement: pickedElement || null,
          attachments: turnAttachments.map((a) => ({ name: a.name, mime: a.mime, filePath: a.filePath || '', dataUrl: a.dataUrl || '' })),
          agentId: selectedAgentId,
          chatMode: opts.chatModeOverride || designChatMode,
          modelOverride: activeModelOverride || undefined,
          activeSkillIds,
          autoMatchSkills,
        });

        if (!res || res.ok === false) {
          const errCode = res?.errorCode || res?.code || 'LLM_GENERATION_FAILED';
          const errMsg = res?.error || '设计智能体执行失败，请检查模型配置后重试。';
          setStageError({ errorCode: errCode, error: errMsg });
          appendMsg({
            role: 'assistant',
            kind: 'error',
            errorCode: errCode,
            thinking: res?.thinking || '',
            thinkingDurationMs: Number(res?.thinkingDurationMs) || 0,
            toolSteps: Array.isArray(res?.toolSteps) ? res.toolSteps : [],
            activatedSkills: Array.isArray(res?.activatedSkills) ? res.activatedSkills : [],
            text: errMsg,
          });
          notify(errMsg, true);
          return;
        }

        const nextArtifact = res.artifact || null;
        if (nextArtifact) {
          const isNewOrSwitched = !artifact?.id || nextArtifact.id !== artifact.id;
          setArtifact(nextArtifact);
          setSelectedArtifactId(nextArtifact.id);
          setArtifacts((prev) => [nextArtifact, ...prev.filter((a) => a.id !== nextArtifact.id)]);
          setReviewData(res.review || nextArtifact.latestReview || null);
          if (nextArtifact.revisionState) setRevisionState(nextArtifact.revisionState);
          if (nextArtifact.tweaks?.currentVars) setTweakValues(nextArtifact.tweaks.currentVars);
          if (nextArtifact.tweaks?.copy) setTweakCopyDrafts(nextArtifact.tweaks.copy);
          if (res.domPatch && !isNewOrSwitched) {
            dispatchDomPatch({
              id: `patch_${Date.now()}`,
              dataZwId: pickedElement?.dataZwId || '',
              selector: res.domPatch.targetSelector || pickedElement?.selector || '',
              textContent: res.domPatch.appliedText || undefined,
              stylePatch: res.domPatch.stylePatch || null,
              appliedCss: res.domPatch.appliedCss || [],
            });
          } else {
            lockIframeForArtifact(nextArtifact, { forceReload: true });
          }
          onArtifactChange?.(nextArtifact);
        }
        if (res.domPatch) setPickedElement(null);
        if (res.review) {
          setReviewData(res.review);
          setDrawerTab('review');
        }
        if (res.exportResult) {
          setLastExport(res.exportResult);
        }

        appendMsg({
          role: 'assistant',
          kind: res.clarification ? 'clarification' : (res.review ? 'review' : 'agent-reply'),
          engineTag: `${res.agentName || currentAgent.shortName}${res.modelUsed ? ` · ${res.modelUsed}` : ''}`,
          thinking: res.thinking || '',
          thinkingDurationMs: Number(res.thinkingDurationMs) || 0,
          toolSteps: Array.isArray(res.toolSteps) ? res.toolSteps : [],
          activatedSkills: Array.isArray(res.activatedSkills) ? res.activatedSkills : [],
          clarification: res.clarification || null,
          text: res.reply || '已完成处理。',
        });
      } catch (err) {
        const msg = String(err?.message || err);
        appendMsg({
          role: 'assistant',
          kind: 'error',
          thinking: liveTurn?.thinking || '',
          thinkingDurationMs: Number(liveTurn?.thinkingDurationMs) || 0,
          toolSteps: Array.isArray(liveTurn?.toolSteps) ? liveTurn.toolSteps : [],
          text: msg,
        });
        notify(msg, true);
      } finally {
        setBusyText('');
        setLiveTurn(null);
        setStreamState((prev) => (prev ? { ...prev, active: false } : null));
      }
      return;
    }

    // 兼容无 agentTurn 桥接时的最小回退
    if (!artifact?.id) {
      await createDesignFromPrompt({ prompt: text, templateId: selectedTemplateId });
      return;
    }
    if (!api?.patchElement) return;
    setBusyText('正在按你的指令精准改稿…');
    try {
      const quoted = extractQuotedText(text);
      const res = await api.patchElement({
        artifactId: artifact.id,
        dataZwId: pickedElement?.dataZwId || '',
        selector: pickedElement?.selector || '',
        instruction: text,
        textPatch: quoted || '',
        pin: pickedElement || undefined,
        modelOverride: activeModelOverride || undefined,
      });
      if (res && res.ok === false) {
        const errMsg = res.error || '局部修改未成功';
        appendMsg({ role: 'assistant', kind: 'error', errorCode: res.errorCode || '', text: errMsg });
        notify(errMsg, true);
        return;
      }
      const updated = res?.artifact || (res?.html ? res : null);
      if (updated) {
        setArtifact(updated);
        setReviewData(updated.latestReview || null);
        dispatchDomPatch({
          id: `patch_${Date.now()}`,
          dataZwId: pickedElement?.dataZwId || '',
          selector: res?.patch?.targetSelector || pickedElement?.selector || '',
          textContent: quoted || res?.patch?.appliedText || undefined,
          stylePatch: res?.patch?.stylePatch || null,
          appliedCss: res?.patch?.appliedCss || [],
        });
        setPickedElement(null);
        appendMsg({
          role: 'assistant',
          kind: 'patched',
          engineTag: res?.patch?.patchSource === 'llm-surgical' ? 'AI 定点改稿' : '精准补丁',
          text: `已完成第 ${updated.version || 2} 版无刷新定点修改（保留 ${res?.patch?.preservedPct ?? 98}% 页面结构）。`,
        });
      } else {
        throw new Error(res?.error || '局部修改未成功');
      }
    } catch (err) {
      const msg = String(err?.message || err);
      appendMsg({ role: 'assistant', kind: 'error', text: msg });
      notify(msg, true);
    } finally {
      setBusyText('');
    }
  }, [
    chatInput,
    busyText,
    attachments,
    messages,
    artifact,
    pickedElement,
    selectedSystemId,
    selectedTemplateId,
    selectedAgentId,
    designChatMode,
    activeModelOverride,
    activeSkillIds,
    autoMatchSkills,
    globalLlmBinding.modelId,
    liveTurn,
    currentAgent.shortName,
    appendMsg,
    createDesignFromPrompt,
    dispatchDomPatch,
    lockIframeForArtifact,
    onArtifactChange,
    notify,
  ]);

  const handleSubmitClarification = useCallback(async (msgId, card, answerPayload = {}) => {
    const cancelled = Boolean(answerPayload.cancelled);
    const summaryText = cancelled
      ? '已取消本次确认'
      : String(answerPayload.summaryText || answerPayload.customText || '已确认设计方向').trim();
    setMessages((prev) => prev.map((m) => (
      m.id === msgId && m.clarification
        ? {
          ...m,
          clarification: {
            ...m.clarification,
            status: cancelled ? 'cancelled' : 'submitted',
            submittedSummary: summaryText,
            submittedText: answerPayload.customText || '',
            response: answerPayload,
          },
        }
        : m
    )));
    if (!cancelled && summaryText) {
      setDesignChatMode('agent');
      await handleSendChat(`我已确认设计偏好：${summaryText}。请直接按此方向执行并实时构建设计稿。`, { chatModeOverride: 'agent' });
    }
    return { ok: true };
  }, [handleSendChat]);

  const handleOpenImportModal = useCallback(() => {
    setShowImportModal(true);
    setImportTab('paste');
  }, []);

  const handlePickMarkdownFile = useCallback(async () => {
    const api = resolveDesignApi();
    if (typeof api?.pickMarkdownFile === 'function') {
      try {
        const res = await api.pickMarkdownFile();
        if (res?.ok && res.content) {
          setImportFileName(res.fileName || 'DESIGN.md');
          setImportText(res.content);
          notify(`已读取 ${res.fileName || '文件'}`);
        } else if (res && !res.canceled && res.error) {
          notify(res.error, true);
        }
        return;
      } catch (err) {
        notify(String(err?.message || err), true);
        return;
      }
    }
    fileInputRef.current?.click?.();
  }, [notify]);

  const handleBrowserFileChange = useCallback((e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      notify('文件体积超出 2MB 上限', true);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setImportFileName(file.name);
      setImportText(String(reader.result || ''));
    };
    reader.readAsText(file, 'utf8');
    e.target.value = '';
  }, [notify]);

  const handleDropFile = useCallback((e) => {
    e.preventDefault();
    setIsDraggingMd(false);
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      notify('文件体积超出 2MB 上限', true);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setImportFileName(file.name);
      setImportText(String(reader.result || ''));
      notify(`已载入 ${file.name}`);
    };
    reader.readAsText(file, 'utf8');
  }, [notify]);

  const handleConfirmImport = useCallback(async () => {
    const api = resolveDesignApi();
    if (!api?.importMarkdown) {
      notify('当前环境尚未接入 DESIGN.md 导入服务', true);
      return;
    }
    const hasContent = importTab === 'url' ? Boolean(importUrl.trim()) : Boolean(importText.trim());
    if (!hasContent) {
      notify(importTab === 'url' ? '请输入有效的 DESIGN.md 网址' : '请粘贴或选择一个 .md 文件', true);
      return;
    }
    setImportBusy(true);
    try {
      const res = await api.importMarkdown({
        markdown: importTab === 'url' ? '' : importText,
        sourceUrl: importTab === 'url' ? importUrl.trim() : '',
        fileName: importFileName,
        name: importName.trim(),
      });
      if (!res?.ok || !res.system) {
        throw new Error(res?.error || '解析导入失败');
      }
      const imported = res.system;
      setSystems((prev) => [...prev.filter((s) => s.id !== imported.id), imported]);
      setSelectedSystemId(imported.id);
      onSelectDesignSystem?.(imported);
      setShowImportModal(false);
      setImportText('');
      setImportName('');
      setImportFileName('');
      setImportUrl('');
      appendMsg({
        role: 'assistant',
        kind: 'created',
        engineTag: 'DESIGN.md',
        text: `已导入并激活「${imported.name}」（提取 ${res.parsedSummary?.extractedColorCount ?? 0} 个色值、${res.parsedSummary?.rulesCount ?? 0} 条规范，对比度分 ${res.contrast?.score ?? '--'}）。现在直接发一句话，我会按新品牌规范生成设计稿。`,
      });
      notify(`已应用品牌规范「${imported.name}」`);
    } catch (err) {
      notify(String(err?.message || err), true);
    } finally {
      setImportBusy(false);
    }
  }, [importTab, importUrl, importText, importFileName, importName, onSelectDesignSystem, appendMsg, notify]);

  const handleViewCurrentMarkdown = useCallback(async () => {
    const api = resolveDesignApi();
    if (!currentSystem) return;
    if (typeof api?.exportMarkdown === 'function') {
      try {
        const res = await api.exportMarkdown({ designSystemId: currentSystem.id });
        if (res?.ok) {
          setViewingMdTitle(`${res.name || currentSystem.name} · DESIGN.md`);
          setViewingMdText(res.markdown || '');
          setShowViewMdModal(true);
          return;
        }
      } catch {}
    }
    setViewingMdTitle(`${currentSystem.name} · DESIGN.md`);
    setViewingMdText(artifact?.designMd || `# ${currentSystem.name}\n\n${currentSystem.description || ''}`);
    setShowViewMdModal(true);
  }, [currentSystem, artifact?.designMd]);

  const handleCopyMarkdown = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(viewingMdText);
      notify('已复制 DESIGN.md 到剪贴板');
    } catch {
      notify('复制失败，请手动全选复制', true);
    }
  }, [viewingMdText, notify]);

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendChat();
    }
  };

  const stageIdx = resolveStageIndex(streamState?.stage);
  const reviewIssues = reviewData?.issues || reviewData?.fixList || [];
  const activeSwatches = currentSystem?.swatches?.length > 0
    ? currentSystem.swatches.slice(0, 4)
    : (currentSystem?.tokens?.colors
      ? [currentSystem.tokens.colors.bg, currentSystem.tokens.colors.primary, currentSystem.tokens.colors.accent, currentSystem.tokens.colors.text].filter(Boolean)
      : []);

  const systemSelectOptions = useMemo(() => {
    const groups = [
      {
        id: 'auto',
        group: '零门槛默认',
        items: [{ value: '', label: '自动匹配风格（可随时切换）' }],
      },
    ];
    if (builtinSystems.length > 0) {
      groups.push({
        id: 'builtin',
        group: `内置设计系统（${builtinSystems.length} 套）`,
        items: builtinSystems.map((sys) => ({ value: sys.id, label: sys.name })),
      });
    }
    if (customSystems.length > 0) {
      groups.push({
        id: 'custom',
        group: `已导入规范（${customSystems.length} 套）`,
        items: customSystems.map((sys) => ({ value: sys.id, label: sys.name })),
      });
    }
    return groups;
  }, [builtinSystems, customSystems]);

  const artifactSelectOptions = useMemo(
    () => artifacts.map((item) => ({
      value: item.id,
      label: `${item.title} · v${item.version || 1}`,
    })),
    [artifacts],
  );

  return (
    <div className={`zw-ds-ide${drawerTab ? ' has-drawer' : ''}${className ? ` ${className}` : ''}`} data-testid="design-studio-panel">
      {/* 左侧：AI 设计对话栏（~368px） */}
      <aside className="zw-ds-chat">
        <div className="zw-ds-chat-head">
          <div className="zw-ds-sys-row">
            <span className="zw-ds-sys-icon">
              <ZwIcon name="palette" size={14} />
            </span>
            <ZwSelect
              size="sm"
              triggerClassName="zw-ds-sys-select"
              value={selectedSystemId}
              ariaLabel="选择品牌设计系统"
              placeholder="自动匹配风格（可随时切换）"
              options={systemSelectOptions}
              onValueChange={(nextId) => {
                setSelectedSystemId(nextId);
                const found = systems.find((s) => s.id === nextId);
                if (found) onSelectDesignSystem?.(found);
              }}
            />
            <button
              type="button"
              className="zw-ds-icon-btn"
              data-testid="ds-new-chat-btn"
              onClick={handleResetConversation}
              title="开启新对话（保留已保存产物与技能包）"
              aria-label="开启新对话"
            >
              <ZwIcon name="square-pen" size={14} />
            </button>
          </div>

          <div className="zw-ds-head-actions">
            <div className="zw-ds-swatches">
              <span className="zw-ds-swatch-dots" aria-hidden="true">
                {activeSwatches.map((sw, idx) => (
                  <span key={`${currentSystem?.id || 'sys'}-${idx}`} className="zw-ds-swatch" style={{ background: sw }} />
                ))}
              </span>
              <span className="zw-ds-sys-tone" title={selectedSystemId ? (currentSystem?.brandTone || '') : '按需求自动匹配设计系统'}>
                {selectedSystemId ? (currentSystem?.category || currentSystem?.brandTone || '') : '自动匹配'}
              </span>
            </div>
            <div className="zw-ds-head-btns">
              <button
                type="button"
                className="zw-ds-import-btn"
                onClick={handleOpenImportModal}
                data-testid="ds-import-md-btn"
                title="粘贴、拖入文件或从网址导入任意 DESIGN.md"
              >
                <ZwIcon name="upload" size={12} />
                <span>导入 DESIGN.md</span>
              </button>
              <button
                type="button"
                className="zw-ds-mini-btn"
                onClick={handleViewCurrentMarkdown}
                title="查看或复制当前设计系统 DESIGN.md"
              >
                <ZwIcon name="copy" size={12} />
                <span>查看</span>
              </button>
            </div>
          </div>
        </div>

        <div className="zw-ds-chat-list">
          {messages.map((m) => (
            <div
              key={m.id}
              className={`zw-ds-turn is-${m.role}${m.kind === 'error' ? ' is-error' : ''}${m.kind === 'welcome' ? ' is-welcome' : ''}`}
              data-testid={m.role === 'user' ? 'ds-user-msg' : 'ds-assistant-msg'}
            >
              {m.role === 'user' ? (
                <div className="zw-ds-user-bubble">
                  {m.pinLabel && (
                    <div className="zw-ds-msg-pin">
                      <ZwIcon name="crosshair" size={11} />
                      <span>{m.pinLabel}</span>
                    </div>
                  )}
                  {Array.isArray(m.attachmentNames) && m.attachmentNames.length > 0 && (
                    <div className="zw-ds-msg-atts">
                      {m.attachmentNames.map((name, idx) => (
                        <span key={`${m.id}-att-${idx}`} className="zw-ds-att-chip">
                          <ZwIcon name="image" size={11} />
                          <span>{name}</span>
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="zw-ds-msg-body">{m.text}</div>
                </div>
              ) : (
                <div className="zw-ds-assistant-flow">
                  {m.thinking && (
                    <ThinkingFold
                      text={m.thinking}
                      durationMs={m.thinkingDurationMs || 0}
                      activeStreaming={false}
                      thinkingDisplay="collapsed"
                    />
                  )}
                  {Array.isArray(m.toolSteps) && m.toolSteps.length > 0 && (
                    <ExecutionFeed
                      steps={m.toolSteps}
                      activeStreaming={false}
                      hideRawNodeIds={false}
                    />
                  )}
                  {(m.engineTag || (Array.isArray(m.activatedSkills) && m.activatedSkills.length > 0)) && m.kind !== 'welcome' && (
                    <div className="zw-ds-meta-strip">
                      {m.engineTag && (
                        <span className={`zw-ds-meta-tag${m.engineTag === '离线脚手架' ? ' is-local' : ''}`}>
                          {m.engineTag}
                        </span>
                      )}
                      {Array.isArray(m.activatedSkills) && m.activatedSkills.map((sk) => (
                        <span key={`${m.id}-sk-${sk.id}`} className="zw-ds-meta-tag">
                          Skill: {sk.title || sk.id}
                        </span>
                      ))}
                    </div>
                  )}
                  {m.text && (
                    <div className={`zw-ds-flow-text${m.kind === 'error' ? ' is-err' : ''}`}>
                      <MarkdownMessageView text={m.text} />
                    </div>
                  )}
                  {m.clarification && (
                    <DirectorAskChoicesCard
                      card={
                        Array.isArray(m.clarification.questions) && m.clarification.questions.length > 0
                          ? m.clarification
                          : {
                            interactionId: m.clarification.interactionId || m.id,
                            title: m.clarification.title || '先确认设计方向',
                            summary: m.clarification.summary || '',
                            status: m.clarification.status || 'pending',
                            questions: [{
                              id: 'q_1',
                              question: m.clarification.question || '请选择更贴近你预期的方向：',
                              multiSelect: false,
                              allowCustomText: true,
                              options: (m.clarification.options || []).map((opt, idx) => ({
                                id: `opt_${idx}`,
                                label: opt.label,
                                description: opt.desc || opt.description || '',
                                recommended: Boolean(opt.recommended),
                              })),
                            }],
                          }
                      }
                      disabled={Boolean(busyText)}
                      onSubmit={(payload) => handleSubmitClarification(m.id, m.clarification, payload)}
                    />
                  )}
                  {m.kind === 'error' && (
                    <div className="zw-ds-err-actions">
                      {m.errorCode === 'LLM_NOT_CONFIGURED' && (
                        <button type="button" className="zw-btn sm pri" onClick={openModelSettings}>
                          <ZwIcon name="settings" size={12} />
                          <span>前往模型中心</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="zw-btn sm ghost"
                        onClick={async () => {
                          const diag = buildSanitizedDiagnosticsReport({
                            appState,
                            area: 'design-studio',
                            errorText: m.text,
                          });
                          const ok = await copyDiagnosticsText(diag);
                          notify(ok ? '已复制脱敏诊断摘要，可直接粘贴到 GitHub Issue' : '复制失败，请检查剪贴板权限');
                        }}
                      >
                        <ZwIcon name="copy" size={12} />
                        <span>复制脱敏诊断</span>
                      </button>
                      <button
                        type="button"
                        className="zw-btn sm ghost"
                        data-testid="ds-error-feedback"
                        onClick={async () => {
                          const res = await openFeedbackIssue({
                            appState,
                            area: 'design-studio',
                            errorText: m.text,
                            kind: 'bug',
                          });
                          notify(res.ok ? '已打开反馈页（已预填版本与脱敏错误）' : '无法打开浏览器，请先复制脱敏诊断');
                        }}
                      >
                        <ZwIcon name="message-square-plus" size={12} />
                        <span>反馈问题</span>
                      </button>
                    </div>
                  )}
                  {m.kind === 'review' && reviewIssues.length > 0 && (
                    <div className="zw-ds-inline-action">
                      <button type="button" className="zw-btn sm pri" onClick={handleAutoFixReview}>
                        一键自动修复
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}

          {liveTurn?.active && (
            <div className="zw-ds-turn is-assistant is-live" data-testid="ds-live-turn">
              <div className="zw-ds-assistant-flow">
                {liveTurn.thinking && (
                  <ThinkingFold
                    text={liveTurn.thinking}
                    durationMs={liveTurn.thinkingDurationMs || 0}
                    activeStreaming
                  />
                )}
                {Array.isArray(liveTurn.toolSteps) && liveTurn.toolSteps.length > 0 && (
                  <ExecutionFeed
                    steps={liveTurn.toolSteps}
                    activeStreaming
                    turnStartedAt={liveTurn.startedAt}
                    hideRawNodeIds={false}
                  />
                )}
                {liveTurn.replyText && (
                  <div className="zw-ds-flow-text">
                    <MarkdownMessageView text={liveTurn.replyText} streaming showCaret />
                  </div>
                )}
                <LiveStatusFooter
                  label={liveTurn.waitLabel || busyText || '正在等待模型响应…'}
                  startedAt={liveTurn.startedAt}
                  active
                />
              </div>
            </div>
          )}

          {streamState?.active && !liveTurn?.active && (
            <div className="zw-ds-assistant-flow zw-ds-stream-inline">
              <LiveStatusFooter
                label={`${streamState.label}${streamState.charCount > 0 ? ` · 已生成 ${streamState.charCount} 字` : ''}`}
                startedAt={Date.now()}
                active
              />
              <div className="zw-ds-progress-track">
                <div className="zw-ds-progress-fill" style={{ width: `${Math.max(8, Math.min(100, streamState.progress || 15))}%` }} />
              </div>
              <div className="zw-ds-steps">
                {STREAM_STEPS.map((st, idx) => (
                  <span
                    key={st.id}
                    className={`zw-ds-step${idx < stageIdx ? ' is-done' : (idx === stageIdx ? ' is-active' : '')}`}
                  >
                    <i className="zw-ds-step-dot" />
                    {st.label}
                  </span>
                ))}
              </div>
            </div>
          )}

          {artifact && !busyText && !streamState?.active && !liveTurn?.active && (
            <div className="zw-ds-chip-row">
              {FOLLOWUP_CHIPS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  className="zw-ds-chip"
                  onClick={() => handleSendChat(chip)}
                >
                  {chip}
                </button>
              ))}
            </div>
          )}

          {busyText && !streamState?.active && !liveTurn?.active && (
            <div className="zw-ds-assistant-flow">
              <LiveStatusFooter label={busyText} startedAt={Date.now()} active />
            </div>
          )}
          <div ref={chatEndRef} />
        </div>

        <div className="zw-ds-composer">
          {pickedElement && (
            <div className="zw-ds-pin-pill">
              <ZwIcon name="crosshair" size={12} />
              <span>已选中：{pickedElement.textPreview || pickedElement.selector}</span>
              <button type="button" onClick={() => setPickedElement(null)} aria-label="取消选中">
                <ZwIcon name="x" size={12} />
              </button>
            </div>
          )}
          {attachments.length > 0 && (
            <div className="zw-ds-att-row">
              {attachments.map((att) => (
                <span key={att.id} className="zw-ds-att-thumb-pill" title={att.name}>
                  {att.dataUrl ? <img src={att.dataUrl} alt={att.name} className="zw-ds-att-thumb" /> : <ZwIcon name="image" size={12} />}
                  <span className="zw-ds-att-name">{att.name}</span>
                  <button
                    type="button"
                    aria-label="移除参考图"
                    onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                  >
                    <ZwIcon name="x" size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="zw-ds-input-box">
            <textarea
              ref={composerRef}
              rows={2}
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handleComposerPaste}
              placeholder={
                pickedElement
                  ? '描述要怎么修改这个选中区域…'
                  : (artifact
                    ? `让${currentAgent.shortName}继续迭代、局部改稿或导出交付（支持粘贴截图）…`
                    : `让${currentAgent.shortName}创作官网、原型、PPT、海报或 60fps 动效（支持贴网址/截图）…`)
              }
            />
            <button
              type="button"
              className="zw-ds-send-btn"
              disabled={!chatInput.trim() || Boolean(busyText)}
              onClick={() => handleSendChat()}
              aria-label="发送设计指令"
            >
              <ZwIcon name="arrow-up" size={15} />
            </button>
          </div>
          <div className="zw-ds-composer-bar">
            <button
              type="button"
              className="zw-ds-ctrl-icon-btn"
              data-testid="ds-attach-btn"
              onClick={handlePickAttachments}
              title="上传参考图或界面截图（也可在输入框直接 Ctrl+V 粘贴）"
              aria-label="添加参考图"
            >
              <ZwIcon name="plus" size={13} />
            </button>

            <ZwSelect
              size="xs"
              triggerClassName="zw-ds-agent-select"
              value={selectedAgentId}
              ariaLabel="选择设计智能体"
              placeholder="设计智能体"
              options={agentSelectOptions}
              onValueChange={(nextAgentId) => {
                setSelectedAgentId(nextAgentId);
                const hit = designAgents.find((a) => a.id === nextAgentId);
                if (hit?.defaultTemplateId && !artifact) {
                  setSelectedTemplateId(hit.defaultTemplateId);
                }
              }}
            />

            <button
              type="button"
              className={`zw-ds-mode-btn${designChatMode === 'plan' ? ' is-plan' : ''}`}
              data-testid="ds-mode-toggle"
              onClick={() => setDesignChatMode((m) => (m === 'agent' ? 'plan' : 'agent'))}
              title={designChatMode === 'agent' ? 'Agent 自动执行模式（点击切换为 Plan 先方案确认）' : 'Plan 方案确认模式（点击切换为 Agent 自动执行）'}
            >
              <ZwIcon name={designChatMode === 'plan' ? 'list-checks' : 'sparkles'} size={12} />
              <span>{designChatMode === 'plan' ? 'Plan' : 'Agent'}</span>
            </button>

            <ZwPopover
              open={skillPopoverOpen}
              onOpenChange={setSkillPopoverOpen}
              side="top"
              align="start"
              className="zw-ds-skills-pop"
              trigger={(
                <button
                  type="button"
                  className={`zw-ds-skills-btn${activeSkillIds.length > 0 ? ' is-active' : ''}`}
                  data-testid="ds-skills-btn"
                  title="挂载或导入开放复合型 Skill 技能包（含 CSV 设计表与参考文档）"
                  aria-label="管理设计技能包"
                >
                  <ZwIcon name="book-open" size={12} />
                  <span>{activeSkillIds.length > 0 ? `Skills · ${activeSkillIds.length}` : 'Skills'}</span>
                </button>
              )}
            >
              <div className="zw-ds-skills-panel" data-testid="ds-skills-panel">
                <div className="zw-ds-skills-head">
                  <b>复合技能包</b>
                  <div className="zw-ds-skills-head-ops">
                    <button
                      type="button"
                      className="zw-ds-inline-text-btn"
                      disabled={skillBusy}
                      onClick={handleReloadSkills}
                    >
                      重新扫描
                    </button>
                  </div>
                </div>
                <label className="zw-ds-skills-auto">
                  <input
                    type="checkbox"
                    checked={autoMatchSkills}
                    onChange={(e) => setAutoMatchSkills(e.target.checked)}
                  />
                  <span>自动按需求关键词匹配技能</span>
                </label>

                <div className="zw-ds-skills-list">
                  {skills.length === 0 ? (
                    <div className="zw-ds-skills-empty">暂未检测到技能包，可在下方导入本地目录。</div>
                  ) : skills.map((sk) => {
                    const checked = activeSkillIds.includes(sk.id);
                    const rc = sk.resources?.counts || { data: 0, references: 0, scripts: 0 };
                    const resParts = [];
                    if (rc.data > 0) resParts.push(`${rc.data}表`);
                    if (rc.references > 0) resParts.push(`${rc.references}文档`);
                    if (rc.scripts > 0) resParts.push(`${rc.scripts}脚本`);
                    return (
                      <button
                        key={sk.id}
                        type="button"
                        className={`zw-ds-skill-row${checked ? ' is-on' : ''}`}
                        onClick={() => handleToggleSkillId(sk.id)}
                      >
                        <span className="zw-ds-skill-check" aria-hidden="true">
                          <ZwIcon name={checked ? 'circle-check' : 'circle-dashed'} size={13} />
                        </span>
                        <span className="zw-ds-skill-info">
                          <span className="zw-ds-skill-title-line">
                            <b>{sk.title || sk.id}</b>
                            <small>{sk.source === 'external' ? '已导入' : (sk.source === 'user' ? '本地' : '内置')}</small>
                          </span>
                          {resParts.length > 0 && (
                            <span className="zw-ds-skill-res">{resParts.join(' · ')}</span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {skillDirs.filter((d) => d.removable).length > 0 && (
                  <div className="zw-ds-skills-dirs">
                    <div className="zw-ds-skills-sub">已导入外部目录</div>
                    {skillDirs.filter((d) => d.removable).map((d) => (
                      <div key={d.path} className="zw-ds-skill-dir-row">
                        <span className="zw-ds-skill-dir-path" title={d.path}>{d.path}</span>
                        <button
                          type="button"
                          className="zw-ds-inline-text-btn"
                          disabled={skillBusy}
                          onClick={() => handleRemoveSkillDir(d.path)}
                        >
                          移除
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="zw-ds-skills-foot">
                  <div className="zw-ds-skills-path-row">
                    <input
                      type="text"
                      className="zw-ds-mini-input"
                      data-testid="ds-skill-path-input"
                      value={manualSkillPath}
                      placeholder="粘贴本地技能目录路径…"
                      onChange={(e) => setManualSkillPath(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && manualSkillPath.trim()) {
                          e.preventDefault();
                          handleImportSkillDirPath(manualSkillPath);
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="zw-btn sm ghost"
                      disabled={skillBusy || !manualSkillPath.trim()}
                      data-testid="ds-skill-import-path-btn"
                      onClick={() => handleImportSkillDirPath(manualSkillPath)}
                    >
                      挂载
                    </button>
                  </div>
                  <button
                    type="button"
                    className="zw-btn sm pri zw-ds-skills-import-btn"
                    disabled={skillBusy}
                    data-testid="ds-import-skill-btn"
                    onClick={() => handleImportSkillDirPath('')}
                  >
                    <ZwIcon name="folder-plus" size={12} />
                    <span>导入本地技能包…</span>
                  </button>
                </div>
              </div>
            </ZwPopover>

            <ZwModelPicker
              size="xs"
              triggerClassName="zw-ds-model-picker"
              value={selectedModelKey}
              ariaLabel="选择设计模型"
              placeholder={globalLlmBinding.modelId || '选择模型'}
              searchPlaceholder="搜索设计模型、ACP 订阅或服务商…"
              emptyText="暂无可用模型，请先在设置中配置"
              groups={modelPickerGroups}
              onValueChange={handleSelectDesignModel}
            />
          </div>
        </div>
      </aside>

      {/* 右侧：沉浸式设计画布舞台 */}
      <main className="zw-ds-canvas">
        <div className="zw-ds-toolbar">
          {artifacts.length > 0 && (
            <ZwSelect
              size="xs"
              triggerClassName="zw-ds-art-select"
              value={selectedArtifactId}
              ariaLabel="切换设计稿"
              placeholder="选择设计稿"
              options={artifactSelectOptions}
              onValueChange={(nextId) => selectArtifact(nextId)}
            />
          )}

          <div className="zw-ds-vp-group" role="group" aria-label="画布视口">
            {VIEWPORTS.map((vp) => (
              <button
                key={vp.id}
                type="button"
                className={`zw-ds-seg${viewportId === vp.id ? ' is-on' : ''}`}
                onClick={() => setViewportId(vp.id)}
              >
                {vp.label}
              </button>
            ))}
          </div>

          <ZwSelect
            size="xs"
            triggerClassName="zw-ds-zoom-select"
            value={zoomMode}
            ariaLabel="缩放比例"
            options={ZOOM_OPTIONS}
            onValueChange={(nextZoom) => setZoomMode(nextZoom)}
          />

          {artifact && (
            <div className="zw-ds-rev-group" role="group" aria-label="版本撤销重做">
              <button
                type="button"
                className="zw-btn sm ghost"
                disabled={!revisionState.canUndo || Boolean(busyText)}
                onClick={handleUndoArtifact}
                title="撤销上一步修改（对话 / 微调 / 精修统一撤销）"
                aria-label="撤销"
              >
                <ZwIcon name="undo-2" size={13} />
              </button>
              <button
                type="button"
                className="zw-btn sm ghost"
                disabled={!revisionState.canRedo || Boolean(busyText)}
                onClick={handleRedoArtifact}
                title="重做下一步修改"
                aria-label="重做"
              >
                <ZwIcon name="redo-2" size={13} />
              </button>
            </div>
          )}

          <button
            type="button"
            className={`zw-btn sm${pinMode ? ' pri' : ' ghost'}`}
            disabled={!artifact || Boolean(streamState?.active)}
            onClick={() => setPinMode((v) => !v)}
            title="开启后点击画布任意元素即可定点修改"
          >
            <ZwIcon name="crosshair" size={13} />
            <span>{pinMode ? '点选中…' : '点选改稿'}</span>
          </button>

          <button
            type="button"
            className={`zw-btn sm${directEditOpen ? ' pri' : ' ghost'}`}
            disabled={!artifact || Boolean(streamState?.active)}
            onClick={openOrToggleDirectEdit}
            title="按需开启直接操控精修画布与明文 HTML/CSS/SVG 双向代码同步"
          >
            <ZwIcon name="layers" size={13} />
            <span>{directEditOpen ? '退出精修' : '精修画布'}</span>
          </button>

          <span className="sp" />

          <div className="zw-ds-drawer-toggles">
            <button
              type="button"
              className={`zw-btn sm${drawerTab === 'brandkit' ? ' pri' : ' ghost'}`}
              onClick={() => setDrawerTab((t) => (t === 'brandkit' ? '' : 'brandkit'))}
              data-testid="ds-brand-kit-btn"
            >
              <ZwIcon name="palette" size={13} />
              <span>Brand Kit</span>
            </button>
            <button
              type="button"
              className={`zw-btn sm${drawerTab === 'tweaks' ? ' pri' : ' ghost'}`}
              onClick={() => setDrawerTab((t) => (t === 'tweaks' ? '' : 'tweaks'))}
            >
              <ZwIcon name="sliders-horizontal" size={13} />
              <span>微调</span>
            </button>
            <button
              type="button"
              className={`zw-btn sm${drawerTab === 'review' ? ' pri' : ' ghost'}`}
              disabled={!artifact}
              onClick={() => (drawerTab === 'review' ? setDrawerTab('') : handleRunReview())}
            >
              <ZwIcon name="shield-check" size={13} />
              <span>评审{reviewData?.totalScore !== undefined ? ` ${reviewData.totalScore}` : ''}</span>
            </button>
            <button
              type="button"
              className={`zw-btn sm${drawerTab === 'handoff' ? ' pri' : ' ghost'}`}
              disabled={!artifact}
              onClick={() => setDrawerTab((t) => (t === 'handoff' ? '' : 'handoff'))}
            >
              <ZwIcon name="download" size={13} />
              <span>导出</span>
            </button>
          </div>
        </div>

        <div className="zw-ds-stage" ref={stageRef}>
          {streamState?.active && (
            <div className="zw-ds-live-bar">
              <span className="zw-ds-live-bar-text">
                <ZwIcon name="loader-circle" size={13} className="zw-ds-spin" />
                <span>{streamState.label}</span>
              </span>
              <div className="zw-ds-live-bar-track">
                <div className="zw-ds-live-bar-fill" style={{ width: `${Math.max(8, Math.min(100, streamState.progress || 15))}%` }} />
              </div>
              <div className="zw-ds-vp-group" role="group" aria-label="预览模式">
                <button
                  type="button"
                  className={`zw-ds-seg${stageViewMode === 'canvas' ? ' is-on' : ''}`}
                  onClick={() => setStageViewMode('canvas')}
                >
                  实时画布
                </button>
                <button
                  type="button"
                  className={`zw-ds-seg${stageViewMode === 'code' ? ' is-on' : ''}`}
                  onClick={() => setStageViewMode('code')}
                >
                  实时代码
                </button>
              </div>
            </div>
          )}

          {bridgeMissing && (
            <div className="zw-ds-empty">
              <ZwIcon name="triangle-alert" size={26} />
              <b>桌面设计服务未连接</b>
              <p>请在造物桌面端窗口内打开设计工作室。</p>
            </div>
          )}

          {!bridgeMissing && streamState?.active && stageViewMode === 'code' && (
            <pre className="zw-ds-code-preview">
              {streamState.partialSnippet || '正在接收实时代码流…'}
            </pre>
          )}

          {!bridgeMissing && !artifact && !streamState?.active && (
            <div className="zw-ds-empty-grid-wrap">
              {stageError && (
                <div className="zw-ds-error-card" role="alert" data-testid="design-studio-error-card">
                  <ZwIcon name="triangle-alert" size={18} />
                  <div className="zw-ds-error-card-body">
                    <b>{stageError.errorCode === 'LLM_NOT_CONFIGURED' ? '尚未配置可用大模型或官方 CLI 订阅' : '设计稿生成未完成'}</b>
                    <p>{stageError.error}</p>
                  </div>
                  {stageError.errorCode === 'LLM_NOT_CONFIGURED' && (
                    <button type="button" className="zw-btn sm pri" onClick={openModelSettings}>
                      前往模型中心
                    </button>
                  )}
                  <button
                    type="button"
                    className="zw-ds-icon-btn"
                    onClick={() => setStageError(null)}
                    aria-label="关闭错误提示"
                  >
                    <ZwIcon name="x" size={13} />
                  </button>
                </div>
              )}
              <div className="zw-ds-empty-head">
                <h2>像聊天一样，实时创作世界级设计稿</h2>
                <p>内置 16 套设计系统与 11 类商业/动效场景，无需前置勾选，直接说需求或贴网址即可开干。</p>
                <div style={{ marginTop: 12, display: 'inline-flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                  <button
                    type="button"
                    className="zw-btn sm ghost"
                    data-testid="ds-open-showcase-replay"
                    onClick={async () => {
                      const loaded = await window.zaowuAPI?.designLoadShowcaseReplay?.({ id: 'showcase-tea-launch' });
                      if (!loaded?.ok || !loaded?.replay?.html) {
                        notify(loaded?.error || '未能加载样例回放', true);
                        return;
                      }
                      const rp = loaded.replay;
                      const res = await window.zaowuAPI?.designCreateArtifact?.({
                        title: rp.title,
                        brief: rp.disclosure,
                        templateId: rp.templateId || 'landing',
                        designSystemId: currentSystem?.id || rp.designSystemId || 'minimal-editorial',
                        templateHtml: rp.html,
                      });
                      const created = res?.artifact || res?.data?.artifact || null;
                      if (res?.ok !== false && created) {
                        setSelectedArtifactId(created.id);
                        setArtifact(created);
                        setStageError(null);
                        lockIframeForArtifact(created);
                        setPins(Array.isArray(created.pins) ? created.pins : []);
                        setQueueItems([]);
                        setArtifacts((prev) => [created, ...prev.filter((a) => a.id !== created.id)]);
                        appendMsg({
                          role: 'assistant',
                          text: `已载入「${rp.title}」（非实时 AI 生成）。你可以直接点上方「点选改稿」或右侧「微调 / 导出」体验完整闭环；配置好模型后，在下方直接说一句话即可实时生成你的专属页面。`,
                        });
                      } else {
                        notify(res?.error || '载入样例回放失败', true);
                      }
                    }}
                  >
                    <ZwIcon name="play" size={12} />
                    <span>零密钥先体验：打开真实样例回放</span>
                  </button>
                </div>
              </div>
              <div className="zw-ds-starter-grid">
                {QUICK_PROMPTS.map((qp) => (
                  <button
                    key={qp.id}
                    type="button"
                    className="zw-ds-starter-card"
                    onClick={() => {
                      appendMsg({ role: 'user', text: qp.prompt });
                      createDesignFromPrompt(qp);
                    }}
                  >
                    <span className="zw-ds-starter-tag">{qp.tag}</span>
                    <b>{qp.label}</b>
                    <span>{qp.prompt}</span>
                    <em>点击立即生成</em>
                  </button>
                ))}
              </div>
            </div>
          )}

          {!bridgeMissing && directEditOpen && directScene && !streamState?.active && (
            <DirectManipulationCanvas
              scene={directScene}
              dtcgTokens={activeDtcgTokens}
              onSceneChange={handleDirectSceneChange}
              onUndo={handleDirectUndo}
              onRedo={handleDirectRedo}
              canUndo={directHistoryMeta.canUndo}
              canRedo={directHistoryMeta.canRedo}
            />
          )}

          {!bridgeMissing && !(directEditOpen && directScene && !streamState?.active) && (artifact || (streamState?.active && streamState?.previewHtml)) && !(streamState?.active && stageViewMode === 'code') && (
            <>
              <div
                className={`zw-ds-frame-shell${pinMode ? ' is-pin' : ''}`}
                style={{
                  width: `${Math.round(currentViewport.width * iframeScale)}px`,
                  height: `${Math.round(currentViewport.height * iframeScale)}px`,
                }}
              >
                <iframe
                  key={iframeHtmlKey}
                  ref={iframeRef}
                  title={artifact?.title || 'design-artifact-preview'}
                  src={previewSrc || undefined}
                  srcDoc={!previewSrc ? liveSrcDoc : undefined}
                  sandbox="allow-scripts"
                  className="zw-ds-iframe"
                  onLoad={() => {
                    const store = ensurePerfMetrics();
                    recordPerfMetric({ iframeReloadCount: (store.iframeReloadCount || 0) + 1 });
                    if (pins.length > 0) syncPinsToIframe(pins);
                    if (isHyperframesArtifact) sendHyperframesControl('getstate');
                  }}
                  style={{
                    width: `${currentViewport.width}px`,
                    height: `${currentViewport.height}px`,
                    transform: `scale(${iframeScale})`,
                    transformOrigin: 'top left',
                  }}
                />
              </div>

              <div className="zw-ds-stage-bottom" ref={bottomBarsRef}>
                {isHyperframesArtifact && (
                  <div className="zw-ds-hf-bar" data-testid="hyperframes-player-bar">
                    <button
                      type="button"
                      className="zw-btn sm pri"
                      onClick={() => sendHyperframesControl(hfState.playing ? 'pause' : 'play')}
                      aria-label={hfState.playing ? '暂停动效' : '播放动效'}
                    >
                      <ZwIcon name={hfState.playing ? 'pause' : 'play'} size={12} />
                      <span>{hfState.playing ? '暂停' : '播放'}</span>
                    </button>
                    <button
                      type="button"
                      className="zw-ds-icon-btn"
                      onClick={() => sendHyperframesControl('seek', { timeSec: 0 })}
                      title="回到首帧"
                      aria-label="回到首帧"
                    >
                      <ZwIcon name="rotate-ccw" size={13} />
                    </button>
                    <input
                      type="range"
                      className="zw-ds-hf-scrubber"
                      min={0}
                      max={hfState.duration || 4}
                      step={1 / Math.max(12, hfState.fps || 60)}
                      value={Math.min(hfState.currentTime || 0, hfState.duration || 4)}
                      aria-label="HyperFrames 播放进度"
                      onChange={(e) => sendHyperframesControl('seek', { timeSec: Number(e.target.value) })}
                    />
                    <span className="zw-ds-hf-time">
                      {formatTimeSec(hfState.currentTime)} / {formatTimeSec(hfState.duration)} · F{hfState.frame}/{hfState.totalFrames} · {hfState.fps}fps
                    </span>
                    <div className="zw-ds-vp-group" role="group" aria-label="播放倍速">
                      {HYPERFRAMES_RATES.map((rate) => (
                        <button
                          key={rate}
                          type="button"
                          className={`zw-ds-seg${Number(hfState.rate) === rate ? ' is-on' : ''}`}
                          onClick={() => sendHyperframesControl('setRate', { rate })}
                        >
                          {rate}x
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <TouchEditQueueBar
                  artifactId={artifact?.id || ''}
                  pickedElement={pickedElement}
                  pins={pins}
                  queueItems={queueItems}
                  busy={Boolean(busyText)}
                  onClearPicked={() => setPickedElement(null)}
                  onAddPin={(nextPin) => persistPins([...pins, nextPin])}
                  onTogglePinResolved={(pinId) => persistPins(pins.map((p) => (p.id === pinId ? { ...p, resolved: !p.resolved } : p)))}
                  onRemovePin={(pinId) => persistPins(pins.filter((p) => p.id !== pinId))}
                  onHighlightElement={highlightElementInIframe}
                  onAddToQueue={(item) => setQueueItems((prev) => [...prev, item])}
                  onRemoveQueueItem={(itemId) => setQueueItems((prev) => prev.filter((it) => it.id !== itemId))}
                  onClearQueue={() => setQueueItems([])}
                  onApplyQueue={handleApplyQueue}
                  onSyncPins={syncPinsToIframe}
                />
              </div>
            </>
          )}
        </div>
      </main>

      {/* 右侧按需滑出抽屉 */}
      {drawerTab === 'brandkit' && (
        <BrandKitDrawer
          system={currentSystem}
          artifact={artifact}
          busy={Boolean(busyText)}
          onClose={() => setDrawerTab('')}
          onApplyTokens={handleApplyBrandKitPreview}
          onSyncBrandKit={handleSyncBrandKit}
          onSyncBrandKitToStoryboard={onSyncBrandKitToStoryboard}
          onToast={(text, type) => notify(text, type === 'err')}
        />
      )}

      {drawerTab && drawerTab !== 'brandkit' && (
        <aside className="zw-ds-drawer">
          <div className="zw-ds-drawer-head">
            <b>
              {drawerTab === 'tweaks' ? '6 维实时微调（零 Token）' : (drawerTab === 'review' ? '五维设计自评审' : '工程交付与导出')}
            </b>
            <button type="button" className="zw-ds-icon-btn" onClick={() => setDrawerTab('')} aria-label="关闭抽屉">
              <ZwIcon name="x" size={14} />
            </button>
          </div>

          {drawerTab === 'tweaks' && (
            <div className="zw-ds-drawer-body">
              <div className="zw-ds-perf-pill" data-testid="ds-perf-metrics">
                <span>Tweaks {perfMetrics.lastTweakMs}ms</span>
                <span>Patch {perfMetrics.lastDomPatchMs}ms</span>
                <span>Reload {perfMetrics.iframeReloadCount}</span>
              </div>

              <div className="zw-ds-bk-section-tabs" role="tablist" aria-label="Tweaks 6 维控制">
                {TWEAK_CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    role="tab"
                    aria-selected={tweakCategory === cat}
                    className={`zw-ds-bk-stab${tweakCategory === cat ? ' is-on' : ''}`}
                    onClick={() => setTweakCategory(cat)}
                  >
                    {TWEAK_CATEGORY_LABELS[cat] || cat}
                  </button>
                ))}
              </div>

              {!artifact ? (
                <p className="zw-ds-muted">先在左侧生成一份设计稿，这里会出现 6 维实时免推理滑块与参数微调。</p>
              ) : (
                <>
                  {tweakCategory === 'color' && (
                    <div className="zw-ds-bk-fields">
                      {[
                        { key: '--zw-ds-primary', label: '品牌主色' },
                        { key: '--zw-ds-accent', label: '辅助强调色' },
                        { key: '--zw-ds-bg', label: '画布背景色' },
                        { key: '--zw-ds-surface', label: '卡片表面色' },
                      ].map((item) => {
                        const fallbackVal = artifact?.tokens?.colors?.[item.key.replace('--zw-ds-', '')] || '';
                        const cur = tweakValues[item.key] || fallbackVal;
                        return (
                          <label key={item.key} className="zw-ds-color-row">
                            <span>{item.label}</span>
                            <div className="zw-ds-color-inputs">
                              <input
                                type="color"
                                value={cur}
                                onChange={(e) => handleLiveTweak(item.key, e.target.value.toUpperCase())}
                              />
                              <input
                                type="text"
                                className="zw-ds-mini-input"
                                value={cur}
                                onChange={(e) => handleLiveTweak(item.key, e.target.value.toUpperCase())}
                              />
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}

                  {tweakCategory === 'typography' && (
                    <div className="zw-ds-bk-fields">
                      <label className="zw-ds-tweak-row">
                        <span>基准字号</span>
                        <input
                          type="range"
                          min={12}
                          max={20}
                          step={1}
                          value={parseFloat(tweakValues['--zw-ds-fs-base'] || artifact?.tokens?.typography?.baseSize || 14)}
                          onChange={(e) => handleLiveTweak('--zw-ds-fs-base', `${e.target.value}px`)}
                        />
                        <small>{tweakValues['--zw-ds-fs-base'] || `${artifact?.tokens?.typography?.baseSize || 14}px`}</small>
                      </label>
                      <label className="zw-ds-tweak-row">
                        <span>正文行高</span>
                        <input
                          type="range"
                          min={1.2}
                          max={2.0}
                          step={0.05}
                          value={parseFloat(tweakValues['--zw-ds-lh-body'] || artifact?.tokens?.typography?.lineHeightBody || 1.6)}
                          onChange={(e) => handleLiveTweak('--zw-ds-lh-body', `${e.target.value}`)}
                        />
                        <small>{tweakValues['--zw-ds-lh-body'] || String(artifact?.tokens?.typography?.lineHeightBody || 1.6)}</small>
                      </label>
                    </div>
                  )}

                  {tweakCategory === 'radius' && (
                    <div className="zw-ds-bk-fields">
                      <label className="zw-ds-tweak-row">
                        <span>中圆角 (--zw-ds-r-md)</span>
                        <input
                          type="range"
                          min={0}
                          max={24}
                          step={1}
                          value={parseFloat(tweakValues['--zw-ds-r-md'] || artifact?.tokens?.radius?.md || 10)}
                          onChange={(e) => handleLiveTweak('--zw-ds-r-md', `${e.target.value}px`)}
                        />
                        <small>{tweakValues['--zw-ds-r-md'] || `${artifact?.tokens?.radius?.md ?? 10}px`}</small>
                      </label>
                      <label className="zw-ds-tweak-row">
                        <span>大圆角 (--zw-ds-r-lg)</span>
                        <input
                          type="range"
                          min={0}
                          max={32}
                          step={1}
                          value={parseFloat(tweakValues['--zw-ds-r-lg'] || artifact?.tokens?.radius?.lg || 16)}
                          onChange={(e) => handleLiveTweak('--zw-ds-r-lg', `${e.target.value}px`)}
                        />
                        <small>{tweakValues['--zw-ds-r-lg'] || `${artifact?.tokens?.radius?.lg ?? 16}px`}</small>
                      </label>
                    </div>
                  )}

                  {tweakCategory === 'spacing' && (
                    <div className="zw-ds-bk-fields">
                      <label className="zw-ds-tweak-row">
                        <span>留白密度 (--zw-ds-density)</span>
                        <input
                          type="range"
                          min={0.75}
                          max={1.5}
                          step={0.05}
                          value={parseFloat(tweakValues['--zw-ds-density'] || artifact?.tokens?.spacing?.density || 1)}
                          onChange={(e) => handleLiveTweak('--zw-ds-density', `${e.target.value}`)}
                        />
                        <small>{tweakValues['--zw-ds-density'] || String(artifact?.tokens?.spacing?.density || 1)}x</small>
                      </label>
                      <label className="zw-ds-tweak-row">
                        <span>区块间距 (--zw-ds-section-gap)</span>
                        <input
                          type="range"
                          min={16}
                          max={96}
                          step={4}
                          value={parseFloat(tweakValues['--zw-ds-section-gap'] || artifact?.tokens?.spacing?.sectionGap || 48)}
                          onChange={(e) => handleLiveTweak('--zw-ds-section-gap', `${e.target.value}px`)}
                        />
                        <small>{tweakValues['--zw-ds-section-gap'] || `${artifact?.tokens?.spacing?.sectionGap ?? 48}px`}</small>
                      </label>
                    </div>
                  )}

                  {tweakCategory === 'motion' && (
                    <div className="zw-ds-bk-fields">
                      <label className="zw-ds-tweak-row">
                        <span>时间轴倍速 (--zw-ds-motion-scale)</span>
                        <input
                          type="range"
                          min={0.5}
                          max={2.0}
                          step={0.1}
                          value={parseFloat(tweakValues['--zw-ds-motion-scale'] || 1)}
                          onChange={(e) => handleLiveTweak('--zw-ds-motion-scale', `${e.target.value}`)}
                        />
                        <small>{tweakValues['--zw-ds-motion-scale'] || '1'}x</small>
                      </label>
                      <label className="zw-ds-tweak-row">
                        <span>常规过渡时长 (--zw-ds-duration-base)</span>
                        <input
                          type="range"
                          min={120}
                          max={720}
                          step={20}
                          value={parseFloat(tweakValues['--zw-ds-duration-base'] || artifact?.tokens?.motion?.durationBase || 280)}
                          onChange={(e) => handleLiveTweak('--zw-ds-duration-base', `${e.target.value}ms`)}
                        />
                        <small>{tweakValues['--zw-ds-duration-base'] || `${artifact?.tokens?.motion?.durationBase ?? 280}ms`}</small>
                      </label>
                    </div>
                  )}

                  {tweakCategory === 'copy' && (
                    <div className="zw-ds-bk-fields">
                      <label className="zw-ds-bk-field">
                        <span>主标题实时文案覆盖（h1）</span>
                        <input
                          type="text"
                          className="zw-ds-mini-input"
                          placeholder="输入新主标题即时预览…"
                          value={tweakCopyDrafts.h1 ?? ''}
                          onChange={(e) => handleLiveCopyTweak('h1', e.target.value)}
                        />
                      </label>
                      <small className="zw-ds-muted">
                        也可开启画布上方「点选改稿」选中任意元素后直接改文案或加入修改队列。
                      </small>
                    </div>
                  )}

                  {tweakControls.map((ctrl) => {
                    const varKey = ctrl.cssVar || (Array.isArray(ctrl.cssVars) ? ctrl.cssVars[0] : '');
                    // 去重：避免与上方 6 维内置精修控件渲染双份重复滑块
                    if (!varKey || BUILTIN_TWEAK_VARS.has(varKey) || ctrl.type === 'segmented' || ctrl.type === 'palette') return null;
                    if (ctrl.category && ctrl.category !== tweakCategory) return null;
                    const currentVal = tweakValues[varKey] ?? `${ctrl.value ?? ''}${ctrl.unit || ''}`;
                    if (ctrl.type === 'range') {
                      return (
                        <label key={ctrl.id || varKey} className="zw-ds-tweak-row">
                          <span>{ctrl.label}</span>
                          <input
                            type="range"
                            min={ctrl.min ?? 0}
                            max={ctrl.max ?? 100}
                            step={ctrl.step ?? 1}
                            value={parseFloat(currentVal) || ctrl.min || 0}
                            onChange={(e) => handleLiveTweak(varKey, `${e.target.value}${ctrl.unit === 'x' ? '' : (ctrl.unit || '')}`)}
                          />
                          <small>{currentVal}</small>
                        </label>
                      );
                    }
                    return null;
                  })}
                  <button
                    type="button"
                    className="zw-btn pri"
                    disabled={Boolean(busyText)}
                    onClick={() => handlePersistTweaks()}
                  >
                    保存当前参数
                  </button>
                </>
              )}
            </div>
          )}

          {drawerTab === 'review' && (
            <div className="zw-ds-drawer-body">
              {!reviewData ? (
                <button type="button" className="zw-btn pri" onClick={handleRunReview}>运行五维自评审</button>
              ) : (
                <>
                  <div className="zw-ds-score-box">
                    <strong>{reviewData.totalScore}</strong>
                    <span>/ 50 分 · {reviewData.grade || ''}</span>
                  </div>
                  {(reviewData.dimensions || []).map((dim) => (
                    <div key={dim.key || dim.id || dim.label} className="zw-ds-dim-row">
                      <div className="zw-ds-dim-top">
                        <span>{dim.label}</span>
                        <b>{dim.score}/10</b>
                      </div>
                      <div className="zw-ds-dim-bar">
                        <span style={{ width: `${Math.max(0, Math.min(100, (Number(dim.score) || 0) * 10))}%` }} />
                      </div>
                    </div>
                  ))}
                  {reviewIssues.length > 0 && (
                    <button type="button" className="zw-btn pri" onClick={handleAutoFixReview}>
                      一键应用全部优化
                    </button>
                  )}
                </>
              )}
            </div>
          )}

          {drawerTab === 'handoff' && (
            <div className="zw-ds-drawer-body">
              {HANDOFF_FORMATS.map((fmt) => (
                <button
                  key={fmt.id}
                  type="button"
                  className="zw-ds-export-item"
                  disabled={Boolean(busyText)}
                  onClick={() => handleExport(fmt.id)}
                >
                  <ZwIcon name={fmt.icon} size={15} />
                  <span>
                    <b>{fmt.label}</b>
                    <small>{fmt.desc}</small>
                  </span>
                </button>
              ))}
              {lastExport?.outputPath && (
                <div className="zw-ds-export-done">
                  <small>已导出：{lastExport.fileName}</small>
                  <button
                    type="button"
                    className="zw-btn sm ghost"
                    onClick={() => resolveDesignApi()?.showInFolder?.(lastExport.outputPath)}
                  >
                    打开所在目录
                  </button>
                </div>
              )}
            </div>
          )}
        </aside>
      )}

      {/* 3 页签导入 DESIGN.md 弹板 */}
      {showImportModal && (
        <div className="zw-ds-modal-backdrop" onClick={() => setShowImportModal(false)}>
          <div className="zw-ds-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="导入 DESIGN.md 品牌规范">
            <div className="zw-ds-modal-head">
              <div>
                <h3>导入 DESIGN.md 品牌规范</h3>
                <p>智能兼容 awesome-design-md、Stitch、Tailwind CSS 变量与 Markdown 表格格式</p>
              </div>
              <button type="button" className="zw-ds-icon-btn" onClick={() => setShowImportModal(false)} aria-label="关闭导入弹板">
                <ZwIcon name="x" size={16} />
              </button>
            </div>

            <div className="zw-ds-modal-tabs">
              <button
                type="button"
                className={`zw-ds-modal-tab${importTab === 'paste' ? ' is-on' : ''}`}
                onClick={() => setImportTab('paste')}
              >
                <ZwIcon name="file-text" size={13} />
                <span>粘贴文本</span>
              </button>
              <button
                type="button"
                className={`zw-ds-modal-tab${importTab === 'file' ? ' is-on' : ''}`}
                onClick={() => setImportTab('file')}
              >
                <ZwIcon name="upload" size={13} />
                <span>选择 / 拖入文件</span>
              </button>
              <button
                type="button"
                className={`zw-ds-modal-tab${importTab === 'url' ? ' is-on' : ''}`}
                onClick={() => setImportTab('url')}
              >
                <ZwIcon name="link" size={13} />
                <span>从网址拉取</span>
              </button>
            </div>

            <div className="zw-ds-modal-body">
              <div className="zw-ds-field">
                <label htmlFor="zw-ds-import-name">规范名称（可选，留空自动识别）</label>
                <input
                  id="zw-ds-import-name"
                  type="text"
                  className="zw-input"
                  placeholder="例如：我的品牌设计规范"
                  value={importName}
                  onChange={(e) => setImportName(e.target.value)}
                />
              </div>

              {importTab === 'paste' && (
                <div className="zw-ds-field">
                  <label htmlFor="zw-ds-import-text">粘贴 DESIGN.md 内容</label>
                  <textarea
                    id="zw-ds-import-text"
                    className="zw-ds-textarea"
                    placeholder="直接粘贴任意格式的 DESIGN.md、CSS 变量、Markdown 表格或设计规范条款..."
                    value={importText}
                    onChange={(e) => setImportText(e.target.value)}
                  />
                </div>
              )}

              {importTab === 'file' && (
                <div
                  className={`zw-ds-dropzone${isDraggingMd ? ' is-drag' : ''}`}
                  onClick={handlePickMarkdownFile}
                  onDragOver={(e) => { e.preventDefault(); setIsDraggingMd(true); }}
                  onDragLeave={() => setIsDraggingMd(false)}
                  onDrop={handleDropFile}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handlePickMarkdownFile(); }}
                >
                  <ZwIcon name="file-up" size={26} />
                  <b>{importFileName ? `已载入：${importFileName}` : '点击选择或拖入 .md / .markdown / .txt / .json 文件'}</b>
                  <small>最大支持 2MB，载入后将即时预览提取的色板与字体</small>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".md,.markdown,.txt,.json"
                    style={{ display: 'none' }}
                    onChange={handleBrowserFileChange}
                  />
                </div>
              )}

              {importTab === 'url' && (
                <div className="zw-ds-field">
                  <label htmlFor="zw-ds-import-url">DESIGN.md 在线网址（仅限安全公网 HTTPS/HTTP）</label>
                  <input
                    id="zw-ds-import-url"
                    type="url"
                    className="zw-input"
                    placeholder="https://raw.githubusercontent.com/.../DESIGN.md"
                    value={importUrl}
                    onChange={(e) => setImportUrl(e.target.value)}
                  />
                </div>
              )}

              {parsedImportPreview && (parsedImportPreview.colors.length > 0 || parsedImportPreview.fontHint || parsedImportPreview.radiusHint) && (
                <div className="zw-ds-preview-box">
                  <div className="zw-ds-preview-head">
                    <span>即时解析预览{parsedImportPreview.name ? ` · ${parsedImportPreview.name}` : ''}</span>
                    <span>{parsedImportPreview.colors.length} 个色值</span>
                  </div>
                  {parsedImportPreview.colors.length > 0 && (
                    <div className="zw-ds-preview-swatches">
                      {parsedImportPreview.colors.map((hex) => (
                        <span key={hex} className="zw-ds-preview-chip">
                          <i style={{ background: hex }} />
                          {hex}
                        </span>
                      ))}
                    </div>
                  )}
                  {(parsedImportPreview.fontHint || parsedImportPreview.radiusHint) && (
                    <div className="zw-ds-preview-meta">
                      {parsedImportPreview.fontHint ? `字体：${parsedImportPreview.fontHint}` : ''}
                      {parsedImportPreview.fontHint && parsedImportPreview.radiusHint ? ' · ' : ''}
                      {parsedImportPreview.radiusHint ? `圆角：${parsedImportPreview.radiusHint}` : ''}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="zw-ds-modal-foot">
              <button type="button" className="zw-btn ghost" onClick={() => setShowImportModal(false)}>取消</button>
              <button
                type="button"
                className="zw-btn pri"
                disabled={importBusy || (importTab === 'url' ? !importUrl.trim() : !importText.trim())}
                onClick={handleConfirmImport}
              >
                {importBusy ? '正在解析应用…' : '应用到当前工作区'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 查看 / 复制当前 DESIGN.md 弹板 */}
      {showViewMdModal && (
        <div className="zw-ds-modal-backdrop" onClick={() => setShowViewMdModal(false)}>
          <div className="zw-ds-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="查看当前 DESIGN.md">
            <div className="zw-ds-modal-head">
              <div>
                <h3>{viewingMdTitle || 'DESIGN.md'}</h3>
                <p>可直接复制到其他设计或研发工具中保持品牌一致</p>
              </div>
              <button type="button" className="zw-ds-icon-btn" onClick={() => setShowViewMdModal(false)} aria-label="关闭查看弹板">
                <ZwIcon name="x" size={16} />
              </button>
            </div>
            <div className="zw-ds-modal-body">
              <pre className="zw-ds-md-viewer">{viewingMdText}</pre>
            </div>
            <div className="zw-ds-modal-foot">
              <button type="button" className="zw-btn ghost" onClick={() => setShowViewMdModal(false)}>关闭</button>
              <button type="button" className="zw-btn pri" onClick={handleCopyMarkdown}>
                <ZwIcon name="copy" size={13} />
                <span>复制全文</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
