'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const configStore = require('../electron/services/config-store.cjs');
const projectStore = require('../electron/services/project-store.cjs');
const boardRepo = require('../electron/services/infinite-board-repo.cjs');
const ttsEngine = require('../electron/services/tts-engine.cjs');
const agentTools = require('../electron/services/agent-tools.cjs');
const { createCommandBus } = require('../electron/services/command-bus.cjs');
const {
  normalizeAudioMode,
  normalizeVoiceCast,
  resolveVoiceForShot,
  applyVoiceCastToShots,
} = require('../shared/voice-cast.cjs');

const mockCodec = {
  isAvailable: () => true,
  encrypt: (s) => `ENC:${Buffer.from(s, 'utf8').toString('base64')}`,
  decrypt: (c) => Buffer.from(String(c).replace(/^ENC:/, ''), 'base64').toString('utf8'),
};

function makeTmp(prefix = 'zaowu-tts-m1-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch {}
}

function audioResponse(bytes = 2048, status = 200, text = '') {
  const body = Buffer.isBuffer(bytes)
    ? bytes
    : (typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : Buffer.alloc(bytes, 7));
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status >= 400 ? 'error' : 'ok',
    headers: { get: () => 'audio/mpeg' },
    arrayBuffer: async () => body,
    text: async () => (typeof text === 'string' && text ? text : body.toString('utf8')),
  };
}

async function writeStubAudio(filePath, bytes = 1024) {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  await fs.promises.writeFile(filePath, Buffer.alloc(bytes, 9));
  return filePath;
}

