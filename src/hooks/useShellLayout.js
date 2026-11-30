import { useState, useEffect, useCallback, useRef } from 'react';

export function useShellLayout({ blocks, updateUiPrefs }) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [magicDrawerOpen, setMagicDrawerOpen] = useState(false);
  const [openLeft, _setOpenLeft] = useState(false);
  const [openRight, _setOpenRight] = useState(false);
  const [maxPanel, setMaxPanel] = useState(''); // '' | 'L' | 'R'
  const [activeCanvasTarget, setActiveCanvasTarget] = useState('director'); // 'expert' | 'infinite' | 'director'
  const [panelPx, setPanelPx] = useState(560);
  const stageRef = useRef(null);
  const openLeftRef = useRef(false);
  const openRightRef = useRef(false);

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

  // 舞台尺寸监听（单侧展开约 46%，驱动 --panel-px）
  useEffect(() => {
    const measure = () => {
      const w = window.innerWidth;
      const sw = stageRef.current?.clientWidth || Math.max(600, w - (sidebarOpen ? 288 : 60));
      const basisRatio = 0.46;
      setPanelPx(Math.max(360, Math.round(sw * basisRatio)));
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
    stageRef,
    toggleLeftCanvas,
    toggleRightCanvas,
    stageClass,
    expertActive,
    infiniteActive,
  };
}
