import { orderedUpstream } from '../../shared/upstream-order.cjs';
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import '@xyflow/react/dist/style.css';
import { ReactFlow, Background, addEdge } from '@xyflow/react';
import { Stage3DModal } from './Stage3DViewport.jsx';
import ContextualHint from './ContextualHint.jsx';
import { useI18n } from '../hooks/useI18n.js';
import { ZwIcon } from './Icons.jsx';
import { ZwMenu } from './ui/index.js';
import { toMediaUrl } from '../utils/output-format.js';
import { closestStandardRatio } from '../../shared/media-capabilities.cjs';
import CanvasCardNode, {
  CARD_TYPE_META,
  normalizeNodeKind,
  getCardDimensions,
  getResultImage,
  resolveNodeDownloadable,
  getDefaultSlotModel,
  buildNodeModelOptions,
  resolveEffectiveVideoRoute,
} from './infinite/CardNode.jsx';
import PromptToolbar from './infinite/PromptToolbar.jsx';
import { executeInfiniteCanvasNode } from './infinite/node-runner.js';
import { reconcileRestoredNodeData, hasLiveRunToken } from '../../shared/infinite-recovery.cjs';
import { projectRestoredNodeData, projectProgressEvent, clearBusyPatch } from '../state/executionProjection.js';
import { workspaceStore } from '../state/workspaceStore.js';
import {
  AssetsAndBoardsDrawer,
  FullscreenNodeViewer,
  BoardFloatingMenus,
  BoardHeader,
} from './infinite/AssetsAndBoardsDrawer.jsx';
import { getBoardPreviewPath } from './infinite/BoardSwitcher.jsx';
import EditorTimeline from './timeline/EditorTimeline.jsx';
import HandoffBridgeModal from './HandoffBridgeModal.jsx';
import { createPlayheadStore } from '../state/playheadStore.js';
import timelineContract from '../../shared/timeline-contract.cjs';
import timelineEngine from '../../shared/timeline-engine.cjs';
import '../styles/longform.css';

const { DEFAULT_TIMELINE_FPS, TIMELINE_COMMAND_IDS, normalizeTimelineState } = timelineContract;
const {
  roundSec,
  checkTimelineSources,
  missingClipMessage,
} = timelineEngine;

function deriveTimelineFromCanvas(boardId, nodes, edges) {
  const list = Array.isArray(nodes) ? nodes : [];
  const edgeList = Array.isArray(edges) ? edges : [];
  const incomingOrder = new Map();
  edgeList.forEach((e, idx) => {
    if (e?.target && !incomingOrder.has(e.target)) incomingOrder.set(e.target, idx);
  });
  const byPos = (a, b) => {
    const oy = (Number(a?.position?.y) || 0) - (Number(b?.position?.y) || 0);
    if (Math.abs(oy) > 40) return oy;
    return (Number(a?.position?.x) || 0) - (Number(b?.position?.x) || 0);
  };
  const sorted = list.slice().sort(byPos);

  const clips = [];
  const subtitles = [];
  let videoCursor = 0;
  let audioCursor = 0;
  let voiceCursor = 0;

  sorted.forEach((n, idx) => {
    if (!n) return;
    const kind = normalizeNodeKind(n.type);
    const data = n.data || {};
    if (kind === 'note' || kind === 'compose') return;

    const rawDur = Number(data.durationSec || data.duration || 0);
    const dur = rawDur > 0 ? Math.max(0.5, rawDur) : 4;
    const title = String(data.title || n.id || `镜头 ${idx + 1}`);

    if (kind === 'video') {
      const assetPath = String(data.videoPath || data.imagePath || '');
      clips.push({
        id: `tl_v_${n.id}`,
        track: 'video',
        label: title,
        assetPath,
        nodeId: n.id,
        startSec: roundSec(videoCursor),
        durationSec: roundSec(dur),
        trimStartSec: 0,
        volume: 1,
        muted: false,
        transition: '',
        filter: '',
      });
      videoCursor += dur;
      if (data.subtitle || data.caption) {
        subtitles.push({
          id: `tl_s_${n.id}`,
          startSec: roundSec(videoCursor - dur),
          endSec: roundSec(videoCursor),
          text: String(data.subtitle || data.caption).trim(),
          speaker: String(data.speaker || '').trim(),
        });
      }
      return;
    }

    if ((kind === 'image' || kind === 'character' || kind === 'stage3d') && (data.videoPath || data.previsMp4Path || getResultImage(data))) {
      const imgDur = rawDur > 0 ? Math.max(0.5, rawDur) : 3;
      const assetPath = String(data.videoPath || data.previsMp4Path || getResultImage(data) || '');
      clips.push({
        id: `tl_v_${n.id}`,
        track: 'video',
        label: title,
        assetPath,
        nodeId: n.id,
        startSec: roundSec(videoCursor),
        durationSec: roundSec(imgDur),
        trimStartSec: 0,
        volume: 1,
        muted: false,
        transition: '',
        filter: '',
      });
      videoCursor += imgDur;
      return;
    }

    if (kind === 'audio' && (data.audioPath || data.prompt || data.textResult)) {
      const isVoice = /配音|旁白|vo|voice|口播|tts/i.test(`${title} ${data.engineUsed || ''} ${data.role || ''}`) || !data.isBgm;
      const track = isVoice ? 'voice' : 'audio';
      const startSec = track === 'voice' ? voiceCursor : audioCursor;
      clips.push({
        id: `tl_a_${n.id}`,
        track,
        label: title,
        assetPath: String(data.audioPath || ''),
        nodeId: n.id,
        startSec: roundSec(startSec),
        durationSec: roundSec(dur),
        trimStartSec: 0,
        volume: 1,
        muted: false,
        transition: '',
        filter: '',
      });
      if (track === 'voice') voiceCursor += dur;
      else audioCursor += dur;
      const subText = String(data.subtitle || data.textResult || '').trim();
      if (subText) {
        subtitles.push({
          id: `tl_s_${n.id}`,
          startSec: roundSec(startSec),
          endSec: roundSec(startSec + dur),
          text: subText.slice(0, 64),
          speaker: String(data.speaker || '').trim(),
        });
      }
      return;
    }

    if (kind === 'text' && String(data.subtitle || data.caption || '').trim()) {
      const startSec = subtitles.length > 0 ? subtitles[subtitles.length - 1].endSec : 0;
      subtitles.push({
        id: `tl_s_${n.id}`,
        startSec: roundSec(startSec),
        endSec: roundSec(startSec + 3),
        text: String(data.subtitle || data.caption).trim().slice(0, 64),
        speaker: '',
      });
    }
  });

  return normalizeTimelineState({
    projectId: String(boardId || 'default-board'),
    fps: DEFAULT_TIMELINE_FPS,
    burnSubtitles: true,
    clips,
    subtitles,
  });
}

const infNodeTypes = {
  text: CanvasCardNode,
  image: CanvasCardNode,
  video: CanvasCardNode,
  audio: CanvasCardNode,
  character: CanvasCardNode,
  stage3d: CanvasCardNode,
  compose: CanvasCardNode,
  note: CanvasCardNode,
};

function splitLocalCols(items, maxRows = 3) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const cols = [];
  for (let i = 0; i < items.length; i += maxRows) {
    cols.push(items.slice(i, i + maxRows));
  }
  return cols;
}

function computeLocalStoryboardAutoLayout(nodes) {
  const list = Array.isArray(nodes) ? nodes : [];
  if (list.length === 0) return [];
  const COL_GAP = 80;
  const ROW_GAP = 48;
  const MAX_ROWS = 3;
  const stageText = [];
  const stageRole = [];
  const stageImage = [];
  const stageVideo = [];
  const stageAudio = [];
  const stageCompose = [];

  for (const n of list) {
    if (!n) continue;
    const kind = normalizeNodeKind(n.type);
    if (kind === 'text' || kind === 'note') stageText.push(n);
    else if (kind === 'character' || kind === 'stage3d') stageRole.push(n);
    else if (kind === 'image') stageImage.push(n);
    else if (kind === 'video') stageVideo.push(n);
    else if (kind === 'audio') stageAudio.push(n);
    else if (kind === 'compose') stageCompose.push(n);
    else stageImage.push(n);
  }

  const columns = [
    ...splitLocalCols(stageText, MAX_ROWS),
    ...splitLocalCols(stageRole, MAX_ROWS),
    ...splitLocalCols(stageImage, MAX_ROWS),
    ...splitLocalCols(stageVideo, MAX_ROWS),
  ];
  const tail = [...stageAudio, ...stageCompose];
  if (tail.length <= MAX_ROWS) {
    if (tail.length > 0) columns.push(tail);
  } else {
    columns.push(...splitLocalCols(stageAudio, MAX_ROWS));
    columns.push(...splitLocalCols(stageCompose, MAX_ROWS));
  }

  const posById = new Map();
  let curX = 80;
  for (const col of columns) {
    if (!col || col.length === 0) continue;
    let curY = 80;
    let maxColW = 0;
    for (const n of col) {
      const kind = normalizeNodeKind(n.type);
      const dims = getCardDimensions(kind, n?.data?.ratio || '16:9', n?.data?.actualWidth || 0, n?.data?.actualHeight || 0);
      const cardH = dims.h + 36;
      posById.set(n.id, { x: Math.round(curX), y: Math.round(curY) });
      curY += cardH + ROW_GAP;
      if (dims.w > maxColW) maxColW = dims.w;
    }
    curX += maxColW + COL_GAP;
  }

  return list.map((n) => (
    n && posById.has(n.id)
      ? { ...n, position: posById.get(n.id) }
      : n
  ));
}

const IMMEDIATE_SYNC_COMMANDS = new Set([
  'infinite.buildStoryboard',
  'infinite.autoLayout',
  'infinite.addNode',
  'infinite.updateNode',
  'infinite.deleteNode',
  'infinite.connectNodes',
  'infinite.generateNode',
]);

const AUTO_FIT_COMMANDS = new Set([
  'infinite.buildStoryboard',
  'infinite.autoLayout',
]);

