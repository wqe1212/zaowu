'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const llmClient = require('../electron/services/llm-client.cjs');
const configStore = require('../electron/services/config-store.cjs');
const { createAgentOrchestrator, classifyToolRisk } = require('../electron/services/agent-orchestrator.cjs');
const { registerInfiniteIpc } = require('../electron/ipc/infinite.cjs');
const infiniteBoardRepo = require('../electron/services/infinite-board-repo.cjs');
const infiniteRunner = require('../electron/services/infinite-runner.cjs');
const ffmpegFinder = require('../electron/services/ffmpeg-finder.cjs');

const mockCodec = {
  isAvailable: () => true,
  encrypt: (s) => `ENC:${Buffer.from(s, 'utf8').toString('base64')}`,
  decrypt: (c) => Buffer.from(String(c).replace(/^ENC:/, ''), 'base64').toString('utf8'),
};

test('NZ-01: 通用中转站遇 /v1/messages 403 分发禁用时自动回退 /v1/chat/completions，且全败时优先保留主协议真实原因', async () => {
  let mode = 'fallback_ok';
  const hitUrls = [];

  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      hitUrls.push(req.url);
      if (req.url.endsWith('/messages')) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: { message: 'This group does not allow /v1/messages dispatch', type: 'permission_error' },
        }));
        return;
      }
      if (req.url.endsWith('/chat/completions')) {
        if (mode === 'primary_real_err') {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            error: { message: '当前渠道暂无 claude-sonnet-4 可用实例，请切换其他模型' },
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          model: 'claude-sonnet-4-20250514',
          choices: [{ message: { content: '您好！已通过 OpenAI 兼容通道正常响应。' } }],
        }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Not Found' } }));
    });
  });

  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    // 1. 即使显式设为 anthropic_messages（中转站禁用 /v1/messages 分发），也能自动回退 /v1/chat/completions 成功调通
    const okRes = await llmClient.callChatCompletion({
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: 'sk-relay-demo',
      model: 'claude-sonnet-4-20250514',
      apiProtocol: 'anthropic_messages',
      userPrompt: '您好',
      expectJson: false,
    });
    assert.match(okRes.cleanText, /正常响应/);
    assert.ok(hitUrls.some((u) => u.endsWith('/messages')));
    assert.ok(hitUrls.some((u) => u.endsWith('/chat/completions')));

    // 2. auto 模式下若首候选 /v1/chat/completions 报真实渠道错误、次候选 /v1/messages 报 403 分发禁用，最终诊断必须保留主协议真实报错而非被 403 覆盖
    mode = 'primary_real_err';
    hitUrls.length = 0;
    await assert.rejects(
      () => llmClient.callChatCompletion({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: 'sk-relay-demo',
        model: 'claude-sonnet-4-20250514',
        apiProtocol: 'auto',
        userPrompt: '您好',
        expectJson: false,
        disableInnerRetry: true,
      }),
      /当前渠道暂无 claude-sonnet-4 可用实例/,
    );
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('NZ-02: 支持新增多个独立自定义服务商及手动添加/移除模型 ID，且重新拉取 /v1/models 不冲掉手动模型', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-nz02-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  try {
    // 1. 创建两个独立自定义服务商（生图站 + 视频站），并手动添加未在 /v1/models 列出的模型
    configStore.saveConfigPatch(cfgPath, {
      upsertProvider: {
        id: 'custom_img_site',
        name: '我的独立生图站',
        type: 'api',
        baseUrl: 'https://img-relay.example/v1',
        apiKey: 'sk-img-12345678',
        enabled: true,
        addManualModel: { id: 'gpt-image-2.6-flare', kind: 'image' },
      },
    }, mockCodec);

    configStore.saveConfigPatch(cfgPath, {
      upsertProvider: {
        id: 'custom_vid_site',
        name: '我的独立视频站',
        type: 'api',
        baseUrl: 'https://vid-relay.example/v1',
        apiKey: 'sk-vid-87654321',
        enabled: true,
        addManualModel: { id: 'seedance2.0mini', kind: 'video' },
      },
      slotBindings: {
        image: { providerId: 'custom_img_site', modelId: 'gpt-image-2.6-flare' },
        video: { providerId: 'custom_vid_site', modelId: 'seedance2.0mini' },
      },
    }, mockCodec);

    // 2. 模拟重新执行 probeProvider 覆盖写入远端 /v1/models（远端仅返回文本模型，不含手动视频模型）
    configStore.saveConfigPatch(cfgPath, {
      upsertProvider: {
        id: 'custom_vid_site',
        cachedModels: [
          { id: 'global:balanced-model', label: 'global:balanced-model', kind: 'llm' },
        ],
        fetchedAt: new Date().toISOString(),
      },
    }, mockCodec);

    const pub = configStore.toPublicState(configStore.loadRawConfig(cfgPath), true);
    assert.equal(pub.providers.custom_img_site.name, '我的独立生图站');
    assert.equal(pub.providers.custom_img_site.isCustom, true);
    assert.equal(pub.providers.custom_vid_site.name, '我的独立视频站');
    assert.equal(pub.providers.custom_vid_site.isCustom, true);

    const vidModels = pub.providers.custom_vid_site.cachedModels;
    assert.equal(vidModels.some((m) => m.id === 'seedance2.0mini' && m.kind === 'video' && m.manual === true), true, '重新拉取 /v1/models 后手动模型必须完整保留');
    assert.equal(vidModels.some((m) => m.id === 'global:balanced-model' && m.kind === 'llm'), true);

    // 3. 移除手动模型时同步从列表删除并自动解绑对应槽位
    configStore.saveConfigPatch(cfgPath, {
      upsertProvider: {
        id: 'custom_vid_site',
        removeManualModel: 'seedance2.0mini',
      },
    }, mockCodec);
    const afterRem = configStore.toPublicState(configStore.loadRawConfig(cfgPath), true);
    assert.equal(afterRem.providers.custom_vid_site.cachedModels.some((m) => m.id === 'seedance2.0mini'), false);
    assert.equal(afterRem.slotBindings.video.modelId, '', '移除正在绑定的手动模型后应自动清空悬空槽位');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('NZ-03: 零生图、零视频配置下系统提示词明确声明槽位未配置，且误调 generate_media 不弹付费确认框、不崩溃并平滑切换本机渲染', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-nz03-'));
  try {
    // 1. 未配生图/视频槽位时 classifyToolRisk 不得判为 elevated 避免卡住小白
    assert.equal(classifyToolRisk('generate_media', { kind: 'image' }, { providerConfig: { llmModel: 'm1' } }).level, 'safe');
    assert.equal(classifyToolRisk('generate_media', { kind: 'video' }, { providerConfig: { llmModel: 'm1' } }).level, 'safe');

    const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
    let seenSysPrompt = '';
    let seenFallbackToolMsg = null;
    let step = 0;

    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'sk-demo',
        llmModel: 'global:balanced-model',
        imageModel: '',
        videoModel: '',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'auto' } }),
      renderHtmlToPng: async (_html, outPath) => {
        fs.writeFileSync(outPath, tinyPng);
        return outPath;
      },
    });

    const res = await orch.runAgentTurn({
      sessionId: 'sess_nz03',
      userMessage: '请帮我做一张海报和视频',
      fetchImpl: async (_url, init = {}) => {
        step += 1;
        const body = JSON.parse(init.body || '{}');
        if (step === 1) {
          seenSysPrompt = body.messages[0]?.content || '';
          return new Response(JSON.stringify({
            model: 'global:balanced-model',
            choices: [{
              message: {
                content: '',
                tool_calls: [{
                  id: 'tc_mis_1',
                  type: 'function',
                  function: { name: 'generate_media', arguments: JSON.stringify({ kind: 'video', prompt: 'sunrise' }) },
                }],
              },
            }],
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (step === 2) {
          const toolMsg = body.messages.find((m) => m.role === 'tool');
          seenFallbackToolMsg = JSON.parse(toolMsg.content);
          return new Response(JSON.stringify({
            model: 'global:balanced-model',
            choices: [{
              message: {
                content: '',
                tool_calls: [{
                  id: 'tc_local_1',
                  type: 'function',
                  function: { name: 'render_poster_png', arguments: JSON.stringify({ html: '<h1>治愈清晨</h1>', fileName: 'scene_01.png' }) },
                }],
              },
            }],
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({
          model: 'global:balanced-model',
          choices: [{ message: { content: '已使用本机高清渲染引擎为您生成画面 scene_01.png。' } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });

    assert.match(seenSysPrompt, /生图=未配置/);
    assert.match(seenSysPrompt, /视频=未配置/);
    assert.equal(seenFallbackToolMsg.slotUnconfigured, true);
    assert.ok(Array.isArray(seenFallbackToolMsg.recommendedFallbackTools));
    assert.ok(seenFallbackToolMsg.recommendedFallbackTools.includes('render_text_creative_video'));
    assert.equal(res.mediaArtifact?.images?.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('NZ-04: stage3d:exportPackage 在有/无 FFmpeg 环境下均稳妥写出首尾帧与相机 JSON，绝不抛错卡死', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-nz04-'));
  try {
    const handlers = new Map();
    const fakeIpcMain = {
      handle: (ch, fn) => handlers.set(ch, fn),
    };
    let ffAvailable = false;
    const realFf = ffmpegFinder.detectFfmpeg();

    registerInfiniteIpc({
      ipcMain: fakeIpcMain,
      dialog: {},
      path,
      fs,
      infiniteBoardRepo,
      infiniteRunner,
      allowMediaRoot: () => {},
      allowMediaPathsFromObject: () => {},
      getMainWindow: () => null,
      getInfiniteBoardsDir: () => tmpDir,
      getFfmpegInfo: () => (ffAvailable ? realFf : { ok: false, ffmpegPath: '' }),
      getRuntimeProvider: () => ({}),
      renderHtmlToPng: null,
      captureAnimationFrames: null,
    });

    const exportHandler = handlers.get('stage3d:exportPackage');
    const sampleDataUrl = `data:image/png;base64,${infiniteRunner.createSolidPngBuffer(64, 36, 40, 90, 140).toString('base64')}`;

    // 1. 本机无 FFmpeg 时，不抛错，正常写出首尾帧和相机参数，mp4Path 为空串
    const noFfRes = await exportHandler({}, {
      name: 'shot01',
      startDataUrl: sampleDataUrl,
      endDataUrl: sampleDataUrl,
      frameDataUrls: [sampleDataUrl, sampleDataUrl],
      cameraSpec: { motionLabel: '缓慢前推', durationSec: 3 },
      fps: 10,
    });
    assert.equal(noFfRes.ok, true);
    assert.equal(fs.existsSync(noFfRes.startPngPath), true);
    assert.equal(fs.existsSync(noFfRes.endPngPath), true);
    assert.equal(fs.existsSync(noFfRes.cameraJsonPath), true);
    assert.equal(noFfRes.mp4Path, '');

    // 2. 本机有 FFmpeg 时（含中间夹杂空帧的鲁棒性），连续编号并合成真实可播 MP4
    if (realFf.ok) {
      ffAvailable = true;
      const withFfRes = await exportHandler({}, {
        name: 'shot02',
        startDataUrl: sampleDataUrl,
        endDataUrl: sampleDataUrl,
        frameDataUrls: [sampleDataUrl, '', sampleDataUrl, sampleDataUrl],
        cameraSpec: { motionLabel: '缓慢前推', durationSec: 2 },
        fps: 6,
      });
      assert.equal(withFfRes.ok, true);
      assert.equal(fs.existsSync(withFfRes.mp4Path), true);
      assert.ok(fs.statSync(withFfRes.mp4Path).size > 256);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
