#!/usr/bin/env node
'use strict';
/**
 * 造物原生 MCP Server（标准 stdio：newline-delimited JSON-RPC 2.0）
 *   node bin/zaowu-mcp.cjs
 * 支持：initialize / ping / tools/list / tools/call / resources/list / resources/read。
 * 日志只写 stderr；stdout 仅协议 JSON。
 * 安全作用域：所有执行类工具必须给出明确范围（csvPath 或单条 row；redo 必须给 rowId + shotNo + reason + expectedSha256 乐观锁）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(__dirname, 'zaowu-cli.cjs');
const VERSION = require('../package.json').version;

function log(...args) { try { console.error('[zaowu-mcp]', ...args); } catch { /* ignore */ } }

const TOOLS = [
  {
    name: 'zaowu_list_scenes_sops',
    description: '列出造物 6 大商业场景（含动态/预览模式、默认品牌/规格）与内置 SOP 模板目录。只读。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'zaowu_compliance_check',
    description: '合规违禁词只读筛查（广告法极限词 / 医疗功效夸大词 / 金融保本承诺词，支持自定义词表 JSON）：对账本行（outDir + rowId）、单条 row 对象或 scene + inputs 输出结构化筛查报告（命中镜头、字段、原文片段、词条、类别、级别 block/warn、处置 action=auto/manual、手改指引、安全项替换建议、规则版本与校验时间戳）。仅为离线词库筛查，未命中不代表合规、不构成法律意见；需按证据手改的词条绝不提供自动替换词。不写账本、不出片。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        outDir: { type: 'string', description: '账本目录（配合 rowId 检查账本内某行；单条输出可省略 rowId）' },
        rowId: { type: 'string', description: '账本内行 id（可选）' },
        row: { type: 'object', description: '直接给出的单条行对象（至少含 scene；与 outDir/rowId 互斥优先使用）' },
        scene: { type: 'string', description: '场景 id（配 inputs 直接预检，如 ecommerce|knowledge|drama|training|article|stage3d）' },
        inputs: { type: 'object', description: '场景输入（brand/title/spec/lines/sourceText 等，配 scene 使用）' },
        mode: { type: 'string', enum: ['strict', 'warn', 'off'], description: '预检模式，默认 warn；strict 时命中 block 级词条报告 status=blocked/allowed=false' },
        dictPath: { type: 'string', description: '可选，自定义词表 JSON 路径（增删词条、按场景开关）' },
      },
    },
  },
  {
    name: 'zaowu_run_job',
    description: '运行单条或 CSV 批量出片任务（真实本机配音 + FFmpeg 1080P + 动态版式帧 + 离线验收包）。必须且只能给出明确作用域：csvPath（批量）或 row（单条）；同一输出目录按内容指纹增量复用，未变行不会重算。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        outDir: { type: 'string', description: '输出/账本目录（作用域根，必填）' },
        csvPath: { type: 'string', description: 'CSV 路径（列：id,scene,brand,title,spec,sourceText,roleA,roleB,line1..6,speaker1..6 可选）；与 row 二选一' },
        row: { type: 'object', description: '单条行对象（至少含 scene：ecommerce|knowledge|drama|training|article|stage3d 与可选 brand/title/spec/sourceText/lines 等）；与 csvPath 二选一' },
        resume: { type: 'boolean', description: '批量断点续跑（复用已完成且未变更的行，只补坏行/失败行/变更行）' },
        complianceMode: { type: 'string', enum: ['strict', 'warn', 'off'], description: '合规预检模式，默认 warn；strict 命中 block 级违禁词直接返回 COMPLIANCE_BLOCKED 与修改建议（不写污染成片；CSV 批量仅隔离违规行，其余合规行继续出片）' },
        complianceDict: { type: 'string', description: '可选，自定义词表 JSON 路径（增删词条、按场景开关）' },
        ffmpegDir: { type: 'string', description: '包含 ffmpeg/ffprobe 的目录（省略则用 ZAOWU_FFMPEG_DIR 或 PATH）' },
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
    description: '带具体理由驳回并单镜局部重跑：只重新合成该镜配音、重渲染该镜动态帧并重新导出验收包，其余 5 镜素材复用；必须提供 expectedSha256 乐观锁（来自 zaowu_status_fingerprints 的当前成片 videoSha256），不一致将拒绝执行。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        outDir: { type: 'string' }, rowId: { type: 'string' }, shotNo: { type: 'integer', minimum: 1, maximum: 6 },
        line: { type: 'string', description: '可选，新台词；省略则重做/改角色但保留原台词' },
        speakerId: { type: 'string', enum: ['a', 'b'], description: '可选，短剧该镜说话人' },
        reason: { type: 'string', description: '驳回理由（必填，非空，写入审校账本）' },
        expectedSha256: { type: 'string', description: '乐观锁：当前成片 videoSha256（必填）' },
        complianceMode: { type: 'string', enum: ['strict', 'warn', 'off'], description: '合规预检模式，默认 warn；strict 命中 block 级违禁词返回 COMPLIANCE_BLOCKED 且不改任何文件' },
        complianceDict: { type: 'string', description: '可选，自定义词表 JSON 路径' },
        ffmpegDir: { type: 'string' },
      },
      required: ['outDir', 'rowId', 'shotNo', 'reason', 'expectedSha256'],
    },
  },
  {
    name: 'zaowu_export_pack',
    description: '导出并独立校验离线验收包（checksums.txt SHA-256、review-log、SOP 快照、成片与 6 镜分镜）；返回校验明细与审校摘要。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { outDir: { type: 'string' }, rowId: { type: 'string', description: '批量输出目录中指定行；单条输出可省略' }, ffmpegDir: { type: 'string' } },
      required: ['outDir'],
    },
  },
  {
    name: 'zaowu_comfyui_run',
    description: '按镜调用标准 ComfyUI API（/prompt → /history → /view）生成镜头素材；服务中断时保留已完成镜头，重连后用 resume=true 只补失败镜头。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        outDir: { type: 'string' }, url: { type: 'string', description: 'ComfyUI 服务地址，如 http://127.0.0.1:8188' },
        shots: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 6 } }, scene: { type: 'string' }, resume: { type: 'boolean' },
      },
      required: ['outDir', 'url', 'shots'],
    },
  },
  {
    name: 'zaowu_ab_generate',
    description: '调用标准 ComfyUI API 为指定镜头生成单镜 A/B 多版本素材（默认 2 版 v1/v2），落盘到 outDir/ab/ 并更新 ab-ledger.json 与 ab-compare.html。只读外部生成，不改主片。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        outDir: { type: 'string' }, url: { type: 'string', description: 'ComfyUI 服务地址，如 http://127.0.0.1:8188' },
        shotNo: { type: 'integer', minimum: 1, maximum: 6 }, versions: { type: 'integer', minimum: 2, maximum: 4 },
        scene: { type: 'string' }, brand: { type: 'string' }, title: { type: 'string' }, force: { type: 'boolean' },
        seedBase: { type: 'integer', minimum: 0, description: '可选 seed 偏移（配合 force=true 可生成全新图案的新素材）' },
      },
      required: ['outDir', 'url', 'shotNo'],
    },
  },
  {
    name: 'zaowu_ab_select',
    description: '选择某镜 A/B 版本并把该版本素材回灌主片重合成 1080P 成片：只重渲染该镜动态帧（前景非空+字幕净空校验），其余 5 镜动态帧与 6 镜 WAV 复用，审校账本留痕并重新导出验收包。必须提供 rowId、shotNo、version、reason 与 expectedSha256 乐观锁。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        outDir: { type: 'string' }, rowId: { type: 'string' }, shotNo: { type: 'integer', minimum: 1, maximum: 6 },
        version: { type: 'string', description: 'A/B 版本标识，如 v1 / v2' },
        reason: { type: 'string', description: '选择并回灌理由（必填，写入审校账本）' },
        expectedSha256: { type: 'string', description: '乐观锁：当前成片 videoSha256（必填）' },
        complianceMode: { type: 'string', enum: ['strict', 'warn', 'off'], description: '可选，回灌前合规预检模式（默认 warn）' },
        complianceDict: { type: 'string', description: '可选，自定义词表 JSON 路径' },
        ffmpegDir: { type: 'string' },
      },
      required: ['outDir', 'rowId', 'shotNo', 'version', 'reason', 'expectedSha256'],
    },
  },
  {
    name: 'zaowu_ab_undo',
    description: '撤销某镜最近一次 A/B 选择并把撤销后的选中版本回灌主片重合成 1080P 成片（例如 v2 回退到 v1），只重渲染该镜动态帧，其余 5 镜动态帧与 6 镜 WAV 复用。必须提供 rowId、shotNo、reason 与 expectedSha256 乐观锁。',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        outDir: { type: 'string' }, rowId: { type: 'string' }, shotNo: { type: 'integer', minimum: 1, maximum: 6 },
        reason: { type: 'string', description: '撤销并回退理由（必填，写入审校账本）' },
        expectedSha256: { type: 'string', description: '乐观锁：当前成片 videoSha256（必填）' },
        complianceMode: { type: 'string', enum: ['strict', 'warn', 'off'], description: '可选，回退前合规预检模式（默认 warn）' },
        complianceDict: { type: 'string', description: '可选，自定义词表 JSON 路径' },
        ffmpegDir: { type: 'string' },
      },
      required: ['outDir', 'rowId', 'shotNo', 'reason', 'expectedSha256'],
    },
  },
];

