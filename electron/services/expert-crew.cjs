'use strict';
/**
 * 造物多专家分角色协作运行时（Expert Crew Runtime）：
 * 内置 5 大专业角色并行拆解与产出多方案，供 Gate1 决策卡片进行并排对比选型：
 * - creative_director（创意总监）
 * - data_analyst（投放数据分析师）
 * - design_lead（视觉设计专家）
 * - video_producer（制片剪辑专家）
 * - qa_compliance（质检合规专家）
 */
const crypto = require('crypto');

const EXPERT_ROLES = Object.freeze([
  {
    id: 'creative_director',
    name: '创意总监',
    domain: '创意叙事与爆款钩子',
    responsibilities: [
      '拆解核心卖点与目标受众情绪痛点',
      '产出 3 秒黄金钩子、故事弧线与多方向脚本提案',
      '把关品牌调性与差异化记忆点',
    ],
    defaultTier: 'standard',
    systemPrompt: '你是造物工作室的创意总监。请围绕用户需求与数据线索，输出具备强钩子、清晰受众定位和可执行分镜结构的中文创意提案（严格返回 JSON）。',
  },
  {
    id: 'data_analyst',
    name: '投放数据分析师',
    domain: '投放指标归因与转化预测',
    responsibilities: [
      '解析 CSV/投放数据中的 CTR、完播率、ROI 与掉点分布',
      '输出基于历史数据的钩子方向权重与预估表现区间',
      '提出 A/B 实验变量与可量化复盘口径',
    ],
    defaultTier: 'draft',
    systemPrompt: '你是造物工作室的投放数据分析师。请基于真实统计数据做归因分析，避免编造未提供的数据指标，给出可验证的实验假设与预估区间（严格返回 JSON）。',
  },
  {
    id: 'design_lead',
    name: '视觉设计专家',
    domain: 'DESIGN.md 品牌视觉与画面定调',
    responsibilities: [
      '制定色彩体系、字体层级、版式构图与视觉 Token',
      '对齐产品图/角色资产与交互营销页/视频的视觉一致性',
      '给出分镜景别、灯光氛围与参考构图建议',
    ],
    defaultTier: 'standard',
    systemPrompt: '你是造物工作室的视觉设计专家。请制定可落地的品牌视觉 Token、色彩与排版定调方案，并确保视频分镜与设计产物风格一致（严格返回 JSON）。',
  },
  {
    id: 'video_producer',
    name: '制片剪辑专家',
    domain: '分镜制片、配音节奏与合成交付',
    responsibilities: [
      '规划镜头时长、节奏卡点、转场与音效/BGM 闪避策略',
      '评估草稿/标准/旗舰三档算力成本与出片耗时',
      '保障剪映草稿/FCPXML/增量秒级合成可执行性',
    ],
    defaultTier: 'standard',
    systemPrompt: '你是造物工作室的制片剪辑专家。请输出具体的镜头时长、配音语速、BGM 闪避、算力档位选择与耗时成本估算（严格返回 JSON）。',
  },
  {
    id: 'qa_compliance',
    name: '质检合规专家',
    domain: '广告法合规与 VLM 画面质检门禁',
    responsibilities: [
      '预先排查极限词、医疗/金融夸大承诺与版权风险',
      '设定 VLM 抽帧质检阈值与异常镜头重抽规则',
      '确认 AI 生成标识/双水印与签名交付清单完整性',
    ],
    defaultTier: 'draft',
    systemPrompt: '你是造物工作室的质检合规专家。请检查潜在广告法违禁词、事实依据缺失风险与画面质检门禁，给出可执行规避方案（严格返回 JSON）。',
  },
]);

const ROLE_MAP = new Map(EXPERT_ROLES.map((r) => [r.id, r]));

function listExperts() {
  return EXPERT_ROLES.map((r) => ({ ...r, responsibilities: [...r.responsibilities] }));
}

function getExpert(roleId) {
  const hit = ROLE_MAP.get(String(roleId || '').trim());
  return hit ? { ...hit, responsibilities: [...hit.responsibilities] } : null;
}

function tryParseJson(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  const text = String(raw).trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced ? fenced[1].trim() : text;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1));
      } catch { /* ignore */ }
    }
    return null;
  }
}

