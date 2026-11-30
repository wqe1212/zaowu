'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createAgentOrchestrator,
  classifyToolRisk,
  classifyAgentError,
  getAgentToolsCatalog,
  AGENT_TOOLS_SCHEMA,
} = require('../electron/services/agent-orchestrator.cjs');
const {
  normalizeAskChoicesCard,
  normalizeProductionPlanCard,
} = require('../electron/services/agent-tools.cjs');
const { registerRunIpc } = require('../electron/ipc/run.cjs');
const sopSchema = require('../shared/sop-schema.cjs');

const ROOT = path.resolve(__dirname, '..');

function mockJsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeToolCallRes(toolCalls, content = '') {
  return mockJsonResponse({
    model: 'mock-director-llm',
    choices: [{
      message: {
        role: 'assistant',
        content,
        tool_calls: toolCalls.map((tc, idx) => ({
          id: tc.id || `tc_${idx + 1}`,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.args || {}),
          },
        })),
      },
    }],
  });
}

function makeTextRes(content) {
  return mockJsonResponse({
    model: 'mock-director-llm',
    choices: [{
      message: {
        role: 'assistant',
        content,
      },
    }],
  });
}

async function waitForCondition(predicate, timeoutMs = 2000, intervalMs = 10) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error('等待异步条件超时');
}

