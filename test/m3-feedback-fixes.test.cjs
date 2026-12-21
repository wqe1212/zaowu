'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { EventEmitter } = require('events');

const workflowRunner = require('../electron/services/workflow-runner.cjs');
const modelHub = require('../electron/services/model-hub.cjs');
const cliBridge = require('../electron/services/cli-subscription-bridge.cjs');
const configStore = require('../electron/services/config-store.cjs');
const architectDirector = require('../electron/services/architect-director.cjs');
const ffmpegFinder = require('../electron/services/ffmpeg-finder.cjs');
const { requireFfmpeg } = require('./helpers/ffmpeg-test-env.cjs');
const ttsEngine = require('../electron/services/tts-engine.cjs');
const ffmpegComposer = require('../electron/services/ffmpeg-composer.cjs');
const sopRepo = require('../electron/services/sop-repo.cjs');
const infiniteBoardRepo = require('../electron/services/infinite-board-repo.cjs');
const { normalizeShotsList } = require('../shared/shot-normalizer.cjs');
const { createRunHistoryStore } = require('../electron/services/run-history-store.cjs');
const { createM2CommandHandlers } = require('../electron/services/command-handlers.cjs');
const { createCommandBus } = require('../electron/services/command-bus.cjs');
const { createAgentOrchestrator, getAgentToolsCatalog } = require('../electron/services/agent-orchestrator.cjs');

test('1. sanitizeUiText 脱敏沙盒路径并解析 Markdown 表格与加粗', async () => {
  const modUrl = pathToFileURL(path.resolve(__dirname, '../src/utils/markdown-sanitize.js')).href;
  const { sanitizeUiText, parseMarkdownBlocks, tokenizeInlineMarkdown } = await import(modUrl);

  const raw = [
    '**二、卡点 A：口播文案**',
    '',
    '| 镜号 | 时间 | 口播 |',
    '|---|---|---|',
    '| 01 | 0–3.2s | 一个人，也能跑完整条片子。 |',
    '',
    '- **A 深色科技胶片**：`…\\outputs\\agent-turn_mwoy0w20_hw8p\\style_A_dark_cinema.png`',
    '- **C 暖色手作质感**：`C:\\Users\\example\\AppData\\Roaming\\造物 ZaoWu\\outputs\\agent-turn_mwoy0w20_hw8p\\style_C_warm_paper.png`',
    '口播稿存档：`deliverables\\zaowu_promo_vo_v1.md`。',
  ].join('\n');

  const cleaned = sanitizeUiText(raw);
  assert.ok(!cleaned.includes('agent-turn_mwoy0w20_hw8p'), '不能暴露内部 agent-turn 目录');
  assert.ok(!cleaned.includes('AppData'), '不能暴露本机用户系统目录');
  assert.ok(cleaned.includes('`style_A_dark_cinema.png`'));
  assert.ok(cleaned.includes('`style_C_warm_paper.png`'));
  assert.ok(cleaned.includes('`zaowu_promo_vo_v1.md`'));

  const blocks = parseMarkdownBlocks(cleaned);
  assert.ok(blocks.some((b) => b.type === 'table' && b.headers.length === 3 && b.rows[0][2].includes('一个人')));
  assert.ok(blocks.some((b) => b.type === 'ul' && b.items.length === 2));

  const inline = tokenizeInlineMarkdown('请看 **加粗标题** 与 `zaowu_promo_vo_v1.md`');
  assert.deepEqual(
    inline.map((t) => `${t.type}:${t.value}`),
    ['text:请看 ', 'bold:加粗标题', 'text: 与 ', 'code:zaowu_promo_vo_v1.md'],
  );
});

