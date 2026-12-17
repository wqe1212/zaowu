'use strict';
/**
 * 长文口播切片 · 双比例（16:9 1920×1080 / 9:16 1080×1920）专属版式帧模板（纯字符串，无外部资源 / 无脚本）。
 * 设计约束：画幅底部为字幕烧录净空带（横屏 y ≥ 790，竖屏 y ≥ 1380），所有文字元素包在
 * [data-subtitle-fg] 容器内，渲染时实测底边并强制校验，确保大字、要点与烧录字幕零重叠。
 */
const { ORIENTATIONS, SHOTS_PER_CLIP } = require('./longform-clips.cjs');

const ROLE_META = {
  hook: { key: 'hook', label: '开场钩子', accent: '#e8b56a', accentSoft: 'rgba(232,181,106,.16)', accentLine: 'rgba(232,181,106,.55)' },
  point: { key: 'point', label: '要点拆解', accent: '#5fc7c0', accentSoft: 'rgba(95,199,192,.15)', accentLine: 'rgba(95,199,192,.52)' },
  takeaway: { key: 'takeaway', label: '记住这一句', accent: '#f2a65a', accentSoft: 'rgba(242,166,90,.15)', accentLine: 'rgba(242,166,90,.52)' },
};

function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function longformFrameMetrics(ratio) {
  const meta = ORIENTATIONS[ratio] || ORIENTATIONS['16:9'];
  return { width: meta.width, height: meta.height, maxFgBottomPx: meta.maxFgBottomPx, slug: meta.slug, label: meta.label };
}

function pointsOf(clip) {
  const raw = Array.isArray(clip.points) && clip.points.length ? clip.points : [clip.keyQuote || clip.title || ''];
  const out = [];
  for (const p of raw) {
    const s = String(p || '').trim();
    if (!s) continue;
    out.push(s.length > 30 ? s.slice(0, 29) + '…' : s);
    if (out.length >= 3) break;
  }
  return out.length ? out : ['要点'];
}

/**
 * @param {object} clip 切片对象（title / shots / points / keyQuote / index）
 * @param {number} shotNo 1..3
 * @param {{ ratio?: '16:9'|'9:16', series?: object, totalClips?: number }} opts
 */
