import React, { useEffect, useId, useRef } from 'react';
import { ZwIcon } from './Icons.jsx';
import { usePresence } from '../hooks/usePresence.js';

export default function ConfirmDialog({
  open = false,
  title = '请确认操作',
  message = '',
  detail = '',
  confirmLabel = '确认',
  cancelLabel = '取消',
  tone = 'primary',
  onConfirm,
  onCancel,
}) {
  const { mounted, state } = usePresence(open, 170);
  const cancelBtnRef = useRef(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    if (!open) return undefined;
    const raf = requestAnimationFrame(() => {
      cancelBtnRef.current?.focus?.();
    });
    const handleKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        onCancel?.();
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', handleKey, true);
    };
  }, [open, onCancel]);

  if (!mounted) return null;

  const iconName = tone === 'danger'
    ? 'triangle-alert'
    : tone === 'warn'
      ? 'shield-alert'
      : 'circle-check';

  const confirmClass = tone === 'danger'
    ? 'zw-btn danger-solid'
    : tone === 'warn'
      ? 'zw-btn warn-solid'
      : 'zw-btn pri';

  return (
    <div
      className="zw-ov is-top"
      data-state={state}
      role="presentation"
      onClick={() => onCancel?.()}
    >
      <div
        className="zw-confirm"
        data-state={state}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={message ? descId : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="zw-confirm-h">
          <span className={`zw-confirm-ic${tone === 'danger' ? ' is-danger' : tone === 'warn' ? ' is-warn' : ''}`}>
            <ZwIcon name={iconName} size={18} />
          </span>
          <div className="u-minw0 u-f1">
            <h3 id={titleId} className="zw-confirm-title">{title}</h3>
            {message && <p id={descId} className="zw-confirm-msg">{message}</p>}
          </div>
        </div>

        {detail && <div className="zw-confirm-detail">{detail}</div>}

        <div className="zw-confirm-f">
          <button
            ref={cancelBtnRef}
            type="button"
            className="zw-btn ghost"
            onClick={() => onCancel?.()}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={confirmClass}
            onClick={() => onConfirm?.()}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
