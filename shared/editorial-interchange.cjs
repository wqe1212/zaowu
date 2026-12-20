'use strict';
/**
 * 造物 ZaoWu 标准非编互操作层（Editorial Interchange: TimelineIR / OpenTimelineIO / CMX 3600 EDL）。
 *
 * 设计原则：
 * 1. 100% 浏览器（Vite/React）与 Node.js 同构兼容，严禁引入 fs / path / crypto 等 Node 专属模块；
 * 2. 零外部依赖、零 Emoji、纯 CommonJS；
 * 3. 提供 DocumentGraph -> TimelineIR 编译、交付前预检、OpenTimelineIO (Timeline.1) 无损往返与 CMX 3600 EDL 导出。
 */

const DEFAULT_FPS = 25;
const DEFAULT_WIDTH = 1920;
const DEFAULT_HEIGHT = 1080;
const EPSILON_SEC = 1e-6;

const VIDEO_NODE_TYPES = new Set(['video', 'image', 'stage3d']);
const AUDIO_NODE_TYPES = new Set(['audio']);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const tag = Object.prototype.toString.call(value);
  return tag === '[object Object]';
}

function roundSec(sec) {
  if (!Number.isFinite(sec)) return 0;
  const rounded = Math.round(sec * 1e6) / 1e6;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function secondsToFrames(sec, fps) {
  const raw = sec * fps;
  const nearest = Math.round(raw);
  if (Math.abs(raw - nearest) < 1e-5) {
    return nearest;
  }
  return Math.round(raw * 1e6) / 1e6;
}

function framesToSeconds(value, rate) {
  return roundSec(value / rate);
}

function sanitizeLineText(text, fallback = '') {
  const raw = String(text == null ? '' : text).replace(/[\r\n]+/g, ' ').trim();
  return raw || fallback;
}

function extractBasenameNoExt(filePath) {
  const raw = String(filePath || '').trim();
  if (!raw) return '';
  const noQuery = raw.split(/[?#]/)[0];
  const parts = noQuery.split(/[\\/]/);
  const base = parts[parts.length - 1] || '';
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx > 0) {
    return base.slice(0, dotIdx);
  }
  return base;
}

function formatReelId(clip, fallbackIndex = 1) {
  const candidates = [
    clip && clip.reel,
    extractBasenameNoExt(clip && clip.src),
    clip && clip.id,
  ];
  for (let i = 0; i < candidates.length; i += 1) {
    const raw = String(candidates[i] || '')
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, '');
    if (raw) {
      return raw.slice(0, 8);
    }
  }
  return `AX${String(fallbackIndex).padStart(2, '0')}`.slice(0, 8);
}

function resolveNodeDurationSec(node, nodeType) {
  const data = isPlainObject(node && node.data) ? node.data : {};
  if (data.durationSec !== undefined && data.durationSec !== null && data.durationSec !== '') {
    return Number(data.durationSec);
  }
  if (data.duration !== undefined && data.duration !== null && data.duration !== '') {
    return Number(data.duration);
  }
  if (node && node.durationSec !== undefined && node.durationSec !== null && node.durationSec !== '') {
    return Number(node.durationSec);
  }
  if (nodeType === 'image') {
    return 3;
  }
  return 0;
}

function resolveNodeMediaPath(node, nodeType) {
  const data = isPlainObject(node && node.data) ? node.data : {};
  const fields = nodeType === 'audio'
    ? ['audioPath', 'voicePath', 'src', 'path', 'url', 'filePath']
    : ['videoPath', 'imagePath', 'stage3dPath', 'src', 'path', 'url', 'filePath'];
  for (let i = 0; i < fields.length; i += 1) {
    const val = data[fields[i]];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  if (typeof node?.src === 'string' && node.src.trim()) {
    return node.src.trim();
  }
  return '';
}

function resolveNodeTitle(node, fallbackId) {
  const data = isPlainObject(node && node.data) ? node.data : {};
  const fields = ['title', 'name', 'label'];
  for (let i = 0; i < fields.length; i += 1) {
    const val = data[fields[i]];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return fallbackId;
}

/**
 * 按画布拓扑顺序（有向无环图 Kahn 算法）与坐标位置 (x 升序 -> y 升序 -> 原顺序) 排序节点。
 * 若存在环路，剩余节点按坐标位置升序追加，保证输出确定且不丢失节点。
 */
function sortNodesTopologically(rawNodes, rawEdges) {
  const nodes = Array.isArray(rawNodes) ? rawNodes.filter((n) => isPlainObject(n) && String(n.id || '').trim()) : [];
  const edges = Array.isArray(rawEdges) ? rawEdges : [];

  const nodeMap = new Map();
  const orderMap = new Map();
  const adj = new Map();
  const inDegree = new Map();

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const id = String(node.id).trim();
    if (nodeMap.has(id)) continue;
    nodeMap.set(id, node);
    orderMap.set(id, i);
    adj.set(id, new Set());
    inDegree.set(id, 0);
  }

  for (let i = 0; i < edges.length; i += 1) {
    const edge = edges[i];
    if (!isPlainObject(edge)) continue;
    const src = String(edge.source || '').trim();
    const dst = String(edge.target || '').trim();
    if (!src || !dst || src === dst) continue;
    if (!nodeMap.has(src) || !nodeMap.has(dst)) continue;
    const neighbors = adj.get(src);
    if (!neighbors.has(dst)) {
      neighbors.add(dst);
      inDegree.set(dst, inDegree.get(dst) + 1);
    }
  }

  const compareIds = (idA, idB) => {
    const posA = isPlainObject(nodeMap.get(idA)?.position) ? nodeMap.get(idA).position : {};
    const posB = isPlainObject(nodeMap.get(idB)?.position) ? nodeMap.get(idB).position : {};
    const xA = Number.isFinite(Number(posA.x)) ? Number(posA.x) : 0;
    const xB = Number.isFinite(Number(posB.x)) ? Number(posB.x) : 0;
    if (xA !== xB) return xA - xB;
    const yA = Number.isFinite(Number(posA.y)) ? Number(posA.y) : 0;
    const yB = Number.isFinite(Number(posB.y)) ? Number(posB.y) : 0;
    if (yA !== yB) return yA - yB;
    return orderMap.get(idA) - orderMap.get(idB);
  };

  const ready = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) ready.push(id);
  }
  ready.sort(compareIds);

  const visited = new Set();
  const sorted = [];

  while (ready.length > 0) {
    const currentId = ready.shift();
    if (visited.has(currentId)) continue;
    visited.add(currentId);
    sorted.push(nodeMap.get(currentId));

    const neighbors = Array.from(adj.get(currentId));
    let added = false;
    for (let i = 0; i < neighbors.length; i += 1) {
      const nextId = neighbors[i];
      const nextDeg = inDegree.get(nextId) - 1;
      inDegree.set(nextId, nextDeg);
      if (nextDeg === 0 && !visited.has(nextId)) {
        ready.push(nextId);
        added = true;
      }
    }
    if (added) {
      ready.sort(compareIds);
    }
  }

  if (sorted.length < nodeMap.size) {
    const remaining = [];
    for (const id of nodeMap.keys()) {
      if (!visited.has(id)) remaining.push(id);
    }
    remaining.sort(compareIds);
    for (let i = 0; i < remaining.length; i += 1) {
      sorted.push(nodeMap.get(remaining[i]));
    }
  }

  return sorted;
}

