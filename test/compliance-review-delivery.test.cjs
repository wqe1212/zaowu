'use strict';
/**
 * 三大核心垂类审校表 + 岗位角色流 + 驳回理由/重试上限/影响集 + 批量汇总审校账本 + 离线包 100% 校验单测。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const JSZip = require('jszip');

const playbooks = require('../shared/review-playbooks.cjs');
const workflow = require('../shared/review-workflow.cjs');
const complianceGuard = require('../shared/compliance-guard.cjs');
const { exportDeliveryPackage } = require('../electron/services/delivery-package.cjs');
const { reviewLogToCsv } = require('../shared/review-log.cjs');

const REPO = path.resolve(__dirname, '..');
const CLI = path.join(REPO, 'bin', 'zaowu-cli.cjs');

function runCli(args) {
  const r = spawnSync(process.execPath, [CLI, ...args, '--json'], { cwd: REPO, encoding: 'utf8', timeout: 60000, windowsHide: true });
  let json = null;
  try { json = JSON.parse(String(r.stdout || '').trim()); } catch { /* ignore */ }
  return { status: r.status, json, stdout: r.stdout, stderr: r.stderr };
}

function makeRow(overrides = {}) {
  return {
    rowId: 'row-1', runId: 'run-abc', sceneId: 'ecommerce', status: 'ok',
    videoSha256: 'a'.repeat(64), zipSha256: 'b'.repeat(64),
    compliance: { status: 'warn', totalHits: 2 },
    reviewLog: [],
    ...overrides,
  };
}

/** 构造一条完整的返工凭证（用于纯函数层测试；真实路径由 CLI redo 真机脚本覆盖）。 */
function makeVoucherFor(row, rejectRecord, overrides = {}) {
  const base = overrides.beforeVideoSha256 || row.videoSha256 || 'a'.repeat(64);
  const after = overrides.afterVideoSha256 || 'c'.repeat(64);
  let shotNo = overrides.shotNo;
  if (shotNo === undefined) {
    const m = /^shot:(\d)$/.exec(String(rejectRecord.targetNodeId || ''));
    shotNo = m ? Number(m[1]) : 2;
  }
  return {
    rejectReviewId: rejectRecord.reviewId,
    rowId: row.rowId,
    gateId: rejectRecord.gateId || rejectRecord.nodeId,
    gateTitle: rejectRecord.nodeTitle || '',
    playbookId: rejectRecord.playbookId || '',
    roleId: rejectRecord.roleId || '',
    roleLabel: rejectRecord.reviewerRole || '',
    reviewer: rejectRecord.reviewer || '',
    rejectReason: rejectRecord.note || '',
    attempt: rejectRecord.attempt || 1,
    targetNodeId: rejectRecord.targetNodeId || '',
    rejectedAt: rejectRecord.createdAt || '',
    rejectedOutputHash: rejectRecord.outputHash || base,
    shotNo,
    at: '2026-12-17T01:00:00.000Z',
    beforeVideoSha256: base,
    afterVideoSha256: after,
    targetShotChanged: overrides.targetShotChanged !== undefined ? overrides.targetShotChanged : true,
    beforeFrameSha256: overrides.beforeFrameSha256 || '1'.repeat(64),
    afterFrameSha256: overrides.afterFrameSha256 || (overrides.frameUnchanged ? overrides.beforeFrameSha256 || '1'.repeat(64) : '2'.repeat(64)),
    beforeWavSha256: overrides.beforeWavSha256 || '3'.repeat(64),
    afterWavSha256: overrides.afterWavSha256 || (overrides.wavUnchanged ? overrides.beforeWavSha256 || '3'.repeat(64) : '4'.repeat(64)),
  };
}

/** 在审校驳回后用有效返工凭证模拟一条“已返工”的行（成片变为 c×64，redoHistory 留凭证）。 */
function reworkedRow(row, rejectRecord, overrides = {}) {
  const after = overrides.afterVideoSha256 || 'c'.repeat(64);
  const voucher = makeVoucherFor(row, rejectRecord, { ...overrides, afterVideoSha256: after });
  return {
    ...row,
    videoSha256: after,
    redoHistory: [{ shotNo: voucher.shotNo, at: voucher.at, beforeVideoSha256: voucher.beforeVideoSha256, afterVideoSha256: after, voucher }],
  };
}

test('三套核心垂类各自带岗位角色、审校闸门、检查清单与按场景过滤的禁用词', () => {
  const list = playbooks.listReviewPlaybooks();
  assert.deepEqual(list.map((p) => p.id), ['ecommerce', 'knowledge', 'drama']);
  for (const id of playbooks.CORE_SCENES) {
    const pb = playbooks.getReviewPlaybook(id);
    assert.ok(pb, `${id} 审校表存在`);
    assert.ok(pb.roles.length >= 3, `${id} 至少 3 个岗位`);
    assert.ok(pb.gates.length >= 2, `${id} 至少两道审校闸门`);
    assert.ok(pb.forbiddenTerms.length > 0, `${id} 带适用禁用词`);
    assert.equal(pb.forbiddenCount, pb.forbiddenTerms.length);
    for (const gate of pb.gates) {
      assert.ok(pb.roles.some((r) => r.id === gate.roleId), `${id}/${gate.id} 岗位已分派`);
      assert.ok(gate.checklist.length >= 3, `${id}/${gate.id} 有检查清单`);
      assert.equal(gate.retryLimit, 2);
      assert.ok(gate.rejectTargets.includes('film'));
    }
    for (const term of pb.forbiddenTerms) {
      assert.ok(term.word && term.category && ['block', 'warn'].includes(term.level));
      if (term.autoFix) assert.ok(term.suggestion, '仅安全项带替换词');
      else assert.equal(term.suggestion, '', '需证据词条绝不带自动替换词');
    }
    assert.match(pb.disclaimer, /仅为离线词库筛查结果/);
    assert.match(pb.disclaimer, /未命中不代表合规/);
  }
  // 禁用词单一真源且按场景过滤：「第一」只在广告/带货语境生效，知识口播不误伤「第一步」
  const ecom = playbooks.getReviewPlaybook('ecommerce');
  const know = playbooks.getReviewPlaybook('knowledge');
  const drama = playbooks.getReviewPlaybook('drama');
  assert.ok(ecom.forbiddenTerms.some((t) => t.word === '第一'));
  assert.ok(drama.forbiddenTerms.some((t) => t.word === '第一'));
  assert.ok(!know.forbiddenTerms.some((t) => t.word === '第一'));
  assert.ok(know.forbiddenTerms.some((t) => t.word === '国家级'));
  assert.ok(ecom.forbiddenTerms.some((t) => t.word === '国家级' && t.category === 'ad-law'));
  assert.ok(ecom.forbiddenTerms.some((t) => t.word === '根治' && t.category === 'medical'));
  assert.ok(ecom.forbiddenTerms.some((t) => t.word === '保本' && t.category === 'finance'));
  assert.equal(playbooks.getReviewPlaybook('training'), null);
  assert.equal(playbooks.getReviewPlaybook('unknown'), null);
});

