'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const mediaGen = require('../electron/services/media-gen.cjs');
const { createAgentOrchestrator } = require('../electron/services/agent-orchestrator.cjs');
const ffmpegHelper = require('../electron/services/ffmpeg-composer.cjs');

const ROOT = path.resolve(__dirname, '..');

function findFfmpegBins() {
  try {
    const info = ffmpegHelper.detectFfmpeg();
    if (info?.ok && info.ffmpegPath && fs.existsSync(info.ffmpegPath)) {
      return {
        ffmpegPath: info.ffmpegPath,
        ffprobePath: info.ffprobePath || path.join(path.dirname(info.ffmpegPath), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'),
      };
    }
  } catch {}
  const toolBin = String(process.env.ZAOWU_FFMPEG_BIN || '').trim();
  if (!toolBin) return { ffmpegPath: '', ffprobePath: '' };
  const ffmpegExe = path.join(toolBin, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  const ffprobeExe = path.join(toolBin, process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
  if (fs.existsSync(ffmpegExe)) {
    return { ffmpegPath: ffmpegExe, ffprobePath: fs.existsSync(ffprobeExe) ? ffprobeExe : '' };
  }
  return { ffmpegPath: '', ffprobePath: '' };
}

test('GEN-01: media-gen.callVideoGeneration 通用异步 /api/v1/videos/generate + 瞬断容错 + 延迟写回 URL', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-gen01-'));
  try {
    const outMp4 = path.join(tmpDir, 'out.mp4');
    const calls = [];
    let pollCount = 0;
    const fakeMp4 = Buffer.concat([Buffer.from('00000018667479706d703432', 'hex'), Buffer.alloc(2048, 7)]);

    const res = await mediaGen.callVideoGeneration({
      baseUrl: 'https://api.example.test',
      apiKey: 'test-key',
      model: 'generic-video-v1',
      prompt: 'sunrise over calm river',
      durationSec: 5,
      aspectRatio: '16:9',
      outMp4Path: outMp4,
      pollIntervalMs: 10,
      maxPollAttempts: 20,
      fetchImpl: async (url, init = {}) => {
        calls.push({ url, method: init.method || 'GET', body: init.body });
        if (url.endsWith('/v1/videos/generations') || url.endsWith('/v1/videos') || url.endsWith('/v1/video/generations')) {
          return new Response('not found', { status: 404 });
        }
        if (url === 'https://api.example.test/api/v1/videos/generate') {
          const parsed = JSON.parse(init.body);
          assert.equal(parsed.canvas, '16:9');
          return new Response(JSON.stringify({
            code: 0,
            data: { id: 'task-generic-1', status: 'running' },
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url === 'https://api.example.test/api/v1/videos/tasks/task-generic-1') {
          pollCount += 1;
          if (pollCount === 1) {
            const err = new Error('fetch failed');
            err.code = 'ECONNRESET';
            throw err;
          }
          if (pollCount === 2) {
            // completed 但尚未写回 video_url
            return new Response(JSON.stringify({
              code: 0,
              data: { id: 'task-generic-1', status: 'completed' },
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          return new Response(JSON.stringify({
            code: 0,
            data: { id: 'task-generic-1', status: 'completed', video_url: '/v1/videos/files/sample.mp4' },
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url === 'https://api.example.test/v1/videos/files/sample.mp4') {
          return new Response(fakeMp4, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        }
        throw new Error(`unexpected url: ${url}`);
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.taskId, 'task-generic-1');
    assert.equal(fs.existsSync(outMp4), true);
    assert.equal(fs.readFileSync(outMp4).length, fakeMp4.length);
    assert.equal(pollCount, 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GEN-02: media-gen.callImageGeneration 遇 400 尺寸/格式限制自动降级 1024x1024 并保真下载', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-gen02-'));
  try {
    const outPng = path.join(tmpDir, 'img.png');
    const bodies = [];
    const reqIds = [];
    const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');

    const res = await mediaGen.callImageGeneration({
      baseUrl: 'https://img.example.test',
      apiKey: 'test-key',
      model: 'generic-img-v2',
      prompt: 'warm lighthouse at dawn',
      aspectRatio: '16:9',
      outPngPath: outPng,
      returnMeta: true,
      fetchImpl: async (url, init = {}) => {
        if (url === 'https://img.example.test/v1/images/generations') {
          reqIds.push(init.headers['X-Request-Id'] || '');
          const body = JSON.parse(init.body);
          bodies.push(body);
          if (bodies.length === 1) {
            return new Response(JSON.stringify({
              error: { message: 'this model only produces 1K images; ask for 1024x1024 or auto instead of "1792x1024"' },
            }), { status: 400, headers: { 'Content-Type': 'application/json' } });
          }
          return new Response(JSON.stringify({
            data: [{ url: '/v1/images/files/res.png' }],
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url === 'https://img.example.test/v1/images/files/res.png') {
          return new Response(tinyPng, { status: 200, headers: { 'Content-Type': 'image/png' } });
        }
        throw new Error(`unexpected url: ${url}`);
      },
    });

    assert.equal(res.ok, true);
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0].size, '1792x1024');
    assert.equal(bodies[1].size, '1024x1024');
    assert.equal('response_format' in bodies[1], false);
    assert.ok(reqIds[0] && reqIds[0] === reqIds[1], '降级重试必须沿用同一 X-Request-Id');
    assert.equal(fs.existsSync(outPng), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GEN-03: callVideoGeneration 诚实探测并返回 ffprobe 真实单镜时长，不做静默拼接凑时长', async (t) => {
  const { ffmpegPath, ffprobePath } = findFfmpegBins();
  if (!ffmpegPath || !ffprobePath) {
    t.skip('未检测到可用 FFmpeg/FFprobe');
    return;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-gen03-'));
  try {
    const segSrc = path.join(tmpDir, 'src-5s.mp4');
    execFileSync(ffmpegPath, [
      '-y', '-f', 'lavfi', '-i', 'color=c=0x1e293b:s=320x180:r=24:d=5',
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo:d=5',
      '-c:v', 'libx264', '-c:a', 'aac', '-shortest', segSrc,
    ], { stdio: 'ignore' });

    const buf5s = fs.readFileSync(segSrc);
    const outClip = path.join(tmpDir, 'single-clip.mp4');
    let submitCount = 0;

    const res = await mediaGen.callVideoGeneration({
      baseUrl: 'https://video.example.test',
      apiKey: 'k',
      model: 'generic-single-vid',
      prompt: 'rainy street tracking shot',
      durationSec: 15,
      aspectRatio: '16:9',
      outMp4Path: outClip,
      pollIntervalMs: 5,
      ffmpegPath,
      ffprobePath,
      fetchImpl: async (url) => {
        if (url === 'https://video.example.test/v1/videos/generations') {
          submitCount += 1;
          return new Response(JSON.stringify({
            video_url: 'https://video.example.test/files/clip-5s.mp4',
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url === 'https://video.example.test/files/clip-5s.mp4') {
          return new Response(buf5s, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        }
        throw new Error(`unexpected url: ${url}`);
      },
    });

    assert.equal(res.ok, true);
    assert.equal(submitCount, 1, '严禁静默多次请求分段续拍');
    assert.equal(res.requestedDurationSec, 15);
    assert.ok(res.actualDurationSec >= 4.5 && res.actualDurationSec <= 5.5, `应诚实探测真实时长约 5s，实际 ${res.actualDurationSec}s`);
    assert.ok(res.durationSec >= 4.5 && res.durationSec <= 5.5, `durationSec 应如实反映真实单镜时长约 5s，实际 ${res.durationSec}s`);
    assert.equal(fs.existsSync(outClip), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GEN-04: agent-orchestrator 遇 free-limit / 鉴权错误立即失败，不白等 10 轮重试', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-gen04-'));
  try {
    let callCount = 0;
    const events = [];
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'https://mock.local/v1',
        apiKey: 'k',
        llmModel: 'mock-free-model',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'allow_all' } }),
      onAgentEvent: (ev) => events.push(ev),
    });

    await assert.rejects(
      () => orch.runAgentTurn({
        sessionId: 'sess_fast_fail',
        userMessage: '开始创作',
        llmRetryOptions: { maxRetryRounds: 5, retryIntervalMs: 20 },
        fetchImpl: async () => {
          callCount += 1;
          return new Response(JSON.stringify({
            error: { message: 'Free usage limit reached (provider.free-limit)' },
          }), { status: 429, headers: { 'Content-Type': 'application/json' } });
        },
      }),
      /用量上限|free-limit/i,
    );

    assert.equal(callCount, 1, '命中配额上限不可重试错误时，必须仅调用 1 次即快速失败');
    assert.equal(events.some((e) => e.state === 'stalled_retrying'), false, '绝不应进入连接波动倒计时重试');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GEN-05: 静态护栏校验 media-gen.cjs 零特定域名特判且无硬编码测试密钥', () => {
  const mgSrc = fs.readFileSync(path.join(ROOT, 'electron/services/media-gen.cjs'), 'utf8');
  assert.equal(/l0veyou|orbitix/i.test(mgSrc), false, '严禁针对任何公益测试站写域名特判');
  assert.equal(/sk-[a-zA-Z0-9]{20,}/.test(mgSrc), false, '严禁向源码写入测试 API 密钥');
});

test('GEN-06: callVideoGeneration 遇 HTTP 400 unsupported resolution 时通用依次补试 720p -> 480p 并保留参考图', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-gen06-'));
  try {
    const refPng = path.join(tmpDir, 'ref.png');
    fs.writeFileSync(refPng, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64'));
    const outMp4 = path.join(tmpDir, 'out-res.mp4');
    const fakeMp4 = Buffer.concat([Buffer.from('00000018667479706d703432', 'hex'), Buffer.alloc(2048, 5)]);
    const seenPayloads = [];

    const res = await mediaGen.callVideoGeneration({
      baseUrl: 'https://video.example.test',
      apiKey: 'test-key',
      model: 'generic-res-vid',
      prompt: 'calm lake reflection',
      imagePath: refPng,
      durationSec: 10,
      aspectRatio: '16:9',
      outMp4Path: outMp4,
      pollIntervalMs: 5,
      fetchImpl: async (url, init = {}) => {
        if (url === 'https://video.example.test/v1/videos/generations') {
          const payload = JSON.parse(init.body || '{}');
          seenPayloads.push(payload);
          if (!payload.resolution || payload.resolution === '720p') {
            return new Response(JSON.stringify({ code: 400, message: '视频生成失败: unsupported resolution' }), {
              status: 400,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({
            video_url: 'https://video.example.test/files/res-480p.mp4',
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url === 'https://video.example.test/files/res-480p.mp4') {
          return new Response(fakeMp4, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        }
        throw new Error(`unexpected url: ${url}`);
      },
    });

    assert.equal(res.ok, true);
    assert.equal(seenPayloads.length, 3);
    assert.equal(seenPayloads[0].resolution, undefined);
    assert.equal(seenPayloads[1].resolution, '720p');
    assert.equal(seenPayloads[2].resolution, '480p');
    assert.ok(String(seenPayloads[2].image_url || '').startsWith('data:image/png;base64,'), '分辨率降级补试必须保留参考图字段');
    assert.equal(fs.existsSync(outMp4), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GEN-07: infinite-runner 多服务商槽位隔离路由优先使用 imageBaseUrl/imageApiKey 与 videoBaseUrl/videoApiKey', async () => {
  const infiniteRunner = require('../electron/services/infinite-runner.cjs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-gen07-'));
  try {
    const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
    const fakeMp4 = Buffer.concat([Buffer.from('00000018667479706d703432', 'hex'), Buffer.alloc(2048, 3)]);
    const seenReqs = [];

    const providerConfig = {
      providerId: 'main_llm',
      baseUrl: 'https://llm.example.test',
      apiKey: 'sk-llm-only',
      llmModel: 'main-llm',
      imageProviderId: 'img_provider',
      imageBaseUrl: 'https://img.example.test',
      imageApiKey: 'sk-img-only',
      imageCustomHeaders: 'X-Img-Slot: 1',
      imageModel: 'img-slot-v1',
      videoProviderId: 'vid_provider',
      videoBaseUrl: 'https://vid.example.test',
      videoApiKey: 'sk-vid-only',
      videoCustomHeaders: 'X-Vid-Slot: 1',
      videoModel: 'vid-slot-v1',
      userDataDir: tmpDir,
    };

    const mockFetch = async (url, init = {}) => {
      seenReqs.push({ url: String(url), auth: init?.headers?.Authorization || '', imgHdr: init?.headers?.['X-Img-Slot'] || '', vidHdr: init?.headers?.['X-Vid-Slot'] || '' });
      if (String(url).startsWith('https://llm.example.test')) {
        throw new Error('绝不应将生图/生视频请求打向主 LLM 服务商 baseUrl');
      }
      if (url === 'https://img.example.test/v1/images/generations') {
        return new Response(JSON.stringify({ data: [{ b64_json: tinyPng.toString('base64') }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === 'https://vid.example.test/v1/videos/generations') {
        return new Response(JSON.stringify({ video_url: 'https://vid.example.test/files/clip.mp4' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === 'https://vid.example.test/files/clip.mp4') {
        return new Response(fakeMp4, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
      }
      throw new Error(`unexpected url: ${url}`);
    };

    const imgOut = await infiniteRunner.runInfiniteImageDraw({
      boardId: 'b_slot',
      nodeId: 'n_img',
      prompt: 'lighthouse at sunrise',
      count: 1,
      outDir: tmpDir,
      providerConfig,
      fetchImpl: mockFetch,
    });
    assert.equal(imgOut.variants.length, 1);
    assert.equal(imgOut.variants[0].source, 'remote_image');

    const vidOut = await infiniteRunner.runInfiniteVideoNode({
      boardId: 'b_slot',
      nodeId: 'n_vid',
      route: 'model',
      prompt: 'lighthouse waves',
      durationSec: 5,
      outDir: tmpDir,
      providerConfig,
      fetchImpl: mockFetch,
    });
    assert.equal(vidOut.routeUsed, 'model');
    assert.equal(fs.existsSync(vidOut.videoPath), true);

    const imgReq = seenReqs.find((r) => r.url === 'https://img.example.test/v1/images/generations');
    const vidReq = seenReqs.find((r) => r.url === 'https://vid.example.test/v1/videos/generations');
    assert.equal(imgReq.auth, 'Bearer sk-img-only');
    assert.equal(imgReq.imgHdr, '1');
    assert.equal(vidReq.auth, 'Bearer sk-vid-only');
    assert.equal(vidReq.vidHdr, '1');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
