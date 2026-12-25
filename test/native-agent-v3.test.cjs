'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const ROOT = path.resolve(__dirname, '..');
const sessionStore = require('../electron/services/session-store.cjs');
const modelCapabilities = require('../electron/services/model-capabilities.cjs');
const llmClient = require('../electron/services/llm-client.cjs');
const cliBridge = require('../electron/services/cli-bridge.cjs');
const thinkingTranslator = require('../electron/services/thinking-translator.cjs');
const agentTools = require('../electron/services/agent-tools.cjs');
const { createAgentOrchestrator } = require('../electron/services/agent-orchestrator.cjs');
const updater = require('../electron/services/updater.cjs');
const helpers = require('../shared/director-ui-helpers.cjs');
const i18n = require('../shared/i18n.cjs');

function makeTempDir(prefix = 'zaowu-native-v3-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sha512Base64(buf) {
  return crypto.createHash('sha512').update(buf).digest('base64');
}

test('V3-1: session-store 保护 reasoning 白名单并放宽思考落盘预算（活跃 32KB / 旧消息 12KB）', () => {
  const dir = makeTempDir('zaowu-v3-sess-');
  try {
    const longReasoning = '思考分析步骤。'.repeat(850); // ~17.8KB UTF-8
    const compactReasoning = '早期思考脉络。'.repeat(380); // ~8KB UTF-8
    const messages = [];
    for (let i = 0; i < 14; i += 1) {
      if (i === 0) {
        messages.push({
          id: 'm_0',
          role: 'assistant',
          text: '旧回答正文',
          reasoning: compactReasoning,
          timeline: [{ id: 't0', kind: 'thinking', text: compactReasoning }],
        });
      } else if (i === 13) {
        messages.push({
          id: 'm_13',
          role: 'assistant',
          text: '当前回答正文',
          reasoning: longReasoning,
          timeline: [{ id: 't13', kind: 'thinking', text: longReasoning }],
          hugeExtraPayload: 'x'.repeat(2000),
          toolSteps: [{
            id: 'st_1',
            tool: 'read_file',
            status: 'done',
            durationMs: 12,
            displayAction: 'read',
            displayTarget: 'electron/services/session-store.cjs',
            diffStats: { added: 3, removed: 1 },
            summary: '已读取 electron/services/session-store.cjs',
          }],
        });
      } else {
        messages.push({ id: `m_${i}`, role: i % 2 === 0 ? 'user' : 'assistant', text: `消息 ${i}` });
      }
    }
    sessionStore.saveSession(dir, { id: 'sess_reasoning_v3', title: '思考保护', messages });
    const loaded = sessionStore.loadSession(dir, 'sess_reasoning_v3');
    assert.equal(loaded.messages[0].reasoning, compactReasoning, 'compact 旧消息 reasoning 应在 12KB 预算内完整保留');
    assert.equal(loaded.messages[13].reasoning, longReasoning, '活跃消息 reasoning 应在 32KB 预算内完整保留');
    assert.equal(loaded.messages[13].hugeExtraPayload, undefined, '非白名单大字段仍应清理');
    assert.equal(loaded.messages[13].toolSteps[0].displayTarget, 'electron/services/session-store.cjs');
    assert.deepEqual(loaded.messages[13].toolSteps[0].diffStats, { added: 3, removed: 1 });

    // 验证当 timeline 仅含 thinking 且超极端总预算被瘦身时，仍兜底回填并完整保留 msg.reasoning
    const onlyTlReasoning = '极端预算思考记录。'.repeat(1000); // ~27KB
    const slimmed = sessionStore.slimMessageForStorage({
      id: 'm_tl_only',
      role: 'assistant',
      text: '正文'.repeat(1000),
      timeline: [
        { id: 'thk_1', kind: 'thinking', text: onlyTlReasoning },
        { id: 'txt_1', kind: 'text', text: '重复过程文本'.repeat(1000) },
      ],
    });
    assert.equal(slimmed.reasoning, onlyTlReasoning, 'timeline 瘦身时必须回填并保留 msg.reasoning');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V3-2: llm-client 与 model-capabilities 完整支持 Responses summary/delta/done/completed、Chat 兼容字段及纯思考流保留', async () => {
  const respParams = modelCapabilities.buildApiThinkingParams({
    protocol: 'openai_responses',
    providerId: 'openai',
    modelId: 'gpt-5',
    thoughtLevel: 'high',
  });
  assert.deepEqual(respParams, { reasoning: { effort: 'high', summary: 'auto' } });

  const state = {};
  const ev1 = llmClient.parseSingleSseEvent('openai_responses', { type: 'response.reasoning_text.delta', delta: '第一步' }, state);
  const ev2 = llmClient.parseSingleSseEvent('openai_responses', { type: 'response.reasoning_text.done', text: '第一步（重复兜底）' }, state);
  const ev3 = llmClient.parseSingleSseEvent('openai_responses', {
    type: 'response.completed',
    response: { output: [{ type: 'reasoning', summary: [{ text: '完成兜底' }] }] },
  }, state);
  assert.equal(ev1.reasoning, '第一步');
  assert.equal(ev2.reasoning, '', '已收 delta 时 *.done 不应重复拼接');
  assert.equal(ev3.reasoning, '', '已收 delta 时 response.completed 不应重复拼接');

  const fallbackState = {};
  const evDone = llmClient.parseSingleSseEvent('openai_responses', { type: 'response.reasoning_summary_text.done', text: '无delta兜底' }, fallbackState);
  assert.equal(evDone.reasoning, '无delta兜底');

  const compState = {};
  const evComp = llmClient.parseSingleSseEvent('openai_responses', {
    type: 'response.completed',
    response: { output: [{ type: 'reasoning', content: [{ text: 'completed内思考' }] }] },
  }, compState);
  assert.equal(evComp.reasoning, 'completed内思考');

  assert.equal(
    llmClient.extractReasoningFromApiResponse('openai_responses', {
      output: [{ type: 'reasoning', summary: [{ text: '摘要A' }], content: [{ text: '详情B' }] }],
    }),
    '摘要A\n详情B',
  );
  assert.equal(
    llmClient.extractReasoningFromApiResponse('openai_chat', {
      choices: [{ message: { thinking: 'compat-thinking' } }],
    }),
    'compat-thinking',
  );
  assert.equal(
    llmClient.extractReasoningFromApiResponse('openai_chat', {
      choices: [{ message: { thought: 'compat-thought' } }],
    }),
    'compat-thought',
  );
  assert.equal(
    llmClient.extractReasoningFromApiResponse('openai_chat', {
      choices: [{ message: { reasoning_details: [{ text: 'd1' }, { summary: 'd2' }] } }],
    }),
    'd1\nd2',
  );

  // 未闭合 <think> 标签支持
  assert.equal(llmClient.extractInlineThinkTag('<think>截断的思考内容'), '截断的思考内容');
  assert.equal(llmClient.stripReasoningTags('前面正文<think>未闭合思考'), '前面正文');

  // 流式仅返回思考无正文时保留 reasoning 不报错吞掉
  const sseBody = [
    'data: {"choices":[{"delta":{"reasoning_content":"深入推理中..."}}]}\n\n',
    'data: [DONE]\n\n',
  ].join('');
  const streamRes = await llmClient.callChatCompletion({
    baseUrl: 'https://mock.local/v1',
    apiKey: 'sk-mock',
    model: 'gpt-5',
    apiProtocol: 'openai_chat',
    preferStream: true,
    fetchImpl: async () => new Response(sseBody, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    }),
  });
  assert.equal(streamRes.reasoning, '深入推理中...');
  assert.equal(streamRes.content, '');
  assert.equal(streamRes.reasoningOnly, true);
});

