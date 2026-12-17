'use strict';
/**
 * 造物四大垂类动态分镜帧 + 专属封面 + 预览场景示意帧的 HTML/CSS/SVG 模板（1920×1080）。
 *
 * 设计铁律：
 * 1. 自包含、零外链；用户输入统一 esc 转义；中文系统字体，Electron 离屏 Chromium 真实渲染。
 * 2. 所有前景文字与核心主体容器带 data-subtitle-fg，视觉底边必须 ≤ 770px（为 790px 门禁留 20px 余量）；
 *    页脚 .footbar bottom:46px（y=1010..1034），不与成片两行烧录字幕（白字 y≈816..944）相撞。
 * 3. 四大核心场景（ecommerce / knowledge / drama / training）所有品牌、品名、规格、数字、角色与每镜台词全部来自用户当前输入，
 *    模板内不写死任何示例品牌、商品名或容量，杜绝“画面印旧品牌、配音喊新词”的穿帮。
 * 4. 非 AI 实时生成的诚实标注常驻页脚；预览场景（article / stage3d）独立示意版式，不串护肤品。
 */

const { getOnboardingScene, normalizeSceneInputs, extractNumberTokens } = require('./onboarding-scenes.cjs');

const W = 1920;
const H = 1080;
const SCENE_SAFE_TOP = 770;
const FOOTER_BOTTOM = 46;