test('驳回必须填写理由、岗位必须被分派到该闸门、重试上限 2 次生效', () => {
  const row = makeRow();
  const noReason = workflow.recordReviewDecision(row, { gateId: 'g1_claim_review', decision: 'reject', target: 'shot:2' });
  assert.equal(noReason.ok, false);
  assert.equal(noReason.code, 'REASON_REQUIRED');
  assert.equal(row.reviewLog.length, 0);

  const wrongRole = workflow.recordReviewDecision(row, { gateId: 'g1_claim_review', decision: 'approve', role: '法务' });
  assert.equal(wrongRole.ok, false);
  assert.equal(wrongRole.code, 'ROLE_NOT_ASSIGNED');
  const unknownRole = workflow.recordReviewDecision(row, { gateId: 'g1_claim_review', decision: 'approve', role: '路人甲' });
  assert.equal(unknownRole.ok, false);
  assert.equal(unknownRole.code, 'ROLE_NOT_ASSIGNED');

  const badTarget = workflow.recordReviewDecision(row, { gateId: 'g1_claim_review', decision: 'reject', reason: '第 2 镜卖点无依据', target: 'shot:9' });
  assert.equal(badTarget.ok, false);
  assert.equal(badTarget.code, 'BAD_TARGET');

  // 第一次驳回：自动落到闸门分派岗位「品牌合规负责人」，记录真实影响集（单镜局部）
  const r1 = workflow.recordReviewDecision(row, { gateId: 'g1_claim_review', decision: 'reject', reason: '第 2 镜「销量第一」无销量数据出处，请按证据改写', target: 'shot:2', reviewer: '王合规' });
  assert.equal(r1.ok, true);
  assert.equal(r1.record.decision, 'reject');
  assert.equal(r1.record.reviewerRole, '品牌合规负责人');
  assert.equal(r1.record.gateId, 'g1_claim_review');
  assert.equal(r1.record.playbookId, 'ecommerce');
  assert.equal(r1.record.note.includes('销量第一'), true);
  assert.equal(r1.record.attempt, 1);
  assert.equal(r1.record.maxRetries, 2);
  assert.equal(r1.record.targetNodeId, 'shot:2');
  assert.deepEqual(r1.impact.resetShots, [2]);
  assert.deepEqual(r1.impact.reusedShots, [1, 3, 4, 5, 6]);
  assert.deepEqual(r1.impact.reusedWavs, [1, 3, 4, 5, 6]);
  assert.deepEqual(r1.impact.resetWavs, [2]);
  let current = makeRow({ reviewLog: r1.reviewLog });

  // 同一初审存在未闭环驳回时拒绝新驳回：不落账、不占次数
  const earlyReject = workflow.recordReviewDecision(current, { gateId: 'g1_claim_review', decision: 'reject', reason: '第一轮未返工就再驳回', target: 'shot:3', reviewer: '王合规' });
  assert.equal(earlyReject.ok, false);
  assert.equal(earlyReject.code, 'OPEN_REJECT_PENDING');
  assert.deepEqual(earlyReject.openRejectReviewIds, [r1.record.reviewId]);
  assert.equal(current.reviewLog.length, 1);
  assert.equal(workflow.buildReviewAssignment(current).gates[0].remainingRetries, 1, '被拒的新驳回不占次数');
  // 驳回未返工：不得直接签字通过
  const g1NoRework = workflow.recordReviewDecision(current, { gateId: 'g1_claim_review', decision: 'approve', reviewer: '王合规' });
  assert.equal(g1NoRework.ok, false);
  assert.equal(g1NoRework.code, 'REWORK_REQUIRED');
  const assignedRejected = workflow.buildReviewAssignment(current);
  assert.equal(assignedRejected.reviewState, 'rejected', '第一道闸门仍有未关闭的驳回时不得视为通过');
  assert.equal(assignedRejected.gates.find((g) => g.id === 'g1_claim_review').remainingRetries, 1);
  assert.equal(assignedRejected.gates.find((g) => g.id === 'g1_claim_review').status, 'rejected');
  assert.equal(assignedRejected.gates.find((g) => g.id === 'g2_final_signoff').status, 'pending');

  // 第一轮顺序返工（shot:2，有效凭证 a→c）闭环后，第二次驳回允许；第三次达到上限被拒（且记录数不增加）
  const afterRound1 = reworkedRow(makeRow({ reviewLog: r1.reviewLog }), r1.record, { afterVideoSha256: 'c'.repeat(64) });
  const r2 = workflow.recordReviewDecision(afterRound1, { gateId: 'g1_claim_review', decision: 'reject', reason: '返工后仍保留未证实的排名表述', target: 'film', reviewer: '王合规' });
  assert.equal(r2.ok, true);
  assert.equal(r2.record.attempt, 2);
  assert.equal(r2.record.outputHash, 'c'.repeat(64));
  assert.deepEqual(r2.impact.resetShots, [1, 2, 3, 4, 5, 6]);
  // 第二轮返工（在成片 c×64 上返工 shot:2 → d×64，凭证 2 绑定第二次驳回）
  const voucher2 = makeVoucherFor(afterRound1, r2.record, { shotNo: 2, afterVideoSha256: 'd'.repeat(64) });
  const rework2 = { shotNo: 2, at: voucher2.at, beforeVideoSha256: 'c'.repeat(64), afterVideoSha256: 'd'.repeat(64), voucher: voucher2 };
  current = { ...afterRound1, reviewLog: r2.reviewLog, videoSha256: 'd'.repeat(64), redoHistory: [...afterRound1.redoHistory, rework2] };
  const gateAfter2 = workflow.gateState(current, playbooks.getReviewPlaybook('ecommerce'), playbooks.getReviewPlaybook('ecommerce').gates[0]);
  assert.equal(gateAfter2.rejects, 2);
  assert.equal(gateAfter2.openRejects, 0, '正常两轮顺序返工后两条驳回均闭环（第一条经连续 redo 链延续）');
  assert.equal(gateAfter2.status, 'pending');
  assert.equal(workflow.rowReviewState(current, playbooks.getReviewPlaybook('ecommerce')), 'pending');
  const r3 = workflow.recordReviewDecision(current, { gateId: 'g1_claim_review', decision: 'reject', reason: '第三次', target: 'film', reviewer: '王合规' });
  assert.equal(r3.ok, false);
  assert.equal(r3.code, 'MAX_RETRIES');
  assert.equal(current.reviewLog.length, 2);

  // 另一道闸门（法务终审）有自己的配额与岗位；品牌合规负责人不能替法务终审
  const g2Wrong = workflow.recordReviewDecision(current, { gateId: 'g2_final_signoff', decision: 'approve', role: '品牌合规负责人' });
  assert.equal(g2Wrong.ok, false);
  assert.equal(g2Wrong.code, 'ROLE_NOT_ASSIGNED');
  // 顺序：第一道闸门尚未在当前成片签字通过时，法务终审不得跳序签字
  const g2OutOfOrder = workflow.recordReviewDecision(current, { gateId: 'g2_final_signoff', decision: 'approve', role: '法务', reviewer: '李法务', reason: '依据已补齐，同意终审' });
  assert.equal(g2OutOfOrder.ok, false);
  assert.equal(g2OutOfOrder.code, 'PREVIOUS_GATE_PENDING');
  // 两轮返工闭环后：第一道闸门通过（重复签核被拒），再法务终审通过
  const g1 = workflow.recordReviewDecision(current, { gateId: 'g1_claim_review', decision: 'approve', reviewer: '王合规', reason: '两轮返工后复核通过' });
  assert.equal(g1.ok, true);
  const g1Dup = workflow.recordReviewDecision({ ...current, reviewLog: g1.reviewLog }, { gateId: 'g1_claim_review', decision: 'approve', reviewer: '王合规' });
  assert.equal(g1Dup.ok, false);
  assert.equal(g1Dup.code, 'ALREADY_APPROVED');
  const g2 = workflow.recordReviewDecision({ ...current, reviewLog: g1.reviewLog }, { gateId: 'g2_final_signoff', decision: 'approve', role: '法务', reviewer: '李法务', reason: '依据已补齐，同意终审' });
  assert.equal(g2.ok, true);
  assert.equal(g2.record.reviewerRole, '法务');
  assert.equal(g2.record.decision, 'approve');
  current = { ...current, reviewLog: g2.reviewLog };
  const assigned = workflow.buildReviewAssignment(current);
  assert.equal(assigned.reviewState, 'approved');
  assert.equal(assigned.gates.find((g) => g.id === 'g1_claim_review').status, 'approved');
  assert.equal(assigned.gates.find((g) => g.id === 'g2_final_signoff').status, 'approved');

  // 合规阻断行 / 未出片行不可签字
  const blocked = makeRow({ compliance: { status: 'blocked', totalHits: 3 } });
  const b = workflow.recordReviewDecision(blocked, { gateId: 'g1_claim_review', decision: 'approve' });
  assert.equal(b.ok, false);
  assert.equal(b.code, 'COMPLIANCE_BLOCKED');
  const blockedRow = makeRow({ status: 'compliance_blocked', compliance: { status: 'blocked' } });
  const br = workflow.recordReviewDecision(blockedRow, { gateId: 'g1_claim_review', decision: 'approve' });
  assert.equal(br.ok, false);
  assert.equal(br.code, 'ROW_NOT_READY');
});

test('知识口播与短剧分镜按各自审校表分派岗位，驳回理由落账且岗位错误被拒', () => {
  const knowRow = makeRow({ rowId: 'k-1', sceneId: 'knowledge', compliance: { status: 'pass', totalHits: 0 } });
  const kBadRole = workflow.recordReviewDecision(knowRow, { gateId: 'g1_fact_review', decision: 'approve', role: '品牌合规负责人' });
  assert.equal(kBadRole.ok, false);
  assert.equal(kBadRole.code, 'ROLE_NOT_ASSIGNED');
  const kReject = workflow.recordReviewDecision(knowRow, { gateId: 'g1_fact_review', decision: 'reject', reason: '毛利率 20% 的公式步骤缺失，请补推导', target: 'shot:3', reviewer: '赵核查' });
  assert.equal(kReject.ok, true);
  assert.equal(kReject.record.reviewerRole, '事实核查员');
  assert.equal(kReject.record.gateId, 'g1_fact_review');
  assert.equal(kReject.record.playbookId, 'knowledge');
  assert.deepEqual(kReject.impact.resetShots, [3]);
  let cur = makeRow({ rowId: 'k-1', sceneId: 'knowledge', compliance: { status: 'pass', totalHits: 0 }, reviewLog: kReject.reviewLog });
  // 顺序：事实核查驳回未通过前，教研审校不得跳序签字
  const kApproveOutOfOrder = workflow.recordReviewDecision(cur, { gateId: 'g2_final_signoff', decision: 'approve', role: '教研审校', reviewer: '钱教研' });
  assert.equal(kApproveOutOfOrder.ok, false);
  assert.equal(kApproveOutOfOrder.code, 'PREVIOUS_GATE_PENDING');
  assert.equal(workflow.rowReviewState(cur, playbooks.getReviewPlaybook('knowledge')), 'rejected');
  // 有效返工凭证（目标 shot:3）→ 事实核查通过 → 教研终审通过
  cur = reworkedRow(makeRow({ rowId: 'k-1', sceneId: 'knowledge', compliance: { status: 'pass', totalHits: 0 }, reviewLog: kReject.reviewLog }), kReject.record, { afterVideoSha256: 'c'.repeat(64) });
  const kApprove1 = workflow.recordReviewDecision(cur, { gateId: 'g1_fact_review', decision: 'approve', role: '事实核查员', reviewer: '赵核查' });
  assert.equal(kApprove1.ok, true);
  cur = { ...cur, reviewLog: kApprove1.reviewLog };
  assert.equal(workflow.rowReviewState(cur, playbooks.getReviewPlaybook('knowledge')), 'in_review');
  const kApprove = workflow.recordReviewDecision(cur, { gateId: 'g2_final_signoff', decision: 'approve', role: '教研审校', reviewer: '钱教研' });
  assert.equal(kApprove.ok, true);
  cur = { ...cur, reviewLog: kApprove.reviewLog };
  assert.equal(workflow.rowReviewState(cur, playbooks.getReviewPlaybook('knowledge')), 'approved');

  const dramaRow = makeRow({ rowId: 'd-1', sceneId: 'drama', compliance: { status: 'pass', totalHits: 0 } });
  const dReject = workflow.recordReviewDecision(dramaRow, { gateId: 'g1_content_review', decision: 'reject', reason: '第 4 镜角色 B 的对白字幕归属写反，请核对说话人绑定', target: 'shot:4', role: '内容安全审校' });
  assert.equal(dReject.ok, true);
  assert.equal(dReject.record.reviewerRole, '内容安全审校');
  assert.equal(dReject.record.playbookId, 'drama');
  const dWrong = workflow.recordReviewDecision(dramaRow, { gateId: 'g1_content_review', decision: 'approve', role: '导演' });
  assert.equal(dWrong.ok, false);
  assert.equal(dWrong.code, 'ROLE_NOT_ASSIGNED');
});

