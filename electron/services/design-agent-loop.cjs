'use strict';

/**
 * 造物设计工作室 Agentic Loop 与 Custom Agents 编排内核。
 *
 * 架构要点：
 * 1. Custom Agents（5 个专职设计智能体角色，可热切换）；
 * 2. Shared State 快照注入（轻量结构、锚点摘要与激活 Skill 资源索引，杜绝 Context Bloat）；
 * 3. Tool-Mediated Agentic Loop（双兼容 parameters/inputSchema，兼容 HTTP Function Calling 与 ACP MCP）；
 * 4. 实时流式活动透传（完整思考展开、按类工具流与耗时、等待模型响应心跳、不吞错且保留已完成步骤）；
 * 5. 多题轻量确认卡（design_ask_clarification 统一输出 DirectorAskChoicesCard 契约）；
 * 6. 多模态参考图透传（提取有效 data:image/* dataUrl 写入消息 images 字段）；
 * 7. 三源统一版本撤销栈（对话改稿 / Tweaks 微调 / 精修画布共享同一条 Revision 时间线）。
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_TEMPLATE_IDS = Object.freeze([
  'prototype',
  'dashboard',
  'deck',
  'matrix',
  'landing',
  'social-pack',
  'poster',
  'pricing',
  'email-edm',
  'brand-guide',
  'hyperframes',
]);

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
      '先理解业务目标、受众与品牌调性，再自主调度工具完成技能检索、参考链接调研、活产物构建、局部精修、视觉评审或交付导出。',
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
      '严格遵循当前 Brand Kit 或选定技能规范的色板、字体阶梯与圆角规范，确保所有主体色与文字满足 WCAG 对比度标准。',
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

function defineTool(name, description, schema) {
  return {
    name,
    description,
    // 双字段兼容：llm-client 四协议读 parameters，MCP / 历史调用兼容 inputSchema
    parameters: schema,
    inputSchema: schema,
  };
}

function extractValidImageDataUrls(attachments = [], maxCount = 4) {
  if (!Array.isArray(attachments)) return [];
  const out = [];
  for (const att of attachments) {
    if (out.length >= maxCount) break;
    const raw = typeof att === 'string'
      ? att
      : String(att?.dataUrl || att?.url || '').trim();
    if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(raw)) {
      out.push(raw.replace(/\s+/g, ''));
    }
  }
  return out;
}

function sanitizeArgsPreview(rawArgs) {
  if (!rawArgs || typeof rawArgs !== 'object') return '';
  const safe = {};
  for (const [k, v] of Object.entries(rawArgs)) {
    if (typeof v === 'string') {
      safe[k] = v.length > 180 ? `${v.slice(0, 180)}…` : v;
    } else if (Array.isArray(v)) {
      safe[k] = `[${v.length} items]`;
    } else {
      safe[k] = v;
    }
  }
  try {
    const json = JSON.stringify(safe, null, 2);
    return json.length > 600 ? `${json.slice(0, 600)}…` : json;
  } catch {
    return '';
  }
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

function normalizeClarificationCard(rawArgs = {}, fallbackId = '') {
  const interactionId = String(rawArgs.interactionId || fallbackId || `ds-ask-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);
  const title = String(rawArgs.title || '先确认几个关键设计偏好').trim();
  const summary = String(rawArgs.summary || '').trim();
  let questions = [];

  if (Array.isArray(rawArgs.questions) && rawArgs.questions.length > 0) {
    questions = rawArgs.questions.slice(0, 5).map((q, idx) => ({
      id: String(q?.id || q?.key || `q_${idx + 1}`),
      question: String(q?.question || q?.title || q?.label || `偏好问题 ${idx + 1}`),
      multiSelect: Boolean(q?.multiSelect || q?.multiple || q?.type === 'multi'),
      allowCustomText: q?.allowCustomText !== false,
      otherPlaceholder: String(q?.otherPlaceholder || '').trim(),
      options: (Array.isArray(q?.options) ? q.options : []).slice(0, 6).map((opt, optIdx) => {
        if (typeof opt === 'string') {
          return { id: `q_${idx + 1}_opt_${optIdx}`, label: opt, value: opt, description: '' };
        }
        return {
          id: String(opt?.id || `q_${idx + 1}_opt_${optIdx}`),
          label: String(opt?.label || opt?.title || opt?.value || `选项 ${optIdx + 1}`),
          value: String(opt?.value || opt?.label || `opt_${optIdx + 1}`),
          description: String(opt?.description || opt?.desc || ''),
          recommended: Boolean(opt?.recommended || opt?.isRecommended),
        };
      }),
    }));
  } else {
    const legacyOpts = (Array.isArray(rawArgs.options) ? rawArgs.options : []).slice(0, 6).map((opt, optIdx) => {
      if (typeof opt === 'string') {
        return { id: `q_1_opt_${optIdx}`, label: opt, value: opt, description: '' };
      }
      return {
        id: String(opt?.id || `q_1_opt_${optIdx}`),
        label: String(opt?.label || opt?.title || opt?.value || `选项 ${optIdx + 1}`),
        value: String(opt?.value || opt?.label || `opt_${optIdx + 1}`),
        description: String(opt?.description || opt?.desc || ''),
        recommended: Boolean(opt?.recommended || opt?.isRecommended),
      };
    });
    questions = [{
      id: 'q_1',
      question: String(rawArgs.question || '请选择更贴近你预期的方向：'),
      multiSelect: Boolean(rawArgs.multiSelect || rawArgs.multiple),
      allowCustomText: true,
      options: legacyOpts,
    }];
  }

  return {
    interactionId,
    title,
    summary,
    question: questions[0]?.question || '',
    // 保留顶层 options 兼容旧调用与测试断言
    options: (questions[0]?.options || []).map((o) => ({
      label: o.label,
      value: o.value,
      desc: o.description,
      description: o.description,
      recommended: o.recommended,
    })),
    questions,
    allowCustomText: rawArgs.allowCustomText !== false,
    status: 'pending',
  };
}

function buildDesignAgentTools({ templateIds = null } = {}) {
  const effectiveTemplates = Array.isArray(templateIds) && templateIds.length > 0
    ? Array.from(new Set(templateIds.map((id) => String(id || '').trim()).filter(Boolean)))
    : [...DEFAULT_TEMPLATE_IDS];

  return [
    defineTool(
      'design_fetch_reference_url',
      '抓取用户提供的参考网址（http/https），提取标题、摘要、主标题和参考配色作为设计上下文。',
      {
        type: 'object',
        properties: {
          url: { type: 'string', description: '待读取的 http/https 参考链接' },
        },
        required: ['url'],
      },
    ),
    defineTool(
      'skill_list',
      '列出当前已挂载的全部内置、本地与外部导入复合型 Skill 技能包及其 data/、references/、scripts/ 资源索引。',
      {
        type: 'object',
        properties: {},
      },
    ),
    defineTool(
      'skill_search_data',
      '按关键词/BM25 相关性检索指定技能包 data/ 下的 CSV/JSON 设计知识表（如配色、字体配对、行业推理、反坑清单），仅返回 Top-K 精简结果。',
      {
        type: 'object',
        properties: {
          skillId: { type: 'string', description: '目标技能 ID（如 ui-ux-pro-max）' },
          query: { type: 'string', description: '检索关键词（支持中英文，如 healthcare calm palette / SaaS dashboard typography）' },
          domain: { type: 'string', description: '可选：限定数据表域名称（如 colors / typography / ui-reasoning / styles / ux-guidelines / charts / landing / products）' },
          topK: { type: 'number', description: '可选：返回条数（1~12，默认 5）' },
        },
        required: ['skillId', 'query'],
      },
    ),
    defineTool(
      'skill_read_ref',
      '分段读取指定技能包 references/ 下的参考文档或 SKILL.md（支持关键词过滤与 offset/limit 分段）。',
      {
        type: 'object',
        properties: {
          skillId: { type: 'string', description: '目标技能 ID' },
          path: { type: 'string', description: '相对路径（如 SKILL.md 或 references/quick-reference.md）' },
          query: { type: 'string', description: '可选：仅返回命中关键词的段落' },
          offset: { type: 'number', description: '可选：起始字符偏移' },
          limit: { type: 'number', description: '可选：最大读取字符数（默认 4000）' },
        },
        required: ['skillId'],
      },
    ),
    defineTool(
      'skill_run_script',
      '【需显式授权】在受控独立子进程中运行技能包 scripts/ 白名单脚本（默认未授权时会被安全拦截）。',
      {
        type: 'object',
        properties: {
          skillId: { type: 'string', description: '目标技能 ID' },
          scriptPath: { type: 'string', description: 'scripts/ 目录下的相对路径' },
          args: { type: 'array', items: { type: 'string' }, description: '参数数组（严禁拼接 shell 命令）' },
          authorized: { type: 'boolean', description: '仅在用户明确同意运行该脚本时设为 true' },
        },
        required: ['skillId', 'scriptPath'],
      },
    ),
    defineTool(
      'design_create_artifact',
      '创建全新的设计活产物或按新风格/版式整体重绘当前设计稿，结果将实时流式渲染到右侧预览舞台。',
      {
        type: 'object',
        properties: {
          title: { type: 'string', description: '设计稿中文标题（2~24字，不含 URL）' },
          brief: { type: 'string', description: '完整的视觉、版式、受众与内容需求说明（若从技能检索到了配色/字体/反坑建议请一并写入）' },
          templateId: {
            type: 'string',
            enum: effectiveTemplates,
            description: `产物类型，可选：${effectiveTemplates.join(' / ')}`,
          },
          designSystemId: { type: 'string', description: '可选：切换品牌设计系统 ID（留空则自动匹配）' },
          durationSec: { type: 'number', description: '可选：HyperFrames 动效时长（秒）' },
        },
        required: ['brief', 'templateId'],
      },
    ),
    defineTool(
      'design_patch_element',
      '对当前设计稿中的单个指定元素或用户选中区域做外科手术式局部微调，锁定其余版面不变。',
      {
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
    ),
    defineTool(
      'design_apply_tweaks',
      '实时微调当前设计稿的全局设计令牌（配色、字号、圆角、间距、动效节奏）或文案插槽。',
      {
        type: 'object',
        properties: {
          vars: { type: 'object', description: 'CSS 变量键值对，如 {"--zw-ds-primary":"#2563EB","--zw-ds-r-lg":"16px"}' },
          copy: { type: 'object', description: '可选：按 data-zw-id 覆盖文案，如 {"hero-title":"新标题"}' },
          surfaceMode: { type: 'string', enum: ['system', 'light', 'dark'], description: '可选：明暗底色模式' },
        },
      },
    ),
    defineTool(
      'design_self_review',
      '对当前设计稿运行真实 5 维质量审计（Token 覆盖、语义层级、可访问性对比度、交互完整度、需求匹配度），并可选自动修复。',
      {
        type: 'object',
        properties: {
          autoFix: { type: 'boolean', description: '是否在审计后自动应用安全修复' },
        },
      },
    ),
    defineTool(
      'design_export_handoff',
      '将当前设计稿导出为交付文件（png / svg / pdf-pack / pptx / mp4 / html / react-tailwind / vue3 / mcp-handoff）。',
      {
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
    ),
    defineTool(
      'design_ask_clarification',
      '【Human-in-the-Loop 轻量多题确认卡】当处于 Plan 模式或需求过于宽泛缺少关键受众/视觉/版式方向时调用，向用户展示 1~4 个简洁选择题暂停确认（支持单选、多选与自填补充）。',
      {
        type: 'object',
        properties: {
          title: { type: 'string', description: '确认卡标题（如「先确认你的设计方向」）' },
          summary: { type: 'string', description: '可选：一句简短背景说明' },
          question: { type: 'string', description: '单题模式下的问题文本' },
          options: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string' },
                value: { type: 'string' },
                desc: { type: 'string' },
                recommended: { type: 'boolean' },
              },
              required: ['label'],
            },
            description: '单题模式下的 2~4 个推荐选项',
          },
          questions: {
            type: 'array',
            description: '多题模式：1~4 道结构化选择题（支持单选/多选与自由补充）',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                question: { type: 'string' },
                multiSelect: { type: 'boolean' },
                options: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      id: { type: 'string' },
                      label: { type: 'string' },
                      description: { type: 'string' },
                      recommended: { type: 'boolean' },
                    },
                    required: ['label'],
                  },
                },
              },
              required: ['question', 'options'],
            },
          },
        },
      },
    ),
  ];
}

function buildSharedStatePrompt({
  agent,
  chatMode,
  currentSystem,
  artifact,
  pickedElement,
  attachments = [],
  availableSystems = [],
  skillPromptBlock = '',
}) {
  const parts = [
    agent.systemDirective,
    '',
    `当前模式：${chatMode === 'plan' ? 'Plan（先沟通设计方案或通过 design_ask_clarification 向用户确认方向，获得明确确认后再建稿）' : 'Agent（可直接调用工具自主完成技能检索、调研、建稿、局部改稿、评审与导出）'}`,
    '',
    '## Shared State（当前设计工作室实时状态快照）',
    `- 当前品牌设计系统：${currentSystem ? `${currentSystem.name} (id=${currentSystem.id})` : '未显式锁定（可按需求自动匹配或结合激活技能生成）'}`,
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
        ? '- 用户选区已过期（版本不匹配），请先结合当前页面锚点处理'
        : `- 用户当前点选元素（优先针对该元素做局部精修）：dataZwId="${pickedElement.dataZwId || ''}", selector="${pickedElement.selector || ''}", 文本预览="${pickedElement.textPreview || ''}"`,
    );
  }

  if (Array.isArray(attachments) && attachments.length > 0) {
    const realImgCount = extractValidImageDataUrls(attachments, 4).length;
    parts.push(`- 用户附带参考图（${attachments.length} 张，其中多模态直传 ${realImgCount} 张）：${attachments.map((a, idx) => `[参考图${idx + 1}: ${a.name || 'image'}]`).join('、')}。请在视觉构图、配色与布局层次上充分呼应这些参考图。`);
  }

  if (skillPromptBlock) {
    parts.push('', skillPromptBlock);
  }

  parts.push(
    '',
    '## 交互铁律',
    '1. 优先使用工具执行真实画布操作（不要只口头承诺“已修改”却不调用工具）。',
    '2. 若有已激活且含 data/ CSV 表格的技能包，建议在建稿前先用 `skill_search_data` 查询配色/字体/反坑建议，并把查到的关键约束写入 `design_create_artifact` 的 brief。',
    '3. 若用户要求创建新稿或当前为空白画布且需求明确，直接调用 `design_create_artifact`；若用户选中了局部元素要求修改，优先调用 `design_patch_element`。',
    '4. 若需求极度模糊或处于 Plan 模式，调用 `design_ask_clarification` 发起轻量多题确认卡（1~3 题即可，避免繁琐问卷）。',
    '5. 若用户消息中包含 http/https 链接，可先调用 `design_fetch_reference_url` 或在 `design_create_artifact` 的 brief 中保留该链接以便自动抓取参考上下文。',
    '6. 回复使用简洁、自然的中文，说明执行结果与可继续优化的方向。',
  );

  return parts.filter((line) => line !== '').join('\n');
}

const TOOL_LABEL_MAP = {
  design_fetch_reference_url: '抓取参考网页上下文',
  skill_list: '列出可用技能包',
  skill_search_data: '检索技能知识表',
  skill_read_ref: '读取技能参考文档',
  skill_run_script: '受控运行技能脚本',
  design_create_artifact: '生成设计活产物',
  design_patch_element: '定点局部精修元素',
  design_apply_tweaks: '应用全局令牌微调',
  design_self_review: '五维视觉质量审计',
  design_export_handoff: '导出交付产物',
  design_ask_clarification: '发起方向确认',
};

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
    skillRegistry = null,
    templateIds = null,
    llmClientOverride = null,
    fetchImpl = null,
  } = deps;

  const message = String(payload.message || payload.prompt || '').trim();
  if (!message) {
    return { ok: false, errorCode: 'EMPTY_MESSAGE', error: '请输入你的设计需求或修改指令。' };
  }

  const requestId = String(payload.requestId || `ds-turn-${Date.now().toString(36)}`);
  const startedAt = Date.now();
  const agent = getDesignAgentById(payload.agentId);
  const chatMode = payload.chatMode === 'plan' ? 'plan' : 'agent';
  const modelOverride = payload.modelOverride && typeof payload.modelOverride === 'object' ? payload.modelOverride : null;
  const attachments = Array.isArray(payload.attachments) ? payload.attachments.slice(0, 4) : [];
  const imageDataUrls = extractValidImageDataUrls(attachments, 4);
  const autoMatchSkills = payload.autoMatchSkills !== false;
  const explicitSkillIds = Array.isArray(payload.activeSkillIds)
    ? payload.activeSkillIds.map((id) => String(id || '').trim()).filter(Boolean)
    : [];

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
      toolSteps: [],
      thinking: '',
    });
    return {
      ok: false,
      errorCode: 'LLM_NOT_CONFIGURED',
      error: errMsg,
      toolSteps: [],
      thinking: '',
      requestId,
    };
  }

  // 零门槛：仅在用户显式指定 designSystemId 时锁定系统；否则允许空值自动匹配或按需生成
  const requestedSystemId = String(payload.designSystemId || '').trim();
  const currentSystem = requestedSystemId ? findSystemById(requestedSystemId) : null;
  const sysListRes = await listSystems();
  const availableSystems = Array.isArray(sysListRes?.systems) ? sysListRes.systems : [];
  let activeArtifactId = String(payload.artifactId || '').trim();
  let activeArtifact = null;
  if (activeArtifactId) {
    const loaded = await getArtifact({ artifactId: activeArtifactId });
    if (loaded?.ok && loaded.artifact) activeArtifact = loaded.artifact;
  }

  // 激活复合型 Skill 摘要（显式选择 + 可选关键词自动匹配）
  const skillSummary = skillRegistry && typeof skillRegistry.buildMultiSkillSummary === 'function'
    ? skillRegistry.buildMultiSkillSummary(explicitSkillIds, message, { autoMatch: autoMatchSkills, limit: 3 })
    : { skills: [], promptBlock: '' };
  const activatedSkills = skillSummary.skills || [];

  const pickedElement = payload.pickedElement && typeof payload.pickedElement === 'object' ? payload.pickedElement : null;
  const systemPrompt = buildSharedStatePrompt({
    agent,
    chatMode,
    currentSystem,
    artifact: activeArtifact,
    pickedElement,
    attachments,
    availableSystems,
    skillPromptBlock: skillSummary.promptBlock,
  });

  const tools = buildDesignAgentTools({ templateIds });
  const toolSteps = [];
  let accThinking = '';
  let thinkStartedAt = 0;
  let thinkingDurationMs = 0;
  let accReplyDelta = '';
  let latestArtifact = activeArtifact;
  let latestDomPatch = null;
  let latestReview = null;
  let latestExport = null;
  let clarification = null;

  const cloneSteps = () => toolSteps.map((s) => ({ ...s }));

  const executeTool = async (toolName, rawArgs = {}) => {
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const stepStartedAt = Date.now();
    const step = {
      id: `step-${toolSteps.length + 1}`,
      tool: toolName,
      toolLabel: TOOL_LABEL_MAP[toolName] || toolName,
      label: TOOL_LABEL_MAP[toolName] || toolName,
      status: 'running',
      startedAt: stepStartedAt,
      argsPreview: sanitizeArgsPreview(args),
      summary: '',
      outputTail: '',
      durationMs: 0,
    };

    toolSteps.push(step);
    emitStream({
      requestId,
      artifactId: activeArtifactId,
      stage: 'tool',
      label: `${agent.shortName} · ${step.label}…`,
      progress: Math.min(88, 16 + toolSteps.length * 12),
      model: llmCfg.model || '',
      agentId: agent.id,
      thinking: accThinking,
      toolSteps: cloneSteps(),
      startedAt,
    });

    const finalizeStep = (status, summaryText = '', outputText = '') => {
      step.status = status;
      step.endedAt = Date.now();
      step.durationMs = Math.max(1, step.endedAt - stepStartedAt);
      if (summaryText) {
        step.detail = String(summaryText).slice(0, 120);
        step.summary = String(summaryText).slice(0, 240);
      }
      if (outputText) {
        step.outputTail = String(outputText).slice(0, 800);
      }
      emitStream({
        requestId,
        artifactId: activeArtifactId,
        stage: 'tool',
        label: `${agent.shortName} · ${step.label}${status === 'error' ? '（失败）' : '完成'}`,
        progress: Math.min(92, 18 + toolSteps.length * 12),
        model: llmCfg.model || '',
        agentId: agent.id,
        thinking: accThinking,
        toolSteps: cloneSteps(),
        startedAt,
      });
    };

    try {
      if (toolName === 'design_fetch_reference_url') {
        const fetched = await fetchUrlContexts([args.url], fetchImpl);
        const ok = fetched.contexts.length > 0;
        const summary = fetched.contexts[0]?.title || fetched.warnings[0] || args.url || '';
        finalizeStep(ok ? 'done' : 'error', summary, JSON.stringify({ contexts: fetched.contexts, warnings: fetched.warnings }, null, 2));
        return { ok: true, contexts: fetched.contexts, warnings: fetched.warnings };
      }

      if (toolName === 'skill_list') {
        if (!skillRegistry) {
          finalizeStep('error', '未挂载技能注册服务');
          return { ok: false, error: '当前运行环境未挂载技能注册服务' };
        }
        const list = skillRegistry.listSkills().map((s) => ({
          id: s.id,
          title: s.title,
          source: s.source,
          description: s.description.slice(0, 180),
          counts: s.resources?.counts || { data: 0, references: 0, scripts: 0 },
          dataFiles: (s.resources?.dataFiles || []).slice(0, 12),
          referenceFiles: (s.resources?.referenceFiles || []).slice(0, 8),
        }));
        finalizeStep('done', `共 ${list.length} 个技能包`, list.map((s) => `${s.id} (${s.counts.data}表/${s.counts.references}文档)`).join('\n'));
        return { ok: true, count: list.length, skills: list };
      }

      if (toolName === 'skill_search_data') {
        if (!skillRegistry || typeof skillRegistry.searchSkillData !== 'function') {
          finalizeStep('error', '未挂载复合数据检索器');
          return { ok: false, error: '当前环境未挂载复合技能数据检索器' };
        }
        const res = skillRegistry.searchSkillData(args.skillId, args.query, {
          domain: args.domain || '',
          topK: args.topK || 5,
        });
        if (!res?.ok) {
          finalizeStep('error', res?.error || '检索失败');
          return res;
        }
        const detail = `${args.skillId} · 命中 ${res.results.length} 条（扫描 ${res.totalScannedRows} 行）`;
        finalizeStep('done', detail, JSON.stringify(res.results.slice(0, 3), null, 2));
        return res;
      }

      if (toolName === 'skill_read_ref') {
        if (!skillRegistry || typeof skillRegistry.readSkillReference !== 'function') {
          finalizeStep('error', '未挂载参考文档读取器');
          return { ok: false, error: '当前环境未挂载参考文档读取器' };
        }
        const res = skillRegistry.readSkillReference(args.skillId, args.path || 'SKILL.md', {
          query: args.query || '',
          offset: args.offset || 0,
          limit: args.limit || 4000,
        });
        if (!res?.ok) {
          finalizeStep('error', res?.error || '读取失败');
          return res;
        }
        finalizeStep('done', `${args.skillId}/${res.path}`, (res.content || '').slice(0, 500));
        return res;
      }

      if (toolName === 'skill_run_script') {
        if (!skillRegistry || typeof skillRegistry.runSkillScript !== 'function') {
          finalizeStep('error', '未挂载受控脚本执行器');
          return { ok: false, error: '当前环境未挂载受控脚本执行器' };
        }
        const res = await skillRegistry.runSkillScript(args.skillId, args.scriptPath, args.args || [], {
          authorized: args.authorized === true,
          timeoutMs: 15000,
        });
        if (!res?.ok) {
          finalizeStep('error', res?.error || '脚本执行被拦截或失败', res?.stderr || res?.error || '');
          return res;
        }
        finalizeStep('done', `${args.skillId}/${res.script}`, res.stdout || '');
        return res;
      }

      if (toolName === 'design_create_artifact') {
        const res = await createArtifact({
          title: args.title || '',
          brief: args.brief || message,
          templateId: args.templateId || payload.templateId || agent.defaultTemplateId || 'prototype',
          designSystemId: args.designSystemId || requestedSystemId || currentSystem?.id || '',
          durationSec: args.durationSec,
          requestId,
          modelOverride,
          agentId: agent.id,
          attachments,
          skillIds: activatedSkills.map((s) => s.id),
          autoMatchSkills,
        });
        if (!res?.ok) {
          finalizeStep('error', res?.error || '生成失败');
          return { ok: false, errorCode: res?.errorCode, error: res?.error || '生成失败' };
        }
        latestArtifact = res.artifact;
        activeArtifactId = res.artifact.id;
        step.artifactId = res.artifact.id;
        step.designArtifact = { id: res.artifact.id, title: res.artifact.title };
        finalizeStep('done', `${res.artifact.title} (${res.artifact.templateId})`);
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
          finalizeStep('error', '当前没有可修改的设计稿');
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
          finalizeStep('error', res?.error || '改稿失败');
          return { ok: false, error: res?.error || '改稿失败' };
        }
        latestArtifact = res.artifact;
        latestDomPatch = res.patch || null;
        finalizeStep('done', args.dataZwId || args.selector || '局部更新完成');
        return {
          ok: true,
          artifactId: res.artifact.id,
          version: res.artifact.version,
          patch: res.patch,
        };
      }

      if (toolName === 'design_apply_tweaks') {
        if (!activeArtifactId) {
          finalizeStep('error', '当前画布还没有设计稿');
          return { ok: false, error: '当前画布还没有设计稿，无法应用微调。' };
        }
        const res = await applyTweaks({
          artifactId: activeArtifactId,
          vars: args.vars || {},
          copy: args.copy || null,
          surfaceMode: args.surfaceMode || '',
        });
        if (!res?.ok) {
          finalizeStep('error', res?.error || '微调失败');
          return { ok: false, error: res?.error || '微调失败' };
        }
        latestArtifact = res.artifact;
        finalizeStep('done', `已更新 ${Object.keys(args.vars || {}).length} 项变量`);
        return { ok: true, artifactId: res.artifact.id, tweaks: res.artifact.tweaks };
      }

      if (toolName === 'design_self_review') {
        if (!activeArtifactId) {
          finalizeStep('error', '当前画布还没有设计稿');
          return { ok: false, error: '当前画布还没有设计稿，无法执行评审。' };
        }
        const res = await selfReview({
          artifactId: activeArtifactId,
          autoFix: Boolean(args.autoFix),
        });
        if (!res?.ok) {
          finalizeStep('error', res?.error || '评审失败');
          return { ok: false, error: res?.error || '评审失败' };
        }
        if (res.artifact) latestArtifact = res.artifact;
        latestReview = res.review;
        finalizeStep('done', `${res.review?.totalScore ?? 0}/${res.review?.maxScore ?? 50}`);
        return {
          ok: true,
          totalScore: res.review?.totalScore,
          maxScore: res.review?.maxScore,
          grade: res.review?.grade,
          issues: (res.review?.issues || []).slice(0, 6),
          fixedCount: res.fixedCount || (res.appliedFixes?.length || 0),
        };
      }

      if (toolName === 'design_export_handoff') {
        if (!activeArtifactId) {
          finalizeStep('error', '当前画布还没有设计稿');
          return { ok: false, error: '当前画布还没有设计稿，无法导出。' };
        }
        const res = await exportHandoff({
          artifactId: activeArtifactId,
          format: args.format || 'html',
        });
        latestExport = res;
        finalizeStep(res?.ok ? 'done' : 'error', res?.ok ? (res.fileName || args.format) : (res?.error || '导出失败'));
        return res;
      }

      if (toolName === 'design_ask_clarification') {
        clarification = normalizeClarificationCard(args);
        finalizeStep('done', clarification.title);
        return { ok: true, pausedForUser: true, clarification };
      }

      finalizeStep('error', `未知设计工具：${toolName}`);
      return { ok: false, error: `未知设计工具：${toolName}` };
    } catch (err) {
      finalizeStep('error', String(err?.message || err));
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
  const userMsg = { role: 'user', content: userContentText };
  if (imageDataUrls.length > 0) {
    userMsg.images = imageDataUrls;
  }
  messages.push(userMsg);

  const modelLabel = llmCfg.model || llmCfg.providerId || '模型';
  emitStream({
    requestId,
    artifactId: activeArtifactId,
    stage: 'wait_status',
    label: `等待 ${modelLabel} 响应…`,
    progress: 10,
    model: modelLabel,
    agentId: agent.id,
    startedAt,
    activatedSkills: activatedSkills.map((s) => ({ id: s.id, title: s.title, source: s.source })),
  });

  let finalReply = '';
  const maxSteps = 6;
  let lastThinkEmitAt = 0;
  let lastReplyEmitAt = 0;

  try {
    for (let turn = 0; turn < maxSteps; turn += 1) {
      accReplyDelta = '';
      if (turn > 0 && accThinking && !accThinking.endsWith('\n\n')) {
        accThinking += '\n\n';
      }
      const llmRes = await llmClient.callChatCompletion(buildLlmCallParams(llmCfg, {
        systemPrompt,
        userPrompt: userContentText,
        messages,
        tools,
        executeTool,
        expectJson: false,
        preferStream: true,
        maxTokens: 4096,
        timeoutMs: 120000,
        onWaitStatus: (ws) => {
          emitStream({
            requestId,
            artifactId: activeArtifactId,
            stage: 'wait_status',
            label: ws?.message || `等待 ${modelLabel} 响应…`,
            model: modelLabel,
            agentId: agent.id,
            startedAt,
            thinking: accThinking,
            toolSteps: cloneSteps(),
          });
        },
        onStreamDelta: (ev) => {
          if (!ev || !ev.delta) return;
          if (ev.type === 'thinking' || ev.type === 'reasoning') {
            if (!thinkStartedAt) thinkStartedAt = Date.now();
            accThinking += ev.delta;
            thinkingDurationMs = Math.max(0, Date.now() - thinkStartedAt);
            const nowMs = Date.now();
            if (nowMs - lastThinkEmitAt >= 60) {
              lastThinkEmitAt = nowMs;
              emitStream({
                requestId,
                artifactId: activeArtifactId,
                stage: 'thinking',
                delta: ev.delta,
                thinking: accThinking,
                thinkingDurationMs,
                model: modelLabel,
                agentId: agent.id,
                startedAt,
                toolSteps: cloneSteps(),
              });
            }
          } else if (ev.type === 'text') {
            accReplyDelta += ev.delta;
            const nowMs = Date.now();
            if (nowMs - lastReplyEmitAt >= 48) {
              lastReplyEmitAt = nowMs;
              emitStream({
                requestId,
                artifactId: activeArtifactId,
                stage: 'assistant_delta',
                delta: ev.delta,
                replyText: accReplyDelta,
                thinking: accThinking,
                thinkingDurationMs,
                model: modelLabel,
                agentId: agent.id,
                startedAt,
                toolSteps: cloneSteps(),
              });
            }
          }
        },
      }));

      // 补齐模型非流式直接返回的 reasoning 字段
      const returnedReasoning = String(llmRes?.reasoning || llmRes?.thinking || '').trim();
      if (returnedReasoning && !accThinking) {
        accThinking = returnedReasoning;
        thinkingDurationMs = Math.max(100, Date.now() - startedAt);
      }

      const replyText = String(llmRes?.cleanText || llmRes?.content || llmRes?.text || accReplyDelta || '').trim();
      const toolCalls = Array.isArray(llmRes?.toolCalls) ? llmRes.toolCalls : [];

      if (clarification) {
        finalReply = replyText || clarification.question;
        break;
      }

      if (toolCalls.length === 0) {
        finalReply = replyText;
        if (!latestArtifact || /<!doctype html|<html\b/i.test(replyText)) {
          const htmlMatch = replyText.match(/<!doctype html[\s\S]*<\/html>|<html[\s\S]*<\/html>/i);
          if (htmlMatch && htmlMatch[0].length > 240) {
            const saved = await createArtifact({
              brief: message,
              templateId: payload.templateId || agent.defaultTemplateId || 'prototype',
              designSystemId: requestedSystemId || currentSystem?.id || '',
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
      // 兼容 llm-client.cjs 真实返回字段 tc.args 与历史测试字段 tc.arguments / tc.rawArgs
      const resolvedCalls = toolCalls.map((tc, idx) => {
        let parsedArgs = tc.args !== undefined ? tc.args : (tc.arguments !== undefined ? tc.arguments : tc.rawArgs);
        if (typeof parsedArgs === 'string') {
          try { parsedArgs = JSON.parse(parsedArgs); } catch { parsedArgs = {}; }
        }
        if (!parsedArgs || typeof parsedArgs !== 'object' || Array.isArray(parsedArgs)) {
          parsedArgs = {};
        }
        return {
          id: tc.id || `call_${turn}_${idx}`,
          name: tc.name,
          args: parsedArgs,
          argsParseError: tc.argsParseError || '',
        };
      });

      messages.push({
        role: 'assistant',
        content: replyText || '',
        toolCalls: resolvedCalls.map((rc) => ({ id: rc.id, name: rc.name, args: rc.args })),
        tool_calls: resolvedCalls.map((rc) => ({
          id: rc.id,
          type: 'function',
          function: {
            name: rc.name,
            arguments: JSON.stringify(rc.args || {}),
          },
        })),
      });

      for (let i = 0; i < resolvedCalls.length; i += 1) {
        const rc = resolvedCalls[i];
        const toolResult = rc.argsParseError
          ? { ok: false, errorCode: 'INVALID_TOOL_ARGS', error: `工具参数 JSON 解析失败：${rc.argsParseError}` }
          : await executeTool(rc.name, rc.args);
        messages.push({
          role: 'tool',
          toolCallId: rc.id,
          tool_call_id: rc.id,
          name: rc.name,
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
    const errMsg = `设计智能体调用失败（${modelLabel}）：${String(err?.message || err)}`;
    const stepsSnap = cloneSteps();
    emitStream({
      requestId,
      artifactId: activeArtifactId,
      stage: 'error',
      label: errMsg,
      progress: 0,
      errorCode: 'LLM_GENERATION_FAILED',
      error: errMsg,
      thinking: accThinking,
      thinkingDurationMs,
      toolSteps: stepsSnap,
    });
    return {
      ok: false,
      errorCode: 'LLM_GENERATION_FAILED',
      error: errMsg,
      thinking: accThinking,
      thinkingDurationMs,
      toolSteps: stepsSnap,
      activatedSkills: activatedSkills.map((s) => ({ id: s.id, title: s.title, source: s.source })),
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

  const finalSteps = cloneSteps();
  emitStream({
    requestId,
    artifactId: activeArtifactId,
    stage: 'done',
    label: `${agent.shortName}已完成`,
    progress: 100,
    model: modelLabel,
    agentId: agent.id,
    thinking: accThinking,
    thinkingDurationMs,
    toolSteps: finalSteps,
    artifact: latestArtifact || null,
    activatedSkills: activatedSkills.map((s) => ({ id: s.id, title: s.title, source: s.source })),
  });

  return {
    ok: true,
    requestId,
    reply: finalReply,
    thinking: accThinking,
    thinkingDurationMs,
    agentId: agent.id,
    agentName: agent.name,
    chatMode,
    modelUsed: modelLabel,
    providerId: llmCfg.providerId || '',
    toolSteps: finalSteps,
    activatedSkills: activatedSkills.map((s) => ({ id: s.id, title: s.title, source: s.source })),
    artifact: latestArtifact || null,
    domPatch: latestDomPatch,
    review: latestReview,
    exportResult: latestExport,
    clarification,
  };
}

module.exports = {
  DEFAULT_TEMPLATE_IDS,
  DESIGN_AGENTS,
  getDesignAgentById,
  buildLlmCallParams,
  pushArtifactRevision,
  getRevisionState,
  stepArtifactRevision,
  summarizeArtifactAnchors,
  extractValidImageDataUrls,
  normalizeClarificationCard,
  buildDesignAgentTools,
  runDesignAgentTurn,
};
