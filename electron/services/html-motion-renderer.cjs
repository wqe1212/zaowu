'use strict';
/**
 * 通用 HTML/SVG 动效镜头渲染器（v0.0.8）。
 *
 * 输入是大模型在工作流里实时产出的 HTML/SVG 或通用 stageSpec，
 * 本模块只负责：规范化场景 -> 24fps 离屏抓帧 -> FFmpeg 编码 1080P MP4 镜头。
 * 不包含任何行业专用模板或案例写死内容。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { sanitizeOfflineHtml } = require('./html-renderer.cjs');
const stageRenderer = require('./stage3d-renderer.cjs');

const DEFAULT_FPS = 24;
const MIN_DURATION_SEC = 0.8;
const MAX_DURATION_SEC = 30;
const MAX_SCENES = 24;

function clampDuration(value, fallback = 4) {
  const n = Number(value);
  const d = Number.isFinite(n) && n > 0 ? n : fallback;
  return Math.max(MIN_DURATION_SEC, Math.min(MAX_DURATION_SEC, d));
}

function safeSceneTitle(value, index) {
  return String(value || `镜头 ${index + 1}`).slice(0, 80);
}

function normalizeScene(raw, index, deps = {}) {
  const item = raw && typeof raw === 'object' ? raw : {};
  const hasHtml = typeof item.html === 'string' && item.html.trim().length > 0;
  const hasStageSpec = item.stageSpec && typeof item.stageSpec === 'object';
  let html = '';
  let source = 'html';
  if (hasHtml) {
    html = item.html;
  } else if (hasStageSpec) {
    html = stageRenderer.buildStageSceneHtml(item.stageSpec, {
      durationSec: clampDuration(item.durationSec),
      width: deps.width,
      height: deps.height,
    });
    source = 'stage3d';
  } else if (typeof deps.buildFallbackHtml === 'function') {
    html = deps.buildFallbackHtml(item, index);
    source = 'fallback_html';
  }
  if (!html || !String(html).trim()) return null;
  return {
    shotNo: item.shotNo !== undefined ? item.shotNo : index + 1,
    title: safeSceneTitle(item.title || item.shotType, index),
    html: sanitizeOfflineHtml(html),
    durationSec: clampDuration(item.durationSec, deps.fallbackDurationSec || 4),
    source,
    narration: String(item.narration || '').slice(0, 400),
  };
}

function normalizeScenes(rawScenes, deps = {}) {
  const list = Array.isArray(rawScenes) ? rawScenes : [];
  return list.slice(0, MAX_SCENES).map((item, i) => normalizeScene(item, i, deps)).filter(Boolean);
}

function encodePngSequenceToMp4({ ffmpegPath, framesDir, outPath, fps = DEFAULT_FPS, crf = 18, timeoutMs = 180000, frameExt = 'png' }) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) {
      reject(new Error('未配置 FFmpeg，无法编码动效镜头。'));
      return;
    }
    const pattern = path.join(framesDir, `frame-%04d.${frameExt || 'png'}`);
    const args = [
      '-y',
      '-framerate', String(Math.max(1, Math.round(fps))),
      '-i', pattern,
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf),
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
      outPath,
    ];
    execFile(ffmpegPath, args, { windowsHide: true, timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) {
        const tail = String(stderr || '').split('\n').slice(-4).join(' ').trim();
        reject(new Error(`FFmpeg 动效镜头编码失败：${tail || err.message}`));
        return;
      }
      if (!fs.existsSync(outPath) || fs.statSync(outPath).size < 512) {
        reject(new Error('FFmpeg 动效镜头编码完成但输出为空。'));
        return;
      }
      resolve(outPath);
    });
  });
}

/**
 * 渲染一组动效场景为 MP4 镜头。
 * deps: { captureAnimationFrames, ffmpegPath, width, height, fps, outDir, onProgress, buildFallbackHtml, keepFrames }
 */
