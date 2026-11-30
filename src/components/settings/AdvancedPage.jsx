import React, { useState } from 'react';
import { ZwIcon } from '../Icons.jsx';
import { renderSwitch } from './settings-shared.jsx';

export default function AdvancedPage({
  appState,
  agentPrefs,
  onStateChange,
  onSaveUiPrefs,
  onShowToast,
}) {
  const [resetArm, setResetArm] = useState(false);
  const [advNote, setAdvNote] = useState('');

  return (
    <div>
      <h3>高级</h3>
      <div className="sub">面向开发者与实验功能，默认关闭。</div>

      <div className="zw-srow">
        <div className="l">
          <b>开发者源码直改模式</b>
          <span>允许造物 Agent 改写下面指定的源码仓；默认仅修改热扩展沙盒区</span>
        </div>
        <div className="r">
          {renderSwitch(Boolean(agentPrefs.devSourceMode), (v) => onSaveUiPrefs?.({ agentPrefs: { devSourceMode: v } }))}
        </div>
      </div>

      <div className="zw-fld" style={{ padding: '10px 0 12px', borderBottom: '1px solid var(--line)' }}>
        <label>造物源码仓库根目录</label>
        <div className="zw-inline">
          <input
            type="text"
            readOnly
            className="zw-inp zw-mono"
            value={agentPrefs.sourceRepoDir || ''}
            placeholder="请选择本地造物仓库源码路径..."
          />
          <button
            type="button"
            className="zw-btn sm"
            onClick={async () => {
              if (!agentPrefs.devSourceMode) {
                setAdvNote('先开启开发者源码直改模式');
                onShowToast?.('先开启开发者源码直改模式', 'info');
                return;
              }
              const res = await window.zaowuAPI?.pickDir?.('选择造物源码仓库根目录');
              if (res && !res.canceled && res.path) {
                await onSaveUiPrefs?.({ agentPrefs: { sourceRepoDir: res.path } });
                setAdvNote(`已锁定开发者直改目录：${res.path}`);
              }
            }}
          >
            <ZwIcon name="folder" size={13} />
            <span>选目录</span>
          </button>
        </div>
      </div>

      <div className="zw-srow">
        <div className="l">
          <b>DeepSeek Router-Worker 轻量双层路由 <span className="zw-badge u-ml6">实验</span></b>
          <span>同「造物 Agent」页开关</span>
        </div>
        <div className="r">
          {renderSwitch(agentPrefs.useRouterWorker !== false, (v) => onSaveUiPrefs?.({ agentPrefs: { useRouterWorker: v } }))}
        </div>
      </div>

      <div className="zw-srow">
        <div className="l">
          <b>数据目录</b>
          <span>{appState?.userDataDir || 'userData/'}（含 workflows、outputs、infinite-boards、projects、sessions、extensions）</span>
        </div>
        <div className="r">
          <button
            type="button"
            className="zw-btn sm"
            onClick={() => window.zaowuAPI?.openDataDir?.()}
          >
            <ZwIcon name="folder-open" size={13} />
            <span>打开目录</span>
          </button>
        </div>
      </div>

      <div className="zw-srow">
        <div className="l">
          <b>重置所有设置</b>
          <span>恢复默认外观、布局与 Agent 偏好；不会删除项目、会话与 SOP</span>
        </div>
        <div className="r">
          <button
            type="button"
            className="zw-btn sm danger"
            onClick={async () => {
              if (!resetArm) {
                setResetArm(true);
                setAdvNote('请再点一次确认重置全部界面与偏好设置（不会删除项目与 SOP）');
                return;
              }
              setResetArm(false);
              const next = await window.zaowuAPI?.resetUiPrefs?.();
              if (next) onStateChange?.(next);
              setAdvNote('已将界面与偏好设置恢复默认值（项目、会话与 SOP 均完整保留）');
              onShowToast?.('已重置全部设置（项目与 SOP 已保留）', 'ok');
            }}
          >
            {resetArm ? '再点一次确认' : '重置'}
          </button>
        </div>
      </div>

      {advNote && (
        <div className="zw-kv u-mt10">
          <span className="zw-badge acc">提示</span>
          <span>{advNote}</span>
        </div>
      )}
    </div>
  );
}
