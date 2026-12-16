#!/usr/bin/env node
'use strict';
/**
 * 造物 MCP stdio 单镜 A/B 选优回灌主片实测自检（真实 MCP Server 子进程 + 本地 mock ComfyUI）：
 *   node scripts/mcp-ab-verify.cjs --out <dir> [--ffmpeg-dir <dir>] [--worker <fake-worker.cjs>] [--scene ecommerce|knowledge|drama] [--shot 2]
 * 流程：initialize → tools/list（10 工具）→ 作用域/理由/乐观锁守卫 → zaowu_run_job 首片合成
 *   → zaowu_ab_generate 单镜两版 → zaowu_ab_select v1 回灌 → zaowu_ab_select v2 回灌（错误锁先被拒）
 *   → zaowu_ab_undo 回退 v1 回灌 → zaowu_export_pack 校验。
 * 完整 JSON-RPC 记录写入 <out>/mcp-stdio-transcript.jsonl，摘要写入 <out>/mcp-ab-verify-summary.json。
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');
const ROOT = path.resolve(__dirname, '..');
const MCP = path.join(ROOT, 'bin', 'zaowu-mcp.cjs');
const { extractAndCheckVideo } = require('./check-video-foreground.cjs');
const { compareFrameImages } = require('./compare-frame-pixels.cjs');

const args = {};
for (let i = 2; i < process.argv.length; i += 1) {
  const t = process.argv[i];
  if (!t.startsWith('--')) continue;
  const eq = t.indexOf('=');
  if (eq > 0) args[t.slice(2, eq)] = t.slice(eq + 1);
  else if (process.argv[i + 1] !== undefined && !process.argv[i + 1].startsWith('--')) { args[t.slice(2)] = process.argv[i + 1]; i += 1; } else args[t.slice(2)] = true;
}
if (!args.out) { console.error('用法：node scripts/mcp-ab-verify.cjs --out <dir> [--ffmpeg-dir <dir>] [--worker <fake>] [--scene ecommerce] [--shot 2]'); process.exit(2); }
const OUT = path.resolve(String(args.out || ''));
// --out 是本自检的专用输出目录：每次全新跑，避免旧账本复用导致「回灌前后帧相同」的假失败
try { fs.rmSync(OUT, { recursive: true, force: true }); } catch { /* ignore */ }
fs.mkdirSync(OUT, { recursive: true });
const TRANSCRIPT = path.join(OUT, 'mcp-stdio-transcript.jsonl');
try { fs.rmSync(TRANSCRIPT, { force: true }); } catch { /* ignore */ }
const transcript = [];
function record(dir, obj) {
  const row = { at: new Date().toISOString(), dir, ...obj };
  transcript.push(row);
  fs.appendFileSync(TRANSCRIPT, JSON.stringify(row) + '\n', 'utf8');
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function spawnMock(logFile) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'mock-comfyui-server.cjs'), '--port=0', `--log=${logFile}`], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let buf = ''; let err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } reject(new Error('mock ComfyUI 启动超时：' + err)); }, 15000);
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      const line = buf.split(/\r?\n/).find((l) => l.startsWith('MOCK_COMFY_LISTENING '));
      if (line) { clearTimeout(timer); resolve({ child, ...JSON.parse(line.slice('MOCK_COMFY_LISTENING '.length)) }); }
    });
    child.on('exit', (code) => { if (code !== null && code !== 0 && !buf.includes('MOCK_COMFY_LISTENING')) { clearTimeout(timer); reject(new Error('mock ComfyUI 退出 ' + code + ' ' + err)); } });
  });
}
async function stopProc(p) {
  if (!p || !p.child) return;
  try { p.child.kill('SIGTERM'); } catch { /* ignore */ }
  await new Promise((r) => { const t = setTimeout(() => { try { p.child.kill('SIGKILL'); } catch { /* ignore */ } r(); }, 2500); p.child.once('exit', () => { clearTimeout(t); r(); }); });
}