async function renderMotionScenes(rawScenes, deps = {}) {
  if (typeof deps.captureAnimationFrames !== 'function') {
    throw new Error('缺少 captureAnimationFrames，无法渲染 HTML/SVG 动效。');
  }
  const width = Math.max(320, Math.round(Number(deps.width) || 1920));
  const height = Math.max(240, Math.round(Number(deps.height) || 1080));
  const fps = Math.max(1, Math.min(30, Number(deps.fps) || DEFAULT_FPS));
  const imageFormat = String(deps.imageFormat || 'png').toLowerCase() === 'jpeg' ? 'jpeg' : 'png';
  const frameExt = imageFormat === 'jpeg' ? 'jpg' : 'png';
  const outDir = String(deps.outDir || '').trim();
  if (!outDir) throw new Error('缺少动效输出目录。');
  fs.mkdirSync(outDir, { recursive: true });

  const scenes = normalizeScenes(rawScenes, {
    width,
    height,
    buildFallbackHtml: deps.buildFallbackHtml,
    fallbackDurationSec: deps.fallbackDurationSec,
  });
  if (scenes.length === 0) {
    throw new Error('没有可渲染的 HTML/SVG 动效场景。请在节点输入中提供 scenes[].html 或 scenes[].stageSpec。');
  }

  const clips = [];
  for (let i = 0; i < scenes.length; i++) {
    const scene = scenes[i];
    const no = String(scene.shotNo || i + 1).padStart(2, '0');
    if (typeof deps.onProgress === 'function') {
      try {
        deps.onProgress({
          stage: 'motion_render',
          current: i + 1,
          total: scenes.length,
          percent: Math.round((i / scenes.length) * 90),
          label: `动效镜头 ${i + 1}/${scenes.length} · ${scene.title}`,
        });
      } catch {}
    }
    const framesDir = path.join(outDir, `motion-frames-${no}`);
    fs.rmSync(framesDir, { recursive: true, force: true });
    const captured = await deps.captureAnimationFrames(scene.html, {
      width,
      height,
      durationSec: scene.durationSec,
      fps,
      outDir: framesDir,
      imageFormat,
      jpegQuality: deps.jpegQuality,
    });
    const frames = Array.isArray(captured) ? captured : (captured?.files || []);
    if (frames.length < 2) throw new Error(`动效镜头 ${no} 抓帧失败。`);
    const clipPath = path.join(outDir, `motion-clip-${no}.mp4`);
    await encodePngSequenceToMp4({
      ffmpegPath: deps.ffmpegPath,
      framesDir,
      outPath: clipPath,
      fps,
      frameExt,
    });
    const keyframePath = path.join(outDir, `motion-keyframe-${no}.${frameExt}`);
    try {
      fs.copyFileSync(frames[Math.min(frames.length - 1, Math.floor(frames.length / 3))], keyframePath);
    } catch {}
    if (deps.keepFrames !== true) {
      try { fs.rmSync(framesDir, { recursive: true, force: true }); } catch {}
    }
    clips.push({
      shotNo: scene.shotNo,
      path: clipPath,
      videoPath: clipPath,
      keyframePath,
      mediaKind: 'video',
      noLoop: true,
      source: scene.source === 'stage3d' ? 'stage3d_motion' : 'html_motion',
      durationSec: scene.durationSec,
      note: scene.source === 'stage3d' ? '通用 3D 白模舞台动效' : 'HTML/SVG 动效镜头',
      title: scene.title,
    });
  }
  if (typeof deps.onProgress === 'function') {
    try {
      deps.onProgress({ stage: 'motion_render', current: scenes.length, total: scenes.length, percent: 95, label: '动效镜头渲染完成' });
    } catch {}
  }
  return { clips, scenes, fps, width, height, outDir };
}

module.exports = {
  DEFAULT_FPS,
  clampDuration,
  normalizeScene,
  normalizeScenes,
  encodePngSequenceToMp4,
  renderMotionScenes,
};
