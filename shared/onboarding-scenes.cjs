'use strict';
/**
 * 一屏式商业场景视觉引导（Onboarding V2）共享数据 + 四大垂类动态版式输入模型。
 *
 * 6 大高频商业场景：
 * - 核心直出（dynamic）：电商新品带货 / 知识干货口播 / 微短剧分镜预演 / 企业培训宣教
 *   → 用户改写的品牌名 / 课程名 / 品名 / 规格 / 数字要点 / 角色与对白 / 每镜步骤台词会实时画入 1080P 分镜帧，
 *     并进入本机配音与烧录字幕；分镜帧由 shared/scene-frame-templates.cjs 生成。
 * - 预览（preview）：文章一键成片 / 3D 运镜与多分支画布
 *   → 配专属示意版式帧与封面，可按场景改词试听，但画面为预览版式，不随改词重绘。
 *
 * 剧本、版式帧为离线演示样板数据；配音由本机语音真实合成，成片由本机 FFmpeg 真实合成。
 */

const DYNAMIC_SCENE_IDS = ['ecommerce', 'knowledge', 'drama', 'training'];

const ONBOARDING_SCENES = [
  {
    id: 'ecommerce',
    index: 1,
    coverKey: 'ecommerce',
    title: '电商新品带货',
    subtitle: '爆款种草',
    durationLabel: '6 镜 · 约 35 秒',
    tags: ['电商团队', '新品带货'],
    flow: ['痛点钩子', '卖点特写', '合规审校', '转化收尾'],
    frameVariant: 'v2',
    frameMode: 'dynamic',
    badge: '动态版式 · 改词即画入',
    brandLabel: '品牌名',
    brandDefault: '栖木',
    titleLabel: '商品名',
    titleDefault: '晨露修护精华',
    specLabel: '规格 / 容量',
    specDefault: '30ml',
    lines: [
      '每个清晨，{brand}都值得一次温柔以待。',
      '换季干燥、上妆卡粉，肌肤在提醒你换一套温和护理。',
      '{brand}{title}，{spec}日常装，三重植物精粹，质地清爽不黏腻。',
      '低温萃取保留植物活性，每一批经过十二道品控检验。',
      '早晚两泵，轻拍吸收，陪你从容出门。',
      '{brand}{title}，现在下单，享首发礼盒装。',
    ],
  },
  {
    id: 'knowledge',
    index: 2,
    coverKey: 'knowledge',
    title: '知识干货口播',
    subtitle: '商业拆解',
    durationLabel: '6 镜 · 约 32 秒',
    tags: ['知识口播', '观点图卡'],
    flow: ['金句开场', '三段观点', '记忆点收尾'],
    frameVariant: 'v1',
    frameMode: 'dynamic',
    badge: '动态版式 · 改词即画入',
    brandLabel: '栏目名',
    brandDefault: '晨间复盘室',
    titleLabel: '本期主题',
    titleDefault: '3 个可抄的复盘习惯',
    sourceLabel: '口播要点 / 原文（改这里自动拆成 6 镜，可再逐镜微调）',
    sourcePlaceholder: '把想讲的要点或原文贴在这里，例如：毛利率和加价率有什么区别？进价80元，售价100元，毛利率20%，加价率25%。',
    lines: [
      '真正拉开差距的，不是熬夜，而是每天十分钟的复盘。',
      '第一，只记三件事：做成了什么、卡在哪、明天先改哪一步。',
      '第二，给每个卡点写一句下一步动作，不写感受。',
      '第三，每周回看一次，把重复出现的卡点变成流程。',
      '坚持四周，你会发现决策变快，返工变少。',
      '关注{brand}，下期拆解{title}的完整模板。',
    ],
  },
  {
    id: 'drama',
    index: 3,
    coverKey: 'drama',
    title: '微短剧分镜预演',
    subtitle: '双角色故事',
    durationLabel: '6 镜 · 约 32 秒',
    tags: ['短剧团队', '对白预演'],
    flow: ['双角色对白', '冲突推进', '景别推拉'],
    frameVariant: 'v2',
    frameMode: 'dynamic',
    badge: '动态版式 · 双角色反打',
    brandLabel: '剧名',
    brandDefault: '晨雾车站',
    titleLabel: '本集标题',
    titleDefault: '第七次重逢',
    roles: [
      { id: 'a', label: '角色 A', nameDefault: '林晚', voiceLabel: '女声 · 清亮', voiceProfile: 'female' },
      { id: 'b', label: '角色 B', nameDefault: '周屿', voiceLabel: '男声 · 低沉', voiceProfile: 'male' },
    ],
    speakers: ['a', 'b', 'a', 'b', 'a', 'b'],
    lines: [
      '三年了，你还是习惯坐最后一班车？',
      '不是习惯，是怕有人在站台等太久。',
      '那我现在告诉你，我每天都在这一站下车。',
      '你手里的那杯咖啡，还是加两块糖吗？',
      '早就不加了，只是今天想给自己一点甜。',
      '{title}，今晚八点更新，{brand}不见不散。',
    ],
  },
  {
    id: 'training',
    index: 4,
    coverKey: 'training',
    title: '企业培训宣教',
    subtitle: '产品手册转视频',
    durationLabel: '6 镜 · 约 35 秒',
    tags: ['企业培训', '合规 SOP'],
    flow: ['步骤拆解', '审校留痕', '离线验收包'],
    frameVariant: 'v1',
    frameMode: 'dynamic',
    badge: '动态版式 · 改词即重绘',
    brandLabel: '企业 / 品牌',
    brandDefault: '澄明设备',
    titleLabel: '课程名',
    titleDefault: '新品售后操作规范',
    lines: [
      '欢迎学习{brand}{title}，本课演示标准四步处理流程。',
      '第一步，断电并佩戴防静电手套，检查外观与铭牌。',
      '第二步，按图示复位卡扣，确认指示灯由红转绿。',
      '第三步，连接诊断工具，记录设备编号与故障代码。',
      '第四步，上传工单并请复核人签字，全程留痕可追溯。',
      '本课内容仅作示范，请结合所在单位安全规范执行。',
    ],
  },
  {
    id: 'article',
    index: 5,
    coverKey: 'article',
    title: '文章一键成片',
    subtitle: '网页资料速读',
    durationLabel: '6 镜 · 约 32 秒',
    tags: ['内容团队', '资料转视频'],
    flow: ['提炼要点', '自动分镜', '本机配音'],
    frameVariant: 'v2',
    frameMode: 'preview',
    badge: '预览 · 专属示意版式',
    brandLabel: '发布账号',
    brandDefault: '城市观察笔记',
    titleLabel: '文章标题',
    titleDefault: '一份关于睡眠的真相清单',
    lines: [
      '原文三万字，拆成六镜，三分钟听完这一篇。',
      '第一点，规律起床比强行早睡更容易坚持。',
      '第二点，睡前一小时调暗灯光，把手机放到客厅。',
      '第三点，午睡控制在二十分钟以内，避免越睡越累。',
      '这些结论来自{brand}的原文整理，不替代专业医疗建议。',
      '关注{brand}，回复{title}，领取这份速读图卡。',
    ],
  },
  {
    id: 'stage3d',
    index: 6,
    coverKey: 'stage3d',
    title: '3D 运镜与多分支画布',
    subtitle: '高阶导演台',
    durationLabel: '进阶 · 交互画布',
    tags: ['高阶玩家', 'Stage3D'],
    flow: ['无限画布', 'Stage3D 运镜', '单镜 A/B'],
    frameVariant: 'v1',
    frameMode: 'preview',
    badge: '预览 · 专属示意版式',
    brandLabel: '工作室名',
    brandDefault: '造物 3D 导演台',
    titleLabel: '项目名',
    titleDefault: '高阶多分支画布',
    lines: [
      '欢迎来到{brand}，这里是{title}的实操入口。',
      '在无限画布里拖入节点，就能把脚本、画面和配音一镜镜串起来。',
      '点开 Stage3D 导演台，设置机位、推拉运镜与景别。',
      '改第 3 镜的台词，只重算第 3 镜，其余镜头复用缓存。',
      '同一镜可以并排抽卡对比，选最满意的一条再送审。',
      '这页演示的是入口：点下方按钮，直接进入画布。',
    ],
  },
];

