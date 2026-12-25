import React, { useState, useEffect, useRef, useMemo } from 'react';
import { ZwIcon } from '../Icons.jsx';
import { shouldTranslateThinkingText } from '../../../shared/director-ui-helpers.cjs';

function extractSummaryPreview(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return '';
  const lines = s.split(/\r?\n/).map((ln) => ln.trim()).filter(Boolean);
  if (lines.length === 0) return '';
  const tail = lines[lines.length - 1];
  const clean = tail.replace(/\s+/g, ' ');
  return clean.length > 64 ? `…${clean.slice(-63)}` : clean;
}

function formatThoughtDuration(durationMs, isEn) {
  const n = Number(durationMs);
  if (!Number.isFinite(n) || n < 500) return '';
  const sec = Math.max(1, Math.round(n / 1000));
  if (sec < 60) return isEn ? `${sec}s` : `${sec}s`;
  const m = Math.floor(sec / 60);
  const r = sec % 60;
  return `${m}m${String(r).padStart(2, '0')}s`;
}

/**
 * 极简无边框单行思考折叠条（1:1 对标 Codex / Claude）：
 * - 流式进行中（activeStreaming === true）：自动展开并 60fps 实时流式展示完整思考内容
 *   （内部自动贴底跟随，用户主动上滚则停；绝不用死高度截断内容）；
 * - 思考结束后按 thinkingDisplay 呈现：
 *   - 'expanded'：默认全展开；
 *   - 'summary'：收拢为标题 + 清晰尾句预览行，点击平滑展开全文；
 *   - 'collapsed'：收拢为 `已思考 Xs · N 字`，点击经 grid-template-rows: 0fr -> 1fr 180ms 丝滑展开全文；
 * - 响应用户在设置中动态切换 thinkingDisplay；
 * - 支持 initialExpanded / onExpandedChange 跨流式 -> 完成态保持用户展开状态（零塌陷）；
 * - 翻译包查询推迟至非流式态，杜绝流式途中发 IPC。
 */
