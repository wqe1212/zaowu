'use strict';

/**
 * 造物设计工作室 Agentic Loop 与 Custom Agents 编排内核。
 *
 * 架构要点：
 * 1. Custom Agents（5 个专职设计智能体角色，可热切换并支持 Handoff）；
 * 2. Shared State 快照注入（只传轻量结构与锚点摘要，不把 40KB 整页 HTML 塞进历史导致 Context Bloat）；
 * 3. Tool-Mediated Agentic Loop（兼容 HTTP Function Calling 与 ACP MCP tools/executeTool 双通道）；
 * 4. Human-in-the-Loop Interrupts（Plan 模式或模糊需求先发澄清确认卡，确认后原地续跑）；
 * 5. 三源统一版本撤销栈（对话改稿 / Tweaks 微调 / 精修画布共享同一条 Revision 时间线）。
 */
const fs = require('fs');
const path = require('path');

const DESIGN_AGENTS = [
  {
    id: 'design-director',
    name: '全案设计总监',
    shortName: '设计总监',
    role: '综合策划 · 原型 / 海报 / Deck 统筹',
    badge: '综合',
    defaultTemplateId: 'landing',
    recommendedMode: 'agent',
    systemDirective: [
      '你是造物设计工作室的「全案设计总监」。',
      '先理解业务目标、受众与品牌调性，再自主调度工具完成参考链接调研、活产物构建、局部精修、视觉评审或交付导出。',
      '除非用户明确要求只讨论方案（Plan 模式）或核心信息严重缺失，否则直接调用对应工具产出可交互作品，并用简洁中文总结你做了什么。',
    ].join('\n'),
  },
  {
    id: 'ui-prototyper',
    name: '交互原型师',
    shortName: '原型师',
    role: '高保真 Web / App 交互原型与组件状态',
    badge: '原型',
    defaultTemplateId: 'prototype',
    recommendedMode: 'agent',
    systemDirective: [
      '你是造物设计工作室的「高级交互原型师」，对标 Linear / Claude Design / Vercel v0 水准。',
      '重点关注信息架构、真实交互状态切换（Tab、筛选、弹窗、表单校验）、桌面与移动端响应式以及零溢出布局。',
      '生成或修改设计稿时确保每个核心区块与控件带清晰的 data-zw-id 以便后续局部精修。',
    ].join('\n'),
  },
  {
    id: 'brand-visual',
    name: '品牌视觉官',
    shortName: '视觉官',
    role: '主视觉海报 · 社媒套图 · DESIGN.md 令牌严控',
    badge: '品牌',
    defaultTemplateId: 'poster',
    recommendedMode: 'agent',
    systemDirective: [
      '你是造物设计工作室的「品牌视觉官」，擅长高辨识度平面构图、版式节奏与品牌令牌一致性。',
      '严格遵循当前 Brand Kit 的色板、字体阶梯与圆角规范，确保所有主体色与文字满足 WCAG 对比度标准。',
    ].join('\n'),
  },
  {
    id: 'motion-director',
    name: 'HyperFrames 动效导演',
    shortName: '动效师',
    role: '60fps 声明式时间轴发布片头与动态图形',
    badge: '60fps',
    defaultTemplateId: 'hyperframes',
    recommendedMode: 'agent',
    systemDirective: [
      '你是造物设计工作室的「HyperFrames 动效导演」，专注 60fps 浏览器内声明式 HTML/CSS/SVG 动效片头与产品发布片。',
      '构建动效产物时使用 templateId="hyperframes"，确保镜头节奏清晰（data-start / data-duration / window.__timelines），支持无损导出 1080P MP4。',
    ].join('\n'),
  },
  {
    id: 'design-critic',
    name: '视觉评审官',
    shortName: '评审官',
    role: '真实 WCAG / 布局 / 需求覆盖审计与精准修复',
    badge: '评审',
    defaultTemplateId: 'landing',
    recommendedMode: 'agent',
    systemDirective: [
      '你是造物设计工作室的「视觉评审官」。',
      '面对已有产物时，优先调用 design_self_review 执行真实五维审计，指出具体版面、对比度、Token 覆盖与需求缺口，并给出精准可执行的局部修复或直接执行修复。',
    ].join('\n'),
  },
];

function getDesignAgentById(agentId) {
  return DESIGN_AGENTS.find((a) => a.id === agentId) || DESIGN_AGENTS[0];
}

