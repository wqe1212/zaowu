const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

const projectStore = require('../electron/services/project-store.cjs');
const sessionStore = require('../electron/services/session-store.cjs');
const infiniteBoardRepo = require('../electron/services/infinite-board-repo.cjs');
const infiniteRunner = require('../electron/services/infinite-runner.cjs');
const sopRepo = require('../electron/services/sop-repo.cjs');
const sopMarketplace = require('../electron/services/sop-marketplace.cjs');
const configStore = require('../electron/services/config-store.cjs');
const workflowRunner = require('../electron/services/workflow-runner.cjs');
const { patchSopIncrementally } = require('../shared/sop-patch.cjs');
const { COMMAND_REGISTRY, getCommandDescriptor } = require('../shared/command-registry.cjs');
const { createCommandBus } = require('../electron/services/command-bus.cjs');
const { createRunHistoryStore } = require('../electron/services/run-history-store.cjs');
const { createM2CommandHandlers } = require('../electron/services/command-handlers.cjs');
const {
  classifyToolRisk,
  getAgentToolsCatalog,
  createAgentOrchestrator,
} = require('../electron/services/agent-orchestrator.cjs');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTestSandbox() {
  const root = makeTmpDir('zaowu-m2-test-');
  const projectsDir = path.join(root, 'projects');
  const sessionsDir = path.join(root, 'sessions');
  const boardsDir = path.join(root, 'infinite-boards');
  const workflowsDir = path.join(root, 'workflows');
  const outputsDir = path.join(root, 'outputs');
  const extensionsDir = path.join(root, 'extensions');
  const runsDir = path.join(root, 'runs');
  const configPath = path.join(root, 'zaowu-config.json');

  for (const d of [projectsDir, sessionsDir, boardsDir, workflowsDir, outputsDir, extensionsDir, runsDir]) {
    fs.mkdirSync(d, { recursive: true });
  }

  const runHistoryStore = createRunHistoryStore({ runsDir });
  const events = [];

  const cryptoCodec = { isAvailable: () => false, encrypt: (s) => s, decrypt: (s) => s };
  const handlers = createM2CommandHandlers({
    getProjectsDir: () => projectsDir,
    getSessionsDir: () => sessionsDir,
    getInfiniteBoardsDir: () => boardsDir,
    getUserWorkflowsDir: () => workflowsDir,
    getConfigPath: () => configPath,
    cryptoCodec,
    configStore,
    getRuntimeProvider: () => ({ baseUrl: '', llmModel: '', imageModel: '' }),
    getFfmpegInfo: () => ({ ok: false }),
    renderHtmlToPng: null,
    getPublicAppState: () => ({ projects: projectStore.listProjects(projectsDir) }),
    projectStore,
    sessionStore,
    infiniteBoardRepo,
    infiniteRunner,
    sopRepo,
    sopMarketplace,
    runHistoryStore,
    workflowRunner,
  });

  const commandBus = createCommandBus({
    handlers,
    onCommandExecuted: (env) => events.push(env),
  });

  return {
    root,
    projectsDir,
    sessionsDir,
    boardsDir,
    workflowsDir,
    outputsDir,
    extensionsDir,
    runsDir,
    runHistoryStore,
    commandBus,
    events,
  };
}

describe('M2-P01: 统一命令注册表与 Command Bus', () => {
  it('核心业务命令均在 COMMAND_REGISTRY 有定义且可执行并触发同步广播', async () => {
    const sb = makeTestSandbox();
    const expectedIds = [
      'view.switch',
      'project.list',
      'project.create',
      'session.loadPage',
      'session.compressMemory',
      'workflow.patchNodes',
      'infinite.listBoards',
      'infinite.addNode',
      'infinite.generateNode',
      'run.getStatus',
      'run.getOutputs',
    ];
    for (const id of expectedIds) {
      assert.ok(getCommandDescriptor(id), `缺少命令注册: ${id}`);
    }
    assert.ok(COMMAND_REGISTRY.length >= 25, '命令目录条数应覆盖全部核心动作');

    const env = await sb.commandBus.dispatch('project.create', {
      name: '春运暖心公益片',
      rules: '镜头色调偏暖冬自然光，禁止出现悬浮字幕特效',
    }, { source: 'agent' });

    assert.equal(env.ok, true);
    assert.equal(env.source, 'agent');
    assert.equal(env.data.name, '春运暖心公益片');
    assert.equal(sb.events.length, 1);
    assert.equal(sb.events[0].commandId, 'project.create');
  });
});