/**
 * 从统一 DocumentGraph 编译标准 TimelineIR。
 */
function documentToTimelineIR(doc, options = {}) {
  const safeDoc = isPlainObject(doc) ? doc : {};
  const opts = isPlainObject(options) ? options : {};

  const fps = opts.fps !== undefined ? Number(opts.fps) : DEFAULT_FPS;
  const width = opts.width !== undefined ? Number(opts.width) : DEFAULT_WIDTH;
  const height = opts.height !== undefined ? Number(opts.height) : DEFAULT_HEIGHT;

  const canvas = isPlainObject(safeDoc.canvas) ? safeDoc.canvas : {};
  const orderedNodes = sortNodesTopologically(canvas.nodes, canvas.edges);

  const videoClips = [];
  const audioClips = [];
  const textClips = [];
  const shotStartMap = new Map();

  let videoCursor = 0;
  let audioCursor = 0;

  for (let i = 0; i < orderedNodes.length; i += 1) {
    const node = orderedNodes[i];
    const id = String(node.id).trim();
    const nodeType = String(node.type || '').trim().toLowerCase();
    const data = isPlainObject(node.data) ? node.data : {};

    if (VIDEO_NODE_TYPES.has(nodeType)) {
      const durationSec = resolveNodeDurationSec(node, nodeType);
      const startSec = roundSec(videoCursor);
      const safeDuration = Number.isFinite(durationSec) ? roundSec(durationSec) : durationSec;
      const inSec = Number.isFinite(Number(data.inSec)) ? roundSec(Math.max(0, Number(data.inSec))) : 0;

      videoClips.push({
        id,
        name: resolveNodeTitle(node, id),
        nodeType,
        src: resolveNodeMediaPath(node, nodeType),
        startSec,
        durationSec: safeDuration,
        inSec,
      });

      shotStartMap.set(id, startSec);
      if (Number.isFinite(safeDuration) && safeDuration > 0) {
        videoCursor = roundSec(videoCursor + safeDuration);
      }
      continue;
    }

    if (AUDIO_NODE_TYPES.has(nodeType)) {
      const durationSec = resolveNodeDurationSec(node, nodeType);
      const explicitStart = data.startSec !== undefined && data.startSec !== null && data.startSec !== ''
        ? Number(data.startSec)
        : null;
      const startSec = explicitStart !== null && Number.isFinite(explicitStart)
        ? roundSec(explicitStart)
        : roundSec(audioCursor);
      const safeDuration = Number.isFinite(durationSec) ? roundSec(durationSec) : durationSec;
      const inSec = Number.isFinite(Number(data.inSec)) ? roundSec(Math.max(0, Number(data.inSec))) : 0;

      audioClips.push({
        id,
        name: resolveNodeTitle(node, id),
        nodeType,
        src: resolveNodeMediaPath(node, nodeType),
        startSec,
        durationSec: safeDuration,
        inSec,
      });

      if (Number.isFinite(safeDuration) && safeDuration > 0) {
        audioCursor = roundSec(Math.max(audioCursor, startSec + safeDuration));
      }
    }
  }

  const shots = isPlainObject(safeDoc.shots) ? safeDoc.shots : {};
  const shotKeys = Object.keys(shots);
  for (let i = 0; i < shotKeys.length; i += 1) {
    const key = shotKeys[i];
    const shot = shots[key];
    if (!isPlainObject(shot)) continue;
    const shotId = String(shot.id || key).trim();
    const layers = Array.isArray(shot.layers) ? shot.layers : [];
    const baseStartSec = shotStartMap.has(shotId) ? shotStartMap.get(shotId) : 0;

    for (let j = 0; j < layers.length; j += 1) {
      const layer = layers[j];
      if (!isPlainObject(layer)) continue;
      const kind = String(layer.kind || layer.type || '').trim().toLowerCase();
      if (kind !== 'text') continue;

      const offsetSec = Number.isFinite(Number(layer.startSec)) ? Number(layer.startSec) : 0;
      const rawDuration = layer.durationSec !== undefined
        ? Number(layer.durationSec)
        : (layer.duration !== undefined ? Number(layer.duration) : 2);
      const durationSec = Number.isFinite(rawDuration) ? roundSec(rawDuration) : rawDuration;
      const text = typeof layer.text === 'string'
        ? layer.text
        : (typeof layer.content === 'string' ? layer.content : '');
      const layerId = String(layer.id || `text_${shotId}_${j}`).trim();

      textClips.push({
        id: layerId,
        name: String(layer.name || layer.title || text || layerId).trim(),
        nodeType: 'text',
        shotId,
        text,
        src: '',
        startSec: roundSec(baseStartSec + offsetSec),
        durationSec,
        inSec: 0,
      });
    }
  }

  textClips.sort((a, b) => a.startSec - b.startSec);

  const tracks = [];
  if (videoClips.length > 0) {
    tracks.push({ id: 'track_video_1', name: 'V1', kind: 'video', clips: videoClips });
  }
  if (audioClips.length > 0) {
    tracks.push({ id: 'track_audio_1', name: 'A1', kind: 'audio', clips: audioClips });
  }
  if (textClips.length > 0) {
    tracks.push({ id: 'track_text_1', name: 'T1', kind: 'text', clips: textClips });
  }

  let maxEndSec = 0;
  for (let i = 0; i < tracks.length; i += 1) {
    const clips = tracks[i].clips;
    for (let j = 0; j < clips.length; j += 1) {
      const clip = clips[j];
      if (Number.isFinite(clip.startSec) && Number.isFinite(clip.durationSec) && clip.durationSec > 0) {
        const endSec = roundSec(clip.startSec + clip.durationSec);
        if (endSec > maxEndSec) {
          maxEndSec = endSec;
        }
      }
    }
  }

  const durationSec = roundSec(maxEndSec);
  const totalFrames = Number.isFinite(fps) && fps > 0
    ? Math.round(durationSec * fps)
    : 0;

  return {
    schemaVersion: '1.0',
    docId: String(safeDoc.docId || '').trim() || 'doc_default',
    title: typeof safeDoc.title === 'string' ? safeDoc.title : '',
    fps,
    width,
    height,
    durationSec,
    totalFrames,
    tracks,
  };
}

