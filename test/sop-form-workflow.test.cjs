'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');

const runner = require('../electron/services/workflow-runner.cjs');
const { safeInterpolate } = require('../electron/services/node-executors.cjs');
const schema = require('../shared/sop-schema.cjs');
const finder = require('../electron/services/ffmpeg-finder.cjs');
const { requireFfmpeg } = require('./helpers/ffmpeg-test-env.cjs');

const ROOT = path.resolve(__dirname, '..');
const flow = (source, target, extra = {}) => ({
  id: `e_${source}_${target}`,
  source,
  target,
  edgeType: 'flow',
  ...extra,
});
const makeTmpDir = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `zaowu-sop-form-${name}-`));

let validateSopFormInputs;
let mergeSopDraftInputs;
let inspectSopInputBindings;
let buildRunProgressSummary;
let collectRunningRunsBySopId;
let reduceWorkflowSessionState;
let buildDefaultInputs;

test.before(async () => {
  const wfHookMod = await import(pathToFileURL(path.join(ROOT, 'src/hooks/useWorkflowRun.js')).href);
  const helpersMod = await import(pathToFileURL(path.join(ROOT, 'src/app/flow-helpers.js')).href);
  validateSopFormInputs = wfHookMod.validateSopFormInputs;
  mergeSopDraftInputs = wfHookMod.mergeSopDraftInputs;
  inspectSopInputBindings = wfHookMod.inspectSopInputBindings;
  buildRunProgressSummary = wfHookMod.buildRunProgressSummary;
  collectRunningRunsBySopId = wfHookMod.collectRunningRunsBySopId;
  reduceWorkflowSessionState = wfHookMod.reduceWorkflowSessionState;
  buildDefaultInputs = helpersMod.buildDefaultInputs;
});

test('1. SOP inputs 表单字段增删改与节点 {{inputs.xxx}} 模板变量绑定校验', () => {
  const rawSop = {
    schemaVersion: '1.0',
    meta: { id: 'team-form-sop', name: '团队标准填单流程', version: '1.0.0' },
    inputs: [
      { key: 'topic', label: '核心主题', type: 'text', required: true, placeholder: '输入主题' },
      { key: 'brief', label: '创意说明', type: 'textarea', required: false, defaultValue: '温暖克制风格' },
      { key: 'ratio', label: '画幅比例', type: 'select', options: ['16:9 横屏', '9:16 竖屏'] },
      { key: 'docFile', label: '参考文档', type: 'file', required: false },
      { key: 'assetFolder', label: '素材文件夹', type: 'folder', required: false },
    ],
    nodes: [
      {
        id: 'n1_script',
        title: '01 编写剧本',
        kind: 'llm',
        slot: 'llm',
        systemPrompt: '围绕主题「{{inputs.topic}}」与风格「{{inputs.brief}}」，按 {{inputs.ratio}} 创作脚本。',
        inputMapping: [
          { key: 'dataSource', source: '{{inputs.docFile}}' },
          { key: 'assetFolder', source: '{{inputs.assetFolder}}' },
        ],
        outputSchema: [{ key: 'shots', type: 'array' }],
      },
    ],
    edges: [],
  };

  // 初始校验与绑定识别
  const parsed = schema.parseSopJson(JSON.stringify(rawSop));
  assert.equal(parsed.ok, true, parsed.errors.join('；'));
  const bind1 = inspectSopInputBindings(parsed.sop);
  assert.deepEqual(bind1.bindingsByKey.topic, ['n1_script']);
  assert.deepEqual(bind1.bindingsByKey.brief, ['n1_script']);
  assert.deepEqual(bind1.bindingsByKey.ratio, ['n1_script']);
  assert.deepEqual(bind1.bindingsByKey.docFile, ['n1_script']);
  assert.deepEqual(bind1.bindingsByKey.assetFolder, ['n1_script']);
  assert.equal(bind1.unboundNodeRefs.length, 0);

  // 增：新增 audience 字段并绑定到提示词；改：修改 topic 标签与默认值；删：删除 brief 字段
  const editedSop = JSON.parse(JSON.stringify(parsed.sop));
  editedSop.inputs = editedSop.inputs
    .filter((f) => f.key !== 'brief')
    .map((f) => (f.key === 'topic' ? { ...f, label: '成片主题', defaultValue: '邻里互助' } : f));
  editedSop.inputs.push({ key: 'audience', label: '目标受众', type: 'text', required: true, defaultValue: '社区居民' });
  editedSop.nodes[0].systemPrompt += ' 目标受众：{{inputs.audience}}。';

  const checkEdited = schema.validateSop(editedSop);
  assert.equal(checkEdited.ok, true, checkEdited.errors.join('；'));

  const bind2 = inspectSopInputBindings(editedSop);
  assert.deepEqual(bind2.bindingsByKey.audience, ['n1_script']);
  assert.equal(bind2.unboundNodeRefs.length, 1, '删除 brief 字段后应检出节点中残留的未绑定引用');
  assert.equal(bind2.unboundNodeRefs[0].key, 'brief');

  // 真实模板插值结果校验
  const renderedPrompt = safeInterpolate(editedSop.nodes[0].systemPrompt, {
    inputs: { topic: '夜间守望', ratio: '16:9 横屏', audience: '值班保安与外卖骑手' },
  });
  assert.ok(renderedPrompt.includes('夜间守望'));
  assert.ok(renderedPrompt.includes('值班保安与外卖骑手'));
});

