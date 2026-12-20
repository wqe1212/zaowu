import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { ZwIcon } from '../Icons.jsx';
import visualCodeSync from '../../../shared/visual-code-sync.cjs';
import dtcgTokensMod from '../../../shared/dtcg-tokens.cjs';

const vcsExports = visualCodeSync?.default || visualCodeSync || {};
const {
  createDesignScene,
  compileSceneToCode,
  parseCodeToScene,
  applyDirectManipulation,
  applyDesignCommand,
} = vcsExports;

const dtcgExports = dtcgTokensMod?.default || dtcgTokensMod || {};
const {
  resolveDtcgTokens,
  toDtcgTokens,
} = dtcgExports;

const DEFAULT_TOKEN_BINDINGS = [
  { label: '主文本', ref: '{color.text}' },
  { label: '主品牌色', ref: '{color.primary}' },
  { label: '强调色', ref: '{color.accent}' },
  { label: '反白文字', ref: '{color.onPrimary}' },
  { label: '卡片表面', ref: '{color.surface}' },
  { label: '画布底色', ref: '{color.bg}' },
  { label: '描边色', ref: '{color.border}' },
];

const FALLBACK_CSS_BY_TOKEN = {
  'color.bg': 'var(--bg)',
  'color.surface': 'var(--surface)',
  'color.text': 'var(--text)',
  'color.textMuted': 'var(--text-muted, var(--text-2))',
  'color.primary': 'var(--accent)',
  'color.onPrimary': 'var(--text-on-ink)',
  'color.accent': 'var(--warm)',
  'color.border': 'var(--border, var(--line))',
};

const NODE_KIND_LABELS = {
  text: '文本',
  button: '按钮',
  rect: '容器',
  badge: '徽章',
  image: '图像',
  svg: '矢量',
};

function isDtcgFormat(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if (obj.color || obj.radius || obj.spacing || obj.typography) return true;
  return !obj.colors;
}

function normalizeDtcgInput(rawTokens) {
  if (!rawTokens || typeof rawTokens !== 'object') return {};
  if (isDtcgFormat(rawTokens)) return rawTokens;
  if (typeof toDtcgTokens === 'function') {
    return toDtcgTokens(rawTokens);
  }
  return rawTokens;
}

function resolveStyleValue(rawValue, resolvedFlat) {
  if (rawValue === undefined || rawValue === null) return undefined;
  if (typeof rawValue === 'number') return rawValue;
  const str = String(rawValue).trim();
  const refMatch = str.match(/^\{([^}]+)\}$/);
  if (!refMatch) return str;
  const tokenPath = refMatch[1];
  const entry = resolvedFlat?.[tokenPath];
  if (entry && entry.value !== undefined) {
    return entry.value;
  }
  const cssVarName = `--zw-dtcg-${tokenPath.replace(/\./g, '-')}`;
  const fallback = FALLBACK_CSS_BY_TOKEN[tokenPath] || 'currentColor';
  return `var(${cssVarName}, ${fallback})`;
}

function buildDtcgCssVariables(resolvedFlat) {
  const vars = {};
  if (!resolvedFlat || typeof resolvedFlat !== 'object') return vars;
  for (const [key, item] of Object.entries(resolvedFlat)) {
    if (!item || item.value === undefined) continue;
    vars[`--zw-dtcg-${key.replace(/\./g, '-')}`] = item.value;
  }
  return vars;
}

function collectColorTokenChoices(resolvedFlat) {
  const map = new Map();
  for (const item of DEFAULT_TOKEN_BINDINGS) {
    map.set(item.ref, item.label);
  }
  if (resolvedFlat && typeof resolvedFlat === 'object') {
    for (const [key, entry] of Object.entries(resolvedFlat)) {
      if (entry?.type === 'color' || key.startsWith('color.')) {
        const ref = `{${key}}`;
        if (!map.has(ref)) {
          map.set(ref, key.replace(/^color\./, ''));
        }
      }
    }
  }
  return Array.from(map.entries()).map(([ref, label]) => ({ ref, label }));
}

function buildFallbackScene(dtcg) {
  if (typeof createDesignScene === 'function') {
    return createDesignScene({
      id: 'scene_empty',
      title: '未命名画布',
      width: 960,
      height: 540,
      dtcgTokens: dtcg || {},
      nodes: [],
    });
  }
  return {
    id: 'scene_empty',
    title: '未命名画布',
    width: 960,
    height: 540,
    dtcgTokens: dtcg || {},
    nodes: [],
  };
}

function normalizeSvgMarkup(svgContent, width, height) {
  const raw = String(svgContent || '').trim();
  if (!raw) return '';
  if (/^<svg\b/i.test(raw)) return raw;
  const w = Math.max(1, Number(width) || 120);
  const h = Math.max(1, Number(height) || 120);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet">${raw}</svg>`;
}

