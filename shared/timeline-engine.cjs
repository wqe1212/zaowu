'use strict';
/**
 * 造物 ZaoWu 多轨时间线纯核引擎（浏览器 / Node.js 双端同构，零 Node 专属 API）。
 *
 * Adapted from:
 * - nexu-io/opentv (Apache-2.0):
 *   - web/src/components/workbenches/videoeditor/timelineUtils.ts
 *   - web/src/components/workbenches/videoeditor/timelinePreflight.ts
 * Modifications for ZaoWu:
 * - CommonJS dual-runtime module aligned with shared/timeline-contract.cjs
 *   and interoperable with shared/editorial-interchange.cjs.
 */

const {
  DEFAULT_TIMELINE_FPS,
  DEFAULT_TIMELINE_PX_PER_SEC,
  MIN_TIMELINE_PX_PER_SEC,
  MAX_TIMELINE_PX_PER_SEC,
  MIN_CLIP_DURATION_SEC,
  normalizeTimelineState,
} = require('./timeline-contract.cjs');
const {
  documentToTimelineIR,
} = require('./editorial-interchange.cjs');

const PREFLIGHT_BATCH_SIZE = 8;

function clampNum(v, min, max) {
  const num = Number(v);
  if (!Number.isFinite(num)) return min;
  if (num < min) return min;
  if (num > max) return max;
  return num;
}

