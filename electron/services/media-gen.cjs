'use strict';
/**
 * 视觉资产与多模态画面生成服务（M3）：
 * 优先级严格贴合团队真实工作流：
 * 1. 若用户提供了已有素材文件夹（assetFolder），优先使用里面的实拍图片 / 视频片段（零重复造轮子）；
 * 2. 若模型中心配置了生图模型（imageModel），调用中转站 /v1/images/edits（携带参考图）或 /v1/images/generations 产出真实 AI 分镜图；
 * 3. 若未配生图额度或单镜生图失败，自动使用高质量分镜画面渲染器生成分镜帧并显式标记 _placeholder: true。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { stripKnownEndpointSuffix, applyGatewayHeaders } = require('../../shared/gateway-headers.cjs');
const { normalizeShot } = require('../../shared/shot-normalizer.cjs');
const mediaCapabilities = require('../../shared/media-capabilities.cjs');
const cliImageGen = require('./cli-image-gen.cjs');

let usageLedger = null;
try {
  usageLedger = require('./usage-ledger.cjs');
} catch {
  usageLedger = null;
}

let costRouter = null;
try {
  costRouter = require('./cost-router.cjs');
} catch {
  costRouter = null;
}

let providerQueueMod = null;
try {
  providerQueueMod = require('./provider-queue.cjs');
} catch {
  providerQueueMod = null;
}

let comfyAdapterMod = null;
try {
  comfyAdapterMod = require('../../shared/comfyui-adapter.cjs');
} catch {
  comfyAdapterMod = null;
}

/**
 * 安全解包媒体生成返回值（修 B4）：
 * 兼容字符串路径与 { filePath, path, videoPath, imagePath } 对象契约。
 */
function extractMediaPath(res) {
  if (!res) return '';
  if (typeof res === 'string') return res.trim();
  if (typeof res === 'object') {
    const candidate = res.filePath || res.path || res.videoPath || res.imagePath || res.outputPath || '';
    return typeof candidate === 'string' ? candidate.trim() : '';
  }
  return '';
}

/**
 * 持久化与读取 Idempotency-Key 至本地任务表（修 B5），
 * 便于遇到网关 502/503/504 时只做幂等状态查询，绝不二次 POST 扣费。
 */
function getIdempotencyStorePath(userDataDir) {
  return path.join(String(userDataDir || ''), 'media-idempotency.json');
}

function readIdempotencyRecord(userDataDir, idempotencyKey) {
  if (!userDataDir || !idempotencyKey) return null;
  try {
    const file = getIdempotencyStorePath(userDataDir);
    if (!fs.existsSync(file)) return null;
    const map = JSON.parse(fs.readFileSync(file, 'utf8')); // [legacy-sync]
    return (map && typeof map === 'object' && map[idempotencyKey]) ? map[idempotencyKey] : null;
  } catch {
    return null;
  }
}

