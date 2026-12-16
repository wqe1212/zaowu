'use strict';
/**
 * 离线沙盒 12 张高质感商业分镜帧（1920x1080）的 HTML/SVG 美术源。
 *  - v1：旧版暖橙初稿（6 张）；v2：打回后新版深蓝金重做（6 张）。
 *  - 全部离线自包含：系统字体 + 内联 SVG/CSS，不联网、不加载外部图片。
 *  - 文案为虚构示例品牌「栖木」的离线演示样板，不构成真实售卖信息。
 *  - 分镜帧不标静态秒数：实际每镜时长由本机配音长度对齐（见 ffmpeg-composer），避免「帧上 4s、成片 8s」的自相矛盾。
 *  - 底部烧录字幕安全净空带：成片 libass 烧录 SRT（FontSize=20、MarginV=34，1920x1080）实测单行白字 y=891..944、
 *    两行白字 y=816..944（含黑描边约 y=808..951）。所有带 data-subtitle-fg 的前景文字与核心主体底边必须
 *    不超过 SUBTITLE_SAFE_TOP（790px），留出 ≥18px 的净空；页脚贴底到 y≈1010..1034，不进入字幕带也不贴穿内框。
 * 由 scripts/generate-sandbox-frames.cjs 用 Electron 离屏渲染导出 PNG，并在渲染时实测 DOM 底边自检。
 */

const W = 1920;
const H = 1080;
/** 底部烧录字幕安全净空带上限：前景文字/主体容器 getBoundingClientRect().bottom 必须 ≤ 此值。 */
const SUBTITLE_SAFE_TOP = 790;
/** 成片两行字幕实测占用区间（白字+描边，供文档与测试引用）：y≈808..951。 */
const SUBTITLE_BURN_BAND = [802, 958];
/** 页脚贴底后与顶部内框线（y=37）和底部内框线（y=1043）的关系：footbar bottom:46px，高 24px。 */
const FOOTER_BOTTOM = 46;

const SHOTS = [
  { no: '01', title: '开场 · 清晨', short: '开场', visual: '晨光薄雾、日轮与露珠，品牌氛围开场' },
  { no: '02', title: '痛点 · 换季', short: '痛点', visual: '换季屏障干裂与一滴修护精华，呈现干燥紧绷' },
  { no: '03', title: '产品 · 亮相', short: '产品', visual: '栖木晨露修护精华主视觉，深蓝玻璃与金色光影' },
  { no: '04', title: '工艺 · 品控', short: '工艺', visual: '滴管萃取与 12 道品控刻度环，批批检验' },
  { no: '05', title: '场景 · 通勤', short: '场景', visual: '清晨窗景、通勤包与随身精华，生活化场景' },
  { no: '06', title: '收尾 · 行动', short: '收尾', visual: '首发礼盒装与精华瓶，品牌收尾落版' },
];

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const LOGO_MARK = `<svg viewBox="0 0 48 48" width="38" height="38" aria-hidden="true">
  <circle cx="24" cy="24" r="21" fill="none" stroke="currentColor" stroke-width="1.6" opacity=".55"/>
  <path d="M24 36 C 24 27 19 19 10 13 C 22 14 30 21 28 33 Z" fill="currentColor"/>
  <path d="M24 36 C 25 26 31 19 40 15 C 38 26 32 32 24 36 Z" fill="currentColor" opacity=".72"/>
  <path d="M24 37 L 24 25" stroke="var(--bg2)" stroke-width="1.4" opacity=".55"/>
</svg>`;

function leafSvg(cls, tone = 'a') {
  const id = `lf-${cls}-${tone}`;
  const c1 = tone === 'a' ? 'var(--leaf-a)' : 'var(--leaf-b)';
  const c2 = tone === 'a' ? 'var(--leaf-b)' : 'var(--leaf-a)';
  return `<svg class="${cls}" viewBox="0 0 420 560" aria-hidden="true">
    <defs>
      <linearGradient id="${id}-1" x1="0" y1="1" x2="1" y2="0">
        <stop offset="0" stop-color="${c2}"/><stop offset="1" stop-color="${c1}"/>
      </linearGradient>
      <linearGradient id="${id}-2" x1="1" y1="1" x2="0" y2="0">
        <stop offset="0" stop-color="${c2}"/><stop offset="1" stop-color="${c1}" stop-opacity=".8"/>
      </linearGradient>
    </defs>
    <path d="M 210 548 C 46 452 8 250 78 22 C 254 108 332 302 210 548 Z" fill="url(#${id}-1)"/>
    <path d="M 210 548 C 150 390 128 232 98 62" fill="none" stroke="var(--bg1)" stroke-width="2.2" opacity=".35"/>
    <path d="M 160 410 C 110 380 78 336 58 280 M 186 470 C 120 452 66 408 34 350 M 188 342 C 234 316 268 282 292 232 M 148 252 C 104 226 78 190 62 148 M 136 170 C 176 148 206 118 226 78" fill="none" stroke="var(--bg1)" stroke-width="1.4" opacity=".28"/>
    <path d="M 356 470 C 258 430 232 312 282 180 C 380 240 426 356 356 470 Z" fill="url(#${id}-2)" opacity=".8"/>
  </svg>`;
}

