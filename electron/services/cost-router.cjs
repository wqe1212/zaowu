'use strict';
/**
 * 媒体生成成本路由与预算熔断器（cost-router.cjs）：
 * 1. 支持 draft | standard | hero 三档自动模型路由：
 *    - draft：提案草稿、批量预演、快速试拍，优先极速低价模型；
 *    - standard：日常分镜与常规出片，均衡成本与质量；
 *    - hero：审校通过后的精修镜、主视觉与终稿，自动升档旗舰模型。
 * 2. 提供项目级预算熔断检查，结合 usage-ledger.cjs 或调用方传入累计消耗，
 *    防止超额扣费。
 */

let usageLedger = null;
try {
  usageLedger = require('./usage-ledger.cjs');
} catch {
  usageLedger = null;
}

const TIERS = Object.freeze(['draft', 'standard', 'hero']);

const DEFAULT_TIER_PROFILES = Object.freeze({
  draft: {
    label: '草稿快跑',
    imageCostUsd: 0.015,
    videoCostPerSecUsd: 0.04,
    audioCostPerSecUsd: 0.002,
    lipSyncCostPerSecUsd: 0.03,
    defaultResolution: '720p',
    defaultQuality: 'standard',
    imageModelHints: ['flux-schnell', 'schnell', 'flash', 'turbo', 'lite', 'mini', 'z-image', 'sdxl'],
    videoModelHints: ['lite', 'flash', 'turbo', 'fast', '480p', '720p', 'mini'],
  },
  standard: {
    label: '标准均衡',
    imageCostUsd: 0.04,
    videoCostPerSecUsd: 0.12,
    audioCostPerSecUsd: 0.005,
    lipSyncCostPerSecUsd: 0.06,
    defaultResolution: '1080p',
    defaultQuality: 'standard',
    imageModelHints: ['seedream', 'wanx', 'qwen-image', 'gpt-image', 'imagen', 'flux-dev', 'flux-pro'],
    videoModelHints: ['wan2', 'seedance', 'kling', 'vidu', 'veo', 'runway'],
  },
  hero: {
    label: '旗舰精修',
    imageCostUsd: 0.10,
    videoCostPerSecUsd: 0.28,
    audioCostPerSecUsd: 0.012,
    lipSyncCostPerSecUsd: 0.12,
    defaultResolution: '1080p',
    defaultQuality: 'hd',
    imageModelHints: ['pro', 'ultra', 'max', 'hq', 'hd', '4k', 'gpt-image-1', 'imagen-3', 'seedream-3', 'flux-1.1-pro'],
    videoModelHints: ['pro', 'master', 'ultra', 'max', '1080p', 'veo-3', 'sora', 'kling-v2', 'wan2.5', 'wan2.2-plus'],
  },
});

/**
 * 标准化档位：
 * - 若显式传入 draft / standard / hero（或常见别名）直接使用；
 * - 若 reviewApproved === true 或 isHeroShot === true，自动升档为 hero；
 * - 若 isDraft === true 或 stage === 'proposal' / 'preview'，自动降档为 draft；
 * - 否则默认 standard。
 */
function resolveTier(input = {}) {
  if (typeof input === 'string') {
    const raw = input.trim().toLowerCase();
    if (raw === 'draft' || raw === 'fast' || raw === 'low' || raw === 'cheap' || raw === 'preview') return 'draft';
    if (raw === 'hero' || raw === 'final' || raw === 'flagship' || raw === 'ultra' || raw === 'pro' || raw === 'high') return 'hero';
    return 'standard';
  }
  const obj = input && typeof input === 'object' ? input : {};
  const explicit = String(obj.tier || obj.qualityTier || '').trim().toLowerCase();
  if (explicit) {
    if (['draft', 'fast', 'low', 'cheap', 'preview'].includes(explicit)) return 'draft';
    if (['hero', 'final', 'flagship', 'ultra', 'pro', 'high'].includes(explicit)) return 'hero';
    if (['standard', 'normal', 'balanced', 'medium', 'default'].includes(explicit)) return 'standard';
  }
  if (obj.reviewApproved === true || obj.isHeroShot === true || obj.stage === 'hero' || obj.stage === 'final_polish') {
    return 'hero';
  }
  if (obj.isDraft === true || obj.stage === 'proposal' || obj.stage === 'draft' || obj.stage === 'preview') {
    return 'draft';
  }
  return 'standard';
}

