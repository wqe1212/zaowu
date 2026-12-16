'use strict';
/**
 * 离线沙盒场景：基于主推模板 product-launch-ad-loop 的「品牌 / 电商 6 镜宣发合规成片线」。
 *
 * 严格诚实边界：
 * - 剧本、事实卡、分镜画面与成本数字都是离线演示样板数据，不是 AI 实时生成；
 * - 配音由本机语音真实合成，成片由本机 FFmpeg 真实合成 1080P MP4；
 * - 打回影响集由 shared/reject-impact.cjs 的 computeRejectImpact 真实计算。
 */

const { computeRejectImpact } = require('./reject-impact.cjs');
const { topoSortNodes } = require('./template-engine.cjs');
const { validateSop, normalizeSop } = require('./sop-schema.cjs');

const SANDBOX_NOTICE = '离线演示样板数据（免 API Key 体验）｜接入自有模型 Key / 本地 Ollama 即切为真实项目生产';
const SANDBOX_NOTICE_EN = 'Offline demo sample data (no API key needed) | Add your own model key or local Ollama to switch to real production';
const SANDBOX_TEMPLATE_ID = 'product-launch-ad-loop';
const SANDBOX_TEMPLATE_FILE = 'product-launch-ad-loop.sop.json';
const SANDBOX_SOP_VERSION = 1;
const SANDBOX_SAMPLE_BRAND = '栖木（虚构示例品牌）';
const SANDBOX_SAMPLE_PRODUCT = '晨露修护精华 30ml（虚构示例新品）';
const SANDBOX_TIMING_NOTE = '各镜不预设固定秒数：成片时长按本机配音实际长度 + 0.35 秒换气停顿对齐，由 FFmpeg 合成时实测写入字幕与通告单。';

const SANDBOX_NODES = [
  {
    id: 'n1_brief',
    title: '品牌与商品事实卡',
    kind: 'input',
    roleLabel: '品牌方',
    slot: 'none',
    position: { x: 40, y: 40 },
    plainText: '明文事实卡（离线样板数据）：品牌「栖木」（虚构示例）；新品「晨露修护精华 30ml」；卖点：三重植物精粹、质地清爽不黏腻、12 道品控检验；禁用词：医疗疗效承诺、绝对化用语；目标人群：25-35 岁通勤女性。',
    outputSchema: [{ key: 'brief', label: '事实卡摘要', type: 'text' }],
  },
  {
    id: 'n2_script',
    title: '脚本与分镜策略',
    kind: 'llm',
    roleLabel: '编导',
    slot: 'llm',
    position: { x: 360, y: 40 },
    plainText: '把事实卡写成 6 镜宣发脚本：开场—痛点—产品—工艺—场景—收尾；每镜给出画面、口播与字幕，并把功效表述替换为合规的护理感受描述。离线沙盒使用固定样板脚本，不调用模型 API；各镜时长不预设固定秒数，按本机配音实际长度对齐。',
    outputSchema: [{ key: 'shots', label: '分镜脚本', type: 'text' }],
  },
  {
    id: 'n3_review_script',
    title: '人工审校闸门 · 脚本与卖点合规',
    kind: 'review',
    roleLabel: '品牌合规负责人',
    slot: 'none',
    position: { x: 680, y: 40 },
    requiresReview: true,
    plainText: '审阅脚本的卖点依据、禁用词与品牌口径；不通过可填写意见退回「脚本与分镜策略」重写（最多 2 次）。',
    outputSchema: [{ key: 'verdict', label: '审校结论', type: 'text' }],
  },
  {
    id: 'n4_visual',
    title: '分镜视觉渲染（并行分支 A）',
    kind: 'image',
    roleLabel: '美术指导',
    slot: 'image',
    position: { x: 1000, y: 20 },
    plainText: '按当前脚本与品牌 VI 生成 6 张 1080P 分镜视觉帧；打回时只重做受影响镜头，并保留已完成的独立并行分支。离线沙盒使用内置样板帧。',
    outputSchema: [{ key: 'frames', label: '分镜帧清单', type: 'text' }],
  },
  {
    id: 'n5_voice',
    title: '本机配音（并行分支 B）',
    kind: 'tts',
    roleLabel: '配音导演',
    slot: 'tts',
    position: { x: 1000, y: 220 },
    plainText: '用本机 Windows 语音逐镜合成 6 段口播 WAV（0 外部调用、0 费用）；与画面分支并行。脚本与画面返工但口播未变时复用已有 WAV，不重复合成。',
    outputSchema: [{ key: 'tracks', label: '配音音轨', type: 'text' }],
  },
  {
    id: 'n6_compose',
    title: '合成 1080P 成片',
    kind: 'compose',
    roleLabel: '后期合成',
    slot: 'none',
    position: { x: 1340, y: 120 },
    plainText: '用本机 FFmpeg 把当前版本分镜帧、复用配音与对齐字幕合成为 1920×1080 H.264/AAC MP4，并做时长与音量探针；每镜时长按本机配音实际长度对齐。',
    outputSchema: [{ key: 'mp4Path', label: '成片路径', type: 'text' }],
  },
  {
    id: 'n7_review_final',
    title: '终审签字闸门 · 成片验收',
    kind: 'review',
    roleLabel: '内容负责人',
    slot: 'none',
    position: { x: 1680, y: 120 },
    requiresReview: true,
    plainText: '对成片与审校记录做最终签字：驳回必须写明理由并退回目标节点（默认退回「分镜视觉渲染」重做画面，配音并行分支保留复用）；通过签字写入 review-log.json。',
    outputSchema: [{ key: 'signature', label: '签字记录', type: 'text' }],
  },
];

