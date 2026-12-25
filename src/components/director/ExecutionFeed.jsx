import React, { useMemo, useState, useEffect, useRef } from 'react';
import { ZwIcon } from '../Icons.jsx';
import { getToolDisplayLabel } from '../../../shared/agent-tool-labels.cjs';
import {
  classifyToolAction,
  formatToolActionVerb,
  resolveStepDisplayTarget,
  formatToolGroupSummary,
  collectChangedFiles,
  formatLiveActivitySummary,
  sanitizeCommandForDisplay,
} from '../../../shared/director-ui-helpers.cjs';
import { useChatStreamSnapshot } from '../../state/chatStreamStore.js';

/**
 * 1:1 对标老板截图 / Codex / Claude 原生无框 Wrench 工具流（单一真源复用 shared/director-ui-helpers.cjs）：
 * - 默认折叠态：纯背景一行柔和灰字（12.5px var(--text-3)），无外框、无底色、无多余 chevron 箭头、无默认秒表轰炸；
 *   左侧 13px 单色 wrench 图标 + 自然语义计数摘要 `已运行 X 条命令、已读取 Y 个文件、已编辑 Z 个文件 · K 个失败`；
 *   运行中显示 13px loader-circle 微转 + `正在读取 <真实相对路径>…` / `正在运行 <真实命令>…`；
 * - 点击展开态：无外框、无厚重竖线盒，grid-template-rows: 0fr -> 1fr 180ms 平滑展开极简对齐动作行；
 *   二次点击单行才展开无重框 tool-step-origin 输出抽屉；
 * - 仅当真实活产物工具成功完成且携带明确 artifactId 时显示一行文字链接；
 * - 完整保留 sanitizeDirectorText / hideRawNodeIds / formatDurationUnified 与 S6-01 必检契约。
 */

const REAL_ARTIFACT_TOOLS = new Set([
  'zaowu_live_artifact_create',
  'zaowu_live_artifact_update',
  'zaowu_design_create_artifact',
  'design.createArtifact',
  'design.updateArtifact',
  'render_poster_png',
]);

function isEnglish(language) {
  return String(language || '').toLowerCase().startsWith('en');
}

function fallbackT(key, vars) {
  if (key === 'tools.running') return '执行中';
  if (key === 'tools.waitingApproval') return '待授权';
  if (key === 'tools.done') return '已完成';
  if (key === 'tools.error') return '失败';
  if (key === 'tools.aborted') return '已中止';
  if (key === 'tools.summaryAborted') return `${vars?.total ?? 0} 步 · ${vars?.aborted ?? 0} 已中止`;
  if (key === 'tools.expandAll') return `展开其余 ${vars?.count ?? 0} 步`;
  if (key === 'tools.collapseExtra') return '收起中间步骤';
  return key;
}

export function formatDurationUnified(ms, { isEn = false } = {}) {
  if (ms === null || ms === undefined || ms === '') return '';
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1000) return isEn ? '<1s' : '<1秒';
  if (n < 60000) {
    const sec = (n / 1000).toFixed(1);
    return isEn ? `${sec}s` : `${sec}秒`;
  }
  const totalSec = Math.floor(n / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return isEn ? `${mins}m${String(secs).padStart(2, '0')}s` : `${mins}分${String(secs).padStart(2, '0')}秒`;
}

export function formatToolDuration(ms) {
  return formatDurationUnified(ms);
}

const NODE_SUFFIX_LABELS = {
  script: '脚本环节',
  story: '故事环节',
  storyboard: '分镜环节',
  shot: '镜头环节',
  grid9: '9宫格预演',
  previs: '预演环节',
  image: '画面生成环节',
  img: '画面生成环节',
  video: '视频生成环节',
  vid: '视频生成环节',
  audio: '配音音效环节',
  voice: '配音环节',
  tts: '配音环节',
  compose: '合成环节',
  review: '审核环节',
  export: '导出环节',
};