function estimateModelMultiplier(modelId = '') {
  const m = String(modelId || '').toLowerCase();
  if (!m) return 1.0;
  if (/ultra|master|sora|veo-3|4k/.test(m)) return 1.6;
  if (/pro|max|hd|hq|plus/.test(m)) return 1.25;
  if (/schnell|flash|turbo|lite|mini|fast/.test(m)) return 0.45;
  return 1.0;
}

/**
 * 估算单次媒体调用成本（美元）。
 */
function estimateMediaCost({
  kind = 'image',
  tier = 'standard',
  model = '',
  count = 1,
  durationSec = 5,
  resolution = '',
} = {}) {
  const safeTier = resolveTier(tier);
  const profile = DEFAULT_TIER_PROFILES[safeTier] || DEFAULT_TIER_PROFILES.standard;
  const k = String(kind || 'image').trim().toLowerCase();
  const n = Math.max(1, Number(count) || 1);
  const dur = Math.max(0.5, Number(durationSec) || 5);
  const mult = estimateModelMultiplier(model);
  const resMult = /4k|2160/i.test(String(resolution || '')) ? 1.8 : (/2k|1440/i.test(String(resolution || '')) ? 1.3 : (/480/i.test(String(resolution || '')) ? 0.7 : 1.0));

  let base = 0;
  if (k === 'image') {
    base = profile.imageCostUsd * n * mult * resMult;
  } else if (k === 'video') {
    base = profile.videoCostPerSecUsd * dur * n * mult * resMult;
  } else if (k === 'audio' || k === 'tts') {
    base = profile.audioCostPerSecUsd * dur * n * mult;
  } else if (k === 'lipsync' || k === 'lip_sync') {
    base = profile.lipSyncCostPerSecUsd * dur * n * mult;
  } else {
    base = 0.01 * n;
  }
  return Number(base.toFixed(4));
}

function pickModelFromCandidates(candidates = [], hints = [], fallback = '') {
  const list = [...new Set((Array.isArray(candidates) ? candidates : []).map((m) => String(m || '').trim()).filter(Boolean))];
  if (list.length === 0) return String(fallback || '').trim();
  for (const hint of hints) {
    const h = String(hint || '').toLowerCase();
    const matched = list.find((m) => m.toLowerCase().includes(h));
    if (matched) return matched;
  }
  return list[0];
}

/**
 * 按档位选择最合适的模型：
 * 优先使用 providerConfig.tierModels[tier][kind]；
 * 其次从 candidateModels 按关键词启发式匹配；
 * 否则回退到当前默认模型。
 */
