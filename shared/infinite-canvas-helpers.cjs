'use strict';

/**
 * 无限画布无状态纯函数与常量集合（供前端 InfiniteCanvasView 与单元测试共享）。
 */

const timelineContract = require('./timeline-contract.cjs');
const timelineEngine = require('./timeline-engine.cjs');

const { DEFAULT_TIMELINE_FPS, normalizeTimelineState } = timelineContract;
const { roundSec } = timelineEngine;

const IMMEDIATE_SYNC_COMMANDS = new Set([
  'infinite.buildStoryboard',
  'infinite.autoLayout',
  'infinite.addNode',
  'infinite.updateNode',
  'infinite.deleteNode',
  'infinite.connectNodes',
  'infinite.generateNode',
]);

const AUTO_FIT_COMMANDS = new Set([
  'infinite.buildStoryboard',
  'infinite.autoLayout',
]);

function defaultNormalizeKind(rawType) {
  const k = String(rawType || 'image').toLowerCase();
  return k === 'stage_3d' ? 'stage3d' : k;
}

function defaultGetResultImage(data) {
  if (!data || typeof data !== 'object') return '';
  return String(data.imagePath || data.snapshotPath || data.startPngPath || data.framePath || '').trim();
}

function defaultGetCardDimensions(kind) {
  if (kind === 'note' || kind === 'text') return { w: 260, h: 170 };
  if (kind === 'audio') return { w: 260, h: 120 };
  return { w: 300, h: 190 };
}

/**
 * 从无限画布节点与连线推导多轨时间线初始状态。
 */
function deriveTimelineFromCanvas(boardId, nodes, edges, deps = {}) {
  const normalizeNodeKind = deps.normalizeNodeKind || defaultNormalizeKind;
  const getResultImage = deps.getResultImage || defaultGetResultImage;
  const list = Array.isArray(nodes) ? nodes : [];
  const edgeList = Array.isArray(edges) ? edges : [];
  const incomingOrder = new Map();
  edgeList.forEach((e, idx) => {
    if (e && e.target && !incomingOrder.has(e.target)) incomingOrder.set(e.target, idx);
  });
  const byPos = (a, b) => {
    const oy = (Number(a?.position?.y) || 0) - (Number(b?.position?.y) || 0);
    if (Math.abs(oy) > 40) return oy;
    return (Number(a?.position?.x) || 0) - (Number(b?.position?.x) || 0);
  };
  const sorted = list.slice().sort(byPos);

  const clips = [];
  const subtitles = [];
  let videoCursor = 0;
  let audioCursor = 0;
  let voiceCursor = 0;

  sorted.forEach((n, idx) => {
    if (!n) return;
    const kind = normalizeNodeKind(n.type);
    const data = n.data || {};
    if (kind === 'note' || kind === 'compose') return;

    const rawDur = Number(data.durationSec || data.duration || 0);
    const dur = rawDur > 0 ? Math.max(0.5, rawDur) : 4;
    const title = String(data.title || n.id || `镜头 ${idx + 1}`);

    if (kind === 'video') {
      const assetPath = String(data.videoPath || data.imagePath || '');
      clips.push({
        id: `tl_v_${n.id}`,
        track: 'video',
        label: title,
        assetPath,
        nodeId: n.id,
        startSec: roundSec(videoCursor),
        durationSec: roundSec(dur),
        trimStartSec: 0,
        volume: 1,
        muted: false,
        transition: '',
        filter: '',
      });
      videoCursor += dur;
      if (data.subtitle || data.caption) {
        subtitles.push({
          id: `tl_s_${n.id}`,
          startSec: roundSec(videoCursor - dur),
          endSec: roundSec(videoCursor),
          text: String(data.subtitle || data.caption).trim(),
          speaker: String(data.speaker || '').trim(),
        });
      }
      return;
    }

    if ((kind === 'image' || kind === 'character' || kind === 'stage3d') && (data.videoPath || data.previsMp4Path || getResultImage(data))) {
      const imgDur = rawDur > 0 ? Math.max(0.5, rawDur) : 3;
      const assetPath = String(data.videoPath || data.previsMp4Path || getResultImage(data) || '');
      clips.push({
        id: `tl_v_${n.id}`,
        track: 'video',
        label: title,
        assetPath,
        nodeId: n.id,
        startSec: roundSec(videoCursor),
        durationSec: roundSec(imgDur),
        trimStartSec: 0,
        volume: 1,
        muted: false,
        transition: '',
        filter: '',
      });
      videoCursor += imgDur;
      return;
    }

    if (kind === 'audio' && (data.audioPath || data.prompt || data.textResult)) {
      const isVoice = /配音|旁白|vo|voice|口播|tts/i.test(`${title} ${data.engineUsed || ''} ${data.role || ''}`) || !data.isBgm;
      const track = isVoice ? 'voice' : 'audio';
      const startSec = track === 'voice' ? voiceCursor : audioCursor;
      clips.push({
        id: `tl_a_${n.id}`,
        track,
        label: title,
        assetPath: String(data.audioPath || ''),
        nodeId: n.id,
        startSec: roundSec(startSec),
        durationSec: roundSec(dur),
        trimStartSec: 0,
        volume: 1,
        muted: false,
        transition: '',
        filter: '',
      });
      if (track === 'voice') voiceCursor += dur;
      else audioCursor += dur;
      const subText = String(data.subtitle || data.textResult || '').trim();
      if (subText) {
        subtitles.push({
          id: `tl_s_${n.id}`,
          startSec: roundSec(startSec),
          endSec: roundSec(startSec + dur),
          text: subText.slice(0, 64),
          speaker: String(data.speaker || '').trim(),
        });
      }
      return;
    }

    if (kind === 'text' && String(data.subtitle || data.caption || '').trim()) {
      const startSec = subtitles.length > 0 ? subtitles[subtitles.length - 1].endSec : 0;
      subtitles.push({
        id: `tl_s_${n.id}`,
        startSec: roundSec(startSec),
        endSec: roundSec(startSec + 3),
        text: String(data.subtitle || data.caption).trim().slice(0, 64),
        speaker: '',
      });
    }
  });

  return normalizeTimelineState({
    projectId: String(boardId || 'default-board'),
    fps: DEFAULT_TIMELINE_FPS,
    burnSubtitles: true,
    clips,
    subtitles,
  });
}

