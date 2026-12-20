'use strict';
/**
 * 企业级合规违禁词预检与阻断引擎（纯函数、零依赖、离线可审计）。
 *
 * 定位（重要）：
 * - 本引擎仅是**离线词库筛查与阻断**工具，未命中不代表合规，也不构成法律意见或平台/法务最终审核。
 * - 内置 66 条词库逐条复核后分两类处置：
 *   a)「安全项」（autoFix=true，仅 4 条纯营销夸张语气词：爆款→常规款、必买→可选、抢购→选购、闭眼入→按需选择）：
 *      替换后不新增任何资质、排名、数据、功效或收益宣称，可作为桌面端快捷操作的一部分；
 *   b)「需按证据手改」（manual，其余 62 条，涉及认证/等级/排名/价格比较/功效/安全/收益承诺等）：
 *      绝不提供自动替换词、绝不参与一键批改或写入；只返回 handFixHint 人工手改指引，由用户按可核验的事实依据手改。
 * - 禁止用「换一种背书」的方式改写！例如「100%有效」不得改成「用户反馈良好」、「国家级」不得改成「国标级品质」、
 *   「销量第一」不得改成「销量靠前」——这些仍是无依据的事实宣称。既有反例已固化进回归测试。
 *
 * 能力：
 * - 分层词库：广告法极限词（ad-law）、医疗功效夸大词（medical）、金融保本承诺词（finance）；
 * - 自定义词表 JSON：增删词条、全局/按场景开关类别与词条、按场景追加词条；自定义 add 默认 manual，
 *   仅显式声明 `autoFix: true` 且提供 `suggestion` 才可一键；
 * - 结构化报告（zaowu-compliance-report-v1）：命中镜头/字段/原文片段/词条/类别/级别（block/warn）/
 *   action（auto/manual）/handFixHint/替换建议（仅安全项）/规则版本/校验时间戳/免责声明；
 * - 模式：strict 命中 block 级直接阻断；warn（默认）放行但逐条留痕供法务复核；off 跳过并如实标注 skipped。
 */

const { getOnboardingScene, normalizeSceneInputs } = require('./onboarding-scenes.cjs');

const REPORT_SCHEMA = 'zaowu-compliance-report-v1';
const RULE_VERSION = 'zaowu-compliance-cn-2026.12-v2';
const VALID_MODES = ['strict', 'warn', 'off'];
const LEVELS = ['block', 'warn'];
const COMPLIANCE_DISCLAIMER = '本报告仅为离线词库筛查结果，不构成法律意见，也不替代平台审核、法务审查或事实核验；未命中不代表合规，命中词条须结合事实依据逐条手改，请勿把筛查措辞直接对外发布。';

const CATEGORIES = {
  'ad-law': { label: '广告法极限词' },
  medical: { label: '医疗功效夸大词' },
  finance: { label: '金融保本承诺词' },
  custom: { label: '自定义词条' },
};

/** 需按证据手改词条的分类指引（绝不提供可自动写入的替换词）。 */
const CATEGORY_HAND_HINTS = {
  'ad-law-block': '请删除，或按可核验的事实依据手改（如检测报告、备案信息、具体工艺或规格参数）；不得改成其他排名、认证等级、价格比较或效果承诺。',
  'ad-law-warn': '请删除，或按可核验的销量、评价数据手改；无依据时不得改成其他销量、评价或人气宣称。',
  'medical-block': '涉及疾病治疗/预防、身体功能或疗效的表述须有可核验依据并符合医疗广告审查；请按证据手改或删除，不得改成其他功效暗示。',
  'medical-warn': '涉及身体功能或功效的表述须有可核验依据；请按证据手改或删除，不得改成其他功效暗示。',
  'finance-block': '保本、收益或低风险表述须与产品合同及风险揭示一致；请按合同原文手改，不得改成其他收益或安全承诺。',
  'finance-warn': '收益或风险表述须与产品合同及风险揭示一致；请按合同原文手改，不得改成其他收益承诺。',
  custom: '自定义词条需按事实依据与法务意见手改，系统不提供自动替换。',
};

function handFixHintFor(rule) {
  if (!rule) return CATEGORY_HAND_HINTS.custom;
  if (rule.autoFix === true) return ''; // 安全项不产生手改指引
  if (rule.handFixHint) return rule.handFixHint;
  const key = `${rule.category}-${rule.level}`;
  return CATEGORY_HAND_HINTS[key] || CATEGORY_HAND_HINTS[rule.category] || CATEGORY_HAND_HINTS.custom;
}

// 「第一」只在广告/带货语境按极限词处理；知识口播、企业培训、文章、3D 里的「第一，」「第一步」属正常叙述
const AD_ORDER_SCENES = ['ecommerce', 'drama'];

/**
 * 内置分层词库（66 条，逐条复核）：
 * - 仅 4 条带 `autoFix: true` + `suggestion`（安全项：纯营销夸张语气词，替换为中性词，不新增任何背书/数据/功效）；
 * - 其余 62 条均为需按证据手改（无 suggestion 字段，绝不提供可自动写入的替换词）。
 * 顺序与分组：广告法极限词（阻断 27 / 提示 6）、医疗功效夸大词（阻断 11 / 提示 7）、金融保本承诺词（阻断 12 / 提示 3）。
 */
