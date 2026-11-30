import React from 'react';

/** 兜住渲染期报错：没有它的话，任何一个组件抛错都会让整个窗口变成白屏，用户只能强行关掉应用 */
export default class ErrorBoundary extends React.Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('界面渲染出错：', error, info?.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    // 这里特意只用行内样式：样式表没加载成功时，这个兜底页也必须能看清
    return (
      <div style={{ height: '100vh', display: 'grid', placeItems: 'center', padding: 32, background: 'var(--bg)', color: 'var(--text)' }}>
        <div style={{ maxWidth: 560, display: 'grid', gap: 14 }}>
          <b className="u-fs16">界面出了点问题</b>
          <div className="u-fs13 u-c2 u-lh17">
            已经保存的对话、工作流和成片都还在磁盘上。重新载入界面后可以继续；画布上还没保存的改动需要重做。
          </div>
          <pre className="u-fs12 u-c3 u-prewrap u-breakall u-m0">
            {String(error?.message || error)}
          </pre>
          <div>
            <button type="button" className="zw-btn pri" onClick={() => window.location.reload()}>重新载入界面</button>
          </div>
        </div>
      </div>
    );
  }
}
