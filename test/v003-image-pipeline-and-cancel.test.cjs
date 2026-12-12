'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mediaGen = require('../electron/services/media-gen.cjs');
const agentTools = require('../electron/services/agent-tools.cjs');
const { classifyAgentError } = require('../electron/services/agent-orchestrator.cjs');

const ROOT = path.resolve(__dirname, '..');
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function makeLargePng(filePath, extraBytes = 1100 * 1024) {
  const head = Buffer.from(PNG_B64, 'base64');
  fs.writeFileSync(filePath, Buffer.concat([head, Buffer.alloc(extraBytes, 7)]));
}

function makeFakeNativeImage() {
  const resized = {
    toJPEG: () => Buffer.alloc(500 * 1024, 0xff),
    toPNG: () => Buffer.alloc(500 * 1024, 0xff),
  };
  return {
    createFromPath: () => ({
      isEmpty: () => false,
      getSize: () => ({ width: 2048, height: 2048 }),
      toBitmap: () => Buffer.alloc(2048 * 2048 * 4, 255),
      toJPEG: () => Buffer.alloc(500 * 1024, 0xff),
      toPNG: () => Buffer.alloc(500 * 1024, 0xff),
      resize: () => resized,
    }),
  };
}

test('PIPE-01: 参考图 >900KB 或长边 >1536 时用 nativeImage 等比压缩到 ≤1536/≤600KB JPEG', () => {
  const tmp = makeTempDir('zaowu-pipe-compress-');
  try {
    const src = path.join(tmp, 'big.png');
    makeLargePng(src);
    mediaGen.setNativeImageAdapter(() => makeFakeNativeImage());
    const out = mediaGen.prepareImageForUpload(src, { mode: 'i2i_ref' });
    assert.equal(out.compressed, true);
    assert.equal(out.mime, 'image/jpeg');
    assert.ok(out.compressedBytes <= 600 * 1024);
    assert.ok(out.compressedBytes < out.originalBytes);
    assert.ok(out.width <= 1536 && out.height <= 1536);
    assert.ok(out.dataUrl.startsWith('data:image/jpeg;base64,'));

    mediaGen.setNativeImageAdapter(null);
    const fallback = mediaGen.prepareImageForUpload(src, { mode: 'i2i_ref' });
    assert.equal(fallback.compressed, false);
    assert.equal(fallback.mime, 'image/png');
    assert.equal(fallback.buffer.length, fs.statSync(src).size);
  } finally {
    mediaGen.setNativeImageAdapter(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('PIPE-02: OpenAI 兼容生图默认 response_format=url，400 自动移除；同源下载透传鉴权、跨域 CDN 不透传', async () => {
  const tmp = makeTempDir('zaowu-pipe-format-');
  try {
    const bodies = [];
    const downloadAuth = [];
    const fetchImpl = async (url, init = {}) => {
      if (String(url).includes('/images/generations')) {
        bodies.push(JSON.parse(init.body || '{}'));
        if (bodies.length === 1) {
          return jsonResponse({ error: { message: 'response_format not supported' } }, 400);
        }
        return jsonResponse({ data: [{ url: '/v1/files/same.png' }] });
      }
      if (String(url).includes('/v1/files/same.png')) {
        downloadAuth.push(init.headers?.Authorization || '');
        return new Response(Buffer.from(PNG_B64, 'base64'), { status: 200, headers: { 'Content-Type': 'image/png' } });
      }
      if (String(url).includes('cdn.example.test')) {
        downloadAuth.push(init.headers?.Authorization || '');
        return new Response(Buffer.from(PNG_B64, 'base64'), { status: 200, headers: { 'Content-Type': 'image/png' } });
      }
      throw new Error(`unexpected url ${url}`);
    };

    const res = await mediaGen.callImageGeneration({
      baseUrl: 'https://img.example.test/v1',
      apiKey: 'sk-test-key',
      model: 'generic-image',
      prompt: 'response format url',
      outPngPath: path.join(tmp, 'out.png'),
      returnMeta: true,
      fetchImpl,
    });
    assert.equal(res.ok, true);
    assert.equal(bodies[0].response_format, 'url');
    assert.equal('response_format' in bodies[1], false);
    assert.equal(downloadAuth[0], 'Bearer sk-test-key', '同源下载必须透传 Authorization');
    assert.equal(fs.existsSync(res.filePath), true);

    const crossBodies = [];
    const crossAuth = [];
    const crossFetch = async (url, init = {}) => {
      if (String(url).includes('/images/generations')) {
        crossBodies.push(JSON.parse(init.body || '{}'));
        return jsonResponse({ data: [{ url: 'https://cdn.example.test/generated.png' }] });
      }
      if (String(url).includes('cdn.example.test')) {
        crossAuth.push(init.headers?.Authorization || '');
        return new Response(Buffer.from(PNG_B64, 'base64'), { status: 200, headers: { 'Content-Type': 'image/png' } });
      }
      throw new Error(`unexpected url ${url}`);
    };
    const cross = await mediaGen.callImageGeneration({
      baseUrl: 'https://img.example.test/v1',
      apiKey: 'sk-test-key',
      model: 'generic-image',
      prompt: 'cross origin download',
      outPngPath: path.join(tmp, 'cross.png'),
      returnMeta: true,
      fetchImpl: crossFetch,
    });
    assert.equal(cross.ok, true);
    assert.equal(crossAuth[0], '', '第三方 CDN 绝不可收到 Authorization');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('PIPE-03: /images/edits 404 自动回退 generations JSON image_url，不静默降级无图；显式 image_edit 仍抛 REF_IMAGE_UNSUPPORTED', async () => {
  const tmp = makeTempDir('zaowu-pipe-jsonref-');
  try {
    const ref = path.join(tmp, 'ref.png');
    fs.writeFileSync(ref, Buffer.from(PNG_B64, 'base64'));
    const requests = [];
    const fetchImpl = async (url, init = {}) => {
      requests.push({ url: String(url), body: init.body });
      if (String(url).endsWith('/images/edits')) return jsonResponse({ error: { message: 'multipart edits unsupported' } }, 404);
      if (String(url).endsWith('/images/generations')) {
        const body = JSON.parse(init.body || '{}');
        assert.ok(String(body.image_url || '').startsWith('data:image/'), '回退必须携带 image_url 参考图');
        return jsonResponse({ data: [{ b64_json: PNG_B64 }] });
      }
      throw new Error(`unexpected url ${url}`);
    };

    const res = await mediaGen.callImageGeneration({
      baseUrl: 'https://img.example.test/v1',
      apiKey: 'sk-test-key',
      model: 'generic-image',
      mode: 'i2i_ref',
      prompt: '参考图回退',
      refImagePaths: [ref],
      outPngPath: path.join(tmp, 'json-ref.png'),
      returnMeta: true,
      fetchImpl,
    });
    assert.equal(res.ok, true);
    assert.equal(res.refImageUsed, true);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].url.endsWith('/images/edits'), true);
    assert.equal(requests[1].url.endsWith('/images/generations'), true);

    const explicitRequests = [];
    const explicitFetch = async (url) => {
      explicitRequests.push(String(url));
      return jsonResponse({ error: { message: 'edits unsupported on this model' } }, 404);
    };
    await assert.rejects(
      () => mediaGen.callImageGeneration({
        baseUrl: 'https://img.example.test/v1',
        apiKey: 'sk-test-key',
        model: 'generic-image',
        mode: 'image_edit',
        prompt: '显式图片编辑',
        refImagePaths: [ref],
        outPngPath: path.join(tmp, 'explicit.png'),
        returnMeta: true,
        fetchImpl: explicitFetch,
      }),
      (err) => err.code === 'REF_IMAGE_UNSUPPORTED' && err.refImageUnsupported === true,
    );
    assert.equal(explicitRequests.length, 1, '显式 image_edit 保持 S4-06 契约，不自动改走 generations');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('PIPE-04: TLS/建连前瞬态错误可重试且不出卖扣费超时；edits 网络重试耗尽抛真实网络错误', async () => {
  assert.equal(mediaGen.isTransientNetworkError({ cause: { code: 'ERR_SSL_TLSV1_UNRECOGNIZED_NAME' }, message: 'fetch failed' }), true);
  assert.equal(mediaGen.isTransientNetworkError({ cause: { code: 'ERR_TLS_HANDSHAKE_TIMEOUT' }, message: 'fetch failed' }), true);
  assert.equal(mediaGen.isTransientNetworkError({ cause: { code: 'EPROTO' }, message: 'fetch failed' }), true);
  assert.equal(mediaGen.isTransientNetworkError(Object.assign(new Error('headers timeout'), { code: 'UND_ERR_HEADERS_TIMEOUT' })), false);
  assert.equal(mediaGen.isTransientNetworkError(Object.assign(new Error('body timeout'), { code: 'UND_ERR_BODY_TIMEOUT' })), false);
  assert.match(mediaGen.formatNetworkErrorDetail({ cause: { code: 'ERR_SSL_TLSV1_UNRECOGNIZED_NAME' }, message: 'fetch failed' }), /TLS/);

  const tmp = makeTempDir('zaowu-pipe-net-');
  try {
    const ref = path.join(tmp, 'ref.png');
    fs.writeFileSync(ref, Buffer.from(PNG_B64, 'base64'));
    const err = Object.assign(new Error('fetch failed'), { cause: { code: 'ERR_SSL_TLSV1_UNRECOGNIZED_NAME' } });
    let thrown = null;
    try {
      await mediaGen.callImageGeneration({
        baseUrl: 'https://img.example.test/v1',
        apiKey: 'sk-test-key',
        model: 'generic-image',
        mode: 'i2i_ref',
        prompt: 'TLS 失败',
        refImagePaths: [ref],
        outPngPath: path.join(tmp, 'tls.png'),
        maxTransientRetries: 1,
        retryDelaysMs: [1],
        fetchImpl: async () => { throw err; },
      });
    } catch (e) {
      thrown = e;
    }
    assert.ok(thrown);
    assert.notEqual(thrown.code, 'REF_IMAGE_UNSUPPORTED');
    assert.match(thrown.message, /参考图生图接口请求失败|TLS/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('PIPE-05: 取消错误跨 IPC 不再分类为 LLM_ERROR，单节点取消返回结构化 cancelled 不炸穿整轮', async () => {
  const classified = classifyAgentError(new Error('Error invoking remote method: AbortError: 用户已取消该画布节点的生成任务。'));
  assert.equal(classified.errorCode, 'USER_CANCELLED');
  assert.equal(classified.errorCategory, 'cancelled');
  assert.deepEqual(classified.suggestedActions, []);
  assert.equal(/LLM_ERROR/.test(classified.errorCode), false);

  const exec = agentTools.createAgentToolExecutor({
    commandBus: {
      dispatch: async () => {
        throw new Error('Error invoking remote method \'infinite:runNode\': AbortError: 用户已取消该画布节点的生成任务。');
      },
    },
    getProviderConfig: () => ({}),
  });
  const tmp = makeTempDir('zaowu-pipe-cancel-');
  try {
    const res = await exec.runSingleTool({
      toolName: 'infinite_generate_node',
      args: { boardId: 'b1', nodeId: 'n1', mode: 'image' },
      outDir: tmp,
      providerConfig: {},
    });
    assert.equal(res.data.ok, false);
    assert.equal(res.data.cancelled, true);
    assert.match(res.summary, /用户已手动取消/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('PIPE-06: 参考图 UI 去假下拉框/去模式盲选，视频时长覆盖 7/15s，node-runner 自动模式', () => {
  const toolbar = fs.readFileSync(path.join(ROOT, 'src/components/infinite/PromptToolbar.jsx'), 'utf8');
  assert.equal(toolbar.includes('REF_IMAGE_ROLE_OPTIONS'), false);
  assert.equal(toolbar.includes('refRoles'), false);
  assert.equal(toolbar.includes('aria-label="功能模式"'), false);
  assert.equal(toolbar.includes("t('toolbar.imageN'"), true);
  assert.equal(toolbar.includes("t('toolbar.autoRefCount'"), true);

  const caps = fs.readFileSync(path.join(ROOT, 'shared/media-capabilities.cjs'), 'utf8');
  assert.equal(caps.includes('REF_IMAGE_ROLE_OPTIONS'), false);
  assert.equal(caps.includes("VIDEO_DURATION_OPTIONS = ['auto', 4, 5, 6, 7, 8, 10, 15]"), true);
  assert.equal(caps.includes("durations: ['auto', 4, 5, 6, 7, 8, 10, 15],"), true);
  assert.equal(mediaGen.MEDIA_RESILIENCE_DEFAULTS.pollHeaderTimeoutMs, 45000);
  assert.equal(mediaGen.MEDIA_RESILIENCE_DEFAULTS.downloadHeaderTimeoutMs, 60000);
  assert.equal(/maxDownloadAttempts = 5/.test(fs.readFileSync(path.join(ROOT, 'electron/services/media-gen.cjs'), 'utf8')), true);

  const runner = fs.readFileSync(path.join(ROOT, 'src/components/infinite/node-runner.js'), 'utf8');
  assert.equal(runner.includes("imgCaps.modes.includes('i2i_ref')"), true);
  assert.equal(runner.includes("? 'i2i_ref'"), true);
  assert.equal(runner.includes("rawMode === 'inpaint_outpaint'"), true);
});