const BUILTIN_RULES = [
  // ---------- 广告法极限词（阻断级，27 条）：认证/等级/排名/价格比较/安全/功效/时效类，全部需按证据手改 ----------
  { word: '国家级', category: 'ad-law', level: 'block' },
  { word: '世界级', category: 'ad-law', level: 'block' },
  { word: '最高级', category: 'ad-law', level: 'block' },
  { word: '最佳', category: 'ad-law', level: 'block' },
  { word: '顶级', category: 'ad-law', level: 'block' },
  { word: '极品', category: 'ad-law', level: 'block' },
  { word: '唯一', category: 'ad-law', level: 'block' },
  { word: '首选', category: 'ad-law', level: 'block' },
  { word: '第一品牌', category: 'ad-law', level: 'block' },
  { word: '全网第一', category: 'ad-law', level: 'block' },
  { word: '销量第一', category: 'ad-law', level: 'block' },
  { word: '排名第一', category: 'ad-law', level: 'block' },
  { word: '全国第一', category: 'ad-law', level: 'block' },
  { word: '行业第一', category: 'ad-law', level: 'block' },
  { word: '第一', category: 'ad-law', level: 'block', includeScenes: AD_ORDER_SCENES },
  { word: '绝对安全', category: 'ad-law', level: 'block' },
  { word: '绝对有效', category: 'ad-law', level: 'block' },
  { word: '100%有效', category: 'ad-law', level: 'block' },
  { word: '百分百有效', category: 'ad-law', level: 'block' },
  { word: '全网最低', category: 'ad-law', level: 'block' },
  { word: '史上最低', category: 'ad-law', level: 'block' },
  { word: '最便宜', category: 'ad-law', level: 'block' },
  { word: '万能', category: 'ad-law', level: 'block' },
  { word: '永久有效', category: 'ad-law', level: 'block' },
  { word: '秒杀全网', category: 'ad-law', level: 'block' },
  { word: '史无前例', category: 'ad-law', level: 'block' },
  { word: 'NO.1', category: 'ad-law', level: 'block' },
  // ---------- 广告法极限词（提示级，6 条）：4 条纯语气夸张词为安全项可快捷替换；2 条涉及销量/评价事实需按证据手改 ----------
  { word: '爆款', category: 'ad-law', level: 'warn', autoFix: true, suggestion: '常规款' },
  { word: '必买', category: 'ad-law', level: 'warn', autoFix: true, suggestion: '可选' },
  { word: '抢购', category: 'ad-law', level: 'warn', autoFix: true, suggestion: '选购' },
  { word: '热销', category: 'ad-law', level: 'warn' },
  { word: '零差评', category: 'ad-law', level: 'warn' },
  { word: '闭眼入', category: 'ad-law', level: 'warn', autoFix: true, suggestion: '按需选择' },

  // ---------- 医疗功效夸大词（阻断级，11 条）：全部需按证据手改 ----------
  { word: '根治', category: 'medical', level: 'block' },
  { word: '治愈', category: 'medical', level: 'block' },
  { word: '药到病除', category: 'medical', level: 'block' },
  { word: '包治百病', category: 'medical', level: 'block' },
  { word: '抗癌', category: 'medical', level: 'block' },
  { word: '防癌', category: 'medical', level: 'block' },
  { word: '降血压', category: 'medical', level: 'block' },
  { word: '降血糖', category: 'medical', level: 'block' },
  { word: '治疗失眠', category: 'medical', level: 'block' },
  { word: '无副作用', category: 'medical', level: 'block' },
  { word: '返老还童', category: 'medical', level: 'block' },
  // ---------- 医疗功效夸大词（提示级，7 条）：全部需按证据手改 ----------
  { word: '消炎', category: 'medical', level: 'warn' },
  { word: '祛疤', category: 'medical', level: 'warn' },
  { word: '生发', category: 'medical', level: 'warn' },
  { word: '提高免疫力', category: 'medical', level: 'warn' },
  { word: '增强免疫力', category: 'medical', level: 'warn' },
  { word: '减肥神药', category: 'medical', level: 'warn' },
  { word: '立竿见影', category: 'medical', level: 'warn' },

  // ---------- 金融保本承诺词（阻断级，12 条）：全部需按证据手改 ----------
  { word: '保本保息', category: 'finance', level: 'block' },
  { word: '保本', category: 'finance', level: 'block' },
  { word: '保收益', category: 'finance', level: 'block' },
  { word: '零风险', category: 'finance', level: 'block' },
  { word: '无风险', category: 'finance', level: 'block' },
  { word: '稳赚不赔', category: 'finance', level: 'block' },
  { word: '稳赚', category: 'finance', level: 'block' },
  { word: '高额回报', category: 'finance', level: 'block' },
  { word: '保证收益', category: 'finance', level: 'block' },
  { word: '承诺收益', category: 'finance', level: 'block' },
  { word: '躺赚', category: 'finance', level: 'block' },
  { word: '一夜暴富', category: 'finance', level: 'block' },
  // ---------- 金融保本承诺词（提示级，3 条）：全部需按证据手改 ----------
  { word: '高收益', category: 'finance', level: 'warn' },
  { word: '翻倍', category: 'finance', level: 'warn' },
  { word: '保底', category: 'finance', level: 'warn' },
];

const FIELD_LABELS = {
  brand: '品牌名',
  title: '标题 / 商品名',
  spec: '规格 / 容量',
  roleA: '角色 A',
  roleB: '角色 B',
};

function categoryLabel(category, customLabel = '') {
  if (customLabel) return customLabel;
  return (CATEGORIES[category] && CATEGORIES[category].label) || category || '自定义词条';
}

function normalizeMode(mode, fallback = 'warn') {
  const raw = String(mode === undefined || mode === null || mode === '' ? fallback : mode).trim().toLowerCase();
  return VALID_MODES.includes(raw) ? raw : '';
}

function complianceError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * 校验并规范化自定义词表对象。
 * 安全默认：自定义 add/extraRules 默认 `autoFix=false`（需按证据手改），即使提供了 suggestion 也不会自动写入；
 * 仅显式 `autoFix: true` 且提供非空 `suggestion` 时才标记为可一键的安全项；未声明 autoFix 时 suggestion 被丢弃（防止把新背书带进一键批改）。
 */
