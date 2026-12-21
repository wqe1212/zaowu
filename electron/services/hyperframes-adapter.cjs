'use strict';
/**
 * HyperFrames 轻量兼容适配层（零新增 npm 依赖）。
 *
 * Adapted from:
 * - heygen-com/hyperframes (Apache-2.0): declarative data-start / data-duration /
 *   data-track-index timeline composition and window.__timelines deterministic seeking contract.
 * Modifications for ZaoWu:
 * - Built-in lightweight GSAP-like paused timeline shim + postMessage playback controller
 *   (zw-design:hyperframes-control / zw-design:hyperframes-state) for Design Studio iframe canvas.
 * - Deterministic SVG snapshot & pure-Node zlib PNG fallback encoder for zero-dependency exports.
 */
const zlib = require('zlib');
const { normalizeTokens, tokensToCssVariables } = require('../../shared/design-token-contract.cjs');
const { BRIDGE_MESSAGE_TYPES } = require('../../shared/live-artifact-contract.cjs');

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildHyperframesRuntimeScript({ durationSec = 4, fps = 60 } = {}) {
  const safeDur = Math.max(0.5, Math.min(120, Number(durationSec) || 4));
  const safeFps = Math.max(12, Math.min(60, Number(fps) || 60));
  const ctrlType = BRIDGE_MESSAGE_TYPES.HYPERFRAMES_CONTROL;
  const stateType = BRIDGE_MESSAGE_TYPES.HYPERFRAMES_STATE;

  return `<script data-zw-hyperframes-runtime="1">
(function () {
  var defaultDuration = ${safeDur};
  var fps = ${safeFps};
  var currentTime = 0;
  var playing = false;
  var rate = 1;
  var rafId = null;
  var lastTs = 0;

  window.__timelines = window.__timelines || {};

  function resolveTargets(target) {
    if (!target) return [];
    if (typeof target === 'string') return Array.prototype.slice.call(document.querySelectorAll(target));
    if (target.nodeType === 1) return [target];
    if (Array.isArray(target)) return target;
    return [];
  }

  function applyVars(el, fromVars, toVars, p) {
    var keys = Object.keys(toVars || {});
    var tx = null;
    var ty = null;
    var sc = null;
    var rot = null;
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k === 'duration' || k === 'ease' || k === 'delay') continue;
      var toV = toVars[k];
      var fromV = (fromVars && fromVars[k] !== undefined) ? fromVars[k] : toV;
      var cur = (typeof fromV === 'number' && typeof toV === 'number') ? (fromV + (toV - fromV) * p) : toV;
      if (k === 'opacity') el.style.opacity = String(Number(cur).toFixed(3));
      else if (k === 'x') tx = Number(cur) || 0;
      else if (k === 'y') ty = Number(cur) || 0;
      else if (k === 'scale') sc = Number(cur);
      else if (k === 'rotate' || k === 'rotation') rot = Number(cur) || 0;
      else el.style[k] = String(cur);
    }
    var tfParts = [];
    if (tx !== null || ty !== null) {
      tfParts.push('translate3d(' + Number(tx || 0).toFixed(2) + 'px,' + Number(ty || 0).toFixed(2) + 'px,0)');
    }
    if (sc !== null && !isNaN(sc)) tfParts.push('scale(' + Number(sc).toFixed(3) + ')');
    if (rot !== null) tfParts.push('rotate(' + Number(rot).toFixed(2) + 'deg)');
    if (tfParts.length > 0) el.style.transform = tfParts.join(' ');
  }

  function createTimeline(opts) {
    var tweens = [];
    var totalDur = Math.max(0.1, Number((opts && opts.duration) || defaultDuration));
    var tl = {
      paused: Boolean(!opts || opts.paused !== false),
      _time: 0,
      _rate: 1,
      fromTo: function (target, fromVars, toVars, pos) {
        var d = Math.max(0.05, Number((toVars && toVars.duration) || 0.6));
        var start = typeof pos === 'number' ? pos : 0;
        tweens.push({ target: target, fromVars: fromVars || {}, toVars: toVars || {}, start: start, dur: d });
        if (start + d > totalDur) totalDur = start + d;
        return tl;
      },
      to: function (target, toVars, pos) {
        return tl.fromTo(target, {}, toVars, pos);
      },
      duration: function () { return totalDur; },
      timeScale: function (nextRate) {
        if (nextRate === undefined) return tl._rate;
        tl._rate = Math.max(0.1, Math.min(4, Number(nextRate) || 1));
        rate = tl._rate;
        return tl;
      },
      seek: function (sec) {
        var t = Math.max(0, Math.min(totalDur, Number(sec) || 0));
        tl._time = t;
        currentTime = t;
        for (var i = 0; i < tweens.length; i++) {
          var tw = tweens[i];
          var p = Math.max(0, Math.min(1, (t - tw.start) / tw.dur));
          var eased = 1 - Math.pow(1 - p, 3);
          var els = resolveTargets(tw.target);
          for (var j = 0; j < els.length; j++) applyVars(els[j], tw.fromVars, tw.toVars, eased);
        }
        renderDeclarativeTracks(t);
        return tl;
      },
      play: function () { playing = true; tl.paused = false; startLoop(); emitState(); return tl; },
      pause: function () { playing = false; tl.paused = true; stopLoop(); emitState(); return tl; }
    };
    return tl;
  }

  function renderDeclarativeTracks(t) {
    var nodes = document.querySelectorAll('[data-start]');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var start = Number(el.getAttribute('data-start')) || 0;
      var dur = Number(el.getAttribute('data-duration')) || defaultDuration;
      var end = start + Math.max(0.05, dur);
      var active = t >= start && t <= end;
      var local = active ? (t - start) / Math.max(0.05, dur) : (t < start ? 0 : 1);
      el.setAttribute('data-hf-active', active ? '1' : '0');
      var enter = Math.min(1, local / 0.18);
      var exit = Math.min(1, (1 - local) / 0.12);
      var alpha = active ? Math.max(0.08, Math.min(1, Math.min(enter, exit))) : (t > end ? 0.15 : 0);
      var shiftY = active ? Math.round((1 - Math.min(1, enter)) * 18) : (t < start ? 18 : -10);
      if (el.getAttribute('data-hf-keep-visible') === '1') {
        el.style.opacity = String(Math.max(0.28, alpha).toFixed(3));
      } else {
        el.style.opacity = String(alpha.toFixed(3));
      }
      el.style.transform = 'translate3d(0,' + shiftY + 'px,0)';
    }
    var bar = document.getElementById('__zw_hf_progress');
    if (bar) {
      var pct = Math.max(0, Math.min(100, (t / Math.max(0.1, defaultDuration)) * 100));
      bar.style.width = pct.toFixed(2) + '%';
    }
  }

  function emitState() {
    var totalFrames = Math.max(1, Math.round(defaultDuration * fps));
    var frame = Math.max(0, Math.min(totalFrames, Math.round(currentTime * fps)));
    try {
      window.parent.postMessage({
        type: '${stateType}',
        currentTime: Number(currentTime.toFixed(3)),
        duration: defaultDuration,
        fps: fps,
        playing: playing,
        rate: rate,
        frame: frame,
        totalFrames: totalFrames
      }, '*');
    } catch (_err) {}
  }

  var mainTl = window.__timelines.main || createTimeline({ paused: true, duration: defaultDuration });
  window.__timelines.main = mainTl;
  window.gsap = window.gsap || { timeline: createTimeline };

  function tick(ts) {
    if (!playing) return;
    if (!lastTs) lastTs = ts;
    var dt = ((ts - lastTs) / 1000) * rate;
    lastTs = ts;
    var nextT = currentTime + dt;
    if (nextT >= defaultDuration) {
      nextT = 0;
    }
    mainTl.seek(nextT);
    emitState();
    rafId = window.requestAnimationFrame(tick);
  }

  function startLoop() {
    if (rafId) window.cancelAnimationFrame(rafId);
    lastTs = 0;
    rafId = window.requestAnimationFrame(tick);
  }

  function stopLoop() {
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    lastTs = 0;
  }

  window.addEventListener('message', function (event) {
    var data = event && event.data;
    if (!data || data.type !== '${ctrlType}') return;
    var action = String(data.action || '').toLowerCase();
    if (action === 'play') {
      mainTl.play();
    } else if (action === 'pause') {
      mainTl.pause();
    } else if (action === 'seek') {
      var targetSec = Number(data.timeSec !== undefined ? data.timeSec : (data.time !== undefined ? data.time : 0));
      mainTl.seek(targetSec);
      emitState();
    } else if (action === 'setrate' || action === 'set-rate' || action === 'rate') {
      mainTl.timeScale(Number(data.rate) || 1);
      emitState();
    } else if (action === 'state' || action === 'getstate') {
      emitState();
    }
  });

  var ctaBtn = document.querySelector('[data-zw-id="hero-cta"]');
  if (ctaBtn && !ctaBtn.getAttribute('data-hf-bound')) {
    ctaBtn.setAttribute('data-hf-bound', '1');
    ctaBtn.addEventListener('click', function () {
      if (playing) mainTl.pause();
      else mainTl.play();
    });
  }

  mainTl.seek(0);
  emitState();
})();
</script>`;
}

