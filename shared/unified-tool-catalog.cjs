'use strict';
/**
 * 造物 ZaoWu 统一 Headless 工具目录（Single Source of Truth）。
 *
 * 将 Design Studio 活产物 / Brand Kit / 多轨时间线 / 导演预演 / 合规外部接力 /
 * 声明式导演 Skills 共 17 个工具的 schema、commandId 映射与执行分发集中到一处，
 * 供 bin/zaowu-mcp.cjs、electron/services/zaowu-daemon.cjs 与 electron/services/agent-tools.cjs
 * 共同消费，彻底消除多份维护。
 */

const { LIVE_ARTIFACT_MCP_SCHEMAS } = require('./live-artifact-contract.cjs');
const { EXTERNAL_HANDOFF_TARGETS } = require('./external-handoff-contract.cjs');

const HANDOFF_TARGET_IDS = Object.freeze(Object.keys(EXTERNAL_HANDOFF_TARGETS));

const UNIFIED_UPGRADE_TOOLS = Object.freeze([
  // ───────── Live Artifacts & Touch Edit & Brand Kit (7) ─────────
  {
    name: 'zaowu_live_artifact_create',
    commandId: 'design.liveArtifact.create',
    category: 'design',
    description: '创建一等公民活交互设计产物（prototype / deck / poster / hyperframes），自动生成 index.html、DESIGN.md、tokens.json 与 6 维 tweaks.manifest.json。',
    inputSchema: LIVE_ARTIFACT_MCP_SCHEMAS.zaowu_live_artifact_create,
  },
  {
    name: 'zaowu_live_artifact_list',
    commandId: 'design.liveArtifact.list',
    category: 'design',
    description: '列出当前工作区的所有活交互设计产物，可按 kind 过滤或开启 compact 摘要模式。只读。',
    inputSchema: LIVE_ARTIFACT_MCP_SCHEMAS.zaowu_live_artifact_list,
  },
  {
    name: 'zaowu_live_artifact_update',
    commandId: 'design.liveArtifact.update',
    category: 'design',
    description: '增量更新指定活交互产物的标题、说明、CSS 变量、tweaksManifest 或定点 DOM Patch，保留未改动区域。',
    inputSchema: LIVE_ARTIFACT_MCP_SCHEMAS.zaowu_live_artifact_update,
  },
  {
    name: 'zaowu_live_artifact_refresh',
    commandId: 'design.liveArtifact.refresh',
    category: 'design',
    description: '刷新指定活交互产物的设计系统令牌，可选同步 Brand Kit 到分镜字幕安全区规格。',
    inputSchema: LIVE_ARTIFACT_MCP_SCHEMAS.zaowu_live_artifact_refresh,
  },
  {
    name: 'zaowu_design_touch_edit_queue',
    commandId: 'design.touchEditQueue.apply',
    category: 'design',
    description: '原子批量应用点选编辑队列（Touch Edit Queue），生成最小 DOM Patch 指令并锁定未触碰区域。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['artifactId', 'items'],
      properties: {
        artifactId: { type: 'string', minLength: 1 },
        items: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: true,
          },
        },
      },
    },
  },
  {
    name: 'zaowu_brand_kit_get',
    commandId: 'design.brandKit.get',
    category: 'design',
    description: '读取当前激活或指定的 Brand Kit / DESIGN.md 设计令牌与视频字幕安全区规格。只读。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        designSystemId: { type: 'string' },
      },
    },
  },
  {
    name: 'zaowu_brand_kit_update',
    commandId: 'design.brandKit.update',
    category: 'design',
    description: '导入或更新 Brand Kit / DESIGN.md 令牌并同步生成视频字幕安全区样式。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        designSystemId: { type: 'string' },
        name: { type: 'string' },
        markdown: { type: 'string' },
        tokens: { type: 'object', additionalProperties: true },
      },
    },
  },

  // ───────── 多轨时间线 (4) ─────────
  {
    name: 'zaowu_timeline_get',
    commandId: 'timeline.get',
    category: 'timeline',
    description: '读取指定项目的多轨时间线状态（video / audio / voice / subtitle）。只读。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        projectId: { type: 'string' },
      },
    },
  },
  {
    name: 'zaowu_timeline_mutate',
    commandId: 'timeline.mutate',
    category: 'timeline',
    description: '按动作修改时间线并自动记录撤销快照（支持 split / delete / ripple / replace / addClip / updateClip）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        projectId: { type: 'string' },
        action: { type: 'string', enum: ['split', 'delete', 'ripple', 'replace', 'addClip', 'updateClip'] },
        clipId: { type: 'string' },
        splitSec: { type: 'number', minimum: 0 },
        ripple: { type: 'boolean' },
        clip: { type: 'object', additionalProperties: true },
        patch: { type: 'object', additionalProperties: true },
        timeline: { type: 'object', additionalProperties: true },
      },
    },
  },
  {
    name: 'zaowu_timeline_preflight',
    commandId: 'timeline.preflight',
    category: 'timeline',
    description: '对项目时间线执行受限并发素材完整性预检（批次上限 8），定位首个缺失片段与时间码。只读。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        projectId: { type: 'string' },
        timeline: { type: 'object', additionalProperties: true },
      },
    },
  },
  {
    name: 'zaowu_timeline_export',
    commandId: 'timeline.export',
    category: 'timeline',
    description: '将项目时间线导出为 OpenTimelineIO (otio)、CMX 3600 EDL (edl) 或内部 TimelineIR / 合成参数。只读。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        projectId: { type: 'string' },
        format: { type: 'string', enum: ['otio', 'edl', 'ir', 'compose'] },
        title: { type: 'string' },
        timeline: { type: 'object', additionalProperties: true },
      },
    },
  },

  // ───────── 垂直导演预演与角色锁角 (2) ─────────
  {
    name: 'zaowu_director_grid9_previs',
    commandId: 'director.previs.grid9',
    category: 'director',
    description: '生成 9 宫格低成本构图预演 SVG 图板，或通过 action=approve 审批放行后续高成本批量视频算力。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['create', 'approve', 'check', 'get', 'list'] },
        previsId: { type: 'string' },
        projectId: { type: 'string' },
        title: { type: 'string' },
        aspectRatio: { type: 'string' },
        characterLocks: { type: 'array', items: { type: 'object', additionalProperties: true } },
        shots: { type: 'array', items: { type: 'object', additionalProperties: true } },
        designTokens: { type: 'object', additionalProperties: true },
        approvedBy: { type: 'string' },
        selectedShots: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 9 } },
        notes: { type: 'string' },
      },
    },
  },
  {
    name: 'zaowu_character_turnaround_lock',
    commandId: 'director.character.turnaround',
    category: 'director',
    description: '生成角色正面/侧面/背面三视图锁角规格与确定性 SHA-256 lockToken，保障跨镜头角色一致。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['name'],
      properties: {
        projectId: { type: 'string' },
        name: { type: 'string', minLength: 1 },
        appearance: { type: 'string' },
        style: { type: 'string' },
        bible: { type: 'object', additionalProperties: true },
      },
    },
  },

  // ───────── 合规外部网页会员接力 (2) ─────────
  {
    name: 'zaowu_external_handoff_prepare',
    commandId: 'handoff.prepare',
    category: 'handoff',
    description: '准备合规轨道 B 外部网页接力任务：格式化结构化 Prompt、整理锁角参考图并创建本地回流监听目录。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['target'],
      properties: {
        target: { type: 'string', enum: [...HANDOFF_TARGET_IDS] },
        boardId: { type: 'string' },
        cardId: { type: 'string' },
        artifactId: { type: 'string' },
        prompt: { type: 'string' },
        style: { type: 'string' },
        aspectRatio: { type: 'string' },
        characterAnchor: { type: 'string' },
        negativePrompt: { type: 'string' },
        brandTokensSummary: { type: 'string' },
        refImagePaths: { type: 'array', items: { type: 'string' } },
        openBrowser: { type: 'boolean' },
      },
    },
  },
  {
    name: 'zaowu_external_handoff_ingest',
    commandId: 'handoff.ingest',
    category: 'handoff',
    description: '将外部网页生成后的本地文件或剪贴板图片按 SHA-256 去重回流并自动绑定到目标卡片。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['handoffId'],
      properties: {
        handoffId: { type: 'string', minLength: 1 },
        filePath: { type: 'string' },
        imageBuffer: { type: 'string', description: '可选 base64 或 data URL 图片内容' },
        ext: { type: 'string' },
      },
    },
  },

  // ───────── 声明式垂直导演 Skills (2) ─────────
  {
    name: 'zaowu_skills_list',
    commandId: 'skill.list',
    category: 'skill',
    description: '列出造物全部已注册的声明式垂直导演 Skill 清单（含分类、关键词、步进阶段与推荐工具）。只读。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: 'zaowu_skills_invoke',
    commandId: 'skill.invoke',
    category: 'skill',
    description: '按 skillId 显式调用或按 prompt 自动匹配垂直导演 Skill，返回完整步进指南与上下文提示词。只读。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        skillId: { type: 'string' },
        prompt: { type: 'string' },
        userInput: { type: 'string' },
      },
    },
  },
]);

