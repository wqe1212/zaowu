'use strict';
/**
 * SOP 工作流文件（.sop.json）加载、校验与编辑辅助工具。
 * 所有错误均以清晰的中文列表返回，方便创作者在界面或文本编辑器中直接排查与魔改。
 */

const NODE_KINDS = [
  'input',
  'data',
  'llm',
  'image',
  'video',
  'motion',
  'tts',
  'compose',
  'review',
  // v2.0 企业级与多模态扩展节点类型
  'connector',
  'design_artifact',
  'vlm_judge',
  'router',
  'map_fanout',
  'reduce',
  'subflow',
  'memory_write',
  'trigger',
];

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
  connector: '企业数据连接器',
  design_artifact: '设计稿 / 交互页生成',
  vlm_judge: '视觉多模态质检',
  router: '条件路由分支',
  map_fanout: '批量并发扇出',
  reduce: '分支结果归约',
  subflow: '子工作流调用',
  memory_write: '品牌记忆回写',
  trigger: '事件与定时触发',
};

const VALID_SLOTS = ['none', 'llm', 'image', 'video', 'tts', 'vlm'];
const VALID_TIERS = ['draft', 'standard', 'hero'];
const VALID_FALLBACK_POLICIES = ['stop', 'skip', 'local', 'fallback_model'];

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
      if (node.tier !== undefined && !VALID_TIERS.includes(node.tier)) {
        errors.push(`节点 "${node.id || `#${idx + 1}`}" 的质量档位 tier="${node.tier}" 不受支持，可选：${VALID_TIERS.join(' / ')}。`);
      }
      if (node.fallbackPolicy !== undefined) {
        const fpStr = typeof node.fallbackPolicy === 'string'
          ? node.fallbackPolicy
          : (node.fallbackPolicy && typeof node.fallbackPolicy === 'object' ? node.fallbackPolicy.mode : '');
        if (fpStr && !VALID_FALLBACK_POLICIES.includes(fpStr)) {
          errors.push(`节点 "${node.id || `#${idx + 1}`}" 的降级策略 fallbackPolicy="${fpStr}" 不受支持，可选：${VALID_FALLBACK_POLICIES.join(' / ')}。`);
        }
      }
      if (node.retryPolicy !== undefined && (typeof node.retryPolicy !== 'object' || node.retryPolicy === null || Array.isArray(node.retryPolicy))) {
        errors.push(`节点 "${node.id || `#${idx + 1}`}" 的重试策略 retryPolicy 必须是对象。`);
      }
      if (node.budgetCap !== undefined) {
        const capNum = Number(node.budgetCap);
        if (!Number.isFinite(capNum) || capNum < 0) {
          errors.push(`节点 "${node.id || `#${idx + 1}`}" 的预算上限 budgetCap 必须是非负数字。`);
        }
      }
      for (const modelKey of ['llmModel', 'imageModel', 'videoModel']) {
        if (node[modelKey] !== undefined && typeof node[modelKey] !== 'string') {
          errors.push(`节点 "${node.id || `#${idx + 1}`}" 的 ${modelKey} 必须是字符串。`);
        }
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
      slot: node.kind === 'llm' || node.kind === 'image' || node.kind === 'video' || node.kind === 'tts'
        ? node.kind
        : (node.kind === 'vlm_judge' ? 'vlm' : 'none'),
      roleLabel: node.roleLabel || NODE_KIND_LABELS[node.kind] || '自定义环节',
      systemPrompt: '',
      inputMapping: [],
      outputSchema: [],
      requiresReview: node.kind === 'review',
      ...(node.llmModel !== undefined ? { llmModel: node.llmModel } : {}),
      ...(node.imageModel !== undefined ? { imageModel: node.imageModel } : {}),
      ...(node.videoModel !== undefined ? { videoModel: node.videoModel } : {}),
      ...(node.tier !== undefined ? { tier: node.tier } : {}),
      ...(node.fallbackPolicy !== undefined ? { fallbackPolicy: node.fallbackPolicy } : {}),
      ...(node.retryPolicy !== undefined ? { retryPolicy: node.retryPolicy } : {}),
      ...(node.budgetCap !== undefined ? { budgetCap: node.budgetCap } : {}),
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

/**
 * 静态数据流检查器：
 * 1) 检出 inputMapping / systemPrompt 中引用不存在节点或未声明 inputs 字段的悬空引用；
 * 2) 检出审校旁路：审校门下游节点绕过审校门直接消费被审校上游节点的输出字段。
 */
function validateSopDataflow(sop) {
  const errors = [];
  const warnings = [];
  const bypasses = [];
  const danglingRefs = [];

  if (!sop || typeof sop !== 'object' || !Array.isArray(sop.nodes)) {
    return { ok: false, errors: ['无效的 SOP 对象：缺少 nodes 数组。'], warnings, bypasses, danglingRefs };
  }

  const nodes = sop.nodes;
  const edges = Array.isArray(sop.edges) ? sop.edges : [];
  const nodeById = new Map(nodes.map((n) => [String(n.id), n]));
  const inputKeys = new Set((Array.isArray(sop.inputs) ? sop.inputs : []).map((i) => String(i?.key || '')).filter(Boolean));
  const hasDeclaredInputs = Array.isArray(sop.inputs) && sop.inputs.length > 0;

  // 构建主干流向邻接表（排除 reject 边）
  const outAdj = new Map(nodes.map((n) => [String(n.id), []]));
  const inAdj = new Map(nodes.map((n) => [String(n.id), []]));
  for (const e of edges) {
    if (!e || e.edgeType === 'reject') continue;
    const src = String(e.source || '');
    const tgt = String(e.target || '');
    if (!nodeById.has(src) || !nodeById.has(tgt) || src === tgt) continue;
    outAdj.get(src).push(tgt);
    inAdj.get(tgt).push(src);
  }

  const collectDownstream = (startId) => {
    const visited = new Set();
    const stack = [...(outAdj.get(startId) || [])];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (visited.has(cur) || cur === startId) continue;
      visited.add(cur);
      for (const nxt of outAdj.get(cur) || []) {
        if (!visited.has(nxt)) stack.push(nxt);
      }
    }
    return visited;
  };

  const extractTemplateRefs = (text) => {
    const refs = [];
    const re = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
    let m;
    while ((m = re.exec(String(text || ''))) !== null) {
      refs.push(m[1]);
    }
    return refs;
  };

  // 1) 检查悬空引用
  const builtinCtxKeys = new Set(['inputs', 'env', 'memory', 'brandMemory', 'item', 'index', 'loop']);
  for (const node of nodes) {
    const nId = String(node.id);
    const items = Array.isArray(node.inputMapping) ? node.inputMapping : [];
    for (const item of items) {
      const refs = extractTemplateRefs(item?.source);
      for (const expr of refs) {
        const parts = expr.split('.');
        const root = parts[0];
        if (!root) continue;
        if (root === 'inputs') {
          const inputField = parts[1];
          if (hasDeclaredInputs && inputField && !inputKeys.has(inputField) && !inputField.startsWith('_')) {
            const msg = `节点 "${nId}" 的 inputMapping.${item.key} 引用了未在 inputs 中声明的字段：{{${expr}}}`;
            danglingRefs.push({ nodeId: nId, key: item.key, expr, reason: 'missing_input', message: msg });
            warnings.push(msg);
          }
          continue;
        }
        if (builtinCtxKeys.has(root)) continue;
        if (!nodeById.has(root)) {
          const msg = `节点 "${nId}" 的 inputMapping.${item.key} 引用了不存在的上游节点：{{${expr}}}`;
          danglingRefs.push({ nodeId: nId, key: item.key, expr, reason: 'missing_node', message: msg });
          errors.push(msg);
        }
      }
    }
  }

  // 2) 检查审校旁路：仅检查具有显式 review 门性质且 downstream 引用了被审校节点所覆盖的字段
  const reviewNodes = nodes.filter((n) => n.kind === 'review' || n.requiresReview === true);
  for (const rNode of reviewNodes) {
    const rId = String(rNode.id);
    const directUpstreamIds = new Set(inAdj.get(rId) || []);
    if (directUpstreamIds.size === 0) continue;

    // 收集审校节点承接的字段名集合：
    // - 纯审校门（kind === 'review'）会透传上游对象，覆盖 outputSchema 与 inputMapping 的 key；
    // - 生产兼审校节点（如 image/llm 设 requiresReview: true）仅覆盖自身 outputSchema 声明的产出字段，避免误报。
    const coveredFields = new Set();
    for (const f of Array.isArray(rNode.outputSchema) ? rNode.outputSchema : []) {
      if (f && f.key) coveredFields.add(String(f.key));
    }
    if (rNode.kind === 'review') {
      for (const m of Array.isArray(rNode.inputMapping) ? rNode.inputMapping : []) {
        if (m && m.key) coveredFields.add(String(m.key));
      }
    }

    const downstreamIds = collectDownstream(rId);
    for (const dId of downstreamIds) {
      const dNode = nodeById.get(dId);
      if (!dNode) continue;
      // 跳过另一个仅做聚合或回写的后续审校自身引用前一个节点以外的情况：
      // 凡是 downstream 在 inputMapping 直接引用了 directUpstream 的某个被审校覆盖的字段，即构成审校旁路。
      const mappings = Array.isArray(dNode.inputMapping) ? dNode.inputMapping : [];
      for (const m of mappings) {
        const refs = extractTemplateRefs(m?.source);
        for (const expr of refs) {
          const [refNodeId, refField] = expr.split('.');
          if (!directUpstreamIds.has(refNodeId)) continue;
          if (!refField) continue;
          // 仅当审校门确实承接该字段（或审校门与被审校节点共用该字段）时判定为旁路
          if (coveredFields.has(refField)) {
            const msg = `审校旁路：下游节点 "${dId}" (${dNode.title}) 的 inputMapping.${m.key} 绕过审校门 "${rId}" (${rNode.title}) 直接引用了 {{${expr}}}，请改为 {{${rId}.${refField}}}。`;
            bypasses.push({
              reviewNodeId: rId,
              upstreamNodeId: refNodeId,
              downstreamNodeId: dId,
              field: refField,
              mappingKey: m.key,
              expr,
              message: msg,
            });
            errors.push(msg);
          }
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    bypasses,
    danglingRefs,
  };
}

module.exports = {
  NODE_KINDS,
  NODE_KIND_LABELS,
  VALID_SLOTS,
  VALID_TIERS,
  VALID_FALLBACK_POLICIES,
  validateSop,
  validateSopDataflow,
  normalizeSop,
  parseSopJson,
};