/**
 * 交付前预检校验：帧率、轨道、时长、同轨重叠与媒体路径完整性。
 */
function validateEditorialExport(timelineIR) {
  const errors = [];
  const warnings = [];

  if (!isPlainObject(timelineIR)) {
    return { ok: false, errors: ['timelineIR 必须是有效对象'], warnings };
  }

  const fps = Number(timelineIR.fps);
  if (!Number.isFinite(fps) || fps <= 0) {
    errors.push(`无效的帧率 fps: ${timelineIR.fps}`);
  }

  if (timelineIR.width !== undefined && (!Number.isFinite(Number(timelineIR.width)) || Number(timelineIR.width) <= 0)) {
    warnings.push(`画布宽度无效: ${timelineIR.width}`);
  }
  if (timelineIR.height !== undefined && (!Number.isFinite(Number(timelineIR.height)) || Number(timelineIR.height) <= 0)) {
    warnings.push(`画布高度无效: ${timelineIR.height}`);
  }

  const tracks = Array.isArray(timelineIR.tracks) ? timelineIR.tracks : null;
  if (!tracks || tracks.length === 0) {
    errors.push('时间轴至少需要包含一条轨道');
    return { ok: false, errors, warnings };
  }

  let totalClipCount = 0;

  for (let i = 0; i < tracks.length; i += 1) {
    const track = tracks[i];
    if (!isPlainObject(track)) {
      errors.push(`轨道[${i}] 必须是有效对象`);
      continue;
    }

    const trackName = String(track.name || track.id || `track_${i}`);
    const kind = String(track.kind || '').trim().toLowerCase();
    const clips = Array.isArray(track.clips) ? track.clips : null;

    if (!clips) {
      errors.push(`轨道 ${trackName} 缺少 clips 数组`);
      continue;
    }
    if (clips.length === 0) {
      warnings.push(`轨道 ${trackName} 不包含任何片段`);
      continue;
    }

    const validRangeClips = [];

    for (let j = 0; j < clips.length; j += 1) {
      const clip = clips[j];
      if (!isPlainObject(clip)) {
        errors.push(`轨道 ${trackName} 片段[${j}] 必须是有效对象`);
        continue;
      }

      totalClipCount += 1;
      const clipId = String(clip.id || clip.name || `clip_${j}`);
      const startSec = Number(clip.startSec);
      const durationSec = Number(clip.durationSec);

      if (!Number.isFinite(startSec) || startSec < 0) {
        errors.push(`轨道 ${trackName} 片段 ${clipId} 起始时间非法: ${clip.startSec}`);
      }
      if (!Number.isFinite(durationSec) || durationSec <= 0) {
        errors.push(`轨道 ${trackName} 片段 ${clipId} 时长必须大于 0: ${clip.durationSec}`);
      }

      if (Number.isFinite(startSec) && startSec >= 0 && Number.isFinite(durationSec) && durationSec > 0) {
        validRangeClips.push({ id: clipId, startSec, endSec: startSec + durationSec, index: j });
      }

      if (kind === 'video' || kind === 'audio') {
        const src = typeof clip.src === 'string' ? clip.src.trim() : '';
        if (!src) {
          if (clip.nodeType === 'stage3d') {
            warnings.push(`轨道 ${trackName} 3D 片段 ${clipId} 缺少烘焙媒体路径 (src)`);
          } else {
            errors.push(`轨道 ${trackName} 片段 ${clipId} 缺少媒体路径 (src)`);
          }
        }
      } else if (kind === 'text') {
        const txt = typeof clip.text === 'string' ? clip.text.trim() : '';
        if (!txt) {
          warnings.push(`轨道 ${trackName} 文字片段 ${clipId} 内容为空`);
        }
      }
    }

    validRangeClips.sort((a, b) => (a.startSec !== b.startSec ? a.startSec - b.startSec : a.index - b.index));
    for (let j = 1; j < validRangeClips.length; j += 1) {
      const prev = validRangeClips[j - 1];
      const curr = validRangeClips[j];
      if (prev.endSec - curr.startSec > EPSILON_SEC) {
        errors.push(
          `轨道 ${trackName} 存在同轨片段重叠: ${prev.id} (结束于 ${roundSec(prev.endSec)}s) 与 ${curr.id} (开始于 ${roundSec(curr.startSec)}s)`,
        );
      }
    }
  }

  if (totalClipCount === 0) {
    errors.push('时间轴不包含任何合法片段');
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
  };
}