function normalizeCustomDict(input) {
  if (input === null || input === undefined || input === '') return null;
  let raw = input;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch (e) { throw complianceError('COMPLIANCE_DICT_INVALID', `自定义词表不是合法 JSON：${e.message}`); }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw complianceError('COMPLIANCE_DICT_INVALID', '自定义词表必须是 JSON 对象');
  if (raw.__normalized === true) return raw; // 已规范化对象直接复用（保证幂等，避免 add 词条被重复当成 remove）
  const out = { version: '', add: [], globalRemove: [], disabledCategories: [], scenes: {} };
  Object.defineProperty(out, '__normalized', { value: true, enumerable: false });
  if (raw.version !== undefined) out.version = String(raw.version || '').trim().slice(0, 64);
  const normRule = (r, where) => {
    if (!r || typeof r !== 'object') throw complianceError('COMPLIANCE_DICT_INVALID', `${where} 词条必须是对象`);
    const word = String(r.word || '').trim();
    if (!word) throw complianceError('COMPLIANCE_DICT_INVALID', `${where} 词条缺少 word`);
    if (word.length > 40) throw complianceError('COMPLIANCE_DICT_INVALID', `${where} 词条过长（≤40 字）：${word.slice(0, 12)}…`);
    const category = String(r.category || 'custom').trim().slice(0, 32) || 'custom';
    const levelRaw = String(r.level || 'warn').trim().toLowerCase();
    if (!LEVELS.includes(levelRaw)) throw complianceError('COMPLIANCE_DICT_INVALID', `${where} 词条 ${word} 的 level 只能是 block 或 warn`);
    const suggestion = String(r.suggestion || '').trim().slice(0, 60);
    const autoFix = r.autoFix === true && suggestion.length > 0;
    const rule = { word, category, level: levelRaw, custom: true, autoFix, suggestion: autoFix ? suggestion : '' };
    if (!autoFix) {
      const hint = String(r.handFixHint || '').trim().slice(0, 160);
      if (hint) rule.handFixHint = hint;
    }
    if (r.categoryLabel) rule.categoryLabel = String(r.categoryLabel).trim().slice(0, 32);
    if (Array.isArray(r.scenes) && r.scenes.length) rule.includeScenes = r.scenes.map((x) => String(x).trim()).filter(Boolean);
    if (Array.isArray(r.excludeScenes) && r.excludeScenes.length) rule.excludeScenes = r.excludeScenes.map((x) => String(x).trim()).filter(Boolean);
    return rule;
  };
  if (raw.add !== undefined) {
    if (!Array.isArray(raw.add)) throw complianceError('COMPLIANCE_DICT_INVALID', '自定义词表 add 必须是数组');
    out.add = raw.add.map((r, i) => normRule(r, `add[${i}]`));
  }
  if (raw.remove !== undefined) {
    if (!Array.isArray(raw.remove)) throw complianceError('COMPLIANCE_DICT_INVALID', '自定义词表 remove 必须是数组');
    for (const item of raw.remove) {
      if (typeof item === 'string' && item.trim()) out.globalRemove.push(item.trim());
      else if (item && typeof item === 'object' && String(item.word || '').trim()) {
        if (item.sceneId) {
          const sid = String(item.sceneId).trim();
          if (!out.scenes[sid]) out.scenes[sid] = { disabledCategories: [], disabledWords: [], extraRules: [], enabled: null };
          out.scenes[sid].disabledWords.push(String(item.word).trim());
        } else out.globalRemove.push(String(item.word).trim());
      } else throw complianceError('COMPLIANCE_DICT_INVALID', 'remove 项只能是词条字符串或 { word, sceneId } 对象');
    }
  }
  if (raw.disabledCategories !== undefined) {
    if (!Array.isArray(raw.disabledCategories)) throw complianceError('COMPLIANCE_DICT_INVALID', 'disabledCategories 必须是数组');
    out.disabledCategories = raw.disabledCategories.map((x) => String(x).trim()).filter(Boolean);
  }
  if (raw.scenes !== undefined) {
    if (!raw.scenes || typeof raw.scenes !== 'object' || Array.isArray(raw.scenes)) throw complianceError('COMPLIANCE_DICT_INVALID', 'scenes 必须是对象（按场景开关）');
    for (const [sid, cfg] of Object.entries(raw.scenes)) {
      if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw complianceError('COMPLIANCE_DICT_INVALID', `scenes.${sid} 必须是对象`);
      const slot = out.scenes[sid] || { disabledCategories: [], disabledWords: [], extraRules: [], enabled: null };
      if (cfg.enabled === false) slot.enabled = false;
      else if (cfg.enabled === true) slot.enabled = true;
      if (Array.isArray(cfg.disabledCategories)) slot.disabledCategories.push(...cfg.disabledCategories.map((x) => String(x).trim()).filter(Boolean));
      if (Array.isArray(cfg.disabledWords)) slot.disabledWords.push(...cfg.disabledWords.map((x) => String(x).trim()).filter(Boolean));
      if (Array.isArray(cfg.extraRules)) slot.extraRules.push(...cfg.extraRules.map((r, i) => normRule(r, `scenes.${sid}.extraRules[${i}]`)));
      out.scenes[sid] = slot;
    }
  }
  return out;
}

/** 仅在真实 Node 运行时惰性读取文件，避免浏览器/Vite 打包出现 Module "fs" has been externalized 警告。 */
function getNodeFs() {
  if (typeof process === 'undefined' || !process.versions || !process.versions.node) {
    return null;
  }
  if (typeof process.getBuiltinModule === 'function') {
    const mod = process.getBuiltinModule('fs');
    if (mod && typeof mod.readFileSync === 'function') return mod;
  }
  try {
    const req = typeof require === 'function' ? require : null;
    if (!req) return null;
    const modName = ['f', 's'].join('');
    return req(modName);
  } catch {
    return null;
  }
}

