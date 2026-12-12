'use strict';
/**
 * 流程架构师导演与 AI IDE 统一调度服务（M4.2+）：
 * 1. 若模型中心配置了外接大模型，100% 由真实大模型对话驱动，绝不静默降级或拿写死模板冒充大模型；
 * 2. 对大模型返回的自由工作流 JSON 做强容错归一化（支持多种字段名、自定义岗位、中文节点自动归类、补边排坐标）；
 * 3. 若用户尚未配置任何外部模型或显式选择本地规则兜底，提供清晰的本地规划引擎。
 */
const schema = require('../../shared/sop-schema.cjs');
const workflowRunner = require('./workflow-runner.cjs');
const cliBridge = require('./cli-subscription-bridge.cjs');

const VALID_KINDS = new Set(['input', 'data', 'llm', 'image', 'video', 'motion', 'tts', 'compose', 'review']);
const VALID_SLOTS = new Set(['none', 'llm', 'image', 'video', 'tts']);

function layoutNodesHorizontally(nodes, edges) {
  const inDegree = new Map();
  const children = new Map();
  nodes.forEach((n) => {
    inDegree.set(n.id, 0);
    children.set(n.id, []);
  });
  edges.forEach((e) => {
    if (e.edgeType === 'reject') return;
    if (inDegree.has(e.target) && children.has(e.source) && e.source !== e.target) {
      inDegree.set(e.target, inDegree.get(e.target) + 1);
      children.get(e.source).push(e.target);
    }
  });
  const levelMap = new Map();
  const queue = [];
  nodes.forEach((n) => {
    if (inDegree.get(n.id) === 0) {
      levelMap.set(n.id, 0);
      queue.push(n.id);
    }
  });
  let idx = 0;
  while (idx < queue.length) {
    const cur = queue[idx++];
    const curLvl = levelMap.get(cur) || 0;
    for (const nextId of children.get(cur) || []) {
      levelMap.set(nextId, Math.max(levelMap.get(nextId) ?? 0, curLvl + 1));
      inDegree.set(nextId, inDegree.get(nextId) - 1);
      if (inDegree.get(nextId) <= 0 && !queue.includes(nextId)) queue.push(nextId);
    }
  }
  const layers = new Map();
  nodes.forEach((n) => {
    const lvl = levelMap.get(n.id) ?? 0;
    if (!layers.has(lvl)) layers.set(lvl, []);
    layers.get(lvl).push(n);
  });
  return nodes.map((n) => {
    const lvl = levelMap.get(n.id) ?? 0;
    const col = layers.get(lvl) || [n];
    const row = col.indexOf(n);
    return {
      ...n,
      position: { x: 72 + lvl * 350, y: 120 + row * 205 },
    };
  });
}

function inferSafeKind(rawKind, hintText = '') {
  const k = String(rawKind || '').trim().toLowerCase();
  if (VALID_KINDS.has(k)) return k;
  const t = `${k} ${hintText}`.toLowerCase();
  if (/review|approve|approval|audit|gate|卡点|审核|审批|复核|终审|拍板|验收/.test(t)) return 'review';
  if (/compose|render|export|合成|成片|最终剪辑输出|打包交付/.test(t)) return 'compose';
  if (/html|svg|动效|白模|舞台|三维|motion|animation|code.?render|参数化/.test(t)) return 'motion';
  if (/tts|voice|audio|subtitle|配音|旁白|语音|字幕/.test(t)) return 'tts';
  if (/video|i2v|t2v|clip|动态视频|aigc.*视频|视频生成/.test(t)) return 'video';
  if (/image|visual|poster|storyboard|生图|出图|美工|视觉图|分镜图|商品图/.test(t)) return 'image';
  if (/data|csv|api|fetch|search|retrieve|db|素材库|详情页|数据|报表|检索|匹配/.test(t)) return 'data';
  if (/input|intake|brief|start|需求输入|商品发布|资料录入|立项/.test(t)) return 'input';
  return 'llm';
}