export default function DirectManipulationCanvas({
  scene,
  dtcgTokens,
  onSceneChange,
  onUndo,
  onRedo,
  canUndo = false,
  canRedo = false,
}) {
  const effectiveDtcg = useMemo(
    () => normalizeDtcgInput(dtcgTokens || scene?.dtcgTokens),
    [dtcgTokens, scene?.dtcgTokens],
  );

  const activeScene = useMemo(() => {
    if (scene && Array.isArray(scene.nodes)) return scene;
    return buildFallbackScene(effectiveDtcg);
  }, [scene, effectiveDtcg]);

  const resolvedTokens = useMemo(() => {
    if (typeof resolveDtcgTokens !== 'function') {
      return { ok: true, flat: {} };
    }
    return resolveDtcgTokens(effectiveDtcg);
  }, [effectiveDtcg]);

  const resolvedFlat = resolvedTokens?.ok ? (resolvedTokens.flat || {}) : {};
  const stageCssVars = useMemo(() => buildDtcgCssVariables(resolvedFlat), [resolvedFlat]);
  const colorTokenChoices = useMemo(() => collectColorTokenChoices(resolvedFlat), [resolvedFlat]);

  const [selectedNodeId, setSelectedNodeId] = useState(null);
  const [zoom, setZoom] = useState(0.85);
  const [dragState, setDragState] = useState(null);

  const [editingNodeId, setEditingNodeId] = useState(null);
  const [editingText, setEditingText] = useState('');
  const editInputRef = useRef(null);

  const [commandInput, setCommandInput] = useState('');
  const [commandStatus, setCommandStatus] = useState(null);

  const [codeDrawerOpen, setCodeDrawerOpen] = useState(false);
  const [codeDraft, setCodeDraft] = useState('');
  const [isCodeDirty, setIsCodeDirty] = useState(false);
  const [codeErrors, setCodeErrors] = useState([]);
  const [copiedCode, setCopiedCode] = useState(false);

  const nodes = useMemo(
    () => (Array.isArray(activeScene.nodes) ? activeScene.nodes : []),
    [activeScene.nodes],
  );

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) || null,
    [nodes, selectedNodeId],
  );

  useEffect(() => {
    if (selectedNodeId && !nodes.some((n) => n.id === selectedNodeId)) {
      setSelectedNodeId(null);
    }
    if (editingNodeId && !nodes.some((n) => n.id === editingNodeId)) {
      setEditingNodeId(null);
      setEditingText('');
    }
  }, [nodes, selectedNodeId, editingNodeId]);

  // 场景变更时自动重编译离线明文 HTML/CSS/SVG 代码
  const compiledCode = useMemo(() => {
    if (typeof compileSceneToCode !== 'function') return '';
    try {
      return compileSceneToCode(activeScene, { dtcgTokens: effectiveDtcg });
    } catch {
      return '';
    }
  }, [activeScene, effectiveDtcg]);

  useEffect(() => {
    if (!isCodeDirty) {
      setCodeDraft(compiledCode);
      setCodeErrors([]);
    }
  }, [compiledCode, isCodeDirty]);

  useEffect(() => {
    if (editingNodeId && editInputRef.current) {
      editInputRef.current.focus();
      if (typeof editInputRef.current.select === 'function') {
        editInputRef.current.select();
      }
    }
  }, [editingNodeId]);

  const commitManipulation = useCallback(
    (nodeId, patch) => {
      if (!nodeId || typeof applyDirectManipulation !== 'function') return;
      const nextScene = applyDirectManipulation(activeScene, { nodeId, patch });
      if (nextScene && nextScene !== activeScene) {
        setIsCodeDirty(false);
        onSceneChange?.(nextScene);
      }
    },
    [activeScene, onSceneChange],
  );

  const handleNodePointerDown = useCallback(
    (e, node) => {
      if (e.button !== 0) return;
      if (editingNodeId === node.id) return;
      e.stopPropagation();
      setSelectedNodeId(node.id);
      setCommandStatus(null);
      if (typeof e.currentTarget?.setPointerCapture === 'function') {
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // 忽略合成事件或非激活指针的捕获异常
        }
      }
      setDragState({
        nodeId: node.id,
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        originX: Number(node.x) || 0,
        originY: Number(node.y) || 0,
        dx: 0,
        dy: 0,
      });
    },
    [editingNodeId],
  );

  const handleNodePointerMove = useCallback(
    (e, node) => {
      if (!dragState || dragState.nodeId !== node.id || dragState.pointerId !== e.pointerId) {
        return;
      }
      const scale = zoom > 0 ? zoom : 1;
      const dx = Math.round((e.clientX - dragState.startClientX) / scale);
      const dy = Math.round((e.clientY - dragState.startClientY) / scale);
      if (dx !== dragState.dx || dy !== dragState.dy) {
        setDragState((prev) => (prev ? { ...prev, dx, dy } : null));
      }
    },
    [dragState, zoom],
  );

  const finishPointerDrag = useCallback(
    (e, node) => {
      if (!dragState || dragState.nodeId !== node.id || dragState.pointerId !== e.pointerId) {
        return;
      }
      if (typeof e.currentTarget?.releasePointerCapture === 'function') {
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          // 忽略未捕获状态释放异常
        }
      }
      const { dx, dy, originX, originY } = dragState;
      setDragState(null);
      if (dx !== 0 || dy !== 0) {
        commitManipulation(node.id, {
          x: Math.round(originX + dx),
          y: Math.round(originY + dy),
        });
      }
    },
    [dragState, commitManipulation],
  );

  const handleNodeDoubleClick = useCallback((e, node) => {
    e.stopPropagation();
    const editableKind = node.kind === 'text' || node.kind === 'button' || node.kind === 'badge' || node.kind === 'rect';
    if (!editableKind) return;
    setSelectedNodeId(node.id);
    setDragState(null);
    setEditingNodeId(node.id);
    setEditingText(String(node.text ?? ''));
  }, []);

  const commitInlineText = useCallback(() => {
    if (!editingNodeId) return;
    const targetNode = nodes.find((n) => n.id === editingNodeId);
    const nextText = editingText;
    setEditingNodeId(null);
    if (targetNode && nextText !== String(targetNode.text ?? '')) {
      commitManipulation(targetNode.id, { text: nextText });
    }
  }, [editingNodeId, editingText, nodes, commitManipulation]);

  const cancelInlineText = useCallback(() => {
    setEditingNodeId(null);
    setEditingText('');
  }, []);

  const handleInlineKeyDown = useCallback(
    (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelInlineText();
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        commitInlineText();
      }
    },
    [cancelInlineText, commitInlineText],
  );

  const handleStylePatch = useCallback(
    (key, value) => {
      if (!selectedNode) return;
      commitManipulation(selectedNode.id, {
        style: {
          ...(selectedNode.style || {}),
          [key]: value,
        },
      });
    },
    [selectedNode, commitManipulation],
  );

  const handleNumericPositionChange = useCallback(
    (axis, raw) => {
      if (!selectedNode) return;
      const num = Number(raw);
      if (!Number.isFinite(num)) return;
      commitManipulation(selectedNode.id, { [axis]: Math.round(num) });
    },
    [selectedNode, commitManipulation],
  );

  const handleRunDesignCommand = useCallback(
    (e) => {
      e?.preventDefault?.();
      const instruction = commandInput.trim();
      if (!instruction || !selectedNode || typeof applyDesignCommand !== 'function') return;
      const res = applyDesignCommand(activeScene, {
        nodeId: selectedNode.id,
        instruction,
      });
      if (res?.ok && res.scene) {
        setIsCodeDirty(false);
        setCommandInput('');
        setCommandStatus({ ok: true, text: '已应用指令微调' });
        onSceneChange?.(res.scene);
      } else {
        const msg = (res?.errors && res.errors.join('；')) || res?.message || '指令未能识别或执行失败';
        setCommandStatus({ ok: false, text: msg });
      }
    },
    [commandInput, selectedNode, activeScene, onSceneChange],
  );

  const handleSyncCodeToCanvas = useCallback(() => {
    if (typeof parseCodeToScene !== 'function') return;
    const res = parseCodeToScene(codeDraft);
    if (res?.ok && res.scene) {
      setCodeErrors([]);
      setIsCodeDirty(false);
      onSceneChange?.(res.scene);
    } else {
      const errs = Array.isArray(res?.errors) && res.errors.length > 0
        ? res.errors
        : ['HTML/CSS 解析失败，请检查标签与 data-zw-node 属性结构'];
      setCodeErrors(errs);
    }
  }, [codeDraft, onSceneChange]);

  const handleResetCodeFromScene = useCallback(() => {
    setIsCodeDirty(false);
    setCodeDraft(compiledCode);
    setCodeErrors([]);
  }, [compiledCode]);

  const handleCopyCode = useCallback(async () => {
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(codeDraft);
      }
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1600);
    } catch {
      setCopiedCode(false);
    }
  }, [codeDraft]);

  const stageWidth = Math.max(240, Number(activeScene.width) || 960);
  const stageHeight = Math.max(180, Number(activeScene.height) || 540);
  const stageBg = resolveStyleValue('{color.bg}', resolvedFlat) || 'var(--bg)';

  const renderNodeContent = (node) => {
    const style = node.style || {};
    const isEditing = editingNodeId === node.id;
    const resolvedColor = resolveStyleValue(style.color, resolvedFlat);
    const resolvedBg = resolveStyleValue(style.background, resolvedFlat);
    const resolvedBorder = resolveStyleValue(style.border, resolvedFlat);

    const commonTextStyle = {
      fontSize: style.fontSize ? `${Number(style.fontSize)}px` : undefined,
      fontWeight: style.fontWeight || undefined,
      color: resolvedColor || 'var(--text)',
      textAlign: style.textAlign || undefined,
      lineHeight: style.lineHeight || 1.3,
      fontFamily: 'inherit',
    };

    if (isEditing) {
      return (
        <textarea
          ref={editInputRef}
          value={editingText}
          onChange={(e) => setEditingText(e.target.value)}
          onBlur={commitInlineText}
          onKeyDown={handleInlineKeyDown}
          onPointerDown={(e) => e.stopPropagation()}
          aria-label={`编辑 ${node.name || node.id} 文本`}
          style={{
            ...commonTextStyle,
            width: '100%',
            height: '100%',
            margin: 0,
            padding: '2px 4px',
            border: '1px solid var(--accent)',
            borderRadius: 'var(--r-sm)',
            background: 'var(--surface)',
            color: 'var(--text)',
            outline: 'none',
            resize: 'none',
            boxSizing: 'border-box',
          }}
        />
      );
    }

    if (node.kind === 'svg') {
      const markup = normalizeSvgMarkup(node.svgContent, node.width, node.height);
      return (
        <div
          style={{ width: '100%', height: '100%', pointerEvents: 'none' }}
          dangerouslySetInnerHTML={{ __html: markup }}
        />
      );
    }

    if (node.kind === 'image') {
      const src = node.src || node.imageUrl || node.url || '';
      const radius = style.borderRadius !== undefined ? `${Number(style.borderRadius)}px` : 'var(--r-md)';
      if (src) {
        return (
          <img
            src={src}
            alt={node.name || node.text || '设计图像'}
            draggable={false}
            style={{
              width: '100%',
              height: '100%',
              objectFit: style.objectFit || 'cover',
              borderRadius: radius,
              display: 'block',
              pointerEvents: 'none',
            }}
          />
        );
      }
      return (
        <div
          style={{
            width: '100%',
            height: '100%',
            borderRadius: radius,
            border: '1px dashed var(--line-strong)',
            background: 'var(--surface-2)',
            color: 'var(--text-muted, var(--text-2))',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '6px',
            fontSize: 'var(--fs-12)',
            pointerEvents: 'none',
          }}
        >
          <ZwIcon name="image" size={18} />
          <span>{node.name || '图像占位'}</span>
        </div>
      );
    }

    if (node.kind === 'button') {
      return (
        <div
          style={{
            width: '100%',
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '0 14px',
            boxSizing: 'border-box',
            background: resolvedBg || 'var(--accent)',
            color: resolvedColor || 'var(--text-on-ink)',
            borderRadius: style.borderRadius !== undefined ? `${Number(style.borderRadius)}px` : 'var(--r-md)',
            border: resolvedBorder || 'none',
            fontSize: style.fontSize ? `${Number(style.fontSize)}px` : 'var(--fs-14)',
            fontWeight: style.fontWeight || 600,
            userSelect: 'none',
            pointerEvents: 'none',
          }}
        >
          {node.text || '按钮'}
        </div>
      );
    }

    if (node.kind === 'badge') {
      return (
        <div
          style={{
            width: '100%',
            height: '100%',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '2px 10px',
            boxSizing: 'border-box',
            background: resolvedBg || 'var(--accent-soft)',
            color: resolvedColor || 'var(--accent)',
            borderRadius: style.borderRadius !== undefined ? `${Number(style.borderRadius)}px` : 'var(--r-pill)',
            border: resolvedBorder || '1px solid var(--border, var(--line))',
            fontSize: style.fontSize ? `${Number(style.fontSize)}px` : 'var(--fs-12)',
            fontWeight: style.fontWeight || 600,
            userSelect: 'none',
            pointerEvents: 'none',
          }}
        >
          {node.text || '徽章'}
        </div>
      );
    }

    if (node.kind === 'rect') {
      return (
        <div
          style={{
            width: '100%',
            height: '100%',
            boxSizing: 'border-box',
            background: resolvedBg || 'var(--surface)',
            color: resolvedColor || 'var(--text)',
            borderRadius: style.borderRadius !== undefined ? `${Number(style.borderRadius)}px` : 'var(--r-md)',
            border: resolvedBorder || '1px solid var(--border, var(--line))',
            padding: '10px 12px',
            fontSize: style.fontSize ? `${Number(style.fontSize)}px` : 'var(--fs-13)',
            userSelect: 'none',
            pointerEvents: 'none',
            overflow: 'hidden',
          }}
        >
          {node.text || ''}
        </div>
      );
    }

    return (
      <div
        style={{
          ...commonTextStyle,
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          background: resolvedBg || 'transparent',
          borderRadius: style.borderRadius !== undefined ? `${Number(style.borderRadius)}px` : undefined,
          userSelect: 'none',
          pointerEvents: 'none',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
        }}
      >
        {node.text || ''}
      </div>
    );
  };

  const buttonBaseStyle = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    height: '28px',
    padding: '0 10px',
    borderRadius: 'var(--r-sm)',
    border: '1px solid var(--border, var(--line))',
    background: 'var(--surface-2)',
    color: 'var(--text)',
    fontSize: 'var(--fs-12)',
    fontFamily: 'inherit',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };

  return (
    <div
      className="zw-dm-root"
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        minHeight: 0,
        background: 'var(--bg)',
        color: 'var(--text)',
        fontFamily: 'var(--zw-font)',
        overflow: 'hidden',
      }}
    >
      {/* 极简顶栏 */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          height: '44px',
          padding: '0 14px',
          background: 'var(--surface)',
          borderBottom: '1px solid var(--border, var(--line))',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
          <ZwIcon name="layers" size={15} />
          <span
            style={{
              fontSize: 'var(--fs-13)',
              fontWeight: 600,
              color: 'var(--text)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {activeScene.title || '直接操控精修画布'}
          </span>
          <span
            style={{
              fontSize: 'var(--fs-11)',
              fontFamily: 'var(--zw-font-mono)',
              color: 'var(--text-muted, var(--text-2))',
              background: 'var(--surface-2)',
              border: '1px solid var(--border, var(--line))',
              borderRadius: 'var(--r-pill)',
              padding: '2px 8px',
            }}
          >
            {stageWidth} x {stageHeight}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.1).toFixed(2))))}
            title="缩小画布"
            aria-label="缩小画布"
            style={buttonBaseStyle}
          >
            <ZwIcon name="zoom-out" size={13} />
          </button>
          <span
            style={{
              minWidth: '44px',
              textAlign: 'center',
              fontSize: 'var(--fs-11)',
              fontFamily: 'var(--zw-font-mono)',
              color: 'var(--text-muted, var(--text-2))',
            }}
          >
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(1.6, Number((z + 0.1).toFixed(2))))}
            title="放大画布"
            aria-label="放大画布"
            style={buttonBaseStyle}
          >
            <ZwIcon name="zoom-in" size={13} />
          </button>

          <span
            style={{
              width: '1px',
              height: '16px',
              background: 'var(--border, var(--line))',
              margin: '0 2px',
            }}
          />

          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            title="撤销"
            aria-label="撤销"
            style={{
              ...buttonBaseStyle,
              opacity: canUndo ? 1 : 0.45,
              cursor: canUndo ? 'pointer' : 'not-allowed',
            }}
          >
            <ZwIcon name="rotate-ccw" size={13} />
            <span>撤销</span>
          </button>
          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo}
            title="重做"
            aria-label="重做"
            style={{
              ...buttonBaseStyle,
              opacity: canRedo ? 1 : 0.45,
              cursor: canRedo ? 'pointer' : 'not-allowed',
            }}
          >
            <ZwIcon name="rotate-cw" size={13} />
            <span>重做</span>
          </button>

          <button
            type="button"
            onClick={() => setCodeDrawerOpen((prev) => !prev)}
            aria-pressed={codeDrawerOpen}
            style={{
              ...buttonBaseStyle,
              background: codeDrawerOpen ? 'var(--accent-soft)' : 'var(--surface-2)',
              color: codeDrawerOpen ? 'var(--accent)' : 'var(--text)',
              borderColor: codeDrawerOpen ? 'var(--accent)' : 'var(--border, var(--line))',
              fontWeight: codeDrawerOpen ? 600 : 500,
            }}
          >
            <ZwIcon name="code-xml" size={13} />
            <span>{codeDrawerOpen ? '收起代码' : '双向代码'}</span>
          </button>
        </div>
      </header>

      {/* 主体：画布区 + 按需展开的双向代码抽屉 */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          overflow: 'hidden',
        }}
      >
        {/* 画布舞台工作区 */}
        <div
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          <div
            onPointerDown={() => {
              if (editingNodeId) commitInlineText();
              setSelectedNodeId(null);
              setCommandStatus(null);
            }}
            style={{
              flex: 1,
              minHeight: 0,
              overflow: 'auto',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '28px',
              background: 'var(--surface-2)',
            }}
          >
            <div
              data-zw-stage="true"
              style={{
                ...stageCssVars,
                position: 'relative',
                width: `${stageWidth}px`,
                height: `${stageHeight}px`,
                transform: `scale(${zoom})`,
                transformOrigin: 'center center',
                background: stageBg,
                border: '1px solid var(--border, var(--line-strong))',
                borderRadius: 'var(--r-lg)',
                boxShadow: 'var(--shadow-lg)',
                overflow: 'hidden',
                flexShrink: 0,
              }}
            >
              {nodes.length === 0 && (
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '8px',
                    color: 'var(--text-muted, var(--text-2))',
                    fontSize: 'var(--fs-13)',
                    pointerEvents: 'none',
                  }}
                >
                  <ZwIcon name="layers" size={22} />
                  <span>当前场景暂无图层，可通过源码同步或对话指令创建</span>
                </div>
              )}

              {nodes.map((node) => {
                const isSelected = selectedNodeId === node.id;
                const isDragging = dragState?.nodeId === node.id;
                const isEditing = editingNodeId === node.id;
                const renderX = (Number(node.x) || 0) + (isDragging ? dragState.dx : 0);
                const renderY = (Number(node.y) || 0) + (isDragging ? dragState.dy : 0);
                const w = Number(node.width) || 120;
                const h = Number(node.height) || 40;

                return (
                  <div
                    key={node.id}
                    data-zw-node={node.id}
                    onPointerDown={(e) => handleNodePointerDown(e, node)}
                    onPointerMove={(e) => handleNodePointerMove(e, node)}
                    onPointerUp={(e) => finishPointerDrag(e, node)}
                    onPointerCancel={(e) => finishPointerDrag(e, node)}
                    onDoubleClick={(e) => handleNodeDoubleClick(e, node)}
                    style={{
                      position: 'absolute',
                      left: `${renderX}px`,
                      top: `${renderY}px`,
                      width: `${w}px`,
                      height: `${h}px`,
                      cursor: isEditing ? 'text' : isDragging ? 'grabbing' : 'grab',
                      outline: isSelected ? '2px solid var(--accent)' : '1px solid transparent',
                      outlineOffset: '2px',
                      borderRadius: 'var(--r-sm)',
                      boxSizing: 'border-box',
                      touchAction: 'none',
                    }}
                  >
                    {renderNodeContent(node)}

                    {isSelected && !isEditing && (
                      <div
                        style={{
                          position: 'absolute',
                          left: 0,
                          top: '-22px',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          padding: '1px 7px',
                          borderRadius: 'var(--r-sm)',
                          background: 'var(--accent)',
                          color: 'var(--text-on-ink)',
                          fontSize: 'var(--fs-11)',
                          fontFamily: 'var(--zw-font-mono)',
                          whiteSpace: 'nowrap',
                          pointerEvents: 'none',
                        }}
                      >
                        <span>{node.name || node.id}</span>
                        <span>
                          {renderX},{renderY}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* 选中节点后按需出现的极简精修属性条 */}
          {selectedNode && (
            <div
              onPointerDown={(e) => e.stopPropagation()}
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: '10px',
                padding: '8px 14px',
                background: 'var(--surface)',
                borderTop: '1px solid var(--border, var(--line))',
                boxShadow: 'var(--shadow-sm)',
                flexShrink: 0,
              }}
            >
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '3px 8px',
                  borderRadius: 'var(--r-sm)',
                  background: 'var(--accent-soft)',
                  color: 'var(--accent)',
                  fontSize: 'var(--fs-12)',
                  fontWeight: 600,
                }}
              >
                <ZwIcon name="sliders-horizontal" size={12} />
                <span>{selectedNode.name || selectedNode.id}</span>
                <span style={{ opacity: 0.75, fontWeight: 400 }}>
                  {NODE_KIND_LABELS[selectedNode.kind] || selectedNode.kind}
                </span>
              </div>

              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  fontSize: 'var(--fs-12)',
                  color: 'var(--text-muted, var(--text-2))',
                }}
              >
                <span>X</span>
                <input
                  type="number"
                  value={Math.round(Number(selectedNode.x) || 0)}
                  onChange={(e) => handleNumericPositionChange('x', e.target.value)}
                  style={{
                    width: '60px',
                    height: '26px',
                    padding: '0 6px',
                    borderRadius: 'var(--r-sm)',
                    border: '1px solid var(--border, var(--line-strong))',
                    background: 'var(--surface-2)',
                    color: 'var(--text)',
                    fontFamily: 'var(--zw-font-mono)',
                    fontSize: 'var(--fs-12)',
                  }}
                />
              </label>

              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  fontSize: 'var(--fs-12)',
                  color: 'var(--text-muted, var(--text-2))',
                }}
              >
                <span>Y</span>
                <input
                  type="number"
                  value={Math.round(Number(selectedNode.y) || 0)}
                  onChange={(e) => handleNumericPositionChange('y', e.target.value)}
                  style={{
                    width: '60px',
                    height: '26px',
                    padding: '0 6px',
                    borderRadius: 'var(--r-sm)',
                    border: '1px solid var(--border, var(--line-strong))',
                    background: 'var(--surface-2)',
                    color: 'var(--text)',
                    fontFamily: 'var(--zw-font-mono)',
                    fontSize: 'var(--fs-12)',
                  }}
                />
              </label>

              {(selectedNode.kind === 'text' || selectedNode.kind === 'button' || selectedNode.kind === 'badge' || selectedNode.kind === 'rect') && (
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: 'var(--fs-12)',
                    color: 'var(--text-muted, var(--text-2))',
                  }}
                >
                  <ZwIcon name="type" size={12} />
                  <span>字号</span>
                  <input
                    type="number"
                    min={10}
                    max={140}
                    value={Number(selectedNode.style?.fontSize) || 14}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val) && val > 0) handleStylePatch('fontSize', val);
                    }}
                    style={{
                      width: '56px',
                      height: '26px',
                      padding: '0 6px',
                      borderRadius: 'var(--r-sm)',
                      border: '1px solid var(--border, var(--line-strong))',
                      background: 'var(--surface-2)',
                      color: 'var(--text)',
                      fontFamily: 'var(--zw-font-mono)',
                      fontSize: 'var(--fs-12)',
                    }}
                  />
                </label>
              )}

              {(selectedNode.kind === 'button' || selectedNode.kind === 'rect' || selectedNode.kind === 'badge' || selectedNode.kind === 'image') && (
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: 'var(--fs-12)',
                    color: 'var(--text-muted, var(--text-2))',
                  }}
                >
                  <span>圆角</span>
                  <input
                    type="number"
                    min={0}
                    max={200}
                    value={Number(selectedNode.style?.borderRadius) || 0}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val) && val >= 0) handleStylePatch('borderRadius', val);
                    }}
                    style={{
                      width: '54px',
                      height: '26px',
                      padding: '0 6px',
                      borderRadius: 'var(--r-sm)',
                      border: '1px solid var(--border, var(--line-strong))',
                      background: 'var(--surface-2)',
                      color: 'var(--text)',
                      fontFamily: 'var(--zw-font-mono)',
                      fontSize: 'var(--fs-12)',
                    }}
                  />
                </label>
              )}

              {selectedNode.kind !== 'svg' && selectedNode.kind !== 'image' && (
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: 'var(--fs-12)',
                    color: 'var(--text-muted, var(--text-2))',
                  }}
                >
                  <ZwIcon name="palette" size={12} />
                  <span>{selectedNode.kind === 'text' ? '文字令牌' : '填充令牌'}</span>
                  <select
                    value={
                      selectedNode.kind === 'text'
                        ? String(selectedNode.style?.color || '{color.text}')
                        : String(selectedNode.style?.background || '{color.primary}')
                    }
                    onChange={(e) =>
                      handleStylePatch(
                        selectedNode.kind === 'text' ? 'color' : 'background',
                        e.target.value,
                      )
                    }
                    style={{
                      height: '26px',
                      padding: '0 8px',
                      borderRadius: 'var(--r-sm)',
                      border: '1px solid var(--border, var(--line-strong))',
                      background: 'var(--surface-2)',
                      color: 'var(--text)',
                      fontSize: 'var(--fs-12)',
                      fontFamily: 'inherit',
                    }}
                  >
                    {colorTokenChoices.map((opt) => (
                      <option key={opt.ref} value={opt.ref}>
                        {opt.label} ({opt.ref})
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <form
                onSubmit={handleRunDesignCommand}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  flex: '1 1 220px',
                  minWidth: '200px',
                }}
              >
                <input
                  type="text"
                  value={commandInput}
                  onChange={(e) => setCommandInput(e.target.value)}
                  placeholder="一句话微调（如：圆角更柔和，改用强调色）"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    height: '26px',
                    padding: '0 10px',
                    borderRadius: 'var(--r-sm)',
                    border: '1px solid var(--border, var(--line-strong))',
                    background: 'var(--surface-2)',
                    color: 'var(--text)',
                    fontSize: 'var(--fs-12)',
                    fontFamily: 'inherit',
                    outline: 'none',
                  }}
                />
                <button
                  type="submit"
                  disabled={!commandInput.trim()}
                  style={{
                    ...buttonBaseStyle,
                    height: '26px',
                    background: commandInput.trim() ? 'var(--accent)' : 'var(--surface-2)',
                    color: commandInput.trim() ? 'var(--text-on-ink)' : 'var(--text-muted, var(--text-2))',
                    borderColor: commandInput.trim() ? 'var(--accent)' : 'var(--border, var(--line))',
                    cursor: commandInput.trim() ? 'pointer' : 'not-allowed',
                  }}
                >
                  <ZwIcon name="sparkles" size={12} />
                  <span>微调</span>
                </button>
              </form>

              {commandStatus && (
                <span
                  style={{
                    fontSize: 'var(--fs-11)',
                    color: commandStatus.ok ? 'var(--ok)' : 'var(--err)',
                  }}
                >
                  {commandStatus.text}
                </span>
              )}
            </div>
          )}
        </div>

        {/* 按需展开的双向代码同步抽屉 */}
        {codeDrawerOpen && (
          <aside
            aria-label="明文 HTML/CSS/SVG 双向代码同步"
            style={{
              width: '400px',
              maxWidth: '48%',
              display: 'flex',
              flexDirection: 'column',
              background: 'var(--surface)',
              borderLeft: '1px solid var(--border, var(--line-strong))',
              minHeight: 0,
              flexShrink: 0,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                padding: '10px 12px',
                borderBottom: '1px solid var(--border, var(--line))',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <ZwIcon name="code-xml" size={14} />
                <span style={{ fontSize: 'var(--fs-12)', fontWeight: 600 }}>
                  明文 HTML/CSS/SVG 代码
                </span>
                <span
                  style={{
                    fontSize: 'var(--fs-11)',
                    padding: '1px 6px',
                    borderRadius: 'var(--r-pill)',
                    background: isCodeDirty ? 'var(--warn-soft)' : 'var(--ok-soft)',
                    color: isCodeDirty ? 'var(--warn)' : 'var(--ok)',
                  }}
                >
                  {isCodeDirty ? '待同步' : '已同步'}
                </span>
              </div>
              <button
                type="button"
                onClick={handleCopyCode}
                style={buttonBaseStyle}
                title="复制明文代码"
              >
                <ZwIcon name={copiedCode ? 'check' : 'copy'} size={12} />
                <span>{copiedCode ? '已复制' : '复制'}</span>
              </button>
            </div>

            <textarea
              value={codeDraft}
              onChange={(e) => {
                setCodeDraft(e.target.value);
                setIsCodeDirty(true);
              }}
              spellCheck={false}
              aria-label="HTML/CSS/SVG 源码编辑器"
              style={{
                flex: 1,
                minHeight: 0,
                width: '100%',
                padding: '12px',
                border: 'none',
                outline: 'none',
                resize: 'none',
                boxSizing: 'border-box',
                background: 'var(--surface-2)',
                color: 'var(--text)',
                fontFamily: 'var(--zw-font-mono)',
                fontSize: 'var(--fs-12)',
                lineHeight: 1.55,
              }}
            />

            {codeErrors.length > 0 && (
              <div
                role="alert"
                style={{
                  padding: '8px 12px',
                  background: 'var(--err-soft)',
                  color: 'var(--err)',
                  borderTop: '1px solid var(--border, var(--line))',
                  fontSize: 'var(--fs-12)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 600 }}>
                  <ZwIcon name="triangle-alert" size={13} />
                  <span>源码解析错误</span>
                </div>
                {codeErrors.map((errMsg, idx) => (
                  <div key={idx}>{errMsg}</div>
                ))}
              </div>
            )}

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                padding: '10px 12px',
                borderTop: '1px solid var(--border, var(--line))',
                background: 'var(--surface)',
              }}
            >
              <button
                type="button"
                onClick={handleResetCodeFromScene}
                disabled={!isCodeDirty}
                style={{
                  ...buttonBaseStyle,
                  opacity: isCodeDirty ? 1 : 0.5,
                  cursor: isCodeDirty ? 'pointer' : 'not-allowed',
                }}
              >
                重置为画布源码
              </button>
              <button
                type="button"
                onClick={handleSyncCodeToCanvas}
                style={{
                  ...buttonBaseStyle,
                  background: 'var(--accent)',
                  color: 'var(--text-on-ink)',
                  borderColor: 'var(--accent)',
                  fontWeight: 600,
                }}
              >
                <ZwIcon name="refresh-cw" size={12} />
                <span>同步回画布</span>
              </button>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
