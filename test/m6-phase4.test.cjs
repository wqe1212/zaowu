'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const schema = require('../shared/sop-schema.cjs');
const templateEngine = require('../shared/template-engine.cjs');
const uiPresets = require('../shared/ui-presets.cjs');
const workflowRunner = require('../electron/services/workflow-runner.cjs');
const sessionStore = require('../electron/services/session-store.cjs');
const modelHub = require('../electron/services/model-hub.cjs');
const contextIngest = require('../electron/services/context-ingest.cjs');
const { createAgentOrchestrator } = require('../electron/services/agent-orchestrator.cjs');

test('M6.1 协议乱码防火墙：精准解析 DeepSeek DSML 调用并 100% 剥离非人类标记', () => {
  const dirty = [
    '我已经梳理完工作流结构。\n\n',
    '```json\n{"thoughtSummary":"先检查工作区","tool":"inspect_workspace","args":{}}\n```\n',
    '<｜DSML｜calls><｜DSML｜invoke name="design_or_patch_sop">',
    '<｜DSML｜parameter name="description" string="true">制作短剧双审闭环工作流</｜DSML｜parameter>',
    '</｜DSML｜invoke></｜DSML｜calls>',
    '<tool_result>{"ok":true}</tool_result>',
  ].join('\n');

  const parsed = workflowRunner.parseDsmlToolCalls(dirty);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].name, 'design_or_patch_sop');
  assert.equal(parsed[0].args.description, '制作短剧双审闭环工作流');

  const cleaned = workflowRunner.stripProtocolMarkers(dirty);
  assert.match(cleaned, /我已经梳理完工作流结构/);
  assert.doesNotMatch(cleaned, /DSML|tool_result|thoughtSummary|design_or_patch_sop/);

  const vis1 = workflowRunner.sanitizeAgentStreamChunk('先查看情况 <｜DSML');
  assert.equal(vis1, '先查看情况 ');
  const vis2 = workflowRunner.sanitizeAgentStreamChunk('先查看情况 <｜DSML｜calls><｜DSML｜invoke name="inspect_workspace"></｜DSML｜invoke></｜DSML｜calls> 即将完成');
  assert.equal(vis2, '先查看情况  即将完成');
});

