import React, { useEffect, useState } from 'react';
import { ZwIcon } from '../Icons.jsx';

/**
 * 唯一克制的单焦点运行指示行（对标 Claude / Codex）。
 * 保留 zw-live-footer / zw-live-dot 类名契约，但去掉厚重胶囊框与灰底，
 * 合并重试等待提示与 tool_delta 参数生成活跃状态，避免屏幕同时 5 处转圈走表。
 */
export function LiveElapsedTimer({ startedAt, active }) {
  const [elapsedSec, setElapsedSec] = useState(0);
  const startRef = React.useRef(0);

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

function LiveStatusFooter({ label, startedAt, active }) {
  return (
    <div className="zw-live-footer" role="status" aria-live="polite">
      <span className="zw-live-dot" aria-hidden="true" />
      <span className="zw-live-text">{label}</span>
      <LiveElapsedTimer startedAt={startedAt} active={active} />
    </div>
  );
}

/**
 * 统一低对比度单行内联提示（无框、克制图标 + 短句 + 文字链接）。
 */
export function InlineHintRow({ icon = 'info', text, actionLabel, onAction }) {
  return (
    <div className="zw-hint-inline" role="status">
      <ZwIcon name={icon} size={13} />
      <span>{text}</span>
      {actionLabel && onAction && (
        <button type="button" onClick={onAction}>{actionLabel}</button>
      )}
    </div>
  );
}

export default React.memo(LiveStatusFooter);
