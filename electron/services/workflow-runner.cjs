'use strict';
/**
 * 造物工作流拓扑执行、多轮对话导演引导与 M3 真成片全链路引擎。
 */
const fs = require('fs');
const path = require('path');
const { topoSortNodes, topoSortLevels, sliceSubgraphFrom } = require('../../shared/template-engine.cjs');
const connectorHub = require('./connector-hub.cjs');
const brandMemoryStore = require('./brand-memory-store.cjs');
const {
  computeRejectImpact,
  hasReusableNonPlaceholderOutput,
} = require('../../shared/reject-impact.cjs');
const {
  computeActionCacheKey,
  computeDirtySubgraph,
  createActionCacheStore,
  executeIncrementalDag,
} = require('../../shared/action-cache-dag.cjs');
const cliBridge = require('./cli-subscription-bridge.cjs');
const { normalizeShot, normalizeShotsList } = require('../../shared/shot-normalizer.cjs');
const llmClient = require('./llm-client.cjs');
const localFallback = require('./local-text-fallback.cjs');
const nodeExecutors = require('./node-executors.cjs');
const sopHistory = require('./sop-history.cjs');
const { hashOutput } = require('../../shared/sop-version.cjs');
const { createReviewRecord, appendReviewRecord } = require('../../shared/review-log.cjs');

const {
  PROTOCOL_LABELS,
  parseCustomHeaders,
  getStableSessionId,
  buildChatCandidateUrls,
  extractJsonObject,
  stripReasoningTags,
  stripProtocolMarkers,
  parseDsmlToolCalls,
  sanitizeAgentStreamChunk,
  parseSseResponseText,
  callChatCompletion,
  testLlmConnection,
} = llmClient;

const {
  stripInternalFields,
  parseScriptLinesToShots,
  findArrayInContext,
  resolveFromContext,
  resolveSelectedStyleObject,
  attachStylePreviewsIfNeeded,
  parseDurationSecFromText,
} = localFallback;

const {
  executeDataNode,
  assistDirectorBrief,
  runNodeStep,
  wrapFastStopFetch,
} = nodeExecutors;

function isAbortLikeError(err, signal) {
  if (signal && signal.aborted) return true;
  if (!err) return false;
  return err.name === 'AbortError' || err.code === 'ABORT_ERR';
}

/** 统一分类工作流节点错误，识别 401/403/配额耗尽/断网/NO_VIDEO_MODEL 并决定是否快速止损不重试 */
function classifyWorkflowError(err, node = null, failurePolicy = {}) {
  const rawMessage = String(err?.message || '节点执行异常').trim() || '节点执行异常';
  const rawCode = String(err?.errorCode || err?.code || '').trim();
  const httpStatus = Number(err?.httpStatus || err?.status || 0);
  const hasCjk = /[\u4e00-\u9fa5]/.test(rawMessage);

  if (
    rawCode === 'NO_VIDEO_MODEL'
    || /NO_VIDEO_MODEL|未配置视频模型|缺少视频模型/i.test(rawMessage)
    || (node?.kind === 'video' && /未配置.*模型|缺少.*模型/i.test(rawMessage))
  ) {
    return {
      errorCode: 'NO_VIDEO_MODEL',
      errorCategory: 'no_video_model',
      fatalNoRetry: failurePolicy?.onFailure !== 'skip',
      message: hasCjk
        ? rawMessage
        : '未配置视频模型：请前往「设置 -> 模型中心」配置视频模型，或改用本机动态预演继续出片。',
    };
  }

  if (
    httpStatus === 401
    || httpStatus === 403
    || rawCode === 'AUTH_401'
    || rawCode === 'AUTH_403'
    || /\b401\b|\b403\b|unauthorized|forbidden|invalid_api_key|authentication required|鉴权|密钥无效|权限失败|权限不足/i.test(rawMessage)
  ) {
    const is403 = httpStatus === 403 || rawCode === 'AUTH_403' || /\b403\b|forbidden|权限不足/i.test(rawMessage);
    const code = is403 ? 'AUTH_403' : 'AUTH_401';
    return {
      errorCode: code,
      errorCategory: 'auth',
      fatalNoRetry: true,
      message: hasCjk && /鉴权|权限|密钥/.test(rawMessage)
        ? rawMessage
        : `模型接口鉴权或权限失败（${code}）：${rawMessage}。请前往「设置 -> 模型中心」检查密钥或切换备用模型。`,
    };
  }

  if (
    Boolean(err?.isRateLimited || err?.isHardAbort)
    || httpStatus === 402
    || httpStatus === 429
    || rawCode === 'QUOTA_EXCEEDED'
    || rawCode === 'INSUFFICIENT_BALANCE'
    || rawCode === 'FREE_LIMIT'
    || /free-limit|usage[\s_-]*limit|limit reached|quota[\s_-]*exceeded|insufficient[\s_-]*quota|insufficient[\s_-]*balance|payment\s*required|billing.*(?:limit|disabled|exceeded)|配额耗尽|额度用尽|额度已用尽|额度不足|余额不足|欠费|\b402\b|\b429\b|rate.?limit/i.test(rawMessage)
  ) {
    return {
      errorCode: 'QUOTA_EXCEEDED',
      errorCategory: 'quota',
      fatalNoRetry: true,
      message: hasCjk && /配额|额度|余额|欠费|限流/.test(rawMessage)
        ? rawMessage
        : `模型免费额度或配额已用尽（QUOTA_EXCEEDED）：${rawMessage}。请切换备用模型或使用本机保底引擎继续。`,
    };
  }

  if (
    rawCode === 'NETWORK_ERROR'
    || rawCode === 'ENOTFOUND'
    || rawCode === 'ECONNREFUSED'
    || rawCode === 'ECONNRESET'
    || rawCode === 'ETIMEDOUT'
    || rawCode === 'ERR_INTERNET_DISCONNECTED'
    || err?.name === 'TimeoutError'
    || /fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ERR_INTERNET_DISCONNECTED|socket hang up|network|断网|网络连接|无网络|无法连接/i.test(rawMessage)
  ) {
    const isHardOffline = Boolean(
      rawCode === 'ENOTFOUND'
      || rawCode === 'ECONNREFUSED'
      || rawCode === 'ERR_INTERNET_DISCONNECTED'
      || /ENOTFOUND|ECONNREFUSED|ERR_INTERNET_DISCONNECTED|断网|无网络|无法连接|fetch failed/i.test(rawMessage)
    );
    return {
      errorCode: 'NETWORK_ERROR',
      errorCategory: 'network',
      fatalNoRetry: isHardOffline,
      message: hasCjk && /网络|断网|超时|连接/.test(rawMessage)
        ? rawMessage
        : `网络连接中断或无法访问远端模型（NETWORK_ERROR）：${rawMessage}。请检查网络后原地重试，或改用本机保底继续。`,
    };
  }

  if (rawCode === 'FFMPEG_MISSING' || /FFmpeg/i.test(rawMessage)) {
    return {
      errorCode: 'FFMPEG_MISSING',
      errorCategory: 'ffmpeg',
      fatalNoRetry: true,
      message: rawMessage,
    };
  }

  return {
    errorCode: rawCode || 'NODE_ERROR',
    errorCategory: 'unknown',
    fatalNoRetry: false,
    message: rawMessage,
  };
}

