import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { STAGE3D_ITEM_COLORS, STAGE3D_THREE_COLORS, resolveStageItemColor } from '../styles/theme-tokens.js';
import { usePresence } from '../hooks/usePresence.js';
import { useI18n } from '../hooks/useI18n.js';
import { ZwIcon } from './Icons.jsx';
import { ZwSelect, ZwMenu } from './ui/index.js';

export const POSE_PRESETS = {
  stand_talk: { label: '站立交谈', labelKey: 'stage3d.pose.standTalk', torsoY: 0.92, torsoRotX: 0, lArmZ: 0.25, rArmZ: -0.45, lArmX: 0, rArmX: 0, lLegX: 0, rLegX: 0, headRotY: 0, headRotX: 0 },
  sit_listen: { label: '坐姿倾听', labelKey: 'stage3d.pose.sitListen', torsoY: 0.62, torsoRotX: 0.08, lArmZ: 0.15, rArmZ: -0.15, lArmX: -0.25, rArmX: -0.25, lLegX: -1.15, rLegX: -1.15, headRotY: 0, headRotX: 0.05 },
  phone_check: { label: '低头看手机', labelKey: 'stage3d.pose.phoneCheck', torsoY: 0.9, torsoRotX: 0.18, lArmZ: 0.4, rArmZ: -1.05, lArmX: -0.5, rArmX: -0.7, lLegX: 0, rLegX: 0, headRotY: 0, headRotX: 0.35 },
  point_front: { label: '抬手指向前方', labelKey: 'stage3d.pose.pointFront', torsoY: 0.92, torsoRotX: -0.05, lArmZ: 0.18, rArmZ: -0.35, lArmX: 0, rArmX: -1.35, lLegX: 0.1, rLegX: -0.1, headRotY: 0, headRotX: 0 },
  walk_step: { label: '迈步向前', labelKey: 'stage3d.pose.walkStep', torsoY: 0.92, torsoRotX: 0.12, lArmZ: 0.25, rArmZ: -0.25, lArmX: 0.48, rArmX: -0.48, lLegX: -0.42, rLegX: 0.42, headRotY: 0, headRotX: 0 },
  look_back: { label: '转身回眸', labelKey: 'stage3d.pose.lookBack', torsoY: 0.92, torsoRotX: 0, lArmZ: 0.2, rArmZ: -0.25, lArmX: 0, rArmX: 0, lLegX: 0.1, rLegX: -0.1, headRotY: 0.85, headRotX: 0 },
};

export const ITEM_CATALOG = [
  { kind: 'human', label: '人物角色', labelKey: 'stage3d.item.human', colorToken: STAGE3D_ITEM_COLORS.human.token, defaultColor: STAGE3D_ITEM_COLORS.human.hex, defaultY: 0 },
  { kind: 'desk', label: '长方桌', labelKey: 'stage3d.item.desk', colorToken: STAGE3D_ITEM_COLORS.desk.token, defaultColor: STAGE3D_ITEM_COLORS.desk.hex, defaultY: 0 },
  { kind: 'round_table', label: '小圆桌', labelKey: 'stage3d.item.roundTable', colorToken: STAGE3D_ITEM_COLORS.round_table.token, defaultColor: STAGE3D_ITEM_COLORS.round_table.hex, defaultY: 0 },
  { kind: 'chair', label: '座椅', labelKey: 'stage3d.item.chair', colorToken: STAGE3D_ITEM_COLORS.chair.token, defaultColor: STAGE3D_ITEM_COLORS.chair.hex, defaultY: 0 },
  { kind: 'sofa', label: '双人沙发', labelKey: 'stage3d.item.sofa', colorToken: STAGE3D_ITEM_COLORS.sofa.token, defaultColor: STAGE3D_ITEM_COLORS.sofa.hex, defaultY: 0 },
  { kind: 'phone', label: '智能手机', labelKey: 'stage3d.item.phone', colorToken: STAGE3D_ITEM_COLORS.phone.token, defaultColor: STAGE3D_ITEM_COLORS.phone.hex, defaultY: 0.74 },
  { kind: 'cup', label: '水杯/保温杯', labelKey: 'stage3d.item.cup', colorToken: STAGE3D_ITEM_COLORS.cup.token, defaultColor: STAGE3D_ITEM_COLORS.cup.hex, defaultY: 0.74 },
  { kind: 'box', label: '产品礼盒', labelKey: 'stage3d.item.box', colorToken: STAGE3D_ITEM_COLORS.box.token, defaultColor: STAGE3D_ITEM_COLORS.box.hex, defaultY: 0.74 },
  { kind: 'lamp', label: '立式灯柱', labelKey: 'stage3d.item.lamp', colorToken: STAGE3D_ITEM_COLORS.lamp.token, defaultColor: STAGE3D_ITEM_COLORS.lamp.hex, defaultY: 0 },
  { kind: 'window', label: '背景窗墙', labelKey: 'stage3d.item.window', colorToken: STAGE3D_ITEM_COLORS.window.token, defaultColor: STAGE3D_ITEM_COLORS.window.hex, defaultY: 0 },
];

const DEFAULT_SCENE_ITEMS = [
  { id: 'obj_hero_1', kind: 'human', label: '主角人物', labelKey: 'stage3d.item.hero', x: 0, y: 0, z: -0.35, rotY: 0, scale: 1, colorToken: STAGE3D_ITEM_COLORS.human.token, color: STAGE3D_ITEM_COLORS.human.hex, poseKey: 'stand_talk', poseJoints: POSE_PRESETS.stand_talk },
  { id: 'obj_desk_1', kind: 'desk', label: '长方桌', labelKey: 'stage3d.item.desk', x: 0, y: 0, z: 0.65, rotY: 0, scale: 1, colorToken: STAGE3D_ITEM_COLORS.desk.token, color: STAGE3D_ITEM_COLORS.desk.hex },
  { id: 'obj_cup_1', kind: 'cup', label: '水杯道具', labelKey: 'stage3d.item.cupProp', x: 0.28, y: 0.74, z: 0.65, rotY: 0, scale: 1, colorToken: STAGE3D_ITEM_COLORS.cup.token, color: STAGE3D_ITEM_COLORS.cup.hex },
];

const DEFAULT_KEYFRAMES = [
  { t: 0, label: '起点机位', labelKey: 'stage3d.keyframe.start', theta: 0.42, phi: 1.24, radius: 4.1, targetX: 0, targetY: 0.9, targetZ: 0.1, focalMm: 35 },
  { t: 1, label: '终点机位', labelKey: 'stage3d.keyframe.end', theta: -0.25, phi: 1.15, radius: 2.8, targetX: 0, targetY: 1.0, targetZ: -0.1, focalMm: 50 },
];

function focalToFov(mm) {
  const f = Number(mm) || 35;
  return Math.max(18, Math.min(76, 2 * (180 / Math.PI) * Math.atan(24 / (2 * f))));
}

function createHumanMesh(item) {
  const root = new THREE.Group();
  const matBody = new THREE.MeshStandardMaterial({ color: resolveStageItemColor({ ...item, kind: 'human' }), roughness: 0.45, metalness: 0.1 });
  const matHead = new THREE.MeshStandardMaterial({ color: STAGE3D_THREE_COLORS.headHex, roughness: 0.35 });
  const matEye = new THREE.MeshStandardMaterial({ color: STAGE3D_THREE_COLORS.eyeHex, emissive: STAGE3D_THREE_COLORS.eyeEmissiveHex, emissiveIntensity: 0.4 });
  const basePose = POSE_PRESETS[item.poseKey] || POSE_PRESETS.stand_talk;
  const p = { ...basePose, ...(item.poseJoints || {}) };

  const pelvis = new THREE.Group();
  pelvis.position.y = p.torsoY ?? 0.92;
  pelvis.rotation.x = p.torsoRotX ?? 0;
  root.add(pelvis);

  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.56, 0.22), matBody);
  torso.position.y = 0.28;
  torso.castShadow = true;
  pelvis.add(torso);

  const headGroup = new THREE.Group();
  headGroup.position.y = 0.72;
  headGroup.rotation.y = p.headRotY || 0;
  headGroup.rotation.x = p.headRotX || 0;
  pelvis.add(headGroup);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.16, 20, 20), matHead);
  head.castShadow = true;
  headGroup.add(head);
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.055, 0.06), matEye);
  visor.position.set(0, 0.02, 0.14);
  headGroup.add(visor);

  const armGeo = new THREE.CylinderGeometry(0.055, 0.05, 0.48, 12);
  armGeo.translate(0, -0.22, 0);
  const leftArm = new THREE.Mesh(armGeo, matBody);
  leftArm.position.set(-0.27, 0.52, 0);
  leftArm.rotation.z = p.lArmZ || 0.22;
  leftArm.rotation.x = p.lArmX || 0;
  leftArm.castShadow = true;
  pelvis.add(leftArm);

  const rightArm = new THREE.Mesh(armGeo, matBody);
  rightArm.position.set(0.27, 0.52, 0);
  rightArm.rotation.z = p.rArmZ || -0.22;
  rightArm.rotation.x = p.rArmX || 0;
  rightArm.castShadow = true;
  pelvis.add(rightArm);

  const legGeo = new THREE.CylinderGeometry(0.068, 0.058, 0.76, 12);
  legGeo.translate(0, -0.38, 0);
  const leftLeg = new THREE.Mesh(legGeo, matBody);
  leftLeg.position.set(-0.11, 0, 0);
  leftLeg.rotation.x = p.lLegX || 0;
  leftLeg.castShadow = true;
  pelvis.add(leftLeg);

  const rightLeg = new THREE.Mesh(legGeo, matBody);
  rightLeg.position.set(0.11, 0, 0);
  rightLeg.rotation.x = p.rLegX || 0;
  rightLeg.castShadow = true;
  pelvis.add(rightLeg);

  return root;
}

