'use strict';
/**
 * 通用 3D PBR 电影级离屏渲染引擎（v0.0.8 Three.js WebGL2）。
 *
 * 设计原则：
 * - 纯代码高逼真 PBR 物理渲染（零视频生成模型、零外网下载、100% 离线确定性）；
 * - 使用 Three.js WebGL2 + ACES 电影色调映射 + 程序化摄影棚 HDR 环境贴图（PMREM）+ 程序化微纹理（拉丝金属/蛋白皮/声学微孔网）+ 软阴影；
 * - 数据驱动：支持自由 primitives、通用工业产品高精度程序化装配体（assembly）、爆炸拆解（explode）、3D 物理特效（anc_field/mic_beam/ergo_stress/fast_charge）、多氛围布光（studio_dark/commute_night/tech_xray/warm_lifestyle）与电影级极简空间标注（callout）；
 * - 确定性：window.__zaowuSeek(sec) 每次渲染完全一致的帧，供 24fps 逐帧抓取。
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const DEFAULT_BG = '#06080E';
const MAX_PRIMITIVES = 40;

function resolveLocalThreeUrl() {
  const candidates = [
    path.resolve(__dirname, '../../node_modules/three/build/three.module.js'),
    path.resolve(process.cwd(), 'node_modules/three/build/three.module.js'),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return `zaowu-asset://local/${p.replace(/\\/g, '/')}`;
    } catch {}
  }
  return '';
}

function resolveLocalGltfLoaderUrl() {
  const candidates = [
    path.resolve(__dirname, '../../node_modules/three/examples/jsm/loaders/GLTFLoader.js'),
    path.resolve(process.cwd(), 'node_modules/three/examples/jsm/loaders/GLTFLoader.js'),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return `zaowu-asset://local/${p.replace(/\\/g, '/')}`;
    } catch {}
  }
  return '';
}

const LIGHTING_PRESETS = Object.freeze({
  studio_three_point: {
    id: 'studio_three_point',
    label: '影棚标准三点光',
    keyColor: 0xF5F8FF, keyIntensity: 2.2, keyPos: [4.2, 6.5, 4.6],
    fillColor: 0x8DB8E8, fillIntensity: 4.8, fillPos: [3.8, 1.4, -2.6],
    rimColor: 0x5CC8FF, rimIntensity: 18, rimPos: [-4.6, 3.8, -3.6],
    exposure: 1.20,
  },
  dramatic_rim: {
    id: 'dramatic_rim',
    label: '戏剧轮廓高反差光',
    keyColor: 0xE6F0FF, keyIntensity: 1.7, keyPos: [3.5, 5.2, 3.0],
    fillColor: 0x3A5B88, fillIntensity: 2.4, fillPos: [4.2, 1.0, -3.5],
    rimColor: 0x4FE2FF, rimIntensity: 26, rimPos: [-4.8, 4.4, -3.2],
    exposure: 1.15,
  },
  soft_commercial: {
    id: 'soft_commercial',
    label: '柔和商业主视觉光',
    keyColor: 0xFFFFFF, keyIntensity: 2.6, keyPos: [3.8, 6.8, 5.4],
    fillColor: 0xDCEAFF, fillIntensity: 7.5, fillPos: [-4.2, 2.8, 3.6],
    rimColor: 0xFFE8CC, rimIntensity: 14, rimPos: [-3.8, 4.0, -4.0],
    exposure: 1.26,
  },
  warm_editorial: {
    id: 'warm_editorial',
    label: '暖调杂志生活光',
    keyColor: 0xFFF0DC, keyIntensity: 2.4, keyPos: [4.5, 6.0, 4.8],
    fillColor: 0xFFD2A6, fillIntensity: 5.5, fillPos: [3.6, 1.6, 2.8],
    rimColor: 0xFFB870, rimIntensity: 20, rimPos: [-4.4, 3.6, -3.4],
    exposure: 1.28,
  },
});

const CAMERA_PRESETS = Object.freeze({
  hero_orbit: { label: '旗舰环绕推近', start: { distance: 5.2, height: 1.85, orbitDeg: -36, fov: 36 }, end: { distance: 3.6, height: 1.5, orbitDeg: 18, fov: 32 } },
  macro_sweep: { label: '微距横移特写', start: { distance: 2.9, height: 1.15, orbitDeg: 24, fov: 28 }, end: { distance: 2.6, height: 1.42, orbitDeg: 58, fov: 27 } },
  top_showcase: { label: '俯拍陈列展示', start: { distance: 3.8, height: 3.2, orbitDeg: -20, fov: 32 }, end: { distance: 3.3, height: 2.4, orbitDeg: 22, fov: 30 } },
  low_hero: { label: '低机位仰拍英雄镜', start: { distance: 3.5, height: 0.72, orbitDeg: -42, fov: 30 }, end: { distance: 4.1, height: 1.22, orbitDeg: 14, fov: 32 } },
  pull_back_reveal: { label: '拉远全景收尾', start: { distance: 3.2, height: 1.38, orbitDeg: -16, fov: 30 }, end: { distance: 5.0, height: 1.75, orbitDeg: 26, fov: 35 } },
});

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
  const matRaw = typeof raw.material === 'object' && raw.material !== null
    ? String(raw.material.preset || raw.material.type || raw.material.color || 'white')
    : String(raw.material || 'white');
  const matColor = typeof raw.material === 'object' && raw.material?.color ? String(raw.material.color) : '';
  const matOpacity = typeof raw.material === 'object' && raw.material?.opacity !== undefined ? raw.material.opacity : raw.opacity;
  const wireframe = Boolean(typeof raw.material === 'object' && raw.material?.wireframe);
  return {
    id: String(raw.id || `p${index + 1}`),
    shape: safeShape,
    position: normalizeVec3(raw.position, [0, 1, 0]),
    scale: (() => {
      const s = raw.scale;
      if (Array.isArray(s)) return [clampNum(s[0], 0.02, 16, 1), clampNum(s[1], 0.02, 16, 1), clampNum(s[2], 0.02, 16, 1)];
      const v = clampNum(s, 0.02, 16, 1);
      return [v, v, v];
    })(),
    rotation: normalizeVec3(raw.rotation, [0, 0, 0]),
    material: ['white', 'clay', 'accent', 'glass', 'brushed_metal', 'anodized_dark', 'matte_polymer', 'leather_cushion', 'acoustic_mesh', 'copper', 'emissive_accent'].includes(matRaw)
      ? matRaw
      : 'white',
    color: matColor,
    wireframe,
    opacity: clampNum(matOpacity, 0.05, 1, 1),
    spin: clampNum(raw.spin, -6, 6, 0),
    label: String(raw.label || '').slice(0, 48),
  };
}

function normalizeCallout(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const metric = String(raw.metric || '').trim().slice(0, 32);
  const title = String(raw.title || '').trim().slice(0, 42);
  const detail = String(raw.detail || '').trim().slice(0, 72);
  const eyebrow = String(raw.eyebrow || '').trim().slice(0, 32);
  if (!metric && !title && !detail) return null;
  return {
    eyebrow,
    metric,
    title,
    detail,
    align: raw.align === 'right' ? 'right' : 'left',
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
      distance: clampNum(k.distance, 1.0, 24, 4.6),
      height: clampNum(k.height, -2, 12, 1.65),
      orbitDeg: clampNum(k.orbitDeg !== undefined ? k.orbitDeg : k.orbit, -720, 720, 24),
      fov: clampNum(k.fov, 16, 90, clampNum(camera.fov, 16, 90, 34)),
      target: normalizeVec3(k.target, [0, 1.32, 0]),
    }))
    .sort((a, b) => a.t - b.t);
  const primitives = (Array.isArray(spec.primitives) ? spec.primitives : Array.isArray(spec.props) ? spec.props : [])
    .slice(0, MAX_PRIMITIVES)
    .map(normalizePrimitive)
    .filter(Boolean);
  const waves = (Array.isArray(spec.waves) ? spec.waves : [])
    .slice(0, 8)
    .map((w, idx) => ({
      origin: normalizeVec3(w?.origin, [0, 1.0, 0]),
      count: Math.round(clampNum(w?.count, 1, 8, 3)),
      maxRadius: clampNum(w?.maxRadius, 0.2, 12, 2.4),
      periodSec: clampNum(w?.periodSec, 0.4, 8, 2.2),
      color: String(w?.color || '#4FD1FF'),
      delay: clampNum(w?.delay, 0, 4, idx * 0.25),
    }));

  const assembly = String(spec.assembly || '').trim().toLowerCase();
  const modelPath = String(spec.modelPath || spec.gltfPath || spec.glbPath || '').trim();
  const modelScale = clampNum(spec.modelScale, 0.01, 100, 1);
  const modelOffset = normalizeVec3(spec.modelOffset, [0, 0, 0]);
  const modelRotation = normalizeVec3(spec.modelRotation, [0, 0, 0]);
  const lightingPreset = LIGHTING_PRESETS[String(spec.lightingPreset || '')]
    ? String(spec.lightingPreset)
    : (spec.mood === 'warm_lifestyle' ? 'warm_editorial' : 'studio_three_point');
  const mood = ['studio_dark', 'commute_night', 'tech_xray', 'warm_lifestyle'].includes(String(spec.mood || ''))
    ? String(spec.mood)
    : 'studio_dark';
  const fx = ['none', 'anc_field', 'mic_beam', 'ergo_stress', 'fast_charge', 'hero_halo'].includes(String(spec.fx || ''))
    ? String(spec.fx)
    : 'none';

  const explodeRaw = spec.explode;
  const explodeFrom = Array.isArray(explodeRaw) ? clampNum(explodeRaw[0], 0, 1, 0) : clampNum(spec.explodeFrom, 0, 1, 0);
  const explodeTo = Array.isArray(explodeRaw) ? clampNum(explodeRaw[1], 0, 1, explodeFrom) : clampNum(spec.explodeTo !== undefined ? spec.explodeTo : explodeRaw, 0, 1, explodeFrom);

  // 通用自动取景：未显式给 target 时，若使用装配体或外部 GLB/GLTF 则聚焦产品中心，否则按几何体垂直包围盒居中
  const boundsY = primitives.flatMap((p) => [p.position[1] - p.scale[1], p.position[1] + p.scale[1]]);
  const defaultTargetY = (assembly || modelPath)
    ? 1.32
    : (boundsY.length > 0 ? (Math.min(...boundsY) + Math.max(...boundsY)) / 2 : 1);

  return {
    background: String(spec.background || DEFAULT_BG),
    assembly,
    assemblyFinish: String(spec.assemblyFinish || 'titanium_obsidian'),
    modelPath,
    modelScale,
    modelOffset,
    modelRotation,
    lightingPreset,
    mood,
    fx,
    explode: [explodeFrom, explodeTo],
    spinDeg: clampNum(spec.spinDeg !== undefined ? spec.spinDeg : 18, -360, 360, 18),
    tiltDeg: clampNum(spec.tiltDeg, -45, 45, 0),
    floor: spec.floor && typeof spec.floor === 'object' ? spec.floor : { enabled: true, color: 'rgba(255,255,255,0.10)' },
    camera: {
      distance: clampNum(camera.distance, 1.0, 24, 4.6),
      height: clampNum(camera.height, -2, 12, 1.65),
      orbitDeg: clampNum(camera.orbitDeg !== undefined ? camera.orbitDeg : camera.orbit, -720, 720, 24),
      fov: clampNum(camera.fov, 16, 90, 34),
      target: normalizeVec3(camera.target, [0, defaultTargetY, 0]),
      autoOrbitDeg: clampNum(camera.autoOrbitDeg, -720, 720, 24),
      keyframes,
    },
    primitives,
    waves,
    callout: normalizeCallout(spec.callout),
    caption: String(spec.caption || '').slice(0, 120),
    subtitle: String(spec.subtitle || '').slice(0, 200),
  };
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildStageSceneHtml(rawSpec, options = {}) {
  const spec = normalizeStageSpec(rawSpec);
  const durationSec = clampNum(options.durationSec, 0.5, 120, 5);
  const width = Math.round(clampNum(options.width, 320, 3840, 1920));
  const height = Math.round(clampNum(options.height, 240, 2160, 1080));
  const threeUrl = resolveLocalThreeUrl();
  const gltfLoaderUrl = resolveLocalGltfLoaderUrl();
  const modelAssetUrl = (() => {
    const raw = String(spec.modelPath || '').trim();
    if (!raw) return '';
    if (/^data:|^zaowu-asset:\/\//i.test(raw)) return raw;
    const resolved = path.resolve(raw).replace(/\\/g, '/');
    return `zaowu-asset://local/${resolved}`;
  })();
  const lighting = LIGHTING_PRESETS[spec.lightingPreset] || LIGHTING_PRESETS.studio_three_point;
  const payload = JSON.stringify({ spec: { ...spec, modelAssetUrl, lighting }, durationSec, width, height });
  const callout = spec.callout;
  const calloutHtml = callout ? `
  <div class="cinematic-hud ${callout.align === 'right' ? 'is-right' : 'is-left'}" id="cinHud">
    ${callout.eyebrow ? `<div class="hud-eyebrow">${escapeHtml(callout.eyebrow)}</div>` : ''}
    ${callout.metric ? `<div class="hud-metric">${escapeHtml(callout.metric)}</div>` : ''}
    ${callout.title ? `<div class="hud-title">${escapeHtml(callout.title)}</div>` : ''}
    <div class="hud-rule" id="hudRule"></div>
    ${callout.detail ? `<div class="hud-detail">${escapeHtml(callout.detail)}</div>` : ''}
  </div>` : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${width}px; height: ${height}px; overflow: hidden;
    background: ${spec.background};
    font-family: "Microsoft YaHei UI", "PingFang SC", "Segoe UI", sans-serif;
  }
  canvas#stage { display: block; width: ${width}px; height: ${height}px; }
  .vignette {
    position: absolute; inset: 0; pointer-events: none; z-index: 5;
    background: radial-gradient(ellipse at 50% 48%, transparent 54%, rgba(3, 5, 10, 0.62) 100%);
  }
  .cinematic-hud {
    position: absolute; top: 88px; z-index: 10; pointer-events: none;
    max-width: 440px; opacity: 0; transform: translateY(16px);
    text-shadow: 0 8px 30px rgba(0, 0, 0, 0.78);
  }
  .cinematic-hud.is-left { left: 72px; text-align: left; }
  .cinematic-hud.is-right { right: 72px; text-align: right; }
  .hud-eyebrow {
    font-size: 14px; font-weight: 600; letter-spacing: 0.24em; text-transform: uppercase;
    color: rgba(126, 224, 255, 0.90); margin-bottom: 10px;
  }
  .hud-metric {
    font-size: 68px; font-weight: 800; line-height: 1.04; letter-spacing: -0.03em;
    background: linear-gradient(180deg, #FFFFFF 12%, #B8D4EA 100%);
    -webkit-background-clip: text; -webkit-text-fill-color: transparent;
    margin-bottom: 10px;
  }
  .hud-title {
    font-size: 26px; font-weight: 700; line-height: 1.3; color: rgba(246, 250, 255, 0.96);
    letter-spacing: 0.01em;
  }
  .hud-rule {
    height: 2px; width: 0px; margin: 14px 0 12px;
    background: linear-gradient(90deg, rgba(96, 214, 255, 0.95), rgba(255, 198, 122, 0.15));
  }
  .cinematic-hud.is-right .hud-rule {
    margin-left: auto;
    background: linear-gradient(270deg, rgba(96, 214, 255, 0.95), rgba(255, 198, 122, 0.15));
  }
  .hud-detail {
    font-size: 18px; line-height: 1.55; color: rgba(214, 226, 240, 0.80);
    font-weight: 400;
  }
</style>
</head>
<body>
<canvas id="stage" width="${width}" height="${height}"></canvas>
<div class="vignette"></div>
${calloutHtml}
<script type="module">
import * as THREE from ${JSON.stringify(threeUrl)};
${modelAssetUrl && gltfLoaderUrl ? `import { GLTFLoader } from ${JSON.stringify(gltfLoaderUrl)};` : ''}

const DATA = ${payload};
const SPEC = DATA.spec;
const DURATION = DATA.durationSec;
const W = DATA.width;
const H = DATA.height;

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }
function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / Math.max(0.0001, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}
function easeInOutCubic(x) {
  const t = clamp(x, 0, 1);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}
function deg2rad(d) { return d * Math.PI / 180; }

// 1. WebGL2 电影级渲染器
const canvas = document.getElementById('stage');
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  alpha: false,
  preserveDrawingBuffer: true,
  powerPreference: 'high-performance',
});
renderer.setSize(W, H, false);
renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = SPEC.mood === 'warm_lifestyle' ? 1.28 : (SPEC.mood === 'tech_xray' ? 1.24 : 1.20);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const bgMap = {
  studio_dark: '#06080E',
  commute_night: '#040812',
  tech_xray: '#050A14',
  warm_lifestyle: '#0C0A08',
};
const sceneBgHex = SPEC.background && SPEC.background !== '#0B0F17' ? SPEC.background : (bgMap[SPEC.mood] || '#06080E');
scene.background = new THREE.Color(sceneBgHex);
scene.fog = new THREE.FogExp2(sceneBgHex, SPEC.mood === 'commute_night' ? 0.055 : 0.038);

const camera = new THREE.PerspectiveCamera(SPEC.camera.fov || 34, W / H, 0.08, 120);

// 2. 程序化摄影棚柔光箱 HDR 环境贴图（PMREM）——让金属与皮质拉出真实商业高光的关键
function buildStudioEnvironment(mood) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const env = new THREE.Scene();
  env.background = new THREE.Color(mood === 'warm_lifestyle' ? '#181410' : '#0D121D');

  const addPanel = (w, h, colorHex, intensity, pos, lookAt = [0, 1.2, 0]) => {
    const col = new THREE.Color(colorHex).multiplyScalar(intensity);
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide })
    );
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.lookAt(lookAt[0], lookAt[1], lookAt[2]);
    env.add(mesh);
  };

  if (mood === 'warm_lifestyle') {
    addPanel(9, 4.5, '#FFF2E0', 2.4, [4.5, 5.2, 4.0]);
    addPanel(7, 3.2, '#FFBC7A', 2.0, [-5.0, 2.8, 2.5]);
    addPanel(10, 2.2, '#D2E8FF', 1.5, [0, 6.0, -4.5]);
    addPanel(4, 6.0, '#FFF6EB', 1.6, [5.5, 1.8, -3.0]);
  } else if (mood === 'commute_night') {
    addPanel(10, 2.4, '#8CD8FF', 2.6, [0, 5.5, 2.0]);
    addPanel(8, 3.0, '#3AA8FF', 2.3, [-5.2, 2.4, -1.5]);
    addPanel(7, 2.5, '#FFC57D', 2.1, [5.2, 2.2, 2.5]);
    addPanel(8, 1.5, '#FFFFFF', 2.5, [0, 3.8, -5.0]);
  } else if (mood === 'tech_xray') {
    addPanel(9, 3.5, '#E4F5FF', 2.6, [3.8, 5.0, 4.2]);
    addPanel(8, 3.2, '#4CC9FF', 2.4, [-5.0, 2.5, -2.5]);
    addPanel(9, 2.0, '#7CF0E0', 1.8, [0, 6.0, -4.0]);
    addPanel(5, 5.0, '#FFFFFF', 1.8, [5.2, 1.5, -2.0]);
  } else {
    // studio_dark：经典苹果/索尼三点柔光箱
    addPanel(10, 4.2, '#FFFFFF', 2.5, [4.2, 5.4, 4.0]);
    addPanel(8, 3.6, '#79C7FF', 2.1, [-5.4, 2.6, -2.4]);
    addPanel(9, 2.2, '#FFE4C4', 1.7, [0, 6.2, -4.6]);
    addPanel(4.5, 6.5, '#DCEEFF', 1.9, [-4.5, 2.0, 4.2]);
    addPanel(6, 1.6, '#FFFFFF', 2.2, [5.4, 1.8, -2.6]);
  }

  const rt = pmrem.fromScene(env, 0.035);
  pmrem.dispose();
  return rt.texture;
}
scene.environment = buildStudioEnvironment(SPEC.mood);

// 3. 电影三点布光预设 + 真实接触软阴影
const LIGHT_CFG = SPEC.lighting || {};
const keyLight = new THREE.DirectionalLight(
  LIGHT_CFG.keyColor !== undefined ? LIGHT_CFG.keyColor : (SPEC.mood === 'warm_lifestyle' ? 0xFFF0DC : 0xF5F8FF),
  LIGHT_CFG.keyIntensity !== undefined ? LIGHT_CFG.keyIntensity : (SPEC.mood === 'warm_lifestyle' ? 2.4 : 2.2)
);
const kp = Array.isArray(LIGHT_CFG.keyPos) ? LIGHT_CFG.keyPos : [4.2, 6.5, 4.6];
keyLight.position.set(kp[0], kp[1], kp[2]);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.camera.near = 1;
keyLight.shadow.camera.far = 20;
keyLight.shadow.camera.left = -4.5;
keyLight.shadow.camera.right = 4.5;
keyLight.shadow.camera.top = 4.5;
keyLight.shadow.camera.bottom = -4.5;
keyLight.shadow.bias = -0.0005;
scene.add(keyLight);

const rimLight = new THREE.SpotLight(
  LIGHT_CFG.rimColor !== undefined ? LIGHT_CFG.rimColor : (SPEC.mood === 'warm_lifestyle' ? 0xFFB870 : 0x5CC8FF),
  LIGHT_CFG.rimIntensity !== undefined ? LIGHT_CFG.rimIntensity : 18,
  22, Math.PI / 3.8, 0.55, 1.4
);
const rp = Array.isArray(LIGHT_CFG.rimPos) ? LIGHT_CFG.rimPos : [-4.6, 3.8, -3.6];
rimLight.position.set(rp[0], rp[1], rp[2]);
rimLight.target.position.set(0, 1.2, 0);
scene.add(rimLight);
scene.add(rimLight.target);

const fillLight = new THREE.PointLight(
  LIGHT_CFG.fillColor !== undefined ? LIGHT_CFG.fillColor : (SPEC.mood === 'commute_night' ? 0xFFAE5E : 0x8DB8E8),
  LIGHT_CFG.fillIntensity !== undefined ? LIGHT_CFG.fillIntensity : 4.8,
  16, 1.6
);
const fp = Array.isArray(LIGHT_CFG.fillPos) ? LIGHT_CFG.fillPos : [3.8, 1.4, -2.6];
fillLight.position.set(fp[0], fp[1], fp[2]);
scene.add(fillLight);

const underGlow = new THREE.PointLight(0x3DBBFF, 2.0, 9, 1.8);
underGlow.position.set(0, 0.18, 0.6);
scene.add(underGlow);

// 4. 程序化高精度微纹理生成器（100% 离线，零外部贴图）
function makeBrushedMetalTexture() {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#808080';
  g.fillRect(0, 0, 512, 512);
  let seed = 1337;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  for (let y = 0; y < 512; y++) {
    const base = 112 + Math.floor(rand() * 32);
    g.fillStyle = 'rgb(' + base + ',' + base + ',' + base + ')';
    g.fillRect(0, y, 512, 1);
  }
  for (let i = 0; i < 900; i++) {
    const y = Math.floor(rand() * 512);
    const x = Math.floor(rand() * 512);
    const w = 40 + Math.floor(rand() * 220);
    const v = 90 + Math.floor(rand() * 80);
    g.fillStyle = 'rgba(' + v + ',' + v + ',' + v + ',0.35)';
    g.fillRect(x, y, w, 1);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  return tex;
}

function makeLeatherBumpTexture() {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#787878';
  g.fillRect(0, 0, 512, 512);
  let seed = 4242;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  for (let i = 0; i < 4800; i++) {
    const x = rand() * 512;
    const y = rand() * 512;
    const r = 1.4 + rand() * 3.4;
    const v = 104 + Math.floor(rand() * 52);
    g.fillStyle = 'rgba(' + v + ',' + v + ',' + v + ',0.48)';
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(5, 5);
  return tex;
}

function makeAcousticMeshTexture() {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#B8C0CC';
  g.fillRect(0, 0, 512, 512);
  g.fillStyle = '#181E28';
  const step = 12;
  for (let row = 0; row < 512 / step; row++) {
    for (let col = 0; col < 512 / step; col++) {
      const cx = col * step + (row % 2 ? step / 2 : 0);
      const cy = row * step;
      g.beginPath();
      g.arc(cx, cy, 3.1, 0, Math.PI * 2);
      g.fill();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  return tex;
}

const brushedTex = makeBrushedMetalTexture();
const leatherTex = makeLeatherBumpTexture();
const meshTex = makeAcousticMeshTexture();

const MATS = {
  titanium: new THREE.MeshPhysicalMaterial({
    color: 0x3A4352, metalness: 0.88, roughness: 0.24,
    bumpMap: brushedTex, bumpScale: 0.008, clearcoat: 0.28, clearcoatRoughness: 0.22,
  }),
  anodizedDark: new THREE.MeshPhysicalMaterial({
    color: 0x1E2530, metalness: 0.84, roughness: 0.24,
    bumpMap: brushedTex, bumpScale: 0.006, clearcoat: 0.42, clearcoatRoughness: 0.16,
    side: THREE.DoubleSide,
  }),
  chromeAccent: new THREE.MeshPhysicalMaterial({
    color: 0xD2DDE9, metalness: 0.98, roughness: 0.12,
    clearcoat: 0.5, clearcoatRoughness: 0.1,
  }),
  champagneMetal: new THREE.MeshPhysicalMaterial({
    color: 0xC9B396, metalness: 0.94, roughness: 0.20,
    bumpMap: brushedTex, bumpScale: 0.004,
  }),
  leather: new THREE.MeshPhysicalMaterial({
    color: 0x161920, metalness: 0.04, roughness: 0.62,
    bumpMap: leatherTex, bumpScale: 0.016,
    sheen: 0.55, sheenRoughness: 0.65, sheenColor: new THREE.Color(0x3B4658),
  }),
  mattePolymer: new THREE.MeshPhysicalMaterial({
    color: 0x1E242E, metalness: 0.12, roughness: 0.48,
    clearcoat: 0.15, clearcoatRoughness: 0.4,
  }),
  acousticMesh: new THREE.MeshStandardMaterial({
    color: 0x2A3240, map: meshTex, bumpMap: meshTex, bumpScale: 0.014,
    metalness: 0.72, roughness: 0.34,
  }),
  driverCone: new THREE.MeshPhysicalMaterial({
    color: 0x9BB0C9, metalness: 0.92, roughness: 0.18,
    clearcoat: 0.6, clearcoatRoughness: 0.12,
    side: THREE.DoubleSide,
  }),
  copperCoil: new THREE.MeshStandardMaterial({
    color: 0xD67A3C, metalness: 0.95, roughness: 0.22,
  }),
  pcbBoard: new THREE.MeshStandardMaterial({
    color: 0x0F2B28, metalness: 0.35, roughness: 0.42,
  }),
  batteryCell: new THREE.MeshPhysicalMaterial({
    color: 0x1E3548, metalness: 0.65, roughness: 0.28, clearcoat: 0.4,
  }),
  emissiveCyan: new THREE.MeshStandardMaterial({
    color: 0x5CE0FF, emissive: 0x2FC8FF, emissiveIntensity: 2.2,
    roughness: 0.2, metalness: 0.1,
  }),
  emissiveGold: new THREE.MeshStandardMaterial({
    color: 0xFFD082, emissive: 0xFFA73B, emissiveIntensity: 2.0,
    roughness: 0.2, metalness: 0.1,
  }),
};

// 5. 摄影棚镜面黑曜石展台 + 环境光轨
if (SPEC.floor?.enabled !== false) {
  const stageFloor = new THREE.Mesh(
    new THREE.CylinderGeometry(8.5, 9.2, 0.24, 96),
    new THREE.MeshPhysicalMaterial({
      color: SPEC.mood === 'warm_lifestyle' ? 0x110E0B : 0x090C13,
      metalness: 0.45,
      roughness: 0.28,
      clearcoat: 0.45,
      clearcoatRoughness: 0.22,
    })
  );
  stageFloor.position.y = -0.12;
  stageFloor.receiveShadow = true;
  scene.add(stageFloor);

  // 展台极细金属轮廓光环
  const plinthRing = new THREE.Mesh(
    new THREE.TorusGeometry(1.75, 0.008, 16, 128),
    new THREE.MeshBasicMaterial({
      color: SPEC.mood === 'warm_lifestyle' ? 0xE5B57D : 0x4EC4FF,
      transparent: true,
      opacity: 0.34,
    })
  );
  plinthRing.rotation.x = Math.PI / 2;
  plinthRing.position.y = 0.006;
  scene.add(plinthRing);
}

// 都市通勤光轨环境（仅在 commute_night 氛围启用）
const commuteRibbons = [];
if (SPEC.mood === 'commute_night') {
  const railGroup = new THREE.Group();
  for (let i = 0; i < 18; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const isWarm = i % 5 === 0;
    const len = 2.8 + (i % 4) * 1.4;
    const bar = new THREE.Mesh(
      new THREE.BoxGeometry(0.055, 0.045, len),
      new THREE.MeshBasicMaterial({
        color: isWarm ? 0xFFB866 : 0x44B8FF,
        transparent: true,
        opacity: isWarm ? 0.55 : 0.42,
      })
    );
    const x = side * (3.2 + (i % 3) * 1.15);
    const y = 0.45 + ((i * 7) % 10) * 0.34;
    const zBase = -14 + (i * 2.1);
    bar.position.set(x, y, zBase);
    railGroup.add(bar);
    commuteRibbons.push({ mesh: bar, zBase, speed: 6.5 + (i % 3) * 2.2 });
  }
  scene.add(railGroup);
}

// 6. 通用高精度工业级 3D 头戴降噪耳机程序化装配体（35+ 精密部件，支持丝滑爆炸拆解与实体细节）
function buildHeadphoneAssembly() {
  const root = new THREE.Group();
  root.position.set(0, 1.30, 0);

  // 6.1 双层人体工学头梁外弓（椭圆光滑截面弧弓）
  const archPts = [];
  const archSegs = 44;
  for (let i = 0; i <= archSegs; i++) {
    const u = i / archSegs;
    const ang = lerp(Math.PI * 0.11, Math.PI * 0.89, u);
    const x = Math.cos(ang) * 0.94;
    const y = Math.sin(ang) * 0.92 + 0.14;
    archPts.push(new THREE.Vector3(x, y, 0));
  }
  const archCurve = new THREE.CatmullRomCurve3(archPts);
  const outerArchGeo = new THREE.TubeGeometry(archCurve, 72, 0.072, 24, false);
  // 压扁成工业头梁流线宽截面
  outerArchGeo.scale(1, 0.96, 2.35);
  const outerArch = new THREE.Mesh(outerArchGeo, MATS.titanium);
  outerArch.castShadow = true;
  outerArch.receiveShadow = true;
  root.add(outerArch);

  // 头梁顶缘高光金属装饰细脊（紧贴外弧顶脊，不缩 Y 避免悬空偏移）
  const ridgePts = archPts.map((v) => new THREE.Vector3(v.x * 1.035, v.y + 0.062, 0));
  const ridgeGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ridgePts), 64, 0.0085, 12, false);
  const ridgeMesh = new THREE.Mesh(ridgeGeo, MATS.chromeAccent);
  root.add(ridgeMesh);

  // 头梁内侧饱满蛋白皮记忆棉软垫
  const padPts = [];
  for (let i = 0; i <= 28; i++) {
    const u = i / 28;
    const ang = lerp(Math.PI * 0.24, Math.PI * 0.76, u);
    padPts.push(new THREE.Vector3(Math.cos(ang) * 0.865, Math.sin(ang) * 0.845 + 0.135, 0));
  }
  const padGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(padPts), 48, 0.068, 20, false);
  padGeo.scale(1, 0.95, 2.08);
  const headPad = new THREE.Mesh(padGeo, MATS.leather);
  headPad.castShadow = true;
  root.add(headPad);

  // 左右耳罩与爆炸拆解句柄
  const explodeParts = [];
  const micNodes = [];
  let usbRing = null;
  let statusLed = null;

  function buildEarSide(side) {
    // side = -1 (左) 或 +1 (右)
    const sideGroup = new THREE.Group();
    root.add(sideGroup);

    // 伸缩金属滑轨收口套环
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.088, 0.082, 0.15, 28), MATS.anodizedDark);
    collar.scale.set(1, 1, 1.55);
    collar.position.set(side * 0.88, 0.42, 0);
    collar.rotation.z = side * 0.18;
    collar.castShadow = true;
    sideGroup.add(collar);

    // 拉丝不锈钢伸缩滑杆
    const slider = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.044, 0.44, 24), MATS.chromeAccent);
    slider.scale.set(0.82, 1, 1.45);
    slider.position.set(side * 0.91, 0.18, 0);
    slider.rotation.z = side * 0.08;
    slider.castShadow = true;
    sideGroup.add(slider);

    // 精密阻尼圆柱转轴
    const hinge = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.072, 0.14, 28), MATS.titanium);
    hinge.position.set(side * 0.92, -0.04, 0);
    hinge.castShadow = true;
    sideGroup.add(hinge);
    const hingeCap = new THREE.Mesh(new THREE.TorusGeometry(0.072, 0.008, 12, 32), MATS.chromeAccent);
    hingeCap.rotation.x = Math.PI / 2;
    hingeCap.position.set(side * 0.92, -0.11, 0);
    sideGroup.add(hingeCap);

    // 流线型 Y 形金属支架叉臂（精准抱住耳罩前后轴点）
    for (const zDir of [-1, 1]) {
      const armCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.92, -0.06, 0),
        new THREE.Vector3(side * 0.98, -0.22, zDir * 0.24),
        new THREE.Vector3(side * 0.99, -0.44, zDir * 0.42),
        new THREE.Vector3(side * 0.88, -0.52, zDir * 0.44),
      ]);
      const armMesh = new THREE.Mesh(new THREE.TubeGeometry(armCurve, 28, 0.028, 16, false), MATS.titanium);
      armMesh.castShadow = true;
      sideGroup.add(armMesh);
      const pivotCap = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.03, 20), MATS.chromeAccent);
      pivotCap.rotation.x = Math.PI / 2;
      pivotCap.position.set(side * 0.88, -0.52, zDir * 0.455);
      sideGroup.add(pivotCap);
    }

    // 耳罩总成中心（微微向内倾斜 10° 贴合真实头型）
    const cupRoot = new THREE.Group();
    cupRoot.position.set(side * 0.77, -0.52, 0);
    cupRoot.rotation.z = -side * 0.15;
    sideGroup.add(cupRoot);

    // A. 慢回弹蛋白皮耳垫（固定内层，explode=0 不移出太多）
    const cushionGroup = new THREE.Group();
    const cushionGeo = new THREE.TorusGeometry(0.39, 0.138, 36, 72);
    cushionGeo.scale(1.0, 1.24, 0.96);
    const cushion = new THREE.Mesh(cushionGeo, MATS.leather);
    cushion.rotation.y = Math.PI / 2;
    cushion.position.x = -side * 0.11;
    cushion.castShadow = true;
    cushion.receiveShadow = true;
    cushionGroup.add(cushion);

    // 耳垫内腔声学防尘织物
    const innerCloth = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.025, 48), MATS.mattePolymer);
    innerCloth.scale.set(1.0, 1.0, 1.22);
    innerCloth.rotation.z = Math.PI / 2;
    innerCloth.position.x = -side * 0.06;
    cushionGroup.add(innerCloth);
    cupRoot.add(cushionGroup);

    // B. 内部 40mm 镀钛动圈发声单元（爆炸层 1）
    const driverGroup = new THREE.Group();
    const driverFrame = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.37, 0.06, 48), MATS.anodizedDark);
    driverFrame.rotation.z = Math.PI / 2;
    driverGroup.add(driverFrame);
    const domePts = [
      new THREE.Vector2(0.34, 0.0),
      new THREE.Vector2(0.31, 0.02),
      new THREE.Vector2(0.24, 0.055),
      new THREE.Vector2(0.16, 0.045),
      new THREE.Vector2(0.09, 0.072),
      new THREE.Vector2(0.0, 0.08),
    ];
    const domeGeo = new THREE.LatheGeometry(domePts, 48);
    const dome = new THREE.Mesh(domeGeo, MATS.driverCone);
    dome.rotation.z = -side * Math.PI / 2;
    dome.position.x = side * 0.02;
    driverGroup.add(dome);
    const coil = new THREE.Mesh(new THREE.TorusGeometry(0.165, 0.024, 16, 48), MATS.copperCoil);
    coil.rotation.y = Math.PI / 2;
    coil.position.x = side * 0.055;
    driverGroup.add(coil);
    cupRoot.add(driverGroup);
    explodeParts.push({ obj: driverGroup, axisX: side * 0.42 });

    // C. 内部主控 PCB + 4 麦降噪阵列 + 骨传导核心 + 电池模组（爆炸层 2）
    const techGroup = new THREE.Group();
    const pcb = new THREE.Mesh(new THREE.CylinderGeometry(0.30, 0.30, 0.022, 40), MATS.pcbBoard);
    pcb.rotation.z = Math.PI / 2;
    pcb.position.x = side * 0.06;
    techGroup.add(pcb);

    // 弧形锂电池模组
    const battery = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.28, 0.18), MATS.batteryCell);
    battery.position.set(side * 0.09, -0.05, 0.08);
    techGroup.add(battery);

    // 骨传导拾音核心（温暖琥珀金芯片）
    const boneCore = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.12, 0.12), MATS.emissiveGold);
    boneCore.position.set(side * 0.095, 0.09, -0.07);
    techGroup.add(boneCore);

    // 4 颗高精度降噪麦克风节点（每侧 2 颗主麦 + 辅助麦）
    const micOffsets = [[0.22, 0.14], [0.22, -0.14], [-0.20, 0.12], [-0.20, -0.12]];
    for (const [my, mz] of micOffsets) {
      const mPod = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.034, 0.04, 20), MATS.chromeAccent);
      mPod.rotation.z = Math.PI / 2;
      mPod.position.set(side * 0.10, my, mz);
      techGroup.add(mPod);
      const mDot = new THREE.Mesh(new THREE.SphereGeometry(0.018, 16, 16), MATS.emissiveCyan);
      mDot.position.set(side * 0.125, my, mz);
      techGroup.add(mDot);
      micNodes.push(mDot);
    }
    cupRoot.add(techGroup);
    explodeParts.push({ obj: techGroup, axisX: side * 0.88 });

    // D. 流线型车削金属外耳罩壳体 + CNC 倒角亮环 + 微孔声学网格（爆炸层 3，严丝合缝包裹耳罩，点序自下而上保证法线朝外）
    const shellGroup = new THREE.Group();
    const shellProfile = [
      new THREE.Vector2(0.44, -0.04),
      new THREE.Vector2(0.475, -0.02),
      new THREE.Vector2(0.468, 0.08),
      new THREE.Vector2(0.415, 0.165),
      new THREE.Vector2(0.305, 0.228),
      new THREE.Vector2(0.165, 0.252),
      new THREE.Vector2(0.0, 0.258),
    ];
    const shellGeo = new THREE.LatheGeometry(shellProfile, 64);
    // LatheGeometry 沿 +Y 生长；绕 Z 轴旋转 -side*PI/2 后，局部 X 变为世界 Y（耳罩纵向），局部 Z 保持世界 Z（耳罩前后）
    shellGeo.scale(1.24, 1.0, 1.02);
    const shellMesh = new THREE.Mesh(shellGeo, MATS.anodizedDark);
    shellMesh.rotation.z = -side * Math.PI / 2;
    shellMesh.position.x = side * 0.01;
    shellMesh.castShadow = true;
    shellMesh.receiveShadow = true;
    shellGroup.add(shellMesh);

    // CNC 精车银钛倒角环（镜头扫过时拉出极锐利高光）
    const trimRingGeo = new THREE.TorusGeometry(0.455, 0.016, 20, 72);
    trimRingGeo.scale(1.0, 1.24, 1.0);
    const trimRing = new THREE.Mesh(trimRingGeo, MATS.chromeAccent);
    trimRing.rotation.y = Math.PI / 2;
    trimRing.position.x = side * 0.045;
    shellGroup.add(trimRing);

    // 外耳罩中央金属微孔声学面板（与椭圆耳罩匹配：绕 Z 转 90° 后，局部 X 对应世界 Y 纵向）
    const facePlateGeo = new THREE.CylinderGeometry(0.25, 0.27, 0.024, 56);
    facePlateGeo.scale(1.22, 1.0, 1.0);
    const facePlate = new THREE.Mesh(facePlateGeo, MATS.acousticMesh);
    facePlate.rotation.z = Math.PI / 2;
    facePlate.position.x = side * 0.248;
    shellGroup.add(facePlate);

    // 外耳罩中央微亮装饰环
    const innerTrimGeo = new THREE.TorusGeometry(0.265, 0.010, 16, 64);
    innerTrimGeo.scale(1.0, 1.22, 1.0);
    const innerTrim = new THREE.Mesh(innerTrimGeo, MATS.champagneMetal);
    innerTrim.rotation.y = Math.PI / 2;
    innerTrim.position.x = side * 0.252;
    shellGroup.add(innerTrim);

    // 实体交互细节件：右侧 USB-C 快充口 + 降噪实体键 + 滚花旋钮 + 呼吸 LED
    if (side === 1) {
      const usbRim = new THREE.Mesh(new THREE.TorusGeometry(0.052, 0.012, 14, 32), MATS.chromeAccent);
      usbRim.scale.set(1.65, 0.72, 1.0);
      usbRim.rotation.x = Math.PI / 2;
      usbRim.position.set(0.09, -0.545, 0.04);
      shellGroup.add(usbRim);

      const usbGlow = new THREE.Mesh(
        new THREE.TorusGeometry(0.068, 0.008, 12, 32),
        new THREE.MeshBasicMaterial({ color: 0x4CE2FF, transparent: true, opacity: 0.0 })
      );
      usbGlow.scale.set(1.65, 0.75, 1.0);
      usbGlow.rotation.x = Math.PI / 2;
      usbGlow.position.set(0.09, -0.555, 0.04);
      shellGroup.add(usbGlow);
      usbRing = usbGlow;

      // 滚花音量旋钮
      const dial = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.052, 0.045, 28), MATS.champagneMetal);
      dial.position.set(0.14, -0.35, -0.36);
      dial.rotation.x = 0.65;
      shellGroup.add(dial);

      // 呼吸状态指示 LED
      const led = new THREE.Mesh(new THREE.SphereGeometry(0.014, 16, 16), MATS.emissiveCyan);
      led.position.set(0.12, -0.46, 0.22);
      shellGroup.add(led);
      statusLed = led;
    } else {
      // 左侧降噪实体拨键
      const ancBtn = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.11, 0.045), MATS.chromeAccent);
      ancBtn.position.set(-0.14, -0.36, -0.34);
      shellGroup.add(ancBtn);
    }

    cupRoot.add(shellGroup);
    explodeParts.push({ obj: shellGroup, axisX: side * 1.42 });
  }

  buildEarSide(-1);
  buildEarSide(1);

  return { root, explodeParts, micNodes, usbRing, statusLed };
}

let assemblyRig = null;
let customAssetGroup = null;
if (SPEC.assembly === 'headphone' || SPEC.assembly === 'over_ear_headphone') {
  assemblyRig = buildHeadphoneAssembly();
  scene.add(assemblyRig.root);
}
const __needsAsyncAsset = Boolean(SPEC.modelAssetUrl && typeof GLTFLoader !== 'undefined');
if (__needsAsyncAsset) {
  const loader = new GLTFLoader();
  loader.load(SPEC.modelAssetUrl, (gltf) => {
    const model = gltf.scene || (gltf.scenes && gltf.scenes[0]);
    if (model) {
      model.traverse((obj) => {
        if (obj.isMesh) { obj.castShadow = true; obj.receiveShadow = true; }
      });
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 0.001);
      const autoScale = (2.1 / maxDim) * (SPEC.modelScale || 1);
      const holder = new THREE.Group();
      model.scale.setScalar(autoScale);
      model.position.set(-center.x * autoScale, -box.min.y * autoScale, -center.z * autoScale);
      holder.add(model);
      const off = SPEC.modelOffset || [0, 0, 0];
      holder.position.set(off[0], off[1] + 0.05, off[2]);
      const rot = SPEC.modelRotation || [0, 0, 0];
      holder.rotation.set(deg2rad(rot[0]), deg2rad(rot[1]), deg2rad(rot[2]));
      scene.add(holder);
      customAssetGroup = holder;
    }
    renderAt(0);
    window.__ZAOWU_STAGE_READY = true;
  }, undefined, () => {
    renderAt(0);
    window.__ZAOWU_STAGE_READY = true;
  });
}

// 7. 自由 primitives（支持通用 PBR 材质，100% 兼容原有 stageSpec）
const customMeshes = [];
function buildPrimitiveMaterial(p) {
  if (p.wireframe) {
    return new THREE.MeshBasicMaterial({
      color: p.color || '#7FD0FF',
      wireframe: true,
      transparent: true,
      opacity: clamp(p.opacity, 0.12, 0.9),
    });
  }
  const map = {
    brushed_metal: MATS.titanium,
    anodized_dark: MATS.anodizedDark,
    matte_polymer: MATS.mattePolymer,
    leather_cushion: MATS.leather,
    acoustic_mesh: MATS.acousticMesh,
    copper: MATS.copperCoil,
    emissive_accent: MATS.emissiveCyan,
  };
  if (map[p.material]) return map[p.material].clone();
  if (p.material === 'glass') {
    return new THREE.MeshPhysicalMaterial({
      color: p.color || 0x8EDBFF, metalness: 0.1, roughness: 0.08,
      transparent: true, opacity: Math.min(0.45, p.opacity), clearcoat: 1.0,
    });
  }
  if (p.material === 'accent') {
    return new THREE.MeshStandardMaterial({
      color: p.color || 0x4ED4FF, emissive: p.color || 0x2090D8, emissiveIntensity: 0.45,
      metalness: 0.45, roughness: 0.25, transparent: p.opacity < 1, opacity: p.opacity,
    });
  }
  return new THREE.MeshPhysicalMaterial({
    color: p.color || (p.material === 'clay' ? 0xD8CFC4 : 0xE6ECF4),
    metalness: 0.18, roughness: 0.42, clearcoat: 0.15,
    transparent: p.opacity < 1, opacity: p.opacity,
  });
}

for (const p of SPEC.primitives) {
  let geo;
  if (p.shape === 'sphere') geo = new THREE.SphereGeometry(0.5, 40, 32);
  else if (p.shape === 'cylinder') geo = new THREE.CylinderGeometry(0.5, 0.5, 1, 40);
  else if (p.shape === 'capsule') geo = new THREE.CapsuleGeometry(0.35, 0.5, 16, 32);
  else if (p.shape === 'torus') geo = new THREE.TorusGeometry(0.45, 0.16, 24, 56);
  else if (p.shape === 'ring') geo = new THREE.TorusGeometry(0.5, 0.04, 16, 56);
  else if (p.shape === 'disc') geo = new THREE.CylinderGeometry(0.5, 0.5, 0.04, 48);
  else if (p.shape === 'cone') geo = new THREE.ConeGeometry(0.5, 1, 40);
  else geo = new THREE.BoxGeometry(1, 1, 1);

  const mesh = new THREE.Mesh(geo, buildPrimitiveMaterial(p));
  mesh.position.set(p.position[0], p.position[1], p.position[2]);
  mesh.scale.set(p.scale[0], p.scale[1], p.scale[2]);
  mesh.rotation.set(deg2rad(p.rotation[0]), deg2rad(p.rotation[1]), deg2rad(p.rotation[2]));
  mesh.castShadow = !p.wireframe;
  mesh.receiveShadow = !p.wireframe;
  scene.add(mesh);
  customMeshes.push({ mesh, spec: p });
}

// 8. 3D 物理动态特效层（降噪声场、4 麦拾音光束、力学均衡光带、快充能量流、通用声波环）
const fxGroup = new THREE.Group();
scene.add(fxGroup);

// 8.1 物理声场与降噪屏障（fx === 'anc_field'）
const ancNoiseParticles = [];
let ancShieldLeft = null;
let ancShieldRight = null;
const voiceRings = [];
if (SPEC.fx === 'anc_field') {
  let seed = 9001;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  // 外围精致高频噪波微粒（细小通透，绝不挡住耳机主体）
  const pGeo = new THREE.SphereGeometry(0.012, 8, 8);
  for (let i = 0; i < 160; i++) {
    const theta = rand() * Math.PI * 2;
    const phi = Math.acos(2 * rand() - 1);
    const radius = 1.95 + rand() * 2.2;
    const mat = new THREE.MeshBasicMaterial({
      color: i % 3 === 0 ? 0xFF8A5C : 0x5CCEFF,
      transparent: true, opacity: 0.62,
    });
    const m = new THREE.Mesh(pGeo, mat);
    fxGroup.add(m);
    ancNoiseParticles.push({ mesh: m, theta, phi, radius, phase: rand() * 6.28, speed: 0.7 + rand() * 1.4 });
  }
  // 双耳罩外侧声学降噪保护屏障
  const shieldMat = new THREE.MeshPhysicalMaterial({
    color: 0x45D4FF, emissive: 0x1680B8, emissiveIntensity: 0.6,
    transparent: true, opacity: 0.0, roughness: 0.1, metalness: 0.1,
    side: THREE.DoubleSide,
  });
  ancShieldLeft = new THREE.Mesh(new THREE.SphereGeometry(0.86, 40, 32), shieldMat.clone());
  ancShieldLeft.position.set(-0.92, 0.80, 0);
  ancShieldRight = new THREE.Mesh(new THREE.SphereGeometry(0.86, 40, 32), shieldMat.clone());
  ancShieldRight.position.set(0.92, 0.80, 0);
  fxGroup.add(ancShieldLeft, ancShieldRight);

  // 内侧纯净报站人声暖金细波环
  for (let r = 0; r < 5; r++) {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.32 + r * 0.14, 0.008, 12, 64),
      new THREE.MeshBasicMaterial({ color: r % 2 === 0 ? 0x62E2FF : 0xFFD488, transparent: true, opacity: 0.0 })
    );
    ring.position.set(0, 0.85, 0);
    ring.rotation.x = Math.PI / 2;
    fxGroup.add(ring);
    voiceRings.push({ mesh: ring, idx: r });
  }
}

// 8.2 多麦 + 骨传导拾音光束（fx === 'mic_beam'）
const micBeams = [];
if (SPEC.fx === 'mic_beam') {
  for (let i = 0; i < 6; i++) {
    const side = i < 3 ? -1 : 1;
    const k = i % 3;
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.007, 0.022, 1.35, 16, 1, true),
      new THREE.MeshBasicMaterial({
        color: k === 1 ? 0xFFD07A : 0x4CE0FF,
        transparent: true, opacity: 0.45, side: THREE.DoubleSide,
      })
    );
    beam.rotation.z = Math.PI / 2;
    beam.position.set(side * 1.48, 0.78 + (k - 1) * 0.20, (k - 1) * 0.14);
    fxGroup.add(beam);
    micBeams.push({ mesh: beam, idx: i });
  }
}

// 8.3 轻量化人体工学头梁均衡受力弧带（fx === 'ergo_stress'）
const stressArcs = [];
if (SPEC.fx === 'ergo_stress') {
  for (let layer = 0; layer < 3; layer++) {
    const pts = [];
    for (let i = 0; i <= 36; i++) {
      const ang = lerp(Math.PI * 0.16, Math.PI * 0.84, i / 36);
      const r = 0.88 + layer * 0.06;
      pts.push(new THREE.Vector3(Math.cos(ang) * r, Math.sin(ang) * r + 1.44, (layer - 1) * 0.07));
    }
    const arc = new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 48, 0.011, 12, false),
      new THREE.MeshBasicMaterial({
        color: layer === 1 ? 0x62E6FF : 0xFFE09E,
        transparent: true, opacity: 0.65,
      })
    );
    fxGroup.add(arc);
    stressArcs.push({ mesh: arc, layer });
  }
}

// 8.4 USB-C 快充能量粒子流（fx === 'fast_charge'）
const chargeParticles = [];
if (SPEC.fx === 'fast_charge') {
  const geo = new THREE.SphereGeometry(0.022, 10, 10);
  for (let i = 0; i < 42; i++) {
    const m = new THREE.Mesh(
      geo,
      new THREE.MeshBasicMaterial({
        color: i % 3 === 0 ? 0xFFD680 : 0x4BE4FF,
        transparent: true, opacity: 0.88,
      })
    );
    fxGroup.add(m);
    chargeParticles.push({ mesh: m, offset: i / 42 });
  }
}

// 8.5 通用声波环（spec.waves）
const genericWaveMeshes = [];
for (const w of SPEC.waves) {
  for (let c = 0; c < w.count; c++) {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.4, 0.01, 12, 64),
      new THREE.MeshBasicMaterial({ color: w.color || '#4FD1FF', transparent: true, opacity: 0.0 })
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.set(w.origin[0], w.origin[1], w.origin[2]);
    fxGroup.add(ring);
    genericWaveMeshes.push({ mesh: ring, wave: w, idx: c });
  }
}

// 9. 空间空气微尘粒子（增强真实电影景深与体积光感）
const dustCount = 110;
const dustPositions = new Float32Array(dustCount * 3);
{
  let s = 2026;
  const r = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
  for (let i = 0; i < dustCount; i++) {
    dustPositions[i * 3] = (r() - 0.5) * 9.5;
    dustPositions[i * 3 + 1] = 0.2 + r() * 4.5;
    dustPositions[i * 3 + 2] = (r() - 0.5) * 9.5;
  }
}
const dustGeo = new THREE.BufferGeometry();
dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPositions, 3));
const dustPoints = new THREE.Points(
  dustGeo,
  new THREE.PointsMaterial({ color: 0x9CD4FF, size: 0.024, transparent: true, opacity: 0.34 })
);
scene.add(dustPoints);

// 10. 相机平滑关键帧插值
function cameraAt(sec) {
  const p = DURATION > 0 ? clamp(sec / DURATION, 0, 1) : 0;
  const cam = {
    distance: SPEC.camera.distance,
    height: SPEC.camera.height,
    orbitDeg: SPEC.camera.orbitDeg + SPEC.camera.autoOrbitDeg * easeInOutCubic(p),
    fov: SPEC.camera.fov,
    target: SPEC.camera.target.slice(),
  };
  const kfs = SPEC.camera.keyframes;
  if (kfs.length >= 2) {
    let prev = kfs[0];
    let next = kfs[kfs.length - 1];
    for (let i = 0; i < kfs.length - 1; i++) {
      if (sec >= kfs[i].t && sec <= kfs[i + 1].t) {
        prev = kfs[i]; next = kfs[i + 1]; break;
      }
    }
    const span = Math.max(0.0001, next.t - prev.t);
    const k = easeInOutCubic(clamp((sec - prev.t) / span, 0, 1));
    cam.distance = lerp(prev.distance, next.distance, k);
    cam.height = lerp(prev.height, next.height, k);
    cam.orbitDeg = lerp(prev.orbitDeg, next.orbitDeg, k);
    cam.fov = lerp(prev.fov || SPEC.camera.fov, next.fov || SPEC.camera.fov, k);
    cam.target = [
      lerp(prev.target[0], next.target[0], k),
      lerp(prev.target[1], next.target[1], k),
      lerp(prev.target[2], next.target[2], k),
    ];
  } else if (kfs.length === 1) {
    cam.distance = kfs[0].distance;
    cam.height = kfs[0].height;
    cam.orbitDeg = kfs[0].orbitDeg + SPEC.camera.autoOrbitDeg * easeInOutCubic(p);
    cam.fov = kfs[0].fov || SPEC.camera.fov;
    cam.target = kfs[0].target.slice();
  }
  return cam;
}

// 11. 确定性逐帧驱动函数
function renderAt(secInput) {
  const sec = clamp(Number(secInput) || 0, 0, Math.max(0.1, DURATION));
  const p = DURATION > 0 ? clamp(sec / DURATION, 0, 1) : 0;

  // 相机更新（当存在左右侧极简标注时，自动把观察中心向文字侧微移，使产品优雅落在黄金三分另一侧不压字）
  const c = cameraAt(sec);
  const yaw = deg2rad(c.orbitDeg);
  const calloutShift = SPEC.callout ? (SPEC.callout.align === 'right' ? 0.34 : -0.34) : 0;
  const tx = c.target[0] + Math.cos(yaw) * calloutShift;
  const ty = c.target[1];
  const tz = c.target[2] - Math.sin(yaw) * calloutShift;
  camera.fov = c.fov || 34;
  camera.updateProjectionMatrix();
  camera.position.set(
    tx + Math.sin(yaw) * c.distance,
    c.height,
    tz + Math.cos(yaw) * c.distance
  );
  camera.lookAt(tx, ty, tz);

  // 主灯光缓慢游走，在金属表面拉出流动质感高光
  keyLight.position.x = 4.2 * Math.cos(p * 0.9) - 1.2 * Math.sin(p * 0.9);
  keyLight.position.z = 4.6 * Math.cos(p * 0.6) + 1.4;

  // 装配体悬浮呼吸、优雅旋转与丝滑爆炸拆解
  if (assemblyRig) {
    assemblyRig.root.position.y = 1.32 + Math.sin(sec * 1.45) * 0.032;
    assemblyRig.root.rotation.y = deg2rad(SPEC.spinDeg * easeInOutCubic(p));
    assemblyRig.root.rotation.x = deg2rad(SPEC.tiltDeg);
    const exp = lerp(SPEC.explode[0], SPEC.explode[1], smoothstep(0.10, 0.72, p));
    for (const part of assemblyRig.explodeParts) {
      part.obj.position.x = part.axisX * exp;
    }
    if (assemblyRig.statusLed) {
      assemblyRig.statusLed.material.emissiveIntensity = 1.4 + 1.2 * (0.5 + 0.5 * Math.sin(sec * 4.2));
    }
    if (assemblyRig.usbRing) {
      assemblyRig.usbRing.material.opacity = SPEC.fx === 'fast_charge'
        ? (0.45 + 0.55 * (0.5 + 0.5 * Math.sin(sec * 6.0)))
        : 0.0;
    }
  }

  // 通用 GLB/GLTF 外部资产旋转与呼吸
  if (customAssetGroup) {
    const off = SPEC.modelOffset || [0, 0, 0];
    const rot = SPEC.modelRotation || [0, 0, 0];
    customAssetGroup.position.y = off[1] + 0.05 + Math.sin(sec * 1.2) * 0.025;
    customAssetGroup.rotation.y = deg2rad(rot[1] + SPEC.spinDeg * easeInOutCubic(p));
  }

  // 自由原语旋转
  for (const item of customMeshes) {
    if (item.spec.spin) {
      item.mesh.rotation.y = deg2rad(item.spec.rotation[1]) + sec * item.spec.spin;
    }
  }

  // 通勤流光柱沿 Z 轴高速穿梭
  for (const r of commuteRibbons) {
    const z = ((r.zBase + sec * r.speed + 16) % 30) - 15;
    r.mesh.position.z = z;
  }

  // 降噪声场动画：前半段噪波逼近，中段屏障展开将噪波压低并点亮纯净人声环
  if (SPEC.fx === 'anc_field') {
    const suppress = smoothstep(0.22, 0.58, p);
    for (const np of ancNoiseParticles) {
      const jitter = (1 - suppress * 0.85) * 0.26 * Math.sin(sec * 7.5 * np.speed + np.phase);
      const rad = np.radius * (1 - 0.12 * Math.sin(sec * np.speed + np.phase)) + suppress * 0.75;
      np.mesh.position.set(
        Math.sin(np.phi) * Math.cos(np.theta + sec * 0.25) * rad,
        1.15 + Math.cos(np.phi) * rad * 0.58 + jitter,
        Math.sin(np.phi) * Math.sin(np.theta + sec * 0.25) * rad
      );
      np.mesh.material.opacity = lerp(0.78, 0.14, suppress);
      const s = lerp(1.1, 0.45, suppress);
      np.mesh.scale.setScalar(s);
    }
    if (ancShieldLeft && ancShieldRight) {
      const shOp = suppress * (0.14 + 0.05 * Math.sin(sec * 4.0));
      ancShieldLeft.material.opacity = shOp;
      ancShieldRight.material.opacity = shOp;
      const shScale = 0.72 + suppress * 0.36;
      ancShieldLeft.scale.setScalar(shScale);
      ancShieldRight.scale.setScalar(shScale);
    }
    for (const vr of voiceRings) {
      const rp = ((sec * 0.55 + vr.idx * 0.2) % 1);
      vr.mesh.scale.setScalar(0.65 + rp * 1.45);
      vr.mesh.material.opacity = suppress * (1 - rp) * 0.62;
    }
  }

  // 4 麦拾音光束脉冲
  if (SPEC.fx === 'mic_beam') {
    const showBeam = smoothstep(0.18, 0.45, p);
    for (const mb of micBeams) {
      mb.mesh.material.opacity = showBeam * (0.28 + 0.28 * Math.sin(sec * 5.2 + mb.idx));
      mb.mesh.scale.set(1, 0.85 + 0.25 * Math.sin(sec * 4.0 + mb.idx), 1);
    }
  }

  // 头梁均衡受力光弧
  if (SPEC.fx === 'ergo_stress') {
    const glow = smoothstep(0.10, 0.35, p);
    for (const sa of stressArcs) {
      sa.mesh.material.opacity = glow * (0.40 + 0.32 * Math.sin(sec * 3.8 + sa.layer * 1.2));
    }
  }

  // USB-C 快充能量流沿右耳罩上升注入
  if (SPEC.fx === 'fast_charge') {
    for (const cp of chargeParticles) {
      const u = (cp.offset + sec * 0.52) % 1;
      const angle = u * Math.PI * 2.2;
      const y = lerp(0.08, 1.35, u);
      const rx = lerp(0.86, 0.92, u) + Math.cos(angle) * (0.10 + 0.14 * u);
      const rz = 0.04 + Math.sin(angle) * (0.10 + 0.24 * u);
      cp.mesh.position.set(rx, y, rz);
      cp.mesh.material.opacity = Math.sin(u * Math.PI) * 0.92;
      cp.mesh.scale.setScalar(0.75 + 0.55 * Math.sin(u * Math.PI));
    }
  }

  // 通用声波环
  for (const gw of genericWaveMeshes) {
    const t = sec - gw.wave.delay - (gw.idx * gw.wave.periodSec / Math.max(1, gw.wave.count));
    if (t < 0) { gw.mesh.material.opacity = 0; continue; }
    const wp = (t % gw.wave.periodSec) / gw.wave.periodSec;
    const scale = 0.35 + wp * (gw.wave.maxRadius / 0.4);
    gw.mesh.scale.setScalar(scale);
    gw.mesh.material.opacity = (1 - wp) * 0.55;
  }

  // 微尘漂浮
  dustPoints.rotation.y = sec * 0.04;
  dustPoints.position.y = Math.sin(sec * 0.5) * 0.08;

  // 电影级极简空间标注淡入淡出
  const hud = document.getElementById('cinHud');
  if (hud) {
    const fadeIn = smoothstep(0.06, 0.22, p);
    const fadeOut = 1 - smoothstep(0.88, 0.99, p);
    const op = fadeIn * fadeOut;
    hud.style.opacity = op.toFixed(3);
    hud.style.transform = 'translateY(' + ((1 - fadeIn) * 18).toFixed(1) + 'px)';
    const rule = document.getElementById('hudRule');
    if (rule) rule.style.width = Math.round(130 * fadeIn) + 'px';
  }

  renderer.render(scene, camera);
}

window.__zaowuSeek = function (sec) { renderAt(sec); };
window.__zaowuSetProgress = function (p) { renderAt(clamp(Number(p) || 0, 0, 1) * DURATION); };
window.__setFrameTime = function (sec) { renderAt(sec); };
window.addEventListener('zaowu:seek', function (ev) {
  if (ev && ev.detail) renderAt(ev.detail.sec);
});

if (!__needsAsyncAsset) {
  renderAt(0);
  window.__ZAOWU_STAGE_READY = true;
}
</script>
</body>
</html>`;
}


function inferAssemblyFromContext(text = '') {
  const s = String(text || '');
  if (/耳机|头戴|耳罩|降噪|headphone|earcup|over[-\s]?ear/i.test(s)) return 'headphone';
  return '';
}

function extractHeadlineMetric(text = '') {
  const s = String(text || '');
  const m = /(?<![A-Za-z0-9])(\d+(?:\.\d+)?)\s*(dB|分贝|小时|h|克|g|牛|N|元|分钟|%|麦|麦克风)/i.exec(s);
  if (m) return `${m[1]} ${m[2]}`;
  const zhNum = /(五十二分贝|四十五小时|二百三十八克|一千六百九十九|四麦克风|三十八到四十二小时|五分钟)/.exec(s);
  if (zhNum) {
    const map = {
      '五十二分贝': '52 dB',
      '四十五小时': '45 h',
      '二百三十八克': '238 g',
      '一千六百九十九': '1699 元',
      '四麦克风': '4 MIC',
      '三十八到四十二小时': '38-42 h',
      '五分钟': '5 min',
    };
    return map[zhNum[1]] || '';
  }
  return '';
}

function buildFallbackStageSpecFromShot(shot = {}, index = 0, total = 6, projectContext = {}) {
  const txt = `${shot.shotType || ''} ${shot.title || ''} ${shot.visualBrief || ''} ${shot.visualPrompt || ''} ${shot.narration || ''}`;
  const ctxText = `${projectContext.productName || ''} ${projectContext.projectTitle || ''} ${txt}`;
  const assembly = inferAssemblyFromContext(ctxText);
  const existing = shot.stageSpec && typeof shot.stageSpec === 'object' ? shot.stageSpec : {};
  const dur = Math.max(2, Number(shot.durationSec) || 5);

  let mood = existing.mood || 'studio_dark';
  let fx = existing.fx || 'none';
  let explode = existing.explode || [0, 0];
  let eyebrow = 'PRODUCT FILM';

  if (/地铁|通勤|刹车|风噪|低频|降噪|分贝|报站/i.test(txt)) {
    mood = 'commute_night';
    fx = 'anc_field';
    eyebrow = 'ACOUSTIC ANC';
  } else if (/麦|通话|骨传导|会议|人声|拆解|动圈|结构|单元/i.test(txt)) {
    mood = 'tech_xray';
    fx = 'mic_beam';
    explode = [0.0, 0.88];
    eyebrow = 'INTERNAL ARCHITECTURE';
  } else if (/克|轻|头梁|耳罩|夹持|佩戴|记忆棉|舒适|重量/i.test(txt)) {
    mood = 'warm_lifestyle';
    fx = 'ergo_stress';
    eyebrow = 'ERGONOMIC DESIGN';
  } else if (/续航|快充|充电|小时|电量|电池/i.test(txt)) {
    mood = 'studio_dark';
    fx = 'fast_charge';
    eyebrow = 'POWER & FAST CHARGE';
  } else if (index === total - 1 || /价格|首销|元|详情|页面|立即|决定/i.test(txt)) {
    mood = 'studio_dark';
    fx = 'hero_halo';
    eyebrow = String(projectContext.productName || 'FLAGSHIP EDITION').toUpperCase().slice(0, 28);
  }

  // 每镜不同电影运镜曲线（远推近、侧环绕、微距仰拍、顶部滑轨、爆炸横移、旗舰拉远），彻底消除重复感
  const presets = [
    { keyframes: [{ t: 0, distance: 5.4, height: 1.9, orbitDeg: -38, fov: 36, target: [0, 1.28, 0] }, { t: dur, distance: 3.9, height: 1.55, orbitDeg: -10, fov: 32, target: [0, 1.24, 0] }], spinDeg: 26, align: 'left' },
    { keyframes: [{ t: 0, distance: 3.6, height: 1.35, orbitDeg: 18, fov: 30, target: [0, 1.08, 0] }, { t: dur, distance: 2.85, height: 1.48, orbitDeg: 48, fov: 28, target: [0, 1.12, 0] }], spinDeg: -18, align: 'right' },
    { keyframes: [{ t: 0, distance: 4.5, height: 1.15, orbitDeg: -52, fov: 33, target: [0, 1.22, 0] }, { t: dur, distance: 3.55, height: 1.65, orbitDeg: -16, fov: 31, target: [0, 1.26, 0] }], spinDeg: 22, align: 'left' },
    { keyframes: [{ t: 0, distance: 4.7, height: 1.58, orbitDeg: 20, fov: 32, target: [0, 1.08, 0] }, { t: dur, distance: 4.1, height: 1.42, orbitDeg: 52, fov: 31, target: [0, 1.06, 0] }], spinDeg: -14, align: 'right' },
    { keyframes: [{ t: 0, distance: 3.4, height: 2.45, orbitDeg: -26, fov: 30, target: [0, 1.55, 0] }, { t: dur, distance: 3.1, height: 2.05, orbitDeg: 16, fov: 29, target: [0, 1.40, 0] }], spinDeg: 20, align: 'left' },
    { keyframes: [{ t: 0, distance: 3.3, height: 0.95, orbitDeg: 55, fov: 30, target: [0.35, 0.96, 0] }, { t: dur, distance: 3.85, height: 1.38, orbitDeg: 14, fov: 32, target: [0, 1.22, 0] }], spinDeg: -20, align: 'right' },
    { keyframes: [{ t: 0, distance: 3.7, height: 1.42, orbitDeg: -22, fov: 32, target: [0, 1.28, 0] }, { t: dur, distance: 4.45, height: 1.58, orbitDeg: 18, fov: 34, target: [0, 1.26, 0] }], spinDeg: 34, align: 'right' },
  ];
  const camPreset = presets[index % presets.length];
  const metric = extractHeadlineMetric(txt);
  const cleanTitle = String(shot.shotType && !/^[a-z0-9_-]+$/i.test(shot.shotType) ? shot.shotType : (shot.narration || '').split(/[，。！？；]/)[0] || '').slice(0, 18);
  const cleanDetail = String(shot.narration || '').slice(0, 38);

  return {
    ...existing,
    assembly: existing.assembly || assembly,
    mood,
    fx,
    explode: Array.isArray(existing.explode) ? existing.explode : explode,
    spinDeg: existing.spinDeg !== undefined ? existing.spinDeg : camPreset.spinDeg,
    camera: (existing.camera && Array.isArray(existing.camera.keyframes) && existing.camera.keyframes.length >= 2)
      ? existing.camera
      : { distance: camPreset.keyframes[0].distance, height: camPreset.keyframes[0].height, orbitDeg: camPreset.keyframes[0].orbitDeg, fov: 32, target: [0, 1.26, 0], keyframes: camPreset.keyframes },
    callout: existing.callout || (metric || cleanTitle ? { eyebrow, metric, title: cleanTitle, detail: cleanDetail, align: camPreset.align } : null),
  };
}

/**
 * 列出所有三点布光预设（供 Agent / MCP 3D 导演台使用）。
 */
