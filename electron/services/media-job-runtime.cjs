'use strict';
/**
 * 媒体任务防重复提交运行时（图 / 视频 / 语音统一状态机）。
 *
 * 规则：
 * - 相同指纹且产物凭证有效：直接复用已物化产物，不发起任何提交请求；
 * - 记录已有远程任务号：只做只读轮询，绝不重新 POST；
 * - 上次提交结果未知（超时 / 网关异常 / 响应截断等）：收敛为 unknown 待核实，
 *   后续相同请求直接拦截，只有显式 forceNewSubmit 才允许重做；
 * - 明确失败 / 取消 / 产物失效：收敛为 failed / stale，允许下次正常重试；
 * - 同进程并发相同指纹请求共享同一个 inflight Promise，异常后必定释放。
 */
const crypto = require('crypto');
const jobStore = require('./media-job-store.cjs');

const inflightJobs = new Map();

function createPendingError(remoteTask = {}, message = '') {
  const taskId = String(remoteTask?.taskId || remoteTask?.task_id || '').trim();
  const err = new Error(message || `上游任务仍在排队或渲染中${taskId ? `（任务号 ${taskId}）` : ''}，已继续只读轮询，不会重复提交。`);
  err.code = 'REMOTE_TASK_PENDING';
  err.pendingRemote = true;
  err.remoteTask = remoteTask || {};
  return err;
}

function createUnknownJobError(record = null) {
  const taskId = String(record?.taskId || '').trim();
  const err = new Error(
    `该媒体任务上次提交结果尚未确认，待核实后再处理${taskId ? `（上游任务号 ${taskId}）` : ''}；`
    + '为避免重复扣费已停止自动重新提交，请先核实任务状态，或显式选择强制重新生成。',
  );
  err.code = 'MEDIA_JOB_UNKNOWN';
  err.mediaJobStatus = 'unknown';
  err.requiresVerification = true;
  err.fingerprint = String(record?.fingerprint || '');
  return err;
}

function isAbortLike(err, signal = null) {
  return Boolean(
    signal?.aborted
    || err?.aborted === true
    || err?.code === 'ABORT_ERR'
    || err?.name === 'AbortError'
    || (typeof err?.message === 'string' && /用户已取消|已取消本次/.test(err.message)),
  );
}

/**
 * 对一次提交失败做保守分类：
 * - pending：已有明确远程任务号，保持只轮询；
 * - abort：用户主动取消；
 * - unknown：提交可能已到达上游且无法确认结果，必须待核实；
 * - failed：明确未受理或被上游拒绝，可安全重试。
 */