function buildLlmCallParams(llmCfg, extra = {}) {
  const acpArgs = Array.isArray(llmCfg?.acpArgs)
    ? llmCfg.acpArgs
    : (Array.isArray(llmCfg?.args) ? llmCfg.args : []);
  return {
    cfg: llmCfg,
    baseUrl: llmCfg?.baseUrl || '',
    apiKey: llmCfg?.apiKey || '',
    model: llmCfg?.model || '',
    apiProtocol: llmCfg?.apiProtocol || llmCfg?.protocol || 'auto',
    providerType: llmCfg?.providerType || '',
    providerId: llmCfg?.providerId || '',
    acpAgentId: llmCfg?.acpAgentId || llmCfg?.providerId || '',
    binaryPath: llmCfg?.binaryPath || '',
    args: acpArgs,
    acpArgs,
    thoughtLevel: llmCfg?.thoughtLevel || '',
    thoughtConfigId: llmCfg?.thoughtConfigId || '',
    customChatPath: llmCfg?.customChatPath || '',
    customHeaders: llmCfg?.customHeaders || '',
    userDataDir: llmCfg?.userDataDir || '',
    cwd: llmCfg?.cwd || '',
    ...extra,
  };
}

/**
 * 统一三源版本撤销栈（对话改稿 / Tweaks / 精修画布共享同一条时间线）。
 */
const MAX_REVISIONS = 30;

function readRevisionStack(artifactDir) {
  const stackPath = path.join(artifactDir, 'revisions.json');
  try {
    if (fs.existsSync(stackPath)) {
      const parsed = JSON.parse(fs.readFileSync(stackPath, 'utf8'));
      if (parsed && Array.isArray(parsed.entries)) {
        return {
          cursor: Number.isInteger(parsed.cursor) ? parsed.cursor : parsed.entries.length - 1,
          entries: parsed.entries,
        };
      }
    }
  } catch {}
  return { cursor: -1, entries: [] };
}

function writeRevisionStack(artifactDir, stack) {
  const stackPath = path.join(artifactDir, 'revisions.json');
  const tmpPath = `${stackPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(stack, null, 2), 'utf8');
  fs.renameSync(tmpPath, stackPath);
}

function pushArtifactRevision(artifactDir, snapshot = {}) {
  if (!artifactDir || !fs.existsSync(artifactDir)) return null;
  const revDir = path.join(artifactDir, 'revisions');
  fs.mkdirSync(revDir, { recursive: true });
  const stack = readRevisionStack(artifactDir);
  // 若当前处于撤销后的中间节点，新改动截断 redo 分支
  const baseEntries = stack.cursor >= 0 && stack.cursor < stack.entries.length - 1
    ? stack.entries.slice(0, stack.cursor + 1)
    : stack.entries.slice();

  const revId = `rev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const htmlFile = `${revId}.html`;
  const htmlContent = typeof snapshot.html === 'string'
    ? snapshot.html
    : (fs.existsSync(path.join(artifactDir, 'index.html'))
      ? fs.readFileSync(path.join(artifactDir, 'index.html'), 'utf8')
      : '');
  fs.writeFileSync(path.join(revDir, htmlFile), htmlContent, 'utf8');

  const entry = {
    id: revId,
    label: String(snapshot.label || '版本快照').slice(0, 60),
    source: String(snapshot.source || 'system'),
    version: Number(snapshot.version) || 1,
    htmlFile,
    tokens: snapshot.tokens && typeof snapshot.tokens === 'object' ? snapshot.tokens : null,
    tweaks: snapshot.tweaks && typeof snapshot.tweaks === 'object' ? snapshot.tweaks : null,
    createdAt: new Date().toISOString(),
  };

  baseEntries.push(entry);
  while (baseEntries.length > MAX_REVISIONS) {
    const dropped = baseEntries.shift();
    if (dropped?.htmlFile) {
      try { fs.unlinkSync(path.join(revDir, dropped.htmlFile)); } catch {}
    }
  }
  const nextStack = { cursor: baseEntries.length - 1, entries: baseEntries };
  writeRevisionStack(artifactDir, nextStack);
  return {
    canUndo: nextStack.cursor > 0,
    canRedo: nextStack.cursor < nextStack.entries.length - 1,
    cursor: nextStack.cursor,
    total: nextStack.entries.length,
  };
}