function serumBottle(prefix, variant) {
  const v2 = variant === 'v2';
  const glass = v2
    ? ['#051023', '#12325F', '#3F73B5', '#0C2548', '#050D1A']
    : ['#7A3418', '#C26E3C', '#F2B47D', '#A6522B', '#6C2E16'];
  const cap = v2
    ? ['#7D5A23', '#F7DFA6', '#D2A657', '#FFF0CB', '#896428']
    : ['#783D1F', '#DCA069', '#F7C998', '#D69964', '#7F4323'];
  const label = v2 ? ['#0E2549', '#143564'] : ['#FFF9F0', '#F6E2CB'];
  const labelInk = v2 ? '#F5E7CB' : '#542A17';
  const labelAccent = v2 ? '#E6C17B' : '#A8532A';
  const bodyEdge = v2 ? 'rgba(228,189,118,.55)' : 'rgba(255,232,205,.45)';
  const rings = v2 ? `
    <g fill="none" stroke="#E6C17B" stroke-linecap="round">
      <ellipse cx="350" cy="474" rx="312" ry="286" stroke-width="1.8" opacity=".58" transform="rotate(-24 350 474)"/>
      <ellipse cx="350" cy="474" rx="330" ry="228" stroke-width="1.3" opacity=".44" transform="rotate(32 350 474)"/>
      <ellipse cx="350" cy="474" rx="276" ry="300" stroke-width="1.1" opacity=".36" transform="rotate(6 350 474)"/>
    </g>` : `
    <g fill="none" stroke="${labelAccent}" opacity=".26">
      <circle cx="350" cy="510" r="286" stroke-width="1.6"/>
      <circle cx="350" cy="510" r="246" stroke-width="1" stroke-dasharray="3 12"/>
    </g>`;

  return `<svg class="bottle-svg" viewBox="0 0 700 780" aria-label="栖木晨露修护精华 30ml 样板产品瓶">
    <defs>
      <linearGradient id="${prefix}-glass" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="${glass[0]}"/>
        <stop offset=".18" stop-color="${glass[1]}"/>
        <stop offset=".42" stop-color="${glass[2]}"/>
        <stop offset=".68" stop-color="${glass[3]}"/>
        <stop offset="1" stop-color="${glass[4]}"/>
      </linearGradient>
      <linearGradient id="${prefix}-glass-v" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#FFFFFF" stop-opacity=".22"/>
        <stop offset=".2" stop-color="#FFFFFF" stop-opacity=".02"/>
        <stop offset=".72" stop-color="#000000" stop-opacity=".04"/>
        <stop offset="1" stop-color="#000000" stop-opacity=".36"/>
      </linearGradient>
      <linearGradient id="${prefix}-shine" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#FFFFFF" stop-opacity=".05"/>
        <stop offset=".18" stop-color="#FFFFFF" stop-opacity=".72"/>
        <stop offset=".6" stop-color="#FFFFFF" stop-opacity=".3"/>
        <stop offset="1" stop-color="#FFFFFF" stop-opacity=".02"/>
      </linearGradient>
      <linearGradient id="${prefix}-cap" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="${cap[0]}"/>
        <stop offset=".24" stop-color="${cap[1]}"/>
        <stop offset=".5" stop-color="${cap[2]}"/>
        <stop offset=".72" stop-color="${cap[3]}"/>
        <stop offset="1" stop-color="${cap[4]}"/>
      </linearGradient>
      <linearGradient id="${prefix}-cap-v" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#FFFFFF" stop-opacity=".35"/>
        <stop offset=".35" stop-color="#FFFFFF" stop-opacity="0"/>
        <stop offset="1" stop-color="#000000" stop-opacity=".22"/>
      </linearGradient>
      <linearGradient id="${prefix}-label" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="${label[0]}"/><stop offset="1" stop-color="${label[1]}"/>
      </linearGradient>
      <filter id="${prefix}-blur" x="-40%" y="-80%" width="180%" height="260%">
        <feGaussianBlur stdDeviation="18"/>
      </filter>
    </defs>
    ${rings}
    <ellipse cx="350" cy="716" rx="240" ry="28" fill="#000000" opacity=".42" filter="url(#${prefix}-blur)"/>
    <ellipse cx="350" cy="722" rx="168" ry="15" fill="${labelAccent}" opacity=".24" filter="url(#${prefix}-blur)"/>

    <!-- 金属瓶盖与颈环 -->
    <rect x="292" y="136" width="116" height="22" rx="11" fill="url(#${prefix}-cap)"/>
    <rect x="272" y="152" width="156" height="92" rx="12" fill="url(#${prefix}-cap)"/>
    <rect x="272" y="152" width="156" height="92" rx="12" fill="url(#${prefix}-cap-v)"/>
    ${Array.from({ length: 10 }, (_, i) => `<line x1="${286 + i * 14.2}" y1="164" x2="${286 + i * 14.2}" y2="232" stroke="#2A1806" stroke-opacity=".18" stroke-width="1.4"/>`).join('')}
    <rect x="282" y="240" width="136" height="16" rx="6" fill="url(#${prefix}-cap)"/>
    <rect x="282" y="248" width="136" height="2" fill="#000000" opacity=".22"/>

    <!-- 瓶身 -->
    <path d="M 226 300 C 226 268 244 246 276 236 L 424 236 C 456 246 474 268 474 300 L 496 646 C 499 688 472 714 432 718 L 268 718 C 228 714 201 688 204 646 Z" fill="url(#${prefix}-glass)" stroke="${bodyEdge}" stroke-width="1.6"/>
    <path d="M 226 300 C 226 268 244 246 276 236 L 424 236 C 456 246 474 268 474 300 L 496 646 C 499 688 472 714 432 718 L 268 718 C 228 714 201 688 204 646 Z" fill="url(#${prefix}-glass-v)"/>
    <path d="M 270 244 L 430 244" stroke="#FFFFFF" stroke-opacity=".38" stroke-width="2.2" stroke-linecap="round"/>
    <rect x="228" y="286" width="22" height="392" rx="11" fill="url(#${prefix}-shine)"/>
    <rect x="262" y="282" width="5" height="386" rx="2.5" fill="#FFFFFF" opacity=".22"/>
    <path d="M 474 300 L 496 646 C 499 688 472 714 432 718" fill="none" stroke="#FFFFFF" stroke-opacity=".26" stroke-width="2.2"/>
    <path d="M 208 654 C 250 690 450 690 492 654" fill="none" stroke="#FFFFFF" stroke-opacity=".3" stroke-width="3" stroke-linecap="round"/>
    <ellipse cx="350" cy="706" rx="118" ry="9" fill="#000000" opacity=".22"/>

    <!-- 标签 -->
    <rect x="246" y="438" width="208" height="180" rx="13" fill="url(#${prefix}-label)" stroke="${labelAccent}" stroke-opacity="${v2 ? '.75' : '.5'}" stroke-width="1.5"/>
    <rect x="252" y="444" width="196" height="168" rx="9" fill="none" stroke="${labelAccent}" stroke-opacity=".38" stroke-width="1"/>
    <g transform="translate(350 466)" fill="${labelAccent}">
      <path d="M0 0 C -18 -4 -26 -16 -24 -28 C -12 -26 -2 -16 0 0 Z"/>
      <path d="M0 0 C 18 -4 26 -16 24 -28 C 12 -26 2 -16 0 0 Z" opacity=".72"/>
    </g>
    <text x="354" y="502" text-anchor="middle" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="27" font-weight="700" letter-spacing="9" fill="${labelInk}">栖木</text>
    <text x="352" y="520" text-anchor="middle" font-family="Georgia, serif" font-size="11" letter-spacing="5" fill="${labelAccent}">QIMU</text>
    <line x1="300" y1="532" x2="400" y2="532" stroke="${labelAccent}" stroke-opacity=".55" stroke-width="1"/>
    <text x="350" y="558" text-anchor="middle" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="18.5" font-weight="600" letter-spacing="1.2" fill="${labelInk}">晨露修护精华</text>
    <text x="351" y="577" text-anchor="middle" font-family="Georgia, serif" font-size="7.5" letter-spacing="2.3" fill="${labelAccent}">MORNING DEW SERUM</text>
    <text x="351" y="600" text-anchor="middle" font-family="Bahnschrift, Segoe UI, sans-serif" font-size="13.5" font-weight="600" letter-spacing="2.6" fill="${labelAccent}">30ml</text>
    ${v2 ? '<ellipse cx="350" cy="510" rx="340" ry="250" fill="none" stroke="#E6C17B" stroke-opacity=".28" stroke-width="1.2" transform="rotate(-22 350 510)"/>' : ''}
  </svg>`;
}

function giftBoxSvg(variant) {
  const v2 = variant === 'v2';
  const box = v2 ? ['#163C70', '#0C2548', '#07162E'] : ['#DD8B55', '#C06436', '#9E4A26'];
  const boxTop = v2 ? ['#24518D', '#143767'] : ['#F0A772', '#D27C4A'];
  const ribbon = v2 ? ['#8A6228', '#F8E0A6', '#CDA055', '#FFF2D2', '#8F6A2C'] : ['#D9B58C', '#FFF7EA', '#F3D9BA', '#FFFDF7', '#D6B288'];
  const ink = v2 ? '#F5E7CB' : '#FFF7EC';
  const accent = v2 ? '#E6C17B' : '#7E3A1D';
  const stroke = v2 ? 'rgba(230,193,123,.7)' : 'rgba(255,240,220,.6)';
  return `<svg class="gift-svg" viewBox="0 0 760 560" aria-label="首发礼盒装样板">
    <defs>
      <linearGradient id="gf-${variant}-front" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="${box[0]}"/><stop offset=".55" stop-color="${box[1]}"/><stop offset="1" stop-color="${box[2]}"/>
      </linearGradient>
      <linearGradient id="gf-${variant}-lid" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="${boxTop[0]}"/><stop offset="1" stop-color="${boxTop[1]}"/>
      </linearGradient>
      <linearGradient id="gf-${variant}-ribbon" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="${ribbon[0]}"/><stop offset=".22" stop-color="${ribbon[1]}"/><stop offset=".48" stop-color="${ribbon[2]}"/><stop offset=".74" stop-color="${ribbon[3]}"/><stop offset="1" stop-color="${ribbon[4]}"/>
      </linearGradient>
      <linearGradient id="gf-${variant}-sheen" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#FFFFFF" stop-opacity=".22"/><stop offset=".32" stop-color="#FFFFFF" stop-opacity="0"/><stop offset=".7" stop-color="#FFFFFF" stop-opacity=".06"/><stop offset="1" stop-color="#000000" stop-opacity=".2"/>
      </linearGradient>
      <filter id="gf-${variant}-blur" x="-40%" y="-80%" width="180%" height="260%"><feGaussianBlur stdDeviation="16"/></filter>
    </defs>
    <ellipse cx="392" cy="506" rx="310" ry="30" fill="#000000" opacity=".42" filter="url(#gf-${variant}-blur)"/>
    <ellipse cx="392" cy="510" rx="230" ry="16" fill="${accent}" opacity=".22" filter="url(#gf-${variant}-blur)"/>

    <!-- 盒身 -->
    <rect x="116" y="196" width="544" height="290" rx="14" fill="url(#gf-${variant}-front)" stroke="${stroke}" stroke-width="2"/>
    <rect x="116" y="196" width="544" height="290" rx="14" fill="url(#gf-${variant}-sheen)"/>
    <rect x="132" y="212" width="512" height="258" rx="8" fill="none" stroke="${stroke}" stroke-width="1" opacity=".55"/>
    <!-- 盒盖 -->
    <rect x="94" y="146" width="588" height="72" rx="12" fill="url(#gf-${variant}-lid)" stroke="${stroke}" stroke-width="2"/>
    <rect x="94" y="146" width="588" height="72" rx="12" fill="url(#gf-${variant}-sheen)"/>
    <rect x="104" y="154" width="568" height="14" rx="7" fill="#FFFFFF" opacity=".14"/>
    <line x1="100" y1="218" x2="676" y2="218" stroke="#000000" stroke-opacity=".28" stroke-width="3"/>

    <!-- 金/米色丝带 -->
    <rect x="352" y="146" width="76" height="340" fill="url(#gf-${variant}-ribbon)"/>
    <rect x="116" y="318" width="544" height="52" fill="url(#gf-${variant}-ribbon)" opacity=".97"/>
    <line x1="352" y1="146" x2="352" y2="486" stroke="#000000" stroke-opacity=".16" stroke-width="1.4"/>
    <line x1="428" y1="146" x2="428" y2="486" stroke="#000000" stroke-opacity=".16" stroke-width="1.4"/>
    <line x1="116" y1="318" x2="660" y2="318" stroke="#000000" stroke-opacity=".14" stroke-width="1.4"/>
    <line x1="116" y1="370" x2="660" y2="370" stroke="#000000" stroke-opacity=".14" stroke-width="1.4"/>

    <!-- 蝴蝶结 -->
    <g transform="translate(390 136)">
      <path d="M 0 6 C -52 -52 -118 -44 -122 -6 C -124 30 -58 34 0 8 Z" fill="url(#gf-${variant}-ribbon)" stroke="${stroke}" stroke-width="1.4"/>
      <path d="M 0 6 C 52 -52 118 -44 122 -6 C 124 30 58 34 0 8 Z" fill="url(#gf-${variant}-ribbon)" stroke="${stroke}" stroke-width="1.4"/>
      <path d="M -8 12 C -40 38 -64 61 -92 82 L -58 88 C -36 66 -18 44 -2 22 Z" fill="url(#gf-${variant}-ribbon)"/>
      <path d="M 8 12 C 40 38 64 61 92 82 L 58 88 C 36 66 18 44 2 22 Z" fill="url(#gf-${variant}-ribbon)"/>
      <rect x="-21" y="-12" width="42" height="36" rx="12" fill="url(#gf-${variant}-ribbon)" stroke="${stroke}" stroke-width="1.4"/>
    </g>

    <!-- 正面铭牌 -->
    <rect x="232" y="392" width="296" height="72" rx="8" fill="${v2 ? '#07162E' : '#7E3A1D'}" stroke="${accent}" stroke-opacity=".85" stroke-width="1.6"/>
    <text x="382" y="424" text-anchor="middle" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="23" font-weight="700" letter-spacing="7" fill="${ink}">栖木 · 晨露修护精华</text>
    <text x="382" y="448" text-anchor="middle" font-family="Georgia, serif" font-size="10.5" letter-spacing="3.2" fill="${v2 ? '#E6C17B' : '#F6D9B8'}">FIRST EDITION GIFT SET</text>
  </svg>`;
}