function classifySubmitError(err, signal = null) {
  if (isAbortLike(err, signal)) return 'abort';
  if (!err) return 'failed';
  const code = String(err.code || '');
  if (code === 'REMOTE_TASK_PENDING' || err.pendingRemote === true || code === 'MEDIA_JOB_UNKNOWN') {
    return code === 'MEDIA_JOB_UNKNOWN' ? 'unknown' : 'pending';
  }
  if (code === 'BILLED_TIMEOUT_OR_TRUNCATED' || err.isBilledTimeout === true) return 'unknown';
  if (err.possibleBilled === true || err.requiresVerification === true) return 'unknown';

  const status = Number(err.httpStatus || err.status || 0) || 0;
  const message = String(err.message || '');
  if (/可能已受理|已受理并扣费|可能已扣费|任务可能已受理|可能已经提交|提交结果未知|请先到服务商后台确认/i.test(message)) {
    return 'unknown';
  }

  if (err.name === 'TtsProviderError') {
    const ttsStatus = Number(err.status || err.httpStatus || 0) || 0;
    if (ttsStatus >= 400 && ttsStatus < 500) return 'failed';
    return 'unknown';
  }

  if (status > 0) {
    if ([408, 502, 503, 504, 520, 522, 524].includes(status)) return 'unknown';
    // 429 / 400 / 401 / 402 / 403 / 404 / 413 / 422 等均表示上游明确未受理或拒绝
    return 'failed';
  }

  const causeCode = String(err.cause?.code || err.code || '');
  if (/^(?:ERR_SSL_TLSV1_UNRECOGNIZED_NAME|ERR_TLS_HANDSHAKE_TIMEOUT|EPROTO|ECONNABORTED|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|UND_ERR_CONNECT_TIMEOUT|ERR_INTERNET_DISCONNECTED)$/i.test(causeCode)) {
    return 'failed';
  }
  const name = String(err.name || '');
  if (
    name === 'TimeoutError'
    || err.isTimeout === true
    || /timeout|timed out|超时|UND_ERR_|ETIMEDOUT|ECONNRESET|socket hang up|fetch failed|network|terminated|premature close|TRUNCATED_BODY|Unexpected end of JSON|Unexpected token.* in JSON|Unterminated string/i.test(`${causeCode} ${name} ${message}`)
  ) {
    return 'unknown';
  }
  if (err instanceof TypeError || err instanceof ReferenceError || err instanceof SyntaxError) {
    // SyntaxError 可能是响应 JSON 截断；命中上面的截断正则时已返回 unknown
    return /json/i.test(`${name} ${message}`) ? 'unknown' : 'failed';
  }
  if (/未配置|缺少|无效|不支持|参数|请先|需要|不存在|未找到|非法|超出/i.test(message)) {
    return 'failed';
  }
  // 无法判断是否到达上游时保守收敛为待核实，避免潜在二次计费
  return 'unknown';
}

function normalizePlannedArtifacts(raw) {
  const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const p = typeof item === 'string' ? item : String(item?.path || item?.filePath || '').trim();
    if (!p) continue;
    let abs = p;
    try { abs = require('path').resolve(p); } catch {}
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push({
      role: typeof item === 'object' && item?.role ? String(item.role) : (out.length === 0 ? 'primary' : `artifact_${out.length}`),
      path: abs,
    });
  }
  return out;
}

async function collectArtifacts(rawArtifacts, result) {
  const list = [];
  const seen = new Set();
  const rawList = Array.isArray(rawArtifacts) ? rawArtifacts : (rawArtifacts ? [rawArtifacts] : []);
  for (const item of rawList) {
    const p = typeof item === 'string' ? item : String(item?.path || item?.filePath || '').trim();
    if (!p) continue;
    const role = typeof item === 'object' && item?.role ? String(item.role) : (list.length === 0 ? 'primary' : `artifact_${list.length}`);
    const desc = await jobStore.describeArtifact(p, role);
    if (!desc) continue;
    if (seen.has(desc.path)) continue;
    seen.add(desc.path);
    list.push(desc);
  }
  if (list.length === 0 && result) {
    const derived = typeof result === 'string'
      ? result
      : (result?.videoPath || result?.imagePath || result?.audioPath || result?.filePath || result?.path || '');
    if (derived) {
      const desc = await jobStore.describeArtifact(derived, 'primary');
      if (desc) {
        seen.add(desc.path);
        list.push(desc);
      }
    }
  }
  if (list.length === 0) return { ok: false, reason: 'artifact_missing', artifacts: [] };
  return { ok: true, artifacts: list };
}

function normalizeSubmittedMeta(meta = {}, scope = {}) {
  const raw = (meta && typeof meta === 'object') ? meta : {};
  const taskId = String(raw.taskId || raw.task_id || raw.id || raw.remoteTask?.taskId || '').trim();
  const rawKind = String(raw.kind || raw.remoteTask?.kind || scope.kind || 'image').toLowerCase();
  const kind = rawKind === 'video' ? 'video' : (rawKind === 'audio' ? 'audio' : 'image');
  const merged = {
    ...raw,
    kind,
    taskId,
  };
  if (!merged.pollUrl && Array.isArray(merged.pollUrls) && merged.pollUrls.length > 0) {
    merged.pollUrl = merged.pollUrls[0];
  }
  merged.submittedAt = Number(merged.submittedAt) > 0 ? Number(merged.submittedAt) : Date.now();
  return jobStore.sanitizeRemoteTask(merged);
}

