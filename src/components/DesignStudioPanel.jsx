import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { ZwIcon } from './Icons.jsx';

const VIEWPORTS = [
  { id: 'desktop', label: '桌面', width: 1200, height: 760, ratioLabel: '16:10' },
  { id: 'mobile', label: '手机', width: 390, height: 693, ratioLabel: '9:16' },
  { id: 'square', label: '主图', width: 600, height: 600, ratioLabel: '1:1' },
  { id: 'deck', label: '演示', width: 960, height: 540, ratioLabel: '16:9' },
];

const HANDOFF_FORMATS = [
  { id: 'pptx', label: '可编辑 PPTX', desc: '标准 OpenXML 原生文本框与排版', icon: 'columns-3' },
  { id: 'html', label: '单文件 HTML', desc: '完全内联，离线双击可打开', icon: 'file-text' },
  { id: 'pdf-pack', label: 'PDF 规范手册', desc: '打印级设计系统与色板文档', icon: 'book-open' },
  { id: 'react-tailwind', label: 'React + Tailwind', desc: '组件与 Token 源码 ZIP', icon: 'code-xml' },
  { id: 'vue3', label: 'Vue 3 源码包', desc: 'SFC 与 CSS 变量 ZIP', icon: 'layers' },
  { id: 'mcp-handoff', label: 'MCP Payload', desc: '供 Coding Agent 直接读取落地', icon: 'plug' },
];

const QUICK_PROMPTS = [
  {
    id: 'tea-landing',
    label: '东方茶饮新品落地页',
    templateId: 'landing',
    systemHint: 'oriental',
    prompt: '帮我设计一个东方茶器与冷萃茶新品营销落地页，气质清透克制，留白舒展',
  },
  {
    id: 'brand-deck',
    label: '6 页品牌路演 PPT',
    templateId: 'deck',
    systemHint: 'fintech',
    prompt: '帮我生成一份 6 页企业品牌融资路演 Web Deck，结构理性清晰，可直接导出 PPTX',
  },
  {
    id: 'ad-dashboard',
    label: '投放复盘数据看板',
    templateId: 'dashboard',
    systemHint: 'saas',
    prompt: '做一个 SaaS 投放复盘实时数据看板，包含核心 ROI、转化漏斗和渠道明细',
  },
  {
    id: 'promo-matrix',
    label: '大促多尺寸视觉矩阵',
    templateId: 'matrix',
    systemHint: 'ecommerce',
    prompt: '做一套电商大促多尺寸视觉矩阵，同屏联排 1:1 主图、9:16 竖屏和 16:9 横幅',
  },
];

const FOLLOWUP_CHIPS = [
  '把主标题改得更有品牌质感',
  '圆角更柔和，留白加大',
  '帮我做五维设计自评审',
  '导出可编辑 PPTX',
];

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function resolveDesignApi() {
  const api = typeof window !== 'undefined' ? window.zaowuAPI : null;
  if (!api) return null;
  return {
    listSystems: api.designListSystems,
    extractTokens: api.designExtractTokens,
    listArtifacts: api.designListArtifacts,
    createArtifact: api.designCreateArtifact,
    getArtifact: api.designGetArtifact,
    patchElement: api.designPatchElement,
    applyTweaks: api.designApplyTweaks,
    selfReview: api.designSelfReview,
    exportHandoff: api.designExportHandoff,
    pickDir: api.pickDir,
    showInFolder: api.showInFolder,
  };
}

function inferTemplateFromPrompt(text) {
  const s = String(text || '').toLowerCase();
  if (/ppt|deck|路演|演示|幻灯片|汇报|slide/.test(s)) return 'deck';
  if (/看板|仪表盘|报表|dashboard|数据|roi|统计/.test(s)) return 'dashboard';
  if (/矩阵|海报|主图|banner|社媒|多尺寸|电商图|matrix/.test(s)) return 'matrix';
  if (/原型|app|后台|页面交互|prototype|产品界面/.test(s)) return 'prototype';
  return 'landing';
}

function inferTitleFromPrompt(text, templateId) {
  const raw = String(text || '').trim()
    .replace(/^(请|帮我|给我|我要|想|麻烦|生成|设计|做|制作|创建)(一个|一份|一套|个|张|款)?/g, '')
    .split(/[，。,.;；\n]/)[0]
    .trim();
  if (raw && raw.length >= 2 && raw.length <= 24) return raw;
  const fallbacks = {
    landing: '品牌营销落地页',
    deck: '品牌路演演示稿',
    dashboard: '实时数据复盘看板',
    matrix: '多尺寸视觉矩阵',
    prototype: '交互产品原型',
  };
  return fallbacks[templateId] || '活交互设计稿';
}