function createPropMesh(item) {
  const mat = new THREE.MeshStandardMaterial({ color: resolveStageItemColor(item), roughness: 0.55, metalness: 0.15 });
  const grp = new THREE.Group();

  if (item.kind === 'desk') {
    const top = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.08, 0.72), mat);
    top.position.y = 0.72;
    top.castShadow = true;
    top.receiveShadow = true;
    grp.add(top);
    const legGeo = new THREE.BoxGeometry(0.06, 0.7, 0.06);
    [[-0.64, -0.3], [0.64, -0.3], [-0.64, 0.3], [0.64, 0.3]].forEach(([lx, lz]) => {
      const leg = new THREE.Mesh(legGeo, mat);
      leg.position.set(lx, 0.35, lz);
      leg.castShadow = true;
      grp.add(leg);
    });
  } else if (item.kind === 'round_table') {
    const top = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.06, 24), mat);
    top.position.y = 0.72;
    top.castShadow = true;
    grp.add(top);
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.08, 0.7, 16), mat);
    col.position.y = 0.35;
    grp.add(col);
  } else if (item.kind === 'chair') {
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.06, 0.46), mat);
    seat.position.y = 0.44;
    seat.castShadow = true;
    grp.add(seat);
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.46, 0.06), mat);
    back.position.set(0, 0.7, -0.2);
    back.castShadow = true;
    grp.add(back);
    const legGeo = new THREE.BoxGeometry(0.05, 0.44, 0.05);
    [[-0.18, -0.18], [0.18, -0.18], [-0.18, 0.18], [0.18, 0.18]].forEach(([lx, lz]) => {
      const leg = new THREE.Mesh(legGeo, mat);
      leg.position.set(lx, 0.22, lz);
      grp.add(leg);
    });
  } else if (item.kind === 'sofa') {
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.36, 0.75), mat);
    base.position.y = 0.18;
    base.castShadow = true;
    grp.add(base);
    const back = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.55, 0.16), mat);
    back.position.set(0, 0.55, -0.3);
    grp.add(back);
  } else if (item.kind === 'phone') {
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.21, 0.02), new THREE.MeshStandardMaterial({ color: resolveStageItemColor(item), emissive: STAGE3D_THREE_COLORS.phoneEmissiveHex, emissiveIntensity: 0.45 }));
    body.position.y = 0.11;
    body.castShadow = true;
    grp.add(body);
  } else if (item.kind === 'cup') {
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.05, 0.17, 16), mat);
    cup.position.y = 0.085;
    cup.castShadow = true;
    grp.add(cup);
  } else if (item.kind === 'box') {
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.22, 0.24), mat);
    box.position.y = 0.11;
    box.castShadow = true;
    grp.add(box);
  } else if (item.kind === 'lamp') {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.04, 1.75, 12), mat);
    pole.position.y = 0.875;
    grp.add(pole);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.14, 16, 16), new THREE.MeshStandardMaterial({ color: STAGE3D_THREE_COLORS.bulbHex, emissive: STAGE3D_THREE_COLORS.bulbEmissiveHex, emissiveIntensity: 0.85 }));
    bulb.position.y = 1.8;
    grp.add(bulb);
  } else if (item.kind === 'window') {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.2, 0.12), mat);
    wall.position.y = 1.1;
    wall.receiveShadow = true;
    grp.add(wall);
  }
  return grp;
}

function interpolateKeyframes(kfs, tRatio) {
  const list = Array.isArray(kfs) && kfs.length > 0 ? [...kfs].sort((a, b) => a.t - b.t) : DEFAULT_KEYFRAMES;
  if (list.length === 1 || tRatio <= list[0].t) return list[0];
  const last = list[list.length - 1];
  if (tRatio >= last.t) return last;

  for (let i = 0; i < list.length - 1; i++) {
    const a = list[i];
    const b = list[i + 1];
    if (tRatio >= a.t && tRatio <= b.t) {
      const span = Math.max(0.0001, b.t - a.t);
      const u = (tRatio - a.t) / span;
      const s = u * u * (3 - 2 * u); // 平滑 S 曲线插值
      return {
        t: tRatio,
        theta: a.theta + (b.theta - a.theta) * s,
        phi: a.phi + (b.phi - a.phi) * s,
        radius: a.radius + (b.radius - a.radius) * s,
        targetX: (a.targetX || 0) + ((b.targetX || 0) - (a.targetX || 0)) * s,
        targetY: (a.targetY ?? 0.9) + ((b.targetY ?? 0.9) - (a.targetY ?? 0.9)) * s,
        targetZ: (a.targetZ || 0) + ((b.targetZ || 0) - (a.targetZ || 0)) * s,
        focalMm: Math.round((a.focalMm || 35) + ((b.focalMm || 35) - (a.focalMm || 35)) * s),
      };
    }
  }
  return list[0];
}

function camPoseToWorldXZ(kp) {
  const r = kp.radius || 3.8;
  const sinPhi = Math.sin(kp.phi || 1.2);
  return {
    cx: (kp.targetX || 0) + r * sinPhi * Math.sin(kp.theta || 0),
    cz: (kp.targetZ || 0) + r * sinPhi * Math.cos(kp.theta || 0),
    cy: (kp.targetY ?? 0.9) + r * Math.cos(kp.phi || 1.2),
  };
}

function worldXZToOrbitPose(cx, cz, targetX = 0, targetZ = 0, radiusFallback = 3.8, curPhi = 1.22, focalMm = 35) {
  const dx = cx - targetX;
  const dz = cz - targetZ;
  const horiz = Math.hypot(dx, dz);
  const sinPhi = Math.max(0.2, Math.sin(curPhi));
  const radius = Math.max(1.4, Math.min(9.5, horiz / sinPhi));
  const theta = Math.atan2(dx, dz);
  return { theta, phi: curPhi, radius, targetX, targetY: 0.9, targetZ, focalMm };
}

const DISPOSABLE_TEXTURE_KEYS = [
  'map', 'alphaMap', 'aoMap', 'bumpMap', 'displacementMap',
  'emissiveMap', 'envMap', 'lightMap', 'metalnessMap', 'normalMap',
  'roughnessMap', 'specularMap', 'clearcoatMap', 'clearcoatNormalMap',
  'clearcoatRoughnessMap', 'sheenColorMap', 'sheenRoughnessMap',
];

function disposeMaterial(mat) {
  if (!mat) return;
  for (const key of DISPOSABLE_TEXTURE_KEYS) {
    const tex = mat[key];
    if (tex && typeof tex.dispose === 'function') {
      tex.dispose();
    }
  }
  if (typeof mat.dispose === 'function') {
    mat.dispose();
  }
}

/** 递归释放 Three.js 对象下的全部几何体、材质与纹理贴图，避免 WebGL 显存泄漏。 */
function disposeObject3D(root, { keepShared = false } = {}) {
  if (!root || typeof root.traverse !== 'function') return;
  const disposedGeos = new Set();
  const disposedMats = new Set();
  root.traverse((obj) => {
    if (obj.geometry && !keepShared && !disposedGeos.has(obj.geometry)) {
      disposedGeos.add(obj.geometry);
      obj.geometry.dispose?.();
    }
    if (obj.material && !keepShared) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m && !disposedMats.has(m)) {
          disposedMats.add(m);
          disposeMaterial(m);
        }
      }
    }
  });
}

function normalizeImportedModelRoot(object3d) {
  const box = new THREE.Box3().setFromObject(object3d);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  const maxDim = Math.max(size.x, size.y, size.z, 0.001);
  const scaleFactor = 1.35 / maxDim;
  const wrapper = new THREE.Group();
  object3d.scale.multiplyScalar(scaleFactor);
  object3d.position.set(-center.x * scaleFactor, -box.min.y * scaleFactor, -center.z * scaleFactor);
  object3d.traverse((ch) => {
    if (ch.isMesh) {
      ch.castShadow = true;
      ch.receiveShadow = true;
    }
  });
  wrapper.add(object3d);
  return wrapper;
}

/** 无限画布中的精简 3D 卡片预览 */
export function Stage3DViewport({ data, mediaSrc, onOpenEditor }) {
  const { t } = useI18n(data?.uiLanguage || 'zh-CN');
  return (
    <div
      className="mac-lib-3d-box nodrag"
      onClick={(e) => {
        e.stopPropagation();
        onOpenEditor?.();
      }}
      title={t('stage3d.openFullscreenTitle')}
    >
      {mediaSrc ? (
        <img src={mediaSrc} alt={t('stage3d.cameraFraming')} className="mac-3d-snapshot-img" />
      ) : (
        <div className="mac-3d-empty-preview">
          <div className="mac-3d-mini-stage">
            <div className="mac-3d-mini-head" />
            <div className="mac-3d-mini-body" />
          </div>
          <div style={{ fontSize: 'var(--fs-12)', fontWeight: 500, color: 'var(--d3-ink)' }}>
            {t('stage3d.dualViewStage')}
          </div>
          <div style={{ fontSize: 'var(--fs-11)', color: 'var(--d3-muted)' }}>
            {t('stage3d.dualViewSub')}
          </div>
        </div>
      )}
      <div className="mac-lib-float-pill">
        <span>{data?.shotType || t('stage3d.mediumCloseUp')} · <span className="zw-num">{data?.focalMm || 35}mm</span></span>
      </div>
      {data?.previsMp4Path && (
        <div className="mac-lib-float-pill" style={{ left: 'auto', right: 8, background: 'var(--d3-pill-ok)' }}>
          <span>{t('stage3d.includesMotionMp4')}</span>
        </div>
      )}
      <span className="mac-3d-open-cta">
        <ZwIcon name="box" size={12} />
        <span>{mediaSrc ? t('stage3d.reframe') : t('stage3d.openStage')}</span>
      </span>
    </div>
  );
}

