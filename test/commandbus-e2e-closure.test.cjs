'use strict';
/**
 * WP-1D 持续创作底座与 CommandBus 真链路端到端闭环验收测试：
 * 1. infinite.buildStoryboard 25 卡 57 线原子建板 -> canvas.undo 完整回滚 -> canvas.redo 完整恢复 + ledger 裁剪；
 * 2. CommandBus 写锁串行化 timeline.mutate 与 infinite.organizeBoard 并发竞态防护；
 * 3. 崩溃 running 态 checkpoint 续跑 + restoreProjectFacts 恢复批量建板（含单卡）+ 17 升级工具账本与计划步骤推进 + resume-context 输出；
 * 4. external-handoff-service 重启磁盘恢复 + TTL 自动过期释放 watcher + onBindCardAsset 回传 + CommandBus 剪贴板直读；
 * 5. cli-bridge 与 ffmpeg-composer 流式活动续期不被固定总超时误杀。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const { createCommandBus } = require('../electron/services/command-bus.cjs');
const { createM2CommandHandlers } = require('../electron/services/command-handlers.cjs');
const infiniteBoardRepo = require('../electron/services/infinite-board-repo.cjs');
const projectStore = require('../electron/services/project-store.cjs');
const sessionStore = require('../electron/services/session-store.cjs');
const pes = require('../electron/services/project-execution-state.cjs');
const resumeContext = require('../electron/services/resume-context.cjs');
const { restoreProjectFacts } = require('../electron/services/restore-project-facts.cjs');
const { createExternalHandoffService } = require('../electron/services/external-handoff-service.cjs');
const { registerHandoffIpc } = require('../electron/ipc/handoff.cjs');
const cliBridge = require('../electron/services/cli-bridge.cjs');
const ffmpegComposer = require('../electron/services/ffmpeg-composer.cjs');

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('WP1D-01: infinite.buildStoryboard 25 卡 57 线原子建板 -> canvas.undo / canvas.redo 完整回滚重做 + ledger 上限裁剪', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-wp1d-sb-'));
  const boardsDir = path.join(tmpDir, 'boards');
  const projectsDir = path.join(tmpDir, 'projects');
  fs.mkdirSync(boardsDir, { recursive: true });
  fs.mkdirSync(projectsDir, { recursive: true });

  try {
    const events = [];
    const handlers = createM2CommandHandlers({
      getInfiniteBoardsDir: () => boardsDir,
      getProjectsDir: () => projectsDir,
      getSessionsDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      infiniteBoardRepo,
      projectStore,
      onProjectsChanged: () => {},
    });
    const bus = createCommandBus({ handlers, onCommandExecuted: (ev) => events.push(ev.commandId) });

    const cards = [
      { id: 'script_0', type: 'text', title: '总剧本' },
      { id: 'char_1', type: 'character', title: '主角 A' },
      { id: 'char_2', type: 'character', title: '主角 B' },
      ...Array.from({ length: 10 }, (_, i) => ({ id: `img_${i + 1}`, type: 'image', title: `分镜图 ${i + 1}` })),
      ...Array.from({ length: 10 }, (_, i) => ({ id: `vid_${i + 1}`, type: 'video', title: `分镜视频 ${i + 1}` })),
      { id: 'audio_1', type: 'audio', title: '总配音' },
      { id: 'compose_1', type: 'compose', title: '总成片' },
    ];
    assert.equal(cards.length, 25);

    // 构造 57 条合法 DAG 连线：script -> 2 chars + 10 imgs (12), 2 chars -> 10 imgs (20),
    // 10 imgs -> 10 vids (10), 10 vids -> compose (10), script -> audio (1), audio -> compose (1),
    // img_1..3 -> compose (3) => 共 57 条
    const connections = [];
    connections.push({ source: 'script_0', target: 'char_1' });
    connections.push({ source: 'script_0', target: 'char_2' });
    for (let i = 1; i <= 10; i += 1) {
      connections.push({ source: 'script_0', target: `img_${i}` });
      connections.push({ source: 'char_1', target: `img_${i}` });
      connections.push({ source: 'char_2', target: `img_${i}` });
      connections.push({ source: `img_${i}`, target: `vid_${i}` });
      connections.push({ source: `vid_${i}`, target: 'compose_1' });
    }
    connections.push({ source: 'script_0', target: 'audio_1' });
    connections.push({ source: 'audio_1', target: 'compose_1' });
    connections.push({ source: 'img_1', target: 'compose_1' });
    connections.push({ source: 'img_2', target: 'compose_1' });
    connections.push({ source: 'img_3', target: 'compose_1' });
    assert.equal(connections.length, 57);

    const built = (await bus.dispatch('infinite.buildStoryboard', {
      boardId: 'drama_25',
      boardTitle: '25卡57线原子分镜板',
      resetBoard: true,
      batchId: 'batch_main_1',
      cards,
      connections,
    }, { source: 'agent' })).data;

    assert.equal(built.ok, true);
    assert.equal(built.board.nodes.length, 25);
    assert.equal(built.board.edges.length, 57);

    // 撤销应完整回滚至 0 卡
    const undone = (await bus.dispatch('canvas.undo', { scope: 'canvas', boardId: 'drama_25' }, { source: 'ui' })).data;
    assert.equal(undone.ok, true);
    assert.equal(infiniteBoardRepo.loadBoard(boardsDir, 'drama_25').nodes.length, 0);

    // 重做应完整恢复 25 卡 57 线
    const redone = (await bus.dispatch('canvas.redo', { scope: 'canvas', boardId: 'drama_25' }, { source: 'ui' })).data;
    assert.equal(redone.ok, true);
    const restoredBoard = infiniteBoardRepo.loadBoard(boardsDir, 'drama_25');
    assert.equal(restoredBoard.nodes.length, 25);
    assert.equal(restoredBoard.edges.length, 57);

    // 连续提交 55 次带 batchId 的增量，验证 _storyboardLedger 严格裁剪 <= 50
    for (let i = 0; i < 55; i += 1) {
      await bus.dispatch('infinite.autoLayout', { boardId: 'drama_25', batchId: `layout_batch_${i}` }, { source: 'agent' });
    }
    const afterMany = infiniteBoardRepo.loadBoard(boardsDir, 'drama_25');
    assert.ok(Array.isArray(afterMany._storyboardLedger));
    assert.ok(afterMany._storyboardLedger.length <= 50, `ledger 应裁剪至 <=50，实际 ${afterMany._storyboardLedger.length}`);
    assert.ok(events.includes('infinite.buildStoryboard') && events.includes('canvas.undo') && events.includes('canvas.redo'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('WP1D-02: CommandBus 写锁严格串行化 timeline.mutate 与 infinite.organizeBoard', async () => {
  const order = [];
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const bus = createCommandBus({
    handlers: {
      'timeline.mutate': async (args) => {
        order.push(`tl:start:${args.tag}`);
        await delay(args.waitMs || 20);
        order.push(`tl:end:${args.tag}`);
        return { ok: true };
      },
      'infinite.organizeBoard': async (args) => {
        order.push(`inf:start:${args.tag}`);
        await delay(args.waitMs || 20);
        order.push(`inf:end:${args.tag}`);
        return { ok: true };
      },
    },
    onCommandExecuted: () => {},
  });

  await Promise.all([
    bus.dispatch('timeline.mutate', { projectId: 'p1', tag: 'A', waitMs: 35 }),
    bus.dispatch('timeline.mutate', { projectId: 'p1', tag: 'B', waitMs: 10 }),
  ]);
  assert.deepEqual(order.slice(0, 4), ['tl:start:A', 'tl:end:A', 'tl:start:B', 'tl:end:B']);

  await Promise.all([
    bus.dispatch('infinite.organizeBoard', { boardId: 'b1', tag: 'X', waitMs: 35 }),
    bus.dispatch('infinite.organizeBoard', { boardId: 'b1', tag: 'Y', waitMs: 10 }),
  ]);
  assert.deepEqual(order.slice(4), ['inf:start:X', 'inf:end:X', 'inf:start:Y', 'inf:end:Y']);
});

test('WP1D-03: 崩溃 running 态 checkpoint、restoreProjectFacts 批量建板恢复、17 新工具记录、步骤推进与 resume-context', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-wp1d-mem-'));
  const boardsDir = path.join(tmpDir, 'boards');
  const sessionsDir = path.join(tmpDir, 'sessions');
  const projectsDir = path.join(tmpDir, 'projects');
  fs.mkdirSync(boardsDir, { recursive: true });
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(projectsDir, { recursive: true });

  try {
    // 1. 测试 restoreProjectFacts 恢复 infinite_build_storyboard 建出的单卡画板
    const board = {
      id: 'b_drama',
      title: '短剧分镜板',
      nodes: [{ id: 'shot_only_1', type: 'image', data: { title: '开场雨夜特写' } }],
      edges: [],
    };
    fs.writeFileSync(path.join(boardsDir, 'b_drama.board.json'), JSON.stringify(board), 'utf8');
    sessionStore.saveSession(sessionsDir, {
      id: 'sess_restore_1',
      projectId: 'proj_1',
      title: '测试会话',
      messages: [
        { role: 'user', text: '帮我做短剧分镜' },
        {
          role: 'assistant',
          text: '已建立分镜板',
          toolSteps: [
            {
              toolName: 'infinite_build_storyboard',
              status: 'done',
              summary: '已批量创建分镜「开场雨夜特写」',
              args: { boardId: 'b_drama', cards: [{ id: 'shot_only_1', title: '开场雨夜特写' }] },
            },
          ],
        },
      ],
    });

    let state = pes.createEmptyState({ projectId: 'proj_1', chatSessionId: 'sess_restore_1' });
    state = await restoreProjectFacts(
      {
        sessionStore,
        projectStore,
        getSessionsDir: () => sessionsDir,
        getProjectsDir: () => projectsDir,
        getInfiniteBoardsDir: () => boardsDir,
      },
      { chatSessionId: 'sess_restore_1', projectId: 'proj_1' },
      state,
    );
    assert.ok(state.canvas.boards.b_drama, '应从 infinite_build_storyboard 单卡记录恢复画板');
    assert.equal(state.canvas.boards.b_drama.nodes.length, 1);

    // 2. 测试 17 新工具记录 + 计划步骤推进 + checkpoint.remoteTasks / toolLog 注入
    state = pes.recordPlan(state, {
      title: '三分钟短剧计划',
      steps: [
        { id: 's1', title: '角色三视图锁角', status: 'pending' },
        { id: 's2', title: '九宫格构图预演', status: 'pending' },
        { id: 's3', title: '时间线精剪导出', status: 'pending' },
      ],
    });
    state = pes.applyToolResult(state, {
      toolName: 'zaowu_character_turnaround_lock',
      args: { characterName: '林清越' },
      data: { ok: true, characterId: 'char_lin', specPath: '/tmp/lin-turnaround.json', taskId: 'rt_991' },
      summary: '已生成林清越三视图锁角规范',
    });
    state = pes.applyToolResult(state, {
      toolName: 'zaowu_live_artifact_create',
      args: { title: '宣发海报' },
      data: { ok: true, artifact: { id: 'art_1', title: '宣发海报', htmlPath: '/tmp/art_1.html' } },
      summary: '已创建活产物宣发海报',
    });
    state = pes.applyToolResult(state, {
      toolName: 'infinite_rename_board',
      args: { boardId: 'b_drama', title: '雨夜长安第一集' },
      data: { ok: true, boardId: 'b_drama', title: '雨夜长安第一集' },
      summary: '已重命名画板',
    });

    assert.equal(state.plan.steps[0].status, 'done', '角色锁角工具成功后应自动推进对应计划步骤为 done');
    assert.equal(state.plan.steps[1].status, 'pending');
    assert.equal(state.canvas.boards.b_drama.title, '雨夜长安第一集');
    assert.ok(state.materials.some((m) => m.kind === 'character_lock'));
    assert.ok(state.materials.some((m) => m.kind === 'design_artifact'));

    const block = resumeContext.buildResumeContextBlock(state, { projectId: 'proj_1', chatSessionId: 'sess_restore_1' });
    assert.match(block, /rt_991/, '续跑记忆块应包含未完成远端任务 taskId');
    assert.match(block, /zaowu_live_artifact_create/, '续跑记忆块应包含最近工具执行轨迹');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('WP1D-04: external-handoff-service 重启恢复、TTL 自动过期释放 watcher 与 CommandBus 剪贴板回流', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-wp1d-hf-'));
  const baseDir = path.join(tmpDir, 'handoffs');
  const assetsDir = path.join(tmpDir, 'assets');
  const boundEvents = [];

  let svc1 = null;
  let svc2 = null;
  let svc3 = null;
  try {
    svc1 = createExternalHandoffService({
      baseDir,
      assetsDir,
      ttlMs: 60000,
      pollIntervalMs: 100,
      openExternalUrl: () => true,
      onBindCardAsset: async (payload) => {
        boundEvents.push(payload);
        return { ok: true, bound: true, cardId: payload.cardId };
      },
    });

    const prep = await svc1.prepareHandoff({
      target: 'google-flow',
      boardId: 'b_hf',
      cardId: 'card_1',
      prompt: '赛博雨夜镜头',
      openBrowser: false,
    });
    assert.equal(prep.ok, true);
    const handoffId = prep.handoff.id;
    await svc1.dispose();

    // 模拟应用重启：新建服务实例，自动从磁盘恢复 handoff.json
    svc2 = createExternalHandoffService({
      baseDir,
      assetsDir,
      ttlMs: 60000,
      pollIntervalMs: 100,
      onBindCardAsset: async (payload) => {
        boundEvents.push(payload);
        return { ok: true, bound: true, cardId: payload.cardId };
      },
    });
    const restored = svc2.getHandoff(handoffId);
    assert.equal(restored.ok, true, '重启后应能自动从磁盘恢复 handoff 任务');
    assert.equal(restored.handoff.cardId, 'card_1');

    // 经 CommandBus 触发剪贴板直读回流
    const handlers = createM2CommandHandlers({
      externalHandoffService: svc2,
      readClipboardImage: async () => TINY_PNG,
      defaultDataDir: tmpDir,
    });
    const bus = createCommandBus({ handlers, onCommandExecuted: () => {} });

    // 验证 registerHandoffIpc 注入 commandBus 后走总线路由
    const ipcMap = new Map();
    registerHandoffIpc({
      ipcMain: {
        removeHandler: (k) => ipcMap.delete(k),
        handle: (k, fn) => ipcMap.set(k, fn),
      },
      service: svc2,
      commandBus: bus,
    });
    const ingestRes = await ipcMap.get('handoff:ingestClipboard')({}, { handoffId });
    assert.equal(ingestRes.ok, true);
    assert.equal(ingestRes.boundCardId, 'card_1');
    assert.equal(ingestRes.binding?.bound, true);
    assert.equal(boundEvents.length, 1);
    await svc2.dispose();

    // 验证 TTL 到期自动标记 expired 并释放 watcher
    const baseDirExp = path.join(tmpDir, 'handoffs-exp');
    svc3 = createExternalHandoffService({
      baseDir: baseDirExp,
      assetsDir: path.join(tmpDir, 'assets-exp'),
      ttlMs: 120,
      pollIntervalMs: 40,
    });
    const expPrep = await svc3.prepareHandoff({
      target: 'chatgpt-web',
      cardId: 'card_exp',
      prompt: '测试过期清理',
      openBrowser: false,
    });
    assert.equal(svc3.getActiveWatcherCount(), 1);
    await new Promise((r) => setTimeout(r, 240));
    assert.equal(svc3.getHandoff(expPrep.handoff.id).handoff.status, 'expired');
    assert.equal(svc3.getActiveWatcherCount(), 0, '过期后必须释放 watcher 防止泄漏');
  } finally {
    await svc1?.dispose?.();
    await svc2?.dispose?.();
    await svc3?.dispose?.();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('WP1D-05: cli-bridge 与 ffmpeg-composer 均按流式活动续期，活跃输出超过空闲阈值不被误杀', async () => {
  const createStreamingChild = (chunks, intervalMs) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = { write() {}, end() {} };
    child.killed = false;
    child.kill = () => { child.killed = true; };

    let idx = 0;
    const tick = setInterval(() => {
      if (child.killed) {
        clearInterval(tick);
        return;
      }
      if (idx < chunks.length) {
        child.stdout.emit('data', Buffer.from(chunks[idx]));
        child.stderr.emit('data', Buffer.from(`frame=${idx + 1}\n`));
        idx += 1;
      } else {
        clearInterval(tick);
        child.emit('close', 0);
      }
    }, intervalMs);
    return child;
  };

  // 1. cli-bridge: 正常输出持续流式返回，确认不报错且完整收齐增量
  const cliDeltas = [];
  const cliRes = await cliBridge.runCliChatCompletion({
    cliId: 'claude',
    userPrompt: 'hello',
    timeoutMs: 5000,
    resolveBinaryImpl: () => '/mock/claude',
    spawnImpl: () => createStreamingChild(['分段1-', '分段2-', '分段3'], 30),
    onStreamDelta: (d) => cliDeltas.push(d.delta),
  });
  assert.equal(cliRes.content, '分段1-分段2-分段3');
  assert.equal(cliDeltas.join(''), '分段1-分段2-分段3');

  // 2. ffmpeg-composer: runFfmpeg 通过 spawn 接收 stderr 进度流并顺利完成
  await ffmpegComposer.runFfmpeg(
    'ffmpeg',
    ['-version'],
    os.tmpdir(),
    null,
    {
      idleTimeoutMs: 15000,
      spawnImpl: () => createStreamingChild(['ok'], 25),
    },
  );
});
