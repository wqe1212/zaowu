import React from 'react';
import MarkdownMessageView from './MarkdownMessageView.jsx';
import { sanitizeUiText } from '../utils/markdown-sanitize.js';

/**
 * 流式正文独立渲染组件：与历史消息树物理隔离。
 * 通过 streaming 启用块级增量 Markdown 解析与未闭合语法防抖。
 */
function LiveTextBubble({ text, streaming = true, showCaret = false, artifactsByName, onOpenArtifact }) {
  const clean = sanitizeUiText(text || '');
  if (!clean.trim()) return null;
  return (
    <div className="zw-reply zw-live-reply">
      <MarkdownMessageView
        text={clean}
        streaming={streaming}
        showCaret={showCaret}
        artifactsByName={artifactsByName}
        onOpenArtifact={onOpenArtifact}
      />
    </div>
  );
}

export default React.memo(LiveTextBubble);