/** 读取自定义词表 JSON 文件；不存在/解析失败抛出带 code 的错误。 */
function loadComplianceDict(dictPath, { fsImpl = null } = {}) {
  if (!dictPath) return null;
  const fsMod = fsImpl || getNodeFs();
  if (!fsMod || typeof fsMod.readFileSync !== 'function') {
    throw complianceError('COMPLIANCE_FS_UNAVAILABLE', '当前环境不支持读取本地自定义词表文件，请改用 dict 对象传入');
  }
  let text;
  try {
    text = fsMod.readFileSync(String(dictPath), 'utf8');
  } catch (e) {
    throw complianceError('COMPLIANCE_DICT_INVALID', `无法读取自定义词表：${dictPath}（${e.message}）`);
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch (e) { throw complianceError('COMPLIANCE_DICT_INVALID', `自定义词表不是合法 JSON：${e.message}`); }
  return normalizeCustomDict(parsed);
}

// ---------- 语义 / 多模态合规钩子（可由企业外部风控或 VLM 审核插件注册） ----------
const semanticHooks = [];

function registerSemanticHook(hook) {
  if (!hook || typeof hook.evaluate !== 'function') {
    throw complianceError('COMPLIANCE_HOOK_INVALID', '合规钩子必须包含 evaluate(payload) 函数');
  }
  const entry = {
    id: String(hook.id || `hook_${semanticHooks.length + 1}`).trim(),
    kind: ['semantic', 'multimodal', 'policy'].includes(hook.kind) ? hook.kind : 'semantic',
    description: String(hook.description || '').trim(),
    evaluate: hook.evaluate,
  };
  const idx = semanticHooks.findIndex((h) => h.id === entry.id);
  if (idx >= 0) semanticHooks[idx] = entry;
  else semanticHooks.push(entry);
  return entry;
}

function clearSemanticHooks() {
  semanticHooks.length = 0;
}

function listSemanticHooks() {
  return semanticHooks.map(({ id, kind, description }) => ({ id, kind, description }));
}

async function evaluateSemanticHooks(payload = {}, extraHooks = []) {
  const hooks = [...semanticHooks, ...(Array.isArray(extraHooks) ? extraHooks : [])];
  const hookHits = [];
  const hookErrors = [];
  for (const h of hooks) {
    if (!h || typeof h.evaluate !== 'function') continue;
    try {
      const res = await h.evaluate(payload);
      const list = Array.isArray(res) ? res : (Array.isArray(res?.hits) ? res.hits : []);
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const level = LEVELS.includes(item.level) ? item.level : 'warn';
        hookHits.push({
          shotNo: Number(item.shotNo) || 0,
          field: String(item.field || h.kind || 'semantic'),
          fieldLabel: String(item.fieldLabel || `语义/多模态审校（${h.id || 'hook'}）`),
          word: String(item.word || item.label || item.reason || '语义风险项'),
          category: String(item.category || 'custom'),
          categoryLabel: String(item.categoryLabel || (h.kind === 'multimodal' ? '多模态画面风险' : '语义风控风险')),
          level,
          action: 'manual',
          autoFix: false,
          suggestion: '',
          handFixHint: String(item.handFixHint || '请结合语义与画面证据人工复核手改，系统不自动替换。'),
          snippet: String(item.snippet || ''),
          index: 0,
          textLength: 0,
          source: `hook:${h.id || 'custom'}`,
          confidence: Number.isFinite(Number(item.confidence)) ? Number(item.confidence) : null,
        });
      }
    } catch (err) {
      hookErrors.push({ id: h.id || 'custom', error: err?.message || String(err) });
    }
  }
  return { hits: hookHits, errors: hookErrors, hookCount: hooks.length };
}

async function checkComplianceWithHooks({
  sceneId = 'ecommerce',
  inputs = {},
  mode = 'warn',
  dict = null,
  checkedAt = '',
  mediaRefs = [],
  hooks = [],
} = {}) {
  const baseReport = checkCompliance({ sceneId, inputs, mode, dict, checkedAt });
  if (baseReport.status === 'skipped') return { ...baseReport, hookResults: { hookCount: 0, errors: [] } };
  const hookRes = await evaluateSemanticHooks({ sceneId, inputs, mediaRefs, baseReport }, hooks);
  if (hookRes.hits.length === 0) {
    return { ...baseReport, hookResults: { hookCount: hookRes.hookCount, errors: hookRes.errors } };
  }
  const mergedHits = [...baseReport.hits, ...hookRes.hits];
  const blockCount = mergedHits.filter((h) => h.level === 'block').length;
  const warnCount = mergedHits.filter((h) => h.level === 'warn').length;
  const autoFixableCount = mergedHits.filter((h) => h.autoFix === true).length;
  const manualFixRequiredCount = mergedHits.length - autoFixableCount;
  const allowed = !(baseReport.mode === 'strict' && blockCount > 0);
  const status = !allowed ? 'blocked' : (mergedHits.length ? 'warn' : 'pass');
  const report = {
    ...baseReport,
    status,
    passed: mergedHits.length === 0,
    allowed,
    blockCount,
    warnCount,
    totalHits: mergedHits.length,
    autoFixableCount,
    manualFixRequiredCount,
    hits: mergedHits,
    hookResults: { hookCount: hookRes.hookCount, errors: hookRes.errors },
  };
  report.summaryText = buildSummaryText(report);
  return report;
}

// ---------- 国家《人工智能生成合成内容标识办法》显性 + 隐性双标识 ----------
const AIGC_REGULATION_SPEC = Object.freeze({
  regulation: '《人工智能生成合成内容标识办法》',
  effectiveStandard: 'GB 45438-2025 / C2PA-XMP-Compatible',
  defaultLabel: 'AI生成',
  defaultExplicitNotice: '本内容由人工智能生成合成',
  metadataKey: 'zaowu_aigc_manifest',
});

