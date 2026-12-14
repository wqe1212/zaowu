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
