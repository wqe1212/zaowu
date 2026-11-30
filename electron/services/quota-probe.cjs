'use strict';
/**
 * 双轨额度探测与 429 冷却状态追踪：
 * - 官方 API 余额查询：OpenRouter (/api/v1/key)、DeepSeek (/user/balance)、Moonshot (/users/me/balance)、
 *   SiliconFlow (/user/info)、NewAPI/OneAPI (/api/user/self)
 * - ACP 服务商：读取真实账号/套餐标签与 429 冷却状态（绝不造假）
 * - 无余额接口的生图/视频平台：返回诚实提示与官方控制台直达 URL，配合 usage-ledger 本地消耗展示
 */
const { inspectAcpCredentials } = require('./acp-registry.cjs');
const { getUsageSummary } = require('./usage-ledger.cjs');

const rateLimitCooldowns = new Map();

function recordRateLimit(providerId, retryAfterSec = 60, message = '') {
  if (!providerId) return;
  const sec = Math.max(5, Math.min(3600, Number(retryAfterSec) || 60));
  rateLimitCooldowns.set(providerId, {
    until: Date.now() + sec * 1000,
    retryAfterSec: sec,
    message: String(message || ''),
    recordedAt: new Date().toISOString(),
  });
}

function clearRateLimit(providerId) {
  if (providerId) rateLimitCooldowns.delete(providerId);
}

function getRateLimitStatus(providerId) {
  const entry = rateLimitCooldowns.get(providerId);
  if (!entry) return { limited: false, remainingSec: 0 };
  const remainingMs = entry.until - Date.now();
  if (remainingMs <= 0) {
    rateLimitCooldowns.delete(providerId);
    return { limited: false, remainingSec: 0 };
  }
  return {
    limited: true,
    remainingSec: Math.ceil(remainingMs / 1000),
    until: new Date(entry.until).toISOString(),
    message: entry.message,
  };
}

function extractApiRoot(baseUrl = '') {
  const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  try {
    const u = new URL(clean);
    return u.origin;
  } catch {
    return clean.replace(/\/v\d+(?:alpha\d*|beta\d*)?.*$/i, '');
  }
}