const SCENE_FRAME_FILES = {
  v1: [
    'frame-v1-01.png', 'frame-v1-02.png', 'frame-v1-03.png',
    'frame-v1-04.png', 'frame-v1-05.png', 'frame-v1-06.png',
  ],
  v2: [
    'frame-v2-01.png', 'frame-v2-02.png', 'frame-v2-03.png',
    'frame-v2-04.png', 'frame-v2-05.png', 'frame-v2-06.png',
  ],
};

const MAX_BRAND_LEN = 24;
const MAX_TITLE_LEN = 28;
const MAX_SPEC_LEN = 20;
const MAX_ROLE_LEN = 12;
const MAX_LINE_LEN = 80;
const MAX_SOURCE_LEN = 2000;

function cleanText(value, maxLen) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function cleanMultiline(value, maxLen) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxLen);
}

function getOnboardingScene(sceneId) {
  return ONBOARDING_SCENES.find((s) => s.id === sceneId) || ONBOARDING_SCENES[0];
}

function isDynamicScene(sceneId) {
  return DYNAMIC_SCENE_IDS.includes(getOnboardingScene(sceneId).id);
}

function fillPlaceholders(template, { brand = '', title = '', spec = '' } = {}) {
  return String(template || '')
    .replace(/\{brand\}/g, brand)
    .replace(/\{title\}/g, title)
    .replace(/\{spec\}/g, spec)
    .trim();
}

