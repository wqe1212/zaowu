'use strict';
/**
 * 统一模型发现与本地引擎检测服务：
 * - 支持 API 服务商（OpenAI / Anthropic / Gemini / 火山方舟 / 百炼 / OpenRouter / 硅基流动 / 自定义）模型列表拉取；
 * - 支持 ACP 服务商（Gemini / OpenCode / Claude / ChatGPT）真实模型与免费模型发现；
 * - 支持本地模型服务（Ollama / LM Studio / 用户自定义本地地址）与本机 ACP 助手检测（已移除 CC Switch / 喜鹊 Magpie）。
 */
const os = require('os');
const { execFile } = require('child_process');
const { normalizeModelList, SLOTS, detectIsFreeModel } = require('../../shared/model-classify.cjs');
const { stripKnownEndpointSuffix, applyGatewayHeaders } = require('../../shared/gateway-headers.cjs');
const cliBridge = require('./cli-subscription-bridge.cjs');
const cliImageGen = require('./cli-image-gen.cjs');
const acpRegistry = require('./acp-registry.cjs');
const acpClient = require('./acp-client.cjs');

function buildModelCandidateUrls(baseUrl) {
  const raw = String(baseUrl || '').trim();
  if (!raw) throw new Error('请先填写服务商 Base URL。');

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Base URL 格式不正确，请包含 http:// 或 https://。');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('只支持 http:// 或 https:// 协议的模型接口。');
  }

  const rawTrimmed = raw.replace(/\/+$/, '');
  if (/\/models$/i.test(rawTrimmed)) {
    return [rawTrimmed];
  }
  const clean = stripKnownEndpointSuffix(rawTrimmed) || rawTrimmed;
  if (/generativelanguage\.googleapis\.com/i.test(clean)) {
    const geminiBase = clean
      .replace(/\/v1beta\/openai\/?$/i, '')
      .replace(/\/openai\/?$/i, '')
      .replace(/\/+$/, '');
    if (/\/v1beta$/i.test(geminiBase)) {
      return [`${geminiBase}/models`, `${geminiBase}/openai/models`];
    }
    return [`${geminiBase}/v1beta/models`, `${geminiBase}/v1beta/openai/models`];
  }
  if (/\/v\d+(?:alpha\d*|beta\d*)?$/i.test(clean) || /\/api\/v\d+$/i.test(clean)) {
    return [`${clean}/models`];
  }
  return [`${clean}/v1/models`, `${clean}/models`];
}

function buildAuthAttempts(endpoint, cleanKey, customHeaders = '') {
  const isGemini = /generativelanguage\.googleapis\.com|\/v1beta(?:\/models)?$/i.test(endpoint);
  const isAnthropic = /api\.anthropic\.com/i.test(endpoint);
  const baseHeaders = applyGatewayHeaders({
    Accept: 'application/json',
    'User-Agent': 'ZaoWu-Studio/1.0 (Desktop; OpenAI-Compatible)',
  }, { baseUrl: endpoint, customHeaders });

  if (!cleanKey) {
    return [{ url: endpoint, headers: baseHeaders }];
  }

  const attempts = [];
  if (isGemini) {
    attempts.push({
      url: endpoint,
      headers: { ...baseHeaders, 'x-goog-api-key': cleanKey },
    });
    const sep = endpoint.includes('?') ? '&' : '?';
    attempts.push({
      url: `${endpoint}${sep}key=${encodeURIComponent(cleanKey)}`,
      headers: baseHeaders,
    });
  }

  if (isAnthropic) {
    attempts.push({
      url: endpoint,
      headers: {
        ...baseHeaders,
        'x-api-key': cleanKey,
        'anthropic-version': '2023-06-01',
      },
    });
  }

  attempts.push({
    url: endpoint,
    headers: {
      ...baseHeaders,
      Authorization: `Bearer ${cleanKey}`,
      ...(isAnthropic ? { 'x-api-key': cleanKey, 'anthropic-version': '2023-06-01' } : {}),
    },
  });

  return attempts;
}

function countModelsByKind(models = []) {
  const counts = { total: models.length, other: 0 };
  for (const slot of SLOTS) counts[slot] = 0;
  for (const m of models) {
    counts[m.kind] = (counts[m.kind] || 0) + 1;
  }
  return counts;
}