function persistIdempotencyRecord(userDataDir, idempotencyKey, record = {}) {
  if (!userDataDir || !idempotencyKey) return null;
  try {
    const file = getIdempotencyStorePath(userDataDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let map = {};
    if (fs.existsSync(file)) {
      try { map = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { map = {}; } // [legacy-sync]
    }
    const prev = (map[idempotencyKey] && typeof map[idempotencyKey] === 'object') ? map[idempotencyKey] : {};
    const merged = {
      ...prev,
      ...record,
      idempotencyKey,
      updatedAt: new Date().toISOString(),
    };
    map[idempotencyKey] = merged;
    const keys = Object.keys(map);
    if (keys.length > 500) {
      keys.slice(0, keys.length - 500).forEach((k) => { delete map[k]; });
    }
    const tmp = `${file}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2), 'utf8'); // [legacy-sync]
    try { fs.renameSync(tmp, file); } catch { fs.copyFileSync(tmp, file); try { fs.unlinkSync(tmp); } catch {} }
    return merged;
  } catch {
    return null;
  }
}

/**
 * 统一接入 provider-queue：单卡/本地/显式队列限流任务统一走此处。
 */
async function executeWithProviderQueue({ kind = 'image', providerConfig = {}, baseUrl = '', providerId = '', signal = null, onQueued = null, forceQueue = false, taskFn }) {
  if (typeof taskFn !== 'function') throw new Error('executeWithProviderQueue 缺少 taskFn');
  if (!providerQueueMod || !providerQueueMod.providerQueue) return taskFn();
  const cfg = {
    ...(providerConfig && typeof providerConfig === 'object' ? providerConfig : {}),
    ...(baseUrl ? (kind === 'video' ? { videoBaseUrl: baseUrl } : { imageBaseUrl: baseUrl }) : {}),
    ...(providerId ? (kind === 'video' ? { videoProviderId: providerId } : { imageProviderId: providerId }) : {}),
  };
  const shouldQueue = forceQueue || providerQueueMod.shouldQueueProviderRequest({ kind, providerConfig: cfg });
  if (!shouldQueue) return taskFn();
  const target = providerQueueMod.resolveProviderEndpoint({ kind, providerConfig: cfg });
  return providerQueueMod.providerQueue.run({
    providerKey: target.providerKey,
    maxConcurrency: target.maxConcurrency,
    signal,
    onQueued,
    taskFn,
  });
}

function recordMediaUsage(userDataDir, payload = {}) {
  if (!usageLedger || !userDataDir) return;
  try {
    const modelId = String(payload.modelId || payload.model || '').trim();
    const kind = String(payload.kind || '').trim().toLowerCase();
    const tier = costRouter ? costRouter.resolveTier({ tier: payload.tier }) : String(payload.tier || 'standard');
    const inferredVideoCount = kind === 'video' || kind === 'lipsync'
      ? Math.max(1, Number(payload.videoCount) || 1)
      : Math.max(0, Number(payload.videoCount) || 0);
    const inferredImageCount = kind === 'image'
      ? Math.max(1, Number(payload.imageCount) || 1)
      : Math.max(0, Number(payload.imageCount) || 0);
    const inferredAudioCount = kind === 'audio' || kind === 'tts'
      ? Math.max(1, Number(payload.audioCount) || 1)
      : Math.max(0, Number(payload.audioCount) || 0);
    const costUsd = Number.isFinite(Number(payload.costUsd))
      ? Number(payload.costUsd)
      : (costRouter
        ? costRouter.estimateMediaCost({
          kind: kind || (inferredVideoCount > 0 ? 'video' : (inferredAudioCount > 0 ? 'audio' : 'image')),
          tier,
          model: modelId,
          count: Math.max(1, inferredImageCount || inferredVideoCount || inferredAudioCount),
          durationSec: Number(payload.videoSeconds || payload.durationSec) || 5,
        })
        : 0);
    const normalized = {
      ...payload,
      modelId,
      model: modelId,
      videoCount: inferredVideoCount,
      imageCount: inferredImageCount,
      audioCount: inferredAudioCount,
      videoSeconds: Number(payload.videoSeconds) || 0,
      costUsd,
      tier,
    };
    if (typeof usageLedger.recordUsage === 'function') {
      usageLedger.recordUsage(userDataDir, normalized);
    } else if (kind === 'image' && typeof usageLedger.recordImageUsage === 'function') {
      usageLedger.recordImageUsage(userDataDir, normalized);
    } else if (kind === 'video' && typeof usageLedger.recordVideoUsage === 'function') {
      usageLedger.recordVideoUsage(userDataDir, normalized);
    }
  } catch {
    // 账本记录异常不阻断主媒体生成链路
  }
}

const ASSET_EXT_RE = /\.(png|jpe?g|webp|bmp|mp4|mov|webm)$/i;
const VIDEO_EXT_RE = /\.(mp4|mov|webm)$/i;

function createAbortError(message = '用户已取消本次媒体生成任务。') {
  const err = new Error(message);
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  err.aborted = true;
  return err;
}

function isAbortError(err, signal = null) {
  return Boolean(
    signal?.aborted
    || err?.aborted === true
    || err?.code === 'ABORT_ERR',
  );
}

function combineAbortSignal(timeoutMs, abortSignal = null) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!abortSignal) return timeoutSignal;
  if (abortSignal.aborted) throw createAbortError();
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSignal, abortSignal]);
  }
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort(abortSignal.reason || createAbortError());
  const onTimeout = () => ctrl.abort(timeoutSignal.reason || new Error('请求超时'));
  abortSignal.addEventListener('abort', onAbort, { once: true });
  timeoutSignal.addEventListener('abort', onTimeout, { once: true });
  return ctrl.signal;
}

function abortableSleep(ms, abortSignal = null) {
  if (abortSignal?.aborted) return Promise.reject(createAbortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      if (abortSignal) {
        try { abortSignal.removeEventListener('abort', onAbort); } catch {}
      }
      resolve();
    }, ms);
    if (abortSignal) {
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * 归一化各家生图/视频上游返回的异构进度字段，统一产出 0..100 整数或 null（绝不编造假百分比）。
 * 兼容 0..1 小数、0..100 数值、"45%" 字符串、percentage/percent/progress_percent 及 completed_steps/total_steps、step/steps。
 */
function normalizeUpstreamProgress(json) {
  if (!json || typeof json !== 'object') return null;

  const parseProgressValue = (raw) => {
    if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw) || raw < 0) return null;
      if (raw > 0 && raw < 1) return Math.min(100, Math.round(raw * 100));
      return Math.max(0, Math.min(100, Math.round(raw)));
    }
    if (typeof raw === 'string') {
      const s = raw.trim();
      if (!s) return null;
      if (s.endsWith('%')) {
        const num = Number(s.slice(0, -1).trim());
        if (!Number.isFinite(num) || num < 0) return null;
        return Math.max(0, Math.min(100, Math.round(num)));
      }
      const num = Number(s);
      if (!Number.isFinite(num) || num < 0) return null;
      if (num > 0 && num < 1) return Math.min(100, Math.round(num * 100));
      return Math.max(0, Math.min(100, Math.round(num)));
    }
    return null;
  };

  const candidates = [
    json,
    json.data,
    json.output,
    json.result,
    json.metrics,
    json.task_metrics,
    json.metadata,
    typeof json.progress === 'object' ? json.progress : null,
    typeof json.data?.progress === 'object' ? json.data.progress : null,
  ].filter((obj) => obj && typeof obj === 'object');

  const directKeys = ['progress', 'progress_percent', 'progressPercent', 'percentage', 'percent', 'completion'];
  for (const obj of candidates) {
    for (const k of directKeys) {
      if (obj[k] !== undefined && obj[k] !== null && typeof obj[k] !== 'object') {
        const parsed = parseProgressValue(obj[k]);
        if (parsed !== null) return parsed;
      }
    }
  }

  const stepPairs = [
    ['completed_steps', 'total_steps'],
    ['completedSteps', 'totalSteps'],
    ['current_step', 'total_steps'],
    ['currentStep', 'totalSteps'],
    ['step', 'steps'],
    ['steps_completed', 'total_steps'],
  ];
  for (const obj of candidates) {
    for (const [doneKey, totalKey] of stepPairs) {
      const doneNum = Number(obj[doneKey]);
      const totalNum = Number(obj[totalKey]);
      if (Number.isFinite(doneNum) && Number.isFinite(totalNum) && totalNum > 0 && doneNum >= 0) {
        return Math.max(0, Math.min(100, Math.round((doneNum / totalNum) * 100)));
      }
    }
  }

  return null;
}

const REMOTE_PENDING_STATES = new Set([
  'queued', 'pending', 'submitted', 'processing', 'running', 'in_progress', 'created', 'waiting',
]);

function isRemotePendingStatus(status = '') {
  return REMOTE_PENDING_STATES.has(String(status || '').trim().toLowerCase());
}

function createRemotePendingError(remoteTask = {}, message = '') {
  const err = new Error(message || '上游任务仍在排队或渲染中，已转入后台跟踪。');
  err.code = 'REMOTE_TASK_PENDING';
  err.pendingRemote = true;
  err.remoteTask = remoteTask;
  return err;
}

function isRemotePendingError(err) {
  return Boolean(err && (err.code === 'REMOTE_TASK_PENDING' || err.pendingRemote === true));
}

function normalizeRemoteTask(raw = {}) {
  const task = (raw && typeof raw === 'object') ? { ...raw } : {};
  const taskId = String(task.taskId || task.task_id || '').trim();
  const pollUrls = Array.isArray(task.pollUrls)
    ? task.pollUrls.map((u) => String(u || '').trim()).filter(Boolean)
    : [];
  const pollUrl = String(task.pollUrl || task.poll_url || pollUrls[0] || '').trim();
  if (pollUrl && !pollUrls.includes(pollUrl)) pollUrls.unshift(pollUrl);
  const cancelUrl = String(task.cancelUrl || task.cancel_url || '').trim();
  return {
    ...task,
    kind: String(task.kind || 'image').toLowerCase() === 'video' ? 'video' : 'image',
    taskId,
    pollUrl: pollUrls[0] || pollUrl,
    pollUrls: [...new Set(pollUrls)],
    cancelUrl,
    submittedAt: Number(task.submittedAt) > 0 ? Number(task.submittedAt) : Date.now(),
    status: String(task.status || 'queued').toLowerCase(),
  };
}

/**
 * 零依赖解析本地 PNG / JPEG / WEBP 图片尺寸，供 match_input 跟随原图比例换算。
 */
function probeLocalImageDimensions(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(65536);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    if (bytesRead < 24) return null;

    // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width@16, height@20
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      const w = buf.readUInt32BE(16);
      const h = buf.readUInt32BE(20);
      if (w > 0 && h > 0) return { width: w, height: h };
    }

    // WEBP: RIFF....WEBP
    if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP' && bytesRead >= 30) {
      const chunk = buf.toString('ascii', 12, 16);
      if (chunk === 'VP8X') {
        const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
        const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
        if (w > 0 && h > 0) return { width: w, height: h };
      } else if (chunk === 'VP8 ' && bytesRead >= 30) {
        const w = buf.readUInt16LE(26) & 0x3fff;
        const h = buf.readUInt16LE(28) & 0x3fff;
        if (w > 0 && h > 0) return { width: w, height: h };
      } else if (chunk === 'VP8L' && bytesRead >= 25) {
        const b0 = buf[21];
        const b1 = buf[22];
        const b2 = buf[23];
        const b3 = buf[24];
        const w = 1 + (((b1 & 0x3f) << 8) | b0);
        const h = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
        if (w > 0 && h > 0) return { width: w, height: h };
      }
    }

    // JPEG: FF D8 ... SOFn
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let offset = 2;
      while (offset + 8 < bytesRead) {
        if (buf[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        const marker = buf[offset + 1];
        if (marker === 0xd9 || marker === 0xda) break;
        if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) {
          offset += 2;
          continue;
        }
        const segLen = buf.readUInt16BE(offset + 2);
        if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
          const h = buf.readUInt16BE(offset + 5);
          const w = buf.readUInt16BE(offset + 7);
          if (w > 0 && h > 0) return { width: w, height: h };
          break;
        }
        if (segLen < 2) break;
        offset += 2 + segLen;
      }
    }
  } catch {}
  return null;
}

/**
 * CV24 + 切片卡 4 + WP-1B：统一委托 shared/media-capabilities.cjs 单一真源像素表。
 */
function resolveImageSize(aspectRatio = '', isVertical = false, resolution = '', refImagePath = '', delimiter = 'x') {
  const inputDimensions = refImagePath ? probeLocalImageDimensions(refImagePath) : null;
  return mediaCapabilities.resolveLegacyOrStandardSize({
    aspectRatio,
    isVertical,
    resolution,
    inputDimensions,
    delimiter,
  });
}

function resolveStoryboardDimensions(aspectRatio = '', isVertical = false) {
  const raw = String(aspectRatio || '').trim().toLowerCase();
  if (raw === '1:1' || /1\s*[:：]\s*1/.test(raw) || raw === 'square' || raw.includes('方')) {
    return { width: 1080, height: 1080 };
  }
  if (raw === '4:5' || /4\s*[:：]\s*5/.test(raw)) {
    return { width: 1080, height: 1350 };
  }
  if (raw === '3:4' || /3\s*[:：]\s*4/.test(raw)) {
    return { width: 1080, height: 1440 };
  }
  if (raw === '4:3' || /4\s*[:：]\s*3/.test(raw)) {
    return { width: 1440, height: 1080 };
  }
  if (raw === '2:3' || /2\s*[:：]\s*3/.test(raw)) {
    return { width: 1080, height: 1620 };
  }
  if (raw === '3:2' || /3\s*[:：]\s*2/.test(raw)) {
    return { width: 1620, height: 1080 };
  }
  if (raw === '9:16' || /9\s*[:：]\s*16/.test(raw) || raw.includes('竖') || (!raw && isVertical)) {
    return { width: 1080, height: 1920 };
  }
  return { width: 1920, height: 1080 };
}

function normalizeRefImagePaths(refImagePaths = [], maxCount = 10) {
  const limit = Math.max(1, Math.min(10, Number(maxCount) || 10));
  const rawList = Array.isArray(refImagePaths) ? refImagePaths : [refImagePaths];
  const seen = new Set();
  const valid = [];
  for (const item of rawList) {
    const p = typeof item === 'string' ? item.trim() : String(item?.path || item?.filePath || '').trim();
    if (!p || seen.has(p)) continue;
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile() && fs.statSync(p).size > 0) {
        seen.add(p);
        valid.push(p);
      }
    } catch {}
    if (valid.length >= limit) break;
  }
  return valid;
}

function inferImageMime(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase().replace('.', '');
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  return 'image/png';
}

function resolveOriginBaseUrl(baseUrl) {
  try {
    return new URL(String(baseUrl || '').trim()).origin;
  } catch {
    return '';
  }
}

function resolveMaybeRelativeUrl(rawUrl, originBaseUrl = '') {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  if (/^https?:\/\//i.test(clean) || clean.startsWith('data:')) return clean;
  if (clean.startsWith('/') && originBaseUrl) {
    return `${originBaseUrl.replace(/\/+$/, '')}${clean}`;
  }
  return clean;
}

function attachHttpErrorMeta(err, httpStatus = 0) {
  const status = Number(httpStatus || err?.httpStatus || err?.status) || 0;
  if (err && typeof err === 'object') {
    if (status > 0) err.httpStatus = status;
    err.isGatewayTimeout = status === 504 || status === 408;
    err.retryable = [408, 429, 502, 503, 504, 520, 522, 524].includes(status);
  }
  return err;
}

function redactSecretText(text = '', apiKey = '') {
  let out = String(text || '');
  const cleanKey = String(apiKey || '').trim();
  if (cleanKey.length >= 4) {
    out = out.split(cleanKey).join('<KEY>');
  }
  return out
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer <KEY>')
    .replace(/\b(?:sk-|AQ\.)[A-Za-z0-9._-]{8,}/g, '<KEY>')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '<KEY>')
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{16,}/g, '<KEY>')
    .replace(/([?&](?:key|api_key|apikey|token|access_token|secret|password)=)[^&\s"']+/gi, '$1<KEY>');
}

function sanitizeRequestUrl(rawUrl = '', apiKey = '') {
  const raw = String(rawUrl || '').trim();
  if (!raw) return '';
  const cleanKey = String(apiKey || '').trim();
  const sensitiveParamRe = /^(?:key|api_key|apikey|token|access_token|secret|password|auth|signature|sig|x-goog-api-key)$/i;
  let out = raw;
  try {
    const isAbs = /^https?:\/\//i.test(raw);
    const u = isAbs ? new URL(raw) : new URL(raw, 'http://placeholder.invalid');
    for (const k of Array.from(u.searchParams.keys())) {
      const v = u.searchParams.get(k) || '';
      if (sensitiveParamRe.test(k) || (cleanKey.length >= 4 && v.includes(cleanKey))) {
        u.searchParams.delete(k);
      }
    }
    out = isAbs ? u.toString() : `${u.pathname}${u.search}${u.hash}`;
  } catch {
    out = raw
      .replace(/([?&])(?:key|api_key|apikey|token|access_token|secret|password|auth|signature|sig|x-goog-api-key)=[^&#]*/gi, '$1')
      .replace(/[?&]+$/, '')
      .replace(/\?&/, '?');
  }
  return redactSecretText(out, apiKey);
}

function sanitizeUpstreamErrorBody(rawText = '', httpStatus = 0, contentType = '', options = {}) {
  const rawStr = String(rawText || '').trim();
  let status = Number(httpStatus) || 0;
  const opts = typeof options === 'string' ? { requestUrl: options } : (options || {});
  const apiKey = String(opts.apiKey || '');
  const safeUrl = sanitizeRequestUrl(opts.requestUrl || '', apiKey);
  const urlHint = safeUrl ? `（请求地址：${safeUrl}）` : '';
  const redact = (text) => redactSecretText(text, apiKey);
  const isHtmlContent = /text\/html/i.test(String(contentType || ''))
    || /<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]|<title[\s>]|<\/html>/i.test(rawStr);

  if (isHtmlContent) {
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(rawStr)
      || /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(rawStr);
    const titleHint = titleMatch ? String(titleMatch[1] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
    if (!status && titleHint) {
      const codeMatch = /\b(408|413|502|503|504|520|522|524)\b/.exec(titleHint);
      if (codeMatch) status = Number(codeMatch[1]);
      else if (/gateway\s*time[- ]?out/i.test(titleHint)) status = 504;
      else if (/bad\s*gateway/i.test(titleHint)) status = 502;
      else if (/service\s*unavailable/i.test(titleHint)) status = 503;
      else if (/payload\s*too\s*large|entity\s*too\s*large/i.test(titleHint)) status = 413;
      else if (/request\s*time[- ]?out/i.test(titleHint)) status = 408;
    }
    if (status === 404) {
      return `上游接口不存在（HTTP 404）${urlHint}。请检查 Base URL 是否填写为该服务商的 OpenAI 兼容地址，以及当前模型是否支持此接口。`;
    }
    if (status === 403) {
      return '当前 Key 无权调用该接口（HTTP 403）：免费额度可能未开通，或该模型需要计费。请到服务商控制台开通计费或更换 Key。';
    }
    if (status === 504) {
      return '上游网关响应超时（HTTP 504），模型服务暂未在时限内返回，请稍后重试或切换其他生图模型';
    }
    if (status === 502 || status === 503) {
      return `上游服务暂不可用（HTTP ${status}），请稍后重试或切换模型渠道`;
    }
    if (status === 413) {
      return '请求体积超过网关上限（HTTP 413），建议缩小参考图体积或切换通道';
    }
    if (status === 408) {
      return '上游请求超时（HTTP 408），请稍后重试';
    }
    return `上游网关返回异常页面（HTTP ${status || '未知'}），请稍后重试或切换其他模型渠道`;
  }

  let extracted = rawStr;
  if (rawStr) {
    try {
      const parsed = JSON.parse(rawStr);
      extracted = String(parsed?.error?.message || parsed?.message || parsed?.detail || rawStr);
    } catch {
      extracted = rawStr;
    }
  }
  const compact = redact(String(extracted || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim());

  if (status === 404) {
    return `上游接口不存在（HTTP 404）${urlHint}。请检查 Base URL 是否填写为该服务商的 OpenAI 兼容地址，以及当前模型是否支持此接口。`;
  }
  if (status === 403 && /free tier|billing|quota|permission|API_KEY_SERVICE_BLOCKED|not available/i.test(compact)) {
    return '当前 Key 无权调用该接口（HTTP 403）：免费额度可能未开通，或该模型需要计费。请到服务商控制台开通计费或更换 Key。';
  }

  if (!compact) {
    if (status === 504) return '上游网关响应超时（HTTP 504），模型服务暂未在时限内返回，请稍后重试或切换其他生图模型';
    if (status === 502 || status === 503) return `上游服务暂不可用（HTTP ${status}），请稍后重试或切换模型渠道`;
    if (status === 413) return '请求体积超过网关上限（HTTP 413），建议缩小参考图体积或切换通道';
    if (status === 408) return '上游请求超时（HTTP 408），请稍后重试';
    return '';
  }

  return compact.length > 180 ? `${compact.slice(0, 177)}...` : compact;
}

async function readErrorBodyText(res, options = {}) {
  const opts = typeof options === 'string' ? { requestUrl: options } : (options || {});
  const requestUrl = opts.requestUrl || res?.url || '';
  try {
    const raw = await res.text();
    const contentType = typeof res?.headers?.get === 'function' ? (res.headers.get('content-type') || '') : '';
    return sanitizeUpstreamErrorBody(raw, res?.status || 0, contentType, { ...opts, requestUrl });
  } catch {
    return sanitizeUpstreamErrorBody('', res?.status || 0, '', { ...opts, requestUrl });
  }
}

/** 明确的 TLS/建连前瞬态错误：请求尚未到达上游，可安全重试。 */
function isPreConnectTransientError(err) {
  if (!err) return false;
  const code = String(err?.cause?.code || err?.code || '');
  const msg = String(err?.message || '');
  const causeMsg = String(err?.cause?.message || '');
  return Boolean(
    /^(?:ERR_SSL_TLSV1_UNRECOGNIZED_NAME|ERR_TLS_HANDSHAKE_TIMEOUT|EPROTO|ECONNABORTED|ERR_SOCKET_CLOSED|UND_ERR_CONNECT_TIMEOUT|ENETUNREACH|EHOSTUNREACH|ECONNREFUSED|ENOTFOUND|EAI_AGAIN)$/i.test(code)
    || /ERR_SSL_TLSV1_UNRECOGNIZED_NAME|ERR_TLS_HANDSHAKE_TIMEOUT|\bEPROTO\b|\bECONNABORTED\b|UND_ERR_CONNECT_TIMEOUT/i.test(`${msg} ${causeMsg}`),
  );
}

function formatNetworkErrorDetail(err) {
  const code = String(err?.cause?.code || err?.code || '');
  const labels = {
    ERR_SSL_TLSV1_UNRECOGNIZED_NAME: 'TLS 握手未完成（证书/SNI 未被识别）',
    ERR_TLS_HANDSHAKE_TIMEOUT: 'TLS 握手中超时',
    EPROTO: 'TLS/协议握手错误',
    ECONNABORTED: '连接在建立阶段被中断',
    ERR_SOCKET_CLOSED: '连接在建立阶段被关闭',
    UND_ERR_CONNECT_TIMEOUT: '建立连接超时',
    ENOTFOUND: '域名解析失败',
    EAI_AGAIN: 'DNS 暂时不可用',
    ECONNREFUSED: '目标拒绝连接',
    EHOSTUNREACH: '目标主机不可达',
    ENETUNREACH: '网络不可达',
  };
  if (code && labels[code]) return `${labels[code]}（${code}）`;
  const msg = redactSecretText(String(err?.message || '网络连接失败'));
  if (/^fetch failed$/i.test(msg.trim())) {
    return code ? `网络连接失败（${code}）` : '网络连接失败（底层连接未建立）';
  }
  return msg;
}

/** 仅匹配确定未到达上游的底层连接/DNS 错误（禁止将 TimeoutError/timeout 判为可重试） */
function isTransientNetworkError(err) {
  if (!err) return false;
  if (isTruncatedJsonError(err) || isPossibleBilledTimeout(err, null)) return false;
  if (isPreConnectTransientError(err)) return true;
  const code = String(err?.cause?.code || err?.code || '');
  const msg = String(err?.message || '');
  return Boolean(
    /^(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ERR_INTERNET_DISCONNECTED|UND_ERR_CONNECT_TIMEOUT)$/i.test(code)
    || /\b(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ERR_INTERNET_DISCONNECTED|UND_ERR_CONNECT_TIMEOUT)\b|getaddrinfo/i.test(msg),
  );
}

/** 仅用于只读 GET 轮询与媒体下载的瞬态网络错误判断 */
function isReadOnlyTransientNetworkError(err) {
  if (!err) return false;
  const code = String(err?.cause?.code || err?.code || '');
  const name = String(err?.name || '');
  const msg = String(err?.message || '');
  return Boolean(
    err?.isTimeout === true
    || name === 'TimeoutError'
    || isTruncatedJsonError(err)
    || /ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|EPIPE|HEADER_TIMEOUT|STREAM_STALL|TRUNCATED_BODY/i.test(code)
    || /fetch failed|socket hang up|ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|UND_ERR_|network|timeout|timed out|terminated|premature close/i.test(msg),
  );
}

function isTruncatedJsonError(err) {
  const code = String(err?.code || '');
  const name = String(err?.name || '');
  const msg = String(err?.message || '');
  return code === 'TRUNCATED_BODY'
    || name === 'SyntaxError'
    || /unexpected end of json|json input|unterminated string|unexpected token .* in json|json parse/i.test(msg);
}

function isTransientHttpStatus(status) {
  return [408, 429, 502, 503, 504, 520, 522, 524].includes(Number(status));
}

function isPossibleBilledTimeout(err, signal) {
  if (signal?.aborted) return false;
  if (!err || err?.aborted === true || err?.code === 'ABORT_ERR') return false;
  if (isPreConnectTransientError(err)) return false;
  const code = String(err?.cause?.code || err?.code || '');
  const name = String(err?.name || '');
  const msg = String(err?.message || '');
  return Boolean(
    err?.isTimeout === true
    || name === 'TimeoutError'
    || name === 'AbortError'
    || /ETIMEDOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|HEADER_TIMEOUT|STREAM_STALL/i.test(code)
    || /aborted|timed out|timeout|ETIMEDOUT|HEADERS_TIMEOUT|BODY_TIMEOUT/i.test(msg),
  );
}

function billedTimeoutError() {
  const err = attachHttpErrorMeta(
    new Error('上游响应超时或返回内容不完整，任务可能已受理并扣费。请先到服务商后台确认任务状态；确认未受理后再重试，避免重复扣费。'),
    0,
  );
  err.code = 'BILLED_TIMEOUT_OR_TRUNCATED';
  err.isBilledTimeout = true;
  return err;
}

const MEDIA_RESILIENCE_DEFAULTS = {
  imageSyncTimeoutMs: 1800000,
  imageMaxSyncBudgetMs: 1800000,
  imageMaxAsyncBudgetMs: 1800000,
  videoSubmitTimeoutMs: 90000,
  videoMaxAsyncBudgetMs: 7200000,
  pollHeaderTimeoutMs: 45000,
  downloadHeaderTimeoutMs: 60000,
  streamStallTimeoutMs: 45000,
  maxBodyTransferMs: 600000,
  maxTransientRetries: 3,
  retryDelaysMs: [4000, 8000, 15000],
  maxPollTransientErrors: 3,
  pollDelaysMs: { under60s: 3000, under180s: 5000, over180s: 8000 },
};

/** 老板口径：生图最多等 30 分钟，视频最多等 2 小时；超过即判定过期并清理 remoteTask。 */
const MEDIA_TASK_TTL_MS = { image: 1800000, video: 7200000 };
const MEDIA_TASK_TTL_LABEL = { image: '30 分钟', video: '2 小时' };

function mediaTaskTtlMs(kind = 'image') {
  return String(kind || '').toLowerCase() === 'video' ? MEDIA_TASK_TTL_MS.video : MEDIA_TASK_TTL_MS.image;
}

function mediaTaskTtlLabel(kind = 'image') {
  return String(kind || '').toLowerCase() === 'video' ? MEDIA_TASK_TTL_LABEL.video : MEDIA_TASK_TTL_LABEL.image;
}

function isRemoteTaskExpired(task = {}, now = Date.now()) {
  const submittedAt = Number(task && task.submittedAt) || 0;
  if (!submittedAt) return false;
  return now - submittedAt > mediaTaskTtlMs(task && task.kind);
}

function remoteTaskExpiredMessage(task = {}) {
  const kind = String(task && task.kind || 'image').toLowerCase() === 'video' ? '视频' : '生图';
  return `${kind}任务已超过最长等待上限（${mediaTaskTtlLabel(task && task.kind)}），已自动清理旧任务，请重新生成。`;
}

function originOfUrl(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return '';
  try { return new URL(s).origin; } catch { return s.replace(/\/+$/, ''); }
}

function providerBaseUrlFor(kind = 'image', providerConfig = {}) {
  const cfg = providerConfig && typeof providerConfig === 'object' ? providerConfig : {};
  return String(
    String(kind).toLowerCase() === 'video'
      ? (cfg.videoBaseUrl || cfg.baseUrl || '')
      : (cfg.imageBaseUrl || cfg.baseUrl || ''),
  ).trim();
}

function providerModelFor(kind = 'image', providerConfig = {}) {
  const cfg = providerConfig && typeof providerConfig === 'object' ? providerConfig : {};
  return String(
    String(kind).toLowerCase() === 'video'
      ? (cfg.videoModel || cfg.model || '')
      : (cfg.imageModel || cfg.model || ''),
  ).trim();
}

function providerIdFor(kind = 'image', providerConfig = {}) {
  const cfg = providerConfig && typeof providerConfig === 'object' ? providerConfig : {};
  return String(
    String(kind).toLowerCase() === 'video'
      ? (cfg.videoProviderId || cfg.providerId || '')
      : (cfg.imageProviderId || cfg.providerId || ''),
  ).trim();
}

/**
 * 渠道 / 模型变更检测：pollUrl 的 origin、providerId、model 任一与当前绑定不一致，
 * 旧 remoteTask 即作废，绝不继续续查旧渠道的僵尸任务。
 */
function isRemoteTaskProviderMismatch(task = {}, providerConfig = {}, kindOverride = '') {
  if (!task || !String(task.taskId || '').trim()) return false;
  const kind = String(kindOverride || task.kind || 'image').toLowerCase();
  const baseUrl = providerBaseUrlFor(kind, providerConfig);
  const nextOrigin = originOfUrl(baseUrl);
  const taskOrigin = originOfUrl(task.pollUrl || (Array.isArray(task.pollUrls) ? task.pollUrls[0] : ''));
  if (nextOrigin && taskOrigin && nextOrigin !== taskOrigin) return true;

  const nextProviderId = providerIdFor(kind, providerConfig);
  const taskProviderId = String(task.providerId || '').trim();
  if (nextProviderId && taskProviderId && nextProviderId.toLowerCase() !== taskProviderId.toLowerCase()) return true;

  const nextModel = providerModelFor(kind, providerConfig);
  const taskModel = String(task.model || '').trim();
  if (nextModel && taskModel && nextModel.toLowerCase() !== taskModel.toLowerCase()) return true;

  return false;
}

function formatBytesCompact(bytes = 0) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function createStreamTimeoutError(code, message) {
  const err = new Error(message);
  err.name = 'TimeoutError';
  err.code = code;
  err.isTimeout = true;
  err.aborted = false;
  return err;
}

/**
 * 通用请求头超时封装：响应头到达后立即撤除响应头计时器，避免慢速公网下载大体积媒体/JSON 时被短超时腰斩。
 */
async function fetchWithHeaderTimeout(fetchImpl, url, init = {}, headerTimeoutMs = 30000, effSignal = null) {
  if (effSignal?.aborted) throw createAbortError();
  const safeHeaderMs = Math.max(50, Number(headerTimeoutMs) || MEDIA_RESILIENCE_DEFAULTS.pollHeaderTimeoutMs);
  const ctrl = new AbortController();
  let timeoutReason = null;
  let cleaned = false;

  const onParentAbort = () => {
    try { ctrl.abort(effSignal.reason || createAbortError()); } catch {}
  };
  if (effSignal) {
    effSignal.addEventListener('abort', onParentAbort, { once: true });
  }
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (effSignal) {
      try { effSignal.removeEventListener('abort', onParentAbort); } catch {}
    }
  };

  const headerTimer = setTimeout(() => {
    timeoutReason = createStreamTimeoutError('HEADER_TIMEOUT', `等待上游响应头超时（${Math.round(safeHeaderMs / 1000)}s）`);
    try { ctrl.abort(timeoutReason); } catch {}
  }, safeHeaderMs);

  try {
    const res = await fetchImpl(url, { ...init, signal: ctrl.signal });
    clearTimeout(headerTimer);
    return { res, ctrl, cleanup };
  } catch (err) {
    clearTimeout(headerTimer);
    cleanup();
    if (effSignal?.aborted) throw createAbortError();
    if (timeoutReason) throw timeoutReason;
    throw err;
  }
}

/**
 * 通用流式读取（无数据停滞超时）：只要持续收到字节就不断流，连续 stallTimeoutMs 无数据到达才判定卡死。
 * 同时完全兼容单测中不含 body.getReader() 的简易 Mock Response。
 */
async function readResponseBufferWithStallTimeout(res, {
  stallTimeoutMs = MEDIA_RESILIENCE_DEFAULTS.streamStallTimeoutMs,
  maxTotalMs = MEDIA_RESILIENCE_DEFAULTS.maxBodyTransferMs,
  enforceHardTotalTimeout = false,
  effSignal = null,
  requestCtrl = null,
  cleanup = null,
  onChunkProgress = null,
} = {}) {
  const safeStallMs = Math.max(50, Number(stallTimeoutMs) || MEDIA_RESILIENCE_DEFAULTS.streamStallTimeoutMs);
  const safeMaxMs = Math.max(safeStallMs, Number(maxTotalMs) || MEDIA_RESILIENCE_DEFAULTS.maxBodyTransferMs);
  const contentLenRaw = typeof res?.headers?.get === 'function' ? Number(res.headers.get('content-length')) : 0;
  const totalBytes = Number.isFinite(contentLenRaw) && contentLenRaw > 0 ? contentLenRaw : 0;

  try {
    if (res?.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let receivedBytes = 0;
      let lastReportAt = 0;
      let lastReportBytes = 0;
      const startedAt = Date.now();
      let timeoutReason = null;

      try {
        for (;;) {
          if (effSignal?.aborted) {
            try { await reader.cancel(); } catch {}
            throw createAbortError();
          }
          const remainingTotalMs = enforceHardTotalTimeout === true
            ? safeMaxMs - (Date.now() - startedAt)
            : Infinity;
          if (remainingTotalMs <= 0) {
            timeoutReason = createStreamTimeoutError('STREAM_STALL', `下载响应体总时长超限（${Math.round(safeMaxMs / 1000)}s）`);
            try { requestCtrl?.abort(timeoutReason); } catch {}
            try { await reader.cancel(); } catch {}
            throw timeoutReason;
          }

          let stallTimer = null;
          const stepMs = Number.isFinite(remainingTotalMs) ? Math.min(safeStallMs, remainingTotalMs) : safeStallMs;
          let readRes;
          try {
            readRes = await new Promise((resolve, reject) => {
              let settled = false;
              const finish = (fn, val) => {
                if (settled) return;
                settled = true;
                if (stallTimer) clearTimeout(stallTimer);
                if (effSignal) {
                  try { effSignal.removeEventListener('abort', onUserAbort); } catch {}
                }
                fn(val);
              };
              const onUserAbort = () => {
                try { reader.cancel(); } catch {}
                finish(reject, createAbortError());
              };
              if (effSignal) {
                if (effSignal.aborted) return onUserAbort();
                effSignal.addEventListener('abort', onUserAbort, { once: true });
              }
              stallTimer = setTimeout(() => {
                timeoutReason = createStreamTimeoutError(
                  'STREAM_STALL',
                  `下载响应体停滞超时（连续 ${Math.max(1, Math.round(stepMs / 1000))}s 无数据到达）`,
                );
                try { requestCtrl?.abort(timeoutReason); } catch {}
                try { reader.cancel(); } catch {}
                finish(reject, timeoutReason);
              }, stepMs);

              reader.read().then(
                (v) => finish(resolve, v),
                (e) => finish(reject, e),
              );
            });
          } catch (err) {
            if (effSignal?.aborted) throw createAbortError();
            if (timeoutReason) throw timeoutReason;
            throw err;
          }

          if (readRes.done) break;
          if (readRes.value && readRes.value.byteLength > 0) {
            const buf = Buffer.from(readRes.value.buffer, readRes.value.byteOffset, readRes.value.byteLength);
            chunks.push(buf);
            receivedBytes += buf.length;
            if (typeof onChunkProgress === 'function') {
              const now = Date.now();
              if ((now - lastReportAt) >= 800 || (receivedBytes - lastReportBytes) >= 262144) {
                lastReportAt = now;
                lastReportBytes = receivedBytes;
                try { onChunkProgress({ receivedBytes, totalBytes }); } catch {}
              }
            }
          }
        }
        if (typeof onChunkProgress === 'function' && receivedBytes > lastReportBytes) {
          try { onChunkProgress({ receivedBytes, totalBytes }); } catch {}
        }
        return Buffer.concat(chunks, receivedBytes);
      } finally {
        try { reader.releaseLock(); } catch {}
      }
    }

    // 兼容无 ReadableStream.getReader 的测试桩
    let fallbackTimer = null;
    let timeoutReason = null;
    try {
      const ab = await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (fn, val) => {
          if (settled) return;
          settled = true;
          if (fallbackTimer) clearTimeout(fallbackTimer);
          if (effSignal) {
            try { effSignal.removeEventListener('abort', onUserAbort); } catch {}
          }
          fn(val);
        };
        const onUserAbort = () => finish(reject, createAbortError());
        if (effSignal) {
          if (effSignal.aborted) return onUserAbort();
          effSignal.addEventListener('abort', onUserAbort, { once: true });
        }
        fallbackTimer = setTimeout(() => {
          timeoutReason = createStreamTimeoutError('STREAM_STALL', `读取响应体超时（${Math.max(1, Math.round(safeStallMs / 1000))}s）`);
          try { requestCtrl?.abort(timeoutReason); } catch {}
          finish(reject, timeoutReason);
        }, safeStallMs);

        const p = typeof res?.arrayBuffer === 'function'
          ? res.arrayBuffer()
          : (typeof res?.text === 'function' ? res.text().then((t) => Buffer.from(String(t || ''), 'utf8')) : Promise.resolve(Buffer.alloc(0)));
        Promise.resolve(p).then(
          (v) => finish(resolve, v),
          (e) => finish(reject, e),
        );
      });
      return Buffer.isBuffer(ab) ? ab : Buffer.from(ab);
    } catch (err) {
      if (effSignal?.aborted) throw createAbortError();
      if (timeoutReason) throw timeoutReason;
      throw err;
    }
  } finally {
    if (typeof cleanup === 'function') cleanup();
  }
}

/**
 * 通用流式读取 JSON（绝不吞掉读流超时或截断异常；兼容无 body.getReader 的简易 Mock Response）。
 */
async function readResponseJsonWithStallTimeout(res, opts = {}) {
  const {
    stallTimeoutMs = MEDIA_RESILIENCE_DEFAULTS.streamStallTimeoutMs,
    effSignal = null,
    requestCtrl = null,
    cleanup = null,
  } = opts;

  if (res?.body && typeof res.body.getReader === 'function') {
    const buf = await readResponseBufferWithStallTimeout(res, opts);
    const txt = buf.toString('utf8').trim();
    if (!txt) {
      const err = new Error('上游返回空响应体');
      err.code = 'TRUNCATED_BODY';
      throw err;
    }
    try {
      return JSON.parse(txt);
    } catch (e) {
      const err = new Error(`响应 JSON 解析失败（可能传输中断）：${e.message}`);
      err.code = 'TRUNCATED_BODY';
      throw err;
    }
  }

  // 兼容不含 ReadableStream 的 Mock Response：直接走 res.json() 并带停滞超时保护，绝不吞错
  const safeStallMs = Math.max(50, Number(stallTimeoutMs) || MEDIA_RESILIENCE_DEFAULTS.streamStallTimeoutMs);
  let timer = null;
  let timeoutReason = null;
  try {
    return await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, val) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (effSignal) {
          try { effSignal.removeEventListener('abort', onUserAbort); } catch {}
        }
        fn(val);
      };
      const onUserAbort = () => finish(reject, createAbortError());
      if (effSignal) {
        if (effSignal.aborted) return onUserAbort();
        effSignal.addEventListener('abort', onUserAbort, { once: true });
      }
      timer = setTimeout(() => {
        timeoutReason = createStreamTimeoutError('STREAM_STALL', `解析响应 JSON 超时（${Math.max(1, Math.round(safeStallMs / 1000))}s）`);
        try { requestCtrl?.abort(timeoutReason); } catch {}
        finish(reject, timeoutReason);
      }, safeStallMs);

      Promise.resolve(res.json()).then(
        (v) => finish(resolve, v),
        (e) => finish(reject, e),
      );
    });
  } catch (err) {
    if (effSignal?.aborted) throw createAbortError();
    if (timeoutReason) throw timeoutReason;
    if (err instanceof SyntaxError || /json/i.test(String(err?.message || ''))) {
      err.code = err.code || 'TRUNCATED_BODY';
    }
    throw err;
  } finally {
    if (typeof cleanup === 'function') cleanup();
  }
}

function classifyMediaFailure(status = 0, errText = '', errObj = null) {
  const numStatus = Number(status || errObj?.httpStatus || errObj?.status || 0);
  const text = `${String(errText || '')} ${String(errObj?.message || '')} ${String(errObj?.code || '')}`.trim();

  if (/content_policy|safety|policy_violation|moderation|nsfw|违规|违法|内容安全|内容策略/i.test(text)) {
    return { kind: 'fatal', status: numStatus, code: 'CONTENT_POLICY', retryable: false, notFound: false };
  }
  if (numStatus === 401 || numStatus === 403) {
    return {
      kind: 'fatal',
      status: numStatus,
      code: numStatus === 403 ? 'FORBIDDEN' : 'UNAUTHORIZED',
      retryable: false,
      notFound: false,
    };
  }
  if (numStatus === 402) {
    return { kind: 'fatal', status: 402, code: 'PAYMENT_REQUIRED', retryable: false, notFound: false };
  }
  if (numStatus === 413) {
    return { kind: 'fatal', status: 413, code: 'PAYLOAD_TOO_LARGE', retryable: false, notFound: false };
  }
  if (numStatus === 400 || numStatus === 422) {
    return { kind: 'fatal', status: numStatus, code: 'BAD_REQUEST', retryable: false, notFound: false };
  }
  if ([404, 405, 501].includes(numStatus)) {
    return { kind: 'fatal', status: numStatus, code: 'ENDPOINT_NOT_FOUND', retryable: false, notFound: true };
  }
  if (isTransientHttpStatus(numStatus)) {
    return { kind: 'retryable', status: numStatus, code: `HTTP_${numStatus}`, retryable: true, notFound: false };
  }
  if (errObj && isTransientNetworkError(errObj)) {
    return { kind: 'retryable', status: numStatus, code: 'TRANSIENT_NETWORK', retryable: true, notFound: false };
  }
  if (
    numStatus === 0
    && !isPossibleBilledTimeout(errObj, null)
    && !isTruncatedJsonError(errObj)
    && /\b(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ERR_INTERNET_DISCONNECTED|UND_ERR_CONNECT_TIMEOUT)\b|getaddrinfo/i.test(text)
  ) {
    return { kind: 'retryable', status: 0, code: 'TRANSIENT_NETWORK', retryable: true, notFound: false };
  }
  return { kind: 'fatal', status: numStatus, code: numStatus > 0 ? `HTTP_${numStatus}` : 'MEDIA_ERROR', retryable: false, notFound: false };
}

function parseRetryAfterMs(headers, fallbackMs = 4000) {
  try {
    const raw = typeof headers?.get === 'function' ? headers.get('retry-after') : (headers?.['retry-after'] || '');
    const clean = String(raw || '').trim();
    if (!clean) return fallbackMs;
    if (/^\d+(?:\.\d+)?$/.test(clean)) {
      const sec = Number(clean);
      if (Number.isFinite(sec) && sec > 0) {
        return Math.min(60000, Math.round(sec * 1000));
      }
    }
    const ts = Date.parse(clean);
    if (Number.isFinite(ts)) {
      const diff = ts - Date.now();
      if (diff > 0) return Math.min(60000, diff);
    }
  } catch {}
  return fallbackMs;
}

function resolveDynamicPollIntervalMs(elapsedMs, overridePollIntervalMs = 0) {
  const ov = Number(overridePollIntervalMs);
  if (Number.isFinite(ov) && ov > 0) return ov;
  if (elapsedMs < 60000) return MEDIA_RESILIENCE_DEFAULTS.pollDelaysMs.under60s;
  if (elapsedMs < 180000) return MEDIA_RESILIENCE_DEFAULTS.pollDelaysMs.under180s;
  return MEDIA_RESILIENCE_DEFAULTS.pollDelaysMs.over180s;
}

function formatElapsedCompact(elapsedSec = 0) {
  const s = Math.max(0, Math.floor(Number(elapsedSec) || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}分${rem}秒`;
}

function execMediaCmd(binPath, args, abortSignal = null, timeoutMs = 120000) {
  if (abortSignal?.aborted) return Promise.reject(createAbortError());
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = execFile(
      binPath,
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (abortSignal) {
          try { abortSignal.removeEventListener('abort', onAbort); } catch {}
        }
        if (settled) return;
        settled = true;
        if (abortSignal?.aborted) return reject(createAbortError());
        if (err) {
          err.stderr = stderr;
          return reject(err);
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      },
    );
    const onAbort = () => {
      try { child.kill('SIGKILL'); } catch {
        try { child.kill(); } catch {}
      }
      if (settled) return;
      settled = true;
      reject(createAbortError());
    };
    if (abortSignal) {
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

async function probeVideoDurationSec(ffprobePath, filePath, abortSignal = null) {
  if (!ffprobePath || !filePath || !fs.existsSync(filePath) || !fs.existsSync(ffprobePath)) {
    return 0;
  }
  try {
    const { stdout } = await execMediaCmd(
      ffprobePath,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
      abortSignal,
      15000,
    );
    const val = Number.parseFloat(stdout.trim());
    return Number.isFinite(val) && val > 0 ? val : 0;
  } catch (err) {
    if (isAbortError(err, abortSignal)) throw err;
    return 0;
  }
}

async function saveOpenAiImageResponse(json, outPngPath, fetchImpl, effSignal, originBaseUrl = '', dlOpts = {}) {
  const item = json?.data?.[0];
  if (!item) throw new Error('生图接口未返回图像数据');

  await fsp.mkdir(path.dirname(outPngPath), { recursive: true });
  if (item.b64_json) {
    await fsp.writeFile(outPngPath, Buffer.from(item.b64_json, 'base64'));
    return outPngPath;
  }
  if (item.url) {
    const resolvedUrl = resolveMaybeRelativeUrl(item.url, originBaseUrl);
    const dataUrlMatch = /^data:image\/[^;]+;base64,(.+)$/i.exec(resolvedUrl);
    if (dataUrlMatch) {
      await fsp.writeFile(outPngPath, Buffer.from(dataUrlMatch[1], 'base64'));
      return outPngPath;
    }
    const {
      onProgress = null,
      startedAtMs = Date.now(),
      downloadHeaderTimeoutMs = MEDIA_RESILIENCE_DEFAULTS.downloadHeaderTimeoutMs,
      streamStallTimeoutMs = MEDIA_RESILIENCE_DEFAULTS.streamStallTimeoutMs,
      maxBodyTransferMs = MEDIA_RESILIENCE_DEFAULTS.maxBodyTransferMs,
      headers: downloadHeaders = null,
    } = dlOpts || {};
    const sameOrigin = (() => {
      try {
        return new URL(resolvedUrl).origin === new URL(originBaseUrl).origin;
      } catch {
        return false;
      }
    })();
    const downloadInit = (sameOrigin && downloadHeaders && typeof downloadHeaders === 'object')
      ? { headers: downloadHeaders }
      : {};
    let lastDlErr = null;
    const maxDownloadAttempts = 5;
    for (let attempt = 0; attempt < maxDownloadAttempts; attempt++) {
      let cleanup = null;
      try {
        const fetched = await fetchWithHeaderTimeout(fetchImpl, resolvedUrl, downloadInit, downloadHeaderTimeoutMs, effSignal);
        const imgRes = fetched.res;
        cleanup = fetched.cleanup;
        if (!imgRes.ok) {
          cleanup();
          cleanup = null;
          if (attempt < maxDownloadAttempts - 1 && isTransientHttpStatus(imgRes.status)) {
            await abortableSleep(1500 * (attempt + 1), effSignal);
            continue;
          }
          throw new Error(`下载生成图片失败（HTTP ${imgRes.status}）`);
        }
        const buf = await readResponseBufferWithStallTimeout(imgRes, {
          stallTimeoutMs: streamStallTimeoutMs,
          maxTotalMs: maxBodyTransferMs,
          effSignal,
          requestCtrl: fetched.ctrl,
          cleanup,
          onChunkProgress: typeof onProgress === 'function'
            ? ({ receivedBytes, totalBytes }) => {
              const pct = totalBytes > 0 ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : null;
              const sizeTxt = totalBytes > 0
                ? `${formatBytesCompact(receivedBytes)} / ${formatBytesCompact(totalBytes)}${pct !== null ? ` (${pct}%)` : ''}`
                : formatBytesCompact(receivedBytes);
              onProgress({
                stage: 'downloading',
                progress: pct,
                elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
                message: `图片生成完成，正在下载到本地 · ${sizeTxt}`,
              });
            }
            : null,
        });
        cleanup = null;
        await fsp.writeFile(outPngPath, buf);
        return outPngPath;
      } catch (err) {
        if (typeof cleanup === 'function') {
          try { cleanup(); } catch {}
        }
        if (isAbortError(err, effSignal)) throw createAbortError();
        lastDlErr = err;
        if (attempt < maxDownloadAttempts - 1 && isReadOnlyTransientNetworkError(err)) {
          await abortableSleep(1500 * (attempt + 1), effSignal);
          continue;
        }
        throw err;
      }
    }
    throw lastDlErr || new Error('下载生成图片失败');
  }
  throw new Error('生图响应既无 b64_json 也无 url');
}

function scanAssetFolder(folderPath) {
  const dir = String(folderPath || '').trim();
  if (!dir || !fs.existsSync(dir)) return [];
  try {
    const names = fs.readdirSync(dir)
      .filter((n) => ASSET_EXT_RE.test(n))
      .sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
    return names.map((n) => ({
      fileName: n,
      fullPath: path.join(dir, n),
      kind: VIDEO_EXT_RE.test(n) ? 'video' : 'image',
    }));
  } catch {
    return [];
  }
}

/** 允许测试或宿主注入 nativeImage 适配器；生产环境自动尝试 Electron 主进程原生模块。 */
let nativeImageAdapter = null;
function setNativeImageAdapter(adapter) {
  nativeImageAdapter = typeof adapter === 'function' ? adapter : null;
}

function getNativeImageApi() {
  if (nativeImageAdapter) {
    try { return nativeImageAdapter(); } catch { return null; }
  }
  try {
    const electron = require('electron');
    return electron && electron.nativeImage ? electron.nativeImage : null;
  } catch {
    return null;
  }
}

function imageHasTransparency(image) {
  try {
    const bitmap = image.toBitmap();
    for (let i = 3; i < bitmap.length; i += 4) {
      if (bitmap[i] < 250) return true;
    }
  } catch {}
  return false;
}

/**
 * 通用参考图/首帧上传预处理：单图 >900KB 或长边 >1536px 时等比压缩，
 * 优先使用 Electron nativeImage（零新增依赖）；无 Electron 环境安全回退原图。
 * 仅 inpaint_outpaint 或含透明通道的图保留 PNG，其余编码 JPEG q=86 并压到 ≤600KB。
 */
/**
 * [legacy-sync] 保持同步：该函数是导出 API，单测与同步调用方直接依赖其返回值；
 * 生图/视频主链路的写盘已改为 fs.promises，此处不强行异步化以免破坏调用语义。
 */
function prepareImageForUpload(filePath, {
  mode = '',
  maxBytes = 900 * 1024,
  maxSide = 1280,
  targetBytes = 200 * 1024,
} = {}) {
  const cleanPath = String(filePath || '').trim();
  const fallback = () => {
    try {
      const buf = fs.readFileSync(cleanPath); // [legacy-sync]
      const mime = inferImageMime(cleanPath);
      return {
        dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
        mime,
        buffer: buf,
        compressed: false,
        originalBytes: buf.length,
        compressedBytes: buf.length,
      };
    } catch {
      return { dataUrl: '', mime: '', buffer: Buffer.alloc(0), compressed: false, originalBytes: 0, compressedBytes: 0 };
    }
  };
  if (!cleanPath || !fs.existsSync(cleanPath)) return fallback();

  let originalBytes = 0;
  try { originalBytes = fs.statSync(cleanPath).size; } catch {}
  const dims = probeLocalImageDimensions(cleanPath);
  const longSide = dims ? Math.max(Number(dims.width) || 0, Number(dims.height) || 0) : 0;
  const needsCompress = originalBytes > maxBytes || longSide > maxSide;
  if (!needsCompress) return fallback();

  const api = getNativeImageApi();
  if (!api || typeof api.createFromPath !== 'function') return fallback();

  try {
    const image = api.createFromPath(cleanPath);
    if (!image || (typeof image.isEmpty === 'function' && image.isEmpty())) return fallback();
    const size = typeof image.getSize === 'function' ? image.getSize() : { width: longSide, height: longSide };
    const srcW = Math.max(1, Number(size.width) || 1);
    const srcH = Math.max(1, Number(size.height) || 1);
    const keepPng = String(mode || '') === 'inpaint_outpaint' || imageHasTransparency(image);
    let scale = Math.min(1, maxSide / Math.max(srcW, srcH));
    let outW = Math.max(1, Math.round(srcW * scale));
    let outH = Math.max(1, Math.round(srcH * scale));
    let best = null;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const resized = (outW === srcW && outH === srcH)
        ? image
        : image.resize({ width: outW, height: outH, quality: 'good' });
      if (keepPng) {
        const png = resized.toPNG();
        if (png && png.length > 0) {
          best = { buffer: png, mime: 'image/png', width: outW, height: outH };
          if (png.length <= targetBytes) break;
        }
      } else {
        for (const quality of [86, 80, 72, 64]) {
          const jpeg = resized.toJPEG(quality);
          if (jpeg && jpeg.length > 0) {
            best = { buffer: jpeg, mime: 'image/jpeg', width: outW, height: outH };
            if (jpeg.length <= targetBytes) break;
          }
        }
        if (best && best.buffer.length <= targetBytes) break;
      }
      scale *= 0.85;
      outW = Math.max(1, Math.round(outW * scale));
      outH = Math.max(1, Math.round(outH * scale));
    }

    if (!best || best.buffer.length === 0) return fallback();
    return {
      dataUrl: `data:${best.mime};base64,${best.buffer.toString('base64')}`,
      mime: best.mime,
      buffer: best.buffer,
      compressed: true,
      originalBytes,
      compressedBytes: best.buffer.length,
      originalWidth: srcW,
      originalHeight: srcH,
      width: best.width,
      height: best.height,
    };
  } catch {
    return fallback();
  }
}

function fileToImageDataUrl(filePath, options = {}) {
  return prepareImageForUpload(filePath, options).dataUrl;
}

function deriveDashscopeRoot(baseUrl) {
  const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
  const stripped = clean
    .replace(/\/services\/aigc\/multimodal-generation\/generation\/?$/i, '')
    .replace(/\/compatible-mode(?:\/v\d+(?:alpha\d*|beta\d*)?)?\/?$/i, '')
    .replace(/\/api\/v\d+\/?$/i, '')
    .replace(/\/v\d+\/?$/i, '')
    .replace(/\/+$/, '');
  return stripped || resolveOriginBaseUrl(clean);
}

function extractDashscopeImageInfo(json) {
  const choices = json?.output?.choices;
  if (Array.isArray(choices) && choices.length > 0) {
    const content = choices[0]?.message?.content;
    if (Array.isArray(content)) {
      for (const item of content) {
        if (item?.image) return { url: String(item.image) };
        if (item?.url) return { url: String(item.url) };
        if (item?.b64_image) return { b64: String(item.b64_image) };
      }
    }
  }
  const results = json?.output?.results;
  if (Array.isArray(results) && results.length > 0) {
    if (results[0]?.url) return { url: String(results[0].url) };
    if (results[0]?.b64_image) return { b64: String(results[0].b64_image) };
  }
  if (Array.isArray(json?.data) && json.data[0]) {
    if (json.data[0].b64_json) return { b64: String(json.data[0].b64_json) };
    if (json.data[0].url) return { url: String(json.data[0].url) };
  }
  return null;
}

async function saveDownloadedOrB64Image(info, outPngPath, fetchImpl, effSignal, originBaseUrl = '') {
  if (info?.b64) {
    await fsp.mkdir(path.dirname(outPngPath), { recursive: true });
    await fsp.writeFile(outPngPath, Buffer.from(info.b64, 'base64'));
    return outPngPath;
  }
  if (info?.url) {
    return saveOpenAiImageResponse({ data: [{ url: info.url }] }, outPngPath, fetchImpl, effSignal, originBaseUrl);
  }
  throw new Error('生图接口未返回有效图像 URL 或 Base64 数据');
}

function makeRefUnsupportedError(message, httpStatus = 0) {
  const err = new Error(message);
  err.code = 'REF_IMAGE_UNSUPPORTED';
  err.refImageUnsupported = true;
  if (httpStatus) err.httpStatus = httpStatus;
  return err;
}

function extractOpenAiImagePayload(json) {
  if (!json || typeof json !== 'object') return null;
  const fromArr = (arr) => {
    if (!Array.isArray(arr) || !arr[0]) return null;
    const item = arr[0];
    if (item.b64_json) return { b64_json: item.b64_json };
    if (item.url) return { url: item.url };
    if (item.image_url) return { url: typeof item.image_url === 'string' ? item.image_url : item.image_url?.url };
    if (item.image) return { url: item.image };
    return null;
  };
  return fromArr(json.data)
    || fromArr(json.result?.data)
    || fromArr(json.output?.results)
    || (json.output && typeof json.output === 'object' && !Array.isArray(json.output)
      ? (json.output.b64_json ? { b64_json: json.output.b64_json } : (json.output.url || json.output.image_url ? { url: json.output.url || json.output.image_url } : null))
      : null)
    || (json.b64_json ? { b64_json: json.b64_json } : null)
    || (json.image_url ? { url: typeof json.image_url === 'string' ? json.image_url : json.image_url?.url } : null)
    || (json.url ? { url: json.url } : null);
}

async function pollAsyncImageTask({
  submitJson = {},
  usedEndpoint = '',
  apiPrefix = '',
  originBaseUrl = '',
  headers = {},
  apiKey = '',
  fetchImpl = globalThis.fetch,
  effSignal = null,
  pollIntervalMs = 0,
  maxAsyncBudgetMs = MEDIA_RESILIENCE_DEFAULTS.imageMaxAsyncBudgetMs,
  pollHeaderTimeoutMs = MEDIA_RESILIENCE_DEFAULTS.pollHeaderTimeoutMs,
  streamStallTimeoutMs = MEDIA_RESILIENCE_DEFAULTS.streamStallTimeoutMs,
  maxBodyTransferMs = MEDIA_RESILIENCE_DEFAULTS.maxBodyTransferMs,
  startedAtMs = Date.now(),
  onProgress = null,
  onTaskSubmitted = null,
  remoteTaskBase = {},
}) {
  const taskId = String(
    submitJson?.task_id
    || submitJson?.id
    || submitJson?.data?.task_id
    || submitJson?.data?.id
    || '',
  ).trim();
  const explicitPollUrl = resolveMaybeRelativeUrl(
    submitJson?.poll_url
    || submitJson?.status_url
    || submitJson?.data?.poll_url
    || submitJson?.data?.status_url
    || '',
    originBaseUrl,
  );
  const encId = encodeURIComponent(taskId);
  const cleanEp = String(usedEndpoint || '').replace(/\/+$/, '');
  const candidates = [...new Set([
    explicitPollUrl,
    taskId ? `${apiPrefix}/images/tasks/${encId}` : '',
    taskId ? `${apiPrefix}/tasks/${encId}` : '',
    taskId && cleanEp ? `${cleanEp}/${encId}` : '',
  ].filter(Boolean))];

  if (candidates.length === 0) {
    throw new Error('异步生图任务缺少 task_id 或轮询地址');
  }

  let pollIdx = 0;
  let consecutivePollErrors = 0;
  const maxPollErrors = MEDIA_RESILIENCE_DEFAULTS.maxPollTransientErrors;
  const deadline = startedAtMs + Math.max(1000, Number(maxAsyncBudgetMs) || MEDIA_RESILIENCE_DEFAULTS.imageMaxAsyncBudgetMs);

  const initialPos = submitJson?.queue_position ?? submitJson?.queuePosition ?? submitJson?.data?.queue_position ?? null;
  const initialSt = String(submitJson?.status || submitJson?.task_status || submitJson?.state || 'queued').toLowerCase();
  const initialPct = normalizeUpstreamProgress(submitJson);
  const encTaskId = encodeURIComponent(taskId);
  const explicitCancelUrl = resolveMaybeRelativeUrl(
    submitJson?.cancel_url || submitJson?.data?.cancel_url || '',
    originBaseUrl,
  );
  const remoteTask = normalizeRemoteTask({
    ...remoteTaskBase,
    kind: 'image',
    taskId,
    pollUrl: candidates[0],
    pollUrls: candidates,
    cancelUrl: explicitCancelUrl || (originBaseUrl ? `${String(originBaseUrl).replace(/\/+$/, '')}/v1/tasks/${encTaskId}` : ''),
    submittedAt: startedAtMs,
    status: initialSt,
    queuePosition: initialPos,
    progress: initialPct,
  });
  if (typeof onTaskSubmitted === 'function') {
    try { onTaskSubmitted(remoteTask); } catch {}
  }
  let lastHeartbeat = {
    status: initialSt || 'queued',
    queuePosition: initialPos,
    progress: initialPct,
    elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
  };
  if (typeof onProgress === 'function') {
    const initialStage = ['processing', 'running', 'in_progress'].includes(initialSt) ? 'processing' : 'queued';
    const pctTxt = initialPct !== null ? ` (${initialPct}%)` : '';
    onProgress({
      stage: initialStage,
      queuePosition: initialPos,
      progress: initialPct,
      elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
      message: initialPos !== null && initialPos !== undefined
        ? `上游排队中（第 ${initialPos} 位）${pctTxt}…`
        : `${initialStage === 'processing' ? '异步生图处理中' : '异步生图任务已提交，正在等待处理'}${pctTxt}…`,
    });
  }

  let attempt = 0;
  while (Date.now() < deadline) {
    if (effSignal?.aborted) throw createAbortError();
    const waitMs = resolveDynamicPollIntervalMs(Date.now() - startedAtMs, pollIntervalMs);
    await abortableSleep(Math.min(waitMs, Math.max(10, deadline - Date.now())), effSignal);

    let pRes;
    let pJson;
    let cleanup = null;
    try {
      const fetched = await fetchWithHeaderTimeout(
        fetchImpl,
        candidates[pollIdx],
        { method: 'GET', headers },
        pollHeaderTimeoutMs,
        effSignal,
      );
      pRes = fetched.res;
      cleanup = fetched.cleanup;

      if (!pRes.ok) {
        cleanup();
        cleanup = null;
        if ([404, 405, 501].includes(pRes.status) && attempt === 0 && pollIdx + 1 < candidates.length) {
          pollIdx += 1;
          continue;
        }
        const errTxt = await readErrorBodyText(pRes, { apiKey, requestUrl: candidates[pollIdx] });
        const cls = classifyMediaFailure(pRes.status, errTxt);
        if (cls.kind === 'retryable' && consecutivePollErrors < maxPollErrors) {
          consecutivePollErrors += 1;
          continue;
        }
        throw attachHttpErrorMeta(
          new Error(`异步生图轮询失败（HTTP ${pRes.status}）${errTxt ? `：${errTxt}` : ''}`),
          pRes.status,
        );
      }

      pJson = await readResponseJsonWithStallTimeout(pRes, {
        stallTimeoutMs: streamStallTimeoutMs,
        maxTotalMs: maxBodyTransferMs,
        effSignal,
        requestCtrl: fetched.ctrl,
        cleanup,
        onChunkProgress: typeof onProgress === 'function'
          ? ({ receivedBytes, totalBytes }) => {
            if (receivedBytes < 131072) return;
            const pct = totalBytes > 0 ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : null;
            const sizeTxt = totalBytes > 0
              ? `${formatBytesCompact(receivedBytes)} / ${formatBytesCompact(totalBytes)}${pct !== null ? ` (${pct}%)` : ''}`
              : formatBytesCompact(receivedBytes);
            onProgress({
              stage: 'downloading',
              progress: pct,
              elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
              message: `图片已生成，正在拉取结果 · ${sizeTxt}`,
            });
          }
          : null,
      });
      cleanup = null;
    } catch (err) {
      if (typeof cleanup === 'function') {
        try { cleanup(); } catch {}
      }
      if (isAbortError(err, effSignal)) throw createAbortError();
      if (isReadOnlyTransientNetworkError(err) && consecutivePollErrors < maxPollErrors) {
        consecutivePollErrors += 1;
        if (typeof onProgress === 'function') {
          onProgress({
            stage: 'retrying',
            attempt: consecutivePollErrors,
            maxRetries: maxPollErrors,
            elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
            message: `拉取任务结果波动，正在重试（第 ${consecutivePollErrors}/${maxPollErrors} 次）…`,
          });
        }
        continue;
      }
      throw err;
    }

    consecutivePollErrors = 0;
    attempt += 1;
    const st = String(
      pJson?.status
      || pJson?.task_status
      || pJson?.state
      || pJson?.data?.status
      || pJson?.data?.task_status
      || pJson?.data?.state
      || '',
    ).toLowerCase();

    if (['failed', 'error', 'cancelled', 'canceled'].includes(st)) {
      const failMsg = pJson?.error?.message || pJson?.data?.error?.message || pJson?.data?.error || pJson?.detail || pJson?.message || st;
      throw attachHttpErrorMeta(new Error(`生图任务失败：${failMsg}`), pJson?.error?.status || 0);
    }

    const extracted = extractOpenAiImagePayload(pJson);
    if (extracted) {
      return { data: [extracted] };
    }

    const elapsedSec = Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000));
    const qPos = pJson?.queue_position ?? pJson?.queuePosition ?? pJson?.data?.queue_position ?? null;
    const normPct = normalizeUpstreamProgress(pJson);
    const stage = ['queued', 'pending', 'submitted'].includes(st) ? 'queued' : 'processing';
    if (!st || isRemotePendingStatus(st)) {
      lastHeartbeat = {
        status: st || 'queued',
        queuePosition: qPos,
        progress: normPct,
        elapsedSec,
      };
    }
    if (typeof onProgress === 'function') {
      const posTxt = qPos !== null && qPos !== undefined ? `（第 ${qPos} 位）` : '';
      const pctTxt = normPct !== null ? ` (${normPct}%)` : '';
      onProgress({
        stage,
        queuePosition: qPos,
        progress: normPct,
        elapsedSec,
        message: `${stage === 'queued' ? `上游排队中${posTxt}${pctTxt}` : `模型推理中${pctTxt}`} · 已等 ${formatElapsedCompact(elapsedSec)}`,
      });
    }
  }

  if (taskId) {
    const pendingTask = normalizeRemoteTask({
      ...remoteTask,
      status: lastHeartbeat?.status || 'queued',
      queuePosition: lastHeartbeat?.queuePosition ?? null,
      progress: lastHeartbeat?.progress ?? null,
      elapsedSec: lastHeartbeat?.elapsedSec || Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
      lastCheckedAt: Date.now(),
    });
    throw createRemotePendingError(
      pendingTask,
      `上游生图任务仍在排队/渲染（已等待 ${Math.round(maxAsyncBudgetMs / 1000)}s），已转入画布后台跟踪`,
    );
  }
  throw attachHttpErrorMeta(new Error(`异步生图任务轮询超时（已等待 ${Math.round(maxAsyncBudgetMs / 1000)}s）`), 504);
}

function isAsyncImagePendingResponse(status, json) {
  if (!json || typeof json !== 'object') return false;
  if (extractOpenAiImagePayload(json)) return false;
  const taskId = json.task_id || json.id || json.data?.task_id || json.data?.id;
  if (!taskId) return false;
  if (status === 202) return true;
  const st = String(json.status || json.task_status || json.state || json.data?.status || '').toLowerCase();
  return ['queued', 'pending', 'processing', 'running', 'in_progress', 'submitted'].includes(st);
}

async function callImageGenerationCore({
  baseUrl,
  apiKey,
  customHeaders = '',
  model,
  prompt,
  outPngPath,
  isVertical = false,
  aspectRatio = '',
  resolution = '',
  mode = '',
  negativePrompt = '',
  refImagePaths = [],
  userDataDir = '',
  providerId = '',
  tier = '',
  reviewApproved = false,
  budgetCapUsd = 0,
  spentUsd = undefined,
  protocol = '',
  useResponsesApi = false,
  useProviderQueue = false,
  abortSignal = null,
  signal = null,
  returnMeta = false,
  onProgress = null,
  onTaskSubmitted = null,
  syncTimeoutMs = MEDIA_RESILIENCE_DEFAULTS.imageSyncTimeoutMs,
  maxTransientRetries = MEDIA_RESILIENCE_DEFAULTS.maxTransientRetries,
  retryDelaysMs = MEDIA_RESILIENCE_DEFAULTS.retryDelaysMs,
  maxSyncBudgetMs = MEDIA_RESILIENCE_DEFAULTS.imageMaxSyncBudgetMs,
  pollIntervalMs = 0,
  maxAsyncBudgetMs = MEDIA_RESILIENCE_DEFAULTS.imageMaxAsyncBudgetMs,
  pollHeaderTimeoutMs = MEDIA_RESILIENCE_DEFAULTS.pollHeaderTimeoutMs,
  downloadHeaderTimeoutMs = MEDIA_RESILIENCE_DEFAULTS.downloadHeaderTimeoutMs,
  streamStallTimeoutMs = MEDIA_RESILIENCE_DEFAULTS.streamStallTimeoutMs,
  fetchImpl = globalThis.fetch,
}) {
  const effSignal = abortSignal || signal || null;
  if (effSignal?.aborted) throw createAbortError();

  if (!baseUrl || !model) {
    throw new Error('未配置有效的生图服务商 Base URL 或图像模型');
  }

  const startedAtMs = Date.now();
  const safeSyncTimeoutMs = Math.max(1000, Number(syncTimeoutMs) || MEDIA_RESILIENCE_DEFAULTS.imageSyncTimeoutMs);
  const safeMaxRetries = Math.max(0, Number(maxTransientRetries ?? MEDIA_RESILIENCE_DEFAULTS.maxTransientRetries));
  const safeDelays = Array.isArray(retryDelaysMs) && retryDelaysMs.length > 0
    ? retryDelaysMs
    : MEDIA_RESILIENCE_DEFAULTS.retryDelaysMs;
  const safeSyncBudgetMs = Math.max(1000, Number(maxSyncBudgetMs) || MEDIA_RESILIENCE_DEFAULTS.imageMaxSyncBudgetMs);

  const emitProgress = (prog) => {
    if (typeof onProgress !== 'function') return;
    try { onProgress(prog); } catch {}
  };
  const notifyTaskSubmitted = (meta = {}) => {
    if (typeof onTaskSubmitted !== 'function') return;
    try {
      onTaskSubmitted({
        ...meta,
        kind: 'image',
        model,
        providerId: providerId || '',
        baseUrl,
        outPath: outPngPath,
      });
    } catch {}
  };

  const imgCaps = mediaCapabilities.resolveImageModelCapabilities(model, { baseUrl });
  const explicitMode = String(mode || '').trim();
  const explicitRefMode = explicitMode === 'i2i_ref' || explicitMode === 'image_edit' || explicitMode === 'inpaint_outpaint';
  const strictEditProtocol = explicitMode === 'image_edit' || explicitMode === 'inpaint_outpaint';
  const maxRefLimit = Math.max(1, Number(imgCaps.maxRefImages) || 10);
  const validRefs = explicitMode === 't2i' ? [] : normalizeRefImagePaths(refImagePaths, maxRefLimit);

  if (explicitRefMode && validRefs.length === 0) {
    throw makeRefUnsupportedError(`已选择「${imgCaps.modeLabels?.[explicitMode] || explicitMode}」模式，但未传入有效的本地参考图文件`);
  }
  if (explicitRefMode && imgCaps.maxRefImages === 0) {
    throw makeRefUnsupportedError(`模型「${model}」仅支持纯文生图（t2i），不支持参考图垫图或图片编辑`);
  }
  if (validRefs.length > 0 && imgCaps.maxRefImages === 0 && imgCaps.protocolFamily === 'gemini_openai_images') {
    throw makeRefUnsupportedError(`模型「${model}」当前仅支持文生图，不提供 /images/edits 参考图编辑接口。请移除参考图，或改用支持参考图编辑的模型。`);
  }

  const targetSize = resolveImageSize(aspectRatio, isVertical, resolution, validRefs[0] || '', 'x');
  const shouldReturnObject = Boolean(returnMeta || validRefs.length > 0);

  // 官方 CLI 原生生图直连（Codex CLI 复用 ChatGPT Plus/Pro 额度、Antigravity agy CLI 复用 Nano Banana 额度）
  if (cliImageGen.isCliImageTarget(baseUrl, model, providerId)) {
    const cliRes = await cliImageGen.generateImageViaOfficialCli({
      baseUrl,
      model,
      providerId,
      prompt,
      outPngPath,
      refImagePaths: validRefs,
      aspectRatio: aspectRatio || (isVertical ? '9:16' : '16:9'),
      resolution,
      mode: explicitMode,
      negativePrompt,
      timeoutMs: Math.max(safeSyncBudgetMs, 180000),
      abortSignal: effSignal,
      onProgress: emitProgress,
    });
    if (shouldReturnObject) {
      return {
        path: cliRes.path,
        outPath: cliRes.path,
        model: cliRes.model || model,
        source: cliRes.source,
        protocol: cliRes.source,
        size: targetSize,
        refImageUsed: validRefs.length > 0,
        refImagesCount: validRefs.length,
        endpointUsed: baseUrl,
      };
    }
    return cliRes.path;
  }

  const rawClean = stripKnownEndpointSuffix(baseUrl);
  const originBaseUrl = resolveOriginBaseUrl(rawClean);
  const isGeminiHost = /generativelanguage\.googleapis\.com/i.test(rawClean);
  const apiPrefix = isGeminiHost
    ? `${originBaseUrl}/v1beta/openai`
    : (/\/v\d+(alpha\d*|beta\d*)?$/i.test(rawClean) ? rawClean : `${rawClean}/v1`);
  const genEndpoint = `${apiPrefix}/images/generations`;
  const editsEndpoint = `${apiPrefix}/images/edits`;

  const idempotencyKey = crypto.randomUUID();
  const baseReqHeaders = {
    'User-Agent': 'ZaoWu-Studio/1.0 (Desktop; OpenAI-Compatible)',
    Prefer: 'respond-async',
    'Idempotency-Key': idempotencyKey,
  };
  if (apiKey) baseReqHeaders.Authorization = `Bearer ${apiKey}`;

  // 成本路由与项目级预算熔断检查（可选启用，不传 budgetCapUsd 时保持零破坏）
  const effTier = costRouter ? costRouter.resolveTier({ tier, reviewApproved }) : String(tier || 'standard');
  const estImgCost = costRouter ? costRouter.estimateMediaCost({ kind: 'image', tier: effTier, model, count: 1, resolution }) : 0;
  if (costRouter && Number(budgetCapUsd) > 0) {
    const budgetCheck = costRouter.checkBudgetCircuitBreaker({
      budgetCapUsd,
      spentUsd,
      estimatedCostUsd: estImgCost,
      userDataDir,
      providerId,
    });
    if (!budgetCheck.allowed) {
      const bErr = new Error(budgetCheck.reason);
      bErr.code = 'BUDGET_EXCEEDED';
      bErr.budget = budgetCheck;
      throw bErr;
    }
  }

  // 分支 0：OpenAI Responses 多模态出图协议（/v1/responses + image_generation 工具）
  const wantResponsesProtocol = Boolean(
    useResponsesApi
    || String(protocol || '').trim().toLowerCase() === 'responses'
    || String(protocol || '').trim().toLowerCase() === 'openai_responses',
  );
  if (wantResponsesProtocol) {
    const respEndpoint = `${apiPrefix}/responses`;
    const respHeaders = applyGatewayHeaders(
      { ...baseReqHeaders, 'Content-Type': 'application/json' },
      { baseUrl, customHeaders },
    );
    const inputContent = [{ type: 'input_text', text: String(prompt || '') }];
    for (const rp of validRefs) {
      const dataUrl = fileToImageDataUrl(rp);
      if (dataUrl) inputContent.push({ type: 'input_image', image_url: dataUrl });
    }
    persistIdempotencyRecord(userDataDir, idempotencyKey, {
      kind: 'image',
      endpoint: respEndpoint,
      model,
      providerId,
      status: 'submitting',
    });
    const respRes = await fetchImpl(respEndpoint, {
      method: 'POST',
      headers: respHeaders,
      body: JSON.stringify({
        model: String(model),
        input: [{ role: 'user', content: inputContent }],
        tools: [{ type: 'image_generation', size: targetSize }],
      }),
      signal: combineAbortSignal(safeSyncTimeoutMs, effSignal),
    });
    if (!respRes.ok) {
      const errTxt = await readErrorBodyText(respRes, { apiKey, requestUrl: respEndpoint });
      persistIdempotencyRecord(userDataDir, idempotencyKey, { status: 'failed', httpStatus: respRes.status });
      throw attachHttpErrorMeta(
        new Error(`OpenAI Responses 出图失败（HTTP ${respRes.status}）${errTxt ? `：${errTxt}` : ''}`),
        respRes.status,
      );
    }
    const respJson = await respRes.json();
    const outputs = Array.isArray(respJson?.output) ? respJson.output : [];
    const imgCall = outputs.find((item) => item && item.type === 'image_generation_call' && item.result);
    if (!imgCall) {
      persistIdempotencyRecord(userDataDir, idempotencyKey, { status: 'empty_output' });
      throw new Error('OpenAI Responses 未返回 image_generation_call 图像数据');
    }
    await saveDownloadedOrB64Image({ b64: imgCall.result }, outPngPath, fetchImpl, effSignal, originBaseUrl);
    persistIdempotencyRecord(userDataDir, idempotencyKey, { status: 'done', outPath: outPngPath });
    recordMediaUsage(userDataDir, {
      kind: 'image',
      providerId,
      modelId: model,
      model,
      imageCount: 1,
      costUsd: estImgCost,
      tier: effTier,
    });
    return {
      ok: true,
      filePath: outPngPath,
      path: outPngPath,
      size: targetSize,
      endpointUsed: respEndpoint,
      protocolFamily: 'openai_responses_image',
      idempotencyKey,
      tier: effTier,
      refImagePaths: validRefs,
      refImageCount: validRefs.length,
      refImageUsed: validRefs.length > 0,
      refImageUnsupported: false,
      refImageMessage: '',
    };
  }

  // 分支 1：阿里云百炼 DashScope 原生多模态编辑（仅在百炼渠道/主机/compatible-mode 时触发，避免第三方 OpenAI 兼容中转站无效探测）
  const isDashscopeHost = /dashscope\.aliyuncs\.com/i.test(String(baseUrl || ''));
  const hasCompatibleMode = /\/compatible-mode(?:\/v\d+(?:alpha\d*|beta\d*)?)?\/?$/i.test(rawClean);
  const isExplicitDashscopeNative = /\/services\/aigc\/multimodal-generation/i.test(rawClean);
  const isDashscopeProvider = String(providerId || '').trim().toLowerCase() === 'dashscope';
  const isDashscopePath = /\/dashscope(\/|$)/i.test(rawClean);
  const shouldTryDashscope = Boolean(
    isExplicitDashscopeNative
    || isDashscopeHost
    || hasCompatibleMode
    || isDashscopeProvider
    || isDashscopePath,
  );

  if (shouldTryDashscope) {
    const dsRoot = deriveDashscopeRoot(rawClean);
    const dsEndpoint = isExplicitDashscopeNative
      ? rawClean
      : `${dsRoot}/api/v1/services/aigc/multimodal-generation/generation`;
    const dsSize = resolveImageSize(
      aspectRatio || (validRefs.length > 0 ? 'match_input' : '16:9'),
      isVertical,
      resolution || imgCaps.defaultResolution || '2K',
      validRefs[0] || '',
      '*',
    );
    const dsContent = [
      ...validRefs.map((rp) => ({ image: fileToImageDataUrl(rp) })),
      { text: String(prompt || '高质量写实画面') },
    ];
    const dsParams = {
      size: dsSize,
      n: 1,
      watermark: false,
      ...(!imgCaps.forbidNegativePrompt && negativePrompt ? { negative_prompt: String(negativePrompt) } : {}),
    };
    const dsHeaders = applyGatewayHeaders(
      { ...baseReqHeaders, 'Content-Type': 'application/json' },
      { baseUrl, customHeaders },
    );

    let dsRetryCount = 0;
    let dsJson = null;
    for (;;) {
      if (effSignal?.aborted) throw createAbortError();
      try {
        const dsRes = await fetchImpl(dsEndpoint, {
          method: 'POST',
          headers: dsHeaders,
          body: JSON.stringify({
            model: String(model),
            input: {
              messages: [{ role: 'user', content: dsContent }],
            },
            parameters: dsParams,
          }),
          signal: combineAbortSignal(safeSyncTimeoutMs, effSignal),
        });

        if (dsRes.ok) {
          dsJson = await dsRes.json();
          break;
        }

        const dsErrText = await readErrorBodyText(dsRes, { apiKey, requestUrl: dsEndpoint });
        const canFallbackOpenAi = !isDashscopeHost && !hasCompatibleMode && [404, 405, 501].includes(dsRes.status);
        if (canFallbackOpenAi) break;

        const cls = classifyMediaFailure(dsRes.status, dsErrText);
        if (cls.kind === 'retryable' && dsRetryCount < safeMaxRetries && (Date.now() - startedAtMs) < safeSyncBudgetMs) {
          const baseDelay = safeDelays[Math.min(dsRetryCount, safeDelays.length - 1)] || 4000;
          const delayMs = parseRetryAfterMs(dsRes.headers, baseDelay);
          dsRetryCount += 1;
          emitProgress({
            stage: 'retrying',
            attempt: dsRetryCount,
            maxRetries: safeMaxRetries,
            elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
            message: `上游较忙（HTTP ${dsRes.status}），第 ${dsRetryCount}/${safeMaxRetries} 次重试中…`,
          });
          await abortableSleep(delayMs, effSignal);
          continue;
        }
        throw attachHttpErrorMeta(
          new Error(`百炼生图接口失败（HTTP ${dsRes.status}）${dsErrText ? `：${dsErrText}` : ''}`),
          dsRes.status,
        );
      } catch (err) {
        if (isAbortError(err, effSignal)) throw createAbortError();
        if (isTruncatedJsonError(err) || isPossibleBilledTimeout(err, effSignal)) throw billedTimeoutError();
        if (err?.httpStatus || err?.isGatewayTimeout || err?.isBilledTimeout || /百炼.*失败|百炼多模态|上游网关|上游服务|请求体积|上游请求超时/.test(String(err?.message || ''))) {
          throw err;
        }
        const cls = classifyMediaFailure(0, err?.message || '', err);
        if (cls.kind === 'retryable' && dsRetryCount < safeMaxRetries && (Date.now() - startedAtMs) < safeSyncBudgetMs) {
          const delayMs = safeDelays[Math.min(dsRetryCount, safeDelays.length - 1)] || 4000;
          dsRetryCount += 1;
          emitProgress({
            stage: 'retrying',
            attempt: dsRetryCount,
            maxRetries: safeMaxRetries,
            elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
            message: `网络连接波动，第 ${dsRetryCount}/${safeMaxRetries} 次重试中…`,
          });
          await abortableSleep(delayMs, effSignal);
          continue;
        }
        if (isDashscopeHost || hasCompatibleMode || isDashscopeProvider || isDashscopePath) {
          throw new Error(`百炼生图请求失败：${redactSecretText(err?.message || '网络异常', apiKey)}`);
        }
        break;
      }
    }

    if (dsJson) {
      let imgInfo = extractDashscopeImageInfo(dsJson);
      const dsTaskId = dsJson?.output?.task_id || dsJson?.task_id || '';
      if (!imgInfo && dsTaskId) {
        const pollUrl = `${dsRoot}/api/v1/tasks/${encodeURIComponent(dsTaskId)}`;
        const dsRemoteTask = normalizeRemoteTask({
          kind: 'image',
          taskId: String(dsTaskId),
          pollUrl,
          pollUrls: [pollUrl],
          cancelUrl: originBaseUrl ? `${String(originBaseUrl).replace(/\/+$/, '')}/v1/tasks/${encodeURIComponent(dsTaskId)}` : '',
          model,
          providerId: providerId || '',
          baseUrl,
          outPath: outPngPath,
          submittedAt: startedAtMs,
          status: 'processing',
        });
        notifyTaskSubmitted(dsRemoteTask);
        const asyncDeadline = startedAtMs + Math.max(1000, Number(maxAsyncBudgetMs) || MEDIA_RESILIENCE_DEFAULTS.imageMaxAsyncBudgetMs);
        let pollErrCount = 0;
        let lastStatus = 'PENDING';
        let lastQueue = null;
        let lastProgress = null;
        while (Date.now() < asyncDeadline) {
          const pWait = resolveDynamicPollIntervalMs(Date.now() - startedAtMs, pollIntervalMs);
          await abortableSleep(Math.min(pWait, Math.max(10, asyncDeadline - Date.now())), effSignal);
          let pRes;
          try {
            pRes = await fetchImpl(pollUrl, { headers: dsHeaders, signal: combineAbortSignal(25000, effSignal) });
          } catch (pollErr) {
            if (isAbortError(pollErr, effSignal)) throw createAbortError();
            if (isReadOnlyTransientNetworkError(pollErr) && pollErrCount < MEDIA_RESILIENCE_DEFAULTS.maxPollTransientErrors) {
              pollErrCount += 1;
              continue;
            }
            throw pollErr;
          }
          if (!pRes.ok) {
            if (isTransientHttpStatus(pRes.status) && pollErrCount < MEDIA_RESILIENCE_DEFAULTS.maxPollTransientErrors) {
              pollErrCount += 1;
              continue;
            }
            continue;
          }
          pollErrCount = 0;
          const pJson = await pRes.json().catch(() => ({}));
          imgInfo = extractDashscopeImageInfo(pJson);
          if (imgInfo) break;
          const st = String(pJson?.output?.task_status || '').toUpperCase();
          lastStatus = st || 'PENDING';
          lastQueue = pJson?.output?.queue_position ?? pJson?.output?.queuePosition ?? pJson?.queue_position ?? null;
          lastProgress = normalizeUpstreamProgress(pJson);
          if (st === 'FAILED' || st === 'CANCELED') {
            throw new Error(`百炼多模态生图任务失败：${pJson?.message || st}`);
          }
          emitProgress({
            stage: 'processing',
            progress: lastProgress,
            ...(lastQueue !== null && lastQueue !== undefined ? { queuePosition: lastQueue } : {}),
            elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
            message: `模型处理中 · 已等 ${formatElapsedCompact((Date.now() - startedAtMs) / 1000)}`,
          });
        }
        if (!imgInfo) {
          const elapsedSec = Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000));
          throw createRemotePendingError(
            normalizeRemoteTask({
              ...dsRemoteTask,
              status: String(lastStatus || 'PENDING').toLowerCase(),
              queuePosition: lastQueue,
              progress: lastProgress,
              elapsedSec,
              lastCheckedAt: Date.now(),
            }),
            `百炼异步生图仍在排队/渲染（已等待 ${elapsedSec}s），已转入画布后台跟踪`,
          );
        }
      }
      if (imgInfo) {
        await saveDownloadedOrB64Image(imgInfo, outPngPath, fetchImpl, effSignal, originBaseUrl);
        recordMediaUsage(userDataDir, { kind: 'image', providerId, modelId: model, model, imageCount: 1, costUsd: estImgCost, tier: effTier });
        return {
          ok: true,
          filePath: outPngPath,
          path: outPngPath,
          size: dsSize,
          endpointUsed: dsEndpoint,
          protocolFamily: 'dashscope_multimodal',
          idempotencyKey,
          tier: effTier,
          refImagePaths: validRefs,
          refImageCount: validRefs.length,
          refImageUsed: validRefs.length > 0,
          refImageUnsupported: false,
          refImageMessage: '',
        };
      }
      throw new Error('百炼多模态接口未返回图像内容');
    }
  }

  // 分支 2：火山方舟 Ark Images 原生 JSON（支持单图/多图 image 数组）
  const isArkHost = /volces\.com/i.test(String(baseUrl || ''));
  if ((isArkHost || imgCaps.protocolFamily === 'volc_ark_images') && validRefs.length > 0) {
    const arkImgHeaders = applyGatewayHeaders(
      { ...baseReqHeaders, 'Content-Type': 'application/json' },
      { baseUrl, customHeaders },
    );
    const arkSize = resolveImageSize(aspectRatio, isVertical, resolution || imgCaps.defaultResolution || '2K', validRefs[0] || '', 'x');
    const arkImages = validRefs.map(fileToImageDataUrl);
    const arkBody = {
      model: String(model),
      prompt: String(prompt || ''),
      image: arkImages.length === 1 ? arkImages[0] : arkImages,
      size: arkSize,
      response_format: 'b64_json',
      watermark: false,
    };
    let arkImgRetryCount = 0;
    let arkJson = null;
    for (;;) {
      if (effSignal?.aborted) throw createAbortError();
      try {
        const arkRes = await fetchImpl(genEndpoint, {
          method: 'POST',
          headers: arkImgHeaders,
          body: JSON.stringify(arkBody),
          signal: combineAbortSignal(safeSyncTimeoutMs, effSignal),
        });
        if (arkRes.ok) {
          arkJson = await arkRes.json();
          break;
        }
        const arkErrText = await readErrorBodyText(arkRes, { apiKey, requestUrl: genEndpoint });
        const cls = classifyMediaFailure(arkRes.status, arkErrText);
        if (cls.kind === 'retryable' && arkImgRetryCount < safeMaxRetries && (Date.now() - startedAtMs) < safeSyncBudgetMs) {
          const baseDelay = safeDelays[Math.min(arkImgRetryCount, safeDelays.length - 1)] || 4000;
          const delayMs = parseRetryAfterMs(arkRes.headers, baseDelay);
          arkImgRetryCount += 1;
          await abortableSleep(delayMs, effSignal);
          continue;
        }
        if (explicitRefMode || (![404, 405].includes(arkRes.status))) {
          throw attachHttpErrorMeta(
            makeRefUnsupportedError(
              `参考图生图接口不支持或失败（HTTP ${arkRes.status}）${arkErrText ? `：${arkErrText}` : ''}`,
              arkRes.status,
            ),
            arkRes.status,
          );
        }
        break;
      } catch (err) {
        if (isAbortError(err, effSignal)) throw createAbortError();
        if (isTruncatedJsonError(err) || isPossibleBilledTimeout(err, effSignal)) throw billedTimeoutError();
        if (err?.code === 'REF_IMAGE_UNSUPPORTED' || err?.httpStatus || err?.isBilledTimeout) throw err;
        const cls = classifyMediaFailure(0, err?.message || '', err);
        if (cls.kind === 'retryable' && arkImgRetryCount < safeMaxRetries && (Date.now() - startedAtMs) < safeSyncBudgetMs) {
          const delayMs = safeDelays[Math.min(arkImgRetryCount, safeDelays.length - 1)] || 4000;
          arkImgRetryCount += 1;
          await abortableSleep(delayMs, effSignal);
          continue;
        }
        throw err;
      }
    }
    if (arkJson) {
      await saveOpenAiImageResponse(arkJson, outPngPath, fetchImpl, effSignal, originBaseUrl);
      recordMediaUsage(userDataDir, { kind: 'image', providerId, modelId: model, model, imageCount: 1, costUsd: estImgCost, tier: effTier });
      return {
        ok: true,
        filePath: outPngPath,
        path: outPngPath,
        size: arkSize,
        endpointUsed: genEndpoint,
        protocolFamily: 'volc_ark_images',
        idempotencyKey,
        tier: effTier,
        refImagePaths: validRefs,
        refImageCount: validRefs.length,
        refImageUsed: true,
        refImageUnsupported: false,
        refImageMessage: '',
      };
    }
  }

  let refImageUnsupported = false;
  let refImageMessage = '';
  let jsonRefFallback = false;
  let jsonRefImages = null;

  // 分支 3：OpenAI 兼容渠道；存在本地参考图时优先尝试 /images/edits（multipart/form-data，支持 Prefer: respond-async 与 202 轮询）
  if (validRefs.length > 0) {
    const editHeaders = applyGatewayHeaders({ ...baseReqHeaders }, { baseUrl, customHeaders });
    for (const k of Object.keys(editHeaders)) {
      if (k.toLowerCase() === 'content-type') delete editHeaders[k];
    }

    let editUseResponseFormat = true;
    let editFormatDowngraded = false;
    const buildEditForm = () => {
      const form = new FormData();
      form.append('model', String(model || ''));
      form.append('prompt', String(prompt || ''));
      form.append('n', '1');
      form.append('size', targetSize);
      if (editUseResponseFormat) form.append('response_format', 'url');
      validRefs.forEach((refPath, idx) => {
        const prepared = prepareImageForUpload(refPath, { mode: explicitMode });
        if (!prepared.buffer || prepared.buffer.length === 0) return;
        const ext = prepared.mime === 'image/jpeg' ? '.jpg' : '.png';
        const baseName = path.basename(refPath, path.extname(refPath)) || `ref-${idx + 1}`;
        const fileName = `${baseName}${ext}`;
        form.append(validRefs.length > 1 ? 'image[]' : 'image', new Blob([prepared.buffer], { type: prepared.mime }), fileName);
      });
      return form;
    };

    let editRetryCount = 0;
    let editSubmitted = false;
    let editSubmittedStatus = 0;
    let editJson = null;
    for (;;) {
      if (effSignal?.aborted) throw createAbortError();
      try {
        const editSlowTimer = setTimeout(() => {
          emitProgress({
            stage: 'processing',
            elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
            message: '上游响应较慢，仍在等待…',
          });
        }, 8000);
        let editRes;
        try {
          editRes = await fetchImpl(editsEndpoint, {
            method: 'POST',
            headers: editHeaders,
            body: buildEditForm(),
            signal: combineAbortSignal(safeSyncTimeoutMs, effSignal),
          });
        } finally {
          clearTimeout(editSlowTimer);
        }
        if (editRes.ok || editRes.status === 202) {
          editSubmittedStatus = editRes.status;
          editJson = await editRes.json();
          editSubmitted = true;
          break;
        }
        const editErrText = await readErrorBodyText(editRes, { apiKey, requestUrl: editsEndpoint });
        const cls = classifyMediaFailure(editRes.status, editErrText);
        if (cls.code === 'CONTENT_POLICY' || [401, 402, 403, 413].includes(editRes.status)) {
          const fastErr = attachHttpErrorMeta(
            new Error(`参考图生图接口失败（HTTP ${editRes.status}）${editErrText ? `：${editErrText}` : ''}`),
            editRes.status,
          );
          fastErr.errorCode = cls.code;
          throw fastErr;
        }
        if ([400, 422].includes(editRes.status) && editUseResponseFormat && !editFormatDowngraded && /response_format|format/i.test(editErrText)) {
          editFormatDowngraded = true;
          editUseResponseFormat = false;
          continue;
        }
        if ([400, 404, 405, 415, 422, 501].includes(editRes.status)) {
          const msg = `当前生图通道不支持参考图编辑接口（/images/edits 返回 HTTP ${editRes.status}${editErrText ? `：${editErrText}` : ''}）`;
          const canJsonFallback = !strictEditProtocol;
          if (canJsonFallback) {
            jsonRefFallback = true;
            jsonRefImages = validRefs
              .map((p) => prepareImageForUpload(p, { mode: explicitMode }).dataUrl)
              .filter(Boolean);
            if (jsonRefImages.length === 0) {
              throw attachHttpErrorMeta(makeRefUnsupportedError('参考图预处理失败，无法以 JSON image_url 方式重试', editRes.status), editRes.status);
            }
            break;
          }
          throw attachHttpErrorMeta(makeRefUnsupportedError(msg, editRes.status), editRes.status);
        }
        // 修 B5：持久化 Idempotency-Key 至任务表；/images/edits 遇到 502/503/504 网关错误或超时时
        // 绝不二次 POST /images/generations 造成重复扣费，仅做只读幂等状态查询或受控提示！
        if ([502, 503, 504].includes(editRes.status)) {
          persistIdempotencyRecord(userDataDir, idempotencyKey, {
            kind: 'image',
            endpoint: editsEndpoint,
            model,
            providerId,
            status: 'gateway_uncertain',
            httpStatus: editRes.status,
            outPath: outPngPath,
          });
          // 仅做只读 GET 幂等状态查询，绝不发起二次 POST
          const idempQueryUrls = [
            `${apiPrefix}/tasks/${encodeURIComponent(idempotencyKey)}`,
            `${apiPrefix}/images/tasks/${encodeURIComponent(idempotencyKey)}`,
          ];
          for (const qUrl of idempQueryUrls) {
            try {
              const qRes = await fetchImpl(qUrl, {
                method: 'GET',
                headers: applyGatewayHeaders({ ...baseReqHeaders }, { baseUrl, customHeaders }),
                signal: combineAbortSignal(8000, effSignal),
              });
              if (qRes && qRes.ok) {
                const qJson = await qRes.json().catch(() => null);
                const recoveredImg = qJson && (qJson.data?.[0]?.url || qJson.data?.[0]?.b64_json || extractDashscopeImageInfo(qJson));
                if (recoveredImg) {
                  editJson = qJson;
                  editSubmitted = true;
                  editSubmittedStatus = 200;
                  persistIdempotencyRecord(userDataDir, idempotencyKey, { status: 'done', recoveredByGet: true });
                  break;
                }
              }
            } catch {
              // 只读查询异常忽略，继续进入受控失败提示
            }
          }
          if (editSubmitted) break;
          const noFallbackErr = attachHttpErrorMeta(
            new Error(`参考图编辑接口上游网关异常（HTTP ${editRes.status}）。为防止重复扣费，已停止自动回退至 /images/generations 二次提交；已保存幂等键 ${idempotencyKey}，请稍后查询任务状态。`),
            editRes.status,
          );
          noFallbackErr.code = 'EDITS_GATEWAY_ERROR_NO_FALLBACK';
          noFallbackErr.idempotencyKey = idempotencyKey;
          noFallbackErr.possibleBilled = true;
          throw noFallbackErr;
        }
        if (cls.kind === 'retryable' && editRetryCount < safeMaxRetries && (Date.now() - startedAtMs) < safeSyncBudgetMs) {
          const baseDelay = safeDelays[Math.min(editRetryCount, safeDelays.length - 1)] || 4000;
          const delayMs = parseRetryAfterMs(editRes.headers, baseDelay);
          editRetryCount += 1;
          emitProgress({
            stage: 'retrying',
            attempt: editRetryCount,
            maxRetries: safeMaxRetries,
            elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
            message: `上游较忙（HTTP ${editRes.status}），第 ${editRetryCount}/${safeMaxRetries} 次重试中…`,
          });
          await abortableSleep(delayMs, effSignal);
          continue;
        }
        throw attachHttpErrorMeta(
          new Error(`参考图生图接口失败（HTTP ${editRes.status}）${editErrText ? `：${editErrText}` : ''}`),
          editRes.status,
        );
      } catch (err) {
        if (isAbortError(err, effSignal)) throw createAbortError();
        if (isTruncatedJsonError(err) || isPossibleBilledTimeout(err, effSignal)) throw billedTimeoutError();
        if (err?.code === 'REF_IMAGE_UNSUPPORTED' || err?.code === 'REMOTE_TASK_PENDING' || err?.pendingRemote === true || err?.httpStatus || err?.isGatewayTimeout || err?.isBilledTimeout || /参考图生图接口失败|异步生图|生图任务失败|上游网关|上游服务|请求体积|上游请求超时/.test(String(err?.message || ''))) throw err;
        const cls = classifyMediaFailure(0, err?.message || '', err);
        if (cls.kind === 'retryable' && editRetryCount < safeMaxRetries && (Date.now() - startedAtMs) < safeSyncBudgetMs) {
          const delayMs = safeDelays[Math.min(editRetryCount, safeDelays.length - 1)] || 4000;
          editRetryCount += 1;
          emitProgress({
            stage: 'retrying',
            attempt: editRetryCount,
            maxRetries: safeMaxRetries,
            elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
            message: `连接波动，第 ${editRetryCount}/${safeMaxRetries} 次重试中…`,
          });
          await abortableSleep(delayMs, effSignal);
          continue;
        }
        const msg = `当前生图通道暂不支持参考图编辑（${redactSecretText(err?.message || '端点不可用', apiKey)}）`;
        // 网络/TLS 层错误（请求未到达上游）绝不误报成「不支持参考图」。
        if (isTransientNetworkError(err) || isReadOnlyTransientNetworkError(err) || /fetch failed|TLS|EPROTO|socket hang up|ECONNABORTED/i.test(String(err?.message || ''))) {
          throw attachHttpErrorMeta(new Error(`参考图生图接口请求失败：${formatNetworkErrorDetail(err)}`), 0);
        }
        if (strictEditProtocol) {
          throw makeRefUnsupportedError(msg);
        }
        jsonRefFallback = true;
        jsonRefImages = validRefs
          .map((p) => prepareImageForUpload(p, { mode: explicitMode }).dataUrl)
          .filter(Boolean);
        break;
      }
    }
    if (editSubmitted) {
      if (isAsyncImagePendingResponse(editSubmittedStatus, editJson)) {
        editJson = await pollAsyncImageTask({
          submitJson: editJson,
          usedEndpoint: editsEndpoint,
          apiPrefix,
          originBaseUrl,
          headers: applyGatewayHeaders({ ...baseReqHeaders }, { baseUrl, customHeaders }),
          apiKey,
          fetchImpl,
          effSignal,
          pollIntervalMs,
          maxAsyncBudgetMs,
          pollHeaderTimeoutMs,
          streamStallTimeoutMs,
          startedAtMs,
          onProgress: emitProgress,
          onTaskSubmitted: notifyTaskSubmitted,
        });
      }
      await saveOpenAiImageResponse(editJson, outPngPath, fetchImpl, effSignal, originBaseUrl, {
        onProgress: emitProgress,
        startedAtMs,
        downloadHeaderTimeoutMs,
        streamStallTimeoutMs,
        headers: editHeaders,
      });
      persistIdempotencyRecord(userDataDir, idempotencyKey, { status: 'done', outPath: outPngPath, endpoint: editsEndpoint });
      recordMediaUsage(userDataDir, { kind: 'image', providerId, modelId: model, model, imageCount: 1, costUsd: estImgCost, tier: effTier });
      return {
        ok: true,
        filePath: outPngPath,
        path: outPngPath,
        size: targetSize,
        endpointUsed: editsEndpoint,
        idempotencyKey,
        tier: effTier,
        refImagePaths: validRefs,
        refImageCount: validRefs.length,
        refImageUsed: true,
        refImageUnsupported: false,
        refImageMessage: '',
      };
    }
  }

  const reqId = `zw-img-${crypto.randomUUID()}`;
  const jsonHeaders = applyGatewayHeaders(
    { ...baseReqHeaders, 'Content-Type': 'application/json', 'X-Request-Id': reqId },
    { baseUrl, customHeaders },
  );

  let reqSize = targetSize;
  let includeResponseFormat = true;
  let downgradeAttempt = 0;
  const triedSizes = new Set([reqSize]);
  const buildAspectPreservingDowngradeQueue = () => {
    const ratioKey = mediaCapabilities.normalizeAspectRatioKey(aspectRatio, isVertical);
    const out = [];
    const curMatch = /^(\d+)x(\d+)$/i.exec(reqSize);
    const curMax = curMatch ? Math.max(Number(curMatch[1]), Number(curMatch[2])) : 1024;
    if (curMax >= 3000) {
      out.push(mediaCapabilities.resolvePixelDimensions({ aspectRatio: ratioKey, resolution: '2K', delimiter: 'x', isVertical }).size);
      out.push(mediaCapabilities.resolvePixelDimensions({ aspectRatio: ratioKey, resolution: '1K', delimiter: 'x', isVertical }).size);
    } else if (curMax >= 2000) {
      out.push(mediaCapabilities.resolvePixelDimensions({ aspectRatio: ratioKey, resolution: '1K', delimiter: 'x', isVertical }).size);
    }
    out.push('1024x1024');
    return out.filter((s, idx, arr) => s && !triedSizes.has(s) && arr.indexOf(s) === idx);
  };
  const downgradeQueue = buildAspectPreservingDowngradeQueue();
  let transientRetryCount = 0;
  let json = null;
  let genSubmittedStatus = 0;

  for (;;) {
    if (effSignal?.aborted) throw createAbortError();
    const bodyObj = {
      model,
      prompt,
      n: 1,
      size: reqSize,
      ...(jsonRefImages && jsonRefImages.length > 0
        ? { image_url: jsonRefImages.length > 1 ? jsonRefImages : jsonRefImages[0] }
        : {}),
      ...(includeResponseFormat ? { response_format: 'url' } : {}),
    };
    try {
      let res;
      const genSlowTimer = setTimeout(() => {
        emitProgress({
          stage: 'processing',
          elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
          message: '上游响应较慢，仍在等待…',
        });
      }, 8000);
      try {
        res = await fetchImpl(genEndpoint, {
          method: 'POST',
          headers: jsonHeaders,
          body: JSON.stringify(bodyObj),
          signal: combineAbortSignal(safeSyncTimeoutMs, effSignal),
        });
      } finally {
        clearTimeout(genSlowTimer);
      }
      if (res.ok || res.status === 202) {
        genSubmittedStatus = res.status;
        json = await res.json();
        break;
      }
      const errDetail = await readErrorBodyText(res, { apiKey, requestUrl: genEndpoint });
      const cls = classifyMediaFailure(res.status, errDetail);
      const hasNextDowngrade = downgradeQueue.length > 0 || includeResponseFormat;
      const canDowngradeParams = downgradeAttempt < 3
        && hasNextDowngrade
        && [400, 422].includes(res.status)
        && cls.code !== 'CONTENT_POLICY'
        && (
          /size|1k|2k|4k|response_format|unsupported|resolution|format/i.test(errDetail)
          || reqSize !== '1024x1024'
          || includeResponseFormat
        );
      if (canDowngradeParams) {
        downgradeAttempt += 1;
        includeResponseFormat = false;
        // 如果上游明确要求 1024x1024，则直接跳转至 1024x1024，否则按 4K -> 2K -> 1K 保持原画幅阶梯降级
        if (/1024x1024/i.test(errDetail) && !triedSizes.has('1024x1024')) {
          reqSize = '1024x1024';
          triedSizes.add(reqSize);
          downgradeQueue.length = 0;
        } else if (downgradeQueue.length > 0) {
          reqSize = downgradeQueue.shift();
          triedSizes.add(reqSize);
        }
        continue;
      }
      if (cls.kind === 'retryable' && transientRetryCount < safeMaxRetries && (Date.now() - startedAtMs) < safeSyncBudgetMs) {
        const baseDelay = safeDelays[Math.min(transientRetryCount, safeDelays.length - 1)] || 4000;
        const delayMs = parseRetryAfterMs(res.headers, baseDelay);
        transientRetryCount += 1;
        emitProgress({
          stage: 'retrying',
          attempt: transientRetryCount,
          maxRetries: safeMaxRetries,
          elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
          message: `上游较忙（HTTP ${res.status}），第 ${transientRetryCount}/${safeMaxRetries} 次重试中…`,
        });
        await abortableSleep(delayMs, effSignal);
        continue;
      }
      if (jsonRefImages && jsonRefImages.length > 0 && [400, 404, 405, 415, 422, 501].includes(res.status)) {
        throw attachHttpErrorMeta(
          makeRefUnsupportedError(`参考图 JSON image_url 协议也不被当前渠道支持（HTTP ${res.status}${errDetail ? `：${errDetail}` : ''}）`, res.status),
          res.status,
        );
      }
      throw attachHttpErrorMeta(
        new Error(`生图接口失败（HTTP ${res.status}）${errDetail ? `：${errDetail}` : ''}`),
        res.status,
      );
    } catch (err) {
      if (isAbortError(err, effSignal)) throw createAbortError();
      if (isTruncatedJsonError(err) || isPossibleBilledTimeout(err, effSignal)) throw billedTimeoutError();
      if (err?.code === 'REMOTE_TASK_PENDING' || err?.pendingRemote === true || err?.httpStatus || err?.isBilledTimeout || /生图接口失败|异步生图|生图任务失败/.test(String(err?.message || ''))) throw err;
      const cls = classifyMediaFailure(0, err?.message || '', err);
      if (cls.kind === 'retryable' && transientRetryCount < safeMaxRetries && (Date.now() - startedAtMs) < safeSyncBudgetMs) {
        const delayMs = safeDelays[Math.min(transientRetryCount, safeDelays.length - 1)] || 4000;
        transientRetryCount += 1;
        emitProgress({
          stage: 'retrying',
          attempt: transientRetryCount,
          maxRetries: safeMaxRetries,
          elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
          message: `连接波动，第 ${transientRetryCount}/${safeMaxRetries} 次重试中…`,
        });
        await abortableSleep(delayMs, effSignal);
        continue;
      }
      throw err;
    }
  }

  if (isAsyncImagePendingResponse(genSubmittedStatus, json)) {
    json = await pollAsyncImageTask({
      submitJson: json,
      usedEndpoint: genEndpoint,
      apiPrefix,
      originBaseUrl,
      headers: jsonHeaders,
      apiKey,
      fetchImpl,
      effSignal,
      pollIntervalMs,
      maxAsyncBudgetMs,
      pollHeaderTimeoutMs,
      streamStallTimeoutMs,
      startedAtMs,
      onProgress: emitProgress,
      onTaskSubmitted: notifyTaskSubmitted,
    });
  }

  await saveOpenAiImageResponse(json, outPngPath, fetchImpl, effSignal, originBaseUrl, {
    onProgress: emitProgress,
    startedAtMs,
    downloadHeaderTimeoutMs,
    streamStallTimeoutMs,
    headers: jsonHeaders,
  });
  recordMediaUsage(userDataDir, { kind: 'image', providerId, modelId: model, model, imageCount: 1, costUsd: estImgCost, tier: effTier });

  if (shouldReturnObject) {
    return {
      ok: true,
      filePath: outPngPath,
      path: outPngPath,
      size: reqSize,
      endpointUsed: genEndpoint,
      idempotencyKey,
      tier: effTier,
      refImagePaths: validRefs,
      refImageCount: validRefs.length,
      refImageUsed: validRefs.length > 0,
      refImageUnsupported,
      refImageMessage: refImageMessage || (jsonRefFallback ? '已通过 JSON image_url 参考图协议提交' : ''),
    };
  }
  return outPngPath;
}

