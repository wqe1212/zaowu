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
const {
  getOnboardingScene,
  normalizeSceneInputs,
  resolveOnboardingShots,
  renderSceneLine,
  isDynamicScene,
} = require('../../shared/onboarding-scenes.cjs');
const { verifyChecksums } = require('./delivery-package.cjs');
const complianceGuard = require('../../shared/compliance-guard.cjs');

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
  const sceneFramesDir = deps.sceneFramesDir || pathImpl.resolve(__dirname, '../assets/scenes');
  const ttsEngine = deps.ttsEngine || require('./tts-engine.cjs');
  const ffmpegComposer = deps.ffmpegComposer || require('./ffmpeg-composer.cjs');
  const deliveryPackage = deps.deliveryPackage || require('./delivery-package.cjs');
  // 启动段瘦身（工单 47）：JSZip 延后到首次导入离线验收包时再加载（单次约 95ms），不阻塞冷启。
  let lazyJSZip = deps.JSZip || null;
  const getJSZip = () => {
    if (!lazyJSZip) lazyJSZip = require('jszip');
    return lazyJSZip;
  };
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

  function cleanTextSafe(value, maxLen = 120) {
    return String(value === null || value === undefined ? '' : value).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, maxLen);
  }

  function fail(error, code = 'SANDBOX_ERROR') {
    return { ok: false, error, code };
  }

  /** 解析合规词表：complianceDictPath（JSON 文件）优先，其次 complianceDict（对象/JSON 字符串）；失败返回 { ok:false }。 */
  function resolveComplianceDict({ complianceDict = null, complianceDictPath = '' } = {}) {
    try {
      const dict = complianceDictPath
        ? complianceGuard.loadComplianceDict(complianceDictPath)
        : complianceGuard.normalizeCustomDict(complianceDict);
      return { ok: true, dict };
    } catch (e) {
      return fail(String(e.message || e), e.code || 'COMPLIANCE_DICT_INVALID');
    }
  }

  /** 生成当前 state 对应的合规预检（只读）；strict 阻断时返回带 compliance 的失败对象，不写任何文件。 */
  function precheckCompliance({ sceneId, inputs, complianceMode = 'warn', complianceDict = null, complianceDictPath = '' } = {}) {
    const dictRes = resolveComplianceDict({ complianceDict, complianceDictPath });
    if (!dictRes.ok) return { ok: false, result: dictRes };
    let report;
    try {
      report = complianceGuard.checkCompliance({ sceneId, inputs, mode: complianceMode, dict: dictRes.dict });
    } catch (e) {
      return { ok: false, result: fail(String(e.message || e), e.code || 'COMPLIANCE_ERROR') };
    }
    if (!report.allowed) {
      return { ok: false, result: { ...fail(`合规预检未通过（strict）：${report.summaryText}`, 'COMPLIANCE_BLOCKED'), compliance: report, suggestions: report.suggestions } };
    }
    return { ok: true, report };
  }

  function stateComplianceInputs(state) {
    if (state && state.customInputs && typeof state.customInputs === 'object') return state.customInputs;
    const lines = (state && Array.isArray(state.shots) ? state.shots : []).map((s) => (s && (s.subtitle || s.narration)) || '');
    return { lines };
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

  /** 预览场景（文章 / 3D）专属示意版式帧：复制进 runDir 供合成与导出。 */
  function copyPreviewFrames(state, sceneId) {
    const targetDir = pathImpl.join(state.runDir, 'frames', `preview-${sceneId}`);
    const out = [];
    fsImpl.mkdirSync(targetDir, { recursive: true });
    for (let i = 1; i <= 6; i += 1) {
      const name = `${sceneId}-shot-${String(i).padStart(2, '0')}.jpg`;
      const src = pathImpl.join(sceneFramesDir, name);
      if (!fsImpl.existsSync(src)) return null;
      const dest = pathImpl.join(targetDir, name);
      if (!fsImpl.existsSync(dest)) fsImpl.copyFileSync(src, dest);
      out.push({ shotNo: i, path: dest });
    }
    return out;
  }

  /** 统一解析当前 state 应使用的 6 张分镜帧：动态版式帧 > 预览专属示意帧 > 内置 v1/v2 帧。 */
  function resolveStateFramePaths(state, count = 6) {
    const dFrames = Array.isArray(state.frames?.dynamicFrames) ? state.frames.dynamicFrames : null;
    if (dFrames && dFrames.length === count && dFrames.every((f) => f && f.path && fsImpl.existsSync(f.path))) {
      return { mode: 'dynamic', paths: [...dFrames].sort((a, b) => a.shotNo - b.shotNo).map((f) => f.path) };
    }
    const sFrames = Array.isArray(state.frames?.staticSceneFrames) ? state.frames.staticSceneFrames : null;
    if (sFrames && sFrames.length === count && sFrames.every((f) => f && f.path && fsImpl.existsSync(f.path))) {
      return { mode: 'preview-static', paths: [...sFrames].sort((a, b) => a.shotNo - b.shotNo).map((f) => f.path) };
    }
    const variant = state.frames?.revision === 'v2' ? 'v2' : 'v1';
    return { mode: 'builtin', variant, paths: copyFrames(state, variant) };
  }

  /** 短剧双角色差异化声线：角色 A 保持本机清亮女声；角色 B 用本机 FFmpeg 降调成低沉第二声线（时长不变）。 */
  async function transformDramaVoice(shot, audioPath, ffmpegInfo, res) {
    if (!shot || shot.sceneId !== 'drama' || !shot.speakerId) return null;
    if (deps.applyVoiceCharacter) {
      const injected = await deps.applyVoiceCharacter({ shot, audioPath, ffmpegInfo, res, execFileAsync });
      if (injected) return injected;
    }
    const isRoleB = shot.speakerId === 'b';
    const baseEngine = res.engineUsed || 'local';
    const suffix = isRoleB ? 'role-b-low' : 'role-a-clear';
    const baseVoice = res.voiceId || baseEngine;
    const voiceId = `${baseVoice}:${suffix}`;
    let durationSec = Number(res.durationSec) || 0;
    if (isRoleB && baseEngine === 'windows-sapi-zh' && ffmpegInfo?.ffmpegPath && audioPath && /\.wav$/i.test(audioPath) && fsImpl.existsSync(audioPath)) {
      const tmp = audioPath.replace(/\.wav$/i, '.role-b.wav');
      try {
        await execFileAsync(ffmpegInfo.ffmpegPath, [
          '-y', '-loglevel', 'error', '-i', audioPath,
          '-af', 'aresample=44100,asetrate=44100*0.84,atempo=1.190476,aresample=44100',
          '-ac', '1', '-c:a', 'pcm_s16le', tmp,
        ], { timeout: 60000 });
        if (fsImpl.existsSync(tmp) && fsImpl.statSync(tmp).size > 512) {
          fsImpl.renameSync(tmp, audioPath);
          if (typeof ttsEngine.probeAudioDurationAsync === 'function' && ffmpegInfo.ffprobePath) {
            const d = await ttsEngine.probeAudioDurationAsync(ffmpegInfo.ffprobePath, audioPath);
            if (Number(d) > 0.1) durationSec = Number(d);
          }
        }
      } catch {
        try { if (fsImpl.existsSync(tmp)) fsImpl.unlinkSync(tmp); } catch { /* ignore */ }
      }
    }
    return { engineUsed: baseEngine, voiceId, durationSec };
  }

  async function synthesizeVoices(state, shots, ffmpegInfo, outDir) {
    const voiceDir = outDir || pathImpl.join(state.runDir, 'voice');
    fsImpl.mkdirSync(voiceDir, { recursive: true });
    // 6 镜口播互不依赖：优先一次 SAPI 批量（一个 PowerShell 进程内逐段合成，输出 WAV 与逐段逐字节一致），
    // 再限并发 trim/probe；批量不可用或失败时回退为逐段并行 synthesizeShotAudio（原路径）。
    let tracks = null;
    if (!deps.ttsEngine && typeof ttsEngine.synthesizeShotsLocalBatch === 'function') {
      try {
        const batch = await ttsEngine.synthesizeShotsLocalBatch({
          shots,
          outDirRoot: voiceDir,
          ffmpegPath: ffmpegInfo.ffmpegPath || '',
          ffprobePath: ffmpegInfo.ffprobePath || '',
        });
        if (Array.isArray(batch) && batch.length === shots.length && batch.every((r) => r && r.ok && r.audioPath && fsImpl.existsSync(r.audioPath))) {
          tracks = await Promise.all(batch.map(async (res, i) => {
            const shot = shots[i];
            const meta = (await transformDramaVoice(shot, res.audioPath, ffmpegInfo, res)) || null;
            const track = {
              shotNo: shot.shotNo,
              audioPath: res.audioPath,
              durationSec: Number(meta?.durationSec ?? res.durationSec) || 0,
              text: res.text || shot.narration,
              engineUsed: meta?.engineUsed || res.engineUsed || 'local',
              voiceId: meta?.voiceId || res.voiceId || '',
            };
            if (shot.sceneId === 'drama' && shot.speakerId) {
              track.speakerId = shot.speakerId;
              track.speakerName = shot.speakerName || '';
              track.voiceProfile = shot.voiceProfile || '';
              track.voiceLabel = shot.voiceLabel || '';
            }
            return track;
          }));
        }
      } catch { tracks = null; }
    }
    if (!tracks) {
      tracks = await Promise.all(shots.map(async (shot, i) => {
        const res = await ttsEngine.synthesizeShotAudio({
          shot,
          index: i,
          outDir: pathImpl.join(voiceDir, `shot-${String(i + 1).padStart(2, '0')}`),
          providerConfig: {},
          ffmpegPath: ffmpegInfo.ffmpegPath || '',
          localOnly: true,
        });
        if (!res || !res.ok) throw new Error(`第 ${i + 1} 镜本机配音失败`);
        const meta = (await transformDramaVoice(shot, res.audioPath, ffmpegInfo, res)) || null;
        const track = {
          shotNo: shot.shotNo,
          audioPath: res.audioPath,
          durationSec: Number(meta?.durationSec ?? res.durationSec) || 0,
          text: res.text || shot.narration,
          engineUsed: meta?.engineUsed || res.engineUsed || 'local',
          voiceId: meta?.voiceId || res.voiceId || '',
        };
        if (shot.sceneId === 'drama' && shot.speakerId) {
          track.speakerId = shot.speakerId;
          track.speakerName = shot.speakerName || '';
          track.voiceProfile = shot.voiceProfile || '';
          track.voiceLabel = shot.voiceLabel || '';
        }
        return track;
      }));
    }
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

  /** 调用动态渲染器生成/更新 6 镜（或指定镜）1080P 动态版式帧；缺渲染器或文件缺失一律显式失败。 */
  async function renderSceneDynamicFrames(scene, inputs, outDir, onlyShotNos = null, opts = {}) {
    const renderer = deps.frameRenderer || require('./scene-frame-renderer.cjs');
    const res = await renderer.renderSceneFrames({ sceneId: scene.id, inputs, outDir, onlyShotNos, ...(opts || {}) });
    if (!res || !res.ok || !Array.isArray(res.frames) || !res.frames.length) {
      const err = new Error('动态分镜帧渲染未返回有效结果');
      err.code = 'FRAME_RENDER_FAILED';
      throw err;
    }
    for (const f of res.frames) {
      if (!f || !f.path || !fsImpl.existsSync(f.path)) {
        const err = new Error(`动态分镜帧文件未生成：${f && f.shotNo ? `第 ${f.shotNo} 镜` : '未知镜头'}`);
        err.code = 'FRAME_RENDER_FAILED';
        throw err;
      }
    }
    return res;
  }

  function toDynamicFrameRecord(f, extra = {}) {
    return {
      shotNo: f.shotNo,
      path: f.path,
      sha256: f.sha256 || '',
      bytes: Number(f.bytes) || (fsImpl.existsSync(f.path) ? fsImpl.statSync(f.path).size : 0),
      htmlSha256: f.htmlSha256 || '',
      maxFgBottom: Number.isFinite(Number(f.maxFgBottom)) ? Number(f.maxFgBottom) : null,
      ...extra,
    };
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
      sceneId: 'ecommerce',
      customInputs: null,
      projectTitle: '',
      shotRedos: [],
      shotAssetHistory: [],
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
      set('n3_review_script', { status: 'completed', revision: 1, note: '离线预演：脚本词库筛查已完成（仅为词库筛查，未命中不代表合规；不写入人工签字账本）' });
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

  /**
   * 合成当前 state 的分镜 / 配音为 1080P 成片（内部复用：旧 compose、新 quickCompose、单镜局部重做）。
   * 调用前 state.shots / state.voice.tracks 必须已是当前版本。
   */
  async function composeCurrent(state, ffmpegInfo) {
    try {
      const shots = Array.isArray(state.shots) && state.shots.length
        ? state.shots
        : (state.scriptRevision > 1 ? SANDBOX_SHOTS_V2 : SANDBOX_SHOTS);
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
          text: shot.narration || track.text || '',
          engineUsed: track.engineUsed || 'local',
          voiceId: track.voiceId || '',
        };
      });
      const variant = state.frames?.revision === 'v2' ? 'v2' : 'v1';
      const frameInfo = resolveStateFramePaths(state, shots.length);
      const framePaths = frameInfo.paths;
      const visualFrames = framePaths.map((file, i) => ({ path: file, shotNo: i + 1, mediaKind: 'image' }));
      const outDir = pathImpl.join(state.runDir, 'compose');
      const t0 = Date.now();
      const res = await ffmpegComposer.composeFilm({
        ffmpegPath: ffmpegInfo.ffmpegPath,
        ffprobePath: ffmpegInfo.ffprobePath || '',
        projectTitle: state.projectTitle || '栖木晨露修护精华 · 6 镜宣发合规成片（离线演示样板）',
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
      const tProbe = Date.now();
      const probe = await probeMedia(ffmpegInfo.ffmpegPath, ffmpegInfo.ffprobePath || '', res.mp4Path);
      const probeMs = Date.now() - tProbe;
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
        framesMode: frameInfo.mode,
        posterPath: framePaths[0] || '',
        motionMode: res.motionMode || '',
        fastLane: res.fastLane === true,
        subtitleMode: res.subtitleMode || '',
        voiceReused: true,
        voiceBatchRunsAtCompose: state.counters.ttsBatchRuns,
        ttsShotSynthCallsAtCompose: state.counters.ttsShotSynthCalls,
        llmApiCallsAtCompose: state.counters.llmApiCalls,
        probe,
        elapsedMs,
        probeMs,
        ffmpegPerf: res.perf || null,
        composedAt: now().toISOString(),
      };
      const n6 = getNode(state, 'n6_compose');
      if (n6) {
        n6.status = 'completed';
        n6.revision = (n6.revision || 0) + 1;
        n6.note = `FFmpeg 真实合成 ${state.compose.width}x${state.compose.height} / ${state.compose.durationSec}s（H.264 + AAC，配音复用）`;
      }
      state.stage = 'composed';
      saveState(state);
      return { ok: true };
    } catch (err) {
      return fail(`1080P 合成失败：${err.message || err}`, 'COMPOSE_FAILED');
    }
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
    const res = await composeCurrent(state, ffmpegInfo);
    if (!res.ok) return res;
    return { ok: true, state: clone(state) };
  }

  function pushReviewRecord(state, record) {
    const appended = appendReviewRecord(state.reviewLog, record);
    if (!appended.ok) return { ok: false, errors: appended.errors };
    state.reviewLog = appended.records;
    writeReviewLog(state);
    return { ok: true, record };
  }

  /**
   * 一屏场景主画布「立即合成 1080P 预览成片」一体化入口：
   * 新建或复用沙盒 run → 把自定义品牌名/标题/口播写入 shots → 本机真实配音 → 自动预检留痕
   * → FFmpeg 快车道真实合成 1080P H.264/AAC（逐镜烧录字幕）。
   */
  async function quickCompose({ sceneId = 'ecommerce', inputs = {}, runId = '', projectTitle = '', complianceMode = 'warn', complianceDict = null, complianceDictPath = '' } = {}) {
    const ffmpegInfo = getFfmpegInfo();
    if (!ffmpegInfo?.ok || !ffmpegInfo.ffmpegPath) {
      return fail('本机还没有可用的 FFmpeg：点顶部提示可应用内一键安装，只需一次。', 'FFMPEG_MISSING');
    }
    if (!framesExist()) return fail('内置分镜视觉帧缺失，无法合成。', 'FRAMES_MISSING');
    const scene = getOnboardingScene(sceneId);
    // 合成前合规预检：strict 命中 block 级违禁词直接阻断，发生在任何 state / 帧 / 配音写入之前（不写污染成片）
    const pre = precheckCompliance({ sceneId: scene.id, inputs, complianceMode, complianceDict, complianceDictPath });
    if (!pre.ok) return pre.result;
    const complianceReport = pre.report;
    const t0 = Date.now();
    try {
      let state = runId ? loadState(runId) : null;
      if (!state) {
        const started = await start({});
        if (!started.ok) return started;
        state = loadState(started.state.runId);
      }
      const cleanInputs = normalizeSceneInputs(scene.id, inputs);
      state.sceneId = scene.id;
      state.customInputs = cleanInputs;
      state.compliance = complianceReport;
      state.projectTitle = String(projectTitle || '').trim()
        || `${cleanInputs.brand} · ${scene.title}（离线演示样片）`;
      state.scriptRevision = Math.max(1, Number(state.scriptRevision) || 1);
      state.shots = resolveOnboardingShots(scene.id, cleanInputs);
      const variant = scene.frameVariant === 'v1' ? 'v1' : 'v2';
      const dynamic = isDynamicScene(scene.id);
      let frameRes = null;
      const perfT0 = Date.now();
      let perfVoiceMs = 0;
      let perfFrameWallMs = 0;
      const tVoice = Date.now();
      const voicePromise = synthesizeVoices(state, state.shots, ffmpegInfo).then((v) => { perfVoiceMs = Date.now() - tVoice; return v; });
      if (dynamic) {
        // 动态版式帧渲染（Electron 离屏）与本机配音并行，尽量压进 45 秒门禁。
        const outDir = pathImpl.join(state.runDir, 'frames', 'dynamic');
        const tFrame = Date.now();
        const [frameSettle, voiceSettle] = await Promise.allSettled([
          renderSceneDynamicFrames(scene, cleanInputs, outDir),
          voicePromise,
        ]);
        perfFrameWallMs = Date.now() - tFrame;
        if (voiceSettle.status === 'rejected') throw voiceSettle.reason;
        if (frameSettle.status === 'rejected') {
          return fail(`动态分镜帧渲染失败：${frameSettle.reason?.message || frameSettle.reason}`, 'FRAME_RENDER_FAILED');
        }
        frameRes = frameSettle.value;
        const byShot = [...frameRes.frames].sort((a, b) => a.shotNo - b.shotNo);
        state.frames = {
          revision: variant,
          count: 6,
          dynamic: true,
          sceneId: scene.id,
          // basePath/baseSha256 记录未回灌素材前的原始动态帧，供 ab-undo 回退核验与原始帧资产留存
          dynamicFrames: byShot.map((f) => toDynamicFrameRecord(f, { basePath: f.path, baseSha256: f.sha256 || '' })),
          frameRenderMs: Number(frameRes.elapsedMs) || 0,
          frameTemplate: 'shared/scene-frame-templates.cjs',
          renderedAt: now().toISOString(),
        };
      } else {
        await voicePromise;
        const previewFrames = copyPreviewFrames(state, scene.id);
        if (previewFrames) {
          state.frames = {
            revision: variant,
            count: 6,
            preview: true,
            previewSceneId: scene.id,
            staticSceneFrames: previewFrames,
            framesNote: '预览专属示意版式，不随改词重绘（非 AI 实时生成）',
          };
        } else {
          state.frames = { revision: variant, count: 6 };
          copyFrames(state, variant);
        }
      }

      const sceneLabel = `${cleanInputs.brand} · ${cleanInputs.title}`;
      const set = (id, patch) => { const node = getNode(state, id); if (node) Object.assign(node, patch); };
      const visualNote = dynamic
        ? `${scene.title} 动态版式帧 6 镜（品牌「${cleanInputs.brand}」/ 标题「${cleanInputs.title}」${cleanInputs.spec ? ` / 规格「${cleanInputs.spec}」` : ''}${scene.id === 'drama' ? ` / 角色「${cleanInputs.roles.a}」「${cleanInputs.roles.b}」，双声线` : ''} 实时画入；非 AI 绘图）`
        : `专属示意版式帧 6 镜（预览 · 不随改词重绘；非 AI 实时生成）`;
      set('n1_brief', { status: 'completed', revision: 1, note: `已写入自定义词：${sceneLabel}` });
      set('n2_script', { status: 'completed', revision: 1, note: `${scene.title} · 6 镜脚本（自定义词真实进入本机配音与字幕）` });
      const complianceNote = complianceReport.status === 'pass'
        ? '离线预检：禁用词与卖点口径检查通过（合规预检 0 命中）'
        : (complianceReport.status === 'skipped'
          ? '离线预检：合规检查已跳过（模式 off）'
          : `离线预检：合规提示 ${complianceReport.totalHits} 条（阻断级 ${complianceReport.blockCount} / 提示级 ${complianceReport.warnCount}），详见 compliance-report.json，需法务/甲方复核`);
      set('n3_review_script', { status: 'completed', revision: 1, note: complianceNote });
      set('n4_visual', { status: 'completed', revision: 1, note: visualNote });
      set('n5_voice', { status: 'completed', revision: 1, note: `本机配音 ${state.voice.tracks.length} 段已就绪（${state.voice.engineUsed}，0 外部调用）` });
      set('n6_compose', { status: 'pending', revision: 0, note: '等待 FFmpeg 快车道合成 1080P 成片' });
      set('n7_review_final', { status: 'completed', revision: 1, note: '自动预检签字通过，写入 review-log.json' });

      const frameHonesty = dynamic
        ? '画面为按当前输入实时绘制的内置动态版式帧（非 AI 绘图），与配音字幕一致。'
        : '画面为预览专属示意版式帧（不随改词重绘，非 AI 实时生成）。';
      const precheck = createReviewRecord({
        sopId: 'product-launch-ad-loop',
        sopVersion: SANDBOX_SOP_VERSION,
        runId: state.runId,
        nodeId: 'n7_review_final',
        nodeTitle: '主画布自动预检与合成放行',
        decision: 'approve',
        note: `一屏主画布预检通过：自定义品牌「${cleanInputs.brand}」、标题「${cleanInputs.title}」已写入本机配音与烧录字幕，进入 1080P 快车道合成。${frameHonesty}`,
        targetNodeId: '',
        targetNodeTitle: '',
        attempt: (state.reviewLog || []).filter((r) => r.nodeId === 'n7_review_final' && r.decision === 'approve').length + 1,
        maxRetries: 2,
        applied: true,
        output: {
          sceneId: scene.id,
          scriptRevision: state.scriptRevision,
          framesRevision: variant,
          frameMode: dynamic ? 'dynamic' : 'preview',
          dynamicFrames: dynamic ? 6 : 0,
          brand: cleanInputs.brand,
          title: cleanInputs.title,
          spec: cleanInputs.spec || '',
          lines: state.shots.map((s) => s.narration),
        },
        reviewer: '一屏预检助手',
        reviewerRole: '发布前预检',
        createdAt: now().toISOString(),
        extra: {
          dataSource: 'offline_sample',
          offlineSample: true,
          autoPrecheck: true,
          sceneId: scene.id,
          brandName: cleanInputs.brand,
          titleName: cleanInputs.title,
          specName: cleanInputs.spec || '',
          frameMode: dynamic ? 'dynamic' : 'preview',
          llmApiCallsAtSign: state.counters.llmApiCalls,
          complianceStatus: complianceReport.status,
          complianceHits: complianceReport.totalHits,
          complianceRuleVersion: complianceReport.ruleVersion,
        },
      });
      const logged = pushReviewRecord(state, precheck);
      if (!logged.ok) return fail(`审校账本校验失败：${logged.errors.join('；')}`, 'REVIEW_INVALID');
      state.signature = {
        reviewer: precheck.reviewer,
        reviewerRole: precheck.reviewerRole,
        signedAt: precheck.createdAt,
        note: precheck.note,
      };
      state.stage = 'approved';
      saveState(state);

      const composed = await composeCurrent(state, ffmpegInfo);
      if (!composed.ok) return composed;
      const perfEntry = { at: now().toISOString(), kind: 'quickCompose', sceneId: scene.id, voiceMs: perfVoiceMs, frameWallMs: perfFrameWallMs, frameReportedMs: frameRes ? Number(frameRes.elapsedMs) || 0 : 0, composeMs: state.compose.elapsedMs, probeMs: state.compose.probeMs || 0, ffmpeg: state.compose.ffmpegPerf || null, totalMs: Date.now() - t0, prepareMs: state.prepareElapsedMs || 0 };
      state.perfHistory = [...(state.perfHistory || []), perfEntry];
      saveState(state);
      return { ok: true, state: clone(state), compose: clone(state.compose), compliance: complianceReport, elapsedMs: Date.now() - t0, perf: perfEntry };
    } catch (err) {
      return fail(`一屏合成失败：${err.message || err}`, 'QUICK_COMPOSE_FAILED');
    }
  }

  /**
   * 单镜局部打回重做：只重新合成指定镜头的本机 WAV，其余 5 镜复用已有文件并重新合成 1080P 成片。
   * 审校账本记录一条局部驳回 + 一条自动复检通过。
   */
  async function redoShot({ runId, shotNo, line = '', speakerId = '', reason = '', voucher = null, complianceMode = 'warn', complianceDict = null, complianceDictPath = '' } = {}) {
    const state = loadState(runId);
    if (!state) return fail('未找到该离线沙盒记录，请先合成一条成片。', 'NOT_FOUND');
    if (!state.compose?.mp4Path || !fsImpl.existsSync(state.compose.mp4Path)) {
      return fail('请先合成一条 1080P 成片，再做单镜局部重做。', 'NOT_COMPOSED');
    }
    const ffmpegInfo = getFfmpegInfo();
    if (!ffmpegInfo?.ok || !ffmpegInfo.ffmpegPath) {
      return fail('本机还没有可用的 FFmpeg，无法重新合成。', 'FFMPEG_MISSING');
    }
    const idx = Number(shotNo) - 1;
    const shots = Array.isArray(state.shots) ? state.shots : [];
    if (!Number.isInteger(idx) || idx < 0 || idx >= shots.length) {
      return fail('镜头编号无效（仅支持 1–6 镜）。', 'BAD_SHOT');
    }
    const t0 = Date.now();
    try {
      const scene = getOnboardingScene(state.sceneId || 'ecommerce');
      const sceneId = scene.id;
      const dynamic = isDynamicScene(sceneId);
      const custom = { ...(state.customInputs || {}) };
      custom.brand = cleanTextSafe(custom.brand) || scene.brandDefault;
      custom.title = cleanTextSafe(custom.title) || scene.titleDefault;
      if (scene.specDefault) custom.spec = cleanTextSafe(custom.spec) || scene.specDefault;
      const currentLines = shots.map((s) => s.subtitle || s.narration || '');
      custom.lines = currentLines.slice();
      if (cleanTextSafe(line)) custom.lines[idx] = line;
      if (scene.id === 'drama') {
        const sp = Array.isArray(custom.speakers) && custom.speakers.length === 6 ? [...custom.speakers] : [...(scene.speakers || ['a', 'b', 'a', 'b', 'a', 'b'])];
        if (speakerId === 'a' || speakerId === 'b') sp[idx] = speakerId;
        custom.speakers = sp;
        custom.roles = custom.roles && typeof custom.roles === 'object'
          ? { ...custom.roles }
          : { a: scene.roles[0].nameDefault, b: scene.roles[1].nameDefault };
      }
      const allShots = resolveOnboardingShots(sceneId, { ...custom, lines: custom.lines });
      const newShot = allShots[idx];
      const newLine = newShot.subtitle || newShot.narration || cleanTextSafe(line);
      // 单镜重做前合规预检：strict 命中 block 级违禁词直接阻断（不写配音、不渲染帧、不改 state 与账本）
      const compliancePre = precheckCompliance({
        sceneId, inputs: { ...custom, lines: allShots.map((s) => s.subtitle) },
        complianceMode, complianceDict, complianceDictPath,
      });
      if (!compliancePre.ok) return compliancePre.result;
      const complianceReport = compliancePre.report;
      const outDir = pathImpl.join(state.runDir, 'voice', `shot-${String(idx + 1).padStart(2, '0')}`);
      const res = await ttsEngine.synthesizeShotAudio({
        shot: newShot,
        index: idx,
        outDir,
        providerConfig: {},
        ffmpegPath: ffmpegInfo.ffmpegPath || '',
        ffprobePath: ffmpegInfo.ffprobePath || '',
        localOnly: true,
      });
      if (!res || !res.ok) return fail(`第 ${idx + 1} 镜本机配音重做失败`, 'REDO_FAILED');
      const meta = (await transformDramaVoice(newShot, res.audioPath, ffmpegInfo, res)) || null;

      // 动态场景：只重渲染这一镜的 1080P 动态版式帧，其余 5 镜画面文件原样复用。
      let frameUpdate = null;
      let frameRenderMs = 0;
      if (dynamic) {
        const frameOutDir = pathImpl.join(state.runDir, 'frames', 'dynamic');
        const renderInputs = { ...custom, lines: allShots.map((s) => s.subtitle) };
        try {
          const fr = await renderSceneDynamicFrames(scene, renderInputs, frameOutDir, [idx + 1]);
          frameUpdate = fr.frames[0];
          frameRenderMs = Number(fr.elapsedMs) || 0;
        } catch (err) {
          return fail(`第 ${idx + 1} 镜动态分镜帧重渲染失败：${err.message || err}`, 'FRAME_RENDER_FAILED');
        }
      }

      const prevTracks = state.voice.tracks || [];
      const reusedShotNos = prevTracks.map((_, i) => i + 1).filter((n) => n !== idx + 1);
      state.shots = shots.map((s, i) => (i === idx ? newShot : s));
      state.customInputs = normalizeSceneInputs(sceneId, { ...custom, lines: allShots.map((s) => s.subtitle) });
      state.voice.tracks = prevTracks.map((t, i) => {
        if (i !== idx) return t;
        const nextTrack = {
          ...t,
          shotNo: newShot.shotNo,
          audioPath: res.audioPath || t.audioPath,
          durationSec: Number(meta?.durationSec ?? res.durationSec) || 0,
          text: res.text || newShot.narration || newLine,
          engineUsed: meta?.engineUsed || res.engineUsed || t.engineUsed || 'local',
          voiceId: meta?.voiceId || res.voiceId || t.voiceId || '',
          redoCount: (Number(t.redoCount) || 0) + 1,
        };
        if (sceneId === 'drama' && newShot.speakerId) {
          nextTrack.speakerId = newShot.speakerId;
          nextTrack.speakerName = newShot.speakerName || '';
          nextTrack.voiceProfile = newShot.voiceProfile || '';
          nextTrack.voiceLabel = newShot.voiceLabel || '';
        }
        return nextTrack;
      });
      if (frameUpdate) {
        const prevFrames = Array.isArray(state.frames?.dynamicFrames) ? state.frames.dynamicFrames : [];
        const nextFrames = prevFrames.map((f) => {
          if (f.shotNo !== idx + 1) return f;
          // 单镜重做会以最新台词重渲染纯模板帧：清掉旧的抽卡素材标注，并保留原始基线路径
          const { assetVersion: _av, assetSha256: _as, assetLabel: _al, assetAction: _aa, assetAppliedAt: _at, ...rest } = f;
          return { ...rest, ...toDynamicFrameRecord(frameUpdate), basePath: f.basePath || f.path, baseSha256: f.baseSha256 || f.sha256 };
        });
        state.frames = {
          ...state.frames,
          dynamic: true,
          sceneId,
          dynamicFrames: nextFrames,
          lastRedoFrameMs: frameRenderMs,
          renderedAt: now().toISOString(),
        };
      }
      state.counters.ttsShotSynthCalls += 1;
      state.counters.ttsBatchRuns += 1;

      const redoCount = (state.shotRedos || []).filter((r) => r.shotNo === idx + 1).length;
      const cleanReason = String(reason || '').trim().slice(0, 240);
      const reasonNote = cleanReason ? `驳回理由：${cleanReason}；` : '';
      const speakerNote = sceneId === 'drama' && newShot.speakerId ? `，由「${newShot.speakerName}」（${newShot.voiceLabel}）配音` : '';
      const frameNote = frameUpdate ? `；仅重渲染第 ${idx + 1} 镜动态版式帧，其余 5 镜画面复用` : '';
      const redoEntry = {
        shotNo: idx + 1,
        line: newLine,
        speakerId: newShot.speakerId || '',
        speakerName: newShot.speakerName || '',
        voiceId: state.voice.tracks[idx]?.voiceId || '',
        at: now().toISOString(),
        reusedShots: 5,
        reusedShotNos,
        ttsCallsDelta: 1,
        frameRendered: Boolean(frameUpdate),
        framePath: frameUpdate?.path || '',
        frameSha256: frameUpdate?.sha256 || '',
        frameRenderMs,
        elapsedMs: null,
        voucher: voucher && voucher.rejectReviewId ? { ...voucher, shotNo: idx + 1 } : null,
      };
      state.shotRedos = [...(state.shotRedos || []), redoEntry];

      const outputBase = {
        shotNo: idx + 1,
        line: newLine,
        sceneId,
        reusedShotNos,
        speakerId: newShot.speakerId || '',
        speakerName: newShot.speakerName || '',
        voiceId: redoEntry.voiceId,
        frameRendered: Boolean(frameUpdate),
      };
      const rejectRecord = createReviewRecord({
        sopId: 'product-launch-ad-loop',
        sopVersion: SANDBOX_SOP_VERSION,
        runId: state.runId,
        nodeId: 'n4_visual',
        nodeTitle: '单镜局部打回',
        decision: 'reject',
        note: `${reasonNote}第 ${idx + 1} 镜台词重写为「${newLine}」${speakerNote}；仅重做该镜本机配音${frameNote}，其余 5 镜复用已有 WAV。`,
        targetNodeId: `shot_${idx + 1}`,
        targetNodeTitle: `第 ${idx + 1} 镜`,
        attempt: redoCount + 1,
        maxRetries: 2,
        applied: true,
        output: outputBase,
        reviewer: '一屏导演台',
        reviewerRole: '单镜重做',
        createdAt: now().toISOString(),
        extra: {
          dataSource: 'offline_sample',
          offlineSample: true,
          localShotRedo: true,
          reusedShotNos,
          ttsCallsDelta: 1,
          speakerId: newShot.speakerId || '',
          frameRendered: Boolean(frameUpdate),
          rejectReason: cleanReason,
          voucher: voucher && voucher.rejectReviewId ? { ...voucher, shotNo: idx + 1 } : null,
        },
      });
      const loggedReject = pushReviewRecord(state, rejectRecord);
      if (!loggedReject.ok) return fail(`审校账本校验失败：${loggedReject.errors.join('；')}`, 'REVIEW_INVALID');
      const approveRecord = createReviewRecord({
        sopId: 'product-launch-ad-loop',
        sopVersion: SANDBOX_SOP_VERSION,
        runId: state.runId,
        nodeId: 'n7_review_final',
        nodeTitle: '单镜重做自动复检',
        decision: 'approve',
        note: `第 ${idx + 1} 镜局部重做自动复检通过：该镜已重新配音${frameNote}并烧录新字幕，其余 5 镜复用已有本机 WAV。`,
        targetNodeId: '',
        targetNodeTitle: '',
        attempt: (state.reviewLog || []).filter((r) => r.nodeId === 'n7_review_final' && r.decision === 'approve').length + 1,
        maxRetries: 2,
        applied: true,
        output: outputBase,
        reviewer: '一屏预检助手',
        reviewerRole: '发布前预检',
        createdAt: now().toISOString(),
        extra: {
          dataSource: 'offline_sample',
          offlineSample: true,
          autoPrecheck: true,
          localShotRedo: true,
          reusedShotNos,
          ttsCallsDelta: 1,
          speakerId: newShot.speakerId || '',
          frameRendered: Boolean(frameUpdate),
          voucher: voucher && voucher.rejectReviewId ? { ...voucher, shotNo: idx + 1 } : null,
        },
      });
      const loggedApprove = pushReviewRecord(state, approveRecord);
      if (!loggedApprove.ok) return fail(`审校账本校验失败：${loggedApprove.errors.join('；')}`, 'REVIEW_INVALID');
      state.signature = {
        reviewer: approveRecord.reviewer,
        reviewerRole: approveRecord.reviewerRole,
        signedAt: approveRecord.createdAt,
        note: approveRecord.note,
      };
      setNodeRedoNote(state, idx, newLine);
      state.compliance = complianceReport;
      state.stage = 'approved';
      saveState(state);

      const composed = await composeCurrent(state, ffmpegInfo);
      if (!composed.ok) return composed;
      const elapsedMs = Date.now() - t0;
      const last = state.shotRedos[state.shotRedos.length - 1];
      last.elapsedMs = elapsedMs;
      last.composedAt = now().toISOString();
      saveState(state);
      return {
        ok: true,
        state: clone(state),
        compliance: complianceReport,
        redo: {
          shotNo: idx + 1,
          line: newLine,
          speakerId: newShot.speakerId || '',
          speakerName: newShot.speakerName || '',
          voiceId: redoEntry.voiceId,
          frameRendered: Boolean(frameUpdate),
          frameSha256: frameUpdate?.sha256 || '',
          elapsedMs,
          reusedShots: 5,
          reusedShotNos,
          ttsCallsDelta: 1,
        },
      };
    } catch (err) {
      return fail(`单镜局部重做失败：${err.message || err}`, 'REDO_FAILED');
    }
  }

  function setNodeRedoNote(state, idx, newLine) {
    const n4 = getNode(state, 'n4_visual');
    if (n4) {
      n4.status = 'completed';
      n4.revision = (n4.revision || 1) + 1;
      n4.note = `第 ${idx + 1} 镜局部重做：「${newLine}」（其余 5 镜复用已有 WAV）`;
    }
    const n5 = getNode(state, 'n5_voice');
    if (n5) {
      n5.status = 'completed';
      n5.revision = (n5.revision || 1) + 1;
      n5.note = `第 ${idx + 1} 镜重新本机配音 1 段；其余 5 镜复用已有 WAV（不重复合成）`;
    }
    const n7 = getNode(state, 'n7_review_final');
    if (n7) {
      n7.status = 'completed';
      n7.revision = (n7.revision || 1) + 1;
      n7.note = `第 ${idx + 1} 镜局部重做自动复检通过`;
    }
  }

  /**
   * 单镜素材回灌 / 回退：把 A/B 抽卡或 ComfyUI 选中的单镜图像素材注入该镜动态帧，只重渲染该镜并重新合成 1080P 成片。
   * - 其余 5 镜动态帧文件与 6 镜本机 WAV 原样复用（0 次 TTS 调用）；
   * - 渲染器自动做前景非空校验（最多 3 次重试）与字幕净空校验，失败不写 state；
   * - 审校账本写入一条带驳回理由的 reject + 一条自动复检 approve，历史记录到 shotAssetHistory。
   */
  async function applyShotAsset({ runId, shotNo, assetPath = '', assetSha256 = '', version = '', label = '', reason = '', action = 'ab-apply', complianceMode = 'warn', complianceDict = null, complianceDictPath = '' } = {}) {
    const state = loadState(runId);
    if (!state) return fail('未找到该离线沙盒记录，请先合成一条成片。', 'NOT_FOUND');
    if (!state.compose?.mp4Path || !fsImpl.existsSync(state.compose.mp4Path)) {
      return fail('请先合成一条 1080P 成片，再做单镜素材回灌。', 'NOT_COMPOSED');
    }
    const ffmpegInfo = getFfmpegInfo();
    if (!ffmpegInfo?.ok || !ffmpegInfo.ffmpegPath) {
      return fail('本机还没有可用的 FFmpeg，无法重新合成。', 'FFMPEG_MISSING');
    }
    const idx = Number(shotNo) - 1;
    const shots = Array.isArray(state.shots) ? state.shots : [];
    if (!Number.isInteger(idx) || idx < 0 || idx >= shots.length) return fail('镜头编号无效（仅支持 1–6 镜）。', 'BAD_SHOT');
    const scene = getOnboardingScene(state.sceneId || 'ecommerce');
    if (!isDynamicScene(scene.id) || !Array.isArray(state.frames?.dynamicFrames) || state.frames.dynamicFrames.length !== 6) {
      return fail('当前场景没有动态版式帧（仅电商/知识/短剧/企业培训动态场景支持单镜素材回灌）。', 'NOT_DYNAMIC_SCENE');
    }
    const cleanReason = String(reason || '').trim().slice(0, 240);
    if (!cleanReason) return fail('素材回灌/回退必须提供具体理由（写入审校账本）。', 'REASON_REQUIRED');
    const cleanAction = action === 'ab-undo' ? 'ab-undo' : 'ab-apply';
    const actionText = cleanAction === 'ab-undo' ? '回退' : '回灌';
    const cleanVersion = String(version || '').trim().slice(0, 32);
    if (!/^[A-Za-z0-9._-]{1,32}$/.test(cleanVersion)) return fail('素材版本标识非法（仅允许字母数字 . _ -）。', 'BAD_VERSION');
    // 回灌/回退前按当前文案再跑一次合规预检：strict 命中 block 级违禁词直接拒绝，不改 state / 帧 / 成片
    const compliancePre = precheckCompliance({
      sceneId: scene.id, inputs: stateComplianceInputs(state),
      complianceMode, complianceDict, complianceDictPath,
    });
    if (!compliancePre.ok) return compliancePre.result;
    const complianceReport = compliancePre.report;
    const resolvedAsset = assetPath ? pathImpl.resolve(String(assetPath)) : '';
    if (!resolvedAsset || !fsImpl.existsSync(resolvedAsset) || !fsImpl.statSync(resolvedAsset).isFile()) {
      return fail(`素材文件不存在：${assetPath || '(空)'}`, 'ASSET_NOT_FOUND');
    }
    const assetBuf = fsImpl.readFileSync(resolvedAsset);
    const actualSha = crypto.createHash('sha256').update(assetBuf).digest('hex');
    const expectSha = String(assetSha256 || '').trim().toLowerCase();
    if (expectSha && expectSha !== actualSha) {
      return fail(`素材 SHA-256 不一致（期望 ${expectSha.slice(0, 12)}…，实际 ${actualSha.slice(0, 12)}…），拒绝回灌。`, 'ASSET_SHA_MISMATCH');
    }
    const isPng = assetBuf.length >= 24 && assetBuf[0] === 0x89 && assetBuf[1] === 0x50 && assetBuf[2] === 0x4E && assetBuf[3] === 0x47;
    const isJpeg = assetBuf.length >= 4 && assetBuf[0] === 0xFF && assetBuf[1] === 0xD8;
    if (!isPng && !isJpeg) return fail('素材不是合法的 PNG/JPG 图片。', 'ASSET_INVALID');
    const dataUrl = `data:${isPng ? 'image/png' : 'image/jpeg'};base64,${assetBuf.toString('base64')}`;
    const t0 = Date.now();
    try {
      const custom = { ...(state.customInputs || {}) };
      custom.brand = cleanTextSafe(custom.brand) || scene.brandDefault;
      custom.title = cleanTextSafe(custom.title) || scene.titleDefault;
      if (scene.specDefault) custom.spec = cleanTextSafe(custom.spec) || scene.specDefault;
      custom.lines = shots.map((s) => s.subtitle || s.narration || '');
      if (scene.id === 'drama') {
        custom.speakers = Array.isArray(custom.speakers) && custom.speakers.length === 6 ? [...custom.speakers] : [...(scene.speakers || ['a', 'b', 'a', 'b', 'a', 'b'])];
        custom.roles = custom.roles && typeof custom.roles === 'object' ? { ...custom.roles } : { a: scene.roles[0].nameDefault, b: scene.roles[1].nameDefault };
      }
      const renderInputs = { ...custom, lines: shots.map((s) => s.subtitle) };
      const frameOutDir = pathImpl.join(state.runDir, 'frames', 'dynamic');
      const suffix = `-asset-${cleanVersion}`;
      let fr;
      try {
        fr = await renderSceneDynamicFrames(scene, renderInputs, frameOutDir, [idx + 1], {
          shotAssets: { [idx + 1]: { dataUrl, version: cleanVersion, sha256: actualSha, label: cleanTextSafe(label, 48) || `ComfyUI · ${cleanVersion}` } },
          fileSuffix: suffix,
        });
      } catch (err) {
        const code = err && err.code === 'FRAME_FOREGROUND_EMPTY' ? 'FRAME_FOREGROUND_EMPTY' : (err && err.code === 'FRAME_SAFE_ZONE_VIOLATION' ? 'FRAME_SAFE_ZONE_VIOLATION' : 'FRAME_RENDER_FAILED');
        return fail(`第 ${idx + 1} 镜素材帧渲染/校验失败：${err.message || err}`, code);
      }
      const frameUpdate = fr && Array.isArray(fr.frames) ? fr.frames[0] : null;
      if (!frameUpdate || !frameUpdate.path || !fsImpl.existsSync(frameUpdate.path)) {
        return fail(`第 ${idx + 1} 镜素材帧文件未生成。`, 'FRAME_RENDER_FAILED');
      }
      const prevFrames = Array.isArray(state.frames?.dynamicFrames) ? state.frames.dynamicFrames : [];
      const prevFrame = prevFrames.find((f) => f && f.shotNo === idx + 1);
      if (!prevFrame) return fail(`未找到第 ${idx + 1} 镜动态帧记录。`, 'FRAME_NOT_FOUND');
      const basePath = prevFrame.basePath && fsImpl.existsSync(prevFrame.basePath) ? prevFrame.basePath : prevFrame.path;
      const baseSha = prevFrame.basePath && fsImpl.existsSync(prevFrame.basePath) ? (prevFrame.baseSha256 || '') : (prevFrame.sha256 || '');
      const reusedShotNos = shots.map((_, i) => i + 1).filter((n) => n !== idx + 1);
      const nextFrames = prevFrames.map((f) => (f.shotNo === idx + 1
        ? {
          ...f,
          ...toDynamicFrameRecord(frameUpdate),
          basePath,
          baseSha256: baseSha,
          assetVersion: cleanVersion,
          assetSha256: actualSha,
          assetLabel: cleanTextSafe(label, 48) || `ComfyUI · ${cleanVersion}`,
          assetAction: cleanAction,
          assetAppliedAt: now().toISOString(),
        }
        : f));
      state.frames = {
        ...state.frames,
        dynamic: true,
        sceneId: scene.id,
        dynamicFrames: nextFrames,
        lastAssetFrameMs: Number(fr.elapsedMs) || 0,
        renderedAt: now().toISOString(),
      };
      const redoCount = (state.shotAssetHistory || []).filter((h) => h.shotNo === idx + 1).length;
      const fg = frameUpdate.foreground || null;
      const fgNote = fg && typeof fg.lumaStd === 'number' ? `（前景非空：lumaStd=${fg.lumaStd}、颜色桶=${fg.colorBuckets}、尝试 ${frameUpdate.foregroundAttempts || 1} 次）` : '';
      const historyEntry = {
        at: now().toISOString(),
        action: cleanAction,
        shotNo: idx + 1,
        version: cleanVersion,
        assetSha256: actualSha,
        assetPath: resolvedAsset,
        reason: cleanReason,
        framePath: frameUpdate.path,
        frameSha256: frameUpdate.sha256 || '',
        frameForeground: fg,
        frameAttempts: frameUpdate.foregroundAttempts || 1,
        previousFramePath: prevFrame.path,
        previousFrameSha256: prevFrame.sha256 || '',
        baseFramePath: basePath,
        baseFrameSha256: baseSha,
        // 保存回灌前的完整帧记录，供桌面端「撤销恢复上一版」精确回退
        previousFrameRecord: clone(prevFrame),
        undone: false,
        reusedShots: 5,
        reusedShotNos,
        ttsCallsDelta: 0,
        elapsedMs: null,
        composedAt: '',
        videoSha256: '',
      };
      const outputBase = {
        shotNo: idx + 1,
        sceneId: scene.id,
        assetVersion: cleanVersion,
        assetSha256: actualSha,
        framePath: frameUpdate.path,
        frameSha256: frameUpdate.sha256 || '',
        reusedShotNos,
        ttsCallsDelta: 0,
        composeAction: cleanAction,
      };
      const rejectRecord = createReviewRecord({
        sopId: 'product-launch-ad-loop',
        sopVersion: SANDBOX_SOP_VERSION,
        runId: state.runId,
        nodeId: 'n4_visual',
        nodeTitle: cleanAction === 'ab-undo' ? '单镜素材回退' : '单镜素材回灌',
        decision: 'reject',
        note: `驳回理由：${cleanReason}；第 ${idx + 1} 镜画面${actionText}为抽卡版本 ${cleanVersion}（素材 SHA-256 ${actualSha.slice(0, 12)}…）；仅重渲染该镜动态帧并重新合成 1080P 成片，其余 5 镜动态帧与本机 WAV 全部复用（0 次 TTS 调用）。`,
        targetNodeId: `shot_${idx + 1}`,
        targetNodeTitle: `第 ${idx + 1} 镜`,
        attempt: redoCount + 1,
        maxRetries: 2,
        applied: true,
        output: outputBase,
        reviewer: '一屏导演台',
        reviewerRole: cleanAction === 'ab-undo' ? '单镜素材回退' : '单镜素材回灌',
        createdAt: now().toISOString(),
        extra: {
          dataSource: 'offline_sample',
          offlineSample: true,
          localShotAsset: true,
          composeAction: cleanAction,
          assetVersion: cleanVersion,
          assetSha256: actualSha,
          rejectReason: cleanReason,
          reusedShotNos,
          ttsCallsDelta: 0,
          frameRendered: true,
          foregroundOk: Boolean(fg && fg.ok === true),
        },
      });
      const loggedReject = pushReviewRecord(state, rejectRecord);
      if (!loggedReject.ok) return fail(`审校账本校验失败：${loggedReject.errors.join('；')}`, 'REVIEW_INVALID');
      const approveRecord = createReviewRecord({
        sopId: 'product-launch-ad-loop',
        sopVersion: SANDBOX_SOP_VERSION,
        runId: state.runId,
        nodeId: 'n7_review_final',
        nodeTitle: '单镜素材回灌自动复检',
        decision: 'approve',
        note: `第 ${idx + 1} 镜素材${actionText}自动复检通过：新动态帧已通过前景非空与字幕净空校验${fgNote}，成片重新合成完成；其余 5 镜动态帧与本机 WAV 复用未改动。`,
        targetNodeId: '',
        targetNodeTitle: '',
        attempt: (state.reviewLog || []).filter((r) => r.nodeId === 'n7_review_final' && r.decision === 'approve').length + 1,
        maxRetries: 2,
        applied: true,
        output: outputBase,
        reviewer: '一屏预检助手',
        reviewerRole: '发布前预检',
        createdAt: now().toISOString(),
        extra: {
          dataSource: 'offline_sample',
          offlineSample: true,
          autoPrecheck: true,
          localShotAsset: true,
          composeAction: cleanAction,
          assetVersion: cleanVersion,
          assetSha256: actualSha,
          reusedShotNos,
          ttsCallsDelta: 0,
          frameRendered: true,
          foregroundOk: Boolean(fg && fg.ok === true),
        },
      });
      const loggedApprove = pushReviewRecord(state, approveRecord);
      if (!loggedApprove.ok) return fail(`审校账本校验失败：${loggedApprove.errors.join('；')}`, 'REVIEW_INVALID');
      state.signature = { reviewer: approveRecord.reviewer, reviewerRole: approveRecord.reviewerRole, signedAt: approveRecord.createdAt, note: approveRecord.note };
      const n4 = getNode(state, 'n4_visual');
      if (n4) { n4.status = 'completed'; n4.revision = (n4.revision || 1) + 1; n4.note = `第 ${idx + 1} 镜画面${actionText}为抽卡版本 ${cleanVersion}（其余 5 镜动态帧与本机 WAV 复用）`; }
      const n7 = getNode(state, 'n7_review_final');
      if (n7) { n7.status = 'completed'; n7.revision = (n7.revision || 1) + 1; n7.note = `第 ${idx + 1} 镜素材${actionText}自动复检通过`; }
      state.stage = 'approved';
      state.compliance = complianceReport;
      state.shotAssetHistory = [...(state.shotAssetHistory || []), historyEntry];
      saveState(state);

      const composed = await composeCurrent(state, ffmpegInfo);
      if (!composed.ok) return composed;
      const elapsedMs = Date.now() - t0;
      const last = state.shotAssetHistory[state.shotAssetHistory.length - 1];
      last.elapsedMs = elapsedMs;
      last.composedAt = now().toISOString();
      last.videoSha256 = state.compose?.mp4Path && fsImpl.existsSync(state.compose.mp4Path)
        ? crypto.createHash('sha256').update(fsImpl.readFileSync(state.compose.mp4Path)).digest('hex')
        : '';
      saveState(state);
      return {
        ok: true,
        state: clone(state),
        compliance: complianceReport,
        apply: {
          action: cleanAction,
          shotNo: idx + 1,
          version: cleanVersion,
          assetSha256: actualSha,
          assetPath: resolvedAsset,
          reason: cleanReason,
          framePath: frameUpdate.path,
          frameSha256: frameUpdate.sha256 || '',
          frameForeground: fg,
          frameAttempts: frameUpdate.foregroundAttempts || 1,
          reusedShots: 5,
          reusedShotNos,
          ttsCallsDelta: 0,
          elapsedMs,
          reviewCount: state.reviewLog.length,
        },
      };
    } catch (err) {
      return fail(`单镜素材${actionText}失败：${err.message || err}`, 'ASSET_RECOMPOSE_FAILED');
    }
  }

  /**
   * 桌面端「撤销单镜素材回灌，恢复上一版」：
   * 按 shotAssetHistory 中该镜最近一条未撤销的回灌记录，精确恢复其 previousFrameRecord（可能是原始版式帧或上一个素材帧），
   * 其余 5 镜动态帧与 6 镜 WAV 复用（0 次 TTS），写审校 reject + approve 并重新合成 1080P 成片。
   */
  async function undoShotAsset({ runId, shotNo, reason = '', complianceMode = 'warn', complianceDict = null, complianceDictPath = '' } = {}) {
    const state = loadState(runId);
    if (!state) return fail('未找到该离线沙盒记录，请先合成一条成片。', 'NOT_FOUND');
    if (!state.compose?.mp4Path || !fsImpl.existsSync(state.compose.mp4Path)) {
      return fail('请先合成一条 1080P 成片，再撤销单镜素材回灌。', 'NOT_COMPOSED');
    }
    const ffmpegInfo = getFfmpegInfo();
    if (!ffmpegInfo?.ok || !ffmpegInfo.ffmpegPath) return fail('本机还没有可用的 FFmpeg，无法重新合成。', 'FFMPEG_MISSING');
    const idx = Number(shotNo) - 1;
    const shots = Array.isArray(state.shots) ? state.shots : [];
    if (!Number.isInteger(idx) || idx < 0 || idx >= shots.length) return fail('镜头编号无效（仅支持 1–6 镜）。', 'BAD_SHOT');
    const scene = getOnboardingScene(state.sceneId || 'ecommerce');
    if (!isDynamicScene(scene.id) || !Array.isArray(state.frames?.dynamicFrames) || state.frames.dynamicFrames.length !== 6) {
      return fail('当前场景没有动态版式帧（仅电商/知识/短剧/企业培训动态场景支持单镜素材回退）。', 'NOT_DYNAMIC_SCENE');
    }
    const cleanReason = String(reason || '').trim().slice(0, 240);
    if (!cleanReason) return fail('撤销单镜素材回灌必须提供具体理由（写入审校账本）。', 'REASON_REQUIRED');
    const compliancePre = precheckCompliance({
      sceneId: scene.id, inputs: stateComplianceInputs(state),
      complianceMode, complianceDict, complianceDictPath,
    });
    if (!compliancePre.ok) return compliancePre.result;
    const complianceReport = compliancePre.report;
    const history = Array.isArray(state.shotAssetHistory) ? state.shotAssetHistory : [];
    const last = [...history].reverse().find((h) => h && h.shotNo === idx + 1 && h.undone !== true && h.previousFrameRecord && h.previousFrameRecord.path);
    if (!last) return fail('没有可撤销的单镜素材回灌记录。', 'NOTHING_TO_UNDO');
    const t0 = Date.now();
    try {
      const prevFrames = state.frames.dynamicFrames;
      const prevFrame = prevFrames.find((f) => f && f.shotNo === idx + 1);
      if (!prevFrame) return fail(`未找到第 ${idx + 1} 镜动态帧记录。`, 'FRAME_NOT_FOUND');
      const restored = clone(last.previousFrameRecord);
      if (!fsImpl.existsSync(restored.path)) return fail(`上一版帧文件不存在，无法恢复：${restored.path}`, 'FRAME_NOT_FOUND');
      const actualSha = crypto.createHash('sha256').update(fsImpl.readFileSync(restored.path)).digest('hex');
      if (restored.sha256 && actualSha !== restored.sha256) {
        return fail(`上一版帧文件哈希与记录不一致，拒绝恢复：${pathImpl.basename(restored.path)}`, 'ASSET_RESTORE_MISMATCH');
      }
      const nextFrames = prevFrames.map((f) => (f.shotNo === idx + 1 ? restored : f));
      const reusedShotNos = shots.map((_, i) => i + 1).filter((n) => n !== idx + 1);
      const redoCount = history.filter((h) => h.shotNo === idx + 1).length;
      const restoredVersion = restored.assetVersion || '';
      const versionText = restoredVersion ? `恢复到素材版本 ${restoredVersion}` : '恢复为原始版式帧';
      const undoneVersion = last.version || '';
      const outputBase = {
        shotNo: idx + 1, sceneId: scene.id, assetVersion: restoredVersion, assetSha256: restored.assetSha256 || '',
        framePath: restored.path, frameSha256: restored.sha256 || '', reusedShotNos, ttsCallsDelta: 0,
        composeAction: 'undo-asset', undoneVersion,
      };
      const rejectRecord = createReviewRecord({
        sopId: 'product-launch-ad-loop',
        sopVersion: SANDBOX_SOP_VERSION,
        runId: state.runId,
        nodeId: 'n4_visual',
        nodeTitle: '单镜素材回退',
        decision: 'reject',
        note: `驳回理由：${cleanReason}；第 ${idx + 1} 镜撤销素材版本 ${undoneVersion || '(本地素材)'}，${versionText}（帧 SHA-256 ${String(restored.sha256 || '').slice(0, 12)}…）；仅重新合成 1080P 成片，其余 5 镜动态帧与本机 WAV 全部复用（0 次 TTS 调用）。`,
        targetNodeId: `shot_${idx + 1}`,
        targetNodeTitle: `第 ${idx + 1} 镜`,
        attempt: redoCount + 1,
        maxRetries: 2,
        applied: true,
        output: outputBase,
        reviewer: '一屏导演台',
        reviewerRole: '单镜素材回退',
        createdAt: now().toISOString(),
        extra: {
          dataSource: 'offline_sample', offlineSample: true, localShotAsset: true, composeAction: 'undo-asset',
          undoneVersion, assetVersion: restoredVersion, assetSha256: restored.assetSha256 || '', rejectReason: cleanReason,
          reusedShotNos, ttsCallsDelta: 0, frameRendered: false,
        },
      });
      const loggedReject = pushReviewRecord(state, rejectRecord);
      if (!loggedReject.ok) return fail(`审校账本校验失败：${loggedReject.errors.join('；')}`, 'REVIEW_INVALID');
      const approveRecord = createReviewRecord({
        sopId: 'product-launch-ad-loop',
        sopVersion: SANDBOX_SOP_VERSION,
        runId: state.runId,
        nodeId: 'n7_review_final',
        nodeTitle: '单镜素材回退自动复检',
        decision: 'approve',
        note: `第 ${idx + 1} 镜素材回退自动复检通过：已${versionText}（帧 SHA-256 ${String(restored.sha256 || '').slice(0, 12)}…），其余 5 镜动态帧与本机 WAV 复用未改动，成片重新合成完成。`,
        targetNodeId: '',
        targetNodeTitle: '',
        attempt: (state.reviewLog || []).filter((r) => r.nodeId === 'n7_review_final' && r.decision === 'approve').length + 1,
        maxRetries: 2,
        applied: true,
        output: outputBase,
        reviewer: '一屏预检助手',
        reviewerRole: '发布前预检',
        createdAt: now().toISOString(),
        extra: {
          dataSource: 'offline_sample', offlineSample: true, autoPrecheck: true, localShotAsset: true, composeAction: 'undo-asset',
          undoneVersion, assetVersion: restoredVersion, assetSha256: restored.assetSha256 || '', reusedShotNos, ttsCallsDelta: 0, frameRendered: false,
        },
      });
      const loggedApprove = pushReviewRecord(state, approveRecord);
      if (!loggedApprove.ok) return fail(`审校账本校验失败：${loggedApprove.errors.join('；')}`, 'REVIEW_INVALID');
      state.frames = { ...state.frames, dynamic: true, sceneId: scene.id, dynamicFrames: nextFrames, renderedAt: now().toISOString() };
      state.signature = { reviewer: approveRecord.reviewer, reviewerRole: approveRecord.reviewerRole, signedAt: approveRecord.createdAt, note: approveRecord.note };
      const n4 = getNode(state, 'n4_visual');
      if (n4) { n4.status = 'completed'; n4.revision = (n4.revision || 1) + 1; n4.note = `第 ${idx + 1} 镜素材回退：${versionText}（其余 5 镜动态帧与本机 WAV 复用）`; }
      const n7 = getNode(state, 'n7_review_final');
      if (n7) { n7.status = 'completed'; n7.revision = (n7.revision || 1) + 1; n7.note = `第 ${idx + 1} 镜素材回退自动复检通过`; }
      const undoEntry = {
        at: now().toISOString(), action: 'undo-asset', shotNo: idx + 1,
        version: restoredVersion || 'base', undoneVersion, assetSha256: last.assetSha256 || '', reason: cleanReason,
        framePath: restored.path, frameSha256: restored.sha256 || '',
        previousFramePath: prevFrame.path, previousFrameSha256: prevFrame.sha256 || '',
        baseFramePath: restored.basePath || '', baseFrameSha256: restored.baseSha256 || '',
        reusedShots: 5, reusedShotNos, ttsCallsDelta: 0, elapsedMs: null, composedAt: '', videoSha256: '',
      };
      last.undone = true; last.undoneAt = undoEntry.at;
      state.shotAssetHistory = [...history, undoEntry];
      state.compliance = complianceReport;
      state.stage = 'approved';
      saveState(state);
      const composed = await composeCurrent(state, ffmpegInfo);
      if (!composed.ok) return composed;
      const elapsedMs = Date.now() - t0;
      const lastEntry = state.shotAssetHistory[state.shotAssetHistory.length - 1];
      lastEntry.elapsedMs = elapsedMs;
      lastEntry.composedAt = now().toISOString();
      lastEntry.videoSha256 = state.compose?.mp4Path && fsImpl.existsSync(state.compose.mp4Path)
        ? crypto.createHash('sha256').update(fsImpl.readFileSync(state.compose.mp4Path)).digest('hex')
        : '';
      saveState(state);
      return {
        ok: true, state: clone(state), compliance: complianceReport,
        undo: {
          shotNo: idx + 1, undoneVersion, restoredVersion: restoredVersion || 'base', restoredAssetSha256: restored.assetSha256 || '',
          framePath: restored.path, frameSha256: restored.sha256 || '', previousFramePath: prevFrame.path, previousFrameSha256: prevFrame.sha256 || '',
          reusedShots: 5, reusedShotNos, ttsCallsDelta: 0, elapsedMs, reviewCount: state.reviewLog.length,
        },
      };
    } catch (err) {
      return fail(`撤销单镜素材回灌失败：${err.message || err}`, 'ASSET_UNDO_FAILED');
    }
  }

  /**
   * 列出桌面端可回灌的单镜素材：扫描已有 A/B 账本（ZAOWU_AB_DIR / 输出目录 / 本 run 及其上级）与该 run 的回灌历史。
   * 只读，供桌面工作台「接入已有 A/B 版本」选择。
   */
  function listShotAssets({ runId = '', shotNo = 0 } = {}) {
    const assets = [];
    const seen = new Set();
    const dirsScanned = [];
    const wantedShot = Number(shotNo) > 0 ? Number(shotNo) : 0;
    const addAsset = (a) => {
      const key = `${a.shotNo}|${a.version}|${a.sha256}|${a.file}`;
      if (seen.has(key)) return;
      seen.add(key);
      assets.push(a);
    };
    const inspectLedger = (ledgerPath) => {
      let ledger = null;
      try { ledger = JSON.parse(fsImpl.readFileSync(ledgerPath, 'utf8')); } catch { return; }
      if (!ledger || !ledger.shots || typeof ledger.shots !== 'object') return;
      const dir = pathImpl.dirname(ledgerPath);
      for (const [k, s] of Object.entries(ledger.shots)) {
        const n = Number(k);
        if (!Number.isInteger(n) || (wantedShot && n !== wantedShot)) continue;
        for (const v of (s && Array.isArray(s.versions) ? s.versions : [])) {
          if (!v || !v.version) continue;
          const candidates = [];
          if (v.file) {
            candidates.push(fsImpl.existsSync(v.file) ? pathImpl.resolve(v.file) : pathImpl.resolve(dir, String(v.file)));
          }
          candidates.push(pathImpl.join(dir, 'ab', `shot-${String(n).padStart(2, '0')}-${v.version}.png`));
          const file = candidates.find((p) => p && fsImpl.existsSync(p));
          if (!file) continue;
          let actualSha = '';
          try { actualSha = crypto.createHash('sha256').update(fsImpl.readFileSync(file)).digest('hex'); } catch { continue; }
          if (v.sha256 && actualSha !== v.sha256) continue; // 账本与素材漂移的不列出，避免错误素材
          addAsset({
            source: 'ab-ledger', shotNo: n, version: String(v.version), sha256: actualSha, file,
            selected: s.selected === v.version, label: `A/B · ${v.version}`, ledgerPath,
          });
        }
      }
    };
    const scanRoot = (root, depth = 0) => {
      if (!root || depth > 1) return;
      const abs = pathImpl.resolve(String(root));
      if (!fsImpl.existsSync(abs)) return;
      if (dirsScanned.includes(abs)) return;
      dirsScanned.push(abs);
      for (const cand of [pathImpl.join(abs, 'ab-ledger.json'), pathImpl.join(abs, 'ab', 'ab-ledger.json')]) {
        if (fsImpl.existsSync(cand)) inspectLedger(cand);
      }
      let ents = [];
      try { ents = fsImpl.readdirSync(abs, { withFileTypes: true }); } catch { return; }
      for (const ent of ents) {
        if (!ent.isDirectory()) continue;
        if (['node_modules', 'offline-sandbox', 'sandbox-runs', 'jobs', 'deliveries', 'voices', 'voice', 'ab'].includes(ent.name) || ent.name.startsWith('.')) continue;
        const sub = pathImpl.join(abs, ent.name);
        for (const cand of [pathImpl.join(sub, 'ab-ledger.json'), pathImpl.join(sub, 'ab', 'ab-ledger.json')]) {
          if (fsImpl.existsSync(cand)) inspectLedger(cand);
        }
        scanRoot(sub, depth + 1);
      }
    };
    if (process.env.ZAOWU_AB_DIR) scanRoot(process.env.ZAOWU_AB_DIR);
    scanRoot(getOutputBaseDir());
    const state = runId ? loadState(runId) : null;
    if (state) {
      if (state.runDir) {
        scanRoot(state.runDir);
        scanRoot(pathImpl.dirname(state.runDir));
      }
      for (const h of (Array.isArray(state.shotAssetHistory) ? state.shotAssetHistory : [])) {
        if (!h || !h.assetPath || !h.version) continue;
        if (wantedShot && Number(h.shotNo) !== wantedShot) continue;
        if (!fsImpl.existsSync(h.assetPath)) continue;
        let actualSha = '';
        try { actualSha = crypto.createHash('sha256').update(fsImpl.readFileSync(h.assetPath)).digest('hex'); } catch { continue; }
        addAsset({
          source: 'history', shotNo: Number(h.shotNo), version: String(h.version), sha256: actualSha, file: pathImpl.resolve(h.assetPath),
          selected: false, label: `历史素材 · ${h.version}`, ledgerPath: '',
        });
      }
    }
    assets.sort((a, b) => (Number(b.selected) - Number(a.selected)) || a.shotNo - b.shotNo || String(a.version).localeCompare(String(b.version)));
    return { ok: true, assets, dirsScanned };
  }

  /** 只读合规预检（桌面端与 MCP 共用同一引擎）；不写盘。 */
  function checkCompliance({ sceneId = 'ecommerce', inputs = {}, mode = 'warn', dict = null, dictPath = '' } = {}) {
    const dictRes = resolveComplianceDict({ complianceDict: dict, complianceDictPath: dictPath });
    if (!dictRes.ok) return dictRes;
    try {
      const report = complianceGuard.checkCompliance({ sceneId, inputs, mode, dict: dictRes.dict });
      return { ok: true, compliance: report, report };
    } catch (e) {
      return fail(String(e.message || e), e.code || 'COMPLIANCE_ERROR');
    }
  }

  async function extractZip(zipPath, destDir) {
    const zip = await getJSZip().loadAsync(fsImpl.readFileSync(zipPath));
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
      const exportFrameInfo = resolveStateFramePaths(state, 6);
      const framePaths = exportFrameInfo.paths;
      const artifacts = [
        { path: state.compose.mp4Path, name: 'video-1080p.mp4', kind: 'video' },
        ...framePaths.map((file, i) => {
          const ext = /\.jpe?g$/i.test(file) ? '.jpg' : '.png';
          return { path: file, name: `shot-${String(i + 1).padStart(2, '0')}${ext}`, kind: 'image' };
        }),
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
      let complianceReport = state.compliance;
      if (!complianceReport || complianceReport.schema !== complianceGuard.REPORT_SCHEMA) {
        // 旧 run 或未经过 quickCompose 的 state：导出前按当前文案补跑一次 warn 模式预检，保证验收包含合规报告
        complianceReport = complianceGuard.checkCompliance({
          sceneId: state.sceneId || 'ecommerce', inputs: stateComplianceInputs(state), mode: 'warn',
        });
      }
      state.compliance = complianceReport;
      const res = await deliveryPackage.exportDeliveryPackage({
        projectTitle: projectTitle || state.projectTitle || '团队标准生产线 · 品牌 6 镜宣发合规成片（离线演示样板数据）',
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
        complianceReport,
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
        complianceSummary: complianceGuard.summarizeComplianceReport(complianceReport),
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
    quickCompose,
    redoShot,
    applyShotAsset,
    undoShotAsset,
    listShotAssets,
    checkCompliance,
    exportPack,
  };
}

module.exports = { createSandboxService };
