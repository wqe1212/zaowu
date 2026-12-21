#!/usr/bin/env node
'use strict';
/**
 * 造物原生 MCP Server 与统一 40+ 工具注册表：
 * - stdio 模式：node bin/zaowu-mcp.cjs（newline-delimited JSON-RPC 2.0，日志只写 stderr，stdout 仅协议 JSON）
 * - 模块复用模式：require('./bin/zaowu-mcp.cjs') 导出 TOOLS / callTool / handleJsonRpc / createMcpHandler，
 *   供本地常驻 zaowu-daemon.cjs 的 Streamable HTTP /mcp 端点共享同一份工具注册表。
 * - 安全作用域：所有执行类工具必须给出明确范围（csvPath 或单条 row；redo 必须给 rowId + shotNo + reason + expectedSha256 乐观锁）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

function resolveProjectRoot() {
  const resourcesPath = process.resourcesPath || '';
  const candidates = [
    path.resolve(__dirname, '..'),
    resourcesPath ? path.join(resourcesPath, 'app.asar') : '',
    resourcesPath ? path.join(resourcesPath, 'app.asar.unpacked') : '',
    resourcesPath ? path.join(resourcesPath, 'app') : '',
    resourcesPath,
    path.resolve(__dirname, '..', 'app.asar.unpacked'),
    path.resolve(__dirname, '..', 'app'),
    process.cwd(),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
  }
  return path.resolve(__dirname, '..');
}

const ROOT = resolveProjectRoot();
const CLI = fs.existsSync(path.join(__dirname, 'zaowu-cli.cjs'))
  ? path.join(__dirname, 'zaowu-cli.cjs')
  : path.join(ROOT, 'bin', 'zaowu-cli.cjs');

let VERSION = '0.0.8';
try {
  VERSION = require(path.join(ROOT, 'package.json')).version || VERSION;
} catch { /* ignore */ }

function log(...args) { try { console.error('[zaowu-mcp]', ...args); } catch { /* ignore */ } }

function tryRequire(relPath) {
  const resourcesPath = process.resourcesPath || '';
  const candidates = [
    path.join(ROOT, relPath),
    path.resolve(__dirname, '..', relPath),
    resourcesPath ? path.join(resourcesPath, 'app.asar', relPath) : '',
    resourcesPath ? path.join(resourcesPath, 'app.asar.unpacked', relPath) : '',
    resourcesPath ? path.join(resourcesPath, relPath) : '',
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p) || fs.existsSync(p + '.cjs') || fs.existsSync(p + '.js')) {
        return require(p);
      }
    } catch { /* ignore and try next */ }
  }
  return null;
}

const unifiedCatalog = tryRequire('shared/unified-tool-catalog.cjs') || {
  UNIFIED_UPGRADE_TOOLS: [],
  listUnifiedTools: () => [],
  getUnifiedTool: () => null,
  toMcpToolSchemas: () => [],
  dispatchUnifiedTool: async () => ({ ok: false, code: 'UNIFIED_CATALOG_UNAVAILABLE', error: '统一工具目录未加载' }),
};

function getDefaultDataDir(overrideDir = '') {
  if (overrideDir && String(overrideDir).trim()) return path.resolve(String(overrideDir).trim());
  if (process.env.ZAOWU_USER_DATA && String(process.env.ZAOWU_USER_DATA).trim()) {
    return path.resolve(String(process.env.ZAOWU_USER_DATA).trim());
  }
  return path.join(os.homedir(), '.zaowu');
}

function openStore(dataDir = '') {
  const sqliteMod = tryRequire('electron/services/sqlite-store.cjs');
  if (!sqliteMod || typeof sqliteMod.createSqliteStore !== 'function') return null;
  return sqliteMod.createSqliteStore({ userDataDir: getDefaultDataDir(dataDir) });
}

function loadWorkflowFileByIdOrPath(sopIdOrPath) {
  const target = String(sopIdOrPath || '').trim();
  if (!target) return null;
  if (fs.existsSync(target)) {
    return { filePath: path.resolve(target), sop: JSON.parse(fs.readFileSync(target, 'utf8')) };
  }
  const resourcesPath = process.resourcesPath || '';
  const wfDirs = [
    path.join(ROOT, 'workflows'),
    resourcesPath ? path.join(resourcesPath, 'workflows') : '',
  ].filter(Boolean);
  const cleanId = target.replace(/\.sop\.json$/i, '');
  for (const workflowsDir of wfDirs) {
    const candidate = path.join(workflowsDir, `${cleanId}.sop.json`);
    if (fs.existsSync(candidate)) {
      return { filePath: candidate, sop: JSON.parse(fs.readFileSync(candidate, 'utf8')) };
    }
    if (fs.existsSync(workflowsDir)) {
      for (const f of fs.readdirSync(workflowsDir)) {
        if (!f.endsWith('.sop.json')) continue;
        const fp = path.join(workflowsDir, f);
        try {
          const sop = JSON.parse(fs.readFileSync(fp, 'utf8'));
          if (sop.id === target || sop.id === cleanId) return { filePath: fp, sop };
        } catch { /* ignore */ }
      }
    }
  }
  return null;
}

function listAllSops() {
  const workflowsDir = path.join(ROOT, 'workflows');
  if (!fs.existsSync(workflowsDir)) return [];
  const items = [];
  for (const f of fs.readdirSync(workflowsDir).sort()) {
    if (!f.endsWith('.sop.json')) continue;
    const fp = path.join(workflowsDir, f);
    try {
      const sop = JSON.parse(fs.readFileSync(fp, 'utf8'));
      items.push({
        id: sop.id || f.replace(/\.sop\.json$/i, ''),
        name: sop.name || sop.title || f,
        description: sop.description || '',
        version: sop.version || '1.0',
        nodeCount: Array.isArray(sop.nodes) ? sop.nodes.length : 0,
        edgeCount: Array.isArray(sop.edges) ? sop.edges.length : 0,
        filePath: fp,
      });
    } catch { /* ignore */ }
  }
  return items;
}

function analyzeCsvFileFallback(csvPath) {
  const raw = fs.readFileSync(csvPath, 'utf8').replace(/^\uFEFF/, '');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { ok: false, code: 'EMPTY_CSV', error: 'CSV 文件为空' };
  const parseLine = (line) => {
    const out = []; let cur = ''; let inQ = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') { cur += '"'; i += 1; } else { inQ = !inQ; }
      } else if (ch === ',' && !inQ) { out.push(cur.trim()); cur = ''; } else cur += ch;
    }
    out.push(cur.trim());
    return out;
  };
  const headers = parseLine(lines[0]);
  const rows = lines.slice(1).map((l) => {
    const cols = parseLine(l);
    const obj = {};
    headers.forEach((h, idx) => { obj[h] = cols[idx] ?? ''; });
    return obj;
  });
  const numericSummary = {};
  const textTopValues = {};
  for (const h of headers) {
    const nums = [];
    const counts = new Map();
    for (const r of rows) {
      const val = String(r[h] ?? '').trim();
      if (!val) continue;
      const n = Number(val.replace(/,/g, ''));
      if (Number.isFinite(n) && /^-?\d+(\.\d+)?$/.test(val.replace(/,/g, ''))) nums.push(n);
      counts.set(val, (counts.get(val) || 0) + 1);
    }
    if (nums.length > 0 && nums.length >= rows.length * 0.6) {
      nums.sort((a, b) => a - b);
      const sum = nums.reduce((acc, x) => acc + x, 0);
      const mid = Math.floor(nums.length / 2);
      const median = nums.length % 2 === 0 ? (nums[mid - 1] + nums[mid]) / 2 : nums[mid];
      numericSummary[h] = {
        count: nums.length,
        sum: Number(sum.toFixed(4)),
        avg: Number((sum / nums.length).toFixed(4)),
        median: Number(median.toFixed(4)),
        min: nums[0],
        max: nums[nums.length - 1],
      };
    } else {
      textTopValues[h] = Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([value, count]) => ({ value, count }));
    }
  }
  return {
    ok: true,
    csvPath,
    totalRows: rows.length,
    totalColumns: headers.length,
    headers,
    numericSummary,
    textTopValues,
    sampleRows: rows.slice(0, 5),
  };
}

