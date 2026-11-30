'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { EventEmitter } = require('node:events');

const llmClient = require('../electron/services/llm-client.cjs');
const cliBridge = require('../electron/services/cli-bridge.cjs');
const commandBusMod = require('../electron/services/command-bus.cjs');
const runHistoryMod = require('../electron/services/run-history-store.cjs');
const agentOrchestratorMod = require('../electron/services/agent-orchestrator.cjs');
const architectDirector = require('../electron/services/architect-director.cjs');
const contextIngest = require('../electron/services/context-ingest.cjs');
const textCreativeEngine = require('../electron/services/text-creative-engine.cjs');

function encodePdfUtf16BeHex(text) {
  const bytes = [0xfe, 0xff];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    bytes.push((code >> 8) & 0xff, code & 0xff);
  }
  return Buffer.from(bytes).toString('hex').toUpperCase();
}

function buildMinimalFlatePdf(streamText) {
  const compressed = zlib.deflateSync(Buffer.from(streamText, 'latin1'));
  const head = Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`,
    'latin1',
  );
  const tail = Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1');
  return Buffer.concat([head, compressed, tail]);
}

test('AG01: 工具调用参数 JSON 截断或非法时严禁静默吞为空对象，并阻止工具执行', async () => {
  // 1. 非流式响应截断 JSON 参数
  const nonStreamCalls = llmClient.extractToolCallsFromApiResponse('openai_chat', {
    choices: [
      {
        message: {
          tool_calls: [
            {
              id: 'call_bad_1',
              function: {
                name: 'read_external_context',
                arguments: '{"target": "D:/docs/report.md", "offset": ',
              },
            },
          ],
        },
      },
    ],
  });
  assert.equal(nonStreamCalls.length, 1);
  assert.equal(nonStreamCalls[0].name, 'read_external_context');
  assert.ok(nonStreamCalls[0].argsParseError, '截断 JSON 必须产出 argsParseError');
  assert.match(nonStreamCalls[0].rawArgs, /report\.md/);

  // 2. 流式 SSE 拼接后非对象 JSON（数组）
  const sseBad = [
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_arr","function":{"name":"inspect_workspace","arguments":"[1,2,3]"}}]}}]}',
    'data: [DONE]',
  ].join('\n');
  const parsedSse = llmClient.parseSseResponseText('openai_chat', sseBad);
  assert.equal(parsedSse.toolCalls.length, 1);
  assert.ok(parsedSse.toolCalls[0].argsParseError, '数组参数必须产出 argsParseError');

  // 3. 编排器遇到 argsParseError 时必须阻止工具执行并要求模型重发
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-ag01-'));
  let llmRound = 0;
  let sawParseErrorToolMsg = false;
  const mockFetch = async (_url, opts) => {
    llmRound += 1;
    const body = JSON.parse(opts.body);
    if (llmRound === 1) {
      return {
        ok: true,
        status: 200,
        headers: new Map([['content-type', 'application/json']]),
        text: async () => JSON.stringify({
          model: 'mock-llm',
          choices: [
            {
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'call_trunc',
                    type: 'function',
                    function: {
                      name: 'workspace_file_write',
                      arguments: '{"filePath":"should-not-write.txt","content":"abc',
                    },
                  },
                ],
              },
            },
          ],
        }),
      };
    }
    const toolMsg = (body.messages || []).find((m) => m.role === 'tool' && m.tool_call_id === 'call_trunc');
    if (toolMsg && String(toolMsg.content).includes('argsParseError')) {
      sawParseErrorToolMsg = true;
    }
    return {
      ok: true,
      status: 200,
      headers: new Map([['content-type', 'application/json']]),
      text: async () => JSON.stringify({
        model: 'mock-llm',
        choices: [{ message: { content: '已收到参数错误提示，本次未写入文件。' } }],
      }),
    };
  };

  try {
    const orchestrator = agentOrchestratorMod.createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'https://mock.local/v1',
        apiKey: 'test-key',
        llmModel: 'mock-llm',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
    });

    const turn = await orchestrator.runAgentTurn({
      sessionId: 'sess_ag01',
      sop: { meta: { id: 's1', name: '测试流程' }, nodes: [], edges: [] },
      userMessage: '帮我写一个文件',
      fetchImpl: mockFetch,
    });
    assert.equal(sawParseErrorToolMsg, true, '必须将 argsParseError 通过 tool 消息回传给模型');
    assert.equal(fs.existsSync(path.join(tmpDir, 'should-not-write.txt')), false, '截断参数不得触发实际文件写入');
    assert.equal(turn.toolSteps[0].status, 'error');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AG02: openai_responses 流式 delta 后再收 output_text.done 与 completed 绝不重复追加文本', async () => {
  const sseWithDelta = [
    'data: {"type":"response.output_text.delta","delta":"你好，"}',
    'data: {"type":"response.output_text.delta","delta":"世界！"}',
    'data: {"type":"response.output_text.done","text":"你好，世界！"}',
    'data: {"type":"response.completed","response":{"model":"gpt-5","output_text":"你好，世界！"}}',
    'data: [DONE]',
  ].join('\n');

  const parsed1 = llmClient.parseSseResponseText('openai_responses', sseWithDelta);
  assert.equal(parsed1.content, '你好，世界！', '有 delta 时 done/completed 不得重复拼接');
  assert.equal(parsed1.modelUsed, 'gpt-5');

  // 流式 ReadableStream 读取路径同样不重复
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(`${sseWithDelta}\n`));
      controller.close();
    },
  });
  const deltas = [];
  const consumed = await llmClient.consumeStreamingBody(
    'openai_responses',
    { body: stream },
    (ev) => { if (ev.type === 'text') deltas.push(ev.delta); },
  );
  assert.equal(consumed.content, '你好，世界！');
  assert.equal(deltas.join(''), '你好，世界！');

  // 无增量 delta 时，done 兜底一次，completed 不再二次追加
  const sseNoDelta = [
    'data: {"type":"response.output_text.done","text":"仅整包返回"}',
    'data: {"type":"response.completed","response":{"output_text":"仅整包返回"}}',
  ].join('\n');
  const parsed2 = llmClient.parseSseResponseText('openai_responses', sseNoDelta);
  assert.equal(parsed2.content, '仅整包返回');
});

test('AG03: anthropic_messages 支持动态 maxTokens（默认 8192，不写死上限）', () => {
  const defaultPayloads = llmClient.buildProtocolPayloads({
    protocol: 'anthropic_messages',
    model: 'claude-sonnet-4-5',
    systemPrompt: 'sys',
    userPrompt: 'hi',
    expectJson: false,
  });
  assert.equal(defaultPayloads[0].max_tokens, 8192);

  const customPayloads = llmClient.buildProtocolPayloads({
    protocol: 'anthropic_messages',
    model: 'claude-sonnet-4-5',
    systemPrompt: 'sys',
    userPrompt: 'hi',
    expectJson: false,
    maxTokens: 16384,
  });
  assert.equal(customPayloads[0].max_tokens, 16384);
  assert.equal(customPayloads[1].max_tokens, 16384);
});

test('AG08: serializeToolDataSafely 裁剪超大工具返回值后仍是合法 JSON 且附带截断提示', () => {
  const hugePayload = {
    ok: true,
    kind: 'md',
    title: '超长调研报告.md',
    offset: 0,
    limit: 8000,
    totalChars: 60000,
    hasMore: true,
    nextOffset: 8000,
    text: '这是一段很长的调研数据正文。'.repeat(2500),
    rows: Array.from({ length: 200 }, (_, i) => ({ idx: i, note: '详细说明'.repeat(40) })),
  };

  const serialized = agentOrchestratorMod.serializeToolDataSafely(hugePayload, 3000);
  assert.ok(serialized.length <= 3400, `序列化后长度应在预算范围内，实际 ${serialized.length}`);
  const parsed = JSON.parse(serialized);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.title, '超长调研报告.md');
  assert.equal(parsed.totalChars, 60000);
  assert.equal(parsed.hasMore, true);
  assert.match(serialized, /已截断：原长/);
  assert.match(serialized, /read_external_context/);
});

test('AG09: coerceBlueprintFromLlm 拒绝普通大纲 steps JSON 与缺 kind/type 的伪节点', () => {
  const outlineJson = {
    title: '短剧三集大纲',
    steps: ['第一集：悬疑开场', '第二集：冲突升级', '第三集：反转收尾'],
  };
  assert.equal(architectDirector.coerceBlueprintFromLlm(outlineJson, null, '写三集大纲'), null);

  const malformedNodes = {
    blueprint: {
      nodes: [
        { title: '没有类型的普通条目' },
        { title: '第二个普通条目' },
      ],
    },
  };
  assert.equal(architectDirector.coerceBlueprintFromLlm(malformedNodes, null, '普通清单'), null);

  const validBlueprint = {
    blueprint: {
      meta: { name: '合规短片工作流' },
      nodes: [
        { id: 'n1', title: '需求录入', kind: 'input' },
        { id: 'n2', title: '分镜撰写', kind: 'llm' },
      ],
      edges: [{ source: 'n1', target: 'n2', label: '交付' }],
    },
  };
  const coerced = architectDirector.coerceBlueprintFromLlm(validBlueprint, null, '建流程');
  assert.ok(coerced, '合法工作流蓝图应被正常接纳');
  assert.equal(coerced.nodes.length, 2);
});

test('AG10: CLI 子进程跨 chunk 中文 UTF-8 无乱码、stdin EPIPE 不崩溃且支持异步探测', async () => {
  const fullZh = '公益影像档案馆与多智能体协同剪辑测试成功';
  const fullBuf = Buffer.from(fullZh, 'utf8');
  // 故意把三字节汉字从中间劈开成两片，验证 StringDecoder('utf8') 不乱码
  const splitPoint = 4;
  const mockSpawn = () => {
    const child = new EventEmitter();
    child.pid = 999999;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.write = () => {
      // 模拟子进程秒退触发 EPIPE，必须被内部 error 监听兜住而不抛未捕获异常
      const epipe = new Error('write EPIPE');
      epipe.code = 'EPIPE';
      child.stdin.emit('error', epipe);
    };
    child.stdin.end = () => {};
    child.kill = () => {};
    setImmediate(() => {
      child.stdout.emit('data', fullBuf.subarray(0, splitPoint));
      child.stdout.emit('data', fullBuf.subarray(splitPoint));
      child.emit('close', 0);
    });
    return child;
  };

  const deltas = [];
  const res = await cliBridge.runCliChatCompletion({
    cliId: 'claude',
    model: 'claude-sonnet-4-5',
    userPrompt: 'hello',
    spawnImpl: mockSpawn,
    resolveBinaryImpl: () => '/usr/local/bin/claude',
    onStreamDelta: (ev) => deltas.push(ev.delta),
  });
  assert.equal(res.content, fullZh);
  assert.equal(deltas.join(''), fullZh);
  assert.equal(res.content.includes('\uFFFD'), false, 'UTF-8 分片中文不得出现替换乱码符');

  const detected = await cliBridge.detectCliToolsAsync({ skipVersionProbe: true });
  assert.ok(Array.isArray(detected) && detected.length === 3);
});

test('AG15: PDF 提取支持 FlateDecode 解压中文与英文，扫描件/加密流明确标记 isScannedPdf 且不吐乱码', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-ag15-'));
  try {
    // 1. 合法 FlateDecode 压缩流（包含 UTF-16BE 中文与英文文本）
    const zhHex = encodePdfUtf16BeHex('安吉白茶春季采摘公益纪录片策划案');
    const contentOps = `BT /F1 12 Tf 72 720 Td <${zhHex}> Tj (Spring Harvest Documentary Brief 2026) Tj ET`;
    const validPdfBuf = buildMinimalFlatePdf(contentOps);
    const validPdfPath = path.join(tmpDir, 'valid-flate.pdf');
    fs.writeFileSync(validPdfPath, validPdfBuf);

    const parsedValid = await contextIngest.ingestContextSource({ target: validPdfPath, outDir: tmpDir });
    assert.equal(parsedValid.kind, 'pdf');
    assert.equal(parsedValid.isScannedPdf, false);
    assert.equal(parsedValid.warning, undefined);
    assert.match(parsedValid.text, /安吉白茶春季采摘公益纪录片策划案/);
    assert.match(parsedValid.text, /Spring Harvest Documentary Brief 2026/);

    // 2. 纯图像扫描件 PDF（仅含 Image XObject，无文本流）
    const scannedPdfBuf = Buffer.from(
      '%PDF-1.4\n1 0 obj\n<< /Type /XObject /Subtype /Image /Width 1200 /Height 1600 /Filter /DCTDecode /Length 16 >>\nstream\n\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\nendstream\nendobj\n%%EOF\n',
      'latin1',
    );
    const scannedPath = path.join(tmpDir, 'scanned.pdf');
    fs.writeFileSync(scannedPath, scannedPdfBuf);

    const parsedScanned = await contextIngest.ingestContextSource({ target: scannedPath, outDir: tmpDir });
    assert.equal(parsedScanned.isScannedPdf, true);
    assert.equal(parsedScanned.warning, '该 PDF 为扫描件或加密流，无法直接提取正文');
    assert.equal(parsedScanned.text, '该 PDF 为扫描件或加密流，无法直接提取正文');

    // 3. 乱码/加密流 PDF（低有效字符占比），严禁装成功吐乱码
    const garbledStream = 'BT (\x01\x02\x03\x04\x05\x06\x07\x08\x0e\x0f\x10\x11\x12\x13\x14\x15\x81\x82\x83\x84\x85\x86) Tj ET';
    const encryptedPdfBuf = Buffer.concat([
      Buffer.from('%PDF-1.5\n/Encrypt 9 0 R\n', 'latin1'),
      buildMinimalFlatePdf(garbledStream),
    ]);
    const encryptedPath = path.join(tmpDir, 'encrypted-garbled.pdf');
    fs.writeFileSync(encryptedPath, encryptedPdfBuf);

    const parsedEnc = await contextIngest.ingestContextSource({ target: encryptedPath, outDir: tmpDir });
    assert.equal(parsedEnc.isScannedPdf, true);
    assert.equal(parsedEnc.warning, '该 PDF 为扫描件或加密流，无法直接提取正文');
    assert.equal(parsedEnc.text, '该 PDF 为扫描件或加密流，无法直接提取正文');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AG16: text-creative-engine 彻底清除硬编码造物自我宣传文案与 git clone，按传入主题动态填充', () => {
  const topic = '安吉白茶明前鲜采';
  const painPoints = ['传统采茶损耗高：鲜叶久置易氧化', '冷链运输不透明：消费者难辨产地'];
  const sellingPoints = ['海拔 800 米高山头采', '4 小时锁鲜萎凋工艺', '一罐一码原产地溯源'];
  const ctaText = '立即预约 2026 明前头采茶礼';

  const shots = [
    { shotNo: 1, shotType: '痛点钩子', subtitle: '为什么头采茶总难锁住鲜爽？', narration: '鲜叶离枝四小时就开始失去香气。' },
    { shotNo: 2, shotType: '实景展示', subtitle: '高山云雾茶园清晨直采', narration: '每一片嫩芽都来自海拔八百米核心产区。' },
    { shotNo: 3, shotType: '数据卖点', subtitle: '核心指标与工艺参数公开', narration: '4 小时恒温萎凋，氨基酸含量提升 28%。' },
    { shotNo: 4, shotType: '行动号召', subtitle: '预约今春第一口鲜爽', narration: '扫码进入产地直供通道。' },
  ];

  const forbiddenPatterns = [
    /git\s+clone/i,
    /zaowu-promo-pipeline/i,
    /打开造物/,
    /脚本工具\s*·\s*按月付费/,
    /外部生图视频费/,
    /工作流源码可控/,
    /热扩展插件沙盒/,
    /开源免费\s*·\s*人人可创作/,
    /zaowu\.compose/i,
  ];

  for (let i = 0; i < shots.length; i++) {
    const html = textCreativeEngine.buildHighImpactPromoSceneHtml({
      shot: shots[i],
      shotIndex: i,
      totalShots: shots.length,
      projectTitle: topic,
      topic,
      painPoints,
      sellingPoints,
      ctaText,
      allShots: shots,
      chosenStyle: '暖色手作质感',
    });
    assert.ok(html.includes(topic), `第 ${i + 1} 镜应包含传入主题`);
    for (const re of forbiddenPatterns) {
      assert.equal(re.test(html), false, `第 ${i + 1} 镜不得出现硬编码自吹文案: ${re}`);
    }
    if (i === 0) assert.ok(html.includes('传统采茶损耗高'), 'Hook 舞台应动态填充传入痛点');
    if (i === 2) assert.ok(html.includes('海拔 800 米高山头采'), '卖点舞台应动态填充传入卖点');
    if (i === 3) assert.ok(html.includes(ctaText), 'CTA 舞台应动态填充传入行动号召');
  }

  const previewHtml = textCreativeEngine.buildStyleOptionPreviewHtml({ id: 'A', name: '春日茶韵风格' }, topic, shots);
  assert.ok(previewHtml.includes(topic));
  for (const re of forbiddenPatterns) {
    assert.equal(re.test(previewHtml), false, `风格样张不得出现硬编码自吹文案: ${re}`);
  }

  const motionHtml = textCreativeEngine.buildMotionShowcaseHtml({
    title: topic,
    subtitle: '明前核心产区直供',
    painPoints,
    sellingPoints,
    ctaText,
  });
  assert.ok(motionHtml.includes(topic));
  assert.ok(motionHtml.includes('海拔 800 米高山头采'));
  for (const re of forbiddenPatterns) {
    assert.equal(re.test(motionHtml), false, `动效展示不得出现硬编码自吹文案: ${re}`);
  }
});

test('SH29: run-history-store cleanupStaleRuns 清理残留 running/waiting_review 且保留已完成记录', () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-sh29-'));
  try {
    const store1 = runHistoryMod.createRunHistoryStore({ runsDir });
    const sop = {
      meta: { id: 'sop-1', name: '测试流程' },
      nodes: [
        { id: 'n1', title: '步骤1', kind: 'llm' },
        { id: 'n2', title: '审核卡点', kind: 'review' },
      ],
    };

    store1.initRun({ runId: 'run_running', sop, totalSteps: 2 });
    store1.applyRunEvent('run_running', { type: 'node:running', nodeId: 'n1', nodeTitle: '步骤1' });

    store1.initRun({ runId: 'run_review', sop, totalSteps: 2 });
    store1.applyRunEvent('run_review', { type: 'node:done', nodeId: 'n1', output: { ok: true } });
    store1.applyRunEvent('run_review', { type: 'node:waiting_review', nodeId: 'n2', nodeTitle: '审核卡点' });

    store1.initRun({ runId: 'run_done', sop, totalSteps: 2 });
    store1.applyRunEvent('run_done', { type: 'run:completed', context: { n1: { ok: true } } });

    // 模拟应用重启：新建 store 实例执行 cleanupStaleRuns
    const store2 = runHistoryMod.createRunHistoryStore({ runsDir });
    const cleaned = store2.cleanupStaleRuns();
    assert.equal(cleaned, 2);

    const sRunning = store2.getRunStatus('run_running');
    assert.equal(sRunning.status, 'cancelled');
    assert.equal(sRunning.interruptedReason, '应用重启自动清理残留运行态');
    assert.equal(sRunning.nodeStates.n1.status, 'cancelled');

    const sReview = store2.getRunStatus('run_review');
    assert.equal(sReview.status, 'cancelled');
    assert.equal(sReview.waitingReviewNodeId, '');
    assert.equal(sReview.nodeStates.n2.status, 'cancelled');
    assert.equal(sReview.nodeStates.n1.status, 'done');

    const sDone = store2.getRunStatus('run_done');
    assert.equal(sDone.status, 'completed');
    assert.equal(sDone.interruptedReason, '');
  } finally {
    fs.rmSync(runsDir, { recursive: true, force: true });
  }
});

test('SH07: command-bus dispatch 在返回值与广播事件中透传 sessionId', async () => {
  const broadcasted = [];
  const bus = commandBusMod.createCommandBus({
    onCommandExecuted: (env) => broadcasted.push(env),
  });
  const firstCmd = bus.listCommands()[0];
  assert.ok(firstCmd && firstCmd.id, '命令注册表应至少包含一条命令');

  bus.registerHandler(firstCmd.id, async (args, ctx) => ({
    echoed: args.value,
    ctxSessionId: ctx.sessionId,
  }));

  const envWithSession = await bus.dispatch(firstCmd.id, { value: 42 }, { source: 'agent', sessionId: 'sess_sh07_abc' });
  assert.equal(envWithSession.ok, true);
  assert.equal(envWithSession.sessionId, 'sess_sh07_abc');
  assert.equal(envWithSession.data.ctxSessionId, 'sess_sh07_abc');
  assert.equal(broadcasted.length, 1);
  assert.equal(broadcasted[0].sessionId, 'sess_sh07_abc');

  const envWithoutSession = await bus.dispatch(firstCmd.id, { value: 7 }, { source: 'ui' });
  assert.equal(envWithoutSession.sessionId, '');
  assert.equal(broadcasted[1].sessionId, '');
});
