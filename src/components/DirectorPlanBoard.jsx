import React, { useState } from 'react';
import { ZwIcon } from './Icons.jsx';

export function DirectorPlanBoard({
  plan,
  activeStreaming = false,
  isAborted = false,
  t,
  defaultCollapsed = false,
}) {
  const [expanded, setExpanded] = useState(!defaultCollapsed);

  const steps = Array.isArray(plan?.steps) ? plan.steps : [];
  if (steps.length === 0) return null;

  const translateFn = typeof t === 'function'
    ? t
    : (key, vars) => {
        if (key === 'planBoard.defaultTitle') return '任务执行计划';
        if (key === 'planBoard.progress') return `已完成 ${vars?.done ?? 0} / ${vars?.total ?? 0}`;
        if (key === 'planBoard.statusDone') return '已完成';
        if (key === 'planBoard.statusRunning') return '进行中';
        if (key === 'planBoard.statusAborted') return '已中止';
        if (key === 'planBoard.statusPending') return '待执行';
        if (key === 'planBoard.collapse') return '收起';
        if (key === 'planBoard.expand') return '展开';
        return key;
      };

  const normalizedSteps = steps.map((step, idx) => {
    const rawStatus = String(step?.status || 'pending').toLowerCase();
    const isCompleted = rawStatus === 'done' || rawStatus === 'completed';
    const isStopped = rawStatus === 'aborted' || rawStatus === 'cancelled' || rawStatus === 'failed' || rawStatus === 'error';
    const isRunningRaw = rawStatus === 'in_progress' || rawStatus === 'running';
    let visualStatus = 'pending';
    if (isCompleted) {
      visualStatus = 'done';
    } else if (isStopped) {
      visualStatus = 'aborted';
    } else if (isRunningRaw) {
      visualStatus = activeStreaming && !isAborted && !plan?.aborted ? 'running' : 'aborted';
    } else if (!activeStreaming && (isAborted || plan?.aborted)) {
      visualStatus = 'pending';
    }
    return {
      id: step?.id || `step_${idx + 1}`,
      text: String(step?.text || step?.title || step?.label || '').trim() || `#${idx + 1}`,
      visualStatus,
      detail: String(step?.detail || '').trim(),
    };
  });

  const doneCount = normalizedSteps.filter((s) => s.visualStatus === 'done').length;
  const hasRunning = normalizedSteps.some((s) => s.visualStatus === 'running');
  const hasAborted = normalizedSteps.some((s) => s.visualStatus === 'aborted') || Boolean(plan?.aborted || isAborted);

  const renderMark = (status) => {
    if (status === 'done') return <ZwIcon name="check" size={12} />;
    if (status === 'running') return <ZwIcon name="loader-circle" size={12} className="zw-spin" />;
    if (status === 'aborted') return <ZwIcon name="circle-x" size={12} />;
    return <ZwIcon name="circle-dashed" size={11} />;
  };

  const statusText = (status) => {
    if (status === 'done') return translateFn('planBoard.statusDone');
    if (status === 'running') return translateFn('planBoard.statusRunning');
    if (status === 'aborted') return translateFn('planBoard.statusAborted');
    return translateFn('planBoard.statusPending');
  };

  return (
    <div
      className={`zw-plan-board ${hasRunning ? 'is-running' : (hasAborted ? 'is-aborted' : (doneCount === normalizedSteps.length ? 'is-done' : ''))}`}
      data-testid="director-plan-board"
    >
      <button
        type="button"
        className="zw-plan-board-head"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        title={expanded ? translateFn('planBoard.collapse') : translateFn('planBoard.expand')}
      >
        <span className="zw-plan-board-title">
          <ZwIcon name="list-checks" size={13} />
          <span>{plan?.title || translateFn('planBoard.defaultTitle')}</span>
        </span>
        <span className="zw-plan-board-meta">
          <span className="zw-plan-board-count">
            {translateFn('planBoard.progress', { done: doneCount, total: normalizedSteps.length })}
          </span>
          <ZwIcon name={expanded ? 'chevron-down' : 'chevron-right'} size={13} />
        </span>
      </button>

      {expanded && (
        <div className="zw-plan-board-list">
          {normalizedSteps.map((step, idx) => (
            <div key={step.id} className={`zw-plan-board-row is-${step.visualStatus}`}>
              <span className={`zw-plan-mark is-${step.visualStatus}`}>
                {renderMark(step.visualStatus)}
              </span>
              <span className="zw-plan-board-index">{idx + 1}.</span>
              <span className="zw-plan-board-text" title={step.detail || step.text}>
                {step.text}
              </span>
              <span className={`zw-plan-board-status is-${step.visualStatus}`}>
                {statusText(step.visualStatus)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
