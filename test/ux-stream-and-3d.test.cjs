'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { pathToFileURL } = require('url');

const acpClient = require('../electron/services/acp-client.cjs');
const { createAgentOrchestrator } = require('../electron/services/agent-orchestrator.cjs');
const { createM2CommandHandlers } = require('../electron/services/command-handlers.cjs');
const { createCommandBus } = require('../electron/services/command-bus.cjs');
const { normalizeUiPrefs } = require('../shared/ui-presets.cjs');
const infiniteBoardRepo = require('../electron/services/infinite-board-repo.cjs');
const infiniteRunner = require('../electron/services/infinite-runner.cjs');
const configStore = require('../electron/services/config-store.cjs');
const projectStore = require('../electron/services/project-store.cjs');
const sessionStore = require('../electron/services/session-store.cjs');
const sopRepo = require('../electron/services/sop-repo.cjs');
const sopMarketplace = require('../electron/services/sop-marketplace.cjs');
const { createRunHistoryStore } = require('../electron/services/run-history-store.cjs');
const workflowRunner = require('../electron/services/workflow-runner.cjs');

const ROOT = path.resolve(__dirname, '..');

function extractJsFunction(filePath, fnName) {
  const src = fs.readFileSync(filePath, 'utf8');
  const start = src.indexOf(`function ${fnName}(`);
  assert.ok(start >= 0, `应在 ${path.basename(filePath)} 中找到 ${fnName}`);
  const braceStart = src.indexOf('{', start);
  let depth = 0;
  let end = -1;
  for (let i = braceStart; i < src.length; i++) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  assert.ok(end > start, `未能解析函数 ${fnName} 的边界`);
  const fnCode = src.slice(start, end);
  const ctx = {};
  vm.runInNewContext(`${fnCode}; this.__fn = ${fnName};`, ctx);
  return (...args) => {
    const res = ctx.__fn(...args);
    return res && typeof res === 'object' ? JSON.parse(JSON.stringify(res)) : res;
  };
}

test('UX-01: 句中 23234@ 与中文后 @ 智能唤起（支持全角＠，仅排除邮箱）', () => {
  const dpPath = path.join(ROOT, 'src/components/DirectorPanel.jsx');
  const detectAtTrigger = extractJsFunction(dpPath, 'detectAtTrigger');

  const numCase = detectAtTrigger('23234@', 6);
  assert.deepEqual(numCase, { start: 5, end: 6, query: '' });

  const cnCase = detectAtTrigger('帮我用@', 4);
  assert.deepEqual(cnCase, { start: 3, end: 4, query: '' });

  const cnQueryCase = detectAtTrigger('帮我用＠导演分镜', 8);
  assert.deepEqual(cnQueryCase, { start: 3, end: 8, query: '导演分镜' });

  const midCursorCase = detectAtTrigger('先看 23234@风格 再继续', 11);
  assert.deepEqual(midCursorCase, { start: 8, end: 11, query: '风格' });

  const emailCase = detectAtTrigger('联系邮箱 user@example.com 请查看', 19);
  assert.equal(emailCase, null, '明显英文邮箱应被排除');

  const dpSrc = fs.readFileSync(dpPath, 'utf8');
  assert.equal(dpSrc.includes('无限画布卡片'), true, '@ 菜单应提供无限画布卡片引用组');
});

