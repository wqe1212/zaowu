'use strict';
/**
 * 专家工作流（.sop.json）与无限画布（board）之间的通用双向同步层。
 *
 * 设计原则：
 * 1. 纯函数、无 Electron / React 依赖，主进程 IPC 与单测共用；
 * 2. 画布只是工作流的呈现与微调层，任何卡片修改都能按 sopNodeId 精确回写；
 * 3. 不写死任何行业案例：节点类型到卡片类型的映射全部由 kind 决定。
 */

const CARD_TYPE_BY_KIND = Object.freeze({
  input: 'note',
  data: 'text',
  llm: 'text',
  image: 'image',
  video: 'video',
  motion: 'video',
  tts: 'audio',
  compose: 'compose',
  review: 'note',
  connector: 'text',
  design_artifact: 'image',
  vlm_judge: 'note',
  router: 'note',
  map_fanout: 'note',
  reduce: 'note',
  subflow: 'note',
  memory_write: 'note',
  trigger: 'note',
});

const KIND_BADGE_ZH = Object.freeze({
  input: '需求输入',
  data: '数据与工具',
  llm: '文本智能体',
  image: '分镜生图',
  video: '动态视频',
  motion: 'HTML/SVG 动效',
  tts: '配音字幕',
  compose: '成片合成',
  review: '人工审核',
  connector: '数据连接器',
  design_artifact: '设计产物',
  vlm_judge: '多模态质检',
  router: '条件分支',
  map_fanout: '批量扇出',
  reduce: '结果归约',
  subflow: '子工作流',
  memory_write: '品牌记忆',
  trigger: '触发器',
});

const KIND_BADGE_EN = Object.freeze({
  input: 'Input',
  data: 'Data',
  llm: 'Text agent',
  image: 'Storyboard',
  video: 'Video',
  motion: 'HTML/SVG motion',
  tts: 'Voice',
  compose: 'Compose',
  review: 'Review gate',
  connector: 'Connector',
  design_artifact: 'Design artifact',
  vlm_judge: 'VLM judge',
  router: 'Router',
  map_fanout: 'Fan-out',
  reduce: 'Reduce',
  subflow: 'Subflow',
  memory_write: 'Brand memory',
  trigger: 'Trigger',
});

function isEnLocale(locale = '') {
  return /^en(-|$)/i.test(String(locale || ''));
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value === undefined ? null : value));
}

function kindToCardType(kind, locale = '') {
  const mapped = CARD_TYPE_BY_KIND[String(kind || '')];
  if (mapped) return mapped;
  return isEnLocale(locale) ? 'text' : 'note';
}

function kindBadge(kind, locale = '') {
  const table = isEnLocale(locale) ? KIND_BADGE_EN : KIND_BADGE_ZH;
  return table[String(kind || '')] || (isEnLocale(locale) ? 'Step' : '工作流环节');
}

function safeText(value, max = 1200) {
  return String(value === undefined || value === null ? '' : value).slice(0, max);
}

function summarizeNodeParams(node) {
  const bits = [];
  const duration = Number(node?.durationSec);
  if (Number.isFinite(duration) && duration > 0) bits.push(`时长 ${duration}s`);
  const ratio = String(node?.ratio || '').trim();
  if (ratio) bits.push(ratio);
  const model = String(node?.model || '').trim();
  if (model) bits.push(model);
  const cameraMove = String(node?.cameraMove || '').trim();
  if (cameraMove) bits.push(cameraMove);
  const action = String(node?.dataAction || '').trim();
  if (action === 'http_get') bits.push('HTTP 拉数');
  if (action === 'http_post') bits.push('HTTP 回写');
  return bits.join(' · ');
}

function resolveNodePosition(node, index, total) {
  const pos = node?.position && Number.isFinite(Number(node.position.x)) && Number.isFinite(Number(node.position.y))
    ? { x: Number(node.position.x), y: Number(node.position.y) }
    : { x: 90 + (index % 3) * 340, y: 120 + Math.floor(index / 3) * 250 };
  return { x: Math.round(pos.x), y: Math.round(pos.y) };
}

function outputForNode(nodeOutputs, nodeId) {
  if (!nodeOutputs || typeof nodeOutputs !== 'object') return null;
  return nodeOutputs[nodeId] && typeof nodeOutputs[nodeId] === 'object' ? nodeOutputs[nodeId] : null;
}

