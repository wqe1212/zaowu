'use strict';
/**
 * 文本大模型驱动 · 无限创意与爆款宣传片成片引擎（M5.3 + 高阶动态视觉舞台）：
 * 让深海等纯文本大模型也能独立制作爆款级别视觉推广片、高定风格样张与真实网页演示录屏：
 *   1. HTML5 / SVG / CSS 逐帧动画代码（四大舞台：痛点碎片钩子 / IDE 实操录屏推镜 / 开源代码节点同步与跳字动效 / 行动落版）
 *      -> Electron 离屏逐帧步进抓帧 -> FFmpeg 合成 1080P MP4
 *   2. 渲染风格样张自动预览渲染（供 07 人工审核卡直观对比确认）
 *   3. 真实网页（如作品站 / GitHub 主页）自动滚动演播抓取 -> FFmpeg 合成官网实录片段 MP4
 *   4. 支持通过 registerRenderSkill 热挂载任意自定义扩展渲染器
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const customRenderSkills = new Map();

function registerRenderSkill(name, fn) {
  if (!name || typeof fn !== 'function') throw new Error('渲染器必须提供名称与异步执行函数。');
  customRenderSkills.set(String(name), fn);
}

function runFfmpeg(ffmpegPath, args, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    execFile(ffmpegPath, args, { windowsHide: true, timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`FFmpeg 合成失败：${String(stderr || err.message || '').slice(-400)}`));
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isVibrantAccentHex(hex) {
  const m = /^#([0-9a-fA-F]{6})$/.exec(String(hex || '').trim());
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const spread = Math.max(r, g, b) - Math.min(r, g, b);
  return lum >= 0.30 && lum <= 0.84 && spread >= 45;
}

function parseStylePalette(styleInput, fallbackDark = true) {
  const rawStr = typeof styleInput === 'string'
    ? styleInput
    : JSON.stringify(styleInput || {});
  const hexes = rawStr.match(/#[0-9a-fA-F]{6}\b/g) || [];
  const vibrant = hexes.filter(isVibrantAccentHex);
  const isBlueprint = /蓝图|blueprint|浅色|纸白|工程网格/i.test(rawStr);
  const isWarm = /暖色|手作|warm|paper|米纸|胶片暖/i.test(rawStr) && !/深色科技/i.test(rawStr);

  if (isBlueprint) {
    return {
      mode: 'blueprint',
      dark: false,
      bg: '#F4F7FB',
      bg2: '#E7EEF8',
      fg: '#0F172A',
      muted: '#475569',
      accent: vibrant[0] || '#2563EB',
      secondary: vibrant[1] || '#FF6B4A',
      cardBg: 'rgba(255,255,255,0.94)',
      border: 'rgba(37,99,235,0.22)',
    };
  }
  if (isWarm) {
    return {
      mode: 'warm_paper',
      dark: false,
      bg: '#F5EFE6',
      bg2: '#EAE0D0',
      fg: '#1C1917',
      muted: '#57534E',
      accent: vibrant[0] || '#C2410C',
      secondary: vibrant[1] || '#0F766E',
      cardBg: 'rgba(255,252,247,0.92)',
      border: 'rgba(28,25,23,0.14)',
    };
  }
  const dark = fallbackDark;
  return {
    mode: 'dark_reel',
    dark,
    bg: '#080A0F',
    bg2: '#111622',
    fg: '#F3F6FA',
    muted: '#94A3B8',
    accent: vibrant[0] || '#2FE3C8',
    secondary: vibrant[1] || '#FFB454',
    cardBg: 'rgba(17,22,34,0.88)',
    border: 'rgba(47,227,200,0.28)',
  };
}

/**
 * 为「06/07 渲染风格方案」生成 1920x1080 高定风格样张 HTML（供 07 审核卡直接看图选定）
 */
