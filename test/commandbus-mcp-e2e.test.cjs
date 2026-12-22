'use strict';

/**
 * Super MVP Wave 0 真实全链路闭环测试：
 * CommandBus -> CommandRegistry -> Handler -> Persistence -> MCP Server (JSON-RPC 2.0)
 * 严禁绕过总线写假单测。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createCommandBus } = require('../electron/services/command-bus.cjs');
const { createM2CommandHandlers } = require('../electron/services/command-handlers.cjs');
const infiniteBoardRepo = require('../electron/services/infinite-board-repo.cjs');
const projectStore = require('../electron/services/project-store.cjs');
const mcpServer = require('../bin/zaowu-mcp.cjs');

test('E2E-01：CommandBus -> CommandRegistry -> Handler -> Persistence 真实原子建板、回滚、重做与未注册命令拦截', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-e2e-bus-'));
  const boardsDir = path.join(tmpDir, 'boards');
  const projectsDir = path.join(tmpDir, 'projects');
  fs.mkdirSync(boardsDir, { recursive: true });
  fs.mkdirSync(projectsDir, { recursive: true });

  try {
    const executed = [];
    const handlers = createM2CommandHandlers({
      getInfiniteBoardsDir: () => boardsDir,
      getProjectsDir: () => projectsDir,
      getSessionsDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      infiniteBoardRepo,
      projectStore,
      onProjectsChanged: () => {},
    });
    const bus = createCommandBus({
      handlers,
      onCommandExecuted: (ev) => executed.push(ev.commandId),
    });

    // 1. 未注册非法命令必须被注册表拒绝
    await assert.rejects(
      () => bus.dispatch('fake.unregistered.command', {}, { source: 'test' }),
      /未注册|unknown|not registered|不存在/i,
    );

    // 2. 经 CommandBus 原子建板 25 卡 57 线并持久化到磁盘
    const cards = [
      { id: 's0', type: 'text', title: '剧本大纲' },
      { id: 'c1', type: 'character', title: '女主锁角' },
      { id: 'c2', type: 'character', title: '男主锁角' },
      ...Array.from({ length: 10 }, (_, i) => ({ id: `img_${i + 1}`, type: 'image', title: `分镜 ${i + 1}`, resolution: '4K' })),
      ...Array.from({ length: 10 }, (_, i) => ({ id: `vid_${i + 1}`, type: 'video', title: `视频 ${i + 1}` })),
      { id: 'aud_1', type: 'audio', title: '旁白配音' },
      { id: 'cmp_1', type: 'compose', title: '成片合成' },
    ];
    const connections = [
      { source: 's0', target: 'c1' },
      { source: 's0', target: 'c2' },
      { source: 's0', target: 'aud_1' },
      { source: 'aud_1', target: 'cmp_1' },
      { source: 'img_1', target: 'cmp_1' },
      { source: 'img_2', target: 'cmp_1' },
      { source: 'img_3', target: 'cmp_1' },
    ];
    for (let i = 1; i <= 10; i += 1) {
      connections.push({ source: 's0', target: `img_${i}` });
      connections.push({ source: 'c1', target: `img_${i}` });
      connections.push({ source: 'c2', target: `img_${i}` });
      connections.push({ source: `img_${i}`, target: `vid_${i}` });
      connections.push({ source: `vid_${i}`, target: 'cmp_1' });
    }
    assert.equal(cards.length, 25);
    assert.equal(connections.length, 57);

    const built = await bus.dispatch('infinite.buildStoryboard', {
      boardId: 'e2e_drama_board',
      boardTitle: '端到端短剧分镜板',
      resetBoard: true,
      batchId: 'e2e_batch_01',
      cards,
      connections,
    }, { source: 'agent' });
    assert.equal(built.ok, true);
    assert.equal(built.data.board.nodes.length, 25);
    assert.equal(built.data.board.edges.length, 57);

    // 验证真实落盘且 4K 分辨率原样持久化
    const persisted = infiniteBoardRepo.loadBoard(boardsDir, 'e2e_drama_board');
    assert.equal(persisted.nodes.length, 25);
    assert.equal(persisted.edges.length, 57);
    const img1 = persisted.nodes.find((n) => n.id === 'img_1');
    assert.equal(img1?.data?.resolution, '4K');

    // 验证事务 undo / redo 均经真实持久化闭环
    await bus.dispatch('canvas.undo', { scope: 'canvas', boardId: 'e2e_drama_board' }, { source: 'ui' });
    assert.equal(infiniteBoardRepo.loadBoard(boardsDir, 'e2e_drama_board').nodes.length, 0);
    await bus.dispatch('canvas.redo', { scope: 'canvas', boardId: 'e2e_drama_board' }, { source: 'ui' });
    assert.equal(infiniteBoardRepo.loadBoard(boardsDir, 'e2e_drama_board').nodes.length, 25);
    assert.ok(executed.includes('infinite.buildStoryboard'));
    assert.ok(executed.includes('canvas.undo'));
    assert.ok(executed.includes('canvas.redo'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('E2E-02：原生 MCP Server JSON-RPC 2.0 真实握手、工具目录与只读工具执行闭环', async () => {
  assert.equal(typeof mcpServer.handleJsonRpc, 'function', 'zaowu-mcp.cjs 必须导出 handleJsonRpc');

  const initRes = await mcpServer.handleJsonRpc({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'e2e-gate', version: '1.0' } },
  });
  assert.equal(initRes.jsonrpc, '2.0');
  assert.equal(initRes.id, 1);
  assert.ok(initRes.result?.serverInfo?.name, 'initialize 应返回 serverInfo.name');

  const listRes = await mcpServer.handleJsonRpc({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
    params: {},
  });
  const tools = listRes.result?.tools || [];
  assert.ok(tools.length >= 10, `MCP 工具数应 >= 10，实际 ${tools.length}`);
  for (const t of tools) {
    assert.ok(t.name && typeof t.name === 'string');
    assert.ok(t.inputSchema && t.inputSchema.type === 'object', `工具 ${t.name} 缺少规范 inputSchema`);
  }

  const scenesCall = await mcpServer.handleJsonRpc({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'zaowu_list_scenes_sops', arguments: {} },
  });
  assert.equal(scenesCall.error, undefined, `zaowu_list_scenes_sops 不应报错: ${JSON.stringify(scenesCall.error)}`);
  assert.ok(Array.isArray(scenesCall.result?.content) && scenesCall.result.content.length > 0);

  const complianceCall = await mcpServer.handleJsonRpc({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: {
      name: 'zaowu_compliance_check',
      arguments: {
        scene: 'ecommerce',
        inputs: {
          brandName: '测试品牌',
          productName: '测试水杯',
          sellingPoint: '本品销量第一，100%有效，爆款必买！',
        },
      },
    },
  });
  assert.equal(complianceCall.error, undefined);
  const compText = complianceCall.result?.content?.[0]?.text || '';
  assert.match(compText, /销量第一|100%有效|爆款|findings|hits/i, '合规检查真实调用应返回结构化筛查结果');
});