function buildLongformShotHtml(clip, shotNo, opts = {}) {
  const ratio = opts.ratio === '9:16' ? '9:16' : '16:9';
  const metrics = longformFrameMetrics(ratio);
  const idx = Math.max(1, Math.min(SHOTS_PER_CLIP, Number(shotNo) || 1));
  const shot = (clip.shots || [])[idx - 1] || { role: ['hook', 'point', 'takeaway'][idx - 1], narration: '', subtitle: '' };
  const role = ROLE_META[shot.role] || ROLE_META[['hook', 'point', 'takeaway'][idx - 1]];
  const series = opts.series || {};
  const total = Math.max(1, Number(opts.totalClips || (series.clips && series.clips.length) || 1));
  const clipIndex = Math.max(1, Number(clip.index) || 1);
  const title = String(clip.title || '长文口播切片').trim();
  const brand = String(series.brand || '造物口播').trim();
  const seriesTitle = String(series.title || '长文口播切片').trim();
  const points = pointsOf(clip);
  const quote = String(clip.keyQuote || clip.shots?.[2]?.narration || '').trim();
  const progressPct = Math.round((clipIndex / total) * 100);
  const isPortrait = ratio === '9:16';
  // 底部字幕净空带由 .frame 的 padding-bottom 承担：main 前景容器底边 = height - padBottom = maxFgBottomPx - 4（实测必过上限）。
  const padBottom = metrics.height - metrics.maxFgBottomPx + 4;

  let bodyHtml = '';
  if (role.key === 'hook') {
    bodyHtml = `
      <div class="kicker"><span class="num">${String(clipIndex).padStart(2, '0')}</span><span>第 ${clipIndex} 段 · ${esc(role.label)}</span></div>
      <h1>${esc(title)}</h1>
      <div class="chips">
        ${points.map((p, i) => `<span class="chip"><b>${String(i + 1).padStart(2, '0')}</b>${esc(p)}</span>`).join('')}
      </div>`;
  } else if (role.key === 'point') {
    bodyHtml = `
      <div class="kicker"><span class="num">${String(clipIndex).padStart(2, '0')}</span><span>${esc(role.label)}</span></div>
      <h2>${esc(title)}</h2>
      <ol class="points">
        ${points.map((p, i) => `<li><b>${String(i + 1).padStart(2, '0')}</b><span>${esc(p)}</span></li>`).join('')}
      </ol>`;
  } else {
    bodyHtml = `
      <div class="kicker"><span class="num">${String(clipIndex).padStart(2, '0')}</span><span>${esc(role.label)}</span></div>
      <div class="quote-mark" aria-hidden="true">“</div>
      <blockquote>${esc(quote || title)}</blockquote>
      <div class="sign">— ${esc(brand)}</div>`;
  }

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${esc(seriesTitle)} · ${esc(title)} · 镜 ${idx}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${metrics.width}px; height: ${metrics.height}px; overflow: hidden; }
  body {
    font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans SC", "Source Han Sans SC", system-ui, sans-serif;
    color: #f5f0e6;
    background: #0a1322;
    -webkit-font-smoothing: antialiased;
  }
  .frame {
    position: relative; width: ${metrics.width}px; height: ${metrics.height}px; overflow: hidden;
    padding: ${isPortrait ? `92px 76px ${padBottom}px 76px` : `60px 104px ${padBottom}px 104px`};
    display: flex; flex-direction: column;
    background:
      radial-gradient(${isPortrait ? '820px 760px' : '1180px 760px'} at 8% -12%, rgba(232,181,106,.20), transparent 62%),
      radial-gradient(${isPortrait ? '760px 700px' : '980px 660px'} at 100% 18%, rgba(95,199,192,.17), transparent 62%),
      radial-gradient(${isPortrait ? '900px 680px' : '900px 520px'} at 46% 112%, rgba(242,166,90,.12), transparent 64%),
      linear-gradient(152deg, #0a1322 0%, #0f1c30 54%, #091120 100%);
  }
  .frame::before {
    content: ''; position: absolute; inset: ${isPortrait ? '34px' : '30px'}; border-radius: ${isPortrait ? '36px' : '28px'};
    border: 1px solid rgba(245,240,230,.10); pointer-events: none;
  }
  .frame::after {
    content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 14px;
    background: linear-gradient(180deg, ${role.accent} 0%, rgba(232,181,106,.25) 55%, transparent 100%);
  }
  .top {
    display: flex; align-items: center; gap: 18px; flex: none;
    height: ${isPortrait ? '70px' : '58px'}; font-size: ${isPortrait ? '28px' : '25px'}; letter-spacing: .05em; color: #93a6bf;
  }
  .brand { color: #f5f0e6; font-weight: 700; letter-spacing: .14em; }
  .dot { width: 9px; height: 9px; border-radius: 50%; background: ${role.accent}; flex: none; }
  .series { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: ${isPortrait ? '380px' : '760px'}; }
  .spacer { flex: 1 1 0; }
  .step { color: ${role.accent}; font-weight: 700; letter-spacing: .08em; white-space: nowrap; }
  .main {
    flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; justify-content: center;
    gap: ${isPortrait ? '34px' : '24px'};
  }
  .kicker { display: inline-flex; align-items: center; gap: 16px; font-size: ${isPortrait ? '32px' : '28px'}; font-weight: 700; letter-spacing: .08em; color: ${role.accent}; }
  .kicker .num {
    display: inline-flex; align-items: center; justify-content: center; width: ${isPortrait ? '66px' : '60px'}; height: ${isPortrait ? '66px' : '60px'};
    border-radius: 16px; background: ${role.accentSoft}; border: 1px solid ${role.accentLine}; font-size: ${isPortrait ? '30px' : '27px'}; letter-spacing: 0;
  }
  h1 {
    font-size: ${isPortrait ? '90px' : '94px'}; line-height: 1.16; font-weight: 800; letter-spacing: .01em; color: #f8f3e9;
    word-break: break-word; overflow-wrap: anywhere;
  }
  h2 {
    font-size: ${isPortrait ? '46px' : '42px'}; line-height: 1.3; font-weight: 700; color: #cfdae9;
    letter-spacing: .02em; word-break: break-word; overflow-wrap: anywhere;
  }
  .chips { display: flex; flex-direction: column; gap: ${isPortrait ? '18px' : '14px'}; align-items: flex-start; margin-top: 6px; }
  .chip {
    display: inline-flex; align-items: center; gap: 16px; max-width: 100%;
    padding: ${isPortrait ? '16px 26px' : '13px 24px'}; border-radius: 18px;
    background: rgba(15, 28, 48, .82); border: 1px solid rgba(245,240,230,.14);
    font-size: ${isPortrait ? '36px' : '34px'}; line-height: 1.35; color: #e9e2d5;
  }
  .chip b { color: ${role.accent}; font-size: ${isPortrait ? '26px' : '24px'}; letter-spacing: .06em; flex: none; }
  .points { list-style: none; display: flex; flex-direction: column; gap: ${isPortrait ? '26px' : '20px'}; margin-top: 4px; }
  .points li {
    display: flex; align-items: flex-start; gap: ${isPortrait ? '24px' : '22px'};
    padding: ${isPortrait ? '26px 30px' : '22px 28px'}; border-radius: 22px;
    background: linear-gradient(100deg, rgba(15,28,48,.92) 0%, rgba(15,28,48,.52) 100%);
    border: 1px solid rgba(245,240,230,.12); border-left: 4px solid ${role.accent};
  }
  .points b { flex: none; color: ${role.accent}; font-size: ${isPortrait ? '40px' : '36px'}; line-height: 1.4; letter-spacing: .04em; }
  .points span { font-size: ${isPortrait ? '42px' : '40px'}; line-height: 1.48; color: #f1ece2; word-break: break-word; overflow-wrap: anywhere; }
  .quote-mark { font-size: ${isPortrait ? '150px' : '132px'}; line-height: .8; height: ${isPortrait ? '92px' : '80px'}; color: ${role.accent}; font-family: Georgia, "Times New Roman", serif; opacity: .92; }
  blockquote {
    font-size: ${isPortrait ? '80px' : '78px'}; line-height: 1.3; font-weight: 800; color: #fbf6ec; letter-spacing: .01em;
    word-break: break-word; overflow-wrap: anywhere;
  }
  .sign { font-size: ${isPortrait ? '34px' : '30px'}; color: #9fb0c8; letter-spacing: .06em; margin-top: 6px; }
  .rail { position: absolute; left: ${isPortrait ? '76px' : '104px'}; right: ${isPortrait ? '76px' : '104px'}; bottom: ${isPortrait ? '44px' : '34px'}; height: 6px; border-radius: 3px; background: rgba(245,240,230,.12); overflow: hidden; }
  .rail i { display: block; height: 100%; width: ${progressPct}%; background: linear-gradient(90deg, ${role.accent} 0%, rgba(232,181,106,.75) 100%); border-radius: 3px; }
</style>
</head>
<body class="ratio-${ratio.replace(':', 'x')} role-${role.key}" data-ratio="${ratio}" data-role="${role.key}" data-shot="${idx}">
  <div class="frame" data-frame>
    <div class="top" data-topbar>
      <span class="brand">${esc(brand)}</span>
      <span class="dot"></span>
      <span class="series">${esc(seriesTitle)}</span>
      <span class="spacer"></span>
      <span class="step">长文切片 ${clipIndex}/${total} · 镜 ${idx}/${SHOTS_PER_CLIP}</span>
    </div>
    <div class="main" data-subtitle-fg="content" data-role="${role.key}">
      ${bodyHtml}
    </div>
  </div>
  <div class="rail" aria-hidden="true"><i></i></div>
</body>
</html>`;
}

module.exports = {
  ROLE_META,
  longformFrameMetrics,
  pointsOf,
  buildLongformShotHtml,
};