function renderHyperframesHtml({
  title = 'HyperFrames 动效短片',
  brief = '',
  designSystem = {},
  durationSec = 4,
  fps = 60,
  bridgeScript = '',
  sharedStyles = '',
} = {}) {
  const safeDur = Math.max(1, Math.min(120, Number(durationSec) || 4));
  const safeFps = Math.max(12, Math.min(60, Number(fps) || 60));
  const tokens = normalizeTokens(designSystem?.tokens || {});
  const cssVars = sharedStyles || `${tokensToCssVariables(tokens, ':root')}\n:root { --zw-ds-motion-scale: 1; }`;
  const safeTitle = escapeHtml(title);
  const safeBrief = escapeHtml(brief || '面向商业发布的 60fps 声明式时间轴动效合成稿。');
  const safeBrand = escapeHtml(designSystem?.name || 'ZaoWu Design');
  const runtime = buildHyperframesRuntimeScript({ durationSec: safeDur, fps: safeFps });
  const t1Dur = Number((safeDur * 0.65).toFixed(2));
  const t2Start = Number((safeDur * 0.2).toFixed(2));
  const t2Dur = Number((safeDur * 0.72).toFixed(2));
  const t3Start = Number((safeDur * 0.52).toFixed(2));
  const t3Dur = Number((safeDur - t3Start).toFixed(2));

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle} · HyperFrames</title>
  <style>
