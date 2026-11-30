'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const runner = require('../electron/services/workflow-runner.cjs');
const { safeInterpolate, safeResolveNodeInputs } = require('../electron/services/node-executors.cjs');

const makeTmpDir = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `zaowu-redo-${name}-`));
const flow = (source, target) => ({ id: `e_${source}_${target}`, source, target, edgeType: 'flow' });

test('U303：6 镜确认 4 镜后重跑，仅调用 2 次生成器并保持全部 6 镜顺序与状态完整', async () => {
  const tmpDir = makeTmpDir('u303-6shots');
  const existingDir = path.join(tmpDir, 'approved');
  fs.mkdirSync(existingDir, { recursive: true });

  const shots = Array.from({ length: 6 }, (_, i) => ({
    shotNo: i + 1,
    durationSec: 4,
    visualPrompt: `第 ${i + 1} 镜原始画面描述`,
    narration: `第 ${i + 1} 镜旁白。`,
  }));

  // 预先准备 4 个已确认的镜头文件（索引 0, 1, 3, 5）；仅索引 2 与 4 需要重做
  const approvedIndices = [0, 1, 3, 5];
  const approvedShotAssets = approvedIndices.map((idx) => {
    const fp = path.join(existingDir, `approved-shot-${idx + 1}.png`);
    fs.writeFileSync(fp, Buffer.from([137, 80, 78, 71, idx + 1]));
    return {
      shotIndex: idx,
      shotNo: idx + 1,
      filePath: fp,
      status: 'approved',
      prompt: `已确认提示词 ${idx + 1}`,
      isPlaceholder: false,
    };
  });

  const sop = {
    schemaVersion: '1.0',
    meta: { id: 'test-shot-redo', name: '逐镜确认重做测试' },
    inputs: [{ key: 'topic', label: '主题', type: 'text' }],
    nodes: [
      {
        id: 'n_img',
        title: '01 逐镜生图',
        kind: 'image',
        slot: 'image',
        inputMapping: [{ key: 'shots', source: '{{n_script.shots}}' }],
        outputSchema: [{ key: 'visualFrames', type: 'array' }, { key: 'shotAssets', type: 'array' }],
      },
    ],
    edges: [],
  };

  const generatedIndices = [];
  const generatedPrompts = new Map();

  try {
    const run = runner.startWorkflowRun({
      runId: 'run_redo_6',
      sop,
      inputs: { topic: '逐镜重做验证' },
      initialContext: { n_script: { shots } },
      approvedShotAssets,
      redoShots: [{ shotIndex: 2, note: '光线改成暖黄逆光' }, { shotIndex: 4, note: '镜头拉近至特写' }],
      outputBaseDir: tmpDir,
      imageGenerator: async ({ shotIndex, prompt, outPath }) => {
        generatedIndices.push(shotIndex);
        generatedPrompts.set(shotIndex, prompt);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, Buffer.from([137, 80, 78, 71, 99, shotIndex]));
        return { filePath: outPath, isPlaceholder: false };
      },
    });

    const res = await run.promise;
    assert.equal(res.ok, true, res.error || '');
    assert.deepEqual(generatedIndices, [2, 4], '6 镜确认 4 镜后重跑，应仅调用 2 次生成器（索引 2 和 4）');
    assert.ok(generatedPrompts.get(2).includes('暖黄逆光'), '重做镜头应带上修改要求');
    assert.ok(generatedPrompts.get(4).includes('拉近至特写'));

    const out = res.context.n_img;
    assert.equal(out.shotAssets.length, 6, '最终仍应输出完整的 6 镜 shotAssets');
    assert.equal(out.visualFrames.length, 6, '兼容字段 visualFrames 仍应保留 6 镜');
    for (const idx of approvedIndices) {
      assert.equal(out.shotAssets[idx].status, 'approved');
      assert.equal(out.shotAssets[idx].filePath, approvedShotAssets.find((a) => a.shotIndex === idx).filePath);
    }
    assert.equal(out.shotAssets[2].status, 'generated');
    assert.equal(out.shotAssets[4].status, 'generated');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CV12：failurePolicy 自动重试（发 node_retrying）、失败跳过继续、locked 复用非占位输出', async () => {
  const tmpDir = makeTmpDir('cv12');

  // 1. retryCount=2：前两次失败，第三次成功，发出 2 次 node_retrying 事件
  const retrySop = {
    schemaVersion: '1.0',
    meta: { id: 'test-cv12-retry', name: '重试策略测试' },
    inputs: [{ key: 'topic', label: '主题', type: 'text' }],
    nodes: [
      {
        id: 'n_flaky',
        title: '01 易抖动视频节点',
        kind: 'video',
        slot: 'video',
        failurePolicy: { retryCount: 2, onFailure: 'stop' },
        outputSchema: [{ key: 'videoClips', type: 'array' }],
      },
    ],
    edges: [],
  };

  let flakyAttempts = 0;
  const retryEvents = [];
  try {
    const retryRun = runner.startWorkflowRun({
      runId: 'run_cv12_retry',
      sop: retrySop,
      inputs: { topic: '重试测试' },
      initialContext: { n_s: { shots: [{ shotNo: 1, durationSec: 3, visualPrompt: '雨夜' }] } },
      outputBaseDir: tmpDir,
      videoGenerator: async ({ outMp4Path }) => {
        flakyAttempts += 1;
        if (flakyAttempts <= 2) {
          throw new Error(`模拟第 ${flakyAttempts} 次网关抖动`);
        }
        fs.mkdirSync(path.dirname(outMp4Path), { recursive: true });
        fs.writeFileSync(outMp4Path, Buffer.alloc(1024));
        return { videoPath: outMp4Path };
      },
      onEvent: (ev) => retryEvents.push(ev),
    });
    const retryRes = await retryRun.promise;
    assert.equal(retryRes.ok, true, retryRes.error || '');
    assert.equal(flakyAttempts, 3, 'retryCount=2 应总共尝试 3 次并在第 3 次成功');
    const retryingList = retryEvents.filter((e) => e.type === 'node_retrying');
    assert.equal(retryingList.length, 2, '应发出 2 次 node_retrying 事件');
    assert.equal(retryingList[0].attempt, 1);
    assert.equal(retryingList[1].attempt, 2);

    // 2. onFailure='skip'：失败后跳过该节点并继续执行后续节点
    const skipSop = {
      schemaVersion: '1.0',
      meta: { id: 'test-cv12-skip', name: '跳过策略测试' },
      inputs: [{ key: 'topic', label: '主题', type: 'text' }],
      nodes: [
        {
          id: 'n_fail_skip',
          title: '01 可跳过视频节点',
          kind: 'video',
          slot: 'video',
          failurePolicy: { retryCount: 1, onFailure: 'skip' },
          outputSchema: [{ key: 'videoClips', type: 'array' }],
        },
        {
          id: 'n_after',
          title: '02 后续整理节点',
          kind: 'input',
          slot: 'none',
          outputSchema: [{ key: 'summary', type: 'string' }],
        },
      ],
      edges: [flow('n_fail_skip', 'n_after')],
    };
    const skipEvents = [];
    const skipRun = runner.startWorkflowRun({
      runId: 'run_cv12_skip',
      sop: skipSop,
      inputs: { topic: '跳过继续' },
      initialContext: { n_s: { shots: [{ shotNo: 1, durationSec: 3, visualPrompt: '雨夜' }] } },
      providerConfig: {}, // 未配视频模型会抛 NO_VIDEO_MODEL
      outputBaseDir: tmpDir,
      onEvent: (ev) => skipEvents.push(ev),
    });
    const skipRes = await skipRun.promise;
    assert.equal(skipRes.ok, true, 'onFailure=skip 时整条流水线必须继续跑完');
    assert.equal(skipEvents.filter((e) => e.type === 'node_retrying').length, 1);
    assert.equal(skipRes.context.n_fail_skip._skipped, true);
    assert.equal(skipRes.context.n_fail_skip._placeholder, true);
    assert.ok(skipRes.context.n_after && skipRes.context.n_after.summary, '下游节点必须正常执行');

    // 3. node.locked=true：已有非占位输出时跳过重跑复用；若是占位输出（_placeholder: true）则不跳过、照常重跑
    const lockedSop = {
      schemaVersion: '1.0',
      meta: { id: 'test-cv12-locked', name: '锁定节点复用测试' },
      inputs: [{ key: 'topic', label: '主题', type: 'text' }],
      nodes: [
        { id: 'n_locked_real', title: '01 已锁定真实产物', kind: 'image', slot: 'image', locked: true, outputSchema: [{ key: 'visualFrames', type: 'array' }] },
        { id: 'n_locked_ph', title: '02 已锁定但为占位', kind: 'image', slot: 'image', locked: true, outputSchema: [{ key: 'visualFrames', type: 'array' }] },
      ],
      edges: [flow('n_locked_real', 'n_locked_ph')],
    };
    const imgGenCalledFor = [];
    const lockedRun = runner.startWorkflowRun({
      runId: 'run_cv12_locked',
      sop: lockedSop,
      inputs: { topic: '锁定验证' },
      initialContext: {
        n_shots: { shots: [{ shotNo: 1, durationSec: 3, visualPrompt: '晨光' }] },
        n_locked_real: { visualFrames: [{ shotNo: 1, path: 'locked-real.png', mediaKind: 'image' }] },
        n_locked_ph: { visualFrames: [{ shotNo: 1, path: 'old-ph.png', mediaKind: 'image' }], _placeholder: true },
      },
      outputBaseDir: tmpDir,
      imageGenerator: async ({ outPath }) => {
        imgGenCalledFor.push(path.basename(outPath));
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, Buffer.from([137, 80, 78, 71, 7]));
        return { filePath: outPath, isPlaceholder: false };
      },
    });
    const lockedRes = await lockedRun.promise;
    assert.equal(lockedRes.ok, true, lockedRes.error || '');
    assert.equal(imgGenCalledFor.length, 1, '仅有占位输出的 locked 节点应重跑，非占位 locked 节点应直接跳过');
    assert.equal(lockedRes.context.n_locked_real.visualFrames[0].path, 'locked-real.png', '非占位锁定输出必须原样保留');
    assert.notEqual(lockedRes.context.n_locked_ph.visualFrames[0].path, 'old-ph.png', '占位输出必须被真实重跑结果替换');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CV13：singleNodeOnly=true 只执行指定单一节点并保留其余所有上下游节点既有输出', async () => {
  const tmpDir = makeTmpDir('cv13');
  const sop = {
    schemaVersion: '1.0',
    meta: { id: 'test-cv13', name: '单节点执行测试' },
    inputs: [{ key: 'topic', label: '主题', type: 'text' }],
    nodes: [
      { id: 'n1', title: '01 上游输入', kind: 'input', slot: 'none', outputSchema: [{ key: 'summary', type: 'string' }] },
      { id: 'n2', title: '02 中间重跑节点', kind: 'image', slot: 'image', outputSchema: [{ key: 'visualFrames', type: 'array' }] },
      { id: 'n3', title: '03 下游已成品节点', kind: 'input', slot: 'none', outputSchema: [{ key: 'summary', type: 'string' }] },
    ],
    edges: [flow('n1', 'n2'), flow('n2', 'n3')],
  };
  const ranNodeIds = [];
  try {
    const run = runner.startWorkflowRun({
      runId: 'run_cv13',
      sop,
      inputs: { topic: '单节点验证' },
      startFromNodeId: 'n2',
      singleNodeOnly: true,
      initialContext: {
        n1: { summary: '上游已定稿简报' },
        n3: { summary: '下游已有成品绝对不能清空' },
      },
      outputBaseDir: tmpDir,
      imageGenerator: async ({ outPath }) => {
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, Buffer.from([137, 80, 78, 71, 8]));
        return { filePath: outPath, isPlaceholder: false };
      },
      onEvent: (ev) => {
        if (ev.type === 'node:running') ranNodeIds.push(ev.nodeId);
      },
    });
    const res = await run.promise;
    assert.equal(res.ok, true, res.error || '');
    assert.deepEqual(ranNodeIds, ['n2'], 'singleNodeOnly=true 必须只运行 n2');
    assert.equal(res.context.n1.summary, '上游已定稿简报', '上游输出必须完整保留');
    assert.equal(res.context.n3.summary, '下游已有成品绝对不能清空', '下游输出必须完整保留不被清空');
    assert.ok(Array.isArray(res.context.n2.visualFrames) && res.context.n2.visualFrames.length === 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CV38：resumeReview 校验 expectedNodeId，不匹配时拒绝放行并返回明确错误', async () => {
  const tmpDir = makeTmpDir('cv38');
  const sop = {
    schemaVersion: '1.0',
    meta: { id: 'test-cv38', name: '审核节点匹配校验测试' },
    inputs: [{ key: 'topic', label: '主题', type: 'text' }],
    nodes: [
      { id: 'n1', title: '01 整理', kind: 'input', slot: 'none', outputSchema: [{ key: 'summary', type: 'string' }] },
      { id: 'n2_review', title: '02 人工审核卡点', kind: 'review', slot: 'none', requiresReview: true, outputSchema: [{ key: 'summary', type: 'string' }] },
    ],
    edges: [flow('n1', 'n2_review')],
  };

  let wrongRes = null;
  let rightRes = null;
  try {
    const run = runner.startWorkflowRun({
      runId: 'run_cv38',
      sop,
      inputs: { topic: '审核防错位' },
      outputBaseDir: tmpDir,
      onEvent: (ev) => {
        if (ev.type === 'node:waiting_review') {
          setImmediate(() => {
            wrongRes = run.resumeReview({ summary: '误点旧卡点' }, 'n_wrong_node');
            rightRes = run.resumeReview({ summary: '正确放行版本' }, 'n2_review');
          });
        }
      },
    });
    const res = await run.promise;
    assert.equal(res.ok, true, res.error || '');
    assert.deepEqual(wrongRes, { ok: false, error: '当前审核节点不匹配' });
    assert.equal(rightRes?.ok, true);
    assert.equal(res.context.n2_review.summary, '正确放行版本');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('U306：本地占位输出带 _placeholder=true，且上游取数映射与模板插值自动跳过 _ 内部字段不混入提示词', async () => {
  const tmpDir = makeTmpDir('u306');

  // 1. 静态单元校验 safeInterpolate 与 safeResolveNodeInputs
  const dirtyCtx = {
    inputs: { topic: '星际茶馆', _internalSecret: 'leak_secret' },
    n1: { title: '《星际茶馆》', _placeholder: true, __internalFlag: 'leak_flag', detail: { text: '茶香', _placeholder: true } },
  };
  const rendered = safeInterpolate('标题：{{n1.title}} 占位：{{n1._placeholder}} 内部：{{n1.__internalFlag}} 详情：{{n1.detail}}', dirtyCtx);
  assert.ok(rendered.includes('《星际茶馆》'));
  assert.equal(rendered.includes('_placeholder'), false, '模板插值绝不能包含 _placeholder');
  assert.equal(rendered.includes('leak_flag'), false, '模板插值绝不能包含双下划线内部字段');

  const mapped = safeResolveNodeInputs({
    inputMapping: [
      { key: 'title', source: '{{n1.title}}' },
      { key: 'ph', source: '{{n1._placeholder}}' },
      { key: 'detail', source: '{{n1.detail}}' },
      { key: 'wholeNode', source: '{{n1}}' },
    ],
  }, dirtyCtx);
  assert.equal(mapped.title, '《星际茶馆》');
  assert.equal(mapped.ph, '');
  assert.equal(JSON.stringify(mapped).includes('_placeholder'), false, '上游取数映射绝不能透出 _placeholder');
  assert.equal(JSON.stringify(mapped).includes('leak_flag'), false);

  // 2. 端到端校验：n1 本地占位带 _placeholder: true，下游 n2 调真 LLM 时，提示词中绝不含 _placeholder
  const receivedPrompts = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const parsed = JSON.parse(body);
      receivedPrompts.push((parsed.messages || []).map((m) => m.content).join('\n'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: parsed.model,
        choices: [{ message: { content: JSON.stringify({ result: '正式稿完成' }) } }],
      }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));

  try {
    const sop = {
      schemaVersion: '1.0',
      meta: { id: 'test-u306-e2e', name: '占位标记隔离测试' },
      inputs: [{ key: 'topic', label: '主题', type: 'text' }],
      nodes: [
        { id: 'n1_local', title: '01 本地占位稿', kind: 'llm', slot: 'llm', outputSchema: [{ key: 'title', type: 'string' }, { key: 'acts', type: 'array' }] },
        {
          id: 'n2_live',
          title: '02 下游正式润色',
          kind: 'llm',
          slot: 'llm',
          systemPrompt: '基于上游 {{n1_local.title}} 与 {{n1_local._placeholder}} 进行润色。',
          inputMapping: [
            { key: 'draft', source: '{{n1_local}}' },
            { key: 'phLeak', source: '{{n1_local._placeholder}}' },
          ],
          outputSchema: [{ key: 'result', type: 'string' }],
        },
      ],
      edges: [flow('n1_local', 'n2_live')],
    };

    const run = runner.startWorkflowRun({
      runId: 'run_u306',
      sop,
      inputs: { topic: '旧城夜雨' },
      forceLocalNodeIds: ['n1_local'],
      providerConfig: {
        baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
        apiKey: 'sk-test',
        llmModel: 'mock-llm',
        apiProtocol: 'openai_chat',
      },
      outputBaseDir: tmpDir,
    });
    const res = await run.promise;
    assert.equal(res.ok, true, res.error || '');
    assert.equal(res.context.n1_local._placeholder, true, '走本地文本占位兜底时必须写入 _placeholder: true');
    assert.equal(receivedPrompts.length, 1);
    assert.equal(receivedPrompts[0].includes('_placeholder'), false, '发给下游模型的提示词严禁混入 _placeholder');
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