const SANDBOX_EDGES = [
  { id: 'e1', source: 'n1_brief', target: 'n2_script', label: '事实卡', edgeType: 'flow' },
  { id: 'e2', source: 'n2_script', target: 'n3_review_script', label: '脚本送审', edgeType: 'flow' },
  { id: 'e_rej_script', source: 'n3_review_script', target: 'n2_script', label: '不通过 · 退回重写脚本', edgeType: 'reject', maxRetries: 2 },
  { id: 'e3', source: 'n3_review_script', target: 'n4_visual', label: '定稿分镜', edgeType: 'flow' },
  { id: 'e4', source: 'n3_review_script', target: 'n5_voice', label: '定稿口播', edgeType: 'flow' },
  { id: 'e5', source: 'n4_visual', target: 'n6_compose', label: '分镜视觉帧', edgeType: 'flow' },
  { id: 'e6', source: 'n5_voice', target: 'n6_compose', label: '配音音轨', edgeType: 'flow' },
  { id: 'e7', source: 'n6_compose', target: 'n7_review_final', label: '成片送终审', edgeType: 'flow' },
  { id: 'e_rej_visual', source: 'n7_review_final', target: 'n4_visual', label: '画面不通过 · 退回重做分镜视觉（配音保留复用）', edgeType: 'reject', maxRetries: 2 },
  { id: 'e_rej_script_final', source: 'n7_review_final', target: 'n2_script', label: '脚本不通过 · 退回重写脚本', edgeType: 'reject', maxRetries: 2 },
];

/**
 * 6 镜离线样板脚本：口播文案刻意避开医疗疗效与绝对化用语。
 * 不写死 durationSec：每镜标记 durationMode: 'voice_aligned'，由 ffmpeg-composer 按本机配音实际长度 + 0.35s 换气停顿对齐。
 */
const SANDBOX_SHOTS = [
  {
    shotNo: 1, title: '开场 · 清晨', durationMode: 'voice_aligned',
    narration: '每个清晨，肌肤都值得一次温柔以待。',
    subtitle: '每个清晨，肌肤都值得一次温柔以待。',
    visualPrompt: '深蓝晨光渐层与金色圆环，品牌开场氛围',
    sfx: '轻缓晨间氛围',
  },
  {
    shotNo: 2, title: '痛点 · 换季', durationMode: 'voice_aligned',
    narration: '换季干燥、上妆卡粉，很多时候是肌肤在提醒你，该换一套更温和的日常护理。',
    subtitle: '换季干燥、上妆卡粉，很多时候是肌肤在提醒你，该换一套更温和的日常护理。',
    visualPrompt: '屏障波纹与网格纹理，表达干燥紧绷感',
    sfx: '低频呼吸声',
  },
  {
    shotNo: 3, title: '产品 · 亮相', durationMode: 'voice_aligned',
    narration: '栖木晨露修护精华，三重植物精粹，质地清爽不黏腻。',
    subtitle: '栖木晨露修护精华，三重植物精粹，质地清爽不黏腻。',
    visualPrompt: '新品瓶身轮廓居中，冷金高光扫过',
    sfx: '清脆亮相音',
  },
  {
    shotNo: 4, title: '工艺 · 品控', durationMode: 'voice_aligned',
    narration: '低温萃取保留植物活性，每一批都经过十二道品控检验。',
    subtitle: '低温萃取保留植物活性，每一批都经过十二道品控检验。',
    visualPrompt: '滴管与液滴的极简几何，工艺秩序感',
    sfx: '滴落声',
  },
  {
    shotNo: 5, title: '场景 · 通勤', durationMode: 'voice_aligned',
    narration: '早晚两泵，轻拍吸收，陪你从容出门。',
    subtitle: '早晚两泵，轻拍吸收，陪你从容出门。',
    visualPrompt: '晨光窗景与通勤剪影，生活感',
    sfx: '城市清晨环境声',
  },
  {
    shotNo: 6, title: '收尾 · 行动', durationMode: 'voice_aligned',
    narration: '栖木晨露修护精华，现在下单，享首发礼盒装。',
    subtitle: '栖木晨露修护精华，现在下单，享首发礼盒装。',
    visualPrompt: '深蓝底品牌徽记与留白，收尾落版',
    sfx: '柔和收束音',
  },
];