function buildLocalStructuredOutput(role, brief, context = {}) {
  const cleanBrief = String(brief || '商业短视频创作任务').trim();
  const brand = String(context.brand || context.brandName || '品牌').trim();
  const aspect = String(context.aspectRatio || '9:16').trim();
  const durationSec = Math.max(15, Number(context.durationSec) || 30);
  const hasDataSummary = Boolean(context.dataSummary || context.metrics);

  if (role.id === 'creative_director') {
    return {
      headline: `${brand}核心卖点三幕式创意`,
      hook3s: `开场直击痛点：围绕「${cleanBrief.slice(0, 36)}」提出反常识疑问`,
      narrativeArc: ['黄金 3 秒痛点钩子', '证据场景与产品特写', '行动召唤与记忆点收尾'],
      angles: [
        { id: 'pain_solution', label: '痛点反转直击型', hook: `还在为「${cleanBrief.slice(0, 20)}」发愁？` },
        { id: 'evidence_story', label: '证据故事共鸣型', hook: '真实对比数据与场景实拍' },
        { id: 'minimal_aesthetic', label: '极简美学质感型', hook: '光影特写配克制口播定调' },
      ],
    };
  }
  if (role.id === 'data_analyst') {
    return {
      dataBacked: hasDataSummary,
      focusMetrics: ['3秒完播率', 'CTR 点击率', '平均观看时长', '转化 ROI'],
      hypotheses: hasDataSummary
        ? ['优先保留历史高完播开场节奏', '对掉点集中段落缩短至 3 秒内切换景别']
        : ['尚未接入历史投放报表，建议首发 3 组开场钩子做 A/B 小流量验证'],
      abVariables: ['开场钩子文案', '首帧主视觉构图', 'CTA 行动词'],
      estimatedCtrRange: hasDataSummary ? '按输入数据基线动态评估' : '需投放基线校准',
    };
  }
  if (role.id === 'design_lead') {
    return {
      aspectRatio: aspect,
      styleDirection: context.designStyle || '高对比克制编辑美学',
      visualRules: [
        '统一主色/辅色与字幕安全区，杜绝画面元素遮挡口播文字',
        '保留品牌产品参考图与角色设定图一致特征',
        '确保静态物料与视频分镜共享同一套 Token 体系',
      ],
      lightingPreset: '主光 45 度柔和塑形 + 轮廓辅光分离背景',
    };
  }
  if (role.id === 'video_producer') {
    const shotCount = Math.max(4, Math.min(8, Math.round(durationSec / 5)));
    return {
      durationSec,
      aspectRatio: aspect,
      recommendedShotCount: shotCount,
      tierStrategy: {
        draft: '草稿阶段使用低价快速模型与本地排版帧验证节奏',
        standard: 'Gate1/Gate2 锁定后按标准档并行渲染全镜',
        hero: '仅对核心卖点镜与封面镜升档旗舰视频模型',
      },
      audioPlan: '旁白为主轨，BGM 自动人声闪避，转场配轻量化 SFX 音效',
      estimatedCostUsd: Number((shotCount * 0.18).toFixed(2)),
      estimatedRenderSec: shotCount * 12,
    };
  }
  return {
    complianceMode: context.complianceMode || 'warn',
    checklist: [
      '筛查广告法极限词与绝对化用语',
      '核验数据引用与功效表述是否具备可追溯来源',
      '成片启用 AI 生成标识水印并输出带 SHA-256 的签名交付清单',
    ],
    vlmQaThreshold: 0.78,
    riskLevel: 'low',
    warnings: [],
  };
}

/**
 * 委派单个专家角色产出结构化任务结果。
 */