test('批量汇总审校账本：逐行逐闸门列出岗位状态、驳回理由与剩余次数，CSV 列数自洽', () => {
  const eRow = makeRow({ rowId: 'e-1', sceneId: 'ecommerce' });
  const eA1 = workflow.recordReviewDecision(eRow, { gateId: 'g1_claim_review', decision: 'approve', reviewer: '王合规' });
  let eCur = makeRow({ rowId: 'e-1', sceneId: 'ecommerce', reviewLog: eA1.reviewLog });
  const eA2 = workflow.recordReviewDecision(eCur, { gateId: 'g2_final_signoff', decision: 'approve', reviewer: '李法务' });
  const eFinal = makeRow({ rowId: 'e-1', sceneId: 'ecommerce', reviewLog: eA2.reviewLog });

  const kRow = makeRow({ rowId: 'k-1', sceneId: 'knowledge' }); // 待审
  const dRow = makeRow({ rowId: 'd-1', sceneId: 'drama' });
  const dR = workflow.recordReviewDecision(dRow, { gateId: 'g1_content_review', decision: 'reject', reason: '第 5 镜含诱导站外交易表述', target: 'shot:5', reviewer: '孙安全' });
  const dCur = makeRow({ rowId: 'd-1', sceneId: 'drama', reviewLog: dR.reviewLog });

  const ledger = workflow.buildBatchReviewLedger({ rows: [eFinal, kRow, dCur], csvPath: 'rows.csv', outDir: 'out' });
  assert.equal(ledger.schema, 'zaowu-batch-review-ledger-v1');
  assert.equal(ledger.totals.rows, 3);
  assert.equal(ledger.totals.approvedRows, 1);
  assert.equal(ledger.totals.pendingRows, 1);
  assert.equal(ledger.totals.rejectedRows, 1);
  assert.equal(ledger.totals.rejects, 1);
  assert.equal(ledger.totals.approves, 2);
  assert.ok(ledger.totals.byRole.some((r) => r.role === '法务' && r.approves === 1));
  assert.ok(ledger.totals.byRole.some((r) => r.role === '内容安全审校' && r.rejects === 1));

  const eEntry = ledger.entries.find((e) => e.rowId === 'e-1');
  assert.equal(eEntry.reviewState, 'approved');
  assert.equal(eEntry.gates.every((g) => g.status === 'approved'), true);
  const kEntry = ledger.entries.find((e) => e.rowId === 'k-1');
  assert.equal(kEntry.reviewState, 'pending');
  assert.equal(kEntry.gates.find((g) => g.id === 'g1_fact_review').roleLabel, '事实核查员');
  const dEntry = ledger.entries.find((e) => e.rowId === 'd-1');
  assert.equal(dEntry.reviewState, 'rejected');
  assert.equal(dEntry.latestRejectReason, '第 5 镜含诱导站外交易表述');
  assert.equal(dEntry.latestRejectTarget, 'shot:5');
  assert.equal(dEntry.gates.find((g) => g.id === 'g1_content_review').remainingRetries, 1);

  const csv = workflow.batchReviewLedgerToCsv(ledger);
  const lines = csv.trim().split(/\r?\n/);
  // 表头 + 电商 2 闸门各 1 行通过 + 知识 2 闸门待审 + 短剧 2 闸门（g1 驳回 1 行 + g2 待审 1 行）
  assert.equal(lines.length, 1 + 2 + 2 + 2);
  const headerCols = lines[0].split(',').length;
  for (const line of lines.slice(1)) assert.equal(line.split(',').length, headerCols, 'CSV 每行列数一致');
  assert.match(csv, /事实核查员/);
  assert.match(csv, /第 5 镜含诱导站外交易表述/);
  assert.match(csv, /pending/);

  // 复用既有 review-log 记录也兼容 CSV 导出
  const legacyCsv = reviewLogToCsv(dCur.reviewLog);
  assert.match(legacyCsv, /reject/);
});

test('离线验收包审计：必需成员齐全、零外部资源加载；缺件或外链均判失败', () => {
  const full = [
    'README.md', 'acceptance-report.html', 'checksums.txt', 'compliance-report.json', 'cost-report.csv',
    'review-log.json', 'review-log.csv', 'sop/product-launch-ad-loop.v1.sop.json',
    'final/video-1080p.mp4', 'final/shot-01.png',
  ];
  const cleanTexts = {
    'acceptance-report.html': '<!doctype html><html><head><style>body{font-family:sans-serif}</style></head><body><a href="README.md">说明</a><p>离线验收</p></body></html>',
    'README.md': '# 离线交付包\n纯文本说明，无外链资源。',
  };
  const ok = workflow.auditOfflinePackage({ fileNames: full, texts: cleanTexts });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.missingMembers, []);
  assert.deepEqual(ok.externalLinks, []);

  const missing = workflow.auditOfflinePackage({ fileNames: full.filter((n) => n !== 'review-log.json' && n !== 'final/video-1080p.mp4'), texts: cleanTexts });
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missingMembers.map((m) => m.key).sort(), ['finalVideo', 'reviewLogJson']);

  const withLink = workflow.auditOfflinePackage({ fileNames: full, texts: { ...cleanTexts, 'acceptance-report.html': cleanTexts['acceptance-report.html'] + '<img src="https://cdn.example.com/logo.png">' } });
  assert.equal(withLink.ok, false);
  assert.equal(withLink.externalLinks.length, 1);
  const plainMention = workflow.auditOfflinePackage({ fileNames: full, texts: { ...cleanTexts, 'README.md': '文档里提到 https://example.com 仅作文字说明，不作为资源加载' } });
  assert.equal(plainMention.ok, true, '纯文本提及网址不算外部资源加载');
});