${cssVars}
:root { --zw-ds-motion-scale: 1; }
.hf-stage {
  position: relative;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  padding: calc(36px * var(--zw-ds-density, 1));
  background: var(--zw-ds-bg);
  color: var(--zw-ds-text);
  overflow: hidden;
}
.hf-frame {
  position: relative;
  width: min(1040px, 100%);
  aspect-ratio: 16 / 9;
  border-radius: var(--zw-ds-r-xl, 24px);
  background: var(--zw-ds-surface);
  border: 1px solid var(--zw-ds-border);
  box-shadow: var(--zw-ds-shadow-lg, 0 20px 48px rgba(16, 16, 20, 0.14));
  padding: calc(44px * var(--zw-ds-density, 1));
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  overflow: hidden;
}
.hf-track {
  transition: opacity calc(var(--zw-ds-dur-base, 280ms) * var(--zw-ds-motion-scale, 1)) var(--zw-ds-ease, ease),
              transform calc(var(--zw-ds-dur-base, 280ms) * var(--zw-ds-motion-scale, 1)) var(--zw-ds-ease, ease);
}
.hf-bar-wrap {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 4px;
  background: var(--zw-ds-surface-muted);
}
.hf-bar {
  height: 100%;
  width: 0%;
  background: var(--zw-ds-accent);
}
/* __ZW_SURGICAL_PATCHES__ */
  </style>