describe('M2-P05 & E-04: 项目持久化与存量数据零风险迁移', () => {
  it('存量 sessions 与 infinite-boards 保持原位不变，并自动归入默认「未分组项目」', () => {
    const sb = makeTestSandbox();

    // 写入旧版风格、未分片、未归属项目的 session 与 board 文件
    const legacySessPath = path.join(sb.sessionsDir, 'sess_legacy_01.json');
    fs.writeFileSync(legacySessPath, JSON.stringify({
      id: 'sess_legacy_01',
      title: '旧版未分组对话',
      messages: [
        { role: 'user', text: '旧消息1' },
        { role: 'assistant', text: '旧回复1' },
      ],
    }, null, 2), 'utf8');

    const legacyBoardPath = path.join(sb.boardsDir, 'board_legacy_01.board.json');
    fs.writeFileSync(legacyBoardPath, JSON.stringify({
      id: 'board_legacy_01',
      title: '旧版分镜画板',
      nodes: [],
      edges: [],
    }, null, 2), 'utf8');

    const res = projectStore.ensureMigrated({
      projectsDir: sb.projectsDir,
      sessionsDir: sb.sessionsDir,
      boardsDir: sb.boardsDir,
    });

    assert.equal(res.ungroupedProject.id, projectStore.UNGROUPED_PROJECT_ID);
    assert.equal(res.ungroupedProject.name, '未分组项目');
    assert.ok(res.migratedSessions.includes('sess_legacy_01'));
    assert.ok(res.migratedBoards.includes('board_legacy_01'));
    // 原始文件必须依然完好在原路径
    assert.equal(fs.existsSync(legacySessPath), true);
    assert.equal(fs.existsSync(legacyBoardPath), true);

    // 幂等二次运行不应重复迁移
    const res2 = projectStore.ensureMigrated({
      projectsDir: sb.projectsDir,
      sessionsDir: sb.sessionsDir,
      boardsDir: sb.boardsDir,
    });
    assert.equal(res2.migratedSessions.length, 0);
    assert.equal(res2.migratedBoards.length, 0);

    // 支持新建项目、挂载转移会话、删除项目回迁「未分组项目」
    const p2 = projectStore.createProject(sb.projectsDir, { name: '助老宣传片二期', rules: '全片使用温和女声旁白' });
    projectStore.attachSession(sb.projectsDir, p2.id, 'sess_legacy_01');
    const p2Reload = projectStore.getProject(sb.projectsDir, p2.id);
    assert.ok(p2Reload.sessionIds.includes('sess_legacy_01'));
    assert.ok(!projectStore.getProject(sb.projectsDir, projectStore.UNGROUPED_PROJECT_ID).sessionIds.includes('sess_legacy_01'));

    projectStore.deleteProject(sb.projectsDir, p2.id);
    const ungroupedAfterDelete = projectStore.getProject(sb.projectsDir, projectStore.UNGROUPED_PROJECT_ID);
    assert.ok(ungroupedAfterDelete.sessionIds.includes('sess_legacy_01'), '删除项目后原会话应安全回流未分组项目');
  });
});

