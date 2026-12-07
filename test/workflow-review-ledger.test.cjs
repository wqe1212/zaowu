'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const runner = require('../electron/services/workflow-runner.cjs');

test('工作流审校通过/驳回自动写入 review-log.json，记录理由、重试与输出哈希', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-review-run-'));
  const logPath = path.join(dir, 'review-log.json');
  const sop = {
    schemaVersion: '1.0',
    meta: { id: 'review-ledger-demo', name: '审校账本演示', version: '1.0.0' },
    inputs: [{ key: 'topic', label: '主题', type: 'text' }],
    nodes: [
      { id: 'n1', title: '01 输入', kind: 'input', slot: 'none', outputSchema: [{ key: 'topic', type: 'string' }] },
      { id: 'n2', title: '02 人工审校', kind: 'review', slot: 'none', requiresReview: true },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2', edgeType: 'flow', label: '送审' },
      { id: 'e2', source: 'n2', target: 'n1', edgeType: 'reject', label: '打回', maxRetries: 2 },
    ],
  };
  try {
    let reviewCount = 0;
    const session = runner.startWorkflowRun({
      runId: 'run_review_ledger',
      sop,
      inputs: { topic: '审校账本测试' },
      outputBaseDir: dir,
      reviewLogPath: logPath,
      onEvent: (ev) => {
        if (ev.type !== 'node:waiting_review') return;
        reviewCount += 1;
        if (reviewCount === 1) {
          setImmediate(() => session.resumeReview({
            __rejected: true,
            reviewNote: '产品露出太晚，打回第 1 镜',
            targetNodeId: 'n1',
            reviewer: '制片人',
            reviewerRole: '制片',
          }, ev.nodeId));
        } else {
          setImmediate(() => session.resumeReview({
            reviewNote: '通过',
            reviewer: '制片人',
            reviewerRole: '制片',
          }, ev.nodeId));
        }
      },
    });
    const result = await session.promise;
    assert.equal(result.ok, true, result.error || '');
    assert.equal(reviewCount, 2, '应先驳回一次、再通过一次');
    assert.equal(fs.existsSync(logPath), true);
    const log = JSON.parse(fs.readFileSync(logPath, 'utf8'));
    assert.equal(log.length, 2);
    assert.equal(log[0].decision, 'reject');
    assert.equal(log[0].note, '产品露出太晚，打回第 1 镜');
    assert.equal(log[0].targetNodeId, 'n1');
    assert.equal(log[0].attempt, 1);
    assert.equal(log[0].maxRetries, 2);
    assert.equal(log[0].reviewer, '制片人');
    assert.equal(log[0].reviewerRole, '制片');
    assert.match(log[0].outputHash, /^[a-f0-9]{64}$/);
    assert.equal(log[1].decision, 'approve');
    assert.match(log[1].outputHash, /^[a-f0-9]{64}$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('审校达到最大退回次数时记录 applied=false，不整轮失败', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-review-max-'));
  const logPath = path.join(dir, 'review-log.json');
  const sop = {
    schemaVersion: '1.0',
    meta: { id: 'review-max-demo', name: '审校上限演示', version: '1.0.0' },
    inputs: [{ key: 'topic', label: '主题', type: 'text' }],
    nodes: [
      { id: 'n1', title: '01 输入', kind: 'input', slot: 'none', outputSchema: [{ key: 'topic', type: 'string' }] },
      { id: 'n2', title: '02 人工审校', kind: 'review', slot: 'none', requiresReview: true },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2', edgeType: 'flow' },
      { id: 'e2', source: 'n2', target: 'n1', edgeType: 'reject', maxRetries: 0 },
    ],
  };
  try {
    let reviewCount = 0;
    const session = runner.startWorkflowRun({
      runId: 'run_review_max',
      sop,
      inputs: { topic: '上限测试' },
      outputBaseDir: dir,
      reviewLogPath: logPath,
      onEvent: (ev) => {
        if (ev.type !== 'node:waiting_review') return;
        reviewCount += 1;
        if (reviewCount === 1) {
          setImmediate(() => session.resumeReview({
            __rejected: true,
            reviewNote: '再改一版',
            targetNodeId: 'n1',
          }, ev.nodeId));
        } else {
          setImmediate(() => session.resumeReview({ reviewNote: '直接通过' }, ev.nodeId));
        }
      },
    });
    const result = await session.promise;
    assert.equal(result.ok, true);
    const log = JSON.parse(fs.readFileSync(logPath, 'utf8'));
    assert.equal(log.length, 2);
    assert.equal(log[0].decision, 'reject');
    assert.equal(log[0].applied, false);
    assert.equal(log[0].attempt, 0);
    assert.equal(log[0].maxRetries, 0);
    assert.equal(log[1].decision, 'approve');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
