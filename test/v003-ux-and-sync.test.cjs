'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const v8 = require('node:v8');

const {
  createLocalTranslatorEngine,
  DOWNLOAD_REQUEST_HEADERS,
} = require('../electron/services/local-translator-engine.cjs');
const mediaGen = require('../electron/services/media-gen.cjs');
const { closestStandardRatio } = require('../shared/media-capabilities.cjs');
const {
  DEFAULT_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  MAX_SPLIT_RATIO,
  MIN_PANE_PX,
  clampSplitRatio,
  computePanelWidthPx,
} = require('../shared/shell-split-math.cjs');
const { createCommandBus, sanitizeCloneableValue } = require('../electron/services/command-bus.cjs');
const { createM2CommandHandlers } = require('../electron/services/command-handlers.cjs');
const infiniteBoardRepo = require('../electron/services/infinite-board-repo.cjs');
const infiniteRunner = require('../electron/services/infinite-runner.cjs');
const { registerInfiniteIpc } = require('../electron/ipc/infinite.cjs');
const agentTools = require('../electron/services/agent-tools.cjs');
const { createAgentOrchestrator } = require('../electron/services/agent-orchestrator.cjs');
const { buildProtocolPayloads } = require('../electron/services/llm-client.cjs');
const {
  appendTimelineUserSteer,
  buildFallbackTimeline,
} = require('../shared/director-ui-helpers.cjs');

