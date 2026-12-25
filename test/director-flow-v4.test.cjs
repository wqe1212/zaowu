'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const agentTools = require('../electron/services/agent-tools.cjs');
const llmClient = require('../electron/services/llm-client.cjs');
const acpClient = require('../electron/services/acp-client.cjs');
const { createAgentOrchestrator, classifyAgentError } = require('../electron/services/agent-orchestrator.cjs');
const helpers = require('../shared/director-ui-helpers.cjs');

function makeTempDir(prefix = 'zaowu-flow-v4-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeToolCallRes(calls) {
  return new Response(JSON.stringify({
    choices: [{
      message: {
        role: 'assistant',
        content: '',
        tool_calls: calls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.args || {}) },
        })),
      },
    }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function makeTextRes(text) {
  return new Response(JSON.stringify({
    choices: [{ message: { role: 'assistant', content: text } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

test('FLOW-1A: 全自动模式不越过 ask_user_choices，支持逐题自由补充、单次恢复、取消与覆盖通知', async () => {
  const tmpDir = makeTempDir('zaowu-flow-1a-');
  try {
    const events = [];
    let seenSysPrompt = '';
    let seenToolPayload = null;
    let round = 0;

    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'k',
        llmModel: 'mock-neon',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all', chatMode: 'agent' } }),
      onAgentEvent: (ev) => events.push(ev),
    });

    const turnPromise = orch.runAgentTurn({
      sessionId: 'turn_f1a',
      chatSessionId: 'chat_f1a',
      chatMode: 'agent',
      userMessage: '帮我做一个公益短片，开始前有需要确认的先问我',
      fetchImpl: async (_url, init = {}) => {
        round += 1;
        const body = JSON.parse(init.body || '{}');
        if (round === 1) {
          seenSysPrompt = body.messages?.[0]?.content || '';
          return makeToolCallRes([{
            id: 'tc_ask_multi',
            name: 'ask_user_choices',
            args: {
              title: '开工前请确认 3 项关键方向',
              questions: [
                {
                  id: 'q1',
                  question: '工作方式边界？',
                  multiSelect: false,
                  options: [
                    { label: '方案 A', description: '画布仅作导演统筹', recommended: true },
                    { label: '方案 B', description: '跳过画布直接出片' },
                  ],
                },
                {
                  id: 'q2',
                  question: '视觉质感偏好？（可多选）',
                  multiSelect: true,
                  options: [
                    { label: '暖光质感', description: '情绪柔和', recommended: true },
                    { label: '极简特写', description: '聚焦细节' },
                  ],
                },
                {
                  id: 'q3',
                  question: '声音处理策略？',
                  multiSelect: false,
                  options: [
                    { label: '仅字幕 + 环境音', description: '无口播更克制', recommended: true },
                    { label: '纯静音', description: '只保留画面文字' },
                  ],
                },
              ],
            },
          }]);
        }
        const toolMsg = body.messages.find((m) => m.role === 'tool');
        seenToolPayload = JSON.parse(toolMsg.content);
        return makeTextRes('收到全部确认，正在按选定方案推进。');
      },
    });

    // 等待挂起事件到达
    let askEv = null;
    for (let i = 0; i < 60; i += 1) {
      askEv = events.find((e) => e.type === 'agent-ask-choices');
      if (askEv) break;
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.ok(askEv, '全自动模式下 ask_user_choices 仍必须真实挂起并弹出选项事件');
    assert.match(seenSysPrompt, /ask_user_choices/);
    assert.match(seenSysPrompt, /禁.*手打|严禁仅在正文/);
    assert.ok(seenSysPrompt.length <= 650, `系统提示词应 <= 650 字符，实测 ${seenSysPrompt.length}`);

    const pending = orch.getPendingInteraction('chat_f1a');
    assert.equal(pending?.interactionId, askEv.interactionId);

    // 模拟并发双击确认：必须仅消费并恢复一次
    const submitPayload = {
      answers: {
        q1: '方案 A',
        q2: ['暖光质感', '极简特写'],
        q3: '仅字幕 + 环境音',
      },
      questionNotes: {
        q1: '节点保持精简',
        q3: '挂断声清脆一点',
      },
      customText: '整体节奏温暖克制',
    };
    const [r1, r2] = await Promise.all([
      Promise.resolve(orch.respondInteraction({
        chatId: 'chat_f1a',
        sessionId: 'turn_f1a',
        interactionId: askEv.interactionId,
        payload: submitPayload,
      })),
      Promise.resolve(orch.respondInteraction({
        chatId: 'chat_f1a',
        sessionId: 'turn_f1a',
        interactionId: askEv.interactionId,
        payload: submitPayload,
      })),
    ]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, false, '重复提交必须被拒绝，原任务仅恢复一次');

    const turnRes = await turnPromise;
    assert.equal(round, 2, '原任务只能恢复一次进入第 2 轮');
    assert.equal(seenToolPayload.answers.q1, '方案 A');
    assert.deepEqual(seenToolPayload.answers.q2, ['暖光质感', '极简特写']);
    assert.equal(seenToolPayload.questionNotes?.q1, '节点保持精简');
    assert.equal(seenToolPayload.questionNotes?.q3, '挂断声清脆一点');
    assert.doesNotMatch(seenToolPayload.instruction || '', /调用 present_production_plan/, 'Agent 模式答完提问后不应强制再弹二次计划卡');
    assert.match(turnRes.reply, /正在按选定方案推进/);

    // 取消交互分支：不 abort 已有进度，明确通知 cancelled
    const eventsCancel = [];
    let cancelPayload = null;
    let cancelRound = 0;
    const cancelOrch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'k',
        llmModel: 'mock-neon',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all', chatMode: 'agent' } }),
      onAgentEvent: (ev) => eventsCancel.push(ev),
    });
    const cancelPromise = cancelOrch.runAgentTurn({
      sessionId: 'turn_f1c',
      chatSessionId: 'chat_f1c',
      chatMode: 'agent',
      userMessage: '先问我偏好',
      fetchImpl: async (_url, init = {}) => {
        cancelRound += 1;
        const body = JSON.parse(init.body || '{}');
        if (cancelRound === 1) {
          return makeToolCallRes([{
            id: 'tc_ask_cancel',
            name: 'ask_user_choices',
            args: { questions: [{ id: 'q1', question: '选风格？', options: ['写实', '绘本'] }] },
          }]);
        }
        cancelPayload = JSON.parse(body.messages.find((m) => m.role === 'tool').content);
        return makeTextRes('已取消本次确认，等待你进一步指示。');
      },
    });
    let cancelAskEv = null;
    for (let i = 0; i < 60; i += 1) {
      cancelAskEv = eventsCancel.find((e) => e.type === 'agent-ask-choices');
      if (cancelAskEv) break;
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.ok(cancelAskEv);
    const cr = cancelOrch.respondInteraction({
      chatId: 'chat_f1c',
      sessionId: 'turn_f1c',
      interactionId: cancelAskEv.interactionId,
      payload: { cancelled: true },
    });
    assert.equal(cr.ok, true);
    assert.equal(cr.cancelled, true);
    const cancelTurnRes = await cancelPromise;
    assert.equal(cancelPayload?.cancelled, true);
    assert.ok(eventsCancel.some((e) => e.type === 'agent:interaction_cancelled' && e.reason === 'user_cancelled'));
    assert.match(cancelTurnRes.reply, /已取消本次确认/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FLOW-1B: 普通列举不误弹交互卡，IPC 与前端逐题其他/取消/恢复契约完整', async () => {
  const tmpDir = makeTempDir('zaowu-flow-1b-');
  try {
    const events = [];
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'k',
        llmModel: 'mock-neon',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      onAgentEvent: (ev) => events.push(ev),
    });
    const res = await orch.runAgentTurn({
      sessionId: 'turn_plain_list',
      chatSessionId: 'chat_plain_list',
      chatMode: 'agent',
      userMessage: '列出三种常见剪辑节奏',
      fetchImpl: async () => makeTextRes('常见节奏包括：\n1. 舒缓长镜头\n2. 均匀叙事\n3. 快切卡点'),
    });
    assert.equal(events.some((e) => e.type === 'agent-ask-choices'), false, '普通列举不得误弹选项界面');
    assert.equal(res.interactions.length, 0);

    const guidedSrc = fs.readFileSync(path.join(ROOT, 'src/components/DirectorGuidedCards.jsx'), 'utf8');
    assert.match(guidedSrc, /questionNotes/, 'DirectorAskChoicesCard 必须支持逐题自由描述/补充');
    assert.match(guidedSrc, /cancelled:\s*true/, 'DirectorAskChoicesCard 必须支持取消');

    const sessionsIpcSrc = fs.readFileSync(path.join(ROOT, 'electron/ipc/sessions.cjs'), 'utf8');
    assert.match(sessionsIpcSrc, /director:getPendingInteraction/, '应暴露挂起交互查询 IPC 供切会话与恢复');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FLOW-2A: 多协议并行/多轮/孤立工具历史规整与 Gemini Schema 清洗防 HTTP 400', () => {
  const dirtyHistory = [
    { role: 'user', content: '查一下并建两个节点' },
    {
      role: 'assistant',
      content: '好的',
      toolCalls: [
        { id: 'c1', name: 'infinite_list_boards_and_nodes', args: {} },
        { id: 'c2', name: 'infinite_create_board', args: { title: '分镜' } },
      ],
    },
    // 故意缺失 c2 的 tool 返回并夹带一个孤立 c_orphan，模拟中断重放/续跑
    { role: 'tool', toolCallId: 'c1', name: 'infinite_list_boards_and_nodes', content: '{"ok":true}' },
    { role: 'tool', toolCallId: 'c_orphan', name: 'stale_tool', content: '{"ok":false}' },
    { role: 'user', content: '继续' },
  ];

  const oaiMsgs = llmClient.mapMessagesForOpenAiChat('sys', '', dirtyHistory);
  const assistantMsg = oaiMsgs.find((m) => m.role === 'assistant');
  assert.equal(assistantMsg.tool_calls.length, 2);
  const toolIds = oaiMsgs.filter((m) => m.role === 'tool').map((m) => m.tool_call_id);
  assert.deepEqual(toolIds, ['c1', 'c2'], 'OpenAI Chat 应补齐缺失 tool 返回并隔离孤立 tool 返回');

  const anthMsgs = llmClient.mapMessagesForAnthropic('', dirtyHistory);
  const toolUseIds = anthMsgs.flatMap((m) => Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_use').map((b) => b.id) : []);
  const toolResIds = anthMsgs.flatMap((m) => Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id) : []);
  assert.deepEqual(toolResIds, toolUseIds, 'Anthropic tool_result 必须与 tool_use 严格一一配对');

  const gemPayloads = llmClient.buildProtocolPayloads({
    protocol: 'gemini_native',
    model: 'gemini-2.5-pro',
    systemPrompt: 'sys',
    messages: dirtyHistory,
    tools: [{
      name: 'zaowu_live_artifact_list',
      description: 'list',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { type: 'string', minLength: 1 },
          nested: { type: 'object', additionalProperties: true },
        },
      },
    }],
  });
  const gemBody = gemPayloads[0];
  assert.ok(gemBody.contents.length >= 3, 'Gemini 不得把全部历史拍扁为单条 user');
  assert.ok(gemBody.contents.some((c) => c.role === 'model' && c.parts.some((p) => p.functionCall)), 'Gemini 应生成结构化 functionCall part');
  assert.ok(gemBody.contents.some((c) => c.role === 'user' && c.parts.some((p) => p.functionResponse)), 'Gemini 应生成结构化 functionResponse part');
  const declParams = gemBody.tools[0].functionDeclarations[0].parameters;
  assert.equal(declParams.additionalProperties, undefined, 'Gemini Schema 应剥离 additionalProperties');
  assert.equal(declParams.properties.kind.minLength, undefined, 'Gemini Schema 应剥离 minLength');

  const respPayloads = llmClient.buildProtocolPayloads({
    protocol: 'openai_responses',
    model: 'gpt-5',
    systemPrompt: 'sys',
    messages: dirtyHistory,
  });
  assert.ok(Array.isArray(respPayloads[0].input), 'OpenAI Responses 多轮工具历史应使用结构化 input 数组');
  assert.ok(respPayloads[0].input.some((it) => it.type === 'function_call' && it.call_id === 'c1'));
  assert.ok(respPayloads[0].input.some((it) => it.type === 'function_call_output' && it.call_id === 'c2'));
});

test('FLOW-2B: ACP 正文内嵌 INVALID_ARGUMENT (code 400) 不吞错、不盲目重试、保留已完成步骤并附脱敏诊断', async () => {
  const detected = acpClient.detectEmbeddedAcpError(
    '已完成画布初始化。\n\nINVALID_ARGUMENT (code 400): Request contains an invalid argument.',
    'end_turn',
  );
  assert.ok(detected, '必须识别 ACP 正文内嵌 INVALID_ARGUMENT (code 400)');
  assert.equal(detected.code, 'INVALID_ARGUMENT');
  assert.equal(detected.status, 400);

  const classified = classifyAgentError(Object.assign(
    new Error('INVALID_ARGUMENT (code 400): Request contains an invalid argument.'),
    { httpStatus: 400, isInvalidArgument: true },
  ));
  assert.equal(classified.errorCode, 'INVALID_ARGUMENT_400');
  assert.equal(classified.fastStopped, true);

  // 验证 runAgentTurn 在遇到 ACP embeddedError 时不重试、不丢已完成工具步骤
  const tmpDir = makeTempDir('zaowu-flow-2b-');
  let acpHits = 0;
  const events = [];
  const origRunAcp = acpClient.runAcpPrompt;
  acpClient.runAcpPrompt = async (opts) => {
    acpHits += 1;
    opts.onToolEvent?.({
      sessionUpdate: 'tool_call',
      toolCallId: 'nat_1',
      title: 'list_directory .',
      kind: 'read',
      status: 'in_progress',
    });
    opts.onToolEvent?.({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'nat_1',
      title: 'list_directory .',
      kind: 'read',
      status: 'completed',
    });
    return {
      content: '已初始化画布。\n\nINVALID_ARGUMENT (code 400): Request contains an invalid argument.',
      cleanText: '已初始化画布。\n\nINVALID_ARGUMENT (code 400): Request contains an invalid argument.',
      reasoning: '准备并行建卡',
      toolCalls: [],
      acpToolEvents: [],
      executedMcpTools: [],
      usedMcpTools: true,
      embeddedError: detected,
      modelUsed: 'gemini-4-neon',
      endpointUsed: 'acp://agy',
      protocolUsed: 'acp',
      streamUsed: true,
    };
  };
  try {
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        providerId: 'gemini',
        providerType: 'acp',
        apiProtocol: 'acp',
        baseUrl: 'acp://gemini',
        binaryPath: process.execPath,
        llmModel: 'gemini-4-neon',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      onAgentEvent: (ev) => events.push(ev),
    });
    const res = await orch.runAgentTurn({
      sessionId: 'turn_f2b',
      chatSessionId: 'chat_f2b',
      chatMode: 'agent',
      userMessage: '搭建画布',
    });
    assert.equal(acpHits, 1, '400 参数错误不得无条件重试');
    assert.equal(res.isError, true, 'embeddedError 必须标记本轮为错误态');
    assert.equal(res.errorInfo?.errorCode, 'INVALID_ARGUMENT_400');
    assert.equal(res.toolSteps.length, 1, '出错前已完成的真实步骤必须保留');
    assert.equal(res.toolSteps[0].status, 'done');
    assert.ok(events.some((e) => e.type === 'agent:error' && e.errorCode === 'INVALID_ARGUMENT_400'));
    assert.ok(res.errorInfo?.diagnostics, '必须附带脱敏诊断摘要');
  } finally {
    acpClient.runAcpPrompt = origRunAcp;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FLOW-3: 时序回归——ACP 原生工具实时流（思考 -> 工具 -> 思考 -> 正文）、脱敏命令与编辑差异计数', async () => {
  const tmpDir = makeTempDir('zaowu-flow-3-');
  const seqEvents = [];
  const origRunAcp = acpClient.runAcpPrompt;

  acpClient.runAcpPrompt = async (opts) => {
    // 1. 第一段思考摘要实时流入
    opts.onStreamDelta?.({ type: 'thinking', delta: '先检查工作区与脚本' });
    // 2. ACP 原生命令执行（包含敏感 token 必须脱敏！）
    opts.onToolEvent?.({
      sessionUpdate: 'tool_call',
      toolCallId: 'cmd_1',
      kind: 'execute',
      title: 'run_shell_command',
      rawInput: { command: 'node render.mjs --api-key sk-secret1234567890 --out out.mp4' },
      status: 'in_progress',
    });
    // 确认 MCP 桥接重复通知必须被过滤
    opts.onToolEvent?.({ source: 'mcp_bridge', phase: 'start', name: 'infinite_add_node' });
    opts.onToolEvent?.({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'cmd_1',
      kind: 'execute',
      status: 'completed',
      rawOutput: 'exit 0',
    });
    // 3. 连续编辑 2 个文件（验证本次编辑数与累计 Diff 数）
    opts.onToolEvent?.({
      sessionUpdate: 'tool_call',
      toolCallId: 'ed_1',
      kind: 'edit',
      title: 'edit src/scene.html',
      locations: [{ path: path.join(tmpDir, 'src/scene.html') }],
      content: [{ type: 'diff', path: path.join(tmpDir, 'src/scene.html'), oldText: 'a\nb', newText: 'a\nc\nd' }],
      status: 'completed',
    });
    opts.onToolEvent?.({
      sessionUpdate: 'tool_call',
      toolCallId: 'ed_2',
      kind: 'edit',
      title: 'edit src/audio.mjs',
      locations: [{ path: path.join(tmpDir, 'src/audio.mjs') }],
      content: [{ type: 'diff', path: path.join(tmpDir, 'src/audio.mjs'), oldText: 'x', newText: 'x\ny' }],
      status: 'in_progress',
    });
    // 4. 第二段思考 + 正文
    opts.onStreamDelta?.({ type: 'thinking', delta: '渲染与音频脚本已就绪，开始汇总。' });
    opts.onStreamDelta?.({ type: 'text', delta: '已完成脚本编写并启动渲染。', newSegment: true });
    return {
      content: '已完成脚本编写并启动渲染。',
      cleanText: '已完成脚本编写并启动渲染。',
      reasoning: '先检查工作区与脚本\n\n渲染与音频脚本已就绪，开始汇总。',
      toolCalls: [],
      acpToolEvents: [],
      executedMcpTools: [],
      usedMcpTools: true,
      modelUsed: 'gemini-4-neon',
      endpointUsed: 'acp://agy',
      protocolUsed: 'acp',
      streamUsed: true,
    };
  };

  try {
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        providerId: 'gemini',
        providerType: 'acp',
        apiProtocol: 'acp',
        baseUrl: 'acp://gemini',
        binaryPath: process.execPath,
        llmModel: 'gemini-4-neon',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      onAgentEvent: (ev) => seqEvents.push({ type: ev.type, step: ev.step ? { ...ev.step } : null, delta: ev.delta || '', seq: ev.seq }),
    });

    await orch.runAgentTurn({
      sessionId: 'turn_f3',
      chatSessionId: 'chat_f3',
      chatMode: 'agent',
      userMessage: '写代码渲染',
    });

    const types = seqEvents.map((e) => e.type);
    const iThink1 = types.indexOf('agent:thinking_delta');
    const iCmdStart = seqEvents.findIndex((e) => e.type === 'agent:tool_start' && e.step?.id === 'acp_cmd_1');
    const iCmdDone = seqEvents.findIndex((e) => e.type === 'agent:tool_done' && e.step?.id === 'acp_cmd_1');
    const iThink2 = seqEvents.findIndex((e, i) => i > iCmdDone && e.type === 'agent:thinking_delta');
    const iText = seqEvents.findIndex((e, i) => i > iThink2 && e.type === 'agent:text_delta');

    assert.ok(iThink1 >= 0 && iCmdStart > iThink1 && iCmdDone > iCmdStart && iThink2 > iCmdDone && iText > iThink2,
      `严格时序 思考->工具(start)->工具(done)->思考->正文 失配: ${JSON.stringify(types)}`);
    assert.equal(seqEvents.some((e) => e.step?.tool === 'infinite_add_node'), false, 'mcp_bridge 重复事件必须过滤');

    const cmdStartEv = seqEvents[iCmdStart];
    assert.doesNotMatch(cmdStartEv.step.command, /sk-secret1234567890/, '命令展示必须脱敏密钥');
    assert.match(cmdStartEv.step.command, /render\.mjs/);

    const liveCmdSummary = helpers.formatLiveActivitySummary([
      { id: 'c1', tool: 'run_shell_command', displayAction: 'command', command: 'node render.mjs --api-key sk-secret1234567890', status: 'running' },
      { id: 'c2', tool: 'run_shell_command', displayAction: 'command', command: 'node a.mjs', status: 'done' },
    ]);
    assert.equal(liveCmdSummary.headline, '正在运行 2 条命令');
    assert.doesNotMatch(liveCmdSummary.detail, /sk-secret1234567890/);
    assert.match(liveCmdSummary.detail, /render\.mjs/);

    const liveEditSummary = helpers.formatLiveActivitySummary([
      { id: 'e1', tool: 'edit_file', displayAction: 'edit', displayTarget: 'src/scene.html', status: 'done', diffStats: { added: 2, removed: 1 } },
      { id: 'e2', tool: 'edit_file', displayAction: 'edit', displayTarget: 'src/audio.mjs', status: 'running' },
    ], { totalChangedFiles: 2 });
    assert.equal(liveEditSummary.headline, '正在编辑 1 个文件');
    assert.equal(liveEditSummary.diffLabel, 'Diff 2 files');
    assert.equal(liveEditSummary.activeCount, 1);
    assert.equal(liveEditSummary.totalChangedFiles, 2);
  } finally {
    acpClient.runAcpPrompt = origRunAcp;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FLOW-4: 乱序终态保护、首字后静默心跳、abort 保留进度与有序列表连续编号回归', async () => {
  const { pathToFileURL } = require('node:url');
  // 1) normalizeAcpToolEvent 乱序保护：completed 后迟到的 in_progress 不得覆盖回 running
  const doneStep = helpers.normalizeAcpToolEvent({
    toolCallId: 'race_1',
    kind: 'execute',
    title: 'run_shell_command',
    rawInput: { command: 'node check.mjs' },
    status: 'completed',
    rawOutput: 'exit 0',
  }, { now: 2000 });
  const staleRunning = helpers.normalizeAcpToolEvent({
    toolCallId: 'race_1',
    kind: 'execute',
    status: 'in_progress',
  }, { prevStep: doneStep, now: 2100 });
  assert.equal(staleRunning.status, 'done', '已终态步骤不得被迟到的 running 覆盖');

  // 2) 长空档无工具等待心跳：首字流出后静默超 2s，继续发出 state=waiting 且含 waitTarget / idleSec
  const tmpDir = makeTempDir('zaowu-flow-4-');
  const waitEvents = [];
  const origRunAcp = acpClient.runAcpPrompt;
  acpClient.runAcpPrompt = async (opts) => {
    opts.onStreamDelta?.({ type: 'text', delta: '音频已生成，准备继续。' });
    await new Promise((r) => setTimeout(r, 3200));
    opts.onStreamDelta?.({ type: 'text', delta: '继续完成后续脚本。' });
    return {
      content: '音频已生成，准备继续。继续完成后续脚本。',
      cleanText: '音频已生成，准备继续。继续完成后续脚本。',
      reasoning: '',
      toolCalls: [],
      acpToolEvents: [],
      executedMcpTools: [],
      usedMcpTools: true,
      modelUsed: 'gemini-4-neon',
      endpointUsed: 'acp://agy',
      protocolUsed: 'acp',
      streamUsed: true,
    };
  };
  try {
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        providerId: 'gemini',
        providerType: 'acp',
        apiProtocol: 'acp',
        baseUrl: 'acp://gemini',
        binaryPath: process.execPath,
        llmModel: 'gemini-4-neon',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      onAgentEvent: (ev) => {
        if (ev.type === 'agent:llm_wait_status') waitEvents.push(ev);
      },
    });
    await orch.runAgentTurn({
      sessionId: 'turn_f4_idle',
      chatSessionId: 'chat_f4_idle',
      chatMode: 'agent',
      userMessage: '测试静默心跳',
    });
    const idleHit = waitEvents.find((e) => e.state === 'waiting' && Number(e.idleSec) >= 2 && String(e.waitTarget || '').includes('gemini-4-neon'));
    assert.ok(idleHit, `首字后静默超 2s 必须继续上报 waiting 心跳，实收: ${JSON.stringify(waitEvents)}`);
  } finally {
    acpClient.runAcpPrompt = origRunAcp;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3) abort/stale 终态清理：运行中步骤收口为 cancelled 并保留原名称与相对路径
  const abortedSteps = helpers.finalizeStaleToolSteps([
    { id: 's1', tool: 'read_file', relPath: 'src/a.js', status: 'done' },
    { id: 's2', tool: 'run_shell_command', command: 'node render.mjs', status: 'running', startedAt: Date.now() - 500 },
  ], 'aborted');
  assert.equal(abortedSteps[0].status, 'done');
  assert.equal(abortedSteps[1].status, 'cancelled');
  assert.equal(abortedSteps[1].command, 'node render.mjs');

  // 4) 有序列表跨空行保留 start 编号（修复图一 1. 1. 1. 编号错误）
  const mdMod = await import(pathToFileURL(path.join(ROOT, 'src/utils/markdown-sanitize.js')).href);
  const blocks = mdMod.parseMarkdownBlocks('1. 第一题\n\n2. 第二题\n\n3. 第三题');
  const olBlocks = blocks.filter((b) => b.type === 'ol');
  assert.equal(olBlocks.length, 3);
  assert.equal(olBlocks[1].start, 2);
  assert.equal(olBlocks[2].start, 3);

  // 5) 单复数与多行脱敏保护
  assert.equal(helpers.formatLiveActivitySummary([
    { id: 'e_one', tool: 'edit_file', displayAction: 'edit', displayTarget: 'src/a.js', status: 'running' },
  ], { totalChangedFiles: 1 }).diffLabel, 'Diff 1 file');
  const multiSafe = helpers.sanitizeCommandForDisplay('{\n  "cmd": "node a.js --api-key sk-secret1234567890"\n}', { preserveNewlines: true });
  assert.match(multiSafe, /\n/);
  assert.doesNotMatch(multiSafe, /sk-secret1234567890/);

  // 6) 改动前端文件零 UTF-8 BOM、零硬编码 hex/rgb（director-chat.css 新增样式）
  const cssSrc = fs.readFileSync(path.join(ROOT, 'src/styles/director-chat.css'), 'utf8');
  assert.equal(cssSrc.charCodeAt(0) === 0xFEFF, false, 'director-chat.css 禁止 UTF-8 BOM');
  assert.doesNotMatch(cssSrc, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, 'director-chat.css 禁止硬编码色值');
  for (const rel of [
    'src/components/DirectorGuidedCards.jsx',
    'src/components/director/ExecutionFeed.jsx',
    'src/components/DirectorPanel.jsx',
    'src/hooks/useAgentTurn.js',
    'src/hooks/useSessions.js',
    'src/state/chatStreamStore.js',
    'src/utils/markdown-sanitize.js',
    'src/components/MarkdownMessageView.jsx',
  ]) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(content.charCodeAt(0) === 0xFEFF, false, `${rel} 禁止 UTF-8 BOM`);
  }
});
