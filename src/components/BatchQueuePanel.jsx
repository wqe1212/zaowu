import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ZwIcon } from './Icons.jsx';
import AnimatedNumber from './AnimatedNumber.jsx';
import { estimateWorkflowCalls } from '../app/flow-helpers.js';

const ROW_STATUS = { pending: ['排队中', ''], running: ['执行中', 'acc'], completed: ['已完成', 'ok'], failed: ['失败', 'err'], cancelled: ['已中止', 'warn'], skipped: ['未执行', ''] };
const BATCH_STATUS = { running: ['串行执行中', 'acc'], cancelling: ['正在中止', 'warn'], completed: ['队列已完成', 'ok'], cancelled: ['队列已中止', 'warn'] };

export default function BatchQueuePanel({ sop, inputs, projectId = '' }) {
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
    if (validRows <= 0) return '选择有效 CSV 后将按有效行数计算预计总调用次数';
    const u = estimateWorkflowCalls(sop, inputs);
    const parts = [
      u.llmCalls > 0 && `文本 ${u.llmCalls * validRows} 次`,
      u.imageCalls > 0 && `图片 ${u.imageCalls * validRows} 张`,
      u.videoCalls > 0 && `视频 ${u.videoCalls * validRows} 段`,
      u.ttsChars > 0 && `配音约 ${u.ttsChars * validRows} 字`,
    ].filter(Boolean);
    return parts.length > 0 ? `预计总调用（${validRows} 条）：${parts.join(' · ')}` : `预计总调用（${validRows} 条）：本地处理（不消耗模型调用）`;
  }, [sop, inputs, validRows]);

  useEffect(() => {
    if (!window.zaowuAPI?.onBatchEvent) return undefined;
    return window.zaowuAPI.onBatchEvent((ev) => {
      if (!ev || typeof ev !== 'object') return;
      if (activeBatchIdRef.current && ev.batchId && ev.batchId !== activeBatchIdRef.current) return;
      if (ev.batchId && !activeBatchIdRef.current) activeBatchIdRef.current = ev.batchId;
      if (ev.snapshot) setSnapshot(ev.snapshot);
      if (ev.type === 'batch:row_waiting_review') setWaitingNote(`第 ${ev.rowIndex} 行等待人工审核：${ev.nodeTitle || ev.nodeId || '审核卡点'}`);
      else if (['batch:row_completed', 'batch:row_failed', 'batch:completed', 'batch:cancelled'].includes(ev.type)) setWaitingNote('');
    });
  }, []);

  const runPreview = async ({ csvPath = '', csvText = '', fileName = '' }) => {
    setErrorMsg('');
    setConfirmOpen(false);
    setSource({ csvPath, csvText, fileName });
    if (!window.zaowuAPI?.previewBatchCsv) return setErrorMsg('当前环境未连接批量 CSV 预览接口。');
    setBusy(true);
    try {
      const res = await window.zaowuAPI.previewBatchCsv({ sop, csvPath, csvText });
      if (res?.canceled) return;
      setPreview(res || null);
      if (res?.csvPath && !csvPath) setSource({ csvPath: res.csvPath, csvText, fileName: fileName || res.csvPath.split(/[\\/]/).pop() || '' });
      if (res && !res.ok && res.error) setErrorMsg(res.error);
    } catch (err) { setErrorMsg(err?.message || 'CSV 预览解析失败。'); }
    finally { setBusy(false); }
  };

  const handlePickCsv = async () => {
    setErrorMsg('');
    if (!window.zaowuAPI?.pickDataFile) return fileInputRef.current?.click();
    try {
      const res = await window.zaowuAPI.pickDataFile();
      if (!res?.canceled && res?.path) await runPreview({ csvPath: res.path, csvText: '', fileName: res.path.split(/[\\/]/).pop() || res.path });
    } catch (err) { setErrorMsg(err?.message || '打开文件选择器失败。'); }
  };

  const handleFileInput = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try { await runPreview({ csvPath: '', csvText: await file.text(), fileName: file.name }); }
    catch (err) { setErrorMsg(err?.message || '读取 CSV 文件失败。'); }
  };

  const launchBatch = async (failedOnly = false) => {
    setErrorMsg('');
    setConfirmOpen(false);
    setWaitingNote('');
    if (!window.zaowuAPI?.startBatchRun) return setErrorMsg('当前环境未连接批量出片引擎。');
    setBusy(true);
    try {
      const prevId = snapshot?.batchId || '';
      const res = await window.zaowuAPI.startBatchRun({
        sop, csvPath: source.csvPath, csvText: source.csvText, projectId, reviewPolicy, failedOnly,
        ...(failedOnly && prevId ? { batchId: prevId, previousBatchId: prevId, previousRecords: snapshot?.records || [] } : {}),
      });
      if (res?.batchId) activeBatchIdRef.current = res.batchId;
      if (res?.snapshot) setSnapshot(res.snapshot);
    } catch (err) { setErrorMsg(err?.message || '启动批量出片失败。'); }
    finally { setBusy(false); }
  };

  const handleCancel = async () => {
    if (!snapshot?.batchId) return;
    try {
      const res = await window.zaowuAPI?.cancelBatchRun?.(snapshot.batchId);
      if (res?.snapshot) setSnapshot(res.snapshot);
    } catch (err) { setErrorMsg(err?.message || '中止批量队列失败。'); }
  };

  const handleOpenDir = () => {
    const target = snapshot?.manifestPath || snapshot?.batchDir || '';
    if (target) (window.zaowuAPI?.showInFolder || window.zaowuAPI?.openPath || window.zaowuAPI?.openFile)?.(target);
  };

  const canStart = Boolean(preview?.ok && preview?.canStart && invalidRows.length === 0 && !isRunning && !busy);
  const [batchLabel, batchCls] = BATCH_STATUS[snapshot?.status] || [snapshot?.status || '待命', ''];

  return (
    <div className="u-grid u-g14 u-ac-start">
      <div className="u-bd u-r14 u-p14 u-bg u-grid u-g10">
        <div className="u-flex u-ac u-jb u-wrap u-g8">
          <div className="u-flex u-ac u-g8">
            <button type="button" className="zw-btn pri sm" disabled={isRunning || busy} onClick={handlePickCsv}><ZwIcon name="file-text" size={14} /><span>选择 CSV 文件</span></button>
            <input ref={fileInputRef} type="file" accept=".csv,text/csv" className="u-none" onChange={handleFileInput} />
            {source.fileName && <span className="u-fs12 u-c2 u-mono u-ellipsis">{source.fileName}</span>}
          </div>
          <div className="u-flex u-ac u-g8">
            <span className="u-fs12 u-c3">审核策略</span>
            <div className="zw-seg" role="group" aria-label="批量审核策略">
              <button type="button" className={reviewPolicy === 'manual' ? 'on' : ''} disabled={isRunning} onClick={() => setReviewPolicy('manual')}>逐条审核</button>
              <button type="button" className={reviewPolicy === 'auto' ? 'on' : ''} disabled={isRunning} onClick={() => setReviewPolicy('auto')}>全部自动放行</button>
            </div>
          </div>
        </div>
        <div className="u-fs12 u-c3 u-lh15">{estimateText}</div>
        {errorMsg && <div className="zw-badge err u-hauto u-p6-10 zw-shake">{errorMsg}</div>}
      </div>

      {preview && (
        <div className="u-bd u-r14 u-p14 u-grid u-g10">
          <div className="u-flex u-ac u-jb u-wrap u-g8">
            <b className="u-fs13">表格预览与校验</b>
            <div className="u-flex u-ac u-g6 u-wrap">
              <span className="zw-badge">总计 <AnimatedNumber value={preview.totalRows || 0} /> 行</span>
              <span className="zw-badge ok">有效 <AnimatedNumber value={preview.validRows || 0} /> 行</span>
              {(preview.invalidRows || 0) > 0 && <span className="zw-badge err">问题行 <AnimatedNumber value={preview.invalidRows} /> 行</span>}
            </div>
          </div>
          <div className="u-flex u-wrap u-g6">
            {(preview.columnMappings || []).map((m) => <span key={`${m.colIndex}-${m.fieldKey}`} className="zw-badge acc">{m.header} → {m.fieldLabel}</span>)}
            {(preview.missingRequiredFields || []).map((f) => <span key={f.key} className="zw-badge err">缺少必填列：{f.label}</span>)}
            {(preview.unmappedColumns || []).length > 0 && <span className="zw-badge">未映射 {preview.unmappedColumns.length} 列</span>}
          </div>
          {invalidRows.length > 0 && (
            <div className="u-grid u-g6">
              {invalidRows.slice(0, 12).map((row) => (
                <div key={row.rowIndex} className="u-flex u-ac u-g8 u-fs12 u-p6-10 u-r8 u-bg-err-soft">
                  <span className="zw-badge err">第 {row.rowIndex} 行</span>
                  <span className="u-cerr u-f1">{(row.errors || []).join('；')}</span>
                </div>
              ))}
              {invalidRows.length > 12 && <span className="u-fs11 u-c3">其余 {invalidRows.length - 12} 条问题行已折叠。</span>}
            </div>
          )}
        </div>
      )}

      {confirmOpen && (
        <div className="u-bd u-r12 u-p12 u-surf2 u-flex u-ac u-jb u-wrap u-g10 zw-msg-enter">
          <div className="u-grid u-g4 u-fs12">
            <b className="u-c1">确认启动串行批量出片？</b>
            <span className="u-c2">共 {validRows} 条任务 · 策略：{reviewPolicy === 'auto' ? '全部自动放行' : '逐条审核'} · {estimateText}</span>
          </div>
          <div className="u-flex u-ac u-g8">
            <button type="button" className="zw-btn sm" onClick={() => setConfirmOpen(false)}>取消</button>
            <button type="button" className="zw-btn pri sm" disabled={!canStart} onClick={() => launchBatch(false)}>确认启动</button>
          </div>
        </div>
      )}

      <div className="u-flex u-ac u-g8 u-wrap">
        {isRunning ? (
          <button type="button" className="zw-btn danger" onClick={handleCancel}><ZwIcon name="square" size={14} /><span>中止队列</span></button>
        ) : (
          <button type="button" className="zw-btn pri" disabled={!canStart} onClick={() => setConfirmOpen(true)}><ZwIcon name="play" size={14} /><span>开始批量出片</span></button>
        )}
        {!isRunning && (snapshot?.failedCount || 0) > 0 && (
          <button type="button" className="zw-btn" disabled={busy} onClick={() => launchBatch(true)}><ZwIcon name="history" size={14} /><span>仅重试失败行 ({snapshot.failedCount})</span></button>
        )}
      </div>

      {snapshot && (
        <div className="u-bd u-r14 u-p14 u-grid u-g10">
          <div className="u-flex u-ac u-jb u-wrap u-g8">
            <div className="u-flex u-ac u-g8"><b className="u-fs13">串行执行进度</b><span className={`zw-badge ${batchCls}`}>{batchLabel}</span></div>
            <div className="u-flex u-ac u-g6 u-fs12 u-c2 zw-num"><span>已完成 <AnimatedNumber value={snapshot.completedCount || 0} /></span><span>·</span><span>失败 <AnimatedNumber value={snapshot.failedCount || 0} /></span><span>·</span><span>总计 <AnimatedNumber value={snapshot.totalRows || 0} /></span></div>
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
          {snapshot.activeRowIndex > 0 && isRunning && <div className="u-fs12 u-cacc zw-num">当前正在执行第 {snapshot.activeRowIndex} 行任务...</div>}
          {waitingNote && <div className="zw-badge warn u-hauto u-p6-10">{waitingNote}</div>}
          <div className="u-grid u-g6">
            {(snapshot.records || []).map((rec) => {
              const [label, cls] = ROW_STATUS[rec.status] || [rec.status || '未知', ''];
              return (
                <div key={rec.rowIndex} className="u-flex u-ac u-g8 u-fs12 u-p6-10 u-r8 u-bg u-bd">
                  <span className="u-mono zw-num u-c2 u-nowrap">第 {rec.rowIndex} 行</span>
                  <span className={`zw-badge ${cls}`}>{label}</span>
                  <span className="u-f1 u-ellipsis u-c3">{rec.error || rec.mp4Path || rec.outputDir || ''}</span>
                </div>
              );
            })}
          </div>
          {!isRunning && snapshot.manifestPath && (
            <div className="u-flex u-ac u-jb u-wrap u-g8 u-pt10 u-bt">
              <div className="u-minw0 u-f1 u-grid u-g4"><span className="u-fs12 u-fw5">素材清单.csv 已生成</span><span className="u-fs11 u-c3 u-mono u-ellipsis">{snapshot.manifestPath}</span></div>
              <button type="button" className="zw-btn sm" onClick={handleOpenDir}><ZwIcon name="folder-open" size={14} /><span>打开所在目录</span></button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
