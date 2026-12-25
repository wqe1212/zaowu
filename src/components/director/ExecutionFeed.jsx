import React, { useMemo, useState } from 'react';
import { ZwIcon } from '../Icons.jsx';
import { getToolDisplayLabel } from '../../../shared/agent-tool-labels.cjs';

/**
 * 极简渐进披露执行流（对标 Claude / Codex）：
 * - 无三层套娃边框、无双层横向穿梭进度条、无常驻蓝色「技术详情」按钮、无重复秒表；
 * - 默认折叠为单行低对比度摘要；一次点击整行展开左侧 1px 细竖线导引的简洁步骤；
 *   二次点击单步才展开原始参数/结果/输出尾部抽屉。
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

function getProgressPercent(step) {
  const raw = step?.progressPercent;
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function resolveTotalDurationMs(steps, turnStartedAt) {
  const explicitStart = toEpochMs(turnStartedAt);
  const stepStarts = steps.map((st) => toEpochMs(st.startedAt)).filter((v) => v > 0);
  const start = explicitStart > 0 ? explicitStart : (stepStarts.length > 0 ? Math.min(...stepStarts) : 0);
  const stepEnds = steps.map((st) => {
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
  return steps.reduce((acc, st) => acc + (resolveStepDurationMs(st) || 0), 0);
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
  const [groupExpanded, setGroupExpanded] = useState(false);
  const [stepOrigins, setStepOrigins] = useState({});
  const [showAllSteps, setShowAllSteps] = useState(false);
  const t = typeof tProp === 'function' ? tProp : fallbackT;
  const isEn = isEnglish(language);
  const normalizedSteps = useMemo(() => normalizeFeedSteps(steps, activeStreaming), [steps, activeStreaming]);
  const liveArtifact = useMemo(() => detectLiveArtifactFromSteps(normalizedSteps), [normalizedSteps]);

  const stageSummaryList = useMemo(() => {
    const seen = new Set();
    const labels = [];
    normalizedSteps.forEach((st) => {
      const info = resolveStageInfo(st, isEn);
      if (!seen.has(info.label)) {
        seen.add(info.label);
        labels.push(info.label);
      }
    });
    return labels;
  }, [normalizedSteps, isEn]);

  if (normalizedSteps.length === 0) return null;

  const formatDirectorDisplay = (raw) => (hideRawNodeIds ? sanitizeDirectorText(raw) : String(raw || ''));

  const runningStep = normalizedSteps.find((st) => statusIsActive(st.effectiveStatus)) || null;
  const finishedSteps = normalizedSteps.filter((st) => !statusIsActive(st.effectiveStatus));
  const errorCount = finishedSteps.filter((st) => statusIsError(st.effectiveStatus)).length;
  const abortedCount = finishedSteps.filter((st) => st.effectiveStatus === 'aborted').length;
  const hasActiveRunning = Boolean(activeStreaming && runningStep);
  const totalDurationMs = !hasActiveRunning ? resolveTotalDurationMs(normalizedSteps, turnStartedAt) : 0;
  const totalDurLabel = totalDurationMs > 0 ? formatDurationUnified(totalDurationMs, { isEn }) : '';

  const stageBrief = stageSummaryList.slice(0, 2).join(isEn ? ', ' : '、');
  const headlineText = formatDirectorDisplay(headline || (
    hasActiveRunning
      ? (isEn
        ? `Running ${runningStep ? resolveStageInfo(runningStep, true).label : ''}`
        : `正在 ${runningStep ? resolveStageInfo(runningStep, false).label : '执行'}`)
      : errorCount > 0
        ? (isEn ? `Ran ${normalizedSteps.length} steps · ${errorCount} failed` : `已执行 ${normalizedSteps.length} 步 · ${errorCount} 项失败`)
        : abortedCount > 0
          ? t('tools.summaryAborted', { total: normalizedSteps.length, aborted: abortedCount })
          : (isEn
            ? `Ran ${normalizedSteps.length} steps${stageBrief ? ` · ${stageBrief}` : ''}`
            : `已执行 ${normalizedSteps.length} 步${stageBrief ? ` · ${stageBrief}` : ''}`)
  ));

  const runningDetail = hasActiveRunning
    ? formatDirectorDisplay(String(runningStep.progressText || '').trim())
    : '';
  const headIcon = errorCount > 0 ? 'triangle-alert' : (abortedCount > 0 ? 'circle-x' : '');

  const compactMiddle = !hasActiveRunning && normalizedSteps.length > 8 && !showAllSteps;
  const visibleSteps = compactMiddle ? normalizedSteps.slice(-6) : normalizedSteps;
  const hiddenCount = compactMiddle ? Math.max(0, normalizedSteps.length - visibleSteps.length) : 0;

  return (
    <div className={`zw-tl-tools zw-xf zw-fold-plain${hasActiveRunning ? ' is-running' : ''}`} data-testid="tool-group-card">
      <button
        type="button"
        className="zw-xf-head zw-fold-line"
        aria-expanded={groupExpanded}
        data-testid="execution-group-origin-toggle"
        onClick={() => setGroupExpanded((v) => !v)}
      >
        <span className={`zw-chev${groupExpanded ? ' is-open' : ''}`}>
          <ZwIcon name="chevron-right" size={12} />
        </span>
        {hasActiveRunning && (
          <ZwIcon name="loader-circle" size={12} className="zw-spin zw-xf-run-ic" />
        )}
        {!hasActiveRunning && headIcon && (
          <span className={`zw-xf-head-status${errorCount > 0 || abortedCount > 0 ? ' is-err' : ''}`}>
            <ZwIcon name={headIcon} size={12} />
          </span>
        )}
        <span className="zw-xf-head-title">{headlineText}</span>
        {runningDetail && <span className="zw-xf-head-summary">{runningDetail}</span>}
        {totalDurLabel && (
          <span className="zw-xf-turn" data-testid="execution-turn-elapsed">
            {totalDurLabel}
          </span>
        )}
      </button>

      {groupExpanded && (
        <div className="zw-xf-steps zw-fold-branch">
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
            const pct = getProgressPercent(st);
            const statusClass = status === 'aborted'
              ? 'is-aborted'
              : (statusIsError(status) ? 'is-err' : 'is-done');
            const iconName = typeof iconFor === 'function'
              ? iconFor(st)
              : (st.effectiveStatus === 'aborted' || statusIsError(status) ? 'circle-x' : 'check');
            const toolTitle = formatDirectorDisplay(getToolDisplayLabel(st.tool, st.toolLabel));
            const progressText = formatDirectorDisplay(String(st.progressText || '').trim());
            const durationMs = resolveStepDurationMs(st);
            const durationText = durationMs > 0 ? formatDurationUnified(durationMs, { isEn }) : '';
            const originVisible = Boolean(stepOrigins[stepKey]);
            const statusLabel = status === 'waiting_approval'
              ? t('tools.waitingApproval')
              : status === 'running'
                ? t('tools.running')
                : status === 'aborted'
                  ? t('tools.aborted')
                  : statusIsError(status)
                    ? t('tools.error')
                    : '';

            return (
              <div
                key={`${stepKey}_${vi}`}
                className={`zw-xf-step ${statusClass}`}
                data-testid={running ? 'tool-step-live' : 'tool-step-row'}
              >
                <button
                  type="button"
                  className="zw-xf-step-btn"
                  aria-expanded={originVisible}
                  data-testid="tool-step-origin-toggle"
                  onClick={() => setStepOrigins((prev) => ({ ...prev, [stepKey]: !prev[stepKey] }))}
                >
                  <span className={`zw-xf-step-ic ${statusClass}`}>
                    {running ? (
                      <ZwIcon name="loader-circle" size={11} className="zw-spin" />
                    ) : (
                      <ZwIcon name={iconName} size={11} />
                    )}
                  </span>
                  <span className="zw-xf-step-title">{toolTitle}</span>
                  {progressText && (
                    <span className="zw-xf-step-prog">{progressText}</span>
                  )}
                  {running && pct !== null && (
                    <span className="zw-xf-pct zw-mono" data-testid="tool-step-progress">{pct}%</span>
                  )}
                  {statusLabel && <span className="zw-xf-step-status">{statusLabel}</span>}
                  {!active && durationText && (
                    <span className="zw-xf-step-dur">{durationText}</span>
                  )}
                </button>

                {originVisible && <StepOriginDetail step={st} isEn={isEn} />}
              </div>
            );
          })}
          {!hasActiveRunning && normalizedSteps.length > 8 && showAllSteps && (
            <button
              type="button"
              className="zw-xf-more-btn"
              onClick={() => setShowAllSteps(false)}
            >
              {t('tools.collapseExtra')}
            </button>
          )}
        </div>
      )}

      {liveArtifact && typeof onOpenDesignStudio === 'function' && (
        <div
          className="zw-xf-artifact-cta"
          data-testid="execution-open-design-studio"
          data-artifact-id={liveArtifact.artifactId || ''}
        >
          <span className="zw-xf-artifact-cta-label">
            <ZwIcon name="palette" size={12} />
            <span>{isEn ? 'Live design artifact ready' : '设计活产物已就绪'}</span>
          </span>
          <button
            type="button"
            className="zw-xf-artifact-btn"
            onClick={() => onOpenDesignStudio({
              ...liveArtifact,
              artifactId: liveArtifact.artifactId || liveArtifact.id || '',
            })}
          >
            <span>{isEn ? 'Open in Design Studio' : '去设计工作室精修'}</span>
          </button>
        </div>
      )}
    </div>
  );
}
