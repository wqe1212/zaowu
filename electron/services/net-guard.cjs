'use strict';
/**
 * 统一出站网络守卫（NetGuard）：
 * 1. 统一拦截 SSRF（私网 IP、本机回环、链路本地、云元数据 169.254.169.254 / metadata.google.internal 等、非 http/https 协议）；
 * 2. 支持 ZAOWU_ALLOWED_HOSTS 企业私有网关白名单（域名/通配符/IP/host:port）；
 * 3. 支持一键全离线内网熔断模式（airGapped: true 时拒绝一切外网请求，仅允许内网白名单与本机回环）。
 */
const net = require('net');
const dns = require('dns');

const CLOUD_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'metadata.tencentyun.com',
  'metadata.aliyun.com',
  'fd00:ec2::254',
]);

function normalizeHost(rawHost) {
  let host = String(rawHost || '').trim().toLowerCase();
  if (!host) return '';
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  host = host.replace(/\.+$/, '');
  return host;
}

function decodeIpv4MappedIpv6(rawIp) {
  const ip = normalizeHost(rawIp);
  if (!ip) return '';
  const mDotted = /^(?:::ffff:|0:0:0:0:0:ffff:)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(ip);
  if (mDotted) return mDotted[1];
  const mHex = /^(?:::ffff:|0:0:0:0:0:ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (mHex) {
    const hi = parseInt(mHex[1], 16);
    const lo = parseInt(mHex[2], 16);
    return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  }
  return '';
}

function parseAllowedHosts(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(/[,;\s]+/);
  return Array.from(new Set(
    list
      .map((item) => String(item || '').trim().toLowerCase())
      .filter(Boolean),
  ));
}

function parseIpv4Parts(ip) {
  const parts = String(ip || '').split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => {
    if (!/^\d{1,3}$/.test(p)) return NaN;
    const n = Number(p);
    return n >= 0 && n <= 255 ? n : NaN;
  });
  return nums.every((n) => Number.isFinite(n)) ? nums : null;
}

function isLoopbackIp(rawIp) {
  const ip = normalizeHost(rawIp);
  if (!ip) return false;
  if (ip === '::1') return true;
  const mapped = decodeIpv4MappedIpv6(ip);
  if (mapped) {
    return isLoopbackIp(mapped);
  }
  const v4 = parseIpv4Parts(ip);
  if (!v4) return false;
  return v4[0] === 127;
}

function isMetadataHost(rawHost) {
  const host = normalizeHost(rawHost);
  if (!host) return false;
  if (CLOUD_METADATA_HOSTS.has(host)) return true;
  const mapped = decodeIpv4MappedIpv6(host);
  if (mapped) {
    return CLOUD_METADATA_HOSTS.has(mapped);
  }
  if (host.endsWith('.metadata.google.internal') || host === 'metadata') return true;
  return false;
}

function isPrivateIp(rawIp) {
  const ip = normalizeHost(rawIp);
  if (!ip) return false;
  const family = net.isIP(ip);
  if (family === 4) {
    const [a, b] = parseIpv4Parts(ip);
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 127) return true; // 127.0.0.0/8
    if (a === 169 && b === 254) return true; // Link-local / Cloud Metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
    if (a >= 224) return true; // Multicast / Reserved
    return false;
  }
  if (family === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    const mapped = decodeIpv4MappedIpv6(lower);
    if (mapped) {
      return isPrivateIp(mapped);
    }
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA fc00::/7
    if (/^fe[89ab]/.test(lower)) return true; // Link-local fe80::/10
    if (lower.startsWith('ff')) return true; // Multicast
    if (lower.startsWith('fd00:ec2:')) return true; // AWS IPv6 metadata
    return false;
  }
  return false;
}

function isLocalhostName(host) {
  const h = normalizeHost(host);
  return h === 'localhost' || h.endsWith('.localhost') || h === 'ip6-localhost' || h === 'ip6-loopback';
}

function hostMatchesPattern(host, hostWithPort, pattern) {
  const p = String(pattern || '').trim().toLowerCase();
  if (!p) return false;
  if (p === host || p === hostWithPort) return true;
  if (p.startsWith('*.')) {
    const suffix = p.slice(1); // .example.com
    return host.endsWith(suffix) && host.length > suffix.length;
  }
  if (p.startsWith('.')) {
    return host.endsWith(p) && host.length > p.length;
  }
  // 匹配无端口模式 against 带端口
  if (p.includes(':') && hostWithPort === p) return true;
  return false;
}

function isHostAllowlisted(host, port, allowedHosts) {
  if (!Array.isArray(allowedHosts) || allowedHosts.length === 0) return false;
  const h = normalizeHost(host);
  const hostWithPort = port ? `${h}:${port}` : h;
  return allowedHosts.some((pattern) => hostMatchesPattern(h, hostWithPort, pattern));
}

