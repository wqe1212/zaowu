/**
 * 意图驱动的智能贴底滚动 Hook（useStickyBottomScroll）：
 * - 贴底态（<= 48px）由 ResizeObserver 驱动每帧即时紧咬底部，零抽搐、零抢手；
 * - 用户滚轮上滑 / 触摸下拉 / 拖动滚动条 / 上键操作瞬间立即解除锁定并显示回底胶囊；
 * - 点击回底胶囊或发送新消息执行受保护的平滑滚底（smooth 动画期间不被中间帧 onScroll 误解锁）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

const STICKY_THRESHOLD_PX = 48;
const JUMP_BOTTOM_THRESHOLD_PX = 96;

export function useStickyBottomScroll({ sessionKey }) {
  const scrollerRef = useRef(null);
  const contentRef = useRef(null);

  const pinnedRef = useRef(true);
  const programmaticScrollRef = useRef(false);
  const smoothUnlockGuardUntilRef = useRef(0);
  const lastScrollTopRef = useRef(0);
  const touchStartYRef = useRef(null);
  const rafRef = useRef(0);

  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const [hasUnreadStream, setHasUnreadStream] = useState(false);
  const showJumpRef = useRef(false);
  const unreadRef = useRef(false);

  const syncJumpState = useCallback((nextShow, nextUnread = unreadRef.current) => {
    if (showJumpRef.current !== nextShow) {
      showJumpRef.current = nextShow;
      setShowJumpBottom(nextShow);
    }
    if (unreadRef.current !== nextUnread) {
      unreadRef.current = nextUnread;
      setHasUnreadStream(nextUnread);
    }
  }, []);

  const getDistanceToBottom = (el) => {
    if (!el) return 0;
    return Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight);
  };

  const applyPinnedScrollInstant = useCallback(() => {
    const el = scrollerRef.current;
    if (!el || !pinnedRef.current) return;
    programmaticScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
    queueMicrotask(() => {
      programmaticScrollRef.current = false;
    });
  }, []);

  const unlockByUserIntent = useCallback(() => {
    smoothUnlockGuardUntilRef.current = 0;
    if (!pinnedRef.current) return;
    pinnedRef.current = false;
    const el = scrollerRef.current;
    if (el && el.scrollHeight > el.clientHeight + 8) {
      const dist = getDistanceToBottom(el);
      if (dist > JUMP_BOTTOM_THRESHOLD_PX) {
        syncJumpState(true, unreadRef.current);
      }
    }
  }, [syncJumpState]);

  const scheduleFollowBottom = useCallback(() => {
    if (!pinnedRef.current) {
      const el = scrollerRef.current;
      if (el && getDistanceToBottom(el) > JUMP_BOTTOM_THRESHOLD_PX) {
        syncJumpState(true, true);
      }
      return;
    }
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      applyPinnedScrollInstant();
    });
  }, [applyPinnedScrollInstant, syncJumpState]);

  const scrollToBottom = useCallback((smooth = true) => {
    const el = scrollerRef.current;
    pinnedRef.current = true;
    syncJumpState(false, false);
    if (!el) return;

    const prefersReduced = typeof window !== 'undefined'
      && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!smooth || prefersReduced) {
      smoothUnlockGuardUntilRef.current = 0;
      applyPinnedScrollInstant();
      return;
    }

    smoothUnlockGuardUntilRef.current = Date.now() + 700;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [applyPinnedScrollInstant, syncJumpState]);

  const handleScroll = useCallback((e) => {
    const el = e?.currentTarget || scrollerRef.current;
    if (!el) return;
    const curTop = el.scrollTop;
    const distToBottom = getDistanceToBottom(el);
    const isScrollingUp = curTop < lastScrollTopRef.current - 1;
    lastScrollTopRef.current = curTop;

    if (programmaticScrollRef.current) return;

    if (Date.now() < smoothUnlockGuardUntilRef.current) {
      if (distToBottom <= STICKY_THRESHOLD_PX) {
        smoothUnlockGuardUntilRef.current = 0;
        pinnedRef.current = true;
        syncJumpState(false, false);
      }
      return;
    }

    if (distToBottom <= STICKY_THRESHOLD_PX) {
      pinnedRef.current = true;
      syncJumpState(false, false);
    } else if (isScrollingUp) {
      pinnedRef.current = false;
      syncJumpState(distToBottom > JUMP_BOTTOM_THRESHOLD_PX, unreadRef.current);
    } else if (!pinnedRef.current) {
      syncJumpState(distToBottom > JUMP_BOTTOM_THRESHOLD_PX, unreadRef.current);
    }
  }, [syncJumpState]);

  // 绑定真实用户意图事件：滚轮/触摸/拖拽滚动条/键盘上滑瞬间解锁
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return undefined;

    const onWheel = (e) => {
      if (e.deltaY < 0) unlockByUserIntent();
    };
    const onTouchStart = (e) => {
      touchStartYRef.current = e.touches?.[0]?.clientY ?? null;
    };
    const onTouchMove = (e) => {
      const y = e.touches?.[0]?.clientY;
      if (touchStartYRef.current === null || y === undefined) return;
      if (y - touchStartYRef.current > 4) unlockByUserIntent();
    };
    const onTouchEnd = () => {
      touchStartYRef.current = null;
    };
    const onPointerDown = (e) => {
      const rect = el.getBoundingClientRect();
      if (e.clientX >= rect.right - 18) unlockByUserIntent();
    };
    const onKeyDown = (e) => {
      if (['ArrowUp', 'PageUp', 'Home'].includes(e.key)) unlockByUserIntent();
    };

    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('pointerdown', onPointerDown, { passive: true });
    el.addEventListener('keydown', onKeyDown);

    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('keydown', onKeyDown);
    };
  }, [unlockByUserIntent]);

  // ResizeObserver 监听消息流高度与可视区压缩（输入框撑高 / 图片加载 / 流式吐字）
  useEffect(() => {
    const contentEl = contentRef.current;
    const scrollerEl = scrollerRef.current;
    if (!scrollerEl || typeof ResizeObserver === 'undefined') return undefined;

    const ro = new ResizeObserver(() => {
      if (pinnedRef.current) {
        scheduleFollowBottom();
      } else if (getDistanceToBottom(scrollerEl) > JUMP_BOTTOM_THRESHOLD_PX) {
        syncJumpState(true, true);
      }
    });
    if (contentEl) ro.observe(contentEl);
    ro.observe(scrollerEl);
    return () => ro.disconnect();
  }, [scheduleFollowBottom, syncJumpState, sessionKey]);

  // 切换会话：立即置底（双 rAF 稳定异步排版）
  useEffect(() => {
    pinnedRef.current = true;
    smoothUnlockGuardUntilRef.current = 0;
    syncJumpState(false, false);
    let innerId = 0;
    const outerId = requestAnimationFrame(() => {
      applyPinnedScrollInstant();
      innerId = requestAnimationFrame(() => applyPinnedScrollInstant());
    });
    return () => {
      cancelAnimationFrame(outerId);
      if (innerId) cancelAnimationFrame(innerId);
    };
  }, [sessionKey, applyPinnedScrollInstant, syncJumpState]);

  useEffect(() => () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
  }, []);

  return {
    scrollerRef,
    contentRef,
    pinnedRef,
    showJumpBottom,
    hasUnreadStream,
    setShowJumpBottom: (v) => syncJumpState(Boolean(v), unreadRef.current),
    setHasUnreadStream: (v) => syncJumpState(showJumpRef.current, Boolean(v)),
    scrollToBottom,
    handleScroll,
    notifyStreamTick: scheduleFollowBottom,
    markPinned: () => {
      pinnedRef.current = true;
      syncJumpState(false, false);
    },
  };
}
