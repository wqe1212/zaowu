import React, { useEffect, useMemo, useState } from 'react';
import { ZwIcon } from '../Icons.jsx';
import { getToolDisplayLabel } from '../../../shared/agent-tool-labels.cjs';

/**
 * 执行流同类分组：按连续同阶段合并步骤，默认只展示中文阶段摘要与进度，
 * 技术 ID、参数、原始摘要与输出尾部统一收进「原文」按需展开。
 */
const STAGE_DEFS = [
  {
    key: 'research',
    zh: '读取资料与工作区',
    en: 'Reading workspace',
    tools: [
      'inspect_workspace',
      'read_external_context',
      'infinite_list_boards_and_nodes',
      'infinite_read_node_result',
      'get_workflow_run_status',
      'read_workflow_run_outputs',
      'tts_list_cast',
    ],
  },
  {
    key: 'plan',
    zh: '规划制作方案',
    en: 'Planning production',
    tools: [
      'publish_plan_steps',
      'design_or_patch_sop',
      'patch_workflow_nodes',
      'create_blank_sop',
      'save_sop',
      'present_production_plan',
      'ask_user_choices',
    ],
  },
  {
    key: 'workflow',
    zh: '执行工作流',
    en: 'Running workflow',
    tools: ['execute_workflow_run'],
  },
  {
    key: 'canvas',
    zh: '编排无限画布',
    en: 'Building canvas',
    tools: [
      'infinite_add_node',
      'infinite_update_node',
      'infinite_delete_node',
      'infinite_connect_nodes',
      'infinite_generate_node',
      'infinite_build_storyboard',
      'infinite_auto_layout',
      'infinite_create_board',
      'infinite_rename_board',
      'infinite_switch_board',
      'infinite_organize_board',
    ],
  },
  {
    key: 'design',
    zh: '设计工作室与活产物',
    en: 'Design Studio & Artifacts',
    tools: [
      'zaowu_live_artifact_create',
      'zaowu_live_artifact_list',
      'zaowu_live_artifact_update',
      'zaowu_live_artifact_refresh',
      'zaowu_live_artifact_export',
      'zaowu_design_touch_edit_apply',
      'zaowu_brand_kit_evaluate',
      'zaowu_brand_kit_sync',
      'zaowu_design_create_artifact',
      'design.createArtifact',
      'design.updateArtifact',
      'design.refreshArtifact',
      'design.patchElement',
      'design.applyTweaks',
      'design.exportArtifact',
      'design.syncBrandKit',
    ],
  },
  {
    key: 'previs',
    zh: '锁角与分镜预演',
    en: 'Character Lock & Previs',
    tools: [
      'zaowu_director_grid9_previs',
      'zaowu_character_turnaround_lock',
      'director.previs.grid9',
      'director.character.turnaround',
    ],
  },
  {
    key: 'timeline',
    zh: '多轨时间线编排',
    en: 'Timeline Editing',
    tools: [
      'zaowu_timeline_inspect',
      'zaowu_timeline_mutate',
      'zaowu_timeline_preflight',
      'zaowu_timeline_export',
      'timeline.inspect',
      'timeline.mutate',
      'timeline.preflight',
      'timeline.export',
    ],
  },
  {
    key: 'handoff',
    zh: '会员网页接力与资产回流',
    en: 'External Handoff & Ingest',
    tools: [
      'zaowu_external_handoff_prepare',
      'zaowu_external_handoff_ingest',
      'handoff.prepare',
      'handoff.ingest',
    ],
  },
  {
    key: 'generate',
    zh: '生成画面与配音',
    en: 'Generating media',
    tools: [
      'generate_media',
      'generate_media_with_member',
      'render_text_creative_video',
      'record_web_video',
      'render_poster_png',
      'synthesize_procedural_bgm',
      'capture_app_screen_recording',
      'tts_upsert_cast_voice',
      'tts_preview_voice',
      'tts_synthesize_shot',
    ],
  },
  {
    key: 'compose',
    zh: '合成成片',
    en: 'Composing video',
    tools: ['compose_final_video_from_assets'],
  },
  {
    key: 'local',
    zh: '本地工具与扩展',
    en: 'Local tools',
    tools: ['run_shell_command', 'workspace_file_write', 'install_or_create_extension'],
  },
];