function coerceBlueprintFromLlm(parsed, currentSop, userMessage) {
  if (!parsed || typeof parsed !== 'object') return null;
  const rawBp = parsed.blueprint || parsed.sop || parsed.workflow || parsed;
  if (!rawBp || typeof rawBp !== 'object' || Array.isArray(rawBp)) return null;

  // 严格只接受合法的 nodes 对象数组，拒绝普通 {"title":...,"steps":["第一集..."]} 类非工作流结构 JSON
  if (!Array.isArray(rawBp.nodes) || rawBp.nodes.length === 0) return null;
  const rawNodes = rawBp.nodes;

  const hasValidNodeObjects = rawNodes.every((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    const rawKindOrType = item.kind ?? item.type;
    const hasExplicitTypeOrKind = typeof rawKindOrType === 'string' && rawKindOrType.trim().length > 0;
    const hasNameOrId = Boolean(item.title || item.name || item.label || item.roleLabel || item.id || item.nodeId);
    return hasExplicitTypeOrKind && hasNameOrId;
  });
  if (!hasValidNodeObjects) return null;

  const idAliasMap = new Map();
  const seenIds = new Set();
  const nodes = rawNodes.map((obj, idx) => {

    const title = String(obj.title || obj.name || obj.label || obj.roleLabel || `环节 ${idx + 1}`).trim();
    const roleLabel = String(obj.roleLabel || obj.role || obj.owner || obj.department || title).trim();
    const sysPrompt = String(obj.systemPrompt || obj.prompt || obj.description || obj.desc || `执行「${title}」岗位职责`).trim();
    const kind = inferSafeKind(obj.kind || obj.type, `${title} ${roleLabel} ${sysPrompt}`);

    let rawId = String(obj.id || obj.nodeId || obj.key || `n${idx + 1}`).trim().replace(/[^a-zA-Z0-9_-]/g, '_');
    if (!rawId || seenIds.has(rawId)) {
      rawId = `n${idx + 1}_${Math.random().toString(36).slice(2, 5)}`;
    }
    seenIds.add(rawId);

    if (obj.id) idAliasMap.set(String(obj.id), rawId);
    if (obj.nodeId) idAliasMap.set(String(obj.nodeId), rawId);
    idAliasMap.set(title, rawId);
    idAliasMap.set(String(idx + 1), rawId);
    idAliasMap.set(String(idx), rawId);

    const rawSlot = String(obj.slot || '').trim().toLowerCase();
    const slot = VALID_SLOTS.has(rawSlot)
      ? rawSlot
      : (['llm', 'image', 'video', 'tts'].includes(kind) ? kind : 'none');

    const requiresReview = obj.requiresReview !== undefined
      ? Boolean(obj.requiresReview)
      : (kind === 'review' || /审核|审批|把关|确认|验收/.test(`${title}${roleLabel}`));

    const outputSchema = Array.isArray(obj.outputSchema) && obj.outputSchema.length > 0
      ? obj.outputSchema.map((s, si) => ({
          key: String(s?.key || `out_${si + 1}`),
          label: String(s?.label || s?.key || '阶段产出'),
          type: String(s?.type || 'string'),
        }))
      : [{ key: 'result', label: `${roleLabel}产出`, type: 'string' }];

    const inputMapping = Array.isArray(obj.inputMapping)
      ? obj.inputMapping.filter((m) => m && m.key).map((m) => ({
          key: String(m.key),
          source: String(m.source || '{{inputs.topic}}'),
        }))
      : [];

    return {
      id: rawId,
      title,
      kind,
      roleLabel,
      slot,
      systemPrompt: sysPrompt,
      inputMapping,
      outputSchema,
      requiresReview,
    };
  });

  const nodeIdSet = new Set(nodes.map((n) => n.id));
  const nodeIndexMap = new Map(nodes.map((n, idx) => [n.id, idx]));
  const rawEdges = Array.isArray(rawBp.edges) ? rawBp.edges : [];
  const edges = [];
  rawEdges.forEach((e, idx) => {
    if (!e || typeof e !== 'object') return;
    const src = nodeIdSet.has(e.source) ? e.source : idAliasMap.get(String(e.source || ''));
    const tgt = nodeIdSet.has(e.target) ? e.target : idAliasMap.get(String(e.target || ''));
    if (src && tgt && src !== tgt && nodeIdSet.has(src) && nodeIdSet.has(tgt)) {
      const labelStr = String(e.label || '');
      const srcIdx = nodeIndexMap.get(src) ?? 0;
      const tgtIdx = nodeIndexMap.get(tgt) ?? 0;
      // 显式标 reject、或语义含打回/退回/驳回、或从下游节点指向上游先序节点的反向边，一律视为驳回闭环线，避免伪循环报错！
      const isRejectEdge = e.edgeType === 'reject'
        || /驳回|打回|退回|重做|返工|不通过/.test(labelStr)
        || tgtIdx < srcIdx;
      edges.push({
        id: String(e.id || `e_${src}_${tgt}_${idx + 1}`),
        source: src,
        target: tgt,
        label: labelStr || (isRejectEdge ? '不通过打回重做' : ''),
        edgeType: isRejectEdge ? 'reject' : 'flow',
        ...(isRejectEdge ? { maxRetries: Number(e.maxRetries) > 0 ? Number(e.maxRetries) : 3 } : {}),
      });
    }
  });

  if (edges.length === 0 && nodes.length > 1) {
    for (let i = 0; i < nodes.length - 1; i++) {
      edges.push({
        id: `e_${nodes[i].id}_${nodes[i + 1].id}`,
        source: nodes[i].id,
        target: nodes[i + 1].id,
        label: '流转',
        edgeType: 'flow',
      });
    }
  }

  const seenInputKeys = new Set();
  const rawInputs = Array.isArray(rawBp.inputs) ? rawBp.inputs : [];
  const inputs = [];
  rawInputs.forEach((f, idx) => {
    if (!f) return;
    const obj = typeof f === 'string' ? { key: `param_${idx + 1}`, label: f, type: 'text' } : f;
    let key = String(obj.key || `param_${idx + 1}`).trim().replace(/\s+/g, '_');
    if (seenInputKeys.has(key)) key = `${key}_${idx + 1}`;
    seenInputKeys.add(key);

    const label = String(obj.label || obj.title || key);
    let fieldType = ['text', 'textarea', 'select', 'file', 'folder'].includes(obj.type) ? obj.type : 'text';
    const rawOpts = obj.options || obj.choices || obj.enum || obj.values;
    let options = Array.isArray(rawOpts) ? rawOpts.map((v) => String(v).trim()).filter(Boolean) : [];

    // 若大模型将字段标为 select 却忘填 options，智能从括号提示词中抽样；实在没有则降级为 text 绝不让用户卡死在空下拉框！
    if (fieldType === 'select' && options.length === 0) {
      const paren = /[（(]([^）)]+)[）)]/.exec(`${label} ${obj.placeholder || ''}`);
      if (paren && /[\/|、]/.test(paren[1])) {
        options = paren[1].split(/[\/|、]/).map((s) => s.replace(/^可选[:：]?|^默认[:：]?/, '').trim()).filter(Boolean);
      } else if (/画幅|比例|ratio/i.test(`${key} ${label}`)) {
        options = ['16:9 横屏高清 (1920x1080)', '9:16 竖屏高清 (1080x1920)'];
      }
      if (options.length === 0) fieldType = 'text';
    }

    const defaultVal = obj.defaultValue !== undefined && String(obj.defaultValue).trim() !== ''
      ? String(obj.defaultValue)
      : (fieldType === 'select' && options.length > 0 ? options[0] : '');

    inputs.push({
      key,
      label,
      type: fieldType,
      required: Boolean(obj.required),
      defaultValue: defaultVal,
      ...(options.length > 0 ? { options } : {}),
    });
  });

  if (inputs.length === 0) {
    inputs.push(
      { key: 'topic', label: '核心主题 / 产品与任务目标', type: 'text', required: true, defaultValue: '' },
      { key: 'assetFolder', label: '本地实拍图 / 创意素材文件夹（可选）', type: 'folder', required: false, defaultValue: '' },
      { key: 'adMetricsFile', label: '历史投流回传 / 数据报表（CSV/JSON，可选）', type: 'file', required: false, defaultValue: '' },
      {
        key: 'ratio',
        label: '成片画幅',
        type: 'select',
        required: true,
        defaultValue: '9:16 竖屏高清 (1080x1920)',
        options: ['9:16 竖屏高清 (1080x1920)', '16:9 横屏高清 (1920x1080)'],
      },
    );
  }

  const metaName = String(rawBp.meta?.name || rawBp.name || rawBp.title || `AI 定制 · ${String(userMessage || '').slice(0, 18)}`).trim();
  const metaId = String(rawBp.meta?.id || `${currentSop?.meta?.id || 'custom'}-ai-${Date.now().toString(36)}`).replace(/[^a-zA-Z0-9_-]/g, '-');

  const candidate = schema.normalizeSop({
    schemaVersion: '1.0',
    meta: {
      ...(currentSop?.meta || {}),
      ...(rawBp.meta || {}),
      id: metaId,
      name: metaName,
      category: String(rawBp.meta?.category || '定制工作流'),
      description: String(rawBp.meta?.description || parsed.reply || `由模型定制生成`).slice(0, 180),
      version: '1.0.0',
    },
    inputs,
    nodes,
    edges,
  });

  candidate.nodes = layoutNodesHorizontally(candidate.nodes, candidate.edges);
  const check = schema.validateSop(candidate);
  return check.ok ? candidate : null;
}

