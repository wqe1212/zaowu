import React, { useState, useEffect, useRef } from 'react';
import { ZwIcon } from './Icons.jsx';

/**
 * 极简无框内联步骤清单（对标 Codex / Claude）：
 * - React.memo 隔离，避免流式吐字陪跑重渲染；
 * - 去掉行尾重复状态文字与左竖线，已完成项柔和灰字、进行中项加粗高亮；
 * - 支持 grid-template-rows: 0fr -> 1fr 平滑折叠及跨流式 -> 完成态保持展开态。
 */
function DirectorPlanBoardBase({
  plan,
  activeStreaming = false,
  isAborted = false,
  t,
  defaultCollapsed = false,
  initialExpanded,
  onExpandedChange,
}) {
  const steps = Array.isArray(plan?.steps) ? plan.steps : [];
  const computedDefault = typeof initialExpanded === 'boolean'
    ? initialExpanded
    : (defaultCollapsed ? false : steps.length <= 8);

  const [expanded, setExpanded] = useState(computedDefault);
  const prevInitRef = useRef(initialExpanded);

  useEffect(() => {
    if (typeof initialExpanded === 'boolean' && initialExpanded !== prevInitRef.current) {
      prevInitRef.current = initialExpanded;
      setExpanded(initialExpanded);
    }
  }, [initialExpanded]);

  if (steps.length === 0) return null;

  const translateFn = typeof t === 'function'
    ? t
    : (key, vars) => {
        if (key === 'planBoard.defaultTitle') return '执行计划';
        if (key === 'planBoard.progress') return `已完成 ${vars?.done ?? 0} / ${vars?.total ?? 0}`;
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

  const handleToggle = () => {
    setExpanded((prev) => {
      const next = !prev;
      onExpandedChange?.(next);
      return next;
    });
  };

  return (
    <div
      className={`zw-plan-board zw-fold-plain${hasRunning ? ' is-running' : (hasAborted ? ' is-aborted' : (doneCount === normalizedSteps.length ? ' is-done' : ''))}`}
      data-testid="director-plan-board"
    >
      <button
        type="button"
        className="zw-plan-board-head zw-fold-line"
        onClick={handleToggle}
        aria-expanded={expanded}
        title={expanded ? translateFn('planBoard.collapse') : translateFn('planBoard.expand')}
      >
        <ZwIcon name="list-checks" size={13} className="zw-xf-wrench-ic" />
        <span className="zw-plan-board-title">
          {plan?.title || translateFn('planBoard.defaultTitle')}
        </span>
        <span className="zw-plan-board-count zw-tabular">
          {`${doneCount}/${normalizedSteps.length}`}
        </span>
      </button>

      <div className={`zw-fold-grid${expanded ? ' is-open' : ''}`} aria-hidden={!expanded}>
        <div className="zw-fold-grid-inner">
          <div className="zw-plan-board-list zw-plan-flat-list">
            {normalizedSteps.map((step) => (
              <div key={step.id} className={`zw-plan-board-row is-${step.visualStatus}`}>
                <span className={`zw-plan-mark is-${step.visualStatus}`}>
                  {renderMark(step.visualStatus)}
                </span>
                <span className="zw-plan-board-text" title={step.detail || step.text}>
                  {step.text}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export const DirectorPlanBoard = React.memo(DirectorPlanBoardBase);
export default DirectorPlanBoard;
