'use strict';

/**
 * 造物设计工作室「真实历史样例回放（Showcase Replay）」只读数据包。
 *
 * 定位铁律（反波将金村）：
 * - 仅供尚未配置模型 Key 的新用户零门槛试玩「点选改稿 / Tweaks 实时滑块 / 导出代码与 PPTX」；
 * - 每一条样例均硬标 `isShowcaseReplay: true` 与顶部透明声明「离线样例回放（非实时 AI 生成）」；
 * - 绝不作为 AI 生成失败时的静默降级兜底。
 */

const SHOWCASE_REPLAYS = Object.freeze([
  {
    id: 'showcase-tea-launch',
    title: '青瓷冷萃茶 · 新品发布落地页（真实样例回放）',
    tag: '落地页样例',
    templateId: 'landing',
    designSystemId: 'minimal-editorial',
    isShowcaseReplay: true,
    disclosure: '当前展示为内置静态样例回放，方便你在配置 AI 模型前先体验点选改稿、微调滑块与一键导出。',
    html: `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>青瓷冷萃茶 · 样例回放</title>
<style>
:root {
  --zw-ds-bg: #F6F6F4;
  --zw-ds-surface: #FFFFFF;
  --zw-ds-surface-muted: #EFEFED;
  --zw-ds-border: #DCDCD8;
  --zw-ds-text: #18181B;
  --zw-ds-text-muted: #52525B;
  --zw-ds-primary: #25615C;
  --zw-ds-on-primary: #FFFFFF;
  --zw-ds-accent: #D9774F;
  --zw-ds-r-md: 10px;
  --zw-ds-r-lg: 16px;
  --zw-ds-fs-base: 15px;
  --zw-ds-density: 1;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--zw-ds-bg); color: var(--zw-ds-text); font-family: "Inter","Microsoft YaHei",sans-serif; font-size: var(--zw-ds-fs-base); line-height: 1.65; }
.wrap { max-width: 960px; margin: 0 auto; padding: calc(28px * var(--zw-ds-density)) 24px 64px; }
.banner { display: inline-flex; align-items: center; gap: 8px; padding: 6px 12px; border-radius: 999px; background: var(--zw-ds-surface-muted); color: var(--zw-ds-primary); font-size: 12px; font-weight: 600; }
header { padding: 28px 0 36px; border-bottom: 1px solid var(--zw-ds-border); }
h1 { margin: 16px 0 12px; font-size: clamp(28px, 4vw, 44px); line-height: 1.15; letter-spacing: -0.02em; }
.lead { max-width: 600px; color: var(--zw-ds-text-muted); margin: 0 0 24px; }
.actions { display: flex; flex-wrap: wrap; gap: 12px; }
.btn { border: 1px solid var(--zw-ds-border); border-radius: var(--zw-ds-r-md); padding: 11px 20px; font-size: 14px; font-weight: 600; cursor: pointer; background: var(--zw-ds-surface); color: var(--zw-ds-text); transition: transform .15s ease; }
.btn.pri { background: var(--zw-ds-primary); border-color: var(--zw-ds-primary); color: var(--zw-ds-on-primary); }
.btn:hover { transform: translateY(-1px); }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px; margin-top: 28px; }
.card { background: var(--zw-ds-surface); border: 1px solid var(--zw-ds-border); border-radius: var(--zw-ds-r-lg); padding: 20px; }
.card h2 { margin: 0 0 8px; font-size: 17px; }
.card p { margin: 0; color: var(--zw-ds-text-muted); font-size: 13.5px; }
@media (max-width: 680px) { .wrap { padding: 20px 16px 40px; } }
</style>
</head>
<body>
  <div class="wrap">
    <header>
      <span class="banner" data-zw-id="hero-badge">样例回放 · 2026 春季限定</span>
      <h1 data-zw-id="hero-title">把山间晨露，装进 350ml 青瓷冷萃</h1>
      <p class="lead" data-zw-id="hero-sub">12 小时低温慢萃高山白茶，零糖零香精。点击页面上任意文字或按钮，即可直接在左侧体验定点改稿与 Brand Kit 换肤。</p>
      <div class="actions">
        <button type="button" class="btn pri" data-zw-id="cta-primary" aria-label="预约品鉴装">预约首发品鉴装</button>
        <button type="button" class="btn" data-zw-id="cta-secondary" aria-label="查看工艺报告">查看冷萃工艺报告</button>
      </div>
    </header>
    <main class="grid">
      <section class="card" data-zw-id="feat-1">
        <h2>01 · 单一产区明前白茶</h2>
        <p>精选海拔 900 米高山头采嫩芽，保留清甜毫香与柔和茶韵。</p>
      </section>
      <section class="card" data-zw-id="feat-2">
        <h2>02 · 4°C 恒温慢萃</h2>
        <p>精准控温避开苦涩单宁析出，入口甘润清爽，回甘绵长。</p>
      </section>
      <section class="card" data-zw-id="feat-3">
        <h2>03 · 可回收轻量瓶身</h2>
        <p>极简东方器型线条，兼顾冷链保鲜与桌面陈列质感。</p>
      </section>
    </main>
  </div>
  <script>
    document.querySelectorAll('.btn').forEach(function (el) {
      el.addEventListener('click', function () {
        el.setAttribute('data-clicked', '1');
      });
    });
  </script>
</body>
</html>`,
  },
]);

function listShowcaseReplays() {
  return SHOWCASE_REPLAYS.map(({ html: _omit, ...summary }) => ({ ...summary }));
}

function getShowcaseReplayById(id) {
  const key = String(id || '').trim();
  const found = SHOWCASE_REPLAYS.find((item) => item.id === key) || SHOWCASE_REPLAYS[0];
  return found ? { ...found } : null;
}

module.exports = {
  SHOWCASE_REPLAYS,
  listShowcaseReplays,
  getShowcaseReplayById,
};