/* 本地规则引擎：命中“出片 + 投流 + 人工审批 + 回写”的完整双闭环时，直接装载同名白盒模板。 */
function buildAdLoopBlueprint(userMessage) {
  try {
    const fs = require('fs');
    const path = require('path');
    const file = path.join(__dirname, '../../workflows/product-launch-ad-loop.sop.json');
    if (!fs.existsSync(file)) return null;
    const sop = JSON.parse(fs.readFileSync(file, 'utf8'));
    const cloned = JSON.parse(JSON.stringify(sop));
    cloned.meta.description = `依据需求「${String(userMessage || '').slice(0, 48)}」装载的可改白盒双闭环模板。`;
    cloned.nodes = layoutNodesHorizontally(cloned.nodes, cloned.edges || []);
    const check = schema.validateSop(cloned);
    return check.ok ? cloned : null;
  } catch {
    return null;
  }
}

/** 仅在未配置模型或用户显式选择本地规则占位时使用的本地轻量推导引擎 */
function buildRuleBasedSopBlueprint({ baseSop, userMessage }) {
  const msg = String(userMessage || '').trim();
  const wantsAdLoop = /投流|投放|广告|千川|ROI|二投|二次投放/.test(msg)
    && /视频|成片|创意|素材|镜头/.test(msg)
    && /审批|人工|回写|优化|归因/.test(msg);
  if (wantsAdLoop) {
    const adLoop = buildAdLoopBlueprint(msg);
    if (adLoop) return adLoop;
  }
  const isEcommerce = /电商|带货|商品|卖货|投流|千川|抖店|破壁机|产品/.test(msg);
  const isDrama = /短剧|剧本|反转|首集|悬疑|剧情/.test(msg);
  const isLargeTeam = /团队|公司|部门|多人|\d+人|总监|协作|协同|审核|主管/.test(msg);
  const hasProductTeam = /商品团队|详情页|商品图/.test(msg);
  const hasAdLeadReview = /投流主管|投入.*主管|成片.*审批|千川/.test(msg);
  const needMetrics = /投流|数据|CSV|复盘|转化|完播|评价|千川/.test(msg) || (isEcommerce && isLargeTeam);
  const needLegal = /法务|合规|违禁词/.test(msg);

  const sopName = isEcommerce
    ? '企业定制 · 电商全链路投流协同 SOP'
    : isDrama
      ? '企业定制 · 短剧多岗位协同制作 SOP'
      : '企业定制 · 多岗位协同成片 SOP';

  const inputs = [
    { key: 'topic', label: isEcommerce ? '产品卖点与推广主题' : '项目创作主题', type: 'text', required: true, defaultValue: msg.slice(0, 28) || '新建协作创作项目' },
    { key: 'parsedLines', label: '已有脚本或核心提纲（可选）', type: 'textarea', required: false, defaultValue: '' },
    { key: 'assetFolder', label: '商品图 / 过往创意素材文件夹（可选）', type: 'folder', required: false, defaultValue: '' },
  ];
  if (needMetrics) {
    inputs.push({ key: 'adMetricsFile', label: '过往投流回传 CSV / 千川数据表', type: 'file', required: false, defaultValue: '' });
  }
  inputs.push({
    key: 'ratio',
    label: '成片画幅',
    type: 'select',
    required: true,
    defaultValue: '9:16 竖屏高清 (1080x1920)',
    options: ['9:16 竖屏高清 (1080x1920)', '16:9 横屏高清 (1920x1080)'],
  });

  const nodes = [
    {
      id: 'n1_intake',
      title: hasProductTeam ? '01 商品图与详情页关键数据发布' : '01 制片需求与资料汇总',
      kind: 'input',
      roleLabel: hasProductTeam ? '商品团队' : '制片统筹',
      slot: 'none',
      systemPrompt: hasProductTeam
        ? '汇总产品主图、详情页核心卖点及目标人群画像，下发下游匹配创意。'
        : '汇总项目主题、脚本初稿、本地素材文件夹及成片画幅要求。',
      inputMapping: [
        { key: 'topic', source: '{{inputs.topic}}' },
        { key: 'parsedLines', source: '{{inputs.parsedLines}}' },
      ],
      outputSchema: [
        { key: 'projectTitle', label: '立项标题', type: 'string' },
        { key: 'summary', label: '商品与卖点摘要', type: 'string' },
      ],
      requiresReview: false,
    },
  ];
  const edges = [];
  let prevId = 'n1_intake';

  if (needMetrics) {
    nodes.push({
      id: 'n2_metrics',
      title: '02 同类过往创意与投流数据匹配',
      kind: 'data',
      roleLabel: '素材库与数据专员',
      slot: 'none',
      systemPrompt: '匹配素材库中同类产品过往创意爆款，并读取投流数据表提炼高转化切入角度。',
      inputMapping: [{ key: 'adMetricsFile', source: '{{inputs.adMetricsFile}}' }],
      outputSchema: [
        { key: 'calibrationNotes', label: '创意与数据洞察', type: 'array' },
        { key: 'sceneAnchor', label: '高转化开场锚点', type: 'string' },
      ],
      requiresReview: false,
    });
    edges.push({ id: `e_${prevId}_n2`, source: prevId, target: 'n2_metrics', label: '商品资料' });
    prevId = 'n2_metrics';
  }

  nodes.push({
    id: 'n3_script_review',
    title: `${String(nodes.length + 1).padStart(2, '0')} 编导创意撰写与文本审核`,
    kind: 'llm',
    roleLabel: '编导（创作+文本审核）',
    slot: 'llm',
    systemPrompt: '结合商品信息与过往同类高转化创意，输出新产品宣传文案与 AIGC 分镜，并在本卡点完成编导文本审核放行。',
    inputMapping: [
      { key: 'brief', source: '{{n1_intake.summary}}' },
      ...(needMetrics ? [{ key: 'dataHint', source: '{{n2_metrics.sceneAnchor}}' }] : []),
    ],
    outputSchema: [
      { key: 'shots', label: '逐镜分镜与文案', type: 'array' },
      { key: 'endingLine', label: '转化落版钩子', type: 'string' },
    ],
    requiresReview: true,
  });
  edges.push({ id: `e_${prevId}_n3`, source: prevId, target: 'n3_script_review', label: '参考创意' });
  prevId = 'n3_script_review';

  if (needLegal) {
    nodes.push({
      id: 'n_compliance',
      title: `${String(nodes.length + 1).padStart(2, '0')} 法务合规违禁词核验`,
      kind: 'review',
      roleLabel: '法务 / 合规终审',
      slot: 'none',
      systemPrompt: '检查分镜脚本与广告话术合规性。',
      inputMapping: [{ key: 'shots', source: '{{n3_script_review.shots}}' }],
      outputSchema: [{ key: 'approved', label: '合规结论', type: 'string' }],
      requiresReview: true,
    });
    edges.push({ id: `e_${prevId}_n_comp`, source: prevId, target: 'n_compliance', label: '文案送审' });
    prevId = 'n_compliance';
  }

  nodes.push({
    id: 'n_visuals',
    title: `${String(nodes.length + 1).padStart(2, '0')} 剪辑介入 AIGC 生成调优`,
    kind: 'image',
    roleLabel: '剪辑（AIGC 调优负责）',
    slot: 'image',
    systemPrompt: '由剪辑主导介入 AIGC 画面抽卡与 3D 机位调优，确保商品外观还原与最终成片质感。',
    inputMapping: [{ key: 'shots', source: '{{n3_script_review.shots}}' }],
    outputSchema: [{ key: 'visualFrames', label: '调优定稿分镜帧', type: 'array' }],
    requiresReview: false,
  });
  edges.push({ id: `e_${prevId}_vis`, source: prevId, target: 'n_visuals', label: '定稿文案' });
  prevId = 'n_visuals';

  nodes.push({
    id: 'n_tts',
    title: `${String(nodes.length + 1).padStart(2, '0')} 配音与字幕精修`,
    kind: 'tts',
    roleLabel: '配音剪辑师',
    slot: 'tts',
    systemPrompt: '将确认版旁白逐镜配音，生成精准 WebVTT 字幕轨。',
    inputMapping: [{ key: 'shots', source: '{{n3_script_review.shots}}' }],
    outputSchema: [
      { key: 'vttText', label: '字幕轨', type: 'string' },
      { key: 'audioClips', label: '语音切片组', type: 'array' },
    ],
    requiresReview: false,
  });
  edges.push({ id: 'e_script_tts', source: 'n3_script_review', target: 'n_tts', label: '口播文案' });

  nodes.push({
    id: 'n_compose',
    title: `${String(nodes.length + 1).padStart(2, '0')} 成片剪辑汇总渲染`,
    kind: 'compose',
    roleLabel: '剪辑师 · 成片交付',
    slot: 'none',
    systemPrompt: '调用本机 FFmpeg 合成 1080P 成片并自检效果后提交审批。',
    inputMapping: [
      { key: 'shots', source: '{{n3_script_review.shots}}' },
      { key: 'visualFrames', source: '{{n_visuals.visualFrames}}' },
      { key: 'audioClips', source: '{{n_tts.audioClips}}' },
    ],
    outputSchema: [
      { key: 'mp4Path', label: '1080P 成片文件', type: 'string' },
      { key: 'callSheetPath', label: '拍摄通告单', type: 'string' },
    ],
    requiresReview: hasAdLeadReview,
  });
  edges.push({ id: 'e_vis_comp', source: prevId, target: 'n_compose', label: '调优画面' });
  edges.push({ id: 'e_tts_comp', source: 'n_tts', target: 'n_compose', label: '配音字幕' });

  if (hasAdLeadReview || isLargeTeam) {
    nodes.push({
      id: 'n_ad_lead',
      title: `${String(nodes.length + 1).padStart(2, '0')} 投流主管终审与巨量千川规划`,
      kind: 'review',
      roleLabel: '投流主管 & 投流团队',
      slot: 'none',
      systemPrompt: '投流主管验收最终 AIGC 成片效果；审批通过后由投流团队参照历史投流报表制定并执行抖音巨量千川投流计划。',
      inputMapping: [{ key: 'mp4Path', source: '{{n_compose.mp4Path}}' }],
      outputSchema: [{ key: 'adPlanApproved', label: '巨量千川执行准入', type: 'string' }],
      requiresReview: true,
    });
    edges.push({ id: 'e_comp_ad', source: 'n_compose', target: 'n_ad_lead', label: '成片送审' });
  }

  const positioned = layoutNodesHorizontally(nodes, edges);
  return {
    meta: {
      ...(baseSop?.meta || {}),
      id: (baseSop?.meta?.id || 'custom-arch') + '-arch',
      name: sopName,
      category: isEcommerce ? '电商' : (isDrama ? '短剧' : '企业定制'),
      description: `依据需求「${msg.slice(0, 40)}」生成的本地模板`,
      version: '1.0.0',
    },
    inputs,
    nodes: positioned,
    edges,
  };
}