test('2. 必填项缺失拦截与默认值/草稿回填逻辑', () => {
  const sop = {
    meta: { id: 'draft-check-sop', name: '草稿回填测试' },
    inputs: [
      { key: 'topic', label: '视频主题', type: 'text', required: true, placeholder: '请输入主题' },
      { key: 'audience', label: '目标人群', type: 'text', required: true },
      { key: 'ratio', label: '画幅比例', type: 'select', options: ['16:9 横屏高清', '9:16 竖屏'] },
      { key: 'durationSec', label: '目标时长', type: 'text', defaultValue: '30 秒' },
    ],
    nodes: [{ id: 'n1', title: '起始节点', kind: 'input', slot: 'none' }],
    edges: [],
  };

  // 默认值生成（select 无 defaultValue 时自动取首项）
  const defaults = buildDefaultInputs(sop);
  assert.equal(defaults.topic, '');
  assert.equal(defaults.ratio, '16:9 横屏高清');
  assert.equal(defaults.durationSec, '30 秒');

  // 必填项缺失拦截
  const failCheck = validateSopFormInputs(sop, { topic: '  ', ratio: '9:16 竖屏' });
  assert.equal(failCheck.ok, false);
  assert.deepEqual(failCheck.missingLabels, ['视频主题', '目标人群']);
  assert.match(failCheck.errorMessage, /视频主题/);
  assert.match(failCheck.errorMessage, /目标人群/);

  // 补齐必填项通过校验
  const passCheck = validateSopFormInputs(sop, { topic: '关爱独居老人', audience: '社区志愿者' });
  assert.equal(passCheck.ok, true);
  assert.equal(passCheck.errorMessage, '');

  // 草稿合并回填：保留有效草稿、过滤已删旧字段、保留新字段默认值
  const merged = mergeSopDraftInputs(sop, {
    topic: '上次未发完的草稿主题',
    ratio: '9:16 竖屏',
    obsoleteLegacyKey: '不应带入的旧字段',
  });
  assert.equal(merged.topic, '上次未发完的草稿主题');
  assert.equal(merged.ratio, '9:16 竖屏');
  assert.equal(merged.durationSec, '30 秒');
  assert.equal(Object.prototype.hasOwnProperty.call(merged, 'obsoleteLegacyKey'), false);
});

