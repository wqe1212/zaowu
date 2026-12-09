'use strict';
/**
 * 媒体生图参考一致性、画幅分辨率、AG13 防伪造、U306 占位标记、U301 视频优先拼接与批次 4 真取消单元测试
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const mediaGen = require('../electron/services/media-gen.cjs');
const webMemberBridge = require('../electron/services/web-member-bridge.cjs');
const infiniteRunner = require('../electron/services/infinite-runner.cjs');
const ffmpegComposer = require('../electron/services/ffmpeg-composer.cjs');
const ttsEngine = require('../electron/services/tts-engine.cjs');
const ffmpegFinder = require('../electron/services/ffmpeg-finder.cjs');

function makeTempDir(prefix = 'zaowu-ref-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeSamplePng(filePath, w = 64, h = 64) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const buf = infiniteRunner.createSolidPngBuffer(w, h, 42, 118, 184);
  fs.writeFileSync(filePath, buf);
  return filePath;
}

function getRealFfmpeg() {
  const info = ffmpegFinder.detectFfmpeg('');
  if (info?.ok && info.ffmpegPath) return info;
  const envPath = process.env.FFMPEG_PATH || '';
  if (envPath && fs.existsSync(envPath)) {
    const probe = path.join(path.dirname(envPath), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
    return { ok: true, ffmpegPath: envPath, ffprobePath: fs.existsSync(probe) ? probe : '' };
  }
  return { ok: false, ffmpegPath: '', ffprobePath: '' };
}

function probeVideoDimensions(ffprobePath, mp4Path) {
  const out = execFileSync(
    ffprobePath,
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=s=x:p=0', mp4Path],
    { encoding: 'utf8', timeout: 8000, windowsHide: true },
  ).trim();
  const m = /^(\d+)x(\d+)$/.exec(out);
  assert.ok(m, `ffprobe 应返回合法宽高，实际：${out}`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

test('1. CV24：1:1 画幅严格映射 1024x1024，9:16 映射 1024x1792，16:9 映射 1792x1024', async () => {
  assert.equal(mediaGen.resolveImageSize('1:1'), '1024x1024');
  assert.equal(mediaGen.resolveImageSize('9:16'), '1024x1792');
  assert.equal(mediaGen.resolveImageSize('16:9'), '1792x1024');

  const tmp = makeTempDir();
  try {
    const capturedBodies = [];
    const pngB64 = infiniteRunner.createSolidPngBuffer(32, 32, 80, 120, 200).toString('base64');
    const outPng = path.join(tmp, 'square.png');

    await mediaGen.callImageGeneration({
      baseUrl: 'https://mock-gateway.local',
      apiKey: 'sk-test',
      model: 'gpt-image-1',
      prompt: '方形电影封面构图',
      aspectRatio: '1:1',
      outPngPath: outPng,
      fetchImpl: async (_url, opts) => {
        capturedBodies.push(JSON.parse(opts.body));
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ b64_json: pngB64 }] }),
        };
      },
    });

    assert.equal(capturedBodies.length, 1);
    assert.equal(capturedBodies[0].size, '1024x1024');
    assert.equal(fs.existsSync(outPng) && fs.statSync(outPng).size > 20, true);
  } finally {
    await new Promise((r) => setTimeout(r, 150));
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 }); } catch {}
  }
});

test('2. CV06 + U302：上游参考图与 3D 机位截图作为 refImagePaths 透传 /images/edits，404 时降级并显式告知不支持', async () => {
  const tmp = makeTempDir();
  try {
    const refCardImg = writeSamplePng(path.join(tmp, 'ref-card.png'), 64, 64);
    const stage3dSnap = writeSamplePng(path.join(tmp, 'stage3d-snap.png'), 64, 64);
    const pngB64 = infiniteRunner.createSolidPngBuffer(32, 32, 20, 160, 120).toString('base64');

    // 2a) 无限画布生图节点同时收集上游参考图 + 3D 机位截图并命中 /images/edits
    const calledUrls = [];
    let formHasImages = false;
    const drawRes = await infiniteRunner.runInfiniteImageDraw({
      boardId: 'board_cv06',
      nodeId: 'node_img_1',
      prompt: '保持角色服装与 3D 机位一致',
      refImagePaths: [refCardImg],
      stage3d: { snapshotPath: stage3dSnap, shotType: '中近景', focalMm: 35 },
      count: 1,
      aspectRatio: '1:1',
      outDir: tmp,
      providerConfig: {
        baseUrl: 'https://mock-edits.local',
        apiKey: 'sk-ref-test',
        imageModel: 'gpt-image-1',
      },
      fetchImpl: async (url, opts) => {
        calledUrls.push(String(url));
        if (String(url).includes('/images/edits')) {
          assert.equal(opts.body instanceof FormData, true, '带参考图时必须发送 FormData');
          const imgs = opts.body.getAll('image[]');
          formHasImages = imgs.length === 2;
          assert.equal(opts.body.get('size'), '1024x1024');
          return {
            ok: true,
            status: 200,
            json: async () => ({ data: [{ b64_json: pngB64 }] }),
          };
        }
        throw new Error(`不应走非 edits 端点：${url}`);
      },
    });

    assert.equal(calledUrls.some((u) => u.includes('/images/edits')), true);
    assert.equal(formHasImages, true, '必须同时携带 3D 机位截图与上游参考图共 2 张');
    assert.equal(drawRes.refImagePaths.length, 2);
    assert.equal(drawRes.variants[0].refImageUsed, true);
    assert.equal(Boolean(drawRes.variants[0]._placeholder), false);

    // 2b) /images/edits 返回 404 时自动回退 /images/generations JSON image_url，仍携带参考图（不静默降级无图）
    let genBody = null;
    const fallbackRes = await mediaGen.callImageGeneration({
      baseUrl: 'https://mock-no-edits.local',
      apiKey: 'sk-ref-test',
      model: 'dall-e-3',
      prompt: '角色一致测试',
      aspectRatio: '1:1',
      refImagePaths: [refCardImg],
      outPngPath: path.join(tmp, 'fallback.png'),
      fetchImpl: async (url, init = {}) => {
        if (String(url).includes('/images/edits')) {
          return { ok: false, status: 404, json: async () => ({}) };
        }
        genBody = JSON.parse(init.body || '{}');
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ b64_json: pngB64 }] }),
        };
      },
    });
    assert.equal(fallbackRes.ok, true);
    assert.equal(fallbackRes.refImageUsed, true);
    assert.equal(fallbackRes.refImageUnsupported, false);
    assert.ok(String(genBody?.image_url || '').startsWith('data:image/'), '回退 generations 必须携带 image_url 参考图');
  } finally {
    await new Promise((r) => setTimeout(r, 150));
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 }); } catch {}
  }
});

test('3. AG13 + U306：废弃网页反代通道拒绝执行；占位图与占位文显式透传 _placeholder: true', async () => {
  const tmp = makeTempDir();
  try {
    const outImg = path.join(tmp, 'ag13-blocked.png');
    await assert.rejects(
      () => webMemberBridge.executeWebSessionMediaGen({
        providerId: 'google_gemini',
        kind: 'image',
        model: 'gemini-web-imagen',
        prompt: '真实人像摄影',
        aspectRatio: '16:9',
        outPath: outImg,
        userDataDir: tmp,
        sessionObj: null,
      }),
      /已移除/,
    );
    assert.equal(fs.existsSync(outImg), false, 'AG13：不得写出伪造的 AI 图像文件');

    // U306：无限画布无模型生图兜底必须带 _placeholder: true
    const localDraw = await infiniteRunner.runInfiniteImageDraw({
      boardId: 'board_u306',
      nodeId: 'img_placeholder',
      prompt: '城市清晨街道',
      count: 1,
      outDir: tmp,
      providerConfig: {},
    });
    assert.equal(localDraw._placeholder, true);
    assert.equal(localDraw.variants[0]._placeholder, true);

    // U306：无限画布无模型文本兜底必须带 _placeholder: true
    const localText = await infiniteRunner.runInfiniteTextGen({
      boardId: 'board_u306',
      nodeId: 'txt_placeholder',
      prompt: '写一段环保主题短片分镜',
      providerConfig: {},
    });
    assert.equal(localText._placeholder, true);

    // U306：media-gen 无模型分镜帧兜底带 _placeholder: true
    const frames = await mediaGen.resolveShotVisuals({
      shots: [{ shotNo: 1, visualPrompt: '雨后公园长椅', durationSec: 3 }],
      outDir: path.join(tmp, 'frames'),
      providerConfig: {},
    });
    assert.equal(frames[0]._placeholder, true);
  } finally {
    await new Promise((r) => setTimeout(r, 150));
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 }); } catch {}
  }
});

test('4. CV08 + U301：9:16 竖屏动态分辨率不写死 1280x720，且 composeFilm 优先拼接上游 videoClips', async (t) => {
  assert.deepEqual(ffmpegComposer.resolveOutputDimensions({ aspectRatio: '9:16' }), { width: 1080, height: 1920 });
  assert.deepEqual(ffmpegComposer.resolveOutputDimensions({ aspectRatio: '1:1' }), { width: 1080, height: 1080 });
  assert.deepEqual(infiniteRunner.resolveCanvasDimensions({ aspectRatio: '9:16' }), { width: 720, height: 1280, aspectRatio: '9:16' });
  assert.deepEqual(infiniteRunner.resolveCanvasDimensions({ aspectRatio: '1:1' }), { width: 1080, height: 1080, aspectRatio: '1:1' });

  const ff = getRealFfmpeg();
  if (!ff.ok || !ff.ffmpegPath || !ff.ffprobePath) {
    t.skip('当前环境缺少 FFmpeg/FFprobe，跳过实机 MP4 合成尺寸校验');
    return;
  }

  const tmp = makeTempDir();
  try {
    // 用 FFmpeg 造一段 1 秒 720x1280 的 9:16 竖屏测试视频片段
    const vertClipPath = path.join(tmp, 'vert-clip.mp4');
    execFileSync(
      ff.ffmpegPath,
      ['-y', '-f', 'lavfi', '-i', 'color=c=#224466:s=720x1280:d=1:r=24', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', vertClipPath],
      { timeout: 15000, stdio: 'ignore' },
    );
    const dummyImg = writeSamplePng(path.join(tmp, 'static-fallback.png'), 128, 72);

    // 4a) ffmpeg-composer：传入 videoClips + visualFrames + aspectRatio='9:16'，应优先拼接 videoClips 并输出 1080x1920
    const filmDir = path.join(tmp, 'film-9-16');
    const composed = await ffmpegComposer.composeFilm({
      ffmpegPath: ff.ffmpegPath,
      projectTitle: '竖屏城市短片',
      shots: [{ shotNo: 1, durationSec: 1.5, visualPrompt: '竖屏镜头' }],
      visualFrames: [{ shotNo: 1, path: dummyImg, mediaKind: 'image' }],
      videoClips: [{ shotNo: 1, shotIndex: 0, path: vertClipPath }],
      outDir: filmDir,
      aspectRatio: '9:16',
      burnSubtitles: false,
    });
    assert.equal(composed.ok, true);
    assert.equal(composed.usedVideoClipsCount, 1, 'U301：存在上游 videoClips 时必须优先使用视频片段');
    assert.equal(composed.width, 1080);
    assert.equal(composed.height, 1920);
    const probedFilm = probeVideoDimensions(ff.ffprobePath, composed.mp4Path);
    assert.deepEqual(probedFilm, { width: 1080, height: 1920 }, 'CV08：9:16 合成成片实测分辨率必须为 1080x1920');

    // 4b) infinite-runner：不传 aspectRatio 时按首个竖屏素材自动探测为 720x1280（不写死 1280x720）
    const infRes = await infiniteRunner.runInfiniteComposeGen({
      boardId: 'board_cv08',
      nodeId: 'compose_vert',
      videoPaths: [vertClipPath],
      outDir: tmp,
      ffmpegInfo: ff,
    });
    assert.equal(infRes.width, 720);
    assert.equal(infRes.height, 1280);
    const probedInf = probeVideoDimensions(ff.ffprobePath, infRes.videoPath);
    assert.deepEqual(probedInf, { width: 720, height: 1280 }, 'CV08：未传画幅时按首个竖屏素材探测应输出 720x1280');

    // 4c) infinite-runner：显式 1:1 应输出 1080x1080
    const sqRes = await infiniteRunner.runInfiniteComposeGen({
      boardId: 'board_cv08',
      nodeId: 'compose_sq',
      videoPaths: [vertClipPath],
      aspectRatio: '1:1',
      outDir: tmp,
      ffmpegInfo: ff,
    });
    const probedSq = probeVideoDimensions(ff.ffprobePath, sqRes.videoPath);
    assert.deepEqual(probedSq, { width: 1080, height: 1080 });
  } finally {
    await new Promise((r) => setTimeout(r, 150));
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 }); } catch {}
  }
});

test('5. 批次 4 真取消：cancelInfiniteNode / cancelNode、ffmpegComposer 与 ttsEngine 收到 AbortSignal 立即终止', async () => {
  assert.equal(typeof infiniteRunner.cancelInfiniteNode, 'function');
  assert.equal(typeof infiniteRunner.cancelNode, 'function');

  const tmp = makeTempDir();
  try {
    // 5a) 无限画布运行中调用 cancelInfiniteNode 立即中止 fetch，且绝不回退占位图
    const drawPromise = infiniteRunner.runInfiniteImageDraw({
      boardId: 'board_cancel',
      nodeId: 'node_cancel_1',
      prompt: '慢速生图取消验证',
      count: 1,
      outDir: tmp,
      providerConfig: {
        baseUrl: 'https://mock-slow.local',
        apiKey: 'sk-cancel',
        imageModel: 'gpt-image-1',
      },
      fetchImpl: (_url, opts) => new Promise((_resolve, reject) => {
        const onAbort = () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        };
        if (opts?.signal?.aborted) return onAbort();
        opts?.signal?.addEventListener('abort', onAbort, { once: true });
      }),
    });

    await new Promise((r) => setTimeout(r, 30));
    const cancelRes = infiniteRunner.cancelInfiniteNode({ boardId: 'board_cancel', nodeId: 'node_cancel_1' });
    assert.equal(cancelRes.ok, true);
    assert.equal(cancelRes.cancelled, true);
    await assert.rejects(drawPromise, (err) => err?.name === 'AbortError' || err?.aborted === true);

    // 5b) ttsEngine 远端请求挂起时 abort 立即抛出 AbortError，绝不降级到 Windows SAPI
    const ttsCtrl = new AbortController();
    const ttsPromise = ttsEngine.synthesizeShotAudio({
      shot: { shotNo: 1, narration: '这是一段需要立即中止的配音文本', durationSec: 3 },
      index: 0,
      outDir: tmp,
      providerConfig: { baseUrl: 'https://mock-tts.local', apiKey: 'sk-tts', ttsModel: 'tts-1' },
      abortSignal: ttsCtrl.signal,
      fetchImpl: (_url, opts) => new Promise((_resolve, reject) => {
        const onAbort = () => {
          const e = new Error('tts aborted');
          e.name = 'AbortError';
          reject(e);
        };
        if (opts?.signal?.aborted) return onAbort();
        opts?.signal?.addEventListener('abort', onAbort, { once: true });
      }),
    });
    setTimeout(() => ttsCtrl.abort(), 25);
    await assert.rejects(ttsPromise, (err) => err?.name === 'AbortError' || err?.aborted === true);

    // 5c) ffmpegComposer 收到 AbortSignal 立即中止（包括已取消信号与运行中实时 kill 子进程）
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
      ffmpegComposer.composeFilm({
        ffmpegPath: 'ffmpeg',
        shots: [{ shotNo: 1, durationSec: 2 }],
        outDir: path.join(tmp, 'aborted-pre'),
        abortSignal: preAborted.signal,
      }),
      (err) => err?.name === 'AbortError' || err?.aborted === true,
    );

    const ff = getRealFfmpeg();
    if (ff.ok && ff.ffmpegPath) {
      const liveCtrl = new AbortController();
      const composePromise = ffmpegComposer.composeFilm({
        ffmpegPath: ff.ffmpegPath,
        shots: [
          { shotNo: 1, durationSec: 8 },
          { shotNo: 2, durationSec: 8 },
        ],
        outDir: path.join(tmp, 'aborted-live'),
        aspectRatio: '16:9',
        burnSubtitles: false,
        abortSignal: liveCtrl.signal,
      });
      setTimeout(() => liveCtrl.abort(), 80);
      const t0 = Date.now();
      await assert.rejects(composePromise, (err) => err?.name === 'AbortError' || err?.aborted === true);
      assert.equal(Date.now() - t0 < 5000, true, 'abort 后应立即 kill ffmpeg 子进程退出');
    }
  } finally {
    await new Promise((r) => setTimeout(r, 150));
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 }); } catch {}
  }
});
