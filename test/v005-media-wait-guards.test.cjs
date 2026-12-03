'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mediaGen = require('../electron/services/media-gen.cjs');
const { shouldQueueProviderRequest, isLocalGatewayBaseUrl } = require('../electron/services/provider-queue.cjs');
const { reconcileRestoredNodeData, reconcileRestoredBoard } = require('../shared/infinite-recovery.cjs');
const { createRemoteTaskService } = require('../electron/services/remote-task-service.cjs');

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const IMG_TTL = 1800000;
const VIDEO_TTL = 7200000;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeTask(overrides = {}) {
  return mediaGen.normalizeRemoteTask({
    kind: 'image',
    taskId: 'img_v005_task',
    pollUrl: 'https://gw.example.test/v1/images/tasks/img_v005_task',
    submittedAt: Date.now(),
    ...overrides,
  });
}

test('V005-01: 生图 remoteTask 超过 30 分钟自动过期清理，画板恢复同样自愈', async () => {
  assert.equal(mediaGen.MEDIA_RESILIENCE_DEFAULTS.imageMaxAsyncBudgetMs, IMG_TTL);
  const now = Date.now();
  const task = makeTask({ submittedAt: now - IMG_TTL - 1000 });
  assert.equal(mediaGen.isRemoteTaskExpired(task, now), true);

  const res = await mediaGen.pollRemoteMediaTaskOnce({
    remoteTask: task,
    providerConfig: { baseUrl: 'https://gw.example.test/v1' },
    fetchImpl: async () => { throw new Error('过期任务不应再请求上游'); },
  });
  assert.equal(res.state, 'expired');
  assert.match(res.error.message, /30 分钟/);

  const recovered = reconcileRestoredNodeData(
    { isBusy: true, status: 'running', remoteTask: task },
    { now },
  );
  assert.equal(recovered.changed, true);
  assert.equal(recovered.reason, 'remote_expired');
  assert.equal(recovered.data.status, 'error');
  assert.equal(recovered.data.remoteTask, null);
  assert.match(recovered.data.errorText, /30 分钟/);

  const board = reconcileRestoredBoard({ nodes: [{ id: 'n1', data: { isBusy: true, remoteTask: task } }] }, { now });
  assert.equal(board.expiredCount, 1);
  assert.equal(board.board.nodes[0].data.remoteTask, null);

  // 真实线上场景：节点已处于 status='remote_pending'、isBusy=false 且挂死 32 小时，加载画板同样必须自动过期清理
  const zombie32h = makeTask({ submittedAt: now - 32 * 3600 * 1000 });
  const freshTask = makeTask({ submittedAt: now - 5 * 60 * 1000 });
  const realBoard = reconcileRestoredBoard({
    nodes: [
      { id: 'shot4_img', data: { status: 'remote_pending', isBusy: false, autoTrack: false, remoteTask: zombie32h } },
      { id: 'shot5_ok', data: { status: 'remote_pending', isBusy: false, remoteTask: freshTask } },
    ],
  }, { now });
  assert.equal(realBoard.expiredCount, 1);
  assert.equal(realBoard.board.nodes[0].data.status, 'error');
  assert.equal(realBoard.board.nodes[0].data.remoteTask, null);
  assert.equal(realBoard.board.nodes[1].data.status, 'remote_pending');
  assert.equal(realBoard.board.nodes[1].data.remoteTask.taskId, freshTask.taskId);
  assert.equal(mediaGen.MEDIA_RESILIENCE_DEFAULTS.imageSyncTimeoutMs, IMG_TTL);
});

test('V005-02: 视频 remoteTask 超过 2 小时自动过期，未超时保持等待', async () => {
  assert.equal(mediaGen.MEDIA_RESILIENCE_DEFAULTS.videoMaxAsyncBudgetMs, VIDEO_TTL);
  const now = Date.now();
  const expired = makeTask({ kind: 'video', submittedAt: now - VIDEO_TTL - 1000 });
  assert.equal(mediaGen.isRemoteTaskExpired(expired, now), true);
  const res = await mediaGen.pollRemoteMediaTaskOnce({
    remoteTask: expired,
    providerConfig: { baseUrl: 'https://gw.example.test/v1' },
    fetchImpl: async () => { throw new Error('不应请求'); },
  });
  assert.equal(res.state, 'expired');
  assert.match(res.error.message, /2 小时/);

  const alive = makeTask({ kind: 'video', submittedAt: now - 60000 });
  const kept = reconcileRestoredNodeData({ isBusy: true, status: 'running', remoteTask: alive }, { now });
  assert.equal(kept.reason, 'remote_pending');
  assert.equal(kept.data.status, 'remote_pending');
  assert.ok(kept.data.remoteTask);
});