const BASE_CSS = `
*{margin:0;padding:0;box-sizing:border-box;}
html,body{width:${W}px;height:${H}px;overflow:hidden;}
body{font-family:var(--sans);color:var(--ink);-webkit-font-smoothing:antialiased;text-rendering:geometricPrecision;}
.stage{position:relative;width:${W}px;height:${H}px;overflow:hidden;background:linear-gradient(135deg,var(--bg1) 0%,var(--bg2) 52%,var(--bg3) 100%);}
.stage::before{content:"";position:absolute;inset:0;background:radial-gradient(1200px 720px at 78% 28%,var(--glow) 0%,transparent 62%),radial-gradient(900px 620px at 8% 92%,var(--glow2) 0%,transparent 62%);pointer-events:none;}
.vignette{position:absolute;inset:0;background:radial-gradient(ellipse at 50% 46%,transparent 48%,var(--vignette) 100%);pointer-events:none;z-index:14;}
.frame{position:absolute;inset:28px;border:1px solid var(--line);border-radius:26px;pointer-events:none;z-index:16;}
.frame::before{content:"";position:absolute;inset:9px;border:1px solid var(--line);border-radius:19px;opacity:.34;}

.topbar{position:absolute;left:92px;right:92px;top:54px;height:62px;display:flex;align-items:center;justify-content:space-between;z-index:30;}
.brand{display:flex;align-items:center;gap:14px;color:var(--ink);}
.brand .mark{width:38px;height:38px;display:flex;align-items:center;justify-content:center;}
.brand-name{font-size:23px;font-weight:700;letter-spacing:4px;line-height:1.1;}
.brand-name .en{font-family:var(--serif);font-weight:400;font-style:italic;letter-spacing:3px;font-size:20px;color:var(--accent-ink);margin-left:5px;}
.brand-sub{margin-top:5px;font-size:13px;letter-spacing:2.4px;color:var(--ink-soft);opacity:.82;}
.shotmeta{display:flex;align-items:center;gap:17px;}
.shotindex{font-family:var(--en);font-size:27px;font-weight:600;letter-spacing:3px;line-height:1;color:var(--ink);}
.meta-dot{width:5px;height:5px;border-radius:50%;background:var(--accent);opacity:.9;}
.meta-dur{font-family:var(--sans);font-size:19px;font-weight:500;letter-spacing:2px;color:var(--ink-soft);opacity:.9;white-space:nowrap;}
.meta-title{font-size:24px;font-weight:600;letter-spacing:4px;color:var(--ink);}
.meta-sep{width:1px;height:24px;background:var(--line-strong);margin:0 6px;}
.verstamp{font-size:19px;font-weight:700;letter-spacing:2px;padding:9px 20px 8px;border-radius:999px;background:var(--stamp-bg);color:var(--stamp-ink);box-shadow:0 5px 18px var(--stamp-shadow);white-space:nowrap;}
.toprule{position:absolute;left:92px;right:92px;top:130px;height:1px;background:linear-gradient(90deg,var(--line-strong),var(--line) 46%,transparent 88%);z-index:25;}

.footbar{position:absolute;left:92px;right:92px;bottom:${FOOTER_BOTTOM}px;height:24px;display:flex;align-items:center;justify-content:space-between;z-index:30;font-size:17px;letter-spacing:2.6px;color:var(--ink-soft);opacity:.8;}
.footbar .fnote{display:flex;align-items:center;gap:12px;}
.footbar .fdash{width:28px;height:1px;background:var(--line-strong);display:inline-block;}

.eyebrow{display:inline-flex;align-items:center;gap:16px;font-size:21px;font-weight:600;letter-spacing:4px;color:var(--accent-ink);text-transform:uppercase;}
.eyebrow::before{content:"";display:block;width:46px;height:2px;background:var(--accent);opacity:.9;}
h1{margin-top:30px;font-size:96px;line-height:1.17;font-weight:700;letter-spacing:3px;color:var(--ink);}
h1 em{font-style:normal;color:var(--accent-ink);}
.lead{margin-top:32px;font-size:30px;line-height:1.72;letter-spacing:1.2px;color:var(--ink-soft);font-weight:400;}
.pills{display:flex;flex-wrap:wrap;gap:14px;margin-top:34px;}
.pill{display:inline-flex;align-items:center;gap:10px;padding:11px 23px 10px;border-radius:999px;border:1px solid var(--line-strong);background:var(--chip-bg);font-size:20px;letter-spacing:2.2px;color:var(--ink);font-weight:500;}
.pill b{color:var(--accent-ink);font-weight:700;}
.pill .dot{width:6px;height:6px;border-radius:50%;background:var(--accent);}
.copy{position:absolute;z-index:20;}
.copy .lead strong{color:var(--ink);font-weight:600;}

.bottle-svg{display:block;width:100%;height:auto;overflow:visible;}
.leaf{position:absolute;z-index:1;pointer-events:none;}
.leaf svg{display:block;width:100%;height:auto;}

/* ---------- 01 开场 ---------- */
.s01 .sunwrap{position:absolute;right:176px;top:196px;width:740px;height:740px;z-index:2;}
.s01 .sunhalo{position:absolute;inset:-40px;border-radius:50%;background:radial-gradient(circle,var(--halo) 0%,var(--glow) 32%,transparent 68%);filter:blur(2px);}
.s01 .sunring{position:absolute;border-radius:50%;border:1px solid var(--ring);left:50%;top:50%;transform:translate(-50%,-50%);}
.s01 .sunring.r1{width:600px;height:600px;opacity:.55;}
.s01 .sunring.r2{width:676px;height:676px;opacity:.3;border-style:dashed;}
.s01 .sun{position:absolute;left:140px;top:140px;width:460px;height:460px;border-radius:50%;background:radial-gradient(circle at 37% 33%,var(--sun1) 0%,var(--sun2) 52%,var(--sun3) 100%);box-shadow:0 0 90px var(--sun-glow),0 0 210px var(--sun-glow),inset -18px -24px 60px var(--sun-inset);}
.s01 .sun::after{content:"";position:absolute;inset:18px;border-radius:50%;border:1px solid rgba(255,255,255,.32);}
.s01 .hills{position:absolute;left:0;right:0;bottom:0;width:1920px;height:470px;z-index:3;}
.s01 .leaf-right{right:-60px;top:118px;width:500px;opacity:.4;filter:blur(2.2px);transform:rotate(20deg);z-index:3;}
.s01 .leaf-left{left:-120px;bottom:20px;width:470px;opacity:.2;filter:blur(4px);transform:rotate(-38deg);}
.s01 .dew{position:absolute;border-radius:50%;background:radial-gradient(circle at 32% 28%,rgba(255,255,255,.96) 0%,rgba(255,255,255,.3) 26%,rgba(255,255,255,.04) 56%,rgba(255,255,255,.24) 100%);box-shadow:inset -6px -8px 14px rgba(0,0,0,.14),0 10px 26px rgba(0,0,0,.14),0 0 18px var(--dew-glow);z-index:6;}
.s01 .dew.d1{right:312px;top:322px;width:62px;height:62px;}
.s01 .dew.d2{right:668px;top:462px;width:34px;height:34px;}
.s01 .dew.d3{right:250px;top:704px;width:24px;height:24px;}
.s01 .dew.d4{right:790px;top:286px;width:16px;height:16px;}
.s01 .dew.d5{right:508px;top:812px;width:13px;height:13px;opacity:.8;}
.s01 .spark{position:absolute;border-radius:50%;background:var(--spark);z-index:5;filter:blur(.3px);}
.s01 .copy{left:104px;top:244px;width:880px;}
.s01 h1{font-size:102px;letter-spacing:4px;}
.s01 .lead{font-size:30px;margin-top:34px;max-width:720px;}

/* ---------- 02 痛点 ---------- */
.s02 .barrierwrap{position:absolute;right:118px;top:140px;width:760px;height:770px;z-index:4;transform:scale(.84);transform-origin:top right;}
.s02 .barrier-halo{position:absolute;inset:16px;border-radius:50%;background:radial-gradient(circle,var(--disc-halo) 0%,transparent 66%);}
.s02 .bdisc{position:absolute;left:110px;top:104px;width:540px;height:540px;border-radius:50%;background:radial-gradient(circle at 33% 25%,var(--disc1) 0%,var(--disc2) 54%,var(--disc3) 100%);box-shadow:inset 0 0 0 2px var(--disc-edge),inset -32px -44px 84px rgba(0,0,0,.28),inset 20px 24px 60px rgba(255,255,255,.18),0 46px 100px rgba(0,0,0,.28),0 0 110px var(--glow);}
.s02 .bring{position:absolute;border-radius:50%;left:50%;top:50%;transform:translate(-50%,-50%);border:1px solid var(--ring);}
.s02 .bring.b1{width:600px;height:600px;top:374px;opacity:.55;}
.s02 .bring.b2{width:690px;height:690px;top:374px;opacity:.28;border-style:dashed;}
.s02 .crack-svg{position:absolute;left:0;top:0;width:760px;height:770px;overflow:visible;}
.s02 .callout{position:absolute;left:-16px;top:50px;z-index:6;display:inline-flex;align-items:center;gap:10px;padding:12px 22px;border-radius:999px;background:var(--stamp-bg);color:var(--stamp-ink);font-size:19px;font-weight:600;letter-spacing:2.2px;box-shadow:0 12px 28px var(--stamp-shadow);transform:rotate(-3deg);}
.s02 .callout .pulse{width:9px;height:9px;border-radius:50%;background:var(--callout-dot);}
.s02 .leaf-bg{left:-130px;bottom:20px;width:430px;opacity:.16;filter:blur(5px);transform:rotate(-30deg);}
.s02 .leaf-bg2{right:-80px;top:60px;width:360px;opacity:.16;filter:blur(4px);transform:rotate(40deg);}
.s02 .copy{left:104px;top:236px;width:850px;}
.s02 h1{font-size:98px;}
.s02 .lead{font-size:29px;margin-top:32px;}
.s02 .pills{margin-top:36px;}

/* ---------- 03 产品 ---------- */
.s03 .halo{position:absolute;left:1040px;top:150px;width:760px;height:760px;border-radius:50%;background:radial-gradient(circle,var(--halo) 0%,var(--halo-soft) 38%,transparent 68%);z-index:1;}
.s03 .orbit{position:absolute;left:1088px;top:206px;width:660px;height:660px;border-radius:50%;border:1px solid var(--ring);opacity:.55;z-index:2;}
.s03 .orbit.o2{left:1120px;top:238px;width:596px;height:596px;border-style:dashed;opacity:.34;}
.s03 .leaf-l{right:604px;top:240px;width:410px;opacity:.5;filter:blur(1.8px);transform:rotate(-30deg);z-index:2;}
.s03 .leaf-r{right:34px;top:150px;width:470px;opacity:.46;filter:blur(2.2px);transform:rotate(28deg);z-index:2;}
.s03 .floorglow{position:absolute;left:900px;right:80px;top:866px;height:90px;border-radius:50%;background:radial-gradient(ellipse,var(--floor-glow) 0%,transparent 68%);z-index:2;}
.s03 .floorline{position:absolute;left:900px;right:86px;top:904px;height:1px;background:linear-gradient(90deg,transparent,var(--line-strong) 28%,var(--line-strong) 72%,transparent);z-index:2;}
.s03 .product-stage{position:absolute;right:150px;bottom:292px;width:620px;z-index:8;}
.s03 .copy{left:104px;top:212px;width:880px;}
.s03.v2 .copy{top:156px;}
.s03 .newtag{display:inline-flex;align-items:center;gap:10px;margin:0 0 0 18px;padding:9px 20px;border-radius:8px;background:var(--tag-bg);color:var(--tag-ink);font-size:19px;font-weight:700;letter-spacing:2.4px;box-shadow:0 8px 22px rgba(0,0,0,.22);vertical-align:2px;}
.s03 h1{font-size:94px;letter-spacing:4px;}
.s03 h1 .thin{font-family:var(--serif);font-style:italic;font-weight:400;font-size:64px;letter-spacing:1px;color:var(--accent-ink);display:block;margin-top:4px;}
.s03 .lead{margin-top:20px;font-size:29px;}
.s03 .specrow{display:flex;align-items:center;gap:26px;margin-top:26px;}
.s03 .spec{display:flex;flex-direction:column;gap:5px;}
.s03 .spec .k{font-family:var(--en);font-size:28px;font-weight:600;letter-spacing:1px;color:var(--ink);}
.s03 .spec .v{font-size:17px;letter-spacing:2.4px;color:var(--ink-soft);}
.s03 .specdiv{width:1px;height:44px;background:var(--line-strong);}

/* ---------- 04 工艺 ---------- */
.s04 .leaf-bg{right:-120px;top:60px;width:520px;opacity:.3;filter:blur(3px);transform:rotate(34deg);}
.s04 .leaf-bg2{left:-150px;bottom:10px;width:430px;opacity:.14;filter:blur(5px);transform:rotate(-28deg);}
.s04 .craft{position:absolute;right:126px;top:95px;width:730px;height:693.5px;z-index:5;}
.s04 .craft svg{display:block;width:100%;height:100%;overflow:visible;}
.s04 .copy{left:104px;top:224px;width:830px;}
.s04 h1{font-size:96px;}
.s04 .lead{margin-top:30px;font-size:29px;}
.s04 .metrics{display:flex;align-items:stretch;gap:30px;margin-top:40px;}
.s04 .metric{display:flex;flex-direction:column;gap:6px;padding-left:18px;border-left:2px solid var(--accent);}
.s04 .metric .num{font-family:var(--en);font-size:36px;font-weight:600;letter-spacing:1px;color:var(--ink);line-height:1.1;}
.s04 .metric .lab{font-size:18px;letter-spacing:2.6px;color:var(--ink-soft);}

/* ---------- 05 场景 ---------- */
.s05 .leaf-bg{left:-140px;top:160px;width:460px;opacity:.16;filter:blur(4px);transform:rotate(-24deg);}
.s05 .window{position:absolute;left:834px;top:150px;right:80px;bottom:294px;border-radius:300px 300px 20px 20px;overflow:hidden;border:2px solid var(--win-frame);box-shadow:0 36px 90px rgba(0,0,0,.3),inset 0 0 0 11px rgba(255,255,255,.06);background:linear-gradient(180deg,var(--sky1) 0%,var(--sky2) 46%,var(--sky3) 100%);z-index:2;}
.s05 .win-glow{position:absolute;inset:0;background:radial-gradient(600px 500px at 72% 56%,var(--sky-glow) 0%,transparent 66%);}
.s05 .win-sun{position:absolute;right:190px;bottom:238px;width:300px;height:300px;border-radius:50%;background:radial-gradient(circle at 38% 34%,var(--sun1) 0%,var(--sun2) 54%,var(--sun3) 100%);box-shadow:0 0 100px var(--sun-glow),0 0 220px var(--sun-glow);}
.s05 .win-sun::after{content:"";position:absolute;inset:84px;border-radius:50%;border:1px solid rgba(255,255,255,.3);opacity:.65;}
.s05 .skyline{position:absolute;left:0;right:0;bottom:0;height:330px;width:100%;}
.s05 .skyline svg{display:block;width:100%;height:100%;}
.s05 .wintag{position:absolute;left:66px;top:206px;z-index:5;display:inline-flex;align-items:center;gap:10px;padding:10px 20px;border-radius:999px;background:var(--glass-bg);border:1px solid var(--line-strong);color:var(--ink);font-size:18px;letter-spacing:2.4px;backdrop-filter:blur(8px);white-space:nowrap;}
.s05 .wintag .dot{width:7px;height:7px;border-radius:50%;background:var(--accent);}
.s05 .winbar-v{position:absolute;top:0;bottom:0;width:3px;background:var(--win-frame);opacity:.6;z-index:6;}
.s05 .winbar-v.v1{left:33.4%;}
.s05 .winbar-v.v2{left:66.7%;}
.s05 .winbar-h{position:absolute;left:0;right:0;top:22%;height:3px;background:var(--win-frame);opacity:.32;z-index:6;}
.s05 .win-arch{position:absolute;inset:24px;border-radius:272px 272px 12px 12px;border:1px solid var(--line-strong);opacity:.42;z-index:7;pointer-events:none;}
.s05 .sill{position:absolute;left:772px;right:40px;top:722px;height:64px;border-radius:16px;background:linear-gradient(180deg,var(--sill1) 0%,var(--sill2) 100%);box-shadow:0 24px 44px rgba(0,0,0,.32),inset 0 1px 0 rgba(255,255,255,.24);z-index:10;}
.s05 .bag{position:absolute;left:968px;bottom:352px;width:330px;z-index:12;filter:drop-shadow(0 20px 26px rgba(0,0,0,.3));}
.s05 .bag svg{display:block;width:100%;height:auto;}
.s05 .mini-wrap{position:absolute;left:1394px;bottom:354px;width:214px;z-index:13;filter:drop-shadow(0 16px 20px rgba(0,0,0,.26));}
.s05 .copy{left:104px;top:224px;width:720px;}
.s05 h1{font-size:100px;}
.s05 .lead{margin-top:32px;font-size:30px;}
.s05 .pills{margin-top:36px;}

/* ---------- 06 收尾 ---------- */
.s06 .halo{position:absolute;right:120px;top:180px;width:880px;height:760px;border-radius:50%;background:radial-gradient(ellipse,var(--halo) 0%,var(--halo-soft) 40%,transparent 70%);z-index:1;}
.s06 .ring{position:absolute;border-radius:50%;border:1px solid var(--ring);z-index:2;}
.s06 .ring.r1{right:280px;top:250px;width:600px;height:600px;opacity:.5;}
.s06 .ring.r2{right:220px;top:190px;width:720px;height:720px;opacity:.26;border-style:dashed;}
.s06 .leaf-l{right:720px;top:120px;width:390px;opacity:.38;filter:blur(2.4px);transform:rotate(-32deg);z-index:2;}
.s06 .leaf-r{right:-90px;top:80px;width:470px;opacity:.36;filter:blur(2.8px);transform:rotate(26deg);z-index:2;}
.s06 .floor{position:absolute;left:900px;right:70px;top:788px;height:1px;background:linear-gradient(90deg,transparent,var(--line-strong) 28%,var(--line-strong) 74%,transparent);z-index:3;}
.s06 .floorglow{position:absolute;left:880px;right:80px;top:738px;height:80px;border-radius:50%;background:radial-gradient(ellipse,var(--floor-glow) 0%,transparent 68%);z-index:1;}
.s06 .gift-wrap{position:absolute;right:150px;bottom:296px;width:600px;z-index:6;}
.s06 .gift-svg{display:block;width:100%;height:auto;}
.s06 .gift-bottle{position:absolute;right:655px;bottom:300px;width:290px;z-index:8;}
.s06 .gift-bottle .bottle-svg{filter:drop-shadow(0 22px 24px rgba(0,0,0,.28));}
.s06 .spark{position:absolute;border-radius:50%;background:var(--spark);z-index:5;filter:blur(.3px);}
.s06 .copy{left:104px;top:206px;width:840px;}
.s06 h1{font-size:94px;}
.s06 .lead{margin-top:24px;font-size:29px;}
.s06 .cta{margin-top:28px;display:inline-flex;align-items:center;gap:14px;padding:20px 36px 19px;border-radius:999px;background:var(--cta-bg);color:var(--cta-ink);font-size:25px;font-weight:700;letter-spacing:3px;box-shadow:0 16px 34px var(--cta-shadow);}
.s06 .cta .arrow{font-family:var(--en);font-size:26px;font-weight:400;letter-spacing:0;}
.s06 .tiny{margin-top:12px;font-size:17px;letter-spacing:2.2px;color:var(--ink-soft);opacity:.78;}
`;