function buildAigcComplianceBadge({
  label = AIGC_REGULATION_SPEC.defaultLabel,
  position = 'bottom-right',
  opacity = 0.72,
  enabled = true,
} = {}) {
  const safePos = ['top-left', 'top-right', 'bottom-left', 'bottom-right'].includes(position) ? position : 'bottom-right';
  const safeOpacity = Math.max(0.3, Math.min(1, Number(opacity) || 0.72));
  return {
    enabled: enabled !== false,
    type: 'explicit',
    label: String(label || AIGC_REGULATION_SPEC.defaultLabel).trim() || AIGC_REGULATION_SPEC.defaultLabel,
    notice: AIGC_REGULATION_SPEC.defaultExplicitNotice,
    position: safePos,
    opacity: safeOpacity,
    minHeightRatio: 0.05,
    regulation: AIGC_REGULATION_SPEC.regulation,
  };
}

function buildAigcMetadataManifest({
  producer = 'ZaoWu',
  provider = '',
  modelId = '',
  contentId = '',
  contentType = 'video',
  generatedAt = new Date().toISOString(),
  propagated = false,
  reservedCode1 = '',
  reservedCode2 = '',
  explicitBadge = null,
} = {}) {
  const manifest = {
    schema: 'zaowu-aigc-manifest-v1',
    standard: AIGC_REGULATION_SPEC.effectiveStandard,
    regulation: AIGC_REGULATION_SPEC.regulation,
    label: '1', // 1 = 人工智能生成合成
    contentProducer: String(producer || 'ZaoWu'),
    produceId: String(contentId || `zw-${Date.now().toString(36)}`),
    provider: String(provider || ''),
    modelId: String(modelId || ''),
    contentType: String(contentType || 'video'),
    generatedAt: String(generatedAt || new Date().toISOString()),
    contentPropagator: propagated ? String(producer || 'ZaoWu') : '',
    propagateId: propagated ? String(contentId || '') : '',
    reservedCode1: String(reservedCode1 || ''),
    reservedCode2: String(reservedCode2 || ''),
    explicitBadge: explicitBadge || buildAigcComplianceBadge(),
    c2paAssertion: {
      label: 'c2pa.actions',
      action: 'c2pa.created',
      digitalSourceType: 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia',
      softwareAgent: String(producer || 'ZaoWu'),
    },
    xmp: {
      'aigc:Label': '1',
      'aigc:ContentProducer': String(producer || 'ZaoWu'),
      'aigc:ProduceID': String(contentId || ''),
      'aigc:Standard': AIGC_REGULATION_SPEC.effectiveStandard,
    },
  };
  return manifest;
}

function buildFfmpegAigcMetadataArgs(manifestInput = {}) {
  const manifest = manifestInput && manifestInput.schema === 'zaowu-aigc-manifest-v1'
    ? manifestInput
    : buildAigcMetadataManifest(manifestInput);
  const serialized = JSON.stringify(manifest);
  const xmpCompact = JSON.stringify(manifest.xmp || {});
  return [
    '-metadata', `zaowu_aigc_manifest=${serialized}`,
    '-metadata', `comment=AIGC:${serialized}`,
    '-metadata', `aigc_label=${manifest.label}`,
    '-metadata', `xmp_aigc=${xmpCompact}`,
    '-metadata', `c2pa_source_type=${manifest.c2paAssertion.digitalSourceType}`,
  ];
}

function ruleAppliesToScene(rule, sceneId) {
  if (Array.isArray(rule.includeScenes) && rule.includeScenes.length && !rule.includeScenes.includes(sceneId)) return false;
  if (Array.isArray(rule.excludeScenes) && rule.excludeScenes.includes(sceneId)) return false;
  return true;
}

/** 合并内置规则与自定义词表，返回当前场景生效的规则集合。 */
function resolveRules({ sceneId = 'ecommerce', dict = null } = {}) {
  const custom = normalizeCustomDict(dict);
  const scene = custom && custom.scenes[sceneId] ? custom.scenes[sceneId] : null;
  const disabledGlobal = new Set((custom && custom.disabledCategories) || []);
  const disabledScene = new Set((scene && scene.disabledCategories) || []);
  const removedGlobal = new Set((custom && custom.globalRemove || []).map((w) => w.toLowerCase()));
  const removedScene = new Set((scene && scene.disabledWords || []).map((w) => w.toLowerCase()));

  const merged = [];
  const pushRule = (rule) => {
    const cat = rule.category;
    const lw = rule.word.toLowerCase();
    if (disabledGlobal.has(cat) || disabledScene.has(cat)) return;
    if (!ruleAppliesToScene(rule, sceneId)) return;
    if (removedScene.has(lw)) return;
    if (rule.custom) {
      // 自定义 add / 场景专属词条：与已有同名词合并覆盖（不论类别），词表版本决定最终口径
      const idx = merged.findIndex((r) => r.word.toLowerCase() === lw);
      if (idx >= 0) merged[idx] = { ...rule, source: 'custom' };
      else merged.push({ ...rule, source: 'custom' });
      return;
    }
    if (removedGlobal.has(lw)) return;
    if (merged.some((r) => r.word.toLowerCase() === lw && r.category === cat)) return;
    merged.push({ ...rule, source: 'builtin' });
  };
  for (const r of BUILTIN_RULES) pushRule({ ...r, custom: false });
  if (custom) {
    for (const r of custom.add) pushRule(r);
    if (scene) for (const r of scene.extraRules) pushRule(r);
  }
  return {
    rules: merged.map((r) => {
      const autoFix = r.autoFix === true && Boolean(r.suggestion);
      return {
        word: r.word, category: r.category, categoryLabel: categoryLabel(r.category, r.categoryLabel),
        level: r.level, autoFix, suggestion: autoFix ? String(r.suggestion) : '',
        handFixHint: autoFix ? '' : handFixHintFor(r), source: r.source,
      };
    }),
    sceneEnabled: !(scene && scene.enabled === false),
    dictSummary: describeCustomDict(custom),
  };
}

