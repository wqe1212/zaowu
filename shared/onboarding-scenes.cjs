'use strict';
/**
 * 一屏式商业场景视觉引导（Onboarding V2）共享数据。
 *
 * 6 大高频商业场景：每个场景自带预填高质量默认词（含 {brand} / {title} 占位符），
 * 小白点选场景后进入主画布，直接修改 1–2 句品牌名 / 标题 / 口播台词即可合成。
 * 剧本、版式帧为离线演示样板数据；配音由本机语音真实合成，成片由本机 FFmpeg 真实合成。
 */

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
    brandLabel: '品牌名',
    brandDefault: '栖木',
    titleLabel: '商品名',
    titleDefault: '晨露修护精华',
    lines: [
      '每个清晨，{brand}都值得一次温柔以待。',
      '换季干燥、上妆卡粉，肌肤在提醒你换一套温和护理。',
      '{brand}{title}，三重植物精粹，质地清爽不黏腻。',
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
    brandLabel: '栏目名',
    brandDefault: '晨间复盘室',
    titleLabel: '本期主题',
    titleDefault: '3 个可抄的复盘习惯',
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
    flow: ['双角色对白', '冲突推进', '景别运镜'],
    frameVariant: 'v2',
    brandLabel: '剧名',
    brandDefault: '晨雾车站',
    titleLabel: '本集标题',
    titleDefault: '第七次重逢',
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
const MAX_LINE_LEN = 80;

function cleanText(value, maxLen) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function getOnboardingScene(sceneId) {
  return ONBOARDING_SCENES.find((s) => s.id === sceneId) || ONBOARDING_SCENES[0];
}

function normalizeSceneInputs(sceneId, inputs = {}) {
  const scene = getOnboardingScene(sceneId);
  const brand = cleanText(inputs.brand, MAX_BRAND_LEN) || scene.brandDefault;
  const title = cleanText(inputs.title, MAX_TITLE_LEN) || scene.titleDefault;
  const rawLines = Array.isArray(inputs.lines) ? inputs.lines : [];
  const lines = scene.lines.map((tpl, i) => {
    const custom = cleanText(rawLines[i], MAX_LINE_LEN);
    return custom || tpl;
  });
  return { sceneId: scene.id, brand, title, lines };
}

function fillPlaceholders(template, { brand, title }) {
  return String(template || '')
    .replace(/\{brand\}/g, brand)
    .replace(/\{title\}/g, title)
    .trim();
}

/**
 * 生成某场景的 6 镜真实 shots：把用户改写的品牌名 / 标题 / 口播词写进 narration 与 subtitle，
 * 供本机 TTS 与 FFmpeg 烧录字幕 / SRT 直接使用。
 */
function resolveOnboardingShots(sceneId, inputs = {}) {
  const scene = getOnboardingScene(sceneId);
  const clean = normalizeSceneInputs(scene.id, inputs);
  const shotTitles = ['开场', '痛点', '亮点', '细节', '场景', '收尾'];
  return clean.lines.map((line, i) => {
    const text = fillPlaceholders(line, clean);
    return {
      shotNo: i + 1,
      title: `${scene.title} · ${shotTitles[i]}`,
      durationMode: 'voice_aligned',
      narration: text,
      subtitle: text,
      visualPrompt: `${scene.title} ${scene.subtitle}（内置精调版式演示帧）`,
      sfx: '',
      sceneId: scene.id,
    };
  });
}

/** 单镜台词替换 / 重做时使用：把占位符替换为当前场景的品牌名与标题。 */
function renderSceneLine(sceneId, inputs, line, shotIndex = 0) {
  const clean = normalizeSceneInputs(sceneId, inputs);
  const raw = cleanText(line, MAX_LINE_LEN);
  if (raw) return fillPlaceholders(raw, clean);
  const scene = getOnboardingScene(sceneId);
  const fallback = scene.lines[shotIndex] || '';
  return fillPlaceholders(fallback, clean);
}

module.exports = {
  ONBOARDING_SCENES,
  SCENE_FRAME_FILES,
  getOnboardingScene,
  normalizeSceneInputs,
  resolveOnboardingShots,
  renderSceneLine,
  fillPlaceholders,
};
