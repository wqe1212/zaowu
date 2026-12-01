'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mediaGen = require('../electron/services/media-gen.cjs');
const mediaCaps = require('../shared/media-capabilities.cjs');
const agentTools = require('../electron/services/agent-tools.cjs');
const { createCollabEngine } = require('../shared/collab-sync-engine.cjs');

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('V002-01: Gemini OpenAI 兼容 Base URL 统一落到 /v1beta/openai/images/generations', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-v002-gemini-'));
  const called = [];
  try {
    const res = await mediaGen.callImageGeneration({
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      apiKey: 'test-key',
      model: 'gemini-2.5-flash-image',
      prompt: '一杯咖啡',
      aspectRatio: '1:1',
      outPngPath: path.join(tmp, 'gemini.png'),
      returnMeta: true,
      fetchImpl: async (url) => {
        called.push(String(url));
        return {
          ok: true,
          status: 200,
          headers: { get: () => '' },
          json: async () => ({ data: [{ b64_json: PNG_B64 }] }),
        };
      },
    });
    assert.equal(res.ok, true);
    assert.equal(called[0], 'https://generativelanguage.googleapis.com/v1beta/openai/images/generations');
    assert.equal(called.some((u) => u.includes('/v1beta/openai/v1/')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('V002-02: Gemini 图像模型能力标记为仅文生图，参考图编辑不会盲等 /images/edits', () => {
  const caps = mediaCaps.resolveImageModelCapabilities('gemini-2.5-flash-image', {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
  });
  assert.deepEqual(caps.modes, ['t2i']);
  assert.equal(caps.maxRefImages, 0);
  assert.equal(caps.supportsEdits, false);
  assert.equal(caps.protocolFamily, 'gemini_openai_images');
});

test('V002-03: allow_all 下 dangerous 命令仍需审批，只读白名单拒绝系统路径与路径穿越', () => {
  assert.equal(agentTools.shouldRequireApproval('allow_all', { level: 'critical' }), true);
  assert.equal(agentTools.shouldRequireApproval('allow_all', { level: 'dangerous' }), true);
  assert.equal(agentTools.shouldRequireApproval('allow_all', { level: 'safe' }), false);

  assert.equal(agentTools.classifyToolRisk('run_shell_command', { command: 'ls /etc/passwd' }).level, 'dangerous');
  assert.equal(agentTools.classifyToolRisk('run_shell_command', { command: 'ls ../../etc/passwd' }).level, 'dangerous');
  assert.equal(agentTools.classifyToolRisk('run_shell_command', { command: 'ffprobe -report -i a.mp4' }).level, 'dangerous');
  assert.equal(agentTools.classifyToolRisk('run_shell_command', { command: 'ffmpeg -version' }).level, 'safe');
});

test('V002-04: 协同 health 不泄露房间信息，公开快照不含口令，素材无口令不可读', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-v002-collab-'));
  const engine = createCollabEngine({ dataDir: dir, roomCode: '' });
  try {
    const code = engine.getRoomCode();
    const snap = engine.getSnapshot();
    assert.equal(Object.prototype.hasOwnProperty.call(snap, 'roomCode'), false);
    const bound = await engine.listen(0, '127.0.0.1');
    const health = await fetch(`http://127.0.0.1:${bound.port}/api/health`);
    assert.equal(health.status, 200);
    const healthJson = await health.json();
    assert.deepEqual(Object.keys(healthJson).sort(), ['ok']);
    const assetRes = await fetch(`http://127.0.0.1:${bound.port}/api/collab/assets/not-exist`);
    assert.equal(assetRes.status, 403);
    const stateOk = await fetch(`http://127.0.0.1:${bound.port}/api/collab/state`, {
      headers: { 'X-ZaoWu-Room-Code': code },
    });
    assert.equal(stateOk.status, 200);
  } finally {
    await engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
