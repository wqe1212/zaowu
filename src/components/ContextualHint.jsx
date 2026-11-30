import React from 'react';
import { ZwIcon } from './Icons.jsx';

export default function ContextualHint({
  hintKey,
  text,
  tone = 'normal',
  actionLabel,
  onAction,
  secondaryLabel,
  onSecondaryAction,
  uiPrefs,
  onDismiss,
  onMuteAll,
}) {
  if (!hintKey || !text) return null;
  if (tone !== 'err' && uiPrefs?.muteHints) return null;
  if (tone !== 'err' && (uiPrefs?.dismissedHints || []).includes(hintKey)) return null;

  return (
    <div className={`zw-ctx-hint${tone === 'err' ? ' err' : ''}`} role="status">
      <ZwIcon name={tone === 'err' ? 'triangle-alert' : 'sparkles'} size={14} />
      <span className="zw-ctx-hint-txt">{text}</span>
      {actionLabel && onAction && (
        <button type="button" className="zw-btn sm" onClick={onAction}>
          {actionLabel}
        </button>
      )}
      {secondaryLabel && onSecondaryAction && (
        <button type="button" className="zw-btn sm pri" onClick={onSecondaryAction}>
          {secondaryLabel}
        </button>
      )}
      {tone !== 'err' && onMuteAll && (
        <button type="button" className="zw-btn sm ghost" onClick={onMuteAll}>
          不再提示
        </button>
      )}
      {tone !== 'err' && onDismiss && (
        <button type="button" className="zw-ib" onClick={() => onDismiss(hintKey)} title="关闭此条提示">
          <ZwIcon name="x" size={12} />
        </button>
      )}
    </div>
  );
}
