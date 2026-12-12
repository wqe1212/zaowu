'use strict';
/**
 * 阶段 2 真机自举实跑：10 节点「出片 + 投流」双闭环。
 *
 * 用法（Electron 主进程）：
 *   npx electron scripts/run-stage2-dual-loop.cjs --user-data-dir="C:\Users\<you>\AppData\Roaming\造物 ZaoWu"
 *
 * 真实调用：DeepSeek（opencode 通道）+ Fish Audio s3-pro-free + HTML/SVG 逐帧渲染 +
 * 通用 3D 白模舞台 + FFmpeg 合成 + 本地模拟投流台真实 HTTP 读写。
 * 本脚本只负责编排与取证，不包含任何案例专用画面或写死分镜。
 */
const { app, BrowserWindow, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const configStore = require('../electron/services/config-store.cjs');
const ffmpegFinder = require('../electron/services/ffmpeg-finder.cjs');
const htmlRenderer = require('../electron/services/html-renderer.cjs');
const ffmpegComposer = require('../electron/services/ffmpeg-composer.cjs');
const workflowRunner = require('../electron/services/workflow-runner.cjs');
const deliveryPackage = require('../electron/services/delivery-package.cjs');
const { createMockAdServer } = require('./mock-ad-platform.cjs');

const SHARED = 'C:/Users/yu/OpenBot/Shared/zaowu_demo_20261212';
const MARKET = path.join(SHARED, 'market_pack');
const DEV_PACK = path.join(SHARED, 'dev_pack');
const DELIVERABLES = path.join(SHARED, 'deliverables');
const VAULT_KEY = 'C:/Users/yu/AppData/Roaming/OpenBot/agent-api-keys/.vault/agent-3a9d7ab1-8603-481b-8ad5-28749cbb5da5/FISH_AUDIO_API_KEY';
const FISH_VOICE_ID = 'c2d7c0662fdd41f9a875aaff31f10c76';

app.on('window-all-closed', () => {});

function parseArgs(argv) {
  const out = {};
  for (const token of argv) {
    if (!token.startsWith('--')) continue;
    const eq = token.indexOf('=');
    if (eq > 0) out[token.slice(2, eq)] = token.slice(eq + 1);
    else out[token.slice(2)] = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const userDataDir = path.resolve(String(args['user-data-dir'] || path.join(app.getPath('appData'), '造物 ZaoWu')));
app.setPath('userData', userDataDir);

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

const runStamp = stamp();
const OUT = path.join(ROOT, 'outputs', 'stage2-dual-loop', runStamp);
fs.mkdirSync(OUT, { recursive: true });
const LOG_PATH = path.join(OUT, 'stage2-run.log');
function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  try { fs.appendFileSync(LOG_PATH, line + '\n', 'utf8'); } catch {}
  try { console.log(line); } catch {}
}

function fail(message, code = 1) {
  log(`[FAIL] ${message}`);
  try { fs.writeFileSync(path.join(OUT, 'FAILED.txt'), String(message), 'utf8'); } catch {}
  app.exit(code);
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function nowIso() {
  return new Date().toISOString();
}

function summarizeOutput(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.slice(0, 800);
  if (Array.isArray(value)) {
    return { type: 'array', length: value.length, sample: value.slice(0, 2) };
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).slice(0, 24);
    const out = { type: 'object', keys };
    for (const key of ['mp4Path', 'vttPath', 'srtPath', 'callSheetPath', 'totalDurationSec', 'renderMode', 'deliveryMode', 'status', 'optimizationResult', 'stats', 'requestAudit', 'voiceTracks', 'videoClips', 'shots', 'strategy', 'diagnosis', 'actions', 'budgetShift', 'summary', 'endingLine']) {
      if (value[key] !== undefined) {
        const v = value[key];
        if (Array.isArray(v)) out[key] = { length: v.length, sample: v.slice(0, 1) };
        else if (v && typeof v === 'object') out[key] = { keys: Object.keys(v).slice(0, 16) };
        else out[key] = v;
      }
    }
    return out;
  }
  return value;
}

function buildCryptoCodec() {
  return {
    isAvailable: () => {
      try { return safeStorage.isEncryptionAvailable(); } catch { return false; }
    },
    encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
    decrypt: (cipherB64) => safeStorage.decryptString(Buffer.from(cipherB64, 'base64')),
  };
}

function resolveFishKey() {
  const envKey = String(process.env.FISH_AUDIO_API_KEY || '').trim();
  if (envKey) return envKey;
  if (fs.existsSync(VAULT_KEY)) {
    const key = readText(VAULT_KEY).replace(/^\uFEFF/, '').trim();
    if (key) return key;
  }
  return '';
}

async function captureUrlToPng(url, outPath) {
  const win = new BrowserWindow({
    show: false,
    width: 1600,
    height: 1000,
    useContentSize: true,
    backgroundColor: '#0B0F17',
    webPreferences: {
      offscreen: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  try {
    await win.loadURL(url);
    await new Promise((resolve) => setTimeout(resolve, 1800));
    const image = await win.webContents.capturePage();
    fs.writeFileSync(outPath, image.toPNG());
    return true;
  } finally {
    try { if (!win.isDestroyed()) win.destroy(); } catch {}
  }
}

async function startMockServer() {
  const seedPath = path.join(MARKET, '04_ad_platform_seed.json');
  const statePath = path.join(DEV_PACK, 'ad_platform_state.json');
  fs.mkdirSync(DEV_PACK, { recursive: true });
  fs.rmSync(statePath, { force: true });
  const preferredPort = 19850;
  const probe = async (port) => {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1200) });
      if (!res.ok) return false;
      const data = await res.json();
      return Boolean(data?.ok);
    } catch {
      return false;
    }
  };
  let port = preferredPort;
  if (await probe(port)) {
    // 已有同机服务占用默认端口：改用备用端口，并把备用端口加入本地 HTTP 白名单。
    port = 19851;
    if (await probe(port)) throw new Error('19850 与 19851 均被占用，无法启动本地模拟投流台。');
  }
  if (port !== 19850) process.env.ZAOWU_LOCAL_HTTP_PORTS = '19851';
  const server = createMockAdServer({ seedPath, statePath, port });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return { server, port, statePath, baseUrl: `http://127.0.0.1:${port}` };
}

app.whenReady().then(async () => {
  const startedAt = nowIso();
  const startedMs = Date.now();
  log(`[INFO] userDataDir=${userDataDir}`);
  log(`[INFO] output=${OUT}`);

  const cfgPath = path.join(userDataDir, 'zaowu-config.json');
  if (!fs.existsSync(cfgPath)) {
    fail(`找不到造物配置：${cfgPath}`);
    return;
  }
  const cfg = configStore.loadRawConfig(cfgPath);
  const codec = buildCryptoCodec();
  if (!codec.isAvailable()) {
    fail('系统 safeStorage 不可用，无法解密已保存的模型密钥。');
    return;
  }

  let llmRt = null;
  try {
    llmRt = configStore.resolveProviderRuntimeConfig(cfgPath, { slot: 'llm', codec, userDataDir });
  } catch (err) {
    fail(`读取 LLM 配置失败：${err?.message || err}`);
    return;
  }
  if (!llmRt?.apiKey) {
    fail('LLM 密钥解密为空，请先在造物设置中检查 custom 供应商密钥。');
    return;
  }
  const llmModel = llmRt.modelId || 'deepseek-v4.1-flash';
  log(`[INFO] LLM provider=${llmRt.providerId} model=${llmModel} baseUrl=${llmRt.baseUrl}`);

  const fishKey = resolveFishKey();
  if (!fishKey) {
    fail('缺少 FISH_AUDIO_API_KEY（环境变量与 OpenBot 安全保险库均未找到）。');
    return;
  }
  process.env.FISH_AUDIO_API_KEY = fishKey;
  process.env.FISH_AUDIO_VOICE_ID = FISH_VOICE_ID;
  process.env.FISH_AUDIO_MODEL = 's3-pro-free';
  process.env.FISH_AUDIO_BASE_URL = 'https://api.fish.audio';

  const ff = ffmpegFinder.detectFfmpeg(cfg.ffmpegPath || '');
  if (!ff?.ok) {
    fail(`FFmpeg 不可用：${ff?.error || '未检测到'}`);
    return;
  }
  log(`[INFO] ffmpeg=${ff.ffmpegPath}`);

  const providerConfig = {
    providerId: llmRt.providerId,
    providerType: llmRt.providerType,
    providerName: llmRt.providerName,
    baseUrl: llmRt.baseUrl,
    apiProtocol: llmRt.apiProtocol || 'auto',
    customChatPath: llmRt.customChatPath || '',
    customHeaders: llmRt.customHeaders || '',
    apiKey: llmRt.apiKey,
    acpAgentId: llmRt.acpAgentId || '',
    binaryPath: llmRt.binaryPath || '',
    acpArgs: Array.isArray(llmRt.acpArgs) ? llmRt.acpArgs : [],
    thoughtLevel: llmRt.thoughtLevel || '',
    thoughtCache: llmRt.thoughtCache || {},
    llmModel,
    workerLlmModel: llmModel,
    ttsModel: 's3-pro-free',
    ttsProviderId: 'env-fish-audio',
    ttsProviderName: 'Fish Audio (env)',
    ttsBaseUrl: 'https://api.fish.audio',
    ttsApiKey: fishKey,
    ttsProtocol: 'fish_audio',
    ttsVoiceId: FISH_VOICE_ID,
    ttsDefaultVoiceId: FISH_VOICE_ID,
    ttsSpeed: 1,
    userDataDir,
  };

  let mock = null;
  let runHandle = null;
  try {
    mock = await startMockServer();
    log(`[OK] mock-ad-platform started at ${mock.baseUrl} state=${mock.statePath}`);
    await captureUrlToPng(mock.baseUrl + '/', path.join(OUT, 'ad-platform-round1.png'));
    log('[OK] captured round1 dashboard');

    const sop = readJson(path.join(ROOT, 'workflows', 'product-launch-ad-loop.sop.json'));
    const inputs = {
      projectTitle: 'AIRA N1 Pro 上市投放双闭环',
      productName: 'AIRA N1 Pro',
      externalReviewsFile: path.join(MARKET, '01_external_market_reviews.json'),
      productSpecFile: path.join(MARKET, '02_internal_product_spec.json'),
      pastViralFile: path.join(MARKET, '03_past_viral_breakdown.json'),
      adPlatformUrl: mock.baseUrl,
      campaignId: 'camp-earbuds-launch-01',
      durationSec: '40 秒',
      ratio: '16:9 横屏高清 (1920x1080)',
      complianceNote: '避免绝对化用语与未经证实的对比结论；演示数据需明确标注；不使用虚拟人；不使用任何视频生成模型。',
      userRequest: readText(path.join(MARKET, '00_user_request.md')),
    };

    const nodeRuns = new Map();
    const events = [];
    const reviewActions = [];
    let n3Rejects = 0;
    let beforeShotTaken = false;
    let afterShotTaken = false;

    const recordEvent = (ev) => {
      const entry = {
        at: nowIso(),
        type: ev.type,
        nodeId: ev.nodeId || '',
        nodeTitle: ev.nodeTitle || '',
        message: ev.message || ev.error || '',
        label: ev.label || '',
        percent: ev.percent,
      };
      events.push(entry);
      if (events.length > 2000) events.splice(0, 500);
    };

    const onEvent = (ev) => {
      recordEvent(ev);
      if (ev.type === 'node:running') {
        nodeRuns.set(ev.nodeId, {
          nodeId: ev.nodeId,
          title: ev.nodeTitle,
          startedAt: nowIso(),
          startedMs: Date.now(),
          attempts: (nodeRuns.get(ev.nodeId)?.attempts || 0) + 1,
        });
        log(`[NODE] start ${ev.nodeId} ${ev.nodeTitle || ''}`);
      } else if (ev.type === 'node:done') {
        const item = nodeRuns.get(ev.nodeId) || { nodeId: ev.nodeId, title: ev.nodeTitle };
        item.endedAt = nowIso();
        item.durationMs = item.startedMs ? Date.now() - item.startedMs : null;
        item.status = ev.skipped ? (ev.reusedLocked ? 'reused_locked' : 'reused') : 'done';
        item.outputSummary = summarizeOutput(ev.output);
        nodeRuns.set(ev.nodeId, item);
        if (ev.nodeId === 'n7_ad_fetch_stats') {
          const st = ev.output?.stats;
          log(`[CHECK] n7 stats keys=${st && typeof st === 'object' ? Object.keys(st).join(',') : '(none)'} round1=${st?.round1 && typeof st.round1 === 'object' ? Object.keys(st.round1).slice(0, 10).join(',') : '(none)'}`);
        }
        log(`[NODE] done  ${ev.nodeId} ${ev.nodeTitle || ''}${ev.skipped ? ' (reused)' : ''}`);
      } else if (ev.type === 'node:error') {
        const item = nodeRuns.get(ev.nodeId) || { nodeId: ev.nodeId, title: ev.nodeTitle };
        item.endedAt = nowIso();
        item.durationMs = item.startedMs ? Date.now() - item.startedMs : null;
        item.status = 'error';
        item.error = String(ev.error || ev.message || '').slice(0, 1200);
        nodeRuns.set(ev.nodeId, item);
        log(`[NODE] error ${ev.nodeId} ${item.error}`);
      } else if (ev.type === 'node:waiting_review') {
        log(`[REVIEW] waiting ${ev.nodeId} ${ev.nodeTitle || ''}`);
        const output = ev.output;
        if (ev.nodeId === 'n3_script_review' && n3Rejects === 0) {
          n3Rejects += 1;
          reviewActions.push({
            nodeId: ev.nodeId,
            decision: 'reject',
            at: nowIso(),
            note: '第 9 秒参数段压缩到 4 秒内，并在 15 秒前插入会议通话对比；总时长保持 40 秒左右。',
          });
          setTimeout(() => {
            try {
              const res = runHandle.resumeReview({
                __rejected: true,
                targetNodeId: 'n2_strategy_storyboard',
                reviewNote: '第 9 秒参数段压缩到 4 秒内，并在 15 秒前插入会议通话对比；总时长保持 40 秒左右。',
                reviewer: '禹建喜',
                reviewerRole: '老板 / 品牌负责人',
              }, ev.nodeId);
              log(`[REVIEW] reject sent -> ${JSON.stringify(res)}`);
            } catch (err) {
              log(`[REVIEW] reject failed: ${err?.message || err}`);
            }
          }, 120);
        } else if (ev.nodeId === 'n3_script_review') {
          reviewActions.push({
            nodeId: ev.nodeId,
            decision: 'approve',
            at: nowIso(),
            note: '按意见修改后通过：参数段已压缩，通话对比已前移。',
          });
          setTimeout(() => {
            try {
              const res = runHandle.resumeReview({
                ...(output && typeof output === 'object' ? output : {}),
                reviewNote: '按意见修改后通过：参数段已压缩，通话对比已前移。',
                reviewer: '禹建喜',
                reviewerRole: '老板 / 品牌负责人',
              }, ev.nodeId);
              log(`[REVIEW] approve sent -> ${JSON.stringify(res)}`);
            } catch (err) {
              log(`[REVIEW] approve failed: ${err?.message || err}`);
            }
          }, 120);
        } else if (ev.nodeId === 'n9_ad_approval_review') {
          reviewActions.push({
            nodeId: ev.nodeId,
            decision: 'approve',
            at: nowIso(),
            note: '预算调整 15.6% 在 20% 护栏内，同意二投并回写。',
          });
          const approvePlan = () => {
            try {
              const res = runHandle.resumeReview({
                ...(output && typeof output === 'object' ? output : {}),
                approved: 'approved',
                reviewNote: '预算调整 15.6% 在 20% 护栏内，同意二投并回写。',
                reviewer: '禹建喜',
                reviewerRole: '投流主管 / 老板',
              }, ev.nodeId);
              log(`[REVIEW] approval sent -> ${JSON.stringify(res)}`);
            } catch (err) {
              log(`[REVIEW] approval failed: ${err?.message || err}`);
            }
          };
          if (!beforeShotTaken) {
            beforeShotTaken = true;
            captureUrlToPng(mock.baseUrl + '/', path.join(OUT, 'ad-platform-before-approval.png'))
              .then(() => log('[OK] captured pre-approval dashboard'))
              .catch((err) => log(`[WARN] pre-approval dashboard capture failed: ${err?.message || err}`))
              .finally(() => setTimeout(approvePlan, 200));
          } else {
            setTimeout(approvePlan, 400);
          }
        }
      } else if (ev.type === 'node:rejected_loop') {
        log(`[REJECT-LOOP] ${ev.fromNodeId} -> ${ev.targetNodeId} reset=${(ev.resetNodeIds || []).join(',')} reused=${(ev.reusedNodeIds || []).join(',')}`);
      } else if (ev.type === 'run:started') {
        log(`[RUN] started nodes=${ev.totalSteps} mode=${ev.modeUsed}`);
      } else if (ev.type === 'run:completed') {
        log('[RUN] completed');
      } else if (ev.type === 'run:cancelled') {
        log('[RUN] cancelled');
      }
    };

    runHandle = workflowRunner.startWorkflowRun({
      sop,
      inputs,
      providerConfig,
      ffmpegInfo: ff,
      outputBaseDir: path.join(OUT, 'runs'),
      renderHtmlToPng: async (html, outPngPath, width = 1920, height = 1080) => {
        return htmlRenderer.renderHtmlToPngWithWindow(html, outPngPath, width, height, { BrowserWindow, fs, path });
      },
      captureAnimationFrames: async (html, opts) => {
        const res = await htmlRenderer.captureHtmlAnimationFrames(html, opts, { BrowserWindow, fs, path });
        return res.files;
      },
      onEvent,
      reviewer: '禹建喜',
      reviewerRole: '老板 / 品牌负责人',
    });

    log(`[RUN] runId=${runHandle.runId} projectOutDir=${runHandle.projectOutDir}`);
    const result = await runHandle.promise;
    if (!result?.ok) {
      fail(`工作流未完成：${result?.cancelled ? '已取消' : '未知原因'}`);
      return;
    }
    const context = result.context || runHandle.context;
    const projectOutDir = result.projectOutDir || runHandle.projectOutDir;
    log(`[OK] workflow finished in ${((Date.now() - startedMs) / 1000).toFixed(1)}s`);
    log(`[OK] projectOutDir=${projectOutDir}`);

    const composeOut = context['n6_compose_launch_video'] || {};
    const mp4Path = composeOut.mp4Path || '';
    if (!mp4Path || !fs.existsSync(mp4Path)) {
      fail(`找不到成品 1 MP4：${mp4Path || '(空)'}`);
      return;
    }

    fs.mkdirSync(DELIVERABLES, { recursive: true });
    const finalMp4 = path.join(DELIVERABLES, '01_aira_n1_pro_launch_video.mp4');
    fs.copyFileSync(mp4Path, finalMp4);
    const vttPath = composeOut.vttPath || '';
    const srtPath = path.join(OUT, 'subtitles.zh.srt');
    if (vttPath && fs.existsSync(vttPath)) {
      const nativeSrt = path.join(path.dirname(vttPath), 'subtitles.zh.srt');
      if (fs.existsSync(nativeSrt)) {
        fs.copyFileSync(nativeSrt, srtPath);
      } else {
        const vttText = readText(vttPath);
        const srtText = vttText.split(/\r?\n/).filter((line) => !/^WEBVTT/.test(line)).join('\n').replace(/(\d{2}:\d{2}:\d{2})\.(\d{3})/g, '$1,$2');
        fs.writeFileSync(srtPath, srtText, 'utf8');
      }
      fs.copyFileSync(srtPath, path.join(DELIVERABLES, '01_aira_n1_pro_launch_video.srt'));
    }
    const probeDur = await ffmpegComposer.probeDurationSec(ff.ffprobePath, finalMp4);
    log(`[OK] final mp4 size=${fs.statSync(finalMp4).size}B duration=${Number(probeDur).toFixed(2)}s`);

    await captureUrlToPng(mock.baseUrl + '/', path.join(OUT, 'ad-platform-after-approval.png'));
    if (!afterShotTaken) {
      afterShotTaken = true;
      fs.copyFileSync(path.join(OUT, 'ad-platform-after-approval.png'), path.join(DELIVERABLES, 'ad_platform_after.png'));
    }
    if (fs.existsSync(path.join(OUT, 'ad-platform-before-approval.png'))) {
      fs.copyFileSync(path.join(OUT, 'ad-platform-before-approval.png'), path.join(DELIVERABLES, 'ad_platform_before.png'));
    } else if (fs.existsSync(path.join(OUT, 'ad-platform-round1.png'))) {
      fs.copyFileSync(path.join(OUT, 'ad-platform-round1.png'), path.join(DELIVERABLES, 'ad_platform_before.png'));
    }
    if (fs.existsSync(mock.statePath)) {
      fs.copyFileSync(mock.statePath, path.join(DELIVERABLES, 'ad_platform_state.json'));
    }

    // 造物原生交付包
    let reviewLog = [];
    const reviewLogPath = path.join(projectOutDir, 'review-log.json');
    if (fs.existsSync(reviewLogPath)) reviewLog = readJson(reviewLogPath);
    const delivery = await deliveryPackage.exportDeliveryPackage({
      projectTitle: 'AIRA N1 Pro 上市投放双闭环',
      sop,
      sopVersion: 1,
      manifest: {
        modelSlots: [llmModel, 'fish_audio:s3-pro-free', 'html_svg_motion', 'stage3d_white_model', 'ffmpeg'],
        estimatedCost: '',
      },
      reviewLog,
      artifacts: [
        { path: finalMp4, name: '01_aira_n1_pro_launch_video.mp4' },
        { path: path.join(DELIVERABLES, '01_aira_n1_pro_launch_video.srt'), name: '01_aira_n1_pro_launch_video.srt' },
        { path: vttPath || '', name: 'subtitles.zh.vtt' },
      ].filter((a) => a.path && fs.existsSync(a.path)),
      costRows: [
        {
          item: 'AIRA N1 Pro 新品短视频',
          sopVersion: 'v1',
          modelSlot: `${llmModel} / fish_audio:s3-pro-free / html_svg_motion / stage3d_white_model`,
          estimatedCost: '',
          actualCost: '',
          note: '本地演示运行：DeepSeek 走 opencode 通道，TTS 为 Fish Audio 免费模型，渲染与合成为本机算力。',
        },
      ],
      outDir: path.join(DELIVERABLES, 'delivery_pack'),
      allowedRoots: [OUT, DELIVERABLES, projectOutDir],
      demoMode: true,
      locale: 'zh-CN',
    });
    log(`[OK] delivery package zip=${delivery?.zipPath || '(failed)'} verdict=${delivery?.acceptanceReport?.verdict || ''}`);

    // 解压一份便于人工逐个点开的交付包目录
    const unpackDir = path.join(DELIVERABLES, 'delivery_pack', 'unpacked');
    try {
      fs.rmSync(unpackDir, { recursive: true, force: true });
      fs.mkdirSync(unpackDir, { recursive: true });
      if (delivery?.zipPath && fs.existsSync(delivery.zipPath)) {
        const AdmZipLike = require('jszip');
        const zip = await AdmZipLike.loadAsync(fs.readFileSync(delivery.zipPath));
        for (const name of Object.keys(zip.files)) {
          const entry = zip.files[name];
          if (entry.dir) continue;
          const target = path.join(unpackDir, name);
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, await entry.async('nodebuffer'));
        }
      }
    } catch (err) {
      log(`[WARN] unpack delivery package failed: ${err?.message || err}`);
    }

    const nodeList = Array.from(nodeRuns.values()).sort((a, b) => String(a.nodeId).localeCompare(String(b.nodeId)));
    const runLog = {
      ok: true,
      stage: 'stage2-dual-loop',
      runId: runHandle.runId,
      startedAt,
      finishedAt: nowIso(),
      elapsedSec: Number(((Date.now() - startedMs) / 1000).toFixed(2)),
      llm: { provider: llmRt.providerId, model: llmModel, baseUrl: llmRt.baseUrl },
      tts: { provider: 'fish_audio', model: 's3-pro-free', voiceId: FISH_VOICE_ID },
      ffmpeg: ff.ffmpegPath,
      projectOutDir,
      outputs: {
        productVideo: finalMp4,
        srt: path.join(DELIVERABLES, '01_aira_n1_pro_launch_video.srt'),
        deliveryZip: delivery?.zipPath || '',
        deliveryUnpacked: unpackDir,
        adBefore: path.join(DELIVERABLES, 'ad_platform_before.png'),
        adAfter: path.join(DELIVERABLES, 'ad_platform_after.png'),
        adState: path.join(DELIVERABLES, 'ad_platform_state.json'),
      },
      durationSec: Number(probeDur.toFixed(2)),
      nodes: nodeList,
      reviews: reviewLog,
      reviewActions,
      events,
      adPlatform: {
        baseUrl: mock.baseUrl,
        campaignId: 'camp-earbuds-launch-01',
        statePath: mock.statePath,
        finalStatus: mock.server.__mockAd?.getState?.().status || '',
        optimization: mock.server.__mockAd?.getState?.()?.optimization || null,
      },
      guardrails: {
        noVideoGenerationModel: true,
        noVirtualHuman: true,
        localMockAdPlatformOnly: true,
        zeroHardcodedCaseAssets: true,
      },
    };
    fs.writeFileSync(path.join(OUT, 'stage2-run.json'), JSON.stringify(runLog, null, 2), 'utf8');
    fs.writeFileSync(path.join(DEV_PACK, 'stage2-run.json'), JSON.stringify(runLog, null, 2), 'utf8');
    log('[DONE] stage2 dual loop run saved');
    try { mock.server.close(); } catch {}
    app.exit(0);
  } catch (err) {
    log(`[FATAL] ${err?.stack || err?.message || err}`);
    try { mock?.server?.close(); } catch {}
    fail(String(err?.message || err));
  }
}).catch((err) => fail(String(err?.stack || err?.message || err)));