const SANDBOX_FRAME_FILES = {
  v1: [
    'frame-v1-01.png', 'frame-v1-02.png', 'frame-v1-03.png',
    'frame-v1-04.png', 'frame-v1-05.png', 'frame-v1-06.png',
  ],
  v2: [
    'frame-v2-01.png', 'frame-v2-02.png', 'frame-v2-03.png',
    'frame-v2-04.png', 'frame-v2-05.png', 'frame-v2-06.png',
  ],
};

/** 重写后的 v2 样板脚本（打回 n2_script 时使用，口播更本地化、补充合规提示）。 */
const SANDBOX_SHOTS_V2 = SANDBOX_SHOTS.map((shot, idx) => {
  if (idx === 2) {
    return {
      ...shot,
      narration: '栖木晨露修护精华，三重植物精粹，清爽不黏腻，日常护理刚刚好。',
      subtitle: '栖木晨露修护精华，三重植物精粹，清爽不黏腻，日常护理刚刚好。',
      visualPrompt: '新版 VI：深蓝金主色，新品瓶身轮廓与三重植萃环',
    };
  }
  if (idx === 5) {
    return {
      ...shot,
      narration: '栖木晨露修护精华，首发礼盒装现已上线，把清晨的温柔带回家。',
      subtitle: '栖木晨露修护精华，首发礼盒装现已上线，把清晨的温柔带回家。',
      visualPrompt: '新版 VI：深蓝底品牌徽记与礼盒线条，留白收尾',
    };
  }
  return shot;
});

const SANDBOX_REJECT_TARGETS = [
  {
    id: 'n4_visual',
    title: '分镜视觉渲染（并行分支 A）',
    hint: '默认推荐：只重做画面，配音并行分支保留复用，不重复调用',
    defaultNote: '第 3 镜主色偏旧版暖橙，与新版 VI 深蓝金不一致；请按新版分镜主色重做画面，脚本与配音保留。',
  },
  {
    id: 'n2_script',
    title: '脚本与分镜策略',
    hint: '整条重写：脚本及下游画面、合成、终审都受影响',
    defaultNote: '第 3 镜与收尾口播不够贴合新品卖点，请重写脚本并同步重做画面（已合成的配音 WAV 走缓存复用）。',
  },
];

