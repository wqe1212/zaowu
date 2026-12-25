'use strict';
/**
 * AIGC 专用无限画布真执行服务（M4.2）：
 * 1. 生图抽卡节点：融合上游文字便签、参考垫图与 3D 导演机位台快照/运镜描述，支持中转站真出图与本地电影级双版本对比渲染。
 * 2. 图生视频节点：融合选定视觉画面与 3D 导演台运镜参数，调用远端或本机 FFmpeg 生成真实可播的运镜预览 MP4。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { pathToFileURL } = require('url');
const { execFile, execFileSync } = require('child_process');
const mediaCapabilities = require('../../shared/media-capabilities.cjs');
const { composeCinematicVideoPrompt } = require('../../shared/director-video-prompt.cjs');
const mediaGen = require('./media-gen.cjs');
const ttsEngine = require('./tts-engine.cjs');
const { resolveVoiceForShot, normalizeAudioMode } = require('../../shared/voice-cast.cjs');
const textCreativeEngine = require('./text-creative-engine.cjs');
const workflowRunner = require('./workflow-runner.cjs');
const cliBridge = require('./cli-subscription-bridge.cjs');
const mediaJobRuntime = require('./media-job-runtime.cjs');

// 批次 4：无限画布节点运行态取消控制器表
const activeNodeControllers = new Map();

function createAbortError(message = '用户已取消该画布节点的生成任务。') {
  const err = new Error(message);
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  err.aborted = true;
  return err;
}

function isAbortError(err, signal = null) {
  return Boolean(
    signal?.aborted
    || err?.aborted
    || err?.name === 'AbortError'
    || err?.code === 'ABORT_ERR',
  );
}

function makeRunKey(boardId = 'default-board', nodeId = '') {
  return `${String(boardId || 'default-board')}::${String(nodeId || '')}`;
}

function registerNodeController(boardId = 'default-board', nodeId = '', externalSignal = null) {
  const cleanNodeId = String(nodeId || '').trim();
  const key = makeRunKey(boardId, cleanNodeId);
  const controller = new AbortController();

  const onExternalAbort = () => {
    try { controller.abort(externalSignal?.reason || createAbortError()); } catch {}
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  activeNodeControllers.set(key, controller);
  if (cleanNodeId) activeNodeControllers.set(cleanNodeId, controller);

  const cleanup = () => {
    if (externalSignal) {
      try { externalSignal.removeEventListener('abort', onExternalAbort); } catch {}
    }
    if (activeNodeControllers.get(key) === controller) activeNodeControllers.delete(key);
    if (cleanNodeId && activeNodeControllers.get(cleanNodeId) === controller) activeNodeControllers.delete(cleanNodeId);
  };

  return { controller, signal: controller.signal, cleanup };
}

function cancelInfiniteNode(arg = {}) {
  const isObj = arg && typeof arg === 'object';
  const boardId = isObj ? String(arg.boardId || 'default-board') : 'default-board';
  const cleanNodeId = String(isObj ? (arg.nodeId || '') : (arg || '')).trim();
  const key = makeRunKey(boardId, cleanNodeId);

  let cancelled = false;
  const targets = new Set();
  if (activeNodeControllers.has(key)) targets.add(activeNodeControllers.get(key));
  if (cleanNodeId && activeNodeControllers.has(cleanNodeId)) targets.add(activeNodeControllers.get(cleanNodeId));
  if (cleanNodeId) {
    for (const [k, ctrl] of activeNodeControllers.entries()) {
      if (k.endsWith(`::${cleanNodeId}`)) targets.add(ctrl);
    }
  }

  for (const ctrl of targets) {
    try {
      ctrl.abort(createAbortError('用户已取消该卡片生成任务。'));
      cancelled = true;
    } catch {}
  }

  if (activeNodeControllers.has(key)) activeNodeControllers.delete(key);
  if (cleanNodeId && activeNodeControllers.has(cleanNodeId)) activeNodeControllers.delete(cleanNodeId);
  return { ok: true, cancelled, boardId, nodeId: cleanNodeId };
}

/**
 * [legacy-sync] 同步导出兼容层：被单测/同步调用方直接使用。
 * 其中 ffprobe 探测分支保留 execFileSync 仅用于首次画幅推断；合帧主流程已改用异步写盘。
 */