function makeNetGuardError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function createNetGuard(initialOptions = {}) {
  const envAllowed = parseAllowedHosts(process.env.ZAOWU_ALLOWED_HOSTS);
  let policy = {
    airGapped: Boolean(initialOptions.airGapped || process.env.ZAOWU_AIR_GAPPED === '1' || process.env.ZAOWU_AIR_GAPPED === 'true'),
    allowedHosts: parseAllowedHosts(
      initialOptions.allowedHosts !== undefined ? initialOptions.allowedHosts : envAllowed,
    ),
    allowLoopbackInAirGap: initialOptions.allowLoopbackInAirGap !== false,
    allowPrivateIfAllowlisted: initialOptions.allowPrivateIfAllowlisted !== false,
    blockMetadataAlways: true,
    allowLoopback: Boolean(initialOptions.allowLoopback),
  };

  function getPolicy() {
    return {
      ...policy,
      allowedHosts: [...policy.allowedHosts],
    };
  }

  function setPolicy(patch = {}) {
    if (patch && typeof patch === 'object') {
      if (typeof patch.airGapped === 'boolean') policy.airGapped = patch.airGapped;
      if (patch.allowedHosts !== undefined) policy.allowedHosts = parseAllowedHosts(patch.allowedHosts);
      if (typeof patch.allowLoopbackInAirGap === 'boolean') policy.allowLoopbackInAirGap = patch.allowLoopbackInAirGap;
      if (typeof patch.allowPrivateIfAllowlisted === 'boolean') policy.allowPrivateIfAllowlisted = patch.allowPrivateIfAllowlisted;
      if (typeof patch.allowLoopback === 'boolean') policy.allowLoopback = patch.allowLoopback;
    }
    return getPolicy();
  }

  function checkUrl(rawUrl, opts = {}) {
    const str = String(rawUrl || '').trim();
    if (!str) {
      return { allowed: false, code: 'NETGUARD_EMPTY_URL', reason: '目标地址为空，已拦截。' };
    }
    let parsed;
    try {
      parsed = new URL(str);
    } catch {
      return { allowed: false, code: 'NETGUARD_INVALID_URL', reason: `无效的目标地址：${str}` };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        allowed: false,
        code: 'NETGUARD_BAD_PROTOCOL',
        reason: `安全策略仅允许 http/https 协议，已拦截：${parsed.protocol}`,
      };
    }

    const host = normalizeHost(parsed.hostname);
    const port = parsed.port || '';
    if (!host) {
      return { allowed: false, code: 'NETGUARD_INVALID_HOST', reason: '目标主机名为空，已拦截。' };
    }

    // 云元数据服务在任何模式下始终拒绝（包括白名单和离线模式）
    if (isMetadataHost(host)) {
      return {
        allowed: false,
        code: 'NETGUARD_METADATA_BLOCKED',
        reason: `已拦截云元数据地址访问：${host}`,
      };
    }

    const mergedAllowed = parseAllowedHosts([
      ...policy.allowedHosts,
      ...(Array.isArray(opts.allowedHosts) ? opts.allowedHosts : []),
    ]);
    const allowlisted = isHostAllowlisted(host, port, mergedAllowed);
    const isLocal = isLocalhostName(host) || isLoopbackIp(host);
    const isIp = net.isIP(host) !== 0;
    const isPrivate = isIp && isPrivateIp(host);
    const airGapped = typeof opts.airGapped === 'boolean' ? opts.airGapped : policy.airGapped;
    const allowLoopback = typeof opts.allowLoopback === 'boolean' ? opts.allowLoopback : policy.allowLoopback;

    // 1. 全离线内网熔断模式：拒绝一切外网请求，仅放行本机回环与显式内网白名单
    if (airGapped) {
      if (isLocal && policy.allowLoopbackInAirGap) {
        return { allowed: true, url: parsed.toString(), host, port, reason: 'airgap_loopback' };
      }
      if (allowlisted) {
        return { allowed: true, url: parsed.toString(), host, port, reason: 'airgap_allowlist' };
      }
      return {
        allowed: false,
        code: 'NETGUARD_AIR_GAPPED',
        reason: `当前处于全离线内网熔断模式，已阻断外网/未授权地址：${host}`,
      };
    }

    // 2. 企业白名单优先放行（元数据地址已在上面硬拦截）
    if (allowlisted && policy.allowPrivateIfAllowlisted) {
      return { allowed: true, url: parsed.toString(), host, port, reason: 'allowlist' };
    }

    // 3. 回环地址拦截（除非显式 allowLoopback 或在白名单中）
    if (isLocal) {
      if (allowLoopback || allowlisted) {
        return { allowed: true, url: parsed.toString(), host, port, reason: 'loopback_allowed' };
      }
      return {
        allowed: false,
        code: 'NETGUARD_SSRF_BLOCKED',
        reason: `已拦截本机回环地址访问（SSRF 防护）：${host}`,
      };
    }

    // 4. 私网 IP 拦截
    if (isPrivate) {
      return {
        allowed: false,
        code: 'NETGUARD_SSRF_BLOCKED',
        reason: `已拦截内网/私有 IP 地址访问（SSRF 防护）：${host}`,
      };
    }

    return { allowed: true, url: parsed.toString(), host, port, reason: 'public_ok' };
  }

  function assertSafeUrl(rawUrl, opts = {}) {
    const res = checkUrl(rawUrl, opts);
    if (!res.allowed) {
      throw makeNetGuardError(res.code, res.reason);
    }
    return res;
  }

  async function assertSafeUrlAsync(rawUrl, opts = {}) {
    const res = assertSafeUrl(rawUrl, opts);
    if (opts.skipDns === true) return res;
    if (res.reason === 'allowlist' || res.reason === 'airgap_allowlist' || res.reason === 'loopback_allowed' || res.reason === 'airgap_loopback') {
      return res;
    }
    const host = res.host;
    if (net.isIP(host) !== 0) return res;
    const lookupFn = typeof opts.dnsLookup === 'function' ? opts.dnsLookup : (h) => dns.promises.lookup(h, { all: true });
    try {
      const records = await lookupFn(host);
      const list = Array.isArray(records) ? records : [records];
      for (const rec of list) {
        const addr = String(rec?.address || rec || '').trim();
        if (!addr) continue;
        if (isMetadataHost(addr)) {
          throw makeNetGuardError('NETGUARD_METADATA_BLOCKED', `域名 ${host} 解析到云元数据地址 ${addr}，已拦截。`);
        }
        if (isPrivateIp(addr)) {
          throw makeNetGuardError('NETGUARD_SSRF_BLOCKED', `域名 ${host} 解析到内网/私有地址 ${addr}，已拦截。`);
        }
      }
    } catch (err) {
      if (err && String(err.code || '').startsWith('NETGUARD_')) throw err;
      // DNS 暂不可达时不误报为 SSRF，交由后续 fetch 处理
    }
    return res;
  }

  function isUrlAllowed(rawUrl, opts = {}) {
    return checkUrl(rawUrl, opts).allowed;
  }

  async function safeFetch(rawUrl, fetchInit = {}, guardOpts = {}) {
    const fetchImpl = guardOpts.fetchImpl || globalThis.fetch;
    if (typeof fetchImpl !== 'function') {
      throw makeNetGuardError('NETGUARD_NO_FETCH', '当前运行环境不支持 fetch。');
    }
    const maxRedirects = Number.isFinite(Number(guardOpts.maxRedirects)) ? Number(guardOpts.maxRedirects) : 5;
    let currentUrl = String(rawUrl || '');
    for (let i = 0; i <= maxRedirects; i += 1) {
      await assertSafeUrlAsync(currentUrl, guardOpts);
      const res = await fetchImpl(currentUrl, { ...fetchInit, redirect: 'manual' });
      const status = Number(res?.status || 0);
      if (status >= 300 && status < 400 && res.headers?.get) {
        const location = res.headers.get('location');
        if (location) {
          currentUrl = new URL(location, currentUrl).toString();
          continue;
        }
      }
      return res;
    }
    throw makeNetGuardError('NETGUARD_TOO_MANY_REDIRECTS', '重定向次数过多，已中止请求。');
  }

  return {
    getPolicy,
    setPolicy,
    checkUrl,
    assertSafeUrl,
    assertSafeUrlAsync,
    isUrlAllowed,
    safeFetch,
  };
}

let defaultGuard = null;
function getDefaultNetGuard() {
  if (!defaultGuard) defaultGuard = createNetGuard();
  return defaultGuard;
}

module.exports = {
  CLOUD_METADATA_HOSTS,
  parseAllowedHosts,
  isPrivateIp,
  isLoopbackIp,
  isMetadataHost,
  createNetGuard,
  getDefaultNetGuard,
  getPolicy: () => getDefaultNetGuard().getPolicy(),
  setPolicy: (patch) => getDefaultNetGuard().setPolicy(patch),
  checkUrl: (url, opts) => getDefaultNetGuard().checkUrl(url, opts),
  assertSafeUrl: (url, opts) => getDefaultNetGuard().assertSafeUrl(url, opts),
  assertSafeUrlAsync: (url, opts) => getDefaultNetGuard().assertSafeUrlAsync(url, opts),
  isUrlAllowed: (url, opts) => getDefaultNetGuard().isUrlAllowed(url, opts),
  safeFetch: (url, init, opts) => getDefaultNetGuard().safeFetch(url, init, opts),
};
