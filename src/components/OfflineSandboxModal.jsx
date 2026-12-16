import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ZwIcon } from './Icons.jsx';
import FfmpegSetupCard from './FfmpegSetupCard.jsx';
import {
  SANDBOX_NOTICE,
  SANDBOX_NOTICE_EN,
  SANDBOX_NODES,
  SANDBOX_SHOTS,
  SANDBOX_REJECT_TARGETS,
  buildSandboxSop,
} from '../../shared/sandbox-plan.cjs';

const PANEL_STYLE = { width: 'min(940px, 95vw)', maxHeight: '92vh', overflow: 'auto' };
const MONO_STYLE = { fontFamily: 'var(--mono, ui-monospace, monospace)', fontSize: 12, wordBreak: 'break-all' };
const PRE_STYLE = {
  margin: '8px 0 0', padding: 10, borderRadius: 10, background: 'var(--surface-2, var(--line))',
  maxHeight: 190, overflow: 'auto', whiteSpace: 'pre-wrap', lineHeight: 1.5,
};

function stepBadge(active, done) {
  return {
    display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 10px', borderRadius: 999,
    fontSize: 12, fontWeight: 600, border: '1px solid var(--line)',
    background: active ? 'var(--accent-weak)' : 'transparent',
    color: done ? 'var(--accent)' : 'var(--text-2)',
  };
}