/** 构造跳过节点的安全占位产出，确保下游如 compose/tts/image 不崩 */
function buildSkippedNodeOutput(node, reason = '已跳过该节点继续执行', errorCode = '', skippedByUser = false) {
  const base = {
    _skipped: true,
    _placeholder: true,
    ...(skippedByUser ? { skippedByUser: true } : {}),
    skippedReason: String(reason || '已跳过该节点'),
    errorCode: String(errorCode || ''),
  };
  if (node?.kind === 'video') {
    return {
      ...base,
      videoClips: [],
      videoPaths: [],
      shotAssets: [],
      skippedVideoGen: true,
    };
  }
  if (node?.kind === 'image') {
    return {
      ...base,
      visualFrames: [],
      imagePaths: [],
      shotAssets: [],
    };
  }
  if (node?.kind === 'tts') {
    return {
      ...base,
      voiceTracks: [],
      vttText: '',
      voiceGuide: [],
    };
  }
  return base;
}

function isNodeLocked(node) {
  return Boolean(node && (node.locked === true || node.canvas?.locked === true));
}

function getCheckpointPath(projectOutDir, runId) {
  return path.join(projectOutDir, 'checkpoints', `${String(runId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')}.json`);
}

function saveRunCheckpoint(projectOutDir, payload = {}) {
  try {
    const filePath = getCheckpointPath(projectOutDir, payload.runId);
    sopHistory.writeJsonAtomic(filePath, {
      ...payload,
      updatedAt: new Date().toISOString(),
    });
    return { ok: true, filePath };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

function loadRunCheckpoint(baseDirOrFile, runId = '') {
  try {
    let target = String(baseDirOrFile || '').trim();
    if (!target) return { ok: false, error: '未提供 checkpoint 路径或目录。' };
    if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
      const direct = path.join(target, 'checkpoints', `${String(runId).replace(/[^a-zA-Z0-9_-]/g, '_')}.json`);
      if (runId && fs.existsSync(direct)) {
        target = direct;
      } else {
        // 扫描目录及一层子项目目录寻找匹配 runId 的 checkpoint
        const candidates = [];
        for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          if (entry.name === 'checkpoints') {
            for (const f of fs.readdirSync(path.join(target, 'checkpoints'))) {
              if (f.endsWith('.json') && (!runId || f === `${runId}.json`)) {
                candidates.push(path.join(target, 'checkpoints', f));
              }
            }
          } else {
            const sub = path.join(target, entry.name, 'checkpoints', `${String(runId).replace(/[^a-zA-Z0-9_-]/g, '_')}.json`);
            if (runId && fs.existsSync(sub)) candidates.push(sub);
          }
        }
        if (candidates.length === 0) return { ok: false, error: `未找到 runId=${runId} 的检查点文件。` };
        target = candidates[0];
      }
    }
    if (!fs.existsSync(target)) return { ok: false, error: `检查点文件不存在：${target}` };
    const data = JSON.parse(fs.readFileSync(target, 'utf8'));
    return { ok: true, filePath: target, checkpoint: data };
  } catch (err) {
    return { ok: false, error: `读取检查点失败：${err?.message || err}` };
  }
}