function buildStyleOptionPreviewHtml(styleOpt = {}, projectTitle = '创意视频项目', shots = []) {
  const pal = parseStylePalette(styleOpt);
  const safeTitle = String(projectTitle || '创意视频项目').trim() || '创意视频项目';
  const name = styleOpt.name || `方案 ${styleOpt.id || 'A'}`;
  const summary = styleOpt.summary || styleOpt.motion || '高对比排版、层次景深与字幕节奏协同呈现';
  const swatchList = [];
  if (styleOpt.palette && typeof styleOpt.palette === 'object') {
    Object.entries(styleOpt.palette).slice(0, 5).forEach(([k, v]) => {
      const m = /#[0-9a-fA-F]{6}/.exec(String(v));
      swatchList.push({ label: k, color: m ? m[0] : pal.accent, desc: String(v).slice(0, 28) });
    });
  }
  if (swatchList.length === 0) {
    swatchList.push(
      { label: '背景主色', color: pal.bg, desc: pal.bg },
      { label: '核心强调', color: pal.accent, desc: pal.accent },
      { label: '辅助高光', color: pal.secondary, desc: pal.secondary },
    );
  }
  const safeShots = Array.isArray(shots) ? shots : [];
  const sampleLine = safeShots?.[1]?.narration || safeShots?.[0]?.narration || `${safeTitle}：${summary}`;
  const previewCards = safeShots.length > 0
    ? safeShots.slice(0, 3).map((s, idx) => ({
        title: `${String(s?.shotNo || idx + 1).padStart(2, '0')} · ${String(s?.shotType || '关键镜头').slice(0, 12)}`,
        desc: String(s?.subtitle || s?.narration || s?.visualPrompt || safeTitle).slice(0, 28),
      }))
    : [
        { title: '01 · 开场钩子', desc: `${safeTitle} 核心场景破题` },
        { title: '02 · 核心亮点', desc: String(summary).slice(0, 28) },
        { title: '03 · 收尾落版', desc: '关键金句与视觉定格' },
      ];
  const gridCss = pal.mode === 'blueprint'
    ? 'background-image: radial-gradient(rgba(37,99,235,0.16) 1px, transparent 1px); background-size: 28px 28px;'
    : 'background-image: linear-gradient(rgba(255,255,255,0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.03) 1px, transparent 1px); background-size: 48px 48px;';

  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1920px; height: 1080px; overflow: hidden; position: relative;
    background: radial-gradient(circle at 18% 15%, ${pal.bg2}, ${pal.bg} 72%);
    color: ${pal.fg}; font-family: "Microsoft YaHei UI", "PingFang SC", sans-serif;
  }
  .grid { position: absolute; inset: 0; ${gridCss} }
  .wrap { position: relative; z-index: 2; padding: 72px 92px; height: 100%; display: grid; grid-template-columns: 1.05fr 0.95fr; gap: 56px; align-items: center; }
  .badge { display: inline-block; padding: 10px 22px; border-radius: 999px; border: 1px solid ${pal.border}; background: ${pal.cardBg}; color: ${pal.accent}; font-size: 22px; font-weight: 700; letter-spacing: 0.08em; }
  h1 { font-size: 74px; line-height: 1.15; margin-top: 26px; font-weight: 900; letter-spacing: -0.02em; }
  .sum { font-size: 28px; line-height: 1.6; color: ${pal.muted}; margin-top: 22px; max-width: 780px; }
  .swatches { display: flex; flex-wrap: wrap; gap: 16px; margin-top: 38px; }
  .sw { display: flex; align-items: center; gap: 12px; padding: 12px 18px; border-radius: 14px; background: ${pal.cardBg}; border: 1px solid ${pal.border}; }
  .sw i { width: 28px; height: 28px; border-radius: 8px; display: inline-block; border: 1px solid rgba(128,128,128,0.3); }
  .sw b { font-size: 20px; display: block; }
  .sw span { font-size: 16px; color: ${pal.muted}; font-family: Consolas, monospace; }
  .stage-mock { background: ${pal.cardBg}; border: 2px solid ${pal.border}; border-radius: 26px; padding: 34px; box-shadow: 0 36px 90px rgba(0,0,0,0.32); display: grid; gap: 22px; }
  .mock-top { display: flex; justify-content: space-between; align-items: center; font-size: 20px; color: ${pal.muted}; border-bottom: 1px solid ${pal.border}; padding-bottom: 16px; }
  .mock-nodes { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
  .mnode { padding: 18px; border-radius: 14px; border: 1px solid ${pal.border}; background: rgba(128,128,128,0.06); }
  .mnode b { display: block; font-size: 22px; color: ${pal.accent}; margin-bottom: 6px; }
  .mnode span { font-size: 18px; color: ${pal.fg}; opacity: 0.9; }
  .mock-code { font-family: Consolas, "JetBrains Mono", monospace; font-size: 18px; line-height: 1.6; padding: 20px 24px; border-radius: 14px; background: ${pal.dark ? '#05070B' : '#1E293B'}; color: #E2E8F0; border-left: 5px solid ${pal.accent}; }
  .mock-sub { text-align: center; font-size: 26px; font-weight: 700; padding: 16px 22px; border-radius: 12px; background: ${pal.dark ? 'rgba(0,0,0,0.55)' : 'rgba(15,23,42,0.08)'}; color: ${pal.fg}; border-bottom: 4px solid ${pal.secondary}; }
</style></head>
<body>
  <div class="grid"></div>
  <div class="wrap">
    <div>
      <span class="badge">渲染风格样张 · 方案 ${escapeHtml(styleOpt.id || 'A')}</span>
      <h1>${escapeHtml(name)}</h1>
      <p class="sum">${escapeHtml(summary)}</p>
      <div class="swatches">
        ${swatchList.map((s) => `<div class="sw"><i style="background:${escapeHtml(s.color)}"></i><div><b>${escapeHtml(s.label)}</b><span>${escapeHtml(s.desc)}</span></div></div>`).join('')}
      </div>
    </div>
    <div class="stage-mock">
      <div class="mock-top"><span>视觉演播样张预览</span><span style="color:${pal.secondary};font-weight:700">${escapeHtml(safeTitle)}</span></div>
      <div class="mock-nodes">
        ${previewCards.map((c) => `<div class="mnode"><b>${escapeHtml(c.title)}</b><span>${escapeHtml(c.desc)}</span></div>`).join('')}
      </div>
      <div class="mock-code">
        <div><span style="color:#38BDF8">project</span>: <span style="color:#FBBF24">"${escapeHtml(safeTitle)}"</span>,</div>
        <div><span style="color:#38BDF8">visualStyle</span>: <span style="color:#2FE3C8">"${escapeHtml(name)}"</span>,</div>
        <div><span style="color:#38BDF8">shots</span>: <span style="color:#2FE3C8">${safeShots.length || 3}</span>, <span style="color:#38BDF8">resolution</span>: <span style="color:#2FE3C8">"1920x1080"</span></div>
      </div>
      <div class="mock-sub">“${escapeHtml(sampleLine)}”</div>
    </div>
  </div>
</body></html>`;
}

function classifyPromoSceneKind(shot = {}, index = 0, total = 1) {
  const txt = `${shot.shotType || ''} ${shot.visualPrompt || ''} ${shot.narration || ''} ${shot.subtitle || ''}`;
  if (index === total - 1 || /现在就|立刻上手|立即体验|行动号召|马上了解|点击了解|扫码|预约|下载|github\.com/i.test(txt)) {
    return 'cta';
  }
  if (index === 0 || /痛点|卡在哪|半途而废|来回切|几个软件|碎片|钩子|为什么/.test(txt)) {
    return 'hook';
  }
  if (/开源|代码|源码|节点|文件树|分支|配置|参数|插件|架构|指标|数据|对比|卖点|原理/i.test(txt)) {
    return 'code_sync';
  }
  return 'screencast';
}

function normalizeTextItems(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      if (item && typeof item === 'object') {
        return String(item.title || item.label || item.app || item.name || item.text || '').trim();
      }
      return '';
    })
    .filter(Boolean);
}

function derivePainCards({ painPoints, shot, allShots, topicTitle }) {
  if (Array.isArray(painPoints) && painPoints.length > 0) {
    return painPoints.slice(0, 4).map((p, idx) => {
      if (typeof p === 'string') {
        const parts = p.split(/[：:|｜\-—]/).map((s) => s.trim()).filter(Boolean);
        return {
          title: parts[0] || `核心痛点 ${String(idx + 1).padStart(2, '0')}`,
          detail: parts.slice(1).join(' · ') || p,
        };
      }
      return {
        title: String(p?.title || p?.app || p?.label || `核心痛点 ${String(idx + 1).padStart(2, '0')}`),
        detail: String(p?.detail || p?.status || p?.desc || p?.text || topicTitle),
      };
    });
  }
  const fromShots = (Array.isArray(allShots) ? allShots : [])
    .filter((s) => s && (s.subtitle || s.narration || s.visualPrompt))
    .slice(0, 4)
    .map((s, idx) => ({
      title: `${String(s.shotNo || idx + 1).padStart(2, '0')} · ${String(s.shotType || '场景洞察').slice(0, 14)}`,
      detail: String(s.subtitle || s.narration || s.visualPrompt || '').slice(0, 32),
    }));
  if (fromShots.length >= 2) return fromShots;
  const fallbackText = String(shot?.narration || shot?.visualPrompt || topicTitle);
  const segs = fallbackText.split(/[，。！？；;\n]+/).map((s) => s.trim()).filter((s) => s.length >= 3);
  if (segs.length >= 2) {
    return segs.slice(0, 4).map((seg, idx) => ({
      title: `焦点 ${String(idx + 1).padStart(2, '0')}`,
      detail: seg.slice(0, 32),
    }));
  }
  return [
    { title: `核心议题 · ${topicTitle.slice(0, 16)}`, detail: String(shot?.subtitle || fallbackText).slice(0, 32) },
    { title: '关键变化点', detail: String(shot?.visualPrompt || '聚焦受众最关心的真实体验').slice(0, 32) },
  ];
}

function deriveSellingPoints({ sellingPoints, shot, allShots, topicTitle }) {
  const explicit = normalizeTextItems(sellingPoints);
  if (explicit.length > 0) return explicit.slice(0, 4);
  const fromShots = (Array.isArray(allShots) ? allShots : [])
    .map((s) => String(s?.subtitle || s?.shotType || s?.narration || '').trim())
    .filter(Boolean);
  if (fromShots.length > 0) return Array.from(new Set(fromShots)).slice(0, 4);
  const single = String(shot?.subtitle || shot?.narration || '').trim();
  return [single || topicTitle, `${topicTitle} 核心体验`, `${topicTitle} 关键细节`].slice(0, 3);
}

function deriveDynamicMetrics({ metrics, sellingPoints, allShots, width, height, totalShots }) {
  if (Array.isArray(metrics) && metrics.length > 0) {
    return metrics.slice(0, 3).map((m, idx) => ({
      label: String(m?.label || `核心指标 ${idx + 1}`),
      end: Number.isFinite(Number(m?.end)) ? Number(m.end) : 100,
      decimals: Number.isInteger(m?.decimals) ? m.decimals : (String(m?.end || '').includes('.') ? 1 : 0),
      suffix: String(m?.suffix || ''),
    }));
  }
  const poolText = [
    ...normalizeTextItems(sellingPoints),
    ...(Array.isArray(allShots) ? allShots.map((s) => `${s?.narration || ''} ${s?.subtitle || ''}`) : []),
  ].join(' ');
  const extracted = [];
  const seen = new Set();
  const numRe = /(?<![A-Za-z0-9])(\d+(?:\.\d+)?)\s*(%|倍|小时|分钟|秒|天|次|元|万|千|项|克|分贝|牛|毫米|毫安|瓦|米|(?:dB|Hz|mm|mAh|kg|g)(?![A-Za-z]))/g;
  let m;
  while ((m = numRe.exec(poolText)) !== null && extracted.length < 3) {
    const rawNum = Number(m[1]);
    if (!Number.isFinite(rawNum) || rawNum <= 0) continue;
    const decimals = m[1].includes('.') ? Math.min(1, m[1].split('.')[1].length) : 0;
    const val = decimals > 0 ? Number(rawNum.toFixed(decimals)) : Math.round(rawNum);
    const suf = m[2];
    const dedupeKey = `${val}${suf}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const before = poolText.slice(Math.max(0, m.index - 18), m.index);
    const tailSeg = before.split(/[，。！？；：、\n|｜]/).pop() || '';
    const cleanedLabel = tailSeg.replace(/(?:标称|约|达|最高|可达|仅|仅需|不到|超过|低至|高达|左右|听|快充)$/g, '').trim();
    const label = cleanedLabel.length >= 2 && cleanedLabel.length <= 10
      ? cleanedLabel
      : (cleanedLabel.length > 10 ? cleanedLabel.slice(-8) : `关键表现 ${extracted.length + 1}`);
    extracted.push({ label, end: val, decimals, suffix: suf });
  }
  while (extracted.length < 3) {
    if (extracted.length === 0) {
      extracted.push({ label: '成片清晰度', end: Math.min(width, height) || 1080, decimals: 0, suffix: 'P' });
    } else if (extracted.length === 1) {
      extracted.push({ label: '分镜节奏段数', end: Math.max(1, Number(totalShots) || 1), decimals: 0, suffix: ' 镜' });
    } else {
      extracted.push({ label: '核心看点覆盖', end: 100, decimals: 0, suffix: '%' });
    }
  }
  return extracted.slice(0, 3);
}

/**
 * 构建高阶动效单镜 HTML 舞台（100% 确定性逐帧 window.__setFrameTime(sec, total) 驱动）
 * 四大内容舞台：痛点聚焦钩子 / 主题演示与局部推镜 / 核心卖点与数据跳字 / 行动号召落版
 * 所有文案完全由传入的主题、痛点、卖点与分镜数据动态填充，不含任何硬编码自我宣传文案。
 */