const THEMES = {
  v1: `
    --sans:"Microsoft YaHei","DengXian","Segoe UI",sans-serif;
    --en:"Bahnschrift","Segoe UI",sans-serif;
    --serif:"Georgia","Times New Roman",serif;
    --bg1:#FCF3E6;--bg2:#F1D4B0;--bg3:#E1A067;
    --ink:#492817;--ink-soft:rgba(73,40,23,.76);
    --accent:#B4532A;--accent-ink:#A3401C;--accent-2:#D6824A;
    --line:rgba(73,40,23,.24);--line-strong:rgba(73,40,23,.44);
    --chip-bg:rgba(255,249,240,.55);
    --glow:rgba(255,233,202,.9);--glow2:rgba(203,116,64,.34);
    --vignette:rgba(116,58,26,.3);
    --stamp-bg:#4A2817;--stamp-ink:#FFF2E2;--stamp-shadow:rgba(74,40,23,.28);
    --ring:rgba(98,50,24,.4);
    --halo:rgba(255,236,204,.96);--halo-soft:rgba(255,214,160,.55);
    --sun1:#FFF9EF;--sun2:#FFD9A8;--sun3:#EFA364;--sun-glow:rgba(255,186,112,.72);--sun-inset:rgba(184,84,38,.32);
    --hill-a:rgba(201,122,74,.52);--hill-b:rgba(177,97,56,.64);--hill-c:rgba(147,74,41,.8);
    --dew-glow:rgba(255,236,204,.6);--spark:rgba(255,250,238,.88);
    --leaf-a:#8C7A45;--leaf-b:#5C5A35;
    --disc-halo:rgba(255,224,184,.78);
    --disc1:#FFEAD4;--disc2:#E8A36C;--disc3:#B85C33;--disc-edge:rgba(255,244,228,.55);
    --callout-dot:#E08850;
    --table-line:rgba(92,46,22,.35);--floor-glow:rgba(255,224,182,.6);
    --tag-bg:#4A2817;--tag-ink:#FFF2E2;
    --win-frame:#6B4329;--sky1:#FBEFD9;--sky2:#F6CE9D;--sky3:#E7A56E;--sky-glow:rgba(255,232,192,.8);
    --sky-sil1:rgba(132,72,40,.5);--sky-sil2:rgba(92,48,26,.8);--sky-win:#FFE8BC;--sky-haze:rgba(255,224,178,.28);
    --glass-bg:rgba(255,246,232,.56);
    --sill1:#C68052;--sill2:#9A5530;
    --cta-bg:#4A2817;--cta-ink:#FFF1DF;--cta-shadow:rgba(74,40,23,.3);
  `,
  v2: `
    --sans:"Microsoft YaHei","DengXian","Segoe UI",sans-serif;
    --en:"Bahnschrift","Segoe UI",sans-serif;
    --serif:"Georgia","Times New Roman",serif;
    --bg1:#050D1A;--bg2:#0B2140;--bg3:#173A69;
    --ink:#F8F0E2;--ink-soft:rgba(244,233,212,.78);
    --accent:#E4BC72;--accent-ink:#F1D08D;--accent-2:#9DC0F2;
    --line:rgba(230,193,123,.28);--line-strong:rgba(230,193,123,.52);
    --chip-bg:rgba(10,28,54,.52);
    --glow:rgba(42,96,165,.72);--glow2:rgba(228,188,114,.18);
    --vignette:rgba(2,6,14,.62);
    --stamp-bg:linear-gradient(135deg,#F2D593,#D8AC5E);--stamp-ink:#0B1B33;--stamp-shadow:rgba(0,0,0,.4);
    --ring:rgba(230,193,123,.42);
    --halo:rgba(228,188,114,.36);--halo-soft:rgba(57,112,184,.28);
    --sun1:#FFFBEF;--sun2:#F7DFA8;--sun3:#D2A253;--sun-glow:rgba(240,196,120,.62);--sun-inset:rgba(120,82,30,.3);
    --hill-a:rgba(16,48,86,.72);--hill-b:rgba(9,29,55,.86);--hill-c:rgba(4,13,26,.96);
    --dew-glow:rgba(228,188,114,.5);--spark:rgba(246,220,166,.92);
    --leaf-a:#1E5560;--leaf-b:#0C2A3C;
    --disc-halo:rgba(60,118,190,.5);
    --disc1:#1E4C86;--disc2:#102B52;--disc3:#07162C;--disc-edge:rgba(230,193,123,.7);
    --callout-dot:#E4BC72;
    --table-line:rgba(230,193,123,.32);--floor-glow:rgba(228,188,114,.16);
    --tag-bg:linear-gradient(135deg,#F2D593,#D8AC5E);--tag-ink:#0B1B33;
    --win-frame:#D8B06A;--sky1:#0A1C35;--sky2:#183B67;--sky3:#3E6190;--sky-glow:rgba(228,188,114,.28);
    --sky-sil1:rgba(10,28,56,.8);--sky-sil2:rgba(3,10,22,.96);--sky-win:#F0CF8B;--sky-haze:rgba(228,188,114,.1);
    --glass-bg:rgba(8,24,48,.56);
    --sill1:#1A3458;--sill2:#0A1A30;
    --cta-bg:linear-gradient(135deg,#F2D593,#D8AC5E);--cta-ink:#0B1B33;--cta-shadow:rgba(0,0,0,.42);
  `,
};