export function sanitizeDirectorText(text) {
  if (text === null || text === undefined) return '';
  let out = String(text);
  if (!out.trim()) return '';
  out = out
    .replace(/\[tool_call:[^\]]*\]/gi, '')
    .replace(/\[tool_result:[^\]]*\]/gi, '')
    .replace(/Error invoking remote method '[^']+':\s*(?:Error:\s*)?/gi, '')
    .replace(/\bn\d+_([a-z][a-z0-9_]*)\b/gi, (_, suffix) => {
      const key = String(suffix || '').toLowerCase().split('_')[0];
      return NODE_SUFFIX_LABELS[key] || '制作环节';
    })
    .replace(/\bcard_[a-zA-Z0-9_-]{4,}\b/gi, '画布卡片')
    .replace(/\bnode_[a-zA-Z0-9_-]{4,}\b/gi, '制作节点')
    .replace(/\bboard_[a-zA-Z0-9_-]{3,}\b/gi, '当前画布')
    .replace(/\brun_[a-zA-Z0-9_-]{4,}\b/gi, '本次制作')
    .replace(/\bsess_[a-zA-Z0-9_-]{4,}\b/gi, '当前会话')
    .replace(/\bchat_[a-zA-Z0-9_-]{4,}\b/gi, '当前对话')
    .replace(/\binteraction_[a-zA-Z0-9_-]{4,}\b/gi, '当前确认项')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\(\s*\)|（\s*）/g, '')
    .trim();
  return out;
}

function isStepDirectory(step, target) {
  if (step?.isDirectory === true || step?.displayAction === 'list' || step?.tool === 'list_directory') {
    return true;
  }
  if (target && /[/\\]$/.test(target)) return true;
  return false;
}

function getRunningVerb(actionKind, step, target, isEn) {
  if (actionKind === 'command') return isEn ? 'Running' : '正在运行';
  if (actionKind === 'read') {
    if (isStepDirectory(step, target)) return isEn ? 'Listing' : '正在列出';
    return isEn ? 'Reading' : '正在读取';
  }
  if (actionKind === 'search') return isEn ? 'Searching' : '正在搜索';
  if (actionKind === 'edit') return isEn ? 'Editing' : '正在编辑';
  if (actionKind === 'generate') return isEn ? 'Generating' : '正在生成';
  if (actionKind === 'canvas') return isEn ? 'Updating' : '正在更新';
  return isEn ? 'Running' : '正在执行';
}

function detectRealArtifactFromSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return null;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const st = steps[i];
    if (!st || typeof st !== 'object') continue;
    if (st.effectiveStatus !== 'done' && st.status !== 'done') continue;
    const explicit = st.designArtifact || st.artifact;
    const explicitId = String(
      explicit?.artifactId
      || explicit?.id
      || st.artifactId
      || st.result?.artifactId
      || st.result?.artifact?.id
      || '',
    ).trim();
    const tool = String(st.tool || '').trim();
    if (!explicitId) continue;
    if (!explicit && !REAL_ARTIFACT_TOOLS.has(tool)) continue;
    return {
      tool,
      artifactId: explicitId,
      title: String(explicit?.title || st.toolLabel || '').trim() || '设计活产物',
      summary: sanitizeDirectorText(explicit?.summary || st.summary || ''),
      stepId: st.id || '',
    };
  }
  return null;
}

function toEpochMs(value) {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : 0;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      return Number.isFinite(n) && n > 0 ? n : 0;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }
  return 0;
}

function resolveStepDurationMs(step) {
  if (!step || typeof step !== 'object') return 0;
  if (step.durationMs !== null && step.durationMs !== undefined && step.durationMs !== '') {
    const explicit = Number(step.durationMs);
    if (Number.isFinite(explicit) && explicit >= 0) return explicit;
  }
  const started = toEpochMs(step.startedAt);
  const ended = toEpochMs(step.endedAt);
  if (started > 0 && ended >= started) return ended - started;
  return 0;
}

function normalizeFeedSteps(steps, activeStreaming) {
  const list = Array.isArray(steps) ? steps.filter(Boolean) : [];
  return list.map((st) => {
    const rawStatus = String(st.status || '').toLowerCase();
    const isRunningRaw = rawStatus === 'running' || rawStatus === 'waiting_approval';
    const isAbortedRaw = rawStatus === 'cancelled' || rawStatus === 'canceled' || rawStatus === 'aborted';
    const effectiveStatus = (isRunningRaw && !activeStreaming) || isAbortedRaw
      ? 'aborted'
      : (rawStatus || 'done');
    return st.effectiveStatus === effectiveStatus ? st : { ...st, effectiveStatus };
  });
}

function statusIsActive(status) {
  return status === 'running' || status === 'waiting_approval';
}

function statusIsError(status) {
  return status === 'error' || status === 'denied';
}

