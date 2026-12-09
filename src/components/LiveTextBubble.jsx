import React from 'react';
import MarkdownMessageView from './MarkdownMessageView.jsx';
import { sanitizeUiText } from '../utils/markdown-sanitize.js';

/**
 * 流式正文独立渲染组件：与历史消息树物理隔离。
 * 父级 useAgentTurn 已按 requestAnimationFrame 合帧提交 liveText；
 * 这里再做 memo，避免历史消息重渲染时连带重绘流式正文。
 */
function LiveTextBubble({ text }) {
  const clean = sanitizeUiText(text || '');
  if (!clean.trim()) return null;
  return (
    <div className="zw-reply zw-live-reply">
      <MarkdownMessageView text={clean} />
    </div>
  );
}

export default React.memo(LiveTextBubble);