const STAGE_BY_TOOL = new Map();
STAGE_DEFS.forEach((def) => {
  def.tools.forEach((tool) => STAGE_BY_TOOL.set(tool, def));
});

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

/**
 * 统一耗时口径格式化：消除同一视图内 ms / s / 空白混杂的问题
 * - < 1000ms 统一显示 `<1秒`
 * - < 60s 统一显示 `XX.X秒`
 * - >= 60s 统一显示 `X分XX秒`
 */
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

/**
 * 面向导演的执行流文本净化器：隐藏裸节点 ID、内部卡片/画布/运行标识与 tool_call 标记，
 * 替换为友好的中文阶段描述，避免程序员视角的调试噪音。
 */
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

const LIVE_ARTIFACT_TOOL_RE = /render_poster_png|design|brand|deck|pptx|hyperframes|motion|prototype|landing/i;
const LIVE_ARTIFACT_TEXT_RE = /DESIGN\.md|HyperFrames|发布会\s*Deck|PPTX|品牌手册|落地页原型|动态发布片|主视觉海报|设计原型|活产物/i;

function detectLiveArtifactFromSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return null;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const st = steps[i];
    if (!st || typeof st !== 'object') continue;
    const explicit = st.designArtifact || st.artifact;
    if (explicit && typeof explicit === 'object') {
      return {
        ...explicit,
        artifactId: explicit.artifactId || explicit.id || st.artifactId || st.args?.artifactId || '',
      };
    }
    const tool = String(st.tool || '');
    const textBlob = [
      st.toolLabel,
      st.summary,
      st.progressText,
      st.thoughtSummary,
      Array.isArray(st.outputTail) ? st.outputTail.join(' ') : st.outputTail,
    ].filter(Boolean).join(' ');
    if (LIVE_ARTIFACT_TOOL_RE.test(tool) || LIVE_ARTIFACT_TEXT_RE.test(textBlob)) {
      const idMatch = textBlob.match(/\b(art_[a-zA-Z0-9_-]{4,}|artifact_[a-zA-Z0-9_-]{4,})\b/);
      return {
        tool,
        artifactId: st.artifactId || st.result?.artifactId || st.result?.artifact?.id || st.args?.artifactId || (idMatch ? idMatch[1] : ''),
        title: String(st.toolLabel || '').trim() || '设计活产物',
        summary: sanitizeDirectorText(st.summary || st.progressText || st.thoughtSummary || ''),
        stepId: st.id || '',
      };
    }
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

function resolveStageInfo(step, isEn) {
  const tool = String(step?.tool || '').trim();
  const def = STAGE_BY_TOOL.get(tool);
  if (def) return { key: def.key, label: isEn ? def.en : def.zh };
  const label = getToolDisplayLabel(tool, step?.toolLabel);
  return { key: `tool:${label}`, label };
}

function buildStepGroups(steps, isEn) {
  const groups = [];
  let current = null;
  steps.forEach((st, idx) => {
    const info = resolveStageInfo(st, isEn);
    if (current && current.stageKey === info.key) {
      current.steps.push(st);
      return;
    }
    current = {
      key: `${info.key}::${st.id || idx}`,
      stageKey: info.key,
      label: info.label,
      steps: [st],
    };
    groups.push(current);
  });
  return groups;
}