test('模块一 1. config-store 恢复并升级 TTS 槽位，TTS 服务商字段全链路不丢且密钥不落明文', () => {
  const dir = makeTmp();
  const cfgPath = path.join(dir, 'config.json');
  try {
    fs.writeFileSync(cfgPath, JSON.stringify({
      provider: {
        baseUrl: 'https://api.deepseek.com/v1',
        apiProtocol: 'openai_chat',
        encryptedKey: mockCodec.encrypt('sk-llm-secret'),
        keyHint: '••••cret',
      },
      slots: { llm: 'deepseek-chat', tts: 'edge-tts-free' },
      cachedModels: [{ id: 'deepseek-chat', kind: 'llm' }],
    }), 'utf8');

    const migrated = configStore.loadRawConfig(cfgPath);
    assert.deepEqual(migrated.slotBindings.tts, {
      providerId: '',
      modelId: 'edge-tts-free',
      defaultVoiceId: '',
      speed: 1,
    }, '旧 slots.tts 必须迁移为完整 tts 槽位且不误绑 LLM provider');

    // 兼容「slotBindings 已存在但缺 tts、旧扁平 slots.tts 仍保留」的中间版本配置
    const midPath = path.join(dir, 'mid.json');
    fs.writeFileSync(midPath, JSON.stringify({
      provider: { baseUrl: 'https://api.deepseek.com/v1', apiProtocol: 'openai_chat' },
      slotBindings: { llm: { providerId: 'deepseek', modelId: 'deepseek-chat' } },
      slots: { tts: 'edge-tts-free' },
    }), 'utf8');
    assert.equal(configStore.loadRawConfig(midPath).slotBindings.tts.modelId, 'edge-tts-free');

    configStore.saveConfigPatch(cfgPath, {
      providers: {
        fish_byok: {
          type: 'tts',
          name: 'Fish BYOK',
          enabled: true,
          ttsProtocol: 'fish_audio',
          baseUrl: 'https://api.fish.audio',
          apiKey: 'sk-fish-secret-123456',
          ttsVoiceId: 'provider-voice-id',
          ttsModelId: 's3-pro-free',
          ttsEndpoint: 'https://api.fish.audio/v1/tts',
          ttsEmotion: 'neutral',
        },
      },
      slotBindings: {
        tts: {
          providerId: 'fish_byok',
          modelId: 's3-pro-free',
          defaultVoiceId: 'slot-default-voice',
          speed: 1.15,
        },
      },
    }, mockCodec);

    const loaded = configStore.loadRawConfig(cfgPath);
    assert.equal(loaded.slotBindings.tts.providerId, 'fish_byok');
    assert.equal(loaded.slotBindings.tts.modelId, 's3-pro-free');
    assert.equal(loaded.slotBindings.tts.defaultVoiceId, 'slot-default-voice');
    assert.equal(loaded.slotBindings.tts.speed, 1.15);

    const prov = loaded.providers.fish_byok;
    assert.equal(prov.type, 'tts');
    assert.equal(prov.ttsProtocol, 'fish_audio');
    assert.equal(prov.ttsVoiceId, 'provider-voice-id');
    assert.equal(prov.ttsModelId, 's3-pro-free');
    assert.equal(prov.ttsEndpoint, 'https://api.fish.audio/v1/tts');
    assert.equal(prov.ttsEmotion, 'neutral');
    assert.ok(prov.encryptedKey, 'TTS 服务商密钥必须加密保存');

    const disk = fs.readFileSync(cfgPath, 'utf8');
    assert.doesNotMatch(disk, /sk-fish-secret-123456/, '磁盘不得出现明文 TTS API Key');

    const pub = configStore.toPublicState(loaded, true);
    assert.equal(pub.slotBindings.tts.providerId, 'fish_byok');
    assert.equal(pub.slots.tts, 's3-pro-free');
    assert.equal(pub.providers.fish_byok.ttsProtocol, 'fish_audio');
    assert.equal(pub.providers.fish_byok.ttsVoiceId, 'provider-voice-id');
    assert.equal(pub.providers.fish_byok.hasSavedKey, true);
    assert.equal(pub.providers.fish_byok.needsApiKey, true);
    assert.equal(pub.providers.deepseek.ttsProtocol, '', '非 TTS 服务商不应暴露 TTS 协议字段');
    assert.equal(pub.ttsProtocolCatalog.length, 4);
    assert.doesNotMatch(JSON.stringify(pub), /sk-fish-secret-123456/);

    const rt = configStore.resolveProviderRuntimeConfig(cfgPath, {
      slot: 'tts',
      codec: mockCodec,
      userDataDir: dir,
    });
    assert.equal(rt.providerId, 'fish_byok');
    assert.equal(rt.apiKey, 'sk-fish-secret-123456');
    assert.equal(rt.baseUrl, 'https://api.fish.audio');
    assert.equal(rt.modelId, 's3-pro-free');
    assert.equal(rt.ttsProtocol, 'fish_audio');
    assert.equal(rt.ttsVoiceId, 'provider-voice-id');
    assert.equal(rt.defaultVoiceId, 'slot-default-voice');
    assert.equal(rt.speed, 1.15);

    // 完全未配置 TTS 槽位时不得回落到 LLM 服务商密钥/地址
    const emptyPath = path.join(dir, 'empty.json');
    configStore.saveConfigPatch(emptyPath, {
      provider: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-llm-only' },
    }, mockCodec);
    const emptyRt = configStore.resolveProviderRuntimeConfig(emptyPath, { slot: 'tts', codec: mockCodec });
    assert.equal(emptyRt.providerId, '');
    assert.equal(emptyRt.baseUrl, '');
    assert.equal(emptyRt.apiKey, '');
    assert.equal(configStore.resolveProviderForMediaNode(emptyPath, {
      kind: 'audio', model: '', codec: mockCodec,
    }).baseUrl, '');

    // 删除自定义 TTS 服务商时必须同步清空悬空 tts 槽位，避免残留引用
    configStore.saveConfigPatch(cfgPath, { removeProviderId: 'fish_byok' }, mockCodec);
    const afterRemove = configStore.loadRawConfig(cfgPath);
    assert.equal(afterRemove.providers.fish_byok, undefined);
    assert.equal(afterRemove.slotBindings.tts.providerId, '');
    assert.equal(afterRemove.slotBindings.tts.defaultVoiceId, '');
    assert.equal(afterRemove.slotBindings.tts.speed, 1);
  } finally {
    cleanup(dir);
  }
});