/* ------------------------- 媒体任务持久化防护包装 ------------------------- */

let mediaJobRuntimeMod = null;
function getMediaJobRuntime() {
  if (mediaJobRuntimeMod === null) {
    try {
      mediaJobRuntimeMod = require('./media-job-runtime.cjs');
    } catch {
      mediaJobRuntimeMod = false;
    }
  }
  return mediaJobRuntimeMod || null;
}

function isUsableOutputFile(filePath) {
  try {
    const st = fs.statSync(String(filePath || '')); // [legacy-sync]
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

function buildRecoveredImageResult(record = {}, options = {}, imgPath = '') {
  const hasRefs = Array.isArray(options.refImagePaths)
    ? options.refImagePaths.length > 0
    : Boolean(options.refImagePaths);
  const wantObject = record && record.resultWantObject !== undefined
    ? Boolean(record.resultWantObject)
    : Boolean(options.returnMeta || (String(options.mode || '').trim() !== 't2i' && hasRefs));
  if (!wantObject) return imgPath;
  const tpl = record && record.resultTemplate && typeof record.resultTemplate === 'object'
    ? record.resultTemplate
    : {};
  let refList = [];
  try {
    refList = options.mode === 't2i' ? [] : normalizeRefImagePaths(options.refImagePaths, 10);
  } catch {
    refList = [];
  }
  return {
    ok: true,
    filePath: imgPath,
    path: imgPath,
    size: String(tpl.size || ''),
    endpointUsed: String(tpl.endpointUsed || record?.remoteTask?.endpointUsed || ''),
    idempotencyKey: String(record?.idempotencyKey || ''),
    tier: String(tpl.tier || ''),
    refImagePaths: refList,
    refImageCount: refList.length,
    refImageUsed: refList.length > 0,
    refImageUnsupported: false,
    refImageMessage: '',
    recoveredFromMediaJob: true,
  };
}

/**
 * 生图统一入口：传入 jobContext（项目目录 / 板 / 节点）时启用媒体任务防重复提交与恢复；
 * 未传时保持原有 callImageGenerationCore 行为完全不变。
 */
async function callImageGeneration(options = {}) {
  const opts = (options && typeof options === 'object') ? options : {};
  const jobContext = opts.jobContext && typeof opts.jobContext === 'object' ? opts.jobContext : null;
  if (!jobContext) return callImageGenerationCore(opts);
  const runtime = getMediaJobRuntime();
  const outDir = String(jobContext.outDir || '').trim() || (opts.outPngPath ? path.dirname(opts.outPngPath) : '');
  const boardId = String(jobContext.boardId || '').trim();
  const nodeId = String(jobContext.nodeId || '').trim();
  if (!runtime || typeof runtime.runGuardedMediaJob !== 'function' || !outDir || !boardId || !nodeId) {
    return callImageGenerationCore(opts);
  }

  const rawRefs = Array.isArray(opts.refImagePaths)
    ? opts.refImagePaths
    : (opts.refImagePaths ? [opts.refImagePaths] : []);
  const refFiles = [];
  for (let i = 0; i < rawRefs.length; i += 1) {
    const item = rawRefs[i];
    const filePath = typeof item === 'string' ? item : String(item?.path || item?.filePath || '').trim();
    if (filePath) refFiles.push({ role: `ref_${i}`, path: filePath });
  }

  const mode = String(opts.mode || '').trim();
  const wantMeta = Boolean(opts.returnMeta || (mode !== 't2i' && refFiles.length > 0));
  const baseUrl = opts.baseUrl || '';
  const providerId = opts.providerId || '';
  const model = opts.model || '';
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const effSignal = opts.abortSignal || opts.signal || null;
  const providerAuth = {
    baseUrl,
    imageBaseUrl: baseUrl,
    apiKey: opts.apiKey || '',
    imageApiKey: opts.apiKey || '',
    customHeaders: opts.customHeaders || '',
    imageCustomHeaders: opts.customHeaders || '',
  };

  const scope = {
    kind: 'image',
    outDir,
    boardId,
    nodeId,
    model,
    providerId,
    baseUrl,
    prompt: opts.prompt || '',
    params: {
      mode,
      isVertical: Boolean(opts.isVertical),
      aspectRatio: opts.aspectRatio || '',
      resolution: opts.resolution || '',
      negativePrompt: opts.negativePrompt || '',
      protocol: opts.protocol || '',
      useResponsesApi: Boolean(opts.useResponsesApi),
      returnMeta: Boolean(opts.returnMeta),
      ...(jobContext.params && typeof jobContext.params === 'object' ? jobContext.params : {}),
    },
    inputFiles: refFiles,
  };

  return runtime.runGuardedMediaJob({
    scope,
    forceNewSubmit: jobContext.forceNewSubmit !== undefined
      ? Boolean(jobContext.forceNewSubmit)
      : Boolean(opts.forceNewSubmit),
    signal: effSignal,
    onTaskSubmitted: typeof opts.onTaskSubmitted === 'function' ? opts.onTaskSubmitted : null,
    plannedArtifacts: opts.outPngPath ? [{ role: 'primary', path: opts.outPngPath }] : [],
    submit: async ({ notifySubmitted }) => {
      const result = await callImageGenerationCore({
        ...opts,
        onTaskSubmitted: (meta) => {
          try {
            notifySubmitted(meta, {
              resultWantObject: wantMeta,
              resultTemplate: {
                size: meta?.size || meta?.remoteTask?.size || '',
                endpointUsed: meta?.endpointUsed || '',
                tier: meta?.tier || '',
              },
            });
          } catch {}
        },
      });
      const artifactPath = typeof result === 'string'
        ? result
        : (result?.filePath || result?.path || opts.outPngPath || '');
      return {
        result,
        artifacts: artifactPath ? [{ role: 'primary', path: artifactPath }] : [],
      };
    },
    poll: async (record) => {
      const rt = normalizeRemoteTask(record.remoteTask || {
        kind: 'image',
        taskId: record.taskId || '',
        outPath: record.plannedArtifacts?.[0]?.path || opts.outPngPath || '',
      });
      const outPngPath = rt.outPath || record.plannedArtifacts?.[0]?.path || opts.outPngPath || '';
      if (outPngPath && isUsableOutputFile(outPngPath)) {
        const result = buildRecoveredImageResult(record, opts, outPngPath);
        return { outcome: 'done', result, artifacts: [{ role: 'primary', path: outPngPath }], recordPatch: { plannedArtifacts: [] } };
      }
      const polled = await pollRemoteMediaTaskOnce({
        remoteTask: rt,
        providerConfig: providerAuth,
        outDir,
        outPngPath,
        boardId,
        nodeId,
        onProgress: typeof opts.onProgress === 'function' ? opts.onProgress : null,
        fetchImpl,
        abortSignal: effSignal,
        ffprobePath: opts.ffprobePath || '',
      });
      if (polled.state === 'done') {
        const imgPath = polled.imagePath || polled.path || outPngPath;
        const result = buildRecoveredImageResult(record, opts, imgPath);
        return { outcome: 'done', result, artifacts: [{ role: 'primary', path: imgPath }] };
      }
      if (polled.state === 'pending') {
        return { outcome: 'pending', remoteTask: polled.remoteTask };
      }
      return {
        outcome: polled.state === 'expired' ? 'expired' : 'failed',
        error: polled.error || new Error('上游生图任务失败'),
      };
    },
  });
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 构造精美电影分镜帧 HTML，供 Electron 离屏截图成高清 PNG，中文字体 100% 锐利 */
function buildStoryboardHtml({ shot, index, total, projectTitle, isVertical, aspectRatio = '' }) {
  const palettes = [
    ['#1C2331', '#2B3A55'],
    ['#1E292B', '#2E4745'],
    ['#2A2229', '#4A3643'],
    ['#26241E', '#484132'],
  ];
  const [c1, c2] = palettes[index % palettes.length];
  const { width, height } = resolveStoryboardDimensions(aspectRatio, isVertical);
  const portrait = height > width;
  const no = String(shot?.shotNo || index + 1).padStart(2, '0');
  const line = shot?.narration || shot?.dialogue || '';

  return `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      width: ${width}px; height: ${height}px; overflow: hidden;
      background: radial-gradient(circle at 25% 20%, ${c2} 0%, ${c1} 65%, #0D0E12 100%);
      color: #F5F5F7; font-family: "Microsoft YaHei", "PingFang SC", sans-serif;
      display: flex; flex-direction: column; justify-content: space-between; padding: ${portrait ? 84 : 72}px;
      position: relative;
    }
    .frame-guide {
      position: absolute; inset: ${portrait ? 44 : 38}px;
      border: 1px solid rgba(255,255,255,0.14); pointer-events: none;
    }
    .top { display: flex; justify-content: space-between; align-items: center; font-size: ${portrait ? 28 : 24}px; opacity: .82; letter-spacing: .06em; }
    .badge { padding: 8px 22px; border-radius: 999px; background: rgba(255,255,255,0.14); font-weight: 600; }
    .center { display: flex; flex-direction: column; gap: 24px; max-width: ${portrait ? 900 : Math.min(1440, width - 160)}px; padding-bottom: ${portrait ? 280 : 240}px; }
    .shot-num { font-size: ${portrait ? 30 : 26}px; color: #93C5FD; font-weight: 600; letter-spacing: .08em; }
    .prompt { font-size: ${portrait ? 44 : 42}px; line-height: 1.44; font-weight: 600; color: #FFFFFF; text-shadow: 0 4px 24px rgba(0,0,0,0.45); }
    .line { font-size: ${portrait ? 28 : 24}px; line-height: 1.55; color: rgba(229,231,235,0.74); border-left: 4px solid rgba(96,165,250,0.72); padding-left: 20px; }
    .bottom { display: flex; justify-content: space-between; font-size: 22px; opacity: .62; }
  </style></head><body>
    <div class="frame-guide"></div>
    <div class="top">
      <span class="badge">${escapeHtml(shot?.shotType || '电影镜头')} · ${escapeHtml(shot?.camera || '自然推拉')}</span>
      <span>${escapeHtml(projectTitle || '造物 ZaoWu')}</span>
    </div>
    <div class="center">
      <div class="shot-num">SHOT ${no} / ${String(total).padStart(2, '0')} · ${shot?.durationSec || 5}s</div>
      <div class="prompt">${escapeHtml(shot?.visualPrompt || shot?.action || '待配实拍或 AI 画面')}</div>
      ${line ? `<div class="line">“${escapeHtml(line)}”</div>` : ''}
    </div>
    <div class="bottom">
      <span>造物 ZaoWu · 分镜动态预演帧</span>
      <span>${shot?.sfx ? `声效：${escapeHtml(shot.sfx)}` : ''}</span>
    </div>
  </body></html>`;
}

async function resolveShotVisuals({
  shots,
  assetFolder = '',
  projectTitle = '',
  isVertical = false,
  aspectRatio = '',
  refImagePaths = [],
  outDir,
  providerConfig = {},
  existingFrames = [],
  renderHtmlToPng,
  sessionObj = null,
  BrowserWindow = null,
  abortSignal = null,
  signal = null,
  fetchImpl = globalThis.fetch,
}) {
  const effSignal = abortSignal || signal || null;
  if (effSignal?.aborted) throw createAbortError();

  fs.mkdirSync(outDir, { recursive: true });
  const localAssets = scanAssetFolder(assetFolder);
  const useRemoteImg = Boolean(providerConfig.baseUrl && providerConfig.imageModel);
  const existingList = Array.isArray(existingFrames) ? existingFrames : [];
  const validRefs = normalizeRefImagePaths(refImagePaths);
  const { width: sbW, height: sbH } = resolveStoryboardDimensions(aspectRatio, isVertical);
  const results = [];

  for (let i = 0; i < shots.length; i++) {
    if (effSignal?.aborted) throw createAbortError();
    const shot = normalizeShot(shots[i], i, shots.length);
    const no = String(shot.shotNo || i + 1).padStart(2, '0');

    // 0. 保留上游已有的合法画面（如实拍帧或已付费生成的分镜图），绝不整组丢弃
    const prev = existingList[i];
    if (prev && prev.path && fs.existsSync(prev.path)) {
      results.push({
        ...prev,
        shotNo: shot?.shotNo || prev.shotNo || i + 1,
      });
      continue;
    }

    // 1. 优先复用已有本地素材文件夹
    if (localAssets[i]) {
      results.push({
        shotNo: shot?.shotNo || i + 1,
        path: localAssets[i].fullPath,
        mediaKind: localAssets[i].kind,
        source: 'local_asset',
        note: `本地素材：${localAssets[i].fileName}`,
      });
      continue;
    }

    let placeholderReason = '未配置生图模型，已生成分镜动态预演占位帧';

    // 2. 尝试调用中转站或网页会员直连生图模型
    if (useRemoteImg) {
      const aiPng = path.join(outDir, `shot-${no}.png`);
      const shotRefs = normalizeRefImagePaths([...(shot?.refImagePaths || []), ...validRefs]);
      try {
        const genMeta = await callImageGeneration({
          baseUrl: providerConfig.baseUrl,
          apiKey: providerConfig.apiKey || '',
          customHeaders: providerConfig.customHeaders || '',
          model: providerConfig.imageModel,
          prompt: shot?.visualPrompt || shot?.narration || 'Cinematic daily life still',
          outPngPath: aiPng,
          isVertical,
          aspectRatio,
          refImagePaths: shotRefs,
          userDataDir: providerConfig.userDataDir || '',
          sessionObj,
          BrowserWindow,
          renderHtmlToPng,
          abortSignal: effSignal,
          returnMeta: true,
          fetchImpl,
        });
        results.push({
          shotNo: shot?.shotNo || i + 1,
          path: genMeta.filePath || aiPng,
          mediaKind: 'image',
          source: 'ai_image',
          note: `AI 生图：${providerConfig.imageModel}`,
          ...(genMeta.refImageUsed ? { refImageUsed: true } : {}),
          ...(genMeta.refImageUnsupported ? {
            refImageUnsupported: true,
            refImageMessage: genMeta.refImageMessage || '当前生图通道不支持参考图，已降级为纯文本生图',
          } : {}),
        });
        continue;
      } catch (err) {
        if (isAbortError(err, effSignal)) throw createAbortError();
        placeholderReason = `AI 生图回退占位帧：${err?.message || '请求失败'}`;
      }
    }

    // 3. U306：本地高分辨率中文分镜帧兜底，显式标注 _placeholder: true 与 placeholderReason
    if (effSignal?.aborted) throw createAbortError();
    const framePath = path.join(outDir, `frame-${no}.png`);
    if (typeof renderHtmlToPng === 'function') {
      const html = buildStoryboardHtml({ shot, index: i, total: shots.length, projectTitle, isVertical, aspectRatio });
      await renderHtmlToPng(html, framePath, sbW, sbH);
    } else {
      await fsp.writeFile(framePath, '');
    }
    results.push({
      shotNo: shot?.shotNo || i + 1,
      path: framePath,
      mediaKind: 'image',
      source: 'storyboard_frame',
      note: '分镜动态预演帧（占位图）',
      _placeholder: true,
      placeholderReason,
    });
  }

  return results;
}

function resolveRelativeOrAbsolutePollUrl(rawUrl = '', originBaseUrl = '') {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  if (/^https?:\/\//i.test(clean)) return clean;
  const originClean = String(originBaseUrl || '').trim().replace(/\/+$/, '');
  if (!originClean) return clean;
  if (clean.startsWith('/')) {
    return `${originClean}${clean}`;
  }
  return `${originClean}/${clean}`;
}

function buildVideoPollUrls(usedEndpoint, taskId, submitJson = null, apiPrefix = '', originBaseUrl = '') {
  const cleanEp = String(usedEndpoint || '').replace(/\/+$/, '');
  const cleanPrefix = String(apiPrefix || '').replace(/\/+$/, '');
  const enc = encodeURIComponent(taskId);
  const list = [];

  const directPoll = submitJson?.poll_url
    || submitJson?.status_url
    || submitJson?.data?.poll_url
    || submitJson?.data?.status_url
    || '';
  if (directPoll) {
    const resolved = resolveRelativeOrAbsolutePollUrl(directPoll, originBaseUrl);
    if (resolved) list.push(resolved);
  }

  if (/\/services\/aigc\/video-generation\/video-synthesis$/i.test(cleanEp)) {
    const rootOrigin = originBaseUrl || cleanEp.replace(/\/api\/v1\/services\/.*$/i, '');
    list.push(`${rootOrigin}/api/v1/tasks/${enc}`);
  } else if (/\/generate$/i.test(cleanEp)) {
    list.push(`${cleanEp.replace(/\/generate$/i, '/tasks')}/${enc}`);
    list.push(`${cleanEp}/${enc}`);
  } else {
    list.push(`${cleanEp}/${enc}`);
    if (/\/videos$/i.test(cleanEp)) {
      list.push(`${cleanEp}/tasks/${enc}`);
    }
  }

  if (cleanPrefix) {
    list.push(`${cleanPrefix}/videos/tasks/${enc}`);
    list.push(`${cleanPrefix}/tasks/${enc}`);
  }
  return [...new Set(list.filter(Boolean))];
}

function extractVideoUrlFromJson(obj) {
  if (!obj || typeof obj !== 'object') return '';
  const contentArr = Array.isArray(obj?.content)
    ? obj.content
    : (Array.isArray(obj?.data?.content) ? obj.data.content : null);
  if (contentArr) {
    for (const c of contentArr) {
      if (c?.video_url) return typeof c.video_url === 'string' ? c.video_url : (c.video_url?.url || '');
      if (c?.type === 'video_url' && c?.url) return c.url;
    }
  }
  return obj?.video_url
    || obj?.url
    || obj?.data?.video_url
    || obj?.data?.url
    || obj?.data?.output?.video_url
    || obj?.data?.result?.video_url
    || obj?.data?.[0]?.url
    || obj?.data?.[0]?.video_url
    || obj?.output?.video_url
    || obj?.content?.video_url
    || obj?.result?.video_url
    || '';
}

function normalizeVideoDurationField(durationSec) {
  if (durationSec === 'auto' || Number(durationSec) === -1) return -1;
  const num = Number(durationSec);
  return Number.isFinite(num) && num > 0 ? num : 4;
}

async function generateSingleVideoSegment({
  baseUrl,
  apiKey,
  customHeaders = '',
  model,
  prompt,
  imagePath = '',
  firstFramePath = '',
  lastFramePath = '',
  refImagePaths = [],
  videoMode = '',
  durationSec = 4,
  aspectRatio = '16:9',
  resolution = '',
  generateAudio = undefined,
  fps = undefined,
  seed = undefined,
  negativePrompt = '',
  cameraMove = '',
  customParams = null,
  outMp4Path,
  pollIntervalMs = 0,
  maxPollAttempts = 0,
  submitTimeoutMs = MEDIA_RESILIENCE_DEFAULTS.videoSubmitTimeoutMs,
  maxTransientRetries = MEDIA_RESILIENCE_DEFAULTS.maxTransientRetries,
  retryDelaysMs = MEDIA_RESILIENCE_DEFAULTS.retryDelaysMs,
  maxAsyncBudgetMs = MEDIA_RESILIENCE_DEFAULTS.videoMaxAsyncBudgetMs,
  pollHeaderTimeoutMs = MEDIA_RESILIENCE_DEFAULTS.pollHeaderTimeoutMs,
  downloadHeaderTimeoutMs = MEDIA_RESILIENCE_DEFAULTS.downloadHeaderTimeoutMs,
  streamStallTimeoutMs = MEDIA_RESILIENCE_DEFAULTS.streamStallTimeoutMs,
  onProgress = null,
  onTaskSubmitted = null,
  providerId = '',
  ffprobePath = '',
  effSignal = null,
  fetchImpl = globalThis.fetch,
}) {
  const startedAtMs = Date.now();
  const safeSubmitTimeoutMs = Math.max(1000, Number(submitTimeoutMs) || MEDIA_RESILIENCE_DEFAULTS.videoSubmitTimeoutMs);
  const safeMaxRetries = Math.max(0, Number(maxTransientRetries ?? MEDIA_RESILIENCE_DEFAULTS.maxTransientRetries));
  const safeDelays = Array.isArray(retryDelaysMs) && retryDelaysMs.length > 0
    ? retryDelaysMs
    : MEDIA_RESILIENCE_DEFAULTS.retryDelaysMs;
  const safeMaxAsyncBudgetMs = Math.max(1000, Number(maxAsyncBudgetMs) || MEDIA_RESILIENCE_DEFAULTS.videoMaxAsyncBudgetMs);
  const emitProgress = (prog) => {
    if (typeof onProgress !== 'function') return;
    try { onProgress(prog); } catch {}
  };

  const rawClean = stripKnownEndpointSuffix(baseUrl);
  const originClean = resolveOriginBaseUrl(rawClean);
  const apiPrefix = /\/v\d+(alpha\d*|beta\d*)?$/i.test(rawClean) ? rawClean : `${rawClean}/v1`;
  const vidCaps = mediaCapabilities.resolveVideoModelCapabilities(model, { baseUrl });
  const explicitMode = String(videoMode || '').trim();

  const validRefs = normalizeRefImagePaths([
    ...(firstFramePath ? [firstFramePath] : []),
    ...(lastFramePath ? [lastFramePath] : []),
    ...(Array.isArray(refImagePaths) ? refImagePaths : []),
    ...(imagePath ? [imagePath] : []),
  ], 6);

  const effFirstPath = explicitMode === 't2v'
    ? ''
    : (firstFramePath && fs.existsSync(firstFramePath) ? firstFramePath : (imagePath && fs.existsSync(imagePath) ? imagePath : (validRefs[0] || '')));
  const effLastPath = explicitMode === 'i2v_first_last'
    ? (lastFramePath && fs.existsSync(lastFramePath) ? lastFramePath : (validRefs[1] && validRefs[1] !== effFirstPath ? validRefs[1] : ''))
    : '';
  const effRefPaths = explicitMode === 'ref2v' ? validRefs : [];
  const resolvedMode = explicitMode || (effLastPath ? 'i2v_first_last' : (effFirstPath ? 'i2v_first' : 't2v'));

  const idempotencyKey = crypto.randomUUID();
  const baseReqHeaders = {
    'Content-Type': 'application/json',
    'User-Agent': 'ZaoWu-Studio/1.0 (Desktop; OpenAI-Compatible)',
    Prefer: 'respond-async',
    'Idempotency-Key': idempotencyKey,
  };
  if (apiKey) baseReqHeaders.Authorization = `Bearer ${apiKey}`;
  const headers = applyGatewayHeaders(baseReqHeaders, { baseUrl, customHeaders });

  let firstDataUrl = effFirstPath ? fileToImageDataUrl(effFirstPath) : '';
  let lastDataUrl = effLastPath ? fileToImageDataUrl(effLastPath) : '';
  const refDataUrls = effRefPaths.map(fileToImageDataUrl);
  const initialResolution = String(resolution || '').trim();
  const normalizedDur = normalizeVideoDurationField(durationSec);

  let submitRes = null;
  let submitJson = null;
  let usedEndpoint = '';
  let lastStatus = 0;
  const attemptErrors = [];

  emitProgress({
    stage: 'submitting',
    elapsedSec: 0,
    message: '正在向视频模型提交任务…',
  });

  // 分支 1：火山方舟 Ark（volces.com/api/v3 或 seedance* 模型）
  const isArkHost = /volces\.com/i.test(String(baseUrl || ''));
  const shouldTryArk = isArkHost || vidCaps.protocolFamily === 'volc_ark_tasks';
  if (shouldTryArk) {
    const arkPrefix = /\/(?:api\/)?v\d+(?:alpha\d*|beta\d*)?$/i.test(rawClean)
      ? rawClean
      : `${rawClean}/api/v3`;
    const arkEndpoint = `${arkPrefix}/contents/generations/tasks`;
    const arkContent = [{ type: 'text', text: String(prompt || 'Natural cinematic video shot') }];
    if (resolvedMode === 'i2v_first_last') {
      if (firstDataUrl) arkContent.push({ type: 'image_url', image_url: { url: firstDataUrl }, role: 'first_frame' });
      if (lastDataUrl) arkContent.push({ type: 'image_url', image_url: { url: lastDataUrl }, role: 'last_frame' });
    } else if (resolvedMode === 'ref2v') {
      for (const rUrl of refDataUrls) {
        arkContent.push({ type: 'image_url', image_url: { url: rUrl }, role: 'reference_image' });
      }
    } else if (resolvedMode !== 't2v' && firstDataUrl) {
      arkContent.push({ type: 'image_url', image_url: { url: firstDataUrl }, role: 'first_frame' });
    }

    const arkPayload = {
      model: String(model),
      content: arkContent,
      duration: normalizedDur,
      ...(initialResolution ? { resolution: initialResolution } : {}),
      ...(aspectRatio ? { ratio: aspectRatio } : {}),
      ...(typeof generateAudio === 'boolean' ? { generate_audio: generateAudio } : {}),
    };

    let arkRetryCount = 0;
    for (;;) {
      if (effSignal?.aborted) throw createAbortError();
      try {
        const res = await fetchImpl(arkEndpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(arkPayload),
          signal: combineAbortSignal(safeSubmitTimeoutMs, effSignal),
        });
        lastStatus = res.status;
        if (res.ok || res.status === 202) {
          submitRes = res;
          submitJson = await res.json();
          usedEndpoint = arkEndpoint;
          break;
        }
        const errTxt = await readErrorBodyText(res, { apiKey, requestUrl: arkEndpoint });
        const canFallbackGeneric = !isArkHost && [404, 405, 501].includes(res.status);
        if (canFallbackGeneric) {
          attemptErrors.push({ endpoint: arkEndpoint, status: res.status, message: errTxt || `HTTP ${res.status}`, notFound: true });
          break;
        }
        const cls = classifyMediaFailure(res.status, errTxt);
        if (cls.kind === 'retryable' && arkRetryCount < safeMaxRetries) {
          const baseDelay = safeDelays[Math.min(arkRetryCount, safeDelays.length - 1)] || 4000;
          const delayMs = parseRetryAfterMs(res.headers, baseDelay);
          arkRetryCount += 1;
          emitProgress({
            stage: 'retrying',
            attempt: arkRetryCount,
            maxRetries: safeMaxRetries,
            elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
            message: `上游较忙（HTTP ${res.status}），第 ${arkRetryCount}/${safeMaxRetries} 次重试中…`,
          });
          await abortableSleep(delayMs, effSignal);
          continue;
        }
        throw attachHttpErrorMeta(
          new Error(`方舟视频模型接口报错（HTTP ${res.status}）${errTxt ? `：${errTxt}` : ''}`),
          res.status,
        );
      } catch (err) {
        if (isAbortError(err, effSignal)) throw createAbortError();
        if (isTruncatedJsonError(err) || isPossibleBilledTimeout(err, effSignal)) throw billedTimeoutError();
        if (err?.httpStatus || err?.isBilledTimeout || /方舟视频模型接口报错/.test(String(err?.message || ''))) throw err;
        const cls = classifyMediaFailure(0, err?.message || '', err);
        if (cls.kind === 'retryable' && arkRetryCount < safeMaxRetries) {
          const delayMs = safeDelays[Math.min(arkRetryCount, safeDelays.length - 1)] || 4000;
          arkRetryCount += 1;
          emitProgress({
            stage: 'retrying',
            attempt: arkRetryCount,
            maxRetries: safeMaxRetries,
            elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
            message: `网络连接波动，第 ${arkRetryCount}/${safeMaxRetries} 次重试中…`,
          });
          await abortableSleep(delayMs, effSignal);
          continue;
        }
        if (isArkHost) throw err;
        attemptErrors.push({ endpoint: arkEndpoint, status: 0, message: redactSecretText(err?.message || '网络异常', apiKey), notFound: false });
        break;
      }
    }
  }

  // 分支 1.5：阿里云百炼 DashScope 原生视频生成协议（wan* / dashscope.aliyuncs.com）
  const isDashscopeVideoHost = /dashscope\.aliyuncs\.com/i.test(String(baseUrl || ''));
  const isDashscopeVideoProvider = String(providerId || '').trim().toLowerCase() === 'dashscope';
  const isWanModel = /^wan[\d.-]/i.test(String(model || '').trim()) || /wanx.*video/i.test(String(model || '').trim());
  if ((!submitRes || !submitJson) && (isDashscopeVideoHost || isDashscopeVideoProvider || isWanModel)) {
    const dsRoot = deriveDashscopeRoot(rawClean);
    const dsVidEndpoint = `${dsRoot}/api/v1/services/aigc/video-generation/video-synthesis`;
    const dsInput = { prompt: String(prompt || 'Natural cinematic video shot') };
    if (resolvedMode === 'i2v_first_last') {
      if (firstDataUrl) dsInput.img_url = firstDataUrl;
      if (lastDataUrl) dsInput.last_frame_url = lastDataUrl;
    } else if (resolvedMode === 'ref2v') {
      if (refDataUrls.length > 0) dsInput.ref_img_url = refDataUrls.length === 1 ? refDataUrls[0] : refDataUrls;
    } else if (resolvedMode !== 't2v' && firstDataUrl) {
      dsInput.img_url = firstDataUrl;
    }
    const dsParams = {
      duration: normalizedDur > 0 ? normalizedDur : 5,
      ...(initialResolution ? { resolution: initialResolution } : {}),
      ...(aspectRatio ? { size: resolveImageSize(aspectRatio, aspectRatio === '9:16', initialResolution || '720p', '', '*') } : {}),
      ...(typeof generateAudio === 'boolean' ? { audio: generateAudio } : {}),
    };
    const dsHeaders = applyGatewayHeaders(
      { ...baseReqHeaders, 'X-DashScope-Async': 'enable' },
      { baseUrl, customHeaders },
    );
    try {
      const dsRes = await fetchImpl(dsVidEndpoint, {
        method: 'POST',
        headers: dsHeaders,
        body: JSON.stringify({ model: String(model), input: dsInput, parameters: dsParams }),
        signal: combineAbortSignal(safeSubmitTimeoutMs, effSignal),
      });
      lastStatus = dsRes.status;
      if (dsRes.ok || dsRes.status === 202) {
        submitRes = dsRes;
        submitJson = await dsRes.json();
        usedEndpoint = dsVidEndpoint;
      } else {
        const errTxt = await readErrorBodyText(dsRes, { apiKey, requestUrl: dsVidEndpoint });
        const canFallback = !isDashscopeVideoHost && !isDashscopeVideoProvider && [404, 405, 501].includes(dsRes.status);
        if (canFallback) {
          attemptErrors.push({ endpoint: dsVidEndpoint, status: dsRes.status, message: errTxt || `HTTP ${dsRes.status}`, notFound: true });
        } else {
          throw attachHttpErrorMeta(
            new Error(`百炼视频生成接口报错（HTTP ${dsRes.status}）${errTxt ? `：${errTxt}` : ''}`),
            dsRes.status,
          );
        }
      }
    } catch (err) {
      if (isAbortError(err, effSignal)) throw createAbortError();
      if (isTruncatedJsonError(err) || isPossibleBilledTimeout(err, effSignal)) throw billedTimeoutError();
      if (err?.httpStatus || err?.isBilledTimeout || /百炼视频生成接口报错/.test(String(err?.message || ''))) throw err;
      if (isDashscopeVideoHost || isDashscopeVideoProvider) throw err;
      attemptErrors.push({ endpoint: dsVidEndpoint, status: 0, message: redactSecretText(err?.message || '网络异常', apiKey), notFound: false });
    }
  }

  // 分支 2：通用异步视频接口（/v1/videos/generations 等）
  if (!submitRes || !submitJson) {
    const candidates = [...new Set([
      `${apiPrefix}/videos/generations`,
      `${apiPrefix}/videos`,
      `${apiPrefix}/video/generations`,
      ...(originClean ? [`${originClean}/api/v1/videos/generate`] : []),
    ])];
    usedEndpoint = candidates[0];

    const safeCustom = {};
    if (customParams && typeof customParams === 'object' && !Array.isArray(customParams)) {
      for (const [ck, cv] of Object.entries(customParams)) {
        if (!ck || ck === '__proto__' || ck === 'constructor' || ck === 'prototype' || ck === 'model' || ck === 'apiKey') continue;
        if (cv !== undefined && cv !== '') safeCustom[ck] = cv;
      }
    }
    const basePayload = {
      ...safeCustom,
      model,
      prompt: String(prompt || 'Natural cinematic video shot'),
      duration: normalizedDur,
      aspect_ratio: aspectRatio || '16:9',
      canvas: aspectRatio || '16:9',
      ...(initialResolution ? { resolution: initialResolution } : {}),
      ...(typeof generateAudio === 'boolean' ? { generate_audio: generateAudio } : {}),
      ...(Number.isFinite(Number(fps)) && Number(fps) > 0 ? { fps: Math.round(Number(fps)) } : {}),
      ...(Number.isFinite(Number(seed)) ? { seed: Math.round(Number(seed)) } : {}),
      ...(negativePrompt && String(negativePrompt).trim() ? { negative_prompt: String(negativePrompt).trim() } : {}),
      ...(cameraMove && String(cameraMove).trim() && String(cameraMove).trim() !== 'auto' ? { camera_control: String(cameraMove).trim() } : {}),
    };

    for (const endpoint of candidates) {
      if (effSignal?.aborted) throw createAbortError();
      usedEndpoint = endpoint;
      let payloadToSend = { ...basePayload };
      if (resolvedMode === 'i2v_first_last') {
        if (firstDataUrl) {
          payloadToSend.image_url = firstDataUrl;
        }
        if (lastDataUrl) {
          payloadToSend.last_frame_url = lastDataUrl;
          payloadToSend.end_image_url = lastDataUrl;
          payloadToSend.tail_image = lastDataUrl;
        }
      } else if (resolvedMode === 'ref2v') {
        if (refDataUrls.length > 0) {
          payloadToSend.reference_images = refDataUrls;
          payloadToSend.image_url = refDataUrls[0];
        }
      } else if (resolvedMode !== 't2v' && firstDataUrl) {
        payloadToSend.image_url = firstDataUrl;
      }

      let retriedWithLegacyImage = false;
      let retriedWithoutImage = false;
      const resolutionQueue = ['720p', '480p'].filter((r) => r.toLowerCase() !== initialResolution.toLowerCase());
      let resolutionRetryCount = 0;
      let transientRetryCount = 0;

      for (;;) {
        if (effSignal?.aborted) throw createAbortError();
        try {
          const res = await fetchImpl(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify(payloadToSend),
            signal: combineAbortSignal(safeSubmitTimeoutMs, effSignal),
          });
          lastStatus = res.status;
          if ([404, 405, 501].includes(res.status)) {
            const notFoundTxt = await readErrorBodyText(res, { apiKey, requestUrl: endpoint });
            attemptErrors.push({
              endpoint,
              status: res.status,
              message: notFoundTxt || `HTTP ${res.status}`,
              notFound: true,
            });
            break;
          }
          if (!res.ok && res.status !== 202) {
            const errTxt = await readErrorBodyText(res, { apiKey, requestUrl: endpoint });
            const cls = classifyMediaFailure(res.status, errTxt);
            const isResolutionError = [400, 422].includes(res.status) && /resolution|分辨率/i.test(errTxt);
            if (isResolutionError && resolutionRetryCount < 2 && resolutionQueue.length > 0) {
              const nextRes = resolutionQueue.shift();
              resolutionRetryCount += 1;
              payloadToSend = { ...payloadToSend, resolution: nextRes };
              continue;
            }
            const needsLegacyImageField = !retriedWithLegacyImage
              && Boolean(firstDataUrl)
              && !payloadToSend.image
              && [400, 422].includes(res.status)
              && /missing.*\bimage\b|\bimage\b.*required|field.*\bimage\b/i.test(errTxt);
            if (needsLegacyImageField) {
              retriedWithLegacyImage = true;
              payloadToSend = { ...payloadToSend, image: firstDataUrl };
              continue;
            }
            const canRetryTextOnly = !explicitMode
              && Boolean(firstDataUrl)
              && !retriedWithoutImage
              && [400, 413, 422].includes(res.status)
              && cls.code !== 'CONTENT_POLICY'
              && !isResolutionError
              && !/model|unauthorized|forbidden|quota|allowance|套餐/i.test(errTxt);
            if (canRetryTextOnly) {
              retriedWithoutImage = true;
              const {
                image_url: _u,
                image: _im,
                last_frame_url: _lfu,
                end_image_url: _eiu,
                tail_image: _ti,
                reference_images: _ris,
                ...withoutImage
              } = payloadToSend;
              payloadToSend = withoutImage;
              continue;
            }
            if (cls.kind === 'retryable' && transientRetryCount < safeMaxRetries) {
              const baseDelay = safeDelays[Math.min(transientRetryCount, safeDelays.length - 1)] || 4000;
              const delayMs = parseRetryAfterMs(res.headers, baseDelay);
              transientRetryCount += 1;
              emitProgress({
                stage: 'retrying',
                attempt: transientRetryCount,
                maxRetries: safeMaxRetries,
                elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
                message: `上游较忙（HTTP ${res.status}），第 ${transientRetryCount}/${safeMaxRetries} 次重试中…`,
              });
              await abortableSleep(delayMs, effSignal);
              continue;
            }
            const fatalErr = attachHttpErrorMeta(
              new Error(`视频模型接口报错（HTTP ${res.status}）${errTxt ? `：${errTxt}` : ''}`),
              res.status,
            );
            attemptErrors.push({
              endpoint,
              status: res.status,
              message: fatalErr.message,
              notFound: false,
            });
            throw fatalErr;
          }
          submitRes = res;
          submitJson = await res.json();
          break;
        } catch (err) {
          if (isAbortError(err, effSignal)) throw createAbortError();
          if (isTruncatedJsonError(err) || isPossibleBilledTimeout(err, effSignal)) throw billedTimeoutError();
          if (err?.httpStatus || err?.isBilledTimeout || /视频模型接口报错/.test(String(err?.message || ''))) throw err;
          const cls = classifyMediaFailure(0, err?.message || '', err);
          if (cls.kind === 'retryable' && transientRetryCount < safeMaxRetries) {
            const delayMs = safeDelays[Math.min(transientRetryCount, safeDelays.length - 1)] || 4000;
            transientRetryCount += 1;
            emitProgress({
              stage: 'retrying',
              attempt: transientRetryCount,
              maxRetries: safeMaxRetries,
              elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
              message: `网络连接波动，第 ${transientRetryCount}/${safeMaxRetries} 次重试中…`,
            });
            await abortableSleep(delayMs, effSignal);
            continue;
          }
          const netErr = attachHttpErrorMeta(
            new Error(`视频模型接口请求失败（${sanitizeRequestUrl(endpoint, apiKey)}）：${redactSecretText(err?.message || '网络异常', apiKey)}`),
            0,
          );
          attemptErrors.push({
            endpoint,
            status: 0,
            message: netErr.message,
            notFound: false,
          });
          throw netErr;
        }
      }
      if (submitRes && submitJson) break;
    }
  }

  if (!submitRes || !submitJson) {
    const substantialErr = attemptErrors.find((ae) => ae && !ae.notFound);
    if (substantialErr) {
      throw attachHttpErrorMeta(new Error(substantialErr.message), substantialErr.status);
    }
    const triedPaths = attemptErrors.map((ae) => `${sanitizeRequestUrl(ae.endpoint, apiKey)}(${ae.status || 0})`).join('、');
    throw attachHttpErrorMeta(
      new Error(`视频直出端点不支持（HTTP ${lastStatus || 404}；已尝试：${triedPaths || sanitizeRequestUrl(usedEndpoint, apiKey)}）`),
      lastStatus || 404,
    );
  }

  let finalVideoUrl = extractVideoUrlFromJson(submitJson);
  const taskId = submitJson?.task_id
    || submitJson?.id
    || submitJson?.output?.task_id
    || submitJson?.data?.task_id
    || submitJson?.data?.id
    || '';

  if (!finalVideoUrl && taskId) {
    const pollUrls = buildVideoPollUrls(usedEndpoint, taskId, submitJson, apiPrefix, originClean);
    const explicitCancelUrl = resolveMaybeRelativeUrl(
      submitJson?.cancel_url || submitJson?.data?.cancel_url || '',
      originClean,
    );
    const remoteTask = normalizeRemoteTask({
      kind: 'video',
      taskId,
      pollUrl: pollUrls[0] || '',
      pollUrls,
      cancelUrl: explicitCancelUrl || `${originClean}/v1/tasks/${encodeURIComponent(taskId)}`,
      model,
      providerId: providerId || '',
      baseUrl,
      outPath: outMp4Path,
      submittedAt: startedAtMs,
      status: String(submitJson?.status || 'queued').toLowerCase(),
      queuePosition: submitJson?.queue_position ?? submitJson?.queuePosition ?? null,
      progress: normalizeUpstreamProgress(submitJson),
    });
    if (typeof onTaskSubmitted === 'function') {
      try { onTaskSubmitted(remoteTask); } catch {}
    }
    let lastHeartbeat = {
      status: remoteTask.status || 'queued',
      queuePosition: remoteTask.queuePosition,
      progress: remoteTask.progress,
      elapsedSec: 0,
    };
    let pollIdx = 0;
    let consecutiveNetErrors = 0;
    let completedEmptyWaitCount = 0;
    const maxPollErrs = MEDIA_RESILIENCE_DEFAULTS.maxPollTransientErrors;
    const asyncDeadline = startedAtMs + safeMaxAsyncBudgetMs;
    const capAttempts = Number(maxPollAttempts) > 0 ? Number(maxPollAttempts) : 999999;

    const initPos = submitJson?.queue_position ?? submitJson?.queuePosition ?? submitJson?.data?.queue_position ?? null;
    const initPct = normalizeUpstreamProgress(submitJson);
    const initPctTxt = initPct !== null ? ` (${initPct}%)` : '';
    emitProgress({
      stage: 'queued',
      queuePosition: initPos,
      progress: initPct,
      elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
      message: initPos !== null && initPos !== undefined
        ? `视频任务上游排队中（第 ${initPos} 位）${initPctTxt}…`
        : `视频任务已提交，等待上游渲染${initPctTxt}…`,
    });

    for (let attempt = 0; attempt < capAttempts && Date.now() < asyncDeadline; attempt++) {
      const waitMs = resolveDynamicPollIntervalMs(Date.now() - startedAtMs, pollIntervalMs);
      await abortableSleep(Math.min(waitMs, Math.max(10, asyncDeadline - Date.now())), effSignal);
      let pRes;
      let pJson;
      let cleanup = null;
      try {
        const fetched = await fetchWithHeaderTimeout(
          fetchImpl,
          pollUrls[pollIdx],
          { headers },
          pollHeaderTimeoutMs,
          effSignal,
        );
        pRes = fetched.res;
        cleanup = fetched.cleanup;

        if (!pRes.ok) {
          cleanup();
          cleanup = null;
          if ([404, 405, 501].includes(pRes.status) && attempt === 0) {
            if (pollIdx + 1 < pollUrls.length) {
              pollIdx += 1;
              attempt -= 1;
              continue;
            }
            throw attachHttpErrorMeta(new Error('视频任务轮询端点不存在（HTTP 404）'), 404);
          }
          const pollErrTxt = await readErrorBodyText(pRes, { apiKey, requestUrl: pollUrls[pollIdx] });
          const cls = classifyMediaFailure(pRes.status, pollErrTxt);
          if (cls.kind === 'retryable' && consecutiveNetErrors < maxPollErrs) {
            consecutiveNetErrors += 1;
            continue;
          }
          if (cls.kind === 'fatal') {
            throw attachHttpErrorMeta(
              new Error(`视频任务查询失败（HTTP ${pRes.status}）${pollErrTxt ? `：${pollErrTxt}` : ''}`),
              pRes.status,
            );
          }
          continue;
        }

        pJson = await readResponseJsonWithStallTimeout(pRes, {
          stallTimeoutMs: streamStallTimeoutMs,
          effSignal,
          requestCtrl: fetched.ctrl,
          cleanup,
        });
        cleanup = null;
        consecutiveNetErrors = 0;
      } catch (err) {
        if (typeof cleanup === 'function') {
          try { cleanup(); } catch {}
        }
        if (isAbortError(err, effSignal)) throw createAbortError();
        if (isReadOnlyTransientNetworkError(err) && consecutiveNetErrors < maxPollErrs) {
          consecutiveNetErrors += 1;
          emitProgress({
            stage: 'retrying',
            attempt: consecutiveNetErrors,
            maxRetries: maxPollErrs,
            elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
            message: `查询视频状态波动，正在重试（第 ${consecutiveNetErrors}/${maxPollErrs} 次）…`,
          });
          continue;
        }
        throw err;
      }

      const st = String(
        pJson?.data?.status
        || pJson?.data?.task_status
        || pJson?.data?.state
        || pJson?.status
        || pJson?.task_status
        || pJson?.state
        || '',
      ).toLowerCase();
      finalVideoUrl = extractVideoUrlFromJson(pJson);
      if (finalVideoUrl) break;
      if (['failed', 'error', 'cancelled', 'canceled'].includes(st)) {
        const failMsg = pJson?.data?.error?.message || pJson?.data?.error || pJson?.error?.message || pJson?.detail || pJson?.message || st;
        throw new Error(`视频生成任务失败：${failMsg}`);
      }
      if (['completed', 'succeeded', 'done'].includes(st)) {
        completedEmptyWaitCount += 1;
        if (completedEmptyWaitCount > 6) break;
      }
      const elapsedSec = Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000));
      const qPos = pJson?.queue_position ?? pJson?.queuePosition ?? pJson?.data?.queue_position ?? null;
      const normPct = normalizeUpstreamProgress(pJson);
      if (!st || isRemotePendingStatus(st)) {
        lastHeartbeat = {
          status: st || 'queued',
          queuePosition: qPos,
          progress: normPct,
          elapsedSec,
        };
      }
      const stage = ['queued', 'pending', 'submitted'].includes(st) ? 'queued' : 'processing';
      const posTxt = qPos !== null && qPos !== undefined ? `（第 ${qPos} 位）` : '';
      const pctTxt = normPct !== null ? ` (${normPct}%)` : '';
      emitProgress({
        stage,
        queuePosition: qPos,
        progress: normPct,
        elapsedSec,
        message: `${stage === 'queued' ? `上游排队中${posTxt}${pctTxt}` : `视频生成渲染中${pctTxt}`} · 已等 ${formatElapsedCompact(elapsedSec)}`,
      });
    }

    if (!finalVideoUrl) {
      throw createRemotePendingError(
        normalizeRemoteTask({
          ...remoteTask,
          status: lastHeartbeat?.status || 'queued',
          queuePosition: lastHeartbeat?.queuePosition ?? null,
          progress: lastHeartbeat?.progress ?? null,
          elapsedSec: lastHeartbeat?.elapsedSec || Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
          lastCheckedAt: Date.now(),
        }),
        `上游视频任务仍在排队/渲染（已等待 ${Math.round(safeMaxAsyncBudgetMs / 1000)}s），已转入画布后台跟踪`,
      );
    }
  }

  if (!finalVideoUrl) {
    throw new Error('视频模型未返回成片下载地址或任务超时');
  }

  emitProgress({
    stage: 'downloading',
    elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
    message: '视频渲染完成，正在下载到本地…',
  });

  const resolvedVideoUrl = resolveMaybeRelativeUrl(finalVideoUrl, originClean);
  let buf = null;
  let lastDlErr = null;
  for (let dlAttempt = 0; dlAttempt < 3; dlAttempt++) {
    let cleanup = null;
    try {
      const fetched = await fetchWithHeaderTimeout(
        fetchImpl,
        resolvedVideoUrl,
        {},
        downloadHeaderTimeoutMs,
        effSignal,
      );
      const vidRes = fetched.res;
      cleanup = fetched.cleanup;
      if (!vidRes.ok) {
        cleanup();
        cleanup = null;
        if (dlAttempt < 2 && isTransientHttpStatus(vidRes.status)) {
          await abortableSleep(2000 * (dlAttempt + 1), effSignal);
          continue;
        }
        throw new Error(`下载视频成片失败（HTTP ${vidRes.status}）`);
      }
      buf = await readResponseBufferWithStallTimeout(vidRes, {
        stallTimeoutMs: streamStallTimeoutMs,
        maxTotalMs: MEDIA_RESILIENCE_DEFAULTS.maxBodyTransferMs,
        effSignal,
        requestCtrl: fetched.ctrl,
        cleanup,
        onChunkProgress: ({ receivedBytes, totalBytes }) => {
          const pct = totalBytes > 0 ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : null;
          const sizeTxt = totalBytes > 0
            ? `${formatBytesCompact(receivedBytes)} / ${formatBytesCompact(totalBytes)}${pct !== null ? ` (${pct}%)` : ''}`
            : formatBytesCompact(receivedBytes);
          emitProgress({
            stage: 'downloading',
            progress: pct,
            elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
            message: `视频渲染完成，正在下载到本地 · ${sizeTxt}`,
          });
        },
      });
      cleanup = null;
      break;
    } catch (err) {
      if (typeof cleanup === 'function') {
        try { cleanup(); } catch {}
      }
      if (isAbortError(err, effSignal)) throw createAbortError();
      lastDlErr = err;
      if (dlAttempt < 2 && isReadOnlyTransientNetworkError(err)) {
        emitProgress({
          stage: 'downloading',
          elapsedSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
          message: `视频下载连接波动，第 ${dlAttempt + 1}/2 次重试中…`,
        });
        await abortableSleep(2000 * (dlAttempt + 1), effSignal);
        continue;
      }
      throw err;
    }
  }
  if (!buf) throw lastDlErr || new Error('下载视频成片失败');
  if (buf.length < 1024) {
    throw new Error('下载的视频文件异常过小');
  }
  await fsp.mkdir(path.dirname(outMp4Path), { recursive: true });
  await fsp.writeFile(outMp4Path, buf);

  const actualDurationSec = await probeVideoDurationSec(ffprobePath, outMp4Path, effSignal);
  return { outMp4Path, taskId, actualDurationSec, videoModeUsed: resolvedMode };
}

