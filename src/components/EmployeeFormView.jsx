import React, { useState, useEffect, useMemo, useRef } from 'react';
import { ZwIcon } from './Icons.jsx';
import { usePresence } from '../hooks/usePresence.js';
import ReviewCard from './ReviewCard.jsx';
import ResultSummary from './ResultSummary.jsx';
import ProjectAssetsBar from './ProjectAssetsBar.jsx';
import BatchQueuePanel from './BatchQueuePanel.jsx';
import WorkflowErrorRecoveryCard from './WorkflowErrorRecoveryCard.jsx';

export default function EmployeeFormView({
  open = true,
  sop: rawSop,
  sops = [],
  activeSopPath = '',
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
}) {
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
        sopName: runState.sopName || '后台工作流',
        status: runState.status,
        isWaitingReview: runState.status === 'waiting_review',
        completedCount: runState.completedCount || 0,
        totalCount: runState.totalCount || 0,
        stepText: Number(runState.totalCount) > 0 ? `${runState.completedCount || 0}/${runState.totalCount}` : '',
        activeProgress: runState.activeProgress || null,
      };
    }
    return null;
  }, [runningRunsBySopId, currentSopId, runState]);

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
      setFormErr(remainLabels.length > 0 ? `请先填写必填项：${remainLabels.join('、')}` : '');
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
      setFormErr(`请先填写必填项：${missingLabels.join('、')}`);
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
    <div className="zw-ov" data-state={state} role="dialog" aria-modal="true" aria-label="固定 SOP 工单发起台" onClick={onClose}>
      <div className="zw-big" data-state={state} onClick={(e) => e.stopPropagation()}>
        <div className="zw-big-h">
          <ZwIcon name="list-checks" size={18} />
          <b className="u-nowrap">SOP 填单台</b>

          {validSops.length > 0 && onSwitchSop ? (
            <select
              className="zw-sel zw-form-sop-sel"
              aria-label="切换 SOP 模板"
              value={selectedSopValue}
              onChange={handleSelectTemplateChange}
            >
              {!selectedSopValue && sop.meta?.name && (
                <option value="">{sop.meta.name}</option>
              )}
              {validSops.map((item) => {
                const sid = item.sop?.meta?.id || '';
                const rMeta = sid ? runningRunsBySopId?.[sid] : null;
                const runTag = rMeta
                  ? (rMeta.isWaitingReview ? ' [待审核]' : ` [运行中 ${rMeta.stepText || ''}]`)
                  : '';
                return (
                  <option key={item.filePath} value={item.filePath}>
                    {(item.sop?.meta?.name || item.fileName) + runTag}
                  </option>
                );
              })}
            </select>
          ) : (
            <span className="u-ellipsis u-fw5 u-c1">{sop.meta?.name}</span>
          )}

          <span className={`u-fs11 ${collabConnected ? 'u-cok' : 'u-c3'}`}>
            {collabConnected ? '团队协同流转' : '运行模式：本机直出成片'}
          </span>

          <span className="sp" />

          {tab === 'single' && sopInputsSchema.length > 0 && onResetInputs && (
            <button
              type="button"
              className="zw-btn sm ghost"
              disabled={isRunning}
              title="清除本 SOP 上次草稿并恢复默认参数"
              onClick={() => {
                setFormErr('');
                setMissingMap({});
                onResetInputs();
              }}
            >
              <ZwIcon name="rotate-ccw" size={13} />
              <span>重置默认</span>
            </button>
          )}

          <div className="zw-seg" role="tablist" aria-label="工单模式切换">
            <button type="button" role="tab" aria-selected={tab === 'single'} className={tab === 'single' ? 'on' : ''} onClick={() => setTab('single')}>
              单条填单
            </button>
            <button type="button" role="tab" aria-selected={tab === 'batch'} className={tab === 'batch' ? 'on' : ''} onClick={() => setTab('batch')}>
              批量队列
            </button>
          </div>
          <button type="button" className="zw-ib" onClick={onClose} title="关闭窗口（后台任务照常运行）">
            <ZwIcon name="x" size={18} />
          </button>
        </div>

        <div className="zw-big-b">
          {tab === 'batch' ? (
            <BatchQueuePanel sop={sop} inputs={inputs} projectId={projectId} />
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
                    「{otherRunningEntry.sopName || otherRunningEntry.sopId}」正在后台
                    {otherRunningEntry.isWaitingReview ? '等待人工审核' : '执行中'}
                    {otherRunningEntry.stepText ? `（${otherRunningEntry.stepText} 步）` : ''}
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
                    <span>切回查看</span>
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
                    填写参数提交即按此固定 SOP 发起创作工单；草稿自动记忆，关窗后后台照跑不丢状态。
                    {collabConnected
                      ? ' 流程遇到审核卡点会自动推送给对应岗位同事批阅交棒。'
                      : ' 流程将在审核卡点暂停等你确认，通过后直出 1080P MP4。'}
                  </div>

                  <ProjectAssetsBar projectId={projectId} sop={sop} inputs={inputs} onInputsChange={onInputsChange} />

                  {sopInputsSchema.length === 0 ? (
                    <div className="zw-form-empty-box">
                      <div className="u-flex u-ac u-g8">
                        <ZwIcon name="info" size={16} />
                        <b className="u-fs13">当前 SOP 暂无表单项</b>
                      </div>
                      <div className="u-fs12 u-c2 u-lh155">
                        可直接点击右侧「一键生成 1080P 成片」立即运行，或前往专家画布配置员工填单字段。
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
                            <span>去配置表单项</span>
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
                            {field.required && <span className="zw-badge err">必填</span>}
                          </label>
                          {field.type === 'textarea' ? (
                            <textarea
                              className={`zw-ta${isBad ? ' bad' : ''}`}
                              rows={field.key === 'parsedLines' ? 5 : 3}
                              value={val}
                              placeholder={field.placeholder || `请输入${field.label || field.key}...`}
                              onChange={(e) => handleFieldValueChange(field.key, e.target.value)}
                            />
                          ) : field.type === 'select' && Array.isArray(field.options) && field.options.length > 0 ? (
                            <select
                              className={`zw-sel${isBad ? ' bad' : ''}`}
                              value={val}
                              onChange={(e) => handleFieldValueChange(field.key, e.target.value)}
                            >
                              {field.options.map((opt) => (
                                <option key={opt} value={opt}>{opt}</option>
                              ))}
                            </select>
                          ) : (
                            <div className="u-flex u-g8">
                              <input
                                type="text"
                                className={`zw-inp${isBad ? ' bad' : ''}`}
                                value={val}
                                placeholder={field.placeholder || `请输入${field.label || field.key}...`}
                                onChange={(e) => handleFieldValueChange(field.key, e.target.value)}
                              />
                              {isFolder && (
                                <button type="button" className="zw-btn sm" onClick={() => handlePickFolder(field.key)}>
                                  <ZwIcon name="folder" size={13} />
                                  <span>选文件夹</span>
                                </button>
                              )}
                              {!isFolder && isFile && (
                                <button type="button" className="zw-btn sm" onClick={() => handlePickFile(field.key)}>
                                  <ZwIcon name="file-text" size={13} />
                                  <span>选文件</span>
                                </button>
                              )}
                            </div>
                          )}
                          {isBad && (
                            <div className="u-fs11 u-cerr u-mt4" role="alert">
                              请先填写必填项「{field.label || field.key}」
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
                    <b className="u-fs13 u-block u-mb8">将启用的成片能力</b>
                    <div className="u-grid u-g6 u-fs12 u-c2">
                      <div className="u-flex u-jb u-g8">
                        <span className="u-c3 u-shrink0">文字编导</span>
                        <span className="u-ellipsis">{slots?.llm || '内置导演规则'}</span>
                      </div>
                      <div className="u-flex u-jb u-g8">
                        <span className="u-c3 u-shrink0">分镜画面</span>
                        <span className="u-ellipsis">{slots?.image || '电影感中文分镜/实拍图'}</span>
                      </div>
                      <div className="u-flex u-jb u-g8">
                        <span className="u-c3 u-shrink0">动态视频</span>
                        <span className="u-ellipsis">{slots?.video || '未配置（本机动态预演可直出）'}</span>
                      </div>
                      <div className="u-flex u-jb u-g8">
                        <span className="u-c3 u-shrink0">成片合成</span>
                        <span className={ffmpegInfo?.ok ? 'u-cok' : 'u-cwarn'}>
                          {ffmpegInfo?.ok ? '本机 FFmpeg 1080P MP4' : '等待绑定 FFmpeg'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {effectiveRunState && (
                    <div className="u-bd u-r14 u-p14 u-grid u-g10">
                      <div className="u-flex u-ac u-jb u-g8">
                        <b className="u-fs13">流程进度</b>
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
                          {completedSteps}/{totalSteps} 步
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
                            ? '执行中'
                            : st === 'waiting_review'
                              ? '待审核'
                              : st === 'done'
                                ? '完成'
                                : st === 'skipped'
                                  ? '已跳过'
                                  : st === 'error'
                                    ? '出错'
                                    : '排队';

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
                      待办审批箱 ({(effectiveRunState?.reviewPending ? 1 : 0) + pendingTaskCount})
                    </b>
                    {effectiveRunState?.reviewPending ? (
                      <div className="u-grid u-g8">
                        <div className="u-fs12 u-cgate u-lh145">
                          当前卡在：{effectiveRunState.reviewPending.nodeTitle}，已在顶部展开审核卡。
                        </div>
                        <button
                          type="button"
                          className="zw-btn sm"
                          onClick={() => reviewAnchorRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })}
                        >
                          <ZwIcon name="clipboard-check" size={13} />
                          <span>定位到审核卡</span>
                        </button>
                      </div>
                    ) : pendingTaskCount > 0 && onOpenCollabTasks ? (
                      <button type="button" className="zw-btn sm" onClick={onOpenCollabTasks}>
                        去团队待办审批 ({pendingTaskCount})
                      </button>
                    ) : (
                      <div className="u-fs12 u-c3 u-lh15">
                        暂无待办。流程遇到审核卡点会自动在顶部置顶展开。
                      </div>
                    )}
                  </div>

                  {isRunning ? (
                    <div className="u-grid u-g6">
                      <button type="button" className="zw-btn danger u-h38" onClick={onCancelRun}>
                        <ZwIcon name="square" size={14} />
                        <span>中止</span>
                      </button>
                      <div className="u-fs11 u-c3 u-tc u-lh145">
                        可随时关闭窗口处理其他任务，后台继续运行不丢进度
                      </div>
                    </div>
                  ) : (
                    <button type="submit" className="zw-btn pri u-h38">
                      <ZwIcon name="play" size={14} />
                      <span>一键生成 1080P 成片</span>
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