function describeCustomDict(custom) {
  if (!custom) return { source: 'builtin', customVersion: '', added: 0, removed: 0, disabledCategories: [], scenes: {} };
  const scenes = {};
  for (const [sid, cfg] of Object.entries(custom.scenes || {})) {
    scenes[sid] = { enabled: cfg.enabled !== false, disabledCategories: [...cfg.disabledCategories], disabledWords: [...cfg.disabledWords], extraRules: cfg.extraRules.length };
  }
  return {
    source: 'builtin+custom', customVersion: custom.version || '',
    added: custom.add.length + Object.values(scenes).reduce((sum, s) => sum + s.extraRules, 0),
    removed: custom.globalRemove.length + Object.values(scenes).reduce((sum, s) => sum + s.disabledWords.length, 0),
    disabledCategories: [...custom.disabledCategories], scenes,
  };
}

function fieldLabelFor(field, shotNo) {
  if (field === 'line') return `第 ${shotNo} 镜台词`;
  return FIELD_LABELS[field] || field;
}

/** 提取参与预检的文本字段：品牌、标题、规格、双角色名（短剧）与 6 镜台词（已按当前输入规范化）。 */
function extractComplianceFields({ sceneId = 'ecommerce', inputs = {}, shots = null } = {}) {
  const scene = getOnboardingScene(sceneId);
  const clean = normalizeSceneInputs(scene.id, inputs || {});
  const fields = [];
  fields.push({ shotNo: 0, field: 'brand', fieldLabel: fieldLabelFor('brand'), text: clean.brand || '' });
  fields.push({ shotNo: 0, field: 'title', fieldLabel: fieldLabelFor('title'), text: clean.title || '' });
  if (scene.specDefault || clean.spec) fields.push({ shotNo: 0, field: 'spec', fieldLabel: fieldLabelFor('spec'), text: clean.spec || '' });
  if (scene.id === 'drama' && clean.roles) {
    fields.push({ shotNo: 0, field: 'roleA', fieldLabel: fieldLabelFor('roleA'), text: clean.roles.a || '' });
    fields.push({ shotNo: 0, field: 'roleB', fieldLabel: fieldLabelFor('roleB'), text: clean.roles.b || '' });
  }
  const lines = Array.isArray(shots) && shots.length === 6
    ? shots.map((s) => String((s && (s.subtitle || s.narration)) || ''))
    : clean.lines;
  for (let i = 0; i < 6; i += 1) {
    fields.push({ shotNo: i + 1, field: `line${i + 1}`, baseField: 'line', fieldLabel: fieldLabelFor('line', i + 1), text: lines[i] || '' });
  }
  return { sceneId: scene.id, clean, lines, fields };
}

function snippetAround(text, index, length, radius = 10) {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + length + radius);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

/**
 * 在单个文本中查找命中（大小写不敏感、最长优先、重叠去重）。
 * 返回 [{ index, end, rule }]。
 */
function findHitsInText(text, rules) {
  const raw = String(text || '');
  if (!raw) return [];
  const lower = raw.toLowerCase();
  const candidates = [];
  rules.forEach((rule, ri) => {
    const needle = String(rule.word || '').toLowerCase();
    if (!needle) return;
    let from = 0;
    while (from <= lower.length - needle.length) {
      const idx = lower.indexOf(needle, from);
      if (idx < 0) break;
      candidates.push({ start: idx, end: idx + needle.length, ruleIndex: ri });
      from = idx + Math.max(1, needle.length);
    }
  });
  candidates.sort((a, b) => (a.start - b.start) || ((b.end - b.start) - (a.end - a.start)));
  const chosen = [];
  for (const c of candidates) {
    if (chosen.some((x) => c.start < x.end && c.end > x.start)) continue;
    chosen.push(c);
  }
  chosen.sort((a, b) => a.start - b.start);
  return chosen.map((c) => ({ index: c.start, end: c.end, rule: rules[c.ruleIndex] }));
}

/**
 * 仅把文本中「安全项」（rule.autoFix === true 且有 suggestion）替换为中性词；需按证据手改的命中原样保留。
 * 不重叠、保序；未经显式 autoFix 的规则绝不会被写入任何替换词。
 */
function applyRuleReplacements(text, rules) {
  const raw = String(text || '');
  const hits = findHitsInText(raw, rules);
  if (!hits.length) return { text: raw, changes: [] };
  let out = '';
  let cursor = 0;
  const changes = [];
  for (const h of hits) {
    if (!h.rule.autoFix || !h.rule.suggestion) continue; // 需按证据手改：不改原文，不生成替换词
    out += raw.slice(cursor, h.index) + h.rule.suggestion;
    changes.push({ word: h.rule.word, replacement: h.rule.suggestion, index: h.index, autoFix: true });
    cursor = h.end;
  }
  if (!changes.length) return { text: raw, changes: [] };
  out += raw.slice(cursor);
  return { text: out, changes };
}

function buildSummaryText(report) {
  const manual = Number(report.manualFixRequiredCount) || 0;
  const auto = Number(report.autoFixableCount) || 0;
  if (report.status === 'skipped') {
    const why = report.skippedReason === 'scene_disabled'
      ? '合规词库筛查已跳过：自定义词表关闭了该场景'
      : '合规词库筛查已跳过：当前模式为 off（不筛查）';
    return `${why}（仅为词库筛查，未命中不代表合规）`;
  }
  const head = report.status === 'pass'
    ? '合规词库筛查通过：未命中内置词库词条（仅为词库筛查，未命中不代表合规）'
    : (report.status === 'blocked'
      ? `合规词库筛查阻断（strict）：命中 ${report.blockCount} 条阻断级、${report.warnCount} 条提示级词条（需按证据手改 ${manual} 条、可安全快捷替换 ${auto} 条）`
      : `合规词库筛查提示：命中 ${report.blockCount} 条阻断级、${report.warnCount} 条提示级词条（需按证据手改 ${manual} 条、可安全快捷替换 ${auto} 条），需人工复核`);
  const first = report.hits[0];
  const firstNote = first
    ? (first.autoFix ? `，可安全快捷替换为「${first.suggestion}」` : '，需按证据手改，不会自动改写')
    : '';
  const detail = first
    ? `；首条：${first.fieldLabel}「${first.snippet}」含「${first.word}」（${first.categoryLabel} · ${first.level === 'block' ? '阻断' : '提示'}${firstNote}）`
    : '';
  return `${head}（${report.fieldCount} 个字段 · 规则版本 ${report.ruleVersion}）${detail}。仅为词库筛查，未命中不代表合规。`;
}