function header(variant, idx) {
  const s = SHOTS[idx];
  const stamp = variant === 'v1' ? 'V1 初稿 · 暖橙' : 'V2 重做 · 深蓝金';
  return `<header class="topbar">
    <div class="brand">
      <div class="mark">${LOGO_MARK}</div>
      <div>
        <div class="brand-name">栖木<span class="en">QIMU</span></div>
        <div class="brand-sub">晨露修护精华 · 30ml 宣发分镜（虚构示例品牌）</div>
      </div>
    </div>
    <div class="shotmeta">
      <span class="shotindex">SHOT ${s.no} / 06</span>
      <span class="meta-dot"></span>
      <span class="meta-dur">时长随配音对齐</span>
      <span class="meta-sep"></span>
      <span class="meta-title">${esc(s.title)}</span>
      <span class="meta-sep"></span>
      <span class="verstamp">${stamp}</span>
    </div>
  </header>
  <div class="toprule"></div>`;
}

function footer(variant) {
  return `<footer class="footbar" data-footer="1">
    <span class="fnote"><span class="fdash"></span>品牌 / 电商 6 镜宣发合规成片线 · 分镜概念帧</span>
    <span>离线演示样板 · 非 AI 实时生成 · ${variant === 'v1' ? '旧版暖橙初稿' : '新版深蓝金重做'}</span>
  </footer>`;
}

