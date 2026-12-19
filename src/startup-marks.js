// 启动段轻量计时标记（工单 47）：仅记录内存数组，供隔离真机剖析读取，无网络/无磁盘写入/无控制台输出。
// 由 main.jsx 第一个 import 引入，确保在本模块执行时记录“渲染层模块图开始求值”的起点。
const marks = (window.__zwStartupMarks = window.__zwStartupMarks || []);
const now = () => Math.round(performance.now() * 10) / 10;
export function markStartup(name) {
  try { marks.push({ name, t: now() }); } catch { /* ignore */ }
}

markStartup('moduleGraphStart');

if (typeof window !== 'undefined' && typeof window.__zwStartupWatch === 'undefined') {
  window.__zwStartupWatch = true;
  let observer = null;
  let done = false;
  let lastRun = 0;
  const countCards = () => document.querySelectorAll('[data-testid^="scene-card-"]').length;
  const check = () => {
    if (done) return;
    try {
      if (countCards() >= 6) {
        done = true;
        markStartup('gallerySixCardsDom');
        requestAnimationFrame(() => markStartup('galleryInteractiveFrame'));
        if (observer) { try { observer.disconnect(); } catch { /* ignore */ } }
      }
    } catch { /* ignore */ }
  };
  // MutationObserver 回调在 DOM 变更后的微任务里执行：直接查询，不依赖可能被后台节流的 rAF。
  const schedule = () => {
    if (done) return;
    const t = performance.now();
    if (t - lastRun < 16) return;
    lastRun = t;
    check();
  };
  const startWatch = () => {
    if (done) return;
    try {
      observer = new MutationObserver(schedule);
      observer.observe(document.documentElement, { childList: true, subtree: true });
    } catch { /* ignore */ }
    schedule();
  };
  if (document.documentElement) startWatch();
  else document.addEventListener('DOMContentLoaded', startWatch, { once: true });
  document.addEventListener('DOMContentLoaded', () => markStartup('domContentLoaded'), { once: true });
  window.addEventListener('load', () => markStartup('windowLoad'), { once: true });
}
