'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mediaGen = require('../electron/services/media-gen.cjs');
const costRouter = require('../electron/services/cost-router.cjs');
const comfy = require('../shared/comfyui-adapter.cjs');
const htmlRenderer = require('../electron/services/html-renderer.cjs');
const motionRenderer = require('../electron/services/html-motion-renderer.cjs');
const stage3d = require('../electron/services/stage3d-renderer.cjs');
const composer = require('../electron/services/ffmpeg-composer.cjs');
const vlmQa = require('../electron/services/vlm-qa-service.cjs');
const nleExporter = require('../electron/services/nle-exporter.cjs');
const usageLedger = require('../electron/services/usage-ledger.cjs');

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

test('B4: extractMediaPath 安全解包字符串与对象返回值', () => {
  assert.equal(mediaGen.extractMediaPath('/a/b.png'), '/a/b.png');
  assert.equal(mediaGen.extractMediaPath({ ok: true, filePath: '/a/c.png' }), '/a/c.png');
  assert.equal(mediaGen.extractMediaPath({ ok: true, path: '/a/d.png' }), '/a/d.png');
  assert.equal(mediaGen.extractMediaPath({ ok: true, videoPath: '/a/e.mp4' }), '/a/e.mp4');
  assert.equal(mediaGen.extractMediaPath({ ok: true, imagePath: '/a/f.png' }), '/a/f.png');
  assert.equal(mediaGen.extractMediaPath(null), '');
  assert.equal(mediaGen.extractMediaPath({}), '');
});

