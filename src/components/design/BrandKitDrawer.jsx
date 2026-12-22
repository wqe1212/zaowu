import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { ZwIcon } from '../Icons.jsx';
import designTokenContractMod from '../../../shared/design-token-contract.cjs';

const dtc = designTokenContractMod?.default || designTokenContractMod || {};
const {
  evaluateTokenContract,
  normalizeTokens,
  serializeDesignMarkdown,
  parseDesignMarkdown,
  tokensToSubtitleStyle,
  getDefaultTokens,
} = dtc;

const GRADE_LABELS = {
  excellent: '优秀',
  usable: '可用',
  'needs-review': '待审',
  'needs-rebuild': '建议重构',
};

const COLOR_FIELDS = [
  { key: 'bg', label: '画布背景色' },
  { key: 'surface', label: '卡片表面色' },
  { key: 'border', label: '边框分隔线色' },
  { key: 'text', label: '主文本色' },
  { key: 'textMuted', label: '次要文本色' },
  { key: 'primary', label: '品牌主色' },
  { key: 'onPrimary', label: '主色反色文字' },
  { key: 'accent', label: '辅助强调色' },
];

const SECTION_TABS = [
  { id: 'colors', label: '色彩' },
  { id: 'type', label: '字体' },
  { id: 'layout', label: '圆角/间距' },
  { id: 'motion', label: '动效' },
  { id: 'video', label: '字幕安全区' },
];

function cloneNormalized(input) {
  const safeInput = input && typeof input === 'object' ? input : {};
  if (typeof normalizeTokens === 'function') {
    return normalizeTokens(safeInput);
  }
  if (typeof getDefaultTokens === 'function') {
    return getDefaultTokens();
  }
  return safeInput;
}