function sunScene(variant) {
  const sparksV2 = variant === 'v2' ? [
    [1080, 250, 6], [1690, 300, 5], [1520, 800, 4], [970, 520, 4], [1210, 640, 3], [1780, 760, 5],
  ].map(([x, y, r]) => `<span class="spark" style="left:${x}px;top:${y}px;width:${r}px;height:${r}px;opacity:${r >= 5 ? 0.85 : 0.55}"></span>`).join('') : '';
  return `
  <div class="sunwrap">
    <div class="sunhalo"></div>
    <div class="sunring r1"></div>
    <div class="sunring r2"></div>
    <div class="sun"></div>
  </div>
  ${leafSvg('leaf leaf-right', 'b')}
  ${leafSvg('leaf leaf-left', 'a')}
  <svg class="hills" viewBox="0 0 1920 470" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient id="s01-h1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--hill-a)"/><stop offset="1" stop-color="var(--hill-a)" stop-opacity=".22"/></linearGradient>
      <linearGradient id="s01-h2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--hill-b)"/><stop offset="1" stop-color="var(--hill-b)" stop-opacity=".45"/></linearGradient>
      <linearGradient id="s01-h3" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--hill-c)"/><stop offset="1" stop-color="var(--hill-c)" stop-opacity=".8"/></linearGradient>
    </defs>
    <path d="M0 190 C 240 140 420 214 660 184 C 900 150 1080 70 1320 112 C 1560 154 1730 96 1920 130 L 1920 470 L 0 470 Z" fill="url(#s01-h1)"/>
    <path d="M0 276 C 230 228 500 292 760 256 C 1030 214 1250 150 1500 206 C 1680 246 1810 220 1920 236 L 1920 470 L 0 470 Z" fill="url(#s01-h2)"/>
    <path d="M0 356 C 280 310 560 372 840 342 C 1130 310 1380 264 1630 312 C 1770 338 1850 334 1920 326 L 1920 470 L 0 470 Z" fill="url(#s01-h3)"/>
  </svg>
  <div class="dew d1"></div><div class="dew d2"></div><div class="dew d3"></div><div class="dew d4"></div><div class="dew d5"></div>
  ${sparksV2}
  <div class="copy" data-subtitle-fg="copy">
    <div class="eyebrow">01 · 开场 / Opening</div>
    <h1>每个清晨<br><em>都值得温柔以待</em></h1>
    <p class="lead">第一缕晨光落在肌肤上，<strong>唤醒一天的从容</strong>。晨露微光里，给自己一场温柔的晨间仪式。</p>
    <div class="pills">
      <span class="pill"><span class="dot"></span>晨间氛围</span>
      <span class="pill"><span class="dot"></span>晨露 · 柔光</span>
      <span class="pill"><span class="dot"></span>温柔开场</span>
    </div>
  </div>`;
}

function tensionScene(variant) {
  const v2 = variant === 'v2';
  return `
  ${leafSvg('leaf leaf-bg', 'a')}
  ${leafSvg('leaf leaf-bg2', 'b')}
  <div class="barrierwrap" data-subtitle-fg="barrier-visual">
    <div class="barrier-halo"></div>
    <div class="bring b2"></div>
    <div class="bring b1"></div>
    <div class="bdisc"></div>
    <div class="callout"><span class="pulse"></span>换季信号 · 屏障告急</div>
    <svg class="crack-svg" viewBox="0 0 760 770" aria-hidden="true">
      <defs>
        <linearGradient id="s02-drop" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="${v2 ? '#FFF3D6' : '#FFF4DE'}"/>
          <stop offset=".45" stop-color="${v2 ? '#F0CF8B' : '#FFD08E'}"/>
          <stop offset="1" stop-color="${v2 ? '#B88A3C' : '#D0713A'}"/>
        </linearGradient>
        <linearGradient id="s02-liquid" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="${v2 ? '#FFE8BB' : '#FFE6C6'}"/>
          <stop offset="1" stop-color="${v2 ? '#D0A255' : '#D57A43'}"/>
        </linearGradient>
        <filter id="s02-glow" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="12"/></filter>
      </defs>
      <g fill="none" stroke="${v2 ? 'rgba(238,205,140,.78)' : 'rgba(88,40,18,.5)'}" stroke-linecap="round" stroke-linejoin="round">
        <path d="M 380 388 L 330 322 L 292 306 L 262 248 M 330 322 L 350 260 L 334 208 M 330 322 L 268 344 L 214 326 L 160 350" stroke-width="3"/>
        <path d="M 380 388 L 438 332 L 490 316 L 520 262 M 438 332 L 432 268 L 452 218 M 490 316 L 544 342 L 594 326 L 636 352" stroke-width="2.6"/>
        <path d="M 380 388 L 332 438 L 286 474 L 252 524 M 332 438 L 344 512 L 320 566 M 286 474 L 228 484 L 190 512" stroke-width="2.4"/>
        <path d="M 380 388 L 432 444 L 482 480 L 512 532 M 432 444 L 422 516 L 450 560 M 482 480 L 542 490 L 586 520" stroke-width="2.4"/>
        <path d="M 320 300 C 310 280 300 272 286 260 M 472 300 C 486 278 496 268 512 254 M 310 470 C 290 490 280 502 264 520 M 478 470 C 500 488 512 500 528 522" stroke-width="1.5" opacity=".6"/>
      </g>
      <circle cx="380" cy="388" r="96" fill="url(#s02-liquid)" opacity=".28" filter="url(#s02-glow)"/>
      <path d="M 380 292 C 344 350 316 392 316 432 A 64 64 0 0 0 444 432 C 444 392 416 350 380 292 Z" fill="url(#s02-drop)" stroke="rgba(255,255,255,.55)" stroke-width="2"/>
      <ellipse cx="360" cy="414" rx="17" ry="27" fill="#FFFFFF" opacity=".48" transform="rotate(-18 360 414)"/>
      <circle cx="400" cy="458" r="9" fill="#FFFFFF" opacity=".32"/>
      <g fill="${v2 ? 'rgba(230,193,123,.85)' : 'rgba(126,62,30,.6)'}">
        <path d="M 118 648 l 28 -12 l 6 24 z" opacity=".7"/>
        <path d="M 612 700 l 24 -7 l 2 22 z" opacity=".55"/>
        <path d="M 150 252 l 20 -10 l 4 20 z" opacity=".5"/>
        <path d="M 640 214 l 16 -12 l 7 17 z" opacity=".45"/>
      </g>
    </svg>
  </div>
  <div class="copy" data-subtitle-fg="copy">
    <div class="eyebrow">02 · 痛点 / Tension</div>
    <h1>换季干燥<br><em>上妆卡粉？</em></h1>
    <p class="lead">干燥、紧绷、卡粉，很多时候是肌肤在提醒你：<br><strong>该换一套更温和的日常护理。</strong></p>
    <div class="pills">
      <span class="pill"><span class="dot"></span>干燥紧绷</span>
      <span class="pill"><span class="dot"></span>起皮卡粉</span>
      <span class="pill"><span class="dot"></span>屏障脆弱</span>
    </div>
  </div>`;
}