async function fetchJsonSafe(fetchImpl, url, headers = {}, timeoutMs = 10000) {
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: { Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text().catch(() => '');
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { ok: res.ok, status: res.status, json, text };
}

/**
 * 探测单个服务商的真实额度或套餐状态，并附带本地用量账本摘要。
 */
async function probeProviderQuota({
  provider = {},
  apiKey = '',
  userDataDir = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  const pid = String(provider.id || '').trim();
  const usageSummary = userDataDir ? getUsageSummary(userDataDir, { providerId: pid }) : null;
  const rateLimit = getRateLimitStatus(pid);

  // 1. ACP 服务商：展示官方账号/套餐及 429 冷却状态
  if (provider.type === 'acp' || /^acp:\/\//i.test(provider.baseUrl || '')) {
    const creds = inspectAcpCredentials(pid);
    const accountLabel = provider.accountLabel || creds.accountLabel || '';
    const tierLabel = provider.tierLabel || creds.tierLabel || '';
    return {
      ok: true,
      supported: true,
      kind: 'acp',
      providerId: pid,
      loggedIn: Boolean(creds.loggedIn || accountLabel),
      accountLabel,
      tierLabel,
      rateLimit,
      statusText: rateLimit.limited
        ? `当前触发官方限流，预计 ${rateLimit.remainingSec} 秒后恢复`
        : (tierLabel || accountLabel || '由官方客户端账号体系托管'),
      consoleUrl: provider.consoleUrl || '',
      usageSummary,
      checkedAt: new Date().toISOString(),
    };
  }

  // 2. 本地模型服务商
  if (provider.type === 'local' || pid === 'ollama') {
    return {
      ok: true,
      supported: true,
      kind: 'local',
      providerId: pid,
      statusText: '本机离线推理引擎，无云端计费额度限制',
      consoleUrl: '',
      rateLimit,
      usageSummary,
      checkedAt: new Date().toISOString(),
    };
  }

  const cleanKey = String(apiKey || '').trim();
  const baseUrl = String(provider.baseUrl || '').trim();
  const origin = extractApiRoot(baseUrl);

  if (!cleanKey) {
    return {
      ok: false,
      supported: false,
      kind: 'no_key',
      providerId: pid,
      statusText: '尚未填写 API Key',
      consoleUrl: provider.consoleUrl || '',
      rateLimit,
      usageSummary,
      checkedAt: new Date().toISOString(),
    };
  }

  try {
    // 3. OpenRouter: GET /api/v1/key
    if (pid === 'openrouter' || /openrouter\.ai/i.test(baseUrl)) {
      const url = `${origin || 'https://openrouter.ai'}/api/v1/key`;
      const r = await fetchJsonSafe(fetchImpl, url, { Authorization: `Bearer ${cleanKey}` });
      if (r.ok && r.json?.data) {
        const d = r.json.data;
        const limit = d.limit !== null && d.limit !== undefined ? Number(d.limit) : null;
        const usage = Number(d.usage || 0);
        const remaining = d.limit_remaining !== null && d.limit_remaining !== undefined
          ? Number(d.limit_remaining)
          : (limit !== null ? Math.max(0, limit - usage) : null);
        return {
          ok: true,
          supported: true,
          kind: 'openrouter',
          providerId: pid,
          currency: 'USD',
          balance: remaining,
          limit,
          usage,
          isFreeTier: Boolean(d.is_free_tier),
          statusText: remaining !== null
            ? `剩余 $${remaining.toFixed(2)}（已用 $${usage.toFixed(2)}）`
            : (d.is_free_tier ? `免费层 · 已用 $${usage.toFixed(2)}` : `已用 $${usage.toFixed(2)}`),
          consoleUrl: provider.consoleUrl || 'https://openrouter.ai/credits',
          rateLimit,
          usageSummary,
          checkedAt: new Date().toISOString(),
        };
      }
      return {
        ok: false,
        supported: true,
        kind: 'openrouter',
        providerId: pid,
        statusText: `余额查询失败（HTTP ${r.status}）`,
        consoleUrl: provider.consoleUrl || 'https://openrouter.ai/credits',
        rateLimit,
        usageSummary,
        checkedAt: new Date().toISOString(),
      };
    }

    // 4. DeepSeek: GET /user/balance
    if (pid === 'deepseek' || /api\.deepseek\.com/i.test(baseUrl)) {
      const url = `${origin || 'https://api.deepseek.com'}/user/balance`;
      const r = await fetchJsonSafe(fetchImpl, url, { Authorization: `Bearer ${cleanKey}` });
      if (r.ok && Array.isArray(r.json?.balance_infos)) {
        const cny = r.json.balance_infos.find((b) => b.currency === 'CNY') || r.json.balance_infos[0];
        const total = cny ? Number(cny.total_balance || 0) : 0;
        const currency = cny?.currency || 'CNY';
        const sym = currency === 'CNY' ? '¥' : '$';
        return {
          ok: true,
          supported: true,
          kind: 'deepseek',
          providerId: pid,
          isAvailable: Boolean(r.json.is_available),
          currency,
          balance: total,
          balanceInfos: r.json.balance_infos,
          statusText: `可用余额 ${sym}${total.toFixed(2)}`,
          consoleUrl: provider.consoleUrl || 'https://platform.deepseek.com/usage',
          rateLimit,
          usageSummary,
          checkedAt: new Date().toISOString(),
        };
      }
      return {
        ok: false,
        supported: true,
        kind: 'deepseek',
        providerId: pid,
        statusText: `余额查询失败（HTTP ${r.status}）`,
        consoleUrl: provider.consoleUrl || 'https://platform.deepseek.com/usage',
        rateLimit,
        usageSummary,
        checkedAt: new Date().toISOString(),
      };
    }

    // 5. Moonshot / Kimi: GET /users/me/balance
    if (pid === 'moonshot' || /api\.moonshot\.cn/i.test(baseUrl)) {
      const url = `${origin || 'https://api.moonshot.cn'}/v1/users/me/balance`;
      const r = await fetchJsonSafe(fetchImpl, url, { Authorization: `Bearer ${cleanKey}` });
      if (r.ok && r.json?.data) {
        const bal = Number(r.json.data.available_balance ?? r.json.data.cash_balance ?? 0);
        return {
          ok: true,
          supported: true,
          kind: 'moonshot',
          providerId: pid,
          currency: 'CNY',
          balance: bal,
          statusText: `可用余额 ¥${bal.toFixed(2)}`,
          consoleUrl: provider.consoleUrl || 'https://platform.moonshot.cn/console/account',
          rateLimit,
          usageSummary,
          checkedAt: new Date().toISOString(),
        };
      }
      return {
        ok: false,
        supported: true,
        kind: 'moonshot',
        providerId: pid,
        statusText: `余额查询失败（HTTP ${r.status}）`,
        consoleUrl: provider.consoleUrl || 'https://platform.moonshot.cn/console/account',
        rateLimit,
        usageSummary,
        checkedAt: new Date().toISOString(),
      };
    }

    // 6. SiliconFlow: GET /user/info
    if (pid === 'siliconflow' || /api\.siliconflow\.cn/i.test(baseUrl)) {
      const url = `${origin || 'https://api.siliconflow.cn'}/v1/user/info`;
      const r = await fetchJsonSafe(fetchImpl, url, { Authorization: `Bearer ${cleanKey}` });
      if (r.ok && r.json?.data) {
        const d = r.json.data;
        const bal = Number(d.totalBalance ?? d.balance ?? 0);
        return {
          ok: true,
          supported: true,
          kind: 'siliconflow',
          providerId: pid,
          currency: 'CNY',
          balance: bal,
          statusText: `账户余额 ¥${bal.toFixed(2)}`,
          consoleUrl: provider.consoleUrl || 'https://cloud.siliconflow.cn/account/ak',
          rateLimit,
          usageSummary,
          checkedAt: new Date().toISOString(),
        };
      }
      return {
        ok: false,
        supported: true,
        kind: 'siliconflow',
        providerId: pid,
        statusText: `余额查询失败（HTTP ${r.status}）`,
        consoleUrl: provider.consoleUrl || 'https://cloud.siliconflow.cn/account/ak',
        rateLimit,
        usageSummary,
        checkedAt: new Date().toISOString(),
      };
    }

    // 7. NewAPI / OneAPI 兼容自定义中转站尝试
    if (pid === 'custom' && origin) {
      const subRes = await fetchJsonSafe(fetchImpl, `${origin}/v1/dashboard/billing/subscription`, {
        Authorization: `Bearer ${cleanKey}`,
      }, 6000);
      if (subRes.ok && subRes.json && typeof subRes.json.hard_limit_usd === 'number') {
        const limit = Number(subRes.json.hard_limit_usd);
        const usageRes = await fetchJsonSafe(fetchImpl, `${origin}/v1/dashboard/billing/usage`, {
          Authorization: `Bearer ${cleanKey}`,
        }, 6000);
        const used = usageRes.ok && typeof usageRes.json?.total_usage === 'number'
          ? Number(usageRes.json.total_usage) / 100
          : null;
        const remaining = used !== null ? Math.max(0, limit - used) : null;
        return {
          ok: true,
          supported: true,
          kind: 'newapi',
          providerId: pid,
          currency: 'USD',
          balance: remaining,
          limit,
          usage: used,
          statusText: remaining !== null
            ? `额度剩余 $${remaining.toFixed(2)} / $${limit.toFixed(2)}`
            : `总额度 $${limit.toFixed(2)}`,
          consoleUrl: provider.consoleUrl || origin,
          rateLimit,
          usageSummary,
          checkedAt: new Date().toISOString(),
        };
      }
    }
  } catch (err) {
    return {
      ok: false,
      supported: false,
      kind: 'error',
      providerId: pid,
      statusText: `查询失败：${err?.message || '网络超时'}`,
      consoleUrl: provider.consoleUrl || origin || '',
      rateLimit,
      usageSummary,
      checkedAt: new Date().toISOString(),
    };
  }

  // 8. 无公开余额接口的生图/视频/官方平台（火山方舟、百炼、Google AI Studio、OpenAI、Anthropic 等）
  return {
    ok: true,
    supported: false,
    kind: 'console_only',
    providerId: pid,
    statusText: '该平台未提供公开余额查询接口，请前往官方控制台查看账户余额',
    consoleUrl: provider.consoleUrl || origin || '',
    rateLimit,
    usageSummary,
    checkedAt: new Date().toISOString(),
  };
}

module.exports = {
  recordRateLimit,
  clearRateLimit,
  getRateLimitStatus,
  probeProviderQuota,
};