function makeRationalTime(value, rate) {
  return {
    OTIO_SCHEMA: 'RationalTime.1',
    rate,
    value,
  };
}

function makeTimeRange(startFrames, durationFrames, rate) {
  return {
    OTIO_SCHEMA: 'TimeRange.1',
    start_time: makeRationalTime(startFrames, rate),
    duration: makeRationalTime(durationFrames, rate),
  };
}

function makeOtioMarker(textClip, relativeStartSec, fps) {
  return {
    OTIO_SCHEMA: 'Marker.2',
    metadata: {
      zaowu: {
        id: textClip.id,
        kind: 'text',
        shotId: textClip.shotId || '',
        text: textClip.text || '',
        startSec: textClip.startSec,
        durationSec: textClip.durationSec,
      },
    },
    name: textClip.name || textClip.text || textClip.id,
    color: 'CYAN',
    marked_range: makeTimeRange(
      secondsToFrames(Math.max(0, relativeStartSec), fps),
      secondsToFrames(Math.max(0, textClip.durationSec), fps),
      fps,
    ),
  };
}

/**
 * 导出标准 OpenTimelineIO (Timeline.1) 结构与格式化 JSON 字符串。
 */
function exportOpenTimelineIO(timelineIR, options = {}) {
  const ir = isPlainObject(timelineIR) ? timelineIR : {};
  const opts = isPlainObject(options) ? options : {};
  const fps = Number.isFinite(Number(ir.fps)) && Number(ir.fps) > 0 ? Number(ir.fps) : DEFAULT_FPS;
  const resolvedName = String(opts.name || ir.title || ir.docId || 'ZAOWU_TIMELINE').trim() || 'ZAOWU_TIMELINE';

  const irTracks = Array.isArray(ir.tracks) ? ir.tracks : [];
  const textClips = [];
  for (let i = 0; i < irTracks.length; i += 1) {
    const t = irTracks[i];
    if (isPlainObject(t) && String(t.kind || '').toLowerCase() === 'text' && Array.isArray(t.clips)) {
      for (let j = 0; j < t.clips.length; j += 1) {
        if (isPlainObject(t.clips[j])) {
          textClips.push(t.clips[j]);
        }
      }
    }
  }

  const assignedTextIndices = new Set();
  const stackChildren = [];
  const clipEntriesForMarkerMatch = [];

  for (let i = 0; i < irTracks.length; i += 1) {
    const track = irTracks[i];
    if (!isPlainObject(track)) continue;
    const kindLower = String(track.kind || 'video').trim().toLowerCase();
    if (kindLower === 'text') continue;

    const otioKind = kindLower === 'audio' ? 'Audio' : 'Video';
    const rawClips = Array.isArray(track.clips) ? track.clips.slice() : [];
    rawClips.sort((a, b) => Number(a.startSec || 0) - Number(b.startSec || 0));

    const children = [];
    let cursor = 0;

    for (let j = 0; j < rawClips.length; j += 1) {
      const clip = rawClips[j];
      if (!isPlainObject(clip)) continue;
      const startSec = Number.isFinite(Number(clip.startSec)) ? Math.max(0, Number(clip.startSec)) : cursor;
      const durationSec = Number.isFinite(Number(clip.durationSec)) ? Math.max(0, Number(clip.durationSec)) : 0;
      const inSec = Number.isFinite(Number(clip.inSec)) ? Math.max(0, Number(clip.inSec)) : 0;

      if (startSec - cursor > EPSILON_SEC) {
        const gapSec = roundSec(startSec - cursor);
        children.push({
          OTIO_SCHEMA: 'Gap.1',
          metadata: {},
          name: '',
          source_range: makeTimeRange(0, secondsToFrames(gapSec, fps), fps),
          effects: [],
          markers: [],
        });
      }

      const inFrames = secondsToFrames(inSec, fps);
      const durFrames = secondsToFrames(durationSec, fps);
      const src = typeof clip.src === 'string' ? clip.src.trim() : '';

      const mediaReference = src
        ? {
            OTIO_SCHEMA: 'ExternalReference.1',
            metadata: {},
            name: clip.name || extractBasenameNoExt(src) || clip.id || '',
            target_url: src,
            available_range: makeTimeRange(0, secondsToFrames(inSec + durationSec, fps), fps),
          }
        : {
            OTIO_SCHEMA: 'MissingReference.1',
            metadata: {},
            name: clip.name || clip.id || '',
            available_range: null,
          };

      const otioClip = {
        OTIO_SCHEMA: 'Clip.2',
        metadata: {
          zaowu: {
            id: clip.id || `clip_${j}`,
            nodeType: clip.nodeType || kindLower,
          },
        },
        name: clip.name || clip.id || `clip_${j}`,
        source_range: makeTimeRange(inFrames, durFrames, fps),
        effects: [],
        markers: [],
        media_reference: mediaReference,
      };

      children.push(otioClip);
      if (kindLower === 'video') {
        clipEntriesForMarkerMatch.push({
          clipId: clip.id || '',
          startSec,
          endSec: startSec + durationSec,
          inSec,
          otioClip,
        });
      }

      cursor = roundSec(Math.max(cursor, startSec + durationSec));
    }

    stackChildren.push({
      OTIO_SCHEMA: 'Track.1',
      metadata: {
        zaowu: {
          id: track.id || `track_${i}`,
          kind: kindLower,
        },
      },
      name: track.name || otioKind,
      kind: otioKind,
      source_range: null,
      effects: [],
      markers: [],
      children,
    });
  }

  const stackMarkers = [];
  for (let i = 0; i < textClips.length; i += 1) {
    const tClip = textClips[i];
    const tStart = Number.isFinite(Number(tClip.startSec)) ? Number(tClip.startSec) : 0;
    let matchedEntry = null;

    if (tClip.shotId) {
      matchedEntry = clipEntriesForMarkerMatch.find((entry) => entry.clipId === tClip.shotId) || null;
    }
    if (!matchedEntry) {
      matchedEntry = clipEntriesForMarkerMatch.find(
        (entry) => tStart + EPSILON_SEC >= entry.startSec && tStart <= entry.endSec + EPSILON_SEC,
      ) || null;
    }

    if (matchedEntry && !assignedTextIndices.has(i)) {
      assignedTextIndices.add(i);
      const relStart = tStart - matchedEntry.startSec + matchedEntry.inSec;
      matchedEntry.otioClip.markers.push(makeOtioMarker(tClip, relStart, fps));
    } else {
      stackMarkers.push(makeOtioMarker(tClip, tStart, fps));
    }
  }

  const object = {
    OTIO_SCHEMA: 'Timeline.1',
    metadata: {
      zaowu: {
        docId: ir.docId || 'doc_default',
        width: Number.isFinite(Number(ir.width)) && Number(ir.width) > 0 ? Number(ir.width) : DEFAULT_WIDTH,
        height: Number.isFinite(Number(ir.height)) && Number(ir.height) > 0 ? Number(ir.height) : DEFAULT_HEIGHT,
        fps,
      },
    },
    name: resolvedName,
    global_start_time: makeRationalTime(0, fps),
    tracks: {
      OTIO_SCHEMA: 'Stack.1',
      metadata: {},
      name: 'tracks',
      source_range: null,
      effects: [],
      markers: stackMarkers,
      children: stackChildren,
    },
  };

  return {
    object,
    json: `${JSON.stringify(object, null, 2)}\n`,
  };
}

