'use strict';
/**
 * 首作三断点回归：
 * 1) 本机预演真正离线，绝不把 LLM 的 baseUrl/Key 误当 TTS 服务；
 * 2) 完成但无成片时生成可操作的结果摘要；
 * 3) 首启第 3 步开跑前红绿灯门禁。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const plan = require('../shared/onboarding-plan.cjs');
const outcomes = require('../shared/run-outcome.cjs');
const i18n = require('../shared/i18n.cjs');
const ttsEngine = require('../electron/services/tts-engine.cjs');
const executors = require('../electron/services/node-executors.cjs');
const runner = require('../electron/services/workflow-runner.cjs');
const { requireFfmpeg } = require('./helpers/ffmpeg-test-env.cjs');

function makeTmp(prefix = 'zaowu-first-run-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeStubAudio(filePath, bytes = 2048) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.alloc(bytes, 1));
}

test('首启门禁：缺 FFmpeg 与文本模型时阻止“一键跑通”，只缺配音不阻塞', () => {
  const blocked = plan.assessFirstRunReadiness({ ffmpegOk: false, llmConfigured: false, ttsConfigured: false });
  assert.equal(blocked.canRunReal, false);
  assert.deepEqual(blocked.blockingMissing, ['ffmpeg', 'llm']);
  assert.equal(blocked.localTtsOnly, true, '缺配音时应提示走本机语音，而不是阻塞');

  const readyWithoutTts = plan.assessFirstRunReadiness({ ffmpegOk: true, llmConfigured: true, ttsConfigured: false });
  assert.equal(readyWithoutTts.canRunReal, true);
  assert.equal(readyWithoutTts.localTtsOnly, true);
  assert.equal(readyWithoutTts.checks.find((c) => c.id === 'tts').status, 'warn');

  const unknown = plan.assessFirstRunReadiness({ ffmpegOk: null, llmConfigured: true, ttsConfigured: true });
  assert.equal(unknown.unknown, true);
  assert.equal(unknown.canRunReal, false, '尚未探测完成时不得放行真实成片');

  const ready = plan.assessFirstRunReadiness({ ffmpegOk: true, llmConfigured: true, ttsConfigured: true });
  assert.equal(ready.canRunReal, true);
  assert.deepEqual(ready.blockingMissing, []);
});

test('首启文案：缺模型不再宣称仍可运行，演示包明确只含文档不含视频', () => {
  const zhNoModel = i18n.translate('zh-CN', 'onboarding.noModelNote');
  assert.doesNotMatch(zhNoModel, /仍可运行/, '禁用状态下不得再宣称仍可运行');
  assert.match(zhNoModel, /锁定/);
  assert.match(zhNoModel, /不含视频/);

  const zhDemo = i18n.translate('zh-CN', 'onboarding.demoDesc');
  assert.match(zhDemo, /不出视频/);
  const zhDemoOnly = i18n.translate('zh-CN', 'onboarding.demoOnlyNote');
  assert.match(zhDemoOnly, /不是成片/);
  assert.match(zhDemoOnly, /不是你的首作/);

  const enNoModel = i18n.translate('en-US', 'onboarding.noModelNote');
  assert.match(enNoModel, /locked/i);
  assert.match(enNoModel, /no video/i);
  const enDemo = i18n.translate('en-US', 'onboarding.demoDesc');
  assert.match(enDemo, /no video/i);

  // 首屏定位目标人群，沿用市场官口径。
  assert.match(i18n.translate('zh-CN', 'onboarding.audienceNote'), /Ollama/);
  assert.match(i18n.translate('zh-CN', 'onboarding.audienceNote'), /Key/);
  assert.match(i18n.translate('en-US', 'onboarding.audienceNote'), /Ollama/);
});

test('完成但无成片：结果摘要诚实说明未生成成片、列出产物并给出导出入口文案', () => {
  const sop = {
    nodes: [
      { id: 'n1', title: '01 创作简报解析', kind: 'input' },
      { id: 'n6', title: '07 旁白配音与字幕轨', kind: 'tts' },
      { id: 'n7', title: '08 本地预演与交付清单', kind: 'compose' },
    ],
  };
  const summary = outcomes.buildRunCompletionSummary({
    sop,
    nodeOutputs: {
      n1: { shots: [{ imagePath: 'C:\\out\\placeholder.png' }] },
      n6: { voiceTracks: [] },
      n7: { _skipped: true, skippedByUser: true },
    },
    skippedNodeIds: ['n7'],
    modeUsed: 'local_render',
    projectOutDir: 'C:\\out',
    sopPath: 'C:\\workflows\\emotion-short-30s.sop.json',
  });
  assert.equal(summary.hasFilm, false);
  assert.equal(summary.isMissingFilm, true);
  assert.deepEqual(summary.skippedTitles, ['08 本地预演与交付清单']);
  assert.ok(summary.artifacts.some((a) => a.path.endsWith('placeholder.png')));

  const text = outcomes.buildCompletionText({ summary, sopName: '情绪短片 · 30 秒三幕通用模板' });
  assert.match(text, /没有生成成片/);
  assert.match(text, /已跳过/);
  assert.match(text, /导出交付包/);
  assert.doesNotMatch(text, /undefined/);

  const withFilm = outcomes.buildRunCompletionSummary({
    sop,
    nodeOutputs: { n7: { mp4Path: 'C:\\out\\final.mp4' } },
  });
  assert.equal(withFilm.hasFilm, true);
  assert.equal(withFilm.isMissingFilm, false);
  assert.equal(outcomes.buildCompletionText({ summary: withFilm }), '');
});

test('本机预演：未配置 TTS 时不得把 LLM 的 baseUrl/Key 当成 TTS 服务', async () => {
  const dir = makeTmp();
  try {
    let fetchCalls = 0;
    let edgeCalls = 0;
    const res = await ttsEngine.synthesizeShotAudio({
      shot: { shotNo: 1, narration: '未配置配音服务', durationSec: 2 },
      index: 0,
      outDir: dir,
      providerConfig: {
        baseUrl: 'https://llm.example/v1',
        apiKey: 'sk-llm-key',
        llmModel: 'deepseek-v4.1-flash',
        ttsBaseUrl: '',
        ttsApiKey: '',
        ttsProtocol: '',
        ttsProviderId: '',
        ttsModel: '',
      },
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response(Buffer.from('fake'), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
      },
      edgeTtsImpl: async ({ outMp3Path }) => {
        edgeCalls += 1;
        writeStubAudio(outMp3Path, 2048);
      },
    });
    assert.equal(fetchCalls, 0, '绝不能拿 LLM 的 baseUrl 去请求 TTS');
    assert.equal(edgeCalls, 1, '未配置 TTS 时应走内置免费 Edge 通道，而不是 OpenAI 兼容 TTS');
    assert.equal(res.engineUsed, 'edge-tts-free');
    assert.ok(fs.statSync(res.audioPath).size > 256);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('断点1：localOnly 本机预演零网络，远端 TTS/Edge 一律不调用', async () => {
  const dir = makeTmp();
  try {
    let fetchCalls = 0;
    let edgeCalls = 0;
    let sapiCalls = 0;
    const res = await ttsEngine.synthesizeShotAudio({
      shot: { shotNo: 1, narration: '本机动态预演', durationSec: 2 },
      index: 0,
      outDir: dir,
      providerConfig: {
        ttsProtocol: 'openai_tts',
        ttsBaseUrl: 'https://tts.example/v1',
        ttsApiKey: 'sk-should-not-be-used',
        ttsModel: 'tts-1',
        baseUrl: 'https://llm.example/v1',
        apiKey: 'sk-llm',
        llmModel: 'deepseek-v4.1-flash',
      },
      localOnly: true,
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error('localOnly 绝不允许联网');
      },
      edgeTtsImpl: async () => {
        edgeCalls += 1;
        throw new Error('localOnly 绝不允许走 Edge');
      },
      sapiImpl: async (text, outWavPath) => {
        sapiCalls += 1;
        writeStubAudio(outWavPath, 2048);
      },
    });
    assert.equal(fetchCalls, 0);
    assert.equal(edgeCalls, 0);
    assert.equal(sapiCalls, 1, '应优先使用本机 Windows 语音');
    assert.equal(res.engineUsed, 'windows-sapi-zh');
    assert.equal(res.localOnly, true);
    assert.equal(res.protocol, 'local_preview');
    assert.ok(fs.statSync(res.audioPath).size > 512);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('断点1：localTtsOnly 的 TTS 节点零网络，返回带 localOnly 标记的音轨', async (t) => {
  const ff = requireFfmpeg(t);
  if (!ff) return;
  const dir = makeTmp();
  try {
    let fetchCalls = 0;
    const node = { id: 'n6', kind: 'tts', title: '配音' };
    const sop = { meta: { id: 'offline-tts-node', name: '离线配音节点' }, nodes: [node] };
    const context = {
      inputs: { projectTitle: '离线配音测试' },
      n5: { shots: [{ shotNo: 1, narration: '本机占位配音', durationSec: 2 }] },
    };
    const res = await executors.runNodeStep({
      node,
      sop,
      context,
      projectOutDir: dir,
      providerConfig: {
        ttsProtocol: 'openai_tts',
        ttsBaseUrl: 'http://127.0.0.1:1/v1',
        ttsApiKey: 'sk-x',
        ttsModel: 'tts-1',
        baseUrl: 'http://127.0.0.1:1/v1',
        llmModel: 'mock',
      },
      ffmpegInfo: ff,
      localTtsOnly: true,
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error('不得请求远端 TTS');
      },
    });
    assert.equal(fetchCalls, 0, '本机配音节点不允许再发远端请求');
    assert.ok(Array.isArray(res.voiceTracks) && res.voiceTracks.length === 1);
    assert.equal(res.voiceTracks[0].localOnly, true);
    assert.ok(fs.existsSync(res.voiceTracks[0].audioPath));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('断点1：offlineRender 整轮本地，文本模型零调用且如实标记 local_render', async () => {
  const dir = makeTmp();
  try {
    let fetchCalls = 0;
    const events = [];
    const sop = {
      meta: { id: 'offline-run-test', name: '离线整轮测试' },
      inputs: [],
      edges: [],
      nodes: [
        {
          id: 'n1',
          kind: 'llm',
          title: '脚本生成',
          systemPrompt: '写一句旁白',
          outputSchema: [{ key: 'result', type: 'string', label: '结果' }],
        },
      ],
    };
    const session = runner.startWorkflowRun({
      runId: 'test-offline-render-1',
      sop,
      inputs: { projectTitle: '离线整轮' },
      outputBaseDir: dir,
      providerConfig: {
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'sk-never-used',
        llmModel: 'mock-llm',
      },
      ffmpegInfo: { ok: false, ffmpegPath: '', ffprobePath: '' },
      offlineRender: true,
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error('offlineRender 不得联网');
      },
      onEvent: (ev) => events.push(ev),
    });
    const res = await session.promise;
    assert.equal(res.ok, true);
    assert.equal(fetchCalls, 0);
    assert.equal(res.modeUsed, 'local_render');
    const started = events.find((e) => e.type === 'run:started');
    assert.equal(started.modeUsed, 'local_render');
    const completed = events.find((e) => e.type === 'run:completed');
    assert.deepEqual(completed.localTextNodes, ['脚本生成']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('审校放行传空对象或仅元信息时，不得覆盖清空原节点分镜产出', async () => {
  const dir = makeTmp('zaowu-review-preserve-');
  try {
    const sop = {
      meta: { id: 'review-preserve-test', name: '审校防覆写测试' },
      inputs: [{ key: 'topic', label: '主题', defaultValue: '测试故事' }],
      edges: [],
      nodes: [
        {
          id: 'n_story',
          kind: 'llm',
          title: '分镜表',
          requiresReview: true,
          systemPrompt: '输出分镜',
          outputSchema: [{ key: 'shots', type: 'array', label: '分镜' }],
        },
      ],
    };
    let reviewed = false;
    const session = runner.startWorkflowRun({
      runId: 'test-review-preserve-1',
      sop,
      inputs: { topic: '测试故事' },
      outputBaseDir: dir,
      providerConfig: {},
      ffmpegInfo: { ok: false, ffmpegPath: '', ffprobePath: '' },
      offlineRender: true,
      onEvent: (ev) => {
        if (ev.type === 'node:waiting_review' && !reviewed) {
          reviewed = true;
          // 模拟旧调用方或快捷通过按钮传入空对象 {}
          setImmediate(() => session.resumeReview({}, ev.nodeId));
        }
      },
    });
    const res = await session.promise;
    assert.equal(res.ok, true);
    assert.ok(Array.isArray(res.context.n_story?.shots) && res.context.n_story.shots.length > 0, '审校传 {} 不应抹除原分镜产出');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('音画与字幕时长对齐：末镜配音短于规划时长时收紧镜尾，不拖出数秒死静音', () => {
  const composer = require('../electron/services/ffmpeg-composer.cjs');
  const alignedShort = composer.resolveAlignedShotDuration(
    { shotNo: 5, durationSec: 6, narration: '情绪被推到最高点。' },
    { durationSec: 2.779, engineUsed: 'windows-sapi-zh' },
    { audioMode: 'narration' },
  );
  assert.ok(alignedShort >= 3.1 && alignedShort <= 3.35, `末镜时长应贴合配音而非硬撑 6s，实际：${alignedShort}`);

  const alignedLong = composer.resolveAlignedShotDuration(
    { shotNo: 1, durationSec: 4, narration: '这是一段超过规划时长的完整口播。' },
    { durationSec: 7.2, engineUsed: 'windows-sapi-zh' },
    { audioMode: 'narration' },
  );
  assert.ok(alignedLong >= 7.55, `长台词不得被截断，实际：${alignedLong}`);

  const alignedSilent = composer.resolveAlignedShotDuration(
    { shotNo: 2, durationSec: 5, narration: '' },
    { durationSec: 5, engineUsed: 'silent' },
    { audioMode: 'narration' },
  );
  assert.equal(alignedSilent, 5, '无对白空镜仍按规划时长保留');

  const subs = composer.buildAlignedSubtitles(
    [
      { shotNo: 1, durationSec: 6, narration: '第一镜台词。' },
      { shotNo: 2, durationSec: 6, narration: '末镜短台词。' },
    ],
    [
      { durationSec: 4.0, engineUsed: 'windows-sapi-zh', text: '第一镜台词。' },
      { durationSec: 2.78, engineUsed: 'windows-sapi-zh', text: '末镜短台词。' },
    ],
    '',
  );
  assert.ok(subs.totalDurationSec <= 8.0, `总时长应收紧至贴合配音，不应撑满 12s，实际：${subs.totalDurationSec}`);
  assert.match(subs.srtText, /00:00:04,550 --> 00:00:07,880/);
});

test('一屏式 Studio 引导：模型设置与工作流市场弹层压在 Studio 之上，App 不再挂载旧探测向导与双弹窗沙盒', () => {
  const ROOT = path.resolve(__dirname, '..');
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(ROOT, 'src/styles/v3.css'), 'utf8');
  const studioCss = fs.readFileSync(path.join(ROOT, 'src/styles/studio.css'), 'utf8');
  const studioSrc = fs.readFileSync(path.join(ROOT, 'src/components/OnboardingStudio.jsx'), 'utf8');
  const settingsSrc = fs.readFileSync(path.join(ROOT, 'src/components/SettingsModal.jsx'), 'utf8');
  const marketSrc = fs.readFileSync(path.join(ROOT, 'src/components/SopMarketplaceModal.jsx'), 'utf8');

  const idxStudio = appSrc.indexOf('<OnboardingStudio');
  const idxMarket = appSrc.indexOf('<SopMarketplaceModal');
  const idxSettings = appSrc.indexOf('<SettingsModal');
  assert.ok(idxStudio > 0 && idxMarket > idxStudio && idxSettings > idxStudio,
    'App.jsx 中 OnboardingStudio 必须渲染在 SopMarketplaceModal 与 SettingsModal 之前');
  assert.doesNotMatch(appSrc, /<FirstRunWizard\b/, 'App.jsx 不再挂载 FirstRunWizard 首屏探测阻断墙');
  assert.doesNotMatch(appSrc, /<OfflineSandboxModal\b/, 'App.jsx 不再挂载 OfflineSandboxModal 双弹窗套娃');
  // 工单 47：OnboardingStudio 改为按需拆包（lazy import）后仍由 App 接入；静态 import 或动态 import() 均可。
  assert.match(appSrc, /(?:from '\.\/components\/OnboardingStudio\.jsx'|import\('\.\/components\/OnboardingStudio\.jsx'\))/, 'App.jsx 必须接入一屏式 OnboardingStudio');
  assert.match(appSrc, /is-studio/, '首屏 Studio 打开时必须标记根容器以隐藏后台主界面黑话');

  const baseZ = Number((cssSrc.match(/\.zw-ov\s*\{[\s\S]*?z-index:\s*(\d+)/) || [])[1]);
  const subZ = Number((cssSrc.match(/\.zw-ov\.is-submodal\s*\{[\s\S]*?z-index:\s*(\d+)/) || [])[1]);
  const topZ = Number((cssSrc.match(/\.zw-ov\.is-top\s*\{[\s\S]*?z-index:\s*(\d+)/) || [])[1]);
  const d3Z = Number((cssSrc.match(/\.zw-d3x\s*\{[\s\S]*?z-index:\s*(\d+)/) || [])[1]);
  const studioZ = Number((studioCss.match(/\.zw-studio\s*\{[\s\S]*?z-index:\s*(\d+)/) || [])[1]);
  assert.ok(baseZ > d3Z, `常规弹层 z-index(${baseZ}) 必须高于 3D 导演台(${d3Z})`);
  assert.ok(studioZ > 0 && studioZ < baseZ, `一屏 Studio z-index(${studioZ}) 必须低于设置/市场弹层(${baseZ})`);
  assert.ok(subZ > baseZ, `设置/市场弹层 z-index(${subZ}) 必须严格高于常规弹层(${baseZ})`);
  assert.ok(topZ > subZ, `二次确认弹层 z-index(${topZ}) 必须严格高于设置页(${subZ})`);

  assert.match(settingsSrc, /className="zw-ov is-submodal"/, 'SettingsModal 必须声明 is-submodal 提升层级');
  assert.match(marketSrc, /className="zw-ov is-submodal"/, 'SopMarketplaceModal 必须声明 is-submodal 提升层级');
  assert.match(studioSrc, /data-testid="model-drawer-btn"/, '模型接入入口必须在右上角非阻塞抽屉按钮');
  assert.match(studioSrc, /onOpenSettings\?\.\('model'/, '抽屉内模型预设必须可直达设置页的模型接入');
  assert.match(studioCss, /\.zw-app\.is-studio > \.zw-sb[\s\S]*?display:\s*none/, 'Studio 打开时后台侧栏不可见，首屏文本不含后台黑话');
});