const TOOLS = [
  // === 既有 10 大核心工具（100% 向后兼容） ===
  {
    name: 'zaowu_list_scenes_sops',
    description: '列出造物 6 大商业场景（含动态/预览模式、默认品牌/规格）与内置 SOP 模板目录。只读。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'zaowu_compliance_check',
    description: '合规违禁词只读筛查（广告法极限词 / 医疗功效夸大词 / 金融保本承诺词，支持自定义词表 JSON）。仅为离线词库筛查，未命中不代表合规、不构成法律意见。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        outDir: { type: 'string', description: '账本目录（配合 rowId 检查账本内某行）' },
        rowId: { type: 'string', description: '账本内行 id（可选）' },
        row: { type: 'object', description: '直接给出的单条行对象（至少含 scene）' },
        scene: { type: 'string', description: '场景 id（配 inputs 直接预检）' },
        inputs: { type: 'object', description: '场景输入' },
        mode: { type: 'string', enum: ['strict', 'warn', 'off'], description: '预检模式，默认 warn' },
        dictPath: { type: 'string', description: '可选，自定义词表 JSON 路径' },
      },
    },
  },
  {
    name: 'zaowu_run_job',
    description: '运行单条或 CSV 批量出片任务（真实本机配音 + FFmpeg 1080P + 动态版式帧 + 离线验收包）。必须且只能给出明确作用域：csvPath（批量）或 row（单条）。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        outDir: { type: 'string', description: '输出/账本目录（作用域根，必填）' },
        csvPath: { type: 'string', description: 'CSV 路径；与 row 二选一' },
        row: { type: 'object', description: '单条行对象（至少含 scene）；与 csvPath 二选一' },
        resume: { type: 'boolean', description: '批量断点续跑' },
        complianceMode: { type: 'string', enum: ['strict', 'warn', 'off'], description: '合规预检模式，默认 warn' },
        complianceDict: { type: 'string', description: '可选，自定义词表 JSON 路径' },
        ffmpegDir: { type: 'string', description: '包含 ffmpeg/ffprobe 的目录' },
      },
      required: ['outDir'],
    },
  },
  {
    name: 'zaowu_status_fingerprints',
    description: '查询单条或批量任务的镜头状态与确定性指纹：行指纹、逐镜内容指纹、成片/验收包 SHA-256、动态帧与 WAV 指纹、审校记录。只读。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { outDir: { type: 'string', description: 'compose/batch 的输出目录' }, rowId: { type: 'string', description: '可选，仅看某一行' } },
      required: ['outDir'],
    },
  },
  {
    name: 'zaowu_redo_shot',
    description: '带具体理由驳回并单镜局部重跑；必须提供 expectedSha256 乐观锁。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        outDir: { type: 'string' }, rowId: { type: 'string' }, shotNo: { type: 'integer', minimum: 1, maximum: 6 },
        line: { type: 'string' }, speakerId: { type: 'string', enum: ['a', 'b'] },
        reason: { type: 'string' }, expectedSha256: { type: 'string' },
        complianceMode: { type: 'string', enum: ['strict', 'warn', 'off'] },
        complianceDict: { type: 'string' }, ffmpegDir: { type: 'string' },
      },
      required: ['outDir', 'rowId', 'shotNo', 'reason', 'expectedSha256'],
    },
  },
  {
    name: 'zaowu_export_pack',
    description: '导出并独立校验离线验收包（checksums.txt SHA-256、review-log、SOP 快照、成片与 6 镜分镜）。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { outDir: { type: 'string' }, rowId: { type: 'string' }, ffmpegDir: { type: 'string' } },
      required: ['outDir'],
    },
  },
  {
    name: 'zaowu_comfyui_run',
    description: '按镜调用标准 ComfyUI API（/prompt -> /history -> /view）生成镜头素材，支持断点续跑与自定义工作流 JSON。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        outDir: { type: 'string' }, url: { type: 'string' },
        shots: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 6 } },
        scene: { type: 'string' }, resume: { type: 'boolean' },
        workflowJsonPath: { type: 'string', description: '可选，自定义 ComfyUI API 工作流 JSON 路径' },
        overrides: { type: 'object', description: '可选，动态槽位注入参数' },
      },
      required: ['outDir', 'url', 'shots'],
    },
  },
  {
    name: 'zaowu_ab_generate',
    description: '调用标准 ComfyUI API 为指定镜头生成单镜 A/B 多版本素材。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        outDir: { type: 'string' }, url: { type: 'string' },
        shotNo: { type: 'integer', minimum: 1, maximum: 6 }, versions: { type: 'integer', minimum: 2, maximum: 4 },
        scene: { type: 'string' }, brand: { type: 'string' }, title: { type: 'string' },
        force: { type: 'boolean' }, seedBase: { type: 'integer', minimum: 0 },
      },
      required: ['outDir', 'url', 'shotNo'],
    },
  },
  {
    name: 'zaowu_ab_select',
    description: '选择某镜 A/B 版本并把该版本素材回灌主片重合成 1080P 成片（需 expectedSha256 乐观锁与 reason）。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        outDir: { type: 'string' }, rowId: { type: 'string' }, shotNo: { type: 'integer', minimum: 1, maximum: 6 },
        version: { type: 'string' }, reason: { type: 'string' }, expectedSha256: { type: 'string' },
        complianceMode: { type: 'string', enum: ['strict', 'warn', 'off'] },
        complianceDict: { type: 'string' }, ffmpegDir: { type: 'string' },
      },
      required: ['outDir', 'rowId', 'shotNo', 'version', 'reason', 'expectedSha256'],
    },
  },
  {
    name: 'zaowu_ab_undo',
    description: '撤销某镜最近一次 A/B 选择并回灌主片重合成 1080P 成片（需 expectedSha256 乐观锁与 reason）。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        outDir: { type: 'string' }, rowId: { type: 'string' }, shotNo: { type: 'integer', minimum: 1, maximum: 6 },
        reason: { type: 'string' }, expectedSha256: { type: 'string' },
        complianceMode: { type: 'string', enum: ['strict', 'warn', 'off'] },
        complianceDict: { type: 'string' }, ffmpegDir: { type: 'string' },
      },
      required: ['outDir', 'rowId', 'shotNo', 'reason', 'expectedSha256'],
    },
  },

  // === SOP 编排与校验（9） ===
  {
    name: 'zaowu_sop_list',
    description: '列出所有内置及工作区 .sop.json 模板清单。',
    inputSchema: { type: 'object', additionalProperties: false, properties: { includeNodes: { type: 'boolean' } } },
  },
  {
    name: 'zaowu_sop_inspect',
    description: '查看指定 SOP 模板的完整节点图、连线、审校门与参数定义。',
    inputSchema: { type: 'object', additionalProperties: false, properties: { sopId: { type: 'string' }, filePath: { type: 'string' } } },
  },
  {
    name: 'zaowu_sop_validate',
    description: '对指定 SOP 模板或 JSON 对象进行 Schema 与数据流静态校验（含审校旁路与悬空引用检查）。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { sopId: { type: 'string' }, filePath: { type: 'string' }, sop: { type: 'object' } },
    },
  },
  {
    name: 'zaowu_sop_run',
    description: '创建并启动一次 SOP DAG 执行任务，落盘运行记录到持久化存储。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        sopId: { type: 'string' }, inputs: { type: 'object' },
        outDir: { type: 'string' }, dataDir: { type: 'string' },
        concurrency: { type: 'integer', minimum: 1, maximum: 16 },
      },
      required: ['sopId'],
    },
  },
  {
    name: 'zaowu_sop_resume',
    description: '从持久化 Checkpoint 恢复指定 workflow runId 继续执行。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { runId: { type: 'string' }, dataDir: { type: 'string' }, outDir: { type: 'string' } },
      required: ['runId'],
    },
  },
  {
    name: 'zaowu_sop_patch',
    description: '增量修改 SOP 节点的参数或提示词，并保存为新版本草稿。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        sopId: { type: 'string' }, filePath: { type: 'string' },
        nodeId: { type: 'string' }, patch: { type: 'object' }, saveAsPath: { type: 'string' },
      },
      required: ['nodeId', 'patch'],
    },
  },
  {
    name: 'zaowu_sop_fork',
    description: '复制分叉一个现有 SOP 模板为新的自定义 SOP 草稿。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        sopId: { type: 'string' }, newId: { type: 'string' },
        newName: { type: 'string' }, outPath: { type: 'string' },
      },
      required: ['sopId', 'newId'],
    },
  },
  {
    name: 'zaowu_sop_review_approve',
    description: '在指定 SOP 运行的 Gate 审校门执行通过签批并记录审计日志。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { runId: { type: 'string' }, gateId: { type: 'string' }, reviewer: { type: 'string' }, note: { type: 'string' }, dataDir: { type: 'string' } },
      required: ['runId'],
    },
  },
  {
    name: 'zaowu_sop_review_reject',
    description: '在指定 SOP 运行的 Gate 审校门执行驳回并指定需局部重算的镜头/节点。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        runId: { type: 'string' }, gateId: { type: 'string' }, targetNodeId: { type: 'string' },
        reason: { type: 'string' }, reviewer: { type: 'string' }, dataDir: { type: 'string' },
      },
      required: ['runId', 'reason'],
    },
  },

  // === 企业数据连接器与拉片（6） ===
  {
    name: 'zaowu_connector_sync',
    description: '执行企业数据连接器同步（飞书 Bitable/钉钉/企业微信/OpenAPI/本地 CSV/SQLite）。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        connectorType: { type: 'string', description: 'feishu|dingtalk|wecom|openapi|csv|sqlite|mock_ad_lab' },
        config: { type: 'object' }, params: { type: 'object' }, dataDir: { type: 'string' },
      },
      required: ['connectorType'],
    },
  },
  {
    name: 'zaowu_analyze_csv',
    description: '对本地 CSV 文件执行全表真聚合统计（总行数、均值、中位数、Top-N、数值分布）。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { csvPath: { type: 'string' }, focusMetric: { type: 'string' } },
      required: ['csvPath'],
    },
  },
  {
    name: 'zaowu_breakdown_video_url',
    description: '对爆款视频 URL 或本地视频路径执行拉片拆镜分析。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { url: { type: 'string' }, outDir: { type: 'string' }, maxShots: { type: 'integer', minimum: 1, maximum: 30 } },
      required: ['url'],
    },
  },
  {
    name: 'zaowu_ad_metrics_pull',
    description: '从投放平台连接器或本地指标表拉取 CTR/ROI/完播率等投放回流指标。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { platform: { type: 'string' }, campaignId: { type: 'string' }, dateRange: { type: 'string' }, dataDir: { type: 'string' } },
    },
  },
  {
    name: 'zaowu_brand_memory_query',
    description: '检索跨项目组织品牌记忆库（风格禁忌、胜出钩子、视觉 DNA、审校偏好）。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { brand: { type: 'string' }, category: { type: 'string' }, keyword: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 100 }, dataDir: { type: 'string' } },
    },
  },
  {
    name: 'zaowu_brand_memory_write',
    description: '写入或更新一条组织品牌记忆到持久化记忆库。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'string' }, brand: { type: 'string' }, category: { type: 'string' },
        content: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } },
        source: { type: 'string' }, dataDir: { type: 'string' },
      },
      required: ['brand', 'content'],
    },
  },

  // === Design Studio（6） ===
  {
    name: 'zaowu_design_extract_tokens',
    description: '从 DESIGN.md、URL 或样式文件中提取设计 Token（色彩、字体、间距、圆角）。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { source: { type: 'string' }, designMdPath: { type: 'string' }, brand: { type: 'string' } },
    },
  },
  {
    name: 'zaowu_design_create_artifact',
    description: '创建可交互设计产物（营销页、Deck 演示稿、视觉规范页等）并写入 design_artifacts。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        title: { type: 'string' }, kind: { type: 'string', description: 'landing|deck|poster|spec|prototype' },
        tokens: { type: 'object' }, prompt: { type: 'string' }, html: { type: 'string' },
        projectId: { type: 'string' }, outDir: { type: 'string' }, dataDir: { type: 'string' },
      },
      required: ['title'],
    },
  },
  {
    name: 'zaowu_design_patch_element',
    description: '按选择器或元素 ID 增量修改指定设计产物的局部内容或样式。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { artifactId: { type: 'string' }, selector: { type: 'string' }, patch: { type: 'object' }, dataDir: { type: 'string' } },
      required: ['artifactId', 'patch'],
    },
  },
  {
    name: 'zaowu_design_tweaks_apply',
    description: '向设计产物应用变量调节预设（Tweaks：配色主题、字号比例、圆角密度等）。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { artifactId: { type: 'string' }, tweaks: { type: 'object' }, dataDir: { type: 'string' } },
      required: ['artifactId', 'tweaks'],
    },
  },
  {
    name: 'zaowu_design_self_review',
    description: '对设计产物执行五维评审（视觉层级、品牌一致性、可读性、构图均衡、交互完整度）。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { artifactId: { type: 'string' }, html: { type: 'string' }, dataDir: { type: 'string' } },
    },
  },
  {
    name: 'zaowu_design_export_handoff',
    description: '导出设计交接包（DESIGN.md Token + CSS 变量 + 结构说明 + HTML 产物）。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { artifactId: { type: 'string' }, outDir: { type: 'string' }, dataDir: { type: 'string' } },
      required: ['artifactId'],
    },
  },

  // === 视频与媒体（7） ===
  {
    name: 'zaowu_generate_image',
    description: '调用造物统一媒体网关生成单张图片（支持参考图与档位路由）。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        prompt: { type: 'string' }, tier: { type: 'string', enum: ['draft', 'standard', 'hero'] },
        aspectRatio: { type: 'string' }, refImages: { type: 'array', items: { type: 'string' } }, outDir: { type: 'string' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'zaowu_generate_video',
    description: '调用造物统一媒体网关生成视频镜头（支持 Ref2V、首尾帧、原生音频与三档路由）。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        prompt: { type: 'string' }, tier: { type: 'string', enum: ['draft', 'standard', 'hero'] },
        durationSec: { type: 'number' }, aspectRatio: { type: 'string' },
        firstFrame: { type: 'string' }, lastFrame: { type: 'string' },
        refImages: { type: 'array', items: { type: 'string' } }, nativeAudio: { type: 'boolean' }, outDir: { type: 'string' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'zaowu_compose_incremental',
    description: '调用增量秒级合片引擎，仅重编码变更分段并用 concat -c copy 拼接成片。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { outDir: { type: 'string' }, shots: { type: 'array', items: { type: 'object' } }, aspectRatio: { type: 'string' }, bgmPath: { type: 'string' }, ducking: { type: 'boolean' } },
      required: ['outDir', 'shots'],
    },
  },
  {
    name: 'zaowu_vlm_qa_check',
    description: '对成片或单镜执行 FFmpeg 抽帧/黑帧/静音与可选 VLM 多模态质检评分。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { videoPath: { type: 'string' }, prompt: { type: 'string' }, threshold: { type: 'number' }, outDir: { type: 'string' } },
      required: ['videoPath'],
    },
  },
  {
    name: 'zaowu_export_jianying',
    description: '导出剪映专业版草稿目录（draft_content.json + draft_meta_info.json）。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { outDir: { type: 'string' }, projectName: { type: 'string' }, timeline: { type: 'object' } },
      required: ['outDir'],
    },
  },
  {
    name: 'zaowu_export_fcpxml',
    description: '导出 Final Cut Pro / Premiere 兼容的 FCPXML 1.9 时间线文件。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { outDir: { type: 'string' }, projectName: { type: 'string' }, timeline: { type: 'object' } },
      required: ['outDir'],
    },
  },
  {
    name: 'zaowu_stage3d_render_asset',
    description: '渲染通用 3D GLB/GLTF 资产或预设场景关键帧（支持三点布光与相机运镜）。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { modelPath: { type: 'string' }, preset: { type: 'string' }, lighting: { type: 'string' }, outDir: { type: 'string' }, width: { type: 'integer' }, height: { type: 'integer' } },
    },
  },

  // === 画布、项目、交付与专家协作（8） ===
  {
    name: 'zaowu_canvas_list',
    description: '列出指定工作区的无限画布项目与节点摘要。',
    inputSchema: { type: 'object', additionalProperties: false, properties: { projectId: { type: 'string' }, dataDir: { type: 'string' } } },
  },
  {
    name: 'zaowu_canvas_add_node',
    description: '向指定画布项目添加新节点。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { projectId: { type: 'string' }, node: { type: 'object' }, dataDir: { type: 'string' } },
      required: ['projectId', 'node'],
    },
  },
  {
    name: 'zaowu_canvas_connect',
    description: '在指定画布项目中连接两个节点。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { projectId: { type: 'string' }, fromNodeId: { type: 'string' }, toNodeId: { type: 'string' }, port: { type: 'string' }, dataDir: { type: 'string' } },
      required: ['projectId', 'fromNodeId', 'toNodeId'],
    },
  },
  {
    name: 'zaowu_canvas_run',
    description: '触发指定画布项目或子图执行。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { projectId: { type: 'string' }, nodeIds: { type: 'array', items: { type: 'string' } }, outDir: { type: 'string' }, dataDir: { type: 'string' } },
      required: ['projectId'],
    },
  },
  {
    name: 'zaowu_character_bible_upsert',
    description: '新增或更新角色设定圣经条目（含角色名、外貌锚点与参考图路径）。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'string' }, projectId: { type: 'string' }, name: { type: 'string' },
        description: { type: 'string' }, referenceImage: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } },
        dataDir: { type: 'string' },
      },
      required: ['name'],
    },
  },
  {
    name: 'zaowu_delivery_export_signed',
    description: '导出带 SHA-256 校验清单与签名信息的完整项目交付包。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { outDir: { type: 'string' }, projectId: { type: 'string' }, runId: { type: 'string' }, rowId: { type: 'string' }, signer: { type: 'string' } },
      required: ['outDir'],
    },
  },
  {
    name: 'zaowu_cost_ledger_summary',
    description: '汇总项目或全局真实调用成本账本（token / 图片 / 视频 / 音频计数与预算熔断状态）。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { projectId: { type: 'string' }, dataDir: { type: 'string' }, budgetUsd: { type: 'number' } },
    },
  },
  {
    name: 'zaowu_expert_crew_proposals',
    description: '调度 5 大专家角色（创意总监/数据分析师/设计专家/制片专家/质检合规）并行生成 Gate1 多方案对比提案。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { brief: { type: 'string' }, context: { type: 'object' }, variantCount: { type: 'integer', minimum: 2, maximum: 4 } },
      required: ['brief'],
    },
  },
];

