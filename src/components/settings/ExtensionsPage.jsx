import React from 'react';
import { ZwIcon } from '../Icons.jsx';
import { renderSwitch } from './settings-shared.jsx';

export default function ExtensionsPage({
  appState,
  onStateChange,
  onRefreshState,
  onShowToast,
  onAskAgentCreateExt,
  onClose,
}) {
  const extList = appState?.extensions || [];

  return (
    <div>
      <h3>热扩展</h3>
      <div className="sub">
        已挂载本机热扩展插件（{extList.length}）· 由你或造物 Agent 创建，软件版本升级不丢失。目录：
        <span className="zw-code">{appState?.extensionsDir || 'userData/extensions'}</span>
      </div>

      <div className="zw-inline u-mb10">
        <button
          type="button"
          className="zw-btn sm"
          onClick={async () => {
            const res = await window.zaowuAPI?.pickAndInstallExtension?.();
            if (res && !res.canceled) {
              if (res.state) onStateChange?.(res.state);
              else onRefreshState?.();
              onShowToast?.(`已安装扩展「${res.manifest?.name || res.id}」`, 'ok');
            }
          }}
        >
          <ZwIcon name="upload" size={13} />
          <span>从文件安装</span>
        </button>
        <button
          type="button"
          className="zw-btn sm"
          onClick={() => {
            onClose?.();
            onAskAgentCreateExt?.('帮我给造物创建一个实用的热扩展积木卡片（例如片场进度倒计时小工具），并安装启用。');
          }}
        >
          <ZwIcon name="zw-agent" size={13} />
          <span>让 Agent 创建扩展</span>
        </button>
      </div>

      {extList.length === 0 ? (
        <div className="zw-empty-n">
          暂无热扩展插件。你可以在造物 Agent 中说「帮我给造物加一个自定义积木卡片/新资料插件」立即生成。
        </div>
      ) : (
        extList.map((ext) => (
          <div key={ext.id} className="zw-ext">
            <span className="ei"><ZwIcon name="puzzle" size={16} /></span>
            <div>
              <b>
                {ext.name}
                <span className="zw-badge">{ext.type}</span>
                <span className={`zw-badge ${ext.enabled ? 'ok' : ''}`}>{ext.enabled ? '已启用' : '已停用'}</span>
              </b>
              <small>{ext.description || ext.error || ext.id}</small>
            </div>
            <div className="zw-inline">
              {renderSwitch(ext.enabled, async () => {
                await window.zaowuAPI.toggleExtension({ id: ext.id, enabled: !ext.enabled });
                onRefreshState?.();
              })}
              <button
                type="button"
                className="zw-btn sm ghost danger"
                onClick={async () => {
                  await window.zaowuAPI.removeExtension({ id: ext.id });
                  onRefreshState?.();
                }}
              >
                卸载
              </button>
            </div>
          </div>
        ))
      )}
    </div>
  );
}
