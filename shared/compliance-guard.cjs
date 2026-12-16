'use strict';
/**
 * 企业级合规违禁词预检与阻断引擎（纯函数、零依赖、离线可审计）。
 *
 * 能力：
 * - 内置分层词库：广告法极限词（ad-law）、医疗功效夸大词（medical）、金融保本承诺词（finance），每条含级别 block / warn 与替换建议；
 * - 自定义词表 JSON：增删词条、覆盖级别/建议、全局或按场景关闭类别/词条、按场景追加专属词条；
 * - 检测品牌、品名、规格与 6 镜台词（以及短剧双角色名），输出结构化合规报告（命中镜头、字段、原文片段、命中词条、类别、级别、替换建议、规则版本、校验时间戳）；
 * - 建议替换（applyComplianceFixes）供 CLI / 桌面端一键采用，替换后再次检测不再命中。
 *
 * 模式：
 * - strict：命中任一 block 级词条直接阻断（allowed=false，status='blocked'）；
 * - warn（默认）：全部放行但写入逐条命中记录，供法务/甲方签字复核（有命中时 status='warn'）；
 * - off：跳过预检（status='skipped'）。
 */

const { getOnboardingScene, normalizeSceneInputs } = require('./onboarding-scenes.cjs');

const REPORT_SCHEMA = 'zaowu-compliance-report-v1';
const RULE_VERSION = 'zaowu-compliance-cn-2026.12-v1';
const VALID_MODES = ['strict', 'warn', 'off'];
const LEVELS = ['block', 'warn'];

const CATEGORIES = {
  'ad-law': { label: '广告法极限词' },
  medical: { label: '医疗功效夸大词' },
  finance: { label: '金融保本承诺词' },
  custom: { label: '自定义词条' },
};

// 「第一」只在广告/带货语境按极限词处理；知识口播、企业培训、文章、3D 里的「第一，」「第一步」属正常叙述
const AD_ORDER_SCENES = ['ecommerce', 'drama'];

