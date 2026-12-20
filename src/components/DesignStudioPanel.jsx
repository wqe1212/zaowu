import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { ZwIcon } from './Icons.jsx';

const VIEWPORTS = [
  { id: 'desktop', label: '桌面', width: 1200, height: 760, ratioLabel: '16:10' },
  { id: 'tablet', label: '平板', width: 768, height: 960, ratioLabel: '4:5' },
  { id: 'mobile', label: '手机', width: 390, height: 693, ratioLabel: '9:16' },
  { id: 'square', label: '主图', width: 600, height: 600, ratioLabel: '1:1' },
  { id: 'deck', label: '演示', width: 960, height: 540, ratioLabel: '16:9' },
];

const ZOOM_OPTIONS = [
  { value: 'fit', label: '适应' },
  { value: '0.5', label: '50%' },
  { value: '0.75', label: '75%' },
  { value: '1', label: '100%' },
];

const HANDOFF_FORMATS = [
  { id: 'html', label: '离线 HTML', desc: '单文件内联，断网可打开', icon: 'file-text' },
  { id: 'pdf-pack', label: 'PDF 规范包', desc: '打印级分页设计与色板手册', icon: 'book-open' },
  { id: 'pptx', label: '可编辑 PPTX', desc: '标准 OpenXML 原生文本框', icon: 'columns-3' },
  { id: 'react-tailwind', label: 'React + Tailwind', desc: '组件与 Token 源码包', icon: 'code-xml' },
  { id: 'vue3', label: 'Vue 3 源码包', desc: 'SFC 与 CSS 变量包', icon: 'layers' },
  { id: 'mcp-handoff', label: 'MCP Payload', desc: '供 Claude Code / Cursor 读取', icon: 'plug' },
];