function resolveRemoteProviderAuth(remoteTask = {}, providerConfig = {}) {
  const isVideo = String(remoteTask?.kind || '').toLowerCase() === 'video';
  const cfg = providerConfig && typeof providerConfig === 'object' ? providerConfig : {};
  const baseUrl = String(
    isVideo
      ? (cfg.videoBaseUrl || cfg.baseUrl || remoteTask?.baseUrl || '')
      : (cfg.imageBaseUrl || cfg.baseUrl || remoteTask?.baseUrl || ''),
  ).trim();
  const apiKey = isVideo
    ? (cfg.videoApiKey !== undefined ? cfg.videoApiKey : (cfg.apiKey || ''))
    : (cfg.imageApiKey !== undefined ? cfg.imageApiKey : (cfg.apiKey || ''));
  const customHeaders = isVideo
    ? (cfg.videoCustomHeaders !== undefined ? cfg.videoCustomHeaders : (cfg.customHeaders || ''))
    : (cfg.imageCustomHeaders !== undefined ? cfg.imageCustomHeaders : (cfg.customHeaders || ''));
  return { baseUrl, apiKey: apiKey || '', customHeaders: customHeaders || '' };
}

function buildRemoteReadHeaders({ baseUrl = '', apiKey = '', customHeaders = '' } = {}) {
  const headers = { 'User-Agent': 'ZaoWu-Studio/1.0 (Desktop; OpenAI-Compatible)' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  try {
    return applyGatewayHeaders(headers, { baseUrl, customHeaders });
  } catch {
    return headers;
  }
}

function sameOriginAs(targetUrl = '', baseUrl = '') {
  try {
    return new URL(String(targetUrl)).origin === new URL(String(baseUrl)).origin;
  } catch {
    return false;
  }
}

function resolveRemoteOutputPath({ task, outPngPath = '', outMp4Path = '', outDir = '', boardId = '', nodeId = '' }) {
  const isVideo = task.kind === 'video';
  const explicit = isVideo ? outMp4Path : outPngPath;
  if (explicit) return explicit;
  if (task.outPath) return task.outPath;
  const safeBoard = String(boardId || 'default-board').replace(/[^a-zA-Z0-9_-]/g, '_') || 'default-board';
  const safeNode = String(nodeId || 'node').replace(/[^a-zA-Z0-9_-]/g, '_') || 'node';
  const fileName = `${safeNode}_${String(task.taskId || Date.now()).replace(/[^a-zA-Z0-9_-]/g, '_')}${isVideo ? '.mp4' : '.png'}`;
  return path.join(outDir || process.cwd(), 'assets', safeBoard, fileName);
}

/**
 * 对已有 remoteTask 做单次只读续查（GET/下载），绝不重新 POST 提交。
 * 返回 state: done / pending / failed / expired。
 */
async function pollRemoteMediaTaskOnce({
  remoteTask = {},
  providerConfig = {},
  outDir = '',
  outPngPath = '',
  outMp4Path = '',
  boardId = '',
  nodeId = '',
  onProgress = null,
  fetchImpl = globalThis.fetch,
  abortSignal = null,
  ffprobePath = '',
} = {}) {
  const task = normalizeRemoteTask(remoteTask);
  const isVideo = task.kind === 'video';
  const urls = [...new Set([
    ...(Array.isArray(task.pollUrls) ? task.pollUrls : []),
    task.pollUrl,
  ].map((u) => String(u || '').trim()).filter(Boolean))];
  if (urls.length === 0) {
    const error = new Error('远端任务缺少轮询地址，暂时无法自动续查；可放弃任务后重新生成。');
    error.code = 'REMOTE_TASK_NO_POLL_URL';
    return { state: 'failed', error };
  }

  if (isRemoteTaskExpired(task)) {
    const error = new Error(remoteTaskExpiredMessage(task));
    error.code = 'REMOTE_TASK_EXPIRED';
    return { state: 'expired', error };
  }

  const { baseUrl, apiKey, customHeaders } = resolveRemoteProviderAuth(task, providerConfig);
  const headers = buildRemoteReadHeaders({ baseUrl, apiKey, customHeaders });
  const originBase = (() => {
    const raw = baseUrl || urls[0] || '';
    try { return new URL(raw).origin; } catch { return String(raw).replace(/\/+$/, ''); }
  })();
  const outPath = resolveRemoteOutputPath({ task, outPngPath, outMp4Path, outDir, boardId, nodeId });
  const startedElapsed = Math.max(0, Math.floor((Date.now() - (Number(task.submittedAt) || Date.now())) / 1000));
  let sawUnsupported = 0;
  let lastError = null;
  let lastErrorUrl = '';

  const emit = (prog = {}) => {
    if (typeof onProgress !== 'function') return;
    try { onProgress(prog); } catch {}
  };

  for (const url of urls) {
    if (abortSignal?.aborted) throw createAbortError();
    let res;
    try {
      res = await fetchImpl(url, { method: 'GET', headers, signal: combineAbortSignal(30000, abortSignal) });
    } catch (err) {
      if (isAbortError(err, abortSignal)) throw createAbortError();
      lastError = err;
      lastErrorUrl = url;
      continue;
    }
    if ([404, 405, 501].includes(res.status)) {
      sawUnsupported += 1;
      continue;
    }
    if (!res.ok) {
      const errTxt = await readErrorBodyText(res, { apiKey, requestUrl: url });
      if ([502, 503, 504].includes(res.status)) {
        const error = new Error(`上游网关错误（HTTP ${res.status} · ${originOfUrl(url)}）${errTxt ? `：${errTxt}` : ''}`);
        error.code = 'REMOTE_TASK_UPSTREAM_GATEWAY';
        error.httpStatus = res.status;
        return { state: 'failed', error };
      }
      if ([401, 402, 403].includes(res.status)) {
        const error = new Error(`上游拒绝访问（HTTP ${res.status} · ${originOfUrl(url)}）${errTxt ? `：${errTxt}` : ''}`);
        error.httpStatus = res.status;
        return { state: 'failed', error };
      }
      lastError = new Error(`上游状态查询失败（HTTP ${res.status} · ${originOfUrl(url)}）${errTxt ? `：${errTxt}` : ''}`);
      lastErrorUrl = url;
      continue;
    }

    let json;
    try {
      json = await res.json();
    } catch (err) {
      lastError = err;
      continue;
    }

    const st = String(
      json?.status
      || json?.task_status
      || json?.state
      || json?.output?.task_status
      || json?.data?.status
      || json?.data?.task_status
      || json?.data?.state
      || '',
    ).toLowerCase();

    if (['failed', 'error', 'cancelled', 'canceled'].includes(st)) {
      const failMsg = json?.error?.message || json?.data?.error?.message || json?.data?.error || json?.detail || json?.message || st;
      const error = new Error(`上游任务失败：${failMsg}`);
      error.code = 'REMOTE_TASK_FAILED';
      return { state: 'failed', error };
    }

    if (isVideo) {
      const videoUrl = extractVideoUrlFromJson(json);
      if (videoUrl) {
        const resolvedUrl = resolveMaybeRelativeUrl(videoUrl, originBase);
        emit({ stage: 'downloading', elapsedSec: startedElapsed, message: '上游视频已完成，正在拉取成片…' });
        const dl = await fetchImpl(resolvedUrl, {
          ...(sameOriginAs(resolvedUrl, originBase) ? { headers } : {}),
          signal: combineAbortSignal(60000, abortSignal),
        });
        if (!dl.ok) {
          lastError = new Error(`下载视频成片失败（HTTP ${dl.status}）`);
          continue;
        }
        const buf = Buffer.from(await dl.arrayBuffer());
        if (buf.length < 1024) {
          lastError = new Error('上游返回的视频文件异常过小');
          continue;
        }
        await fsp.mkdir(path.dirname(outPath), { recursive: true });
        await fsp.writeFile(outPath, buf);
        const actualDurationSec = await probeVideoDurationSec(ffprobePath, outPath, abortSignal);
        return {
          state: 'done',
          videoPath: outPath,
          durationSec: actualDurationSec,
          ...(Number(json?.width) > 0 && Number(json?.height) > 0
            ? { actualWidth: Number(json.width), actualHeight: Number(json.height) }
            : {}),
          remoteTask: { ...task, status: 'completed', lastCheckedAt: Date.now() },
        };
      }
    } else {
      const extracted = extractOpenAiImagePayload(json);
      if (extracted) {
        emit({ stage: 'downloading', elapsedSec: startedElapsed, message: '上游图片已完成，正在拉取成片…' });
        await saveOpenAiImageResponse({ data: [extracted] }, outPath, fetchImpl, abortSignal, originBase, {});
        const dims = probeLocalImageDimensions(outPath);
        const actualWidth = Number(dims?.width) || 0;
        const actualHeight = Number(dims?.height) || 0;
        return {
          state: 'done',
          imagePath: outPath,
          path: outPath,
          ...(actualWidth > 0 && actualHeight > 0
            ? {
              actualWidth,
              actualHeight,
              inferredRatio: mediaCapabilities.closestStandardRatio(actualWidth, actualHeight),
            }
            : {}),
          remoteTask: { ...task, status: 'completed', lastCheckedAt: Date.now() },
        };
      }
      const dsInfo = extractDashscopeImageInfo(json);
      if (dsInfo) {
        emit({ stage: 'downloading', elapsedSec: startedElapsed, message: '上游图片已完成，正在拉取成片…' });
        await saveDownloadedOrB64Image(dsInfo, outPath, fetchImpl, abortSignal, originBase);
        const dims = probeLocalImageDimensions(outPath);
        const actualWidth = Number(dims?.width) || 0;
        const actualHeight = Number(dims?.height) || 0;
        return {
          state: 'done',
          imagePath: outPath,
          path: outPath,
          ...(actualWidth > 0 && actualHeight > 0
            ? {
              actualWidth,
              actualHeight,
              inferredRatio: mediaCapabilities.closestStandardRatio(actualWidth, actualHeight),
            }
            : {}),
          remoteTask: { ...task, status: 'completed', lastCheckedAt: Date.now() },
        };
      }
    }

    const queuePosition = json?.queue_position ?? json?.queuePosition ?? json?.data?.queue_position ?? null;
    const progress = normalizeUpstreamProgress(json);
    const nextTask = normalizeRemoteTask({
      ...task,
      status: st || 'processing',
      queuePosition,
      progress,
      elapsedSec: Math.max(0, Math.floor((Date.now() - (Number(task.submittedAt) || Date.now())) / 1000)),
      lastCheckedAt: Date.now(),
      consecutiveErrors: 0,
    });
    return { state: 'pending', remoteTask: nextTask };
  }

  if (sawUnsupported === urls.length) {
    const error = new Error('上游任务已过期或查询地址不可用（HTTP 404）；请放弃该任务后重新生成。');
    error.code = 'REMOTE_TASK_EXPIRED';
    return { state: 'expired', error };
  }
  if (lastError) {
    const errCount = (Number(task.consecutiveErrors) || 0) + 1;
    const origin = originOfUrl(lastErrorUrl || task.pollUrl || urls[0] || '');
    const detail = String(lastError?.message || '网络错误').slice(0, 160);
    if (errCount >= MEDIA_RESILIENCE_DEFAULTS.maxPollTransientErrors) {
      const error = new Error(`查询上游状态连续失败 ${errCount} 次（${origin || '未知渠道'}）：${detail}`);
      error.code = 'REMOTE_TASK_QUERY_FAILED';
      return { state: 'failed', error };
    }
    return {
      state: 'pending',
      remoteTask: normalizeRemoteTask({
        ...task,
        elapsedSec: Math.max(0, Math.floor((Date.now() - (Number(task.submittedAt) || Date.now())) / 1000)),
        lastCheckedAt: Date.now(),
        consecutiveErrors: errCount,
        lastQueryError: `${origin ? origin + ' · ' : ''}${detail}`.slice(0, 240),
      }),
    };
  }
  return { state: 'pending', remoteTask: task };
}

/**
 * 尝试取消上游任务：DELETE cancelUrl / pollUrl / {baseUrl}/v1/tasks/{taskId}。
 * 404/405/501 或网络失败安全降级，绝不阻塞本地放弃操作。
 */
async function cancelRemoteMediaTask({
  remoteTask = {},
  providerConfig = {},
  fetchImpl = globalThis.fetch,
  abortSignal = null,
} = {}) {
  const task = normalizeRemoteTask(remoteTask);
  const { baseUrl, apiKey, customHeaders } = resolveRemoteProviderAuth(task, providerConfig);
  const headers = buildRemoteReadHeaders({ baseUrl, apiKey, customHeaders });
  const enc = encodeURIComponent(task.taskId);
  const fallbackOrigin = (() => {
    const raw = String(baseUrl || '').trim();
    if (!raw) return '';
    try {
      return new URL(raw).origin;
    } catch {
      return raw.replace(/\/+$/, '').replace(/\/v\d+(?:alpha\d*|beta\d*)?$/i, '');
    }
  })();
  const candidates = [...new Set([
    task.cancelUrl,
    ...(Array.isArray(task.pollUrls) ? task.pollUrls : []),
    task.pollUrl,
    enc && fallbackOrigin ? `${fallbackOrigin}/v1/tasks/${enc}` : '',
  ].map((u) => String(u || '').trim()).filter(Boolean))];
  if (candidates.length === 0) {
    return { supported: false, cancelled: false, note: '上游未提供取消地址，已在本地停止跟踪；上游任务可能仍会继续执行。' };
  }

  let sawUnsupported = 0;
  let lastError = '';
  for (const url of candidates) {
    if (abortSignal?.aborted) break;
    let res;
    try {
      res = await fetchImpl(url, { method: 'DELETE', headers, signal: combineAbortSignal(15000, abortSignal) });
    } catch (err) {
      lastError = String(err?.message || '网络异常');
      continue;
    }
    if (res && res.ok) {
      return { supported: true, cancelled: true, note: `已向上游发送取消请求（HTTP ${res.status}）。` };
    }
    if (res && [404, 405, 501].includes(res.status)) {
      sawUnsupported += 1;
      continue;
    }
    lastError = res ? `HTTP ${res.status}` : '空响应';
  }

  if (sawUnsupported === candidates.length) {
    return {
      supported: false,
      cancelled: false,
      note: '上游网关未开放任务取消接口（HTTP 404/405/501），已在本地放弃并停止跟踪；上游任务可能仍会继续执行。',
    };
  }
  return {
    supported: false,
    cancelled: false,
    note: `上游取消请求未成功（${lastError || '网络异常'}），已在本地放弃并停止跟踪；上游任务可能仍会继续执行。`,
  };
}

/**
 * 标准异步 Submit + Poll 视频模型直出接口（A3 / I-23 / U301 + 切片卡 4 方舟/首尾帧/伴音扩展）
 */
async function callVideoGenerationCore({
  baseUrl,
  apiKey,
  customHeaders = '',
  model,
  prompt,
  imagePath = '',
  firstFramePath = '',
  lastFramePath = '',
  refImagePaths = [],
  videoMode = '',
  durationSec = 4,
  aspectRatio = '16:9',
  resolution = '',
  generateAudio = undefined,
  fps = undefined,
  seed = undefined,
  negativePrompt = '',
  cameraMove = '',
  customParams = null,
  outMp4Path,
  pollIntervalMs = 0,
  maxPollAttempts = 0,
  submitTimeoutMs = MEDIA_RESILIENCE_DEFAULTS.videoSubmitTimeoutMs,
  maxTransientRetries = MEDIA_RESILIENCE_DEFAULTS.maxTransientRetries,
  retryDelaysMs = MEDIA_RESILIENCE_DEFAULTS.retryDelaysMs,
  maxAsyncBudgetMs = MEDIA_RESILIENCE_DEFAULTS.videoMaxAsyncBudgetMs,
  pollHeaderTimeoutMs = MEDIA_RESILIENCE_DEFAULTS.pollHeaderTimeoutMs,
  downloadHeaderTimeoutMs = MEDIA_RESILIENCE_DEFAULTS.downloadHeaderTimeoutMs,
  streamStallTimeoutMs = MEDIA_RESILIENCE_DEFAULTS.streamStallTimeoutMs,
  onProgress = null,
  onTaskSubmitted = null,
  ffmpegPath = '',
  ffprobePath = '',
  userDataDir = '',
  providerId = '',
  tier = '',
  reviewApproved = false,
  budgetCapUsd = 0,
  spentUsd = undefined,
  abortSignal = null,
  signal = null,
  fetchImpl = globalThis.fetch,
}) {
  const effSignal = abortSignal || signal || null;
  if (effSignal?.aborted) throw createAbortError();

  if (!baseUrl || !model) {
    const err = new Error('未配置视频模型');
    err.code = 'NO_VIDEO_MODEL';
    throw err;
  }

  // 成本路由与项目级预算熔断检查（可选启用）
  const effTier = costRouter ? costRouter.resolveTier({ tier, reviewApproved }) : String(tier || 'standard');
  const isAutoDur = durationSec === 'auto' || Number(durationSec) === -1;
  const requestedDurationSec = isAutoDur ? -1 : (Number(durationSec) || 4);
  const estVideoCost = costRouter ? costRouter.estimateMediaCost({
    kind: 'video',
    tier: effTier,
    model,
    count: 1,
    durationSec: requestedDurationSec > 0 ? requestedDurationSec : 5,
    resolution,
  }) : 0;
  if (costRouter && Number(budgetCapUsd) > 0) {
    const budgetCheck = costRouter.checkBudgetCircuitBreaker({
      budgetCapUsd,
      spentUsd,
      estimatedCostUsd: estVideoCost,
      userDataDir,
      providerId,
    });
    if (!budgetCheck.allowed) {
      const bErr = new Error(budgetCheck.reason);
      bErr.code = 'BUDGET_EXCEEDED';
      bErr.budget = budgetCheck;
      throw bErr;
    }
  }

  let effFfprobePath = ffprobePath;
  if (!effFfprobePath && ffmpegPath) {
    const sibling = path.join(path.dirname(ffmpegPath), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
    if (fs.existsSync(sibling)) effFfprobePath = sibling;
  }

  const single = await generateSingleVideoSegment({
    baseUrl,
    apiKey,
    customHeaders,
    model,
    prompt,
    imagePath,
    firstFramePath,
    lastFramePath,
    refImagePaths,
    videoMode,
    durationSec: isAutoDur ? 'auto' : requestedDurationSec,
    aspectRatio,
    resolution,
    generateAudio,
    fps,
    seed,
    negativePrompt,
    cameraMove,
    customParams,
    outMp4Path,
    pollIntervalMs,
    maxPollAttempts,
    submitTimeoutMs,
    maxTransientRetries,
    retryDelaysMs,
    maxAsyncBudgetMs,
    pollHeaderTimeoutMs,
    downloadHeaderTimeoutMs,
    streamStallTimeoutMs,
    onProgress,
    onTaskSubmitted,
    providerId,
    ffprobePath: effFfprobePath,
    effSignal,
    fetchImpl,
  });
  const actualDurationSec = Number(single.actualDurationSec) || 0;
  const finalDur = actualDurationSec || (requestedDurationSec > 0 ? requestedDurationSec : 5);
  const finalCostUsd = costRouter ? costRouter.estimateMediaCost({
    kind: 'video',
    tier: effTier,
    model,
    count: 1,
    durationSec: finalDur,
    resolution,
  }) : estVideoCost;
  // 修 B12 上半段：统一传入 modelId / model / videoCount: 1 / costUsd / tier
  recordMediaUsage(userDataDir, {
    kind: 'video',
    providerId,
    modelId: model,
    model,
    videoCount: 1,
    imageCount: 0,
    audioCount: 0,
    videoSeconds: finalDur,
    costUsd: finalCostUsd,
    tier: effTier,
  });
  return {
    ok: true,
    filePath: outMp4Path,
    path: outMp4Path,
    videoPath: outMp4Path,
    modelUsed: model,
    tier: effTier,
    costUsd: finalCostUsd,
    taskId: single.taskId,
    videoModeUsed: single.videoModeUsed,
    durationSec: finalDur,
    requestedDurationSec,
    ...(actualDurationSec > 0 ? { actualDurationSec } : {}),
  };
}

/**
 * 视频生成统一入口：传入 jobContext（项目目录 / 板 / 节点）时启用媒体任务防重复提交、远程任务号只轮询与产物凭证恢复；
 * 未传时保持原有 callVideoGenerationCore 行为完全不变。
 */
async function callVideoGeneration(options = {}) {
  const opts = (options && typeof options === 'object') ? options : {};
  const jobContext = opts.jobContext && typeof opts.jobContext === 'object' ? opts.jobContext : null;
  if (!jobContext) return callVideoGenerationCore(opts);
  const runtime = getMediaJobRuntime();
  const outDir = String(jobContext.outDir || '').trim() || (opts.outMp4Path ? path.dirname(opts.outMp4Path) : '');
  const boardId = String(jobContext.boardId || '').trim();
  const nodeId = String(jobContext.nodeId || '').trim();
  if (!runtime || typeof runtime.runGuardedMediaJob !== 'function' || !outDir || !boardId || !nodeId) {
    return callVideoGenerationCore(opts);
  }

  const inputFiles = [];
  const pushInput = (role, rawPath) => {
    const item = typeof rawPath === 'string' ? rawPath : String(rawPath?.path || rawPath?.filePath || '').trim();
    if (!item) return;
    if (inputFiles.some((f) => f.role === role && f.path === item)) return;
    inputFiles.push({ role, path: item });
  };
  pushInput('firstFrame', opts.firstFramePath || opts.imagePath || '');
  pushInput('lastFrame', opts.lastFramePath || '');
  const extraRefs = Array.isArray(opts.refImagePaths) ? opts.refImagePaths : (opts.refImagePaths ? [opts.refImagePaths] : []);
  extraRefs.forEach((p, idx) => {
    const clean = typeof p === 'string' ? p : String(p?.path || p?.filePath || '').trim();
    if (!clean) return;
    if (inputFiles.some((f) => f.path === clean)) return;
    pushInput(`ref_${idx}`, clean);
  });

  const rawDuration = opts.durationSec;
  const isAutoDur = rawDuration === 'auto' || Number(rawDuration) === -1;
  const requestedDurationSec = isAutoDur ? -1 : (Number(rawDuration) || 4);
  const baseUrl = opts.baseUrl || '';
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const effSignal = opts.abortSignal || opts.signal || null;
  const providerAuth = {
    baseUrl,
    videoBaseUrl: baseUrl,
    apiKey: opts.apiKey || '',
    videoApiKey: opts.apiKey || '',
    customHeaders: opts.customHeaders || '',
    videoCustomHeaders: opts.customHeaders || '',
  };

  const scope = {
    kind: 'video',
    outDir,
    boardId,
    nodeId,
    model: opts.model || '',
    providerId: opts.providerId || '',
    baseUrl,
    prompt: opts.prompt || 'Natural cinematic video shot',
    params: {
      videoMode: opts.videoMode || '',
      requestedDurationSec,
      aspectRatio: opts.aspectRatio || '',
      resolution: opts.resolution || '',
      generateAudio: typeof opts.generateAudio === 'boolean' ? opts.generateAudio : null,
      ...(jobContext.params && typeof jobContext.params === 'object' ? jobContext.params : {}),
    },
    inputFiles,
  };

  return runtime.runGuardedMediaJob({
    scope,
    forceNewSubmit: jobContext.forceNewSubmit !== undefined
      ? Boolean(jobContext.forceNewSubmit)
      : Boolean(opts.forceNewSubmit),
    signal: effSignal,
    onTaskSubmitted: typeof opts.onTaskSubmitted === 'function' ? opts.onTaskSubmitted : null,
    plannedArtifacts: opts.outMp4Path ? [{ role: 'primary', path: opts.outMp4Path }] : [],
    submit: async ({ notifySubmitted }) => {
      const result = await callVideoGenerationCore({
        ...opts,
        onTaskSubmitted: (meta) => {
          try { notifySubmitted(meta); } catch {}
        },
      });
      const videoPath = result?.videoPath || result?.filePath || result?.path || opts.outMp4Path || '';
      return {
        result,
        artifacts: videoPath ? [{ role: 'primary', path: videoPath }] : [],
      };
    },
    poll: async (record) => {
      const rt = normalizeRemoteTask(record.remoteTask || {
        kind: 'video',
        taskId: record.taskId || '',
        outPath: record.plannedArtifacts?.[0]?.path || opts.outMp4Path || '',
      });
      const outMp4Path = rt.outPath || record.plannedArtifacts?.[0]?.path || opts.outMp4Path || '';
      const buildVideoResult = (videoPath, actualDurationSec) => {
        const actualDur = Number(actualDurationSec) || 0;
        const requested = Number(scope.params.requestedDurationSec);
        const finalDur = actualDur || (requested > 0 ? requested : 5);
        return {
          ok: true,
          filePath: videoPath,
          path: videoPath,
          videoPath,
          modelUsed: opts.model || '',
          tier: 'standard',
          costUsd: 0,
          taskId: String(rt.taskId || record.taskId || ''),
          videoModeUsed: String(scope.params.videoMode || ''),
          durationSec: finalDur,
          requestedDurationSec: requested,
          ...(actualDur > 0 ? { actualDurationSec: actualDur } : {}),
          recoveredFromMediaJob: true,
        };
      };
      if (outMp4Path && isUsableOutputFile(outMp4Path)) {
        const result = buildVideoResult(outMp4Path, 0);
        return { outcome: 'done', result, artifacts: [{ role: 'primary', path: outMp4Path }], recordPatch: { plannedArtifacts: [] } };
      }
      const polled = await pollRemoteMediaTaskOnce({
        remoteTask: rt,
        providerConfig: providerAuth,
        outDir,
        outMp4Path,
        boardId,
        nodeId,
        onProgress: typeof opts.onProgress === 'function' ? opts.onProgress : null,
        fetchImpl,
        abortSignal: effSignal,
        ffprobePath: opts.ffprobePath || '',
      });
      if (polled.state === 'done') {
        const videoPath = polled.videoPath || outMp4Path;
        const result = buildVideoResult(videoPath, polled.durationSec);
        return { outcome: 'done', result, artifacts: [{ role: 'primary', path: videoPath }] };
      }
      if (polled.state === 'pending') {
        return { outcome: 'pending', remoteTask: polled.remoteTask };
      }
      return {
        outcome: polled.state === 'expired' ? 'expired' : 'failed',
        error: polled.error || new Error('上游视频任务失败'),
      };
    },
  });
}

/**
 * Lip-Sync 对口型标准抽象适配器：
 * 兼容通用 /v1/lipsync/generations 与阿里云百炼 video-retalk 接口。
 */
async function callLipSyncGeneration({
  baseUrl,
  apiKey = '',
  customHeaders = '',
  model = 'video-retalk',
  videoPath = '',
  videoUrl = '',
  audioPath = '',
  audioUrl = '',
  outMp4Path,
  providerId = '',
  userDataDir = '',
  tier = 'standard',
  durationSec = 5,
  fetchImpl = globalThis.fetch,
  abortSignal = null,
} = {}) {
  if (!baseUrl) throw new Error('未配置 Lip-Sync 服务商 Base URL');
  const rawClean = stripKnownEndpointSuffix(baseUrl);
  const isDashscope = /dashscope\.aliyuncs\.com/i.test(rawClean) || String(providerId || '').toLowerCase() === 'dashscope';
  const apiPrefix = /\/v\d+(alpha\d*|beta\d*)?$/i.test(rawClean) ? rawClean : `${rawClean}/v1`;
  const endpoint = isDashscope
    ? `${deriveDashscopeRoot(rawClean)}/api/v1/services/aigc/image2video/video-synthesis`
    : `${apiPrefix}/lipsync/generations`;
  const resolvedVideo = videoUrl || (videoPath && fs.existsSync(videoPath)
    ? `data:video/mp4;base64,${(await fs.promises.readFile(videoPath)).toString('base64')}`
    : '');
  const resolvedAudio = audioUrl || (audioPath && fs.existsSync(audioPath)
    ? `data:audio/wav;base64,${(await fs.promises.readFile(audioPath)).toString('base64')}`
    : '');
  if (!resolvedVideo || !resolvedAudio) {
    throw new Error('Lip-Sync 对口型需要同时提供有效的视频与音频输入');
  }
  const idempotencyKey = crypto.randomUUID();
  const headers = applyGatewayHeaders({
    'Content-Type': 'application/json',
    'Idempotency-Key': idempotencyKey,
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    ...(isDashscope ? { 'X-DashScope-Async': 'enable' } : {}),
  }, { baseUrl, customHeaders });
  persistIdempotencyRecord(userDataDir, idempotencyKey, {
    kind: 'lipsync',
    endpoint,
    model,
    providerId,
    status: 'submitting',
  });
  const body = isDashscope
    ? { model, input: { video_url: resolvedVideo, audio_url: resolvedAudio } }
    : { model, video_url: resolvedVideo, audio_url: resolvedAudio };
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: combineAbortSignal(60000, abortSignal),
  });
  if (!res.ok && res.status !== 202) {
    const errTxt = await readErrorBodyText(res, { apiKey, requestUrl: endpoint });
    persistIdempotencyRecord(userDataDir, idempotencyKey, { status: 'failed', httpStatus: res.status });
    throw attachHttpErrorMeta(
      new Error(`Lip-Sync 接口失败（HTTP ${res.status}）${errTxt ? `：${errTxt}` : ''}`),
      res.status,
    );
  }
  const json = await res.json();
  const resultUrl = extractVideoUrlFromJson(json);
  const taskId = json?.task_id || json?.id || json?.output?.task_id || json?.data?.id || '';
  if (resultUrl && outMp4Path) {
    const dl = await fetchImpl(resultUrl, { signal: combineAbortSignal(60000, abortSignal) });
    if (dl.ok) {
      const buf = Buffer.from(await dl.arrayBuffer());
      await fsp.mkdir(path.dirname(outMp4Path), { recursive: true });
      await fsp.writeFile(outMp4Path, buf);
    }
  }
  const effTier = costRouter ? costRouter.resolveTier({ tier }) : String(tier || 'standard');
  const costUsd = costRouter ? costRouter.estimateMediaCost({ kind: 'lipsync', tier: effTier, model, durationSec }) : 0;
  persistIdempotencyRecord(userDataDir, idempotencyKey, { status: resultUrl ? 'done' : 'pending', taskId, outPath: outMp4Path || '' });
  recordMediaUsage(userDataDir, {
    kind: 'lipsync',
    providerId,
    modelId: model,
    model,
    videoCount: 1,
    imageCount: 0,
    audioCount: 0,
    videoSeconds: Number(durationSec) || 5,
    costUsd,
    tier: effTier,
  });
  return {
    ok: true,
    filePath: outMp4Path || '',
    path: outMp4Path || '',
    videoPath: outMp4Path || '',
    videoUrl: resultUrl || '',
    taskId,
    idempotencyKey,
    endpointUsed: endpoint,
    protocolFamily: isDashscope ? 'dashscope_video_retalk' : 'generic_lipsync',
    state: resultUrl ? 'done' : 'pending',
  };
}

