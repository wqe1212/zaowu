'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  computeRejectImpact,
  hasReusableNonPlaceholderOutput,
} = require('../shared/reject-impact.cjs');

function baseNodes() {
  return [
    { id: 'opening', title: '01 开场', kind: 'llm' },
    { id: 'broll', title: '02 B-roll', kind: 'llm' },
    { id: 'review', title: '03 人工审核', kind: 'review', requiresReview: true },
  ];
}

function baseEdges() {
  return [
    { id: 'e1', source: 'opening', target: 'review', edgeType: 'flow' },
    { id: 'e2', source: 'broll', target: 'review', edgeType: 'flow' },
    { id: 'e3', source: 'review', target: 'opening', edgeType: 'reject', maxRetries: 3 },
  ];
}

test('场景 A：opening + broll 两独立并行分支汇入 review，驳回 opening 只重跑 opening/review', () => {
  const impact = computeRejectImpact({
    nodes: baseNodes(),
    edges: baseEdges(),
    targetNodeId: 'opening',
    reviewNodeId: 'review',
    canReuse: () => true,
  });
  assert.equal(impact.ok, true);
  assert.deepEqual(impact.resetNodeIds, ['opening', 'review']);
  assert.deepEqual(impact.reusedNodeIds, ['broll']);
});

test('场景 B：opening -> refine -> review 且 broll -> review，驳回 opening 重跑 opening/refine/review，broll 复用', () => {
  const nodes = [
    { id: 'opening', title: '01 开场', kind: 'llm' },
    { id: 'refine', title: '02 精修', kind: 'llm' },
    { id: 'broll', title: '03 B-roll', kind: 'llm' },
    { id: 'review', title: '04 人工审核', kind: 'review', requiresReview: true },
  ];
  const edges = [
    { id: 'e1', source: 'opening', target: 'refine', edgeType: 'flow' },
    { id: 'e2', source: 'refine', target: 'review', edgeType: 'flow' },
    { id: 'e3', source: 'broll', target: 'review', edgeType: 'flow' },
    { id: 'e4', source: 'review', target: 'opening', edgeType: 'reject', maxRetries: 3 },
  ];
  const impact = computeRejectImpact({
    nodes,
    edges,
    targetNodeId: 'opening',
    reviewNodeId: 'review',
    canReuse: () => true,
  });
  assert.deepEqual(impact.resetNodeIds, ['opening', 'refine', 'review']);
  assert.deepEqual(impact.reusedNodeIds, ['broll']);
});

test('场景 C：refine 加锁后驳回 opening，refine 与 broll 均复用且不出现在 resetNodeIds', () => {
  const nodes = [
    { id: 'opening', title: '01 开场', kind: 'llm' },
    { id: 'refine', title: '02 精修', kind: 'llm', locked: true },
    { id: 'broll', title: '03 B-roll', kind: 'llm' },
    { id: 'review', title: '04 人工审核', kind: 'review', requiresReview: true },
  ];
  const edges = [
    { id: 'e1', source: 'opening', target: 'refine', edgeType: 'flow' },
    { id: 'e2', source: 'refine', target: 'review', edgeType: 'flow' },
    { id: 'e3', source: 'broll', target: 'review', edgeType: 'flow' },
    { id: 'e4', source: 'review', target: 'opening', edgeType: 'reject', maxRetries: 3 },
  ];
  const impact = computeRejectImpact({
    nodes,
    edges,
    targetNodeId: 'opening',
    reviewNodeId: 'review',
    canReuse: () => true,
  });
  assert.deepEqual(impact.resetNodeIds, ['opening', 'review']);
  assert.deepEqual(impact.reusedNodeIds, ['refine', 'broll']);
});

test('锁定但无可复用产出的节点仍进入重跑集', () => {
  const nodes = [
    { id: 'opening', title: '01 开场', kind: 'llm' },
    { id: 'refine', title: '02 精修', kind: 'llm', locked: true },
    { id: 'review', title: '03 审核', kind: 'review', requiresReview: true },
  ];
  const edges = [
    { id: 'e1', source: 'opening', target: 'refine', edgeType: 'flow' },
    { id: 'e2', source: 'refine', target: 'review', edgeType: 'flow' },
    { id: 'e3', source: 'review', target: 'opening', edgeType: 'reject' },
  ];
  const impact = computeRejectImpact({
    nodes,
    edges,
    targetNodeId: 'opening',
    reviewNodeId: 'review',
    canReuse: (id) => id !== 'refine',
  });
  assert.deepEqual(impact.resetNodeIds, ['opening', 'refine', 'review']);
  assert.deepEqual(impact.reusedNodeIds, []);
});

