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
const { execFile, spawn } = require('child_process');
const { sanitizeOfflineHtml } = require('./html-renderer.cjs');
const stageRenderer = require('./stage3d-renderer.cjs');
const {
  normalizeTimelineIR,
  evaluateFrame,
  buildOfflineFrameManifest,
} = require('../../shared/frame-runtime.cjs');

/**
 * 构建虚拟确定性时钟脚本：劫持 requestAnimationFrame / performance.now / Date.now，
 * 由外部按目标帧率精确步进（window.__zaowuAdvanceFrame / window.__zaowuClockStep），
 * 确保任意帧率的动效渲染完全可复现、零掉帧抖动。
 */
function buildDeterministicClockScript({ fps = 24, startEpochMs = 1700000000000 } = {}) {
  const safeFps = Math.max(1, Math.min(120, Number(fps) || 24));
  const frameMs = Number((1000 / safeFps).toFixed(4));
  return `<script data-zaowu-virtual-clock="1">
(function(){
  if (window.__ZAOWU_VIRTUAL_CLOCK_INSTALLED) return;
  window.__ZAOWU_VIRTUAL_CLOCK_INSTALLED = true;
  var _virtualMs = 0;
  var _startEpoch = ${Number(startEpochMs) || 1700000000000};
  var _frameMs = ${frameMs};
  var _rafId = 1;
  var _rafQueue = new Map();
  var _origRaf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : null;
  var _origCaf = window.cancelAnimationFrame ? window.cancelAnimationFrame.bind(window) : null;
  var _origPerfNow = (window.performance && window.performance.now) ? window.performance.now.bind(window.performance) : null;
  var _origDateNow = Date.now.bind(Date);

  window.__zaowuOriginalClock = { raf: _origRaf, caf: _origCaf, perfNow: _origPerfNow, dateNow: _origDateNow };
  if (window.performance) {
    try {
      Object.defineProperty(window.performance, 'now', {
        configurable: true,
        value: function(){ return _virtualMs; }
      });
    } catch (e) {}
  }
  Date.now = function(){ return _startEpoch + Math.round(_virtualMs); };
  window.requestAnimationFrame = function(cb){
    var id = _rafId++;
    _rafQueue.set(id, cb);
    return id;
  };
  window.cancelAnimationFrame = function(id){
    _rafQueue.delete(id);
  };
  window.__zaowuClockStep = function(targetMs){
    var next = Math.max(0, Number(targetMs) || 0);
    _virtualMs = next;
    if (window.__timelines && typeof window.__timelines === 'object') {
      var tlKeys = Object.keys(window.__timelines);
      for (var tIdx = 0; tIdx < tlKeys.length; tIdx++) {
        var tl = window.__timelines[tlKeys[tIdx]];
        if (tl && typeof tl.seek === 'function') {
          try { tl.seek(_virtualMs / 1000); } catch (e) {}
        }
      }
    }
    var callbacks = Array.from(_rafQueue.values());
    _rafQueue.clear();
    for (var i = 0; i < callbacks.length; i++) {
      try { callbacks[i](_virtualMs); } catch (e) {}
    }
    return _virtualMs;
  };
  window.__zaowuAdvanceFrame = function(stepCount){
    var count = Math.max(1, Number(stepCount) || 1);
    return window.__zaowuClockStep(_virtualMs + count * _frameMs);
  };
  window.__zaowuGetVirtualTime = function(){ return _virtualMs; };
})();
</script>`;
}

/**
 * 轻量离线缓动与时间轴运行时脚本（零外部 CDN 依赖）。
 */
function createOfflineRuntimeScript() {
  return `<script data-zaowu-motion-runtime="1">
(function(){
  if (window.ZaowuMotion) return;
  function clamp(v, a, b){ return Math.max(a, Math.min(b, v)); }
  function lerp(a, b, t){ return a + (b - a) * t; }
  var ease = {
    linear: function(t){ return clamp(t, 0, 1); },
    inOutCubic: function(t){ t = clamp(t, 0, 1); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; },
    outCubic: function(t){ t = clamp(t, 0, 1); return 1 - Math.pow(1 - t, 3); },
    outBack: function(t){ t = clamp(t, 0, 1); var c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); }
  };
  window.ZaowuMotion = { clamp: clamp, lerp: lerp, ease: ease, range: function(t, s, e){ return clamp((t - s) / Math.max(0.0001, e - s), 0, 1); } };
})();
</script>`;
}

function injectDeterministicClock(html, { fps = DEFAULT_FPS, includeRuntime = true } = {}) {
  const clockScript = buildDeterministicClockScript({ fps });
  const runtimeScript = includeRuntime ? createOfflineRuntimeScript() : '';
  const bundle = `${clockScript}\n${runtimeScript}`;
  const raw = String(html || '');
  if (/<head[^>]*>/i.test(raw)) return raw.replace(/<head[^>]*>/i, (m) => `${m}\n${bundle}`);
  return `${bundle}\n${raw}`;
}

/**
 * 逐帧管道编码：将内存中的 PNG/JPEG Buffer 流直接通过 stdin image2pipe 写入 FFmpeg，
 * 避免大量小文件落盘 I/O 开销。
 */