function buildHighImpactPromoSceneHtml({
  shot = {},
  shotIndex = 0,
  totalShots = 1,
  projectTitle = '',
  topic = '',
  painPoints = [],
  sellingPoints = [],
  ctaText = '',
  metrics: customMetrics = [],
  codeLines = [],
  chosenStyle = '',
  allShots = [],
  realScreenDataUrl = '',
  width = 1920,
  height = 1080,
  showSubtitle = true,
}) {
  const pal = parseStylePalette(chosenStyle, true);
  const sceneKind = classifyPromoSceneKind(shot, shotIndex, totalShots);
  const shotNo = String(shot.shotNo || shotIndex + 1).padStart(2, '0');
  const resolvedTitle = String(topic || projectTitle || shot.title || shot.subtitle || '主题宣传短片').trim();
  const headline = String(shot.subtitle || shot.narration || resolvedTitle).slice(0, 28);
  const fullNarration = String(shot.narration || shot.subtitle || resolvedTitle);
  const visualPrompt = String(shot.visualPrompt || '');
  const isVertical = height > width;
  const activeFocus = Math.min(4, (shotIndex % 4) + 1);

  const painCards = derivePainCards({ painPoints, shot, allShots, topicTitle: resolvedTitle });
  const highlights = deriveSellingPoints({ sellingPoints, shot, allShots, topicTitle: resolvedTitle });
  const metrics = deriveDynamicMetrics({ metrics: customMetrics, sellingPoints, allShots, width, height, totalShots });
  const resolvedCta = String(
    ctaText
    || shot.cta
    || (highlights[0] && highlights[0] !== headline ? highlights[0] : '')
    || `聚焦 ${resolvedTitle}`
  ).slice(0, 48);

  const stageFlowCards = (Array.isArray(allShots) && allShots.length > 0 ? allShots.slice(0, 4) : highlights.slice(0, 4).map((h, i) => ({
    shotNo: i + 1,
    subtitle: h,
    shotType: `亮点 ${String(i + 1).padStart(2, '0')}`,
  }))).map((item, idx) => ({
    no: String(item.shotNo || idx + 1).padStart(2, '0'),
    title: String(item.subtitle || item.shotType || item.narration || resolvedTitle).slice(0, 20),
    badge: idx < shotIndex ? 'DONE' : (idx === shotIndex ? 'LIVE' : 'NEXT'),
  }));

  const isCodeSubject = (Array.isArray(codeLines) && codeLines.length > 0)
    || /开源|代码|源码|github|cli|api|json|sdk|脚本|插件|框架|工作流/i.test(`${resolvedTitle} ${shot.shotType || ''} ${visualPrompt}`);
  const dynamicInfoLines = Array.isArray(codeLines) && codeLines.length > 0
    ? codeLines.slice(0, 7).map((l) => String(l))
    : [
        `// ${resolvedTitle} · 核心信息结构`,
        `"topic": "${resolvedTitle}",`,
        `"shot": "${shotNo} / ${String(totalShots).padStart(2, '0')} · ${String(shot.shotType || '主体展示')}",`,
        `"headline": "${headline}",`,
        `"highlights": ${JSON.stringify(highlights.slice(0, 3))},`,
        `"style": "${typeof chosenStyle === 'string' ? (chosenStyle || '默认风格') : (chosenStyle?.name || '默认风格')}",`,
        `"cta": "${resolvedCta}"`
      ];
  const briefPoints = String(visualPrompt || fullNarration || resolvedTitle)
    .split(/[。！？；;\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4)
    .slice(0, 3);

  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: ${width}px; height: ${height}px; overflow: hidden; position: relative;
    background: ${pal.bg}; color: ${pal.fg};
    font-family: "Microsoft YaHei UI", "PingFang SC", sans-serif;
  }
  .bg-grid {
    position: absolute; inset: 0;
    background-image: linear-gradient(rgba(255,255,255,0.035) 1px, transparent 1px),
                      linear-gradient(90deg, rgba(255,255,255,0.035) 1px, transparent 1px);
    background-size: 56px 56px;
  }
  .glow-a {
    position: absolute; width: 900px; height: 900px; border-radius: 50%;
    left: -180px; top: -220px; filter: blur(130px); opacity: 0.28;
    background: radial-gradient(circle, ${pal.accent}, transparent 68%);
  }
  .glow-b {
    position: absolute; width: 760px; height: 760px; border-radius: 50%;
    right: -160px; bottom: -200px; filter: blur(130px); opacity: 0.22;
    background: radial-gradient(circle, ${pal.secondary}, transparent 68%);
  }
  .hud-top {
    position: absolute; top: 38px; left: 64px; right: 64px; z-index: 20;
    display: flex; align-items: center; justify-content: space-between;
    font-size: 20px; color: ${pal.muted};
  }
  .hud-pill {
    display: inline-flex; align-items: center; gap: 12px; padding: 8px 20px;
    border-radius: 999px; background: ${pal.cardBg}; border: 1px solid ${pal.border};
    color: ${pal.accent}; font-weight: 700; font-family: Consolas, monospace;
  }
  .hud-bar {
    position: absolute; top: 0; left: 0; height: 5px; background: linear-gradient(90deg, ${pal.accent}, ${pal.secondary});
    width: 0%; z-index: 30;
  }
  .stage-wrap {
    position: relative; z-index: 10; width: 100%; height: 100%;
    padding: ${isVertical ? '120px 48px 260px' : '100px 76px 245px'};
    display: flex; flex-direction: column; justify-content: center;
  }
  /* 舞台 A: Hook 痛点碎片冲击 */
  .hook-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 24px; margin-bottom: 36px; }
  .hook-win {
    padding: 24px 28px; border-radius: 18px; background: ${pal.cardBg};
    border: 1px solid rgba(239,68,68,0.45); position: relative;
  }
  .hook-win b { font-size: 26px; display: block; color: #FCA5A5; margin-bottom: 8px; }
  .hook-win span { font-size: 21px; color: ${pal.muted}; }
  .hook-hero {
    padding: 40px 48px; border-radius: 24px; background: ${pal.cardBg};
    border: 2px solid ${pal.accent}; box-shadow: 0 32px 90px rgba(0,0,0,0.45);
  }
  .hook-hero h1 { font-size: ${isVertical ? 56 : 74}px; font-weight: 900; line-height: 1.18; }
  .hook-hero p { font-size: 26px; color: ${pal.muted}; margin-top: 16px; line-height: 1.5; }

  /* 舞台 B: 造物 IDE 实操录屏模拟 + 局部推镜特写 */
  .ide-shell {
    width: 100%; height: ${isVertical ? '720px' : '630px'}; border-radius: 24px; overflow: hidden;
    border: 2px solid ${pal.border}; background: ${pal.dark ? '#0D111A' : '#FFFFFF'};
    box-shadow: 0 38px 100px rgba(0,0,0,0.5); display: flex; flex-direction: column;
    transform-origin: ${activeFocus === 1 ? '22% 45%' : activeFocus === 2 ? '52% 42%' : '76% 48%'};
    position: relative;
  }
  .ide-topbar {
    height: 54px; padding: 0 24px; border-bottom: 1px solid ${pal.border};
    display: flex; align-items: center; gap: 14px; background: ${pal.dark ? '#131926' : '#F1F5F9'};
    font-size: 18px;
  }
  .ide-dot { width: 12px; height: 12px; border-radius: 50%; background: ${pal.accent}; }
  .ide-cols { flex: 1; display: grid; grid-template-columns: ${isVertical ? '1fr' : '1.15fr 1fr 0.85fr'}; gap: 0; min-height: 0; }
  .ide-col { padding: 24px; border-right: 1px solid ${pal.border}; display: flex; flex-direction: column; gap: 16px; }
  .ide-col-title { font-size: 17px; color: ${pal.accent}; font-weight: 700; letter-spacing: 0.06em; }
  .flow-card {
    padding: 16px 20px; border-radius: 14px; border: 1.5px solid ${pal.border};
    background: rgba(128,128,128,0.06); display: flex; justify-content: space-between; align-items: center;
  }
  .flow-card.active { border-color: ${pal.accent}; background: color-mix(in srgb, ${pal.accent} 16%, transparent); }
  .flow-card b { font-size: 20px; }
  .flow-card span { font-size: 15px; color: ${pal.accent}; font-family: Consolas, monospace; }
  .agent-bubble { padding: 18px; border-radius: 14px; background: rgba(255,255,255,0.04); border: 1px solid ${pal.border}; font-size: 19px; line-height: 1.55; }
  .param-row { padding: 14px 16px; border-radius: 12px; border: 1px solid ${pal.border}; display: grid; gap: 6px; }
  .param-row small { font-size: 14px; color: ${pal.muted}; }
  .param-row b { font-size: 18px; color: ${pal.secondary}; }
  .cursor {
    position: absolute; width: 26px; height: 26px; z-index: 40; pointer-events: none;
    transform: translate(-4px, -4px);
  }
  .ripple {
    position: absolute; width: 54px; height: 54px; border-radius: 50%;
    border: 3px solid ${pal.secondary}; z-index: 39; pointer-events: none;
    transform: translate(-50%, -50%) scale(0.2); opacity: 0;
  }

  /* 舞台 C: 开源源码与节点联动 + 数据动效跳字 */
  .code-split { display: grid; grid-template-columns: ${isVertical ? '1fr' : '1.1fr 0.9fr'}; gap: 28px; }
  .code-box {
    border-radius: 20px; padding: 26px 30px; background: #05080F;
    border: 1.5px solid ${pal.border}; font-family: Consolas, "JetBrains Mono", monospace;
    font-size: 20px; line-height: 1.72; color: #CBD5E1; overflow: hidden;
  }
  .code-line { padding: 2px 10px; border-radius: 6px; border-left: 3px solid transparent; }
  .code-line.hl { background: rgba(47,227,200,0.14); border-left-color: ${pal.accent}; color: #FFFFFF; }
  .node-sync-box { display: grid; gap: 16px; }
  .metrics-row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; margin-top: 26px; }
  .metric-card {
    padding: 24px 28px; border-radius: 18px; background: ${pal.cardBg}; border: 1px solid ${pal.border};
    text-align: center;
  }
  .metric-num { font-size: 58px; font-weight: 900; color: ${pal.accent}; font-family: Consolas, monospace; line-height: 1.1; }
  .metric-lbl { font-size: 20px; color: ${pal.muted}; margin-top: 8px; }

  /* 舞台 D: 行动落版 */
  .cta-box {
    text-align: center; padding: 44px 52px; border-radius: 28px; max-width: 1460px; margin: 0 auto;
    background: ${pal.cardBg}; border: 2px solid ${pal.accent};
    box-shadow: 0 36px 100px rgba(0,0,0,0.52);
  }
  .cta-box h1 { font-size: ${isVertical ? 48 : 58}px; font-weight: 900; letter-spacing: -0.02em; line-height: 1.24; }
  .cta-cmd {
    display: inline-block; margin-top: 34px; padding: 18px 34px; border-radius: 14px;
    background: #05080F; border: 1px solid ${pal.border};
    font-family: Consolas, monospace; font-size: 26px; color: ${pal.accent};
  }

  /* 底部电影字幕与焦点提示条 */
  .sub-dock {
    position: absolute; bottom: 38px; left: 80px; right: 80px; z-index: 25;
    display: flex; flex-direction: column; align-items: center; gap: 10px;
  }
  .sub-pill {
    padding: 16px 34px; border-radius: 14px; background: rgba(6,8,12,0.84);
    border: 1px solid rgba(255,255,255,0.16); color: #FFFFFF;
    font-size: ${isVertical ? 32 : 34}px; font-weight: 700; line-height: 1.4;
    text-align: center; max-width: 1520px;
    box-shadow: 0 12px 32px rgba(0,0,0,0.45);
  }
  .sub-meta { font-size: 16px; color: ${pal.muted}; letter-spacing: 0.06em; }
</style></head>
<body>
  <div class="bg-grid"></div>
  <div class="glow-a" id="glowA"></div>
  <div class="glow-b" id="glowB"></div>
  <div class="hud-bar" id="hudBar"></div>

  <div class="hud-top">
    <span class="hud-pill">SHOT ${shotNo} / ${String(totalShots).padStart(2, '0')} · ${escapeHtml(shot.shotType || '动态演播')}</span>
    <span>${escapeHtml(resolvedTitle)}</span>
    <span id="tc" style="font-family:Consolas,monospace">00:00</span>
  </div>

  <div class="stage-wrap">
    ${sceneKind === 'hook' ? `
      <div class="hook-grid" id="hookGrid">
        ${painCards.map((w, idx) => `<div class="hook-win" id="hw${idx}"><b>${escapeHtml(w.title)}</b><span>${escapeHtml(w.detail)}</span></div>`).join('')}
      </div>
      <div class="hook-hero" id="hookHero">
        <h1>${escapeHtml(headline)}</h1>
        <p>${escapeHtml(visualPrompt || fullNarration)}</p>
      </div>
    ` : sceneKind === 'screencast' ? `
      <div class="ide-shell" id="ideShell">
        <div class="ide-topbar">
          <span class="ide-dot"></span>
          <b>${escapeHtml(resolvedTitle)} · 视觉演播舞台</b>
          <span style="margin-left:auto;color:${pal.accent};font-family:Consolas,monospace">${escapeHtml(shot.shotType || '焦点演示')}</span>
        </div>
        ${realScreenDataUrl ? `
        <div style="position:relative;flex:1;overflow:hidden;background:#0D111A;">
          <img src="${realScreenDataUrl}" alt="${escapeHtml(resolvedTitle)} 实景画面" style="width:100%;height:100%;object-fit:cover;object-position:center top;display:block;" />
          <div style="position:absolute;inset:0;background:radial-gradient(circle at ${activeFocus === 1 ? '22% 45%' : activeFocus === 2 ? '52% 42%' : '76% 48%'}, transparent 18%, rgba(5,8,15,0.42) 78%);pointer-events:none;"></div>
          <div style="position:absolute;left:${activeFocus === 1 ? '4%' : activeFocus === 2 ? '26%' : '56%'};top:14%;width:38%;height:68%;border:2.5px solid ${pal.accent};border-radius:14px;background:rgba(47,227,200,0.06);box-shadow:0 14px 36px rgba(0,0,0,0.32);pointer-events:none;">
            <span style="position:absolute;top:-16px;left:16px;padding:4px 14px;border-radius:999px;background:${pal.accent};color:#06121A;font-size:15px;font-weight:800;">聚焦演播 · <em id="syncPct" style="font-style:normal">0%</em></span>
          </div>
        </div>
        ` : `
        <div class="ide-cols">
          <div class="ide-col">
            <div class="ide-col-title">${escapeHtml(resolvedTitle)} · 叙事节奏</div>
            ${stageFlowCards.map((fc, idx) => `<div class="flow-card${idx === 0 ? ' active' : ''}" id="fc${idx + 1}"><b>${escapeHtml(fc.no)} ${escapeHtml(fc.title)}</b><span>${escapeHtml(fc.badge)}</span></div>`).join('')}
          </div>
          <div class="ide-col">
            <div class="ide-col-title">当前镜头核心内容</div>
            <div class="agent-bubble" id="ab1">${escapeHtml(fullNarration.slice(0, 96))}</div>
            <div class="flow-card active"><b>视觉风格：${escapeHtml(typeof chosenStyle === 'string' ? (chosenStyle || '默认风格') : (chosenStyle?.name || '默认风格'))}</b><span>${escapeHtml(shot.shotType || '主体镜头')}</span></div>
            <div class="agent-bubble" id="ab2">${escapeHtml((visualPrompt || highlights[0] || resolvedTitle).slice(0, 88))}</div>
          </div>
          <div class="ide-col" style="border-right:none">
            <div class="ide-col-title">关键表现速览</div>
            ${metrics.slice(0, 2).map((mt) => `<div class="param-row"><small>${escapeHtml(mt.label)}</small><b>${mt.end}${escapeHtml(mt.suffix)}</b></div>`).join('')}
            <div class="param-row"><small>焦点推进</small><b id="syncPct">0%</b></div>
          </div>
        </div>
        `}
        <div class="ripple" id="ripple"></div>
        <svg class="cursor" id="cursor" viewBox="0 0 24 24"><path fill="#FFFFFF" stroke="#0B0F17" stroke-width="2" d="M4 2 L20 12 L13 14 L10 21 Z"/></svg>
      </div>
    ` : sceneKind === 'code_sync' ? `
      <div class="code-split">
        ${isCodeSubject ? `
        <div class="code-box" id="codeBox">
          ${dynamicInfoLines.map((line, idx) => `<div class="code-line" id="cl${idx}">${escapeHtml(line)}</div>`).join('')}
        </div>
        ` : `
        <div class="hook-hero" id="codeBox" style="padding:34px 38px;display:flex;flex-direction:column;justify-content:space-between;gap:20px;">
          <div>
            <span class="hud-pill" style="margin-bottom:18px;font-size:17px;">${escapeHtml(shot.shotType || '核心看点')}</span>
            <h1 style="font-size:${isVertical ? 42 : 46}px;line-height:1.25;">${escapeHtml(headline)}</h1>
            <p style="font-size:22px;color:${pal.muted};margin-top:14px;line-height:1.55;">${escapeHtml((briefPoints[0] || fullNarration).slice(0, 72))}</p>
          </div>
          <svg viewBox="0 0 640 120" style="width:100%;height:110px;display:block;" aria-hidden="true">
            <defs>
              <linearGradient id="barGrad" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stop-color="${pal.accent}" stop-opacity="0.92"/>
                <stop offset="100%" stop-color="${pal.secondary}" stop-opacity="0.88"/>
              </linearGradient>
            </defs>
            <rect x="0" y="16" width="640" height="18" rx="9" fill="rgba(255,255,255,0.08)"/>
            <rect id="vizBar0" x="0" y="16" width="460" height="18" rx="9" fill="url(#barGrad)"/>
            <rect x="0" y="52" width="640" height="18" rx="9" fill="rgba(255,255,255,0.08)"/>
            <rect id="vizBar1" x="0" y="52" width="380" height="18" rx="9" fill="${pal.accent}" fill-opacity="0.72"/>
            <rect x="0" y="88" width="640" height="18" rx="9" fill="rgba(255,255,255,0.08)"/>
            <rect id="vizBar2" x="0" y="88" width="520" height="18" rx="9" fill="${pal.secondary}" fill-opacity="0.78"/>
          </svg>
        </div>
        `}
        <div class="node-sync-box">
          ${highlights.slice(0, 3).map((hl, idx) => `<div class="flow-card${idx === 0 ? ' active' : ''}" id="ns${idx + 1}"><b>${escapeHtml(hl.slice(0, 24))}</b><span>0${idx + 1}</span></div>`).join('')}
          <div class="agent-bubble">${escapeHtml((briefPoints[1] || fullNarration || resolvedTitle).slice(0, 78))}</div>
        </div>
      </div>
      <div class="metrics-row">
        ${metrics.map((m, idx) => `<div class="metric-card"><div class="metric-num" id="mn${idx}" data-end="${m.end}" data-dec="${m.decimals || 0}" data-suf="${escapeHtml(m.suffix)}">0${escapeHtml(m.suffix)}</div><div class="metric-lbl">${escapeHtml(m.label)}</div></div>`).join('')}
      </div>
    ` : `
      <div class="cta-box" id="ctaBox">
        <span class="hud-pill" style="margin-bottom:20px">${escapeHtml(resolvedTitle)}</span>
        <h1>${escapeHtml(headline)}</h1>
        <div class="cta-cmd" id="ctaCmd"></div>
      </div>
    `}
  </div>

  ${showSubtitle ? `<div class="sub-dock">
    <div class="sub-pill" id="subPill">${escapeHtml(shot.subtitle || shot.narration || headline)}</div>
    <div class="sub-meta">${escapeHtml(shot.camera || '动态演播')} · ${escapeHtml(resolvedTitle)}</div>
  </div>` : ''}

<script>
  var KIND = ${JSON.stringify(sceneKind)};
  var CTA_TEXT = ${JSON.stringify(resolvedCta)};
  var CODE_LINE_COUNT = ${dynamicInfoLines.length};
  var FLOW_CARD_COUNT = ${stageFlowCards.length};
  var PAIN_CARD_COUNT = ${painCards.length};
  var HIGHLIGHT_COUNT = ${Math.min(3, highlights.length)};
  function easeOut(x) { return 1 - Math.pow(1 - Math.max(0, Math.min(1, x)), 3); }
  window.__setFrameTime = function(sec, total) {
    var dur = Math.max(1, Number(total) || 5);
    var t = Math.max(0, Math.min(dur, Number(sec) || 0));
    var p = t / dur;
    document.getElementById('hudBar').style.width = (p * 100).toFixed(1) + '%';
    var si = Math.floor(t);
    document.getElementById('tc').textContent = String(Math.floor(si / 60)).padStart(2,'0') + ':' + String(si % 60).padStart(2,'0');
    document.getElementById('glowA').style.transform = 'translate(' + (Math.sin(p * 6.28) * 60).toFixed(1) + 'px,' + (Math.cos(p * 6.28) * 40).toFixed(1) + 'px)';

    if (KIND === 'hook') {
      for (var i = 0; i < PAIN_CARD_COUNT; i++) {
        var hw = document.getElementById('hw' + i);
        if (!hw) continue;
        var out = Math.max(0, (p - 0.18 - i * 0.08) * 1.9);
        hw.style.opacity = String(Math.max(0.15, 1 - easeOut(out) * 0.85));
        hw.style.transform = 'translateY(' + (easeOut(out) * (i % 2 ? 26 : -26)).toFixed(1) + 'px) scale(' + (1 - easeOut(out) * 0.1).toFixed(3) + ')';
      }
      var hero = document.getElementById('hookHero');
      var he = easeOut(Math.min(1, p * 2.2));
      hero.style.transform = 'translateY(' + ((1 - he) * 32).toFixed(1) + 'px) scale(' + (0.95 + 0.05 * he).toFixed(4) + ')';
      hero.style.opacity = String(0.2 + 0.8 * he);
    } else if (KIND === 'screencast') {
      var zoom = p < 0.2 ? 1 : (p < 0.8 ? 1 + 0.16 * easeOut((p - 0.2) / 0.6) : 1.16 - 0.08 * easeOut((p - 0.8) / 0.2));
      document.getElementById('ideShell').style.transform = 'scale(' + zoom.toFixed(4) + ')';
      var activeStep = Math.min(FLOW_CARD_COUNT, Math.floor(p * Math.max(1, FLOW_CARD_COUNT)) + 1);
      for (var j = 1; j <= FLOW_CARD_COUNT; j++) {
        var fc = document.getElementById('fc' + j);
        if (fc) fc.className = 'flow-card' + (j === activeStep ? ' active' : '');
      }
      var pct = Math.min(100, Math.round(p * 100));
      var sp = document.getElementById('syncPct');
      if (sp) sp.textContent = pct + '%';
      var cx = 180 + Math.sin(p * Math.PI * 1.4) * 420 + p * 380;
      var cy = 190 + Math.cos(p * Math.PI * 2) * 110 + p * 90;
      var cur = document.getElementById('cursor');
      if (cur) { cur.style.left = cx.toFixed(1) + 'px'; cur.style.top = cy.toFixed(1) + 'px'; }
      var rip = document.getElementById('ripple');
      var rp = (p * 3) % 1;
      if (rip) {
        rip.style.left = cx.toFixed(1) + 'px';
        rip.style.top = cy.toFixed(1) + 'px';
        rip.style.opacity = String(Math.max(0, 0.85 * (1 - rp)));
        rip.style.transform = 'translate(-50%,-50%) scale(' + (0.2 + rp * 1.4).toFixed(2) + ')';
      }
    } else if (KIND === 'code_sync') {
      var activeLine = Math.floor(p * Math.max(1, CODE_LINE_COUNT)) % Math.max(1, CODE_LINE_COUNT);
      for (var k = 0; k < CODE_LINE_COUNT; k++) {
        var cl = document.getElementById('cl' + k);
        if (cl) cl.className = 'code-line' + (k === activeLine ? ' hl' : '');
      }
      var nsIdx = (Math.floor(p * Math.max(1, HIGHLIGHT_COUNT)) % Math.max(1, HIGHLIGHT_COUNT)) + 1;
      for (var m = 1; m <= HIGHLIGHT_COUNT; m++) {
        var ns = document.getElementById('ns' + m);
        if (ns) ns.className = 'flow-card' + (m === nsIdx ? ' active' : '');
      }
      var barTargets = [510, 390, 560];
      for (var b = 0; b < 3; b++) {
        var vb = document.getElementById('vizBar' + b);
        if (vb) vb.setAttribute('width', String(Math.round(80 + (barTargets[b] - 80) * easeOut(Math.min(1, p * 1.5 + b * 0.1)))));
      }
      for (var u = 0; u < 3; u++) {
        var el = document.getElementById('mn' + u);
        if (!el) continue;
        var targetVal = Number(el.getAttribute('data-end') || 0);
        var dec = Number(el.getAttribute('data-dec') || 0);
        var suf = el.getAttribute('data-suf') || '';
        var curVal = targetVal * easeOut(Math.min(1, p * 1.7));
        el.textContent = (dec > 0 ? curVal.toFixed(dec) : String(Math.round(curVal))) + suf;
      }
    } else {
      var cb = document.getElementById('ctaBox');
      var ce = easeOut(Math.min(1, p * 2.4));
      cb.style.transform = 'scale(' + (0.94 + 0.06 * ce).toFixed(4) + ')';
      cb.style.opacity = String(0.25 + 0.75 * ce);
      var cmdEl = document.getElementById('ctaCmd');
      var len = Math.max(1, Math.round(CTA_TEXT.length * Math.min(1, p * 1.6)));
      if (cmdEl) cmdEl.textContent = CTA_TEXT.slice(0, len) + (p < 0.85 ? ' |' : '');
    }
  };
  window.__setFrameTime(0, 5);
</script>
</body></html>`;
}

/**
 * 构建具备发布会气质的纯代码动效 HTML（保留向后兼容 M5 调用，文案按传入主题动态填充）
 */
function buildMotionShowcaseHtml({
  title = '创意视频演播',
  subtitle = '',
  painPoints = [],
  sellingPoints = [],
  ctaText = '',
  cards = [],
  accentColor = '#007AFF',
  dark = true,
  width = 1920,
  height = 1080,
}) {
  const safeTitle = String(title || '创意视频演播').trim() || '创意视频演播';
  const painList = normalizeTextItems(painPoints);
  const sellList = normalizeTextItems(sellingPoints);
  const safeCards = Array.isArray(cards) && cards.length > 0
    ? cards
    : [
        {
          tag: '01 · 场景破题',
          heading: painList[0] || safeTitle,
          body: subtitle || painList.slice(1).join('；') || `围绕「${safeTitle}」展开的核心洞察`,
        },
        {
          tag: '02 · 核心亮点',
          heading: sellList[0] || safeTitle,
          body: sellList.slice(1).join(' · ') || subtitle || `突出「${safeTitle}」的关键价值与细节`,
        },
        {
          tag: '03 · 行动落版',
          heading: ctaText || safeTitle,
          body: subtitle || sellList[0] || safeTitle,
        },
      ];
  const bg = dark ? '#0B0F17' : '#F5F7FA';
  const fg = dark ? '#F5F5F7' : '#111827';
  const muted = dark ? 'rgba(245,245,247,0.68)' : 'rgba(17,24,39,0.68)';
  const cardBg = dark ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.88)';
  const border = dark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.08)';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: ${width}px; height: ${height}px; overflow: hidden;
    background: ${bg}; color: ${fg};
    font-family: "PingFang SC", "Microsoft YaHei UI", "Segoe UI", sans-serif;
    position: relative;
  }
  .orb {
    position: absolute; border-radius: 50%; filter: blur(110px); opacity: 0.42;
    background: radial-gradient(circle, ${accentColor}, transparent 70%);
    pointer-events: none;
  }
  .stage {
    position: relative; z-index: 2; width: 100%; height: 100%;
    padding: 88px 110px; display: flex; flex-direction: column; justify-content: space-between;
  }
  .kicker { font-size: 24px; letter-spacing: 0.14em; color: ${accentColor}; font-weight: 700; text-transform: uppercase; }
  .hero { max-width: 86%; }
  .hero h1 { font-size: ${width > height ? 78 : 58}px; line-height: 1.18; font-weight: 800; margin-top: 20px; letter-spacing: -0.02em; }
  .hero p { font-size: ${width > height ? 32 : 26}px; line-height: 1.65; color: ${muted}; margin-top: 26px; max-width: 1120px; }
  .card {
    background: ${cardBg}; border: 1px solid ${border}; backdrop-filter: blur(24px);
    border-radius: 28px; padding: 38px 44px;
    box-shadow: 0 28px 80px rgba(0,0,0,0.22);
  }
  .progress-wrap { width: 100%; height: 6px; background: ${border}; border-radius: 999px; overflow: hidden; margin-top: 28px; }
  .progress-bar { height: 100%; background: ${accentColor}; width: 0%; border-radius: 999px; }
  .footer { display: flex; justify-content: space-between; align-items: center; color: ${muted}; font-size: 22px; }
</style>
</head>
<body>
  <div id="orb1" class="orb" style="width: 780px; height: 780px; left: -120px; top: -140px;"></div>
  <div id="orb2" class="orb" style="width: 660px; height: 660px; right: -100px; bottom: -140px;"></div>
  <div class="stage">
    <div>
      <div id="tag" class="kicker">${escapeHtml(safeCards[0].tag || 'SCENE 01')}</div>
    </div>
    <div id="hero" class="hero card">
      <h1 id="headline">${escapeHtml(safeCards[0].heading || safeTitle)}</h1>
      <p id="body">${escapeHtml(safeCards[0].body || subtitle)}</p>
      <div class="progress-wrap"><div id="bar" class="progress-bar"></div></div>
    </div>
    <div class="footer">
      <span>${escapeHtml(safeTitle)}</span>
      <span id="timecode">00:00</span>
    </div>
  </div>
<script>
  var CARDS = ${JSON.stringify(safeCards)};
  function easeOutCubic(x) { return 1 - Math.pow(1 - Math.max(0, Math.min(1, x)), 3); }
  window.__setFrameTime = function(sec, total) {
    var dur = Math.max(1, Number(total) || 6);
    var t = Math.max(0, Math.min(dur, Number(sec) || 0));
    var ratio = t / dur;
    var segCount = CARDS.length;
    var segDur = dur / segCount;
    var idx = Math.min(segCount - 1, Math.floor(t / segDur));
    var localT = (t - idx * segDur) / segDur;
    var cur = CARDS[idx];
    document.getElementById('tag').textContent = cur.tag || ('SCENE 0' + (idx + 1));
    document.getElementById('headline').textContent = cur.heading || '';
    document.getElementById('body').textContent = cur.body || '';
    document.getElementById('bar').style.width = (ratio * 100).toFixed(1) + '%';
    var enter = easeOutCubic(Math.min(1, localT * 3.5));
    var hero = document.getElementById('hero');
    hero.style.opacity = String(0.15 + 0.85 * enter);
    hero.style.transform = 'translateY(' + ((1 - enter) * 28).toFixed(1) + 'px) scale(' + (0.97 + 0.03 * enter).toFixed(4) + ')';
    document.getElementById('orb1').style.transform = 'translate(' + (Math.sin(ratio * Math.PI * 2) * 80).toFixed(1) + 'px,' + (Math.cos(ratio * Math.PI * 2) * 50).toFixed(1) + 'px)';
    document.getElementById('orb2').style.transform = 'translate(' + (-Math.sin(ratio * Math.PI * 2) * 70).toFixed(1) + 'px,' + (-Math.cos(ratio * Math.PI * 2) * 60).toFixed(1) + 'px)';
    var s = Math.floor(t);
    document.getElementById('timecode').textContent = String(Math.floor(s / 60)).padStart(2,'0') + ':' + String(s % 60).padStart(2,'0');
  };
  window.__setFrameTime(0, 6);
</script>
</body>
</html>`;
}