test('V3-3: cli-bridge 与 acp-client 均接入 stream-tag-splitter 分流内联 <think> 标签', async () => {
  const deltas = [];
  const res = await cliBridge.runCliChatCompletion({
    cliId: 'claude',
    model: 'claude-sonnet-4-5',
    userPrompt: 'hi',
    resolveBinaryImpl: () => 'mock-claude.exe',
    onStreamDelta: (ev) => deltas.push(ev),
    spawnImpl: () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.stdin = { on() {}, write() {}, end() {} };
      child.kill = () => {};
      setImmediate(() => {
        child.stdout.emit('data', Buffer.from('<thi', 'utf8'));
        child.stdout.emit('data', Buffer.from('nk>这是跨分片思考</think>最终正文回复', 'utf8'));
        child.emit('close', 0);
      });
      return child;
    },
  });
  assert.equal(res.reasoning, '这是跨分片思考');
  assert.equal(res.cleanText, '最终正文回复');
  assert.equal(deltas.filter((d) => d.type === 'thinking').map((d) => d.delta).join(''), '这是跨分片思考');
  assert.equal(deltas.filter((d) => d.type === 'text').map((d) => d.delta).join(''), '最终正文回复');

  const acpSrc = fs.readFileSync(path.join(ROOT, 'electron/services/acp-client.cjs'), 'utf8');
  assert.match(acpSrc, /createStreamTagSplitter\(\{\s*suppressLegacyProtocolTags:\s*false\s*\}\)/);
  assert.match(acpSrc, /msgSplitter\.flush\(emitAcpSplitEvent\)/);
});