test('M6.1 原生 tools 多轮调度与任务清单下发 + Router-Worker 隔离摘要', async () => {
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-m6-agent-'));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-m6-doc-'));
  const bigDocPath = path.join(tmpDir, 'long-script.md');
  fs.writeFileSync(bigDocPath, '第一场：霓虹雨夜。\n' + '剧情设定与分场描述非常丰富，包含大量对白、服化道提示与运镜参数。'.repeat(160), 'utf8');

  const events = [];
  const sentModels = [];
  let turnCount = 0;

  const mockFetch = async (url, init) => {
    const body = JSON.parse(init.body || '{}');
    sentModels.push({ model: body.model, hasTools: Array.isArray(body.tools) && body.tools.length > 0 });

    // Worker 模型调用（用于长文档摘要）
    if (body.model === 'deepseek-v4.1-flash' && !Array.isArray(body.tools)) {
      return new Response(JSON.stringify({
        model: 'deepseek-v4.1-flash',
        choices: [{ message: { content: '精纯摘要：共一场雨夜戏，突出氛围。' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    turnCount++;
    if (turnCount === 1) {
      return new Response(JSON.stringify({
        model: 'deepseek-r1',
        choices: [{
          message: {
            reasoning_content: '需要先立项清单并读取长剧本文件',
            content: '',
            tool_calls: [
              {
                id: 'call_plan_1',
                type: 'function',
                function: {
                  name: 'publish_plan_steps',
                  arguments: JSON.stringify({
                    title: '长文档制片拆解计划',
                    steps: [
                      { title: '解析剧本长文档', status: 'running' },
                      { title: '生成中文确认汇报', status: 'pending' },
                    ],
                  }),
                },
              },
              {
                id: 'call_read_1',
                type: 'function',
                function: {
                  name: 'read_external_context',
                  arguments: JSON.stringify({ target: bigDocPath }),
                },
              },
            ],
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    return new Response(JSON.stringify({
      model: 'deepseek-r1',
      choices: [{
        message: {
          content: '我已完成对剧本长文档的隔离提纯和关键设定梳理，可以随时进入下一步分镜。',
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const orchestrator = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'https://mock.local/v1',
        apiKey: 'sk-test',
        llmModel: 'deepseek-r1',
        workerLlmModel: 'deepseek-v4.1-flash',
        apiProtocol: 'openai_chat',
      }),
      getUiPrefs: () => ({
        agentPrefs: { permissionMode: 'auto', pulseEffect: false, useRouterWorker: true },
        userProfile: { name: '测试主创', role: '短剧制片', globalRules: '言简意赅' },
      }),
      getOutputBaseDir: () => tmpOut,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      onAgentEvent: (ev) => events.push(ev),
    });

    const result = await orchestrator.runAgentTurn({
      sessionId: 'sess_m6_test',
      sop: null,
      userMessage: '帮我规划并提纯一下这本剧本长稿',
      fetchImpl: mockFetch,
    });

    assert.equal(result.modeUsed, 'live');
    assert.match(result.reply, /隔离提纯|梳理/);
    assert.ok(result.planSteps && result.planSteps.steps.length === 2);
    assert.equal(result.toolSteps.length, 2);
    assert.ok(sentModels.some((m) => m.model === 'deepseek-r1' && m.hasTools));
    assert.ok(sentModels.some((m) => m.model === 'deepseek-v4.1-flash' && !m.hasTools), '应触发 Worker 轻模型提纯长文本');
    assert.ok(events.some((e) => e.type === 'agent:plan_update'));
    assert.ok(events.some((e) => e.type === 'agent:tool_done'));
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M6.2 全视图互通多会话存储与自动派生标题、增删查持久验证', () => {
  const sessDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-sess-'));
  try {
    const s1 = sessionStore.createNewSession(sessDir, { title: '新建创作对话' });
    const s2 = sessionStore.createNewSession(sessDir, { title: '新建创作对话' });
    assert.ok(s1.id && s2.id && s1.id !== s2.id);

    sessionStore.saveSession(sessDir, {
      ...s1,
      messages: [
        { role: 'user', text: '打造赛博雨夜科幻短剧分镜脚本及人物资产' },
        { role: 'assistant', text: '收到，已梳理人物资产。' },
      ],
    });

    const loaded = sessionStore.loadSession(sessDir, s1.id);
    assert.equal(loaded.messages.length, 2);
    assert.match(loaded.title, /打造赛博雨夜/);

    const list = sessionStore.listSessions(sessDir);
    assert.equal(list.length, 2);

    sessionStore.deleteSession(sessDir, s2.id);
    assert.equal(sessionStore.listSessions(sessDir).length, 1);
  } finally {
    fs.rmSync(sessDir, { recursive: true, force: true });
  }
});

test('M6.2/M6.1 轻量双层选型 recommendDualLlmSlots 与全模态目录树+图像读取', async () => {
  const rec = modelHub.recommendDualLlmSlots([
    { id: 'deepseek-v4.1-flash', kind: 'llm' },
    { id: 'claude-3-7-sonnet', kind: 'llm' },
    { id: 'flux-1.1-pro', kind: 'image' },
  ]);
  assert.equal(rec.llm, 'claude-3-7-sonnet');
  assert.equal(rec.workerLlm, 'deepseek-v4.1-flash');
  assert.equal(rec.image, 'flux-1.1-pro');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-modal-'));
  try {
    const subDir = path.join(tmpDir, 'shots');
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'README.md'), '# 拍摄大纲\n镜头1：俯拍开场。', 'utf8');
    // 写入合法最小 1x1 PNG 图片
    const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const imgPath = path.join(subDir, 'ref.png');
    fs.writeFileSync(imgPath, tinyPng);

    const folderRes = await contextIngest.ingestContextSource({ target: tmpDir, outDir: tmpDir });
    assert.equal(folderRes.kind, 'folder');
    assert.match(folderRes.text, /README\.md/);
    assert.match(folderRes.text, /shots\/ref\.png|ref\.png/);

    const imgRes = await contextIngest.ingestContextSource({ target: imgPath, outDir: tmpDir });
    assert.equal(imgRes.kind, 'image');
    assert.match(imgRes.imageDataUrl, /^data:image\/png;base64,/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M6.3 短剧工业化流水线模板合法性验证 & 积木与偏好清理校验', () => {
  const sopPath = path.resolve(__dirname, '../workflows/short-drama-industrial.sop.json');
  const sop = JSON.parse(fs.readFileSync(sopPath, 'utf8'));
  const chk = schema.validateSop(sop);
  assert.equal(chk.ok, true, `短剧 SOP 应合法：${(chk.errors || []).join(';')}`);
  const topo = templateEngine.topoSortNodes(sop.nodes, sop.edges);
  assert.equal(topo.ok, true, '含 reject 闭环打回线的短剧流水线不得报错');
  assert.ok(sop.edges.some((e) => e.edgeType === 'reject'));

  const prefs = uiPresets.normalizeUiPrefs({
    magicCube: {
      enabled: true,
      items: [
        { id: 'legacy_dup', atomId: 'node_palette', zone: 'left' },
        { id: 'canon_one', atomId: 'atom_context_drop', zone: 'left' },
        { id: 'banned_portal', atomId: 'atom_sop_portal', zone: 'top' },
      ],
    },
  });
  assert.equal(prefs.agentPrefs.pulseEffect, false, '底部对话框流光脉冲特效已彻底移除，默认必须为 false');
  assert.equal(prefs.agentPrefs.useRouterWorker, true);
  assert.equal(prefs.magicCube.items.length, 1, '旧别名重复项与冗余 SOP 门户应被清洗与去重');
  assert.equal(prefs.magicCube.items[0].atomId, 'atom_context_drop');
  assert.deepEqual(uiPresets.normalizeUiPrefs({}).magicCube.items, [], '默认不得预置占用栏位的冗余积木');
  assert.equal(uiPresets.MAGIC_CUBE_ATOMS.some((a) => /50人|公益/.test(a.name + a.desc)), false);

  // 确认 coerceBlueprintFromLlm 对缺省 options 的 select 字段能自动补齐或安全降级为 text
  const architectDirector = require('../electron/services/architect-director.cjs');
  const coerced = architectDirector.coerceBlueprintFromLlm({
    blueprint: {
      meta: { name: '表单加固验证' },
      inputs: [
        { key: 'duration', label: '成片时长（15 / 20 / 30 秒）', type: 'select', required: true },
        { key: 'emptySel', label: '无提示下拉', type: 'select', required: false },
      ],
      nodes: [{ id: 'n1', title: '01 出片', kind: 'llm' }],
      edges: [],
    },
  }, null, '验证');
  assert.equal(coerced.inputs[0].type, 'select');
  assert.deepEqual(coerced.inputs[0].options, ['15', '20', '30 秒']);
  assert.equal(coerced.inputs[1].type, 'text', '无法提取选项的空 select 应退化为 text 防止表单死锁');
});
