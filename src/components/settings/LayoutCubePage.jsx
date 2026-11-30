import React from 'react';
import { renderSwitch } from './settings-shared.jsx';

export default function LayoutCubePage({
  ideLayout,
  onSaveUiPrefs,
}) {
  return (
    <div>
      <h4>界面布局</h4>
      <div className="sub">对话居中为主舞台，需要时单侧滑出专家画布或无限画布（左右互斥展开）。</div>

      <div className="zw-lay">
        <button
          type="button"
          className="zw-lay-o on"
          onClick={() => onSaveUiPrefs?.({ ideLayout: { layoutMode: 'centered' } })}
        >
          <div className="zw-mini"><i className="g" /><i className="c" /><i className="g" /></div>
          <b>对话居中 · 单侧互斥滑出</b>
          <span>默认居中专注对话；操作专家工作流或无限画布时单侧展开约 46% 宽度，保持视野整洁。</span>
        </button>
      </div>

      <div className="zw-srow">
        <div className="l">
          <b>画布自动滑出</b>
          <span>Agent 写入或运行画布节点时自动展开对应一侧</span>
        </div>
        <div className="r">
          {renderSwitch(ideLayout.autoSlideCanvas !== false, (v) => onSaveUiPrefs?.({ ideLayout: { autoSlideCanvas: v } }))}
        </div>
      </div>
    </div>
  );
}