function listLightingPresets() {
  return Object.values(LIGHTING_PRESETS).map((p) => ({ id: p.id, label: p.label, exposure: p.exposure }));
}

/**
 * 列出所有相机运镜预设（供 Agent / MCP 3D 导演台使用）。
 */
function listCameraPresets() {
  return Object.entries(CAMERA_PRESETS).map(([id, p]) => ({ id, label: p.label, start: p.start, end: p.end }));
}

/**
 * 校验并探测本地 .glb / .gltf 模型资产元数据。
 */
function inspectModelAsset(modelPath = '') {
  const clean = String(modelPath || '').trim();
  if (!clean) return { ok: false, exists: false, error: '未指定模型路径' };
  const resolved = path.resolve(clean);
  const ext = path.extname(resolved).toLowerCase();
  if (!['.glb', '.gltf'].includes(ext)) {
    return { ok: false, exists: fs.existsSync(resolved), ext, error: '仅支持 .glb 或 .gltf 格式的 3D 资产' };
  }
  if (!fs.existsSync(resolved)) {
    return { ok: false, exists: false, path: resolved, ext, error: '模型文件不存在' };
  }
  const stat = fs.statSync(resolved);
  return { ok: true, exists: true, path: resolved, ext, sizeBytes: stat.size };
}

