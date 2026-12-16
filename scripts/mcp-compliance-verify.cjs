#!/usr/bin/env node
'use strict';
/**
 * 造物 MCP stdio 合规违禁词预检与阻断全链路实测自检（真实 MCP Server 子进程；真机 / fake worker 均可）：
 *   node scripts/mcp-compliance-verify.cjs --out <dir> [--ffmpeg-dir <dir>] [--worker <fake-worker.cjs>]
 * 流程：initialize → tools/list（10 工具）→ zaowu_compliance_check（strict 命中 / 合规放行 / 自定义词表 / 作用域守卫）
 *   → zaowu_run_job strict 违规（COMPLIANCE_BLOCKED，不写污染成片或账本）
 *   → zaowu_run_job warn 放行（写入 warn 合规报告）→ zaowu_export_pack（独立复算 checksums、ZIP 含 compliance-report.json、HTML 合规预检摘要）
 *   → zaowu_run_job strict 合规单条 → zaowu_redo_shot strict 违规（阻断不改主片）→ 合规改词通过（只重做该镜）
 *   → zaowu_compliance_check 对账本行只读复核 → zaowu_export_pack（pass 合规报告，checksums 全项通过）。
 * 完整 JSON-RPC 记录写入 <out>/mcp-stdio-transcript.jsonl，摘要写入 <out>/mcp-compliance-verify-summary.json。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const readline = require('readline');
const JSZip = require('jszip');
const ROOT = path.resolve(__dirname, '..');
const MCP = path.join(ROOT, 'bin', 'zaowu-mcp.cjs');
const { RULE_VERSION } = require('../shared/compliance-guard.cjs');

const args = {};
for (let i = 2; i < process.argv.length; i += 1) {
  const t = process.argv[i];
  if (!t.startsWith('--')) continue;
  const eq = t.indexOf('=');
  if (eq > 0) args[t.slice(2, eq)] = t.slice(eq + 1);
  else if (process.argv[i + 1] !== undefined && !process.argv[i + 1].startsWith('--')) { args[t.slice(2)] = process.argv[i + 1]; i += 1; } else args[t.slice(2)] = true;
}
if (!args.out) { console.error('用法：node scripts/mcp-compliance-verify.cjs --out <dir> [--ffmpeg-dir <dir>] [--worker <fake>]'); process.exit(2); }
const OUT = path.resolve(String(args.out || ''));
try { fs.rmSync(OUT, { recursive: true, force: true }); } catch { /* ignore */ }
fs.mkdirSync(OUT, { recursive: true });
const TRANSCRIPT = path.join(OUT, 'mcp-stdio-transcript.jsonl');
const transcript = [];
function record(dir, obj) {
  const row = { at: new Date().toISOString(), dir, ...obj };
  transcript.push(row);
  fs.appendFileSync(TRANSCRIPT, JSON.stringify(row) + '\n', 'utf8');
}
const save = (name, data) => fs.writeFileSync(path.join(OUT, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n', 'utf8');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const BAD_LINE2 = '全网最低价，根治干燥，100%有效！';
const badRow = (id) => ({ id, scene: 'ecommerce', brand: '青禾', title: '晨露修护精华', spec: '350 毫升', line2: BAD_LINE2 });
const goodRow = (id) => ({ id, scene: 'ecommerce', brand: '青禾', title: '晨露修护精华', spec: '350 毫升', line2: '换季干燥、上妆卡粉，肌肤在提醒你换一套温和护理。' });

/** 独立解包并逐项复算 checksums.txt（不依赖 CLI 自报结果）。 */
async function inspectZip(zipPath) {
  const buf = fs.readFileSync(zipPath);
  const zip = await JSZip.loadAsync(buf);
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
  const checksRaw = await zip.file('checksums.txt').async('string');
  const lines = checksRaw.split(/\r?\n/).filter(Boolean);
  const errors = []; const checked = [];
  for (const line of lines) {
    const m = /^([a-f0-9]{64})\s{2}(.+)$/i.exec(line.trim());
    if (!m) { errors.push('bad line: ' + line.slice(0, 40)); continue; }
    const f = zip.file(m[2]);
    if (!f) { errors.push('missing ' + m[2]); continue; }
    checked.push(m[2]);
    const b = await f.async('nodebuffer');
    if (sha256(b) !== m[1].toLowerCase()) errors.push('mismatch ' + m[2]);
  }
  const unchecked = names.filter((n) => n !== 'checksums.txt' && !checked.includes(n));
  const report = zip.file('compliance-report.json') ? JSON.parse(await zip.file('compliance-report.json').async('string')) : null;
  const html = zip.file('acceptance-report.html') ? await zip.file('acceptance-report.html').async('string') : '';
  return {
    zipSha256: sha256(buf), zipBytes: buf.length, files: names.sort(), fileCount: names.length,
    checksumLines: lines.length, checkedCount: checked.length, unchecked, errors,
    checksumsOk: errors.length === 0 && unchecked.length === 0 && checked.length === names.length - 1,
    hasComplianceReport: Boolean(report), complianceReport: report, htmlHasSection: html.includes('合规预检摘要'),
    htmlHasPass: html.includes('词库筛查通过：未命中词库词条（仅为词库筛查，未命中不代表合规）') && html.includes('data-compliance-disclaimer'),
    htmlHasWarn: html.includes('词库筛查提示'), htmlHasDisclaimer: html.includes('未命中不代表合规') && html.includes('不构成法律意见'), html,
  };
}

async function main() {
  const startedAt = new Date().toISOString();
  const mode = args.worker ? 'full-fake-worker' : (args['ffmpeg-dir'] ? 'full-real-worker' : 'protocol-only');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (args.worker) env.ZAOWU_CLI_WORKER = path.resolve(String(args.worker)); else delete env.ZAOWU_CLI_WORKER;
  if (args['ffmpeg-dir']) env.ZAOWU_CLI_WORKER_TIMEOUT_MS = '600000';
  const ff = args['ffmpeg-dir'] ? { ffmpegDir: path.resolve(String(args['ffmpeg-dir'])) } : {};
  const child = spawn(process.execPath, [MCP], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env });
  let stderrBuf = '';
  child.stderr.on('data', (d) => { stderrBuf += d.toString('utf8'); });
  const pending = new Map(); let seq = 0;
  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    const text = String(line || '').trim(); if (!text) return;
    let msg = null; try { msg = JSON.parse(text); } catch { record('server_raw', { raw: text.slice(0, 400) }); return; }
    record('server', msg);
    if (msg.id !== undefined && pending.has(msg.id)) { const { resolve } = pending.get(msg.id); pending.delete(msg.id); resolve(msg); }
  });
  const sendRaw = (obj) => { record('client', obj); child.stdin.write(JSON.stringify(obj) + '\n'); };
  const request = (method, params = {}, timeoutMs = 600000) => new Promise((resolve, reject) => {
    const id = ++seq; const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP 请求超时：${method}`)); }, timeoutMs);
    pending.set(id, { resolve: (m) => { clearTimeout(timer); resolve(m); } });
    sendRaw({ jsonrpc: '2.0', id, method, params });
  });
  const notify = (method, params = {}) => sendRaw({ jsonrpc: '2.0', method, params });
  const checks = {}; const steps = []; const evidence = {};
  const requiresAcceptanceHtml = mode !== 'full-fake-worker'; // fake worker 的轻量 ZIP 不生成 acceptance-report.html，HTML 摘要检查仅在真机模式强制
  const step = (name, detail) => { steps.push({ at: new Date().toISOString(), name, ...detail }); console.log('[MCP-COMPLIANCE]', name, JSON.stringify(detail || {})); };
  const callTool = async (name, a = {}) => {
    const res = await request('tools/call', { name, arguments: a });
    const text = res.result && res.result.content && res.result.content[0] ? res.result.content[0].text : '';
    let json = null; try { json = JSON.parse(text); } catch { /* ignore */ }
    return { isError: res.result ? res.result.isError : undefined, json, text: String(text || ''), raw: res };
  };
  const fail = (m) => { throw new Error(m); };
  try {
    const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'zaowu-mcp-compliance-verify', version: '1.0' } });
    checks.initializeOk = Boolean(init.result && init.result.serverInfo && init.result.serverInfo.name === 'zaowu-mcp');
    checks.instructionsMentionCompliance = Boolean(init.result && String(init.result.instructions || '').includes('zaowu_compliance_check'));
    notify('notifications/initialized', {});
    const pong = await request('ping', {});
    checks.pingOk = Boolean(pong.result !== undefined);
    const list = await request('tools/list', {});
    const tools = list.result.tools || [];
    const names = tools.map((t) => t.name);
    checks.toolsCount = names.length;
    checks.toolNames = names;
    const requireTools = ['zaowu_list_scenes_sops', 'zaowu_compliance_check', 'zaowu_run_job', 'zaowu_status_fingerprints', 'zaowu_redo_shot', 'zaowu_export_pack', 'zaowu_comfyui_run', 'zaowu_ab_generate', 'zaowu_ab_select', 'zaowu_ab_undo'];
    checks.hasAllRequiredTools = names.length === 10 && requireTools.every((n) => names.includes(n));
    checks.everyToolHasInputSchema = tools.every((t) => t.inputSchema && t.inputSchema.type === 'object');
    const runSchema = (tools.find((t) => t.name === 'zaowu_run_job') || {}).inputSchema || {};
    const redoSchema = (tools.find((t) => t.name === 'zaowu_redo_shot') || {}).inputSchema || {};
    checks.runJobSchemaHasComplianceMode = Boolean(runSchema.properties && runSchema.properties.complianceMode && JSON.stringify(runSchema.properties.complianceMode.enum) === JSON.stringify(['strict', 'warn', 'off']));
    checks.redoSchemaHasComplianceMode = Boolean(redoSchema.properties && redoSchema.properties.complianceMode && redoSchema.properties.complianceDict);
    step('handshake', { mode, toolsCount: names.length });
    if (!checks.initializeOk || !checks.hasAllRequiredTools || !checks.everyToolHasInputSchema) fail('MCP 握手或工具清单校验未通过');

    // 1) 只读合规词库筛查：反例（manual 不自动改写）、混合命中仅安全项、自定义词表安全默认与显式 autoFix
    const noScope = await callTool('zaowu_compliance_check', {});
    checks.checkScopeRejected = noScope.isError === true && noScope.json && noScope.json.code === 'SCOPE_REQUIRED';
    const badRowObj = badRow('mcp-c-bad');
    const hit = await callTool('zaowu_compliance_check', { row: badRowObj, mode: 'strict' });
    const hitText = String(hit.text || '');
    checks.checkStrictHitOk = hit.isError === false && hit.json && hit.json.ok === true && hit.json.blocked === true && hit.json.compliance && hit.json.compliance.status === 'blocked'
      && hit.json.compliance.hits.length === 3 && hit.json.compliance.manualFixRequiredCount === 3 && hit.json.compliance.autoFixableCount === 0
      && hit.json.compliance.hits.every((h) => h.action === 'manual' && h.autoFix === false && h.suggestion === '' && typeof h.handFixHint === 'string' && h.handFixHint.length > 10)
      && Array.isArray(hit.json.suggestions) && hit.json.suggestions.some((s) => s.field === 'line2' && s.changed === false && s.after === s.before && s.autoChanges.length === 0 && s.manualChanges.length === 3)
      && typeof hit.json.compliance.disclaimer === 'string' && hit.json.compliance.disclaimer.includes('未命中不代表合规')
      && hit.json.compliance.summaryText.includes('未命中不代表合规')
      && ['高性价比优选', '用户反馈良好', '舒缓改善', '国标级品质', '销量靠前'].every((w) => !hitText.includes(w));
    evidence.checkStrictHit = hit.json;
    // 混合命中：国家级/销量第一/100%有效（manual 3）+ 爆款/必买（安全项 2）→ 建议 after 只替换安全项，manual 原文保留
    const mixedRow = { ...goodRow('mcp-c-mixed'), line2: '国家级品质，销量第一，100%有效，爆款必买！' };
    const mixedHit = await callTool('zaowu_compliance_check', { row: mixedRow, mode: 'strict' });
    const mixedText = String(mixedHit.text || '');
    checks.checkMixedSafeOnlyOk = mixedHit.isError === false && mixedHit.json && mixedHit.json.blocked === true && mixedHit.json.compliance
      && mixedHit.json.compliance.totalHits === 5 && mixedHit.json.compliance.autoFixableCount === 2 && mixedHit.json.compliance.manualFixRequiredCount === 3
      && mixedHit.json.compliance.hits.map((h) => `${h.word}:${h.action}`).join(',') === '国家级:manual,销量第一:manual,100%有效:manual,爆款:auto,必买:auto'
      && mixedHit.json.suggestions[0].after === '国家级品质，销量第一，100%有效，常规款可选！'
      && mixedHit.json.suggestions[0].manualChanges.length === 3 && mixedHit.json.suggestions[0].autoChanges.length === 2
      && ['国标级品质', '销量靠前', '用户反馈良好', '舒缓改善', '高性价比优选'].every((w) => !mixedText.includes(w));
    evidence.checkMixedHit = mixedHit.json;
    const pass = await callTool('zaowu_compliance_check', { scene: 'ecommerce', inputs: { brand: '青禾', title: '晨露修护精华', spec: '350 毫升', lines: [] }, mode: 'strict' });
    checks.checkPassOk = pass.isError === false && pass.json && pass.json.blocked === false && pass.json.compliance && pass.json.compliance.status === 'pass' && pass.json.compliance.ruleVersion === RULE_VERSION
      && pass.json.compliance.disclaimer.includes('未命中不代表合规') && pass.json.compliance.summaryText.includes('未命中不代表合规');
    const badMode = await callTool('zaowu_compliance_check', { row: badRowObj, mode: 'yolo' });
    checks.checkBadModeRejected = badMode.isError === true && badMode.json && badMode.json.code === 'BAD_COMPLIANCE_MODE';
    const dictFile = path.join(OUT, 'custom-legal-dict.json');
    save('custom-legal-dict.json', { version: 'mcp-e2e-legal', add: [
      { word: '顶奢', category: 'custom', level: 'block', suggestion: '高阶' },
      { word: '神价', category: 'promo', categoryLabel: '促销词', level: 'warn', autoFix: true, suggestion: '日常价', scenes: ['ecommerce'] },
    ], disabledCategories: ['finance'] });
    const dictHit = await callTool('zaowu_compliance_check', { row: { ...goodRow('mcp-dict'), line3: '顶奢体验，保本高收益，神价' }, mode: 'strict', dictPath: dictFile });
    const dictText = String(dictHit.text || '');
    const dictHits = dictHit.json && dictHit.json.compliance ? dictHit.json.compliance.hits || [] : [];
    checks.checkCustomDictOk = dictHit.isError === false && dictHit.json && dictHit.json.blocked === true && dictHit.json.compliance.ruleVersion === `${RULE_VERSION}+mcp-e2e-legal`
      && dictHits.length === 2
      && dictHits.some((h) => h.word === '顶奢' && h.action === 'manual' && h.autoFix === false && h.suggestion === '' && typeof h.handFixHint === 'string' && h.handFixHint.length > 10)
      && dictHits.some((h) => h.word === '神价' && h.action === 'auto' && h.autoFix === true && h.suggestion === '日常价' && h.categoryLabel === '促销词')
      && dictHit.json.suggestions[0].after === '顶奢体验，保本高收益，日常价'
      && !dictHits.some((h) => h.category === 'finance')
      && !dictText.includes('高阶');
    evidence.checkCustomDict = dictHit.json;
    step('compliance_check_readonly', { hitWords: hit.json.compliance.hits.map((h) => h.word), manual: hit.json.compliance.manualFixRequiredCount, auto: hit.json.compliance.autoFixableCount, mixedAfter: mixedHit.json.suggestions[0].after, customRuleVersion: dictHit.json.compliance && dictHit.json.compliance.ruleVersion, customAfter: dictHit.json.suggestions[0].after });

    // 2) run_job strict 违规：COMPLIANCE_BLOCKED 且不产生成片/账本/运行目录
    const strictOut = path.join(OUT, 'strict-blocked');
    const runBlocked = await callTool('zaowu_run_job', { outDir: strictOut, row: badRowObj, complianceMode: 'strict', ...ff });
    checks.runStrictBlocked = runBlocked.isError === true && runBlocked.json && runBlocked.json.code === 'COMPLIANCE_BLOCKED' && runBlocked.json.compliance && runBlocked.json.compliance.status === 'blocked' && Array.isArray(runBlocked.json.suggestions) && runBlocked.json.suggestions.length >= 1;
    checks.strictBlockedNoArtifacts = !fs.existsSync(path.join(strictOut, 'row-result.json')) && !fs.existsSync(path.join(strictOut, 'batch-ledger.json')) && !fs.existsSync(path.join(strictOut, 'sandbox-runs')) && !fs.existsSync(path.join(strictOut, 'jobs'));
    evidence.runStrictBlocked = runBlocked.json;
    step('run_job_strict_blocked', { code: runBlocked.json && runBlocked.json.code, hits: runBlocked.json && runBlocked.json.compliance && runBlocked.json.compliance.totalHits, outDirContents: fs.existsSync(strictOut) ? fs.readdirSync(strictOut) : [] });

    // 3) run_job warn：放行并导出含 warn 合规报告的验收包（独立复算 checksums）
    const warnOut = path.join(OUT, 'warn-run');
    const warnRow = badRow('mcp-c-warn');
    const runWarn = await callTool('zaowu_run_job', { outDir: warnOut, row: warnRow, complianceMode: 'warn', ...ff });
    checks.runWarnOk = runWarn.isError === false && runWarn.json && runWarn.json.ok === true && runWarn.json.row && runWarn.json.row.compliance && runWarn.json.row.compliance.status === 'warn' && runWarn.json.row.compliance.totalHits === 3;
    if (!checks.runWarnOk) fail('run_job warn 未成功：' + runWarn.text.slice(0, 600));
    evidence.runWarn = { videoSha256: runWarn.json.row.videoSha256, compliance: runWarn.json.row.compliance };
    const warnExport = await callTool('zaowu_export_pack', { outDir: warnOut, rowId: 'mcp-c-warn' });
    checks.warnExportOk = warnExport.isError === false && warnExport.json && warnExport.json.ok === true && warnExport.json.verify && warnExport.json.verify.ok === true && warnExport.json.verify.checkedCount === warnExport.json.verify.totalFilesExcludingChecksums;
    const warnZip = await inspectZip(warnExport.json.zipPath);
    save('warn-zip-inspection.json', { ...warnZip, html: undefined });
    checks.warnZipHasComplianceReport = warnZip.hasComplianceReport && warnZip.complianceReport.status === 'warn' && warnZip.complianceReport.totalHits === 3
      && warnZip.complianceReport.autoFixableCount === 0 && warnZip.complianceReport.manualFixRequiredCount === 3
      && String(warnZip.complianceReport.disclaimer || '').includes('未命中不代表合规');
    checks.warnZipChecksumsIndependentOk = warnZip.checksumsOk;
    checks.warnZipHtmlComplianceSummary = requiresAcceptanceHtml
      ? (warnZip.htmlHasSection && warnZip.htmlHasWarn && warnZip.htmlHasDisclaimer && warnZip.html.includes('全网最低') && warnZip.html.includes('根治')
        && warnZip.html.includes('需按证据手改') && !warnZip.htmlHasPass
        && ['高性价比优选', '用户反馈良好', '舒缓改善', '国标级品质', '销量靠前'].every((w) => !warnZip.html.includes(w)))
      : 'skipped-fake-worker';
    checks.warnExportSummary = warnExport.json.complianceSummary && warnExport.json.complianceSummary.status === 'warn';
    evidence.warnExport = { zipPath: warnExport.json.zipPath, zipSha256: warnExport.json.zipSha256, checkedCount: warnExport.json.verify.checkedCount, totalFilesExcludingChecksums: warnExport.json.verify.totalFilesExcludingChecksums, zipFileCount: warnZip.fileCount, complianceSummary: warnExport.json.complianceSummary };
    step('run_job_warn_and_export', { videoSha256: runWarn.json.row.videoSha256, warnHits: runWarn.json.row.compliance.totalHits, checked: `${warnExport.json.verify.checkedCount}/${warnExport.json.verify.totalFilesExcludingChecksums}`, zipFiles: warnZip.fileCount, independentOk: warnZip.checksumsOk, zipReportStatus: warnZip.complianceReport && warnZip.complianceReport.status });

    // 4) run_job strict 合规单条 → 通过
    const goodOut = path.join(OUT, 'good-run');
    const goodRowObj = goodRow('mcp-c-good');
    const runGood = await callTool('zaowu_run_job', { outDir: goodOut, row: goodRowObj, complianceMode: 'strict', ...ff });
    checks.runGoodOk = runGood.isError === false && runGood.json && runGood.json.ok === true && runGood.json.row && runGood.json.row.compliance && runGood.json.row.compliance.status === 'pass';
    if (!checks.runGoodOk) fail('run_job strict 合规行未成功：' + runGood.text.slice(0, 600));
    const sha0 = runGood.json.row.videoSha256;
    evidence.good = { firstVideoSha256: sha0, firstComplianceStatus: runGood.json.row.compliance.status };
    step('run_job_strict_good', { videoSha256: sha0, compliance: runGood.json.row.compliance.status });
    const rowPath = path.join(goodOut, 'row-result.json');
    const rowBefore = fs.readFileSync(rowPath, 'utf8');

    // 5) redo_shot strict 违规：阻断且不改主片 / 账本 / 审校
    const redoBlocked = await callTool('zaowu_redo_shot', { outDir: goodOut, rowId: 'mcp-c-good', shotNo: 2, line: BAD_LINE2, reason: '违规改词严格阻断验证', expectedSha256: sha0, complianceMode: 'strict', ...ff });
    checks.redoStrictBlocked = redoBlocked.isError === true && redoBlocked.json && redoBlocked.json.code === 'COMPLIANCE_BLOCKED' && redoBlocked.json.compliance && redoBlocked.json.compliance.status === 'blocked';
    checks.redoBlockedNoMutation = fs.readFileSync(rowPath, 'utf8') === rowBefore;
    const stBlocked = await callTool('zaowu_status_fingerprints', { outDir: goodOut, rowId: 'mcp-c-good' });
    checks.redoBlockedFingerprintUnchanged = Boolean(stBlocked.json && stBlocked.json.rows && stBlocked.json.rows[0] && stBlocked.json.rows[0].videoSha256 === sha0 && stBlocked.json.rows[0].reviewLog.length === 1);
    evidence.redoBlocked = { code: redoBlocked.json && redoBlocked.json.code, compliance: redoBlocked.json && redoBlocked.json.compliance, fingerprints: stBlocked.json && stBlocked.json.rows && stBlocked.json.rows[0] && { videoSha256: stBlocked.json.rows[0].videoSha256, reviewLogLength: stBlocked.json.rows[0].reviewLog.length } };
    step('redo_shot_strict_blocked', { code: redoBlocked.json && redoBlocked.json.code, hits: redoBlocked.json && redoBlocked.json.compliance && redoBlocked.json.compliance.totalHits, rowUnchanged: checks.redoBlockedNoMutation, fingerprintStill: sha0.slice(0, 12) });

    // 6) redo_shot 合规新台词：通过，只重做该镜，刷新合规报告
    const goodNewLine = '换季干燥，换一套温和护理，早晚都安心。';
    const redoGood = await callTool('zaowu_redo_shot', { outDir: goodOut, rowId: 'mcp-c-good', shotNo: 2, line: goodNewLine, reason: '改成合规卖点句并局部重做', expectedSha256: sha0, complianceMode: 'strict', ...ff });
    checks.redoGoodOk = redoGood.isError === false && redoGood.json && redoGood.json.ok === true && redoGood.json.compliance && redoGood.json.compliance.status === 'pass' && redoGood.json.after && redoGood.json.after.videoSha256 !== sha0;
    if (!checks.redoGoodOk) fail('redo_shot 合规新台词未成功：' + redoGood.text.slice(0, 600));
    checks.redoGoodOnlyTargetShot = redoGood.json.othersWavsUnchanged === true && redoGood.json.othersFramesUnchanged === true && redoGood.json.redo && redoGood.json.redo.reusedShots === 5;
    checks.redoGoodReviewLog = Array.isArray(redoGood.json.reviewLog) && redoGood.json.reviewLog.length === 3 && redoGood.json.reviewLog[1].decision === 'reject' && String(redoGood.json.reviewLog[1].note || '').includes('驳回理由：改成合规卖点句并局部重做');
    evidence.good.redoVideoSha256 = redoGood.json.after.videoSha256;
    evidence.good.redoFrameSha256 = redoGood.json.after.framesFingerprints[1].sha256;
    step('redo_shot_strict_good', { videoSha256: redoGood.json.after.videoSha256, compliance: redoGood.json.compliance.status, othersWavsUnchanged: redoGood.json.othersWavsUnchanged, othersFramesUnchanged: redoGood.json.othersFramesUnchanged });

    // 7) 对账本行只读合规复核 + 导出 pass 包（独立复算 checksums）
    const ledgerCheck = await callTool('zaowu_compliance_check', { outDir: goodOut, rowId: 'mcp-c-good', mode: 'strict' });
    checks.ledgerCheckOk = ledgerCheck.isError === false && ledgerCheck.json && ledgerCheck.json.blocked === false && ledgerCheck.json.compliance && ledgerCheck.json.compliance.status === 'pass';
    const goodExport = await callTool('zaowu_export_pack', { outDir: goodOut, rowId: 'mcp-c-good' });
    checks.goodExportOk = goodExport.isError === false && goodExport.json && goodExport.json.ok === true && goodExport.json.verify && goodExport.json.verify.ok === true && goodExport.json.verify.checkedCount === goodExport.json.verify.totalFilesExcludingChecksums && goodExport.json.complianceSummary && goodExport.json.complianceSummary.status === 'pass';
    const goodZip = await inspectZip(goodExport.json.zipPath);
    save('good-zip-inspection.json', { ...goodZip, html: undefined });
    checks.goodZipHasComplianceReport = goodZip.hasComplianceReport && goodZip.complianceReport.status === 'pass' && goodZip.complianceReport.totalHits === 0 && goodZip.complianceReport.ruleVersion === RULE_VERSION
      && String(goodZip.complianceReport.disclaimer || '').includes('未命中不代表合规');
    checks.goodZipChecksumsIndependentOk = goodZip.checksumsOk;
    checks.goodZipHtmlComplianceSummary = requiresAcceptanceHtml ? (goodZip.htmlHasSection && goodZip.htmlHasPass && goodZip.htmlHasDisclaimer) : 'skipped-fake-worker';
    evidence.goodExport = { zipPath: goodExport.json.zipPath, zipSha256: goodExport.json.zipSha256, checkedCount: goodExport.json.verify.checkedCount, totalFilesExcludingChecksums: goodExport.json.verify.totalFilesExcludingChecksums, zipFileCount: goodZip.fileCount, complianceSummary: goodExport.json.complianceSummary };
    step('export_pass_pack', { checked: `${goodExport.json.verify.checkedCount}/${goodExport.json.verify.totalFilesExcludingChecksums}`, zipFiles: goodZip.fileCount, independentOk: goodZip.checksumsOk, zipReportStatus: goodZip.complianceReport && goodZip.complianceReport.status, zipSha256: goodExport.json.zipSha256.slice(0, 16) });

    const coreKeys = ['initializeOk', 'pingOk', 'hasAllRequiredTools', 'everyToolHasInputSchema', 'runJobSchemaHasComplianceMode', 'redoSchemaHasComplianceMode', 'checkScopeRejected', 'checkStrictHitOk', 'checkMixedSafeOnlyOk', 'checkPassOk', 'checkBadModeRejected', 'checkCustomDictOk', 'runStrictBlocked', 'strictBlockedNoArtifacts', 'runWarnOk', 'warnExportOk', 'warnZipHasComplianceReport', 'warnZipChecksumsIndependentOk', 'warnZipHtmlComplianceSummary', 'warnExportSummary', 'runGoodOk', 'redoStrictBlocked', 'redoBlockedNoMutation', 'redoBlockedFingerprintUnchanged', 'redoGoodOk', 'redoGoodOnlyTargetShot', 'redoGoodReviewLog', 'ledgerCheckOk', 'goodExportOk', 'goodZipHasComplianceReport', 'goodZipChecksumsIndependentOk', 'goodZipHtmlComplianceSummary'];
    const enforcedCoreKeys = coreKeys.filter((k) => requiresAcceptanceHtml || (k !== 'warnZipHtmlComplianceSummary' && k !== 'goodZipHtmlComplianceSummary'));
    const requiredCoreOk = enforcedCoreKeys.every((k) => checks[k] === true) && checks.toolsCount === 10 && checks.instructionsMentionCompliance;
    const summary = { ok: requiredCoreOk, mode, requireTools, startedAt, finishedAt: new Date().toISOString(), outDir: OUT, transcriptEvents: transcript.length, toolsCount: checks.toolsCount, checks: { ...checks, requiredCoreOk }, steps, evidence };
    save('mcp-compliance-verify-summary.json', summary);
    console.log('MCP_COMPLIANCE_VERIFY_SUMMARY ' + JSON.stringify(summary));
  } finally {
    try { record('server_stderr', { text: stderrBuf.slice(-4000) }); } catch { /* ignore */ }
    try { save('mcp-server.stderr.log', stderrBuf); } catch { /* ignore */ }
    try { rl.close(); } catch { /* ignore */ }
    try { child.stdin.end(); } catch { /* ignore */ }
    await new Promise((r) => { const t = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } r(); }, 1500); child.once('exit', () => { clearTimeout(t); r(); }); });
  }
}

main().catch((err) => {
  console.error('MCP_COMPLIANCE_VERIFY_ERROR', err && err.stack ? err.stack : err);
  try { save('mcp-compliance-verify-error.txt', String(err && err.stack ? err.stack : err) + '\n'); } catch { /* ignore */ }
  process.exitCode = 1;
});
