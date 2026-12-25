import React, { useState, useEffect, useRef } from 'react';
import { ZwIcon } from '../Icons.jsx';
import { shouldTranslateThinkingText } from '../../../shared/director-ui-helpers.cjs';

/**
 * 极简无边框单行思考折叠条（对标 Claude / Codex）：
 * - React.memo 隔离，流式期间关闭高频自动翻译 IPC（避免抢主线程与文字跳变）；
 * - 思考结束或用户展开/点按后才按需调用本地离线翻译；
 * - 保留 thinking-pack-download-btn / thinking-lang-toggle / thinking-body-pre data-testid。
 */
function ThinkingFold({
  text,
  activeStreaming = false,
  defaultExpanded = false,
  language = 'zh-CN',
  translateThinkingToZh = true,
  t: tProp,
}) {
  const t = typeof tProp === 'function' ? tProp : (k, vars) => {
    if (k === 'thinking.title') return '已思考';
    if (k === 'thinking.streaming') return '思考中…';
    if (k === 'thinking.chars') return `${vars?.count ?? 0} 字`;
    if (k === 'thinking.translating') return '翻译中…';
    if (k === 'thinking.showOriginal') return '原文';
    if (k === 'thinking.showTranslated') return '译文';
    if (k === 'thinking.downloadPack') return '下载翻译包 (36MB)';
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
  const inFlightTextRef = useRef('');
  const activeReqIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!expanded && activeStreaming) return undefined;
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
  }, [expanded, activeStreaming]);

  // 仅在思考完成且展开（或默认已启用且非流式活跃）时触发离线翻译，避免流式期间每 2s 抢主线程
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

  if (!text) return null;

  const canUseTranslation = Boolean(
    language === 'zh-CN'
    && translateThinkingToZh
    && translatedText
    && !showOriginal,
  );
  const displayText = canUseTranslation ? translatedText : text;
  const lineLabel = activeStreaming
    ? t('thinking.streaming')
    : (language === 'en-US' ? 'Thought' : '已思考');

  return (
    <div className={`zw-tl-think zw-fold-plain${expanded ? ' is-open' : ''}`}>
      <div className="zw-tl-think-head">
        <button
          type="button"
          className="zw-tl-think-sum zw-fold-line"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <span className={`zw-chev${expanded ? ' is-open' : ''}`}>
            <ZwIcon name="chevron-right" size={12} />
          </span>
          <span className={`zw-think-label${activeStreaming ? ' is-streaming' : ''}`}>{lineLabel}</span>
          {!activeStreaming && (
            <span className="fold-meta">
              {translating ? t('thinking.translating') : t('thinking.chars', { count: displayText.length })}
            </span>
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
      {expanded && (
        <div className="zw-tl-think-body zw-fold-branch">
          <pre className="zw-ide-thk-pre" data-testid="thinking-body-pre">{displayText}</pre>
        </div>
      )}
    </div>
  );
}

export default React.memo(ThinkingFold);
