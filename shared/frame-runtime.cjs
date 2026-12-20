'use strict';
/**
 * 造物 ZaoWu 确定性帧函数与实时播放器分离运行时（Frame Runtime Core）。
 *
 * 设计原则：
 * 1. 100% 浏览器（Vite/React）与 Node.js 同构兼容，零 Node 专属依赖、零外部依赖；
 * 2. 实时播放（LivePlayerController）与离线编码（buildOfflineFrameManifest）共享同一 Timeline IR 与纯函数求值器 evaluateFrame；
 * 3. 基于规范化精度与 ./document-graph.cjs 的 computeEntityHash，保证跨端逐帧确定性。
 */

const { computeEntityHash } = require('./document-graph.cjs');

const DEFAULT_FPS = 24;
const DEFAULT_WIDTH = 1920;
const DEFAULT_HEIGHT = 1080;
const TIME_EPSILON = 1e-9;

const DEFAULT_CLIP_PROPS = Object.freeze({
  x: 0,
  y: 0,
  scale: 1,
  opacity: 1,
  rotation: 0,
});

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function roundTimeSec(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const rounded = Number(num.toFixed(6));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function toFiniteNumber(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizePlainData(value, seen = new WeakSet()) {
  if (value === null) return null;
  const t = typeof value;
  if (t === 'undefined' || t === 'function' || t === 'symbol') return undefined;
  if (t === 'boolean' || t === 'string') return value;
  if (t === 'number') {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  if (seen.has(value)) return undefined;
  if (Array.isArray(value)) {
    seen.add(value);
    const out = [];
    for (let i = 0; i < value.length; i += 1) {
      const item = sanitizePlainData(value[i], seen);
      out.push(item === undefined ? null : item);
    }
    seen.delete(value);
    return out;
  }
  if (!isPlainObject(value)) return undefined;
  seen.add(value);
  const out = {};
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    const v = sanitizePlainData(value[k], seen);
    if (v !== undefined) {
      out[k] = v;
    }
  }
  seen.delete(value);
  return out;
}

const EASINGS = Object.freeze({
  linear(t) {
    return clamp(toFiniteNumber(t, 0), 0, 1);
  },
  easeInOutCubic(t) {
    const x = clamp(toFiniteNumber(t, 0), 0, 1);
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    return x < 0.5
      ? 4 * x * x * x
      : 1 - Math.pow(-2 * x + 2, 3) / 2;
  },
  easeOutCubic(t) {
    const x = clamp(toFiniteNumber(t, 0), 0, 1);
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    return 1 - Math.pow(1 - x, 3);
  },
  easeOutBack(t) {
    const x = clamp(toFiniteNumber(t, 0), 0, 1);
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  },
});

function resolveEasingName(name) {
  if (typeof name === 'string' && Object.prototype.hasOwnProperty.call(EASINGS, name)) {
    return name;
  }
  return 'linear';
}

function normalizeKeyframes(rawKeyframes) {
  const out = {};
  if (!isPlainObject(rawKeyframes)) return out;

  const propNames = Object.keys(rawKeyframes);
  for (let i = 0; i < propNames.length; i += 1) {
    const prop = propNames[i];
    const list = rawKeyframes[prop];
    if (!Array.isArray(list)) continue;

    const normalizedList = [];
    for (let j = 0; j < list.length; j += 1) {
      const kf = list[j];
      if (!isPlainObject(kf)) continue;
      const timeSec = roundTimeSec(Math.max(0, toFiniteNumber(kf.timeSec, 0)));
      const value = typeof kf.value === 'number'
        ? (Number.isFinite(kf.value) ? kf.value : 0)
        : sanitizePlainData(kf.value);
      if (value === undefined) continue;
      normalizedList.push({
        timeSec,
        value,
        easing: resolveEasingName(kf.easing),
      });
    }

    normalizedList.sort((a, b) => a.timeSec - b.timeSec);
    out[prop] = normalizedList;
  }

  return out;
}

function normalizeClip(rawClip, trackId, clipIndex) {
  const safe = isPlainObject(rawClip) ? sanitizePlainData(rawClip) : {};
  const id = String(safe.id || `${trackId}_clip_${clipIndex}`).trim() || `${trackId}_clip_${clipIndex}`;
  const startSec = roundTimeSec(Math.max(0, toFiniteNumber(safe.startSec, 0)));
  const durationSec = roundTimeSec(Math.max(0, toFiniteNumber(safe.durationSec, 0)));
  const keyframes = normalizeKeyframes(safe.keyframes);
  const props = isPlainObject(safe.props) ? Object.assign({}, safe.props) : {};

  const clip = Object.assign({}, safe, {
    id,
    startSec,
    durationSec,
    keyframes,
    props,
  });

  return clip;
}

function normalizeTrack(rawTrack, trackIndex) {
  const safe = isPlainObject(rawTrack) ? sanitizePlainData(rawTrack) : {};
  const id = String(safe.id || `track_${trackIndex}`).trim() || `track_${trackIndex}`;
  const kind = typeof safe.kind === 'string' && safe.kind.trim() ? safe.kind.trim() : 'video';
  const rawClips = Array.isArray(safe.clips) ? safe.clips : [];
  const clips = [];

  for (let i = 0; i < rawClips.length; i += 1) {
    if (!isPlainObject(rawClips[i])) continue;
    clips.push(normalizeClip(rawClips[i], id, clips.length));
  }

  return Object.assign({}, safe, {
    id,
    kind,
    clips,
  });
}

function normalizeTimelineIR(raw) {
  const safe = isPlainObject(raw) ? sanitizePlainData(raw) : {};
  const id = String(safe.id || 'timeline_default').trim() || 'timeline_default';

  const rawFps = toFiniteNumber(safe.fps, DEFAULT_FPS);
  const fps = rawFps > 0 ? Math.max(1, Math.round(rawFps)) : DEFAULT_FPS;

  const rawWidth = toFiniteNumber(safe.width, DEFAULT_WIDTH);
  const width = rawWidth > 0 ? Math.round(rawWidth) : DEFAULT_WIDTH;

  const rawHeight = toFiniteNumber(safe.height, DEFAULT_HEIGHT);
  const height = rawHeight > 0 ? Math.round(rawHeight) : DEFAULT_HEIGHT;

  const rawTracks = Array.isArray(safe.tracks) ? safe.tracks : [];
  const tracks = [];
  let maxEndSec = 0;

  for (let i = 0; i < rawTracks.length; i += 1) {
    if (!isPlainObject(rawTracks[i])) continue;
    const track = normalizeTrack(rawTracks[i], tracks.length);
    tracks.push(track);
    for (let j = 0; j < track.clips.length; j += 1) {
      const clip = track.clips[j];
      const clipEnd = roundTimeSec(clip.startSec + clip.durationSec);
      if (clipEnd > maxEndSec) {
        maxEndSec = clipEnd;
      }
    }
  }

  const explicitDuration = toFiniteNumber(safe.durationSec, 0);
  const durationSec = roundTimeSec(Math.max(maxEndSec, Math.max(0, explicitDuration)));
  const totalFrames = Math.max(0, Math.ceil(roundTimeSec(durationSec * fps)));
  const tokens = isPlainObject(safe.tokens) ? safe.tokens : {};

  return {
    id,
    fps,
    width,
    height,
    durationSec,
    totalFrames,
    tracks,
    tokens,
  };
}

function isNormalizedTimelineIR(ir) {
  return Boolean(
    isPlainObject(ir) &&
    typeof ir.id === 'string' &&
    Number.isInteger(ir.fps) && ir.fps > 0 &&
    Number.isFinite(ir.width) &&
    Number.isFinite(ir.height) &&
    Number.isFinite(ir.durationSec) &&
    Number.isInteger(ir.totalFrames) &&
    Array.isArray(ir.tracks) &&
    isPlainObject(ir.tokens)
  );
}

function ensureTimelineIR(timelineIR) {
  return isNormalizedTimelineIR(timelineIR) ? timelineIR : normalizeTimelineIR(timelineIR);
}

function interpolatePropertyKeyframes(frames, localTimeSec) {
  if (!Array.isArray(frames) || frames.length === 0) {
    return undefined;
  }

  if (localTimeSec <= frames[0].timeSec) {
    return frames[0].value;
  }

  const last = frames[frames.length - 1];
  if (localTimeSec >= last.timeSec) {
    return last.value;
  }

  for (let i = 0; i < frames.length - 1; i += 1) {
    const prev = frames[i];
    const next = frames[i + 1];
    if (localTimeSec >= prev.timeSec && localTimeSec <= next.timeSec) {
      const span = next.timeSec - prev.timeSec;
      if (span <= 0) {
        return next.value;
      }
      const rawT = clamp((localTimeSec - prev.timeSec) / span, 0, 1);
      if (typeof prev.value === 'number' && typeof next.value === 'number') {
        const easingName = resolveEasingName(next.easing || prev.easing);
        const easingFn = EASINGS[easingName] || EASINGS.linear;
        const easedT = easingFn(rawT);
        return prev.value + (next.value - prev.value) * easedT;
      }
      return rawT >= 1 ? next.value : prev.value;
    }
  }

  return last.value;
}

function evaluateClipProps(clip, localTimeSec) {
  const props = Object.assign({}, DEFAULT_CLIP_PROPS, isPlainObject(clip.props) ? clip.props : {});
  const keyframes = isPlainObject(clip.keyframes) ? clip.keyframes : {};
  const propNames = Object.keys(keyframes);

  for (let i = 0; i < propNames.length; i += 1) {
    const propName = propNames[i];
    const frames = keyframes[propName];
    const evaluated = interpolatePropertyKeyframes(frames, localTimeSec);
    if (evaluated !== undefined) {
      props[propName] = evaluated;
    }
  }

  return props;
}

function evaluateFrame(timelineIR, frameIndex) {
  const ir = ensureTimelineIR(timelineIR);
  const maxFrameIndex = Math.max(0, ir.totalFrames - 1);
  const rawIdx = Number.isFinite(Number(frameIndex)) ? Math.floor(Number(frameIndex)) : 0;
  const idx = clamp(rawIdx, 0, maxFrameIndex);
  const timeSec = roundTimeSec(idx / ir.fps);
  const activeClips = [];

  for (let i = 0; i < ir.tracks.length; i += 1) {
    const track = ir.tracks[i];
    const clips = Array.isArray(track.clips) ? track.clips : [];
    for (let j = 0; j < clips.length; j += 1) {
      const clip = clips[j];
      if (!clip || clip.durationSec <= 0) continue;
      const startSec = roundTimeSec(clip.startSec);
      const endSec = roundTimeSec(clip.startSec + clip.durationSec);
      if (startSec <= timeSec && timeSec < endSec) {
        const localTimeSec = roundTimeSec(Math.max(0, timeSec - startSec));
        const localProgress = clamp(localTimeSec / clip.durationSec, 0, 1);
        const activeClip = {
          clipId: clip.id,
          trackId: track.id,
          trackKind: track.kind,
          startSec,
          durationSec: clip.durationSec,
          localTimeSec,
          localProgress: roundTimeSec(localProgress),
          props: evaluateClipProps(clip, localTimeSec),
        };
        if (typeof clip.title === 'string') activeClip.title = clip.title;
        if (typeof clip.src === 'string') activeClip.src = clip.src;
        if (typeof clip.text === 'string') activeClip.text = clip.text;
        activeClips.push(activeClip);
      }
    }
  }

  return {
    frameIndex: idx,
    timeSec,
    fps: ir.fps,
    width: ir.width,
    height: ir.height,
    activeClips,
  };
}

function defaultNow() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function createDefaultRaf(nowFn) {
  if (typeof globalThis !== 'undefined' && typeof globalThis.requestAnimationFrame === 'function') {
    return (cb) => globalThis.requestAnimationFrame(cb);
  }
  return (cb) => setTimeout(() => cb(nowFn()), 16);
}

function createDefaultCaf() {
  if (typeof globalThis !== 'undefined' && typeof globalThis.cancelAnimationFrame === 'function') {
    return (id) => globalThis.cancelAnimationFrame(id);
  }
  return (id) => clearTimeout(id);
}

function createLivePlayerController(timelineIR, options = {}) {
  const ir = ensureTimelineIR(timelineIR);
  const opts = isPlainObject(options) ? options : {};
  const onFrame = typeof opts.onFrame === 'function' ? opts.onFrame : () => {};
  const now = typeof opts.now === 'function' ? opts.now : defaultNow;
  const raf = typeof opts.raf === 'function' ? opts.raf : createDefaultRaf(now);
  const caf = typeof opts.caf === 'function' ? opts.caf : createDefaultCaf();

  const maxFrameIndex = Math.max(0, ir.totalFrames - 1);

  let playing = false;
  let destroyed = false;
  let frameIndex = 0;
  let anchorFrameFloat = 0;
  let lastAnchorMs = 0;
  let playbackRate = toFiniteNumber(opts.playbackRate, 1) > 0 ? toFiniteNumber(opts.playbackRate, 1) : 1;
  let loop = Boolean(opts.loop);
  let rafId = null;

  function emitFrame(targetIdx) {
    onFrame(evaluateFrame(ir, targetIdx));
  }

  function cancelPendingRaf() {
    if (rafId !== null) {
      caf(rafId);
      rafId = null;
    }
  }

  function syncAnchorAt(currentMs) {
    if (!playing) return;
    const elapsedMs = Math.max(0, currentMs - lastAnchorMs);
    const deltaFrames = (elapsedMs / 1000) * playbackRate * ir.fps;
    anchorFrameFloat += deltaFrames;
    lastAnchorMs = currentMs;
  }

  function scheduleNextTick() {
    if (!playing || destroyed) return;
    rafId = raf(onTick);
  }

  function onTick() {
    rafId = null;
    if (!playing || destroyed) return;

    const currentMs = now();
    syncAnchorAt(currentMs);

    if (ir.totalFrames <= 1) {
      if (frameIndex !== 0) {
        frameIndex = 0;
        emitFrame(0);
      }
      if (!loop) {
        playing = false;
        anchorFrameFloat = 0;
        return;
      }
      anchorFrameFloat = 0;
      scheduleNextTick();
      return;
    }

    if (loop) {
      const wrappedFloat = ((anchorFrameFloat % ir.totalFrames) + ir.totalFrames) % ir.totalFrames;
      const nextFrame = clamp(Math.floor(wrappedFloat + TIME_EPSILON), 0, maxFrameIndex);
      anchorFrameFloat = wrappedFloat;
      if (nextFrame !== frameIndex) {
        frameIndex = nextFrame;
        emitFrame(frameIndex);
      }
      scheduleNextTick();
      return;
    }

    if (anchorFrameFloat >= maxFrameIndex - TIME_EPSILON) {
      anchorFrameFloat = maxFrameIndex;
      if (frameIndex !== maxFrameIndex) {
        frameIndex = maxFrameIndex;
        emitFrame(frameIndex);
      }
      playing = false;
      return;
    }

    const nextFrame = clamp(Math.floor(anchorFrameFloat + TIME_EPSILON), 0, maxFrameIndex);
    if (nextFrame !== frameIndex) {
      frameIndex = nextFrame;
      emitFrame(frameIndex);
    }
    scheduleNextTick();
  }

  function play() {
    if (destroyed || playing) return;
    if (!loop && maxFrameIndex > 0 && frameIndex >= maxFrameIndex) {
      frameIndex = 0;
      anchorFrameFloat = 0;
      emitFrame(0);
    } else {
      anchorFrameFloat = frameIndex;
    }
    playing = true;
    lastAnchorMs = now();
    scheduleNextTick();
  }

  function pause() {
    if (destroyed) return;
    if (!playing) {
      cancelPendingRaf();
      return;
    }
    cancelPendingRaf();
    playing = false;
    anchorFrameFloat = frameIndex;
  }

  function stop() {
    if (destroyed) return;
    cancelPendingRaf();
    playing = false;
    anchorFrameFloat = 0;
    lastAnchorMs = now();
    if (frameIndex !== 0) {
      frameIndex = 0;
      emitFrame(0);
    }
  }

  function seekFrame(targetFrame) {
    if (destroyed) return;
    const raw = Number.isFinite(Number(targetFrame)) ? Math.floor(Number(targetFrame)) : 0;
    const nextFrame = clamp(raw, 0, maxFrameIndex);
    frameIndex = nextFrame;
    anchorFrameFloat = nextFrame;
    lastAnchorMs = now();
    emitFrame(nextFrame);
  }

  function seekTime(sec) {
    const s = Math.max(0, toFiniteNumber(sec, 0));
    const targetFrame = Math.floor(s * ir.fps + TIME_EPSILON);
    seekFrame(targetFrame);
  }

  function setPlaybackRate(rate) {
    if (destroyed) return;
    const nextRate = Number(rate);
    if (!Number.isFinite(nextRate) || nextRate <= 0) {
      throw new RangeError('playbackRate 必须是正有限数字');
    }
    if (playing) {
      syncAnchorAt(now());
    }
    playbackRate = nextRate;
  }

  function setLoop(bool) {
    if (destroyed) return;
    loop = Boolean(bool);
  }

  function getState() {
    return {
      playing,
      frameIndex,
      timeSec: roundTimeSec(frameIndex / ir.fps),
      fps: ir.fps,
      totalFrames: ir.totalFrames,
      durationSec: ir.durationSec,
      playbackRate,
      loop,
      destroyed,
    };
  }

  function destroy() {
    if (destroyed) return;
    cancelPendingRaf();
    playing = false;
    destroyed = true;
  }

  return {
    play,
    pause,
    stop,
    seekFrame,
    seekTime,
    setPlaybackRate,
    setLoop,
    getState,
    destroy,
  };
}

function buildOfflineFrameManifest(timelineIR, options = {}) {
  const ir = ensureTimelineIR(timelineIR);
  const opts = isPlainObject(options) ? options : {};

  if (ir.totalFrames === 0) {
    return {
      id: ir.id,
      fps: ir.fps,
      width: ir.width,
      height: ir.height,
      startFrame: 0,
      endFrame: -1,
      totalFrames: 0,
      manifestHash: computeEntityHash([]),
      frames: [],
    };
  }

  const maxFrameIndex = ir.totalFrames - 1;
  const rawStart = opts.startFrame === undefined || opts.startFrame === null
    ? 0
    : Math.floor(toFiniteNumber(opts.startFrame, 0));
  const startFrame = clamp(rawStart, 0, maxFrameIndex);

  const rawEnd = opts.endFrame === undefined || opts.endFrame === null
    ? maxFrameIndex
    : Math.floor(toFiniteNumber(opts.endFrame, maxFrameIndex));
  const endFrame = clamp(rawEnd, 0, maxFrameIndex);

  const frames = [];
  if (endFrame >= startFrame) {
    for (let idx = startFrame; idx <= endFrame; idx += 1) {
      const frameDesc = evaluateFrame(ir, idx);
      const frameHash = computeEntityHash(frameDesc);
      frames.push(Object.assign({}, frameDesc, { frameHash }));
    }
  }

  const manifestHash = computeEntityHash(frames.map((f) => f.frameHash));

  return {
    id: ir.id,
    fps: ir.fps,
    width: ir.width,
    height: ir.height,
    startFrame,
    endFrame,
    totalFrames: ir.totalFrames,
    manifestHash,
    frames,
  };
}

module.exports = {
  EASINGS,
  normalizeTimelineIR,
  evaluateFrame,
  createLivePlayerController,
  buildOfflineFrameManifest,
};
