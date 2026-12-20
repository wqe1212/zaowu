'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createEmptyDocument,
  upsertCanvasNode,
  upsertCanvasEdge,
  upsertShotLayer,
} = require('../shared/document-graph.cjs');
const {
  documentToTimelineIR,
  exportOpenTimelineIO,
  parseOpenTimelineIO,
  exportCmx3600Edl,
  validateEditorialExport,
} = require('../shared/editorial-interchange.cjs');

function makeEditorialDoc() {
  let doc = createEmptyDocument({ docId: 'doc_nle_01', title: '秋季品牌广告' });
  doc = upsertCanvasNode(doc, {
    id: 'vid_1',
    type: 'video',
    position: { x: 100, y: 100 },
    data: { title: '开场晨光', videoPath: '/media/shot_01.mp4', durationSec: 3 },
  });
  doc = upsertCanvasNode(doc, {
    id: 'vid_2',
    type: 'video',
    position: { x: 420, y: 100 },
    data: { title: '产品特写', videoPath: '/media/shot_02.mp4', durationSec: 4 },
  });
  doc = upsertCanvasNode(doc, {
    id: 'aud_1',
    type: 'audio',
    position: { x: 100, y: 320 },
    data: { title: '旁白主轨', audioPath: '/media/vo_full.wav', durationSec: 7 },
  });
  doc = upsertCanvasEdge(doc, { id: 'e1', source: 'vid_1', target: 'vid_2' });
  doc = upsertShotLayer(doc, 'vid_1', {
    id: 'txt_1',
    kind: 'text',
    text: '把流程交还造物',
    startSec: 0.5,
    durationSec: 2,
  });
  return doc;
}

test('EI-01: 从统一 DocumentGraph 编译标准 TimelineIR 并通过交付前预检', () => {
  const doc = makeEditorialDoc();
  const ir = documentToTimelineIR(doc, { fps: 25, width: 1920, height: 1080 });
  assert.equal(ir.fps, 25);
  assert.equal(ir.durationSec, 7);
  const videoTrack = ir.tracks.find((t) => t.kind === 'video');
  const audioTrack = ir.tracks.find((t) => t.kind === 'audio');
  assert.ok(videoTrack && videoTrack.clips.length === 2);
  assert.ok(audioTrack && audioTrack.clips.length === 1);
  assert.equal(videoTrack.clips[0].startSec, 0);
  assert.equal(videoTrack.clips[1].startSec, 3);

  const check = validateEditorialExport(ir);
  assert.equal(check.ok, true, `合规时间轴应通过预检: ${(check.errors || []).join('; ')}`);
});

test('EI-02: 导出标准 OpenTimelineIO (Timeline.1) 并支持无损往返解析', () => {
  const ir = documentToTimelineIR(makeEditorialDoc(), { fps: 25 });
  const otio = exportOpenTimelineIO(ir, { name: '秋季品牌广告' });
  assert.equal(otio.object.OTIO_SCHEMA, 'Timeline.1');
  assert.equal(otio.object.name, '秋季品牌广告');
  assert.equal(otio.object.tracks.OTIO_SCHEMA, 'Stack.1');
  assert.ok(otio.object.tracks.children.length >= 2);
  assert.equal(typeof otio.json, 'string');

  const parsed = parseOpenTimelineIO(otio.json);
  assert.equal(parsed.ok, true, `OTIO 反向解析失败: ${(parsed.errors || []).join('; ')}`);
  assert.equal(parsed.timeline.fps, 25);
  const vTrack = parsed.timeline.tracks.find((t) => t.kind === 'video');
  assert.equal(vTrack.clips.length, 2);
  assert.equal(vTrack.clips[0].src, '/media/shot_01.mp4');
  assert.equal(vTrack.clips[1].durationSec, 4);
});

test('EI-03: 导出符合工业标准的 CMX 3600 EDL 时间码表', () => {
  const ir = documentToTimelineIR(makeEditorialDoc(), { fps: 25 });
  const edl = exportCmx3600Edl(ir, { title: 'ZAOWU_LAUNCH' });
  assert.match(edl, /^TITLE:\s+ZAOWU_LAUNCH/m);
  assert.match(edl, /FCM:\s+NON-DROP FRAME/);
  assert.match(edl, /001\s+\S+\s+V\s+C\s+00:00:00:00\s+00:00:03:00\s+00:00:00:00\s+00:00:03:00/);
  assert.match(edl, /002\s+\S+\s+V\s+C\s+00:00:00:00\s+00:00:04:00\s+00:00:03:00\s+00:00:07:00/);
  assert.match(edl, /\*\s+FROM CLIP NAME:/);
});
