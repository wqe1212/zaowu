'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const runner = require('../electron/services/workflow-runner.cjs');
const ffmpegComposer = require('../electron/services/ffmpeg-composer.cjs');
const finder = require('../electron/services/ffmpeg-finder.cjs');

const makeTmpDir = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `zaowu-vid-${name}-`));
const flow = (source, target) => ({ id: `e_${source}_${target}`, source, target, edgeType: 'flow' });

/** 生成一个极小合法测试 MP4，供真 FFmpeg 合成验证使用 */
function makeTinyTestMp4(ffmpegPath, outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  execFileSync(ffmpegPath, [
    '-y',
    '-f', 'lavfi', '-i', 'color=c=#223344:s=320x180:r=15:d=1',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    outPath,
  ], { stdio: 'ignore', timeout: 30000 });
  return outPath;
}

test('U301：kind=video 节点按分镜数调用注入的 videoGenerator、输出 videoClips 与 shotAssets，且 compose 优先拼接 videoClips', { timeout: 120000 }, async () => {
  const ff = finder.detectFfmpeg();
  const tmpDir = makeTmpDir('u301');
  const seedImgDir = path.join(tmpDir, 'seed-images');
  fs.mkdirSync(seedImgDir, { recursive: true });

  const samplePngPaths = [0, 1, 2].map((i) => {
    const p = path.join(seedImgDir, `shot-${i + 1}.png`);
    fs.writeFileSync(p, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, i + 1]));
    return p;
  });
  const baseClipPath = ff.ok ? makeTinyTestMp4(ff.ffmpegPath, path.join(tmpDir, 'base-sample.mp4')) : '';

  const sop = {
    schemaVersion: '1.0',
    meta: { id: 'test-video-pipeline', name: '逐镜视频与合成测试流' },
    inputs: [{ key: 'topic', label: '主题', type: 'text' }],
    nodes: [
      {
        id: 'n_shots',
        title: '01 分镜表',
        kind: 'llm',
        slot: 'llm',
        outputSchema: [{ key: 'shots', type: 'array' }],
      },
      {
        id: 'n_img',
        title: '02 逐镜首帧',
        kind: 'image',
        slot: 'image',
        inputMapping: [{ key: 'shots', source: '{{n_shots.shots}}' }],
        outputSchema: [{ key: 'visualFrames', type: 'array' }, { key: 'shotAssets', type: 'array' }],
      },
      {
        id: 'n_vid',
        title: '03 逐镜视频生成',
        kind: 'video',
        slot: 'video',
        inputMapping: [
          { key: 'shots', source: '{{n_shots.shots}}' },
          { key: 'visualFrames', source: '{{n_img.visualFrames}}' },
        ],
        outputSchema: [{ key: 'videoClips', type: 'array' }, { key: 'shotAssets', type: 'array' }],
      },
      {
        id: 'n_compose',
        title: '04 成片合成',
        kind: 'compose',
        slot: 'none',
        inputMapping: [
          { key: 'shots', source: '{{n_shots.shots}}' },
          { key: 'visualFrames', source: '{{n_img.visualFrames}}' },
          { key: 'videoClips', source: '{{n_vid.videoClips}}' },
        ],
        outputSchema: [{ key: 'mp4Path', type: 'string' }],
      },
    ],
    edges: [flow('n_shots', 'n_img'), flow('n_img', 'n_vid'), flow('n_vid', 'n_compose')],
  };

  const mockSessionObj = { id: 'mock-electron-session' };
  const mockBrowserWindow = function MockBrowserWindow() {};
  const videoCalls = [];
  const events = [];

  // 劫持 composeFilm 观察收到的 videoClips 与 visualFrames，若本机有 FFmpeg 则继续真实合成
  const origComposeFilm = ffmpegComposer.composeFilm;
  let capturedComposeArgs = null;
  ffmpegComposer.composeFilm = async (args) => {
    capturedComposeArgs = args;
    if (ff.ok) {
      return origComposeFilm(args);
    }
    const fakeOut = path.join(args.outDir, 'video-1080p.mp4');
    fs.mkdirSync(args.outDir, { recursive: true });
    fs.writeFileSync(fakeOut, Buffer.alloc(10240, 1));
    return {
      ok: true,
      mp4Path: fakeOut,
      vttPath: path.join(args.outDir, 'subtitles.zh.vtt'),
      callSheetPath: path.join(args.outDir, '拍摄通告单.html'),
      vttText: 'WEBVTT\n',
      totalDurationSec: 9,
    };
  };

  try {
    const run = runner.startWorkflowRun({
      runId: 'run_vid_001',
      sessionId: 'sess_vid_A',
      projectId: 'proj_vid_A',
      sop,
      inputs: { topic: '雨夜重逢', ratio: '16:9 横屏高清 (1920x1080)' },
      startFromNodeId: 'n_vid',
      initialContext: {
        n_shots: {
          shots: [
            { shotNo: 1, shotType: '特写', durationSec: 2, camera: '缓慢推进', visualPrompt: '雨滴落在伞骨上', narration: '雨一直下。' },
            { shotNo: 2, shotType: '中景', durationSec: 2, camera: '横移跟拍', visualPrompt: '林晓跑进旧巷', narration: '他跑进了老巷。' },
            { shotNo: 3, shotType: '近景', durationSec: 2, camera: '固定稳镜', visualPrompt: '门口灯光亮起', narration: '门开了。' },
          ],
        },
        n_img: {
          visualFrames: samplePngPaths.map((p, idx) => ({ shotNo: idx + 1, path: p, mediaKind: 'image', source: 'ai_image' })),
        },
      },
      ffmpegInfo: ff.ok ? ff : { ok: true, ffmpegPath: 'mock-ffmpeg', ffprobePath: '' },
      outputBaseDir: tmpDir,
      sessionObj: mockSessionObj,
      BrowserWindow: mockBrowserWindow,
      videoGenerator: async (params) => {
        videoCalls.push(params);
        fs.mkdirSync(path.dirname(params.outMp4Path), { recursive: true });
        if (baseClipPath && fs.existsSync(baseClipPath)) {
          fs.copyFileSync(baseClipPath, params.outMp4Path);
        } else {
          fs.writeFileSync(params.outMp4Path, Buffer.alloc(4096, params.shotIndex + 1));
        }
        return {
          videoPath: params.outMp4Path,
          durationSec: params.durationSec,
          modelUsed: 'mock-seedance-v1',
        };
      },
      onEvent: (ev) => events.push(ev),
    });

    const res = await run.promise;
    assert.equal(res.ok, true, res.error || '');

    // 1. 按分镜数精确调用 3 次，且透传 signal / sessionObj / BrowserWindow / imagePath
    assert.equal(videoCalls.length, 3, '应按 3 个分镜分别调用 3 次 videoGenerator');
    videoCalls.forEach((c, idx) => {
      assert.equal(c.shotIndex, idx);
      assert.equal(c.imagePath, samplePngPaths[idx], '应传入对应镜头的首帧参考图');
      assert.equal(c.sessionObj, mockSessionObj, '应透传 sessionObj');
      assert.equal(c.BrowserWindow, mockBrowserWindow, '应透传 BrowserWindow');
      assert.ok(c.signal && typeof c.signal.aborted === 'boolean', '应透传 AbortSignal');
    });

    // 2. 输出 videoClips 与规范 shotAssets
    const vidOut = res.context.n_vid;
    assert.equal(vidOut.videoClips.length, 3);
    assert.equal(vidOut.shotAssets.length, 3);
    assert.equal(vidOut.shotAssets[0].status, 'generated');
    assert.equal(vidOut.shotAssets[0].isPlaceholder, false);
    assert.ok(fs.existsSync(vidOut.videoClips[0].filePath));

    // 3. 合成环节收到 videoClips 并优先作为 mediaKind==='video' 拼接
    assert.ok(capturedComposeArgs, 'compose 节点必须调用 ffmpegComposer.composeFilm');
    assert.equal(capturedComposeArgs.videoClips.length, 3, 'composeFilm 必须收到上游 videoClips');
    assert.equal(capturedComposeArgs.visualFrames.length, 3);
    assert.ok(
      capturedComposeArgs.visualFrames.every((vf) => vf.mediaKind === 'video' && vf.filePath.endsWith('.mp4')),
      '合成环节必须优先使用上游 videoClips 视频片段而非静态图',
    );
    assert.ok(fs.existsSync(res.context.n_compose.mp4Path), '最终合成 MP4 必须存在');

    // 4. U201 事件补齐 sessionId / projectId / runId
    assert.ok(events.length > 0);
    for (const ev of events) {
      assert.equal(ev.runId, 'run_vid_001');
      assert.equal(ev.sessionId, 'sess_vid_A');
      assert.equal(ev.projectId, 'proj_vid_A');
    }
  } finally {
    ffmpegComposer.composeFilm = origComposeFilm;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('U301：未配置视频模型且未选择降级跳过时，明确抛出含 code=NO_VIDEO_MODEL 的错误', async () => {
  const tmpDir = makeTmpDir('no-model');
  const sop = {
    schemaVersion: '1.0',
    meta: { id: 'test-no-video-model', name: '无视频模型报错测试' },
    inputs: [{ key: 'topic', label: '主题', type: 'text' }],
    nodes: [
      { id: 'n_vid', title: '01 逐镜视频', kind: 'video', slot: 'video', outputSchema: [{ key: 'videoClips', type: 'array' }] },
    ],
    edges: [],
  };
  const events = [];
  try {
    const run = runner.startWorkflowRun({
      runId: 'run_no_vid',
      sessionId: 'sess_no_vid',
      projectId: 'proj_no_vid',
      sop,
      inputs: { topic: '测试无视频模型' },
      initialContext: {
        upstream: {
          shots: [{ shotNo: 1, durationSec: 4, visualPrompt: '雨夜街头', narration: '雨夜。' }],
        },
      },
      providerConfig: { baseUrl: '', apiKey: '', videoModel: '' },
      outputBaseDir: tmpDir,
      onEvent: (ev) => events.push(ev),
    });
    const res = await run.promise;
    assert.equal(res.ok, false);
    assert.equal(res.code, 'NO_VIDEO_MODEL', '失败结果必须携带 code: NO_VIDEO_MODEL');
    assert.match(res.error, /未配置视频模型/);
    const errEv = events.find((e) => e.type === 'node:error');
    assert.equal(errEv?.code, 'NO_VIDEO_MODEL');

    // 若用户显式选择降级跳过（forceLocalNodeIds），不报错且标记 _placeholder: true
    const fallbackRun = runner.startWorkflowRun({
      runId: 'run_vid_fallback',
      sop,
      inputs: { topic: '测试降级跳过' },
      initialContext: {
        upstream: {
          shots: [{ shotNo: 1, durationSec: 4, visualPrompt: '雨夜街头', narration: '雨夜。' }],
        },
      },
      providerConfig: {},
      forceLocalNodeIds: ['n_vid'],
      outputBaseDir: tmpDir,
    });
    const fbRes = await fallbackRun.promise;
    assert.equal(fbRes.ok, true, fbRes.error || '');
    assert.equal(fbRes.context.n_vid._placeholder, true);
    assert.equal(fbRes.context.n_vid.skippedVideoGen, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('U302 & X04 & AG13：生图节点三段拼接提示词、不写死角色套话、收集上游参考图并透传 sessionObj/BrowserWindow', async () => {
  const tmpDir = makeTmpDir('u302');
  const charRefImg = path.join(tmpDir, 'char-linxiao.png');
  const sceneRefImg = path.join(tmpDir, 'scene-alley.png');
  fs.writeFileSync(charRefImg, Buffer.from([137, 80, 78, 71, 1, 2, 3]));
  fs.writeFileSync(sceneRefImg, Buffer.from([137, 80, 78, 71, 4, 5, 6]));

  const sop = {
    schemaVersion: '1.0',
    meta: { id: 'test-img-u302', name: '生图参考与三段提示词测试' },
    inputs: [{ key: 'topic', label: '主题', type: 'text' }],
    nodes: [
      { id: 'n_char_look', title: '01 角色定妆图', kind: 'image', slot: 'image', outputSchema: [{ key: 'visualFrames', type: 'array' }] },
      {
        id: 'n_shot_img',
        title: '02 逐镜画面生成',
        kind: 'image',
        slot: 'image',
        inputMapping: [
          { key: 'shots', source: '{{n_script.shots}}' },
          { key: 'characterBible', source: '{{n_char.characterBible}}' },
          { key: 'sceneBible', source: '{{n_scene.sceneBible}}' },
          { key: 'characterRefs', source: '{{n_char_look.visualFrames}}' },
          { key: 'sceneRefs', source: '{{n_scene_look.visualFrames}}' },
        ],
        outputSchema: [{ key: 'visualFrames', type: 'array' }, { key: 'shotAssets', type: 'array' }],
      },
    ],
    edges: [flow('n_char_look', 'n_shot_img')],
  };

  const mockSessionObj = { name: 'session-ag13' };
  const mockBrowserWindow = function FakeWin() {};
  const imgCalls = [];

  try {
    const run = runner.startWorkflowRun({
      runId: 'run_u302',
      sop,
      inputs: { topic: '旧巷雨夜' },
      startFromNodeId: 'n_shot_img',
      initialContext: {
        n_char: { characterBible: '林晓：26岁外卖员，身穿湿透黄色雨衣，左眉小疤' },
        n_scene: { sceneBible: '1998年南方潮湿旧砖巷，暖黄路灯与青灰雨雾' },
        n_char_look: { visualFrames: [{ shotNo: 1, path: charRefImg, mediaKind: 'image' }] },
        n_scene_look: { visualFrames: [{ shotNo: 1, path: sceneRefImg, mediaKind: 'image' }] },
        n_script: {
          shots: [
            { shotNo: 1, durationSec: 4, visualPrompt: '林晓停在铁门前喘气，手里紧握牛皮纸盒' },
          ],
        },
      },
      outputBaseDir: tmpDir,
      sessionObj: mockSessionObj,
      BrowserWindow: mockBrowserWindow,
      imageGenerator: async (params) => {
        imgCalls.push(params);
        fs.mkdirSync(path.dirname(params.outPath), { recursive: true });
        fs.writeFileSync(params.outPath, Buffer.from([137, 80, 78, 71, 9, 9]));
        return { filePath: params.outPath, isPlaceholder: false };
      },
    });
    const res = await run.promise;
    assert.equal(res.ok, true, res.error || '');
    assert.equal(imgCalls.length, 1);

    const call = imgCalls[0];
    assert.ok(call.prompt.includes('26岁外卖员'), '提示词必须包含上游角色设定');
    assert.ok(call.prompt.includes('南方潮湿旧砖巷'), '提示词必须包含上游场景设定');
    assert.ok(call.prompt.includes('紧握牛皮纸盒'), '提示词必须包含本镜画面描述');
    assert.deepEqual(call.refImagePaths, [charRefImg, sceneRefImg], '必须收集上游角色图与场景图本地路径');
    assert.equal(call.sessionObj, mockSessionObj, 'AG13：必须透传 sessionObj');
    assert.equal(call.BrowserWindow, mockBrowserWindow, 'AG13：必须透传 BrowserWindow');

    // 不再写死硬编码角色与光影套话
    assert.equal(res.context.n_shot_img.styleBible.includes('写实电影柔和光线与色彩一致规范'), false);
    assert.equal(res.context.n_shot_img.characterBible.includes('统一人物与光影规范'), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('批次 4 真取消：外部 abortSignal 中断正在执行的视频生成任务', async () => {
  const tmpDir = makeTmpDir('abort');
  const sop = {
    schemaVersion: '1.0',
    meta: { id: 'test-abort', name: '外部信号取消测试' },
    inputs: [{ key: 'topic', label: '主题', type: 'text' }],
    nodes: [
      { id: 'n_vid', title: '01 逐镜视频', kind: 'video', slot: 'video', outputSchema: [{ key: 'videoClips', type: 'array' }] },
    ],
    edges: [],
  };
  const externalController = new AbortController();
  let calledCount = 0;

  try {
    const run = runner.startWorkflowRun({
      runId: 'run_ext_abort',
      sop,
      inputs: { topic: '取消测试' },
      initialContext: {
        n_shots: {
          shots: [1, 2, 3, 4].map((n) => ({ shotNo: n, durationSec: 3, visualPrompt: `镜头${n}` })),
        },
      },
      outputBaseDir: tmpDir,
      abortSignal: externalController.signal,
      videoGenerator: async ({ signal, outMp4Path }) => {
        calledCount += 1;
        if (calledCount === 1) {
          fs.mkdirSync(path.dirname(outMp4Path), { recursive: true });
          fs.writeFileSync(outMp4Path, Buffer.alloc(1024));
          externalController.abort(new Error('外部中断'));
          return { videoPath: outMp4Path };
        }
        assert.fail('取消后不应继续执行后续镜头');
      },
    });
    const res = await run.promise;
    assert.equal(res.cancelled, true);
    assert.equal(res.ok, false);
    assert.equal(calledCount, 1, '第 1 镜触发外部 abort 后应立刻中断，绝不跑第 2~4 镜');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