async function assistArchitectWorkflow({
  currentSop,
  userMessage,
  history = [],
  providerConfig = {},
  forceFallback = false,
  fetchImpl = globalThis.fetch,
}) {
  const msg = String(userMessage || '').trim();
  if (!msg) throw new Error('请描述你的团队岗位分工、数据来源或想要的审核流转方式。');

  const hasLiveLlm = !forceFallback && Boolean(
    providerConfig.llmModel
    && (providerConfig.baseUrl || cliBridge.parseCliTarget(providerConfig.baseUrl, providerConfig.llmModel, providerConfig.apiProtocol))
  );
  if (hasLiveLlm) {
    const sys = [
      '你是开源智能体视频创作 IDE「造物 ZaoWu」的流程架构师总监。',
      '请认真逐条分析用户描述的真实团队岗位、业务阶段、素材/投流数据流转、人工审核卡点（如编导文本审核、投流主管成片终审）及下游投流执行需求（如巨量千川规划），不要套用千篇一律的模板！',
      '若需求要求“不用视频生成模型也出片”，请使用 kind="motion" 的 HTML/SVG 动效节点，并把分镜写成 shots 数组。',
      '当用户的流程描述已经清晰时，请尽量同时输出合法 JSON，格式严格为：',      '{ "reply": "结合用户业务场景的具体中文架构规划说明（必须提及用户描述的岗位和关键流转点）", "blueprint": { "meta": { "name": "工作流名称", "category": "行业分类", "description": "简述" }, "inputs": [ { "key": "英文key", "label": "中文填表项名", "type": "text|textarea|file|folder|select", "required": true } ], "nodes": [ { "id": "n1_xxx", "title": "01 环节名称", "kind": "input|data|llm|image|video|motion|tts|compose|review", "roleLabel": "真实岗位名(如 商品团队 / 编导文本审核 / 剪辑AIGC调优 / 投流主管终审 / 投流团队千川执行)", "slot": "none|llm|image|video|tts", "requiresReview": true/false, "systemPrompt": "给该岗位或智能体的具体工作指令", "outputSchema": [{ "key": "out", "label": "输出项说明", "type": "string" }] } ], "edges": [ { "source": "n1_xxx", "target": "n2_yyy", "label": "交接物" } ] }, "quickReplies": ["继续追问或微调的快捷建议1", "快捷建议2"] }',
      '如果需求还需进一步探讨，可直接先给出专业回复和建议（此时 blueprint 可省略或置 null）。但绝不要编造用户没提到的虚构岗位！',
    ].join('\n');

    const recent = (Array.isArray(history) ? history : [])
      .slice(-6)
      .map((m) => `${m.role === 'user' ? '用户' : '架构师'}：${m.text}`)
      .join('\n');

    const usr = [
      `当前画布已有工作流：${currentSop?.meta?.name || '新建流程'}`,
      `当前画布节点参考：${JSON.stringify((currentSop?.nodes || []).map((n) => ({ id: n.id, title: n.title, kind: n.kind, roleLabel: n.roleLabel })))}`,
      recent ? `此前对话上下文：\n${recent}` : '',
      `用户最新需求与团队工作流描述：\n${msg}`,
    ].filter(Boolean).join('\n\n');

    // 不再使用空 catch 吞错！如果外接大模型连通/鉴权/超时失败，必须真实报错给用户！
    const res = await workflowRunner.callChatCompletion({
      baseUrl: providerConfig.baseUrl,
      apiKey: providerConfig.apiKey || '',
      model: providerConfig.llmModel,
      apiProtocol: providerConfig.apiProtocol || 'auto',
      customChatPath: providerConfig.customChatPath || '',
      customHeaders: providerConfig.customHeaders || '',
      sessionKey: `arch_${currentSop?.meta?.id || 'workspace'}`,
      systemPrompt: sys,
      userPrompt: usr,
      expectJson: true,
      fetchImpl,
    });

    const protocolLabel = `${workflowRunner.PROTOCOL_LABELS?.[res.protocolUsed] || res.protocolUsed || ''}${res.streamUsed ? ' · SSE' : ''}`.trim();
    const parsed = workflowRunner.extractJsonObject(res.content);
    const blueprint = coerceBlueprintFromLlm(parsed, currentSop, msg);

    if (blueprint) {
      return {
        modeUsed: 'live',
        modelUsed: res.modelUsed,
        protocolLabel,
        reply: (parsed && parsed.reply) || `已按你的团队描述通过模型「${res.modelUsed}」规划完成 ${blueprint.nodes.length} 步工作流，点击下方即可铺入专家画布。`,
        blueprint,
        quickReplies: Array.isArray(parsed?.quickReplies) ? parsed.quickReplies.slice(0, 3) : ['按此架构微调某岗位卡点'],
      };
    }

    // 模型返回了高质量中文对话或文字方案（非节点 JSON），完整呈现模型的原话，绝不偷偷丢掉换成假模板！
    const visibleText = workflowRunner.stripReasoningTags
      ? workflowRunner.stripReasoningTags(res.content)
      : String(res.content || '');
    return {
      modeUsed: 'live',
      modelUsed: res.modelUsed,
      protocolLabel,
      reply: (parsed && parsed.reply) || visibleText || '模型已完成分析。',
      blueprint: null,
      quickReplies: Array.isArray(parsed?.quickReplies) && parsed.quickReplies.length > 0
        ? parsed.quickReplies.slice(0, 3)
        : ['请直接把上述规划生成为可铺入画布的标准节点 JSON'],
    };
  }

  const blueprint = buildRuleBasedSopBlueprint({ baseSop: currentSop, userMessage: msg });
  const roleNames = blueprint.nodes.map((n) => `「${n.roleLabel}」`).join(' → ');
  return {
    modeUsed: forceFallback ? 'manual_local_fallback' : 'builtin_architect',
    modelUsed: '内置本地规划引擎（未启用外部模型）',
    protocolLabel: '本地规则',
    reply: `（当前未启用外部大模型，以下由本地规划引擎按规则生成占位架构）\n已串联 ${blueprint.nodes.length} 步流程：${roleNames}。若要由你的专属大模型做深度岗位拆解与提示词撰写，请先在「模型中心」测通大模型并重发。`,
    blueprint,
    quickReplies: ['加上投流 CSV 数据校准环节', '增加法务合规终审卡点'],
  };
}

