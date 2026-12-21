'use strict';

/**
 * WP-1B 单一真源能力注册表（1K/2K/4K 全面开放）、画幅保真阶梯降级与 CLI 活动续期测试。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const mediaCaps = require('../shared/media-capabilities.cjs');
const mediaGen = require('../electron/services/media-gen.cjs');
const cliImageGen = require('../electron/services/cli-image-gen.cjs');

test('WP1B-01: 所有主流与自定义生图模型变体全面开放 1K/2K/4K 与参考图能力且带标准 badges', () => {
  const cases = [
    ['codex-image-gen', { baseUrl: 'acp://chatgpt' }, 'cli_codex_image'],
    ['antigravity-nano-banana', { baseUrl: 'acp://gemini' }, 'cli_agy_image'],
    ['antigravity-nano-banana-pro-4k-preview', { baseUrl: 'https://proxy.example/v1' }, 'openai_images'],
    ['nano-banana-pro', { baseUrl: 'https://proxy.example/v1' }, 'openai_images'],
    ['gemini-3-pro-image-preview', { baseUrl: 'https://proxy.example/v1' }, 'openai_images'],
    ['gpt-image-1', { baseUrl: 'https://api.openai.com/v1' }, 'openai_images'],
    ['qwen-image-2.1-turbo', { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' }, 'dashscope_multimodal'],
    ['doubao-seedream-4-5', { baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' }, 'volc_ark_images'],
    ['flux-2-pro', { baseUrl: 'https://api.example/v1' }, 'openai_images'],
    ['my-brand-new-4k-model', { baseUrl: 'https://api.example/v1' }, 'openai_images'],
  ];

  for (const [modelId, pv, expectedProtocol] of cases) {
    const profile = mediaCaps.resolveImageModelCapabilities(modelId, pv);
    assert.deepEqual(profile.resolutions, ['1K', '2K', '4K'], `${modelId} 应开放 1K/2K/4K`);
    assert.ok(profile.maxRefImages >= 4, `${modelId} 应支持参考图`);
    assert.equal(profile.protocolFamily, expectedProtocol, `${modelId} 协议族不匹配`);
    assert.ok(Array.isArray(profile.badges) && profile.badges.includes('4K'), `${modelId} badges 应包含 4K`);
  }

  // sanitizeNodeResolution 保留合法 4K，切换回 dall-e-3 时平滑回退 1K
  const nanoCaps = mediaCaps.resolveImageModelCapabilities('antigravity-nano-banana-pro-4k-preview', { baseUrl: 'https://proxy.example/v1' });
  const dalleCaps = mediaCaps.resolveImageModelCapabilities('dall-e-3', { baseUrl: 'https://api.openai.com/v1' });
  assert.equal(mediaCaps.sanitizeNodeResolution('4K', nanoCaps), '4K');
  assert.equal(mediaCaps.sanitizeNodeResolution('4K', dalleCaps), '1K');
});

test('WP1B-02: 4K 16:9 遇 400 尺寸报错按原画幅 4K -> 2K -> 1K 阶梯降级而非粗暴裁成 1024x1024 方图', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-wp1b-downgrade-'));
  try {
    const outPng = path.join(tmpDir, 'out.png');
    const seenSizes = [];
    const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');

    const res = await mediaGen.callImageGeneration({
      baseUrl: 'https://img.example.test',
      apiKey: 'sk-test',
      model: 'antigravity-nano-banana-pro-4k-preview',
      prompt: 'cyberpunk rainy neon street',
      aspectRatio: '16:9',
      resolution: '4K',
      outPngPath: outPng,
      returnMeta: true,
      fetchImpl: async (url, init = {}) => {
        if (url.endsWith('/images/generations')) {
          const body = JSON.parse(init.body);
          seenSizes.push(body.size);
          if (seenSizes.length === 1) {
            return new Response(JSON.stringify({ error: { message: '4K size unsupported on this tier' } }), {
              status: 400,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ data: [{ url: '/files/ok.png' }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(tinyPng, { status: 200, headers: { 'Content-Type': 'image/png' } });
      },
    });

    assert.equal(res.ok, true);
    assert.deepEqual(seenSizes, ['4096x2304', '2048x1152']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('WP1B-03: CLI 生图提示词透传 4K 目标像素尺寸，且 runSpawnedProcess 流式输出活动续期不被固定总超时误杀', async () => {
  const promptText = cliImageGen.buildImagePromptText({
    toolKind: 'agy',
    prompt: 'cinematic portrait',
    outPngPath: 'D:/tmp/out.png',
    aspectRatio: '16:9',
    resolution: '4K',
  });
  assert.match(promptText, /4K/);
  assert.match(promptText, /4096x2304/);

  // 模拟进程总耗时 900ms，但每 250ms 吐一次 stdout，idleTimeoutMs = 550ms，不应超时
  const fakeSpawn = () => {
    const child = new EventEmitter();
    child.pid = 0;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    let ticks = 0;
    const iv = setInterval(() => {
      ticks += 1;
      child.stdout.emit('data', Buffer.from(`progress ${ticks}\n`));
      if (ticks >= 4) {
        clearInterval(iv);
        child.emit('close', 0);
      }
    }, 220);
    return child;
  };

  const res = await cliImageGen.runSpawnedProcess({
    cmd: 'fake-cli',
    args: [],
    cwd: os.tmpdir(),
    env: process.env,
    idleTimeoutMs: 550,
    spawnImpl: fakeSpawn,
  });
  assert.equal(res.code, 0);
  assert.match(res.stdout, /progress 4/);
});