function execCli(args) {
  const r = spawnSync(process.execPath, [CLI, ...args, '--json'], { encoding: 'utf8', timeout: 900000, windowsHide: true, maxBuffer: 32 * 1024 * 1024, env: { ...process.env } });
  const lines = String(r.stdout || '').trim().split(/\r?\n/).filter(Boolean);
  const last = lines[lines.length - 1] || '';
  try {
    const parsed = JSON.parse(last);
    return { ...parsed, _exitCode: r.status };
  } catch {
    return { ok: false, code: 'CLI_BAD_OUTPUT', error: `CLI 输出无法解析（exit=${r.status}）`, stdout: String(r.stdout || '').slice(-1200), stderr: String(r.stderr || '').slice(-1200), _exitCode: r.status };
  }
}

function badRequest(code, message) { return { ok: false, code, error: message }; }

/** 把 complianceMode / complianceDict 转成 CLI 参数；非法模式在 MCP 层直接拒绝。 */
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

async function callTool(name, args = {}) {
  const a = args && typeof args === 'object' ? args : {};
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
      const res = execCli(argv);
      return res;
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
    if (!outDir || !rowId || !Number.isInteger(shotNo) || shotNo < 1 || shotNo > 6) return badRequest('SCOPE_REQUIRED', '必须明确 outDir、rowId 与 1–6 的 shotNo');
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
    if (!outDir || !url || !Number.isInteger(shotNo) || shotNo < 1 || shotNo > 6) return badRequest('SCOPE_REQUIRED', '必须提供 outDir、url 与 1–6 的 shotNo');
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
    if (!outDir || !rowId || !Number.isInteger(shotNo) || shotNo < 1 || shotNo > 6 || !version) return badRequest('SCOPE_REQUIRED', '必须明确 outDir、rowId、shotNo（1–6）与 version');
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
    if (!outDir || !rowId || !Number.isInteger(shotNo) || shotNo < 1 || shotNo > 6) return badRequest('SCOPE_REQUIRED', '必须明确 outDir、rowId 与 shotNo（1–6）');
    if (!reason) return badRequest('REASON_REQUIRED', '必须提供非空 reason（撤销并回退理由写入审校账本）');
    if (!/^[a-f0-9]{64}$/i.test(expected)) return badRequest('LOCK_REQUIRED', '必须提供 64 位 expectedSha256 乐观锁（来自 zaowu_status_fingerprints 的 videoSha256）');
    const ca = complianceArgs(a); if (!ca.ok) return badRequest('BAD_COMPLIANCE_MODE', ca.error);
    const argv = ['ab-undo', '--out', outDir, '--shot', String(shotNo), '--apply', '--row', rowId, '--reason', reason, '--if-sha', expected, ...ca.argv];
    if (a.ffmpegDir) argv.push('--ffmpeg-dir', String(a.ffmpegDir));
    return execCli(argv);
  }
  return badRequest('UNKNOWN_TOOL', `未知工具：${name}`);
}