function getRevisionState(artifactDir) {
  const stack = readRevisionStack(artifactDir);
  return {
    canUndo: stack.cursor > 0,
    canRedo: stack.cursor >= 0 && stack.cursor < stack.entries.length - 1,
    cursor: stack.cursor,
    total: stack.entries.length,
  };
}

function stepArtifactRevision(artifactDir, delta, { getArtifact, writeJsonAtomic }) {
  const stack = readRevisionStack(artifactDir);
  const targetIdx = stack.cursor + delta;
  if (targetIdx < 0 || targetIdx >= stack.entries.length) {
    return { ok: false, error: delta < 0 ? '已回到最早版本，无法继续撤销' : '已是最新版本，无法继续重做' };
  }
  const target = stack.entries[targetIdx];
  const revHtmlPath = path.join(artifactDir, 'revisions', target.htmlFile);
  if (!fs.existsSync(revHtmlPath)) {
    return { ok: false, error: '历史版本快照文件已丢失' };
  }
  const restoredHtml = fs.readFileSync(revHtmlPath, 'utf8');
  fs.writeFileSync(path.join(artifactDir, 'index.html'), restoredHtml, 'utf8');
  if (target.tokens) {
    writeJsonAtomic(path.join(artifactDir, 'tokens.json'), target.tokens);
  }
  if (target.tweaks) {
    writeJsonAtomic(path.join(artifactDir, 'tweaks.state.json'), target.tweaks);
  }
  const metaPath = path.join(artifactDir, 'meta.json');
  if (fs.existsSync(metaPath)) {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    meta.updatedAt = new Date().toISOString();
    meta.restoredFromRevision = target.id;
    writeJsonAtomic(metaPath, meta);
  }
  stack.cursor = targetIdx;
  writeRevisionStack(artifactDir, stack);
  return {
    ok: true,
    restoredLabel: target.label,
    revisionState: {
      canUndo: stack.cursor > 0,
      canRedo: stack.cursor < stack.entries.length - 1,
      cursor: stack.cursor,
      total: stack.entries.length,
    },
    loadAfter: getArtifact,
  };
}

function summarizeArtifactAnchors(html, maxItems = 24) {
  const out = [];
  const raw = String(html || '');
  const re = /<([a-z][a-z0-9]*)[^>]*\bdata-zw-id=["']([^"']+)["'][^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = re.exec(raw)) !== null && out.length < maxItems) {
    const text = m[3].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    out.push({ tag: m[1].toLowerCase(), id: m[2], text });
  }
  return out;
}