function buildSandboxSop(notice = SANDBOX_NOTICE) {
  const raw = {
    schemaVersion: '1.0',
    meta: {
      id: SANDBOX_TEMPLATE_ID,
      name: '团队标准生产线 · 品牌 6 镜宣发合规成片线（离线演示样板）',
      category: '品牌与电商宣发',
      version: '1.0.0',
      author: 'ZaoWu Community',
      description: '基于主推模板 product-launch-ad-loop 的离线沙盒场景：事实卡 → 脚本 → 审校闸门 → 并行画面/配音分支 → 1080P 合成 → 终审签字。离线样板数据，免 API Key 体验。',
      tier: 'free',
      baseTemplateId: SANDBOX_TEMPLATE_ID,
      baseTemplateFile: SANDBOX_TEMPLATE_FILE,
      offlineSample: true,
      notice,
    },
    inputs: [
      { key: 'brandName', label: '品牌名称', type: 'text', required: true, defaultValue: SANDBOX_SAMPLE_BRAND },
      { key: 'productName', label: '商品名称', type: 'text', required: true, defaultValue: SANDBOX_SAMPLE_PRODUCT },
      { key: 'channel', label: '投放渠道', type: 'select', required: true, defaultValue: '电商与品牌社媒', options: ['电商与品牌社媒', '门店大屏', '内容团队提案'] },
      { key: 'dataPromise', label: '数据口径', type: 'text', required: false, defaultValue: SANDBOX_NOTICE },
    ],
    nodes: SANDBOX_NODES.map((node) => ({
      id: node.id,
      title: node.title,
      kind: node.kind,
      roleLabel: node.roleLabel,
      slot: node.slot,
      position: node.position,
      systemPrompt: node.plainText,
      inputMapping: [],
      outputSchema: node.outputSchema,
      ...(node.requiresReview ? { requiresReview: true } : {}),
    })),
    edges: SANDBOX_EDGES.map((edge) => ({ ...edge })),
    sandbox: {
      dataSource: 'offline_sample',
      notice,
      timingNote: SANDBOX_TIMING_NOTE,
      shots: SANDBOX_SHOTS,
      rejectTargets: SANDBOX_REJECT_TARGETS,
      visualFrames: SANDBOX_FRAME_FILES,
    },
  };
  const check = validateSop(raw);
  if (!check.ok) throw new Error('离线沙盒 SOP 校验失败：' + check.errors.join('；'));
  return normalizeSop(raw);
}

function createInitialNodes() {
  const order = topoSortNodes(SANDBOX_NODES, SANDBOX_EDGES);
  const ordered = order.ok ? order.orderedNodes : SANDBOX_NODES;
  return ordered.map((node) => ({
    id: node.id,
    title: node.title,
    kind: node.kind,
    roleLabel: node.roleLabel,
    requiresReview: node.requiresReview === true,
    status: 'pending',
    revision: 0,
    note: '',
  }));
}

/** 判断节点是否已有可复用的真实产出（用于 computeRejectImpact 的 canReuse 回调）。 */
function makeCanReuse(nodeStates) {
  const map = new Map((Array.isArray(nodeStates) ? nodeStates : []).map((n) => [n.id, n]));
  return (nodeId) => {
    const node = map.get(nodeId);
    return Boolean(node && node.status === 'completed' && Number(node.revision) > 0);
  };
}

/** 真实调用 computeRejectImpact 计算打回影响集。 */
function computeSandboxImpact({ nodeStates, targetNodeId, reviewNodeId = 'n7_review_final' }) {
  const impact = computeRejectImpact({
    nodes: SANDBOX_NODES,
    edges: SANDBOX_EDGES,
    targetNodeId,
    reviewNodeId,
    canReuse: makeCanReuse(nodeStates),
  });
  const nodeById = new Map(SANDBOX_NODES.map((n) => [n.id, n]));
  const resetTitles = impact.resetNodeIds.map((id) => ({ id, title: nodeById.get(id)?.title || id }));
  const reusedTitles = impact.reusedNodeIds.map((id) => ({ id, title: nodeById.get(id)?.title || id }));
  const reusedParallelVoice = impact.reusedNodeIds.includes('n5_voice');
  return {
    ...impact,
    resetTitles,
    reusedTitles,
    reusedParallelVoice,
    savedVoiceCalls: reusedParallelVoice ? 1 : 0,
    summary: impact.ok
      ? `重跑 ${impact.resetNodeIds.length} 个受影响节点；保留复用 ${impact.reusedNodeIds.length} 个节点${reusedParallelVoice ? '（含并行配音分支 n5_voice，不重复合成、不重复计费）' : ''}`
      : (impact.error || '影响集计算失败'),
  };
}

module.exports = {
  SANDBOX_NOTICE,
  SANDBOX_NOTICE_EN,
  SANDBOX_TEMPLATE_ID,
  SANDBOX_TEMPLATE_FILE,
  SANDBOX_SOP_VERSION,
  SANDBOX_SAMPLE_BRAND,
  SANDBOX_SAMPLE_PRODUCT,
  SANDBOX_TIMING_NOTE,
  SANDBOX_NODES,
  SANDBOX_EDGES,
  SANDBOX_SHOTS,
  SANDBOX_SHOTS_V2,
  SANDBOX_FRAME_FILES,
  SANDBOX_REJECT_TARGETS,
  buildSandboxSop,
  createInitialNodes,
  computeSandboxImpact,
};