test('模块一 2. openai_tts 完整透传 model/input/voice/speed/response_format，voice 绝不写死 alloy', async () => {
  const dir = makeTmp();
  try {
    const captured = [];
    const fetchImpl = async (url, opts) => {
      captured.push({ url, body: JSON.parse(opts.body), headers: opts.headers });
      return audioResponse(2048);
    };

    const shotRes = await ttsEngine.synthesizeShotAudio({
      shot: { shotNo: 1, narration: '第一镜口播', voice: 'shot-voice-id', durationSec: 3 },
      index: 0,
      outDir: dir,
      providerConfig: {
        ttsProtocol: 'openai_tts',
        ttsBaseUrl: 'https://mock-tts.local/v1',
        ttsApiKey: 'sk-openai-secret',
        ttsModel: 's3-pro-free',
        ttsVoiceId: 'provider-voice-id',
        defaultVoiceId: 'slot-default-voice',
        ttsSpeed: 1.25,
        ttsResponseFormat: 'opus',
      },
      fetchImpl,
    });
    assert.equal(captured[0].url, 'https://mock-tts.local/v1/audio/speech');
    assert.equal(captured[0].headers.Authorization, 'Bearer sk-openai-secret');
    assert.equal(captured[0].body.model, 's3-pro-free');
    assert.equal(captured[0].body.input, '第一镜口播');
    assert.equal(captured[0].body.voice, 'shot-voice-id', 'shot.voice 必须优先透传');
    assert.equal(captured[0].body.speed, 1.25);
    assert.equal(captured[0].body.response_format, 'opus');
    assert.equal(shotRes.engineUsed, 's3-pro-free');
    assert.ok(fs.statSync(shotRes.audioPath).size > 256);

    const providerVoiceRes = await ttsEngine.synthesizeShotAudio({
      shot: { shotNo: 2, narration: '第二镜口播', durationSec: 3 },
      index: 1,
      outDir: dir,
      providerConfig: {
        ttsProtocol: 'openai_tts',
        ttsBaseUrl: 'https://mock-tts.local/v1',
        ttsApiKey: 'sk-openai-secret',
        ttsModel: 'tts-1',
        ttsVoiceId: 'provider-voice-id',
        defaultVoiceId: 'slot-default-voice',
      },
      fetchImpl,
    });
    assert.equal(captured[1].body.voice, 'provider-voice-id', '未命中 shot.voice 时必须使用 provider ttsVoiceId');
    assert.notEqual(captured[1].body.voice, 'alloy');
    assert.equal(captured[1].body.speed, 1);
    assert.equal(captured[1].body.response_format, 'mp3');
    assert.equal(providerVoiceRes.voiceId, 'provider-voice-id');

    await ttsEngine.synthesizeShotAudio({
      shot: { shotNo: 3, narration: '第三镜口播', durationSec: 3 },
      index: 2,
      outDir: dir,
      providerConfig: {
        ttsProtocol: 'openai_tts',
        ttsBaseUrl: 'https://mock-tts.local/v1/audio/speech',
        ttsApiKey: 'sk-openai-secret',
        ttsModel: 'tts-1',
        defaultVoiceId: 'slot-default-voice',
      },
      fetchImpl,
    });
    assert.equal(captured[2].url, 'https://mock-tts.local/v1/audio/speech');
    assert.equal(captured[2].body.voice, 'slot-default-voice');

    await ttsEngine.synthesizeShotAudio({
      shot: { shotNo: 4, narration: '第四镜口播', durationSec: 3 },
      index: 3,
      outDir: dir,
      providerConfig: {
        ttsProtocol: 'openai_tts',
        ttsBaseUrl: 'https://mock-tts.local/v1',
        ttsApiKey: 'sk-openai-secret',
        ttsModel: 'tts-1',
      },
      fetchImpl,
    });
    assert.equal(captured[3].body.voice, 'alloy', '只有全部音色都未配置时才允许 alloy 兜底');

    // main.cjs 运行时使用 ttsDefaultVoiceId 字段承载槽位默认音色，不能丢失
    await ttsEngine.synthesizeShotAudio({
      shot: { shotNo: 5, narration: '第五镜口播', durationSec: 3 },
      index: 4,
      outDir: dir,
      providerConfig: {
        ttsProviderId: 'tts_byok',
        ttsProtocol: 'openai_tts',
        ttsBaseUrl: 'https://mock-tts.local/v1',
        ttsApiKey: 'sk-openai-secret',
        ttsModel: 'tts-1',
        ttsVoiceId: '',
        ttsDefaultVoiceId: 'slot-default-voice',
      },
      fetchImpl,
    });
    assert.equal(captured[4].body.voice, 'slot-default-voice', 'ttsDefaultVoiceId 必须参与音色优先级链');
  } finally {
    cleanup(dir);
  }
});

