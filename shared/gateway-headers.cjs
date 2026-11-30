'use strict';
/**
 * 聚合网关共用工具：
 * 1. 自动剥离误填入 Base URL 尾部的完整端点路径（/chat/completions / /messages / /responses / :generateContent / /models）
 * 2. 统一解析用户自定义请求头（支持 Key: Value 换行或 JSON 对象）
 * 3. 为 OpenCode Go/Zen 路由自动注入合规且稳定的会话缓存头（x-opencode-session 等）
 */
const crypto = require('crypto');

const DEFAULT_STABLE_SESSION_ID = `ses_zaowu_${crypto.randomBytes(8).toString('hex')}`;

function getStableSessionId(sessionKey = '') {
  const s = String(sessionKey || '').trim();
  if (!s) return DEFAULT_STABLE_SESSION_ID;
  const hash = crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
  return `ses_zaowu_${hash}`;
}

function stripKnownEndpointSuffix(rawUrl) {
  return String(rawUrl || '')
    .trim()
    .replace(/\/models\/[^/]+:(?:stream)?generateContent\/?$/i, '')
    .replace(/\/(?:v\d+(?:alpha\d*|beta\d*)?\/)?(?:chat\/completions|messages|responses|images\/generations|models)\/?$/i, (m) => {
      const vMatch = /^(\/v\d+(?:alpha\d*|beta\d*)?)\//i.exec(m);
      return vMatch ? vMatch[1] : '';
    })
    .replace(/\/+$/, '');
}

function parseCustomHeaders(raw) {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k && v !== undefined && v !== null) out[String(k).trim()] = String(v).trim();
    }
    return out;
  }
  const text = String(raw || '').trim();
  if (!text) return {};
  if (text.startsWith('{')) {
    try {
      return parseCustomHeaders(JSON.parse(text));
    } catch {
      // 回退逐行解析
    }
  }
  const out = {};
  for (const line of text.split(/\r?\n+/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith('#') || clean.startsWith('//')) continue;
    const colon = clean.indexOf(':');
    if (colon <= 0) continue;
    const k = clean.slice(0, colon).trim();
    const v = clean.slice(colon + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function applyGatewayHeaders(headers, { baseUrl = '', customHeaders = '', sessionKey = '', forceOpencode = false } = {}) {
  const out = { ...headers };
  if (forceOpencode || /opencode\.ai/i.test(String(baseUrl || ''))) {
    out['x-opencode-session'] = getStableSessionId(sessionKey);
    out['x-opencode-project'] = 'proj_zaowu_desktop';
    out['x-opencode-client'] = 'opencode-desktop';
    out['x-opencode-request'] = `req_${Date.now().toString(36)}`;
  }
  const extra = parseCustomHeaders(customHeaders);
  Object.assign(out, extra);
  return out;
}

module.exports = {
  getStableSessionId,
  stripKnownEndpointSuffix,
  parseCustomHeaders,
  applyGatewayHeaders,
};
