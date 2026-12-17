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

function gateState(row, playbook, gate) {
  const records = gateRecordsOf(row, gate.id);
  const rejects = records.filter((r) => r.decision === 'reject');
  const approves = records.filter((r) => r.decision === 'approve');
  const last = records.length ? records[records.length - 1] : null;
  return {
    id: gate.id,
    title: gate.title,
    phase: gate.phase,
    roleId: gate.roleId,
    roleLabel: gate.roleLabel,
    retryLimit: gate.retryLimit,
    rejects: rejects.length,
    approves: approves.length,
    remainingRetries: Math.max(0, gate.retryLimit - rejects.length),
    status: last ? (last.decision === 'reject' ? 'rejected' : 'approved') : 'pending',
    lastDecision: last ? last.decision : '',
    lastReason: last ? String(last.note || '') : '',
    lastReviewer: last ? String(last.reviewer || '') : '',
    lastAt: last ? String(last.createdAt || '') : '',
    lastTarget: last ? String(last.targetNodeId || '') : '',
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
  if (decision === 'reject' && priorRejects.length >= gate.retryLimit) {
    return { ok: false, code: 'MAX_RETRIES', error: `闸门「${gate.title}」已驳回 ${priorRejects.length} 次，达到上限 ${gate.retryLimit} 次；请先完成返工并签字通过，不再接受新的驳回` };
  }
  const complianceStatus = (row.compliance && row.compliance.status) || 'unknown';
  if (decision === 'approve' && (row.status === 'compliance_blocked' || complianceStatus === 'blocked')) {
    return { ok: false, code: 'COMPLIANCE_BLOCKED', error: '合规词库筛查处于阻断状态，不能签字通过；请先按证据改词并通过 strict 复查' };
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
    const approves = gateRecords.filter((r) => r.decision === 'approve');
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
      rejects: rejects.length,
      latestDecision: last ? last.decision : '',
      latestRejectReason: rejects.length ? String(rejects[rejects.length - 1].note || '') : '',
      latestRejectTarget: rejects.length ? String(rejects[rejects.length - 1].targetNodeId || '') : '',
      complianceStatus: (row && row.compliance && row.compliance.status) || '',
      videoSha256: (row && row.videoSha256) || '',
      zipSha256: (row && row.zipSha256) || '',
      records: reviewLog.map((r) => ({
        reviewId: r.reviewId || '', gateId: r.gateId || r.nodeId || '', nodeTitle: r.nodeTitle || '', decision: r.decision || '',
        note: r.note || '', reviewer: r.reviewer || '', reviewerRole: r.reviewerRole || '', attempt: r.attempt || 0, maxRetries: r.maxRetries || 0,
        targetNodeId: r.targetNodeId || '', impactSummary: r.impactSummary || '', outputHash: r.outputHash || '', createdAt: r.createdAt || '',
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
  gateState,
  rowReviewState,
  buildReviewAssignment,
  recordReviewDecision,
  buildBatchReviewLedger,
  batchReviewLedgerToCsv,
  auditOfflinePackage,
  buildBatchExportLedger,
};