test('模块一 3. fish_audio 原生协议：endpoint / Authorization / model header / reference_id / prosody.speed', async () => {
  const dir = makeTmp();
  try {
    let captured = null;
    const res = await ttsEngine.synthesizeShotAudio({
      shot: { shotNo: 1, narration: 'Fish 协议口播', voice: '0123456789abcdef0123456789abcdef', durationSec: 3 },
      index: 0,
      outDir: dir,
      providerConfig: {
        ttsProtocol: 'fish_audio',
        ttsBaseUrl: 'https://api.fish.audio',
        ttsApiKey: 'sk-fish-secret',
        ttsModel: 's3-pro-free',
        ttsSpeed: 0.9,
      },
      fetchImpl: async (url, opts) => {
        captured = { url, body: JSON.parse(opts.body), headers: opts.headers };
        return audioResponse(4096);
      },
    });
    assert.equal(captured.url, 'https://api.fish.audio/v1/tts');
    assert.equal(captured.headers.Authorization, 'Bearer sk-fish-secret');
    assert.equal(captured.headers.model, 's3-pro-free');
    assert.equal(captured.body.text, 'Fish 协议口播');
    assert.equal(captured.body.reference_id, '0123456789abcdef0123456789abcdef');
    assert.equal(captured.body.format, 'mp3');
    assert.equal(captured.body.latency, 'balanced');
    assert.equal(captured.body.prosody.speed, 0.9);
    assert.equal(res.engineUsed, 's3-pro-free');
    assert.ok(fs.statSync(res.audioPath).size > 256);
  } finally {
    cleanup(dir);
  }
});

test('模块一 4. minimax_tts 可配置 endpoint，透传 voice_id / speed / emotion 并解析 hex 音频', async () => {
  const dir = makeTmp();
  try {
    let captured = null;
    const hex = Buffer.alloc(3072, 5).toString('hex');
    const res = await ttsEngine.synthesizeShotAudio({
      shot: { shotNo: 1, narration: 'MiniMax 口播', voice: 'voice-mini-1', emotion: 'happy', durationSec: 3 },
      index: 0,
      outDir: dir,
      providerConfig: {
        ttsProtocol: 'minimax_tts',
        ttsEndpoint: 'https://mock-minimax.local/custom/t2a_v2?GroupId=test-group',
        ttsApiKey: 'sk-minimax-secret',
        ttsModel: 'speech-02-hd',
        ttsSpeed: 1.1,
      },
      fetchImpl: async (url, opts) => {
        captured = { url, body: JSON.parse(opts.body), headers: opts.headers };
        return audioResponse(JSON.stringify({ data: { audio: hex }, base_resp: { status_code: 0 } }), 200, '');
      },
    });
    assert.equal(captured.url, 'https://mock-minimax.local/custom/t2a_v2?GroupId=test-group', '必须尊重可配置 endpoint');
    assert.equal(captured.headers.Authorization, 'Bearer sk-minimax-secret');
    assert.equal(captured.body.model, 'speech-02-hd');
    assert.equal(captured.body.text, 'MiniMax 口播');
    assert.equal(captured.body.voice_setting.voice_id, 'voice-mini-1');
    assert.equal(captured.body.voice_setting.speed, 1.1);
    assert.equal(captured.body.voice_setting.emotion, 'happy');
    assert.equal(fs.statSync(res.audioPath).size, 3072);
  } finally {
    cleanup(dir);
  }
});