test('真导出离线包：必需成员齐全、checksums 100% 校验、零外链、驳回理由随包落盘，且全程 0 网络请求', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-review-pkg-'));
  const outDir = path.join(dir, 'deliveries');
  try {
    const videoPath = path.join(dir, 'video-1080p.mp4');
    fs.writeFileSync(videoPath, Buffer.from('fake-1080p-mp4-bytes-for-offline-package-test'));
    const row = makeRow({ rowId: 'pkg-1' });
    const rej = workflow.recordReviewDecision(row, { gateId: 'g1_claim_review', decision: 'reject', reason: '第 2 镜「全网最低」无价格依据，请删除', target: 'shot:2', reviewer: '王合规' });
    assert.equal(rej.ok, true);
    // 驳回后必须先有有效返工凭证（目标 shot:2、成片变化、目标镜实际重做）再签字通过
    const app = workflow.recordReviewDecision(reworkedRow(makeRow({ rowId: 'pkg-1', reviewLog: rej.reviewLog }), rej.record, { afterVideoSha256: 'c'.repeat(64) }), { gateId: 'g1_claim_review', decision: 'approve', reviewer: '王合规', reason: '已删除极限词并复核通过' });
    assert.equal(app.ok, true);
    const compliance = complianceGuard.checkCompliance({
      sceneId: 'ecommerce',
      inputs: { brand: '青禾', title: '温和护理套装', spec: '350ml', lines: ['换季干燥，换一套温和护理。', '早晚都安心。', '清爽不黏腻。', '日常护理刚刚好。', '轻拍吸收。', '按需选择。'] },
      mode: 'warn',
    });
    const sop = { schemaVersion: '1.0', meta: { id: 'product-launch-ad-loop', name: '审校演示', version: '1.0.0' }, inputs: [], nodes: [{ id: 'n1', title: '输入', kind: 'input', slot: 'none' }], edges: [] };

    // 拦截并统计任何外部网络请求
    const http = require('http'); const https = require('https');
    const origHttp = http.request; const origHttps = https.request; const origFetch = global.fetch;
    let netCalls = 0;
    http.request = (...args) => { netCalls += 1; return origHttp.apply(http, args); };
    https.request = (...args) => { netCalls += 1; return origHttps.apply(https, args); };
    global.fetch = (...args) => { netCalls += 1; return origFetch(...args); };
    let res;
    try {
      res = await exportDeliveryPackage({
        projectTitle: '审校与离线包测试',
        sop, sopVersion: 1,
        reviewLog: app.reviewLog,
        artifacts: [{ path: videoPath, name: 'video-1080p.mp4', kind: 'video' }],
        costRows: [],
        outDir,
        createdAt: '2026-12-17T00:00:00.000Z',
        complianceReport: compliance,
      });
    } finally {
      http.request = origHttp; https.request = origHttps; global.fetch = origFetch;
    }
    assert.equal(res.ok, true);
    assert.equal(netCalls, 0, '审校落账与交付包导出全程不得访问外部网络');

    const zip = await JSZip.loadAsync(fs.readFileSync(res.zipPath));
    const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
    const texts = {};
    for (const n of ['acceptance-report.html', 'README.md']) if (zip.file(n)) texts[n] = await zip.file(n).async('string');
    const audit = workflow.auditOfflinePackage({ fileNames: names, texts });
    assert.equal(audit.ok, true, `离线包审计应通过：${JSON.stringify(audit)}`);

    // checksums.txt 覆盖除自身外 100% 成员，且全部哈希一致
    const checksumText = await zip.file('checksums.txt').async('string');
    const crypto = require('crypto');
    const checked = [];
    for (const line of checksumText.trim().split(/\r?\n/)) {
      const m = /^([a-f0-9]{64})  (.+)$/.exec(line);
      assert.ok(m, 'checksums 行格式正确');
      checked.push(m[2]);
      const buf = await zip.file(m[2]).async('nodebuffer');
      assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), m[1]);
    }
    const allExceptSums = names.filter((n) => n !== 'checksums.txt');
    assert.deepEqual(checked.slice().sort(), allExceptSums.slice().sort(), 'checksums 覆盖 100% 成员');
    assert.ok(names.includes('compliance-report.json'));
    assert.ok(names.includes('review-log.json'));
    assert.ok(names.includes('cost-report.csv'));
    assert.match(names.find((n) => /^sop\/.+\.sop\.json$/.test(n)) || '', /^sop\//);

    const rl = JSON.parse(await zip.file('review-log.json').async('string'));
    assert.equal(rl.length, 2);
    assert.equal(rl[0].decision, 'reject');
    assert.equal(rl[0].note, '第 2 镜「全网最低」无价格依据，请删除');
    assert.equal(rl[0].reviewerRole, '品牌合规负责人');
    assert.equal(rl[0].gateId, 'g1_claim_review');
    assert.deepEqual(rl[0].impact.resetShots, [2]);
    const comp = JSON.parse(await zip.file('compliance-report.json').async('string'));
    assert.equal(comp.screeningOnly, true);
    assert.ok(Array.isArray(comp.hits));

    // 用真实导出的离线包跑 CLI export-batch（子进程）→ 100% 校验通过并落 batch-export-ledger.json
    const ledgerDir = path.join(dir, 'batch');
    fs.mkdirSync(ledgerDir, { recursive: true });
    fs.writeFileSync(path.join(ledgerDir, 'batch-ledger.json'), JSON.stringify({
      schema: 'zaowu-batch-ledger-v1', rows: [{ rowId: 'pkg-1', sceneId: 'ecommerce', status: 'ok', zipPath: res.zipPath, zipSha256: res.zipSha256, compliance: compliance, reviewLog: app.reviewLog }],
    }, null, 2));
    const eb = runCli(['export-batch', '--out', ledgerDir]);
    assert.equal(eb.status, 0, `export-batch 应通过：${eb.stdout} ${eb.stderr}`);
    assert.equal(eb.json.ok, true);
    assert.equal(eb.json.totals.rows, 1);
    assert.equal(eb.json.totals.verified, 1);
    assert.equal(eb.json.totals.allOk, true);
    assert.equal(eb.json.rows[0].verify.ok, true);
    assert.equal(eb.json.rows[0].audit.ok, true);
    assert.equal(eb.json.rows[0].compliance.parsed, true);
    assert.equal(fs.existsSync(path.join(ledgerDir, 'batch-export-ledger.json')), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI：审校表可查；无理由/错岗位驳回被拒且不写账；有效驳回与通过落账；批量汇总账本输出', () => {
  const help = runCli(['review-playbooks', '--scene', 'ecommerce']);
  assert.equal(help.status, 0);
  assert.equal(help.json.playbook.id, 'ecommerce');
  assert.ok(help.json.playbook.forbiddenTerms.some((t) => t.word === '国家级'));
  assert.ok(help.json.playbook.gates.some((g) => g.id === 'g1_claim_review' && g.roleLabel === '品牌合规负责人'));
  const list = runCli(['review-playbooks']);
  assert.equal(list.json.playbooks.length, 3);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-review-cli-'));
  try {
    const row = makeRow({ rowId: 'row-1', sceneId: 'ecommerce' });
    fs.writeFileSync(path.join(dir, 'batch-ledger.json'), JSON.stringify({ schema: 'zaowu-batch-ledger-v1', csvPath: '', rows: [row] }, null, 2));
    const ledgerBefore = fs.readFileSync(path.join(dir, 'batch-ledger.json'), 'utf8');

    const noReason = runCli(['review', '--out', dir, '--row', 'row-1', '--gate', 'g1_claim_review', '--decision', 'reject', '--target', 'shot:2']);
    assert.equal(noReason.status, 2);
    assert.equal(noReason.json.code, 'REASON_REQUIRED');
    assert.equal(fs.readFileSync(path.join(dir, 'batch-ledger.json'), 'utf8'), ledgerBefore, '被拒的驳回不得改写账本');
    assert.equal(fs.existsSync(path.join(dir, 'batch-review-ledger.json')), false);

    const wrongRole = runCli(['review', '--out', dir, '--row', 'row-1', '--gate', 'g1_claim_review', '--decision', 'approve', '--role', '法务']);
    assert.equal(wrongRole.status, 2);
    assert.equal(wrongRole.json.code, 'ROLE_NOT_ASSIGNED');

    const rej = runCli(['review', '--out', dir, '--row', 'row-1', '--gate', 'g1_claim_review', '--decision', 'reject', '--reason', '第 2 镜「销量第一」无出处，请按证据手改', '--target', 'shot:2', '--reviewer', '王合规']);
    assert.equal(rej.status, 0, rej.stderr);
    assert.equal(rej.json.decision, 'reject');
    assert.equal(rej.json.record.reviewerRole, '品牌合规负责人');
    assert.deepEqual(rej.json.impact.resetShots, [2]);
    assert.equal(fs.existsSync(rej.json.reviewLogPath), true, '行级 review-log.json 已落盘');
    assert.equal(JSON.parse(fs.readFileSync(rej.json.reviewLogPath, 'utf8')).length, 1);
    assert.equal(fs.existsSync(path.join(dir, 'batch-review-ledger.json')), true);
    assert.equal(fs.existsSync(path.join(dir, 'batch-review-ledger.csv')), true);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'batch-ledger.json'), 'utf8'));
    assert.equal(saved.rows[0].reviewLog.length, 1);
    assert.equal(saved.rows[0].reviewLog[0].note, '第 2 镜「销量第一」无出处，请按证据手改');
    assert.equal(saved.reviewLedger.length, 1);

    // 第一次驳回未闭环时，同一初审再次驳回被拒（OPEN_REJECT_PENDING，不落账、不占次数）
    const ledgerFile = path.join(dir, 'batch-ledger.json');
    const beforeEarly = fs.readFileSync(ledgerFile, 'utf8');
    const earlySecond = runCli(['review', '--out', dir, '--row', 'row-1', '--gate', 'g1_claim_review', '--decision', 'reject', '--reason', '第一轮未返工就再驳回', '--target', 'shot:3']);
    assert.equal(earlySecond.status, 2);
    assert.equal(earlySecond.json.code, 'OPEN_REJECT_PENDING');
    assert.deepEqual(earlySecond.json.openRejectReviewIds, [rej.json.record.reviewId]);
    assert.equal(fs.readFileSync(ledgerFile, 'utf8'), beforeEarly, '被拒的新驳回不得改写账本');
    // 负例：只把成片指纹从 a×64 改成 c×64、不给任何返工凭证 → 仍不得签字
    const led0 = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
    led0.rows[0].videoSha256 = 'c'.repeat(64);
    fs.writeFileSync(ledgerFile, JSON.stringify(led0, null, 2));
    const fpOnly = runCli(['review', '--out', dir, '--row', 'row-1', '--gate', 'g1_claim_review', '--decision', 'approve', '--reviewer', '王合规']);
    assert.equal(fpOnly.status, 2);
    assert.equal(fpOnly.json.code, 'REWORK_REQUIRED');
    assert.ok(Array.isArray(fpOnly.json.problems) && fpOnly.json.problems.length > 0);
    const afterFpLedger = runCli(['batch-ledger', '--out', dir]);
    assert.equal(afterFpLedger.json.entries[0].reviewState, 'rejected');
    assert.equal(afterFpLedger.json.entries[0].gates.find((g) => g.id === 'g1_claim_review').status, 'rejected');
    assert.equal(afterFpLedger.json.totals.approvedRows, 0);
    // 第一轮返工闭环（shot:2；凭证 1 绑定第一次驳回，成片 a→c）
    const voucher1 = makeVoucherFor(makeRow({ rowId: 'row-1' }), rej.json.record, { shotNo: 2, afterVideoSha256: 'c'.repeat(64) });
    led0.rows[0].redoHistory = [{ at: voucher1.at, shotNo: 2, beforeVideoSha256: 'a'.repeat(64), afterVideoSha256: 'c'.repeat(64), voucher: voucher1 }];
    fs.writeFileSync(ledgerFile, JSON.stringify(led0, null, 2));
    const ledAfter1 = runCli(['batch-ledger', '--out', dir]);
    assert.equal(ledAfter1.json.entries[0].gates.find((g) => g.id === 'g1_claim_review').status, 'pending');
    // 第一道闸门尚未在当前成片签字通过：法务终审不得跳序
    const g2Early = runCli(['review', '--out', dir, '--row', 'row-1', '--gate', 'g2_final_signoff', '--decision', 'approve', '--role', '法务', '--reviewer', '李法务']);
    assert.equal(g2Early.status, 2);
    assert.equal(g2Early.json.code, 'PREVIOUS_GATE_PENDING');
    // 第一轮闭环后才允许第二次驳回（attempt 2，target film，成片 c）；第三次达到上限被拒（不占次数）
    const second = runCli(['review', '--out', dir, '--row', 'row-1', '--gate', 'g1_claim_review', '--decision', 'reject', '--reason', '返工后仍有未证实排名', '--target', 'film']);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.json.record.attempt, 2);
    // 第二次驳回未闭环时再驳回：仍先拦截为 OPEN_REJECT_PENDING（不落账、不占次数）
    const thirdEarly = runCli(['review', '--out', dir, '--row', 'row-1', '--gate', 'g1_claim_review', '--decision', 'reject', '--reason', '第三次驳回', '--target', 'film']);
    assert.equal(thirdEarly.status, 2);
    assert.equal(thirdEarly.json.code, 'OPEN_REJECT_PENDING');
    // 第二轮返工（在成片 c×64 上返工 shot:2 → d×64，凭证 2 绑定第二次驳回）→ 正常两轮顺序返工不锁死
    const voucher2 = makeVoucherFor(makeRow({ rowId: 'row-1', videoSha256: 'c'.repeat(64) }), second.json.record, { shotNo: 2, afterVideoSha256: 'd'.repeat(64), beforeVideoSha256: 'c'.repeat(64) });
    const led2 = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
    led2.rows[0].videoSha256 = 'd'.repeat(64);
    led2.rows[0].redoHistory = [...led2.rows[0].redoHistory, { at: voucher2.at, shotNo: 2, beforeVideoSha256: 'c'.repeat(64), afterVideoSha256: 'd'.repeat(64), voucher: voucher2 }];
    fs.writeFileSync(ledgerFile, JSON.stringify(led2, null, 2));
    const ledAfter2 = runCli(['batch-ledger', '--out', dir]);
    assert.equal(ledAfter2.json.entries[0].reviewState, 'pending');
    const g1After2 = ledAfter2.json.entries[0].gates.find((g) => g.id === 'g1_claim_review');
    assert.equal(g1After2.status, 'pending');
    assert.equal(g1After2.openRejects, 0);
    assert.equal(ledAfter2.json.entries[0].reworkVouchers.length, 2);
    // 两轮均已闭环后第三次驳回 → MAX_RETRIES（不落账、不改账）
    const beforeThird = fs.readFileSync(ledgerFile, 'utf8');
    const third = runCli(['review', '--out', dir, '--row', 'row-1', '--gate', 'g1_claim_review', '--decision', 'reject', '--reason', '第三次驳回', '--target', 'film']);
    assert.equal(third.status, 2);
    assert.equal(third.json.code, 'MAX_RETRIES');
    assert.equal(fs.readFileSync(ledgerFile, 'utf8'), beforeThird);
    const approve = runCli(['review', '--out', dir, '--row', 'row-1', '--gate', 'g1_claim_review', '--decision', 'approve', '--reviewer', '王合规', '--reason', '已按依据更正']);
    assert.equal(approve.status, 0, approve.stderr);
    assert.equal(approve.json.decision, 'approve');
    assert.equal(approve.json.reviewState, 'in_review');
    const g2 = runCli(['review', '--out', dir, '--row', 'row-1', '--gate', 'g2_final_signoff', '--decision', 'approve', '--role', '法务', '--reviewer', '李法务']);
    assert.equal(g2.status, 0, g2.stderr);
    assert.equal(g2.json.reviewState, 'approved');

    const ledger = runCli(['batch-ledger', '--out', dir]);
    assert.equal(ledger.status, 0, ledger.stderr);
    assert.equal(ledger.json.totals.rows, 1);
    assert.equal(ledger.json.totals.approvedRows, 1);
    assert.equal(ledger.json.totals.rejects, 2);
    assert.equal(ledger.json.totals.approves, 2);
    assert.equal(ledger.json.entries[0].latestRejectReason, '返工后仍有未证实排名');
    assert.equal(ledger.json.entries[0].gates.find((g) => g.id === 'g1_claim_review').remainingRetries, 0);
    const csv = fs.readFileSync(path.join(dir, 'batch-review-ledger.csv'), 'utf8');
    assert.match(csv, /法务/);
    assert.match(csv, /返工后仍有未证实排名/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('审校顺序：必须按闸门顺序逐道签字，前序未通过不得跳序，同版成片不得重复签核', () => {
  const pb = playbooks.getReviewPlaybook('ecommerce');
  const row = makeRow({ compliance: { status: 'pass', totalHits: 0 } });
  // 首道闸门未通过 → 法务终审既不能通过也不能驳回（跳序）
  for (const decision of ['approve', 'reject']) {
    const early = workflow.recordReviewDecision(row, { gateId: 'g2_final_signoff', decision, role: '法务', reviewer: '李法务', reason: decision === 'reject' ? '跳序驳回' : '' });
    assert.equal(early.ok, false);
    assert.equal(early.code, 'PREVIOUS_GATE_PENDING');
  }
  assert.equal(row.reviewLog.length, 0);
  // g1 通过 → g2 驳回 → 同版本的 g1 签核仍有效；返工后 g1 旧签失效，g2 才能再审
  const a1 = workflow.recordReviewDecision(row, { gateId: 'g1_claim_review', decision: 'approve', reviewer: '王合规' });
  assert.equal(a1.ok, true);
  const dup = workflow.recordReviewDecision(makeRow({ reviewLog: a1.reviewLog, compliance: { status: 'pass', totalHits: 0 } }), { gateId: 'g1_claim_review', decision: 'reject', reason: '同一版本想改判', target: 'shot:2', reviewer: '王合规' });
  assert.equal(dup.ok, false);
  assert.equal(dup.code, 'ALREADY_APPROVED');
  const r2 = workflow.recordReviewDecision(makeRow({ reviewLog: a1.reviewLog, compliance: { status: 'pass', totalHits: 0 } }), { gateId: 'g2_final_signoff', decision: 'reject', reason: '字幕归属需核对', target: 'film', role: '法务', reviewer: '李法务' });
  assert.equal(r2.ok, true);
  const afterG2Reject = makeRow({ reviewLog: r2.reviewLog, compliance: { status: 'pass', totalHits: 0 } });
  const st1 = workflow.gateState(afterG2Reject, pb, pb.gates[0]);
  const st2 = workflow.gateState(afterG2Reject, pb, pb.gates[1]);
  assert.equal(st1.status, 'approved', 'g2 驳回不影响同版本的 g1 签核');
  assert.equal(st2.status, 'rejected');
  assert.equal(workflow.rowReviewState(afterG2Reject, pb), 'rejected');
});

test('驳回后返工凭证：redo 绑定未闭环岗位驳回 reviewId 与目标镜头，闭环后不可复用，账本可追溯', () => {
  const row = makeRow({ compliance: { status: 'pass', totalHits: 0 } });
  const noPlaybookRow = makeRow({ sceneId: 'training' });
  assert.equal(workflow.resolveReworkVoucher(noPlaybookRow).voucher, null, '无审校表场景不绑岗位凭证');
  assert.equal(workflow.resolveReworkVoucher(row).voucher, null, '无驳回时不伪造凭证');

  const rej = workflow.recordReviewDecision(row, { gateId: 'g1_claim_review', decision: 'reject', reason: '第 2 镜「销量第一」无出处，请按证据手改', target: 'shot:2', reviewer: '王合规' });
  assert.equal(rej.ok, true);
  const rejId = rej.record.reviewId;
  assert.match(rejId, /^rej_/);
  const rowRejected = makeRow({ reviewLog: rej.reviewLog, compliance: { status: 'pass', totalHits: 0 } });
  // 自动绑定最新未闭环岗位驳回（按目标镜头 shot:2 才绑定）
  const auto = workflow.resolveReworkVoucher(rowRejected, { shotNo: 2 });
  assert.equal(auto.ok, true);
  assert.equal(auto.voucher.rejectReviewId, rejId);
  assert.equal(auto.voucher.rowId, 'row-1');
  assert.equal(auto.voucher.gateId, 'g1_claim_review');
  assert.equal(auto.voucher.rejectReason, '第 2 镜「销量第一」无出处，请按证据手改');
  assert.equal(auto.voucher.targetNodeId, 'shot:2');
  assert.equal(auto.voucher.attempt, 1);
  assert.equal(auto.voucher.rejectedOutputHash, 'a'.repeat(64));
  // 显式引用不存在的驳回记录 → 拒绝；引用正确但镜头不是驳回目标 → REWORK_TARGET_MISMATCH
  const missing = workflow.resolveReworkVoucher(rowRejected, { rejectId: 'rej_not_exist', shotNo: 2 });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'REJECT_NOT_FOUND');
  const wrongTarget = workflow.resolveReworkVoucher(rowRejected, { rejectId: rejId, shotNo: 3 });
  assert.equal(wrongTarget.ok, false);
  assert.equal(wrongTarget.code, 'REWORK_TARGET_MISMATCH');
  assert.equal(workflow.resolveReworkVoucher(rowRejected, { shotNo: 3 }).voucher, null, '改其他镜不自动绑定该驳回');

  // 仅改视频指纹、没有返工凭证：驳回仍未闭环
  const fpOnly = makeRow({ reviewLog: rej.reviewLog, videoSha256: 'c'.repeat(64), compliance: { status: 'pass', totalHits: 0 } });
  assert.equal(workflow.rowReviewState(fpOnly, playbooks.getReviewPlaybook('ecommerce')), 'rejected', '仅成片指纹变化不算返工');
  assert.equal(workflow.recordReviewDecision(fpOnly, { gateId: 'g1_claim_review', decision: 'approve', reviewer: '王合规' }).code, 'REWORK_REQUIRED');

  // 模拟 redo 完成：成片 a→c + 完整返工凭证（含行、目标、实际重做的目标镜画面/配音指纹）
  const voucher = { ...auto.voucher, shotNo: 2, at: '2026-12-17T01:00:00.000Z', beforeVideoSha256: 'a'.repeat(64), afterVideoSha256: 'c'.repeat(64), targetShotChanged: true, beforeFrameSha256: '1'.repeat(64), afterFrameSha256: '2'.repeat(64), beforeWavSha256: '3'.repeat(64), afterWavSha256: '4'.repeat(64) };
  const rowReworked = makeRow({ reviewLog: rej.reviewLog, videoSha256: 'c'.repeat(64), redoHistory: [{ shotNo: 2, beforeVideoSha256: 'a'.repeat(64), afterVideoSha256: 'c'.repeat(64), voucher }], compliance: { status: 'pass', totalHits: 0 } });
  const gateReworked = workflow.gateState(rowReworked, playbooks.getReviewPlaybook('ecommerce'), playbooks.getReviewPlaybook('ecommerce').gates[0]);
  assert.equal(gateReworked.status, 'pending', '有效凭证闭环后回到待复审');
  assert.equal(gateReworked.reworkPending, false);
  assert.equal(gateReworked.rejectClosed, true);
  assert.equal(gateReworked.rejectsWithRework[0].fulfilled, true);
  assert.equal(gateReworked.rejectsWithRework[0].via, 'voucher');
  // 闭环后不可再次作为凭证
  const again = workflow.resolveReworkVoucher(rowReworked, { rejectId: rejId, shotNo: 2 });
  assert.equal(again.ok, false);
  assert.equal(again.code, 'REJECT_ALREADY_FULFILLED');
  assert.equal(workflow.resolveReworkVoucher(rowReworked, { shotNo: 2 }).voucher, null, '已闭环驳回不再自动匹配');
  // 账本保留返工凭证并可追溯（含行/目标/镜头/产物哈希）
  const ledger = workflow.buildBatchReviewLedger({ rows: [rowReworked], csvPath: 'rows.csv', outDir: 'out' });
  const entry = ledger.entries[0];
  assert.equal(entry.reworkVouchers.length, 1);
  assert.equal(entry.reworkVouchers[0].rejectReviewId, rejId);
  assert.equal(entry.reworkVouchers[0].rowId, 'row-1');
  assert.equal(entry.reworkVouchers[0].targetNodeId, 'shot:2');
  assert.equal(entry.reworkVouchers[0].shotNo, 2);
  assert.equal(entry.reworkVouchers[0].beforeVideoSha256, 'a'.repeat(64));
  assert.equal(entry.reworkVouchers[0].afterVideoSha256, 'c'.repeat(64));
  assert.equal(entry.reworkVouchers[0].targetShotChanged, true);
  assert.equal(entry.reviewState, 'pending', '返工后待复审');
  const gate = entry.gates.find((g) => g.id === 'g1_claim_review');
  assert.equal(gate.rejectsWithRework.length, 1);
  assert.equal(gate.rejectsWithRework[0].reviewId, rejId);
  assert.equal(gate.rejectsWithRework[0].fulfilled, true);
  assert.equal(gate.rejectsWithRework[0].via, 'voucher');
  assert.equal(gate.rejectsWithRework[0].voucher.shotNo, 2);
  // 流程记录上的 voucher 也计入凭证（归并去重后再补全缺失字段）
  const flowVoucher = { ...auto.voucher, shotNo: 2, at: '2026-12-17T01:00:00.000Z' };
  const flowRecord = { reviewId: 'rev_flow_1', nodeId: 'n4_visual', decision: 'reject', note: '返工', reviewer: '一屏导演台', reviewerRole: '单镜重做', outputHash: 'c'.repeat(64), createdAt: '2026-12-17T01:00:01.000Z', voucher: flowVoucher };
  const withFlow = makeRow({ reviewLog: [...rej.reviewLog, flowRecord], videoSha256: 'c'.repeat(64), redoHistory: [{ shotNo: 2, at: voucher.at, beforeVideoSha256: 'a'.repeat(64), afterVideoSha256: 'c'.repeat(64), voucher }], compliance: { status: 'pass', totalHits: 0 } });
  const merged = workflow.collectReworkVouchers(withFlow).filter((v) => v.rejectReviewId === rejId);
  assert.equal(merged.length, 1, '同一凭证不重复计数');
  assert.equal(merged[0].afterVideoSha256, 'c'.repeat(64), '流程记录缺的产物字段由 redoHistory 凭证补齐');
  assert.equal(workflow.rowReviewState(withFlow, playbooks.getReviewPlaybook('ecommerce')), 'pending');
});