/**
 * 将任意可按时间步进的 HTML 动画代码渲染并合成为 1080P MP4。
 */
async function renderHtmlAnimationToMp4({
  html,
  outMp4Path,
  durationSec = 6,
  fps = 24,
  width = 1920,
  height = 1080,
  ffmpegPath,
  captureAnimationFrames = null,
  audioPath = '',
  keyframeOutPath = '',
  onProgress = null,
}) {
  if (!ffmpegPath) throw new Error('未检测到本机 FFmpeg，无法合成动效视频。');
  const workDir = path.join(path.dirname(outMp4Path), `_anim_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`);
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(path.dirname(outMp4Path), { recursive: true });

  try {
    let files = [];
    if (typeof captureAnimationFrames === 'function') {
      files = await captureAnimationFrames(html, { width, height, durationSec, fps, outDir: workDir, onProgress }) || [];
    }

    if (files.length > 0) {
      if (keyframeOutPath) {
        try {
          const sampleIdx = Math.min(files.length - 1, Math.floor(files.length * 0.65));
          fs.mkdirSync(path.dirname(keyframeOutPath), { recursive: true });
          fs.copyFileSync(files[sampleIdx], keyframeOutPath);
        } catch {}
      }
      if (typeof onProgress === 'function') {
        try {
          onProgress({
            stage: 'ffmpeg_encode',
            progressText: '正在 FFmpeg 封装 1080P MP4…',
            progressPercent: 92,
          });
        } catch {}
      }
      const framePattern = path.join(workDir, 'frame-%04d.png');
      const dur = Math.max(0.5, Number(durationSec) || 6);
      const effectiveInFps = Math.max(4, Math.min(30, files.length / dur));
      const args = ['-y', '-framerate', effectiveInFps.toFixed(3), '-i', framePattern];
      const hasAudio = audioPath && fs.existsSync(audioPath);
      if (hasAudio) {
        args.push('-i', audioPath);
      } else {
        args.push('-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo');
      }
      args.push(
        '-t', Number(durationSec).toFixed(2),
        '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,fps=25,format=yuv420p`,
        '-af', `aresample=44100,aformat=channel_layouts=stereo,apad,afade=t=in:ss=0:d=0.04,afade=t=out:st=${Math.max(0.2, durationSec - 0.1).toFixed(2)}:d=0.08`,
        '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k',
        '-shortest',
        '-movflags', '+faststart',
        outMp4Path,
      );
      await runFfmpeg(ffmpegPath, args);
      return { ok: true, mp4Path: outMp4Path, source: 'html_motion_frames', durationSec };
    }

    const args = [
      '-y',
      '-f', 'lavfi',
      '-i', `color=c=#0F172A:s=${width}x${height}:r=${fps}:d=${durationSec}`,
      '-f', 'lavfi',
      '-i', 'anullsrc=r=44100:cl=stereo',
      '-t', Number(durationSec).toFixed(2),
      '-c:v', 'libx264',
      '-c:a', 'aac',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      outMp4Path,
    ];
    await runFfmpeg(ffmpegPath, args);
    return { ok: true, mp4Path: outMp4Path, source: 'ffmpeg_fallback_clip', durationSec };
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
  }
}

