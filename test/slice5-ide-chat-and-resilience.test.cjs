'use strict';
/**
 * 切片卡 5 专项验收与回归测试（S5-01 ~ S5-14）：
 * 覆盖模块 A（504 HTML 清洗与不傻等、画布卡片错误防裁字、连续失败断路器）、
 * 模块 B（guided_card / sop_entry 原位嵌入 timeline 不漂移不重复、已解决卡自动折叠、96px 滚离阈值）、
 * 模块 C（Agent/Plan/Ask 三态权限硬边界、Plan 批准自动切入 Agent、斜杠指令与 @ 完全分离）、
 * 模块 D（无头像极简 AI IDE 文档流、0 左缩进、用户复制/助手尾栏/手工中止元信息、零 BOM/Hex/Emoji）。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mediaGen = require('../electron/services/media-gen.cjs');
const infiniteRunner = require('../electron/services/infinite-runner.cjs');
const agentTools = require('../electron/services/agent-tools.cjs');
const { createAgentOrchestrator, createTimelineCollector, resolveToolFailureKey } = require('../electron/services/agent-orchestrator.cjs');
const directorUiHelpers = require('../shared/director-ui-helpers.cjs');
const sessionStore = require('../electron/services/session-store.cjs');
const mediaCapabilities = require('../shared/media-capabilities.cjs');
const acpClient = require('../electron/services/acp-client.cjs');

const ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix = 'zaowu-s5-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTextRes(content, reasoning = '') {
  const payload = {
    id: `chatcmpl_${Date.now()}`,
    object: 'chat.completion',
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content,
        ...(reasoning ? { reasoning_content: reasoning } : {}),
      },
      finish_reason: 'stop',
    }],
  };
  return {
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function makeToolCallRes(calls = [], content = '') {
  const payload = {
    id: `chatcmpl_${Date.now()}`,
    object: 'chat.completion',
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content,
        tool_calls: calls.map((c, idx) => ({
          id: c.id || `tc_${idx + 1}`,
          type: 'function',
          function: {
            name: c.name,
            arguments: typeof c.args === 'string' ? c.args : JSON.stringify(c.args || {}),
          },
        })),
      },
      finish_reason: 'tool_calls',
    }],
  };
  return {
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

async function waitForCondition(fn, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = fn();
    if (res) return res;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('等待异步事件超时');
}

test('S5-01: HTML 504/502/503/413 错误页清洗、结构化字段附加及百炼/OpenAI 遇 504 不重复重试也不穿透回落', async () => {
  const html504 = '<html><head><title>504 Gateway Time-out</title></head><body><h1>504 Gateway Time-out</h1><center>nginx</center></body></html>';
  const cleaned504 = mediaGen.sanitizeUpstreamErrorBody(html504, 504, 'text/html');
  assert.doesNotMatch(cleaned504, /<html|<head|<body|<center/i, '不得残留 HTML 标签');
  assert.match(cleaned504, /504|超时/);

  const cleaned502 = mediaGen.sanitizeUpstreamErrorBody('<!doctype html><html><title>502 Bad Gateway</title></html>', 0, 'text/html');
  assert.doesNotMatch(cleaned502, /<html|<title/i);
  assert.match(cleaned502, /502/);

  const cleaned413 = mediaGen.sanitizeUpstreamErrorBody('<html><title>413 Payload Too Large</title></html>', 413, 'text/html');
  assert.doesNotMatch(cleaned413, /<html/i);
  assert.match(cleaned413, /413|体积/);

  const jsonMsg = mediaGen.sanitizeUpstreamErrorBody(JSON.stringify({ error: { message: '模型余额不足，请检查配额' } }), 402, 'application/json');
  assert.equal(jsonMsg, '模型余额不足，请检查配额');

  const tmpDir = makeTempDir('zaowu-s5-01-');
  try {
    // 1. OpenAI 兼容端点遇 504 HTML：直接抛可读中文错误、附加 httpStatus/isGatewayTimeout/retryable、只请求 1 次
    let openAiHits = 0;
    const html504Fetch = async () => {
      openAiHits += 1;
      return {
        ok: false,
        status: 504,
        statusText: 'Gateway Time-out',
        headers: new Headers({ 'content-type': 'text/html' }),
        text: async () => html504,
      };
    };

    let caughtOpenAi = null;
    try {
      await mediaGen.callImageGeneration({
        baseUrl: 'https://mock-openai.local/v1',
        apiKey: 'sk-test-504',
        model: 'gpt-image-1',
        prompt: '夜景灯光',
        outPngPath: path.join(tmpDir, 'openai-504.png'),
        maxTransientRetries: 2,
        retryDelaysMs: [5, 10],
        fetchImpl: html504Fetch,
      });
    } catch (e) {
      caughtOpenAi = e;
    }
    assert.ok(caughtOpenAi, '504 应抛出错误');
    assert.equal(openAiHits, 3, '504 应执行受控指数退避重试（首次 + 2 次退避重试）');
    assert.equal(caughtOpenAi.httpStatus, 504);
    assert.equal(caughtOpenAi.isGatewayTimeout, true);
    assert.equal(caughtOpenAi.retryable, true);
    assert.doesNotMatch(caughtOpenAi.message, /<html|nginx/i);
    assert.match(caughtOpenAi.message, /504|超时/);

    // 2. 百炼端点遇 504 HTML：不降级回落 text2image，只在多模态端点上受控重试后抛出
    const bailianUrls = [];
    let caughtBailian = null;
    try {
      await mediaGen.callImageGeneration({
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKey: 'sk-bailian-504',
        model: 'qwen-image-2.0-pro',
        prompt: '城市公园公益广告',
        outPngPath: path.join(tmpDir, 'bailian-504.png'),
        maxTransientRetries: 1,
        retryDelaysMs: [5],
        fetchImpl: async (url) => {
          bailianUrls.push(String(url));
          return {
            ok: false,
            status: 504,
            statusText: 'Gateway Time-out',
            headers: new Headers({ 'content-type': 'text/html' }),
            text: async () => html504,
          };
        },
      });
    } catch (e) {
      caughtBailian = e;
    }
    assert.ok(caughtBailian);
    assert.equal(bailianUrls.length, 2, '百炼遇 504 应按退避策略重试原端点（首次+1次）');
    assert.ok(bailianUrls.every((u) => !/text2image/i.test(u)), '百炼遇 504 严禁降级探测 text2image');
    assert.equal(caughtBailian.httpStatus, 504);
    assert.equal(caughtBailian.isGatewayTimeout, true);
    assert.doesNotMatch(caughtBailian.message, /<html/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S5-02: infinite-runner 透传结构化 504 错误无 HTML，且画布节点错误卡含防裁字与查看详情/复制/切换模型样式', async () => {
  const tmpDir = makeTempDir('zaowu-s5-02-');
  try {
    const html504 = '<!doctype html><html><head><title>504 Gateway Time-out</title></head><body>nginx</body></html>';
    let thrown = null;
    try {
      await infiniteRunner.runInfiniteImageDraw({
        boardId: 'board-s5-02',
        nodeId: 'card-504',
        prompt: '测试 504 网关超时',
        useRemote: true,
        forceLocal: false,
        outDir: tmpDir,
        providerConfig: {
          imageBaseUrl: 'https://mock-gateway.local/v1',
          imageModel: 'mock-image-model',
          imageApiKey: 'sk-504',
        },
        fetchImpl: async () => ({
          ok: false,
          status: 504,
          statusText: 'Gateway Time-out',
          headers: new Headers({ 'content-type': 'text/html' }),
          text: async () => html504,
        }),
      });
    } catch (e) {
      thrown = e;
    }
    assert.ok(thrown);
    assert.doesNotMatch(thrown.message, /<html|<!doctype|<body/i);
    assert.match(thrown.message, /504|超时/);
    assert.equal(thrown.isGatewayTimeout, true);
    assert.equal(thrown.retryable, true);

    const cardNodeSrc = fs.readFileSync(path.join(ROOT, 'src/components/infinite/CardNode.jsx'), 'utf8');
    assert.match(cardNodeSrc, /zw-inf-err-box/);
    assert.match(cardNodeSrc, /zw-inf-err-text/);
    assert.match(cardNodeSrc, /查看详情/);
    assert.match(cardNodeSrc, /复制错误/);
    assert.match(cardNodeSrc, /切换模型/);

    const nodeRunnerSrc = fs.readFileSync(path.join(ROOT, 'src/components/infinite/node-runner.js'), 'utf8');
    assert.match(nodeRunnerSrc, /<!doctype\\s\+html|<html/);

    const v3Css = fs.readFileSync(path.join(ROOT, 'src/styles/v3.css'), 'utf8');
    assert.match(v3Css, /\.zw-inf-err-text\s*\{[\s\S]*overflow-wrap:\s*anywhere[\s\S]*word-break:\s*break-word[\s\S]*-webkit-line-clamp:\s*4/);
    assert.match(v3Css, /\.zw-inf-body\.is-err\s*\{/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S5-03: Agent 连续失败断路器在第 2 次标注 stopRetrying、第 3 次硬拦截且换目标可放行，提示词含禁绕道约束', async () => {
  const keyA1 = resolveToolFailureKey('infinite_generate_node', { boardId: 'b1', nodeId: 'card_A' });
  const keyA2 = resolveToolFailureKey('infinite_generate_node', { boardId: 'b1', nodeId: 'card_A' });
  const keyB1 = resolveToolFailureKey('infinite_generate_node', { boardId: 'b1', nodeId: 'card_B' });
  assert.equal(keyA1, keyA2);
  assert.notEqual(keyA1, keyB1);

  const tmpDir = makeTempDir('zaowu-s5-03-');
  try {
    let realExecCountA = 0;
    let realExecCountB = 0;
    let llmCallRound = 0;
    let capturedSystemPrompt = '';
    const toolPayloads = [];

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
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all', chatMode: 'agent' } }),
      commandBus: {
        dispatch: async (cmd, payload = {}) => {
          if (cmd === 'infinite.generateNode') {
            if (payload.nodeId === 'card_A') {
              realExecCountA += 1;
              const err = new Error('上游网关响应超时（HTTP 504）');
              err.httpStatus = 504;
              err.isGatewayTimeout = true;
              throw err;
            }
            if (payload.nodeId === 'card_B') {
              realExecCountB += 1;
              return { ok: true, data: { ok: true, nodeId: 'card_B', status: 'done' } };
            }
          }
          return { ok: true, data: { ok: true } };
        },
      },
    });

    const res = await orch.runAgentTurn({
      sessionId: 'turn_cb',
      chatSessionId: 'chat_cb',
      chatMode: 'agent',
      userMessage: '生成卡片 card_A',
      fetchImpl: async (_url, init = {}) => {
        llmCallRound += 1;
        const body = JSON.parse(init.body || '{}');
        if (llmCallRound === 1) {
          capturedSystemPrompt = body.messages?.[0]?.content || '';
          return makeToolCallRes([{ id: 'tc1', name: 'infinite_generate_node', args: { boardId: 'b1', nodeId: 'card_A' } }]);
        }
        const toolMsgs = body.messages.filter((m) => m.role === 'tool');
        const lastToolPayload = JSON.parse(toolMsgs[toolMsgs.length - 1].content);
        toolPayloads.push(lastToolPayload);
        if (llmCallRound === 2) {
          // 第 1 次失败，模型再试第 2 次
          return makeToolCallRes([{ id: 'tc2', name: 'infinite_generate_node', args: { boardId: 'b1', nodeId: 'card_A' } }]);
        }
        if (llmCallRound === 3) {
          // 第 2 次失败后，模型无视提示顽固第 3 次重试同一目标 -> 应被断路器硬拦
          return makeToolCallRes([{ id: 'tc3', name: 'infinite_generate_node', args: { boardId: 'b1', nodeId: 'card_A' } }]);
        }
        if (llmCallRound === 4) {
          // 第 3 次被硬拦截，改试不同节点 card_B -> 不受 card_A 断路器阻拦
          return makeToolCallRes([{ id: 'tc4', name: 'infinite_generate_node', args: { boardId: 'b1', nodeId: 'card_B' } }]);
        }
        return makeTextRes('card_A 已按断路器停止重试，card_B 已完成。');
      },
    });

    assert.equal(realExecCountA, 2, '第 3 次调用同一失败目标应被断路器硬拦截，真实执行次数严格为 2');
    assert.equal(realExecCountB, 1, '更换其他目标节点不应被拦截');
    assert.equal(toolPayloads[1].circuitOpen, true, '第 2 次失败结果应返回 circuitOpen: true');
    assert.equal(toolPayloads[1].stopRetrying, true, '第 2 次失败结果应返回 stopRetrying: true');
    assert.equal(toolPayloads[1].consecutiveFailures, 2);
    assert.match(toolPayloads[1].guidance, /停止|切换模型|不要/);
    assert.equal(toolPayloads[2].blockedByCircuitBreaker, true, '第 3 次试图重调同一目标应返回 blockedByCircuitBreaker: true');
    assert.match(res.reply, /停止重试/);
    assert.match(capturedSystemPrompt, /最多尝试 2 次.*连续失败即停止重试.*不通过脚本绕道撞同一报错接口/s, '系统提示词应含失败止损与禁止脚本绕道约束');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S5-04: guided_card 与 sop_entry 原位嵌入 timeline 且状态原地刷新、绝不漂移或重复段合并', async () => {
  // 1. director-ui-helpers 与 orchestrator timeline collector 原位保序校验
  const collector = createTimelineCollector();
  collector.appendThinking('先思考方向');
  collector.upsertToolStep({ id: 'st1', tool: 'inspect_workspace', status: 'done', thoughtSummary: '列出工作区' });
  collector.upsertGuidedCard({
    interactionId: 'ask_pos_1',
    kind: 'ask_user_choices',
    title: '对齐镜头方向',
    status: 'pending',
    questions: [{ id: 'q1', question: '画幅', options: [{ label: '16:9' }] }],
  });
  collector.appendText('请先选择以上方向');
  collector.upsertGuidedCard({
    interactionId: 'ask_pos_1',
    kind: 'ask_user_choices',
    title: '对齐镜头方向',
    status: 'submitted',
    submittedSummary: '画幅：16:9',
  });
  collector.upsertSopEntry({
    sopId: 'sop_demo',
    sopName: '公益短片直出 SOP',
    nodeCount: 4,
  });
  collector.appendText('后续正文段落');

  const items = collector.finalize('', null);
  assert.deepEqual(
    items.map((x) => x.kind),
    ['thinking', 'tool_group', 'guided_card', 'text', 'sop_entry', 'text'],
    'guided_card 和 sop_entry 必须各自停留在原发生位且分割文本片段不粘连',
  );
  assert.equal(items[2].card.status, 'submitted', '原位更新后状态应刷新为 submitted');
  assert.equal(items[2].card.submittedSummary, '画幅：16:9');
  assert.equal(items[4].sopEntry.sopName, '公益短片直出 SOP');

  // 2. 前端纯函数等价更新检查
  let uiTl = [];
  uiTl = directorUiHelpers.appendTimelineThinking(uiTl, '推理中');
  uiTl = directorUiHelpers.upsertTimelineGuidedCard(uiTl, {
    interactionId: 'plan_pos_1',
    kind: 'present_production_plan',
    title: '分镜方案',
    status: 'pending',
    shots: [{ shotNo: 1, title: 'S1', durationSec: 4 }],
  });
  uiTl = directorUiHelpers.appendTimelineText(uiTl, '文字说明');
  uiTl = directorUiHelpers.resolveTimelineGuidedCard(uiTl, {
    interactionId: 'plan_pos_1',
    kind: 'present_production_plan',
    response: { approved: true },
  });
  assert.equal(uiTl[1].kind, 'guided_card');
  assert.equal(uiTl[1].card.status, 'approved');
  assert.equal(uiTl[2].kind, 'text');
});

test('S5-05: 已解决交互卡片紧凑折叠摘要与展开回看支持、计划卡批准按钮文案、滚动阈值 96px 与移除 @ 压缩条目', () => {
  const askCard = {
    title: '制作偏好确认',
    status: 'submitted',
    questions: [
      { id: 'ratio', question: '画幅比例' },
      { id: 'tone', question: '影片基调' },
    ],
  };
  const askSum = directorUiHelpers.formatAskResolvedSummary(askCard, {
    answers: { ratio: '9:16 竖屏', tone: '温暖治愈' },
  });
  assert.equal(askSum, '画幅比例：9:16 竖屏；影片基调：温暖治愈');

  const planSum = directorUiHelpers.formatProductionPlanCompactSummary({
    title: '节水公益广告',
    status: 'approved',
    shots: [{ shotNo: 1 }, { shotNo: 2 }, { shotNo: 3 }],
    durationSec: 15,
  });
  assert.match(planSum, /已批准拍摄计划《节水公益广告》/);
  assert.match(planSum, /共 3 镜/);
  assert.match(planSum, /15s/);

  const cardsSrc = fs.readFileSync(path.join(ROOT, 'src/components/DirectorGuidedCards.jsx'), 'utf8');
  assert.match(cardsSrc, /zw-guide-compact/);
  assert.match(cardsSrc, /zw-guide-toggle/);
  assert.match(cardsSrc, /展开详情/);
  assert.match(cardsSrc, /批准开拍并执行/);

  const panelSrc = fs.readFileSync(path.join(ROOT, 'src/components/DirectorPanel.jsx'), 'utf8');
  assert.match(panelSrc, /distToBottom\s*>\s*96/, '回底按钮阈值应调整为 96px');
  assert.doesNotMatch(panelSrc, /cmd_compress/, '@ 菜单中应彻底移除压缩上下文记忆快捷指令');
});

test('S5-06: Ask 问答模式权限硬边界——工具清单纯只读、强行调写/生图工具被硬拦截且禁挂载 legacy blueprint', async () => {
  assert.equal(agentTools.isToolAllowedInChatMode('inspect_workspace', 'ask'), true);
  assert.equal(agentTools.isToolAllowedInChatMode('read_external_context', 'ask'), true);
  assert.equal(agentTools.isToolAllowedInChatMode('infinite_list_boards_and_nodes', 'ask'), true);
  assert.equal(agentTools.isToolAllowedInChatMode('workspace_file_write', 'ask'), false);
  assert.equal(agentTools.isToolAllowedInChatMode('infinite_add_node', 'ask'), false);
  assert.equal(agentTools.isToolAllowedInChatMode('generate_media', 'ask'), false);
  assert.equal(agentTools.isToolAllowedInChatMode('ask_user_choices', 'ask'), false);
  assert.equal(agentTools.isToolAllowedInChatMode('present_production_plan', 'ask'), false);

  const askCatalog = agentTools.getAgentToolsCatalog('auto', { chatMode: 'ask' });
  const blockedEntry = askCatalog.find((x) => x.name === 'workspace_file_write');
  assert.equal(blockedEntry.allowedInMode, false);

  const tmpDir = makeTempDir('zaowu-s5-06-');
  try {
    let infiniteExecuted = false;
    let round = 0;
    let capturedTools = [];
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'k',
        llmModel: 'mock-ask-llm',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all', chatMode: 'ask' } }),
      commandBus: {
        dispatch: async () => {
          infiniteExecuted = true;
          return { ok: true, data: { ok: true } };
        },
      },
    });

    let blockedPayload = null;
    const res = await orch.runAgentTurn({
      sessionId: 'turn_ask_mode',
      chatSessionId: 'chat_ask_mode',
      chatMode: 'ask',
      userMessage: '帮我想三个创意方案',
      fetchImpl: async (_url, init = {}) => {
        round += 1;
        const body = JSON.parse(init.body || '{}');
        if (round === 1) {
          capturedTools = (body.tools || []).map((t) => t.function?.name);
          // 模拟模型幻觉强行在 Ask 模式发出写画布工具调用
          return makeToolCallRes([{ id: 'tc_ask_bad', name: 'infinite_add_node', args: { nodeType: 'text', title: '越权节点' } }]);
        }
        const toolMsg = body.messages.find((m) => m.role === 'tool');
        blockedPayload = JSON.parse(toolMsg.content);
        // 第 2 轮返回普通正文回答
        return makeTextRes('这里提供三个纯讨论创意方案：方案 A、B、C。');
      },
    });

    assert.equal(infiniteExecuted, false, 'Ask 模式下写画布工具绝不可被实际执行');
    assert.ok(!capturedTools.includes('infinite_add_node'), 'Ask 模式下 发给 LLM 的 tools schema 不应暴露写工具');
    assert.ok(!capturedTools.includes('workspace_file_write'));
    assert.ok(!capturedTools.includes('generate_media'));
    assert.equal(blockedPayload.blockedByChatMode, true, '硬拦截应返回 blockedByChatMode: true');
    assert.equal(res.finalChatMode, 'ask');
    assert.equal(res.blueprint, null);
    assert.match(res.reply, /三个纯讨论创意方案/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S5-07: Plan 计划模式禁止直接执行/写入，批准拍摄计划卡后同轮自动升格为 Agent 并广播事件续跑', async () => {
  assert.equal(agentTools.isToolAllowedInChatMode('present_production_plan', 'plan'), true);
  assert.equal(agentTools.isToolAllowedInChatMode('ask_user_choices', 'plan'), true);
  assert.equal(agentTools.isToolAllowedInChatMode('inspect_workspace', 'plan'), true);
  assert.equal(agentTools.isToolAllowedInChatMode('infinite_generate_node', 'plan'), false);
  assert.equal(agentTools.isToolAllowedInChatMode('workspace_file_write', 'plan'), false);

  const tmpDir = makeTempDir('zaowu-s5-07-');
  try {
    const events = [];
    let genExecuted = 0;
    let round = 0;
    let round3Tools = [];
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'k',
        llmModel: 'mock-plan-llm',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all', chatMode: 'plan' } }),
      onAgentEvent: (ev) => events.push(ev),
      commandBus: {
        dispatch: async (cmd) => {
          if (cmd === 'infinite.addNode') return { ok: true, data: { ok: true, nodeId: 'n_plan_exec' } };
          if (cmd === 'infinite.generateNode') {
            genExecuted += 1;
            return { ok: true, data: { ok: true, nodeId: 'n_plan_exec', status: 'done' } };
          }
          return { ok: true, data: { ok: true } };
        },
      },
    });

    let blockedPlanWritePayload = null;
    const turnPromise = orch.runAgentTurn({
      sessionId: 'turn_plan_promote',
      chatSessionId: 'chat_plan_promote',
      chatMode: 'plan',
      userMessage: '先出拍摄计划，再执行',
      fetchImpl: async (_url, init = {}) => {
        round += 1;
        const body = JSON.parse(init.body || '{}');
        if (round === 1) {
          // 1. Plan 模式下尝试写画布 -> 必拦截
          return makeToolCallRes([{ id: 'tc_p1', name: 'infinite_add_node', args: { nodeType: 'image', title: '未批准前试图写入' } }]);
        }
        if (round === 2) {
          const tMsg = body.messages.find((m) => m.role === 'tool');
          blockedPlanWritePayload = JSON.parse(tMsg.content);
          // 2. Plan 模式下输出计划卡等待批准
          return makeToolCallRes([{
            id: 'tc_p2',
            name: 'present_production_plan',
            args: {
              title: '春季环保短片计划',
              positioning: '60s 内公益宣传',
              style: '真实纪实光影',
              shots: [{ shotNo: 1, title: '清晨公园', visual: '洒水车与绿叶', narration: '每一滴水都珍贵', durationSec: 5 }],
            },
          }]);
        }
        if (round === 3) {
          // 3. 批准计划卡后自动升格为 agent，此时 tools schema 应已放开且可以调用执行工具
          round3Tools = (body.tools || []).map((t) => t.function?.name);
          return makeToolCallRes([{ id: 'tc_p3', name: 'infinite_generate_node', args: { boardId: 'default-board', nodeId: 'n_plan_exec' } }]);
        }
        return makeTextRes('已按批准计划自动切至 Agent 模式并完成执行。');
      },
    });

    const planEv = await waitForCondition(() => events.find((e) => e.type === 'agent-plan-card' && e.chatId === 'chat_plan_promote'));
    const resp = orch.respondInteraction({
      chatId: 'chat_plan_promote',
      interactionId: planEv.interactionId,
      payload: { approved: true },
    });
    assert.equal(resp.ok, true);

    const res = await turnPromise;
    assert.equal(blockedPlanWritePayload.blockedByChatMode, true, 'Plan 模式未批准前写操作应被拦截');
    const modeEv = events.find((e) => e.type === 'agent:chat_mode_changed' && e.chatMode === 'agent');
    assert.ok(modeEv, '批准计划卡后必须广播 agent:chat_mode_changed 事件');
    assert.ok(round3Tools.includes('infinite_generate_node'), '切至 Agent 后 tools schema 应立即放开');
    assert.equal(genExecuted, 1, '切至 Agent 后应成功执行工具');
    assert.equal(res.finalChatMode, 'agent');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S5-08: / 斜杠命令解析与过滤、三态循环、session-store chatMode 持久化与 UI 条件显隐', () => {
  assert.equal(directorUiHelpers.cycleChatMode('agent'), 'plan');
  assert.equal(directorUiHelpers.cycleChatMode('plan'), 'ask');
  assert.equal(directorUiHelpers.cycleChatMode('ask'), 'agent');

  assert.equal(directorUiHelpers.SLASH_COMMANDS.length, 7);
  assert.deepEqual(
    directorUiHelpers.SLASH_COMMANDS.map((c) => c.command),
    ['/agent', '/plan', '/ask', '/compact', '/new', '/canvas', '/expert'],
  );

  const trig = directorUiHelpers.detectSlashTrigger('  /pl', 5);
  assert.deepEqual(trig, { start: 2, end: 5, query: 'pl' });
  assert.equal(directorUiHelpers.detectSlashTrigger('hello /plan', 11), null, '句中斜杠不误弹指令菜单');

  const filtered = directorUiHelpers.filterSlashCommands('comp');
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, 'compact');

  const parsedWithArgs = directorUiHelpers.parseSlashCommand('/plan 帮我策划支三镜头节能公益片');
  assert.equal(parsedWithArgs.id, 'plan');
  assert.equal(parsedWithArgs.argsText, '帮我策划支三镜头节能公益片');
  assert.equal(directorUiHelpers.parseSlashCommand('/notfound'), null);

  // 会话持久化 chatMode
  const sessDir = makeTempDir('zaowu-s5-08-');
  try {
    const s1 = sessionStore.createNewSession(sessDir, { chatMode: 'plan' });
    assert.equal(s1.chatMode, 'plan');
    const loaded1 = sessionStore.loadSession(sessDir, s1.id);
    assert.equal(loaded1.chatMode, 'plan');

    sessionStore.saveSession(sessDir, { ...loaded1, chatMode: 'ask' });
    const paged = sessionStore.loadSessionPage(sessDir, s1.id);
    assert.equal(paged.chatMode, 'ask');

    const sDefault = sessionStore.createNewSession(sessDir);
    assert.equal(sDefault.chatMode, 'agent');
  } finally {
    fs.rmSync(sessDir, { recursive: true, force: true });
  }

  // UI 绑定校验
  const panelSrc = fs.readFileSync(path.join(ROOT, 'src/components/DirectorPanel.jsx'), 'utf8');
  assert.match(panelSrc, /currentChatMode === 'agent' && \(/, '仅 Agent 模式下展示工具权限粒度按钮');
  assert.match(panelSrc, /e\.key === 'Tab' && e\.shiftKey/, '需支持 Shift+Tab 循环切换模式');
  assert.match(panelSrc, /zw-mode-chip/);
  assert.match(panelSrc, /zw-slash-menu/);
  const prefsSrc = fs.readFileSync(path.join(ROOT, 'src/components/settings/AgentPrefsPage.jsx'), 'utf8');
  const i18nSrc = fs.readFileSync(path.join(ROOT, 'shared/i18n.cjs'), 'utf8');
  assert.match(prefsSrc, /settings\.agent\.permTitle/);
  assert.match(i18nSrc, /仅 Agent 执行模式生效/);
});

test('S5-09: 无头像极简 AI IDE 文档流、零 34px/64px 缩进、用户复制与实时/结束微交互', () => {
  const panelSrc = fs.readFileSync(path.join(ROOT, 'src/components/DirectorPanel.jsx'), 'utf8');
  assert.doesNotMatch(panelSrc, /zw-agent-h/, '主对话气泡头像头行 zw-agent-h 必须彻底移除');
  assert.doesNotMatch(panelSrc, /zw-agent-av/, '消息区头像容器 zw-agent-av 必须移除');
  assert.doesNotMatch(panelSrc, /<BrandMark\b/, '消息流不再使用 BrandMark 头像（仅空状态保留 BrandTile）');
  assert.match(panelSrc, /zw-live-footer/, '应具备底部 AI IDE 实时活动状态条');
  assert.match(panelSrc, /zw-live-dot/);
  assert.match(panelSrc, /zw-turn-foot/);
  assert.match(panelSrc, /zw-turn-copy/);
  assert.match(panelSrc, /已手工中止/);
  assert.match(panelSrc, /zw-msg-copy/);
  assert.match(panelSrc, /embeddedCardIds/, '历史/实时态应对已进入 timeline 的引导卡去重');

  const v3Css = fs.readFileSync(path.join(ROOT, 'src/styles/v3.css'), 'utf8');
  assert.doesNotMatch(v3Css, /\.zw-agent-h\b/, 'CSS 不再保留已淘汰的 zw-agent-h 样式');
  assert.doesNotMatch(v3Css, /margin:\s*[^;\n]*34px/, '主对话区严禁残留 34px 左缩进偏移');
  assert.doesNotMatch(v3Css, /margin-left:\s*34px/, '主对话区严禁残留 34px margin-left 缩进');
  assert.doesNotMatch(v3Css, /margin:\s*[^;\n]*64px/, '内联提示严禁残留 64px 左缩进偏移');
});

test('S5-10: 全局源码静态门禁（零 UTF-8 BOM、零硬编码 Hex/RGB、零 Emoji/装饰符号、零新增依赖）', () => {
  const symRe = /[\u2600-\u27BF\u2B00-\u2BFF\u{1F000}-\u{1FAFF}]/gu;
  const checkFiles = [
    'shared/director-ui-helpers.cjs',
    'shared/ui-presets.cjs',
    'shared/media-capabilities.cjs',
    'electron/services/media-gen.cjs',
    'electron/services/agent-tools.cjs',
    'electron/services/agent-orchestrator.cjs',
    'electron/services/session-store.cjs',
    'electron/ipc/sessions.cjs',
    'electron/preload.cjs',
    'electron/main.cjs',
    'src/App.jsx',
    'src/hooks/useSessions.js',
    'src/hooks/useAgentTurn.js',
    'src/components/DirectorPanel.jsx',
    'src/components/DirectorGuidedCards.jsx',
    'src/components/infinite/CardNode.jsx',
    'src/components/infinite/node-runner.js',
    'src/components/InfiniteCanvasView.jsx',
    'src/components/settings/AgentPrefsPage.jsx',
    'src/styles/v3.css',
    'test/slice5-ide-chat-and-resilience.test.cjs',
  ];

  for (const rel of checkFiles) {
    const abs = path.join(ROOT, rel);
    const buf = fs.readFileSync(abs);
    assert.equal(
      buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf,
      false,
      `${rel} 不得带 UTF-8 BOM`,
    );
    const content = buf.toString('utf8');
    if (rel.startsWith('src/')) {
      assert.equal(content.match(symRe), null, `${rel} 不得包含 Emoji/装饰符号`);
      if (!rel.endsWith('.css')) {
        assert.doesNotMatch(content, /#[0-9a-fA-F]{3,8}\b/, `${rel} 不得包含硬编码 Hex 色值`);
        assert.doesNotMatch(content, /\brgba?\s*\(/i, `${rel} 不得包含硬编码 rgb/rgba 色值`);
      } else {
        // v3.css 末尾切片卡 5 区块也不允许出现写死色值
        const tailIdx = content.indexOf('切片卡5');
        if (tailIdx >= 0) {
          const tail = content.slice(tailIdx);
          assert.doesNotMatch(tail, /#[0-9a-fA-F]{3,8}\b/, 'v3.css 切片卡5 新增 CSS 不得包含硬编码 Hex');
          assert.doesNotMatch(tail, /\brgba?\s*\(/i, 'v3.css 切片卡5 新增 CSS 不得包含硬编码 rgb/rgba');
        }
      }
    }
  }
});
test('S5-11: 画布保存剥离 onSwitchModel 与函数字段、思考条完成态退出推理中、回合结束清理画布焦点', () => {
  // 1. 无限画布保存清洗校验（源码包含显式剥离 onSwitchModel + 兜底剔除 function）
  const canvasSrc = fs.readFileSync(path.join(ROOT, 'src/components/InfiniteCanvasView.jsx'), 'utf8');
  assert.match(canvasSrc, /onSwitchToAutoVideo,\s*\r?\n\s*onSwitchModel,/);
  assert.match(canvasSrc, /typeof val !== 'function'/);

  // 模拟执行 scheduleSave 的同构清洗并验证可通过 Electron IPC structuredClone
  const dirtyNode = {
    id: 'n1',
    type: 'image',
    position: { x: 100, y: 100 },
    data: {
      title: '测试节点',
      prompt: '画一个暖光客厅',
      onSwitchModel: () => {},
      onRunNode: () => {},
      arbitraryFutureCallback: () => {},
      isAgentFocus: true,
      agentActionLabel: '正在生成高清画面',
    },
  };
  const {
    onSwitchModel: _omitSwitch,
    onRunNode: _omitRun,
    isAgentFocus: _omitFocus,
    agentActionLabel: _omitLabel,
    ...rest
  } = dirtyNode.data;
  const serializableData = {};
  for (const [key, val] of Object.entries(rest)) {
    if (typeof val !== 'function') serializableData[key] = val;
  }
  const cloned = structuredClone({ id: dirtyNode.id, type: dirtyNode.type, position: dirtyNode.position, data: serializableData });
  assert.equal(cloned.data.title, '测试节点');
  assert.equal(cloned.data.onSwitchModel, undefined);
  assert.equal(cloned.data.arbitraryFutureCallback, undefined);

  // 2. 历史/非末尾思考条不得持续显示「推理中」
  const panelSrc = fs.readFileSync(path.join(ROOT, 'src/components/DirectorPanel.jsx'), 'utf8');
  assert.match(
    panelSrc,
    /activeStreaming=\{Boolean\(isStreaming && idx === safeItems\.length - 1 && !pendingInteraction && !pendingPerm\)\}/,
    '思考折叠条仅当流式末尾且无挂起交互/审批卡时才显示推理中',
  );
  assert.doesNotMatch(panelSrc, /lastThinkIdx/, '不应再使用仅匹配最后一段思考的过期判定');

  // 3. 回合结束与手工中止均清理 agentCanvasFocus 与 lastCanvasFocus，且 InfiniteCanvasView 不触发保存清理节点焦点
  const turnSrc = fs.readFileSync(path.join(ROOT, 'src/hooks/useAgentTurn.js'), 'utf8');
  assert.match(
    turnSrc,
    /finally\s*\{[\s\S]*?if\s*\(isForeground\)\s*\{[\s\S]*?setAgentCanvasFocus\(\{[\s\S]*?targetCanvas:\s*''[\s\S]*?nodeId:\s*''/,
    'useAgentTurn finally 收尾必须清理前台 agentCanvasFocus',
  );
  assert.match(
    turnSrc,
    /handleAbortAgent[\s\S]*?setAgentCanvasFocus\(\{[\s\S]*?targetCanvas:\s*''[\s\S]*?lastCanvasFocus:\s*null/,
    'handleAbortAgent 手工中止时必须立即清理 agentCanvasFocus 与 lastCanvasFocus',
  );
  assert.match(
    canvasSrc,
    /!agentFocus\s*\|\|\s*agentFocus\.targetCanvas !== 'infinite'\s*\|\|\s*!agentFocus\.nodeId/,
    'InfiniteCanvasView 在焦点为空或非无限画布时必须立即清理节点高亮与动作标签',
  );
  assert.match(canvasSrc, /isAgentFocus:\s*false,\s*agentActionLabel:\s*''/);
});

test('S5-12: ACP/MCP 模式下 Plan 批准计划卡后自动注入续跑指令并切入全量 29 工具 Agent 模式执行', async () => {
  const tmpDir = makeTempDir('zaowu-s5-12-');
  const origRunAcpPrompt = acpClient.runAcpPrompt;
  const capturedRounds = [];
  let infiniteAddCalled = false;

  try {
    acpClient.runAcpPrompt = async (opts = {}) => {
      const roundIdx = capturedRounds.length + 1;
      const toolNames = (opts.tools || []).map((t) => t.name);
      capturedRounds.push({
        roundIdx,
        toolNames,
        messages: Array.isArray(opts.messages) ? opts.messages.map((m) => ({ ...m })) : [],
      });

      if (roundIdx === 1) {
        // 第 1 轮处于 Plan 模式：MCP Bridge 只应暴露 9 个规划/只读工具
        assert.equal(toolNames.length, agentTools.PLAN_ALLOWED_TOOLS.size);
        assert.ok(!toolNames.includes('infinite_add_node'));
        const planRes = await opts.executeTool('present_production_plan', {
          title: 'ACP 模式春节短片计划',
          positioning: '公益宣传',
          style: '暖金电影感',
          durationSec: 12,
          shots: [{ shotNo: 1, title: '清晨站台', visual: '微光人流', narration: '归途启程', durationSec: 4 }],
        });
        assert.equal(planRes.approved, true);
        assert.match(String(planRes.agentPromotionNotice || ''), /升格为 Agent 模式/);
        // 模拟 ACP 进程受限于旧 tools/list 只自然输出一段收尾文字后结束（hasToolCalls === false）
        return {
          content: '收到您的批准，系统即将切入完整执行工具继续制作。',
          reasoning: '已完成计划确认。',
          usedMcpTools: true,
          executedMcpTools: [{ name: 'present_production_plan', ok: true }],
          acpToolEvents: [],
          modelUsed: 'gemini-acp-mock',
          endpointUsed: 'acp://mock',
          protocolUsed: 'acp',
        };
      }

      // 第 2 轮必须已重入并获得全部 29 个 Agent 工具
      assert.equal(toolNames.length, agentTools.AGENT_TOOLS_SCHEMA.length);
      assert.ok(toolNames.includes('infinite_add_node'));
      const lastMsg = opts.messages?.[opts.messages.length - 1];
      assert.equal(lastMsg?.role, 'user');
      assert.match(String(lastMsg?.content || ''), /正式升格至 Agent 执行模式并开放全部 29 个/);

      const addRes = await opts.executeTool('infinite_add_node', {
        boardId: 'default-board',
        nodeType: 'image',
        title: '清晨站台首帧',
        prompt: '暖光清晨高铁站台',
      });
      assert.equal(addRes.ok, true);
      return {
        content: '已按批准计划自动进入 Agent 模式并完成画布首帧建卡。',
        reasoning: '',
        usedMcpTools: true,
        executedMcpTools: [{ name: 'infinite_add_node', ok: true }],
        acpToolEvents: [],
        modelUsed: 'gemini-acp-mock',
        endpointUsed: 'acp://mock',
        protocolUsed: 'acp',
      };
    };

    const events = [];
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        providerId: 'gemini',
        providerType: 'acp',
        apiProtocol: 'acp',
        binaryPath: 'mock-gemini-acp',
        llmModel: 'gemini-acp-mock',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all', chatMode: 'plan' } }),
      onAgentEvent: (ev) => events.push(ev),
      commandBus: {
        dispatch: async (cmd) => {
          if (cmd === 'infinite.addNode') {
            infiniteAddCalled = true;
            return { ok: true, data: { ok: true, node: { id: 'inf_acp_1' }, board: { id: 'default-board', nodes: [{ id: 'inf_acp_1' }] } } };
          }
          return { ok: true, data: { ok: true } };
        },
      },
    });

    const turnPromise = orch.runAgentTurn({
      sessionId: 'turn_acp_plan_reenter',
      chatSessionId: 'chat_acp_plan_reenter',
      chatMode: 'plan',
      userMessage: '先出拍摄计划再执行',
    });

    const planEv = await waitForCondition(
      () => events.find((e) => e.type === 'agent-plan-card' && e.chatId === 'chat_acp_plan_reenter'),
      4000,
    );
    const resp = orch.respondInteraction({
      chatId: 'chat_acp_plan_reenter',
      interactionId: planEv.interactionId,
      payload: { approved: true },
    });
    assert.equal(resp.ok, true);

    const res = await turnPromise;
    assert.equal(capturedRounds.length, 2, 'ACP 批准计划卡后必须自动重入第 2 轮并注入全部 29 工具');
    assert.equal(infiniteAddCalled, true, '第 2 轮必须成功调用写画布执行工具');
    assert.equal(res.finalChatMode, 'agent');
    assert.ok(events.some((e) => e.type === 'agent:chat_mode_changed' && e.chatMode === 'agent'));
  } finally {
    acpClient.runAcpPrompt = origRunAcpPrompt;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S5-13: 第三方中转站挂载 qwen-image* 时免百炼无效探测直走 OpenAI 通道，百炼官方与 /dashscope 保持原生路由', async () => {
  const dir = makeTempDir('zaowu-s5-13-');
  try {
    const refPng = path.join(dir, 'ref.png');
    fs.writeFileSync(
      refPng,
      Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+X8sAAAAASUVORK5CYII=', 'base64'),
    );
    const outPng1 = path.join(dir, 'amd-edit.png');
    const outPng2 = path.join(dir, 'amd-t2i.png');
    const outPng3 = path.join(dir, 'ds-route.png');

    // 1. 第三方自建 OpenAI 兼容网关+ qwen-image-2.1-turbo + 参考图 -> 直走 /v1/images/edits，不发 multimodal-generation
    const amdEditUrls = [];
    const resEdit = await mediaGen.callImageGeneration({
      baseUrl: 'https://gpu-gateway.example.com/v1',
      apiKey: 'sk-amd-test',
      providerId: 'custom_amd',
      model: 'qwen-image-2.1-turbo',
      mode: 'image_edit',
      prompt: '保留人物并优化光影',
      refImagePaths: [refPng],
      outPngPath: outPng1,
      fetchImpl: async (url) => {
        amdEditUrls.push(String(url));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [{ b64_json: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+X8sAAAAASUVORK5CYII=' }],
          }),
          text: async () => '',
        };
      },
    });
    assert.equal(resEdit.ok, true);
    assert.equal(amdEditUrls.length, 1);
    assert.equal(amdEditUrls[0], 'https://gpu-gateway.example.com/v1/images/edits');
    assert.ok(!amdEditUrls.some((u) => u.includes('multimodal-generation')), '第三方中转禁止发出多余百炼探测');

    // 2. 第三方中转站 + qwen-image-2.1-turbo 纯文生图 -> 直走 /v1/images/generations
    const amdGenUrls = [];
    const resGen = await mediaGen.callImageGeneration({
      baseUrl: 'https://gpu-gateway.example.com/v1',
      apiKey: 'sk-amd-test',
      providerId: 'custom_amd',
      model: 'qwen-image-2.1-turbo',
      mode: 't2i',
      prompt: '清晨太阳光穿透树林',
      outPngPath: outPng2,
      fetchImpl: async (url) => {
        amdGenUrls.push(String(url));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [{ b64_json: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+X8sAAAAASUVORK5CYII=' }],
          }),
          text: async () => '',
        };
      },
    });
    assert.equal(resGen, outPng2);
    assert.deepEqual(amdGenUrls, ['https://gpu-gateway.example.com/v1/images/generations']);

    // 3. 显式 providerId === "dashscope" 或路径包含 /dashscope 时，依然走百炼原生多模态端点
    const dsUrls = [];
    const resDs = await mediaGen.callImageGeneration({
      baseUrl: 'https://proxy.example.com/dashscope/v1',
      apiKey: 'sk-ds-test',
      providerId: 'dashscope',
      model: 'qwen-image-2.1-turbo',
      mode: 'image_edit',
      prompt: '百炼渠道修图',
      refImagePaths: [refPng],
      outPngPath: outPng3,
      fetchImpl: async (url) => {
        dsUrls.push(String(url));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            output: {
              choices: [{
                message: {
                  content: [{ image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+X8sAAAAASUVORK5CYII=' }],
                },
              }],
            },
          }),
          text: async () => '',
        };
      },
    });
    assert.equal(resDs.ok, true);
    assert.ok(dsUrls[0].includes('/api/v1/services/aigc/multimodal-generation/generation'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('S5-14: shared/media-capabilities 为 ltx-2.3* / ltx* 补齐视频模式、时长、分辨率与原生伴音能力画像', () => {
  const ltx23 = mediaCapabilities.resolveVideoModelCapabilities('ltx-2.3-22b-video', {
    baseUrl: 'https://video-gateway.example.com/v1',
  });
  assert.equal(ltx23.family, 'ltx');
  assert.deepEqual(ltx23.modes, ['t2v', 'i2v_first']);
  assert.deepEqual(ltx23.durations, ['auto', 4, 5, 8]);
  assert.deepEqual(ltx23.resolutions, ['480p', '720p', '1080p']);
  assert.equal(ltx23.supportsAudio, true);
  assert.equal(ltx23.protocolFamily, 'openai_videos');

  const ltxBase = mediaCapabilities.resolveVideoModelCapabilities('ltx-video');
  assert.equal(ltxBase.family, 'ltx');
  assert.deepEqual(ltxBase.modes, ['t2v', 'i2v_first']);
  assert.deepEqual(ltxBase.durations, ['auto', 4, 5, 8]);
  assert.deepEqual(ltxBase.resolutions, ['480p', '720p', '1080p']);
  assert.equal(ltxBase.supportsAudio, true);
});