test('3. 分镜级子进度上报（如第 2/4 镜生成中）与运行态 progressSummary 精确归约', async () => {
  const tmpDir = makeTmpDir('progress');
  const shots = Array.from({ length: 4 }, (_, i) => ({
    shotNo: i + 1,
    durationSec: 2,
    visualPrompt: `镜 ${i + 1} 城市清晨微光`,
    narration: `第 ${i + 1} 句简短旁白。`,
  }));

  const sop = {
    schemaVersion: '1.0',
    meta: { id: 'progress-demo-sop', name: '分镜进度演示流程' },
    inputs: [{ key: 'topic', label: '主题', type: 'text' }],
    nodes: [
      { id: 'n_img', title: '01 分镜画面', kind: 'image', slot: 'image', outputSchema: [{ key: 'visualFrames', type: 'array' }] },
      { id: 'n_vid', title: '02 动态视频', kind: 'video', slot: 'video', outputSchema: [{ key: 'videoClips', type: 'array' }] },
    ],
    edges: [flow('n_img', 'n_vid')],
  };

  const events = [];
  let sessionMap = {};
  const runToSession = new Map([['run_prog_1', 'chat_prog']]);

  try {
    const run = runner.startWorkflowRun({
      runId: 'run_prog_1',
      sessionId: 'chat_prog',
      sop,
      inputs: { topic: '进度追踪' },
      initialContext: { n_script: { shots } },
      outputBaseDir: tmpDir,
      imageGenerator: async ({ outPath }) => {
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, Buffer.from([137, 80, 78, 71, 1, 2, 3]));
        return { filePath: outPath, isPlaceholder: false };
      },
      videoGenerator: async ({ outMp4Path }) => {
        fs.mkdirSync(path.dirname(outMp4Path), { recursive: true });
        fs.writeFileSync(outMp4Path, Buffer.alloc(1024));
        return { videoPath: outMp4Path, durationSec: 2 };
      },
      onEvent: (ev) => {
        events.push(ev);
        sessionMap = reduceWorkflowSessionState(sessionMap, ev, {
          runToSessionMap: runToSession,
          activeSessionId: 'chat_prog',
          runMeta: { sop, sopId: sop.meta.id, sopName: sop.meta.name },
        });
        // 在第 2/4 镜视频生成中时，实时校验中间态
        if (ev.type === 'node:progress' && ev.nodeId === 'n_vid' && ev.current === 2) {
          const cur = sessionMap.chat_prog;
          assert.equal(cur.nodeProgress.n_vid.current, 2);
          assert.equal(cur.nodeProgress.n_vid.total, 4);
          assert.equal(cur.nodeProgress.n_vid.label, '第 2/4 镜生成中');
          assert.equal(cur.activeProgress.label, '第 2/4 镜生成中');
          const summary = buildRunProgressSummary(cur, sop);
          assert.equal(summary.completedCount, 1);
          assert.equal(summary.totalCount, 2);
          assert.equal(summary.stepText, '1/2 步');
          assert.equal(summary.isRunning, true);
        }
      },
    });

    const res = await run.promise;
    assert.equal(res.ok, true, res.error || '');

    const imgProg = events.filter((e) => e.type === 'node:progress' && e.nodeId === 'n_img');
    const vidProg = events.filter((e) => e.type === 'node:progress' && e.nodeId === 'n_vid');
    assert.equal(imgProg.length, 4, '4 镜生图应发出 4 条分镜级子进度事件');
    assert.equal(vidProg.length, 4, '4 镜视频应发出 4 条分镜级子进度事件');
    assert.equal(vidProg[1].label, '第 2/4 镜生成中');
    assert.equal(vidProg[1].sopId, 'progress-demo-sop');
    assert.equal(vidProg[3].percent, 100);

    const finalSummary = buildRunProgressSummary(sessionMap.chat_prog, sop);
    assert.equal(finalSummary.status, 'completed');
    assert.equal(finalSummary.completedCount, 2);
    assert.equal(finalSummary.totalCount, 2);
    assert.equal(finalSummary.activeProgress, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('4. 人工审核卡点暂停 -> 填写修改意见打回重跑上游 -> 放行继续完成', async () => {
  const tmpDir = makeTmpDir('review-loop');
  const receivedPrompts = [];
  let llmCallCount = 0;

  const mockLlm = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const parsed = JSON.parse(body);
      llmCallCount += 1;
      receivedPrompts.push((parsed.messages || []).map((m) => m.content).join('\n'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const draft = llmCallCount === 1
        ? { title: '初版标题', summary: '第一版口播稿' }
        : { title: '修订终版标题', summary: '已按审核意见强化克制日常感与45秒节奏' };
      res.end(JSON.stringify({
        model: parsed.model,
        choices: [{ message: { content: JSON.stringify(draft) } }],
      }));
    });
  });

  await new Promise((r) => mockLlm.listen(0, '127.0.0.1', r));
  try {
    const sop = {
      schemaVersion: '1.0',
      meta: { id: 'review-loop-sop', name: '审校打回闭环测试' },
      inputs: [{ key: 'topic', label: '主题', type: 'text' }],
      nodes: [
        {
          id: 'n1_script',
          title: '01 撰写脚本',
          kind: 'llm',
          slot: 'llm',
          systemPrompt: '为「{{inputs.topic}}」写简短脚本。',
          outputSchema: [{ key: 'title', type: 'string' }, { key: 'summary', type: 'string' }],
        },
        {
          id: 'n2_review',
          title: '02 人工审核卡点',
          kind: 'review',
          slot: 'none',
          requiresReview: true,
          outputSchema: [{ key: 'title', type: 'string' }, { key: 'summary', type: 'string' }],
        },
        {
          id: 'n3_done',
          title: '03 最终确认整理',
          kind: 'input',
          slot: 'none',
          outputSchema: [{ key: 'summary', type: 'string' }],
        },
      ],
      edges: [
        flow('n1_script', 'n2_review'),
        flow('n2_review', 'n3_done'),
        { id: 'e_rej', source: 'n2_review', target: 'n1_script', edgeType: 'reject', label: '退回重写', maxRetries: 3 },
      ],
    };

    const events = [];
    let reviewCount = 0;
    const run = runner.startWorkflowRun({
      runId: 'run_review_loop',
      sessionId: 'chat_review',
      sop,
      inputs: { topic: '社区节能提醒' },
      providerConfig: {
        baseUrl: `http://127.0.0.1:${mockLlm.address().port}/v1`,
        apiKey: 'sk-test',
        llmModel: 'mock-llm',
        apiProtocol: 'openai_chat',
      },
      outputBaseDir: tmpDir,
      onEvent: (ev) => {
        events.push(ev);
        if (ev.type === 'node:waiting_review') {
          reviewCount += 1;
          if (reviewCount === 1) {
            // 第一次：填写修改意见打回重跑上游
            setImmediate(() => {
              run.resumeReview({
                __rejected: true,
                targetNodeId: 'n1_script',
                reviewNote: '请强化克制日常感，并扩展到 45 秒节奏',
              }, 'n2_review');
            });
          } else {
            // 第二次：审核通过并微调放行
            setImmediate(() => {
              run.resumeReview({
                ...ev.output,
                approvedBy: '制片负责人',
              }, 'n2_review');
            });
          }
        }
      },
    });

    const res = await run.promise;
    assert.equal(res.ok, true, res.error || '');
    assert.equal(reviewCount, 2, '应暂停两次审核卡点（先打回、后放行）');
    assert.equal(llmCallCount, 2, '打回后应重新调用上游 LLM 节点');
    assert.ok(receivedPrompts[1].includes('强化克制日常感'), '二次调用上游 LLM 必须带上审核修改意见');
    assert.ok(receivedPrompts[1].includes('第一版口播稿'), '二次调用上游 LLM 必须带上上一版被退回原稿');
    assert.equal(events.filter((e) => e.type === 'node:rejected_loop').length, 1);
    assert.equal(res.context.n2_review.title, '修订终版标题');
    assert.equal(res.context.n2_review.approvedBy, '制片负责人');
  } finally {
    mockLlm.closeAllConnections();
    await new Promise((r) => mockLlm.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('5A. 401/403/配额耗尽/断网/NO_VIDEO_MODEL 快速止损（绝不傻等 10 轮重试）并透出 errorCode 与可读中文错误', async () => {
  const tmpDir = makeTmpDir('fast-stop');
  const cases = [
    {
      name: '401 鉴权失败',
      throwFn: () => { const e = new Error('Unauthorized (HTTP 401)'); e.httpStatus = 401; return e; },
      expectedCode: 'AUTH_401',
      expectedCategory: 'auth',
    },
    {
      name: '403 权限不足',
      throwFn: () => { const e = new Error('Forbidden (HTTP 403)'); e.httpStatus = 403; return e; },
      expectedCode: 'AUTH_403',
      expectedCategory: 'auth',
    },
    {
      name: '配额耗尽 / free-limit',
      throwFn: () => { const e = new Error('free-limit reached: quota exceeded'); e.httpStatus = 429; return e; },
      expectedCode: 'QUOTA_EXCEEDED',
      expectedCategory: 'quota',
    },
    {
      name: '断网 / DNS 不可达',
      throwFn: () => { const e = new Error('fetch failed: ENOTFOUND api.example.com'); e.code = 'ENOTFOUND'; return e; },
      expectedCode: 'NETWORK_ERROR',
      expectedCategory: 'network',
    },
  ];

  try {
    for (const tc of cases) {
      let attempts = 0;
      const events = [];
      const sop = {
        schemaVersion: '1.0',
        meta: { id: 'fast-stop-sop', name: tc.name },
        inputs: [{ key: 'topic', label: '主题', type: 'text' }],
        nodes: [
          {
            id: 'n_vid',
            title: '01 视频生成',
            kind: 'video',
            slot: 'video',
            failurePolicy: { retryCount: 10, onFailure: 'stop' },
          },
        ],
        edges: [],
      };

      const run = runner.startWorkflowRun({
        runId: `run_fast_${tc.expectedCode}`,
        sessionId: 'chat_fast',
        sop,
        inputs: { topic: '止损验证' },
        initialContext: { n_s: { shots: [{ shotNo: 1, durationSec: 3, visualPrompt: '雨后街道' }] } },
        outputBaseDir: tmpDir,
        videoGenerator: async () => {
          attempts += 1;
          throw tc.throwFn();
        },
        onEvent: (ev) => events.push(ev),
      });

      const res = await run.promise;
      assert.equal(res.ok, false, `${tc.name} 应返回失败`);
      assert.equal(attempts, 1, `${tc.name} 必须立即止损，只执行 1 次，绝不重试 10 轮`);
      assert.equal(events.filter((e) => e.type === 'node_retrying').length, 0);
      assert.equal(res.errorCode, tc.expectedCode);
      assert.equal(res.errorCategory, tc.expectedCategory);
      assert.equal(res.fastStopped, true);
      assert.match(res.error, /[\u4e00-\u9fa5]/, `${tc.name} 必须输出可读中文错误`);

      const errEv = events.find((e) => e.type === 'node:error');
      assert.equal(errEv?.errorCode, tc.expectedCode);
    }

    // 单独验证 NO_VIDEO_MODEL 同样在 retryCount=10 下 0 次重试快速止损
    const noVidEvents = [];
    const noVidRun = runner.startWorkflowRun({
      runId: 'run_fast_novid',
      sessionId: 'chat_fast',
      sop: {
        schemaVersion: '1.0',
        meta: { id: 'fast-novid', name: '无视频模型止损' },
        inputs: [{ key: 'topic', label: '主题', type: 'text' }],
        nodes: [{ id: 'n_vid', title: '01 视频节点', kind: 'video', slot: 'video', failurePolicy: { retryCount: 10, onFailure: 'stop' } }],
        edges: [],
      },
      inputs: { topic: '测试' },
      initialContext: { n_s: { shots: [{ shotNo: 1, durationSec: 3, visualPrompt: '清晨' }] } },
      providerConfig: {},
      outputBaseDir: tmpDir,
      onEvent: (ev) => noVidEvents.push(ev),
    });
    const noVidRes = await noVidRun.promise;
    assert.equal(noVidRes.ok, false);
    assert.equal(noVidRes.errorCode, 'NO_VIDEO_MODEL');
    assert.equal(noVidRes.fastStopped, true);
    assert.equal(noVidEvents.filter((e) => e.type === 'node_retrying').length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('5B. NO_VIDEO_MODEL 触发错误恢复三路径全通：原地重试 / 本机动态预演继续 / 跳过继续（含真 FFmpeg 合成 MP4）', async (t) => {
  const ff = requireFfmpeg(t);
  if (!ff) return;

  const tmpDir = makeTmpDir('recovery-3paths');
  const sop = {
    schemaVersion: '1.0',
    meta: { id: 'recovery-3path-sop', name: '错误恢复三路径测试' },
    inputs: [{ key: 'topic', label: '主题', type: 'text' }],
    nodes: [
      { id: 'n1_script', title: '01 生成分镜', kind: 'input', slot: 'none', outputSchema: [{ key: 'shots', type: 'array' }] },
      { id: 'n2_video', title: '02 动态视频', kind: 'video', slot: 'video', outputSchema: [{ key: 'videoClips', type: 'array' }] },
      { id: 'n3_compose', title: '03 成片合成', kind: 'compose', slot: 'none', outputSchema: [{ key: 'mp4Path', type: 'string' }] },
    ],
    edges: [flow('n1_script', 'n2_video'), flow('n2_video', 'n3_compose')],
  };

  const baseShots = [
    { shotNo: 1, durationSec: 2, visualPrompt: '阳光照在社区公告栏上', narration: '绿色出行，从每天少开一公里开始。' },
    { shotNo: 2, durationSec: 2, visualPrompt: '自行车穿过林荫道', narration: '让城市的清晨更安静。' },
  ];

  try {
    // 第 0 步：未配置视频模型，停在 n2_video 抛出 NO_VIDEO_MODEL，上游已完结产出完整保留
    let sessionMap = {};
    const run0 = runner.startWorkflowRun({
      runId: 'run_rec_0',
      sessionId: 'chat_rec',
      sop,
      inputs: { topic: '绿色出行' },
      initialContext: { n1_script: { shots: baseShots } },
      startFromNodeId: 'n2_video',
      providerConfig: {},
      ffmpegInfo: ff,
      outputBaseDir: tmpDir,
      onEvent: (ev) => {
        sessionMap = reduceWorkflowSessionState(sessionMap, ev, {
          activeSessionId: 'chat_rec',
          runMeta: { sop, sopId: sop.meta.id, sopName: sop.meta.name },
        });
      },
    });
    const res0 = await run0.promise;
    assert.equal(res0.ok, false);
    assert.equal(res0.errorCode, 'NO_VIDEO_MODEL');
    assert.equal(res0.failedNodeId, 'n2_video');
    assert.equal(sessionMap.chat_rec.status, 'error');
    assert.equal(sessionMap.chat_rec.errorCode, 'NO_VIDEO_MODEL');
    assert.equal(sessionMap.chat_rec.failedNodeId, 'n2_video');

    // 路径 1：一键原地重试失败节点（forceLocal: false，假设此时模型/生成器已恢复）
    let retryVideoCalls = 0;
    const runRetry = runner.startWorkflowRun({
      runId: 'run_rec_retry',
      sessionId: 'chat_rec',
      sop,
      inputs: { topic: '绿色出行' },
      startFromNodeId: 'n2_video',
      initialContext: { n1_script: { shots: baseShots } },
      forceLocalNodeIds: [],
      ffmpegInfo: ff,
      outputBaseDir: tmpDir,
      videoGenerator: async ({ outMp4Path }) => {
        retryVideoCalls += 1;
        // 复用本地 FFmpeg 生成极短合法视频切片，保证下游真合成不报错
        const { execFileSync } = require('node:child_process');
        fs.mkdirSync(path.dirname(outMp4Path), { recursive: true });
        execFileSync(ff.ffmpegPath, [
          '-y', '-f', 'lavfi', '-i', 'color=c=0x2c6e69:s=640x360:d=1.2',
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', outMp4Path,
        ], { stdio: 'ignore' });
        return { videoPath: outMp4Path, durationSec: 1.2 };
      },
    });
    const resRetry = await runRetry.promise;
    assert.equal(resRetry.ok, true, resRetry.error || '');
    assert.equal(retryVideoCalls, 2, '原地重试应逐镜调用视频生成器 2 次');
    assert.ok(fs.existsSync(resRetry.context.n3_compose.mp4Path));
    assert.ok(fs.statSync(resRetry.context.n3_compose.mp4Path).size > 20000);

    // 路径 2：改用本机动态预演/保底引擎继续（forceLocalNodeIds: ['n2_video'], skipVideoFallback: true）
    // 即使同时存在报错的外部 videoGenerator，也必须直接走本机动态预演保底不调外部生成器
    let badGeneratorCalled = 0;
    const runFallback = runner.startWorkflowRun({
      runId: 'run_rec_fallback',
      sessionId: 'chat_rec',
      sop,
      inputs: { topic: '绿色出行' },
      startFromNodeId: 'n2_video',
      initialContext: { n1_script: { shots: baseShots } },
      forceLocalNodeIds: ['n2_video'],
      skipVideoFallback: true,
      ffmpegInfo: ff,
      outputBaseDir: tmpDir,
      videoGenerator: async () => {
        badGeneratorCalled += 1;
        throw new Error('不应调用外部视频生成器');
      },
    });
    const resFallback = await runFallback.promise;
    assert.equal(resFallback.ok, true, resFallback.error || '');
    assert.equal(badGeneratorCalled, 0, '启用本机动态预演保底时绝不能再次调用报错的外部视频生成器');
    assert.equal(resFallback.context.n2_video.skippedVideoGen, true);
    assert.equal(resFallback.context.n2_video.fallbackMode, 'local_storyboard_motion');
    assert.ok(fs.existsSync(resFallback.context.n3_compose.mp4Path), '本机动态预演必须真实产出 1080P MP4');
    assert.ok(fs.statSync(resFallback.context.n3_compose.mp4Path).size > 20000);

    // 路径 3：跳过当前失败节点继续后续节点（skipNodeIds: ['n2_video'], skipFailedNode: true）
    const skipEvents = [];
    const runSkip = runner.startWorkflowRun({
      runId: 'run_rec_skip',
      sessionId: 'chat_rec',
      sop,
      inputs: { topic: '绿色出行' },
      startFromNodeId: 'n2_video',
      initialContext: { n1_script: { shots: baseShots } },
      skipNodeIds: ['n2_video'],
      skipFailedNode: true,
      ffmpegInfo: ff,
      outputBaseDir: tmpDir,
      onEvent: (ev) => skipEvents.push(ev),
    });
    const resSkip = await runSkip.promise;
    assert.equal(resSkip.ok, true, resSkip.error || '');
    assert.equal(resSkip.context.n2_video._skipped, true);
    assert.equal(resSkip.context.n2_video.skippedByUser, true);
    assert.equal(skipEvents.some((e) => e.type === 'node:skipped' && e.nodeId === 'n2_video'), true);
    assert.ok(fs.existsSync(resSkip.context.n3_compose.mp4Path), '跳过视频节点后下游 compose 必须不崩并产出真实 MP4');
    assert.ok(fs.statSync(resSkip.context.n3_compose.mp4Path).size > 20000);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('6. 后台运行关窗不丢状态、侧栏 SOP 运行徽标汇总与多会话严格隔离', () => {
  const sopAlpha = {
    meta: { id: 'sop-alpha', name: '公益短片 SOP' },
    nodes: [
      { id: 'a1', title: '01 剧本', kind: 'llm' },
      { id: 'a2', title: '02 分镜图', kind: 'image' },
      { id: 'a3', title: '03 视频', kind: 'video' },
      { id: 'a4', title: '04 合成', kind: 'compose' },
    ],
  };
  const sopBeta = {
    meta: { id: 'sop-beta', name: '产品宣传 SOP' },
    nodes: [
      { id: 'b1', title: '01 提纲', kind: 'llm' },
      { id: 'b2', title: '02 成片', kind: 'compose' },
    ],
  };
  const workflowItems = [
    { filePath: '/workflows/sop-alpha.sop.json', sop: sopAlpha },
    { filePath: '/workflows/sop-beta.sop.json', sop: sopBeta },
  ];

  const runToSession = new Map([
    ['run_alpha', 'chat_A'],
    ['run_beta', 'chat_B'],
  ]);

  let map = {};

  // 会话 A 启动 sop-alpha，随后用户关闭表单窗并切换前台到会话 B（activeSessionId = 'chat_B'）
  map = reduceWorkflowSessionState(map, {
    type: 'run:started',
    runId: 'run_alpha',
    sessionId: 'chat_A',
    sopId: 'sop-alpha',
    sopName: '公益短片 SOP',
    totalSteps: 4,
    totalNodes: 4,
    nodeIds: ['a1', 'a2', 'a3', 'a4'],
  }, { runToSessionMap: runToSession, activeSessionId: 'chat_B', runMeta: { sop: sopAlpha, sopId: 'sop-alpha', sopName: '公益短片 SOP' } });

  map = reduceWorkflowSessionState(map, {
    type: 'node:done',
    runId: 'run_alpha',
    sessionId: 'chat_A',
    nodeId: 'a1',
    nodeTitle: '01 剧本',
    output: { shots: [] },
  }, { runToSessionMap: runToSession, activeSessionId: 'chat_B', runMeta: { sop: sopAlpha } });

  map = reduceWorkflowSessionState(map, {
    type: 'node:running',
    runId: 'run_alpha',
    sessionId: 'chat_A',
    nodeId: 'a2',
    nodeTitle: '02 分镜图',
  }, { runToSessionMap: runToSession, activeSessionId: 'chat_B', runMeta: { sop: sopAlpha } });

  map = reduceWorkflowSessionState(map, {
    type: 'node:progress',
    runId: 'run_alpha',
    sessionId: 'chat_A',
    sopId: 'sop-alpha',
    nodeId: 'a2',
    nodeTitle: '02 分镜图',
    current: 3,
    total: 6,
    percent: 50,
    stage: 'image',
    label: '第 3/6 镜生成中',
  }, { runToSessionMap: runToSession, activeSessionId: 'chat_B', runMeta: { sop: sopAlpha } });

  // 同时前台会话 B 运行 sop-beta 并报错
  map = reduceWorkflowSessionState(map, {
    type: 'run:started',
    runId: 'run_beta',
    sessionId: 'chat_B',
    sopId: 'sop-beta',
    sopName: '产品宣传 SOP',
    totalSteps: 2,
    totalNodes: 2,
    nodeIds: ['b1', 'b2'],
  }, { runToSessionMap: runToSession, activeSessionId: 'chat_B', runMeta: { sop: sopBeta, sopId: 'sop-beta', sopName: '产品宣传 SOP' } });

  map = reduceWorkflowSessionState(map, {
    type: 'node:error',
    runId: 'run_beta',
    sessionId: 'chat_B',
    nodeId: 'b1',
    nodeTitle: '01 提纲',
    error: '模型鉴权失败（HTTP 401）',
    errorCode: 'AUTH_401',
    errorCategory: 'auth',
  }, { runToSessionMap: runToSession, activeSessionId: 'chat_B', runMeta: { sop: sopBeta } });

  // 严格隔离校验：A 的子进度与状态不受 B 报错影响，B 不含 A 的进度
  assert.equal(map.chat_A.status, 'running');
  assert.equal(map.chat_A.sopId, 'sop-alpha');
  assert.equal(map.chat_A.completedCount, 1);
  assert.equal(map.chat_A.totalCount, 4);
  assert.equal(map.chat_A.activeProgress.label, '第 3/6 镜生成中');
  assert.equal(map.chat_A.errorCode, '');

  assert.equal(map.chat_B.status, 'error');
  assert.equal(map.chat_B.sopId, 'sop-beta');
  assert.equal(map.chat_B.errorCode, 'AUTH_401');
  assert.equal(map.chat_B.activeProgress, null);

  // 侧栏运行徽标映射校验：关窗后台跑的 sop-alpha 暴露完整进度与 sessionId 供随时点回
  const bySop = collectRunningRunsBySopId(map, workflowItems);
  assert.ok(bySop['sop-alpha'], '后台运行中的 SOP 必须出现在侧栏运行映射中');
  assert.equal(bySop['sop-alpha'].sessionId, 'chat_A');
  assert.equal(bySop['sop-alpha'].sopPath, '/workflows/sop-alpha.sop.json');
  assert.equal(bySop['sop-alpha'].isRunning, true);
  assert.equal(bySop['sop-alpha'].shortStepText, '1/4');
  assert.equal(bySop['sop-alpha'].activeProgress.label, '第 3/6 镜生成中');

  assert.ok(bySop['sop-beta'], '报错待恢复的 SOP 也应记录于映射中');
  assert.equal(bySop['sop-beta'].errorCode, 'AUTH_401');

  // 后台会话 A 完成后，自动标记 unreadCompleted = true 且保留完整成果，切回不丢
  map = reduceWorkflowSessionState(map, {
    type: 'node:done',
    runId: 'run_alpha',
    sessionId: 'chat_A',
    nodeId: 'a2',
    output: { ok: true },
  }, { runToSessionMap: runToSession, activeSessionId: 'chat_B', runMeta: { sop: sopAlpha } });
  map = reduceWorkflowSessionState(map, {
    type: 'node:done',
    runId: 'run_alpha',
    sessionId: 'chat_A',
    nodeId: 'a3',
    output: { ok: true },
  }, { runToSessionMap: runToSession, activeSessionId: 'chat_B', runMeta: { sop: sopAlpha } });
  map = reduceWorkflowSessionState(map, {
    type: 'node:done',
    runId: 'run_alpha',
    sessionId: 'chat_A',
    nodeId: 'a4',
    output: { mp4Path: '/tmp/final.mp4' },
  }, { runToSessionMap: runToSession, activeSessionId: 'chat_B', runMeta: { sop: sopAlpha } });
  map = reduceWorkflowSessionState(map, {
    type: 'run:completed',
    runId: 'run_alpha',
    sessionId: 'chat_A',
  }, { runToSessionMap: runToSession, activeSessionId: 'chat_B', runMeta: { sop: sopAlpha } });

  assert.equal(map.chat_A.status, 'completed');
  assert.equal(map.chat_A.completedCount, 4);
  assert.equal(map.chat_A.totalCount, 4);
  assert.equal(map.chat_A.unreadCompleted, true);
  assert.equal(map.chat_A.nodeOutputs.a4.mp4Path, '/tmp/final.mp4');
});

test('SF-07 切片卡 3：无表单项 SOP 允许直接校检放行，必填空白或纯空格拦截返回精确缺失字段', () => {
  const noInputSop = {
    schemaVersion: '1.0',
    meta: { id: 'sop-zero-input', name: '零参数模板' },
    inputs: [],
    nodes: [{ id: 'n1', title: '写作', kind: 'llm' }],
    edges: [],
  };
  assert.deepEqual(buildDefaultInputs(noInputSop), {});
  const okRes = validateSopFormInputs(noInputSop, {});
  assert.equal(okRes.ok, true);
  assert.deepEqual(okRes.missingFields, []);
  assert.deepEqual(okRes.missingLabels, []);

  const requiredSop = {
    schemaVersion: '1.0',
    meta: { id: 'sop-req-blank', name: '带必填表单模板' },
    inputs: [
      { key: 'brand', label: '品牌名称', type: 'text', required: true },
      { key: 'script', label: '脚本正片', type: 'textarea', required: true },
      { key: 'optNote', label: '补充说明', type: 'text', required: false },
    ],
    nodes: [{ id: 'n1', title: '写作', kind: 'llm' }],
    edges: [],
  };
  const failRes = validateSopFormInputs(requiredSop, {
    brand: '造物团队',
    script: '   \n\t  ',
  });
  assert.equal(failRes.ok, false);
  assert.deepEqual(failRes.missingFields, [{ key: 'script', label: '脚本正片' }]);
  assert.deepEqual(failRes.missingLabels, ['脚本正片']);
});

test('SF-08 切片卡 3：SOP 执行节点遇 HTTP 402 余额不足在重试配置下 1 次立即止损且密钥脱敏', async () => {
  const tmpOut = makeTmpDir('402-stop');
  try {
    const sop402 = {
      schemaVersion: '1.0',
      meta: { id: 'sop-402-stop', name: '402 止损流程' },
      inputs: [{ key: 'topic', label: '主题', type: 'text', required: true }],
      nodes: [
        {
          id: 'n_llm',
          title: '创意策划',
          kind: 'llm',
          slot: 'llm',
          systemPrompt: '围绕 {{inputs.topic}} 输出 JSON',
          failurePolicy: { mode: 'pause', retryCount: 5, retryDelayMs: 10 },
        },
      ],
      edges: [],
    };
    let fetchCalls = 0;
    const events = [];
    const wrappedRun = runner.startWorkflowRun({
      sop: sop402,
      inputs: { topic: '环保主题' },
      projectId: 'proj_test',
      projectOutDir: tmpOut,
      providerConfig: {
        baseUrl: 'https://api.example.invalid/v1',
        apiKey: 'sk-sopsecret11223344',
        llmModel: 'mock-llm',
        apiProtocol: 'auto',
      },
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response(
          JSON.stringify({ error: { message: '账户余额不足 (insufficient_balance) Bearer sk-sopsecret11223344' } }),
          { status: 402, headers: { 'Content-Type': 'application/json' } },
        );
      },
      onEvent: (ev) => events.push(ev),
    });

    await wrappedRun.promise;
    assert.equal(fetchCalls, 1, `SOP 节点遇 402 必须仅请求 1 次立即止损，实际=${fetchCalls}`);
    const errEv = events.find((e) => e.type === 'node:error');
    assert.ok(errEv, '必须推送 node:error 结构化事件');
    assert.equal(errEv.errorCode, 'QUOTA_EXCEEDED');
    assert.equal(errEv.errorCategory, 'quota');
    assert.doesNotMatch(JSON.stringify(events), /sk-sopsecret11223344/, 'SOP 事件日志绝不可暴露明文 API Key');
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});