describe('M2-P06 & E-05: 50 条分片存储、上拉分页与 24 条记忆压缩', () => {
  it('135 条长对话完整分片落盘（50/片），不截断索引；支持上拉分页与不删盘记忆压缩', async () => {
    const sb = makeTestSandbox();

    // 验证创建 75 个会话不被过去 .slice(0, 60) 截断
    for (let i = 0; i < 75; i++) {
      sessionStore.createNewSession(sb.sessionsDir, { title: `批量会话-${i + 1}` });
    }
    const allList = sessionStore.listSessions(sb.sessionsDir);
    assert.equal(allList.length, 75, '会话索引不得截断在 60 条');

    // 验证单会话写入 135 条消息 -> 产生 3 个分片 (50 + 50 + 35)
    const messages135 = Array.from({ length: 135 }, (_, idx) => ({
      role: idx % 2 === 0 ? 'user' : 'assistant',
      text: `第 ${idx + 1} 条创作对话记录`,
      createdAt: new Date(1700000000000 + idx * 1000).toISOString(),
    }));

    const saved = sessionStore.saveSession(sb.sessionsDir, {
      id: 'sess_long_135',
      title: '百轮长剧情研讨',
      messages: messages135,
    });
    assert.equal(saved.totalMessages, 135);
    assert.equal(saved.shardCount, 3);
    assert.equal(saved.memoryCompressionRecommended, true);

    const shardDir = path.join(sb.sessionsDir, 'sess_long_135.shards');
    const shardFiles = fs.readdirSync(shardDir).sort();
    assert.deepEqual(shardFiles, ['shard-0001.json', 'shard-0002.json', 'shard-0003.json']);

    // 验证首次取最新一页（默认 50 条 -> 85..134）及向上懒加载上一页（35..84）
    const pLatest = sessionStore.loadSessionPage(sb.sessionsDir, 'sess_long_135', { limit: 50 });
    assert.equal(pLatest.totalMessages, 135);
    assert.equal(pLatest.startIndex, 85);
    assert.equal(pLatest.endIndex, 135);
    assert.equal(pLatest.hasMoreOlder, true);
    assert.equal(pLatest.messages[0].text, '第 86 条创作对话记录');
    assert.equal(pLatest.messages[49].text, '第 135 条创作对话记录');

    const pOlder = sessionStore.loadSessionPage(sb.sessionsDir, 'sess_long_135', { beforeIndex: pLatest.startIndex, limit: 50 });
    assert.equal(pOlder.startIndex, 35);
    assert.equal(pOlder.endIndex, 85);
    assert.equal(pOlder.hasMoreOlder, true);
    assert.equal(pOlder.messages[0].text, '第 36 条创作对话记录');

    // 验证默认 24 条上下文切片与执行记忆压缩后磁盘分片 135 条仍完整存在
    const ctxBefore = sessionStore.buildModelHistoryContext({ messages: messages135 });
    assert.equal(ctxBefore.recentMessages.length, 24);
    assert.equal(ctxBefore.recentMessages[0].text, '第 112 条创作对话记录');
    assert.equal(ctxBefore.uncompressedOlderCount, 135 - 24);
    assert.equal(ctxBefore.memoryCompressionRecommended, true);

    const compRes = await sessionStore.compressSessionMemory(sb.sessionsDir, 'sess_long_135', {
      keepRecent: 24,
      summarizer: async ({ olderMessages }) => `已压缩前 ${olderMessages.length} 条记录：确定男主角为返乡公交司机，全片三幕结构。`,
    });
    assert.equal(compRes.ok, true);
    assert.equal(compRes.skipped, false);
    assert.equal(compRes.summaryUpToCount, 111);

    const reloaded = sessionStore.loadSession(sb.sessionsDir, 'sess_long_135');
    assert.equal(reloaded.messages.length, 135, '压缩记忆后磁盘分片必须保留全部 135 条消息');
    assert.equal(reloaded.memoryCompressionRecommended, false, '刚压缩完毕应不再提示重复压缩');
    assert.match(reloaded.summaryMemo, /公交司机/);
  });
});