const TEMPLATE_FALLBACKS = [
  { id: 'prototype', label: 'Web/App 交互原型' },
  { id: 'dashboard', label: '实时数据看板' },
  { id: 'deck', label: '杂志级 Web Deck' },
  { id: 'matrix', label: '电商/社媒视觉矩阵' },
  { id: 'landing', label: '品牌营销落地页' },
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

/**
 * ZaoWu Design Studio 工作台组件。
 * 严格遵循全仓零硬编码色值、零 Emoji 与 React Hooks 顶层调用约束。
 */
export default function DesignStudioPanel({
  active = true,
  initialArtifactId = '',
  initialDesignSystemId = '',
  onSelectDesignSystem,
  onArtifactChange,
  onToast,
  className = '',
}) {
  const iframeRef = useRef(null);
  const stageRef = useRef(null);

  const [systems, setSystems] = useState([]);
  const [templates, setTemplates] = useState(TEMPLATE_FALLBACKS);
  const [artifacts, setArtifacts] = useState([]);
  const [selectedSystemId, setSelectedSystemId] = useState(initialDesignSystemId || '');
  const [selectedArtifactId, setSelectedArtifactId] = useState(initialArtifactId || '');
  const [artifact, setArtifact] = useState(null);

  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');
  const [bridgeMissing, setBridgeMissing] = useState(false);

  // 新建产物表单
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newTemplateId, setNewTemplateId] = useState('prototype');
  const [newBrief, setNewBrief] = useState('');

  // 提取 DESIGN.md 面板
  const [showExtractBox, setShowExtractBox] = useState(false);
  const [extractText, setExtractText] = useState('');
  const [extractReport, setExtractReport] = useState(null);

  // 中央舞台控制
  const [viewportId, setViewportId] = useState('desktop');
  const [zoomMode, setZoomMode] = useState('fit');
  const [stageSize, setStageSize] = useState({ width: 880, height: 600 });
  const [pinMode, setPinMode] = useState(false);
  const [draftPin, setDraftPin] = useState(null);
  const [pinInstruction, setPinInstruction] = useState('');

  // 右侧检查器
  const [inspectorTab, setInspectorTab] = useState('tweaks');
  const [tweakValues, setTweakValues] = useState({});
  const [surfaceMode, setSurfaceMode] = useState('system');
  const [reviewData, setReviewData] = useState(null);
  const [lastExport, setLastExport] = useState(null);

  const notify = useCallback((text, isError = false) => {
    if (isError) {
      setErrorMsg(text);
      setNoticeMsg('');
    } else {
      setNoticeMsg(text);
      setErrorMsg('');
    }
    onToast?.(text, isError ? 'error' : 'ok');
  }, [onToast]);

  const loadWorkspace = useCallback(async (preferredArtifactId = '') => {
    const api = resolveDesignApi();
    if (!api || typeof api.listSystems !== 'function' || typeof api.listArtifacts !== 'function') {
      setBridgeMissing(true);
      return;
    }
    setBridgeMissing(false);
    setLoading(true);
    try {
      const [sysRes, artRes] = await Promise.all([
        api.listSystems(),
        api.listArtifacts(),
      ]);
      if (sysRes?.ok) {
        const list = Array.isArray(sysRes.systems) ? sysRes.systems : [];
        setSystems(list);
        if (Array.isArray(sysRes.templates) && sysRes.templates.length > 0) {
          setTemplates(sysRes.templates);
        }
        if (list.length > 0 && !selectedSystemId) {
          setSelectedSystemId(initialDesignSystemId || list[0].id);
        }
      }
      if (artRes?.ok) {
        const list = Array.isArray(artRes.artifacts) ? artRes.artifacts : [];
        setArtifacts(list);
        const nextId = preferredArtifactId || initialArtifactId || selectedArtifactId || (list[0]?.id || '');
        if (nextId && typeof api.getArtifact === 'function') {
          setSelectedArtifactId(nextId);
          const detail = await api.getArtifact({ artifactId: nextId });
          if (detail?.ok && detail.artifact) {
            setArtifact(detail.artifact);
            setReviewData(detail.artifact.latestReview || null);
            onArtifactChange?.(detail.artifact);
          }
        }
      }
    } catch (err) {
      notify(err?.message || '读取 Design Studio 数据失败', true);
    } finally {
      setLoading(false);
    }
  }, [initialArtifactId, initialDesignSystemId, notify, onArtifactChange, selectedArtifactId, selectedSystemId]);

  useEffect(() => {
    if (!active) return;
    loadWorkspace();
  }, [active]);

  // 监听舞台容器尺寸以计算“适应”缩放比例
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver !== 'function') return undefined;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setStageSize({ width: rect.width, height: rect.height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 初始化当前产物的 Tweaks 默认值
  useEffect(() => {
    const controls = artifact?.tweaksManifest?.controls || [];
    const nextVals = {};
    controls.forEach((ctrl) => {
      nextVals[ctrl.id] = ctrl.value;
    });
    setTweakValues(nextVals);
    setSurfaceMode('system');
  }, [artifact?.id]);

  // 同步 Pin 批注模式至沙盒 iframe
  const postToIframe = useCallback((message) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      win.postMessage(message, '*');
    } catch {
      // 忽略沙盒切换中的瞬态失败
    }
  }, []);

  useEffect(() => {
    postToIframe({ type: 'zw-design:set-pin-mode', enabled: pinMode });
  }, [pinMode, artifact?.html, postToIframe]);

  // 接收沙盒 iframe 的元素拾取回调
  useEffect(() => {
    const onMessage = (event) => {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'zw-design:element-picked') {
        setDraftPin({
          dataZwId: data.dataZwId || '',
          selector: data.selector || '',
          tagName: data.tagName || 'div',
          textPreview: data.textPreview || '',
          xPct: data.rect?.xPct ?? 50,
          yPct: data.rect?.yPct ?? 50,
        });
        setPinInstruction('');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const currentViewport = useMemo(
    () => VIEWPORTS.find((v) => v.id === viewportId) || VIEWPORTS[0],
    [viewportId],
  );

  const computedScale = useMemo(() => {
    if (zoomMode !== 'fit') return Number(zoomMode) || 1;
    const availW = Math.max(240, stageSize.width - 48);
    const availH = Math.max(240, stageSize.height - 48);
    const scale = Math.min(availW / currentViewport.width, availH / currentViewport.height, 1);
    return Number(Math.max(0.28, scale).toFixed(2));
  }, [currentViewport.height, currentViewport.width, stageSize.height, stageSize.width, zoomMode]);

  const currentVars = useMemo(() => {
    const vars = {};
    const controls = artifact?.tweaksManifest?.controls || [];
    controls.forEach((ctrl) => {
      const val = tweakValues[ctrl.id];
      if (val === undefined) return;
      if (ctrl.type === 'range' && ctrl.cssVar) {
        vars[ctrl.cssVar] = ctrl.unit && ctrl.unit !== 'x' ? `${val}${ctrl.unit}` : String(val);
      } else if (ctrl.type === 'palette') {
        const chosen = (ctrl.options || []).find((o) => o.id === val);
        if (chosen) {
          vars['--zw-ds-primary'] = chosen.primary;
          vars['--zw-ds-accent'] = chosen.accent;
        }
      }
    });
    return vars;
  }, [artifact?.tweaksManifest?.controls, tweakValues]);

  const handleOpenArtifact = useCallback(async (artifactId) => {
    const api = resolveDesignApi();
    if (!api || typeof api.getArtifact !== 'function') {
      notify('当前环境尚未接入 Design Studio 预加载接口', true);
      return;
    }
    setBusyAction('load');
    try {
      const res = await api.getArtifact({ artifactId });
      if (res?.ok && res.artifact) {
        setSelectedArtifactId(artifactId);
        setArtifact(res.artifact);
        setReviewData(res.artifact.latestReview || null);
        setDraftPin(null);
        setLastExport(null);
        onArtifactChange?.(res.artifact);
      } else {
        notify(res?.error || '读取产物失败', true);
      }
    } catch (err) {
      notify(err?.message || '读取产物失败', true);
    } finally {
      setBusyAction('');
    }
  }, [notify, onArtifactChange]);

  const handleCreateArtifact = useCallback(async () => {
    const api = resolveDesignApi();
    if (!api || typeof api.createArtifact !== 'function') {
      notify('当前环境尚未接入 designCreateArtifact 接口', true);
      return;
    }
    setBusyAction('create');
    try {
      const res = await api.createArtifact({
        templateId: newTemplateId,
        designSystemId: selectedSystemId,
        title: newTitle.trim() || undefined,
        brief: newBrief.trim() || undefined,
      });
      if (res?.ok && res.artifact) {
        setShowCreateForm(false);
        setNewTitle('');
        setNewBrief('');
        setArtifact(res.artifact);
        setSelectedArtifactId(res.artifact.id);
        setReviewData(res.artifact.latestReview || null);
        setLastExport(null);
        onArtifactChange?.(res.artifact);
        const listRes = await api.listArtifacts?.();
        if (listRes?.ok) setArtifacts(listRes.artifacts || []);
        notify(`已生成活交互产物「${res.artifact.title}」`);
      } else {
        notify(res?.error || '创建产物失败', true);
      }
    } catch (err) {
      notify(err?.message || '创建产物失败', true);
    } finally {
      setBusyAction('');
    }
  }, [newBrief, newTemplateId, newTitle, notify, onArtifactChange, selectedSystemId]);

  const handleExtractFromDir = useCallback(async () => {
    const api = resolveDesignApi();
    if (!api || typeof api.extractTokens !== 'function') {
      notify('当前环境尚未接入 designExtractTokens 接口', true);
      return;
    }
    if (typeof api.pickDir !== 'function') {
      setShowExtractBox(true);
      notify('目录选择器暂不可用，请粘贴 CSS 或品牌规范文本进行提取', true);
      return;
    }
    setBusyAction('extract');
    try {
      const picked = await api.pickDir('选择要提取 DESIGN.md 的项目目录');
      const dirPath = typeof picked === 'string' ? picked : (picked?.path || picked?.dirPath || '');
      if (!dirPath) return;
      const report = await api.extractTokens({ mode: 'directory', dirPath, saveSystem: true });
      if (report?.ok) {
        setExtractReport(report);
        await loadWorkspace();
        if (report.designSystem?.id) {
          setSelectedSystemId(report.designSystem.id);
          onSelectDesignSystem?.(report.designSystem);
        }
        notify(`已从目录提取 ${report.evidenceCount} 条 Token 证据（合规分 ${report.complianceScore}）`);
      } else {
        notify(report?.error || '提取 DESIGN.md 失败', true);
      }
    } catch (err) {
      notify(err?.message || '提取 DESIGN.md 失败', true);
    } finally {
      setBusyAction('');
    }
  }, [loadWorkspace, notify, onSelectDesignSystem]);

  const handleExtractFromText = useCallback(async () => {
    const api = resolveDesignApi();
    if (!api || typeof api.extractTokens !== 'function') {
      notify('当前环境尚未接入 designExtractTokens 接口', true);
      return;
    }
    if (!extractText.trim()) {
      notify('请先粘贴 CSS 变量、Token JSON 或品牌说明书内容', true);
      return;
    }
    setBusyAction('extract-text');
    try {
      const report = await api.extractTokens({
        mode: 'text',
        content: extractText,
        sourceLabel: '粘贴规范',
        saveSystem: true,
      });
      if (report?.ok) {
        setExtractReport(report);
        setShowExtractBox(false);
        await loadWorkspace();
        if (report.designSystem?.id) {
          setSelectedSystemId(report.designSystem.id);
          onSelectDesignSystem?.(report.designSystem);
        }
        notify(`已从文本提取 ${report.evidenceCount} 条 Token 证据（合规分 ${report.complianceScore}）`);
      } else {
        notify(report?.error || '提取失败', true);
      }
    } catch (err) {
      notify(err?.message || '提取失败', true);
    } finally {
      setBusyAction('');
    }
  }, [extractText, loadWorkspace, notify, onSelectDesignSystem]);

  const handleTweakChange = useCallback((ctrl, nextVal) => {
    setTweakValues((prev) => {
      const merged = { ...prev, [ctrl.id]: nextVal };
      const vars = {};
      (artifact?.tweaksManifest?.controls || []).forEach((item) => {
        const val = merged[item.id];
        if (item.type === 'range' && item.cssVar && val !== undefined) {
          vars[item.cssVar] = item.unit && item.unit !== 'x' ? `${val}${item.unit}` : String(val);
        } else if (item.type === 'palette') {
          const opt = (item.options || []).find((o) => o.id === val);
          if (opt) {
            vars['--zw-ds-primary'] = opt.primary;
            vars['--zw-ds-accent'] = opt.accent;
          }
        }
      });
      postToIframe({ type: 'zw-design:apply-tweaks', vars, surfaceMode });
      return merged;
    });
  }, [artifact?.tweaksManifest?.controls, postToIframe, surfaceMode]);

  const handleSurfaceModeChange = useCallback((mode) => {
    setSurfaceMode(mode);
    postToIframe({ type: 'zw-design:apply-tweaks', vars: currentVars, surfaceMode: mode });
  }, [currentVars, postToIframe]);

  const handlePersistTweaks = useCallback(async () => {
    const api = resolveDesignApi();
    if (!artifact?.id) return;
    if (!api || typeof api.applyTweaks !== 'function') {
      notify('当前环境尚未接入 designApplyTweaks 接口', true);
      return;
    }
    setBusyAction('tweaks');
    try {
      const res = await api.applyTweaks({
        artifactId: artifact.id,
        vars: currentVars,
        surfaceMode,
      });
      if (res?.ok && res.artifact) {
        setArtifact(res.artifact);
        setReviewData(res.artifact.latestReview || null);
        notify('已保存实时调优变量至产物与 DESIGN.md（零 Token 消耗）');
      } else {
        notify(res?.error || '保存调优失败', true);
      }
    } catch (err) {
      notify(err?.message || '保存调优失败', true);
    } finally {
      setBusyAction('');
    }
  }, [artifact?.id, currentVars, notify, surfaceMode]);

  const handleSubmitPinPatch = useCallback(async () => {
    const api = resolveDesignApi();
    if (!artifact?.id || !draftPin) return;
    if (!pinInstruction.trim()) {
      notify('请输入希望修改的内容或样式指令', true);
      return;
    }
    if (!api || typeof api.patchElement !== 'function') {
      notify('当前环境尚未接入 designPatchElement 接口', true);
      return;
    }
    setBusyAction('patch');
    try {
      const res = await api.patchElement({
        artifactId: artifact.id,
        dataZwId: draftPin.dataZwId,
        selector: draftPin.selector,
        instruction: pinInstruction.trim(),
        pin: {
          xPct: draftPin.xPct,
          yPct: draftPin.yPct,
          textPreview: draftPin.textPreview,
        },
      });
      if (res?.ok && res.artifact) {
        setArtifact(res.artifact);
        setReviewData(res.artifact.latestReview || null);
        setDraftPin(null);
        setPinInstruction('');
        onArtifactChange?.(res.artifact);
        const pct = res.patch?.preservedPct ?? 99;
        notify(`已完成定点修改（保留其余结构 ${pct}%）`);
      } else {
        notify(res?.error || '定点修改失败', true);
      }
    } catch (err) {
      notify(err?.message || '定点修改失败', true);
    } finally {
      setBusyAction('');
    }
  }, [artifact?.id, draftPin, notify, onArtifactChange, pinInstruction]);

  const handleSelfReview = useCallback(async (autoFix = false) => {
    const api = resolveDesignApi();
    if (!artifact?.id) return;
    if (!api || typeof api.selfReview !== 'function') {
      notify('当前环境尚未接入 designSelfReview 接口', true);
      return;
    }
    setBusyAction(autoFix ? 'autofix' : 'review');
    try {
      const res = await api.selfReview({ artifactId: artifact.id, autoFix });
      if (res?.ok && res.review) {
        setReviewData(res.review);
        if (autoFix && res.html) {
          setArtifact((prev) => (prev ? { ...prev, html: res.html, tokens: res.tokens || prev.tokens, designMd: res.designMd || prev.designMd, latestReview: res.review } : prev));
        }
        const tip = autoFix
          ? `已应用 ${(res.appliedFixes || []).length} 项自动修复，当前得分 ${res.review.totalScore}/50`
          : `五维自评审完成：${res.review.totalScore}/50（${res.review.grade}）`;
        notify(tip);
      } else {
        notify(res?.error || '自评审失败', true);
      }
    } catch (err) {
      notify(err?.message || '自评审失败', true);
    } finally {
      setBusyAction('');
    }
  }, [artifact?.id, notify]);

  const handleExport = useCallback(async (format) => {
    const api = resolveDesignApi();
    if (!artifact?.id) return;
    if (!api || typeof api.exportHandoff !== 'function') {
      notify('当前环境尚未接入 designExportHandoff 接口', true);
      return;
    }
    setBusyAction(`export-${format}`);
    try {
      const res = await api.exportHandoff({ artifactId: artifact.id, format });
      if (res?.ok) {
        setLastExport(res);
        notify(`已导出 ${res.fileName}（${formatBytes(res.size)}）`);
      } else {
        notify(res?.error || '导出失败', true);
      }
    } catch (err) {
      notify(err?.message || '导出失败', true);
    } finally {
      setBusyAction('');
    }
  }, [artifact?.id, notify]);

  const handleCopyMcp = useCallback(() => {
    if (!lastExport?.payload) return;
    try {
      navigator.clipboard?.writeText(JSON.stringify(lastExport.payload, null, 2));
      notify('已复制 MCP Handoff JSON，可直接交给 Claude Code / Cursor 使用');
    } catch {
      notify('复制失败，请直接读取导出文件', true);
    }
  }, [lastExport?.payload, notify]);

  if (!active) return null;

  return (
    <div
      className={`zw-ds-root ${className}`.trim()}
      style={{
        display: 'grid',
        gridTemplateColumns: '264px minmax(0, 1fr) 300px',
        height: '100%',
        minHeight: 540,
        background: 'var(--bg)',
        color: 'var(--text)',
        overflow: 'hidden',
      }}
    >
      {/* 左侧：设计系统预设与产物清单 */}
      <aside
        className="zw-ds-sidebar"
        style={{
          borderRight: '1px solid var(--line)',
          background: 'var(--surface)',
          display: 'flex',
          flexDirection: 'column',
          minHeight: 0,
          overflow: 'hidden',
        }}
      >
        <div style={{ padding: '14px 14px 10px', borderBottom: '1px solid var(--line)' }}>
          <div className="u-flex u-ac u-g8" style={{ justifyContent: 'space-between' }}>
            <div className="u-flex u-ac u-g6">
              <ZwIcon name="palette" size={16} />
              <b style={{ fontSize: 'var(--fs-14)' }}>Design Studio</b>
            </div>
            <button
              type="button"
              className="zw-btn sm ghost"
              onClick={() => loadWorkspace()}
              title="刷新设计系统与产物"
              disabled={loading}
            >
              <ZwIcon name="refresh-cw" size={13} />
            </button>
          </div>
          <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
            <button
              type="button"
              className="zw-btn sm pri"
              style={{ flex: 1 }}
              onClick={() => setShowCreateForm((v) => !v)}
            >
              <ZwIcon name="plus" size={13} />
              <span>新建产物</span>
            </button>
            <button
              type="button"
              className="zw-btn sm"
              style={{ flex: 1 }}
              onClick={handleExtractFromDir}
              disabled={Boolean(busyAction)}
              title="从本地项目目录反向提取 DESIGN.md"
            >
              <ZwIcon name="folder-open" size={13} />
              <span>提取规范</span>
            </button>
          </div>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'grid', gap: 14, alignContent: 'start' }}>
          {bridgeMissing && (
            <div className="zw-err-banner" style={{ fontSize: 'var(--fs-12)' }}>
              <ZwIcon name="triangle-alert" size={14} />
              <span>主进程 Design Studio IPC 桥接尚未挂载，界面已降级为只读提示。</span>
            </div>
          )}

          {showCreateForm && (
            <div
              style={{
                border: '1px solid var(--line-strong)',
                borderRadius: 'var(--r-md)',
                background: 'var(--surface-2)',
                padding: 10,
                display: 'grid',
                gap: 8,
              }}
            >
              <div style={{ fontSize: 'var(--fs-12)', fontWeight: 600 }}>新建活交互产物</div>
              <input
                type="text"
                className="zw-in"
                placeholder="产物标题（如：新品发布会演示）"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
              />
              <select
                className="zw-in"
                value={newTemplateId}
                onChange={(e) => setNewTemplateId(e.target.value)}
              >
                {templates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>{tpl.label}</option>
                ))}
              </select>
              <textarea
                className="zw-ta"
                rows={2}
                placeholder="补充核心卖点或设计目标（可选）"
                value={newBrief}
                onChange={(e) => setNewBrief(e.target.value)}
              />
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="zw-btn sm pri"
                  style={{ flex: 1 }}
                  onClick={handleCreateArtifact}
                  disabled={busyAction === 'create'}
                >
                  {busyAction === 'create' ? '生成中…' : '立即生成'}
                </button>
                <button type="button" className="zw-btn sm ghost" onClick={() => setShowCreateForm(false)}>
                  取消
                </button>
              </div>
            </div>
          )}

          {showExtractBox && (
            <div
              style={{
                border: '1px solid var(--line-strong)',
                borderRadius: 'var(--r-md)',
                background: 'var(--surface-2)',
                padding: 10,
                display: 'grid',
                gap: 8,
              }}
            >
              <div style={{ fontSize: 'var(--fs-12)', fontWeight: 600 }}>粘贴提取 DESIGN.md</div>
              <textarea
                className="zw-ta zw-mono"
                rows={4}
                placeholder="粘贴 CSS 变量、Token JSON 或品牌规范文本"
                value={extractText}
                onChange={(e) => setExtractText(e.target.value)}
              />
              <div style={{ display: 'flex', gap: 6 }}>
                <button type="button" className="zw-btn sm pri" style={{ flex: 1 }} onClick={handleExtractFromText}>
                  提取令牌
                </button>
                <button type="button" className="zw-btn sm ghost" onClick={() => setShowExtractBox(false)}>
                  关闭
                </button>
              </div>
            </div>
          )}

          {extractReport && (
            <div
              style={{
                border: '1px solid var(--line)',
                borderRadius: 'var(--r-md)',
                padding: 10,
                background: 'var(--ok-soft)',
                fontSize: 'var(--fs-12)',
                display: 'grid',
                gap: 4,
              }}
            >
              <b>证据链提取完成</b>
              <span>来源：{extractReport.sourceLabel}</span>
              <span>证据 {extractReport.evidenceCount} 条 · 覆盖率 {extractReport.coveragePct}% · 合规 {extractReport.complianceScore}</span>
            </div>
          )}

          <section style={{ display: 'grid', gap: 8 }}>
            <div style={{ fontSize: 'var(--fs-11)', fontWeight: 600, color: 'var(--text-3)' }}>
              品牌设计系统（{systems.length}）
            </div>
            {systems.map((sys) => {
              const isSelected = sys.id === selectedSystemId;
              const colors = sys.tokens?.colors || {};
              return (
                <button
                  key={sys.id}
                  type="button"
                  onClick={() => {
                    setSelectedSystemId(sys.id);
                    onSelectDesignSystem?.(sys);
                  }}
                  style={{
                    textAlign: 'left',
                    padding: '9px 10px',
                    borderRadius: 'var(--r-md)',
                    border: isSelected ? '1px solid var(--accent)' : '1px solid var(--line)',
                    background: isSelected ? 'var(--accent-soft)' : 'var(--surface)',
                    color: 'var(--text)',
                    display: 'grid',
                    gap: 4,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <b style={{ fontSize: 'var(--fs-12)' }}>{sys.name}</b>
                    <div style={{ display: 'flex', gap: 3 }}>
                      <span style={{ width: 10, height: 10, borderRadius: 'var(--r-pill)', border: '1px solid var(--line-strong)', backgroundColor: colors.bg }} />
                      <span style={{ width: 10, height: 10, borderRadius: 'var(--r-pill)', border: '1px solid var(--line-strong)', backgroundColor: colors.primary }} />
                      <span style={{ width: 10, height: 10, borderRadius: 'var(--r-pill)', border: '1px solid var(--line-strong)', backgroundColor: colors.accent }} />
                    </div>
                  </div>
                  <span style={{ fontSize: 'var(--fs-11)', color: 'var(--text-3)' }}>{sys.category}</span>
                </button>
              );
            })}
            {systems.length === 0 && (
              <div style={{ fontSize: 'var(--fs-12)', color: 'var(--text-3)' }}>暂无设计系统记录</div>
            )}
          </section>

          <section style={{ display: 'grid', gap: 8 }}>
            <div style={{ fontSize: 'var(--fs-11)', fontWeight: 600, color: 'var(--text-3)' }}>
              活交互产物（{artifacts.length}）
            </div>
            {artifacts.map((item) => {
              const isSelected = item.id === selectedArtifactId;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleOpenArtifact(item.id)}
                  style={{
                    textAlign: 'left',
                    padding: '9px 10px',
                    borderRadius: 'var(--r-md)',
                    border: isSelected ? '1px solid var(--accent)' : '1px solid var(--line)',
                    background: isSelected ? 'var(--surface-2)' : 'var(--surface)',
                    color: 'var(--text)',
                    display: 'grid',
                    gap: 4,
                  }}
                >
                  <b style={{ fontSize: 'var(--fs-12)' }}>{item.title}</b>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 'var(--fs-11)', color: 'var(--text-3)' }}>
                    <span>{item.designSystemName || item.templateId}</span>
                    {item.reviewScore !== null && item.reviewScore !== undefined && (
                      <span className="zw-mono">{item.reviewScore}/50</span>
                    )}
                  </div>
                </button>
              );
            })}
            {artifacts.length === 0 && (
              <div style={{ fontSize: 'var(--fs-12)', color: 'var(--text-3)' }}>点击上方「新建产物」开始创作</div>
            )}
          </section>
        </div>
      </aside>

      {/* 中央：Live Interactive Artifacts 沙盒预览舞台 + Canvas Inline Comment Pins */}
      <main
        className="zw-ds-stage-wrap"
        style={{
          display: 'flex',
          flexDirection: 'column',
          minWidth: 0,
          minHeight: 0,
          background: 'var(--surface-2)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            padding: '10px 14px',
            borderBottom: '1px solid var(--line)',
            background: 'var(--surface)',
          }}
        >
          <div className="zw-seg">
            {VIEWPORTS.map((vp) => (
              <button
                key={vp.id}
                type="button"
                className={viewportId === vp.id ? 'on' : ''}
                onClick={() => setViewportId(vp.id)}
                title={`${vp.label} (${vp.ratioLabel})`}
              >
                {vp.label} {vp.ratioLabel}
              </button>
            ))}
          </div>

          <select
            className="zw-in"
            style={{ width: 84, padding: '4px 8px', fontSize: 'var(--fs-12)' }}
            value={zoomMode}
            onChange={(e) => setZoomMode(e.target.value)}
            aria-label="预览缩放比例"
          >
            {ZOOM_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>

          <button
            type="button"
            className={`zw-btn sm ${pinMode ? 'pri' : ''}`}
            onClick={() => {
              setPinMode((v) => !v);
              setDraftPin(null);
            }}
            disabled={!artifact}
            title="开启后点击画布内任意元素即可原地批注并定点修改"
          >
            <ZwIcon name="crosshair" size={13} />
            <span>{pinMode ? '退出批注' : '画布 Pin 批注'}</span>
          </button>

          <span style={{ flex: 1 }} />
          {artifact && (
            <span className="zw-mono" style={{ fontSize: 'var(--fs-11)', color: 'var(--text-3)' }}>
              v{artifact.version || 1} · {Math.round(computedScale * 100)}%
            </span>
          )}
        </div>

        {(errorMsg || noticeMsg) && (
          <div
            style={{
              padding: '7px 14px',
              fontSize: 'var(--fs-12)',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              background: errorMsg ? 'var(--err-soft)' : 'var(--ok-soft)',
              color: errorMsg ? 'var(--err)' : 'var(--ok)',
              borderBottom: '1px solid var(--line)',
            }}
          >
            <ZwIcon name={errorMsg ? 'triangle-alert' : 'circle-check'} size={14} />
            <span>{errorMsg || noticeMsg}</span>
          </div>
        )}

        <div
          ref={stageRef}
          style={{
            flex: 1,
            position: 'relative',
            overflow: 'auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
        >
          {!artifact ? (
            <div style={{ textAlign: 'center', color: 'var(--text-3)', maxWidth: 360, display: 'grid', gap: 10 }}>
              <ZwIcon name="layout-grid" size={28} />
              <b style={{ color: 'var(--text)' }}>还没有选中的活交互产物</b>
              <span style={{ fontSize: 'var(--fs-12)' }}>从左侧选择一套品牌设计系统，一键生成 Web/App 原型、数据看板、Web Deck 演示文稿、视觉矩阵或营销落地页。</span>
              <div>
                <button type="button" className="zw-btn sm pri" onClick={() => setShowCreateForm(true)}>
                  <ZwIcon name="plus" size={13} />
                  <span>新建第一个产物</span>
                </button>
              </div>
            </div>
          ) : (
            <div
              style={{
                position: 'relative',
                width: Math.round(currentViewport.width * computedScale),
                height: Math.round(currentViewport.height * computedScale),
                flexShrink: 0,
                borderRadius: 'var(--r-lg)',
                border: '1px solid var(--line-strong)',
                background: 'var(--surface)',
                boxShadow: 'var(--shadow-lg)',
                overflow: 'hidden',
              }}
            >
              <iframe
                ref={iframeRef}
                title={artifact.title || 'Design Studio 沙盒预览'}
                sandbox="allow-scripts"
                srcDoc={artifact.html || ''}
                onLoad={() => {
                  postToIframe({ type: 'zw-design:set-pin-mode', enabled: pinMode });
                  postToIframe({ type: 'zw-design:apply-tweaks', vars: currentVars, surfaceMode });
                }}
                style={{
                  width: currentViewport.width,
                  height: currentViewport.height,
                  border: 'none',
                  transform: `scale(${computedScale})`,
                  transformOrigin: 'top left',
                  display: 'block',
                }}
              />

              {/* 已提交的画布 Pin 编号标记 */}
              {(artifact.pins || []).map((pin, idx) => (
                <button
                  key={pin.id || idx}
                  type="button"
                  onClick={() => postToIframe({
                    type: 'zw-design:highlight-element',
                    dataZwId: pin.dataZwId,
                    selector: pin.selector,
                  })}
                  title={`#${idx + 1} ${pin.instruction}`}
                  style={{
                    position: 'absolute',
                    left: `${pin.xPct ?? 50}%`,
                    top: `${pin.yPct ?? 50}%`,
                    transform: 'translate(-50%, -50%)',
                    width: 22,
                    height: 22,
                    borderRadius: 'var(--r-pill)',
                    border: '2px solid var(--surface)',
                    background: 'var(--accent)',
                    color: 'var(--text-inverse)',
                    fontSize: 'var(--fs-11)',
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxShadow: 'var(--shadow-md)',
                  }}
                >
                  {idx + 1}
                </button>
              ))}

              {/* 当前新建批注输入气泡 */}
              {draftPin && (
                <div
                  style={{
                    position: 'absolute',
                    left: `${Math.min(72, Math.max(18, draftPin.xPct))}%`,
                    top: `${Math.min(76, Math.max(12, draftPin.yPct))}%`,
                    transform: 'translate(-50%, 10px)',
                    width: 268,
                    padding: 10,
                    borderRadius: 'var(--r-md)',
                    border: '1px solid var(--accent)',
                    background: 'var(--surface)',
                    boxShadow: 'var(--shadow-lg)',
                    display: 'grid',
                    gap: 6,
                    zIndex: 20,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 'var(--fs-11)' }}>
                    <span className="zw-mono" style={{ color: 'var(--accent)' }}>
                      {draftPin.dataZwId || draftPin.selector}
                    </span>
                    <button type="button" className="zw-ib" onClick={() => setDraftPin(null)} title="取消批注">
                      <ZwIcon name="x" size={12} />
                    </button>
                  </div>
                  {draftPin.textPreview && (
                    <div style={{ fontSize: 'var(--fs-11)', color: 'var(--text-3)' }}>
                      原文：{draftPin.textPreview.slice(0, 36)}
                    </div>
                  )}
                  <textarea
                    className="zw-ta"
                    rows={2}
                    placeholder="如：改为“立即开启”，或 字号放大并居中"
                    value={pinInstruction}
                    onChange={(e) => setPinInstruction(e.target.value)}
                  />
                  <button
                    type="button"
                    className="zw-btn sm pri"
                    onClick={handleSubmitPinPatch}
                    disabled={busyAction === 'patch'}
                  >
                    <ZwIcon name="check" size={13} />
                    <span>{busyAction === 'patch' ? '精准修改中…' : '执行 Surgical Patch'}</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </main>

      {/* 右侧：AI Tweaks 零 Token 调优 + 五维评审 + 一键 Handoff 导出 */}
      <aside
        className="zw-ds-inspector"
        style={{
          borderLeft: '1px solid var(--line)',
          background: 'var(--surface)',
          display: 'flex',
          flexDirection: 'column',
          minHeight: 0,
          overflow: 'hidden',
        }}
      >
        <div style={{ padding: '10px 12px', borderBottom: '1px solid var(--line)' }}>
          <div className="zw-seg" style={{ width: '100%', display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)' }}>
            <button type="button" className={inspectorTab === 'tweaks' ? 'on' : ''} onClick={() => setInspectorTab('tweaks')}>
              AI 调优
            </button>
            <button type="button" className={inspectorTab === 'review' ? 'on' : ''} onClick={() => setInspectorTab('review')}>
              五维评审
            </button>
            <button type="button" className={inspectorTab === 'handoff' ? 'on' : ''} onClick={() => setInspectorTab('handoff')}>
              工程交付
            </button>
          </div>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'grid', gap: 14, alignContent: 'start' }}>
          {inspectorTab === 'tweaks' && (
            <>
              <div style={{ fontSize: 'var(--fs-12)', color: 'var(--text-3)' }}>
                零 LLM Token 消耗，实时驱动画布内 CSS 变量生效。
              </div>
              {(artifact?.tweaksManifest?.controls || []).map((ctrl) => (
                <div key={ctrl.id} style={{ display: 'grid', gap: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--fs-12)' }}>
                    <span>{ctrl.label}</span>
                    {ctrl.type === 'range' && (
                      <span className="zw-mono" style={{ color: 'var(--text-3)' }}>
                        {tweakValues[ctrl.id] ?? ctrl.value}{ctrl.unit || ''}
                      </span>
                    )}
                  </div>
                  {ctrl.type === 'range' && (
                    <input
                      type="range"
                      min={ctrl.min}
                      max={ctrl.max}
                      step={ctrl.step}
                      value={tweakValues[ctrl.id] ?? ctrl.value}
                      onChange={(e) => handleTweakChange(ctrl, Number(e.target.value))}
                    />
                  )}
                  {ctrl.type === 'palette' && (
                    <div style={{ display: 'grid', gap: 6 }}>
                      {(ctrl.options || []).map((opt) => {
                        const activeOpt = (tweakValues[ctrl.id] ?? ctrl.value) === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => handleTweakChange(ctrl, opt.id)}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '7px 10px',
                              borderRadius: 'var(--r-md)',
                              border: activeOpt ? '1px solid var(--accent)' : '1px solid var(--line)',
                              background: activeOpt ? 'var(--accent-soft)' : 'var(--surface)',
                              color: 'var(--text)',
                              fontSize: 'var(--fs-12)',
                            }}
                          >
                            <span>{opt.label}</span>
                            <span style={{ display: 'inline-flex', gap: 4 }}>
                              <span style={{ width: 12, height: 12, borderRadius: 'var(--r-pill)', backgroundColor: opt.primary, border: '1px solid var(--line-strong)' }} />
                              <span style={{ width: 12, height: 12, borderRadius: 'var(--r-pill)', backgroundColor: opt.accent, border: '1px solid var(--line-strong)' }} />
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {ctrl.type === 'segmented' && (
                    <div className="zw-seg">
                      {(ctrl.options || []).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={surfaceMode === opt.id ? 'on' : ''}
                          onClick={() => handleSurfaceModeChange(opt.id)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}

              <button
                type="button"
                className="zw-btn sm pri"
                disabled={!artifact || busyAction === 'tweaks'}
                onClick={handlePersistTweaks}
              >
                <ZwIcon name="save" size={13} />
                <span>{busyAction === 'tweaks' ? '保存中…' : '持久化保存调优'}</span>
              </button>

              {(artifact?.pins || []).length > 0 && (
                <section style={{ display: 'grid', gap: 6, borderTop: '1px solid var(--line)', paddingTop: 12 }}>
                  <div style={{ fontSize: 'var(--fs-12)', fontWeight: 600 }}>
                    Pin 定点修订记录（{artifact.pins.length}）
                  </div>
                  {artifact.pins.slice().reverse().map((pin, idx) => (
                    <div
                      key={pin.id || idx}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 'var(--r-md)',
                        background: 'var(--surface-2)',
                        fontSize: 'var(--fs-11)',
                        display: 'grid',
                        gap: 2,
                      }}
                    >
                      <span className="zw-mono" style={{ color: 'var(--accent)' }}>{pin.selector}</span>
                      <span>{pin.instruction}</span>
                      <span style={{ color: 'var(--text-3)' }}>保留率 {pin.preservedPct ?? 99}%</span>
                    </div>
                  ))}
                </section>
              )}
            </>
          )}

          {inspectorTab === 'review' && (
            <>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontSize: 'var(--fs-11)', color: 'var(--text-3)' }}>五维设计门禁总分</div>
                  <div className="zw-mono" style={{ fontSize: 'var(--fs-28)', fontWeight: 700 }}>
                    {reviewData?.totalScore ?? '--'}<span style={{ fontSize: 'var(--fs-14)', color: 'var(--text-3)' }}>/50</span>
                  </div>
                </div>
                {reviewData?.grade && <span className="zw-badge">{reviewData.grade}</span>}
              </div>

              <div style={{ display: 'grid', gap: 10 }}>
                {(reviewData?.dimensions || []).map((dim) => (
                  <div key={dim.key} style={{ display: 'grid', gap: 4 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--fs-12)' }}>
                      <span>{dim.label}</span>
                      <span className="zw-mono">{dim.score}/{dim.max}</span>
                    </div>
                    <div style={{ height: 6, borderRadius: 'var(--r-pill)', background: 'var(--surface-3)', overflow: 'hidden' }}>
                      <div
                        style={{
                          height: '100%',
                          width: `${Math.min(100, Math.round((dim.score / Math.max(1, dim.max)) * 100))}%`,
                          background: dim.score >= 8 ? 'var(--ok)' : dim.score >= 6 ? 'var(--warn)' : 'var(--err)',
                          borderRadius: 'var(--r-pill)',
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="zw-btn sm"
                  style={{ flex: 1 }}
                  disabled={!artifact || Boolean(busyAction)}
                  onClick={() => handleSelfReview(false)}
                >
                  重新评审
                </button>
                <button
                  type="button"
                  className="zw-btn sm pri"
                  style={{ flex: 1 }}
                  disabled={!artifact || Boolean(busyAction)}
                  onClick={() => handleSelfReview(true)}
                >
                  一键修复复评
                </button>
              </div>

              <section style={{ display: 'grid', gap: 6 }}>
                <div style={{ fontSize: 'var(--fs-12)', fontWeight: 600 }}>
                  优化建议清单（{(reviewData?.issues || []).length}）
                </div>
                {(reviewData?.issues || []).length === 0 ? (
                  <div style={{ fontSize: 'var(--fs-12)', color: 'var(--ok)' }}>未发现阻断性设计问题</div>
                ) : (
                  reviewData.issues.map((issue) => (
                    <div
                      key={issue.id}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 'var(--r-md)',
                        border: '1px solid var(--line)',
                        background: issue.severity === 'error' ? 'var(--err-soft)' : 'var(--warn-soft)',
                        fontSize: 'var(--fs-11)',
                      }}
                    >
                      {issue.message}
                    </div>
                  ))
                )}
              </section>
            </>
          )}

          {inspectorTab === 'handoff' && (
            <>
              <div style={{ fontSize: 'var(--fs-12)', color: 'var(--text-3)' }}>
                无损导出可直接演示、印刷或交给研发落地的标准工程产物。
              </div>
              <div style={{ display: 'grid', gap: 8 }}>
                {HANDOFF_FORMATS.map((fmt) => (
                  <button
                    key={fmt.id}
                    type="button"
                    disabled={!artifact || Boolean(busyAction)}
                    onClick={() => handleExport(fmt.id)}
                    style={{
                      textAlign: 'left',
                      padding: '10px 12px',
                      borderRadius: 'var(--r-md)',
                      border: '1px solid var(--line)',
                      background: 'var(--surface)',
                      color: 'var(--text)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                    }}
                  >
                    <ZwIcon name={fmt.icon} size={16} />
                    <div style={{ display: 'grid', gap: 2 }}>
                      <b style={{ fontSize: 'var(--fs-12)' }}>
                        {busyAction === `export-${fmt.id}` ? '正在导出…' : fmt.label}
                      </b>
                      <span style={{ fontSize: 'var(--fs-11)', color: 'var(--text-3)' }}>{fmt.desc}</span>
                    </div>
                  </button>
                ))}
              </div>

              {lastExport && (
                <div
                  style={{
                    border: '1px solid var(--line-strong)',
                    borderRadius: 'var(--r-md)',
                    padding: 10,
                    background: 'var(--surface-2)',
                    display: 'grid',
                    gap: 6,
                    fontSize: 'var(--fs-11)',
                  }}
                >
                  <b>最近导出：{lastExport.fileName}</b>
                  <span className="zw-mono" style={{ wordBreak: 'break-all', color: 'var(--text-3)' }}>
                    {lastExport.outputPath}
                  </span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {lastExport.outputPath && (
                      <button
                        type="button"
                        className="zw-btn sm"
                        style={{ flex: 1 }}
                        onClick={() => resolveDesignApi()?.showInFolder?.(lastExport.outputPath)}
                      >
                        <ZwIcon name="folder-open" size={12} />
                        <span>打开目录</span>
                      </button>
                    )}
                    {lastExport.payload && (
                      <button type="button" className="zw-btn sm pri" style={{ flex: 1 }} onClick={handleCopyMcp}>
                        <ZwIcon name="copy" size={12} />
                        <span>复制 JSON</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