function roundSec(v) {
  const num = Number(v);
  if (!Number.isFinite(num)) return 0;
  const rounded = Math.round(num * 10000) / 10000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function computeActualContentEndSec(timeline) {
  if (!timeline || typeof timeline !== 'object') return 0;
  let end = 0;
  const clips = Array.isArray(timeline.clips) ? timeline.clips : [];
  for (let i = 0; i < clips.length; i += 1) {
    const c = clips[i];
    if (!c) continue;
    const clipEnd = (Number(c.startSec) || 0) + (Number(c.durationSec) || 0);
    if (clipEnd > end) end = clipEnd;
  }
  const subtitles = Array.isArray(timeline.subtitles) ? timeline.subtitles : [];
  for (let i = 0; i < subtitles.length; i += 1) {
    const s = subtitles[i];
    if (!s) continue;
    const subEnd = Number(s.endSec) || 0;
    if (subEnd > end) end = subEnd;
  }
  return roundSec(Math.max(0, end));
}

function computeTimelineDuration(timeline) {
  return Math.max(10, computeActualContentEndSec(timeline));
}

function computeRulerTickStep(pxPerSec) {
  const pps = Math.max(MIN_TIMELINE_PX_PER_SEC, Number(pxPerSec) || DEFAULT_TIMELINE_PX_PER_SEC);
  if (pps >= 160) return { majorSec: 0.5, minorDivisions: 5 };
  if (pps >= 80) return { majorSec: 1, minorDivisions: 5 };
  if (pps >= 40) return { majorSec: 2, minorDivisions: 4 };
  if (pps >= 20) return { majorSec: 5, minorDivisions: 5 };
  if (pps >= 10) return { majorSec: 10, minorDivisions: 5 };
  return { majorSec: 15, minorDivisions: 3 };
}

function computeZoomedPxPerSec(current, factor) {
  const cur = clampNum(current, MIN_TIMELINE_PX_PER_SEC, MAX_TIMELINE_PX_PER_SEC);
  const f = Number(factor);
  if (!Number.isFinite(f) || f <= 0) return cur;
  const next = clampNum(cur * f, MIN_TIMELINE_PX_PER_SEC, MAX_TIMELINE_PX_PER_SEC);
  return Math.round(next * 10) / 10;
}

function computeFitPxPerSec(durationSec, availWidthPx) {
  const dur = Number(durationSec);
  const width = Number(availWidthPx);
  if (!Number.isFinite(dur) || dur <= 0 || !Number.isFinite(width) || width <= 0) {
    return DEFAULT_TIMELINE_PX_PER_SEC;
  }
  const usableWidth = Math.max(120, width - 24);
  const raw = usableWidth / Math.max(1, dur);
  return Math.round(clampNum(raw, MIN_TIMELINE_PX_PER_SEC, MAX_TIMELINE_PX_PER_SEC) * 10) / 10;
}

function formatTimecode(sec, fps = DEFAULT_TIMELINE_FPS) {
  const numericFps = Number(fps);
  const safeFps = Math.max(1, Math.round(Number.isFinite(numericFps) && numericFps > 0 ? numericFps : DEFAULT_TIMELINE_FPS));
  const numericSec = Number(sec);
  const safeSec = Number.isFinite(numericSec) && numericSec > 0 ? numericSec : 0;
  const totalFrames = Math.round(safeSec * safeFps);
  const ff = totalFrames % safeFps;
  const totalSeconds = Math.floor(totalFrames / safeFps);
  const ss = totalSeconds % 60;
  const mm = Math.floor(totalSeconds / 60);
  const pad2 = (n) => String(n).padStart(2, '0');
  return `${pad2(mm)}:${pad2(ss)}:${pad2(ff)}`;
}

function formatRulerTime(sec, majorSec = 1) {
  const safeSec = Math.max(0, Number(sec) || 0);
  const mm = Math.floor(safeSec / 60);
  const ss = Math.floor(safeSec % 60);
  const pad2 = (n) => String(n).padStart(2, '0');
  if (majorSec < 1) {
    const tenths = Math.round((safeSec - Math.floor(safeSec)) * 10) % 10;
    return `${pad2(mm)}:${pad2(ss)}.${tenths}`;
  }
  return `${pad2(mm)}:${pad2(ss)}`;
}

function snapTimeSec(targetSec, clips, excludeClipId, thresholdSec = 0.2) {
  const raw = Math.max(0, Number(targetSec) || 0);
  const threshold = Math.max(0, Number(thresholdSec) || 0);
  if (threshold === 0) return roundSec(raw);

  const list = Array.isArray(clips) ? clips : [];
  let best = raw;
  let bestDist = threshold;

  if (Math.abs(raw) <= bestDist) {
    best = 0;
    bestDist = Math.abs(raw);
  }

  for (let i = 0; i < list.length; i += 1) {
    const c = list[i];
    if (!c || (excludeClipId && c.id === excludeClipId)) continue;
    const start = Math.max(0, Number(c.startSec) || 0);
    const end = roundSec(start + Math.max(0, Number(c.durationSec) || 0));
    const startDist = Math.abs(raw - start);
    if (startDist <= bestDist) {
      best = start;
      bestDist = startDist;
    }
    const endDist = Math.abs(raw - end);
    if (endDist <= bestDist) {
      best = end;
      bestDist = endDist;
    }
  }
  return roundSec(Math.max(0, best));
}

function isSplittableAt(clip, timeSec) {
  if (!clip) return false;
  const start = Number(clip.startSec) || 0;
  const dur = Number(clip.durationSec) || 0;
  const end = start + dur;
  return (timeSec - start >= MIN_CLIP_DURATION_SEC - 1e-6)
    && (end - timeSec >= MIN_CLIP_DURATION_SEC - 1e-6);
}

function findSplittableClipAtTime(timeline, timeSec, track) {
  const clips = Array.isArray(timeline?.clips) ? timeline.clips : [];
  const t = Number(timeSec);
  if (!Number.isFinite(t)) return null;

  const candidates = clips.filter((c) => {
    if (!c) return false;
    if (track && c.track !== track) return false;
    return isSplittableAt(c, t);
  });

  if (candidates.length === 0) return null;
  if (!track) {
    const videoHit = candidates.find((c) => c.track === 'video');
    if (videoHit) return videoHit;
  }
  candidates.sort((a, b) => (Number(a.startSec) || 0) - (Number(b.startSec) || 0));
  return candidates[0];
}

function generateSplitClipId(baseId, existingIds) {
  let index = 2;
  let candidate = `${baseId}_s${index}`;
  while (existingIds.has(candidate)) {
    index += 1;
    candidate = `${baseId}_s${index}`;
  }
  return candidate;
}

function splitClipAtTime(timeline, clipId, splitSec) {
  if (!timeline || !Array.isArray(timeline.clips)) return timeline;
  const targetIdx = timeline.clips.findIndex((c) => c && c.id === clipId);
  if (targetIdx < 0) return timeline;

  const clip = timeline.clips[targetIdx];
  const t = roundSec(splitSec);
  if (!isSplittableAt(clip, t)) return timeline;

  const leftDuration = roundSec(t - (Number(clip.startSec) || 0));
  const rightDuration = roundSec((Number(clip.startSec) || 0) + (Number(clip.durationSec) || 0) - t);
  const existingIds = new Set(timeline.clips.map((c) => c && c.id));
  const rightId = generateSplitClipId(clip.id, existingIds);

  const leftClip = {
    ...clip,
    durationSec: leftDuration,
  };
  const rightClip = {
    ...clip,
    id: rightId,
    startSec: t,
    durationSec: rightDuration,
    trimStartSec: roundSec((Number(clip.trimStartSec) || 0) + leftDuration),
    transition: '',
  };

  const nextClips = timeline.clips.slice();
  nextClips.splice(targetIdx, 1, leftClip, rightClip);

  return {
    ...timeline,
    clips: nextClips,
  };
}

function rippleCompactVideoTrack(timeline) {
  if (!timeline || !Array.isArray(timeline.clips)) return timeline;

  const videoIndices = [];
  for (let i = 0; i < timeline.clips.length; i += 1) {
    if (timeline.clips[i] && timeline.clips[i].track === 'video') {
      videoIndices.push(timeline.clips[i]);
    }
  }
  if (videoIndices.length === 0) return { ...timeline, clips: timeline.clips.slice() };

  const sortedVideos = videoIndices
    .slice()
    .sort((a, b) => (Number(a.startSec) || 0) - (Number(b.startSec) || 0));

  const compactedMap = new Map();
  let cursor = 0;
  for (let i = 0; i < sortedVideos.length; i += 1) {
    const clip = sortedVideos[i];
    const startSec = roundSec(cursor);
    compactedMap.set(clip.id, { ...clip, startSec });
    cursor = roundSec(cursor + Math.max(0, Number(clip.durationSec) || 0));
  }

  const nextClips = timeline.clips.map((c) => (
    c && c.track === 'video' && compactedMap.has(c.id) ? compactedMap.get(c.id) : c
  ));

  return {
    ...timeline,
    clips: nextClips,
  };
}

function deleteClipFromTimeline(timeline, clipId, options = {}) {
  if (!timeline || !Array.isArray(timeline.clips)) return timeline;
  const ripple = Boolean(options && options.ripple);
  const nextClips = timeline.clips.filter((c) => c && c.id !== clipId);
  const next = {
    ...timeline,
    clips: nextClips,
  };
  return ripple ? rippleCompactVideoTrack(next) : next;
}

function timelineSourceKey(projectId, clip) {
  const owner = (clip && clip.sourceProjectId) || projectId || '';
  const assetPath = (clip && clip.assetPath) || '';
  return JSON.stringify([owner, assetPath]);
}

async function checkTimelineSources(projectId, timeline, existsFn, signal) {
  const clips = Array.isArray(timeline?.clips) ? timeline.clips : [];
  const sourceKey = (clip) => timelineSourceKey(projectId, clip);
  const missing = new Set();
  const sources = Array.from(new Map(clips.map((clip) => [sourceKey(clip), clip])).entries());

  // 严格沿用 OpenTV：长工程同样限制并发检查批次上限为 8。
  for (let i = 0; i < sources.length; i += PREFLIGHT_BATCH_SIZE) {
    if (signal && typeof signal.throwIfAborted === 'function') {
      signal.throwIfAborted();
    }
    const batch = sources.slice(i, i + PREFLIGHT_BATCH_SIZE);
    await Promise.all(batch.map(async ([key, clip]) => {
      const owner = clip.sourceProjectId || projectId;
      if (!owner || !clip.assetPath) {
        missing.add(key);
        return;
      }
      const exists = await existsFn(owner, clip.assetPath, signal);
      if (!exists) missing.add(key);
    }));
  }

  if (signal && typeof signal.throwIfAborted === 'function') {
    signal.throwIfAborted();
  }

  const affected = clips
    .filter((c) => (c.track === 'video' || !c.muted) && missing.has(sourceKey(c)))
    .sort((a, b) => (Number(a.startSec) || 0) - (Number(b.startSec) || 0));

  return { missing, affected };
}

function missingClipMessage(affected, fps = DEFAULT_TIMELINE_FPS, isZh = true) {
  if (!Array.isArray(affected) || affected.length === 0) return '';
  const first = affected[0];
  const time = formatTimecode(first.startSec, fps);
  return isZh
    ? `${affected.length} 个片段缺少素材，首个是 ${time} 的「${first.label}」（${first.assetPath}）`
    : `Missing media for ${affected.length} ${affected.length === 1 ? 'clip' : 'clips'}. First at ${time} · “${first.label}” (${first.assetPath}).`;
}

function timelineToEditorialDoc(timeline) {
  const state = normalizeTimelineState(timeline || {});
  const videoClips = state.clips
    .filter((c) => c.track === 'video')
    .slice()
    .sort((a, b) => a.startSec - b.startSec);
  const audioClips = state.clips
    .filter((c) => c.track === 'audio' || c.track === 'voice')
    .slice()
    .sort((a, b) => a.startSec - b.startSec);

  const nodes = [];
  const edges = [];

  for (let i = 0; i < videoClips.length; i += 1) {
    const clip = videoClips[i];
    nodes.push({
      id: clip.id,
      type: 'video',
      position: { x: i * 240, y: 0 },
      data: {
        title: clip.label,
        label: clip.label,
        videoPath: clip.assetPath,
        src: clip.assetPath,
        sourceProjectId: clip.sourceProjectId,
        nodeId: clip.nodeId,
        track: clip.track,
        startSec: clip.startSec,
        durationSec: clip.durationSec,
        inSec: clip.trimStartSec,
        trimStartSec: clip.trimStartSec,
        volume: clip.volume,
        muted: clip.muted,
        transition: clip.transition,
        filter: clip.filter,
      },
    });
    if (i > 0) {
      edges.push({
        id: `e_${videoClips[i - 1].id}_${clip.id}`,
        source: videoClips[i - 1].id,
        target: clip.id,
      });
    }
  }

  for (let i = 0; i < audioClips.length; i += 1) {
    const clip = audioClips[i];
    nodes.push({
      id: clip.id,
      type: 'audio',
      position: { x: i * 240, y: 180 },
      data: {
        title: clip.label,
        label: clip.label,
        audioPath: clip.assetPath,
        voicePath: clip.track === 'voice' ? clip.assetPath : '',
        src: clip.assetPath,
        sourceProjectId: clip.sourceProjectId,
        nodeId: clip.nodeId,
        track: clip.track,
        startSec: clip.startSec,
        durationSec: clip.durationSec,
        inSec: clip.trimStartSec,
        trimStartSec: clip.trimStartSec,
        volume: clip.volume,
        muted: clip.muted,
        transition: clip.transition,
        filter: clip.filter,
      },
    });
  }

  const shots = {};
  if (state.subtitles.length > 0) {
    const anchorShotId = videoClips[0]?.id || 'shot_subtitles';
    const anchorStart = videoClips[0]?.startSec || 0;
    shots[anchorShotId] = {
      id: anchorShotId,
      layers: state.subtitles.map((sub) => ({
        id: sub.id,
        kind: 'text',
        text: sub.text,
        speaker: sub.speaker,
        startSec: roundSec(sub.startSec - anchorStart),
        durationSec: roundSec(Math.max(MIN_CLIP_DURATION_SEC, sub.endSec - sub.startSec)),
      })),
    };
  }

  return {
    docId: state.projectId || 'doc_default',
    title: state.projectId || 'ZAOWU_TIMELINE',
    fps: state.fps,
    burnSubtitles: state.burnSubtitles,
    canvas: { nodes, edges },
    shots,
  };
}

function editorialDocToTimeline(doc) {
  const safeDoc = doc && typeof doc === 'object' ? doc : {};
  const isTimelineIR = Array.isArray(safeDoc.tracks);
  const ir = isTimelineIR ? safeDoc : documentToTimelineIR(safeDoc, { fps: safeDoc.fps });

  const nodeMetaMap = new Map();
  const rawNodes = Array.isArray(safeDoc.canvas?.nodes) ? safeDoc.canvas.nodes : [];
  for (let i = 0; i < rawNodes.length; i += 1) {
    const n = rawNodes[i];
    if (n && n.id) nodeMetaMap.set(String(n.id), n.data || {});
  }

  const layerMetaMap = new Map();
  const shots = safeDoc.shots && typeof safeDoc.shots === 'object' ? safeDoc.shots : {};
  const shotKeys = Object.keys(shots);
  for (let i = 0; i < shotKeys.length; i += 1) {
    const shot = shots[shotKeys[i]];
    const layers = Array.isArray(shot?.layers) ? shot.layers : [];
    for (let j = 0; j < layers.length; j += 1) {
      const layer = layers[j];
      if (layer && layer.id) layerMetaMap.set(String(layer.id), layer);
    }
  }

  const clips = [];
  const subtitles = [];
  const tracks = Array.isArray(ir.tracks) ? ir.tracks : [];

  for (let i = 0; i < tracks.length; i += 1) {
    const track = tracks[i];
    const kind = String(track?.kind || '').toLowerCase();
    const trackClips = Array.isArray(track?.clips) ? track.clips : [];

    for (let j = 0; j < trackClips.length; j += 1) {
      const item = trackClips[j];
      if (!item) continue;

      if (kind === 'text') {
        const meta = layerMetaMap.get(String(item.id)) || {};
        subtitles.push({
          id: item.id,
          startSec: roundSec(item.startSec),
          endSec: roundSec((Number(item.startSec) || 0) + Math.max(MIN_CLIP_DURATION_SEC, Number(item.durationSec) || 0)),
          text: String(item.text || item.name || ''),
          speaker: String(meta.speaker || ''),
        });
        continue;
      }

      const meta = nodeMetaMap.get(String(item.id)) || {};
      const resolvedTrack = meta.track
        || (kind === 'audio' ? (meta.voicePath ? 'voice' : 'audio') : 'video');
      clips.push({
        id: item.id,
        track: resolvedTrack,
        label: String(meta.label || item.name || item.id),
        assetPath: String(item.src || ''),
        sourceProjectId: String(meta.sourceProjectId || ''),
        nodeId: String(meta.nodeId || ''),
        startSec: roundSec(meta.startSec !== undefined ? meta.startSec : item.startSec),
        durationSec: roundSec(item.durationSec),
        trimStartSec: roundSec(meta.trimStartSec !== undefined ? meta.trimStartSec : item.inSec),
        volume: meta.volume === undefined ? 1 : meta.volume,
        muted: Boolean(meta.muted),
        transition: meta.transition ? String(meta.transition) : '',
        filter: meta.filter ? String(meta.filter) : '',
      });
    }
  }

  return normalizeTimelineState({
    projectId: ir.docId === 'doc_default' ? '' : (ir.docId || ''),
    fps: ir.fps || DEFAULT_TIMELINE_FPS,
    burnSubtitles: safeDoc.burnSubtitles !== false,
    clips,
    subtitles,
  });
}

module.exports = {
  clampNum,
  roundSec,
  computeActualContentEndSec,
  computeTimelineDuration,
  computeRulerTickStep,
  computeZoomedPxPerSec,
  computeFitPxPerSec,
  formatTimecode,
  formatRulerTime,
  snapTimeSec,
  findSplittableClipAtTime,
  splitClipAtTime,
  rippleCompactVideoTrack,
  deleteClipFromTimeline,
  timelineSourceKey,
  checkTimelineSources,
  missingClipMessage,
  timelineToEditorialDoc,
  editorialDocToTimeline,
};
