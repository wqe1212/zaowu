import React from 'react';
import { ZwIcon } from './Icons.jsx';

export default function CubeWidgetCard({
  item,
  extensions,
  sidebarTodos,
  themeMode,
  runRecordsCount,
  onOpenForm,
  onOpenRightCanvas,
  onToggleTheme,
  onOpenRuns,
  onMountFiles,
}) {
  const atomId = item.atomId || item.id;
  const extWidgets = (extensions || []).filter((e) => e.enabled && e.type === 'magic_widget');
  const customExt = extWidgets.find((e) => `ext:${e.id}` === atomId);

  if (customExt) {
    return (
      <div className="zw-cube-card">
        <div className="zw-cube-card-h">
          <ZwIcon name="puzzle" size={13} />
          <b>{customExt.name}</b>
        </div>
        <div className="u-fs12 u-c2">
          {customExt.description || '已挂载自定义热扩展小组件'}
        </div>
      </div>
    );
  }
  if (atomId === 'atom_review_inbox') {
    return (
      <div className="zw-cube-card">
        <div className="zw-cube-card-h">
          <ZwIcon name="inbox" size={13} />
          <b>审批待办箱 ({sidebarTodos.length})</b>
          <button type="button" className="zw-btn sm ghost" onClick={onOpenForm}>打开</button>
        </div>
        <div className="u-fs12 u-c3">
          {sidebarTodos[0]?.title || '当前暂无待处理工单'}
        </div>
      </div>
    );
  }
  if (atomId === 'atom_mini_3d') {
    return (
      <div className="zw-cube-card">
        <div className="zw-cube-card-h">
          <ZwIcon name="box" size={13} />
          <b>3D 导演台快捷入口</b>
          <button type="button" className="zw-btn sm ghost" onClick={onOpenRightCanvas}>进入</button>
        </div>
      </div>
    );
  }
  if (atomId === 'atom_theme_bar') {
    return (
      <div className="zw-cube-card">
        <div className="zw-cube-card-h">
          <ZwIcon name="palette" size={13} />
          <b>昼夜外观</b>
          <button type="button" className="zw-btn sm ghost" onClick={onToggleTheme}>
            {themeMode === 'dark' ? '切浅色' : '切暗夜'}
          </button>
        </div>
      </div>
    );
  }
  if (atomId === 'atom_theater') {
    return (
      <div className="zw-cube-card">
        <div className="zw-cube-card-h">
          <ZwIcon name="film" size={13} />
          <b>最近成片 ({runRecordsCount})</b>
          <button type="button" className="zw-btn sm ghost" onClick={onOpenRuns}>查看</button>
        </div>
      </div>
    );
  }
  if (atomId === 'atom_context_drop') {
    return (
      <div className="zw-cube-card">
        <div className="zw-cube-card-h">
          <ZwIcon name="folder-open" size={13} />
          <b>资料直投快捷盒</b>
          <button type="button" className="zw-btn sm ghost" onClick={onMountFiles}>挂载文件</button>
        </div>
      </div>
    );
  }
  return (
    <div className="zw-cube-card">
      <div className="zw-cube-card-h">
        <ZwIcon name="file-text" size={13} />
        <b>{item.title}</b>
      </div>
      <div className="u-fs12 u-c3">已在工作区启用</div>
    </div>
  );
}
