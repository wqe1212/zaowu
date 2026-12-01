import React, { useEffect, useState } from 'react';
import { ZwIcon } from '../Icons.jsx';
import { BrandLockup, BrandTile } from '../BrandMark.jsx';

export default function AboutGiftPage({ appState, onStateChange }) {
  const [giftInput, setGiftInput] = useState('');
  const [giftStatus, setGiftStatus] = useState({ type: '', text: '' });
  const [updateState, setUpdateState] = useState(null);
  const [updateBusy, setUpdateBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const pull = () => {
      window.zaowuAPI?.getUpdateState?.()
        .then((next) => { if (alive && next) setUpdateState(next); })
        .catch(() => {});
    };
    const off = window.zaowuAPI?.onUpdateStatus?.((next) => {
      if (alive && next) setUpdateState(next);
    });
    pull();
    // 事件推送之外再加一层轮询兜底，网络抖动或窗口重建也不会丢状态
    const timer = setInterval(pull, 1200);
    return () => {
      alive = false;
      clearInterval(timer);
      if (typeof off === 'function') off();
    };
  }, []);

  const updateStatus = updateState?.status || 'idle';
  const updateBusyStatus = updateStatus === 'checking' || updateStatus === 'downloading' || updateStatus === 'dev';

  const runUpdateAction = async () => {
    if (updateBusy || updateBusyStatus) return;
    setUpdateBusy(true);
    try {
      if (updateStatus === 'available') await window.zaowuAPI?.downloadUpdate?.();
      else if (updateStatus === 'downloaded') await window.zaowuAPI?.installUpdate?.();
      else await window.zaowuAPI?.checkUpdate?.();
    } finally {
      setUpdateBusy(false);
    }
  };

  const updateLabel = (() => {
    if (updateBusy) return '处理中…';
    if (updateStatus === 'checking') return '正在检查…';
    if (updateStatus === 'available') return '下载更新';
    if (updateStatus === 'downloading') return `下载中 ${updateState?.percent || 0}%`;
    if (updateStatus === 'downloaded') return '重启并安装';
    if (updateStatus === 'error') return '重试检查';
    if (updateStatus === 'up-to-date') return '重新检查';
    return '检查更新';
  })();

  const updateHint = (() => {
    if (updateStatus === 'checking') return '正在连接更新服务…';
    if (updateStatus === 'up-to-date') return '已是最新版本，无需操作。';
    if (updateStatus === 'available') return `发现新版本 v${updateState?.version || ''}，可立即下载。`;
    if (updateStatus === 'downloading') return `正在下载 v${updateState?.version || ''}，完成后可一键重启安装。`;
    if (updateStatus === 'downloaded') return `v${updateState?.version || ''} 已下载完成，点击「重启并安装」立即生效。`;
    if (updateStatus === 'error') return `检查或下载失败：${updateState?.message || '网络异常'}，可重试。`;
    if (updateStatus === 'dev') return '当前为开发模式，应用内更新需在安装版中验证。';
    return '安装版可直接在软件内检查、下载并重启安装，无需再前往 GitHub 手动下载。';
  })();

  return (
    <div>
      <h3>共创码与开源</h3>
      <div className="sub">造物 ZaoWu {appState?.appVersion || '0.0.2'} · Apache-2.0</div>

      <div className="zw-box soft u-flex u-g14 u-ac">
        <BrandTile size={44} />
        <div className="u-f1 u-minw0">
          <BrandLockup height={22} showMark={false} />
          <div className="zw-note u-mt4">
            造物的全部核心功能（无限画布、不限镜头数、中转站模型路由、环节魔改与基础 SOP）100% 永久免费、免码直用。
          </div>
        </div>
        <button
          type="button"
          className="zw-btn sm"
          onClick={() => window.zaowuAPI?.openExternal?.('https://github.com/wqe1212/zaowu')}
        >
          <ZwIcon name="external-link" size={13} />
          <span>打开 GitHub 仓库</span>
        </button>
      </div>

      <h4><ZwIcon name="refresh-cw" size={15} />应用内更新</h4>
      <div className="zw-box">
        <div className="zw-kv">
          <span>当前版本</span>
          <span className="zw-mono">v{appState?.appVersion || '0.0.2'}</span>
        </div>
        <div className="zw-note u-mt6">{updateHint}</div>
        {updateStatus === 'downloading' && (
          <div
            className="u-mt8"
            style={{
              height: 6,
              borderRadius: 'var(--r-pill)',
              background: 'var(--surface-3)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                width: `${updateState?.percent || 0}%`,
                height: '100%',
                background: 'var(--accent)',
                transition: 'width var(--dur-fast) var(--ease-out)',
              }}
            />
          </div>
        )}
        <div className="zw-inline u-mt8">
          <button
            type="button"
            className="zw-btn sm pri"
            onClick={runUpdateAction}
            disabled={updateBusy || updateBusyStatus}
          >
            <ZwIcon name="refresh-cw" size={13} />
            <span>{updateLabel}</span>
          </button>
          <button
            type="button"
            className="zw-btn sm ghost"
            onClick={() => window.zaowuAPI?.openExternal?.('https://github.com/wqe1212/zaowu/releases/latest')}
          >
            查看发布说明
          </button>
        </div>
      </div>

      <h4><ZwIcon name="ticket" size={15} />公益共创码</h4>
      <div className="zw-box">
        <div className="zw-note u-mb8">
          共创码只是公益影像档案馆的邀请标记，用来领取后续公益模板内容；它不解锁任何付费功能，核心画布、无限镜头、SOP 与成片导出始终免费。
        </div>

        {appState?.giftCode?.verified ? (
          <div>
            <div className="zw-kv">
              <span className="zw-badge ok">已激活公益共创码</span>
              <span className="zw-code">{appState.giftCode.code}</span>
            </div>
            <div className="zw-note" style={{ margin: '8px 0 10px' }}>
              感谢关注公益影像。进阶模板包将在后续内容包推送时解锁；当前版本暂无额外内容。
            </div>
            <button
              type="button"
              className="zw-btn sm ghost"
              onClick={async () => {
                const next = await window.zaowuAPI.clearGiftCode();
                onStateChange?.(next);
                setGiftStatus({ type: 'info', text: '已移除当前共创码，核心画布与基础 SOP 依然完整可用。' });
              }}
            >
              解绑更换
            </button>
          </div>
        ) : (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const res = await window.zaowuAPI.verifyGiftCode(giftInput);
              if (res.state) onStateChange?.(res.state);
              if (res.ok) {
                setGiftInput('');
                setGiftStatus({
                  type: 'ok',
                  text: `共创码 ${res.code} 离线校验通过！进阶模板包将在后续内容包推送时解锁；当前版本暂无额外内容。`,
                });
              } else {
                setGiftStatus({ type: 'err', text: res.reason || '校验未通过：格式应为 ZW26-XXXX-XXXX-XXXX' });
              }
            }}
          >
            <div className="zw-inline">
              <input
                type="text"
                className="zw-inp zw-mono"
                value={giftInput}
                onChange={(e) => setGiftInput(e.target.value)}
                placeholder="输入公益共创码（如 ZW26-XXXX-XXXX-XXXX）"
                spellCheck={false}
              />
              <button type="submit" className="zw-btn sm pri">
                离线校验并激活
              </button>
              <button
                type="button"
                className="zw-btn sm ghost"
                onClick={() => window.zaowuAPI?.openExternal?.('https://psa-archive.pages.dev/zaowu#gift')}
              >
                去官网领取共创码
              </button>
            </div>
            <div className="zw-kv u-mt8">
              {giftStatus.text ? (
                <span className={`zw-badge ${giftStatus.type === 'ok' ? 'ok' : giftStatus.type === 'err' ? 'err' : ''}`}>
                  {giftStatus.text}
                </span>
              ) : (
                <span className="zw-note">示例码：<span className="zw-code">ZW26-PSA1-2026-LAMP</span></span>
              )}
            </div>
          </form>
        )}
      </div>

      <div className="zw-srow u-mt12">
        <div className="l">
          <b>第三方许可</b>
          <span>Lucide 图标（ISC）、three.js（MIT）、@xyflow/react（MIT）、Inter / Geist / Noto CJK（OFL）。第三方开源许可证见安装目录下的 LICENSES.chromium.html.gz</span>
        </div>
        <div className="r">
          <span className="zw-badge">已内置</span>
        </div>
      </div>
    </div>
  );
}