function resolveCanvasDimensions({ aspectRatio = '', width = 0, height = 0, firstVideoPath = '', ffmpegInfo = null } = {}) {
  const even = (n) => Math.max(64, Math.round(Number(n) / 2) * 2);
  const wNum = Number(width);
  const hNum = Number(height);
  if (Number.isFinite(wNum) && wNum >= 64 && Number.isFinite(hNum) && hNum >= 64) {
    return { width: even(wNum), height: even(hNum), aspectRatio: `${even(wNum)}x${even(hNum)}` };
  }

  const raw = String(aspectRatio || '').trim().toLowerCase();
  const explicit = /^(\d{3,4})\s*[x×]\s*(\d{3,4})$/i.exec(raw);
  if (explicit) {
    return { width: even(explicit[1]), height: even(explicit[2]), aspectRatio: `${even(explicit[1])}x${even(explicit[2])}` };
  }
  if (raw === '9:16' || /9\s*[:：]\s*16/.test(raw) || raw.includes('竖')) {
    return { width: 720, height: 1280, aspectRatio: '9:16' };
  }
  if (raw === '1:1' || /1\s*[:：]\s*1/.test(raw) || raw === 'square' || raw.includes('方')) {
    return { width: 1080, height: 1080, aspectRatio: '1:1' };
  }
  if (raw === '3:4' || /3\s*[:：]\s*4/.test(raw)) {
    return { width: 720, height: 960, aspectRatio: '3:4' };
  }
  if (raw === '4:3' || /4\s*[:：]\s*3/.test(raw)) {
    return { width: 960, height: 720, aspectRatio: '4:3' };
  }
  if (raw === '16:9' || /16\s*[:：]\s*9/.test(raw) || raw.includes('横')) {
    return { width: 1280, height: 720, aspectRatio: '16:9' };
  }

  // 未显式指定画幅时，优先探测首个视频素材实际宽高比（CV08）
  if (firstVideoPath && fs.existsSync(firstVideoPath)) {
    let ffprobePath = ffmpegInfo?.ffprobePath || '';
    if (!ffprobePath && ffmpegInfo?.ffmpegPath) {
      const sibling = path.join(path.dirname(ffmpegInfo.ffmpegPath), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
      if (fs.existsSync(sibling)) ffprobePath = sibling;
    }
    if (ffprobePath && fs.existsSync(ffprobePath)) {
      try {
        const out = execFileSync( // [legacy-sync]
          ffprobePath,
          ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=s=x:p=0', firstVideoPath],
          { encoding: 'utf8', timeout: 5000, windowsHide: true },
        ).trim();
        const m = /^(\d+)x(\d+)$/.exec(out);
        if (m) {
          const vw = Number(m[1]);
          const vh = Number(m[2]);
          if (vw > 0 && vh > 0) {
            if (vh > vw * 1.15) return { width: 720, height: 1280, aspectRatio: '9:16' };
            if (Math.abs(vw - vh) <= Math.max(vw, vh) * 0.08) return { width: 1080, height: 1080, aspectRatio: '1:1' };
            return { width: 1280, height: 720, aspectRatio: '16:9' };
          }
        }
      } catch {}
    }
  }

  return { width: 1280, height: 720, aspectRatio: '16:9' };
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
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

function createSolidPngBuffer(width = 64, height = 36, r = 36, g = 52, b = 84) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y++) {
    const off = y * rowSize;
    raw[off] = 0;
    for (let x = 0; x < width; x++) {
      raw[off + 1 + x * 3] = r;
      raw[off + 2 + x * 3] = g;
      raw[off + 3 + x * 3] = b;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function execFileAsync(bin, args, opts = {}) {
  const { abortSignal = null, signal = null, ...execOpts } = opts || {};
  const effSignal = abortSignal || signal || null;
  if (effSignal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = execFile(
      bin,
      args,
      { windowsHide: true, timeout: 300000, maxBuffer: 16 * 1024 * 1024, ...execOpts },
      (err, stdout, stderr) => {
        if (effSignal) {
          try { effSignal.removeEventListener('abort', onAbort); } catch {}
        }
        if (settled) return;
        settled = true;
        if (effSignal?.aborted) {
          return reject(createAbortError());
        }
        if (err) {
          err.stderr = stderr;
          return reject(err);
        }
        resolve({ stdout, stderr });
      },
    );

    const onAbort = () => {
      try {
        child.kill('SIGKILL');
      } catch {
        try { child.kill(); } catch {}
      }
      if (settled) return;
      settled = true;
      reject(createAbortError());
    };

    if (effSignal) {
      if (effSignal.aborted) {
        onAbort();
      } else {
        effSignal.addEventListener('abort', onAbort, { once: true });
      }
    }
  });
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildVariantHtml({ prompt, shotType, cameraMove, focalMm, styleName, palette, refImageSrc, refDataUrl, variantNo }) {
  const [c1, c2, accent] = palette;
  const imgSrc = String(refImageSrc || refDataUrl || '').trim();
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      width: 1280px; height: 720px; overflow: hidden;
      background: radial-gradient(circle at 30% 25%, ${c2} 0%, ${c1} 68%, #0C0E13 100%);
      color: #F8FAFC; font-family: "Microsoft YaHei", "PingFang SC", sans-serif;
      position: relative; display: flex; flex-direction: column; justify-content: space-between; padding: 48px;
    }
    .ref-bg {
      position: absolute; right: 44px; top: 94px; width: 420px; height: 236px;
      border-radius: 16px; border: 2px solid rgba(255,255,255,0.22); overflow: hidden;
      box-shadow: 0 20px 50px rgba(0,0,0,0.45); background: #141821;
    }
    .ref-bg img { width: 100%; height: 100%; object-fit: cover; display: block; opacity: 0.92; }
    .ref-tag {
      position: absolute; left: 10px; bottom: 10px; padding: 4px 10px; border-radius: 999px;
      background: rgba(0,0,0,0.72); font-size: 13px; color: #E2E8F0;
    }
    .top { display: flex; justify-content: space-between; align-items: center; z-index: 2; }
    .pill { padding: 7px 18px; border-radius: 999px; background: rgba(255,255,255,0.12); border: 1px solid rgba(255,255,255,0.2); font-size: 18px; font-weight: 600; }
    .ver { font-size: 20px; font-weight: 700; color: ${accent}; letter-spacing: .06em; }
    .main { max-width: ${imgSrc ? '690px' : '1100px'}; z-index: 2; display: flex; flex-direction: column; gap: 20px; }
    .style-name { font-size: 22px; color: ${accent}; font-weight: 600; }
    .prompt { font-size: 34px; line-height: 1.48; font-weight: 600; text-shadow: 0 4px 20px rgba(0,0,0,0.5); }
    .meta-row { display: flex; gap: 14px; flex-wrap: wrap; font-size: 17px; color: #CBD5E1; }
    .meta-row span { background: rgba(15,23,42,0.58); padding: 6px 14px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.1); }
    .foot { display: flex; justify-content: space-between; font-size: 15px; opacity: .68; z-index: 2; }
  </style></head><body>
    <div class="top">
      <span class="pill">版本 ${escapeHtml(variantNo)} · ${escapeHtml(styleName)}</span>
      <span class="ver">AIGC 无限画布 · 视觉方案</span>
    </div>
    ${imgSrc ? `<div class="ref-bg"><img src="${escapeHtml(imgSrc)}" /><span class="ref-tag">已锁定上游 3D / 垫图构图</span></div>` : ''}
    <div class="main">
      <div class="style-name">${escapeHtml(shotType || '中景电影构图')} · ${escapeHtml(focalMm || 35)}mm</div>
      <div class="prompt">${escapeHtml(prompt || '温暖生活细节画面，自然光质感')}</div>
      <div class="meta-row">
        <span>运镜建议：${escapeHtml(cameraMove || '自然固定/微推')}</span>
      </div>
    </div>
    <div class="foot">
      <span>造物 ZaoWu · 双版本对比抽卡</span>
      <span>可直接选中作为工作流定稿或送入图生视频</span>
    </div>
  </body></html>`;
}

function fileToSafeImageSrc(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  try {
    return pathToFileURL(path.resolve(filePath)).href;
  } catch {
    return '';
  }
}

async function runInfiniteImageDraw({
  boardId = 'default-board',
  nodeId = 'inf_gen',
  prompt = '',
  refImagePaths = [],
  upstreamImages = [],
  upstreamNodes = [],
  sourceImagePath = '',
  stage3d = null,
  count = 2,
  aspectRatio = '16:9',
  resolution = '',
  mode = '',
  generationMode = '',
  forceLocal = false,
  forceNewSubmit = false,
  model = '',
  modelProviderId = '',
  outDir,
  providerConfig = {},
  renderHtmlToPng,
  sessionObj = null,
  BrowserWindow = null,
  abortSignal = null,
  signal = null,
  fetchImpl = globalThis.fetch,
  onProgress = null,
  onTaskSubmitted = null,
  maxAsyncBudgetMs = undefined,
}) {
  const { signal: effSignal, cleanup } = registerNodeController(boardId, nodeId, abortSignal || signal || null);
  try {
    if (effSignal.aborted) throw createAbortError();

    const assetDir = path.join(outDir, 'assets', String(boardId).replace(/[^a-zA-Z0-9_-]/g, '_'));
    fs.mkdirSync(assetDir, { recursive: true });

    const combinedPrompt = [
      prompt,
      stage3d?.shotType ? `构图景别：${stage3d.shotType}` : '',
      stage3d?.focalMm ? `镜头焦段：${stage3d.focalMm}mm` : '',
      stage3d?.cameraMove ? `运镜趋势：${stage3d.cameraMove}` : '',
      stage3d?.subjectPose ? `人物姿态：${stage3d.subjectPose}` : '',
    ].filter(Boolean).join('；');

    const targetImageModel = String(model || providerConfig.imageModel || '').trim();
    const imgBaseUrl = providerConfig.imageBaseUrl || providerConfig.baseUrl || '';
    const imgApiKey = providerConfig.imageApiKey !== undefined ? providerConfig.imageApiKey : (providerConfig.apiKey || '');
    const imgCustomHeaders = providerConfig.imageCustomHeaders !== undefined ? providerConfig.imageCustomHeaders : (providerConfig.customHeaders || '');
    const imgProviderId = modelProviderId || providerConfig.imageProviderId || providerConfig.providerId || '';
    const imgCaps = mediaCapabilities.resolveImageModelCapabilities(targetImageModel, { baseUrl: imgBaseUrl });

    // CV06：收集上游相连图片卡、3D 机位截图本地路径作为 refImagePaths 传给 media-gen
    const rawRefCandidates = [
      ...(stage3d?.snapshotPath ? [stage3d.snapshotPath] : []),
      ...(Array.isArray(refImagePaths) ? refImagePaths : (refImagePaths ? [refImagePaths] : [])),
      ...(Array.isArray(upstreamImages) ? upstreamImages : []),
      ...(sourceImagePath ? [sourceImagePath] : []),
    ];
    if (Array.isArray(upstreamNodes)) {
      for (const up of upstreamNodes) {
        if (!up || typeof up !== 'object') continue;
        const d = up.data || up;
        if (d.snapshotPath) rawRefCandidates.push(d.snapshotPath);
        if (d.imagePath) rawRefCandidates.push(d.imagePath);
        if (Array.isArray(d.variants) && d.variants.length > 0) {
          const idx = Math.min(Number(d.selectedVariantIndex) || 0, d.variants.length - 1);
          if (d.variants[idx]?.path) rawRefCandidates.push(d.variants[idx].path);
        }
      }
    }
    const maxRefs = Math.max(1, Number(imgCaps.maxRefImages) || 10);
    const collectedRefPaths = typeof mediaGen.normalizeRefImagePaths === 'function'
      ? mediaGen.normalizeRefImagePaths(rawRefCandidates, maxRefs)
      : Array.from(new Set(rawRefCandidates.filter((p) => typeof p === 'string' && p.trim() && fs.existsSync(p.trim())))).slice(0, maxRefs);

    const padRefPath = collectedRefPaths[0] || '';
    const refImageSrc = fileToSafeImageSrc(padRefPath);
    const effectiveMode = String(generationMode || mode || '').trim();
    const effectiveRefsForGen = effectiveMode === 't2i' ? [] : collectedRefPaths;

    const variantSpecs = [
      {
        label: 'A',
        styleName: '写实电影胶片感 · 自然侧逆光',
        palette: ['#1A2234', '#2A3E5E', '#60A5FA'],
        promptBoost: 'Cinematic realistic film still, soft natural window lighting, rich texture',
      },
      {
        label: 'B',
        styleName: '高张力广告色调 · 温暖细节对比',
        palette: ['#281E1E', '#4F342E', '#FBBF24'],
        promptBoost: 'Commercial storytelling photography, warm contrast, expressive close focus',
      },
      {
        label: 'C',
        styleName: '纪实特写质感 · 浅景深层次',
        palette: ['#182628', '#264653', '#2A9D8F'],
        promptBoost: 'Documentary 35mm portrait lens, shallow depth of field, authentic skin texture',
      },
      {
        label: 'D',
        styleName: '黄金时刻逆光 · 温暖电影氛围',
        palette: ['#2B1E1A', '#5C3A21', '#E9C46A'],
        promptBoost: 'Golden hour warm backlight, atmospheric cinema lighting, sharp focus',
      },
    ].slice(0, Math.max(1, Math.min(4, Number(count) || 2)));

    const webTarget = cliBridge.parseWebSessionTarget(imgBaseUrl, targetImageModel);
    const useRemote = !forceLocal && Boolean((imgBaseUrl || webTarget) && targetImageModel);
    const stamp = Date.now().toString(36);
    const variants = [];

    for (let i = 0; i < variantSpecs.length; i++) {
      if (effSignal.aborted) throw createAbortError();
      const spec = variantSpecs[i];
      const outPng = path.join(assetDir, `${nodeId}_${stamp}_${spec.label}.png`);
      let resolvedPng = outPng;
      let source = 'local_storyboard';
      let note = spec.styleName;
      let placeholderReason = forceLocal
        ? '已按用户要求生成本地高清分镜预演图'
        : '未配置外接生图模型，已生成本地分镜占位预演图';
      let refMeta = {};

      if (useRemote) {
        const promptToSend = variantSpecs.length > 1
          ? `${combinedPrompt}. ${spec.promptBoost}`
          : (combinedPrompt || '电影质感写实画面');
        const jobContext = {
          outDir,
          boardId,
          nodeId,
          forceNewSubmit: Boolean(forceNewSubmit),
          params: {
            count: variantSpecs.length,
            variantIndex: i,
            variantLabel: spec.label,
          },
        };
        try {
          const genRes = await mediaGen.callImageGeneration({
            baseUrl: imgBaseUrl,
            apiKey: imgApiKey,
            customHeaders: imgCustomHeaders,
            model: targetImageModel,
            prompt: promptToSend,
            outPngPath: outPng,
            isVertical: aspectRatio === '9:16' || aspectRatio === '3:4' || aspectRatio === '2:3',
            aspectRatio,
            resolution,
            mode: effectiveMode,
            refImagePaths: effectiveRefsForGen,
            userDataDir: providerConfig.userDataDir || '',
            providerId: imgProviderId,
            jobContext,
            sessionObj,
            BrowserWindow,
            renderHtmlToPng,
            abortSignal: effSignal,
            returnMeta: true,
            fetchImpl,
            onProgress,
            ...(Number(maxAsyncBudgetMs) > 0 ? { maxAsyncBudgetMs: Number(maxAsyncBudgetMs) } : {}),
            onTaskSubmitted: typeof onTaskSubmitted === 'function'
              ? (meta) => {
                try {
                  onTaskSubmitted({
                    ...meta,
                    completedVariants: variants.slice(),
                    variantIndex: i,
                  });
                } catch {}
              }
              : null,
          });
          source = webTarget ? 'web_member_image' : 'remote_image';
          note = `${targetImageModel} · ${spec.styleName}`;
          placeholderReason = '';
          if (typeof genRes === 'string' && genRes.trim()) {
            resolvedPng = genRes.trim();
          } else if (genRes && typeof genRes === 'object') {
            const returnedPath = String(genRes.filePath || genRes.path || '').trim();
            if (returnedPath) resolvedPng = returnedPath;
            refMeta = {
              ...(genRes.refImageUsed ? { refImageUsed: true } : {}),
              ...(genRes.refImageUnsupported ? {
                refImageUnsupported: true,
                refImageMessage: genRes.refImageMessage || '',
              } : {}),
            };
          }
        } catch (err) {
          if (isAbortError(err, effSignal)) throw createAbortError();
          // 切片卡 4 P0 铁律：只要 useRemote === true（无论默认槽位还是单卡指定模型），绝不静默吞错吐占位图！
          const detail = String(err?.message || '未知错误').trim();
          const hasStatus = /HTTP\s*\d+/i.test(detail) || Number(err?.httpStatus) > 0;
          const statusPrefix = (!/HTTP\s*\d+/i.test(detail) && Number(err?.httpStatus) > 0)
            ? `HTTP ${err.httpStatus} · `
            : '';
          const wrapped = new Error(`${targetImageModel} 生图失败：${statusPrefix}${detail}`);
          if (err?.code) wrapped.code = err.code;
          if (err?.httpStatus) wrapped.httpStatus = err.httpStatus;
          if (err?.pendingRemote !== undefined) wrapped.pendingRemote = Boolean(err.pendingRemote);
          if (err?.remoteTask) wrapped.remoteTask = err.remoteTask;
          if (err?.isGatewayTimeout !== undefined) wrapped.isGatewayTimeout = Boolean(err.isGatewayTimeout);
          if (err?.retryable !== undefined) wrapped.retryable = Boolean(err.retryable);
          if (err?.mediaJobStatus) wrapped.mediaJobStatus = err.mediaJobStatus;
          if (err?.requiresVerification) wrapped.requiresVerification = true;
          if (err?.fingerprint) wrapped.fingerprint = err.fingerprint;
          if (err?.mediaJobCode) wrapped.mediaJobCode = err.mediaJobCode;
          if (err?.refImageUnsupported || err?.code === 'REF_IMAGE_UNSUPPORTED') {
            wrapped.code = 'REF_IMAGE_UNSUPPORTED';
            wrapped.refImageUnsupported = true;
          }
          wrapped.model = targetImageModel;
          wrapped.providerId = imgProviderId;
          if (!hasStatus && err?.status) wrapped.httpStatus = err.status;
          throw wrapped;
        }
      }

      if (effSignal.aborted) throw createAbortError();
      const isPlaceholder = source === 'local_storyboard';
      if (!fs.existsSync(resolvedPng)) {
        if (typeof onProgress === 'function') {
          try {
            onProgress({
              stage: 'rendering',
              progress: null,
              message: `正在渲染本地分镜构图（方案 ${spec.label}）…`,
            });
          } catch {}
        }
        if (typeof renderHtmlToPng === 'function') {
          const html = buildVariantHtml({
            prompt: prompt || '生活日常情感镜头，细节真实自然',
            shotType: stage3d?.shotType,
            cameraMove: stage3d?.cameraMove,
            focalMm: stage3d?.focalMm,
            styleName: spec.styleName,
            palette: spec.palette,
            refImageSrc,
            variantNo: spec.label,
          });
          const previewDims = mediaCapabilities.resolvePixelDimensions({
            aspectRatio: aspectRatio || '16:9',
            resolution: resolution || '1K',
          });
          const w = previewDims.width;
          const h = previewDims.height;
          await renderHtmlToPng(html, resolvedPng, w, h);
        } else {
          await fs.promises.writeFile(resolvedPng, createSolidPngBuffer(64, 36, 36 + i * 24, 52, 84));
        }
      }

      const probed = mediaGen.probeLocalImageDimensions(resolvedPng);
      const probedW = Number(probed?.width) || 0;
      const probedH = Number(probed?.height) || 0;
      const inferredRatio = probedW > 0 && probedH > 0
        ? mediaCapabilities.closestStandardRatio(probedW, probedH)
        : '';

      variants.push({
        shotNo: i + 1,
        label: `方案 ${spec.label}`,
        mediaKind: 'image',
        path: resolvedPng,
        source,
        note,
        promptUsed: combinedPrompt,
        ...(probedW > 0 && probedH > 0 ? { actualWidth: probedW, actualHeight: probedH, ratio: inferredRatio } : {}),
        ...refMeta,
        ...(isPlaceholder ? { _placeholder: true, placeholderReason } : {}),
      });
    }

    const allPlaceholder = variants.length > 0 && variants.every((v) => v._placeholder === true);
    const primaryDims = variants[0]?.actualWidth > 0 && variants[0]?.actualHeight > 0
      ? {
          actualWidth: variants[0].actualWidth,
          actualHeight: variants[0].actualHeight,
          inferredRatio: variants[0].ratio || '',
        }
      : {};
    return {
      variants,
      combinedPrompt,
      usedRefPath: padRefPath,
      refImagePaths: collectedRefPaths,
      modeUsed: effectiveMode || (effectiveRefsForGen.length > 0 ? imgCaps.defaultRefMode : 't2i'),
      ...primaryDims,
      ...(allPlaceholder ? { _placeholder: true, placeholderReason: variants[0]?.placeholderReason || '本地分镜占位预演图' } : {}),
    };
  } finally {
    cleanup();
  }
}

function resolveMotionFilter(cameraMove = '', width = 1280, height = 720, totalFrames = 96) {
  const m = String(cameraMove);
  const size = `${width}x${height}`;
  const d = Math.max(24, Number(totalFrames) || 96);
  if (/推|Dolly/i.test(m)) {
    return `zoompan=z='min(zoom+0.0024,1.24)':d=${d}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${size}:fps=24`;
  }
  if (/横移|Truck|Pan/i.test(m)) {
    return `zoompan=z='1.18':d=${d}:x='(iw-iw/zoom)*on/${d}':y='ih/2-(ih/zoom/2)':s=${size}:fps=24`;
  }
  if (/拉|远/i.test(m)) {
    return `zoompan=z='max(1.24-on*0.0024,1.0)':d=${d}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${size}:fps=24`;
  }
  if (/手持|晃/i.test(m)) {
    return `zoompan=z='1.12':d=${d}:x='iw/2-(iw/zoom/2)+sin(on*0.35)*12':y='ih/2-(ih/zoom/2)+cos(on*0.25)*8':s=${size}:fps=24`;
  }
  return `zoompan=z='1.08':d=${d}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${size}:fps=24`;
}

async function runInfiniteVideoClip({
  boardId = 'default-board',
  nodeId = 'inf_vid',
  sourceImagePath = '',
  cameraMove = '缓慢前推（Dolly In）',
  prompt = '',
  durationSec = 4,
  aspectRatio = '16:9',
  width = 0,
  height = 0,
  outDir,
  ffmpegInfo,
  renderHtmlToPng,
  abortSignal = null,
  signal = null,
}) {
  const { signal: effSignal, cleanup } = registerNodeController(boardId, nodeId, abortSignal || signal || null);
  try {
    if (effSignal.aborted) throw createAbortError();
    if (!ffmpegInfo?.ok || !ffmpegInfo.ffmpegPath) {
      throw new Error('需要本机 FFmpeg 支持才能渲染运镜预览 MP4，请在模型中心指定 ffmpeg.exe。');
    }
    const assetDir = path.join(outDir, 'assets', String(boardId).replace(/[^a-zA-Z0-9_-]/g, '_'));
    fs.mkdirSync(assetDir, { recursive: true });

    const dims = resolveCanvasDimensions({ aspectRatio, width, height });
    const dur = Math.max(1, Math.min(30, Number(durationSec) || 4));
    let imgInput = sourceImagePath && fs.existsSync(sourceImagePath) ? sourceImagePath : '';
    let usedPlaceholderSeed = false;
    if (!imgInput) {
      imgInput = path.join(assetDir, `${nodeId}_seed.png`);
      if (typeof renderHtmlToPng === 'function') {
        usedPlaceholderSeed = true;
        const html = buildVariantHtml({
          prompt: prompt || '3D 运镜预览片段底图',
          cameraMove,
          styleName: '动态分镜预览',
          palette: ['#182032', '#2B3E5E', '#38BDF8'],
          variantNo: 'V1',
        });
        await renderHtmlToPng(html, imgInput, dims.width, dims.height);
      } else {
        throw new Error('请先连接一张参考图、抽卡图或 3D 机位快照后再生成动态视频片段。');
      }
    }

    if (effSignal.aborted) throw createAbortError();
    const outMp4 = path.join(assetDir, `${nodeId}_${Date.now().toString(36)}.mp4`);
    const totalFrames = Math.max(24, Math.round(dur * 24));
    const vf = `scale=${dims.width}:${dims.height}:force_original_aspect_ratio=decrease,pad=${dims.width}:${dims.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,${resolveMotionFilter(cameraMove, dims.width, dims.height, totalFrames)},format=yuv420p`;

    await execFileAsync(ffmpegInfo.ffmpegPath, [
      '-y',
      '-loop', '1',
      '-i', imgInput,
      '-vf', vf,
      '-t', String(dur),
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '22',
      '-movflags', '+faststart',
      outMp4,
    ], { abortSignal: effSignal });

    return {
      videoPath: outMp4,
      durationSec: dur,
      width: dims.width,
      height: dims.height,
      cameraMove,
      sourceImagePath: imgInput,
      routeUsed: 'motion',
      badgeText: '本机 FFmpeg 动态运镜片段',
      ...(usedPlaceholderSeed ? { _placeholder: true, placeholderReason: '无上游参考图，使用内置动态分镜占位底图渲染' } : {}),
    };
  } finally {
    cleanup();
  }
}

/**
 * 文本 / 分镜设定节点真实生成（支持在线文本大模型与内置结构化编排引擎兜底）
 */
async function runInfiniteTextGen({
  boardId = 'default-board',
  nodeId = 'inf_text',
  prompt = '',
  refTexts = [],
  providerConfig = {},
  abortSignal = null,
  signal = null,
  fetchImpl = globalThis.fetch,
}) {
  const { signal: effSignal, cleanup } = registerNodeController(boardId, nodeId, abortSignal || signal || null);
  try {
    if (effSignal.aborted) throw createAbortError();
    const combined = [prompt, ...(Array.isArray(refTexts) ? refTexts : [])].filter(Boolean).join('\n\n');
    if (!combined.trim()) {
      throw new Error('请先填写提示词或连接上游灵感卡');
    }
    if (
      providerConfig?.llmModel
      && (providerConfig?.baseUrl || cliBridge.parseCliTarget(providerConfig.baseUrl, providerConfig.llmModel, providerConfig.apiProtocol))
    ) {
      const res = await workflowRunner.callChatCompletion({
        baseUrl: providerConfig.baseUrl,
        apiKey: providerConfig.apiKey || '',
        model: providerConfig.llmModel,
        apiProtocol: providerConfig.apiProtocol || 'auto',
        customChatPath: providerConfig.customChatPath || '',
        customHeaders: providerConfig.customHeaders || '',
        sessionKey: 'infinite_text_node',
        systemPrompt: '你是造物资深影视编剧与分镜师。请依据输入要求输出干净凝练、画面感极强的中文分镜与剧情文本，不要输出多余客套或 Markdown 代码块包裹。',
        userPrompt: combined,
        expectJson: false,
        preferStream: false,
        abortSignal: effSignal,
        signal: effSignal,
        fetchImpl,
      });
      if (effSignal.aborted) throw createAbortError();
      const text = workflowRunner.stripProtocolMarkers(res?.content || '').trim();
      if (text) return { text, modelUsed: providerConfig.llmModel };
    }
    // U306：未调用远端在线模型而回退内置结构化初稿时，显式透传 _placeholder: true
    return {
      text: `【分镜构思初稿】\n主题意图：${combined.slice(0, 120)}\n\n镜 01（远景·自然光）：交待环境空间与生活气息。\n镜 02（中近景·缓推）：聚焦人物手部或眼神细节，情绪递进。\n镜 03（特写·定格留白）：突出核心道具与余韵。`,
      modelUsed: '内置编排引擎',
      _placeholder: true,
      placeholderReason: '未配置在线文本大模型，返回内置结构化分镜占位初稿',
    };
  } finally {
    cleanup();
  }
}

/**
 * 音频 / 配音节点真实 TTS 合成（支持 windows-tts-native / edge-tts-free / 外部 /v1/audio/speech）
 */
async function runInfiniteAudioGen({
  boardId = 'default-board',
  nodeId = 'inf_audio',
  text = '',
  voice = '',
  roleName = '',
  speaker = '',
  title = '',
  emotion = '',
  speed = undefined,
  voiceCast = [],
  speechRate = '+0%',
  outDir,
  providerConfig = {},
  ffmpegInfo = { ok: false },
  forceNewSubmit = false,
  abortSignal = null,
  signal = null,
  fetchImpl = globalThis.fetch,
}) {
  const { signal: effSignal, cleanup } = registerNodeController(boardId, nodeId, abortSignal || signal || null);
  try {
    if (effSignal.aborted) throw createAbortError();
    const clean = String(text || '').trim();
    if (!clean) throw new Error('请填写需要配音的台词或旁白文本');
    const resolvedCast = resolveVoiceForShot(
      { roleName, speaker: speaker || title, voice },
      voiceCast,
      {
        defaultVoiceId: providerConfig?.ttsVoiceId || providerConfig?.ttsDefaultVoiceId || providerConfig?.defaultVoiceId || '',
        speed: speed !== undefined ? speed : providerConfig?.ttsSpeed,
        emotion: emotion || providerConfig?.ttsEmotion || '',
      },
    );
    const effectiveProviderCfg = { ...(providerConfig || {}) };
    if (resolvedCast.matched && resolvedCast.modelId && !effectiveProviderCfg.ttsModel) {
      effectiveProviderCfg.ttsModel = resolvedCast.modelId;
    }
    const configuredTts = Boolean(
      effectiveProviderCfg?.ttsProviderId
      || effectiveProviderCfg?.ttsBaseUrl
      || effectiveProviderCfg?.ttsProtocol
      || (effectiveProviderCfg?.ttsModel && effectiveProviderCfg.ttsModel !== 'edge-tts-free'),
    );
    const explicitVoice = String(voice || '').trim();
    const effectiveVoice = explicitVoice
      || resolvedCast.voiceId
      || (configuredTts ? '' : 'zh-CN-XiaoxiaoNeural');
    const assetDir = path.join(outDir, 'assets', String(boardId).replace(/[^a-zA-Z0-9_-]/g, '_'));
    fs.mkdirSync(assetDir, { recursive: true });
    const ttsModel = String(effectiveProviderCfg.ttsModel || resolvedCast.modelId || '').trim();
    const ttsProviderId = String(effectiveProviderCfg.ttsProviderId || resolvedCast.providerId || '').trim();
    const ttsBaseUrl = String(effectiveProviderCfg.ttsBaseUrl || effectiveProviderCfg.baseUrl || '').trim();
    const scope = {
      kind: 'audio',
      outDir,
      boardId,
      nodeId,
      model: ttsModel,
      providerId: ttsProviderId,
      baseUrl: ttsBaseUrl,
      prompt: clean,
      params: {
        voice: effectiveVoice,
        roleName: String(resolvedCast.roleName || roleName || speaker || title || ''),
        speaker: String(speaker || ''),
        title: String(title || ''),
        emotion: String(resolvedCast.emotion || effectiveProviderCfg.ttsEmotion || ''),
        speed: resolvedCast.speed !== undefined ? resolvedCast.speed : (effectiveProviderCfg.ttsSpeed !== undefined ? effectiveProviderCfg.ttsSpeed : null),
        speechRate: String(speechRate || ''),
        ttsModel,
        ttsProviderId,
        ttsProtocol: String(effectiveProviderCfg.ttsProtocol || ''),
        ttsEndpoint: String(effectiveProviderCfg.ttsEndpoint || '').split(/[?#]/)[0],
      },
      inputFiles: [],
    };
    const audioResult = await mediaJobRuntime.runGuardedMediaJob({
      scope,
      forceNewSubmit: Boolean(forceNewSubmit),
      signal: effSignal,
      plannedArtifacts: [],
      submit: async () => {
        const res = await ttsEngine.synthesizeShotAudio({
          shot: {
            shotNo: nodeId,
            narration: clean,
            voice: effectiveVoice,
            speechRate,
            voiceCastSpeed: resolvedCast.speed,
            emotion: resolvedCast.emotion,
            roleName: resolvedCast.roleName || roleName || speaker || title,
            durationSec: 5,
          },
          index: 0,
          outDir: assetDir,
          providerConfig: effectiveProviderCfg,
          ffmpegPath: ffmpegInfo?.ffmpegPath || '',
          ffprobePath: ffmpegInfo?.ffprobePath || '',
          abortSignal: effSignal,
          fetchImpl,
        });
        const result = {
          audioPath: res.audioPath,
          durationSec: res.durationSec,
          engineUsed: res.engineUsed,
          text: clean,
        };
        return {
          result,
          artifacts: res.audioPath ? [{ role: 'primary', path: res.audioPath }] : [],
        };
      },
    });
    return audioResult;
  } finally {
    cleanup();
  }
}

/**
 * 视频节点双方式真实生成（I-21 ~ I-25）：
 * - route='model'（视频模型直出）：必须已配置视频模型，真实走 submit+poll API，未配直报「未配置视频模型」
 * - route='llm'（大模型渲染）：文本模型规划卡片 / 动效 HTML，通过 Chromium + FFmpeg 渲染出真实 MP4
 * - route='motion'（本机运镜片）：静图推拉摇移，明确标记「本机 FFmpeg 动态运镜片段」
 */
async function runInfiniteVideoNode({
  boardId = 'default-board',
  nodeId = 'inf_vid',
  route = 'model',
  model = '',
  modelProviderId = '',
  prompt = '',
  sourceImagePath = '',
  firstFramePath = '',
  lastFramePath = '',
  refImagePaths = [],
  videoMode = '',
  mode = '',
  generationMode = '',
  resolution = '',
  generateAudio = undefined,
  forceLocal = false,
  forceNewSubmit = false,
  cameraMove = '缓慢前推（Dolly In）',
  shotSize = '',
  scenePrompt = '',
  moodPrompt = '',
  actionBeats = '',
  audioPrompt = '',
  fps = undefined,
  seed = undefined,
  negativePrompt = '',
  customParams = null,
  durationSec = 4,
  duration = undefined,
  aspectRatio = '16:9',
  outDir,
  providerConfig = {},
  ffmpegInfo = { ok: false },
  renderHtmlToPng,
  captureAnimationFrames,
  sessionObj = null,
  BrowserWindow = null,
  abortSignal = null,
  signal = null,
  fetchImpl = globalThis.fetch,
  onProgress = null,
  onTaskSubmitted = null,
  maxAsyncBudgetMs = undefined,
}) {
  const { signal: effSignal, cleanup } = registerNodeController(boardId, nodeId, abortSignal || signal || null);
  try {
    if (effSignal.aborted) throw createAbortError();
    const assetDir = path.join(outDir, 'assets', String(boardId).replace(/[^a-zA-Z0-9_-]/g, '_'));
    fs.mkdirSync(assetDir, { recursive: true });

    const effectiveDuration = duration !== undefined && duration !== '' ? duration : durationSec;
    const effectiveVideoMode = String(generationMode || videoMode || mode || '').trim();
    const effFirstFrame = firstFramePath || sourceImagePath || (Array.isArray(refImagePaths) ? refImagePaths[0] || '' : '');

    if (route === 'model' && !forceLocal) {
      const targetVideoModel = String(model || providerConfig?.videoModel || '').trim();
      const vidBaseUrl = providerConfig?.videoBaseUrl || providerConfig?.baseUrl || '';
      const vidApiKey = providerConfig?.videoApiKey !== undefined ? providerConfig.videoApiKey : (providerConfig?.apiKey || '');
      const vidCustomHeaders = providerConfig?.videoCustomHeaders !== undefined ? providerConfig.videoCustomHeaders : (providerConfig?.customHeaders || '');
      const vidProviderId = modelProviderId || providerConfig?.videoProviderId || providerConfig?.providerId || '';
      const isWebVideo = Boolean(cliBridge.parseWebSessionTarget(vidBaseUrl, targetVideoModel));
      if (!targetVideoModel || (!vidBaseUrl && !isWebVideo)) {
        throw new Error('未配置视频模型');
      }
      const outMp4 = path.join(assetDir, `${nodeId}_api_${Date.now().toString(36)}.mp4`);
      const jobContext = {
        outDir,
        boardId,
        nodeId,
        forceNewSubmit: Boolean(forceNewSubmit),
        params: { route: 'model' },
      };
      const enrichedPrompt = composeCinematicVideoPrompt({
        prompt,
        durationSec: effectiveDuration,
        shotSize,
        cameraMove,
        scenePrompt,
        moodPrompt,
        actionBeats,
        audioPrompt,
      }) || prompt || '电影质感写实画面镜头';
      const res = await mediaGen.callVideoGeneration({
        baseUrl: vidBaseUrl,
        apiKey: vidApiKey,
        customHeaders: vidCustomHeaders,
        model: targetVideoModel,
        prompt: enrichedPrompt,
        imagePath: effFirstFrame,
        firstFramePath: effFirstFrame,
        lastFramePath: lastFramePath || '',
        refImagePaths: Array.isArray(refImagePaths) ? refImagePaths : (effFirstFrame ? [effFirstFrame] : []),
        videoMode: effectiveVideoMode,
        durationSec: effectiveDuration,
        aspectRatio,
        resolution,
        generateAudio,
        fps,
        seed,
        negativePrompt,
        cameraMove,
        customParams,
        outMp4Path: outMp4,
        ffmpegPath: ffmpegInfo?.ffmpegPath || '',
        ffprobePath: ffmpegInfo?.ffprobePath || '',
        userDataDir: providerConfig.userDataDir || '',
        providerId: vidProviderId,
        jobContext,
        sessionObj,
        BrowserWindow,
        abortSignal: effSignal,
        fetchImpl,
        onProgress,
        onTaskSubmitted,
        ...(Number(maxAsyncBudgetMs) > 0 ? { maxAsyncBudgetMs: Number(maxAsyncBudgetMs) } : {}),
      });
      return {
        videoPath: res.videoPath,
        durationSec: Number(res.durationSec) || (Number(effectiveDuration) > 0 ? Number(effectiveDuration) : 5),
        requestedDurationSec: res.requestedDurationSec !== undefined ? res.requestedDurationSec : effectiveDuration,
        ...(Number(res.actualDurationSec) > 0 ? { actualDurationSec: Number(res.actualDurationSec) } : {}),
        routeUsed: 'model',
        videoModeUsed: effectiveVideoMode || res.videoModeUsed || '',
        badgeText: targetVideoModel,
      };
    }

    const numericDur = Number(effectiveDuration) > 0 ? Number(effectiveDuration) : 4;
    if (route === 'llm' && !forceLocal) {
      if (!ffmpegInfo?.ok || !ffmpegInfo.ffmpegPath) {
        throw new Error('需要本机 FFmpeg 支持才能执行「大模型渲染」压制 MP4。');
      }
      const outMp4 = path.join(assetDir, `${nodeId}_llm_${Date.now().toString(36)}.mp4`);
      const isVert = aspectRatio === '9:16' || aspectRatio === '3:4' || aspectRatio === '2:3';
      const outW = isVert ? 1080 : (aspectRatio === '1:1' ? 1080 : 1920);
      const outH = isVert ? 1920 : (aspectRatio === '1:1' ? 1080 : 1080);

      let cards = [{ tag: '场景画面', heading: (prompt || '造物大模型视觉渲染').slice(0, 26), body: prompt || '以文字排版、景别层次与代码动画直接生成高清视频画面。' }];
      if (
        providerConfig?.llmModel
        && (providerConfig?.baseUrl || cliBridge.parseCliTarget(providerConfig.baseUrl, providerConfig.llmModel, providerConfig.apiProtocol))
      ) {
        try {
          const llm = await workflowRunner.callChatCompletion({
            baseUrl: providerConfig.baseUrl,
            apiKey: providerConfig.apiKey || '',
            model: providerConfig.llmModel,
            apiProtocol: providerConfig.apiProtocol || 'auto',
            customChatPath: providerConfig.customChatPath || '',
            customHeaders: providerConfig.customHeaders || '',
            sessionKey: `inf_llm_vid_${nodeId}`,
            systemPrompt: '将以下视频画面描述拆为 2~3 张动效卡片 JSON：{ "cards": [{ "tag": "...", "heading": "...", "body": "..." }] }',
            userPrompt: prompt || '温暖纪实镜头动态预览',
            expectJson: true,
            preferStream: false,
            abortSignal: effSignal,
            signal: effSignal,
            fetchImpl,
          });
          const parsed = workflowRunner.extractJsonObject(llm.content);
          if (Array.isArray(parsed?.cards) && parsed.cards.length > 0) {
            cards = parsed.cards.slice(0, 4);
          }
        } catch (err) {
          if (isAbortError(err, effSignal)) throw createAbortError();
        }
      }

      if (effSignal.aborted) throw createAbortError();
      const html = textCreativeEngine.buildMotionShowcaseHtml({
        title: (prompt || '造物视觉动效').slice(0, 28),
        subtitle: '大模型代码动效渲染',
        cards,
        dark: true,
        width: outW,
        height: outH,
      });

      if (typeof captureAnimationFrames === 'function') {
        const res = await textCreativeEngine.renderHtmlAnimationToMp4({
          html,
          outMp4Path: outMp4,
          durationSec: Number(numericDur) || 6,
          fps: 20,
          width: outW,
          height: outH,
          ffmpegPath: ffmpegInfo.ffmpegPath,
          captureAnimationFrames,
          onProgress,
        });
        return {
          videoPath: res.mp4Path,
          durationSec: res.durationSec,
          routeUsed: 'llm',
          badgeText: '大模型渲染',
        };
      }
    }

    // fallback / route === 'motion' / forceLocal
    if (typeof onProgress === 'function') {
      try {
        onProgress({
          stage: 'rendering',
          progress: null,
          message: '正在渲染本机动态运镜 MP4…',
        });
      } catch {}
    }
    return await runInfiniteVideoClip({
      boardId,
      nodeId,
      sourceImagePath: effFirstFrame,
      cameraMove,
      prompt,
      durationSec: numericDur,
      aspectRatio,
      outDir,
      ffmpegInfo,
      renderHtmlToPng,
      abortSignal: effSignal,
    });
  } finally {
    cleanup();
  }
}

/**
 * 合成成片节点：将上游视频片段与配音音轨真实合成为完整 MP4 (I-27 / CV08 动态分辨率 + 批次 4 真取消)
 */
function probeHasAudioStreamAsync(ffprobePath, filePath) {
  return new Promise((resolve) => {
    if (!ffprobePath || !filePath || !fs.existsSync(filePath)) {
      resolve(false);
      return;
    }
    const { execFile } = require('child_process');
    execFile(
      ffprobePath,
      ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', filePath],
      { encoding: 'utf8', timeout: 5000, windowsHide: true },
      (err, stdout) => {
        if (err) {
          resolve(false);
          return;
        }
        resolve(String(stdout || '').trim().toLowerCase().includes('audio'));
      },
    );
  });
}

async function runInfiniteComposeGen({
  boardId = 'default-board',
  nodeId = 'inf_compose',
  videoPaths = [],
  audioPaths = [],
  sfxTracks = [],
  audioMode = '',
  aspectRatio = '',
  ratio = '',
  width = 0,
  height = 0,
  transition = '',
  transitionDurationSec = 0.4,
  ducking = true,
  burnSubtitles = false,
  outDir,
  ffmpegInfo = { ok: false },
  abortSignal = null,
  signal = null,
  onProgress = null,
}) {
  const { signal: effSignal, cleanup } = registerNodeController(boardId, nodeId, abortSignal || signal || null);
  try {
    if (effSignal.aborted) throw createAbortError();
    if (!ffmpegInfo?.ok || !ffmpegInfo.ffmpegPath) {
      throw new Error('需要本机 FFmpeg 才能执行成片合成，请在模型中心配置 ffmpeg.exe。');
    }
    const validVideos = (videoPaths || []).filter((p) => p && fs.existsSync(p));
    if (validVideos.length === 0) {
      throw new Error('请先在左侧连入至少一张已完成生成的视频卡再合成成片');
    }
    if (validVideos.length !== videoPaths.length) {
      throw new Error('部分输入视频不存在或已移动，请先恢复这些已有文件，再重试完整合成。');
    }

    const assetDir = path.join(outDir, 'assets', String(boardId).replace(/[^a-zA-Z0-9_-]/g, '_'));
    fs.mkdirSync(assetDir, { recursive: true });
    const outFileName = `${nodeId}_final_${Date.now().toString(36)}.mp4`;
    const validAudios = (audioPaths || []).filter((p) => p && fs.existsSync(p));

    const emitComposeProgress = (phase, message, percent) => {
      if (typeof onProgress === 'function') {
        try { onProgress({ phase, message, percent }); } catch {}
      }
    };
    emitComposeProgress('prepare', `正在拼接 ${validVideos.length} 段视频...`, 20);

    // 统一收敛复用 ffmpeg-composer.cjs（消灭重复拼接实现，并继承分段指纹缓存、闪避混音与精准画幅适配）
    const ffmpegComposer = require('./ffmpeg-composer.cjs');
    const dims = resolveCanvasDimensions({
      aspectRatio: aspectRatio || ratio || '',
      width,
      height,
      firstVideoPath: validVideos[0],
      ffmpegInfo,
    });
    const outW = dims.width;
    const outH = dims.height;

    const normAudioMode = String(audioMode || '').trim()
      ? normalizeAudioMode(audioMode, 'tts_override')
      : '';
    const ffprobePath = ffmpegInfo.ffprobePath || '';
    const videoDurations = await Promise.all(
      validVideos.map((vp) => ffmpegComposer.probeDurationSec(ffprobePath, vp)),
    );
    const hasAnyNativeAudio = (await Promise.all(
      validVideos.map((vp) => probeHasAudioStreamAsync(ffprobePath, vp)),
    )).some(Boolean);

    // 准备统一音轨参数：支持 keep_native / mix_native_bgm / tts_override
    let mergedAudioPath = validAudios[0] || '';
    if (validAudios.length > 1 && normAudioMode !== 'keep_native') {
      const audioConcatTxt = path.join(assetDir, `${nodeId}_audio_concat.txt`);
      await fs.promises.writeFile(audioConcatTxt, validAudios.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'), 'utf8');
      mergedAudioPath = path.join(assetDir, `${nodeId}_merged_audio.m4a`);
      await execFileAsync(ffmpegInfo.ffmpegPath, [
        '-y',
        '-f', 'concat', '-safe', '0', '-i', audioConcatTxt,
        '-c:a', 'aac', '-b:a', '128k',
        mergedAudioPath,
      ], { abortSignal: effSignal });
    }

    const shots = validVideos.map((vp, idx) => ({
      shotNo: idx + 1,
      durationSec: videoDurations[idx] > 0.2 ? Number(videoDurations[idx].toFixed(2)) : 4,
      narration: '',
    }));
    const videoClips = validVideos.map((vp, idx) => ({
      shotIndex: idx,
      shotNo: idx + 1,
      path: vp,
      mediaKind: 'video',
      noLoop: true,
    }));

    const composerAudioMode = normAudioMode === 'keep_native'
      ? 'video_native'
      : (normAudioMode === 'mix_native_bgm'
        ? (mergedAudioPath ? 'mix_native_bgm' : 'video_native')
        : 'video_native');

    const isTtsOverride = Boolean((normAudioMode === 'tts_override' || !normAudioMode) && mergedAudioPath);
    const useMixBgm = normAudioMode === 'mix_native_bgm' && Boolean(mergedAudioPath);
    const tempComposeName = isTtsOverride ? `${nodeId}_vidbase_${Date.now().toString(36)}.mp4` : outFileName;

    const composed = await ffmpegComposer.composeFilm({
      ffmpegPath: ffmpegInfo.ffmpegPath,
      ffprobePath,
      projectTitle: `无限画布成片-${nodeId}`,
      shots,
      videoClips,
      voiceTracks: [],
      bgmPath: useMixBgm ? mergedAudioPath : '',
      bgmVolume: useMixBgm ? 0.32 : null,
      sfxTracks,
      ducking,
      transition,
      transitionDurationSec,
      burnSubtitles,
      audioMode: useMixBgm ? 'mix_native_bgm' : composerAudioMode,
      width: outW,
      height: outH,
      aspectRatio: dims.aspectRatio || aspectRatio || ratio || '',
      outDir: assetDir,
      outputFileName: tempComposeName,
      segmentCacheDir: path.join(assetDir, '.segment-cache'),
      abortSignal: effSignal,
      onProgress: (ev) => {
        emitComposeProgress(ev?.stage || 'encode', ev?.progressText || '正在合成成片...', ev?.progressPercent || 60);
      },
    });

    let finalVideoPath = composed.mp4Path;
    if (isTtsOverride) {
      // 外置配音覆盖模式：复用 composeFilm 的增量缓存拼好的视频流（-c:v copy），再按 -shortest 精确收尾
      finalVideoPath = path.join(assetDir, outFileName);
      emitComposeProgress('mux', '正在混音压制成片...', 88);
      await execFileAsync(ffmpegInfo.ffmpegPath, [
        '-y',
        '-i', composed.mp4Path,
        '-i', mergedAudioPath,
        '-map', '0:v:0',
        '-map', '1:a:0',
        '-c:v', 'copy',
        '-c:a', 'aac', '-b:a', '128k',
        '-shortest',
        '-movflags', '+faststart',
        finalVideoPath,
      ], { abortSignal: effSignal });
      try { fs.unlinkSync(composed.mp4Path); } catch {}
    }

    const effectiveAudioModeUsed = normAudioMode || (mergedAudioPath ? 'tts_override' : 'keep_native');
    emitComposeProgress('done', '成片合成完成', 100);

    return {
      videoPath: finalVideoPath,
      clipCount: validVideos.length,
      audioIncluded: normAudioMode === 'keep_native' ? hasAnyNativeAudio : Boolean(mergedAudioPath || hasAnyNativeAudio),
      audioModeUsed: effectiveAudioModeUsed,
      width: composed.width || outW,
      height: composed.height || outH,
      aspectRatio: dims.aspectRatio,
      cacheStats: composed.cacheStats,
    };
  } finally {
    cleanup();
  }
}

function normalizeSnapshotPayload({ boardId = 'default-board', nodeId = 'inf_3d', dataUrl = '', outDir }) {
  const m = /^data:image\/(png|jpeg|webp);base64,(.+)$/i.exec(String(dataUrl || '').trim());
  if (!m) throw new Error('无效的 3D 视口快照图像数据。');
  const assetDir = path.join(outDir, 'assets', String(boardId).replace(/[^a-zA-Z0-9_-]/g, '_'));
  const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
  const outPath = path.join(assetDir, `${nodeId}_snapshot_${Date.now().toString(36)}.${ext}`);
  return { assetDir, outPath, buffer: Buffer.from(m[2], 'base64') };
}

async function saveDataUrlSnapshotAsync(payload = {}) {
  const { assetDir, outPath, buffer } = normalizeSnapshotPayload(payload);
  await fs.promises.mkdir(assetDir, { recursive: true });
  await fs.promises.writeFile(outPath, buffer);
  return outPath;
}

// [legacy-sync] 同步兼容导出：旧调用方/单测仍在用；IPC 主路径已切到 saveDataUrlSnapshotAsync
function saveDataUrlSnapshot(payload = {}) {
  const { assetDir, outPath, buffer } = normalizeSnapshotPayload(payload);
  fs.mkdirSync(assetDir, { recursive: true }); // [legacy-sync]
  fs.writeFileSync(outPath, buffer); // [legacy-sync]
  return outPath;
}

module.exports = {
  createSolidPngBuffer,
  resolveCanvasDimensions,
  cancelInfiniteNode,
  cancelNode: cancelInfiniteNode,
  runInfiniteImageDraw,
  runInfiniteVideoClip,
  runInfiniteTextGen,
  runInfiniteAudioGen,
  runInfiniteVideoNode,
  runInfiniteComposeGen,
  saveDataUrlSnapshot,
  saveDataUrlSnapshotAsync,
};