// 并入单一真理源 shared/unified-tool-catalog.cjs 的 17 个新统一工具（去重保护）
{
  const existingToolNames = new Set(TOOLS.map((t) => t.name));
  for (const unifiedSchema of unifiedCatalog.toMcpToolSchemas()) {
    if (!existingToolNames.has(unifiedSchema.name)) {
      TOOLS.push(unifiedSchema);
      existingToolNames.add(unifiedSchema.name);
    }
  }
}

let sharedUnifiedCommandBus = null;
function setUnifiedCommandBus(bus) {
  sharedUnifiedCommandBus = bus && typeof bus.dispatch === 'function' ? bus : null;
}

function createUnifiedRuntime(dataDir = '') {
  const baseDir = getDefaultDataDir(dataDir);
  const busMod = tryRequire('electron/services/command-bus.cjs');
  const handlersMod = tryRequire('electron/services/command-handlers.cjs');
  const dsMod = tryRequire('electron/services/design-studio-service.cjs');
  const handoffMod = tryRequire('electron/services/external-handoff-service.cjs');
  const skillMod = tryRequire('electron/services/skill-registry.cjs');
  const previsMod = tryRequire('electron/services/director-previs-service.cjs');

  if (!busMod || !handlersMod || typeof handlersMod.createCommandHandlers !== 'function') {
    return null;
  }

  const designStudioService = dsMod && typeof dsMod.createDesignStudioService === 'function'
    ? dsMod.createDesignStudioService({ baseDir: path.join(baseDir, 'design-studio') })
    : null;
  const externalHandoffService = handoffMod && typeof handoffMod.createExternalHandoffService === 'function'
    ? handoffMod.createExternalHandoffService({
      baseDir: path.join(baseDir, 'handoffs'),
      assetsDir: path.join(baseDir, 'handoffs', '_assets'),
    })
    : null;
  const skillRegistry = skillMod && typeof skillMod.createSkillRegistry === 'function'
    ? skillMod.createSkillRegistry({ skillsDir: path.join(ROOT, 'skills') })
    : null;
  const directorPrevisService = previsMod && typeof previsMod.createDirectorPrevisService === 'function'
    ? previsMod.createDirectorPrevisService({ baseDir: path.join(baseDir, 'director-previs') })
    : null;

  const handlers = handlersMod.createCommandHandlers({
    defaultDataDir: baseDir,
    designStudioService,
    externalHandoffService,
    skillRegistry,
    directorPrevisService,
  });
  const commandBus = busMod.createCommandBus({ handlers });

  return {
    commandBus,
    dispose: async () => {
      try { await externalHandoffService?.dispose?.(); } catch { /* ignore */ }
    },
  };
}