const UNIFIED_TOOL_MAP = new Map(UNIFIED_UPGRADE_TOOLS.map((t) => [t.name, t]));

function listUnifiedTools() {
  return UNIFIED_UPGRADE_TOOLS.map((t) => ({ ...t }));
}

function getUnifiedTool(name) {
  return UNIFIED_TOOL_MAP.get(String(name || '').trim()) || null;
}

function toOpenAiAgentToolSchemas() {
  return UNIFIED_UPGRADE_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.inputSchema,
  }));
}

function toMcpToolSchemas() {
  return UNIFIED_UPGRADE_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
}

async function dispatchUnifiedTool(name, args = {}, options = {}) {
  const tool = getUnifiedTool(name);
  if (!tool) {
    return { ok: false, code: 'UNKNOWN_TOOL', error: `未知统一工具：${String(name || '')}` };
  }
  const safeArgs = args && typeof args === 'object' ? args : {};
  const { commandBus = null, fallbackServices = null, context = {} } = options || {};

  if (commandBus && typeof commandBus.dispatch === 'function') {
    try {
      const env = await commandBus.dispatch(tool.commandId, safeArgs, {
        source: context?.source || 'mcp',
        ...context,
      });
      const payload = env && typeof env === 'object' && Object.prototype.hasOwnProperty.call(env, 'data')
        ? env.data
        : env;
      if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
        return payload.ok === undefined ? { ok: true, ...payload } : payload;
      }
      return { ok: true, data: payload };
    } catch (err) {
      return {
        ok: false,
        code: (err && err.code) || 'TOOL_EXEC_ERROR',
        error: String((err && err.message) || err || '工具执行失败'),
      };
    }
  }

  if (fallbackServices && typeof fallbackServices === 'object') {
    const fn = typeof fallbackServices[tool.commandId] === 'function'
      ? fallbackServices[tool.commandId]
      : null;
    if (fn) {
      try {
        const res = await fn(safeArgs, context);
        if (res && typeof res === 'object' && !Array.isArray(res)) {
          return res.ok === undefined ? { ok: true, ...res } : res;
        }
        return { ok: true, data: res };
      } catch (err) {
        return {
          ok: false,
          code: (err && err.code) || 'TOOL_EXEC_ERROR',
          error: String((err && err.message) || err || '工具执行失败'),
        };
      }
    }
  }

  return {
    ok: false,
    code: 'COMMAND_BUS_UNAVAILABLE',
    error: `工具 ${tool.name} 缺少可用的 commandBus 执行引擎`,
  };
}

module.exports = {
  UNIFIED_UPGRADE_TOOLS,
  listUnifiedTools,
  getUnifiedTool,
  toOpenAiAgentToolSchemas,
  toMcpToolSchemas,
  dispatchUnifiedTool,
};