function selectModelForTier({
  kind = 'image',
  tier = 'standard',
  providerConfig = {},
  explicitModel = '',
  candidateModels = [],
  reviewApproved = false,
} = {}) {
  const cfg = providerConfig && typeof providerConfig === 'object' ? providerConfig : {};
  const effTier = resolveTier({ tier, reviewApproved });
  const profile = DEFAULT_TIER_PROFILES[effTier] || DEFAULT_TIER_PROFILES.standard;
  const k = String(kind || 'image').trim().toLowerCase();

  // 显式指定模型且未触发强制档位表覆盖时直接尊重调用方
  const cleanExplicit = String(explicitModel || '').trim();
  const tierTable = cfg.tierModels && typeof cfg.tierModels === 'object' ? cfg.tierModels : {};
  const mappedTierModel = tierTable[effTier] && typeof tierTable[effTier] === 'object'
    ? String(tierTable[effTier][k] || tierTable[effTier][`${k}Model`] || '').trim()
    : '';
  if (mappedTierModel) {
    return { model: mappedTierModel, tier: effTier, source: 'tier_table', resolution: profile.defaultResolution };
  }

  // 支持 providerConfig 上的快捷字段：draftImageModel / heroVideoModel 等
  const prefix = effTier === 'draft' ? 'draft' : (effTier === 'hero' ? 'hero' : 'standard');
  const capKind = k === 'video' ? 'Video' : (k === 'audio' ? 'Audio' : (k === 'lipsync' ? 'LipSync' : 'Image'));
  const shortcutModel = String(cfg[`${prefix}${capKind}Model`] || '').trim();
  if (shortcutModel) {
    return { model: shortcutModel, tier: effTier, source: 'provider_shortcut', resolution: profile.defaultResolution };
  }

  const defaultModel = k === 'video'
    ? String(cfg.videoModel || cleanExplicit || '').trim()
    : (k === 'lipsync' ? String(cfg.lipSyncModel || cfg.videoModel || cleanExplicit || '').trim() : String(cfg.imageModel || cleanExplicit || '').trim());

  const pool = [
    ...(Array.isArray(candidateModels) ? candidateModels : []),
    ...(Array.isArray(cfg[`${k}Models`]) ? cfg[`${k}Models`] : []),
    ...(cleanExplicit ? [cleanExplicit] : []),
    ...(defaultModel ? [defaultModel] : []),
  ];

  // 如果存在多候选模型则按档位提示挑选；仅单个模型时保持兼容
  const uniquePool = [...new Set(pool.map((m) => String(m || '').trim()).filter(Boolean))];
  if (uniquePool.length > 1 && !cleanExplicit) {
    const hints = k === 'video' ? profile.videoModelHints : profile.imageModelHints;
    const picked = pickModelFromCandidates(uniquePool, hints, defaultModel);
    return { model: picked, tier: effTier, source: 'heuristic_pool', resolution: profile.defaultResolution };
  }

  return {
    model: cleanExplicit || defaultModel,
    tier: effTier,
    source: cleanExplicit ? 'explicit' : 'default',
    resolution: profile.defaultResolution,
  };
}

function readSpentUsdFromLedger(userDataDir = '', providerId = '') {
  if (!usageLedger || !userDataDir || typeof usageLedger.getUsageSummary !== 'function') return 0;
  try {
    const summary = usageLedger.getUsageSummary(userDataDir, providerId ? { providerId } : {});
    const total = summary?.total || summary;
    if (Number.isFinite(Number(total?.costUsd))) return Number(total.costUsd);
    // 兼容旧账本未持久化 costUsd 时按数量粗略估算
    const imgs = Number(total?.imageCount) || 0;
    const vSecs = Number(total?.videoSeconds) || 0;
    return Number((imgs * DEFAULT_TIER_PROFILES.standard.imageCostUsd + vSecs * DEFAULT_TIER_PROFILES.standard.videoCostPerSecUsd).toFixed(4));
  } catch {
    return 0;
  }
}

/**
 * 项目级预算熔断检查。
 * 返回 { allowed, reason, budgetCapUsd, spentUsd, estimatedCostUsd, projectedUsd, remainingUsd }
 */