function outputPatchForCard(node, output, locale = '') {
  const en = isEnLocale(locale);
  if (!output) return {};
  const patch = {};
  const status = String(output.status || '').trim();
  if (status) patch.status = status;
  const mp4 = String(output.mp4Path || output.videoPath || '').trim();
  if (mp4) patch.videoPath = mp4;
  const img = String(output.imagePath || output.snapshotPath || '').trim();
  if (img) patch.imagePath = img;
  const audio = String(output.audioPath || '').trim();
  if (audio) patch.audioPath = audio;
  if (output._placeholder === true) patch._placeholder = true;
  if (output.errorText) patch.errorText = safeText(output.errorText, 400);
  if (node?.kind === 'motion' && mp4) {
    patch.badgeText = en ? 'HTML/SVG motion rendered' : 'HTML/SVG 动效已渲染';
  }
  return patch;
}

function buildCardData(node, options = {}) {
  const {
    sopId = '',
    sopPath = '',
    locale = '',
    nodeOutputs = null,
  } = options;
  const en = isEnLocale(locale);
  const output = outputForNode(nodeOutputs, node.id);
  const paramsSummary = summarizeNodeParams(node);
  const data = {
    title: String(node.title || node.id || (en ? 'Untitled step' : '未命名环节')),
    prompt: safeText(node.systemPrompt || '', 2400),
    sopNodeId: String(node.id || ''),
    sopId: String(sopId || ''),
    sopPath: String(sopPath || ''),
    sopKind: String(node.kind || ''),
    badgeText: `${kindBadge(node.kind, locale)}${paramsSummary ? ` · ${paramsSummary}` : ''}`,
    status: output ? (output._placeholder === true ? 'done' : 'done') : 'prompted',
    ratio: String(node.ratio || '16:9'),
    locked: Boolean(node.canvas?.locked || node.locked),
    durationSec: Number(node.durationSec) > 0 ? Number(node.durationSec) : undefined,
    model: String(node.model || ''),
    cameraMove: String(node.cameraMove || ''),
    dataAction: String(node.dataAction || ''),
    stageSpec: node.stageSpec && typeof node.stageSpec === 'object' ? cloneJson(node.stageSpec) : null,
    ...outputPatchForCard(node, output, locale),
  };
  if (node.kind === 'motion') {
    data.renderMode = 'html_motion';
    data.badgeText = `${kindBadge('motion', locale)}${paramsSummary ? ` · ${paramsSummary}` : ''}`;
  }
  return data;
}

function boardEdgeFromSopEdge(edge) {
  const isReject = String(edge?.edgeType || '') === 'reject';
  return {
    id: `sop-edge-${String(edge.id || `${edge.source}-${edge.target}`)}`,
    source: `sop-node-${edge.source}`,
    target: `sop-node-${edge.target}`,
    label: `${isReject ? '打回 · ' : ''}${String(edge.label || (isReject ? '不通过重做' : '流转'))}`,
    data: { edgeType: isReject ? 'reject' : 'flow', sopEdgeId: String(edge.id || '') },
    ...(isReject ? { animated: false, style: { strokeDasharray: '6 4' } } : {}),
  };
}

function collectStageSourceNode(sop) {
  const nodes = Array.isArray(sop?.nodes) ? sop.nodes : [];
  return nodes.find((n) => n && n.kind === 'motion' && n.stageSpec)
    || nodes.find((n) => n && n.kind === 'video')
    || nodes.find((n) => n && n.kind === 'motion')
    || null;
}

