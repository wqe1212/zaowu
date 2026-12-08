'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const configStore = require('../electron/services/config-store.cjs');
const modelHub = require('../electron/services/model-hub.cjs');
const sopRepo = require('../electron/services/sop-repo.cjs');

const mockCodec = {
  isAvailable: () => true,
  encrypt: (plain) => 'ENC:' + Buffer.from(plain, 'utf8').toString('base64'),
  decrypt: (cipher) => Buffer.from(cipher.replace(/^ENC:/, ''), 'base64').toString('utf8'),
};

test('配置 store 加密落盘密钥并在公共视图脱敏', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-cfg-'));
  const cfgPath = path.join(dir, 'zaowu-config.json');

  configStore.saveConfigPatch(cfgPath, {
    provider: { baseUrl: 'https://newapi.example.com/v1', apiKey: 'sk-1234567890abcdef' },
    slots: { llm: 'claude-3-7-sonnet', image: 'seedream-3.0' },
  }, mockCodec);

  const rawFile = fs.readFileSync(cfgPath, 'utf8');
  assert.doesNotMatch(rawFile, /sk-1234567890abcdef/, '磁盘上绝不能保存明文 API Key');

  const pub = configStore.toPublicState(configStore.loadRawConfig(cfgPath), true);
  assert.equal(pub.provider.hasSavedKey, true);
  assert.equal(pub.provider.keyHint, '••••cdef');
  assert.equal(pub.provider.encryptedKey, undefined);
  assert.equal(pub.slots.llm, 'claude-3-7-sonnet');

  assert.equal(configStore.resolveRawKey(cfgPath, '', mockCodec), 'sk-1234567890abcdef');

  configStore.saveConfigPatch(cfgPath, { provider: { clearKey: true } }, mockCodec);
  assert.equal(configStore.resolveRawKey(cfgPath, '', mockCodec), '');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('聚合中转站模型拉取服务可智能拼接 URL、校验 Bearer 并分类返回', async () => {
  let receivedAuth = '';
  const server = http.createServer((req, res) => {
    receivedAuth = req.headers.authorization || '';
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        data: [
          { id: 'deepseek-reasoner', owned_by: 'deepseek' },
          { id: 'doubao-seedream-3.0', owned_by: 'volcengine' },
          { id: 'kling-v2-master', owned_by: 'kling' },
          { id: 'cosyvoice-v2', owned_by: 'aliyun' },
        ],
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const res = await modelHub.fetchModels({
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: 'sk-test-token',
    });
    assert.equal(res.ok, true);
    assert.equal(receivedAuth, 'Bearer sk-test-token');
    assert.equal(res.endpointUsed, `http://127.0.0.1:${port}/v1/models`);
    assert.equal(res.counts.total, 4);
    assert.equal(res.counts.llm, 1);
    assert.equal(res.counts.image, 1);
    assert.equal(res.counts.video, 1);
    assert.equal(res.counts.tts, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('SOP 仓库可同步内置模板、识别损坏文件中文报错并写回魔改后的提示词', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-sop-'));
  const seedDir = path.resolve(__dirname, '../workflows');
  sopRepo.syncSeedWorkflows(seedDir, dir);

  fs.writeFileSync(path.join(dir, 'broken.sop.json'), '{ "meta": {} }', 'utf8');
  const list = sopRepo.listWorkflows(dir);
  const validItems = list.filter((x) => x.ok);
  const brokenItem = list.find((x) => x.fileName === 'broken.sop.json');

  assert.ok(validItems.length >= 2);
  assert.ok(brokenItem && !brokenItem.ok);
  assert.ok(brokenItem.errors.length > 0);

  const emotion = validItems.find((x) => x.sop.meta.id === 'emotion-short-30s');
  const modified = JSON.parse(JSON.stringify(emotion.sop));
  modified.nodes[2].systemPrompt = '自定义魔改提示词：保留长镜头呼吸感。';
  const saved = sopRepo.saveWorkflow(emotion.filePath, modified);
  assert.equal(saved.ok, true);

  const reloaded = sopRepo.listWorkflows(dir).find((x) => x.filePath === emotion.filePath);
  assert.match(reloaded.sop.nodes[2].systemPrompt, /保留长镜头呼吸感/);

  fs.rmSync(dir, { recursive: true, force: true });
});