async function fetchOpencodeCliModels(binaryPath) {
  const spec = acpRegistry.resolveExecutableSpec(binaryPath, ['models']);
  if (!spec) return [];
  const cmd = spec.isCmd ? 'cmd.exe' : (spec.isPs1 ? 'powershell.exe' : spec.command);
  const args = spec.isCmd
    ? ['/d', '/s', '/c', `"${spec.command}" ${spec.args.join(' ')}`]
    : (spec.isPs1 ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', spec.command, ...spec.args] : spec.args);

  return new Promise((resolve) => {
    execFile(cmd, args, {
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
      cwd: os.tmpdir(),
      ...(spec.isCmd ? { windowsVerbatimArguments: true } : {}),
    }, (err, stdout) => {
      if (err || !stdout) {
        resolve([]);
        return;
      }
      const lines = String(stdout).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const ids = lines.filter((l) => /^[a-z0-9_.-]+\/[a-z0-9_.:\-/]+$/i.test(l));
      const normalized = normalizeModelList(ids.map((id) => ({
        id,
        owner: id.split('/')[0] || 'opencode',
        isFree: detectIsFreeModel(id),
      })));
      resolve(normalized || []);
    });
  });
}

async function fetchModels({ baseUrl, apiProtocol = 'auto', apiKey = '', customHeaders = '', timeoutMs = 20000, fetchImpl = globalThis.fetch }) {
  const rawBase = String(baseUrl || '').trim();
  if (/^web-session:\/\//i.test(rawBase) || apiProtocol === 'web_session') {
    return {
      ok: false,
      endpointUsed: rawBase,
      models: [],
      counts: {},
      error: '网页 Cookie 反代通道已移除，请改用官方 ACP 助手或填写正规 API Key。',
    };
  }
  if (/^cli:\/\//i.test(rawBase) || apiProtocol === 'cli_subscription') {
    const cliModels = cliBridge.getCliModels(baseUrl);
    return {
      ok: true,
      endpointUsed: String(baseUrl || 'cli://claude').trim() || 'cli://claude',
      models: cliModels,
      counts: countModelsByKind(cliModels),
      error: '',
    };
  }
  if (/^acp:\/\//i.test(rawBase) || apiProtocol === 'acp') {
    const pid = rawBase.replace(/^acp:\/\//i, '').trim() || 'opencode';
    return fetchAcpProviderModels({ provider: { id: pid, type: 'acp', baseUrl: rawBase } });
  }

  const urls = buildModelCandidateUrls(baseUrl);
  const cleanKey = apiKey ? String(apiKey).trim() : '';

  let lastError = '无法连接模型接口，请检查网络、代理或地址。';
  for (let i = 0; i < urls.length; i++) {
    const endpoint = urls[i];
    const attempts = buildAuthAttempts(endpoint, cleanKey, customHeaders);

    for (let a = 0; a < attempts.length; a++) {
      const { url, headers } = attempts[a];
      try {
        const res = await fetchImpl(url, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (res.status === 401 || res.status === 403) {
          const errMsg = `接口鉴权失败（HTTP ${res.status}），请检查 API Key 是否正确、已激活或有可用额度。`;
          if (a < attempts.length - 1) {
            lastError = errMsg;
            continue;
          }
          return { ok: false, endpointUsed: endpoint, models: [], counts: {}, error: errMsg };
        }
        if (res.status === 404) {
          lastError = `接口路径不存在（HTTP 404：${endpoint}）`;
          break;
        }
        if (!res.ok) {
          const snippet = await res.text().catch(() => '');
          lastError = `接口返回错误（HTTP ${res.status}）${snippet ? `：${snippet.slice(0, 120)}` : ''}`;
          continue;
        }

        const json = await res.json();
        const models = normalizeModelList(json);
        if (!models) {
          lastError = '接口返回的 JSON 缺少 data / models 数组，不符合模型列表规范。';
          continue;
        }

        return { ok: true, endpointUsed: endpoint, models, counts: countModelsByKind(models), error: '' };
      } catch (err) {
        if (err && err.name === 'TimeoutError') {
          lastError = `请求超时（>${Math.round(timeoutMs / 1000)} 秒），请检查网络或代理设置。`;
        } else {
          lastError = `连接失败：${err && err.message ? err.message : '未知网络错误'}`;
        }
      }
    }
  }

  return { ok: false, endpointUsed: urls[0], models: [], counts: {}, error: lastError };
}

/**
 * 为 ACP 服务商发现真实模型列表（优先原生 ACP session/new，OpenCode 同时支持 opencode models 加速并标注免费模型）。
 */
async function fetchAcpProviderModels({ provider = {}, userDataDir = '', customAcpAgents = [] } = {}) {
  const pid = String(provider.id || '').trim() || 'opencode';
  const detected = await acpRegistry.detectAllAcpRuntimes({
    userDataDir,
    customAcpAgents,
    skipVersionProbe: true,
  });
  const runtime = detected.find((d) => d.id === pid || d.acpAgentId === provider.acpAgentId);
  const binaryPath = provider.binaryPath || runtime?.binaryPath || '';
  const args = Array.isArray(provider.args) && provider.args.length > 0
    ? provider.args
    : (runtime?.args || (pid === 'opencode' ? ['acp'] : (pid === 'gemini' ? ['acp'] : [])));

  if (!binaryPath) {
    return {
      ok: false,
      endpointUsed: `acp://${pid}`,
      models: [],
      counts: {},
      installed: false,
      error: `尚未在本机检测到或下载「${provider.name || pid}」ACP 运行时。`,
    };
  }

  // OpenCode 可直接读取 `opencode models` 获得全量模型 + 免费标示
  if (pid === 'opencode') {
    const cliModels = await fetchOpencodeCliModels(binaryPath);
    if (cliModels.length > 0) {
      return {
        ok: true,
        endpointUsed: `acp://${pid}`,
        models: cliModels,
        counts: countModelsByKind(cliModels),
        installed: true,
        binaryPath,
        args,
        accountLabel: runtime?.accountLabel || 'OpenCode 本机可用',
        tierLabel: `${cliModels.filter((m) => m.isFree).length} 个免费模型可用`,
        error: '',
      };
    }
  }

  // 标准 ACP session/new 握手探测真实模型清单与思考能力
  if (runtime?.isNativeAcp !== false) {
    try {
      const probe = await acpClient.probeSessionCapabilities({
        binaryPath,
        args,
        timeoutMs: 25000,
      });
      if (Array.isArray(probe.models) && probe.models.length > 0) {
        const modelOpt = Array.isArray(probe.configOptions)
          ? probe.configOptions.find((c) => c && (c.category === 'model' || c.id === 'model'))
          : null;
        const defaultModelId = modelOpt?.currentValue || probe.models[0].id;
        const nativeImgModel = cliImageGen.NATIVE_CLI_IMAGE_MODELS[pid];
        const rawProbeList = probe.models.map((m) => ({
          id: m.id,
          name: m.name,
          owner: pid,
          isFree: detectIsFreeModel(m.id),
          ...(m.id === defaultModelId && probe.thoughtLevel ? { thoughtLevels: probe.thoughtLevel } : {}),
        }));
        if (nativeImgModel && !rawProbeList.some((m) => m.id === nativeImgModel.id)) {
          rawProbeList.push({ ...nativeImgModel });
        }
        const models = normalizeModelList(rawProbeList);
        return {
          ok: true,
          endpointUsed: `acp://${pid}`,
          models,
          counts: countModelsByKind(models),
          installed: true,
          binaryPath,
          args,
          defaultModelId,
          accountLabel: runtime?.accountLabel || probe.agentInfo?.name || pid,
          tierLabel: runtime?.tierLabel || '',
          thoughtLevel: probe.thoughtLevel || null,
          error: '',
        };
      }
    } catch (err) {
      // 若原生 CLI 非原生 ACP（例如尚未安装 claude-acp 包装器只装了 claude.exe），回退默认能力目录但注明状态
      const fallbackSpec = cliBridge.CLI_TOOL_SPECS.find((s) => s.id === pid || (pid === 'chatgpt' && s.id === 'codex'));
      if (fallbackSpec && !runtime?.isNativeAcp) {
        const models = normalizeModelList(fallbackSpec.defaultModels) || [];
        return {
          ok: true,
          endpointUsed: `acp://${pid}`,
          models,
          counts: countModelsByKind(models),
          installed: true,
          binaryPath,
          args,
          accountLabel: runtime?.accountLabel || '',
          tierLabel: runtime?.tierLabel || '',
          warning: err?.message || '',
          error: '',
        };
      }
      return {
        ok: false,
        endpointUsed: `acp://${pid}`,
        models: [],
        counts: {},
        installed: true,
        binaryPath,
        args,
        error: `ACP 握手探测失败：${err?.message || '未知错误'}`,
      };
    }
  }

  const fallbackSpec = cliBridge.CLI_TOOL_SPECS.find((s) => s.id === pid || (pid === 'chatgpt' && s.id === 'codex'));
  const models = fallbackSpec ? (normalizeModelList(fallbackSpec.defaultModels) || []) : [];
  return {
    ok: models.length > 0,
    endpointUsed: `acp://${pid}`,
    models,
    counts: countModelsByKind(models),
    installed: true,
    binaryPath,
    args,
    accountLabel: runtime?.accountLabel || '',
    tierLabel: runtime?.tierLabel || '',
    error: models.length > 0 ? '' : `未从「${pid}」探测到模型列表`,
  };
}

/**
 * 统一服务商模型拉取入口（兼容 ACP / API / Local）。
 */
async function fetchProviderModels({
  provider = {},
  apiKey = '',
  userDataDir = '',
  customAcpAgents = [],
  timeoutMs = 20000,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (provider?.type === 'acp' || /^acp:\/\//i.test(provider?.baseUrl || '') || provider?.apiProtocol === 'acp') {
    return fetchAcpProviderModels({ provider, userDataDir, customAcpAgents });
  }
  return fetchModels({
    baseUrl: provider.baseUrl,
    apiProtocol: provider.apiProtocol || 'auto',
    apiKey,
    customHeaders: provider.customHeaders || '',
    timeoutMs,
    fetchImpl,
  });
}

/**
 * 检测全部本地模型服务与本机 ACP 助手（受 localDetection.enabled 控制）。
 */
async function detectLocalServices({
  userDataDir = '',
  localDetection = { enabled: true, extraServerUrls: [], customAcpAgents: [] },
  fetchImpl = globalThis.fetch,
} = {}) {
  const enabled = localDetection?.enabled !== false;
  const acpRuntimes = await acpRegistry.detectAllAcpRuntimes({
    userDataDir,
    customAcpAgents: localDetection?.customAcpAgents || [],
  });
  const localServers = enabled
    ? await cliBridge.detectLocalProxySoftwares({
        fetchImpl,
        extraServerUrls: localDetection?.extraServerUrls || [],
      })
    : [];

  return {
    ok: true,
    enabled,
    acpRuntimes,
    localServers,
  };
}

/**
 * 创作槽位智能推荐：主大脑（优先强推理/免费高性价比）、备用大脑（限流自动兜底）、生图、视频。
 */
function recommendDualLlmSlots(models = []) {
  const llmModels = (Array.isArray(models) ? models : []).filter((m) => !m.kind || m.kind === 'llm');
  if (llmModels.length === 0) {
    return { llm: '', workerLlm: '', fallbackLlm: '', image: '', video: '', reason: '当前无文本模型可选' };
  }

  const brainMatchers = [
    /claude[-.]?(?:3-7|4|sonnet|opus)/i,
    /deepseek[-.]?(?:r1|v3\.2|v4|reasoner|chat)/i,
    /(?:gpt-5|gpt-4\.1(?!-mini|-nano)|gpt-4o(?!-mini)|o3|o4)/i,
    /gemini[-.]?(?:2\.5|3|4)[-.]?pro/i,
    /qwen.*(?:max|plus|coder)/i,
  ];
  const fallbackMatchers = [
    /(?:flash|mini|nano|haiku|lite|turbo|fast|v4\.1-flash|v3-flash)/i,
    /deepseek[-.]?v4\.1[-.]?flash/i,
    /gemini.*flash/i,
  ];

  let brain = '';
  for (const re of brainMatchers) {
    const hit = llmModels.find((m) => re.test(m.id));
    if (hit) { brain = hit.id; break; }
  }
  if (!brain) brain = llmModels[0].id;

  let fallback = '';
  for (const re of fallbackMatchers) {
    const hit = llmModels.find((m) => re.test(m.id) && m.id !== brain);
    if (hit) { fallback = hit.id; break; }
  }
  if (!fallback) {
    fallback = llmModels.find((m) => /flash|mini|haiku|lite|fast/i.test(m.id))?.id || brain;
  }

  const image = (models.find((m) => m.kind === 'image') || {}).id || '';
  const video = (models.find((m) => m.kind === 'video') || {}).id || '';
  return {
    llm: brain,
    workerLlm: fallback,
    fallbackLlm: fallback,
    image,
    video,
    reason: `已推荐：创作大脑「${brain}」+ 备用大脑「${fallback}」`,
  };
}

module.exports = {
  buildModelCandidateUrls,
  fetchModels,
  fetchAcpProviderModels,
  fetchProviderModels,
  fetchOpencodeCliModels,
  detectLocalServices,
  recommendDualLlmSlots,
};
