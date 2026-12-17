'use strict';
/**
 * 岗位审校流程的纯函数层（CLI 无头、交付包与测试共用，不依赖 Electron / 网络）：
 * - 按三套垂类审校表分派岗位；每道闸门只允许被分派岗位签核；
 * - 驳回必须填写理由并落账（review-log 同结构），同闸门同目标超过上限即拒绝；
 * - 驳回时给出真实影响集（单镜 vs 整条：重做哪些镜、复用哪些镜与 WAV）；
 * - 生成批量汇总审校账本（JSON + CSV）；
 * - 校验离线验收包成员完整性与零外部资源链接。
 */

const { createReviewRecord, appendReviewRecord } = require('./review-log.cjs');
const { getReviewPlaybook, findGate, resolveGateRole } = require('./review-playbooks.cjs');

const REVIEW_LEDGER_SCHEMA = 'zaowu-batch-review-ledger-v1';
const EXPORT_LEDGER_SCHEMA = 'zaowu-batch-export-ledger-v1';
const TOTAL_SHOTS = 6;

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/** 解析退回目标：'film' 或 'shot:N'（N=1..6）。 */
function normalizeTarget(target, totalShots = TOTAL_SHOTS) {
  const raw = String(target === undefined || target === null || target === '' ? 'film' : target).trim().toLowerCase();
  if (raw === 'film' || raw === 'all' || raw === '整条') return { ok: true, target: 'film' };
  const m = /^(?:shot\s*[:#-]?\s*|第\s*)(\d{1,2})\s*(?:镜)?$/.exec(raw);
  if (m) {
    const n = Number(m[1]);
    if (Number.isInteger(n) && n >= 1 && n <= totalShots) return { ok: true, target: `shot:${n}`, shotNo: n };
  }
  return { ok: false, code: 'BAD_TARGET', error: `退回目标只能是 film 或 shot:1..${totalShots}（实际：${target}）` };
}

/** 驳回后的真实影响集：整条重做全部 6 镜；单镜只重做该镜画面与配音，其余 5 镜画面与 WAV 复用。 */
function computeRejectImpact(target, totalShots = TOTAL_SHOTS) {
  const parsed = normalizeTarget(target, totalShots);
  if (!parsed.ok) return null;
  const all = Array.from({ length: totalShots }, (_, i) => i + 1);
  if (parsed.target === 'film') {
    return {
      target: 'film',
      mode: 'film',
      resetShots: all.slice(),
      reusedShots: [],
      resetWavs: all.slice(),
      reusedWavs: [],
      summary: `整条重做：6 镜画面与 6 段配音全部重做（仅重算受影响镜头；整条成片两版比例一致时复用未变镜头）`,
      suggestedCommands: [],
    };
  }
  const n = parsed.shotNo;
  const others = all.filter((x) => x !== n);
  return {
    target: parsed.target,
    mode: 'single_shot',
    resetShots: [n],
    reusedShots: others,
    resetWavs: [n],
    reusedWavs: others,
    summary: `单镜局部重做：只重做第 ${n} 镜画面与该镜配音；其余 5 镜画面与 5 段 WAV 保持复用`,
    suggestedCommands: [`zaowu-cli redo --out <dir> --row <rowId> --shot ${n} --line "<新台词>" --reason "<驳回理由>"`],
  };
}

function gateRecordsOf(row, gateId) {
  return (Array.isArray(row && row.reviewLog) ? row.reviewLog : []).filter((r) => r && (r.gateId === gateId || (!r.gateId && r.nodeId === gateId)));
}

/** 当前成片指纹：签核记录与返工凭证都以它为准（优先成片 SHA-256）。 */
function rowFingerprint(row) {
  if (!row || typeof row !== 'object') return '';
  return String(row.videoSha256 || row.zipSha256 || row.sourceRowFingerprint || '');
}

/** 一条审校记录是否仍对应当前成片版本（成片返工/变更后，旧记录即失效）。 */
function recordValidForRow(row, record) {
  if (!record) return false;
  const cur = rowFingerprint(row);
  if (!cur) return true;
  if (!record.outputHash) return true;
  return record.outputHash === cur;
}

/** 收集返工凭证：CLI redo 写入 row.redoHistory 与审校账本流程记录（voucher 字段）。 */
function collectReworkVouchers(row) {
  // 同一次返工（同一驳回 + 同一次 redo 的 at/shotNo）在 redoHistory 与审校账本流程记录各有一份：
  // 按 rejectReviewId::at::shotNo 归并（redoHistory 的凭证最完整，流程记录上的 voucher 补齐缺失字段）；
  // 同一驳回若被多次返工（旧凭证失效后重新返工），各次凭证都保留为历史，只有产物等于当前成片的那条有效。
  const byKey = new Map(); const order = [];
  const push = (raw) => {
    if (!raw || !raw.rejectReviewId) return;
    const id = String(raw.rejectReviewId);
    const key = `${id}::${String(raw.at || '')}::${Number(raw.shotNo) || 0}`;
    const norm = {
      rejectReviewId: id,
      rowId: String(raw.rowId || ''),
      gateId: String(raw.gateId || ''),
      gateTitle: String(raw.gateTitle || ''),
      playbookId: String(raw.playbookId || ''),
      roleId: String(raw.roleId || ''),
      roleLabel: String(raw.roleLabel || raw.reviewerRole || ''),
      reviewer: String(raw.reviewer || ''),
      rejectReason: String(raw.rejectReason || ''),
      attempt: Number(raw.attempt) || 0,
      targetNodeId: String(raw.targetNodeId || ''),
      rejectedAt: String(raw.rejectedAt || ''),
      rejectedOutputHash: String(raw.rejectedOutputHash || ''),
      shotNo: Number(raw.shotNo) || 0,
      at: String(raw.at || ''),
      beforeVideoSha256: String(raw.beforeVideoSha256 || ''),
      afterVideoSha256: String(raw.afterVideoSha256 || ''),
      targetShotChanged: raw.targetShotChanged === true,
      beforeFrameSha256: String(raw.beforeFrameSha256 || ''),
      afterFrameSha256: String(raw.afterFrameSha256 || ''),
      beforeWavSha256: String(raw.beforeWavSha256 || ''),
      afterWavSha256: String(raw.afterWavSha256 || ''),
    };
    const cur = byKey.get(key);
    if (!cur) { byKey.set(key, norm); order.push(key); return; }
    const empty = (v) => v === '' || v === 0 || v === null || v === undefined;
    for (const k of Object.keys(norm)) {
      if (empty(cur[k]) && !empty(norm[k])) cur[k] = norm[k];
    }
  };
  for (const h of (Array.isArray(row && row.redoHistory) ? row.redoHistory : [])) {
    if (h && h.voucher) push(h.voucher);
  }
  for (const r of (Array.isArray(row && row.reviewLog) ? row.reviewLog : [])) {
    if (r && r.voucher) push(r.voucher);
  }
  return order.map((key) => byKey.get(key));
}

/** 驳回目标允许被返工的镜头集合：shot:N → [N]；film → 全部 6 镜。 */
function rejectTargetShots(rejectRecord, totalShots = TOTAL_SHOTS) {
  const impactShots = rejectRecord && rejectRecord.impact && Array.isArray(rejectRecord.impact.resetShots)
    ? rejectRecord.impact.resetShots.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= totalShots) : [];
  if (impactShots.length) return impactShots;
  const parsed = normalizeTarget(rejectRecord && rejectRecord.targetNodeId, totalShots);
  if (!parsed.ok) return [];
  return parsed.target === 'film' ? Array.from({ length: totalShots }, (_, i) => i + 1) : [parsed.shotNo];
}

const SHA256_RE = /^[a-f0-9]{64}$/i;

/** 从某次返工的成片指纹出发，沿 redoHistory 连续链走到最新成片，返回终点与后续改动过的镜头号。 */
function redoChainFrom(row, afterSha) {
  let cur = String(afterSha || '');
  const touchedShots = [];
  const steps = [];
  for (const h of (Array.isArray(row && row.redoHistory) ? row.redoHistory : [])) {
    if (!h || !h.beforeVideoSha256 || !h.afterVideoSha256) continue;
    if (h.beforeVideoSha256 === cur) {
      cur = String(h.afterVideoSha256);
      touchedShots.push(Number(h.shotNo) || 0);
      steps.push({ shotNo: Number(h.shotNo) || 0, at: String(h.at || ''), before: String(h.beforeVideoSha256), after: String(h.afterVideoSha256) });
    }
  }
  return { startSha: String(afterSha || ''), endSha: cur, touchedShots, steps };
}

/**
 * 校验一条返工凭证是否有效绑定：驳回记录（reviewId/闸门/轮次/驳回时成片指纹）、成片行 rowId、
 * 退回目标（targetNodeId 且 shotNo 属于目标的 resetShots）、实际返工产物
 * （before≠after，after=当前成片，且目标镜画面或配音指纹确有变化）。
 * 前置条件：任何一项不满足即无效，不再用“成片指纹变了”兜底。
 */
function validateReworkVoucher(row, rejectRecord, voucher) {
  const problems = [];
  if (!voucher || typeof voucher !== 'object') return { ok: false, problems: ['缺少返工凭证'] };
  if (!rejectRecord || !rejectRecord.reviewId) return { ok: false, problems: ['缺少有效的驳回记录'] };
  const rejectGate = String(rejectRecord.gateId || rejectRecord.nodeId || '');
  if (voucher.rejectReviewId !== rejectRecord.reviewId) problems.push('凭证绑定的驳回记录不一致');
  if (!voucher.rowId || !row || voucher.rowId !== row.rowId) problems.push('凭证绑定的成片行不一致');
  if (String(voucher.gateId || '') !== rejectGate) problems.push('凭证绑定的审校闸门不一致');
  if (Number(voucher.attempt) !== Number(rejectRecord.attempt || 0)) problems.push('凭证绑定的驳回轮次不一致');
  if (voucher.playbookId && rejectRecord.playbookId && voucher.playbookId !== rejectRecord.playbookId) problems.push('凭证绑定的审校表不一致');
  if (String(voucher.targetNodeId || '') !== String(rejectRecord.targetNodeId || '')) problems.push('凭证绑定的退回目标不一致');
  if (String(voucher.rejectedOutputHash || '') !== String(rejectRecord.outputHash || '')) problems.push('凭证记录的驳回时成片指纹不一致');
  const shotNo = Number(voucher.shotNo);
  if (!Number.isInteger(shotNo) || shotNo < 1 || shotNo > TOTAL_SHOTS) problems.push('凭证缺少有效的返工镜头号');
  const allowed = rejectTargetShots(rejectRecord);
  if (!allowed.includes(shotNo)) problems.push(`返工镜头 shot:${shotNo} 不在驳回目标范围内（允许：${allowed.map((n) => `shot:${n}`).join(' / ') || '无'}）`);
  const before = String(voucher.beforeVideoSha256 || '');
  const after = String(voucher.afterVideoSha256 || '');
  if (!SHA256_RE.test(before) || !SHA256_RE.test(after)) problems.push('凭证缺少返工前后的成片 SHA-256');
  else if (before === after) problems.push('返工前后成片未变化（无变化返工不算闭环）');
  const cur = rowFingerprint(row);
  if (!SHA256_RE.test(after) || !cur) {
    problems.push('凭证缺少有效的返工产物指纹');
  } else {
    // 凭证必须对应 redoHistory 中真实的一次返工（同驳回、同 at/shotNo、同前后成片指纹）
    const hist = (Array.isArray(row.redoHistory) ? row.redoHistory : []).find((h) => h && h.voucher && h.voucher.rejectReviewId === rejectRecord.reviewId && String(h.voucher.at || '') === String(voucher.at || '') && Number(h.shotNo) === shotNo && h.beforeVideoSha256 === before && h.afterVideoSha256 === after);
    if (!hist) {
      problems.push('凭证未对应 redoHistory 中真实返工记录（旧凭证或链断裂）');
    } else {
      const chain = redoChainFrom(row, after);
      if (chain.endSha !== cur) problems.push('凭证产物未延续到当前成片（旧凭证、链断裂或成片被改动后未重新返工）');
    }
  }
  if (voucher.targetShotChanged !== true) problems.push('凭证未证明目标镜画面或配音实际发生重做');
  const framePair = voucher.beforeFrameSha256 && voucher.afterFrameSha256 ? [voucher.beforeFrameSha256, voucher.afterFrameSha256] : null;
  const wavPair = voucher.beforeWavSha256 && voucher.afterWavSha256 ? [voucher.beforeWavSha256, voucher.afterWavSha256] : null;
  const pairs = [framePair, wavPair].filter(Boolean);
  if (pairs.length && !pairs.some(([a, b]) => a !== b)) problems.push('目标镜画面与配音指纹均未变化');
  return { ok: problems.length === 0, problems };
}

/** 驳回闭环判定：只认通过严格校验的返工凭证；成片指纹变化本身不再算返工。 */
function rejectFulfilled(row, rejectRecord, vouchers) {
  const list = vouchers || collectReworkVouchers(row);
  const candidates = list.filter((x) => x && x.rejectReviewId === rejectRecord.reviewId);
  let lastProblems = ['未找到绑定该驳回记录的返工凭证'];
  for (const v of candidates) {
    const check = validateReworkVoucher(row, rejectRecord, v);
    if (check.ok) return { fulfilled: true, via: 'voucher', voucher: v, problems: [] };
    lastProblems = check.problems;
  }
  return { fulfilled: false, via: '', voucher: null, problems: lastProblems };
}

/**
 * 解析一次 redo 的返工凭证：绑定该行最新的未闭环岗位驳回记录（或显式 --reject-id）。
 * 返回 { ok, voucher|null, code?, error? }。无岗位驳回时 voucher=null（兼容非岗位流 redo）。
 */
function resolveReworkVoucher(row, input = {}) {
  const playbook = getReviewPlaybook(row && row.sceneId);
  const gateIds = new Set(playbook ? playbook.gates.map((g) => g.id) : []);
  const log = Array.isArray(row && row.reviewLog) ? row.reviewLog : [];
  const rejects = log.filter((r) => r && r.decision === 'reject' && gateIds.has(r.gateId || r.nodeId));
  const vouchers = collectReworkVouchers(row);
  const shotRaw = input.shotNo === undefined || input.shotNo === null || input.shotNo === '' ? NaN : Number(input.shotNo);
  const hasShot = Number.isInteger(shotRaw) && shotRaw >= 1 && shotRaw <= TOTAL_SHOTS;
  const makeVoucher = (r) => ({
    rejectReviewId: String(r.reviewId || ''),
    rowId: String(row.rowId || ''),
    gateId: String(r.gateId || r.nodeId || ''),
    gateTitle: String(r.nodeTitle || ''),
    playbookId: String(r.playbookId || (playbook && playbook.id) || ''),
    roleId: String(r.roleId || ''),
    roleLabel: String(r.reviewerRole || ''),
    reviewer: String(r.reviewer || ''),
    rejectReason: String(r.note || ''),
    attempt: Number(r.attempt) || 0,
    targetNodeId: String(r.targetNodeId || ''),
    rejectedAt: String(r.createdAt || ''),
    rejectedOutputHash: String(r.outputHash || ''),
  });
  const rejectId = String(input.rejectId || '').trim();
  if (rejectId) {
    const r = rejects.find((x) => x.reviewId === rejectId);
    if (!r) return { ok: false, code: 'REJECT_NOT_FOUND', error: `未找到该岗位驳回记录：${rejectId}（只能引用本行审校表中的 reject 记录）` };
    const st = rejectFulfilled(row, r, vouchers);
    if (st.fulfilled) return { ok: false, code: 'REJECT_ALREADY_FULFILLED', error: `驳回记录 ${rejectId} 已有有效返工凭证并闭环，不能重复作为返工凭证` };
    if (hasShot && !rejectTargetShots(r).includes(shotRaw)) {
      return { ok: false, code: 'REWORK_TARGET_MISMATCH', error: `本次返工镜头 shot:${shotRaw} 不是驳回记录 ${rejectId} 的退回目标（允许：${rejectTargetShots(r).map((n) => `shot:${n}`).join(' / ')}）；改其他镜不算响应驳回` };
    }
    return { ok: true, voucher: makeVoucher(r) };
  }
  let open = rejects.filter((r) => !rejectFulfilled(row, r, vouchers).fulfilled);
  if (hasShot) open = open.filter((r) => rejectTargetShots(r).includes(shotRaw));
  if (!open.length) return { ok: true, voucher: null };
  return { ok: true, voucher: makeVoucher(open[open.length - 1]) };
}

function gateState(row, playbook, gate) {
  const records = gateRecordsOf(row, gate.id);
  const rejects = records.filter((r) => r.decision === 'reject');
  const cur = rowFingerprint(row);
  const vouchers = collectReworkVouchers(row);
  const validFlags = records.map((r) => recordValidForRow(row, r));
  const validApproves = records.filter((r, i) => validFlags[i] && r.decision === 'approve');
  const staleApproves = records.filter((r, i) => !validFlags[i] && r.decision === 'approve');
  const last = records.length ? records[records.length - 1] : null;
  const lastValid = last ? recordValidForRow(row, last) : false;
  const rejectsWithRework = rejects.map((r) => {
    const st = rejectFulfilled(row, r, vouchers);
    return { reviewId: r.reviewId || '', fulfilled: st.fulfilled, via: st.via, voucher: st.voucher || null, problems: st.problems || [] };
  });
  const lastRejectState = last && last.decision === 'reject' ? rejectsWithRework[rejectsWithRework.length - 1] : null;
  // 不只看最后一条：闸门内任何一条未闭环驳回（含旧账多条）都不得放行，必须全部闭环
  const openRejectReviewIds = rejectsWithRework.filter((x) => !x.fulfilled).map((x) => x.reviewId);
  const openRejects = openRejectReviewIds.length;
  let status = 'pending';
  if (openRejects > 0) {
    status = 'rejected';
  } else if (last) {
    if (last.decision === 'reject') status = 'pending'; // 最后一条驳回已由有效凭证闭环，回到待复审
    else status = lastValid ? 'approved' : 'pending';
  }
  return {
    id: gate.id,
    title: gate.title,
    phase: gate.phase,
    roleId: gate.roleId,
    roleLabel: gate.roleLabel,
    retryLimit: gate.retryLimit,
    rejects: rejects.length,
    approves: validApproves.length,
    staleApproves: staleApproves.length,
    stale: Boolean(last && last.decision === 'approve' && !lastValid),
    staleApproval: Boolean(last && last.decision === 'approve' && !lastValid),
    reworkPending: status === 'rejected',
    rejectClosed: Boolean(rejects.length > 0 && openRejects === 0),
    openRejects,
    openRejectReviewIds,
    remainingRetries: Math.max(0, gate.retryLimit - rejects.length),
    status,
    lastDecision: last ? last.decision : '',
    lastReason: last ? String(last.note || '') : '',
    lastReviewer: last ? String(last.reviewer || '') : '',
    lastAt: last ? String(last.createdAt || '') : '',
    lastTarget: last ? String(last.targetNodeId || '') : '',
    rejectsWithRework,
    currentFingerprint: cur,
  };
}

function rowReviewState(row, playbook) {
  if (!playbook) return 'no_playbook';
  const states = playbook.gates.map((g) => gateState(row, playbook, g));
  if (states.some((s) => s.status === 'rejected')) return 'rejected';
  if (states.every((s) => s.status === 'approved')) return 'approved';
  if (states.some((s) => s.status === 'approved')) return 'in_review';
  return 'pending';
}

/** 某行当前的分派表与进度。 */
function buildReviewAssignment(row) {
  const playbook = getReviewPlaybook(row && row.sceneId);
  if (!playbook) return { hasPlaybook: false, playbook: null, gates: [], reviewState: 'no_playbook' };
  const gates = playbook.gates.map((gate) => ({ ...gateState(row, playbook, gate), checklist: gate.checklist.slice(), rejectTargets: gate.rejectTargets.slice() }));
  return {
    hasPlaybook: true,
    playbook: { id: playbook.id, title: playbook.title, templateId: playbook.templateId, forbiddenCount: playbook.forbiddenCount },
    reviewState: rowReviewState(row, playbook),
    gates,
  };
}

/**
 * 记录一次岗位审校决定。
 * @returns {{ok: boolean, code?: string, error?: string, record?: object, impact?: object|null, reviewLog?: Array, gate?: object}}
 */
function recordReviewDecision(row, input = {}) {
  if (!row || typeof row !== 'object' || !row.rowId) return { ok: false, code: 'ROW_REQUIRED', error: '缺少有效的成片行记录' };
  const playbook = getReviewPlaybook(row.sceneId);
  if (!playbook) {
    return { ok: false, code: 'PLAYBOOK_NOT_FOUND', error: `场景「${row.sceneId || '未知'}」不在三套核心垂类审校表内（支持：ecommerce / knowledge / drama）` };
  }
  const gate = findGate(playbook, input.gateId);
  if (!gate) return { ok: false, code: 'GATE_NOT_FOUND', error: `审校闸门不存在：${input.gateId}（可选：${playbook.gates.map((g) => g.id).join(' / ')}）` };
  const decision = String(input.decision || '').trim().toLowerCase();
  if (decision !== 'approve' && decision !== 'reject') return { ok: false, code: 'BAD_DECISION', error: '--decision 只能是 approve 或 reject' };
  if (row.status !== 'ok') {
    return { ok: false, code: 'ROW_NOT_READY', error: `该行当前状态为 ${row.status || '未知'}，尚未产出可审校的成片与离线包` };
  }
  const roleRes = resolveGateRole(playbook, gate, input.role || '');
  if (!roleRes.ok) return roleRes;
  const reason = String(input.reason === undefined || input.reason === null ? '' : input.reason).trim();
  if (decision === 'reject' && !reason) {
    return { ok: false, code: 'REASON_REQUIRED', error: '驳回必须填写修改理由（--reason），理由会写入审校账本与离线验收包' };
  }
  const prior = gateRecordsOf(row, gate.id);
  const priorRejects = prior.filter((r) => r.decision === 'reject');
  // 先算各闸门当前状态：用于顺序校验、同闸门未闭环驳回拦截与旧账多条未闭环校验
  const gateIndex = playbook.gates.findIndex((g) => g.id === gate.id);
  const gateStates = playbook.gates.map((g) => gateState(row, playbook, g));
  const myState = gateStates[gateIndex];
  const complianceStatus = (row.compliance && row.compliance.status) || 'unknown';
  if (decision === 'approve' && (row.status === 'compliance_blocked' || complianceStatus === 'blocked')) {
    return { ok: false, code: 'COMPLIANCE_BLOCKED', error: '合规词库筛查处于阻断状态，不能签字通过；请先按证据改词并通过 strict 复查' };
  }
  // 同闸门存在未闭环驳回时拒绝新驳回：不落账、不占次数（不能靠连续驳回绕过前一条驳回的返工）
  if (decision === 'reject' && myState.openRejects > 0) {
    return {
      ok: false,
      code: 'OPEN_REJECT_PENDING',
      error: `闸门「${gate.title}」仍有未闭环驳回（${myState.openRejectReviewIds.join('、')}）：请先按驳回目标镜头完成返工并让凭证闭环，再提交新的驳回；本次不落账、不占驳回次数`,
      openRejectReviewIds: myState.openRejectReviewIds,
    };
  }
  if (decision === 'reject' && priorRejects.length >= gate.retryLimit) {
    return { ok: false, code: 'MAX_RETRIES', error: `闸门「${gate.title}」已驳回 ${priorRejects.length} 次，达到上限 ${gate.retryLimit} 次；请先完成返工并签字通过，不再接受新的驳回` };
  }
  // 审校顺序：必须按审校表闸门顺序逐道签字；前序闸门未有效通过时不得跳序；被驳回后必须先返工出新成片才能签字。
  const priorGate = gateStates.slice(0, Math.max(0, gateIndex)).find((s) => s.status !== 'approved');
  if (priorGate) {
    const stateLabel = priorGate.status === 'rejected' ? '已驳回待返工' : '尚未通过';
    return { ok: false, code: 'PREVIOUS_GATE_PENDING', error: `上一道闸门「${priorGate.title}」（${priorGate.roleLabel}）${stateLabel}，必须按顺序先通过前序闸门，不能跳序签字` };
  }
  if (myState.status === 'approved') {
    return { ok: false, code: 'ALREADY_APPROVED', error: `闸门「${gate.title}」已在当前成片版本（${String(rowFingerprint(row)).slice(0, 12)}…）上签字通过，同一版本不能重复签核或改判` };
  }
  if (decision === 'approve' && myState.status === 'rejected') {
    const openList = myState.rejectsWithRework.filter((x) => !x.fulfilled);
    const problems = openList.flatMap((x) => x.problems || []);
    return {
      ok: false,
      code: 'REWORK_REQUIRED',
      error: `闸门「${gate.title}」仍有未闭环驳回（${openList.map((x) => x.reviewId).join('、')}）：请按各驳回的目标镜头完成返工并让凭证闭环后再签字通过`,
      problems,
      openRejectReviewIds: openList.map((x) => x.reviewId),
    };
  }

  let target = '';
  let targetTitle = '';
  let impact = null;
  if (decision === 'reject') {
    const parsed = normalizeTarget(input.target);
    if (!parsed.ok) return parsed;
    if (!gate.rejectTargets.includes(parsed.target)) {
      return { ok: false, code: 'BAD_TARGET', error: `闸门「${gate.title}」不允许退回到 ${parsed.target}（允许：${gate.rejectTargets.join(' / ')}）` };
    }
    target = parsed.target;
    targetTitle = target === 'film' ? '整条成片' : `第 ${parsed.shotNo} 镜`;
    impact = computeRejectImpact(target);
  }

  const reviewer = String(input.reviewer || '').trim() || '本地审核人';
  const outputHash = String(row.videoSha256 || row.zipSha256 || row.sourceRowFingerprint || 'no-output-hash');
  const record = createReviewRecord({
    sopId: playbook.templateId || playbook.id,
    sopVersion: 1,
    runId: row.runId || '',
    nodeId: gate.id,
    nodeTitle: gate.title,
    decision,
    note: reason || (decision === 'approve' ? `${gate.roleLabel}签字通过` : ''),
    targetNodeId: target,
    targetNodeTitle: targetTitle,
    attempt: decision === 'reject' ? priorRejects.length + 1 : prior.length + 1,
    maxRetries: gate.retryLimit,
    applied: true,
    output: { videoSha256: row.videoSha256 || '', zipSha256: row.zipSha256 || '', complianceStatus },
    outputHash,
    reviewer,
    reviewerRole: gate.roleLabel,
    createdAt: input.createdAt || new Date().toISOString(),
    extra: {
      playbookId: playbook.id,
      gateId: gate.id,
      roleId: gate.roleId,
      reviewPhase: gate.phase,
      complianceStatus,
      impact: impact || null,
      impactSummary: impact ? impact.summary : '',
    },
  });
  const appended = appendReviewRecord(Array.isArray(row.reviewLog) ? row.reviewLog : [], record);
  if (!appended.ok) {
    const code = /驳回必须填写理由/.test(appended.errors.join('；')) ? 'REASON_REQUIRED' : 'REVIEW_INVALID';
    return { ok: false, code, error: `审校账本校验失败：${appended.errors.join('；')}` };
  }
  return {
    ok: true,
    record,
    impact,
    reviewLog: appended.records,
    gate: { id: gate.id, title: gate.title, roleId: gate.roleId, roleLabel: gate.roleLabel, retryLimit: gate.retryLimit },
    playbook: { id: playbook.id, title: playbook.title },
  };
}

function summarizeTotals(rowEntries) {
  const totals = {
    rows: rowEntries.length,
    playbookRows: 0,
    pendingRows: 0,
    inReviewRows: 0,
    approvedRows: 0,
    rejectedRows: 0,
    noPlaybookRows: 0,
    totalRecords: 0,
    gateRecords: 0,
    flowRecords: 0,
    approves: 0,
    staleApproves: 0,
    rejects: 0,
    byRole: [],
    byGate: [],
  };
  const roleMap = new Map();
  const gateMap = new Map();
  for (const entry of rowEntries) {
    if (entry.reviewState === 'pending') totals.pendingRows += 1;
    else if (entry.reviewState === 'in_review') totals.inReviewRows += 1;
    else if (entry.reviewState === 'approved') totals.approvedRows += 1;
    else if (entry.reviewState === 'rejected') totals.rejectedRows += 1;
    else totals.noPlaybookRows += 1;
    if (entry.hasPlaybook) totals.playbookRows += 1;
    totals.totalRecords += entry.recordCount;
    totals.gateRecords += entry.gateRecordCount;
    totals.flowRecords += entry.flowRecordCount;
    totals.approves += entry.approves;
    totals.staleApproves += entry.staleApproves || 0;
    totals.rejects += entry.rejects;
    for (const r of entry.records) {
      const roleKey = r.reviewerRole || '未记录岗位';
      if (!roleMap.has(roleKey)) roleMap.set(roleKey, { role: roleKey, approves: 0, rejects: 0, total: 0 });
      const rm = roleMap.get(roleKey);
      rm.total += 1;
      if (r.decision === 'reject') rm.rejects += 1; else rm.approves += 1;
      const gateKey = `${entry.sceneId || ''}::${r.gateId || r.nodeId || ''}`;
      if (!gateMap.has(gateKey)) gateMap.set(gateKey, { sceneId: entry.sceneId || '', gateId: r.gateId || r.nodeId || '', title: r.nodeTitle || '', role: roleKey, approves: 0, rejects: 0 });
      const gm = gateMap.get(gateKey);
      if (r.decision === 'reject') gm.rejects += 1; else gm.approves += 1;
    }
  }
  totals.byRole = Array.from(roleMap.values());
  totals.byGate = Array.from(gateMap.values());
  return totals;
}

/** 批量汇总审校账本：每一行按审校表列出岗位、每道闸门状态、拒绝理由与剩余次数。 */
function buildBatchReviewLedger({ rows = [], csvPath = '', outDir = '', generatedAt = new Date().toISOString() } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const entries = list.map((row) => {
    const playbook = getReviewPlaybook(row && row.sceneId);
    const reviewLog = Array.isArray(row && row.reviewLog) ? row.reviewLog : [];
    const assignment = buildReviewAssignment(row);
    // 岗位审校记录 = 命中三套审校表闸门的记录；自动流程记录（发布前预检、单镜自动预检/重做）单独计数，不混入岗位统计。
    const gateIds = new Set(playbook ? playbook.gates.map((g) => g.id) : []);
    const isGateRecord = (r) => Boolean(r && gateIds.size && (gateIds.has(r.gateId) || gateIds.has(r.nodeId)));
    const gateRecords = reviewLog.filter(isGateRecord);
    const flowRecords = reviewLog.filter((r) => !isGateRecord(r));
    const rejects = gateRecords.filter((r) => r.decision === 'reject');
    const approves = gateRecords.filter((r) => r.decision === 'approve' && recordValidForRow(row, r));
    const staleApproves = gateRecords.filter((r) => r.decision === 'approve' && !recordValidForRow(row, r));
    const last = gateRecords.length ? gateRecords[gateRecords.length - 1] : null;
    return {
      rowId: (row && row.rowId) || '',
      runId: (row && row.runId) || '',
      sceneId: (row && row.sceneId) || '',
      rowStatus: (row && row.status) || '',
      hasPlaybook: Boolean(playbook),
      playbook: playbook ? { id: playbook.id, title: playbook.title, templateId: playbook.templateId, forbiddenCount: playbook.forbiddenCount } : null,
      reviewState: assignment.reviewState,
      gates: assignment.gates,
      recordCount: reviewLog.length,
      gateRecordCount: gateRecords.length,
      flowRecordCount: flowRecords.length,
      approves: approves.length,
      staleApproves: staleApproves.length,
      rejects: rejects.length,
      latestDecision: last ? last.decision : '',
      latestValid: last ? recordValidForRow(row, last) : false,
      latestRejectReason: rejects.length ? String(rejects[rejects.length - 1].note || '') : '',
      latestRejectTarget: rejects.length ? String(rejects[rejects.length - 1].targetNodeId || '') : '',
      reworkVouchers: collectReworkVouchers(row),
      complianceStatus: (row && row.compliance && row.compliance.status) || '',
      videoSha256: (row && row.videoSha256) || '',
      zipSha256: (row && row.zipSha256) || '',
      records: reviewLog.map((r) => ({
        reviewId: r.reviewId || '', gateId: r.gateId || r.nodeId || '', nodeTitle: r.nodeTitle || '', decision: r.decision || '',
        note: r.note || '', reviewer: r.reviewer || '', reviewerRole: r.reviewerRole || '', attempt: r.attempt || 0, maxRetries: r.maxRetries || 0,
        targetNodeId: r.targetNodeId || '', impactSummary: r.impactSummary || '', outputHash: r.outputHash || '', createdAt: r.createdAt || '',
        valid: isGateRecord(r) ? recordValidForRow(row, r) : null,
        voucher: r.voucher && r.voucher.rejectReviewId ? { rejectReviewId: r.voucher.rejectReviewId, gateId: r.voucher.gateId || '', shotNo: r.voucher.shotNo || 0 } : null,
      })),
    };
  });
  return {
    schema: REVIEW_LEDGER_SCHEMA,
    generatedAt,
    outDir: outDir || '',
    csvPath: csvPath || '',
    totals: summarizeTotals(entries),
    entries,
  };
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** 批量汇总审校账本 CSV：一行 = 一行成片的一道闸门（待审也列出负责岗位与剩余次数）。 */
function batchReviewLedgerToCsv(ledger) {
  const headers = ['rowId', 'sceneId', 'rowStatus', 'playbook', 'reviewState', 'gateId', 'gateTitle', 'assignedRole', 'decision', 'reason', 'target', 'attempt', 'maxRetries', 'remainingRetries', 'reviewer', 'impactSummary', 'createdAt'];
  const lines = [headers.join(',')];
  for (const entry of (ledger && ledger.entries) || []) {
    const gates = Array.isArray(entry.gates) ? entry.gates : [];
    if (!gates.length) {
      lines.push([entry.rowId, entry.sceneId, entry.rowStatus, '', entry.reviewState, '', '', '', '', '', '', '', '', '', '', '', ''].map(csvCell).join(','));
      continue;
    }
    for (const gate of gates) {
      const recs = entry.records.filter((r) => r.gateId === gate.id);
      if (!recs.length) {
        lines.push([entry.rowId, entry.sceneId, entry.rowStatus, entry.playbook ? entry.playbook.title : '', entry.reviewState, gate.id, gate.title, gate.roleLabel, 'pending', '', '', 0, gate.retryLimit, gate.remainingRetries, '', '', ''].map(csvCell).join(','));
        continue;
      }
      for (const r of recs) {
        const remaining = Math.max(0, gate.retryLimit - recs.filter((x) => x.decision === 'reject' && String(x.createdAt || '') <= String(r.createdAt || '')).length);
        lines.push([entry.rowId, entry.sceneId, entry.rowStatus, entry.playbook ? entry.playbook.title : '', entry.reviewState, gate.id, gate.title, gate.roleLabel, r.decision, r.note, r.targetNodeId, r.attempt, r.maxRetries, remaining, r.reviewer, r.impactSummary, r.createdAt].map(csvCell).join(','));
      }
    }
  }
  return lines.join('\n') + '\n';
}

/** 离线验收包必需成员（每行成片包必须齐全）。 */
const REQUIRED_PACKAGE_MEMBERS = [
  { key: 'sop', label: 'SOP 快照', test: (n) => /^sop\/.+\.sop\.json$/i.test(n) },
  { key: 'reviewLogJson', label: '审校账本 JSON', test: (n) => n === 'review-log.json' },
  { key: 'reviewLogCsv', label: '审校账本 CSV', test: (n) => n === 'review-log.csv' },
  { key: 'costReport', label: '成本报告', test: (n) => n === 'cost-report.csv' },
  { key: 'complianceReport', label: '词库筛查报告', test: (n) => n === 'compliance-report.json' },
  { key: 'acceptanceReport', label: '验收报告', test: (n) => n === 'acceptance-report.html' },
  { key: 'checksums', label: '文件校验清单', test: (n) => n === 'checksums.txt' },
  { key: 'finalVideo', label: '1080P 成片', test: (n) => n === 'final/video-1080p.mp4' },
];

const EXTERNAL_RESOURCE_RE = /<(?:link|script|img|iframe|video|audio|source|object|embed)\b[^>]*\b(?:src|href|data)\s*=\s*["']\s*(?:https?:)?\/\//gi;

/**
 * 审计离线验收包成员与外部资源链接。
 * @param {{fileNames: string[], texts?: Record<string,string>}} input texts 以成员相对路径为键，值是该成员文本内容（仅检查 HTML/README）
 */
function auditOfflinePackage({ fileNames = [], texts = {} } = {}) {
  const names = (Array.isArray(fileNames) ? fileNames : []).map((n) => String(n).replace(/\\/g, '/'));
  const missing = REQUIRED_PACKAGE_MEMBERS.filter((m) => !names.some((n) => m.test(n))).map((m) => ({ key: m.key, label: m.label }));
  const externalLinks = [];
  for (const [name, text] of Object.entries(texts || {})) {
    if (!/\.(html?|md)$/i.test(name) || typeof text !== 'string') continue;
    EXTERNAL_RESOURCE_RE.lastIndex = 0;
    let m;
    while ((m = EXTERNAL_RESOURCE_RE.exec(text))) {
      externalLinks.push({ file: name, snippet: m[0].slice(0, 160) });
      if (externalLinks.length >= 20) break;
    }
  }
  return {
    ok: missing.length === 0 && externalLinks.length === 0,
    missingMembers: missing,
    externalLinks,
    checkedMembers: names.length,
  };
}

function buildBatchExportLedger({ outDir = '', rows = [], generatedAt = new Date().toISOString() } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const okRows = list.filter((r) => r && r.status === 'ok');
  const total = list.length;
  const verified = list.filter((r) => r && r.ok === true).length;
  const packaged = list.filter((r) => r && r.zipExists === true).length;
  return {
    schema: EXPORT_LEDGER_SCHEMA,
    generatedAt,
    outDir,
    totals: { rows: total, evaluated: list.length, packaged, verified, allOk: total > 0 && list.length === total && verified === total },
    rows: list,
  };
}

module.exports = {
  REVIEW_LEDGER_SCHEMA,
  EXPORT_LEDGER_SCHEMA,
  REQUIRED_PACKAGE_MEMBERS,
  normalizeTarget,
  computeRejectImpact,
  rowFingerprint,
  recordValidForRow,
  collectReworkVouchers,
  rejectTargetShots,
  validateReworkVoucher,
  rejectFulfilled,
  resolveReworkVoucher,
  gateState,
  rowReviewState,
  buildReviewAssignment,
  recordReviewDecision,
  buildBatchReviewLedger,
  batchReviewLedgerToCsv,
  auditOfflinePackage,
  buildBatchExportLedger,
};