function splitLocalCols(items, maxRows = 3) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const cols = [];
  for (let i = 0; i < items.length; i += maxRows) {
    cols.push(items.slice(i, i + maxRows));
  }
  return cols;
}

/**
 * 本地防碰撞分镜阶段列排算法（文本 -> 角色/3D -> 生图 -> 视频 -> 音频/合成）。
 */
function computeLocalStoryboardAutoLayout(nodes, deps = {}) {
  const normalizeNodeKind = deps.normalizeNodeKind || defaultNormalizeKind;
  const getCardDimensions = deps.getCardDimensions || defaultGetCardDimensions;
  const list = Array.isArray(nodes) ? nodes : [];
  if (list.length === 0) return [];
  const COL_GAP = 80;
  const ROW_GAP = 48;
  const MAX_ROWS = 3;
  const stageText = [];
  const stageRole = [];
  const stageImage = [];
  const stageVideo = [];
  const stageAudio = [];
  const stageCompose = [];

  for (const n of list) {
    if (!n) continue;
    const kind = normalizeNodeKind(n.type);
    if (kind === 'text' || kind === 'note') stageText.push(n);
    else if (kind === 'character' || kind === 'stage3d') stageRole.push(n);
    else if (kind === 'image') stageImage.push(n);
    else if (kind === 'video') stageVideo.push(n);
    else if (kind === 'audio') stageAudio.push(n);
    else if (kind === 'compose') stageCompose.push(n);
    else stageImage.push(n);
  }

  const columns = [
    ...splitLocalCols(stageText, MAX_ROWS),
    ...splitLocalCols(stageRole, MAX_ROWS),
    ...splitLocalCols(stageImage, MAX_ROWS),
    ...splitLocalCols(stageVideo, MAX_ROWS),
  ];
  const tail = [...stageAudio, ...stageCompose];
  if (tail.length <= MAX_ROWS) {
    if (tail.length > 0) columns.push(tail);
  } else {
    columns.push(...splitLocalCols(stageAudio, MAX_ROWS));
    columns.push(...splitLocalCols(stageCompose, MAX_ROWS));
  }

  const posById = new Map();
  let curX = 80;
  for (const col of columns) {
    if (!col || col.length === 0) continue;
    let curY = 80;
    let maxColW = 0;
    for (const n of col) {
      const kind = normalizeNodeKind(n.type);
      const dims = getCardDimensions(kind, n?.data?.ratio || '16:9', n?.data?.actualWidth || 0, n?.data?.actualHeight || 0);
      const cardH = dims.h + 36;
      posById.set(n.id, { x: Math.round(curX), y: Math.round(curY) });
      curY += cardH + ROW_GAP;
      if (dims.w > maxColW) maxColW = dims.w;
    }
    curX += maxColW + COL_GAP;
  }

  return list.map((n) => (
    n && posById.has(n.id)
      ? { ...n, position: posById.get(n.id) }
      : n
  ));
}