test('B5: /images/edits 遇 502/503/504 绝不二次 POST /images/generations，且持久化 Idempotency-Key', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-b5-'));
  try {
    const refPng = path.join(tmpDir, 'ref.png');
    fs.writeFileSync(refPng, PNG_1X1);
    const outPng = path.join(tmpDir, 'out.png');
    const calls = [];
    let capturedIdempKey = '';

    await assert.rejects(
      () => mediaGen.callImageGeneration({
        baseUrl: 'https://img.example.test/v1',
        apiKey: 'k',
        model: 'img-edit-v1',
        prompt: 'product on marble table',
        refImagePaths: [refPng],
        outPngPath: outPng,
        userDataDir: tmpDir,
        maxTransientRetries: 0,
        fetchImpl: async (url, init = {}) => {
          calls.push({ url: String(url), method: init.method || 'GET' });
          if (init.headers?.['Idempotency-Key']) capturedIdempKey = init.headers['Idempotency-Key'];
          if (String(url).includes('/images/edits')) {
            return new Response('Bad Gateway', { status: 502 });
          }
          if (init.method === 'GET') {
            return new Response('Not Found', { status: 404 });
          }
          throw new Error(`禁止发起二次 POST: ${init.method} ${url}`);
        },
      }),
      (err) => err && err.code === 'EDITS_GATEWAY_ERROR_NO_FALLBACK' && err.possibleBilled === true && Boolean(err.idempotencyKey),
    );

    const postCalls = calls.filter((c) => c.method === 'POST');
    assert.equal(postCalls.length, 1, '遇 502 绝不能发起第二次 POST');
    assert.ok(postCalls[0].url.includes('/images/edits'));
    assert.ok(capturedIdempKey);
    const persisted = mediaGen.readIdempotencyRecord(tmpDir, capturedIdempKey);
    assert.ok(persisted, '必须持久化 Idempotency-Key 至任务表');
    assert.equal(persisted.status, 'gateway_uncertain');
    assert.equal(persisted.httpStatus, 502);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('B12 + cost-router: 视频生成准确累加 videoCount，且三档路由与预算熔断生效', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-cost-'));
  try {
    // 路由测试
    const draftRoute = costRouter.routeMediaRequest({
      kind: 'image',
      isDraft: true,
      providerConfig: { imageModels: ['flagship-pro', 'fast-flash-lite'] },
    });
    assert.equal(draftRoute.tier, 'draft');
    assert.equal(draftRoute.model, 'fast-flash-lite');

    const heroRoute = costRouter.routeMediaRequest({
      kind: 'video',
      reviewApproved: true,
      providerConfig: { videoModels: ['basic-lite', 'veo-3-pro'] },
    });
    assert.equal(heroRoute.tier, 'hero');
    assert.equal(heroRoute.model, 'veo-3-pro');

    // 预算熔断测试
    const blocked = costRouter.checkBudgetCircuitBreaker({
      budgetCapUsd: 1.0,
      spentUsd: 0.9,
      estimatedCostUsd: 0.5,
    });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.code, 'BUDGET_EXCEEDED');

    // 视频生成记账累加 videoCount
    const fakeMp4 = Buffer.concat([Buffer.from('00000018667479706d703432', 'hex'), Buffer.alloc(2048, 9)]);
    const outMp4 = path.join(tmpDir, 'vid.mp4');
    const vidRes = await mediaGen.callVideoGeneration({
      baseUrl: 'https://video.example.test',
      apiKey: 'k',
      model: 'vid-pro',
      providerId: 'vid-p',
      prompt: 'product reveal',
      durationSec: 4,
      outMp4Path: outMp4,
      userDataDir: tmpDir,
      tier: 'hero',
      pollIntervalMs: 5,
      fetchImpl: async (url) => {
        if (String(url).includes('/videos/generations')) {
          return new Response(JSON.stringify({ video_url: 'https://video.example.test/out.mp4' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(fakeMp4, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
      },
    });
    assert.equal(vidRes.ok, true);
    assert.equal(vidRes.filePath, outMp4);
    assert.equal(vidRes.tier, 'hero');
    const summary = usageLedger.getUsageSummary(tmpDir, { providerId: 'vid-p' });
    assert.equal(summary.total.videoCount, 1, '必须准确累加 videoCount');
    assert.ok(summary.models['vid-pro'], '必须传入 modelId 以便按模型统计');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('多协议补齐: OpenAI Responses 出图、DashScope 原生视频与 Lip-Sync 对口型', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-proto-'));
  try {
    // 1) OpenAI Responses 出图
    const outPng = path.join(tmpDir, 'resp.png');
    const rImg = await mediaGen.callImageGeneration({
      baseUrl: 'https://api.example.test/v1',
      apiKey: 'k',
      model: 'gpt-image-1',
      protocol: 'responses',
      prompt: 'minimalist perfume bottle',
      outPngPath: outPng,
      userDataDir: tmpDir,
      fetchImpl: async (url) => {
        assert.equal(String(url), 'https://api.example.test/v1/responses');
        return new Response(JSON.stringify({
          output: [{ type: 'image_generation_call', result: PNG_1X1.toString('base64') }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });
    assert.equal(rImg.ok, true);
    assert.equal(rImg.protocolFamily, 'openai_responses_image');
    assert.equal(fs.existsSync(outPng), true);

    // 2) DashScope 原生视频
    const fakeMp4 = Buffer.concat([Buffer.from('00000018667479706d703432', 'hex'), Buffer.alloc(2048, 2)]);
    const outVid = path.join(tmpDir, 'ds.mp4');
    const refPng = path.join(tmpDir, 'ref.png');
    fs.writeFileSync(refPng, PNG_1X1);
    const rVid = await mediaGen.callVideoGeneration({
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      apiKey: 'k',
      providerId: 'dashscope',
      model: 'wan2.5-i2v-preview',
      prompt: 'gentle camera zoom',
      refImagePaths: [refPng],
      videoMode: 'ref2v',
      resolution: '1080p',
      generateAudio: true,
      outMp4Path: outVid,
      pollIntervalMs: 5,
      fetchImpl: async (url, init = {}) => {
        if (String(url).includes('video-synthesis')) {
          const body = JSON.parse(init.body);
          assert.ok(body.input.ref_img_url, 'Ref2V 应透传 ref_img_url');
          assert.equal(body.parameters.audio, true, '应透传原生音频开关');
          return new Response(JSON.stringify({ output: { task_id: 'ds-task-1' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (String(url).includes('/api/v1/tasks/ds-task-1')) {
          return new Response(JSON.stringify({ output: { task_status: 'SUCCEEDED', video_url: 'https://cdn.example.test/ds.mp4' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(fakeMp4, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
      },
    });
    assert.equal(rVid.ok, true);
    assert.equal(rVid.taskId, 'ds-task-1');

    // 3) Lip-Sync 适配器
    const outLip = path.join(tmpDir, 'lip.mp4');
    const audioWav = path.join(tmpDir, 'a.wav');
    fs.writeFileSync(audioWav, Buffer.alloc(128, 1));
    fs.writeFileSync(outVid, fakeMp4);
    const rLip = await mediaGen.callLipSyncGeneration({
      baseUrl: 'https://lipsync.example.test/v1',
      apiKey: 'k',
      model: 'lipsync-v1',
      videoPath: outVid,
      audioPath: audioWav,
      outMp4Path: outLip,
      userDataDir: tmpDir,
      fetchImpl: async (url) => {
        if (String(url).includes('/lipsync/generations')) {
          return new Response(JSON.stringify({ video_url: 'https://lipsync.example.test/r.mp4' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(fakeMp4, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
      },
    });
    assert.equal(rLip.ok, true);
    assert.equal(rLip.state, 'done');
    assert.equal(fs.existsSync(outLip), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ComfyUI 自定义工作流: 自动识别槽位并动态注入参数执行', async () => {
  const customWf = {
    1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'base.safetensors' } },
    2: { class_type: 'CLIPTextEncode', inputs: { text: 'old pos', clip: ['1', 1] } },
    3: { class_type: 'CLIPTextEncode', inputs: { text: 'old neg', clip: ['1', 1] } },
    4: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } },
    5: { class_type: 'LoadImage', inputs: { image: 'init.png' } },
    6: { class_type: 'KSampler', inputs: { seed: 1, steps: 10, denoise: 0.7, model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0] } },
  };
  const info = comfy.inspectCustomWorkflow(customWf);
  assert.equal(info.slots.prompt[0].nodeId, '2');
  assert.equal(info.slots.negative[0].nodeId, '3');
  assert.equal(info.slots.width[0].nodeId, '4');
  assert.equal(info.slots.image_input[0].nodeId, '5');
  assert.equal(info.slots.seed[0].nodeId, '6');

  const injected = comfy.injectWorkflowParams(customWf, {
    prompt: 'studio watch',
    negative: 'blurry',
    seed: 99,
    width: 1080,
    height: 1350,
    steps: 28,
    denoise: 0.85,
    image_input: 'watch.png',
  });
  assert.equal(injected.workflow['2'].inputs.text, 'studio watch');
  assert.equal(injected.workflow['3'].inputs.text, 'blurry');
  assert.equal(injected.workflow['4'].inputs.width, 1080);
  assert.equal(injected.workflow['4'].inputs.height, 1350);
  assert.equal(injected.workflow['5'].inputs.image, 'watch.png');
  assert.equal(injected.workflow['6'].inputs.seed, 99);
  assert.equal(injected.workflow['6'].inputs.steps, 28);
  assert.equal(injected.workflow['6'].inputs.denoise, 0.85);
});

test('B6 + 确定性时钟 + 通用 3D GLB/GLTF 导演台', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-b6-'));
  try {
    let seenPrefs = null;
    class MockWin {
      constructor(opts) {
        seenPrefs = opts.webPreferences;
        this.webContents = {
          executeJavaScript: async () => true,
          capturePage: async () => ({ getSize: () => ({ width: 320, height: 180 }), resize: () => ({ toPNG: () => PNG_1X1 }), toPNG: () => PNG_1X1 }),
        };
      }
      async loadFile() {}
      isDestroyed() { return false; }
      destroy() {}
    }

    await htmlRenderer.captureHtmlAnimationFrames(
      '<!doctype html><!-- ZAOWU_LOCAL_THREE --><html><head></head><body><div>hi</div></body></html>',
      { width: 320, height: 180, durationSec: 0.5, fps: 4, outDir: tmpDir },
      { BrowserWindow: MockWin, settleMs: 0 },
    );
    assert.equal(seenPrefs.webSecurity, true, '绝不允许通过 HTML 注释关闭 webSecurity');
    assert.equal(seenPrefs.sandbox, true, '必须始终保持 sandbox: true');

    // 受控只读资产协议拦截越界路径
    let handler = null;
    const protoRes = htmlRenderer.registerLocalAssetProtocol({ handle: (_s, fn) => { handler = fn; } }, [tmpDir]);
    assert.equal(protoRes.ok, true);
    const forbidden = handler({ url: 'zaowu-asset://local/etc/passwd' });
    assert.equal(forbidden.status, 403);

    // 虚拟确定性时钟
    const clocked = motionRenderer.injectDeterministicClock('<html><head></head><body></body></html>', { fps: 24 });
    assert.match(clocked, /__zaowuClockStep/);
    assert.match(clocked, /ZaowuMotion/);

    // 3D 通用 GLB/GLTF + 三点布光 + Agent/MCP 服务函数
    const fakeGlb = path.join(tmpDir, 'product.glb');
    fs.writeFileSync(fakeGlb, Buffer.from('glTFmock'));
    const asset = stage3d.inspectModelAsset(fakeGlb);
    assert.equal(asset.ok, true);
    assert.equal(stage3d.listLightingPresets().length, 4);
    assert.equal(stage3d.listCameraPresets().length, 5);
    const rendered = stage3d.renderProductAsset3d({
      modelPath: fakeGlb,
      lightingPreset: 'dramatic_rim',
      cameraPreset: 'low_hero',
      durationSec: 4,
    });
    assert.equal(rendered.ok, true);
    assert.match(rendered.html, /GLTFLoader/);
    assert.equal(/ZAOWU_LOCAL_THREE/.test(rendered.html), false);
    assert.equal(/https?:\/\//.test(rendered.html), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ffmpeg-composer 4:5 画幅与指纹缓存 + VLM 质检闭环 + NLE 剪映/FCPXML 导出', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-nle-'));
  try {
    // 4:5 画幅
    assert.deepEqual(composer.resolveOutputDimensions({ aspectRatio: '4:5' }), { width: 1080, height: 1350 });
    assert.deepEqual(mediaGen.resolveStoryboardDimensions('4:5'), { width: 1080, height: 1350 });

    // 分段内容指纹稳定性与单镜变更感知
    const f1 = composer.computeSegmentFingerprint({ shotIndex: 0, shotNo: 1, durationSec: 4, width: 1080, height: 1350, transition: 'fade' });
    const f2 = composer.computeSegmentFingerprint({ shotIndex: 0, shotNo: 1, durationSec: 4, width: 1080, height: 1350, transition: 'fade' });
    const f3 = composer.computeSegmentFingerprint({ shotIndex: 0, shotNo: 1, durationSec: 5, width: 1080, height: 1350, transition: 'fade' });
    assert.equal(f1, f2);
    assert.notEqual(f1, f3);

    // VLM 质检解析与闭环（Mock VLM 低分给建议）
    const blackSegs = vlmQa.parseBlackDetectLog('black_start:0.1 black_end:0.9 black_duration:0.8');
    assert.equal(blackSegs.length, 1);
    assert.equal(blackSegs[0].durationSec, 0.8);
    const sampleImg = path.join(tmpDir, 'sample.png');
    fs.writeFileSync(sampleImg, Buffer.concat([PNG_1X1, Buffer.alloc(1024, 3)]));
    const qaRes = await vlmQa.runVisualQaCheck({
      mediaPath: sampleImg,
      originalPrompt: 'bottle photo',
      brandColors: ['teal', 'cream'],
      passScore: 80,
      vlmConfig: { baseUrl: 'https://vlm.example.test/v1', apiKey: 'k', model: 'vlm-1' },
      fetchImpl: async () => new Response(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              visualConsistency: 60,
              textIntegrity: 55,
              composition: 68,
              avSync: 90,
              brandColorMatch: 62,
              issues: ['文字出现乱码'],
              retryAdvice: ['移除杂乱背景文字并重抽'],
              revisedPrompt: 'clean minimalist bottle photo, teal accent',
            }),
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    });
    assert.equal(qaRes.ok, true);
    assert.equal(qaRes.passed, false);
    assert.equal(qaRes.usedVlm, true);
    assert.ok(qaRes.revisedPrompt.includes('minimalist'));

    // NLE 剪映草稿 & FCPXML 1.9 导出
    const nleRes = nleExporter.exportNlePackage({
      outDir: path.join(tmpDir, 'nle'),
      draftName: '测试广告片',
      width: 1080,
      height: 1350,
      fps: 25,
      clips: [{ path: sampleImg, title: '主视觉', durationSec: 3, mediaKind: 'image', keyframes: [{ property: 'scale', timeSec: 0, value: 1 }, { property: 'scale', timeSec: 3, value: 1.08 }] }],
      voiceTracks: [{ audioPath: path.join(tmpDir, 'vo.wav'), durationSec: 2.5 }],
      bgmTrack: { path: path.join(tmpDir, 'bgm.mp3'), durationSec: 3, volume: 0.25 },
      sfxTracks: [{ path: path.join(tmpDir, 'whoosh.wav'), startSec: 1.0, durationSec: 0.5 }],
      subtitles: [{ text: '新品上市', startSec: 0, endSec: 2.5 }],
    });
    assert.equal(nleRes.ok, true);
    const draftContent = JSON.parse(fs.readFileSync(nleRes.jianying.draftContentPath, 'utf8'));
    assert.equal(draftContent.tracks.length, 5);
    assert.ok(fs.existsSync(nleRes.jianying.draftMetaPath));
    const xmlText = fs.readFileSync(nleRes.fcpxml.outPath, 'utf8');
    assert.match(xmlText, /<fcpxml version="1\.9">/);
    assert.match(xmlText, /新品上市/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
