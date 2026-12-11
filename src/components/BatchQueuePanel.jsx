import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ZwIcon } from './Icons.jsx';
import AnimatedNumber from './AnimatedNumber.jsx';
import { estimateWorkflowCalls } from '../app/flow-helpers.js';
import { useI18n } from '../hooks/useI18n.js';

const ROW_STATUS = { pending: ['batch.rowStatus.pending', ''], running: ['batch.rowStatus.running', 'acc'], completed: ['batch.rowStatus.completed', 'ok'], failed: ['batch.rowStatus.failed', 'err'], cancelled: ['batch.rowStatus.cancelled', 'warn'], skipped: ['batch.rowStatus.skipped', ''] };
const BATCH_STATUS = { running: ['batch.status.running', 'acc'], cancelling: ['batch.status.cancelling', 'warn'], completed: ['batch.status.completed', 'ok'], cancelled: ['batch.status.cancelled', 'warn'] };

export default function BatchQueuePanel({ sop, inputs, projectId = '', language = 'zh-CN' }) {
  const { t } = useI18n(language);
  const [source, setSource] = useState({ csvPath: '', csvText: '', fileName: '' });
  const [preview, setPreview] = useState(null);
  const [reviewPolicy, setReviewPolicy] = useState('manual');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [snapshot, setSnapshot] = useState(null);
  const [waitingNote, setWaitingNote] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef(null);
  const activeBatchIdRef = useRef('');

  const isRunning = snapshot?.status === 'running' || snapshot?.status === 'cancelling';
  const validRows = preview?.validRows || 0;
  const invalidRows = useMemo(() => (Array.isArray(preview?.rows) ? preview.rows.filter((r) => !r.valid) : []), [preview]);

  const estimateText = useMemo(() => {
    if (validRows <= 0) return t('batch.estimateEmpty');
    const u = estimateWorkflowCalls(sop, inputs);
    const parts = [
      u.llmCalls > 0 && t('batch.est.llm', { n: u.llmCalls * validRows }),
      u.imageCalls > 0 && t('batch.est.image', { n: u.imageCalls * validRows }),
      u.videoCalls > 0 && t('batch.est.video', { n: u.videoCalls * validRows }),
      u.ttsChars > 0 && t('batch.est.tts', { n: u.ttsChars * validRows }),
    ].filter(Boolean);
    return parts.length > 0
      ? t('batch.est.total', { rows: validRows, parts: parts.join(' · ') })
      : t('batch.est.local', { rows: validRows });
  }, [sop, inputs, validRows, t]);

  useEffect(() => {
    if (!window.zaowuAPI?.onBatchEvent) return undefined;
    return window.zaowuAPI.onBatchEvent((ev) => {
      if (!ev || typeof ev !== 'object') return;
      if (activeBatchIdRef.current && ev.batchId && ev.batchId !== activeBatchIdRef.current) return;
      if (ev.batchId && !activeBatchIdRef.current) activeBatchIdRef.current = ev.batchId;
      if (ev.snapshot) setSnapshot(ev.snapshot);
      if (ev.type === 'batch:row_waiting_review') setWaitingNote(t('batch.rowWaiting', { row: ev.rowIndex, node: ev.nodeTitle || ev.nodeId || t('batch.reviewNode') }));
      else if (['batch:row_completed', 'batch:row_failed', 'batch:completed', 'batch:cancelled'].includes(ev.type)) setWaitingNote('');
    });
  }, [t]);

  const runPreview = async ({ csvPath = '', csvText = '', fileName = '' }) => {
    setErrorMsg('');
    setConfirmOpen(false);
    setSource({ csvPath, csvText, fileName });
    if (!window.zaowuAPI?.previewBatchCsv) return setErrorMsg(t('batch.err.noPreview'));
    setBusy(true);
    try {
      const res = await window.zaowuAPI.previewBatchCsv({ sop, csvPath, csvText });
      if (res?.canceled) return;
      setPreview(res || null);
      if (res?.csvPath && !csvPath) setSource({ csvPath: res.csvPath, csvText, fileName: fileName || res.csvPath.split(/[\\/]/).pop() || '' });
      if (res && !res.ok && res.error) setErrorMsg(res.error);
    } catch (err) { setErrorMsg(err?.message || t('batch.err.previewFailed')); }
    finally { setBusy(false); }
  };

  const handlePickCsv = async () => {
    setErrorMsg('');
    if (!window.zaowuAPI?.pickDataFile) return fileInputRef.current?.click();
    try {
      const res = await window.zaowuAPI.pickDataFile();
      if (!res?.canceled && res?.path) await runPreview({ csvPath: res.path, csvText: '', fileName: res.path.split(/[\\/]/).pop() || res.path });
    } catch (err) { setErrorMsg(err?.message || t('batch.err.pickFailed')); }
  };

  const handleFileInput = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try { await runPreview({ csvPath: '', csvText: await file.text(), fileName: file.name }); }
    catch (err) { setErrorMsg(err?.message || t('batch.err.readFailed')); }
  };

  const launchBatch = async (failedOnly = false) => {
    setErrorMsg('');
    setConfirmOpen(false);
    setWaitingNote('');
    if (!window.zaowuAPI?.startBatchRun) return setErrorMsg(t('batch.err.noEngine'));
    setBusy(true);
    try {
      const prevId = snapshot?.batchId || '';
      const res = await window.zaowuAPI.startBatchRun({
        sop, csvPath: source.csvPath, csvText: source.csvText, projectId, reviewPolicy, failedOnly,
        ...(failedOnly && prevId ? { batchId: prevId, previousBatchId: prevId, previousRecords: snapshot?.records || [] } : {}),
      });
      if (res?.batchId) activeBatchIdRef.current = res.batchId;
      if (res?.snapshot) setSnapshot(res.snapshot);
    } catch (err) { setErrorMsg(err?.message || t('batch.err.startFailed')); }
    finally { setBusy(false); }
  };

  const handleCancel = async () => {
    if (!snapshot?.batchId) return;
    try {
      const res = await window.zaowuAPI?.cancelBatchRun?.(snapshot.batchId);
      if (res?.snapshot) setSnapshot(res.snapshot);
    } catch (err) { setErrorMsg(err?.message || t('batch.err.cancelFailed')); }
  };

  const handleOpenDir = () => {
    const target = snapshot?.manifestPath || snapshot?.batchDir || '';
    if (target) (window.zaowuAPI?.showInFolder || window.zaowuAPI?.openPath || window.zaowuAPI?.openFile)?.(target);
  };

  const canStart = Boolean(preview?.ok && preview?.canStart && invalidRows.length === 0 && !isRunning && !busy);
  const [batchLabelKey, batchCls] = BATCH_STATUS[snapshot?.status] || [snapshot?.status || 'batch.status.idle', ''];
  const batchLabel = t(batchLabelKey);

  return (
    <div className="u-grid u-g14 u-ac-start">
      <div className="u-bd u-r14 u-p14 u-bg u-grid u-g10">
        <div className="u-flex u-ac u-jb u-wrap u-g8">
          <div className="u-flex u-ac u-g8">
            <button type="button" className="zw-btn pri sm" disabled={isRunning || busy} onClick={handlePickCsv}><ZwIcon name="file-text" size={14} /><span>{t('batch.pickCsv')}</span></button>
            <input ref={fileInputRef} type="file" accept=".csv,text/csv" className="u-none" onChange={handleFileInput} />
            {source.fileName && <span className="u-fs12 u-c2 u-mono u-ellipsis">{source.fileName}</span>}
          </div>
          <div className="u-flex u-ac u-g8">
            <span className="u-fs12 u-c3">{t('batch.reviewPolicy')}</span>
            <div className="zw-seg" role="group" aria-label={t('batch.ariaPolicy')}>
              <button type="button" className={reviewPolicy === 'manual' ? 'on' : ''} disabled={isRunning} onClick={() => setReviewPolicy('manual')}>{t('batch.policy.manual')}</button>
              <button type="button" className={reviewPolicy === 'auto' ? 'on' : ''} disabled={isRunning} onClick={() => setReviewPolicy('auto')}>{t('batch.policy.auto')}</button>
            </div>
          </div>
        </div>
        <div className="u-fs12 u-c3 u-lh15">{estimateText}</div>
        {errorMsg && <div className="zw-badge err u-hauto u-p6-10 zw-shake">{errorMsg}</div>}
      </div>

      {preview && (
        <div className="u-bd u-r14 u-p14 u-grid u-g10">
          <div className="u-flex u-ac u-jb u-wrap u-g8">
            <b className="u-fs13">{t('batch.previewTitle')}</b>
            <div className="u-flex u-ac u-g6 u-wrap">
              <span className="zw-badge">{t('batch.totalRows', { n: preview.totalRows || 0 })}</span>
              <span className="zw-badge ok">{t('batch.validRows', { n: preview.validRows || 0 })}</span>
              {(preview.invalidRows || 0) > 0 && <span className="zw-badge err">{t('batch.invalidRows', { n: preview.invalidRows })}</span>}
            </div>
          </div>
          <div className="u-flex u-wrap u-g6">
            {(preview.columnMappings || []).map((m) => <span key={`${m.colIndex}-${m.fieldKey}`} className="zw-badge acc">{m.header} → {m.fieldLabel}</span>)}
            {(preview.missingRequiredFields || []).map((f) => <span key={f.key} className="zw-badge err">{t('batch.missingColumn', { label: f.label })}</span>)}
            {(preview.unmappedColumns || []).length > 0 && <span className="zw-badge">{t('batch.unmapped', { n: preview.unmappedColumns.length })}</span>}
          </div>
          {invalidRows.length > 0 && (
            <div className="u-grid u-g6">
              {invalidRows.slice(0, 12).map((row) => (
                <div key={row.rowIndex} className="u-flex u-ac u-g8 u-fs12 u-p6-10 u-r8 u-bg-err-soft">
                  <span className="zw-badge err">{t('batch.rowBadge', { n: row.rowIndex })}</span>
                  <span className="u-cerr u-f1">{(row.errors || []).join('；')}</span>
                </div>
              ))}
              {invalidRows.length > 12 && <span className="u-fs11 u-c3">{t('batch.folded', { n: invalidRows.length - 12 })}</span>}
            </div>
          )}
        </div>
      )}

      {confirmOpen && (
        <div className="u-bd u-r12 u-p12 u-surf2 u-flex u-ac u-jb u-wrap u-g10 zw-msg-enter">
          <div className="u-grid u-g4 u-fs12">
            <b className="u-c1">{t('batch.confirmTitle')}</b>
            <span className="u-c2">{t('batch.confirmBody', { rows: validRows, policy: reviewPolicy === 'auto' ? t('batch.policy.auto') : t('batch.policy.manual'), estimate: estimateText })}</span>
          </div>
          <div className="u-flex u-ac u-g8">
            <button type="button" className="zw-btn sm" onClick={() => setConfirmOpen(false)}>{t('batch.cancel')}</button>
            <button type="button" className="zw-btn pri sm" disabled={!canStart} onClick={() => launchBatch(false)}>{t('batch.confirmStart')}</button>
          </div>
        </div>
      )}

      <div className="u-flex u-ac u-g8 u-wrap">
        {isRunning ? (
          <button type="button" className="zw-btn danger" onClick={handleCancel}><ZwIcon name="square" size={14} /><span>{t('batch.stop')}</span></button>
        ) : (
          <button type="button" className="zw-btn pri" disabled={!canStart} onClick={() => setConfirmOpen(true)}><ZwIcon name="play" size={14} /><span>{t('batch.start')}</span></button>
        )}
        {!isRunning && (snapshot?.failedCount || 0) > 0 && (
          <button type="button" className="zw-btn" disabled={busy} onClick={() => launchBatch(true)}><ZwIcon name="history" size={14} /><span>{t('batch.retryFailed', { n: snapshot.failedCount })}</span></button>
        )}
      </div>

      {snapshot && (
        <div className="u-bd u-r14 u-p14 u-grid u-g10">
          <div className="u-flex u-ac u-jb u-wrap u-g8">
            <div className="u-flex u-ac u-g8"><b className="u-fs13">{t('batch.progressTitle')}</b><span className={`zw-badge ${batchCls}`}>{batchLabel}</span></div>
            <div className="u-flex u-ac u-g6 u-fs12 u-c2 zw-num"><span>{t('batch.doneLabel')} <AnimatedNumber value={snapshot.completedCount || 0} /></span><span>·</span><span>{t('batch.failedLabel')} <AnimatedNumber value={snapshot.failedCount || 0} /></span><span>·</span><span>{t('batch.totalLabel')} <AnimatedNumber value={snapshot.totalRows || 0} /></span></div>
          </div>
          {(() => {
            const total = Math.max(1, Number(snapshot.totalRows || 0));
            const finished = Math.min(total, Number(snapshot.completedCount || 0) + Number(snapshot.failedCount || 0));
            const ratio = snapshot.status === 'completed' ? 1 : Math.max(0, Math.min(1, finished / total));
            const pct = Math.round(ratio * 100);
            const fillCls = snapshot.status === 'completed'
              ? (snapshot.failedCount > 0 ? ' is-warn' : ' is-ok')
              : snapshot.status === 'cancelled'
                ? ' is-warn'
                : '';
            return (
              <div className="zw-prog-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
                <div className={`zw-prog-fill${fillCls}`} style={{ transform: `scaleX(${ratio})` }} />
              </div>
            );
          })()}
          {snapshot.activeRowIndex > 0 && isRunning && <div className="u-fs12 u-cacc zw-num">{t('batch.currentRow', { n: snapshot.activeRowIndex })}</div>}
          {waitingNote && <div className="zw-badge warn u-hauto u-p6-10">{waitingNote}</div>}
          <div className="u-grid u-g6">
            {(snapshot.records || []).map((rec) => {
              const [labelKey, cls] = ROW_STATUS[rec.status] || [rec.status || 'batch.rowStatus.unknown', ''];
              const label = t(labelKey);
              return (
                <div key={rec.rowIndex} className="u-flex u-ac u-g8 u-fs12 u-p6-10 u-r8 u-bg u-bd">
                  <span className="u-mono zw-num u-c2 u-nowrap">{t('batch.rowLabel', { n: rec.rowIndex })}</span>
                  <span className={`zw-badge ${cls}`}>{label}</span>
                  <span className="u-f1 u-ellipsis u-c3">{rec.error || rec.mp4Path || rec.outputDir || ''}</span>
                </div>
              );
            })}
          </div>
          {!isRunning && snapshot.manifestPath && (
            <div className="u-flex u-ac u-jb u-wrap u-g8 u-pt10 u-bt">
              <div className="u-minw0 u-f1 u-grid u-g4"><span className="u-fs12 u-fw5">{t('batch.manifest')}</span><span className="u-fs11 u-c3 u-mono u-ellipsis">{snapshot.manifestPath}</span></div>
              <button type="button" className="zw-btn sm" onClick={handleOpenDir}><ZwIcon name="folder-open" size={14} /><span>{t('batch.openDir')}</span></button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