/** 数字化、保留数字与百分比 token 的“字幕断句”公共工具。
 *  说明：口播要点可能是一整段；本函数把它切成 6 镜短句，优先不拆断数字/百分比，
 *  短要点会拆成更细的意群并由通用收尾句补足 6 镜。 */

const NUMBER_TOKEN_RE = /\d+(?:\.\d+)?%?/g;

function extractNumberTokens(text) {
  return Array.from(new Set(String(text || '').match(NUMBER_TOKEN_RE) || []));
}

function normalizeCuePunct(text) {
  return String(text || '')
    .replace(/[，,、；;]\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function ensureSentenceEnd(text) {
  const t = normalizeCuePunct(text);
  if (!t) return '';
  if (/[。！？!?…]$/.test(t)) return t;
  return t + '。';
}

/** 给本机 TTS 的口播文本：在数字/百分比前后加空格帮助分词与自然停顿，标点保持不变。
 *  字幕文本（subtitle）不加空格，保持干净断句。 */
function toSpeechText(text) {
  return String(text || '')
    .replace(/(\d+(?:\.\d+)?%?)/g, ' $1 ')
    .replace(/\s+([，。！？；：、])/g, '$1')
    .replace(/([，。！？；：、])\s+/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function splitBySentence(text) {
  const s = String(text || '')
    .replace(/\r/g, '')
    .replace(/\n+/g, '。')
    .replace(/[ \t]+/g, ' ')
    .trim();
  if (!s) return [];
  return (s.match(/[^。！？!?；;]+[。！？!?；;]?/g) || []).map((x) => x.trim()).filter(Boolean);
}

function splitByComma(sentence) {
  return (String(sentence || '').match(/[^，,、]+[，,、]?/g) || [])
    .map((x) => x.trim())
    .filter(Boolean);
}

function mergeShortPieces(pieces, maxLen) {
  const out = [];
  let cur = '';
  for (const piece of pieces) {
    const next = cur ? cur + piece : piece;
    if (cur && next.length > maxLen) {
      out.push(cur);
      cur = piece;
    } else {
      cur = next;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function closeToSix(clauses, { maxLen = 28 } = {}) {
  let list = clauses.map(ensureSentenceEnd).filter(Boolean);
  if (list.length > 6) {
    // 均匀合并相邻短句到 6 条，尽量不拆断数字。
    const target = 6;
    while (list.length > target) {
      let bestIdx = 0;
      let bestLen = Infinity;
      for (let i = 0; i < list.length - 1; i += 1) {
        const merged = list[i].replace(/[。！？!?…]$/, '，') + list[i + 1];
        const len = merged.length;
        if (len < bestLen && len <= maxLen + 12) {
          bestLen = len;
          bestIdx = i;
        }
      }
      if (bestLen === Infinity) {
        // 没有可合并的短对：合并最短的两条，保证最终仍为 6 条。
        bestIdx = 0;
        let minTwo = Infinity;
        for (let i = 0; i < list.length - 1; i += 1) {
          const two = list[i].length + list[i + 1].length;
          if (two < minTwo) { minTwo = two; bestIdx = i; }
        }
      }
      const joined = list[bestIdx].replace(/[。！？!?…]$/, '，') + list[bestIdx + 1];
      list = [...list.slice(0, bestIdx), joined, ...list.slice(bestIdx + 2)];
    }
  }
  return list;
}

/**
 * 把一段知识要点 / 原文拆成 6 镜口播与字幕短句。
 * - 数字、百分比 token 不拆断（字幕断句在数字外侧）；
 * - 输入很短时（如两句话）按问句/分句推进，并由通用收尾句补足 6 镜；
 * - 默认值含 {brand}/{title} 时由 fillPlaceholders 填入。
 */
function splitKnowledgeLines(sourceText, inputs = {}, opts = {}) {
  const maxLen = Number(opts.maxLen) || 28;
  const brand = cleanText(inputs.brand, MAX_BRAND_LEN);
  const title = cleanText(inputs.title, MAX_TITLE_LEN);
  const raw = String(sourceText || '').replace(/\{brand\}/g, brand || '我们').replace(/\{title\}/g, title || '本期内容');
  const sentences = splitBySentence(raw);
  let clauses = [];
  if (sentences.length >= 6) {
    clauses = sentences;
  } else {
    for (const sent of sentences) {
      const parts = splitByComma(sent);
      if (parts.length > 1) clauses.push(...parts);
      else clauses.push(sent);
    }
    // 一条超长且无逗号的句子：按字符预算硬切，但不在数字/百分比中间切断。
    clauses = clauses.flatMap((clause) => {
      if (clause.length <= 40) return [clause];
      const tokens = clause.match(/\d+(?:\.\d+)?%?|[^\d]|[\d]/g) || [clause];
      const out = [];
      let cur = '';
      for (const tk of tokens) {
        if (cur && (cur + tk).length > maxLen && /[，。！？；、a-zA-Z]$/.test(cur) === false) {
          out.push(cur);
          cur = tk;
        } else if (cur && (cur + tk).length > maxLen) {
          out.push(cur);
          cur = tk;
        } else {
          cur += tk;
        }
      }
      if (cur) out.push(cur);
      return out;
    });
  }
  let cues = closeToSix(clauses, { maxLen });
  const bridgeTails = [
    '记住这几个关键信息，下次遇到同类问题，先按这条口径核对。',
    '把这条先收藏，用的时候对照一遍，就不容易说混。',
  ];
  const brandTail = `关注${brand || '{brand}'}，下期继续拆解${title || '{title}'}。`;
  // 先补通用记忆句到 5 条，最后一条固定留作栏目关注收尾（品牌露出）。
  for (const tail of bridgeTails) {
    if (cues.length >= 5) break;
    if (!cues.includes(tail)) cues.push(tail);
  }
  if (cues.length < 6 && !cues.includes(brandTail)) cues.push(brandTail);
  cues = cues.slice(0, 6);
  while (cues.length < 6) cues.push(brandTail);
  return cues.map(ensureSentenceEnd);
}

/** 给场景表单的默认输入。 */
function defaultSceneInputs(sceneId) {
  const scene = getOnboardingScene(sceneId);
  const brand = scene.brandDefault;
  const title = scene.titleDefault;
  const spec = scene.specDefault || '';
  const roles = scene.roles ? { a: scene.roles[0].nameDefault, b: scene.roles[1].nameDefault } : null;
  const speakers = scene.speakers ? [...scene.speakers] : [];
  return {
    brand,
    title,
    spec,
    roles,
    speakers,
    sourceText: '',
    lines: scene.lines.map((tpl) => fillPlaceholders(tpl, { brand, title, spec })),
  };
}

function normalizeSceneInputs(sceneId, inputs = {}) {
  const scene = getOnboardingScene(sceneId);
  const brand = cleanText(inputs.brand, MAX_BRAND_LEN) || scene.brandDefault;
  const title = cleanText(inputs.title, MAX_TITLE_LEN) || scene.titleDefault;
  const spec = scene.specDefault ? (cleanText(inputs.spec, MAX_SPEC_LEN) || scene.specDefault) : '';
  let roles = null;
  if (scene.roles) {
    roles = {
      a: cleanText(inputs.roles?.a ?? inputs.roleA, MAX_ROLE_LEN) || scene.roles[0].nameDefault,
      b: cleanText(inputs.roles?.b ?? inputs.roleB, MAX_ROLE_LEN) || scene.roles[1].nameDefault,
    };
  }
  let speakers = [];
  if (scene.speakers) {
    const raw = Array.isArray(inputs.speakers) ? inputs.speakers : [];
    speakers = scene.speakers.map((d, i) => (raw[i] === 'a' || raw[i] === 'b' ? raw[i] : d));
  }
  const rawLines = Array.isArray(inputs.lines) ? inputs.lines : [];
  const sourceText = cleanMultiline(inputs.sourceText, MAX_SOURCE_LEN);
  const hasExplicitLines = rawLines.some((l) => cleanText(l, MAX_LINE_LEN).length > 0);
  const useKnowledgeSource = scene.id === 'knowledge' && sourceText.length > 0 && !hasExplicitLines;
  let lines;
  if (useKnowledgeSource) {
    lines = splitKnowledgeLines(sourceText, { brand, title });
  } else {
    lines = scene.lines.map((tpl, i) => {
      const custom = cleanText(rawLines[i], MAX_LINE_LEN);
      return fillPlaceholders(custom || tpl, { brand, title, spec });
    });
  }
  return {
    sceneId: scene.id,
    brand,
    title,
    spec,
    roles,
    speakers,
    sourceText,
    lines,
    knowledgeFromSource: useKnowledgeSource,
  };
}

/**
 * 生成某场景的 6 镜真实 shots：品牌/标题/规格/口播词真实写入 narration 与 subtitle；
 * 知识口播：narration 可用带空格停顿的口播文本，subtitle 保持干净短句；
 * 短剧：每镜带 speakerId / speakerName / voiceProfile / voiceLabel，供差异化声线与反打画面使用。
 */
function resolveOnboardingShots(sceneId, inputs = {}) {
  const scene = getOnboardingScene(sceneId);
  const clean = normalizeSceneInputs(scene.id, inputs);
  const shotTitles = ['开场', '痛点', '亮点', '细节', '场景', '收尾'];
  const voiceLabelA = scene.roles?.[0]?.voiceLabel || '女声 · 清亮';
  const voiceLabelB = scene.roles?.[1]?.voiceLabel || '男声 · 低沉';
  return clean.lines.map((line, i) => {
    const subtitle = scene.id === 'knowledge' ? ensureSentenceEnd(line) : line;
    const narration = scene.id === 'knowledge' ? toSpeechText(subtitle) : subtitle;
    const shot = {
      shotNo: i + 1,
      title: `${scene.title} · ${shotTitles[i] || `第 ${i + 1} 镜`}`,
      durationMode: 'voice_aligned',
      narration,
      subtitle,
      visualPrompt: `${scene.title} ${scene.subtitle}（动态版式帧）`,
      sfx: '',
      sceneId: scene.id,
      brandText: clean.brand,
      titleText: clean.title,
      spec: clean.spec,
      frameMode: scene.frameMode,
    };
    if (scene.id === 'drama' && clean.roles) {
      const speakerId = clean.speakers[i] || scene.speakers[i] || 'a';
      const role = scene.roles.find((r) => r.id === speakerId) || scene.roles[0];
      shot.speakerId = speakerId;
      shot.speakerName = clean.roles[speakerId];
      shot.voiceProfile = role.voiceProfile;
      shot.voiceLabel = speakerId === 'b' ? voiceLabelB : voiceLabelA;
      shot.roleLabel = role.label;
    }
    if (scene.id === 'ecommerce') shot.spec = clean.spec;
    return shot;
  });
}

/** 单镜台词替换 / 重做时使用：把占位符替换为当前场景的品牌名、标题与规格。 */
function renderSceneLine(sceneId, inputs, line, shotIndex = 0) {
  const clean = normalizeSceneInputs(sceneId, { ...inputs, lines: [] });
  const raw = cleanText(line, MAX_LINE_LEN);
  if (raw) return fillPlaceholders(raw, clean);
  const scene = getOnboardingScene(sceneId);
  const fallback = scene.lines[shotIndex] || '';
  return fillPlaceholders(fallback, clean);
}

/** 口播要点自动拆镜：返回 { lines, speechLines } 供前端“口播要点”输入框实时联动。 */
function buildKnowledgeForm(sourceText, inputs = {}) {
  const brand = cleanText(inputs.brand, MAX_BRAND_LEN) || getOnboardingScene('knowledge').brandDefault;
  const title = cleanText(inputs.title, MAX_TITLE_LEN) || getOnboardingScene('knowledge').titleDefault;
  const raw = cleanMultiline(sourceText, MAX_SOURCE_LEN);
  if (!raw) return null;
  const lines = splitKnowledgeLines(raw, { brand, title });
  return { lines, speechLines: lines.map(toSpeechText) };
}

module.exports = {
  ONBOARDING_SCENES,
  DYNAMIC_SCENE_IDS,
  SCENE_FRAME_FILES,
  getOnboardingScene,
  isDynamicScene,
  normalizeSceneInputs,
  defaultSceneInputs,
  resolveOnboardingShots,
  renderSceneLine,
  fillPlaceholders,
  splitKnowledgeLines,
  buildKnowledgeForm,
  toSpeechText,
  extractNumberTokens,
};