function ThinkingFold({
  text,
  activeStreaming = false,
  defaultExpanded = false,
  thinkingDisplay,
  durationMs = 0,
  initialExpanded,
  onExpandedChange,
  language = 'zh-CN',
  translateThinkingToZh = true,
  t: tProp,
}) {
  const isEn = String(language || '').toLowerCase().startsWith('en');
  const resolvedMode = thinkingDisplay || (defaultExpanded ? 'expanded' : 'collapsed');

  const t = typeof tProp === 'function' ? tProp : (k, vars) => {
    if (k === 'thinking.title') return isEn ? 'Thought' : '已思考';
    if (k === 'thinking.streaming') return isEn ? 'Thinking…' : '思考中…';
    if (k === 'thinking.chars') return isEn ? `${vars?.count ?? 0} chars` : `${vars?.count ?? 0} 字`;
    if (k === 'thinking.translating') return isEn ? 'Translating…' : '翻译中…';
    if (k === 'thinking.showOriginal') return isEn ? 'Original' : '原文';
    if (k === 'thinking.showTranslated') return isEn ? 'Translated' : '译文';
    if (k === 'thinking.downloadPack') return isEn ? 'Download pack (36MB)' : '下载翻译包 (36MB)';
    if (k === 'thinking.downloadingPack') return isEn ? `Downloading ${vars?.percent ?? 0}%…` : `下载中 ${vars?.percent ?? 0}%…`;
    return k;
  };

  const computeInitialOpen = () => {
    if (typeof initialExpanded === 'boolean') return initialExpanded;
    if (activeStreaming) return true;
    return resolvedMode === 'expanded';
  };

  const [expanded, setExpanded] = useState(computeInitialOpen);
  const userToggledRef = useRef(typeof initialExpanded === 'boolean');
  const prevStreamingRef = useRef(activeStreaming);
  const prevModeRef = useRef(resolvedMode);

  const [translatedText, setTranslatedText] = useState('');
  const [translating, setTranslating] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [needsDownload, setNeedsDownload] = useState(false);
  const [packState, setPackState] = useState({ status: 'not_downloaded', percent: 0 });
  const [retryTrigger, setRetryTrigger] = useState(0);

  const preRef = useRef(null);
  const stickBottomRef = useRef(true);
  const translatedSourceRef = useRef('');
  const inFlightTextRef = useRef('');
  const activeReqIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 流式开始自动展开；流式结束若用户未显式固定，按 thinkingDisplay 柔和切换
  useEffect(() => {
    const wasStreaming = prevStreamingRef.current;
    prevStreamingRef.current = activeStreaming;

    if (!wasStreaming && activeStreaming) {
      if (!userToggledRef.current) {
        stickBottomRef.current = true;
        setExpanded(true);
      }
      return;
    }
    if (wasStreaming && !activeStreaming && !userToggledRef.current) {
      setExpanded(resolvedMode === 'expanded');
    }
  }, [activeStreaming, resolvedMode]);

  // 响应用户在设置中动态切换 thinkingDisplay
  useEffect(() => {
    if (prevModeRef.current === resolvedMode) return;
    prevModeRef.current = resolvedMode;
    userToggledRef.current = false;
    if (!activeStreaming) {
      setExpanded(resolvedMode === 'expanded');
    }
  }, [resolvedMode, activeStreaming]);

  // 流式展开期间自动贴底跟随（用户主动上滚则停，绝不抢手）
  useEffect(() => {
    if (!activeStreaming || !expanded || !stickBottomRef.current) return;
    const el = preRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [text, activeStreaming, expanded]);

  // 仅在非流式态探测与订阅离线翻译包，避免流式期间发 IPC
  useEffect(() => {
    if (activeStreaming) return undefined;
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
  }, [activeStreaming]);

  // 仅在思考完成且展开时触发离线翻译
  const shouldAutoTranslate = Boolean(
    !activeStreaming
    && expanded
    && language === 'zh-CN'
    && translateThinkingToZh
    && text
    && shouldTranslateThinkingText(text),
  );

  useEffect(() => {
    if (!shouldAutoTranslate) return undefined;
    if (translatedSourceRef.current === text && translatedText) return undefined;

    const translateApi = typeof window !== 'undefined' ? window.zaowuAPI?.translateThinking : null;
    if (typeof translateApi !== 'function') return undefined;
    if (inFlightTextRef.current === text) return undefined;

    const reqId = ++activeReqIdRef.current;
    inFlightTextRef.current = text;
    setTranslating(true);
    Promise.resolve(translateApi({ text }))
      .then((res) => {
        if (!mountedRef.current || reqId !== activeReqIdRef.current) return;
        if (res?.ok && res.translatedText) {
          translatedSourceRef.current = text;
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
        if (inFlightTextRef.current === text) inFlightTextRef.current = '';
        if (mountedRef.current && reqId === activeReqIdRef.current) {
          setTranslating(false);
        }
      });

    return undefined;
  }, [shouldAutoTranslate, text, translatedText, retryTrigger]);

  const canUseTranslation = Boolean(
    language === 'zh-CN'
    && translateThinkingToZh
    && translatedText
    && !showOriginal,
  );
  const displayText = canUseTranslation ? translatedText : (text || '');
  const summaryPreview = useMemo(
    () => (displayText ? extractSummaryPreview(displayText) : ''),
    [displayText],
  );

  if (!text) return null;

  const durationText = !activeStreaming ? formatThoughtDuration(durationMs, isEn) : '';
  const lineLabel = activeStreaming
    ? t('thinking.streaming')
    : (durationText
      ? (isEn ? `Thought for ${durationText}` : `已思考 ${durationText}`)
      : (isEn ? 'Thought' : '已思考'));

  const showSummaryLine = Boolean(
    !expanded
    && summaryPreview
    && (activeStreaming || resolvedMode === 'summary'),
  );

  const handleToggle = () => {
    userToggledRef.current = true;
    setExpanded((prev) => {
      const next = !prev;
      if (next) stickBottomRef.current = true;
      onExpandedChange?.(next);
      return next;
    });
  };

  const handlePreScroll = (e) => {
    const el = e.currentTarget;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickBottomRef.current = dist <= 24;
  };

  return (
    <div className={`zw-tl-think zw-fold-plain${expanded ? ' is-open' : ''}${activeStreaming ? ' is-streaming' : ''}`}>
      <div className="zw-tl-think-head">
        <button
          type="button"
          className="zw-tl-think-sum zw-fold-line"
          aria-expanded={expanded}
          onClick={handleToggle}
        >
          <span className={`zw-chev${expanded ? ' is-open' : ''}`}>
            <ZwIcon name="chevron-right" size={12} />
          </span>
          <span className={`zw-think-label${activeStreaming ? ' is-streaming' : ''}`}>{lineLabel}</span>
          <span className="fold-meta zw-tabular">
            {translating
              ? t('thinking.translating')
              : (activeStreaming
                ? t('thinking.chars', { count: displayText.length })
                : `· ${t('thinking.chars', { count: displayText.length })}`)}
          </span>
          {showSummaryLine && (
            <span className="fold-preview">{summaryPreview}</span>
          )}
        </button>

        {expanded && language === 'zh-CN' && translateThinkingToZh && !translatedText && needsDownload && (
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

        {expanded && language === 'zh-CN' && translateThinkingToZh && translatedText && (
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

      <div className={`zw-fold-grid${expanded ? ' is-open' : ''}`} aria-hidden={!expanded}>
        <div className="zw-fold-grid-inner">
          <div className="zw-tl-think-body zw-fold-branch">
            <pre
              ref={preRef}
              onScroll={handlePreScroll}
              className={`zw-ide-thk-pre${activeStreaming ? ' is-streaming' : ''}`}
              data-testid="thinking-body-pre"
            >
              {displayText}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}

export default React.memo(ThinkingFold);
