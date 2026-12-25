import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import timelineContract from '../../../shared/timeline-contract.cjs';
import timelineEngine from '../../../shared/timeline-engine.cjs';
import { deriveTimelineFromCanvas } from '../../../shared/infinite-canvas-helpers.cjs';
import { normalizeNodeKind, getResultImage } from './CardNode.jsx';

const { TIMELINE_COMMAND_IDS, normalizeTimelineState } = timelineContract;
const { roundSec, checkTimelineSources, missingClipMessage } = timelineEngine;

/**
 * 管理无限画布底部多轨时间线抽屉的状态、Undo/Redo、拖拽调高、素材预检与 CommandBus 成片导出。
 */
export function useInfiniteTimeline({
  boardId,
  boardMetaRef,
  nodes,
  edges,
  nodesRef,
  playheadStore,
  rfInstance,
  language,
}) {
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [timelineHeight, setTimelineHeight] = useState(244);
  const [tlResizing, setTlResizing] = useState(false);
  const [timelineSelection, setTimelineSelection] = useState(null);
  const [timelineOverride, setTimelineOverride] = useState(null);
  const [timelineUndoStack, setTimelineUndoStack] = useState([]);
  const [timelineRedoStack, setTimelineRedoStack] = useState([]);
  const [timelineMissingIds, setTimelineMissingIds] = useState([]);
  const [timelineMissingMsg, setTimelineMissingMsg] = useState('');
  const [timelineStatus, setTimelineStatus] = useState(null);

  // 时间线展开时平滑适配画布视口，同时清理嵌套定时器避免组件卸载后悬空执行。
  useEffect(() => {
    if (!timelineOpen || !rfInstance) return undefined;
    let innerTimer = null;
    const outerTimer = setTimeout(() => {
      try {
        rfInstance.fitView?.({ padding: 0.24, duration: 150 });
        innerTimer = setTimeout(() => {
          try {
            const vp = rfInstance.getViewport?.();
            if (vp && Number.isFinite(vp.y)) {
              rfInstance.setViewport?.(
                { x: vp.x, y: vp.y - 36, zoom: Math.min(vp.zoom, 0.38) },
                { duration: 110 },
              );
            }
          } catch {}
        }, 160);
      } catch {}
    }, 60);
    return () => {
      clearTimeout(outerTimer);
      if (innerTimer) clearTimeout(innerTimer);
    };
  }, [timelineOpen, rfInstance]);

  const derivedTimeline = useMemo(
    () => deriveTimelineFromCanvas(boardId || 'default-board', nodes, edges, {
      normalizeNodeKind,
      getResultImage,
    }),
    [boardId, nodes, edges],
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
  }, [boardId]);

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
      const activeBoardId = boardMetaRef.current?.id || 'default-board';
      Promise.resolve(window.zaowuAPI.dispatchCommand(cmdId || TIMELINE_COMMAND_IDS.MUTATE, {
        boardId: activeBoardId,
        timeline: normalized,
        ...(payload || {}),
      }, 'ui')).catch(() => {});
    }
  }, [boardMetaRef]);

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
      text: language === 'en-US' ? 'New subtitle' : '新字幕片段',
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
  }, [playheadStore, handleTimelineCommand, language]);

  const handleTimelineRequestAddMedia = useCallback((trackKind) => {
    const cur = activeTimelineRef.current;
    const isEn = language === 'en-US';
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
  }, [playheadStore, handleTimelineCommand, language, nodesRef]);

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

  const handleTimelinePreflight = useCallback(async () => {
    const cur = activeTimelineRef.current;
    const isZhLang = language !== 'en-US';
    const activeBoardId = boardMetaRef.current?.id || 'default-board';
    if (typeof window.zaowuAPI?.dispatchCommand === 'function') {
      try {
        const res = await window.zaowuAPI.dispatchCommand(TIMELINE_COMMAND_IDS.PREFLIGHT, {
          boardId: activeBoardId,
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
      activeBoardId,
      cur,
      async (_owner, assetPath) => Boolean(String(assetPath || '').trim()),
    );
    setTimelineMissingIds(affected.map((c) => c.id));
    setTimelineMissingMsg(affected.length > 0 ? missingClipMessage(affected, cur.fps, isZhLang) : '');
    setTimelineStatus(affected.length === 0
      ? { kind: 'ok', text: isZhLang ? '时间线结构检查通过' : 'Timeline check passed' }
      : { kind: 'err', text: isZhLang ? `发现 ${affected.length} 个片段缺少素材路径` : `${affected.length} clip(s) missing asset path` });
  }, [language, boardMetaRef]);

  const handleTimelineExport = useCallback(async () => {
    const cur = activeTimelineRef.current;
    const isZhLang = language !== 'en-US';
    const activeBoardId = boardMetaRef.current?.id || 'default-board';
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
        boardId: activeBoardId,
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
  }, [language, boardMetaRef]);

  const resetTimelineOverride = useCallback(() => setTimelineOverride(null), []);
  const applyExternalTimeline = useCallback((rawTimeline) => {
    if (!rawTimeline) return;
    setTimelineOverride(normalizeTimelineState(rawTimeline));
  }, []);

  return {
    timelineOpen,
    setTimelineOpen,
    timelineHeight,
    tlResizing,
    timelineSelection,
    setTimelineSelection,
    activeTimeline,
    canUndo: timelineUndoStack.length > 0,
    canRedo: timelineRedoStack.length > 0,
    timelineMissingIds,
    timelineMissingMsg,
    timelineStatus,
    resetTimelineOverride,
    applyExternalTimeline,
    handleTimelineCommand,
    handleTimelineUndo,
    handleTimelineRedo,
    handleTimelineAddSubtitle,
    handleTimelineRequestAddMedia,
    handleStartTimelineResize,
    handleTimelinePreflight,
    handleTimelineExport,
  };
}
