'use strict';
/**
 * 零密钥离线全链路实战沙盒（服务端）。
 *
 * 真实执行的部分：
 * - 打回影响集：shared/reject-impact.cjs computeRejectImpact
 * - 审校账本：shared/review-log.cjs 校验后落盘 review-log.json
 * - 本机配音：tts-engine synthesizeShotAudio({ localOnly: true })（Windows SAPI 或本机兜底音轨）
 * - 1080P 成片：ffmpeg-composer composeFilm（1920x1080 H.264 + AAC + 烧录字幕）
 * - 离线验收包：delivery-package exportDeliveryPackage（含 review-log/cost-report/acceptance-report/checksums）
 *
 * 真实标注为离线样板数据的部分：事实卡、6 镜脚本、分镜视觉帧、成本金额（0 API 调用）。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const {
  SANDBOX_NOTICE,
  SANDBOX_TEMPLATE_FILE,
  SANDBOX_SOP_VERSION,
  SANDBOX_SHOTS,
  SANDBOX_SHOTS_V2,
  SANDBOX_FRAME_FILES,
  SANDBOX_REJECT_TARGETS,
  buildSandboxSop,
  createInitialNodes,
  computeSandboxImpact,
} = require('../../shared/sandbox-plan.cjs');
const { createReviewRecord, appendReviewRecord, summarizeReviewLog } = require('../../shared/review-log.cjs');
const { verifyChecksums } = require('./delivery-package.cjs');

function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

function execFileAsync(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 120000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, ...options }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message || err).slice(-400)));
      else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function createSandboxService(deps = {}) {
  const fsImpl = deps.fs || fs;
  const pathImpl = deps.path || path;
  const getFfmpegInfo = deps.getFfmpegInfo || (() => ({ ok: false, ffmpegPath: '', ffprobePath: '' }));
  const getOutputBaseDir = deps.getOutputBaseDir || (() => pathImpl.join(process.cwd(), 'outputs'));
  const templatesDir = deps.templatesDir || pathImpl.resolve(__dirname, '../../workflows');
  const framesDir = deps.framesDir || pathImpl.resolve(__dirname, '../assets/sandbox');
  const ttsEngine = deps.ttsEngine || require('./tts-engine.cjs');
  const ffmpegComposer = deps.ffmpegComposer || require('./ffmpeg-composer.cjs');
  const deliveryPackage = deps.deliveryPackage || require('./delivery-package.cjs');
  const JSZip = deps.JSZip || require('jszip');
  const now = deps.now || (() => new Date());
  const runs = new Map();

  function stateFile(runId) {
    return pathImpl.join(getOutputBaseDir(), 'offline-sandbox', runId, 'sandbox-state.json');
  }

  function saveState(state) {
    state.updatedAt = now().toISOString();
    fsImpl.mkdirSync(state.runDir, { recursive: true });
    fsImpl.writeFileSync(pathImpl.join(state.runDir, 'sandbox-state.json'), JSON.stringify(state, null, 2) + '\n', 'utf8');
    runs.set(state.runId, state);
  }

  function loadState(runId) {
    const id = String(runId || '').trim();
    if (!id) return null;
    if (runs.has(id)) return runs.get(id);
    const candidates = [
      stateFile(id),
      pathImpl.join(getOutputBaseDir(), 'offline-sandbox', id, 'sandbox-state.json'),
    ];
    for (const file of candidates) {
      try {
        if (fsImpl.existsSync(file)) {
          const parsed = JSON.parse(fsImpl.readFileSync(file, 'utf8'));
          runs.set(parsed.runId || id, parsed);
          return parsed;
        }
      } catch { /* ignore broken state */ }
    }
    return null;
  }

  function fail(error, code = 'SANDBOX_ERROR') {
    return { ok: false, error, code };
  }

  function getNode(state, id) {
    return (state.nodes || []).find((n) => n.id === id) || null;
  }

  function writeReviewLog(state) {
    fsImpl.writeFileSync(pathImpl.join(state.runDir, 'review-log.json'), JSON.stringify(state.reviewLog || [], null, 2) + '\n', 'utf8');
  }

  function copyFrames(state, variant) {
    const names = SANDBOX_FRAME_FILES[variant] || SANDBOX_FRAME_FILES.v1;
    const targetDir = pathImpl.join(state.runDir, 'frames', variant);
    fsImpl.mkdirSync(targetDir, { recursive: true });
    return names.map((name) => {
      const src = pathImpl.join(framesDir, name);
      const dest = pathImpl.join(targetDir, name);
      if (!fsImpl.existsSync(dest)) fsImpl.copyFileSync(src, dest);
      return dest;
    });
  }

  function framesExist() {
    try {
      return fsImpl.existsSync(pathImpl.join(framesDir, SANDBOX_FRAME_FILES.v2[0]));
    } catch {
      return false;
    }
  }

  async function synthesizeVoices(state, shots, ffmpegInfo, outDir) {
    const voiceDir = outDir || pathImpl.join(state.runDir, 'voice');
    fsImpl.mkdirSync(voiceDir, { recursive: true });
    // 6 镜口播互不依赖，本机并发合成以缩短预演等待；每镜输出独立 WAV 文件，后续按实际时长对齐画面。
    const tracks = await Promise.all(shots.map(async (shot, i) => {
      const res = await ttsEngine.synthesizeShotAudio({
        shot,
        index: i,
        outDir: pathImpl.join(voiceDir, `shot-${String(i + 1).padStart(2, '0')}`),
        providerConfig: {},
        ffmpegPath: ffmpegInfo.ffmpegPath || '',
        ffprobePath: ffmpegInfo.ffprobePath || '',
        localOnly: true,
      });
      if (!res || !res.ok) throw new Error(`第 ${i + 1} 镜本机配音失败`);
      return {
        shotNo: shot.shotNo,
        audioPath: res.audioPath,
        durationSec: Number(res.durationSec) || 0,
        text: res.text || shot.narration,
        engineUsed: res.engineUsed || 'local',
        voiceId: res.voiceId || '',
      };
    }));
    state.counters.ttsShotSynthCalls += tracks.length;
    state.counters.ttsBatchRuns += 1;
    state.voice = {
      generated: true,
      calls: tracks.length,
      batchRuns: state.counters.ttsBatchRuns,
      engineUsed: tracks[0]?.engineUsed || 'local',
      tracks,
      generatedAt: now().toISOString(),
    };
    return tracks;
  }

  async function start({ resumeRunId = '' } = {}) {
    const existing = loadState(resumeRunId);
    if (existing) return { ok: true, resumed: true, state: clone(existing) };
    if (!framesExist()) return fail('内置分镜视觉帧缺失，无法启动离线沙盒。', 'FRAMES_MISSING');
    const baseTemplatePath = pathImpl.join(templatesDir, SANDBOX_TEMPLATE_FILE);
    if (!fsImpl.existsSync(baseTemplatePath)) {
      return fail(`未找到主推模板 ${SANDBOX_TEMPLATE_FILE}`, 'TEMPLATE_MISSING');
    }
    const runId = `sbx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const outputRoot = getOutputBaseDir();
    const runDir = pathImpl.join(outputRoot, 'offline-sandbox', runId);
    fsImpl.mkdirSync(runDir, { recursive: true });
    const sop = buildSandboxSop(SANDBOX_NOTICE);
    const sopJson = JSON.stringify(sop, null, 2) + '\n';
    fsImpl.writeFileSync(pathImpl.join(runDir, 'sandbox-scene.sop.json'), sopJson, 'utf8');

    const state = {
      runId,
      runDir,
      createdAt: now().toISOString(),
      updatedAt: now().toISOString(),
      dataSource: 'offline_sample',
      notice: SANDBOX_NOTICE,
      baseTemplate: {
        id: 'product-launch-ad-loop',
        fileName: SANDBOX_TEMPLATE_FILE,
        sha256: crypto.createHash('sha256').update(fsImpl.readFileSync(baseTemplatePath)).digest('hex'),
      },
      sopSha256: sha256Text(sopJson),
      stage: 'created',
      nodes: createInitialNodes(),
      edges: sop.edges,
      shots: SANDBOX_SHOTS,
      scriptRevision: 1,
      frames: { revision: 'v1', count: 6 },
      voice: { generated: false, calls: 0, batchRuns: 0, engineUsed: '', tracks: [], generatedAt: '' },
      compose: { calls: 0, mp4Path: '', durationSec: 0, width: 0, height: 0, probe: null, elapsedMs: 0 },
      impactHistory: [],
      reviewLog: [],
      counters: {
        llmApiCalls: 0,
        ttsShotSynthCalls: 0,
        ttsBatchRuns: 0,
        composeCalls: 0,
        realFfmpegCompose: false,
        voiceReuseCount: 0,
      },
      delivery: null,
    };
    saveState(state);
    return { ok: true, resumed: false, state: clone(state) };
  }

  function get({ runId } = {}) {
    const state = loadState(runId);
    if (!state) return fail('未找到该离线沙盒记录，请重新开始。', 'NOT_FOUND');
    return { ok: true, state: clone(state) };
  }

  async function prepare({ runId } = {}) {
    const state = loadState(runId);
    if (!state) return fail('未找到该离线沙盒记录，请重新开始。', 'NOT_FOUND');
    if (state.stage !== 'created') {
      return { ok: true, reused: true, state: clone(state) };
    }
    if (!framesExist()) return fail('内置分镜视觉帧缺失，无法生成首轮画面。', 'FRAMES_MISSING');
    const ffmpegInfo = getFfmpegInfo();
    const t0 = Date.now();
    try {
      copyFrames(state, 'v1');
      const tracks = await synthesizeVoices(state, SANDBOX_SHOTS, ffmpegInfo);
      const set = (id, patch) => {
        const node = getNode(state, id);
        if (node) Object.assign(node, patch);
      };
      set('n1_brief', { status: 'completed', revision: 1, note: '已载入明文事实卡（离线样板数据）' });
      set('n2_script', { status: 'completed', revision: 1, note: '样板初稿 v1（固定离线脚本，非 AI 实时生成）' });
      set('n3_review_script', { status: 'completed', revision: 1, note: '离线预演：脚本合规预检通过（不写入人工签字账本）' });
      set('n4_visual', { status: 'completed', revision: 1, note: '已生成 6 张内置样板分镜帧 v1（旧版暖橙主色）' });
      set('n5_voice', { status: 'completed', revision: 1, note: `本机配音 ${tracks.length} 段已就绪（${state.voice.engineUsed}，0 外部调用）` });
      set('n6_compose', { status: 'pending', revision: 0, note: '等待终审签字通过后用 FFmpeg 合成 1080P 成片' });
      set('n7_review_final', { status: 'waiting', revision: 0, note: '等待你亲手体验：打回重写或签字通过' });
      state.stage = 'prepared';
      state.prepareElapsedMs = Date.now() - t0;
      saveState(state);
      return { ok: true, state: clone(state) };
    } catch (err) {
      return fail(`首轮预演失败：${err.message || err}`, 'PREPARE_FAILED');
    }
  }

  function countPriorRejects(state, reviewNodeId, targetNodeId) {
    return (state.reviewLog || []).filter((r) => r.decision === 'reject' && r.nodeId === reviewNodeId && r.targetNodeId === targetNodeId).length;
  }

  async function reject({ runId, targetNodeId = 'n4_visual', reviewNodeId = 'n7_review_final', note = '', reviewerName = '', reviewerRole = '' } = {}) {
    const state = loadState(runId);
    if (!state) return fail('未找到该离线沙盒记录，请重新开始。', 'NOT_FOUND');
    if (!['prepared', 'rejected'].includes(state.stage)) {
      return fail('当前阶段不能再打回：请重新开始一轮离线沙盒体验。', 'BAD_STAGE');
    }
    const target = SANDBOX_REJECT_TARGETS.find((t) => t.id === targetNodeId);
    if (!target) return fail('退回目标不在沙盒支持范围（仅支持退回画面分支或脚本节点）。', 'BAD_TARGET');
    const cleanNote = String(note || '').trim();
    if (!cleanNote) return fail('驳回必须填写修改理由（将写入 review-log.json）。', 'NOTE_REQUIRED');
    const prior = countPriorRejects(state, reviewNodeId, targetNodeId);
    if (prior >= 2) return fail('该闸门对同一目标已打回 2 次，达到本例上限；请签字通过或重新开始沙盒。', 'MAX_RETRIES');

    const impact = computeSandboxImpact({ nodeStates: state.nodes, targetNodeId, reviewNodeId });
    if (!impact.ok) return fail(impact.error || '影响集计算失败', 'IMPACT_FAILED');

    const reviewNode = getNode(state, reviewNodeId);
    const targetNode = getNode(state, targetNodeId);
    const reviewer = String(reviewerName || '').trim() || '本机体验审核人';
    const role = String(reviewerRole || '').trim() || (reviewNode?.roleLabel || '内容负责人');
    const revisionBefore = state.scriptRevision;
    const record = createReviewRecord({
      sopId: 'product-launch-ad-loop',
      sopVersion: SANDBOX_SOP_VERSION,
      runId: state.runId,
      nodeId: reviewNodeId,
      nodeTitle: reviewNode?.title || '终审签字闸门',
      decision: 'reject',
      note: cleanNote,
      targetNodeId,
      targetNodeTitle: targetNode?.title || targetNodeId,
      attempt: prior + 1,
      maxRetries: 2,
      applied: true,
      output: { scriptRevision: revisionBefore, framesRevision: state.frames.revision, impact: { resetNodeIds: impact.resetNodeIds, reusedNodeIds: impact.reusedNodeIds } },
      reviewer,
      reviewerRole: role,
      createdAt: now().toISOString(),
      extra: {
        dataSource: 'offline_sample',
        offlineSample: true,
        impactResetNodeIds: impact.resetNodeIds,
        impactReusedNodeIds: impact.reusedNodeIds,
        reusedParallelVoice: impact.reusedParallelVoice,
        savedTtsShotSynthCalls: impact.reusedParallelVoice ? (state.voice.tracks?.length || 6) : 0,
      },
    });
    const appended = appendReviewRecord(state.reviewLog, record);
    if (!appended.ok) return fail(`审校账本校验失败：${appended.errors.join('；')}`, 'REVIEW_INVALID');
    state.reviewLog = appended.records;
    writeReviewLog(state);

    // 按真实影响集重跑：仅在 resetNodeIds 内的节点重做，其余节点保留产出（含并行配音分支）。
    const ffmpegInfo = getFfmpegInfo();
    try {
      if (targetNodeId === 'n2_script') {
        // 脚本重写：样板脚本切到 v2，画面同步换新版 VI 帧，配音按新口播重新合成。
        state.scriptRevision = Math.max(2, (state.scriptRevision || 1) + 1);
        state.shots = SANDBOX_SHOTS_V2;
        state.frames.revision = 'v2';
        copyFrames(state, 'v2');
        await synthesizeVoices(state, SANDBOX_SHOTS_V2, ffmpegInfo);
        for (const id of impact.resetNodeIds) {
          const node = getNode(state, id);
          if (!node) continue;
          if (id === 'n2_script') Object.assign(node, { status: 'completed', revision: (node.revision || 1) + 1, note: '样板重写稿 v2：补充卖点与收尾口播，已通过合规替换' });
          else if (id === 'n3_review_script') Object.assign(node, { status: 'completed', revision: (node.revision || 1) + 1, note: '离线预演：重写稿复检通过（不写入人工签字账本）' });
          else if (id === 'n4_visual') Object.assign(node, { status: 'completed', revision: (node.revision || 1) + 1, note: '按重写脚本重做：新版深蓝金 VI 样板帧 v2' });
          else if (id === 'n5_voice') Object.assign(node, { status: 'completed', revision: (node.revision || 1) + 1, note: `口播变更，已按重写稿重新本机配音 ${state.voice.tracks.length} 段` });
          else if (id === 'n6_compose') Object.assign(node, { status: 'pending', note: '受打回影响：需用重做后的画面与配音重新合成' });
          else if (id === 'n7_review_final') Object.assign(node, { status: 'waiting', note: '已收到驳回意见，等待重新送审与签字' });
        }
        Object.assign(getNode(state, 'n1_brief'), { revision: getNode(state, 'n1_brief')?.revision || 1, reusedCount: (getNode(state, 'n1_brief')?.reusedCount || 0) + 1 });
      } else {
        // 默认路径：打回 n4_visual 画面分支，n5_voice 等并行/上游节点全部保留复用。
        state.frames.revision = 'v2';
        copyFrames(state, 'v2');
        const n4 = getNode(state, 'n4_visual');
        if (n4) {
          n4.status = 'completed';
          n4.revision = (n4.revision || 1) + 1;
          n4.note = `打回后重做完成：新版深蓝金 VI 样板帧 v2（第 ${n4.revision} 版）`;
        }
        const n6 = getNode(state, 'n6_compose');
        if (n6) Object.assign(n6, { status: 'pending', note: '受画面返工影响：待重新合成 1080P 成片' });
        const n7 = getNode(state, 'n7_review_final');
        if (n7) Object.assign(n7, { status: 'waiting', note: '已收到驳回意见，等待重做后的画面重新送审' });
        for (const id of impact.reusedNodeIds) {
          const node = getNode(state, id);
          if (!node) continue;
          node.reusedCount = (node.reusedCount || 0) + 1;
          if (id === 'n5_voice') {
            node.note = `并行配音分支保留复用（未重新调用本机语音；合成调用保持 ${state.voice.calls} 段 / ${state.voice.batchRuns} 次批量）`;
          }
        }
        if (impact.reusedParallelVoice) state.counters.voiceReuseCount += 1;
      }
    } catch (err) {
      return fail(`打回重做失败：${err.message || err}`, 'REDO_FAILED');
    }

    state.impactHistory.push({
      at: now().toISOString(),
      reviewNodeId,
      targetNodeId,
      targetTitle: targetNode?.title || targetNodeId,
      note: cleanNote,
      reviewer,
      reviewerRole: role,
      attempt: prior + 1,
      impact: {
        ok: true,
        resetNodeIds: impact.resetNodeIds,
        reusedNodeIds: impact.reusedNodeIds,
        resetTitles: impact.resetTitles,
        reusedTitles: impact.reusedTitles,
        reusedParallelVoice: impact.reusedParallelVoice,
        savedVoiceCalls: impact.savedVoiceCalls,
        summary: impact.summary,
      },
    });
    state.compose.mp4Path = '';
    state.stage = 'rejected';
    saveState(state);
    return { ok: true, impact: clone(impact), record, state: clone(state) };
  }

  function approve({ runId, reviewNodeId = 'n7_review_final', reviewerName = '', reviewerRole = '', note = '' } = {}) {
    const state = loadState(runId);
    if (!state) return fail('未找到该离线沙盒记录，请重新开始。', 'NOT_FOUND');
    if (!['prepared', 'rejected'].includes(state.stage)) {
      return fail('当前阶段不能重复签字：成片已签字或已进入合成。', 'BAD_STAGE');
    }
    const reviewer = String(reviewerName || '').trim() || '本机体验审核人';
    const role = String(reviewerRole || '').trim() || (getNode(state, reviewNodeId)?.roleLabel || '内容负责人');
    const cleanNote = String(note || '').trim() || (state.impactHistory.length
      ? '终审通过：确认重做后的画面与复用配音，同意进入 1080P 成片合成。'
      : '终审通过：确认样板脚本与分镜，同意进入 1080P 成片合成。');
    const lastImpact = state.impactHistory[state.impactHistory.length - 1] || null;
    const reviewNode = getNode(state, reviewNodeId);
    const record = createReviewRecord({
      sopId: 'product-launch-ad-loop',
      sopVersion: SANDBOX_SOP_VERSION,
      runId: state.runId,
      nodeId: reviewNodeId,
      nodeTitle: reviewNode?.title || '终审签字闸门',
      decision: 'approve',
      note: cleanNote,
      targetNodeId: '',
      targetNodeTitle: '',
      attempt: (state.reviewLog || []).filter((r) => r.nodeId === reviewNodeId).length + 1,
      maxRetries: 2,
      applied: true,
      output: {
        scriptRevision: state.scriptRevision,
        framesRevision: state.frames.revision,
        rejectCount: state.impactHistory.length,
        reusedParallelVoice: Boolean(lastImpact?.impact?.reusedParallelVoice),
      },
      reviewer,
      reviewerRole: role,
      createdAt: now().toISOString(),
      extra: {
        dataSource: 'offline_sample',
        offlineSample: true,
        reusedParallelVoice: Boolean(lastImpact?.impact?.reusedParallelVoice),
        voiceSynthesisCallsAtSign: state.counters.ttsShotSynthCalls,
        llmApiCallsAtSign: state.counters.llmApiCalls,
      },
    });
    const appended = appendReviewRecord(state.reviewLog, record);
    if (!appended.ok) return fail(`审校账本校验失败：${appended.errors.join('；')}`, 'REVIEW_INVALID');
    state.reviewLog = appended.records;
    writeReviewLog(state);

    const n7 = getNode(state, reviewNodeId);
    if (n7) {
      n7.status = 'completed';
      n7.revision = (n7.revision || 0) + 1;
      n7.note = `审核通过并签字：${reviewer}（${role}）`;
    }
    state.signature = { reviewer, reviewerRole: role, signedAt: record.createdAt, note: cleanNote };
    state.stage = 'approved';
    saveState(state);
    return { ok: true, record, state: clone(state) };
  }

  async function probeMedia(ffmpegPath, ffprobePath, mp4Path) {
    const probe = { video: null, audio: null, volume: null };
    try {
      const { stdout } = await execFileAsync(ffprobePath || 'ffprobe', [
        '-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', mp4Path,
      ], { timeout: 30000 });
      const json = JSON.parse(stdout || '{}');
      const v = (json.streams || []).find((s) => s.codec_type === 'video') || null;
      const a = (json.streams || []).find((s) => s.codec_type === 'audio') || null;
      probe.video = v ? { codec: v.codec_name, width: Number(v.width), height: Number(v.height), fps: v.r_frame_rate || '', durationSec: Number(json.format?.duration || v.duration || 0) } : null;
      probe.audio = a ? { codec: a.codec_name, sampleRate: Number(a.sample_rate), channels: Number(a.channels), durationSec: Number(a.duration || json.format?.duration || 0) } : null;
      probe.format = { durationSec: Number(json.format?.duration || 0), sizeBytes: Number(json.format?.size || 0), bitRate: Number(json.format?.bit_rate || 0) };
    } catch (err) {
      probe.probeError = String(err.message || err);
    }
    try {
      const { stderr } = await execFileAsync(ffmpegPath, ['-hide_banner', '-nostats', '-i', mp4Path, '-af', 'volumedetect', '-vn', '-f', 'null', '-'], { timeout: 60000 });
      const mean = /mean_volume:\s*(-?[\d.]+)\s*dB/i.exec(stderr);
      const max = /max_volume:\s*(-?[\d.]+)\s*dB/i.exec(stderr);
      probe.volume = { meanDb: mean ? Number(mean[1]) : null, maxDb: max ? Number(max[1]) : null };
    } catch (err) {
      probe.volumeError = String(err.message || err).slice(-200);
    }
    return probe;
  }

  async function compose({ runId } = {}) {
    const state = loadState(runId);
    if (!state) return fail('未找到该离线沙盒记录，请重新开始。', 'NOT_FOUND');
    if (!['approved', 'composed', 'exported'].includes(state.stage)) {
      return fail('请先完成终审签字通过，再用 FFmpeg 合成 1080P 成片。', 'NOT_APPROVED');
    }
    if (state.compose?.mp4Path && fsImpl.existsSync(state.compose.mp4Path)) {
      return { ok: true, reused: true, state: clone(state) };
    }
    const ffmpegInfo = getFfmpegInfo();
    if (!ffmpegInfo?.ok || !ffmpegInfo.ffmpegPath) {
      return fail('未检测到 FFmpeg：请先在向导或模型中心点「一键下载并安装官方 FFmpeg」，或手动选择本机 ffmpeg.exe。', 'FFMPEG_MISSING');
    }
    try {
      const shots = state.scriptRevision > 1 ? SANDBOX_SHOTS_V2 : SANDBOX_SHOTS;
      if (!state.voice?.tracks?.length) {
        await synthesizeVoices(state, shots, ffmpegInfo);
      }
      const tracks = state.voice.tracks;
      const voiceTracks = shots.map((shot, i) => {
        const track = tracks[i] || {};
        return {
          shotNo: shot.shotNo,
          audioPath: track.audioPath || '',
          durationSec: Number(track.durationSec) || 0,
          text: shot.narration,
          engineUsed: track.engineUsed || 'local',
          voiceId: track.voiceId || '',
        };
      });
      const variant = state.frames.revision === 'v2' ? 'v2' : 'v1';
      const framePaths = copyFrames(state, variant);
      const visualFrames = framePaths.map((file, i) => ({ path: file, shotNo: i + 1, mediaKind: 'image' }));
      const outDir = pathImpl.join(state.runDir, 'compose');
      const t0 = Date.now();
      const res = await ffmpegComposer.composeFilm({
        ffmpegPath: ffmpegInfo.ffmpegPath,
        ffprobePath: ffmpegInfo.ffprobePath || '',
        projectTitle: '栖木晨露修护精华 · 6 镜宣发合规成片（离线演示样板）',
        shots,
        visualFrames,
        voiceTracks,
        outDir,
        width: 1920,
        height: 1080,
        audioMode: 'narration',
        burnSubtitles: true,
      });
      const elapsedMs = Date.now() - t0;
      if (!res?.ok || !res.mp4Path || !fsImpl.existsSync(res.mp4Path)) {
        return fail('FFmpeg 合成未产出有效 MP4。', 'COMPOSE_FAILED');
      }
      const probe = await probeMedia(ffmpegInfo.ffmpegPath, ffmpegInfo.ffprobePath || '', res.mp4Path);
      state.counters.composeCalls += 1;
      state.counters.realFfmpegCompose = true;
      state.compose = {
        calls: state.counters.composeCalls,
        mp4Path: res.mp4Path,
        vttPath: res.vttPath || '',
        srtPath: res.srtPath || '',
        callSheetPath: res.callSheetPath || '',
        durationSec: Number(res.totalDurationSec) || 0,
        width: Number(res.width) || 1920,
        height: Number(res.height) || 1080,
        audioMode: res.audioMode || 'narration',
        framesVariant: variant,
        fastLane: res.fastLane === true,
        subtitleMode: res.subtitleMode || '',
        voiceReused: true,
        voiceBatchRunsAtCompose: state.counters.ttsBatchRuns,
        ttsShotSynthCallsAtCompose: state.counters.ttsShotSynthCalls,
        llmApiCallsAtCompose: state.counters.llmApiCalls,
        probe,
        elapsedMs,
      };
      const n6 = getNode(state, 'n6_compose');
      if (n6) {
        n6.status = 'completed';
        n6.revision = (n6.revision || 0) + 1;
        n6.note = `FFmpeg 真实合成 ${state.compose.width}x${state.compose.height} / ${state.compose.durationSec}s（H.264 + AAC，配音复用）`;
      }
      state.stage = 'composed';
      saveState(state);
      return { ok: true, state: clone(state) };
    } catch (err) {
      return fail(`1080P 合成失败：${err.message || err}`, 'COMPOSE_FAILED');
    }
  }

  async function extractZip(zipPath, destDir) {
    const zip = await JSZip.loadAsync(fsImpl.readFileSync(zipPath));
    fsImpl.mkdirSync(destDir, { recursive: true });
    const names = Object.keys(zip.files);
    for (const name of names) {
      const entry = zip.files[name];
      if (entry.dir) continue;
      const dest = pathImpl.join(destDir, name);
      fsImpl.mkdirSync(pathImpl.dirname(dest), { recursive: true });
      fsImpl.writeFileSync(dest, await entry.async('nodebuffer'));
    }
    return names.filter((n) => !zip.files[n].dir);
  }

  async function exportPack({ runId, locale = 'zh-CN', projectTitle = '' } = {}) {
    const state = loadState(runId);
    if (!state) return fail('未找到该离线沙盒记录，请重新开始。', 'NOT_FOUND');
    if (!state.compose?.mp4Path || !fsImpl.existsSync(state.compose.mp4Path)) {
      return fail('请先完成 1080P 成片合成，再导出离线验收包。', 'NOT_COMPOSED');
    }
    if (!(state.reviewLog || []).length) {
      return fail('审校账本为空：请先完成打回重写与终审签字。', 'NO_REVIEW_LOG');
    }
    try {
      const sop = buildSandboxSop(SANDBOX_NOTICE);
      const variant = state.frames.revision === 'v2' ? 'v2' : 'v1';
      const framePaths = copyFrames(state, variant);
      const artifacts = [
        { path: state.compose.mp4Path, name: 'video-1080p.mp4', kind: 'video' },
        ...framePaths.map((file, i) => ({ path: file, name: `shot-${String(i + 1).padStart(2, '0')}.png`, kind: 'image' })),
      ];
      const lastImpact = state.impactHistory[state.impactHistory.length - 1] || null;
      const costRows = [
        {
          item: '离线沙盒样板制作（事实卡/脚本/分镜画面为内置样板数据）',
          sopVersion: `v${SANDBOX_SOP_VERSION}`,
          modelSlot: '离线样板（无模型 API 调用）',
          estimatedCost: '0.00',
          actualCost: '0.00',
          note: `0 次模型 API 调用；本机配音 ${state.counters.ttsShotSynthCalls} 段（${state.counters.ttsBatchRuns} 次批量）；FFmpeg 真实合成 ${state.counters.composeCalls} 次`,
        },
        {
          item: '打回重写与并行分支复用（computeRejectImpact 影响集）',
          sopVersion: `v${SANDBOX_SOP_VERSION}`,
          modelSlot: 'reject-impact（本机计算）',
          estimatedCost: '0.00',
          actualCost: '0.00',
          note: lastImpact
            ? `打回 ${state.impactHistory.length} 次；最近一次：${lastImpact.impact.summary}；并行配音分支复用 ${state.counters.voiceReuseCount} 次，未重复合成`
            : '本次未发生打回',
        },
        {
          item: '接入自有模型 Key / 本地 Ollama 后的真实项目生产',
          sopVersion: `v${SANDBOX_SOP_VERSION}`,
          modelSlot: '按实际模型计费',
          estimatedCost: '',
          actualCost: '',
          note: '本离线样板未产生外部费用；真实项目成本以模型账单与用量记录为准，造物不编造金额',
        },
      ];
      const sopJson = JSON.stringify(sop, null, 2) + '\n';
      const manifest = {
        sha256: sha256Text(sopJson),
        modelSlots: ['离线样板（无 API 调用）', '本机 Windows 语音', '本机 FFmpeg'],
        estimatedCost: 0,
      };
      const outDir = pathImpl.join(state.runDir, 'deliveries');
      const res = await deliveryPackage.exportDeliveryPackage({
        projectTitle: projectTitle || '团队标准生产线 · 品牌 6 镜宣发合规成片（离线演示样板数据）',
        sop,
        sopVersion: SANDBOX_SOP_VERSION,
        manifest,
        reviewLog: state.reviewLog,
        artifacts,
        costRows,
        outDir,
        createdAt: now().toISOString(),
        demoMode: true,
        sampleNotice: SANDBOX_NOTICE,
        ffmpegMissing: false,
        locale,
      });
      if (!res?.ok) return fail(res?.error || '导出离线验收包失败', 'EXPORT_FAILED');
      const stamp = Date.now().toString(36);
      const unpackDir = pathImpl.join(outDir, `offline-pack-${stamp}`);
      await extractZip(res.zipPath, unpackDir);
      const checksum = verifyChecksums(unpackDir);
      const reportPath = pathImpl.join(outDir, `acceptance-report-${stamp}.html`);
      if (res.reportHtml) fsImpl.writeFileSync(reportPath, res.reportHtml, 'utf8');
      state.delivery = {
        zipPath: res.zipPath,
        zipName: res.zipName,
        zipSha256: res.zipSha256,
        bytes: res.bytes,
        files: res.files,
        zippedFileCount: res.files.length,
        checksum: { ok: checksum.ok, checked: checksum.checked.length, errors: checksum.errors },
        reportPath,
        unpackDir,
        reviewSummary: summarizeReviewLog(state.reviewLog),
        exportedAt: now().toISOString(),
      };
      state.stage = 'exported';
      saveState(state);
      return { ok: true, state: clone(state), delivery: clone(state.delivery) };
    } catch (err) {
      return fail(`导出离线验收包失败：${err.message || err}`, 'EXPORT_FAILED');
    }
  }

  return {
    start,
    get,
    prepare,
    reject,
    approve,
    compose,
    exportPack,
  };
}

module.exports = { createSandboxService };
