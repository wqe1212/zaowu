'use strict';
/**
 * SOP 工作流文件（.sop.json）加载、校验与编辑辅助工具。
 * 所有错误均以清晰的中文列表返回，方便创作者在界面或文本编辑器中直接排查与魔改。
 */

const NODE_KINDS = ['input', 'data', 'llm', 'image', 'video', 'motion', 'tts', 'compose', 'review'];

const NODE_KIND_LABELS = {
  input: '需求输入',
  data: '数据与工具',
  llm: '导演 / 文本智能体',
  image: '分镜与角色生图',
  video: '动态视频生成',
  motion: 'HTML/SVG 动效渲染',
  tts: '中文配音与字幕',
  compose: '本地成片合成',
  review: '人工审核卡点',
};

const VALID_SLOTS = ['none', 'llm', 'image', 'video', 'tts'];

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

/** 校验一份解析后的 SOP 对象，返回 { ok, errors }。 */
function validateSop(sop) {
  const errors = [];
  if (!sop || typeof sop !== 'object' || Array.isArray(sop)) {
    return { ok: false, errors: ['工作流文件根节点必须是一个 JSON 对象。'] };
  }

  if (!sop.meta || typeof sop.meta !== 'object') {
    errors.push('缺少 meta 元数据对象（需要包含 id 与 name）。');
  } else {
    if (!isNonEmptyString(sop.meta.id)) errors.push('meta.id 不能为空（建议使用英文短横线标识）。');
    if (!isNonEmptyString(sop.meta.name)) errors.push('meta.name 不能为空（工作流显示名称）。');
  }

  if (sop.inputs !== undefined) {
    if (!Array.isArray(sop.inputs)) {
      errors.push('inputs 字段（员工填表参数列表）必须是数组。');
    } else {
      const seenInputKeys = new Set();
      sop.inputs.forEach((item, idx) => {
        if (!item || typeof item !== 'object') {
          errors.push(`第 ${idx + 1} 个表单字段不是合法对象。`);
          return;
        }
        if (!isNonEmptyString(item.key)) {
          errors.push(`第 ${idx + 1} 个表单字段缺少 key。`);
        } else if (seenInputKeys.has(item.key)) {
          errors.push(`表单字段 key 重复：${item.key}。`);
        } else {
          seenInputKeys.add(item.key);
        }
        if (!isNonEmptyString(item.label)) {
          errors.push(`表单字段 "${item.key || `#${idx + 1}`}" 缺少中文显示名称 label。`);
        }
      });
    }
  }

  const nodeIds = new Set();
  if (!Array.isArray(sop.nodes) || sop.nodes.length === 0) {
    errors.push('nodes 必须是非空数组，至少包含 1 个工作流节点。');
  } else {
    sop.nodes.forEach((node, idx) => {
      if (!node || typeof node !== 'object') {
        errors.push(`第 ${idx + 1} 个节点不是合法对象。`);
        return;
      }
      if (!isNonEmptyString(node.id)) {
        errors.push(`第 ${idx + 1} 个节点缺少唯一 id。`);
      } else if (nodeIds.has(node.id)) {
        errors.push(`节点 id 重复：${node.id}。`);
      } else {
        nodeIds.add(node.id);
      }
      if (!isNonEmptyString(node.title)) {
        errors.push(`节点 "${node.id || `#${idx + 1}`}" 缺少标题 title。`);
      }
      if (!NODE_KINDS.includes(node.kind)) {
        errors.push(`节点 "${node.id || `#${idx + 1}`}" 的类型 kind="${node.kind}" 不受支持，可选：${NODE_KINDS.join(' / ')}。`);
      }
      if (node.slot !== undefined && !VALID_SLOTS.includes(node.slot)) {
        errors.push(`节点 "${node.id || `#${idx + 1}`}" 的模型槽位 slot="${node.slot}" 不受支持，可选：${VALID_SLOTS.join(' / ')}。`);
      }
      if (node.position !== undefined) {
        const posOk = node.position && typeof node.position.x === 'number' && Number.isFinite(node.position.x)
          && typeof node.position.y === 'number' && Number.isFinite(node.position.y);
        if (!posOk) {
          errors.push(`节点 "${node.id || `#${idx + 1}`}" 的坐标 position 必须是包含有限数字 x、y 的对象。`);
        }
      }
    });
  }

  if (sop.edges !== undefined) {
    if (!Array.isArray(sop.edges)) {
      errors.push('edges（节点连线）必须是数组。');
    } else {
      sop.edges.forEach((edge, idx) => {
        if (!edge || typeof edge !== 'object') {
          errors.push(`第 ${idx + 1} 条连线不是合法对象。`);
          return;
        }
        if (!isNonEmptyString(edge.source) || !isNonEmptyString(edge.target)) {
          errors.push(`第 ${idx + 1} 条连线缺少起点 source 或终点 target。`);
          return;
        }
        if (edge.source === edge.target) {
          errors.push(`第 ${idx + 1} 条连线不能自己连自己（${edge.source}）。`);
        }
        if (nodeIds.size > 0) {
          if (!nodeIds.has(edge.source)) errors.push(`第 ${idx + 1} 条连线引用了不存在的起点节点：${edge.source}。`);
          if (!nodeIds.has(edge.target)) errors.push(`第 ${idx + 1} 条连线引用了不存在的终点节点：${edge.target}。`);
        }
      });
    }
  }

  return { ok: errors.length === 0, errors };
}

/** 补全默认字段与自动横向/网格坐标，便于渲染进程稳定展示。 */
function normalizeSop(sop) {
  const clone = JSON.parse(JSON.stringify(sop));
  clone.schemaVersion = clone.schemaVersion || '1.0';
  clone.meta = Object.assign({
    category: '通用',
    version: '1.0.0',
    author: '匿名创作者',
    description: '',
    tier: 'free',
  }, clone.meta || {});
  clone.inputs = Array.isArray(clone.inputs) ? clone.inputs : [];
  clone.nodes = (Array.isArray(clone.nodes) ? clone.nodes : []).map((node, idx) => {
    const col = idx % 3;
    const row = Math.floor(idx / 3);
    const defaultPos = { x: 40 + col * 320, y: 40 + row * 210 };
    return Object.assign({
      slot: node.kind === 'llm' || node.kind === 'image' || node.kind === 'video' || node.kind === 'tts' ? node.kind : 'none',
      roleLabel: node.roleLabel || NODE_KIND_LABELS[node.kind] || '自定义环节',
      systemPrompt: '',
      inputMapping: [],
      outputSchema: [],
      requiresReview: node.kind === 'review',
    }, node, {
      position: node.position && typeof node.position.x === 'number' ? node.position : defaultPos,
    });
  });
  clone.edges = (Array.isArray(clone.edges) ? clone.edges : []).map((edge, idx) => {
    const labelStr = String(edge.label || '');
    const inferredReject = edge.edgeType === 'reject'
      || /驳回|退回|打回|重做|返工|不通过/.test(labelStr);
    return Object.assign({
      id: edge.id || `e_${edge.source}_${edge.target}_${idx + 1}`,
      label: labelStr,
      edgeType: inferredReject ? 'reject' : 'flow',
      ...(inferredReject ? { maxRetries: Number(edge.maxRetries) > 0 ? Number(edge.maxRetries) : 3 } : {}),
    }, edge, {
      edgeType: edge.edgeType === 'reject' || inferredReject ? 'reject' : 'flow',
    });
  });
  return clone;
}

/** 解析 JSON 文本并校验，返回 { ok, sop, errors }。 */
function parseSopJson(jsonText) {
  let parsed;
  try {
    parsed = JSON.parse(String(jsonText || '').replace(/^\uFEFF/, ''));
  } catch (err) {
    return { ok: false, sop: null, errors: [`JSON 格式解析失败：${err.message}`] };
  }
  const check = validateSop(parsed);
  if (!check.ok) {
    return { ok: false, sop: null, errors: check.errors };
  }
  return { ok: true, sop: normalizeSop(parsed), errors: [] };
}

module.exports = {
  NODE_KINDS,
  NODE_KIND_LABELS,
  VALID_SLOTS,
  validateSop,
  normalizeSop,
  parseSopJson,
};