</head>
<body data-zw-composition="hyperframes" data-fps="${safeFps}" data-duration="${safeDur}">
  <main class="hf-stage">
    <section class="hf-frame" data-zw-id="hf-stage" aria-label="HyperFrames 合成舞台">
      <header class="hf-track" data-zw-id="hf-kicker-track" data-start="0" data-duration="${safeDur}" data-track-index="0" data-hf-keep-visible="1" style="display:flex;justify-content:space-between;align-items:center;">
        <span class="zw-pill" data-zw-id="hf-brand">${safeBrand} · ${safeFps}fps</span>
        <span class="zw-num" style="font-size:12px;color:var(--zw-ds-text-muted);">${safeDur}s · HyperFrames</span>
      </header>
      <div class="hf-track" data-zw-id="hero-title-wrap" data-start="0" data-duration="${t1Dur}" data-track-index="1" data-hf-keep-visible="1" style="max-width:740px;">
        <h1 data-zw-id="hero-title" style="font-size:calc(var(--zw-ds-fs-base, 14px) * 3.1);line-height:1.1;letter-spacing:-0.03em;margin:0 0 14px;">${safeTitle}</h1>
        <p data-zw-id="hero-sub" style="margin:0;font-size:calc(var(--zw-ds-fs-base, 14px) * 1.18);color:var(--zw-ds-text-muted);line-height:var(--zw-ds-lh-body, 1.6);">${safeBrief}</p>
      </div>
      <div class="hf-track" data-zw-id="hf-metrics-track" data-start="${t2Start}" data-duration="${t2Dur}" data-track-index="2" style="display:grid;grid-template-columns:repeat(3,1fr);gap:14px;">
        <div class="zw-card" data-zw-id="hf-metric-1" style="padding:16px;background:var(--zw-ds-surface-muted);"><div style="font-size:12px;color:var(--zw-ds-text-muted);">帧率目标</div><div class="zw-num" style="font-size:26px;font-weight:700;color:var(--zw-ds-primary);">${safeFps} FPS</div></div>
        <div class="zw-card" data-zw-id="hf-metric-2" style="padding:16px;background:var(--zw-ds-surface-muted);"><div style="font-size:12px;color:var(--zw-ds-text-muted);">合成时长</div><div class="zw-num" style="font-size:26px;font-weight:700;color:var(--zw-ds-accent);">${safeDur}s</div></div>
        <div class="zw-card" data-zw-id="hf-metric-3" style="padding:16px;background:var(--zw-ds-surface-muted);"><div style="font-size:12px;color:var(--zw-ds-text-muted);">确定性时钟</div><div class="zw-num" style="font-size:26px;font-weight:700;color:var(--zw-ds-primary);">READY</div></div>
      </div>
      <footer class="hf-track" data-zw-id="hf-cta-track" data-start="${t3Start}" data-duration="${t3Dur}" data-track-index="3" style="display:flex;justify-content:space-between;align-items:center;">
        <span style="font-size:13px;color:var(--zw-ds-text-muted);">支持声明式时间轴预览、无损 SVG/PNG 快照与 FFmpeg MP4 编码</span>
        <button type="button" class="zw-btn zw-btn-accent" data-zw-id="hero-cta" aria-label="播放动效预览">立即播放</button>
      </footer>
      <div class="hf-bar-wrap" aria-hidden="true"><div class="hf-bar" id="__zw_hf_progress"></div></div>
    </section>
  </main>