test('模块一 5. 远端 TTS 失败必须抛 TtsProviderError 且绝不静默降级 SAPI / FFmpeg', async () => {
  const dir = makeTmp();
  try {
    let sapiCalls = 0;
    let edgeCalls = 0;
    const sapiImpl = async () => { sapiCalls += 1; return ''; };
    const edgeTtsImpl = async () => { edgeCalls += 1; return ''; };

    await assert.rejects(
      ttsEngine.synthesizeShotAudio({
        shot: { shotNo: 1, narration: '失败不降级', durationSec: 3 },
        index: 0,
        outDir: dir,
        providerConfig: {
          ttsProtocol: 'openai_tts',
          ttsBaseUrl: 'https://mock-tts.local/v1',
          ttsApiKey: 'sk-secret-should-not-leak',
          ttsModel: 'tts-1',
        },
        fetchImpl: async () => audioResponse('{"error":{"message":"invalid api key sk-secret-should-not-leak"}}', 401, ''),
        sapiImpl,
        edgeTtsImpl,
      }),
      (err) => {
        assert.equal(err.name, 'TtsProviderError');
        assert.equal(err.status, 401);
        assert.equal(err.retryable, false);
        assert.match(err.message, /HTTP 401/);
        assert.match(err.message, /retryable=false/);
        assert.match(err.message, /OpenAI 兼容 TTS/);
        assert.doesNotMatch(err.message, /sk-secret-should-not-leak/);
        return true;
      },
    );
    assert.equal(sapiCalls, 0, '远端失败绝不能偷偷调用 Windows SAPI');
    assert.equal(edgeCalls, 0, '远端失败绝不能偷偷改走 Edge 免费通道');

    await assert.rejects(
      ttsEngine.synthesizeShotAudio({
        shot: { shotNo: 2, narration: '网络失败', durationSec: 3 },
        index: 1,
        outDir: dir,
        providerConfig: {
          ttsProtocol: 'fish_audio',
          ttsBaseUrl: 'https://api.fish.audio',
          ttsApiKey: 'sk-fish',
          ttsModel: 's3-pro-free',
        },
        fetchImpl: async () => { throw new Error('fetch failed', { cause: { code: 'ECONNRESET' } }); },
        sapiImpl,
      }),
      (err) => {
        assert.equal(err.name, 'TtsProviderError');
        assert.equal(err.retryable, true);
        assert.match(err.message, /retryable=true/);
        assert.match(err.message, /网络连接失败/);
        return true;
      },
    );
    assert.equal(sapiCalls, 0);

    await assert.rejects(
      ttsEngine.synthesizeShotAudio({
        shot: { shotNo: 3, narration: '空音频', durationSec: 3 },
        index: 2,
        outDir: dir,
        providerConfig: {
          ttsProtocol: 'openai_tts',
          ttsBaseUrl: 'https://mock-tts.local/v1',
          ttsApiKey: 'sk',
          ttsModel: 'tts-1',
        },
        fetchImpl: async () => audioResponse(32),
        sapiImpl,
      }),
      (err) => {
        assert.equal(err.name, 'TtsProviderError');
        assert.equal(err.status, 200);
        assert.equal(err.retryable, true);
        return true;
      },
    );
    assert.equal(sapiCalls, 0);
  } finally {
    cleanup(dir);
  }
});

test('模块一 6. edge_tts_free 显式通道可路由、失败才允许回落 Windows SAPI，abort 立即抛 AbortError', async () => {
  const dir = makeTmp();
  try {
    let edgeArgs = null;
    const edgeRes = await ttsEngine.synthesizeShotAudio({
      shot: { shotNo: 1, narration: 'Edge 免费口播', durationSec: 3 },
      index: 0,
      outDir: dir,
      providerConfig: { ttsProtocol: 'edge_tts_free', ttsVoiceId: 'zh-CN-XiaoxiaoNeural' },
      edgeTtsImpl: async (opts) => {
        edgeArgs = opts;
        return writeStubAudio(opts.outMp3Path, 2048);
      },
      sapiImpl: async () => { throw new Error('不应调用 SAPI'); },
    });
    assert.equal(edgeArgs.voice, 'zh-CN-XiaoxiaoNeural');
    assert.equal(edgeRes.engineUsed, 'edge-tts-free');
    assert.equal(edgeRes.protocol, 'edge_tts_free');

    let sapiCalled = 0;
    const fallbackRes = await ttsEngine.synthesizeShotAudio({
      shot: { shotNo: 2, narration: 'Edge 失败回落', durationSec: 3 },
      index: 1,
      outDir: dir,
      providerConfig: { ttsProtocol: 'edge_tts_free' },
      edgeTtsImpl: async () => { throw new Error('Edge 网络失败'); },
      sapiImpl: async (text, outPath) => {
        sapiCalled += 1;
        return writeStubAudio(outPath, 2048);
      },
      ffmpegPath: '',
    });
    assert.equal(sapiCalled, 1, '显式 edge_tts_free 才允许回落 SAPI');
    assert.equal(fallbackRes.engineUsed, 'windows-sapi-zh');
    assert.equal(fallbackRes.fallbackFrom, 'edge-tts-free');

    const ctrl = new AbortController();
    let sapiAfterAbort = 0;
    const p = ttsEngine.synthesizeShotAudio({
      shot: { shotNo: 3, narration: '中止口播', durationSec: 3 },
      index: 2,
      outDir: dir,
      providerConfig: {
        ttsProtocol: 'openai_tts',
        ttsBaseUrl: 'https://mock-tts.local/v1',
        ttsApiKey: 'sk',
        ttsModel: 'tts-1',
      },
      abortSignal: ctrl.signal,
      fetchImpl: (_url, opts) => new Promise((_resolve, reject) => {
        const onAbort = () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        };
        if (opts.signal?.aborted) return onAbort();
        opts.signal?.addEventListener('abort', onAbort, { once: true });
      }),
      sapiImpl: async () => { sapiAfterAbort += 1; return ''; },
    });
    setTimeout(() => ctrl.abort(), 25);
    await assert.rejects(p, (err) => err?.name === 'AbortError' || err?.aborted === true);
    assert.equal(sapiAfterAbort, 0, 'Abort 后绝不能回落 SAPI');
  } finally {
    cleanup(dir);
  }
});