/**
 * 主媒体网关 ComfyUI 自定义工作流统一入口。
 */
async function callComfyWorkflowGeneration(opts = {}) {
  if (!comfyAdapterMod || typeof comfyAdapterMod.runCustomWorkflow !== 'function') {
    throw new Error('ComfyUI 适配器不可用，无法执行自定义工作流。');
  }
  const res = await comfyAdapterMod.runCustomWorkflow(opts);
  if (res.ok && opts.userDataDir) {
    recordMediaUsage(opts.userDataDir, {
      kind: 'image',
      providerId: opts.providerId || 'comfyui',
      modelId: opts.model || 'comfyui_custom_workflow',
      model: opts.model || 'comfyui_custom_workflow',
      imageCount: Math.max(1, (res.images || []).length),
      costUsd: 0,
      tier: 'standard',
    });
  }
  return res;
}

module.exports = {
  MEDIA_RESILIENCE_DEFAULTS,
  MEDIA_TASK_TTL_MS,
  mediaTaskTtlMs,
  mediaTaskTtlLabel,
  isRemoteTaskExpired,
  remoteTaskExpiredMessage,
  isRemoteTaskProviderMismatch,
  originOfUrl,
  classifyMediaFailure,
  buildVideoPollUrls,
  redactSecretText,
  sanitizeRequestUrl,
  sanitizeUpstreamErrorBody,
  readErrorBodyText,
  isPossibleBilledTimeout,
  billedTimeoutError,
  isTransientNetworkError,
  isReadOnlyTransientNetworkError,
  isTruncatedJsonError,
  attachHttpErrorMeta,
  scanAssetFolder,
  normalizeUpstreamProgress,
  probeLocalImageDimensions,
  prepareImageForUpload,
  setNativeImageAdapter,
  isPreConnectTransientError,
  formatNetworkErrorDetail,
  resolveImageSize,
  resolveStoryboardDimensions,
  normalizeRefImagePaths,
  extractMediaPath,
  readIdempotencyRecord,
  persistIdempotencyRecord,
  executeWithProviderQueue,
  callImageGeneration,
  callVideoGeneration,
  callLipSyncGeneration,
  callComfyWorkflowGeneration,
  pollRemoteMediaTaskOnce,
  cancelRemoteMediaTask,
  isRemotePendingError,
  isRemotePendingStatus,
  createRemotePendingError,
  normalizeRemoteTask,
  buildStoryboardHtml,
  resolveShotVisuals,
};