function cleanOriginSummary(raw) {
  return String(raw || '')
    .replace(/Error invoking remote method '[^']+':\s*(?:Error:\s*)?/gi, '')
    .replace(/^Error:\s*/i, '')
    .trim();
}

function StepOriginDetail({ step, isEn }) {
  const rows = [];
  const tool = String(step?.tool || '').trim();
  const stepId = String(step?.id || '').trim();
  const note = String(step?.thoughtSummary || '').trim();
  const cmd = String(step?.command || step?.argsPreview || '').trim();
  const summary = cleanOriginSummary(step?.summary);
  const tail = Array.isArray(step?.outputTail)
    ? step.outputTail.join('\n').trim()
    : String(step?.outputTail || '').trim();

  if (tool) rows.push({ label: isEn ? 'Tool id' : '工具标识', value: tool, code: true });
  if (stepId) rows.push({ label: isEn ? 'Step id' : '步骤 ID', value: stepId, code: true });
  if (note) rows.push({ label: isEn ? 'Original note' : '原始摘要', value: note });
  if (cmd) rows.push({ label: isEn ? 'Parameters' : '参数', value: cmd, code: true });
  if (summary) rows.push({ label: isEn ? 'Raw result' : '原始结果', value: summary });
  if (tail) rows.push({ label: isEn ? 'Output tail' : '输出尾部', value: tail, code: true });

  return (
    <div className="zw-xf-origin" data-testid="tool-step-origin">
      {rows.length === 0 ? (
        <span>{isEn ? 'No raw details' : '暂无原始详情'}</span>
      ) : rows.map((row) => (
        <div key={row.label} className="zw-xf-origin-row">
          <span className="zw-xf-origin-label">{row.label}</span>
          {row.code ? (
            <pre className="zw-xf-origin-val is-code">{row.value}</pre>
          ) : (
            <div className="zw-xf-origin-val">{row.value}</div>
          )}
        </div>
      ))}
    </div>
  );
}

function formatDiffStats(diffStats) {
  if (!diffStats || typeof diffStats !== 'object') return null;
  const added = Number(diffStats.added);
  const removed = Number(diffStats.removed);
  const hasAdded = Number.isFinite(added) && added > 0;
  const hasRemoved = Number.isFinite(removed) && removed > 0;
  if (!hasAdded && !hasRemoved) return null;
  return { added: hasAdded ? added : 0, removed: hasRemoved ? removed : 0 };
}

