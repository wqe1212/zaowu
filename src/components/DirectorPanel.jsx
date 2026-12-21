import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { usePresence, prefersReducedMotion } from '../hooks/usePresence.js';
import { useI18n } from '../hooks/useI18n.js';
import { BrandTile } from './BrandMark.jsx';
import { ZwIcon } from './Icons.jsx';
import { DirectorPlanBoard } from './DirectorPlanBoard.jsx';
import ReviewCard from './ReviewCard.jsx';
import ResultSummary from './ResultSummary.jsx';
import MarkdownMessageView from './MarkdownMessageView.jsx';
import LiveTextBubble from './LiveTextBubble.jsx';
import StyleGalleryCard from './StyleGalleryCard.jsx';
import ArtifactPreviewModal from './ArtifactPreviewModal.jsx';
import WorkflowErrorRecoveryCard from './WorkflowErrorRecoveryCard.jsx';
import VoiceCastPanel from './VoiceCastPanel.jsx';
import {
  DirectorAskChoicesCard,
  DirectorProductionPlanCard,
  DirectorSopEntryCard,
  DirectorMinimalVideoCard,
  DirectorFallbackNoticeCard,
  DirectorErrorGuideCard,
} from './DirectorGuidedCards.jsx';
import { sanitizeUiText } from '../utils/markdown-sanitize.js';
import { estimateWorkflowCalls } from '../app/flow-helpers.js';
import {
  shouldShowInfiniteSyncHint,
  shouldTranslateThinkingText,
  switchBackupAndRetryTurn,
  CHAT_MODE_META,
  normalizeChatMode,
  cycleChatMode,
  detectSlashTrigger,
  filterSlashCommands,
  parseSlashCommand,
} from '../../shared/director-ui-helpers.cjs';
import { getToolDisplayLabel } from '../../shared/agent-tool-labels.cjs';
import {
  FEATURED_BADGE,
  FEATURED_BADGE_EN,
  FEATURED_SUBTITLE,
  FEATURED_SUBTITLE_EN,
  MORE_TEMPLATES_LABEL,
  MORE_TEMPLATES_LABEL_EN,
  partitionTemplateItems,
} from '../../shared/template-catalog.cjs';

const HERO_PRESETS = [
  {
    icon: 'workflow',
    title: '一键搭工作流',
    text: '我想制作一支高质量产品/故事短片，请帮我规划包含内容创作、人工审核打回和 1080P 成片合成的工作流',
  },
  {
    icon: 'book-open',
    title: '资料 / 链接直出',
    text: '请读取我提供的网页或本地文档、图片与文件夹资料，自动写好分镜并用动效合成一支 1080P 宣传片',
  },
  {
    icon: 'box',
    title: '3D 运镜与分镜',
    text: '带我构思一组含镜头景别与推拉运镜规划的分镜方案，并在无限画布中调试对比画面效果',
  },
];

const PERMISSION_LABELS = {
  auto: '智能安全放行',
  allow_all: '全程自动执行',
  ask: '关键操作先问我',
};

function formatShortModelName(modelId) {
  const s = String(modelId || '').trim();
  if (!s) return '';
  if (s.includes('/')) {
    const parts = s.split('/').filter(Boolean);
    return parts[parts.length - 1] || s;
  }
  return s;
}

function stripIpcErrorText(raw) {
  return String(raw || '')
    .replace(/Error invoking remote method '[^']+':\s*(?:Error:\s*)?/gi, '')
    .replace(/^Error:\s*/i, '')
    .trim();
}

function formatCleanModeTag(rawTag) {
  let s = String(rawTag || '').trim();
  if (!s) return '';
  s = s.replace(/\s*\(ACP[^)]*\)/gi, '');
  s = s.replace(/\s*·\s*SSE\b/gi, '');
  s = s.replace(/^大模型全能驱动\s*·\s*/i, '');
  s = s.replace(/^内置离线专家引擎\s*·\s*免密钥响应$/i, '离线基础模式');
  s = s.trim();
  return formatShortModelName(s);
}

function detectAtTrigger(text, cursorPos) {
  const safeText = String(text || '');
  const pos = typeof cursorPos === 'number' ? cursorPos : safeText.length;
  const before = safeText.slice(0, pos);
  const m = before.match(/([@＠])([^\s@＠]{0,32})$/);
  if (!m) return null;
  const atChar = m[1];
  const query = m[2] || '';
  const start = pos - query.length - 1;
  // 仅排除明显英文邮箱格式（如 a@b.com），确保 23234@、帮我用@ 必触发
  if (atChar === '@' && start > 0) {
    const charBefore = before.slice(0, start);
    const emailLocalMatch = charBefore.match(/([a-zA-Z0-9._%+-]+)$/);
    if (emailLocalMatch) {
      const localPart = emailLocalMatch[1];
      const afterAt = safeText.slice(start + 1);
      const domainAhead = afterAt.match(/^([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+)/);
      if (domainAhead && (/[a-zA-Z]/.test(localPart) || query.includes('.'))) {
        return null;
      }
    }
  }
  return { start, end: pos, query };
}

function inferPathKind(filePath) {
  const p = String(filePath || '');
  if (/\.(png|jpe?g|webp|gif|bmp)$/i.test(p)) return 'image';
  if (/\.(mp4|mov|webm|mkv|avi)$/i.test(p)) return 'video';
  return 'file';
}

function inferArtifactIcon(art) {
  const t = String(art?.type || '').toLowerCase();
  const k = inferPathKind(art?.filePath);
  if (k === 'image' || t.includes('image') || t.includes('img')) return 'image';
  if (k === 'video' || t.includes('video') || t.includes('mp4')) return 'video';
  return 'file-text';
}

function matchesAtQuery(query, ...fields) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  return fields.some((f) => String(f || '').toLowerCase().includes(q));
}

function AttachmentKindIcon({ kind, size = 12 }) {
  if (kind === 'folder') return <ZwIcon name="folder" size={size} />;
  if (kind === 'image') return <ZwIcon name="image" size={size} />;
  if (kind === 'video') return <ZwIcon name="video" size={size} />;
  if (kind === 'url') return <ZwIcon name="link" size={size} />;
  return <ZwIcon name="file-text" size={size} />;
}

function extractThinkingTailPreview(rawText) {
  const normalized = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  return normalized.length > 80 ? `…${normalized.slice(-80)}` : normalized;
}

function formatToolDuration(ms) {
  if (ms === null || ms === undefined || ms === '') return '';
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1000) return `${Math.max(1, Math.round(n))}ms`;
  return `${(n / 1000).toFixed(1)}s`;
}

function ThinkingFold({
  text,
  activeStreaming = false,
  defaultExpanded = false,
  language = 'zh-CN',
  translateThinkingToZh = true,
  t: tProp,
}) {
  const t = typeof tProp === 'function' ? tProp : (k, vars) => {
    if (k === 'thinking.title') return '思考过程';
    if (k === 'thinking.streaming') return '推理中';
    if (k === 'thinking.chars') return `${vars?.count ?? 0} 字`;
    if (k === 'thinking.translating') return '翻译中…';
    if (k === 'thinking.showOriginal') return '原文';
    if (k === 'thinking.showTranslated') return '译文';
    if (k === 'thinking.placeholderPreview') return '正在梳理思路';
    if (k === 'thinking.downloadPack') return '下载翻译语言包 (36MB)';
    if (k === 'thinking.downloadingPack') return `下载中 ${vars?.percent ?? 0}%…`;
    return k;
  };
  const [expanded, setExpanded] = useState(Boolean(defaultExpanded));
  const [translatedText, setTranslatedText] = useState('');
  const [translating, setTranslating] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [needsDownload, setNeedsDownload] = useState(false);
  const [packState, setPackState] = useState({ status: 'not_downloaded', percent: 0 });
  const [retryTrigger, setRetryTrigger] = useState(0);

  const translatedSourceRef = useRef('');
  const lastTranslateAtRef = useRef(0);
  const lastAttemptLenRef = useRef(0);
  const inFlightTextRef = useRef('');
  const activeReqIdRef = useRef(0);
  const mountedRef = useRef(true);
  const pendingTimerRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const getPack = typeof window !== 'undefined'
      ? (window.zaowuAPI?.getTranslatorPackStatus || window.zaowu?.getTranslatorPackStatus)
      : null;
    if (typeof getPack === 'function') {
      Promise.resolve(getPack()).then((st) => {
        if (mountedRef.current && st && typeof st === 'object') {
          setPackState((prev) => ({ ...prev, ...st }));
        }
      }).catch(() => {});
    }
    const sub = typeof window !== 'undefined'
      ? (window.zaowuAPI?.onTranslatorPackProgress || window.zaowu?.onTranslatorPackProgress)
      : null;
    if (typeof sub !== 'function') return undefined;
    return sub((st) => {
      if (!mountedRef.current || !st || typeof st !== 'object') return;
      setPackState((prev) => ({ ...prev, ...st }));
      if (st.status === 'ready') {
        setNeedsDownload(false);
        translatedSourceRef.current = '';
        setRetryTrigger((n) => n + 1);
      }
    });
  }, []);

  const shouldAutoTranslate = Boolean(
    language === 'zh-CN'
    && translateThinkingToZh
    && text
    && shouldTranslateThinkingText(text),
  );

  useEffect(() => {
    if (pendingTimerRef.current) {
      clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = 0;
    }
    if (!shouldAutoTranslate) return undefined;
    if (translatedSourceRef.current === text && translatedText) return undefined;

    const translateApi = typeof window !== 'undefined' ? window.zaowuAPI?.translateThinking : null;
    if (typeof translateApi !== 'function') return undefined;

    const runTranslate = (snapshotText) => {
      if (!mountedRef.current || !snapshotText) return;
      if (inFlightTextRef.current === snapshotText) return;
      if (inFlightTextRef.current && activeStreaming) return;

      const reqId = ++activeReqIdRef.current;
      inFlightTextRef.current = snapshotText;
      lastTranslateAtRef.current = Date.now();
      lastAttemptLenRef.current = snapshotText.length;
      setTranslating(true);
      Promise.resolve(translateApi({ text: snapshotText }))
        .then((res) => {
          if (!mountedRef.current || reqId !== activeReqIdRef.current) return;
          if (res?.ok && res.translatedText) {
            translatedSourceRef.current = snapshotText;
            setTranslatedText(res.translatedText);
            setNeedsDownload(false);
          } else if (res?.needsDownload) {
            setNeedsDownload(true);
            if (res.packStatus && typeof res.packStatus === 'object') {
              setPackState((prev) => ({ ...prev, ...res.packStatus }));
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          if (inFlightTextRef.current === snapshotText) {
            inFlightTextRef.current = '';
          }
          if (!mountedRef.current) return;
          if (reqId === activeReqIdRef.current) {
            setTranslating(false);
          }
        });
    };

    if (!activeStreaming) {
      runTranslate(text);
      return undefined;
    }

    // 流式思考期间：累计 >= 80 字符且距上次请求 >= 2000ms 即增量离线翻译
    const deltaLen = text.length - lastAttemptLenRef.current;
    if (text.length < 80 || (lastAttemptLenRef.current > 0 && deltaLen < 80)) {
      return undefined;
    }
    const elapsed = Date.now() - lastTranslateAtRef.current;
    if (elapsed >= 2000) {
      runTranslate(text);
    } else {
      pendingTimerRef.current = setTimeout(() => {
        pendingTimerRef.current = 0;
        runTranslate(text);
      }, Math.max(80, 2000 - elapsed));
    }

    return () => {
      if (pendingTimerRef.current) {
        clearTimeout(pendingTimerRef.current);
        pendingTimerRef.current = 0;
      }
    };
  }, [shouldAutoTranslate, activeStreaming, text, translatedText, retryTrigger]);

  if (!text) return null;

  const canUseTranslation = Boolean(
    language === 'zh-CN'
    && translateThinkingToZh
    && translatedText
    && !showOriginal,
  );
  const displayText = canUseTranslation ? translatedText : text;
  const preview = extractThinkingTailPreview(displayText);

  return (
    <div className={`zw-tl-think${expanded ? ' is-open' : ''}`}>
      <div className="zw-tl-think-head">
        <button
          type="button"
          className="zw-tl-think-sum"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <span className={`zw-chev${expanded ? ' is-open' : ''}`}>
            <ZwIcon name="chevron-right" size={13} />
          </span>
          <ZwIcon name="brain" size={13} />
          <b>{t('thinking.title')}</b>
          <span className="fold-preview">{preview || t('thinking.placeholderPreview')}</span>
          <span className="fold-meta">
            {activeStreaming
              ? t('thinking.streaming')
              : (translating ? t('thinking.translating') : t('thinking.chars', { count: displayText.length }))}
          </span>
        </button>
        {language === 'zh-CN' && translateThinkingToZh && !translatedText && needsDownload && (
          <button
            type="button"
            className="zw-tl-think-pack-btn"
            data-testid="thinking-pack-download-btn"
            disabled={packState.status === 'downloading'}
            onClick={() => {
              const fn = window.zaowuAPI?.downloadTranslatorPack || window.zaowu?.downloadTranslatorPack;
              if (typeof fn === 'function') fn();
            }}
          >
            {packState.status === 'downloading'
              ? t('thinking.downloadingPack', { percent: packState.percent || 0 })
              : t('thinking.downloadPack')}
          </button>
        )}
        {language === 'zh-CN' && translateThinkingToZh && translatedText && (
          <button
            type="button"
            className={`zw-tl-think-lang-btn${!showOriginal ? ' is-translated' : ''}`}
            data-testid="thinking-lang-toggle"
            onClick={() => setShowOriginal((v) => !v)}
          >
            {showOriginal ? t('thinking.showTranslated') : t('thinking.showOriginal')}
          </button>
        )}
      </div>
      {expanded && (
        <div className="zw-tl-think-body">
          <pre className="zw-ide-thk-pre" data-testid="thinking-body-pre">{displayText}</pre>
        </div>
      )}
    </div>
  );
}

/** 独立秒级耗时子组件，隔离 setInterval 重渲染，避免每秒刷新整棵 DirectorPanel。 */
function LiveElapsedTimer({ startedAt, active }) {
  const [elapsedSec, setElapsedSec] = useState(0);
  const startRef = useRef(0);

  useEffect(() => {
    if (!active) {
      startRef.current = 0;
      setElapsedSec(0);
      return undefined;
    }
    const baseMs = Number(startedAt) || startRef.current || Date.now();
    startRef.current = baseMs;
    const updateSec = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - baseMs) / 1000)));
    };
    updateSec();
    const timer = setInterval(updateSec, 1000);
    return () => clearInterval(timer);
  }, [active, startedAt]);

  return <span className="zw-live-time">{elapsedSec}s</span>;
}

/** 独立步骤运行秒数标签，避免 ToolGroupCard 整卡每秒重渲染。 */
function RunningElapsedText({ label, startedAt }) {
  const [elapsedSec, setElapsedSec] = useState(() => (
    startedAt ? Math.max(0, Math.floor((Date.now() - Number(startedAt)) / 1000)) : 0
  ));

  useEffect(() => {
    if (!startedAt) return undefined;
    const baseMs = Number(startedAt);
    const updateSec = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - baseMs) / 1000)));
    };
    updateSec();
    const timer = setInterval(updateSec, 1000);
    return () => clearInterval(timer);
  }, [startedAt]);

  return <>{`${label}${elapsedSec > 0 ? ` · ${elapsedSec}s` : ''}`}</>;
}