/**
 * 执行合规词库筛查（只读）。
 * @param {object} opts
 * @param {string} opts.sceneId 场景 id
 * @param {object} opts.inputs 场景输入（brand/title/spec/lines/...）
 * @param {string} [opts.mode] strict | warn | off（默认 warn）
 * @param {object|string|null} [opts.dict] 自定义词表对象或 JSON 字符串
 * @param {string} [opts.checkedAt] 固定校验时间戳（可选）
 */
function checkCompliance({ sceneId = 'ecommerce', inputs = {}, mode = 'warn', dict = null, checkedAt = '' } = {}) {
  const scene = getOnboardingScene(sceneId);
  const normalizedMode = normalizeMode(mode);
  if (!normalizedMode) {
    throw complianceError('BAD_COMPLIANCE_MODE', `合规模式只能是 strict / warn / off（实际：${mode}）`);
  }
  const custom = normalizeCustomDict(dict);
  const resolved = resolveRules({ sceneId: scene.id, dict: custom });
  const { fields } = extractComplianceFields({ sceneId: scene.id, inputs });
  const stamp = checkedAt || new Date().toISOString();
  const ruleVersion = custom && custom.version ? `${RULE_VERSION}+${custom.version}` : RULE_VERSION;
  const base = {
    schema: REPORT_SCHEMA,
    ruleVersion,
    checkedAt: stamp,
    mode: normalizedMode,
    sceneId: scene.id,
    fieldsChecked: fields.map((f) => (f.baseField === 'line' ? `shot${f.shotNo}.line` : f.field)),
    fieldCount: fields.length,
    dict: resolved.dictSummary,
    disclaimer: COMPLIANCE_DISCLAIMER,
    screeningOnly: true,
    legalAdvice: false,
    autoFixScope: '安全项仅限纯营销夸张语气词（爆款/必买/抢购/闭眼入）；其余词条一律不自动改写，须按证据手改',
  };
  if (normalizedMode === 'off' || !resolved.sceneEnabled) {
    const skippedReason = !resolved.sceneEnabled ? 'scene_disabled' : 'mode_off';
    const skipped = {
      ...base, status: 'skipped', passed: true, allowed: true, skipped: true, skippedReason,
      blockCount: 0, warnCount: 0, totalHits: 0, autoFixableCount: 0, manualFixRequiredCount: 0,
      hits: [], suggestions: [], summaryText: '',
    };
    skipped.summaryText = buildSummaryText(skipped);
    return skipped;
  }

  const hits = [];
  const suggestions = [];
  for (const f of fields) {
    const found = findHitsInText(f.text, resolved.rules);
    if (!found.length) continue;
    const fieldId = f.baseField === 'line' ? `line${f.shotNo}` : f.field;
    for (const h of found) {
      const autoFix = h.rule.autoFix === true && Boolean(h.rule.suggestion);
      hits.push({
        shotNo: f.shotNo,
        field: fieldId,
        fieldLabel: f.fieldLabel,
        word: h.rule.word,
        category: h.rule.category,
        categoryLabel: h.rule.categoryLabel,
        level: h.rule.level,
        action: autoFix ? 'auto' : 'manual',
        autoFix,
        suggestion: autoFix ? h.rule.suggestion : '',
        handFixHint: autoFix ? '' : (h.rule.handFixHint || handFixHintFor(h.rule)),
        snippet: snippetAround(f.text, h.index, h.end - h.index),
        index: h.index,
        textLength: f.text.length,
        source: h.rule.source,
      });
    }
    const replaced = applyRuleReplacements(f.text, resolved.rules);
    const autoChanges = [];
    for (const c of replaced.changes) {
      const prev = autoChanges.find((m) => m.word === c.word && m.replacement === c.replacement);
      if (prev) prev.count += 1;
      else autoChanges.push({ word: c.word, replacement: c.replacement, count: 1 });
    }
    const manualChanges = [];
    for (const h of found) {
      if (h.rule.autoFix === true && h.rule.suggestion) continue;
      const hint = h.rule.handFixHint || handFixHintFor(h.rule);
      const prev = manualChanges.find((m) => m.word === h.rule.word && m.level === h.rule.level);
      if (prev) prev.count += 1;
      else manualChanges.push({ word: h.rule.word, level: h.rule.level, handFixHint: hint, count: 1 });
    }
    suggestions.push({
      shotNo: f.shotNo,
      field: fieldId,
      fieldLabel: f.fieldLabel,
      before: f.text,
      after: replaced.text,
      changed: replaced.text !== f.text,
      autoChanges,
      manualChanges,
      needsManualFix: manualChanges.length > 0,
      autoFixableCount: found.filter((h) => h.rule.autoFix === true && h.rule.suggestion).length,
      manualFixRequiredCount: found.filter((h) => !(h.rule.autoFix === true && h.rule.suggestion)).length,
    });
  }
  const blockCount = hits.filter((h) => h.level === 'block').length;
  const warnCount = hits.filter((h) => h.level === 'warn').length;
  const autoFixableCount = hits.filter((h) => h.autoFix === true).length;
  const manualFixRequiredCount = hits.length - autoFixableCount;
  const allowed = !(normalizedMode === 'strict' && blockCount > 0);
  const status = !allowed ? 'blocked' : (hits.length ? 'warn' : 'pass');
  const report = {
    ...base,
    status, passed: hits.length === 0, allowed,
    blockCount, warnCount, totalHits: hits.length, autoFixableCount, manualFixRequiredCount, hits, suggestions,
  };
  report.summaryText = buildSummaryText(report);
  return report;
}