/**
 * 打开真实网址（如作品网站 / GitHub 仓库主页）自动滚动并捕获连贯演示视频 MP4。
 */
async function recordWebShowcaseToMp4({
  url,
  outMp4Path,
  durationSec = 6,
  fps = 12,
  width = 1920,
  height = 1080,
  ffmpegPath,
  captureWebMotionFrames = null,
}) {
  if (!/^https?:\/\//i.test(String(url || ''))) {
    throw new Error('自动录屏演示仅支持 http:// 或 https:// 网址。');
  }
  if (!ffmpegPath) throw new Error('未检测到 FFmpeg，无法输出网址演播录屏。');

  const workDir = path.join(path.dirname(outMp4Path), `_webrec_${Date.now().toString(36)}`);
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(path.dirname(outMp4Path), { recursive: true });

  try {
    let hasFrames = false;
    if (typeof captureWebMotionFrames === 'function') {
      const frames = await captureWebMotionFrames(url, { width, height, durationSec, fps, outDir: workDir });
      hasFrames = Array.isArray(frames) && frames.length > 0;
    }
    if (!hasFrames) {
      throw new Error('网页演播抓帧器未能捕获页面帧，请确认该网址可访问且处于桌面运行环境。');
    }
    await runFfmpeg(ffmpegPath, [
      '-y',
      '-framerate', String(fps),
      '-i', path.join(workDir, 'frame-%04d.png'),
      '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`,
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      outMp4Path,
    ]);
    return { ok: true, mp4Path: outMp4Path, url, durationSec };
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
  }
}

