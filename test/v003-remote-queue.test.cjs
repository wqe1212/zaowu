'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mediaGen = require('../electron/services/media-gen.cjs');
const agentTools = require('../electron/services/agent-tools.cjs');
const infiniteBoardRepo = require('../electron/services/infinite-board-repo.cjs');
const infiniteRunner = require('../electron/services/infinite-runner.cjs');
const { createM2CommandHandlers } = require('../electron/services/command-handlers.cjs');
const { createCommandBus } = require('../electron/services/command-bus.cjs');
const {
  createProviderQueue,
  normalizeProviderKey,
  resolveProviderMaxConcurrency,
  isLocalOrTunnelBaseUrl,
  shouldQueueRemoteVideo,
} = require('../electron/services/provider-queue.cjs');
const {
  reconcileRestoredNodeData,
  formatRemoteWaitDuration,
  shortRemoteTaskId,
  hasLiveRunToken,
} = require('../shared/infinite-recovery.cjs');

const ROOT = path.resolve(__dirname, '..');
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockTaskServer({ taskId, kind = 'image', completed = false, pollStatus = 200 } = {}) {
  const stats = { post: 0, get: 0, delete: 0, methods: [], urls: [] };
  const pollUrl = `https://mock-gw.example.test/v1/${kind === 'video' ? 'videos/generations' : 'images/tasks'}/${taskId}`;
  const fetchImpl = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    stats.methods.push(method);
    stats.urls.push(String(url));
    if (method === 'POST') {
      stats.post += 1;
      return jsonResponse({
        id: taskId,
        task_id: taskId,
        status: 'queued',
        queue_position: 2,
        poll_url: pollUrl,
      }, 202);
    }
    if (method === 'DELETE') {
      stats.delete += 1;
      return new Response('', { status: pollStatus });
    }
    stats.get += 1;
    if (completed) {
      if (kind === 'video') {
        return jsonResponse({ id: taskId, status: 'completed', video_url: 'https://mock-gw.example.test/files/v.mp4', duration: 4 });
      }
      return jsonResponse({ id: taskId, status: 'completed', data: [{ b64_json: PNG_B64 }] });
    }
    return jsonResponse({ id: taskId, status: 'queued', queue_position: 2 });
  };
  return { stats, pollUrl, fetchImpl };
}

