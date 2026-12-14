'use strict';
/**
 * v0.0.08 候选包终验打回整改回归：
 * 1) 导出交付包要合并「本次运行目录」里的审校账本；
 * 2) 运行中/待审校时「导出交付包」按钮禁用；
 * 3) 交付包内成片文件名为纯英文；
 * 4) VTT 字幕不重叠；
 * 5) 数量对不上的上游占位图不再顶替第 1 镜。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const reviewLog = require('../shared/review-log.cjs');
const deliveryPackage = require('../electron/services/delivery-package.cjs');
const composer = require('../electron/services/ffmpeg-composer.cjs');

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rec(nodeId, createdAt) {
  return reviewLog.createReviewRecord({
    sopId: 'x', sopVersion: 1, nodeId, nodeTitle: nodeId, decision: 'approve',
    outputHash: `h-${nodeId}`, createdAt,
  });
}

test('mergeReviewLogs 按 reviewId 去重并按时间排序', () => {
  const a = rec('n1', '2026-12-14T10:00:00.000Z');
  const b = rec('n2', '2026-12-14T10:05:00.000Z');
  const merged = reviewLog.mergeReviewLogs([b], [a, b], null);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].nodeId, 'n1');
  assert.equal(merged[1].nodeId, 'n2');
});

test('readRunReviewLogs 从产物目录向上找到运行目录里的 review-log.json', () => {
  const root = tmp('zw-rl-');
  const runDir = path.join(root, 'session-a', 'run_1');
  fs.mkdirSync(path.join(runDir, 'frames'), { recursive: true });
  const records = [rec('n3b_review', '2026-12-14T10:00:00.000Z'), rec('n6_review', '2026-12-14T10:01:00.000Z')];
  fs.writeFileSync(path.join(runDir, 'review-log.json'), JSON.stringify(records));
  fs.writeFileSync(path.join(runDir, 'frames', 'frame-01.png'), 'x');
  fs.writeFileSync(path.join(runDir, 'video-1080p.mp4'), 'x');
  const got = reviewLog.readRunReviewLogs([
    path.join(runDir, 'frames', 'frame-01.png'),
    { path: path.join(runDir, 'video-1080p.mp4') },
    '',
  ]);
  assert.equal(got.length, 2);
  assert.deepEqual(got.map((r) => r.decision), ['approve', 'approve']);
  // 找不到、坏文件都不抛错
  assert.deepEqual(reviewLog.readRunReviewLogs([path.join(root, 'nope', 'a.png')]), []);
  fs.writeFileSync(path.join(runDir, 'review-log.json'), '{bad');
  assert.deepEqual(reviewLog.readRunReviewLogs([path.join(runDir, 'video-1080p.mp4')]), []);
});

test('导出交付包写入合并后的审校账本，且中文成片名改为纯英文', async () => {
  const root = tmp('zw-pack-');
  const runDir = path.join(root, 'run');
  fs.mkdirSync(runDir, { recursive: true });
  const legacy = path.join(runDir, '成片-1080p.mp4');
  fs.writeFileSync(legacy, Buffer.alloc(64, 1));
  const records = [rec('n3b_review', '2026-12-14T10:00:00.000Z'), rec('n6_review', '2026-12-14T10:01:00.000Z')];
  fs.writeFileSync(path.join(runDir, 'review-log.json'), JSON.stringify(records));
  const res = await deliveryPackage.exportDeliveryPackage({
    projectTitle: 'T',
    sop: { meta: { id: 'demo', name: 'T' }, nodes: [] },
    sopVersion: 1,
    reviewLog: reviewLog.mergeReviewLogs([], reviewLog.readRunReviewLogs([legacy])),
    artifacts: [legacy],
    outDir: path.join(root, 'out'),
    allowedRoots: [root],
  });
  assert.equal(res.ok, true, res.error);
  const names = (res.files || []).map((f) => String(f.name || f.path || f));
  const joined = names.join('\n');
  assert.match(joined, /video-1080p\.mp4/);
  assert.doesNotMatch(joined, /成片/);
  assert.equal(res.reviewSummary.approves, 2);
});

test('VTT 与 SRT 字幕时间轴互不重叠', () => {
  const shots = [
    { shotNo: 1, durationSec: 4, narration: '第一句旁白内容' },
    { shotNo: 2, durationSec: 6, narration: '第二句旁白内容' },
    { shotNo: 3, durationSec: 6, narration: '末镜旁白内容' },
  ];
  const out = composer.buildAlignedSubtitles(shots, [], '收尾号召一句话', 0);
  for (const text of [out.vttText, out.srtText]) {
    const cues = [...text.matchAll(/(\d+):(\d+):(\d+)[.,](\d+) --> (\d+):(\d+):(\d+)[.,](\d+)/g)].map((m) => ({
      s: (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4]) / 1000,
      e: (+m[5]) * 3600 + (+m[6]) * 60 + (+m[7]) + (+m[8]) / 1000,
    }));
    assert.ok(cues.length >= 3);
    for (let i = 1; i < cues.length; i += 1) {
      assert.ok(cues[i].s >= cues[i - 1].e - 0.001, `第 ${i + 1} 条与上一条重叠`);
    }
  }
});

test('首启向导：运行中或待审校时禁用导出交付包按钮', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'FirstRunWizard.jsx'), 'utf8');
  assert.match(src, /const runInProgress = runInfo\.phase === 'running' \|\| runInfo\.phase === 'waiting_review'/);
  assert.match(src, /disabled=\{deliveryBusy \|\| runInProgress\}/);
  assert.match(src, /if \(!demo && \(runInfo\.phase === 'running' \|\| runInfo\.phase === 'waiting_review'\)\)/);
  const i18n = require('../shared/i18n.cjs');
  assert.ok(JSON.stringify(i18n).includes('onboarding.exportWaitHint'));
});

test('合成节点：数量对不上的上游占位图会被丢弃重渲染', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'services', 'node-executors.cjs'), 'utf8');
  assert.match(src, /const frameSetMismatch = visualFrames\.length !== shots\.length;/);
  assert.match(src, /!\(frameSetMismatch && \(f\.isPlaceholder \|\| f\._placeholder\)\)/);
});