${runtime}
${bridgeScript}
</body>
</html>
`;
}

function parseHyperframesComposition(html, { fps = 60, durationSec } = {}) {
  const src = String(html || '');
  const safeFps = Math.max(1, Math.min(60, Number(fps) || 60));
  const tagRe = /<([a-zA-Z0-9-]+)([^>]*\bdata-start=["'][^"']+["'][^>]*)>/gi;
  const tracks = [];
  let maxEndSec = 0;
  let match;

  while ((match = tagRe.exec(src)) !== null) {
    const tagName = match[1].toLowerCase();
    const attrs = match[2];
    const startMatch = attrs.match(/\bdata-start=["']([^"']+)["']/i);
    const durMatch = attrs.match(/\bdata-duration=["']([^"']+)["']/i);
    const trackMatch = attrs.match(/\bdata-track-index=["']([^"']+)["']/i);
    const zwIdMatch = attrs.match(/\bdata-zw-id=["']([^"']+)["']/i);

    const startSec = Number(startMatch ? startMatch[1] : 0) || 0;
    const itemDur = Math.max(0.1, Number(durMatch ? durMatch[1] : (durationSec || 2)) || 2);
    const trackIndex = trackMatch ? (Number(trackMatch[1]) || 0) : tracks.length;
    const endSec = Number((startSec + itemDur).toFixed(3));
    if (endSec > maxEndSec) maxEndSec = endSec;

    tracks.push({
      tagName,
      dataZwId: zwIdMatch ? zwIdMatch[1] : '',
      trackIndex,
      startSec,
      durationSec: itemDur,
      endSec,
    });
  }

  tracks.sort((a, b) => a.trackIndex - b.trackIndex || a.startSec - b.startSec);
  const bodyDurMatch = src.match(/\bdata-duration=["']([^"']+)["']/i);
  const effectiveDuration = Number(durationSec) > 0
    ? Number(durationSec)
    : (maxEndSec > 0 ? maxEndSec : (Number(bodyDurMatch?.[1]) || 4));
  const totalFrames = Math.max(1, Math.round(effectiveDuration * safeFps));
  const hasTimelineRegistry = /window\.__timelines/.test(src);

  return {
    ok: tracks.length > 0 || hasTimelineRegistry,
    fps: safeFps,
    durationSec: effectiveDuration,
    totalFrames,
    tracks,
    hasTimelineRegistry,
  };
}

function sanitizeHtmlForForeignObject(rawHtml) {
  let clean = String(rawHtml || '')
    .replace(/<!doctype[^>]*>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const styles = [];
  clean.replace(/<style[^>]*>([\s\S]*?)<\/style>/gi, (_m, css) => {
    if (css && css.trim()) styles.push(css.trim());
    return '';
  });
  const bodyMatch = clean.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  const bodyHtml = (bodyMatch ? bodyMatch[1] : clean.replace(/<head[\s\S]*?<\/head>/gi, '').replace(/<\/?(?:html|body)[^>]*>/gi, '')).trim();
  // 规范 XHTML 自闭合空标签，确保 foreignObject XML 解析合法
  const xhtmlBody = bodyHtml.replace(/<(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)([^>]*?)(?<!\/)>/gi, '<$1$2 />');
  return {
    cssText: styles.join('\n'),
    xhtmlBody,
  };
}

function buildArtifactSvgSnapshot({ title = 'ZaoWu Artifact', brief = '', tokens = {}, html = '', kind = 'prototype', width, height } = {}) {
  const t = normalizeTokens(tokens);
  const c = t.colors;
  const src = String(html || '').trim();
  const isPoster = kind === 'poster';
  const w = Math.max(320, Math.min(3840, Number(width) || (isPoster ? 900 : 1280)));
  const h = Math.max(240, Math.min(3840, Number(height) || (isPoster ? 1200 : 720)));
  const safeTitle = escapeXml(String(title || 'ZaoWu Artifact').slice(0, 64));

  // 1. 若产物本身就是一个独立主 SVG 文档或内含大画幅 SVG 图形，直接提取真实矢量 SVG
  const svgMatches = src.match(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi) || [];
  const primarySvg = svgMatches.find((s) => s.length >= 400 && /viewBox=/i.test(s) && !/width=["']?(?:1[2-9]|2[0-4])["']?/i.test(s));
  if (primarySvg && src.replace(/<[^>]+>/g, '').trim().length < 80) {
    return primarySvg.startsWith('<?xml') ? primarySvg : `<?xml version="1.0" encoding="UTF-8"?>\n${primarySvg}\n`;
  }

  // 2. 将真实页面 HTML + CSS 封装进标准 SVG <foreignObject> 矢量快照容器（保留真实结构、文字与令牌样式）
  if (src) {
    const { cssText, xhtmlBody } = sanitizeHtmlForForeignObject(src);
    const safeCss = cssText.replace(/\]\]>/g, ']]&gt;');
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${safeTitle}">
  <rect width="${w}" height="${h}" fill="${escapeXml(c.bg)}"/>
  <foreignObject x="0" y="0" width="${w}" height="${h}">
    <div xmlns="http://www.w3.org/1999/xhtml" style="width:${w}px;height:${h}px;overflow:hidden;box-sizing:border-box;background:${escapeXml(c.bg)};color:${escapeXml(c.text)};">
      <style><![CDATA[
${safeCss}
      ]]></style>
      ${xhtmlBody}
    </div>
  </foreignObject>
</svg>
`;
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${safeTitle}">
  <rect width="${w}" height="${h}" fill="${escapeXml(c.bg)}"/>
  <text x="48" y="96" font-family="Microsoft YaHei, sans-serif" font-size="32" font-weight="700" fill="${escapeXml(c.text)}">${safeTitle}</text>
  <text x="48" y="140" font-family="Microsoft YaHei, sans-serif" font-size="16" fill="${escapeXml(c.textMuted)}">${escapeXml(String(brief || '').slice(0, 96))}</text>