test('V3-4: thinking-translator 放宽超时至 45000ms 并分批翻译英文思考', async () => {
  thinkingTranslator.clearTranslationCache();
  assert.equal(thinkingTranslator.DEFAULT_TIMEOUT_MS, 45000);
  const batchSizes = [];
  const seenTimeouts = [];
  const paras = Array.from({ length: 7 }, (_, i) => `This is reasoning paragraph number ${i + 1} with enough English words to trigger translation.`);
  const out = await thinkingTranslator.translateThinkingText({
    text: paras.join('\n\n'),
    localEngine: {
      isReady: () => true,
      translateBatch: async (inputs, opts) => {
        batchSizes.push(inputs.length);
        seenTimeouts.push(opts.timeoutMs);
        if (batchSizes.length === 2) throw new Error('simulated batch timeout');
        return inputs.map((s, idx) => `译文_${batchSizes.length}_${idx + 1}`);
      },
    },
  });
  assert.deepEqual(batchSizes, [3, 3, 1]);
  assert.ok(seenTimeouts.every((t) => t === 45000));
  assert.equal(out.ok, true);
  assert.equal(out.partial, true);
  assert.match(out.translatedText, /译文_1_1/);
  assert.match(out.translatedText, /paragraph number 4/);
  assert.match(out.translatedText, /译文_3_1/);
});