test('模块一 7. 角色音色表纯函数：speaker / roleName 命中、未命中默认、旧数组不被修改', () => {
  const cast = normalizeVoiceCast([
    { roleName: '旁白', voiceId: 'narrator-v', speed: 1.1, emotion: 'calm' },
    { roleName: '男主', voiceId: 'hero-v', speed: 0.95 },
  ]);
  assert.equal(cast.length, 2);

  const bySpeaker = resolveVoiceForShot({ speaker: '旁白' }, cast);
  assert.equal(bySpeaker.matched, true);
  assert.equal(bySpeaker.voiceId, 'narrator-v');
  assert.equal(bySpeaker.speed, 1.1);
  assert.equal(bySpeaker.emotion, 'calm');

  const byRole = resolveVoiceForShot({ roleName: '男主' }, cast, { voiceId: 'default-v' });
  assert.equal(byRole.matched, true);
  assert.equal(byRole.voiceId, 'hero-v');

  const unmatched = resolveVoiceForShot({ speaker: '路人', voice: 'direct-v' }, cast, { voiceId: 'default-v' });
  assert.equal(unmatched.matched, false);
  assert.equal(unmatched.voiceId, 'direct-v');

  const original = [{ shotNo: 1, speaker: '旁白', narration: 'A' }, { shotNo: 2, speaker: '路人', narration: 'B' }];
  const applied = applyVoiceCastToShots(original, cast);
  assert.equal(applied[0].voice, 'narrator-v');
  assert.equal(applied[0].castRoleName, '旁白');
  assert.equal(applied[0].voiceCastSpeed, 1.1);
  assert.equal(applied[1].voice, undefined, '未命中角色不得凭空写 voice');
  assert.equal(original[0].voice, undefined, '纯函数不得修改原始镜头数组');

  const deduped = normalizeVoiceCast([
    { roleName: '旁白', voiceId: 'old' },
    { roleName: '旁白', voiceId: 'new' },
  ]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].voiceId, 'new');
});

test('模块一 8. project-store / infinite-board-repo 默认 voiceCast 与 audioMode，旧数据自动规范化', () => {
  const dir = makeTmp();
  const boardsDir = path.join(dir, 'boards');
  try {
    const created = projectStore.createProject(dir, { id: 'proj_voice', name: '音色项目' });
    assert.deepEqual(created.voiceCast, []);
    assert.equal(created.audioMode, 'tts_override');

    const updated = projectStore.updateProject(dir, 'proj_voice', {
      voiceCast: [
        { roleName: '旁白', voiceId: 'narrator', speed: 1.2 },
        { roleName: '反派', voiceId: 'villain', speed: 0.8, emotion: 'angry' },
        { roleName: '', voiceId: '' },
      ],
      audioMode: 'keep_native',
    });
    assert.equal(updated.voiceCast.length, 2);
    assert.equal(updated.voiceCast[0].speed, 1.2);
    assert.equal(updated.audioMode, 'keep_native');

    const badMode = projectStore.updateProject(dir, 'proj_voice', { audioMode: 'unknown-mode' });
    assert.equal(badMode.audioMode, 'tts_override', '非法 audioMode 必须回落安全默认值');

    const saved = boardRepo.saveBoard(boardsDir, {
      id: 'board_voice',
      title: '音色画布',
      voiceCast: [{ roleName: '女主', voiceId: 'female-v', speed: 1.05 }],
      audioMode: 'mix_native_bgm',
      nodes: [],
      edges: [],
    });
    assert.equal(saved.audioMode, 'mix_native_bgm');
    assert.equal(saved.voiceCast.length, 1);
    assert.equal(boardRepo.loadBoard(boardsDir, 'board_voice').voiceCast[0].voiceId, 'female-v');
    assert.equal(boardRepo.listBoards(boardsDir)[0].voiceCastCount, 1);

    // 旧画布文件没有 voiceCast/audioMode 时，读取即补齐默认值
    const legacyPath = path.join(boardsDir, 'legacy.board.json');
    fs.writeFileSync(legacyPath, JSON.stringify({ id: 'legacy', title: '旧画布', nodes: [], edges: [] }), 'utf8');
    const legacy = boardRepo.loadBoard(boardsDir, 'legacy');
    assert.deepEqual(legacy.voiceCast, []);
    assert.equal(legacy.audioMode, 'tts_override');
    assert.equal(normalizeAudioMode('KEEP_NATIVE'), 'keep_native');
  } finally {
    cleanup(dir);
  }
});

