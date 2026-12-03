'use strict';
/**
 * 客户端同服务商并发队列（v0.0.03）。
 * 目的：批量提交时先在造物本地排队，避免把单卡 AMD 网关的上游队列一次性打爆。
 * 纯内存、零依赖，任务函数由调用方注入；取消信号可让仍在本地排队的任务立刻退出。
 */

const LOCAL_HOST_RE = /^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?)$/i;
const PRIVATE_IPV4_RE = /^(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3})$/;
const TUNNEL_HOST_RE = /(^|\.)(trycloudflare\.com|ngrok(?:-free)?\.(?:app|io)|ngrok\.io|cpolar\.(?:top|cn|io)|cpolar\.com|frp\.[a-z0-9.-]+)$/i;

function parseHostname(baseUrl = '') {
  const raw = String(baseUrl || '').trim();
  if (!raw) return '';
  try {
    return new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function parsePort(baseUrl = '') {
  const raw = String(baseUrl || '').trim();
  if (!raw) return '';
  try {
    return new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`).port;
  } catch {
    return '';
  }
}

function isLocalOrTunnelBaseUrl(baseUrl = '') {
  const host = parseHostname(baseUrl);
  if (!host) return false;
  if (LOCAL_HOST_RE.test(host) || PRIVATE_IPV4_RE.test(host)) return true;
  if (TUNNEL_HOST_RE.test(host)) return true;
  // 兼容形如 xxxx.frp.example.com / xxxx.cpolar.cn 的自建内网穿透域名
  return /(^|\.)(trycloudflare|ngrok|cpolar|frp)\./i.test(host);
}

/** providerId 优先；没有 providerId 时退化为 baseUrl origin，保证同一网关落入同一队列。 */
function normalizeProviderKey({ providerId = '', baseUrl = '' } = {}) {
  const pid = String(providerId || '').trim();
  if (pid) return `pid:${pid.toLowerCase()}`;
  const raw = String(baseUrl || '').trim();
  if (!raw) return 'origin:unknown';
  try {
    const origin = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`).origin.toLowerCase();
    return `origin:${origin}`;
  } catch {
    return `origin:${raw.toLowerCase().replace(/\/+$/, '')}`;
  }
}

/**
 * 并发上限：本地/隧道网关默认 1，公网云服务商默认 2；
 * providerConfig.maxConcurrency 可显式指定；ZAOWU_MEDIA_MAX_CONCURRENCY 全局覆盖。
 */
function resolveProviderMaxConcurrency({ baseUrl = '', providerConfig = {}, env = process.env } = {}) {
  const envRaw = Number(env?.ZAOWU_MEDIA_MAX_CONCURRENCY);
  if (Number.isFinite(envRaw) && envRaw >= 1) return Math.max(1, Math.floor(envRaw));
  const cfgRaw = Number(providerConfig?.maxConcurrency);
  if (Number.isFinite(cfgRaw) && cfgRaw >= 1) return Math.max(1, Math.floor(cfgRaw));
  const host = parseHostname(baseUrl);
  const literalIpHost = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  const port = parsePort(baseUrl);
  // 裸 IP 或 ComfyUI 常见自建端口同样按单卡网关保守限流，避免公网 AMD 机器被一次打满。
  if (isLocalOrTunnelBaseUrl(baseUrl) || literalIpHost || port === '7860' || port === '8188') return 1;
  return 2;
}

function shouldQueueRemoteVideo({ route = '', forceLocal = false, providerConfig = {} } = {}) {
  if (forceLocal) return false;
  const cleanRoute = String(route || '').trim();
  if (cleanRoute === 'model') return true;
  if (!cleanRoute || cleanRoute === 'auto') {
    const cfg = providerConfig && typeof providerConfig === 'object' ? providerConfig : {};
    return Boolean(cfg.videoModel && (cfg.videoBaseUrl || cfg.baseUrl));
  }
  return false;
}

/** 只有本机 / 内网 / 隧道 / 裸 IP / ComfyUI 端口才使用本地串行队列；公网 OpenAI 兼容站直接并发。 */
function isLocalGatewayBaseUrl(baseUrl = '') {
  const host = parseHostname(baseUrl);
  if (!host) return false;
  const port = parsePort(baseUrl);
  const literalIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  return isLocalOrTunnelBaseUrl(baseUrl) || literalIp || port === '7860' || port === '8188';
}

function shouldQueueProviderRequest({ kind = 'image', providerConfig = {}, forceLocal = false } = {}) {
  if (forceLocal) return false;
  const cfg = providerConfig && typeof providerConfig === 'object' ? providerConfig : {};
  if (Number(cfg.maxConcurrency) === 1) return true;
  const target = resolveProviderEndpoint({ kind, providerConfig: cfg });
  return isLocalGatewayBaseUrl(target.baseUrl);
}

function resolveProviderEndpoint({ kind = 'image', providerConfig = {}, env = process.env } = {}) {
  const cfg = providerConfig && typeof providerConfig === 'object' ? providerConfig : {};
  const isVideo = String(kind) === 'video';
  const baseUrl = String(
    isVideo
      ? (cfg.videoBaseUrl || cfg.baseUrl || '')
      : (cfg.imageBaseUrl || cfg.baseUrl || ''),
  ).trim();
  const providerId = String(
    isVideo
      ? (cfg.videoProviderId || cfg.providerId || '')
      : (cfg.imageProviderId || cfg.providerId || ''),
  ).trim();
  return {
    baseUrl,
    providerId,
    providerKey: normalizeProviderKey({ providerId, baseUrl }),
    maxConcurrency: resolveProviderMaxConcurrency({ baseUrl, providerConfig: cfg, env }),
  };
}

function createAbortError(message = '用户已取消本地排队任务。') {
  const err = new Error(message);
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  err.aborted = true;
  return err;
}

function createProviderQueue({ env = process.env } = {}) {
  const lanes = new Map();

  function getLane(key) {
    let lane = lanes.get(key);
    if (!lane) {
      lane = { key, active: 0, max: 2, queue: [] };
      lanes.set(key, lane);
    }
    return lane;
  }

  function pump(key) {
    const lane = lanes.get(key);
    if (!lane) return;
    while (lane.active < lane.max && lane.queue.length > 0) {
      const entry = lane.queue.shift();
      entry.started = true;
      try { entry.cleanup?.(); } catch {}
      lane.active += 1;
      Promise.resolve()
        .then(() => entry.taskFn())
        .then(
          (value) => { entry.resolve(value); },
          (err) => { entry.reject(err); },
        )
        .finally(() => {
          lane.active = Math.max(0, lane.active - 1);
          pump(key);
        });
    }
    if (lane.active === 0 && lane.queue.length === 0) lanes.delete(key);
  }

  /**
   * 排入某服务商队列。onQueued 仅在需要真正等待时回调一次（ahead 为前方任务数）。
   */
  function run({
    providerKey = 'origin:unknown',
    maxConcurrency = 2,
    signal = null,
    onQueued = null,
    taskFn,
  } = {}) {
    if (typeof taskFn !== 'function') return Promise.reject(new Error('providerQueue.run 需要 taskFn'));
    const key = String(providerKey || 'origin:unknown');
    const lane = getLane(key);
    lane.max = Math.max(1, Math.floor(Number(maxConcurrency) || 2));
    if (signal?.aborted) return Promise.reject(createAbortError());

    const shouldWait = (lane.active + lane.queue.length) >= lane.max;
    const ahead = lane.active + lane.queue.length;

    return new Promise((resolve, reject) => {
      const entry = {
        taskFn,
        resolve,
        reject,
        started: false,
        signal: null,
        onAbort: null,
        cleanup: null,
      };
      const cleanup = () => {
        if (signal && entry.onAbort) {
          try { signal.removeEventListener('abort', entry.onAbort); } catch {}
        }
        entry.onAbort = null;
      };
      entry.cleanup = cleanup;
      if (signal) {
        entry.signal = signal;
        entry.onAbort = () => {
          if (entry.started) return;
          const idx = lane.queue.indexOf(entry);
          if (idx >= 0) lane.queue.splice(idx, 1);
          cleanup();
          reject(createAbortError());
          pump(key);
        };
        if (signal.aborted) {
          cleanup();
          reject(createAbortError());
          return;
        }
        signal.addEventListener('abort', entry.onAbort, { once: true });
      }

      lane.queue.push(entry);
      if (shouldWait && typeof onQueued === 'function') {
        try { onQueued({ ahead, active: lane.active, maxConcurrency: lane.max }); } catch {}
      }
      pump(key);
    });
  }

  function snapshot() {
    const out = {};
    for (const [key, lane] of lanes.entries()) {
      out[key] = { active: lane.active, queued: lane.queue.length, maxConcurrency: lane.max };
    }
    return out;
  }

  function reset() {
    lanes.clear();
  }

  return { run, snapshot, reset };
}

const providerQueue = createProviderQueue();

module.exports = {
  isLocalOrTunnelBaseUrl,
  isLocalGatewayBaseUrl,
  shouldQueueProviderRequest,
  normalizeProviderKey,
  resolveProviderMaxConcurrency,
  resolveProviderEndpoint,
  shouldQueueRemoteVideo,
  createProviderQueue,
  providerQueue,
};