function buildStageCard(sop, options = {}) {
  const source = collectStageSourceNode(sop);
  if (!source) return null;
  const en = isEnLocale(options.locale);
  const spec = source.stageSpec && typeof source.stageSpec === 'object' ? source.stageSpec : null;
  const camera = spec?.camera && typeof spec.camera === 'object' ? spec.camera : {};
  return {
    id: 'sop-stage3d',
    type: 'infStage3d',
    position: { x: 90, y: 520 },
    data: {
      title: en ? '3D white-model stage' : '3D 白模舞台',
      shotType: String(camera.shotType || (en ? 'Medium shot · product stage' : '中景 · 产品舞台')),
      focalMm: Number(camera.focalMm) || 35,
      cameraMove: String(source.cameraMove || camera.moveLabel || (en ? 'Slow orbit' : '缓慢环绕')),
      subjectPose: String(spec?.subjectPose || (en ? 'Parametric white model' : '参数化白模主体')),
      note: en
        ? 'Generated from the workflow stageSpec. Drag to tune the camera and send frames back to the workflow.'
        : '由工作流 stageSpec 生成，可拖动调机位并把画面回传工作流。',
      stageSpec: spec ? cloneJson(spec) : null,
      sopNodeId: source.id,
      sopId: String(sop?.meta?.id || ''),
      sopPath: String(options.sopPath || ''),
    },
  };
}

/**
 * 由专家工作流生成/刷新一块无限画布。
 * 已存在的同 sopNodeId 卡片会保留人工拖动后的位置，只刷新内容与状态。
 */
function buildBoardFromSop(sop, options = {}) {
  if (!sop || typeof sop !== 'object' || !Array.isArray(sop.nodes)) {
    return { ok: false, errors: ['缺少可同步的工作流节点。'], board: null };
  }
  const locale = String(options.locale || '');
  const en = isEnLocale(locale);
  const sopId = String(sop.meta?.id || options.sopId || 'workflow');
  const sopPath = String(options.sopPath || '');
  const boardId = String(options.boardId || `sop-${sopId}`).replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 64) || 'sop-board';
  const existing = options.existingBoard && typeof options.existingBoard === 'object' ? options.existingBoard : null;
  const existingByNode = new Map();
  if (existing && Array.isArray(existing.nodes)) {
    existing.nodes.forEach((card) => {
      const nid = String(card?.data?.sopNodeId || '');
      if (nid) existingByNode.set(nid, card);
    });
  }

  const nodes = sop.nodes.map((node, index) => {
    const id = `sop-node-${node.id}`;
    const prev = existingByNode.get(String(node.id));
    return {
      id,
      type: kindToCardType(node.kind, locale),
      position: prev?.position || resolveNodePosition(node, index, sop.nodes.length),
      data: {
        ...buildCardData(node, { sopId, sopPath, locale, nodeOutputs: options.nodeOutputs }),
        ...(prev?.data?.sopNodeId ? { locked: Boolean(prev.data.locked) } : {}),
      },
    };
  });

  const edges = (Array.isArray(sop.edges) ? sop.edges : [])
    .filter((edge) => edge && edge.source && edge.target)
    .map(boardEdgeFromSopEdge);

  const stageCard = buildStageCard(sop, { locale, sopPath });
  if (stageCard) {
    const target = nodes.find((n) => n.data.sopNodeId === stageCard.data.sopNodeId);
    nodes.push(stageCard);
    if (target) {
      edges.push({
        id: 'sop-edge-stage-ref',
        source: stageCard.id,
        target: target.id,
        label: en ? 'Camera reference' : '机位与构图参考',
        data: { edgeType: 'flow', sopEdgeId: '' },
      });
    }
  }

  const board = {
    id: boardId,
    title: String(options.title || `${sop.meta?.name || sopId} · ${en ? 'Live canvas' : '联动画布'}`),
    updatedAt: new Date().toISOString(),
    linkedSopId: sopId,
    linkedNodeId: '',
    linkedNodeTitle: String(sop.meta?.name || ''),
    voiceCast: Array.isArray(sop.meta?.voiceCast) ? sop.meta.voiceCast : [],
    audioMode: String(sop.meta?.audioMode || ''),
    nodes,
    edges,
  };
  return { ok: true, errors: [], board, boardId, sopId };
}

function findSopNodeIdForCard(sop, patch) {
  const explicit = String(patch?.sopNodeId || patch?.nodeId || '').trim();
  if (explicit) return explicit.replace(/^sop-node-/, '');
  return '';
}