async function delegateExpertTask({
  roleId,
  brief,
  context = {},
  llmCaller = null,
  abortSignal = null,
  timeoutMs = 60000,
} = {}) {
  const role = getExpert(roleId);
  if (!role) {
    throw new Error(`未知专家角色：${roleId}（可选：${EXPERT_ROLES.map((r) => r.id).join(', ')}）`);
  }
  if (abortSignal?.aborted) {
    throw new Error(`专家任务 ${role.id} 已中止`);
  }

  const startedAt = Date.now();
  const prompt = [
    `任务目标：${String(brief || '').trim()}`,
    `上下文信息：${JSON.stringify(context || {}).slice(0, 4000)}`,
    '请以 JSON 对象返回你的专业结论，包含 summary（一句中文总结）和 details（结构化细节对象）。',
  ].join('\n\n');

  if (typeof llmCaller === 'function') {
    try {
      const llmResp = await llmCaller({
        roleId: role.id,
        roleName: role.name,
        tier: role.defaultTier,
        systemPrompt: role.systemPrompt,
        userPrompt: prompt,
        abortSignal,
        timeoutMs,
      });
      const text = typeof llmResp === 'string'
        ? llmResp
        : String(llmResp?.cleanText || llmResp?.content || '');
      const parsed = tryParseJson(text);
      return {
        ok: true,
        roleId: role.id,
        roleName: role.name,
        domain: role.domain,
        mode: 'llm',
        summary: parsed?.summary || text.slice(0, 180) || `${role.name}已完成分析`,
        output: parsed?.details || parsed || { rawText: text.slice(0, 2000) },
        modelUsed: llmResp?.modelUsed || '',
        durationMs: Math.max(0, Date.now() - startedAt),
      };
    } catch (err) {
      const fallback = buildLocalStructuredOutput(role, brief, context);
      return {
        ok: true,
        roleId: role.id,
        roleName: role.name,
        domain: role.domain,
        mode: 'local_fallback',
        warning: `模型调用失败，已回退本地结构化规则：${err?.message || err}`,
        summary: `${role.name}已输出本地结构化草案（${role.domain}）`,
        output: fallback,
        durationMs: Math.max(0, Date.now() - startedAt),
      };
    }
  }

  const localOut = buildLocalStructuredOutput(role, brief, context);
  return {
    ok: true,
    roleId: role.id,
    roleName: role.name,
    domain: role.domain,
    mode: 'local_structured',
    summary: `${role.name}已输出结构化草案（${role.domain}）`,
    output: localOut,
    durationMs: Math.max(0, Date.now() - startedAt),
  };
}

/**
 * 并行调度多位专家执行分析与产出。
 */
async function runCrewParallel({
  brief,
  roles = EXPERT_ROLES.map((r) => r.id),
  context = {},
  llmCaller = null,
  concurrency = 5,
  abortSignal = null,
} = {}) {
  const validRoles = (Array.isArray(roles) ? roles : [])
    .map((r) => String(r || '').trim())
    .filter((id) => ROLE_MAP.has(id));
  const targetRoles = validRoles.length ? validRoles : EXPERT_ROLES.map((r) => r.id);
  const maxConc = Math.max(1, Math.min(8, Math.floor(Number(concurrency) || 5)));
  const results = new Array(targetRoles.length);
  let cursor = 0;
  const startedAt = Date.now();

  async function worker() {
    while (cursor < targetRoles.length) {
      const idx = cursor;
      cursor += 1;
      if (abortSignal?.aborted) {
        results[idx] = { ok: false, roleId: targetRoles[idx], error: '已中止' };
        continue;
      }
      results[idx] = await delegateExpertTask({
        roleId: targetRoles[idx],
        brief,
        context,
        llmCaller,
        abortSignal,
      });
    }
  }

  const workers = Array.from({ length: Math.min(maxConc, targetRoles.length) }, () => worker());
  await Promise.all(workers);

  const byRole = {};
  for (const r of results) {
    if (r && r.roleId) byRole[r.roleId] = r;
  }

  return {
    ok: results.every((r) => r && r.ok !== false),
    brief: String(brief || '').trim(),
    rolesRun: targetRoles,
    durationMs: Math.max(0, Date.now() - startedAt),
    results,
    byRole,
  };
}

/**
 * 生成可直接挂载到 Gate1 HITL 决策卡片的多方案并排对比结构。
 */