function parseRationalTime(rt, fallbackRate, errors, contextLabel) {
  if (!isPlainObject(rt)) {
    errors.push(`${contextLabel} 缺少 RationalTime 对象`);
    return null;
  }
  if (rt.OTIO_SCHEMA !== 'RationalTime.1') {
    errors.push(`${contextLabel} OTIO_SCHEMA 必须为 RationalTime.1，实际为 ${rt.OTIO_SCHEMA}`);
    return null;
  }
  const value = Number(rt.value);
  const rate = Number(rt.rate !== undefined ? rt.rate : fallbackRate);
  if (!Number.isFinite(value)) {
    errors.push(`${contextLabel} value 非法: ${rt.value}`);
    return null;
  }
  if (!Number.isFinite(rate) || rate <= 0) {
    errors.push(`${contextLabel} rate 非法: ${rt.rate}`);
    return null;
  }
  return { value, rate, sec: framesToSeconds(value, rate) };
}

function parseMarkerToTextClip(marker, baseTimelineSec, clipInSec, defaultRate, index) {
  if (!isPlainObject(marker)) return null;
  const schema = marker.OTIO_SCHEMA;
  if (schema && schema !== 'Marker.2' && schema !== 'Marker.1') return null;

  const zaowuMeta = isPlainObject(marker.metadata?.zaowu) ? marker.metadata.zaowu : {};
  const range = isPlainObject(marker.marked_range) ? marker.marked_range : null;

  let startSec = baseTimelineSec;
  let durationSec = 2;

  if (range && isPlainObject(range.start_time)) {
    const rate = Number(range.start_time.rate) > 0 ? Number(range.start_time.rate) : defaultRate;
    const val = Number(range.start_time.value);
    if (Number.isFinite(val)) {
      startSec = roundSec(baseTimelineSec + (val / rate) - clipInSec);
    }
  }
  if (range && isPlainObject(range.duration)) {
    const rate = Number(range.duration.rate) > 0 ? Number(range.duration.rate) : defaultRate;
    const val = Number(range.duration.value);
    if (Number.isFinite(val) && val > 0) {
      durationSec = framesToSeconds(val, rate);
    }
  }

  if (Number.isFinite(Number(zaowuMeta.startSec))) {
    startSec = roundSec(Number(zaowuMeta.startSec));
  }
  if (Number.isFinite(Number(zaowuMeta.durationSec)) && Number(zaowuMeta.durationSec) > 0) {
    durationSec = roundSec(Number(zaowuMeta.durationSec));
  }

  const text = typeof zaowuMeta.text === 'string'
    ? zaowuMeta.text
    : String(marker.name || '');

  return {
    id: String(zaowuMeta.id || `marker_text_${index}`).trim(),
    name: String(marker.name || text || `marker_text_${index}`).trim(),
    nodeType: 'text',
    shotId: String(zaowuMeta.shotId || '').trim(),
    text,
    src: '',
    startSec: Math.max(0, startSec),
    durationSec,
    inSec: 0,
  };
}

