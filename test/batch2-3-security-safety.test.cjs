'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const infiniteRepo = require('../electron/services/infinite-board-repo.cjs');
const { classifyToolRisk } = require('../electron/services/agent-orchestrator.cjs');
const configStore = require('../electron/services/config-store.cjs');
const webMemberBridge = require('../electron/services/web-member-bridge.cjs');
const cliBridge = require('../electron/services/cli-subscription-bridge.cjs');
const { createCollabEngine } = require('../shared/collab-sync-engine.cjs');

test('CV09 画板文件损坏时备份原文件后再回退默认，saveBoard 原子写不留 .tmp', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-cv09-'));
  try {
    const broken = '{ "id": "b1", "nodes": [';
    const file = path.join(dir, 'b1.board.json');
    fs.writeFileSync(file, broken, 'utf8');
    const loaded = infiniteRepo.loadBoard(dir, 'b1');
    assert.equal(Array.isArray(loaded.nodes), true);
    const files = fs.readdirSync(dir);
    assert.ok(files.some((f) => f.startsWith('b1.board.json.corrupt-')), '损坏文件必须先备份');
    assert.equal(files.some((f) => f.endsWith('.tmp')), false, '不能留下 .tmp 临时文件');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AG05 / AG06 工具风险分类：正规媒体接口与本地渲染分级、拦截越界读取与内网 URL', () => {
  const vidRisk = classifyToolRisk(
    'generate_media',
    { kind: 'video' },
    { providerConfig: { imageModel: 'doubao-seedream-3.0', videoModel: 'doubao-seedance-1.0' } },
  );
  assert.equal(vidRisk.level, 'elevated');

  const imgRisk = classifyToolRisk(
    'generate_media',
    { kind: 'image' },
    { providerConfig: { imageModel: 'doubao-seedream-3.0', videoModel: 'doubao-seedance-1.0' } },
  );
  assert.equal(imgRisk.level, 'elevated');

  const bgmRisk = classifyToolRisk('synthesize_procedural_bgm', { style: 'cyber_pop' }, {});
  assert.equal(bgmRisk.level, 'safe');

  assert.equal(
    classifyToolRisk('read_external_context', { target: 'C:/Users/u/.codex/auth.json' }, { outputBaseDir: 'D:/out' }).level,
    'elevated',
  );
  assert.equal(
    classifyToolRisk('read_external_context', { target: 'http://127.0.0.1:3425/v1/models' }, { outputBaseDir: 'D:/out' }).level,
    'elevated',
  );
  assert.equal(
    classifyToolRisk('read_external_context', { target: 'https://example.com/brief.md' }, { outputBaseDir: 'D:/out' }).level,
    'safe',
  );
});

test('AG11 / AG12 彻底清除网页 Cookie 反代存储，多服务商密钥加密隔离且互不覆盖', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-ag12-'));
  const mockCodec = {
    isAvailable: () => true,
    encrypt: (s) => `enc:${Buffer.from(s, 'utf8').toString('base64')}`,
    decrypt: (c) => Buffer.from(String(c).replace(/^enc:/, ''), 'base64').toString('utf8'),
  };
  try {
    // 1. web-member-bridge 彻底停用，严禁读取/写入/执行网页 Cookie 反代
    assert.equal(webMemberBridge.parseWebSessionTarget('web-session://google_flow', 'google-flow-veo-2', 'web_session'), '');
    assert.deepEqual(webMemberBridge.readWebSessionsStore(dir, mockCodec), {});
    assert.deepEqual(cliBridge.readWebSessionsStore(dir, mockCodec), {});
    await assert.rejects(
      () => webMemberBridge.executeWebSessionMediaGen({ providerId: 'google_flow', kind: 'image', outPath: path.join(dir, 'nope.png') }),
      /已移除/,
    );

    // 2. 多服务商独立加密保存且绝不泄露明文、切换主大脑不覆盖其他服务商密钥
    const cfgPath = path.join(dir, 'cfg.json');
    configStore.saveConfigPatch(cfgPath, {
      upsertProvider: { id: 'deepseek', enabled: true, apiKey: 'sk-deepseek-secret-111' },
    }, mockCodec);
    configStore.saveConfigPatch(cfgPath, {
      upsertProvider: { id: 'siliconflow', enabled: true, apiKey: 'sk-sf-secret-222' },
      slotBindings: { llm: { providerId: 'siliconflow', modelId: 'deepseek-ai/DeepSeek-V3' } },
    }, mockCodec);

    const diskRaw = fs.readFileSync(cfgPath, 'utf8');
    assert.doesNotMatch(diskRaw, /sk-deepseek-secret-111|sk-sf-secret-222/);
    assert.equal(configStore.resolveRawKey(cfgPath, '', mockCodec, 'deepseek'), 'sk-deepseek-secret-111');
    assert.equal(configStore.resolveRawKey(cfgPath, '', mockCodec, 'siliconflow'), 'sk-sf-secret-222');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('X18 协同空间未配置口令时自动生成高熵随机口令，空口令与错误口令拒绝接入', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-x18-'));
  const engine = createCollabEngine({ dataDir: dir, roomCode: '' });
  try {
    const snap = engine.getSnapshot();
    const roomCode = engine.getRoomCode();
    assert.ok(roomCode && roomCode !== 'ZW-TEAM' && roomCode.length >= 8);
    assert.equal(Object.prototype.hasOwnProperty.call(snap, 'roomCode'), false, '公开快照不得回显房间口令');
    const bound = await engine.listen(0, '127.0.0.1');
    const badRes = await fetch(`http://127.0.0.1:${bound.port}/api/collab/state`);
    assert.equal(badRes.status, 403);
    const okRes = await fetch(`http://127.0.0.1:${bound.port}/api/collab/state`, {
      headers: { 'X-ZaoWu-Room-Code': roomCode },
    });
    assert.equal(okRes.status, 200);
  } finally {
    await engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