function buildDesignAgentTools() {
  return [
    {
      name: 'design_fetch_reference_url',
      description: '抓取用户提供的参考网址（http/https），提取标题、摘要、主标题和参考配色作为设计上下文。',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '待读取的 http/https 参考链接' },
        },
        required: ['url'],
      },
    },
    {
      name: 'design_create_artifact',
      description: '创建全新的设计活产物或按新风格/版式整体重绘当前设计稿，结果将实时流式渲染到右侧预览舞台。',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '设计稿中文标题（2~24字，不含 URL）' },
          brief: { type: 'string', description: '完整的视觉、版式、受众与内容需求说明' },
          templateId: {
            type: 'string',
            enum: ['prototype', 'landing', 'deck', 'poster', 'hyperframes', 'dashboard', 'pricing', 'social-matrix', 'mobile-app', 'brand-guide'],
            description: '产物类型：交互原型 prototype / 官网 landing / 路演 deck / 海报 poster / 60fps动效 hyperframes / 看板 dashboard 等',
          },
          designSystemId: { type: 'string', description: '可选：切换品牌设计系统 ID' },
          durationSec: { type: 'number', description: '可选：HyperFrames 动效时长（秒）' },
        },
        required: ['brief', 'templateId'],
      },
    },
    {
      name: 'design_patch_element',
      description: '对当前设计稿中的单个指定元素或用户选中区域做外科手术式局部微调，锁定其余版面不变。',
      inputSchema: {
        type: 'object',
        properties: {
          dataZwId: { type: 'string', description: '目标元素 data-zw-id（优先使用当前选区或锚点列表中的 ID）' },
          selector: { type: 'string', description: '目标 CSS 选择器' },
          instruction: { type: 'string', description: '局部修改意图描述' },
          textPatch: { type: 'string', description: '可选：直接替换后的精确文本内容' },
          stylePatch: { type: 'object', description: '可选：CSS 属性键值对（如 {"fontSize":"36px","color":"#2C6E69"}）' },
        },
        required: ['instruction'],
      },
    },
    {
      name: 'design_apply_tweaks',
      description: '实时微调当前设计稿的全局设计令牌（配色、字号、圆角、间距、动效节奏）或文案插槽。',
      inputSchema: {
        type: 'object',
        properties: {
          vars: { type: 'object', description: 'CSS 变量键值对，如 {"--zw-ds-primary":"#2563EB","--zw-ds-r-lg":"16px"}' },
          copy: { type: 'object', description: '可选：按 data-zw-id 覆盖文案，如 {"hero-title":"新标题"}' },
          surfaceMode: { type: 'string', enum: ['system', 'light', 'dark'], description: '可选：明暗底色模式' },
        },
      },
    },
    {
      name: 'design_self_review',
      description: '对当前设计稿运行真实 5 维质量审计（Token 覆盖、语义层级、可访问性对比度、交互完整度、需求匹配度），并可选自动修复。',
      inputSchema: {
        type: 'object',
        properties: {
          autoFix: { type: 'boolean', description: '是否在审计后自动应用安全修复' },
        },
      },
    },
    {
      name: 'design_export_handoff',
      description: '将当前设计稿导出为交付文件（png / svg / pdf-pack / pptx / mp4 / html / react-tailwind / vue3）。',
      inputSchema: {
        type: 'object',
        properties: {
          format: {
            type: 'string',
            enum: ['png', 'svg', 'pdf-pack', 'pptx', 'mp4', 'html', 'react-tailwind', 'vue3', 'mcp-handoff'],
            description: '目标导出格式',
          },
        },
        required: ['format'],
      },
    },
    {
      name: 'design_ask_clarification',
      description: '【Human-in-the-Loop 澄清中断】当处于 Plan 模式或需求过于宽泛缺少关键视觉/结构方向时调用，向用户展示 2~4 个快捷选项暂停确认。',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '澄清卡标题（如「先确认设计方向」）' },
          question: { type: 'string', description: '简明扼要的问题说明' },
          options: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string' },
                value: { type: 'string' },
                desc: { type: 'string' },
              },
              required: ['label', 'value'],
            },
            description: '2~4 个可直接点击确认的选项',
          },
        },
        required: ['question', 'options'],
      },
    },
  ];
}

function buildSharedStatePrompt({ agent, chatMode, currentSystem, artifact, pickedElement, attachments = [], availableSystems = [] }) {
  const parts = [
    agent.systemDirective,
    '',
    `当前模式：${chatMode === 'plan' ? 'Plan（先沟通设计方案或通过 design_ask_clarification 向用户确认方向，获得明确确认后再建稿）' : 'Agent（可直接调用工具自主完成调研、建稿、局部改稿、评审与导出）'}`,
    '',
    '## Shared State（当前设计工作室实时状态快照）',
    `- 当前品牌设计系统：${currentSystem ? `${currentSystem.name} (id=${currentSystem.id})` : '未指定'}`,
    currentSystem?.tokens?.colors
      ? `- 核心色板：bg=${currentSystem.tokens.colors.bg || ''} / primary=${currentSystem.tokens.colors.primary || ''} / accent=${currentSystem.tokens.colors.accent || ''} / text=${currentSystem.tokens.colors.text || ''}`
      : '',
    availableSystems.length > 0
      ? `- 可切换内置/自定义设计系统：${availableSystems.slice(0, 12).map((s) => `${s.name}(${s.id})`).join('、')}`
      : '',
  ];

  if (artifact) {
    const anchors = summarizeArtifactAnchors(artifact.html, 20);
    parts.push(`- 当前画布产物：id="${artifact.id}"，标题="${artifact.title}"，类型="${artifact.templateId || artifact.kind}"，版本=v${artifact.version || 1}`);
    if (anchors.length > 0) {
      parts.push(`- 页面可精修锚点（data-zw-id）：${anchors.map((a) => `${a.id}<${a.tag}>:"${a.text}"`).join(' | ')}`);
    }
  } else {
    parts.push('- 当前画布产物：空白（尚未生成设计稿）');
  }

  if (pickedElement) {
    const stale = artifact && pickedElement.artifactVersion && Number(pickedElement.artifactVersion) !== Number(artifact.version || 1);
    parts.push(
      stale
        ? `- 用户选区已过期（版本不匹配），请先结合当前页面锚点处理`
        : `- 用户当前点选元素（优先针对该元素做局部精修）：dataZwId="${pickedElement.dataZwId || ''}", selector="${pickedElement.selector || ''}", 文本预览="${pickedElement.textPreview || ''}"`,
    );
  }

  if (Array.isArray(attachments) && attachments.length > 0) {
    parts.push(`- 用户附带参考图（${attachments.length} 张）：${attachments.map((a, idx) => `[参考图${idx + 1}: ${a.name || 'image'}]`).join('、')}。请在视觉构图、配色与布局层次上充分呼应这些参考图。`);
  }

  parts.push(
    '',
    '## 交互铁律',
    '1. 优先使用工具执行真实画布操作（不要只口头承诺“已修改”却不调用工具）。',
    '2. 若用户要求创建新稿或当前为空白画布且需求明确，请直接调用 `design_create_artifact`；若用户选中了局部元素要求修改，优先调用 `design_patch_element`。',
    '3. 若用户消息中包含 http/https 链接，可先调用 `design_fetch_reference_url` 或在 `design_create_artifact` 的 brief 中保留该链接以便自动抓取参考上下文。',
    '4. 回复使用简洁、专业的中文，说明执行结果与可继续优化的方向。',
  );

  return parts.filter((line) => line !== '').join('\n');
}