/**
 * 解析并校验 OpenTimelineIO JSON 字符串或对象，反向还原规范化 TimelineIR。
 */
function parseOpenTimelineIO(jsonOrObj) {
  const errors = [];
  let root = jsonOrObj;

  if (typeof jsonOrObj === 'string') {
    try {
      root = JSON.parse(jsonOrObj);
    } catch (err) {
      return {
        ok: false,
        errors: [`OTIO JSON 解析失败: ${err && err.message ? err.message : String(err)}`],
        timeline: null,
      };
    }
  }

  if (!isPlainObject(root)) {
    return { ok: false, errors: ['OTIO 根节点必须是对象'], timeline: null };
  }

  if (root.OTIO_SCHEMA !== 'Timeline.1') {
    errors.push(`根对象 OTIO_SCHEMA 必须为 Timeline.1，实际为 ${root.OTIO_SCHEMA}`);
  }

  const stack = root.tracks;
  if (!isPlainObject(stack) || stack.OTIO_SCHEMA !== 'Stack.1') {
    errors.push(`tracks 必须为 Stack.1，实际为 ${stack && stack.OTIO_SCHEMA}`);
  }

  const zaowuRootMeta = isPlainObject(root.metadata?.zaowu) ? root.metadata.zaowu : {};
  let detectedFps = Number(root.global_start_time?.rate);
  if (!Number.isFinite(detectedFps) || detectedFps <= 0) {
    detectedFps = Number(zaowuRootMeta.fps);
  }
  if (!Number.isFinite(detectedFps) || detectedFps <= 0) {
    detectedFps = DEFAULT_FPS;
  }

  const tracks = [];
  const textClips = [];
  let markerSeq = 0;

  if (isPlainObject(stack) && Array.isArray(stack.markers)) {
    for (let i = 0; i < stack.markers.length; i += 1) {
      const parsedMarker = parseMarkerToTextClip(stack.markers[i], 0, 0, detectedFps, markerSeq += 1);
      if (parsedMarker) textClips.push(parsedMarker);
    }
  }

  const rawTracks = isPlainObject(stack) && Array.isArray(stack.children) ? stack.children : [];
  if (isPlainObject(stack) && !Array.isArray(stack.children)) {
    errors.push('Stack.1 缺少 children 数组');
  }

  for (let i = 0; i < rawTracks.length; i += 1) {
    const rawTrack = rawTracks[i];
    if (!isPlainObject(rawTrack) || rawTrack.OTIO_SCHEMA !== 'Track.1') {
      errors.push(`tracks.children[${i}] 必须为 Track.1，实际为 ${rawTrack && rawTrack.OTIO_SCHEMA}`);
      continue;
    }

    const trackMeta = isPlainObject(rawTrack.metadata?.zaowu) ? rawTrack.metadata.zaowu : {};
    const rawKind = String(trackMeta.kind || rawTrack.kind || 'Video').trim().toLowerCase();
    const kind = rawKind === 'audio' ? 'audio' : (rawKind === 'text' ? 'text' : 'video');
    const trackId = String(trackMeta.id || `track_${kind}_${i + 1}`).trim();
    const trackName = String(rawTrack.name || (kind === 'audio' ? 'A1' : (kind === 'text' ? 'T1' : 'V1'))).trim();

    if (Array.isArray(rawTrack.markers)) {
      for (let m = 0; m < rawTrack.markers.length; m += 1) {
        const parsedMarker = parseMarkerToTextClip(rawTrack.markers[m], 0, 0, detectedFps, markerSeq += 1);
        if (parsedMarker) textClips.push(parsedMarker);
      }
    }

    const children = Array.isArray(rawTrack.children) ? rawTrack.children : [];
    const clips = [];
    let cursor = 0;

    for (let j = 0; j < children.length; j += 1) {
      const item = children[j];
      if (!isPlainObject(item)) {
        errors.push(`轨道 ${trackName} 子节点[${j}] 必须是对象`);
        continue;
      }

      if (item.OTIO_SCHEMA === 'Gap.1') {
        const gapRange = item.source_range;
        if (isPlainObject(gapRange) && isPlainObject(gapRange.duration)) {
          const gapDur = parseRationalTime(gapRange.duration, detectedFps, errors, `${trackName}.Gap[${j}].duration`);
          if (gapDur && gapDur.sec > 0) {
            cursor = roundSec(cursor + gapDur.sec);
          }
        }
        continue;
      }

      if (item.OTIO_SCHEMA !== 'Clip.2' && item.OTIO_SCHEMA !== 'Clip.1') {
        errors.push(`轨道 ${trackName} 子节点[${j}] OTIO_SCHEMA 必须为 Clip.2 或 Gap.1，实际为 ${item.OTIO_SCHEMA}`);
        continue;
      }

      const sourceRange = item.source_range;
      if (!isPlainObject(sourceRange) || sourceRange.OTIO_SCHEMA !== 'TimeRange.1') {
        errors.push(`轨道 ${trackName} 片段[${j}] 缺少合法 source_range (TimeRange.1)`);
        continue;
      }

      const startRt = parseRationalTime(sourceRange.start_time, detectedFps, errors, `${trackName}.Clip[${j}].start_time`);
      const durRt = parseRationalTime(sourceRange.duration, detectedFps, errors, `${trackName}.Clip[${j}].duration`);
      if (!startRt || !durRt) continue;

      if (durRt.sec <= 0) {
        errors.push(`轨道 ${trackName} 片段[${j}] 时长必须大于 0`);
      }

      if (durRt.rate !== detectedFps && !Number.isFinite(Number(root.global_start_time?.rate))) {
        detectedFps = durRt.rate;
      }

      const mediaRef = isPlainObject(item.media_reference) ? item.media_reference : null;
      let src = '';
      if (mediaRef) {
        if (mediaRef.OTIO_SCHEMA === 'ExternalReference.1') {
          src = typeof mediaRef.target_url === 'string' ? mediaRef.target_url.trim() : '';
        } else if (mediaRef.OTIO_SCHEMA !== 'MissingReference.1') {
          errors.push(`轨道 ${trackName} 片段[${j}] 不支持的 media_reference: ${mediaRef.OTIO_SCHEMA}`);
        }
      }

      const clipMeta = isPlainObject(item.metadata?.zaowu) ? item.metadata.zaowu : {};
      const clipId = String(clipMeta.id || item.name || `clip_${i}_${j}`).trim();
      const clipStartSec = roundSec(cursor);
      const clipInSec = Math.max(0, startRt.sec);

      clips.push({
        id: clipId,
        name: String(item.name || clipId).trim(),
        nodeType: String(clipMeta.nodeType || kind).trim(),
        src,
        startSec: clipStartSec,
        durationSec: durRt.sec,
        inSec: clipInSec,
      });

      if (Array.isArray(item.markers)) {
        for (let m = 0; m < item.markers.length; m += 1) {
          const parsedMarker = parseMarkerToTextClip(
            item.markers[m],
            clipStartSec,
            clipInSec,
            durRt.rate,
            markerSeq += 1,
          );
          if (parsedMarker) textClips.push(parsedMarker);
        }
      }

      cursor = roundSec(cursor + Math.max(0, durRt.sec));
    }

    tracks.push({
      id: trackId,
      name: trackName,
      kind,
      clips,
    });
  }

  if (textClips.length > 0 && !tracks.some((t) => t.kind === 'text')) {
    textClips.sort((a, b) => a.startSec - b.startSec);
    tracks.push({
      id: 'track_text_1',
      name: 'T1',
      kind: 'text',
      clips: textClips,
    });
  }

  let maxEndSec = 0;
  for (let i = 0; i < tracks.length; i += 1) {
    const clips = tracks[i].clips;
    for (let j = 0; j < clips.length; j += 1) {
      const endSec = roundSec(clips[j].startSec + clips[j].durationSec);
      if (endSec > maxEndSec) {
        maxEndSec = endSec;
      }
    }
  }

  const durationSec = roundSec(maxEndSec);
  const timeline = {
    schemaVersion: '1.0',
    docId: String(zaowuRootMeta.docId || 'doc_default').trim(),
    title: typeof root.name === 'string' ? root.name : '',
    fps: detectedFps,
    width: Number.isFinite(Number(zaowuRootMeta.width)) && Number(zaowuRootMeta.width) > 0
      ? Number(zaowuRootMeta.width)
      : DEFAULT_WIDTH,
    height: Number.isFinite(Number(zaowuRootMeta.height)) && Number(zaowuRootMeta.height) > 0
      ? Number(zaowuRootMeta.height)
      : DEFAULT_HEIGHT,
    durationSec,
    totalFrames: Math.round(durationSec * detectedFps),
    tracks,
  };

  return {
    ok: errors.length === 0,
    errors,
    timeline: errors.length === 0 ? timeline : null,
  };
}