describe('M2-P03 & X-24: SOP 增量局部修改不丢未改动与锁定节点', () => {
  it('在现有 SOP 中间插入节点并修改标题后，其余节点坐标、Prompt、锁定态与已有连线 100% 保留', () => {
    const baseSop = {
      schemaVersion: '1.0',
      meta: { id: 'sop_demo', name: '公益短片原型流' },
      nodes: [
        { id: 'n_in', title: '需求录入', kind: 'input', position: { x: 100, y: 200 }, systemPrompt: 'P1' },
        { id: 'n_script', title: '导演剧本', kind: 'llm', slot: 'llm', position: { x: 420, y: 200 }, systemPrompt: '保留此精密Prompt', locked: true },
        { id: 'n_render', title: '成片合成', kind: 'compose', position: { x: 740, y: 200 }, systemPrompt: 'P3' },
      ],
      edges: [
        { id: 'e1', source: 'n_in', target: 'n_script', edgeType: 'flow' },
        { id: 'e2', source: 'n_script', target: 'n_render', edgeType: 'flow' },
      ],
    };

    // 先验证锁定节点未经 force 不得擅改
    const blocked = patchSopIncrementally(baseSop, [
      { op: 'update_node', nodeId: 'n_script', patch: { title: '试图覆盖锁定节点' } },
    ]);
    assert.equal(blocked.ok, false);
    assert.match(blocked.errors[0], /已锁定/);

    // 正常在 n_script 与 n_render 之间插一个人工审校卡点
    const patched = patchSopIncrementally(baseSop, [
      {
        op: 'add_node',
        afterNodeId: 'n_script',
        beforeNodeId: 'n_render',
        node: { id: 'n_review', title: '编导审脚本', kind: 'review', requiresReview: true },
      },
      { op: 'update_node', nodeId: 'n_render', patch: { title: '终版 1080P 压制' } },
    ]);

    assert.equal(patched.ok, true);
    assert.equal(patched.sop.nodes.length, 4);

    const nScript = patched.sop.nodes.find((n) => n.id === 'n_script');
    assert.deepEqual(nScript.position, { x: 420, y: 200 });
    assert.equal(nScript.systemPrompt, '保留此精密Prompt');
    assert.equal(nScript.locked, true);

    const nRender = patched.sop.nodes.find((n) => n.id === 'n_render');
    assert.equal(nRender.title, '终版 1080P 压制');
    assert.deepEqual(nRender.position, { x: 740, y: 200 });

    assert.ok(patched.sop.edges.some((e) => e.source === 'n_script' && e.target === 'n_review'));
    assert.ok(patched.sop.edges.some((e) => e.source === 'n_review' && e.target === 'n_render'));
  });
});