/**
 * 统一 AI IDE 总导演入口（Agent 操盘调度）：
 * 自动判断「建/改团队工作流」还是「创意拍片/执行」，并将历史对话上下文完整传递给真实模型。
 */
async function assistUnifiedAgent({
  sop,
  userMessage,
  currentInputs = {},
  history = [],
  forceMode = 'auto', // 'auto' | 'architect' | 'creative'
  forceFallback = false,
  providerConfig = {},
  fetchImpl = globalThis.fetch,
}) {
  const msg = String(userMessage || '').trim();
  if (!msg) throw new Error('请输入你的工作流需求或视频创作目标。');

  const looksLikeArchitect = forceMode === 'architect' || (
    forceMode === 'auto'
    && /(工作流|流程编排|整体.*规划|编排一下|团队协作|协同流|多岗位|\d+人团队|电商团队|编导.*剪辑|投流.*主管|巨量千川|增加.*环节|加入.*审核|法务终审|搭建.*SOP|改造流程|流程架构|转为.*节点|画布.*节点)/i.test(msg)
  );

  if (looksLikeArchitect) {
    const archRes = await assistArchitectWorkflow({
      currentSop: sop,
      userMessage: msg,
      history,
      providerConfig,
      forceFallback,
      fetchImpl,
    });
    return {
      intent: 'build_workflow',
      ...archRes,
    };
  }

  const briefRes = await workflowRunner.assistDirectorBrief({
    sop,
    userMessage: msg,
    currentInputs,
    history,
    providerConfig: forceFallback ? {} : providerConfig,
    fetchImpl,
  });

  const wantsImmediateRun = /立即开拍|开始生成|直接出片|马上去跑|启动流程|一键生成/i.test(msg);
  return {
    intent: 'create_film',
    autoStart: wantsImmediateRun && briefRes.readyToShoot !== false && !briefRes.needsModel,
    ...briefRes,
  };
}

module.exports = {
  layoutNodesHorizontally,
  coerceBlueprintFromLlm,
  buildRuleBasedSopBlueprint,
  assistArchitectWorkflow,
  assistUnifiedAgent,
};