async function main() {
  const scene = String(args.scene || 'ecommerce');
  const shotNo = Number(args.shot || 2);
  const row = scene === 'knowledge'
    ? { id: 'mcp-ab-1', scene: 'knowledge', brand: '晚风笔记', title: '财务小课', sourceText: '毛利率和加价率有什么区别？进价 80 元，售价 100 元，毛利率 20%，加价率 25%。' }
    : scene === 'drama'
      ? { id: 'mcp-ab-1', scene: 'drama', brand: '晨雾车站', title: '第七次重逢' }
      : { id: 'mcp-ab-1', scene: 'ecommerce', brand: '青禾', title: '晨露修护精华', spec: '350 毫升' };
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (args.worker) env.ZAOWU_CLI_WORKER = path.resolve(String(args.worker)); else delete env.ZAOWU_CLI_WORKER;
  const ff = args['ffmpeg-dir'] ? { ffmpegDir: path.resolve(String(args['ffmpeg-dir'])) } : {};
  const mockLog = path.join(OUT, 'mock-comfy.log');
  try { fs.rmSync(mockLog, { force: true }); } catch { /* ignore */ }
  const mock = await spawnMock(mockLog);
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
  const checks = {}; const steps = [];
  const requireTools = ['zaowu_list_scenes_sops', 'zaowu_run_job', 'zaowu_status_fingerprints', 'zaowu_redo_shot', 'zaowu_export_pack', 'zaowu_comfyui_run', 'zaowu_ab_generate', 'zaowu_ab_select', 'zaowu_ab_undo', 'zaowu_compliance_check'];
  try {
    const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'zaowu-mcp-ab-verify', version: '0.0.8' } });
    checks.initializeOk = Boolean(init.result && init.result.serverInfo && init.result.serverInfo.name === 'zaowu-mcp' && init.result.capabilities && init.result.capabilities.tools);
    notify('notifications/initialized', {});
    const ping = await request('ping', {});
    checks.pingOk = Boolean(ping.result && typeof ping.result === 'object');

    const listed = await request('tools/list', {});
    const tools = (listed.result && listed.result.tools) || [];
    const names = tools.map((t) => t.name);
    checks.toolsCount = names.length;
    checks.toolNames = names;
    checks.hasAllRequiredTools = requireTools.every((n) => names.includes(n));
    checks.everyToolHasInputSchema = tools.every((t) => t.inputSchema && t.inputSchema.type === 'object');

    const call = async (name, toolArgs, timeoutMs = 600000) => {
      const res = await request('tools/call', { name, arguments: toolArgs }, timeoutMs);
      const text = res.result && res.result.content && res.result.content[0] && res.result.content[0].text;
      let parsed = null; try { parsed = JSON.parse(text || 'null'); } catch { parsed = null; }
      return { isError: Boolean(res.result && res.result.isError), data: parsed, raw: res };
    };

    // 作用域 / 必填理由 / 乐观锁守卫
    const selEmpty = await call('zaowu_ab_select', {});
    checks.abSelectScopeRejected = selEmpty.isError === true && selEmpty.data && selEmpty.data.code === 'SCOPE_REQUIRED';
    const selNoReason = await call('zaowu_ab_select', { outDir: OUT, rowId: row.id, shotNo, version: 'v1', expectedSha256: 'a'.repeat(64), reason: '' });
    checks.abSelectMissingReasonRejected = selNoReason.isError === true && selNoReason.data && selNoReason.data.code === 'REASON_REQUIRED';
    const selNoLock = await call('zaowu_ab_select', { outDir: OUT, rowId: row.id, shotNo, version: 'v1', reason: '缺少锁测试' });
    checks.abSelectMissingLockRejected = selNoLock.isError === true && selNoLock.data && selNoLock.data.code === 'LOCK_REQUIRED';
    const undoEmpty = await call('zaowu_ab_undo', {});
    checks.abUndoScopeRejected = undoEmpty.isError === true && undoEmpty.data && undoEmpty.data.code === 'SCOPE_REQUIRED';
    const undoNoReason = await call('zaowu_ab_undo', { outDir: OUT, rowId: row.id, shotNo, expectedSha256: 'a'.repeat(64), reason: '' });
    checks.abUndoMissingReasonRejected = undoNoReason.isError === true && undoNoReason.data && undoNoReason.data.code === 'REASON_REQUIRED';
    const undoNoLock = await call('zaowu_ab_undo', { outDir: OUT, rowId: row.id, shotNo, reason: '缺少锁测试' });
    checks.abUndoMissingLockRejected = undoNoLock.isError === true && undoNoLock.data && undoNoLock.data.code === 'LOCK_REQUIRED';
    steps.push({ step: 'guards', abSelectScopeRejected: checks.abSelectScopeRejected, abSelectMissingReasonRejected: checks.abSelectMissingReasonRejected, abSelectMissingLockRejected: checks.abSelectMissingLockRejected, abUndoScopeRejected: checks.abUndoScopeRejected, abUndoMissingReasonRejected: checks.abUndoMissingReasonRejected, abUndoMissingLockRejected: checks.abUndoMissingLockRejected });

    // 首片合成
    const run = await call('zaowu_run_job', { outDir: OUT, row, ...ff });
    checks.runJobOk = !run.isError && run.data && run.data.ok === true && Boolean(run.data.row && run.data.row.videoSha256);
    const row0 = (run.data && run.data.row) || {};
    const initial = { videoSha256: row0.videoSha256 || '', frames: (row0.frames || []).map((f) => ({ shotNo: f.shotNo, sha256: f.sha256 })), wavs: (row0.wavs || []).map((w) => ({ shotNo: w.shotNo, sha256: w.sha256 })), reviewCount: (row0.reviewLog || []).length };
    steps.push({ step: 'run_job', ok: checks.runJobOk, rowId: row0.rowId, sceneId: row0.sceneId, videoSha256: initial.videoSha256, zipSha256: row0.zipSha256 });
    if (!checks.runJobOk) throw new Error('zaowu_run_job 未成功：' + JSON.stringify(run.data || run.raw).slice(0, 600));

    // 单镜 A/B 生成两版（mock ComfyUI）
    const gen = await call('zaowu_ab_generate', { outDir: OUT, url: mock.url, shotNo, versions: 2, scene, brand: row.brand, title: row.title });
    const versions = (gen.data && gen.data.versions) || [];
    checks.abGenerateOk = !gen.isError && gen.data && gen.data.ok === true && versions.length === 2 && versions[0].sha256 !== versions[1].sha256 && versions.every((v) => fs.existsSync(v.file));
    steps.push({ step: 'ab_generate', ok: checks.abGenerateOk, shotNo, versions: versions.map((v) => ({ version: v.version, sha256: v.sha256 })) });
    if (!checks.abGenerateOk) throw new Error('zaowu_ab_generate 未成功：' + JSON.stringify(gen.data || gen.raw).slice(0, 600));

    // 错误乐观锁：拒绝且不改主片
    const wrongLock = await call('zaowu_ab_select', { outDir: OUT, rowId: row.id, shotNo, version: 'v1', reason: '乐观锁故意不匹配测试', expectedSha256: 'f'.repeat(64), ...ff });
    checks.selectLockRejectsStale = wrongLock.isError === true && wrongLock.data && wrongLock.data.code === 'LOCK_CONFLICT' && wrongLock.data.currentVideoSha256 === initial.videoSha256;
    const st0 = await call('zaowu_status_fingerprints', { outDir: OUT });
    const stRow0 = (st0.data && st0.data.rows && st0.data.rows[0]) || {};
    checks.lockConflictNoMutation = stRow0.videoSha256 === initial.videoSha256 && (stRow0.reviewLog || []).length === initial.reviewCount;
    steps.push({ step: 'select_lock_conflict', ok: checks.selectLockRejectsStale && checks.lockConflictNoMutation, code: wrongLock.data && wrongLock.data.code });

    // 选中 v1 并回灌主片
    const sel1 = await call('zaowu_ab_select', { outDir: OUT, rowId: row.id, shotNo, version: 'v1', reason: '先回灌抽卡 v1 作为主片对比基线', expectedSha256: initial.videoSha256, ...ff });
    const d1 = sel1.data || {};
    const f1 = d1.after && Array.isArray(d1.after.framesFingerprints) ? d1.after.framesFingerprints[shotNo - 1] : null;
    const othersOk1 = (d1.after && Array.isArray(d1.after.wavFingerprints) ? initial.wavs.filter((w) => w.shotNo !== shotNo).every((w) => d1.after.wavFingerprints.some((n) => n.shotNo === w.shotNo && n.sha256 === w.sha256)) : false)
      && (d1.after && Array.isArray(d1.after.framesFingerprints) ? initial.frames.filter((f) => f.shotNo !== shotNo).every((f) => d1.after.framesFingerprints.some((n) => n.shotNo === f.shotNo && n.sha256 === f.sha256)) : false);
    checks.abSelectV1Ok = !sel1.isError && d1.ok === true && d1.selected === 'v1' && Boolean(d1.after && d1.after.videoSha256) && d1.after.videoSha256 !== initial.videoSha256 && d1.othersWavsUnchanged === true && d1.othersFramesUnchanged === true && Boolean(f1 && f1.sha256 && f1.sha256 !== initial.frames[shotNo - 1].sha256) && othersOk1;
    const v1Review = d1.reviewLog || [];
    checks.abSelectV1ReviewLog = v1Review.length === initial.reviewCount + 2 && v1Review.some((r) => r.decision === 'reject' && r.targetNodeId === `shot_${shotNo}` && String(r.note || '').includes('驳回理由：先回灌抽卡 v1')) && v1Review[v1Review.length - 1].decision === 'approve';
    const v1 = { videoSha256: d1.after ? d1.after.videoSha256 : '', videoPath: d1.after ? d1.after.videoPath || '' : '', frameSha256: f1 ? f1.sha256 : '', framePath: f1 ? f1.path : '', zipSha256: d1.after ? d1.after.zipSha256 : '' };
    steps.push({ step: 'ab_select_v1_apply', ok: checks.abSelectV1Ok && checks.abSelectV1ReviewLog, before: initial.videoSha256, after: v1.videoSha256, targetFrame: v1.frameSha256, otherFramesSha: d1.after ? d1.after.framesFingerprints.map((x) => x.sha256) : [] });
    if (!checks.abSelectV1Ok) throw new Error('zaowu_ab_select v1 未成功：' + JSON.stringify(d1 || sel1.raw).slice(0, 900));

    // 选中 v2 并回灌主片（目标镜帧变化，其余 5 镜不变）
    const sel2 = await call('zaowu_ab_select', { outDir: OUT, rowId: row.id, shotNo, version: 'v2', reason: '第 2 镜改用抽卡 v2，画面更清晰有层次', expectedSha256: v1.videoSha256, ...ff });
    const d2 = sel2.data || {};
    const f2 = d2.after && Array.isArray(d2.after.framesFingerprints) ? d2.after.framesFingerprints[shotNo - 1] : null;
    const othersOk2 = (d2.after && Array.isArray(d2.after.wavFingerprints) ? initial.wavs.filter((w) => w.shotNo !== shotNo).every((w) => d2.after.wavFingerprints.some((n) => n.shotNo === w.shotNo && n.sha256 === w.sha256)) : false)
      && (d2.after && Array.isArray(d2.after.framesFingerprints) ? initial.frames.filter((f) => f.shotNo !== shotNo).every((f) => d2.after.framesFingerprints.some((n) => n.shotNo === f.shotNo && n.sha256 === f.sha256)) : false);
    checks.abSelectV2Ok = !sel2.isError && d2.ok === true && d2.selected === 'v2' && Boolean(d2.after && d2.after.videoSha256 && d2.after.videoSha256 !== v1.videoSha256) && d2.othersWavsUnchanged === true && d2.othersFramesUnchanged === true && Boolean(f2 && f2.sha256 && f2.sha256 !== v1.frameSha256) && othersOk2;
    checks.abSelectV2ReviewLog = (d2.reviewLog || []).some((r) => r.decision === 'reject' && r.targetNodeId === `shot_${shotNo}` && String(r.note || '').includes('驳回理由：第 2 镜改用抽卡 v2'));
    const v2 = { videoSha256: d2.after ? d2.after.videoSha256 : '', videoPath: d2.after ? d2.after.videoPath || '' : '', frameSha256: f2 ? f2.sha256 : '', framePath: f2 ? f2.path : '', zipSha256: d2.after ? d2.after.zipSha256 : '' };
    // 注意：成片文件名固定（video-1080p.mp4），下一步 undo 会覆盖同一文件；因此在 undo 之前立即对 v2 成片抽帧留证
    let v2FramesCheck = null;
    if (args['ffmpeg-dir'] && v2.videoPath && fs.existsSync(v2.videoPath)) {
      v2FramesCheck = extractAndCheckVideo({ videoPath: v2.videoPath, ffmpegDir: path.resolve(String(args['ffmpeg-dir'])), outDir: path.join(OUT, 'frames-check-v2'), label: 'mcp-ab-v2', shots: 6 });
      checks.v2VideoForegroundOk = v2FramesCheck.ok === true && v2FramesCheck.frames.length === 6 && v2FramesCheck.failedShots.length === 0;
      steps.push({ step: 'v2_video_foreground', ok: checks.v2VideoForegroundOk, videoSha256: v2.videoSha256, minLumaStd: v2FramesCheck.minLumaStd, minColorBuckets: v2FramesCheck.minColorBuckets });
    }
    steps.push({ step: 'ab_select_v2_apply', ok: checks.abSelectV2Ok && checks.abSelectV2ReviewLog, before: v1.videoSha256, after: v2.videoSha256, targetFrame: v2.frameSha256, targetFrameChanged: v2.frameSha256 !== v1.frameSha256 });
    if (!checks.abSelectV2Ok) throw new Error('zaowu_ab_select v2 未成功：' + JSON.stringify(d2 || sel2.raw).slice(0, 900));

    // ab-undo 回退到 v1 并回灌主片
    const undoWrong = await call('zaowu_ab_undo', { outDir: OUT, rowId: row.id, shotNo, reason: '乐观锁故意不匹配测试', expectedSha256: 'e'.repeat(64), ...ff });
    checks.undoLockRejectsStale = undoWrong.isError === true && undoWrong.data && undoWrong.data.code === 'LOCK_CONFLICT' && undoWrong.data.currentVideoSha256 === v2.videoSha256;
    const undo = await call('zaowu_ab_undo', { outDir: OUT, rowId: row.id, shotNo, reason: 'v2 亮度偏高，撤销回退 v1 重新交付', expectedSha256: v2.videoSha256, ...ff });
    const du = undo.data || {};
    const fu = du.after && Array.isArray(du.after.framesFingerprints) ? du.after.framesFingerprints[shotNo - 1] : null;
    const othersOkU = (du.after && Array.isArray(du.after.wavFingerprints) ? initial.wavs.filter((w) => w.shotNo !== shotNo).every((w) => du.after.wavFingerprints.some((n) => n.shotNo === w.shotNo && n.sha256 === w.sha256)) : false)
      && (du.after && Array.isArray(du.after.framesFingerprints) ? initial.frames.filter((f) => f.shotNo !== shotNo).every((f) => du.after.framesFingerprints.some((n) => n.shotNo === f.shotNo && n.sha256 === f.sha256)) : false);
    checks.abUndoOk = !undo.isError && du.ok === true && du.selected === 'v1' && Boolean(du.after && du.after.videoSha256 && du.after.videoSha256 !== v2.videoSha256) && du.othersWavsUnchanged === true && du.othersFramesUnchanged === true && Boolean(fu && fu.sha256 === v1.frameSha256) && othersOkU;
    checks.abUndoReviewLog = (du.reviewLog || []).some((r) => r.decision === 'reject' && r.targetNodeId === `shot_${shotNo}` && String(r.note || '').includes('驳回理由：v2 亮度偏高'));
    const vUndo = { videoSha256: du.after ? du.after.videoSha256 : '', videoPath: du.after ? du.after.videoPath || '' : '', frameSha256: fu ? fu.sha256 : '', framePath: fu ? fu.path : '', zipSha256: du.after ? du.after.zipSha256 : '' };
    steps.push({ step: 'ab_undo_apply', ok: checks.abUndoOk && checks.abUndoReviewLog, selected: du.selected, before: v2.videoSha256, after: vUndo.videoSha256, targetFrameRestoredToV1: vUndo.frameSha256 === v1.frameSha256 });
    if (!checks.abUndoOk) throw new Error('zaowu_ab_undo 未成功：' + JSON.stringify(du || undo.raw).slice(0, 900));

    // 成片抽帧对比（真机模式）：v2 成片 vs undo(v1) 成片 → 目标镜像素显著变化、其余 5 镜一致，且 undo 目标镜与 v1 帧一致
    let pixel = null; let pixelOk = true;
    if (args['ffmpeg-dir'] && v2FramesCheck && vUndo.videoPath && fs.existsSync(vUndo.videoPath)) {
      const ffDir = path.resolve(String(args['ffmpeg-dir']));
      const fgUndo = extractAndCheckVideo({ videoPath: vUndo.videoPath, ffmpegDir: ffDir, outDir: path.join(OUT, 'frames-check-undo'), label: 'mcp-ab-undo', shots: 6 });
      checks.undoVideoForegroundOk = fgUndo.ok === true && fgUndo.frames.length === 6 && fgUndo.failedShots.length === 0;
      const diffs = Array.from({ length: 6 }, (_, i) => {
        const n = String(i + 1).padStart(2, '0');
        return { shotNo: i + 1, ...compareFrameImages(path.join(OUT, 'frames-check-v2', `shot-${n}-mid.png`), path.join(OUT, 'frames-check-undo', `shot-${n}-mid.png`), { ffmpegDir: ffDir }) };
      });
      fs.writeFileSync(path.join(OUT, 'mcp-ab-v2-vs-undo-pixels.json'), JSON.stringify(diffs, null, 2) + '\n', 'utf8');
      const dTarget = diffs[shotNo - 1];
      checks.v2VsUndoTargetPixelsChanged = dTarget.changedPixelRatio >= 0.03 && dTarget.meanAbsDiff >= 2;
      checks.v2VsUndoOtherShotsUnchanged = diffs.filter((d) => d.shotNo !== shotNo).every((d) => d.changedPixelRatio <= 0.01 && d.meanAbsDiff <= 1.0);
      pixel = {
        v2Foreground: { ok: v2FramesCheck.ok, minLumaStd: v2FramesCheck.minLumaStd, minColorBuckets: v2FramesCheck.minColorBuckets, shots: v2FramesCheck.frames.map((f) => ({ shotNo: f.shotNo, ok: f.ok, lumaStd: f.lumaStd, colorBuckets: f.colorBuckets, pngBytes: f.pngBytes })) },
        undoForeground: { ok: fgUndo.ok, minLumaStd: fgUndo.minLumaStd, minColorBuckets: fgUndo.minColorBuckets, shots: fgUndo.frames.map((f) => ({ shotNo: f.shotNo, ok: f.ok, lumaStd: f.lumaStd, colorBuckets: f.colorBuckets, pngBytes: f.pngBytes })) },
        diffs, targetShotDiff: { shotNo, changedPixelRatio: dTarget.changedPixelRatio, meanAbsDiff: dTarget.meanAbsDiff },
      };
      pixelOk = Boolean(checks.v2VideoForegroundOk && checks.undoVideoForegroundOk && checks.v2VsUndoTargetPixelsChanged && checks.v2VsUndoOtherShotsUnchanged);
      steps.push({ step: 'pixel_compare_v2_vs_undo', ok: pixelOk, targetShotDiff: pixel.targetShotDiff, otherShotsMaxMeanAbsDiff: Math.max(...diffs.filter((d) => d.shotNo !== shotNo).map((d) => d.meanAbsDiff)), undoForeground: { minLumaStd: fgUndo.minLumaStd, minColorBuckets: fgUndo.minColorBuckets } });
    }

    // 导出并校验交付包
    const exp = await call('zaowu_export_pack', { outDir: OUT, rowId: row.id });
    const ed = exp.data || {};
    checks.exportOk = !exp.isError && ed.ok === true && ed.verify && ed.verify.ok === true && ed.verify.checkedCount > 0 && ed.verify.checkedCount === ed.verify.totalFilesExcludingChecksums && ed.verify.unchecked && ed.verify.unchecked.length === 0;
    const rs = ed.reviewSummary || {};
    checks.exportReviewSummary = rs.total === 7 && rs.rejects === 3 && rs.approves === 4 && rs.lastDecision === 'approve';
    checks.exportZipShaMatchesUndo = Boolean(ed.zipSha256 && ed.zipSha256 === vUndo.zipSha256);
    steps.push({ step: 'export_pack', ok: checks.exportOk && checks.exportReviewSummary, zipSha256: ed.zipSha256, verify: ed.verify, reviewSummary: rs });

    checks.requiredCoreOk = Boolean(checks.initializeOk && checks.pingOk && checks.hasAllRequiredTools && checks.everyToolHasInputSchema && checks.abSelectScopeRejected && checks.abSelectMissingReasonRejected && checks.abSelectMissingLockRejected && checks.abUndoScopeRejected && checks.abUndoMissingReasonRejected && checks.abUndoMissingLockRejected && checks.runJobOk && checks.abGenerateOk && checks.selectLockRejectsStale && checks.lockConflictNoMutation && checks.abSelectV1Ok && checks.abSelectV1ReviewLog && checks.abSelectV2Ok && checks.abSelectV2ReviewLog && checks.undoLockRejectsStale && checks.abUndoOk && checks.abUndoReviewLog && checks.exportOk && checks.exportReviewSummary && checks.exportZipShaMatchesUndo && pixelOk);
    checks.pixelChecksOk = pixelOk;
    const summary = {
      ok: checks.requiredCoreOk, mode: args.worker ? 'full-fake-worker' : 'full-real-worker', outDir: OUT, scene, shotNo,
      checks, steps, pixel,
      evidence: { initialVideoSha256: initial.videoSha256, v1, v2, undo: vUndo, exportZipSha256: ed.zipSha256, exportZipBytes: ed.zipBytes, reviewSummary: rs },
    };
    return summary;
  } finally {
    try { child.stdin.end(); } catch { /* ignore */ }
    try { child.kill(); } catch { /* ignore */ }
    fs.writeFileSync(path.join(OUT, 'mcp-server.stderr.log'), stderrBuf, 'utf8');
    await stopProc(mock);
  }
}

main().then((summary) => {
  const out = { ...summary, transcriptEvents: transcript.length, finishedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(OUT, 'mcp-ab-verify-summary.json'), JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log('MCP_AB_VERIFY_SUMMARY ' + JSON.stringify(out));
  process.exit(out.ok ? 0 : 1);
}).catch((err) => {
  try { fs.writeFileSync(path.join(OUT, 'mcp-ab-verify-error.txt'), String(err && err.stack ? err.stack : err), 'utf8'); } catch { /* ignore */ }
  console.error('MCP_AB_VERIFY_FAILED', err && err.stack ? err.stack : err);
  process.exit(1);
});
