/**
 * 60/120/144Hz 帧率无关的临界阻尼指数平滑字符流缓冲器（AdaptivePacedStreamBuffer）。
 *
 * 核心设计（1:1 对标 Claude Desktop / Codex 极低延迟丝滑体感）：
 * - 全区间单调连续的指数衰减释放算法（τ = 55ms 正常态 / 38ms 柔和收尾态），
 *   彻底消除旧版阶梯边界倒退（24->25）与跳崖（160->161）；
 * - 浮点信用累积器（fractional credit）确保 60Hz / 120Hz / 144Hz 屏幕物理吐字速度 100% 一致；
 * - 中文词界、标点与围栏代码块行尾微吸附，减少半词硬切与逐符号抖动；
 * - 单一字符串 + 整数游标结构，避免高频拆解 string[] 带来的 GC 抖动；
 * - 支持暴露 step(now) / hasPending() 供上层单 rAF 调度器统一驱动 text + thinking；
 * - 后台标签页或 prefers-reduced-motion: reduce 自动瞬时直出。
 */

const hasSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function';
const graphemeSegmenter = hasSegmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

const PUNCT_OR_SPACE_RE = /[，。；：、！？,.;:!?\s\n\r）)】》」”’"']/;
const CJK_CHAR_RE = /[\u4E00-\u9FFF\u3400-\u4DBF]/;

export function splitGraphemes(str) {
  if (!str) return [];
  const s = String(str);
  if (graphemeSegmenter) {
    return Array.from(graphemeSegmenter.segment(s), (item) => item.segment);
  }
  return Array.from(s);
}

/**
 * 连续指数衰减帧配额计算（帧率无关、全区间严格单调连续、永不超发）。
 * @returns {{ count: number, nextCredit: number }}
 */
export function computeSmoothRelease(backlog, elapsedMs, ending, credit = 0) {
  if (backlog <= 0) return { count: 0, nextCredit: 0 };
  const safeElapsed = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 16.67;
  const dt = Math.min(0.05, Math.max(0.004, safeElapsed / 1000));
  const tau = ending ? 0.038 : 0.055;
  const floorRate = ending ? 180 : 95;
  const expRelease = backlog * (1 - Math.exp(-dt / tau));
  const desired = Math.max(floorRate * dt, expRelease);
  const total = (Number.isFinite(credit) && credit > 0 ? credit : 0) + desired;
  const count = Math.min(backlog, Math.floor(total));
  const nextCredit = count >= backlog ? 0 : Math.max(0, total - count);
  return { count, nextCredit };
}

/**
 * 兼容旧签名：返回当前帧建议释放字符数。
 */
export function computeFrameQuota(backlog, elapsedMs, ending) {
  if (backlog <= 0) return 0;
  return Math.max(0, computeSmoothRelease(backlog, elapsedMs, ending, 0).count);
}

/**
 * 将字符偏移安全推进至至少 targetUnits 个 grapheme（不劈断代理对 / emoji / 组合字符）。
 */
function advanceGraphemeEnd(str, startOffset, targetUnits) {
  const len = str.length;
  if (startOffset >= len || targetUnits <= 0) return startOffset;
  if (graphemeSegmenter) {
    const sliceEnd = Math.min(len, startOffset + Math.max(targetUnits * 6, 32));
    const segmentSlice = str.slice(startOffset, sliceEnd);
    let count = 0;
    let lastEnd = 0;
    for (const seg of graphemeSegmenter.segment(segmentSlice)) {
      count += 1;
      lastEnd = seg.index + seg.segment.length;
      if (count >= targetUnits) return startOffset + lastEnd;
    }
    if (sliceEnd >= len) return len;
    // 若单个超长簇超过切片窗口，退回完整扫描
    count = 0;
    for (const seg of graphemeSegmenter.segment(str.slice(startOffset))) {
      count += 1;
      lastEnd = seg.index + seg.segment.length;
      if (count >= targetUnits) return startOffset + lastEnd;
    }
    return len;
  }

  let idx = startOffset;
  let units = 0;
  while (idx < len && units < targetUnits) {
    const cp = str.codePointAt(idx);
    idx += cp > 0xffff ? 2 : 1;
    units += 1;
  }
  return idx;
}

/**
 * 在目标切点附近执行轻量语义吸附（标点/空白/换行；代码块内适当吸附整行末尾）。
 */
function snapCutOffset(str, startOffset, baseEnd, inFence, ending) {
  const len = str.length;
  if (baseEnd >= len || ending) return baseEnd;
  if (inFence) {
    const maxLineEnd = Math.min(len, baseEnd + 24);
    const nlIdx = str.indexOf('\n', baseEnd);
    if (nlIdx !== -1 && nlIdx < maxLineEnd) return nlIdx + 1;
    return baseEnd;
  }
  const snapLimit = Math.min(len, baseEnd + 3);
  for (let p = baseEnd; p < snapLimit; p += 1) {
    const ch = str[p];
    if (PUNCT_OR_SPACE_RE.test(ch)) {
      return p + 1;
    }
  }
  // 避免在两个紧邻中文词中间硬切孤立单字：如果切点落在中文且前一字非标点，最多轻吸 1 字到偶数/标点
  if (baseEnd - startOffset >= 1 && baseEnd < len) {
    const prevCh = str[baseEnd - 1];
    const nextCh = str[baseEnd];
    if (CJK_CHAR_RE.test(prevCh) && CJK_CHAR_RE.test(nextCh) && baseEnd + 1 < len) {
      const afterNext = str[baseEnd + 1];
      if (PUNCT_OR_SPACE_RE.test(afterNext)) return baseEnd + 2;
    }
  }
  return baseEnd;
}

