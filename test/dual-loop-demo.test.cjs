'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const schema = require('../shared/sop-schema.cjs');
const sync = require('../shared/sop-canvas-sync.cjs');
const htmlRenderer = require('../electron/services/html-renderer.cjs');
const stageRenderer = require('../electron/services/stage3d-renderer.cjs');
const motionRenderer = require('../electron/services/html-motion-renderer.cjs');
const localHttp = require('../electron/services/local-http-client.cjs');
const architect = require('../electron/services/architect-director.cjs');
const { createMockAdServer } = require('../scripts/mock-ad-platform.cjs');

const ROOT = path.resolve(__dirname, '..');
const TEMPLATE_PATH = path.join(ROOT, 'workflows/product-launch-ad-loop.sop.json');

function loadTemplate() {
  return JSON.parse(fs.readFileSync(TEMPLATE_PATH, 'utf8'));
}

test('v0.0.8 双闭环模板：motion 类型通过校验且节点依赖完整', () => {
  const sop = loadTemplate();
  const check = schema.validateSop(sop);
  assert.equal(check.ok, true, check.errors.join('；'));
  const kinds = sop.nodes.map((n) => n.kind);
  assert.ok(kinds.includes('motion'));
  assert.ok(kinds.filter((k) => k === 'data').length >= 3);
  const rejectEdges = sop.edges.filter((e) => e.edgeType === 'reject');
  assert.equal(rejectEdges.length, 2);
  assert.ok(sop.nodes.find((n) => n.id === 'n4_render_visuals').kind === 'motion');
  assert.ok(sop.nodes.find((n) => n.id === 'n7_ad_fetch_stats').dataAction === 'http_get');
  assert.ok(sop.nodes.find((n) => n.id === 'n10_ad_apply_optimize').dataAction === 'http_post');
});

test('专家工作流一键同步：卡片类型、依赖线、3D 白模卡与状态徽标', () => {
  const sop = schema.normalizeSop(loadTemplate());
  const built = sync.buildBoardFromSop(sop, {
    locale: 'zh-CN',
    sopPath: 'C:/workflows/product-launch-ad-loop.sop.json',
    nodeOutputs: {
      n2_strategy_storyboard: { status: 'done', _placeholder: false },
      n6_compose_launch_video: { status: 'done', mp4Path: 'C:/outputs/final.mp4' },
    },
  });
  assert.equal(built.ok, true);
  const board = built.board;
  assert.equal(board.linkedSopId, 'product-launch-ad-loop');
  assert.equal(board.nodes.filter((n) => String(n.id).startsWith('sop-node-')).length, 10);
  assert.equal(board.nodes.filter((n) => n.data.sopNodeId).length, 11);
  assert.ok(board.nodes.some((n) => n.type === 'infStage3d'));
  const motionCard = board.nodes.find((n) => n.data.sopNodeId === 'n4_render_visuals');
  assert.equal(motionCard.type, 'video');
  assert.equal(motionCard.data.renderMode, 'html_motion');
  assert.match(motionCard.data.badgeText, /HTML\/SVG/);
  const composeCard = board.nodes.find((n) => n.data.sopNodeId === 'n6_compose_launch_video');
  assert.equal(composeCard.data.videoPath, 'C:/outputs/final.mp4');
  assert.ok(board.edges.some((e) => String(e.label).startsWith('打回')));
  assert.ok(board.edges.some((e) => e.source === 'sop-stage3d' && e.target === motionCard.id));
});

test('画布微调写回：提示词、时长、锁定与位置全部落到工作流节点', () => {
  const sop = loadTemplate();
  const applied = sync.applyCardPatchesToSop(sop, [{
    sopNodeId: 'sop-node-n2_strategy_storyboard',
    prompt: '只保留降噪深度与续航两个卖点。',
    durationSec: 6.5,
    locked: true,
    position: { x: 512, y: 288 },
  }]);
  assert.equal(applied.ok, true);
  assert.deepEqual(applied.changedNodeIds, ['n2_strategy_storyboard']);
  const node = applied.sop.nodes.find((n) => n.id === 'n2_strategy_storyboard');
  assert.equal(node.systemPrompt, '只保留降噪深度与续航两个卖点。');
  assert.equal(node.durationSec, 6.5);
  assert.equal(node.canvas.locked, true);
  assert.deepEqual(node.canvas.position, { x: 512, y: 288 });
  assert.equal(schema.validateSop(applied.sop).ok, true);
  const second = sync.applyCardPatchesToSop(applied.sop, [{ sopNodeId: 'n2_strategy_storyboard', prompt: '只保留降噪深度与续航两个卖点。' }]);
  assert.deepEqual(second.changedNodeIds, []);
});

