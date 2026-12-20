'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createTransactionManager } = require('../shared/command-transaction.cjs');

function makeDoc(extra = {}) {
  return {
    docId: 'doc_tx_test',
    revision: 0,
    assets: { characters: {}, scenes: {}, voices: {}, tokens: {} },
    canvas: {
      nodes: [
        { id: 'n1', type: 'image', position: { x: 0, y: 0 }, data: { title: '镜头1', prompt: '初版' } },
      ],
      edges: [],
    },
    shots: {},
    ...extra,
  };
}

test('TX-01: 人类与 Agent 写入统一走事务，支持全局 Undo / Redo 且新写入截断 Redo 分支', () => {
  const commits = [];
  const mgr = createTransactionManager({
    initialDoc: makeDoc(),
    maxHistory: 50,
    onCommit: (ev) => commits.push(ev),
  });

  // 1) 人类编辑节点标题
  const r1 = mgr.execute({
    label: '修改镜头1标题',
    actor: 'user',
    source: 'canvas-ui',
    mutate: (draft) => {
      draft.canvas.nodes[0].data.title = '开场特写';
    },
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.revision, 1);
  assert.equal(mgr.getDocument().canvas.nodes[0].data.title, '开场特写');
  assert.equal(mgr.canUndo(), true);
  assert.equal(mgr.canRedo(), false);

  // 2) Agent 批量新增节点并连线
  const r2 = mgr.execute({
    label: 'Agent 补充分镜2',
    actor: 'agent',
    source: 'agent-tool:infinite_add_node',
    mutate: (draft) => {
      draft.canvas.nodes.push({ id: 'n2', type: 'video', position: { x: 300, y: 0 }, data: { title: '动态镜头2' } });
      draft.canvas.edges.push({ id: 'e1', source: 'n1', target: 'n2' });
    },
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.revision, 2);
  assert.equal(mgr.getDocument().canvas.nodes.length, 2);

  // 3) 人类一键 Undo 撤销 Agent 的整笔事务
  const u1 = mgr.undo();
  assert.equal(u1.ok, true);
  assert.equal(u1.undoneTx.actor, 'agent');
  assert.equal(mgr.getDocument().canvas.nodes.length, 1);
  assert.equal(mgr.getDocument().canvas.edges.length, 0);
  assert.equal(mgr.getDocument().canvas.nodes[0].data.title, '开场特写');
  assert.equal(mgr.canRedo(), true);

  // 4) Redo 恢复 Agent 的修改
  const redo1 = mgr.redo();
  assert.equal(redo1.ok, true);
  assert.equal(mgr.getDocument().canvas.nodes.length, 2);
  assert.equal(mgr.canRedo(), false);

  // 5) Undo 一次后发起新事务，Redo 分支必须被清空
  mgr.undo();
  const r3 = mgr.execute({
    label: '改用新提示词',
    actor: 'user',
    source: 'canvas-ui',
    mutate: (draft) => {
      draft.canvas.nodes[0].data.prompt = '晨雾山谷';
    },
  });
  assert.equal(r3.ok, true);
  assert.equal(mgr.canRedo(), false);
  assert.equal(mgr.getDocument().canvas.nodes.length, 1);
  assert.equal(mgr.getDocument().canvas.nodes[0].data.prompt, '晨雾山谷');
  assert.ok(commits.length >= 4);
});

test('TX-02: 事务失败原子回滚 & 乐观锁 expectedRevision 拒绝脏覆盖', () => {
  const mgr = createTransactionManager({
    initialDoc: makeDoc(),
    validate: (doc) => {
      const bad = doc.canvas.nodes.some((n) => !String(n.data?.title || '').trim());
      return bad ? { ok: false, errors: ['节点标题不能为空'] } : { ok: true, errors: [] };
    },
  });

  // 1) 中途抛错：前一半修改必须完整回滚
  const failThrow = mgr.execute({
    label: '异常事务',
    actor: 'agent',
    mutate: (draft) => {
      draft.canvas.nodes[0].data.prompt = '半成品脏数据';
      throw new Error('模拟执行异常');
    },
  });
  assert.equal(failThrow.ok, false);
  assert.equal(failThrow.code, 'TRANSACTION_ABORTED');
  assert.equal(mgr.getDocument().canvas.nodes[0].data.prompt, '初版');
  assert.equal(mgr.getDocument().revision, 0);
  assert.equal(mgr.canUndo(), false);

  // 2) 校验不通过：同样原子回滚
  const failValidate = mgr.execute({
    label: '清空标题',
    actor: 'user',
    mutate: (draft) => {
      draft.canvas.nodes[0].data.title = '   ';
    },
  });
  assert.equal(failValidate.ok, false);
  assert.equal(failValidate.code, 'VALIDATION_FAILED');
  assert.equal(mgr.getDocument().canvas.nodes[0].data.title, '镜头1');
  assert.equal(mgr.getDocument().revision, 0);

  // 3) Agent 提交将 revision 推到 1；前端携带过期 expectedRevision=0 必须被拒绝
  const agentWrite = mgr.execute({
    label: 'Agent 更新提示词',
    actor: 'agent',
    expectedRevision: 0,
    mutate: (draft) => {
      draft.canvas.nodes[0].data.prompt = 'Agent 新版';
    },
  });
  assert.equal(agentWrite.ok, true);
  assert.equal(agentWrite.revision, 1);

  const staleUiSave = mgr.execute({
    label: '前端过期防抖保存',
    actor: 'user',
    expectedRevision: 0,
    mutate: (draft) => {
      draft.canvas.nodes[0].data.prompt = '旧版覆盖';
    },
  });
  assert.equal(staleUiSave.ok, false);
  assert.equal(staleUiSave.code, 'REVISION_CONFLICT');
  assert.equal(staleUiSave.currentRevision, 1);
  assert.equal(mgr.getDocument().canvas.nodes[0].data.prompt, 'Agent 新版');
});

test('TX-03: 批量合并事务与按 scopeKey 串行异步写队列消除并发竞态', async () => {
  const mgr = createTransactionManager({ initialDoc: makeDoc() });

  // 批量操作合并为单条 Undo 历史
  const batchRes = mgr.executeBatch({
    label: '一键套用风格包',
    actor: 'agent',
    steps: [
      (d) => { d.canvas.nodes[0].data.style = 'cyber'; },
      (d) => { d.assets.tokens.t1 = { id: 't1', primary: '#2C6E69' }; },
    ],
  });
  assert.equal(batchRes.ok, true);
  assert.equal(mgr.getHistorySummary().undoCount, 1);
  mgr.undo();
  assert.equal(mgr.getDocument().canvas.nodes[0].data.style, undefined);
  assert.equal(mgr.getDocument().assets.tokens.t1, undefined);

  // 同一个 boardId 的异步写必须严格按入队顺序串行完成，不同 boardId 可并发
  const trace = [];
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const p1 = mgr.enqueueScopeWrite('board:A', async () => {
    trace.push('A1-start');
    await delay(35);
    trace.push('A1-end');
    return 'A1';
  });
  const p2 = mgr.enqueueScopeWrite('board:A', async () => {
    trace.push('A2-start');
    await delay(5);
    trace.push('A2-end');
    return 'A2';
  });
  const p3 = mgr.enqueueScopeWrite('board:B', async () => {
    trace.push('B1-start');
    await delay(10);
    trace.push('B1-end');
    return 'B1';
  });

  const results = await Promise.all([p1, p2, p3]);
  assert.deepEqual(results, ['A1', 'A2', 'B1']);
  assert.ok(trace.indexOf('A1-end') < trace.indexOf('A2-start'), `同 scope 必须严格串行: ${trace.join(',')}`);
  assert.ok(trace.indexOf('B1-start') < trace.indexOf('A1-end'), `不同 scope 应互不阻塞并发: ${trace.join(',')}`);
});