export default function ExecutionFeed({
  steps = [],
  activeStreaming = false,
  chatId = '',
  initialExpanded,
  onExpandedChange,
  t: tProp,
  language = 'zh-CN',
  turnStartedAt = 0,
  headline = '',
  iconFor = null,
  hideRawNodeIds = true,
  onOpenDesignStudio = null,
  turnChangedFiles = null,
}) {
  const [groupExpanded, setGroupExpanded] = useState(Boolean(initialExpanded));
  const [diffExpanded, setDiffExpanded] = useState(false);
  const [stepOrigins, setStepOrigins] = useState({});
  const [showAllSteps, setShowAllSteps] = useState(false);
  const prevInitRef = useRef(initialExpanded);

  useEffect(() => {
    if (typeof initialExpanded === 'boolean' && initialExpanded !== prevInitRef.current) {
      prevInitRef.current = initialExpanded;
      setGroupExpanded(initialExpanded);
    }
  }, [initialExpanded]);

  const streamSnap = useChatStreamSnapshot(activeStreaming ? chatId : '');
  const progressMap = activeStreaming ? streamSnap?.toolProgressById : null;

  const t = typeof tProp === 'function' ? tProp : fallbackT;
  const isEn = isEnglish(language);

  const normalizedSteps = useMemo(() => {
    const base = normalizeFeedSteps(steps, activeStreaming);
    if (!progressMap) return base;
    return base.map((st) => {
      const liveProg = st?.id ? progressMap[st.id] : null;
      if (!liveProg) return st;
      return { ...st, ...liveProg };
    });
  }, [steps, activeStreaming, progressMap]);

  const realSteps = useMemo(
    () => normalizedSteps.filter((st) => st.synthetic !== true && classifyToolAction(st) !== 'skip'),
    [normalizedSteps],
  );

  const liveArtifact = useMemo(() => detectRealArtifactFromSteps(realSteps), [realSteps]);
  const runningStep = realSteps.find((st) => statusIsActive(st.effectiveStatus)) || null;
  const hasActiveRunning = Boolean(activeStreaming && runningStep);

  const allChangedFiles = useMemo(() => {
    const merged = new Set();
    if (Array.isArray(turnChangedFiles)) {
      for (const f of turnChangedFiles) {
        if (f) merged.add(String(f));
      }
    }
    for (const f of collectChangedFiles(realSteps)) {
      if (f) merged.add(String(f));
    }
    return Array.from(merged);
  }, [turnChangedFiles, realSteps]);
  const liveActivity = useMemo(
    () => (hasActiveRunning
      ? formatLiveActivitySummary(realSteps, { isEn, totalChangedFiles: allChangedFiles.length })
      : null),
    [hasActiveRunning, realSteps, isEn, allChangedFiles.length],
  );
  const diffEntries = useMemo(() => {
    const byPath = new Map();
    for (const st of realSteps) {
      if (classifyToolAction(st) !== 'edit') continue;
      if (Array.isArray(st.diffFiles) && st.diffFiles.length > 0) {
        for (const df of st.diffFiles) {
          if (!df?.path) continue;
          byPath.set(String(df.path), {
            path: String(df.path),
            added: Number(df.added) || 0,
            removed: Number(df.removed) || 0,
          });
        }
      } else {
        const p = String(st.relPath || resolveStepDisplayTarget(st) || '').trim();
        if (!p || p.startsWith('type=')) continue;
        const prev = byPath.get(p) || { path: p, added: 0, removed: 0 };
        byPath.set(p, {
          path: p,
          added: prev.added + (Number(st.diffStats?.added) || 0),
          removed: prev.removed + (Number(st.diffStats?.removed) || 0),
        });
      }
    }
    return Array.from(byPath.values());
  }, [realSteps]);

  if (realSteps.length === 0) return null;

  const formatDirectorDisplay = (raw) => (hideRawNodeIds ? sanitizeDirectorText(raw) : String(raw || ''));

  const finishedSteps = realSteps.filter((st) => !statusIsActive(st.effectiveStatus));
  const errorCount = finishedSteps.filter((st) => statusIsError(st.effectiveStatus)).length;
  const abortedCount = finishedSteps.filter((st) => st.effectiveStatus === 'aborted').length;

  const totalDurationMs = !hasActiveRunning ? (
    (() => {
      const explicitStart = toEpochMs(turnStartedAt);
      const stepStarts = realSteps.map((st) => toEpochMs(st.startedAt)).filter((v) => v > 0);
      const start = explicitStart > 0 ? explicitStart : (stepStarts.length > 0 ? Math.min(...stepStarts) : 0);
      const stepEnds = realSteps.map((st) => {
        const ended = toEpochMs(st.endedAt);
        if (ended > 0) return ended;
        const started = toEpochMs(st.startedAt);
        const dur = resolveStepDurationMs(st);
        return started > 0 && dur > 0 ? started + dur : 0;
      }).filter((v) => v > 0);
      if (start > 0 && stepEnds.length > 0) {
        const end = Math.max(...stepEnds);
        if (end >= start) return end - start;
      }
      return realSteps.reduce((acc, st) => acc + (resolveStepDurationMs(st) || 0), 0);
    })()
  ) : 0;
  const totalDurLabel = totalDurationMs > 0 ? formatDurationUnified(totalDurationMs, { isEn }) : '';

  const semanticHeadline = formatToolGroupSummary(realSteps, { isEn });
  const abortedFallback = abortedCount > 0 ? t('tools.summaryAborted', { total: realSteps.length, aborted: abortedCount }) : '';

  const runningTarget = runningStep ? resolveStepDisplayTarget(runningStep) : '';
  const runningKind = runningStep ? classifyToolAction(runningStep) : 'other';
  const runningFallbackLabel = runningStep ? getToolDisplayLabel(runningStep.tool, runningStep.toolLabel) : '';
  const runningText = liveActivity?.headline
    || (runningStep
      ? `${getRunningVerb(runningKind, runningStep, runningTarget, isEn)} ${formatDirectorDisplay(runningTarget || runningFallbackLabel)}…`
      : '');
  const runningDetailText = liveActivity?.detail
    ? (liveActivity.kind === 'command'
      ? sanitizeCommandForDisplay(liveActivity.detail)
      : formatDirectorDisplay(liveActivity.detail))
    : '';
  const headIconName = hasActiveRunning ? (liveActivity?.icon || 'loader-circle') : 'wrench';
  const showDiffTrigger = Boolean((liveActivity?.diffLabel || diffEntries.length > 0) && diffEntries.length > 0);
  const diffTriggerLabel = liveActivity?.diffLabel
    || (diffEntries.length === 1 ? 'Diff 1 file' : `Diff ${diffEntries.length} files`);

  const headlineText = headline
    ? formatDirectorDisplay(headline)
    : (hasActiveRunning
      ? runningText
      : (semanticHeadline || abortedFallback || (isEn ? `Ran ${realSteps.length} steps` : `已执行 ${realSteps.length} 步`)));

  const compactMiddle = !hasActiveRunning && realSteps.length > 10 && !showAllSteps;
  const visibleSteps = compactMiddle ? realSteps.slice(-8) : realSteps;
  const hiddenCount = compactMiddle ? Math.max(0, realSteps.length - visibleSteps.length) : 0;

  const handleToggleGroup = () => {
    setGroupExpanded((prev) => {
      const next = !prev;
      onExpandedChange?.(next);
      return next;
    });
  };

  return (
    <div
      className={`zw-tl-tools zw-xf zw-fold-plain${hasActiveRunning ? ' is-running' : ''}${groupExpanded ? ' is-open' : ''}${errorCount > 0 ? ' has-error' : ''}`}
      data-testid="tool-group-card"
    >
      <div className="zw-xf-head-bar">
        <button
          type="button"
          className="zw-xf-head zw-xf-wrench-head"
          aria-expanded={groupExpanded}
          data-testid="execution-group-origin-toggle"
          onClick={handleToggleGroup}
        >
          <ZwIcon
            name={headIconName}
            size={13}
            className={`zw-xf-wrench-ic zw-xf-live-ic${hasActiveRunning && headIconName === 'loader-circle' ? ' zw-spin' : ''}`}
          />
          <span className="zw-xf-head-title">{headlineText}</span>
          {hasActiveRunning && runningDetailText && (
            <span className="zw-xf-live-detail zw-mono" title={runningDetailText}>
              {runningDetailText}
            </span>
          )}
          {totalDurLabel && (
            <span className="zw-xf-turn zw-tabular" data-testid="execution-turn-elapsed">
              {totalDurLabel}
            </span>
          )}
        </button>

        {showDiffTrigger && (
          <button
            type="button"
            className="zw-xf-diff-link"
            aria-expanded={diffExpanded}
            data-testid="execution-diff-toggle"
            onClick={() => setDiffExpanded((v) => !v)}
          >
            {diffTriggerLabel}
          </button>
        )}
      </div>

      {diffExpanded && diffEntries.length > 0 && (
        <div className="zw-xf-diff-panel" data-testid="execution-diff-panel">
          {diffEntries.map((entry) => (
            <div key={entry.path} className="zw-xf-diff-row">
              <span className="zw-xf-diff-path zw-mono" title={entry.path}>{entry.path}</span>
              {(entry.added > 0 || entry.removed > 0) && (
                <span className="zw-xf-diff zw-mono">
                  {entry.added > 0 && <span className="zw-diff-add">{`+${entry.added}`}</span>}
                  {entry.removed > 0 && <span className="zw-diff-del">{`-${entry.removed}`}</span>}
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      <div className={`zw-fold-grid${groupExpanded ? ' is-open' : ''}`} aria-hidden={!groupExpanded}>
        <div className="zw-fold-grid-inner">
          <div className="zw-xf-steps zw-xf-flat-list">
            {compactMiddle && hiddenCount > 0 && (
              <button
                type="button"
                className="zw-xf-more-btn"
                onClick={() => setShowAllSteps(true)}
              >
                {t('tools.expandAll', { count: hiddenCount })}
              </button>
            )}
            {visibleSteps.map((st, vi) => {
              const stepKey = st.id || `step_${vi}`;
              const status = st.effectiveStatus || 'done';
              const running = status === 'running';
              const active = statusIsActive(status);
              const isErr = statusIsError(status);
              const isAborted = status === 'aborted';
              const pct = (() => {
                const raw = st?.progressPercent;
                if (raw === null || raw === undefined || raw === '') return null;
                const n = Number(raw);
                return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : null;
              })();
              const statusClass = isAborted
                ? 'is-aborted'
                : (isErr ? 'is-err' : 'is-done');
              const iconName = typeof iconFor === 'function'
                ? iconFor(st)
                : (st.effectiveStatus === 'aborted' || isErr ? 'circle-x' : 'check');
              const actionKind = classifyToolAction(st);
              const rawTarget = resolveStepDisplayTarget(st);
              const fallbackLabel = getToolDisplayLabel(st.tool, st.toolLabel);
              const verb = formatToolActionVerb(st, { isEn });
              const targetDisplay = actionKind === 'command'
                ? sanitizeCommandForDisplay(rawTarget || fallbackLabel)
                : formatDirectorDisplay(rawTarget || fallbackLabel);
              const diff = formatDiffStats(st.diffStats);
              const exitCode = (st.exitCode !== undefined && st.exitCode !== null && st.exitCode !== '')
                ? Number(st.exitCode)
                : null;
              const durationMs = resolveStepDurationMs(st);
              const durationText = durationMs > 0 ? formatDurationUnified(durationMs, { isEn }) : '';
              const originVisible = Boolean(stepOrigins[stepKey]);
              const errHint = isErr
                ? formatDirectorDisplay(cleanOriginSummary(st.summary || st.progressText || '')).slice(0, 48)
                : '';

              return (
                <div
                  key={`${stepKey}_${vi}`}
                  className={`zw-xf-step ${statusClass}`}
                  data-testid={running ? 'tool-step-live' : 'tool-step-row'}
                >
                  <button
                    type="button"
                    className="zw-xf-step-btn zw-xf-action-row"
                    aria-expanded={originVisible}
                    data-testid="tool-step-origin-toggle"
                    onClick={() => setStepOrigins((prev) => ({ ...prev, [stepKey]: !prev[stepKey] }))}
                  >
                    <span className={`zw-xf-verb ${statusClass}`}>
                      {running ? (
                        <ZwIcon name="loader-circle" size={11} className="zw-spin" />
                      ) : (isErr || isAborted) ? (
                        <ZwIcon name={iconName} size={11} />
                      ) : null}
                      <span>{verb}</span>
                    </span>
                    <span className="zw-xf-target" title={targetDisplay}>
                      {targetDisplay}
                    </span>
                    <span className="zw-xf-meta zw-tabular">
                      {running && pct !== null && (
                        <span className="zw-xf-pct zw-mono" data-testid="tool-step-progress">{pct}%</span>
                      )}
                      {diff && (
                        <span className="zw-xf-diff">
                          {diff.added > 0 && <span className="zw-diff-add">{`+${diff.added}`}</span>}
                          {diff.removed > 0 && <span className="zw-diff-del">{`-${diff.removed}`}</span>}
                        </span>
                      )}
                      {!diff && Number.isFinite(exitCode) && actionKind === 'command' && (
                        <span className={`zw-xf-exit${exitCode !== 0 ? ' is-err' : ''}`}>{`exit ${exitCode}`}</span>
                      )}
                      {errHint && !diff && (
                        <span className="zw-xf-err-hint">{errHint}</span>
                      )}
                      {!active && !errHint && durationText && (
                        <span className="zw-xf-step-dur">{durationText}</span>
                      )}
                    </span>
                  </button>

                  {originVisible && <StepOriginDetail step={st} isEn={isEn} />}
                </div>
              );
            })}
            {!hasActiveRunning && realSteps.length > 10 && showAllSteps && (
              <button
                type="button"
                className="zw-xf-more-btn"
                onClick={() => setShowAllSteps(false)}
              >
                {t('tools.collapseExtra')}
              </button>
            )}
          </div>
        </div>
      </div>

      {liveArtifact && typeof onOpenDesignStudio === 'function' && (
        <div
          className="zw-xf-artifact-inline"
          data-testid="execution-open-design-studio"
          data-artifact-id={liveArtifact.artifactId || ''}
        >
          <ZwIcon name="palette" size={12} />
          <span>{liveArtifact.title || (isEn ? 'Live design artifact ready' : '设计活产物已就绪')}</span>
          <button
            type="button"
            className="zw-inline-link-btn"
            onClick={() => onOpenDesignStudio({
              ...liveArtifact,
              artifactId: liveArtifact.artifactId || liveArtifact.id || '',
            })}
          >
            {isEn ? 'Open in Design Studio' : '去设计工作室精修'}
          </button>
        </div>
      )}
    </div>
  );
}