/** 2D 俯视平面图与手绘运镜路径组件（对标 Shot Designer & FrameForge） */
function Floorplan2D({
  items,
  selectedId,
  keyframes,
  timelineRatio,
  toolMode, // 'select' | 'draw_path'
  onSelectItem,
  onMoveItem,
  onMoveCameraTarget,
  onCommitDrawnPath,
  t,
}) {
  const svgRef = useRef(null);
  const [draggingId, setDraggingId] = useState('');
  const [drawingPts, setDrawingPts] = useState([]);

  const SIZE = 320;
  const WORLD_RADIUS = 6.5; // [-6.5m, +6.5m]
  const toPx = (wx, wz) => ({
    px: ((wx + WORLD_RADIUS) / (WORLD_RADIUS * 2)) * SIZE,
    py: ((wz + WORLD_RADIUS) / (WORLD_RADIUS * 2)) * SIZE,
  });
  const toWorld = (clientX, clientY) => {
    const r = svgRef.current.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    const ny = Math.max(0, Math.min(1, (clientY - r.top) / r.height));
    return {
      wx: Number(((nx * 2 - 1) * WORLD_RADIUS).toFixed(2)),
      wz: Number(((ny * 2 - 1) * WORLD_RADIUS).toFixed(2)),
    };
  };

  const curPose = interpolateKeyframes(keyframes, timelineRatio);
  const camWorld = camPoseToWorldXZ(curPose);
  const camPx = toPx(camWorld.cx, camWorld.cz);
  const tgtPx = toPx(curPose.targetX || 0, curPose.targetZ || 0);

  // 计算视野扇形锥三角顶点
  const angle = Math.atan2(tgtPx.py - camPx.py, tgtPx.px - camPx.px);
  const halfFov = ((focalToFov(curPose.focalMm) / 2) * Math.PI) / 180;
  const coneLen = 115;
  const p1x = camPx.px + coneLen * Math.cos(angle - halfFov);
  const p1y = camPx.py + coneLen * Math.sin(angle - halfFov);
  const p2x = camPx.px + coneLen * Math.cos(angle + halfFov);
  const p2y = camPx.py + coneLen * Math.sin(angle + halfFov);

  // 绘制关键帧曲线连线
  const pathPoints = useMemo(() => {
    const pts = [];
    for (let s = 0; s <= 16; s++) {
      const kp = interpolateKeyframes(keyframes, s / 16);
      const cw = camPoseToWorldXZ(kp);
      const p = toPx(cw.cx, cw.cz);
      pts.push(`${p.px.toFixed(1)},${p.py.toFixed(1)}`);
    }
    return pts.join(' ');
  }, [keyframes]);

  // 防重叠俯视图标签坐标布局：文字不随图标旋转，相邻物体自动错开上下左右象限
  const labelLayouts = useMemo(() => {
    const PADDING = 14;
    const CHAR_W = 8.5;
    const BOX_H = 12;
    const placedBoxes = [];
    const itemPts = items.map((it) => ({
      id: it.id,
      ...toPx(it.x || 0, it.z || 0),
    }));

    const overlapsBox = (a, b) => !(
      a.x2 <= b.x1 || a.x1 >= b.x2 || a.y2 <= b.y1 || a.y1 >= b.y2
    );

    const CANDIDATES = [
      { dx: 0, dy: 19, anchor: 'middle' },
      { dx: 0, dy: -16, anchor: 'middle' },
      { dx: 16, dy: 12, anchor: 'start' },
      { dx: -16, dy: 12, anchor: 'end' },
      { dx: 16, dy: -11, anchor: 'start' },
      { dx: -16, dy: -11, anchor: 'end' },
      { dx: 0, dy: 30, anchor: 'middle' },
      { dx: 0, dy: -28, anchor: 'middle' },
      { dx: 24, dy: 24, anchor: 'start' },
      { dx: -24, dy: 24, anchor: 'end' },
      { dx: 24, dy: -22, anchor: 'start' },
      { dx: -24, dy: -22, anchor: 'end' },
      { dx: 0, dy: 42, anchor: 'middle' },
      { dx: 0, dy: -40, anchor: 'middle' },
    ];

    const result = new Map();
    items.forEach((it, idx) => {
      const pt = itemPts[idx];
      const text = String(it.label || it.kind).slice(0, 6);
      const boxW = Math.max(24, text.length * CHAR_W + 6);

      let best = null;
      let bestScore = Infinity;

      for (const cand of CANDIDATES) {
        let tx = pt.px + cand.dx;
        let ty = pt.py + cand.dy;
        let x1 = cand.anchor === 'middle'
          ? tx - boxW / 2
          : cand.anchor === 'start'
            ? tx
            : tx - boxW;
        if (x1 < PADDING) {
          const shift = PADDING - x1;
          x1 += shift;
          tx += shift;
        }
        if (x1 + boxW > SIZE - PADDING) {
          const shift = (x1 + boxW) - (SIZE - PADDING);
          x1 -= shift;
          tx -= shift;
        }
        ty = Math.max(PADDING + 8, Math.min(SIZE - 8, ty));
        const box = { x1, y1: ty - BOX_H + 2, x2: x1 + boxW, y2: ty + 2 };

        let score = Math.hypot(cand.dx, cand.dy) * 0.02;
        for (const pb of placedBoxes) {
          if (overlapsBox(box, pb)) score += 1000;
        }
        for (let j = 0; j < itemPts.length; j++) {
          if (j === idx) continue;
          const op = itemPts[j];
          const iconBox = { x1: op.px - 12, y1: op.py - 12, x2: op.px + 12, y2: op.py + 12 };
          if (overlapsBox(box, iconBox)) score += 400;
        }
        if (score < bestScore) {
          bestScore = score;
          best = {
            tx,
            ty,
            anchor: cand.anchor,
            box,
            dist: Math.hypot(tx - pt.px, ty - pt.py),
          };
        }
        if (score < 10) break;
      }

      if (best) {
        placedBoxes.push(best.box);
        result.set(it.id, best);
      }
    });
    return result;
  }, [items]);

  return (
    <div className="mac-2d-floorplan-wrap">
      <div className="mac-2d-head">
        <span className="zw-num">{t('stage3d.planTitle')}</span>
        <small>{toolMode === 'draw_path' ? t('stage3d.planHintDraw') : t('stage3d.planHintMove')}</small>
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        className={`mac-2d-svg ${toolMode === 'draw_path' ? 'is-draw' : ''}`}
        onPointerDown={(ev) => {
          if (ev.button !== 0) return;
          if (toolMode === 'draw_path') {
            ev.currentTarget.setPointerCapture?.(ev.pointerId);
            const pt = toWorld(ev.clientX, ev.clientY);
            setDrawingPts([pt]);
            return;
          }
          // 检查是否点中了物体或目标十字
          const pt = toWorld(ev.clientX, ev.clientY);
          const distTarget = Math.hypot(pt.wx - (curPose.targetX || 0), pt.wz - (curPose.targetZ || 0));
          if (distTarget < 0.65) {
            ev.currentTarget.setPointerCapture?.(ev.pointerId);
            setDraggingId('__cam_target__');
            return;
          }
          const hitItem = [...items].reverse().find((it) => Math.hypot((it.x || 0) - pt.wx, (it.z || 0) - pt.wz) < 0.72);
          if (hitItem) {
            ev.currentTarget.setPointerCapture?.(ev.pointerId);
            onSelectItem(hitItem.id);
            setDraggingId(hitItem.id);
          }
        }}
        onPointerMove={(ev) => {
          if (toolMode === 'draw_path' && drawingPts.length > 0) {
            const pt = toWorld(ev.clientX, ev.clientY);
            const last = drawingPts[drawingPts.length - 1];
            if (Math.hypot(pt.wx - last.wx, pt.wz - last.wz) >= 0.25) {
              setDrawingPts((prev) => [...prev, pt]);
            }
            return;
          }
          if (!draggingId) return;
          const pt = toWorld(ev.clientX, ev.clientY);
          if (draggingId === '__cam_target__') {
            onMoveCameraTarget(pt.wx, pt.wz);
          } else {
            onMoveItem(draggingId, pt.wx, pt.wz);
          }
        }}
        onPointerUp={(ev) => {
          ev.currentTarget.releasePointerCapture?.(ev.pointerId);
          if (toolMode === 'draw_path' && drawingPts.length >= 2) {
            onCommitDrawnPath(drawingPts);
          }
          setDrawingPts([]);
          setDraggingId('');
        }}
        onPointerCancel={() => {
          setDrawingPts([]);
          setDraggingId('');
        }}
      >
        {/* 网格底线 */}
        {Array.from({ length: 13 }).map((_, idx) => {
          const pos = ((idx + 1) / 14) * SIZE;
          const isCenter = idx === 6;
          return (
            <g key={idx}>
              <line x1={pos} y1={0} x2={pos} y2={SIZE} stroke={isCenter ? 'var(--d3-grid-center)' : 'var(--d3-grid-minor)'} strokeWidth={1} />
              <line x1={0} y1={pos} x2={SIZE} y2={pos} stroke={isCenter ? 'var(--d3-grid-center)' : 'var(--d3-grid-minor)'} strokeWidth={1} />
            </g>
          );
        })}

        {/* 机位 FOV 视野锥 */}
        <polygon
          points={`${camPx.px},${camPx.py} ${p1x},${p1y} ${p2x},${p2y}`}
          fill="var(--d3-cam-soft)"
          stroke="var(--d3-cam-stroke)"
          strokeWidth={1}
          strokeDasharray="3 3"
        />

        {/* 关键帧运镜轨迹 */}
        <polyline fill="none" stroke="var(--d3-cam)" strokeWidth={2.2} points={pathPoints} />
        {keyframes.map((kf, idx) => {
          const w = camPoseToWorldXZ(kf);
          const p = toPx(w.cx, w.cz);
          return (
            <g key={idx}>
              <circle cx={p.px} cy={p.py} r={5} fill="var(--d3-cam)" stroke="var(--d3-ink)" strokeWidth={1.2} />
              <text x={p.px + 7} y={p.py + 3} fontSize={9} fill="var(--d3-ink)">{idx === 0 ? 'A' : idx === keyframes.length - 1 ? 'B' : `K${idx + 1}`}</text>
            </g>
          );
        })}

        {/* 正在手绘的轨线 */}
        {drawingPts.length > 1 && (
          <polyline
            fill="none"
            stroke="var(--d3-cup)"
            strokeWidth={3}
            strokeLinecap="round"
            points={drawingPts.map((pt) => {
              const p = toPx(pt.wx, pt.wz);
              return `${p.px},${p.py}`;
            }).join(' ')}
          />
        )}

        {/* 场景物品与人物俯视图标 */}
        {items.map((it) => {
          const p = toPx(it.x || 0, it.z || 0);
          const isSel = it.id === selectedId;
          const isHuman = it.kind === 'human';
          const deg = ((it.rotY || 0) * 180) / Math.PI;
          const itemFill = resolveStageItemColor(it);
          const lbl = labelLayouts.get(it.id) || { tx: p.px, ty: p.py + 19, anchor: 'middle', dist: 19 };
          return (
            <g key={it.id}>
              {lbl.dist > 26 && (
                <line
                  x1={p.px}
                  y1={p.py}
                  x2={lbl.tx}
                  y2={lbl.ty - 4}
                  stroke="var(--d3-muted)"
                  strokeWidth={0.85}
                  strokeDasharray="2 2"
                  opacity={0.7}
                />
              )}
              <g transform={`translate(${p.px}, ${p.py}) rotate(${-deg})`}>
                {isHuman ? (
                  <>
                    <circle r={isSel ? 11 : 9} fill={itemFill} stroke={isSel ? 'var(--d3-ink)' : 'var(--d3-stroke-dark)'} strokeWidth={isSel ? 2.2 : 1.2} />
                    <polygon points="0,-14 -4,-7 4,-7" fill="var(--d3-ink)" />
                  </>
                ) : (
                  <rect
                    x={-11}
                    y={-7}
                    width={22}
                    height={14}
                    rx={3}
                    fill={itemFill}
                    stroke={isSel ? 'var(--d3-cam)' : 'var(--d3-stroke-dark)'}
                    strokeWidth={isSel ? 2 : 1}
                  />
                )}
              </g>
              <text
                x={lbl.tx}
                y={lbl.ty}
                textAnchor={lbl.anchor}
                fontSize={9}
                fill="var(--d3-ink)"
                stroke="var(--d3-panel-bg)"
                strokeWidth={3}
                paintOrder="stroke"
              >
                {String(it.labelKey ? t(it.labelKey) : (it.label || it.kind)).slice(0, 12)}
              </text>
            </g>
          );
        })}

        {/* 注视目标十字准星 */}
        <g transform={`translate(${tgtPx.px}, ${tgtPx.py})`}>
          <circle r={5} fill="none" stroke="var(--d3-target)" strokeWidth={1.6} />
          <line x1={-7} y1={0} x2={7} y2={0} stroke="var(--d3-target)" strokeWidth={1.3} />
          <line x1={0} y1={-7} x2={0} y2={7} stroke="var(--d3-target)" strokeWidth={1.3} />
        </g>

        {/* 当前时刻活跃机位图标 */}
        <g transform={`translate(${camPx.px}, ${camPx.py}) rotate(${(angle * 180) / Math.PI})`}>
          <rect x={-7} y={-5} width={12} height={10} rx={2} fill="var(--d3-cam)" stroke="var(--d3-ink)" strokeWidth={1.4} />
          <polygon points="5,0 11,-4 11,4" fill="var(--d3-cam)" />
        </g>
      </svg>
    </div>
  );
}

