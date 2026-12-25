'use strict';
/**
 * 模型真实能力与思考程度探测服务：
 * - 绝不造假数据：ACP 模型真实调用 session/new + session/set_config_option 提取 category === 'thought_level'
 * - API 模型按官方接口能力映射（OpenAI reasoning_effort / Anthropic thinking / Gemini thinkingConfig），
 *   并在遇到 400 不支持参数时记录为不支持。
 */
const os = require('os');
const acpClient = require('./acp-client.cjs');
const acpRegistry = require('./acp-registry.cjs');

function detectApiThinkingSpec(providerId = '', modelId = '') {
  const m = String(modelId || '').toLowerCase();
  const p = String(providerId || '').toLowerCase();
  if (!m) return null;

  // 排除生图 / 视频 / 语音 / 向量模型
  if (/(image|dall-e|flux|seedream|seedance|kling|sora|veo|tts|whisper|embed)/i.test(m)) {
    return null;
  }

  // DeepSeek Reasoner 固定深度思考，不开放调档
  if (/deepseek[-_.]?(?:r1|reasoner)/i.test(m) && !/v4\.1[-_.]?flash/i.test(m)) {
    return {
      supported: false,
      fixedReasoning: true,
      source: 'api_spec',
      configId: '',
      currentValue: '',
      options: [],
      note: '该模型默认启用深度思考，无需手动切换档位',
    };
  }

  // OpenAI 推理系列（o1 / o3 / o4 / gpt-5 / gpt-6）
  if (/(?:^|\/)(?:o1|o3|o4|gpt-5|gpt-6)(?:[-.]|$)/i.test(m) || (p === 'openai' && /^o[134]/i.test(m))) {
    return {
      supported: true,
      source: 'api_spec',
      paramStyle: 'openai_reasoning_effort',
      configId: 'reasoning_effort',
      name: '推理强度',
      currentValue: 'medium',
      options: [
        { value: 'low', label: 'Low', description: '轻量推理，响应更快' },
        { value: 'medium', label: 'Medium', description: '均衡推理强度' },
        { value: 'high', label: 'High', description: '深度推理，适合复杂编排' },
      ],
    };
  }

  // Anthropic Claude 3.7 / 4 / 4.5 / 5 扩展思考
  if (/claude[-.]?(?:3[-.]?7|4|4[-.]?[0-9]|5|opus[-.]?4|sonnet[-.]?4)/i.test(m) && !/haiku[-.]?3[-.]?5/i.test(m)) {
    return {
      supported: true,
      source: 'api_spec',
      paramStyle: 'anthropic_thinking',
      configId: 'thinking',
      name: '扩展思考',
      currentValue: 'off',
      options: [
        { value: 'off', label: 'Off', description: '关闭扩展思考，直出回答' },
        { value: 'low', label: 'Low', description: '轻量思考预算 (2K tokens)' },
        { value: 'medium', label: 'Medium', description: '均衡思考预算 (8K tokens)' },
        { value: 'high', label: 'High', description: '深度思考预算 (16K tokens)' },
      ],
    };
  }

  // Google Gemini 2.5 / 3 / 4 Thinking
  if (/gemini[-.]?(?:2\.5|3|4)/i.test(m)) {
    return {
      supported: true,
      source: 'api_spec',
      paramStyle: 'gemini_thinking',
      configId: 'thinkingConfig',
      name: '思考预算',
      currentValue: 'medium',
      options: [
        { value: 'low', label: 'Low', description: '轻量思考预算' },
        { value: 'medium', label: 'Medium', description: '均衡思考预算' },
        { value: 'high', label: 'High', description: '深度思考预算' },
      ],
    };
  }

  return null;
}

/**
 * 探测指定服务商 + 模型的真实思考程度支持情况。
 */