test('V005-03: 渠道 / 域名 / 模型变更时旧 remoteTask 自动作废', async () => {
  const now = Date.now();
  const task = makeTask({ providerId: 'old-gw', model: 'old-model', submittedAt: now });
  assert.equal(mediaGen.isRemoteTaskProviderMismatch(
    task,
    { baseUrl: 'https://new-gw.example.test/v1', providerId: 'new-gw', imageModel: 'new-model' },
    'image',
  ), true);
  assert.equal(mediaGen.isRemoteTaskProviderMismatch(
    task,
    { baseUrl: 'https://gw.example.test/v1', providerId: 'old-gw', imageModel: 'old-model' },
    'image',
  ), false);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-v005-stale-'));
  try {
    const repo = {
      loadBoard: () => ({
        id: 'b1',
        nodes: [{ id: 'n1', data: { status: 'remote_pending', remoteTask: task } }],
      }),
      saveBoard: (dir, b) => b,
    };
    const svc = createRemoteTaskService({ infiniteBoardRepo: repo, getBoardsDir: () => tmp });
    const res = await svc.refreshRemoteTask({
      boardId: 'b1',
      nodeId: 'n1',
      providerConfig: { baseUrl: 'https://new-gw.example.test/v1', providerId: 'new-gw', imageModel: 'new-model' },
    });
    assert.equal(res.state, 'stale');
    assert.match(res.error, /渠道 \/ 模型已切换/);
    assert.equal(res.board.nodes[0].data.remoteTask, null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('V005-04: 连续 503 / 断线不再假装排队，失败并透出域名与真实状态', async () => {
  const task = makeTask();
  const res503 = await mediaGen.pollRemoteMediaTaskOnce({
    remoteTask: task,
    providerConfig: { baseUrl: 'https://gw.example.test/v1' },
    fetchImpl: async () => new Response('192G WebSocket bridge offline', { status: 503 }),
  });
  assert.equal(res503.state, 'failed');
  assert.match(res503.error.message, /503/);
  assert.match(res503.error.message, /gw\.example\.test/);
  assert.match(res503.error.message, /bridge offline/);

  const netFail = async () => { throw new TypeError('fetch failed: ECONNRESET'); };
  const first = await mediaGen.pollRemoteMediaTaskOnce({
    remoteTask: task,
    providerConfig: { baseUrl: 'https://gw.example.test/v1' },
    fetchImpl: netFail,
  });
  assert.equal(first.state, 'pending');
  assert.equal(first.remoteTask.consecutiveErrors, 1);
  assert.match(first.remoteTask.lastQueryError, /gw\.example\.test/);

  const second = await mediaGen.pollRemoteMediaTaskOnce({
    remoteTask: first.remoteTask,
    providerConfig: { baseUrl: 'https://gw.example.test/v1' },
    fetchImpl: netFail,
  });
  assert.equal(second.state, 'pending');
  assert.equal(second.remoteTask.consecutiveErrors, 2);

  const third = await mediaGen.pollRemoteMediaTaskOnce({
    remoteTask: second.remoteTask,
    providerConfig: { baseUrl: 'https://gw.example.test/v1' },
    fetchImpl: netFail,
  });
  assert.equal(third.state, 'failed');
  assert.match(third.error.message, /连续失败 3 次/);
  assert.match(third.error.message, /gw\.example\.test/);
});

test('V005-05: 公网 OpenAI 兼容站不走本地串行队列，本机网关才排队', () => {
  assert.equal(isLocalGatewayBaseUrl('https://mengmaai.pro/v1'), false);
  assert.equal(shouldQueueProviderRequest({
    kind: 'image',
    providerConfig: { baseUrl: 'https://mengmaai.pro/v1' },
  }), false);
  assert.equal(shouldQueueProviderRequest({
    kind: 'video',
    providerConfig: { baseUrl: 'https://api.openai-compatible.example/v1', videoBaseUrl: 'https://api.openai-compatible.example/v1' },
  }), false);
  assert.equal(shouldQueueProviderRequest({
    kind: 'image',
    providerConfig: { baseUrl: 'http://127.0.0.1:8188/v1' },
  }), true);
  assert.equal(shouldQueueProviderRequest({
    kind: 'video',
    providerConfig: { baseUrl: 'https://zaowu-gpu-192g.pages.dev', videoBaseUrl: 'https://zaowu-gpu-192g.pages.dev', maxConcurrency: 1 },
  }), true);
  assert.equal(shouldQueueProviderRequest({
    kind: 'video',
    providerConfig: { baseUrl: 'https://zaowu-gpu-192g.pages.dev', videoBaseUrl: 'https://zaowu-gpu-192g.pages.dev' },
  }), false);
});

test('V005-06: 正常同步生图直接返回成片，0 回归', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-v005-sync-'));
  try {
    const outPng = path.join(tmp, 'sync.png');
    const fetchImpl = async (url, init = {}) => {
      const method = String(init.method || 'GET').toUpperCase();
      if (method === 'POST') {
        return jsonResponse({ data: [{ b64_json: PNG_B64 }] }, 200);
      }
      return jsonResponse({ data: [{ b64_json: PNG_B64 }] }, 200);
    };
    const res = await mediaGen.callImageGeneration({
      baseUrl: 'https://gw.example.test/v1',
      apiKey: '',
      model: 'mock-image',
      prompt: '同步返回测试',
      outPngPath: outPng,
      fetchImpl,
      maxAsyncBudgetMs: 5000,
    });
    assert.equal(typeof res, 'string', '同步生图应直接返回成片路径');
    assert.equal(res, outPng);
    assert.ok(fs.existsSync(outPng));
    assert.ok(fs.statSync(outPng).size > 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