test('2. 人工审核节点 100% 透传上游分镜与口播（不再落入内置默认模板）', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-review-pass-'));
  const sop = {
    schemaVersion: '1.0',
    meta: { id: 'custom-promo', name: '开源宣传片' },
    inputs: [{ key: 'topic', label: '主题', type: 'text', defaultValue: '造物 ZaoWu 宣传片' }],
    nodes: [
      { id: 'n1', title: '01 入口', kind: 'input', slot: 'none', outputSchema: [{ key: 'summary', label: '摘要', type: 'string' }] },
      { id: 'n4', title: '04 逐镜口播文案与字幕稿', kind: 'llm', slot: 'llm', outputSchema: [{ key: 'shots', label: '分镜', type: 'array' }, { key: 'voScript', label: '口播', type: 'string' }] },
      { id: 'n5', title: '05 【人工卡点 A】口播内容审核', kind: 'review', slot: 'none', requiresReview: true, outputSchema: [{ key: 'approved', label: '通过', type: 'boolean' }] },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n4', edgeType: 'flow' },
      { id: 'e2', source: 'n4', target: 'n5', edgeType: 'flow' },
      { id: 'e3', source: 'n5', target: 'n4', edgeType: 'reject', maxRetries: 3 },
    ],
  };

  let reviewSeen = null;
  let capturedPrompts = [];
  const run = workflowRunner.startWorkflowRun({
    runId: 'run_test_review',
    sop,
    inputs: { topic: '开源产品造物 ZaoWu', durationSec: '18' },
    providerConfig: { baseUrl: 'https://mock.local/v1', llmModel: 'mock-llm', apiKey: 'k' },
    outputBaseDir: tmpDir,
    onEvent: (ev) => {
      if (ev.type === 'node:waiting_review') {
        reviewSeen = ev.output;
        if (capturedPrompts.length === 1) {
          // 第一次停在卡点：模拟站长驳回要求超过90秒
          run.resumeReview({
            __rejected: true,
            targetNodeId: 'n4',
            reviewNote: '对白和文案过于简单，整体成片应该是超过90秒的，并且详细说明了造物的优势',
          });
        } else {
          // 第二次返工后通过
          run.resumeReview(ev.output);
        }
      }
    },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      const userMsg = body.messages.find((m) => m.role === 'user')?.content || '';
      capturedPrompts.push(userMsg);
      const isSecond = capturedPrompts.length > 1;
      return new Response(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              shots: isSecond
                ? [{ shotNo: 1, timecode: '00:00–00:15', narration: '扩展至90秒的详细优势介绍' }]
                : [{ shotNo: 1, timecode: '00:00–00:03', narration: '初版极简口播' }],
              voScript: isSecond ? '超过90秒的完整详尽版口播' : '初版口播',
            }),
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  const finalRes = await run.promise;
  assert.equal(finalRes.ok, true);
  assert.ok(reviewSeen, '应该触发人工审核卡点');
  assert.ok(!reviewSeen.acts && !reviewSeen.endingLine, '绝不能再掉进内置默认模板字段');
  assert.equal(reviewSeen.voScript, '超过90秒的完整详尽版口播');
  assert.equal(capturedPrompts.length, 2, '驳回后应重新执行 n4');
  assert.ok(capturedPrompts[1].includes('超过90秒'), '驳回修改意见应强注入到目标节点 Prompt');
  assert.ok(capturedPrompts[1].includes('"durationSec": "90"'), '驳回中提及超过90秒应自动同步更新 durationSec');
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('3. 网络闪断 fetch failed 自动指数退避重试 + 单步本地保底恢复 (forceLocalNodeIds)', async () => {
  let callCount = 0;
  const retryRes = await workflowRunner.callChatCompletion({
    baseUrl: 'https://mock.local/v1',
    apiKey: 'test',
    model: 'deepseek-v4.1-flash',
    apiProtocol: 'openai_chat',
    systemPrompt: 'sys',
    userPrompt: 'hi',
    expectJson: false,
    preferStream: false,
    fetchImpl: async () => {
      callCount++;
      if (callCount === 1) throw new TypeError('fetch failed');
      return new Response(JSON.stringify({
        choices: [{ message: { content: '重试后成功' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  assert.equal(callCount, 2);
  assert.equal(retryRes.content, '重试后成功');

  // 单步强制本地保底续跑
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-local-recover-'));
  const sop = {
    schemaVersion: '1.0',
    meta: { id: 'recover-test', name: '恢复测试' },
    inputs: [{ key: 'topic', label: '主题', type: 'text', defaultValue: '造物 ZaoWu' }],
    nodes: [
      { id: 'n1', title: '入口', kind: 'input', slot: 'none', outputSchema: [{ key: 'summary', label: '摘要', type: 'string' }] },
      { id: 'n3', title: '03 真实卖点提炼', kind: 'llm', slot: 'llm', outputSchema: [{ key: 'sellingPoints', label: '卖点', type: 'array' }, { key: 'storyline', label: '主线', type: 'string' }] },
    ],
    edges: [{ id: 'e1', source: 'n1', target: 'n3', edgeType: 'flow' }],
  };
  let fetchCalled = false;
  const run = workflowRunner.startWorkflowRun({
    runId: 'run_force_local',
    sop,
    startFromNodeId: 'n3',
    initialContext: { n1: { summary: '已有上游摘要' } },
    forceLocalNodeIds: ['n3'],
    nodePromptOverrides: { n3: '重点讲清开源定位' },
    providerConfig: { baseUrl: 'https://mock.local/v1', llmModel: 'deepseek-v4.1-flash', apiKey: 'k' },
    outputBaseDir: tmpDir,
    fetchImpl: async () => {
      fetchCalled = true;
      throw new Error('不应请求远端');
    },
  });
  const res = await run.promise;
  assert.equal(res.ok, true);
  assert.equal(fetchCalled, false, 'forceLocalNodeIds 应跳过远端请求直接使用本地保底引擎');
  assert.ok(Array.isArray(res.context.n3.sellingPoints) && res.context.n3.sellingPoints.length > 0);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('4. Agent 多风格 render_poster_png 与 workspace_file_write 产物累积不覆盖', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-agent-multi-'));
  let round = 0;
  const orchestrator = createAgentOrchestrator({
    getProviderConfig: () => ({ baseUrl: 'https://mock.local/v1', llmModel: 'deepseek-v4.1-flash', apiKey: 'k' }),
    getOutputBaseDir: () => tmpDir,
    getUserWorkflowsDir: () => tmpDir,
    getExtensionsDir: () => tmpDir,
    getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all' } }),
    renderHtmlToPng: async (_html, outPath) => {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, Buffer.from([137, 80, 78, 71]));
      return outPath;
    },
  });

  const turnRes = await orchestrator.runAgentTurn({
    sessionId: 'turn_test_multi',
    userMessage: '给我出3套风格样张并写口播文档',
    fetchImpl: async () => {
      round++;
      if (round === 1) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: '',
              tool_calls: [
                { id: 'c1', type: 'function', function: { name: 'render_poster_png', arguments: JSON.stringify({ fileName: 'style_A_dark_cinema.png', html: '<h1>A</h1>', width: 1280, height: 720 }) } },
                { id: 'c2', type: 'function', function: { name: 'render_poster_png', arguments: JSON.stringify({ fileName: 'style_B_blueprint.png', html: '<h1>B</h1>', width: 1280, height: 720 }) } },
                { id: 'c3', type: 'function', function: { name: 'render_poster_png', arguments: JSON.stringify({ fileName: 'style_C_warm_paper.png', html: '<h1>C</h1>', width: 1280, height: 720 }) } },
                { id: 'c4', type: 'function', function: { name: 'workspace_file_write', arguments: JSON.stringify({ filePath: 'deliverables/zaowu_promo_vo_v1.md', content: '# 口播稿\n\n第一镜：你好。' }) } },
              ],
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: '三套风格样张和 `zaowu_promo_vo_v1.md` 已就绪。' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });

  assert.equal(turnRes.mediaArtifact.images.length, 3, '应保留全部 3 张样张而非被最后一张覆盖');
  assert.deepEqual(
    turnRes.mediaArtifact.images.map((im) => im.fileName),
    ['style_A_dark_cinema.png', 'style_B_blueprint.png', 'style_C_warm_paper.png'],
  );
  assert.equal(turnRes.mediaArtifact.files.length, 1);
  assert.equal(turnRes.mediaArtifact.files[0].fileName, 'zaowu_promo_vo_v1.md');
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('5. 官方 CLI 会员订阅通道探测、模型拉取与 stdin 管道执行路由', async () => {
  const detected = cliBridge.detectCliTools({ skipVersionProbe: true });
  assert.ok(Array.isArray(detected) && detected.length === 3);
  assert.deepEqual(detected.map((d) => d.id), ['claude', 'codex', 'gemini']);

  const modelsRes = await modelHub.fetchModels({ baseUrl: 'cli://codex', apiProtocol: 'cli_subscription' });
  assert.equal(modelsRes.ok, true);
  assert.ok(modelsRes.models.some((m) => m.id === 'codex-default'));

  let receivedStdin = '';
  const fakeSpawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = {
      write: (chunk) => { receivedStdin += String(chunk); },
      end: () => {
        setTimeout(() => {
          child.stdout.emit('data', Buffer.from('来自会员订阅 CLI 的流式响应', 'utf8'));
          child.emit('close', 0);
        }, 10);
      },
    };
    child.kill = () => {};
    return child;
  };

  let streamed = '';
  const cliRes = await cliBridge.runCliChatCompletion({
    cliId: 'claude',
    model: 'claude-sonnet-4-5',
    systemPrompt: '你是造物导演',
    userPrompt: '生成一句开场白',
    spawnImpl: fakeSpawn,
    resolveBinaryImpl: () => 'C:\\mock\\claude.exe',
    onStreamDelta: (ev) => { streamed += ev.delta; },
  });

  assert.equal(cliRes.protocolUsed, 'cli_subscription');
  assert.equal(cliRes.endpointUsed, 'acp://claude');
  assert.equal(cliRes.cleanText, '来自会员订阅 CLI 的流式响应');
  assert.equal(streamed, '来自会员订阅 CLI 的流式响应');
  assert.ok(receivedStdin.includes('你是造物导演') && receivedStdin.includes('生成一句开场白'));
});

test('6. Windows 带空格路径 .cmd 真实执行、多字节中文 UTF-8 分片流与 openMemberWebStudio 状态更新', async () => {
  const dirs = cliBridge.getCandidateBinDirs();
  assert.ok(Array.isArray(dirs) && dirs.length > 0);
  const bridgeSrc = [
    '../electron/services/cli-subscription-bridge.cjs',
    '../electron/services/cli-bridge.cjs',
    '../electron/services/web-member-bridge.cjs',
  ].map((rel) => fs.readFileSync(path.resolve(__dirname, rel), 'utf8')).join('\n');
  assert.ok(!bridgeSrc.includes('node-v24.14.1-win-x64'), '源码不应硬编码开发机 Node 路径');
  assert.ok(dirs.some((d) => /nodejs/i.test(d)), '应包含标准 nodejs 路径');
  assert.ok(dirs.some((d) => d.includes('.local')), '应包含 .local/bin');
  assert.ok(dirs.some((d) => /scoop/i.test(d)), '应包含 scoop/shims');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu cmd 中文 '));
  try {
    const jsShim = path.join(tmpDir, 'mock cli.js');
    const cmdShim = path.join(tmpDir, 'codex test.cmd');
    const jsBody = [
      'if (process.argv.includes("--version")) {',
      '  process.stdout.write("codex-cli 0.99.1\\n");',
      '  process.exit(0);',
      '}',
      'let data = "";',
      'process.stdin.setEncoding("utf8");',
      'process.stdin.on("data", (c) => { data += c; });',
      'process.stdin.on("end", () => {',
      '  const full = Buffer.from("造物中文流式响应无乱码:" + (data.includes("测试提示") ? "OK" : "ERR"), "utf8");',
      '  const splitAt = 4;', // 故意在第二个汉字（第 4 字节）中间切分多字节 UTF-8
      '  process.stdout.write(full.subarray(0, splitAt));',
      '  setTimeout(() => {',
      '    process.stdout.write(full.subarray(splitAt));',
      '    process.exit(0);',
      '  }, 15);',
      '});',
    ].join('\n');
    fs.writeFileSync(jsShim, jsBody, 'utf8');
    fs.writeFileSync(cmdShim, '@echo off\r\nnode "%~dp0\\mock cli.js" %*\r\n', 'utf8');

    if (process.platform === 'win32') {
      const syncVer = cliBridge.probeVersion(cmdShim);
      assert.equal(syncVer, 'codex-cli 0.99.1');
      const asyncVer = await cliBridge.probeVersionAsync(cmdShim);
      assert.equal(asyncVer, 'codex-cli 0.99.1');

      const chunks = [];
      const res = await cliBridge.runCliChatCompletion({
        cliId: 'codex',
        model: 'gpt-5',
        systemPrompt: '你是测试助手',
        userPrompt: '测试提示词',
        resolveBinaryImpl: () => cmdShim,
        onStreamDelta: (ev) => chunks.push(ev.delta),
      });
      assert.equal(res.cleanText, '造物中文流式响应无乱码:OK');
      assert.equal(chunks.join(''), '造物中文流式响应无乱码:OK');
      assert.ok(!res.cleanText.includes('\uFFFD'), '跨 chunk 汉字绝不能出现 U+FFFD 乱码');
    }

    // 验证 openMemberWebStudio 已彻底停用并返回安全废弃提示
    const stubStudioRes = await cliBridge.openMemberWebStudio({}, { provider: 'google_gemini', outDir: tmpDir });
    assert.equal(stubStudioRes.ok, false);
    assert.equal(stubStudioRes.deprecated, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('7. config-store 持久化 cli_subscription，且空 baseUrl + cli_subscription 视为 live', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-cli-proto-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  const mockCodec = {
    isAvailable: () => true,
    encrypt: (s) => Buffer.from(s, 'utf8').toString('base64'),
    decrypt: (c) => Buffer.from(c, 'base64').toString('utf8'),
  };

  const origRunCli = cliBridge.runCliChatCompletion;
  let cliCalls = 0;
  cliBridge.runCliChatCompletion = async ({ cliId, model }) => {
    cliCalls++;
    return {
      content: JSON.stringify({
        reply: 'CLI 已就绪',
        extractedInputs: { topic: '开源 CLI 短片' },
        quickReplies: [],
        readyToShoot: true,
      }),
      cleanText: 'OK',
      reasoning: '',
      toolCalls: [],
      modelUsed: model || 'codex-default',
      endpointUsed: `cli://${cliId}`,
      protocolUsed: 'cli_subscription',
      streamUsed: true,
    };
  };

  try {
    configStore.saveConfigPatch(cfgPath, {
      provider: { baseUrl: '', apiProtocol: 'cli_subscription' },
      slots: { llm: 'codex-default' },
    }, mockCodec);
    const loaded = configStore.loadRawConfig(cfgPath);
    const pub = configStore.toPublicState(loaded, true);
    assert.equal(loaded.provider.apiProtocol, 'cli_subscription');
    assert.equal(pub.provider.apiProtocol, 'cli_subscription');

    const conn = await workflowRunner.testLlmConnection({
      baseUrl: '',
      apiProtocol: 'cli_subscription',
      model: 'codex-default',
    });
    assert.equal(conn.ok, true);
    assert.equal(conn.protocolUsed, 'cli_subscription');

    const sop = { meta: { id: 's1', name: 'CLI 测试' }, inputs: [{ key: 'topic', label: '主题', type: 'text' }], nodes: [], edges: [] };
    const brief = await workflowRunner.assistDirectorBrief({
      sop,
      userMessage: '帮我拍宣传片',
      providerConfig: { baseUrl: '', apiProtocol: 'cli_subscription', llmModel: 'codex-default' },
    });
    assert.equal(brief.modeUsed, 'live');

    const arch = await architectDirector.assistArchitectWorkflow({
      currentSop: sop,
      userMessage: '编排一个双审工作流',
      providerConfig: { baseUrl: '', apiProtocol: 'cli_subscription', llmModel: 'claude-sonnet-4-5' },
    });
    assert.equal(arch.modeUsed, 'live');

    const sessDir = path.join(tmpDir, 'sessions');
    const projDir = path.join(tmpDir, 'projects');
    fs.mkdirSync(sessDir, { recursive: true });
    fs.mkdirSync(projDir, { recursive: true });
    const sessionStore = require('../electron/services/session-store.cjs');
    const projectStore = require('../electron/services/project-store.cjs');
    const msgs = Array.from({ length: 30 }, (_, idx) => ({ role: idx % 2 === 0 ? 'user' : 'assistant', text: `对话消息-${idx + 1}` }));
    sessionStore.saveSession(sessDir, { id: 'sess_cli_memo', title: 'CLI 记忆测试', messages: msgs });
    const handlers = createM2CommandHandlers({
      getProjectsDir: () => projDir,
      getSessionsDir: () => sessDir,
      getInfiniteBoardsDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getConfigPath: () => cfgPath,
      cryptoCodec: mockCodec,
      configStore,
      getRuntimeProvider: () => ({ baseUrl: '', apiProtocol: 'cli_subscription', llmModel: 'codex-default', workerLlmModel: 'o4-mini' }),
      getFfmpegInfo: () => ({ ok: false }),
      getPublicAppState: () => ({}),
      projectStore,
      sessionStore,
      infiniteBoardRepo: require('../electron/services/infinite-board-repo.cjs'),
      infiniteRunner: require('../electron/services/infinite-runner.cjs'),
      sopRepo: require('../electron/services/sop-repo.cjs'),
      sopMarketplace: require('../electron/services/sop-marketplace.cjs'),
      runHistoryStore: createRunHistoryStore({ runsDir: path.join(tmpDir, 'runs') }),
      workflowRunner,
    });
    const commandBus = createCommandBus({ handlers, onCommandExecuted: () => {} });
    const compRes = (await commandBus.dispatch('session.compressMemory', { sessionId: 'sess_cli_memo', keepRecent: 24 }, { source: 'ui' })).data;
    assert.equal(compRes.ok, true);
    assert.ok(cliCalls >= 4, '上述 4 处均应走 CLI 实时通道而非误判缺失 Base URL');
  } finally {
    cliBridge.runCliChatCompletion = origRunCli;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('8. 审校修改 shots 透传至下游 tts/compose，驳回意见在重做后清理且不污染后续节点', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-edit-pass-'));
  const ff = ffmpegFinder.detectFfmpeg();
  const sop = {
    schemaVersion: '1.0',
    meta: { id: 'review-edit-pass', name: '审校改词透传测试' },
    inputs: [{ key: 'topic', label: '主题', type: 'text', defaultValue: '造物测试' }],
    nodes: [
      { id: 'n1', title: '01 分镜编写', kind: 'llm', slot: 'llm', outputSchema: [{ key: 'shots' }, { key: 'endingLine' }] },
      { id: 'n2', title: '02 人工审校', kind: 'review', slot: 'none', requiresReview: true, outputSchema: [{ key: 'shots' }, { key: 'endingLine' }] },
      { id: 'n3', title: '03 配音合成', kind: 'tts', slot: 'tts', outputSchema: [{ key: 'voiceTracks' }, { key: 'vttText' }] },
      { id: 'n4', title: '04 片尾总结', kind: 'llm', slot: 'llm', outputSchema: [{ key: 'summary' }] },
      ...(ff.ok ? [{ id: 'n5', title: '05 成片合成', kind: 'compose', slot: 'none', outputSchema: [{ key: 'mp4Path' }, { key: 'vttText' }] }] : []),
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2', edgeType: 'flow' },
      { id: 'e2', source: 'n2', target: 'n3', edgeType: 'flow' },
      { id: 'e3', source: 'n3', target: 'n4', edgeType: 'flow' },
      ...(ff.ok ? [{ id: 'e4', source: 'n4', target: 'n5', edgeType: 'flow' }] : []),
      { id: 'e_back', source: 'n2', target: 'n1', edgeType: 'reject', maxRetries: 2 },
    ],
  };

  let n1Count = 0;
  let n4UserPrompt = '';
  let reviewCount = 0;
  try {
    const run = workflowRunner.startWorkflowRun({
      runId: 'run_edit_pass',
      sop,
      inputs: { topic: '透传测试' },
      providerConfig: { baseUrl: 'https://mock.local/v1', apiKey: 'k', llmModel: 'mock-llm', ttsModel: 'windows-tts-native' },
      ffmpegInfo: ff,
      outputBaseDir: tmpDir,
      onEvent: (ev) => {
        if (ev.type === 'node:waiting_review') {
          reviewCount++;
          if (reviewCount === 1) {
            run.resumeReview({ __rejected: true, targetNodeId: 'n1', reviewNote: '请重写开场镜头' });
          } else {
            run.resumeReview({
              shots: [{ shotNo: 1, durationSec: 3, narration: '审校修改后的唯一新台词' }],
              endingLine: '审校修改后的新片尾',
            });
          }
        }
      },
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        const usr = body.messages.find((m) => m.role === 'user')?.content || '';
        if (usr.includes('01 分镜编写')) {
          n1Count++;
          return new Response(JSON.stringify({
            choices: [{
              message: {
                content: JSON.stringify({
                  shots: [
                    { shotNo: 1, durationSec: 3, narration: '旧上游台词A' },
                    { shotNo: 2, durationSec: 3, narration: '旧上游台词B' },
                    { shotNo: 3, durationSec: 3, narration: '旧上游台词C' },
                  ],
                  endingLine: '旧片尾口号',
                }),
              },
            }],
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        n4UserPrompt = usr;
        return new Response(JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ summary: '后续总结已完成' }) } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });

    const finalRes = await run.promise;
    assert.equal(finalRes.ok, true, finalRes.error || '');
    assert.equal(n1Count, 2);
    assert.equal(finalRes.context.n3.voiceTracks.length, 1, '下游 tts 必须只执行审校修改后的 1 个镜头，而非上游 3 个旧镜头');
    assert.match(finalRes.context.n3.vttText, /审校修改后的唯一新台词/);
    assert.match(finalRes.context.n3.vttText, /审校修改后的新片尾/);
    assert.doesNotMatch(finalRes.context.n3.vttText, /旧上游台词/);
    assert.equal(n4UserPrompt.includes('请重写开场镜头'), false, '驳回重做完成后必须清理 __reviewRejectionNote，绝不能污染无关后续节点 n4');
    assert.equal(finalRes.context.inputs.__reviewRejectionNote, undefined);
    if (ff.ok) {
      assert.ok(fs.existsSync(finalRes.context.n5.mp4Path), 'compose 节点应成功输出 MP4');
      assert.equal(finalRes.context.n5.visualFrames.length, 1, 'compose 节点也必须只用审校修改后的 1 个镜头');
      assert.match(finalRes.context.n5.vttText, /审校修改后的唯一新台词/);
      assert.match(finalRes.context.n5.vttText, /审校修改后的新片尾/);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('9. 审校驳回超过 maxRetries 或目标无效时回到同一审核卡点（不放行也不判失败），且 run:started 异步让出不抢跑', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-max-reject-'));
  const sop = {
    schemaVersion: '1.0',
    meta: { id: 'max-reject', name: '退回上限测试' },
    inputs: [{ key: 'topic', label: '主题', type: 'text', defaultValue: '测试' }],
    nodes: [
      { id: 'n1', title: '01 生成', kind: 'input', slot: 'none', outputSchema: [{ key: 'summary' }] },
      { id: 'n2', title: '02 审校', kind: 'review', slot: 'none', requiresReview: true, outputSchema: [{ key: 'summary' }] },
      { id: 'n3', title: '03 下游', kind: 'input', slot: 'none', outputSchema: [{ key: 'summary' }] },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2', edgeType: 'flow' },
      { id: 'e2', source: 'n2', target: 'n3', edgeType: 'flow' },
      { id: 'e_back', source: 'n2', target: 'n1', edgeType: 'reject', maxRetries: 1 },
    ],
  };

  try {
    const events = [];
    const run = workflowRunner.startWorkflowRun({
      runId: 'run_max_ret',
      sop,
      inputs: { topic: '上限验证' },
      outputBaseDir: tmpDir,
      onEvent: (ev) => {
        events.push(ev);
        if (ev.type !== 'node:waiting_review') return;
        // 没有提示：继续驳回；带着「已达上限」的提示回到同一卡点：人工改好后确认通过
        if (ev.notice) run.resumeReview({ summary: '人工改好的最终版' });
        else run.resumeReview({ __rejected: true, targetNodeId: 'n1', reviewNote: '继续驳回' });
      },
    });
    assert.equal(events.length, 0, 'startWorkflowRun 同步返回时 run:started 尚未发射，避免 IPC 竞态');

    const res = await run.promise;
    const reviewEvents = events.filter((e) => e.type === 'node:waiting_review');
    assert.equal(reviewEvents.length, 3, '首次审核、打回重做后再审、打回次数用完后回到同一卡点，共 3 次');
    assert.match(reviewEvents[2].notice, /已达最大退回次数（1 次）/);
    assert.equal(events.some((e) => e.type === 'run:failed'), false, '打回次数用完不能把整次运行判失败');
    const n3RunningIdx = events.findIndex((e) => e.type === 'node:running' && e.nodeId === 'n3');
    assert.ok(n3RunningIdx > events.indexOf(reviewEvents[2]), '超限驳回后必须等人工确认通过，才能进入下游节点 n3');
    assert.equal(res.ok, true, res.error || '');
    assert.equal(res.context.n2.summary, '人工改好的最终版');
    assert.equal(res.context.n2.__rejected, undefined, '绝不能将 { __rejected: true } 写入审批通过输出');
    assert.ok(events.some((e) => e.type === 'run:started'));

    // 目标节点无效时同样不可放行：带着提示回到同一卡点，这里选择中止运行
    let badNotice = '';
    const badRun = workflowRunner.startWorkflowRun({
      runId: 'run_bad_target',
      sop,
      inputs: { topic: '无效目标验证' },
      outputBaseDir: tmpDir,
      onEvent: (ev) => {
        if (ev.type !== 'node:waiting_review') return;
        if (ev.notice) {
          badNotice = ev.notice;
          badRun.cancel();
        } else {
          badRun.resumeReview({ __rejected: true, targetNodeId: 'non_existent', reviewNote: '无效目标' });
        }
      },
    });
    const badRes = await badRun.promise;
    assert.equal(badRes.ok, false);
    assert.equal(badRes.cancelled, true);
    assert.match(badNotice, /无法退回重做/);
    assert.equal(badRes.context.n3, undefined);

    // 验证 runHistoryStore 局部重跑时记录跳过的前置节点为 done
    const store = createRunHistoryStore({ runsDir: path.join(tmpDir, 'runs') });
    const snap = store.initRun({
      runId: 'run_partial_1',
      sop,
      targetNodeIds: ['n3'],
      initialContext: { n1: { summary: 's1' }, n2: { summary: 's2' } },
      totalSteps: sop.nodes.length,
    });
    assert.equal(snap.nodeStates.n1.status, 'done');
    assert.equal(snap.nodeStates.n2.status, 'done');
    assert.equal(snap.nodeStates.n3.status, 'pending');
    assert.equal(snap.completedSteps, 2);
    store.applyRunEvent('run_partial_1', { type: 'run:started', totalSteps: 1, nodeIds: ['n3'] });
    store.applyRunEvent('run_partial_1', { type: 'node:done', nodeId: 'n3', output: { summary: 's3' } });
    const statusAfter = store.getRunStatus('run_partial_1');
    assert.equal(statusAfter.completedSteps, 3);
    assert.equal(statusAfter.totalSteps, 3);
    assert.equal(statusAfter.progressPercent, 100);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('10. 中文分镜键归一化后 TTS 真实出声且 SRT/VTT 字幕非空对齐', async (t) => {
  const ff = requireFfmpeg(t);
  if (!ff) return;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-cn-shots-'));

  try {
    const rawChineseShots = [
      {
        '镜号': 'S01',
        '时间轴区间': '00:00–00:05',
        '画面动效要点': '16:9 碎片窗口动画合入统一工作台',
        '口播文案': '一个人做产品宣传片，工具来回切，到底卡在哪？',
        '屏幕字幕': '一个人创作，卡在哪？',
      },
      {
        '镜号': 'S02',
        '时间轴区间': '00:05–00:11',
        '画面动效要点': '全屏实操录屏：拖入素材并点亮专家画布',
        '口播文案': '造物把剧本、分镜、配音和本地渲染合成同一条工作流。',
        '屏幕字幕': '统一工作台 ｜ 本地成片',
      },
    ];
    const norm = normalizeShotsList(rawChineseShots);
    assert.equal(norm.length, 2);
    assert.equal(norm[0].shotNo, 1);
    assert.equal(norm[0].durationSec, 5);
    assert.equal(norm[1].durationSec, 6);
    assert.match(norm[0].narration, /工具来回切/);
    assert.match(norm[1].visualPrompt, /实操录屏/);

    const tracks = [];
    for (let i = 0; i < norm.length; i++) {
      tracks.push(await ttsEngine.synthesizeShotAudio({
        shot: norm[i],
        index: i,
        outDir: path.join(tmpDir, 'audio'),
        providerConfig: { ttsModel: 'windows-tts-native' },
        ffmpegPath: ff.ffmpegPath,
        ffprobePath: ff.ffprobePath,
      }));
    }
    assert.equal(tracks.length, 2);
    assert.notEqual(tracks[0].engineUsed, 'silent', '有中文口播文本绝不能生成 silent 空轨');
    assert.ok(fs.existsSync(tracks[0].audioPath) && fs.statSync(tracks[0].audioPath).size > 2048);

    const subs = ffmpegComposer.buildAlignedSubtitles(norm, tracks, '造物 ZaoWu');
    assert.ok(subs.srtText.includes('一个人创作，卡在哪？'), 'SRT 必须对齐包含中文屏幕字幕');
    assert.ok(subs.vttText.includes('统一工作台'), 'VTT 必须包含全部中文分镜字幕');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('11. executeDataNode 识别造物开源产品宣传片主题，绝不误匹配内置情绪母题', async () => {
  const promoRes = await workflowRunner.executeDataNode(
    { id: 'n2_repo', title: '02 开源仓库与官网资料读取', kind: 'data' },
    { meta: { id: 'custom', name: '开源产品「造物 ZaoWu」宣传片' } },
    { inputs: { topic: '开源产品「造物 ZaoWu」宣传片：面向独立创作者' } },
    {},
  );
  assert.equal(promoRes.matchedMotif, undefined, '非情绪短片主题绝不能匹配内置母题');
  assert.match(String(promoRes.rawSummary || ''), /三栏|开源|工作流/);

  const psaRes = await workflowRunner.executeDataNode(
    { id: 'n2_psa', title: '经典母题研究', kind: 'data' },
    { meta: { id: 'emotion', name: '情绪短片：深夜留一盏灯' } },
    { inputs: { topic: '深夜等待家人回家' } },
    {},
  );
  assert.equal(psaRes.matchedMotif, '等待与回应 · 三幕结构');
});

test('12. 双 compose 节点串联时交付节点保留前序成品而不被占位图覆盖，且支持科技铺底混音', async (t) => {
  const ff = requireFfmpeg(t);
  if (!ff) return;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-dual-compose-'));

  try {
    const preOutDir = path.join(tmpDir, 'out');
    const track = await ttsEngine.synthesizeShotAudio({
      shot: { shotNo: 1, '口播文案': '测试造物有声混音合成输出', durationSec: 3 },
      index: 0,
      outDir: path.join(preOutDir, 'audio'),
      providerConfig: { ttsModel: 'windows-tts-native' },
      ffmpegPath: ff.ffmpegPath,
      ffprobePath: ff.ffprobePath,
    });
    const composed = await ffmpegComposer.composeFilm({
      ffmpegPath: ff.ffmpegPath,
      projectTitle: '双节点测试',
      shots: [{ shotNo: 1, '口播文案': '测试造物有声混音合成输出', durationSec: 3 }],
      visualFrames: [],
      voiceTracks: [track],
      outDir: preOutDir,
      burnSubtitles: false,
      addTechBgm: true,
    });
    assert.equal(composed.ok, true);
    assert.ok(fs.existsSync(composed.mp4Path) && fs.statSync(composed.mp4Path).size > 8192);
    const sizeBefore = fs.statSync(composed.mp4Path).size;
    fs.copyFileSync(composed.mp4Path, path.join(preOutDir, 'final-motion-1080p.mp4'));

    const sop = {
      schemaVersion: '1.0',
      meta: { id: 'dual-comp', name: '双合成链路' },
      nodes: [
        { id: 'n1', title: '01 输入', kind: 'input', slot: 'none', position: { x: 0, y: 0 }, systemPrompt: '', outputSchema: [{ key: 'shots' }] },
        { id: 'n8_render', title: '08 代码动效 1080P 渲染成片', kind: 'compose', slot: 'none', position: { x: 200, y: 0 }, systemPrompt: 'HTML代码动效渲染' },
        { id: 'n9_deliver', title: '09 成片交付与归档', kind: 'compose', slot: 'none', position: { x: 400, y: 0 }, systemPrompt: '打包交付归档' },
      ],
      edges: [
        { id: 'e1', source: 'n1', target: 'n8_render', edgeType: 'flow' },
        { id: 'e2', source: 'n8_render', target: 'n9_deliver', edgeType: 'flow' },
      ],
    };

    const run = workflowRunner.startWorkflowRun({
      runId: 'run_dual',
      sop,
      inputs: { topic: '双合成节点' },
      startFromNodeId: 'n9_deliver',
      existingProjectOutDir: preOutDir,
      initialContext: {
        n1: { shots: [{ shotNo: 1, '口播文案': '保留上游成品', durationSec: 3 }] },
        n8_render: {
          mp4Path: path.join(preOutDir, 'final-motion-1080p.mp4'),
          vttText: 'WEBVTT\n\n1\n00:00:00.000 --> 00:00:03.000\n保留上游成品\n',
          totalDurationSec: 3,
          visualFrames: [{ shotNo: 1, path: '', mediaKind: 'image', source: 'code_motion' }],
          renderMode: 'text_code_motion',
        },
      },
      ffmpegInfo: ff,
      outputBaseDir: tmpDir,
    });
    const res = await run.promise;
    assert.equal(res.ok, true);
    assert.equal(res.context.n9_deliver.renderMode, 'text_code_motion', '交付节点应直接复用上游代码动效成品，禁止降级覆盖');
    assert.equal(fs.statSync(res.context.n9_deliver.mp4Path).size, sizeBefore, '成片字节大小必须完全保真保留');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('13. sopRepo.deleteWorkflow 可安全删除工作流且阻止种子模板重启复活', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-sop-del-'));
  const seedDir = path.join(tmpDir, 'seed');
  const userDir = path.join(tmpDir, 'user');
  fs.mkdirSync(seedDir, { recursive: true });
  const seedFile = path.join(seedDir, 'sample-seed.sop.json');
  fs.writeFileSync(seedFile, JSON.stringify({ schemaVersion: '1.0', meta: { id: 'seed-1', name: '内置示例' }, nodes: [], edges: [] }), 'utf8');

  try {
    sopRepo.syncSeedWorkflows(seedDir, userDir);
    const copied = path.join(userDir, 'sample-seed.sop.json');
    assert.equal(fs.existsSync(copied), true);

    const delRes = sopRepo.deleteWorkflow(copied, [userDir], userDir);
    assert.equal(delRes.ok, true);
    assert.equal(fs.existsSync(copied), false);

    // 再次调用 syncSeedWorkflows，不得将被删种子模板复活
    sopRepo.syncSeedWorkflows(seedDir, userDir);
    assert.equal(fs.existsSync(copied), false, '用户删除的内置工作流重启同步后不应自动恢复');

    const badDel = sopRepo.deleteWorkflow(path.join(tmpDir, 'outside.sop.json'), [userDir], userDir);
    assert.equal(badDel.ok, false, '必须拒绝删除目录外的工作流文件');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

const mockJsonRes = (payload) => ({
  ok: true,
  status: 200,
  headers: new Map([['content-type', 'application/json']]),
  text: async () => JSON.stringify(payload),
  json: async () => payload,
});

test('14. ffmpegFinder.injectFfmpegIntoEnv 与 run_shell_command 自动注入 FFmpeg PATH 无需全盘搜', async (t) => {
  const ff = requireFfmpeg(t);
  if (!ff) return;
  const envInjected = ffmpegFinder.injectFfmpegIntoEnv(ff, { PATH: 'C:\\Windows\\System32' });
  assert.equal(envInjected.FFMPEG_PATH, ff.ffmpegPath);
  assert.equal(envInjected.PATH.startsWith(path.dirname(path.resolve(ff.ffmpegPath))), true, 'FFmpeg 所在目录必须置顶注入 PATH');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-p6-ff-'));
  try {
    let seenShellResult = null;
    let callNum = 0;
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({ baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', llmModel: 'deepseek-chat', apiProtocol: 'openai_chat' }),
      getFfmpegInfo: () => ff,
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all' } }),
    });

    const mockFetch = async (_url, opts) => {
      callNum += 1;
      const body = JSON.parse(opts.body || '{}');
      if (callNum === 1) {
        assert.equal(body.messages[0].content.includes(ff.ffmpegPath), true, 'System Prompt 应直接提供就绪的 FFmpeg 路径');
        return mockJsonRes({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'tc_ff', type: 'function', function: { name: 'run_shell_command', arguments: JSON.stringify({ command: 'ffmpeg -version' }) } }],
            },
          }],
        });
      }
      const toolMsg = (body.messages || []).find((m) => m.role === 'tool');
      seenShellResult = JSON.parse(toolMsg.content);
      return mockJsonRes({
        choices: [{ message: { role: 'assistant', content: '已直接通过 PATH 调用 ffmpeg -version 验证就绪。' } }],
      });
    };

    const res = await orch.runAgentTurn({
      sessionId: 'sess_ff_check',
      sop: { meta: { id: 's1', name: '测试' }, nodes: [], edges: [] },
      userMessage: '检查 ffmpeg 是否可用',
      fetchImpl: mockFetch,
    });
    assert.equal(seenShellResult.ok, true, '子进程直接调用 ffmpeg -version 必须退出码为 0');
    assert.equal(seenShellResult.code, 0);
    assert.equal(res.reply.includes('ffmpeg'), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('15. agentOrchestrator 已拔除 12 步强行总结限制，连续调用 15 次工具依然直达完成', async () => {
  const srcText = fs.readFileSync(path.resolve(__dirname, '../electron/services/agent-orchestrator.cjs'), 'utf8')
    + '\n'
    + fs.readFileSync(path.resolve(__dirname, '../electron/services/agent-tools.cjs'), 'utf8');
  assert.equal(srcText.includes('请停止调用新工具'), false, '绝不可残留逼模型停工写下一步建议的伪造提示词');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-p6-steps-'));
  try {
    let stepCall = 0;
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({ baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', llmModel: 'deepseek-chat', apiProtocol: 'openai_chat' }),
      getFfmpegInfo: () => ({ ok: true, ffmpegPath: 'ffmpeg' }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all' } }),
    });

    const mockFetch = async () => {
      stepCall += 1;
      if (stepCall <= 15) {
        return mockJsonRes({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: `tc_${stepCall}`, type: 'function', function: { name: 'inspect_workspace', arguments: '{}' } }],
            },
          }],
        });
      }
      return mockJsonRes({
        choices: [{ message: { role: 'assistant', content: '连续 15 步自主执行完成并顺利交付。' } }],
      });
    };

    const res = await orch.runAgentTurn({
      sessionId: 'sess_long_15',
      sop: { meta: { id: 's1', name: '长任务测试' }, nodes: [], edges: [] },
      userMessage: '执行超长任务链路',
      fetchImpl: mockFetch,
    });
    assert.equal(res.toolSteps.length, 15, '应真实完成 15 次连续工具调用而非在 12 步被中断');
    assert.equal(res.reply.includes('15 步自主执行完成'), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('16. steerTurn 运行中途注入实时引导与 abortTurn 毫秒级强杀挂起子进程', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-p6-steer-'));
  try {
    let capturedSteeredUserContent = '';
    let turnNum = 0;
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({ baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', llmModel: 'deepseek-chat', apiProtocol: 'openai_chat' }),
      getFfmpegInfo: () => ({ ok: true, ffmpegPath: 'ffmpeg' }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all' } }),
    });

    const steerFetch = async (_url, opts) => {
      turnNum += 1;
      const body = JSON.parse(opts.body || '{}');
      if (turnNum === 1) {
        // 模拟用户在首轮工具执行期间中途插入引导指令
        const sr = orch.steerTurn('sess_steer', '请立刻改用暗夜科技蓝调色并缩短节奏');
        assert.equal(sr.ok, true);
        return mockJsonRes({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'tc_1', type: 'function', function: { name: 'inspect_workspace', arguments: '{}' } }],
            },
          }],
        });
      }
      const steeredMsg = (body.messages || []).find((m) => m.role === 'user' && String(m.content || '').includes('暗夜科技蓝调色'));
      capturedSteeredUserContent = steeredMsg ? steeredMsg.content : '';
      return mockJsonRes({
        choices: [{ message: { role: 'assistant', content: '已收到中途引导并完成转向调整。' } }],
      });
    };

    const steerRes = await orch.runAgentTurn({
      sessionId: 'sess_steer',
      sop: { meta: { id: 's1', name: '引导测试' }, nodes: [], edges: [] },
      userMessage: '先开始跑流程',
      fetchImpl: steerFetch,
    });
    assert.equal(capturedSteeredUserContent.includes('暗夜科技蓝调色'), true, '下一步必须携带中途注入的新引导指令');
    assert.equal(steerRes.toolSteps.some((s) => s.tool === 'user_steer'), false, '实时引导不应混入工具执行折叠组');
    assert.equal(
      steerRes.timeline.some((it) => it && it.kind === 'user_steer' && it.text.includes('暗夜科技蓝调色')),
      true,
      '实时引导必须作为独立 timeline user_steer 条目保存',
    );

    // 验证毫秒级强杀挂起子进程
    let stepStarted = 0;
    const t0 = Date.now();
    const abortFetch = async () => {
      stepStarted += 1;
      if (stepStarted === 1) {
        setTimeout(() => { orch.abortTurn('sess_hard_stop'); }, 300);
        return mockJsonRes({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{
                id: 'tc_sleep',
                type: 'function',
                function: {
                  name: 'run_shell_command',
                  arguments: JSON.stringify({ command: `"${process.execPath}" -e "setTimeout(()=>{}, 30000)"`, timeoutMs: 30000 }),
                },
              }],
            },
          }],
        });
      }
      return mockJsonRes({
        choices: [{ message: { role: 'assistant', content: '不应走到这里' } }],
      });
    };

    await assert.rejects(
      () => orch.runAgentTurn({
        sessionId: 'sess_hard_stop',
        sop: { meta: { id: 's1', name: '硬停止测试' }, nodes: [], edges: [] },
        userMessage: '执行长时间命令',
        fetchImpl: abortFetch,
      }),
      /中止/,
    );
    const elapsed = Date.now() - t0;
    assert.equal(elapsed < 4000, true, `硬停止耗时应远小于 30s（实测 ${elapsed}ms）`);
  } finally {
    await new Promise((r) => setTimeout(r, 180));
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {}
  }
});

test('17. infiniteBoardRepo.renameBoard 与 deleteBoard 可管理画板并在删空时保底', () => {
  const boardsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-p6-boards-'));
  try {
    const b1 = infiniteBoardRepo.loadBoard(boardsDir, 'default-board');
    infiniteBoardRepo.saveBoard(boardsDir, { ...b1, id: 'board_extra', title: '新创作画板 3' });

    const renamed = infiniteBoardRepo.renameBoard(boardsDir, 'board_extra', '正式宣传片主画板');
    assert.equal(renamed.ok, true);
    assert.equal(renamed.board.title, '正式宣传片主画板');
    assert.equal(renamed.boards.some((b) => b.id === 'board_extra' && b.title === '正式宣传片主画板'), true);

    const del1 = infiniteBoardRepo.deleteBoard(boardsDir, 'board_extra');
    assert.equal(del1.ok, true);
    assert.equal(del1.boards.some((b) => b.id === 'board_extra'), false);

    // 删掉最后一个画板时自动保底创建默认画板，避免界面空板
    const delLast = infiniteBoardRepo.deleteBoard(boardsDir, 'default-board');
    assert.equal(delLast.ok, true);
    assert.equal(delLast.boards.length >= 1, true);
    assert.equal(delLast.nextBoard.id, 'default-board');
  } finally {
    fs.rmSync(boardsDir, { recursive: true, force: true });
  }
});

test('18. 已彻底清理网页 Cookie 反代并启用多服务商直连与 ACP 注册表探测', async () => {
  const tmpUserDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-p6-websess-'));
  try {
    assert.equal(cliBridge.parseWebSessionTarget('web-session://google_flow', 'google-flow-veo-2', 'web_session'), '');
    assert.deepEqual(cliBridge.readWebSessionsStore(tmpUserDir), {});
    const inspected = await cliBridge.inspectWebSessions(null, tmpUserDir);
    assert.deepEqual(inspected, []);

    const acpRegistry = require('../electron/services/acp-registry.cjs');
    const runtimes = await acpRegistry.detectAllAcpRuntimes({ userDataDir: tmpUserDir, skipVersionProbe: true });
    assert.equal(Array.isArray(runtimes), true);
    assert.ok(runtimes.some((r) => r.id === 'opencode' && r.acpAgentId === 'opencode'));
    assert.ok(runtimes.some((r) => r.id === 'gemini'));
  } finally {
    fs.rmSync(tmpUserDir, { recursive: true, force: true });
  }
});

test('19. 会话专属目录 outputs/session-<chatId> 跨轮次复用且实时识别并调通正规 API 生图槽位', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-p7-session-'));
  const userDir = path.join(tmpRoot, 'userData');
  const outRoot = path.join(tmpRoot, 'outputs');
  fs.mkdirSync(userDir, { recursive: true });
  fs.mkdirSync(outRoot, { recursive: true });

  try {
    let dynamicSlots = { llm: 'deepseek-v4.1-flash', image: '', video: '' };
    let capturedAuthHeader = '';
    const samplePngB64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).toString('base64');

    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'http://127.0.0.1:19999/v1',
        apiKey: 'sk-media-real-key',
        llmModel: dynamicSlots.llm,
        imageModel: dynamicSlots.image,
        videoModel: dynamicSlots.video,
        imageProvider: dynamicSlots.image ? { baseUrl: 'http://127.0.0.1:19999/v1', apiKey: 'sk-media-real-key', id: 'openai' } : null,
        apiProtocol: 'openai_chat',
        userDataDir: userDir,
      }),
      getFfmpegInfo: () => ({ ok: true, ffmpegPath: 'ffmpeg' }),
      getOutputBaseDir: () => outRoot,
      getUserWorkflowsDir: () => tmpRoot,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all' } }),
    });

    // 第一轮：在固定会话目录写入一个跨轮次素材文件
    let r1Call = 0;
    await orch.runAgentTurn({
      sessionId: 'turn_a1',
      chatSessionId: 'chat_fixed_01',
      sop: { meta: { id: 's1', name: '固定目录测试' }, nodes: [], edges: [] },
      userMessage: '先落盘第一轮脚本',
      fetchImpl: async () => {
        r1Call += 1;
        if (r1Call === 1) {
          return mockJsonRes({
            choices: [{
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [{ id: 't1', type: 'function', function: { name: 'workspace_file_write', arguments: JSON.stringify({ filePath: 'voice_note.txt', content: '第一轮旁白文稿' }) } }],
              },
            }],
          });
        }
        return mockJsonRes({ choices: [{ message: { role: 'assistant', content: '第一轮文件已写入。' } }] });
      },
    });

    const fixedSessionDir = path.join(outRoot, 'session-chat_fixed_01');
    assert.equal(fs.existsSync(path.join(fixedSessionDir, 'voice_note.txt')), true, '应稳定落盘至 outputs/session-<chatSessionId>');

    // 运行间隙动态绑定生图模型槽位
    dynamicSlots.image = 'gpt-image-1';

    let seenWorkspaceInfo = null;
    let r2Call = 0;
    const res2 = await orch.runAgentTurn({
      sessionId: 'turn_a2',
      chatSessionId: 'chat_fixed_01',
      sop: { meta: { id: 's1', name: '生图槽位测试' }, nodes: [], edges: [] },
      userMessage: '盘点并直接用我配置的生图模型出图',
      fetchImpl: async (url, opts) => {
        if (String(url).includes('/images/generations')) {
          capturedAuthHeader = opts?.headers?.Authorization || opts?.headers?.authorization || '';
          return mockJsonRes({ data: [{ b64_json: samplePngB64 }] });
        }
        r2Call += 1;
        const body = JSON.parse(opts.body || '{}');
        if (r2Call === 1) {
          assert.equal(body.messages[0].content.includes('voice_note.txt'), true, 'System Prompt 应感知到固定会话目录里的既有文件');
          assert.equal(body.messages[0].content.includes('gpt-image-1'), true, 'System Prompt 应实时感知新绑定的生图模型');
          return mockJsonRes({
            choices: [{
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [{ id: 'ti', type: 'function', function: { name: 'inspect_workspace', arguments: '{}' } }],
              },
            }],
          });
        }
        if (r2Call === 2) {
          const toolMsg = (body.messages || []).find((m) => m.role === 'tool');
          seenWorkspaceInfo = JSON.parse(toolMsg.content);
          return mockJsonRes({
            choices: [{
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [{
                  id: 'tg',
                  type: 'function',
                  function: {
                    name: 'generate_media',
                    arguments: JSON.stringify({ kind: 'image', prompt: 'ZaoWu open source hero poster', fileName: 'hero_member.png' }),
                  },
                }],
              },
            }],
          });
        }
        return mockJsonRes({ choices: [{ message: { role: 'assistant', content: '已生成图片并保存到原会话目录。' } }] });
      },
    });

    assert.equal(seenWorkspaceInfo.sessionWorkspace.files.some((f) => f.name === 'voice_note.txt'), true);
    assert.equal(capturedAuthHeader, 'Bearer sk-media-real-key', '必须携带正规服务商 API Key 调通生图通道');
    assert.equal(fs.existsSync(path.join(fixedSessionDir, 'hero_member.png')), true, '生成图应落盘到同一固定会话目录');
    assert.equal(res2.mediaArtifact?.pngPath, path.join(fixedSessionDir, 'hero_member.png'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('20. AI IDE 流式看门狗不误杀活跃流，确认卡死后触发体量遥测与自动重试恢复', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-p7-watchdog-'));
  try {
    // 1. 验证流式持续吐字超过单段 timeout 时看门狗自动续期不误杀
    const enc = new TextEncoder();
    const slowActiveFetch = async () => {
      const stream = new ReadableStream({
        async start(controller) {
          const chunks = [
            'data: {"choices":[{"delta":{"content":"长流第1段，"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"持续吐字，"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"不断流恢复完成。"}}]}\n\n',
            'data: [DONE]\n\n',
          ];
          for (const ch of chunks) {
            await new Promise((r) => setTimeout(r, 140));
            controller.enqueue(enc.encode(ch));
          }
          controller.close();
        },
      });
      return {
        ok: true,
        status: 200,
        headers: new Map([['content-type', 'text/event-stream']]),
        body: stream,
      };
    };

    const waitEvents = [];
    const sseRes = await workflowRunner.callChatCompletion({
      baseUrl: 'http://127.0.0.1:9/v1',
      apiKey: 'k',
      model: 'deepseek-chat',
      apiProtocol: 'openai_chat',
      userPrompt: '测试活跃流不断开',
      preferStream: true,
      timeoutMs: 300,
      streamIdleTimeoutMs: 420,
      onWaitStatus: (st) => waitEvents.push(st),
      fetchImpl: slowActiveFetch,
    });
    assert.equal(sseRes.content.includes('不断流恢复完成'), true);
    assert.equal(waitEvents.some((e) => e.state === 'waiting' && e.payloadKb > 0), true, '应汇报本次请求体量 KB');
    assert.equal(waitEvents.some((e) => e.state === 'streaming'), true);

    // 2. 验证真卡死后自动进入重试轮次并广播 agent:llm_wait_status，重试恢复后无缝完成
    const agentEvents = [];
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({ baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', llmModel: 'deepseek-chat', apiProtocol: 'openai_chat' }),
      getFfmpegInfo: () => ({ ok: true, ffmpegPath: 'ffmpeg' }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all' } }),
      onAgentEvent: (ev) => agentEvents.push(ev),
    });

    let attemptCount = 0;
    const retryRes = await orch.runAgentTurn({
      sessionId: 'sess_watchdog_retry',
      chatSessionId: 'chat_watchdog_retry',
      sop: { meta: { id: 's1', name: '重试测试' }, nodes: [], edges: [] },
      userMessage: '触发首轮卡死后重试恢复',
      llmRetryOptions: { maxRetryRounds: 3, retryIntervalMs: 80, firstByteTimeoutMs: 500 },
      fetchImpl: async () => {
        attemptCount += 1;
        if (attemptCount === 1) {
          const err = new Error('连接模型失败：ETIMEDOUT 模拟网关假死');
          err.isStalled = true;
          throw err;
        }
        return mockJsonRes({ choices: [{ message: { role: 'assistant', content: '经过第 1 轮自动重试后成功接续输出！' } }] });
      },
    });
    assert.equal(attemptCount >= 2, true);
    assert.equal(retryRes.reply.includes('自动重试后成功接续输出'), true);
    assert.equal(agentEvents.some((e) => e.type === 'agent:llm_wait_status' && e.state === 'stalled_retrying' && e.retryRound === 1), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('21. 阶段八/重构：脉冲特效物理移除、停止零弹窗、顶栏状态栏移除及彻底清除 CC Switch/喜鹊/Cookie反代', async () => {
  // 1) 脉冲特效彻底物理清除、停止零弹窗、顶栏极简化（DynamicPill 与 .zw-pill 已移除）静态结构门禁
  const cssText = fs.readFileSync(path.resolve(__dirname, '../src/styles/v3.css'), 'utf8');
  assert.equal(cssText.includes('.zw-pill'), false, '顶部状态栏 .zw-pill* 样式应已彻底移除');
  assert.equal(cssText.includes('zwCboxAuraSpin'), false, '底部对话框流光脉冲动画应已彻底移除');
  assert.equal(cssText.includes('.zw-app.pulse-on'), false, 'pulse-on 流光样式类应已彻底移除');
  assert.equal(cssText.includes('.zw-cbox::before'), false, '底部输入盒流光伪元素应已彻底移除');
  assert.equal(cssText.includes('.zw-pill-pop'), false, '顶栏状态栏废弃下拉大面板样式应已彻底移除');

  const appJsx = fs.readFileSync(path.resolve(__dirname, '../src/App.jsx'), 'utf8');
  const agentTurnJs = fs.readFileSync(path.resolve(__dirname, '../src/hooks/useAgentTurn.js'), 'utf8');
  assert.equal(appJsx.includes('已立即停止当前执行并恢复可对话状态'), false, '停止对话后不得弹出冗余 Toast');
  assert.equal(agentTurnJs.includes('已立即停止当前执行并恢复可对话状态'), false, '停止对话后不得弹出冗余 Toast');
  assert.equal(appJsx.includes('taskSessionsForPill'), false, 'App.jsx 不得残留已废弃的 taskSessionsForPill 绑定');
  assert.equal(appJsx.includes('DynamicPill'), false, 'App.jsx 不得残留已移除的 DynamicPill 引用');
  assert.equal(fs.existsSync(path.resolve(__dirname, '../src/components/DynamicPill.jsx')), false, 'DynamicPill.jsx 应已物理删除');

  // 2) 验证 web-member-bridge 禁用及本地服务探测不再扫描 CC Switch / 喜鹊
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-p8-clean-'));
  try {
    await assert.rejects(
      () => cliBridge.executeWebSessionMediaGen({ providerId: 'google_flow', kind: 'image', outPath: path.join(tmpRoot, 'x.png') }),
      /已移除/,
    );
    const localDetected = await cliBridge.detectLocalProxySoftwares({
      homeDir: tmpRoot,
      fetchImpl: async () => { throw new Error('offline'); },
    });
    assert.equal(localDetected.some((d) => d.id === 'magpie' || d.id === 'cc_switch'), false, '绝不能再扫描喜鹊 Magpie 或 CC Switch');
    assert.ok(localDetected.some((d) => d.id === 'ollama') && localDetected.some((d) => d.id === 'lmstudio'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('22. 阶段八/重构：内置 6 大导演角色 Skills 按需注入且 capture_app_screen_recording 工具就绪', async (t) => {
  const extHost = require('../electron/services/extension-host.cjs');
  const ff = requireFfmpeg(t);
  if (!ff) return;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-p8-skills-'));
  const extDir = path.join(tmpRoot, 'extensions');
  const outRoot = path.join(tmpRoot, 'outputs');
  try {
    const ensured = extHost.ensureBuiltInDirectorSkills(extDir);
    assert.equal(ensured.length, 6, '应预置 6 大专业垂直导演角色 Skills');
    const listed = extHost.listExtensions(extDir);
    assert.equal(listed.filter((e) => e.builtinRole).length, 6, 'listExtensions 应透传 6 个 builtinRole 导演角色');
    const catalog = getAgentToolsCatalog('auto', { outputBaseDir: outRoot });
    const recTool = catalog.find((t) => t.name === 'capture_app_screen_recording');
    assert.equal(Boolean(recTool), true, '工具目录必须注册 capture_app_screen_recording');
    assert.equal(recTool.requiresApproval, false, '真实工作台自动录屏应设为安全自动放行');

    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({ baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', llmModel: 'deepseek-chat', apiProtocol: 'openai_chat' }),
      getFfmpegInfo: () => ff,
      getOutputBaseDir: () => outRoot,
      getUserWorkflowsDir: () => tmpRoot,
      getExtensionsDir: () => extDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all' } }),
      captureWorkspaceMotionFrames: async ({ outDir: frameDir }) => {
        fs.mkdirSync(frameDir, { recursive: true });
        const { execFileSync } = require('child_process');
        const created = [];
        for (let i = 1; i <= 4; i++) {
          const p = path.join(frameDir, `ws-frame-${String(i).padStart(4, '0')}.png`);
          execFileSync(ff.ffmpegPath, ['-y', '-f', 'lavfi', '-i', 'color=c=#182026:s=1280x720', '-frames:v', '1', p], { stdio: 'ignore' });
          created.push(p);
        }
        return created;
      },
    });

    // 验证空对话未选导演角色时，不盲目注入内置导演 Skill 且空对话 systemPrompt 极简瘦身
    let idleSysPrompt = '';
    await orch.runAgentTurn({
      sessionId: 'sess_p8_idle_check',
      chatSessionId: 'chat_p8_idle_check',
      sop: null,
      directorSkillIds: [],
      userMessage: '你好',
      fetchImpl: async (_u, opts) => {
        const body = JSON.parse(opts.body || '{}');
        idleSysPrompt = body.messages[0].content || '';
        return mockJsonRes({ choices: [{ message: { role: 'assistant', content: '你好，随时开始。' } }] });
      },
    });
    assert.equal(idleSysPrompt.includes('电商投流爆款导演'), false, '未挂载时绝不应无脑注入内置导演角色');
    assert.equal(idleSysPrompt.includes('科技产品与代码动效导演'), false, '未挂载时绝不应无脑注入内置导演角色');
    assert.equal(idleSysPrompt.includes('currentInputs'), false, '空对话未绑定 SOP 时绝不应注入空 currentInputs');

    let callStep = 0;
    const res = await orch.runAgentTurn({
      sessionId: 'sess_p8_rec',
      chatSessionId: 'chat_p8_rec',
      sop: { meta: { id: 's1', name: '导演技能实测' }, nodes: [], edges: [] },
      directorSkillIds: ['director_tech_motion'],
      userMessage: '帮我录制工作台推镜素材',
      fetchImpl: async (_u, opts) => {
        callStep += 1;
        const body = JSON.parse(opts.body || '{}');
        if (callStep === 1) {
          assert.equal(body.messages[0].content.includes('科技产品与代码动效导演'), true, '按需挂载的导演角色 Skill 必须精准注入 System Prompt');
          assert.equal(body.messages[0].content.includes('电商投流爆款导演'), false, '未选中的其他内置导演角色绝不得注入');
          return mockJsonRes({
            choices: [{
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [{ id: 'tr1', type: 'function', function: { name: 'capture_app_screen_recording', arguments: JSON.stringify({ target: 'zaowu_workspace', durationSec: 2, fileName: 'ws_push.mp4' }) } }],
              },
            }],
          });
        }
        return mockJsonRes({ choices: [{ message: { role: 'assistant', content: '工作台推镜视频已录制完毕。' } }] });
      },
    });
    assert.equal(Boolean(res.mediaArtifact?.mp4Path && fs.existsSync(res.mediaArtifact.mp4Path)), true, 'capture_app_screen_recording 必须真实产出会话 MP4');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('23. 阶段九：无限画布单卡/主对话框动态探测思考程度，且已彻底清除网页会员反代通道', async () => {
  // 1) 前端静态结构验证：无限画布操作栏可下拉切换并手输自定义模型，主对话框菜单使用真实探测思考程度
  const infJsx = [
    '../src/components/InfiniteCanvasView.jsx',
    '../src/components/infinite/CardNode.jsx',
    '../src/components/infinite/PromptToolbar.jsx',
    '../src/components/infinite/node-runner.js',
    '../src/components/infinite/AssetsAndBoardsDrawer.jsx',
  ]
    .map((rel) => {
      const fp = path.resolve(__dirname, rel);
      return fs.existsSync(fp) ? fs.readFileSync(fp, 'utf8') : '';
    })
    .join('\n');
  assert.equal(infJsx.includes('buildNodeModelOptions'), true, '无限画布必须提供按节点类型聚合的模型选项');
  assert.equal(/toolbar\.customModelOption/.test(infJsx), true, '无限画布必须支持自定义输入模型名');
  assert.equal(infJsx.includes('model: nodeModel'), true, '无限画布运行节点必须透传单卡自定义模型');
  assert.equal(infJsx.includes('aspectRatio: target.data?.ratio'), true, '无限画布生图必须透传卡片画幅比例');

  const dpJsx = fs.readFileSync(path.resolve(__dirname, '../src/components/DirectorPanel.jsx'), 'utf8');
  assert.equal(dpJsx.includes('customLlmDraft'), false, '主对话框模型菜单已移除畸形手输自定义模型框');
  assert.equal(dpJsx.includes('zw-mdl-sub'), true, '主对话框模型菜单应提供 Antigravity 风格二级思考程度子菜单');
  assert.equal(dpJsx.includes('probeModelThinking'), true, '主对话框模型菜单应调用真实思考程度探测');
  assert.equal(dpJsx.includes('均衡 (Medium)'), false, '主对话框模型菜单不得硬编码写死三档思考深度');
  assert.equal(dpJsx.includes('zw-at-menu'), true, '主对话框应提供 @ 智能内联唤起菜单');
  assert.equal(dpJsx.includes('is-skill'), true, '主对话框顶部应支持按需挂载导演角色胶囊');

  // 2) 后端验证：网页反代通道已彻底移除
  assert.deepEqual(cliBridge.WEB_SESSION_SPECS, []);
  await assert.rejects(
    () => cliBridge.executeWebSessionMediaGen({
      providerId: 'google_gemini',
      kind: 'image',
      model: 'gemini-web-imagen',
      prompt: 'test',
      outPath: path.join(os.tmpdir(), 'must-not-exist.png'),
    }),
    /已移除/,
  );
});

test('24. 重构回归：跨对话 SOP/Skill 显式清空隔离、设置减法与模型中心轻量化', () => {
  const sessionStore = require('../electron/services/session-store.cjs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-sess-iso-'));
  try {
    const s1 = sessionStore.createNewSession(tmpDir, { title: '对话一' });
    sessionStore.saveSession(tmpDir, {
      ...s1,
      sopPath: 'C:/mock/demo.sop.json',
      sopInputs: { topic: '短片A' },
      sopSnapshot: { meta: { id: 'sop_a', name: '模板A' }, nodes: [{ id: 'n1' }], edges: [] },
      directorSkillIds: ['director_ecommerce_ad'],
    });
    const loaded1 = sessionStore.loadSession(tmpDir, s1.id);
    assert.equal(loaded1.sopPath, 'C:/mock/demo.sop.json');
    assert.deepEqual(loaded1.sopInputs, { topic: '短片A' });
    assert.equal(loaded1.sopSnapshot.meta.id, 'sop_a');
    assert.deepEqual(loaded1.directorSkillIds, ['director_ecommerce_ad']);

    // 显式清空覆盖旧值不得回弹
    sessionStore.saveSession(tmpDir, {
      ...loaded1,
      sopPath: '',
      sopInputs: {},
      sopSnapshot: null,
      directorSkillIds: [],
    });
    const cleared = sessionStore.loadSession(tmpDir, s1.id);
    assert.equal(cleared.sopPath, '');
    assert.deepEqual(cleared.sopInputs, {});
    assert.equal(cleared.sopSnapshot, null);
    assert.deepEqual(cleared.directorSkillIds, []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const appSrc = fs.readFileSync(path.resolve(__dirname, '../src/App.jsx'), 'utf8');
  assert.equal(appSrc.includes('zw-top-cubes'), false, 'App.jsx 不得残留积木魔方顶栏渲染');
  assert.equal(appSrc.includes('pulse-on'), false, 'App.jsx 不得残留 pulse-on 类');

  const layoutSrc = fs.readFileSync(path.resolve(__dirname, '../src/components/settings/LayoutCubePage.jsx'), 'utf8');
  assert.equal(layoutSrc.includes('魔方'), false, '界面布局页不得残留积木魔方假开关');

  const appearSrc = fs.readFileSync(path.resolve(__dirname, '../src/components/settings/AppearancePage.jsx'), 'utf8');
  assert.equal(appearSrc.includes('脉冲'), false, '外观页不得残留脉冲特效开关');

  const hubSrc = fs.readFileSync(path.resolve(__dirname, '../src/components/settings/ModelHubPage.jsx'), 'utf8');
  assert.equal(hubSrc.includes('google-flow-imagen-3'), false, '服务商页不得残留硬编码网页反代模型');
  assert.equal(hubSrc.includes('本机 FFmpeg'), false, '服务商页不得残留重复 FFmpeg 卡片');
  assert.equal(/CC\s*Switch|喜鹊|Magpie/i.test(hubSrc), false, '服务商页不得残留 CC Switch / 喜鹊反代逻辑');
  assert.equal(hubSrc.includes('saveSlotBindings'), true, '服务商页槽位切换应调用 saveSlotBindings 自动保存');
  assert.equal(hubSrc.includes('已连接'), true);
  assert.equal(hubSrc.includes('其他服务商'), true);
  assert.equal(hubSrc.includes('ACP 注册表与本地检测'), true);
});
