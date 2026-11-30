import { useEffect, useRef, useState } from 'react';

export function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * 统一进出场状态机：
 * - 返回 { mounted, state }，state 取值：'entering' | 'open' | 'exiting' | 'closed'
 * - 可随时打断：若在 exiting 期间 open 重新变为 true，立即取消卸载定时器切回 'open'
 * - 遵守系统 prefers-reduced-motion：退场等待自动归零即时完成
 */
export function usePresence(open, exitDurationMs = 170) {
  const [mounted, setMounted] = useState(Boolean(open));
  const [state, setState] = useState(open ? 'open' : 'closed');
  const timerRef = useRef(null);
  const firstRunRef = useRef(true);

  useEffect(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    const reduced = prefersReducedMotion();

    if (open) {
      setMounted(true);
      if (firstRunRef.current) {
        firstRunRef.current = false;
        if (reduced) {
          setState('open');
          return undefined;
        }
        setState('entering');
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          setState('open');
        }, Math.max(exitDurationMs + 70, 240));
        return () => {
          if (timerRef.current) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
          }
        };
      }

      if (state === 'exiting') {
        // 退场途中再次打开，直接切回 open 防止重新播入场产生闪烁
        setState('open');
        return undefined;
      }

      if (reduced) {
        setState('open');
        return undefined;
      }

      setState('entering');
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setState('open');
      }, Math.max(exitDurationMs + 70, 240));
      return () => {
        if (timerRef.current) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
      };
    }

    firstRunRef.current = false;
    if (!mounted) {
      setState('closed');
      return undefined;
    }

    if (reduced || exitDurationMs <= 0) {
      setMounted(false);
      setState('closed');
      return undefined;
    }

    setState('exiting');
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setMounted(false);
      setState('closed');
    }, exitDurationMs);

    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [open, exitDurationMs]);

  return { mounted, state };
}
