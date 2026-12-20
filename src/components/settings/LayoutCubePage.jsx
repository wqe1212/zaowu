import React from 'react';
import { renderSwitch } from './settings-shared.jsx';

export default function LayoutCubePage({
  ideLayout,
  language = 'zh-CN',
  onSaveUiPrefs,
}) {
  const isEn = language === 'en-US';
  return (
    <div>
      <h4>{isEn ? 'Workspace Layout' : '布局偏好'}</h4>
      <div className="zw-srow">
        <div className="l">
          <b>{isEn ? 'Centered chat with side canvas' : '对话居中 · 单侧互斥滑出'}</b>
          <span>{isEn ? 'Keep chat centered and slide out one canvas side on demand.' : '默认专注对话，需要时展开专家工作流或无限画布。'}</span>
        </div>
        <div className="r">
          <button
            type="button"
            className="zw-btn sm"
            onClick={() => onSaveUiPrefs?.({ ideLayout: { layoutMode: 'centered' } })}
          >
            {isEn ? 'Default layout' : '设为默认'}
          </button>
        </div>
      </div>

      <div className="zw-srow">
        <div className="l">
          <b>{isEn ? 'Auto-slide canvas' : '画布自动滑出'}</b>
          <span>{isEn ? 'Open the matching canvas automatically when the agent updates nodes.' : 'Agent 写入或运行画布节点时自动展开对应一侧'}</span>
        </div>
        <div className="r">
          {renderSwitch(ideLayout?.autoSlideCanvas !== false, (v) => onSaveUiPrefs?.({ ideLayout: { autoSlideCanvas: v } }))}
        </div>
      </div>
    </div>
  );
}