/**
 * 单条历史记录的结构性异常收敛（独立于其他节点/指纹）。
 * 返回收敛后的记录；需要写盘的修正会立即持久化。
 */
function convergeStoredRecord(scope, fingerprint, record, now = Date.now()) {
  if (!record || typeof record !== 'object') return null;
  const rawStatus = String(record.status || '').trim().toLowerCase();
  const remoteTask = record.remoteTask && typeof record.remoteTask === 'object' ? record.remoteTask : null;
  const taskId = String(record.taskId || remoteTask?.taskId || '').trim();
  const patch = {};
  const iso = new Date(now).toISOString();

  if (!rawStatus || !jobStore.JOB_STATUSES.has(rawStatus)) {
    if (taskId) {
      // 已有明确远程任务号时，任何异常状态都收敛为只轮询，绝不重新提交
      patch.status = 'pending';
      patch.taskId = taskId;
      patch.statusReason = rawStatus
        ? `异常任务状态 ${rawStatus} 且存在远程任务号，已收敛为只轮询`
        : '任务状态缺失但存在远程任务号，已收敛为只轮询';
    } else {
      patch.status = 'unknown';
      patch.statusReason = rawStatus
        ? `异常任务状态 ${rawStatus}，已收敛为待核实`
        : '任务状态缺失，已收敛为待核实';
      patch.taskId = taskId;
    }
  } else if (rawStatus === 'submitting') {
    if (taskId) {
      patch.status = 'pending';
      patch.taskId = taskId;
      patch.statusReason = '提交过程曾中断但已记录远程任务号，转为只轮询';
    } else {
      patch.status = 'unknown';
      patch.statusReason = '上次提交未完成且未记录远程任务号，已收敛为待核实';
    }
  } else if (rawStatus === 'pending') {
    if (!taskId) {
      patch.status = 'unknown';
      patch.statusReason = '待轮询任务缺少远程任务号，已收敛为待核实';
    } else if (String(record.taskId || '') !== taskId) {
      patch.taskId = taskId;
    }
  } else if (rawStatus === 'unknown' && taskId) {
    patch.status = 'pending';
    patch.taskId = taskId;
    patch.statusReason = '记录已取得远程任务号，转为只轮询核实';
  }

  if (Object.keys(patch).length === 0) {
    const clean = { ...record };
    if (taskId && clean.taskId !== taskId) clean.taskId = taskId;
    if (!clean.kind && scope?.kind) clean.kind = jobStore.safeKind(scope.kind, 'media');
    return clean;
  }
  patch.updatedAt = iso;
  patch.updatedAtMs = now;
  const saved = jobStore.mutateJobRecord(scope, fingerprint, (cur) => ({
    ...(cur || record),
    ...patch,
  }));
  return saved || { ...record, ...patch };
}

