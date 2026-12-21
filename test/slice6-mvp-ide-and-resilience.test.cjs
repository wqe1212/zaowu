'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const helpers = require('../shared/director-ui-helpers.cjs');
const i18n = require('../shared/i18n.cjs');
const uiPresets = require('../shared/ui-presets.cjs');
const sessionStore = require('../electron/services/session-store.cjs');
const mediaGen = require('../electron/services/media-gen.cjs');
const agentTools = require('../electron/services/agent-tools.cjs');
const thinkingTranslator = require('../electron/services/thinking-translator.cjs');
const localTranslatorEngine = require('../electron/services/local-translator-engine.cjs');
const { createAgentOrchestrator, createTimelineCollector } = require('../electron/services/agent-orchestrator.cjs');
const { buildAcpTextPrompt } = require('../electron/services/acp-client.cjs');

const ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTinyPngBuffer() {
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
}

test('S6-01: 中止/异常/历史会话重载均收敛所有遗留 running/waiting_approval/pending 状态且不再保留转圈', () => {
  const dirtyTools = [
    { id: 't1', tool: 'inspect_workspace', status: 'done', summary: 'ok' },
    { id: 't2', tool: 'generate_media', status: 'running', startedAt: Date.now() - 1200 },
    { id: 't3', tool: 'run_shell_command', status: 'waiting_approval' },
  ];
  const finalizedTools = helpers.finalizeStaleToolSteps(dirtyTools, 'aborted');
  assert.equal(finalizedTools[0].status, 'done');
  assert.equal(finalizedTools[1].status, 'cancelled');
  assert.ok(finalizedTools[1].endedAt > 0);
  assert.equal(finalizedTools[2].status, 'cancelled');
  assert.equal(finalizedTools[2].summary, '已手工中止');

  const dirtyPlan = {
    title: '短片制作计划',
    steps: [
      { id: 's1', title: '构思脚本', status: 'done' },
      { id: 's2', title: '生成主画面', status: 'running' },
      { id: 's3', title: '合成成片', status: 'pending' },
    ],
  };
  const finalizedPlan = helpers.finalizeStalePlan(dirtyPlan, 'aborted');
  assert.equal(finalizedPlan.steps[0].status, 'done');
  assert.equal(finalizedPlan.steps[1].status, 'cancelled');
  assert.equal(finalizedPlan.steps[2].status, 'pending');

  const dirtyTimeline = [
    { id: 'tl1', kind: 'plan_board', planSteps: dirtyPlan },
    { id: 'tl2', kind: 'tool_group', steps: dirtyTools },
    { id: 'tl3', kind: 'guided_card', card: { interactionId: 'ask_1', status: 'pending', title: '选风格' } },
  ];
  const finalizedTl = helpers.finalizeStaleTimeline(dirtyTimeline, 'aborted');
  assert.equal(finalizedTl[0].planSteps.steps[1].status, 'cancelled');
  assert.equal(finalizedTl[1].steps[1].status, 'cancelled');
  assert.equal(finalizedTl[1].steps[2].status, 'cancelled');
  assert.equal(finalizedTl[2].card.status, 'aborted');

  const tmpDir = makeTempDir('zaowu-s6-01-');
  try {
    sessionStore.saveSession(tmpDir, {
      id: 'sess_dirty_01',
      title: '异常中断测试',
      messages: [
        { role: 'user', text: '拍一段短片' },
        {
          role: 'assistant',
          text: '已手工停止',
          toolSteps: dirtyTools,
          planSteps: dirtyPlan,
          timeline: dirtyTimeline,
        },
      ],
    });
    const loaded = sessionStore.loadSession(tmpDir, 'sess_dirty_01');
    const aMsg = loaded.messages[1];
    assert.ok(aMsg.toolSteps.every((s) => s.status !== 'running' && s.status !== 'waiting_approval'));
    assert.ok(aMsg.planSteps.steps.every((s) => s.status !== 'running'));
    assert.equal(aMsg.timeline[2].card.status, 'aborted');

    const paged = sessionStore.loadSessionPage(tmpDir, 'sess_dirty_01', { limit: 10 });
    assert.ok(paged.messages[1].toolSteps.every((s) => s.status !== 'running' && s.status !== 'waiting_approval'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const directorSrc = fs.readFileSync(path.join(ROOT, 'src/components/DirectorPanel.jsx'), 'utf8') + fs.readFileSync(path.join(ROOT, 'src/components/director/ExecutionFeed.jsx'), 'utf8');
  assert.match(directorSrc, /rawStatus === 'cancelled' \|\| rawStatus === 'canceled' \|\| rawStatus === 'aborted'/);
  assert.match(directorSrc, /const effectiveStatus = \(isRunningRaw && !activeStreaming\) \|\| isAbortedRaw[\s\S]*\? 'aborted'/);
  assert.match(directorSrc, /st\.effectiveStatus === 'aborted'[\s\S]*'circle-x'/);
  assert.match(directorSrc, /abortedCount > 0[\s\S]*summaryAborted/);
  assert.doesNotMatch(directorSrc, /hasPlan &&/);
});

test('S6-02: Plan 步骤晋升为 timeline 一级 plan_board 且移除底部重复计划胶囊', () => {
  const collector = createTimelineCollector();
  collector.appendThinking('分析拍摄结构');
  collector.upsertPlanBoard({
    title: '产品宣发短片',
    steps: [
      { id: 'p1', title: '梳理脚本', status: 'done' },
      { id: 'p2', title: '渲染镜头', status: 'running' },
      { id: 'p3', title: '混音出片', status: 'pending' },
    ],
  });
  collector.upsertToolStep({ id: 'tool_1', tool: 'inspect_workspace', status: 'done', durationMs: 25 });
  // 增量刷新同名/同位置 plan_board，不能产生重复块
  collector.upsertPlanBoard({
    title: '产品宣发短片',
    steps: [
      { id: 'p1', title: '梳理脚本', status: 'done' },
      { id: 'p2', title: '渲染镜头', status: 'done' },
      { id: 'p3', title: '混音出片', status: 'running' },
    ],
  });

  const finalized = collector.finalize('准备完成', null, 'done');
  const planBoards = finalized.filter((it) => it.kind === 'plan_board');
  assert.equal(planBoards.length, 1);
  assert.equal(planBoards[0].planSteps.steps[1].status, 'done');
  assert.equal(planBoards[0].planSteps.steps[2].status, 'cancelled');

  const fbTimeline = helpers.buildFallbackTimeline({
    reasoning: '思考中',
    planSteps: { title: '备用计划', steps: [{ id: 'a', title: '步骤 A', status: 'done' }] },
    toolSteps: [{ id: 't1', tool: 'read_file', status: 'done' }],
    reply: '已完成',
  });
  assert.equal(fbTimeline.some((it) => it.kind === 'plan_board'), true);

  const directorSrc = fs.readFileSync(path.join(ROOT, 'src/components/DirectorPanel.jsx'), 'utf8');
  assert.match(directorSrc, /DirectorPlanBoard/);
  assert.doesNotMatch(directorSrc, /执行计划（\{m\.planSteps\.steps\.length\} 步）/);
});

test('S6-03: runShell 与工具执行流支持 argsPreview、实时分块 outputTail 截断与耗时统计', async () => {
  const previewShell = agentTools.buildToolArgsPreview('run_shell_command', { command: 'node -e "console.log(123)"' });
  assert.match(previewShell, /^\$ node -e/);
  const previewVideo = agentTools.buildToolArgsPreview('render_text_creative_video', {
    fileName: '/tmp/out.mp4',
    width: 1920,
    height: 1080,
    fps: 24,
    durationSec: 6,
  });
  assert.match(previewVideo, /out\.mp4 · 1920×1080 @ 24fps · 6s/);

  const tail = agentTools.extractTailLines('line1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\nline9\nline10\nline11', 6);
  assert.equal(tail.length, 6);
  assert.equal(tail[0], 'line6');
  assert.equal(tail[5], 'line11');

  const progressChunks = [];
  const res = await agentTools.runShell(
    'node -e "for(let i=1;i<=5;i++){console.log(\'chunk-\'+i)}"',
    process.cwd(),
    {
      timeoutMs: 10000,
      onProgress: (info) => progressChunks.push(info),
    },
  );
  assert.equal(res.ok, true);
  assert.match(res.stdout, /chunk-5/);
  assert.ok(progressChunks.length >= 1, 'runShell 应至少上报一次实时 progressTail');
  const lastTail = progressChunks[progressChunks.length - 1].outputTail;
  const lastTailText = Array.isArray(lastTail) ? lastTail.join('\n') : String(lastTail || '');
  assert.match(lastTailText, /chunk-5/);
});

test('S6-04: 生图兼容 RFC 7240 Prefer: respond-async 与 202 任务轮询至 PNG 落盘', async () => {
  const tmpDir = makeTempDir('zaowu-s6-04-');
  try {
    let seenPreferHeader = '';
    let pollCount = 0;
    const pngB64 = makeTinyPngBuffer().toString('base64');
    const outPngPath = path.join(tmpDir, 'async-img.png');

    const result = await mediaGen.callImageGeneration({
      baseUrl: 'https://relay-async.local/v1',
      apiKey: 'sk-async-test',
      model: 'gpt-image-1',
      prompt: '清晨太阳湖畔剪影',
      outPngPath,
      pollIntervalMs: 5,
      fetchImpl: async (url, init = {}) => {
        const u = String(url);
        if (u.endsWith('/images/generations')) {
          seenPreferHeader = init.headers?.Prefer || init.headers?.prefer || '';
          return {
            ok: true,
            status: 202,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({ task_id: 'img_job_7240', status: 'queued' }),
          };
        }
        if (u.includes('/tasks/img_job_7240')) {
          pollCount += 1;
          if (pollCount < 2) {
            return {
              ok: true,
              status: 200,
              headers: new Headers({ 'content-type': 'application/json' }),
              json: async () => ({ id: 'img_job_7240', status: 'running', progress: 45 }),
            };
          }
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({
              id: 'img_job_7240',
              status: 'succeeded',
              data: [{ b64_json: pngB64 }],
            }),
          };
        }
        throw new Error(`unexpected url: ${u}`);
      },
    });

    assert.equal(seenPreferHeader, 'respond-async');
    assert.equal(pollCount, 2);
    assert.equal(fs.existsSync(outPngPath), true);
    assert.ok(fs.statSync(outPngPath).size > 20);
    assert.equal(result, outPngPath);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S6-05: 媒体错误分类器精准区分瞬态退避重试(429/502/503/504)与致命错误(401/402/403/413/400)0重试快停', async () => {
  assert.equal(mediaGen.classifyMediaFailure(401, 'invalid api key').kind, 'fatal');
  assert.equal(mediaGen.classifyMediaFailure(402, 'insufficient balance').kind, 'fatal');
  assert.equal(mediaGen.classifyMediaFailure(403, 'forbidden').kind, 'fatal');
  assert.equal(mediaGen.classifyMediaFailure(413, 'payload too large').kind, 'fatal');
  assert.equal(mediaGen.classifyMediaFailure(400, 'content_policy_violation safety filter').code, 'CONTENT_POLICY');
  assert.equal(mediaGen.classifyMediaFailure(429, 'rate limit').kind, 'retryable');
  assert.equal(mediaGen.classifyMediaFailure(503, 'service unavailable').kind, 'retryable');

  const tmpDir = makeTempDir('zaowu-s6-05-');
  try {
    let hits401 = 0;
    let err401 = null;
    try {
      await mediaGen.callImageGeneration({
        baseUrl: 'https://fast-fail.local/v1',
        apiKey: 'sk-bad',
        model: 'gpt-image-1',
        prompt: 'test 401',
        outPngPath: path.join(tmpDir, '401.png'),
        maxTransientRetries: 3,
        retryDelaysMs: [5, 5, 5],
        fetchImpl: async () => {
          hits401 += 1;
          return {
            ok: false,
            status: 401,
            headers: new Headers({ 'content-type': 'application/json' }),
            text: async () => JSON.stringify({ error: { message: 'Invalid API key' } }),
          };
        },
      });
    } catch (e) {
      err401 = e;
    }
    assert.ok(err401);
    assert.equal(hits401, 1, '401 鉴权失败绝不浪费退避重试');
    assert.equal(err401.httpStatus, 401);

    let hits429 = 0;
    const pngB64 = makeTinyPngBuffer().toString('base64');
    const okPng = path.join(tmpDir, 'ok-after-429.png');
    await mediaGen.callImageGeneration({
      baseUrl: 'https://retry-429.local/v1',
      apiKey: 'sk-ok',
      model: 'gpt-image-1',
      prompt: 'test 429 recovery',
      outPngPath: okPng,
      maxTransientRetries: 2,
      retryDelaysMs: [5, 10],
      fetchImpl: async () => {
        hits429 += 1;
        if (hits429 === 1) {
          return {
            ok: false,
            status: 429,
            headers: new Headers({ 'retry-after': '0' }),
            text: async () => 'Too Many Requests',
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({ data: [{ b64_json: pngB64 }] }),
        };
      },
    });
    assert.equal(hits429, 2);
    assert.equal(fs.existsSync(okPng), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S6-06: 视频接口遇真实 500 立即保真中止不撞假 404，遇 503 在原端点退避重试，且默认单发 image_url 仅缺 image 时补发', async () => {
  const tmpDir = makeTempDir('zaowu-s6-06-');
  try {
    const firstFramePath = path.join(tmpDir, 'frame1.png');
    fs.writeFileSync(firstFramePath, makeTinyPngBuffer());

    // 1. 主端点 /v1/videos/generations 遇真实 500 立即中止，绝不乱试其他候选 URL 返回假 404
    const hit500Urls = [];
    let err500 = null;
    try {
      await mediaGen.callVideoGeneration({
        baseUrl: 'https://video-gw-500.local/v1',
        apiKey: 'sk-vid',
        model: 'sora-2',
        prompt: '海浪日落镜头',
        firstFramePath,
        videoMode: 'i2v_first',
        outMp4Path: path.join(tmpDir, 'fail-500.mp4'),
        maxTransientRetries: 1,
        retryDelaysMs: [5],
        fetchImpl: async (url) => {
          hit500Urls.push(String(url));
          return {
            ok: false,
            status: 500,
            headers: new Headers({ 'content-type': 'application/json' }),
            text: async () => 'upstream internal 500 error',
          };
        },
      });
    } catch (e) {
      err500 = e;
    }
    assert.ok(err500);
    assert.equal(err500.httpStatus, 500);
    assert.match(err500.message, /500/);
    assert.equal(hit500Urls.length, 1, '遇真实 500 绝不继续试其他路径造成假 404');

    // 2. 遇 503 在同一端点受控重试，仅服务端明确要求 image 字段时补发，且最终产出 MP4
    const outMp4Path = path.join(tmpDir, 'video-ok.mp4');
    const hitUrls = [];
    const seenPayloads = [];
    let stageCall = 0;

    const vidRes = await mediaGen.callVideoGeneration({
      baseUrl: 'https://video-gw.local/v1',
      apiKey: 'sk-vid',
      model: 'sora-2',
      prompt: '海浪日落镜头',
      firstFramePath,
      videoMode: 'i2v_first',
      outMp4Path,
      pollIntervalMs: 5,
      maxTransientRetries: 2,
      retryDelaysMs: [5, 5],
      fetchImpl: async (url, init = {}) => {
        const u = String(url);
        const method = String(init.method || 'GET').toUpperCase();
        hitUrls.push(`${method} ${u}`);
        if (method === 'POST' && u.endsWith('/videos/generations')) {
          stageCall += 1;
          const body = JSON.parse(init.body || '{}');
          seenPayloads.push(body);
          if (stageCall === 1) {
            return {
              ok: false,
              status: 503,
              headers: new Headers({ 'content-type': 'application/json' }),
              text: async () => 'upstream transient 503 error',
            };
          }
          if (stageCall === 2) {
            return {
              ok: false,
              status: 400,
              headers: new Headers({ 'content-type': 'application/json' }),
              text: async () => JSON.stringify({ error: { message: 'missing required field: image' } }),
            };
          }
          return {
            ok: true,
            status: 202,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({ id: 'vid_job_99' }),
          };
        }
        if (method === 'GET' && u.includes('vid_job_99')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({ id: 'vid_job_99', status: 'succeeded', video_url: 'https://cdn.local/out.mp4' }),
          };
        }
        if (u === 'https://cdn.local/out.mp4') {
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'video/mp4' }),
            arrayBuffer: async () => Buffer.from('fake-mp4-binary-payload-0123456789').buffer,
          };
        }
        throw new Error(`unexpected video fetch: ${u}`);
      },
    });

    assert.equal(vidRes.ok, true);
    assert.equal(fs.existsSync(outMp4Path), true);
    assert.equal(hitUrls.filter((entry) => entry.startsWith('POST ')).every((entry) => entry.endsWith('/videos/generations')), true, '遇 503 应在原端点重试不乱换路径');
    assert.ok(seenPayloads[0].image_url && !seenPayloads[0].image, '默认请求仅携带 image_url，不重复发送 Base64 image');
    assert.ok(seenPayloads[2].image, '仅在接口明确要求 field image 后才补发');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S6-07: 媒体弹性默认预算符合长链路规格且无限画布进度订阅绝不触发保存', () => {
  assert.ok(mediaGen.MEDIA_RESILIENCE_DEFAULTS.imageSyncTimeoutMs >= 300000);
  assert.ok(mediaGen.MEDIA_RESILIENCE_DEFAULTS.videoSubmitTimeoutMs >= 90000);
  assert.ok(mediaGen.MEDIA_RESILIENCE_DEFAULTS.videoMaxAsyncBudgetMs >= 900000);
  assert.equal(mediaGen.MEDIA_RESILIENCE_DEFAULTS.maxTransientRetries, 3);

  const canvasSrc = fs.readFileSync(path.join(ROOT, 'src/components/InfiniteCanvasView.jsx'), 'utf8');
  const progressHookMatch = canvasSrc.match(/onInfiniteNodeProgress\(\(ev\)\s*=>\s*\{[\s\S]*?\}\);/);
  assert.ok(progressHookMatch, 'InfiniteCanvasView 应订阅 onInfiniteNodeProgress');
  assert.doesNotMatch(progressHookMatch[0], /scheduleSave/, '实时进度更新严禁触发 scheduleSave');
});

test('S6-08: 中英双语词典与设置持久化偏好支持语言切换与 translateThinkingToZh', () => {
  assert.deepEqual(i18n.SUPPORTED_LANGUAGES, ['zh-CN', 'en-US']);
  assert.equal(i18n.translate('zh-CN', 'nav.expertCanvas'), '专家画布');
  assert.equal(i18n.translate('en-US', 'nav.expertCanvas'), 'Expert Canvas');

  const tEn = i18n.createTranslator('en-US');
  assert.equal(tEn('planBoard.progress', { done: 2, total: 5 }), '2 / 5 completed');

  const defaults = uiPresets.defaultUiPrefs();
  assert.equal(defaults.language, 'zh-CN');
  assert.equal(defaults.agentPrefs.translateThinkingToZh, true);

  const merged = uiPresets.normalizeUiPrefs(defaults, {
    language: 'en-US',
    agentPrefs: { translateThinkingToZh: false },
  });
  assert.equal(merged.language, 'en-US');
  assert.equal(merged.agentPrefs.translateThinkingToZh, false);

  const fallbackLang = uiPresets.normalizeUiPrefs(defaults, { language: 'fr-FR' });
  assert.equal(fallbackLang.language, 'zh-CN');

  const genPage = fs.readFileSync(path.join(ROOT, 'src/components/settings/GeneralPage.jsx'), 'utf8');
  const agentPage = fs.readFileSync(path.join(ROOT, 'src/components/settings/AgentPrefsPage.jsx'), 'utf8');
  assert.match(genPage, /translateThinkingToZh/);
  assert.match(agentPage, /translateThinkingToZh/);
});

test('S6-09: 应用侧思考翻译器默认使用本地离线引擎（未就绪零网络不报错、保留代码/路径、命中缓存、可显式回退）', async () => {
  thinkingTranslator.clearTranslationCache();
  assert.equal(thinkingTranslator.shouldTranslateThinkingText('我们正在检查代码架构并优化方案。'), false);
  assert.equal(thinkingTranslator.shouldTranslateThinkingText('Let us carefully inspect the video pipeline and inspect all tool calls first.'), true);

  const engWithInlineAndCode = [
    'We need to inspect `src/components/DirectorPanel.jsx` and visit https://example.com/docs first.',
    '```js\nconst runId = "keep_intact_123";\nconsole.log(runId);\n```',
    'Then run `npm test` under D:\\work\\zaowu to compose the 1080P output.',
  ].join('\n\n');

  // 1. 语言包未就绪时：零外部请求、不报错、返回 needsDownload + 原文兜底
  let networkTouches = 0;
  const notReadyEngine = {
    isReady: () => false,
    getStatus: () => ({ status: 'not_downloaded', percent: 0, downloadedBytes: 0, totalBytes: 37439977, currentFile: '', diskBytes: 0, error: '' }),
  };
  const needsDlRes = await thinkingTranslator.translateThinkingText({
    text: engWithInlineAndCode,
    targetLang: 'zh-CN',
    localEngine: notReadyEngine,
    fetchImpl: async () => {
      networkTouches += 1;
      throw new Error('should never call remote network when local pack is missing');
    },
  });
  assert.equal(needsDlRes.ok, false);
  assert.equal(needsDlRes.needsDownload, true);
  assert.equal(needsDlRes.fallbackOriginal, true);
  assert.equal(needsDlRes.source, 'pack_not_ready');
  assert.equal(networkTouches, 0);
  assert.equal(needsDlRes.translatedText, engWithInlineAndCode);

  // 2. 本地引擎就绪时：保留多行代码块、行内反引号、URL 与文件路径不被翻歪，并命中 200 条 LRU 缓存
  let localCalls = 0;
  const readyEngine = {
    isReady: () => true,
    translateBatch: async (texts) => {
      localCalls += 1;
      return texts.map((seg) => {
        if (seg.includes('ZXQP000') && seg.includes('ZXQP001')) {
          return '我们需要先检查 ZXQP000 并访问 ZXQP001。';
        }
        return '然后请运行 ZXQP000 在 ZXQP001 下合成 1080P 成片。';
      });
    },
  };

  const firstRes = await thinkingTranslator.translateThinkingText({
    text: engWithInlineAndCode,
    targetLang: 'zh-CN',
    localEngine: readyEngine,
  });
  assert.equal(firstRes.ok, true);
  assert.equal(firstRes.cached, false);
  assert.equal(firstRes.source, 'local_bergamot');
  assert.equal(localCalls, 1);
  assert.ok(firstRes.translatedText.includes('const runId = "keep_intact_123";'), '代码块必须原样保留');
  assert.ok(firstRes.translatedText.includes('`src/components/DirectorPanel.jsx`'), '行内反引号必须原样保留');
  assert.ok(firstRes.translatedText.includes('https://example.com/docs'), 'URL 必须原样保留');
  assert.ok(firstRes.translatedText.includes('`npm test`'), '行内命令必须原样保留');
  assert.ok(firstRes.translatedText.includes('D:\\work\\zaowu'), 'Windows 路径必须原样保留');
  assert.match(firstRes.translatedText, /我们需要先检查/);

  const secondRes = await thinkingTranslator.translateThinkingText({
    text: engWithInlineAndCode,
    targetLang: 'zh-CN',
    localEngine: {
      isReady: () => true,
      translateBatch: async () => { throw new Error('should hit LRU cache without calling local worker'); },
    },
  });
  assert.equal(secondRes.ok, true);
  assert.equal(secondRes.cached, true);
  assert.equal(secondRes.source, 'cache');

  // 3. 默认不会调用付费 HTTP LLM；仅显式 allowLegacyHttpFallback: true 时才允许走旧 HTTP
  thinkingTranslator.clearTranslationCache();
  let legacyHttpCalls = 0;
  const defaultNoHttp = await thinkingTranslator.translateThinkingText({
    text: 'This English reasoning trace must not invoke paid HTTP LLM by default.',
    targetLang: 'zh-CN',
    providerConfig: { baseUrl: 'https://mock-llm.local/v1', apiKey: 'sk', llmModel: 'gpt-4o-mini', apiProtocol: 'openai_chat' },
    fetchImpl: async () => {
      legacyHttpCalls += 1;
      throw new Error('must not call HTTP LLM by default');
    },
  });
  assert.equal(defaultNoHttp.ok, false);
  assert.equal(defaultNoHttp.needsDownload, true);
  assert.equal(legacyHttpCalls, 0);
});

test('S6-10: System Prompt 已瘦身 <= 650 字符、不含思考语言注入，且 ACP 非 MCP 通道自动剔除 DSML 自相矛盾指令', async () => {
  const tmpDir = makeTempDir('zaowu-s6-10-');
  try {
    let seenSysPrompt = '';
    const orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'http://127.0.0.1:9/v1',
        apiKey: 'k',
        llmModel: 'mock-llm',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmpDir,
      getUserWorkflowsDir: () => tmpDir,
      getExtensionsDir: () => tmpDir,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'auto' } }),
    });
    await orch.runAgentTurn({
      sessionId: 'turn_s6_10',
      chatSessionId: 'chat_s6_10',
      userMessage: '帮我查一下当前项目里有哪些图片素材',
      fetchImpl: async (_url, init = {}) => {
        const body = JSON.parse(init.body || '{}');
        seenSysPrompt = body.messages?.[0]?.content || '';
        return new Response(JSON.stringify({ choices: [{ message: { content: '好，正在查看。' } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });
    assert.ok(seenSysPrompt.length > 80 && seenSysPrompt.length <= 650, `核心 System Prompt 应 <= 650 字符，实测 ${seenSysPrompt.length}`);
    assert.doesNotMatch(seenSysPrompt, /请用中文输出思考|必须使用中文思考/);

    const acpDsmlPrompt = buildAcpTextPrompt({
      systemPrompt: '通过原生 Function Calling/MCP 调工具，严禁在回复中手写 JSON 协议、输出 <｜DSML｜calls> 标记或伪造 <tool_result>。',
      userPrompt: 'hello',
      tools: [{ name: 'inspect_workspace', description: 'inspect files', parameters: {} }],
      useMcpTools: false,
    });
    assert.doesNotMatch(acpDsmlPrompt, /严禁在回复中.*DSML/);
    assert.match(acpDsmlPrompt, /造物 ZaoWu/);
    assert.match(acpDsmlPrompt, /DSML/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S6-11: 全量静态门禁（零 BOM、src 零 Emoji、零新增硬编码色、package.json 依赖白名单）', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  // electron-updater 为 2026-12-01 用户明确要求的应用内自动更新能力所必需，加入白名单；
  // 其余第三方 runtime 依赖仍保持零新增。
  const allowedDeps = new Set(['@xyflow/react', 'jszip', 'lucide-react', 'react', 'react-dom', 'ws', 'electron-updater']);
  for (const dep of Object.keys(pkg.dependencies || {})) {
    assert.equal(allowedDeps.has(dep), true, `禁止新增第三方 runtime 依赖: ${dep}`);
  }

  const walkFiles = (dir, exts) => {
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) out.push(...walkFiles(full, exts));
      else if (exts.some((ext) => ent.name.endsWith(ext))) out.push(full);
    }
    return out;
  };

  const checkRoots = [
    ...walkFiles(path.join(ROOT, 'src'), ['.js', '.jsx', '.css']),
    ...walkFiles(path.join(ROOT, 'shared'), ['.cjs', '.js']),
    ...walkFiles(path.join(ROOT, 'electron'), ['.cjs', '.js']),
  ];
  for (const fp of checkRoots) {
    const buf = fs.readFileSync(fp);
    assert.equal(buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF, false, `禁止 UTF-8 BOM: ${fp}`);
  }

  const emojiRe = /[\u2600-\u27BF\u2B00-\u2BFF\u{1F000}-\u{1FAFF}]/gu;
  const srcFiles = walkFiles(path.join(ROOT, 'src'), ['.js', '.jsx']);
  for (const fp of srcFiles) {
    const content = fs.readFileSync(fp, 'utf8');
    const hits = content.match(emojiRe);
    assert.equal(hits, null, `src 目录禁止 Emoji 图标: ${path.relative(ROOT, fp)} -> ${JSON.stringify(hits)}`);
  }

  const v3CssTail = fs.readFileSync(path.join(ROOT, 'src/styles/v3.css'), 'utf8').slice(-4500);
  assert.doesNotMatch(v3CssTail, /#[0-9a-fA-F]{3,8}\b/, 'v3.css 新增样式禁止硬编码十六进制色值');
  assert.doesNotMatch(v3CssTail, /\brgba?\s*\(/i, 'v3.css 新增样式禁止硬编码 rgb/rgba');
});

test('S6-12: 核心共享与后端导出完整无缺失（零静默回归）', () => {
  assert.equal(typeof helpers.upsertTimelinePlanBoard, 'function');
  assert.equal(typeof helpers.finalizeStaleToolSteps, 'function');
  assert.equal(typeof helpers.finalizeStalePlan, 'function');
  assert.equal(typeof helpers.finalizeStaleTimeline, 'function');
  assert.equal(typeof thinkingTranslator.translateThinkingText, 'function');
  assert.equal(typeof localTranslatorEngine.createLocalTranslatorEngine, 'function');
  assert.equal(typeof agentTools.extractTailLines, 'function');
  assert.equal(typeof agentTools.buildToolArgsPreview, 'function');
  assert.equal(typeof mediaGen.classifyMediaFailure, 'function');
  assert.equal(typeof mediaGen.buildVideoPollUrls, 'function');
  assert.equal(typeof i18n.createTranslator, 'function');
});

test('S6-13: 视频轮询优先采用上游 poll_url/status_url 并补全路径；/images/edits 内容安全 400 零降级零重试秒报', async () => {
  const relUrls = mediaGen.buildVideoPollUrls(
    'https://relay.example.com/v1/videos/generations',
    'vid_123',
    { poll_url: '/api/v1/tasks/vid_123?wait=1' },
    'https://relay.example.com/v1',
    'https://relay.example.com',
  );
  assert.equal(relUrls[0], 'https://relay.example.com/api/v1/tasks/vid_123?wait=1');
  assert.ok(relUrls.includes('https://relay.example.com/v1/videos/tasks/vid_123'));
  assert.ok(relUrls.includes('https://relay.example.com/v1/tasks/vid_123'));

  const absUrls = mediaGen.buildVideoPollUrls(
    'https://relay.example.com/v1/videos',
    'vid_456',
    { data: { status_url: 'https://status.cdn.example.com/jobs/vid_456' } },
    'https://relay.example.com/v1',
    'https://relay.example.com',
  );
  assert.equal(absUrls[0], 'https://status.cdn.example.com/jobs/vid_456');

  const tmpDir = makeTempDir('zaowu-s6-13-');
  try {
    const refImg = path.join(tmpDir, 'ref.png');
    fs.writeFileSync(refImg, makeTinyPngBuffer());
    const hitEndpoints = [];
    let policyErr = null;
    try {
      await mediaGen.callImageGeneration({
        baseUrl: 'https://policy-test.local/v1',
        apiKey: 'sk-test',
        model: 'gpt-image-1',
        prompt: 'test content policy fast fail',
        refImagePaths: [refImg],
        outPngPath: path.join(tmpDir, 'blocked.png'),
        maxTransientRetries: 3,
        retryDelaysMs: [5, 5],
        fetchImpl: async (url) => {
          hitEndpoints.push(String(url));
          return {
            ok: false,
            status: 400,
            headers: new Headers({ 'content-type': 'application/json' }),
            text: async () => JSON.stringify({ error: { code: 'content_policy_violation', message: 'Your request was rejected as a result of our safety system.' } }),
          };
        },
      });
    } catch (err) {
      policyErr = err;
    }
    assert.ok(policyErr);
    assert.equal(policyErr.httpStatus, 400);
    assert.equal(policyErr.errorCode, 'CONTENT_POLICY');
    assert.equal(hitEndpoints.length, 1, '/images/edits 命中 CONTENT_POLICY 必须 0 重试且严禁降级 /images/generations');
    assert.match(hitEndpoints[0], /\/images\/edits$/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S6-14: 本地离线翻译引擎全状态机（流式下载、多源回退、SHA-256、zstd 解压、取消与删除、LRU 与行内保留）', async () => {
  const zlib = require('node:zlib');
  const crypto = require('node:crypto');
  const tmpDir = makeTempDir('zaowu-s6-14-');
  try {
    const rawA = Buffer.from('/* bergamot loader stub */\n', 'utf8');
    const rawB = Buffer.from('mock-wasm-or-model-binary-content-0123456789', 'utf8');
    const zstB = zlib.zstdCompressSync(rawB);
    const shaA = crypto.createHash('sha256').update(rawA).digest('hex');
    const shaB = crypto.createHash('sha256').update(zstB).digest('hex');

    const testFilesSpec = [
      {
        name: 'stub-loader.js',
        urls: ['https://bad-mirror.local/loader.js', 'https://good-mirror.local/loader.js'],
        zstd: false,
        sha256: shaA,
        compressedSize: rawA.byteLength,
        decompressedSize: rawA.byteLength,
      },
      {
        name: 'stub-model.bin',
        urls: ['https://good-mirror.local/model.bin.zst'],
        zstd: true,
        sha256: shaB,
        compressedSize: zstB.byteLength,
        decompressedSize: rawB.byteLength,
      },
    ];

    const events = [];
    let mirror1Hits = 0;
    const engine = localTranslatorEngine.createLocalTranslatorEngine({
      userDataDir: tmpDir,
      filesSpec: testFilesSpec,
      onProgress: (ev) => events.push(ev),
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.includes('bad-mirror.local')) {
          mirror1Hits += 1;
          return new Response('mirror down', { status: 503 });
        }
        if (u.includes('loader.js')) {
          return new Response(rawA, { status: 200, headers: { 'Content-Length': String(rawA.byteLength) } });
        }
        if (u.includes('model.bin.zst')) {
          const half = Math.floor(zstB.byteLength / 2);
          const stream = new ReadableStream({
            start(ctrl) {
              ctrl.enqueue(zstB.subarray(0, half));
              ctrl.enqueue(zstB.subarray(half));
              ctrl.close();
            },
          });
          return new Response(stream, { status: 200, headers: { 'Content-Length': String(zstB.byteLength) } });
        }
        throw new Error(`unexpected download url: ${u}`);
      },
    });

    assert.equal(engine.isReady(), false);
    assert.equal(engine.getStatus().status, 'not_downloaded');

    const dlStatus = await engine.downloadPack();
    assert.equal(mirror1Hits, 1, '主源失败应自动回退备源');
    assert.equal(dlStatus.status, 'ready');
    assert.equal(engine.isReady(), true);
    assert.equal(fs.existsSync(path.join(engine.getPackDir(), 'manifest.json')), true);
    assert.deepEqual(fs.readFileSync(path.join(engine.getPackDir(), 'stub-model.bin')), rawB);
    assert.equal(fs.existsSync(path.join(engine.getPackDir(), 'stub-model.bin.part')), false);
    assert.ok(events.some((e) => e.status === 'downloading') && events[events.length - 1].status === 'ready');

    // 删除语言包清理校验
    const removed = await engine.removePack();
    assert.equal(removed.status, 'not_downloaded');
    assert.equal(engine.isReady(), false);
    assert.equal(fs.existsSync(path.join(engine.getPackDir(), 'stub-model.bin')), false);

    // SHA-256 校验失败拒绝落盘并清理 .part
    const corruptEngine = localTranslatorEngine.createLocalTranslatorEngine({
      userDataDir: tmpDir,
      filesSpec: [testFilesSpec[0]],
      fetchImpl: async () => new Response(Buffer.from('corrupted-payload'), { status: 200 }),
    });
    const corruptRes = await corruptEngine.downloadPack();
    assert.equal(corruptRes.status, 'error');
    assert.match(corruptRes.error, /SHA-256/);
    assert.equal(fs.existsSync(path.join(corruptEngine.getPackDir(), 'stub-loader.js')), false);
    assert.equal(fs.existsSync(path.join(corruptEngine.getPackDir(), 'stub-loader.js.part')), false);

    // 下载中途取消校验
    let abortObserved = false;
    const cancelEngine = localTranslatorEngine.createLocalTranslatorEngine({
      userDataDir: path.join(tmpDir, 'cancel-sub'),
      filesSpec: [testFilesSpec[1]],
      fetchImpl: (_url, init = {}) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          abortObserved = true;
          const e = new Error('Aborted');
          e.name = 'AbortError';
          reject(e);
        }, { once: true });
      }),
    });
    const pendingDl = cancelEngine.downloadPack();
    setTimeout(() => cancelEngine.cancelDownload(), 20);
    const cancelSt = await pendingDl;
    assert.equal(abortObserved, true);
    assert.equal(cancelSt.status, 'not_downloaded');

    // 可选：通过 ZAOWU_TRANSLATOR_FIXTURE_DIR 指向本机已校验的 54MB 真实夹具，
    // 附加真机 Worker(eval: true) Bergamot 离线翻译冒烟；仓库与测试源码不写死任何本机绝对路径。
    const fixtureDir = String(process.env.ZAOWU_TRANSLATOR_FIXTURE_DIR || '').trim();
    if (fixtureDir && fs.existsSync(path.join(fixtureDir, 'model.enzh.intgemm.alphas.bin'))) {
      const realEngine = localTranslatorEngine.createLocalTranslatorEngine({ packDirOverride: fixtureDir });
      try {
        assert.equal(realEngine.isReady(), true);
        thinkingTranslator.clearTranslationCache();
        const realTr = await thinkingTranslator.translateThinkingText({
          text: 'Let us inspect `src/components/DirectorPanel.jsx` and run `npm test` first.',
          targetLang: 'zh-CN',
          localEngine: realEngine,
        });
        assert.equal(realTr.ok, true);
        assert.equal(realTr.source, 'local_bergamot');
        assert.match(realTr.translatedText, /[\u4e00-\u9fff]{3,}/);
        assert.ok(realTr.translatedText.includes('`src/components/DirectorPanel.jsx`'));
        assert.ok(realTr.translatedText.includes('`npm test`'));
      } finally {
        await realEngine.dispose();
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S6-15: 异步生图慢速流式回传大载荷不撞响应头短超时，且 JSON 截断绝不静默伪装 processing', async () => {
  const tmpDir = makeTempDir('zaowu-s6-15-');
  try {
    const outPngPath = path.join(tmpDir, 'slow-stream-img.png');
    const pngBuf = makeTinyPngBuffer();
    const payloadJson = JSON.stringify({
      id: 'img_slow_1',
      status: 'completed',
      data: [{ b64_json: pngBuf.toString('base64') }],
      padding: 'x'.repeat(160 * 1024),
    });
    const payloadBuf = Buffer.from(payloadJson, 'utf8');

    let pollCount = 0;
    const progressMsgs = [];
    const result = await mediaGen.callImageGeneration({
      baseUrl: 'https://slow-relay.local/v1',
      apiKey: 'sk-slow',
      model: 'generic-image-model',
      prompt: '慢速流式下载韧性测试',
      outPngPath,
      pollIntervalMs: 10,
      pollHeaderTimeoutMs: 120,
      streamStallTimeoutMs: 180,
      onProgress: (p) => progressMsgs.push(p),
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.endsWith('/images/generations')) {
          return new Response(JSON.stringify({
            id: 'img_slow_1',
            status: 'queued',
            poll_url: '/v1/images/tasks/img_slow_1',
          }), { status: 202, headers: { 'Content-Type': 'application/json' } });
        }
        if (u.includes('/v1/images/tasks/img_slow_1')) {
          pollCount += 1;
          // 第 1 次模拟响应体截断损坏，验证绝不吞错伪装成 processing，而是走瞬态重试
          if (pollCount === 1) {
            return new Response('{"status":"completed","data":[{"b64_json":"TRUNCATED', {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          // 第 2 次以 4 段慢速流（总时长 ~220ms > pollHeaderTimeoutMs 120ms，但每段 55ms < streamStallTimeoutMs 180ms）传完
          const chunkSize = Math.ceil(payloadBuf.length / 4);
          let offset = 0;
          const stream = new ReadableStream({
            async pull(controller) {
              if (offset >= payloadBuf.length) {
                controller.close();
                return;
              }
              await new Promise((r) => setTimeout(r, 55));
              controller.enqueue(payloadBuf.subarray(offset, Math.min(payloadBuf.length, offset + chunkSize)));
              offset += chunkSize;
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'application/json', 'Content-Length': String(payloadBuf.length) },
          });
        }
        throw new Error(`unexpected url: ${u}`);
      },
    });

    assert.equal(result, outPngPath);
    assert.equal(pollCount, 2);
    assert.equal(fs.existsSync(outPngPath), true);
    assert.deepEqual(fs.readFileSync(outPngPath), pngBuf);
    assert.equal(
      progressMsgs.some((p) => p.stage === 'retrying' && /波动/.test(String(p.message || ''))),
      true,
      '截断响应必须触发诚实重试提示而非吞错假装推理中',
    );
    assert.equal(
      progressMsgs.some((p) => p.stage === 'downloading' && /拉取结果/.test(String(p.message || ''))),
      true,
      '大载荷慢速拉取时应上报实时下载字节进度',
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('S6-16: 视频成片流式下载在持续传输时不受短总时长误杀，真停滞断流时立刻中止并重试恢复', async () => {
  const tmpDir = makeTempDir('zaowu-s6-16-');
  try {
    const outMp4Path = path.join(tmpDir, 'slow-video.mp4');
    const fakeMp4 = Buffer.concat([Buffer.from('00000018667479706d703432', 'hex'), Buffer.alloc(320 * 1024, 0x41)]);
    let dlHits = 0;
    const progressMsgs = [];

    const res = await mediaGen.callVideoGeneration({
      baseUrl: 'https://slow-video.local/v1',
      apiKey: 'sk-vid',
      model: 'generic-video-model',
      prompt: '慢速流式下载视频测试',
      outMp4Path,
      pollIntervalMs: 10,
      pollHeaderTimeoutMs: 120,
      downloadHeaderTimeoutMs: 120,
      streamStallTimeoutMs: 140,
      onProgress: (p) => progressMsgs.push(p),
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.endsWith('/videos/generations')) {
          return new Response(JSON.stringify({
            id: 'vid_slow_1',
            status: 'queued',
            poll_url: '/v1/videos/tasks/vid_slow_1',
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (u.includes('/v1/videos/tasks/vid_slow_1')) {
          return new Response(JSON.stringify({
            id: 'vid_slow_1',
            status: 'completed',
            video_url: '/v1/files/tok/slow-video.mp4',
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (u.endsWith('/v1/files/tok/slow-video.mp4')) {
          dlHits += 1;
          if (dlHits === 1) {
            // 首次下载发一块后故意卡死超过 streamStallTimeoutMs(140ms)，验证立即断流重试
            let sent = false;
            const stalledStream = new ReadableStream({
              pull(controller) {
                if (!sent) {
                  sent = true;
                  controller.enqueue(fakeMp4.subarray(0, 1024));
                  return;
                }
                return new Promise(() => {});
              },
            });
            return new Response(stalledStream, {
              status: 200,
              headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(fakeMp4.length) },
            });
          }
          // 第 2 次 5 块慢速连续流（总耗时 ~250ms > downloadHeaderTimeoutMs & streamStallTimeoutMs，每块 50ms 未停滞）
          const step = Math.ceil(fakeMp4.length / 5);
          let pos = 0;
          const okStream = new ReadableStream({
            async pull(controller) {
              if (pos >= fakeMp4.length) {
                controller.close();
                return;
              }
              await new Promise((r) => setTimeout(r, 50));
              controller.enqueue(fakeMp4.subarray(pos, Math.min(fakeMp4.length, pos + step)));
              pos += step;
            },
          });
          return new Response(okStream, {
            status: 200,
            headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(fakeMp4.length) },
          });
        }
        throw new Error(`unexpected url: ${u}`);
      },
    });

    assert.equal(res.ok, true);
    assert.equal(dlHits, 2, '首次真停滞应触发断流重试，第 2 次持续慢速流应顺利下完');
    assert.equal(fs.existsSync(outMp4Path), true);
    assert.equal(fs.statSync(outMp4Path).size, fakeMp4.length);
    assert.equal(
      progressMsgs.some((p) => p.stage === 'downloading' && /KB|MB/.test(String(p.message || ''))),
      true,
      '视频下载应上报实时字节进度',
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