const ROOT = path.resolve(__dirname, '..');
const FAKE_MP4 = Buffer.concat([Buffer.from('00000018667479706d703432', 'hex'), Buffer.alloc(1024, 7)]);

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makePngWithDimensions(width, height) {
  // Construct a valid PNG signature + IHDR chunk + minimal IDAT/IEND so probeLocalImageDimensions reads exact size
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // RGB
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const makeChunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };
  const scanline = Buffer.alloc(1 + width * 3, 0);
  const idat = zlib.deflateSync(scanline);
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdrData),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function mockJsonRes(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('UX-01: 离线翻译包下载携带 ZaoWu-Studio UA，遇 HTTP 406 自动双通道回退并校验 SHA-256', async () => {
  const tmp = makeTempDir('zaowu-ux-406-');
  try {
    const rawPayload = Buffer.from('// bergamot-translator test fixture bundle\nconsole.log("ok");\n', 'utf8');
    const zstPayload = Buffer.from(zlib.zstdCompressSync(rawPayload));
    const expectedSha = crypto.createHash('sha256').update(zstPayload).digest('hex');

    const filesSpec = [
      {
        name: 'bergamot-translator.wasm',
        urls: ['https://cdn.example.invalid/pack/test.wasm.zst'],
        zstd: true,
        sha256: expectedSha,
        compressedSize: zstPayload.length,
        decompressedSize: rawPayload.length,
      },
    ];

    const primaryHeaders = [];
    const fallbackHeaders = [];
    let primaryCalls = 0;
    let fallbackCalls = 0;

    const primaryFetch = async (_url, opts = {}) => {
      primaryCalls += 1;
      primaryHeaders.push({ ...(opts.headers || {}) });
      return new Response('Not Acceptable', { status: 406 });
    };

    const fallbackFetch = async (_url, opts = {}) => {
      fallbackCalls += 1;
      fallbackHeaders.push({ ...(opts.headers || {}) });
      return new Response(zstPayload, {
        status: 200,
        headers: { 'content-length': String(zstPayload.length) },
      });
    };

    const progressEvents = [];
    const engine = createLocalTranslatorEngine({
      userDataDir: tmp,
      packDirOverride: path.join(tmp, 'pack'),
      filesSpec,
      fetchImpl: primaryFetch,
      fallbackFetchImpl: fallbackFetch,
      retryBaseDelayMs: 5,
      onProgress: (ev) => progressEvents.push(ev),
    });

    const dlRes = await engine.downloadPack();
    assert.equal(dlRes.status, 'ready');
    assert.equal(dlRes.percent, 100);
    assert.equal(engine.isReady(), true);
    assert.equal(primaryCalls, 1, '主通道返回 406 后应切换备用通道');
    assert.equal(fallbackCalls, 1, '备用通道应完成下载');
    assert.equal(primaryHeaders[0]['User-Agent'], DOWNLOAD_REQUEST_HEADERS['User-Agent']);
    assert.equal(fallbackHeaders[0]['User-Agent'], 'ZaoWu-Studio/1.0');
    assert.equal(fallbackHeaders[0].Accept, '*/*');
    assert.equal(
      fs.readFileSync(path.join(tmp, 'pack', 'bergamot-translator.wasm'), 'utf8'),
      rawPayload.toString('utf8'),
    );
    assert.equal(progressEvents.some((p) => p.status === 'ready' && p.percent === 100), true);

    // 验证单通道遇 406 后短退避重试至多 2 次恢复场景
    const tmpRetry = makeTempDir('zaowu-ux-406-retry-');
    try {
      let retryAttempts = 0;
      const retryEngine = createLocalTranslatorEngine({
        userDataDir: tmpRetry,
        packDirOverride: path.join(tmpRetry, 'pack'),
        filesSpec,
        retryBaseDelayMs: 5,
        fetchImpl: async () => {
          retryAttempts += 1;
          if (retryAttempts <= 2) {
            return new Response('Not Acceptable', { status: 406 });
          }
          return new Response(zstPayload, { status: 200 });
        },
      });
      const retryRes = await retryEngine.downloadPack();
      assert.equal(retryAttempts, 3, '主通道应在首次失败后执行最多 2 次短退避重试并成功');
      assert.equal(retryRes.status, 'ready');
      assert.equal(retryEngine.isReady(), true);
    } finally {
      fs.rmSync(tmpRetry, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('UX-02: normalizeUpstreamProgress 统一解析异构真实百分比，禁止无依据时伪造', async () => {
  const { normalizeUpstreamProgress } = mediaGen;
  assert.equal(normalizeUpstreamProgress({ progress: 0.45 }), 45);
  assert.equal(normalizeUpstreamProgress({ progress: 0 }), 0);
  assert.equal(normalizeUpstreamProgress({ progress: 72 }), 72);
  assert.equal(normalizeUpstreamProgress({ progress: '45%' }), 45);
  assert.equal(normalizeUpstreamProgress({ data: { percentage: '83%' } }), 83);
  assert.equal(normalizeUpstreamProgress({ data: { percent: 0.6 } }), 60);
  assert.equal(normalizeUpstreamProgress({ progress_percent: 91.4 }), 91);
  assert.equal(normalizeUpstreamProgress({ completed_steps: 9, total_steps: 20 }), 45);
  assert.equal(normalizeUpstreamProgress({ data: { step: 3, steps: 10 } }), 30);
  assert.equal(normalizeUpstreamProgress({ status: 'processing' }), null);

  // 验证异步生图与视频轮询统一透出解析后百分比
  const tmp = makeTempDir('zaowu-ux-pct-');
  try {
    const outPng = path.join(tmp, 'out.png');
    const validPng = makePngWithDimensions(64, 64);
    let imgPollSeq = 0;
    const imgEvents = [];
    const imgFetch = async (url) => {
      if (String(url).includes('/images/generations')) {
        return mockJsonRes({ task_id: 'img_t1', status: 'queued', queue_position: 2 });
      }
      if (String(url).includes('/images/tasks/img_t1')) {
        imgPollSeq += 1;
        if (imgPollSeq === 1) {
          return mockJsonRes({ status: 'processing', progress: 0.65 });
        }
        return mockJsonRes({ status: 'completed', data: [{ b64_json: validPng.toString('base64') }] });
      }
      return mockJsonRes({}, 404);
    };

    await mediaGen.callImageGeneration({
      baseUrl: 'https://api.example.invalid/v1',
      apiKey: 'test-key',
      model: 'gpt-image-1',
      prompt: 'test progress',
      outPngPath: outPng,
      pollIntervalMs: 5,
      onProgress: (ev) => imgEvents.push(ev),
      fetchImpl: imgFetch,
    });
    assert.equal(imgEvents.some((e) => e.stage === 'queued' && e.progress === null), true);
    assert.equal(imgEvents.some((e) => e.stage === 'processing' && e.progress === 65), true);

    const outMp4 = path.join(tmp, 'out.mp4');
    let vidPollSeq = 0;
    const vidEvents = [];
    const vidFetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/v1/videos')) {
        return mockJsonRes({ id: 'vid_t1', status: 'queued', queue_position: 1 });
      }
      if (u.includes('/v1/videos/vid_t1')) {
        vidPollSeq += 1;
        if (vidPollSeq === 1) {
          return mockJsonRes({ status: 'processing', completed_steps: 6, total_steps: 10 });
        }
        return mockJsonRes({ status: 'succeeded', data: { video_url: 'https://cdn.example.invalid/final.mp4' } });
      }
      if (u === 'https://cdn.example.invalid/final.mp4') {
        return new Response(FAKE_MP4, { status: 200 });
      }
      return mockJsonRes({}, 404);
    };

    await mediaGen.callVideoGeneration({
      baseUrl: 'https://api.example.invalid/v1',
      apiKey: 'test-key',
      model: 'sora-2',
      prompt: 'test vid progress',
      outMp4Path: outMp4,
      pollIntervalMs: 5,
      onProgress: (ev) => vidEvents.push(ev),
      fetchImpl: vidFetch,
    });
    assert.equal(vidEvents.some((e) => e.stage === 'processing' && e.progress === 60), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('UX-03: 图片真实分辨率探测、proportion 自适应与全屏灯箱无截断缩放平移合约', async () => {
  const tmp = makeTempDir('zaowu-ux-dims-');
  try {
    const portraitPng = path.join(tmp, 'portrait_9_16.png');
    fs.writeFileSync(portraitPng, makePngWithDimensions(1080, 1920));
    const widePng = path.join(tmp, 'wide_16_9.png');
    fs.writeFileSync(widePng, makePngWithDimensions(1280, 720));

    const pDims = mediaGen.probeLocalImageDimensions(portraitPng);
    assert.deepEqual(pDims, { width: 1080, height: 1920 });
    assert.equal(closestStandardRatio(pDims.width, pDims.height), '9:16');

    const wDims = mediaGen.probeLocalImageDimensions(widePng);
    assert.deepEqual(wDims, { width: 1280, height: 720 });
    assert.equal(closestStandardRatio(wDims.width, wDims.height), '16:9');

    // 验证 infinite:pickImage 与 infinite:probeImage 返回宽高和标准比例
    const ipcHandlers = new Map();
    registerInfiniteIpc({
      BrowserWindow: null,
      ipcMain: {
        removeHandler: () => {},
        handle: (ch, fn) => ipcHandlers.set(ch, fn),
      },
      dialog: {
        showOpenDialog: async () => ({ canceled: false, filePaths: [portraitPng] }),
      },
      session: null,
      path,
      fs,
      infiniteBoardRepo,
      infiniteRunner,
      allowMediaRoot: () => {},
      allowMediaPathsFromObject: () => {},
      getMainWindow: () => null,
      getInfiniteBoardsDir: () => tmp,
      getFfmpegInfo: () => ({ ok: false }),
      getRuntimeProvider: () => ({}),
      renderHtmlToPng: null,
      captureAnimationFrames: null,
    });

    const picked = await ipcHandlers.get('infinite:pickImage')();
    assert.equal(picked.canceled, false);
    assert.equal(picked.width, 1080);
    assert.equal(picked.height, 1920);
    assert.equal(picked.ratio, '9:16');

    const probed = await ipcHandlers.get('infinite:probeImage')(null, { filePath: widePng });
    assert.equal(probed.ok, true);
    assert.equal(probed.width, 1280);
    assert.equal(probed.height, 720);
    assert.equal(probed.ratio, '16:9');

    // 校验前端卡片与灯箱代码合约（等比自适应、object-fit: contain、flex 居中无截断、缩放与平移）
    const cardCode = fs.readFileSync(path.join(ROOT, 'src/components/infinite/CardNode.jsx'), 'utf8');
    const drawerCode = fs.readFileSync(path.join(ROOT, 'src/components/infinite/AssetsAndBoardsDrawer.jsx'), 'utf8');
    const cssCode = fs.readFileSync(path.join(ROOT, 'src/styles/v3.css'), 'utf8');
    const canvasCode = fs.readFileSync(path.join(ROOT, 'src/components/InfiniteCanvasView.jsx'), 'utf8');
    assert.equal(cardCode.includes('actualWidth = 0, actualHeight = 0'), true);
    assert.equal(cardCode.includes('upstreamWidth') && canvasCode.includes('upstreamWidth'), true);
    assert.equal(cardCode.includes('zw-inf-img-contain'), true);
    assert.equal(cardCode.includes('onOpenViewer?.(id)'), true);
    assert.equal(drawerCode.includes('zw-viewer-stage'), true);
    assert.equal(drawerCode.includes('1:1 原图') && drawerCode.includes('适应屏幕'), true);
    assert.equal(drawerCode.includes('clampZoomVal') && drawerCode.includes('0.5') && drawerCode.includes('3'), true);
    assert.equal(drawerCode.includes('passive: false'), true);
    assert.equal(cssCode.includes('.zw-viewer-stage') && cssCode.includes('overflow: hidden') && cssCode.includes('min-height: 0') && cssCode.includes('min-width: 0'), true);
    assert.equal(cssCode.includes('.zw-inf-img-contain') && cssCode.includes('object-fit: contain'), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('UX-04: 中间分栏拖拽比例夹紧与双侧 >= 320px 约束、App/v3.css 分隔条合约', () => {
  assert.equal(DEFAULT_SPLIT_RATIO, 0.46);
  assert.equal(MIN_SPLIT_RATIO, 0.22);
  assert.equal(MAX_SPLIT_RATIO, 0.78);
  assert.equal(MIN_PANE_PX, 320);

  // 舞台宽 1200px：极限左/右拖拽下均满足两侧 >= 320px 且比例受 0.22..0.78 限制
  const minW = computePanelWidthPx(0.05, 1200);
  const maxW = computePanelWidthPx(0.95, 1200);
  assert.equal(minW >= 320, true);
  assert.equal(1200 - maxW >= 320, true);
  assert.equal(clampSplitRatio(0.05, 1200) >= MIN_SPLIT_RATIO, true);
  assert.equal(clampSplitRatio(0.95, 1200) <= MAX_SPLIT_RATIO, true);

  // 舞台宽 800px：320/800 = 0.40, (800-320)/800 = 0.60
  assert.equal(computePanelWidthPx(0.22, 800), 320);
  assert.equal(computePanelWidthPx(0.78, 800), 480);

  // 默认 0.46 复位
  assert.equal(computePanelWidthPx(DEFAULT_SPLIT_RATIO, 1000), 460);

  const appCode = fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8');
  const cssCode = fs.readFileSync(path.join(ROOT, 'src/styles/v3.css'), 'utf8');
  assert.equal(appCode.includes('zw-splitter') && appCode.includes('resetSplitRatio') && appCode.includes('--panel-basis'), true);
  assert.equal(cssCode.includes('.zw-stage.is-resizing') && cssCode.includes('.zw-splitter'), true);
});

test('UX-05: 重复连线 alreadyConnected、Agent 结果剥离完整 board、幂等指纹连续2轮重复强制收敛、实时引导独立气泡与间隙中断', async () => {
  const tmp = makeTempDir('zaowu-ux-loop-steer-');
  try {
    const boardsDir = path.join(tmp, 'boards');
    fs.mkdirSync(boardsDir, { recursive: true });
    let capturedBroadcast = null;
    const handlers = createM2CommandHandlers({
      getProjectsDir: () => tmp,
      getSessionsDir: () => tmp,
      getInfiniteBoardsDir: () => boardsDir,
      getUserWorkflowsDir: () => tmp,
      getConfigPath: () => path.join(tmp, 'cfg.json'),
      configStore: { loadRawConfig: () => ({}) },
      getRuntimeProvider: () => ({}),
      getFfmpegInfo: () => ({ ok: false }),
      getPublicAppState: () => ({}),
      projectStore: { listProjects: () => [], getProject: () => ({}), attachBoard: () => {} },
      sessionStore: {},
      infiniteBoardRepo,
      infiniteRunner,
      sopRepo: { listWorkflows: () => [] },
      sopMarketplace: {},
      runHistoryStore: {},
      workflowRunner: {},
    });
    const bus = createCommandBus({
      handlers,
      onCommandExecuted: (env) => {
        capturedBroadcast = env;
      },
    });

    const aEnv = await bus.dispatch('infinite.addNode', {
      boardId: 'b1',
      node: { id: 'n_src', type: 'text', data: { title: '脚本', prompt: '清晨湖畔' } },
    }, { source: 'agent' });
    const bEnv = await bus.dispatch('infinite.addNode', {
      boardId: 'b1',
      node: { id: 'n_img', type: 'image', data: { title: '分镜' } },
    }, { source: 'agent' });
    assert.ok(aEnv.data.board && bEnv.data.board, '命令总线返回必须保留完整 board 供 UI 同步');

    const c1 = await bus.dispatch('infinite.connectNodes', {
      boardId: 'b1',
      sourceNodeId: 'n_src',
      targetNodeId: 'n_img',
    }, { source: 'agent' });
    assert.equal(c1.data.alreadyConnected, false);
    const c2 = await bus.dispatch('infinite.connectNodes', {
      boardId: 'b1',
      sourceNodeId: 'n_src',
      targetNodeId: 'n_img',
    }, { source: 'agent' });
    assert.equal(c2.data.alreadyConnected, true, '重复连线应返回 alreadyConnected: true');
    assert.equal(c2.data.board.edges.length, c1.data.board.edges.length, '重复连线不得追加冗余边');

    // agent-tools 返回给模型的对象剥离完整 board，同时广播给 UI 仍保留完整 board
    const toolExec = agentTools.createAgentToolExecutor({ commandBus: bus, onAgentEvent: () => {} });
    const toolAddOut = await toolExec.runSingleTool({
      toolName: 'infinite_add_node',
      args: { boardId: 'b1', node: { id: 'n_extra', type: 'note', data: { title: '便签' } } },
      sessionId: 'sess_tool_slim',
      outDir: tmp,
    });
    assert.equal(toolAddOut.data.board, undefined, 'agent-tools 返给模型结果不应含完整 board 大对象');
    assert.ok(capturedBroadcast?.data?.board?.nodes?.some((n) => n.id === 'n_extra'), 'UI 广播应包含完整 board');

    // 幂等工具连续 2 轮重复参数调用 -> 直接强制收敛退出，不死循环
    let dedupeTurns = 0;
    const dedupeOrch = createAgentOrchestrator({
      getProviderConfig: () => ({ baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', llmModel: 'deepseek-chat', apiProtocol: 'openai_chat' }),
      getFfmpegInfo: () => ({ ok: false }),
      getOutputBaseDir: () => tmp,
      getUserWorkflowsDir: () => tmp,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all' } }),
      getCommandBus: () => bus,
    });
    const dedupeFetch = async () => {
      dedupeTurns += 1;
      if (dedupeTurns === 1) {
        return mockJsonRes({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'tc_conn_1', type: 'function', function: { name: 'infinite_connect_nodes', arguments: JSON.stringify({ boardId: 'b1', sourceNodeId: 'n_src', targetNodeId: 'n_img' }) } }],
            },
          }],
        });
      }
      // 第 2、3 轮不断重复发相同边（甚至调整字段顺序、修改 label）
      return mockJsonRes({
        choices: [{
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{ id: `tc_conn_${dedupeTurns}`, type: 'function', function: { name: 'infinite_connect_nodes', arguments: JSON.stringify({ targetNodeId: 'n_img', boardId: 'b1', sourceNodeId: 'n_src', label: `重复${dedupeTurns}` }) } }],
          },
        }],
      });
    };
    const dedupeRes = await dedupeOrch.runAgentTurn({
      sessionId: 'sess_dedupe',
      sop: { meta: { id: 's1', name: '防重复' }, nodes: [], edges: [] },
      userMessage: '连线并收敛',
      fetchImpl: dedupeFetch,
    });
    assert.equal(dedupeTurns, 3, '首轮执行后连续 2 轮全重复应立即收敛退出');
    assert.equal(dedupeRes.loopConvergedByDedupe, true);

    // 多工具串行间隙消费实时引导并写入独立 user_steer timeline，不进 toolSteps
    let steerRound = 0;
    let seenSteerInRound2 = false;
    let round2ToolResultsCount = 0;
    let injectedSteer = false;
    const steerEvents = [];
    const steerOrch = createAgentOrchestrator({
      getProviderConfig: () => ({ baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', llmModel: 'deepseek-chat', apiProtocol: 'openai_chat' }),
      getFfmpegInfo: () => ({ ok: false }),
      getOutputBaseDir: () => tmp,
      getUserWorkflowsDir: () => tmp,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all' } }),
      getCommandBus: () => bus,
      onAgentEvent: (ev) => {
        steerEvents.push(ev);
        if (ev?.type === 'agent:permission_request' && ev.requestId) {
          setTimeout(() => {
            steerOrch.resolvePermission(ev.requestId, 'allow_once');
            if (!injectedSteer) {
              injectedSteer = true;
              steerOrch.steerTurn('sess_serial_steer', '改用冷冽清晨氛围，取消第二个节点');
            }
          }, 5);
        }
      },
    });
    const serialFetch = async (_url, opts = {}) => {
      steerRound += 1;
      const body = JSON.parse(opts.body || '{}');
      if (steerRound === 1) {
        return mockJsonRes({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                { id: 'c_s1', type: 'function', function: { name: 'run_shell_command', arguments: JSON.stringify({ command: `"${process.execPath}" -e "setTimeout(()=>console.log('ok1'), 100)"` }) } },
                { id: 'c_s2', type: 'function', function: { name: 'infinite_add_node', arguments: JSON.stringify({ boardId: 'b1', node: { id: 'should_not_exist', type: 'note' } }) } },
              ],
            },
          }],
        });
      }
      const msgs = body.messages || [];
      seenSteerInRound2 = msgs.some((m) => m.role === 'user' && String(m.content || '').includes('冷冽清晨氛围'));
      round2ToolResultsCount = msgs.filter((m) => m.role === 'tool').length;
      return mockJsonRes({
        choices: [{ message: { role: 'assistant', content: '已响应间隙实时引导并跳过原第二个步骤。' } }],
      });
    };

    const steerRes = await steerOrch.runAgentTurn({
      sessionId: 'sess_serial_steer',
      sop: { meta: { id: 's2', name: '间隙引导测试' }, nodes: [], edges: [] },
      userMessage: '先执行工具',
      fetchImpl: serialFetch,
    });
    assert.equal(seenSteerInRound2, true);
    assert.equal(round2ToolResultsCount, 2, '每个发出过的 tool_call_id 都必须有配对 tool 响应避免协议 400');
    const bAfterSteer = infiniteBoardRepo.loadBoard(boardsDir, 'b1');
    assert.equal(bAfterSteer.nodes.some((n) => n.id === 'should_not_exist'), false, '间隙引导应中断尚未执行的后续工具');
    assert.equal(steerRes.toolSteps.some((s) => s.tool === 'user_steer'), false, 'toolSteps 严禁再出现 user_steer');
    assert.equal(steerRes.timeline.some((it) => it.kind === 'user_steer' && it.text.includes('冷冽清晨氛围')), true);
    assert.equal(steerEvents.some((ev) => ev.type === 'agent:user_steer'), true);

    // 验证 openai_responses 与 gemini_native 协议分段映射以及 UI 引导气泡合流去重
    const testMsgs = [
      { role: 'user', content: '初始需求' },
      { role: 'assistant', content: '开始执行' },
      { role: 'user', content: '[创作者实时引导]：改成夜晚雨景' },
    ];
    const respPayloads = buildProtocolPayloads({ protocol: 'openai_responses', model: 'gpt-5', systemPrompt: 'sys', messages: testMsgs });
    assert.equal(respPayloads[0].input.includes('---\n\n[User]\n[创作者实时引导]：改成夜晚雨景'), true);
    const gemPayloads = buildProtocolPayloads({ protocol: 'gemini_native', model: 'gemini-2.5-pro', systemPrompt: 'sys', messages: testMsgs });
    assert.equal(gemPayloads[0].contents[0].parts.length, 3, 'gemini_native 应把每条消息独立映射为单独 part');

    let uiTl = appendTimelineUserSteer([], { id: 'opt_1', text: '中途补充风格', optimistic: true });
    uiTl = appendTimelineUserSteer(uiTl, { id: 'srv_1', text: '中途补充风格' });
    assert.equal(uiTl.length, 1, '流式乐观插入与服务端事件合并应保持单条气泡');
    const fbTl = buildFallbackTimeline({ liveTimeline: uiTl });
    assert.equal(fbTl[0].kind, 'user_steer');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('UX-06: commandBus 剥离不可克隆字段通过结构化克隆，Agent 画布生成全生命周期状态与完成结果同步UI', async () => {
  const tmp = makeTempDir('zaowu-ux-sync-');
  try {
    const boardsDir = path.join(tmp, 'boards');
    fs.mkdirSync(boardsDir, { recursive: true });
    const ac = new AbortController();
    const dirtyArgs = {
      boardId: 'sync_b',
      nodeId: 'n_img_1',
      onProgress: () => {},
      abortSignal: ac.signal,
      nested: { fn: () => {}, sym: Symbol('x'), label: 'ok' },
    };
    const cleaned = sanitizeCloneableValue(dirtyArgs);
    assert.equal(cleaned.onProgress, undefined);
    assert.equal(cleaned.abortSignal, undefined);
    assert.equal(cleaned.nested.fn, undefined);
    assert.equal(cleaned.nested.label, 'ok');
    assert.doesNotThrow(() => v8.serialize(cleaned), '清洗后对象必须可被 V8 / Electron IPC Structured Clone 序列化');

    // 验证全生命周期同步：submitted running -> progress -> done(真实宽高) + 广播含完整 board + 白名单放行
    const windowProgressEvents = [];
    const allowlistedObjects = [];
    const broadcasts = [];
    const contextProgressEvents = [];

    const validPng = makePngWithDimensions(1280, 720);
    let busyCheckDuringGen = null;

    const handlers = createM2CommandHandlers({
      getProjectsDir: () => tmp,
      getSessionsDir: () => tmp,
      getInfiniteBoardsDir: () => boardsDir,
      getUserWorkflowsDir: () => tmp,
      getConfigPath: () => path.join(tmp, 'cfg.json'),
      configStore: { loadRawConfig: () => ({}) },
      getRuntimeProvider: () => ({ imageModel: '', baseUrl: '' }),
      getFfmpegInfo: () => ({ ok: false }),
      renderHtmlToPng: async (_html, outPath) => {
        // 生图正在执行中：校验持久化画板已经变为 running / isBusy: true
        busyCheckDuringGen = infiniteBoardRepo.loadBoard(boardsDir, 'sync_b');
        fs.writeFileSync(outPath, validPng);
      },
      getMainWindow: () => ({
        isDestroyed: () => false,
        webContents: {
          send: (channel, payload) => {
            if (channel === 'infinite:node_progress') windowProgressEvents.push(payload);
          },
        },
      }),
      allowMediaPathsFromObject: (obj) => allowlistedObjects.push(obj),
      getPublicAppState: () => ({}),
      projectStore: { listProjects: () => [], getProject: () => ({}), attachBoard: () => {} },
      sessionStore: {},
      infiniteBoardRepo,
      infiniteRunner,
      sopRepo: { listWorkflows: () => [] },
      sopMarketplace: {},
      runHistoryStore: {},
      workflowRunner: {},
    });

    const bus = createCommandBus({
      handlers,
      onCommandExecuted: (env) => {
        // 用 v8.serialize 确保经 commandBus 广播出的 envelope 真实可克隆不报错！
        v8.serialize(env);
        broadcasts.push(env);
      },
    });

    await bus.dispatch('infinite.addNode', {
      boardId: 'sync_b',
      node: { id: 'n_img_1', type: 'image', data: { title: '日出分镜', ratio: '16:9', prompt: '海边日出' } },
    }, { source: 'agent' });

    const genEnv = await bus.dispatch('infinite.generateNode', {
      boardId: 'sync_b',
      nodeId: 'n_img_1',
      count: 1,
      ratio: 'match_input',
      forceLocal: true,
    }, {
      source: 'agent',
      sessionId: 'sess_sync',
      abortSignal: ac.signal,
      onProgress: (prog) => contextProgressEvents.push(prog),
    });

    const duringNode = busyCheckDuringGen?.nodes?.find((n) => n.id === 'n_img_1');
    assert.equal(duringNode?.data?.status, 'running', '生成期间磁盘画板节点应为 running');
    assert.equal(duringNode?.data?.isBusy, true, '生成期间节点 isBusy 应为 true');

    assert.equal(
      windowProgressEvents.some((ev) => ev.nodeId === 'n_img_1' && ev.status === 'running' && ev.stage === 'submitted'),
      true,
      '启动前应向主窗口发 infinite:node_progress (status: running)',
    );
    assert.equal(
      windowProgressEvents.some((ev) => ev.nodeId === 'n_img_1' && ev.stage === 'rendering'),
      true,
      '过程中应同步转发 progress 到主窗口',
    );
    assert.equal(contextProgressEvents.length > 0, true, 'context.onProgress 也应收到双向同步事件');

    const finalBroadcast = broadcasts.find((b) => b.commandId === 'infinite.generateNode');
    assert.ok(finalBroadcast?.data?.board, '完成后 command:executed 广播必须携带最新完整 board');
    const finalNode = finalBroadcast.data.board.nodes.find((n) => n.id === 'n_img_1');
    assert.equal(finalNode.data.status, 'done');
    assert.equal(finalNode.data.isBusy, false);
    assert.equal(finalNode.data.actualWidth, 1280);
    assert.equal(finalNode.data.actualHeight, 720);
    assert.equal(finalNode.data.ratio, '16:9');
    assert.equal(Boolean(finalNode.data.imagePath && fs.existsSync(finalNode.data.imagePath)), true);
    assert.equal(allowlistedObjects.length > 0, true, '完成后应放行生成产物的媒体白名单');
    assert.equal(genEnv.args.onProgress, undefined, 'envelope.args 不得泄漏函数回调');

    // 验证失败路径：generateNode 抛错后节点亦应回退为 error 状态（isBusy: false）并同步推送至主窗口
    const errWindowEvents = [];
    const failHandlers = createM2CommandHandlers({
      getProjectsDir: () => tmp,
      getSessionsDir: () => tmp,
      getInfiniteBoardsDir: () => boardsDir,
      getUserWorkflowsDir: () => tmp,
      getConfigPath: () => path.join(tmp, 'cfg.json'),
      configStore: { loadRawConfig: () => ({}) },
      getRuntimeProvider: () => ({ imageModel: '', baseUrl: '' }),
      getFfmpegInfo: () => ({ ok: false }),
      renderHtmlToPng: async () => {
        throw new Error('模拟渲染引擎异常');
      },
      getMainWindow: () => ({
        isDestroyed: () => false,
        webContents: {
          send: (channel, payload) => {
            if (channel === 'infinite:node_progress') errWindowEvents.push(payload);
          },
        },
      }),
      allowMediaPathsFromObject: () => {},
      getPublicAppState: () => ({}),
      projectStore: { listProjects: () => [], getProject: () => ({}), attachBoard: () => {} },
      sessionStore: {},
      infiniteBoardRepo,
      infiniteRunner,
      sopRepo: { listWorkflows: () => [] },
      sopMarketplace: {},
      runHistoryStore: {},
      workflowRunner: {},
    });
    const failBus = createCommandBus({ handlers: failHandlers, onCommandExecuted: () => {} });
    await failBus.dispatch('infinite.addNode', {
      boardId: 'sync_b',
      node: { id: 'n_img_err', type: 'image', data: { title: '失败校验卡', ratio: '16:9', prompt: '测试失败同步' } },
    }, { source: 'agent' });
    await assert.rejects(
      () => failBus.dispatch('infinite.generateNode', { boardId: 'sync_b', nodeId: 'n_img_err', count: 1, forceLocal: true }, { source: 'agent' }),
      /模拟渲染引擎异常/,
    );
    const errBoard = infiniteBoardRepo.loadBoard(boardsDir, 'sync_b');
    const errNode = errBoard.nodes.find((n) => n.id === 'n_img_err');
    assert.equal(errNode.data.status, 'error');
    assert.equal(errNode.data.isBusy, false);
    assert.equal(
      errWindowEvents.some((ev) => ev.nodeId === 'n_img_err' && ev.status === 'error' && ev.isBusy === false),
      true,
      '失败时也应向主窗口推送 infinite:node_progress 清除 busy 态',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
