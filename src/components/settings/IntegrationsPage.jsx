import React, { useState, useEffect } from 'react';

export default function IntegrationsPage({ appState, onSaveFeishu, onDirtyChange }) {
  const savedAppId = appState?.feishu?.appId || '';
  const [feishuAppId, setFeishuAppId] = useState(savedAppId);
  const [feishuSecret, setFeishuSecret] = useState('');
  const [feishuStatus, setFeishuStatus] = useState({ type: '', text: '' });
  const [testingFeishu, setTestingFeishu] = useState(false);

  useEffect(() => {
    setFeishuAppId(savedAppId);
  }, [savedAppId]);

  const isDirty = feishuAppId !== savedAppId || feishuSecret.trim().length > 0;
  useEffect(() => {
    onDirtyChange?.('integr', isDirty);
  }, [isDirty, onDirtyChange]);

  return (
    <div>
      <h3>飞书与资料</h3>
      <div className="sub">让 Agent 读取外部资料。飞书公开分享链接可免填直读；内部知识库需配自建应用凭证。</div>

      <h4>飞书云文档 / 知识库深度接入（可选）</h4>
      <div className="zw-box">
        <div className="zw-grid2">
          <div className="zw-fld">
            <label>飞书自建应用 App ID</label>
            <input
              type="text"
              className="zw-inp zw-mono"
              value={feishuAppId}
              onChange={(e) => setFeishuAppId(e.target.value)}
              placeholder="cli_a..."
              spellCheck={false}
            />
          </div>
          <div className="zw-fld">
            <label>
              <span>App Secret</span>
              {appState?.feishu?.hasSecret && (
                <span className="zw-badge ok">已加密：{appState.feishu.secretHint}</span>
              )}
            </label>
            <input
              type="password"
              className="zw-inp zw-mono"
              value={feishuSecret}
              onChange={(e) => setFeishuSecret(e.target.value)}
              placeholder={appState?.feishu?.hasSecret ? '留空沿用已存密钥' : '填写自建应用 Secret'}
              spellCheck={false}
            />
          </div>
        </div>
        <div className="zw-inline u-mt10 u-wrap">
          <button
            type="button"
            className="zw-btn sm pri"
            onClick={async () => {
              await onSaveFeishu?.({
                appId: feishuAppId,
                appSecret: feishuSecret.trim() ? feishuSecret.trim() : undefined,
              });
              setFeishuSecret('');
              setFeishuStatus({ type: 'ok', text: '飞书自建应用凭证已本机加密保存。' });
            }}
          >
            保存凭证
          </button>
          <button
            type="button"
            className="zw-btn sm"
            disabled={testingFeishu}
            onClick={async () => {
              setTestingFeishu(true);
              try {
                const res = await window.zaowuAPI?.testFeishuConnection?.({
                  appId: feishuAppId,
                  appSecret: feishuSecret.trim() || undefined,
                });
                if (res?.ok) {
                  setFeishuStatus({ type: 'ok', text: res.message || '连接测试成功' });
                } else {
                  setFeishuStatus({ type: 'err', text: res?.error || '连接测试失败' });
                }
              } finally {
                setTestingFeishu(false);
              }
            }}
          >
            {testingFeishu ? '测通中...' : '测试连接'}
          </button>
          {feishuStatus.text && (
            <span className={`zw-badge ${feishuStatus.type === 'ok' ? 'ok' : 'err'}`}>
              {feishuStatus.text}
            </span>
          )}
        </div>
      </div>

      <div className="zw-srow u-mt12">
        <div className="l">
          <b>网页读取</b>
          <span>在对话里贴链接时自动抓取正文与网页截屏（read_external_context）</span>
        </div>
        <div className="r">
          <span className="zw-badge ok">已内置</span>
        </div>
      </div>
      <div className="zw-srow">
        <div className="l">
          <b>本地 Office / PDF 与整个项目文件夹读取</b>
          <span>支持 docx、pptx、xlsx、pdf、md、csv 与多文件目录递归提纯</span>
        </div>
        <div className="r">
          <span className="zw-badge ok">已内置</span>
        </div>
      </div>
      <div className="zw-srow">
        <div className="l">
          <b>网页录屏（record_web_video）</b>
          <span>利用本机 Chromium 将目标网页自动滚动录屏压制为 MP4 视频素材</span>
        </div>
        <div className="r">
          <span className="zw-badge ok">已内置</span>
        </div>
      </div>
    </div>
  );
}
