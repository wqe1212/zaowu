import React from 'react';
import { SHORTCUTS_LIST } from './settings-shared.jsx';

export default function ShortcutsPage() {
  return (
    <div>
      <h3>快捷键</h3>
      <div className="sub">命令面板里可以搜索全部命令、项目、对话与 SOP。</div>
      {SHORTCUTS_LIST.map(([name, keyText]) => (
        <div key={name} className="zw-srow">
          <div className="l"><b>{name}</b></div>
          <div className="r"><span className="zw-kbd">{keyText}</span></div>
        </div>
      ))}
    </div>
  );
}
