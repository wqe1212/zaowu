'use strict';
/**
 * 切片卡 4 专项回归与验收单元测试（S4-01 ~ S4-10）：
 * 覆盖无限画布渲染与报错显式性、跨服务商直调、媒体能力画像、百炼/OpenAI/方舟三大协议、
 * AI IDE 错误分级与切模续跑、Agent 无限画布 & 参考图工具链及提示词护栏。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const htmlRenderer = require('../electron/services/html-renderer.cjs');
const infiniteRunner = require('../electron/services/infinite-runner.cjs');
const infiniteIpc = require('../electron/ipc/infinite.cjs');
const configStore = require('../electron/services/config-store.cjs');
const mediaCapabilities = require('../shared/media-capabilities.cjs');
const mediaGen = require('../electron/services/media-gen.cjs');
const directorUiHelpers = require('../shared/director-ui-helpers.cjs');
const agentTools = require('../electron/services/agent-tools.cjs');
const { createM2CommandHandlers } = require('../electron/services/command-handlers.cjs');
const { createCommandBus } = require('../electron/services/command-bus.cjs');
const infiniteBoardRepo = require('../electron/services/infinite-board-repo.cjs');

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const TEST_CODEC = {
  isAvailable: () => true,
  encrypt: (plain) => Buffer.from(String(plain || ''), 'utf8').toString('base64'),
  decrypt: (cipher) => Buffer.from(String(cipher || ''), 'base64').toString('utf8'),
};

function makeTempDir(prefix = 'zaowu-s4-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakePngFile(filePath, extraBytes = 0) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const pad = extraBytes > 0 ? Buffer.alloc(extraBytes, 0x41) : Buffer.alloc(0);
  fs.writeFileSync(filePath, Buffer.concat([PNG_1X1, pad]));
  return filePath;
}

test('S4-01: renderHtmlToPngWithWindow 改走临时文件 loadFile 防乱码并自动清理，且 buildVariantHtml 不内联大图 base64', async () => {
  const dir = makeTempDir('zaowu-s4-01-');
  try {
    const bigPng = makeFakePngFile(path.join(dir, 'big ref image.png'), 220 * 1024);
    const outPng = path.join(dir, 'out', 'variant.png');
    const capturedHtmls = [];

    const drawRes = await infiniteRunner.runInfiniteImageDraw({
      boardId: 'board-s4-01',
      nodeId: 'node-img-1',
      prompt: '电影感客厅清晨光影',
      refImagePaths: [bigPng],
      count: 1,
      forceLocal: true,
      outDir: dir,
      renderHtmlToPng: async (html, targetPng) => {
        capturedHtmls.push(html);
        makeFakePngFile(targetPng);
        return targetPng;
      },
    });
    assert.equal(drawRes.variants.length, 1);
    assert.equal(capturedHtmls.length, 1);
    assert.ok(!capturedHtmls[0].includes('data:image/png;base64,'), '不应把大参考图转成超长 base64 内联到 HTML');
    assert.ok(capturedHtmls[0].includes('file:///'), '参考图应使用安全的 file:/// URL');
    assert.ok(capturedHtmls[0].length < 16384, `生成 HTML 体积过大: ${capturedHtmls[0].length}`);

    let loadedFile = '';
    let loadUrlCalled = false;
    let htmlAtLoadTime = '';
    let destroyed = false;

    class MockBrowserWindow {
      constructor(opts) {
        this.opts = opts;
        this._destroyed = false;
        this.webContents = {
          capturePage: async () => ({
            getSize: () => ({ width: opts.width, height: opts.height }),
            resize: () => ({ toPNG: () => PNG_1X1 }),
            toPNG: () => PNG_1X1,
          }),
        };
      }

      loadURL() {
        loadUrlCalled = true;
      }

      async loadFile(p) {
        loadedFile = p;
        htmlAtLoadTime = fs.readFileSync(p, 'utf8');
      }

      isDestroyed() {
        return this._destroyed;
      }

      destroy() {
        this._destroyed = true;
        destroyed = true;
      }
    }

    const sampleHtml = '<!DOCTYPE html><html><body style="width: 120px; height: 90px;"><h1>中文分镜测试</h1></body></html>';
    const renderedPath = await htmlRenderer.renderHtmlToPngWithWindow(sampleHtml, outPng, 640, 360, {
      BrowserWindow: MockBrowserWindow,
      tmpDir: dir,
      waitMs: 0,
    });

    assert.equal(renderedPath, outPng);
    assert.equal(loadUrlCalled, false, '严禁再走 data:text/html 的 loadURL 路径');
    assert.ok(loadedFile.endsWith('.html'), '应通过 loadFile 加载临时 .html 文件');
    assert.ok(htmlAtLoadTime.includes('width: 120px;'), 'HTML 样式不应被 URL 编码破坏');
    assert.ok(!htmlAtLoadTime.includes('%20%20width%3A'), '禁止出现未解码 CSS 片段');
    assert.equal(fs.existsSync(loadedFile), false, '渲染完成后应清理临时 .html 文件');
    assert.equal(destroyed, true, '渲染完成后应销毁离屏 BrowserWindow');
    const outBytes = fs.readFileSync(outPng);
    assert.deepEqual(outBytes.subarray(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('S4-02: 无限画布 useRemote=true 远端报错必显式抛错，绝不静默降级生成占位图', async () => {
  const dir = makeTempDir('zaowu-s4-02-');
  try {
    const errFetch = async () => ({
      ok: false,
      status: 402,
      statusText: 'Payment Required',
      text: async () => JSON.stringify({ error: { message: '账号余额不足，请充值后重试' } }),
      json: async () => ({ error: { message: '账号余额不足，请充值后重试' } }),
    });

    await assert.rejects(
      () => infiniteRunner.runInfiniteImageDraw({
        boardId: 'board-s4-02',
        nodeId: 'node-remote-fail',
        prompt: '赛博朋克雨夜霓虹街角',
        useRemote: true,
        forceLocal: false,
        outDir: dir,
        providerConfig: {
          imageBaseUrl: 'http://mock-gateway.local/v1',
          imageModel: 'mock-image-v1',
          imageApiKey: 'sk-test-402',
        },
        fetchImpl: errFetch,
      }),
      (err) => err instanceof Error && /402|余额|失败|异常/.test(err.message),
    );

    const assetsDir = path.join(dir, 'assets', 'board-s4-02');
    const producedFiles = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir).filter((f) => f.endsWith('.png')) : [];
    assert.equal(producedFiles.length, 0, '远端生图失败后绝不允许在磁盘吐出本地占位 PNG');

    const localRes = await infiniteRunner.runInfiniteImageDraw({
      boardId: 'board-s4-02',
      nodeId: 'node-local-preview',
      prompt: '赛博朋克雨夜霓虹街角',
      useRemote: true,
      forceLocal: true,
      count: 1,
      outDir: dir,
      providerConfig: {
        imageBaseUrl: 'http://mock-gateway.local/v1',
        imageModel: 'mock-image-v1',
      },
      renderHtmlToPng: async (_html, outPng) => makeFakePngFile(outPng),
    });
    assert.equal(localRes.variants.length, 1);
    assert.equal(localRes.variants[0].source, 'local_storyboard');
    assert.equal(localRes.variants[0]._placeholder, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('S4-03: 跨服务商单卡切换模型直调路由到目标服务商 baseUrl 与 Bearer Token', async () => {
  const dir = makeTempDir('zaowu-s4-03-');
  try {
    const configPath = path.join(dir, 'config.json');
    const cfg = configStore.loadRawConfig(configPath);
    cfg.activeProviderId = 'openai';
    cfg.providers.openai = {
      ...cfg.providers.openai,
      enabled: true,
      baseUrl: 'https://default-openai.local/v1',
      apiProtocol: 'openai_chat',
      encryptedKey: TEST_CODEC.encrypt('sk-default-openai'),
      cachedModels: [{ id: 'dall-e-3', category: 'image' }],
    };
    cfg.providers.dashscope = {
      ...cfg.providers.dashscope,
      enabled: true,
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      apiProtocol: 'openai_chat',
      encryptedKey: TEST_CODEC.encrypt('sk-ali-target-999'),
      cachedModels: [{ id: 'qwen-image-2.1-turbo', category: 'image' }],
    };
    cfg.slotBindings.image = { providerId: 'openai', modelId: 'dall-e-3' };
    configStore.writeRawConfig(configPath, cfg);

    const directResolved = configStore.resolveProviderForMediaNode(configPath, {
      kind: 'image',
      model: 'qwen-image-2.1-turbo',
      modelProviderId: 'dashscope',
      codec: TEST_CODEC,
      userDataDir: dir,
    });
    assert.equal(directResolved.providerId, 'dashscope');
    assert.equal(directResolved.baseUrl, 'https://dashscope.aliyuncs.com/compatible-mode/v1');
    assert.equal(directResolved.apiKey, 'sk-ali-target-999');
    assert.equal(directResolved.modelId, 'qwen-image-2.1-turbo');

    const nodeCfg = infiniteIpc.resolveProviderConfigForNode({
      getRuntimeProvider: () => ({
        baseUrl: 'https://default-openai.local/v1',
        imageBaseUrl: 'https://default-openai.local/v1',
        imageModel: 'dall-e-3',
        imageApiKey: 'sk-default-openai',
      }),
      resolveNodeProviderConfig: ({ kind, model, modelProviderId }) => {
        const rt = configStore.resolveProviderForMediaNode(configPath, {
          kind,
          model,
          modelProviderId,
          codec: TEST_CODEC,
          userDataDir: dir,
        });
        return {
          baseUrl: rt.baseUrl,
          imageBaseUrl: rt.baseUrl,
          apiKey: rt.apiKey,
          imageApiKey: rt.apiKey,
          imageModel: rt.modelId,
          providerId: rt.providerId,
          imageProviderId: rt.providerId,
        };
      },
    }, { kind: 'image', model: 'qwen-image-2.1-turbo', modelProviderId: 'dashscope' });

    assert.equal(nodeCfg.imageBaseUrl, 'https://dashscope.aliyuncs.com/compatible-mode/v1');
    assert.equal(nodeCfg.imageApiKey, 'sk-ali-target-999');

    const seenRequests = [];
    const mockFetch = async (url, init = {}) => {
      seenRequests.push({ url, headers: init.headers || {}, body: init.body });
      if (String(url).includes('multimodal-generation')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            output: {
              choices: [{
                message: {
                  content: [{ image: 'https://mock-cdn.local/result.png' }],
                },
              }],
            },
          }),
          text: async () => '',
        };
      }
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => PNG_1X1.buffer.slice(PNG_1X1.byteOffset, PNG_1X1.byteOffset + PNG_1X1.byteLength),
      };
    };

    const drawOut = await infiniteRunner.runInfiniteImageDraw({
      boardId: 'board-s4-03',
      nodeId: 'node-ali',
      prompt: '山水国画质感海报',
      count: 1,
      useRemote: true,
      outDir: dir,
      providerConfig: nodeCfg,
      fetchImpl: mockFetch,
    });

    assert.equal(drawOut.variants.length, 1);
    const apiReq = seenRequests.find((r) => String(r.url).includes('dashscope.aliyuncs.com'));
    assert.ok(apiReq, '实际请求必须发往目标服务商 dashscope');
    assert.equal(apiReq.headers.Authorization, 'Bearer sk-ali-target-999');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('S4-04: shared/media-capabilities.cjs 模型能力画像与像素映射精度校验', () => {
  const qwen = mediaCapabilities.resolveImageModelCapabilities('qwen-image-2.1-turbo');
  assert.ok(qwen.modes.includes('image_edit'));
  assert.ok(qwen.modes.includes('i2i_ref'));
  assert.equal(qwen.forbidNegativePrompt, true);
  assert.ok(qwen.maxRefImages >= 6);
  assert.ok(qwen.aspectRatios.includes('3:4'));
  assert.ok(qwen.aspectRatios.includes('match_input'));

  const gptImg = mediaCapabilities.resolveImageModelCapabilities('gpt-image-1');
  assert.ok(gptImg.modes.includes('image_edit'));
  assert.equal(gptImg.protocolFamily, 'openai_images');

  const seedream = mediaCapabilities.resolveImageModelCapabilities('doubao-seedream-4.0');
  assert.ok(seedream.resolutions.includes('4K'));

  const flux = mediaCapabilities.resolveImageModelCapabilities('flux-kontext-pro');
  assert.ok(flux.modes.includes('image_edit'));

  const dalle3 = mediaCapabilities.resolveImageModelCapabilities('dall-e-3');
  assert.deepEqual(dalle3.modes, ['t2i']);
  assert.equal(dalle3.maxRefImages, 0);

  const generic = mediaCapabilities.resolveImageModelCapabilities('my-custom-sdxl-v9');
  assert.ok(generic.modes.includes('t2i'));
  assert.ok(generic.modes.includes('i2i_ref'));

  const seedance = mediaCapabilities.resolveVideoModelCapabilities('doubao-seedance-1-0-pro-250528');
  assert.ok(seedance.modes.includes('i2v_first_last'));
  assert.ok(seedance.modes.includes('ref2v'));
  assert.equal(seedance.supportsAudio, true);
  assert.ok(seedance.durations.includes('auto'));

  const kling = mediaCapabilities.resolveVideoModelCapabilities('kling-v2-master');
  assert.ok(kling.modes.includes('i2v_first_last'));
  assert.equal(kling.supportsAudio, false);

  const veo3 = mediaCapabilities.resolveVideoModelCapabilities('veo-3.0-generate');
  assert.equal(veo3.supportsAudio, true);
  assert.ok(veo3.durations.includes(8));

  const wan = mediaCapabilities.resolveVideoModelCapabilities('wan2.1-kf2v-plus');
  assert.ok(wan.modes.includes('i2v_first_last'));

  const dims = mediaCapabilities.resolvePixelDimensions({
    aspectRatio: '3:4',
    resolution: '2K',
    delimiter: '*',
  });
  assert.equal(dims.width, 1536);
  assert.equal(dims.height, 2048);
  assert.equal(dims.size, '1536*2048');

  const matched = mediaCapabilities.resolvePixelDimensions({
    aspectRatio: 'match_input',
    resolution: '2K',
    delimiter: 'x',
    inputDimensions: { width: 900, height: 1600 },
  });
  assert.equal(matched.aspectRatio, '9:16');
  assert.ok(matched.height > matched.width);
});

test('S4-05: 百炼 qwen-image-2.1-turbo 自动派生多模态端点并发送多图与 W*H 尺寸且禁传 negative_prompt', async () => {
  const dir = makeTempDir('zaowu-s4-05-');
  try {
    const ref1 = makeFakePngFile(path.join(dir, 'ref1.png'));
    const ref2 = makeFakePngFile(path.join(dir, 'ref2.png'));
    const outPng = path.join(dir, 'out.png');
    let capturedCall = null;

    const mockFetch = async (url, init = {}) => {
      if (String(url).includes('multimodal-generation')) {
        capturedCall = {
          url: String(url),
          body: JSON.parse(init.body),
        };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            output: {
              choices: [{
                message: { content: [{ image: 'https://mock-oss.local/qwen-out.png' }] },
              }],
            },
          }),
          text: async () => '',
        };
      }
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => PNG_1X1.buffer.slice(PNG_1X1.byteOffset, PNG_1X1.byteOffset + PNG_1X1.byteLength),
      };
    };

    const res = await mediaGen.callImageGeneration({
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      apiKey: 'sk-dashscope-test',
      model: 'qwen-image-2.1-turbo',
      mode: 'image_edit',
      prompt: '把人物背景更换为纯正蓝底证件照并整理衣领',
      negativePrompt: '模糊、畸形、水印',
      refImagePaths: [ref1, ref2],
      aspectRatio: '3:4',
      resolution: '2K',
      outPngPath: outPng,
      fetchImpl: mockFetch,
    });

    assert.equal(res.ok, true);
    assert.equal(res.filePath, outPng);
    assert.equal(res.size, '1536*2048');
    assert.equal(res.refImageUsed, true);
    assert.equal(res.refImageCount, 2);
    assert.ok(capturedCall, '必须触发 DashScope 请求');
    assert.equal(
      capturedCall.url,
      'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
    );
    const contents = capturedCall.body?.input?.messages?.[0]?.content || [];
    const imgs = contents.filter((c) => typeof c.image === 'string');
    const texts = contents.filter((c) => typeof c.text === 'string');
    assert.equal(imgs.length, 2, '多参考图必须全部放入 messages.content');
    assert.equal(texts.length, 1);
    assert.equal(capturedCall.body?.parameters?.size, '1536*2048');
    assert.equal(capturedCall.body?.parameters?.negative_prompt, undefined, 'qwen-image 禁止下发 negative_prompt');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('S4-06: OpenAI 兼容渠道显式选图片编辑但不支持时抛出 REF_IMAGE_UNSUPPORTED 且绝不静默降级文生图', async () => {
  const dir = makeTempDir('zaowu-s4-06-');
  try {
    const ref1 = makeFakePngFile(path.join(dir, 'portrait.png'));
    const requestedUrls = [];
    const mockFetch = async (url) => {
      requestedUrls.push(String(url));
      return {
        ok: false,
        status: 404,
        statusText: 'Not Found',
        text: async () => JSON.stringify({ error: { message: 'Image edits endpoint is not supported on this model' } }),
      };
    };

    await assert.rejects(
      () => mediaGen.callImageGeneration({
        baseUrl: 'https://openai-proxy.local/v1',
        apiKey: 'sk-proxy',
        model: 'custom-image-model',
        mode: 'image_edit',
        prompt: '换蓝底证件照',
        refImagePaths: [ref1],
        outPngPath: path.join(dir, 'out.png'),
        fetchImpl: mockFetch,
      }),
      (err) => err.code === 'REF_IMAGE_UNSUPPORTED' && err.refImageUnsupported === true,
    );

    assert.equal(requestedUrls.length, 1, '不支持参考图编辑时不得静默再次请求 /images/generations');
    assert.ok(requestedUrls[0].endsWith('/images/edits'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('S4-07: 方舟 Ark Seedance 首尾帧 + 自动时长 -1 + 1080p + 原生伴音协议完整透传并产出 MP4', async () => {
  const dir = makeTempDir('zaowu-s4-07-');
  try {
    const firstFrame = makeFakePngFile(path.join(dir, 'first.png'));
    const lastFrame = makeFakePngFile(path.join(dir, 'last.png'));
    const outMp4 = path.join(dir, 'seedance.mp4');
    let submittedPayload = null;
    let pollCount = 0;

    const fakeMp4 = Buffer.concat([Buffer.from('000000186674797069736f6d', 'hex'), Buffer.alloc(4096, 0x00)]);

    const mockFetch = async (url, init = {}) => {
      const u = String(url);
      if (u.endsWith('/contents/generations/tasks') && init.method === 'POST') {
        submittedPayload = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ id: 'ark_task_123' }),
          json: async () => ({ id: 'ark_task_123' }),
        };
      }
      if (u.endsWith('/contents/generations/tasks/ark_task_123')) {
        pollCount += 1;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            id: 'ark_task_123',
            status: 'succeeded',
            content: { video_url: 'https://ark-cdn.local/out.mp4' },
          }),
          json: async () => ({
            id: 'ark_task_123',
            status: 'succeeded',
            content: { video_url: 'https://ark-cdn.local/out.mp4' },
          }),
        };
      }
      if (u === 'https://ark-cdn.local/out.mp4') {
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => fakeMp4.buffer.slice(fakeMp4.byteOffset, fakeMp4.byteOffset + fakeMp4.byteLength),
        };
      }
      throw new Error(`Unexpected URL: ${u}`);
    };

    const res = await mediaGen.callVideoGeneration({
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
      apiKey: 'ark-key-888',
      model: 'doubao-seedance-1-0-pro-250528',
      prompt: '镜头从清晨窗台平稳推移到微笑挥手尾帧',
      videoMode: 'i2v_first_last',
      firstFramePath: firstFrame,
      lastFramePath: lastFrame,
      durationSec: -1,
      resolution: '1080p',
      generateAudio: true,
      aspectRatio: '16:9',
      outMp4Path: outMp4,
      fetchImpl: mockFetch,
    });

    assert.equal(res.videoPath, outMp4);
    assert.ok(fs.existsSync(outMp4));
    assert.ok(pollCount >= 1);
    assert.ok(submittedPayload);
    assert.equal(submittedPayload.model, 'doubao-seedance-1-0-pro-250528');
    assert.equal(submittedPayload.duration, -1);
    assert.equal(submittedPayload.resolution, '1080p');
    assert.equal(submittedPayload.ratio, '16:9');
    assert.equal(submittedPayload.generate_audio, true);
    const items = submittedPayload.content || [];
    assert.ok(items.some((it) => it.type === 'text' && String(it.text).includes('窗台')));
    assert.ok(items.some((it) => it.type === 'image_url' && it.role === 'first_frame'));
    assert.ok(items.some((it) => it.type === 'image_url' && it.role === 'last_frame'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('S4-08: AI IDE 错误三段式分级、一键切模型续跑与假画布同步提示消除', async () => {
  const freeErr = directorUiHelpers.classifyDirectorError('429 Free Usage Limit Exceeded on opencode-free');
  assert.equal(freeErr.category, 'free_limit');
  assert.equal(freeErr.code, 'FREE_LIMIT');
  assert.ok(freeErr.title.includes('免费额度'));
  assert.ok(freeErr.reason.includes('provider.free-limit'));
  assert.ok(Array.isArray(freeErr.solutionSteps) && freeErr.solutionSteps.length >= 2);

  const rateErr = directorUiHelpers.classifyDirectorError('HTTP 429 too many requests, rate limit reached');
  assert.equal(rateErr.category, 'rate_limit');
  assert.ok(rateErr.reason.length > 0 && rateErr.solutionSteps.length >= 2);

  const creditErr = directorUiHelpers.classifyDirectorError('HTTP 402 insufficient balance');
  assert.equal(creditErr.category, 'balance');

  const authErr = directorUiHelpers.classifyDirectorError('HTTP 401 unauthorized invalid api key');
  assert.equal(authErr.category, 'auth');

  const netErr = directorUiHelpers.classifyDirectorError('fetch failed: ETIMEDOUT connecting gateway');
  assert.equal(netErr.category, 'network');

  const callOrder = [];
  const retryRes = await directorUiHelpers.switchBackupAndRetryTurn({
    modelItem: { id: 'deepseek-chat', providerId: 'deepseek', label: 'DeepSeek' },
    failedPrompt: '帮我把人物证件照换成标准蓝底并放进无限画布',
    getThoughtInfo: () => ({ supported: true, options: [{ value: 'medium' }], currentValue: 'medium' }),
    selectLlmModelAndThought: async (pid, mid, thought) => {
      callOrder.push({ step: 'select', pid, mid, thought });
    },
    onShowToast: (msg, type) => {
      callOrder.push({ step: 'toast', msg, type });
    },
    submitMessage: async (prompt, flag) => {
      callOrder.push({ step: 'submit', prompt, flag });
    },
  });
  assert.equal(retryRes.switched, true);
  assert.equal(retryRes.autoRetried, true);
  assert.equal(retryRes.modelId, 'deepseek-chat');
  assert.equal(callOrder[0].step, 'select');
  assert.equal(callOrder[1].step, 'toast');
  assert.equal(callOrder[2].step, 'submit');
  assert.equal(callOrder[2].prompt, '帮我把人物证件照换成标准蓝底并放进无限画布');
  assert.equal(callOrder[2].flag, false);

  assert.equal(directorUiHelpers.shouldShowInfiniteSyncHint({
    role: 'assistant',
    isError: true,
    toolSteps: [{ tool: 'infinite_add_node', status: 'done' }],
  }), false);
  assert.equal(directorUiHelpers.shouldShowInfiniteSyncHint({
    role: 'assistant',
    isError: false,
    toolSteps: [{ tool: 'infinite_list_boards_and_nodes', status: 'done' }],
  }), false);
  assert.equal(directorUiHelpers.shouldShowInfiniteSyncHint({
    role: 'assistant',
    isError: false,
    toolSteps: [{ tool: 'infinite_add_node', status: 'error' }],
  }), false);
  assert.equal(directorUiHelpers.shouldShowInfiniteSyncHint({
    role: 'assistant',
    isError: false,
    toolSteps: [{ tool: 'infinite_generate_node', status: 'done' }],
  }), true);
});

test('S4-09: Agent generate_media 透传参考图与规格参数，且缺模型带参考图时禁止建议抠图脚本', async () => {
  const dir = makeTempDir('zaowu-s4-09-');
  try {
    const refImg = makeFakePngFile(path.join(dir, 'input-id.png'));
    let seenBody = null;
    const mockFetch = async (url, init = {}) => {
      if (String(url).includes('multimodal-generation')) {
        seenBody = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            output: { choices: [{ message: { content: [{ image: 'https://mock-cdn.local/id-blue.png' }] } }] },
          }),
          text: async () => '',
        };
      }
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => PNG_1X1.buffer.slice(PNG_1X1.byteOffset, PNG_1X1.byteOffset + PNG_1X1.byteLength),
      };
    };

    const exec = agentTools.createAgentToolExecutor({
      getProviderConfig: () => ({
        imageBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        imageModel: 'qwen-image-2.1-turbo',
        imageApiKey: 'sk-dash-agent',
      }),
    });

    const out = await exec.runSingleTool({
      toolName: 'generate_media',
      args: {
        kind: 'image',
        mode: 'image_edit',
        aspectRatio: '3:4',
        resolution: '2K',
        refImagePaths: [refImg],
        prompt: '更换为标准证件照蓝色背景并保持人脸完全一致',
        fileName: 'id_blue.png',
      },
      outDir: dir,
      providerConfig: {
        imageBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        imageModel: 'qwen-image-2.1-turbo',
        imageApiKey: 'sk-dash-agent',
      },
      fetchImpl: mockFetch,
    });

    assert.equal(out.data.ok, true);
    assert.equal(out.data.mode, 'image_edit');
    assert.equal(out.data.refCount, 1);
    assert.ok(fs.existsSync(out.mediaArtifact.pngPath));
    assert.equal(seenBody?.parameters?.size, '1536*2048');

    const unconfiguredExec = agentTools.createAgentToolExecutor({
      getProviderConfig: () => ({ imageBaseUrl: '', imageModel: '' }),
    });
    const uncfgOut = await unconfiguredExec.runSingleTool({
      toolName: 'generate_media',
      args: {
        kind: 'image',
        mode: 'image_edit',
        refImagePaths: [refImg],
        prompt: '帮我做证件照换背景',
      },
      outDir: dir,
      providerConfig: {},
    });
    assert.equal(uncfgOut.data.slotUnconfigured, true);
    assert.equal(uncfgOut.data.requiresRefImageSupport, true);
    assert.deepEqual(uncfgOut.data.recommendedFallbackTools, []);
    assert.ok(uncfgOut.data.message.includes('严禁'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('S4-10: Agent infinite_add_node + connect_nodes + generate_node 端到端闭环及防抠图系统提示词护栏', async () => {
  const dir = makeTempDir('zaowu-s4-10-');
  try {
    const boardsDir = path.join(dir, 'boards');
    const projectsDir = path.join(dir, 'projects');
    const sessionsDir = path.join(dir, 'sessions');
    const workflowsDir = path.join(dir, 'workflows');
    fs.mkdirSync(boardsDir, { recursive: true });
    const refPortrait = makeFakePngFile(path.join(dir, 'portrait-src.png'));

    const capturedFetchHeaders = [];
    const mockFetch = async (url, init = {}) => {
      capturedFetchHeaders.push({ url: String(url), auth: init.headers?.Authorization || '' });
      if (String(url).includes('multimodal-generation')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            output: { choices: [{ message: { content: [{ image: 'https://mock-cdn.local/canvas-gen.png' }] } }] },
          }),
          text: async () => '',
        };
      }
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => PNG_1X1.buffer.slice(PNG_1X1.byteOffset, PNG_1X1.byteOffset + PNG_1X1.byteLength),
      };
    };

    const handlers = createM2CommandHandlers({
      getProjectsDir: () => projectsDir,
      getSessionsDir: () => sessionsDir,
      getInfiniteBoardsDir: () => boardsDir,
      getUserWorkflowsDir: () => workflowsDir,
      getConfigPath: () => path.join(dir, 'config.json'),
      getRuntimeProvider: () => ({
        imageBaseUrl: 'https://default-openai.local/v1',
        imageModel: 'dall-e-3',
        imageApiKey: 'sk-main',
      }),
      resolveNodeProviderConfig: ({ modelProviderId }) => {
        if (modelProviderId === 'p_ali') {
          return {
            baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            imageBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            imageModel: 'qwen-image-2.1-turbo',
            imageApiKey: 'sk-ali-node-route',
            imageProviderId: 'p_ali',
          };
        }
        return {};
      },
      infiniteBoardRepo,
      infiniteRunner,
    });

    const realBus = createCommandBus({
      handlers: {
        ...handlers,
        'infinite.generateNode': (payload, ctx) => handlers['infinite.generateNode']({ ...payload, fetchImpl: mockFetch }, ctx),
      },
      onCommandExecuted: () => {},
    });
    const commandBus = realBus;

    const exec = agentTools.createAgentToolExecutor({
      commandBus,
      getProviderConfig: () => ({}),
    });

    const addRefRes = await exec.runSingleTool({
      toolName: 'infinite_add_node',
      args: {
        boardId: 's4-board',
        node: {
          id: 'src_ref_1',
          type: 'image',
          data: { title: '证件照原图', imagePath: refPortrait },
        },
      },
      outDir: dir,
      providerConfig: {},
    });
    assert.equal(addRefRes.data.node.id, 'src_ref_1');

    const addTargetRes = await exec.runSingleTool({
      toolName: 'infinite_add_node',
      args: {
        boardId: 's4-board',
        node: {
          id: 'gen_id_1',
          type: 'image',
          data: { title: '蓝底证件照成片', prompt: '换蓝底背景', ratio: '3:4' },
        },
      },
      outDir: dir,
      providerConfig: {},
    });
    assert.equal(addTargetRes.data.node.id, 'gen_id_1');

    await exec.runSingleTool({
      toolName: 'infinite_connect_nodes',
      args: {
        boardId: 's4-board',
        sourceNodeId: 'src_ref_1',
        targetNodeId: 'gen_id_1',
        label: '原图输入',
      },
      outDir: dir,
      providerConfig: {},
    });

    const genRes = await exec.runSingleTool({
      toolName: 'infinite_generate_node',
      args: {
        boardId: 's4-board',
        nodeId: 'gen_id_1',
        mode: 'image',
        generationMode: 'image_edit',
        ratio: '3:4',
        resolution: '2K',
        model: 'qwen-image-2.1-turbo',
        modelProviderId: 'p_ali',
        prompt: '更换蓝底证件照',
      },
      outDir: dir,
      providerConfig: {},
    });

    assert.ok(genRes.data.variants.length >= 1);
    assert.ok(fs.existsSync(genRes.data.variants[0].path));
    const apiCall = capturedFetchHeaders.find((c) => c.url.includes('dashscope.aliyuncs.com'));
    assert.ok(apiCall, '应经由 resolveNodeProviderConfig 精准路由到目标百炼渠道');
    assert.equal(apiCall.auth, 'Bearer sk-ali-node-route');

    const persistedBoard = infiniteBoardRepo.loadBoard(boardsDir, 's4-board');
    const persistedTarget = persistedBoard.nodes.find((n) => n.id === 'gen_id_1');
    assert.equal(persistedTarget.data.status, 'done');
    assert.equal(persistedTarget.data.mode, 'image_edit');
    assert.equal(persistedTarget.data.resolution, '2K');
    assert.equal(persistedTarget.data.modelProviderId, 'p_ali');

    const addNodeSchema = agentTools.AGENT_TOOLS_SCHEMA.find((t) => t.name === 'infinite_add_node');
    assert.deepEqual(
      addNodeSchema.parameters.properties.node.properties.type.enum,
      ['image', 'video', 'text', 'audio', 'character', 'stage3d', 'compose', 'note'],
    );

    const orchSrc = fs.readFileSync(
      path.join(__dirname, '..', 'electron', 'services', 'agent-orchestrator.cjs'),
      'utf8',
    );
    const toolsSrc = fs.readFileSync(
      path.join(__dirname, '..', 'electron', 'services', 'agent-tools.cjs'),
      'utf8',
    );
    assert.ok(orchSrc.includes('不通过脚本绕道撞同一报错接口') && toolsSrc.includes('infinite_generate_node'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