test('V3-5: 4 个原生文件工具、沙盒边界、相对路径、diffStats 与只读命令白名单', async () => {
  const ws = makeTempDir('zaowu-v3-ws-');
  const outside = makeTempDir('zaowu-v3-out-');
  try {
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'src/demo.js'), 'line1\nconst target = "hello";\nline3\nline4\n', 'utf8');
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret', 'utf8');

    assert.equal(agentTools.ASK_ALLOWED_TOOLS.has('read_file'), true);
    assert.equal(agentTools.ASK_ALLOWED_TOOLS.has('list_directory'), true);
    assert.equal(agentTools.ASK_ALLOWED_TOOLS.has('search_files'), true);
    assert.equal(agentTools.ASK_ALLOWED_TOOLS.has('edit_file'), false);
    assert.equal(agentTools.PLAN_ALLOWED_TOOLS.has('read_file'), true);
    assert.equal(agentTools.PLAN_ALLOWED_TOOLS.has('list_directory'), true);
    assert.equal(agentTools.PLAN_ALLOWED_TOOLS.has('search_files'), true);
    assert.equal(agentTools.PLAN_ALLOWED_TOOLS.has('edit_file'), false);

    assert.equal(agentTools.isSafeReadOnlyCommand('rg -n hello src', { workspaceDir: ws }), true);
    assert.equal(agentTools.isSafeReadOnlyCommand('findstr /n hello src\\demo.js', { workspaceDir: ws }), true);
    assert.equal(agentTools.isSafeReadOnlyCommand('Get-ChildItem -Path src -File', { workspaceDir: ws }), true);
    assert.equal(agentTools.isSafeReadOnlyCommand('Get-Content -Path src\\demo.js -TotalCount 5', { workspaceDir: ws }), true);
    assert.equal(agentTools.isSafeReadOnlyCommand('rg --pre sh hello src', { workspaceDir: ws }), false);
    assert.equal(agentTools.isSafeReadOnlyCommand('Get-Content -Path src\\demo.js -Wait', { workspaceDir: ws }), false);
    assert.equal(agentTools.isSafeReadOnlyCommand('rg hello src > out.txt', { workspaceDir: ws }), false);

    const exec = agentTools.createAgentToolExecutor({});
    const common = { outDir: ws, workspaceDir: ws, outputBaseDir: ws, extensionsDir: path.join(ws, 'ext'), uiPrefs: {} };

    const lsRes = await exec.runSingleTool({ toolName: 'list_directory', args: { path: 'src' }, ...common });
    assert.equal(lsRes.data.relPath, 'src');
    assert.equal(lsRes.data.isDirectory, true);
    assert.equal(lsRes.data.entries[0].relPath, 'src/demo.js');

    const rdRes = await exec.runSingleTool({ toolName: 'read_file', args: { path: 'src/demo.js', startLine: 2, endLine: 3 }, ...common });
    assert.equal(rdRes.data.relPath, 'src/demo.js');
    assert.equal(rdRes.data.totalLines, 5);
    assert.match(rdRes.data.content, /2: const target = "hello";/);

    const srRes = await exec.runSingleTool({ toolName: 'search_files', args: { pattern: '*.js', query: 'target' }, ...common });
    assert.equal(srRes.data.totalMatches, 1);
    assert.equal(srRes.data.matches[0].relPath, 'src/demo.js');
    assert.equal(srRes.data.matches[0].line, 2);

    const edRes = await exec.runSingleTool({
      toolName: 'edit_file',
      args: { path: 'src/demo.js', oldText: 'const target = "hello";', newText: 'const target = "world";\nconst extra = true;' },
      ...common,
    });
    assert.equal(edRes.data.relPath, 'src/demo.js');
    assert.deepEqual(edRes.data.diffStats, { added: 2, removed: 1 });

    const wrRes = await exec.runSingleTool({
      toolName: 'workspace_file_write',
      args: { filePath: 'src/demo.js', content: 'only-one-line\n' },
      ...common,
    });
    assert.equal(wrRes.data.relPath, 'src/demo.js');
    assert.equal(wrRes.data.isDirectory, false);
    assert.ok(wrRes.data.diffStats.removed >= 1);

    await assert.rejects(
      () => exec.runSingleTool({ toolName: 'read_file', args: { path: path.join(outside, 'secret.txt') }, ...common }),
      /受管/,
    );
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('V3-6: Wrench 语义汇总函数与精简占位符文案', () => {
  const steps = [
    { tool: 'run_shell_command', command: 'git status -s', status: 'done' },
    { tool: 'read_file', displayTarget: 'src/App.jsx', status: 'done' },
    { tool: 'read_file', displayTarget: 'src/main.jsx', status: 'done' },
    { tool: 'edit_file', displayTarget: 'shared/i18n.cjs', status: 'error' },
    { tool: 'fallback_llm_switch', status: 'done' },
    { tool: 'ask_user_choices', status: 'done' },
    { tool: 'run_shell_command', status: 'denied', internalGuard: true },
  ];
  assert.equal(helpers.classifyToolAction(steps[0]), 'command');
  assert.equal(helpers.classifyToolAction(steps[1]), 'read');
  assert.equal(helpers.classifyToolAction(steps[3]), 'edit');
  assert.equal(helpers.classifyToolAction(steps[4]), 'skip');
  assert.equal(helpers.classifyToolAction(steps[5]), 'skip');
  assert.equal(helpers.classifyToolAction(steps[6]), 'skip');
  assert.equal(helpers.formatToolActionVerb(steps[1]), '读取');
  assert.equal(helpers.formatToolActionVerb({ tool: 'list_directory', isDirectory: true, status: 'done' }), '列出目录');
  assert.equal(helpers.resolveStepDisplayTarget({ tool: 'run_shell_command', argsPreview: '$ git status -s' }), 'git status -s');
  assert.equal(helpers.formatToolGroupSummary(steps), '已运行 1 条命令、已读取 2 个文件、已编辑 1 个文件 · 1 个失败');
  assert.equal(helpers.formatToolGroupSummary([{ tool: 'read_file', status: 'cancelled' }]), '已读取 1 个文件 · 1 个已中止');
  assert.equal(helpers.formatToolGroupSummary(steps, { isEn: true }), 'Ran 1 command, Read 2 files, Edited 1 file · 1 failed');

  const zhT = i18n.createTranslator('zh-CN');
  for (const key of ['mode.agent.placeholder', 'mode.plan.placeholder', 'mode.ask.placeholder', 'chat.steerPlaceholder', 'chat.planAdjustPlaceholder', 'chat.askPlaceholder']) {
    const text = zhT(key);
    assert.ok(text.length >= 6 && text.length <= 20, `${key} 应控制在 6~20 字，实测 ${text.length}: ${text}`);
  }
  for (const mode of ['agent', 'plan', 'ask']) {
    const p = helpers.CHAT_MODE_META[mode].placeholder;
    assert.ok(p.length >= 6 && p.length <= 20, `CHAT_MODE_META.${mode}.placeholder 过长: ${p}`);
  }
});

test('V3-7: 提示词 <= 640 字符、禁止普通 JSON 隐式弹 SOP 卡、离线不强塞假 SOP 及 IPC 异步加载', async () => {
  const tmpDir = makeTempDir('zaowu-v3-orch-');
  try {
    let seenSys = '';
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'k',
        llmModel: 'mock-llm',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'auto' } }),
    });
    const res = await orch.runAgentTurn({
      sessionId: 'turn_v3_json',
      chatSessionId: 'chat_v3_json',
      chatMode: 'agent',
      userMessage: '帮我分析这个节点结构',
      fetchImpl: async (_url, init = {}) => {
        const body = JSON.parse(init.body || '{}');
        seenSys = body.messages?.[0]?.content || '';
        return new Response(JSON.stringify({
          choices: [{ message: { content: '```json\n{"nodes":[{"id":"n1","title":"示例"}]}\n```' } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });
    assert.ok(seenSys.length <= 640, `System Prompt 应 <= 640 字符，实测 ${seenSys.length}`);
    assert.equal(res.blueprint, null, '普通 JSON 讨论文本不得隐式转为 SOP 卡片');

    const offlineOrch = createAgentOrchestrator({
      getProviderConfig: () => ({ baseUrl: '', apiKey: '', llmModel: '' }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
    });
    const offRes = await offlineOrch.runAgentTurn({
      sessionId: 'turn_v3_off',
      chatSessionId: 'chat_v3_off',
      userMessage: '帮我搭一条电商投流 SOP',
    });
    assert.equal(offRes.modeUsed, 'fallback');
    assert.equal(offRes.fallbackNotice?.code, 'NO_LLM_CONFIGURED');
    assert.equal(offRes.sopEntry, null, '离线分支不应强塞假 SOP');
    assert.equal(offRes.blueprint, null);

    const sessionsIpcSrc = fs.readFileSync(path.join(ROOT, 'electron/ipc/sessions.cjs'), 'utf8');
    assert.match(sessionsIpcSrc, /await sessionStore\.loadSessionAsync\(/);
    assert.match(sessionsIpcSrc, /nextPayload\.summaryMemo === undefined/);

    const orchSrc = fs.readFileSync(path.join(ROOT, 'electron/services/agent-orchestrator.cjs'), 'utf8');
    assert.match(orchSrc, /paused:\s*true[\s\S]*reasoning:\s*collectedReasonings\.join\('\\n\\n'\)\.trim\(\)/);
    assert.match(orchSrc, /开放全部 29 个创作、无限画布与媒体生成工具/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('V3-8: 同版本热更新防缓存查询串、指纹持久化 commit/builtAt、防重入与 workflow 校验', async () => {
  const installer = crypto.randomBytes(64 * 1024);
  const sha512 = sha512Base64(installer);
  const fileName = 'ZaoWu-0.0.8-x64-Setup.exe';
  const reqUrls = [];
  let dlHits = 0;

  const server = http.createServer((req, res) => {
    reqUrls.push(req.url);
    const pathname = decodeURIComponent(req.url.split('?')[0]);
    if (pathname === '/latest.yml') {
      res.writeHead(200, { 'Content-Type': 'text/yaml' });
      res.end(`version: 0.0.8\npath: ${fileName}\nsha512: ${sha512}\nreleaseDate: '2099-01-01T00:00:00.000Z'\n`);
      return;
    }
    if (pathname === '/build-fingerprint.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: '0.0.8', commit: 'newcommit123', builtAt: '2099-01-01T00:00:00.000Z' }));
      return;
    }
    if (pathname === `/${fileName}`) {
      dlHits += 1;
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': installer.length });
      setTimeout(() => res.end(installer), 30);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = makeTempDir('zaowu-v3-upd-');
  try {
    const feedUrl = `http://127.0.0.1:${server.address().port}`;
    const fpPaths = {
      userDataFpPath: path.join(dir, 'updater-fingerprint.json'),
      bundleFpPath: path.join(dir, 'build-fingerprint.json'),
      downloadDir: path.join(dir, 'updates'),
    };
    const svc = updater.createUpdateService({
      app: { getVersion: () => '0.0.8', isPackaged: true, quit() {} },
      getWindow: () => null,
      env: { ZAOWU_UPDATE_FEED: feedUrl },
      fingerprintPaths: fpPaths,
      launchInstallerImpl: () => {},
    });

    const checked = await svc.check();
    assert.equal(checked.ok, true);
    assert.ok(reqUrls.some((u) => /^\/latest\.yml\?t=\d+$/.test(u)), 'latest.yml 应附加 ?t= 防 CDN 缓存');
    assert.ok(reqUrls.some((u) => /^\/build-fingerprint\.json\?t=\d+$/.test(u)), 'build-fingerprint.json 应附加 ?t= 防 CDN 缓存');
    assert.equal(svc.getState().remoteCommit, 'newcommit123');
    assert.equal(svc.getState().remoteBuiltAt, '2099-01-01T00:00:00.000Z');

    const [d1, d2] = await Promise.all([svc.download(), svc.download()]);
    assert.equal(d1.ok, true);
    assert.equal(d2.inFlight, true, '并发双击 download 应命中互斥保护');
    assert.equal(dlHits, 1, '互斥保护期间只能发起 1 次真实下载');

    const inst = svc.install();
    assert.equal(inst.ok, true);
    const savedFp = JSON.parse(fs.readFileSync(fpPaths.userDataFpPath, 'utf8'));
    assert.equal(savedFp.commit, 'newcommit123');
    assert.equal(savedFp.builtAt, '2099-01-01T00:00:00.000Z');
    svc.dispose();

    const winWf = fs.readFileSync(path.join(ROOT, '.github/workflows/release-windows.yml'), 'utf8');
    assert.doesNotMatch(winWf, /@v7\b/);
    assert.match(winWf, /actions\/checkout@v4/);
    assert.match(winWf, /actions\/setup-node@v4/);
    assert.match(winWf, /release\/build-fingerprint\.json/);

    const allWf = fs.readFileSync(path.join(ROOT, '.github/workflows/release-all-platforms.yml'), 'utf8');
    assert.match(allWf, /build-fingerprint-\$\{\{\s*matrix\.os\s*\}\}\.json/);
    assert.match(allWf, /if \[ -f assets\/latest\.yml \] && \[ -f assets\/build-fingerprint-windows-latest\.json \]/);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
