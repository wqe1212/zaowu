#!/usr/bin/env node
'use strict';
/**
 * 造物 MCP stdio 实测自检：
 *   node scripts/mcp-verify.cjs --handshake-only
 *   node scripts/mcp-verify.cjs --out <dir> [--ffmpeg-dir <dir>] [--worker <fake-worker.cjs>] [--row-json '<json>']
 * 真实启动 bin/zaowu-mcp.cjs 子进程，进行标准 JSON-RPC stdio 握手、tools/list、tools/call 全链路，
 * 记录完整 transcript 到 <out>/mcp-stdio-transcript.jsonl 与 <out>/mcp-verify-summary.json。
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');
const ROOT = path.resolve(__dirname, '..');
const MCP = path.join(ROOT, 'bin', 'zaowu-mcp.cjs');

const args = {};
for (let i = 2; i < process.argv.length; i += 1) {
  const t = process.argv[i];
  if (!t.startsWith('--')) continue;
  const eq = t.indexOf('=');
  if (eq > 0) args[t.slice(2, eq)] = t.slice(eq + 1);
  else if (process.argv[i + 1] !== undefined && !process.argv[i + 1].startsWith('--')) { args[t.slice(2)] = process.argv[i + 1]; i += 1; } else args[t.slice(2)] = true;
}

const OUT = args.out ? path.resolve(String(args.out)) : '';
if (OUT) fs.mkdirSync(OUT, { recursive: true });
const TRANSCRIPT = OUT ? path.join(OUT, 'mcp-stdio-transcript.jsonl') : '';
const transcript = [];

function record(dir, obj) {
  const row = { at: new Date().toISOString(), dir, ...obj };
  transcript.push(row);
  if (TRANSCRIPT) fs.appendFileSync(TRANSCRIPT, JSON.stringify(row) + '\n', 'utf8');
}

async function main() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (args.worker) env.ZAOWU_CLI_WORKER = path.resolve(String(args.worker));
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
  const request = (method, params = {}, timeoutMs = 120000) => new Promise((resolve, reject) => {
    const id = ++seq; const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP 请求超时：${method}`)); }, timeoutMs);
    pending.set(id, { resolve: (m) => { clearTimeout(timer); resolve(m); } });
    sendRaw({ jsonrpc: '2.0', id, method, params });
  });
  const notify = (method, params = {}) => sendRaw({ jsonrpc: '2.0', method, params });
  const checks = {};
  const steps = [];
  try {
    const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'zaowu-mcp-verify', version: '0.0.8' } });
    steps.push({ step: 'initialize', ok: Boolean(init.result && init.result.serverInfo), result: init.result });
    checks.initializeOk = Boolean(init.result && init.result.serverInfo && init.result.serverInfo.name === 'zaowu-mcp' && init.result.capabilities && init.result.capabilities.tools);
    checks.protocolVersion = init.result && init.result.protocolVersion;
    notify('notifications/initialized', {});
    const ping = await request('ping', {});
    checks.pingOk = Boolean(ping.result && typeof ping.result === 'object');

    const listed = await request('tools/list', {});
    const tools = (listed.result && listed.result.tools) || [];
    const names = tools.map((t) => t.name);
    checks.toolsCount = names.length;
    checks.toolNames = names;
    const requiredTools = ['zaowu_list_scenes_sops', 'zaowu_run_job', 'zaowu_status_fingerprints', 'zaowu_redo_shot', 'zaowu_export_pack', 'zaowu_comfyui_run', 'zaowu_ab_generate', 'zaowu_ab_select', 'zaowu_ab_undo', 'zaowu_compliance_check'];
    checks.hasAllRequiredTools = requiredTools.every((n) => names.includes(n));
    checks.everyToolHasInputSchema = tools.every((t) => t.inputSchema && t.inputSchema.type === 'object');

    const call = async (name, toolArgs, timeoutMs = 600000) => {
      const res = await request('tools/call', { name, arguments: toolArgs }, timeoutMs);
      const text = res.result && res.result.content && res.result.content[0] && res.result.content[0].text;
      let parsed = null; try { parsed = JSON.parse(text || 'null'); } catch { parsed = null; }
      return { isError: Boolean(res.result && res.result.isError), data: parsed, raw: res };
    };

    const ls = await call('zaowu_list_scenes_sops', {});
    checks.listScenesSopsOk = !ls.isError && ls.data && ls.data.ok === true && Array.isArray(ls.data.scenes) && ls.data.scenes.length === 6 && Array.isArray(ls.data.sops) && ls.data.sops.length >= 9;
    steps.push({ step: 'list_scenes_sops', ok: checks.listScenesSopsOk, sceneCount: ls.data && ls.data.scenes && ls.data.scenes.length, sopCount: ls.data && ls.data.sops && ls.data.sops.length });

    const resList = await request('resources/list', {});
    checks.resourcesListOk = Boolean(resList.result && Array.isArray(resList.result.resources) && resList.result.resources.length >= 2);
    const resRead = await request('resources/read', { uri: 'zaowu://scenes' });
    checks.resourcesReadOk = Boolean(resRead.result && resRead.result.contents && resRead.result.contents[0] && JSON.parse(resRead.result.contents[0].text).ok === true);

    const noScope = await call('zaowu_run_job', {});
    checks.noScopeRejected = noScope.isError === true && noScope.data && noScope.data.code === 'SCOPE_REQUIRED';
    const amb = await call('zaowu_run_job', { outDir: OUT || path.join(require('os').tmpdir(), 'zaowu-mcp-amb'), csvPath: 'a.csv', row: { scene: 'training' } });
    checks.ambiguousScopeRejected = amb.isError === true && amb.data && amb.data.code === 'SCOPE_AMBIGUOUS';
    const badRedo = await call('zaowu_redo_shot', { outDir: OUT || path.join(require('os').tmpdir(), 'zaowu-mcp-amb'), rowId: 'x', shotNo: 2, expectedSha256: '0'.repeat(64), reason: '' });
    checks.redoMissingReasonRejected = badRedo.isError === true && badRedo.data && badRedo.data.code === 'REASON_REQUIRED';
    steps.push({ step: 'scope_guards', noScopeRejected: checks.noScopeRejected, ambiguousScopeRejected: checks.ambiguousScopeRejected, redoMissingReasonRejected: checks.redoMissingReasonRejected });

    if (!args['handshake-only'] && OUT) {
      const row = args['row-json'] ? JSON.parse(String(args['row-json'])) : { id: 'mcp-1', scene: 'training', brand: '澄明设备', title: '退货处理流程' };
      const ff = args['ffmpeg-dir'] ? { ffmpegDir: path.resolve(String(args['ffmpeg-dir'])) } : {};
      const run = await call('zaowu_run_job', { outDir: OUT, row, ...ff });
      checks.runJobOk = !run.isError && run.data && run.data.ok === true && Boolean(run.data.row && run.data.row.videoSha256);
      const row0 = run.data && run.data.row ? run.data.row : null;
      steps.push({ step: 'run_job', ok: checks.runJobOk, rowId: row0 && row0.rowId, videoSha256: row0 && row0.videoSha256, zipSha256: row0 && row0.zipSha256, sceneId: row0 && row0.sceneId });
      const status = await call('zaowu_status_fingerprints', { outDir: OUT });
      const stRow = status.data && Array.isArray(status.data.rows) ? status.data.rows[0] : null;
      checks.statusOk = !status.isError && status.data && status.data.ok === true && stRow && stRow.videoSha256 === (row0 && row0.videoSha256) && Array.isArray(stRow.shotFingerprints) && stRow.shotFingerprints.length === 6;
      steps.push({ step: 'status_fingerprints', ok: checks.statusOk, videoSha256: stRow && stRow.videoSha256, shotFingerprintCount: stRow && stRow.shotFingerprints && stRow.shotFingerprints.length });

      const currentSha = row0 ? row0.videoSha256 : '';
      const wrong = await call('zaowu_redo_shot', { outDir: OUT, rowId: row1id(row0), shotNo: 2, line: '第二步，按新版图示复位卡扣并复测指示灯。', reason: '乐观锁故意不匹配测试', expectedSha256: 'f'.repeat(64), ...ff });
      checks.optimisticLockRejectsStale = wrong.isError === true && wrong.data && wrong.data.code === 'LOCK_CONFLICT' && wrong.data.currentVideoSha256 === currentSha;
      steps.push({ step: 'redo_lock_conflict', ok: checks.optimisticLockRejectsStale, code: wrong.data && wrong.data.code });

      const redoLine = '第二步，按新版图示复位卡扣并复测指示灯。';
      const redo = await call('zaowu_redo_shot', { outDir: OUT, rowId: row1id(row0), shotNo: 2, line: redoLine, reason: '第 2 镜步骤表述与新版操作手册不一致，局部重写并重跑该镜', expectedSha256: currentSha, ...ff });
      const rd = redo.data || {};
      checks.redoOk = !redo.isError && rd.ok === true && Boolean(rd.after && rd.after.videoSha256) && rd.after.videoSha256 !== currentSha && rd.othersWavsUnchanged === true && rd.othersFramesUnchanged === true;
      const rl = rd.reviewLog || [];
      checks.redoReviewLogOk = rl.length >= 3 && rl[rl.length - 1].decision === 'approve' && rl.some((r) => r.decision === 'reject' && r.targetNodeId === 'shot_2' && String(r.note || '').includes('新版操作手册'));
      steps.push({ step: 'redo_shot', ok: checks.redoOk, reviewOk: checks.redoReviewLogOk, before: rd.before && rd.before.videoSha256, after: rd.after && rd.after.videoSha256, reason: rd.reason });

      const exp = await call('zaowu_export_pack', { outDir: OUT, rowId: row1id(row0) });
      const ed = exp.data || {};
      checks.exportOk = !exp.isError && ed.ok === true && ed.verify && ed.verify.ok === true && ed.verify.checkedCount > 0 && ed.verify.checkedCount === ed.verify.totalFilesExcludingChecksums;
      checks.exportReviewSummary = ed.reviewSummary || null;
      steps.push({ step: 'export_pack', ok: checks.exportOk, zipSha256: ed.zipSha256, verify: ed.verify });
    }
    checks.requiredCoreOk = Boolean(checks.initializeOk && checks.pingOk && checks.hasAllRequiredTools && checks.everyToolHasInputSchema && checks.listScenesSopsOk && checks.resourcesListOk && checks.resourcesReadOk && checks.noScopeRejected && checks.ambiguousScopeRejected && checks.redoMissingReasonRejected);
    const fullReal = !args['handshake-only'] && OUT;
    const allPassed = Boolean(checks.requiredCoreOk && (!fullReal || (checks.runJobOk && checks.statusOk && checks.optimisticLockRejectsStale && checks.redoOk && checks.redoReviewLogOk && checks.exportOk)));
    return { ok: allPassed, mode: fullReal ? (args.worker ? 'full-fake-worker' : 'full-real-worker') : 'handshake-only', outDir: OUT, checks, steps };
  } finally {
    try { child.stdin.end(); } catch { /* ignore */ }
    try { child.kill(); } catch { /* ignore */ }
    if (OUT) {
      fs.writeFileSync(path.join(OUT, 'mcp-server.stderr.log'), stderrBuf, 'utf8');
    }
  }
}
function row1id(row0) { return row0 && row0.rowId ? row0.rowId : 'mcp-1'; }

main().then((summary) => {
  const out = { ...summary, transcriptEvents: transcript.length, finishedAt: new Date().toISOString() };
  if (OUT) fs.writeFileSync(path.join(OUT, 'mcp-verify-summary.json'), JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log('MCP_VERIFY_SUMMARY ' + JSON.stringify(out));
  process.exit(out.ok ? 0 : 1);
}).catch((err) => {
  console.error('MCP_VERIFY_FAILED', err && err.stack ? err.stack : err);
  process.exit(1);
});
