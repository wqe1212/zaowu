'use strict';
/**
 * 造物工作流拓扑执行、多轮对话导演引导与 M3 真成片全链路引擎。
 */
const fs = require('fs');
const path = require('path');
const { topoSortNodes, sliceSubgraphFrom } = require('../../shared/template-engine.cjs');
const {
  computeRejectImpact,
  hasReusableNonPlaceholderOutput,
} = require('../../shared/reject-impact.cjs');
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

  const promise = (async () => {
    try {
      await new Promise((r) => setTimeout(r, 20));
      if (cancelled || runAbort.signal.aborted) {
        emitEvent({ type: 'run:cancelled' });
        return { ok: false, cancelled: true, context, projectOutDir };
      }
      // 文本环节：要调用文本模型才能产出真内容的环节。没接模型、或被用户点了“用本地引擎保底”时，它们产出的是模板占位内容
      const isTextNode = (n) => n.kind === 'llm' || ((n.kind === 'review' || n.kind === 'input') && n.slot === 'llm');
      const localTextNodeTitles = new Set();
      emitEvent({
        type: 'run:started',
        modeUsed: effectiveModeUsed,
        textNodeCount: targetNodes.filter(isTextNode).length,
        projectOutDir,
        totalSteps: targetNodes.length,
        totalNodes: Array.isArray(sop.nodes) ? sop.nodes.length : targetNodes.length,
        nodeIds: targetNodes.map((n) => n.id),
      });

      const rejectCountMap = new Map();
      // 非空表示「上一次打回没打成」：带着这句提示回到同一个审核卡点
      let reviewNotice = '';
      let i = 0;
      while (i < targetNodes.length) {
        if (cancelled || runAbort.signal.aborted) {
          emitEvent({ type: 'run:cancelled' });
          return { ok: false, cancelled: true, context, projectOutDir };
        }

        const node = targetNodes[i];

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
          const isLockedReuse = node.locked === true;
          emitEvent({
            type: 'node:done',
            nodeId: node.id,
            nodeTitle: node.title,
            output: reusedOut,
            ...(isLockedReuse ? { reusedLocked: true } : { reusedParallelBranch: true }),
            skipped: true,
          });
          activeReuseNodeIds.delete(node.id);
          i++;
          continue;
        }

        // CV12: 节点被锁定且已有非占位输出时，直接跳过重跑并复用既有输出
        if (node.locked === true && !reviewNotice && hasReusableNonPlaceholderOutput(context[node.id])) {
          const lockedOut = context[node.id];
          emitEvent({
            type: 'node:done',
            nodeId: node.id,
            nodeTitle: node.title,
            output: lockedOut,
            reusedLocked: true,
            skipped: true,
          });
          i++;
          continue;
        }

        emitEvent({
          type: 'node:running',
          nodeId: node.id,
          nodeTitle: node.title,
          stepIndex: i + 1,
          totalSteps: targetNodes.length,
        });

        if (isTextNode(node) && (!hasLiveLlm || offlineRender || (Array.isArray(forceLocalNodeIds) && forceLocalNodeIds.includes(node.id)))) {
          localTextNodeTitles.add(node.title || node.id);
        }

        const failurePolicy = node.failurePolicy && typeof node.failurePolicy === 'object' ? node.failurePolicy : {};
        const maxRetries = Math.max(0, Math.min(10, Number(failurePolicy.retryCount) || 0));
        const onFailure = failurePolicy.onFailure === 'skip' ? 'skip' : 'stop';

        let output;
        let nodeSkipped = false;
        let attempt = 0;

        while (true) {
          try {
            // 打回没打成、回到同一审核卡点时直接复用已有产出，不重跑该环节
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
            break;
          } catch (err) {
            if (cancelled || isAbortLikeError(err, runAbort.signal)) {
              emitEvent({ type: 'run:cancelled' });
              return { ok: false, cancelled: true, context, projectOutDir };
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
                emitEvent({ type: 'run:cancelled' });
                return { ok: false, cancelled: true, context, projectOutDir };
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
              break;
            }
            emitEvent({
              type: 'node:error',
              nodeId: node.id,
              nodeTitle: node.title,
              error: message,
              code: errorCode,
              errorCode,
              errorCategory,
              fastStopped: Boolean(classified.fatalNoRetry),
            });
            emitEvent({
              type: 'run:failed',
              nodeId: node.id,
              nodeTitle: node.title,
              error: message,
              code: errorCode,
              errorCode,
              errorCategory,
              fastStopped: Boolean(classified.fatalNoRetry),
            });
            return {
              ok: false,
              error: message,
              code: errorCode,
              errorCode,
              errorCategory,
              fastStopped: Boolean(classified.fatalNoRetry),
              failedNodeId: node.id,
              context,
              projectOutDir,
            };
          }
        }

        if (nodeSkipped) {
          i++;
          continue;
        }

        if (cancelled || runAbort.signal.aborted) {
          emitEvent({ type: 'run:cancelled' });
          return { ok: false, cancelled: true, context, projectOutDir };
        }

        context[node.id] = output;

        // 已抵达本次驳回的审核汇聚节点，回跳区间执行完毕，复用白名单完成使命。
        if (activeRejectReviewNodeId && node.id === activeRejectReviewNodeId) {
          activeReuseNodeIds.clear();
          activeRejectReviewNodeId = '';
        }

        if (node.requiresReview || node.kind === 'review') {
          const rejectEdges = (sop.edges || []).filter((e) => e.source === node.id && e.edgeType === 'reject');
          const reviewOutputHash = hashOutput(output);
          const reviewPromise = waitReview(node.id);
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

      emitEvent({
        type: 'run:completed',
        modeUsed: effectiveModeUsed,
        localTextNodes: [...localTextNodeTitles],
        context,
        projectOutDir,
      });
      return { ok: true, modeUsed: effectiveModeUsed, context, projectOutDir };
    } finally {
      cleanupExternalAbort();
    }
  })();

  return { runId: finalRunId, sessionId, projectId, projectOutDir, promise, resumeReview, cancel, context };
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
  startWorkflowRun,
};