test('UX-02: ACP 跨工具边界自动分段不粘连 + 交错时间线与模式标签净化', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-ux02-'));
  try {
    const mockAgentJs = path.join(tmpDir, 'mock-acp-seg.cjs');
    fs.writeFileSync(mockAgentJs, [
      "const readline = require('readline');",
      'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
      'function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }',
      "rl.on('line', (line) => {",
      '  if (!line.trim()) return;',
      '  const msg = JSON.parse(line);',
      "  if (msg.method === 'initialize') {",
      '    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "mock-acp", version: "1.0.0" }, agentCapabilities: { mcpCapabilities: { http: false } } } });',
      "  } else if (msg.method === 'session/new') {",
      '    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess_seg_1", configOptions: [] } });',
      "  } else if (msg.method === 'session/prompt') {",
      '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess_seg_1", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "先检查环境。" } } } });',
      '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess_seg_1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "第一段输出完成。" } } } });',
      '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess_seg_1", update: { sessionUpdate: "tool_call", toolCallId: "tc_1", title: "检查目录", status: "completed" } } });',
      '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "sess_seg_1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "第二段结论如下。" } } } });',
      '    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });',
      '  }',
      '});',
    ].join('\n'), 'utf8');

    const deltas = [];
    const acpRes = await acpClient.runAcpPrompt({
      binaryPath: process.execPath,
      args: [mockAgentJs],
      cwd: os.tmpdir(),
      userPrompt: '测试分段',
      onStreamDelta: (ev) => deltas.push(ev),
    });
    assert.equal(acpRes.cleanText, '第一段输出完成。\n\n第二段结论如下。');
    const textDeltas = deltas.filter((d) => d.type === 'text');
    assert.equal(textDeltas.length, 2);
    assert.equal(Boolean(textDeltas[0].newSegment), false);
    assert.equal(textDeltas[1].newSegment, true, '跨工具后首条正文增量必须标记 newSegment: true');

    // 验证 agentOrchestrator 维护有序 timeline 且彻底净化 protocolLabel
    let turnCall = 0;
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({ baseUrl: 'https://mock.local/v1', apiKey: 'k', llmModel: 'opencode/hy4-flash-free', apiProtocol: 'openai_chat' }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all' } }),
    });
    const turnRes = await orch.runAgentTurn({
      sessionId: 'sess_timeline_1',
      chatSessionId: 'chat_timeline_1',
      userMessage: '先检查工作区再总结',
      fetchImpl: async () => {
        turnCall += 1;
        if (turnCall === 1) {
          return new Response(JSON.stringify({
            choices: [{
              message: {
                role: 'assistant',
                content: '已收到需求，先看下目录。',
                reasoning_content: '需要先 inspect_workspace。',
                tool_calls: [{ id: 't_insp', type: 'function', function: { name: 'inspect_workspace', arguments: '{}' } }],
              },
            }],
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: '目录核对完毕，可以开工。' } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });
    assert.equal(turnRes.protocolLabel, '', '正常大模型不应附带极客协议标签');
    assert.ok(Array.isArray(turnRes.timeline) && turnRes.timeline.length >= 3);
    assert.deepEqual(
      turnRes.timeline.map((item) => item.kind),
      ['thinking', 'text', 'tool_group', 'text'],
    );
  } finally {
    acpClient.closeAllConnections();
    await new Promise((r) => setTimeout(r, 120));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('UX-03: 风格卡仅 style_option 且无成片出现，探针图 purpose=probe 彻底过滤', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-ux03-'));
  try {
    let round = 0;
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({ baseUrl: 'https://mock.local/v1', apiKey: 'k', llmModel: 'hy4-flash-free', apiProtocol: 'openai_chat' }),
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

    const res = await orch.runAgentTurn({
      sessionId: 'sess_purpose_1',
      chatSessionId: 'chat_purpose_1',
      userMessage: '出一张风格样张与一张分镜图，并跳过调试探针图',
      fetchImpl: async () => {
        round += 1;
        if (round === 1) {
          return new Response(JSON.stringify({
            choices: [{
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  { id: 'c1', type: 'function', function: { name: 'render_poster_png', arguments: JSON.stringify({ fileName: 'probe_layout.png', purpose: 'probe', html: '<p>probe</p>' }) } },
                  { id: 'c2', type: 'function', function: { name: 'render_poster_png', arguments: JSON.stringify({ fileName: 'debug_test_frame.png', html: '<p>debug</p>' }) } },
                  { id: 'c3', type: 'function', function: { name: 'render_poster_png', arguments: JSON.stringify({ fileName: 'shot_01_intro.png', purpose: 'storyboard', html: '<p>shot1</p>' }) } },
                  { id: 'c4', type: 'function', function: { name: 'render_poster_png', arguments: JSON.stringify({ fileName: 'style_A_warm.png', purpose: 'style_option', html: '<p>styleA</p>' }) } },
                ],
              },
            }],
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({
          choices: [{ message: { content: '已完成风格样张与分镜草图。' } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });

    const imgs = res.mediaArtifact?.images || [];
    assert.equal(imgs.length, 2, 'probe 与 debug 调试图必须被过滤');
    assert.deepEqual(
      imgs.map((i) => ({ fileName: i.fileName, purpose: i.purpose })),
      [
        { fileName: 'shot_01_intro.png', purpose: 'storyboard' },
        { fileName: 'style_A_warm.png', purpose: 'style_option' },
      ],
    );

    const dpSrc = fs.readFileSync(path.join(ROOT, 'src/components/DirectorPanel.jsx'), 'utf8');
    const sgSrc = fs.readFileSync(path.join(ROOT, 'src/components/StyleGalleryCard.jsx'), 'utf8');
    assert.equal(dpSrc.includes("im?.purpose === 'style_option'"), true);
    assert.equal(dpSrc.includes('{!hasMp4Artifact && galleryImages.length > 0'), true, '有成片时不渲染底部风格/图库大卡');
    assert.equal(sgSrc.includes("mode = 'asset_preview'"), true, '普通产物默认仅纯净预览而非选风卡');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('UX-04: tri 布局迁移、左右互斥展开与 4 页设置收敛', () => {
  const migrated = normalizeUiPrefs({}, { ideLayout: { layoutMode: 'tri' } });
  assert.equal(migrated.ideLayout.layoutMode, 'centered');

  const fallback = normalizeUiPrefs({}, { ideLayout: { layoutMode: 'invalid_mode' } });
  assert.equal(fallback.ideLayout.layoutMode, 'centered');

  const shellSrc = fs.readFileSync(path.join(ROOT, 'src/hooks/useShellLayout.js'), 'utf8');
  assert.equal(shellSrc.includes('setOpenRight(false)'), true, '开启左侧画布必须关闭右侧画布');
  assert.equal(shellSrc.includes('setOpenLeft(false)'), true, '开启右侧画布必须关闭左侧画布');
  assert.equal(shellSrc.includes('triFocus'), false);

  const settingsSharedSrc = fs.readFileSync(path.join(ROOT, 'src/components/settings/settings-shared.jsx'), 'utf8');
  const pageIds = Array.from(settingsSharedSrc.matchAll(/\{\s*id:\s*'([^']+)',\s*icon:/g)).map((m) => m[1]);
  assert.deepEqual(pageIds, ['general', 'model', 'connect', 'about']);

  const settingsModalSrc = fs.readFileSync(path.join(ROOT, 'src/components/SettingsModal.jsx'), 'utf8');
  assert.equal(settingsModalSrc.includes('resolveSettingsPage'), true, '应向后兼容旧设置 pageId');
  const resolveSettingsPage = extractJsFunction(path.join(ROOT, 'src/components/SettingsModal.jsx'), 'resolveSettingsPage');
  assert.equal(resolveSettingsPage('look'), 'general');
  assert.equal(resolveSettingsPage('rules'), 'connect');
  assert.equal(resolveSettingsPage('integr'), 'connect');
  assert.equal(resolveSettingsPage('team'), 'connect');
  assert.equal(resolveSettingsPage('agent'), 'connect');
  assert.equal(resolveSettingsPage('ext'), 'connect');
  assert.equal(resolveSettingsPage('adv'), 'about');
});

test('UX-05: 3D 挂载依赖修复、2D 标签防重叠与无限画布五列泳道/流转脉冲', async () => {
  const s3dSrc = fs.readFileSync(path.join(ROOT, 'src/components/Stage3DViewport.jsx'), 'utf8');
  assert.equal(s3dSrc.includes('const stageReady = Boolean(open && modalPresence.mounted);'), true);
  assert.equal(s3dSrc.includes('}, [stageReady]);'), true, '初始化 effect 必须依赖 stageReady');
  assert.equal(s3dSrc.includes('}, [stageReady, sceneItems]);'), true, '场景同步 effect 必须依赖 stageReady');
  assert.equal(s3dSrc.includes('}, [stageReady, selectedId, gizmoMode, activeCamPose, viewCameraMode]);'), true);
  assert.equal(s3dSrc.includes('timelineRatioRef.current = timelineRatio;'), true);
  assert.equal(s3dSrc.includes('onResize();') && s3dSrc.includes('renderFrame();'), true);

  const flowUrl = pathToFileURL(path.join(ROOT, 'src/app/flow-helpers.js')).href;
  const { toFlowEdges, extractNodeCardPreview } = await import(flowUrl);
  const sop = {
    nodes: [
      { id: 'n1', title: '分镜', kind: 'llm', position: { x: 0, y: 0 } },
      { id: 'n2', title: '生图', kind: 'image', position: { x: 300, y: 0 } },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2', edgeType: 'flow' },
    ],
  };
  const runningEdges = toFlowEdges(sop, {
    status: 'running',
    nodeStates: { n1: 'done', n2: 'running' },
  });
  assert.equal(runningEdges[0].animated, true, '流向正在运行节点的正向边应开启流动动画');
  assert.equal(runningEdges[0].className, 'zw-edge-flow');

  const previewImg = extractNodeCardPreview({ shots: [{ shotNo: 1 }, { shotNo: 2 }], visualFrames: [{ path: 'a.png' }] });
  assert.equal(previewImg.thumb, 'a.png');
  assert.equal(previewImg.caption, '已生成 1 张画面');
  const previewShots = extractNodeCardPreview({ shots: [{ shotNo: 1 }, { shotNo: 2 }] });
  assert.equal(previewShots.caption, '已输出 2 镜分镜');

  // 行为级验证 infinite.addNode 五列泳道与同列防碰撞递增
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-ux05-'));
  try {
    const cfgPath = path.join(tmpDir, 'cfg.json');
    const handlers = createM2CommandHandlers({
      getProjectsDir: () => path.join(tmpDir, 'projects'),
      getSessionsDir: () => path.join(tmpDir, 'sessions'),
      getInfiniteBoardsDir: () => path.join(tmpDir, 'boards'),
      getUserWorkflowsDir: () => path.join(tmpDir, 'workflows'),
      getConfigPath: () => cfgPath,
      cryptoCodec: { isAvailable: () => false },
      configStore,
      getRuntimeProvider: () => ({}),
      getFfmpegInfo: () => ({ ok: false }),
      getPublicAppState: () => ({}),
      projectStore,
      sessionStore,
      infiniteBoardRepo,
      infiniteRunner,
      sopRepo,
      sopMarketplace,
      runHistoryStore: createRunHistoryStore({ runsDir: path.join(tmpDir, 'runs') }),
      workflowRunner,
    });

    const commandBus = createCommandBus({ handlers, onCommandExecuted: () => {} });
    const boardId = 'lane_test_board';
    const rText1 = (await commandBus.dispatch('infinite.addNode', { boardId, node: { type: 'text', data: { title: '大纲1' } } }, { source: 'agent' })).data;
    const rText2 = (await commandBus.dispatch('infinite.addNode', { boardId, node: { type: 'text', data: { title: '大纲2' } } }, { source: 'agent' })).data;
    const rChar = (await commandBus.dispatch('infinite.addNode', { boardId, node: { type: 'character', data: { title: '角色' } } }, { source: 'agent' })).data;
    const rImg = (await commandBus.dispatch('infinite.addNode', { boardId, node: { type: 'image', data: { title: '画面' } } }, { source: 'agent' })).data;
    const rVid = (await commandBus.dispatch('infinite.addNode', { boardId, node: { type: 'video', data: { title: '视频' } } }, { source: 'agent' })).data;
    const rComp = (await commandBus.dispatch('infinite.addNode', { boardId, node: { type: 'compose', data: { title: '成片' } } }, { source: 'agent' })).data;

    assert.equal(rText1.node.position.x, 80);
    assert.equal(rText2.node.position.x, 80);
    assert.ok(rText2.node.position.y > rText1.node.position.y + 40, '同列节点应纵向自动间隔顺延不堆叠');
    assert.equal(rChar.node.position.x, 440);
    assert.equal(rImg.node.position.x, 820);
    assert.equal(rVid.node.position.x, 1220);
    assert.equal(rComp.node.position.x, 1620);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
