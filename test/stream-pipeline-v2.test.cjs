'use strict';
/**
 * 流式传输管线 v2 后端单元测试：
 * 覆盖：
 * 1. stream-tag-splitter O(1) 状态机：跨 chunk <think> 拆分、全角/半角旧协议标签、普通 <| / JSON / 比较符零误伤、flush 零丢尾；
 * 2. llm-client consumeStreamingBody：O(N) 性能、tool_delta 实时进度、SSE 错误透传、usage 统一取 max、4 条 fallback 分支补齐 text delta、stream_options 兼容剥离、中止保留 AbortError；
 * 3. ipc-stream-coalescer：首包 0ms 直推、16ms 窗口合并、边界事件先 flush 再透传、dispose 安全清理；
 * 4. agent-orchestrator：主备脑切换与重试发射 agent:stream_reset、多步不盲塞 \n\n、seq/turnId/segmentId 单调一致、tool_delta 透传；
 * 5. design-studio-service：告别 400字/300ms 攒大包，首包直推 + 低延迟增量（htmlDelta / deltaChunk）；
 * 6. Abort 竞态与误判修复：fetchWithTransientRetry 可中断退避、ACP 中止立即摘池、CLI 中止立即解绑监听器防残留 delta、wrapFastStopFetch 不误标 ECONNRESET/ETIMEDOUT/fetch failed。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStreamTagSplitter } = require('../shared/stream-tag-splitter.cjs');
const { createIpcStreamCoalescer } = require('../electron/services/ipc-stream-coalescer.cjs');
const llmClient = require('../electron/services/llm-client.cjs');
const acpClient = require('../electron/services/acp-client.cjs');
const cliBridge = require('../electron/services/cli-bridge.cjs');
const nodeExecutors = require('../electron/services/node-executors.cjs');
const { createAgentOrchestrator } = require('../electron/services/agent-orchestrator.cjs');
const { createDesignStudioService } = require('../electron/services/design-studio-service.cjs');

function makeSseResponse(chunks, headers = {}) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const ch of chunks) {
        controller.enqueue(encoder.encode(ch));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream', ...headers },
  });
}

function collectSplitOutput(text, splitPoints, opts = {}) {
  const splitter = createStreamTagSplitter(opts);
  let visible = '';
  let thinking = '';
  const emit = (ev) => {
    if (ev.type === 'text') visible += ev.delta;
    else if (ev.type === 'thinking') thinking += ev.delta;
  };
  let prev = 0;
  for (const pt of splitPoints) {
    splitter.push(text.slice(prev, pt), emit);
    prev = pt;
  }
  splitter.push(text.slice(prev), emit);
  splitter.flush(emit);
  return { visible, thinking };
}

test('V2-01: stream-tag-splitter 任意单切点跨 chunk <think> 分流零泄漏零丢字', () => {
  const full = '前言<think>先规划 A 和 B，检查 a < b。</think>正式回复！';
  for (let i = 1; i < full.length; i++) {
    const { visible, thinking } = collectSplitOutput(full, [i]);
    assert.equal(visible, '前言正式回复！', `visible mismatch at split=${i}`);
    assert.equal(thinking, '先规划 A 和 B，检查 a < b。', `thinking mismatch at split=${i}`);
  }
  // 极端逐字符切分（覆盖 <thi + nk>、</th + ink>）
  const pts = Array.from({ length: full.length - 1 }, (_, idx) => idx + 1);
  const charByChar = collectSplitOutput(full, pts);
  assert.equal(charByChar.visible, '前言正式回复！');
  assert.equal(charByChar.thinking, '先规划 A 和 B，检查 a < b。');
});

test('V2-02: 默认模式绝不吞普通 <|、Markdown JSON 代码块、{"action":...} 与 < 比较符', () => {
  const tricky = [
    '比较运算符：if (a < b && c < d) return 1;',
    '特殊符号：<|user|> 与 <｜普通分隔｜> 原样保留。',
    '示例对象：{"action":"render","tool":"demo","thoughtSummary":"ok","finalReply":"hi"}',
    '```json\n{"tool":"canvas_add_node","action":"insert"}\n```',
    'HTML 片段：<div><file>hello</file></div>',
    '末尾孤立字符 <',
  ].join('\n');

  const splitter = createStreamTagSplitter({ suppressLegacyProtocolTags: false });
  let out = '';
  const emit = (ev) => {
    if (ev.type === 'text') out += ev.delta;
  };
  for (let i = 0; i < tricky.length; i += 3) {
    splitter.push(tricky.slice(i, i + 3), emit);
  }
  splitter.flush(emit);
  assert.equal(out, tricky);

  // sanitizeAgentStreamChunk 兼容导出也绝不吞 JSON 示例与普通 <｜
  const jsonExample = '请参考：\n```json\n{"action":"play","tool":"video"}\n```\n继续说明。';
  assert.equal(llmClient.sanitizeAgentStreamChunk(jsonExample), jsonExample);
});

test('V2-03: legacy 模式精确抑制跨 chunk <|dsml|invoke> 而不吞后续正文', () => {
  const full = '开头。<｜DSML｜invoke name="x">{"secret":"hidden"}</｜DSML｜invoke>结尾。';
  for (let i = 1; i < full.length; i++) {
    const { visible } = collectSplitOutput(full, [i], { suppressLegacyProtocolTags: true });
    assert.equal(visible, '开头。结尾。', `split=${i}`);
  }
  // 恰好停在 <|dsml| 再跟普通正文与 invoke 的边界
  const splitter = createStreamTagSplitter({ suppressLegacyProtocolTags: true });
  let out = '';
  const emit = (ev) => { if (ev.type === 'text') out += ev.delta; };
  splitter.push('前<｜DSML｜', emit);
  assert.equal(out, '前');
  splitter.push('invoke name="t">secret</｜DSML｜invoke>后', emit);
  splitter.flush(emit);
  assert.equal(out, '前后');

  // 非协议前缀 <tool_call_helper 不应被吞
  const safeWord = '参考 <tool_call_helper> 函数说明';
  const r2 = collectSplitOutput(safeWord, [8, 15], { suppressLegacyProtocolTags: true });
  assert.equal(r2.visible, safeWord);
});

test('V2-04: stream-tag-splitter 大文本线性耗时无 O(N^2) 退化', () => {
  const unit = '这是一段含有 a < b 和 {"action":"keep"} 的正常流式正文。\n';
  const splitter = createStreamTagSplitter({ suppressLegacyProtocolTags: false });
  let len = 0;
  const emit = (ev) => { if (ev.type === 'text') len += ev.delta.length; };
  const t0 = performance.now();
  const iterations = 1500;
  for (let i = 0; i < iterations; i++) {
    splitter.push(unit, emit);
  }
  splitter.flush(emit);
  const elapsedMs = performance.now() - t0;
  assert.equal(len, unit.length * iterations);
  assert.ok(elapsedMs < 500, `1500 chunks 耗时过高: ${elapsedMs.toFixed(1)}ms`);
});

test('V2-05: consumeStreamingBody 实时发射 tool_delta、跨 chunk <think> 分流、usage 取 max、尾部必 flush', async () => {
  const chunks = [
    'data: {"model":"gpt-test","choices":[{"delta":{"content":"先看"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"<thi"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"nk>分析参数</th"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"ink>再调用工具。"}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"tc_1","function":{"name":"render_poster_png","arguments":"{\\"title\\":"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"海报\\"}"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"尾巴<"}}]}\n\n',
    'data: {"usage":{"prompt_tokens":100,"completion_tokens":50}}\n\n',
    'data: {"usage":{"prompt_tokens":100,"completion_tokens":80}}\n\n',
    'data: [DONE]\n\n',
  ];
  const events = [];
  const res = await llmClient.consumeStreamingBody(
    'openai_chat',
    makeSseResponse(chunks),
    (ev) => events.push(ev),
    { sanitizeAgentStream: true, suppressLegacyProtocolTags: false },
  );

  assert.equal(res.content, '先看再调用工具。尾巴<');
  assert.equal(res.reasoning, '分析参数');
  assert.deepEqual(res.usage, { inputTokens: 100, outputTokens: 80 });
  assert.equal(res.toolCalls.length, 1);
  assert.equal(res.toolCalls[0].name, 'render_poster_png');
  assert.deepEqual(res.toolCalls[0].args, { title: '海报' });

  const textJoined = events.filter((e) => e.type === 'text').map((e) => e.delta).join('');
  assert.equal(textJoined, '先看再调用工具。尾巴<', '流结束必须 flush 尾部孤立 <');
  const thinkJoined = events.filter((e) => e.type === 'thinking').map((e) => e.delta).join('');
  assert.equal(thinkJoined, '分析参数');

  const toolDeltas = events.filter((e) => e.type === 'tool_delta');
  assert.equal(toolDeltas.length, 2);
  assert.equal(toolDeltas[0].toolCallId, 'tc_1');
  assert.equal(toolDeltas[0].toolName, 'render_poster_png');
  assert.ok(toolDeltas[0].argsBytes > 0);
  assert.ok(toolDeltas[1].argsBytes > toolDeltas[0].argsBytes);

  // parseSseResponseText 与 consumeStreamingBody usage 口径保持一致（均取 max）
  const parsed = llmClient.parseSseResponseText('openai_chat', chunks.join(''));
  assert.deepEqual(parsed.usage, { inputTokens: 100, outputTokens: 80 });
});

test('V2-06: consumeStreamingBody 遇到 SSE 内嵌 error 帧显式抛出而非静默吞掉', async () => {
  const errSse = makeSseResponse([
    'data: {"choices":[{"delta":{"content":"部分"}}]}\n\n',
    'data: {"error":{"message":"上游配额异常"}}\n\n',
  ]);
  await assert.rejects(
    () => llmClient.consumeStreamingBody('openai_chat', errSse, () => {}),
    /上游配额异常/,
  );
});

test('V2-07: 非真流式 fallback 分支全部发射 text delta + stream_options 被拒自动剥离', async () => {
  // 分支 1：无 getReader 的 Response 对象
  const noReaderRes = {
    body: null,
    text: async () => 'data: {"choices":[{"delta":{"content":"无reader正文"}}]}\n\ndata: [DONE]\n\n',
  };
  const ev1 = [];
  const r1 = await llmClient.consumeStreamingBody('openai_chat', noReaderRes, (e) => ev1.push(e));
  assert.equal(r1.content, '无reader正文');
  assert.equal(ev1.filter((e) => e.type === 'text').map((e) => e.delta).join(''), '无reader正文');

  // 分支 2：请求 stream:true 但服务端直接返回 JSON
  const ev2 = [];
  await llmClient.callChatCompletion({
    baseUrl: 'https://mock.local/v1',
    apiKey: 'k',
    model: 'test-model',
    apiProtocol: 'openai_chat',
    preferStream: true,
    onStreamDelta: (e) => ev2.push(e),
    fetchImpl: async () => new Response(JSON.stringify({
      model: 'test-model',
      choices: [{ message: { role: 'assistant', reasoning_content: '思考A', content: 'JSON回退正文' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  });
  assert.equal(ev2.filter((e) => e.type === 'thinking').map((e) => e.delta).join(''), '思考A');
  assert.equal(ev2.filter((e) => e.type === 'text').map((e) => e.delta).join(''), 'JSON回退正文');

  // 分支 3：非 SSE content-type 但正文为 data: 文本
  const ev3 = [];
  await llmClient.callChatCompletion({
    baseUrl: 'https://mock.local/v1',
    apiKey: 'k',
    model: 'test-model',
    apiProtocol: 'openai_chat',
    preferStream: false,
    onStreamDelta: (e) => ev3.push(e),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body || '{}');
      if (body.stream) return new Response('no', { status: 400 });
      return new Response(
        'data: {"choices":[{"delta":{"reasoning_content":"思B","content":"伪SSE正文"}}]}\n\ndata: [DONE]\n\n',
        { status: 200, headers: { 'Content-Type': 'text/plain' } },
      );
    },
  });
  assert.equal(ev3.filter((e) => e.type === 'text').map((e) => e.delta).join(''), '伪SSE正文');

  // 分支 4：标准非流式 JSON（不开启 preferStream 且不触发 stream_options 报错）
  const sentBodies = [];
  const ev4 = [];
  await llmClient.callChatCompletion({
    baseUrl: 'https://mock.local/v1',
    apiKey: 'k',
    model: 'test-model',
    apiProtocol: 'openai_chat',
    preferStream: true,
    onStreamDelta: (e) => ev4.push(e),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body || '{}');
      sentBodies.push(body);
      if (body.stream_options) {
        return new Response(JSON.stringify({ error: { message: 'unknown field: stream_options' } }), { status: 400 });
      }
      if (body.stream) {
        return new Response(JSON.stringify({ error: { message: 'stream unsupported' } }), { status: 400 });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: '非流式JSON正文' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  assert.equal(Boolean(sentBodies[0].stream_options), true, '首个 OpenAI Chat 流式请求应携带 stream_options');
  assert.equal(Boolean(sentBodies[1].stream_options), false, '被 400 拒绝后应静默剥离 stream_options 重试');
  assert.equal(ev4.filter((e) => e.type === 'text').map((e) => e.delta).join(''), '非流式JSON正文');
});

test('V2-08: ipc-stream-coalescer 首包 0ms 直推、16ms 合批、边界事件先 flush 再透传', async () => {
  const sent = [];
  const coalescer = createIpcStreamCoalescer((ev) => sent.push(ev), { intervalMs: 16 });

  coalescer.push({ sessionId: 's1', turnId: 't1', segmentId: 'seg_1', seq: 1, type: 'agent:text_delta', delta: '首' });
  assert.equal(sent.length, 1, '首包必须 0ms 直推');
  assert.equal(sent[0].delta, '首');

  coalescer.push({ sessionId: 's1', turnId: 't1', segmentId: 'seg_1', seq: 2, type: 'agent:text_delta', delta: '你' });
  coalescer.push({ sessionId: 's1', turnId: 't1', segmentId: 'seg_1', seq: 3, type: 'agent:text_delta', delta: '好' });
  coalescer.push({ sessionId: 's1', turnId: 't1', segmentId: 'seg_1', seq: 4, type: 'agent:text_delta', delta: '世界' });
  assert.equal(sent.length, 1, '16ms 窗口内后续 delta 应合批缓冲');

  // 边界事件必须先 flush 合批内容再透传自身
  coalescer.push({ sessionId: 's1', turnId: 't1', segmentId: 'seg_1', seq: 5, type: 'agent:tool_delta', toolCallId: 'c1', argsBytes: 12 });
  assert.equal(sent.length, 3);
  assert.equal(sent[1].type, 'agent:text_delta');
  assert.equal(sent[1].delta, '你好世界');
  assert.equal(sent[1].seq, 4);
  assert.equal(sent[2].type, 'agent:tool_delta');

  // 验证定时自动 flush + reset 后首包再次直推
  coalescer.push({ sessionId: 's1', turnId: 't1', segmentId: 'seg_2', seq: 6, type: 'agent:stream_reset', reason: 'failover' });
  coalescer.push({ sessionId: 's1', turnId: 't1', segmentId: 'seg_2', seq: 7, type: 'agent:text_delta', delta: '重' });
  assert.equal(sent[sent.length - 1].delta, '重', 'stream_reset 后首包应再次 0ms 直推');

  coalescer.push({ sessionId: 's1', turnId: 't1', segmentId: 'seg_2', seq: 8, type: 'agent:text_delta', delta: '启' });
  coalescer.push({ sessionId: 's1', turnId: 't1', segmentId: 'seg_2', seq: 9, type: 'agent:text_delta', delta: '完成' });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(sent[sent.length - 1].delta, '启完成');
  coalescer.dispose();
});

test('V2-09: agent-orchestrator 主备脑切换发 agent:stream_reset、多步不盲塞空行、seq 单调递增、透传 tool_delta', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-v2-orch-'));
  try {
    const events = [];
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        providerId: 'primary_p',
        baseUrl: 'https://primary.local/v1',
        apiKey: 'k1',
        llmModel: 'primary-model',
        apiProtocol: 'openai_chat',
        fallbackLlm: {
          providerId: 'fallback_p',
          baseUrl: 'https://fallback.local/v1',
          apiKey: 'k2',
          modelId: 'fallback-model',
          apiProtocol: 'openai_chat',
        },
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all' } }),
      onAgentEvent: (ev) => events.push(ev),
    });

    let fbRound = 0;
    const turnRes = await orch.runAgentTurn({
      sessionId: 'sess_v2_1',
      chatSessionId: 'chat_v2_1',
      userMessage: '先检查工作区再给出结论',
      llmRetryOptions: { maxRetryRounds: 0, retryIntervalMs: 10 },
      fetchImpl: async (url) => {
        if (String(url).includes('primary.local')) {
          return makeSseResponse([
            'data: {"choices":[{"delta":{"content":"主脑半截脏字"}}]}\n\n',
            'data: {"error":{"message":"主脑 500 故障"}}\n\n',
          ]);
        }
        fbRound += 1;
        if (fbRound === 1) {
          return makeSseResponse([
            'data: {"choices":[{"delta":{"content":"备脑第一步"}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"t1","function":{"name":"inspect_workspace","arguments":"{}"}}]}}]}\n\n',
            'data: [DONE]\n\n',
          ]);
        }
        return makeSseResponse([
          'data: {"choices":[{"delta":{"content":"备脑第二步结论"}}]}\n\n',
          'data: [DONE]\n\n',
        ]);
      },
    });

    // 验证 seq 严格从 1 递增且所有事件带 turnId / segmentId
    for (let i = 0; i < events.length; i++) {
      assert.equal(events[i].seq, i + 1, `event[${i}] seq 必须严格递增`);
      assert.ok(events[i].turnId, `event[${i}] 必须携带 turnId`);
      assert.ok(events[i].segmentId, `event[${i}] 必须携带 segmentId`);
    }

    // 验证主备脑切换前发射了 agent:stream_reset 且切到了新 segmentId
    const resetEv = events.find((e) => e.type === 'agent:stream_reset' && e.reason === 'failover');
    assert.ok(resetEv, '主脑半途失败切备脑必须发射 agent:stream_reset');
    assert.equal(resetEv.previousSegmentId, 'seg_1');
    assert.equal(resetEv.segmentId, 'seg_2');

    // 验证透传了 agent:tool_delta
    const toolDeltaEv = events.find((e) => e.type === 'agent:tool_delta');
    assert.ok(toolDeltaEv, '流式工具参数必须透传 agent:tool_delta');
    assert.equal(toolDeltaEv.toolName, 'inspect_workspace');

    // 验证多步循环不再无条件盲塞 '\n\n' 独立空行 delta
    const blankNewlineDeltas = events.filter((e) => e.type === 'agent:text_delta' && e.delta === '\n\n');
    assert.equal(blankNewlineDeltas.length, 0, '严禁在 step > 0 时盲塞 \\n\\n');

    // 验证终态 timeline 已回滚主脑半截脏字
    const allTimelineText = turnRes.timeline.filter((x) => x.kind === 'text').map((x) => x.text).join('|');
    assert.doesNotMatch(allTimelineText, /主脑半截脏字/);
    assert.match(allTimelineText, /备脑第一步/);
    assert.match(allTimelineText, /备脑第二步结论/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('V2-10: design-studio-service 低延迟增量推流（不再 400字/300ms 攒大包）', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-v2-ds-'));
  try {
    const streamed = [];
    const ds = createDesignStudioService({
      baseDir: tmpDir,
      getLlmConfig: () => ({
        providerId: 'mock',
        baseUrl: 'https://mock.local/v1',
        apiKey: 'k',
        model: 'mock-ds',
        protocol: 'openai_chat',
      }),
      llmClient: {
        callChatCompletion: async ({ onStreamDelta }) => {
          const parts = [
            '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/><title>测试页</title><style>body{font-family:sans-serif;padding:24px;}h1{margin:0 0 12px;}</style></head><body>',
            '<main><h1>标题A</h1><p>这是一段用于验证低延迟增量推流的长正文示例内容，确保通过 finalizeLlmHtml 最小长度校验。</p>',
            '<section><p>段落B：持续流式渲染应该丝滑自然，不再等待 400 字或 300ms 才蹦出一大块。</p></section>',
            '</main></body></html>',
          ];
          for (const p of parts) {
            onStreamDelta({ type: 'text', delta: p });
            await new Promise((r) => setTimeout(r, 50));
          }
          return { content: parts.join(''), modelUsed: 'mock-ds' };
        },
      },
      onStreamEvent: (ev) => streamed.push(ev),
    });

    const res = await ds.createArtifact({ title: '测试页', brief: '极简落地页', templateId: 'landing' });
    assert.equal(res.ok, true);
    const frames = streamed.filter((e) => e.stage === 'streaming');
    assert.ok(frames.length >= 3, `应及时逐帧推送，实际帧数=${frames.length}`);
    assert.ok(frames[0].htmlDelta.startsWith('<!DOCTYPE html>'));
    assert.equal(
      frames.map((f) => f.deltaChunk).join(''),
      '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/><title>测试页</title><style>body{font-family:sans-serif;padding:24px;}h1{margin:0 0 12px;}</style></head><body><main><h1>标题A</h1><p>这是一段用于验证低延迟增量推流的长正文示例内容，确保通过 finalizeLlmHtml 最小长度校验。</p><section><p>段落B：持续流式渲染应该丝滑自然，不再等待 400 字或 300ms 才蹦出一大块。</p></section></main></body></html>',
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('V2-11: Abort 全链路秒断：退避 sleep 立即中断、ACP 立即摘池、CLI 解绑监听、wrapFastStopFetch 不误杀瞬态抖动', async () => {
  // 1) fetchWithTransientRetry 退避 sleep 绑定 abortSignal，立即中止且保留 AbortError
  const ctrl1 = new AbortController();
  const t0 = Date.now();
  const retryPromise = llmClient.fetchWithTransientRetry(
    async () => {
      setTimeout(() => ctrl1.abort(), 30);
      return new Response('rate limit', { status: 429 });
    },
    'https://mock.local/v1/chat/completions',
    { method: 'POST' },
    { abortSignal: ctrl1.signal, maxRetries: 2 },
  );
  await assert.rejects(() => retryPromise, (err) => err?.name === 'AbortError' && err?.aborted === true);
  assert.ok(Date.now() - t0 < 500, '退避 sleep 必须在毫秒级被 abort 中断而非白等 1.2s+');

  // 2) callChatCompletion 外层 catch 保留 AbortError 与 err.aborted = true
  const ctrl2 = new AbortController();
  const callPromise = llmClient.callChatCompletion({
    baseUrl: 'https://mock.local/v1',
    apiKey: 'k',
    model: 'm1',
    apiProtocol: 'openai_chat',
    abortSignal: ctrl2.signal,
    fetchImpl: async () => {
      ctrl2.abort();
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    },
  });
  await assert.rejects(() => callPromise, (err) => err?.name === 'AbortError' && err?.aborted === true);

  // 3) wrapFastStopFetch 不把 ECONNRESET / ETIMEDOUT / fetch failed 误标为 isHardAbort
  for (const [msg, code] of [
    ['socket hang up', 'ECONNRESET'],
    ['connect ETIMEDOUT', 'ETIMEDOUT'],
    ['fetch failed', ''],
  ]) {
    const wrapped = nodeExecutors.wrapFastStopFetch(async () => {
      const e = new Error(msg);
      if (code) e.code = code;
      throw e;
    });
    await assert.rejects(() => wrapped('https://x.local'), (err) => !err.isHardAbort);
  }
  // ENOTFOUND 硬故障仍保持 isHardAbort = true
  const wrappedHard = nodeExecutors.wrapFastStopFetch(async () => {
    const e = new Error('fetch failed: getaddrinfo ENOTFOUND nope.invalid');
    e.code = 'ENOTFOUND';
    throw e;
  });
  await assert.rejects(() => wrappedHard('https://nope.invalid'), (err) => err.isHardAbort === true);

  // 4) CLI bridge 中止时立即解绑 stdout/stderr 监听器防残留 delta
  const mockChild = new EventEmitter();
  mockChild.stdout = new EventEmitter();
  mockChild.stderr = new EventEmitter();
  mockChild.stdin = { on() {}, write() {}, end() {} };
  mockChild.kill = () => {};
  const cliDeltas = [];
  const cliCtrl = new AbortController();
  const cliPromise = cliBridge.runCliChatCompletion({
    cliId: 'claude',
    model: 'claude-sonnet-4-5',
    userPrompt: 'hi',
    abortSignal: cliCtrl.signal,
    spawnImpl: () => mockChild,
    resolveBinaryImpl: () => process.execPath,
    onStreamDelta: (ev) => cliDeltas.push(ev),
  });
  mockChild.stdout.emit('data', Buffer.from('前半段'));
  cliCtrl.abort();
  await assert.rejects(() => cliPromise, (err) => err?.name === 'AbortError' && err?.aborted === true);
  assert.equal(mockChild.stdout.listenerCount('data'), 0, '中止后必须立即解绑 stdout listener');
  assert.equal(mockChild.stderr.listenerCount('data'), 0, '中止后必须立即解绑 stderr listener');
  mockChild.stdout.emit('data', Buffer.from('残留脏字'));
  assert.equal(cliDeltas.map((d) => d.delta).join(''), '前半段', '中止后不得再推残留 delta');

  // 5) ACP 中止瞬间立即从 connectionPool 摘除，消除 150~300ms 连接池竞态
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-v2-acp-'));
  try {
    const mockAgentJs = path.join(tmpDir, 'mock-acp-hang.cjs');
    fs.writeFileSync(mockAgentJs, [
      "const readline = require('readline');",
      'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
      'function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }',
      "rl.on('line', (line) => {",
      '  if (!line.trim()) return;',
      '  const msg = JSON.parse(line);',
      "  if (msg.method === 'initialize') {",
      '    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "mock-hang", version: "1.0.0" }, agentCapabilities: { mcpCapabilities: { http: false } } } });',
      "  } else if (msg.method === 'session/new') {",
      '    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess_hang_1", configOptions: [] } });',
      "  } else if (msg.method === 'session/prompt') {",
      '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess_hang_1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "开始..." } } } });',
      '  }',
      '});',
    ].join('\n'), 'utf8');

    const acpCtrl = new AbortController();
    const acpPromise = acpClient.runAcpPrompt({
      binaryPath: process.execPath,
      args: [mockAgentJs],
      cwd: os.tmpdir(),
      userPrompt: 'hang',
      abortSignal: acpCtrl.signal,
      usePool: true,
      onStreamDelta: (ev) => {
        if (ev.type === 'text') {
          acpCtrl.abort();
          // 在 abort 触发的同一微任务/同步 tick 立即检查连接池，必须已被摘除！
          assert.equal(acpClient.getPoolStats().size, 0, 'Abort 瞬间必须立即从 connectionPool 摘除待死连接');
        }
      },
    });
    await assert.rejects(() => acpPromise, (err) => err?.name === 'AbortError' && err?.aborted === true);
    assert.equal(acpClient.getPoolStats().size, 0);
  } finally {
    acpClient.closeAllConnections();
    await new Promise((r) => setTimeout(r, 250));
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {}
  }
});