function normalizeZoomKeyframes(zoomKeyframes = [], durationSec = 5, width = 1920, height = 1080) {
  const dur = Math.max(1, Number(durationSec) || 5);
  if (!Array.isArray(zoomKeyframes) || zoomKeyframes.length === 0) return [];
  const normCoord = (val, base) => {
    const num = Number(val);
    if (!Number.isFinite(num)) return 0.5;
    if (num > 1) return Math.max(0, Math.min(1, num / base));
    return Math.max(0, Math.min(1, num));
  };
  const normBox = (box) => {
    if (!box || typeof box !== 'object') return null;
    const rawW = Number(box.w ?? box.width ?? 0);
    const rawH = Number(box.h ?? box.height ?? 0);
    if (!Number.isFinite(rawW) || !Number.isFinite(rawH) || rawW <= 0 || rawH <= 0) return null;
    const isNormalized = rawW <= 1 && rawH <= 1 && Number(box.x ?? 0) <= 1 && Number(box.y ?? 0) <= 1;
    const x = isNormalized ? Number(box.x || 0) : Number(box.x || 0) / width;
    const y = isNormalized ? Number(box.y || 0) : Number(box.y || 0) / height;
    const w = isNormalized ? rawW : rawW / width;
    const h = isNormalized ? rawH : rawH / height;
    return {
      x: Math.max(0, Math.min(0.98, x)),
      y: Math.max(0, Math.min(0.98, y)),
      w: Math.max(0.02, Math.min(1, w)),
      h: Math.max(0.02, Math.min(1, h)),
      label: String(box.label || '').trim(),
    };
  };
  return zoomKeyframes
    .map((kf) => {
      if (!kf || typeof kf !== 'object') return null;
      const atSec = Math.max(0, Math.min(dur, Number(kf.atSec ?? kf.time ?? 0) || 0));
      const scale = Math.max(1, Math.min(3.5, Number(kf.scale) || 1));
      const focusX = normCoord(kf.focusX ?? 0.5, width);
      const focusY = normCoord(kf.focusY ?? 0.5, height);
      const highlightBox = normBox(kf.highlightBox);
      return { atSec, scale, focusX, focusY, highlightBox };
    })
    .filter(Boolean)
    .sort((a, b) => a.atSec - b.atSec);
}

