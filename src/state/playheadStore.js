/**
 * 造物 ZaoWu 瞬态播放头 Store（零外部依赖，兼容 React useSyncExternalStore）。
 *
 * Adapted from:
 * - nexu-io/opentv (Apache-2.0): web/src/components/workbenches/videoeditor/playhead.ts
 * Modifications for ZaoWu:
 * - Zero-dependency implementation using native Set + useSyncExternalStore,
 *   allowing high-frequency scrubbing without re-rendering parent canvas or track lists.
 */

import { useSyncExternalStore } from 'react';

function sanitizeSec(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Object.is(num, -0) ? 0 : num;
}

export function createPlayheadStore(initialSec = 0) {
  let currentSec = sanitizeSec(initialSec);
  const listeners = new Set();

  const getSec = () => currentSec;
  const getSnapshot = () => currentSec;

  const setSec = (nextSec) => {
    const clamped = sanitizeSec(nextSec);
    if (Object.is(clamped, currentSec)) return;
    currentSec = clamped;
    listeners.forEach((listener) => {
      listener();
    });
  };

  const subscribe = (listener) => {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const reset = (nextSec = 0) => {
    setSec(nextSec);
  };

  return {
    getSec,
    getSnapshot,
    setSec,
    subscribe,
    reset,
  };
}

export function usePlayheadSec(store) {
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
}
