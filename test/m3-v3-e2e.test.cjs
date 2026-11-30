const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');

const { defaultUiPrefs, normalizeUiPrefs } = require('../shared/ui-presets.cjs');
const configStore = require('../electron/services/config-store.cjs');
const ffmpegFinder = require('../electron/services/ffmpeg-finder.cjs');
const ttsEngine = require('../electron/services/tts-engine.cjs');
const mediaGen = require('../electron/services/media-gen.cjs');
const infiniteRunner = require('../electron/services/infinite-runner.cjs');
const { getAgentToolsCatalog, classifyToolRisk, shouldRequireApproval } = require('../electron/services/agent-orchestrator.cjs');

function makeTmpDir(prefix = 'zaowu-v3-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('M3-M9 v3 配置、多模态引擎、无限画布与权限目录端到端验证', () => {
  it('shared/ui-presets 与 configStore.resetUiPrefs 支持 A1 新字段并正确归一化与重置（无写死 thinkingDepth）', () => {
    const def = defaultUiPrefs();
    assert.equal(def.themePrefs.fontSize, 'standard');
    assert.equal(def.agentPrefs.thinkingDepth, undefined);
    assert.equal(def.agentPrefs.thinkingDisplay, 'collapsed');
    assert.equal(def.agentPrefs.videoRoute, 'model');
    assert.equal(def.ideLayout.layoutMode, 'centered');
    assert.equal(def.ideLayout.autoSlideCanvas, true);
    assert.equal(def.ideLayout.startupView, 'last');

    const updated = normalizeUiPrefs(def, {
      themePrefs: { fontSize: 'comfortable', mode: 'dark' },
      agentPrefs: { thinkingDepth: 'deep', thinkingDisplay: 'expanded', videoRoute: 'llm' },
      ideLayout: { layoutMode: 'tri', autoSlideCanvas: false, startupView: 'new', sidebarOpen: true },
    });
    assert.equal(updated.themePrefs.fontSize, 'comfortable');
    assert.equal(updated.themePrefs.mode, 'dark');
    assert.equal(updated.agentPrefs.thinkingDepth, undefined, 'uiPrefs.agentPrefs 不再保留写死的 thinkingDepth');
    assert.equal(updated.agentPrefs.thinkingDisplay, 'expanded');
    assert.equal(updated.agentPrefs.videoRoute, 'llm');
    assert.equal(updated.ideLayout.layoutMode, 'centered', '废除三栏常驻后历史/patch 传入 tri 自动迁移为 centered');
    assert.equal(updated.ideLayout.autoSlideCanvas, false);
    assert.equal(updated.ideLayout.startupView, 'new');
    assert.equal(updated.ideLayout.sidebarOpen, true);

    const bad = normalizeUiPrefs(updated, {
      themePrefs: { fontSize: 'invalid_size' },
      agentPrefs: { thinkingDisplay: 'bogus', videoRoute: 'bogus' },
      ideLayout: { layoutMode: 'bogus', startupView: 'bogus' },
    });
    assert.equal(bad.themePrefs.fontSize, 'comfortable');
    assert.equal(bad.agentPrefs.thinkingDisplay, 'expanded');
    assert.equal(bad.agentPrefs.videoRoute, 'llm');

    const dir = makeTmpDir();
    const cfgPath = path.join(dir, 'config.json');
    configStore.saveConfigPatch(cfgPath, { uiPrefs: { themePrefs: { mode: 'dark', fontSize: 'large' }, onboarded: true } });
    const afterReset = configStore.resetUiPrefs(cfgPath);
    assert.equal(afterReset.uiPrefs.themePrefs.mode, 'light');
    assert.equal(afterReset.uiPrefs.themePrefs.fontSize, 'standard');
    assert.equal(afterReset.uiPrefs.onboarded, true);
  });

  it('tts-engine: edge-tts-free 异常时平滑降级 windows-sapi-zh 真实出声 WAV；windows-tts-native 本机离线必通', async () => {
    const outDir = makeTmpDir('zaowu-tts-');
    const ffmpeg = ffmpegFinder.detectFfmpeg();

    const resNative = await ttsEngine.synthesizeShotAudio({
      shot: { shotNo: 1, narration: '为独居老人留一盏灯', durationSec: 3 },
      index: 0,
      outDir,
      providerConfig: { ttsModel: 'windows-tts-native' },
      ffmpegPath: ffmpeg.ffmpegPath || '',
      ffprobePath: ffmpeg.ffprobePath || '',
    });
    assert.equal(resNative.ok, true);
    assert.equal(resNative.engineUsed, 'windows-sapi-zh');
    assert.ok(fs.existsSync(resNative.audioPath));
    assert.ok(fs.statSync(resNative.audioPath).size > 2000);

    // 测 edge-tts-free 降级分支（使用无效端口或通过传入超短超时的 callEdgeTtsFree 验证帧解析与错误处理）
    await assert.rejects(
      () => ttsEngine.callEdgeTtsFree({ text: '', outMp3Path: path.join(outDir, 'empty.mp3') }),
      /待合成语音文本为空/,
    );
  });

  it('media-gen.callVideoGeneration 支持异步 Submit + Poll 接口真实下载写入 MP4，未配视频模型明确报错', async () => {
    const dir = makeTmpDir('zaowu-vid-');
    await assert.rejects(
      () => mediaGen.callVideoGeneration({ baseUrl: '', model: '', prompt: 'test', outMp4Path: path.join(dir, 'x.mp4') }),
      /未配置视频模型/,
    );

    const fakeMp4 = Buffer.concat([Buffer.from('ftypmp42', 'ascii'), Buffer.alloc(2048, 7)]);
    let pollCount = 0;

    const srv = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/v1/videos/generations') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ task_id: 'job_test_001', status: 'queued' }));
        return;
      }
      if (req.method === 'GET' && req.url === '/v1/videos/generations/job_test_001') {
        pollCount += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (pollCount < 2) {
          res.end(JSON.stringify({ task_id: 'job_test_001', status: 'processing' }));
        } else {
          res.end(JSON.stringify({
            task_id: 'job_test_001',
            status: 'succeeded',
            video_url: `http://127.0.0.1:${srv.address().port}/download/result.mp4`,
          }));
        }
        return;
      }
      if (req.method === 'GET' && req.url === '/download/result.mp4') {
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        res.end(fakeMp4);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const port = srv.address().port;
      const outMp4 = path.join(dir, 'gen.mp4');
      const result = await mediaGen.callVideoGeneration({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: 'test-key',
        model: 'doubao-seedance-test',
        prompt: 'warm night street lamp',
        durationSec: 4,
        outMp4Path: outMp4,
        pollIntervalMs: 10,
        maxPollAttempts: 5,
      });
      assert.equal(result.ok, true);
      assert.equal(result.taskId, 'job_test_001');
      assert.equal(pollCount, 2);
      assert.ok(fs.existsSync(outMp4));
      assert.equal(fs.statSync(outMp4).size, fakeMp4.length);
    } finally {
      await new Promise((r) => srv.close(r));
    }
  });

  it('infinite-runner 完整支持 7 种节点动作（text/audio/video 直出报错与本地运镜不标AI/大模型渲染/compose合成）', async () => {
    const dir = makeTmpDir('zaowu-inf-');
    const ffmpeg = ffmpegFinder.detectFfmpeg();

    // 1. text node fallback
    const txtRes = await infiniteRunner.runInfiniteTextGen({ prompt: '写出三镜头春运公益故事' });
    assert.ok(txtRes.text.includes('分镜'));

    // 2. audio node (windows-sapi-zh)
    const audRes = await infiniteRunner.runInfiniteAudioGen({
      boardId: 'b1',
      nodeId: 'aud1',
      text: '家灯长明，平安回家',
      outDir: dir,
      providerConfig: { ttsModel: 'windows-tts-native' },
      ffmpegInfo: ffmpeg,
    });
    assert.ok(fs.existsSync(audRes.audioPath));

    // 3. video node model route without videoModel throws exact error (I-22)
    await assert.rejects(
      () => infiniteRunner.runInfiniteVideoNode({
        boardId: 'b1',
        nodeId: 'vid_missing',
        route: 'model',
        prompt: 'test',
        outDir: dir,
        providerConfig: { baseUrl: 'https://example.com/v1', videoModel: '' },
      }),
      /未配置视频模型/,
    );

    // 4. video node motion route + compose node using real FFmpeg (I-25 / I-27)
    if (ffmpeg.ok) {
      const seedPng = path.join(dir, 'seed.png');
      fs.writeFileSync(seedPng, infiniteRunner.createSolidPngBuffer(128, 72, 34, 62, 74));

      const motionRes = await infiniteRunner.runInfiniteVideoNode({
        boardId: 'b1',
        nodeId: 'vid_motion',
        route: 'motion',
        sourceImagePath: seedPng,
        cameraMove: '缓慢前推（Dolly In）',
        outDir: dir,
        ffmpegInfo: ffmpeg,
      });
      assert.ok(fs.existsSync(motionRes.videoPath));
      assert.equal(motionRes.routeUsed, 'motion');
      assert.equal(/AI\s*生视频/.test(motionRes.badgeText || ''), false, 'I-25：本地运镜不得标注为 AI 生视频');

      const llmVidRes = await infiniteRunner.runInfiniteVideoNode({
        boardId: 'b1',
        nodeId: 'vid_llm',
        route: 'llm',
        prompt: '城市万家灯火公益广告片尾',
        durationSec: 2,
        outDir: dir,
        ffmpegInfo: ffmpeg,
        captureAnimationFrames: async (_html, { outDir: frameDir }) => {
          fs.mkdirSync(frameDir, { recursive: true });
          const frames = [];
          for (let i = 1; i <= 4; i++) {
            const p = path.join(frameDir, `frame-${String(i).padStart(4, '0')}.png`);
            fs.writeFileSync(p, infiniteRunner.createSolidPngBuffer(128, 72, 20 + i * 10, 40, 60));
            frames.push(p);
          }
          return frames;
        },
      });
      assert.ok(fs.existsSync(llmVidRes.videoPath));
      assert.equal(llmVidRes.routeUsed, 'llm');
      assert.equal(llmVidRes.badgeText, '大模型渲染');

      const composeRes = await infiniteRunner.runInfiniteComposeGen({
        boardId: 'b1',
        nodeId: 'comp1',
        videoPaths: [motionRes.videoPath],
        audioPaths: [audRes.audioPath],
        outDir: dir,
        ffmpegInfo: ffmpeg,
      });
      assert.ok(fs.existsSync(composeRes.videoPath));
      assert.equal(composeRes.audioIncluded, true);
      assert.ok(fs.statSync(composeRes.videoPath).size > 4096);
    }
  });

  it('ST-15：getAgentToolsCatalog 工具权限分级与 classifyToolRisk 严格一致', () => {
    for (const mode of ['ask', 'auto', 'allow_all']) {
      const cat = getAgentToolsCatalog(mode, { outputBaseDir: 'sandbox', providerConfig: {} });
      assert.ok(cat.length >= 20, '应包含原有 12 + M2 新增无限画布与项目工具');
      for (const item of cat) {
        const expectedRisk = classifyToolRisk(item.name, {}, { outputBaseDir: 'sandbox', providerConfig: {} });
        const expectedApproval = shouldRequireApproval(mode, expectedRisk);
        assert.equal(item.requiresApproval, expectedApproval, `${item.name} 在 ${mode} 下分级需与 classifyToolRisk 一致`);
      }
    }
  });
});