function esc(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function fitFont(text, comfortableLen, base, min) {
  const len = Array.from(String(text || '')).length;
  if (len <= comfortableLen) return base;
  return Math.max(min, Math.round(base * comfortableLen / len));
}

// 单镜抽卡/ComfyUI 素材画框（回灌主片时注入）：位于右侧视觉区 y=216..744（底边 ≤ 790 字幕安全线），
// 顶边下移并收窄外阴影（阴影只向下沉、不向上扩散），让出电商第 2 镜右上斜徽章（.e-callout y≈140..197.7），
// 像素级校验确认徽章区域零遮挡，且不压左侧文案与页脚。
const SHOT_ASSET_CSS = `
.shot-asset{position:absolute;right:96px;top:216px;width:760px;height:528px;z-index:30;border-radius:26px;overflow:hidden;border:2px solid rgba(240,196,120,.88);box-shadow:0 18px 24px -16px rgba(0,0,0,.55);background:#081428;}
.shot-asset img{display:block;width:100%;height:100%;object-fit:cover;}
.shot-asset .sa-badge{position:absolute;left:18px;top:18px;padding:9px 18px;border-radius:999px;background:rgba(6,16,32,.82);color:#F8F0E2;font:700 18px/1 "Microsoft YaHei","Segoe UI",sans-serif;letter-spacing:2px;border:1px solid rgba(240,196,120,.62);white-space:nowrap;}
`;

function shotAssetOverlay(asset, shotIdx) {
  if (!asset || !asset.dataUrl) return '';
  const version = esc(asset.version || '');
  const label = esc(asset.label || (version ? `ComfyUI · ${version}` : 'ComfyUI 单镜素材'));
  return `<div class="shot-asset" data-shot-asset="1" data-asset-version="${version}"><img src="${esc(asset.dataUrl)}" alt="第 ${shotIdx + 1} 镜素材 ${version}"><span class="sa-badge">SHOT ${String(shotIdx + 1).padStart(2, '0')} · ${label}</span></div>`;
}

function wrap(body, { themeCss, bg = '#050D1A', title = '造物分镜' }) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
*{margin:0;padding:0;box-sizing:border-box;}
html,body{width:${W}px;height:${H}px;overflow:hidden;background:${bg};}
body{font-family:"Microsoft YaHei","DengXian","Segoe UI",sans-serif;-webkit-font-smoothing:antialiased;text-rendering:geometricPrecision;}
.stage{position:relative;width:${W}px;height:${H}px;overflow:hidden;background:${bg};color:var(--ink);}
${SHOT_ASSET_CSS}
.stage .well{position:absolute;inset:28px;border:1px solid var(--line);border-radius:26px;pointer-events:none;z-index:50;}
.stage .well::after{content:"";position:absolute;inset:9px;border:1px solid var(--line);border-radius:19px;opacity:.32;}
.top{position:absolute;left:84px;right:84px;top:70px;height:64px;display:flex;align-items:center;justify-content:space-between;z-index:40;}
.tl{display:flex;align-items:center;gap:14px;}
.mark{width:42px;height:42px;border-radius:50%;border:1px solid var(--line-strong);display:flex;align-items:center;justify-content:center;color:var(--accent);font-family:Georgia,serif;font-style:italic;font-size:22px;}
.tl b{font-size:23px;letter-spacing:3px;font-weight:700;color:var(--ink);}
.tl small{font-size:14px;letter-spacing:2.2px;color:var(--soft);margin-left:6px;}
.tr{display:flex;align-items:center;gap:16px;font-size:19px;letter-spacing:2px;color:var(--soft);}
.tr .shot{font-family:Bahnschrift,"Segoe UI",sans-serif;font-size:25px;font-weight:600;letter-spacing:3px;color:var(--ink);}
.tr .dot{width:5px;height:5px;border-radius:50%;background:var(--accent);}
.tr .pill{font-style:normal;font-size:17px;font-weight:700;letter-spacing:2px;padding:8px 18px;border-radius:999px;background:var(--chip);color:var(--chipInk);}
.rule{position:absolute;left:84px;right:84px;top:146px;height:1px;background:linear-gradient(90deg,var(--line-strong),var(--line) 46%,transparent 90%);z-index:35;}
.footbar{position:absolute;left:84px;right:84px;bottom:${FOOTER_BOTTOM}px;height:24px;display:flex;align-items:center;justify-content:space-between;font-size:17px;letter-spacing:2.4px;color:var(--soft);opacity:.86;z-index:45;white-space:nowrap;}
.footbar span{display:flex;align-items:center;gap:11px;}
.footbar i{display:inline-block;width:26px;height:1px;background:var(--line-strong);}
.kicker{display:inline-flex;align-items:center;gap:14px;font-size:20px;font-weight:700;letter-spacing:4px;color:var(--accent);}
.kicker::before{content:"";display:inline-block;width:42px;height:2px;background:var(--accent);}
h1{font-weight:700;line-height:1.17;letter-spacing:3px;color:var(--ink);}
.chips{display:flex;flex-wrap:wrap;gap:13px;margin-top:26px;}
.chips span{display:inline-flex;align-items:center;gap:9px;padding:10px 21px 9px;border-radius:999px;border:1px solid var(--line-strong);background:var(--chip);font-size:19px;letter-spacing:1.8px;color:var(--ink);font-weight:500;white-space:nowrap;}
.chips i{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--accent);}
.bg{position:absolute;inset:0;pointer-events:none;z-index:1;}
.orb{position:absolute;border-radius:50%;pointer-events:none;}
.glowtext{position:absolute;font-weight:800;line-height:1;letter-spacing:6px;color:var(--watermark);z-index:2;white-space:nowrap;pointer-events:none;}
${themeCss}
</style></head><body><div class="stage">${body}<div class="well"></div></div></body></html>`;
}

function header(scene, shotIdx, label) {
  return `<header class="top"><div class="tl"><span class="mark">Z</span><b>造物 · ${esc(label)}</b><small>${esc(scene.title)} · ${esc(scene.subtitle)}</small></div><div class="tr"><span class="shot">SHOT ${String(shotIdx + 1).padStart(2, '0')} / 06</span><span class="dot"></span><span>时长随配音对齐</span><span class="pill">${esc(label)}</span></div></header><div class="rule"></div>`;
}

function footer(scene, brand, mode = 'dynamic') {
  const right = mode === 'preview' ? '专属示意版式帧 · 非 AI 实时生成 · 离线演示样板' : '内置动态版式帧 · 非 AI 实时生成 · 离线演示样板';
  return `<footer class="footbar" data-footer="1"><span><i></i>${esc(brand)} · ${esc(scene.title)} · 6 镜宣发合规成片线</span><span>${right}</span></footer>`;
}

/* ======================================================================
 * 一、电商新品带货（深蓝金 · 动态品牌/品名/规格）
 * ==================================================================== */

const ECOM_CSS = `
.stage{--ink:#F8F0E2;--soft:rgba(244,233,212,.80);--accent:#E9C27C;--accent2:#9DC0F2;--line:rgba(230,193,123,.28);--line-strong:rgba(230,193,123,.52);--chip:rgba(10,28,54,.58);--chipInk:#0B1B33;--watermark:rgba(228,190,120,.055);background:linear-gradient(135deg,#050D1A 0%,#0B2140 52%,#173A69 100%);}
.e-glow1{left:980px;top:-160px;width:1100px;height:1100px;background:radial-gradient(circle,rgba(74,132,205,.55) 0%,rgba(48,96,165,.22) 42%,transparent 70%);}
.e-glow2{left:-260px;top:620px;width:820px;height:820px;background:radial-gradient(circle,rgba(228,188,114,.17) 0%,transparent 68%);}
.e-copy{position:absolute;left:104px;z-index:20;}
.e-kicker{margin-bottom:22px;}
.e-h1{font-size:104px;letter-spacing:5px;background:linear-gradient(120deg,#FFF6E4 10%,#F1D08D 78%);-webkit-background-clip:text;background-clip:text;color:transparent;}
.e-sub{font-family:Georgia,"Times New Roman",serif;font-style:italic;font-size:62px;letter-spacing:1.5px;color:#F1D08D;margin-top:2px;line-height:1.2;}
.e-lead{margin-top:24px;font-size:30px;line-height:1.62;letter-spacing:1px;color:var(--soft);font-weight:400;}
.e-lead b{color:var(--ink);font-weight:600;}
.e-hero{position:absolute;right:132px;top:136px;width:560px;z-index:12;}
.e-hero svg{display:block;width:100%;height:auto;overflow:visible;}
.e-sun{position:absolute;right:96px;top:150px;width:800px;height:760px;z-index:4;}
.e-sun .orb1{inset:90px;background:radial-gradient(circle at 40% 34%,#FFF6DC 0%,#F1D08D 42%,#C48E3F 100%);box-shadow:0 0 130px rgba(240,196,120,.5),0 0 280px rgba(240,196,120,.22);}
.e-sun .ring{position:absolute;border-radius:50%;border:1px solid var(--line-strong);left:50%;top:50%;transform:translate(-50%,-50%);}
.e-sun .r1{width:600px;height:600px;opacity:.55;}
.e-sun .r2{width:730px;height:730px;opacity:.30;border-style:dashed;}
.e-pain{position:absolute;right:112px;top:140px;width:770px;height:600px;z-index:10;}
.e-pain .disc{position:absolute;left:70px;top:30px;width:560px;height:560px;border-radius:50%;background:radial-gradient(circle at 34% 26%,#28578F 0%,#122C53 52%,#07152C 100%);border:1px solid var(--line-strong);box-shadow:inset -30px -40px 80px rgba(0,0,0,.32),0 40px 90px rgba(0,0,0,.35);}
.e-pain .halo{position:absolute;inset:0;border-radius:50%;background:radial-gradient(circle,rgba(86,142,212,.36) 0%,transparent 66%);}
.e-pain svg{position:absolute;inset:0;width:100%;height:100%;}
.e-callout{position:absolute;left:0;top:0;display:inline-flex;align-items:center;gap:10px;padding:12px 22px;border-radius:999px;background:linear-gradient(135deg,#F2D593,#D8AC5E);color:#0B1B33;font-size:19px;font-weight:700;letter-spacing:2px;box-shadow:0 12px 30px rgba(0,0,0,.38);transform:rotate(-3deg);}
.e-callout i{width:8px;height:8px;border-radius:50%;background:#0B1B33;}
.e-speccards{display:flex;gap:18px;margin-top:26px;}
.e-spec{min-width:190px;padding:16px 22px 14px;border-radius:16px;border:1px solid var(--line-strong);background:rgba(10,28,54,.50);}
.e-spec b{display:block;font-family:Bahnschrift,"Segoe UI",sans-serif;font-size:34px;letter-spacing:1px;color:var(--accent);line-height:1.1;font-weight:700;}
.e-spec small{display:block;margin-top:6px;font-size:16px;letter-spacing:2.2px;color:var(--soft);}
.e-metrics{display:flex;gap:22px;margin-top:26px;}
.e-metric{padding-left:18px;border-left:2px solid var(--accent);}
.e-metric b{display:block;font-size:38px;font-weight:700;color:var(--ink);line-height:1.15;}
.e-metric small{display:block;margin-top:4px;font-size:17px;letter-spacing:2.4px;color:var(--soft);}
.e-craft{position:absolute;right:110px;top:120px;width:780px;height:630px;z-index:10;}
.e-craft svg{width:100%;height:100%;display:block;overflow:visible;}
.e-window{position:absolute;right:84px;top:150px;width:1030px;height:560px;border-radius:260px 260px 22px 22px;overflow:hidden;border:2px solid rgba(230,193,123,.65);background:linear-gradient(180deg,#0A1C35 0%,#183B67 48%,#3E6190 100%);box-shadow:0 36px 80px rgba(0,0,0,.35);z-index:6;}
.e-window .wglow{position:absolute;inset:0;background:radial-gradient(560px 460px at 68% 48%,rgba(240,207,139,.42) 0%,transparent 68%);}
.e-window .wsun{position:absolute;right:170px;top:84px;width:270px;height:270px;border-radius:50%;background:radial-gradient(circle at 38% 34%,#FFFBEF 0%,#F7DFA8 52%,#D2A253 100%);box-shadow:0 0 90px rgba(240,196,120,.55);}
.e-window .wline{position:absolute;top:0;bottom:0;width:3px;background:rgba(216,176,106,.55);}
.e-window .wline.a{left:33.4%;}.e-window .wline.b{left:66.7%;}
.e-window .wtag{position:absolute;left:60px;top:54px;display:inline-flex;align-items:center;gap:9px;padding:10px 20px;border-radius:999px;background:rgba(8,24,48,.60);border:1px solid var(--line-strong);font-size:18px;letter-spacing:2px;color:var(--ink);}
.e-window .wtag i{width:7px;height:7px;border-radius:50%;background:var(--accent);}
.e-sill{position:absolute;left:778px;right:42px;top:690px;height:54px;border-radius:16px;background:linear-gradient(180deg,#1A3458,#0A1A30);box-shadow:0 18px 36px rgba(0,0,0,.34),inset 0 1px 0 rgba(255,255,255,.16);z-index:8;}
.e-bag{position:absolute;left:952px;top:438px;width:292px;z-index:11;filter:drop-shadow(0 18px 22px rgba(0,0,0,.34));}
.e-mini{position:absolute;left:1372px;top:484px;width:196px;z-index:12;filter:drop-shadow(0 14px 18px rgba(0,0,0,.32));}
.e-mini svg,.e-bag svg{display:block;width:100%;height:auto;}
.e-gift{position:absolute;right:132px;top:250px;width:610px;z-index:8;filter:drop-shadow(0 24px 30px rgba(0,0,0,.36));}
.e-gift-bottle{position:absolute;right:664px;top:342px;width:268px;z-index:12;filter:drop-shadow(0 20px 22px rgba(0,0,0,.34));}
.e-gift svg,.e-gift-bottle svg{display:block;width:100%;height:auto;}
.e-cta{margin-top:26px;display:inline-flex;align-items:center;gap:12px;padding:17px 32px 16px;border-radius:999px;background:linear-gradient(135deg,#F2D593,#D8AC5E);color:#0B1B33;font-size:24px;font-weight:800;letter-spacing:2.4px;box-shadow:0 16px 34px rgba(0,0,0,.40);}
.e-tiny{margin-top:14px;font-size:16px;letter-spacing:2px;color:var(--soft);opacity:.78;}
`;

function ecomBottle(uid, brand, title, spec) {
  return `<svg viewBox="0 0 700 780" aria-label="产品瓶">
  <defs>
    <linearGradient id="${uid}-glass" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#051023"/><stop offset=".2" stop-color="#12325F"/><stop offset=".45" stop-color="#3F73B5"/><stop offset=".72" stop-color="#0C2548"/><stop offset="1" stop-color="#050D1A"/></linearGradient>
    <linearGradient id="${uid}-cap" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#7D5A23"/><stop offset=".26" stop-color="#F7DFA6"/><stop offset=".52" stop-color="#D2A657"/><stop offset=".76" stop-color="#FFF0CB"/><stop offset="1" stop-color="#896428"/></linearGradient>
    <linearGradient id="${uid}-label" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0E2549"/><stop offset="1" stop-color="#17407A"/></linearGradient>
    <filter id="${uid}-blur" x="-40%" y="-80%" width="180%" height="260%"><feGaussianBlur stdDeviation="16"/></filter>
  </defs>
  <ellipse cx="350" cy="712" rx="236" ry="26" fill="#000" opacity=".42" filter="url(#${uid}-blur)"/>
  <ellipse cx="350" cy="716" rx="168" ry="14" fill="#E6C17B" opacity=".22" filter="url(#${uid}-blur)"/>
  <rect x="292" y="136" width="116" height="22" rx="11" fill="url(#${uid}-cap)"/>
  <rect x="272" y="152" width="156" height="92" rx="12" fill="url(#${uid}-cap)"/>
  ${Array.from({ length: 10 }, (_, i) => `<line x1="${286 + i * 14.2}" y1="164" x2="${286 + i * 14.2}" y2="232" stroke="#2A1806" stroke-opacity=".18" stroke-width="1.4"/>`).join('')}
  <rect x="282" y="240" width="136" height="16" rx="6" fill="url(#${uid}-cap)"/>
  <path d="M 226 300 C 226 268 244 246 276 236 L 424 236 C 456 246 474 268 474 300 L 496 646 C 499 688 472 714 432 718 L 268 718 C 228 714 201 688 204 646 Z" fill="url(#${uid}-glass)" stroke="rgba(228,189,118,.55)" stroke-width="1.8"/>
  <rect x="228" y="286" width="22" height="392" rx="11" fill="#FFFFFF" opacity=".16"/>
  <path d="M 208 654 C 250 690 450 690 492 654" fill="none" stroke="#FFFFFF" stroke-opacity=".26" stroke-width="3" stroke-linecap="round"/>
  <rect x="236" y="430" width="228" height="196" rx="14" fill="url(#${uid}-label)" stroke="#E6C17B" stroke-opacity=".7" stroke-width="1.6"/>
  <rect x="244" y="438" width="212" height="180" rx="9" fill="none" stroke="#E6C17B" stroke-opacity=".35" stroke-width="1"/>
  <text x="350" y="492" text-anchor="middle" font-family="Microsoft YaHei,Segoe UI,sans-serif" font-size="${fitFont(brand, 4, 36, 22)}" font-weight="700" letter-spacing="4" fill="#F5E7CB">${esc(brand)}</text>
  <line x1="290" y1="510" x2="410" y2="510" stroke="#E6C17B" stroke-opacity=".55" stroke-width="1"/>
  <text x="350" y="546" text-anchor="middle" font-family="Microsoft YaHei,Segoe UI,sans-serif" font-size="${fitFont(title, 8, 23, 15)}" font-weight="600" letter-spacing="1" fill="#F5E7CB">${esc(title)}</text>
  <text x="350" y="590" text-anchor="middle" font-family="Bahnschrift,Segoe UI,sans-serif" font-size="${fitFont(spec, 6, 20, 13)}" font-weight="600" letter-spacing="2" fill="#E6C17B">${esc(spec)}</text>
</svg>`;
}

function ecomGift(brand, title, spec) {
  return `<svg viewBox="0 0 760 560" aria-label="礼盒">
  <defs>
    <linearGradient id="eg-front" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#163C70"/><stop offset=".55" stop-color="#0C2548"/><stop offset="1" stop-color="#07162E"/></linearGradient>
    <linearGradient id="eg-lid" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#24518D"/><stop offset="1" stop-color="#143767"/></linearGradient>
    <linearGradient id="eg-rib" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#8A6228"/><stop offset=".24" stop-color="#F8E0A6"/><stop offset=".52" stop-color="#CDA055"/><stop offset=".78" stop-color="#FFF2D2"/><stop offset="1" stop-color="#8F6A2C"/></linearGradient>
    <filter id="eg-blur" x="-40%" y="-80%" width="180%" height="260%"><feGaussianBlur stdDeviation="15"/></filter>
  </defs>
  <ellipse cx="392" cy="504" rx="306" ry="28" fill="#000" opacity=".42" filter="url(#eg-blur)"/>
  <rect x="116" y="196" width="544" height="290" rx="14" fill="url(#eg-front)" stroke="rgba(230,193,123,.7)" stroke-width="2"/>
  <rect x="132" y="212" width="512" height="258" rx="8" fill="none" stroke="rgba(230,193,123,.36)" stroke-width="1"/>
  <rect x="94" y="146" width="588" height="72" rx="12" fill="url(#eg-lid)" stroke="rgba(230,193,123,.7)" stroke-width="2"/>
  <rect x="352" y="146" width="76" height="340" fill="url(#eg-rib)"/>
  <rect x="116" y="318" width="544" height="52" fill="url(#eg-rib)" opacity=".96"/>
  <g transform="translate(390 138)"><path d="M0 6 C-52 -52 -118 -44 -122 -6 C-124 30 -58 34 0 8 Z" fill="url(#eg-rib)"/><path d="M0 6 C52 -52 118 -44 122 -6 C124 30 58 34 0 8 Z" fill="url(#eg-rib)"/><path d="M-8 12 C-40 38 -64 61 -92 82 L-58 88 C-36 66 -18 44 -2 22 Z" fill="url(#eg-rib)"/><path d="M8 12 C40 38 64 61 92 82 L58 88 C36 66 18 44 2 22 Z" fill="url(#eg-rib)"/><rect x="-21" y="-12" width="42" height="36" rx="12" fill="url(#eg-rib)"/></g>
  <rect x="204" y="392" width="352" height="76" rx="8" fill="#07162E" stroke="#E6C17B" stroke-opacity=".85" stroke-width="1.6"/>
  <text x="380" y="426" text-anchor="middle" font-family="Microsoft YaHei,Segoe UI,sans-serif" font-size="${fitFont(brand + ' · ' + title, 10, 23, 14)}" font-weight="700" letter-spacing="2.5" fill="#F5E7CB">${esc(brand)} · ${esc(title)}</text>
  <text x="380" y="452" text-anchor="middle" font-family="Bahnschrift,Segoe UI,sans-serif" font-size="14" letter-spacing="2.4" fill="#E6C17B">${esc(spec)} · FIRST EDITION GIFT SET</text>
</svg>`;
}

function ecomBag() {
  return `<svg viewBox="0 0 340 300" aria-label="通勤包"><defs><linearGradient id="bag-b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1A3A64"/><stop offset="1" stop-color="#0A1C36"/></linearGradient><linearGradient id="bag-f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2B558E"/><stop offset="1" stop-color="#153763"/></linearGradient></defs><path d="M 98 132 C 98 38 242 38 242 132" fill="none" stroke="#0A1C36" stroke-width="15" stroke-linecap="round"/><path d="M 98 132 C 98 46 242 46 242 132" fill="none" stroke="#2B558E" stroke-width="5" stroke-linecap="round" opacity=".6"/><rect x="34" y="118" width="272" height="168" rx="26" fill="url(#bag-b)"/><path d="M 34 148 C 110 122 230 122 306 148 L 306 182 C 230 202 110 202 34 182 Z" fill="url(#bag-f)"/><rect x="150" y="158" width="40" height="28" rx="7" fill="#E4BC72"/><rect x="162" y="166" width="16" height="10" rx="3" fill="#0A1C36" opacity=".62"/></svg>`;
}

function ecommerceBody(scene, clean, idx) {
  const brand = clean.brand;
  const title = clean.title;
  const spec = clean.spec;
  const line = clean.lines[idx] || '';
  const kickers = ['01 · 开场 / Opening', '02 · 痛点 / Tension', '03 · 产品 / Hero', '04 · 细节 / Craft', '05 · 场景 / Ritual', '06 · 收尾 / Action'];
  const bg = `<div class="bg"><div class="orb e-glow1"></div><div class="orb e-glow2"></div><div class="glowtext" style="right:-30px;top:560px;font-size:250px;">${esc(brand)}</div></div>`;
  const head = header(scene, idx, '电商新款');
  let body = '';
  if (idx === 0) {
    body = `<div class="e-copy" style="top:222px;width:940px;" data-subtitle-fg="copy">
      <div class="kicker e-kicker">${kickers[0]}</div>
      <h1 class="e-h1" style="font-size:${fitFont(brand, 5, 106, 70)}px;">${esc(brand)}</h1>
      <div class="e-sub" style="font-size:${fitFont(title, 12, 62, 40)}px;">${esc(title)}</div>
      <p class="e-lead" style="font-size:${fitFont(line, 30, 31, 24)}px;max-width:920px;">${esc(line)}</p>
      <div class="chips"><span><i></i>${esc(spec)}</span><span><i></i>新品首发</span><span><i></i>日常护理</span></div>
    </div>
    <div class="e-sun"><span class="ring r2"></span><span class="ring r1"></span><div class="orb orb1"></div></div>`;
  } else if (idx === 1) {
    body = `<div class="e-copy" style="top:226px;width:880px;" data-subtitle-fg="copy">
      <div class="kicker e-kicker">${kickers[1]}</div>
      <h1 style="font-size:92px;">换季干燥<br><span style="color:var(--accent);">上妆卡粉？</span></h1>
      <p class="e-lead" style="font-size:${fitFont(line, 28, 30, 24)}px;max-width:850px;">${esc(line)}</p>
      <div class="chips"><span><i></i>干燥紧绷</span><span><i></i>起皮卡粉</span><span><i></i>屏障脆弱</span></div>
    </div>
    <div class="e-pain" data-subtitle-fg="pain-visual">
      <div class="halo"></div><div class="disc"></div>
      <svg viewBox="0 0 770 640" aria-hidden="true">
        <g fill="none" stroke="rgba(230,193,123,.55)" stroke-width="2.2" stroke-linecap="round">
          <path d="M 350 320 L 300 254 L 262 238 L 232 180 M 300 254 L 320 192 L 304 140 M 300 254 L 238 276 L 184 258 L 130 282" stroke-width="2.6"/>
          <path d="M 350 320 L 408 264 L 460 248 L 490 194 M 408 264 L 402 200 L 422 150 M 460 248 L 514 274 L 564 258 L 606 284" stroke-width="2.4"/>
          <path d="M 350 320 L 302 370 L 256 406 L 222 456 M 302 370 L 314 444 L 290 498" stroke-width="2.2"/>
          <path d="M 350 320 L 402 376 L 452 412 L 482 464 M 402 376 L 392 448 L 420 492" stroke-width="2.2"/>
        </g>
        <circle cx="350" cy="320" r="96" fill="rgba(228,188,114,.20)"/>
        <path d="M 350 224 C 314 282 286 324 286 364 A 64 64 0 0 0 414 364 C 414 324 386 282 350 224 Z" fill="#F2D593" stroke="rgba(255,255,255,.55)" stroke-width="2"/>
        <ellipse cx="330" cy="346" rx="15" ry="25" fill="#FFFFFF" opacity=".45" transform="rotate(-18 330 346)"/>
      </svg>
      <div class="e-callout"><i></i>肌肤在提醒你 · 换套温和护理</div>
    </div>`;
  } else if (idx === 2) {
    body = `<div class="e-copy" style="top:166px;width:900px;" data-subtitle-fg="copy">
      <div class="kicker e-kicker">${kickers[2]}</div>
      <h1 style="font-size:${fitFont(title, 8, 92, 62)}px;">${esc(title)}</h1>
      <div class="e-sub" style="margin-top:10px;font-size:34px;letter-spacing:4px;">${esc(brand)} · ${esc(spec)}</div>
      <p class="e-lead" style="font-size:${fitFont(line, 26, 29, 23)}px;max-width:870px;">${esc(line)}</p>
      <div class="e-speccards"><div class="e-spec"><b>${esc(spec)}</b><small>日常装规格</small></div><div class="e-spec"><b>${esc(brand)}</b><small>品牌出品</small></div><div class="e-spec"><b>新品</b><small>首发亮相</small></div></div>
    </div>
    <div class="e-hero" data-subtitle-fg="product-bottle">${ecomBottle('ecom-hero', brand, title, spec)}</div>`;
  } else if (idx === 3) {
    const nodes = Array.from({ length: 12 }, (_, i) => {
      const a = (-90 + i * 30) * Math.PI / 180;
      const cx = (380 + 228 * Math.cos(a)).toFixed(1);
      const cy = (330 + 228 * Math.sin(a)).toFixed(1);
      return `<circle cx="${cx}" cy="${cy}" r="${i % 3 === 0 ? 10 : 6.5}" fill="#E6C17B"/><circle cx="${cx}" cy="${cy}" r="${i % 3 === 0 ? 17 : 12.5}" fill="none" stroke="#E6C17B" stroke-opacity=".4"/>`;
    }).join('');
    body = `<div class="e-copy" style="top:214px;width:870px;" data-subtitle-fg="copy">
      <div class="kicker e-kicker">${kickers[3]}</div>
      <h1 style="font-size:92px;">认真对待<br><span style="color:var(--accent);">每一批日常装</span></h1>
      <p class="e-lead" style="font-size:${fitFont(line, 28, 29, 23)}px;max-width:850px;">${esc(line)}</p>
      <div class="e-metrics"><div class="e-metric"><b>${esc(spec)}</b><small>规格清晰</small></div><div class="e-metric"><b>${esc(brand)}</b><small>品牌出品</small></div><div class="e-metric"><b>批次</b><small>留痕可查</small></div></div>
    </div>
    <div class="e-craft" data-subtitle-fg="craft-meter"><svg viewBox="0 0 800 700" aria-hidden="true">
      <defs><radialGradient id="craft-glow" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="rgba(228,188,114,.30)"/><stop offset="1" stop-color="rgba(228,188,114,0)"/></radialGradient></defs>
      <circle cx="380" cy="330" r="330" fill="url(#craft-glow)"/>
      <circle cx="380" cy="330" r="290" fill="none" stroke="#E6C17B" stroke-opacity=".24" stroke-width="1.2" stroke-dasharray="3 13"/>
      <circle cx="380" cy="330" r="228" fill="rgba(12,37,72,.82)" stroke="#E6C17B" stroke-opacity=".62" stroke-width="2"/>
      <circle cx="380" cy="330" r="184" fill="none" stroke="#E6C17B" stroke-opacity=".32" stroke-width="1.2"/>
      ${nodes}
      <text x="380" y="338" text-anchor="middle" font-family="Microsoft YaHei,Segoe UI,sans-serif" font-size="78" font-weight="800" fill="#F1D08D">${esc(spec)}</text>
      <text x="380" y="392" text-anchor="middle" font-family="Microsoft YaHei,Segoe UI,sans-serif" font-size="27" font-weight="600" letter-spacing="5" fill="#F5E7CB">${esc(brand)} · 日常装</text>
      <text x="380" y="430" text-anchor="middle" font-family="Georgia,serif" font-size="13" letter-spacing="3" fill="#E6C17B">QUALITY · BATCH TRACE</text>
    </svg></div>`;
  } else if (idx === 4) {
    body = `<div class="e-copy" style="top:220px;width:780px;" data-subtitle-fg="copy">
      <div class="kicker e-kicker">${kickers[4]}</div>
      <h1 style="font-size:92px;">日常护理<br><span style="color:var(--accent);">轻松坚持</span></h1>
      <p class="e-lead" style="font-size:${fitFont(line, 26, 30, 24)}px;max-width:760px;">${esc(line)}</p>
      <div class="chips"><span><i></i>${esc(spec)}</span><span><i></i>日常通勤</span><span><i></i>早晚皆宜</span></div>
    </div>
    <div class="e-window" data-subtitle-fg="window-frame"><div class="wglow"></div><div class="wsun"></div><div class="wline a"></div><div class="wline b"></div><div class="wtag"><i></i>新的一天 · 从容出门</div></div>
    <div class="e-sill" data-subtitle-fg="sill"></div>
    <div class="e-bag" data-subtitle-fg="commute-bag">${ecomBag()}</div>
    <div class="e-mini" data-subtitle-fg="mini-bottle">${ecomBottle('ecom-mini', brand, title, spec)}</div>`;
  } else {
    body = `<div class="e-copy" style="top:186px;width:900px;" data-subtitle-fg="copy">
      <div class="kicker e-kicker">${kickers[5]}</div>
      <h1 style="font-size:${fitFont('把' + brand + '带回家', 8, 88, 62)}px;">把${esc(brand)}<br><span style="color:var(--accent);">带回家</span></h1>
      <p class="e-lead" style="font-size:${fitFont(line, 28, 29, 23)}px;max-width:860px;">${esc(line)}</p>
      <div class="e-cta">了解 ${esc(brand)}${esc(title)} · ${esc(spec)} →</div>
      <div class="e-tiny">虚构示例品牌 · 内置动态版式帧，非 AI 实时生成</div>
    </div>
    <div class="e-gift-bottle" data-subtitle-fg="gift-bottle">${ecomBottle('ecom-gift-bottle', brand, title, spec)}</div>
    <div class="e-gift" data-subtitle-fg="gift-box">${ecomGift(brand, title, spec)}</div>`;
  }
  return wrap(`${bg}${head}${body}${footer(scene, brand)}`, { themeCss: ECOM_CSS, bg: '#050D1A', title: `${brand} · ${title} · SHOT ${idx + 1}` });
}

/* ======================================================================
 * 二、知识干货口播（暖纸墨绿 · 观点图卡 + 数字公式）
 * ==================================================================== */

const KNOW_CSS = `
.k-notes{position:absolute;right:104px;top:246px;width:640px;z-index:8;}
.k-notes .kn{border-radius:28px;background:linear-gradient(140deg,#FFFFFF 0%,#F4E9D6 100%);border:1px solid var(--line-strong);box-shadow:0 22px 44px rgba(70,48,24,.12);padding:34px 36px 30px;}
.k-notes .kn>small{display:block;font-family:Georgia,serif;font-style:italic;font-size:20px;letter-spacing:3px;color:var(--accent);}
.k-notes .knrow{display:flex;align-items:flex-start;gap:16px;margin-top:22px;}
.k-notes .knrow b{flex:none;width:42px;height:42px;border-radius:50%;background:var(--accent2);color:#F8F1E4;display:flex;align-items:center;justify-content:center;font-family:Bahnschrift,sans-serif;font-size:18px;}
.k-notes .knrow span{font-size:30px;line-height:1.42;font-weight:700;color:var(--ink);letter-spacing:.5px;}

.stage{--ink:#1D2B25;--soft:rgba(29,43,37,.72);--accent:#C25A2B;--accent2:#1D5447;--line:rgba(29,43,37,.20);--line-strong:rgba(29,43,37,.42);--chip:rgba(255,252,245,.72);--chipInk:#FFF8EC;--watermark:rgba(29,43,37,.055);background:linear-gradient(135deg,#F7F1E4 0%,#EFE3CE 56%,#E4D3B6 100%);}
.tr{color:var(--soft);} .tr .shot{color:var(--ink);}
.tr .pill{background:#1D5447;color:#F8F1E4;}
.tl .mark{color:var(--accent);border-color:var(--line-strong);}
.k-glow{right:-120px;top:-160px;width:980px;height:980px;background:radial-gradient(circle,rgba(194,90,43,.18) 0%,transparent 66%);}
.k-glow2{left:-220px;top:520px;width:800px;height:800px;background:radial-gradient(circle,rgba(29,84,71,.18) 0%,transparent 68%);}
.k-copy{position:absolute;left:104px;z-index:20;}
.k-h1{font-size:84px;line-height:1.22;letter-spacing:2px;color:var(--ink);}
.k-h1 em{font-style:normal;color:var(--accent);}
.k-hook{font-size:58px;line-height:1.34;font-weight:700;letter-spacing:1px;color:var(--ink);}
.k-hook .hl{color:var(--accent);}
.k-body{font-size:50px;line-height:1.42;font-weight:700;letter-spacing:1px;color:var(--ink);}
.k-body .hl{color:var(--accent);}
.k-note{margin-top:22px;font-size:22px;letter-spacing:2px;color:var(--soft);}
.k-tags{display:flex;gap:12px;margin-top:22px;flex-wrap:wrap;}
.k-tag{padding:9px 20px;border-radius:999px;background:#1D5447;color:#F8F1E4;font-size:18px;letter-spacing:2px;font-weight:600;}
.k-tag.alt{background:rgba(255,252,245,.6);color:var(--ink);border:1px solid var(--line-strong);}
.k-ghost{position:absolute;right:78px;top:118px;font-family:Bahnschrift,"Segoe UI",sans-serif;font-size:430px;font-weight:800;line-height:1;letter-spacing:-8px;color:rgba(29,84,71,.10);z-index:2;}
.k-quote{position:absolute;right:116px;top:180px;width:660px;height:560px;z-index:8;}
.k-quote .qmark{position:absolute;right:34px;top:-24px;font-family:Georgia,serif;font-size:330px;line-height:1;color:rgba(194,90,43,.26);}
.k-quote .card{position:absolute;left:40px;top:130px;width:560px;height:360px;border-radius:28px;background:linear-gradient(135deg,#1D5447,#113A30);box-shadow:0 36px 70px rgba(29,84,71,.30);color:#F8F1E4;padding:40px 42px;transform:rotate(-3deg);}
.k-quote .card small{display:block;font-size:18px;letter-spacing:3px;opacity:.72;}
.k-quote .card b{display:block;margin-top:14px;font-size:${fitFont('x', 12, 50, 36)}px;line-height:1.3;font-weight:700;letter-spacing:1px;}
.k-quote .card .bar{position:absolute;left:42px;bottom:38px;width:150px;height:5px;border-radius:3px;background:#E9B36C;}
.k-quote .ring{position:absolute;border-radius:50%;border:1px solid rgba(29,84,71,.34);}
.k-quote .ring.a{right:12px;top:56px;width:400px;height:400px;}
.k-quote .ring.b{right:80px;top:124px;width:264px;height:264px;border-style:dashed;opacity:.7;}
.k-board{position:absolute;right:100px;top:160px;width:720px;height:590px;border-radius:30px;background:linear-gradient(145deg,#1D5447 0%,#12382F 100%);box-shadow:0 34px 70px rgba(29,84,71,.28);color:#F8F1E4;padding:44px 48px;z-index:8;overflow:hidden;}
.k-board .bhead{display:flex;justify-content:space-between;align-items:center;font-family:Bahnschrift,"Segoe UI",sans-serif;font-size:20px;letter-spacing:3px;opacity:.75;}
.k-board .bnum{font-family:Bahnschrift,"Segoe UI",sans-serif;font-size:150px;font-weight:800;line-height:1.05;color:#F0B56A;}
.k-board .btitle{margin-top:8px;font-size:42px;font-weight:700;letter-spacing:2px;}
.k-board .blist{margin-top:30px;display:flex;flex-direction:column;gap:16px;}
.k-board .bitem{display:flex;align-items:center;gap:16px;font-size:23px;letter-spacing:1.6px;color:rgba(248,241,228,.86);}
.k-board .bitem i{width:34px;height:34px;border-radius:50%;background:rgba(240,181,106,.20);border:1px solid rgba(240,181,106,.72);display:flex;align-items:center;justify-content:center;color:#F0B56A;font-style:normal;font-size:17px;font-weight:700;flex:none;}
.k-board .bline{position:absolute;right:-70px;bottom:-70px;width:300px;height:300px;border-radius:50%;border:1px solid rgba(240,181,106,.30);}
.k-numgrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px;margin-top:24px;width:620px;}
.k-num{padding:16px 24px 13px;border-radius:16px;background:rgba(255,252,245,.72);border:1px solid var(--line-strong);}
.k-num b{display:block;font-family:Bahnschrift,"Segoe UI",sans-serif;font-size:58px;font-weight:700;color:var(--accent);line-height:1.08;letter-spacing:1px;}
.k-num small{display:block;margin-top:4px;font-size:16px;letter-spacing:2.4px;color:var(--soft);}
.k-numbers{position:absolute;right:104px;top:246px;width:640px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:22px;z-index:8;}
.k-numcard{padding:26px 28px 22px;border-radius:22px;background:linear-gradient(140deg,#FFFFFF 0%,#F4E9D6 100%);border:1px solid var(--line-strong);box-shadow:0 22px 44px rgba(70,48,24,.12);}
.k-numcard b{display:block;font-family:Bahnschrift,"Segoe UI",sans-serif;font-size:74px;font-weight:800;color:var(--accent);line-height:1.05;}
.k-numcard small{display:block;margin-top:6px;font-size:17px;letter-spacing:2.4px;color:var(--soft);}
.k-cta{display:inline-flex;align-items:center;gap:12px;margin-top:24px;padding:16px 32px 15px;border-radius:999px;background:#C25A2B;color:#FFF8EC;font-size:25px;font-weight:700;letter-spacing:2.4px;box-shadow:0 16px 30px rgba(194,90,43,.28);}
.k-next{position:absolute;right:106px;top:180px;width:640px;z-index:8;}
.k-next .ncard{border-radius:28px;background:#1D2B25;color:#F8F1E4;padding:44px 46px;box-shadow:0 34px 64px rgba(29,43,37,.30);}
.k-next .ncard small{display:block;font-family:Georgia,serif;font-style:italic;font-size:22px;letter-spacing:3px;color:#E9B36C;}
.k-next .ncard b{display:block;margin-top:18px;font-size:52px;line-height:1.3;letter-spacing:1px;}
.k-next .ncard .nbar{width:120px;height:5px;border-radius:3px;background:#C25A2B;margin-top:28px;}
.k-next .nshadow{position:absolute;right:-22px;top:22px;width:640px;height:100%;border-radius:28px;border:1px solid rgba(29,43,37,.24);z-index:-1;}
`;

function knowledgeBody(scene, clean, idx) {
  const brand = clean.brand;
  const title = clean.title;
  const line = clean.lines[idx] || '';
  const bg = `<div class="bg"><div class="orb k-glow"></div><div class="orb k-glow2"></div></div>`;
  const head = header(scene, idx, '知识口播');
  const foot = footer(scene, brand);
  const numMatch = (line.match(/[^，。！？；]+/g) || []).filter((x) => /\d/.test(x));
  let body = '';
  if (idx === 0) {
    body = `<div class="k-ghost">01</div>
    <div class="k-copy" style="top:222px;width:960px;" data-subtitle-fg="copy">
      <div class="kicker" style="margin-bottom:24px;">01 · 开场 / Hook</div>
      <div class="k-hook" style="font-size:${fitFont(line, 24, 62, 40)}px;">${esc(line)}</div>
      <div class="k-tags" style="margin-top:26px;"><span class="k-tag">${esc(brand)}</span><span class="k-tag alt">${esc(title)}</span></div>
      <div class="k-note">${esc(scene.subtitle)} · 内置动态版式帧，非 AI 实时生成</div>
    </div>
    <div class="k-quote" data-subtitle-fg="quote-visual"><span class="ring a"></span><span class="ring b"></span><span class="qmark">“</span>
      <div class="card"><small>本期主题 · {brand}</small><b>${esc(title)}</b><span class="bar"></span></div>
    </div>`.replace('{brand}', esc(brand));
  } else if (idx >= 1 && idx <= 3) {
    const step = idx;
    const stepLabel = ['01', '02', '03'][step - 1];
    const boardTitle = ['先记要点', '再做拆解', '形成流程'][step - 1];
    body = `<div class="k-ghost" style="color:rgba(194,90,43,.09);">0${step}</div>
    <div class="k-copy" style="top:206px;width:960px;" data-subtitle-fg="copy">
      <div class="kicker" style="margin-bottom:24px;">0${idx + 1} · 观点 / Point 0${step}</div>
      <div class="k-body" style="font-size:${fitFont(line, 28, 54, 36)}px;">${esc(line)}</div>
      <div class="k-note">${esc(brand)} · ${esc(title)} · 观点图卡 ${step} / 3</div>
      <div class="k-tags" style="margin-top:22px;"><span class="k-tag alt">${step === 1 ? '观点一' : step === 2 ? '观点二' : '观点三'}</span><span class="k-tag alt">${step} / 3</span></div>
    </div>
    <div class="k-board" data-subtitle-fg="point-board">
      <div class="bhead"><span>${esc(brand)}</span><span>POINT ${stepLabel} / 03</span></div>
      <div class="bnum">${stepLabel}</div>
      <div class="btitle">${boardTitle}</div>
      <div class="blist">
        <div class="bitem"><i>1</i><span>${step === 1 ? '先把关键信息记清楚' : step === 2 ? '把问题拆成可执行的步骤' : '把重复动作沉淀成流程'}</span></div>
        <div class="bitem"><i>2</i><span>${step === 1 ? '对照原文与数字，不靠印象' : step === 2 ? '每一步只改一个关键变量' : '每周回看一次，持续优化'}</span></div>
        <div class="bitem"><i>3</i><span>${esc(title)}</span></div>
      </div>
      <div class="bline"></div>
    </div>`;
  } else if (idx === 4) {
    const tokens = extractNumberTokens(clean.lines.join(' ')).slice(0, 4);
    const fragments = (String(line).match(/[^，。！？；]+/g) || [line]).map((t) => t.trim()).filter(Boolean).slice(0, 3);
    const rightCard = tokens.length >= 2
      ? `<div class="k-numbers" data-subtitle-fg="number-cards">${tokens.map((t) => `<div class="k-numcard"><b>${esc(t)}</b><small>原文数字</small></div>`).join('')}</div>`
      : `<div class="k-notes" data-subtitle-fg="number-cards"><div class="kn"><small>KEY POINTS · 记忆点</small>${fragments.map((t, i) => `<div class="knrow"><b>0${i + 1}</b><span>${esc(t)}</span></div>`).join('')}</div></div>`;
    body = `<div class="k-ghost" style="color:rgba(29,84,71,.09);">05</div>
    <div class="k-copy" style="top:206px;width:960px;" data-subtitle-fg="copy">
      <div class="kicker" style="margin-bottom:24px;">05 · 记忆点 / Numbers</div>
      <div class="k-body" style="font-size:${fitFont(line, 26, 52, 34)}px;">${esc(line)}</div>
      <div class="k-note">${tokens.length >= 2 ? '数字与公式直接来自你输入的口播要点，不编造任何数据。' : '把这一段拆成记忆点，配合右侧图卡一起记。'}</div>
      <div class="k-tags" style="margin-top:22px;"><span class="k-tag alt">${tokens.length >= 2 ? '原文数字完整保留' : '记忆点图卡'}</span><span class="k-tag alt">一句一镜</span></div>
    </div>
    ${rightCard}`;
  } else {
    body = `<div class="k-ghost" style="color:rgba(194,90,43,.08);">06</div>
    <div class="k-copy" style="top:212px;width:960px;" data-subtitle-fg="copy">
      <div class="kicker" style="margin-bottom:24px;">06 · 收尾 / Action</div>
      <div class="k-hook" style="font-size:${fitFont(line, 28, 58, 38)}px;">${esc(line)}</div>
      <div class="k-cta">关注 ${esc(brand)} · 下期继续拆解 ${esc(title)} →</div>
      <div class="k-note">口播与字幕来自当前输入；画面为内置动态版式帧，非 AI 实时生成。</div>
    </div>
    <div class="k-next" data-subtitle-fg="next-card"><div class="nshadow"></div><div class="ncard"><small>NEXT · 下期预告</small><b>${esc(title)}</b><div class="nbar"></div><div class="k-tags" style="margin-top:26px;"><span class="k-tag">${esc(brand)}</span><span class="k-tag alt">${esc(scene.subtitle)}</span></div></div></div>`;
  }
  return wrap(`${bg}${head}${body}${foot}`, { themeCss: KNOW_CSS, bg: '#F7F1E4', title: `${brand} · ${title} · 知识口播 ${idx + 1}` });
}

/* ======================================================================
 * 三、微短剧分镜预演（电影感 · 双角色反打）
 * ==================================================================== */

const DRAMA_CSS = `
.stage{--ink:#F5EFE4;--soft:rgba(245,239,228,.72);--accent:#F0A85C;--accent2:#6EC5D8;--line:rgba(245,239,228,.18);--line-strong:rgba(245,239,228,.40);--chip:rgba(16,22,34,.72);--chipInk:#0A0C12;--watermark:rgba(245,239,228,.045);background:linear-gradient(135deg,#080B12 0%,#121826 54%,#1B2438 100%);}
.tr .pill{background:linear-gradient(135deg,#F2C98E,#D49145);color:#0B0F18;}
.tl .mark{color:#F0A85C;}
.d-glowA{left:-220px;top:-180px;width:1000px;height:1000px;background:radial-gradient(circle,rgba(240,168,92,.30) 0%,transparent 68%);}
.d-glowB{right:-260px;top:-120px;width:1100px;height:1100px;background:radial-gradient(circle,rgba(110,197,216,.24) 0%,transparent 68%);}
.d-lines{position:absolute;inset:0;background:repeating-linear-gradient(0deg,rgba(255,255,255,.018) 0 1px,transparent 1px 4px);z-index:3;pointer-events:none;}
.d-actorA{position:absolute;left:56px;top:144px;width:860px;height:616px;z-index:8;}
.d-actorB{position:absolute;left:56px;top:144px;width:860px;height:616px;z-index:8;}
.d-actorA.right{left:auto;right:66px;}
.d-actorB.right{left:auto;right:66px;}
.d-actorA svg,.d-actorB svg{display:block;width:100%;height:100%;overflow:visible;}
.d-actorA.far,.d-actorB.far{opacity:.30;filter:blur(3px);z-index:5;transform:scale(.86);}
.d-actorA.far{transform-origin:top right;} .d-actorB.far{transform-origin:top left;}
.d-dialog{position:absolute;z-index:20;}
.d-dialog.left{left:104px;top:212px;width:820px;}
.d-dialog.right{left:1000px;top:212px;width:820px;}
.d-role{display:inline-flex;align-items:center;gap:10px;padding:10px 22px 9px;border-radius:999px;background:rgba(10,13,20,.64);border:1px solid var(--line-strong);font-size:20px;letter-spacing:2px;color:var(--ink);font-weight:700;}
.d-role i{display:inline-block;width:9px;height:9px;border-radius:50%;}
.d-role.a i{background:#F0A85C;} .d-role.b i{background:#6EC5D8;}
.d-line{margin-top:26px;font-size:56px;line-height:1.44;font-weight:700;letter-spacing:1.4px;color:var(--ink);text-shadow:0 2px 18px rgba(0,0,0,.38);}
.d-line em{font-style:normal;color:var(--accent);}
.d-cam{margin-top:26px;display:inline-flex;align-items:center;gap:10px;font-family:Bahnschrift,"Segoe UI",sans-serif;font-size:18px;letter-spacing:3px;color:var(--soft);}
.d-cam b{color:var(--accent);font-weight:600;}
.d-series{display:inline-flex;align-items:center;gap:10px;margin-bottom:20px;font-family:Georgia,"Times New Roman",serif;font-style:italic;font-size:21px;letter-spacing:3px;color:var(--soft);white-space:nowrap;}
.d-series i{display:inline-block;width:28px;height:1px;background:var(--line-strong);}
.d-side{position:absolute;right:96px;top:168px;width:640px;z-index:12;}
.d-side.left{left:96px;right:auto;text-align:right;}
.d-side .scard{border-radius:26px;padding:36px 40px;background:rgba(12,16,26,.68);border:1px solid var(--line-strong);box-shadow:0 30px 60px rgba(0,0,0,.34);backdrop-filter:blur(2px);}
.d-side .sk{font-family:Georgia,serif;font-style:italic;font-size:21px;letter-spacing:3px;color:var(--accent);}
.d-side .st{margin-top:14px;font-size:34px;line-height:1.34;font-weight:700;letter-spacing:2px;color:var(--ink);}
.d-side .ss{margin-top:14px;font-size:19px;letter-spacing:2.4px;color:var(--soft);}
.d-side .meta{margin-top:22px;display:flex;gap:10px;flex-wrap:wrap;}
.d-side.left .meta{justify-content:flex-end;}
.d-side .meta span{padding:8px 16px;border-radius:999px;border:1px solid var(--line-strong);font-size:16px;letter-spacing:1.8px;color:var(--soft);}
.d-end-copy{position:absolute;left:104px;right:104px;top:170px;text-align:center;z-index:22;}
.d-end-copy .ek{font-family:Georgia,serif;font-style:italic;font-size:22px;letter-spacing:4px;color:var(--accent);}
.d-end-copy h1{margin-top:10px;font-size:82px;letter-spacing:6px;}
.d-end-copy h1 em{font-style:normal;color:var(--accent2);}
.d-end-copy p{margin:12px auto 0;max-width:1320px;font-size:${fitFont('x', 26, 30, 24)}px;line-height:1.5;letter-spacing:1px;color:var(--soft);}
.d-end-kicker{margin-top:12px;display:inline-flex;gap:12px;}
.d-end-kicker span{padding:8px 20px;border-radius:999px;border:1px solid var(--line-strong);font-size:18px;letter-spacing:2px;color:var(--ink);}
.d-duo{position:absolute;left:0;right:0;top:462px;height:308px;z-index:12;pointer-events:none;}
.d-duo .d-actorA{left:150px;top:0;width:376px;height:308px;opacity:.95;}
.d-duo .d-actorB{right:150px;left:auto;top:0;width:376px;height:308px;opacity:.95;}
`;

function actorSvg(uid, tone, flip = false, name = '') {
  const warm = tone === 'a';
  const c1 = warm ? '#F7C27C' : '#8EDAE8';
  const c2 = warm ? '#C06A32' : '#2E7E99';
  const c3 = warm ? '#5E2B18' : '#0E3B52';
  return `<svg viewBox="0 0 760 620" aria-label="${esc(name)} 角色剪影">
  <defs>
    <radialGradient id="${uid}-halo" cx=".5" cy=".42" r=".5"><stop offset="0" stop-color="${c1}" stop-opacity=".34"/><stop offset=".55" stop-color="${c2}" stop-opacity=".16"/><stop offset="1" stop-color="${c2}" stop-opacity="0"/></radialGradient>
    <linearGradient id="${uid}-body" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c2}"/><stop offset="1" stop-color="${c3}"/></linearGradient>
    <linearGradient id="${uid}-head" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient>
  </defs>
  <circle cx="380" cy="300" r="290" fill="url(#${uid}-halo)"/>
  <circle cx="380" cy="300" r="236" fill="none" stroke="${c1}" stroke-opacity=".30" stroke-width="1.4"/>
  <circle cx="380" cy="300" r="278" fill="none" stroke="${c1}" stroke-opacity=".16" stroke-width="1.2" stroke-dasharray="3 12"/>
  <g${flip ? ' transform="translate(760 0) scale(-1 1)"' : ''}>
    <!-- 半身剪影：头发/头部/肩颈，极简电影海报风 -->
    <path d="M 106 620 C 112 500 188 430 300 408 L 460 408 C 572 430 648 500 654 620 Z" fill="url(#${uid}-body)"/>
    <path d="M 316 392 C 330 430 430 430 444 392 L 444 350 L 316 350 Z" fill="${c2}" opacity=".82"/>
    <path d="M 380 150 C 306 150 258 206 256 292 C 254 344 274 382 306 404 C 322 414 344 420 380 420 C 416 420 438 414 454 404 C 486 382 506 344 504 292 C 502 206 454 150 380 150 Z" fill="url(#${uid}-head)"/>
    <path d="M 256 300 C 238 262 242 196 288 160 C 330 126 430 126 472 160 C 518 196 522 262 504 300 C 492 250 462 220 420 202 C 376 248 308 252 282 292 C 272 306 262 318 256 300 Z" fill="${c3}" opacity=".92"/>
    <path d="M 300 206 C 338 186 422 186 460 206" fill="none" stroke="${c1}" stroke-opacity=".55" stroke-width="5" stroke-linecap="round"/>
    <!-- 极简五官：眉眼与淡笑，保持海报剪影质感但更像真实角色 -->
    <g fill="none" stroke="${c3}" stroke-linecap="round">
      <path d="M 316 286 q 18 -11 38 -2" stroke-width="6" stroke-opacity=".68"/>
      <path d="M 406 284 q 18 -9 38 2" stroke-width="6" stroke-opacity=".68"/>
      <path d="M 336 304 q 12 8 24 0" stroke-width="4.5" stroke-opacity=".55"/>
      <path d="M 400 304 q 12 8 24 0" stroke-width="4.5" stroke-opacity=".55"/>
      <path d="M 372 358 q 16 11 32 -1" stroke-width="5" stroke-opacity=".46"/>
    </g>
    <path d="M 380 312 q -8 16 2 22 l -10 4" fill="none" stroke="${c3}" stroke-width="4" stroke-opacity=".28" stroke-linecap="round"/>
    <path d="M 170 560 C 230 500 300 470 380 470 C 460 470 530 500 590 560" fill="none" stroke="${c1}" stroke-opacity=".35" stroke-width="4" stroke-linecap="round"/>
    <circle cx="380" cy="486" r="18" fill="${c1}" opacity=".9"/>
  </g>
  <text x="${flip ? 590 : 170}" y="598" text-anchor="middle" font-family="Microsoft YaHei,Segoe UI,sans-serif" font-size="26" font-weight="700" letter-spacing="4" fill="${c1}" opacity=".92">${esc(name)}</text>
</svg>`;
}

function dramaBody(scene, clean, idx) {
  const brand = clean.brand;
  const title = clean.title;
  const roleA = clean.roles?.a || '角色 A';
  const roleB = clean.roles?.b || '角色 B';
  const line = clean.lines[idx] || '';
  const speakers = clean.speakers || scene.speakers || ['a', 'b', 'a', 'b', 'a', 'b'];
  const speakerId = speakers[idx] || 'a';
  const bg = `<div class="bg"><div class="orb d-glowA"></div><div class="orb d-glowB"></div></div><div class="d-lines"></div>`;
  const head = header(scene, idx, '短剧分镜');
  const foot = footer(scene, brand);
  const roleBLabel = scene.roles?.[1]?.voiceLabel || '男声 · 低沉';
  const roleALabel = scene.roles?.[0]?.voiceLabel || '女声 · 清亮';
  if (idx === 5) {
    const body = `<div class="d-end-copy" data-subtitle-fg="copy">
      <div class="ek">${esc(brand)} · ${esc(title)}</div>
      <h1>下一集，<em>再见</em></h1>
      <p style="font-size:${fitFont(line, 26, 36, 26)}px;">${esc(line)}</p>
      <div class="d-end-kicker"><span>${esc(roleA)} · ${esc(roleALabel)}</span><span>${esc(roleB)} · ${esc(roleBLabel)}</span><span>关注追更</span></div>
    </div>
    <div class="d-duo"><div class="d-actorA">${actorSvg('dr-end-a', 'a', false, roleA)}</div><div class="d-actorB">${actorSvg('dr-end-b', 'b', true, roleB)}</div></div>`;
    return wrap(`${bg}${head}${body}${foot}`, { themeCss: DRAMA_CSS, bg: '#080B12', title: `${brand} · ${title} · 收尾` });
  }
  const isA = speakerId === 'a';
  const nearRole = isA ? 'a' : 'b';
  const farRole = isA ? 'b' : 'a';
  const nearName = isA ? roleA : roleB;
  const farName = isA ? roleB : roleA;
  const nearLabel = isA ? roleALabel : roleBLabel;
  const dialogSide = isA ? 'right' : 'left';
  const nearClass = isA ? 'd-actorA' : 'd-actorB';
  const farClass = isA ? 'd-actorB' : 'd-actorA';
  const nearRight = isA ? '' : ' right';
  const farRight = isA ? ' right' : '';
  const body = `<div class="${nearClass}${nearRight}">${actorSvg(`dr-near-${nearRole}`, nearRole, false, nearName)}</div>
  <div class="${farClass}${farRight} far">${actorSvg(`dr-far-${farRole}`, farRole, false, farName)}</div>
  <div class="d-dialog ${dialogSide}" data-subtitle-fg="dialog-copy">
    <div class="d-series"><i></i>${esc(brand)} · ${esc(title)}<i></i></div>
    <div class="d-role ${nearRole}"><i></i>${esc(nearName)} · ${esc(nearLabel)}</div>
    <div class="d-line" style="font-size:${fitFont(line, 22, 58, 36)}px;">“${esc(line)}”</div>
    <div class="d-cam">CAMERA · <b>${isA ? '正打' : '反打'}</b> · 机位 ${isA ? `${esc(roleA)} → ${esc(roleB)}` : `${esc(roleB)} → ${esc(roleA)}`} · 双角色对白预演</div>
  </div>`;
  return wrap(`${bg}${head}${body}${foot}`, { themeCss: DRAMA_CSS, bg: '#080B12', title: `${brand} · ${title} · SHOT ${idx + 1}` });
}

/* ======================================================================
 * 四、企业培训宣教（深青琥珀 · 动态品牌/课程名/每镜步骤台词）
 *    左侧当前台词大字 + 右侧 SOP 步骤卡（当前镜高亮并实时显示当前台词）；
 *    其余步骤用通用阶段名，不写死任何品牌、课程名或旧台词，改哪一镜只重绘哪一镜不穿帮。
 * ==================================================================== */

const TRAINING_CSS = `
.stage{--ink:#F4F1E8;--soft:rgba(244,241,232,.78);--accent:#F2A93B;--accent2:#58C2B4;--line:rgba(242,169,59,.28);--line-strong:rgba(242,169,59,.52);--chip:rgba(9,36,46,.66);--chipInk:#071A22;--watermark:rgba(242,169,59,.06);background:linear-gradient(135deg,#06171F 0%,#0B2A36 52%,#12414C 100%);}
.tr .pill{background:#F2A93B;color:#071A22;}
.tl .mark{color:#F2A93B;}
.t-glow1{right:-160px;top:-180px;width:1040px;height:1040px;background:radial-gradient(circle,rgba(242,169,59,.30) 0%,transparent 68%);}
.t-glow2{left:-240px;top:560px;width:820px;height:820px;background:radial-gradient(circle,rgba(88,194,180,.24) 0%,transparent 68%);}
.t-ghost{position:absolute;right:64px;top:126px;font-family:Bahnschrift,"Segoe UI",sans-serif;font-size:420px;font-weight:800;line-height:1;letter-spacing:-8px;color:rgba(242,169,59,.08);z-index:2;}
.t-copy{position:absolute;left:104px;top:206px;width:940px;z-index:20;}
.t-kick{margin-bottom:22px;}
.t-h1{font-weight:700;line-height:1.38;letter-spacing:1px;color:var(--ink);}
.t-tags{display:flex;gap:11px;margin-top:22px;flex-wrap:wrap;}
.t-tag{padding:9px 19px;border-radius:999px;background:#F2A93B;color:#071A22;font-size:18px;letter-spacing:2px;font-weight:700;}
.t-tag.ghost{background:rgba(9,36,46,.56);border:1px solid var(--line-strong);color:var(--ink);}
.t-note{margin-top:18px;font-size:19px;letter-spacing:2px;color:var(--soft);}
.t-card{position:absolute;right:96px;top:190px;width:740px;height:552px;border-radius:30px;background:rgba(9,38,48,.74);border:1px solid rgba(242,169,59,.40);box-shadow:0 30px 60px rgba(0,0,0,.30);padding:34px 40px;z-index:8;overflow:hidden;}
.t-card .thead{display:flex;justify-content:space-between;align-items:center;gap:16px;font-family:Bahnschrift,"Segoe UI",sans-serif;font-size:19px;letter-spacing:3px;color:var(--accent);white-space:nowrap;}
.t-card .tbrand{font-family:"Microsoft YaHei","Segoe UI",sans-serif;font-size:18px;letter-spacing:1.6px;color:rgba(244,241,232,.72);overflow:hidden;text-overflow:ellipsis;}
.t-progress{display:flex;gap:10px;margin-top:20px;}
.t-progress i{flex:1;height:8px;border-radius:5px;background:rgba(244,241,232,.14);}
.t-progress i.on{background:var(--accent);}
.t-steps{margin-top:22px;display:flex;flex-direction:column;gap:10px;}
.t-step{display:flex;align-items:center;gap:14px;height:52px;padding:0 16px;border-radius:14px;border:1px solid rgba(244,241,232,.13);background:rgba(255,255,255,.025);}
.t-step.on{border-color:rgba(242,169,59,.82);background:rgba(242,169,59,.14);}
.t-step b{width:32px;height:32px;flex:none;border-radius:50%;background:rgba(244,241,232,.12);color:rgba(244,241,232,.62);display:flex;align-items:center;justify-content:center;font-family:Bahnschrift,"Segoe UI",sans-serif;font-size:16px;font-weight:700;}
.t-step.on b{background:var(--accent);color:#071A22;}
.t-step span{flex:1;min-width:0;font-size:19px;line-height:1.3;letter-spacing:.6px;color:rgba(244,241,232,.64);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.t-step.on span{color:#F7F3E9;font-weight:700;}
.t-card .tfoot{margin-top:18px;font-size:16px;letter-spacing:2px;color:var(--accent2);}
`;

function trainingBody(scene, clean, idx) {
  const brand = clean.brand;
  const title = clean.title;
  const line = clean.lines[idx] || '';
  const stepNo = String(idx + 1).padStart(2, '0');
  const stepNames = ['开场导入', '步骤演示', '关键确认', '细节核对', '记录留痕', '收尾嘱咐'];
  const shortLine = String(line || '').replace(/\s+/g, ' ').trim();
  const steps = stepNames.map((name, i) => {
    const current = i === idx;
    const text = current ? (shortLine.length > 26 ? `${shortLine.slice(0, 25)}…` : shortLine) : name;
    return `<div class="t-step${current ? ' on' : ''}"><b>${String(i + 1).padStart(2, '0')}</b><span>${esc(text)}</span></div>`;
  }).join('');
  const bg = `<div class="bg"><div class="orb t-glow1"></div><div class="orb t-glow2"></div><div class="t-ghost">${stepNo}</div></div>`;
  const head = header(scene, idx, '培训宣教');
  const foot = footer(scene, brand);
  const body = `<div class="t-copy" data-subtitle-fg="copy">
    <div class="kicker t-kick">${stepNo} · 培训宣教 · ${stepNames[idx] || '步骤演示'}</div>
    <div class="t-h1" style="font-size:${fitFont(line, 28, 56, 34)}px;">${esc(line)}</div>
    <div class="t-tags"><span class="t-tag">${esc(brand)}</span><span class="t-tag ghost">${esc(title)}</span><span class="t-tag ghost">STEP ${stepNo} / 06</span></div>
    <div class="t-note">画面按当前输入实时绘制 · 改哪一镜只重绘哪一镜 · 非 AI 实时生成</div>
  </div>
  <div class="t-card" data-subtitle-fg="training-board">
    <div class="thead"><span>STANDARD SOP · STEP ${stepNo} / 06</span><span class="tbrand">${esc(brand)} · ${esc(title)}</span></div>
    <div class="t-progress">${Array.from({ length: 6 }, (_, i) => `<i class="${i <= idx ? 'on' : ''}"></i>`).join('')}</div>
    <div class="t-steps">${steps}</div>
    <div class="tfoot">${esc(scene.subtitle)} · 流程步骤随当前台词同步重绘 · 内置动态版式帧</div>
  </div>`;
  return wrap(`${bg}${head}${body}${foot}`, { themeCss: TRAINING_CSS, bg: '#071A22', title: `${brand} · ${title} · 企业培训 ${idx + 1}` });
}

/* ======================================================================
 * 五、预览场景（文章 / 3D）专属示意版式帧
 * ==================================================================== */

const PREVIEW_THEME = {
  training: {
    label: '培训宣教', bg: '#071A22', ink: '#F4F1E8', soft: 'rgba(244,241,232,.76)', accent: '#F2A93B', accent2: '#58C2B4', line: 'rgba(242,169,59,.34)', lineStrong: 'rgba(242,169,59,.56)', chip: 'rgba(9,36,46,.72)', chipInk: '#071A22', watermark: 'rgba(242,169,59,.06)',
    grad: 'linear-gradient(135deg,#06171F 0%,#0B2A36 52%,#12414C 100%)',
  },
  article: {
    label: '文章成片', bg: '#F6EFE1', ink: '#213248', soft: 'rgba(33,50,72,.74)', accent: '#D5683C', accent2: '#2B5D87', line: 'rgba(33,50,72,.22)', lineStrong: 'rgba(33,50,72,.46)', chip: 'rgba(255,251,243,.76)', chipInk: '#213248', watermark: 'rgba(43,93,135,.07)',
    grad: 'linear-gradient(135deg,#FAF4E8 0%,#EFE2CA 58%,#E3D0AE 100%)',
  },
  stage3d: {
    label: '3D 预演', bg: '#0B0A1C', ink: '#EEF1FF', soft: 'rgba(238,241,255,.74)', accent: '#7CD6FF', accent2: '#C49BFF', line: 'rgba(124,214,255,.30)', lineStrong: 'rgba(124,214,255,.52)', chip: 'rgba(17,18,48,.76)', chipInk: '#EEF1FF', watermark: 'rgba(124,214,255,.06)',
    grad: 'linear-gradient(135deg,#0A091A 0%,#161538 54%,#232259 100%)',
  },
};

function previewGraphic(sceneId, idx, accent, accent2) {
  if (sceneId === 'training') {
    return `<div class="pv-card" style="position:absolute;right:100px;top:168px;width:720px;height:592px;border-radius:30px;background:rgba(9,38,48,.70);border:1px solid ${accent}66;padding:42px 46px;box-shadow:0 30px 60px rgba(0,0,0,.32);z-index:8;">
      <div style="font-family:Bahnschrift,sans-serif;font-size:19px;letter-spacing:3px;color:${accent};">STANDARD SOP · STEP ${String(idx + 1).padStart(2, '0')}</div>
      <div style="display:flex;gap:14px;margin-top:28px;">${Array.from({ length: 4 }, (_, i) => `<div style="flex:1;height:8px;border-radius:5px;background:${i <= (idx % 4) ? accent : 'rgba(244,241,232,.14)'};"></div>`).join('')}</div>
      ${[1, 2, 3, 4].map((n) => `<div style="display:flex;align-items:center;gap:18px;margin-top:22px;padding:16px 20px;border-radius:16px;border:1px solid ${n - 1 === idx % 4 ? accent : 'rgba(244,241,232,.14)'};background:${n - 1 === idx % 4 ? 'rgba(242,169,59,.13)' : 'rgba(255,255,255,.025)'};"><span style="width:40px;height:40px;border-radius:50%;background:${n - 1 === idx % 4 ? accent : 'rgba(244,241,232,.12)'};color:#071A22;display:flex;align-items:center;justify-content:center;font-family:Bahnschrift,sans-serif;font-size:20px;font-weight:700;">0${n}</span><span style="font-size:24px;letter-spacing:1.6px;color:${n - 1 === idx % 4 ? '#F4F1E8' : 'rgba(244,241,232,.56)'};">${['确认现场与防护', '按图示步骤操作', '核对状态与记录', '复核签字与留痕'][n - 1]}</span></div>`).join('')}
      <div style="position:absolute;right:38px;bottom:30px;font-size:16px;letter-spacing:2.2px;color:${accent2};">合规宣教 · 离线验收包 · 示意版式</div>
    </div>`;
  }
  if (sceneId === 'article') {
    return `<div class="pv-card" style="position:absolute;right:100px;top:170px;width:720px;height:590px;border-radius:30px;background:rgba(255,251,243,.80);border:1px solid ${accent2}44;padding:38px 42px;box-shadow:0 30px 60px rgba(80,56,28,.16);z-index:8;">
      <div style="display:flex;gap:22px;align-items:center;">
        <div style="flex:1;border-radius:18px;background:#FFFFFF;border:1px solid rgba(33,50,72,.16);padding:24px 24px 20px;">
          <div style="font-family:Bahnschrift,sans-serif;font-size:18px;letter-spacing:2.4px;color:${accent2};">ARTICLE · 长文</div>
          ${[92, 100, 82, 95, 70, 88].map((w) => `<div style="height:11px;border-radius:6px;background:rgba(33,50,72,.14);margin-top:12px;width:${w}%;"></div>`).join('')}
        </div>
        <div style="font-size:54px;color:${accent};">→</div>
        <div style="flex:1;border-radius:18px;background:${accent2};color:#F8F1E4;padding:26px 24px 22px;box-shadow:0 18px 32px rgba(43,93,135,.28);">
          <div style="font-family:Bahnschrift,sans-serif;font-size:18px;letter-spacing:2.4px;opacity:.84;">VIDEO · 6 镜</div>
          <div style="margin-top:16px;display:flex;flex-direction:column;gap:10px;">${[1, 2, 3, 4, 5, 6].map((n) => `<div style="display:flex;align-items:center;gap:10px;"><span style="width:30px;height:20px;border-radius:4px;background:${n === (idx % 6) + 1 ? accent : 'rgba(248,241,228,.28)'};"></span><span style="height:9px;border-radius:5px;background:rgba(248,241,228,.30);flex:1;"></span></div>`).join('')}</div>
        </div>
      </div>
      <div style="margin-top:26px;display:flex;gap:12px;flex-wrap:wrap;"><span style="padding:9px 18px;border-radius:999px;background:${accent};color:#FFF8EC;font-size:18px;letter-spacing:2px;font-weight:700;">提炼要点</span><span style="padding:9px 18px;border-radius:999px;border:1px solid rgba(33,50,72,.24);font-size:18px;letter-spacing:2px;color:${accent2};">自动分镜</span><span style="padding:9px 18px;border-radius:999px;border:1px solid rgba(33,50,72,.24);font-size:18px;letter-spacing:2px;color:${accent2};">本机配音</span></div>
      <div style="position:absolute;left:42px;bottom:30px;font-size:16px;letter-spacing:2.2px;color:rgba(33,50,72,.58);">原文转 6 镜图卡 · 示意版式 · 非 AI 实时生成</div>
    </div>`;
  }
  return `<div class="pv-card" style="position:absolute;right:96px;top:164px;width:740px;height:600px;border-radius:30px;background:rgba(14,14,44,.66);border:1px solid ${accent}4d;overflow:hidden;z-index:8;box-shadow:0 30px 60px rgba(0,0,0,.34);">
    <svg viewBox="0 0 740 600" style="position:absolute;inset:0;width:100%;height:100%;">
      <defs><linearGradient id="g3d-1" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${accent}"/><stop offset="1" stop-color="${accent2}"/></linearGradient></defs>
      <g stroke="${accent}" stroke-opacity=".22" stroke-width="1.2">${Array.from({ length: 10 }, (_, i) => `<line x1="${80 + i * 64}" y1="70" x2="${-200 + i * 64}" y2="560"/>`).join('')}${Array.from({ length: 9 }, (_, i) => `<line x1="${-40 + i * 92}" y1="510" x2="${400 + i * 92}" y2="90"/>`).join('')}</g>
      <g fill="none" stroke="url(#g3d-1)" stroke-width="2"><ellipse cx="370" cy="300" rx="250" ry="84" opacity=".7" transform="rotate(-18 370 300)"/><ellipse cx="370" cy="300" rx="188" ry="60" opacity=".5" transform="rotate(24 370 300)"/><rect x="286" y="222" width="170" height="150" rx="16" opacity=".9"/><rect x="322" y="180" width="170" height="150" rx="16" opacity=".42"/><rect x="250" y="264" width="170" height="150" rx="16" opacity=".6"/></g>
      <circle cx="150" cy="410" r="16" fill="${accent}"/><circle cx="592" cy="198" r="11" fill="${accent2}"/><circle cx="506" cy="414" r="7" fill="${accent}"/>
      <text x="370" y="500" text-anchor="middle" font-family="Bahnschrift,sans-serif" font-size="24" letter-spacing="4" fill="${accent}">CAMERA · 推 / 拉 / 摇 / 移</text>
      <text x="370" y="538" text-anchor="middle" font-family="Microsoft YaHei,sans-serif" font-size="18" letter-spacing="2.4" fill="rgba(238,241,255,.62)">Stage3D 运镜 · 无限画布 · 示意版式</text>
    </svg>
    <div style="position:absolute;left:36px;top:30px;font-family:Bahnschrift,sans-serif;font-size:19px;letter-spacing:3px;color:${accent};">PREVIEW · 3D STAGE</div>
  </div>`;
}

function previewBody(scene, clean, idx) {
  const t = PREVIEW_THEME[scene.id] || PREVIEW_THEME.training;
  const line = clean.lines[idx] || '';
  const accent = t.accent;
  const accent2 = t.accent2;
  const themeCss = `
  .stage{--ink:${t.ink};--soft:${t.soft};--accent:${accent};--accent2:${accent2};--line:${t.line};--line-strong:${t.lineStrong};--chip:${t.chip};--chipInk:${t.chipInk};--watermark:${t.watermark};background:${t.grad};}
  .tr .pill{background:${accent};color:${scene.id === 'article' ? '#FFF8EC' : '#071A22'};}
  .tl .mark{color:${accent};}
  .pv-copy{position:absolute;left:104px;z-index:20;}
  .pv-h1{font-size:${fitFont(line, 30, 54, 34)}px;line-height:1.42;font-weight:700;letter-spacing:1px;}
  .pv-note{margin-top:22px;font-size:20px;letter-spacing:2px;color:var(--soft);}
  .pv-kick{margin-bottom:22px;}
  .pv-tags{display:flex;gap:11px;margin-top:22px;flex-wrap:wrap;}
  .pv-tag{padding:9px 19px;border-radius:999px;background:${accent};color:${scene.id === 'article' ? '#FFF8EC' : '#071A22'};font-size:18px;letter-spacing:2px;font-weight:700;}
  .pv-tag.ghost{background:transparent;border:1px solid var(--line-strong);color:var(--ink);}
  .pv-preview-tag{display:inline-flex;align-items:center;gap:9px;margin-top:20px;padding:9px 18px;border-radius:10px;border:1px solid var(--line-strong);font-size:18px;letter-spacing:2px;color:${accent};font-weight:600;}
  `;
  const copy = `<div class="pv-copy" style="top:220px;width:940px;" data-subtitle-fg="copy">
    <div class="kicker pv-kick">0${idx + 1} · ${esc(t.label)} · 专属示意帧</div>
    <div class="pv-h1">${esc(line)}</div>
    <div class="pv-tags"><span class="pv-tag">${esc(clean.brand)}</span><span class="pv-tag ghost">${esc(clean.title)}</span><span class="pv-tag ghost">${esc(scene.title)}</span></div>
    <div class="pv-preview-tag">预览 · 专属示意版式 · 不随改词重绘</div>
  </div>`;
  const bg = `<div class="bg"><div class="orb" style="right:-140px;top:-180px;width:1040px;height:1040px;background:radial-gradient(circle,${accent}30 0%,transparent 68%);"></div><div class="orb" style="left:-240px;top:560px;width:820px;height:820px;background:radial-gradient(circle,${accent2}26 0%,transparent 68%);"></div><div class="glowtext" style="right:20px;bottom:150px;font-size:210px;">${esc(clean.brand)}</div></div>`;
  const head = header(scene, idx, t.label);
  const foot = `<footer class="footbar" data-footer="1"><span><i></i>${esc(clean.brand)} · ${esc(scene.title)} · 预览示意版式</span><span>专属示意版式 · 非 AI 实时生成 · 离线演示样板</span></footer>`;
  return wrap(`${bg}${head}${copy}${previewGraphic(scene.id, idx, accent, accent2)}${foot}`, { themeCss, bg: t.bg, title: `${clean.brand} · ${scene.title} · SHOT ${idx + 1}` });
}

function buildPreviewFrameHtml(sceneId, shotIndex = 0) {
  const scene = getOnboardingScene(sceneId);
  const idx = Math.max(0, Math.min(5, Number(shotIndex) || 0));
  const clean = normalizeSceneInputs(scene.id, {});
  return previewBody(scene, clean, idx);
}

/**
 * @param {object} [opts] 可选：`{ shotAsset: { dataUrl, version, label } }` 把单镜抽卡/ComfyUI 素材画框注入当前镜
 *   （仅动态场景的 wrap 模板会在 `.well` 前注入；素材画框 y=216..744，底边 ≤ 790 字幕净空线，且避开电商右上斜徽章；前景测量元素不变）。
 */
function buildSceneFrameHtml(sceneId, inputs = {}, shotIndex = 0, opts = {}) {
  const scene = getOnboardingScene(sceneId);
  const idx = Math.max(0, Math.min(5, Number(shotIndex) || 0));
  let html;
  if (scene.id === 'ecommerce') html = ecommerceBody(scene, normalizeSceneInputs(scene.id, inputs), idx);
  else if (scene.id === 'knowledge') html = knowledgeBody(scene, normalizeSceneInputs(scene.id, inputs), idx);
  else if (scene.id === 'drama') html = dramaBody(scene, normalizeSceneInputs(scene.id, inputs), idx);
  else if (scene.id === 'training') html = trainingBody(scene, normalizeSceneInputs(scene.id, inputs), idx);
  else return buildPreviewFrameHtml(scene.id, idx);
  const overlay = opts && opts.shotAsset ? shotAssetOverlay(opts.shotAsset, idx) : '';
  if (!overlay) return html;
  const marker = '<div class="well"></div>';
  return html.includes(marker) ? html.replace(marker, `${overlay}${marker}`) : html;
}

/* ======================================================================
 * 五、6 张专属高审美场景封面（1920×1080，生成时缩为 1280×720 JPG）
 *    彻底去护肤品串场与 SHOT 角标；每张封面自带场景主题与“示意封面”诚实小字。
 * ==================================================================== */

function coverShell({ sceneId, kicker, title, subtitle, bg, ink, soft, accent, accent2, graphic, badge }) {
  const css = `
  html,body{width:1920px;height:1080px;overflow:hidden;background:${bg};}
  .cover{position:relative;width:1920px;height:1080px;overflow:hidden;background:${bg};color:${ink};font-family:"Microsoft YaHei","DengXian","Segoe UI",sans-serif;}
  .cover .glowA{position:absolute;right:-180px;top:-200px;width:1100px;height:1100px;border-radius:50%;background:radial-gradient(circle,${accent}33 0%,transparent 68%);}
  .cover .glowB{position:absolute;left:-240px;bottom:-260px;width:900px;height:900px;border-radius:50%;background:radial-gradient(circle,${accent2}26 0%,transparent 68%);}
  .cover .border{position:absolute;inset:26px;border:1px solid ${ink}24;border-radius:28px;}
  .cover .copy{position:absolute;left:200px;top:226px;width:780px;z-index:10;}
  .cover .kick{display:inline-flex;align-items:center;gap:14px;font-size:23px;font-weight:700;letter-spacing:4px;color:${accent};white-space:nowrap;}
  .cover .kick::before{content:"";display:inline-block;width:44px;height:2px;background:${accent};}
  .cover h1{margin-top:26px;font-size:84px;font-weight:800;line-height:1.17;letter-spacing:3px;color:${ink};white-space:nowrap;}
  .cover h2{margin-top:16px;font-family:Georgia,serif;font-style:italic;font-size:36px;font-weight:400;letter-spacing:1px;color:${accent};white-space:nowrap;}
  .cover .small{margin-top:24px;font-size:19px;letter-spacing:2px;color:${soft};white-space:nowrap;}
  .cover .badge{position:absolute;right:200px;top:84px;padding:10px 22px;border-radius:999px;background:${accent};color:${badge.ink};font-size:19px;font-weight:800;letter-spacing:2.4px;box-shadow:0 12px 30px ${accent}38;z-index:20;white-space:nowrap;}
  .cover .brandline{position:absolute;left:200px;top:88px;font-family:Georgia,serif;font-style:italic;font-size:24px;letter-spacing:3px;color:${accent};z-index:20;white-space:nowrap;}
  ${graphic.css || ''}
  `;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(title)}</title><style>*{margin:0;padding:0;box-sizing:border-box;}${css}</style></head><body><div class="cover"><div class="glowA"></div><div class="glowB"></div><div class="brandline">造物 ZaoWu · 商业成片工作台</div><div class="badge">${esc(badge.text)}</div><div class="copy"><div class="kick">${esc(kicker)}</div><h1>${title}</h1><h2>${esc(subtitle)}</h2><div class="small">6 镜 · 内置演示帧 · 非 AI 实时生成</div></div>${graphic.html}<div class="border"></div></div></body></html>`;
}

function buildCoverHtml(sceneId) {
  const scene = getOnboardingScene(sceneId);
  if (scene.id === 'ecommerce') {
    const clean = normalizeSceneInputs('ecommerce', {});
    return coverShell({
      sceneId, kicker: '01 · E-COMMERCE / 电商新品带货', title: '电商新品<br>一键出片', subtitle: '爆款种草 · 6 镜宣发线',
      bullets: '填品牌名、商品名与规格，卖点与规格实时画入 6 镜动态分镜；本机配音与烧录字幕同步替换。',
      bg: 'linear-gradient(135deg,#050D1A 0%,#0B2140 52%,#173A69 100%)', ink: '#F8F0E2', soft: 'rgba(244,233,212,.80)', accent: '#E9C27C', accent2: '#9DC0F2',
      badge: { text: '动态版式 · 可改词直出', ink: '#0B1B33' },
      graphic: {
        chips: ['改品牌 / 规格', '本机配音', '1080P 有声成片'],
        css: `.cover .hero{position:absolute;right:200px;top:96px;width:520px;z-index:8;}.cover .hero svg{display:block;width:100%;height:auto;filter:drop-shadow(0 30px 40px rgba(0,0,0,.38));}.cover .ring1{position:absolute;right:128px;top:58px;width:660px;height:660px;border-radius:50%;border:1px solid rgba(230,193,123,.42);z-index:2;}.cover .ring2{position:absolute;right:164px;top:94px;width:588px;height:588px;border-radius:50%;border:1px dashed rgba(230,193,123,.28);z-index:2;}.cover .gift{position:absolute;right:522px;top:486px;width:300px;z-index:9;filter:drop-shadow(0 20px 24px rgba(0,0,0,.34));}.cover .gift svg{width:100%;height:auto;display:block;}`,
        html: `<div class="ring1"></div><div class="ring2"></div><div class="hero">${ecomBottle('cover-ecom', clean.brand, clean.title, clean.spec)}</div><div class="gift">${ecomGift(clean.brand, clean.title, clean.spec)}</div>`,
      },
    });
  }
  if (scene.id === 'knowledge') {
    return coverShell({
      sceneId, kicker: '02 · KNOWLEDGE / 知识干货口播', title: '知识口播<br>观点图卡', subtitle: '商业拆解 · 6 镜口播',
      bullets: '贴一段要点或原文，自动拆成 6 镜短句；数字与扣点不拆断，观点图卡与数字卡实时画入画面。',
      bg: 'linear-gradient(135deg,#F7F1E4 0%,#EFE3CE 56%,#E4D3B6 100%)', ink: '#1D2B25', soft: 'rgba(29,43,37,.72)', accent: '#C25A2B', accent2: '#1D5447',
      badge: { text: '动态版式 · 可改词直出', ink: '#FFF8EC' },
      graphic: {
        chips: ['粘贴要点自动拆 6 镜', '数字不拆断', '观点图卡'],
        css: `.cover .stack{position:absolute;right:200px;top:132px;width:600px;height:640px;z-index:8;}.cover .card{position:absolute;border-radius:26px;box-shadow:0 24px 44px rgba(60,42,20,.16);padding:32px 36px;}.cover .c1{left:0;top:20px;width:430px;height:252px;background:#1D5447;color:#F8F1E4;transform:rotate(-4deg);}.cover .c1 small{font-family:Georgia,serif;font-style:italic;font-size:19px;letter-spacing:3px;color:#E9B36C;}.cover .c1 b{display:block;margin-top:16px;font-size:44px;line-height:1.26;}.cover .c2{right:0;top:238px;width:360px;height:196px;background:#FFF9EF;color:#1D2B25;border:1px solid rgba(29,43,37,.22);transform:rotate(4deg);}.cover .c2 b{display:block;font-family:Bahnschrift,sans-serif;font-size:66px;color:#C25A2B;line-height:1;}.cover .c2 small{display:block;margin-top:8px;font-size:18px;letter-spacing:3px;color:rgba(29,43,37,.66);}.cover .c3{left:52px;bottom:12px;width:380px;height:126px;background:#E9B36C;color:#1D2B25;transform:rotate(-2deg);display:flex;align-items:center;gap:18px;}.cover .c3 b{font-family:Bahnschrift,sans-serif;font-size:46px;line-height:1;}.cover .c3 span{font-size:20px;font-weight:700;line-height:1.36;}`,
        html: `<div class="stack"><div class="card c1"><small>POINT 01 / 03</small><b>把复杂的问题<br>拆成 3 个观点</b></div><div class="card c2"><b>20%</b><small>原文数字 · 完整保留</small></div><div class="card c3"><b>02</b><span>一句一镜<br>字幕干净断句</span></div></div>`,
      },
    });
  }
  if (scene.id === 'drama') {
    const clean = normalizeSceneInputs('drama', {});
    return coverShell({
      sceneId, kicker: '03 · DRAMA / 微短剧分镜预演', title: '双角色对白<br>正反打预演', subtitle: '双声线 · 电影分镜',
      bullets: '两个角色、两种声线；交换发言顺序，声线绑定、字幕归属与正反打机位自动跟着说话人切换。',
      bg: 'linear-gradient(135deg,#080B12 0%,#121826 54%,#1B2438 100%)', ink: '#F5EFE4', soft: 'rgba(245,239,228,.72)', accent: '#F0A85C', accent2: '#6EC5D8',
      badge: { text: '动态版式 · 双角色反打', ink: '#0B0F18' },
      graphic: {
        chips: ['角色 A / B 独立声线', '四轮对白可换序', '正反打运镜'],
        css: `.cover .heroA{position:absolute;left:968px;top:92px;width:510px;height:500px;z-index:8;}.cover .heroB{position:absolute;right:190px;top:108px;width:548px;height:520px;z-index:9;}.cover .heroA svg,.cover .heroB svg{display:block;width:100%;height:100%;}.cover .blurA{left:820px;top:112px;width:430px;height:400px;opacity:.28;filter:blur(3px);z-index:5;}.cover .blurB{right:566px;top:170px;width:430px;height:400px;opacity:.28;filter:blur(3px);z-index:5;}.cover .tagA{position:absolute;left:1014px;top:580px;z-index:14;padding:10px 24px;border-radius:999px;background:rgba(240,168,92,.18);border:1px solid rgba(240,168,92,.7);color:#F0A85C;font-size:22px;font-weight:700;letter-spacing:3px;}.cover .tagB{position:absolute;right:206px;top:604px;z-index:14;padding:10px 24px;border-radius:999px;background:rgba(110,197,216,.16);border:1px solid rgba(110,197,216,.7);color:#6EC5D8;font-size:22px;font-weight:700;letter-spacing:3px;}`,
        html: `<div class="heroA blurA">${actorSvg('cov-dr-a2', 'a')}</div><div class="heroB blurB">${actorSvg('cov-dr-b2', 'b')}</div><div class="heroA">${actorSvg('cov-dr-a1', 'a', false, clean.roles.a)}</div><div class="heroB">${actorSvg('cov-dr-b1', 'b', true, clean.roles.b)}</div><span class="tagA">${esc(clean.roles.a)} · 女声清亮</span><span class="tagB">${esc(clean.roles.b)} · 男声低沉</span>`,
      },
    });
  }
  if (scene.id === 'training') {
    return coverShell({
      sceneId, kicker: '04 · TRAINING / 企业培训宣教', title: '标准流程<br>一看就会', subtitle: '培训宣教 · 合规留痕',
      bullets: '把操作手册拆成步骤图卡与口播，品牌、课程名与每镜步骤台词实时画入 6 镜动态帧；本机配音与烧录字幕同步替换。',
      bg: 'linear-gradient(135deg,#06171F 0%,#0B2A36 52%,#12414C 100%)', ink: '#F4F1E8', soft: 'rgba(244,241,232,.76)', accent: '#F2A93B', accent2: '#58C2B4',
      badge: { text: '动态版式 · 改词即重绘', ink: '#071A22' },
      graphic: {
        chips: ['步骤拆解', '审校签字留痕', '离线验收包'],
        css: `.cover .steps{position:absolute;right:200px;top:150px;width:620px;height:620px;z-index:8;}.cover .step{display:flex;align-items:center;gap:16px;margin-top:15px;padding:15px 22px;border-radius:20px;background:rgba(9,38,48,.72);border:1px solid rgba(242,169,59,.34);}.cover .step:nth-child(2){border-color:rgba(242,169,59,.86);background:rgba(242,169,59,.14);transform:translateX(-22px);}.cover .step b{width:48px;height:48px;flex:none;border-radius:50%;background:#F2A93B;color:#071A22;display:flex;align-items:center;justify-content:center;font-family:Bahnschrift,sans-serif;font-size:24px;font-weight:800;}.cover .step span{font-size:25px;font-weight:700;letter-spacing:1.6px;}.cover .step small{margin-left:auto;font-size:16px;letter-spacing:2px;color:rgba(244,241,232,.56);}`,
        html: `<div class="steps">${['确认现场与防护', '按图示步骤操作', '核对状态并记录', '复核签字可追溯'].map((t, i) => `<div class="step"><b>0${i + 1}</b><span>${t}</span><small>STEP 0${i + 1}</small></div>`).join('')}</div>`,
      },
    });
  }
  if (scene.id === 'article') {
    return coverShell({
      sceneId, kicker: '05 · ARTICLE / 文章一键成片', title: '文章网页<br>一键成片', subtitle: '资料速读 · 6 镜口播',
      bullets: '贴入长文或网页资料，提炼要点并拆成 6 镜图卡与口播；此为预览示意版式，可按主题改词试听。',
      bg: 'linear-gradient(135deg,#FAF4E8 0%,#EFE2CA 58%,#E3D0AE 100%)', ink: '#213248', soft: 'rgba(33,50,72,.74)', accent: '#D5683C', accent2: '#2B5D87',
      badge: { text: '预览 · 专属示意版式', ink: '#FFF8EC' },
      graphic: {
        chips: ['贴入文稿 / 链接', '自动提炼分镜', '本机配音'],
        css: `.cover .flow{position:absolute;right:184px;top:150px;width:636px;height:620px;z-index:8;}.cover .doc{position:absolute;left:0;top:24px;width:300px;height:380px;border-radius:24px;background:#FFFCF6;border:1px solid rgba(33,50,72,.18);box-shadow:0 24px 44px rgba(60,42,20,.14);padding:32px 30px;}.cover .doc small{font-family:Bahnschrift,sans-serif;font-size:18px;letter-spacing:3px;color:#2B5D87;}.cover .doc i{display:block;height:12px;border-radius:6px;background:rgba(33,50,72,.14);margin-top:15px;}.cover .arrow{position:absolute;left:316px;top:166px;font-size:50px;color:#D5683C;}.cover .vid{position:absolute;right:0;top:80px;width:290px;height:352px;border-radius:24px;background:linear-gradient(150deg,#2B5D87,#1B3E5C);color:#F8F1E4;padding:30px 28px;box-shadow:0 24px 44px rgba(43,93,135,.28);transform:rotate(3deg);}.cover .vid small{font-family:Bahnschrift,sans-serif;font-size:18px;letter-spacing:3px;opacity:.8;}.cover .vid b{display:block;margin-top:14px;font-size:38px;line-height:1.25;}.cover .play{position:absolute;right:26px;bottom:24px;width:54px;height:54px;border-radius:50%;background:#D5683C;display:flex;align-items:center;justify-content:center;font-size:24px;color:#FFF8EC;}`,
        html: `<div class="flow"><div class="doc"><small>ARTICLE · 长文</small>${[100, 92, 78, 96, 70, 88, 62].map((w) => `<i style="width:${w}%"></i>`).join('')}</div><div class="arrow">→</div><div class="vid"><small>VIDEO · 6 镜</small><b>一篇长文<br>拆成 6 镜<br>听完这一篇</b><div class="play">▶</div></div></div>`,
      },
    });
  }
  return coverShell({
    sceneId, kicker: '06 · STAGE 3D / 高阶多分支画布', title: '3D 运镜<br>多分支画布', subtitle: 'Stage3D · 单镜 A/B',
    bullets: '无限画布串起节点、Stage3D 机位与推拉运镜、单镜多版并排抽卡；此为预览示意版式，入口已接画布。',
    bg: 'linear-gradient(135deg,#0A091A 0%,#161538 54%,#232259 100%)', ink: '#EEF1FF', soft: 'rgba(238,241,255,.74)', accent: '#7CD6FF', accent2: '#C49BFF',
    badge: { text: '预览 · 专属示意版式', ink: '#0B0A1C' },
    graphic: {
      chips: ['无限画布', 'Stage3D 多机位', '单镜 A/B 抽卡'],
      css: `.cover .stage3d{position:absolute;right:184px;top:132px;width:650px;height:620px;z-index:8;}.cover .stage3d svg{width:100%;height:100%;display:block;overflow:visible;}`,
      html: `<div class="stage3d"><svg viewBox="0 0 800 680" aria-hidden="true"><defs><linearGradient id="cov-3d-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7CD6FF"/><stop offset="1" stop-color="#C49BFF"/></linearGradient></defs><g stroke="#7CD6FF" stroke-opacity=".24" stroke-width="1.3">${Array.from({ length: 11 }, (_, i) => `<line x1="${90 + i * 62}" y1="90" x2="${-240 + i * 62}" y2="620"/>`).join('')}${Array.from({ length: 9 }, (_, i) => `<line x1="${-60 + i * 105}" y1="560" x2="${430 + i * 105}" y2="90"/>`).join('')}</g><g fill="none" stroke="url(#cov-3d-g)" stroke-width="2.4"><ellipse cx="420" cy="340" rx="290" ry="98" opacity=".7" transform="rotate(-18 420 340)"/><ellipse cx="420" cy="340" rx="212" ry="72" opacity=".5" transform="rotate(26 420 340)"/><rect x="318" y="242" width="200" height="176" rx="20"/><rect x="366" y="184" width="200" height="176" rx="20" opacity=".46"/><rect x="270" y="300" width="200" height="176" rx="20" opacity=".62"/></g><circle cx="152" cy="470" r="17" fill="#7CD6FF"/><circle cx="668" cy="202" r="13" fill="#C49BFF"/><circle cx="584" cy="482" r="8" fill="#7CD6FF"/><circle cx="310" cy="148" r="6" fill="#C49BFF"/></svg></div>`,
    },
  });
}

module.exports = {
  W,
  H,
  SCENE_SAFE_TOP,
  FOOTER_BOTTOM,
  buildSceneFrameHtml,
  buildPreviewFrameHtml,
  buildCoverHtml,
};
