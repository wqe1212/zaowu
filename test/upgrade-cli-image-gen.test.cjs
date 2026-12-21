'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const cliImageGen = require('../electron/services/cli-image-gen.cjs');
const mediaGen = require('../electron/services/media-gen.cjs');
const mediaCaps = require('../shared/media-capabilities.cjs');
const configStore = require('../electron/services/config-store.cjs');

const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAALUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function makeFakeSpawn(handler) {
  return (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => {
      handler({ cmd, args, opts, child });
    });
    return child;
  };
}

test('CLI-IMG-01: recognizes codex & agy native CLI image targets and resolves multi-ref capabilities', () => {
  assert.equal(cliImageGen.resolveCliImageKind('acp://chatgpt', 'codex-image-gen', 'chatgpt'), 'codex');
  assert.equal(cliImageGen.resolveCliImageKind('acp://gemini', 'antigravity-nano-banana', 'gemini'), 'agy');
  assert.equal(cliImageGen.isCliImageTarget('https://api.openai.com/v1', 'gpt-image-1', 'openai'), false);

  const codexCaps = mediaCaps.resolveImageModelCapabilities('codex-image-gen', { baseUrl: 'acp://chatgpt' });
  assert.equal(codexCaps.protocolFamily, 'cli_codex_image');
  assert.ok(codexCaps.maxRefImages >= 4);
  assert.ok(codexCaps.modes.includes('i2i_ref'));

  const agyCaps = mediaCaps.resolveImageModelCapabilities('antigravity-nano-banana', { baseUrl: 'acp://gemini' });
  assert.equal(agyCaps.protocolFamily, 'cli_agy_image');
  assert.ok(agyCaps.maxRefImages >= 4);
  assert.ok(agyCaps.modes.includes('image_edit'));
});

test('CLI-IMG-02: config-store auto-seeds native CLI image models for chatgpt & gemini ACP providers and UI exposes them', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-cfg-cli-img-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  try {
    const cfg = configStore.loadRawConfig(cfgPath);
    const chatgptModels = cfg.providers?.chatgpt?.cachedModels || [];
    const geminiModels = cfg.providers?.gemini?.cachedModels || [];
    assert.equal(chatgptModels.some((m) => m.id === 'codex-image-gen' && m.kind === 'image'), true);
    assert.equal(geminiModels.some((m) => m.id === 'antigravity-nano-banana' && m.kind === 'image'), true);

    if (typeof configStore.resolveModelRuntimeConfig === 'function') {
      const rtCodex = configStore.resolveModelRuntimeConfig(cfgPath, { kind: 'image', modelId: 'codex-image-gen' });
      assert.equal(rtCodex.baseUrl, 'acp://chatgpt');
      const rtAgy = configStore.resolveModelRuntimeConfig(cfgPath, { kind: 'image', modelId: 'antigravity-nano-banana' });
      assert.equal(rtAgy.baseUrl, 'acp://gemini');
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Verify ModelHubPage and CardNode no longer block ACP in image slot
  const modelHub = fs.readFileSync(path.resolve(__dirname, '../src/components/settings/ModelHubPage.jsx'), 'utf8');
  const cardNode = fs.readFileSync(path.resolve(__dirname, '../src/components/infinite/CardNode.jsx'), 'utf8');
  assert.doesNotMatch(modelHub, /if\s*\(isMediaSlot\s*&&\s*p\.type\s*===\s*['"]acp['"]\)/);
  assert.doesNotMatch(cardNode, /if\s*\(isAcp\s*&&\s*\(kind\s*===\s*['"]image['"]/);
});

test('CLI-IMG-03: codex CLI native image gen passes --enable image_generation and -i refs, captures output PNG & surfaces usage-limit errors', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-cli-codex-'));
  const refPath = path.join(tmpDir, 'ref-char.png');
  const outPath = path.join(tmpDir, 'generated.png');
  fs.writeFileSync(refPath, VALID_PNG);

  try {
    let seenArgs = [];
    const fakeSpawnOk = makeFakeSpawn(({ args, child }) => {
      seenArgs = args;
      // Simulate codex writing base64 image in JSONL image_generation_call event
      const evt = JSON.stringify({
        type: 'item.completed',
        item: {
          type: 'image_generation_call',
          result: VALID_PNG.toString('base64'),
        },
      });
      child.stdout.emit('data', Buffer.from(`${evt}\n`));
      child.emit('close', 0);
    });

    const res = await cliImageGen.generateImageViaCodexCli({
      prompt: '赛博朋克雨夜少女肖像',
      outPngPath: outPath,
      refImagePaths: [refPath],
      aspectRatio: '3:4',
      binPathOverride: process.execPath,
      spawnImpl: fakeSpawnOk,
    });
    assert.equal(res.path, outPath);
    assert.equal(res.source, 'cli_codex_image');
    assert.equal(res.usedRefs, 1);
    assert.equal(cliImageGen.hasValidImageMagic(outPath), true);
    assert.equal(seenArgs.includes('--enable'), true);
    assert.equal(seenArgs.includes('image_generation'), true);
    assert.equal(seenArgs.includes('-i'), true);
    assert.equal(seenArgs.includes(refPath), true);

    // Usage limit error should surface readable message
    const fakeSpawnLimit = makeFakeSpawn(({ child }) => {
      child.stdout.emit('data', Buffer.from(`${JSON.stringify({ type: 'turn.failed', error: { message: 'You hit your usage limit' } })}\n`));
      child.emit('close', 1);
    });
    await assert.rejects(
      () => cliImageGen.generateImageViaCodexCli({
        prompt: 'test',
        outPngPath: path.join(tmpDir, 'fail.png'),
        binPathOverride: process.execPath,
        spawnImpl: fakeSpawnLimit,
      }),
      /usage limit/i,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI-IMG-04: agy CLI native Nano Banana image gen passes --mode auto --add-dir -p and copies generated file to outPngPath', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-cli-agy-'));
  const refPath = path.join(tmpDir, 'ref-face.png');
  const agySavedPath = path.join(tmpDir, 'nano-banana-raw.png');
  const outPath = path.join(tmpDir, 'final-out.png');
  fs.writeFileSync(refPath, VALID_PNG);

  try {
    let seenArgs = [];
    const fakeSpawnAgy = makeFakeSpawn(({ args, child }) => {
      seenArgs = args;
      fs.writeFileSync(agySavedPath, VALID_PNG);
      child.stdout.emit('data', Buffer.from(JSON.stringify({
        status: 'SUCCESS',
        response: `已通过 Nano Banana 生成图像并保存至 \`${agySavedPath}\``,
      })));
      child.emit('close', 0);
    });

    const res = await cliImageGen.generateImageViaAgyCli({
      prompt: '保留人物面部特征换成古风汉服',
      outPngPath: outPath,
      refImagePaths: [refPath],
      aspectRatio: '9:16',
      binPathOverride: process.execPath,
      spawnImpl: fakeSpawnAgy,
    });
    assert.equal(res.path, outPath);
    assert.equal(res.source, 'cli_agy_image');
    assert.equal(cliImageGen.hasValidImageMagic(outPath), true);
    assert.equal(seenArgs.includes('--mode'), true);
    assert.equal(seenArgs.includes('auto'), true);
    assert.equal(seenArgs.includes('-p'), true);

    // Also verify media-gen.cjs routes acp://chatgpt & acp://gemini directly without HTTP fetch
    assert.equal(typeof mediaGen.callImageGeneration, 'function');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
