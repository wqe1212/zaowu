import React, { useState, useRef, useEffect } from 'react';
import { ZwIcon } from './Icons.jsx';
import { ZwPopover } from './ui/index.js';
import { useI18n } from '../hooks/useI18n.js';
import {
  buildSanitizedDiagnosticsReport,
  copyDiagnosticsText,
  detectFeedbackPlatform,
  openFeedbackIssue,
  resolveAppVersion,
} from '../utils/diagnostics.js';

export default function FeedbackTrigger({
  appState = null,
  area = 'general',
  errorText = '',
  language = 'zh-CN',
  variant = 'topbar',
  onShowToast,
  className = '',
}) {
  const { t } = useI18n(language);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef(null);

  useEffect(() => () => {
    if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
  }, []);

  const version = resolveAppVersion(appState);
  const platform = detectFeedbackPlatform();

  const handleOpenIssue = async (kind) => {
    setOpen(false);
    const res = await openFeedbackIssue({ appState, area, errorText, kind });
    if (res.ok) {
      onShowToast?.(t('feedback.openedToast'), 'ok');
    } else {
      onShowToast?.(t('feedback.openFailToast'), 'warn');
    }
  };

  const handleCopyDiag = async () => {
    const diag = buildSanitizedDiagnosticsReport({ appState, area, errorText });
    const ok = await copyDiagnosticsText(diag);
    if (ok) {
      setCopied(true);
      onShowToast?.(t('feedback.copiedToast'), 'ok');
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
      resetTimerRef.current = setTimeout(() => setCopied(false), 1800);
    } else {
      onShowToast?.(t('feedback.copyFailToast'), 'err');
    }
  };

  const triggerNode = variant === 'sidebar-foot' ? (
    <button
      type="button"
      className={`zw-sb-feedback-btn ${className}`.trim()}
      data-testid="feedback-trigger-sidebar"
      title={t('feedback.tooltip')}
      aria-label={t('sidebar.feedback')}
    >
      <ZwIcon name="message-square-plus" size={14} />
      <span className="txt">{t('sidebar.feedback')}</span>
      <ZwIcon name="external-link" size={12} className="zw-sb-feedback-ext" />
    </button>
  ) : (
    <button
      type="button"
      className={`zw-ib zw-fb-icon-btn ${className}`.trim()}
      data-testid={variant === 'rail' ? 'feedback-trigger-rail' : 'feedback-trigger-topbar'}
      title={t('feedback.tooltip')}
      aria-label={t('sidebar.feedback')}
    >
      <ZwIcon name="message-square-plus" size={variant === 'rail' ? 17 : 15} />
    </button>
  );

  const side = variant === 'topbar' ? 'bottom' : (variant === 'rail' ? 'right' : 'top');
  const align = variant === 'topbar' ? 'end' : (variant === 'rail' ? 'end' : 'start');

  return (
    <ZwPopover
      open={open}
      onOpenChange={setOpen}
      trigger={triggerNode}
      side={side}
      align={align}
      sideOffset={8}
      className="zw-popover-menu zw-fb-popover"
    >
      <div className="zw-fb-head">
        <b>{t('feedback.title')}</b>
        <span>{t('feedback.subtitle')}</span>
      </div>

      <div className="zw-fb-list">
        <button
          type="button"
          className="zw-fb-item"
          data-testid="feedback-action-bug"
          onClick={() => handleOpenIssue('bug')}
        >
          <span className="zw-fb-item-ic">
            <ZwIcon name="triangle-alert" size={14} />
          </span>
          <span className="zw-fb-item-txt">
            <b>{t('feedback.reportBug')}</b>
            <span>{t('feedback.reportBugDesc')}</span>
          </span>
          <ZwIcon name="external-link" size={12} className="zw-fb-item-ext" />
        </button>

        <button
          type="button"
          className="zw-fb-item"
          data-testid="feedback-action-feature"
          onClick={() => handleOpenIssue('feature')}
        >
          <span className="zw-fb-item-ic">
            <ZwIcon name="sparkles" size={14} />
          </span>
          <span className="zw-fb-item-txt">
            <b>{t('feedback.featureReq')}</b>
            <span>{t('feedback.featureReqDesc')}</span>
          </span>
          <ZwIcon name="external-link" size={12} className="zw-fb-item-ext" />
        </button>

        <button
          type="button"
          className="zw-fb-item"
          data-testid="feedback-action-copy"
          onClick={handleCopyDiag}
        >
          <span className="zw-fb-item-ic">
            <ZwIcon name={copied ? 'check' : 'copy'} size={14} />
          </span>
          <span className="zw-fb-item-txt">
            <b>{copied ? t('feedback.copyDiagCopied') : t('feedback.copyDiag')}</b>
            <span>{t('feedback.copyDiagDesc')}</span>
          </span>
        </button>
      </div>

      <div className="zw-fb-foot zw-mono">
        {t('feedback.metaLine', { version, platform })}
      </div>
    </ZwPopover>
  );
}