/**
 * 生成「安全项」修复后的输入与字段清单（供 CLI 提示与桌面端快捷替换）：
 * 只替换 autoFix 的安全项；需按证据手改的命中不改原文、不纳入 fixedFields，一律列入 manualHits/manualFields 供用户手改。
 * 字段若只有需按证据手改的命中，则 fixedFields 不含该字段、fixedInputs 保持原文不变。
 */
function applyComplianceFixes({ sceneId = 'ecommerce', inputs = {}, dict = null, report = null } = {}) {
  const scene = getOnboardingScene(sceneId);
  const custom = normalizeCustomDict(dict);
  const resolved = resolveRules({ sceneId: scene.id, dict: custom });
  const clean = normalizeSceneInputs(scene.id, inputs || {});
  const baseReport = report && report.schema === REPORT_SCHEMA ? report : checkCompliance({ sceneId: scene.id, inputs: clean, mode: 'warn', dict: custom });
  const fixedFields = [];
  const manualFields = [];
  const manualHits = [];
  const fixedInputs = { ...clean, lines: [...clean.lines] };
  const processField = (field, text, shotNo, fieldLabel, applyToFixed) => {
    const found = findHitsInText(text, resolved.rules);
    if (!found.length) return;
    const manual = found.filter((h) => !(h.rule.autoFix === true && h.rule.suggestion));
    const auto = found.filter((h) => h.rule.autoFix === true && h.rule.suggestion);
    if (auto.length) {
      const rep = applyRuleReplacements(text, resolved.rules);
      applyToFixed(rep.text);
      fixedFields.push({
        field, shotNo, fieldLabel, before: text, after: rep.text, changed: rep.text !== text,
        changes: rep.changes, autoFixableCount: auto.length, manualFixRequiredCount: manual.length,
      });
    }
    if (manual.length) {
      const list = manual.map((h) => ({
        shotNo, field, fieldLabel, word: h.rule.word, category: h.rule.category, categoryLabel: h.rule.categoryLabel,
        level: h.rule.level, action: 'manual', autoFix: false, handFixHint: h.rule.handFixHint || handFixHintFor(h.rule),
        snippet: snippetAround(text, h.index, h.end - h.index),
      }));
      manualHits.push(...list);
      manualFields.push({ field, shotNo, fieldLabel, before: text, hits: list });
    }
  };
  for (const field of ['brand', 'title', 'spec']) {
    processField(field, clean[field] || '', 0, fieldLabelFor(field), (next) => { fixedInputs[field] = next; });
  }
  for (let i = 0; i < 6; i += 1) {
    processField(`line${i + 1}`, clean.lines[i] || '', i + 1, fieldLabelFor('line', i + 1), (next) => { fixedInputs.lines[i] = next; });
  }
  return {
    ok: true,
    found: baseReport.totalHits > 0 || fixedFields.length > 0 || manualHits.length > 0,
    autoChanged: fixedFields.length > 0,
    fixedInputs,
    fixedFields,
    manualFields,
    manualHits,
    autoFixableCount: fixedFields.reduce((sum, f) => sum + (Number(f.autoFixableCount) || 0), 0),
    manualFixRequiredCount: manualHits.length,
    report: baseReport,
    disclaimer: COMPLIANCE_DISCLAIMER,
  };
}

function summarizeComplianceReport(report) {
  if (!report || typeof report !== 'object') {
    return {
      available: false, status: 'unavailable', summaryText: '未随包提供合规预检报告', ruleVersion: '', mode: '', totalHits: 0, blockCount: 0, warnCount: 0,
      autoFixableCount: 0, manualFixRequiredCount: 0, checkedAt: '', disclaimer: COMPLIANCE_DISCLAIMER,
    };
  }
  return {
    available: true,
    status: report.status || '',
    summaryText: report.summaryText || '',
    ruleVersion: report.ruleVersion || '',
    mode: report.mode || '',
    sceneId: report.sceneId || '',
    totalHits: Number(report.totalHits) || 0,
    blockCount: Number(report.blockCount) || 0,
    warnCount: Number(report.warnCount) || 0,
    autoFixableCount: Number(report.autoFixableCount) || 0,
    manualFixRequiredCount: Number(report.manualFixRequiredCount) || 0,
    checkedAt: report.checkedAt || '',
    disclaimer: report.disclaimer || COMPLIANCE_DISCLAIMER,
    hits: Array.isArray(report.hits) ? report.hits : [],
    dict: report.dict || null,
  };
}

module.exports = {
  REPORT_SCHEMA,
  RULE_VERSION,
  VALID_MODES,
  LEVELS,
  CATEGORIES,
  CATEGORY_HAND_HINTS,
  COMPLIANCE_DISCLAIMER,
  BUILTIN_RULES,
  handFixHintFor,
  normalizeMode,
  normalizeCustomDict,
  loadComplianceDict,
  resolveRules,
  extractComplianceFields,
  findHitsInText,
  applyRuleReplacements,
  checkCompliance,
  checkComplianceWithHooks,
  registerSemanticHook,
  clearSemanticHooks,
  listSemanticHooks,
  evaluateSemanticHooks,
  applyComplianceFixes,
  summarizeComplianceReport,
  AIGC_REGULATION_SPEC,
  buildAigcComplianceBadge,
  buildAigcMetadataManifest,
  buildFfmpegAigcMetadataArgs,
};
