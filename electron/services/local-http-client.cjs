'use strict';
/**
 * 本地白名单 HTTP 客户端（v0.0.8 投流闭环）。
 *
 * 只允许访问本机回环地址上的白名单端口，防止工作流被任意 URL 借道做 SSRF。
 * 默认端口 19850（造物本地模拟投流分析台），可用 ZAOWU_LOCAL_HTTP_PORTS=19850,19851 扩展。
 */
const DEFAULT_PORTS = [19850];
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const MAX_RESPONSE_BYTES = 1024 * 1024;

function parsePortList(raw) {
  return String(raw || '')
    .split(',')
    .map((s) => Number(String(s).trim()))
    .filter((n) => Number.isInteger(n) && n > 0 && n < 65536);
}

function allowedPorts(env = process.env) {
  const extra = parsePortList(env.ZAOWU_LOCAL_HTTP_PORTS);
  return Array.from(new Set([...DEFAULT_PORTS, ...extra]));
}

function assertAllowedLocalUrl(rawUrl, env = process.env) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error(`本地 HTTP 地址不合法：${rawUrl}`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('本地 HTTP 仅允许 http/https 协议。');
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(`安全限制：只允许访问本机回环地址，已拒绝 ${parsed.hostname}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('安全限制：本地 HTTP 地址不允许携带账号密码。');
  }
  const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
  const ports = allowedPorts(env);
  if (!ports.includes(port)) {
    throw new Error(`安全限制：端口 ${port} 不在本地白名单（${ports.join(', ')}）内。`);
  }
  return parsed;
}

async function requestLocalJson({ url, method = 'GET', body = null, headers = {}, timeoutMs = 15000, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const parsed = assertAllowedLocalUrl(url, env);
  const upper = String(method || 'GET').toUpperCase();
  if (!['GET', 'POST', 'PUT', 'PATCH'].includes(upper)) {
    throw new Error(`本地 HTTP 不支持的请求方法：${upper}`);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('本地 HTTP 请求超时')), Math.max(1000, Number(timeoutMs) || 15000));
  const requestInit = {
    method: upper,
    redirect: 'error',
    signal: controller.signal,
    headers: {
      Accept: 'application/json, text/plain, */*',
      ...(body !== null && body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(headers && typeof headers === 'object' ? headers : {}),
    },
  };
  if (body !== null && body !== undefined) requestInit.body = typeof body === 'string' ? body : JSON.stringify(body);
  try {
    const res = await fetchImpl(parsed.toString(), requestInit);
    const text = (await res.text()).slice(0, MAX_RESPONSE_BYTES);
    let json = null;
    try { json = JSON.parse(text); } catch {}
    if (!res.ok) {
      throw new Error(`本地 HTTP ${upper} ${parsed.pathname} 失败（HTTP ${res.status}）：${text.slice(0, 240)}`);
    }
    return {
      ok: true,
      url: parsed.toString(),
      method: upper,
      status: res.status,
      contentType: String(res.headers.get('content-type') || ''),
      json,
      text: json ? '' : text,
      responseSummary: json
        ? `HTTP ${res.status} · JSON ${Object.keys(json).slice(0, 8).join(', ')}`
        : `HTTP ${res.status} · ${text.slice(0, 120)}`,
      requestBodySummary: body ? String(typeof body === 'string' ? body : JSON.stringify(body)).slice(0, 500) : '',
      fetchedAt: new Date().toISOString(),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function httpGetJson(options = {}) {
  return requestLocalJson({ ...options, method: 'GET' });
}

async function httpPostJson(options = {}) {
  return requestLocalJson({ ...options, method: 'POST' });
}

module.exports = {
  DEFAULT_PORTS,
  allowedPorts,
  assertAllowedLocalUrl,
  requestLocalJson,
  httpGetJson,
  httpPostJson,
};