/**
 * 面向 Agent / MCP 的 3D 导演台 spec 构建函数：
 * 支持任意本地 .glb/.gltf 产品模型、三点布光预设、相机运镜关键帧与兼容预设耳机模型。
 */
function createStageDirectorSpec({
  modelPath = '',
  assembly = '',
  lightingPreset = 'studio_three_point',
  cameraPreset = 'hero_orbit',
  durationSec = 5,
  spinDeg = 24,
  modelScale = 1,
  mood = 'studio_dark',
  callout = null,
  keyframes = null,
  primitives = [],
} = {}) {
  const dur = clampNum(durationSec, 0.5, 120, 5);
  const camPresetObj = CAMERA_PRESETS[cameraPreset] || CAMERA_PRESETS.hero_orbit;
  const resolvedKeyframes = Array.isArray(keyframes) && keyframes.length > 0
    ? keyframes
    : [
      { t: 0, ...camPresetObj.start, target: [0, 1.15, 0] },
      { t: dur, ...camPresetObj.end, target: [0, 1.15, 0] },
    ];
  return normalizeStageSpec({
    modelPath,
    assembly: modelPath ? '' : assembly,
    lightingPreset,
    mood,
    spinDeg,
    modelScale,
    camera: {
      distance: resolvedKeyframes[0].distance,
      height: resolvedKeyframes[0].height,
      orbitDeg: resolvedKeyframes[0].orbitDeg,
      fov: resolvedKeyframes[0].fov || 34,
      target: resolvedKeyframes[0].target || [0, 1.15, 0],
      keyframes: resolvedKeyframes,
    },
    primitives,
    callout,
  });
}

/**
 * 面向 Agent / MCP 的 3D 资产渲染入口：
 * 生成安全离线 HTML（无 webSecurity 降级）并返回完整渲染参数。
 */
function renderProductAsset3d(options = {}) {
  const spec = createStageDirectorSpec(options);
  const durationSec = clampNum(options.durationSec, 0.5, 120, 5);
  const width = Math.round(clampNum(options.width, 320, 3840, 1920));
  const height = Math.round(clampNum(options.height, 240, 2160, 1080));
  const html = buildStageSceneHtml(spec, { durationSec, width, height });
  return {
    ok: true,
    spec,
    html,
    durationSec,
    width,
    height,
    lightingPreset: spec.lightingPreset,
    modelPath: spec.modelPath,
    assetInfo: spec.modelPath ? inspectModelAsset(spec.modelPath) : null,
  };
}

module.exports = {
  LIGHTING_PRESETS,
  CAMERA_PRESETS,
  normalizeStageSpec,
  buildStageSceneHtml,
  buildFallbackStageSpecFromShot,
  listLightingPresets,
  listCameraPresets,
  inspectModelAsset,
  createStageDirectorSpec,
  renderProductAsset3d,
};
