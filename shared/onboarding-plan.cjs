'use strict';
/**
 * 首启 3 步开箱向导的纯逻辑状态机（不依赖 Electron / DOM，便于单测）。
 * 第 1 步探测本机 Ollama 与已配置 Key，第 2 步一键载入通用模板，第 3 步一键跑通并导出交付包。
 */

const ONBOARDING_STEPS = [
  { id: 'probe', index: 1, title: '环境探测', subtitle: '只查本机 Ollama 与已保存的 Key，不发外网请求' },
  { id: 'load-template', index: 2, title: '一键载入', subtitle: '载入通用的 30 秒三幕情绪短片模板' },
  { id: 'first-run', index: 3, title: '一键跑通', subtitle: '运行、审校并导出「我的第一支片」交付包' },
];

const DEFAULT_TEMPLATE_FILE = 'emotion-short-30s.sop.json';
const DEFAULT_TEMPLATE_ID = 'emotion-short-30s';
const OLLAMA_PROBE_URL = 'http://127.0.0.1:11434/api/tags';
const OLLAMA_TIMEOUT_MS = 3000;

function createOnboardingState(overrides = {}) {
  return {
    step: 1,
    maxStepReached: 1,
    skipped: false,
    probe: { status: 'idle', data: null, error: '' },
    template: { status: 'idle', filePath: '', error: '' },
    run: { status: 'idle', startedAt: 0, error: '' },
    delivery: { status: 'idle', result: null, error: '' },
    ...overrides,
  };
}

function clampStep(step) {
  const n = Number(step);
  if (!Number.isFinite(n)) return 1;
  return Math.max(1, Math.min(ONBOARDING_STEPS.length, Math.round(n)));
}

function goToStep(state, step) {
  const next = clampStep(step);
  return {
    ...state,
    step: next,
    maxStepReached: Math.max(Number(state?.maxStepReached) || 1, next),
  };
}

function nextStep(state) {
  return goToStep(state, (Number(state?.step) || 1) + 1);
}

function prevStep(state) {
  return goToStep(state, (Number(state?.step) || 1) - 1);
}

/**
 * 探测结果 -> 最低成本路线。无论哪种情况都给出可执行路径，绝不返回“无路可走”。
 */
function decideRoute({ ollamaOnline = false, ollamaModels = [], hasProviderKey = false, providerName = '' } = {}) {
  const models = Array.isArray(ollamaModels) ? ollamaModels.filter(Boolean) : [];
  // 服务在线不等于能跑：Ollama 必须至少 pull 到一个模型，才允许推荐本机路线。
  const ollamaReady = Boolean(ollamaOnline) && models.length > 0;
  const options = [
    {
      id: 'ollama',
      title: '本机 Ollama（0 API 费用）',
      available: ollamaReady,
      detail: ollamaOnline
        ? (models.length ? `已检测到 ${models.length} 个本机模型` : '服务已启动，但还没有 pull 模型')
        : '未检测到 127.0.0.1:11434，可按下方命令安装后重试',
      command: 'ollama pull qwen2.5:7b',
    },
    {
      id: 'byok',
      title: '填写最便宜的 BYOK Key',
      available: Boolean(hasProviderKey),
      detail: hasProviderKey
        ? `已配置${providerName ? `「${providerName}」` : ''}的 Key`
        : '适合不想装本机模型：用 DeepSeek 等低价文本模型，按量付费',
      action: '打开模型中心',
    },
  ];
  let route = 'choose';
  if (ollamaReady) route = 'ollama';
  else if (hasProviderKey) route = 'byok';
  return {
    route,
    ready: route !== 'choose',
    options,
    headline: route === 'ollama'
      ? '可以直接开跑：本机 Ollama 已就绪'
      : route === 'byok'
        ? '可以直接开跑：已配置 BYOK Key'
        : ollamaOnline
          ? '检测到 Ollama 服务，但还没有可用模型：先 pull 一个模型，或配置 BYOK Key'
          : '还没有可用模型：先安装本机 Ollama，或配置 BYOK Key',
  };
}

/**
 * 首启第 3 步开跑前的红绿灯：FFmpeg 与真实文本模型是硬门槛，配音缺失不阻塞但要走本机语音。
 * ffmpegOk 传 null 表示尚未完成检测，此时不拦人，只显示“检测中”。
 */
function assessFirstRunReadiness({ ffmpegOk = null, llmConfigured = false, ttsConfigured = false } = {}) {
  const checks = [
    { id: 'ffmpeg', status: ffmpegOk === null ? 'unknown' : (ffmpegOk ? 'ok' : 'fail'), blocking: true },
    { id: 'llm', status: llmConfigured ? 'ok' : 'fail', blocking: true },
    { id: 'tts', status: ttsConfigured ? 'ok' : 'warn', blocking: false },
  ];
  const blockingMissing = checks.filter((c) => c.blocking && c.status === 'fail').map((c) => c.id);
  const unknown = checks.some((c) => c.status === 'unknown');
  return {
    checks,
    canRunReal: !unknown && blockingMissing.length === 0,
    unknown,
    blockingMissing,
    localTtsOnly: !ttsConfigured,
  };
}

