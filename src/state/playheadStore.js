/**
 * 造物 ZaoWu 瞬态播放头 Store（零外部依赖，兼容 React useSyncExternalStore）。
 *
 * Adapted from:
 * - nexu-io/opentv (Apache-2.0): web/src/components/workbenches/videoeditor/playhead.ts
 * Modifications for ZaoWu:
 * - Zero-dependency implementation using native Set + useSyncExternalStore,
 *   allowing high-frequency scrubbing & rAF playback without re-rendering parent canvas or track lists.
 */

import { useSyncExternalStore } from 'react';

function sanitizeSec(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Object.is(num, -0) ? 0 : num;
}

export function createPlayheadStore(initialSec = 0) {
  let currentSec = sanitizeSec(initialSec);
  let playing = false;
  let durationSec = 0;
  let playbackRate = 1;
  let rafId = null;
  let lastTs = 0;
  const listeners = new Set();
  const playListeners = new Set();

  const emitSec = () => {
    listeners.forEach((listener) => {
      listener();
    });
  };

  const emitPlaying = () => {
    playListeners.forEach((listener) => {
      listener();
    });
  };

  const stopLoop = () => {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
    lastTs = 0;
  };

  const getSec = () => currentSec;
  const getSnapshot = () => currentSec;
  const getPlaying = () => playing;
  const getPlaybackRate = () => playbackRate;

  const setSec = (nextSec) => {
    const clamped = sanitizeSec(nextSec);
    if (Object.is(clamped, currentSec)) return;
    currentSec = clamped;
    emitSec();
  };

  const setDuration = (nextDuration) => {
    durationSec = sanitizeSec(nextDuration);
  };

  const setPlaybackRate = (rate) => {
    const num = Number(rate);
    if (!Number.isFinite(num) || num <= 0) return;
    playbackRate = Math.max(0.25, Math.min(4, num));
    emitPlaying();
  };

  const pause = () => {
    if (!playing) return;
    playing = false;
    stopLoop();
    emitPlaying();
  };

  const tick = (now) => {
    if (!playing) {
      stopLoop();
      return;
    }
    if (lastTs > 0) {
      const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
      const next = currentSec + dt * playbackRate;
      if (durationSec > 0 && next >= durationSec) {
        currentSec = durationSec;
        emitSec();
        pause();
        return;
      }
      currentSec = next;
      emitSec();
    }
    lastTs = now;
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(tick);
    } else {
      playing = false;
      emitPlaying();
    }
  };

  const play = (maxDuration) => {
    if (maxDuration !== undefined) {
      durationSec = sanitizeSec(maxDuration);
    }
    if (durationSec > 0 && currentSec >= durationSec - 0.01) {
      currentSec = 0;
      emitSec();
    }
    if (playing) return;
    playing = true;
    lastTs = 0;
    emitPlaying();
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(tick);
    }
  };

  const togglePlay = (maxDuration) => {
    if (playing) pause();
    else play(maxDuration);
  };

  const subscribe = (listener) => {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const subscribePlaying = (listener) => {
    if (typeof listener !== 'function') return () => {};
    playListeners.add(listener);
    return () => {
      playListeners.delete(listener);
    };
  };

  const reset = (nextSec = 0) => {
    pause();
    setSec(nextSec);
  };

  const dispose = () => {
    pause();
    listeners.clear();
    playListeners.clear();
  };

  return {
    getSec,
    getSnapshot,
    getPlaying,
    getPlaybackRate,
    setSec,
    setDuration,
    setPlaybackRate,
    play,
    pause,
    togglePlay,
    subscribe,
    subscribePlaying,
    reset,
    dispose,
  };
}

export function usePlayheadSec(store) {
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
}

export function usePlayheadPlaying(store) {
  return useSyncExternalStore(
    store.subscribePlaying || (() => () => {}),
    store.getPlaying || (() => false),
    store.getPlaying || (() => false),
  );
}