export default function InfiniteCanvasView({
  appState,
  uiPrefs,
  drillContext,
  syncImagesBatch = null,
  sopSyncSignal = null,
  agentFocus = null,
  agentAssisting = false,
  followAgent = true,
  onToggleFollowAgent,
  maximized,
  isTriMode,
  onToggleMax,
  onClosePanel,
  onClearDrill,
  onCommitToExpertNode,
  onOpenSettings,
  onRequestConfirm,
  onDismissHint,
  onMuteHints,
  onSelectedNodeChange,
  clearSelectionSignal = 0,
}) {
  const { language, t } = useI18n(uiPrefs?.language || 'zh-CN');
  const hasElectron = typeof window !== 'undefined' && Boolean(window.zaowuAPI?.loadInfiniteBoard);
  const [boardsList, setBoardsList] = useState([]);
  const [boardMeta, setBoardMeta] = useState({ id: 'default-board', title: t('infinite.defaultBoard') });
  const [nodes, setNodes] = useState([]);
  const [edges, setEdges] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [editing3dNodeId, setEditing3dNodeId] = useState('');
  const [rfInstance, setRfInstance] = useState(null);
  const [zoomPct, setZoomPct] = useState(100);
  const [ctxMenu, setCtxMenu] = useState(null);
  const [addMenuPos, setAddMenuPos] = useState(null);
  const [drawerKind, setDrawerKind] = useState(''); // '' | 'assets' | 'history'
  const [drawerTab, setDrawerTab] = useState('boards'); // 'boards' | 'nodes'
  const [renamingBoardId, setRenamingBoardId] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  const [viewerNodeId, setViewerNodeId] = useState('');
  const [customModelMode, setCustomModelMode] = useState(false);
  const [customModelDraft, setCustomModelDraft] = useState('');
  const [saveFailed, setSaveFailed] = useState(false);
  const [downloadToast, setDownloadToast] = useState(null);
  const downloadToastTimerRef = useRef(null);
  // 独立瞬态播放头 Store：拖动播放头仅重绘播放针，绝不触发 50+ 卡片画布全树重绘。
  const playheadStore = useMemo(() => createPlayheadStore(0), []);
  useEffect(() => () => playheadStore.dispose?.(), [playheadStore]);
  const [timelineOpen, setTimelineOpen] = useState(false);

  // 时间线抽屉展开时自动重新适配画布视口并向上留出浮动工具坞安全距离，杜绝底部工具坞压盖卡片
  useEffect(() => {
    if (!timelineOpen || !rfInstance) return undefined;
    const timer = setTimeout(() => {
      try {
        rfInstance.fitView?.({ padding: 0.55, duration: 140 });
        setTimeout(() => {
          try {
            const vp = rfInstance.getViewport?.();
            if (vp && Number.isFinite(vp.y)) {
              rfInstance.setViewport?.({ x: vp.x, y: vp.y - 42, zoom: Math.min(vp.zoom, 0.36) }, { duration: 100 });
            }
          } catch {}
        }, 160);
      } catch {}
    }, 60);
    return () => clearTimeout(timer);
  }, [timelineOpen, rfInstance]);
  const [timelineHeight, setTimelineHeight] = useState(244);
  const [tlResizing, setTlResizing] = useState(false);
  const [timelineSelection, setTimelineSelection] = useState(null);
  const [timelineOverride, setTimelineOverride] = useState(null);
  const [timelineUndoStack, setTimelineUndoStack] = useState([]);
  const [timelineRedoStack, setTimelineRedoStack] = useState([]);
  const [timelineMissingIds, setTimelineMissingIds] = useState([]);
  const [timelineMissingMsg, setTimelineMissingMsg] = useState('');
  const [timelineStatus, setTimelineStatus] = useState(null);
  const [handoffNodeId, setHandoffNodeId] = useState('');
  const [characterBank, setCharacterBank] = useState(() => {
    try { return JSON.parse(localStorage.getItem('zaowu_char_bank') || '[]'); } catch { return []; }
  });

  const nodesRef = useRef([]);
  const edgesRef = useRef([]);
  const boardMetaRef = useRef(boardMeta);
  const boardsListRef = useRef(boardsList);
  const saveTimerRef = useRef(null);
  const pendingSaveRef = useRef(null);
  const cancelledIdsRef = useRef(new Set());
  const runTokenByNodeRef = useRef(new Map());
  const runTokenSeqRef = useRef(0);
  const remoteTrackingRef = useRef(false);
  const followAgentRef = useRef(followAgent);
  followAgentRef.current = followAgent;
  const rfInstanceRef = useRef(rfInstance);
  rfInstanceRef.current = rfInstance;
  const agentFocusNodeIdRef = useRef('');
  agentFocusNodeIdRef.current = agentFocus?.nodeId || '';
  const agentFocusActionRef = useRef('');
  agentFocusActionRef.current = agentFocus?.actionLabel || '';
  const agentFocusSeqRef = useRef(0);
  agentFocusSeqRef.current = Number(agentFocus?.seq || 0);
  const agentAssistingRef = useRef(false);
  agentAssistingRef.current = Boolean(agentAssisting);

  boardMetaRef.current = boardMeta;
  boardsListRef.current = boardsList;

  const scheduleSave = useCallback((nextNodes, nextEdges) => {
    if (!hasElectron) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    const boardAtSchedule = boardMetaRef.current;
    const run = () => {
      const cleanNodes = nextNodes.map((n) => {
        const {
          onPatchData,
          onRenameNode,
          onPickLocalImage,
          onOpenStage3D,
          onRunNode,
          onRunLocalPreview,
          onCancelNode,
          onOpenVideoConfig,
          onSwitchToLlmRender,
          onSwitchToAutoVideo,
          onSwitchModel,
          onDeriveNextStep,
          onExternalHandoff,
          onTouchEdit,
          nodeType,
          hasUpstreamVisual,
          upstreamImages,
          upstreamVideoCount,
          upstreamAudioCount,
          effectiveVideoRoute,
          isAgentFocus,
          agentActionLabel,
          ...rest
        } = n.data || {};
        const serializableData = {};
        for (const [key, val] of Object.entries(rest)) {
          if (typeof val !== 'function') serializableData[key] = val;
        }
        return { id: n.id, type: n.type, position: n.position, data: serializableData };
      });
      const live = boardMetaRef.current;
      const meta = live?.id === boardAtSchedule?.id ? live : boardAtSchedule;
      const targetBoardId = String(meta?.id || 'default-board');
      workspaceStore.enqueueScopeWrite(`board:${targetBoardId}`, () => Promise.resolve(window.zaowuAPI.saveInfiniteBoard({
        ...(meta || { id: 'default-board', title: t('infinite.defaultBoard') }),
        nodes: cleanNodes,
        edges: nextEdges.map((e) => ({ id: e.id, source: e.source, target: e.target, label: e.label || '', ...(e.data ? { data: e.data } : {}) })),
      }))).then(() => setSaveFailed(false), () => setSaveFailed(true));
    };
    pendingSaveRef.current = run;
    saveTimerRef.current = setTimeout(() => {
      pendingSaveRef.current = null;
      run();
    }, 300);
  }, [hasElectron]);

  const flushSave = useCallback(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const run = pendingSaveRef.current;
    pendingSaveRef.current = null;
    if (run) run();
  }, []);

  const dropSave = useCallback(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingSaveRef.current = null;
  }, []);

  const sopWriteTimersRef = useRef(new Map());
  const scheduleSopWriteBack = useCallback((nodeId, patch = {}) => {
    if (typeof window === 'undefined' || !window.zaowuAPI?.writeBackInfiniteCards) return;
    const touched = ['prompt', 'systemPrompt', 'title', 'ratio', 'durationSec', 'model', 'cameraMove', 'locked', 'stageSpec', 'position']
      .some((key) => Object.prototype.hasOwnProperty.call(patch, key));
    if (!touched) return;
    const node = nodesRef.current.find((n) => n.id === nodeId);
    const sopNodeId = String(node?.data?.sopNodeId || '');
    const sopPath = String(node?.data?.sopPath || '');
    if (!sopNodeId || !sopPath) return;
    const prevTimer = sopWriteTimersRef.current.get(sopNodeId);
    if (prevTimer) clearTimeout(prevTimer);
    const timer = setTimeout(async () => {
      const latest = nodesRef.current.find((n) => n.id === nodeId);
      if (!latest) return;
      const res = await window.zaowuAPI.writeBackInfiniteCards({
        sopPath,
        patches: [{
          sopNodeId,
          prompt: latest.data?.prompt,
          title: latest.data?.title,
          ratio: latest.data?.ratio,
          durationSec: latest.data?.durationSec,
          model: latest.data?.model,
          cameraMove: latest.data?.cameraMove,
          locked: latest.data?.locked,
          stageSpec: latest.data?.stageSpec,
          position: latest.position,
        }],
      });
      if (res?.ok && Array.isArray(res.changedNodeIds) && res.changedNodeIds.length > 0) {
        window.dispatchEvent(new CustomEvent('zaowu:sop-patched', { detail: { filePath: res.filePath || sopPath, nodeIds: res.changedNodeIds } }));
      }
    }, 600);
    sopWriteTimersRef.current.set(sopNodeId, timer);
  }, []);

  const patchNodeData = useCallback((nodeId, patch) => {
    const patchBoardId = boardMetaRef.current?.id || 'default-board';
    workspaceStore.executionProjection.observePatch(patchBoardId, nodeId, patch);
    const isUndoableEdit = patch && typeof patch === 'object' && [
      'title', 'prompt', 'systemPrompt', 'content', 'ratio', 'durationSec',
      'model', 'cameraMove', 'locked', 'stageSpec', 'assetRefs', 'characterId', 'sceneId',
    ].some((k) => Object.prototype.hasOwnProperty.call(patch, k));
    setNodes((prev) => {
      const next = prev.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, ...patch } } : n));
      nodesRef.current = next;
      if (isUndoableEdit) {
        workspaceStore.commitDocumentTx({
          label: `更新画布节点 ${nodeId}`,
          actor: 'user',
          source: 'infinite-canvas-ui',
          mutate: (draft) => {
            const target = (draft.canvas?.nodes || []).find((item) => item && item.id === nodeId);
            if (target) {
              target.data = { ...(target.data || {}), ...patch };
            }
          },
        });
      }
      scheduleSave(next, edgesRef.current);
      return next;
    });
    scheduleSopWriteBack(nodeId, patch);
  }, [scheduleSave, scheduleSopWriteBack]);

  // 活跃任务跨板写完：写回所属画板并保留执行投影，不打断当前画板视图。
  const patchNodeDataForBoard = useCallback((targetBoardId, nodeId, patch = {}) => {
    const bid = String(targetBoardId || 'default-board');
    if (bid === (boardMetaRef.current?.id || 'default-board')) return patchNodeData(nodeId, patch);
    workspaceStore.executionProjection.observePatch(bid, nodeId, patch);
    if (!hasElectron || !window.zaowuAPI?.loadInfiniteBoard || !window.zaowuAPI?.saveInfiniteBoard) return;
    workspaceStore.enqueueScopeWrite(`board:${bid}`, async () => {
      const board = await window.zaowuAPI.loadInfiniteBoard({ boardId: bid });
      if (!board || !Array.isArray(board.nodes)) return;
      await window.zaowuAPI.saveInfiniteBoard({ ...board, nodes: board.nodes.map((n) => (n && n.id === nodeId ? { ...n, data: { ...(n.data || {}), ...patch } } : n)) });
    }).catch(() => {});
  }, [hasElectron, patchNodeData]);

  const collectUpstream = useCallback((targetId) => {
    const up = orderedUpstream(nodesRef.current, edgesRef.current, targetId);
    const notes = up
      .filter((n) => ['note', 'text'].includes(normalizeNodeKind(n.type)))
      .map((n) => n.data?.textResult || n.data?.content || n.data?.prompt || '')
      .filter(Boolean);
    const imagePaths = up.map((n) => getResultImage(n.data)).filter(Boolean);
    const videoPaths = up
      .map((n) => {
        const k = normalizeNodeKind(n.type);
        if (k === 'video' && n.data?.videoPath) return n.data.videoPath;
        if (k === 'stage3d' && n.data?.previsMp4Path) return n.data.previsMp4Path;
        return '';
      })
      .filter(Boolean);
    const audioPaths = up.filter((n) => normalizeNodeKind(n.type) === 'audio' && n.data?.audioPath).map((n) => n.data.audioPath);
    const upstreamAudioMode = up.find((n) => n.data?.audioMode)?.data?.audioMode || '';
    const s3d = up.find((n) => normalizeNodeKind(n.type) === 'stage3d');
    return {
      notes,
      imagePaths,
      videoPaths,
      audioPaths,
      audioMode: upstreamAudioMode,
      stage3d: s3d ? {
        shotType: s3d.data?.shotType,
        focalMm: s3d.data?.focalMm,
        cameraMove: s3d.data?.cameraMove,
        subjectPose: s3d.data?.subjectPose,
        snapshotPath: s3d.data?.snapshotPath,
        previsMp4Path: s3d.data?.previsMp4Path,
      } : null,
    };
  }, []);

  const onOpenSettingsRef = useRef(onOpenSettings);
  onOpenSettingsRef.current = onOpenSettings;
  const initBoardDoneRef = useRef(false);

  const nextRunToken = useCallback((bid, nid) => {
    const boardId = bid || 'default-board';
    const key = `${boardId}::${nid}`;
    const smRes = workspaceStore.sendNodeEvent(boardId, nid, 'START', { boardId });
    runTokenSeqRef.current += 1;
    const token = smRes?.ok && smRes.state?.context?.runToken
      ? smRes.state.context.runToken
      : `tok_${Date.now().toString(36)}_${runTokenSeqRef.current}`;
    runTokenByNodeRef.current.set(key, token);
    cancelledIdsRef.current.delete(nid);
    workspaceStore.executionProjection.begin(boardId, nid, token, (nodesRef.current.find((n) => n.id === nid)?.data) || {});
    return token;
  }, []);

  const invalidateRunToken = useCallback((bid, nid) => {
    const boardId = bid || 'default-board';
    const key = `${boardId}::${nid}`;
    workspaceStore.sendNodeEvent(boardId, nid, 'CANCEL', { boardId, reason: 'invalidated' });
    runTokenSeqRef.current += 1;
    runTokenByNodeRef.current.set(key, `cancelled_${runTokenSeqRef.current}`);
    workspaceStore.executionProjection.endLive(boardId, nid);
  }, []);

  const isRunActive = useCallback((expectedBoardId, targetNodeId, expectedToken) => {
    if (!expectedBoardId) return false;
    const key = `${expectedBoardId}::${targetNodeId}`;
    if (runTokenByNodeRef.current.get(key) !== expectedToken) return false;
    if (cancelledIdsRef.current.has(targetNodeId)) return false;
    if (boardMetaRef.current?.id === expectedBoardId) return nodesRef.current.some((n) => n.id === targetNodeId);
    return workspaceStore.executionProjection.hasLive(expectedBoardId, targetNodeId, expectedToken);
  }, []);

  const handleCancelNode = useCallback((nid) => {
    const bid = boardMetaRef.current?.id || 'default-board';
    invalidateRunToken(bid, nid);
    cancelledIdsRef.current.add(nid);
    try {
      const cancelFn = window.zaowuAPI?.cancelInfiniteNode || window.zaowu?.cancelInfiniteNode;
      Promise.resolve(cancelFn?.({ boardId: bid, nodeId: nid })).catch(() => {});
    } catch {}
    patchNodeData(nid, {
      isBusy: false,
      status: 'idle',
      busyText: '',
      busyPercent: null,
      busyStage: '',
      remoteTask: null,
    });
  }, [invalidateRunToken, patchNodeData]);

  const handleRefreshRemoteTask = useCallback(async (nid) => {
    const bid = boardMetaRef.current?.id || 'default-board';
    if (!window.zaowuAPI?.refreshInfiniteRemoteTask) return;
    try {
      const res = await window.zaowuAPI.refreshInfiniteRemoteTask({ boardId: bid, nodeId: nid });
      if (res?.node?.data) {
        patchNodeData(nid, res.node.data);
      } else if (res?.remoteTask) {
        patchNodeData(nid, {
          status: res.state === 'pending' ? 'remote_pending' : 'error',
          isBusy: false,
          remoteTask: res.state === 'pending' ? res.remoteTask : null,
        });
      }
    } catch {
      // 单次查询失败不改变上游凭证，保留 remote_pending 等待下一轮续查。
    }
  }, [patchNodeData]);

  const handleAbandonRemoteTask = useCallback(async (nid) => {
    const bid = boardMetaRef.current?.id || 'default-board';
    if (!window.zaowuAPI?.abandonInfiniteRemoteTask) return;
    try {
      const res = await window.zaowuAPI.abandonInfiniteRemoteTask({ boardId: bid, nodeId: nid });
      if (res?.node?.data) {
        patchNodeData(nid, res.node.data);
      } else {
        patchNodeData(nid, {
          status: 'prompted',
          isBusy: false,
          busyText: '',
          busyPercent: null,
          busyStage: '',
          errorText: '',
          remoteTask: null,
        });
      }
    } catch {
      patchNodeData(nid, {
        status: 'prompted',
        isBusy: false,
        busyText: '',
        busyPercent: null,
        busyStage: '',
        errorText: '',
        remoteTask: null,
      });
    }
  }, [patchNodeData]);

  const handleExternalHandoff = useCallback((nid) => {
    setSelectedId(nid);
    setHandoffNodeId(nid);
  }, []);

  const handleTouchEdit = useCallback((nid) => {
    setSelectedId(nid);
    const target = nodesRef.current.find((n) => n.id === nid);
    if (!target) return;
    const artifactId = String(target.data?.artifactId || target.data?.designArtifactId || '').trim();
    if (artifactId) {
      window.dispatchEvent(new CustomEvent('zaowu:open-design-studio', {
        detail: { artifactId, nodeId: nid, boardId: boardMetaRef.current?.id || 'default-board' },
      }));
      return;
    }
    patchNodeData(nid, { touchEditRequestedAt: Date.now() });
  }, [patchNodeData]);

  const decorateNodeHandlers = useCallback((n) => {
    const k = normalizeNodeKind(n.type);
    return {
      ...n,
      type: k,
      data: {
        ...(n.data || {}),
        nodeType: k,
        isAgentFocus: Boolean(agentFocusNodeIdRef.current && n.id === agentFocusNodeIdRef.current),
        agentActionLabel: n.id === agentFocusNodeIdRef.current ? agentFocusActionRef.current : '',
        onPatchData: patchNodeData,
        onRenameNode: (nid, title) => patchNodeData(nid, { title }),
        onOpenStage3D: (nid) => setEditing3dNodeId(nid),
        onCancelNode: handleCancelNode,
        onOpenVideoConfig: () => onOpenSettingsRef.current?.('model'),
        onSwitchModel: (nid) => {
          setSelectedId(nid);
          onOpenSettingsRef.current?.('model');
        },
        onSwitchToLlmRender: (nid) => {
          patchNodeData(nid, { route: 'llm', userExplicitRoute: false, status: 'prompted', errorText: '' });
        },
        onSwitchToAutoVideo: (nid) => {
          patchNodeData(nid, { route: 'auto', userExplicitRoute: false, errorText: '' });
          setTimeout(() => runNodeRef.current?.(nid), 20);
        },
        onPickLocalImage: async (nid) => {
          const picked = await window.zaowuAPI?.pickInfiniteImage?.();
          if (!picked?.canceled && picked?.path) {
            const w = Number(picked.width || 0);
            const h = Number(picked.height || 0);
            const inferred = picked.ratio || (w > 0 && h > 0 ? closestStandardRatio(w, h) : '');
            patchNodeData(nid, {
              imagePath: picked.path,
              status: 'done',
              isBusy: false,
              busyText: '',
              busyPercent: null,
              busyStage: '',
              errorText: '',
              _placeholder: false,
              actualWidth: w > 0 ? w : 0,
              actualHeight: h > 0 ? h : 0,
              ...(inferred ? { ratio: inferred } : {}),
            });
          }
        },
        onOpenViewer: (nid) => setViewerNodeId(nid),
        onRunNode: (nid, opts) => runNodeRef.current?.(nid, opts),
        onRunLocalPreview: (nid) => runNodeRef.current?.(nid, { forceLocal: true }),
        onRefreshRemoteTask: (nid) => handleRefreshRemoteTask(nid),
        onAbandonRemoteTask: (nid) => handleAbandonRemoteTask(nid),
        onDeriveNextStep: (nid, actionKind) => deriveNextStepRef.current?.(nid, actionKind),
        onExternalHandoff: handleExternalHandoff,
        onTouchEdit: handleTouchEdit,
      },
    };
  }, [patchNodeData, handleCancelNode, handleRefreshRemoteTask, handleAbandonRemoteTask, handleExternalHandoff, handleTouchEdit]);

  const hydrateBoard = useCallback((board, focusNodeId = '', { reconcileRestored = false } = {}) => {
    if (!board) return [];
    const nextMeta = { id: board.id, title: board.title || board.id };
    setBoardMeta(nextMeta);
    boardMetaRef.current = nextMeta;
    let repaired = false;
    const hydrated = (board.nodes || []).map((node) => {
      const localNode = nodesRef.current.find((n) => n && n.id === node.id) || null;
      const hasLiveSnap = workspaceStore.executionProjection.hasLive(board.id, node.id);
      const hasLiveRun = hasLiveSnap || hasLiveRunToken(
        runTokenByNodeRef.current,
        board.id,
        node.id,
        localNode?.data || node.data || {},
      );
      let nextData = node.data || {};
      if (reconcileRestored && !hasLiveRun) {
        const restored = projectRestoredNodeData(nextData, { base: reconcileRestoredNodeData(nextData) });
        if (restored.changed) {
          repaired = true;
          nextData = restored.data;
        }
      }
      const liveData = hasLiveSnap ? workspaceStore.executionProjection.getLiveData(board.id, node.id) : null;
      if (liveData) nextData = { ...nextData, ...liveData };
      if (hasLiveRun && localNode?.data) {
        // 运行期广播刷新：活跃卡片以内存态为准，避免磁盘滞后数据把 running 覆盖回 prompted。
        nextData = { ...nextData, ...localNode.data };
      }
      if (nextData?.isBusy || nextData?.status === 'running' || nextData?.status === 'queued') workspaceStore.executionProjection.unlock(board.id, node.id);
      const baseNode = hasLiveRun && localNode
        ? { ...node, ...localNode, data: nextData }
        : (nextData === node.data ? node : { ...node, data: nextData });
      const decorated = decorateNodeHandlers(baseNode);
      if (!focusNodeId) return decorated;
      return {
        ...decorated,
        data: {
          ...decorated.data,
          isAgentFocus: node.id === focusNodeId,
        },
      };
    });
    const loadedEdges = (board.edges || []).map((e) => ({
      ...e,
      style: { stroke: 'var(--rf-edge)', strokeWidth: 1.7 },
    }));
    nodesRef.current = hydrated;
    edgesRef.current = loadedEdges;
    setNodes(hydrated);
    setEdges(loadedEdges);
    workspaceStore.hydrateBoardDocument(
      { id: board.id, title: board.title || board.id, nodes: hydrated, edges: loadedEdges },
      { characterBank, resetHistory: false },
    );
    if (repaired) scheduleSave(hydrated, loadedEdges);
    return hydrated;
  }, [decorateNodeHandlers, scheduleSave, characterBank]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const applyLocalUndoRedo = (isRedo) => {
      const res = isRedo ? workspaceStore.redoDocument() : workspaceStore.undoDocument();
      if (!res?.ok) return false;
      const restored = workspaceStore.exportLegacyBoard();
      const restoredNodes = (restored.nodes || []).map((n) => decorateNodeHandlers(n));
      const restoredEdges = (restored.edges || []).map((ed) => ({
        ...ed,
        style: { stroke: 'var(--rf-edge)', strokeWidth: 1.7 },
      }));
      nodesRef.current = restoredNodes;
      edgesRef.current = restoredEdges;
      setNodes(restoredNodes);
      setEdges(restoredEdges);
      scheduleSave(restoredNodes, restoredEdges);
      return true;
    };

    const onUndoRedoKeyDown = (e) => {
      if (editing3dNodeId || handoffNodeId) return;
      const tag = String(e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;
      const isMod = Boolean(e.ctrlKey || e.metaKey);
      if (!isMod) return;
      const key = String(e.key || '').toLowerCase();
      const isUndo = key === 'z' && !e.shiftKey;
      const isRedo = (key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey);
      if (!isUndo && !isRedo) return;

      const boardId = boardMetaRef.current?.id || 'default-board';
      const cmdId = isRedo ? 'canvas.redo' : 'canvas.undo';
      if (typeof window.zaowuAPI?.dispatchCommand === 'function') {
        e.preventDefault();
        Promise.resolve(window.zaowuAPI.dispatchCommand(cmdId, { boardId }, 'ui'))
          .then((res) => {
            const nextBoard = res?.data?.board || res?.board;
            if (nextBoard && Array.isArray(nextBoard.nodes)) {
              hydrateBoard(nextBoard, '', { reconcileRestored: false });
              return;
            }
            if (!applyLocalUndoRedo(isRedo) && res?.data?.timeline) {
              setTimelineOverride(normalizeTimelineState(res.data.timeline));
            }
          })
          .catch(() => {
            applyLocalUndoRedo(isRedo);
          });
        return;
      }
      if (applyLocalUndoRedo(isRedo)) e.preventDefault();
    };
    window.addEventListener('keydown', onUndoRedoKeyDown);
    return () => window.removeEventListener('keydown', onUndoRedoKeyDown);
  }, [editing3dNodeId, handoffNodeId, decorateNodeHandlers, scheduleSave, hydrateBoard]);

  const focusTimerRefs = useRef([]);

  const focusCanvasNode = useCallback((targetNodeId, listNodes) => {
    if (!targetNodeId) return;
    const pool = Array.isArray(listNodes) ? listNodes : nodesRef.current;
    const hit = pool.find((n) => n.id === targetNodeId);
    if (!hit) return;
    setSelectedId(hit.id);
    focusTimerRefs.current.forEach((t) => clearTimeout(t));
    focusTimerRefs.current = [];
    const applyCenter = (dur = 200) => {
      const inst = rfInstanceRef.current;
      if (!inst?.setCenter) return;
      const curZoom = Number(inst.getZoom?.() || 0);
      const targetZoom = curZoom >= 0.92 ? curZoom : 0.92;
      inst.setCenter(
        (hit.position?.x || 0) + 150,
        (hit.position?.y || 0) + 95,
        { zoom: targetZoom, duration: dur },
      );
      setZoomPct(Math.round(targetZoom * 100));
    };
    focusTimerRefs.current.push(setTimeout(() => applyCenter(180), 80));
    // 兼容右侧无限画布从收起状态滑出（约 260ms CSS 过渡）完成后再次精准居中放大到 92%
    focusTimerRefs.current.push(setTimeout(() => applyCenter(200), 320));
  }, []);

  const refreshBoardsList = useCallback(async () => {
    if (!hasElectron || typeof window.zaowuAPI?.listInfiniteBoards !== 'function') return [];
    try {
      const list = await window.zaowuAPI.listInfiniteBoards();
      if (Array.isArray(list)) setBoardsList(list);
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }, [hasElectron]);

  const loadBoardById = useCallback(async (boardId, targetFocusNodeId = '', opts = {}) => {
    if (!hasElectron) return;
    flushSave();
    const listPromise = typeof window.zaowuAPI?.listInfiniteBoards === 'function'
      ? window.zaowuAPI.listInfiniteBoards()
      : Promise.resolve([]);
    const [listResult, loadedResult] = await Promise.allSettled([
      listPromise,
      window.zaowuAPI.loadInfiniteBoard({ boardId }),
    ]);
    if (listResult.status === 'fulfilled' && Array.isArray(listResult.value)) {
      setBoardsList(listResult.value);
    }
    const loaded = loadedResult.status === 'fulfilled' ? loadedResult.value : null;
    if (loaded) {
      const hydrated = hydrateBoard(loaded, '', opts);
      if (targetFocusNodeId) focusCanvasNode(targetFocusNodeId, hydrated);
    }
  }, [hasElectron, flushSave, hydrateBoard, focusCanvasNode]);

  // 通过现有 IPC 立即保存一块空白新画板，并切入或仅刷新列表。
  const createBlankBoard = useCallback(async ({ id = '', title = '', activate = true } = {}) => {
    flushSave();
    const currentList = Array.isArray(boardsListRef.current) ? boardsListRef.current : [];
    const cleanTitle = String(title || '').trim() || t('infinite.newBoard', { n: currentList.length + 1 });
    let bid = String(id || '').trim() || `board_${Date.now().toString(36)}`;
    if (!String(id || '').trim() && currentList.some((b) => b && b.id === bid)) {
      bid = `${bid}_${Math.random().toString(36).slice(2, 6)}`;
    }
    const emptyBoard = { id: bid, title: cleanTitle, nodes: [], edges: [] };
    let saved = null;
    if (hasElectron && window.zaowuAPI?.saveInfiniteBoard) {
      try {
        saved = await window.zaowuAPI.saveInfiniteBoard(emptyBoard);
      } catch {
        setSaveFailed(true);
      }
    }
    const nextId = String(saved?.id || bid);
    const nextTitle = String(saved?.title || cleanTitle);
    const nextMeta = { id: nextId, title: nextTitle };
    if (activate) {
      dropSave();
      hydrateBoard({
        ...(saved && typeof saved === 'object' ? saved : {}),
        ...nextMeta,
        nodes: [],
        edges: [],
      }, '', { reconcileRestored: false });
    }
    setBoardsList((prev) => {
      const rest = Array.isArray(prev) ? prev.filter((b) => b && b.id !== nextId) : [];
      return [{
        id: nextId,
        title: nextTitle,
        nodeCount: 0,
        updatedAt: saved?.updatedAt || new Date().toISOString(),
      }, ...rest];
    });
    refreshBoardsList();
    return nextMeta;
  }, [hasElectron, flushSave, dropSave, hydrateBoard, refreshBoardsList, t]);

  // 响应 Agent 的 infinite.createBoard 命令：兼容返回完整画板、摘要或仅 boardId 的形态。
  const respondCreateBoardCommand = useCallback(async (env) => {
    const shouldActivate = env?.source !== 'agent' || followAgentRef.current;
    const data = env?.data && typeof env.data === 'object' ? env.data : {};
    const args = env?.args && typeof env.args === 'object' ? env.args : {};
    const embedded = [data.board, data.activeBoard, data.createdBoard]
      .find((b) => b && typeof b === 'object' && Array.isArray(b.nodes));
    if (embedded && String(embedded.id || '').trim()) {
      const embeddedId = String(embedded.id).trim();
      setBoardsList((prev) => {
        const rest = Array.isArray(prev) ? prev.filter((b) => b && b.id !== embeddedId) : [];
        return [{
          id: embeddedId,
          title: embedded.title || embeddedId,
          nodeCount: Array.isArray(embedded.nodes) ? embedded.nodes.length : 0,
          updatedAt: embedded.updatedAt || '',
        }, ...rest];
      });
      if (shouldActivate) {
        if (embeddedId === boardMetaRef.current?.id) dropSave();
        else flushSave();
        hydrateBoard(embedded, '', { reconcileRestored: false });
      }
      refreshBoardsList();
      return;
    }
    const candidate = data.board && typeof data.board === 'object'
      ? data.board
      : (data.activeBoard && typeof data.activeBoard === 'object' ? data.activeBoard : null);
    const boardId = String(candidate?.id || data.boardId || data.id || args.boardId || args.id || '').trim();
    const title = String(candidate?.title || data.title || args.title || args.boardTitle || '').trim();
    if (boardId) {
      let existing = null;
      if (hasElectron && typeof window.zaowuAPI?.listInfiniteBoards === 'function') {
        try {
          const fresh = await window.zaowuAPI.listInfiniteBoards();
          if (Array.isArray(fresh)) {
            setBoardsList(fresh);
            existing = fresh.find((b) => b && b.id === boardId) || null;
          }
        } catch {}
      }
      if (!existing && Array.isArray(data.boards)) {
        existing = data.boards.find((b) => b && b.id === boardId) || null;
      }
      if (existing) {
        if (shouldActivate && window.zaowuAPI?.loadInfiniteBoard) {
          flushSave();
          const loaded = await window.zaowuAPI.loadInfiniteBoard({ boardId }).catch(() => null);
          if (loaded) hydrateBoard(loaded, '', { reconcileRestored: false });
        }
        return;
      }
      await createBlankBoard({ id: boardId, title, activate: shouldActivate });
      return;
    }
    await createBlankBoard({ title, activate: shouldActivate });
  }, [hasElectron, flushSave, dropSave, hydrateBoard, createBlankBoard, refreshBoardsList]);

  useEffect(() => {
    if (initBoardDoneRef.current) return;
    initBoardDoneRef.current = true;
    const focusBid = String(agentFocus?.boardId || '').trim();
    const initBoardId = focusBid || 'default-board';
    const initNodeId = focusBid ? String(agentFocus?.nodeId || '').trim() : '';
    loadBoardById(initBoardId, initNodeId, { reconcileRestored: true });
  }, [loadBoardById, agentFocus?.boardId, agentFocus?.nodeId]);

  const lastSopSyncSeqRef = useRef(0);
  useEffect(() => {
    const seq = Number(sopSyncSignal?.seq || 0);
    if (!seq || seq === lastSopSyncSeqRef.current) return;
    lastSopSyncSeqRef.current = seq;
    const targetBoardId = String(sopSyncSignal?.boardId || '').trim();
    if (targetBoardId) loadBoardById(targetBoardId, '', { reconcileRestored: false });
  }, [sopSyncSignal, loadBoardById]);

  // 响应 Agent 画布跟随事件：跨画板自动切换 + 镜头聚焦目标节点 + 高亮脉冲框；回合结束或切出时立即清理焦点且不触发保存
  useEffect(() => {
    agentFocusSeqRef.current = Number(agentFocus?.seq || 0);
    if (!agentFocus || agentFocus.targetCanvas !== 'infinite' || !agentFocus.nodeId) {
      agentFocusNodeIdRef.current = '';
      agentFocusActionRef.current = '';
      setNodes((prev) => {
        if (!prev.some((n) => n.data?.isAgentFocus || n.data?.agentActionLabel)) return prev;
        const next = prev.map((n) => (
          (n.data?.isAgentFocus || n.data?.agentActionLabel)
            ? { ...n, data: { ...n.data, isAgentFocus: false, agentActionLabel: '' } }
            : n
        ));
        nodesRef.current = next;
        return next;
      });
      return;
    }
    if (!agentFocus.seq) return;
    const shouldPan = Boolean(followAgentRef.current || agentFocus.forceFocus);
    const targetBid = agentFocus.boardId || '';
    const targetNid = agentFocus.nodeId || '';
    if (shouldPan && targetBid && targetBid !== boardMetaRef.current?.id) {
      loadBoardById(targetBid, targetNid, { reconcileRestored: true });
      return;
    }
    setNodes((prev) => {
      const next = prev.map((n) => ({
        ...n,
        data: {
          ...n.data,
          isAgentFocus: Boolean(targetNid && n.id === targetNid),
          agentActionLabel: n.id === targetNid ? (agentFocus.actionLabel || '') : '',
        },
      }));
      nodesRef.current = next;
      return next;
    });
    if (shouldPan && targetNid) {
      focusCanvasNode(targetNid);
    }
  }, [agentFocus, loadBoardById, focusCanvasNode]);

  // 监听来自命令总线的无限画布同步更新 (P-01 / I-32 / M6.4 跨板切换 + 通用 infinite.* 实时刷新)
  useEffect(() => {
    if (!hasElectron || !window.zaowuAPI?.onCommandExecuted) return undefined;
    return window.zaowuAPI.onCommandExecuted((env) => {
      const cmdId = String(env?.commandId || '');
      if (!cmdId.startsWith('infinite.')) return;
      const isAgent = env.source === 'agent';

      // Agent 显式切板：优先使用命令随附的完整画板；否则通过现有 IPC 读取目标板。
      if (cmdId === 'infinite.switchBoard') {
        const data = env.data && typeof env.data === 'object' ? env.data : {};
        const args = env.args && typeof env.args === 'object' ? env.args : {};
        const embedded = [data.board, data.activeBoard]
          .find((item) => item && typeof item === 'object' && Array.isArray(item.nodes));
        const targetId = String(
          embedded?.id || data.board?.id || data.activeBoard?.id || data.boardId || args.boardId || args.id || '',
        ).trim();
        const isSameBoard = targetId === boardMetaRef.current?.id;
        // 跟随关闭时 Agent 不得强切当前视角，但仍刷新画板列表
        const shouldSwitch = !isAgent || followAgentRef.current;
        if (targetId && (isSameBoard || shouldSwitch)) {
          if (embedded && embedded.id === targetId) {
            if (isSameBoard) dropSave();
            else flushSave();
            hydrateBoard(embedded, '', { reconcileRestored: false });
            refreshBoardsList();
          } else {
            loadBoardById(targetId).catch(() => {});
          }
        } else {
          refreshBoardsList();
        }
        return;
      }

      if (cmdId === 'infinite.createBoard') {
        respondCreateBoardCommand(env).catch(() => {});
        return;
      }

      if (cmdId === 'infinite.deleteBoard') {
        const deletedId = String(env.data?.deletedId || env.args?.boardId || '').trim();
        const nextBoard = env.data?.nextBoard;
        if (deletedId && deletedId === boardMetaRef.current?.id) {
          if (nextBoard && Array.isArray(nextBoard.nodes)) {
            dropSave();
            hydrateBoard(nextBoard, '', { reconcileRestored: true });
            refreshBoardsList();
          } else {
            refreshBoardsList().then((fresh) => {
              const fallbackId = Array.isArray(fresh) && fresh[0]?.id ? fresh[0].id : 'default-board';
              loadBoardById(fallbackId).catch(() => {});
            });
          }
        } else {
          refreshBoardsList();
        }
        return;
      }

      // 仅完整画板才 hydrate，避免旧版/摘要型事件误清空当前节点
      const rawBoard = env.data?.board;
      const b = rawBoard && Array.isArray(rawBoard.nodes) ? rawBoard : null;
      const isSameBoard = Boolean(b && b.id === boardMetaRef.current?.id);
      const isPrioritySync = IMMEDIATE_SYNC_COMMANDS.has(cmdId);
      if (b && (isSameBoard || (isAgent && followAgentRef.current))) {
        if (isSameBoard) dropSave();
        else flushSave();
        const isBatchLayout = AUTO_FIT_COMMANDS.has(cmdId);
        const focusNid = (isAgent && !isBatchLayout && (isPrioritySync || agentAssistingRef.current))
          ? (env.data?.node?.id || env.args?.nodeId || env.args?.targetNodeId || '')
          : '';
        if (isAgent && focusNid) agentFocusNodeIdRef.current = focusNid;
        else if (isBatchLayout) agentFocusNodeIdRef.current = '';
        const hydrated = hydrateBoard(b, focusNid, { reconcileRestored: false });
        if (isBatchLayout) {
          requestAnimationFrame(() => {
            rfInstanceRef.current?.fitView?.({ padding: 0.16, duration: 280 });
          });
        } else if (isAgent && followAgentRef.current && focusNid) {
          focusCanvasNode(focusNid, hydrated);
        }
      }
      refreshBoardsList();
    });
  }, [hasElectron, dropSave, flushSave, hydrateBoard, focusCanvasNode, loadBoardById, refreshBoardsList, respondCreateBoardCommand]);

  // 订阅无限画布后台节点实时进度流（同步 Agent 触发的 running 状态、阶段与真实百分比，不触发重度 save）
  useEffect(() => {
    if (!hasElectron || !window.zaowuAPI?.onInfiniteNodeProgress) return undefined;
    return window.zaowuAPI.onInfiniteNodeProgress((ev) => {
      if (!ev || !ev.nodeId) return;
      const expectedBoardId = String(ev.boardId || '');
      const curBoardId = String(boardMetaRef.current?.id || '');
      const activeBoardId = expectedBoardId || curBoardId || 'default-board';
      const key = `${activeBoardId}::${ev.nodeId}`;
      if (ev.runToken && runTokenByNodeRef.current.get(key) !== ev.runToken) return;
      if (expectedBoardId && curBoardId && expectedBoardId !== curBoardId) {
        const proj = workspaceStore.executionProjection;
        if (proj.hasLive(expectedBoardId, ev.nodeId)) {
          const bgPatch = projectProgressEvent(proj.getLiveData(expectedBoardId, ev.nodeId) || {}, ev, { locked: proj.isLocked(expectedBoardId, ev.nodeId) });
          if (bgPatch) proj.observePatch(expectedBoardId, ev.nodeId, bgPatch);
        }
        return;
      }

      const msg = String(ev.message || ev.progressText || '').trim();
      const evStage = String(ev.stage || ev.phase || '').trim();
      const rawPct = typeof ev.progress === 'number'
        ? ev.progress
        : (typeof ev.percent === 'number'
          ? ev.percent
          : (typeof ev.progressPercent === 'number' ? ev.progressPercent : null));
      const hasPctField = ev.progress !== undefined || ev.percent !== undefined || ev.progressPercent !== undefined;
      const evPct = rawPct !== null && Number.isFinite(rawPct)
        ? Math.max(0, Math.min(100, Math.round(rawPct)))
        : null;
      const forceRunning = ev.status === 'running' || ev.isBusy === true;
      const forcePending = ev.status === 'remote_pending';
      const forceTerminal = ev.status === 'done' || ev.status === 'error' || ev.status === 'prompted' || ev.status === 'interrupted' || ev.status === 'cancelled';

      if (!msg && !evStage && !hasPctField && !forceRunning && !forcePending && !forceTerminal) return;
      if (!forceTerminal && workspaceStore.executionProjection.isLocked(activeBoardId, ev.nodeId)) return;

      setNodes((prev) => {
        let changed = false;
        const next = prev.map((n) => {
          if (n.id !== ev.nodeId) return n;
          const isCurActive = Boolean(
            n.data?.isBusy
            || n.data?.status === 'running'
            || n.data?.status === 'queued'
            || n.data?.status === 'remote_pending',
          );
          if (['done', 'error', 'interrupted', 'cancelled'].includes(n.data?.status) && !forceTerminal) return n;
          if (!isCurActive && !forceRunning && !forcePending && !forceTerminal) return n;

          const patch = {};
          if (forcePending) {
            patch.isBusy = false;
            patch.status = 'remote_pending';
            patch.busyText = '';
            patch.busyPercent = null;
            patch.busyStage = '';
            patch.errorText = '';
            if (ev.remoteTask) patch.remoteTask = ev.remoteTask;
          } else if (forceRunning) {
            patch.isBusy = true;
            patch.status = 'running';
            patch.errorText = '';
            if (ev.remoteTask !== undefined) patch.remoteTask = ev.remoteTask;
          } else if (forceTerminal) {
            patch.isBusy = false;
            patch.status = ev.status;
            patch.busyPercent = null;
            patch.busyStage = '';
            patch.remoteTask = null;
            if (ev.status === 'error' && msg) patch.errorText = msg;
            patch.busyText = '';
          }
          if (!forceTerminal && !forcePending) {
            if (msg) patch.busyText = msg;
            if (evStage) patch.busyStage = evStage;
            if (hasPctField) {
              patch.busyPercent = evPct !== null
                ? evPct
                : (evStage === 'retrying' ? (n.data?.busyPercent ?? null) : null);
            }
          }

          const diff = Object.keys(patch).some((k) => n.data?.[k] !== patch[k]);
          if (!diff) return n;
          changed = true;
          workspaceStore.executionProjection.observePatch(activeBoardId, ev.nodeId, patch);
          return { ...n, data: { ...n.data, ...patch } };
        });
        if (changed) nodesRef.current = next;
        return changed ? next : prev;
      });
    });
  }, [hasElectron]);

  // 断线清忙碌：网络/通道断开后不再保留假转圈，转为已中断待核实等待手动重试。
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onOffline = () => {
      const bid = boardMetaRef.current?.id || 'default-board';
      let changed = false;
      const next = nodesRef.current.map((n) => {
        const d = n.data || {};
        if (!(d.isBusy || d.status === 'running' || d.status === 'queued')) return n;
        changed = true;
        workspaceStore.executionProjection.endLive(bid, n.id);
        return { ...n, data: { ...d, ...clearBusyPatch({ status: 'interrupted', errorText: '', interruptedReason: 'disconnect' }) } };
      });
      if (changed) { nodesRef.current = next; setNodes(next); scheduleSave(next, edgesRef.current); }
    };
    window.addEventListener('offline', onOffline);
    return () => window.removeEventListener('offline', onOffline);
  }, [scheduleSave]);

  // 超长排队后台低频静默续查：串行逐个查询，避免多张卡同时请求上游造成雪崩。
  useEffect(() => {
    if (!hasElectron || !window.zaowuAPI?.refreshInfiniteRemoteTask) return undefined;
    const timer = setInterval(async () => {
      if (remoteTrackingRef.current) return;
      const bid = boardMetaRef.current?.id || 'default-board';
      const pending = nodesRef.current.filter((n) => (
        n.data?.status === 'remote_pending'
        && n.data?.remoteTask
        && String(n.data.remoteTask.taskId || '').trim()
      ));
      if (pending.length === 0) return;
      remoteTrackingRef.current = true;
      try {
        for (const n of pending) {
          if (boardMetaRef.current?.id !== bid) break;
          try {
            const res = await window.zaowuAPI.refreshInfiniteRemoteTask({ boardId: bid, nodeId: n.id });
            if (res?.node?.data) {
              patchNodeData(n.id, res.node.data);
            } else if (res?.state === 'pending' && res.remoteTask) {
              patchNodeData(n.id, { status: 'remote_pending', isBusy: false, remoteTask: res.remoteTask });
            }
          } catch {
            // 单卡查询失败不影响其余卡片继续跟踪。
          }
        }
      } finally {
        remoteTrackingRef.current = false;
      }
    }, 27000);
    return () => clearInterval(timer);
  }, [hasElectron, patchNodeData]);

  const handleRenameBoardConfirm = async (targetBoardId, newName) => {
    const targetId = String(targetBoardId || '').trim();
    const clean = String(newName || '').trim();
    setRenamingBoardId('');
    if (!targetId || !clean) return;
    const currentMeta = boardMetaRef.current;
    const isCurrent = currentMeta?.id === targetId;
    const prevTitle = String(
      (isCurrent ? currentMeta?.title : '')
      || (Array.isArray(boardsListRef.current)
        ? (boardsListRef.current.find((b) => b && b.id === targetId)?.title || '')
        : ''),
    );
    const applyTitle = (title) => {
      setBoardsList((prev) => (
        Array.isArray(prev)
          ? prev.map((b) => (b && b.id === targetId ? { ...b, title } : b))
          : prev
      ));
      if (isCurrent) {
        const nextMeta = { ...(boardMetaRef.current || currentMeta || { id: targetId }), id: targetId, title };
        boardMetaRef.current = nextMeta;
        setBoardMeta(nextMeta);
      }
    };
    if (!hasElectron || !window.zaowuAPI?.renameInfiniteBoard) {
      applyTitle(clean);
      return;
    }
    // 乐观更新标题，确保挂起中的自动保存与头部标题立即使用新名称
    applyTitle(clean);
    try {
      const res = await window.zaowuAPI.renameInfiniteBoard({ boardId: targetId, title: clean });
      const savedTitle = String(res?.board?.title || clean);
      if (Array.isArray(res?.boards)) setBoardsList(res.boards);
      else applyTitle(savedTitle);
      if (isCurrent) {
        const nextMeta = { ...(boardMetaRef.current || currentMeta || { id: targetId }), id: targetId, title: savedTitle };
        boardMetaRef.current = nextMeta;
        setBoardMeta(nextMeta);
      }
    } catch {
      if (prevTitle) applyTitle(prevTitle);
    }
  };

  const handleDeleteBoardById = async (targetBoardId) => {
    if (!targetBoardId || !hasElectron || !window.zaowuAPI?.deleteInfiniteBoard) return;
    const targetTitle = boardsList.find((b) => b.id === targetBoardId)?.title || targetBoardId;
    if (onRequestConfirm) {
      const ok = await onRequestConfirm({
        title: t('infinite.deleteBoardTitle'),
        message: t('infinite.deleteBoardMsg', { title: targetTitle }),
        detail: t('infinite.deleteBoardDetail'),
        confirmLabel: t('infinite.deleteBoardConfirm'),
        cancelLabel: t('infinite.deleteBoardCancel'),
        tone: 'danger',
      });
      if (!ok) return;
    }
    if (targetBoardId === boardMetaRef.current?.id) dropSave();
    const res = await window.zaowuAPI.deleteInfiniteBoard({ boardId: targetBoardId });
    if (Array.isArray(res?.boards)) setBoardsList(res.boards);
    if (targetBoardId === boardMetaRef.current?.id) {
      if (res?.nextBoard) {
        hydrateBoard(res.nextBoard, '', { reconcileRestored: true });
      } else {
        refreshBoardsList().then((fresh) => {
          const fallbackId = Array.isArray(fresh) && fresh[0]?.id ? fresh[0].id : 'default-board';
          loadBoardById(fallbackId).catch(() => {});
        });
      }
    } else if (!Array.isArray(res?.boards)) {
      refreshBoardsList();
    }
  };

  // 并排建卡辅助函数（I-14 / I-15 / D-20 / CV04 防悬空连线）
  const appendSideCards = useCallback((sourceNode, specs = []) => {
    if (!specs.length) return [];
    const liveSource = sourceNode ? nodesRef.current.find((n) => n.id === sourceNode.id) : null;
    if (sourceNode && !liveSource) return [];
    const basePos = liveSource?.position || sourceNode?.position || { x: 200, y: 120 };
    const dims = getCardDimensions(
      normalizeNodeKind(liveSource?.type || sourceNode?.type),
      liveSource?.data?.ratio || sourceNode?.data?.ratio,
      liveSource?.data?.actualWidth || sourceNode?.data?.actualWidth || 0,
      liveSource?.data?.actualHeight || sourceNode?.data?.actualHeight || 0,
    );
    const createdNodes = [];
    const createdEdges = [];
    const existingIds = new Set(nodesRef.current.map((n) => n.id));

    const occupiedNodes = [...nodesRef.current];
    specs.forEach((sp, i) => {
      let nid = `${sp.type || 'image'}_${Date.now().toString(36)}_${i + 1}`;
      while (existingIds.has(nid)) nid += 'x';
      existingIds.add(nid);
      const spKind = normalizeNodeKind(sp.type || 'image');
      const spDims = getCardDimensions(spKind, sp.data?.ratio || '16:9', sp.data?.actualWidth || 0, sp.data?.actualHeight || 0);
      let pos = sp.position || {
        x: Math.round(basePos.x + dims.w + 80),
        y: Math.round(basePos.y + i * (spDims.h + 48)),
      };
      if (!sp.position) {
        const collides = (x, y) => occupiedNodes.some((n) => {
          const nx = Number(n?.position?.x);
          const ny = Number(n?.position?.y);
          if (!Number.isFinite(nx) || !Number.isFinite(ny)) return false;
          const nd = getCardDimensions(normalizeNodeKind(n.type), n.data?.ratio || '16:9', n.data?.actualWidth || 0, n.data?.actualHeight || 0);
          return x < nx + nd.w + 24 && x + spDims.w + 24 > nx && y < ny + nd.h + 36 && y + spDims.h + 36 > ny;
        });
        for (let guard = 0; guard < 24 && collides(pos.x, pos.y); guard++) {
          pos = { x: pos.x, y: pos.y + spDims.h + 48 };
        }
      }
      const node = decorateNodeHandlers({
        id: nid,
        type: sp.type || 'image',
        position: pos,
        data: sp.data || {},
      });
      createdNodes.push(node);
      occupiedNodes.push(node);
      if (liveSource) {
        createdEdges.push({
          id: `ie_${liveSource.id}_${nid}`,
          source: liveSource.id,
          target: nid,
          label: sp.edgeLabel || '',
          style: { stroke: 'var(--rf-edge)', strokeWidth: 1.7 },
        });
      }
    });

    setNodes((prev) => {
      const next = [...prev, ...createdNodes];
      nodesRef.current = next;
      setEdges((eprev) => {
        const enext = [...eprev, ...createdEdges];
        edgesRef.current = enext;
        scheduleSave(next, enext);
        return enext;
      });
      return next;
    });

    return createdNodes;
  }, [decorateNodeHandlers, scheduleSave]);

  const deriveNextStepRef = useRef(null);
  deriveNextStepRef.current = (sourceNodeId, actionKind) => {
    const srcNode = nodesRef.current.find((n) => n.id === sourceNodeId);
    if (!srcNode) return;
    const baseTitle = srcNode.data?.title || t('infinite.card');
    if (actionKind === 'text_to_image') {
      const promptText = srcNode.data?.textResult || srcNode.data?.prompt || srcNode.data?.content || '';
      const created = appendSideCards(srcNode, [{
        type: 'image',
        edgeLabel: t('infinite.edgeDerived'),
        data: {
          title: t('infinite.derivedCard', { title: baseTitle }),
          ratio: '16:9',
          count: 1,
          prompt: promptText,
        },
      }]);
      if (created[0]) focusCanvasNode(created[0].id);
      return;
    }
    if (actionKind === 'image_to_video') {
      const created = appendSideCards(srcNode, [{
        type: 'video',
        edgeLabel: t('infinite.edgeMotion'),
        data: {
          title: t('infinite.motionCard', { title: baseTitle }),
          ratio: srcNode.data?.ratio || '16:9',
          route: 'auto',
          prompt: srcNode.data?.prompt || srcNode.data?.cameraMove || '',
        },
      }]);
      if (created[0]) focusCanvasNode(created[0].id);
      return;
    }
    if (actionKind === 'video_to_compose') {
      const curNodes = nodesRef.current;
      const curEdges = edgesRef.current;
      const doneVideoNodes = curNodes.filter((n) => (
        n.id === sourceNodeId
        || (normalizeNodeKind(n.type) === 'video' && Boolean(n.data?.videoPath))
      ));
      let composeNode = curNodes.find((n) => normalizeNodeKind(n.type) === 'compose');
      let nextNodes = curNodes;
      let nextEdges = curEdges;
      if (!composeNode) {
        const maxVideoX = doneVideoNodes.reduce((mx, n) => Math.max(mx, Number(n.position?.x) || 1200), 1200);
        const avgY = doneVideoNodes.reduce((sum, n) => sum + (Number(n.position?.y) || 80), 0) / Math.max(1, doneVideoNodes.length);
        let cid = `compose_${Date.now().toString(36)}`;
        while (curNodes.some((n) => n.id === cid)) cid += 'x';
        composeNode = decorateNodeHandlers({
          id: cid,
          type: 'compose',
          position: { x: Math.max(1580, Math.round(maxVideoX + 380)), y: Math.round(avgY) },
          data: {
            clipOrder: 'connections',
            title: t('infinite.composeOut'),
            ratio: srcNode.data?.ratio || '16:9',
          },
        });
        nextNodes = [...curNodes, composeNode];
      }
      const existingEdgePairs = new Set(curEdges.map((e) => `${e.source}::${e.target}`));
      const addedEdges = [];
      doneVideoNodes.forEach((vn) => {
        const pairKey = `${vn.id}::${composeNode.id}`;
        if (existingEdgePairs.has(pairKey)) return;
        existingEdgePairs.add(pairKey);
        addedEdges.push({
          id: `ie_${vn.id}_${composeNode.id}`,
          source: vn.id,
          target: composeNode.id,
          label: t('infinite.mergeFilm'),
          style: { stroke: 'var(--rf-edge)', strokeWidth: 1.7 },
        });
      });
      nextEdges = [...curEdges, ...addedEdges];
      nodesRef.current = nextNodes;
      edgesRef.current = nextEdges;
      setNodes(nextNodes);
      setEdges(nextEdges);
      scheduleSave(nextNodes, nextEdges);
      focusCanvasNode(composeNode.id, nextNodes);
    }
  };

  // 真实节点执行引擎（7 类卡片全接真实主进程引擎，CV04 严格校验 boardId/nodeId/runToken）
  const runNodeRef = useRef(null);
  runNodeRef.current = (nodeId, opts = {}) => executeInfiniteCanvasNode({
    nodeId,
    nodes: nodesRef.current,
    boardId: boardMetaRef.current.id,
    appState,
    characterBank,
    cancelledIdsRef,
    nextRunToken,
    isRunActive,
    collectUpstream,
    patchNodeData: ((runBid) => (targetNodeId, patch) => patchNodeDataForBoard(runBid, targetNodeId, patch))(boardMetaRef.current.id || 'default-board'),
    appendSideCards,
    forceLocal: Boolean(opts?.forceLocal),
  });

  // CV18：从分镜生图环节钻取时，逐张把已产出分镜图建为对应画布卡（不建单张空卡，不填 systemPrompt）
  useEffect(() => {
    if (!drillContext?.nodeId) return;
    const rawFrames = Array.isArray(drillContext.visualFrames) && drillContext.visualFrames.length > 0
      ? drillContext.visualFrames
      : (Array.isArray(drillContext.shotAssets) ? drillContext.shotAssets : []);

    const normalizedFrames = rawFrames
      .map((item, idx) => {
        if (!item) return null;
        const filePath = item.path || item.filePath || '';
        const isVid = item.mediaKind === 'video' || /\.(mp4|mov|webm|mkv)$/i.test(filePath);
        const shotIdx = typeof item.shotIndex === 'number' ? item.shotIndex : idx;
        const shotNo = item.shotNo || shotIdx + 1;
        return {
          shotIndex: shotIdx,
          shotNo,
          filePath,
          isVid,
          prompt: item.visualPrompt || item.prompt || '',
          note: item.note || '',
          isPlaceholder: Boolean(item._placeholder === true || item.isPlaceholder === true),
        };
      })
      .filter((f) => f && f.filePath);

    if (normalizedFrames.length > 0) {
      const startY = nodesRef.current.reduce((mx, n) => Math.max(mx, (n.position?.y || 0) + 230), 100);
      const toCreate = [];
      let firstMatchedId = '';
      normalizedFrames.forEach((f, i) => {
        const hit = nodesRef.current.find(
          (n) => (n.data?.drillNodeId === drillContext.nodeId && n.data?.drillShotIndex === f.shotIndex)
            || (f.filePath && (n.data?.imagePath === f.filePath || n.data?.videoPath === f.filePath)),
        );
        if (hit) {
          if (!firstMatchedId) firstMatchedId = hit.id;
          return;
        }
        const col = i % 3;
        const row = Math.floor(i / 3);
        toCreate.push(decorateNodeHandlers({
          id: `drill_${Date.now().toString(36)}_${f.shotIndex}_${i}`,
          type: f.isVid ? 'video' : 'image',
          position: { x: 100 + col * 340, y: startY + row * 230 },
          data: {
            title: t('infinite.drillShot', { node: drillContext.nodeTitle || t('infinite.storyboard'), no: f.shotNo }),
            drillNodeId: drillContext.nodeId,
            drillShotIndex: f.shotIndex,
            drillShotNo: f.shotNo,
            prompt: f.prompt,
            ratio: '16:9',
            status: 'done',
            ...(f.isVid ? { videoPath: f.filePath } : { imagePath: f.filePath }),
            _placeholder: f.isPlaceholder,
            badgeText: f.note || '',
          },
        }));
      });

      if (toCreate.length > 0) {
        setNodes((prev) => {
          const next = [...prev, ...toCreate];
          nodesRef.current = next;
          scheduleSave(next, edgesRef.current);
          return next;
        });
        setSelectedId(toCreate[0].id);
        setTimeout(() => rfInstanceRef.current?.fitView?.({ padding: 0.18, duration: 260 }), 80);
      } else if (firstMatchedId) {
        focusCanvasNode(firstMatchedId);
      }
      return;
    }

    const title = t('infinite.finetune', { node: drillContext.nodeTitle || t('infinite.storyboardFrame') });
    const exists = nodesRef.current.find((n) => n.data?.drillNodeId === drillContext.nodeId);
    if (!exists) {
      const created = decorateNodeHandlers({
        id: `drill_${Date.now().toString(36)}`,
        type: 'image',
        position: { x: 180, y: 120 },
        data: {
          title,
          drillNodeId: drillContext.nodeId,
          drillShotIndex: 0,
          drillShotNo: 1,
          prompt: '',
          ratio: '16:9',
        },
      });
      setNodes((prev) => {
        const next = [...prev, created];
        nodesRef.current = next;
        scheduleSave(next, edgesRef.current);
        return next;
      });
      setSelectedId(created.id);
    } else {
      focusCanvasNode(exists.id);
    }
  }, [drillContext, decorateNodeHandlers, scheduleSave, focusCanvasNode]);

  // 对话区多套风格样张一键平铺到无限画布并适应画面
  const lastSyncSeqRef = useRef(0);
  useEffect(() => {
    if (!syncImagesBatch?.seq || syncImagesBatch.seq === lastSyncSeqRef.current) return;
    lastSyncSeqRef.current = syncImagesBatch.seq;
    const list = Array.isArray(syncImagesBatch.images) ? syncImagesBatch.images : [];
    if (list.length === 0) return;

    const existingPaths = new Set(nodesRef.current.map((n) => n.data?.imagePath).filter(Boolean));
    const toCreate = list.filter((im) => im?.path && !existingPaths.has(im.path));
    if (toCreate.length > 0) {
      const startY = nodesRef.current.reduce((mx, n) => Math.max(mx, (n.position?.y || 0) + 240), 100);
      const created = toCreate.map((im, idx) => decorateNodeHandlers({
        id: `style_card_${Date.now().toString(36)}_${idx}`,
        type: 'image',
        position: { x: 100 + idx * 340, y: startY },
        data: {
          title: im.label || im.fileName || t('infinite.styleSample', { n: idx + 1 }),
          ratio: '16:9',
          imagePath: im.path,
          status: 'done',
          prompt: t('infinite.styleSampleFrom', { name: im.label || im.fileName }),
        },
      }));
      setNodes((prev) => {
        const next = [...prev, ...created];
        nodesRef.current = next;
        scheduleSave(next, edgesRef.current);
        return next;
      });
      setSelectedId(created[0].id);
    }
    setTimeout(() => rfInstance?.fitView?.({ padding: 0.18, duration: 280 }), 80);
  }, [syncImagesBatch, decorateNodeHandlers, scheduleSave, rfInstance]);

  const handleAddNodeByType = (type, pos) => {
    const meta = CARD_TYPE_META[type] || CARD_TYPE_META.image;
    const sameTypeCount = nodesRef.current.filter((n) => normalizeNodeKind(n.type) === type).length + 1;
    const fallbackPos = pos || { x: 140 + (nodesRef.current.length % 4) * 320, y: 110 + Math.floor(nodesRef.current.length / 4) * 230 };
    const created = decorateNodeHandlers({
      id: `${type}_${Date.now().toString(36)}`,
      type,
      position: { x: Math.round(fallbackPos.x), y: Math.round(fallbackPos.y) },
      data: {
        title: `${meta.labelKey ? t(meta.labelKey) : meta.label} ${sameTypeCount}`,
        ratio: '16:9',
        count: 1,
        route: type === 'video' ? 'auto' : undefined,
      },
    });
    setNodes((prev) => {
      const next = [...prev, created];
      nodesRef.current = next;
      scheduleSave(next, edgesRef.current);
      return next;
    });
    setSelectedId(created.id);
    setAddMenuPos(null);
  };

  const fitCanvasViewport = useCallback(() => {
    requestAnimationFrame(() => {
      rfInstanceRef.current?.fitView?.({ padding: 0.16, duration: 280 });
    });
  }, []);

  const handleAutoLayoutBoard = useCallback(async () => {
    const boardId = boardMetaRef.current?.id || 'default-board';
    const execFn = window.zaowuAPI?.executeCommand;
    const dispatchFn = window.zaowuAPI?.dispatchCommand;
    if (hasElectron && (typeof execFn === 'function' || typeof dispatchFn === 'function')) {
      try {
        flushSave();
        const res = typeof execFn === 'function'
          ? await execFn('infinite.autoLayout', { boardId })
          : await dispatchFn('infinite.autoLayout', { boardId }, 'ui');
        const nextBoard = res?.data?.board || res?.board;
        if (nextBoard) {
          dropSave();
          hydrateBoard(nextBoard, '', { reconcileRestored: false });
          fitCanvasViewport();
          return;
        }
      } catch {
        // 回退至本地同款防碰撞列排算法
      }
    }
    const arranged = computeLocalStoryboardAutoLayout(nodesRef.current);
    nodesRef.current = arranged;
    setNodes(arranged);
    scheduleSave(arranged, edgesRef.current);
    fitCanvasViewport();
  }, [hasElectron, flushSave, dropSave, hydrateBoard, scheduleSave, fitCanvasViewport]);

  const handleArrangeByType = () => {
    handleAutoLayoutBoard();
  };

  const handleDeleteNode = (nodeId) => {
    const bid = boardMetaRef.current?.id || 'default-board';
    invalidateRunToken(bid, nodeId);
    cancelledIdsRef.current.add(nodeId);
    const deleting = nodesRef.current.find((n) => n.id === nodeId);
    if (deleting?.data?.isBusy || deleting?.data?.status === 'running') {
      try {
        const cancelFn = window.zaowuAPI?.cancelInfiniteNode || window.zaowu?.cancelInfiniteNode;
        Promise.resolve(cancelFn?.({ boardId: bid, nodeId })).catch(() => {});
      } catch {}
    }
    setNodes((prev) => {
      const next = prev.filter((n) => n.id !== nodeId);
      nodesRef.current = next;
      setEdges((eprev) => {
        const enext = eprev.filter((e) => e.source !== nodeId && e.target !== nodeId);
        edgesRef.current = enext;
        scheduleSave(next, enext);
        return enext;
      });
      return next;
    });
    if (selectedId === nodeId) setSelectedId('');
  };

  const handleStage3DCapture = async (startDataUrl, d3Meta) => {
    if (!editing3dNodeId) return;
    const s3dNode = nodesRef.current.find((n) => n.id === editing3dNodeId);
    let savedStartPath = d3Meta?.startPngPath || '';
    let savedEndPath = d3Meta?.endSnapshotPath || '';

    if (!savedStartPath && startDataUrl && window.zaowuAPI?.saveInfiniteSnapshot) {
      try {
        const snapRes = await window.zaowuAPI.saveInfiniteSnapshot({
          boardId: boardMetaRef.current.id,
          nodeId: `${editing3dNodeId}_start`,
          dataUrl: startDataUrl,
        });
        savedStartPath = snapRes?.path || '';
      } catch {}
    }

    if (!savedEndPath && d3Meta?.endDataUrl && window.zaowuAPI?.saveInfiniteSnapshot) {
      try {
        const snapEndRes = await window.zaowuAPI.saveInfiniteSnapshot({
          boardId: boardMetaRef.current.id,
          nodeId: `${editing3dNodeId}_end`,
          dataUrl: d3Meta.endDataUrl,
        });
        savedEndPath = snapEndRes?.path || '';
      } catch {}
    }

    // 剥离大体积 DataURL 避免写入画板 JSON 造成膨胀
    const {
      startDataUrl: _sUrl,
      endDataUrl: _eUrl,
      exportError: _expErr,
      ...cleanMeta
    } = d3Meta || {};

    patchNodeData(editing3dNodeId, {
      ...cleanMeta,
      startPngPath: savedStartPath,
      endSnapshotPath: savedEndPath,
      snapshotPath: savedStartPath || s3dNode?.data?.snapshotPath || '',
      status: 'done',
    });

    // D-20：回传在无限画布并排新增首帧、尾帧、运镜预演视频卡并连线
    if (s3dNode && !d3Meta?.webglFallbackOnly) {
      const durStr = `${d3Meta?.durationSec || 4}.0s`;
      const baseTitle = s3dNode.data?.title || t('infinite.stage3d');
      const specs = [];
      if (savedStartPath) {
        specs.push({
          type: 'image',
          edgeLabel: t('infinite.firstFrame'),
          data: {
            title: t('infinite.firstFrameCard', { title: baseTitle }),
            ratio: '16:9',
            imagePath: savedStartPath,
            badgeText: t('infinite.firstFrameBadge'),
            status: 'done',
          },
        });
      }
      if (savedEndPath) {
        specs.push({
          type: 'image',
          edgeLabel: t('infinite.lastFrame'),
          data: {
            title: t('infinite.lastFrameCard', { title: baseTitle, dur: durStr }),
            ratio: '16:9',
            imagePath: savedEndPath,
            badgeText: t('infinite.lastFrameBadge'),
            status: 'done',
          },
        });
      }
      if (d3Meta?.previsMp4Path) {
        specs.push({
          type: 'video',
          edgeLabel: t('infinite.movePreview'),
          data: {
            title: t('infinite.movePreviewCard', { title: baseTitle }),
            ratio: '16:9',
            videoPath: d3Meta.previsMp4Path,
            durationSec: d3Meta.durationSec || 4,
            route: 'motion',
            badgeText: t('infinite.movePreviewBadge'),
            status: 'done',
          },
        });
      }
      const created = appendSideCards(s3dNode, specs);
      if (created.length > 0) {
        setTimeout(() => {
          rfInstanceRef.current?.fitView?.({ padding: 0.22, duration: 280 });
        }, 90);
      }
    }
  };

  const renderedNodeCacheRef = useRef(new Map());
  const renderedNodes = useMemo(() => {
    const incomingMap = new Map();
    edges.forEach((e) => {
      if (!incomingMap.has(e.target)) incomingMap.set(e.target, []);
      incomingMap.get(e.target).push(e.source);
    });
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const uiLang = uiPrefs?.language === 'en-US' ? 'en-US' : 'zh-CN';
    const prevCache = renderedNodeCacheRef.current;
    const nextCache = new Map();

    const result = nodes.map((n) => {
      const k = normalizeNodeKind(n.type);
      const srcIds = incomingMap.get(n.id) || [];
      const upNodes = srcIds
        .map((sid) => nodeById.get(sid))
        .filter(Boolean)
        .slice()
        .sort((a, b) => ((a.position?.y || 0) - (b.position?.y || 0)) || ((a.position?.x || 0) - (b.position?.x || 0)));
      const upstreamImages = upNodes
        .map((un) => {
          const pathVal = getResultImage(un.data);
          if (!pathVal) return null;
          return {
            nodeId: un.id,
            title: un.data?.title || t('infinite.upstreamFrame'),
            path: pathVal,
            kind: normalizeNodeKind(un.type),
            actualWidth: Number(un.data?.actualWidth || 0),
            actualHeight: Number(un.data?.actualHeight || 0),
            ratio: un.data?.ratio || '',
          };
        })
        .filter(Boolean);
      const refDimNode = upstreamImages.find((u) => (u.actualWidth > 0 && u.actualHeight > 0) || u.ratio)
        || upNodes.map((un) => un.data).find((d) => (Number(d?.actualWidth) > 0 && Number(d?.actualHeight) > 0) || d?.ratio)
        || null;
      const upstreamWidth = Number(refDimNode?.actualWidth || 0);
      const upstreamHeight = Number(refDimNode?.actualHeight || 0);
      const upstreamRatio = String(refDimNode?.ratio || '');
      const hasUpstreamVisual = upstreamImages.length > 0;
      const upstreamVideoCount = upNodes.filter((un) => {
        const uk = normalizeNodeKind(un.type);
        return (uk === 'video' && Boolean(un.data?.videoPath))
          || (uk === 'stage3d' && Boolean(un.data?.previsMp4Path));
      }).length;
      const upstreamAudioCount = upNodes.filter(
        (un) => normalizeNodeKind(un.type) === 'audio' && Boolean(un.data?.audioPath),
      ).length;
      const effectiveVideoRoute = k === 'video'
        ? resolveEffectiveVideoRoute({ nodeData: n.data, hasUpstreamVisual, appState })
        : null;

      // 通过签名比对复用未变化节点的对象引用，防止击穿 React.memo(CanvasCardNode)
      const upSig = upstreamImages.map((u) => `${u.nodeId}:${u.path}:${u.actualWidth}x${u.actualHeight}:${u.ratio}`).join('|');
      const derivedSig = `${upSig}#${upstreamWidth}x${upstreamHeight}#${upstreamRatio}#${upstreamVideoCount}#${upstreamAudioCount}#${uiLang}#${effectiveVideoRoute ? `${effectiveVideoRoute.route}:${effectiveVideoRoute.missingExplicitModel}` : ''}`;
      const cached = prevCache.get(n.id);
      if (cached && cached.rawNode === n && cached.derivedSig === derivedSig) {
        nextCache.set(n.id, cached);
        return cached.rendered;
      }

      const rendered = {
        ...n,
        data: {
          ...n.data,
          hasUpstreamVisual,
          upstreamImages,
          upstreamWidth,
          upstreamHeight,
          upstreamRatio,
          upstreamVideoCount,
          upstreamAudioCount,
          uiLanguage: uiLang,
          ...(effectiveVideoRoute ? { effectiveVideoRoute } : {}),
        },
      };
      nextCache.set(n.id, { rawNode: n, derivedSig, rendered });
      return rendered;
    });

    renderedNodeCacheRef.current = nextCache;
    return result;
  }, [nodes, edges, appState, uiPrefs?.language]);

  const selectedNode = useMemo(() => renderedNodes.find((n) => n.id === selectedId) || null, [renderedNodes, selectedId]);
  const selectedKind = selectedNode ? normalizeNodeKind(selectedNode.type) : '';
  const onSelectedNodeChangeRef = useRef(onSelectedNodeChange);
  onSelectedNodeChangeRef.current = onSelectedNodeChange;

  useEffect(() => {
    if (!clearSelectionSignal) return;
    setSelectedId('');
  }, [clearSelectionSignal]);

  useEffect(() => {
    if (typeof onSelectedNodeChangeRef.current !== 'function') return;
    if (!selectedNode) {
      onSelectedNodeChangeRef.current(null);
      return;
    }
    const kindMeta = CARD_TYPE_META?.[selectedKind] || {};
    const kindLabel = kindMeta.labelKey ? t(kindMeta.labelKey) : (kindMeta.label || selectedKind || t('infinite.canvasCard'));
    onSelectedNodeChangeRef.current({
      id: selectedNode.id,
      boardId: boardMeta?.id || 'default-board',
      boardTitle: boardMeta?.title || t('infinite.board'),
      title: selectedNode.data?.title || kindLabel || selectedNode.id,
      kind: selectedKind || selectedNode.type || 'card',
      kindLabel,
      canvas: 'infinite',
    });
  }, [selectedNode?.id, selectedNode?.data?.title, selectedKind, boardMeta?.id, boardMeta?.title]);
  const selectedNodeModelOptions = useMemo(
    () => buildNodeModelOptions(selectedKind, appState, selectedNode?.data?.model || '', selectedNode?.data?.modelProviderId || '', language),
    [selectedKind, appState, selectedNode?.data?.model, selectedNode?.data?.modelProviderId, language],
  );
  const selectedEffectiveModel = selectedNode?.data?.model || getDefaultSlotModel(selectedKind, appState) || '';

  useEffect(() => {
    setCustomModelMode(false);
    setCustomModelDraft('');
  }, [selectedId]);

  const viewerNode = useMemo(() => nodes.find((n) => n.id === viewerNodeId) || null, [nodes, viewerNodeId]);
  const handoffNode = useMemo(() => nodes.find((n) => n.id === handoffNodeId) || null, [nodes, handoffNodeId]);
  const handoffRefImages = useMemo(() => {
    if (!handoffNode) return [];
    const seen = new Set();
    const refs = [];
    const pushRef = (p) => {
      const clean = String(p || '').trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      refs.push(clean);
    };
    const up = collectUpstream(handoffNode.id);
    (up.imagePaths || []).forEach(pushRef);
    const selfImg = getResultImage(handoffNode.data);
    if (selfImg) pushRef(selfImg);
    const promptText = String(handoffNode.data?.prompt || '');
    (Array.isArray(characterBank) ? characterBank : []).forEach((ch) => {
      if (ch?.path && ch?.name && promptText.includes(`@${ch.name}`)) pushRef(ch.path);
    });
    return refs;
  }, [handoffNode, collectUpstream, characterBank]);

  const handoffCharacterAnchor = useMemo(() => {
    if (!handoffNode) return '';
    const promptText = String(handoffNode.data?.prompt || '');
    const hits = (Array.isArray(characterBank) ? characterBank : [])
      .filter((ch) => ch?.name && promptText.includes(`@${ch.name}`));
    if (hits.length === 0) return '';
    return hits.map((ch) => `${ch.name}: ${ch.prompt || '保持与参考图一致的人物造型与面部特征'}`).join('；');
  }, [handoffNode, characterBank]);

  const derivedTimeline = useMemo(
    () => deriveTimelineFromCanvas(boardMeta?.id || 'default-board', nodes, edges),
    [boardMeta?.id, nodes, edges],
  );
  const activeTimeline = timelineOverride || derivedTimeline;
  const activeTimelineRef = useRef(activeTimeline);
  activeTimelineRef.current = activeTimeline;

  // 切换画板时清理上一板的时间线临时覆盖状态与缺素材标记。
  useEffect(() => {
    setTimelineOverride(null);
    setTimelineUndoStack([]);
    setTimelineRedoStack([]);
    setTimelineSelection(null);
    setTimelineMissingIds([]);
    setTimelineMissingMsg('');
    setTimelineStatus(null);
  }, [boardMeta?.id]);

  const handleTimelineCommand = useCallback(({ id: cmdId, payload, timeline: nextTimeline, recordHistory }) => {
    if (!nextTimeline) return;
    const normalized = normalizeTimelineState(nextTimeline);
    if (recordHistory) {
      const prev = activeTimelineRef.current;
      setTimelineUndoStack((stack) => [...stack.slice(-49), prev]);
      setTimelineRedoStack([]);
    }
    setTimelineOverride(normalized);
    if (recordHistory && typeof window.zaowuAPI?.dispatchCommand === 'function') {
      const boardId = boardMetaRef.current?.id || 'default-board';
      Promise.resolve(window.zaowuAPI.dispatchCommand(cmdId || TIMELINE_COMMAND_IDS.MUTATE, {
        boardId,
        timeline: normalized,
        ...(payload || {}),
      }, 'ui')).catch(() => {});
    }
  }, []);

  const handleTimelineUndo = useCallback(() => {
    setTimelineUndoStack((stack) => {
      if (stack.length === 0) return stack;
      const prev = stack[stack.length - 1];
      setTimelineRedoStack((redo) => [...redo.slice(-49), activeTimelineRef.current]);
      setTimelineOverride(prev);
      return stack.slice(0, -1);
    });
  }, []);

  const handleTimelineRedo = useCallback(() => {
    setTimelineRedoStack((stack) => {
      if (stack.length === 0) return stack;
      const next = stack[stack.length - 1];
      setTimelineUndoStack((undo) => [...undo.slice(-49), activeTimelineRef.current]);
      setTimelineOverride(next);
      return stack.slice(0, -1);
    });
  }, []);

  const handleTimelineAddSubtitle = useCallback(() => {
    const cur = activeTimelineRef.current;
    const startSec = roundSec(playheadStore.getSec());
    const nextSub = {
      id: `sub_${Date.now().toString(36)}`,
      startSec,
      endSec: roundSec(startSec + 2.5),
      text: uiPrefs?.language === 'en-US' ? 'New subtitle' : '新字幕片段',
      speaker: '',
    };
    const next = { ...cur, subtitles: [...(cur.subtitles || []), nextSub] };
    handleTimelineCommand({
      id: TIMELINE_COMMAND_IDS.MUTATE,
      payload: { addSubtitle: nextSub },
      timeline: next,
      recordHistory: true,
    });
    setTimelineSelection({ kind: 'subtitle', id: nextSub.id });
  }, [playheadStore, handleTimelineCommand, uiPrefs?.language]);

  const handleTimelineRequestAddMedia = useCallback((trackKind) => {
    const cur = activeTimelineRef.current;
    const isEn = uiPrefs?.language === 'en-US';
    const startSec = roundSec(playheadStore.getSec());
    const isAudioTrack = trackKind === 'audio' || trackKind === 'voice';
    const candidateNodes = (nodesRef.current || []).filter((n) => {
      const k = normalizeNodeKind(n.type);
      const d = n.data || {};
      if (isAudioTrack) return Boolean(d.audioPath) || k === 'audio';
      return Boolean(d.videoPath || getResultImage(d)) || k === 'video' || k === 'image';
    });
    const picked = candidateNodes.find((n) => !(cur.clips || []).some((c) => c.sourceNodeId === n.id)) || candidateNodes[0];
    const assetPath = isAudioTrack
      ? (picked?.data?.audioPath || '')
      : (picked?.data?.videoPath || getResultImage(picked?.data || {}) || '');
    const newClip = {
      id: `clip_${trackKind}_${Date.now().toString(36)}`,
      track: trackKind,
      sourceNodeId: picked?.id || '',
      label: picked?.data?.title || (isEn ? `New ${trackKind} clip` : (trackKind === 'voice' ? '新配音片段' : (trackKind === 'audio' ? '新音频片段' : '新视频片段'))),
      assetPath,
      startSec,
      durationSec: Number(picked?.data?.durationSec || picked?.data?.duration) || (isAudioTrack ? 4 : 5),
      trimStartSec: 0,
      muted: false,
    };
    const next = { ...cur, clips: [...(cur.clips || []), newClip] };
    handleTimelineCommand({
      id: TIMELINE_COMMAND_IDS.MUTATE,
      payload: { addClip: newClip },
      timeline: next,
      recordHistory: true,
    });
    setTimelineSelection({ kind: 'clip', id: newClip.id });
  }, [playheadStore, handleTimelineCommand, uiPrefs?.language]);

  const handleStartTimelineResize = useCallback((e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startY = e.clientY;
    const startH = timelineHeight;
    setTlResizing(true);
    const onMove = (ev) => {
      const delta = startY - ev.clientY;
      const nextH = Math.max(180, Math.min(420, Math.round(startH + delta)));
      setTimelineHeight(nextH);
    };
    const onUp = () => {
      setTlResizing(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, [timelineHeight]);

  const handleDeleteCharacterFromBank = useCallback((charId) => {
    setCharacterBank((prev) => {
      const next = (Array.isArray(prev) ? prev : []).filter((c) => c?.id !== charId);
      try { localStorage.setItem('zaowu_char_bank', JSON.stringify(next)); } catch {}
      return next;
    });
  }, []);

  const handleTimelinePreflight = useCallback(async () => {
    const cur = activeTimelineRef.current;
    const isZhLang = uiPrefs?.language !== 'en-US';
    const boardId = boardMetaRef.current?.id || 'default-board';
    if (typeof window.zaowuAPI?.dispatchCommand === 'function') {
      try {
        const res = await window.zaowuAPI.dispatchCommand(TIMELINE_COMMAND_IDS.PREFLIGHT, {
          boardId,
          timeline: cur,
        }, 'ui');
        if (res?.ok && res.data) {
          const affected = Array.isArray(res.data.affected) ? res.data.affected : [];
          setTimelineMissingIds(affected.map((c) => c.id));
          setTimelineMissingMsg(affected.length > 0 ? missingClipMessage(affected, cur.fps, isZhLang) : '');
          setTimelineStatus(affected.length === 0
            ? { kind: 'ok', text: isZhLang ? '素材预检通过，全部片段就绪' : 'Preflight passed' }
            : { kind: 'err', text: isZhLang ? `发现 ${affected.length} 个缺素材片段` : `${affected.length} missing clip(s)` });
          return;
        }
      } catch {
        // 回退至本地纯核预检
      }
    }
    const { affected } = await checkTimelineSources(
      boardId,
      cur,
      async (_owner, assetPath) => Boolean(String(assetPath || '').trim()),
    );
    setTimelineMissingIds(affected.map((c) => c.id));
    setTimelineMissingMsg(affected.length > 0 ? missingClipMessage(affected, cur.fps, isZhLang) : '');
    setTimelineStatus(affected.length === 0
      ? { kind: 'ok', text: isZhLang ? '时间线结构检查通过' : 'Timeline check passed' }
      : { kind: 'err', text: isZhLang ? `发现 ${affected.length} 个片段缺少素材路径` : `${affected.length} clip(s) missing asset path` });
  }, [uiPrefs?.language]);

  const handleTimelineExport = useCallback(async () => {
    const cur = activeTimelineRef.current;
    const isZhLang = uiPrefs?.language !== 'en-US';
    const boardId = boardMetaRef.current?.id || 'default-board';
    if (typeof window.zaowuAPI?.dispatchCommand !== 'function') {
      setTimelineStatus({
        kind: 'info',
        text: isZhLang ? '当前预览环境未连接桌面合成器' : 'Desktop exporter unavailable',
      });
      return;
    }
    setTimelineStatus({ kind: 'info', text: isZhLang ? '正在提交导出成片任务…' : 'Submitting export…' });
    try {
      const res = await window.zaowuAPI.dispatchCommand(TIMELINE_COMMAND_IDS.EXPORT, {
        boardId,
        timeline: cur,
      }, 'ui');
      if (res?.ok) {
        const outPath = res.data?.outputPath || res.data?.filePath || '';
        setTimelineStatus({
          kind: 'ok',
          text: outPath
            ? (isZhLang ? `成片已导出：${outPath}` : `Exported: ${outPath}`)
            : (isZhLang ? '成片导出命令已派发' : 'Export dispatched'),
        });
      } else {
        setTimelineStatus({
          kind: 'err',
          text: res?.error || (isZhLang ? '导出失败，请检查素材与合成器配置' : 'Export failed'),
        });
      }
    } catch (err) {
      setTimelineStatus({
        kind: 'err',
        text: String(err?.message || (isZhLang ? '导出命令执行异常' : 'Export error')),
      });
    }
  }, [uiPrefs?.language]);

  const handleHandoffIngested = useCallback((res) => {
    if (!res?.ok || !res.assetPath) return;
    const targetId = String(res.boundCardId || handoffNodeId || '').trim();
    if (!targetId) return;
    const isVideoAsset = /\.(mp4|mov|webm|mkv)$/i.test(String(res.assetPath));
    patchNodeData(targetId, {
      ...(isVideoAsset ? { videoPath: res.assetPath } : { imagePath: res.assetPath }),
      status: 'done',
      isBusy: false,
      busyText: '',
      busyPercent: null,
      busyStage: '',
      errorText: '',
      _placeholder: false,
      badgeText: isVideoAsset ? '外部接力视频' : '外部接力回流',
    });
  }, [handoffNodeId, patchNodeData]);

  // 轻量性能探针：供实机回归测量 50+ 卡片视口平移与瞬态播放头拖动 FPS。
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const metrics = { lastScrubFps: 0, lastPanFps: 0, nodeCount: 0 };
    const runRafLoop = (steps, onStep) => new Promise((resolve) => {
      let i = 0;
      const t0 = performance.now();
      const tick = () => {
        if (i >= steps) {
          const elapsedSec = Math.max(0.001, (performance.now() - t0) / 1000);
          resolve(Math.round((steps / elapsedSec) * 10) / 10);
          return;
        }
        onStep(i, steps);
        i += 1;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    window.__zwCanvasPerfProbe = {
      getNodeCount: () => nodesRef.current.length,
      getMetrics: () => ({ ...metrics, nodeCount: nodesRef.current.length, playheadSec: playheadStore.getSec() }),
      setPlayheadSec: (sec) => playheadStore.setSec(Number(sec) || 0),
      openTimeline: (open = true) => setTimelineOpen(Boolean(open)),
      measurePlayheadScrub: async ({ steps = 40, durationSec = 20 } = {}) => {
        const fps = await runRafLoop(steps, (i, total) => {
          playheadStore.setSec((i / Math.max(1, total)) * durationSec);
        });
        metrics.lastScrubFps = fps;
        return { fps, nodeCount: nodesRef.current.length, steps };
      },
      measureViewportPan: async ({ steps = 30, dx = 12, dy = 4 } = {}) => {
        const inst = rfInstanceRef.current;
        const base = inst?.getViewport?.() || { x: 0, y: 0, zoom: 1 };
        const fps = await runRafLoop(steps, (i) => {
          inst?.setViewport?.({ x: base.x + dx * i, y: base.y + dy * i, zoom: base.zoom });
        });
        inst?.setViewport?.(base);
        metrics.lastPanFps = fps;
        return { fps, nodeCount: nodesRef.current.length, steps };
      },
    };
    return () => {
      try { delete window.__zwCanvasPerfProbe; } catch {}
    };
  }, [playheadStore]);
  const completedNodes = useMemo(
    () => nodes.filter((n) => getResultImage(n.data) || n.data?.videoPath || n.data?.audioPath || n.data?.textResult),
    [nodes],
  );
  const currentBoardPreviewPath = useMemo(() => getBoardPreviewPath(nodes), [nodes]);
  const active3dNode = useMemo(() => nodes.find((n) => n.id === editing3dNodeId) || null, [nodes, editing3dNodeId]);
  const renderedEdges = useMemo(() => {
    const busyIds = new Set(
      nodes
        .filter((n) => n.data?.isBusy || n.data?.status === 'running' || n.data?.status === 'queued')
        .map((n) => n.id),
    );
    return edges.map((e) => {
      const isTargetBusy = busyIds.has(e.target);
      return {
        ...e,
        className: isTargetBusy ? 'zw-edge-flow' : e.className,
        animated: isTargetBusy,
        style: isTargetBusy
          ? { ...(e.style || {}), stroke: 'var(--accent)', strokeWidth: 2.5 }
          : { ...(e.style || {}), stroke: 'var(--rf-edge)', strokeWidth: 1.7 },
      };
    });
  }, [nodes, edges]);

  const showDownloadToast = useCallback((toast) => {
    if (downloadToastTimerRef.current) clearTimeout(downloadToastTimerRef.current);
    setDownloadToast(toast);
    if (toast) {
      downloadToastTimerRef.current = setTimeout(() => {
        setDownloadToast(null);
      }, 4800);
    }
  }, []);

  useEffect(() => () => {
    if (downloadToastTimerRef.current) clearTimeout(downloadToastTimerRef.current);
  }, []);

  const triggerBrowserDownloadFallback = useCallback((href, filename) => {
    try {
      const a = document.createElement('a');
      a.href = href;
      a.download = filename || 'zaowu-export';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      return true;
    } catch {
      return false;
    }
  }, []);

  const handleDownloadDirectFile = useCallback(async (filePath, suggestedName = '') => {
    const isEnLang = uiPrefs?.language === 'en-US';
    const cleanPath = String(filePath || '').trim();
    if (!cleanPath) return;
    if (window.zaowuAPI?.saveFileAs) {
      const res = await window.zaowuAPI.saveFileAs({
        filePath: cleanPath,
        suggestedName,
        language: isEnLang ? 'en-US' : 'zh-CN',
      });
      if (res?.canceled) return;
      if (res?.ok) {
        const displayName = res.fileName || suggestedName || 'file';
        showDownloadToast({
          kind: 'ok',
          message: isEnLang ? `Saved to "${displayName}"` : `已保存到「${displayName}」`,
          filePath: res.filePath || '',
        });
      } else {
        showDownloadToast({
          kind: 'err',
          message: isEnLang
            ? `Download failed: ${res?.error || 'unknown error'}`
            : `下载失败：${res?.error || '未知错误'}`,
          filePath: '',
        });
      }
      return;
    }
    const ok = triggerBrowserDownloadFallback(toMediaUrl(cleanPath), suggestedName || 'zaowu-file');
    if (ok) {
      showDownloadToast({
        kind: 'ok',
        message: isEnLang ? 'Download started' : '已开始下载文件',
        filePath: '',
      });
    }
  }, [uiPrefs?.language, showDownloadToast, triggerBrowserDownloadFallback]);

  const handleDownloadNode = useCallback(async (nodeOrId) => {
    const isEnLang = uiPrefs?.language === 'en-US';
    const node = typeof nodeOrId === 'string'
      ? nodesRef.current.find((n) => n.id === nodeOrId)
      : nodeOrId;
    const dl = resolveNodeDownloadable(node);
    if (!dl.canDownload) {
      showDownloadToast({
        kind: 'err',
        message: isEnLang ? 'Nothing to download on this card yet' : '该卡片暂无可下载的文件',
        filePath: '',
      });
      return;
    }
    if (window.zaowuAPI?.saveFileAs) {
      const sourcePayload = dl.dataUrl
        ? { dataUrl: dl.dataUrl }
        : dl.remoteUrl
          ? { remoteUrl: dl.remoteUrl }
          : dl.filePath
            ? { filePath: dl.filePath }
            : { content: dl.textContent, defaultExt: '.md' };
      const res = await window.zaowuAPI.saveFileAs({
        ...sourcePayload,
        suggestedName: dl.suggestedName,
        language: isEnLang ? 'en-US' : 'zh-CN',
      });
      if (res?.canceled) {
        showDownloadToast({
          kind: 'info',
          message: isEnLang ? 'Save canceled' : '已取消保存',
          filePath: '',
        });
        return;
      }
      if (res?.ok) {
        const displayName = res.fileName || dl.suggestedName || 'file';
        showDownloadToast({
          kind: 'ok',
          message: isEnLang ? `Saved to "${displayName}"` : `已保存到「${displayName}」`,
          filePath: res.filePath || '',
        });
      } else {
        showDownloadToast({
          kind: 'err',
          message: isEnLang
            ? `Download failed: ${res?.error || 'unknown error'}`
            : `下载失败：${res?.error || '未知错误'}`,
          filePath: '',
        });
      }
      return;
    }
    if (dl.dataUrl) {
      const extMatch = /^data:image\/([a-z0-9+.-]+);/i.exec(dl.dataUrl);
      const ext = extMatch ? extMatch[1].replace('jpeg', 'jpg') : 'png';
      const ok = triggerBrowserDownloadFallback(dl.dataUrl, `${dl.suggestedName || 'zaowu-image'}.${ext}`);
      if (ok) {
        showDownloadToast({
          kind: 'ok',
          message: isEnLang ? 'Image download started' : '已触发图片下载',
          filePath: '',
        });
      }
      return;
    }
    if (dl.remoteUrl) {
      const ok = triggerBrowserDownloadFallback(dl.remoteUrl, dl.suggestedName || 'zaowu-download');
      showDownloadToast({
        kind: ok ? 'ok' : 'err',
        message: ok
          ? (isEnLang ? 'Download started' : '已开始下载文件')
          : (isEnLang ? 'Download failed' : '下载失败'),
        filePath: '',
      });
      return;
    }
    if (dl.filePath) {
      triggerBrowserDownloadFallback(toMediaUrl(dl.filePath), dl.suggestedName || 'zaowu-file');
    } else if (dl.textContent) {
      const blob = new Blob([dl.textContent], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      triggerBrowserDownloadFallback(url, `${dl.suggestedName || 'zaowu-note'}.md`);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }, [uiPrefs?.language, showDownloadToast, triggerBrowserDownloadFallback]);

  const handleRevealNodeFile = useCallback((nodeOrId) => {
    const node = typeof nodeOrId === 'string'
      ? nodesRef.current.find((n) => n.id === nodeOrId)
      : nodeOrId;
    const dl = resolveNodeDownloadable(node);
    if (dl.filePath && window.zaowuAPI?.showInFolder) {
      window.zaowuAPI.showInFolder(dl.filePath);
    }
  }, []);

  const clearSelection = () => {
    try { window.getSelection?.()?.removeAllRanges?.(); } catch {}
  };

  return (
    <div className="zw-pcard" onClick={() => { setCtxMenu(null); setAddMenuPos(null); }} onPointerDown={clearSelection}>
      <BoardHeader
        boardsList={boardsList}
        boardMeta={boardMeta}
        currentPreviewPath={currentBoardPreviewPath}
        currentNodeCount={nodes.length}
        agentFocus={agentFocus}
        renamingBoardId={renamingBoardId}
        renameDraft={renameDraft}
        setRenameDraft={setRenameDraft}
        setRenamingBoardId={setRenamingBoardId}
        onConfirmRename={handleRenameBoardConfirm}
        onCreateNewBoard={() => { createBlankBoard({ activate: true }).catch(() => {}); }}
        onLoadBoard={loadBoardById}
        onDeleteBoard={handleDeleteBoardById}
        followAgent={followAgent}
        onToggleFollowAgent={onToggleFollowAgent}
        onAutoLayout={handleAutoLayoutBoard}
        drawerKind={drawerKind}
        setDrawerKind={setDrawerKind}
        completedCount={completedNodes.length}
        maximized={maximized}
        onToggleMax={onToggleMax}
        isTriMode={isTriMode}
        onClosePanel={onClosePanel}
        drillContext={drillContext}
        selectedNode={selectedNode}
        onCommitToExpertNode={onCommitToExpertNode}
        onClearDrill={onClearDrill}
        language={uiPrefs?.language === 'en-US' ? 'en-US' : 'zh-CN'}
      />

      <div
        className={`zw-pbody${timelineOpen ? ' has-tl-open' : ''}`}
        style={timelineOpen ? { '--zw-tl-offset': `${timelineHeight}px` } : undefined}
        onMouseDown={clearSelection}
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
            e.preventDefault();
          }
        }}
        onDrop={async (e) => {
          const imgFiles = Array.from(e.dataTransfer?.files || [])
            .filter((f) => /\.(png|jpe?g|webp|bmp)$/i.test(String(f?.name || f?.path || '')));
          if (imgFiles.length === 0) return;
          e.preventDefault();
          e.stopPropagation();
          const dropBasePos = rfInstance?.screenToFlowPosition
            ? rfInstance.screenToFlowPosition({ x: e.clientX, y: e.clientY })
            : { x: 200, y: 160 };
          const newCards = [];
          for (let i = 0; i < imgFiles.length; i++) {
            const f = imgFiles[i];
            const filePath = String(f.path || '').trim();
            if (!filePath) continue;
            let aw = 0;
            let ah = 0;
            let ratio = '16:9';
            if (window.zaowuAPI?.probeInfiniteImage) {
              const info = await window.zaowuAPI.probeInfiniteImage({ filePath }).catch(() => null);
              if (info?.ok) {
                aw = Number(info.width || 0);
                ah = Number(info.height || 0);
                if (info.ratio) ratio = info.ratio;
              }
            }
            const cleanName = String(f.name || t('infinite.localImage')).replace(/\.[^.]+$/, '') || t('infinite.localImage');
            newCards.push(decorateNodeHandlers({
              id: `image_${Date.now().toString(36)}_${i}`,
              type: 'image',
              position: { x: Math.round(dropBasePos.x + i * 32), y: Math.round(dropBasePos.y + i * 32) },
              data: {
                title: cleanName,
                imagePath: filePath,
                ratio,
                ...(aw > 0 && ah > 0 ? { actualWidth: aw, actualHeight: ah } : {}),
                status: 'done',
              },
            }));
          }
          if (newCards.length > 0) {
            setNodes((prev) => {
              const next = [...prev, ...newCards];
              nodesRef.current = next;
              scheduleSave(next, edgesRef.current);
              return next;
            });
            setSelectedId(newCards[0].id);
          }
        }}
        style={{ backgroundImage: 'radial-gradient(var(--line-strong) 1px, transparent 1px)', backgroundSize: '20px 20px' }}
      >
        <ContextualHint
          hintKey="m6-infinite-intro"
          text={t('infinite.emptyHint')}
          uiPrefs={uiPrefs}
          onDismiss={onDismissHint}
          onMuteAll={onMuteHints}
        />

        <ReactFlow
          nodes={renderedNodes}
          edges={renderedEdges}
          nodeTypes={infNodeTypes}
          onInit={(inst) => {
            setRfInstance(inst);
            setTimeout(() => inst.fitView?.({ padding: 0.2 }), 60);
          }}
          onMoveEnd={(_e, vp) => { if (vp?.zoom) setZoomPct(Math.round(vp.zoom * 100)); }}
          onNodesChange={(changes) => {
            const list = typeof changes?.toArray === 'function'
              ? changes.toArray()
              : (Array.isArray(changes) ? changes : []);
            const removedIds = list
              .filter((c) => c?.type === 'remove' && c?.id)
              .map((c) => c.id);
            if (removedIds.length > 0) {
              removedIds.forEach((rid) => {
                const target = nodesRef.current.find((n) => n.id === rid);
                if (target?.data?.isBusy || target?.data?.status === 'running' || target?.data?.status === 'queued') {
                  handleCancelNode(rid);
                } else {
                  const bid = boardMetaRef.current?.id || 'default-board';
                  invalidateRunToken(bid, rid);
                  cancelledIdsRef.current.add(rid);
                }
              });
              if (removedIds.includes(selectedId)) {
                setSelectedId('');
              }
            }
            setNodes((prev) => {
              const next = typeof changes?.applyTo === 'function' ? changes.applyTo(prev) : prev;
              nodesRef.current = next;
              scheduleSave(next, edgesRef.current);
              return next;
            });
            list
              .filter((c) => c?.type === 'position' && c?.id && c?.position)
              .forEach((c) => scheduleSopWriteBack(c.id, { position: c.position }));
          }}
          onEdgesChange={(changes) => {
            setEdges((prev) => {
              const next = typeof changes?.applyTo === 'function' ? changes.applyTo(prev) : prev;
              edgesRef.current = next;
              scheduleSave(nodesRef.current, next);
              return next;
            });
          }}
          onConnect={(params) => {
            setEdges((prev) => {
              const next = addEdge({ ...params, style: { stroke: 'var(--rf-edge)', strokeWidth: 1.7 } }, prev);
              edgesRef.current = next;
              scheduleSave(nodesRef.current, next);
              return next;
            });
          }}
          onNodeClick={(_e, node) => setSelectedId(node.id)}
          onNodeDoubleClick={(_e, node) => {
            if (normalizeNodeKind(node.type) === 'stage3d') setEditing3dNodeId(node.id);
          }}
          onDoubleClick={(e) => {
            if (e.target.closest('.react-flow__node')) return;
            const flowPos = rfInstance?.screenToFlowPosition ? rfInstance.screenToFlowPosition({ x: e.clientX, y: e.clientY }) : { x: 200, y: 160 };
            setAddMenuPos({ x: e.clientX, y: e.clientY, flowPos });
          }}
          onNodeContextMenu={(e, node) => {
            e.preventDefault();
            setSelectedId(node.id);
            setCtxMenu({ kind: 'node', nodeId: node.id, x: e.clientX, y: e.clientY });
          }}
          onPaneContextMenu={(e) => {
            e.preventDefault();
            const flowPos = rfInstance?.screenToFlowPosition ? rfInstance.screenToFlowPosition({ x: e.clientX, y: e.clientY }) : { x: 200, y: 160 };
            setCtxMenu({ kind: 'pane', flowPos, x: e.clientX, y: e.clientY });
          }}
          onPaneClick={() => { setSelectedId(''); setCtxMenu(null); setAddMenuPos(null); }}
          fitView
          minZoom={0.25}
          maxZoom={2}
        >
          <Background gap={22} size={1} color="var(--rf-grid)" />
        </ReactFlow>

        <PromptToolbar
          selectedNode={selectedNode}
          selectedKind={selectedKind}
          appState={appState}
          characterBank={characterBank}
          setCharacterBank={setCharacterBank}
          customModelMode={customModelMode}
          setCustomModelMode={setCustomModelMode}
          customModelDraft={customModelDraft}
          setCustomModelDraft={setCustomModelDraft}
          selectedEffectiveModel={selectedEffectiveModel}
          selectedNodeModelOptions={selectedNodeModelOptions}
          onEditStage3D={setEditing3dNodeId}
          onAppendSideCards={appendSideCards}
          onDeriveNextStep={(nid, actionKind) => deriveNextStepRef.current?.(nid, actionKind)}
          onOpenViewer={setViewerNodeId}
          onDownloadNode={handleDownloadNode}
          onRevealNodeFile={handleRevealNodeFile}
          onOpenSettings={onOpenSettings}
          onPatchNodeData={patchNodeData}
          onDeleteNode={handleDeleteNode}
          onRunNode={(nid) => runNodeRef.current?.(nid)}
          onCancelNode={handleCancelNode}
          language={uiPrefs?.language === 'en-US' ? 'en-US' : 'zh-CN'}
        />

        <div className="zw-inf-tools-dock" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            title={uiPrefs?.language === 'en-US' ? 'Add Node' : '新增节点'}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setAddMenuPos({ x: r.left, y: r.top, flowPos: { x: 180, y: 140 } });
            }}
          >
            <ZwIcon name="plus" size={13} />
            <span>{uiPrefs?.language === 'en-US' ? 'Add Node' : '新增节点'}</span>
          </button>
          <span className="zw-inf-dock-secondary">
            <button type="button" title={uiPrefs?.language === 'en-US' ? 'Arrange by Type' : '按类型整理'} onClick={handleArrangeByType}>
              <ZwIcon name="layout-grid" size={13} />
              <span>{uiPrefs?.language === 'en-US' ? 'Arrange' : '按类型整理'}</span>
            </button>
            <button type="button" title={uiPrefs?.language === 'en-US' ? 'Fit View' : '适应屏幕'} onClick={() => rfInstance?.fitView?.({ padding: 0.2, duration: 280 })}>
              <ZwIcon name="crosshair" size={13} />
              <span>{uiPrefs?.language === 'en-US' ? 'Fit' : '适应屏幕'}</span>
            </button>
            <button type="button" title={uiPrefs?.language === 'en-US' ? 'Zoom Out' : '缩小视图'} onClick={() => rfInstance?.zoomOut?.({ duration: 150 })}>
              <ZwIcon name="zoom-out" size={13} />
            </button>
          </span>
          <span className="zw-mono zw-num u-p0-4 u-fs11 u-c3">{zoomPct}%</span>
          <span className="zw-inf-dock-secondary">
            <button type="button" title={uiPrefs?.language === 'en-US' ? 'Zoom In' : '放大视图'} onClick={() => rfInstance?.zoomIn?.({ duration: 150 })}>
              <ZwIcon name="zoom-in" size={13} />
            </button>
          </span>
          <span className="zw-inf-dock-more">
            <ZwMenu
              side="top"
              align="center"
              items={[
                {
                  key: 'arrange',
                  icon: <ZwIcon name="layout-grid" size={13} />,
                  label: uiPrefs?.language === 'en-US' ? 'Arrange by Type' : '按类型整理',
                  onSelect: handleArrangeByType,
                },
                {
                  key: 'fit',
                  icon: <ZwIcon name="crosshair" size={13} />,
                  label: uiPrefs?.language === 'en-US' ? 'Fit View' : '适应屏幕',
                  onSelect: () => rfInstance?.fitView?.({ padding: 0.2, duration: 280 }),
                },
                {
                  key: 'zoom-in',
                  icon: <ZwIcon name="zoom-in" size={13} />,
                  label: uiPrefs?.language === 'en-US' ? 'Zoom In' : '放大视图',
                  onSelect: () => rfInstance?.zoomIn?.({ duration: 150 }),
                },
                {
                  key: 'zoom-out',
                  icon: <ZwIcon name="zoom-out" size={13} />,
                  label: uiPrefs?.language === 'en-US' ? 'Zoom Out' : '缩小视图',
                  onSelect: () => rfInstance?.zoomOut?.({ duration: 150 }),
                },
              ]}
              trigger={
                <button type="button" title={uiPrefs?.language === 'en-US' ? 'Canvas Tools' : '更多画布视角工具'}>
                  <ZwIcon name="more-horizontal" size={13} />
                </button>
              }
            />
          </span>
          <button
            type="button"
            className={timelineOpen ? 'on' : ''}
            aria-pressed={timelineOpen}
            title={uiPrefs?.language === 'en-US' ? 'Toggle Multi-track Timeline' : '展开/收起多轨时间线'}
            onClick={() => setTimelineOpen((v) => !v)}
          >
            <ZwIcon name="film" size={13} />
            <span>{uiPrefs?.language === 'en-US' ? 'Timeline' : '时间线'}</span>
          </button>
        </div>

        <BoardFloatingMenus
          addMenuPos={addMenuPos}
          ctxMenu={ctxMenu}
          nodes={nodes}
          onAddNodeByType={handleAddNodeByType}
          onArrangeByType={handleArrangeByType}
          onEditStage3D={setEditing3dNodeId}
          onOpenViewer={setViewerNodeId}
          onDownloadNode={handleDownloadNode}
          onRevealNodeFile={handleRevealNodeFile}
          onRunNode={(nid) => runNodeRef.current?.(nid)}
          onDeleteNode={handleDeleteNode}
          onCloseCtx={() => setCtxMenu(null)}
          onCloseAdd={() => setAddMenuPos(null)}
          language={uiPrefs?.language === 'en-US' ? 'en-US' : 'zh-CN'}
        />

        <AssetsAndBoardsDrawer
          drawerKind={drawerKind}
          drawerTab={drawerTab}
          setDrawerKind={setDrawerKind}
          setDrawerTab={setDrawerTab}
          boardsList={boardsList}
          boardMeta={boardMeta}
          agentFocus={agentFocus}
          characterBank={characterBank}
          completedNodes={completedNodes}
          allNodes={nodes}
          onAppendSideCards={appendSideCards}
          onLoadBoard={loadBoardById}
          onStartRenameBoard={(b) => {
            setRenameDraft(b.title || '');
            setRenamingBoardId(b.id);
            loadBoardById(b.id);
          }}
          onDeleteBoard={handleDeleteBoardById}
          onDeleteCharacter={handleDeleteCharacterFromBank}
          onFocusCompletedNode={(n) => {
            setSelectedId(n.id);
            const nd = getCardDimensions(
              normalizeNodeKind(n.type),
              n.data?.ratio || '16:9',
              n.data?.actualWidth || 0,
              n.data?.actualHeight || 0,
            );
            rfInstance?.setCenter?.(
              (n.position?.x || 0) + nd.w / 2,
              (n.position?.y || 0) + nd.h / 2,
              { zoom: 1, duration: 250 },
            );
          }}
          onDownloadNode={handleDownloadNode}
          onDownloadFile={handleDownloadDirectFile}
          language={uiPrefs?.language === 'en-US' ? 'en-US' : 'zh-CN'}
        />

        {downloadToast && (
          <div
            className={`zw-inf-toast ${downloadToast.kind === 'err' ? 'is-err' : (downloadToast.kind === 'info' ? 'is-info' : 'is-ok')}`}
            role="status"
            onClick={(e) => e.stopPropagation()}
          >
            <ZwIcon name={downloadToast.kind === 'err' ? 'circle-x' : (downloadToast.kind === 'info' ? 'info' : 'circle-check')} size={14} />
            <span className="zw-inf-toast-msg">{downloadToast.message}</span>
            {downloadToast.filePath && window.zaowuAPI?.showInFolder && (
              <button
                type="button"
                className="zw-btn sm ghost"
                onClick={() => window.zaowuAPI.showInFolder(downloadToast.filePath)}
              >
                {uiPrefs?.language === 'en-US' ? 'Reveal' : '打开位置'}
              </button>
            )}
            <button
              type="button"
              className="zw-ib"
              aria-label={uiPrefs?.language === 'en-US' ? 'Close' : '关闭提示'}
              onClick={() => showDownloadToast(null)}
            >
              <ZwIcon name="x" size={13} />
            </button>
          </div>
        )}
      </div>

      {timelineOpen && (
        <section
          className="zw-inf-tl-drawer"
          style={{ height: timelineHeight }}
          aria-label={uiPrefs?.language === 'en-US' ? 'Multi-track timeline' : '多轨时间线'}
        >
          <div
            className={`zw-inf-tl-resizer${tlResizing ? ' is-dragging' : ''}`}
            role="separator"
            aria-orientation="horizontal"
            title={uiPrefs?.language === 'en-US' ? 'Drag to resize timeline' : '上下拖拽调节时间线高度'}
            onPointerDown={handleStartTimelineResize}
          />
          <div className="zw-inf-tl-head">
            <span className="zw-inf-tl-title">
              <ZwIcon name="film" size={13} />
              <span>{uiPrefs?.language === 'en-US' ? 'Multi-track Timeline' : '多轨时间线'}</span>
            </span>
            <span className="zw-inf-tl-count zw-mono zw-num u-fs11 u-c3">
              {activeTimeline.clips.length} {uiPrefs?.language === 'en-US' ? 'clips' : '片段'} · {activeTimeline.subtitles.length} {uiPrefs?.language === 'en-US' ? 'subs' : '字幕'}
            </span>
            {timelineStatus && (
              <span className={`zw-inf-tl-status is-${timelineStatus.kind || 'info'}`} title={timelineStatus.text}>
                {timelineStatus.text}
              </span>
            )}
            <span className="u-f1" />
            <button type="button" className="zw-btn sm ghost" title={uiPrefs?.language === 'en-US' ? 'Sync Canvas' : '同步画布'} onClick={() => setTimelineOverride(null)}>
              <ZwIcon name="refresh-cw" size={12} />
              <span>{uiPrefs?.language === 'en-US' ? 'Sync' : '同步'}</span>
            </button>
            <button type="button" className="zw-btn sm ghost" title={uiPrefs?.language === 'en-US' ? 'Media Preflight' : '缺素材预检'} onClick={handleTimelinePreflight}>
              <ZwIcon name="shield-check" size={12} />
              <span>{uiPrefs?.language === 'en-US' ? 'Check' : '预检'}</span>
            </button>
            <button type="button" className="zw-btn sm pri" onClick={handleTimelineExport}>
              <ZwIcon name="clapperboard" size={12} />
              <span>{uiPrefs?.language === 'en-US' ? 'Export Film' : '导出成片'}</span>
            </button>
            <button
              type="button"
              className="zw-ib"
              aria-label={uiPrefs?.language === 'en-US' ? 'Collapse timeline' : '收起时间线'}
              onClick={() => setTimelineOpen(false)}
            >
              <ZwIcon name="chevron-down" size={14} />
            </button>
          </div>
          <div className="zw-inf-tl-body">
            <EditorTimeline
              timeline={activeTimeline}
              playheadStore={playheadStore}
              missingClipIds={timelineMissingIds}
              missingMessage={timelineMissingMsg}
              selection={timelineSelection}
              canUndo={timelineUndoStack.length > 0}
              canRedo={timelineRedoStack.length > 0}
              isZh={uiPrefs?.language !== 'en-US'}
              onSelect={setTimelineSelection}
              onDispatchCommand={handleTimelineCommand}
              onUndo={handleTimelineUndo}
              onRedo={handleTimelineRedo}
              onRequestAddMedia={handleTimelineRequestAddMedia}
              onAddSubtitle={handleTimelineAddSubtitle}
            />
          </div>
        </section>
      )}

      <div className="zw-pfoot">
        {uiPrefs?.language === 'en-US' ? (
          <span><span className="zw-num">{nodes.length}</span> cards · <span className="zw-num">{edges.length}</span> edges</span>
        ) : (
          <span>{t('infinite.boardStats', { nodes: nodes.length, edges: edges.length })}</span>
        )}
        {saveFailed && <span className="u-cerr u-ml10">{uiPrefs?.language === 'en-US' ? 'Failed to save board' : '画板保存失败，请检查磁盘空间或权限'}</span>}
        <span className="sp" />
        <span className="opt">{uiPrefs?.language === 'en-US' ? '7 card types for side-by-side generation' : '支持 7 类卡片独立生成并排对比'}</span>
      </div>

      <FullscreenNodeViewer
        viewerNode={viewerNode}
        onDownloadNode={handleDownloadNode}
        onRevealNodeFile={handleRevealNodeFile}
        language={uiPrefs?.language === 'en-US' ? 'en-US' : 'zh-CN'}
        onClose={() => setViewerNodeId('')}
      />

      <Stage3DModal
        open={Boolean(editing3dNodeId)}
        data={active3dNode?.data}
        onCaptureSnapshot={handleStage3DCapture}
        onClose={() => setEditing3dNodeId('')}
      />

      <HandoffBridgeModal
        open={Boolean(handoffNodeId && handoffNode)}
        boardId={boardMeta?.id || 'default-board'}
        cardId={handoffNode?.id || ''}
        cardTitle={handoffNode?.data?.title || handoffNode?.id || ''}
        artifactId={handoffNode?.data?.artifactId || ''}
        prompt={handoffNode?.data?.prompt || handoffNode?.data?.textResult || ''}
        style={handoffNode?.data?.style || ''}
        aspectRatio={handoffNode?.data?.ratio || '16:9'}
        characterAnchor={handoffCharacterAnchor}
        negativePrompt={handoffNode?.data?.negativePrompt || ''}
        refImagePaths={handoffRefImages}
        onIngested={handleHandoffIngested}
        onClose={() => setHandoffNodeId('')}
      />
    </div>
  );
}
