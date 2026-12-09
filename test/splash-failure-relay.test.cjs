'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSplashFailureRelay } = require('../electron/splash-failure-relay.cjs');

function makeRelay(initial = {}) {
  const state = { ready: false, alive: true, ...initial };
  const sent = [];
  const relay = createSplashFailureRelay({
    isReady: () => state.ready,
    isAlive: () => state.alive,
    send: (message) => sent.push(message),
  });
  return { relay, state, sent };
}

test('加载窗未就绪时先缓冲失败消息，就绪后只补发一次', () => {
  const { relay, state, sent } = makeRelay();
  assert.equal(relay.push('主窗口加载失败 A'), false);
  assert.deepEqual(sent, [], '未就绪时不能直接发送');
  assert.equal(relay.peek(), '主窗口加载失败 A', '消息应留在缓冲区');

  state.ready = true;
  assert.equal(relay.markReady(), true);
  assert.deepEqual(sent, ['主窗口加载失败 A'], '就绪后补发且只发一次');
  assert.equal(relay.peek(), null, '补发后清空缓冲');

  assert.equal(relay.markReady(), false, '重复就绪通知不应重复发送');
  assert.deepEqual(sent, ['主窗口加载失败 A']);
});

test('加载窗已就绪时失败消息立即发送', () => {
  const { relay, state, sent } = makeRelay({ ready: true });
  assert.equal(relay.push('主窗口加载失败 B'), true);
  assert.deepEqual(sent, ['主窗口加载失败 B']);
  assert.equal(relay.peek(), null);
  assert.equal(state.alive, true);
});

test('加载窗已销毁时保留缓冲且不调用发送', () => {
  const { relay, state, sent } = makeRelay({ ready: true, alive: false });
  assert.equal(relay.push('主窗口加载失败 C'), false);
  assert.deepEqual(sent, []);
  assert.equal(relay.peek(), '主窗口加载失败 C');
});
