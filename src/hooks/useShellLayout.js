import { useState, useEffect, useCallback, useRef } from 'react';
import {
  DEFAULT_SPLIT_RATIO,
  clampSplitRatio,
  computePanelWidthPx,
} from '../../shared/shell-split-math.cjs';

const SPLIT_STORAGE_KEY = 'zaowu_stage_split_ratio';

function readStoredSplitRatio() {
  try {
    const raw = localStorage.getItem(SPLIT_STORAGE_KEY);
    if (raw !== null && raw !== '') {
      return clampSplitRatio(Number(raw), 0);
    }
  } catch {}
  return DEFAULT_SPLIT_RATIO;
}

export function useShellLayout({ blocks, updateUiPrefs }) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [magicDrawerOpen, setMagicDrawerOpen] = useState(false);
  const [openLeft, _setOpenLeft] = useState(false);
  const [openRight, _setOpenRight] = useState(false);
  const [maxPanel, setMaxPanel] = useState(''); // '' | 'L' | 'R'
  const [activeCanvasTarget, setActiveCanvasTarget] = useState('director'); // 'expert' | 'infinite' | 'director'
  const [splitRatio, setSplitRatio] = useState(() => readStoredSplitRatio());
  const [isResizing, setIsResizing] = useState(false);
  const [panelPx, setPanelPx] = useState(560);
  const stageRef = useRef(null);
  const openLeftRef = useRef(false);
  const openRightRef = useRef(false);
  const splitRatioRef = useRef(splitRatio);
  splitRatioRef.current = splitRatio;

  const setOpenLeft = useCallback((valOrUpdater) => {
    _setOpenLeft((prev) => {
      const next = typeof valOrUpdater === 'function' ? valOrUpdater(prev) : Boolean(valOrUpdater);
      openLeftRef.current = next;
      return next;
    });
  }, []);

  const setOpenRight = useCallback((valOrUpdater) => {
    _setOpenRight((prev) => {
      const next = typeof valOrUpdater === 'function' ? valOrUpdater(prev) : Boolean(valOrUpdater);
      openRightRef.current = next;
      return next;
    });
  }, []);

  const persistSplitRatio = useCallback((ratio) => {
    try {
      localStorage.setItem(SPLIT_STORAGE_KEY, String(ratio));
    } catch {}
  }, []);

  const resetSplitRatio = useCallback(() => {
    const sw = stageRef.current?.clientWidth || Math.max(600, window.innerWidth - (sidebarOpen ? 288 : 60));
    const next = clampSplitRatio(DEFAULT_SPLIT_RATIO, sw);
    splitRatioRef.current = next;
    setSplitRatio(next);
    setPanelPx(computePanelWidthPx(next, sw));
    persistSplitRatio(next);
  }, [sidebarOpen, persistSplitRatio]);

  const startSplitDrag = useCallback((e, side) => {
    if (e.button !== undefined && e.button !== 0) return;
    const stageEl = stageRef.current;
    if (!stageEl) return;
    e.preventDefault();
    const startX = e.clientX;
    let moved = false;

    const updateFromClientX = (clientX) => {
      const rect = stageEl.getBoundingClientRect();
      if (!rect || rect.width <= 0) return splitRatioRef.current;
      const rawRatio = side === 'L'
        ? (clientX - rect.left) / rect.width
        : (rect.right - clientX) / rect.width;
      const clamped = clampSplitRatio(rawRatio, rect.width);
      splitRatioRef.current = clamped;
      setSplitRatio(clamped);
      setPanelPx(computePanelWidthPx(clamped, rect.width));
      return clamped;
    };

    const onMove = (moveEv) => {
      if (!moved && Math.abs(moveEv.clientX - startX) >= 3) {
        moved = true;
        setIsResizing(true);
      }
      if (moved) updateFromClientX(moveEv.clientX);
    };
    const cleanupListeners = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onCancel);
    };
    const onCancel = () => {
      cleanupListeners();
      if (moved) persistSplitRatio(splitRatioRef.current);
      if (moved) setIsResizing(false);
    };
    const onUp = (upEv) => {
      cleanupListeners();
      if (!moved) return;
      const finalRatio = updateFromClientX(upEv.clientX);
      persistSplitRatio(finalRatio);
      setIsResizing(false);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onCancel);
  }, [persistSplitRatio]);

  // 舞台尺寸监听（依据可拖拽 splitRatio 驱动 --panel-px 与 --panel-basis）
  useEffect(() => {
    const measure = () => {
      const w = window.innerWidth;
      const sw = stageRef.current?.clientWidth || Math.max(600, w - (sidebarOpen ? 288 : 60));
      setPanelPx(computePanelWidthPx(splitRatioRef.current, sw));
    };
    measure();
    window.addEventListener('resize', measure);
    let ro;
    if (typeof ResizeObserver !== 'undefined' && stageRef.current) {
      ro = new ResizeObserver(measure);
      ro.observe(stageRef.current);
    }
    return () => {
      window.removeEventListener('resize', measure);
      ro?.disconnect();
    };
  }, [sidebarOpen, openLeft, openRight]);

  // 若某个画布积木被关闭，则收起对应滑出面板
  useEffect(() => {
    if (blocks.expertCanvas === false) {
      setOpenLeft(false);
      if (maxPanel === 'L') setMaxPanel('');
    }
    if (blocks.infiniteCanvas === false) {
      setOpenRight(false);
      if (maxPanel === 'R') setMaxPanel('');
    }
  }, [blocks.expertCanvas, blocks.infiniteCanvas, maxPanel, setOpenLeft, setOpenRight]);

  // 任何屏幕分辨率下均强制左右画布互斥
  const toggleLeftCanvas = useCallback((forceState) => {
    if (blocks.expertCanvas === false) {
      updateUiPrefs({ blocks: { expertCanvas: true } });
    }
    const next = typeof forceState === 'boolean' ? forceState : !openLeftRef.current;
    setOpenLeft(next);
    if (next) {
      setOpenRight(false);
      setMaxPanel((m) => (m === 'R' ? '' : m));
    } else {
      setMaxPanel((m) => (m === 'L' ? '' : m));
    }
  }, [blocks.expertCanvas, updateUiPrefs, setOpenLeft, setOpenRight]);

  const toggleRightCanvas = useCallback((forceState) => {
    if (blocks.infiniteCanvas === false) {
      updateUiPrefs({ blocks: { infiniteCanvas: true } });
    }
    const next = typeof forceState === 'boolean' ? forceState : !openRightRef.current;
    setOpenRight(next);
    if (next) {
      setOpenLeft(false);
      setMaxPanel((m) => (m === 'L' ? '' : m));
    } else {
      setMaxPanel((m) => (m === 'R' ? '' : m));
    }
  }, [blocks.infiniteCanvas, updateUiPrefs, setOpenLeft, setOpenRight]);

  const stageClass = [
    'zw-stage',
    openLeft ? 'L-open' : '',
    openRight ? 'R-open' : '',
    maxPanel === 'L' ? 'L-max' : '',
    maxPanel === 'R' ? 'R-max' : '',
    isResizing ? 'is-resizing' : '',
  ].filter(Boolean).join(' ');

  const expertActive = maxPanel === 'L' || openLeft;
  const infiniteActive = maxPanel === 'R' || openRight;

  return {
    sidebarOpen,
    setSidebarOpen,
    magicDrawerOpen,
    setMagicDrawerOpen,
    openLeft,
    setOpenLeft,
    openRight,
    setOpenRight,
    maxPanel,
    setMaxPanel,
    activeCanvasTarget,
    setActiveCanvasTarget,
    panelPx,
    splitRatio,
    isResizing,
    startSplitDrag,
    resetSplitRatio,
    stageRef,
    toggleLeftCanvas,
    toggleRightCanvas,
    stageClass,
    expertActive,
    infiniteActive,
  };
}