function productScene(variant) {
  const v2 = variant === 'v2';
  return `
  <div class="halo"></div>
  <div class="orbit"></div>
  <div class="orbit o2"></div>
  ${leafSvg('leaf leaf-l', 'b')}
  ${leafSvg('leaf leaf-r', 'a')}
  <div class="floorglow"></div>
  <div class="floorline"></div>
  ${v2 ? '<span class="spark" style="right:300px;top:250px;width:7px;height:7px;background:var(--spark);position:absolute;border-radius:50%;z-index:4"></span><span class="spark" style="right:770px;top:420px;width:5px;height:5px;background:var(--spark);position:absolute;border-radius:50%;z-index:4"></span><span class="spark" style="right:180px;top:690px;width:6px;height:6px;background:var(--spark);position:absolute;border-radius:50%;z-index:4"></span>' : ''}
  <div class="copy" data-subtitle-fg="copy">
    <div class="eyebrow">03 · 产品 / Hero</div>
    ${v2 ? '<div class="newtag">新主视觉 · V2 深蓝金 VI</div>' : ''}
    <h1>栖木<br>晨露修护精华${v2 ? '<span class="thin">Morning Dew Serum · 30ml</span>' : ''}</h1>
    <p class="lead">三重植物精粹，质地清爽不黏腻。<br>${v2 ? '深蓝玻璃瓶身与金色光影，呈现新版 VI 的克制与高级。' : '每一次按压，都是一场温和的晨间护理。'}</p>
    <div class="specrow">
      <div class="spec"><span class="k">30ml</span><span class="v">日常装规格</span></div>
      <span class="specdiv"></span>
      <div class="spec"><span class="k">三重植萃</span><span class="v">植物精粹复配</span></div>
      <span class="specdiv"></span>
      <div class="spec"><span class="k">清爽不黏腻</span><span class="v">通勤晨间护理</span></div>
    </div>
  </div>
  <div class="product-stage" data-subtitle-fg="product-bottle">${serumBottle(`b03-${variant}`, variant)}</div>`;
}

function craftScene(variant) {
  const v2 = variant === 'v2';
  const gold = v2 ? '#E6C17B' : '#9E4A24';
  const dotFill = v2 ? '#E6C17B' : '#8C3F1E';
  const cardFill = v2 ? 'rgba(24,58,104,.42)' : 'rgba(255,247,236,.42)';
  const cardStroke = v2 ? 'rgba(230,193,123,.6)' : 'rgba(110,56,28,.4)';
  const nodes = Array.from({ length: 12 }, (_, i) => {
    const a = (-90 + i * 30) * Math.PI / 180;
    const cx = 490 + 235 * Math.cos(a);
    const cy = 390 + 235 * Math.sin(a);
    return `<g><circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${i % 3 === 0 ? 11 : 7}" fill="${dotFill}"/><circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${i % 3 === 0 ? 19 : 14}" fill="none" stroke="${gold}" stroke-opacity=".45" stroke-width="1"/></g>`;
  }).join('');
  return `
  ${leafSvg('leaf leaf-bg', 'b')}
  ${leafSvg('leaf leaf-bg2', 'a')}
  <div class="craft" data-subtitle-fg="craft-meter">
    <svg viewBox="0 0 800 760" aria-label="低温萃取滴管与 12 道品控刻度环">
      <defs>
        <linearGradient id="s04-disc" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="${v2 ? '#1A4279' : '#FFF6E9'}"/>
          <stop offset="1" stop-color="${v2 ? '#08172E' : '#E9B687'}"/>
        </linearGradient>
        <linearGradient id="s04-liquid" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="${v2 ? '#FFF1D4' : '#FFE7C4'}"/>
          <stop offset="1" stop-color="${v2 ? '#D2A253' : '#C56A33'}"/>
        </linearGradient>
        <linearGradient id="s04-goldtext" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="${v2 ? '#FBE9BD' : '#B4532A'}"/>
          <stop offset="1" stop-color="${v2 ? '#CFA156' : '#8C3F1E'}"/>
        </linearGradient>
        <radialGradient id="s04-glow" cx=".5" cy=".5" r=".5">
          <stop offset="0" stop-color="${v2 ? 'rgba(228,188,114,.36)' : 'rgba(255,235,205,.8)'}"/>
          <stop offset="1" stop-color="${v2 ? 'rgba(228,188,114,0)' : 'rgba(255,235,205,0)'}"/>
        </radialGradient>
        <filter id="s04-blur" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="10"/></filter>
      </defs>
      <circle cx="490" cy="390" r="360" fill="url(#s04-glow)"/>
      <circle cx="490" cy="390" r="314" fill="none" stroke="${gold}" stroke-opacity=".26" stroke-width="1.3" stroke-dasharray="3 13"/>
      <circle cx="490" cy="390" r="278" fill="none" stroke="${gold}" stroke-opacity=".4" stroke-width="1.6"/>
      <circle cx="490" cy="390" r="235" fill="url(#s04-disc)" fill-opacity=".88" stroke="${gold}" stroke-opacity=".7" stroke-width="2"/>
      <circle cx="490" cy="390" r="196" fill="none" stroke="${gold}" stroke-opacity=".35" stroke-width="1.3"/>
      <circle cx="490" cy="390" r="235" fill="none" stroke="#FFFFFF" stroke-opacity=".24" stroke-width="7" stroke-dasharray="2 30"/>
      ${nodes}
      <text x="492" y="414" text-anchor="middle" font-family="Bahnschrift, Segoe UI, sans-serif" font-size="166" font-weight="700" fill="url(#s04-goldtext)">12</text>
      <text x="494" y="464" text-anchor="middle" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="27" font-weight="600" letter-spacing="7" fill="${v2 ? '#F5E7CB' : '#542A17'}">道品控检验</text>
      <text x="491" y="492" text-anchor="middle" font-family="Georgia, serif" font-size="10.5" letter-spacing="2.6" fill="${v2 ? '#E6C17B' : '#9E4A24'}">QUALITY CONTROL · EVERY BATCH</text>

      <!-- 滴管与精华液 -->
      <g>
        <ellipse cx="150" cy="548" rx="146" ry="34" fill="none" stroke="${gold}" stroke-opacity=".3" stroke-width="1.6"/>
        <ellipse cx="150" cy="548" rx="98" ry="22" fill="none" stroke="${gold}" stroke-opacity=".48" stroke-width="1.8"/>
        <ellipse cx="150" cy="548" rx="54" ry="12" fill="url(#s04-liquid)" opacity=".3" filter="url(#s04-blur)"/>
        <ellipse cx="150" cy="548" rx="50" ry="11" fill="none" stroke="${gold}" stroke-opacity=".75" stroke-width="1.8"/>
        <circle cx="150" cy="548" r="4" fill="${gold}"/>
      </g>
      <rect x="108" y="36" width="84" height="118" rx="36" fill="${cardFill}" stroke="${cardStroke}" stroke-width="2"/>
      <rect x="118" y="46" width="64" height="98" rx="28" fill="url(#s04-liquid)" opacity=".92"/>
      <rect x="128" y="58" width="16" height="62" rx="8" fill="#FFFFFF" opacity=".32"/>
      <rect x="124" y="146" width="52" height="20" rx="7" fill="${gold}" opacity=".9"/>
      <rect x="134" y="162" width="32" height="182" rx="16" fill="${cardFill}" stroke="${cardStroke}" stroke-width="2"/>
      <rect x="140" y="222" width="20" height="118" rx="10" fill="url(#s04-liquid)"/>
      <path d="M 140 344 L 160 344 L 153 392 L 147 392 Z" fill="${cardFill}" stroke="${cardStroke}" stroke-width="2"/>
      <path d="M 150 418 C 138 438 130 450 130 462 A 20 20 0 0 0 170 462 C 170 450 162 438 150 418 Z" fill="url(#s04-liquid)" stroke="rgba(255,255,255,.6)" stroke-width="1.4"/>
      <ellipse cx="143" cy="457" rx="4.5" ry="7" fill="#FFFFFF" opacity=".55" transform="rotate(-14 143 457)"/>
      <path d="M 150 492 L 150 530" stroke="${gold}" stroke-opacity=".5" stroke-width="1.6" stroke-dasharray="3 7"/>
      <text x="150" y="620" text-anchor="middle" font-family="Bahnschrift, Segoe UI, sans-serif" font-size="17" letter-spacing="4" fill="${gold}" opacity=".92">LOW-TEMP</text>
      <text x="150" y="646" text-anchor="middle" font-family="Georgia, serif" font-size="11" letter-spacing="2.8" fill="${gold}" opacity=".72">EXTRACTION · 01 DROP</text>
    </svg>
  </div>
  <div class="copy" data-subtitle-fg="copy">
    <div class="eyebrow">04 · 工艺 / Craft</div>
    <h1>低温萃取<br><em>十二道品控</em></h1>
    <p class="lead">每一批，都经过<strong>十二道品控检验</strong>；<br>低温萃取保留植物活性，把稳定留在每一滴里。</p>
    <div class="metrics">
      <div class="metric"><span class="num">12 道</span><span class="lab">品控检验</span></div>
      <div class="metric"><span class="num">低温</span><span class="lab">萃取工艺</span></div>
      <div class="metric"><span class="num">批批</span><span class="lab">留痕可查</span></div>
    </div>
  </div>`;
}

