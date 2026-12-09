'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sopRepo = require('../electron/services/sop-repo.cjs');
const sopHistory = require('../electron/services/sop-history.cjs');
const { hashSop, diffSop, formatDiffSummary } = require('../shared/sop-version.cjs');
const { createReviewRecord, appendReviewRecord, summarizeReviewLog } = require('../shared/review-log.cjs');

function makeSop() {
  return {
    schemaVersion: '1.0',
    meta: { id: 'version-demo', name: '版本化演示', version: '1.0.0', category: '测试' },
    inputs: [{ key: 'topic', label: '主题', type: 'text' }],
    nodes: [
      {
        id: 'n1',
        title: '01 输入',
        kind: 'input',
        slot: 'none',
        systemPrompt: '',
        position: { x: 40, y: 40 },
      },
      {
        id: 'n2',
        title: '02 导演脚本',
        kind: 'llm',
        slot: 'llm',
        systemPrompt: '写一个 30 秒短片脚本',
        requiresReview: true,
        position: { x: 360, y: 40 },
      },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2', edgeType: 'flow', label: '需求' },
      { id: 'e2', source: 'n2', target: 'n1', edgeType: 'reject', label: '打回', maxRetries: 2 },
    ],
  };
}

test('SOP 保存自动生成 v1，修改后生成 v2，重复保存不重复快照', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-sop-version-'));
  const filePath = path.join(dir, 'version-demo.sop.json');
  try {
    const first = sopRepo.saveWorkflow(filePath, makeSop(), { note: '初版' });
    assert.equal(first.ok, true);
    assert.equal(first.history.ok, true);
    assert.equal(first.history.created, true);
    assert.equal(first.history.version, 1);

    const v1 = sopHistory.readVersion(filePath, 1);
    assert.equal(v1.ok, true);
    assert.equal(v1.manifest.sha256, hashSop(v1.sop));
    assert.equal(v1.manifest.note, '初版');

    const secondSop = makeSop();
    secondSop.nodes[1].systemPrompt = '写一个 15 秒快节奏短片脚本，前 3 秒必须出现产品';
    secondSop.nodes.push({
      id: 'n3', title: '03 审校', kind: 'review', slot: 'none', requiresReview: true, position: { x: 680, y: 40 },
    });
    secondSop.edges.push({ id: 'e3', source: 'n2', target: 'n3', edgeType: 'flow', label: '脚本送审' });
    const second = sopRepo.saveWorkflow(filePath, secondSop, { note: '改钩子并加审校' });
    assert.equal(second.ok, true);
    assert.equal(second.history.created, true);
    assert.equal(second.history.version, 2);

    const diff = sopHistory.diffVersions(filePath, 1, 2);
    assert.equal(diff.ok, true);
    assert.equal(diff.diff.summary.nodesChanged, 1);
    assert.equal(diff.diff.summary.nodesAdded, 1);
    assert.equal(diff.diff.summary.edgesAdded, 1);
    assert.match(formatDiffSummary(diff.diff), /节点 \+1/);
    assert.ok(diff.diff.nodesChanged[0].fields.some((f) => f.path === 'systemPrompt'));

    const duplicate = sopRepo.saveWorkflow(filePath, secondSop, { note: '无改动再保存' });
    assert.equal(duplicate.history.created, false);
    assert.equal(duplicate.history.version, 2);
    assert.equal(sopHistory.listVersions(filePath).versions.length, 2);

    const restored = sopHistory.restoreVersion(filePath, 1);
    assert.equal(restored.ok, true);
    assert.equal(restored.sop.nodes.length, 2);
    const rollback = sopRepo.saveWorkflow(filePath, restored.sop, { note: '回滚到 v1' });
    assert.equal(rollback.history.created, true);
    assert.equal(rollback.history.version, 3);
    assert.match(sopHistory.readVersion(filePath, 3).manifest.note, /回滚到 v1/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('审校驳回账本记录理由、目标节点、重试次数与输出哈希', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-review-log-'));
  const filePath = path.join(dir, 'version-demo.sop.json');
  try {
    sopRepo.saveWorkflow(filePath, makeSop());
    const reject = createReviewRecord({
      sopId: 'version-demo',
      sopVersion: 1,
      nodeId: 'n2',
      nodeTitle: '02 导演脚本',
      decision: 'reject',
      note: '产品露出太晚，打回第 1 镜',
      targetNodeId: 'n1',
      targetNodeTitle: '01 输入',
      attempt: 1,
      maxRetries: 2,
      output: { script: '旧脚本' },
      reviewer: '制片人',
      reviewerRole: '制片',
    });
    assert.equal(reject.decision, 'reject');
    assert.ok(reject.outputHash.length === 64);

    const appended = sopHistory.appendReview(filePath, 1, reject);
    assert.equal(appended.ok, true);
    assert.equal(appended.records.length, 1);

    const approve = createReviewRecord({
      sopId: 'version-demo',
      sopVersion: 1,
      nodeId: 'n2',
      nodeTitle: '02 导演脚本',
      decision: 'approve',
      note: '通过',
      attempt: 1,
      maxRetries: 2,
      output: { script: '新脚本' },
      reviewer: '制片人',
      reviewerRole: '制片',
    });
    assert.equal(sopHistory.appendReview(filePath, 1, approve).ok, true);
    const log = sopHistory.readReviewLog(filePath, 1);
    assert.equal(log.length, 2);
    assert.equal(log[0].note, '产品露出太晚，打回第 1 镜');
    assert.equal(log[0].targetNodeId, 'n1');
    assert.equal(log[0].attempt, 1);
    assert.equal(log[1].decision, 'approve');
    const summary = summarizeReviewLog(log);
    assert.equal(summary.total, 2);
    assert.equal(summary.rejects, 1);
    assert.equal(summary.approves, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('审校记录校验拒绝空理由驳回，append-only 不覆盖历史', () => {
  const bad = createReviewRecord({ nodeId: 'n1', decision: 'reject', note: '', output: {} });
  const res = appendReviewRecord([], bad);
  assert.equal(res.ok, false);
  assert.match(res.errors.join(' '), /驳回必须填写理由/);

  const good = createReviewRecord({ nodeId: 'n1', decision: 'approve', output: { ok: true } });
  const one = appendReviewRecord([], good);
  assert.equal(one.ok, true);
  const two = appendReviewRecord(one.records, createReviewRecord({ nodeId: 'n1', decision: 'approve', output: { ok: true, v: 2 } }));
  assert.equal(two.records.length, 2);
  assert.equal(one.records.length, 1);
});

test('diffSop 能识别节点新增/删除/字段改动与驳回边变化', () => {
  const a = makeSop();
  const b = makeSop();
  b.nodes[1].systemPrompt = '新提示词';
  b.nodes = b.nodes.filter((n) => n.id !== 'n1');
  b.nodes.push({ id: 'n3', title: '03 新审校', kind: 'review', slot: 'none', requiresReview: true });
  const rejectEdge = b.edges.find((e) => e.edgeType === 'reject');
  rejectEdge.maxRetries = 5;
  b.edges.push({ id: 'e3', source: 'n3', target: 'n1', edgeType: 'reject', maxRetries: 3 });
  const diff = diffSop(a, b);
  assert.ok(diff.summary.nodesRemoved >= 1);
  assert.ok(diff.summary.nodesAdded >= 1);
  assert.ok(diff.summary.edgesAdded >= 1);
  assert.ok(diff.summary.nodesChanged >= 1);
  assert.ok(diff.summary.edgesChanged >= 1);
});