async function probeModelCapabilities({
  provider = {},
  modelId = '',
  userDataDir = '',
  forceRefresh = false,
  cwd = os.tmpdir(),
} = {}) {
  const cleanModel = String(modelId || '').trim();
  if (!cleanModel) {
    return { ok: true, supported: false, source: 'none', configId: '', currentValue: '', options: [] };
  }

  const cached = provider?.thoughtCache?.[cleanModel];
  if (!forceRefresh && cached && typeof cached === 'object') {
    const ageMs = cached.updatedAt ? (Date.now() - new Date(cached.updatedAt).getTime()) : Infinity;
    if (cached.unsupportedReason === 'api_400' || ageMs < 6 * 3600 * 1000) {
      return { ok: true, fromCache: true, ...cached };
    }
  }

  // 1. ACP 服务商：启动对应 ACP 进程真实握手并切换模型读取 configOptions
  if (provider?.type === 'acp' || /^acp:\/\//i.test(provider?.baseUrl || '')) {
    let binaryPath = provider.binaryPath || '';
    let args = Array.isArray(provider.args) ? provider.args : [];

    if (!binaryPath) {
      const detected = await acpRegistry.detectAllAcpRuntimes({ userDataDir, skipVersionProbe: true });
      const hit = detected.find((d) => d.id === provider.id || d.acpAgentId === provider.acpAgentId);
      if (hit && hit.installed) {
        binaryPath = hit.binaryPath;
        args = hit.args || [];
      }
    }

    if (!binaryPath) {
      return {
        ok: false,
        supported: false,
        source: 'acp',
        configId: '',
        currentValue: '',
        options: [],
        error: `未安装 ${provider.name || provider.id} 运行时，无法探测模型能力`,
      };
    }

    try {
      const probe = await acpClient.probeSessionCapabilities({
        binaryPath,
        args,
        cwd,
        modelId: cleanModel,
      });
      const tl = probe.thoughtLevel || {
        supported: false,
        source: 'acp',
        configId: '',
        currentValue: '',
        options: [],
      };
      return {
        ok: true,
        ...tl,
        agentInfo: probe.agentInfo || null,
        updatedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        ok: false,
        supported: false,
        source: 'acp',
        configId: '',
        currentValue: '',
        options: [],
        error: err?.message || 'ACP 探测模型能力失败',
      };
    }
  }

  // 2. API / Local 服务商：按官方规范矩阵真实判定
  const spec = detectApiThinkingSpec(provider?.id, cleanModel);
  if (!spec) {
    return {
      ok: true,
      supported: false,
      source: 'api_spec',
      configId: '',
      currentValue: '',
      options: [],
      updatedAt: new Date().toISOString(),
    };
  }
  return {
    ok: true,
    ...spec,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * 为 API 请求构造真实官方思考程度参数（若模型不支持或未选定则返回 null）。
 */
function buildApiThinkingParams({ protocol = 'openai_chat', providerId = '', modelId = '', thoughtLevel = '' } = {}) {
  const level = String(thoughtLevel || '').trim().toLowerCase();
  if (!level || level === 'default') return null;

  const spec = detectApiThinkingSpec(providerId, modelId);
  if (!spec || !spec.supported) return null;

  if (protocol === 'openai_chat' || protocol === 'openai_responses') {
    if (level === 'off') return null;
    const mapped = level === 'max' || level === 'extra' ? 'high' : (['low', 'medium', 'high'].includes(level) ? level : 'medium');
    if (protocol === 'openai_responses') {
      return { reasoning: { effort: mapped, summary: 'auto' } };
    }
    return { reasoning_effort: mapped };
  }

  if (protocol === 'anthropic_messages') {
    if (level === 'off') return null;
    const budgetMap = { low: 2048, medium: 8192, high: 16384, max: 32768 };
    const budget = budgetMap[level] || 8192;
    return {
      thinking: {
        type: 'enabled',
        budget_tokens: budget,
      },
    };
  }

  if (protocol === 'gemini_native') {
    if (level === 'off') {
      return { thinkingConfig: { thinkingBudget: 0 } };
    }
    const budgetMap = { low: 1024, medium: 8192, high: 24576, max: 32768 };
    return {
      thinkingConfig: {
        thinkingBudget: budgetMap[level] || 8192,
      },
    };
  }

  return null;
}

module.exports = {
  detectApiThinkingSpec,
  probeModelCapabilities,
  buildApiThinkingParams,
};
