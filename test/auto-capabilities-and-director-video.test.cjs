'use strict';

/**
 * 自动探测模型能力（含 LTX-2.5 与远端 /v1/models 元数据嗅探）+ OpenTV/LibTV 级电影导演视频提示词全链路测试。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mediaCaps = require('../shared/media-capabilities.cjs');
const modelClassify = require('../shared/model-classify.cjs');
const directorVideoPrompt = require('../shared/director-video-prompt.cjs');
const { createCommandBus } = require('../electron/services/command-bus.cjs');
const { createM2CommandHandlers } = require('../electron/services/command-handlers.cjs');
const infiniteBoardRepo = require('../electron/services/infinite-board-repo.cjs');
const projectStore = require('../electron/services/project-store.cjs');
const mediaGen = require('../electron/services/media-gen.cjs');

test('CAP-01：自动探测 ltx2.5 / ltx-2.5 完整参数能力（4K/50fps/5-20s/首尾帧/原生伴音/运镜/自定义参数 Schema）', () => {
  for (const modelId of ['ltx2.5', 'ltx-2.5', 'ltx-2.5-pro']) {
    const caps = mediaCaps.resolveVideoModelCapabilities(modelId, { baseUrl: 'https://proxy.example/v1' });
    assert.equal(caps.family, 'ltx_2_5');
    assert.ok(caps.modes.includes('i2v_first_last'), `${modelId} 应开放首尾帧`);
    assert.ok(caps.resolutions.includes('4K'), `${modelId} 应开放 4K`);
    assert.ok(caps.durations.includes(20), `${modelId} 应开放 20s 时长`);
    assert.ok(caps.fpsOptions.includes(50), `${modelId} 应开放 50fps`);
    assert.equal(caps.supportsAudio, true);
    assert.equal(caps.supportsCameraControl, true);
    assert.equal(caps.supportsCustomParams, true);
    assert.ok(Array.isArray(caps.parameterSchema) && caps.parameterSchema.some((p) => p.key === 'fps'));
    assert.ok(caps.parameterSchema.some((p) => p.key === 'customParams'));
  }
});

test('CAP-02：从远端 /v1/models 元数据自动嗅探未知自定义视频模型能力并融合进 resolveVideoModelCapabilities', () => {
  const normalized = modelClassify.normalizeModelList({
    data: [
      {
        id: 'studio-custom-video-x9',
        owned_by: 'private-gateway',
        capabilities: {
          resolutions: ['1080p', '4K'],
          durations: [6, 12, 18],
          fps: [24, 60],
          supports_audio: true,
          camera_control: true,
          extra_params: ['motion_bucket', 'cfg_scale'],
        },
      },
    ],
  });
  assert.equal(normalized.length, 1);
  assert.ok(normalized[0].probedCapabilities, '应保留远端探测出的 probedCapabilities');

  const caps = mediaCaps.resolveVideoModelCapabilities('studio-custom-video-x9', {
    baseUrl: 'https://private.local/v1',
    cachedModels: normalized,
  });
  assert.equal(caps.autoProbed, true);
  assert.deepEqual(caps.resolutions, ['1080p', '4K']);
  assert.deepEqual(caps.durations, [6, 12, 18]);
  assert.deepEqual(caps.fpsOptions, [24, 60]);
  assert.deepEqual(caps.customParameterHints, ['motion_bucket', 'cfg_scale']);
});

test('DIR-01：原子建板视频卡片强制携带精确秒数与 OpenTV/LibTV 六要素（场景/情绪/景别/运镜/节拍/声景）并自动合成高表现力提示词', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-dir-vid-'));
  const boardsDir = path.join(tmpDir, 'boards');
  const projectsDir = path.join(tmpDir, 'projects');
  fs.mkdirSync(boardsDir, { recursive: true });
  fs.mkdirSync(projectsDir, { recursive: true });

  try {
    const handlers = createM2CommandHandlers({
      getInfiniteBoardsDir: () => boardsDir,
      getProjectsDir: () => projectsDir,
      getSessionsDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      infiniteBoardRepo,
      projectStore,
      onProjectsChanged: () => {},
    });
    const bus = createCommandBus({ handlers });

    const res = await bus.dispatch('infinite.buildStoryboard', {
      boardId: 'drama_director_v1',
      boardTitle: '赛博长安雨夜第 01 集',
      resetBoard: true,
      cards: [
        {
          id: 'vid_1',
          type: 'video',
          title: '镜 01 · 屋檐急停回眸',
          durationSec: 8,
          shotSize: '中近景 · 50mm 浅景深',
          cameraMove: 'dolly_in',
          scenePrompt: '雨夜长安飞檐瓦顶，远处霓虹灯笼红蓝冷暖交织，雨丝斜飞反光',
          moodPrompt: '悬疑紧迫且克制凄美，高反差冷青配暖琥珀',
          actionBeats: '0-3s 主角落地溅起水花稳住身形；3-8s 缓缓回眸目光凌厉，发丝随风轻扬',
          audioPrompt: '密集雨声敲打青瓦、急促喘息与低沉古筝鼓点渐起',
          fps: 25,
        },
        {
          // 故意漏填 durationSec，验证自动兜底补齐合规秒数永不缺失
          id: 'vid_2',
          type: 'video',
          title: '镜 02 · 长街疾驰',
          prompt: '主角沿湿滑石板长街高速奔跑',
        },
      ],
    }, { source: 'agent' });

    assert.equal(res.ok, true);
    const saved = infiniteBoardRepo.loadBoard(boardsDir, 'drama_director_v1');
    const v1 = saved.nodes.find((n) => n.id === 'vid_1');
    const v2 = saved.nodes.find((n) => n.id === 'vid_2');

    assert.equal(v1.data.durationSec, 8);
    assert.equal(v1.data.fps, 25);
    assert.equal(v1.data.generateAudio, true);
    assert.match(v1.data.prompt, /【时长】8s/);
    assert.match(v1.data.prompt, /【场景与光影】.*雨夜长安/);
    assert.match(v1.data.prompt, /【情绪与色调】.*悬疑紧迫/);
    assert.match(v1.data.prompt, /【分秒动作节拍】.*0-3s/);
    assert.match(v1.data.prompt, /【声景与音效对白】.*古筝鼓点/);

    assert.ok(Number(v2.data.durationSec) >= 4, '漏填秒数的视频卡也必须自动补齐合规秒数');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DIR-02：media-gen 视频请求体真实透传 fps / seed / camera_control / negative_prompt 与自定义 customParams（并屏蔽危险字段）', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-mg-ltx-'));
  let capturedBody = null;
  try {
    const fakeFetch = async (url, init = {}) => {
      if (init.method === 'POST') {
        capturedBody = JSON.parse(init.body || '{}');
        return new Response(JSON.stringify({ id: 'task_ltx_1', status: 'succeeded', video_url: 'https://cdn.example/out.mp4' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const mp4Header = Buffer.from('00000018667479706d703432', 'hex');
      const fakeMp4 = Buffer.concat([mp4Header, Buffer.alloc(8192, 0x11)]);
      return new Response(fakeMp4, {
        status: 200,
        headers: { 'Content-Type': 'video/mp4' },
      });
    };

    await mediaGen.callVideoGeneration({
      baseUrl: 'https://proxy.example/v1',
      apiKey: 'test-key',
      model: 'ltx2.5',
      prompt: directorVideoPrompt.composeCinematicVideoPrompt({
        durationSec: 6,
        scenePrompt: '黄昏海边礁石逆光',
        moodPrompt: '治愈温暖电影感',
        cameraMove: 'orbit',
        audioPrompt: '海浪拍岸与轻柔风声',
      }),
      durationSec: 6,
      resolution: '1080p',
      generateAudio: true,
      fps: 50,
      seed: 42,
      negativePrompt: 'blurry, watermark',
      cameraMove: 'orbit',
      customParams: { cfg_scale: 3.5, motion_bucket: 120, apiKey: 'should-not-override' },
      outMp4Path: path.join(tmpDir, 'ltx.mp4'),
      fetchImpl: fakeFetch,
    });

    assert.ok(capturedBody, '应捕获到发往 ltx2.5 的真实 POST 请求体');
    assert.equal(capturedBody.model, 'ltx2.5');
    assert.equal(capturedBody.fps, 50);
    assert.equal(capturedBody.seed, 42);
    assert.equal(capturedBody.camera_control, 'orbit');
    assert.equal(capturedBody.negative_prompt, 'blurry, watermark');
    assert.equal(capturedBody.generate_audio, true);
    assert.equal(capturedBody.cfg_scale, 3.5);
    assert.equal(capturedBody.motion_bucket, 120);
    assert.equal(capturedBody.apiKey, undefined, '自定义参数不得覆盖受保护字段');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