test('返工凭证严格校验负例：仅改指纹、改其他镜、旧凭证、无变化返工、伪造字段均不得闭环或放行', () => {
  const pb = playbooks.getReviewPlaybook('ecommerce');
  const base = makeRow({ rowId: 'row-9', compliance: { status: 'pass', totalHits: 0 } });
  const rej = workflow.recordReviewDecision(base, { gateId: 'g1_claim_review', decision: 'reject', reason: '第 2 镜极限词需按证据改写', target: 'shot:2', reviewer: '王合规' });
  assert.equal(rej.ok, true);
  const rejRec = rej.record;
  const rowRejected = makeRow({ rowId: 'row-9', reviewLog: rej.reviewLog, compliance: { status: 'pass', totalHits: 0 } });

  // 1) 退修复现：保留 reviewLog，只把 videoSha256 从 a×64 改成 b×64，不提供任何凭证 → g1/g2 均不得通过
  const fpOnly = makeRow({ rowId: 'row-9', reviewLog: rej.reviewLog, videoSha256: 'b'.repeat(64), compliance: { status: 'pass', totalHits: 0 } });
  assert.equal(workflow.rowReviewState(fpOnly, pb), 'rejected');
  const g1Fp = workflow.gateState(fpOnly, pb, pb.gates[0]);
  assert.equal(g1Fp.status, 'rejected');
  assert.equal(g1Fp.reworkPending, true);
  assert.equal(g1Fp.rejectClosed, false);
  assert.equal(g1Fp.rejectsWithRework[0].fulfilled, false);
  assert.ok(g1Fp.rejectsWithRework[0].problems.length > 0);
  const aFp = workflow.recordReviewDecision(fpOnly, { gateId: 'g1_claim_review', decision: 'approve', reviewer: '王合规' });
  assert.equal(aFp.ok, false);
  assert.equal(aFp.code, 'REWORK_REQUIRED');
  assert.ok(Array.isArray(aFp.problems) && aFp.problems.length > 0);
  const g2Fp = workflow.recordReviewDecision(fpOnly, { gateId: 'g2_final_signoff', decision: 'approve', role: '法务', reviewer: '李法务' });
  assert.equal(g2Fp.ok, false);
  assert.equal(g2Fp.code, 'PREVIOUS_GATE_PENDING');
  const ledFp = workflow.buildBatchReviewLedger({ rows: [fpOnly], csvPath: 'r.csv', outDir: 'o' });
  assert.equal(ledFp.totals.approvedRows, 0);
  assert.equal(ledFp.totals.approves, 0);
  assert.equal(ledFp.totals.rejectedRows, 1);
  assert.equal(ledFp.entries[0].gates.find((g) => g.id === 'g1_claim_review').status, 'rejected');

  // 2) 改其他镜：显式引用 → REWORK_TARGET_MISMATCH；自动绑定 → null；改 shot:3 的凭证对 shot:2 驳回无效
  const wrongExplicit = workflow.resolveReworkVoucher(rowRejected, { rejectId: rejRec.reviewId, shotNo: 3 });
  assert.equal(wrongExplicit.ok, false);
  assert.equal(wrongExplicit.code, 'REWORK_TARGET_MISMATCH');
  const wrongAuto = workflow.resolveReworkVoucher(rowRejected, { shotNo: 3 });
  assert.equal(wrongAuto.ok, true);
  assert.equal(wrongAuto.voucher, null);
  const otherShotVoucher = makeVoucherFor(rowRejected, rejRec, { shotNo: 3, afterVideoSha256: 'b'.repeat(64) });
  const otherShotRow = makeRow({ rowId: 'row-9', reviewLog: rej.reviewLog, videoSha256: 'b'.repeat(64), redoHistory: [{ shotNo: 3, at: otherShotVoucher.at, beforeVideoSha256: 'a'.repeat(64), afterVideoSha256: 'b'.repeat(64), voucher: otherShotVoucher }], compliance: { status: 'pass', totalHits: 0 } });
  const otherCheck = workflow.validateReworkVoucher(otherShotRow, rejRec, otherShotVoucher);
  assert.equal(otherCheck.ok, false);
  assert.ok(otherCheck.problems.some((p) => p.includes('不在驳回目标范围内')));
  assert.equal(workflow.rowReviewState(otherShotRow, pb), 'rejected');
  assert.equal(workflow.recordReviewDecision(otherShotRow, { gateId: 'g1_claim_review', decision: 'approve' }).code, 'REWORK_REQUIRED');

  // 3) 有效凭证闭环；成片此后又被修改（旧凭证）→ 旧凭证失效，驳回回到未闭环，不得放行
  const goodVoucher = makeVoucherFor(rowRejected, rejRec, { afterVideoSha256: 'c'.repeat(64) });
  const goodRow = makeRow({ rowId: 'row-9', reviewLog: rej.reviewLog, videoSha256: 'c'.repeat(64), redoHistory: [{ shotNo: 2, at: goodVoucher.at, beforeVideoSha256: 'a'.repeat(64), afterVideoSha256: 'c'.repeat(64), voucher: goodVoucher }], compliance: { status: 'pass', totalHits: 0 } });
  assert.equal(workflow.rowReviewState(goodRow, pb), 'pending');
  assert.equal(workflow.gateState(goodRow, pb, pb.gates[0]).rejectsWithRework[0].fulfilled, true);
  const laterRow = makeRow({ rowId: 'row-9', reviewLog: rej.reviewLog, videoSha256: 'd'.repeat(64), redoHistory: [{ shotNo: 2, at: goodVoucher.at, beforeVideoSha256: 'a'.repeat(64), afterVideoSha256: 'c'.repeat(64), voucher: goodVoucher }], compliance: { status: 'pass', totalHits: 0 } });
  assert.equal(workflow.rowReviewState(laterRow, pb), 'rejected', '旧凭证的产物不是当前成片 → 驳回重新未闭环');
  const oldApprove = workflow.recordReviewDecision(laterRow, { gateId: 'g1_claim_review', decision: 'approve', reviewer: '王合规' });
  assert.equal(oldApprove.ok, false);
  assert.equal(oldApprove.code, 'REWORK_REQUIRED');
  assert.ok(workflow.gateState(laterRow, pb, pb.gates[0]).rejectsWithRework[0].problems.some((p) => p.includes('未延续到当前成片')));
  const oldVoucherUse = workflow.resolveReworkVoucher(laterRow, { rejectId: rejRec.reviewId, shotNo: 2 });
  assert.equal(oldVoucherUse.ok, true, '旧凭证不算闭环，允许对当前成片重新返工并绑定同一驳回');
  assert.equal(oldVoucherUse.voucher.rejectedOutputHash, rejRec.outputHash);

  // 4) 无变化返工 / 目标镜画面与配音均未变化 / 错行错闸门错轮次错目标缺字段
  const sameVoucher = makeVoucherFor(rowRejected, rejRec, { beforeVideoSha256: 'a'.repeat(64), afterVideoSha256: 'a'.repeat(64) });
  const sameRow = makeRow({ rowId: 'row-9', reviewLog: rej.reviewLog, videoSha256: 'a'.repeat(64), redoHistory: [{ shotNo: 2, at: sameVoucher.at, beforeVideoSha256: 'a'.repeat(64), afterVideoSha256: 'a'.repeat(64), voucher: sameVoucher }], compliance: { status: 'pass', totalHits: 0 } });
  const sameCheck = workflow.validateReworkVoucher(sameRow, rejRec, sameVoucher);
  assert.equal(sameCheck.ok, false);
  assert.ok(sameCheck.problems.some((p) => p.includes('无变化返工')));
  assert.equal(workflow.rowReviewState(sameRow, pb), 'rejected');
  const unchangedTarget = makeVoucherFor(rowRejected, rejRec, { afterVideoSha256: 'c'.repeat(64), targetShotChanged: false, frameUnchanged: true, wavUnchanged: true });
  const unchangedRow = makeRow({ rowId: 'row-9', reviewLog: rej.reviewLog, videoSha256: 'c'.repeat(64), redoHistory: [{ shotNo: 2, at: unchangedTarget.at, beforeVideoSha256: 'a'.repeat(64), afterVideoSha256: 'c'.repeat(64), voucher: unchangedTarget }], compliance: { status: 'pass', totalHits: 0 } });
  const unchangedCheck = workflow.validateReworkVoucher(unchangedRow, rejRec, unchangedTarget);
  assert.equal(unchangedCheck.ok, false);
  assert.ok(unchangedCheck.problems.some((p) => p.includes('未证明目标镜')) && unchangedCheck.problems.some((p) => p.includes('均未变化')));
  assert.equal(workflow.recordReviewDecision(unchangedRow, { gateId: 'g1_claim_review', decision: 'approve' }).code, 'REWORK_REQUIRED');
  const wrongRow = { ...goodVoucher, rowId: 'row-other' };
  assert.ok(workflow.validateReworkVoucher(goodRow, rejRec, wrongRow).problems.some((p) => p.includes('成片行不一致')));
  const wrongGate = { ...goodVoucher, gateId: 'g2_final_signoff' };
  assert.ok(workflow.validateReworkVoucher(goodRow, rejRec, wrongGate).problems.some((p) => p.includes('闸门不一致')));
  const wrongAttempt = { ...goodVoucher, attempt: 9 };
  assert.ok(workflow.validateReworkVoucher(goodRow, rejRec, wrongAttempt).problems.some((p) => p.includes('轮次不一致')));
  const wrongTargetNode = { ...goodVoucher, targetNodeId: 'film' };
  assert.ok(workflow.validateReworkVoucher(goodRow, rejRec, wrongTargetNode).problems.some((p) => p.includes('退回目标不一致')));
  const wrongRejectId = { ...goodVoucher, rejectReviewId: 'rej_other' };
  assert.ok(workflow.validateReworkVoucher(goodRow, rejRec, wrongRejectId).problems.some((p) => p.includes('驳回记录不一致')));
  const wrongRejectedHash = { ...goodVoucher, rejectedOutputHash: 'e'.repeat(64) };
  assert.ok(workflow.validateReworkVoucher(goodRow, rejRec, wrongRejectedHash).problems.some((p) => p.includes('驳回时成片指纹不一致')));
  const noRowId = { ...goodVoucher, rowId: '' };
  assert.equal(workflow.validateReworkVoucher(goodRow, rejRec, noRowId).ok, false);

  // 5) 驳回目标为整条 film：任一镜有效返工均可闭环，但产物仍需是当前成片
  const base2 = makeRow({ rowId: 'row-10', compliance: { status: 'pass', totalHits: 0 } });
  const rejFilm = workflow.recordReviewDecision(base2, { gateId: 'g1_claim_review', decision: 'reject', reason: '整条需重审', target: 'film', reviewer: '王合规' });
  const filmVoucher = makeVoucherFor(base2, rejFilm.record, { shotNo: 3, afterVideoSha256: 'c'.repeat(64) });
  const filmRow = makeRow({ rowId: 'row-10', reviewLog: rejFilm.reviewLog, videoSha256: 'c'.repeat(64), redoHistory: [{ shotNo: 3, at: filmVoucher.at, beforeVideoSha256: 'a'.repeat(64), afterVideoSha256: 'c'.repeat(64), voucher: filmVoucher }], compliance: { status: 'pass', totalHits: 0 } });
  assert.equal(workflow.rowReviewState(filmRow, pb), 'pending');
  assert.equal(workflow.gateState(filmRow, pb, pb.gates[0]).rejectsWithRework[0].fulfilled, true);
});