/**
 * 构造支持逐帧时间步进的录屏平滑推拉/缩放/区域框选高亮 HTML（将同目录 ws-frame-*.png 合成 1080P 镜头）。
 */
function buildWorkspaceZoomOverlayHtml({
  frameFileNames = [],
  durationSec = 5,
  width = 1920,
  height = 1080,
  zoomKeyframes = [],
  zoomStyle = 'cinematic_push',
}) {
  const dur = Math.max(1, Number(durationSec) || 5);
  const kfs = zoomKeyframes.length > 0
    ? zoomKeyframes
    : (zoomStyle === 'pan_showcase'
        ? [
            { atSec: 0, scale: 1.12, focusX: 0.25, focusY: 0.5, highlightBox: null },
            { atSec: dur, scale: 1.12, focusX: 0.75, focusY: 0.5, highlightBox: null },
          ]
        : [
            { atSec: 0, scale: 1.0, focusX: 0.5, focusY: 0.5, highlightBox: null },
            { atSec: dur * 0.65, scale: 1.14, focusX: 0.5, focusY: 0.45, highlightBox: null },
            { atSec: dur, scale: 1.1, focusX: 0.5, focusY: 0.5, highlightBox: null },
          ]);

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: ${width}px; height: ${height}px; overflow: hidden;
    background: #0B0F17; position: relative;
    font-family: "PingFang SC", "Microsoft YaHei UI", sans-serif;
  }
  #cam-stage {
    position: absolute; inset: 0;
    transform-origin: 0 0;
    will-change: transform;
  }
  #frame-img {
    width: ${width}px; height: ${height}px;
    object-fit: cover; display: block;
  }
  #spotlight-mask {
    position: absolute; inset: 0;
    background: rgba(8, 11, 18, 0.52);
    opacity: 0; pointer-events: none;
  }
  #hl-box {
    position: absolute; display: none;
    border: 3px solid #2FE3C8;
    border-radius: 12px;
    box-shadow: 0 0 0 9999px rgba(8, 11, 18, 0.46), 0 0 28px rgba(47, 227, 200, 0.55);
    pointer-events: none;
  }
  #hl-label {
    position: absolute; left: 0; top: -44px;
    background: #111827; color: #F8FAFC;
    border: 1.5px solid #2FE3C8;
    border-radius: 8px; padding: 6px 14px;
    font-size: 20px; font-weight: 700; white-space: nowrap;
    box-shadow: 0 8px 24px rgba(0,0,0,0.45);
  }
</style>
</head>
<body>
  <div id="cam-stage">
    <img id="frame-img" src="./${escapeHtml(frameFileNames[0] || '')}" alt="workspace-frame" />
    <div id="hl-box"><div id="hl-label"></div></div>
  </div>
<script>
  var FRAMES = ${JSON.stringify(frameFileNames)};
  var KFS = ${JSON.stringify(kfs)};
  var W = ${width};
  var H = ${height};
  function smoothstep(x) {
    var t = Math.max(0, Math.min(1, x));
    return t * t * (3 - 2 * t);
  }
  function sampleKf(sec) {
    if (!KFS.length) return { scale: 1, focusX: 0.5, focusY: 0.5, highlightBox: null };
    if (sec <= KFS[0].atSec) return KFS[0];
    if (sec >= KFS[KFS.length - 1].atSec) return KFS[KFS.length - 1];
    for (var i = 0; i < KFS.length - 1; i++) {
      var a = KFS[i], b = KFS[i + 1];
      if (sec >= a.atSec && sec <= b.atSec) {
        var span = Math.max(0.0001, b.atSec - a.atSec);
        var u = smoothstep((sec - a.atSec) / span);
        var activeBox = (u < 0.5 ? a.highlightBox : b.highlightBox) || a.highlightBox || b.highlightBox || null;
        return {
          scale: a.scale + (b.scale - a.scale) * u,
          focusX: a.focusX + (b.focusX - a.focusX) * u,
          focusY: a.focusY + (b.focusY - a.focusY) * u,
          highlightBox: activeBox,
        };
      }
    }
    return KFS[KFS.length - 1];
  }
  window.__setFrameTime = function(sec, total) {
    var dur = Math.max(0.5, Number(total) || ${dur});
    var t = Math.max(0, Math.min(dur, Number(sec) || 0));
    if (FRAMES.length > 0) {
      var idx = Math.min(FRAMES.length - 1, Math.floor((t / dur) * FRAMES.length));
      var img = document.getElementById('frame-img');
      var targetSrc = './' + FRAMES[idx];
      if (img.getAttribute('src') !== targetSrc) img.setAttribute('src', targetSrc);
    }
    var st = sampleKf(t);
    var scale = Math.max(1, Math.min(3.5, Number(st.scale) || 1));
    var rawTx = (W * 0.5) - (st.focusX * W * scale);
    var rawTy = (H * 0.5) - (st.focusY * H * scale);
    var minTx = W - W * scale;
    var minTy = H - H * scale;
    var tx = Math.max(minTx, Math.min(0, rawTx));
    var ty = Math.max(minTy, Math.min(0, rawTy));
    var stage = document.getElementById('cam-stage');
    stage.style.transform = 'translate(' + tx.toFixed(2) + 'px,' + ty.toFixed(2) + 'px) scale(' + scale.toFixed(4) + ')';

    var boxEl = document.getElementById('hl-box');
    var labelEl = document.getElementById('hl-label');
    if (st.highlightBox) {
      var bx = st.highlightBox;
      boxEl.style.display = 'block';
      boxEl.style.left = (bx.x * W).toFixed(1) + 'px';
      boxEl.style.top = (bx.y * H).toFixed(1) + 'px';
      boxEl.style.width = (bx.w * W).toFixed(1) + 'px';
      boxEl.style.height = (bx.h * H).toFixed(1) + 'px';
      if (bx.label) {
        labelEl.style.display = 'block';
        labelEl.textContent = bx.label;
        labelEl.style.top = (bx.y * H < 56) ? ((bx.h * H + 10).toFixed(1) + 'px') : '-44px';
      } else {
        labelEl.style.display = 'none';
      }
    } else {
      boxEl.style.display = 'none';
    }
  };
  window.__setFrameTime(0, ${dur});