/**
 * 构建 3D 导演台导出后并排追加的首帧/尾帧/运镜预演视频卡片规格。
 */
function buildStage3DSideCardSpecs(d3Meta, { savedStartPath = '', savedEndPath = '', labels = {} } = {}) {
  if (!d3Meta || d3Meta.webglFallbackOnly) return [];
  const specs = [];
  if (savedStartPath) {
    specs.push({
      type: 'image',
      edgeLabel: labels.firstFrame || '首帧',
      data: {
        title: labels.firstFrameCard || '3D 首帧',
        ratio: '16:9',
        imagePath: savedStartPath,
        badgeText: labels.firstFrameBadge || '3D 首帧',
        status: 'done',
      },
    });
  }
  if (savedEndPath) {
    specs.push({
      type: 'image',
      edgeLabel: labels.lastFrame || '尾帧',
      data: {
        title: labels.lastFrameCard || '3D 尾帧',
        ratio: '16:9',
        imagePath: savedEndPath,
        badgeText: labels.lastFrameBadge || '3D 尾帧',
        status: 'done',
      },
    });
  }
  if (d3Meta.previsMp4Path) {
    specs.push({
      type: 'video',
      edgeLabel: labels.movePreview || '运镜预演',
      data: {
        title: labels.movePreviewCard || '3D 运镜预演',
        ratio: '16:9',
        videoPath: d3Meta.previsMp4Path,
        durationSec: d3Meta.durationSec || 4,
        route: 'motion',
        badgeText: labels.movePreviewBadge || '3D 预演',
        status: 'done',
      },
    });
  }
  return specs;
}

/**
 * 规范化从专家画布钻取进入无限画布的分镜帧列表。
 */
function normalizeDrillFrames(drillContext) {
  if (!drillContext || typeof drillContext !== 'object') return [];
  const rawFrames = Array.isArray(drillContext.visualFrames) && drillContext.visualFrames.length > 0
    ? drillContext.visualFrames
    : (Array.isArray(drillContext.shotAssets) ? drillContext.shotAssets : []);

  return rawFrames
    .map((item, idx) => {
      if (!item) return null;
      const filePath = item.path || item.filePath || '';
      const isVid = item.mediaKind === 'video' || /\.(mp4|mov|webm|mkv)$/i.test(filePath);
      const shotIdx = typeof item.shotIndex === 'number' ? item.shotIndex : idx;
      const shotNo = item.shotNo || shotIdx + 1;
      return {
        shotIndex: shotIdx,
        shotNo,
        filePath,
        isVid,
        prompt: item.visualPrompt || item.prompt || '',
        note: item.note || '',
        isPlaceholder: Boolean(item._placeholder === true || item.isPlaceholder === true),
      };
    })
    .filter((f) => f && f.filePath);
}

module.exports = {
  IMMEDIATE_SYNC_COMMANDS,
  AUTO_FIT_COMMANDS,
  deriveTimelineFromCanvas,
  splitLocalCols,
  computeLocalStoryboardAutoLayout,
  buildStage3DSideCardSpecs,
  normalizeDrillFrames,
};