test('旧签失效：成片返工/变更后旧的通过签核自动失效，必须按顺序重新签核', () => {
  const pb = playbooks.getReviewPlaybook('ecommerce');
  const base = makeRow({ compliance: { status: 'pass', totalHits: 0 } });
  const a1 = workflow.recordReviewDecision(base, { gateId: 'g1_claim_review', decision: 'approve', reviewer: '王合规' });
  assert.equal(a1.ok, true);
  const a2 = workflow.recordReviewDecision(makeRow({ reviewLog: a1.reviewLog, compliance: { status: 'pass', totalHits: 0 } }), { gateId: 'g2_final_signoff', decision: 'approve', role: '法务', reviewer: '李法务' });
  assert.equal(a2.ok, true);
  const v1 = makeRow({ reviewLog: a2.reviewLog, compliance: { status: 'pass', totalHits: 0 } });
  assert.equal(workflow.rowReviewState(v1, pb), 'approved');
  // 返工/换图后成片指纹变化：两张旧签自动失效
  const v2 = makeRow({ reviewLog: a2.reviewLog, videoSha256: 'c'.repeat(64), compliance: { status: 'pass', totalHits: 0 } });
  assert.equal(workflow.rowReviewState(v2, pb), 'pending', '旧签失效后回到待复审');
  const g1State = workflow.gateState(v2, pb, pb.gates[0]);
  const g2State = workflow.gateState(v2, pb, pb.gates[1]);
  assert.equal(g1State.status, 'pending');
  assert.equal(g1State.stale, true);
  assert.equal(g1State.staleApproval, true);
  assert.equal(g1State.approves, 0);
  assert.equal(g1State.staleApproves, 1);
  assert.equal(g2State.status, 'pending');
  assert.equal(g2State.staleApproval, true);
  const ledger = workflow.buildBatchReviewLedger({ rows: [v2], csvPath: 'rows.csv', outDir: 'out' });
  assert.equal(ledger.totals.approvedRows, 0);
  assert.equal(ledger.totals.approves, 0);
  assert.equal(ledger.totals.staleApproves, 2);
  assert.equal(ledger.entries[0].approves, 0);
  assert.equal(ledger.entries[0].staleApproves, 2);
  assert.equal(ledger.entries[0].records.filter((r) => r.decision === 'approve' && r.valid === false).length, 2, '历史签核保留可追溯但标记为失效');
  // 旧签失效后不能跳序直接补签终审
  const reG2Early = workflow.recordReviewDecision(v2, { gateId: 'g2_final_signoff', decision: 'approve', role: '法务', reviewer: '李法务' });
  assert.equal(reG2Early.ok, false);
  assert.equal(reG2Early.code, 'PREVIOUS_GATE_PENDING');
  // 按顺序在新成片上重新签核
  const b1 = workflow.recordReviewDecision(v2, { gateId: 'g1_claim_review', decision: 'approve', reviewer: '王合规', reason: '返工后复核通过' });
  assert.equal(b1.ok, true);
  const v2b = makeRow({ reviewLog: b1.reviewLog, videoSha256: 'c'.repeat(64), compliance: { status: 'pass', totalHits: 0 } });
  assert.equal(workflow.rowReviewState(v2b, pb), 'in_review');
  const b2 = workflow.recordReviewDecision(v2b, { gateId: 'g2_final_signoff', decision: 'approve', role: '法务', reviewer: '李法务', reason: '返工后终审通过' });
  assert.equal(b2.ok, true);
  const v2c = makeRow({ reviewLog: b2.reviewLog, videoSha256: 'c'.repeat(64), compliance: { status: 'pass', totalHits: 0 } });
  assert.equal(workflow.rowReviewState(v2c, pb), 'approved');
  assert.equal(b2.reviewLog.length, 4, '历史签核不删除，新签核追加');
  const ledger2 = workflow.buildBatchReviewLedger({ rows: [v2c], csvPath: 'rows.csv', outDir: 'out' });
  assert.equal(ledger2.totals.approvedRows, 1);
  assert.equal(ledger2.totals.approves, 2);
  assert.equal(ledger2.totals.staleApproves, 2);
});