</script>
</body>
</html>`;
}

function buildFfmpegZoomFilter({ width, height, durationSec, zoomKeyframes = [], zoomStyle = 'cinematic_push' }) {
  const dur = Math.max(1, Number(durationSec) || 5);
  if (!Array.isArray(zoomKeyframes) || zoomKeyframes.length === 0) {
    const padW = Math.round(width * 1.14);
    const padH = Math.round(height * 1.14);
    return zoomStyle === 'pan_showcase'
      ? `scale=${padW}:${padH},crop=w=${width}:h=${height}:x='round((iw-ow)*min(1,t/${dur}))':y='round((ih-oh)/2)',format=yuv420p`
      : `scale=${padW}:${padH},crop=w=${width}:h=${height}:x='round((iw-ow)/2)':y='round((ih-oh)*(1-min(1,t/${dur})))',format=yuv420p`;
  }
  const first = zoomKeyframes[0];
  const last = zoomKeyframes[zoomKeyframes.length - 1];

  const s0 = Math.max(1, first.scale || 1);
  const s1 = Math.max(1, last.scale || 1);
  const fx0 = first.focusX ?? 0.5;
  const fx1 = last.focusX ?? 0.5;
  const fy0 = first.focusY ?? 0.5;
  const fy1 = last.focusY ?? 0.5;

  const prog = `min(1,t/${dur})`;
  const curScale = `(${s0.toFixed(3)}+(${(s1 - s0).toFixed(3)})*${prog})`;
  const scaledW = `max(${width},trunc(${width}*${curScale}/2)*2)`;
  const scaledH = `max(${height},trunc(${height}*${curScale}/2)*2)`;
  const curFx = `(${fx0.toFixed(4)}+(${(fx1 - fx0).toFixed(4)})*${prog})`;
  const curFy = `(${fy0.toFixed(4)}+(${(fy1 - fy0).toFixed(4)})*${prog})`;
  const cropX = `max(0,min(iw-${width},trunc(${curFx}*iw-${width}/2)))`;
  const cropY = `max(0,min(ih-${height},trunc(${curFy}*ih-${height}/2)))`;

  const boxes = zoomKeyframes.filter((k) => k.highlightBox);
  const drawBoxes = boxes.map((k) => {
    const b = k.highlightBox;
    const x = Math.round(b.x * width);
    const y = Math.round(b.y * height);
    const w = Math.round(b.w * width);
    const h = Math.round(b.h * height);
    const tStart = Math.max(0, k.atSec - 0.8).toFixed(2);
    const tEnd = Math.min(dur, k.atSec + 1.8).toFixed(2);
    return `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=0x2FE3C8@0.9:t=4:enable='between(t,${tStart},${tEnd})'`;
  });

  return [
    `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`,
    ...drawBoxes,
    `scale=w='${scaledW}':h='${scaledH}':eval=frame`,
    `crop=w=${width}:h=${height}:x='${cropX}':y='${cropY}'`,
    'format=yuv420p',
  ].join(',');
}

/**
 * 直接录制当前造物软件桌面工作台界面序列帧，并结合 viewTarget 与 zoomKeyframes
 * 应用平滑放大、缩小、平移聚焦与高亮框选标注，压制为 1080P MP4 演示片段。
 */
async function recordWorkspaceShowcaseToMp4({
  outMp4Path,
  durationSec = 5,
  zoomStyle = 'cinematic_push',
  viewTarget = 'current',
  zoomKeyframes = [],
  fps = 16,
  width = 1920,
  height = 1080,
  ffmpegPath,
  captureWorkspaceMotionFrames = null,
  captureAnimationFrames = null,
}) {
  if (!ffmpegPath) throw new Error('未检测到 FFmpeg，无法输出工作台实操录屏。');
  const workDir = path.join(path.dirname(outMp4Path), `_wsrec_${Date.now().toString(36)}`);
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(path.dirname(outMp4Path), { recursive: true });

  try {
    let frames = [];
    if (typeof captureWorkspaceMotionFrames === 'function') {
      frames = await captureWorkspaceMotionFrames({
        width,
        height,
        durationSec,
        fps,
        outDir: workDir,
        viewTarget: viewTarget || 'current',
      });
    }
    if (!Array.isArray(frames) || frames.length === 0) {
      throw new Error('造物工作台录屏抓帧器未能获取画面帧，请确认桌面窗口已渲染就绪。');
    }
    const dur = Math.max(1, Number(durationSec) || 5);
    const normKfs = normalizeZoomKeyframes(zoomKeyframes, dur, width, height);
    const effectiveInputFps = Math.max(4, Math.min(30, frames.length / dur));

    // 若提供离屏帧渲染器且需要关键帧缩放/框选标注，则优先走高精度平滑插值 + 中文角标合成
    if (typeof captureAnimationFrames === 'function' && normKfs.length > 0) {
      const frameFileNames = frames.map((fp) => path.basename(fp));
      const overlayHtml = buildWorkspaceZoomOverlayHtml({
        frameFileNames,
        durationSec: dur,
        width,
        height,
        zoomKeyframes: normKfs,
        zoomStyle,
      });
      const overlayFps = Math.max(8, Math.min(18, Math.floor(180 / dur), Number(fps) || 12));
      const outZoomFiles = await captureAnimationFrames(overlayHtml, {
        width,
        height,
        durationSec: dur,
        fps: overlayFps,
        outDir: workDir,
      }) || [];
      if (outZoomFiles.length > 0) {
        const outFps = Math.max(4, Math.min(30, outZoomFiles.length / dur));
        await runFfmpeg(ffmpegPath, [
          '-y',
          '-framerate', outFps.toFixed(3),
          '-i', path.join(workDir, 'frame-%04d.png'),
          '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
          '-t', dur.toFixed(2),
          '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,fps=25,format=yuv420p`,
          '-c:v', 'libx264',
          '-preset', 'veryfast',
          '-pix_fmt', 'yuv420p',
          '-c:a', 'aac', '-b:a', '128k',
          '-shortest',
          '-movflags', '+faststart',
          outMp4Path,
        ]);
        return {
          ok: true,
          mp4Path: outMp4Path,
          target: 'zaowu_workspace',
          viewTarget: viewTarget || 'current',
          durationSec: dur,
          zoomStyle,
          zoomKeyframesCount: normKfs.length,
          frameCount: outZoomFiles.length,
        };
      }
    }

    const vf = buildFfmpegZoomFilter({
      width,
      height,
      durationSec: dur,
      zoomKeyframes: normKfs,
      zoomStyle,
    });

    await runFfmpeg(ffmpegPath, [
      '-y',
      '-framerate', effectiveInputFps.toFixed(3),
      '-i', path.join(workDir, 'ws-frame-%04d.png'),
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
      '-t', dur.toFixed(2),
      '-vf', vf,
      '-r', '25',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k',
      '-shortest',
      '-movflags', '+faststart',
      outMp4Path,
    ]);
    return {
      ok: true,
      mp4Path: outMp4Path,
      target: 'zaowu_workspace',
      viewTarget: viewTarget || 'current',
      durationSec: dur,
      zoomStyle,
      zoomKeyframesCount: normKfs.length,
      frameCount: frames.length,
    };
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
  }
}

async function renderPosterHtmlToPng({ html, outPngPath, width = 1080, height = 1440, renderHtmlToPng }) {
  if (typeof renderHtmlToPng !== 'function') {
    throw new Error('海报渲染需在 Electron 桌面环境中调用离屏渲染器。');
  }
  fs.mkdirSync(path.dirname(outPngPath), { recursive: true });
  await renderHtmlToPng(html, outPngPath, width, height);
  return { ok: true, pngPath: outPngPath, width, height };
}

async function runCustomRenderSkill(skillName, payload) {
  const fn = customRenderSkills.get(String(skillName));
  if (!fn) throw new Error(`未注册自定义渲染技能：${skillName}`);
  return fn(payload);
}

module.exports = {
  registerRenderSkill,
  runCustomRenderSkill,
  parseStylePalette,
  buildStyleOptionPreviewHtml,
  buildHighImpactPromoSceneHtml,
  buildMotionShowcaseHtml,
  normalizeZoomKeyframes,
  buildWorkspaceZoomOverlayHtml,
  renderHtmlAnimationToMp4,
  recordWebShowcaseToMp4,
  recordWorkspaceShowcaseToMp4,
  renderPosterHtmlToPng,
};
