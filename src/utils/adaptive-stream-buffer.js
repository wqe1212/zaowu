/**
 * 60fps 自适应平滑字符流缓冲器（AdaptivePacedStreamBuffer，Unicode 簇安全）。
 *
 * 设计目标（对标 Claude Desktop / Codex）：
 * - 网络突发大块到达先入缓冲池，按 60fps 细腻匀出；
 * - 积压少时每帧 1~3 簇柔和吐字；积压多时线性/指数加速追平不拖尾；
 * - 流结束调用 endStream() 在 ~100ms 内柔和收尾；Abort/切换会话调用 reset() 立即清空零残留；
 * - 后台标签页或 prefers-reduced-motion: reduce 自动瞬时直出。
 */

const hasSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function';
const graphemeSegmenter = hasSegmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

export function splitGraphemes(str) {
  if (!str) return [];
  const s = String(str);
  if (graphemeSegmenter) {
    return Array.from(graphemeSegmenter.segment(s), (item) => item.segment);
  }
  return Array.from(s);
}

export function computeFrameQuota(backlog, elapsedMs, ending) {
  if (backlog <= 0) return 0;
  const frameScale = Math.min(3, Math.max(0.5, elapsedMs / 16.67));

  if (ending) {
    return Math.max(1, Math.ceil((backlog / 6) * frameScale));
  }
  if (backlog <= 6) {
    return Math.max(1, Math.round(1 * frameScale));
  }
  if (backlog <= 24) {
    return Math.max(1, Math.round((1 + (backlog - 6) / 9) * frameScale));
  }
  if (backlog <= 160) {
    return Math.max(3, Math.ceil((backlog / 13) * frameScale));
  }
  return Math.ceil((backlog / 8) * frameScale);
}

export function createAdaptiveStreamBuffer({
  onTick,
  onDrained = null,
  isInstantMode: customInstantMode = null,
} = {}) {
  let queue = [];
  let readIdx = 0;
  let displayed = '';
  let ending = false;
  let rafId = 0;
  let rafUsesTimeout = false;
  let lastFrameTs = 0;
  let disposed = false;

  const isInstantMode = () => {
    if (typeof customInstantMode === 'function') return Boolean(customInstantMode());
    if (typeof document !== 'undefined' && document.hidden) return true;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return true;
    }
    return false;
  };

  const getBacklog = () => queue.length - readIdx;

  const compactIfNeeded = () => {
    if (readIdx > 512 && readIdx * 2 >= queue.length) {
      queue = queue.slice(readIdx);
      readIdx = 0;
    }
  };

  const stopRaf = () => {
    if (!rafId) return;
    if (rafUsesTimeout) {
      clearTimeout(rafId);
    } else if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    } else {
      clearTimeout(rafId);
    }
    rafId = 0;
    rafUsesTimeout = false;
    lastFrameTs = 0;
  };

  const emitAllNow = () => {
    stopRaf();
    const remain = getBacklog();
    if (remain > 0) {
      const delta = queue.slice(readIdx).join('');
      queue = [];
      readIdx = 0;
      displayed += delta;
      onTick?.(delta, displayed);
    }
    if (ending) {
      ending = false;
      onDrained?.(displayed);
    }
  };

  const scheduleNext = () => {
    if (rafId || disposed || getBacklog() === 0) return;
    if (typeof requestAnimationFrame === 'function') {
      rafUsesTimeout = false;
      rafId = requestAnimationFrame(tick);
    } else {
      rafUsesTimeout = true;
      rafId = setTimeout(() => {
        const now = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
        tick(now);
      }, 16);
    }
  };

  const tick = (now) => {
    rafId = 0;
    rafUsesTimeout = false;
    if (disposed) return;

    if (isInstantMode()) {
      emitAllNow();
      return;
    }

    const backlog = getBacklog();
    if (backlog === 0) {
      lastFrameTs = 0;
      if (ending) {
        ending = false;
        onDrained?.(displayed);
      }
      return;
    }

    const safeNow = Number.isFinite(now) ? now : Date.now();
    const elapsed = lastFrameTs > 0 ? Math.max(0, safeNow - lastFrameTs) : 16.67;
    lastFrameTs = safeNow;
    const count = Math.min(backlog, computeFrameQuota(backlog, elapsed, ending));
    const delta = queue.slice(readIdx, readIdx + count).join('');
    readIdx += count;
    compactIfNeeded();

    displayed += delta;
    onTick?.(delta, displayed);

    if (getBacklog() > 0) {
      scheduleNext();
    } else if (ending) {
      ending = false;
      lastFrameTs = 0;
      onDrained?.(displayed);
    }
  };

  return {
    push(chunk) {
      if (disposed || !chunk) return;
      const parts = splitGraphemes(chunk);
      for (let i = 0; i < parts.length; i += 1) queue.push(parts[i]);
      if (isInstantMode()) {
        emitAllNow();
        return;
      }
      scheduleNext();
    },
    endStream() {
      if (disposed) return;
      ending = true;
      if (getBacklog() === 0 || isInstantMode()) {
        emitAllNow();
        return;
      }
      scheduleNext();
    },
    flushNow() {
      if (disposed) return displayed;
      stopRaf();
      const remain = getBacklog();
      if (remain > 0) {
        const delta = queue.slice(readIdx).join('');
        queue = [];
        readIdx = 0;
        displayed += delta;
        onTick?.(delta, displayed);
      }
      if (ending) {
        ending = false;
        onDrained?.(displayed);
      }
      return displayed;
    },
    /**
     * 清空未释放队列与当前缓冲文本（用于 agent:stream_reset 主备脑切换防半截文本粘连）
     */
    reset() {
      stopRaf();
      queue = [];
      readIdx = 0;
      displayed = '';
      ending = false;
    },
    /**
     * 仅保留已完成的前缀（如多段正文前一段），丢弃当前未完结段缓冲
     */
    resetTo(prefix = '') {
      stopRaf();
      queue = [];
      readIdx = 0;
      displayed = String(prefix || '');
      ending = false;
    },
    getDisplayed() {
      return displayed;
    },
    getBacklog,
    dispose() {
      disposed = true;
      stopRaf();
      queue = [];
      readIdx = 0;
    },
  };
}

export class AdaptivePacedStreamBuffer {
  constructor(options = {}) {
    this._inner = createAdaptiveStreamBuffer(options);
  }
  push(chunk) { return this._inner.push(chunk); }
  endStream() { return this._inner.endStream(); }
  flushNow() { return this._inner.flushNow(); }
  reset() { return this._inner.reset(); }
  resetTo(prefix) { return this._inner.resetTo(prefix); }
  getDisplayed() { return this._inner.getDisplayed(); }
  getBacklog() { return this._inner.getBacklog(); }
  dispose() { return this._inner.dispose(); }
}