test('无可复用产出的并行分支不虚报为将复用', () => {
  const impact = computeRejectImpact({
    nodes: baseNodes(),
    edges: baseEdges(),
    targetNodeId: 'opening',
    reviewNodeId: 'review',
    canReuse: (id) => id !== 'broll',
  });
  assert.deepEqual(impact.resetNodeIds, ['opening', 'review']);
  assert.deepEqual(impact.reusedNodeIds, []);
});

test('逐镜重做 canSelfRedo 时只重跑审核节点自身，前置已有产出节点归入复用集', () => {
  const impact = computeRejectImpact({
    nodes: baseNodes(),
    edges: baseEdges(),
    targetNodeId: 'review',
    reviewNodeId: 'review',
    canSelfRedo: true,
    canReuse: () => true,
  });
  assert.equal(impact.ok, true);
  assert.deepEqual(impact.resetNodeIds, ['review']);
  assert.deepEqual(impact.reusedNodeIds, ['opening', 'broll']);
});

test('对称性：驳回拓扑序靠后的 broll 分支时，前置独立分支 opening 与共用上游同样归入 reusedNodeIds', () => {
  const nodes = [
    { id: 'script', title: '00 脚本', kind: 'llm' },
    { id: 'opening', title: '01 开场', kind: 'llm' },
    { id: 'broll', title: '02 B-roll', kind: 'llm' },
    { id: 'review', title: '03 审核', kind: 'review', requiresReview: true },
  ];
  const edges = [
    { id: 'e0', source: 'script', target: 'opening', edgeType: 'flow' },
    { id: 'e1', source: 'script', target: 'broll', edgeType: 'flow' },
    { id: 'e2', source: 'opening', target: 'review', edgeType: 'flow' },
    { id: 'e3', source: 'broll', target: 'review', edgeType: 'flow' },
    { id: 'e4', source: 'review', target: 'broll', edgeType: 'reject', maxRetries: 3 },
  ];
  const impact = computeRejectImpact({
    nodes,
    edges,
    targetNodeId: 'broll',
    reviewNodeId: 'review',
    canReuse: () => true,
  });
  assert.equal(impact.ok, true);
  assert.deepEqual(impact.resetNodeIds, ['broll', 'review']);
  assert.deepEqual(impact.reusedNodeIds, ['script', 'opening']);
});

test('节点数组将 broll 写在 opening 之前时，驳回 opening 仍对称识别 broll 为复用节点', () => {
  const nodes = [
    { id: 'broll', title: '02 B-roll', kind: 'llm' },
    { id: 'opening', title: '01 开场', kind: 'llm' },
    { id: 'review', title: '03 审核', kind: 'review', requiresReview: true },
  ];
  const impact = computeRejectImpact({
    nodes,
    edges: baseEdges(),
    targetNodeId: 'opening',
    reviewNodeId: 'review',
    canReuse: () => true,
  });
  assert.equal(impact.ok, true);
  assert.deepEqual(impact.resetNodeIds, ['opening', 'review']);
  assert.deepEqual(impact.reusedNodeIds, ['broll']);
});

test('reject 边不参与下游可达计算，目标节点不存在时返回明确错误', () => {
  const impact = computeRejectImpact({
    nodes: baseNodes(),
    edges: baseEdges(),
    targetNodeId: 'missing',
    reviewNodeId: 'review',
    canReuse: () => true,
  });
  assert.equal(impact.ok, false);
  assert.match(impact.error, /不存在/);
  assert.deepEqual(impact.resetNodeIds, []);
});

test('节点数组乱序时按拓扑顺序输出，前后端口径一致', () => {
  const nodes = [
    { id: 'review', title: '03 审核', kind: 'review' },
    { id: 'opening', title: '01 开场', kind: 'llm' },
    { id: 'broll', title: '02 B-roll', kind: 'llm' },
  ];
  const impact = computeRejectImpact({
    nodes,
    edges: baseEdges(),
    targetNodeId: 'opening',
    reviewNodeId: 'review',
    canReuse: () => true,
  });
  assert.deepEqual(impact.resetNodeIds, ['opening', 'review']);
  assert.deepEqual(impact.reusedNodeIds, ['broll']);
});

test('可复用产出判定：占位、空对象、跳过标记一律视为不可复用', () => {
  assert.equal(hasReusableNonPlaceholderOutput({ text: 'v1' }), true);
  assert.equal(hasReusableNonPlaceholderOutput('v1'), true);
  assert.equal(hasReusableNonPlaceholderOutput([1]), true);
  assert.equal(hasReusableNonPlaceholderOutput(null), false);
  assert.equal(hasReusableNonPlaceholderOutput(''), false);
  assert.equal(hasReusableNonPlaceholderOutput([]), false);
  assert.equal(hasReusableNonPlaceholderOutput({ _placeholder: true, text: 'x' }), false);
  assert.equal(hasReusableNonPlaceholderOutput({ _skipped: true }), false);
  assert.equal(hasReusableNonPlaceholderOutput({}), false);
});