function execCli(args) {
  const r = spawnSync(process.execPath, [CLI, ...args, '--json'], {
    encoding: 'utf8',
    timeout: 900000,
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env },
  });
  const lines = String(r.stdout || '').trim().split(/\r?\n/).filter(Boolean);
  const last = lines[lines.length - 1] || '';
  try {
    const parsed = JSON.parse(last);
    return { ...parsed, _exitCode: r.status };
  } catch {
    return {
      ok: false,
      code: 'CLI_BAD_OUTPUT',
      error: `CLI 输出无法解析（exit=${r.status}）`,
      stdout: String(r.stdout || '').slice(-1200),
      stderr: String(r.stderr || '').slice(-1200),
      _exitCode: r.status,
    };
  }
}

function badRequest(code, message) { return { ok: false, code, error: message }; }

function serviceUnavailable(name, detail = '') {
  return { ok: false, code: 'SERVICE_UNAVAILABLE', error: `依赖服务 ${name} 当前尚未就绪${detail ? `：${detail}` : ''}` };
}

function complianceArgs(a) {
  const argv = [];
  if (a.complianceMode !== undefined && a.complianceMode !== null && a.complianceMode !== '') {
    const mode = String(a.complianceMode).trim().toLowerCase();
    if (!['strict', 'warn', 'off'].includes(mode)) return { ok: false, error: 'complianceMode 只能是 strict / warn / off' };
    argv.push('--compliance-mode', mode);
  }
  if (a.complianceDict) argv.push('--compliance-dict', String(a.complianceDict));
  return { ok: true, argv };
}