function startWorkflowRun({
  runId,
  sessionId = '',
  projectId = '',
  sop,
  inputs = {},
  startFromNodeId = '',
  singleNodeOnly = false,
  initialContext = {},
  approvedShotAssets = null,
  redoShots = null,
  providerConfig = {},
  ffmpegInfo = { ok: false, ffmpegPath: '', ffprobePath: '' },
  outputBaseDir,
  existingProjectOutDir = '',
  renderHtmlToPng,
  captureWebPage,
  captureAnimationFrames,
  captureAppScreenshot,
  feishuConfig = {},
  forceLocalNodeIds = [],
  skipNodeIds = [],
  skipFailedNode = false,
  skipVideoFallback = false,
  offlineRender = false,
  localTtsOnly = false,
  nodePromptOverrides = {},
  abortSignal = null,
  sessionObj = null,
  BrowserWindow = null,
  videoGenerator = null,
  imageGenerator = null,
  reviewLogPath = '',
  sopVersion = 0,
  reviewer = '',
  reviewerRole = '',
  concurrency = 0,
  enableCheckpoint = true,
  onEvent = () => {},
  fetchImpl = globalThis.fetch,
}) {
  const finalRunId = runId || `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const sortRes = topoSortNodes(sop.nodes, sop.edges);
  if (!sortRes.ok) throw new Error(sortRes.error);

  // CV13: singleNodeOnly 为 true 且指定起点时，仅执行该单一节点，保留其余所有上下游节点既有输出
  const targetNodes = singleNodeOnly && startFromNodeId
    ? sortRes.orderedNodes.filter((n) => n.id === startFromNodeId)
    : sliceSubgraphFrom(sortRes.orderedNodes, sop.edges, startFromNodeId);
  if (targetNodes.length === 0) throw new Error('没有可执行的工作流节点。');

  const safeTitle = String(inputs.projectTitle || inputs.topic || inputs.brandName || sop.meta?.id || 'project')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .slice(0, 32) || 'project';
  const projectOutDir = existingProjectOutDir && fs.existsSync(existingProjectOutDir)
    ? existingProjectOutDir
    : path.join(outputBaseDir || process.cwd(), `${safeTitle}-${finalRunId}`);

  const hasLiveLlm = Boolean(
    providerConfig.llmModel
    && (providerConfig.baseUrl || cliBridge.parseCliTarget(providerConfig.baseUrl, providerConfig.llmModel, providerConfig.apiProtocol))
  );
  // 本机动态预演：整轮零远端模型调用，modeUsed 必须如实标记为 local_render。
  const effectiveModeUsed = (offlineRender || !hasLiveLlm) ? 'local_render' : 'live';
  const rawInitCtx = JSON.parse(JSON.stringify(initialContext || {}));
  const mergedSkipNodeIds = [
    ...(Array.isArray(skipNodeIds) ? skipNodeIds : []),
    ...(Array.isArray(rawInitCtx.__skipNodeIds) ? rawInitCtx.__skipNodeIds : []),
  ];
  const effectiveSkipFailed = Boolean(skipFailedNode || rawInitCtx.__skipFailedNode);
  if (effectiveSkipFailed && startFromNodeId) {
    mergedSkipNodeIds.push(startFromNodeId);
  }
  const effectiveSkipNodeSet = new Set(mergedSkipNodeIds.filter(Boolean));
  const effectiveSkipVideoFallback = Boolean(skipVideoFallback || rawInitCtx.__skipVideoFallback);
  delete rawInitCtx.__skipNodeIds;
  delete rawInitCtx.__skipFailedNode;
  delete rawInitCtx.__skipVideoFallback;

  const context = {
    ...rawInitCtx,
    inputs: { ...inputs },
  };
  if (approvedShotAssets) {
    context.__approvedShotAssets = approvedShotAssets;
  }
  if (redoShots) {
    context.__redoShots = redoShots;
  }

  const sopId = String(sop?.meta?.id || '');
  const sopName = String(sop?.meta?.name || '');

  // U201: 所有事件统一经由 emitEvent 发出，自动补齐 sessionId、projectId、runId、sopId、sopName
  const emitEvent = (ev = {}) => {
    if (!ev || typeof ev !== 'object') return;
    onEvent({
      ...ev,
      runId: finalRunId,
      sessionId: ev.sessionId !== undefined && ev.sessionId !== '' ? ev.sessionId : sessionId,
      projectId: ev.projectId !== undefined && ev.projectId !== '' ? ev.projectId : projectId,
      sopId: ev.sopId !== undefined && ev.sopId !== '' ? ev.sopId : sopId,
      sopName: ev.sopName !== undefined && ev.sopName !== '' ? ev.sopName : sopName,
    });
  };

  let cancelled = false;
  const runAbort = new AbortController();
  let reviewResolver = null;
  let reviewRejecter = null;
  let pendingReviewNodeId = '';
  const effectiveSopVersion = Number(sopVersion) > 0
    ? Number(sopVersion)
    : (Number(sop?.meta?.version) > 0 ? Number(sop.meta.version) : 1);
  const effectiveReviewLogPath = String(reviewLogPath || '').trim() || path.join(projectOutDir, 'review-log.json');

  const recordReviewDecision = (payload = {}) => {
    try {
      const record = createReviewRecord({
        sopId,
        sopVersion: effectiveSopVersion,
        runId: finalRunId,
        nodeId: payload.nodeId,
        nodeTitle: payload.nodeTitle,
        decision: payload.decision,
        note: payload.note,
        targetNodeId: payload.targetNodeId,
        targetNodeTitle: payload.targetNodeTitle,
        attempt: payload.attempt,
        maxRetries: payload.maxRetries,
        applied: payload.applied,
        output: payload.output,
        outputHash: payload.outputHash,
        artifacts: payload.artifacts,
        reviewer: payload.reviewer || reviewer || '本地审核人',
        reviewerRole: payload.reviewerRole || reviewerRole || '审核',
      });
      const existing = fs.existsSync(effectiveReviewLogPath)
        ? JSON.parse(fs.readFileSync(effectiveReviewLogPath, 'utf8'))
        : [];
      const appended = appendReviewRecord(Array.isArray(existing) ? existing : [], record);
      if (!appended.ok) {
        emitEvent({ type: 'node:review_ledger_error', nodeId: payload.nodeId, errors: appended.errors });
        return { ok: false, errors: appended.errors };
      }
      sopHistory.writeJsonAtomic(effectiveReviewLogPath, appended.records);
      emitEvent({ type: 'node:review_recorded', nodeId: payload.nodeId, record, logPath: effectiveReviewLogPath });
      return { ok: true, record, logPath: effectiveReviewLogPath };
    } catch (err) {
      emitEvent({ type: 'node:review_ledger_error', nodeId: payload.nodeId, error: err.message });
      return { ok: false, error: err.message };
    }
  };
  // 本次驳回回跳中需保留复用的节点（独立并行分支 / 已锁定节点）：主循环遇到时直接跳过，不调用模型。
  let activeReuseNodeIds = new Set();
  let activeRejectReviewNodeId = '';

  const waitReview = (nodeId) => new Promise((resolve, reject) => {
    pendingReviewNodeId = String(nodeId || '');
    reviewResolver = resolve;
    reviewRejecter = reject;
  });

  // CV38: 校验 expectedNodeId，不匹配时拒绝放行；同时支持 editedOutput 携带 approvedShotAssets / redoShots
  const resumeReview = (editedOutput, expectedNodeId = '') => {
    const cleanExpected = String(expectedNodeId || '').trim();
    if (!reviewResolver) {
      if (cleanExpected) {
        return { ok: false, error: '当前审核节点不匹配' };
      }
      return { ok: false, error: '当前没有等待审核的节点' };
    }
    if (cleanExpected && cleanExpected !== pendingReviewNodeId) {
      return { ok: false, error: '当前审核节点不匹配' };
    }
    if (editedOutput && typeof editedOutput === 'object') {
      if (editedOutput.approvedShotAssets) {
        context.__approvedShotAssets = editedOutput.approvedShotAssets;
      }
      if (editedOutput.redoShots) {
        context.__redoShots = editedOutput.redoShots;
      }
    }
    const matchedNodeId = pendingReviewNodeId;
    const fn = reviewResolver;
    reviewResolver = null;
    reviewRejecter = null;
    pendingReviewNodeId = '';
    fn(editedOutput);
    return { ok: true, nodeId: matchedNodeId };
  };

  const cancel = (reason = null) => {
    cancelled = true;
    if (!runAbort.signal.aborted) {
      runAbort.abort(reason || new Error('用户已取消本次执行。'));
    }
    if (reviewRejecter) {
      const fn = reviewRejecter;
      reviewResolver = null;
      reviewRejecter = null;
      pendingReviewNodeId = '';
      fn(reason || new Error('用户已取消本次执行。'));
    }
  };

  const onExternalAbort = () => {
    cancel(abortSignal?.reason || new Error('外部信号已取消本次执行。'));
  };
  if (abortSignal) {
    if (abortSignal.aborted) {
      onExternalAbort();
    } else if (typeof abortSignal.addEventListener === 'function') {
      abortSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const cleanupExternalAbort = () => {
    if (abortSignal && typeof abortSignal.removeEventListener === 'function') {
      try { abortSignal.removeEventListener('abort', onExternalAbort); } catch {}
    }
  };

  const hasLiveLlmForNode = (n) => Boolean(
    (n?.llmModel || providerConfig.llmModel)
    && (providerConfig.baseUrl || cliBridge.parseCliTarget(providerConfig.baseUrl, n?.llmModel || providerConfig.llmModel, providerConfig.apiProtocol))
  );
  const maxConcurrency = Math.max(1, Math.min(8, Number(concurrency) || Number(sop?.meta?.concurrency) || 2));
  const completedNodeIds = new Set(Object.keys(rawInitCtx).filter((k) => k !== 'inputs' && !k.startsWith('_')));
  const checkpointFile = getCheckpointPath(projectOutDir, finalRunId);
  const persistCheckpoint = (status, extra = {}) => {
    if (!enableCheckpoint) return;
    saveRunCheckpoint(projectOutDir, {
      runId: finalRunId,
      sessionId,
      projectId,
      sopId,
      sopName,
      sop,
      inputs: context.inputs || {},
      context: stripInternalFields(context),
      completedNodeIds: Array.from(completedNodeIds),
      pendingReviewNodeId,
      status,
      projectOutDir,
      ...extra,
    });
  };
  const routedSkippedNodeIds = new Set();

  // 计算 router 节点未选中的独占下游分支
  const markUnselectedRouterBranches = (routerNode, routerOutput) => {
    const outEdges = (sop.edges || []).filter((e) => e && e.edgeType !== 'reject' && e.source === routerNode.id);
    if (outEdges.length <= 1) return;
    const matchedTarget = String(routerOutput?.matchedTarget || '').trim();
    const selectedBranch = String(routerOutput?.selectedBranch || '').trim();
    if (!matchedTarget && !selectedBranch) return;
    const activeTargets = new Set();
    for (const e of outEdges) {
      if (matchedTarget && e.target === matchedTarget) {
        activeTargets.add(e.target);
      } else if (selectedBranch && (String(e.branch || '').trim() === selectedBranch || String(e.label || '').trim() === selectedBranch)) {
        activeTargets.add(e.target);
      }
    }
    if (activeTargets.size === 0) return;
    const skipQueue = outEdges.filter((e) => !activeTargets.has(e.target)).map((e) => e.target);
    const activeReach = new Set();
    const reachStack = Array.from(activeTargets);
    while (reachStack.length > 0) {
      const cur = reachStack.pop();
      if (activeReach.has(cur)) continue;
      activeReach.add(cur);
      for (const e of sop.edges || []) {
        if (e && e.edgeType !== 'reject' && e.source === cur && !activeReach.has(e.target)) {
          reachStack.push(e.target);
        }
      }
    }
    while (skipQueue.length > 0) {
      const cur = skipQueue.shift();
      if (activeReach.has(cur) || routedSkippedNodeIds.has(cur)) continue;
      routedSkippedNodeIds.add(cur);
      for (const e of sop.edges || []) {
        if (e && e.edgeType !== 'reject' && e.source === cur) {
          skipQueue.push(e.target);
        }
      }
    }
  };

  // 构建目标子图的拓扑层表（用于判断同层可并发的独立节点）
  const levelRes = topoSortLevels(targetNodes, sop.edges);
  const nodeLevelMap = new Map();
  if (levelRes.ok) {
    levelRes.levels.forEach((lvlNodes, lvlIdx) => {
      lvlNodes.forEach((n) => nodeLevelMap.set(n.id, lvlIdx));
    });
  }

  const isTextNode = (n) => n.kind === 'llm' || ((n.kind === 'review' || n.kind === 'input') && n.slot === 'llm');
  const localTextNodeTitles = new Set();
  // 非空表示「上一次打回没打成」：带着这句提示回到同一个审核卡点
  let reviewNotice = '';

  // 执行单节点（不含审核暂停逻辑，方便同层真并发调度）
  const executeSingleNodeWithRetry = async (node, stepIndex) => {
    emitEvent({
      type: 'node:running',
      nodeId: node.id,
      nodeTitle: node.title,
      stepIndex,
      totalSteps: targetNodes.length,
    });

    if (isTextNode(node) && (!hasLiveLlmForNode(node) || offlineRender || (Array.isArray(forceLocalNodeIds) && forceLocalNodeIds.includes(node.id)))) {
      localTextNodeTitles.add(node.title || node.id);
    }

    const failurePolicy = node.failurePolicy && typeof node.failurePolicy === 'object' ? node.failurePolicy : {};
    const retryPolicy = node.retryPolicy && typeof node.retryPolicy === 'object' ? node.retryPolicy : {};
    const maxRetries = Math.max(0, Math.min(10, Number(failurePolicy.retryCount !== undefined ? failurePolicy.retryCount : retryPolicy.maxRetries) || 0));
    const onFailure = (failurePolicy.onFailure === 'skip' || node.fallbackPolicy === 'skip') ? 'skip' : 'stop';

    let output;
    let nodeSkipped = false;
    let attempt = 0;

    while (true) {
      try {
        output = reviewNotice ? context[node.id] : await runNodeStep({
          node,
          sop,
          context,
          projectOutDir,
          providerConfig,
          ffmpegInfo,
          renderHtmlToPng,
          captureWebPage,
          captureAnimationFrames,
          captureAppScreenshot,
          feishuConfig,
          forceLocalNodeIds,
          skipVideoFallback: effectiveSkipVideoFallback,
          offlineRender: Boolean(offlineRender),
          localTtsOnly: Boolean(localTtsOnly),
          nodePromptOverrides,
          approvedShotAssets: context.__approvedShotAssets || approvedShotAssets,
          redoShots: context.__redoShots || redoShots,
          sessionObj,
          BrowserWindow,
          videoGenerator,
          imageGenerator,
          onProgress: (prog) => {
            if (cancelled || runAbort.signal.aborted) return;
            const safeTotal = Math.max(1, Number(prog?.total) || 1);
            const safeCurrent = Math.max(0, Math.min(safeTotal, Number(prog?.current) || 0));
            const percent = Number.isFinite(Number(prog?.percent))
              ? Number(prog.percent)
              : Math.round((safeCurrent / safeTotal) * 100);
            emitEvent({
              type: 'node:progress',
              nodeId: node.id,
              nodeTitle: node.title,
              current: safeCurrent,
              total: safeTotal,
              percent,
              stage: prog?.stage || node.kind || 'step',
              label: String(prog?.label || ''),
            });
          },
          fetchImpl,
          abortSignal: runAbort.signal,
          signal: runAbort.signal,
        });
        return { ok: true, output, nodeSkipped: false };
      } catch (err) {
        if (cancelled || isAbortLikeError(err, runAbort.signal)) {
          return { ok: false, cancelled: true };
        }
        const classified = classifyWorkflowError(err, node, failurePolicy);
        const message = classified.message;
        const errorCode = classified.errorCode;
        const errorCategory = classified.errorCategory;
        if (!classified.fatalNoRetry && attempt < maxRetries) {
          attempt += 1;
          emitEvent({
            type: 'node_retrying',
            nodeId: node.id,
            nodeTitle: node.title,
            attempt,
            maxRetries,
            error: message,
            code: errorCode,
            errorCode,
            errorCategory,
          });
          await new Promise((r) => setTimeout(r, 10));
          if (cancelled || runAbort.signal.aborted) {
            return { ok: false, cancelled: true };
          }
          continue;
        }
        if (onFailure === 'skip') {
          output = buildSkippedNodeOutput(node, message, errorCode, false);
          context[node.id] = output;
          nodeSkipped = true;
          emitEvent({
            type: 'node:skipped',
            nodeId: node.id,
            nodeTitle: node.title,
            error: message,
            code: errorCode,
            errorCode,
            errorCategory,
            output,
          });
          emitEvent({
            type: 'node:done',
            nodeId: node.id,
            nodeTitle: node.title,
            skipped: true,
            output,
          });
          completedNodeIds.add(node.id);
          persistCheckpoint('running');
          return { ok: true, output, nodeSkipped: true };
        }
        return {
          ok: false,
          cancelled: false,
          nodeId: node.id,
          nodeTitle: node.title,
          error: message,
          errorCode,
          errorCategory,
          fatalNoRetry: Boolean(classified.fatalNoRetry),
        };
      }
    }
  };

  const promise = (async () => {
    try {
      await new Promise((r) => setTimeout(r, 20));
      if (cancelled || runAbort.signal.aborted) {
        emitEvent({ type: 'run:cancelled' });
        return { ok: false, cancelled: true, context, projectOutDir };
      }
      emitEvent({
        type: 'run:started',
        modeUsed: effectiveModeUsed,
        concurrency: maxConcurrency,
        checkpointPath: checkpointFile,
        textNodeCount: targetNodes.filter(isTextNode).length,
        projectOutDir,
        totalSteps: targetNodes.length,
        totalNodes: Array.isArray(sop.nodes) ? sop.nodes.length : targetNodes.length,
        nodeIds: targetNodes.map((n) => n.id),
      });
      persistCheckpoint('running');

      const rejectCountMap = new Map();
      let i = 0;
      const canBatchParallel = (n) => Boolean(
        n
        && !n.requiresReview
        && n.kind !== 'review'
        && n.kind !== 'router'
        && !effectiveSkipNodeSet.has(n.id)
        && !routedSkippedNodeIds.has(n.id)
        && !(activeReuseNodeIds.size > 0 && activeReuseNodeIds.has(n.id))
        && !(isNodeLocked(n) && hasReusableNonPlaceholderOutput(context[n.id]))
      );
      while (i < targetNodes.length) {
        if (cancelled || runAbort.signal.aborted) {
          persistCheckpoint('cancelled');
          emitEvent({ type: 'run:cancelled' });
          return { ok: false, cancelled: true, context, projectOutDir };
        }

        const node = targetNodes[i];

        // v2.0: 路由未选中的独占分支自动跳过
        if (routedSkippedNodeIds.has(node.id)) {
          const branchSkippedOut = buildSkippedNodeOutput(node, '条件路由未选中该分支，已跳过执行', 'BRANCH_SKIPPED', false);
          context[node.id] = branchSkippedOut;
          emitEvent({ type: 'node:skipped', nodeId: node.id, nodeTitle: node.title, code: 'BRANCH_SKIPPED', errorCode: 'BRANCH_SKIPPED', output: branchSkippedOut });
          emitEvent({ type: 'node:done', nodeId: node.id, nodeTitle: node.title, skipped: true, output: branchSkippedOut });
          completedNodeIds.add(node.id);
          persistCheckpoint('running');
          i++;
          continue;
        }

        // 跳过当前失败节点继续后续节点：消费一次跳过指令，写入下游安全占位产出并继续
        if (effectiveSkipNodeSet.has(node.id)) {
          effectiveSkipNodeSet.delete(node.id);
          const skippedOut = buildSkippedNodeOutput(
            node,
            '用户选择跳过该失败节点，继续执行后续环节',
            'USER_SKIPPED',
            true,
          );
          context[node.id] = skippedOut;
          emitEvent({
            type: 'node:skipped',
            nodeId: node.id,
            nodeTitle: node.title,
            skippedByUser: true,
            code: 'USER_SKIPPED',
            errorCode: 'USER_SKIPPED',
            output: skippedOut,
          });
          emitEvent({
            type: 'node:done',
            nodeId: node.id,
            nodeTitle: node.title,
            skipped: true,
            skippedByUser: true,
            output: skippedOut,
          });
          completedNodeIds.add(node.id);
          persistCheckpoint('running');
          i++;
          continue;
        }

        // 驳回回跳中：与目标节点无依赖关系的并行分支 / 已锁定节点保留原产出，不重复调用模型。
        if (
          activeReuseNodeIds.size > 0
          && activeReuseNodeIds.has(node.id)
          && node.id !== activeRejectReviewNodeId
          && hasReusableNonPlaceholderOutput(context[node.id])
        ) {
          const reusedOut = context[node.id];
          const isLockedReuse = isNodeLocked(node);
          emitEvent({
            type: 'node:done',
            nodeId: node.id,
            nodeTitle: node.title,
            output: reusedOut,
            ...(isLockedReuse ? { reusedLocked: true } : { reusedParallelBranch: true }),
            skipped: true,
          });
          activeReuseNodeIds.delete(node.id);
          completedNodeIds.add(node.id);
          persistCheckpoint('running');
          i++;
          continue;
        }

        // B10 / CV12: 节点被锁定（同时识别 node.locked 与 node.canvas.locked）且已有非占位输出时，跳过重跑并复用既有输出
        if (isNodeLocked(node) && !reviewNotice && hasReusableNonPlaceholderOutput(context[node.id])) {
          const lockedOut = context[node.id];
          emitEvent({
            type: 'node:done',
            nodeId: node.id,
            nodeTitle: node.title,
            output: lockedOut,
            reusedLocked: true,
            skipped: true,
          });
          completedNodeIds.add(node.id);
          persistCheckpoint('running');
          i++;
          continue;
        }

        // 真 DAG 拓扑分层并发调度：仅在非驳回重跑、无 reviewNotice 且同层存在 ≥2 个独立非审校节点时并发启动
        const curLevel = nodeLevelMap.get(node.id);
        if (maxConcurrency > 1 && !reviewNotice && !activeRejectReviewNodeId && curLevel !== undefined && canBatchParallel(node)) {
          const batch = [node];
          let j = i + 1;
          while (j < targetNodes.length && nodeLevelMap.get(targetNodes[j].id) === curLevel && canBatchParallel(targetNodes[j])) {
            batch.push(targetNodes[j]);
            j++;
          }
          if (batch.length > 1) {
            const batchResults = new Array(batch.length);
            let cursor = 0;
            const workers = Array.from({ length: Math.min(maxConcurrency, batch.length) }, async () => {
              while (cursor < batch.length) {
                const bIdx = cursor++;
                const bNode = batch[bIdx];
                batchResults[bIdx] = await executeSingleNodeWithRetry(bNode, i + bIdx + 1);
              }
            });
            await Promise.all(workers);
            const cancelledRes = batchResults.find((r) => r && !r.ok && r.cancelled);
            if (cancelledRes) {
              persistCheckpoint('cancelled');
              emitEvent({ type: 'run:cancelled' });
              return { ok: false, cancelled: true, context, projectOutDir };
            }
            const failedRes = batchResults.find((r) => r && !r.ok);
            if (failedRes) {
              persistCheckpoint('failed', { failedNodeId: failedRes.nodeId, error: failedRes.error });
              emitEvent({
                type: 'node:error',
                nodeId: failedRes.nodeId,
                nodeTitle: failedRes.nodeTitle,
                error: failedRes.error,
                code: failedRes.errorCode,
                errorCode: failedRes.errorCode,
                errorCategory: failedRes.errorCategory,
                fastStopped: failedRes.fatalNoRetry,
              });
              emitEvent({
                type: 'run:failed',
                nodeId: failedRes.nodeId,
                nodeTitle: failedRes.nodeTitle,
                error: failedRes.error,
                code: failedRes.errorCode,
                errorCode: failedRes.errorCode,
                errorCategory: failedRes.errorCategory,
                fastStopped: failedRes.fatalNoRetry,
              });
              return {
                ok: false,
                error: failedRes.error,
                code: failedRes.errorCode,
                errorCode: failedRes.errorCode,
                errorCategory: failedRes.errorCategory,
                fastStopped: failedRes.fatalNoRetry,
                failedNodeId: failedRes.nodeId,
                context,
                projectOutDir,
              };
            }
            for (let bIdx = 0; bIdx < batch.length; bIdx++) {
              const bNode = batch[bIdx];
              const bRes = batchResults[bIdx];
              if (bRes.nodeSkipped) continue;
              context[bNode.id] = bRes.output;
              completedNodeIds.add(bNode.id);
              emitEvent({ type: 'node:done', nodeId: bNode.id, nodeTitle: bNode.title, output: bRes.output });
            }
            persistCheckpoint('running');
            i += batch.length;
            continue;
          }
        }

        const singleRes = await executeSingleNodeWithRetry(node, i + 1);
        if (!singleRes.ok) {
          if (singleRes.cancelled) {
            persistCheckpoint('cancelled');
            emitEvent({ type: 'run:cancelled' });
            return { ok: false, cancelled: true, context, projectOutDir };
          }
          persistCheckpoint('failed', { failedNodeId: singleRes.nodeId, error: singleRes.error });
          emitEvent({
            type: 'node:error',
            nodeId: singleRes.nodeId,
            nodeTitle: singleRes.nodeTitle,
            error: singleRes.error,
            code: singleRes.errorCode,
            errorCode: singleRes.errorCode,
            errorCategory: singleRes.errorCategory,
            fastStopped: singleRes.fatalNoRetry,
          });
          emitEvent({
            type: 'run:failed',
            nodeId: singleRes.nodeId,
            nodeTitle: singleRes.nodeTitle,
            error: singleRes.error,
            code: singleRes.errorCode,
            errorCode: singleRes.errorCode,
            errorCategory: singleRes.errorCategory,
            fastStopped: singleRes.fatalNoRetry,
          });
          return {
            ok: false,
            error: singleRes.error,
            code: singleRes.errorCode,
            errorCode: singleRes.errorCode,
            errorCategory: singleRes.errorCategory,
            fastStopped: singleRes.fatalNoRetry,
            failedNodeId: singleRes.nodeId,
            context,
            projectOutDir,
          };
        }
        if (singleRes.nodeSkipped) {
          i++;
          continue;
        }
        let output = singleRes.output;

        if (cancelled || runAbort.signal.aborted) {
          persistCheckpoint('cancelled');
          emitEvent({ type: 'run:cancelled' });
          return { ok: false, cancelled: true, context, projectOutDir };
        }

        context[node.id] = output;
        completedNodeIds.add(node.id);
        if (node.kind === 'router') {
          markUnselectedRouterBranches(node, output);
        }
        persistCheckpoint('running');

        // 已抵达本次驳回的审核汇聚节点，回跳区间执行完毕，复用白名单完成使命。
        if (activeRejectReviewNodeId && node.id === activeRejectReviewNodeId) {
          activeReuseNodeIds.clear();
          activeRejectReviewNodeId = '';
        }

        if (node.requiresReview || node.kind === 'review') {
          const rejectEdges = (sop.edges || []).filter((e) => e.source === node.id && e.edgeType === 'reject');
          const reviewOutputHash = hashOutput(output);
          const reviewPromise = waitReview(node.id);
          persistCheckpoint('waiting_review', { pendingReviewNodeId: node.id });
          emitEvent({
            type: 'node:waiting_review',
            nodeId: node.id,
            nodeTitle: node.title,
            output,
            notice: reviewNotice,
            rejectTargets: rejectEdges.map((e) => ({
              edgeId: e.id,
              targetNodeId: e.target,
              targetTitle: (sop.nodes || []).find((n) => n.id === e.target)?.title || e.target,
              label: e.label || '退回重做',
            })),
          });
          reviewNotice = '';
          try {
            const edited = await reviewPromise;
            if (edited && typeof edited === 'object') {
              if (edited.approvedShotAssets) {
                context.__approvedShotAssets = edited.approvedShotAssets;
              }
              if (edited.redoShots) {
                context.__redoShots = edited.redoShots;
              }
            }
            if (edited && typeof edited === 'object' && edited.__rejected) {
              const targetId = edited.targetNodeId || rejectEdges[0]?.target;
              const jumpIdx = targetId ? targetNodes.findIndex((n) => n.id === targetId) : -1;
              const rawMaxRet = rejectEdges.find((e) => e.target === targetId)?.maxRetries;
              const maxRet = Number.isFinite(Number(rawMaxRet)) && Number(rawMaxRet) >= 0 ? Number(rawMaxRet) : 3;
              const used = rejectCountMap.get(node.id) || 0;
              const canSelfRedo = jumpIdx === i && Array.isArray(edited.redoShots) && edited.redoShots.length > 0;
              const rejectNoteForRecord = String(edited.reviewNote || '审核不通过，请按修改要求重做。');
              if (((jumpIdx >= 0 && jumpIdx < i) || canSelfRedo) && used < maxRet) {
                rejectCountMap.set(node.id, used + 1);
                const rejectNote = String(edited.reviewNote || '审核不通过，请按修改要求重做。');
                context.inputs.__reviewRejectionNote = rejectNote;
                context.__rejectedPrevOutputs = {
                  ...(context.__rejectedPrevOutputs || {}),
                  ...(context[targetId] ? { [targetId]: JSON.parse(JSON.stringify(context[targetId])) } : {}),
                };
                context.__nodeRejectionNotes = {
                  ...(context.__nodeRejectionNotes || {}),
                  [targetId]: {
                    note: rejectNote,
                    fromNodeId: node.id,
                    fromTitle: node.title,
                    attempt: used + 1,
                  },
                };
                recordReviewDecision({
                  nodeId: node.id,
                  nodeTitle: node.title,
                  decision: 'reject',
                  note: rejectNote,
                  targetNodeId: targetId,
                  targetNodeTitle: (sop.nodes || []).find((n) => n.id === targetId)?.title || targetId,
                  attempt: used + 1,
                  maxRetries: maxRet,
                  applied: true,
                  outputHash: reviewOutputHash,
                  reviewer: edited.reviewer,
                  reviewerRole: edited.reviewerRole,
                });
                // 若驳回要求中明确提及了新时长（如“超过90秒”），自动同步至后续镜头与本地兜底参数
                const parsedDur = parseDurationSecFromText(rejectNote, 0);
                if (parsedDur >= 5) {
                  context.inputs.durationSec = String(parsedDur);
                }
                // 真实 DAG 影响集：仅重跑 target 的下游可达节点；独立并行分支与锁定节点保留复用，
                // 避免旧实现按拓扑区间切片把 B-roll 等无关分支一起重跑、白烧 BYOK 模型费用。
                const impact = computeRejectImpact({
                  nodes: sop.nodes || [],
                  edges: sop.edges || [],
                  targetNodeId: targetId,
                  reviewNodeId: node.id,
                  canSelfRedo,
                  canReuse: (id) => hasReusableNonPlaceholderOutput(context[id]),
                });
                const resetNodeIds = impact.ok && impact.resetNodeIds.length > 0
                  ? impact.resetNodeIds
                  : [targetId, node.id];
                const reusedNodeIds = (impact.ok ? impact.reusedNodeIds : [])
                  .filter((id) => id && id !== targetId && id !== node.id);
                activeReuseNodeIds = new Set(reusedNodeIds);
                activeRejectReviewNodeId = node.id;
                emitEvent({
                  type: 'node:rejected_loop',
                  fromNodeId: node.id,
                  targetNodeId: targetId,
                  resetNodeIds,
                  reusedNodeIds,
                  note: rejectNote,
                  attempt: used + 1,
                });
                // 只清理真正重跑节点的产出缓存；复用节点原产出保留，回跳时直接跳过。
                for (const resetId of resetNodeIds) {
                  delete context[resetId];
                }
                i = jumpIdx;
                continue;
              }
              recordReviewDecision({
                nodeId: node.id,
                nodeTitle: node.title,
                decision: 'reject',
                note: rejectNoteForRecord,
                targetNodeId: targetId,
                targetNodeTitle: (sop.nodes || []).find((n) => n.id === targetId)?.title || targetId || '',
                attempt: used,
                maxRetries: maxRet,
                applied: false,
                outputHash: reviewOutputHash,
                reviewer: edited.reviewer,
                reviewerRole: edited.reviewerRole,
              });
              // 打不回去时不判运行失败（否则前面的产出全部作废）：带着原因回到同一审核卡点，由用户直接修改后通过或中止
              reviewNotice = (jumpIdx >= 0 && jumpIdx < i)
                ? `已达最大退回次数（${maxRet} 次），请直接修改内容后确认通过，或中止运行。`
                : `无法退回重做：目标环节（${targetId || '未指定'}）不在本审核卡点的上游，请直接修改内容后确认通过，或中止运行。`;
              continue;
            }
            if (edited && typeof edited === 'object') {
              const metaOnlyKeys = new Set([
                'reviewNote',
                'reviewerNote',
                'reviewer',
                'reviewerRole',
                'approvedShotAssets',
                'redoShots',
              ]);
              const editedKeys = Object.keys(edited);
              const hasContentKeys = editedKeys.some((k) => !metaOnlyKeys.has(k));
              if (hasContentKeys) {
                output = edited;
                context[node.id] = edited;
              }
            }
            recordReviewDecision({
              nodeId: node.id,
              nodeTitle: node.title,
              decision: 'approve',
              note: String((edited && (edited.reviewNote || edited.reviewerNote)) || ''),
              attempt: rejectCountMap.get(node.id) || 0,
              maxRetries: rejectEdges.reduce((max, e) => Math.max(max, Number(e.maxRetries) || 0), 0),
              applied: true,
              outputHash: hashOutput(output),
              reviewer: edited && edited.reviewer,
              reviewerRole: edited && edited.reviewerRole,
            });
          } catch {
            emitEvent({ type: 'run:cancelled' });
            return { ok: false, cancelled: true, context, projectOutDir };
          }
        }

        // 打回意见要一直保留到「发出打回的那个审核卡点」重新通过为止，这样目标环节与卡点之间的每个环节都能看到修改要求
        for (const [targetId, info] of Object.entries(context.__nodeRejectionNotes || {})) {
          if (info?.fromNodeId !== node.id) continue;
          delete context.__nodeRejectionNotes[targetId];
          if (context.__rejectedPrevOutputs) delete context.__rejectedPrevOutputs[targetId];
          if (context.inputs) delete context.inputs.__reviewRejectionNote;
        }

        emitEvent({
          type: 'node:done',
          nodeId: node.id,
          nodeTitle: node.title,
          output,
        });
        i++;
      }

      persistCheckpoint('completed');
      emitEvent({
        type: 'run:completed',
        modeUsed: effectiveModeUsed,
        localTextNodes: [...localTextNodeTitles],
        context,
        projectOutDir,
        checkpointPath: checkpointFile,
      });
      return { ok: true, modeUsed: effectiveModeUsed, context, projectOutDir, checkpointPath: checkpointFile };
    } finally {
      cleanupExternalAbort();
    }
  })();

  return { runId: finalRunId, sessionId, projectId, projectOutDir, checkpointPath: checkpointFile, promise, resumeReview, cancel, context };
}

/**
 * 从持久化 Checkpoint 恢复工作流执行（秒级跳过已完成节点，从等待审校或失败节点续跑）。
 */
function resumeRun(runId, options = {}) {
  const searchBase = options.checkpointPath || options.existingProjectOutDir || options.outputBaseDir || process.cwd();
  const loaded = loadRunCheckpoint(searchBase, runId);
  if (!loaded.ok) {
    throw new Error(loaded.error || `无法恢复运行 ${runId}`);
  }
  const cp = loaded.checkpoint;
  const sop = options.sop || cp.sop;
  if (!sop || !Array.isArray(sop.nodes)) {
    throw new Error(`检查点 ${runId} 缺少有效 SOP 定义，无法恢复。`);
  }
  const startNode = options.startFromNodeId || cp.pendingReviewNodeId || cp.failedNodeId || '';
  return startWorkflowRun({
    ...options,
    runId: options.newRunId || cp.runId || runId,
    sessionId: options.sessionId || cp.sessionId || '',
    projectId: options.projectId || cp.projectId || '',
    sop,
    inputs: options.inputs || cp.inputs || {},
    initialContext: { ...(cp.context || {}), ...(options.initialContext || {}) },
    startFromNodeId: startNode,
    existingProjectOutDir: options.existingProjectOutDir || cp.projectOutDir || '',
    outputBaseDir: options.outputBaseDir || (cp.projectOutDir ? path.dirname(cp.projectOutDir) : process.cwd()),
  });
}


module.exports = {
  PROTOCOL_LABELS,
  parseCustomHeaders,
  getStableSessionId,
  buildChatCandidateUrls,
  extractJsonObject,
  stripReasoningTags,
  stripProtocolMarkers,
  parseDsmlToolCalls,
  sanitizeAgentStreamChunk,
  parseSseResponseText,
  callChatCompletion,
  testLlmConnection,
  findArrayInContext,
  resolveFromContext,
  normalizeShot,
  normalizeShotsList,
  resolveSelectedStyleObject,
  attachStylePreviewsIfNeeded,
  parseScriptLinesToShots,
  executeDataNode,
  assistDirectorBrief,
  runNodeStep,
  wrapFastStopFetch,
  classifyWorkflowError,
  buildSkippedNodeOutput,
  isNodeLocked,
  getCheckpointPath,
  saveRunCheckpoint,
  loadRunCheckpoint,
  startWorkflowRun,
  resumeRun,
  connectorHub,
  brandMemoryStore,
  computeActionCacheKey,
  computeDirtySubgraph,
  createActionCacheStore,
  executeIncrementalDag,
};