function checkBudgetCircuitBreaker({
  budgetCapUsd = 0,
  spentUsd = undefined,
  estimatedCostUsd = 0,
  userDataDir = '',
  providerId = '',
  strict = true,
} = {}) {
  const cap = Number(budgetCapUsd);
  const est = Math.max(0, Number(estimatedCostUsd) || 0);
  if (!Number.isFinite(cap) || cap <= 0) {
    return {
      allowed: true,
      tripped: false,
      reason: '未设置预算上限',
      budgetCapUsd: 0,
      spentUsd: Number.isFinite(Number(spentUsd)) ? Number(spentUsd) : readSpentUsdFromLedger(userDataDir, providerId),
      estimatedCostUsd: est,
      projectedUsd: est,
      remainingUsd: null,
    };
  }
  const currentSpent = Number.isFinite(Number(spentUsd))
    ? Math.max(0, Number(spentUsd))
    : readSpentUsdFromLedger(userDataDir, providerId);
  const projected = Number((currentSpent + est).toFixed(4));
  const remaining = Number(Math.max(0, cap - currentSpent).toFixed(4));
  const exceeded = projected > cap + 1e-6;
  if (exceeded && strict) {
    return {
      allowed: false,
      tripped: true,
      code: 'BUDGET_EXCEEDED',
      reason: `项目预算熔断：当前已消耗 $${currentSpent.toFixed(4)}，本次预估 $${est.toFixed(4)}，预计总额 $${projected.toFixed(4)} 超过上限 $${cap.toFixed(4)}。`,
      budgetCapUsd: cap,
      spentUsd: currentSpent,
      estimatedCostUsd: est,
      projectedUsd: projected,
      remainingUsd: remaining,
    };
  }
  return {
    allowed: true,
    tripped: exceeded,
    reason: exceeded ? '超出预算但处于非严格告警模式' : '预算充足',
    budgetCapUsd: cap,
    spentUsd: currentSpent,
    estimatedCostUsd: est,
    projectedUsd: projected,
    remainingUsd: remaining,
  };
}

/**
 * 统一媒体路由入口：组合档位判定 + 模型选择 + 成本估算 + 预算熔断。
 */
function routeMediaRequest({
  kind = 'image',
  tier = '',
  reviewApproved = false,
  isDraft = false,
  stage = '',
  explicitModel = '',
  providerConfig = {},
  candidateModels = [],
  count = 1,
  durationSec = 5,
  resolution = '',
  budgetCapUsd = 0,
  spentUsd = undefined,
  userDataDir = '',
  providerId = '',
  autoDowngradeOnTightBudget = true,
} = {}) {
  const initialTier = resolveTier({ tier, reviewApproved, isDraft, stage });
  let selected = selectModelForTier({
    kind,
    tier: initialTier,
    providerConfig,
    explicitModel,
    candidateModels,
    reviewApproved,
  });
  let effResolution = String(resolution || '').trim() || selected.resolution;
  let estimatedCostUsd = estimateMediaCost({
    kind,
    tier: selected.tier,
    model: selected.model,
    count,
    durationSec,
    resolution: effResolution,
  });

  let budget = checkBudgetCircuitBreaker({
    budgetCapUsd,
    spentUsd,
    estimatedCostUsd,
    userDataDir,
    providerId,
  });

  let downgraded = false;
  if (!budget.allowed && autoDowngradeOnTightBudget && selected.tier !== 'draft') {
    const draftSelected = selectModelForTier({
      kind,
      tier: 'draft',
      providerConfig,
      explicitModel: '',
      candidateModels,
      reviewApproved: false,
    });
    const draftCost = estimateMediaCost({
      kind,
      tier: 'draft',
      model: draftSelected.model,
      count,
      durationSec,
      resolution: draftSelected.resolution,
    });
    const draftBudget = checkBudgetCircuitBreaker({
      budgetCapUsd,
      spentUsd,
      estimatedCostUsd: draftCost,
      userDataDir,
      providerId,
    });
    if (draftBudget.allowed) {
      selected = draftSelected;
      effResolution = draftSelected.resolution;
      estimatedCostUsd = draftCost;
      budget = draftBudget;
      downgraded = true;
    }
  }

  return {
    ok: budget.allowed,
    kind,
    tier: selected.tier,
    tierLabel: DEFAULT_TIER_PROFILES[selected.tier]?.label || selected.tier,
    model: selected.model,
    modelSource: selected.source,
    resolution: effResolution,
    estimatedCostUsd,
    downgraded,
    budget,
  };
}

module.exports = {
  TIERS,
  DEFAULT_TIER_PROFILES,
  resolveTier,
  estimateMediaCost,
  selectModelForTier,
  checkBudgetCircuitBreaker,
  routeMediaRequest,
};
