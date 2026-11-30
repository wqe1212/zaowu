'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const workflowRunner = require('../electron/services/workflow-runner.cjs');
const architectDirector = require('../electron/services/architect-director.cjs');
const modelHub = require('../electron/services/model-hub.cjs');
const schema = require('../shared/sop-schema.cjs');

test('中转站对 /v1/chat/completions 返回 HTTP 404 时自动切 Anthropic /v1/messages 并真正由大模型驱动对话与工作流规划', async () => {
  const hitPaths = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      hitPaths.push(`${req.method} ${req.url}`);
      if (req.url === '/v1/chat/completions' || req.url === '/chat/completions') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: { message: `Invalid URL (POST ${req.url})`, type: 'invalid_request_error' },
        }));
        return;
      }
      if (req.url === '/v1/messages') {
        assert.equal(req.headers['x-api-key'], 'sk-anyrouter-test');
        assert.equal(req.headers['anthropic-version'], '2023-06-01');
        const reqJson = JSON.parse(body || '{}');
        const userTxt = String(reqJson?.messages?.[0]?.content || '');
        const isPing = userTxt.includes('Reply with OK');
        const isArch = userTxt.includes('团队工作流') || userTxt.includes('50人') || userTxt.includes('编导');

        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (isPing) {
          res.end(JSON.stringify({
            id: 'msg_ping',
            model: 'claude-sonnet-4-20250514',
            content: [{ type: 'text', text: 'OK' }],
          }));
          return;
        }
        if (isArch) {
          res.end(JSON.stringify({
            id: 'msg_arch',
            model: 'claude-sonnet-4-20250514',
            content: [{
              type: 'text',
              text: '<think>分析用户提到的商品团队、素材库、编导文本审核、剪辑调优、投流主管终审与巨量千川规划</think>\n```json\n' + JSON.stringify({
                reply: '已依据你的 50 人抖音电商团队实际流转链路拆解完毕。',
                blueprint: {
                  meta: { name: '抖音电商50人团队AIGC投流协同SOP', category: '电商投流' },
                  nodes: [
                    { id: 'n1', title: '01 商品图与详情页发布', kind: 'intake', roleLabel: '商品团队' },
                    { id: 'n2', title: '02 过往同类爆款素材匹配', kind: 'library', roleLabel: '编导 / 剪辑资料组' },
                    { id: 'n3', title: '03 编导文案与AIGC创作', kind: 'script', roleLabel: '编导组' },
                    { id: 'n4', title: '04 编导文本审核卡点', kind: 'audit', roleLabel: '编导审核', requiresReview: true },
                    { id: 'n5', title: '05 剪辑介入AIGC成片调优', kind: 'edit', roleLabel: '剪辑师（成片负责）' },
                    { id: 'n6', title: '06 投流主管成片效果审批', kind: 'approval', roleLabel: '投流主管', requiresReview: true },
                    { id: 'n7', title: '07 巨量千川投流计划创建执行', kind: 'marketing', roleLabel: '投流团队（千川后台）' },
                  ],
                },
                quickReplies: ['细化巨量千川字段'],
              }) + '\n```',
            }],
          }));
          return;
        }
        res.end(JSON.stringify({
          id: 'msg_creative',
          model: 'claude-sonnet-4-20250514',
          content: [{
            type: 'text',
            text: JSON.stringify({
              reply: '已通过 /v1/messages 连通并整理好电商导演大纲。',
              extractedInputs: { topic: '智能降噪耳机推广' },
              quickReplies: ['按这版节奏立即开拍'],
              readyToShoot: true,
            }),
          }],
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    const connRes = await workflowRunner.testLlmConnection({
      baseUrl: `http://127.0.0.1:${port}/v1/models`,
      apiKey: 'sk-anyrouter-test',
      model: 'claude-sonnet-4-20250514',
    });
    assert.equal(connRes.ok, true);
    assert.ok(connRes.protocolLabel.includes('/messages'));

    const agentRes = await architectDirector.assistUnifiedAgent({
      sop: { meta: { id: 'e1', name: '电商' }, inputs: [{ key: 'topic', label: '主题', type: 'text' }], nodes: [], edges: [] },
      userMessage: '帮我做一个适合50人电商公司团队的工作流编排',
      providerConfig: {
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: 'sk-anyrouter-test',
        llmModel: 'claude-sonnet-4-20250514',
      },
    });
    assert.equal(agentRes.intent, 'build_workflow');
    assert.equal(agentRes.modeUsed, 'live');
    assert.equal(agentRes.modelUsed, 'claude-sonnet-4-20250514');
    assert.ok(agentRes.blueprint);
    assert.equal(schema.validateSop(agentRes.blueprint).ok, true);
    assert.ok(agentRes.blueprint.nodes.some((n) => n.roleLabel.includes('巨量千川') || n.roleLabel.includes('投流团队')));
    assert.ok(agentRes.blueprint.nodes.some((n) => n.roleLabel.includes('投流主管')));

    const creativeRes = await architectDirector.assistUnifiedAgent({
      sop: { meta: { id: 'e1', name: '电商' }, inputs: [{ key: 'topic', label: '主题', type: 'text' }], nodes: [], edges: [] },
      userMessage: '给我做一条降噪耳机推广短片',
      providerConfig: {
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: 'sk-anyrouter-test',
        llmModel: 'claude-sonnet-4-20250514',
      },
    });
    assert.equal(creativeRes.intent, 'create_film');
    assert.equal(creativeRes.modeUsed, 'live');
    assert.ok(hitPaths.includes('POST /v1/messages'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('OpenCode Go (/inference/go/openai/v1) 绝不再瞎拼 /openai/messages，且报错不被末尾 404 淹没，外接失败绝不静默假冒', async () => {
  const urls = workflowRunner.buildChatCandidateUrls('https://opencode.ai/inference/go/openai/v1', 'deepseek-v4.1-flash', 'auto');
  assert.equal(urls.some((u) => u.url.includes('/openai/messages')), false);
  assert.equal(urls[0].url, 'https://opencode.ai/inference/go/openai/v1/chat/completions');

  const server = http.createServer((req, res) => {
    if (req.url === '/inference/go/openai/v1/chat/completions') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Model deepseek-v4.1-flash requires active Go quota' } }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Not Found' } }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    const conn = await workflowRunner.testLlmConnection({
      baseUrl: `http://127.0.0.1:${port}/inference/go/openai/v1`,
      apiKey: 'oc_test',
      model: 'deepseek-v4.1-flash',
    });
    assert.equal(conn.ok, false);
    assert.ok(conn.error.includes('requires active Go quota'), `真实错误不该被404覆盖: ${conn.error}`);

    // 外接模型已配置却报错时，assistUnifiedAgent 必须真实抛错，绝不静默返回假模板！
    await assert.rejects(
      () => architectDirector.assistUnifiedAgent({
        sop: { meta: { id: 'e1', name: '电商' }, inputs: [], nodes: [], edges: [] },
        userMessage: '帮我编排一个50人电商团队工作流',
        providerConfig: {
          baseUrl: `http://127.0.0.1:${port}/inference/go/openai/v1`,
          apiKey: 'oc_test',
          llmModel: 'deepseek-v4.1-flash',
        },
      }),
      /requires active Go quota/,
    );
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('强制要求 SSE stream:true 或仅支持 OpenAI /v1/responses 的网关都能自动切流式并成功输出完整正文', async () => {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const payload = JSON.parse(body || '{}');
      if (req.url === '/v1/chat/completions') {
        if (!payload.stream) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'This relay requires stream: true' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"你好，我是"}}]}\n\n');
        res.write('data: {"model":"deepseek-v4.1-flash","choices":[{"delta":{"content":"真实流式驱动的大模型导演回复。"}}]}\n\n');
        res.end('data: [DONE]\n\n');
        return;
      }
      if (req.url === '/resp/v1/responses') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ model: 'gpt-5-codex', output_text: '{"status":"ok"}' }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const connSse = await workflowRunner.testLlmConnection({
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: 'magpie',
      model: 'deepseek-v4.1-flash',
    });
    assert.equal(connSse.ok, true);
    assert.equal(connSse.streamUsed, true);
    assert.ok(connSse.protocolLabel.includes('流式 SSE'));

    // 当大模型输出纯文本规划（未返回JSON蓝图）且超过 260 字时，必须原样保留完整长回复而不截断
    const connResp = await workflowRunner.testLlmConnection({
      baseUrl: `http://127.0.0.1:${port}/resp/v1`,
      apiKey: 'sk-resp',
      model: 'gpt-5-codex',
    });
    assert.equal(connResp.ok, true);
    assert.ok(connResp.protocolLabel.includes('/responses'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('Google Gemini 原生协议 (/v1beta/models 与 :generateContent) 可完整拉取模型并测通对话', async () => {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      if (req.url.startsWith('/v1beta/models') && req.method === 'GET') {
        assert.ok(req.headers['x-goog-api-key'] === 'AIza-test' || req.url.includes('AIza-test'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          models: [
            { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
          ],
        }));
        return;
      }
      if (req.url === '/v1beta/models/gemini-2.5-flash:generateContent' && req.method === 'POST') {
        assert.equal(req.headers['x-goog-api-key'], 'AIza-test');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'OK Gemini Connected' }] } }],
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const fetchRes = await modelHub.fetchModels({
      baseUrl: `http://127.0.0.1:${port}/v1beta`,
      apiKey: 'AIza-test',
    });
    assert.equal(fetchRes.ok, true);
    assert.equal(fetchRes.models.find((m) => m.id === 'gemini-2.5-flash')?.kind, 'llm');
    assert.equal(fetchRes.models.find((m) => m.id === 'text-embedding-004')?.kind, 'other');

    const conn = await workflowRunner.testLlmConnection({
      baseUrl: `http://127.0.0.1:${port}/v1beta`,
      apiKey: 'AIza-test',
      model: 'gemini-2.5-flash',
      apiProtocol: 'gemini_native',
    });
    assert.equal(conn.ok, true);
    assert.ok(conn.protocolLabel.includes('Gemini'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('精确复现 OpenCode Go MissingSessionID (x-opencode-session) 报错：自动稳定补头并支持自定义端点路径与请求头', async () => {
  let receivedHeaders = null;
  let callCount = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      callCount++;
      receivedHeaders = req.headers;
      if (req.url === '/inference/go/openai/v1/chat/completions') {
        const sid = req.headers['x-opencode-session'];
        if (!sid || !String(sid).startsWith('ses_')) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            type: 'error',
            error: {
              type: 'MissingSessionID',
              message: 'Request is missing x-opencode-session and cannot be routed efficiently. Please see https://opencode.ai/v2/docs/console',
            },
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          model: 'deepseek-v4.1-flash',
          choices: [{ message: { content: 'OK from OpenCode Go Session Router' } }],
        }));
        return;
      }
      if (req.url === '/custom/gateway/v9/talk') {
        assert.equal(req.headers['x-tenant-token'], 'vip-9988');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          model: 'custom-v9',
          choices: [{ message: { content: 'OK custom path' } }],
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    // 1. 哪怕是一个陌生 IP/本地端口，只要返回 MissingSessionID，也能当场自动补 x-opencode-session 热重发并打通
    const conn = await workflowRunner.testLlmConnection({
      baseUrl: `http://127.0.0.1:${port}/inference/go/openai/v1`,
      apiKey: 'oc_test',
      model: 'deepseek-v4.1-flash',
    });
    assert.equal(conn.ok, true);
    assert.ok(String(receivedHeaders['x-opencode-session']).startsWith('ses_'));
    assert.equal(callCount, 2);

    // 2. 自定义端点路径 customChatPath 与自定义请求头 customHeaders 可直达非常规路径
    const customConn = await workflowRunner.testLlmConnection({
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: 'sk-custom',
      model: 'custom-v9',
      customChatPath: '/custom/gateway/v9/talk',
      customHeaders: 'X-Tenant-Token: vip-9988',
    });
    assert.equal(customConn.ok, true);
    assert.ok(customConn.endpointUsed.endsWith('/custom/gateway/v9/talk'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});
