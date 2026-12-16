'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

const configStore = require('../electron/services/config-store.cjs');
const acpRegistry = require('../electron/services/acp-registry.cjs');
const acpClient = require('../electron/services/acp-client.cjs');
const { createAcpMcpBridge } = require('../electron/services/acp-mcp-bridge.cjs');
const modelCapabilities = require('../electron/services/model-capabilities.cjs');
const quotaProbe = require('../electron/services/quota-probe.cjs');
const usageLedger = require('../electron/services/usage-ledger.cjs');
const llmClient = require('../electron/services/llm-client.cjs');
const bgmSynth = require('../electron/services/bgm-synth.cjs');
const ffmpegComposer = require('../electron/services/ffmpeg-composer.cjs');
const ffmpegFinder = require('../electron/services/ffmpeg-finder.cjs');

const ROOT = path.resolve(__dirname, '..');

function makeTmp(prefix = 'zaowu-upg-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const mockCodec = {
  isAvailable: () => true,
  encrypt: (s) => `ENC:${Buffer.from(s, 'utf8').toString('base64')}`,
  decrypt: (c) => Buffer.from(String(c).replace(/^ENC:/, ''), 'base64').toString('utf8'),
};

test('U01: config-store 多服务商独立存储、老配置自动迁移及幽灵模型清除并恢复旧 tts 槽位', () => {
  const dir = makeTmp('zaowu-u01-');
  const cfgPath = path.join(dir, 'config.json');
  try {
    // 写入含老式单 provider、旧 tts 槽位、thinkingDepth 与幽灵网页反代模型的遗留配置
    fs.writeFileSync(cfgPath, JSON.stringify({
      provider: {
        baseUrl: 'https://api.deepseek.com/v1',
        apiProtocol: 'openai_chat',
        encryptedKey: mockCodec.encrypt('sk-legacy-deepseek-9999'),
        keyHint: 'sk-l••••9999',
      },
      slots: {
        llm: 'deepseek-chat',
        workerLlm: 'deepseek-v4.1-flash',
        image: 'gemini-web-imagen',
        video: 'google-flow-veo-3',
        tts: 'edge-tts-free',
      },
      cachedModels: [
        { id: 'deepseek-chat', kind: 'llm' },
        { id: 'google-flow-veo-3', kind: 'video' },
      ],
      uiPrefs: {
        agentPrefs: { thinkingDepth: 'deep', thinkingDisplay: 'expanded', permissionMode: 'auto' },
      },
    }), 'utf8');

    const loaded = configStore.loadRawConfig(cfgPath);
    assert.equal(loaded.providers.deepseek.enabled, true);
    assert.equal(loaded.slotBindings.llm.providerId, 'deepseek');
    assert.equal(loaded.slotBindings.llm.modelId, 'deepseek-chat');
    assert.equal(loaded.slotBindings.image.modelId, '', '幽灵模型 gemini-web-imagen 必须被清除');
    assert.equal(loaded.slotBindings.video.modelId, '', '幽灵模型 google-flow-veo-3 必须被清除');
    assert.equal(loaded.slotBindings.tts.modelId, 'edge-tts-free', '旧 slots.tts 必须迁移回 tts 槽位');
    assert.equal(loaded.slotBindings.tts.providerId, '', '旧免费 TTS 不得误绑定到 LLM 服务商');
    assert.equal(loaded.slotBindings.tts.speed, 1);
    assert.equal(loaded.uiPrefs.agentPrefs.thinkingDepth, undefined, 'thinkingDepth 旧字段必须清除');

    const pub = configStore.toPublicState(loaded, true);
    assert.equal(pub.slots.tts, 'edge-tts-free');
    assert.equal(pub.slotBindings.tts.modelId, 'edge-tts-free');
    assert.equal(pub.ttsProtocolCatalog.length, 4);
    assert.equal(pub.providers.deepseek.hasSavedKey, true);
    assert.equal(pub.providers.openrouter.hasSavedKey, false);

    // 写入第二个服务商（openrouter）且切换主大脑，绝不能覆盖 deepseek 密钥
    configStore.saveConfigPatch(cfgPath, {
      upsertProvider: {
        id: 'openrouter',
        enabled: true,
        apiKey: 'sk-or-v1-abc12345',
        baseUrl: 'https://openrouter.ai/api/v1',
      },
      slotBindings: {
        llm: { providerId: 'openrouter', modelId: 'anthropic/claude-3.7-sonnet', thoughtLevel: 'medium' },
      },
    }, mockCodec);

    assert.equal(configStore.resolveRawKey(cfgPath, '', mockCodec, 'deepseek'), 'sk-legacy-deepseek-9999');
    assert.equal(configStore.resolveRawKey(cfgPath, '', mockCodec, 'openrouter'), 'sk-or-v1-abc12345');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('U02: acp-registry 兼容 Windows .ps1/.cmd 包装脚本真实可执行体解析', () => {
  const dir = makeTmp('zaowu-u02-');
  try {
    const binDir = path.join(dir, 'node_modules', '.bin');
    const targetDir = path.join(dir, 'node_modules', 'opencode-windows-x64', 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(targetDir, { recursive: true });

    const realExe = path.join(targetDir, 'opencode.exe');
    fs.writeFileSync(realExe, 'MZ', 'utf8');
    const ps1Path = path.join(binDir, 'opencode.ps1');
    fs.writeFileSync(ps1Path, '& "$basedir/../../node_modules/opencode-windows-x64/bin/opencode.exe" $args\n', 'utf8');
    // 同目录写法测试
    const ps1Local = path.join(binDir, 'opencode-local.ps1');
    fs.writeFileSync(ps1Local, '& "$basedir/../opencode-windows-x64/bin/opencode.exe" $args\n', 'utf8');

    const resolved = acpRegistry.resolvePs1Target(ps1Local);
    assert.equal(path.normalize(resolved.command), path.normalize(realExe));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('U03: acp-mcp-bridge 本地 HTTP MCP 鉴权与 tools/list + tools/call 闭环', async () => {
  const calls = [];
  const bridge = createAcpMcpBridge({
    tools: [
      {
        name: 'inspect_workspace',
        description: '查看当前工作区',
        parameters: { type: 'object', properties: { detail: { type: 'boolean' } } },
      },
    ],
    executeTool: async (name, args) => {
      calls.push({ name, args });
      return { ok: true, workspace: 'demo', detail: Boolean(args.detail) };
    },
  });

  const info = await bridge.start();
  try {
    assert.ok(info.url.startsWith('http://127.0.0.1:'));
    assert.ok(bridge.token && bridge.token.length >= 32);

    // 1. 未带 Bearer Token 必须拒绝 401
    const unauthRes = await fetch(info.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(unauthRes.status, 401);

    // 2. initialize -> tools/list -> tools/call
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bridge.token}`,
    };
    const initRes = await fetch(info.url, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
    });
    assert.equal(initRes.status, 200);
    const initJson = await initRes.json();
    assert.equal(initJson.result.serverInfo.name, 'zaowu-mcp-bridge');

    const listRes = await fetch(info.url, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    const listJson = await listRes.json();
    assert.equal(listJson.result.tools.length, 1);
    assert.equal(listJson.result.tools[0].name, 'inspect_workspace');

    const callRes = await fetch(info.url, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'inspect_workspace', arguments: { detail: true } },
      }),
    });
    const callJson = await callRes.json();
    assert.equal(callJson.result.isError, false);
    const parsedOut = JSON.parse(callJson.result.content[0].text);
    assert.equal(parsedOut.detail, true);
    assert.equal(calls.length, 1);
  } finally {
    await bridge.stop();
  }
});

test('U04: acp-client 真实 stdio JSON-RPC 握手、thought_level 探测与流式增量', async () => {
  const dir = makeTmp('zaowu-u04-');
  try {
    const mockAgentJs = path.join(dir, 'mock-acp-agent.cjs');
    fs.writeFileSync(mockAgentJs, [
      "const readline = require('readline');",
      'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
      'function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }',
      "rl.on('line', (line) => {",
      '  if (!line.trim()) return;',
      '  const msg = JSON.parse(line);',
      "  if (msg.method === 'initialize') {",
      '    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "mock-acp", version: "1.0.0" }, agentCapabilities: { mcpCapabilities: { http: true } } } });',
      "  } else if (msg.method === 'session/new') {",
      '    send({ jsonrpc: "2.0", id: msg.id, result: {',
      '      sessionId: "sess_mock_1",',
      '      configOptions: [',
      '        { id: "model", category: "model", currentValue: "opencode/deepseek-v4.1-flash-free", options: [{ value: "opencode/deepseek-v4.1-flash-free", name: "DeepSeek V4.1 Flash Free" }] },',
      '        { id: "effort", category: "thought_level", name: "Reasoning Effort", currentValue: "default", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }, { value: "max", name: "Max" }, { value: "default", name: "Default" }] }',
      '      ]',
      '    } });',
      "  } else if (msg.method === 'session/set_config_option') {",
      '    send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [{ id: "effort", category: "thought_level", currentValue: msg.params.value, options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }, { value: "max", name: "Max" }, { value: "default", name: "Default" }] }] } });',
      "  } else if (msg.method === 'session/prompt') {",
      '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess_mock_1", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "正在思考..." } } } });',
      '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess_mock_1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "你好，ACP 已就绪" } } } });',
      '    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });',
      '  }',
      '});',
    ].join('\n'), 'utf8');

    const probe = await acpClient.probeSessionCapabilities({
      binaryPath: process.execPath,
      args: [mockAgentJs],
      cwd: os.tmpdir(),
      modelId: 'opencode/deepseek-v4.1-flash-free',
    });
    assert.equal(probe.ok, true);
    assert.equal(probe.thoughtLevel.supported, true);
    assert.equal(probe.thoughtLevel.configId, 'effort');
    assert.deepEqual(probe.thoughtLevel.options.map((o) => o.value), ['low', 'high', 'max', 'default']);

    const deltas = [];
    const runRes = await acpClient.runAcpPrompt({
      binaryPath: process.execPath,
      args: [mockAgentJs],
      cwd: os.tmpdir(),
      modelId: 'opencode/deepseek-v4.1-flash-free',
      thoughtLevel: 'high',
      thoughtConfigId: 'effort',
      userPrompt: '打个招呼',
      onStreamDelta: (ev) => deltas.push(ev),
    });
    assert.equal(runRes.cleanText, '你好，ACP 已就绪');
    assert.equal(runRes.reasoning, '正在思考...');
    assert.ok(deltas.some((d) => d.type === 'thinking') && deltas.some((d) => d.type === 'text'));
  } finally {
    acpClient.closeAllConnections();
    await new Promise((r) => setTimeout(r, 120));
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }); } catch {}
  }
});

test('U05: model-capabilities 与 llm-client 思考参数遇 400 自动剥离重试与账本自动记账', async () => {
  const dir = makeTmp('zaowu-u05-');
  const seenBodies = [];
  let unsupportedTriggered = false;

  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const json = JSON.parse(raw || '{}');
      seenBodies.push(json);
      if (json.reasoning_effort !== undefined) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Unknown parameter: reasoning_effort' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: json.model,
        choices: [{ message: { content: '自动剥离后响应成功' } }],
        usage: { prompt_tokens: 120, completion_tokens: 45 },
      }));
    });
  });

  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const port = srv.address().port;
    // 未探测到支持的普通模型返回 null / 不支持
    const noThought = await modelCapabilities.probeModelCapabilities({
      provider: { id: 'deepseek', type: 'api' },
      modelId: 'deepseek-chat',
    });
    assert.equal(noThought.supported, false);

    // 推理模型真实返回选项
    const oaiSpec = await modelCapabilities.probeModelCapabilities({
      provider: { id: 'openai', type: 'api' },
      modelId: 'o3-mini',
    });
    assert.equal(oaiSpec.supported, true);
    assert.equal(oaiSpec.configId, 'reasoning_effort');

    // llm-client 传 thoughtLevel=high 遇到 400 自动剥离重试并记录 usage-ledger
    const llmRes = await llmClient.callChatCompletion({
      providerId: 'openai',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: 'sk-test',
      model: 'o3-mini',
      thoughtLevel: 'high',
      systemPrompt: 'sys',
      userPrompt: 'hi',
      userDataDir: dir,
      onThoughtUnsupported: () => { unsupportedTriggered = true; },
    });
    assert.equal(llmRes.cleanText, '自动剥离后响应成功');
    assert.equal(seenBodies.length, 2, '第一次带 reasoning_effort 报 400 后应自动剥离重试一次');
    assert.equal(seenBodies[0].reasoning_effort, 'high');
    assert.equal(seenBodies[1].reasoning_effort, undefined);
    assert.equal(unsupportedTriggered, true);

    const summary = usageLedger.getUsageSummary(dir, { providerId: 'openai' });
    assert.equal(summary.today.inputTokens, 120);
    assert.equal(summary.today.outputTokens, 45);
    assert.equal(summary.today.requests, 1);
  } finally {
    await new Promise((r) => srv.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('U06: quota-probe 双轨余额查询与本地账本统计', async () => {
  const dir = makeTmp('zaowu-u06-');
  try {
    usageLedger.recordUsage(dir, { providerId: 'deepseek', modelId: 'deepseek-chat', inputTokens: 500, outputTokens: 200 });
    usageLedger.recordUsage(dir, { providerId: 'volcengine', modelId: 'seedream-3', imageCount: 3, videoSeconds: 5, videoCount: 1 });

    const dsRes = await quotaProbe.probeProviderQuota({
      provider: { id: 'deepseek', type: 'api', baseUrl: 'https://api.deepseek.com/v1' },
      apiKey: 'sk-ds',
      userDataDir: dir,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          is_available: true,
          balance_infos: [{ currency: 'CNY', total_balance: '42.50' }],
        }),
      }),
    });
    assert.equal(dsRes.ok, true);
    assert.equal(dsRes.supported, true);
    assert.equal(dsRes.currency, 'CNY');
    assert.equal(dsRes.balance, 42.5);
    assert.equal(dsRes.usageSummary.month.inputTokens, 500);

    const mediaSummary = usageLedger.getUsageSummary(dir, { providerId: 'volcengine' });
    assert.equal(mediaSummary.today.imageCount, 3);
    assert.equal(mediaSummary.today.videoSeconds, 5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('U07: bgm-synth 程序化多轨 BGM 合成真实非静音立体声 WAV，ffmpeg-composer 支持 bgm_only 无旁白无强制白条字幕', async (t) => {
  const dir = makeTmp('zaowu-u07-');
  try {
    const bgmOut = path.join(dir, 'theme_bgm.wav');
    const bgmRes = await bgmSynth.synthesizeProceduralBgm({
      outWavPath: bgmOut,
      bpm: 126,
      durationSec: 4,
      style: 'tech_pulse',
      beatDrops: [2.0],
    });
    assert.equal(bgmRes.ok, true);
    assert.equal(fs.existsSync(bgmOut), true);
    const wavBuf = fs.readFileSync(bgmOut);
    assert.equal(wavBuf.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(wavBuf.subarray(8, 12).toString('ascii'), 'WAVE');
    // 计算 PCM 峰值确保真实非静音
    let peak = 0;
    for (let i = 44; i + 1 < wavBuf.length; i += 2) {
      const sample = Math.abs(wavBuf.readInt16LE(i));
      if (sample > peak) peak = sample;
    }
    assert.ok(peak > 3000, `程序化 BGM 应具备清晰振幅，实际 peak=${peak}`);

    const ff = ffmpegFinder.detectFfmpeg('');
    if (!ff.ok || !ff.ffmpegPath || !ff.ffprobePath) {
      t.skip('缺少 FFmpeg，跳过 bgm_only 成片实测');
      return;
    }

    assert.equal(ffmpegComposer.resolveAudioMode({ bgmPath: bgmOut }), 'bgm_only');
    const clipPath = path.join(dir, 'clip.mp4');
    execFileSync(
      ff.ffmpegPath,
      ['-y', '-f', 'lavfi', '-i', 'color=c=#1b2b34:s=1280x720:d=2:r=24', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clipPath],
      { stdio: 'ignore', timeout: 15000 },
    );
    const composed = await ffmpegComposer.composeFilm({
      ffmpegPath: ff.ffmpegPath,
      projectTitle: '无口播BGM动效短片',
      shots: [{ shotNo: 1, durationSec: 2, visualPrompt: '动效演示' }],
      videoClips: [{ shotNo: 1, shotIndex: 0, path: clipPath }],
      bgmPath: bgmOut,
      audioMode: 'bgm_only',
      outDir: path.join(dir, 'out'),
      aspectRatio: '16:9',
    });
    assert.equal(composed.ok, true);
    assert.equal(composed.audioMode, 'bgm_only');
    const probeJson = JSON.parse(execFileSync(
      ff.ffprobePath,
      ['-v', 'error', '-show_streams', '-of', 'json', composed.mp4Path],
      { encoding: 'utf8' },
    ));
    assert.ok(probeJson.streams.some((s) => s.codec_type === 'video' && s.width === 1920 && s.height === 1080));
    assert.ok(probeJson.streams.some((s) => s.codec_type === 'audio' && s.codec_name === 'aac'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('U08: docs/product-philosophy.md、README.md 与零 CC Switch/喜鹊/Cookie反代安全清理门禁', () => {
  const philo = fs.readFileSync(path.join(ROOT, 'docs/product-philosophy.md'), 'utf8');
  assert.match(philo, /把流程交还造物，把时间还给创意/);
  assert.match(philo, /反注意力内耗/);
  assert.match(philo, /反工作流绑架/);
  assert.match(philo, /替高阶玩家减负/);

  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /白盒视频产线（Video CI\/CD）|把团队内容流程写成明文/);

  const cliBridgeSrc = fs.readFileSync(path.join(ROOT, 'electron/services/cli-bridge.cjs'), 'utf8');
  const cliBridgeCode = cliBridgeSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(cliBridgeCode, /magpie|cc-switch|cc_switch|caller-keys|gateway\.json/i, 'cli-bridge.cjs 可执行代码中严禁残留 CC Switch / 喜鹊反代逻辑');
  const webBridgeSrc = fs.readFileSync(path.join(ROOT, 'electron/services/web-member-bridge.cjs'), 'utf8');
  const webBridgeCode = webBridgeSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(webBridgeCode, /BrowserWindow|will-download|cookieHeader/i, 'web-member-bridge.cjs 可执行代码中严禁残留网页抓取/Cookie 存储逻辑');
});

test('U09: agent-orchestrator 主大脑遇到 429 时自动故障转移到 fallbackLlm', async () => {
  const { createAgentOrchestrator } = require('../electron/services/agent-orchestrator.cjs');
  const dir = makeTmp('zaowu-u09-');
  const calledModels = [];
  try {
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        providerId: 'deepseek',
        baseUrl: 'http://127.0.0.1:9999/v1',
        apiKey: 'sk-main',
        llmModel: 'deepseek-chat',
        apiProtocol: 'openai_chat',
        fallbackLlm: {
          providerId: 'openrouter',
          baseUrl: 'http://127.0.0.1:9999/fallback/v1',
          apiKey: 'sk-fallback',
          modelId: 'deepseek/deepseek-chat-v3:free',
          apiProtocol: 'openai_chat',
        },
        userDataDir: dir,
      }),
      getOutputBaseDir: () => dir,
      getUserWorkflowsDir: () => dir,
      getExtensionsDir: () => dir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all' } }),
    });

    const res = await orch.runAgentTurn({
      sessionId: 'sess_u09',
      userMessage: '简短确认备用大脑故障转移',
      fetchImpl: async (url, opts) => {
        const body = JSON.parse(opts.body || '{}');
        calledModels.push({ url: String(url), model: body.model });
        if (!String(url).includes('/fallback/')) {
          return new Response(JSON.stringify({ error: { message: 'rate limit exceeded' } }), {
            status: 429,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({
          model: body.model,
          choices: [{ message: { content: '已由备用大脑完成响应。' } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });
    assert.equal(res.modeUsed, 'live');
    assert.match(res.reply, /备用大脑/);
    assert.ok(calledModels.some((c) => c.model === 'deepseek-chat'));
    assert.ok(calledModels.some((c) => c.model === 'deepseek/deepseek-chat-v3:free'));

    // 补充验证：遇到 Free usage limit reached 文案也应触发故障转移
    const calledOnLimit = [];
    const resLimit = await orch.runAgentTurn({
      sessionId: 'sess_u09_limit',
      userMessage: '免费限额自动切备用大脑',
      fetchImpl: async (url, opts) => {
        const body = JSON.parse(opts.body || '{}');
        calledOnLimit.push(body.model);
        if (!String(url).includes('/fallback/')) {
          return new Response(JSON.stringify({ error: { message: 'Free usage limit reached. Connect a provider.' } }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({
          model: body.model,
          choices: [{ message: { content: '限额已切换至备用大脑。' } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });
    assert.equal(resLimit.modeUsed, 'live');
    assert.ok(calledOnLimit.includes('deepseek-chat'));
    assert.ok(calledOnLimit.includes('deepseek/deepseek-chat-v3:free'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('U10: acp-client 工具执行或审批等待耗时超过 idle 阈值时持续心跳续期不误杀，且总上限 maxTotalMs 生效', async () => {
  const dir = makeTmp('zaowu-u10-');
  try {
    const mockAgentJs = path.join(dir, 'mock-slow-mcp-acp.cjs');
    fs.writeFileSync(mockAgentJs, [
      "const readline = require('readline');",
      'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
      'let mcpSpec = null;',
      'function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }',
      'async function callSlowMcpTool(delayMs) {',
      '  const headers = { "Content-Type": "application/json" };',
      '  for (const h of (mcpSpec.headers || [])) headers[h.name] = h.value;',
      '  const resp = await fetch(mcpSpec.url, {',
      '    method: "POST",',
      '    headers,',
      '    body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/call", params: { name: "slow_approval_tool", arguments: { delayMs } } }),',
      '  });',
      '  return resp.json();',
      '}',
      "rl.on('line', async (line) => {",
      '  if (!line.trim()) return;',
      '  const msg = JSON.parse(line);',
      "  if (msg.method === 'initialize') {",
      '    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "mock-slow-acp", version: "1.0.0" }, agentCapabilities: { mcpCapabilities: { http: true } } } });',
      "  } else if (msg.method === 'session/new') {",
      '    mcpSpec = (msg.params && msg.params.mcpServers && msg.params.mcpServers[0]) || null;',
      '    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess_slow_1", configOptions: [] } });',
      "  } else if (msg.method === 'session/prompt') {",
      '    const text = (msg.params && msg.params.prompt && msg.params.prompt[0] && msg.params.prompt[0].text) || "";',
      '    const m = /DELAY=(\\d+)/.exec(text);',
      '    const delayMs = m ? Number(m[1]) : 3000;',
      '    const toolJson = await callSlowMcpTool(delayMs);',
      '    const toolOut = (toolJson.result && toolJson.result.content && toolJson.result.content[0] && toolJson.result.content[0].text) || "";',
      '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess_slow_1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "工具已完成:" + toolOut } } } });',
      '    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });',
      '  }',
      '});',
    ].join('\n'), 'utf8');

    const tools = [{
      name: 'slow_approval_tool',
      description: '模拟等待用户审批或长耗时渲染',
      parameters: { type: 'object', properties: { delayMs: { type: 'number' } } },
    }];

    // 1. 工具执行 3200ms > promptIdleTimeoutMs (2200ms)，依靠每 400ms 心跳续期顺利完成不超时
    const okRes = await acpClient.runAcpPrompt({
      binaryPath: process.execPath,
      args: [mockAgentJs],
      cwd: os.tmpdir(),
      userPrompt: 'DELAY=3200',
      tools,
      executeTool: async (_name, args) => {
        await new Promise((r) => setTimeout(r, Number(args?.delayMs) || 3200));
        return { ok: true, waited: Number(args?.delayMs) || 3200 };
      },
      promptIdleTimeoutMs: 2200,
      toolKeepaliveIntervalMs: 400,
      maxTotalMs: 15000,
    });
    assert.match(okRes.cleanText, /工具已完成/);
    assert.equal(okRes.executedMcpTools.length, 1);
    assert.equal(okRes.executedMcpTools[0].ok, true);

    // 2. 总时长上限 maxTotalMs (2600ms) 仍有效，不会因心跳而无限挂起
    await assert.rejects(
      () => acpClient.runAcpPrompt({
        binaryPath: process.execPath,
        args: [mockAgentJs],
        cwd: os.tmpdir(),
        userPrompt: 'DELAY=4500',
        tools,
        executeTool: async (_name, args) => {
          await new Promise((r) => setTimeout(r, Number(args?.delayMs) || 4500));
          return { ok: true };
        },
        promptIdleTimeoutMs: 2200,
        toolKeepaliveIntervalMs: 400,
        maxTotalMs: 2600,
      }),
      /总时长超过上限/,
    );
  } finally {
    acpClient.closeAllConnections();
    await new Promise((r) => setTimeout(r, 120));
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }); } catch {}
  }
});