function applySinglePatch(node, patch) {
  let changed = false;
  const set = (key, value, normalize = (v) => v) => {
    const next = normalize(value);
    if (next === undefined) return;
    if (JSON.stringify(node[key]) === JSON.stringify(next)) return;
    node[key] = next;
    changed = true;
  };
  if (patch.prompt !== undefined || patch.systemPrompt !== undefined) {
    set('systemPrompt', String(patch.prompt !== undefined ? patch.prompt : patch.systemPrompt), (v) => v);
  }
  if (patch.title !== undefined) set('title', String(patch.title), (v) => v.trim() || node.title);
  if (patch.ratio !== undefined) set('ratio', String(patch.ratio || ''), (v) => v);
  if (patch.model !== undefined) set('model', String(patch.model || ''), (v) => v);
  if (patch.cameraMove !== undefined) set('cameraMove', String(patch.cameraMove || ''), (v) => v);
  if (patch.durationSec !== undefined) {
    const d = Number(patch.durationSec);
    set('durationSec', Number.isFinite(d) && d > 0 ? Math.min(600, d) : undefined, (v) => v);
  }
  if (patch.stageSpec !== undefined && patch.stageSpec && typeof patch.stageSpec === 'object') {
    set('stageSpec', cloneJson(patch.stageSpec), (v) => v);
  }
  const lockFlag = patch.locked !== undefined ? patch.locked : patch.lock;
  if (lockFlag !== undefined) {
    node.canvas = node.canvas && typeof node.canvas === 'object' ? node.canvas : {};
    const nextLocked = Boolean(lockFlag);
    if (Boolean(node.canvas.locked) !== nextLocked || Boolean(node.locked) !== nextLocked) {
      node.canvas.locked = nextLocked;
      node.locked = nextLocked;
      changed = true;
    }
  }
  if (patch.position && Number.isFinite(Number(patch.position.x)) && Number.isFinite(Number(patch.position.y))) {
    node.canvas = node.canvas && typeof node.canvas === 'object' ? node.canvas : {};
    const nextPos = { x: Math.round(Number(patch.position.x)), y: Math.round(Number(patch.position.y)) };
    if (JSON.stringify(node.canvas.position) !== JSON.stringify(nextPos)) {
      node.canvas.position = nextPos;
      changed = true;
    }
  }
  return changed;
}

/**
 * 把无限画布上的人工微调写回工作流节点（就地克隆，不修改入参）。
 * patches: [{ sopNodeId|nodeId, prompt, title, ratio, durationSec, model, cameraMove, stageSpec, locked, position }]
 */
function applyCardPatchesToSop(sop, patches) {
  if (!sop || typeof sop !== 'object' || !Array.isArray(sop.nodes)) {
    return { ok: false, errors: ['工作流节点缺失，无法回写。'], sop: null, changedNodeIds: [] };
  }
  const list = Array.isArray(patches) ? patches : [];
  if (list.length === 0) {
    return { ok: true, errors: [], sop: cloneJson(sop), changedNodeIds: [] };
  }
  const next = cloneJson(sop);
  const byId = new Map(next.nodes.map((node) => [String(node.id), node]));
  const changedNodeIds = [];
  const errors = [];
  for (const patch of list) {
    const nodeId = findSopNodeIdForCard(next, patch);
    if (!nodeId) {
      errors.push('缺少 sopNodeId，已跳过一条卡片回写。');
      continue;
    }
    const target = byId.get(nodeId);
    if (!target) {
      errors.push(`工作流中不存在节点 ${nodeId}。`);
      continue;
    }
    if (applySinglePatch(target, patch)) changedNodeIds.push(nodeId);
  }
  return {
    ok: errors.length === 0,
    errors,
    sop: next,
    changedNodeIds: Array.from(new Set(changedNodeIds)),
  };
}

function cardPatchFromBoardNode(node) {
  if (!node || typeof node !== 'object') return null;
  const data = node.data || {};
  const sopNodeId = String(data.sopNodeId || '').replace(/^sop-node-/, '');
  if (!sopNodeId) return null;
  return {
    sopNodeId,
    prompt: data.prompt,
    title: data.title,
    ratio: data.ratio,
    model: data.model,
    cameraMove: data.cameraMove,
    durationSec: data.durationSec,
    locked: data.locked,
    stageSpec: data.stageSpec,
    position: node.position,
  };
}

module.exports = {
  CARD_TYPE_BY_KIND,
  kindToCardType,
  kindBadge,
  summarizeNodeParams,
  buildCardData,
  buildBoardFromSop,
  buildStageCard,
  applyCardPatchesToSop,
  cardPatchFromBoardNode,
  outputPatchForCard,
};
