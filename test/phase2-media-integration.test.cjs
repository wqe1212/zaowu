'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createEmptyDocument, upsertCanvasNode, upsertCanvasEdge } = require('../shared/document-graph.cjs');
const nleExporter = require('../electron/services/nle-exporter.cjs');
const motionRenderer = require('../electron/services/html-motion-renderer.cjs');
const workflowRunner = require('../electron/services/workflow-runner.cjs');

test('P2-INT-01: nle-exporter 从 DocumentGraph 一次性落盘 OTIO + CMX 3600 EDL + FCPXML + 剪映草稿', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-p2-nle-'));
  try {
    let doc = createEmptyDocument({ docId: 'doc_export', title: '品牌宣传片' });
    doc = upsertCanvasNode(doc, {
      id: 'v1',
      type: 'video',
      position: { x: 0, y: 0 },
      data: { title: '镜1', videoPath: path.join(tmpDir, 's1.mp4'), durationSec: 3 },
    });
    doc = upsertCanvasNode(doc, {
      id: 'v2',
      type: 'video',
      position: { x: 300, y: 0 },
      data: { title: '镜2', videoPath: path.join(tmpDir, 's2.mp4'), durationSec: 4 },
    });
    doc = upsertCanvasEdge(doc, { id: 'e1', source: 'v1', target: 'v2' });

    const bundle = nleExporter.exportEditorialBundleFromDocument({
      document: doc,
      outDir: tmpDir,
      name: 'BrandSpot',
      fps: 25,
    });
    assert.equal(bundle.ok, true);
    assert.ok(fs.existsSync(bundle.otio.outPath));
    assert.ok(fs.existsSync(bundle.edl.outPath));
    assert.ok(fs.existsSync(bundle.fcpxml.outPath));
    assert.ok(fs.existsSync(path.join(bundle.jianying.draftDir, 'draft_content.json')));

    const parsedOtio = nleExporter.parseOpenTimelineIO(fs.readFileSync(bundle.otio.outPath, 'utf8'));
    assert.equal(parsedOtio.ok, true);
    assert.equal(parsedOtio.timeline.tracks.find((t) => t.kind === 'video').clips.length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('P2-INT-02: html-motion-renderer 与 workflow-runner 均已接线共享确定性帧函数与增量 DAG 内核', () => {
  assert.equal(typeof motionRenderer.evaluateFrame, 'function');
  assert.equal(typeof motionRenderer.buildOfflineFrameManifest, 'function');
  const ir = motionRenderer.normalizeTimelineIR({
    fps: 24,
    tracks: [{ id: 'v', kind: 'video', clips: [{ id: 'c1', startSec: 0, durationSec: 1 }] }],
  });
  const manifest = motionRenderer.buildOfflineFrameManifest(ir, { startFrame: 0, endFrame: 5 });
  assert.equal(manifest.frames.length, 6);

  assert.equal(typeof workflowRunner.computeActionCacheKey, 'function');
  assert.equal(typeof workflowRunner.computeDirtySubgraph, 'function');
  assert.equal(typeof workflowRunner.executeIncrementalDag, 'function');
});