/** 从主进程探测结果生成向导第 1 步的展示数据。 */
function summarizeProbe(data = {}) {
  const ollama = data.ollama || {};
  const providers = data.providers || {};
  const route = decideRoute({
    ollamaOnline: Boolean(ollama.online),
    ollamaModels: ollama.models || [],
    hasProviderKey: Boolean(providers.hasKey),
    providerName: providers.activeName || '',
  });
  return {
    ollama: {
      online: Boolean(ollama.online),
      models: Array.isArray(ollama.models) ? ollama.models.slice(0, 8) : [],
      modelCount: Array.isArray(ollama.models) ? ollama.models.length : 0,
      elapsedMs: Number(ollama.elapsedMs) || 0,
      error: ollama.error || '',
    },
    providers: {
      hasKey: Boolean(providers.hasKey),
      count: Number(providers.count) || 0,
      activeName: providers.activeName || '',
    },
    route,
  };
}

function findTemplateItem(items, fileName = DEFAULT_TEMPLATE_FILE, id = DEFAULT_TEMPLATE_ID) {
  const list = Array.isArray(items) ? items : [];
  return list.find((item) => item && item.fileName === fileName)
    || list.find((item) => item && item.sop?.meta?.id === id)
    || null;
}

function isTemplateLoaded(activeSop, activePath) {
  return Boolean(
    activeSop?.meta?.id === DEFAULT_TEMPLATE_ID
    || (activePath && String(activePath).toLowerCase().includes(DEFAULT_TEMPLATE_ID)),
  );
}

function deriveRunPhase(runState) {
  const status = String(runState?.status || 'idle');
  if (status === 'waiting_review' || runState?.reviewPending) return 'waiting_review';
  if (status === 'running') return 'running';
  if (status === 'completed') return 'completed';
  if (status === 'error' || status === 'failed') return 'error';
  if (status === 'cancelled') return 'cancelled';
  return 'idle';
}

/** 汇总运行进度，供第 3 步展示。 */
function summarizeRun(runState) {
  const phase = deriveRunPhase(runState);
  const states = runState?.nodeStates && typeof runState.nodeStates === 'object' ? runState.nodeStates : {};
  const ids = Object.keys(states);
  const done = ids.filter((id) => ['completed', 'skipped'].includes(states[id])).length;
  const failed = ids.filter((id) => states[id] === 'error').length;
  return {
    phase,
    total: ids.length,
    done,
    failed,
    percent: ids.length ? Math.round((done / ids.length) * 100) : 0,
    failedNodeId: runState?.failedNodeId || '',
    error: runState?.error || '',
    reviewPending: runState?.reviewPending || null,
  };
}

/** 从 runState.nodeOutputs 找出可放进交付包的真实产物，跳过占位标记与不存在的字段。 */
function collectRunArtifacts(runState) {
  const outputs = runState?.nodeOutputs && typeof runState.nodeOutputs === 'object' ? runState.nodeOutputs : {};
  const found = [];
  const push = (value, name) => {
    if (!value || typeof value !== 'string') return;
    if (!/\.(mp4|webm|mov|png|jpe?g|webp|wav|mp3|vtt|srt)$/i.test(value)) return;
    if (!found.some((x) => x.path === value)) found.push({ path: value, name: name || '' });
  };
  for (const output of Object.values(outputs)) {
    if (!output || typeof output !== 'object') continue;
    push(output.mp4Path, '');
    push(output.vttPath, '');
    push(output.callSheetPath, '');
    if (Array.isArray(output.voiceTracks)) {
      output.voiceTracks.forEach((track) => push(track?.path || track?.audioPath, ''));
    }
    if (Array.isArray(output.shots)) {
      output.shots.forEach((shot) => {
        push(shot?.videoPath, '');
        push(shot?.imagePath || shot?.image, '');
      });
    }
    if (Array.isArray(output.shotAssets)) {
      output.shotAssets.forEach((asset) => push(asset?.path || asset?.imagePath, ''));
    }
    if (Array.isArray(output.visualFrames)) {
      output.visualFrames.forEach((frame) => push(frame?.path || frame?.filePath, ''));
    }
  }
  return found;
}

module.exports = {
  ONBOARDING_STEPS,
  DEFAULT_TEMPLATE_FILE,
  DEFAULT_TEMPLATE_ID,
  OLLAMA_PROBE_URL,
  OLLAMA_TIMEOUT_MS,
  createOnboardingState,
  goToStep,
  nextStep,
  prevStep,
  decideRoute,
  assessFirstRunReadiness,
  summarizeProbe,
  findTemplateItem,
  isTemplateLoaded,
  deriveRunPhase,
  summarizeRun,
  collectRunArtifacts,
};