test('DF-01: 导演交互工具 Schema、安全分级、卡片归一化与系统提示词意图分流校验', async () => {
  const toolNames = new Set(AGENT_TOOLS_SCHEMA.map((t) => t.name));
  assert.equal(toolNames.has('ask_user_choices'), true);
  assert.equal(toolNames.has('present_production_plan'), true);
  assert.equal(toolNames.has('save_sop'), true);

  for (const name of ['ask_user_choices', 'present_production_plan', 'save_sop']) {
    const risk = classifyToolRisk(name, {}, { outputBaseDir: 'sandbox', providerConfig: {} });
    assert.equal(risk.level, 'safe', `${name} 应判定为 safe`);
  }

  for (const mode of ['auto', 'ask', 'allow_all']) {
    const catalog = getAgentToolsCatalog(mode, { outputBaseDir: 'sandbox', providerConfig: {} });
    for (const name of ['ask_user_choices', 'present_production_plan', 'save_sop']) {
      const entry = catalog.find((x) => x.name === name);
      assert.ok(entry, `工具目录应包含 ${name}`);
      assert.equal(entry.riskLevel, 'safe');
      assert.equal(entry.requiresApproval, false);
    }
  }

  // Ask 卡片归一化与空题目校验
  const askCard = normalizeAskChoicesCard({
    title: '确认创作方向',
    questions: [
      {
        id: 'ratio',
        question: '选择目标画幅',
        options: [
          { label: '16:9 横屏', description: '适合 B 站与大屏展示', recommended: true },
          '9:16 竖屏',
        ],
      },
    ],
  });
  assert.equal(askCard.allowCustomText, true);
  assert.equal(askCard.questions.length, 1);
  assert.equal(askCard.questions[0].options[0].recommended, true);
  assert.equal(askCard.questions[0].options[1].label, '9:16 竖屏');
  assert.throws(() => normalizeAskChoicesCard({ questions: [] }), /至少需要 1 道/);

  // Plan 卡片归一化：无外部生图/视频模型时自动识别 zeroCost=true 与本机渲染引擎
  const planCard = normalizeProductionPlanCard({
    title: '公益反诈 20 秒短片',
    positioning: '面向社区居民与家庭群转发',
    style: '温暖纪录片质感',
    shots: [
      { shotNo: 1, title: '开场钩子', visual: '夜晚手机来电特写', narration: '陌生来电要求转账？', durationSec: 5 },
      { shotNo: 2, title: '温情提醒', visual: '家人陪伴核实信息', narration: '多问一句，守住养老钱。', durationSec: 7 },
    ],
  }, { llmModel: 'mock-llm', imageModel: '', videoModel: '' });
  assert.equal(planCard.zeroCost, true);
  assert.equal(planCard.durationSec, 12);
  assert.ok(planCard.engines.length >= 2);
  assert.match(planCard.enginesSummary, /零成本|本机/);
  assert.throws(() => normalizeProductionPlanCard({ title: '空分镜', shots: [] }), /至少需要 1 条分镜/);

  // 系统提示词验证 4 类意图分流完整写入且保留未配置槽位声明
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-df01-'));
  try {
    let capturedAgentPrompt = '';
    let capturedPlanPrompt = '';
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'k',
        llmModel: 'mock-director-llm',
        imageModel: '',
        videoModel: '',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'auto' } }),
    });
    await orch.runAgentTurn({
      sessionId: 'turn_df01',
      chatSessionId: 'chat_df01',
      chatMode: 'agent',
      userMessage: '我想拍个片子',
      fetchImpl: async (_url, init = {}) => {
        const body = JSON.parse(init.body || '{}');
        capturedAgentPrompt = body.messages?.[0]?.content || '';
        return makeTextRes('已收到');
      },
    });
    await orch.runAgentTurn({
      sessionId: 'turn_df01_plan',
      chatSessionId: 'chat_df01_plan',
      chatMode: 'plan',
      userMessage: '先出拍摄计划',
      fetchImpl: async (_url, init = {}) => {
        const body = JSON.parse(init.body || '{}');
        capturedPlanPrompt = body.messages?.[0]?.content || '';
        return makeTextRes('已输出计划');
      },
    });
    assert.match(capturedAgentPrompt, /ask_user_choices/);
    assert.match(capturedAgentPrompt, /publish_plan_steps/);
    assert.match(capturedPlanPrompt, /present_production_plan/);
    assert.match(capturedAgentPrompt, /生图=未配置/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DF-02: ask_user_choices 挂起 -> 结构化选择提交、steerTurn 自由文本接管与新发消息接管均无缝恢复', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-df02-'));
  try {
    const events = [];
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'k',
        llmModel: 'mock-director-llm',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'auto' } }),
      onAgentEvent: (ev) => events.push(ev),
    });

    // 场景 A：结构化选择提交恢复
    let stepA = 0;
    let receivedAskPayloadA = null;
    const turnPromiseA = orch.runAgentTurn({
      sessionId: 'turn_ask_card',
      chatSessionId: 'chat_ask_card',
      userMessage: '帮我拍一条新品耳机短片',
      fetchImpl: async (_url, init = {}) => {
        stepA += 1;
        const body = JSON.parse(init.body || '{}');
        if (stepA === 1) {
          return makeToolCallRes([{
            id: 'tc_ask_1',
            name: 'ask_user_choices',
            args: {
              title: '先对齐短片方向',
              summary: '选完立刻出拍摄计划',
              allowCustomText: true,
              questions: [
                {
                  id: 'platform',
                  question: '主要发布平台',
                  multiSelect: false,
                  options: [
                    { label: '抖音 9:16 竖屏', recommended: true },
                    { label: 'B 站 16:9 横屏' },
                  ],
                },
                {
                  id: 'highlights',
                  question: '重点突出卖点',
                  multiSelect: true,
                  options: [
                    { label: '主动降噪' },
                    { label: '超长续航' },
                  ],
                },
              ],
            },
          }]);
        }
        const toolMsg = body.messages.find((m) => m.role === 'tool');
        receivedAskPayloadA = JSON.parse(toolMsg.content);
        return makeTextRes('已收到你的选择，准备进入计划确认。');
      },
    });

    const askEvA = await waitForCondition(() => events.find((e) => e.type === 'agent-ask-choices' && e.chatId === 'chat_ask_card'));
    assert.equal(askEvA.sessionId, 'turn_ask_card');
    assert.equal(askEvA.questions.length, 2);

    const respA = orch.respondInteraction({
      chatId: 'chat_ask_card',
      interactionId: askEvA.interactionId,
      payload: {
        answers: {
          platform: '抖音 9:16 竖屏',
          highlights: ['主动降噪', '超长续航'],
        },
        customText: '结尾加购买口令',
      },
    });
    assert.equal(respA.ok, true);

    const resA = await turnPromiseA;
    assert.equal(receivedAskPayloadA.submittedBy, 'card');
    assert.equal(receivedAskPayloadA.answers.platform, '抖音 9:16 竖屏');
    assert.deepEqual(receivedAskPayloadA.answers.highlights, ['主动降噪', '超长续航']);
    assert.equal(receivedAskPayloadA.customText, '结尾加购买口令');
    assert.equal(resA.interactions.length, 1);
    assert.ok(events.some((e) => e.type === 'agent:interaction_resolved' && e.interactionId === askEvA.interactionId && e.source === 'card'));

    // 场景 B：挂起态通过 steerTurn 自由文本接管不卡死
    let stepB = 0;
    let receivedAskPayloadB = null;
    const turnPromiseB = orch.runAgentTurn({
      sessionId: 'turn_ask_steer',
      chatSessionId: 'chat_ask_steer',
      userMessage: '拍个咖啡店开业视频',
      fetchImpl: async (_url, init = {}) => {
        stepB += 1;
        const body = JSON.parse(init.body || '{}');
        if (stepB === 1) {
          return makeToolCallRes([{
            id: 'tc_ask_b',
            name: 'ask_user_choices',
            args: {
              title: '选择咖啡店风格',
              questions: [{ id: 'tone', question: '期望风格', options: ['日系清新', '复古胶片'] }],
            },
          }]);
        }
        const toolMsg = body.messages.find((m) => m.role === 'tool');
        receivedAskPayloadB = JSON.parse(toolMsg.content);
        return makeTextRes('已采纳你的文字需求，进入下一步。');
      },
    });

    const askEvB = await waitForCondition(() => events.find((e) => e.type === 'agent-ask-choices' && e.chatId === 'chat_ask_steer'));
    const steerRes = orch.steerTurn('turn_ask_steer', '不用选了，直接做 15 秒复古胶片竖屏，突出手冲拉花');
    assert.equal(steerRes.ok, true);
    assert.equal(steerRes.interceptedInteraction, true);
    assert.equal(steerRes.interactionId, askEvB.interactionId);

    await turnPromiseB;
    assert.equal(receivedAskPayloadB.submittedBy, 'free_text');
    assert.match(receivedAskPayloadB.freeText, /复古胶片竖屏/);
    assert.ok(events.some((e) => e.type === 'agent:interaction_resolved' && e.interactionId === askEvB.interactionId && e.source === 'free_text'));

    // 场景 C：挂起态直接再次调用 runAgentTurn 发新文字也能无缝接管不报忙
    let stepC = 0;
    let receivedAskPayloadC = null;
    const turnPromiseC = orch.runAgentTurn({
      sessionId: 'turn_ask_newmsg',
      chatSessionId: 'chat_ask_newmsg',
      userMessage: '做一个城市漫游短片',
      fetchImpl: async (_url, init = {}) => {
        stepC += 1;
        const body = JSON.parse(init.body || '{}');
        if (stepC === 1) {
          return makeToolCallRes([{
            id: 'tc_ask_c',
            name: 'ask_user_choices',
            args: {
              title: '城市与时长',
              questions: [{ id: 'city', question: '拍摄城市', options: ['上海', '成都'] }],
            },
          }]);
        }
        const toolMsg = body.messages.find((m) => m.role === 'tool');
        receivedAskPayloadC = JSON.parse(toolMsg.content);
        return makeTextRes('已按成都夜景路线继续制作。');
      },
    });

    await waitForCondition(() => events.find((e) => e.type === 'agent-ask-choices' && e.chatId === 'chat_ask_newmsg'));
    const takeoverRes = await orch.runAgentTurn({
      sessionId: 'turn_ask_newmsg_2',
      chatSessionId: 'chat_ask_newmsg',
      userMessage: '拍成都夜晚街头，20 秒横屏',
    });
    assert.equal(takeoverRes.takenOverInteraction, true);
    assert.equal(takeoverRes.intent, 'interaction_takeover');

    const resC = await turnPromiseC;
    assert.equal(receivedAskPayloadC.submittedBy, 'free_text');
    assert.match(receivedAskPayloadC.freeText, /成都夜晚街头/);
    assert.match(resC.reply, /成都夜景/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DF-03: present_production_plan 挂起 -> 修改意见打回重审 -> 批准开拍继续执行制作', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-df03-'));
  try {
    const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
    const events = [];
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'k',
        llmModel: 'mock-director-llm',
        imageModel: '',
        videoModel: '',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'auto' } }),
      renderHtmlToPng: async (_html, outPath) => {
        fs.writeFileSync(outPath, tinyPng);
        return outPath;
      },
      onAgentEvent: (ev) => events.push(ev),
    });

    let step = 0;
    const planToolResults = [];
    const turnPromise = orch.runAgentTurn({
      sessionId: 'turn_plan_flow',
      chatSessionId: 'chat_plan_flow',
      userMessage: '帮我做一条 20 秒横屏公益环保宣传片，科技极简风',
      fetchImpl: async (_url, init = {}) => {
        step += 1;
        const body = JSON.parse(init.body || '{}');
        if (step === 1) {
          return makeToolCallRes([{
            id: 'tc_plan_1',
            name: 'present_production_plan',
            args: {
              title: '城市微光 · 环保倡议',
              positioning: '科普与品牌公益传播',
              style: '极简工程美学',
              durationSec: 20,
              shots: [
                { shotNo: 1, title: '城市能耗对比', visual: '数据曲线动画', durationSec: 10 },
                { shotNo: 2, title: '绿色行动倡议', visual: '标语定格', durationSec: 10 },
              ],
            },
          }]);
        }
        if (step === 2) {
          const toolMsgs = body.messages.filter((m) => m.role === 'tool');
          planToolResults.push(JSON.parse(toolMsgs[toolMsgs.length - 1].content));
          return makeToolCallRes([{
            id: 'tc_plan_2',
            name: 'present_production_plan',
            args: {
              title: '城市微光 · 环保倡议（12秒紧凑版）',
              positioning: '短视频快节奏传播',
              style: '极简工程美学',
              durationSec: 12,
              shots: [
                { shotNo: 1, title: '开场数据冲击', visual: '动态数字跃升', durationSec: 6 },
                { shotNo: 2, title: '行动号召收尾', visual: '主标语落版', durationSec: 6 },
              ],
            },
          }]);
        }
        if (step === 3) {
          const toolMsgs = body.messages.filter((m) => m.role === 'tool');
          planToolResults.push(JSON.parse(toolMsgs[toolMsgs.length - 1].content));
          return makeToolCallRes([{
            id: 'tc_render_1',
            name: 'render_poster_png',
            args: {
              html: '<html><body><h1>城市微光</h1></body></html>',
              fileName: 'frame_01.png',
              purpose: 'storyboard',
            },
          }]);
        }
        return makeTextRes('已按批准后的 12 秒方案完成视觉帧 frame_01.png 渲染。');
      },
    });

    const planEv1 = await waitForCondition(() => events.find((e) => e.type === 'agent-plan-card'));
    assert.equal(planEv1.zeroCost, true);
    assert.equal(planEv1.durationSec, 20);

    // 第一次：提出修改意见打回重审
    const rejectRes = orch.respondInteraction({
      chatId: 'chat_plan_flow',
      interactionId: planEv1.interactionId,
      payload: { approved: false, feedback: '请压缩到 12 秒，节奏更紧凑' },
    });
    assert.equal(rejectRes.ok, true);

    const planEv2 = await waitForCondition(() => events.filter((e) => e.type === 'agent-plan-card')[1]);
    assert.notEqual(planEv2.interactionId, planEv1.interactionId);
    assert.equal(planEv2.durationSec, 12);

    // 第二次：批准开拍
    const approveRes = orch.respondInteraction({
      chatId: 'chat_plan_flow',
      interactionId: planEv2.interactionId,
      payload: { approved: true },
    });
    assert.equal(approveRes.ok, true);

    const finalRes = await turnPromise;
    assert.equal(planToolResults.length, 2);
    assert.equal(planToolResults[0].approved, false);
    assert.match(planToolResults[0].feedback, /12 秒/);
    assert.equal(planToolResults[1].approved, true);
    assert.equal(finalRes.interactions.length, 2);
    assert.equal(finalRes.mediaArtifact?.images?.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DF-04: 多会话并发挂起严格按 chatId 隔离（会话 A 与 B 互不覆盖、跨会话提交被拦截、产出目录严格隔离）', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-df04-'));
  try {
    const events = [];
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'k',
        llmModel: 'mock-director-llm',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'auto' } }),
      onAgentEvent: (ev) => events.push(ev),
    });

    let stepA = 0;
    let answerA = null;
    const promiseA = orch.runAgentTurn({
      sessionId: 'turn_A',
      chatSessionId: 'chat_A',
      userMessage: '会话 A 任务',
      fetchImpl: async (_url, init = {}) => {
        stepA += 1;
        const body = JSON.parse(init.body || '{}');
        if (stepA === 1) {
          return makeToolCallRes([{
            id: 'tc_a',
            name: 'ask_user_choices',
            args: { title: '会话 A 问答', questions: [{ id: 'qA', question: 'A 选什么', options: ['A1', 'A2'] }] },
          }]);
        }
        answerA = JSON.parse(body.messages.find((m) => m.role === 'tool').content);
        return makeTextRes('会话 A 已完成');
      },
    });

    let stepB = 0;
    let planRespB = null;
    const promiseB = orch.runAgentTurn({
      sessionId: 'turn_B',
      chatSessionId: 'chat_B',
      userMessage: '会话 B 任务',
      fetchImpl: async (_url, init = {}) => {
        stepB += 1;
        const body = JSON.parse(init.body || '{}');
        if (stepB === 1) {
          return makeToolCallRes([{
            id: 'tc_b',
            name: 'present_production_plan',
            args: { title: '会话 B 计划', shots: [{ title: 'B 镜头 1', visual: '画面 B', durationSec: 5 }] },
          }]);
        }
        planRespB = JSON.parse(body.messages.find((m) => m.role === 'tool').content);
        return makeTextRes('会话 B 已完成');
      },
    });

    const evA = await waitForCondition(() => events.find((e) => e.type === 'agent-ask-choices' && e.chatId === 'chat_A'));
    const evB = await waitForCondition(() => events.find((e) => e.type === 'agent-plan-card' && e.chatId === 'chat_B'));

    assert.equal(orch.getPendingInteraction('chat_A')?.interactionId, evA.interactionId);
    assert.equal(orch.getPendingInteraction('chat_B')?.interactionId, evB.interactionId);

    // 跨会话错误提交必须拦截
    const wrongCross = orch.respondInteraction({
      chatId: 'chat_A',
      interactionId: evB.interactionId,
      payload: { approved: true },
    });
    assert.equal(wrongCross.ok, false);
    assert.equal(orch.getPendingInteraction('chat_A')?.interactionId, evA.interactionId);
    assert.equal(orch.getPendingInteraction('chat_B')?.interactionId, evB.interactionId);

    // 先完成 B，确认 A 仍挂起且未被串流
    const okB = orch.respondInteraction({
      chatId: 'chat_B',
      interactionId: evB.interactionId,
      payload: { approved: true },
    });
    assert.equal(okB.ok, true);
    const resB = await promiseB;
    assert.equal(planRespB.approved, true);
    assert.match(resB.reply, /会话 B/);
    assert.equal(orch.getPendingInteraction('chat_B'), null);
    assert.equal(orch.getPendingInteraction('chat_A')?.interactionId, evA.interactionId);

    // 再完成 A
    const okA = orch.respondInteraction({
      chatId: 'chat_A',
      interactionId: evA.interactionId,
      payload: { answers: { qA: 'A2' } },
    });
    assert.equal(okA.ok, true);
    const resA = await promiseA;
    assert.equal(answerA.answers.qA, 'A2');
    assert.match(resA.reply, /会话 A/);
    assert.equal(fs.existsSync(path.join(tmpDir, 'session-chat_A')), true);
    assert.equal(fs.existsSync(path.join(tmpDir, 'session-chat_B')), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DF-05: abortTurn 毫秒级释放挂起交互锁，且同会话可立即发起新一轮对话', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-df05-'));
  try {
    const events = [];
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'k',
        llmModel: 'mock-director-llm',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'auto' } }),
      onAgentEvent: (ev) => events.push(ev),
    });

    const turnPromise = orch.runAgentTurn({
      sessionId: 'turn_abort_1',
      chatSessionId: 'chat_abort_1',
      userMessage: '准备拍一条片',
      fetchImpl: async () => makeToolCallRes([{
        id: 'tc_abort',
        name: 'ask_user_choices',
        args: { title: '待中止问答', questions: [{ id: 'q1', question: '选风格', options: ['冷色', '暖色'] }] },
      }]),
    });

    const askEv = await waitForCondition(() => events.find((e) => e.type === 'agent-ask-choices' && e.chatId === 'chat_abort_1'));
    const t0 = Date.now();
    const aborted = orch.abortTurn('chat_abort_1');
    assert.equal(aborted, true);

    await assert.rejects(() => turnPromise, /已由用户中止/);
    const elapsedMs = Date.now() - t0;
    assert.ok(elapsedMs < 300, `中止应在毫秒级释放锁，实际耗时 ${elapsedMs}ms`);
    assert.equal(orch.getPendingInteraction('chat_abort_1'), null);
    assert.ok(events.some((e) => e.type === 'agent:interaction_cancelled' && e.interactionId === askEv.interactionId));

    // 立即可在同会话重新发起对话
    const nextRes = await orch.runAgentTurn({
      sessionId: 'turn_abort_2',
      chatSessionId: 'chat_abort_1',
      userMessage: '重新开始，给我一句简短问候',
      fetchImpl: async () => makeTextRes('已重新就绪，可以继续创作。'),
    });
    assert.equal(nextRes.modeUsed, 'live');
    assert.match(nextRes.reply, /重新就绪/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DF-06: 401/403/free-limit/配额耗尽/余额不足/网络断连立即快速止损不重试 10 轮，无可用 LLM 回落清晰离线基础模式', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-df06-'));
  try {
    const cases = [
      {
        label: 'HTTP 401 鉴权失败',
        expectedCode: 'AUTH_401',
        fetchImpl: async () => mockJsonResponse({ error: { message: 'Invalid API key sk-secretkey9988776655' } }, 401),
      },
      {
        label: 'HTTP 403 权限拒绝',
        expectedCode: 'AUTH_403',
        fetchImpl: async () => mockJsonResponse({ error: { message: 'Forbidden: access denied for model' } }, 403),
      },
      {
        label: 'free-limit 免费上限',
        expectedCode: 'FREE_LIMIT',
        fetchImpl: async () => mockJsonResponse({ error: { message: 'Free usage limit reached (provider.free-limit)' } }, 429),
      },
      {
        label: '配额耗尽',
        expectedCode: 'QUOTA_EXCEEDED',
        fetchImpl: async () => mockJsonResponse({ error: { message: '当前账户配额耗尽 insufficient_quota' } }, 429),
      },
      {
        label: '余额不足',
        expectedCode: 'INSUFFICIENT_BALANCE',
        fetchImpl: async () => mockJsonResponse({ error: { message: '账户余额不足，请充值 (insufficient_balance)' } }, 402),
      },
      {
        label: '网络断连',
        expectedCode: 'NETWORK_ERROR',
        fetchImpl: async () => {
          throw new TypeError('fetch failed: getaddrinfo ENOTFOUND api.example.invalid');
        },
      },
    ];

    for (const c of cases) {
      let callCount = 0;
      const events = [];
      const orch = createAgentOrchestrator({
        getProviderConfig: () => ({
          baseUrl: 'https://api.example.invalid/v1',
          apiKey: 'sk-secretkey9988776655',
          llmModel: 'mock-director-llm',
          apiProtocol: 'openai_chat',
        }),
        getOutputBaseDir: () => tmpDir,
        getUserWorkflowsDir: () => tmpDir,
        getExtensionsDir: () => tmpDir,
        getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all' } }),
        onAgentEvent: (ev) => events.push(ev),
      });

      const t0 = Date.now();
      let caught = null;
      try {
        await orch.runAgentTurn({
          sessionId: `turn_${c.expectedCode}`,
          chatSessionId: `chat_${c.expectedCode}`,
          userMessage: '开始创作',
          llmRetryOptions: { maxRetryRounds: 10, retryIntervalMs: 5000 },
          fetchImpl: async (...args) => {
            callCount += 1;
            return c.fetchImpl(...args);
          },
        });
      } catch (err) {
        caught = err;
      }
      const elapsed = Date.now() - t0;
      assert.ok(caught, `${c.label} 必须抛出错误`);
      assert.equal(callCount, 1, `${c.label} 必须仅请求 1 次立即止损，实际=${callCount}`);
      assert.ok(elapsed < 1500, `${c.label} 不应等待重试倒计时，实际耗时=${elapsed}ms`);
      assert.equal(events.some((e) => e.state === 'stalled_retrying'), false, `${c.label} 绝不进入 stalled_retrying`);
      assert.equal(caught.errorCode, c.expectedCode);
      assert.equal(caught.fastStopped, true);

      const errEvent = events.find((e) => e.type === 'agent:error');
      assert.ok(errEvent, `${c.label} 应推送 agent:error 结构化事件`);
      assert.equal(errEvent.errorCode, c.expectedCode);
      assert.ok(errEvent.errorTitle && errEvent.errorDetail);
      assert.ok(errEvent.suggestedActions.includes('switch_fallback_model'));
      assert.ok(errEvent.suggestedActions.includes('open_model_hub'));
      assert.doesNotMatch(JSON.stringify(errEvent), /sk-secretkey9988776655/, '结构化错误事件必须脱敏密钥');
    }

    // classifyAgentError 脱敏单测
    const redacted = classifyAgentError(new Error('HTTP 401 unauthorized Bearer sk-testsecret123456789'));
    assert.doesNotMatch(redacted.rawError, /sk-testsecret123456789/);

    // 无可用 LLM 时回落离线基础模式提示
    const offlineOrch = createAgentOrchestrator({
      getProviderConfig: () => ({ baseUrl: '', apiKey: '', llmModel: '' }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
    });
    const offlineRes = await offlineOrch.runAgentTurn({
      sessionId: 'turn_offline',
      chatSessionId: 'chat_offline',
      sop: { meta: { id: 's1', name: '测试流程' }, inputs: [], nodes: [], edges: [] },
      userMessage: '帮我拍一条品牌短片',
    });
    assert.equal(offlineRes.modeUsed, 'fallback');
    assert.equal(offlineRes.protocolLabel, '离线基础模式');
    assert.equal(offlineRes.fallbackNotice?.code, 'NO_LLM_CONFIGURED');
    assert.ok(offlineRes.fallbackNotice?.suggestedActions?.includes('open_model_hub'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DF-07: save_sop 将创作流程沉淀为含完整 inputs 表单项的 .sop.json，并验证 run.cjs / preload.cjs IPC 通道贯通', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-df07-'));
  const workflowsDir = path.join(tmpDir, 'workflows');
  fs.mkdirSync(workflowsDir, { recursive: true });
  try {
    const events = [];
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'k',
        llmModel: 'mock-director-llm',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => workflowsDir,
      getExtensionsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'auto' } }),
      onAgentEvent: (ev) => events.push(ev),
    });

    let step = 0;
    const res = await orch.runAgentTurn({
      sessionId: 'turn_save_sop',
      chatSessionId: 'chat_save_sop',
      userMessage: '把刚才流程存成团队 SOP 表单',
      fetchImpl: async () => {
        step += 1;
        if (step === 1) {
          return makeToolCallRes([{
            id: 'tc_save_sop',
            name: 'save_sop',
            args: {
              id: 'team-promo-form',
              name: '品牌快节奏宣传片团队表单 SOP',
              category: '商业营销',
              description: '一线运营填单即可一键出片的标准化团队流程',
              inputs: [
                { key: 'topic', label: '产品主题', type: 'text', required: true, defaultValue: '智能耳机' },
                { key: 'sellingPoints', label: '核心卖点清单', type: 'textarea', required: true, placeholder: '输入 3 条卖点' },
                { key: 'ratio', label: '成片画幅', type: 'select', required: true, defaultValue: '9:16 竖屏', options: ['9:16 竖屏', '16:9 横屏'] },
                { key: 'briefDoc', label: '参考简报文件', type: 'file', required: false },
                { key: 'assetDir', label: '实拍素材目录', type: 'folder', required: false },
              ],
              nodes: [
                { id: 'n1', title: '01 简报解析', kind: 'input', roleLabel: '运营', systemPrompt: '整理 {{inputs.topic}} 与 {{inputs.sellingPoints}}' },
                { id: 'n2', title: '02 分镜脚本', kind: 'llm', roleLabel: '编导', requiresReview: true, systemPrompt: '按 {{inputs.ratio}} 撰写分镜脚本' },
                { id: 'n3', title: '03 成片合成', kind: 'compose', roleLabel: '合成师', systemPrompt: '合成 1080P 成片' },
              ],
              edges: [
                { source: 'n1', target: 'n2', label: '简报交接' },
                { source: 'n2', target: 'n3', label: '定稿分镜' },
              ],
            },
          }]);
        }
        return makeTextRes('已将刚才的流程保存为团队 SOP 表单，可直接前往专家画布或打开表单使用。');
      },
    });

    assert.ok(res.sopEntry, 'runAgentTurn 应返回结构化 sopEntry');
    assert.equal(res.sopEntry.sopId, 'team-promo-form');
    assert.equal(res.sopEntry.sopName, '品牌快节奏宣传片团队表单 SOP');
    assert.equal(res.sopEntry.inputCount, 5);
    assert.equal(res.sopEntry.nodeCount, 3);
    assert.equal(fs.existsSync(res.sopEntry.filePath), true, '应在 userWorkflowsDir 落盘明文 .sop.json');

    const diskJson = fs.readFileSync(res.sopEntry.filePath, 'utf8');
    const parsed = sopSchema.parseSopJson(diskJson);
    assert.equal(parsed.ok, true, `落盘 SOP 必须通过 schema 校验: ${(parsed.errors || []).join(';')}`);
    assert.equal(parsed.sop.inputs.length, 5);
    assert.deepEqual(parsed.sop.inputs.map((i) => i.type), ['text', 'textarea', 'select', 'file', 'folder']);
    assert.ok(events.some((e) => e.type === 'agent:sop_entry' && e.sopEntry?.sopId === 'team-promo-form'));

    // 验证 electron/ipc/run.cjs 的 director:respondInteraction 与 workflow 恢复参数透传
    const handlers = new Map();
    let capturedStartOpts = null;
    const fakeIpcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
    registerRunIpc({
      app: { getPath: () => tmpDir },
      BrowserWindow: null,
      ipcMain: fakeIpcMain,
      dialog: {},
      session: null,
      path,
      fs,
      topoSortNodes: (nodes) => ({ ok: true, orderedNodes: nodes }),
      sliceSubgraphFrom: (nodes) => nodes,
      workflowRunner: {
        startWorkflowRun: (opts) => {
          capturedStartOpts = opts;
          return {
            projectOutDir: opts.existingProjectOutDir,
            promise: Promise.resolve(),
            cancel: () => {},
            resumeReview: () => true,
          };
        },
      },
      projectStore: {
        UNGROUPED_PROJECT_ID: 'proj_ungrouped',
        findProjectBySession: () => null,
        recordRun: () => {},
        listProjects: () => [],
      },
      activeRuns: new Map(),
      batchManager: { start: () => ({}), cancel: () => ({}), getStatus: () => ({}) },
      outputPaths: {
        resolveOutputDir: ({ baseDir, runId }) => path.join(baseDir, runId),
        loadStoragePrefs: () => ({}),
      },
      allowMediaRoot: () => {},
      allowMediaPathsFromObject: () => {},
      ALLOWED_ARTIFACT_SAVE_EXT: new Set(['.md', '.json']),
      collabClient: { getStatus: () => ({ connected: false }) },
      runHistoryStore: { initRun: () => {}, applyRunEvent: () => ({ status: 'running' }) },
      agentOrchestrator: orch,
      ensureProjectsBootstrapped: () => {},
      getMainWindow: () => null,
      getUserWorkflowsDir: () => workflowsDir,
      getOutputBaseDir: () => tmpDir,
      getDefaultOutputBaseDir: () => tmpDir,
      getProjectsDir: () => tmpDir,
      isPathInsideDir: () => true,
      resolvePathWithExistingAncestor: (p) => p,
      resolveRealDir: (p) => p,
      getFeishuConfig: () => ({}),
      getFfmpegInfo: () => ({ ok: false }),
      getRuntimeProvider: () => ({}),
      renderHtmlToPng: null,
      captureWebPage: null,
      captureAnimationFrames: null,
    });

    assert.equal(handlers.has('director:respondInteraction'), true, 'run.cjs 必须注册 director:respondInteraction 通道');
    const ipcResp = await handlers.get('director:respondInteraction')({}, { chatId: 'none_chat', interactionId: 'none' });
    assert.equal(ipcResp.ok, false);

    // 验证 run:start 透传 skipNodeIds / skipFailedNode / skipVideoFallback
    await handlers.get('run:start')({}, {
      sop: parsed.sop,
      inputs: { topic: '测试' },
      sessionId: 'chat_ipc_pass',
      skipNodeIds: ['n2'],
      skipFailedNode: true,
      skipVideoFallback: true,
    });
    assert.deepEqual(capturedStartOpts.skipNodeIds, ['n2']);
    assert.equal(capturedStartOpts.skipFailedNode, true);
    assert.equal(capturedStartOpts.skipVideoFallback, true);

    // 验证 preload.cjs 暴露 respondAgentInteraction
    const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron/preload.cjs'), 'utf8');
    assert.match(preloadSrc, /respondAgentInteraction:\s*\(payload\)\s*=>\s*ipcRenderer\.invoke\('director:respondInteraction'/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DF-08 切片卡 3：空白输入拦截不发请求、时长智能按分镜估算与手动指定对齐及 App/卡契约接线', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-df07-'));
  try {
    let fetchCount = 0;
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'https://api.example.invalid/v1',
        apiKey: 'sk-test123456',
        llmModel: 'mock-director-llm',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      onAgentEvent: () => {},
    });

    await assert.rejects(
      () => orch.runAgentTurn({
        sessionId: 'turn_empty',
        chatSessionId: 'chat_empty',
        userMessage: '   \n\t  ',
        attachments: [],
        fetchImpl: async () => {
          fetchCount += 1;
          return mockJsonResponse({});
        },
      }),
      /请输入你的指令/,
    );
    assert.equal(fetchCount, 0, '空白输入绝不能触发任何模型网络请求');

    const estPlan = normalizeProductionPlanCard({
      title: '公益节水短片',
      shots: [
        { title: '镜头 1', durationSec: 5 },
        { title: '镜头 2', durationSec: 7 },
        { title: '镜头 3', durationSec: 6 },
      ],
    });
    assert.equal(estPlan.durationSec, 18);
    assert.equal(estPlan.shotsEstimatedDurationSec, 18);
    assert.equal(estPlan.durationSource, 'auto_estimated');

    const manualPlan = normalizeProductionPlanCard({
      title: '公益节水短片',
      durationSec: 30,
      shots: [
        { title: '镜头 1', durationSec: 5 },
        { title: '镜头 2', durationSec: 7 },
        { title: '镜头 3', durationSec: 6 },
      ],
    });
    assert.equal(manualPlan.durationSec, 30);
    assert.equal(manualPlan.shotsEstimatedDurationSec, 18);
    assert.equal(manualPlan.durationSource, 'manual');

    const cardSrc = fs.readFileSync(path.join(ROOT, 'src/components/DirectorGuidedCards.jsx'), 'utf8');
    assert.match(cardSrc, /按分镜智能估算/);
    assert.match(cardSrc, /已手动指定总时长/);
    assert.match(cardSrc, /快捷指定时长/);

    const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8');
    assert.match(appSrc, /onRespondInteraction=\{handleRespondInteraction\}/);
    assert.match(appSrc, /onOpenSopInExpertCanvas=\{handleOpenSopFromCardInExpert\}/);
    assert.match(appSrc, /onOpenSopForm=\{handleOpenSopFromCardInForm\}/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DF-09 切片卡 3：互动卡挂起切换多会话严格隔离、各自自由文本接管恢复与计划卡打回修改再批准', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-df08-'));
  try {
    const events = [];
    const stepByTag = new Map();
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'https://api.example.invalid/v1',
        apiKey: 'sk-test123456',
        llmModel: 'mock-director-llm',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all' } }),
      onAgentEvent: (ev) => events.push(ev),
    });

    const multiFetch = async (_url, init) => {
      const bodyStr = String(init?.body || '');
      if (bodyStr.includes('会话A项目')) {
        const idx = (stepByTag.get('A') || 0) + 1;
        stepByTag.set('A', idx);
        if (idx === 1) {
          return makeToolCallRes([{
            id: 'tc_a1',
            name: 'ask_user_choices',
            args: {
              title: '偏好确认',
              questions: [{ id: 'q_ratio', question: '会话A想要哪种画幅？', options: ['16:9 横屏', '9:16 竖屏'] }],
            },
          }]);
        }
        return makeTextRes('会话A已收到接管指令并完成收口');
      }
      const idxB = (stepByTag.get('B') || 0) + 1;
      stepByTag.set('B', idxB);
      if (idxB === 1) {
        return makeToolCallRes([{
          id: 'tc_b1',
          name: 'present_production_plan',
          args: {
            title: '会话B专属短片',
            durationSec: 20,
            shots: [{ title: '开篇', durationSec: 20 }],
          },
        }]);
      }
      if (idxB === 2) {
        return makeToolCallRes([{
          id: 'tc_b2',
          name: 'present_production_plan',
          args: {
            title: '会话B修订短片',
            durationSec: 15,
            shots: [{ title: '紧凑开篇', durationSec: 15 }],
          },
        }]);
      }
      return makeTextRes('会话B计划已批准并收口');
    };

    const pA = orch.runAgentTurn({
      sessionId: 'turn_A_8',
      chatSessionId: 'chat_A_8',
      userMessage: '拍一个会话A项目短片',
      fetchImpl: multiFetch,
    });

    const askEvA = await waitForCondition(
      () => events.find((e) => e.chatId === 'chat_A_8' && e.type === 'agent-ask-choices'),
    );
    assert.ok(askEvA, '会话 A 应挂起 Ask 选择卡');

    const pB = orch.runAgentTurn({
      sessionId: 'turn_B_8',
      chatSessionId: 'chat_B_8',
      userMessage: '拍一个会话B项目短片',
      fetchImpl: multiFetch,
    });

    const planEvB1 = await waitForCondition(
      () => events.find((e) => e.chatId === 'chat_B_8' && e.type === 'agent-plan-card'),
    );
    assert.ok(planEvB1, '会话 B 在同一时刻也可独立挂起制作计划卡');
    assert.notEqual(askEvA.interactionId, planEvB1.interactionId);

    // 对会话 A 进行自由文本接管唤醒，绝不影响会话 B 挂起状态
    const takeoverA = await orch.runAgentTurn({
      sessionId: 'turn_A_takeover',
      chatSessionId: 'chat_A_8',
      userMessage: '用 16:9 横屏并且快节奏',
      fetchImpl: multiFetch,
    });
    assert.equal(takeoverA.takenOverInteraction, true);
    assert.equal(takeoverA.interactionId, askEvA.interactionId);

    const resA = await pA;
    assert.match(resA.reply, /会话A已收到接管指令并完成收口/);
    assert.equal(orch.getPendingInteraction('chat_A_8'), null);
    assert.equal(orch.getPendingInteraction('chat_B_8')?.interactionId, planEvB1.interactionId);

    // 先在会话 B 用自由文本提出修改意见打回，应重新挂起修订版计划卡
    const reviseB = await orch.runAgentTurn({
      sessionId: 'turn_B_revise',
      chatSessionId: 'chat_B_8',
      userMessage: '改成 15 秒紧凑节奏',
      fetchImpl: multiFetch,
    });
    assert.equal(reviseB.takenOverInteraction, true);

    const planEvB2 = await waitForCondition(
      () => events.find(
        (e) => e.chatId === 'chat_B_8' && e.type === 'agent-plan-card' && e.interactionId !== planEvB1.interactionId,
      ),
    );
    assert.equal(planEvB2.card.durationSec, 15);
    assert.equal(planEvB2.card.durationSource, 'manual');

    // 最后批准会话 B 修订后计划并收口
    const resolvedB = orch.respondInteraction({
      chatId: 'chat_B_8',
      interactionId: planEvB2.interactionId,
      payload: { approved: true },
    });
    assert.equal(resolvedB.ok, true);

    const resB = await pB;
    assert.match(resB.reply, /会话B计划已批准并收口/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