function createCastBackend() {
  const project = {
    id: 'proj_cast',
    name: '角色音色测试项目',
    sessionIds: ['sess_cast'],
    boardIds: ['board_cast'],
    voiceCast: [],
    audioMode: 'tts_override',
  };
  const boards = {
    board_cast: { id: 'board_cast', title: '角色音色画布', voiceCast: [], audioMode: 'tts_override', nodes: [], edges: [] },
  };
  const handlers = {
    'project.list': () => [project],
    'project.get': ({ projectId }) => (projectId === project.id ? structuredClone(project) : null),
    'project.update': ({ projectId, patch = {} }) => {
      if (projectId !== project.id) throw new Error('项目不存在');
      Object.assign(project, patch);
      return structuredClone(project);
    },
    'infinite.listBoards': ({ boardId } = {}) => ({
      boards: Object.values(boards).map((b) => ({ id: b.id, title: b.title })),
      activeBoard: structuredClone(boards[boardId] || boards.board_cast),
    }),
    'infinite.updateBoardMeta': ({ boardId, patch = {} }) => {
      const board = boards[boardId];
      if (!board) throw new Error('画布不存在');
      Object.assign(board, patch);
      return { ok: true, boardId, board: structuredClone(board) };
    },
  };
  return {
    project,
    boards,
    bus: createCommandBus({ handlers }),
  };
}