async function runDesignAgentTurn(payload = {}, deps = {}) {
  const {
    resolveLlmConfigSafe,
    loadLlmClientSafe,
    findSystemById,
    listSystems,
    getArtifact,
    createArtifact,
    patchElement,
    applyTweaks,
    selfReview,
    exportHandoff,
    fetchUrlContexts,
    emitStream,
    llmClientOverride = null,
    fetchImpl = null,
  } = deps;

  const message = String(payload.message || payload.prompt || '').trim();
  if (!message) {
    return { ok: false, errorCode: 'EMPTY_MESSAGE', error: '请输入你的设计需求或修改指令。' };
  }

  const requestId = String(payload.requestId || `ds-turn-${Date.now().toString(36)}`);
  const agent = getDesignAgentById(payload.agentId);
  const chatMode = payload.chatMode === 'plan' ? 'plan' : 'agent';
  const modelOverride = payload.modelOverride && typeof payload.modelOverride === 'object' ? payload.modelOverride : null;
  const attachments = Array.isArray(payload.attachments) ? payload.attachments.slice(0, 4) : [];

  const llmCfg = await resolveLlmConfigSafe(modelOverride);
  const llmClient = llmCfg ? (llmClientOverride || loadLlmClientSafe()) : null;
  if (!llmCfg || !llmClient || typeof llmClient.callChatCompletion !== 'function') {
    const errMsg = '尚未配置可用的大模型或官方 CLI 订阅，请点击下方模型选择器或前往「设置 → 模型中心」配置后再对话创作。';
    emitStream({
      requestId,
      stage: 'error',
      label: errMsg,
      progress: 0,
      errorCode: 'LLM_NOT_CONFIGURED',
      error: errMsg,
    });
    return {
      ok: false,
      errorCode: 'LLM_NOT_CONFIGURED',
      error: errMsg,
      requestId,
    };
  }

  const currentSystem = findSystemById(payload.designSystemId);
  const sysListRes = await listSystems();
  const availableSystems = Array.isArray(sysListRes?.systems) ? sysListRes.systems : [];
  let activeArtifactId = String(payload.artifactId || '').trim();
  let activeArtifact = null;
  if (activeArtifactId) {
    const loaded = await getArtifact({ artifactId: activeArtifactId });
    if (loaded?.ok && loaded.artifact) activeArtifact = loaded.artifact;
  }

  const pickedElement = payload.pickedElement && typeof payload.pickedElement === 'object' ? payload.pickedElement : null;
  const systemPrompt = buildSharedStatePrompt({
    agent,
    chatMode,
    currentSystem,
    artifact: activeArtifact,
    pickedElement,
    attachments,
    availableSystems,
  });

  const tools = buildDesignAgentTools();
  const toolSteps = [];
  let latestArtifact = activeArtifact;
  let latestDomPatch = null;
  let latestReview = null;
  let latestExport = null;
  let clarification = null;

  const executeTool = async (toolName, rawArgs = {}) => {
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const step = {
      id: `step-${toolSteps.length + 1}`,
      tool: toolName,
      status: 'running',
      label: toolName,
    };

    const labelMap = {
      design_fetch_reference_url: '抓取参考网页上下文',
      design_create_artifact: '生成设计活产物',
      design_patch_element: '定点局部精修 DOM',
      design_apply_tweaks: '应用全局令牌微调',
      design_self_review: '执行五维视觉审计',
      design_export_handoff: '导出交付产物',
      design_ask_clarification: '发起方向确认',
    };
    step.label = labelMap[toolName] || toolName;
    toolSteps.push(step);
    emitStream({
      requestId,
      artifactId: activeArtifactId,
      stage: 'planning',
      label: `${agent.shortName} · ${step.label}…`,
      progress: Math.min(85, 16 + toolSteps.length * 14),
      model: llmCfg.model || '',
      agentId: agent.id,
      toolSteps: toolSteps.map((s) => ({ ...s })),
    });

    try {
      if (toolName === 'design_fetch_reference_url') {
        const fetched = await fetchUrlContexts([args.url], fetchImpl);
        step.status = fetched.contexts.length > 0 ? 'done' : 'warn';
        step.detail = fetched.contexts[0]?.title || fetched.warnings[0] || args.url;
        return { ok: true, contexts: fetched.contexts, warnings: fetched.warnings };
      }

      if (toolName === 'design_create_artifact') {
        const res = await createArtifact({
          title: args.title || '',
          brief: args.brief || message,
          templateId: args.templateId || payload.templateId || agent.defaultTemplateId || 'prototype',
          designSystemId: args.designSystemId || payload.designSystemId || currentSystem?.id,
          durationSec: args.durationSec,
          requestId,
          modelOverride,
          agentId: agent.id,
          attachments,
        });
        if (!res?.ok) {
          step.status = 'error';
          step.detail = res?.error || '生成失败';
          return { ok: false, errorCode: res?.errorCode, error: res?.error || '生成失败' };
        }
        latestArtifact = res.artifact;
        activeArtifactId = res.artifact.id;
        step.status = 'done';
        step.detail = `${res.artifact.title} (${res.artifact.templateId})`;
        return {
          ok: true,
          artifactId: res.artifact.id,
          title: res.artifact.title,
          templateId: res.artifact.templateId,
          version: res.artifact.version,
          anchors: summarizeArtifactAnchors(res.artifact.html, 12),
          urlContextWarnings: res.urlContextWarnings || [],
        };
      }

      if (toolName === 'design_patch_element') {
        if (!activeArtifactId) {
          step.status = 'error';
          step.detail = '当前没有可修改的设计稿';
          return { ok: false, error: '当前画布还没有设计稿，请先调用 design_create_artifact 创建。' };
        }
        const res = await patchElement({
          artifactId: activeArtifactId,
          dataZwId: args.dataZwId || pickedElement?.dataZwId || '',
          selector: args.selector || pickedElement?.selector || '',
          instruction: args.instruction || message,
          textPatch: args.textPatch || '',
          stylePatch: args.stylePatch || null,
          pin: pickedElement || null,
          modelOverride,
        });
        if (!res?.ok) {
          step.status = 'error';
          step.detail = res?.error || '改稿失败';
          return { ok: false, error: res?.error || '改稿失败' };
        }
        latestArtifact = res.artifact;
        latestDomPatch = res.patch || null;
        step.status = 'done';
        step.detail = args.dataZwId || args.selector || '局部更新完成';
        return {
          ok: true,
          artifactId: res.artifact.id,
          version: res.artifact.version,
          patch: res.patch,
        };
      }

      if (toolName === 'design_apply_tweaks') {
        if (!activeArtifactId) {
          step.status = 'error';
          return { ok: false, error: '当前画布还没有设计稿，无法应用微调。' };
        }
        const res = await applyTweaks({
          artifactId: activeArtifactId,
          vars: args.vars || {},
          copy: args.copy || null,
          surfaceMode: args.surfaceMode || '',
        });
        if (!res?.ok) {
          step.status = 'error';
          return { ok: false, error: res?.error || '微调失败' };
        }
        latestArtifact = res.artifact;
        step.status = 'done';
        step.detail = `已更新 ${Object.keys(args.vars || {}).length} 项变量`;
        return { ok: true, artifactId: res.artifact.id, tweaks: res.artifact.tweaks };
      }

      if (toolName === 'design_self_review') {
        if (!activeArtifactId) {
          step.status = 'error';
          return { ok: false, error: '当前画布还没有设计稿，无法执行评审。' };
        }
        const res = await selfReview({
          artifactId: activeArtifactId,
          autoFix: Boolean(args.autoFix),
        });
        if (!res?.ok) {
          step.status = 'error';
          return { ok: false, error: res?.error || '评审失败' };
        }
        if (res.artifact) latestArtifact = res.artifact;
        latestReview = res.review;
        step.status = 'done';
        step.detail = `${res.review?.totalScore ?? 0}/${res.review?.maxScore ?? 50}`;
        return {
          ok: true,
          totalScore: res.review?.totalScore,
          maxScore: res.review?.maxScore,
          grade: res.review?.grade,
          issues: (res.review?.issues || []).slice(0, 6),
          fixedCount: res.fixedCount || 0,
        };
      }

      if (toolName === 'design_export_handoff') {
        if (!activeArtifactId) {
          step.status = 'error';
          return { ok: false, error: '当前画布还没有设计稿，无法导出。' };
        }
        const res = await exportHandoff({
          artifactId: activeArtifactId,
          format: args.format || 'html',
        });
        latestExport = res;
        step.status = res?.ok ? 'done' : 'error';
        step.detail = res?.ok ? (res.fileName || args.format) : (res?.error || '导出失败');
        return res;
      }

      if (toolName === 'design_ask_clarification') {
        clarification = {
          title: String(args.title || '先确认你的设计偏好'),
          question: String(args.question || '请选择更贴近你预期的方向：'),
          options: Array.isArray(args.options) ? args.options.slice(0, 4) : [],
        };
        step.status = 'done';
        step.detail = clarification.title;
        return { ok: true, pausedForUser: true, clarification };
      }

      step.status = 'error';
      return { ok: false, error: `未知设计工具：${toolName}` };
    } catch (err) {
      step.status = 'error';
      step.detail = String(err?.message || err);
      return { ok: false, error: String(err?.message || err) };
    }
  };

  // 构建多轮精简消息历史（最近 12 条，杜绝 HTML 塞爆上下文）
  const history = Array.isArray(payload.history) ? payload.history.slice(-12) : [];
  const messages = [{ role: 'system', content: systemPrompt }];
  for (const h of history) {
    if (!h || !h.text) continue;
    const role = h.role === 'user' ? 'user' : 'assistant';
    messages.push({ role, content: String(h.text).slice(0, 1200) });
  }
  const userContentText = attachments.length > 0
    ? `${message}\n\n[附带参考图：${attachments.map((a) => a.name || 'image').join('、')}]`
    : message;
  messages.push({ role: 'user', content: userContentText });

  emitStream({
    requestId,
    artifactId: activeArtifactId,
    stage: 'planning',
    label: `${agent.shortName}正在理解需求（${llmCfg.model || llmCfg.providerId || '模型'}）…`,
    progress: 12,
    model: llmCfg.model || '',
    agentId: agent.id,
  });

  let finalReply = '';
  const maxSteps = 4;
  try {
    for (let turn = 0; turn < maxSteps; turn += 1) {
      const llmRes = await llmClient.callChatCompletion(buildLlmCallParams(llmCfg, {
        systemPrompt,
        userPrompt: userContentText,
        messages,
        tools,
        executeTool,
        expectJson: false,
        preferStream: false,
        maxTokens: 4096,
        timeoutMs: 120000,
      }));

      const replyText = String(llmRes?.cleanText || llmRes?.content || llmRes?.text || '').trim();
      const toolCalls = Array.isArray(llmRes?.toolCalls) ? llmRes.toolCalls : [];

      if (clarification) {
        finalReply = replyText || clarification.question;
        break;
      }

      if (toolCalls.length === 0) {
        finalReply = replyText;
        // 兼容不支持 Function Calling 的极简模型：如果它直接吐出了完整 HTML 文档，则帮用户直接落盘渲染
        if (!latestArtifact || /<!doctype html|<html\b/i.test(replyText)) {
          const htmlMatch = replyText.match(/<!doctype html[\s\S]*<\/html>|<html[\s\S]*<\/html>/i);
          if (htmlMatch && htmlMatch[0].length > 240) {
            const saved = await createArtifact({
              brief: message,
              templateId: payload.templateId || agent.defaultTemplateId || 'prototype',
              designSystemId: payload.designSystemId || currentSystem?.id,
              html: htmlMatch[0],
              requestId,
            });
            if (saved?.ok && saved.artifact) {
              latestArtifact = saved.artifact;
              activeArtifactId = saved.artifact.id;
              finalReply = `已按你的要求生成「${saved.artifact.title}」，右侧预览舞台已同步更新。`;
            }
          }
        }
        break;
      }

      // 执行本轮 HTTP Function Calling 工具调用并将结果回灌给下一轮推理
      messages.push({
        role: 'assistant',
        content: replyText || '',
        tool_calls: toolCalls.map((tc, idx) => ({
          id: tc.id || `call_${turn}_${idx}`,
          type: 'function',
          function: {
            name: tc.name,
            arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments || {}),
          },
        })),
      });

      for (let i = 0; i < toolCalls.length; i += 1) {
        const tc = toolCalls[i];
        let parsedArgs = tc.arguments;
        if (typeof parsedArgs === 'string') {
          try { parsedArgs = JSON.parse(parsedArgs); } catch { parsedArgs = {}; }
        }
        const toolResult = await executeTool(tc.name, parsedArgs);
        messages.push({
          role: 'tool',
          tool_call_id: tc.id || `call_${turn}_${i}`,
          name: tc.name,
          content: JSON.stringify(toolResult),
        });
        if (clarification) break;
      }

      if (clarification) {
        finalReply = clarification.question;
        break;
      }
    }
  } catch (err) {
    const errMsg = `设计智能体调用失败（${llmCfg.model || llmCfg.providerId || '当前模型'}）：${String(err?.message || err)}`;
    emitStream({
      requestId,
      artifactId: activeArtifactId,
      stage: 'error',
      label: errMsg,
      progress: 0,
      errorCode: 'LLM_GENERATION_FAILED',
      error: errMsg,
    });
    return {
      ok: false,
      errorCode: 'LLM_GENERATION_FAILED',
      error: errMsg,
      toolSteps,
      requestId,
    };
  }

  if (!finalReply) {
    if (latestArtifact && toolSteps.some((s) => s.tool === 'design_create_artifact' && s.status === 'done')) {
      finalReply = `已完成「${latestArtifact.title}」的实时构建，右侧画布已更新。你可以继续对话调整，或点选页面元素做局部精修。`;
    } else if (latestDomPatch) {
      finalReply = '已完成选中元素的局部精修并实时更新画布。';
    } else if (latestReview) {
      finalReply = `五维审计完成：当前得分 ${latestReview.totalScore}/${latestReview.maxScore}。`;
    } else if (latestExport?.ok) {
      finalReply = `已导出 ${latestExport.fileName || latestExport.format}。`;
    } else {
      finalReply = '已收到你的指令，请告诉我更具体的视觉或结构要求，我来为你执行。';
    }
  }

  emitStream({
    requestId,
    artifactId: activeArtifactId,
    stage: 'done',
    label: `${agent.shortName}已完成`,
    progress: 100,
    model: llmCfg.model || '',
    agentId: agent.id,
    toolSteps,
    artifact: latestArtifact || null,
  });

  return {
    ok: true,
    requestId,
    reply: finalReply,
    agentId: agent.id,
    agentName: agent.name,
    chatMode,
    modelUsed: llmCfg.model || llmCfg.providerId || '',
    providerId: llmCfg.providerId || '',
    toolSteps,
    artifact: latestArtifact || null,
    domPatch: latestDomPatch,
    review: latestReview,
    exportResult: latestExport,
    clarification,
  };
}

module.exports = {
  DESIGN_AGENTS,
  getDesignAgentById,
  buildLlmCallParams,
  pushArtifactRevision,
  getRevisionState,
  stepArtifactRevision,
  summarizeArtifactAnchors,
  buildDesignAgentTools,
  runDesignAgentTurn,
};