async function callTool(name, args = {}, options = {}) {
  const a = args && typeof args === 'object' ? args : {};

  // === 0. 统一 Headless 工具目录（单一执行引擎：CommandBus + CommandHandlers） ===
  if (unifiedCatalog.getUnifiedTool(name)) {
    const injectedBus = options?.commandBus || sharedUnifiedCommandBus || null;
    if (injectedBus) {
      return unifiedCatalog.dispatchUnifiedTool(name, a, {
        commandBus: injectedBus,
        context: { source: options?.source || 'mcp' },
      });
    }
    const runtime = createUnifiedRuntime(a.dataDir || '');
    if (!runtime) return serviceUnavailable('command-bus/command-handlers');
    try {
      return await unifiedCatalog.dispatchUnifiedTool(name, a, {
        commandBus: runtime.commandBus,
        context: { source: options?.source || 'mcp' },
      });
    } finally {
      await runtime.dispose();
    }
  }

  // === 1. 既有 10 工具（完整保留原有行为） ===
  if (name === 'zaowu_list_scenes_sops') {
    const scenes = execCli(['scenes']); const sops = execCli(['sops']);
    return { ok: scenes.ok && sops.ok, scenes: scenes.scenes || [], dynamicSceneIds: scenes.dynamicSceneIds || [], sops: sops.sops || [] };
  }
  if (name === 'zaowu_compliance_check') {
    const mode = String(a.mode || 'warn').trim().toLowerCase();
    if (!['strict', 'warn', 'off'].includes(mode)) return badRequest('BAD_COMPLIANCE_MODE', 'mode 只能是 strict / warn / off');
    const argv = ['compliance-check', '--compliance-mode', mode];
    if (a.dictPath) argv.push('--compliance-dict', String(a.dictPath));
    const outDir = String(a.outDir || '').trim();
    const rowId = String(a.rowId || '').trim();
    const writeRowFile = (rowObj) => {
      const scopeDir = outDir ? path.join(outDir, '.mcp-check') : path.join(os.tmpdir(), 'zaowu-mcp-compliance');
      fs.mkdirSync(scopeDir, { recursive: true });
      const rowFile = path.join(scopeDir, `row-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.json`);
      fs.writeFileSync(rowFile, JSON.stringify(rowObj, null, 2), 'utf8');
      return rowFile;
    };
    if (a.row && typeof a.row === 'object' && !Array.isArray(a.row)) {
      if (!String(a.row.scene || '').trim()) return badRequest('SCOPE_INVALID', 'row.scene 必填（明确场景）');
      const rowFile = writeRowFile(a.row);
      argv.push('--row', '@' + rowFile);
      const res = execCli(argv);
      return { ...res, scope: { rowFile } };
    }
    if (outDir) {
      argv.push('--out', outDir);
      if (rowId) argv.push('--row', rowId);
      return execCli(argv);
    }
    if (a.scene) {
      const row = { id: 'precheck', scene: String(a.scene), ...(a.inputs && typeof a.inputs === 'object' && !Array.isArray(a.inputs) ? a.inputs : {}) };
      const rowFile = writeRowFile(row);
      argv.push('--row', '@' + rowFile);
      const res = execCli(argv);
      return { ...res, scope: { rowFile } };
    }
    return badRequest('SCOPE_REQUIRED', '必须提供 outDir（可配 rowId）、row 对象，或 scene + inputs 之一');
  }
  if (name === 'zaowu_run_job') {
    const outDir = String(a.outDir || '').trim();
    if (!outDir) return badRequest('SCOPE_REQUIRED', '必须提供 outDir（明确输出范围）');
    const hasCsv = typeof a.csvPath === 'string' && a.csvPath.trim().length > 0;
    const hasRow = a.row && typeof a.row === 'object' && !Array.isArray(a.row);
    if (hasCsv && hasRow) return badRequest('SCOPE_AMBIGUOUS', 'csvPath 与 row 只能二选一，拒绝模糊范围');
    if (!hasCsv && !hasRow) return badRequest('SCOPE_REQUIRED', '必须明确作用域：提供 csvPath（批量）或 row（单条），不支持空范围全量运行');
    const ca = complianceArgs(a); if (!ca.ok) return badRequest('BAD_COMPLIANCE_MODE', ca.error);
    const ff = typeof a.ffmpegDir === 'string' && a.ffmpegDir ? ['--ffmpeg-dir', a.ffmpegDir] : [];
    if (hasCsv) {
      const argv = ['batch', '--csv', a.csvPath, '--out', outDir, ...ca.argv, ...ff]; if (a.resume) argv.push('--resume');
      return execCli(argv);
    }
    const scene = String(a.row.scene || '').trim();
    if (!scene) return badRequest('SCOPE_INVALID', 'row.scene 必填（明确场景）');
    const scopeDir = path.join(outDir, '.mcp'); fs.mkdirSync(scopeDir, { recursive: true });
    const rowFile = path.join(scopeDir, `row-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.json`);
    fs.writeFileSync(rowFile, JSON.stringify(a.row, null, 2), 'utf8');
    const res = execCli(['compose', '--out', outDir, '--row', '@' + rowFile, ...ca.argv, ...ff]);
    res.scope = { outDir, rowFile };
    return res;
  }
  if (name === 'zaowu_status_fingerprints') {
    const outDir = String(a.outDir || '').trim(); if (!outDir) return badRequest('SCOPE_REQUIRED', '必须提供 outDir');
    const argv = ['status', '--out', outDir]; if (a.rowId) argv.push('--row', String(a.rowId));
    return execCli(argv);
  }
  if (name === 'zaowu_redo_shot') {
    const outDir = String(a.outDir || '').trim(); const rowId = String(a.rowId || '').trim(); const shotNo = Number(a.shotNo);
    const reason = String(a.reason || '').trim(); const expected = String(a.expectedSha256 || '').trim();
    if (!outDir || !rowId || !Number.isInteger(shotNo) || shotNo < 1 || shotNo > 6) return badRequest('SCOPE_REQUIRED', '必须明确 outDir、rowId 与 1-6 的 shotNo');
    if (!reason) return badRequest('REASON_REQUIRED', '必须提供非空 reason（驳回理由写入审校账本）');
    if (!/^[a-f0-9]{64}$/i.test(expected)) return badRequest('LOCK_REQUIRED', '必须提供 64 位 expectedSha256 乐观锁（来自 zaowu_status_fingerprints 的 videoSha256）');
    const ca = complianceArgs(a); if (!ca.ok) return badRequest('BAD_COMPLIANCE_MODE', ca.error);
    const argv = ['redo', '--out', outDir, '--row', rowId, '--shot', String(shotNo), '--reason', reason, '--if-sha', expected, ...ca.argv];
    if (a.line !== undefined && a.line !== null) argv.push('--line', String(a.line));
    if (a.speakerId === 'a' || a.speakerId === 'b') argv.push('--speaker', a.speakerId);
    if (a.ffmpegDir) argv.push('--ffmpeg-dir', String(a.ffmpegDir));
    return execCli(argv);
  }
  if (name === 'zaowu_export_pack') {
    const outDir = String(a.outDir || '').trim(); if (!outDir) return badRequest('SCOPE_REQUIRED', '必须提供 outDir');
    const argv = ['export', '--out', outDir]; if (a.rowId) argv.push('--row', String(a.rowId)); if (a.ffmpegDir) argv.push('--ffmpeg-dir', String(a.ffmpegDir));
    return execCli(argv);
  }
  if (name === 'zaowu_comfyui_run') {
    const outDir = String(a.outDir || '').trim(); const url = String(a.url || '').trim();
    if (!outDir || !url || !Array.isArray(a.shots) || !a.shots.length) return badRequest('SCOPE_REQUIRED', '必须提供 outDir、url 与 shots 数组（如 [1,2,3]）');
    const argv = ['comfy-run', '--out', outDir, '--url', url, '--shots', a.shots.join(','), '--resume'];
    if (a.scene) argv.push('--scene', String(a.scene));
    return execCli(argv);
  }
  if (name === 'zaowu_ab_generate') {
    const outDir = String(a.outDir || '').trim(); const url = String(a.url || '').trim(); const shotNo = Number(a.shotNo);
    if (!outDir || !url || !Number.isInteger(shotNo) || shotNo < 1 || shotNo > 6) return badRequest('SCOPE_REQUIRED', '必须提供 outDir、url 与 1-6 的 shotNo');
    const argv = ['ab-generate', '--out', outDir, '--url', url, '--shot', String(shotNo), '--versions', String(Number(a.versions) || 2)];
    if (a.scene) argv.push('--scene', String(a.scene));
    if (a.brand) argv.push('--brand', String(a.brand));
    if (a.title) argv.push('--title', String(a.title));
    if (a.force) argv.push('--force');
    if (Number.isFinite(Number(a.seedBase)) && Number(a.seedBase) > 0) argv.push('--seed-base', String(Math.floor(Number(a.seedBase))));
    return execCli(argv);
  }
  if (name === 'zaowu_ab_select') {
    const outDir = String(a.outDir || '').trim(); const rowId = String(a.rowId || '').trim(); const shotNo = Number(a.shotNo);
    const version = String(a.version || '').trim(); const reason = String(a.reason || '').trim(); const expected = String(a.expectedSha256 || '').trim();
    if (!outDir || !rowId || !Number.isInteger(shotNo) || shotNo < 1 || shotNo > 6 || !version) return badRequest('SCOPE_REQUIRED', '必须明确 outDir、rowId、shotNo（1-6）与 version');
    if (!reason) return badRequest('REASON_REQUIRED', '必须提供非空 reason（选择并回灌理由写入审校账本）');
    if (!/^[a-f0-9]{64}$/i.test(expected)) return badRequest('LOCK_REQUIRED', '必须提供 64 位 expectedSha256 乐观锁（来自 zaowu_status_fingerprints 的 videoSha256）');
    const ca = complianceArgs(a); if (!ca.ok) return badRequest('BAD_COMPLIANCE_MODE', ca.error);
    const argv = ['ab-select', '--out', outDir, '--shot', String(shotNo), '--version', version, '--apply', '--row', rowId, '--reason', reason, '--if-sha', expected, ...ca.argv];
    if (a.ffmpegDir) argv.push('--ffmpeg-dir', String(a.ffmpegDir));
    return execCli(argv);
  }
  if (name === 'zaowu_ab_undo') {
    const outDir = String(a.outDir || '').trim(); const rowId = String(a.rowId || '').trim(); const shotNo = Number(a.shotNo);
    const reason = String(a.reason || '').trim(); const expected = String(a.expectedSha256 || '').trim();
    if (!outDir || !rowId || !Number.isInteger(shotNo) || shotNo < 1 || shotNo > 6) return badRequest('SCOPE_REQUIRED', '必须明确 outDir、rowId 与 shotNo（1-6）');
    if (!reason) return badRequest('REASON_REQUIRED', '必须提供非空 reason（撤销并回退理由写入审校账本）');
    if (!/^[a-f0-9]{64}$/i.test(expected)) return badRequest('LOCK_REQUIRED', '必须提供 64 位 expectedSha256 乐观锁（来自 zaowu_status_fingerprints 的 videoSha256）');
    const ca = complianceArgs(a); if (!ca.ok) return badRequest('BAD_COMPLIANCE_MODE', ca.error);
    const argv = ['ab-undo', '--out', outDir, '--shot', String(shotNo), '--apply', '--row', rowId, '--reason', reason, '--if-sha', expected, ...ca.argv];
    if (a.ffmpegDir) argv.push('--ffmpeg-dir', String(a.ffmpegDir));
    return execCli(argv);
  }

  // === 2. SOP 编排与校验 ===
  if (name === 'zaowu_sop_list') {
    const sops = listAllSops();
    return { ok: true, count: sops.length, sops };
  }
  if (name === 'zaowu_sop_inspect') {
    const found = loadWorkflowFileByIdOrPath(a.filePath || a.sopId);
    if (!found) return badRequest('SOP_NOT_FOUND', `未找到 SOP：${a.filePath || a.sopId || ''}`);
    return { ok: true, filePath: found.filePath, sop: found.sop };
  }
  if (name === 'zaowu_sop_validate') {
    const sopSchema = tryRequire('shared/sop-schema.cjs');
    let sop = a.sop || null;
    let filePath = '';
    if (!sop) {
      const found = loadWorkflowFileByIdOrPath(a.filePath || a.sopId);
      if (!found) return badRequest('SOP_NOT_FOUND', '请提供有效的 sopId、filePath 或 sop 对象');
      sop = found.sop;
      filePath = found.filePath;
    }
    const issues = [];
    if (sopSchema && typeof sopSchema.validateSop === 'function') {
      const res = sopSchema.validateSop(sop);
      if (Array.isArray(res)) issues.push(...res);
      else if (res && Array.isArray(res.errors)) issues.push(...res.errors);
      else if (res && Array.isArray(res.issues)) issues.push(...res.issues);
    }
    let dataflow = null;
    if (sopSchema && typeof sopSchema.validateSopDataflow === 'function') {
      dataflow = sopSchema.validateSopDataflow(sop);
      if (dataflow && Array.isArray(dataflow.issues)) issues.push(...dataflow.issues);
    }
    const basicOk = Array.isArray(sop.nodes) && sop.nodes.length > 0;
    if (!basicOk) issues.push({ level: 'error', message: 'SOP 缺少有效 nodes 数组' });
    const hasError = issues.some((it) => (typeof it === 'string' ? true : (it?.level === 'error' || it?.severity === 'error')));
    return { ok: !hasError, valid: !hasError, sopId: sop.id || '', filePath, issues, dataflow };
  }
  if (name === 'zaowu_sop_run') {
    const found = loadWorkflowFileByIdOrPath(a.sopId);
    if (!found) return badRequest('SOP_NOT_FOUND', `未找到 SOP：${a.sopId}`);
    const store = openStore(a.dataDir);
    const runId = `run_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const record = {
      id: runId,
      runId,
      sopId: found.sop.id || a.sopId,
      sopName: found.sop.name || found.sop.title || a.sopId,
      status: 'queued',
      inputs: a.inputs || {},
      outDir: a.outDir || '',
      concurrency: Number(a.concurrency) || 2,
      startedAt: new Date().toISOString(),
    };
    if (store) {
      store.upsert('workflow_runs', record);
      store.appendAudit({ action: 'sop_run_created', target: runId, detail: { sopId: record.sopId } });
      store.close();
    }
    return { ok: true, run: record };
  }
  if (name === 'zaowu_sop_resume') {
    const store = openStore(a.dataDir);
    if (!store) return serviceUnavailable('sqlite-store');
    try {
      const existing = store.get('workflow_runs', a.runId);
      if (!existing) return badRequest('RUN_NOT_FOUND', `未找到运行记录：${a.runId}`);
      const checkpoints = store.list('workflow_checkpoints', { scopeKey: a.runId });
      const runner = tryRequire('electron/services/workflow-runner.cjs');
      if (runner && typeof runner.resumeRun === 'function') {
        const resumed = await runner.resumeRun(a.runId, { outDir: a.outDir || existing.outDir });
        return { ok: true, runId: a.runId, checkpointsCount: checkpoints.length, resumed };
      }
      const updated = store.upsert('workflow_runs', { ...existing, status: 'resuming', resumedAt: new Date().toISOString() });
      return { ok: true, run: updated, checkpointsCount: checkpoints.length };
    } finally { store.close(); }
  }
  if (name === 'zaowu_sop_patch') {
    const found = loadWorkflowFileByIdOrPath(a.filePath || a.sopId);
    if (!found) return badRequest('SOP_NOT_FOUND', '未找到目标 SOP');
    const sop = JSON.parse(JSON.stringify(found.sop));
    const idx = (sop.nodes || []).findIndex((n) => n.id === a.nodeId);
    if (idx < 0) return badRequest('NODE_NOT_FOUND', `SOP 中不存在节点：${a.nodeId}`);
    sop.nodes[idx] = { ...sop.nodes[idx], ...a.patch };
    const savePath = a.saveAsPath ? path.resolve(String(a.saveAsPath)) : '';
    if (savePath) {
      fs.mkdirSync(path.dirname(savePath), { recursive: true });
      fs.writeFileSync(savePath, JSON.stringify(sop, null, 2) + '\n', 'utf8');
    }
    return { ok: true, sopId: sop.id || '', nodeId: a.nodeId, patchedNode: sop.nodes[idx], savedTo: savePath };
  }
  if (name === 'zaowu_sop_fork') {
    const found = loadWorkflowFileByIdOrPath(a.sopId);
    if (!found) return badRequest('SOP_NOT_FOUND', `未找到源 SOP：${a.sopId}`);
    const forked = {
      ...JSON.parse(JSON.stringify(found.sop)),
      id: String(a.newId).trim(),
      name: String(a.newName || `${found.sop.name || found.sop.id}（副本）`).trim(),
      forkedFrom: found.sop.id || a.sopId,
      forkedAt: new Date().toISOString(),
    };
    const outPath = a.outPath ? path.resolve(String(a.outPath)) : '';
    if (outPath) {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, JSON.stringify(forked, null, 2) + '\n', 'utf8');
    }
    return { ok: true, forked, savedTo: outPath };
  }
  if (name === 'zaowu_sop_review_approve' || name === 'zaowu_sop_review_reject') {
    const store = openStore(a.dataDir);
    if (!store) return serviceUnavailable('sqlite-store');
    try {
      const decision = name === 'zaowu_sop_review_approve' ? 'approve' : 'reject';
      if (decision === 'reject' && !String(a.reason || '').trim()) {
        return badRequest('REASON_REQUIRED', '驳回操作必须提供具体理由 reason');
      }
      const existing = store.get('workflow_runs', a.runId) || { id: a.runId, runId: a.runId, status: 'waiting_review' };
      const nextStatus = decision === 'approve' ? 'approved' : 'rejected';
      const reviewEntry = {
        decision,
        gateId: a.gateId || 'gate_default',
        targetNodeId: a.targetNodeId || '',
        reviewer: a.reviewer || 'human',
        note: a.reason || a.note || '',
        at: new Date().toISOString(),
      };
      const updated = store.upsert('workflow_runs', {
        ...existing,
        status: nextStatus,
        lastReview: reviewEntry,
        reviewLog: [...(Array.isArray(existing.reviewLog) ? existing.reviewLog : []), reviewEntry],
      });
      store.appendAudit({ action: `sop_review_${decision}`, target: a.runId, actor: reviewEntry.reviewer, detail: reviewEntry });
      return { ok: true, decision, run: updated, reviewEntry };
    } finally { store.close(); }
  }

  // === 3. 企业数据连接器与拉片 ===
  if (name === 'zaowu_connector_sync') {
    const hub = tryRequire('electron/services/connector-hub.cjs');
    if (hub && typeof hub.syncConnector === 'function') {
      const res = await hub.syncConnector({ type: a.connectorType, config: a.config || {}, params: a.params || {} });
      return { ok: res?.ok !== false, ...res };
    }
    return serviceUnavailable('connector-hub', '缺少 syncConnector 导出');
  }
  if (name === 'zaowu_analyze_csv') {
    const csvPath = path.resolve(String(a.csvPath || ''));
    if (!fs.existsSync(csvPath)) return badRequest('FILE_NOT_FOUND', `CSV 文件不存在：${csvPath}`);
    const fallbackMod = tryRequire('electron/services/local-text-fallback.cjs');
    if (fallbackMod && typeof fallbackMod.analyzeCsvTable === 'function') {
      return { ok: true, ...(await fallbackMod.analyzeCsvTable(csvPath, { focusMetric: a.focusMetric })) };
    }
    return analyzeCsvFileFallback(csvPath);
  }
  if (name === 'zaowu_breakdown_video_url') {
    const hub = tryRequire('electron/services/connector-hub.cjs');
    if (hub && typeof hub.breakdownVideoUrl === 'function') {
      const res = await hub.breakdownVideoUrl({ url: a.url, outDir: a.outDir || '', maxShots: a.maxShots || 12 });
      return { ok: res?.ok !== false, ...res };
    }
    return serviceUnavailable('connector-hub', '缺少 breakdownVideoUrl 导出');
  }
  if (name === 'zaowu_ad_metrics_pull') {
    const hub = tryRequire('electron/services/connector-hub.cjs');
    if (hub && typeof hub.pullAdMetrics === 'function') {
      const res = await hub.pullAdMetrics({ platform: a.platform || 'mock_ad_lab', campaignId: a.campaignId || '', dateRange: a.dateRange || '' });
      return { ok: res?.ok !== false, ...res };
    }
    const store = openStore(a.dataDir);
    if (!store) return serviceUnavailable('sqlite-store');
    try {
      const rows = store.list('ad_metrics', { scopeKey: a.platform || undefined, limit: 100 });
      return { ok: true, source: 'sqlite-store', metrics: rows };
    } finally { store.close(); }
  }
  if (name === 'zaowu_brand_memory_query') {
    const memMod = tryRequire('electron/services/brand-memory-store.cjs');
    if (memMod && typeof memMod.queryBrandMemory === 'function') {
      const res = await memMod.queryBrandMemory({ brand: a.brand, category: a.category, keyword: a.keyword, limit: a.limit || 20, dataDir: a.dataDir });
      return { ok: true, ...(Array.isArray(res) ? { items: res } : res) };
    }
    const store = openStore(a.dataDir);
    if (!store) return serviceUnavailable('sqlite-store');
    try {
      let items = store.list('brand_memories', { scopeKey: a.brand || undefined, kind: a.category || undefined, limit: 200 });
      if (a.keyword) {
        const kw = String(a.keyword).toLowerCase();
        items = items.filter((it) => JSON.stringify(it).toLowerCase().includes(kw));
      }
      return { ok: true, items: items.slice(0, Number(a.limit) || 20) };
    } finally { store.close(); }
  }
  if (name === 'zaowu_brand_memory_write') {
    const memMod = tryRequire('electron/services/brand-memory-store.cjs');
    if (memMod && typeof memMod.writeBrandMemory === 'function') {
      const res = await memMod.writeBrandMemory({ ...a, dataDir: a.dataDir });
      return { ok: true, entry: res };
    }
    const store = openStore(a.dataDir);
    if (!store) return serviceUnavailable('sqlite-store');
    try {
      const entry = store.upsert('brand_memories', {
        id: a.id || `bm_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
        scopeKey: a.brand,
        brand: a.brand,
        kind: a.category || 'general',
        category: a.category || 'general',
        content: a.content,
        tags: Array.isArray(a.tags) ? a.tags : [],
        source: a.source || 'mcp',
      });
      return { ok: true, entry };
    } finally { store.close(); }
  }

  // === 4. Design Studio ===
  const getDesignService = (dataDir = '') => {
    const ds = tryRequire('electron/services/design-studio-service.cjs');
    if (ds && typeof ds.createDesignStudioService === 'function') {
      return ds.createDesignStudioService({ baseDir: path.join(getDefaultDataDir(dataDir), 'design-studio') });
    }
    return null;
  };
  if (name === 'zaowu_design_extract_tokens') {
    const svc = getDesignService(a.dataDir);
    if (svc && typeof svc.extractTokens === 'function') {
      const res = await svc.extractTokens(a);
      return { ok: res?.ok !== false, ...res };
    }
    return serviceUnavailable('design-studio-service', '缺少 extractTokens 导出');
  }
  if (name === 'zaowu_design_create_artifact') {
    const svc = getDesignService(a.dataDir);
    if (svc && typeof svc.createArtifact === 'function') {
      const res = await svc.createArtifact({
        title: a.title,
        templateId: a.kind || a.templateId || 'landing',
        brief: a.prompt || a.brief || '',
        designSystemId: a.designSystemId,
        tokens: a.tokens,
        html: a.html,
      });
      return { ok: res?.ok !== false, ...res };
    }
    const store = openStore(a.dataDir);
    if (!store) return serviceUnavailable('design-studio-service');
    try {
      const art = store.upsert('design_artifacts', {
        projectId: a.projectId || '',
        kind: a.kind || 'landing',
        title: a.title,
        prompt: a.prompt || '',
        tokens: a.tokens || {},
        html: a.html || '',
        status: 'draft',
      });
      return { ok: true, artifact: art };
    } finally { store.close(); }
  }
  if (name === 'zaowu_design_patch_element') {
    const svc = getDesignService(a.dataDir);
    if (svc && typeof svc.patchElement === 'function') {
      const res = await svc.patchElement({ artifactId: a.artifactId, selector: a.selector, ...(a.patch || {}) });
      return { ok: res?.ok !== false, ...res };
    }
    const store = openStore(a.dataDir);
    if (!store) return serviceUnavailable('design-studio-service');
    try {
      const existing = store.get('design_artifacts', a.artifactId);
      if (!existing) return badRequest('ARTIFACT_NOT_FOUND', `未找到设计产物：${a.artifactId}`);
      const patches = Array.isArray(existing.patches) ? [...existing.patches] : [];
      patches.push({ selector: a.selector || '', patch: a.patch, at: new Date().toISOString() });
      const updated = store.upsert('design_artifacts', { ...existing, patches });
      return { ok: true, artifact: updated };
    } finally { store.close(); }
  }
  if (name === 'zaowu_design_tweaks_apply') {
    const svc = getDesignService(a.dataDir);
    if (svc && typeof svc.applyTweaks === 'function') {
      const res = await svc.applyTweaks({ artifactId: a.artifactId, tweaks: a.tweaks || {} });
      return { ok: res?.ok !== false, ...res };
    }
    const store = openStore(a.dataDir);
    if (!store) return serviceUnavailable('design-studio-service');
    try {
      const existing = store.get('design_artifacts', a.artifactId);
      if (!existing) return badRequest('ARTIFACT_NOT_FOUND', `未找到设计产物：${a.artifactId}`);
      const updated = store.upsert('design_artifacts', { ...existing, tweaks: { ...(existing.tweaks || {}), ...(a.tweaks || {}) } });
      return { ok: true, artifact: updated };
    } finally { store.close(); }
  }
  if (name === 'zaowu_design_self_review') {
    const svc = getDesignService(a.dataDir);
    if (svc && typeof svc.selfReview === 'function') {
      const res = await svc.selfReview({ artifactId: a.artifactId, html: a.html });
      return { ok: res?.ok !== false, ...res };
    }
    return serviceUnavailable('design-studio-service', '缺少 selfReview 导出');
  }
  if (name === 'zaowu_design_export_handoff') {
    const svc = getDesignService(a.dataDir);
    if (svc && typeof svc.exportHandoff === 'function') {
      const res = await svc.exportHandoff({ artifactId: a.artifactId, format: a.format || 'mcp-handoff', outDir: a.outDir });
      return { ok: res?.ok !== false, ...res };
    }
    return serviceUnavailable('design-studio-service', '缺少 exportHandoff 导出');
  }

  // === 5. 视频与媒体 ===
  if (name === 'zaowu_generate_image') {
    const mediaGen = tryRequire('electron/services/media-gen.cjs');
    if (mediaGen && typeof mediaGen.generateImageWithRef === 'function') {
      const res = await mediaGen.generateImageWithRef({ prompt: a.prompt, tier: a.tier, aspectRatio: a.aspectRatio, refImages: a.refImages, outDir: a.outDir });
      return { ok: res?.ok !== false, result: res };
    }
    return serviceUnavailable('media-gen', '缺少 generateImageWithRef 导出');
  }
  if (name === 'zaowu_generate_video') {
    const mediaGen = tryRequire('electron/services/media-gen.cjs');
    const fn = mediaGen && (mediaGen.generateVideo || mediaGen.generateVideoClip);
    if (typeof fn === 'function') {
      const res = await fn(a);
      return { ok: res?.ok !== false, result: res };
    }
    return serviceUnavailable('media-gen', '缺少视频生成导出');
  }
  if (name === 'zaowu_compose_incremental') {
    const composer = tryRequire('electron/services/ffmpeg-composer.cjs');
    const fn = composer && (composer.composeIncremental || composer.composeVideo);
    if (typeof fn === 'function') {
      const res = await fn(a);
      return { ok: res?.ok !== false, result: res };
    }
    return serviceUnavailable('ffmpeg-composer', '缺少 composeIncremental/composeVideo 导出');
  }
  if (name === 'zaowu_vlm_qa_check') {
    const vlm = tryRequire('electron/services/vlm-qa-service.cjs');
    const fn = vlm && (vlm.evaluateVideoQa || vlm.inspectVideoQuality || vlm.runVlmQa);
    if (typeof fn === 'function') {
      const res = await fn(a);
      return { ok: res?.ok !== false, ...res };
    }
    return serviceUnavailable('vlm-qa-service');
  }
  if (name === 'zaowu_export_jianying') {
    const nle = tryRequire('electron/services/nle-exporter.cjs');
    const fn = nle && (nle.exportJianyingDraft || nle.exportJianYingDraft);
    if (typeof fn === 'function') {
      const res = await fn(a);
      return { ok: res?.ok !== false, ...res };
    }
    return serviceUnavailable('nle-exporter', '缺少 exportJianyingDraft 导出');
  }
  if (name === 'zaowu_export_fcpxml') {
    const nle = tryRequire('electron/services/nle-exporter.cjs');
    if (nle && typeof nle.exportFcpxml === 'function') {
      const res = await nle.exportFcpxml(a);
      return { ok: res?.ok !== false, ...res };
    }
    return serviceUnavailable('nle-exporter', '缺少 exportFcpxml 导出');
  }
  if (name === 'zaowu_stage3d_render_asset') {
    const s3d = tryRequire('electron/services/stage3d-renderer.cjs');
    const fn = s3d && (s3d.render3dAsset || s3d.renderStage3dScene);
    if (typeof fn === 'function') {
      const res = await fn(a);
      return { ok: res?.ok !== false, ...res };
    }
    return serviceUnavailable('stage3d-renderer', '缺少 render3dAsset/renderStage3dScene 导出');
  }

  // === 6. 画布、项目、交付与专家协作 ===
  if (name === 'zaowu_canvas_list') {
    const store = openStore(a.dataDir);
    if (!store) return serviceUnavailable('sqlite-store');
    try {
      const projects = a.projectId
        ? [store.get('projects', a.projectId)].filter(Boolean)
        : store.list('projects', { limit: 100 });
      return { ok: true, projects };
    } finally { store.close(); }
  }
  if (name === 'zaowu_canvas_add_node') {
    const store = openStore(a.dataDir);
    if (!store) return serviceUnavailable('sqlite-store');
    try {
      const proj = store.get('projects', a.projectId) || { id: a.projectId, name: a.projectId, nodes: [], edges: [] };
      const nodes = Array.isArray(proj.nodes) ? [...proj.nodes] : [];
      const node = { id: a.node.id || `node_${Date.now().toString(36)}`, ...a.node };
      nodes.push(node);
      store.upsert('projects', { ...proj, nodes });
      return { ok: true, projectId: a.projectId, node, nodeCount: nodes.length };
    } finally { store.close(); }
  }
  if (name === 'zaowu_canvas_connect') {
    const store = openStore(a.dataDir);
    if (!store) return serviceUnavailable('sqlite-store');
    try {
      const proj = store.get('projects', a.projectId) || { id: a.projectId, name: a.projectId, nodes: [], edges: [] };
      const edges = Array.isArray(proj.edges) ? [...proj.edges] : [];
      const edge = {
        id: `edge_${a.fromNodeId}_${a.toNodeId}_${crypto.randomBytes(2).toString('hex')}`,
        from: a.fromNodeId,
        to: a.toNodeId,
        port: a.port || 'default',
      };
      edges.push(edge);
      store.upsert('projects', { ...proj, edges });
      return { ok: true, projectId: a.projectId, edge, edgeCount: edges.length };
    } finally { store.close(); }
  }
  if (name === 'zaowu_canvas_run') {
    const store = openStore(a.dataDir);
    if (!store) return serviceUnavailable('sqlite-store');
    try {
      const proj = store.get('projects', a.projectId);
      if (!proj) return badRequest('PROJECT_NOT_FOUND', `未找到画布项目：${a.projectId}`);
      const runId = `crun_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
      const run = store.upsert('workflow_runs', {
        id: runId,
        projectId: a.projectId,
        kind: 'canvas_run',
        status: 'queued',
        nodeIds: Array.isArray(a.nodeIds) ? a.nodeIds : [],
        outDir: a.outDir || '',
      });
      return { ok: true, run };
    } finally { store.close(); }
  }
  if (name === 'zaowu_character_bible_upsert') {
    const store = openStore(a.dataDir);
    if (!store) return serviceUnavailable('sqlite-store');
    try {
      const entry = store.upsert('character_bible', {
        id: a.id || `char_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
        projectId: a.projectId || '',
        scopeKey: a.name,
        name: a.name,
        description: a.description || '',
        referenceImage: a.referenceImage || '',
        tags: Array.isArray(a.tags) ? a.tags : [],
      });
      return { ok: true, character: entry };
    } finally { store.close(); }
  }
  if (name === 'zaowu_delivery_export_signed') {
    const delivMod = tryRequire('electron/services/delivery-package.cjs');
    if (delivMod && typeof delivMod.exportDeliveryPackage === 'function') {
      const res = await delivMod.exportDeliveryPackage(a);
      return { ok: res?.ok !== false, ...res };
    }
    const outDir = path.resolve(String(a.outDir || ''));
    if (!outDir) return badRequest('SCOPE_REQUIRED', '必须提供 outDir');
    return execCli(['export', '--out', outDir, ...(a.rowId ? ['--row', String(a.rowId)] : [])]);
  }
  if (name === 'zaowu_cost_ledger_summary') {
    const costRouter = tryRequire('electron/services/cost-router.cjs');
    if (costRouter && typeof costRouter.getBudgetSummary === 'function') {
      return { ok: true, ...(await costRouter.getBudgetSummary(a)) };
    }
    const ledgerMod = tryRequire('electron/services/usage-ledger.cjs');
    if (ledgerMod && typeof ledgerMod.getUsageSummary === 'function') {
      return { ok: true, ...(await ledgerMod.getUsageSummary(getDefaultDataDir(a.dataDir))) };
    }
    return serviceUnavailable('usage-ledger/cost-router');
  }
  if (name === 'zaowu_expert_crew_proposals') {
    const crew = tryRequire('electron/services/expert-crew.cjs');
    if (!crew || typeof crew.buildGate1Proposals !== 'function') return serviceUnavailable('expert-crew');
    return crew.buildGate1Proposals({ brief: a.brief, context: a.context || {}, variantCount: a.variantCount || 3 });
  }

  return badRequest('UNKNOWN_TOOL', `未知工具：${name}`);
}