test('模块一 9. Agent 工具目录与执行：list / upsert / preview / synthesize 全闭环且不泄露密钥', async () => {
  const names = agentTools.AGENT_TOOLS_SCHEMA.map((x) => x.name);
  for (const name of ['tts_list_cast', 'tts_upsert_cast_voice', 'tts_preview_voice', 'tts_synthesize_shot']) {
    assert.ok(names.includes(name), `工具目录缺少 ${name}`);
  }
  const catalog = agentTools.getAgentToolsCatalog('auto', { providerConfig: { ttsProtocol: 'openai_tts' } });
  const labels = Object.fromEntries(catalog.map((x) => [x.name, x.title]));
  assert.equal(labels.tts_list_cast, '角色音色表读取');
  assert.equal(labels.tts_preview_voice, '角色音色试听');

  const backend = createCastBackend();
  const dir = makeTmp();
  try {
    const outDir = path.join(dir, 'out');
    const fetchCalls = [];
    const fetchImpl = async (url, opts) => {
      fetchCalls.push({ url, body: JSON.parse(opts.body) });
      return audioResponse(2048);
    };
    const executor = agentTools.createAgentToolExecutor({
      getProviderConfig: () => ({
        ttsProtocol: 'openai_tts',
        ttsBaseUrl: 'https://mock-tts.local/v1',
        ttsApiKey: 'sk-tool-secret',
        ttsModel: 's3-pro-free',
        ttsVoiceId: 'provider-default',
        ttsSpeed: 1,
        ttsProviderName: 'Mock TTS',
      }),
      commandBus: backend.bus,
      onAgentEvent: () => {},
    });

    const upsertNarrator = await executor.runSingleTool({
      toolName: 'tts_upsert_cast_voice',
      args: {
        projectId: 'proj_cast',
        boardId: 'board_cast',
        roleName: '旁白',
        voiceId: 'narrator-v',
        speed: 1.1,
        emotion: 'calm',
        sampleText: '旁白试听样音',
      },
      sessionId: 'sess_cast',
      outDir,
      providerConfig: {},
      ffmpegInfo: { ok: false },
      fetchImpl,
    });
    assert.equal(upsertNarrator.data.ok, true);
    assert.deepEqual(upsertNarrator.data.written, ['project', 'board']);
    assert.equal(backend.project.voiceCast.length, 1);
    assert.equal(backend.boards.board_cast.voiceCast.length, 1);

    await executor.runSingleTool({
      toolName: 'tts_upsert_cast_voice',
      args: { projectId: 'proj_cast', roleName: '男主', voiceId: 'hero-v', speed: 0.95 },
      sessionId: 'sess_cast',
      outDir,
      providerConfig: {},
      ffmpegInfo: { ok: false },
      fetchImpl,
    });
    // 同角色再次 upsert 必须按 roleName 命中更新，而不是新增重复项
    await executor.runSingleTool({
      toolName: 'tts_upsert_cast_voice',
      args: { projectId: 'proj_cast', roleName: '旁白', voiceId: 'narrator-v2', speed: 1.2 },
      sessionId: 'sess_cast',
      outDir,
      providerConfig: {},
      ffmpegInfo: { ok: false },
      fetchImpl,
    });
    assert.equal(backend.project.voiceCast.length, 2);
    const narrator = backend.project.voiceCast.find((x) => x.roleName === '旁白');
    assert.equal(narrator.voiceId, 'narrator-v2');

    const listed = await executor.runSingleTool({
      toolName: 'tts_list_cast',
      args: { projectId: 'proj_cast' },
      sessionId: 'sess_cast',
      outDir,
      providerConfig: {},
      ffmpegInfo: { ok: false },
      fetchImpl,
    });
    assert.equal(listed.data.voiceCast.length, 2);
    assert.equal(listed.data.source, 'project');
    assert.equal(listed.data.audioMode, 'tts_override');

    const preview = await executor.runSingleTool({
      toolName: 'tts_preview_voice',
      args: { projectId: 'proj_cast', roleName: '旁白', text: '这是旁白试听文本。' },
      sessionId: 'sess_cast',
      outDir,
      providerConfig: {},
      ffmpegInfo: { ok: false },
      fetchImpl,
    });
    assert.equal(preview.data.ok, true);
    assert.ok(fs.existsSync(preview.data.audioPath), 'preview 必须返回真实音频路径');
    assert.ok(fs.statSync(preview.data.audioPath).size > 256);
    assert.equal(preview.data.voiceId, 'narrator-v2');
    assert.equal(fetchCalls.at(-1).body.voice, 'narrator-v2');
    assert.equal(fetchCalls.at(-1).body.input, '这是旁白试听文本。');

    const synth = await executor.runSingleTool({
      toolName: 'tts_synthesize_shot',
      args: {
        projectId: 'proj_cast',
        shots: [
          { shotNo: 1, speaker: '旁白', narration: '第一镜旁白口播' },
          { shotNo: 2, speaker: '男主', narration: '第二镜男主口播' },
          { shotNo: 3, speaker: '路人', narration: '第三镜路人默认口播' },
        ],
      },
      sessionId: 'sess_cast',
      outDir,
      providerConfig: {},
      ffmpegInfo: { ok: false },
      fetchImpl,
    });
    assert.equal(synth.data.ok, true);
    assert.equal(synth.data.tracks.length, 3);
    assert.equal(synth.data.castMatched, 2);
    assert.equal(synth.data.tracks[0].voiceId, 'narrator-v2');
    assert.equal(synth.data.tracks[1].voiceId, 'hero-v');
    assert.equal(synth.data.tracks[2].voiceId, 'provider-default');
    assert.ok(synth.data.totalDurationSec > 0);
    for (const track of synth.data.tracks) {
      assert.ok(fs.existsSync(track.audioPath));
    }
    assert.doesNotMatch(JSON.stringify({ preview: preview.data, synth: synth.data }), /sk-tool-secret/, '工具返回值绝不能携带密钥');
  } finally {
    cleanup(dir);
  }
});

test('模块一 10. 工具层远端 TTS 失败同样不静默降级', async () => {
  const backend = createCastBackend();
  const dir = makeTmp();
  try {
    const executor = agentTools.createAgentToolExecutor({
      getProviderConfig: () => ({
        ttsProtocol: 'openai_tts',
        ttsBaseUrl: 'https://mock-tts.local/v1',
        ttsApiKey: 'sk-tool-secret',
        ttsModel: 'tts-1',
      }),
      commandBus: backend.bus,
      onAgentEvent: () => {},
    });
    await assert.rejects(
      executor.runSingleTool({
        toolName: 'tts_preview_voice',
        args: { projectId: 'proj_cast', voiceId: 'v1', text: '失败试听' },
        sessionId: 'sess_cast',
        outDir: path.join(dir, 'out'),
        providerConfig: {},
        ffmpegInfo: { ok: false },
        fetchImpl: async () => audioResponse('{"message":"quota exceeded"}', 429, ''),
        // 工具没有 sapiImpl 注入点，但若错误被吞掉会表现为 resolve 而不是 reject
      }),
      (err) => {
        assert.equal(err.name, 'TtsProviderError');
        assert.equal(err.status, 429);
        assert.equal(err.retryable, true);
        return true;
      },
    );
  } finally {
    cleanup(dir);
  }
});
