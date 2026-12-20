'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createStatechart,
  createTurnStatechart,
  createNodeExecutionStatechart,
} = require('../shared/lifecycle-statecharts.cjs');

test('SC-01: 通用声明式 Statechart 拒绝非法跃迁并保留不可变历史轨迹', () => {
  const sm = createStatechart({
    id: 'demo',
    initial: 'idle',
    context: { count: 0 },
    states: {
      idle: { on: { START: { target: 'running', action: (ctx) => ({ ...ctx, count: ctx.count + 1 }) } } },
      running: {
        on: {
          FINISH: { target: 'done', guard: (ctx) => ctx.count > 0 },
        },
      },
      done: { final: true },
    },
  });

  assert.equal(sm.getState().value, 'idle');
  // 非法跃迁直接拦截
  const bad = sm.send('FINISH');
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'INVALID_TRANSITION');
  assert.equal(sm.getState().value, 'idle');

  // 合法跃迁
  const ok1 = sm.send('START');
  assert.equal(ok1.ok, true);
  assert.equal(sm.getState().value, 'running');
  assert.equal(sm.getState().context.count, 1);

  const ok2 = sm.send('FINISH');
  assert.equal(ok2.ok, true);
  assert.equal(sm.getState().value, 'done');
  assert.equal(sm.getHistory().length, 2);

  // 终态禁止再跃迁
  const afterFinal = sm.send('START');
  assert.equal(afterFinal.ok, false);
  assert.equal(afterFinal.code, 'FINAL_STATE_LOCKED');
});

test('SC-02: 会话回合状态机严格隔离 sessionId/turnId，中止后彻底拦截晚到流式事件', () => {
  const turn = createTurnStatechart({ sessionId: 'sess_A', turnId: 'turn_1' });
  assert.equal(turn.getState().value, 'idle');

  assert.equal(turn.send('START', { sessionId: 'sess_A', turnId: 'turn_1' }).ok, true);
  assert.equal(turn.getState().value, 'streaming');

  // 跨会话串台事件必须被拦截
  const crossSess = turn.send('STREAM_DELTA', { sessionId: 'sess_B', turnId: 'turn_1', delta: '串台内容' });
  assert.equal(crossSess.ok, false);
  assert.equal(crossSess.code, 'STALE_TURN_OR_SESSION_MISMATCH');

  // 过期 turnId 事件必须被拦截
  const staleTurn = turn.send('STREAM_DELTA', { sessionId: 'sess_A', turnId: 'turn_0', delta: '旧回合' });
  assert.equal(staleTurn.ok, false);
  assert.equal(staleTurn.code, 'STALE_TURN_OR_SESSION_MISMATCH');

  // 工具 -> 审批 -> 恢复流式 -> 中止
  assert.equal(turn.send('TOOL_CALL', { sessionId: 'sess_A', turnId: 'turn_1', toolName: 'generate_media' }).ok, true);
  assert.equal(turn.getState().value, 'awaiting_tool');
  assert.equal(turn.send('REQUEST_PERMISSION', { sessionId: 'sess_A', turnId: 'turn_1', requestId: 'perm_1' }).ok, true);
  assert.equal(turn.getState().value, 'awaiting_permission');
  assert.equal(turn.send('RESOLVE_PERMISSION', { sessionId: 'sess_A', turnId: 'turn_1', approved: true }).ok, true);
  assert.equal(turn.getState().value, 'awaiting_tool');
  assert.equal(turn.send('TOOL_RESULT', { sessionId: 'sess_A', turnId: 'turn_1' }).ok, true);
  assert.equal(turn.getState().value, 'streaming');

  // 用户手动中止回合
  assert.equal(turn.send('ABORT', { sessionId: 'sess_A', turnId: 'turn_1', reason: 'user_cancel' }).ok, true);
  assert.equal(turn.getState().value, 'aborted');

  // 中止后晚到的 STREAM_DELTA / COMPLETE 绝不能拉回 streaming 或覆盖为 completed
  const lateDelta = turn.send('STREAM_DELTA', { sessionId: 'sess_A', turnId: 'turn_1', delta: '晚到片段' });
  assert.equal(lateDelta.ok, false);
  const lateComplete = turn.send('COMPLETE', { sessionId: 'sess_A', turnId: 'turn_1' });
  assert.equal(lateComplete.ok, false);
  assert.equal(turn.getState().value, 'aborted');
});

test('SC-03: 节点异步执行状态机单调签发 runToken，彻底拦截取消/重跑后的过期回调倒灌', () => {
  const nodeSm = createNodeExecutionStatechart({ boardId: 'board_1', nodeId: 'node_shot_3' });
  assert.equal(nodeSm.getState().value, 'idle');

  // 第 1 次启动
  const s1 = nodeSm.send('START', { boardId: 'board_1' });
  assert.equal(s1.ok, true);
  const tok1 = nodeSm.getState().context.runToken;
  assert.ok(tok1, 'START 必须签发非空 runToken');
  assert.equal(nodeSm.getState().value, 'running');

  // 进入远端排队 remote_pending
  assert.equal(nodeSm.send('ENTER_REMOTE_PENDING', {
    boardId: 'board_1',
    runToken: tok1,
    remoteTask: { taskId: 'rt_1', provider: 'ark' },
  }).ok, true);
  assert.equal(nodeSm.getState().value, 'remote_pending');

  // 用户取消
  assert.equal(nodeSm.send('CANCEL', { boardId: 'board_1' }).ok, true);
  assert.equal(nodeSm.getState().value, 'cancelled');

  // 取消后，旧 token 的晚到成功回调必须被拒绝
  const staleResolve = nodeSm.send('SUCCEED', {
    boardId: 'board_1',
    runToken: tok1,
    output: { imagePath: '/stale/old.png' },
  });
  assert.equal(staleResolve.ok, false);
  assert.equal(staleResolve.code, 'STALE_RUN_TOKEN');
  assert.equal(nodeSm.getState().value, 'cancelled');

  // 重新启动第 2 次运行，签发新 token
  const s2 = nodeSm.send('START', { boardId: 'board_1' });
  assert.equal(s2.ok, true);
  const tok2 = nodeSm.getState().context.runToken;
  assert.notEqual(tok2, tok1);

  // 切板事件（boardId 不匹配）也必须拦截
  const wrongBoard = nodeSm.send('PROGRESS', { boardId: 'board_2', runToken: tok2, percent: 50 });
  assert.equal(wrongBoard.ok, false);
  assert.equal(wrongBoard.code, 'BOARD_MISMATCH');

  // 正确 boardId + tok2 更新进度并成功完成
  assert.equal(nodeSm.send('PROGRESS', { boardId: 'board_1', runToken: tok2, percent: 65, stage: 'rendering' }).ok, true);
  assert.equal(nodeSm.getState().context.percent, 65);
  assert.equal(nodeSm.send('SUCCEED', { boardId: 'board_1', runToken: tok2, output: { imagePath: '/fresh/v2.png' } }).ok, true);
  assert.equal(nodeSm.getState().value, 'succeeded');
  assert.equal(nodeSm.getState().context.output.imagePath, '/fresh/v2.png');

  // 缓存命中快速通道
  const cacheSm = createNodeExecutionStatechart({ boardId: 'board_1', nodeId: 'node_cached' });
  assert.equal(cacheSm.send('CACHE_HIT', { boardId: 'board_1', cacheKey: 'sha256:abc', output: { ok: true } }).ok, true);
  assert.equal(cacheSm.getState().value, 'reused_cache');
});
