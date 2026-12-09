'use strict';
/**
 * 启动加载窗 HTML：纯函数生成，便于单测覆盖失败态关闭按钮与进度条切换逻辑。
 */

function buildSplashHtml({ dark = false } = {}) {
  const bg = dark ? '#0E0F11' : '#F6F6F4';
  const fg = dark ? '#EDEDEF' : '#18181B';
  const muted = dark ? '#9BA1AA' : '#6B7280';
  const track = dark ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.08)';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
  html,body{margin:0;height:100%;background:${bg};color:${fg};font-family:"Segoe UI","Microsoft YaHei",sans-serif;overflow:hidden}
  .wrap{height:100%;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:8px;padding:10px 14px;box-sizing:border-box;-webkit-app-region:drag}
  .logo{width:46px;height:46px;border-radius:14px;background:${fg};color:${bg};display:flex;align-items:center;justify-content:center;font-weight:800;font-size:22px}
  .name{font-weight:600;font-size:15px;letter-spacing:.04em}
  .bar{width:180px;height:3px;border-radius:999px;background:${track};overflow:hidden}
  .bar i{display:block;width:40%;height:100%;background:${fg};border-radius:999px;animation:slide 1.1s ease-in-out infinite}
  @keyframes slide{0%{transform:translateX(-110%)}100%{transform:translateX(360%)}}
  .t{font-size:12px;color:${muted}}
  .err{display:none;max-width:320px;max-height:62px;overflow-y:auto;font-size:12px;line-height:1.5;color:${muted};text-align:center}
  .zw-close{display:none;-webkit-app-region:no-drag;margin-top:2px;padding:6px 16px;border:0;border-radius:8px;background:${fg};color:${bg};font-size:12px;font-weight:600;cursor:pointer}
  .zw-close.show{display:inline-flex;align-items:center;justify-content:center}
  </style></head><body><div class="wrap"><div class="logo">造</div><div class="name">造物 ZaoWu</div><div class="bar" id="zw-bar"><i></i></div><div class="t" id="zw-status">正在载入工作台…</div><div class="err" id="zw-err"></div><button type="button" class="zw-close" id="zw-close" onclick="window.close()">关闭退出</button></div><script>
  window.__zwShowFailure = function (message) {
    var bar = document.getElementById('zw-bar');
    var err = document.getElementById('zw-err');
    var closeBtn = document.getElementById('zw-close');
    var status = document.getElementById('zw-status');
    if (status) status.textContent = '启动没有完成，可以安全关闭';
    if (err) {
      err.textContent = message || '工作台没能加载完成，请关闭后重新打开造物。';
      err.style.display = 'block';
    }
    if (bar) bar.style.display = 'none';
    if (closeBtn) closeBtn.className = 'zw-close show';
  };
  </script></body></html>`;
}

module.exports = { buildSplashHtml };