/**
 * 将秒数格式化为工业标准 SMPTE NON-DROP FRAME 时间码 (HH:MM:SS:FF)。
 */
function formatSmpteTimecode(sec, fps = DEFAULT_FPS) {
  const numericFps = Number(fps);
  const validFps = Number.isFinite(numericFps) && numericFps > 0 ? numericFps : DEFAULT_FPS;
  const nominalFps = Math.max(1, Math.round(validFps));
  const safeSec = Number.isFinite(Number(sec)) && Number(sec) > 0 ? Number(sec) : 0;

  const totalFrames = Math.round(safeSec * nominalFps);
  const ff = totalFrames % nominalFps;
  const totalSeconds = Math.floor(totalFrames / nominalFps);
  const ss = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const mm = totalMinutes % 60;
  const hh = Math.floor(totalMinutes / 60);

  const pad2 = (n) => String(n).padStart(2, '0');
  return `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}:${pad2(ff)}`;
}

/**
 * 导出工业标准 CMX 3600 EDL 时间码表。
 */
function exportCmx3600Edl(timelineIR, options = {}) {
  const ir = isPlainObject(timelineIR) ? timelineIR : {};
  const opts = isPlainObject(options) ? options : {};
  const fps = Number.isFinite(Number(ir.fps)) && Number(ir.fps) > 0 ? Number(ir.fps) : DEFAULT_FPS;
  const title = sanitizeLineText(opts.title || ir.title, 'ZAOWU_TIMELINE');

  const lines = [
    `TITLE: ${title}`,
    'FCM: NON-DROP FRAME',
    '',
  ];

  const tracks = Array.isArray(ir.tracks) ? ir.tracks : [];
  const events = [];

  for (let i = 0; i < tracks.length; i += 1) {
    const track = tracks[i];
    if (!isPlainObject(track)) continue;
    const kind = String(track.kind || '').trim().toLowerCase();
    if (kind !== 'video' && kind !== 'audio') continue;

    const edlChannel = kind === 'audio' ? 'A' : 'V';
    const clips = Array.isArray(track.clips) ? track.clips.slice() : [];
    clips.sort((a, b) => Number(a.startSec || 0) - Number(b.startSec || 0));

    for (let j = 0; j < clips.length; j += 1) {
      const clip = clips[j];
      if (!isPlainObject(clip)) continue;
      const durationSec = Number(clip.durationSec);
      if (!Number.isFinite(durationSec) || durationSec <= 0) continue;

      const startSec = Number.isFinite(Number(clip.startSec)) && Number(clip.startSec) >= 0
        ? Number(clip.startSec)
        : 0;
      const inSec = Number.isFinite(Number(clip.inSec)) && Number(clip.inSec) >= 0
        ? Number(clip.inSec)
        : 0;

      events.push({
        edlChannel,
        clip,
        srcInSec: inSec,
        srcOutSec: roundSec(inSec + durationSec),
        recInSec: startSec,
        recOutSec: roundSec(startSec + durationSec),
      });
    }
  }

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    const eventNum = String(i + 1).padStart(3, '0');
    const reelId = formatReelId(ev.clip, i + 1).padEnd(8, ' ');
    const channelCol = ev.edlChannel.padEnd(5, ' ');
    const editType = 'C'.padEnd(8, ' ');
    const srcInTc = formatSmpteTimecode(ev.srcInSec, fps);
    const srcOutTc = formatSmpteTimecode(ev.srcOutSec, fps);
    const recInTc = formatSmpteTimecode(ev.recInSec, fps);
    const recOutTc = formatSmpteTimecode(ev.recOutSec, fps);

    lines.push(`${eventNum}  ${reelId} ${channelCol} ${editType} ${srcInTc} ${srcOutTc} ${recInTc} ${recOutTc}`);
    const clipName = sanitizeLineText(ev.clip.name || extractBasenameNoExt(ev.clip.src) || ev.clip.id, `CLIP_${eventNum}`);
    lines.push(`* FROM CLIP NAME: ${clipName}`);
    if (ev.clip.src) {
      lines.push(`* SOURCE FILE: ${sanitizeLineText(ev.clip.src)}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

module.exports = {
  documentToTimelineIR,
  validateEditorialExport,
  exportOpenTimelineIO,
  parseOpenTimelineIO,
  formatSmpteTimecode,
  exportCmx3600Edl,
};
