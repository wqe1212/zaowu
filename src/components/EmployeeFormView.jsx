import React, { useState, useEffect, useMemo, useRef } from 'react';
import { ZwIcon } from './Icons.jsx';
import { ZwSelect } from './ui/index.js';
import { usePresence } from '../hooks/usePresence.js';
import ReviewCard from './ReviewCard.jsx';
import ResultSummary from './ResultSummary.jsx';
import ProjectAssetsBar from './ProjectAssetsBar.jsx';
import BatchQueuePanel from './BatchQueuePanel.jsx';
import WorkflowErrorRecoveryCard from './WorkflowErrorRecoveryCard.jsx';
import { useI18n } from '../hooks/useI18n.js';

export default function EmployeeFormView({
  open = true,
  sop: rawSop,
  sops = [],
  activeSopPath = '',
  appState = null,
  onShowToast,
  slots,
  ffmpegInfo,
  projectId = '',
  collabConnected,
  pendingTaskCount = 0,
  inputs,
  runState,
  runningRunsBySopId = {},
  onInputsChange,
  onSwitchSop,
  onResetInputs,
  onConfigureSopForm,
  onStartRun,
  onResumeReview,
  onCancelRun,
  onRetryFailedNode,
  onFallbackLocalFailedNode,
  onSkipFailedNode,
  onInspectNode,
  onOpenModelSettings,
  onCopyMarkdown,
  onExportMarkdown,
  onOpenCollabTasks,
  onClose,
  language = 'zh-CN',
}) {
  const { t } = useI18n(language);
  const [formErr, setFormErr] = useState('');
  const [missingMap, setMissingMap] = useState({});
  const [tab, setTab] = useState('single');
  const [cachedSop, setCachedSop] = useState(rawSop);
  const reviewAnchorRef = useRef(null);
  const errorAnchorRef = useRef(null);
  const resultAnchorRef = useRef(null);
  const fieldContainerRefs = useRef({});
  const lastFocusedReviewKeyRef = useRef('');
  const lastFocusedErrorKeyRef = useRef('');
  const lastFocusedCompleteRunRef = useRef('');

  const activeOpen = Boolean(open && rawSop);
  const { mounted, state } = usePresence(activeOpen, 170);

  useEffect(() => {
    if (rawSop) setCachedSop(rawSop);
  }, [rawSop]);

  const sop = rawSop || cachedSop;
  const currentSopId = sop?.meta?.id || '';

  // 切换 SOP 时清空旧的必填校验拦截态
  useEffect(() => {
    setFormErr('');
    setMissingMap({});
  }, [currentSopId, activeSopPath]);

  useEffect(() => {
    if (!activeOpen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[role="alertdialog"]')) return;
        e.preventDefault();
        e.stopPropagation();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeOpen, onClose]);

  const validSops = useMemo(
    () => (Array.isArray(sops) ? sops.filter((item) => item && item.ok && item.sop) : []),
    [sops],
  );

  // 严格按 sopId 隔离运行态：仅当运行态归属当前 SOP 时渲染对应进度/审核卡/错误恢复卡
  const isRunForCurrentSop = Boolean(
    runState
    && runState.status
    && runState.status !== 'idle'
    && (!runState.sopId || !currentSopId || runState.sopId === currentSopId),
  );
  const effectiveRunState = isRunForCurrentSop ? runState : null;

  // 若另有其他 SOP 正在后台运行，提供一键切回条，避免员工找不到后台任务
  const otherRunningEntry = useMemo(() => {
    const entries = Object.values(runningRunsBySopId || {}).filter(
      (item) => item && item.sopId && item.sopId !== currentSopId && (item.isRunning || item.isWaitingReview || item.status === 'running' || item.status === 'waiting_review'),
    );
    if (entries.length > 0) return entries[0];
    if (
      runState
      && runState.sopId
      && currentSopId
      && runState.sopId !== currentSopId
      && (runState.status === 'running' || runState.status === 'waiting_review')
    ) {
      return {
        sopId: runState.sopId,
        sopName: runState.sopName || t('employee.backendWorkflow'),
        status: runState.status,
        isWaitingReview: runState.status === 'waiting_review',
        completedCount: runState.completedCount || 0,
        totalCount: runState.totalCount || 0,
        stepText: Number(runState.totalCount) > 0 ? `${runState.completedCount || 0}/${runState.totalCount}` : '',
        activeProgress: runState.activeProgress || null,
      };
    }
    return null;
  }, [runningRunsBySopId, currentSopId, runState, t]);

  const reviewNodeId = effectiveRunState?.reviewPending?.nodeId || '';
  const runStatus = effectiveRunState?.status || 'idle';
  const failedNodeId = effectiveRunState?.failedNodeId || '';
  const runId = effectiveRunState?.runId || '';

  // 审核卡点出现时自动置顶并平滑滚动聚焦到视口
  useEffect(() => {
    if (!activeOpen || tab !== 'single' || !reviewNodeId) {
      if (!reviewNodeId) lastFocusedReviewKeyRef.current = '';
      return;
    }
    const focusKey = `${runId}:${reviewNodeId}`;
    if (lastFocusedReviewKeyRef.current === focusKey) return;
    lastFocusedReviewKeyRef.current = focusKey;
    requestAnimationFrame(() => {
      reviewAnchorRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
  }, [activeOpen, tab, reviewNodeId, runId]);

  // 节点报错时自动滚动聚焦错误恢复卡
  useEffect(() => {
    if (!activeOpen || tab !== 'single' || runStatus !== 'error') {
      if (runStatus !== 'error') lastFocusedErrorKeyRef.current = '';
      return;
    }
    const focusKey = `${runId}:${failedNodeId}:${effectiveRunState?.error || ''}`;
    if (lastFocusedErrorKeyRef.current === focusKey) return;
    lastFocusedErrorKeyRef.current = focusKey;
    requestAnimationFrame(() => {
      errorAnchorRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
  }, [activeOpen, tab, runStatus, failedNodeId, runId, effectiveRunState?.error]);

  // 成片完成时自动滚动聚焦结果摘要卡
  useEffect(() => {
    if (!activeOpen || tab !== 'single' || runStatus !== 'completed') {
      if (runStatus !== 'completed') lastFocusedCompleteRunRef.current = '';
      return;
    }
    const focusKey = `${runId}:completed`;
    if (lastFocusedCompleteRunRef.current === focusKey) return;
    lastFocusedCompleteRunRef.current = focusKey;
    requestAnimationFrame(() => {
      resultAnchorRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
  }, [activeOpen, tab, runStatus, runId]);

  if (!mounted || !sop) return null;

  const isRunning = runStatus === 'running' || runStatus === 'waiting_review';
  const sopInputsSchema = Array.isArray(sop.inputs) ? sop.inputs : [];
  const sopNodes = Array.isArray(sop.nodes) ? sop.nodes : [];

  const totalSteps = Number(effectiveRunState?.totalCount) || sopNodes.length;
  const completedSteps = runStatus === 'completed'
    ? totalSteps
    : (Number.isFinite(Number(effectiveRunState?.completedCount)) && effectiveRunState?.completedCount > 0
      ? Number(effectiveRunState.completedCount)
      : sopNodes.filter((n) => ['done', 'skipped'].includes(effectiveRunState?.nodeStates?.[n.id])).length);
  const progressPercent = totalSteps > 0 ? Math.min(100, Math.round((completedSteps / totalSteps) * 100)) : 0;

  const currentRunningNodeId = effectiveRunState?.currentNodeId
    || sopNodes.find((n) => effectiveRunState?.nodeStates?.[n.id] === 'running')?.id
    || '';
  const activeProgress = effectiveRunState?.activeProgress
    || (currentRunningNodeId ? effectiveRunState?.nodeProgress?.[currentRunningNodeId] : null)
    || null;
  const skippedSet = new Set(Array.isArray(effectiveRunState?.skippedNodeIds) ? effectiveRunState.skippedNodeIds : []);

  const readFieldValue = (field) => {
    if (inputs && Object.prototype.hasOwnProperty.call(inputs, field.key)) {
      return inputs[field.key] ?? '';
    }
    if (field.type === 'select' && Array.isArray(field.options) && field.options.length > 0) {
      return field.defaultValue && field.options.includes(field.defaultValue)
        ? field.defaultValue
        : field.options[0];
    }
    return field.defaultValue ?? '';
  };

  const handleFieldValueChange = (fieldKey, nextVal) => {
    const nextInputs = { ...(inputs || {}), [fieldKey]: nextVal };
    onInputsChange?.(nextInputs);
    if (missingMap[fieldKey] && String(nextVal || '').trim()) {
      const nextMissing = { ...missingMap };
      delete nextMissing[fieldKey];
      setMissingMap(nextMissing);
      const remainLabels = Object.values(nextMissing);
      setFormErr(remainLabels.length > 0 ? t('employee.requiredMissing', { list: remainLabels.join(', ') }) : '');
    }
  };

  const handleRun = (e) => {
    e.preventDefault();
    const nextMissing = {};
    let firstBadKey = '';
    sopInputsSchema.forEach((f) => {
      if (!f.required) return;
      const val = String(readFieldValue(f) ?? '').trim();
      if (!val) {
        nextMissing[f.key] = f.label || f.key;
        if (!firstBadKey) firstBadKey = f.key;
      }
    });
    const missingLabels = Object.values(nextMissing);
    if (missingLabels.length > 0) {
      setMissingMap(nextMissing);
      setFormErr(t('employee.requiredMissing', { list: missingLabels.join(', ') }));
      if (firstBadKey && fieldContainerRefs.current[firstBadKey]) {
        const box = fieldContainerRefs.current[firstBadKey];
        box.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        box.querySelector?.('input, textarea, select')?.focus?.();
      }
      return;
    }
    setMissingMap({});
    setFormErr('');
    onStartRun?.('');
  };

  const handlePickFile = async (key) => {
    const res = window.zaowuAPI?.pickAnyFiles
      ? await window.zaowuAPI.pickAnyFiles({ mode: 'files' })
      : await window.zaowuAPI?.pickDataFile?.();
    const pickedPath = res?.path || res?.paths?.[0];
    if (!res?.canceled && pickedPath) {
      handleFieldValueChange(key, pickedPath);
    }
  };

  const handlePickFolder = async (key) => {
    const res = await window.zaowuAPI?.pickFolder?.();
    if (!res?.canceled && res.path) {
      handleFieldValueChange(key, res.path);
    }
  };

  const handleSelectTemplateChange = (e) => {
    const nextPath = e.target.value;
    const found = validSops.find((item) => item.filePath === nextPath || item.sop?.meta?.id === nextPath);
    if (found && onSwitchSop) {
      const runningMeta = found.sop?.meta?.id ? runningRunsBySopId?.[found.sop.meta.id] : null;
      onSwitchSop(found, runningMeta || null);
    }
  };

  const selectedSopValue = validSops.find((item) => item.filePath === activeSopPath)?.filePath
    || validSops.find((item) => item.sop?.meta?.id === currentSopId)?.filePath
    || '';

  return (
    <div className="zw-ov" data-state={state} role="dialog" aria-modal="true" aria-label={t('employee.ariaDialog')} onClick={onClose}>
      <div className="zw-big" data-state={state} onClick={(e) => e.stopPropagation()}>
        <div className="zw-big-h">
          <ZwIcon name="list-checks" size={18} />
          <b className="u-nowrap">{t('employee.title')}</b>

          {validSops.length > 0 && onSwitchSop ? (
            <ZwSelect
              size="sm"
              className="zw-form-sop-sel"
              ariaLabel={t('employee.ariaSwitch')}
              value={selectedSopValue}
              onChange={handleSelectTemplateChange}
              options={[
                ...(!selectedSopValue && sop.meta?.name ? [{ value: '', label: sop.meta.name }] : []),
                ...validSops.map((item) => {
                  const sid = item.sop?.meta?.id || '';
                  const rMeta = sid ? runningRunsBySopId?.[sid] : null;
                  const runTag = rMeta
                    ? (rMeta.isWaitingReview ? t('employee.runTagWaiting') : t('employee.runTagRunning', { step: rMeta.stepText || '' }))
                    : '';
                  return {
                    value: item.filePath,
                    label: (item.sop?.meta?.name || item.fileName) + runTag,
                  };
                }),
              ]}
            />
          ) : (
            <span className="u-ellipsis u-fw5 u-c1">{sop.meta?.name}</span>
          )}

          <span className={`u-fs11 ${collabConnected ? 'u-cok' : 'u-c3'}`}>
            {collabConnected ? t('employee.collab') : t('employee.localMode')}
          </span>

          <span className="sp" />

          {tab === 'single' && sopInputsSchema.length > 0 && onResetInputs && (
            <button
              type="button"
              className="zw-btn sm ghost"
              disabled={isRunning}
              title={t('employee.resetTitle')}
              onClick={() => {
                setFormErr('');
                setMissingMap({});
                onResetInputs();
              }}
            >
              <ZwIcon name="rotate-ccw" size={13} />
              <span>{t('employee.reset')}</span>
            </button>
          )}

          <div className="zw-seg" role="tablist" aria-label={t('employee.ariaTabs')}>
            <button type="button" role="tab" aria-selected={tab === 'single'} className={tab === 'single' ? 'on' : ''} onClick={() => setTab('single')}>
              {t('employee.tabSingle')}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'batch'} className={tab === 'batch' ? 'on' : ''} onClick={() => setTab('batch')}>
              {t('employee.tabBatch')}
            </button>
          </div>
          <button type="button" className="zw-ib" onClick={onClose} title={t('employee.closeTitle')}>
            <ZwIcon name="x" size={18} />
          </button>
        </div>

        <div className="zw-big-b">
          {tab === 'batch' ? (
            <BatchQueuePanel sop={sop} inputs={inputs} projectId={projectId} language={language} />
          ) : (
            <div className="u-grid u-g16">
              {/* 后台其他 SOP 运行中提示条，支持 1 秒切回查看进度或审核 */}
              {otherRunningEntry && onSwitchSop && (
                <div className="zw-form-bg-bar" role="status">
                  <ZwIcon
                    name={otherRunningEntry.isWaitingReview ? 'clipboard-check' : 'loader-circle'}
                    size={14}
                    className={otherRunningEntry.isWaitingReview ? '' : 'zw-spin'}
                  />
                  <span className="u-f1 u-minw0 u-ellipsis">
                    {t('employee.bgName', { name: otherRunningEntry.sopName || otherRunningEntry.sopId })}
                    {otherRunningEntry.isWaitingReview ? t('employee.bgWaiting') : t('employee.bgExecuting')}
                    {otherRunningEntry.stepText ? t('employee.bgSteps', { step: otherRunningEntry.stepText }) : ''}
                    {otherRunningEntry.activeProgress?.label ? ` · ${otherRunningEntry.activeProgress.label}` : ''}
                  </span>
                  <button
                    type="button"
                    className="zw-btn sm"
                    onClick={() => {
                      const targetItem = validSops.find((w) => w.sop?.meta?.id === otherRunningEntry.sopId);
                      if (targetItem) onSwitchSop(targetItem, otherRunningEntry);
                    }}
                  >
                    <span>{t('employee.switchBack')}</span>
                  </button>
                </div>
              )}

              {/* 审核卡点态：置顶渲染并自动平滑滚动聚焦 */}
              {effectiveRunState?.reviewPending && (
                <div ref={reviewAnchorRef} className="zw-form-embedded-card zw-form-review-focus">
                  <ReviewCard
                    pending={effectiveRunState.reviewPending}
                    sop={sop}
                    nodeOutputs={effectiveRunState?.nodeOutputs || {}}
                    onConfirm={onResumeReview}
                    onCancel={onCancelRun}
                    onInspectNode={onInspectNode ? (nid) => {
                      onClose?.();
                      onInspectNode(nid);
                    } : undefined}
                  />
                </div>
              )}

              {/* 错误恢复卡态：完整三动作错误恢复卡（替换单行红字） */}
              {runStatus === 'error' && effectiveRunState && (
                <div ref={errorAnchorRef} className="zw-form-embedded-card">
                  <WorkflowErrorRecoveryCard
                    embedded
                    runState={effectiveRunState}
                    sop={sop}
                    appState={appState}
                    onShowToast={onShowToast}
                    onRetryFailedNode={onRetryFailedNode}
                    onFallbackLocalFailedNode={onFallbackLocalFailedNode}
                    onSkipFailedNode={onSkipFailedNode}
                    onInspectFailedNode={onInspectNode ? (nid) => {
                      onClose?.();
                      onInspectNode(nid);
                    } : undefined}
                    onOpenModelSettings={onOpenModelSettings ? () => {
                      onClose?.();
                      onOpenModelSettings();
                    } : undefined}
                  />
                </div>
              )}

              <form onSubmit={handleRun} className="zw-formrun-grid">
                <div className="u-grid u-g14 u-ac-start">
                  <div className="u-fs12 u-c3 u-lh16">
                    {t('employee.intro')}
                    {collabConnected ? t('employee.introCollab') : t('employee.introLocal')}
                  </div>

                  <ProjectAssetsBar projectId={projectId} sop={sop} inputs={inputs} onInputsChange={onInputsChange} />

                  {sopInputsSchema.length === 0 ? (
                    <div className="zw-form-empty-box">
                      <div className="u-flex u-ac u-g8">
                        <ZwIcon name="info" size={16} />
                        <b className="u-fs13">{t('employee.emptyTitle')}</b>
                      </div>
                      <div className="u-fs12 u-c2 u-lh155">
                        {t('employee.emptyBody')}
                      </div>
                      {onConfigureSopForm && (
                        <div>
                          <button
                            type="button"
                            className="zw-btn sm"
                            onClick={() => {
                              onClose?.();
                              onConfigureSopForm();
                            }}
                          >
                            <ZwIcon name="sliders-horizontal" size={13} />
                            <span>{t('employee.configure')}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    sopInputsSchema.map((field) => {
                      const isFolder = field.type === 'folder';
                      const isFile = field.type === 'file';
                      const val = readFieldValue(field);
                      const isBad = Boolean(missingMap[field.key]);

                      return (
                        <div
                          key={field.key}
                          ref={(el) => {
                            if (el) fieldContainerRefs.current[field.key] = el;
                            else delete fieldContainerRefs.current[field.key];
                          }}
                        >
                          <label className="u-flex u-ac u-g6 u-fs12 u-c2 u-mb5">
                            <span className="u-fw5">{field.label || field.key}</span>
                            {field.required && <span className="zw-badge err">{t('employee.required')}</span>}
                          </label>
                          {field.type === 'textarea' ? (
                            <textarea
                              className={`zw-ta${isBad ? ' bad' : ''}`}
                              rows={field.key === 'parsedLines' ? 5 : 3}
                              value={val}
                              placeholder={field.placeholder || t('employee.placeholder', { label: field.label || field.key })}
                              onChange={(e) => handleFieldValueChange(field.key, e.target.value)}
                            />
                          ) : field.type === 'select' && Array.isArray(field.options) && field.options.length > 0 ? (
                            <ZwSelect
                              className={isBad ? 'bad' : ''}
                              ariaLabel={field.label || field.key}
                              value={val}
                              onValueChange={(nextVal) => handleFieldValueChange(field.key, nextVal)}
                              options={field.options.map((opt) => ({ value: opt, label: opt }))}
                            />
                          ) : (
                            <div className="u-flex u-g8">
                              <input
                                type="text"
                                className={`zw-inp${isBad ? ' bad' : ''}`}
                                value={val}
                                placeholder={field.placeholder || t('employee.placeholder', { label: field.label || field.key })}
                                onChange={(e) => handleFieldValueChange(field.key, e.target.value)}
                              />
                              {isFolder && (
                                <button type="button" className="zw-btn sm" onClick={() => handlePickFolder(field.key)}>
                                  <ZwIcon name="folder" size={13} />
                                  <span>{t('employee.pickFolder')}</span>
                                </button>
                              )}
                              {!isFolder && isFile && (
                                <button type="button" className="zw-btn sm" onClick={() => handlePickFile(field.key)}>
                                  <ZwIcon name="file-text" size={13} />
                                  <span>{t('employee.pickFile')}</span>
                                </button>
                              )}
                            </div>
                          )}
                          {isBad && (
                            <div className="u-fs11 u-cerr u-mt4" role="alert">
                              {t('employee.requiredMissingOne', { label: field.label || field.key })}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}

                  {formErr && (
                    <div className="zw-err-banner" role="alert">
                      <ZwIcon name="triangle-alert" size={14} />
                      <span>{formErr}</span>
                    </div>
                  )}
                </div>

                <div className="u-grid u-g12 u-ac-start">
                  <div className="u-bd u-r14 u-p14 u-bg">
                    <b className="u-fs13 u-block u-mb8">{t('employee.capTitle')}</b>
                    <div className="u-grid u-g6 u-fs12 u-c2">
                      <div className="u-flex u-jb u-g8">
                        <span className="u-c3 u-shrink0">{t('employee.capText')}</span>
                        <span className="u-ellipsis">{slots?.llm || t('employee.capDefaultRules')}</span>
                      </div>
                      <div className="u-flex u-jb u-g8">
                        <span className="u-c3 u-shrink0">{t('employee.capImage')}</span>
                        <span className="u-ellipsis">{slots?.image || t('employee.capImageDefault')}</span>
                      </div>
                      <div className="u-flex u-jb u-g8">
                        <span className="u-c3 u-shrink0">{t('employee.capVideo')}</span>
                        <span className="u-ellipsis">{slots?.video || t('employee.capVideoDefault')}</span>
                      </div>
                      <div className="u-flex u-jb u-g8">
                        <span className="u-c3 u-shrink0">{t('employee.capCompose')}</span>
                        <span className={ffmpegInfo?.ok ? 'u-cok' : 'u-cwarn'}>
                          {ffmpegInfo?.ok ? t('employee.capFfmpeg') : t('employee.capNoFfmpeg')}
                        </span>
                      </div>
                    </div>
                  </div>

                  {effectiveRunState && (
                    <div className="u-bd u-r14 u-p14 u-grid u-g10">
                      <div className="u-flex u-ac u-jb u-g8">
                        <b className="u-fs13">{t('employee.progress')}</b>
                        <span
                          className={`zw-badge zw-num ${
                            runStatus === 'completed'
                              ? 'ok'
                              : runStatus === 'waiting_review'
                                ? 'warn'
                                : runStatus === 'error'
                                  ? 'err'
                                  : 'acc'
                          }`}
                        >
                          {t('employee.steps', { done: completedSteps, total: totalSteps })}
                        </span>
                      </div>

                      <div className="zw-form-prog-track" aria-hidden="true">
                        <div
                          className={`zw-form-prog-fill${runStatus === 'completed' ? ' is-ok' : runStatus === 'error' ? ' is-err' : runStatus === 'waiting_review' ? ' is-warn' : ''}`}
                          style={{ width: `${progressPercent}%` }}
                        />
                      </div>

                      {activeProgress?.label && runStatus === 'running' && (
                        <div className="zw-form-subprog" role="status">
                          <ZwIcon name="loader-circle" size={12} className="zw-spin" />
                          <span className="u-ellipsis u-f1">{activeProgress.label}</span>
                          {Number(activeProgress.total) > 0 && (
                            <span className="zw-mono zw-num u-c3">
                              {activeProgress.current || 0}/{activeProgress.total}
                            </span>
                          )}
                        </div>
                      )}

                      <div className="u-grid u-g6">
                        {sopNodes.map((n) => {
                          const rawNodeSt = effectiveRunState.nodeStates?.[n.id] || 'idle';
                          const st = skippedSet.has(n.id) ? 'skipped' : rawNodeSt;
                          const nodeProg = effectiveRunState.nodeProgress?.[n.id];
                          const icon = st === 'done'
                            ? 'circle-check'
                            : st === 'skipped'
                              ? 'arrow-right'
                              : st === 'running'
                                ? 'loader-circle'
                                : st === 'waiting_review'
                                  ? 'clipboard-check'
                                  : st === 'error'
                                    ? 'circle-x'
                                    : 'circle-dashed';
                          const statusLabel = st === 'running'
                            ? t('employee.nodeRunning')
                            : st === 'waiting_review'
                              ? t('employee.nodeWaiting')
                              : st === 'done'
                                ? t('employee.nodeDone')
                                : st === 'skipped'
                                  ? t('employee.nodeSkipped')
                                  : st === 'error'
                                    ? t('employee.nodeError')
                                    : t('employee.nodeQueued');

                          return (
                            <div key={n.id} className="u-grid u-g2">
                              <div className="u-flex u-ac u-g8 u-fs12">
                                <ZwIcon name={icon} size={14} className={st === 'running' ? 'zw-spin' : ''} />
                                <span className="u-ellipsis u-f1">{n.title}</span>
                                <span
                                  className={
                                    st === 'error'
                                      ? 'u-cerr'
                                      : st === 'waiting_review'
                                        ? 'u-cgate'
                                        : st === 'done'
                                          ? 'u-cok'
                                          : st === 'running'
                                            ? 'u-cacc'
                                            : 'u-c3'
                                  }
                                >
                                  {statusLabel}
                                </span>
                              </div>
                              {st === 'running' && nodeProg?.label && (
                                <div className="zw-form-node-sub zw-num">
                                  {nodeProg.label}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="u-bd u-r14 u-p14">
                    <b className="u-fs13 u-block u-mb6">
                      {t('employee.inbox', { n: (effectiveRunState?.reviewPending ? 1 : 0) + pendingTaskCount })}
                    </b>
                    {effectiveRunState?.reviewPending ? (
                      <div className="u-grid u-g8">
                        <div className="u-fs12 u-cgate u-lh145">
                          {t('employee.stuckAt', { node: effectiveRunState.reviewPending.nodeTitle })}
                        </div>
                        <button
                          type="button"
                          className="zw-btn sm"
                          onClick={() => reviewAnchorRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })}
                        >
                          <ZwIcon name="clipboard-check" size={13} />
                          <span>{t('employee.locate')}</span>
                        </button>
                      </div>
                    ) : pendingTaskCount > 0 && onOpenCollabTasks ? (
                      <button type="button" className="zw-btn sm" onClick={onOpenCollabTasks}>
                        {t('employee.collabTasks', { n: pendingTaskCount })}
                      </button>
                    ) : (
                      <div className="u-fs12 u-c3 u-lh15">
                        {t('employee.noTodos')}
                      </div>
                    )}
                  </div>

                  {isRunning ? (
                    <div className="u-grid u-g6">
                      <button type="button" className="zw-btn danger u-h38" onClick={onCancelRun}>
                        <ZwIcon name="square" size={14} />
                        <span>{t('employee.abort')}</span>
                      </button>
                      <div className="u-fs11 u-c3 u-tc u-lh145">
                        {t('employee.keepRunning')}
                      </div>
                    </div>
                  ) : (
                    <button type="submit" className="zw-btn pri u-h38">
                      <ZwIcon name="play" size={14} />
                      <span>{t('employee.run')}</span>
                    </button>
                  )}
                </div>
              </form>

              {/* 成片交付态：展开 ResultSummary 预览 1080P MP4、时长、导出脚本与打开文件夹 */}
              {runStatus === 'completed' && effectiveRunState && (
                <div ref={resultAnchorRef} className="zw-form-embedded-card">
                  <ResultSummary
                    sop={sop}
                    nodeOutputs={effectiveRunState.nodeOutputs}
                    onCopyMarkdown={onCopyMarkdown}
                    onExportMarkdown={onExportMarkdown}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
