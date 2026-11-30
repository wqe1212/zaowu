'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

let reduceRunEvent;
let emptyRunState;

test.before(async () => {
  const reducerMod = await import(pathToFileURL(path.resolve(__dirname, '../src/app/run-reducer.js')).href);
  const helpersMod = await import(pathToFileURL(path.resolve(__dirname, '../src/app/flow-helpers.js')).href);
  reduceRunEvent = reducerMod.reduceRunEvent;
  emptyRunState = helpersMod.emptyRunState;
});

test('reduceRunEvent 覆盖全生命周期状态转移并忽略已作废运行', () => {
  let state = emptyRunState();
  const superseded = new Set(['run_old']);

  // 已作废的旧运行事件必须被忽略
  const ignoredOld = reduceRunEvent(state, { type: 'run:started', runId: 'run_old', nodeIds: ['n1'] }, superseded);
  assert.equal(ignoredOld, state);

  // 启动运行
  state = reduceRunEvent(state, {
    type: 'run:started',
    runId: 'run_1',
    projectOutDir: 'D:/out/p1',
    nodeIds: ['n1', 'n2', 'n3'],
  }, superseded);
  assert.equal(state.runId, 'run_1');
  assert.equal(state.status, 'running');
  assert.equal(state.projectOutDir, 'D:/out/p1');
  assert.deepEqual(state.nodeStates, { n1: 'idle', n2: 'idle', n3: 'idle' });

  // 不同 runId 事件必须被隔离忽略
  const otherRun = reduceRunEvent(state, { type: 'node:done', runId: 'run_other', nodeId: 'n1', output: { ok: 1 } }, superseded);
  assert.equal(otherRun, state);

  // 节点执行中 -> 完成
  state = reduceRunEvent(state, { type: 'node:running', runId: 'run_1', nodeId: 'n1' }, superseded);
  assert.equal(state.nodeStates.n1, 'running');

  state = reduceRunEvent(state, { type: 'node:done', runId: 'run_1', nodeId: 'n1', output: { script: 'v1' } }, superseded);
  assert.equal(state.nodeStates.n1, 'done');
  assert.deepEqual(state.nodeOutputs.n1, { script: 'v1' });

  // 审核挂起 -> 打回重做环
  state = reduceRunEvent(state, {
    type: 'node:waiting_review',
    runId: 'run_1',
    nodeId: 'n2',
    nodeTitle: '导演审校',
    output: { shots: [1] },
    notice: '请审阅',
    rejectTargets: ['n1'],
  }, superseded);
  assert.equal(state.status, 'waiting_review');
  assert.equal(state.reviewPending?.nodeId, 'n2');

  state = reduceRunEvent(state, {
    type: 'node:rejected_loop',
    runId: 'run_1',
    fromNodeId: 'n2',
    targetNodeId: 'n1',
    resetNodeIds: ['n1', 'n2'],
  }, superseded);
  assert.equal(state.status, 'running');
  assert.equal(state.reviewPending, null);
  assert.equal(state.nodeStates.n1, 'running');
  assert.equal(state.nodeStates.n2, 'idle');
  assert.equal(state.nodeOutputs.n1, undefined);

  // 节点失败与恢复完成
  state = reduceRunEvent(state, { type: 'node:error', runId: 'run_1', nodeId: 'n2', error: '模型超时' }, superseded);
  assert.equal(state.status, 'error');
  assert.equal(state.failedNodeId, 'n2');
  assert.equal(state.nodeErrors.n2, '模型超时');

  state = reduceRunEvent(state, { type: 'run:completed', runId: 'run_1' }, superseded);
  assert.equal(state.status, 'completed');
  assert.equal(state.failedNodeId, '');
  assert.equal(state.error, '');

  // 取消运行态
  const runningState = { ...emptyRunState(), runId: 'run_2', status: 'running', reviewPending: { nodeId: 'n2' } };
  const cancelled = reduceRunEvent(runningState, { type: 'run:cancelled', runId: 'run_2' }, superseded);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.reviewPending, null);
});