describe('M2-P02 & P-04 & E-03: Agent 通过统一总线操作无限画布、查运行产物与风险目录', () => {
  it('Agent 工具覆盖 7 项无限画布动作、2 项运行产出读取与 1 项增量 SOP 修改，并发出事件同步', async () => {
    const sb = makeTestSandbox();
    const project = projectStore.createProject(sb.projectsDir, {
      name: '深夜食堂短片',
      rules: '对话必须强调冷暖光反差，禁止使用炫酷赛博字体',
    });

    // 造一条已运行产出 2 步的工作流快照（P-04）
    sb.runHistoryStore.initRun({
      runId: 'run_check_01',
      projectId: project.id,
      sop: { meta: { id: 'sop_1', name: '标准片' }, nodes: [{ id: 's1', title: '拆戏' }, { id: 's2', title: '审校' }] },
      totalSteps: 2,
    });
    sb.runHistoryStore.applyRunEvent('run_check_01', { type: 'node:done', nodeId: 's1', nodeTitle: '拆戏', output: { scriptText: '第一场：夜班公交归来……' } });
    sb.runHistoryStore.applyRunEvent('run_check_01', { type: 'node:waiting_review', nodeId: 's2', nodeTitle: '审校', output: { draft: '等待编导拍板' } });

    // 校验工具清单目录与风险分级（E-03）
    const catalog = getAgentToolsCatalog('auto', { outputBaseDir: sb.outputsDir, providerConfig: {} });
    const m2Tools = catalog.filter((t) => t.isM2New);
    assert.equal(m2Tools.length, 10, '应正好注册 10 个 M2 新增 Agent 工具');
    assert.equal(classifyToolRisk('infinite_delete_node').level, 'elevated');
    assert.equal(classifyToolRisk('infinite_generate_node', { mode: 'image' }, { providerConfig: { imageModel: 'flux-pro' } }).level, 'elevated');
    assert.equal(classifyToolRisk('infinite_generate_node', { mode: 'image' }, { providerConfig: {} }).level, 'safe');
    assert.equal(classifyToolRisk('patch_workflow_nodes', { operations: [{ op: 'add_node' }] }).level, 'safe');

    // 用本地可控 mock fetch 驱动 Agent 依次调通增量改 SOP + 无限画布 CRUD/生成/读取 + 运行态查询
    const capturedPrompts = [];
    let llmCallIdx = 0;
    const mockFetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      capturedPrompts.push(body);
      llmCallIdx++;

      const makeOpenAiResp = (messageObj) => new Response(JSON.stringify({
        choices: [{ message: messageObj }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });

      if (llmCallIdx === 1) {
        return makeOpenAiResp({
          content: '',
          tool_calls: [
            { id: 'c1', type: 'function', function: { name: 'infinite_list_boards_and_nodes', arguments: '{}' } },
            { id: 'c2', type: 'function', function: { name: 'infinite_add_node', arguments: JSON.stringify({ boardId: 'default-board', node: { id: 'inf_note_agent', type: 'infNote', data: { content: '温暖橙色台灯逆光' } } }) } },
            { id: 'c3', type: 'function', function: { name: 'infinite_update_node', arguments: JSON.stringify({ boardId: 'default-board', nodeId: 'inf_gen_1', patch: { prompt: '清晨窗边温暖老人手部特写' } }) } },
            { id: 'c4', type: 'function', function: { name: 'infinite_connect_nodes', arguments: JSON.stringify({ boardId: 'default-board', sourceNodeId: 'inf_note_agent', targetNodeId: 'inf_gen_1', label: '灯光参考' }) } },
            { id: 'c5', type: 'function', function: { name: 'infinite_generate_node', arguments: JSON.stringify({ boardId: 'default-board', nodeId: 'inf_gen_1', mode: 'image' }) } },
            { id: 'c6', type: 'function', function: { name: 'infinite_read_node_result', arguments: JSON.stringify({ boardId: 'default-board', nodeId: 'inf_gen_1' }) } },
            { id: 'c7', type: 'function', function: { name: 'get_workflow_run_status', arguments: JSON.stringify({ runId: 'run_check_01' }) } },
            { id: 'c8', type: 'function', function: { name: 'read_workflow_run_outputs', arguments: JSON.stringify({ runId: 'run_check_01', nodeId: 's1' }) } },
            { id: 'c9', type: 'function', function: { name: 'patch_workflow_nodes', arguments: JSON.stringify({ operations: [{ op: 'add_node', afterNodeId: 'n1', node: { id: 'n_agent_ins', title: 'Agent局部插入卡点', kind: 'review' } }] }) } },
          ],
        });
      }
      return makeOpenAiResp({
        content: '已完成全部画布操作、生成画稿并检查运行产出。',
      });
    };

    const orchestrator = createAgentOrchestrator({
      getProviderConfig: () => ({ baseUrl: 'https://mock-relay.local/v1', apiKey: 'sk-test', llmModel: 'mock-gpt', apiProtocol: 'openai_chat' }),
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'auto' } }),
      getOutputBaseDir: () => sb.outputsDir,
      getUserWorkflowsDir: () => sb.workflowsDir,
      getExtensionsDir: () => sb.extensionsDir,
      getCommandBus: () => sb.commandBus,
      getProjectStore: () => projectStore,
      getProjectsDir: () => sb.projectsDir,
    });

    // 传入 30 条对话历史，验证仅截出最近 24 条 + 注入项目专属 rules + summaryMemo
    const hist30 = Array.from({ length: 30 }, (_, idx) => ({
      role: idx % 2 === 0 ? 'user' : 'assistant',
      text: `MSG_${idx + 1}`,
    }));

    const turnRes = await orchestrator.runAgentTurn({
      sessionId: 'turn_m2_check',
      projectId: project.id,
      sop: {
        meta: { id: 'sop_base', name: '基础流' },
        nodes: [{ id: 'n1', title: '起点', kind: 'input', position: { x: 50, y: 100 } }],
        edges: [],
      },
      userMessage: '帮我在无限画布加灵感卡片并出图、在 SOP 加审校卡点并检查 run_check_01 产出',
      history: hist30,
      summaryMemo: '早期约定：全片时长 30 秒，片尾需出现公益二维码。',
      summaryUpToCount: 6,
      fetchImpl: mockFetch,
    });

    assert.equal(turnRes.modeUsed, 'live');
    assert.equal(turnRes.toolSteps.length, 9);
    assert.ok(turnRes.toolSteps.every((s) => s.status === 'done'), `工具应全部成功完成: ${JSON.stringify(turnRes.toolSteps)}`);
    assert.ok(turnRes.patchedSop, '应返回局部增量修正后的 patchedSop');
    assert.equal(turnRes.patchedSop.nodes.length, 2);
    assert.deepEqual(turnRes.patchedSop.nodes[0].position, { x: 50, y: 100 });
    assert.equal(turnRes.memoryStats.totalMessages, 30);
    assert.equal(turnRes.memoryStats.recentWindowLimit, 24);
    assert.equal(turnRes.memoryStats.memoryCompressionRecommended, false, '6 条旧记忆已全部涵盖在 summaryUpToCount=6 内');

    // 验证发给模型的消息确实只带最近 24 条历史（MSG_7 .. MSG_30）而非全部 30 条也非旧版的 10 条
    const firstReqMsgs = capturedPrompts[0].messages;
    const systemMsgContent = firstReqMsgs.find((m) => m.role === 'system')?.content || '';
    assert.match(systemMsgContent, /禁止使用炫酷赛博字体/, '应自动注入项目专属规则 rules');
    assert.match(systemMsgContent, /片尾需出现公益二维码/, '应注入压缩后的历史摘要记忆');
    const serialized = JSON.stringify(firstReqMsgs);
    assert.equal(serialized.includes('MSG_6'), false, '超出最近 24 条的早期历史不应裸传给 LLM');
    assert.equal(serialized.includes('MSG_7'), true, '第 7 条恰好处于最近 24 条窗口起点');
    assert.equal(serialized.includes('MSG_30'), true);

    // 验证无限画布真实生成出本地 PNG 并写入 board 文件
    const boardCheck = infiniteBoardRepo.loadBoard(sb.boardsDir, 'default-board');
    const genNode = boardCheck.nodes.find((n) => n.id === 'inf_gen_1');
    assert.ok(genNode.data.variants.length >= 1, '无限画布生图节点应落盘真实方案列表');
    assert.equal(fs.existsSync(genNode.data.variants[0].path), true, '生成的 PNG 文件必须真实存在');

    // 校验 elevated 风险拦截：infinite_delete_node 在 auto 模式下应触发 permission_request
    let permCaptured = null;
    const permOrchestrator = createAgentOrchestrator({
      getProviderConfig: () => ({ baseUrl: 'https://mock-relay.local/v1', apiKey: 'sk-test', llmModel: 'mock-gpt', apiProtocol: 'openai_chat' }),
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'auto' } }),
      getOutputBaseDir: () => sb.outputsDir,
      getUserWorkflowsDir: () => sb.workflowsDir,
      getExtensionsDir: () => sb.extensionsDir,
      getCommandBus: () => sb.commandBus,
      onAgentEvent: (ev) => {
        if (ev.type === 'agent:permission_request') {
          permCaptured = ev;
          permOrchestrator.resolvePermission(ev.requestId, 'allow_once');
        }
      },
    });
    let step2 = 0;
    const delTurn = await permOrchestrator.runAgentTurn({
      sessionId: 'turn_del_check',
      userMessage: '删掉刚才新建的便签节点',
      fetchImpl: async () => {
        step2++;
        if (step2 === 1) {
          return new Response(JSON.stringify({
            choices: [{
              message: {
                content: '',
                tool_calls: [{ id: 'del1', type: 'function', function: { name: 'infinite_delete_node', arguments: JSON.stringify({ boardId: 'default-board', nodeId: 'inf_note_agent' }) } }],
              },
            }],
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: '已确认并删除节点。' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });
    assert.ok(permCaptured, '删除画布节点应触发风险授权确认弹窗');
    assert.equal(permCaptured.risk.level, 'elevated');
    assert.equal(delTurn.toolSteps[0].status, 'done');
  });
});