test('连续驳回与旧账多条：同闸门未闭环时拒绝新驳回且不落账不占次数；正常两轮顺序返工、终审退回重签不锁死；旧账多条未闭环不得误放', () => {
  const pb = playbooks.getReviewPlaybook('ecommerce');

  // A) 同闸门连续驳回：第一轮闭环后第二次驳回才允许（OPEN_REJECT_PENDING 已在前测验证不落账不占次数）
  const row0 = makeRow({ rowId: 'row-seq', compliance: { status: 'pass', totalHits: 0 } });
  const r1 = workflow.recordReviewDecision(row0, { gateId: 'g1_claim_review', decision: 'reject', reason: '第 2 镜需改写', target: 'shot:2', reviewer: '王合规' });
  assert.equal(r1.ok, true);
  const row1 = reworkedRow(makeRow({ rowId: 'row-seq', reviewLog: r1.reviewLog, compliance: { status: 'pass', totalHits: 0 } }), r1.record, { afterVideoSha256: 'c'.repeat(64) });
  const r2 = workflow.recordReviewDecision(row1, { gateId: 'g1_claim_review', decision: 'reject', reason: '第 3 镜需改写', target: 'shot:3', reviewer: '王合规' });
  assert.equal(r2.ok, true, '第一轮闭环后允许第二轮驳回');
  assert.equal(r2.record.attempt, 2);
  assert.equal(r2.record.outputHash, 'c'.repeat(64));
  const v2 = makeVoucherFor(row1, r2.record, { shotNo: 3, afterVideoSha256: 'd'.repeat(64) });
  const row2 = { ...row1, reviewLog: r2.reviewLog, videoSha256: 'd'.repeat(64), redoHistory: [...row1.redoHistory, { shotNo: 3, at: v2.at, beforeVideoSha256: 'c'.repeat(64), afterVideoSha256: 'd'.repeat(64), voucher: v2 }] };
  const g1s = workflow.gateState(row2, pb, pb.gates[0]);
  assert.equal(g1s.rejects, 2);
  assert.equal(g1s.openRejects, 0, '两条驳回均闭环（第一条凭证经连续 redo 链延续到当前成片）');
  assert.equal(g1s.status, 'pending');
  assert.equal(g1s.rejectsWithRework.every((x) => x.fulfilled), true);
  const a1 = workflow.recordReviewDecision(row2, { gateId: 'g1_claim_review', decision: 'approve', reviewer: '王合规' });
  assert.equal(a1.ok, true, '两轮顺序返工后初审可正常签字，不被锁死');
  const row2b = { ...row2, reviewLog: a1.reviewLog };
  const a2 = workflow.recordReviewDecision(row2b, { gateId: 'g2_final_signoff', decision: 'approve', role: '法务', reviewer: '李法务' });
  assert.equal(a2.ok, true);
  assert.equal(workflow.rowReviewState({ ...row2b, reviewLog: a2.reviewLog }, pb), 'approved');

  // B) 终审退回重签不锁死：g1 通过 A → g2 驳回 shot:3 → 返工 shot:3（凭证绑定 g2）→ g1 旧签失效回 pending → g1 重签 → g2 重签通过
  const b0 = makeRow({ rowId: 'row-g2reject', compliance: { status: 'pass', totalHits: 0 } });
  const b1 = workflow.recordReviewDecision(b0, { gateId: 'g1_claim_review', decision: 'approve', reviewer: '王合规' });
  const b2rej = workflow.recordReviewDecision(makeRow({ rowId: 'row-g2reject', reviewLog: b1.reviewLog, compliance: { status: 'pass', totalHits: 0 } }), { gateId: 'g2_final_signoff', decision: 'reject', reason: '终审发现第 3 镜字幕归属需改', target: 'shot:3', role: '法务', reviewer: '李法务' });
  assert.equal(b2rej.ok, true);
  const bRejRow = makeRow({ rowId: 'row-g2reject', reviewLog: b2rej.reviewLog, compliance: { status: 'pass', totalHits: 0 } });
  assert.equal(workflow.rowReviewState(bRejRow, pb), 'rejected');
  const bV = makeVoucherFor(bRejRow, b2rej.record, { shotNo: 3, afterVideoSha256: 'c'.repeat(64) });
  const bReworked = makeRow({ rowId: 'row-g2reject', reviewLog: b2rej.reviewLog, videoSha256: 'c'.repeat(64), redoHistory: [{ shotNo: 3, at: bV.at, beforeVideoSha256: 'a'.repeat(64), afterVideoSha256: 'c'.repeat(64), voucher: bV }], compliance: { status: 'pass', totalHits: 0 } });
  const g1After = workflow.gateState(bReworked, pb, pb.gates[0]);
  const g2After = workflow.gateState(bReworked, pb, pb.gates[1]);
  assert.equal(g2After.status, 'pending');
  assert.equal(g2After.rejectsWithRework[0].fulfilled, true);
  assert.equal(g1After.status, 'pending', 'g1 旧签在成片变更后失效，待重签');
  assert.equal(g1After.staleApproval, true);
  const reG1 = workflow.recordReviewDecision(bReworked, { gateId: 'g1_claim_review', decision: 'approve', reviewer: '王合规', reason: '返工后复审通过' });
  assert.equal(reG1.ok, true, '终审退回返工后初审可重签，不被锁死');
  const bReworked2 = { ...bReworked, reviewLog: reG1.reviewLog };
  const reG2 = workflow.recordReviewDecision(bReworked2, { gateId: 'g2_final_signoff', decision: 'approve', role: '法务', reviewer: '李法务', reason: '返工后终审通过' });
  assert.equal(reG2.ok, true);
  assert.equal(workflow.rowReviewState({ ...bReworked2, reviewLog: reG2.reviewLog }, pb), 'approved');

  // C) 旧账多条未闭环不得误放：手造两条未闭环驳回（shot:2、shot:3），只为第二条提供第 3 镜有效凭证 → 仍 rejected，不得通过
  const legacyBase = makeRow({ rowId: 'row-legacy', compliance: { status: 'pass', totalHits: 0 } });
  const oldRej1 = workflow.recordReviewDecision(legacyBase, { gateId: 'g1_claim_review', decision: 'reject', reason: '第 2 镜需改', target: 'shot:2', reviewer: '王合规', createdAt: '2026-12-17T01:00:00.000Z' });
  assert.equal(oldRej1.ok, true);
  const legacyRej2 = {
    ...oldRej1.record, reviewId: 'rej_legacy_2', reviewId2: undefined, targetNodeId: 'shot:3', targetNodeTitle: '第 3 镜',
    note: '第 3 镜需改', attempt: 2, createdAt: '2026-12-17T01:05:00.000Z', outputHash: 'b'.repeat(64),
    output: { videoSha256: 'b'.repeat(64), zipSha256: '', complianceStatus: 'pass' }, impact: workflow.computeRejectImpact('shot:3'),
  };
  delete legacyRej2.reviewId2;
  const legacyLog = [...oldRej1.reviewLog, legacyRej2];
  // 尝试按新规则再驳回（未闭环）→ OPEN_REJECT_PENDING
  const trySecond = workflow.recordReviewDecision(makeRow({ rowId: 'row-legacy', reviewLog: oldRej1.reviewLog, compliance: { status: 'pass', totalHits: 0 } }), { gateId: 'g1_claim_review', decision: 'reject', reason: '第二轮', target: 'shot:3', reviewer: '王合规' });
  assert.equal(trySecond.ok, false);
  assert.equal(trySecond.code, 'OPEN_REJECT_PENDING');
  // 手造旧账：第二条（shot:3）b→c 有有效凭证；第一条（shot:2）无凭证
  const v3 = makeVoucherFor(makeRow({ rowId: 'row-legacy', videoSha256: 'b'.repeat(64) }), legacyRej2, { shotNo: 3, afterVideoSha256: 'c'.repeat(64), beforeVideoSha256: 'b'.repeat(64) });
  const legacyRow = makeRow({ rowId: 'row-legacy', videoSha256: 'c'.repeat(64), reviewLog: legacyLog, redoHistory: [{ shotNo: 3, at: v3.at, beforeVideoSha256: 'b'.repeat(64), afterVideoSha256: 'c'.repeat(64), voucher: v3 }], compliance: { status: 'pass', totalHits: 0 } });
  const gLegacy = workflow.gateState(legacyRow, pb, pb.gates[0]);
  assert.equal(gLegacy.rejects, 2);
  assert.equal(gLegacy.rejectsWithRework.find((x) => x.reviewId === 'rej_legacy_2').fulfilled, true, '第二条驳回已闭环');
  assert.equal(gLegacy.rejectsWithRework.find((x) => x.reviewId === oldRej1.record.reviewId).fulfilled, false, '第一条驳回（shot:2）未闭环');
  assert.equal(gLegacy.openRejects, 1);
  assert.equal(gLegacy.status, 'rejected', '存在未闭环旧驳回时，即使最后一条已闭环也不得视为通过');
  assert.equal(workflow.rowReviewState(legacyRow, pb), 'rejected');
  const legacyApprove = workflow.recordReviewDecision(legacyRow, { gateId: 'g1_claim_review', decision: 'approve', reviewer: '王合规' });
  assert.equal(legacyApprove.ok, false);
  assert.equal(legacyApprove.code, 'REWORK_REQUIRED');
  assert.ok(legacyApprove.openRejectReviewIds.includes(oldRej1.record.reviewId));
  assert.equal(workflow.buildBatchReviewLedger({ rows: [legacyRow], csvPath: 'r.csv', outDir: 'o' }).totals.approvedRows, 0);
  // 再按旧驳回目标 shot:2 返工闭环（c→d，凭证绑定 rej1）：两条均经连续 redo 链闭环 → pending → 可签（旧账不锁死）
  const v1 = makeVoucherFor(legacyRow, oldRej1.record, { shotNo: 2, afterVideoSha256: 'd'.repeat(64), beforeVideoSha256: 'c'.repeat(64) });
  const legacyFixed = { ...legacyRow, videoSha256: 'd'.repeat(64), redoHistory: [...legacyRow.redoHistory, { shotNo: 2, at: v1.at, beforeVideoSha256: 'c'.repeat(64), afterVideoSha256: 'd'.repeat(64), voucher: v1 }] };
  const gFixed = workflow.gateState(legacyFixed, pb, pb.gates[0]);
  assert.equal(gFixed.openRejects, 0, '旧账两条均闭环后不再锁死');
  assert.equal(gFixed.status, 'pending');
  assert.equal(workflow.recordReviewDecision(legacyFixed, { gateId: 'g1_claim_review', decision: 'approve', reviewer: '王合规' }).ok, true);
});

test('内网协同服务默认只监听本机回环地址且强制口令', () => {
  const serverSrc = fs.readFileSync(path.join(REPO, 'zaowu-server', 'server.js'), 'utf8');
  assert.match(serverSrc, /process\.env\.HOST \|\| '127\.0\.0\.1'/);
  assert.match(serverSrc, /ROOM_CODE\.length < (10|12)/);
  assert.doesNotMatch(serverSrc, /https?:\/\/(?!\$\{bound\.host\})/);
  assert.equal(complianceGuard.COMPLIANCE_DISCLAIMER.includes('未命中不代表合规'), true);
});
