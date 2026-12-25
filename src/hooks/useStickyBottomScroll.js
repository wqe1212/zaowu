/**
 * 意图驱动的智能贴底滚动 Hook（useStickyBottomScroll）：
 * - contentRef 采用兼容 .current 的 callback ref：空会话首次挂载 .zw-thread 时立即注册 ResizeObserver；
 * - 流式贴底采用 followBottomSync（供 useLayoutEffect 在浏览器 paint 前同步完成，0 帧滞后）；
 * - 切会话置底改用 useLayoutEffect（彻底消灭双 rAF 先闪顶再砸底）；
 * - 发送新消息支持 requestSendScroll 标记，在 DOM 挂载真实新消息高度后再平滑滚底；
 * - 用户滚轮上滑 / 触摸下拉 / 拖动滚动条 / 上键操作瞬间解除锁定并显示回底胶囊。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

const STICKY_THRESHOLD_PX = 48;
const JUMP_BOTTOM_THRESHOLD_PX = 96;

export function useStickyBottomScroll({ sessionKey }) {
  const scrollerRef = useRef(null);
  const contentElRef = useRef(null);
  const roRef = useRef(null);

  const pinnedRef = useRef(true);
  const programmaticScrollRef = useRef(false);
  const smoothUnlockGuardUntilRef = useRef(0);
  const pendingSendScrollRef = useRef(false);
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

  const resetToTop = useCallback(() => {
    const el = scrollerRef.current;
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    smoothUnlockGuardUntilRef.current = 0;
    pendingSendScrollRef.current = false;
    pinnedRef.current = true;
    syncJumpState(false, false);
    if (!el) return;
    programmaticScrollRef.current = true;
    el.scrollTop = 0;
    lastScrollTopRef.current = 0;
    queueMicrotask(() => {
      programmaticScrollRef.current = false;
    });
  }, [syncJumpState]);

  const applyPinnedScrollInstant = useCallback(() => {
    const el = scrollerRef.current;
    // 空状态仅渲染 Hero（.zw-thread 未挂载）时严禁贴底滚，避免矮视口顶部 Logo 与标题被顶栏截断
    if (!el || !pinnedRef.current || !contentElRef.current) return;
    programmaticScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
    queueMicrotask(() => {
      programmaticScrollRef.current = false;
    });
  }, []);

  const unlockByUserIntent = useCallback(() => {
    smoothUnlockGuardUntilRef.current = 0;
    pendingSendScrollRef.current = false;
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

  // 同步即时贴底（供 ActiveStreamTurn 的 useLayoutEffect 调用，paint 前完成 0 帧滞后）
  const followBottomSync = useCallback(() => {
    if (!contentElRef.current) return;
    if (!pinnedRef.current) {
      const el = scrollerRef.current;
      if (el && getDistanceToBottom(el) > JUMP_BOTTOM_THRESHOLD_PX) {
        syncJumpState(true, true);
      }
      return;
    }
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    applyPinnedScrollInstant();
  }, [applyPinnedScrollInstant, syncJumpState]);

  const scheduleFollowBottom = useCallback(() => {
    if (!contentElRef.current) return;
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

  // 兼容 .current 读取的 callback ref，确保 .zw-thread 从 null 挂载那一刻立即被 ResizeObserver 监听
  const contentRef = useCallback((node) => {
    const prev = contentElRef.current;
    if (prev === node) return;
    if (prev && roRef.current) {
      try { roRef.current.unobserve(prev); } catch {}
    }
    contentElRef.current = node;
    contentRef.current = node;
    if (node && roRef.current) {
      try { roRef.current.observe(node); } catch {}
    }
  }, []);
  contentRef.current = contentElRef.current;

  const scrollToBottom = useCallback((smooth = true) => {
    const el = scrollerRef.current;
    if (!contentElRef.current) {
      resetToTop();
      return;
    }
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
  }, [applyPinnedScrollInstant, resetToTop, syncJumpState]);

  const requestSendScroll = useCallback(() => {
    pendingSendScrollRef.current = true;
    pinnedRef.current = true;
    syncJumpState(false, false);
  }, [syncJumpState]);

  const flushPendingSendScroll = useCallback(() => {
    if (!pendingSendScrollRef.current) return;
    if (!contentElRef.current) return;
    pendingSendScrollRef.current = false;
    scrollToBottom(true);
  }, [scrollToBottom]);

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
    const scrollerEl = scrollerRef.current;
    if (!scrollerEl || typeof ResizeObserver === 'undefined') return undefined;

    const ro = new ResizeObserver(() => {
      if (!contentElRef.current) return;
      if (pinnedRef.current) {
        followBottomSync();
      } else if (getDistanceToBottom(scrollerEl) > JUMP_BOTTOM_THRESHOLD_PX) {
        syncJumpState(true, true);
      }
    });
    roRef.current = ro;
    if (contentElRef.current) ro.observe(contentElRef.current);
    ro.observe(scrollerEl);
    return () => {
      ro.disconnect();
      if (roRef.current === ro) roRef.current = null;
    };
  }, [followBottomSync, syncJumpState, sessionKey]);

  // 切换会话：在浏览器绘制前同步完成置底/复位，彻底消灭先闪顶部再砸底部
  useLayoutEffect(() => {
    pinnedRef.current = true;
    smoothUnlockGuardUntilRef.current = 0;
    pendingSendScrollRef.current = false;
    syncJumpState(false, false);
    if (contentElRef.current) {
      applyPinnedScrollInstant();
    } else {
      resetToTop();
    }
  }, [sessionKey, applyPinnedScrollInstant, resetToTop, syncJumpState]);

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
    requestSendScroll,
    flushPendingSendScroll,
    resetToTop,
    handleScroll,
    notifyStreamTick: followBottomSync,
    followBottomSync,
    scheduleFollowBottom,
    markPinned: () => {
      pinnedRef.current = true;
      syncJumpState(false, false);
    },
  };
}
