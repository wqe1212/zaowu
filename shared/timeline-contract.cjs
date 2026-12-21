'use strict';
/**
 * 造物 ZaoWu 多轨时间线与瞬态播放头冻结契约（Single Source of Truth）。
 *
 * Adapted from:
 * - nexu-io/opentv (Apache-2.0): shared/types.ts (EditorTimelineState / Clip / Subtitle)
 *   and web/src/components/workbenches/videoeditor/timelinePreflight.ts.
 * Modifications for ZaoWu:
 * - CommonJS dual-runtime (Node + Vite) schema with CommandBus transaction action IDs
 *   and interoperability mapping to shared/editorial-interchange.cjs.
 */

const TIMELINE_TRACK_KINDS = Object.freeze(['video', 'audio', 'voice', 'subtitle']);

const DEFAULT_TIMELINE_FPS = 24;
const DEFAULT_TIMELINE_PX_PER_SEC = 48;
const MIN_TIMELINE_PX_PER_SEC = 8;
const MAX_TIMELINE_PX_PER_SEC = 240;
const MIN_CLIP_DURATION_SEC = 0.2;

const TIMELINE_COMMAND_IDS = Object.freeze({
  GET: 'timeline.get',
  MUTATE: 'timeline.mutate',
  SPLIT_CLIP: 'timeline.splitClip',
  DELETE_CLIP: 'timeline.deleteClip',
  TRIM_CLIP: 'timeline.trimClip',
  RIPPLE_COMPACT: 'timeline.rippleCompact',
  PREFLIGHT: 'timeline.preflight',
  EXPORT: 'timeline.export',
});

function createEmptyTimelineState({ projectId = '', fps = DEFAULT_TIMELINE_FPS } = {}) {
  return {
    version: 1,
    projectId: String(projectId || ''),
    fps: Math.max(12, Math.min(60, Number(fps) || DEFAULT_TIMELINE_FPS)),
    burnSubtitles: true,
    clips: [],
    subtitles: [],
    updatedAt: new Date().toISOString(),
  };
}

function normalizeTimelineClip(raw = {}, idx = 0) {
  const track = TIMELINE_TRACK_KINDS.includes(raw.track) ? raw.track : 'video';
  const startSec = Math.max(0, Number(raw.startSec) || 0);
  const durationSec = Math.max(MIN_CLIP_DURATION_SEC, Number(raw.durationSec) || 3);
  const trimStartSec = Math.max(0, Number(raw.trimStartSec) || 0);
  return {
    id: String(raw.id || `clip_${idx + 1}`),
    track,
    label: String(raw.label || raw.title || `镜头 ${idx + 1}`),
    assetPath: String(raw.assetPath || ''),
    sourceProjectId: String(raw.sourceProjectId || ''),
    nodeId: String(raw.nodeId || ''),
    startSec: Number(startSec.toFixed(4)),
    durationSec: Number(durationSec.toFixed(4)),
    trimStartSec: Number(trimStartSec.toFixed(4)),
    volume: raw.volume === undefined ? 1 : Math.max(0, Math.min(2, Number(raw.volume) || 0)),
    muted: Boolean(raw.muted),
    transition: raw.transition ? String(raw.transition) : '',
    filter: raw.filter ? String(raw.filter) : '',
  };
}

function normalizeTimelineSubtitle(raw = {}, idx = 0) {
  const startSec = Math.max(0, Number(raw.startSec) || 0);
  const endSec = Math.max(startSec + 0.2, Number(raw.endSec) || startSec + 2.5);
  return {
    id: String(raw.id || `sub_${idx + 1}`),
    startSec: Number(startSec.toFixed(4)),
    endSec: Number(endSec.toFixed(4)),
    text: String(raw.text || '').trim(),
    speaker: String(raw.speaker || '').trim(),
  };
}

function normalizeTimelineState(raw = {}) {
  const base = createEmptyTimelineState({
    projectId: raw?.projectId || '',
    fps: raw?.fps || DEFAULT_TIMELINE_FPS,
  });
  return {
    ...base,
    burnSubtitles: raw?.burnSubtitles !== false,
    clips: Array.isArray(raw?.clips) ? raw.clips.map(normalizeTimelineClip) : [],
    subtitles: Array.isArray(raw?.subtitles) ? raw.subtitles.map(normalizeTimelineSubtitle) : [],
    updatedAt: String(raw?.updatedAt || base.updatedAt),
  };
}

module.exports = {
  TIMELINE_TRACK_KINDS,
  DEFAULT_TIMELINE_FPS,
  DEFAULT_TIMELINE_PX_PER_SEC,
  MIN_TIMELINE_PX_PER_SEC,
  MAX_TIMELINE_PX_PER_SEC,
  MIN_CLIP_DURATION_SEC,
  TIMELINE_COMMAND_IDS,
  createEmptyTimelineState,
  normalizeTimelineClip,
  normalizeTimelineSubtitle,
  normalizeTimelineState,
};