export default function OfflineSandboxModal({
  open,
  language = 'zh-CN',
  appState,
  runId = '',
  onRunIdChange,
  onClose,
  onOpenSettings,
  onStateChange,
  onShowToast,
}) {
  const en = /^en(-i)?/i.test(String(language || ''));
  const tr = useCallback((zh, english) => (en ? english : zh), [en]);
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [rejectTarget, setRejectTarget] = useState('n4_visual');
  const [rejectNote, setRejectNote] = useState(SANDBOX_REJECT_TARGETS[0].defaultNote);
  const [reviewerName, setReviewerName] = useState('');
  const [reviewerRole, setReviewerRole] = useState('内容负责人');
  const [approveNote, setApproveNote] = useState('');
  const [showJson, setShowJson] = useState(false);
  const [showNodes, setShowNodes] = useState(true);
  const [flowElapsedMs, setFlowElapsedMs] = useState(0);
  const [liveTick, setLiveTick] = useState(0);
  const flowStartedRef = useRef(0);
  const bootRef = useRef('');
  const sopJson = useMemo(() => JSON.stringify(buildSandboxSop(SANDBOX_NOTICE), null, 2), []);
  const nodeMeta = useMemo(() => new Map(SANDBOX_NODES.map((n) => [n.id, n])), []);

  const applyResult = useCallback((res, okMessage = '') => {
    if (!res?.ok) {
      setError(res?.error || tr('操作未完成，请重试。', 'Action did not complete. Please try again.'));
      return false;
    }
    setError('');
    if (res.state) setState(res.state);
    if (okMessage) onShowToast?.(okMessage, 'ok');
    return true;
  }, [onShowToast, tr]);

  const boot = useCallback(async () => {
    if (!window.zaowuAPI?.sandboxStart) {
      setError(tr('当前环境不支持离线沙盒（请使用桌面客户端）。', 'Offline sandbox requires the desktop app.'));
      return;
    }
    setBusy('start');
    setError('');
    try {
      let res = null;
      if (runId && window.zaowuAPI?.sandboxGet) {
        res = await window.zaowuAPI.sandboxGet({ runId });
      }
      if (!res?.ok) res = await window.zaowuAPI.sandboxStart({});
      if (applyResult(res)) onRunIdChange?.(res.state?.runId || '');
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setBusy('');
    }
  }, [applyResult, onRunIdChange, runId, tr]);

  useEffect(() => {
    if (!open) {
      bootRef.current = '';
      return;
    }
    if (bootRef.current === 'started') return;
    bootRef.current = 'started';
    setState(null);
    setError('');
    setFlowElapsedMs(0);
    flowStartedRef.current = 0;
    boot();
  }, [open, boot]);

  useEffect(() => {
    if (!open || !busy) return undefined;
    const timer = setInterval(() => setLiveTick(Date.now()), 500);
    return () => clearInterval(timer);
  }, [open, busy]);

  const elapsedText = useMemo(() => {
    if (!flowStartedRef.current) return '';
    const end = flowElapsedMs || (liveTick || Date.now());
    const sec = Math.max(0, (end - flowStartedRef.current) / 1000);
    return sec.toFixed(1);
  }, [flowElapsedMs, liveTick]);

  const stage = state?.stage || 'created';
  const impactHistory = Array.isArray(state?.impactHistory) ? state.impactHistory : [];
  const lastImpact = impactHistory.length ? impactHistory[impactHistory.length - 1] : null;
  const reviewLog = Array.isArray(state?.reviewLog) ? state.reviewLog : [];
  const ffmpegOk = appState?.ffmpeg?.ok === true;
  const ffmpegMissing = appState?.ffmpeg?.ok === false;
  const doneSign = ['approved', 'composed', 'exported'].includes(stage);
  const doneCompose = ['composed', 'exported'].includes(stage);
  const doneExport = stage === 'exported';
  const step1Done = stage !== 'created';
  const step2Done = impactHistory.length > 0;
  const step3Done = doneSign;
  const step4Done = doneCompose;
  const step5Done = doneExport;

  const handlePrepare = useCallback(async () => {
    if (!state?.runId || !window.zaowuAPI?.sandboxPrepare) return;
    setBusy('prepare');
    setError('');
    flowStartedRef.current = Date.now();
    try {
      const res = await window.zaowuAPI.sandboxPrepare({ runId: state.runId });
      if (applyResult(res, tr('首轮预演完成：样板初稿已生成，本机配音已就绪。', 'First rehearsal ready: sample draft and local voice tracks are ready.'))) {
        setLiveTick(Date.now());
      }
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setBusy('');
    }
  }, [applyResult, state?.runId, tr]);

  const handleReject = useCallback(async () => {
    if (!state?.runId || !window.zaowuAPI?.sandboxReject) return;
    if (!rejectNote.trim()) {
      setError(tr('驳回必须填写修改理由（将写入 review-log.json）。', 'A rejection needs a written reason (recorded in review-log.json).'));
      return;
    }
    setBusy('reject');
    setError('');
    try {
      const res = await window.zaowuAPI.sandboxReject({
        runId: state.runId,
        targetNodeId: rejectTarget,
        reviewNodeId: 'n7_review_final',
        note: rejectNote,
        reviewerName,
        reviewerRole,
      });
      if (applyResult(res)) {
        const voiceKept = res.impact?.reusedParallelVoice;
        onShowToast?.(
          voiceKept
            ? tr('已打回重写：只重跑受影响节点，并行配音分支保留复用。', 'Rejected: only affected nodes rerun; the parallel voice branch is reused.')
            : tr('已打回重写：受影响节点已按新版本重做。', 'Rejected: affected nodes were redone.'),
          'ok',
        );
      }
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setBusy('');
    }
  }, [applyResult, onShowToast, rejectNote, rejectTarget, reviewerName, reviewerRole, state?.runId, tr]);

  const handleApprove = useCallback(async () => {
    if (!state?.runId || !window.zaowuAPI?.sandboxApprove) return;
    setBusy('approve');
    setError('');
    try {
      const res = await window.zaowuAPI.sandboxApprove({
        runId: state.runId,
        reviewNodeId: 'n7_review_final',
        reviewerName,
        reviewerRole,
        note: approveNote,
      });
      if (applyResult(res, tr('审核通过并签字：已写入 review-log.json。', 'Approved and signed: written to review-log.json.'))) {
        setLiveTick(Date.now());
      }
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setBusy('');
    }
  }, [applyResult, approveNote, onShowToast, reviewerName, reviewerRole, state?.runId, tr]);

  const handleCompose = useCallback(async () => {
    if (!state?.runId || !window.zaowuAPI?.sandboxCompose) return;
    setBusy('compose');
    setError('');
    try {
      const res = await window.zaowuAPI.sandboxCompose({ runId: state.runId });
      if (applyResult(res, tr('1080P 成片合成完成（本机 FFmpeg 真实合成）。', '1080P film composed locally with FFmpeg.'))) {
        setFlowElapsedMs(Date.now());
        setLiveTick(Date.now());
      }
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setBusy('');
    }
  }, [applyResult, onShowToast, state?.runId, tr]);

  const handleExport = useCallback(async () => {
    if (!state?.runId || !window.zaowuAPI?.sandboxExport) return;
    setBusy('export');
    setError('');
    try {
      const res = await window.zaowuAPI.sandboxExport({ runId: state.runId, locale: en ? 'en-US' : 'zh-CN' });
      if (applyResult(res, tr('离线验收包已导出并通过 SHA-256 校验。', 'Offline acceptance pack exported and SHA-256 verified.'))) {
        setFlowElapsedMs((prev) => prev || Date.now());
        if (res.delivery?.reportPath && window.zaowuAPI?.openFile) {
          await window.zaowuAPI.openFile(res.delivery.reportPath);
        }
      }
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setBusy('');
    }
  }, [applyResult, en, onShowToast, state?.runId, tr]);

  const pickRejectTarget = useCallback((id) => {
    setRejectTarget(id);
    const target = SANDBOX_REJECT_TARGETS.find((t) => t.id === id);
    if (target && (!rejectNote.trim() || SANDBOX_REJECT_TARGETS.some((x) => x.defaultNote === rejectNote))) {
      setRejectNote(target.defaultNote);
    }
  }, [rejectNote]);

  if (!open) return null;

  const voiceTracks = state?.voice?.tracks || [];
  const counters = state?.counters || {};
  const delivery = state?.delivery || null;
  const compose = state?.compose || null;
  const nodesRuntime = state?.nodes || [];

  return (
    <div className="zw-ov is-submodal" data-state="open" role="dialog" aria-modal="true" aria-label={tr('零密钥离线全链路实战沙盒', 'Zero-key offline audit sandbox')}>
      <div className="zw-big" style={PANEL_STYLE} data-testid="offline-sandbox-modal">
        <div className="zw-big-h">
          <ZwIcon name="clapperboard" size={20} />
          <b>{tr('推荐：团队标准生产线 · 零密钥离线实战沙盒', 'Recommended: Team Standard Line · Zero-key offline sandbox')}</b>
          <span className="sp" />
          {elapsedText && (
            <span className="zw-badge acc" data-testid="sandbox-elapsed">{tr(`已用 ${elapsedText} 秒`, `${elapsedText}s elapsed`)}</span>
          )}
          <button type="button" className="zw-ib" onClick={onClose} title={tr('关闭', 'Close')} aria-label={tr('关闭', 'Close')}>
            <ZwIcon name="x" size={18} />
          </button>
        </div>

        <div className="zw-big-b u-grid u-g12">
          <div className="zw-note" style={{ borderColor: 'var(--accent)' }} data-testid="sandbox-honesty-banner">
            <b>{tr(SANDBOX_NOTICE, SANDBOX_NOTICE_EN)}</b>
            <div className="u-fs12 u-c3 u-mt4">
              {tr(
                '本沙盒不调用任何模型 API：事实卡、6 镜脚本、分镜视觉帧与成本金额为离线样板数据；本机配音由本机语音真实合成，1080P 成片由本机 FFmpeg 真实合成，审校账本真实记录你的打回与签字操作。',
                'No model API is called: the brief, 6-shot script, visual frames and cost figures are offline sample data; voice-over is synthesized locally, the 1080P film is composed locally by FFmpeg, and the review ledger records your real reject and signature actions.',
              )}
            </div>
            {onOpenSettings && (
              <button type="button" className="zw-btn sm ghost u-mt8" onClick={() => onOpenSettings('model')} data-testid="sandbox-switch-real">
                <ZwIcon name="settings" size={13} />
                {tr('一键切换真实生产配置（自有模型 Key / 本地 Ollama）', 'Switch to real production (own model key / local Ollama)')}
              </button>
            )}
          </div>

          <div className="u-flex u-ac u-g8 u-wrap">
            {[
              [1, tr('审阅明文节点', 'Review plain-text nodes'), step1Done],
              [2, tr('终审卡点打回重写', 'Reject & rerun impact'), step2Done],
              [3, tr('审核通过并签字', 'Approve & sign'), step3Done],
              [4, tr('本机配音 + FFmpeg 1080P', 'Local voice + FFmpeg 1080P'), step4Done],
              [5, tr('导出离线验收包', 'Export offline pack'), step5Done],
            ].map(([idx, label, done], i, arr) => (
              <React.Fragment key={idx}>
                <span style={stepBadge(
                  (idx === 1 && stage === 'created') || (idx === 2 && ['prepared', 'rejected'].includes(stage) && !step3Done) || (idx === 3 && stage === 'rejected') || (idx === 4 && stage === 'approved') || (idx === 5 && stage === 'composed'),
                  done,
                )}>
                  <ZwIcon name={done ? 'circle-check' : 'circle-dashed'} size={13} />
                  {idx}. {label}
                </span>
                {i < arr.length - 1 && <ZwIcon name="chevron-right" size={12} />}
              </React.Fragment>
            ))}
          </div>

          {error && (
            <div className="zw-badge warn" style={{ height: 'auto', padding: '8px 10px' }} data-testid="sandbox-error">{error}</div>
          )}

          {busy === 'start' && !state && (
            <div className="u-fs13 u-c3">{tr('正在准备离线沙盒…', 'Preparing the offline sandbox…')}</div>
          )}

          {state && (
            <>
              <div className="u-bd u-r14 u-p14 u-grid u-g8">
                <div className="u-flex u-ac u-g8 u-wrap">
                  <ZwIcon name="workflow" size={16} />
                  <b className="u-fs13">{tr('第 1 步 · 审阅明文节点（.sop.json 可读可改）', 'Step 1 · Review plain-text nodes (readable .sop.json)')}</b>
                  <span className="sp" />
                  <span className="zw-badge">{tr('主推模板', 'Featured template')} product-launch-ad-loop</span>
                  <span className="zw-badge acc">{tr('离线演示样板数据', 'Offline sample data')}</span>
                </div>
                <div className="u-fs12 u-c3">
                  {tr(
                    '品牌 / 电商 6 镜宣发合规成片线：事实卡 → 脚本 → 合规审校闸门 → 并行「分镜画面」与「本机配音」分支 → 1080P 合成 → 终审签字。可在下方展开完整明文，或先开始实战预演（主要在等待本机配音与 FFmpeg 合成，全程通常 1–2 分钟，取决于电脑性能与配音时长）。',
                    'Brand / e-commerce 6-shot launch line: brief → script → compliance gate → parallel visual & local-voice branches → 1080P compose → final signature. Expand the plain text below or start the rehearsal (mostly waiting on local voice and FFmpeg compose; usually 1–2 minutes depending on the machine and voice length).',
                  )}
                </div>
                <div className="u-flex u-ac u-g8 u-wrap">
                  <button type="button" className="zw-btn sm ghost" onClick={() => setShowNodes((v) => !v)} data-testid="sandbox-toggle-nodes">
                    {showNodes ? tr('收起 7 个明文节点', 'Hide 7 plain-text nodes') : tr('展开 7 个明文节点', 'Show 7 plain-text nodes')}
                  </button>
                  <button type="button" className="zw-btn sm ghost" onClick={() => setShowJson((v) => !v)} data-testid="sandbox-toggle-json">
                    {showJson ? tr('收起明文 .sop.json', 'Hide plain .sop.json') : tr('查看明文 .sop.json', 'View plain .sop.json')}
                  </button>
                  <span className="sp" />
                  {stage === 'created' && (
                    <button
                      type="button"
                      className="zw-btn pri"
                      onClick={handlePrepare}
                      disabled={Boolean(busy)}
                      data-testid="sandbox-prepare-btn"
                    >
                      <ZwIcon name="play" size={13} />
                      {busy === 'prepare'
                        ? tr('正在生成样板首稿并合成 6 段本机配音…', 'Generating sample draft and synthesizing 6 local voice tracks…')
                        : tr('开始实战预演（免 API Key · 生成首稿 + 本机配音）', 'Start rehearsal (no API key · draft + local voice)')}
                    </button>
                  )}
                  {stage !== 'created' && (
                    <span className="zw-badge ok">{tr(`预演已就绪 · 本机配音 ${voiceTracks.length} 段（${state.voice?.engineUsed || 'local'}）`, `Rehearsal ready · ${voiceTracks.length} local voice tracks (${state.voice?.engineUsed || 'local'})`)}</span>
                  )}
                </div>
                {showNodes && (
                  <div className="u-grid u-g6" data-testid="sandbox-node-list">
                    {SANDBOX_NODES.map((meta) => {
                      const rt = nodesRuntime.find((n) => n.id === meta.id) || {};
                      const statusText = rt.status === 'completed'
                        ? (rt.id === 'n7_review_final' ? tr(`已签字通过（第 ${rt.revision || 1} 版）`, `Signed & approved (rev ${rt.revision || 1})`) : tr(`已完成 · 第 ${rt.revision || 1} 版`, `Completed · rev ${rt.revision || 1}`))
                        : rt.status === 'waiting'
                          ? tr('等待人工审校操作', 'Waiting for human review')
                          : (stage === 'created' ? tr('待预演', 'Pending rehearsal') : tr('待执行', 'Pending'));
                      return (
                        <div key={meta.id} className="u-bd u-r10 u-p10 u-grid u-g4">
                          <div className="u-flex u-ac u-g6 u-wrap">
                            <span className="zw-badge">{meta.kind}</span>
                            <b className="u-fs12">{meta.title}</b>
                            <span className="sp" />
                            <span className={`zw-badge ${rt.status === 'completed' ? 'ok' : (rt.status === 'waiting' ? 'warn' : '')}`}>{statusText}</span>
                          </div>
                          <div className="u-fs12 u-c3 u-lh145">{meta.plainText}</div>
                          {rt.note && (
                            <div className="u-fs12" style={{ color: 'var(--accent)' }}>
                              {rt.note}
                              {rt.reusedCount > 0 ? tr(` · 已复用 ${rt.reusedCount} 次`, ` · reused ${rt.reusedCount}x`) : ''}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {showJson && (
                  <pre style={PRE_STYLE} data-testid="sandbox-plain-json"><code>{sopJson}</code></pre>
                )}
                <div className="u-fs12 u-c3">
                  {tr('6 镜离线样板脚本（本机配音真实朗读）：', '6-shot offline sample script (read aloud by local voice):')}
                  {SANDBOX_SHOTS.map((s) => `${s.shotNo}. ${s.title}`).join(' / ')}
                </div>
              </div>

              <div className="u-bd u-r14 u-p14 u-grid u-g8" style={{ borderColor: ['prepared', 'rejected'].includes(stage) && !step3Done ? 'var(--accent)' : undefined }}>
                <div className="u-flex u-ac u-g8 u-wrap">
                  <ZwIcon name="shield" size={16} />
                  <b className="u-fs13">{tr('第 2 步 · 审校卡点：亲手打回重写，看并行分支保留复用', 'Step 2 · Review gate: reject & rerun, watch parallel branches get reused')}</b>
                  <span className="sp" />
                  {!step1Done && <span className="zw-badge warn">{tr('请先完成第 1 步预演', 'Finish step 1 rehearsal first')}</span>}
                  {step2Done && <span className="zw-badge ok">{tr(`已打回 ${impactHistory.length} 次`, `Rejected ${impactHistory.length}x`)}</span>}
                </div>
                {step1Done && !doneSign && (
                  <>
                    <div className="u-fs12 u-c3">
                      {tr(
                        '模拟终审卡点发现：第 3 镜画面主色仍为旧版暖橙，与新版 VI 深蓝金不一致。选择退回目标并填写理由（驳回必须写理由，写入 review-log.json）：',
                        'Simulated final-review finding: shot 3 visuals still use the old warm-orange palette instead of the new navy-gold VI. Pick a target and write a reason (rejections require a reason and are written to review-log.json):',
                      )}
                    </div>
                    <div className="u-grid u-cols2 u-g8">
                      {SANDBOX_REJECT_TARGETS.map((target) => (
                        <label
                          key={target.id}
                          className="u-bd u-r10 u-p10 u-grid u-g4"
                          style={{ cursor: 'pointer', borderColor: rejectTarget === target.id ? 'var(--accent)' : undefined }}
                        >
                          <span className="u-flex u-ac u-g6 u-fs12">
                            <input
                              type="radio"
                              name="sandbox-reject-target"
                              value={target.id}
                              checked={rejectTarget === target.id}
                              onChange={() => pickRejectTarget(target.id)}
                              data-testid={`sandbox-target-${target.id}`}
                            />
                            <b>{target.title}</b>
                          </span>
                          <span className="u-fs12 u-c3 u-lh145">{target.hint}</span>
                        </label>
                      ))}
                    </div>
                    <textarea
                      className="zw-inp"
                      rows={2}
                      value={rejectNote}
                      onChange={(e) => setRejectNote(e.target.value)}
                      placeholder={tr('驳回理由（必填）', 'Rejection reason (required)')}
                      data-testid="sandbox-reject-note"
                      style={{ resize: 'vertical' }}
                    />
                    <div className="u-flex u-ac u-g8 u-wrap">
                      <input
                        className="zw-inp"
                        style={{ maxWidth: 190 }}
                        value={reviewerName}
                        onChange={(e) => setReviewerName(e.target.value)}
                        placeholder={tr('审核人姓名（默认：本机体验审核人）', 'Reviewer name (default: local reviewer)')}
                        data-testid="sandbox-reviewer-name"
                      />
                      <input
                        className="zw-inp"
                        style={{ maxWidth: 150 }}
                        value={reviewerRole}
                        onChange={(e) => setReviewerRole(e.target.value)}
                        placeholder={tr('角色', 'Role')}
                        data-testid="sandbox-reviewer-role"
                      />
                      <span className="sp" />
                      <button
                        type="button"
                        className="zw-btn pri"
                        onClick={handleReject}
                        disabled={Boolean(busy)}
                        data-testid="sandbox-reject-btn"
                      >
                        <ZwIcon name="refresh-cw" size={13} />
                        {busy === 'reject'
                          ? tr('正在按影响集重做受影响节点…', 'Rerunning affected nodes…')
                          : tr('打回重写（重算影响集 + 写入 review-log.json）', 'Reject & rerun (recompute impact + write review-log.json)')}
                      </button>
                    </div>
                  </>
                )}
                {lastImpact && (
                  <div className="u-bd u-r10 u-p10 u-grid u-g6" style={{ borderColor: 'var(--accent)' }} data-testid="sandbox-impact-panel">
                    <div className="u-flex u-ac u-g8 u-wrap">
                      <b className="u-fs13">{tr('最近一次打回影响集（computeRejectImpact 真实计算）', 'Latest reject impact (computed by computeRejectImpact)')}</b>
                      <span className="sp" />
                      <span className="zw-badge warn">{tr(`退回 ${lastImpact.targetTitle}`, `Target: ${lastImpact.targetId}`)}</span>
                    </div>
                    <div className="u-fs12 u-lh145" data-testid="sandbox-impact-summary">{lastImpact.impact.summary}</div>
                    <div className="u-grid u-cols2 u-g8">
                      <div>
                        <b className="u-fs12">{tr(`重跑受影响节点（${lastImpact.impact.resetNodeIds.length}）`, `Rerun affected nodes (${lastImpact.impact.resetNodeIds.length})`)}</b>
                        <div className="u-fs12 u-c3 u-mt4">
                          {lastImpact.impact.resetTitles.map((x) => `${x.title}`).join(' / ')}
                        </div>
                      </div>
                      <div>
                        <b className="u-fs12">{tr(`保留复用 · 不重复计费（${lastImpact.impact.reusedNodeIds.length}）`, `Reused · not re-billed (${lastImpact.impact.reusedNodeIds.length})`)}</b>
                        <div className="u-fs12 u-mt4" data-testid="sandbox-reused-list">
                          {lastImpact.impact.reusedTitles.map((x) => (
                            <span key={x.id} className={`zw-badge ${x.id === 'n5_voice' ? 'acc' : 'ok'}`} style={{ marginRight: 6, marginBottom: 4 }}>
                              {x.title}
                              {x.id === 'n5_voice' ? tr('（并行分支 · 未重新配音）', ' (parallel · not re-voiced)') : ''}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                    <div className="u-fs12 u-c3">
                      {tr(
                        `本次打回真实计数：模型 API 调用 ${counters.llmApiCalls ?? 0} 次；本机配音累计合成 ${counters.ttsShotSynthCalls ?? 0} 段（${counters.ttsBatchRuns ?? 0} 次批量）；并行配音分支复用 ${counters.voiceReuseCount ?? 0} 次，已省下 ${lastImpact.impact.savedVoiceCalls ? voiceTracks.length : 0} 段重复合成。`,
                        `Real counters: model API calls ${counters.llmApiCalls ?? 0}; local voice shots synthesized ${counters.ttsShotSynthCalls ?? 0} (${counters.ttsBatchRuns ?? 0} batches); parallel voice reused ${counters.voiceReuseCount ?? 0}x.`,
                      )}
                    </div>
                  </div>
                )}
              </div>

              {step1Done && (
                <div className="u-bd u-r14 u-p14 u-grid u-g8" style={{ borderColor: stage === 'rejected' ? 'var(--accent)' : undefined }}>
                  <div className="u-flex u-ac u-g8 u-wrap">
                    <ZwIcon name="circle-check" size={16} />
                    <b className="u-fs13">{tr('第 3 步 · 终审签字（写入 review-log.json）', 'Step 3 · Final signature (written to review-log.json)')}</b>
                    <span className="sp" />
                    {step3Done && <span className="zw-badge ok">{tr(`已签字：${state.signature?.reviewer || ''}`, `Signed: ${state.signature?.reviewer || ''}`)}</span>}
                  </div>
                  {!step2Done && !step3Done && (
                    <div className="u-fs12 u-cwarn">{tr('请先在第 2 步亲手体验一次打回重写，再签字通过。', 'Experience a reject-and-rerun in step 2 first, then sign.')}</div>
                  )}
                  {stage === 'rejected' && (
                    <>
                      <textarea
                        className="zw-inp"
                        rows={2}
                        value={approveNote}
                        onChange={(e) => setApproveNote(e.target.value)}
                        placeholder={tr('终审意见（可选）', 'Final review note (optional)')}
                        data-testid="sandbox-approve-note"
                        style={{ resize: 'vertical' }}
                      />
                      <div className="u-flex u-ac u-g8 u-wrap">
                        <span className="u-fs12 u-c3">
                          {tr('签字人将使用第 2 步填写的审核人（默认「本机体验审核人」）与角色，写入审校账本并计算输出哈希。', 'The signature uses the reviewer and role from step 2, writes to the ledger and hashes the output.')}
                        </span>
                        <span className="sp" />
                        <button
                          type="button"
                          className="zw-btn pri"
                          onClick={handleApprove}
                          disabled={Boolean(busy)}
                          data-testid="sandbox-approve-btn"
                        >
                          <ZwIcon name="circle-check" size={13} />
                          {busy === 'approve' ? tr('正在写入签字记录…', 'Signing…') : tr('审核通过并签字（写入 review-log.json）', 'Approve & sign (write review-log.json)')}
                        </button>
                      </div>
                    </>
                  )}
                  {reviewLog.length > 0 && (
                    <div className="u-grid u-g4" data-testid="sandbox-review-log">
                      <b className="u-fs12">{tr(`review-log.json（${reviewLog.length} 条真实审校记录）`, `review-log.json (${reviewLog.length} real review records)`)}</b>
                      {reviewLog.map((r) => (
                        <div key={r.reviewId} className="u-fs12 u-bd u-r10 u-p8 u-flex u-ac u-g8 u-wrap">
                          <span className={`zw-badge ${r.decision === 'reject' ? 'warn' : 'ok'}`}>{r.decision === 'reject' ? tr('驳回', 'reject') : tr('通过并签字', 'approve')}</span>
                          <span>{r.reviewer}{r.reviewerRole ? `（${r.reviewerRole}）` : ''}</span>
                          <span className="u-c3">{r.note}</span>
                          <span className="sp" />
                          <span className="u-mono u-c3" style={MONO_STYLE}>#{String(r.outputHash || '').slice(0, 12)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {doneSign && (
                <div className="u-bd u-r14 u-p14 u-grid u-g8" style={{ borderColor: stage === 'approved' ? 'var(--accent)' : undefined }}>
                  <div className="u-flex u-ac u-g8 u-wrap">
                    <ZwIcon name="film" size={16} />
                    <b className="u-fs13">{tr('第 4 步 · 本机配音复用 + FFmpeg 真实合成 1080P 成片', 'Step 4 · Reuse local voice + real FFmpeg 1080P compose')}</b>
                    <span className="sp" />
                    {doneCompose ? <span className="zw-badge ok">{tr('1080P 成片已就绪', '1080P film ready')}</span> : <span className={`zw-badge ${ffmpegOk ? 'ok' : 'warn'}`}>{ffmpegOk ? tr('FFmpeg 已就绪', 'FFmpeg ready') : tr('需要 FFmpeg', 'FFmpeg needed')}</span>}
                  </div>
                  {!doneCompose && ffmpegMissing && (
                    <div className="u-grid u-g6">
                      <div className="u-fs12 u-cwarn">{tr('未检测到 FFmpeg：可在此直接一键下载并校验官方静态包（不改系统 PATH），装好后无需重启即可合成。', 'FFmpeg not found: install the verified official static build here (system PATH untouched), no restart needed.')}</div>
                      <FfmpegSetupCard appState={appState} language={language} compact onStateChange={onStateChange} onShowToast={onShowToast} />
                    </div>
                  )}
                  {!doneCompose && (
                    <div className="u-flex u-ac u-g8 u-wrap">
                      <span className="u-fs12 u-c3">
                        {tr(`将复用第 1 步已合成的 ${voiceTracks.length} 段本机配音（不重新调用语音），使用${state.frames?.revision === 'v2' ? '新版深蓝金' : '内置'}样板分镜帧，1920×1080 H.264 + AAC 并烧录字幕。`, `Reuses the ${voiceTracks.length} local voice tracks from step 1, uses ${state.frames?.revision === 'v2' ? 'new navy-gold' : 'built-in'} sample frames, composes 1920×1080 H.264 + AAC with burned-in subtitles.`)}
                      </span>
                      <span className="sp" />
                      <button
                        type="button"
                        className="zw-btn pri"
                        onClick={handleCompose}
                        disabled={Boolean(busy) || !ffmpegOk}
                        data-testid="sandbox-compose-btn"
                      >
                        <ZwIcon name="play" size={13} />
                        {busy === 'compose' ? tr('FFmpeg 正在合成 1080P 成片（实际耗时取决于本机性能与配音时长）…', 'FFmpeg is composing the 1080P film (time depends on this machine and voice length)…') : tr('本机配音复用 + FFmpeg 真实合成 1080P 成片', 'Reuse local voice + compose 1080P with FFmpeg')}
                      </button>
                    </div>
                  )}
                  {doneCompose && compose?.mp4Path && (
                    <div className="u-grid u-g6" data-testid="sandbox-video-result">
                      <div className="u-fs12">
                        <b>{tr(`实测成片：${compose.width}×${compose.height} · ${compose.durationSec} 秒 · H.264 + AAC`, `Measured film: ${compose.width}×${compose.height} · ${compose.durationSec}s · H.264 + AAC`)}</b>
                      </div>
                      <div className="u-fs12 u-c3" style={MONO_STYLE}>{compose.mp4Path}</div>
                      <div className="u-fs12 u-c3">
                        {tr(
                          `ffprobe：视频 ${compose.probe?.video?.codec || '—'} ${compose.probe?.video?.width || '—'}×${compose.probe?.video?.height || '—'}；音频 ${compose.probe?.audio?.codec || '—'} ${compose.probe?.audio?.sampleRate || '—'}Hz；音量探针 平均 ${compose.probe?.volume?.meanDb ?? '—'} dB / 峰值 ${compose.probe?.volume?.maxDb ?? '—'} dB；合成耗时 ${(compose.elapsedMs / 1000).toFixed(1)} 秒。`,
                          `ffprobe: video ${compose.probe?.video?.codec || '—'} ${compose.probe?.video?.width || '—'}×${compose.probe?.video?.height || '—'}; audio ${compose.probe?.audio?.codec || '—'} ${compose.probe?.audio?.sampleRate || '—'}Hz; volume mean ${compose.probe?.volume?.meanDb ?? '—'} dB / max ${compose.probe?.volume?.maxDb ?? '—'} dB; compose took ${(compose.elapsedMs / 1000).toFixed(1)}s.`,
                        )}
                      </div>
                      <div className="u-fs12 u-c3">
                        {tr(
                          `真实计数：模型 API ${counters.llmApiCalls ?? 0} 次 · 本机配音合成 ${counters.ttsShotSynthCalls ?? 0} 段（${counters.ttsBatchRuns ?? 0} 次批量）· FFmpeg 合成 ${counters.composeCalls ?? 0} 次 · 并行配音分支复用 ${counters.voiceReuseCount ?? 0} 次。`,
                          `Counters: model API ${counters.llmApiCalls ?? 0}; local voice shots ${counters.ttsShotSynthCalls ?? 0} (${counters.ttsBatchRuns ?? 0} batches); FFmpeg compose ${counters.composeCalls ?? 0}; parallel voice reused ${counters.voiceReuseCount ?? 0}x.`,
                        )}
                      </div>
                      <div className="u-flex u-g8">
                        <button type="button" className="zw-btn sm ghost" onClick={() => window.zaowuAPI?.openFile?.(compose.mp4Path)}>
                          <ZwIcon name="play" size={13} />
                          {tr('打开成片播放', 'Open film')}
                        </button>
                        <button type="button" className="zw-btn sm ghost" onClick={() => window.zaowuAPI?.showInFolder?.(compose.mp4Path)}>
                          <ZwIcon name="folder-open" size={13} />
                          {tr('在文件夹中显示', 'Show in folder')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {doneCompose && (
                <div className="u-bd u-r14 u-p14 u-grid u-g8" style={{ borderColor: stage === 'composed' ? 'var(--accent)' : undefined }}>
                  <div className="u-flex u-ac u-g8 u-wrap">
                    <ZwIcon name="box" size={16} />
                    <b className="u-fs13">{tr('第 5 步 · 一键导出离线验收包（完整可审计）', 'Step 5 · Export the full offline acceptance pack')}</b>
                    <span className="sp" />
                    {doneExport ? <span className="zw-badge ok">{tr('验收包已导出并校验通过', 'Pack exported & verified')}</span> : <span className="zw-badge warn">{tr('待导出', 'Not exported')}</span>}
                  </div>
                  <div className="u-fs12 u-c3">
                    {tr('打包内容：final/video-1080p.mp4、6 张分镜帧、sop/ 明文 SOP、review-log.json / review-log.csv、cost-report.csv、acceptance-report.html、README.md、checksums.txt。', 'Pack: final/video-1080p.mp4, 6 storyboard frames, sop/ plain SOP, review-log.json / .csv, cost-report.csv, acceptance-report.html, README.md, checksums.txt.')}
                  </div>
                  {stage === 'composed' && (
                    <div className="u-flex u-g8">
                      <span className="sp" />
                      <button
                        type="button"
                        className="zw-btn pri"
                        onClick={handleExport}
                        disabled={Boolean(busy)}
                        data-testid="sandbox-export-btn"
                      >
                        <ZwIcon name="download" size={13} />
                        {busy === 'export' ? tr('正在打包并校验 SHA-256…', 'Packing & verifying SHA-256…') : tr('一键导出并打开离线验收包', 'Export & open offline acceptance pack')}
                      </button>
                    </div>
                  )}
                  {doneExport && delivery && (
                    <div className="u-grid u-g6" data-testid="sandbox-delivery-result">
                      <div className="u-fs12"><b>{tr('离线验收包：', 'Offline pack: ')}</b><span style={MONO_STYLE}>{delivery.zipPath}</span></div>
                      <div className="u-fs12 u-c3">
                        {tr(
                          `ZIP ${(delivery.bytes / 1024 / 1024).toFixed(2)} MB · ${delivery.zippedFileCount} 个文件 · checksums.txt 校验 ${delivery.checksum?.ok ? '通过' : '未通过'}（${delivery.checksum?.checked || 0} 项）· 审校记录 ${delivery.reviewSummary?.total || 0} 条（通过 ${delivery.reviewSummary?.approves || 0} / 驳回 ${delivery.reviewSummary?.rejects || 0}）· SHA-256 ${String(delivery.zipSha256 || '').slice(0, 16)}`,
                          `ZIP ${(delivery.bytes / 1024 / 1024).toFixed(2)} MB · ${delivery.zippedFileCount} files · checksums.txt ${delivery.checksum?.ok ? 'passed' : 'failed'} (${delivery.checksum?.checked || 0} items) · ${delivery.reviewSummary?.total || 0} review records (${delivery.reviewSummary?.approves || 0} approve / ${delivery.reviewSummary?.rejects || 0} reject) · SHA-256 ${String(delivery.zipSha256 || '').slice(0, 16)}`,
                        )}
                      </div>
                      <div className="u-fs12 u-c3" style={{ wordBreak: 'break-all' }}>
                        {delivery.files?.slice(0, 30).map((f) => f).join(' | ')}
                      </div>
                      <div className="u-flex u-g8 u-wrap">
                        <button type="button" className="zw-btn sm pri" onClick={() => window.zaowuAPI?.openFile?.(delivery.reportPath)} data-testid="sandbox-open-report-btn">
                          <ZwIcon name="file-text" size={13} />
                          {tr('打开验收报告', 'Open acceptance report')}
                        </button>
                        <button type="button" className="zw-btn sm ghost" onClick={() => window.zaowuAPI?.showInFolder?.(delivery.zipPath)}>
                          <ZwIcon name="folder-open" size={13} />
                          {tr('在文件夹中显示验收包', 'Show pack in folder')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="u-flex u-ac u-g8 u-wrap">
                <span className="u-fs12 u-c3">
                  {tr('沙盒记录已落盘，可在关闭后重新打开继续查看；所有产出位于离线沙盒目录。', 'Sandbox records are saved on disk and survive closing the dialog; all outputs stay in the offline sandbox folder.')}
                </span>
                <span className="sp" />
                <button type="button" className="zw-btn sm ghost" onClick={() => window.zaowuAPI?.showInFolder?.(state.runDir)}>
                  <ZwIcon name="folder-open" size={13} />
                  {tr('打开沙盒目录', 'Open sandbox folder')}
                </button>
                <button type="button" className="zw-btn sm" onClick={onClose}>{tr('完成，返回工作台', 'Done, back to workspace')}</button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