async function executeGuardedMediaJob(options = {}) {
  const scope = options.scope || {};
  const storeScope = { outDir: scope.outDir, boardId: scope.boardId, nodeId: scope.nodeId };
  const { fingerprint, summary, inputDigest, paramsDigest } = options._fingerprintInfo
    || await jobStore.buildMediaJobFingerprint(scope);
  const forceNewSubmit = Boolean(options.forceNewSubmit);
  const externalOnTaskSubmitted = typeof options.onTaskSubmitted === 'function' ? options.onTaskSubmitted : null;
  const plannedArtifacts = normalizePlannedArtifacts(options.plannedArtifacts);

  let record = jobStore.getJobRecord(storeScope, fingerprint);
  let latestRecord = record;

  if (record && !forceNewSubmit) {
    record = convergeStoredRecord(storeScope, fingerprint, record);
    latestRecord = record;

    // 1) 结果未知：待核实，绝不自动再次提交
    if (record?.status === 'unknown') {
      throw createUnknownJobError(record);
    }

    // 2) 已有远程任务号：只读轮询，严禁重新 POST
    if (record?.status === 'pending' && String(record.taskId || '').trim()) {
      if (typeof options.poll !== 'function') {
        throw createPendingError(record.remoteTask || {
          kind: summary.kind,
          taskId: record.taskId,
          model: summary.model,
          providerId: summary.providerId,
          baseUrl: summary.baseUrl,
        });
      }
      let pollRes = null;
      try {
        pollRes = await options.poll(record);
      } catch (pollErr) {
        if (isAbortLike(pollErr, options.signal)) throw pollErr;
        const nextTask = normalizeSubmittedMeta(
          { ...(record.remoteTask || {}), kind: summary.kind, taskId: record.taskId },
          scope,
        );
        latestRecord = jobStore.mutateJobRecord(storeScope, fingerprint, (cur) => ({
          ...(cur || record),
          status: 'pending',
          taskId: record.taskId,
          remoteTask: nextTask,
          statusReason: '远程任务轮询异常，保留任务号等待续查（不重新提交）',
          error: jobStore.serializeJobError(pollErr),
          updatedAtMs: Date.now(),
          updatedAt: new Date().toISOString(),
        }));
        throw pollErr;
      }

      if (pollRes && pollRes.outcome === 'done') {
        const artifactPack = await collectArtifacts(pollRes.artifacts, pollRes.result);
        if (!artifactPack.ok) {
          const missingErr = new Error('上游任务已完成但本地产物文件尚未落盘，待核实；将保留任务号继续只读轮询，不会重新提交。');
          missingErr.code = 'MEDIA_JOB_ARTIFACT_MISSING';
          missingErr.requiresVerification = true;
          latestRecord = jobStore.mutateJobRecord(storeScope, fingerprint, (cur) => ({
            ...(cur || record),
            status: 'pending',
            taskId: record.taskId,
            remoteTask: normalizeSubmittedMeta({ ...(record.remoteTask || {}), kind: summary.kind, taskId: record.taskId }, scope),
            statusReason: '远程任务已完成但产物缺失，保留任务号等待核实',
            error: jobStore.serializeJobError(missingErr),
            updatedAtMs: Date.now(),
            updatedAt: new Date().toISOString(),
          }));
          throw missingErr;
        }
        const now = Date.now();
        latestRecord = jobStore.mutateJobRecord(storeScope, fingerprint, (cur) => ({
          ...(cur || record),
          ...(pollRes.recordPatch && typeof pollRes.recordPatch === 'object' ? pollRes.recordPatch : {}),
          status: 'done',
          statusReason: '',
          taskId: record.taskId,
          remoteTask: null,
          result: pollRes.result,
          artifacts: artifactPack.artifacts,
          error: null,
          completedAt: now,
          updatedAtMs: now,
          updatedAt: new Date(now).toISOString(),
        }));
        return pollRes.result;
      }

      if (pollRes && pollRes.outcome === 'pending') {
        const nextTask = normalizeSubmittedMeta(
          {
            ...(record.remoteTask || {}),
            ...(pollRes.remoteTask || {}),
            kind: summary.kind,
            taskId: String(pollRes.remoteTask?.taskId || record.taskId || '').trim(),
          },
          scope,
        );
        const now = Date.now();
        latestRecord = jobStore.mutateJobRecord(storeScope, fingerprint, (cur) => ({
          ...(cur || record),
          status: 'pending',
          taskId: nextTask.taskId || record.taskId,
          remoteTask: nextTask,
          statusReason: '远程任务仍在处理，仅只读轮询',
          error: null,
          updatedAtMs: now,
          updatedAt: new Date(now).toISOString(),
        }));
        throw createPendingError(nextTask, pollRes.message || '');
      }

      // 远程任务明确失败 / 过期：只落失败状态并抛错，不在带任务号状态下自动重提
      const terminalErr = pollRes?.error || new Error('上游远程任务已失败或过期，请确认后重新生成');
      const terminalStatus = pollRes?.outcome === 'expired' ? 'expired' : 'failed';
      const now = Date.now();
      latestRecord = jobStore.mutateJobRecord(storeScope, fingerprint, (cur) => ({
        ...(cur || record),
        status: terminalStatus,
        statusReason: terminalStatus === 'expired' ? '远程任务已过期' : '远程任务明确失败',
        taskId: '',
        remoteTask: null,
        error: jobStore.serializeJobError(terminalErr),
        updatedAtMs: now,
        updatedAt: new Date(now).toISOString(),
      }));
      throw terminalErr;
    }

    // 3) 已完成：校验产物凭证仍有效则直接复用
    if (record?.status === 'done') {
      const verified = await jobStore.verifyJobArtifacts(record);
      const hasResult = record.result !== undefined && record.result !== null;
      if (verified.ok && hasResult) {
        return record.result;
      }
      const now = Date.now();
      const reason = verified.ok ? '结果元数据缺失' : verified.reason;
      latestRecord = jobStore.mutateJobRecord(storeScope, fingerprint, (cur) => ({
        ...(cur || record),
        status: 'stale',
        statusReason: `产物凭证失效（${reason}），允许重新生成`,
        taskId: '',
        remoteTask: null,
        error: null,
        updatedAtMs: now,
        updatedAt: new Date(now).toISOString(),
      }));
      record = latestRecord;
    }
    // failed / stale / expired 均允许本次正常重新提交
  } else if (record && forceNewSubmit) {
    // 显式强制重做：跳过 done / unknown / pending 防护，开启新 attempt
    record = convergeStoredRecord(storeScope, fingerprint, record) || record;
  }

  if (typeof options.submit !== 'function') {
    throw new Error('runGuardedMediaJob 缺少 submit');
  }

  const now = Date.now();
  const attempt = (Number(record?.attempts) || 0) + 1;
  const idempotencyKey = crypto.randomUUID();
  const submittingRecord = {
    fingerprint,
    kind: summary.kind,
    boardId: scope.boardId,
    nodeId: scope.nodeId,
    model: summary.model,
    providerId: summary.providerId,
    baseUrl: summary.baseUrl,
    summary,
    inputDigest,
    paramsDigest,
    status: 'submitting',
    statusReason: forceNewSubmit ? '显式强制重新提交' : '正在提交媒体任务',
    attempts: attempt,
    idempotencyKey,
    taskId: '',
    remoteTask: null,
    result: null,
    artifacts: [],
    plannedArtifacts,
    error: null,
    createdAt: record?.createdAt || new Date(now).toISOString(),
    submittedAt: now,
    completedAt: 0,
    updatedAt: new Date(now).toISOString(),
    updatedAtMs: now,
  };
  latestRecord = jobStore.mutateJobRecord(storeScope, fingerprint, (cur) => ({
    ...(cur && cur.fingerprint === fingerprint ? cur : {}),
    ...submittingRecord,
  }));

  const notifySubmitted = (meta = {}, recordPatch = {}) => {
    const normalized = normalizeSubmittedMeta(meta, scope);
    const taskId = String(normalized.taskId || '').trim();
    if (taskId) {
      const patchSafe = (recordPatch && typeof recordPatch === 'object') ? recordPatch : {};
      const currentNow = Date.now();
      latestRecord = jobStore.mutateJobRecord(storeScope, fingerprint, (cur) => ({
        ...(cur || latestRecord || submittingRecord),
        ...patchSafe,
        status: 'pending',
        statusReason: '上游任务已受理，后续只读轮询',
        taskId,
        remoteTask: normalized,
        submittedAt: Number(normalized.submittedAt) || cur?.submittedAt || currentNow,
        error: null,
        updatedAt: new Date(currentNow).toISOString(),
        updatedAtMs: currentNow,
      }));
    }
    if (externalOnTaskSubmitted) {
      try { externalOnTaskSubmitted(meta); } catch {}
    }
  };

  try {
    const submitOut = await options.submit({
      notifySubmitted,
      idempotencyKey,
      record: latestRecord,
    });
    const rawResult = (submitOut && typeof submitOut === 'object' && Object.prototype.hasOwnProperty.call(submitOut, 'result'))
      ? submitOut.result
      : submitOut;
    const artifactPack = await collectArtifacts(submitOut?.artifacts, rawResult);
    if (!artifactPack.ok) {
      const missErr = new Error('模型返回完成但本地产物文件缺失或为空，已收敛为待核实，避免重复提交。');
      missErr.code = 'MEDIA_JOB_ARTIFACT_MISSING';
      missErr.requiresVerification = true;
      throw missErr;
    }
    const doneNow = Date.now();
    const doneTaskId = String(latestRecord?.taskId || record?.taskId || '').trim();
    latestRecord = jobStore.mutateJobRecord(storeScope, fingerprint, (cur) => ({
      ...(cur || latestRecord || submittingRecord),
      status: 'done',
      statusReason: '',
      taskId: doneTaskId,
      remoteTask: null,
      result: rawResult,
      artifacts: artifactPack.artifacts,
      error: null,
      completedAt: doneNow,
      updatedAt: new Date(doneNow).toISOString(),
      updatedAtMs: doneNow,
    }));
    return rawResult;
  } catch (err) {
    const fresh = jobStore.getJobRecord(storeScope, fingerprint) || latestRecord || submittingRecord;
    const hasRemoteTaskId = Boolean(String(fresh?.taskId || latestRecord?.taskId || '').trim());
    const pendingViaError = Boolean(err && (err.code === 'REMOTE_TASK_PENDING' || err.pendingRemote === true));

    if (pendingViaError) {
      const rt = normalizeSubmittedMeta(
        {
          ...(fresh?.remoteTask || {}),
          ...(err.remoteTask || {}),
          kind: summary.kind,
          taskId: String(err.remoteTask?.taskId || fresh?.taskId || latestRecord?.taskId || '').trim(),
        },
        scope,
      );
      if (rt.taskId) {
        const nowPending = Date.now();
        latestRecord = jobStore.mutateJobRecord(storeScope, fingerprint, (cur) => ({
          ...(cur || fresh || submittingRecord),
          status: 'pending',
          statusReason: '上游任务仍在处理，后续只读轮询',
          taskId: rt.taskId,
          remoteTask: rt,
          error: null,
          updatedAt: new Date(nowPending).toISOString(),
          updatedAtMs: nowPending,
        }));
      }
      throw err;
    }

    if (hasRemoteTaskId && !isAbortLike(err, options.signal)) {
      // 已经拿到上游任务号：即使本次调用后续异常，也只保留任务号供只读轮询，绝不重新提交
      const rt = normalizeSubmittedMeta(
        {
          ...(fresh?.remoteTask || {}),
          ...(err?.remoteTask || {}),
          kind: summary.kind,
          taskId: String(fresh?.taskId || latestRecord?.taskId || '').trim(),
        },
        scope,
      );
      const nowPending = Date.now();
      latestRecord = jobStore.mutateJobRecord(storeScope, fingerprint, (cur) => ({
        ...(cur || fresh || submittingRecord),
        status: 'pending',
        statusReason: '已取得远程任务号但本次等待异常，后续只读轮询',
        taskId: rt.taskId,
        remoteTask: rt,
        error: jobStore.serializeJobError(err),
        updatedAt: new Date(nowPending).toISOString(),
        updatedAtMs: nowPending,
      }));
      throw err;
    }

    const cls = classifySubmitError(err, options.signal);
    const nowFail = Date.now();
    if (cls === 'abort') {
      latestRecord = jobStore.mutateJobRecord(storeScope, fingerprint, (cur) => ({
        ...(cur || fresh || submittingRecord),
        status: 'failed',
        statusReason: '用户取消本次媒体生成',
        taskId: '',
        remoteTask: null,
        error: jobStore.serializeJobError(err),
        updatedAt: new Date(nowFail).toISOString(),
        updatedAtMs: nowFail,
      }));
      throw err;
    }
    if (cls === 'unknown') {
      latestRecord = jobStore.mutateJobRecord(storeScope, fingerprint, (cur) => ({
        ...(cur || fresh || submittingRecord),
        status: 'unknown',
        statusReason: '提交结果未知，待核实；禁止自动重复提交',
        error: jobStore.serializeJobError(err),
        updatedAt: new Date(nowFail).toISOString(),
        updatedAtMs: nowFail,
      }));
      if (err && typeof err === 'object') {
        try {
          err.mediaJobStatus = 'unknown';
          err.requiresVerification = true;
          err.fingerprint = fingerprint;
          if (!err.mediaJobCode) err.mediaJobCode = 'MEDIA_JOB_SUBMISSION_UNKNOWN';
          if (!err.code) err.code = 'MEDIA_JOB_SUBMISSION_UNKNOWN';
        } catch {}
      }
      throw err;
    }

    latestRecord = jobStore.mutateJobRecord(storeScope, fingerprint, (cur) => ({
      ...(cur || fresh || submittingRecord),
      status: 'failed',
      statusReason: '上游明确失败或本地校验失败，可安全重试',
      taskId: '',
      remoteTask: null,
      error: jobStore.serializeJobError(err),
      updatedAt: new Date(nowFail).toISOString(),
      updatedAtMs: nowFail,
    }));
    throw err;
  }
}