function ToolGroupCard({ steps = [], activeStreaming = false, t: tProp }) {
  const [showAllFinished, setShowAllFinished] = useState(false);
  const [expandedDetailIds, setExpandedDetailIds] = useState(() => new Set());

  const t = typeof tProp === 'function' ? tProp : (k, vars) => {
    if (k === 'tools.running') return '执行中';
    if (k === 'tools.waitingApproval') return '待授权';
    if (k === 'tools.done') return '已完成';
    if (k === 'tools.error') return '失败';
    if (k === 'tools.aborted') return '已中止';
    if (k === 'tools.summaryAborted') return `${vars?.total ?? 0} 步 · ${vars?.aborted ?? 0} 已中止`;
    if (k === 'tools.expandAll') return `展开其余 ${vars?.count ?? 0} 步`;
    if (k === 'tools.collapseExtra') return '收起中间步骤';
    if (k === 'tools.stepDetail') return '查看详情';
    if (k === 'tools.stepCollapse') return '收起';
    return k;
  };

  const safeSteps = Array.isArray(steps) ? steps.filter(Boolean) : [];
  const normalizedSteps = safeSteps.map((st) => {
    const rawStatus = String(st.status || '').toLowerCase();
    const isRunningRaw = rawStatus === 'running' || rawStatus === 'waiting_approval';
    const isAbortedRaw = rawStatus === 'cancelled' || rawStatus === 'canceled' || rawStatus === 'aborted';
    const effectiveStatus = (isRunningRaw && !activeStreaming) || isAbortedRaw
      ? 'aborted'
      : (rawStatus || 'done');
    return {
      ...st,
      effectiveStatus,
    };
  });

  const hasActiveRunning = activeStreaming && normalizedSteps.some(
    (st) => st.effectiveStatus === 'running' || st.effectiveStatus === 'waiting_approval',
  );

  if (normalizedSteps.length === 0) return null;

  const runningSteps = normalizedSteps.filter(
    (st) => st.effectiveStatus === 'running' || st.effectiveStatus === 'waiting_approval',
  );
  const finishedSteps = normalizedSteps.filter(
    (st) => st.effectiveStatus !== 'running' && st.effectiveStatus !== 'waiting_approval',
  );
  const errorCount = finishedSteps.filter((st) => st.effectiveStatus === 'error' || st.effectiveStatus === 'denied').length;
  const abortedCount = finishedSteps.filter((st) => st.effectiveStatus === 'aborted').length;

  // 默认透明展示所有工具步骤；当且仅当全部结束且数量 > 5 时，默认折叠中间步骤
  const shouldCompactMiddle = !hasActiveRunning && runningSteps.length === 0 && finishedSteps.length > 0 && !showAllFinished;
  const visibleFinishedSteps = shouldCompactMiddle
    ? [finishedSteps[finishedSteps.length - 1]]
    : finishedSteps;
  const hiddenCount = shouldCompactMiddle ? Math.max(0, finishedSteps.length - visibleFinishedSteps.length) : 0;

  const toggleDetail = (stepKey) => {
    setExpandedDetailIds((prev) => {
      const next = new Set(prev);
      if (next.has(stepKey)) next.delete(stepKey);
      else next.add(stepKey);
      return next;
    });
  };

  const renderStatusBadge = (st) => {
    if (st.effectiveStatus === 'waiting_approval') return t('tools.waitingApproval');
    if (st.effectiveStatus === 'running') {
      return <RunningElapsedText label={t('tools.running')} startedAt={st.startedAt} />;
    }
    if (st.effectiveStatus === 'aborted') {
      const dur = formatToolDuration(st.durationMs);
      return dur ? `${t('tools.aborted')} · ${dur}` : t('tools.aborted');
    }
    if (st.effectiveStatus === 'error' || st.effectiveStatus === 'denied') return t('tools.error');
    const dur = formatToolDuration(st.durationMs);
    return dur || t('tools.done');
  };

  return (
    <div className="zw-tl-tools" data-testid="tool-group-card">
      <div className="zw-tl-tools-head">
        <ZwIcon name={errorCount > 0 ? 'triangle-alert' : (abortedCount > 0 ? 'circle-x' : 'terminal')} size={13} />
        <b>
          {hasActiveRunning
            ? `${t('tools.running')} (${finishedSteps.length}/${normalizedSteps.length})`
            : errorCount > 0
              ? `${normalizedSteps.length} · ${errorCount} ${t('tools.error')}`
              : abortedCount > 0
                ? t('tools.summaryAborted', { total: normalizedSteps.length, aborted: abortedCount })
                : `${normalizedSteps.length} ${t('tools.done')}`}
        </b>
        {shouldCompactMiddle && (
          <span className="fold-preview">
            {(runningSteps[0] || finishedSteps[finishedSteps.length - 1])?.thoughtSummary
              || getToolDisplayLabel(
                (runningSteps[0] || finishedSteps[finishedSteps.length - 1])?.tool,
                (runningSteps[0] || finishedSteps[finishedSteps.length - 1])?.toolLabel,
              )}
          </span>
        )}
      </div>

      {/* 进行中步骤：实时显示指令预览 / 进度文案 / 进度条 / 输出尾行 */}
      {runningSteps.map((st, idx) => {
        const pct = typeof st.progressPercent === 'number' && Number.isFinite(st.progressPercent)
          ? Math.max(0, Math.min(100, Math.round(st.progressPercent)))
          : null;
        const previewCmd = st.command || st.argsPreview || '';
        const tailText = Array.isArray(st.outputTail) ? st.outputTail.join('\n').trim() : String(st.outputTail || '').trim();
        const stepLabel = getToolDisplayLabel(st.tool, st.toolLabel);
        return (
          <div key={st.id || `live_${idx}`} className="zw-tl-tool-live is-expanded" data-testid="tool-step-live">
            <div className="zw-tl-tool-live-row">
              <ZwIcon name="loader-circle" size={13} className="zw-spin" />
              <b>{st.thoughtSummary || stepLabel}</b>
              {st.tool && <code className="zw-tool-code">{stepLabel}</code>}
              <span className="zw-mono u-fs11 u-c3 u-ml-a">
                {pct !== null ? `${pct}% · ${renderStatusBadge(st)}` : renderStatusBadge(st)}
              </span>
            </div>
            {previewCmd && (
              <div className="zw-tl-tool-cmd zw-mono" title={previewCmd}>{previewCmd}</div>
            )}
            {st.progressText && (
              <div className="zw-tl-tool-prog">{st.progressText}</div>
            )}
            {pct !== null ? (
              <div className="zw-tl-tool-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                <div className="zw-tl-tool-bar-fill" style={{ width: `${pct}%` }} />
              </div>
            ) : (
              <div className="zw-tl-tool-bar is-indeterminate">
                <div className="zw-tl-tool-bar-fill" />
              </div>
            )}
            {tailText && (
              <pre className="zw-tl-tool-tail">{tailText}</pre>
            )}
          </div>
        );
      })}

      {/* 已结束 / 已中止步骤：默认逐行透明呈现，仅超过 5 步且全完成时折叠中间 */}
      {visibleFinishedSteps.length > 0 && (
        <div className="zw-tl-tools-list">
          {visibleFinishedSteps.map((st, vi) => {
            const stepKey = st.id || `fin_${vi}`;
            const isDetailOpen = expandedDetailIds.has(stepKey);
            const previewCmd = st.command || st.argsPreview || '';
            const cleanSummary = st.summary ? stripIpcErrorText(st.summary) : '';
            const tailText = Array.isArray(st.outputTail) ? st.outputTail.join('\n').trim() : String(st.outputTail || '').trim();
            const hasMoreDetail = Boolean(
              tailText
              || (cleanSummary && cleanSummary.length > 100)
              || (previewCmd && previewCmd.length > 80),
            );
            const iconName = (st.effectiveStatus === 'error' || st.effectiveStatus === 'denied' || st.effectiveStatus === 'aborted')
              ? 'circle-x'
              : 'circle-check';
            const statusClass = st.effectiveStatus === 'aborted'
              ? 'is-aborted'
              : (st.effectiveStatus === 'error' || st.effectiveStatus === 'denied' ? 'is-err' : 'is-done');
            const showHiddenInsert = shouldCompactMiddle && vi === 0 && hiddenCount > 0;

            return (
              <React.Fragment key={stepKey}>
                <div className={`zw-tl-tool-row ${statusClass}`} data-testid="tool-step-row">
                  <div className="zw-tl-tool-row-main">
                    <span className={`zw-tl-tool-ic ${statusClass}`}>
                      <ZwIcon name={iconName} size={13} />
                    </span>
                    <span className="zw-tl-tool-title">{st.thoughtSummary || getToolDisplayLabel(st.tool, st.toolLabel)}</span>
                    {st.tool && <code className="zw-tool-code">{getToolDisplayLabel(st.tool, st.toolLabel)}</code>}
                    <span className="zw-tl-tool-meta zw-mono">{renderStatusBadge(st)}</span>
                  </div>
                  {previewCmd && (
                    <div className={`zw-tl-tool-cmd zw-mono${isDetailOpen ? ' is-expanded' : ''}`} title={previewCmd}>{previewCmd}</div>
                  )}
                  {cleanSummary && (
                    <div className={`zw-tl-tool-summary${isDetailOpen ? ' is-open' : ''}`}>
                      {isDetailOpen || cleanSummary.length <= 120 ? cleanSummary : `${cleanSummary.slice(0, 120)}…`}
                    </div>
                  )}
                  {isDetailOpen && tailText && (
                    <pre className="zw-tl-tool-tail">{tailText}</pre>
                  )}
                  {hasMoreDetail && (
                    <button
                      type="button"
                      className="zw-tl-tool-detail-btn"
                      onClick={() => toggleDetail(stepKey)}
                    >
                      {isDetailOpen ? t('tools.stepCollapse') : t('tools.stepDetail')}
                    </button>
                  )}
                </div>
                {showHiddenInsert && (
                  <button
                    type="button"
                    className="zw-tl-tools-more"
                    onClick={() => setShowAllFinished(true)}
                  >
                    <ZwIcon name="chevron-down" size={12} />
                    <span>{t('tools.expandAll', { count: hiddenCount })}</span>
                  </button>
                )}
              </React.Fragment>
            );
          })}
          {!hasActiveRunning && finishedSteps.length > 5 && showAllFinished && (
            <button
              type="button"
              className="zw-tl-tools-more"
              onClick={() => setShowAllFinished(false)}
            >
              <ZwIcon name="chevron-up" size={12} />
              <span>{t('tools.collapseExtra')}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const MemoToolGroupCard = React.memo(ToolGroupCard);

function buildMessageArtifacts(m, language = 'zh-CN') {
  const isEn = language === 'en-US';
  const rawImages = Array.isArray(m.mediaArtifact?.images) && m.mediaArtifact.images.length > 0
    ? m.mediaArtifact.images
    : (m.mediaArtifact?.pngPath
      ? [{ path: m.mediaArtifact.pngPath, fileName: m.mediaArtifact.pngPath.split(/[\\/]/).pop(), label: isEn ? 'Rendered visual' : '渲染视觉稿' }]
      : []);
  const images = rawImages.filter((im) => im && im.path && im.purpose !== 'probe');
  const files = Array.isArray(m.mediaArtifact?.files) ? m.mediaArtifact.files : [];
  const byName = {};
  images.forEach((im) => {
    const item = { kind: 'image', path: im.path, fileName: im.fileName || im.path?.split(/[\\/]/).pop(), label: im.label || (isEn ? 'Rendered visual' : '渲染视觉稿') };
    if (item.fileName) byName[item.fileName] = item;
  });
  files.forEach((f) => {
    const item = { kind: 'file', filePath: f.filePath, fileName: f.fileName, relPath: f.relPath, label: f.fileName };
    if (f.fileName) byName[f.fileName] = item;
    if (f.relPath) byName[f.relPath] = item;
  });
  return { images, files, byName };
}

export default function DirectorPanel({
  sop,
  appState,
  runState,
  inputs,
  uiPrefs,
  sessionsList = [],
  activeSession = null,
  chatMode = 'agent',
  onChangeChatMode,
  onNewSession,
  agentState = {},
  workflowItems = [],
  directorSkills = [],
  extensionsList = [],
  activeProject = null,
  selectedNodeId = '',
  focusedInfiniteNode = null,
  onClearFocusedNode,
  activeDirectorSkillIds = [],
  onToggleDirectorSkill,
  onSelectSopForSession,
  onClearSopForSession,
  onCompressMemory,
  onSelectSession,
  onSendMessage,
  onSteerAgent,
  queuedMessages = [],
  onQueueMessage,
  onCancelQueuedMessage,
  onPauseAgent,
  onAbortAgent,
  onResolvePermission,
  onRespondInteraction,
  onAttachmentsChange,
  onSaveUiPrefs,
  onSaveSlots,
  onStateChange,
  onShowToast,
  onInputsChange,
  onStartRun,
  onResumeReview,
  onCancelRun,
  onRerunFailedNode,
  onCopyMarkdown,
  onExportMarkdown,
  onOpenSettings,
  onOpenDesignStudio,
  onOpenWorkflowTab,
  onInspireVideoAd,
  onOpenCanvasSide,
  onOpenSopInExpertCanvas,
  onOpenSopForm,
  onInspectWorkflowNode,
  onSyncImagesToInfinite,
  onSaveWorkflowAsSop,
  onApplyBlueprint,
  onApplyPatchedSop,
  onRefreshProject,
  registerFocusHandler,
}) {
  const [chatInput, setChatInput] = useState('');
  const [voiceCastOpen, setVoiceCastOpen] = useState(false);
  const [paramsOpen, setParamsOpen] = useState(false);
  const [paramsSavedTip, setParamsSavedTip] = useState(false);
  const [urlPromptMode, setUrlPromptMode] = useState(''); // '' | 'feishu' | 'web'
  const [urlInputVal, setUrlInputVal] = useState('');
  const [dragHover, setDragHover] = useState(false);
  const [floatMenu, setFloatMenu] = useState(null); // null | { kind: 'att'|'appr'|'mdl'|'mode', left, bottom }
  const [hoveredModel, setHoveredModel] = useState(null); // null | { id, top, flipLeft }
  const [atTrigger, setAtTrigger] = useState(null); // null | { start, end, query }
  const [atIndex, setAtIndex] = useState(0);
  const [slashTrigger, setSlashTrigger] = useState(null); // null | { start, end, query }
  const [slashIndex, setSlashIndex] = useState(0);
  const [compressing, setCompressing] = useState(false);
  const [previewArtifact, setPreviewArtifact] = useState(null);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [infiniteCards, setInfiniteCards] = useState([]);
  const [copiedKey, setCopiedKey] = useState('');

  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const [hasUnreadStream, setHasUnreadStream] = useState(false);

  const scrollerRef = useRef(null);
  const composerInputRef = useRef(null);
  const cboxRef = useRef(null);
  const mdlMenuRef = useRef(null);
  const atMenuRef = useRef(null);
  const slashMenuRef = useRef(null);
  const stickToBottomRef = useRef(true);
  const dragDepthRef = useRef(0);
  const scrollRafRef = useRef(0);
  const copyTimerRef = useRef(null);
  const lastFloatMenuRef = useRef(null);
  if (floatMenu) lastFloatMenuRef.current = floatMenu;

  const { language, t } = useI18n(uiPrefs?.language);
  const isEn = language === 'en-US';
  const translateThinkingToZh = uiPrefs?.agentPrefs?.translateThinkingToZh !== false;

  const currentChatMode = normalizeChatMode(chatMode || activeSession?.chatMode || uiPrefs?.agentPrefs?.chatMode || 'agent');
  const rawModeMeta = CHAT_MODE_META[currentChatMode] || CHAT_MODE_META.agent;
  const currentModeMeta = {
    ...rawModeMeta,
    label: t(`mode.${currentChatMode}.label`),
    title: t(`mode.${currentChatMode}.title`),
    desc: t(`mode.${currentChatMode}.desc`),
    placeholder: t(`mode.${currentChatMode}.placeholder`),
  };
  const permLabels = {
    auto: t('chat.permAuto'),
    allow_all: t('chat.permAllowAll'),
    ask: t('chat.permAsk'),
  };
  const localizedHeroPresets = [
    { icon: 'workflow', title: t('chat.preset1Title'), text: t('chat.preset1Text') },
    { icon: 'book-open', title: t('chat.preset2Title'), text: t('chat.preset2Text') },
    { icon: 'box', title: t('chat.preset3Title'), text: t('chat.preset3Text') },
  ];
  const [showMoreTemplates, setShowMoreTemplates] = useState(false);
  const templatePartition = useMemo(
    () => partitionTemplateItems((Array.isArray(workflowItems) ? workflowItems : []).filter((w) => w && w.ok && w.sop)),
    [workflowItems],
  );
  const messages = activeSession?.messages || [];
  const assisting = Boolean(agentState.assisting);
  const liveThinking = agentState.liveThinking || '';
  const liveText = agentState.liveText || '';
  const liveTools = agentState.liveTools || [];
  const liveTimeline = Array.isArray(agentState.liveTimeline) ? agentState.liveTimeline : [];
  const livePlan = agentState.livePlan || null;
  const thinkingDisplay = uiPrefs?.agentPrefs?.thinkingDisplay || 'collapsed';
  const pendingPerm = agentState.pendingPerm || null;
  const pendingInteraction = agentState.pendingInteraction || null;
  const liveGuidedCards = Array.isArray(agentState.liveGuidedCards) ? agentState.liveGuidedCards : [];
  const liveSopEntry = agentState.liveSopEntry || null;
  const attachments = agentState.attachments || [];
  const sopFocusedNode = selectedNodeId && Array.isArray(sop?.nodes)
    ? sop.nodes.find((node) => node && node.id === selectedNodeId)
    : null;
  const focusedNode = focusedInfiniteNode?.id
    ? focusedInfiniteNode
    : (sopFocusedNode ? { ...sopFocusedNode, canvas: 'sop', kindLabel: sopFocusedNode.kind || t('director.sopNodeFallback') } : null);
  const formatFocusedNodeContext = (fn) => {
    if (!fn) return '';
    if (fn.canvas === 'infinite') {
      return isEn
      ? t('director.focusInfiniteContext', { title: fn.title || fn.id, id: fn.id, board: fn.boardId || 'default-board', kind: fn.kindLabel || fn.kind || t('director.canvasCardFallback') })
      : `【已聚焦无限画布节点：${fn.title || fn.id}（ID=${fn.id}，画布=${fn.boardId || 'default-board'}，类型=${fn.kindLabel || fn.kind || '卡片'}）— 请仅针对该节点及其必要下游精准改拍/重跑，勿重建整张画布】`;
    }
    return isEn
      ? t('director.focusCanvasContext', { title: fn.title || fn.id, id: fn.id, kind: fn.kind || t('director.canvasCardFallback') })
      : `【已聚焦画布节点：${fn.title || fn.id}（ID=${fn.id}，类型=${fn.kind || '节点'}）】`;
  };
  const agentPhase = agentState.agentPhase || { phase: 'thinking', statusText: '' };
  const waitTelemetry = agentState.waitTelemetry || null;

  const slots = appState?.slots || {};
  const providersMap = useMemo(() => appState?.providers || {}, [appState?.providers]);
  const slotBindings = useMemo(() => appState?.slotBindings || {}, [appState?.slotBindings]);
  const permMode = uiPrefs?.agentPrefs?.permissionMode || 'auto';

  const [probedThinkingMap, setProbedThinkingMap] = useState({});
  const [permArgsExpanded, setPermArgsExpanded] = useState(false);
  const probingThinkingKeysRef = useRef(new Set());

  useEffect(() => {
    setPermArgsExpanded(false);
  }, [pendingPerm?.requestId]);

  const activeLlmBinding = useMemo(() => {
    const b = slotBindings.llm || {};
    return {
      providerId: b.providerId || appState?.provider?.id || '',
      modelId: b.modelId || slots.llm || '',
      thoughtLevel: b.thoughtLevel || '',
    };
  }, [slotBindings.llm, appState?.provider?.id, slots.llm]);

  const activeProviderObj = activeLlmBinding.providerId
    ? (providersMap[activeLlmBinding.providerId] || appState?.provider || null)
    : (appState?.provider || null);

  const getThoughtInfo = useCallback((providerId, modelId) => {
    if (!modelId) return null;
    const key = `${providerId || ''}::${modelId}`;
    return probedThinkingMap[key] || providersMap[providerId]?.thoughtCache?.[modelId] || null;
  }, [probedThinkingMap, providersMap]);

  const ensureProbeThinking = useCallback(async (providerId, modelId) => {
    if (!providerId || !modelId || !window.zaowuAPI?.probeModelThinking) return;
    const key = `${providerId}::${modelId}`;
    if (probedThinkingMap[key] || providersMap[providerId]?.thoughtCache?.[modelId]) return;
    if (probingThinkingKeysRef.current.has(key)) return;
    probingThinkingKeysRef.current.add(key);
    try {
      const res = await window.zaowuAPI.probeModelThinking({ providerId, modelId });
      if (res && typeof res === 'object') {
        setProbedThinkingMap((prev) => ({ ...prev, [key]: res }));
        if (res.state) onStateChange?.(res.state);
      }
    } catch {
      // 探测失败不阻塞选择流程
    } finally {
      probingThinkingKeysRef.current.delete(key);
    }
  }, [probedThinkingMap, providersMap, onStateChange]);

  useEffect(() => {
    if (activeLlmBinding.providerId && activeLlmBinding.modelId) {
      ensureProbeThinking(activeLlmBinding.providerId, activeLlmBinding.modelId);
    }
  }, [activeLlmBinding.providerId, activeLlmBinding.modelId, ensureProbeThinking]);

  useEffect(() => {
    const onDemoOpenSettings = (ev) => {
      const page = ev?.detail?.page || 'model';
      onOpenSettings?.(page);
    };
    window.addEventListener('zaowu:demo-open-settings', onDemoOpenSettings);
    return () => window.removeEventListener('zaowu:demo-open-settings', onDemoOpenSettings);
  }, [onOpenSettings]);

  const activeThoughtInfo = getThoughtInfo(activeLlmBinding.providerId, activeLlmBinding.modelId);
  const activeThoughtLabel = useMemo(() => {
    if (!activeThoughtInfo) return '';
    if (activeThoughtInfo.fixedReasoning) return t('director.deepReasoning');
    if (!activeThoughtInfo.supported || !Array.isArray(activeThoughtInfo.options) || activeThoughtInfo.options.length === 0) {
      return '';
    }
    const targetVal = activeLlmBinding.thoughtLevel || activeThoughtInfo.currentValue || '';
    const hit = activeThoughtInfo.options.find((o) => o.value === targetVal);
    return hit?.label || targetVal || activeThoughtInfo.options[0]?.label || '';
  }, [activeThoughtInfo, activeLlmBinding.thoughtLevel]);

  const availableLlmModels = useMemo(() => {
    const list = [];
    const seen = new Set();
    const providerEntries = Object.values(providersMap);
    if (providerEntries.length > 0) {
      for (const p of providerEntries) {
        if (!p?.id || !Array.isArray(p.cachedModels) || p.cachedModels.length === 0) continue;
        for (const m of p.cachedModels) {
          if (!m?.id || m.kind !== 'llm') continue;
          const k = `${p.id}::${m.id}`;
          if (seen.has(k)) continue;
          seen.add(k);
          list.push({
            key: k,
            providerId: p.id,
            providerName: p.name || p.id,
            id: m.id,
            name: m.label || m.id,
            isFree: Boolean(m.isFree) || /free/i.test(m.id),
          });
        }
      }
    } else {
      const fallbackPid = appState?.provider?.id || '';
      const fallbackPname = appState?.provider?.name || '';
      for (const m of (appState?.cachedModels || []).filter((x) => x && x.kind === 'llm')) {
        if (!m.id) continue;
        const k = `${fallbackPid}::${m.id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        list.push({
          key: k,
          providerId: fallbackPid,
          providerName: fallbackPname,
          id: m.id,
          name: m.id,
          isFree: Boolean(m.isFree) || /free/i.test(m.id),
        });
      }
    }
    if (activeLlmBinding.modelId) {
      const curKey = `${activeLlmBinding.providerId}::${activeLlmBinding.modelId}`;
      if (!seen.has(curKey)) {
        list.unshift({
          key: curKey,
          providerId: activeLlmBinding.providerId,
          providerName: activeProviderObj?.name || activeLlmBinding.providerId || '',
          id: activeLlmBinding.modelId,
          name: activeLlmBinding.modelId,
          currentOnly: true,
        });
      }
    }
    return list;
  }, [providersMap, appState?.provider, appState?.cachedModels, activeLlmBinding.providerId, activeLlmBinding.modelId, activeProviderObj?.name]);

  const selectLlmModelAndThought = useCallback(async (providerId, modelId, thoughtLevel = '') => {
    if (!modelId) return;
    try {
      if (window.zaowuAPI?.saveSlotBindings) {
        const res = await window.zaowuAPI.saveSlotBindings({
          ...slotBindings,
          llm: {
            providerId: providerId || activeLlmBinding.providerId || '',
            modelId,
            thoughtLevel,
          },
        });
        if (res?.state) onStateChange?.(res.state);
      } else {
        await onSaveSlots?.({ ...slots, llm: modelId });
      }
      if (providerId && modelId) {
        ensureProbeThinking(providerId, modelId);
      }
    } catch (err) {
      onShowToast?.(stripIpcErrorText(err?.message) || t('director.toastModelSwitchFail'), 'err');
    }
  }, [slotBindings, activeLlmBinding.providerId, onStateChange, onSaveSlots, slots, ensureProbeThinking, onShowToast]);

  const backupLlmModels = useMemo(
    () => availableLlmModels.filter((m) => {
      if (!m?.id) return false;
      const sameModel = m.id === activeLlmBinding.modelId;
      const sameProvider = !activeLlmBinding.providerId || !m.providerId || m.providerId === activeLlmBinding.providerId;
      return !(sameModel && sameProvider);
    }),
    [availableLlmModels, activeLlmBinding.modelId, activeLlmBinding.providerId],
  );

  const submitMessageRef = useRef(null);
  const handleSwitchToBackupModel = useCallback(async (modelItem, retryPrompt = '') => (
    switchBackupAndRetryTurn({
      modelItem,
      failedPrompt: retryPrompt,
      selectLlmModelAndThought,
      getThoughtInfo,
      submitMessage: (p, fb) => submitMessageRef.current?.(p, fb),
      onOpenSettings,
      onShowToast,
    })
  ), [getThoughtInfo, selectLlmModelAndThought, onShowToast, onOpenSettings]);

  const handleCardRespond = useCallback(async (card, payload) => {
    if (!card?.interactionId) return;
    if (onRespondInteraction) {
      await onRespondInteraction(card.interactionId, payload, { kind: card.kind, source: 'card' });
      return;
    }
    if (window.zaowuAPI?.respondAgentInteraction) {
      await window.zaowuAPI.respondAgentInteraction({
        chatId: activeSession?.id || 'chat_default',
        sessionId: agentState.turnSid || card.sessionId || '',
        interactionId: card.interactionId,
        payload,
      }).catch(() => {});
    }
  }, [onRespondInteraction, activeSession?.id, agentState.turnSid]);

  const handleOpenSopInExpert = useCallback((entry) => {
    if (!entry) return;
    if (onOpenSopInExpertCanvas) {
      onOpenSopInExpertCanvas(entry);
      return;
    }
    if (entry.sop) {
      if (entry.fromBlueprint) onApplyBlueprint?.(entry.sop);
      else onApplyPatchedSop?.(entry.sop);
    }
    onOpenCanvasSide?.('L');
  }, [onOpenSopInExpertCanvas, onApplyBlueprint, onApplyPatchedSop, onOpenCanvasSide]);

  const handleOpenSopFormView = useCallback((entry) => {
    if (!entry) return;
    if (onOpenSopForm) {
      onOpenSopForm(entry);
      return;
    }
    if (entry.sop) {
      if (entry.fromBlueprint) onApplyBlueprint?.(entry.sop);
      else onApplyPatchedSop?.(entry.sop);
    }
    window.zaowuAPI?.dispatchCommand?.('view.switch', { viewMode: 'form' }).catch(() => {});
  }, [onOpenSopForm, onApplyBlueprint, onApplyPatchedSop]);

  const activeLiveCards = useMemo(() => {
    const list = Array.isArray(liveGuidedCards) ? liveGuidedCards.slice() : [];
    if (pendingInteraction?.interactionId && !list.some((c) => c && c.interactionId === pendingInteraction.interactionId)) {
      list.push(pendingInteraction);
    }
    return list;
  }, [liveGuidedCards, pendingInteraction]);

  const safeDirectorSkills = useMemo(
    () => (Array.isArray(directorSkills) ? directorSkills.filter((s) => s && s.id) : []),
    [directorSkills],
  );
  const safeActiveSkillIds = useMemo(
    () => (Array.isArray(activeDirectorSkillIds) ? activeDirectorSkillIds : []),
    [activeDirectorSkillIds],
  );
  const mountedDirectorSkills = useMemo(
    () => safeActiveSkillIds
      .map((id) => safeDirectorSkills.find((s) => s.id === id))
      .filter(Boolean),
    [safeActiveSkillIds, safeDirectorSkills],
  );
  const validWorkflows = useMemo(
    () => (Array.isArray(workflowItems) ? workflowItems.filter((w) => w && w.ok) : []),
    [workflowItems],
  );
  const activeExtensions = useMemo(
    () => (Array.isArray(extensionsList)
      ? extensionsList.filter((ext) => ext && !ext.builtinRole && ext.enabled !== false)
      : []),
    [extensionsList],
  );
  const projectArtifacts = useMemo(
    () => (Array.isArray(activeProject?.artifacts)
      ? activeProject.artifacts.filter((a) => a && a.filePath)
      : []),
    [activeProject?.artifacts],
  );

  const isEmpty = messages.length === 0
    && !assisting
    && !pendingInteraction
    && liveGuidedCards.length === 0
    && !runState?.reviewPending
    && runState?.status !== 'error'
    && runState?.status !== 'running'
    && runState?.status !== 'completed';
  const isRunning = assisting || runState?.status === 'running' || runState?.status === 'waiting_review';

  const initialMsgCountRef = useRef(messages.length);
  const prevMsgCountRef = useRef(messages.length);

  const scrollToBottom = useCallback((smooth = true) => {
    stickToBottomRef.current = true;
    setShowJumpBottom(false);
    setHasUnreadStream(false);
    const el = scrollerRef.current;
    if (!el) return;
    const reduced = prefersReducedMotion();
    el.scrollTo({
      top: el.scrollHeight,
      behavior: (!smooth || reduced) ? 'auto' : 'smooth',
    });
  }, []);

  // 切换会话时重置跟随置底与悬浮回底按钮，并记录初始消息基线防止历史消息整屏闪烁
  useEffect(() => {
    initialMsgCountRef.current = messages.length;
    prevMsgCountRef.current = messages.length;
    stickToBottomRef.current = true;
    setShowJumpBottom(false);
    setHasUnreadStream(false);
    setAtTrigger(null);
    setSlashTrigger(null);
    setFloatMenu(null);
    const id = requestAnimationFrame(() => {
      const el = scrollerRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(id);
  }, [activeSession?.id]);

  // 注册顶栏灵动岛直达滚动聚焦事件
  useEffect(() => {
    if (!registerFocusHandler) return undefined;
    return registerFocusHandler(() => scrollToBottom(true));
  }, [registerFocusHandler, scrollToBottom]);

  // C-13 rAF 合并自动滚动：避免每个流式 token 触发同步强制重排；离底时不抢滚动条并点亮状态点
  useEffect(() => {
    const msgGrew = messages.length > prevMsgCountRef.current;
    prevMsgCountRef.current = messages.length;
    const el = scrollerRef.current;
    if (!el) return undefined;
    if (!stickToBottomRef.current) {
      if (assisting || liveText || liveThinking || msgGrew) {
        setHasUnreadStream(true);
      }
      return undefined;
    }
    if (scrollRafRef.current) return undefined;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      const node = scrollerRef.current;
      if (node && stickToBottomRef.current) {
        node.scrollTop = node.scrollHeight;
      }
    });
    return undefined;
  }, [
    messages.length,
    assisting,
    liveThinking,
    liveText,
    liveTools.length,
    liveTimeline,
    pendingPerm,
    pendingInteraction,
    liveGuidedCards.length,
    liveSopEntry,
    runState?.reviewPending,
    runState?.status,
    runState?.error,
    runState?.failedNodeId,
  ]);

  useEffect(() => () => {
    if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current);
  }, []);

  // 运行参数弹窗支持 Escape 关闭
  useEffect(() => {
    if (!paramsOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setParamsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [paramsOpen]);

  // 全窗口拖入文件遮罩监听 (C-04)
  useEffect(() => {
    const onDragEnter = (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      dragDepthRef.current += 1;
      setDragHover(true);
    };
    const onDragLeave = () => {
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setDragHover(false);
    };
    const onDragOver = (e) => e.preventDefault();
    const onDrop = (e) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setDragHover(false);
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length === 0) return;
      const next = [...attachments];
      for (const f of files) {
        const p = window.zaowuAPI?.getPathForFile?.(f) || '';
        if (!p || next.some((x) => x.path === p)) continue;
        const isImg = /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name);
        const isVid = /\.(mp4|mov|webm|mkv|avi)$/i.test(f.name);
        const kind = (!f.type && !f.name.includes('.')) ? 'folder' : (isImg ? 'image' : (isVid ? 'video' : 'file'));
        next.push({
          id: `drop_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
          kind,
          name: f.name,
          path: p,
        });
      }
      onAttachmentsChange?.(next);
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, [attachments, onAttachmentsChange]);

  // 全局点击空白关闭底部小弹出菜单
  useEffect(() => {
    if (!floatMenu) return undefined;
    if (floatMenu.kind !== 'mdl') setHoveredModel(null);
    const close = () => setFloatMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [floatMenu]);

  // 全局点击输入盒外部时关闭 @ 引用与 / 斜杠指令菜单
  useEffect(() => {
    if (!atTrigger && !slashTrigger) return undefined;
    const onDocDown = (e) => {
      if (cboxRef.current && !cboxRef.current.contains(e.target)) {
        setAtTrigger(null);
        setSlashTrigger(null);
      }
    };
    window.addEventListener('mousedown', onDocDown);
    return () => window.removeEventListener('mousedown', onDocDown);
  }, [atTrigger, slashTrigger]);

  // 切换会话时收起 @ / 斜杠菜单和浮动小菜单

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  const handleCopyText = useCallback(async (rawText, key) => {
    const clean = String(rawText || '').trim();
    if (!clean) return;
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(clean);
        ok = true;
      }
    } catch {}
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = clean;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {}
    }
    if (ok) {
      setCopiedKey(key);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedKey(''), 1800);
    }
  }, []);

  // 触发 @ 菜单时加载当前无限画布卡片摘要
  useEffect(() => {
    if (!atTrigger) return undefined;
    let cancelled = false;
    const loadCards = async () => {
      if (!window.zaowuAPI?.loadInfiniteBoard) return;
      try {
        let targetBoardId = 'default-board';
        if (window.zaowuAPI?.listInfiniteBoards) {
          const boards = await window.zaowuAPI.listInfiniteBoards().catch(() => []);
          if (Array.isArray(boards) && boards.length > 0 && boards[0]?.id) {
            targetBoardId = boards[0].id;
          }
        }
        const board = await window.zaowuAPI.loadInfiniteBoard({ boardId: targetBoardId });
        if (cancelled || !board || !Array.isArray(board.nodes)) return;
        const cards = board.nodes.map((n) => {
          const title = n.data?.title || n.id || t('director.canvasCardFallback');
          const summary = n.data?.textResult || n.data?.content || n.data?.prompt || n.data?.cameraMove || n.data?.shotType || n.type || '';
          return {
            id: n.id,
            boardId: board.id || targetBoardId,
            boardTitle: board.title || t('director.infiniteCanvas'),
            type: n.type || 'card',
            title,
            summary: String(summary || '').replace(/\s+/g, ' ').slice(0, 64),
            filePath: n.data?.imagePath || n.data?.videoPath || n.data?.audioPath || n.data?.snapshotPath || '',
          };
        });
        setInfiniteCards(cards);
      } catch {}
    };
    loadCards();
    return () => { cancelled = true; };
  }, [Boolean(atTrigger)]);

  const handleScrollerScroll = () => {
    const el = scrollerRef.current;
    if (!el) return;
    const distToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distToBottom < 48;
    const farFromBottom = distToBottom > 96;
    setShowJumpBottom(farFromBottom);
    if (!farFromBottom) setHasUnreadStream(false);
  };

  // 自动随内容上下自适应撑高底部输入框（支持多行长文不局促）
  useEffect(() => {
    const el = composerInputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxH = composerExpanded ? 360 : 220;
    const nextH = Math.min(maxH, Math.max(48, el.scrollHeight));
    el.style.height = `${nextH}px`;
    el.style.overflowY = el.scrollHeight > maxH ? 'auto' : 'hidden';
  }, [chatInput, composerExpanded]);

  const handleExecuteSlashCommand = async (cmdId, argsText = '', clearComposer = true) => {
    setSlashTrigger(null);
    setAtTrigger(null);
    setFloatMenu(null);
    if (clearComposer) setChatInput('');

    if (cmdId === 'agent' || cmdId === 'plan' || cmdId === 'ask') {
      if (currentChatMode !== cmdId) {
        onChangeChatMode?.(cmdId);
      }
      const meta = CHAT_MODE_META[cmdId] || CHAT_MODE_META.agent;
      if (argsText) {
        stickToBottomRef.current = true;
        onSendMessage?.(argsText, false, cmdId);
      } else {
        onShowToast?.(t('director.toastModeSwitched', { mode: meta.title }), 'ok');
        requestAnimationFrame(() => composerInputRef.current?.focus());
      }
      return true;
    }

    if (cmdId === 'compact') {
      if (!activeSession?.id || messages.length < 4) {
        onShowToast?.(t('director.toastNoCompress'), 'info');
      } else if (onCompressMemory && !compressing) {
        setCompressing(true);
        try {
          await onCompressMemory(activeSession.id);
        } finally {
          setCompressing(false);
        }
      }
      return true;
    }

    if (cmdId === 'new') {
      await onNewSession?.();
      onShowToast?.(t('director.toastNewChat'), 'ok');
      requestAnimationFrame(() => composerInputRef.current?.focus());
      return true;
    }

    if (cmdId === 'canvas') {
      onOpenCanvasSide?.('R');
      return true;
    }

    if (cmdId === 'expert') {
      onOpenCanvasSide?.('L');
      return true;
    }

    return false;
  };

  const submitMessage = (rawText, forceFallback = false) => {
    const text = String(rawText || '').trim();
    if (!text && attachments.length === 0) {
      onShowToast?.(t('director.toastNeedPrompt'), 'info');
      composerInputRef.current?.focus();
      return;
    }
    if (assisting) {
      if (!text) {
        onShowToast?.(
          pendingInteraction?.kind === 'present_production_plan'
            ? t('director.toastNeedPlanFeedback')
            : pendingInteraction
              ? t('director.toastNeedAskReply')
              : t('director.toastNeedSteer'),
          'info',
        );
        composerInputRef.current?.focus();
        return;
      }
      if (text === chatInput.trim()) setChatInput('');
      setSlashTrigger(null);
      setAtTrigger(null);
      stickToBottomRef.current = true;
      onSteerAgent?.(focusedNode && text ? `${formatFocusedNodeContext(focusedNode)}\n${text}` : text);
      return;
    }
    if (text.startsWith('/') && attachments.length === 0) {
      const parsedSlash = parseSlashCommand(text);
      if (parsedSlash?.id) {
        handleExecuteSlashCommand(parsedSlash.id, parsedSlash.argsText, text === chatInput.trim());
        return;
      }
    }
    if (text === chatInput.trim()) setChatInput('');
    setSlashTrigger(null);
    setAtTrigger(null);
    stickToBottomRef.current = true;
    const focusedPrefix = focusedNode && text
      ? `${formatFocusedNodeContext(focusedNode)}\n`
      : '';
    onSendMessage?.(`${focusedPrefix}${text || t('director.replyFallback')}`, forceFallback);
  };
  submitMessageRef.current = submitMessage;

  const handleQueueCurrent = () => {
    const text = chatInput.trim();
    if (!text) return;
    setChatInput('');
    onQueueMessage?.(text);
  };

  const handleMountFiles = async (mode = 'files') => {
    setFloatMenu(null);
    const picked = await window.zaowuAPI?.pickAnyFiles?.({ mode });
    if (!picked || picked.canceled || !Array.isArray(picked.paths) || picked.paths.length === 0) return;
    const next = [...attachments];
    for (const p of picked.paths) {
      if (next.some((x) => x.path === p)) continue;
      const name = p.split(/[\\/]/).pop() || p;
      const isImg = /\.(png|jpe?g|webp|gif|bmp)$/i.test(p);
      const isVid = /\.(mp4|mov|webm|mkv|avi)$/i.test(p);
      next.push({
        id: `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        kind: mode === 'folder' ? 'folder' : (isImg ? 'image' : (isVid ? 'video' : 'file')),
        name,
        path: p,
      });
    }
    onAttachmentsChange?.(next);
  };

  const handleConfirmUrlMount = () => {
    const clean = urlInputVal.trim();
    if (!clean) return;
    const next = [
      ...attachments,
      {
        id: `url_${Date.now().toString(36)}`,
        kind: urlPromptMode === 'feishu' ? 'file' : 'url',
        name: urlPromptMode === 'feishu' ? t('director.feishuDocName', { name: clean.slice(0, 32) }) : clean,
        path: clean,
      },
    ];
    onAttachmentsChange?.(next);
    setChatInput((prev) => (prev ? `${prev}\n${clean}` : clean));
    setUrlInputVal('');
    setUrlPromptMode('');
  };

  // SH34: 一次性读取剪贴板中的全部图片并合并，为每张图分配带下标的唯一 ID，避免多图粘贴互相覆盖
  const handlePaste = (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imageFiles = items
      .filter((item) => item?.type && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter(Boolean);
    if (imageFiles.length === 0) return;
    e.preventDefault();
    const baseTs = Date.now().toString(36);
    const timeTag = new Date().toLocaleTimeString('zh-CN', { hour12: false }).replace(/:/g, '');
    const readAsDataUrl = (file) => new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    });
    Promise.all(imageFiles.map((file, idx) => readAsDataUrl(file).then((dataUrl) => {
      if (!dataUrl) return null;
      return {
        id: `clip_${baseTs}_${idx}`,
        kind: 'image',
        name: imageFiles.length > 1 ? t('director.pastedShot', { tag: timeTag, n: idx + 1 }) : t('director.pastedShotSingle', { tag: timeTag }),
        imageDataUrl: dataUrl,
      };
    }))).then((results) => {
      const added = results.filter(Boolean);
      if (added.length === 0) return;
      onAttachmentsChange?.([...attachments, ...added]);
    });
  };

  const openChipMenu = (kind, e) => {
    e.stopPropagation();
    setAtTrigger(null);
    setSlashTrigger(null);
    const rect = e.currentTarget.getBoundingClientRect();
    const menuW = kind === 'att' ? 316 : (kind === 'mode' ? 290 : 268);
    setFloatMenu((prev) => (prev?.kind === kind ? null : {
      kind,
      left: Math.min(Math.max(10, rect.left), Math.max(10, window.innerWidth - menuW - 12)),
      bottom: window.innerHeight - rect.top + 8,
    }));
  };

  const handleModelRowEnter = (item, e) => {
    if (item?.providerId && item?.id) {
      ensureProbeThinking(item.providerId, item.id);
    }
    const menuEl = mdlMenuRef.current;
    const rowEl = e.currentTarget;
    if (!menuEl || !rowEl) {
      setHoveredModel({
        key: item.key,
        id: item.id,
        providerId: item.providerId,
        providerName: item.providerName,
        top: 32,
        flipLeft: false,
      });
      return;
    }
    const menuRect = menuEl.getBoundingClientRect();
    const rowRect = rowEl.getBoundingClientRect();
    const subHeight = 160;
    const rawTop = rowRect.top - menuRect.top - 6;
    const maxTop = Math.max(8, menuRect.height - subHeight);
    const clampedTop = Math.max(8, Math.min(rawTop, maxTop));
    const flipLeft = menuRect.right + 190 > window.innerWidth;
    setHoveredModel({
      key: item.key,
      id: item.id,
      providerId: item.providerId,
      providerName: item.providerName,
      top: clampedTop,
      flipLeft,
    });
  };

  const syncComposerTriggersFromEl = (el, nextVal) => {
    const val = typeof nextVal === 'string' ? nextVal : (el?.value ?? chatInput);
    const cursorPos = typeof el?.selectionStart === 'number' ? el.selectionStart : val.length;
    const atHit = detectAtTrigger(val, cursorPos);
    if (atHit) {
      setFloatMenu(null);
      setSlashTrigger(null);
      setAtTrigger((prev) => {
        if (!prev || prev.query !== atHit.query) setAtIndex(0);
        return atHit;
      });
      return;
    }
    setAtTrigger(null);

    if (!assisting) {
      const slashHit = detectSlashTrigger(val, cursorPos);
      if (slashHit) {
        setFloatMenu(null);
        setSlashTrigger((prev) => {
          if (!prev || prev.query !== slashHit.query) setSlashIndex(0);
          return slashHit;
        });
        return;
      }
    }
    setSlashTrigger(null);
  };

  const slashItems = useMemo(
    () => (slashTrigger ? filterSlashCommands(slashTrigger.query || '') : []),
    [slashTrigger],
  );

  useEffect(() => {
    if (!slashTrigger) return;
    setSlashIndex((prev) => {
      if (slashItems.length === 0) return 0;
      return Math.max(0, Math.min(prev, slashItems.length - 1));
    });
  }, [slashTrigger, slashItems.length]);

  useEffect(() => {
    if (!slashTrigger || !slashMenuRef.current) return;
    const activeEl = slashMenuRef.current.querySelector('.zw-at-item.is-active');
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [slashIndex, slashTrigger]);

  const handleSelectSlashItem = (item) => {
    if (!item?.id) return;
    handleExecuteSlashCommand(item.id, '', true);
  };

  const atGroups = useMemo(() => {
    if (!atTrigger) return [];
    const q = atTrigger.query || '';
    const groups = [];

    const skillItems = safeDirectorSkills
      .filter((sk) => matchesAtQuery(q, sk.name, sk.roleTag, sk.description, sk.id, '导演', 'skill'))
      .map((sk) => {
        const checked = safeActiveSkillIds.includes(sk.id);
        return {
          id: `skill_${sk.id}`,
          kind: 'director_skill',
          icon: sk.icon || 'clapperboard',
          title: sk.name,
          desc: sk.description || sk.roleTag || t('director.skillDefault'),
          badge: checked ? t('director.badgeMounted') : (sk.roleTag || ''),
          checked,
          skill: sk,
        };
      });
    if (skillItems.length > 0) groups.push({ title: t('director.skillGroup'), items: skillItems });

    const refItems = [
      {
        id: 'ref_files',
        kind: 'pick_files',
        icon: 'file-text',
        title: t('director.attachLocalFile'),
        desc: t('director.attachLocalFileDesc'),
        keywords: '本地 文件 图片 视频 文档 file image video',
      },
      {
        id: 'ref_folder',
        kind: 'pick_folder',
        icon: 'folder',
        title: t('director.attachFolder'),
        desc: t('director.attachFolderDesc'),
        keywords: '文件夹 目录 项目 folder',
      },
      {
        id: 'ref_web',
        kind: 'mount_web',
        icon: 'link',
        title: t('director.attachUrl'),
        desc: t('director.attachUrlDesc'),
        keywords: '网页 链接 url link web',
      },
      {
        id: 'ref_feishu',
        kind: 'mount_feishu',
        icon: 'book-open',
        title: t('director.attachFeishu'),
        desc: t('director.attachFeishuDesc'),
        keywords: '飞书 文档 知识库 feishu doc',
      },
    ].filter((it) => matchesAtQuery(q, it.title, it.desc, it.keywords));

    const artItems = projectArtifacts
      .filter((art) => matchesAtQuery(q, art.title, art.type, art.filePath, '产物', '项目'))
      .map((art, idx) => ({
        id: `art_${art.id || idx}_${art.filePath}`,
        kind: 'project_artifact',
        icon: inferArtifactIcon(art),
        title: art.title || String(art.filePath).split(/[\\/]/).pop() || t('director.projectArtifact'),
        desc: art.type ? t('director.projectArtifactType', { type: art.type }) : String(art.filePath),
        badge: t('director.badgeArtifact'),
        artifact: art,
      }));

    const combinedRefs = [...refItems, ...artItems];
    if (combinedRefs.length > 0) groups.push({ title: t('director.groupRefs'), items: combinedRefs });

    const infItems = infiniteCards
      .filter((c) => matchesAtQuery(q, c.title, c.summary, c.type, c.boardTitle, '无限画布', '卡片', 'canvas'))
      .map((c) => ({
        id: `inf_${c.boardId}_${c.id}`,
        kind: 'infinite_card',
        icon: c.type === 'stage3d' ? 'box' : (c.type === 'video' ? 'video' : (c.type === 'image' || c.type === 'character' ? 'image' : 'zw-infinite')),
        title: c.title,
        desc: c.summary ? `${c.boardTitle} · ${c.summary}` : `${c.boardTitle} · ${c.type}`,
        badge: t('director.badgeCanvasCard'),
        card: c,
      }));
    if (infItems.length > 0) groups.push({ title: t('director.groupInfinite'), items: infItems });

    const sopItems = validWorkflows
      .filter((w) => matchesAtQuery(q, w.sop?.meta?.name, w.sop?.meta?.description, w.fileName, 'sop', '工作流', '模板'))
      .map((w) => ({
        id: `sop_${w.filePath || w.fileName}`,
        kind: 'sop',
        icon: 'workflow',
        title: w.sop?.meta?.name || w.fileName || t('director.unnamedTemplate'),
        desc: w.sop?.meta?.description || t('director.nodeCount', { n: (w.sop?.nodes || []).length }),
        badge: 'SOP',
        workflowItem: w,
      }));

    const extItems = activeExtensions
      .filter((ext) => matchesAtQuery(q, ext.name, ext.description, ext.id, ext.type, '扩展', '插件', 'plugin'))
      .map((ext) => ({
        id: `ext_${ext.id}`,
        kind: 'extension',
        icon: ext.icon || 'puzzle',
        title: ext.name || ext.id,
        desc: ext.description || ext.type || t('director.extensionDefault'),
        badge: t('director.badgeExtension'),
        extension: ext,
      }));

    const combinedSopExt = [...sopItems, ...extItems];
    if (combinedSopExt.length > 0) groups.push({ title: t('director.groupSopExt'), items: combinedSopExt });

    return groups;
  }, [atTrigger, safeDirectorSkills, safeActiveSkillIds, projectArtifacts, infiniteCards, validWorkflows, activeExtensions]);

  const atFlatItems = useMemo(() => {
    const flat = [];
    for (const g of atGroups) {
      for (const it of g.items) flat.push(it);
    }
    return flat;
  }, [atGroups]);

  useEffect(() => {
    if (!atTrigger) return;
    setAtIndex((prev) => {
      if (atFlatItems.length === 0) return 0;
      return Math.max(0, Math.min(prev, atFlatItems.length - 1));
    });
  }, [atTrigger, atFlatItems.length]);

  useEffect(() => {
    if (!atTrigger || !atMenuRef.current) return;
    const activeEl = atMenuRef.current.querySelector('.zw-at-item.is-active');
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [atIndex, atTrigger]);

  const handleSelectAtItem = async (item) => {
    if (!item) return;
    const trigger = atTrigger;
    let nextText = chatInput;
    let nextCursor = chatInput.length;
    if (trigger) {
      nextText = chatInput.slice(0, trigger.start) + chatInput.slice(trigger.end);
      nextCursor = trigger.start;
    }

    let shouldRefocusTextarea = true;
    const insertReadableRef = (label) => {
      const refChunk = `@${String(label || '').trim()} `;
      nextText = nextText.slice(0, nextCursor) + refChunk + nextText.slice(nextCursor);
      nextCursor += refChunk.length;
    };

    if (item.kind === 'extension') {
      insertReadableRef(item.title);
      onShowToast?.(t('director.toastReferencedExtension', { name: item.title }), 'info');
    } else if (item.kind === 'director_skill') {
      insertReadableRef(item.title);
      if (!item.checked) {
        onToggleDirectorSkill?.(item.skill.id);
        onShowToast?.(t('director.toastMountedSkill', { name: item.skill.name }), 'ok');
      } else {
        onShowToast?.(t('director.toastReferencedSkill', { name: item.skill.name }), 'info');
      }
    } else if (item.kind === 'sop') {
      insertReadableRef(item.title);
      onSelectSopForSession?.(item.workflowItem);
      onShowToast?.(t('director.toastSelectedSop', { name: item.title }), 'ok');
    } else if (item.kind === 'project_artifact') {
      insertReadableRef(item.title);
      const art = item.artifact;
      const filePath = art?.filePath || '';
      if (filePath && !attachments.some((x) => x.path === filePath)) {
        const nextAtts = [
          ...attachments,
          {
            id: `art_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
            kind: inferPathKind(filePath),
            name: item.title,
            path: filePath,
          },
        ];
        onAttachmentsChange?.(nextAtts);
        onShowToast?.(t('director.toastReferencedArtifact', { name: item.title }), 'ok');
      }
    } else if (item.kind === 'infinite_card') {
      insertReadableRef(item.title);
      const card = item.card;
      const cardPath = card?.filePath || '';
      if (cardPath && !attachments.some((x) => x.path === cardPath)) {
        const nextAtts = [
          ...attachments,
          {
            id: `infcard_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
            kind: inferPathKind(cardPath),
            name: t('director.canvasCardPrefix', { name: item.title }),
            path: cardPath,
          },
        ];
        onAttachmentsChange?.(nextAtts);
      }
      onShowToast?.(t('director.toastReferencedCanvas', { name: item.title }), 'ok');
    }

    setAtTrigger(null);
    setChatInput(nextText);

    if (item.kind === 'pick_files') {
      handleMountFiles('files');
    } else if (item.kind === 'pick_folder') {
      handleMountFiles('folder');
    } else if (item.kind === 'mount_web') {
      shouldRefocusTextarea = false;
      setUrlPromptMode('web');
    } else if (item.kind === 'mount_feishu') {
      shouldRefocusTextarea = false;
      setUrlPromptMode('feishu');
    }

    if (shouldRefocusTextarea) {
      requestAnimationFrame(() => {
        const el = composerInputRef.current;
        if (!el) return;
        el.focus();
        try {
          el.setSelectionRange(nextCursor, nextCursor);
        } catch {}
      });
    }
  };

  const renderTimelineItems = (
    items,
    { artifactsByName = {}, isStreaming = false, planSteps = null, interactiveCardId = '', isAborted = false } = {},
  ) => {
    const safeItems = Array.isArray(items) ? items.filter(Boolean) : [];
    const hasEmbeddedPlan = safeItems.some((it) => it.kind === 'plan_board' && ((it.planSteps || it.plan)?.steps?.length > 0));
    const fallbackPlanIdx = !hasEmbeddedPlan && planSteps?.steps?.length > 0
      ? Math.max(0, safeItems.findIndex((it) => it.kind !== 'thinking'))
      : -1;
    const planBoardNode = !hasEmbeddedPlan && planSteps?.steps?.length > 0 ? (
      <DirectorPlanBoard
        key="tl_plan_fallback"
        plan={planSteps}
        activeStreaming={isStreaming}
        isAborted={isAborted}
        t={t}
      />
    ) : null;

    return (
      <div className="zw-tl">
        {safeItems.map((it, idx) => (
          <React.Fragment key={it.id || `tl_${idx}`}>
            {planBoardNode && idx === fallbackPlanIdx && planBoardNode}
            {(() => {
              if (it.kind === 'thinking') {
                return (
                  <ThinkingFold
                    text={it.text || ''}
                    activeStreaming={Boolean(isStreaming && idx === safeItems.length - 1 && !pendingInteraction && !pendingPerm)}
                    defaultExpanded={thinkingDisplay === 'expanded'}
                    language={language}
                    translateThinkingToZh={translateThinkingToZh}
                    t={t}
                  />
                );
              }
              if (it.kind === 'plan_board' && (it.planSteps || it.plan)) {
                return (
                  <DirectorPlanBoard
                    plan={it.planSteps || it.plan}
                    activeStreaming={isStreaming}
                    isAborted={isAborted}
                    t={t}
                  />
                );
              }
              if (it.kind === 'tool_group') {
                return (
                  <MemoToolGroupCard
                    steps={it.steps || []}
                    activeStreaming={isStreaming}
                    t={t}
                  />
                );
              }
              if (it.kind === 'user_steer') {
                const steerText = sanitizeUiText(it.text || '');
                if (!steerText.trim()) return null;
                return (
                  <div className="zw-tl-steer" data-testid="timeline-user-steer">
                    <div className="zw-tl-steer-bubble">
                      <span className="zw-tl-steer-tag">{language === 'en-US' ? 'Live Steer' : '中途引导'}</span>
                      <div className="zw-tl-steer-text">{steerText}</div>
                    </div>
                  </div>
                );
              }
              if (it.kind === 'text') {
                const cleanText = stripIpcErrorText(sanitizeUiText(it.text || ''));
                if (!cleanText.trim()) return null;
                return (
                  <div className="zw-reply">
                    <MarkdownMessageView
                      text={cleanText}
                      artifactsByName={artifactsByName}
                      onOpenArtifact={(art) => setPreviewArtifact(art)}
                    />
                  </div>
                );
              }
              if (it.kind === 'guided_card' && it.card) {
                const card = it.card;
                const canInteract = Boolean(
                  isStreaming
                  && (card.status || 'pending') === 'pending'
                  && (!interactiveCardId || card.interactionId === interactiveCardId),
                );
                if (card.kind === 'present_production_plan') {
                  return (
                    <DirectorProductionPlanCard
                      card={card}
                      disabled={!canInteract}
                      onApprove={canInteract ? () => handleCardRespond(card, { approved: true }) : undefined}
                      onRequestChanges={canInteract ? (feedback) => handleCardRespond(card, { approved: false, feedback }) : undefined}
                    />
                  );
                }
                return (
                  <DirectorAskChoicesCard
                    card={card}
                    disabled={!canInteract}
                    onSubmit={canInteract ? (payload) => handleCardRespond(card, payload) : undefined}
                  />
                );
              }
              if (it.kind === 'sop_entry' && it.sopEntry) {
                const entry = it.sopEntry;
                return (
                  <DirectorSopEntryCard
                    sopEntry={entry}
                    onOpenExpertCanvas={handleOpenSopInExpert}
                    onOpenSopForm={handleOpenSopFormView}
                    onPreviewBlueprint={entry.sop ? (targetEntry) => setPreviewArtifact({
                      kind: 'blueprint',
                      label: targetEntry.sopName || targetEntry.sop?.meta?.name || t('director.workflowBlueprint'),
                      sop: targetEntry.sop,
                    }) : undefined}
                  />
                );
              }
              return null;
            })()}
          </React.Fragment>
        ))}
        {planBoardNode && fallbackPlanIdx >= safeItems.length && planBoardNode}
      </div>
    );
  };

  // 查找用于空状态「继续上次」的最近会话（不含当前无消息空会话）
  const resumeSession = (sessionsList || []).find((s) => s.id !== activeSession?.id && (s.messageCount || 0) > 0)
    || (sessionsList || []).find((s) => (s.messageCount || 0) > 0)
    || null;

  const sopInputList = Array.isArray(sop?.inputs) ? sop.inputs : [];
  const callEstimate = sop ? estimateWorkflowCalls(sop, inputs) : null;

  const jumpPresence = usePresence(!isEmpty && showJumpBottom, 160);
  const floatMenuPresence = usePresence(Boolean(floatMenu), 160);
  const paramsPresence = usePresence(paramsOpen, 170);
  const dragPresence = usePresence(dragHover, 160);
  const activeFloatMenu = floatMenu || lastFloatMenuRef.current;

  return (
    <section className="zw-chat" aria-label={t('chat.ariaLabel')}>
      {/* 对话消息流 */}
      <div className="zw-scroller" ref={scrollerRef} onScroll={handleScrollerScroll}>
        {!isEmpty && (
          <div className="zw-thread">
            {/* 对话较长时提示压缩旧记忆（对话本身始终整份加载） */}
            {activeSession?.memoryCompressionRecommended && (
              <div className="zw-history-bar">
                <span>{t('director.chatCount', { n: messages.length })}</span>
                {activeSession?.memoryCompressionRecommended && onCompressMemory && (
                  <button
                    type="button"
                    className="zw-btn sm pri"
                    disabled={compressing}
                    onClick={async () => {
                      setCompressing(true);
                      try { await onCompressMemory(activeSession.id); } finally { setCompressing(false); }
                    }}
                  >
                    <ZwIcon name="sparkles" size={13} />
                    <span>{compressing ? t('director.compressing') : t('director.compressMemory')}</span>
                  </button>
                )}
              </div>
            )}

            {messages.map((m, idx) => {
              const isNewMessage = idx >= initialMsgCountRef.current;
              if (m.role === 'user') {
                const userCopyId = `u_${idx}`;
                const cleanUserText = sanitizeUiText(m.text);
                return (
                  <div key={idx} className={`zw-m-user${isNewMessage ? ' zw-msg-enter' : ''}`}>
                    <div className="zw-m-user-box">
                      <div className="zw-m-user-txt">{cleanUserText}</div>
                      {Array.isArray(m.attachments) && m.attachments.length > 0 && (
                        <div className="zw-catts">
                          {m.attachments.map((att, ai) => (
                            <span key={ai} className="zw-att">
                              <AttachmentKindIcon kind={att.kind} size={12} />
                              <button
                    type="button"
                    className="zw-att-name"
                    title={att.path ? t('director.openFile', { path: att.path }) : att.name}
                    onClick={() => {
                      if (att.path) window.zaowuAPI?.openFile?.(att.path);
                    }}
                  >
                    {att.name}
                  </button>
                            </span>
                          ))}
                        </div>
                      )}
                      {cleanUserText && (
                        <button
                          type="button"
                          className={`zw-msg-copy${copiedKey === userCopyId ? ' is-copied' : ''}`}
                          onClick={() => handleCopyText(cleanUserText, userCopyId)}
                          title={t('chat.copyUser')}
                          aria-label={t('chat.copyUser')}
                        >
                          <ZwIcon name={copiedKey === userCopyId ? 'check' : 'copy'} size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              }

              const displayBody = stripIpcErrorText(sanitizeUiText(m.text));
              const steps = Array.isArray(m.toolSteps) ? m.toolSteps : [];
              const timelineItems = Array.isArray(m.timeline) && m.timeline.length > 0 ? m.timeline : null;
              const msgOutputs = m.archivedNodeOutputs
                || (m.archivedRunId && m.archivedRunId === runState?.runId && Object.keys(runState?.nodeOutputs || {}).length > 0
                  ? runState.nodeOutputs
                  : null);
              const hasBlueprintCard = Boolean(m.sopEntry || m.patchedSop || m.blueprint);
              const mentionsExpert = !hasBlueprintCard && m.suggestView === 'canvas';
              const mentionsInfinite = shouldShowInfiniteSyncHint(m);
              const { images: galleryImages, files: artifactFiles, byName: artifactsByName } = buildMessageArtifacts(m, language);
              const targetBlueprint = m.patchedSop || m.blueprint || null;
              const sopEntryObj = m.sopEntry || (targetBlueprint
                ? {
                    sopId: targetBlueprint.meta?.id || '',
                    sopName: targetBlueprint.meta?.name || t('director.teamSop'),
                    category: targetBlueprint.meta?.category || '',
                    description: targetBlueprint.meta?.description || '',
                    inputs: Array.isArray(targetBlueprint.inputs) ? targetBlueprint.inputs : [],
                    inputCount: Array.isArray(targetBlueprint.inputs) ? targetBlueprint.inputs.length : 0,
                    nodeCount: Array.isArray(targetBlueprint.nodes) ? targetBlueprint.nodes.length : 0,
                    sop: targetBlueprint,
                    fromBlueprint: !m.patchedSop && Boolean(m.blueprint),
                  }
                : null);
              const msgGuidedCards = Array.isArray(m.guidedCards) ? m.guidedCards.filter(Boolean) : [];
              const displayTimelineItems = timelineItems
                ? (m.isError ? timelineItems.filter((item) => item && item.kind !== 'text') : timelineItems)
                : null;
              const hasMp4Artifact = Boolean(
                m.mediaArtifact?.mp4Path
                || (msgOutputs && Object.values(msgOutputs).some((o) => o && o.mp4Path)),
              );
              const hasIdeArtifacts = Boolean(
                artifactFiles.length > 0
                || (hasMp4Artifact && galleryImages.length > 0),
              );
              const cleanModeTag = formatCleanModeTag(m.modeTag);
              const isStyleCheckpoint = Boolean(
                runState?.reviewPending
                && (
                  /风格|style/i.test(`${runState.reviewPending.nodeId || ''}${runState.reviewPending.nodeTitle || ''}`)
                  || runState.reviewPending.output?.styleOptions !== undefined
                ),
              );
              const isStyleGallery = !hasMp4Artifact && (
                isStyleCheckpoint
                || galleryImages.some((im) => im?.purpose === 'style_option')
              );

              const embeddedCardIds = new Set(
                (displayTimelineItems || [])
                  .filter((item) => item && item.kind === 'guided_card' && item.card?.interactionId)
                  .map((item) => item.card.interactionId),
              );
              const fallbackGuidedCards = msgGuidedCards.filter(
                (card) => !card.interactionId || !embeddedCardIds.has(card.interactionId),
              );
              const hasEmbeddedSopEntry = Boolean(
                (displayTimelineItems || []).some((item) => item && item.kind === 'sop_entry' && item.sopEntry),
              );
              const isPausedTurn = cleanModeTag === '已暂停' || m.modeTag === '已暂停' || m.paused === true;
              const isAbortedTurn = cleanModeTag === '已手工中止' || m.modeTag === '已手工中止';
              const turnCopyId = `a_${idx}`;
              const copyableTurnText = displayBody || (displayTimelineItems || [])
                .filter((item) => item && item.kind === 'text' && item.text)
                .map((item) => stripIpcErrorText(sanitizeUiText(item.text)))
                .filter(Boolean)
                .join('\n\n');

              return (
                <div key={idx} className={`zw-turn-block u-mb24${isNewMessage ? ' zw-msg-enter' : ''}`}>
                  {displayTimelineItems && displayTimelineItems.length > 0 ? (
                    renderTimelineItems(displayTimelineItems, {
                      artifactsByName,
                      isStreaming: false,
                      planSteps: m.planSteps,
                      isAborted: isAbortedTurn || Boolean(m.isError),
                    })
                  ) : (
                    <>
                      {m.reasoning && (
                        <div className="zw-tl">
                          <ThinkingFold
                            text={m.reasoning}
                            activeStreaming={false}
                            defaultExpanded={thinkingDisplay === 'expanded'}
                            language={language}
                            translateThinkingToZh={translateThinkingToZh}
                            t={t}
                          />
                        </div>
                      )}

                      {m.planSteps?.steps?.length > 0 && (
                        <div className="zw-tl">
                          <DirectorPlanBoard
                            plan={m.planSteps}
                            activeStreaming={false}
                            isAborted={isAbortedTurn || Boolean(m.isError)}
                            t={t}
                          />
                        </div>
                      )}

                      {steps.length > 0 && (
                        <div className="zw-tl">
                          <MemoToolGroupCard
                            steps={steps}
                            activeStreaming={false}
                            t={t}
                          />
                        </div>
                      )}

                      {mentionsExpert && (
                        <div className="zw-hint-inline">
                          <ZwIcon name="zw-expert" size={14} />
                          <span>{t('director.syncExpertHint')}</span>
                          <button type="button" onClick={() => onOpenCanvasSide?.('L')}>
                            {t('director.openExpertBtn')}
                          </button>
                        </div>
                      )}

                      {mentionsInfinite && (
                        <div className="zw-hint-inline">
                          <ZwIcon name="zw-infinite" size={14} />
                          <span>{t('director.syncInfiniteHint')}</span>
                          <button type="button" onClick={() => onOpenCanvasSide?.('R')}>
                            {t('director.openInfiniteBtn')}
                          </button>
                        </div>
                      )}

                      {!m.isError && displayBody && (
                        <div className="zw-reply">
                          <MarkdownMessageView
                            text={displayBody}
                            artifactsByName={artifactsByName}
                            onOpenArtifact={(art) => setPreviewArtifact(art)}
                          />
                        </div>
                      )}
                    </>
                  )}

                  {fallbackGuidedCards.map((card, cIdx) => (
                    card.kind === 'present_production_plan' ? (
                      <DirectorProductionPlanCard
                        key={card.interactionId || `arch_plan_${idx}_${cIdx}`}
                        card={card}
                        disabled={true}
                      />
                    ) : (
                      <DirectorAskChoicesCard
                        key={card.interactionId || `arch_ask_${idx}_${cIdx}`}
                        card={card}
                        disabled={true}
                      />
                    )
                  ))}

                  {Array.isArray(m.quickReplies) && m.quickReplies.length > 0 && !m.isError && (
                    <div className="zw-quick-replies">
                      {m.quickReplies.map((replyText, qIdx) => (
                        <button
                          key={`${idx}_qr_${qIdx}`}
                          type="button"
                          className="zw-btn sm ghost"
                          onClick={() => {
                            if (/模型中心/.test(String(replyText))) onOpenSettings?.('model');
                            else submitMessage(String(replyText), false);
                          }}
                        >
                          {replyText}
                        </button>
                      ))}
                    </div>
                  )}

                  {displayTimelineItems && displayTimelineItems.length > 0 && mentionsExpert && (
                    <div className="zw-hint-inline">
                      <ZwIcon name="zw-expert" size={14} />
                      <span>{t('director.syncExpertHint')}</span>
                      <button type="button" onClick={() => onOpenCanvasSide?.('L')}>
                        {t('director.openExpertBtn')}
                      </button>
                    </div>
                  )}

                  {displayTimelineItems && displayTimelineItems.length > 0 && mentionsInfinite && (
                    <div className="zw-hint-inline">
                      <ZwIcon name="zw-infinite" size={14} />
                      <span>{t('director.syncInfiniteHint')}</span>
                      <button type="button" onClick={() => onOpenCanvasSide?.('R')}>
                        {t('director.openInfiniteBtn')}
                      </button>
                    </div>
                  )}

                  {m.isError && (() => {
                    const info = m.errorInfo || {}, code = String(info.errorCode || info.code || '').toUpperCase();
                    const errHint = `${code} ${info.errorCategory || ''} ${info.errorTitle || ''} ${info.errorDetail || ''} ${m.text || ''}`;
                    const continueFirst = ['USER_CANCELLED', 'NETWORK_ERROR', 'OFFLINE', 'TIMEOUT', 'IDLE_TIMEOUT', 'ACP_IDLE_TIMEOUT'].includes(code) || (/已暂停|已取消|断网|网络|空闲|超时|stalled|AbortError|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT/i.test(errHint) && !/余额|鉴权|权限|配额|额度|限流|402|401|403|429/i.test(errHint));
                    if (!continueFirst) return (
                      <DirectorErrorGuideCard errorText={displayBody} errorInfo={m.errorInfo} failedPrompt={m.failedPrompt || ''} backupModels={backupLlmModels}
                        onSelectBackupModel={(modelItem, retryPrompt) => handleSwitchToBackupModel(modelItem, retryPrompt ?? m.failedPrompt ?? '')}
                        onOpenModelMenu={(e) => (availableLlmModels.length > 1 ? openChipMenu('mdl', e) : (onShowToast?.(t('director.noModel'), 'info'), onOpenSettings?.('model')))}
                        onOpenModelHub={() => onOpenSettings?.('model')}
                        onRetryPrompt={(prompt) => submitMessage(prompt || m.failedPrompt || t('director.continueNode'), false)}
                        onFallbackOffline={m.failedPrompt ? (prompt) => submitMessage(prompt, true) : undefined} />
                    );
                    return (
                      <div className="zw-hint-inline" role="status">
                        <ZwIcon name={code === 'NETWORK_ERROR' ? 'wifi' : 'pause'} size={14} />
                        <span>{isEn ? 'Paused, offline or idle. Progress and checkpoint are kept; continue unfinished nodes instead of switching models.' : '当前已暂停、断网或空闲，已完成步骤、画布产物与阶段检查点均已保留，请继续未完成节点。'}</span>
                        <button type="button" onClick={() => submitMessage(m.failedPrompt || t('director.continueNode'))}>{isEn ? 'Continue unfinished nodes' : '继续未完成节点'}</button>
                      </div>
                    );
                  })()}
                  {!m.isError && isPausedTurn && (
                    <div className="zw-hint-inline" role="status">
                      <ZwIcon name="pause" size={14} />
                      <span>{isEn ? 'Paused. Completed steps, canvas artifacts and stage checkpoint are kept.' : '已暂停，已完成步骤、画布产物与阶段检查点均已保留。'}</span>
                      <button type="button" onClick={() => submitMessage(t('director.continueNode'))}>{isEn ? 'Continue unfinished nodes' : '继续未完成节点'}</button>
                    </div>
                  )}

                  {!m.isError && m.fallbackNotice && (
                    <DirectorFallbackNoticeCard
                      notice={m.fallbackNotice}
                      onOpenModelHub={() => onOpenSettings?.('model')}
                    />
                  )}

                  {hasIdeArtifacts && (
                    <div className="zw-ide-bar" aria-label={t('director.artifactsAria')}>
                      <span className="zw-ide-bar-t">
                        <ZwIcon name="layers" size={12} />
                        <span>{t('director.artifactsPreview')}</span>
                      </span>
                      {artifactFiles.map((f) => (
                        <button
                          key={f.filePath}
                          type="button"
                          className="zw-ide-chip"
                          onClick={() => setPreviewArtifact({ kind: 'file', filePath: f.filePath, fileName: f.fileName, label: f.fileName })}
                        >
                          <ZwIcon name="file-text" size={12} />
                          <span>{f.fileName}</span>
                          <small>{t('director.viewEdit')}</small>
                        </button>
                      ))}
                      {hasMp4Artifact && galleryImages.map((img, gi) => (
                        <button
                          key={img.path || gi}
                          type="button"
                          className="zw-ide-chip"
                          onClick={() => setPreviewArtifact({ kind: 'image', path: img.path, fileName: img.fileName, label: img.label || img.fileName })}
                        >
                          <ZwIcon name="image" size={12} />
                          <span>{img.label || img.fileName || t('director.refImage', { n: gi + 1 })}</span>
                          <small>{language === 'en-US' ? 'Preview' : '预览'}</small>
                        </button>
                      ))}
                    </div>
                  )}

                  {msgOutputs ? (
                    <ResultSummary
                      sop={sop}
                      nodeOutputs={msgOutputs}
                      sopPath={m.runOutcome?.sopPath || runState?.sopPath || ''}
                      ffmpegMissing={appState?.ffmpeg?.ok === false}
                      runOutcome={m.runOutcome || null}
                      onCopyMarkdown={onCopyMarkdown}
                      onExportMarkdown={onExportMarkdown}
                      onOpenInfinite={() => onOpenCanvasSide?.('R')}
                      onSaveAsSop={() => onSaveWorkflowAsSop?.(sop)}
                      onOpenModelSettings={() => onOpenSettings?.('model')}
                      onRerun={() => onStartRun?.('')}
                      onShowToast={onShowToast}
                    />
                  ) : m.mediaArtifact?.mp4Path ? (
                    <DirectorMinimalVideoCard
                      artifact={m.mediaArtifact}
                      onOpenFolder={(p) => window.zaowuAPI?.showInFolder?.(p)}
                      onOpenFile={(p) => window.zaowuAPI?.openFile?.(p)}
                      onShowToast={onShowToast}
                    />
                  ) : null}

                  {!hasMp4Artifact && galleryImages.length > 0 && (
                    <StyleGalleryCard
                      images={galleryImages}
                      mode={isStyleGallery ? 'style_select' : 'asset_preview'}
                      confirmLabel={isStyleCheckpoint ? t('director.confirmStyleRelease') : t('director.confirmStyleContinue')}
                      onZoomImage={(img) => setPreviewArtifact({ kind: 'image', path: img.path, fileName: img.fileName, label: img.label })}
                      onSendToInfinite={(imgs) => onSyncImagesToInfinite?.(imgs)}
                      onConfirmStyle={isStyleGallery ? (img) => {
                        if (isStyleCheckpoint) {
                          onResumeReview?.({
                            ...(runState.reviewPending.output || {}),
                            chosenStyle: img.label || img.fileName,
                            chosenStylePath: img.path,
                          });
                        } else {
                          submitMessage(t('director.styleConfirmedPrompt', { name: img.label || img.fileName }));
                        }
                      } : undefined}
                    />
                  )}

                  {!hasEmbeddedSopEntry && sopEntryObj && (
                    <DirectorSopEntryCard
                      sopEntry={sopEntryObj}
                      onOpenExpertCanvas={handleOpenSopInExpert}
                      onOpenSopForm={handleOpenSopFormView}
                      onPreviewBlueprint={sopEntryObj.sop ? (entry) => setPreviewArtifact({
                        kind: 'blueprint',
                        label: entry.sopName || entry.sop?.meta?.name || t('director.workflowBlueprint'),
                        sop: entry.sop,
                      }) : undefined}
                    />
                  )}

                  {!m.isError && (copyableTurnText || cleanModeTag || isAbortedTurn) && (
                    <div className="zw-turn-foot">
                      {isAbortedTurn && (
                        <span className="zw-turn-aborted">
                          <ZwIcon name="circle-x" size={12} />
                          <span>{t('chat.abortedTag')}</span>
                        </span>
                      )}
                      {copyableTurnText && (
                        <button
                          type="button"
                          className={`zw-turn-copy${copiedKey === turnCopyId ? ' is-copied' : ''}`}
                          onClick={() => handleCopyText(copyableTurnText, turnCopyId)}
                        >
                          <ZwIcon name={copiedKey === turnCopyId ? 'check' : 'copy'} size={12} />
                          <span>{copiedKey === turnCopyId ? t('chat.copied') : t('chat.copyReply')}</span>
                        </button>
                      )}
                      {!isAbortedTurn && !isPausedTurn && cleanModeTag && (
                        <span className="zw-turn-meta">{cleanModeTag}</span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {/* 本轮运行中实时流状态：无头像 AI IDE 文档流 + 时间线原位渲染 + 实时活动条 */}
            {assisting && (() => {
              const liveEmbeddedCardIds = new Set(
                liveTimeline
                  .filter((item) => item && item.kind === 'guided_card' && item.card?.interactionId)
                  .map((item) => item.card.interactionId),
              );
              const fallbackLiveCards = activeLiveCards.filter(
                (card) => !card.interactionId || !liveEmbeddedCardIds.has(card.interactionId),
              );
              const liveHasSopInTimeline = liveTimeline.some((item) => item && item.kind === 'sop_entry' && item.sopEntry);
              const activeRunningStep = liveTools.find((st) => st && (st.status === 'running' || st.status === 'waiting_approval'));
              const liveStatusLabel = pendingInteraction
                ? (pendingInteraction.kind === 'present_production_plan' ? t('director.liveWaitPlan') : t('director.liveWaitAsk'))
                : waitTelemetry?.state === 'stalled_retrying'
                  ? t('director.liveRetry', { round: waitTelemetry.retryRound || 1, max: waitTelemetry.maxRetries || 10 })
                  : (activeRunningStep?.thoughtSummary || activeRunningStep?.tool || agentPhase.statusText || t('director.liveThinking'));

              return (
                <div className="zw-turn-block is-live u-mb24 zw-msg-enter">
                  {liveTimeline.length > 0 ? (
                    renderTimelineItems(liveTimeline, {
                      isStreaming: true,
                      planSteps: livePlan,
                      interactiveCardId: pendingInteraction?.interactionId || '',
                      isAborted: false,
                    })
                  ) : (
                    <>
                      {liveThinking && (
                        <div className="zw-tl">
                          <ThinkingFold
                            text={liveThinking}
                            activeStreaming={Boolean(!liveText && liveTools.length === 0 && !pendingInteraction && !pendingPerm)}
                            defaultExpanded={thinkingDisplay === 'expanded'}
                            language={language}
                            translateThinkingToZh={translateThinkingToZh}
                            t={t}
                          />
                        </div>
                      )}

                      {livePlan?.steps?.length > 0 && (
                        <div className="zw-tl">
                          <DirectorPlanBoard
                            plan={livePlan}
                            activeStreaming={true}
                            isAborted={false}
                            t={t}
                          />
                        </div>
                      )}

                      {liveTools.length > 0 && (
                        <div className="zw-tl">
                          <MemoToolGroupCard
                            steps={liveTools}
                            activeStreaming={true}
                            t={t}
                          />
                        </div>
                      )}

                      {liveText && (
                        <LiveTextBubble text={liveText} />
                      )}
                    </>
                  )}

                  {/* 仅兜底渲染尚未进入 timeline 的历史态/瞬时交互卡或 SOP 入口 */}
                  {fallbackLiveCards.map((card, cIdx) => (
                    card.kind === 'present_production_plan' ? (
                      <DirectorProductionPlanCard
                        key={card.interactionId || `live_plan_${cIdx}`}
                        card={card}
                        onApprove={() => handleCardRespond(card, { approved: true })}
                        onRequestChanges={(feedback) => handleCardRespond(card, { approved: false, feedback })}
                      />
                    ) : (
                      <DirectorAskChoicesCard
                        key={card.interactionId || `live_ask_${cIdx}`}
                        card={card}
                        onSubmit={(payload) => handleCardRespond(card, payload)}
                      />
                    )
                  ))}

                  {!liveHasSopInTimeline && liveSopEntry && (
                    <DirectorSopEntryCard
                      sopEntry={liveSopEntry}
                      onOpenExpertCanvas={handleOpenSopInExpert}
                      onOpenSopForm={handleOpenSopFormView}
                      onPreviewBlueprint={liveSopEntry.sop ? (entry) => setPreviewArtifact({
                        kind: 'blueprint',
                        label: entry.sopName || entry.sop?.meta?.name || t('director.workflowBlueprint'),
                        sop: entry.sop,
                      }) : undefined}
                    />
                  )}

                  {/* 安全权限审批内联卡片 (C-15 / C-16) */}
                  {pendingPerm && (() => {
                    const permToolLabel = getToolDisplayLabel(pendingPerm.toolName, pendingPerm.toolLabel);
                    const permArgsText = pendingPerm.args
                      ? (typeof pendingPerm.args === 'string'
                        ? pendingPerm.args
                        : JSON.stringify(pendingPerm.args, null, 2))
                      : '';
                    const hasLongPermArgs = Boolean(
                      permArgsText && (permArgsText.length > 160 || permArgsText.split('\n').length > 4),
                    );
                    return (
                      <div className="zw-perm" data-testid="permission-approval-card">
                        <div className="zw-perm-h">
                          <ZwIcon name="shield-alert" size={15} />
                          <b>{t('director.permTitle', { mode: permLabels[permMode] || permMode })}</b>
                        </div>
                        <div className="zw-perm-b">
                          <div>{t('director.permTool')}<span className="zw-perm-tool">{permToolLabel}</span></div>
                          <div className="u-fs12 u-c3">
                            {t('director.permRisk')}{pendingPerm.risk?.reason || t('director.permRiskDefault')}
                          </div>
                          {permArgsText && (
                            <div className="zw-perm-args-wrap">
                              <pre className={`zw-perm-args${permArgsExpanded ? ' is-expanded' : ''}`}>
                                {permArgsText}
                              </pre>
                              {hasLongPermArgs && (
                                <button
                                  type="button"
                                  className="zw-perm-args-toggle"
                                  onClick={() => setPermArgsExpanded((v) => !v)}
                                >
                                  {permArgsExpanded ? t('director.permArgsCollapse') : t('director.permArgsExpand')}
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="zw-perm-f">
                          <button type="button" className="zw-btn sm ghost danger" onClick={() => onResolvePermission?.(pendingPerm.requestId, 'deny')}>
                            {t('director.permDeny')}
                          </button>
                          <button type="button" className="zw-btn sm" onClick={() => onResolvePermission?.(pendingPerm.requestId, 'allow_session')}>
                            {t('director.permAllowSession')}
                          </button>
                          <button type="button" className="zw-btn sm pri" onClick={() => onResolvePermission?.(pendingPerm.requestId, 'allow_once')}>
                            {t('director.permAllowOnce')}
                          </button>
                        </div>
                      </div>
                    );
                  })()}

                  {waitTelemetry && waitTelemetry.state === 'stalled_retrying' && (
                    <div className="zw-wait-telemetry is-retrying">
                      <ZwIcon name="refresh-cw" size={13} className="zw-spin" />
                      <span>
                        {t('director.liveRetryCountdown', {
                          round: waitTelemetry.retryRound || 1,
                          max: waitTelemetry.maxRetries || 10,
                          sec: waitTelemetry.remainSec || waitTelemetry.roundTotalSec || 30,
                        })}
                      </span>
                    </div>
                  )}

                  {!pendingPerm && (
                    <div className="zw-live-footer" role="status" aria-live="polite">
                      <span className="zw-live-dot" aria-hidden="true" />
                      <span className="zw-live-text">{liveStatusLabel}</span>
                      <LiveElapsedTimer startedAt={agentState.startedAt} active={assisting} />
                    </div>
                  )}
                </div>
              );
            })()}

            {/* 工作流异常诊断与一键恢复行动卡 */}
            {runState?.status === 'error' && (
              <WorkflowErrorRecoveryCard
                runState={runState}
                sop={sop}
                onRetryFailedNode={(nodeId, opts) => onRerunFailedNode?.(nodeId, opts)}
                onInspectFailedNode={(nodeId) => {
                  onOpenCanvasSide?.('L');
                  onInspectWorkflowNode?.(nodeId);
                }}
                onOpenModelSettings={() => onOpenSettings?.('model')}
                onAskAgentFix={({ failedNodeId, failedTitle, error, promptExtra }) => {
                  submitMessage(
                    t('director.runErrorPrompt', { title: failedTitle, id: failedNodeId, error, extra: promptExtra ? t('director.extraRequirement', { text: promptExtra }) : '' }),
                  );
                }}
              />
            )}

            {/* 内联工作流审核卡点 (C-17 ~ C-22) */}
            {runState?.reviewPending && (
              <ReviewCard
                pending={runState.reviewPending}
                sop={sop}
                nodeOutputs={runState?.nodeOutputs || {}}
                reviewerName={uiPrefs?.userProfile?.name || ''}
                language={uiPrefs?.language || 'zh-CN'}
                onConfirm={onResumeReview}
                onCancel={onCancelRun}
                onInspectNode={(nodeId) => {
                  onOpenCanvasSide?.('L');
                  onInspectWorkflowNode?.(nodeId);
                }}
              />
            )}
          </div>
        )}
      </div>

      {/* 非打断式悬浮「回到最新」胶囊按钮 */}
      {jumpPresence.mounted && (
        <button
          type="button"
          className="zw-jump-bottom"
          data-state={jumpPresence.state}
          onClick={() => scrollToBottom(true)}
          title={t('chat.jumpBottomTitle')}
        >
          {(assisting || hasUnreadStream) && <span className="jump-dot" aria-hidden="true" />}
          <ZwIcon name="arrow-down" size={13} />
          <span>{t('chat.jumpBottom')}</span>
        </button>
      )}

      {/* 极简净化首页：居中大气标题 + 一句副标 + 4 枚轻盈的一行式灵感胶囊 */}
      {isEmpty && (
        <div className="zw-hero zw-hero-clean">
          <BrandTile size={46} />
          <h1>{isEn ? 'What would you like to create today?' : '今天想创作什么？'}</h1>
          <p className="zw-hero-lead">
            {isEn
              ? 'Tell me the video, design, or workflow you want to build, and I will handle the rest.'
              : '说清你想拍的视频、做的设计或跑的工作流，其余交给我'}
          </p>

          <div className="zw-inspire-row" data-testid="hero-inspire-row">
            <button
              type="button"
              className="zw-inspire-pill"
              data-testid="inspire-video-ad"
              onClick={() => onInspireVideoAd?.()}
            >
              <ZwIcon name="video" size={14} />
              <span>{isEn ? 'Shoot a 30s product ad film' : '拍一支 30 秒新品广告片'}</span>
            </button>
            <button
              type="button"
              className="zw-inspire-pill"
              data-testid="inspire-design-web"
              onClick={() => onOpenDesignStudio?.(
                isEn
                  ? 'Design a high-craft brand official website with clean typography, hero showcase, feature sections, and clear CTA.'
                  : '设计一个高级感品牌官网：包含品牌主视觉 Hero、核心卖点模块、视觉画廊与转化行动按钮，保持克制留白与高级排版。',
              )}
            >
              <ZwIcon name="palette" size={14} />
              <span>{isEn ? 'Design a luxury brand website' : '设计一个高级感品牌官网'}</span>
            </button>
            <button
              type="button"
              className="zw-inspire-pill"
              data-testid="inspire-workflow-loop"
              onClick={() => onOpenWorkflowTab?.('enterprise-data-video-loop')}
            >
              <ZwIcon name="workflow" size={14} />
              <span>{isEn ? 'Run enterprise data-to-video loop' : '跑一套企业数据投放闭环'}</span>
            </button>
            <button
              type="button"
              className="zw-inspire-pill"
              data-testid="inspire-social-pack"
              onClick={() => onOpenDesignStudio?.(
                isEn
                  ? 'Design a cohesive Xiaohongshu multi-slide visual matrix (cover + feature breakdown + comparison + CTA card) with clean typography and consistent brand palette.'
                  : '设计一套小红书多图视觉矩阵：包含吸睛封面、核心卖点拆解卡、前后对比卡与转化引导尾卡，保持统一品牌配色与杂志级排版。',
              )}
            >
              <ZwIcon name="layout-grid" size={14} />
              <span>{isEn ? 'Design a social visual matrix' : '设计一套小红书多图视觉矩阵'}</span>
            </button>
          </div>

          {resumeSession && (
            <div className="zw-resume">
              <ZwIcon name="history" size={14} />
              <span>{t('chat.resumeLast')}</span>
              <button type="button" onClick={() => onSelectSession?.(resumeSession.id)}>
                {resumeSession.title || t('chat.recentChatFallback')}
              </button>
            </div>
          )}
        </div>
      )}

      {/* 底部输入盒：支持弹性长高、@ 智能唤起、按需 Skill/SOP 胶囊与中途引导/排队 */}
      <div className="zw-composer">
        <div
          ref={cboxRef}
          className={`zw-cbox${assisting ? ' is-running' : ''}${waitTelemetry?.state === 'stalled_retrying' ? ' is-retrying' : ''}${composerExpanded ? ' is-expanded' : ''}`}
        >
          {slashTrigger && (
            <div ref={slashMenuRef} className="zw-at-menu zw-slash-menu" role="listbox" aria-label={t('director.slashHead')}>
              <div className="zw-at-head">
                <span>{slashTrigger.query ? t('director.slashFilter', { query: slashTrigger.query }) : t('director.slashHead')}</span>
                <span>{t('director.slashHint')}</span>
              </div>
              {slashItems.length === 0 ? (
                <div className="zw-at-empty">{t('director.slashEmpty', { query: slashTrigger.query })}</div>
              ) : (
                <div className="zw-at-group">
                  {slashItems.map((cmd, idx) => {
                    const isActive = idx === slashIndex;
                    const isModeCmd = cmd.id === 'agent' || cmd.id === 'plan' || cmd.id === 'ask';
                    const cmdTitle = language === 'en-US'
                      ? (isModeCmd
                        ? `Switch to ${t(`mode.${cmd.id}.title`)}`
                        : (cmd.id === 'compact'
                          ? 'Compact Conversation Memory'
                          : cmd.id === 'new'
                            ? 'New Creation Chat'
                            : cmd.id === 'canvas'
                              ? 'Open or Focus Infinite Canvas'
                              : cmd.id === 'expert'
                                ? 'Open or Focus Expert Canvas'
                                : cmd.title))
                      : cmd.title;
                    const cmdDesc = language === 'en-US'
                      ? (isModeCmd
                        ? t(`mode.${cmd.id}.desc`)
                        : (cmd.id === 'compact'
                          ? 'Summarize early messages to free context window'
                          : cmd.id === 'new'
                            ? 'Start a clean chat and context'
                            : cmd.id === 'canvas'
                              ? 'Expand right Infinite Canvas & 3D Stage'
                              : cmd.id === 'expert'
                                ? 'Expand left Expert SOP Canvas'
                                : cmd.desc))
                      : cmd.desc;
                    const cmdBadge = language === 'en-US'
                      ? (isModeCmd ? 'Mode' : (cmd.id === 'compact' ? 'Memory' : (cmd.id === 'new' ? 'Chat' : 'View')))
                      : cmd.badge;
                    return (
                      <button
                        key={cmd.id}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        className={`zw-at-item${isActive ? ' is-active' : ''}`}
                        onMouseEnter={() => setSlashIndex(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelectSlashItem(cmd);
                        }}
                      >
                        <span className="zw-at-ic">
                          <ZwIcon name={cmd.icon || 'sparkles'} size={14} />
                        </span>
                        <span className="zw-at-body">
                          <b>
                            <span className="zw-mono">{cmd.command}</span>
                            {' · '}
                            {cmdTitle}
                          </b>
                          <span>{cmdDesc}</span>
                        </span>
                        {cmdBadge && <span className="zw-at-badge">{cmdBadge}</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {atTrigger && (
            <div ref={atMenuRef} className="zw-at-menu" role="listbox" aria-label={t('director.atHead')}>
              <div className="zw-at-head">
                <span>{atTrigger.query ? t('director.atFilter', { query: atTrigger.query }) : t('director.atHead')}</span>
                <span>{t('director.atHint')}</span>
              </div>
              {atGroups.length === 0 ? (
                <div className="zw-at-empty">{t('director.atEmpty', { query: atTrigger.query })}</div>
              ) : (() => {
                let cursor = 0;
                return atGroups.map((group) => (
                  <div key={group.title} className="zw-at-group">
                    <div className="zw-at-group-t">{group.title}</div>
                    {group.items.map((item) => {
                      const flatIdx = cursor;
                      cursor += 1;
                      const isActive = flatIdx === atIndex;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          className={`zw-at-item${isActive ? ' is-active' : ''}${item.checked ? ' is-checked' : ''}`}
                          onMouseEnter={() => setAtIndex(flatIdx)}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            handleSelectAtItem(item);
                          }}
                        >
                          <span className="zw-at-ic">
                            <ZwIcon name={item.icon || 'sparkles'} size={14} />
                          </span>
                          <span className="zw-at-body">
                            <b>{item.title}</b>
                            <span>{item.desc}</span>
                          </span>
                          {item.badge && <span className="zw-at-badge">{item.badge}</span>}
                        </button>
                      );
                    })}
                  </div>
                ));
              })()}
            </div>
          )}

          {queuedMessages.length > 0 && (
            <div className="zw-queue-bar">
              <ZwIcon name="calendar-clock" size={12} />
              <span className="q-label">{t('director.queued', { n: queuedMessages.length })}</span>
              <span className="q-txt">{queuedMessages[0].text}</span>
              <button
                type="button"
                className="zw-btn sm ghost"
                onClick={() => {
                  const first = queuedMessages[0];
                  onCancelQueuedMessage?.(first.id);
                  onSteerAgent?.(first.text);
                }}
              >
                {t('director.insertNow')}
              </button>
              <button
                type="button"
                className="zw-btn sm ghost"
                onClick={() => onCancelQueuedMessage?.(queuedMessages[0].id)}
              >
                {t('director.cancel')}
              </button>
            </div>
          )}

          {(mountedDirectorSkills.length > 0 || Boolean(sop) || attachments.length > 0 || (Array.isArray(activeProject?.voiceCast) && activeProject.voiceCast.length > 0)) && (
            <div className="zw-catts">
              {Array.isArray(activeProject?.voiceCast) && activeProject.voiceCast.length > 0 && (
                <button
                  type="button"
                  className="zw-att is-voice-cast"
                  onClick={() => setVoiceCastOpen(true)}
                  title={t('director.voiceCastHint')}
                >
                  <ZwIcon name="audio-lines" size={12} />
                  <span>{isEn ? `${activeProject.voiceCast.length} voices mapped` : `${activeProject.voiceCast.length} 个角色音色`}</span>
                </button>
              )}
              {mountedDirectorSkills.map((sk) => (
                <span key={sk.id} className="zw-att is-skill" title={sk.description || sk.name}>
                  <ZwIcon name={sk.icon || 'clapperboard'} size={12} />
                  <span>{sk.name}</span>
                  <button
                    type="button"
                    onClick={() => onToggleDirectorSkill?.(sk.id)}
                    title={t('director.removeSkill')}
                  >
                    <ZwIcon name="x" size={11} />
                  </button>
                </span>
              ))}

              {sop && (
                <span className="zw-att is-sop" title={t('director.sopParamsTitle')}>
                  <button
                    type="button"
                    className="zw-att-main"
                    onClick={() => {
                      setParamsSavedTip(false);
                      setParamsOpen(true);
                    }}
                  >
                    <ZwIcon name="workflow" size={12} />
                    <span>{sop.meta?.name || t('director.activeSop')}</span>
                    {sopInputList.length > 0 && <span>· {t('director.paramsCount', { n: sopInputList.length })}</span>}
                  </button>
                  {onClearSopForSession && (
                    <button
                      type="button"
                      onClick={() => onClearSopForSession()}
                      title={t('director.detachSop')}
                    >
                      <ZwIcon name="x" size={11} />
                    </button>
                  )}
                </span>
              )}

              {attachments.map((att) => (
                <span key={att.id} className="zw-att" title={att.path || att.name}>
                  {att.imageDataUrl ? (
                    <img
                      src={att.imageDataUrl}
                      alt={att.name}
                      className="u-w16 u-h16 u-r4 u-cover"
                    />
                  ) : (
                    <AttachmentKindIcon kind={att.kind} size={12} />
                  )}
                  <button
                    type="button"
                    className="zw-att-name"
                    title={att.path ? t('director.openFile', { path: att.path }) : att.name}
                    onClick={() => {
                      if (att.path) window.zaowuAPI?.openFile?.(att.path);
                    }}
                  >
                    {att.name}
                  </button>
                  <button
                    type="button"
                    onClick={() => onAttachmentsChange?.(attachments.filter((x) => x.id !== att.id))}
                    title={t('director.removeAttachment')}
                  >
                    <ZwIcon name="x" size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}

          {urlPromptMode && (
            <div className="u-flex u-g6 u-mb8 u-pb8 u-bb">
              <input
                type="text"
                className="zw-inp"
                style={{ height: 30, fontSize: 'var(--fs-12)' }}
                placeholder={urlPromptMode === 'feishu' ? t('director.urlPlaceholderFeishu') : t('director.urlPlaceholderWeb')}
                value={urlInputVal}
                autoFocus
                onChange={(e) => setUrlInputVal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleConfirmUrlMount();
                  } else if (e.key === 'Escape') {
                    setUrlPromptMode('');
                  }
                }}
              />
              <button type="button" className="zw-btn sm pri" onClick={handleConfirmUrlMount}>{t('director.attach')}</button>
              <button type="button" className="zw-btn sm ghost" onClick={() => setUrlPromptMode('')}>{t('director.cancel')}</button>
            </div>
          )}

          {focusedNode && (
            <div className="u-flex u-g6 u-mb8" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <span className="zw-badge acc">
                {t('director.focused')}{focusedNode.canvas === 'infinite' ? `${t('director.infiniteCanvas')} · ` : ''}{focusedNode.title || focusedNode.id}
                {focusedNode.kindLabel ? (isEn ? ` (${focusedNode.kindLabel})` : `（${focusedNode.kindLabel}）`) : ''}
              </span>
              <button
                type="button"
                className="zw-btn sm ghost"
                onClick={() => {
                  setChatInput((prev) => `${prev}${prev ? ' ' : ''}@${focusedNode.title || focusedNode.id} `);
                  requestAnimationFrame(() => composerInputRef.current?.focus());
                }}
              >
                {t('director.retakeNode')}
              </button>
              {onClearFocusedNode && (
                <button
                  type="button"
                  className="zw-btn sm ghost"
                  title={t('director.clearFocusTitle')}
                  onClick={() => onClearFocusedNode()}
                >
                  {t('director.clearFocus')}
                </button>
              )}
              <span className="u-fs12 u-c3">{t('director.focusHint')}</span>
            </div>
          )}

          <textarea
            ref={composerInputRef}
            placeholder={
              pendingInteraction?.kind === 'present_production_plan'
                ? t('chat.planAdjustPlaceholder')
                : pendingInteraction
                  ? t('chat.askPlaceholder')
                  : assisting
                    ? t('chat.steerPlaceholder')
                    : currentModeMeta.placeholder
            }
            value={chatInput}
            onChange={(e) => {
              const nextVal = e.target.value;
              setChatInput(nextVal);
              syncComposerTriggersFromEl(e.target, nextVal);
            }}
            onClick={(e) => syncComposerTriggersFromEl(e.currentTarget)}
            onKeyUp={(e) => {
              if (!['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(e.key)) {
                syncComposerTriggersFromEl(e.currentTarget);
              }
            }}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (slashTrigger) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSlashIndex((prev) => (slashItems.length > 0 ? (prev + 1) % slashItems.length : 0));
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSlashIndex((prev) => (slashItems.length > 0 ? (prev - 1 + slashItems.length) % slashItems.length : 0));
                  return;
                }
                if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) {
                  if (slashItems[slashIndex]) {
                    e.preventDefault();
                    handleSelectSlashItem(slashItems[slashIndex]);
                    return;
                  }
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setSlashTrigger(null);
                  return;
                }
              }
              if (atTrigger) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setAtIndex((prev) => (atFlatItems.length > 0 ? (prev + 1) % atFlatItems.length : 0));
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setAtIndex((prev) => (atFlatItems.length > 0 ? (prev - 1 + atFlatItems.length) % atFlatItems.length : 0));
                  return;
                }
                if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) {
                  if (atFlatItems[atIndex]) {
                    e.preventDefault();
                    handleSelectAtItem(atFlatItems[atIndex]);
                    return;
                  }
                  e.preventDefault();
                  setAtTrigger(null);
                  onShowToast?.(t('director.toastNoMatchingRef'), 'info');
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setAtTrigger(null);
                  return;
                }
              }
              if (e.key === 'Tab' && e.shiftKey) {
                e.preventDefault();
                const nextMode = cycleChatMode(currentChatMode);
                onChangeChatMode?.(nextMode);
                onShowToast?.(`${t(`mode.${nextMode}.title`)} (Shift+Tab)`, 'info');
                return;
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submitMessage(chatInput);
              }
            }}
          />

          <div className="zw-crow">
            <button
              type="button"
              className="zw-cchip"
              onClick={(e) => openChipMenu('att', e)}
              title={t('director.attachMenuTitle')}
            >
              <ZwIcon name="plus" size={16} />
            </button>
            <button
              type="button"
              className={`zw-cchip zw-mode-chip is-${currentChatMode}`}
              onClick={(e) => openChipMenu('mode', e)}
              title={`${currentModeMeta.title}: ${currentModeMeta.desc} (Shift+Tab)`}
            >
              <ZwIcon name={currentModeMeta.icon} size={14} />
              <span>{currentModeMeta.label}</span>
              <ZwIcon name="chevron-down" size={12} />
            </button>
            <button
              type="button"
              className="zw-cchip"
              onClick={(e) => openChipMenu('mdl', e)}
              title={activeLlmBinding.modelId
                ? `${activeProviderObj?.name ? `${activeProviderObj.name} · ` : ''}${activeLlmBinding.modelId}`
                : t('chat.selectModel')}
            >
              <ZwIcon name="brain" size={15} />
              <span className="lb">
                {activeLlmBinding.modelId
                  ? `${formatShortModelName(activeLlmBinding.modelId)}${activeThoughtLabel ? ` · ${activeThoughtLabel}` : ''}`
                  : t('chat.selectModel')}
              </span>
              <ZwIcon name="chevron-down" size={13} />
            </button>
            {currentChatMode === 'agent' && (
              <button
                type="button"
                className={`zw-cchip${permMode === 'allow_all' ? ' amber' : ''}`}
                onClick={(e) => openChipMenu('appr', e)}
                title={language === 'en-US' ? 'Switch approval policy' : '点击切换授权模式'}
              >
                <ZwIcon name="shield-check" size={15} />
                <span>{permLabels[permMode] || t('chat.permAuto')}</span>
                <ZwIcon name="chevron-down" size={13} />
              </button>
            )}

            <span className="u-f1" />

            <button
              type="button"
              className="zw-ib"
              onClick={() => setComposerExpanded((v) => !v)}
              title={composerExpanded ? (language === 'en-US' ? 'Collapse editor' : '收起输入框高度') : (language === 'en-US' ? 'Expand editor' : '展开大尺寸输入框')}
            >
              <ZwIcon name={composerExpanded ? 'minimize' : 'maximize'} size={14} />
            </button>

            {assisting && chatInput.trim().length > 0 && (
              pendingInteraction ? (
                <button
                  type="button"
                  className="zw-btn sm pri"
                  onClick={() => submitMessage(chatInput)}
                  title={
                    pendingInteraction.kind === 'present_production_plan'
                      ? t('chat.submitPlanFeedback')
                      : t('chat.submitAskReply')
                  }
                >
                  {pendingInteraction.kind === 'present_production_plan' ? t('chat.submitPlanFeedback') : t('chat.submitAskReply')}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="zw-btn sm pri"
                    onClick={() => submitMessage(chatInput)}
                    title={t('chat.insertSteer')}
                  >
                    {t('chat.insertSteer')}
                  </button>
                  <button
                    type="button"
                    className="zw-btn sm ghost"
                    onClick={handleQueueCurrent}
                    title={t('chat.queueNext')}
                  >
                    {t('chat.queueNext')}
                  </button>
                </>
              )
            )}

            {assisting && (<button type="button" className="zw-btn sm ghost" onClick={() => onPauseAgent?.()} title={isEn ? 'Pause and keep progress' : '暂停并保留当前进度与检查点'}><ZwIcon name="pause" size={13} /><span>{isEn ? 'Pause' : '暂停'}</span></button>)}

            <button
              type="button"
              className={`zw-send${isRunning ? ' is-stop' : ''}`}
              title={isRunning ? t('chat.stopTitle') : t('chat.sendTitle')}
              onClick={() => {
                if (assisting) onAbortAgent?.();
                else if (isRunning) onCancelRun?.();
                else submitMessage(chatInput);
              }}
            >
              <ZwIcon name={isRunning ? 'square' : 'arrow-up'} size={16} />
            </button>
          </div>
        </div>
      </div>

      {/* 底部输入 chip 弹出小菜单 (C-03, C-05, C-06) */}
      {floatMenuPresence.mounted && activeFloatMenu && (
        <div
          ref={activeFloatMenu.kind === 'mdl' ? mdlMenuRef : undefined}
          className={`zw-menu from-bottom${activeFloatMenu.kind === 'mdl' ? ' zw-mdl-menu' : ''}${activeFloatMenu.kind === 'att' ? ' zw-att-menu' : ''}`}
          data-state={floatMenuPresence.state}
          style={{ left: activeFloatMenu.left, bottom: activeFloatMenu.bottom }}
          onClick={(e) => e.stopPropagation()}
          onMouseLeave={() => {
            if (activeFloatMenu.kind === 'mdl') setHoveredModel(null);
          }}
        >
          {activeFloatMenu.kind === 'att' && (
            <>
              <h6>{t('director.attachMenuTitle')}</h6>
              <button type="button" onClick={() => handleMountFiles('files')}>
                <span className="mi"><ZwIcon name="image" size={14} /></span>
                <span className="md"><b>{t('director.attachMenuFile')}</b><span>{t('director.attachMenuFileDesc')}</span></span>
              </button>
              <button type="button" onClick={() => handleMountFiles('folder')}>
                <span className="mi"><ZwIcon name="folder" size={14} /></span>
                <span className="md"><b>{t('director.attachMenuFolder')}</b><span>{t('director.attachMenuFolderDesc')}</span></span>
              </button>
              <button type="button" onClick={() => { setFloatMenu(null); setUrlPromptMode('feishu'); }}>
                <span className="mi"><ZwIcon name="book-open" size={14} /></span>
                <span className="md"><b>{t('director.attachMenuFeishu')}</b><span>{t('director.attachMenuFeishuDesc')}</span></span>
              </button>
              <button type="button" onClick={() => { setFloatMenu(null); setUrlPromptMode('web'); }}>
                <span className="mi"><ZwIcon name="link" size={14} /></span>
                <span className="md"><b>{t('director.attachMenuUrl')}</b><span>{t('director.attachMenuUrlDesc')}</span></span>
              </button>
              {activeProject?.id && (
                <button type="button" onClick={() => { setFloatMenu(null); setVoiceCastOpen(true); }}>
                  <span className="mi"><ZwIcon name="audio-lines" size={14} /></span>
                  <span className="md">
                    <b>{isEn ? 'Cast voice mapping' : '角色音色映射'}</b>
                    <span>
                      {Array.isArray(activeProject.voiceCast) && activeProject.voiceCast.length > 0
                        ? (isEn ? `${activeProject.voiceCast.length} characters bound` : t('director.voiceCastBound', { n: activeProject.voiceCast.length }))
                        : t('director.voiceCastHint')}
                    </span>
                  </span>
                </button>
              )}

              {safeDirectorSkills.length > 0 && (
                <>
                  <hr />
                  <h6>{t('director.skillMenuTitle')}</h6>
                  {safeDirectorSkills.map((sk) => {
                    const checked = safeActiveSkillIds.includes(sk.id);
                    return (
                      <button
                        key={sk.id}
                        type="button"
                        className={checked ? 'hl' : ''}
                        onClick={() => {
                          onToggleDirectorSkill?.(sk.id);
                          onShowToast?.(
                            checked ? t('director.skillRemoved', { name: sk.name }) : t('director.skillMounted', { name: sk.name }),
                            checked ? 'info' : 'ok',
                          );
                          setFloatMenu(null);
                        }}
                      >
                        <span className="mi"><ZwIcon name={sk.icon || 'clapperboard'} size={14} /></span>
                        <span className="md">
                          <b>{sk.name}</b>
                          <span>{sk.description || sk.roleTag || t('director.skillDefault')}</span>
                        </span>
                        <span className="zw-menu-badge">{checked ? t('director.badgeMounted') : (sk.roleTag || t('director.castRole'))}</span>
                      </button>
                    );
                  })}
                </>
              )}

              <hr />
              <h6>{t('director.sopMenuTitle')}</h6>
              {validWorkflows.length === 0 ? (
                <div className="u-p6-10 u-fs12 u-c3">{t('director.noSop')}</div>
              ) : (
                validWorkflows.map((w) => {
                  const isCurrentSop = Boolean(sop?.meta?.id && w.sop?.meta?.id && sop.meta.id === w.sop.meta.id);
                  return (
                    <button
                      key={w.filePath || w.fileName}
                      type="button"
                      className={isCurrentSop ? 'hl' : ''}
                      onClick={() => {
                        onSelectSopForSession?.(w);
                        onShowToast?.(t('director.sopSelected', { name: w.sop?.meta?.name || w.fileName }), 'ok');
                        setFloatMenu(null);
                      }}
                    >
                      <span className="mi"><ZwIcon name="workflow" size={14} /></span>
                      <span className="md">
                        <b>{w.sop?.meta?.name || w.fileName || t('director.unnamedTemplate')}</b>
                        <span>{w.sop?.meta?.description || t('director.nodeCount', { n: (w.sop?.nodes || []).length })}</span>
                      </span>
                      {isCurrentSop && <span className="zw-menu-badge">{t('director.currentSop')}</span>}
                    </button>
                  );
                })
              )}
              {sop && onClearSopForSession && (
                <button
                  type="button"
                  onClick={() => {
                    onClearSopForSession();
                    setFloatMenu(null);
                  }}
                >
                  <span className="mi"><ZwIcon name="x" size={14} /></span>
                  <span>{t('director.detachSop')}</span>
                </button>
              )}

              {templatePartition.others.length > 0 && (
                <>
                  <hr />
                  <div data-testid="hero-featured-template">
                    <h6>{isEn ? 'More creative tools' : '更多创作工具'}</h6>
                    <button
                      type="button"
                      data-testid="hero-more-templates-btn"
                      onClick={() => setShowMoreTemplates((v) => !v)}
                    >
                      <span className="mi"><ZwIcon name={showMoreTemplates ? 'chevron-down' : 'chevron-right'} size={14} /></span>
                      <span className="md">
                        <b>{isEn ? `More templates (${templatePartition.others.length})` : `更多模板（${templatePartition.others.length}）`}</b>
                        <span>{templatePartition.featured?.sop?.meta?.name || ''}</span>
                      </span>
                    </button>
                    {showMoreTemplates && (
                      <div className="zw-hero-more-row" data-testid="hero-more-templates-list">
                        {templatePartition.others.map((item) => (
                          <button
                            key={item.filePath || item.fileName}
                            type="button"
                            className="zw-btn sm ghost"
                            onClick={() => {
                              onSelectSopForSession?.(item);
                              setFloatMenu(null);
                            }}
                            title={item.sop?.meta?.description || ''}
                          >
                            <ZwIcon name="workflow" size={12} />
                            {item.sop?.meta?.name || item.fileName}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </>
          )}

          {activeFloatMenu.kind === 'mode' && (
            <>
              <h6>{language === 'en-US' ? 'Execution Mode (per-chat)' : '对话执行模式（每个对话独立记忆）'}</h6>
              {['agent', 'plan', 'ask'].map((modeKey) => {
                const rawMeta = CHAT_MODE_META[modeKey];
                const isOn = currentChatMode === modeKey;
                const modeTitle = t(`mode.${modeKey}.title`);
                const modeDesc = t(`mode.${modeKey}.desc`);
                return (
                  <button
                    key={modeKey}
                    type="button"
                    className={isOn ? 'hl' : ''}
                    onClick={() => {
                      onChangeChatMode?.(modeKey);
                      onShowToast?.(`${modeTitle}`, 'ok');
                      setFloatMenu(null);
                    }}
                  >
                    <span className="mi"><ZwIcon name={rawMeta.icon} size={14} /></span>
                    <span className="md"><b>{modeTitle}</b><span>{modeDesc}</span></span>
                    {isOn && <small><ZwIcon name="check" size={13} /></small>}
                  </button>
                );
              })}
              <div className="zw-mode-menu-foot">{language === 'en-US' ? 'Shortcut: Shift + Tab' : '快捷键：Shift + Tab 循环切换'}</div>
            </>
          )}

          {activeFloatMenu.kind === 'appr' && (
            <>
              <h6>{t('director.permMenuTitle')}</h6>
              {[
                ['auto', t('chat.permAuto'), t('director.permAutoDesc')],
                ['allow_all', t('chat.permAllowAll'), t('director.permAllowAllDesc')],
                ['ask', t('chat.permAsk'), t('director.permAskDesc')],
              ].map(([k, title, desc]) => (
                <button
                  key={k}
                  type="button"
                  className={permMode === k ? 'hl' : ''}
                  onClick={() => {
                    onSaveUiPrefs?.({ agentPrefs: { permissionMode: k } });
                    setFloatMenu(null);
                  }}
                >
                  <span className="md"><b>{title}</b><span>{desc}</span></span>
                  {permMode === k && <small><ZwIcon name="check" size={13} /></small>}
                </button>
              ))}
            </>
          )}

          {activeFloatMenu.kind === 'mdl' && (
            <>
              <h6>{t('director.modelMenuTitle')}{activeProviderObj?.name ? t('director.modelMenuCurrent', { name: activeProviderObj.name }) : ''}</h6>
              {availableLlmModels.length === 0 ? (
                <div className="u-p6-10 u-fs12 u-c3">
                  {t('director.noModel')}
                </div>
              ) : (
                <div className="zw-mdl-list">
                  {availableLlmModels.map((m) => {
                    const isCurrent = activeLlmBinding.modelId === m.id
                      && (!activeLlmBinding.providerId || !m.providerId || activeLlmBinding.providerId === m.providerId);
                    const isHovered = hoveredModel?.key === m.key;
                    const tInfo = getThoughtInfo(m.providerId, m.id);
                    const hasThoughtMenu = Boolean(tInfo?.supported && Array.isArray(tInfo.options) && tInfo.options.length > 0);
                    const curThoughtOpt = hasThoughtMenu && isCurrent
                      ? tInfo.options.find((o) => o.value === (activeLlmBinding.thoughtLevel || tInfo.currentValue))
                      : null;
                    return (
                      <button
                        key={m.key}
                        type="button"
                        className={`zw-mdl-row${isCurrent ? ' hl' : ''}${isHovered ? ' is-hovered' : ''}`}
                        onMouseEnter={(e) => handleModelRowEnter(m, e)}
                        onFocus={(e) => handleModelRowEnter(m, e)}
                        onClick={() => {
                          const defaultThought = hasThoughtMenu
                            ? (isCurrent ? activeLlmBinding.thoughtLevel : (tInfo.currentValue || tInfo.options[0]?.value || ''))
                            : '';
                          selectLlmModelAndThought(m.providerId, m.id, defaultThought);
                          setFloatMenu(null);
                        }}
                      >
                        <span className="zw-mdl-row-name">
                          {m.id}
                        </span>
                        <span className="zw-mdl-row-meta">
                          {m.providerName && <span className="zw-mdl-provider-tag">{m.providerName}</span>}
                          {isCurrent && curThoughtOpt && <span>{curThoughtOpt.label || curThoughtOpt.value}</span>}
                          {!curThoughtOpt && tInfo?.fixedReasoning && <span>{t('director.deepReasoning')}</span>}
                          {isCurrent && <ZwIcon name="check" size={13} />}
                          {hasThoughtMenu && <ZwIcon name="chevron-right" size={12} />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {(() => {
                if (!hoveredModel?.id) return null;
                const hThought = getThoughtInfo(hoveredModel.providerId, hoveredModel.id);
                if (!hThought?.supported || !Array.isArray(hThought.options) || hThought.options.length === 0) {
                  return null;
                }
                const isHoverCurrent = activeLlmBinding.modelId === hoveredModel.id
                  && (!activeLlmBinding.providerId || !hoveredModel.providerId || activeLlmBinding.providerId === hoveredModel.providerId);
                const curVal = isHoverCurrent
                  ? (activeLlmBinding.thoughtLevel || hThought.currentValue || '')
                  : (hThought.currentValue || '');
                return (
                  <div
                    className={`zw-mdl-sub${hoveredModel.flipLeft ? ' flip-left' : ''}`}
                    style={{ top: hoveredModel.top }}
                  >
                    <div className="zw-mdl-sub-head">
                      {hThought.name || t('director.thinkingLevel')} · {hoveredModel.id}
                    </div>
                    {hThought.options.map((opt) => {
                      const isOn = isHoverCurrent && curVal === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          className={`zw-mdl-sub-opt${isOn ? ' is-on' : ''}`}
                          title={opt.description || opt.label || opt.value}
                          onClick={() => {
                            selectLlmModelAndThought(hoveredModel.providerId, hoveredModel.id, opt.value);
                            setFloatMenu(null);
                          }}
                        >
                          <span>{opt.label || opt.value}</span>
                          {isOn && <ZwIcon name="check" size={13} />}
                        </button>
                      );
                    })}
                  </div>
                );
              })()}

              <hr />
              <button
                type="button"
                onMouseEnter={() => setHoveredModel(null)}
                onClick={() => {
                  setFloatMenu(null);
                  onOpenSettings?.('model');
                }}
              >
                <span className="mi"><ZwIcon name="cpu" size={14} /></span>
                <span>{t('director.manageProviders')}</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* 流程输入参数抽屉弹窗 (C-07) */}
      {paramsPresence.mounted && (
        <div className="zw-ov" data-state={paramsPresence.state} onClick={() => setParamsOpen(false)}>
          <div className="zw-big" data-state={paramsPresence.state} style={{ height: 'auto', maxHeight: '85vh', width: 'min(720px, 92vw)' }} onClick={(e) => e.stopPropagation()}>
            <div className="zw-big-h">
              <ZwIcon name="sliders-horizontal" size={17} />
              <b>{t('director.sopInputsTitle', { n: sopInputList.length })}</b>
              <span>{sop?.meta?.name || t('director.noSopBound')}</span>
              <span className="sp" />
              <button type="button" className="zw-btn sm ghost" onClick={() => setParamsOpen(false)}>
                {t('director.collapse')}
              </button>
            </div>
            <div className="zw-big-b u-grid u-g14">
              {sopInputList.length === 0 ? (
                <div className="u-c3 u-fs13">
                  {t('director.sopNoParams')}
                </div>
              ) : (
                sopInputList.map((f) => (
                  <div key={f.key}>
                    <label className="u-block u-fs12 u-c3 u-mb5">
                      {f.label}
                      {f.required && <span style={{ color: 'var(--err)', marginLeft: 4 }}>{t('director.required')}</span>}
                    </label>
                    {f.type === 'select' && Array.isArray(f.options) ? (
                      <select
                        className="zw-sel"
                        value={inputs?.[f.key] ?? f.default ?? ''}
                        onChange={(e) => {
                          setParamsSavedTip(false);
                          onInputsChange?.({ ...inputs, [f.key]: e.target.value });
                        }}
                      >
                        {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
                      </select>
                    ) : f.type === 'textarea' ? (
                      <textarea
                        className="zw-ta"
                        value={inputs?.[f.key] ?? f.default ?? ''}
                        placeholder={f.placeholder || ''}
                        onChange={(e) => {
                          setParamsSavedTip(false);
                          onInputsChange?.({ ...inputs, [f.key]: e.target.value });
                        }}
                      />
                    ) : (
                      <input
                        type="text"
                        className="zw-inp"
                        value={inputs?.[f.key] ?? f.default ?? ''}
                        placeholder={f.placeholder || ''}
                        onChange={(e) => {
                          setParamsSavedTip(false);
                          onInputsChange?.({ ...inputs, [f.key]: e.target.value });
                        }}
                      />
                    )}
                  </div>
                ))
              )}

              <div className="u-flex u-ac u-wrap u-g10">
                <button
                  type="button"
                  className="zw-btn sm"
                  onClick={() => setParamsSavedTip(true)}
                >
                  {t('director.saveParams')}
                </button>
                {onStartRun && sop && (
                  <button
                    type="button"
                    className="zw-btn sm pri"
                    onClick={() => {
                      setParamsSavedTip(true);
                      setParamsOpen(false);
                      onStartRun('', sop, inputs);
                    }}
                  >
                    <ZwIcon name="play" size={13} />
                    <span>{t('director.startWorkflow')}</span>
                  </button>
                )}
                {callEstimate && (
                  <span className="u-fs12 u-c2" title={t('director.estimateTitle')}>
                    {callEstimate.summaryText}
                  </span>
                )}
              </div>
              <div style={{ fontSize: 'var(--fs-12)', color: paramsSavedTip ? 'var(--ok)' : 'var(--text-3)' }}>
                {paramsSavedTip ? t('director.paramsSaved') : t('director.paramsHint')}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* AI IDE 全产物真实预览与编辑弹窗 */}
      <ArtifactPreviewModal
        artifact={previewArtifact}
        onClose={() => setPreviewArtifact(null)}
        onApplyBlueprint={(bp) => onApplyBlueprint?.(bp)}
        onOpenExpertCanvas={() => onOpenCanvasSide?.('L')}
        onContinueWithEditedFile={(art) => {
          submitMessage(t('director.artifactEditedPrompt', { name: art.fileName }));
        }}
      />

      {/* 角色音色表：项目级 TTS 声线锁定 */}
      <VoiceCastPanel
        open={voiceCastOpen}
        project={activeProject}
        providers={appState?.providers || {}}
        onClose={() => setVoiceCastOpen(false)}
        onSaved={() => onRefreshProject?.()}
        onShowToast={onShowToast}
      />

      {/* 全屏拖入遮罩 (C-04) */}
      {dragPresence.mounted && (
        <div className="zw-dropov" data-state={dragPresence.state}>
          <div>
            <ZwIcon name="upload" size={28} />
            <b>{t('director.dropHint')}</b>
            <span>{t('director.dropHintSub')}</span>
          </div>
        </div>
      )}
    </section>
  );
}
