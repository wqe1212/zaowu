'use strict';
/**
 * 三大核心垂类的审校表（岗位角色、闸门职责、检查清单与适用禁用词）。
 *
 * 设计口径：
 * - 禁用词单一真源 = shared/compliance-guard.cjs 的分层词库（按场景 resolveRules 过滤），
 *   本模块不另造第二套词表，避免合规预检与审校表口径漂移；
 * - 每个模板预置岗位角色与两道审校闸门（专业审校 + 终审签字），每条闸门约定驳回上限、
 *   可退回目标与检查清单；
 * - 仅覆盖电商带货 / 知识口播 / 短剧分镜三大核心垂类；其他场景返回空并明确提示。
 */

const { resolveRules, COMPLIANCE_DISCLAIMER, CATEGORIES } = require('./compliance-guard.cjs');

const PLAYBOOK_SCHEMA = 'zaowu-review-playbook-v1';
const CORE_SCENES = ['ecommerce', 'knowledge', 'drama'];

const PLAYBOOKS = {
  ecommerce: {
    id: 'ecommerce',
    sceneId: 'ecommerce',
    templateId: 'product-launch-ad-loop',
    title: '电商带货 · 广告法与卖点审校表',
    summary: '卖点、价格比较、功效与认证等级逐条核对依据；先过品牌合规，再由法务终审。',
    roles: [
      { id: 'brand_owner', label: '品牌方', responsibility: '提供卖点依据、检测报告、备案或授权文件' },
      { id: 'director', label: '编导', responsibility: '按驳回意见改写台词与分镜，并回填返工产物' },
      { id: 'compliance_lead', label: '品牌合规负责人', responsibility: '逐条核对禁用词、卖点依据与价格口径' },
      { id: 'legal', label: '法务', responsibility: '终审对外表述风险并签字' },
    ],
    gates: [
      {
        id: 'g1_claim_review',
        title: '卖点与广告法审校',
        phase: 'pre_publish',
        roleId: 'compliance_lead',
        roleLabel: '品牌合规负责人',
        retryLimit: 2,
        rejectTargets: ['film', 'shot:1', 'shot:2', 'shot:3', 'shot:4', 'shot:5', 'shot:6'],
        checklist: [
          '极限词、认证等级、价格比较均已删除或按可核验依据手改',
          '医疗功效表述未超出备案与说明书范围',
          '销量、评价、人气类宣称均有可核验数据出处',
          '口播、字幕与画面文字口径一致，未出现新的背书词',
        ],
      },
      {
        id: 'g2_final_signoff',
        title: '终审签字 · 成片与依据',
        phase: 'final',
        roleId: 'legal',
        roleLabel: '法务',
        retryLimit: 2,
        rejectTargets: ['film', 'shot:1', 'shot:2', 'shot:3', 'shot:4', 'shot:5', 'shot:6'],
        checklist: [
          '成片台词与已通过的审校稿一致',
          '道具、画面角标与口播未新增未审表述',
          '离线验收包含合规筛查说明与免责声明',
        ],
      },
    ],
  },
  knowledge: {
    id: 'knowledge',
    sceneId: 'knowledge',
    templateId: 'knowledge-explainer',
    title: '知识口播 · 事实与口径审校表',
    summary: '数字、公式、概念边界与引用出处逐条核对；先过事实核查，再由教研审校终审。',
    roles: [
      { id: 'lecturer', label: '讲师', responsibility: '提供口径、数字来源与引用出处' },
      { id: 'fact_checker', label: '事实核查员', responsibility: '复核数字计算、概念定义与引用出处' },
      { id: 'academic_reviewer', label: '教研审校', responsibility: '终审知识点准确性、难度与表述边界' },
    ],
    gates: [
      {
        id: 'g1_fact_review',
        title: '事实与数字口径审校',
        phase: 'pre_publish',
        roleId: 'fact_checker',
        roleLabel: '事实核查员',
        retryLimit: 2,
        rejectTargets: ['film', 'shot:1', 'shot:2', 'shot:3', 'shot:4', 'shot:5', 'shot:6'],
        checklist: [
          '每个数字、公式与单位均与出处或题设一致',
          '概念定义、适用前提与边界条件完整',
          '未出现「保过」「稳赚」「绝对正确」等承诺或绝对化表述',
          '引用来源可追溯，未虚构书名、报告或专家结论',
        ],
      },
      {
        id: 'g2_final_signoff',
        title: '终审签字 · 教研口径',
        phase: 'final',
        roleId: 'academic_reviewer',
        roleLabel: '教研审校',
        retryLimit: 2,
        rejectTargets: ['film', 'shot:1', 'shot:2', 'shot:3', 'shot:4', 'shot:5', 'shot:6'],
        checklist: [
          '成片口播与字幕未新增未审知识点',
          '例题结论与推导过程已人工复算',
          '难度、节奏与受众定位符合课程说明',
        ],
      },
    ],
  },
  drama: {
    id: 'drama',
    sceneId: 'drama',
    templateId: 'short-drama-pilot',
    title: '短剧分镜 · 对白与内容安全审校表',
    summary: '角色对白归属、冲突边界与平台内容安全逐条核对；先过内容安全审校，再由导演终审。',
    roles: [
      { id: 'screenwriter', label: '编剧', responsibility: '提供分镜脚本、角色小传与情节依据' },
      { id: 'safety_reviewer', label: '内容安全审校', responsibility: '核对暴力低俗、真实人物影射与敏感表述' },
      { id: 'drama_director', label: '导演', responsibility: '终审对白归属、表演节奏与成片质量' },
    ],
    gates: [
      {
        id: 'g1_content_review',
        title: '对白与内容安全审校',
        phase: 'pre_publish',
        roleId: 'safety_reviewer',
        roleLabel: '内容安全审校',
        retryLimit: 2,
        rejectTargets: ['film', 'shot:1', 'shot:2', 'shot:3', 'shot:4', 'shot:5', 'shot:6'],
        checklist: [
          '角色 A / B 的说话人绑定、字幕归属与画面反打一致',
          '无暴力低俗、歧视侮辱或真实人物影射改编表述',
          '医疗、金融、极限词等商业宣称按场景禁用词处理',
          '未出现诱导打赏、私下交易或站外导流表述',
        ],
      },
      {
        id: 'g2_final_signoff',
        title: '终审签字 · 导演验收',
        phase: 'final',
        roleId: 'drama_director',
        roleLabel: '导演',
        retryLimit: 2,
        rejectTargets: ['film', 'shot:1', 'shot:2', 'shot:3', 'shot:4', 'shot:5', 'shot:6'],
        checklist: [
          '成片对白顺序、停顿与四轮回合未错位',
          '双角色声线绑定未互换，字幕未串人',
          '结尾无悬空未完成情节或误导性钩子',
        ],
      },
    ],
  },
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/** 读取未附带词表的静态审校表（岗位、闸门、检查清单）。 */
function getStaticPlaybook(sceneId) {
  const id = String(sceneId || '').trim();
  return PLAYBOOKS[id] ? clone(PLAYBOOKS[id]) : null;
}

function listStaticPlaybooks() {
  return CORE_SCENES.map((id) => clone(PLAYBOOKS[id]));
}

/** 单个模板适用的禁用词：直接取合规引擎按场景解析后的词表（单一真源）。 */
function forbiddenTermsForScene(sceneId, dict = null) {
  const id = String(sceneId || '').trim();
  if (!PLAYBOOKS[id]) return [];
  const resolved = resolveRules({ sceneId: id, dict });
  return (resolved.rules || []).map((r) => ({
    word: r.word,
    category: r.category,
    categoryLabel: r.categoryLabel,
    level: r.level,
    autoFix: r.autoFix === true,
    suggestion: r.autoFix === true ? r.suggestion : '',
    handFixHint: r.autoFix === true ? '' : (r.handFixHint || ''),
    source: r.source,
  }));
}

/**
 * 取某个场景的完整审校表（静态岗位/闸门 + 合规词库按场景过滤后的禁用词）。
 * 非三大核心垂类返回 null。
 */
function getReviewPlaybook(sceneId, { dict = null } = {}) {
  const base = getStaticPlaybook(sceneId);
  if (!base) return null;
  const forbiddenTerms = forbiddenTermsForScene(sceneId, dict);
  const categoryCounts = {};
  for (const rule of forbiddenTerms) {
    categoryCounts[rule.category] = (categoryCounts[rule.category] || 0) + 1;
  }
  return {
    ...base,
    schema: PLAYBOOK_SCHEMA,
    forbiddenTerms,
    forbiddenCount: forbiddenTerms.length,
    forbiddenCategoryCounts: categoryCounts,
    categories: Object.keys(categoryCounts).map((key) => ({
      id: key,
      label: (CATEGORIES[key] && CATEGORIES[key].label) || key,
      count: categoryCounts[key],
    })),
    disclaimer: COMPLIANCE_DISCLAIMER,
  };
}

function listReviewPlaybooks({ dict = null } = {}) {
  return CORE_SCENES.map((id) => {
    const pb = getReviewPlaybook(id, { dict });
    return {
      id: pb.id,
      sceneId: pb.sceneId,
      templateId: pb.templateId,
      title: pb.title,
      summary: pb.summary,
      roleCount: pb.roles.length,
      gateCount: pb.gates.length,
      forbiddenCount: pb.forbiddenCount,
      forbiddenCategoryCounts: pb.forbiddenCategoryCounts,
      disclaimer: pb.disclaimer,
    };
  });
}

function findGate(playbook, gateId) {
  if (!playbook) return null;
  const key = String(gateId || '').trim();
  if (!key) return playbook.gates[0] || null;
  return (playbook.gates || []).find((g) => g.id === key) || null;
}

/** 根据传入角色（岗位 id 或中文岗位名）判断是否被分派到该闸门；返回 { ok, roleId, roleLabel }。 */
function resolveGateRole(playbook, gate, roleInput = '') {
  const raw = String(roleInput || '').trim();
  const gateRole = playbook.roles.find((r) => r.id === gate.roleId) || { id: gate.roleId, label: gate.roleLabel };
  if (!raw) return { ok: true, roleId: gateRole.id, roleLabel: gate.roleLabel, assignedRole: gate.roleLabel };
  const hit = playbook.roles.find((r) => r.id === raw || r.label === raw);
  if (!hit) return { ok: false, code: 'ROLE_NOT_ASSIGNED', error: `岗位「${raw}」不在「${playbook.title}」的审校岗位表中` };
  if (hit.id !== gate.roleId) {
    return { ok: false, code: 'ROLE_NOT_ASSIGNED', error: `岗位「${hit.label}」未被分派到闸门「${gate.title}」（该闸门由「${gate.roleLabel}」负责）` };
  }
  return { ok: true, roleId: hit.id, roleLabel: hit.label, assignedRole: gate.roleLabel };
}

module.exports = {
  PLAYBOOK_SCHEMA,
  CORE_SCENES,
  PLAYBOOKS,
  getStaticPlaybook,
  listStaticPlaybooks,
  forbiddenTermsForScene,
  getReviewPlaybook,
  listReviewPlaybooks,
  findGate,
  resolveGateRole,
};