test('HTML 动效离线净化与确定性时间轴注入', () => {
  const raw = `<!doctype html><html><head><link rel="stylesheet" href="https://cdn.example.com/a.css"><script src="https://cdn.example.com/a.js"></script></head><body><img src="https://cdn.example.com/a.png"><div style="background:url(https://cdn.example.com/bg.png)">x</div></body></html>`;
  const clean = htmlRenderer.sanitizeOfflineHtml(raw);
  assert.equal(clean.includes('https://cdn.example.com'), false);
  const injected = htmlRenderer.injectDeterministicSeek(clean, 5);
  assert.match(injected, /__zaowuSeek/);
  assert.match(injected, /__zaowuSetProgress/);
  const withCsp = htmlRenderer.injectOfflineCsp(injected);
  assert.match(withCsp, /Content-Security-Policy/);
  assert.match(withCsp, /connect-src 'none'/);
  assert.throws(() => htmlRenderer.sanitizeOfflineHtml(''), /为空/);
});

test('通用 3D 白模舞台：参数化几何体、运镜与声波环可渲染为 HTML', () => {
  const spec = {
    background: '#0B0F17',
    camera: { distance: 6, height: 2.4, orbitDeg: 20, fov: 38, keyframes: [{ t: 0, distance: 6, orbitDeg: 20 }, { t: 4, distance: 4.2, orbitDeg: 70 }] },
    primitives: [
      { shape: 'torus', position: [0, 1.6, 0], scale: [1.1, 1.1, 0.6], rotation: [90, 0, 0], material: 'white' },
      { shape: 'cylinder', position: [-0.9, 0.45, 0], scale: [0.55, 0.55, 0.55], material: 'clay' },
      { shape: 'ring', position: [0, 0.12, 0], scale: [1.4, 1.4, 1.4], material: 'accent' },
    ],
    waves: [{ origin: [0, 0.12, 0], count: 3, maxRadius: 2.4 }],
  };
  const normalized = stageRenderer.normalizeStageSpec(spec);
  assert.equal(normalized.primitives.length, 3);
  assert.equal(normalized.waves.length, 1);
  const html = stageRenderer.buildStageSceneHtml(spec, { durationSec: 4, width: 1080, height: 1920 });
  assert.match(html, /window\.__zaowuSeek/);
  assert.match(html, /canvas/);
  assert.match(html, /torus/);
  assert.equal(/https?:\/\//.test(html), false, '3D 舞台不得依赖外部网络资源');
  assert.equal(stageRenderer.normalizeStageSpec({ primitives: new Array(100).fill({ shape: 'sphere' }) }).primitives.length, 40);
});

test('动效场景规范化：显式 HTML、stageSpec 与通用回退三种来源', () => {  const scenes = motionRenderer.normalizeScenes([
    { shotNo: 1, title: '开场', html: '<html><body><h1>Hello</h1></body></html>', durationSec: 3 },
    { shotNo: 2, title: '白模', stageSpec: { primitives: [{ shape: 'box', position: [0, 1, 0] }] }, durationSec: 4 },
    { shotNo: 3, title: '回退', durationSec: 2 },
  ], { width: 1080, height: 1920, buildFallbackHtml: () => '<html><body>fallback</body></html>' });
  assert.equal(scenes.length, 3);
  assert.equal(scenes[0].source, 'html');
  assert.equal(scenes[1].source, 'stage3d');
  assert.equal(scenes[2].source, 'fallback_html');
  assert.ok(scenes[0].durationSec >= 1);
});

test('字幕换行：中文长句不在标点前断行', () => {
  const { wrapSubtitleText } = require('../electron/services/ffmpeg-composer.cjs');
  const text = wrapSubtitleText('日常通勤的地铁里，噪音常常盖过音乐。这支新品把降噪做成了一件简单的事。');
  const lines = text.split('\n');
  assert.equal(lines.length, 2);
  assert.ok(!/^[。，、；：！？]/.test(lines[1]), '第二行不能以句号开头');
});

test('本地 HTTP 白名单：只允许回环地址与白名单端口', () => {
  assert.throws(() => localHttp.assertAllowedLocalUrl('http://example.com/api'), /只允许访问本机回环地址/);
  assert.throws(() => localHttp.assertAllowedLocalUrl('http://127.0.0.1:19999/api'), /不在本地白名单/);
  assert.doesNotThrow(() => localHttp.assertAllowedLocalUrl('http://127.0.0.1:19850/api'));
  assert.doesNotThrow(() => localHttp.assertAllowedLocalUrl('http://127.0.0.1:19999/api', { ZAOWU_LOCAL_HTTP_PORTS: '19999' }));
});

test('模拟投流台：拉数、审批回写、看板状态与审计真实生效', async () => {
  const statePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-ad-')), 'state.json');
  const server = createMockAdServer({ statePath, port: 0 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const env = { ZAOWU_LOCAL_HTTP_PORTS: String(port) };
  try {
    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.match(html, /模拟投流分析台/);
    assert.match(html, /\/api\/campaigns\//);

    const stats = await localHttp.requestLocalJson({ url: `${base}/api/campaigns/demo-campaign/stats`, env });
    assert.equal(stats.ok, true);
    assert.equal(stats.json.status, 'running_round1');
    assert.equal(stats.json.round1.budget_cny, 80000);

    const optimize = await localHttp.requestLocalJson({
      url: `${base}/api/campaigns/demo-campaign/optimize`,
      method: 'POST',
      env,
      body: {
        strategy: { actions: ['压缩参数段', '预算权重调整'], budgetShift: { before_pct: { 核心人群: 56.25 }, after_pct: { 核心人群: 65 } } },
        approval: { approver: '测试老板', note: '同意二投' },
        source: 'automated-test',
      },
    });
    assert.equal(optimize.ok, true);
    assert.equal(optimize.json.status, 'optimized');
    assert.equal(optimize.json.optimization.approver, '测试老板');

    const after = await fetch(`${base}/api/campaigns/demo-campaign/stats`).then((r) => r.json());
    assert.equal(after.status, 'optimized');
    assert.equal(after.optimization.budgetShift.after_pct['核心人群'], 65);
    assert.ok(after.audit.some((a) => a.action === 'optimization_applied'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(path.dirname(statePath), { recursive: true, force: true });
  }
});

test('数据节点真实 HTTP 读写：GET 拉数、POST 审批回写并保留请求审计', async () => {
  const statePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-ad-node-')), 'state.json');
  const server = createMockAdServer({ statePath, port: 0 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const prevPorts = process.env.ZAOWU_LOCAL_HTTP_PORTS;
  process.env.ZAOWU_LOCAL_HTTP_PORTS = String(port);
  try {
    const { executeDataNode } = require('../electron/services/node-executors.cjs');
    const ctx = { inputs: { adPlatformUrl: base, campaignId: 'demo-campaign' } };
    const getNode = { id: 'n7', kind: 'data', dataAction: 'http_get', httpUrl: '{{inputs.adPlatformUrl}}', campaignId: '{{inputs.campaignId}}' };
    const got = await executeDataNode(getNode, { meta: { name: 't' } }, ctx, { campaignId: 'demo-campaign' });
    assert.equal(got.ok, true);
    assert.equal(got.httpAction, 'http_get');
    assert.equal(got.stats.status, 'running_round1');
    assert.match(got.requestAudit.url, /\/api\/campaigns\/demo-campaign\/stats$/);

    const postNode = { id: 'n10', kind: 'data', dataAction: 'http_post', httpUrl: '{{inputs.adPlatformUrl}}', campaignId: '{{inputs.campaignId}}' };
    const posted = await executeDataNode(postNode, { meta: { name: 't' } }, ctx, {
      campaignId: 'demo-campaign',
      approvalSummary: '同意二投',
      actions: ['压缩参数段'],
      budgetShift: { before_pct: { 核心人群: 56.25 }, after_pct: { 核心人群: 65 } },
      diagnosis: ['第 9 秒流失'],
    });
    assert.equal(posted.ok, true);
    assert.equal(posted.httpAction, 'http_post');
    assert.equal(posted.optimizationResult.status, 'optimized');
    assert.match(posted.requestAudit.requestBodySummary, /approval/);

    const external = { id: 'n11', kind: 'data', dataAction: 'http_get', httpUrl: 'http://example.com/steal' };
    await assert.rejects(
      () => executeDataNode(external, { meta: { name: 't' } }, { inputs: {} }, {}),
      /只允许访问本机回环地址/,
    );
  } finally {
    if (prevPorts === undefined) delete process.env.ZAOWU_LOCAL_HTTP_PORTS;
    else process.env.ZAOWU_LOCAL_HTTP_PORTS = prevPorts;
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(path.dirname(statePath), { recursive: true, force: true });
  }
});

test('对话架构师本地规则：命中出片加投流加审批时自动装载双闭环模板', () => {
  const blueprint = architect.buildRuleBasedSopBlueprint({
    baseSop: null,
    userMessage: '帮我做新品推广视频，接投流数据做归因优化，预算调整要人工审批通过后再回写投流台',
  });
  assert.ok(blueprint);
  assert.equal(blueprint.meta.id, 'product-launch-ad-loop');
  assert.ok(blueprint.nodes.some((n) => n.kind === 'motion'));
  assert.ok(blueprint.nodes.some((n) => n.dataAction === 'http_get'));
  assert.ok(blueprint.nodes.some((n) => n.dataAction === 'http_post'));
  assert.equal(schema.validateSop(blueprint).ok, true);
});

test('上游字段共享同一 JSON 引用时不被清空（数据节点 data 与 stats 同源）', () => {
  const { stripInternalFields } = require('../electron/services/local-text-fallback.cjs');
  const round1 = { drop_off_curve: { timestamps_sec: [0, 9], retention_pct: [100, 41.2] } };
  const out = stripInternalFields({ data: round1, stats: round1, _private: 'x' });
  assert.equal(out._private, undefined);
  assert.deepEqual(out.stats, out.data);
  assert.equal(out.stats.drop_off_curve.retention_pct[1], 41.2);
});

test('动效镜头回退场景不重复内嵌字幕（合成层统一烧录）', () => {
  const engine = require('../electron/services/text-creative-engine.cjs');
  const shot = { shotNo: 1, narration: '测试口播', subtitle: '测试字幕' };
  const base = { shot, shotIndex: 0, totalShots: 1, projectTitle: 'T', width: 1920, height: 1080 };
  const withSub = engine.buildHighImpactPromoSceneHtml(base);
  const withoutSub = engine.buildHighImpactPromoSceneHtml({ ...base, showSubtitle: false });
  assert.match(withSub, /class="sub-dock"/);
  assert.equal(withoutSub.includes('class="sub-dock"'), false);
});

test('3D 白模自动取景：未给 target 时按几何体包围盒居中', () => {
  const spec = stageRenderer.normalizeStageSpec({
    camera: { distance: 6 },
    primitives: [
      { shape: 'disc', position: [0, -1.2, 0], scale: [4.5, 0.02, 4.5] },
      { shape: 'torus', position: [0, 0.55, 0], scale: [1.15, 1.15, 1.15] },
    ],
  });
  assert.ok(spec.camera.target[1] > 0 && spec.camera.target[1] < 0.5);
});

test('通用指标提取不误拆型号且非代码主题不输出 JSON 键名', () => {
  const engine = require('../electron/services/text-creative-engine.cjs');
  const shots = [
    { shotNo: 1, shotType: '佩戴参数', narration: '戴上 N1 Pro，238克机身，夹持力标称 4.2牛，续航 45小时。' },
  ];
  const html = engine.buildHighImpactPromoSceneHtml({
    shot: shots[0],
    shotIndex: 0,
    totalShots: 2,
    projectTitle: '新品发布',
    allShots: shots,
    width: 1920,
    height: 1080,
    showSubtitle: false,
  });
  assert.doesNotMatch(html, /"topic":/);
  assert.doesNotMatch(html, /data-end="1"[^>]*data-suf="P"/);
  assert.match(html, /238/);
  assert.match(html, /4\.2/);
});

test('中英混排字幕不劈开型号且烧录 SRT 无片尾时间轴重叠', () => {
  const composer = require('../electron/services/ffmpeg-composer.cjs');
  const wrapped = composer.wrapSubtitleText('地铁刹车声灌进来。戴上 N1 Pro，低频压下，报站还听见。');
  assert.ok(wrapped.includes('N1 Pro'), '应保留完整 N1 Pro 不跨行拆断');
  const subs = composer.buildAlignedSubtitles(
    [{ shotNo: 1, durationSec: 5, narration: '最后一句口播。' }],
    [{ durationSec: 4.5, text: '最后一句口播。' }],
    '收尾号召语',
    5.0,
  );
  const srtCues = subs.srtText.split(/\n\n+/).filter((b) => b.includes('-->'));
  assert.equal(srtCues.length, 1, '烧录 SRT 不应叠加与最后一镜重叠的收尾字幕');
});