test('REMOTE-01: 生图超长排队耗尽前台预算时抛 REMOTE_TASK_PENDING 而非 HTTP 504，并即时回调 taskId', async () => {
  const tmp = makeTempDir('zaowu-remote-img-');
  try {
    const server = mockTaskServer({ taskId: 'img_pending_abcdef123456' });
    let submitted = null;
    let thrown = null;
    try {
      await mediaGen.callImageGeneration({
        baseUrl: 'https://mock-gw.example.test/v1',
        apiKey: '',
        model: 'mock-image',
        prompt: '超长排队测试',
        outPngPath: path.join(tmp, 'pending.png'),
        pollIntervalMs: 20,
        maxAsyncBudgetMs: 1200,
        onTaskSubmitted: (meta) => { submitted = meta; },
        fetchImpl: server.fetchImpl,
      });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown, '应抛出挂起信号而不是静默成功');
    assert.equal(thrown.code, 'REMOTE_TASK_PENDING');
    assert.equal(thrown.pendingRemote, true);
    assert.notEqual(thrown.httpStatus, 504);
    assert.equal(thrown.remoteTask.taskId, 'img_pending_abcdef123456');
    assert.ok(thrown.remoteTask.pollUrl.includes('/images/tasks/'));
    assert.ok(Array.isArray(thrown.remoteTask.pollUrls) && thrown.remoteTask.pollUrls.length >= 1);
    assert.equal(thrown.remoteTask.cancelUrl, 'https://mock-gw.example.test/v1/tasks/img_pending_abcdef123456');
    assert.equal(server.stats.post, 1, '超长排队期间绝不可重新 POST');
    assert.ok(server.stats.get >= 1, '前台预算内应至少查询一次上游状态');
    assert.ok(submitted, '进入轮询前必须即时回调 remoteTask');
    assert.equal(submitted.kind, 'image');
    assert.equal(submitted.taskId, 'img_pending_abcdef123456');
    assert.equal(submitted.outPath, path.join(tmp, 'pending.png'));

    // 参考图 edits 分支同样不得把挂起误判为「不支持参考图」而降级重发
    const refPng = path.join(tmp, 'ref.png');
    fs.writeFileSync(refPng, Buffer.from(PNG_B64, 'base64'));
    const editServer = mockTaskServer({ taskId: 'img_edit_pending_654321' });
    const editPostUrls = [];
    const editFetch = async (url, init = {}) => {
      if (String(init.method || 'GET').toUpperCase() === 'POST') editPostUrls.push(String(url));
      return editServer.fetchImpl(url, init);
    };
    let editThrown = null;
    try {
      await mediaGen.callImageGeneration({
        baseUrl: 'https://mock-gw.example.test/v1',
        apiKey: '',
        model: 'mock-image',
        prompt: '参考图超长排队',
        refImagePaths: [refPng],
        outPngPath: path.join(tmp, 'edit-pending.png'),
        pollIntervalMs: 20,
        maxAsyncBudgetMs: 1200,
        fetchImpl: editFetch,
      });
    } catch (err) {
      editThrown = err;
    }
    assert.ok(editThrown);
    assert.equal(editThrown.code, 'REMOTE_TASK_PENDING');
    assert.equal(editPostUrls.length, 1, '参考图分支挂起后绝不可降级重发纯文本生图');
    assert.match(editPostUrls[0], /\/images\/edits$/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('REMOTE-02: 视频上游排队超预算同样转 REMOTE_TASK_PENDING，不丢 taskId 且只 POST 一次', async () => {
  const tmp = makeTempDir('zaowu-remote-vid-');
  try {
    const server = mockTaskServer({ taskId: 'vid_pending_9876543210', kind: 'video' });
    let submitted = null;
    let thrown = null;
    try {
      await mediaGen.callVideoGeneration({
        baseUrl: 'https://mock-gw.example.test/v1',
        apiKey: '',
        model: 'mock-video',
        prompt: '视频超长排队',
        outMp4Path: path.join(tmp, 'pending.mp4'),
        durationSec: 4,
        pollIntervalMs: 20,
        maxAsyncBudgetMs: 1200,
        onTaskSubmitted: (meta) => { submitted = meta; },
        fetchImpl: server.fetchImpl,
      });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown);
    assert.equal(thrown.code, 'REMOTE_TASK_PENDING');
    assert.equal(thrown.pendingRemote, true);
    assert.equal(thrown.remoteTask.kind, 'video');
    assert.equal(thrown.remoteTask.taskId, 'vid_pending_9876543210');
    assert.equal(server.stats.post, 1);
    assert.ok(submitted && submitted.kind === 'video');
    assert.match(submitted.pollUrl, /videos\/generations\/vid_pending/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('REMOTE-03: pollRemoteMediaTaskOnce 单次只读续查拉回成品，0 重复 POST', async () => {
  const tmp = makeTempDir('zaowu-remote-poll-');
  try {
    const server = mockTaskServer({ taskId: 'img_done_001', completed: true });
    const outPng = path.join(tmp, 'recovered.png');
    const res = await mediaGen.pollRemoteMediaTaskOnce({
      remoteTask: {
        kind: 'image',
        taskId: 'img_done_001',
        pollUrl: server.pollUrl,
        pollUrls: [server.pollUrl],
        submittedAt: Date.now() - 300000,
        outPath: outPng,
      },
      providerConfig: {},
      outPngPath: outPng,
      fetchImpl: server.fetchImpl,
    });
    assert.equal(res.state, 'done');
    assert.equal(res.imagePath, outPng);
    assert.equal(fs.existsSync(outPng), true);
    assert.equal(res.actualWidth, 1);
    assert.equal(res.actualHeight, 1);
    assert.equal(res.inferredRatio, '1:1');
    assert.equal(server.stats.post, 0, '续查严禁重新 POST');
    assert.equal(server.stats.get, 1, '单次续查只查询一次');

    const pendingServer = mockTaskServer({ taskId: 'img_still_queued' });
    const pendingRes = await mediaGen.pollRemoteMediaTaskOnce({
      remoteTask: {
        kind: 'image',
        taskId: 'img_still_queued',
        pollUrl: pendingServer.pollUrl,
        pollUrls: [pendingServer.pollUrl],
        submittedAt: Date.now() - 60000,
      },
      providerConfig: {},
      outPngPath: path.join(tmp, 'still.png'),
      fetchImpl: pendingServer.fetchImpl,
    });
    assert.equal(pendingRes.state, 'pending');
    assert.equal(pendingRes.remoteTask.status, 'queued');
    assert.equal(pendingServer.stats.post, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('REMOTE-04: 404 过期给出明确重生成提示，取消接口支持 2xx 且 405 安全降级', async () => {
  const tmp = makeTempDir('zaowu-remote-expire-');
  try {
    const fetch404 = async () => new Response('', { status: 404 });
    const expired = await mediaGen.pollRemoteMediaTaskOnce({
      remoteTask: {
        kind: 'image',
        taskId: 'img_missing',
        pollUrl: 'https://mock-gw.example.test/v1/images/tasks/img_missing',
        pollUrls: ['https://mock-gw.example.test/v1/images/tasks/img_missing'],
      },
      providerConfig: {},
      outPngPath: path.join(tmp, 'missing.png'),
      fetchImpl: fetch404,
    });
    assert.equal(expired.state, 'expired');
    assert.match(expired.error.message, /过期|404/);
    assert.match(expired.error.message, /重新生成/);

    const cancelOkServer = mockTaskServer({ taskId: 'img_cancel_ok', pollStatus: 200 });
    const cancelOk = await mediaGen.cancelRemoteMediaTask({
      remoteTask: {
        kind: 'image',
        taskId: 'img_cancel_ok',
        pollUrl: cancelOkServer.pollUrl,
        pollUrls: [cancelOkServer.pollUrl],
        cancelUrl: 'https://mock-gw.example.test/v1/tasks/img_cancel_ok',
      },
      providerConfig: {},
      fetchImpl: cancelOkServer.fetchImpl,
    });
    assert.equal(cancelOk.supported, true);
    assert.equal(cancelOk.cancelled, true);
    assert.ok(cancelOkServer.stats.delete >= 1);

    const cancelUnsupportedServer = mockTaskServer({ taskId: 'img_cancel_405', pollStatus: 405 });
    const cancelUnsupported = await mediaGen.cancelRemoteMediaTask({
      remoteTask: {
        kind: 'image',
        taskId: 'img_cancel_405',
        pollUrl: cancelUnsupportedServer.pollUrl,
        pollUrls: [cancelUnsupportedServer.pollUrl],
        cancelUrl: 'https://mock-gw.example.test/v1/tasks/img_cancel_405',
      },
      providerConfig: {},
      fetchImpl: cancelUnsupportedServer.fetchImpl,
    });
    assert.equal(cancelUnsupported.supported, false);
    assert.equal(cancelUnsupported.cancelled, false);
    assert.match(cancelUnsupported.note, /未开放|停止跟踪/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('REMOTE-05: 重启恢复——有 remoteTask 转 remote_pending，无凭证清僵尸，等待时长格式化', () => {
  const recovered = reconcileRestoredNodeData({
    status: 'running',
    isBusy: true,
    busyText: '正在生成…',
    remoteTask: { taskId: 'img_restart_1', submittedAt: Date.now() - 300000 },
  });
  assert.equal(recovered.changed, true);
  assert.equal(recovered.reason, 'remote_pending');
  assert.equal(recovered.data.status, 'remote_pending');
  assert.equal(recovered.data.isBusy, false);
  assert.equal(recovered.data.busyText, '');
  assert.equal(recovered.data.errorText, '');

  const zombie = reconcileRestoredNodeData({ status: 'running', isBusy: true, busyText: '卡住' });
  assert.equal(zombie.changed, true);
  assert.equal(zombie.reason, 'zombie_busy');
  assert.equal(zombie.data.status, 'prompted');
  assert.equal(zombie.data.isBusy, false);

  const doneNode = reconcileRestoredNodeData({ status: 'done', isBusy: false, imagePath: 'a.png' });
  assert.equal(doneNode.changed, false);

  assert.equal(formatRemoteWaitDuration(3725), '1小时2分');
  assert.equal(formatRemoteWaitDuration(65), '1分5秒');
  assert.equal(formatRemoteWaitDuration(45), '45秒');
  assert.equal(formatRemoteWaitDuration(3725, true), '1h 2m');
  assert.equal(shortRemoteTaskId({ taskId: 'img_abcdef123456' }), '123456');

  const canvasCode = fs.readFileSync(path.join(ROOT, 'src/components/InfiniteCanvasView.jsx'), 'utf8');
  const cardCode = fs.readFileSync(path.join(ROOT, 'src/components/infinite/CardNode.jsx'), 'utf8');
  assert.equal(canvasCode.includes('reconcileRestoredNodeData'), true);
  assert.equal(canvasCode.includes('refreshInfiniteRemoteTask') && canvasCode.includes('27000'), true);
  assert.equal(cardCode.includes("status === 'remote_pending'"), true);
  assert.equal(cardCode.includes('刷新状态') && cardCode.includes('取消'), true);
  assert.equal(cardCode.includes('后台自动跟踪'), false);
});

test('REMOTE-06: 同服务商并发限流——单卡网关默认 1 并发，本地排队可秒取消，槽位释放后自动唤醒', async () => {
  assert.equal(isLocalOrTunnelBaseUrl('http://127.0.0.1:7860'), true);
  assert.equal(isLocalOrTunnelBaseUrl('http://192.168.1.20:7860'), true);
  assert.equal(isLocalOrTunnelBaseUrl('https://demo.trycloudflare.com'), true);
  assert.equal(isLocalOrTunnelBaseUrl('https://api.openai.com/v1'), false);
  assert.equal(resolveProviderMaxConcurrency({ baseUrl: 'http://127.0.0.1:7860' }), 1);
  assert.equal(resolveProviderMaxConcurrency({ baseUrl: 'http://10.0.0.8:7860' }), 1);
  assert.equal(resolveProviderMaxConcurrency({ baseUrl: 'https://api.example.com/v1' }), 2);
  assert.equal(resolveProviderMaxConcurrency({ baseUrl: 'https://api.example.com/v1', providerConfig: { maxConcurrency: 1 } }), 1);
  assert.equal(resolveProviderMaxConcurrency({ baseUrl: 'https://api.example.com/v1', env: { ZAOWU_MEDIA_MAX_CONCURRENCY: '3' } }), 3);
  assert.equal(normalizeProviderKey({ providerId: 'P_AMD', baseUrl: 'http://10.0.0.8:7860' }), 'pid:p_amd');
  assert.equal(normalizeProviderKey({ baseUrl: 'http://10.0.0.8:7860/v1' }), 'origin:http://10.0.0.8:7860');

  const queue = createProviderQueue({ env: {} });
  const events = [];
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const started = [];

  const p1 = queue.run({
    providerKey: 'pid:amd',
    maxConcurrency: 1,
    taskFn: async () => { started.push('a'); await firstGate; return 'a'; },
  });
  const cancelController = new AbortController();
  const p2 = queue.run({
    providerKey: 'pid:amd',
    maxConcurrency: 1,
    signal: cancelController.signal,
    onQueued: ({ ahead }) => events.push({ task: 'b', ahead }),
    taskFn: async () => { started.push('b'); return 'b'; },
  });
  const p3 = queue.run({
    providerKey: 'pid:amd',
    maxConcurrency: 1,
    onQueued: ({ ahead }) => events.push({ task: 'c', ahead }),
    taskFn: async () => { started.push('c'); return 'c'; },
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events.map((e) => e.task), ['b', 'c']);
  assert.equal(events[0].ahead, 1);
  assert.equal(events[1].ahead, 2);

  cancelController.abort();
  await assert.rejects(p2, (err) => err.code === 'ABORT_ERR' && err.aborted === true);

  releaseFirst();
  assert.equal(await p1, 'a');
  assert.equal(await p3, 'c');
  assert.deepEqual(started, ['a', 'c'], '取消的本地排队任务绝不能发往上游');
  await new Promise((resolve) => setImmediate(resolve));

  const snapshot = queue.snapshot();
  assert.equal(snapshot['pid:amd'], undefined, '队列清空后应释放 lane');
});

test('REMOTE-07: Agent 工具收到 remote_pending 返回成功且明确禁止重复提交', async () => {
  let dispatchCount = 0;
  const exec = agentTools.createAgentToolExecutor({
    commandBus: {
      dispatch: async () => {
        dispatchCount += 1;
        return {
          ok: true,
          data: {
            ok: true,
            pendingRemote: true,
            status: 'remote_pending',
            boardId: 'b1',
            nodeId: 'n1',
            taskId: 'img_agent_abcdef123456',
            queuePosition: 3,
            elapsedSec: 95,
            message: '任务已成功提交至上游并进入画布后台自动跟踪，禁止重复提交。',
          },
        };
      },
    },
    getProviderConfig: () => ({}),
  });
  const tmp = makeTempDir('zaowu-remote-agent-');
  try {
    const res = await exec.runSingleTool({
      toolName: 'infinite_generate_node',
      args: { boardId: 'b1', nodeId: 'n1', mode: 'image' },
      outDir: tmp,
      providerConfig: {},
    });
    assert.equal(res.data.ok, true);
    assert.equal(res.data.pendingRemote, true);
    assert.equal(res.data.status, 'remote_pending');
    assert.equal(res.data.taskId, 'img_agent_abcdef123456');
    assert.equal(res.data.queuePosition, 3);
    assert.match(res.summary, /禁止重复提交/);
    assert.equal(dispatchCount, 1, 'Agent 收到挂起结果后不得自行重发');

    const schema = agentTools.AGENT_TOOLS_SCHEMA.find((t) => t.name === 'infinite_generate_node');
    assert.equal(Boolean(schema.parameters.properties.forceNewSubmit), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('REMOTE-08: 画布命令入口——提交超时落盘 remote_pending，再点生成只续查原 taskId（0 二次 POST）', async () => {
  const tmp = makeTempDir('zaowu-remote-cmd-');
  const boardsDir = path.join(tmp, 'boards');
  fs.mkdirSync(boardsDir, { recursive: true });
  infiniteBoardRepo.saveBoard(boardsDir, {
    id: 'b1',
    title: '队列回归画板',
    nodes: [
      {
        id: 'n1',
        type: 'image',
        position: { x: 0, y: 0 },
        data: { title: '回归节点', prompt: '超长排队回归', ratio: '16:9' },
      },
    ],
    edges: [],
  });

  try {
    const handlers = createM2CommandHandlers({
      getProjectsDir: () => path.join(tmp, 'projects'),
      getSessionsDir: () => path.join(tmp, 'sessions'),
      getInfiniteBoardsDir: () => boardsDir,
      getUserWorkflowsDir: () => path.join(tmp, 'workflows'),
      getConfigPath: () => path.join(tmp, 'config.json'),
      getRuntimeProvider: () => ({
        imageBaseUrl: 'https://mock-gw.example.test/v1',
        imageModel: 'mock-image',
        imageApiKey: '',
      }),
      getFfmpegInfo: () => ({ ok: false, ffprobePath: '' }),
      getPublicAppState: () => ({}),
      infiniteBoardRepo,
      infiniteRunner,
    });

    const commandBus = createCommandBus({ handlers, onCommandExecuted: () => {} });

    const firstServer = mockTaskServer({ taskId: 'img_cmd_pending_123456' });
    const first = (await commandBus.dispatch('infinite.generateNode', {
      boardId: 'b1',
      nodeId: 'n1',
      mode: 'image',
      prompt: '超长排队回归',
      fetchImpl: firstServer.fetchImpl,
      maxAsyncBudgetMs: 1200,
    }, { source: 'ui' })).data;
    assert.equal(first.ok, true);
    assert.equal(first.pendingRemote, true);
    assert.equal(first.status, 'remote_pending');
    assert.equal(first.taskId, 'img_cmd_pending_123456');
    assert.equal(firstServer.stats.post, 1);

    const persisted = infiniteBoardRepo.loadBoard(boardsDir, 'b1').nodes.find((n) => n.id === 'n1');
    assert.equal(persisted.data.status, 'remote_pending');
    assert.equal(persisted.data.isBusy, false);
    assert.equal(persisted.data.errorText, '');
    assert.equal(persisted.data.remoteTask.taskId, 'img_cmd_pending_123456');

    const secondServer = mockTaskServer({ taskId: 'img_cmd_pending_123456', completed: true });
    const second = (await commandBus.dispatch('infinite.generateNode', {
      boardId: 'b1',
      nodeId: 'n1',
      mode: 'image',
      prompt: '超长排队回归',
      fetchImpl: secondServer.fetchImpl,
    }, { source: 'ui' })).data;
    assert.equal(second.ok, true);
    assert.equal(second.status, 'done');
    assert.equal(second.alreadyCommitted, true);
    assert.equal(secondServer.stats.post, 0, '再次点击必须续查原任务，绝不允许第二次付费 POST');

    const finished = infiniteBoardRepo.loadBoard(boardsDir, 'b1').nodes.find((n) => n.id === 'n1');
    assert.equal(finished.data.status, 'done');
    assert.equal(finished.data.isBusy, false);
    assert.equal(finished.data.remoteTask, null);
    assert.equal(fs.existsSync(finished.data.imagePath), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('REMOTE-10: 运行期 hydrate 默认不清理活跃节点，仅首次/显式恢复才 reconcile', () => {
  const tokenMap = new Map([['b1::n1', 'tok_live_1']]);
  assert.equal(hasLiveRunToken(tokenMap, 'b1', 'n1', { status: 'running', isBusy: true }), true);
  assert.equal(hasLiveRunToken(tokenMap, 'b1', 'n1', { status: 'running', isBusy: true }), true);
  assert.equal(hasLiveRunToken(new Map([['b1::n2', 'cancelled_3']]), 'b1', 'n2', { status: 'running', isBusy: true }), false);
  assert.equal(hasLiveRunToken(new Map(), 'b1', 'n3', { status: 'running', isBusy: true }), false);

  const canvasCode = fs.readFileSync(path.join(ROOT, 'src/components/InfiniteCanvasView.jsx'), 'utf8');
  assert.equal(canvasCode.includes('{ reconcileRestored = false } = {}'), true);
  assert.equal(canvasCode.includes('reconcileRestored: true'), true);
  assert.equal(canvasCode.includes('reconcileRestored: false'), true);
  assert.equal(canvasCode.includes('hasLiveRunToken('), true);
  assert.equal(canvasCode.includes('runTokenByNodeRef.current'), true);
  assert.equal(canvasCode.includes('nextData = { ...nextData, ...localNode.data }'), true);
  assert.equal(canvasCode.includes('if (!forceTerminal && !forcePending)'), true);
  assert.match(canvasCode, /status: 'idle',\s*busyText: '',\s*busyPercent: null,\s*busyStage: '',\s*remoteTask: null/);

  const restored = reconcileRestoredNodeData({ status: 'running', isBusy: true, remoteTask: { taskId: 't1' } });
  assert.equal(restored.changed, true);
  assert.equal(restored.data.status, 'remote_pending');
});

test('REMOTE-11: 16:9 横卡 remote_pending 解除固定高度并显示 local_queued 阶段', () => {
  const cardCode = fs.readFileSync(path.join(ROOT, 'src/components/infinite/CardNode.jsx'), 'utf8');
  const cssCode = fs.readFileSync(path.join(ROOT, 'src/styles/v3.css'), 'utf8');
  assert.equal(cardCode.includes("status === 'remote_pending' ? ' is-remote-pending'"), true);
  assert.equal(cardCode.includes("local_queued: isEn ? 'Local Queue' : '本地排队'"), true);
  const block = cssCode.slice(
    cssCode.indexOf('.zw-inf-body.is-remote-pending'),
    cssCode.indexOf('.zw-inf-body.is-remote-pending') + 220,
  );
  assert.match(block, /min-height:\s*204px/);
  assert.match(block, /height:\s*auto\s*!important/);
  assert.match(block, /overflow:\s*visible/);
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(block), false);
  assert.equal(/rgba?\(/i.test(block), false);
});

test('REMOTE-12: 百炼 DashScope 异步分支即时回调 taskId、预算耗尽转 remote_pending，续查支持 output.task_status 与 b64_image', async () => {
  const tmp = makeTempDir('zaowu-remote-dashscope-');
  try {
    let postCount = 0;
    let getCount = 0;
    let submitted = null;
    const fetchImpl = async (url, init = {}) => {
      if (String(init.method || 'GET').toUpperCase() === 'POST') {
        postCount += 1;
        return jsonResponse({ output: { task_id: 'ds_task_1234567890', task_status: 'PENDING' } }, 202);
      }
      getCount += 1;
      return jsonResponse({ output: { task_status: 'RUNNING', queue_position: 2 } });
    };
    let thrown = null;
    try {
      await mediaGen.callImageGeneration({
        baseUrl: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
        apiKey: 'test-key',
        model: 'qwen-image',
        prompt: '百炼异步排队',
        outPngPath: path.join(tmp, 'ds-pending.png'),
        pollIntervalMs: 20,
        maxAsyncBudgetMs: 1200,
        onTaskSubmitted: (meta) => { submitted = meta; },
        fetchImpl,
      });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown);
    assert.equal(thrown.code, 'REMOTE_TASK_PENDING');
    assert.equal(thrown.remoteTask.taskId, 'ds_task_1234567890');
    assert.match(thrown.remoteTask.pollUrl, /\/api\/v1\/tasks\/ds_task_1234567890/);
    assert.equal(submitted && submitted.taskId, 'ds_task_1234567890');
    assert.equal(postCount, 1);
    assert.ok(getCount >= 1);

    const outPng = path.join(tmp, 'ds-done.png');
    const recovered = await mediaGen.pollRemoteMediaTaskOnce({
      remoteTask: {
        kind: 'image',
        taskId: 'ds_task_1234567890',
        pollUrl: 'https://dashscope.aliyuncs.com/api/v1/tasks/ds_task_1234567890',
        pollUrls: ['https://dashscope.aliyuncs.com/api/v1/tasks/ds_task_1234567890'],
      },
      providerConfig: { imageApiKey: 'test-key' },
      outPngPath: outPng,
      fetchImpl: async () => jsonResponse({
        output: {
          task_status: 'SUCCEEDED',
          choices: [{ message: { content: [{ b64_image: PNG_B64 }] } }],
        },
      }),
    });
    assert.equal(recovered.state, 'done');
    assert.equal(recovered.imagePath, outPng);
    assert.equal(fs.existsSync(outPng), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('REMOTE-13: 并发上限 2 时直取槽位不误报本地排队，视频 auto 路由能识别远端模型', async () => {
  assert.equal(shouldQueueRemoteVideo({ route: 'model', providerConfig: {} }), true);
  assert.equal(shouldQueueRemoteVideo({
    route: 'auto',
    providerConfig: { videoModel: 'sora-2', videoBaseUrl: 'https://api.example.test/v1' },
  }), true);
  assert.equal(shouldQueueRemoteVideo({ route: '', providerConfig: { videoModel: 'sora-2', videoBaseUrl: 'https://api.example.test/v1' } }), true);
  assert.equal(shouldQueueRemoteVideo({ route: 'auto', providerConfig: {} }), false);
  assert.equal(shouldQueueRemoteVideo({ route: 'motion', providerConfig: { videoModel: 'sora-2', videoBaseUrl: 'https://api.example.test/v1' } }), false);
  assert.equal(shouldQueueRemoteVideo({
    route: 'model',
    forceLocal: true,
    providerConfig: { videoModel: 'sora-2', videoBaseUrl: 'https://api.example.test/v1' },
  }), false);

  const queue = createProviderQueue({ env: {} });
  const events = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const p1 = queue.run({
    providerKey: 'pid:cloud',
    maxConcurrency: 2,
    taskFn: async () => { await gate; return 'a'; },
  });
  const p2 = queue.run({
    providerKey: 'pid:cloud',
    maxConcurrency: 2,
    taskFn: async () => { await gate; return 'b'; },
  });
  await new Promise((resolve) => setImmediate(resolve));
  const p3 = queue.run({
    providerKey: 'pid:cloud',
    maxConcurrency: 2,
    onQueued: ({ ahead }) => events.push(ahead),
    taskFn: async () => 'c',
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, [2], '只有真正需要等待的第 3 个任务才应触发 local_queued');
  release();
  assert.deepEqual(await Promise.all([p1, p2, p3]), ['a', 'b', 'c']);

  const ipcCode = fs.readFileSync(path.join(ROOT, 'electron/ipc/infinite.cjs'), 'utf8');
  assert.equal(ipcCode.includes('shouldQueueProviderRequest({'), true);
  assert.equal(ipcCode.includes('providerConfig,'), true);
});

test('REMOTE-09: 源码接线合约——preload 暴露续查/放弃、probeImage 先验图后放行、卡片无硬编码色值', () => {
  const preload = fs.readFileSync(path.join(ROOT, 'electron/preload.cjs'), 'utf8');
  assert.equal(preload.includes("refreshInfiniteRemoteTask: (payload) => ipcRenderer.invoke('infinite:refreshRemoteTask'"), true);
  assert.equal(preload.includes("abandonInfiniteRemoteTask: (payload) => ipcRenderer.invoke('infinite:abandonRemoteTask'"), true);

  const ipc = fs.readFileSync(path.join(ROOT, 'electron/ipc/infinite.cjs'), 'utf8');
  assert.equal(ipc.includes("ipcMain.handle('infinite:refreshRemoteTask'"), true);
  assert.equal(ipc.includes("ipcMain.handle('infinite:abandonRemoteTask'"), true);
  const probeBlock = ipc.slice(
    ipc.indexOf("ipcMain.handle('infinite:probeImage'"),
    ipc.indexOf("ipcMain.handle('infinite:saveSnapshot'"),
  );
  assert.equal(probeBlock.indexOf('probeLocalImageDimensions') < probeBlock.indexOf('allowMediaRoot'), true, '必须先确认合法图片尺寸再放行媒体白名单');

  const css = fs.readFileSync(path.join(ROOT, 'src/styles/v3.css'), 'utf8');
  assert.equal(css.includes('.zw-inf-remote-box'), true);
  assert.equal(css.includes('var(--warn-soft)') && css.includes('var(--warn)'), true);

  const card = fs.readFileSync(path.join(ROOT, 'src/components/infinite/CardNode.jsx'), 'utf8');
  const remoteBlock = card.slice(card.indexOf("status === 'remote_pending' ? (() =>"), card.indexOf("})() : status === 'error' ? ("));
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(remoteBlock), false, 'remote_pending 卡片禁止硬编码 Hex 色值');
  assert.equal(/rgba?\(/i.test(remoteBlock), false, 'remote_pending 卡片禁止硬编码 RGB 色值');

  const runner = fs.readFileSync(path.join(ROOT, 'electron/services/infinite-runner.cjs'), 'utf8');
  assert.equal(runner.includes('onTaskSubmitted'), true);
  assert.equal(runner.includes('pendingRemote'), true);
});

test('REMOTE-14: src 全部 JSX 组件 Hooks 顺序门禁——条件 return null 之后禁止再调用 Hook', () => {
  const { scanSource, scanDirectory } = require('../scripts/check-react-hooks-order.cjs');
  const bad = [
    'function BadCard({ node }) {',
    '  if (!node) return null;',
    '  const label = useMemo(() => String(node.title || ""), [node]);',
    '  return <div>{label}</div>;',
    '}',
  ].join('\n');
  const badHits = scanSource(bad, 'BadCard.jsx');
  assert.equal(badHits.length, 1);
  assert.equal(badHits[0].hook, 'useMemo');
  assert.equal(badHits[0].afterEarlyReturnLine, 2);

  const good = [
    'function GoodCard({ node }) {',
    '  const label = useMemo(() => String(node?.title || ""), [node]);',
    '  if (!node) return null;',
    '  return <div>{label}</div>;',
    '}',
  ].join('\n');
  assert.equal(scanSource(good, 'GoodCard.jsx').length, 0);

  const violations = scanDirectory(path.join(ROOT, 'src'), ROOT);
  assert.deepEqual(violations, [], 'src 下 JSX 组件不得在条件 return null 后调用 Hook');
});

test('REMOTE-15: 分栏拖拽 3px 阈值，双击复位不被 pointerup 覆写', () => {
  const code = fs.readFileSync(path.join(ROOT, 'src/hooks/useShellLayout.js'), 'utf8');
  assert.equal(code.includes('const startX = e.clientX;'), true);
  assert.equal(code.includes('let moved = false;'), true);
  assert.equal(code.includes('Math.abs(moveEv.clientX - startX) >= 3'), true);
  assert.equal(code.includes('if (moved) updateFromClientX(moveEv.clientX);'), true);
  assert.equal(code.includes('if (!moved) return;'), true);
  assert.equal(code.includes('if (moved) persistSplitRatio(splitRatioRef.current);'), true);
  assert.equal(code.includes('updateFromClientX(e.clientX);'), false, 'pointerdown 不得立即改写分栏比例');
  assert.equal(fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8').includes('onDoubleClick={resetSplitRatio}'), true);

  const sessionCode = fs.readFileSync(path.join(ROOT, 'src/components/infinite/AssetsAndBoardsDrawer.jsx'), 'utf8');
  const earlyIdx = sessionCode.indexOf('if (!viewerPresence.mounted || !activeViewer) return null;');
  const hookIdx = sessionCode.indexOf('const handleStepZoom = useCallback');
  assert.equal(earlyIdx > 0 && hookIdx > 0 && hookIdx < earlyIdx, true, 'handleStepZoom 必须在全屏灯箱条件 return 之前声明');
  assert.equal(
    sessionCode.indexOf('el.addEventListener(\'wheel\'') < earlyIdx,
    true,
    '原生 wheel 监听 useEffect 必须在条件 return 之前',
  );

  const inspector = fs.readFileSync(path.join(ROOT, 'src/components/InspectorDrawer.jsx'), 'utf8');
  assert.equal(inspector.indexOf('const sopInputFields = useMemo') < inspector.indexOf('if (!node) return null;'), true);
  assert.equal(inspector.indexOf('const boundInputKeys = useMemo') < inspector.indexOf('if (!node) return null;'), true);

  const guided = fs.readFileSync(path.join(ROOT, 'src/components/DirectorGuidedCards.jsx'), 'utf8');
  assert.equal(guided.indexOf('const hasAnySelection = useMemo') < guided.indexOf('if (!card) return null;'), true);
});

test('REMOTE-16: cancelRemoteMediaTask 对带 /v1 的 baseUrl 不再生成 /v1/v1/tasks', async () => {
  const seen = [];
  const res = await mediaGen.cancelRemoteMediaTask({
    remoteTask: {
      kind: 'image',
      taskId: 'img_v1_tasks',
      pollUrl: 'https://gw.example.test/v1/images/tasks/img_v1_tasks',
      pollUrls: ['https://gw.example.test/v1/images/tasks/img_v1_tasks'],
    },
    providerConfig: { imageBaseUrl: 'https://gw.example.test/v1' },
    fetchImpl: async (url, init = {}) => {
      seen.push({ url: String(url), method: String(init.method || 'GET') });
      return new Response('', { status: 405 });
    },
  });
  assert.equal(res.supported, false);
  assert.equal(seen.some((item) => item.method === 'DELETE' && item.url.includes('/v1/tasks/img_v1_tasks')), true);
  assert.equal(seen.some((item) => item.url.includes('/v1/v1/tasks/')), false);
  assert.equal(seen.some((item) => item.url === 'https://gw.example.test/v1/tasks/img_v1_tasks'), true);
});