/**
 * 商业级双视图全屏 3D 导演工作台（对标 Shot Designer + FrameForge + Cine Tracer + Previs Pro）
 */
export function Stage3DModal({ open, data, onCaptureSnapshot, onClose }) {
  const { t } = useI18n(data?.uiLanguage || 'zh-CN');
  const canvasHostRef = useRef(null);
  const threeRef = useRef({
    renderer: null,
    scene: null,
    directorCam: null,
    observerCam: null,
    transformCtrl: null,
    itemMeshMap: new Map(),
    selectionRing: null,
    renderFrame: () => {},
  });

  const [sceneItems, setSceneItems] = useState(DEFAULT_SCENE_ITEMS);
  const [selectedId, setSelectedId] = useState('obj_hero_1');
  const [keyframes, setKeyframes] = useState(DEFAULT_KEYFRAMES);
  const [timelineRatio, setTimelineRatio] = useState(0);
  const [durationSec, setDurationSec] = useState(4);
  const [playing, setPlaying] = useState(false);
  const [toolMode2D, setToolMode2D] = useState('select'); // 'select' | 'draw_path'
  const [viewCameraMode, setViewCameraMode] = useState('director'); // 'director' | 'observer'
  const [gizmoMode, setGizmoMode] = useState('translate'); // 'translate' | 'rotate' | 'scale'
  const [cameraMove, setCameraMove] = useState('缓慢前推（Dolly In）');
  const [framing, setFraming] = useState('中近景 · 平视');
  const [focalMm, setFocalMm] = useState(35);
  const [exporting, setExporting] = useState(false);
  const [webglError, setWebglError] = useState(false);
  const [capturedShots, setCapturedShots] = useState([]);
  const [propMenuOpen, setPropMenuOpen] = useState(false);
  const sceneUndoRef = useRef([]);

  useEffect(() => {
    if (!open) return undefined;
    const onUndo = (e) => {
      if (!open) return;
      const target = e.target;
      const tag = target?.tagName || '';
      if (/^(?:INPUT|TEXTAREA|SELECT)$/i.test(tag) || target?.isContentEditable || target?.closest?.('[contenteditable="true"]')) {
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || String(e.key).toLowerCase() !== 'z') return;
      const prev = sceneUndoRef.current.pop();
      if (!prev) return;
      e.preventDefault();
      e.stopPropagation();
      setSceneItems(prev);
      setSelectedId((cur) => (prev.some((it) => it.id === cur) ? cur : (prev[0]?.id || '')));
    };
    window.addEventListener('keydown', onUndo, true);
    return () => window.removeEventListener('keydown', onUndo, true);
  }, [open]);

  const selectedItem = sceneItems.find((it) => it.id === selectedId) || null;
  const activeCamPose = useMemo(() => interpolateKeyframes(keyframes, timelineRatio), [keyframes, timelineRatio]);
  const externalModelCacheRef = useRef(new Map());
  const modalPresence = usePresence(Boolean(open), 170);
  const propMenuPresence = usePresence(Boolean(open && propMenuOpen), 160);
  const stageReady = Boolean(open && modalPresence.mounted);
  const timelineRatioRef = useRef(timelineRatio);
  timelineRatioRef.current = timelineRatio;

  // 键盘快捷键（D-09, D-13, D-01）
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test(e.target?.tagName || '')) return;
      const k = e.key.toLowerCase();
      if (e.key === 'Escape') {
        e.preventDefault();
        if (propMenuOpen) {
          setPropMenuOpen(false);
        } else {
          onClose?.();
        }
      } else if (k === 'w') {
        setGizmoMode('translate');
      } else if (k === 'e') {
        setGizmoMode('rotate');
      } else if (k === 'r') {
        setGizmoMode('scale');
      } else if (e.key === ' ') {
        e.preventDefault();
        setPlaying((p) => {
          if (!p && timelineRatioRef.current >= 0.99) {
            setTimelineRatio(0);
          }
          return !p;
        });
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        setSceneItems((prev) => {
          if (prev.length <= 1) return prev;
          sceneUndoRef.current.push(prev);
          if (sceneUndoRef.current.length > 50) sceneUndoRef.current.shift();
          const next = prev.filter((it) => it.id !== selectedId);
          setSelectedId(next[0]?.id || '');
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, selectedId, propMenuOpen, onClose]);

  // 同步外部数据
  useEffect(() => {
    if (!open) return;
    sceneUndoRef.current = [];
    setSceneItems(Array.isArray(data?.sceneItems) && data.sceneItems.length > 0 ? data.sceneItems : DEFAULT_SCENE_ITEMS);
    setKeyframes(Array.isArray(data?.keyframes) && data.keyframes.length >= 2 ? data.keyframes : DEFAULT_KEYFRAMES);
    setFocalMm(data?.focalMm || 35);
    setCameraMove(data?.cameraMove || '缓慢前推（Dolly In）');
    setFraming(data?.shotType || '中近景 · 平视');
    setDurationSec(Number(data?.durationSec) || 4);
    setTimelineRatio(0);
    setSelectedId('obj_hero_1');
    setPlaying(false);
  }, [open, data]);

  // 时间轴平滑播放循环
  useEffect(() => {
    if (!open || !playing) return undefined;
    let last = performance.now();
    let rafId = 0;
    const tick = (now) => {
      const dt = (now - last) / 1000;
      last = now;
      setTimelineRatio((prev) => {
        const next = prev + dt / Math.max(1, durationSec);
        if (next >= 1) {
          setPlaying(false);
          return 1;
        }
        return next;
      });
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [open, playing, durationSec]);

  // 初始化 Three.js 全屏工作台 + 官方 TransformControls 三轴手柄
  useEffect(() => {
    if (!stageReady || !canvasHostRef.current) return undefined;
    const container = canvasHostRef.current;
    const w = container.clientWidth || 960;
    const h = container.clientHeight || 600;

    let renderer = null;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      setWebglError(false);
    } catch {
      setWebglError(true);
      container.innerHTML = '';
      return undefined;
    }
    renderer.setSize(w, h, false);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0f17);
    scene.fog = new THREE.Fog(0x0b0f17, 9, 26);

    const directorCam = new THREE.PerspectiveCamera(focalToFov(focalMm), w / h, 0.1, 80);
    const observerCam = new THREE.PerspectiveCamera(50, w / h, 0.1, 100);
    observerCam.position.set(5.5, 5.0, 5.8);
    observerCam.lookAt(0, 0.7, 0);

    scene.add(new THREE.AmbientLight(0xffffff, 0.72));
    const keyLight = new THREE.DirectionalLight(0xfff7ed, 1.35);
    keyLight.position.set(4, 6.5, 4);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0x818cf8, 0.72);
    rimLight.position.set(-4.5, 3.2, -3.8);
    scene.add(rimLight);

    scene.add(new THREE.GridHelper(14, 28, 0x4f46e5, 0x1e293b));
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(24, 24),
      new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.9, metalness: 0.05 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.005;
    floor.receiveShadow = true;
    scene.add(floor);

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.5, 32),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.visible = false;
    scene.add(ring);

    // 导演相机可视辅助锥（全局视图下可见）
    const camHelper = new THREE.CameraHelper(directorCam);
    scene.add(camHelper);

    const transformCtrl = new TransformControls(directorCam, renderer.domElement);
    transformCtrl.setSize(0.85);
    scene.add(transformCtrl.getHelper());

    let gizmoDragging = false;
    const syncObjectTransform = () => {
      if (!gizmoDragging) return;
      const attached = transformCtrl.object;
      if (!attached || !attached.userData.rootItemId) return;
      const tid = attached.userData.rootItemId;
      const nx = Number(attached.position.x.toFixed(2));
      const ny = Number(attached.position.y.toFixed(2));
      const nz = Number(attached.position.z.toFixed(2));
      const nRotY = Number(attached.rotation.y.toFixed(2));
      const nScale = Number(Math.max(0.25, Math.min(4, attached.scale.x)).toFixed(2));
      ring.position.set(nx, 0.015, nz);
      setSceneItems((prev) => {
        let changed = false;
        const next = prev.map((it) => {
          if (it.id !== tid) return it;
          if (
            it.x === nx &&
            it.y === ny &&
            it.z === nz &&
            it.rotY === nRotY &&
            it.scale === nScale
          ) {
            return it;
          }
          changed = true;
          return { ...it, x: nx, y: ny, z: nz, rotY: nRotY, scale: nScale };
        });
        return changed ? next : prev;
      });
    };

    transformCtrl.addEventListener('objectChange', syncObjectTransform);
    transformCtrl.addEventListener('dragging-changed', (e) => {
      gizmoDragging = Boolean(e.value);
    });

    const renderFrame = (overrideCamPose = null, forceDirector = false) => {
      if (!threeRef.current.renderer || !threeRef.current.scene) return;
      const useDirector = forceDirector || threeRef.current.viewCameraMode === 'director';
      const kp = overrideCamPose || threeRef.current.activeCamPose;
      if (kp) {
        const wpos = camPoseToWorldXZ(kp);
        directorCam.fov = focalToFov(kp.focalMm || 35);
        directorCam.updateProjectionMatrix();
        directorCam.position.set(wpos.cx, wpos.cy, wpos.cz);
        directorCam.lookAt(kp.targetX || 0, kp.targetY ?? 0.9, kp.targetZ || 0);
      }
      camHelper.visible = !useDirector;
      camHelper.update();
      const activeCam = useDirector ? directorCam : observerCam;
      transformCtrl.camera = activeCam;
      renderer.render(scene, activeCam);
    };

    threeRef.current = {
      ...threeRef.current,
      renderer,
      scene,
      directorCam,
      observerCam,
      transformCtrl,
      selectionRing: ring,
      renderFrame,
      activeCamPose,
      viewCameraMode,
    };

    // 鼠标空白区旋转当前观察/导演机位，点选物体切换选中与 Gizmo 手柄
    const raycaster = new THREE.Raycaster();
    const pointerVec = new THREE.Vector2();
    const dom = renderer.domElement;
    let rotating = false;
    let lastMouse = { x: 0, y: 0 };

    const onDown = (ev) => {
      if (ev.button !== 0 || gizmoDragging || transformCtrl.axis) return;
      const r = dom.getBoundingClientRect();
      pointerVec.x = ((ev.clientX - r.left) / r.width) * 2 - 1;
      pointerVec.y = -((ev.clientY - r.top) / r.height) * 2 + 1;
      const activeCam = threeRef.current.viewCameraMode === 'director' ? directorCam : observerCam;
      raycaster.setFromCamera(pointerVec, activeCam);
      const targets = Array.from(threeRef.current.itemMeshMap.values());
      const hits = raycaster.intersectObjects(targets, true);
      if (hits.length > 0) {
        let obj = hits[0].object;
        while (obj && !obj.userData.rootItemId) obj = obj.parent;
        if (obj?.userData?.rootItemId) {
          setSelectedId(obj.userData.rootItemId);
          return;
        }
      }
      rotating = true;
      lastMouse = { x: ev.clientX, y: ev.clientY };
    };

    const onMove = (ev) => {
      if (!rotating || gizmoDragging) return;
      const dx = ev.clientX - lastMouse.x;
      const dy = ev.clientY - lastMouse.y;
      lastMouse = { x: ev.clientX, y: ev.clientY };
      if (threeRef.current.viewCameraMode === 'observer') {
        const offset = observerCam.position.clone().sub(new THREE.Vector3(0, 0.7, 0));
        const sph = new THREE.Spherical().setFromVector3(offset);
        sph.theta -= dx * 0.008;
        sph.phi = Math.max(0.2, Math.min(1.5, sph.phi - dy * 0.007));
        observerCam.position.setFromSpherical(sph).add(new THREE.Vector3(0, 0.7, 0));
        observerCam.lookAt(0, 0.7, 0);
        renderFrame();
      } else {
        // 调节当前时刻机位或起点机位
        setKeyframes((prev) => {
          const idx = timelineRatioRef.current >= 0.5 && prev.length > 1 ? prev.length - 1 : 0;
          return prev.map((k, ki) => (ki === idx ? {
            ...k,
            theta: Number((k.theta - dx * 0.008).toFixed(3)),
            phi: Number(Math.max(0.25, Math.min(2.1, k.phi - dy * 0.007)).toFixed(3)),
          } : k));
        });
      }
    };

    const onUp = () => { rotating = false; };
    const onWheel = (ev) => {
      ev.preventDefault();
      if (threeRef.current.viewCameraMode === 'observer') {
        observerCam.position.multiplyScalar(1 + ev.deltaY * 0.0008);
        renderFrame();
      } else {
        setKeyframes((prev) => {
          const idx = timelineRatioRef.current >= 0.5 && prev.length > 1 ? prev.length - 1 : 0;
          return prev.map((k, ki) => (ki === idx ? {
            ...k,
            radius: Number(Math.max(1.5, Math.min(9.5, k.radius + ev.deltaY * 0.003)).toFixed(2)),
          } : k));
        });
      }
    };

    let lastW = container.clientWidth || 0;
    let lastH = container.clientHeight || 0;
    const onResize = () => {
      if (!canvasHostRef.current || !threeRef.current.renderer) return;
      const nw = canvasHostRef.current.clientWidth || 960;
      const nh = canvasHostRef.current.clientHeight || 600;
      if (nw === lastW && nh === lastH) return;
      lastW = nw;
      lastH = nh;
      directorCam.aspect = nw / nh;
      directorCam.updateProjectionMatrix();
      observerCam.aspect = nw / nh;
      observerCam.updateProjectionMatrix();
      renderer.setSize(nw, nh, false);
      renderFrame();
    };

    dom.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    dom.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('resize', onResize);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
    ro?.observe(container);
    renderFrame();
    const initRaf = requestAnimationFrame(() => {
      onResize();
      renderFrame();
    });
    const settleTimer = setTimeout(() => {
      onResize();
      renderFrame();
    }, 260);

    return () => {
      clearTimeout(settleTimer);
      cancelAnimationFrame(initRaf);
      ro?.disconnect();
      dom.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      dom.removeEventListener('wheel', onWheel);
      window.removeEventListener('resize', onResize);
      if (transformCtrl.object) transformCtrl.detach();
      transformCtrl.dispose();
      // 完整遍历释放场景与外部缓存中的全部几何体/材质/纹理，防止 WebGL 显存泄漏
      scene.traverse((obj) => {
        if (obj === transformCtrl || obj === transformCtrl.getHelper?.()) return;
        if (obj.geometry && typeof obj.geometry.dispose === 'function') {
          obj.geometry.dispose();
        }
        if (obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          mats.forEach((m) => disposeMaterial(m));
        }
      });
      if (externalModelCacheRef.current) {
        for (const cachedRoot of externalModelCacheRef.current.values()) {
          disposeObject3D(cachedRoot);
        }
        externalModelCacheRef.current.clear();
      }
      if (typeof camHelper.dispose === 'function') camHelper.dispose();
      scene.clear();
      renderer.dispose();
      if (typeof renderer.forceContextLoss === 'function') {
        try { renderer.forceContextLoss(); } catch {}
      }
      if (renderer.domElement && renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
      threeRef.current.itemMeshMap.clear();
      threeRef.current.scene = null;
      threeRef.current.renderer = null;
      threeRef.current.transformCtrl = null;
      threeRef.current.selectionRing = null;
    };
  }, [stageReady]);

  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const gizmoModeRef = useRef(gizmoMode);
  gizmoModeRef.current = gizmoMode;

  // 1) 仅当 stageReady / sceneItems 变化时增量同步 3D 场景物体，外观未变则原地更新坐标避免反复重建与重挂手柄
  useEffect(() => {
    const st = threeRef.current;
    if (!stageReady || !st.scene) return undefined;
    let cancelled = false;

    const currentIds = new Set(sceneItems.map((i) => i.id));
    for (const [id, mesh] of st.itemMeshMap.entries()) {
      if (!currentIds.has(id)) {
        if (st.transformCtrl?.object === mesh) st.transformCtrl.detach();
        st.scene.remove(mesh);
        if (!mesh.userData?.fromExternalCache) disposeObject3D(mesh);
        st.itemMeshMap.delete(id);
      }
    }

    const syncItems = async () => {
      for (const item of sceneItems) {
        if (cancelled || !st.scene) return;
        const visualSig = JSON.stringify({
          kind: item.kind,
          modelPath: item.modelPath || '',
          ext: item.ext || '',
          color: item.color || '',
          poseKey: item.poseKey || '',
          poseJoints: item.poseJoints || null,
        });
        const old = st.itemMeshMap.get(item.id);
        let mesh = old;

        if (!old || old.userData?.visualSig !== visualSig) {
          let built = null;
          if (item.kind === 'external_model' && item.modelPath) {
            const cacheKey = item.modelPath;
            if (externalModelCacheRef.current.has(cacheKey)) {
              built = externalModelCacheRef.current.get(cacheKey).clone();
              built.userData.fromExternalCache = true;
            } else {
              try {
                const url = `zaowu-media://local?path=${encodeURIComponent(item.modelPath)}`;
                const ext = String(item.ext || '').toLowerCase();
                let loadedObj = null;
                if (ext === '.glb' || ext === '.gltf') {
                  const gltf = await new GLTFLoader().loadAsync(url);
                  loadedObj = gltf.scene;
                } else if (ext === '.obj') {
                  loadedObj = await new OBJLoader().loadAsync(url);
                } else if (ext === '.fbx') {
                  loadedObj = await new FBXLoader().loadAsync(url);
                }
                if (cancelled) return;
                if (loadedObj) {
                  const normalized = normalizeImportedModelRoot(loadedObj);
                  externalModelCacheRef.current.set(cacheKey, normalized);
                  built = normalized.clone();
                  built.userData.fromExternalCache = true;
                }
              } catch {
                built = createPropMesh({ ...item, kind: 'box' });
              }
            }
          } else if (item.kind === 'human') {
            built = createHumanMesh(item);
          } else {
            built = createPropMesh(item);
          }

          if (!built) built = createPropMesh({ ...item, kind: 'box' });
          if (old) {
            if (st.transformCtrl?.object === old) st.transformCtrl.detach();
            st.scene.remove(old);
            if (!old.userData?.fromExternalCache) disposeObject3D(old);
          }
          built.userData.rootItemId = item.id;
          built.userData.visualSig = visualSig;
          built.traverse((ch) => { ch.userData.rootItemId = item.id; });
          st.scene.add(built);
          st.itemMeshMap.set(item.id, built);
          mesh = built;
        }

        mesh.position.set(item.x || 0, item.y || 0, item.z || 0);
        mesh.rotation.y = item.rotY || 0;
        const sc = item.scale || 1;
        mesh.scale.set(sc, sc, sc);
      }

      if (cancelled || !st.scene) return;
      const curSelId = selectedIdRef.current;
      const selMesh = st.itemMeshMap.get(curSelId);
      if (selMesh && st.selectionRing) {
        st.selectionRing.visible = true;
        st.selectionRing.position.set(selMesh.position.x, 0.015, selMesh.position.z);
        st.transformCtrl?.setMode(gizmoModeRef.current);
        if (st.transformCtrl && st.transformCtrl.object !== selMesh) {
          st.transformCtrl.attach(selMesh);
        }
      } else if (st.selectionRing) {
        st.selectionRing.visible = false;
        if (st.transformCtrl?.object) st.transformCtrl.detach();
      }
      st.renderFrame();
    };

    syncItems();
    return () => { cancelled = true; };
  }, [stageReady, sceneItems]);

  // 2) 仅同步选中框、手柄模式与相机视角重绘，不重建场景物体
  useEffect(() => {
    const st = threeRef.current;
    if (!stageReady || !st.scene) return;
    st.viewCameraMode = viewCameraMode;
    st.activeCamPose = activeCamPose;

    const selMesh = st.itemMeshMap.get(selectedId);
    if (selMesh && st.selectionRing) {
      st.selectionRing.visible = true;
      st.selectionRing.position.set(selMesh.position.x, 0.015, selMesh.position.z);
      st.transformCtrl?.setMode(gizmoMode);
      if (st.transformCtrl && st.transformCtrl.object !== selMesh) {
        st.transformCtrl.attach(selMesh);
      }
    } else if (st.selectionRing) {
      st.selectionRing.visible = false;
      if (st.transformCtrl?.object) st.transformCtrl.detach();
    }
    st.renderFrame(activeCamPose);
  }, [stageReady, selectedId, gizmoMode, activeCamPose, viewCameraMode]);

  if (!modalPresence.mounted) return null;

  const commitSceneItems = (updater) => {
    setSceneItems((prev) => {
      sceneUndoRef.current.push(prev);
      if (sceneUndoRef.current.length > 50) sceneUndoRef.current.shift();
      return typeof updater === 'function' ? updater(prev) : updater;
    });
  };

  const updateSelected = (patch) => {
    if (!selectedId) return;
    setSceneItems((prev) => prev.map((it) => (it.id === selectedId ? { ...it, ...patch } : it)));
  };

  const handleAddCatalogItem = (catalogEntry) => {
    const idx = sceneItems.filter((i) => i.kind === catalogEntry.kind).length + 1;
    const newItem = {
      id: `obj_${catalogEntry.kind}_${Date.now().toString(36).slice(-4)}`,
      kind: catalogEntry.kind,
      label: `${catalogEntry.labelKey ? t(catalogEntry.labelKey) : catalogEntry.label}${idx}`,
      x: Number(((Math.random() - 0.5) * 2.2).toFixed(2)),
      y: catalogEntry.defaultY || 0,
      z: Number(((Math.random() - 0.5) * 2.2).toFixed(2)),
      rotY: 0,
      scale: 1,
      color: catalogEntry.defaultColor,
      ...(catalogEntry.kind === 'human' ? { poseKey: 'stand_talk', poseJoints: POSE_PRESETS.stand_talk } : {}),
    };
    commitSceneItems((prev) => [...prev, newItem]);
    setSelectedId(newItem.id);
  };

  const handleImportExternalModel = async () => {
    const res = await window.zaowuAPI?.pickStage3dModel?.();
    if (!res || res.canceled || !res.path) return;
    const newItem = {
      id: `obj_ext_${Date.now().toString(36).slice(-4)}`,
      kind: 'external_model',
      label: res.name.replace(/\.[^.]+$/, '').slice(0, 12),
      modelPath: res.path,
      ext: res.ext,
      x: 0,
      y: 0,
      z: 0,
      rotY: 0,
      scale: 1,
    };
    commitSceneItems((prev) => [...prev, newItem]);
    setSelectedId(newItem.id);
  };

  const handleCommitDrawnPath = (pts) => {
    // 将 2D 平面手绘点阵抽样成 4 个关键帧路径
    const sampleCount = Math.min(5, Math.max(2, pts.length));
    const newKfs = [];
    for (let i = 0; i < sampleCount; i++) {
      const idx = Math.round((i / (sampleCount - 1)) * (pts.length - 1));
      const p = pts[idx];
      const pose = worldXZToOrbitPose(p.wx, p.wz, activeCamPose.targetX || 0, activeCamPose.targetZ || 0, activeCamPose.radius, activeCamPose.phi, focalMm);
      newKfs.push({
        t: Number((i / (sampleCount - 1)).toFixed(2)),
        label: i === 0 ? t('stage3d.drawnStart') : i === sampleCount - 1 ? t('stage3d.drawnEnd') : t('stage3d.drawnPoint', { n: i }),
        ...pose,
      });
    }
    setKeyframes(newKfs);
    setTimelineRatio(0);
    setToolMode2D('select');
    setCameraMove('手绘自定义运镜轨迹');
  };

  const handleAddKeyframeHere = () => {
    const curT = Number(timelineRatio.toFixed(2));
    setKeyframes((prev) => {
      const filtered = prev.filter((k) => Math.abs(k.t - curT) > 0.05);
      return [...filtered, { ...activeCamPose, t: curT, label: t('stage3d.keyframeAt', { t: (curT * durationSec).toFixed(1) }), focalMm }].sort((a, b) => a.t - b.t);
    });
  };

  const handleCaptureShot = () => {
    const st = threeRef.current;
    if (!st.renderer) return;
    const prevMode = st.viewCameraMode;
    if (st.transformCtrl) st.transformCtrl.getHelper().visible = false;
    if (st.selectionRing) st.selectionRing.visible = false;
    st.renderFrame(activeCamPose, true);
    const dataUrl = st.renderer.domElement.toDataURL('image/png');
    if (st.transformCtrl) st.transformCtrl.getHelper().visible = true;
    st.viewCameraMode = prevMode;
    st.renderFrame(activeCamPose);
    setCapturedShots((prev) => [
      ...prev,
      { id: `shot_${Date.now()}`, src: dataUrl, label: t('stage3d.shotLabel', { n: prev.length + 1, t: (timelineRatio * durationSec).toFixed(1) }) },
    ]);
  };

  const applyCameraMovePreset = (moveName) => {
    setCameraMove(moveName);
    if (moveName.includes('手绘')) return;
    const base = { targetX: 0, targetY: 0.9, targetZ: 0, phi: 1.25, focalMm };
    let kfsNext = DEFAULT_KEYFRAMES;
    if (moveName.includes('Dolly In')) {
      kfsNext = [
        { t: 0, label: t('stage3d.keyframe.in'), radius: 4.8, theta: 0.35, ...base },
        { t: 1, label: t('stage3d.keyframe.out'), radius: 2.3, theta: 0.25, ...base },
      ];
    } else if (moveName.includes('Dolly Out')) {
      kfsNext = [
        { t: 0, label: t('stage3d.keyframe.in'), radius: 2.2, theta: 0.25, ...base },
        { t: 1, label: t('stage3d.keyframe.out'), radius: 5.0, theta: 0.4, ...base },
      ];
    } else if (moveName.includes('Truck Left')) {
      kfsNext = [
        { t: 0, label: t('stage3d.keyframe.in'), radius: 3.6, theta: 0.7, ...base },
        { t: 1, label: t('stage3d.keyframe.out'), radius: 3.6, theta: -0.35, ...base },
      ];
    } else if (moveName.includes('Orbit')) {
      kfsNext = [
        { t: 0, label: t('stage3d.keyframe.in'), radius: 3.6, theta: -0.6, ...base },
        { t: 1, label: t('stage3d.keyframe.out'), radius: 3.6, theta: 2.4, ...base },
      ];
    } else if (moveName.includes('Crane')) {
      kfsNext = [
        { t: 0, label: t('stage3d.keyframe.in'), radius: 3.8, theta: 0.35, targetX: 0, targetY: 0.7, targetZ: 0, phi: 1.38, focalMm },
        { t: 1, label: t('stage3d.keyframe.out'), radius: 4.2, theta: 0.2, targetX: 0, targetY: 1.1, targetZ: 0, phi: 0.65, focalMm },
      ];
    }
    setKeyframes(kfsNext);
    setTimelineRatio(0);
  };

  const handleConfirm = async () => {
    const st = threeRef.current;
    setExporting(true);
    try {
      const cameraSpec = {
        focalMm,
        shotType: framing,
        motionLabel: cameraMove,
        durationSec,
        keyframes,
        itemsSummary: sceneItems.map((i) => ({ label: i.label, kind: i.kind, x: i.x, y: i.y, z: i.z })),
      };

      if (!st.renderer || webglError) {
        await onCaptureSnapshot?.('', {
          shotType: framing,
          focalMm,
          cameraMove,
          durationSec,
          sceneItems,
          keyframes,
          cameraSpec,
          webglFallbackOnly: true,
        });
        onClose?.();
        return;
      }

      // 1. 强制切换到标准 1280x720 16:9 导演取景器（隐藏辅助线）逐帧捕获高清首帧、尾帧及连续预演帧
      const prevMode = st.viewCameraMode;
      const prevPixelRatio = st.renderer.getPixelRatio();
      const restoreW = Math.max(1, canvasHostRef.current?.clientWidth || 960);
      const restoreH = Math.max(1, canvasHostRef.current?.clientHeight || 600);
      const exportW = 1280;
      const exportH = 720;

      if (st.transformCtrl) st.transformCtrl.getHelper().visible = false;
      if (st.selectionRing) st.selectionRing.visible = false;

      st.renderer.setPixelRatio(1);
      st.renderer.setSize(exportW, exportH, false);
      if (st.directorCam) {
        st.directorCam.aspect = exportW / exportH;
        st.directorCam.updateProjectionMatrix();
      }

      st.renderFrame(interpolateKeyframes(keyframes, 0), true);
      const startDataUrl = st.renderer.domElement.toDataURL('image/png');

      st.renderFrame(interpolateKeyframes(keyframes, 1), true);
      const endDataUrl = st.renderer.domElement.toDataURL('image/png');

      const fps = 12;
      const totalF = Math.min(48, Math.max(12, Math.round(durationSec * fps)));
      const frameDataUrls = [];
      for (let f = 0; f < totalF; f++) {
        st.renderFrame(interpolateKeyframes(keyframes, f / Math.max(1, totalF - 1)), true);
        frameDataUrls.push(st.renderer.domElement.toDataURL('image/png'));
        if (f > 0 && f % 12 === 0) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }

      // 恢复交互视口分辨率与辅助手柄
      st.renderer.setPixelRatio(prevPixelRatio);
      st.renderer.setSize(restoreW, restoreH, false);
      if (st.directorCam) {
        st.directorCam.aspect = restoreW / restoreH;
        st.directorCam.updateProjectionMatrix();
      }
      if (st.observerCam) {
        st.observerCam.aspect = restoreW / restoreH;
        st.observerCam.updateProjectionMatrix();
      }
      if (st.transformCtrl) st.transformCtrl.getHelper().visible = true;
      st.viewCameraMode = prevMode;
      st.renderFrame(activeCamPose);

      let exportedPkg = null;
      let exportError = '';
      if (window.zaowuAPI?.exportStage3dPackage) {
        try {
          exportedPkg = await window.zaowuAPI.exportStage3dPackage({
            name: `stage3d_${Date.now().toString(36)}`,
            frameDataUrls,
            startDataUrl,
            endDataUrl,
            cameraSpec,
            fps,
          });
        } catch (err) {
          exportError = String(err?.message || '');
        }
      }

      await onCaptureSnapshot?.(startDataUrl, {
        shotType: framing,
        focalMm,
        cameraMove,
        durationSec,
        sceneItems,
        keyframes,
        startDataUrl,
        endDataUrl,
        startPngPath: exportedPkg?.startPngPath || '',
        endSnapshotPath: exportedPkg?.endPngPath || '',
        previsMp4Path: exportedPkg?.mp4Path || '',
        cameraJsonPath: exportedPkg?.cameraJsonPath || '',
        cameraSpec,
        exportError,
      });
      onClose?.();
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="mac-3d-fullscreen-backdrop" data-state={modalPresence.state} role="dialog" aria-modal="true" aria-label={t('stage3d.dualViewStage')} onClick={() => setPropMenuOpen(false)}>
      {/* 顶部沉浸资产与功能工具栏 */}
      <div className="mac-3d-hud-top">
        <div className="mac-3d-hud-title">
          <strong>{t('stage3d.stage')} · {data?.title || t('stage3d.cameraPlan')}</strong>
          <span>{t('stage3d.subtitle')}</span>
        </div>

        <div className="mac-3d-asset-dock u-rel">
          <button
            type="button"
            className="mac-3d-dock-btn"
            onClick={() => handleAddCatalogItem(ITEM_CATALOG[0])}
          >
            <ZwIcon name="user-round" size={13} />
            <span>{t('stage3d.addCharacter')}</span>
          </button>

          <ZwMenu
            open={propMenuOpen}
            onOpenChange={setPropMenuOpen}
            align="start"
            trigger={(
              <button
                type="button"
                className="mac-3d-dock-btn"
              >
                <ZwIcon name="box" size={13} />
                <span>{t('stage3d.propsAndSet', { n: ITEM_CATALOG.length - 1 })}</span>
              </button>
            )}
            items={[
              { type: 'label', label: t('stage3d.propsMenuTitle') },
              ...ITEM_CATALOG.slice(1).map((entry) => ({
                key: entry.kind,
                icon: (
                  <span
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: '50%',
                      background: resolveStageItemColor({ kind: entry.kind, colorToken: entry.colorToken }),
                      display: 'inline-block',
                      flex: 'none',
                    }}
                  />
                ),
                label: t(entry.labelKey),
                onSelect: () => handleAddCatalogItem(entry),
              })),
            ]}
          />

          <button type="button" className="mac-3d-dock-btn is-accent" onClick={handleImportExternalModel}>
            <ZwIcon name="upload" size={13} />
            <span>{t('stage3d.importModel')}</span>
          </button>
        </div>

        <div className="mac-3d-top-actions">
          <button type="button" className="mac-btn mac-btn-secondary" onClick={onClose}>{t('stage3d.exit')}</button>
          <button type="button" className="mac-btn mac-btn-primary" disabled={exporting} onClick={handleConfirm}>
            {exporting ? t('stage3d.rendering') : t('stage3d.capture')}
          </button>
        </div>
      </div>

      {/* 主双视窗舞台：左 2D 俯视图 + 右 3D 实时机位 + 悬浮属性 */}
      <div className="mac-3d-dual-body">
        <div className="mac-3d-left-2d">
          <div className="u-fs11 u-c3-d3 u-mb6">
            {t('stage3d.topViewSet')}
          </div>
          <div className="mac-2d-tool-strip">
            <button
              type="button"
              className={`mac-2d-tool${toolMode2D === 'select' ? ' is-active' : ''}`}
              onClick={() => setToolMode2D('select')}
            >
              {t('stage3d.dragToPlace')}
            </button>
            <button
              type="button"
              className={`mac-2d-tool${toolMode2D === 'draw_path' ? ' is-active' : ''}`}
              onClick={() => setToolMode2D('draw_path')}
            >
              {t('stage3d.drawPath')}
            </button>
          </div>
          <Floorplan2D
            items={sceneItems}
            selectedId={selectedId}
            keyframes={keyframes}
            timelineRatio={timelineRatio}
            toolMode={toolMode2D}
            onSelectItem={setSelectedId}
            onMoveItem={(id, nx, nz) => setSceneItems((prev) => prev.map((it) => (it.id === id ? { ...it, x: nx, z: nz } : it)))}
            onMoveCameraTarget={(tx, tz) => {
              setKeyframes((prev) => {
                const idx = timelineRatioRef.current >= 0.5 && prev.length > 1 ? prev.length - 1 : 0;
                return prev.map((k, ki) => (ki === idx ? { ...k, targetX: tx, targetZ: tz } : k));
              });
            }}
            onCommitDrawnPath={handleCommitDrawnPath}
            t={t}
          />
          <div className="u-flex u-ac u-g8 u-mt8">
            <button type="button" className="mac-3d-dock-btn" disabled={webglError} onClick={handleCaptureShot}>
              <ZwIcon name="camera" size={12} />
              <span>{t('stage3d.storyboardFrames', { n: capturedShots.length })}</span>
            </button>
          </div>
          {capturedShots.length > 0 && (
            <div className="u-flex u-g6 u-ox-auto u-mt8">
              {capturedShots.map((sh) => (
                <div key={sh.id} style={{ width: 68, flex: 'none', textAlign: 'center' }}>
                  <img src={sh.src} alt={sh.label} style={{ width: 68, height: 40, objectFit: 'cover', borderRadius: 6 }} />
                  <div className="u-fs11 u-c3-d3">{sh.label}</div>
                </div>
              ))}
            </div>
          )}
          <div className="mac-2d-hint-note">
            {t('stage3d.pathTip')}
          </div>
        </div>

        <div className="mac-3d-right-stage">
          {webglError ? (
            <div className="u-h100 u-grid u-pc u-p24 u-tc u-c3-d3">
              <div>
                <ZwIcon name="triangle-alert" size={24} />
                <div style={{ marginTop: 8, fontSize: 'var(--fs-14)', color: 'var(--d3-ink)' }}>
                  {t('stage3d.webglUnavailable')}
                </div>
              </div>
            </div>
          ) : (
            <div className="mac-3d-stage-wrap" ref={canvasHostRef} />
          )}

          {/* 3D 视口左上工具条：视窗模式 + Gizmo 手柄模式 */}
          <div className="mac-3d-viewport-bar">
            <div className="mac-3d-pill-grp">
              <button type="button" className={viewCameraMode === 'director' ? 'is-active' : ''} onClick={() => setViewCameraMode('director')}>
                {t('stage3d.directorView')}
              </button>
              <button type="button" className={viewCameraMode === 'observer' ? 'is-active' : ''} onClick={() => setViewCameraMode('observer')}>
                {t('stage3d.globalView')}
              </button>
            </div>
            <div className="mac-3d-pill-grp">
              <button type="button" className={gizmoMode === 'translate' ? 'is-active' : ''} onClick={() => setGizmoMode('translate')}>{t('stage3d.move')}</button>
              <button type="button" className={gizmoMode === 'rotate' ? 'is-active' : ''} onClick={() => setGizmoMode('rotate')}>{t('stage3d.rotate')}</button>
              <button type="button" className={gizmoMode === 'scale' ? 'is-active' : ''} onClick={() => setGizmoMode('scale')}>{t('stage3d.scale')}</button>
            </div>
          </div>

          {/* 选中物体或人物骨骼关节调控浮卡 */}
          {selectedItem && (
            <div className="mac-3d-hud-inspector">
              <div className="mac-3d-ins-head">
                <strong>{t('stage3d.selected')}{selectedItem.labelKey ? t(selectedItem.labelKey) : selectedItem.label}</strong>
                {sceneItems.length > 1 && (
                  <button
                    type="button"
                    className="mac-3d-del-btn"
                    onClick={() => {
                      const remain = sceneItems.filter((it) => it.id !== selectedItem.id);
                      commitSceneItems(remain);
                      setSelectedId(remain[0]?.id || '');
                    }}
                  >
                    {t('stage3d.delete')}
                  </button>
                )}
              </div>
              <small className="zw-num">X: {selectedItem.x}m · Y: {selectedItem.y}m · Z: {selectedItem.z}m · {t('stage3d.scaleShort')} {selectedItem.scale || 1}x</small>

              {selectedItem.kind === 'human' && (
                <>
                  <div className="mac-3d-pose-grid">
                    {Object.entries(POSE_PRESETS).map(([pk, pv]) => (
                      <button
                        key={pk}
                        type="button"
                        className={`mac-chip is-dark${selectedItem.poseKey === pk ? ' is-active' : ''}`}
                        onClick={() => updateSelected({ poseKey: pk, poseJoints: { ...pv } })}
                      >
                        {t(pv.labelKey)}
                      </button>
                    ))}
                  </div>
                  <div className="mac-field">
                    <label className="zw-num">{t('stage3d.headTurn')} ({Math.round(((selectedItem.poseJoints?.headRotY || 0) * 180) / Math.PI)}°)</label>
                    <input
                      type="range" min={-90} max={90}
                      value={Math.round(((selectedItem.poseJoints?.headRotY || 0) * 180) / Math.PI)}
                      onChange={(e) => updateSelected({ poseJoints: { ...(selectedItem.poseJoints || {}), headRotY: (Number(e.target.value) * Math.PI) / 180 } })}
                    />
                  </div>
                  <div className="mac-field">
                    <label className="zw-num">{t('stage3d.rightArmLift')} ({Math.round((-(selectedItem.poseJoints?.rArmX || 0) * 180) / Math.PI)}°)</label>
                    <input
                      type="range" min={-45} max={150}
                      value={Math.round((-(selectedItem.poseJoints?.rArmX || 0) * 180) / Math.PI)}
                      onChange={(e) => updateSelected({ poseJoints: { ...(selectedItem.poseJoints || {}), rArmX: -(Number(e.target.value) * Math.PI) / 180 } })}
                    />
                  </div>
                  <div className="mac-field">
                    <label className="zw-num">{t('stage3d.torsoLean')} ({Math.round(((selectedItem.poseJoints?.torsoRotX || 0) * 180) / Math.PI)}°)</label>
                    <input
                      type="range" min={-20} max={45}
                      value={Math.round(((selectedItem.poseJoints?.torsoRotX || 0) * 180) / Math.PI)}
                      onChange={(e) => updateSelected({ poseJoints: { ...(selectedItem.poseJoints || {}), torsoRotX: (Number(e.target.value) * Math.PI) / 180 } })}
                    />
                  </div>
                </>
              )}
            </div>
          )}

          {/* 底部时间轴关键帧轨道 + 焦距与运镜控制 */}
          <div className="mac-3d-timeline-bar">
            <button
              type="button"
              className="mac-btn mac-btn-primary is-sm"
              onClick={() => {
                if (!playing && timelineRatio >= 0.99) {
                  setTimelineRatio(0);
                }
                setPlaying(!playing);
              }}
            >
              <ZwIcon name={playing ? 'pause' : 'play'} size={13} />
              <span>{playing ? t('stage3d.pause') : t('stage3d.preview')}</span>
            </button>
            <div className="mac-3d-tl-track">
              <div className="mac-3d-tl-marks">
                {keyframes.map((k, ki) => (
                  <button
                    key={ki}
                    type="button"
                    className="mac-3d-kf-dot"
                    style={{ left: `${k.t * 100}%` }}
                    onClick={() => setTimelineRatio(k.t)}
                    title={`${k.labelKey ? t(k.labelKey) : k.label} (${(k.t * durationSec).toFixed(1)}s)`}
                  />
                ))}
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(timelineRatio * 100)}
                onChange={(e) => { setPlaying(false); setTimelineRatio(Number(e.target.value) / 100); }}
              />
              <span className="zw-num">{(timelineRatio * durationSec).toFixed(1)}s / {durationSec}s</span>
            </div>
            <button type="button" className="mac-3d-hud-btn" onClick={handleAddKeyframeHere}>
              {t('stage3d.addKeyframe')}
            </button>
            <ZwSelect
              size="xs"
              value={String(durationSec)}
              onValueChange={(nextVal) => setDurationSec(Number(nextVal))}
              title={t('stage3d.durationTitle')}
              ariaLabel={t('stage3d.durationTitle')}
              options={[
                { value: '3', label: t('stage3d.sec3') },
                { value: '4', label: t('stage3d.sec4') },
                { value: '6', label: t('stage3d.sec6') },
                { value: '8', label: t('stage3d.sec8') },
              ]}
            />
            <ZwSelect
              size="xs"
              value={String(focalMm)}
              onValueChange={(nextVal) => {
                const mm = Number(nextVal);
                setFocalMm(mm);
                setKeyframes((prev) => prev.map((k) => ({ ...k, focalMm: mm })));
              }}
              ariaLabel={t('stage3d.lens35')}
              options={[
                { value: '24', label: t('stage3d.lens24') },
                { value: '35', label: t('stage3d.lens35') },
                { value: '50', label: t('stage3d.lens50') },
                { value: '85', label: t('stage3d.lens85') },
              ]}
            />
            <ZwSelect
              size="xs"
              value={framing}
              onValueChange={setFraming}
              ariaLabel={t('stage3d.framingMedium')}
              options={[
                { value: '远景 · 全场', label: t('stage3d.framingWide') },
                { value: '中景 · 人物', label: t('stage3d.framingMedium') },
                { value: '中近景 · 平视', label: t('stage3d.framingMediumCloseUp') },
                { value: '特写 · 细节', label: t('stage3d.framingCloseUp') },
              ]}
            />
            <ZwSelect
              size="xs"
              value={cameraMove}
              onValueChange={applyCameraMovePreset}
              ariaLabel={t('stage3d.moveDollyIn')}
              options={[
                { value: '手绘自定义运镜轨迹', label: t('stage3d.moveHandDrawn') },
                { value: '缓慢前推（Dolly In）', label: t('stage3d.moveDollyIn') },
                { value: '缓慢拉远（Dolly Out）', label: t('stage3d.moveDollyOut') },
                { value: '左横移摇镜（Truck Left）', label: t('stage3d.moveTruckLeft') },
                { value: '180° 环绕运镜（Orbit）', label: t('stage3d.moveOrbit') },
                { value: '升格俯仰升降（Crane）', label: t('stage3d.moveCrane') },
              ]}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

export default Stage3DViewport;