function matchSystemByHint(systems, hint, text) {
  if (!Array.isArray(systems) || systems.length === 0) return null;
  const query = `${hint || ''} ${text || ''}`.toLowerCase();
  const findBy = (re) => systems.find((s) => re.test(`${s.id} ${s.name} ${s.industry || ''} ${s.description || ''}`.toLowerCase()));
  if (/茶|东方|瓷|国风|文旅|oriental/.test(query)) return findBy(/茶|东方|瓷|oriental|tea/);
  if (/金融|投研|银行|理性|fintech/.test(query)) return findBy(/金融|fintech|finance/);
  if (/极客|工业|硬件|数码|消费电子|tech/.test(query)) return findBy(/工业|极客|硬件|电子/);
  if (/saas|中台|数据|b2b|企业服务/.test(query)) return findBy(/saas|中台|b2b|企业/);
  if (/大促|电商|转化|promo|ecommerce/.test(query)) return findBy(/大促|电商|转化/);
  if (/新消费|编辑|极简|生活方式/.test(query)) return findBy(/新消费|编辑|极简/);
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
    vars['--radius-md'] = '18px';
    vars['--radius-lg'] = '24px';
    notes.push('圆角已调柔和');
  } else if (/圆角.*(小|方|硬朗|直角|锐利)/.test(s)) {
    vars['--radius-md'] = '4px';
    vars['--radius-lg'] = '8px';
    notes.push('圆角已收紧偏硬朗');
  }
  if (/留白.*(大|宽|松|舒展|呼吸)/.test(s) || /更透气|更宽松/.test(s)) {
    vars['--space-unit'] = '1.25';
    notes.push('留白密度已加大');
  } else if (/紧凑|密度高|信息更多/.test(s)) {
    vars['--space-unit'] = '0.88';
    notes.push('版面已调为紧凑高密度');
  }
  if (/字.*(大|醒目)/.test(s)) {
    const prev = parseFloat(currentVars['--font-scale'] || '1') || 1;
    vars['--font-scale'] = String(Math.min(1.28, Number((prev + 0.08).toFixed(2))));
    notes.push('字号比例已放大');
  } else if (/字.*(小|精致|细腻)/.test(s)) {
    const prev = parseFloat(currentVars['--font-scale'] || '1') || 1;
    vars['--font-scale'] = String(Math.max(0.86, Number((prev - 0.08).toFixed(2))));
    notes.push('字号比例已调精致');
  }
  return { vars, notes };
}

function extractQuotedText(text) {
  const m = String(text || '').match(/[「“"']([^」”"']{1,60})[」”"']/);
  return m ? m[1].trim() : '';
}

