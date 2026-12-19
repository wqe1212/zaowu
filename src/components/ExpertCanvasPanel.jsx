import React, { useState, useEffect, useRef } from 'react';
import '@xyflow/react/dist/style.css';
import { ReactFlow, Background } from '@xyflow/react';
import { usePresence } from '../hooks/usePresence.js';
import { ZwIcon } from './Icons.jsx';
import ContextualHint from './ContextualHint.jsx';
import InspectorDrawer from './InspectorDrawer.jsx';
import SopFormBuilderPanel from './SopFormBuilderPanel.jsx';

export default function ExpertCanvasPanel({
  activeSop,
  activeItem,
  nodeTypes,
  flowNodes,
  flowEdges,
  onNodesChange,
  onEdgesChange,
  onConnect,
  onSelectNode,
  selectedNode,
  selectedNodeIndex = 0,
  openInspectorSignal = 0,
  openFormBuilderSignal = 0,
  runState,
  slots,
  uiPrefs,
  language = 'zh-CN',
  dirty,
  saving,
  maximized,
  isTriMode,
  canDrillInfinite,
  runRecords = [],
  onToggleMax,
  onClosePanel,
  onAddNodePreset,
  onAutoLayout,
  onAutoFixSop,
  onOpenWorkflowsDir,
  onSaveSop,
  onCloneSop,
  onOpenMarket,
  onImportLocalSop,
  onExportSop,
  onPublishToTeam,
  onShareToCommunity,
  onOpenFormRun,
  onStartRun,
  onCancelRun,
  onChangeNode,
  onUpdateSopInputs,
  onDeleteNode,
  onRerunFromNode,
  onRetryNodeWithOptions,
  onRunSingleNode,
  onDrillToInfinite,
  onSyncToInfinite,
  onToggleEdgeType,
  onDeleteEdge,
  onDuplicateNode,
  onOpenSettings,
  onShowToast,
  onDismissHint,
  onMuteHints,
}) {
  const [rfInstance, setRfInstance] = useState(null);
  const [zoomPct, setZoomPct] = useState(100);
  const [sopMenuOpen, setSopMenuOpen] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [ctxMenu, setCtxMenu] = useState(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [formBuilderOpen, setFormBuilderOpen] = useState(false);

  const isRunning = runState?.status === 'running' || runState?.status === 'waiting_review';
  const isEn = /^en(-|$)/i.test(String(language || uiPrefs?.language || ''));
  const tr = (zh, en) => (isEn ? en : zh);
  const validationErrors = activeItem && activeItem.ok === false ? (activeItem.errors || []) : [];

  const outputsMap = runState?.nodeOutputs || {};
  const finalVideoNode = runState?.status === 'completed'
    ? [...(activeSop?.nodes || [])].reverse().find((n) => outputsMap[n.id]?.mp4Path)
    : null;
  const finalFallbackNode = runState?.status === 'completed'
    ? [...(activeSop?.nodes || [])].reverse().find((n) => outputsMap[n.id])
    : null;
  const completedTargetNode = finalVideoNode || finalFallbackNode || null;
  const completedTargetOut = completedTargetNode ? outputsMap[completedTargetNode.id] : null;
  const completedDurSec = Math.round(Number(completedTargetOut?.totalDurationSec) || 0);

  const errorNodeId = runState?.status === 'error'
    ? (runState.failedNodeId || Object.entries(runState.nodeStates || {}).find(([, st]) => st === 'error')?.[0] || '')
    : '';
  const errorNodeObj = errorNodeId ? (activeSop?.nodes || []).find((n) => n.id === errorNodeId) : null;
  const rawRunError = String(runState?.error || (errorNodeId ? runState?.nodeErrors?.[errorNodeId] : '') || '')
    .replace(/Error invoking remote method '[^']+':\s*(?:Error:\s*)?/gi, '')
    .replace(/^Error:\s*/i, '')
    .trim();
  const isNoVideoRunError = Boolean(
    runState?.status === 'error'
    && (
      runState?.errorCode === 'NO_VIDEO_MODEL'
      || /NO_VIDEO_MODEL|未配置视频模型|缺少视频模型/i.test(rawRunError)
      || (errorNodeObj?.kind === 'video' && /未配置|缺少.*模型/i.test(rawRunError))
    ),
  );

  const openModelSettingsPanel = () => {
    if (typeof onOpenSettings === 'function') {
      onOpenSettings('model');
      return;
    }
    window.dispatchEvent(new CustomEvent('zaowu:demo-open-settings', { detail: { page: 'model' } }));
  };

  const focusCompletedNode = (openInspector = false) => {
    if (!completedTargetNode) return;
    onSelectNode?.(completedTargetNode.id);
    const fn = flowNodes.find((n) => n.id === completedTargetNode.id);
    if (fn && rfInstance?.setCenter) {
      rfInstance.setCenter((fn.position?.x || 0) + 118, (fn.position?.y || 0) + 44, { zoom: 1, duration: 280 });
    }
    if (openInspector) {
      setFormBuilderOpen(false);
      setInspectorOpen(true);
    }
  };

  const lastCtxMenuRef = useRef(null);
  if (ctxMenu) lastCtxMenuRef.current = ctxMenu;
  const activeCtx = ctxMenu || lastCtxMenuRef.current;

  const lastNodeRef = useRef(null);
  if (selectedNode) lastNodeRef.current = selectedNode;
  const activeInspectorNode = selectedNode || lastNodeRef.current;

  const addMenuPresence = usePresence(addMenuOpen, 160);
  const sopMenuPresence = usePresence(sopMenuOpen, 160);
  const ctxMenuPresence = usePresence(Boolean(ctxMenu), 160);
  const inspectorPresence = usePresence(Boolean(inspectorOpen && selectedNode), 170);
  const formBuilderPresence = usePresence(Boolean(formBuilderOpen && activeSop), 170);
  const sopInputCount = Array.isArray(activeSop?.inputs) ? activeSop.inputs.length : 0;

  useEffect(() => {
    const closeMenus = () => {
      setSopMenuOpen(false);
      setAddMenuOpen(false);
      setCtxMenu(null);
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setSopMenuOpen(false);
        setAddMenuOpen(false);
        setCtxMenu(null);
      }
    };
    window.addEventListener('click', closeMenus);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('click', closeMenus);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  useEffect(() => {
    if (openInspectorSignal > 0 && selectedNode) {
      setFormBuilderOpen(false);
      setInspectorOpen(true);
    }
  }, [openInspectorSignal, selectedNode]);

  useEffect(() => {
    if (openFormBuilderSignal > 0 && activeSop) {
      setInspectorOpen(false);
      setFormBuilderOpen(true);
    }
  }, [openFormBuilderSignal, activeSop]);

  const handleNodesChange = (changes) => {
    if (!isRunning || !changes) {
      onNodesChange?.(changes);
      return;
    }
    const list = typeof changes?.toArray === 'function'
      ? changes.toArray()
      : (Array.isArray(changes) ? changes : []);
    const removeChanges = list.filter((c) => c?.type === 'remove');
    if (removeChanges.length === 0) {
      onNodesChange?.(changes);
      return;
    }
    onShowToast?.(tr("工作流运行中，暂不可删除环节（请先中止运行）", "Workflow is running; stop it before deleting a step"), 'warn');
    if (typeof changes.remove === 'function') {
      removeChanges.forEach((ch) => changes.remove(ch));
      if (typeof changes.isEmpty === 'function' && changes.isEmpty()) return;
      onNodesChange?.(changes);
    } else if (Array.isArray(changes)) {
      const filtered = changes.filter((c) => c?.type !== 'remove');
      if (filtered.length > 0) onNodesChange?.(filtered);
    }
  };

  const clearTextSelection = () => {
    try {
      window.getSelection?.()?.removeAllRanges?.();
    } catch {}
  };

  const handleFitView = () => {
    rfInstance?.fitView?.({ padding: 0.2, duration: 280 });
  };

  const handleZoomChange = (delta) => {
    if (!rfInstance) return;
    if (delta > 0) rfInstance.zoomIn?.({ duration: 180 });
    else rfInstance.zoomOut?.({ duration: 180 });
  };

  const ADD_NODE_PRESETS = [
    { kind: 'llm', roleLabel: tr("导演 / 编剧智能体", "Director / Writer"), title: tr("创作思考节点", "Creative thinking node") },
    { kind: 'data', roleLabel: tr("资料与数据专员", "Data & Research"), title: tr("读取资料 / CSV", "Read docs / CSV") },
    { kind: 'image', roleLabel: tr("分镜视觉美术师", "Storyboard Artist"), title: tr("分镜画面生成", "Storyboard visuals") },
    { kind: 'video', roleLabel: tr("动态视频制作", "Motion Video"), title: tr("动态视频节点", "Motion video node") },
    { kind: 'motion', roleLabel: tr("动效与白模舞台", "HTML/SVG motion"), title: tr("HTML/SVG 动效镜头", "HTML/SVG motion shot") },
    { kind: 'tts', roleLabel: tr("配音与字幕师", "Voice & Subtitles"), title: tr("中文配音字幕", "Voice-over & subtitles") },
    { kind: 'review', roleLabel: tr("编导审核", "Director review"), title: tr("人工审核卡点", "Human review gate"), requiresReview: true },
    { kind: 'compose', roleLabel: tr("1080P 成片剪辑", "1080P Film Editor"), title: tr("成片合成输出", "Final composition") },
  ];

  return (
    <div className="zw-pcard" onPointerDown={clearTextSelection}>
      {/* 头部工具栏 (X-09 / X-10) */}
      <div className="zw-phead">
        <ZwIcon name="zw-expert" size={16} />
        <b>{tr("专家画布", "Expert Canvas")}</b>
        {activeSop?.meta?.name && (
          <span className="s" title={activeSop.meta.name}>
            {activeSop.meta.name}
            {activeSop.meta.version ? ` · v${activeSop.meta.version}` : ''}
          </span>
        )}
        <span className="sp" />

        <div className="u-rel">
          <button
            type="button"
            className="zw-tbtn"
            onClick={(e) => {
              e.stopPropagation();
              setAddMenuOpen((v) => !v);
              setSopMenuOpen(false);
            }}
            title={tr("新增工作流环节", "Add workflow step")}
          >
            <ZwIcon name="plus" size={14} />
            <span className="lb">{tr("环节", "Step")}</span>
          </button>
          {addMenuPresence.mounted && (
            <div className="zw-menu u-abs u-top100 u-right0 u-mt4" data-state={addMenuPresence.state} onClick={(e) => e.stopPropagation()}>
              <h6>{tr("选择新增环节类型", "Choose a step type")}</h6>
              {ADD_NODE_PRESETS.map((p) => (
                <button
                  key={p.title}
                  type="button"
                  onClick={() => {
                    onAddNodePreset?.(p);
                    setAddMenuOpen(false);
                  }}
                >
                  <span>{p.title}</span>
                  <small>{p.roleLabel}</small>
                </button>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          className={`zw-tbtn${formBuilderOpen ? ' on' : ''}`}
          onClick={() => {
            setInspectorOpen(false);
            setFormBuilderOpen((v) => !v);
          }}
          disabled={!activeSop}
          title={tr("配置员工填单页看到的表单字段并绑定节点", "Configure the form fields employees see and bind them to a node")}
        >
          <ZwIcon name="sliders-horizontal" size={14} />
          <span className="lb">{tr("表单配置", "Form fields")}</span>
          {activeSop && (
            <span className="zw-num u-fs11 u-c3">({sopInputCount})</span>
          )}
        </button>

        <button
          type="button"
          className="zw-tbtn"
          onClick={onOpenFormRun}
          disabled={!activeSop}
          title={tr("打开员工表单模式发起工单", "Open employee form mode to start a job")}
        >
          <ZwIcon name="list-checks" size={14} />
          <span className="lb">{tr("表单运行", "Run form")}</span>
        </button>

        <button
          type="button"
          className="zw-tbtn"
          onClick={() => onSyncToInfinite?.()}
          disabled={!activeSop}
          title={tr("把整条工作流同步到无限画布，改完自动回写", "Sync the whole workflow to the infinite canvas and write edits back")}
        >
          <ZwIcon name="columns-3" size={14} />
          <span className="lb">{tr("同步画布", "To canvas")}</span>
        </button>

        {isRunning ? (
          <button type="button" className="zw-tbtn" style={{ color: 'var(--err)' }} onClick={onCancelRun}>
            <ZwIcon name="square" size={13} />
            <span className="lb">{tr("中止", "Stop")}</span>
          </button>
        ) : (
          <button
            type="button"
            className="zw-tbtn"
            onClick={() => onStartRun?.('')}
            disabled={!activeSop}
            title={tr("立即启动当前工作流", "Start the current workflow")}
          >
            <ZwIcon name="play" size={14} />
            <span className="lb">{tr("运行", "Run")}</span>
          </button>
        )}

        <button
          type="button"
          className="zw-tbtn"
          style={dirty ? { color: 'var(--warn)' } : undefined}
          onClick={onSaveSop}
          disabled={!activeSop || saving}
          title={tr("保存 SOP 到本地文件 (Ctrl+S)", "Save SOP to a local file (Ctrl+S)")}
        >
          <ZwIcon name={dirty ? 'save' : 'check'} size={14} />
          <span className="lb">{saving ? tr("保存中…", "Saving…") : dirty ? tr("未保存", "Unsaved") : tr("已保存", "Saved")}</span>
        </button>

        <div className="u-rel">
          <button
            type="button"
            className="zw-ib"
            onClick={(e) => {
              e.stopPropagation();
              setSopMenuOpen((v) => !v);
              setAddMenuOpen(false);
            }}
            title={tr("SOP 菜单", "SOP menu")}
          >
            <ZwIcon name="more-horizontal" size={16} />
          </button>
          {sopMenuPresence.mounted && (
            <div className="zw-menu u-abs u-top100 u-right0 u-mt4" data-state={sopMenuPresence.state} onClick={(e) => e.stopPropagation()}>
              <h6>{tr("工作流与 SOP 管理", "Workflow & SOP")}</h6>
              <button type="button" onClick={() => { setSopMenuOpen(false); onOpenMarket?.('new'); }}>
                <ZwIcon name="plus" size={14} />
                <span>{tr("新建空白 SOP", "New blank SOP")}</span>
              </button>
              <button type="button" onClick={() => { setSopMenuOpen(false); onCloneSop?.(); }}>
                <ZwIcon name="copy" size={14} />
                <span>{tr("复制为自定义副本", "Duplicate as custom")}</span>
              </button>
              <button type="button" onClick={() => { setSopMenuOpen(false); onImportLocalSop?.(); }}>
                <ZwIcon name="file-up" size={14} />
                <span>{tr("导入 .sop.json 文件", "Import .sop.json")}</span>
              </button>
              <button type="button" onClick={() => { setSopMenuOpen(false); onExportSop?.(); }}>
                <ZwIcon name="download" size={14} />
                <span>{tr("导出 SOP 胶囊文件", "Export SOP capsule")}</span>
              </button>
              <hr />
              <button type="button" onClick={() => { setSopMenuOpen(false); onPublishToTeam?.(); }}>
                <ZwIcon name="users" size={14} />
                <span>{tr("发布给团队全员", "Publish to team")}</span>
              </button>
              <button type="button" onClick={() => { setSopMenuOpen(false); onShareToCommunity?.(); }}>
                <ZwIcon name="share-2" size={14} />
                <span>{tr("分享到 GitHub 社区市场", "Share to GitHub marketplace")}</span>
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          className="zw-ib"
          onClick={onToggleMax}
          title={maximized ? tr("恢复画布大小", "Restore canvas size") : tr("最大化专家画布", "Maximize Expert Canvas")}
        >
          <ZwIcon name={maximized ? 'minimize' : 'maximize'} size={15} />
        </button>

        {!isTriMode && (
          <button type="button" className="zw-ib" onClick={onClosePanel} title={tr("收起专家画布", "Collapse Expert Canvas")}>
            <ZwIcon name="x" size={16} />
          </button>
        )}
      </div>

      {/* 主画布区：禁用画布内误触选中文本（截图 2 修复！） */}
      <div
        className="zw-pbody"
        onMouseDown={clearTextSelection}
        style={{ backgroundImage: 'radial-gradient(var(--line-strong) 1px, transparent 1px)', backgroundSize: '20px 20px' }}
      >
        {/* X-12 校验未通过顶部错误提示条 / 完成态定位成片横幅 / 正常情境微提示 */}
        {validationErrors.length > 0 ? (
          <ContextualHint
            hintKey="expert-invalid-check"
            tone="err"
            text={isEn ? `Workflow validation failed: ${validationErrors[0]}` : `工作流校验未通过：${validationErrors[0]}`}
            actionLabel={tr("打开工作流文件夹修复", "Open workflow folder")}
            onAction={onOpenWorkflowsDir}
            secondaryLabel={tr("自动补齐", "Auto-fix")}
            onSecondaryAction={onAutoFixSop}
          />
        ) : flowNodes.length > 0 && runState?.status === 'error' ? (
          <div className="zw-expert-err-banner" role="alert">
            <span className="zw-expert-err-ic">
              <ZwIcon name={isNoVideoRunError ? 'clapperboard' : 'triangle-alert'} size={14} />
            </span>
            <div className="zw-expert-done-info">
              <b>{isNoVideoRunError ? tr("未配置外部视频模型", "No external video model configured") : (isEn ? `Step "${errorNodeObj?.title || errorNodeId || 'Current step'}" interrupted` : `环节「${errorNodeObj?.title || errorNodeId || '当前步骤'}」中断`)}</b>
              <span>
                {isNoVideoRunError
                  ? tr("无需外部视频模型，直接用分镜画面即可合成完整有声 MP4", "No video model needed; compose a full narrated MP4 from storyboard frames")
                  : (rawRunError || tr("可一键切换本地保底引擎继续完成出片", "Switch to the local fallback engine to finish the film"))}
              </span>
            </div>
            <div className="zw-expert-done-acts">
              {errorNodeId && (
                <button
                  type="button"
                  className="zw-btn sm pri nodrag"
                  onClick={() => (onRetryNodeWithOptions
                    ? onRetryNodeWithOptions(errorNodeId, { forceLocal: true, skipVideoFallback: true })
                    : onRerunFromNode?.(errorNodeId, { singleNodeOnly: false, forceLocal: true, skipVideoFallback: true }))}
                >
                  <ZwIcon name="clapperboard" size={12} />
                  <span>{isNoVideoRunError ? tr("免视频模型 · 直接生成动态分镜预演成片", "No video model · render an animated storyboard preview") : tr("本地保底续跑出片", "Continue with local fallback")}</span>
                </button>
              )}
              {isNoVideoRunError ? (
                <button
                  type="button"
                  className="zw-btn sm nodrag"
                  onClick={openModelSettingsPanel}
                >
                  <ZwIcon name="cpu" size={12} />
                  <span>{tr("去设置绑定", "Bind in Settings")}</span>
                </button>
              ) : errorNodeId ? (
                <button
                  type="button"
                  className="zw-btn sm nodrag"
                  onClick={() => {
                    onSelectNode?.(errorNodeId);
                    setFormBuilderOpen(false);
                    setInspectorOpen(true);
                  }}
                >
                  <span>{tr("查看详情", "View details")}</span>
                </button>
              ) : null}
            </div>
          </div>
        ) : flowNodes.length > 0 && runState?.status === 'completed' ? (
          <div className="zw-expert-done-banner" role="status">
            <span className="zw-expert-done-ic">
              <ZwIcon name="circle-check" size={14} />
            </span>
            <div className="zw-expert-done-info">
              <b>{completedTargetOut?.mp4Path ? tr("成片已就绪", "Film ready") : tr("全流程已完成", "All steps complete")}</b>
              <span>
                {completedTargetOut?.mp4Path
                  ? (isEn ? `All steps finished${completedDurSec > 0 ? ` (${completedDurSec}s)` : ''}` : `全流程已执行完成${completedDurSec > 0 ? `（${completedDurSec}s）` : ''}`)
                  : tr("所有环节产出已就绪，可点击查看详情", "All step outputs are ready; open details")}
              </span>
            </div>
            {completedTargetNode && (
              <div className="zw-expert-done-acts">
                <button
                  type="button"
                  className="zw-btn sm ok nodrag"
                  onClick={() => focusCompletedNode(false)}
                >
                  <ZwIcon name="crosshair" size={12} />
                  <span>{completedTargetOut?.mp4Path ? tr("定位成片", "Locate film") : tr("定位终稿", "Locate final")}</span>
                </button>
                <button
                  type="button"
                  className="zw-btn sm pri nodrag"
                  onClick={() => focusCompletedNode(true)}
                >
                  <ZwIcon name="clapperboard" size={12} />
                  <span>{tr("查看结果", "View result")}</span>
                </button>
              </div>
            )}
          </div>
        ) : flowNodes.length > 0 ? (
          <ContextualHint
            hintKey="m5-canvas-loop"
            text={tr(
              '右键空白处可新建环节；右键连线可设为「打回 · 带意见重做线」；双击环节打开右侧检查器。',
              'Right-click empty space to add a step; right-click an edge to mark it a "reject · redo with notes" line; double-click a step to open the inspector.',
            )}
            uiPrefs={uiPrefs}
            onDismiss={onDismissHint}
            onMuteAll={onMuteHints}
          />
        ) : null}

        {flowNodes.length === 0 && (
          <div className="zw-expert-empty">
            <div className="zw-expert-empty-card">
              <span className="zw-expert-empty-ic">
                <ZwIcon name="zw-expert" size={22} />
              </span>
              <h4>{tr("当前画布暂无工作流环节", "No workflow steps yet")}</h4>
              <p>
                {tr(
                  '你可以从模板库挑选标准创作流程，或回到中央对话区用一句话描述创作目标，由造物 Agent 自动生成并编排步骤。',
                  'Pick a standard workflow from the template library, or describe your goal in the chat and let ZaoWu Agent build and wire the steps.',
                )}
              </p>
              <div className="zw-expert-empty-acts">
                <button
                  type="button"
                  className="zw-btn pri"
                  onClick={() => onOpenMarket?.('local')}
                >
                  <ZwIcon name="layout-grid" size={14} />
                  <span>{tr("挑选 SOP 模板", "Pick an SOP template")}</span>
                </button>
                <button
                  type="button"
                  className="zw-btn"
                  onClick={() => {
                    onClosePanel?.();
                    setTimeout(() => {
                      document.querySelector('.zw-cbox textarea')?.focus?.();
                    }, 80);
                  }}
                >
                  <ZwIcon name="sparkles" size={14} />
                  <span>{tr("回对话一句话生成", "Describe it in chat")}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        <ReactFlow
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={nodeTypes}
          onInit={(inst) => {
            setRfInstance(inst);
            setTimeout(() => inst.fitView?.({ padding: 0.18 }), 80);
          }}
          onMoveEnd={(_ev, vp) => {
            if (vp?.zoom) setZoomPct(Math.round(vp.zoom * 100));
          }}
          onNodesChange={handleNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeClick={(_e, node) => {
            onSelectNode?.(node.id);
          }}
          onNodeDoubleClick={(_e, node) => {
            onSelectNode?.(node.id);
            setFormBuilderOpen(false);
            setInspectorOpen(true);
          }}
          onNodeContextMenu={(e, node) => {
            e.preventDefault();
            onSelectNode?.(node.id);
            setCtxMenu({
              kind: 'node',
              nodeId: node.id,
              nodeTitle: node.data?.title || tr('环节', 'Step'),
              x: Math.min(e.clientX, window.innerWidth - 220),
              y: Math.min(e.clientY, window.innerHeight - 220),
            });
          }}
          onEdgeContextMenu={(e, edge) => {
            e.preventDefault();
            setCtxMenu({
              kind: 'edge',
              edgeId: edge.id,
              isReject: edge.style?.strokeDasharray === '6 4' || /驳回|打回/.test(String(edge.label || '')),
              x: Math.min(e.clientX, window.innerWidth - 220),
              y: Math.min(e.clientY, window.innerHeight - 160),
            });
          }}
          onPaneContextMenu={(e) => {
            e.preventDefault();
            const pos = rfInstance?.screenToFlowPosition
              ? rfInstance.screenToFlowPosition({ x: e.clientX, y: e.clientY })
              : { x: 260, y: 180 };
            setCtxMenu({
              kind: 'pane',
              flowPos: pos,
              x: Math.min(e.clientX, window.innerWidth - 240),
              y: Math.min(e.clientY, window.innerHeight - 280),
            });
          }}
          onPaneClick={() => {
            clearTextSelection();
            setCtxMenu(null);
            onSelectNode?.('');
          }}
          fitView
          minZoom={0.28}
          maxZoom={1.8}
        >
          <Background gap={22} size={1} color="var(--rf-grid)" />
        </ReactFlow>

        {ctxMenuPresence.mounted && activeCtx && (
          <div className="zw-menu from-tl" data-state={ctxMenuPresence.state} style={{ left: activeCtx.x, top: activeCtx.y }} onClick={(e) => e.stopPropagation()}>
            {activeCtx.kind === 'pane' && (
              <>
                <h6>{tr("在鼠标处新建工作流环节", "Add a workflow step here")}</h6>
                {ADD_NODE_PRESETS.map((p) => (
                  <button
                    key={p.title}
                    type="button"
                    onClick={() => {
                      onAddNodePreset?.({ ...p, position: activeCtx.flowPos });
                      setCtxMenu(null);
                    }}
                  >
                    <span>{p.title}</span>
                    <small>{p.roleLabel}</small>
                  </button>
                ))}
                <hr />
                <button
                  type="button"
                  onClick={() => {
                    onAutoLayout?.();
                    setCtxMenu(null);
                  }}
                >
                  <ZwIcon name="layout-grid" size={14} />
                  <span>{tr("整理画布节点布局", "Tidy node layout")}</span>
                </button>
              </>
            )}

            {activeCtx.kind === 'edge' && (
              <>
                <h6>{tr("连线方向与审校闭环", "Edge direction & review loop")}</h6>
                <button
                  type="button"
                  onClick={() => {
                    onToggleEdgeType?.(activeCtx.edgeId);
                    setCtxMenu(null);
                  }}
                >
                  <ZwIcon name="corner-up-left" size={14} />
                  <span>{activeCtx.isReject ? tr("转为普通正向流转线", "Make it a normal forward edge") : tr("设为「驳回打回重做线」", "Mark as \"reject & redo\" edge")}</span>
                </button>
                <hr />
                <button
                  type="button"
                  style={{ color: 'var(--err)' }}
                  onClick={() => {
                    onDeleteEdge?.(activeCtx.edgeId);
                    setCtxMenu(null);
                  }}
                >
                  <ZwIcon name="trash" size={14} />
                  <span>{tr("删除此连线", "Delete this edge")}</span>
                </button>
              </>
            )}

            {activeCtx.kind === 'node' && (
              <>
                <h6>{isEn ? `Step "${activeCtx.nodeTitle}"` : `环节「${activeCtx.nodeTitle}」`}</h6>
                <button
                  type="button"
                  onClick={() => {
                    onSelectNode?.(activeCtx.nodeId);
                    setFormBuilderOpen(false);
                    setInspectorOpen(true);
                    setCtxMenu(null);
                  }}
                >
                  <ZwIcon name="sliders-horizontal" size={14} />
                  <span>{tr("查看产出 / 配置岗位职责", "View output / configure role")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const targetNode = (activeSop?.nodes || []).find((n) => n.id === activeCtx.nodeId);
                    onDrillToInfinite?.(targetNode, runState?.nodeOutputs?.[activeCtx.nodeId]);
                    setCtxMenu(null);
                  }}
                >
                  <ZwIcon name="zw-infinite" size={14} />
                  <span>{tr("进入无限画布精调", "Refine on Infinite Canvas")}</span>
                </button>
                <button
                  type="button"
                  disabled={isRunning}
                  title={isRunning ? tr("工作流运行中，暂不可单步运行", "Workflow is running; single-step run is disabled") : tr("保留上下游已有产物，仅运行这单一步骤", "Keep existing outputs; run only this step")}
                  onClick={() => {
                    if (isRunning) return;
                    if (onRunSingleNode) onRunSingleNode(activeCtx.nodeId, { singleNodeOnly: true });
                    else onRerunFromNode?.(activeCtx.nodeId, { singleNodeOnly: true });
                    setCtxMenu(null);
                  }}
                >
                  <ZwIcon name="play" size={14} />
                  <span>{isRunning ? tr("运行此步（运行中禁用）", "Run this step (disabled while running)") : tr("运行此步（不清空下游）", "Run this step (keep downstream)")}</span>
                </button>
                <button
                  type="button"
                  disabled={isRunning}
                  title={isRunning ? tr("工作流运行中，暂不可从此步重跑（防止并发覆盖目录）", "Workflow is running; rerun from here is disabled") : tr("保留上游产物，从此步向后重新执行", "Keep upstream outputs and rerun from this step")}
                  onClick={() => {
                    if (isRunning) return;
                    onRerunFromNode?.(activeCtx.nodeId, { singleNodeOnly: false });
                    setCtxMenu(null);
                  }}
                >
                  <ZwIcon name="refresh-cw" size={14} />
                  <span>{isRunning ? tr("从此步重新执行（运行中禁用）", "Rerun from this step (disabled while running)") : tr("从此步重新执行", "Rerun from this step")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onDuplicateNode?.(activeCtx.nodeId);
                    setCtxMenu(null);
                  }}
                >
                  <ZwIcon name="copy" size={14} />
                  <span>{tr("复制此环节", "Duplicate this step")}</span>
                </button>
                <hr />
                <button
                  type="button"
                  className="u-cerr"
                  disabled={isRunning}
                  title={isRunning ? tr("工作流运行中，暂不可删除环节", "Workflow is running; cannot delete a step") : tr("删除此环节及其连线", "Delete this step and its edges")}
                  onClick={() => {
                    if (isRunning) return;
                    onDeleteNode?.(activeCtx.nodeId);
                    setCtxMenu(null);
                  }}
                >
                  <ZwIcon name="trash" size={14} />
                  <span>{isRunning ? tr("删除此环节（运行中禁用）", "Delete this step (disabled while running)") : tr("删除此环节", "Delete this step")}</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* 底部工具条（修掉原型 #tri 下放大按钮 `+` 被截断的问题） */}
      <div className="zw-pfoot">
        <span className="u-iflex u-ac u-g5 u-minw0 u-ovh u-ellip">
          <ZwIcon name="workflow" size={13} />
          <span>{tr("共", "Total")} <span className="zw-num">{flowNodes.length}</span> {tr("个环节", "steps")}</span>
          {runState?.status && runState.status !== 'idle' && (
            <span className="opt" style={runState.status === 'error' ? { color: 'var(--err)', fontWeight: 500 } : undefined}>
              {' · '}
              {runState.status === 'completed'
                ? tr('已完成', 'Completed')
                : runState.status === 'waiting_review'
                  ? tr('待审核', 'In review')
                  : runState.status === 'error'
                    ? tr("异常中断", "Failed")
                    : runState.status === 'cancelled'
                      ? tr('已中止', 'Aborted')
                      : (
                        <>
                          {tr('执行中', 'Running')}
                          {Number(runState.totalCount) > 0 && (
                            <span className="zw-num"> {runState.completedCount || 0}/{runState.totalCount} {tr('步', 'steps')}</span>
                          )}
                          {runState.activeProgress?.label && (
                            <span> · {runState.activeProgress.label}</span>
                          )}
                        </>
                      )}
            </span>
          )}
        </span>
        <span className="sp" />
        <button
          type="button"
          className="zw-ib"
          onClick={() => {
            onAutoLayout?.();
            setTimeout(() => rfInstance?.fitView?.({ padding: 0.22, duration: 240 }), 40);
          }}
          title={tr("整理对齐节点排版", "Auto-arrange nodes")}
        >
          <ZwIcon name="layout-grid" size={14} />
        </button>
        <button type="button" className="zw-ib" onClick={handleFitView} title={tr("适配画面居中显示", "Fit to view")}>
          <ZwIcon name="crosshair" size={14} />
        </button>
        <button type="button" className="zw-ib" onClick={() => handleZoomChange(-1)} title={tr("缩小画布", "Zoom out")}>
          <ZwIcon name="zoom-out" size={14} />
        </button>
        <span className="zw-mono zw-num" style={{ minWidth: 38, textAlign: 'center', flexShrink: 0 }}>{zoomPct}%</span>
        <button type="button" className="zw-ib" onClick={() => handleZoomChange(1)} title={tr("放大画布", "Zoom in")}>
          <ZwIcon name="zoom-in" size={14} />
        </button>
      </div>

      {/* 右侧滑出节点检查器 */}
      {inspectorPresence.mounted && activeInspectorNode && (
        <InspectorDrawer
          drawerState={inspectorPresence.state}
          node={activeInspectorNode}
          nodeIndex={selectedNodeIndex >= 0 ? selectedNodeIndex : 0}
          sop={activeSop}
          slots={slots}
          nodeOutput={runState?.nodeOutputs?.[activeInspectorNode.id]}
          nodeStatus={runState?.nodeStates?.[activeInspectorNode.id] || ''}
          nodeError={runState?.nodeErrors?.[activeInspectorNode.id] || (runState?.failedNodeId === activeInspectorNode.id ? runState?.error : '')}
          runRecords={runRecords}
          isRunning={isRunning}
          canDrillInfinite={canDrillInfinite}
          onDrillToInfiniteCanvas={onDrillToInfinite}
          onChangeNode={onChangeNode}
          onDeleteNode={(nid) => {
            onDeleteNode?.(nid);
            setInspectorOpen(false);
          }}
          onSaveFile={onSaveSop}
          onRerunFromNode={onRerunFromNode}
          onRetryNodeWithOptions={onRetryNodeWithOptions}
          onRunSingleNode={onRunSingleNode}
          onOpenSettings={onOpenSettings}
          onOpenFormBuilder={() => {
            setInspectorOpen(false);
            setFormBuilderOpen(true);
          }}
          dirty={dirty}
          saving={saving}
          language={uiPrefs?.language === 'en-US' ? 'en-US' : 'zh-CN'}
          onClose={() => setInspectorOpen(false)}
        />
      )}

      {/* 右侧滑出轻量化 SOP 表单配置抽屉 */}
      {formBuilderPresence.mounted && activeSop && (
        <SopFormBuilderPanel
          drawerState={formBuilderPresence.state}
          sop={activeSop}
          dirty={dirty}
          saving={saving}
          onUpdateInputs={onUpdateSopInputs}
          onSaveSop={onSaveSop}
          onOpenFormPreview={onOpenFormRun}
          onInspectNode={(nid) => {
            onSelectNode?.(nid);
            setFormBuilderOpen(false);
            setInspectorOpen(true);
          }}
          onClose={() => setFormBuilderOpen(false)}
        />
      )}
    </div>
  );
}