/**
 * 统一媒体任务防护入口。
 * 返回 submit / poll 产出的 result；缓存的 done 记录直接返回原 result。
 */
async function runGuardedMediaJob(options = {}) {
  const scope = options.scope || {};
  const outDir = String(scope.outDir || '').trim();
  const boardId = String(scope.boardId || '').trim();
  const nodeId = String(scope.nodeId || '').trim();
  // 缺少项目目录 / 板 / 节点上下文时退化为直接执行，不破坏旧调用方语义
  if (!outDir || !boardId || !nodeId || typeof options.submit !== 'function') {
    const noopNotify = (meta) => {
      if (typeof options.onTaskSubmitted === 'function') {
        try { options.onTaskSubmitted(meta); } catch {}
      }
    };
    if (typeof options.submit !== 'function') throw new Error('runGuardedMediaJob 缺少 submit');
    return await options.submit({ notifySubmitted: noopNotify, idempotencyKey: crypto.randomUUID(), record: null });
  }

  const fp = await jobStore.buildMediaJobFingerprint(scope);
  const scopeKey = `${jobStore.resolveJobStoreFile({ outDir, boardId, nodeId })}::${fp.fingerprint}`;
  if (inflightJobs.has(scopeKey)) {
    return await inflightJobs.get(scopeKey);
  }
  const task = executeGuardedMediaJob({ ...options, _fingerprintInfo: fp });
  inflightJobs.set(scopeKey, task);
  try {
    return await task;
  } finally {
    if (inflightJobs.get(scopeKey) === task) inflightJobs.delete(scopeKey);
  }
}

function getInflightJobCount() {
  return inflightJobs.size;
}

module.exports = {
  runGuardedMediaJob,
  classifySubmitError,
  createPendingError,
  createUnknownJobError,
  convergeStoredRecord,
  getInflightJobCount,
  buildMediaJobFingerprint: jobStore.buildMediaJobFingerprint,
  verifyJobArtifacts: jobStore.verifyJobArtifacts,
};
