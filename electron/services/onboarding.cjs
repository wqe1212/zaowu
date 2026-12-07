'use strict';
/**
 * 首启环境探测服务：只访问本机 127.0.0.1:11434，3 秒严格超时，不写盘、不携带任何密钥。
 */

const http = require('http');
const {
  OLLAMA_PROBE_URL,
  OLLAMA_TIMEOUT_MS,
  ONBOARDING_STEPS,
  DEFAULT_TEMPLATE_FILE,
} = require('../../shared/onboarding-plan.cjs');

function probeOllama({
  timeoutMs = OLLAMA_TIMEOUT_MS,
  host = '127.0.0.1',
  port = 11434,
  requestPath = '/api/tags',
} = {}) {
  const limit = Math.max(50, Number(timeoutMs) || OLLAMA_TIMEOUT_MS);
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let settled = false;
    let timedOut = false;
    let req = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ elapsedMs: Date.now() - startedAt, ...result });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try { req?.destroy(); } catch {}
      finish({ online: false, models: [], error: '超时：本机 Ollama 在 3 秒内没有响应' });
    }, limit);

    try {
      req = http.request({
        host,
        port,
        path: requestPath,
        method: 'GET',
        headers: { accept: 'application/json' },
      }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
          if (body.length > 1024 * 1024) {
            try { req.destroy(); } catch {}
            finish({ online: false, models: [], error: '返回内容过大，已停止读取' });
          }
        });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            finish({ online: false, models: [], error: `HTTP ${res.statusCode}` });
            return;
          }
          try {
            const data = JSON.parse(body);
            const models = (Array.isArray(data.models) ? data.models : [])
              .map((m) => m?.name || m?.model)
              .filter(Boolean);
            finish({ online: true, models, error: '' });
          } catch {
            finish({ online: false, models: [], error: '返回内容不是合法 JSON' });
          }
        });
      });
      req.on('error', (err) => {
        if (timedOut) return;
        const code = String(err?.code || '');
        finish({
          online: false,
          models: [],
          error: code === 'ENOTFOUND' ? '域名无法解析' : (code === 'ECONNREFUSED' ? '本机没有启动 Ollama 服务' : '无法连接本机 Ollama'),
        });
      });
      req.end();
    } catch {
      finish({ online: false, models: [], error: '无法发起本机探测' });
    }
  });
}

/** 只统计哪些服务商已保存可用凭据；绝不返回 Key 内容。 */
function inspectProviders(cfg) {
  const providers = Object.values(cfg?.providers || {});
  const ready = providers.filter((p) => {
    if (!p || !p.enabled) return false;
    if (p.type === 'acp') return Boolean(p.binaryPath || p.acpAgentId);
    if (p.type === 'local') return Boolean(p.baseUrl);
    return Boolean(p.encryptedKey);
  });
  const activeId = cfg?.activeProviderId || '';
  const active = providers.find((p) => p.id === activeId) || ready[0];
  return {
    hasKey: ready.length > 0,
    count: ready.length,
    activeName: active?.name || '',
  };
}

async function buildOnboardingSnapshot({ configStore, configPath } = {}) {
  let cfg = {};
  try {
    cfg = configStore?.loadRawConfig?.(configPath) || {};
  } catch {}
  const ollama = await probeOllama();
  return {
    ok: true,
    steps: ONBOARDING_STEPS,
    templateFile: DEFAULT_TEMPLATE_FILE,
    ollama,
    providers: inspectProviders(cfg),
  };
}

function registerOnboardingIpc({ ipcMain, configStore, getConfigPath }) {
  if (!ipcMain) return;
  ipcMain.removeHandler('onboarding:probe');
  ipcMain.handle('onboarding:probe', async () => {
    try {
      return await buildOnboardingSnapshot({ configStore, configPath: getConfigPath?.() });
    } catch (err) {
      return {
        ok: false,
        error: `环境探测失败：${err?.message || err}`,
        steps: ONBOARDING_STEPS,
        templateFile: DEFAULT_TEMPLATE_FILE,
        ollama: { online: false, models: [], elapsedMs: 0, error: '探测异常' },
        providers: { hasKey: false, count: 0, activeName: '' },
      };
    }
  });
}

module.exports = {
  probeOllama,
  inspectProviders,
  buildOnboardingSnapshot,
  registerOnboardingIpc,
};