function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
function reply(id, result) { send({ jsonrpc: '2.0', id, result }); }
function replyError(id, code, message, data) { send({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } }); }

async function handle(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (Array.isArray(msg)) { for (const m of msg) await handle(m); return; }
  const { id, method, params } = msg;
  const hasId = id !== undefined && id !== null;
  if (!method) { if (hasId) replyError(id, -32600, 'Invalid Request: missing method'); return; }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled' || method.startsWith('notifications/')) return;
  try {
    if (method === 'initialize') {
      const v = params && params.protocolVersion ? params.protocolVersion : '2025-06-18';
      reply(id, { protocolVersion: v, capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'zaowu-mcp', version: VERSION }, instructions: '造物确定性白盒视频产线：先 zaowu_list_scenes_sops，再用 zaowu_compliance_check 只读预检违禁词，最后 zaowu_run_job（明确 csvPath 或 row，complianceMode 默认 warn，strict 命中阻断级词条返回 COMPLIANCE_BLOCKED）；redo / ab-select / ab-undo 回灌主片均需 expectedSha256 乐观锁与 reason。完整导演规程见仓库 skills/zaowu-producer/SKILL.md。' });
      return;
    }
    if (method === 'ping') { reply(id, {}); return; }
    if (method === 'tools/list') { reply(id, { tools: TOOLS }); return; }
    if (method === 'tools/call') {
      const name = params && params.name; const args = (params && params.arguments) || {};
      if (!name) { replyError(id, -32602, 'tools/call 缺少 name'); return; }
      const res = await callTool(name, args);
      reply(id, { content: [{ type: 'text', text: JSON.stringify(res) }], isError: res.ok !== true });
      return;
    }
    if (method === 'resources/list') {
      reply(id, { resources: [
        { uri: 'zaowu://scenes', name: '造物 6 大场景目录', description: '6 个商业场景及默认品牌/规格/台词数', mimeType: 'application/json' },
        { uri: 'zaowu://sops', name: '造物 SOP 模板目录', description: '内置 .sop.json 模板列表', mimeType: 'application/json' },
      ] });
      return;
    }
    if (method === 'resources/read') {
      const uri = params && params.uri;
      if (uri === 'zaowu://scenes') reply(id, { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(execCli(['scenes'])) }] });
      else if (uri === 'zaowu://sops') reply(id, { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(execCli(['sops'])) }] });
      else replyError(id, -32002, '未知资源：' + uri);
      return;
    }
    if (hasId) replyError(id, -32601, `Method not found: ${method}`);
  } catch (err) {
    log('handler error', err && err.stack ? err.stack : err);
    if (hasId) replyError(id, -32603, String(err && err.message ? err.message : err));
  }
}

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
    try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    handle(msg);
  }
});
process.stdin.on('end', () => { /* exit naturally */ });
log('zaowu-mcp listening on stdio', 'version=' + VERSION);