function injectIframeBridge(rawHtml, pinEnabled) {
  const html = String(rawHtml || '');
  if (!html) return '';
  if (html.includes('data-zw-bridge="1"')) return html;
  const bridge = `<script data-zw-bridge="1">(function(){
    var pinOn = ${pinEnabled ? 'true' : 'false'};
    var hl = null;
    function ensureHl(){
      if(hl) return hl;
      hl = document.createElement('div');
      hl.id = '__zw_pin_hl';
      hl.style.cssText = 'position:fixed;pointer-events:none;z-index:99999;border:2px solid currentColor;border-radius:6px;opacity:0.7;transition:all 80ms ease;display:none;';
      document.body.appendChild(hl);
      return hl;
    }
    function buildSelector(el){
      if(!el || el === document.body) return 'body';
      var zwId = el.getAttribute && el.getAttribute('data-zw-id');
      if(zwId) return '[data-zw-id="' + zwId + '"]';
      if(el.id) return '#' + el.id;
      var cls = (typeof el.className === 'string' ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0,2) : []);
      return el.tagName.toLowerCase() + (cls.length ? '.' + cls.join('.') : '');
    }
    window.addEventListener('message', function(ev){
      var d = ev && ev.data;
      if(!d || typeof d !== 'object') return;
      if(d.type === 'zw-pin-mode' || d.type === 'zw-design:set-pin-mode'){
        pinOn = !!d.enabled;
        if(!pinOn && hl) hl.style.display = 'none';
      } else if((d.type === 'zw-apply-tweaks' || d.type === 'zw-design:apply-tweaks') && d.vars){
        Object.keys(d.vars).forEach(function(k){
          document.documentElement.style.setProperty(k, String(d.vars[k]));
        });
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

/**
 * ZaoWu Design Studio（Lovart / OpenDesign 风格 AI 对话设计工作室）。
 * 严格遵循全仓零硬编码色值、零 Emoji 与 React Hooks 顶层调用约束。
 */
export default function DesignStudioPanel({
  active = true,
  initialArtifactId = '',
  initialDesignSystemId = '',
  onSelectDesignSystem,
  onArtifactChange,
  onToast,
  onClose,
  className = '',
}) {
  const iframeRef = useRef(null);
  const stageRef = useRef(null);
  const chatEndRef = useRef(null);
  const composerRef = useRef(null);

  const [systems, setSystems] = useState([]);
  const [artifacts, setArtifacts] = useState([]);
  const [selectedSystemId, setSelectedSystemId] = useState(initialDesignSystemId || '');
  const [selectedArtifactId, setSelectedArtifactId] = useState(initialArtifactId || '');
  const [artifact, setArtifact] = useState(null);

  const [loading, setLoading] = useState(false);
  const [busyText, setBusyText] = useState('');
  const [bridgeMissing, setBridgeMissing] = useState(false);

  // 对话流与输入框（ChatCanvas 核心体验）
  const [messages, setMessages] = useState([
    {
      id: 'welcome',
      role: 'assistant',
      text: '直接用一句话描述你想做的设计，我会立即在右侧生成可交互活稿。生成后打开「点选修改」，点击画布任意位置就能定点微调。',
      kind: 'welcome',
    },
  ]);
  const [chatInput, setChatInput] = useState('');
  const [pickedElement, setPickedElement] = useState(null);

  // 画布控制
  const [viewportId, setViewportId] = useState('desktop');
  const [zoomMode, setZoomMode] = useState('fit');
  const [stageSize, setStageSize] = useState({ width: 900, height: 640 });
  const [pinMode, setPinMode] = useState(false);

  // 按需滑出的右侧辅助抽屉（默认关闭，保持画布+对话极简专注）
  const [drawerTab, setDrawerTab] = useState(''); // '' | 'tweaks' | 'review' | 'handoff'
  const [tweakValues, setTweakValues] = useState({});
  const [reviewData, setReviewData] = useState(null);
  const [lastExport, setLastExport] = useState(null);
  const [showExtractModal, setShowExtractModal] = useState(false);
  const [extractInput, setExtractInput] = useState('');

  const notify = useCallback((text, isError = false) => {
    onToast?.(text, isError ? 'err' : 'ok');
  }, [onToast]);

  const appendMsg = useCallback((msg) => {
    setMessages((prev) => [...prev, { id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, ...msg }]);
  }, []);

  const loadWorkspace = useCallback(async () => {
    const api = resolveDesignApi();
    if (!api || typeof api.listSystems !== 'function') {
      setBridgeMissing(true);
      return;
    }
    setBridgeMissing(false);
    setLoading(true);
    try {
      const [sysRes, artRes] = await Promise.all([
        api.listSystems(),
        typeof api.listArtifacts === 'function' ? api.listArtifacts() : Promise.resolve({ artifacts: [] }),
      ]);
      const sysList = Array.isArray(sysRes?.systems) ? sysRes.systems : (Array.isArray(sysRes) ? sysRes : []);
      const artList = Array.isArray(artRes?.artifacts) ? artRes.artifacts : (Array.isArray(artRes) ? artRes : []);
      setSystems(sysList);
      setArtifacts(artList);
      setSelectedSystemId((prev) => prev || initialDesignSystemId || sysList[0]?.id || '');
      const nextArtId = selectedArtifactId || initialArtifactId || artList[0]?.id || '';
      if (nextArtId && typeof api.getArtifact === 'function') {
        const res = await api.getArtifact({ artifactId: nextArtId });
        const loaded = res?.artifact || (res?.html ? res : null);
        if (loaded) {
          setSelectedArtifactId(loaded.id);
          setArtifact(loaded);
          setTweakValues(loaded.tweaks?.currentVars || {});
          setReviewData(loaded.latestReview || null);
        }
      }
    } catch (err) {
      notify(String(err?.message || err || '读取设计工作室失败'), true);
    } finally {
      setLoading(false);
    }
  }, [initialDesignSystemId, initialArtifactId, selectedArtifactId, notify]);

  useEffect(() => {
    if (active) loadWorkspace();
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    chatEndRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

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

  // 监听 iframe 内部元素拾取消息（兼容原生 data-zw-bridge 与回退桥）及 Esc 退出消息
  useEffect(() => {
    const onMessage = (ev) => {
      const d = ev?.data;
      if (!d || typeof d !== 'object') return;
      if (d.type === 'zw-design:escape') {
        onClose?.();
        return;
      }
      if (d.type === 'zw-element-picked' || d.type === 'zw-design:element-picked') {
        setPickedElement({
          dataZwId: d.dataZwId || '',
          selector: d.selector || '',
          tag: d.tag || d.tagName || '',
          textPreview: d.textPreview || '',
          xPct: d.xPct ?? (d.rect?.xPct ?? 50),
          yPct: d.yPct ?? (d.rect?.yPct ?? 50),
        });
        setPinMode(false);
        composerRef.current?.focus?.();
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [onClose]);

  // 同步 Pin 模式到 iframe（同时发两套协议名兼容）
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

  const iframeScale = useMemo(() => {
    if (zoomMode !== 'fit') return Number(zoomMode) || 1;
    const availW = Math.max(240, stageSize.width - 48);
    const availH = Math.max(240, stageSize.height - 48);
    return Math.max(0.28, Math.min(1, availW / currentViewport.width, availH / currentViewport.height));
  }, [zoomMode, stageSize, currentViewport]);

  // 桌面端走独立只读协议 zaowu-design://artifact/<id>，拥有独立严格沙盒 CSP（connect-src 'none'），
  // 既不降级主窗口 CSP，又让全部 5 类活交互脚本、Pin 点选、Tweaks 与 iframe 内 Esc 退出 100% 正常工作。
  const hasDesktopDesignBridge = Boolean(resolveDesignApi()?.createArtifact);
  const previewSrc = useMemo(() => {
    if (!hasDesktopDesignBridge || !artifact?.id) return '';
    return `zaowu-design://artifact/${encodeURIComponent(artifact.id)}?v=${encodeURIComponent(String(artifact.version || 1))}&t=${encodeURIComponent(String(artifact.updatedAt || ''))}`;
  }, [hasDesktopDesignBridge, artifact?.id, artifact?.version, artifact?.updatedAt]);
  const fallbackSrcDoc = useMemo(() => {
    if (hasDesktopDesignBridge || !artifact?.html) return '';
    return injectIframeBridge(artifact.html, false);
  }, [hasDesktopDesignBridge, artifact?.html]);

  const tweakControls = useMemo(() => {
    const list = artifact?.tweaks?.controls;
    return Array.isArray(list) ? list : [];
  }, [artifact]);

  const currentSystem = useMemo(
    () => systems.find((s) => s.id === (artifact?.designSystemId || selectedSystemId)) || systems[0] || null,
    [systems, artifact?.designSystemId, selectedSystemId],
  );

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
        setSelectedSystemId(loaded.designSystemId || selectedSystemId);
        setTweakValues(loaded.tweaks?.currentVars || {});
        setReviewData(loaded.latestReview || null);
        setPickedElement(null);
        onArtifactChange?.(loaded);
      }
    } catch (err) {
      notify(String(err?.message || err), true);
    } finally {
      setBusyText('');
    }
  }, [selectedSystemId, onArtifactChange, notify]);

  const createDesignFromPrompt = useCallback(async ({ prompt, templateId = '', systemHint = '', title = '' }) => {
    const api = resolveDesignApi();
    if (!api?.createArtifact) {
      appendMsg({ role: 'assistant', text: '当前预览环境尚未连接桌面设计服务，请在造物桌面端内使用。', kind: 'error' });
      return null;
    }
    const resolvedTpl = templateId || inferTemplateFromPrompt(prompt);
    const matchedSys = matchSystemByHint(systems, systemHint, prompt);
    const sysId = matchedSys?.id || selectedSystemId || systems[0]?.id || '';
    const resolvedTitle = title || inferTitleFromPrompt(prompt, resolvedTpl);

    setBusyText('正在生成活交互设计稿…');
    try {
      const res = await api.createArtifact({
        title: resolvedTitle,
        templateId: resolvedTpl,
        designSystemId: sysId,
        brief: prompt,
      });
      const created = res?.artifact || (res?.html ? res : null);
      if (!created) {
        throw new Error(res?.error || '生成失败，请重试');
      }
      setArtifact(created);
      setSelectedArtifactId(created.id);
      if (created.designSystemId) setSelectedSystemId(created.designSystemId);
      setTweakValues(created.tweaks?.currentVars || {});
      setReviewData(created.latestReview || null);
      setArtifacts((prev) => [created, ...prev.filter((a) => a.id !== created.id)]);
      if (resolvedTpl === 'deck') setViewportId('deck');
      else if (resolvedTpl === 'matrix') setViewportId('square');
      else setViewportId('desktop');
      onArtifactChange?.(created);
      appendMsg({
        role: 'assistant',
        kind: 'created',
        text: `已按「${created.designSystemName || '当前风格'}」生成第 1 版「${created.title}」（${created.latestReview?.totalScore ?? '--'}/50 分）。点顶部「点选修改」可直接指着画布改细节，或继续告诉我怎么调。`,
      });
      return created;
    } catch (err) {
      const msg = String(err?.message || err || '创建失败');
      appendMsg({ role: 'assistant', kind: 'error', text: msg });
      notify(msg, true);
      return null;
    } finally {
      setBusyText('');
    }
  }, [systems, selectedSystemId, appendMsg, onArtifactChange, notify]);

  const handleRunReview = useCallback(async () => {
    const api = resolveDesignApi();
    if (!api?.selfReview || !artifact?.id) return;
    setBusyText('正在执行五维设计自评审…');
    setDrawerTab('review');
    try {
      const res = await api.selfReview({ artifactId: artifact.id, autoFix: false });
      if (res?.review) {
        setReviewData(res.review);
        appendMsg({
          role: 'assistant',
          kind: 'review',
          text: `五维评审完成：总分 ${res.review.totalScore}/50。${res.review.fixList?.length ? `发现 ${res.review.fixList.length} 条可优化项，已在右侧「评审」面板中展开，支持一键自动修复。` : '各项指标已达标，可以直接导出交付。'}`,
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
      const updated = res?.artifact;
      if (updated) {
        setArtifact(updated);
        setReviewData(res.review || updated.latestReview || null);
        appendMsg({
          role: 'assistant',
          kind: 'patched',
          text: `已自动修复并通过复审，当前得分 ${(res.review || updated.latestReview)?.totalScore ?? '--'}/50。`,
        });
      }
    } catch (err) {
      notify(String(err?.message || err), true);
    } finally {
      setBusyText('');
    }
  }, [artifact?.id, appendMsg, notify]);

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
          text: `已导出 ${res.fileName || format}（${formatBytes(res.size)}），点击右侧面板可直接打开所在目录。`,
        });
        notify(`已导出 ${res.fileName || format}`);
      } else {
        throw new Error(res?.error || '导出失败');
      }
    } catch (err) {
      notify(String(err?.message || err), true);
    } finally {
      setBusyText('');
    }
  }, [artifact?.id, appendMsg, notify]);

  const handleLiveTweak = useCallback((varName, value) => {
    setTweakValues((prev) => {
      const next = { ...prev, [varName]: value };
      try {
        iframeRef.current?.contentWindow?.postMessage({ type: 'zw-apply-tweaks', vars: next }, '*');
        iframeRef.current?.contentWindow?.postMessage({ type: 'zw-design:apply-tweaks', vars: next }, '*');
      } catch {}
      return next;
    });
  }, []);

  const handlePersistTweaks = useCallback(async (overrideVars = null) => {
    const api = resolveDesignApi();
    if (!api?.applyTweaks || !artifact?.id) return null;
    const vars = overrideVars || tweakValues;
    setBusyText('正在保存视觉参数…');
    try {
      const res = await api.applyTweaks({ artifactId: artifact.id, vars });
      const updated = res?.artifact || (res?.html ? res : null);
      if (updated) {
        setArtifact(updated);
        setTweakValues(updated.tweaks?.currentVars || vars);
        setReviewData(updated.latestReview || null);
      }
      return updated;
    } catch (err) {
      notify(String(err?.message || err), true);
      return null;
    } finally {
      setBusyText('');
    }
  }, [artifact?.id, tweakValues, notify]);

  // 核心 AI 对话自然交互入口（Lovart ChatCanvas 体验）
  const handleSendChat = useCallback(async (rawText = null) => {
    const text = String(rawText !== null ? rawText : chatInput).trim();
    if (!text || busyText) return;
    setChatInput('');
    appendMsg({
      role: 'user',
      text,
      pinLabel: pickedElement ? (pickedElement.textPreview || pickedElement.selector) : '',
    });

    // 1. 尚无产物：直接用自然语言创建活交互设计稿
    if (!artifact?.id) {
      await createDesignFromPrompt({ prompt: text });
      return;
    }

    // 2. 命中评审指令
    if (/评审|打分|自检|审查|质量检查/.test(text) && !pickedElement) {
      await handleRunReview();
      return;
    }

    // 3. 命中导出指令
    const expFmt = buildExportFormatFromPrompt(text);
    if (expFmt && /导出|下载|保存|生成.*(pptx|ppt|html|react|vue|pdf|代码)/.test(text.toLowerCase()) && !pickedElement) {
      await handleExport(expFmt);
      return;
    }

    // 4. 明确要求新建另一份设计稿
    if (/^新建|^重新做一份|^再做一(份|套|个)/.test(text) && !pickedElement) {
      await createDesignFromPrompt({ prompt: text });
      return;
    }

    // 5. 若命中了风格预设切换意图
    const matchedSys = matchSystemByHint(systems, '', text);
    if (matchedSys && matchedSys.id !== artifact.designSystemId && /换(成|为)?|改(成|为)?|风格|色板|主题|配色/.test(text) && !pickedElement) {
      const api = resolveDesignApi();
      if (api?.createArtifact) {
        setBusyText(`正在切换到「${matchedSys.name}」…`);
        try {
          const res = await api.createArtifact({
            title: artifact.title,
            templateId: artifact.templateId,
            designSystemId: matchedSys.id,
            brief: `${artifact.brief || ''} ${text}`.trim(),
          });
          const nextArt = res?.artifact || (res?.html ? res : null);
          if (nextArt) {
            setArtifact(nextArt);
            setSelectedArtifactId(nextArt.id);
            setSelectedSystemId(matchedSys.id);
            setTweakValues(nextArt.tweaks?.currentVars || {});
            setReviewData(nextArt.latestReview || null);
            setArtifacts((prev) => [nextArt, ...prev.filter((a) => a.id !== nextArt.id)]);
            onSelectDesignSystem?.(matchedSys);
            appendMsg({
              role: 'assistant',
              kind: 'patched',
              text: `已将整稿切换为「${matchedSys.name}」设计系统并生成新版预览。`,
            });
            return;
          }
        } catch (err) {
          notify(String(err?.message || err), true);
        } finally {
          setBusyText('');
        }
      }
    }

    // 6. 零 Token 样式微调意图（圆角/留白/字号）
    const tweakPatch = buildTweakPatchFromPrompt(text, tweakValues);
    if (Object.keys(tweakPatch.vars).length > 0 && !pickedElement) {
      const merged = { ...tweakValues, ...tweakPatch.vars };
      setTweakValues(merged);
      try {
        iframeRef.current?.contentWindow?.postMessage({ type: 'zw-apply-tweaks', vars: merged }, '*');
      } catch {}
      await handlePersistTweaks(merged);
      appendMsg({
        role: 'assistant',
        kind: 'patched',
        text: `已为你即时生效并保存：${tweakPatch.notes.join('、')}。你也可以点右上角「调优」拖动滑块微调。`,
      });
      return;
    }

    // 7. 元素级定点 Surgical Patch（无论是否挂了 Pin）
    const api = resolveDesignApi();
    if (!api?.patchElement) return;
    setBusyText('正在按你的指令精准修改…');
    try {
      const quoted = extractQuotedText(text);
      const res = await api.patchElement({
        artifactId: artifact.id,
        dataZwId: pickedElement?.dataZwId || '',
        selector: pickedElement?.selector || '',
        instruction: text,
        textPatch: quoted || '',
        pin: pickedElement || undefined,
      });
      const updated = res?.artifact || (res?.html ? res : null);
      if (updated) {
        setArtifact(updated);
        setReviewData(updated.latestReview || null);
        setPickedElement(null);
        appendMsg({
          role: 'assistant',
          kind: 'patched',
          text: `已完成第 ${updated.version || 2} 版定点修改（${res?.patch?.preservedPct ?? 98}% 页面结构原样保留）。还要改哪里直接说。`,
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
    artifact,
    pickedElement,
    systems,
    tweakValues,
    appendMsg,
    createDesignFromPrompt,
    handleRunReview,
    handleExport,
    handlePersistTweaks,
    onSelectDesignSystem,
    notify,
  ]);

  const handleExtractTokens = useCallback(async () => {
    const api = resolveDesignApi();
    if (!api?.extractTokens) return;
    const raw = extractInput.trim();
    if (!raw) return;
    setBusyText('正在提取品牌规范…');
    try {
      const mode = /^https?:\/\//i.test(raw) ? 'url' : 'directory';
      const res = await api.extractTokens({ mode, target: raw, url: raw, dir: raw });
      if (res?.ok === false) throw new Error(res.error || '提取失败');
      setShowExtractModal(false);
      setExtractInput('');
      appendMsg({
        role: 'assistant',
        kind: 'created',
        text: `已从「${raw}」提取品牌设计令牌（${res?.evidenceCount ?? res?.evidence?.length ?? 0} 条证据，合规分 ${res?.complianceScore ?? '--'}）。`,
      });
      await loadWorkspace();
    } catch (err) {
      notify(String(err?.message || err), true);
    } finally {
      setBusyText('');
    }
  }, [extractInput, appendMsg, loadWorkspace, notify]);

  const handlePickExtractDir = useCallback(async () => {
    const api = resolveDesignApi();
    if (!api?.pickDir) return;
    try {
      const picked = await api.pickDir('选择要提取 DESIGN.md 的前端项目目录');
      if (picked && typeof picked === 'string') setExtractInput(picked);
    } catch {}
  }, []);

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendChat();
    }
  };

  return (
    <div className={`zw-ds-ide${drawerTab ? ' has-drawer' : ''}${className ? ` ${className}` : ''}`} data-testid="design-studio-panel">
      {/* 左侧：AI 设计对话流（Lovart / OpenDesign ChatCanvas） */}
      <aside className="zw-ds-chat">
        <div className="zw-ds-chat-head">
          <div className="zw-ds-sys-row">
            <ZwIcon name="palette" size={14} />
            <select
              className="zw-ds-sys-select"
              value={selectedSystemId}
              aria-label="品牌设计风格"
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedSystemId(nextId);
                const found = systems.find((s) => s.id === nextId);
                if (found) onSelectDesignSystem?.(found);
              }}
            >
              {systems.map((sys) => (
                <option key={sys.id} value={sys.id}>{sys.name}</option>
              ))}
              {systems.length === 0 && <option value="">默认风格</option>}
            </select>
            <button
              type="button"
              className="zw-ds-mini-btn"
              title="从本地代码库或网页提取 DESIGN.md"
              onClick={() => setShowExtractModal((v) => !v)}
            >
              <ZwIcon name="folder-open" size={13} />
              <span>提取规范</span>
            </button>
          </div>
          {currentSystem?.swatches?.length > 0 && (
            <div className="zw-ds-swatches" aria-hidden="true">
              {currentSystem.swatches.slice(0, 5).map((sw, idx) => (
                <span key={`${currentSystem.id}-${idx}`} className="zw-ds-swatch" style={{ background: sw }} />
              ))}
              <small>{currentSystem.industry || currentSystem.description || ''}</small>
            </div>
          )}
        </div>

        {showExtractModal && (
          <div className="zw-ds-extract-card">
            <div className="zw-ds-extract-title">
              <b>从项目或网页提取设计规范</b>
              <button type="button" className="zw-ds-icon-btn" onClick={() => setShowExtractModal(false)} aria-label="收起">
                <ZwIcon name="x" size={13} />
              </button>
            </div>
            <div className="zw-ds-extract-row">
              <input
                type="text"
                className="zw-input"
                placeholder="输入本地目录路径或 https:// 网址"
                value={extractInput}
                onChange={(e) => setExtractInput(e.target.value)}
              />
              <button type="button" className="zw-btn sm ghost" onClick={handlePickExtractDir}>选择目录</button>
            </div>
            <button
              type="button"
              className="zw-btn sm pri"
              disabled={!extractInput.trim() || Boolean(busyText)}
              onClick={handleExtractTokens}
            >
              提取令牌证据
            </button>
          </div>
        )}

        <div className="zw-ds-chat-list">
          {messages.map((m) => (
            <div key={m.id} className={`zw-ds-msg is-${m.role}${m.kind === 'error' ? ' is-error' : ''}`}>
              {m.pinLabel && (
                <div className="zw-ds-msg-pin">
                  <ZwIcon name="mouse-pointer-click" size={11} />
                  <span>{m.pinLabel}</span>
                </div>
              )}
              <div className="zw-ds-msg-body">{m.text}</div>
              {m.kind === 'review' && reviewData?.fixList?.length > 0 && (
                <button type="button" className="zw-btn sm pri" onClick={handleAutoFixReview}>
                  一键自动修复
                </button>
              )}
            </div>
          ))}

          {!artifact && !loading && (
            <div className="zw-ds-quick-list">
              {QUICK_PROMPTS.map((qp) => (
                <button
                  key={qp.id}
                  type="button"
                  className="zw-ds-quick-item"
                  onClick={() => {
                    appendMsg({ role: 'user', text: qp.prompt });
                    createDesignFromPrompt(qp);
                  }}
                >
                  <b>{qp.label}</b>
                  <ZwIcon name="arrow-right" size={13} />
                </button>
              ))}
            </div>
          )}

          {artifact && !busyText && (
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

          {busyText && (
            <div className="zw-ds-msg is-assistant is-busy">
              <ZwIcon name="loader" size={13} />
              <span>{busyText}</span>
            </div>
          )}
          <div ref={chatEndRef} />
        </div>

        <div className="zw-ds-composer">
          {pickedElement && (
            <div className="zw-ds-pin-pill">
              <ZwIcon name="mouse-pointer-click" size={12} />
              <span>已选中：{pickedElement.textPreview || pickedElement.selector}</span>
              <button type="button" onClick={() => setPickedElement(null)} aria-label="取消选中">
                <ZwIcon name="x" size={12} />
              </button>
            </div>
          )}
          <div className="zw-ds-input-box">
            <textarea
              ref={composerRef}
              rows={2}
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                pickedElement
                  ? '说说要怎么改这个选中区域…'
                  : (artifact
                    ? '继续描述你想调整的布局、文案、风格或说「导出 PPTX」…'
                    : '描述你想做的网页、PPT、数据看板或海报矩阵…')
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
          <div className="zw-ds-composer-hint">
            <span>Enter 发送 · Shift+Enter 换行</span>
            {onClose && <span>按 Esc 返回创作台</span>}
          </div>
        </div>
      </aside>

      {/* 中央：实时活交互画布 */}
      <main className="zw-ds-canvas">
        <div className="zw-ds-toolbar">
          {artifacts.length > 0 && (
            <select
              className="zw-ds-art-select"
              value={selectedArtifactId}
              aria-label="切换设计稿"
              onChange={(e) => selectArtifact(e.target.value)}
            >
              {artifacts.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title} · v{item.version || 1}
                </option>
              ))}
            </select>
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

          <select
            className="zw-ds-zoom-select"
            value={zoomMode}
            aria-label="缩放比例"
            onChange={(e) => setZoomMode(e.target.value)}
          >
            <option value="fit">适应</option>
            <option value="0.5">50%</option>
            <option value="0.75">75%</option>
            <option value="1">100%</option>
          </select>

          <button
            type="button"
            className={`zw-btn sm${pinMode ? ' pri' : ' ghost'}`}
            disabled={!artifact}
            onClick={() => setPinMode((v) => !v)}
            title="开启后点击画布任意元素，直接在左侧对话中定点修改"
          >
            <ZwIcon name="mouse-pointer-click" size={13} />
            <span>{pinMode ? '正在点选元素…' : '点选修改'}</span>
          </button>

          <span className="sp" />

          <div className="zw-ds-drawer-toggles">
            <button
              type="button"
              className={`zw-btn sm${drawerTab === 'tweaks' ? ' pri' : ' ghost'}`}
              onClick={() => setDrawerTab((t) => (t === 'tweaks' ? '' : 'tweaks'))}
            >
              <ZwIcon name="sliders-horizontal" size={13} />
              <span>调优</span>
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
          {bridgeMissing && (
            <div className="zw-ds-empty">
              <ZwIcon name="triangle-alert" size={26} />
              <b>桌面设计服务未连接</b>
              <p>请在造物桌面端窗口内打开设计工作室。</p>
            </div>
          )}

          {!bridgeMissing && !artifact && (
            <div className="zw-ds-empty-grid-wrap">
              <div className="zw-ds-empty-head">
                <h2>像聊天一样，自然完成设计稿</h2>
                <p>点下面任意场景立即生成第 1 版，或在左侧输入框直接告诉我你的想法。</p>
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
                    <b>{qp.label}</b>
                    <span>{qp.prompt}</span>
                    <em>点击立即生成</em>
                  </button>
                ))}
              </div>
            </div>
          )}

          {!bridgeMissing && artifact && (
            <div
              className={`zw-ds-frame-shell${pinMode ? ' is-pin' : ''}`}
              style={{
                width: `${Math.round(currentViewport.width * iframeScale)}px`,
                height: `${Math.round(currentViewport.height * iframeScale)}px`,
              }}
            >
              <iframe
                ref={iframeRef}
                title={artifact.title || 'design-artifact-preview'}
                src={previewSrc || undefined}
                srcDoc={!previewSrc ? fallbackSrcDoc : undefined}
                sandbox="allow-scripts"
                className="zw-ds-iframe"
                style={{
                  width: `${currentViewport.width}px`,
                  height: `${currentViewport.height}px`,
                  transform: `scale(${iframeScale})`,
                  transformOrigin: 'top left',
                }}
              />
            </div>
          )}
        </div>
      </main>

      {/* 右侧按需滑出抽屉（默认收起，保持界面极简清爽） */}
      {drawerTab && (
        <aside className="zw-ds-drawer">
          <div className="zw-ds-drawer-head">
            <b>
              {drawerTab === 'tweaks' ? '实时调优（零 Token）' : (drawerTab === 'review' ? '五维设计自评审' : '工程交付与导出')}
            </b>
            <button type="button" className="zw-ds-icon-btn" onClick={() => setDrawerTab('')} aria-label="关闭抽屉">
              <ZwIcon name="x" size={14} />
            </button>
          </div>

          {drawerTab === 'tweaks' && (
            <div className="zw-ds-drawer-body">
              {!artifact ? (
                <p className="zw-ds-muted">先在左侧对话生成一份设计稿，这里会出现实时滑块。</p>
              ) : (
                <>
                  {tweakControls.map((ctrl) => {
                    const currentVal = tweakValues[ctrl.cssVar] ?? ctrl.defaultValue ?? '';
                    if (ctrl.type === 'range') {
                      return (
                        <label key={ctrl.key || ctrl.cssVar} className="zw-ds-tweak-row">
                          <span>{ctrl.label}</span>
                          <input
                            type="range"
                            min={ctrl.min ?? 0}
                            max={ctrl.max ?? 100}
                            step={ctrl.step ?? 1}
                            value={parseFloat(currentVal) || 0}
                            onChange={(e) => handleLiveTweak(ctrl.cssVar, `${e.target.value}${ctrl.unit || ''}`)}
                          />
                          <small>{currentVal}</small>
                        </label>
                      );
                    }
                    return (
                      <label key={ctrl.key || ctrl.cssVar} className="zw-ds-tweak-row">
                        <span>{ctrl.label}</span>
                        <input
                          type="text"
                          className="zw-input"
                          value={currentVal}
                          onChange={(e) => handleLiveTweak(ctrl.cssVar, e.target.value)}
                        />
                      </label>
                    );
                  })}
                  {tweakControls.length === 0 && (
                    <p className="zw-ds-muted">当前设计稿已就绪，可直接用左侧对话输入「圆角柔和一点」「留白更大」实时调整。</p>
                  )}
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
                    <span>/ 50 分</span>
                  </div>
                  {(reviewData.dimensions || []).map((dim) => (
                    <div key={dim.id || dim.label} className="zw-ds-dim-row">
                      <div className="zw-ds-dim-top">
                        <span>{dim.label}</span>
                        <b>{dim.score}/10</b>
                      </div>
                      <div className="zw-ds-dim-bar">
                        <span style={{ width: `${Math.max(0, Math.min(100, (Number(dim.score) || 0) * 10))}%` }} />
                      </div>
                    </div>
                  ))}
                  {reviewData.fixList?.length > 0 && (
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
    </div>
  );
}