function getProgressPercent(step) {
  const raw = step?.progressPercent;
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function resolveTurnTiming(steps, turnStartedAt, activeStreaming) {
  const explicitStart = toEpochMs(turnStartedAt);
  const stepStarts = steps.map((st) => toEpochMs(st.startedAt)).filter((v) => v > 0);
  const start = explicitStart > 0 ? explicitStart : (stepStarts.length > 0 ? Math.min(...stepStarts) : 0);
  if (start <= 0) return null;
  if (activeStreaming) return { start, end: 0, active: true };
  const stepEnds = steps.map((st) => {
    const ended = toEpochMs(st.endedAt);
    if (ended > 0) return ended;
    const started = toEpochMs(st.startedAt);
    const dur = resolveStepDurationMs(st);
    return started > 0 && dur > 0 ? started + dur : 0;
  }).filter((v) => v > 0);
  if (stepEnds.length > 0) {
    const end = Math.max(...stepEnds);
    if (end >= start) return { start, end, active: false };
  }
  const totalDur = steps.reduce((acc, st) => acc + (resolveStepDurationMs(st) || 0), 0);
  if (totalDur > 0) return { start, end: start + totalDur, active: false };
  return { start, end: start, active: false };
}

function formatFallbackHeadline({ total, finished, errorCount, abortedCount, hasActiveRunning, t }) {
  if (hasActiveRunning) return `${t('tools.running')} (${finished}/${total})`;
  if (errorCount > 0) return `${total} · ${errorCount} ${t('tools.error')}`;
  if (abortedCount > 0) return t('tools.summaryAborted', { total, aborted: abortedCount });
  return `${total} ${t('tools.done')}`;
}

function buildHeadSummary(runningStep, groups, isEn, errorCount, abortedCount, t) {
  if (runningStep) {
    const stage = resolveStageInfo(runningStep, isEn);
    const progress = String(runningStep.progressText || '').trim();
    const pct = getProgressPercent(runningStep);
    const parts = [stage.label];
    if (progress) parts.push(progress);
    if (pct !== null) parts.push(`${pct}%`);
    return parts.join(' · ');
  }
  const lastGroup = groups[groups.length - 1];
  if (!lastGroup) return '';
  const tail = errorCount > 0 ? t('tools.error') : (abortedCount > 0 ? t('tools.aborted') : t('tools.done'));
  return `${lastGroup.label} · ${tail}`;
}

function cleanOriginSummary(raw) {
  return String(raw || '')
    .replace(/Error invoking remote method '[^']+':\s*(?:Error:\s*)?/gi, '')
    .replace(/^Error:\s*/i, '')
    .trim();
}

/** 独立秒级计时子组件，避免执行流整卡每秒重渲染。 */
function RunningSeconds({ startedAt, label = '', isEn = false }) {
  const safeStart = toEpochMs(startedAt);
  const [seconds, setSeconds] = useState(() => (
    safeStart > 0 ? Math.max(0, Math.floor((Date.now() - safeStart) / 1000)) : 0
  ));

  useEffect(() => {
    if (!safeStart) return undefined;
    const update = () => setSeconds(Math.max(0, Math.floor((Date.now() - safeStart) / 1000)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [safeStart]);

  const formatted = seconds < 1
    ? (isEn ? '<1s' : '<1秒')
    : formatDurationUnified(seconds * 1000, { isEn });
  return <>{`${label ? `${label} ` : ''}${formatted}`}</>;
}

function TurnElapsedText({ startedAt, endedAt, active, isEn = false }) {
  const start = toEpochMs(startedAt);
  const end = toEpochMs(endedAt);
  if (active && start > 0) return <RunningSeconds startedAt={start} isEn={isEn} />;
  if (start > 0 && end > start) return <>{formatDurationUnified(end - start, { isEn })}</>;
  return null;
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

export default function ExecutionFeed({
  steps = [],
  activeStreaming = false,
  t: tProp,
  language = 'zh-CN',
  turnStartedAt = 0,
  headline = '',
  iconFor = null,
  hideRawNodeIds = true,
  onOpenDesignStudio = null,
}) {
  const [groupToggles, setGroupToggles] = useState({});
  const [groupOrigins, setGroupOrigins] = useState({});
  const [stepOrigins, setStepOrigins] = useState({});
  const [showAllGroups, setShowAllGroups] = useState({});
  const t = typeof tProp === 'function' ? tProp : fallbackT;
  const isEn = isEnglish(language);
  const normalizedSteps = useMemo(() => normalizeFeedSteps(steps, activeStreaming), [steps, activeStreaming]);
  const groups = useMemo(() => buildStepGroups(normalizedSteps, isEn), [normalizedSteps, isEn]);
  const liveArtifact = useMemo(() => detectLiveArtifactFromSteps(normalizedSteps), [normalizedSteps]);

  if (normalizedSteps.length === 0) return null;

  const formatDirectorDisplay = (raw) => (hideRawNodeIds ? sanitizeDirectorText(raw) : String(raw || ''));

  const runningStep = normalizedSteps.find((st) => statusIsActive(st.effectiveStatus)) || null;
  const finishedSteps = normalizedSteps.filter((st) => !statusIsActive(st.effectiveStatus));
  const errorCount = finishedSteps.filter((st) => statusIsError(st.effectiveStatus)).length;
  const abortedCount = finishedSteps.filter((st) => st.effectiveStatus === 'aborted').length;
  const hasActiveRunning = Boolean(activeStreaming && runningStep);
  const headlineText = formatDirectorDisplay(headline || formatFallbackHeadline({
    total: normalizedSteps.length,
    finished: finishedSteps.length,
    errorCount,
    abortedCount,
    hasActiveRunning,
    t,
  }));
  const headSummary = formatDirectorDisplay(buildHeadSummary(runningStep, groups, isEn, errorCount, abortedCount, t));
  const timing = resolveTurnTiming(normalizedSteps, turnStartedAt, activeStreaming);
  const headIcon = errorCount > 0 ? 'triangle-alert' : (abortedCount > 0 ? 'circle-x' : 'terminal');

  const toggleGroup = (key, open) => {
    setGroupToggles((prev) => ({ ...prev, [key]: !open }));
  };

  const toggleGroupOrigin = (key, open) => {
    setGroupOrigins((prev) => ({ ...prev, [key]: !prev[key] }));
    if (!open) setGroupToggles((prev) => ({ ...prev, [key]: true }));
  };

  const toggleStepOrigin = (groupKey, originKey, groupOriginOpen) => {
    if (groupOriginOpen) {
      setGroupOrigins((prev) => ({ ...prev, [groupKey]: false }));
      return;
    }
    setStepOrigins((prev) => ({ ...prev, [originKey]: !prev[originKey] }));
  };

  return (
    <div className="zw-tl-tools zw-xf" data-testid="tool-group-card">
      <div className="zw-tl-tools-head zw-xf-head">
        <ZwIcon name={headIcon} size={13} className={hasActiveRunning ? 'zw-spin' : undefined} />
        <b className="zw-xf-head-title">{headlineText}</b>
        {headSummary && <span className="zw-xf-head-summary">{headSummary}</span>}
        {timing && (
          <span className="zw-xf-turn zw-mono" data-testid="execution-turn-elapsed">
            <span className="zw-xf-turn-label">{isEn ? 'Group' : '本组'}</span>
            <TurnElapsedText startedAt={timing.start} endedAt={timing.end} active={timing.active} isEn={isEn} />
          </span>
        )}
      </div>

      <div className="zw-xf-groups">
        {groups.map((group) => {
          const groupRunningStep = group.steps.find((st) => statusIsActive(st.effectiveStatus)) || null;
          const groupHasActive = Boolean(activeStreaming && groupRunningStep);
          const groupErrors = group.steps.filter((st) => statusIsError(st.effectiveStatus)).length;
          const groupAborts = group.steps.filter((st) => st.effectiveStatus === 'aborted').length;
          const groupDone = group.steps.filter((st) => !statusIsActive(st.effectiveStatus)).length;
          const groupPct = groupRunningStep ? getProgressPercent(groupRunningStep) : null;
          const groupOpen = Object.prototype.hasOwnProperty.call(groupToggles, group.key)
            ? Boolean(groupToggles[group.key])
            : groupHasActive;
          const groupOriginOpen = Boolean(groupOrigins[group.key]);
          const groupDuration = group.steps.reduce((acc, st) => acc + (resolveStepDurationMs(st) || 0), 0);
          const compactMiddle = !groupHasActive && group.steps.length > 5 && !showAllGroups[group.key];
          const visibleSteps = compactMiddle ? [group.steps[group.steps.length - 1]] : group.steps;
          const hiddenCount = compactMiddle ? Math.max(0, group.steps.length - visibleSteps.length) : 0;
          const groupIconName = groupErrors > 0 ? 'triangle-alert' : (groupAborts > 0 ? 'circle-x' : 'circle-check');
          const groupStatusClass = (groupErrors > 0 || groupAborts > 0)
            ? 'is-err'
            : (groupHasActive ? 'is-running' : 'is-done');
          const runningProgressText = groupRunningStep
            ? formatDirectorDisplay(
              String(groupRunningStep.progressText || '').trim()
              || getToolDisplayLabel(groupRunningStep.tool, groupRunningStep.toolLabel),
            )
            : '';
          const groupStatusText = groupHasActive
            ? `${groupDone}/${group.steps.length}`
            : groupErrors > 0
              ? `${group.steps.length} · ${groupErrors} ${t('tools.error')}`
              : groupAborts > 0
                ? t('tools.summaryAborted', { total: group.steps.length, aborted: groupAborts })
                : `${group.steps.length} ${t('tools.done')}`;
          const originLabel = hideRawNodeIds
            ? (groupOriginOpen ? (isEn ? 'Hide technical details' : '收起技术详情') : (isEn ? 'Technical details' : '技术详情'))
            : (groupOriginOpen ? (isEn ? 'Hide source' : '收起原文') : (isEn ? 'Source' : '原文'));

          return (
            <div key={group.key} className={`zw-xf-group${groupHasActive ? ' is-running' : ''}`}>
              <div className="zw-xf-group-head">
                <button
                  type="button"
                  className="zw-xf-group-toggle"
                  aria-expanded={groupOpen}
                  onClick={() => toggleGroup(group.key, groupOpen)}
                >
                  <span className={`zw-chev${groupOpen ? ' is-open' : ''}`}>
                    <ZwIcon name="chevron-right" size={13} />
                  </span>
                  <span className={`zw-xf-group-ic ${groupStatusClass}`}>
                    <ZwIcon
                      name={groupHasActive ? 'loader-circle' : groupIconName}
                      size={13}
                      className={groupHasActive ? 'zw-spin' : undefined}
                    />
                  </span>
                  <b>{group.label}</b>
                  <span className="zw-xf-group-count">{groupStatusText}</span>
                  {groupHasActive && runningProgressText && (
                    <span className="zw-xf-group-live">
                      {runningProgressText}
                      {groupPct !== null ? ` · ${groupPct}%` : ''}
                    </span>
                  )}
                  {!groupHasActive && groupDuration > 0 && (
                    <span className="zw-xf-group-dur">
                      {isEn ? 'Step' : '步骤'}
                      {' '}
                      {formatDurationUnified(groupDuration, { isEn })}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  className={`zw-xf-origin-toggle${groupOriginOpen ? ' is-open' : ''}`}
                  aria-expanded={groupOriginOpen}
                  data-testid="execution-group-origin-toggle"
                  onClick={() => toggleGroupOrigin(group.key, groupOpen)}
                >
                  <ZwIcon name={groupOriginOpen ? 'chevron-up' : 'chevron-down'} size={11} />
                  <span>{originLabel}</span>
                </button>
              </div>

              {groupHasActive && (
                groupPct !== null ? (
                  <div
                    className="zw-tl-tool-bar zw-xf-group-bar"
                    role="progressbar"
                    aria-valuenow={groupPct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <div className="zw-tl-tool-bar-fill" style={{ width: `${groupPct}%` }} />
                  </div>
                ) : (
                  <div className="zw-tl-tool-bar is-indeterminate zw-xf-group-bar">
                    <div className="zw-tl-tool-bar-fill" />
                  </div>
                )
              )}

              {groupOpen && (
                <div className="zw-tl-tools-list zw-xf-group-steps">
                  {visibleSteps.map((st, vi) => {
                    const stepKey = st.id || `step_${vi}`;
                    const originKey = `${group.key}::${stepKey}`;
                    const status = st.effectiveStatus || 'done';
                    const running = status === 'running';
                    const active = statusIsActive(status);
                    const pct = getProgressPercent(st);
                    const statusClass = status === 'aborted'
                      ? 'is-aborted'
                      : (statusIsError(status) ? 'is-err' : 'is-done');
                    const iconName = typeof iconFor === 'function'
                      ? iconFor(st)
                      : (statusIsError(status) || status === 'aborted' ? 'circle-x' : 'circle-check');
                    const toolTitle = formatDirectorDisplay(getToolDisplayLabel(st.tool, st.toolLabel));
                    const progressText = formatDirectorDisplay(String(st.progressText || '').trim());
                    const stepStartMs = toEpochMs(st.startedAt);
                    const durationMs = resolveStepDurationMs(st);
                    const durationText = durationMs > 0 ? formatDurationUnified(durationMs, { isEn }) : '';
                    const originVisible = groupOriginOpen || Boolean(stepOrigins[originKey]);
                    const statusLabel = status === 'waiting_approval'
                      ? t('tools.waitingApproval')
                      : status === 'running'
                        ? t('tools.running')
                        : status === 'aborted'
                          ? t('tools.aborted')
                          : statusIsError(status)
                            ? t('tools.error')
                            : t('tools.done');

                    return (
                      <div
                        key={`${stepKey}_${vi}`}
                        className={`zw-tl-tool-row zw-xf-step ${statusClass}`}
                        data-testid={running ? 'tool-step-live' : 'tool-step-row'}
                      >
                        <div className="zw-xf-step-main">
                          {running ? (
                            <ZwIcon name="loader-circle" size={13} className="zw-spin" />
                          ) : (
                            <span className={`zw-tl-tool-ic ${statusClass}`}>
                              <ZwIcon name={iconName} size={13} />
                            </span>
                          )}
                          <span className="zw-xf-step-title">{toolTitle}</span>
                          {running && pct !== null && <span className="zw-xf-pct zw-mono">{pct}%</span>}
                          <span className="zw-xf-step-meta zw-mono">
                            <span>{statusLabel}</span>
                            {running && stepStartMs > 0 && (
                              <>
                                <span> · </span>
                                <RunningSeconds startedAt={stepStartMs} label={isEn ? 'Step' : '步骤'} isEn={isEn} />
                              </>
                            )}
                            {!running && durationText && (
                              <span>{` · ${isEn ? 'Step' : '步骤'} ${durationText}`}</span>
                            )}
                          </span>
                          <button
                            type="button"
                            className="zw-xf-origin-toggle zw-xf-step-origin-btn"
                            aria-expanded={originVisible}
                            data-testid="tool-step-origin-toggle"
                            onClick={() => toggleStepOrigin(group.key, originKey, groupOriginOpen)}
                          >
                            <ZwIcon name={originVisible ? 'chevron-up' : 'chevron-down'} size={11} />
                            <span>
                              {hideRawNodeIds
                                ? (originVisible ? (isEn ? 'Hide technical details' : '收起技术详情') : (isEn ? 'Technical details' : '技术详情'))
                                : (originVisible ? (isEn ? 'Hide source' : '收起原文') : (isEn ? 'Source' : '原文'))}
                            </span>
                          </button>
                        </div>

                        {progressText && <div className="zw-xf-step-prog">{progressText}</div>}

                        {active && (
                          <div className="zw-xf-step-progress" data-testid="tool-step-progress">
                            {pct !== null ? (
                              <div
                                className="zw-tl-tool-bar"
                                role="progressbar"
                                aria-valuenow={pct}
                                aria-valuemin={0}
                                aria-valuemax={100}
                              >
                                <div className="zw-tl-tool-bar-fill" style={{ width: `${pct}%` }} />
                              </div>
                            ) : (
                              <div className="zw-tl-tool-bar is-indeterminate">
                                <div className="zw-tl-tool-bar-fill" />
                              </div>
                            )}
                          </div>
                        )}

                        {originVisible && <StepOriginDetail step={st} isEn={isEn} />}
                      </div>
                    );
                  })}

                  {compactMiddle && hiddenCount > 0 && (
                    <button
                      type="button"
                      className="zw-tl-tools-more"
                      onClick={() => setShowAllGroups((prev) => ({ ...prev, [group.key]: true }))}
                    >
                      <ZwIcon name="chevron-down" size={12} />
                      <span>{t('tools.expandAll', { count: hiddenCount })}</span>
                    </button>
                  )}
                  {!groupHasActive && group.steps.length > 5 && showAllGroups[group.key] && (
                    <button
                      type="button"
                      className="zw-tl-tools-more"
                      onClick={() => setShowAllGroups((prev) => ({ ...prev, [group.key]: false }))}
                    >
                      <ZwIcon name="chevron-up" size={12} />
                      <span>{t('tools.collapseExtra')}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {liveArtifact && typeof onOpenDesignStudio === 'function' && (
        <div
          className="zw-xf-artifact-cta"
          data-testid="execution-open-design-studio"
          data-artifact-id={liveArtifact.artifactId || ''}
        >
          <span className="zw-xf-artifact-cta-label">
            <ZwIcon name="palette" size={13} />
            <span>{isEn ? 'Live design artifact ready for refinement' : '检测到设计活产物，可前往工作室继续精修'}</span>
          </span>
          <button
            type="button"
            className="zw-btn sm pri"
            onClick={() => onOpenDesignStudio({
              ...liveArtifact,
              artifactId: liveArtifact.artifactId || liveArtifact.id || '',
            })}
          >
            <ZwIcon name="external-link" size={12} />
            <span>{isEn ? 'Refine in Design Studio' : '在设计工作室精修'}</span>
          </button>
        </div>
      )}
    </div>
  );
}