</svg>
`;
}

// CRC32 表用于纯 Node PNG 编码
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function hexToRgbTuple(hex, fallback = [246, 246, 244]) {
  const m = String(hex || '').trim().match(/^#?([0-9a-fA-F]{6})/);
  if (!m) return fallback;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

async function buildDeterministicPngBuffer({ width = 1280, height = 720, tokens = {}, title = '', html = '', offscreenCapture = null, allowPlaceholder = false } = {}) {
  if (typeof offscreenCapture === 'function') {
    const captured = await offscreenCapture({ width, height, tokens, title, html });
    if (Buffer.isBuffer(captured) && captured.length > 8 && captured[0] === 0x89 && captured[1] === 0x50) {
      return captured;
    }
  }
  if (!allowPlaceholder) {
    return null;
  }
  const w = Math.max(16, Math.min(1920, Math.round(Number(width) || 640)));
  const h = Math.max(16, Math.min(1080, Math.round(Number(height) || 360)));
  const t = normalizeTokens(tokens);
  const bg = hexToRgbTuple(t.colors.bg, [246, 246, 244]);
  const surface = hexToRgbTuple(t.colors.surface, [255, 255, 255]);
  const primary = hexToRgbTuple(t.colors.primary, [44, 110, 105]);
  const accent = hexToRgbTuple(t.colors.accent, [217, 119, 79]);
  const border = hexToRgbTuple(t.colors.border, [226, 226, 222]);

  const rowStride = 1 + w * 4;
  const raw = Buffer.alloc(rowStride * h);
  const padX = Math.round(w * 0.08);
  const padY = Math.round(h * 0.12);
  const barH = Math.max(6, Math.round(h * 0.028));

  for (let y = 0; y < h; y++) {
    const rowOff = y * rowStride;
    raw[rowOff] = 0; // filter: None
    for (let x = 0; x < w; x++) {
      let rgb = bg;
      if (y < barH) {
        rgb = x < w * 0.28 ? accent : primary;
      } else if (x >= padX && x < w - padX && y >= padY && y < h - padY) {
        const isEdge = x === padX || x === w - padX - 1 || y === padY || y === h - padY - 1;
        if (isEdge) rgb = border;
        else if (x >= padX + 24 && x < padX + Math.round(w * 0.24) && y >= h - padY - Math.round(h * 0.22) && y < h - padY - 24) rgb = primary;
        else if (x >= padX + Math.round(w * 0.26) && x < padX + Math.round(w * 0.44) && y >= h - padY - Math.round(h * 0.22) && y < h - padY - 24) rgb = accent;
        else rgb = surface;
      }
      const p = rowOff + 1 + x * 4;
      raw[p] = rgb[0];
      raw[p + 1] = rgb[1];
      raw[p + 2] = rgb[2];
      raw[p + 3] = 255;
    }
  }

  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level: 6 });

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

module.exports = {
  buildHyperframesRuntimeScript,
  renderHyperframesHtml,
  parseHyperframesComposition,
  buildArtifactSvgSnapshot,
  buildDeterministicPngBuffer,
};