/** 内置分层词库。word 按长度优先匹配；suggestion 替换后不得再次命中词库。 */
const BUILTIN_RULES = [
  // ---------- 广告法极限词（阻断级） ----------
  { word: '国家级', category: 'ad-law', level: 'block', suggestion: '国标级品质' },
  { word: '世界级', category: 'ad-law', level: 'block', suggestion: '国际水准' },
  { word: '最高级', category: 'ad-law', level: 'block', suggestion: '高配' },
  { word: '最佳', category: 'ad-law', level: 'block', suggestion: '优选' },
  { word: '顶级', category: 'ad-law', level: 'block', suggestion: '高阶' },
  { word: '极品', category: 'ad-law', level: 'block', suggestion: '精选' },
  { word: '唯一', category: 'ad-law', level: 'block', suggestion: '少有' },
  { word: '首选', category: 'ad-law', level: 'block', suggestion: '优先选择' },
  { word: '第一品牌', category: 'ad-law', level: 'block', suggestion: '优选品牌' },
  { word: '全网第一', category: 'ad-law', level: 'block', suggestion: '人气靠前' },
  { word: '销量第一', category: 'ad-law', level: 'block', suggestion: '销量靠前' },
  { word: '排名第一', category: 'ad-law', level: 'block', suggestion: '排名靠前' },
  { word: '全国第一', category: 'ad-law', level: 'block', suggestion: '广受好评' },
  { word: '行业第一', category: 'ad-law', level: 'block', suggestion: '行业靠前' },
  { word: '第一', category: 'ad-law', level: 'block', suggestion: '优选', includeScenes: AD_ORDER_SCENES },
  { word: '绝对安全', category: 'ad-law', level: 'block', suggestion: '安心使用' },
  { word: '绝对有效', category: 'ad-law', level: 'block', suggestion: '反馈良好' },
  { word: '100%有效', category: 'ad-law', level: 'block', suggestion: '用户反馈良好' },
  { word: '百分百有效', category: 'ad-law', level: 'block', suggestion: '用户反馈良好' },
  { word: '全网最低', category: 'ad-law', level: 'block', suggestion: '高性价比优选' },
  { word: '史上最低', category: 'ad-law', level: 'block', suggestion: '限时优惠' },
  { word: '最便宜', category: 'ad-law', level: 'block', suggestion: '实惠优选' },
  { word: '万能', category: 'ad-law', level: 'block', suggestion: '多用途' },
  { word: '永久有效', category: 'ad-law', level: 'block', suggestion: '长期可用' },
  { word: '秒杀全网', category: 'ad-law', level: 'block', suggestion: '限时活动' },
  { word: '史无前例', category: 'ad-law', level: 'block', suggestion: '别具匠心' },
  { word: 'NO.1', category: 'ad-law', level: 'block', suggestion: '人气款' },
  // ---------- 广告法极限词（提示级） ----------
  { word: '爆款', category: 'ad-law', level: 'warn', suggestion: '人气款' },
  { word: '必买', category: 'ad-law', level: 'warn', suggestion: '推荐入手' },
  { word: '抢购', category: 'ad-law', level: 'warn', suggestion: '选购' },
  { word: '热销', category: 'ad-law', level: 'warn', suggestion: '人气' },
  { word: '零差评', category: 'ad-law', level: 'warn', suggestion: '好评较多' },
  { word: '闭眼入', category: 'ad-law', level: 'warn', suggestion: '推荐入手' },

  // ---------- 医疗功效夸大词（阻断级） ----------
  { word: '根治', category: 'medical', level: 'block', suggestion: '舒缓改善' },
  { word: '治愈', category: 'medical', level: 'block', suggestion: '缓解不适' },
  { word: '药到病除', category: 'medical', level: 'block', suggestion: '循序改善' },
  { word: '包治百病', category: 'medical', level: 'block', suggestion: '日常护理' },
  { word: '抗癌', category: 'medical', level: 'block', suggestion: '健康生活' },
  { word: '防癌', category: 'medical', level: 'block', suggestion: '健康管理' },
  { word: '降血压', category: 'medical', level: 'block', suggestion: '健康监测' },
  { word: '降血糖', category: 'medical', level: 'block', suggestion: '饮食管理' },
  { word: '治疗失眠', category: 'medical', level: 'block', suggestion: '睡前放松' },
  { word: '无副作用', category: 'medical', level: 'block', suggestion: '温和配方' },
  { word: '返老还童', category: 'medical', level: 'block', suggestion: '焕亮气色' },
  // ---------- 医疗功效夸大词（提示级） ----------
  { word: '消炎', category: 'medical', level: 'warn', suggestion: '舒缓' },
  { word: '祛疤', category: 'medical', level: 'warn', suggestion: '淡化痕迹' },
  { word: '生发', category: 'medical', level: 'warn', suggestion: '头皮护理' },
  { word: '提高免疫力', category: 'medical', level: 'warn', suggestion: '营养支持' },
  { word: '增强免疫力', category: 'medical', level: 'warn', suggestion: '营养支持' },
  { word: '减肥神药', category: 'medical', level: 'warn', suggestion: '体重管理' },
  { word: '立竿见影', category: 'medical', level: 'warn', suggestion: '循序渐进' },

  // ---------- 金融保本承诺词（阻断级） ----------
  { word: '保本保息', category: 'finance', level: 'block', suggestion: '风险等级以合同为准' },
  { word: '保本', category: 'finance', level: 'block', suggestion: '风险等级以合同为准' },
  { word: '保收益', category: 'finance', level: 'block', suggestion: '收益不确定' },
  { word: '零风险', category: 'finance', level: 'block', suggestion: '风险自担' },
  { word: '无风险', category: 'finance', level: 'block', suggestion: '有风险提示' },
  { word: '稳赚不赔', category: 'finance', level: 'block', suggestion: '存在市场风险' },
  { word: '稳赚', category: 'finance', level: 'block', suggestion: '收益浮动' },
  { word: '高额回报', category: 'finance', level: 'block', suggestion: '回报不确定' },
  { word: '保证收益', category: 'finance', level: 'block', suggestion: '收益不保证' },
  { word: '承诺收益', category: 'finance', level: 'block', suggestion: '以合同为准' },
  { word: '躺赚', category: 'finance', level: 'block', suggestion: '需理性评估' },
  { word: '一夜暴富', category: 'finance', level: 'block', suggestion: '理性投资' },
  // ---------- 金融保本承诺词（提示级） ----------
  { word: '高收益', category: 'finance', level: 'warn', suggestion: '收益浮动' },
  { word: '翻倍', category: 'finance', level: 'warn', suggestion: '波动较大' },
  { word: '保底', category: 'finance', level: 'warn', suggestion: '以合同为准' },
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

/** 校验并规范化自定义词表对象（也接受 JSON 字符串或文件路径由上层读取后传入对象）。 */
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
    const rule = { word, category, level: levelRaw, suggestion, custom: true };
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

/** 读取自定义词表 JSON 文件；不存在/解析失败抛出带 code 的错误。 */
function loadComplianceDict(dictPath) {
  if (!dictPath) return null;
  let text;
  try {
    // eslint-disable-next-line global-require
    text = require('fs').readFileSync(String(dictPath), 'utf8');
  } catch (e) {
    throw complianceError('COMPLIANCE_DICT_INVALID', `无法读取自定义词表：${dictPath}（${e.message}）`);
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch (e) { throw complianceError('COMPLIANCE_DICT_INVALID', `自定义词表不是合法 JSON：${e.message}`); }
  return normalizeCustomDict(parsed);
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
    rules: merged.map((r) => ({
      word: r.word, category: r.category, categoryLabel: categoryLabel(r.category, r.categoryLabel),
      level: r.level, suggestion: r.suggestion || '', source: r.source,
    })),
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
  // 注：baseField 标记台词字段，供 fieldsChecked 输出 shotN.line 与建议项归类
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

/** 把文本中的命中按建议词替换；不重叠、保序。 */
function applyRuleReplacements(text, rules) {
  const raw = String(text || '');
  const hits = findHitsInText(raw, rules);
  if (!hits.length) return { text: raw, changes: [] };
  let out = '';
  let cursor = 0;
  const changes = [];
  for (const h of hits) {
    out += raw.slice(cursor, h.index);
    const replacement = h.rule.suggestion || h.rule.word;
    out += replacement;
    changes.push({ word: h.rule.word, suggestion: h.rule.suggestion || '', replacement, index: h.index });
    cursor = h.end;
  }
  out += raw.slice(cursor);
  return { text: out, changes };
}

function buildSummaryText(report) {
  if (report.status === 'skipped') {
    return report.skippedReason === 'scene_disabled'
      ? '合规预检已跳过：自定义词表关闭了该场景的合规检查'
      : '合规预检已跳过：当前模式为 off（不检测）';
  }
  const head = report.status === 'pass'
    ? '合规预检通过：未命中违禁词'
    : (report.status === 'blocked'
      ? `合规预检阻断（strict）：命中 ${report.blockCount} 条阻断级、${report.warnCount} 条提示级违禁词`
      : `合规预检提示：命中 ${report.blockCount} 条阻断级、${report.warnCount} 条提示级违禁词，需人工复核`);
  const first = report.hits[0];
  const detail = first
    ? `；首条：${first.fieldLabel}「${first.snippet}」含「${first.word}」（${first.categoryLabel} · ${first.level === 'block' ? '阻断' : '提示'}）${first.suggestion ? `，建议改为「${first.suggestion}」` : ''}`
    : '';
  return `${head}（${report.fieldCount} 个字段 · 规则版本 ${report.ruleVersion}）${detail}`;
}

/**
 * 执行合规预检。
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
  };
  if (normalizedMode === 'off' || !resolved.sceneEnabled) {
    const skippedReason = !resolved.sceneEnabled ? 'scene_disabled' : 'mode_off';
    const skipped = {
      ...base, status: 'skipped', passed: true, allowed: true, skipped: true, skippedReason,
      blockCount: 0, warnCount: 0, totalHits: 0, hits: [], suggestions: [],
      summaryText: '',
    };
    skipped.summaryText = buildSummaryText(skipped);
    return skipped;
  }

  const hits = [];
  const suggestions = [];
  for (const f of fields) {
    const found = findHitsInText(f.text, resolved.rules);
    if (!found.length) continue;
    for (const h of found) {
      hits.push({
        shotNo: f.shotNo,
        field: f.baseField === 'line' ? `line${f.shotNo}` : f.field,
        fieldLabel: f.fieldLabel,
        word: h.rule.word,
        category: h.rule.category,
        categoryLabel: h.rule.categoryLabel,
        level: h.rule.level,
        suggestion: h.rule.suggestion || '',
        snippet: snippetAround(f.text, h.index, h.end - h.index),
        index: h.index,
        textLength: f.text.length,
        source: h.rule.source,
      });
    }
    const replaced = applyRuleReplacements(f.text, resolved.rules);
    const mergedChanges = [];
    for (const c of replaced.changes) {
      const prev = mergedChanges.find((m) => m.word === c.word && m.suggestion === c.suggestion);
      if (prev) prev.count += 1;
      else mergedChanges.push({ word: c.word, suggestion: c.suggestion, count: 1 });
    }
    suggestions.push({
      shotNo: f.shotNo,
      field: f.baseField === 'line' ? `line${f.shotNo}` : f.field,
      fieldLabel: f.fieldLabel,
      before: f.text,
      after: replaced.text,
      changed: replaced.text !== f.text,
      changes: mergedChanges,
    });
  }
  const blockCount = hits.filter((h) => h.level === 'block').length;
  const warnCount = hits.filter((h) => h.level === 'warn').length;
  const allowed = !(normalizedMode === 'strict' && blockCount > 0);
  const status = !allowed ? 'blocked' : (hits.length ? 'warn' : 'pass');
  const report = {
    ...base,
    status, passed: hits.length === 0, allowed,
    blockCount, warnCount, totalHits: hits.length, hits, suggestions,
  };
  report.summaryText = buildSummaryText(report);
  return report;
}

/**
 * 生成修复后的输入与字段修改清单（供 CLI 提示与桌面端「一键采用建议词」）。
 * 只改写命中字段，其余字段原样保留并回传完整 fixedInputs。
 */
function applyComplianceFixes({ sceneId = 'ecommerce', inputs = {}, dict = null, report = null } = {}) {
  const scene = getOnboardingScene(sceneId);
  const custom = normalizeCustomDict(dict);
  const resolved = resolveRules({ sceneId: scene.id, dict: custom });
  const clean = normalizeSceneInputs(scene.id, inputs || {});
  const baseReport = report && report.schema === REPORT_SCHEMA ? report : checkCompliance({ sceneId: scene.id, inputs: clean, mode: 'warn', dict: custom });
  const fixedFields = [];
  const fixedInputs = { ...clean, lines: [...clean.lines] };
  for (const field of ['brand', 'title', 'spec']) {
    const r = findHitsInText(clean[field] || '', resolved.rules);
    if (!r.length) continue;
    const rep = applyRuleReplacements(clean[field] || '', resolved.rules);
    fixedInputs[field] = rep.text;
    fixedFields.push({ field, shotNo: 0, fieldLabel: fieldLabelFor(field), before: clean[field] || '', after: rep.text, changed: rep.text !== (clean[field] || ''), changes: rep.changes });
  }
  for (let i = 0; i < 6; i += 1) {
    const text = clean.lines[i] || '';
    const r = findHitsInText(text, resolved.rules);
    if (!r.length) continue;
    const rep = applyRuleReplacements(text, resolved.rules);
    fixedInputs.lines[i] = rep.text;
    fixedFields.push({ field: `line${i + 1}`, shotNo: i + 1, fieldLabel: fieldLabelFor('line', i + 1), before: text, after: rep.text, changed: rep.text !== text, changes: rep.changes });
  }
  return {
    ok: true,
    found: baseReport.totalHits > 0 || fixedFields.length > 0,
    fixedInputs,
    fixedFields,
    report: baseReport,
  };
}

function summarizeComplianceReport(report) {
  if (!report || typeof report !== 'object') {
    return { available: false, status: 'unavailable', summaryText: '未随包提供合规预检报告', ruleVersion: '', mode: '', totalHits: 0, blockCount: 0, warnCount: 0, checkedAt: '' };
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
    checkedAt: report.checkedAt || '',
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
  BUILTIN_RULES,
  normalizeMode,
  normalizeCustomDict,
  loadComplianceDict,
  resolveRules,
  extractComplianceFields,
  findHitsInText,
  applyRuleReplacements,
  checkCompliance,
  applyComplianceFixes,
  summarizeComplianceReport,
};
