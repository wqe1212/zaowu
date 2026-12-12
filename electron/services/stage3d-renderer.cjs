'use strict';
/**
 * 通用 3D 白模舞台离屏渲染器（v0.0.8）。
 *
 * 设计原则：
 * - 零行业特供：舞台完全由 stageSpec 数据驱动（任意产品/人物/几何体），不写死任何案例；
 * - 零外部依赖：用 Canvas 2D 做透视投影与白模打光，不联网、不加载模型文件；
 * - 确定性：window.__zaowuSeek(sec) 每次重绘同一帧，供 24fps 逐帧抓取。
 */

const DEFAULT_BG = '#0B0F17';
const MAX_PRIMITIVES = 40;

function toNum(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clampNum(value, min, max, fallback) {
  const n = toNum(value, fallback);
  return Math.max(min, Math.min(max, n));
}

function normalizeVec3(raw, fallback = [0, 0, 0]) {
  if (Array.isArray(raw) && raw.length >= 3) {
    return [toNum(raw[0]), toNum(raw[1]), toNum(raw[2])];
  }
  if (raw && typeof raw === 'object') {
    return [toNum(raw.x), toNum(raw.y), toNum(raw.z)];
  }
  return fallback.slice();
}

function normalizePrimitive(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const shape = String(raw.shape || raw.type || 'box').toLowerCase();
  const allowed = ['box', 'sphere', 'cylinder', 'capsule', 'torus', 'ring', 'disc', 'cone'];
  const safeShape = allowed.includes(shape) ? shape : 'box';
  return {
    id: String(raw.id || `p${index + 1}`),
    shape: safeShape,
    position: normalizeVec3(raw.position, [0, 1, 0]),
    scale: (() => {
      const s = raw.scale;
      if (Array.isArray(s)) return [clampNum(s[0], 0.02, 12, 1), clampNum(s[1], 0.02, 12, 1), clampNum(s[2], 0.02, 12, 1)];
      const v = clampNum(s, 0.02, 12, 1);
      return [v, v, v];
    })(),
    rotation: normalizeVec3(raw.rotation, [0, 0, 0]),
    material: ['white', 'clay', 'accent', 'glass'].includes(String(raw.material || '')) ? String(raw.material) : 'white',
    opacity: clampNum(raw.opacity, 0.05, 1, 1),
    spin: clampNum(raw.spin, -6, 6, 0),
    label: String(raw.label || '').slice(0, 48),
  };
}

function normalizeStageSpec(raw) {
  const spec = raw && typeof raw === 'object' ? raw : {};
  const camera = spec.camera && typeof spec.camera === 'object' ? spec.camera : {};
  const keyframes = (Array.isArray(camera.keyframes) ? camera.keyframes : [])
    .filter((k) => k && typeof k === 'object')
    .slice(0, 12)
    .map((k, idx) => ({
      t: clampNum(k.t !== undefined ? k.t : idx, 0, 100000, idx),
      distance: clampNum(k.distance, 1.2, 24, 6),
      height: clampNum(k.height, -2, 12, 2.4),
      orbitDeg: clampNum(k.orbitDeg !== undefined ? k.orbitDeg : k.orbit, -720, 720, 24),
      target: normalizeVec3(k.target, [0, 1, 0]),
    }))
    .sort((a, b) => a.t - b.t);
  const primitives = (Array.isArray(spec.primitives) ? spec.primitives : Array.isArray(spec.props) ? spec.props : [])
    .slice(0, MAX_PRIMITIVES)
    .map(normalizePrimitive)
    .filter(Boolean);
  const waves = (Array.isArray(spec.waves) ? spec.waves : [])
    .slice(0, 8)
    .map((w, idx) => ({
      origin: normalizeVec3(w?.origin, [0, 0.12, 0]),
      count: Math.round(clampNum(w?.count, 1, 8, 3)),
      maxRadius: clampNum(w?.maxRadius, 0.2, 12, 2.4),
      periodSec: clampNum(w?.periodSec, 0.4, 8, 2.2),
      color: String(w?.color || 'rgba(122, 219, 255, 0.55)'),
      delay: clampNum(w?.delay, 0, 4, idx * 0.25),
    }));
  return {
    background: String(spec.background || DEFAULT_BG),
    floor: spec.floor && typeof spec.floor === 'object' ? spec.floor : { enabled: true, color: 'rgba(255,255,255,0.10)' },
    camera: {
      distance: clampNum(camera.distance, 1.2, 24, 6),
      height: clampNum(camera.height, -2, 12, 2.4),
      orbitDeg: clampNum(camera.orbitDeg !== undefined ? camera.orbitDeg : camera.orbit, -720, 720, 24),
      fov: clampNum(camera.fov, 12, 100, 38),
      target: normalizeVec3(camera.target, [0, 1, 0]),
      autoOrbitDeg: clampNum(camera.autoOrbitDeg, -720, 720, 28),
      keyframes,
    },
    primitives,
    waves,
    caption: String(spec.caption || '').slice(0, 120),
    subtitle: String(spec.subtitle || '').slice(0, 200),
  };
}

function buildStageSceneHtml(rawSpec, options = {}) {
  const spec = normalizeStageSpec(rawSpec);
  const durationSec = clampNum(options.durationSec, 0.5, 120, 4);
  const width = Math.round(clampNum(options.width, 320, 3840, 1920));
  const height = Math.round(clampNum(options.height, 240, 2160, 1080));
  const payload = JSON.stringify({ spec, durationSec, width, height });
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; width: ${width}px; height: ${height}px; overflow: hidden; background: ${spec.background}; }
  canvas { display: block; width: ${width}px; height: ${height}px; }
</style>
</head>
<body>
<canvas id="stage" width="${width}" height="${height}"></canvas>
<script>
(function () {
  var DATA = ${payload};
  var SPEC = DATA.spec;
  var DURATION = DATA.durationSec;
  var W = DATA.width;
  var H = DATA.height;
  var cv = document.getElementById('stage');
  var ctx = cv.getContext('2d');

  function lerp(a, b, t) { return a + (b - a) * t; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function rad(deg) { return deg * Math.PI / 180; }

  function cameraAt(sec) {
    var p = DURATION > 0 ? clamp(sec / DURATION, 0, 1) : 0;
    var cam = { distance: SPEC.camera.distance, height: SPEC.camera.height, orbitDeg: SPEC.camera.orbitDeg + SPEC.camera.autoOrbitDeg * p, fov: SPEC.camera.fov, target: SPEC.camera.target.slice() };
    var kfs = SPEC.camera.keyframes;
    if (kfs.length > 0) {
      var prev = kfs[0];
      var next = kfs[kfs.length - 1];
      for (var i = 0; i < kfs.length - 1; i++) {
        if (sec >= kfs[i].t && sec <= kfs[i + 1].t) { prev = kfs[i]; next = kfs[i + 1]; break; }
      }
      var span = Math.max(0.0001, next.t - prev.t);
      var k = clamp((sec - prev.t) / span, 0, 1);
      cam.distance = lerp(prev.distance, next.distance, k);
      cam.height = lerp(prev.height, next.height, k);
      cam.orbitDeg = lerp(prev.orbitDeg, next.orbitDeg, k);
      cam.target = [lerp(prev.target[0], next.target[0], k), lerp(prev.target[1], next.target[1], k), lerp(prev.target[2], next.target[2], k)];
    }
    return cam;
  }

  function makeProjector(cam) {
    var yaw = rad(cam.orbitDeg);
    var eye = [cam.target[0] + Math.sin(yaw) * cam.distance, cam.target[1] + cam.height, cam.target[2] + Math.cos(yaw) * cam.distance];
    var f = [cam.target[0] - eye[0], cam.target[1] - eye[1], cam.target[2] - eye[2]];
    var flen = Math.sqrt(f[0] * f[0] + f[1] * f[1] + f[2] * f[2]) || 1;
    f = [f[0] / flen, f[1] / flen, f[2] / flen];
    var r = [f[2], 0, -f[0]];
    var rlen = Math.sqrt(r[0] * r[0] + r[1] * r[1] + r[2] * r[2]) || 1;
    r = [r[0] / rlen, r[1] / rlen, r[2] / rlen];
    var u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
    var focal = (H * 0.5) / Math.tan(rad(cam.fov) * 0.5);
    function project(p) {
      var d = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]];
      var z = d[0] * f[0] + d[1] * f[1] + d[2] * f[2];
      if (z <= 0.05) return null;
      var x = d[0] * r[0] + d[1] * r[1] + d[2] * r[2];
      var y = d[0] * u[0] + d[1] * u[1] + d[2] * u[2];
      var px = W * 0.5 + (x / z) * focal;
      var py = H * 0.5 - (y / z) * focal;
      if (!isFinite(px) || !isFinite(py) || !isFinite(focal / z)) return null;
      return { x: px, y: py, z: z, scale: focal / z };
    }
    return { project: project, eye: eye };
  }

  function rotatePoint(p, rot) {
    var x = p[0], y = p[1], z = p[2];
    var cx = Math.cos(rad(rot[0])), sx = Math.sin(rad(rot[0]));
    var cy = Math.cos(rad(rot[1])), sy = Math.sin(rad(rot[1]));
    var cz = Math.cos(rad(rot[2])), sz = Math.sin(rad(rot[2]));
    var y1 = y * cx - z * sx; var z1 = y * sx + z * cx;
    var x1 = x * cy + z1 * sy; var z2 = -x * sy + z1 * cy;
    var x2 = x1 * cz - y1 * sz; var y2 = x1 * sz + y1 * cz;
    return [x2, y2, z2];
  }

  function boxFaces(prim, project, sec) {
    var sx = prim.scale[0], sy = prim.scale[1], sz = prim.scale[2];
    var rot = prim.rotation.slice();
    rot[1] += prim.spin * sec;
    var corners = [];
    for (var i = 0; i < 8; i++) {
      var p = [((i & 1) ? 0.5 : -0.5) * sx, ((i & 2) ? 0.5 : -0.5) * sy, ((i & 4) ? 0.5 : -0.5) * sz];
      var rr = rotatePoint(p, rot);
      corners.push(project([prim.position[0] + rr[0], prim.position[1] + rr[1], prim.position[2] + rr[2]]));
    }
    var faces = [[0,1,3,2],[4,6,7,5],[0,4,5,1],[2,3,7,6],[0,2,6,4],[1,5,7,3]];
    var out = [];
    for (var fi = 0; fi < faces.length; fi++) {
      var quad = faces[fi].map(function (idx) { return corners[idx]; });
      if (quad.some(function (q) { return !q; })) continue;
      var depth = quad.reduce(function (s, q) { return s + q.z; }, 0) / quad.length;
      out.push({ quad: quad, depth: depth, shade: 0.55 + 0.12 * fi });
    }
    return out.sort(function (a, b) { return b.depth - a.depth; });
  }

  function drawFloor(project) {
    if (!SPEC.floor || SPEC.floor.enabled === false) return;
    ctx.save();
    ctx.strokeStyle = SPEC.floor.color || 'rgba(255,255,255,0.10)';
    ctx.lineWidth = 1;
    for (var i = -6; i <= 6; i++) {
      var a = project([i * 1.2, 0, -8]);
      var b = project([i * 1.2, 0, 8]);
      if (a && b) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
      var c = project([-8, 0, i * 1.2]);
      var d = project([8, 0, i * 1.2]);
      if (c && d) { ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.stroke(); }
    }
    ctx.restore();
  }

  function materialStops(material) {
    if (material === 'clay') return ['#F2EDE4', '#CDBFB0', 'rgba(80,60,40,0.45)'];
    if (material === 'accent') return ['#D9F3FF', '#7AC7E8', 'rgba(30,90,120,0.55)'];
    if (material === 'glass') return ['rgba(255,255,255,0.85)', 'rgba(160,210,235,0.35)', 'rgba(20,80,110,0.25)'];
    return ['#FFFFFF', '#E7ECF2', 'rgba(45,60,80,0.42)'];
  }

  function drawPrimitive(prim, project, sec) {
    var center = project(prim.position);
    if (!center) return;
    var size = Math.max(6, (prim.scale[0] + prim.scale[1] + prim.scale[2]) / 3 * center.scale);
    var stops = materialStops(prim.material);
    ctx.save();
    ctx.globalAlpha = prim.opacity;

    if (SPEC.floor && SPEC.floor.enabled !== false) {
      var shadow = project([prim.position[0], 0.01, prim.position[2]]);
      if (shadow) {
        ctx.save();
        ctx.globalAlpha = 0.22 * prim.opacity;
        ctx.fillStyle = '#000000';
        ctx.beginPath();
        ctx.ellipse(shadow.x, shadow.y, size * 0.85, size * 0.24, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    if (prim.shape === 'box') {
      var faces = boxFaces(prim, project, sec);
      for (var i = 0; i < faces.length; i++) {
        var f = faces[i];
        var g = ctx.createLinearGradient(f.quad[0].x, f.quad[0].y, f.quad[2].x, f.quad[2].y);
        g.addColorStop(0, stops[0]);
        g.addColorStop(0.6, stops[1]);
        g.addColorStop(1, stops[2]);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(f.quad[0].x, f.quad[0].y);
        for (var q = 1; q < f.quad.length; q++) ctx.lineTo(f.quad[q].x, f.quad[q].y);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.18)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    } else if (prim.shape === 'sphere') {
      var rg = ctx.createRadialGradient(center.x - size * 0.35, center.y - size * 0.4, size * 0.1, center.x, center.y, size);
      rg.addColorStop(0, stops[0]);
      rg.addColorStop(0.55, stops[1]);
      rg.addColorStop(1, stops[2]);
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(center.x, center.y, size, 0, Math.PI * 2);
      ctx.fill();
    } else if (prim.shape === 'ring' || prim.shape === 'torus') {
      var rx = size * 1.05;
      var ry = Math.max(3, size * 0.34);
      ctx.strokeStyle = prim.shape === 'ring' ? 'rgba(150, 225, 255, 0.85)' : stops[1];
      ctx.lineWidth = prim.shape === 'ring' ? Math.max(1.2, size * 0.05) : Math.max(3, size * 0.22);
      ctx.beginPath();
      ctx.ellipse(center.x, center.y, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      if (prim.shape === 'torus') {
        ctx.strokeStyle = 'rgba(255,255,255,0.45)';
        ctx.lineWidth = Math.max(1, size * 0.04);
        ctx.beginPath();
        ctx.ellipse(center.x, center.y - ry * 0.15, rx * 0.86, ry * 0.72, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else if (prim.shape === 'disc') {
      ctx.fillStyle = stops[1];
      ctx.beginPath();
      ctx.ellipse(center.x, center.y, size, size * 0.32, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (prim.shape === 'cone') {
      ctx.fillStyle = stops[1];
      ctx.beginPath();
      ctx.moveTo(center.x, center.y - size);
      ctx.lineTo(center.x - size * 0.7, center.y + size * 0.45);
      ctx.lineTo(center.x + size * 0.7, center.y + size * 0.45);
      ctx.closePath();
      ctx.fill();
    } else {
      var w = size * (prim.shape === 'capsule' ? 0.62 : 0.72);
      var h = size * (prim.shape === 'capsule' ? 2.1 : 1.6);
      var lg = ctx.createLinearGradient(center.x - w, 0, center.x + w, 0);
      lg.addColorStop(0, stops[2]);
      lg.addColorStop(0.28, stops[0]);
      lg.addColorStop(0.62, stops[1]);
      lg.addColorStop(1, stops[2]);
      ctx.fillStyle = lg;
      var radius = prim.shape === 'capsule' ? w : Math.max(3, w * 0.18);
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(center.x - w, center.y - h * 0.5, w * 2, h, radius);
      else ctx.rect(center.x - w, center.y - h * 0.5, w * 2, h);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawWaves(project, sec) {
    for (var i = 0; i < SPEC.waves.length; i++) {
      var w = SPEC.waves[i];
      var origin = project(w.origin);
      if (!origin) continue;
      for (var k = 0; k < w.count; k++) {
        var phase = ((sec + w.delay + k * (w.periodSec / w.count)) % w.periodSec) / w.periodSec;
        var r = phase * w.maxRadius;
        var a = (1 - phase) * 0.55;
        ctx.save();
        ctx.globalAlpha = Math.max(0, a);
        ctx.strokeStyle = w.color;
        ctx.lineWidth = Math.max(1, origin.scale * 0.012);
        ctx.beginPath();
        ctx.ellipse(origin.x, origin.y, r * origin.scale * 0.34, r * origin.scale * 0.12, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  function drawCaption(sec) {
    if (!SPEC.caption && !SPEC.subtitle) return;
    var p = DURATION > 0 ? clamp(sec / DURATION, 0, 1) : 0;
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = '600 ' + Math.round(H * 0.032) + 'px "Segoe UI", "Inter", sans-serif';
    if (SPEC.caption) ctx.fillText(SPEC.caption, W * 0.055, H * 0.86);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.font = '400 ' + Math.round(H * 0.02) + 'px "Segoe UI", "Inter", sans-serif';
    if (SPEC.subtitle) ctx.fillText(SPEC.subtitle, W * 0.055, H * 0.90);
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.fillRect(W * 0.055, H * 0.93, W * 0.32, Math.max(2, H * 0.003));
    ctx.fillStyle = 'rgba(150, 225, 255, 0.85)';
    ctx.fillRect(W * 0.055, H * 0.93, W * 0.32 * p, Math.max(2, H * 0.003));
    ctx.restore();
  }

  function draw(sec) {
    var cam = cameraAt(sec);
    var projector = makeProjector(cam);
    ctx.clearRect(0, 0, W, H);
    var bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, SPEC.background);
    bg.addColorStop(1, '#05070B');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    var glow = ctx.createRadialGradient(W * 0.5, H * 0.38, 10, W * 0.5, H * 0.38, W * 0.55);
    glow.addColorStop(0, 'rgba(120, 190, 255, 0.10)');
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);
    drawFloor(projector.project);
    var items = SPEC.primitives.map(function (p) {
      var c = projector.project(p.position);
      return { prim: p, depth: c ? c.z : 0 };
    }).sort(function (a, b) { return b.depth - a.depth; });
    for (var i = 0; i < items.length; i++) drawPrimitive(items[i].prim, projector.project, sec);
    drawWaves(projector.project, sec);
    drawCaption(sec);
  }

  window.__zaowuSeek = function (sec) {
    try { draw(Math.max(0, Number(sec) || 0)); }
    catch (err) {
      window.__zaowuError = String(err && err.stack || err);
      try {
        ctx.fillStyle = 'rgba(255, 90, 90, 0.95)';
        ctx.font = '16px monospace';
        ctx.fillText(String(err && err.message || err), 24, 40);
      } catch (e2) {}
    }
  };
  window.__zaowuSetProgress = function (p) { window.__zaowuSeek(clamp(Number(p) || 0, 0, 1) * DURATION); };
  window.__setFrameTime = window.__zaowuSeek;
  window.__zaowuSeek(0);
})();
</script>
</body>
</html>`;
}

module.exports = {
  normalizeStageSpec,
  normalizePrimitive,
  buildStageSceneHtml,
};
