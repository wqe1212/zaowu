'use strict';
const assert = require('node:assert');
const { test } = require('node:test');
const { simulateCoalescedCommits, createChunkArrivalSimulator } = require('../shared/frame-batcher.cjs');
const { auditSyncIo } = require('../scripts/verify-sync-io.cjs');

test('V6-P1: 500 个流式 chunk 经 33ms 合帧后提交 ≤75 次（降幅 ≥85%）', () => {
  const times = createChunkArrivalSimulator({ chunks: 500, durationMs: 1000 });
  const commits = simulateCoalescedCommits(times, 33);
  const reduction = 1 - commits / 500;
  console.log(`[perf] 合帧：500 chunk -> ${commits} 次提交，降幅 ${(reduction * 100).toFixed(1)}%`);
  assert.ok(commits <= 75, `合帧后提交应 ≤75 次，实测 ${commits}`);
  assert.ok(reduction >= 0.85, `降幅应 ≥85%，实测 ${(reduction * 100).toFixed(1)}%`);
});

test('V6-P2: 热路径同步 IO 审计 PASS，未标注同步调用为 0', () => {
  const audit = auditSyncIo();
  console.log(`[perf] 同步 IO：${audit.totals.before} -> ${audit.totals.now}，未标注 ${audit.totals.unmarked}`);
  assert.equal(audit.hotPathClear, true);
  assert.equal(audit.totals.unmarked, 0, '所有剩余同步 IO 必须标注 [legacy-sync]');
  for (const row of audit.rows) {
    assert.equal(row.asyncSyncIo, 0, `${row.file} 的异步主路径不得出现同步 IO`);
  }
});