/**
 * 处理单条 JSON-RPC 2.0 消息，返回要发送的响应对象（通知消息返回 null）。
 * 可同时被 stdio server 与 zaowu-daemon Streamable HTTP /mcp 端点复用。
 */
async function handleJsonRpc(msg, options = {}) {
  if (!msg || typeof msg !== 'object') return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
  if (Array.isArray(msg)) {
    const out = [];
    for (const m of msg) {
      const r = await handleJsonRpc(m, options);
      if (r !== null) out.push(r);
    }
    return out.length > 0 ? out : null;
  }
  const { id, method, params } = msg;
  const hasId = id !== undefined && id !== null;
  if (!method) return hasId ? { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request: missing method' } } : null;
  if (method === 'notifications/initialized' || method === 'notifications/cancelled' || method.startsWith('notifications/')) {
    return null;
  }
  try {
    if (method === 'initialize') {
      const v = params && params.protocolVersion ? params.protocolVersion : '2025-06-18';
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: v,
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: 'zaowu-mcp', version: VERSION },
          instructions: '造物确定性白盒视频产线与企业级创作操作系统：提供 40+ MCP 工具，覆盖 SOP 编排校验、企业数据连接器、Design Studio、媒体与增量合成、VLM 质检、剪映/FCPXML 导出、品牌记忆库与多专家 Gate1 提案。出片前请先调用 zaowu_compliance_check 预检，strict 模式下命中违禁词将返回 COMPLIANCE_BLOCKED 并阻断写入。',
        },
      };
    }
    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
    if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
    if (method === 'tools/call') {
      const toolName = params && params.name;
      const toolArgs = (params && params.arguments) || {};
      if (!toolName) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'tools/call 缺少 name' } };
      const res = await callTool(toolName, toolArgs, options);
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(res) }], isError: res.ok !== true } };
    }
    if (method === 'resources/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          resources: [
            { uri: 'zaowu://scenes', name: '造物 6 大场景目录', description: '6 个商业场景及默认品牌/规格/台词数', mimeType: 'application/json' },
            { uri: 'zaowu://sops', name: '造物 SOP 模板目录', description: '内置 .sop.json 模板列表', mimeType: 'application/json' },
          ],
        },
      };
    }
    if (method === 'resources/read') {
      const uri = params && params.uri;
      if (uri === 'zaowu://scenes') {
        return { jsonrpc: '2.0', id, result: { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(execCli(['scenes'])) }] } };
      }
      if (uri === 'zaowu://sops') {
        return { jsonrpc: '2.0', id, result: { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(execCli(['sops'])) }] } };
      }
      return { jsonrpc: '2.0', id, error: { code: -32002, message: '未知资源：' + uri } };
    }
    return hasId ? { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } } : null;
  } catch (err) {
    log('handler error', err && err.stack ? err.stack : err);
    return hasId ? { jsonrpc: '2.0', id, error: { code: -32603, message: String(err && err.message ? err.message : err) } } : null;
  }
}

function startStdioServer() {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
        continue;
      }
      handleJsonRpc(msg).then((resp) => {
        if (resp !== null && resp !== undefined) {
          process.stdout.write(JSON.stringify(resp) + '\n');
        }
      });
    }
  });
  process.stdin.on('end', () => { /* exit naturally */ });
  log('zaowu-mcp listening on stdio', 'version=' + VERSION, 'tools=' + TOOLS.length);
}

if (require.main === module) {
  startStdioServer();
}

module.exports = {
  TOOLS,
  VERSION,
  callTool,
  handleJsonRpc,
  startStdioServer,
  createUnifiedRuntime,
  setUnifiedCommandBus,
};