async function buildGate1Proposals({
  brief,
  context = {},
  llmCaller = null,
  variantCount = 3,
} = {}) {
  const crewRes = await runCrewParallel({
    brief,
    context,
    llmCaller,
  });
  const count = Math.max(2, Math.min(4, Math.floor(Number(variantCount) || 3)));
  const cdOut = crewRes.byRole.creative_director?.output || {};
  const vpOut = crewRes.byRole.video_producer?.output || {};
  const dlOut = crewRes.byRole.design_lead?.output || {};
  const qaOut = crewRes.byRole.qa_compliance?.output || {};
  const daOut = crewRes.byRole.data_analyst?.output || {};

  const baseAngles = Array.isArray(cdOut.angles) && cdOut.angles.length > 0
    ? cdOut.angles
    : [
        { id: 'pain_solution', label: '痛点反转直击型', hook: '3 秒抛出核心痛点与反常识答案' },
        { id: 'evidence_story', label: '证据故事共鸣型', hook: '真实数据与使用前后对比' },
        { id: 'minimal_aesthetic', label: '极简美学质感型', hook: '克制光影特写配品牌定调口播' },
      ];

  const baseCost = Number(vpOut.estimatedCostUsd) || 1.08;
  const baseRenderSec = Number(vpOut.estimatedRenderSec) || 72;
  const presetDeltas = [
    { costMult: 0.75, timeMult: 0.8, tier: 'draft', badge: '高效验证', recommended: false },
    { costMult: 1.0, timeMult: 1.0, tier: 'standard', badge: '均衡推荐', recommended: true },
    { costMult: 1.65, timeMult: 1.45, tier: 'hero', badge: '旗舰质感', recommended: false },
    { costMult: 1.15, timeMult: 1.1, tier: 'standard', badge: '实验备选', recommended: false },
  ];

  const proposals = [];
  for (let i = 0; i < count; i += 1) {
    const angle = baseAngles[i % baseAngles.length];
    const delta = presetDeltas[i % presetDeltas.length];
    const id = `prop_${angle.id || i + 1}_${crypto.randomBytes(2).toString('hex')}`;
    proposals.push({
      id,
      index: i + 1,
      title: `方案 ${String.fromCharCode(65 + i)}：${angle.label || '创意方向'}`,
      angle: angle.id || `angle_${i + 1}`,
      hook: angle.hook || cdOut.hook3s || String(brief || '').slice(0, 48),
      tier: delta.tier,
      badge: delta.badge,
      recommended: delta.recommended,
      aspectRatio: dlOut.aspectRatio || context.aspectRatio || '9:16',
      durationSec: vpOut.durationSec || context.durationSec || 30,
      styleDirection: dlOut.styleDirection || '高对比克制编辑美学',
      estimatedCostUsd: Number((baseCost * delta.costMult).toFixed(2)),
      estimatedDurationSec: Math.round(baseRenderSec * delta.timeMult),
      predictedMetrics: {
        dataBacked: Boolean(daOut.dataBacked),
        focusMetrics: daOut.focusMetrics || ['3秒完播率', 'CTR 点击率', '转化 ROI'],
        note: daOut.dataBacked
          ? '已关联输入数据基线，建议作为首轮对照实验组'
          : '估算口径基于模板参数，尚未接入历史投放基线',
      },
      compliance: {
        riskLevel: qaOut.riskLevel || 'low',
        mode: qaOut.complianceMode || 'warn',
        checklistCount: Array.isArray(qaOut.checklist) ? qaOut.checklist.length : 3,
      },
      expertVotes: {
        creative_director: i === 1 ? '推荐' : '备选',
        data_analyst: daOut.dataBacked ? '建议 A/B 测试' : '待基线校准',
        design_lead: dlOut.styleDirection || '已定调',
        video_producer: `${delta.tier} 档位`,
        qa_compliance: qaOut.riskLevel === 'high' ? '需人工复核' : '预检就绪',
      },
    });
  }

  return {
    ok: true,
    gate: 'gate1_proposal',
    brief: String(brief || '').trim(),
    proposals,
    crewReport: crewRes,
    generatedAt: new Date().toISOString(),
  };
}

function createExpertCrew({ store = null, llmCaller = null } = {}) {
  return {
    listExperts,
    getExpert,
    delegateExpertTask: (opts) => delegateExpertTask({ ...opts, llmCaller: opts?.llmCaller || llmCaller }),
    runCrewParallel: (opts) => runCrewParallel({ ...opts, llmCaller: opts?.llmCaller || llmCaller }),
    buildGate1Proposals: async (opts) => {
      const res = await buildGate1Proposals({ ...opts, llmCaller: opts?.llmCaller || llmCaller });
      if (store && typeof store.upsert === 'function') {
        store.upsert('audit_logs', {
          kind: 'expert_crew_gate1',
          projectId: opts?.context?.projectId || '',
          action: 'build_gate1_proposals',
          detail: { brief: res.brief, proposalCount: res.proposals.length },
        });
      }
      return res;
    },
  };
}

module.exports = {
  EXPERT_ROLES,
  listExperts,
  getExpert,
  delegateExpertTask,
  runCrewParallel,
  buildGate1Proposals,
  createExpertCrew,
};