function cloneRawTokens(input) {
  if (!input || typeof input !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = { ...v };
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

/**
 * 项目级可编辑 Brand Kit / DESIGN.md 面板。
 * 支持基于真实原始 Token 的实时契约评分（A1/A2/B，不再用默认值注水）、
 * 可视化编辑六大维度与视频字幕安全区、切换编辑原始 DESIGN.md，
 * 并一键同步至全项目产物与分镜标题卡。
 */
export default function BrandKitDrawer({
  system = null,
  artifact = null,
  busy = false,
  onClose,
  onApplyTokens,
  onSyncBrandKit,
  onSyncBrandKitToStoryboard,
  onToast,
}) {
  const sourceRawTokens = system?.rawTokens || system?.tokens || artifact?.tokens || {};
  const [rawTokens, setRawTokens] = useState(() => cloneRawTokens(sourceRawTokens));
  const [viewMode, setViewMode] = useState('visual'); // 'visual' | 'markdown'
  const [sectionTab, setSectionTab] = useState('colors');
  const [markdownDraft, setMarkdownDraft] = useState('');
  const [markdownDirty, setMarkdownDirty] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const systemKey = system?.id || artifact?.designSystemId || artifact?.id || 'default';
  const draftTokens = useMemo(() => cloneNormalized(rawTokens), [rawTokens]);

  useEffect(() => {
    const incomingRaw = cloneRawTokens(system?.rawTokens || system?.tokens || artifact?.tokens || {});
    const normalized = cloneNormalized(incomingRaw);
    setRawTokens(incomingRaw);
    if (typeof serializeDesignMarkdown === 'function') {
      setMarkdownDraft(serializeDesignMarkdown({
        id: system?.id || 'project-brand-kit',
        name: system?.name || artifact?.designSystemName || '项目品牌规范',
        category: system?.category || '项目规范',
        brandTone: system?.brandTone || '克制、清晰、高可读性',
        description: system?.description || '统一约束 UI 活产物、HyperFrames 动效与分镜字幕安全区。',
        tokens: normalized,
      }));
    }
    setMarkdownDirty(false);
  }, [systemKey, system, artifact?.designSystemName, artifact?.tokens]);

  // 关键：直接针对未补全默认值的 rawTokens 评分，如实暴露缺失项，告别永远 100% 假满分
  const contract = useMemo(() => {
    if (typeof evaluateTokenContract !== 'function') {
      return {
        ok: false,
        score: 0,
        grade: 'needs-rebuild',
        recommendRebuild: true,
        layers: {
          A1: { valid: 0, total: 0, coverage: 0 },
          A2: { valid: 0, total: 0, coverage: 0 },
          B: { valid: 0, total: 0, coverage: 0 },
        },
        errors: [],
        warnings: [],
        contrast: { score: 0, passedCount: 0, totalCount: 0, checks: [] },
      };
    }
    return evaluateTokenContract(rawTokens);
  }, [rawTokens]);

  const subtitleStyle = useMemo(() => {
    if (typeof tokensToSubtitleStyle === 'function') {
      return tokensToSubtitleStyle(draftTokens);
    }
    return {
      safeZone: {
        topPct: draftTokens.videoSpec?.safeMarginTopPct ?? 10,
        bottomPct: draftTokens.videoSpec?.safeMarginBottomPct ?? 14,
        leftPct: draftTokens.videoSpec?.safeMarginSidePct ?? 6,
        rightPct: draftTokens.videoSpec?.safeMarginSidePct ?? 6,
      },
      subtitle: {
        fontFamily: draftTokens.videoSpec?.subtitleFont || '',
        fontSizePx: draftTokens.videoSpec?.subtitleSizePx ?? 42,
        color: draftTokens.videoSpec?.subtitleColor || '',
        backgroundColor: draftTokens.videoSpec?.subtitleBg || '',
        backgroundOpacity: draftTokens.videoSpec?.subtitleBgOpacity ?? 0.72,
        maxCharsPerLine: draftTokens.videoSpec?.maxCharsPerLine ?? 18,
        maxLines: draftTokens.videoSpec?.maxLines ?? 2,
      },
    };
  }, [draftTokens]);

  const updateField = useCallback((section, key, value) => {
    setRawTokens((prev) => {
      const nextRaw = {
        ...prev,
        [section]: {
          ...(prev[section] || {}),
          [key]: value,
        },
      };
      const normalized = cloneNormalized(nextRaw);
      onApplyTokens?.(normalized, { section, key, value, previewOnly: true });
      return nextRaw;
    });
    setMarkdownDirty(false);
  }, [onApplyTokens]);

  const syncMarkdownFromTokens = useCallback(() => {
    if (typeof serializeDesignMarkdown !== 'function') return;
    const md = serializeDesignMarkdown({
      id: system?.id || 'project-brand-kit',
      name: system?.name || artifact?.designSystemName || '项目品牌规范',
      category: system?.category || '项目规范',
      brandTone: system?.brandTone || '克制、清晰、高可读性',
      description: system?.description || '统一约束 UI 活产物、HyperFrames 动效与分镜字幕安全区。',
      tokens: draftTokens,
    });
    setMarkdownDraft(md);
    setMarkdownDirty(false);
  }, [system, artifact?.designSystemName, draftTokens]);

  const handleSwitchMode = useCallback((nextMode) => {
    if (nextMode === 'markdown' && !markdownDirty) {
      syncMarkdownFromTokens();
    }
    setViewMode(nextMode);
  }, [markdownDirty, syncMarkdownFromTokens]);

  const handleParseMarkdown = useCallback(() => {
    if (typeof parseDesignMarkdown !== 'function') return;
    try {
      const parsed = parseDesignMarkdown(markdownDraft);
      if (parsed?.tokens) {
        const nextRaw = cloneRawTokens(parsed.rawTokens || parsed.tokens);
        const normalized = cloneNormalized(nextRaw);
        setRawTokens(nextRaw);
        setMarkdownDirty(false);
        onApplyTokens?.(normalized, { source: 'markdown', previewOnly: true });
        onToast?.(`已从 DESIGN.md 解析 ${parsed.parsedSummary?.extractedColorCount ?? 0} 个色值`);
      }
    } catch (err) {
      onToast?.(String(err?.message || err || '解析 DESIGN.md 失败'), 'err');
    }
  }, [markdownDraft, onApplyTokens, onToast]);

  const handleCopyMarkdown = useCallback(async () => {
    const text = markdownDirty ? markdownDraft : (
      typeof serializeDesignMarkdown === 'function'
        ? serializeDesignMarkdown({
          id: system?.id || 'project-brand-kit',
          name: system?.name || artifact?.designSystemName || '项目品牌规范',
          tokens: draftTokens,
        })
        : markdownDraft
    );
    try {
      await navigator.clipboard.writeText(text);
      onToast?.('已复制 Brand Kit DESIGN.md');
    } catch {
      onToast?.('复制失败，请手动选中复制', 'err');
    }
  }, [markdownDirty, markdownDraft, system, artifact?.designSystemName, draftTokens, onToast]);

  const handleSyncAll = useCallback(async () => {
    const finalTokens = cloneNormalized(draftTokens);
    const finalSubtitleStyle = typeof tokensToSubtitleStyle === 'function'
      ? tokensToSubtitleStyle(finalTokens)
      : subtitleStyle;
    const finalMd = markdownDirty && markdownDraft.trim()
      ? markdownDraft
      : (typeof serializeDesignMarkdown === 'function'
        ? serializeDesignMarkdown({
          id: system?.id || 'project-brand-kit',
          name: system?.name || artifact?.designSystemName || '项目品牌规范',
          category: system?.category || '项目规范',
          brandTone: system?.brandTone || '克制、清晰、高可读性',
          tokens: finalTokens,
        })
        : markdownDraft);

    setSyncing(true);
    try {
      if (typeof onSyncBrandKit === 'function') {
        await onSyncBrandKit({
          tokens: finalTokens,
          rawTokens: cloneRawTokens(rawTokens),
          subtitleStyle: finalSubtitleStyle,
          designMd: finalMd,
          name: system?.name || artifact?.designSystemName || '项目品牌规范',
        });
      } else {
        onSyncBrandKitToStoryboard?.(finalTokens, finalSubtitleStyle);
      }
    } finally {
      setSyncing(false);
    }
  }, [
    draftTokens,
    rawTokens,
    subtitleStyle,
    markdownDirty,
    markdownDraft,
    system,
    artifact?.designSystemName,
    onSyncBrandKit,
    onSyncBrandKitToStoryboard,
  ]);

  const layerList = [
    { id: 'A1', label: 'A1 核心', data: contract.layers?.A1 },
    { id: 'A2', label: 'A2 结构', data: contract.layers?.A2 },
    { id: 'B', label: 'B 增强', data: contract.layers?.B },
  ];

  const safeTop = draftTokens.videoSpec?.safeMarginTopPct ?? 10;
  const safeBottom = draftTokens.videoSpec?.safeMarginBottomPct ?? 14;
  const safeSide = draftTokens.videoSpec?.safeMarginSidePct ?? 6;
  const subColor = draftTokens.videoSpec?.subtitleColor || draftTokens.colors?.onPrimary;
  const subBg = draftTokens.videoSpec?.subtitleBg || draftTokens.colors?.text;
  const subOpacity = draftTokens.videoSpec?.subtitleBgOpacity ?? 0.72;

  return (
    <aside className="zw-ds-drawer zw-ds-bk-drawer" data-testid="brand-kit-drawer">
      <div className="zw-ds-drawer-head">
        <b>Brand Kit · 品牌规范</b>
        <button type="button" className="zw-ds-icon-btn" onClick={onClose} aria-label="关闭 Brand Kit">
          <ZwIcon name="x" size={14} />
        </button>
      </div>

      <div className="zw-ds-drawer-body zw-ds-bk-body">
        {/* 有实际设计稿时展示完整契约评分卡；尚未生成作品前仅展示轻量令牌对比度健康条，避免未出图就显示 100/100 造成误解 */}
        {artifact ? (
          <section className="zw-ds-bk-score-card" data-grade={contract.grade}>
            <div className="zw-ds-bk-score-top">
              <div className="zw-ds-bk-score-num">
                <strong>{contract.score}</strong>
                <span>/ 100 规范一致度</span>
              </div>
              <span className={`zw-ds-bk-grade-badge is-${contract.grade}`}>
                {GRADE_LABELS[contract.grade] || contract.grade}
              </span>
            </div>

            <div className="zw-ds-bk-layers">
              {layerList.map((layer) => {
                const pct = Math.round((layer.data?.coverage ?? 0) * 100);
                return (
                  <div key={layer.id} className="zw-ds-bk-layer-row">
                    <span>{layer.label}</span>
                    <div className="zw-ds-dim-bar">
                      <span style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
                    </div>
                    <b>{pct}%</b>
                  </div>
                );
              })}
            </div>

            <div className="zw-ds-bk-contrast-line">
              <span>WCAG 对比度：{contract.contrast?.score ?? 0}%</span>
              <span>{contract.contrast?.passedCount ?? 0}/{contract.contrast?.totalCount ?? 0} 通过</span>
            </div>

            {(contract.errors?.length > 0 || contract.warnings?.length > 0) && (
              <div className="zw-ds-bk-notices">
                {contract.errors.slice(0, 2).map((err, idx) => (
                  <small key={`err-${idx}`} className="is-err">{err}</small>
                ))}
                {contract.warnings.slice(0, 2).map((warn, idx) => (
                  <small key={`warn-${idx}`} className="is-warn">{warn}</small>
                ))}
              </div>
            )}
          </section>
        ) : (
          <div className="zw-ds-bk-contrast-line" style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--surface-2)' }}>
            <span>预设色板 WCAG 对比度：{contract.contrast?.passedCount ?? 0}/{contract.contrast?.totalCount ?? 0} 达标</span>
            <span>生成设计稿后开启规范审计</span>
          </div>
        )}

        {/* 视图切换：可视化编辑 / DESIGN.md 源码 */}
        <div className="zw-ds-vp-group zw-ds-bk-mode-switch" role="group" aria-label="Brand Kit 编辑模式">
          <button
            type="button"
            className={`zw-ds-seg${viewMode === 'visual' ? ' is-on' : ''}`}
            onClick={() => handleSwitchMode('visual')}
          >
            可视化编辑
          </button>
          <button
            type="button"
            className={`zw-ds-seg${viewMode === 'markdown' ? ' is-on' : ''}`}
            onClick={() => handleSwitchMode('markdown')}
          >
            DESIGN.md 源码
          </button>
        </div>

        {viewMode === 'visual' ? (
          <>
            <div className="zw-ds-bk-section-tabs" role="tablist" aria-label="Brand Kit Token 维度">
              {SECTION_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={sectionTab === tab.id}
                  className={`zw-ds-bk-stab${sectionTab === tab.id ? ' is-on' : ''}`}
                  onClick={() => setSectionTab(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {sectionTab === 'colors' && (
              <div className="zw-ds-bk-fields">
                {COLOR_FIELDS.map((field) => {
                  const val = draftTokens.colors?.[field.key] || '';
                  return (
                    <label key={field.key} className="zw-ds-color-row">
                      <span>{field.label}</span>
                      <div className="zw-ds-color-inputs">
                        <input
                          type="color"
                          value={val}
                          aria-label={`${field.label} 取色器`}
                          onChange={(e) => updateField('colors', field.key, e.target.value.toUpperCase())}
                        />
                        <input
                          type="text"
                          className="zw-ds-mini-input"
                          value={val}
                          aria-label={`${field.label} 色值`}
                          onChange={(e) => updateField('colors', field.key, e.target.value.toUpperCase())}
                        />
                      </div>
                    </label>
                  );
                })}
              </div>
            )}

            {sectionTab === 'type' && (
              <div className="zw-ds-bk-fields">
                <label className="zw-ds-bk-field">
                  <span>无衬线字体栈 (fontSans)</span>
                  <input
                    type="text"
                    className="zw-ds-mini-input"
                    value={draftTokens.typography?.fontSans || ''}
                    onChange={(e) => updateField('typography', 'fontSans', e.target.value)}
                  />
                </label>
                <label className="zw-ds-bk-field">
                  <span>展示标题字体栈 (fontDisplay)</span>
                  <input
                    type="text"
                    className="zw-ds-mini-input"
                    value={draftTokens.typography?.fontDisplay || ''}
                    onChange={(e) => updateField('typography', 'fontDisplay', e.target.value)}
                  />
                </label>
                <label className="zw-ds-bk-field">
                  <span>等宽字体栈 (fontMono)</span>
                  <input
                    type="text"
                    className="zw-ds-mini-input"
                    value={draftTokens.typography?.fontMono || ''}
                    onChange={(e) => updateField('typography', 'fontMono', e.target.value)}
                  />
                </label>
                <label className="zw-ds-tweak-row">
                  <span>基准字号：{draftTokens.typography?.baseSize ?? 14}px</span>
                  <input
                    type="range"
                    min={12}
                    max={20}
                    step={1}
                    value={draftTokens.typography?.baseSize ?? 14}
                    onChange={(e) => updateField('typography', 'baseSize', Number(e.target.value))}
                  />
                </label>
                <label className="zw-ds-tweak-row">
                  <span>字阶比例：{draftTokens.typography?.scaleRatio ?? 1.25}</span>
                  <input
                    type="range"
                    min={1.12}
                    max={1.5}
                    step={0.01}
                    value={draftTokens.typography?.scaleRatio ?? 1.25}
                    onChange={(e) => updateField('typography', 'scaleRatio', Number(e.target.value))}
                  />
                </label>
                <label className="zw-ds-tweak-row">
                  <span>正文行高：{draftTokens.typography?.lineHeightBody ?? 1.6}</span>
                  <input
                    type="range"
                    min={1.2}
                    max={2.0}
                    step={0.05}
                    value={draftTokens.typography?.lineHeightBody ?? 1.6}
                    onChange={(e) => updateField('typography', 'lineHeightBody', Number(e.target.value))}
                  />
                </label>
              </div>
            )}

            {sectionTab === 'layout' && (
              <div className="zw-ds-bk-fields">
                <label className="zw-ds-tweak-row">
                  <span>小圆角 (sm)：{draftTokens.radius?.sm ?? 6}px</span>
                  <input
                    type="range"
                    min={0}
                    max={16}
                    step={1}
                    value={draftTokens.radius?.sm ?? 6}
                    onChange={(e) => updateField('radius', 'sm', Number(e.target.value))}
                  />
                </label>
                <label className="zw-ds-tweak-row">
                  <span>中圆角 (md)：{draftTokens.radius?.md ?? 10}px</span>
                  <input
                    type="range"
                    min={0}
                    max={24}
                    step={1}
                    value={draftTokens.radius?.md ?? 10}
                    onChange={(e) => updateField('radius', 'md', Number(e.target.value))}
                  />
                </label>
                <label className="zw-ds-tweak-row">
                  <span>大圆角 (lg)：{draftTokens.radius?.lg ?? 16}px</span>
                  <input
                    type="range"
                    min={0}
                    max={32}
                    step={1}
                    value={draftTokens.radius?.lg ?? 16}
                    onChange={(e) => updateField('radius', 'lg', Number(e.target.value))}
                  />
                </label>
                <label className="zw-ds-tweak-row">
                  <span>留白密度：{draftTokens.spacing?.density ?? 1}x</span>
                  <input
                    type="range"
                    min={0.75}
                    max={1.5}
                    step={0.05}
                    value={draftTokens.spacing?.density ?? 1}
                    onChange={(e) => updateField('spacing', 'density', Number(e.target.value))}
                  />
                </label>
                <label className="zw-ds-tweak-row">
                  <span>区块间距：{draftTokens.spacing?.sectionGap ?? 48}px</span>
                  <input
                    type="range"
                    min={16}
                    max={96}
                    step={4}
                    value={draftTokens.spacing?.sectionGap ?? 48}
                    onChange={(e) => updateField('spacing', 'sectionGap', Number(e.target.value))}
                  />
                </label>
              </div>
            )}

            {sectionTab === 'motion' && (
              <div className="zw-ds-bk-fields">
                <label className="zw-ds-tweak-row">
                  <span>快捷过渡：{draftTokens.motion?.durationFast ?? 160}ms</span>
                  <input
                    type="range"
                    min={80}
                    max={400}
                    step={10}
                    value={draftTokens.motion?.durationFast ?? 160}
                    onChange={(e) => updateField('motion', 'durationFast', Number(e.target.value))}
                  />
                </label>
                <label className="zw-ds-tweak-row">
                  <span>常规过渡：{draftTokens.motion?.durationBase ?? 280}ms</span>
                  <input
                    type="range"
                    min={150}
                    max={700}
                    step={10}
                    value={draftTokens.motion?.durationBase ?? 280}
                    onChange={(e) => updateField('motion', 'durationBase', Number(e.target.value))}
                  />
                </label>
                <label className="zw-ds-tweak-row">
                  <span>面板过渡：{draftTokens.motion?.durationPanel ?? 480}ms</span>
                  <input
                    type="range"
                    min={250}
                    max={900}
                    step={10}
                    value={draftTokens.motion?.durationPanel ?? 480}
                    onChange={(e) => updateField('motion', 'durationPanel', Number(e.target.value))}
                  />
                </label>
                <label className="zw-ds-bk-field">
                  <span>标准缓动曲线 (easeStandard)</span>
                  <input
                    type="text"
                    className="zw-ds-mini-input"
                    value={draftTokens.motion?.easeStandard || ''}
                    onChange={(e) => updateField('motion', 'easeStandard', e.target.value)}
                  />
                </label>
              </div>
            )}

            {sectionTab === 'video' && (
              <div className="zw-ds-bk-fields">
                <div className="zw-ds-bk-safezone-preview" aria-label="视频字幕安全区实时预览">
                  <div
                    className="zw-ds-bk-safezone-box"
                    style={{
                      top: `${safeTop}%`,
                      bottom: `${safeBottom}%`,
                      left: `${safeSide}%`,
                      right: `${safeSide}%`,
                    }}
                  >
                    <span
                      className="zw-ds-bk-subtitle-sample"
                      style={{
                        color: subColor,
                        backgroundColor: subBg,
                        opacity: subOpacity,
                        fontFamily: draftTokens.videoSpec?.subtitleFont || 'inherit',
                      }}
                    >
                      分镜字幕安全区预览
                    </span>
                  </div>
                </div>
                <label className="zw-ds-tweak-row">
                  <span>顶部安全区：{safeTop}%</span>
                  <input
                    type="range"
                    min={4}
                    max={20}
                    step={1}
                    value={safeTop}
                    onChange={(e) => updateField('videoSpec', 'safeMarginTopPct', Number(e.target.value))}
                  />
                </label>
                <label className="zw-ds-tweak-row">
                  <span>底部安全区：{safeBottom}%</span>
                  <input
                    type="range"
                    min={8}
                    max={28}
                    step={1}
                    value={safeBottom}
                    onChange={(e) => updateField('videoSpec', 'safeMarginBottomPct', Number(e.target.value))}
                  />
                </label>
                <label className="zw-ds-tweak-row">
                  <span>左右安全区：{safeSide}%</span>
                  <input
                    type="range"
                    min={4}
                    max={16}
                    step={1}
                    value={safeSide}
                    onChange={(e) => updateField('videoSpec', 'safeMarginSidePct', Number(e.target.value))}
                  />
                </label>
                <label className="zw-ds-tweak-row">
                  <span>字幕字号 (1080p)：{draftTokens.videoSpec?.subtitleSizePx ?? 42}px</span>
                  <input
                    type="range"
                    min={24}
                    max={72}
                    step={2}
                    value={draftTokens.videoSpec?.subtitleSizePx ?? 42}
                    onChange={(e) => updateField('videoSpec', 'subtitleSizePx', Number(e.target.value))}
                  />
                </label>
                <label className="zw-ds-color-row">
                  <span>字幕文字色</span>
                  <div className="zw-ds-color-inputs">
                    <input
                      type="color"
                      value={draftTokens.videoSpec?.subtitleColor || ''}
                      onChange={(e) => updateField('videoSpec', 'subtitleColor', e.target.value.toUpperCase())}
                    />
                    <input
                      type="text"
                      className="zw-ds-mini-input"
                      value={draftTokens.videoSpec?.subtitleColor || ''}
                      onChange={(e) => updateField('videoSpec', 'subtitleColor', e.target.value.toUpperCase())}
                    />
                  </div>
                </label>
                <label className="zw-ds-color-row">
                  <span>字幕底框色</span>
                  <div className="zw-ds-color-inputs">
                    <input
                      type="color"
                      value={draftTokens.videoSpec?.subtitleBg || ''}
                      onChange={(e) => updateField('videoSpec', 'subtitleBg', e.target.value.toUpperCase())}
                    />
                    <input
                      type="text"
                      className="zw-ds-mini-input"
                      value={draftTokens.videoSpec?.subtitleBg || ''}
                      onChange={(e) => updateField('videoSpec', 'subtitleBg', e.target.value.toUpperCase())}
                    />
                  </div>
                </label>
                <label className="zw-ds-tweak-row">
                  <span>底框不透明度：{Math.round(subOpacity * 100)}%</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={subOpacity}
                    onChange={(e) => updateField('videoSpec', 'subtitleBgOpacity', Number(e.target.value))}
                  />
                </label>
                <label className="zw-ds-tweak-row">
                  <span>单行最大字数：{draftTokens.videoSpec?.maxCharsPerLine ?? 18} 字</span>
                  <input
                    type="range"
                    min={10}
                    max={26}
                    step={1}
                    value={draftTokens.videoSpec?.maxCharsPerLine ?? 18}
                    onChange={(e) => updateField('videoSpec', 'maxCharsPerLine', Number(e.target.value))}
                  />
                </label>
              </div>
            )}
          </>
        ) : (
          <div className="zw-ds-bk-md-wrap">
            <textarea
              className="zw-ds-textarea zw-ds-bk-textarea"
              value={markdownDraft}
              aria-label="编辑 Brand Kit DESIGN.md"
              onChange={(e) => {
                setMarkdownDraft(e.target.value);
                setMarkdownDirty(true);
              }}
            />
            <div className="zw-ds-bk-md-actions">
              <button type="button" className="zw-btn sm ghost" onClick={handleParseMarkdown}>
                <ZwIcon name="refresh-cw" size={12} />
                <span>解析回可视化</span>
              </button>
              <button type="button" className="zw-btn sm ghost" onClick={handleCopyMarkdown}>
                <ZwIcon name="copy" size={12} />
                <span>复制源码</span>
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="zw-ds-bk-foot">
        <button
          type="button"
          className="zw-btn pri zw-ds-bk-sync-btn"
          disabled={busy || syncing}
          onClick={handleSyncAll}
          data-testid="brand-kit-sync-btn"
        >
          <ZwIcon name="refresh-cw" size={13} className={syncing ? 'zw-ds-spin' : ''} />
          <span>{syncing ? '正在同步规范…' : '同步至全项目产物与分镜标题卡'}</span>
        </button>
        <small className="zw-ds-muted">
          一键同步原型、Deck、海报、HyperFrames 动效及视频分镜字幕安全区（subtitleStyle）。
        </small>
      </div>
    </aside>
  );
}