function encodeFramesViaPipe({ ffmpegPath, frames = [], outPath, fps = DEFAULT_FPS, crf = 18, frameFormat = 'png', timeoutMs = 180000 }) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) {
      reject(new Error('未配置 FFmpeg，无法执行管道编码。'));
      return;
    }
    if (!Array.isArray(frames) || frames.length < 2) {
      reject(new Error('管道编码至少需要 2 帧图像数据。'));
      return;
    }
    const vcodec = frameFormat === 'jpeg' || frameFormat === 'jpg' ? 'mjpeg' : 'png';
    const args = [
      '-y',
      '-f', 'image2pipe',
      '-vcodec', vcodec,
      '-framerate', String(Math.max(1, Math.round(fps))),
      '-i', '-',
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf),
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
      outPath,
    ];
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const child = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch {}
      reject(new Error('FFmpeg 管道编码超时。'));
    }, timeoutMs);

    child.stderr.on('data', (chunk) => { stderr += String(chunk || ''); });
    child.on('error', (err) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (code !== 0) {
        const tail = stderr.split('\n').slice(-4).join(' ').trim();
        reject(new Error(`FFmpeg 管道编码失败（exit ${code}）：${tail}`));
        return;
      }
      if (!fs.existsSync(outPath) || fs.statSync(outPath).size < 512) {
        reject(new Error('FFmpeg 管道编码完成但输出为空。'));
        return;
      }
      resolve(outPath);
    });

    (async () => {
      try {
        for (const frameBuf of frames) {
          const buf = Buffer.isBuffer(frameBuf) ? frameBuf : Buffer.from(frameBuf);
          if (!child.stdin.write(buf)) {
            await new Promise((r) => child.stdin.once('drain', r));
          }
        }
        child.stdin.end();
      } catch (err) {
        try { child.stdin.destroy(err); } catch {}
      }
    })();
  });
}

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

  const concurrency = Math.max(1, Math.min(Number(deps.concurrency) || 1, scenes.length));
  const useVirtualClock = deps.useVirtualClock !== false;
  const clips = new Array(scenes.length);
  let nextIdx = 0;
  let doneCount = 0;

  const renderOne = async () => {
    while (true) {
      const i = nextIdx;
      nextIdx += 1;
      if (i >= scenes.length) return;
      const scene = scenes[i];
      const no = String(scene.shotNo || i + 1).padStart(2, '0');
      if (typeof deps.onProgress === 'function') {
        try {
          deps.onProgress({
            stage: 'motion_render',
            current: doneCount + 1,
            total: scenes.length,
            percent: Math.round((doneCount / scenes.length) * 90),
            label: `动效镜头 ${i + 1}/${scenes.length} · ${scene.title}`,
          });
        } catch {}
      }
      const framesDir = path.join(outDir, `motion-frames-${no}`);
      fs.rmSync(framesDir, { recursive: true, force: true });
      const htmlToRender = useVirtualClock
        ? injectDeterministicClock(scene.html, { fps, includeRuntime: true })
        : scene.html;
      const captured = await deps.captureAnimationFrames(htmlToRender, {
        width,
        height,
        durationSec: scene.durationSec,
        fps,
        outDir: framesDir,
        imageFormat,
        jpegQuality: deps.jpegQuality,
      });
      const clipPath = path.join(outDir, `motion-clip-${no}.mp4`);
      const buffers = Array.isArray(captured?.buffers) ? captured.buffers : null;
      const frames = Array.isArray(captured) ? captured : (captured?.files || []);
      let keyframePath = path.join(outDir, `motion-keyframe-${no}.${frameExt}`);
      if (buffers && buffers.length >= 2 && deps.usePipeEncoding !== false) {
        await encodeFramesViaPipe({
          ffmpegPath: deps.ffmpegPath,
          frames: buffers,
          outPath: clipPath,
          fps,
          frameFormat: imageFormat,
        });
        try {
          fs.writeFileSync(keyframePath, buffers[Math.min(buffers.length - 1, Math.floor(buffers.length / 3))]);
        } catch {}
      } else {
        if (frames.length < 2) throw new Error(`动效镜头 ${no} 抓帧失败。`);
        await encodePngSequenceToMp4({
          ffmpegPath: deps.ffmpegPath,
          framesDir,
          outPath: clipPath,
          fps,
          frameExt,
        });
        try {
          fs.copyFileSync(frames[Math.min(frames.length - 1, Math.floor(frames.length / 3))], keyframePath);
        } catch {}
      }
      if (deps.keepFrames !== true) {
        try { fs.rmSync(framesDir, { recursive: true, force: true }); } catch {}
      }
      clips[i] = {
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
      };
      doneCount += 1;
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => renderOne()));
  if (typeof deps.onProgress === 'function') {
    try {
      deps.onProgress({ stage: 'motion_render', current: scenes.length, total: scenes.length, percent: 95, label: '动效镜头渲染完成' });
    } catch {}
  }
  return { clips, scenes, fps, width, height, outDir, concurrency, virtualClock: useVirtualClock };
}

module.exports = {
  DEFAULT_FPS,
  clampDuration,
  normalizeScene,
  normalizeScenes,
  buildDeterministicClockScript,
  createOfflineRuntimeScript,
  injectDeterministicClock,
  encodePngSequenceToMp4,
  encodeFramesViaPipe,
  renderMotionScenes,
  normalizeTimelineIR,
  evaluateFrame,
  buildOfflineFrameManifest,
};