function commuteScene(variant) {
  const v2 = variant === 'v2';
  const bagBody = v2 ? ['#1A3A64', '#0A1C36'] : ['#A85E37', '#6E3A21'];
  const bagFlap = v2 ? ['#2B558E', '#153763'] : ['#D48B58', '#A15A35'];
  const bagMetal = v2 ? '#E4BC72' : '#F3D2A8';
  return `
  ${leafSvg('leaf leaf-bg', 'a')}
  <div class="window" data-subtitle-fg="window-frame">
    <div class="win-glow"></div>
    <div class="win-sun"></div>
    <svg class="skyline" viewBox="0 0 996 330" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 250 L 0 190 L 52 190 L 52 150 L 96 150 L 96 206 L 140 206 L 140 112 L 178 112 L 178 176 L 236 176 L 236 138 L 274 138 L 274 204 L 318 204 L 318 88 L 350 88 L 350 60 L 362 60 L 362 88 L 392 88 L 392 196 L 438 196 L 438 128 L 486 128 L 486 170 L 528 170 L 528 106 L 560 106 L 560 146 L 606 146 L 606 202 L 648 202 L 648 120 L 680 120 L 680 78 L 690 78 L 690 120 L 720 120 L 720 180 L 772 180 L 772 140 L 816 140 L 816 196 L 860 196 L 860 108 L 900 108 L 900 170 L 942 170 L 942 150 L 996 150 L 996 330 L 0 330 Z" fill="var(--sky-sil1)"/>
      <path d="M0 282 L 0 232 L 76 232 L 76 260 L 128 260 L 128 208 L 190 208 L 190 252 L 254 252 L 254 222 L 330 222 L 330 268 L 400 268 L 400 226 L 470 226 L 470 244 L 548 244 L 548 210 L 610 210 L 610 256 L 690 256 L 690 234 L 758 234 L 758 270 L 826 270 L 826 230 L 904 230 L 904 260 L 996 260 L 996 330 L 0 330 Z" fill="var(--sky-sil2)"/>
      <g fill="var(--sky-win)" opacity=".6">
        <rect x="152" y="132" width="8" height="12"/><rect x="166" y="132" width="8" height="12"/><rect x="152" y="152" width="8" height="12"/>
        <rect x="330" y="108" width="8" height="12"/><rect x="330" y="130" width="8" height="12"/><rect x="370" y="112" width="8" height="12"/>
        <rect x="540" y="124" width="7" height="11"/><rect x="540" y="146" width="7" height="11"/><rect x="660" y="138" width="8" height="12"/><rect x="700" y="96" width="7" height="11"/>
        <rect x="872" y="128" width="8" height="12"/><rect x="872" y="150" width="8" height="12"/><rect x="910" y="188" width="7" height="10"/>
      </g>
      <rect x="0" y="296" width="996" height="34" fill="var(--sky-haze)"/>
    </svg>
    <div class="winbar-v v1"></div><div class="winbar-v v2"></div><div class="winbar-h"></div>
    <div class="win-arch"></div>
    <div class="wintag"><span class="dot"></span>窗外 · 清晨 08:00</div>
  </div>
  <div class="sill" data-subtitle-fg="sill"></div>
  <div class="bag" data-subtitle-fg="commute-bag">
    <svg viewBox="0 0 340 300" aria-label="通勤手提包">
      <defs>
        <linearGradient id="bag-body" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bagBody[0]}"/><stop offset="1" stop-color="${bagBody[1]}"/></linearGradient>
        <linearGradient id="bag-flap" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${bagFlap[0]}"/><stop offset="1" stop-color="${bagFlap[1]}"/></linearGradient>
        <linearGradient id="bag-metal" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#8C642A"/><stop offset=".45" stop-color="${bagMetal}"/><stop offset="1" stop-color="#9A7338"/></linearGradient>
      </defs>
      <path d="M 98 132 C 98 38 242 38 242 132" fill="none" stroke="${bagBody[1]}" stroke-width="15" stroke-linecap="round"/>
      <path d="M 98 132 C 98 46 242 46 242 132" fill="none" stroke="${bagFlap[0]}" stroke-width="5" stroke-linecap="round" opacity=".55"/>
      <rect x="34" y="118" width="272" height="168" rx="26" fill="url(#bag-body)"/>
      <rect x="34" y="118" width="272" height="168" rx="26" fill="none" stroke="rgba(255,255,255,.22)" stroke-width="1.6"/>
      <path d="M 34 148 C 110 122 230 122 306 148 L 306 182 C 230 202 110 202 34 182 Z" fill="url(#bag-flap)"/>
      <path d="M 50 150 C 122 130 218 130 290 150" fill="none" stroke="rgba(255,255,255,.28)" stroke-width="1.5" stroke-dasharray="4 5"/>
      <rect x="150" y="158" width="40" height="28" rx="7" fill="url(#bag-metal)"/>
      <rect x="162" y="166" width="16" height="10" rx="3" fill="${bagBody[1]}" opacity=".62"/>
      <path d="M 52 268 C 100 280 240 280 288 268" fill="none" stroke="rgba(0,0,0,.2)" stroke-width="3" stroke-linecap="round"/>
      <path d="M 62 132 C 62 96 98 78 132 76" fill="none" stroke="rgba(255,255,255,.24)" stroke-width="4" stroke-linecap="round"/>
    </svg>
  </div>
  <div class="mini-wrap" data-subtitle-fg="mini-bottle">${serumBottle(`b05-${variant}`, variant)}</div>
  <div class="copy" data-subtitle-fg="copy">
    <div class="eyebrow">05 · 场景 / Ritual</div>
    <h1>早晚两泵<br><em>轻拍吸收</em></h1>
    <p class="lead">把清晨的温柔装进通勤包，<br><strong>陪你从容出门。</strong>通勤路上，也有清晨的仪式感。</p>
    <div class="pills">
      <span class="pill"><span class="dot"></span>AM 08:00 · 通勤日常</span>
      <span class="pill"><span class="dot"></span>早晚各两泵</span>
    </div>
  </div>`;
}

function finaleScene(variant) {
  const v2 = variant === 'v2';
  return `
  <div class="halo"></div>
  <div class="ring r2"></div>
  <div class="ring r1"></div>
  ${leafSvg('leaf leaf-l', 'b')}
  ${leafSvg('leaf leaf-r', 'a')}
  <div class="floorglow"></div>
  <div class="floor"></div>
  ${v2 ? '<span class="spark" style="right:360px;top:260px;width:7px;height:7px;background:var(--spark);position:absolute;border-radius:50%;z-index:5"></span><span class="spark" style="right:1660px;top:360px;width:5px;height:5px;background:var(--spark);position:absolute;border-radius:50%;z-index:5"></span><span class="spark" style="right:760px;top:620px;width:5px;height:5px;background:var(--spark);position:absolute;border-radius:50%;z-index:5"></span><span class="spark" style="right:260px;top:700px;width:6px;height:6px;background:var(--spark);position:absolute;border-radius:50%;z-index:5"></span>' : ''}
  <div class="gift-bottle" data-subtitle-fg="gift-bottle">${serumBottle(`b06-${variant}`, variant)}</div>
  <div class="gift-wrap" data-subtitle-fg="gift-box">${giftBoxSvg(variant)}</div>
  <div class="copy" data-subtitle-fg="copy">
    <div class="eyebrow">06 · 收尾 / Action</div>
    <h1>把清晨的温柔<br><em>带回家</em></h1>
    <p class="lead">栖木晨露修护精华 · 首发礼盒装<br><strong>${v2 ? '现已上线，把每天的护理变成值得期待的仪式。' : '现已上市，把每天的护理变成值得期待的仪式。'}</strong></p>
    <div class="cta">${v2 ? '首发礼盒装 · 现已上线' : '首发礼盒装 · 现已上市'}<span class="arrow">→</span></div>
    <div class="tiny">虚构示例品牌 · 离线演示样板，不构成真实售卖信息</div>
  </div>`;
}

const SCENE_FN = [sunScene, tensionScene, productScene, craftScene, commuteScene, finaleScene];

function buildFrameHtml(variant, idx) {
  if (!['v1', 'v2'].includes(variant)) throw new Error('unknown variant ' + variant);
  if (!Number.isInteger(idx) || idx < 0 || idx > 5) throw new Error('unknown shot index ' + idx);
  const s = SHOTS[idx];
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>栖木 · SHOT ${s.no} · ${esc(s.title)} · ${variant}</title>
<style>
:root{${THEMES[variant]}}
${BASE_CSS}
</style>
</head>
<body>
<div class="stage s0${idx + 1} ${variant}">
  ${header(variant, idx)}
  ${SCENE_FN[idx](variant)}
  ${footer(variant)}
  <div class="vignette"></div>
  <div class="frame"></div>
</div>
</body>
</html>`;
}

module.exports = {
  W, H, SHOTS, SUBTITLE_SAFE_TOP, SUBTITLE_BURN_BAND, FOOTER_BOTTOM,
  buildFrameHtml, serumBottle, giftBoxSvg,
};
