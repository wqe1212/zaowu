'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const runner = require('../electron/services/workflow-runner.cjs');
const finder = require('../electron/services/ffmpeg-finder.cjs');
const { requireFfmpeg } = require('./helpers/ffmpeg-test-env.cjs');
const schema = require('../shared/sop-schema.cjs');

function readSop(name) {
  const raw = fs.readFileSync(path.resolve(__dirname, '../workflows', name), 'utf8');
  return schema.parseSopJson(raw).sop;
}

test('全部 5 套基础与直投 SOP 合法且「已有全套资料直投成片」可真实输出 1080P MP4', async (t) => {
  const files = fs.readdirSync(path.resolve(__dirname, '../workflows')).filter((f) => f.endsWith('.sop.json'));
  assert.ok(files.length >= 5, '应包含 5 套 SOP（含团队资料直投成片直通车）');

  const ff = requireFfmpeg(t);
  if (!ff) return;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-direct-film-'));
  const csvPath = path.join(tmpDir, 'ad-metrics.csv');
  fs.writeFileSync(csvPath, '素材版本,3秒跳出率,完播率,转化率\n第一版开场,68%,12%,1.1%\n对比实测版,31%,39%,4.5%\n', 'utf8');

  try {
    const directSop = readSop('direct-assets-to-film.sop.json');
    const session = runner.startWorkflowRun({
      runId: 'test-direct-1',
      sop: directSop,
      inputs: {
        projectTitle: '破壁机投流第二版',
        scriptText: '清晨打豆浆怕吵醒家人？\n掌心静音破壁机，声音轻得像翻书。',
        adMetricsFile: csvPath,
        ratio: '16:9 横屏高清 (1920x1080)',
      },
      ffmpegInfo: ff,
      outputBaseDir: tmpDir,
      onEvent: (ev) => {
        if (ev.type === 'node:waiting_review') {
          setImmediate(() => session.resumeReview(ev.output));
        }
      },
    });

    const res = await session.promise;
    assert.equal(res.ok, true, res.error || '');
    assert.match(res.context.n2_metrics.calibrationNotes[0], /共读取 2 条历史数据/);
    assert.equal(res.context.n3_polish.shots.length, 2);
    assert.match(res.context.n3_polish.shots[0].narration, /清晨打豆浆/);
    assert.ok(fs.existsSync(res.context.n6_render.mp4Path), '必须产出真 MP4 文件');
    assert.ok(fs.statSync(res.context.n6_render.mp4Path).size > 20000);
    assert.ok(fs.existsSync(res.context.n6_render.callSheetPath));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('无资料多轮引导导演能提出追问与快捷回答，随后完成参数装配', async () => {
  const emotion = readSop('emotion-short-30s.sop.json');
  const turn1 = await runner.assistDirectorBrief({
    sop: emotion,
    userMessage: '我想拍一个关爱外卖骑手的短片，还没想好怎么拍',
    history: [],
  });
  assert.equal(turn1.readyToShoot, false);
  assert.ok(turn1.quickReplies.length >= 2);
  assert.match(turn1.extractedInputs.topic, /外卖骑手/);

  const turn2 = await runner.assistDirectorBrief({
    sop: emotion,
    userMessage: '30 秒，温暖克制日常感（推荐）',
    currentInputs: turn1.extractedInputs,
    history: [
      { role: 'user', text: '我想拍一个关爱外卖骑手的短片' },
      { role: 'assistant', text: turn1.reply },
    ],
  });
  assert.equal(turn2.readyToShoot, false);
  assert.equal(turn2.needsModel, true);
  assert.deepEqual(turn2.quickReplies, ['去模型中心配置']);
  assert.equal(turn2.extractedInputs.durationSec, '30 秒（6 镜头）');

  // 回归：调用方若把本轮消息也放进 history，首轮仍应追问时长而不是跳过
  const turnWithCurrent = await runner.assistDirectorBrief({
    sop: emotion,
    userMessage: '帮我做一个咖啡店宣传视频',
    history: [{ role: 'user', text: '帮我做一个咖啡店宣传视频' }],
  });
  assert.equal(turnWithCurrent.readyToShoot, false);
  assert.match(turnWithCurrent.reply, /节奏与时长/);
  assert.ok(turnWithCurrent.extractedInputs.topic.length > 0);
});

test('live 模式真实调用 /v1/chat/completions 与本地 CSV、HTTP 数据抓取及局部重跑全绿', async (t) => {
  const ff = requireFfmpeg(t);
  if (!ff) return;
  const mockLlm = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const parsed = JSON.parse(body);
      if (parsed.response_format) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'response_format not supported' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const sys = parsed.messages[0].content;
      const usr = parsed.messages[1].content;
      const replyObj = sys.includes('金牌引导导演')
        ? { reply: '已收到防诈需求', extractedInputs: { topic: '防范AI换脸诈骗', durationSec: '30 秒（6 镜头）' }, quickReplies: [], readyToShoot: true }
        : usr.includes('分镜')
          ? { shots: [{ shotNo: 1, shotType: '特写', durationSec: 3, narration: '先核对视频电话里的声音。' }] }
          : { title: '《真假来电》', acts: ['接通电话', '起疑核验'], endingLine: '真亲情不怕慢半拍核实。' };
      res.end(JSON.stringify({
        model: parsed.model,
        choices: [{ message: { content: '```json\n' + JSON.stringify(replyObj) + '\n```' } }],
      }));
    });
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-live-m3-'));
  await new Promise((r) => mockLlm.listen(0, '127.0.0.1', r));
  try {
    const port = mockLlm.address().port;
    const emotion = readSop('emotion-short-30s.sop.json');
    const providerConfig = { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-live', llmModel: 'claude-3-7-sonnet' };

    const brief = await runner.assistDirectorBrief({
      sop: emotion,
      userMessage: '拍一条 30 秒防范 AI 换脸诈骗公益片',
      providerConfig,
    });
    assert.equal(brief.modeUsed, 'live');
    assert.equal(brief.extractedInputs.topic, '防范AI换脸诈骗');

    // 从 n3_director 开始局部重跑，直达真实 FFmpeg 合成 MP4
    const subRun = runner.startWorkflowRun({
      runId: 'test-sub-live',
      sop: emotion,
      inputs: brief.extractedInputs,
      startFromNodeId: 'n3_director',
      initialContext: {
        n1_brief: { coreMessage: '保留前置简报' },
        n2_beat: { propAnchor: '老式座机与微信通话界面' },
      },
      providerConfig,
      ffmpegInfo: ff,
      outputBaseDir: tmpDir,
      onEvent: (ev) => {
        if (ev.type === 'node:waiting_review') setImmediate(() => subRun.resumeReview(ev.output));
      },
    });
    const res = await subRun.promise;
    assert.equal(res.ok, true, res.error || '');
    assert.equal(res.context.n1_brief.coreMessage, '保留前置简报');
    assert.equal(res.context.n3_director.title, '《真假来电》');
    assert.ok(fs.existsSync(res.context.n7_deliver.mp4Path));
  } finally {
    await new Promise((r) => mockLlm.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('驳回 DAG 精确影响集：opening 驳回重跑两次，独立并行分支 B-roll 只调用一次模型并保留 v1', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-reject-dag-'));
  const sop = {
    schemaVersion: '1.0',
    meta: { id: 'reject-dag-a', name: '驳回 DAG 影响集验证' },
    inputs: [{ key: 'topic', label: '主题', type: 'text', defaultValue: '测试主题' }],
    nodes: [
      { id: 'n1_opening', title: '01 开场方案', kind: 'llm', slot: 'llm', systemPrompt: '创作开场方案', outputSchema: [{ key: 'text', label: '开场文案', type: 'string' }] },
      { id: 'n2_broll', title: '02 B-roll 方案', kind: 'llm', slot: 'llm', systemPrompt: '创作 B-roll 方案', outputSchema: [{ key: 'text', label: 'B-roll 文案', type: 'string' }] },
      { id: 'n3_review', title: '03 汇总审核', kind: 'review', slot: 'none', requiresReview: true, outputSchema: [{ key: 'summary', label: '审核结论', type: 'string' }] },
    ],
    edges: [
      { id: 'e1', source: 'n1_opening', target: 'n3_review', edgeType: 'flow' },
      { id: 'e2', source: 'n2_broll', target: 'n3_review', edgeType: 'flow' },
      { id: 'e3', source: 'n3_review', target: 'n1_opening', edgeType: 'reject', maxRetries: 3 },
    ],
  };

  const calls = { opening: 0, broll: 0 };
  const events = [];
  const jsonRes = (obj) => new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify(obj) } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });

  let reviewCount = 0;
  try {
    const run = runner.startWorkflowRun({
      runId: 'run_reject_dag_a',
      sop,
      inputs: { topic: '并行分支验证' },
      outputBaseDir: tmpDir,
      providerConfig: { baseUrl: 'https://mock.local/v1', apiKey: 'mock-key', llmModel: 'mock-llm' },
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const sys = String(messages.find((m) => m.role === 'system')?.content || '');
        const usr = String(messages.find((m) => m.role === 'user')?.content || '');
        if (sys.includes('创作开场方案') || usr.includes('01 开场方案')) {
          calls.opening += 1;
          return jsonRes({ text: `opening v${calls.opening}` });
        }
        if (sys.includes('创作 B-roll 方案') || usr.includes('02 B-roll 方案')) {
          calls.broll += 1;
          return jsonRes({ text: `broll v${calls.broll}` });
        }
        return jsonRes({ summary: '未识别节点' });
      },
      onEvent: (ev) => {
        events.push(ev);
        if (ev.type !== 'node:waiting_review') return;
        reviewCount += 1;
        if (reviewCount === 1) {
          run.resumeReview({ __rejected: true, targetNodeId: 'n1_opening', reviewNote: '开场重写，B-roll 保留' });
        } else {
          run.resumeReview({ summary: '审核通过' });
        }
      },
    });

    const res = await run.promise;
    assert.equal(res.ok, true, res.error || '');
    assert.equal(calls.opening, 2, 'opening 驳回后应重跑一次，共 2 次模型调用');
    assert.equal(calls.broll, 1, 'B-roll 是独立并行分支，只应调用 1 次模型');

    const rejected = events.find((e) => e.type === 'node:rejected_loop');
    assert.ok(rejected, '应发出 node:rejected_loop 事件');
    assert.deepEqual(rejected.resetNodeIds, ['n1_opening', 'n3_review']);
    assert.deepEqual(rejected.reusedNodeIds, ['n2_broll']);
    assert.ok(
      events.some((e) => e.type === 'node:done' && e.nodeId === 'n2_broll' && e.reusedParallelBranch === true),
      'B-roll 回跳时应以复用事件跳过，而不是重新执行',
    );
    assert.deepEqual(res.context.n2_broll, { text: 'broll v1' });
    assert.deepEqual(res.context.n3_review, { summary: '审核通过' });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('驳回 DAG 对称性与锁定语义：驳回 broll 时 opening 不重跑且进 reusedNodeIds；下游 locked 节点发 reusedLocked', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-reject-dag-sym-'));
  const sop = {
    schemaVersion: '1.0',
    meta: { id: 'reject-dag-sym', name: '驳回对称性与锁定语义验证' },
    inputs: [{ key: 'topic', label: '主题', type: 'text', defaultValue: '测试主题' }],
    nodes: [
      { id: 'n1_opening', title: '01 开场方案', kind: 'llm', slot: 'llm', systemPrompt: '创作开场方案', outputSchema: [{ key: 'text', label: '开场文案', type: 'string' }] },
      { id: 'n2_broll', title: '02 B-roll 方案', kind: 'llm', slot: 'llm', systemPrompt: '创作 B-roll 方案', outputSchema: [{ key: 'text', label: 'B-roll 文案', type: 'string' }] },
      { id: 'n3_polish', title: '03 B-roll 锁定精修', kind: 'llm', slot: 'llm', locked: true, systemPrompt: '精修 B-roll', outputSchema: [{ key: 'text', label: '精修文案', type: 'string' }] },
      { id: 'n4_review', title: '04 汇总审核', kind: 'review', slot: 'none', requiresReview: true, outputSchema: [{ key: 'summary', label: '审核结论', type: 'string' }] },
    ],
    edges: [
      { id: 'e1', source: 'n1_opening', target: 'n4_review', edgeType: 'flow' },
      { id: 'e2', source: 'n2_broll', target: 'n3_polish', edgeType: 'flow' },
      { id: 'e3', source: 'n3_polish', target: 'n4_review', edgeType: 'flow' },
      { id: 'e4', source: 'n4_review', target: 'n2_broll', edgeType: 'reject', maxRetries: 3 },
    ],
  };

  const calls = { opening: 0, broll: 0, polish: 0 };
  const events = [];
  const jsonRes = (obj) => new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify(obj) } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });

  let reviewCount = 0;
  try {
    const run = runner.startWorkflowRun({
      runId: 'run_reject_dag_sym',
      sop,
      inputs: { topic: '对称与锁定验证' },
      outputBaseDir: tmpDir,
      providerConfig: { baseUrl: 'https://mock.local/v1', apiKey: 'mock-key', llmModel: 'mock-llm' },
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const sys = String(messages.find((m) => m.role === 'system')?.content || '');
        if (sys.includes('创作开场方案')) {
          calls.opening += 1;
          return jsonRes({ text: `opening v${calls.opening}` });
        }
        if (sys.includes('创作 B-roll 方案')) {
          calls.broll += 1;
          return jsonRes({ text: `broll v${calls.broll}` });
        }
        if (sys.includes('精修 B-roll')) {
          calls.polish += 1;
          return jsonRes({ text: `polish v${calls.polish}` });
        }
        return jsonRes({ summary: '未识别节点' });
      },
      onEvent: (ev) => {
        events.push(ev);
        if (ev.type !== 'node:waiting_review') return;
        reviewCount += 1;
        if (reviewCount === 1) {
          run.resumeReview({ __rejected: true, targetNodeId: 'n2_broll', reviewNote: '仅重写 B-roll，保留开场与锁定精修' });
        } else {
          run.resumeReview({ summary: '审核通过' });
        }
      },
    });

    const res = await run.promise;
    assert.equal(res.ok, true, res.error || '');
    assert.equal(calls.opening, 1, '前置独立分支 opening 不得重跑');
    assert.equal(calls.broll, 2, '被驳回目标 broll 应重跑 1 次共 2 次');
    assert.equal(calls.polish, 1, '已锁定下游 polish 应保留复用只跑 1 次');

    const rejected = events.find((e) => e.type === 'node:rejected_loop');
    assert.ok(rejected, '应发出 node:rejected_loop 事件');
    assert.deepEqual(rejected.resetNodeIds, ['n2_broll', 'n4_review']);
    assert.deepEqual(rejected.reusedNodeIds, ['n1_opening', 'n3_polish']);
    assert.ok(
      events.some((e) => e.type === 'node:done' && e.nodeId === 'n3_polish' && e.reusedLocked === true),
      '已锁定节点跳过时应标记 reusedLocked: true',
    );
    assert.deepEqual(res.context.n1_opening, { text: 'opening v1' });
    assert.deepEqual(res.context.n3_polish, { text: 'polish v1' });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