function updateFenceState(chunk, currentInFence) {
  let inFence = currentInFence;
  if (!chunk || !chunk.includes('`') && !chunk.includes('~')) return inFence;
  const lines = chunk.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence;
    }
  }
  return inFence;
}

export function createAdaptiveStreamBuffer({
  onTick,
  onDrained = null,
  isInstantMode: customInstantMode = null,
  externalScheduler = false,
} = {}) {
  let pending = '';
  let cursor = 0;
  let displayed = '';
  let ending = false;
  let credit = 0;
  let inFence = false;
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

  const getBacklog = () => Math.max(0, pending.length - cursor);

  const compactIfNeeded = () => {
    if (cursor >= 4096 && cursor * 2 >= pending.length) {
      pending = pending.slice(cursor);
      cursor = 0;
    } else if (cursor >= pending.length) {
      pending = '';
      cursor = 0;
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

  const emitAllNow = (notifyTick = true) => {
    stopRaf();
    const remain = getBacklog();
    let delta = '';
    if (remain > 0) {
      delta = pending.slice(cursor);
      pending = '';
      cursor = 0;
      credit = 0;
      inFence = updateFenceState(delta, inFence);
      displayed += delta;
      if (notifyTick) onTick?.(delta, displayed);
    }
    if (ending) {
      ending = false;
      onDrained?.(displayed);
    }
    return delta;
  };

  const step = (now) => {
    if (disposed) return { delta: '', displayed, drained: false };

    if (isInstantMode()) {
      const wasEnding = ending;
      const delta = emitAllNow(true);
      return { delta, displayed, drained: wasEnding };
    }

    const backlog = getBacklog();
    if (backlog === 0) {
      lastFrameTs = 0;
      credit = 0;
      if (ending) {
        ending = false;
        onDrained?.(displayed);
        return { delta: '', displayed, drained: true };
      }
      return { delta: '', displayed, drained: false };
    }

    const safeNow = Number.isFinite(now) ? now : Date.now();
    const elapsed = lastFrameTs > 0 ? Math.max(0, safeNow - lastFrameTs) : 16.67;
    lastFrameTs = safeNow;

    const { count, nextCredit } = computeSmoothRelease(backlog, elapsed, ending, credit);
    if (count <= 0) {
      credit = nextCredit;
      return { delta: '', displayed, drained: false };
    }

    const rawEnd = advanceGraphemeEnd(pending, cursor, count);
    const cutEnd = Math.min(pending.length, snapCutOffset(pending, cursor, rawEnd, inFence, ending));
    const delta = pending.slice(cursor, cutEnd);
    cursor = cutEnd;
    compactIfNeeded();

    // 若吸附多放行了少许字符，柔和扣减下一帧信用维持平滑均值
    const extraUnits = Math.max(0, delta.length - count);
    credit = Math.max(0, nextCredit - Math.min(nextCredit, extraUnits * 0.5));
    inFence = updateFenceState(delta, inFence);
    displayed += delta;
    onTick?.(delta, displayed);

    if (getBacklog() === 0) {
      lastFrameTs = 0;
      credit = 0;
      if (ending) {
        ending = false;
        onDrained?.(displayed);
        return { delta, displayed, drained: true };
      }
    }
    return { delta, displayed, drained: false };
  };

  const scheduleNext = () => {
    if (externalScheduler || rafId || disposed || getBacklog() === 0) return;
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
    step(now);
    if (getBacklog() > 0) {
      scheduleNext();
    }
  };

  return {
    push(chunk) {
      if (disposed || !chunk) return;
      pending += String(chunk);
      if (isInstantMode()) {
        emitAllNow(true);
        return;
      }
      if (!externalScheduler) scheduleNext();
    },
    endStream() {
      if (disposed) return;
      ending = true;
      if (getBacklog() === 0 || isInstantMode()) {
        emitAllNow(true);
        return;
      }
      if (!externalScheduler) scheduleNext();
    },
    step,
    hasPending() {
      return getBacklog() > 0 || ending;
    },
    flushNow() {
      if (disposed) return displayed;
      emitAllNow(true);
      return displayed;
    },
    reset() {
      stopRaf();
      pending = '';
      cursor = 0;
      displayed = '';
      ending = false;
      credit = 0;
      inFence = false;
      lastFrameTs = 0;
    },
    resetTo(prefix = '') {
      stopRaf();
      pending = '';
      cursor = 0;
      displayed = String(prefix || '');
      ending = false;
      credit = 0;
      inFence = updateFenceState(displayed, false);
      lastFrameTs = 0;
    },
    getDisplayed() {
      return displayed;
    },
    getPendingText() {
      return pending.slice(cursor);
    },
    getBacklog,
    dispose() {
      disposed = true;
      stopRaf();
      pending = '';
      cursor = 0;
      credit = 0;
      ending = false;
    },
  };
}

export class AdaptivePacedStreamBuffer {
  constructor(options = {}) {
    this._inner = createAdaptiveStreamBuffer(options);
  }
  push(chunk) { return this._inner.push(chunk); }
  endStream() { return this._inner.endStream(); }
  step(now) { return this._inner.step(now); }
  hasPending() { return this._inner.hasPending(); }
  flushNow() { return this._inner.flushNow(); }
  reset() { return this._inner.reset(); }
  resetTo(prefix) { return this._inner.resetTo(prefix); }
  getDisplayed() { return this._inner.getDisplayed(); }
  getPendingText() { return this._inner.getPendingText(); }
  getBacklog() { return this._inner.getBacklog(); }
  dispose() { return this._inner.dispose(); }
}
