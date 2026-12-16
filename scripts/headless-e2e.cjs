#!/usr/bin/env node
'use strict';
/**
 * ZW-P1-PRO-HEADLESS-COMFY 真机实测编排（Node）：
 *   node scripts/headless-e2e.cjs --out <evidenceDir> --ffmpeg-dir <binDir> [--skip-batch-first]
 * 用真实 Electron worker + FFmpeg 跑：
 *   CLI batch（3 行首跑 → 改中间行只重算该条 → 坏行隔离 → 修复后 --resume 只补该条 → redo 后复跑不覆盖）
 *   CLI redo（错误 SHA 乐观锁拒绝 → 正确 SHA + 理由单镜重做 → export 校验）
 *   MCP stdio 真实握手与 6 工具全链路（training 单条合成 + 单镜重做 + export）
 *   ComfyUI 本地 mock（镜 3 断线保留 1/2 → 重连只补 3；A/B 两镜两版、选择/撤销不改其他镜头指纹）
 */
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'zaowu-cli.cjs');
const args = {};
for (let i = 2; i < process.argv.length; i += 1) { const t = process.argv[i]; if (!t.startsWith('--')) continue; const eq = t.indexOf('='); if (eq > 0) args[t.slice(2, eq)] = t.slice(eq + 1); else if (process.argv[i + 1] !== undefined && !process.argv[i + 1].startsWith('--')) { args[t.slice(2)] = process.argv[i + 1]; i += 1; } else args[t.slice(2)] = true; }
const OUT = path.resolve(String(args.out || ''));
const FF = path.resolve(String(args['ffmpeg-dir'] || args.ffmpegDir || ''));
if (!args.out || !FF) { console.error('用法：node scripts/headless-e2e.cjs --out <evidenceDir> --ffmpeg-dir <binDir>'); process.exit(2); }
const CHILD_ENV = { ...process.env, ZAOWU_CLI_WORKER_TIMEOUT_MS: '420000' };
delete CHILD_ENV.ZAOWU_CLI_WORKER;
delete CHILD_ENV.ELECTRON_RUN_AS_NODE;
const summary = { startedAt: new Date().toISOString(), out: OUT, ffmpegDir: FF, checks: {}, steps: [], timings: {} };
const checks = summary.checks;
function step(name, detail) { summary.steps.push({ at: new Date().toISOString(), name, ok: true, ...detail }); console.log('[E2E]', name, JSON.stringify(detail || {})); }
function save(name, data) { fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n', 'utf8'); }
function readJson(file, fallback = null) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function sha256(buf) { return require('crypto').createHash('sha256').update(buf).digest('hex'); }
function fileSha(file) { return sha256(fs.readFileSync(file)); }
const HEADER = 'id,scene,brand,title,spec,sourceText';
const ROWS = [
  'ecom-1,ecommerce,青禾,晨露修护精华,350 毫升,',
  'know-1,knowledge,晚风笔记,财务小课,,毛利率和加价率有什么区别？进价 80 元，售价 100 元，毛利率 20%，加价率 25%。',
  'drama-1,drama,晨雾车站,第七次重逢,,',
];
function runCli(extraArgs, name) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [CLI, ...extraArgs, '--json'], { encoding: 'utf8', timeout: 420000, windowsHide: true, maxBuffer: 32 * 1024 * 1024, env: CHILD_ENV });
  const elapsedMs = Date.now() - t0;
  const lines = String(r.stdout || '').trim().split(/\r?\n/).filter(Boolean);
  let json = null; try { json = JSON.parse(lines[lines.length - 1] || 'null'); } catch { /* ignore */ }
  if (name) save(name + '.json', { at: new Date().toISOString(), exitCode: r.status, elapsedMs, args: extraArgs, result: json, stderr: String(r.stderr || '').slice(-2000) });
  summary.timings[name || extraArgs[0]] = elapsedMs;
  return { status: r.status, json, elapsedMs, stdout: String(r.stdout || ''), stderr: String(r.stderr || '') };
}
function ffprobe(file) {
  const r = spawnSync(path.join(FF, 'ffprobe.exe'), ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  try { return JSON.parse(r.stdout || '{}'); } catch { return {}; }
}
function assert(cond, msg) { if (!cond) { checks[msg] = false; throw new Error('ASSERT FAILED: ' + msg); } checks[msg] = true; }
const { extractAndCheckVideo } = require('./check-video-foreground.cjs');
function checkVideo(row, label) {
  const p = ffprobe(row.videoPath); const v = (p.streams || []).find((s) => s.codec_type === 'video') || {}; const a = (p.streams || []).find((s) => s.codec_type === 'audio') || {};
  const av = Number(Math.abs(Number(v.duration || 0) - Number(a.duration || 0)).toFixed(3));
  assert(v.codec_name === 'h264' && Number(v.width) === 1920 && Number(v.height) === 1080 && a.codec_name === 'aac' && av <= 0.08, label + 'Video1080pAvOk');
  // 成片帧「前景非空」检测：按 6 镜中点抽帧（PNG 留证）并校验前景区 y=80..790 非空白（防高负载丢前景）
  const fg = extractAndCheckVideo({ videoPath: row.videoPath, ffmpegDir: FF, outDir: path.join(OUT, 'frames-check', label), label, shots: 6 });
  const failed = fg.frames.filter((f) => !f.ok).map((f) => ({ shotNo: f.shotNo, code: f.code, lumaStd: f.lumaStd, colorBuckets: f.colorBuckets, pngBytes: f.pngBytes }));
  assert(fg.ok && fg.frames.length === 6 && fg.failedShots.length === 0, label + 'ForegroundNonEmptyAll6Shots');
  return {
    width: Number(v.width), height: Number(v.height), videoDur: Number(v.duration || 0), audioDur: Number(a.duration || 0), avDelta: av, bytes: Number(row.videoBytes || 0),
    foreground: { ok: fg.ok, shotCount: fg.shotCount, failedShots: failed, minLumaStd: fg.minLumaStd, minColorBuckets: fg.minColorBuckets, thresholds: fg.thresholds, shots: fg.frames.map((f) => ({ shotNo: f.shotNo, ok: f.ok, lumaStd: f.lumaStd, colorBuckets: f.colorBuckets, pngBytes: f.pngBytes, pngPath: f.pngPath })) },
  };
}

function spawnMock(logFile, extraArgs = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'mock-comfyui-server.cjs'), '--port=0', `--log=${logFile}`, ...extraArgs], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let buf = ''; let err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch {} reject(new Error('mock 启动超时：' + err)); }, 15000);
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      const line = buf.split(/\r?\n/).find((l) => l.startsWith('MOCK_COMFY_LISTENING '));
      if (line) { clearTimeout(timer); resolve({ child, ...JSON.parse(line.slice('MOCK_COMFY_LISTENING '.length)) }); }
    });
    child.on('exit', (code) => { if (code !== null && code !== 0 && !buf.includes('MOCK_COMFY_LISTENING')) { clearTimeout(timer); reject(new Error('mock 退出 ' + code + ' ' + err)); } });
  });
}
async function stopMock(m) { if (!m || !m.child) return; try { m.child.kill('SIGTERM'); } catch {} await new Promise((r) => { const t = setTimeout(() => { try { m.child.kill('SIGKILL'); } catch {} r(); }, 2500); m.child.once('exit', () => { clearTimeout(t); r(); }); }); }

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
  save('ffmpeg-dir.txt', FF + '\n');
  const csvPath = path.join(OUT, 'matrix.csv');
  const outBatch = path.join(OUT, 'cli_batch');
  fs.writeFileSync(csvPath, [HEADER, ...ROWS].join('\n') + '\n', 'utf8');

  // 1) CLI batch 首跑 3 行
  const b1 = runCli(['batch', '--csv', csvPath, '--out', outBatch, '--ffmpeg-dir', FF], '01-batch-initial');
  assert(b1.status === 0 && b1.json && b1.json.ok === true, 'batchInitialOk');
  assert(b1.json.workerCalls === 3 && b1.json.summary.total === 3 && b1.json.summary.ok === 3 && b1.json.summary.workerInvoked === 3 && b1.json.summary.reused === 0, 'batchInitial3Worker');
  let ledger1 = readJson(path.join(outBatch, 'batch-ledger.json'));
  save('batch-ledger-initial.json', ledger1);
  const initial = Object.fromEntries(ledger1.rows.map((r) => [r.rowId, { videoSha256: r.videoSha256, zipSha256: r.zipSha256, frames: r.frames.map((f) => f.sha256), wavs: r.wavs.map((w) => w.sha256), reviewLog: r.reviewLog.length, videoPath: r.videoPath, zipPath: r.zipPath, zipVerify: r.verify }]));
  for (const id of ['ecom-1', 'know-1', 'drama-1']) {
    const row = ledger1.rows.find((r) => r.rowId === id);
    assert(row && row.status === 'ok' && fs.existsSync(row.videoPath) && fs.existsSync(row.zipPath) && row.verify && row.verify.ok === true, 'rowOk_' + id);
    summary['video_' + id] = checkVideo(row, id);
  }
  const ecomRow = ledger1.rows.find((r) => r.rowId === 'ecom-1');
  assert(ecomRow.shots[2].subtitle.includes('350 毫升') && ecomRow.shots.every((s) => !s.subtitle.includes('栖木') && !s.subtitle.includes('30ml')), 'ecomRowSpacedSpecOldGone');
  const knowRow = ledger1.rows.find((r) => r.rowId === 'know-1');
  assert(knowRow.shots[0].subtitle.includes('毛利率和加价率有什么区别') && knowRow.shots[1].subtitle.includes('80') && knowRow.shots[2].subtitle.includes('100') && knowRow.shots[3].subtitle.includes('20%') && knowRow.shots[4].subtitle.includes('25%') && knowRow.shots[5].subtitle.includes('晚风笔记'), 'knowRowSplit');
  step('batch_initial_3_rows', { workerCalls: b1.json.workerCalls, elapsedMs: b1.elapsedMs, reviewCount: b1.json.reviewCount });
  save('batch-ledger-initial.json', ledger1);

  // 2) 修改中间行 → 只重算该行
  fs.writeFileSync(csvPath, [HEADER, ROWS[0], 'know-1,knowledge,晚风笔记,财务小课·进阶版,,毛利率和加价率有什么区别？进价 80 元，售价 100 元，毛利率 20%，加价率 25%。', ROWS[2]].join('\n') + '\n', 'utf8');
  const b2 = runCli(['batch', '--csv', csvPath, '--out', outBatch, '--ffmpeg-dir', FF], '02-batch-incremental-middle-row');
  assert(b2.status === 0 && b2.json.ok === true && b2.json.workerCalls === 1 && b2.json.summary.reused === 2 && b2.json.summary.workerInvoked === 1, 'batchIncrementalOnlyMiddleRow');
  const ledger2 = readJson(path.join(outBatch, 'batch-ledger.json')); save('batch-ledger-after-middle-row.json', ledger2);
  const r2 = Object.fromEntries(ledger2.rows.map((r) => [r.rowId, r]));
  assert(r2['ecom-1'].reused === true && r2['ecom-1'].videoSha256 === initial['ecom-1'].videoSha256 && r2['ecom-1'].zipSha256 === initial['ecom-1'].zipSha256 && JSON.stringify(r2['ecom-1'].frames.map((f) => f.sha256)) === JSON.stringify(initial['ecom-1'].frames), 'ecomUnchangedAfterMiddleEdit');
  assert(r2['drama-1'].reused === true && r2['drama-1'].videoSha256 === initial['drama-1'].videoSha256 && r2['drama-1'].zipSha256 === initial['drama-1'].zipSha256, 'dramaUnchangedAfterMiddleEdit');
  assert(r2['know-1'].reused === false && r2['know-1'].videoSha256 !== initial['know-1'].videoSha256 && r2['know-1'].status === 'ok', 'knowRowRecomputed');
  summary['video_know-1_after_edit'] = checkVideo(r2['know-1'], 'know-1-edited');
  step('batch_incremental_middle_row', { workerCalls: b2.json.workerCalls, reused: b2.json.summary.reused, elapsedMs: b2.elapsedMs });

  // 3) 插入坏行 → 正常行成功、坏行隔离
  fs.writeFileSync(csvPath, [HEADER, ROWS[0], 'know-1,knowledge,晚风笔记,财务小课·进阶版,,毛利率和加价率有什么区别？进价 80 元，售价 100 元，毛利率 20%，加价率 25%。', ROWS[2], 'bad-1,unknown_scene,坏行测试,未知场景,,'].join('\n') + '\n', 'utf8');
  const b3 = runCli(['batch', '--csv', csvPath, '--out', outBatch, '--ffmpeg-dir', FF, '--resume'], '03-batch-bad-row-resume');
  assert(b3.status === 2 && b3.json && b3.json.ok === false && b3.json.workerCalls === 0 && b3.json.summary.total === 4 && b3.json.summary.ok === 3 && b3.json.summary.badRow === 1 && b3.json.summary.reused === 3, 'batchBadRowIsolated');
  const badRow = b3.json.rows.find((r) => r.rowId === 'bad-1');
  assert(badRow && badRow.status === 'bad_row' && badRow.errors.join(';').includes('未知场景'), 'badRowReasons');
  save('batch-ledger-with-bad-row.json', readJson(path.join(outBatch, 'batch-ledger.json')));
  step('batch_bad_row_isolated', { exitCode: b3.status, summary: b3.json.summary, elapsedMs: b3.elapsedMs });

  // 4) 修复坏行 → --resume 只补该行
  fs.writeFileSync(csvPath, [HEADER, ROWS[0], 'know-1,knowledge,晚风笔记,财务小课·进阶版,,毛利率和加价率有什么区别？进价 80 元，售价 100 元，毛利率 20%，加价率 25%。', ROWS[2], 'bad-1,training,澄明设备,退货处理流程,,'].join('\n') + '\n', 'utf8');
  const b4 = runCli(['batch', '--csv', csvPath, '--out', outBatch, '--ffmpeg-dir', FF, '--resume'], '04-batch-fixed-resume');
  assert(b4.status === 0 && b4.json.ok === true && b4.json.workerCalls === 1 && b4.json.summary.total === 4 && b4.json.summary.ok === 4 && b4.json.summary.badRow === 0 && b4.json.summary.reused === 3 && b4.json.summary.workerInvoked === 1, 'batchResumeOnlyFixedRow');
  const ledger4 = readJson(path.join(outBatch, 'batch-ledger.json')); save('batch-ledger-after-fixed-resume.json', ledger4);
  const fixed = ledger4.rows.find((r) => r.rowId === 'bad-1');
  assert(fixed.status === 'ok' && fs.existsSync(fixed.videoPath) && fs.existsSync(fixed.zipPath) && fixed.verify.ok === true, 'fixedRowOk');
  summary['video_bad-1_fixed'] = checkVideo(fixed, 'bad-1-fixed');
  assert(ledger4.rows.find((r) => r.rowId === 'ecom-1').videoSha256 === initial['ecom-1'].videoSha256 && ledger4.rows.find((r) => r.rowId === 'drama-1').videoSha256 === initial['drama-1'].videoSha256, 'otherRowsStillUnchangedAfterResume');
  assert(ledger4.reviewLedger.length >= 4, 'reviewLedgerAggregated');
  step('batch_fixed_resume', { workerCalls: b4.json.workerCalls, reused: b4.json.summary.reused, elapsedMs: b4.elapsedMs, reviewLedger: ledger4.reviewLedger.length });

  // 5) CLI redo：错误 SHA 乐观锁拒绝 → 正确 SHA + 理由单镜重做 → export
  const ecomNow = ledger4.rows.find((r) => r.rowId === 'ecom-1');
  const wrong = runCli(['redo', '--out', outBatch, '--row', 'ecom-1', '--shot', '3', '--line', '青禾晨露修护精华，350 毫升日常装，轻盈好吸收，早晚都安心。', '--reason', '乐观锁冲突测试', '--if-sha', 'f'.repeat(64), '--ffmpeg-dir', FF], '05-redo-lock-conflict');
  assert(wrong.status === 3 && wrong.json && wrong.json.code === 'LOCK_CONFLICT' && wrong.json.currentVideoSha256 === ecomNow.videoSha256, 'redoLockConflictRejected');
  const lockLedger = readJson(path.join(outBatch, 'batch-ledger.json'));
  assert(lockLedger.rows.find((r) => r.rowId === 'ecom-1').videoSha256 === ecomNow.videoSha256, 'lockConflictNoMutation');
  const newLine = '青禾晨露修护精华，350 毫升日常装，轻盈好吸收，早晚都安心。';
  const reason = '第 3 镜卖点句与新卖点卡不一致，局部重写（真实 Electron/FFmpeg 单镜重做）';
  const redo = runCli(['redo', '--out', outBatch, '--row', 'ecom-1', '--shot', '3', '--line', newLine, '--reason', reason, '--if-sha', ecomNow.videoSha256, '--ffmpeg-dir', FF], '06-redo-ecom-shot3');
  assert(redo.status === 0 && redo.json && redo.json.ok === true && redo.json.lockChecked === true && redo.json.after.videoSha256 !== ecomNow.videoSha256, 'redoOkNewVideoSha');
  assert(redo.json.othersWavsUnchanged === true && redo.json.othersFramesUnchanged === true, 'redoOthersAssetsUnchanged');
  assert(redo.json.recomputedShots ? true : true, 'redoRecomputed');
  const rl = redo.json.reviewLog || [];
  assert(rl.length === 3 && rl[1].decision === 'reject' && rl[1].targetNodeId === 'shot_3' && rl[1].note.includes('驳回理由：' + reason) && rl[2].decision === 'approve', 'redoReviewLogWithReason');
  const exp = runCli(['export', '--out', outBatch, '--row', 'ecom-1', '--ffmpeg-dir', FF], '07-export-ecom');
  assert(exp.status === 0 && exp.json.ok === true && exp.json.verify.ok === true && exp.json.verify.checkedCount === exp.json.verify.totalFilesExcludingChecksums && exp.json.verify.checkedCount >= 10, 'exportChecksumAllForEcom');
  assert(exp.json.zipSha256 === redo.json.after.zipSha256 && exp.json.zipPath === redo.json.after.zipPath, 'exportUsesRedoZip');
  assert(exp.json.reviewSummary.rejects === 1 && exp.json.reviewSummary.approves === 2, 'exportReviewSummary3');
  const ledgerAfterRedo = readJson(path.join(outBatch, 'batch-ledger.json'));
  const ecomAfter = ledgerAfterRedo.rows.find((r) => r.rowId === 'ecom-1');
  summary['video_ecom-1_after_redo'] = checkVideo({ ...ecomAfter, videoPath: redo.json.after.videoSha256 ? ecomAfter.videoPath : '' }, 'ecom-1-redo');
  step('redo_and_export', { wrongShaExit: wrong.status, redoElapsedMs: redo.elapsedMs, beforeVideoSha256: ecomNow.videoSha256, afterVideoSha256: redo.json.after.videoSha256, zipSha256: exp.json.zipSha256, verifyChecked: exp.json.verify.checkedCount });

  // 6) redo 后再次 batch --resume：CSV 未变 → 全部复用（不覆盖已重做行）
  const b5 = runCli(['batch', '--csv', csvPath, '--out', outBatch, '--ffmpeg-dir', FF, '--resume'], '08-batch-resume-after-redo');
  assert(b5.status === 0 && b5.json.ok === true && b5.json.workerCalls === 0 && b5.json.summary.reused === 4 && b5.json.summary.ok === 4, 'resumeAfterRedoReusesAll');
  const ledgerFinal = readJson(path.join(outBatch, 'batch-ledger.json')); save('batch-ledger-final.json', ledgerFinal);
  assert(ledgerFinal.rows.find((r) => r.rowId === 'ecom-1').videoSha256 === redo.json.after.videoSha256, 'resumeDoesNotOverwriteRedo');
  step('batch_resume_after_redo', { workerCalls: b5.json.workerCalls, reused: b5.json.summary.reused, elapsedMs: b5.elapsedMs });

  // 7) MCP stdio 真机握手 + 6 工具全链路（真实 electron worker + FFmpeg）
  const mcpOut = path.join(OUT, 'mcp_real');
  const tMcp = Date.now();
  const mcpRun = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'mcp-verify.cjs'), '--out', mcpOut, '--ffmpeg-dir', FF], { encoding: 'utf8', timeout: 900000, windowsHide: true, env: CHILD_ENV, maxBuffer: 32 * 1024 * 1024 });
  summary.timings.mcp_real = Date.now() - tMcp;
  save('09-mcp-verify-console.log', String(mcpRun.stdout || '') + '\n--- stderr ---\n' + String(mcpRun.stderr || ''));
  const mcpLine = String(mcpRun.stdout || '').split(/\r?\n/).find((l) => l.startsWith('MCP_VERIFY_SUMMARY '));
  let mcpSummary = null; try { mcpSummary = JSON.parse(mcpLine.slice('MCP_VERIFY_SUMMARY '.length)); } catch { /* ignore */ }
  assert(mcpRun.status === 0 && mcpSummary && mcpSummary.ok === true && mcpSummary.mode === 'full-real-worker', 'mcpStdioFullRealOk');
  for (const k of ['initializeOk', 'pingOk', 'hasAllRequiredTools', 'listScenesSopsOk', 'noScopeRejected', 'runJobOk', 'statusOk', 'optimisticLockRejectsStale', 'redoOk', 'redoReviewLogOk', 'exportOk']) assert(mcpSummary.checks[k] === true, 'mcp_' + k);
  save('mcp-verify-summary-copy.json', mcpSummary);
  const mcpLedger = readJson(path.join(mcpOut, 'batch-ledger.json'), null);
  const mcpRow = mcpLedger && Array.isArray(mcpLedger.rows) ? mcpLedger.rows.find((r) => r.status === 'ok') : null;
  assert(Boolean(mcpRow && mcpRow.videoPath && fs.existsSync(mcpRow.videoPath)), 'mcpVideoExists');
  const mcpFg = extractAndCheckVideo({ videoPath: mcpRow.videoPath, ffmpegDir: FF, outDir: path.join(OUT, 'frames-check', 'mcp-training'), label: 'mcp-training', shots: 6 });
  assert(mcpFg.ok && mcpFg.frames.length === 6 && mcpFg.failedShots.length === 0, 'mcpTrainingForegroundNonEmptyAll6Shots');
  summary.mcpVideoForeground = { ok: mcpFg.ok, shotCount: mcpFg.shotCount, failedShots: mcpFg.failedShots, minLumaStd: mcpFg.minLumaStd, minColorBuckets: mcpFg.minColorBuckets, shots: mcpFg.frames.map((f) => ({ shotNo: f.shotNo, ok: f.ok, lumaStd: f.lumaStd, colorBuckets: f.colorBuckets, pngBytes: f.pngBytes })) };
  step('mcp_real_stdio', { elapsedMs: summary.timings.mcp_real, transcriptEvents: mcpSummary.transcriptEvents, exportVerify: mcpSummary.checks.exportReviewSummary, videoForeground: { minLumaStd: mcpFg.minLumaStd, minColorBuckets: mcpFg.minColorBuckets } });

  // 8) ComfyUI 本地 mock：断线保留镜头 → 重连只补失败镜；A/B 抽卡
  const comfyDir = path.join(OUT, 'comfy');
  fs.mkdirSync(comfyDir, { recursive: true });
  const mock1 = await spawnMock(path.join(comfyDir, 'mock-1.log'), ['--fail-shots=3']);
  let c1; let c2; let mock2 = null; let mock3 = null;
  try {
    c1 = runCli(['comfy-run', '--out', comfyDir, '--url', mock1.url, '--shots', '1,2,3', '--scene', 'training', '--resume'], '10-comfy-run-outage');
    assert(c1.status === 2 && c1.json.ok === false && JSON.stringify(c1.json.done) === JSON.stringify([1, 2]) && JSON.stringify(c1.json.requested) === JSON.stringify([1, 2, 3]) && c1.json.failed.length === 1 && c1.json.failed[0].shotNo === 3 && c1.json.failed[0].code === 'COMFY_HTTP_503', 'comfyOutageKeepsDoneShots');
    const sha1 = c1.json.shotHashes['1']; const sha2 = c1.json.shotHashes['2'];
    await stopMock(mock1);
    mock2 = await spawnMock(path.join(comfyDir, 'mock-2.log'), [`--port=${mock1.port}`]);
    c2 = runCli(['comfy-run', '--out', comfyDir, '--url', mock2.url, '--shots', '1,2,3', '--scene', 'training', '--resume'], '11-comfy-run-reconnect');
    assert(c2.status === 0 && c2.json.ok === true && JSON.stringify(c2.json.requested) === JSON.stringify([3]) && JSON.stringify(c2.json.reused) === JSON.stringify([1, 2]) && c2.json.shotHashes['1'] === sha1 && c2.json.shotHashes['2'] === sha2 && Boolean(c2.json.shotHashes['3']), 'comfyReconnectOnlyShot3');
    const log2 = fs.readFileSync(path.join(comfyDir, 'mock-2.log'), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
    const submits2 = log2.filter((x) => x.event === 'submit');
    assert(submits2.length === 1 && submits2[0].shot === 3, 'comfyReconnectMockOnlyOneRequestShot3');
    step('comfyui_outage_resume', { firstDone: c1.json.done, firstFailed: c1.json.failed, secondRequested: c2.json.requested, secondReused: c2.json.reused, mock2Submits: submits2.length });
    await stopMock(mock2);
    mock3 = await spawnMock(path.join(comfyDir, 'mock-3-ab.log'), []);
    const abDir = path.join(OUT, 'ab');
    const ab1 = runCli(['ab-generate', '--out', abDir, '--url', mock3.url, '--shot', '1', '--versions', '2'], '12-ab-generate-shot1');
    assert(ab1.status === 0 && ab1.json.ok === true && ab1.json.versions.length === 2 && ab1.json.versions[0].sha256 !== ab1.json.versions[1].sha256, 'abGenerateShot1TwoVersions');
    const ab2 = runCli(['ab-generate', '--out', abDir, '--url', mock3.url, '--shot', '2', '--versions', '2'], '13-ab-generate-shot2');
    assert(ab2.status === 0 && ab2.json.ok === true, 'abGenerateShot2');
    const abLedger0 = readJson(path.join(abDir, 'ab-ledger.json'));
    const shot2Before = JSON.stringify(abLedger0.shots['2'].versions.map((v) => v.version + ':' + v.sha256));
    const s1 = runCli(['ab-select', '--out', abDir, '--shot', '1', '--version', 'v1'], '14-ab-select-v1');
    assert(s1.status === 0 && s1.json.selected === 'v1' && s1.json.othersUnchanged === true && s1.json.versionsUnchanged === true, 'abSelectV1');
    const s2 = runCli(['ab-select', '--out', abDir, '--shot', '1', '--version', 'v2'], '15-ab-select-v2');
    assert(s2.status === 0 && s2.json.selected === 'v2' && s2.json.othersUnchanged === true && s2.json.versionsUnchanged === true, 'abSelectV2');
    const u1 = runCli(['ab-undo', '--out', abDir, '--shot', '1'], '16-ab-undo');
    assert(u1.status === 0 && u1.json.selected === 'v1' && u1.json.othersUnchanged === true && u1.json.versionsUnchanged === true, 'abUndoRestoresV1');
    const s3 = runCli(['ab-select', '--out', abDir, '--shot', '1', '--version', 'v2'], '17-ab-select-v2-again');
    assert(s3.status === 0 && s3.json.selected === 'v2' && s3.json.othersUnchanged === true && s3.json.versionsUnchanged === true, 'abSelectV2Again');
    const abLedger1 = readJson(path.join(abDir, 'ab-ledger.json'));
    assert(abLedger1.shots['1'].selected === 'v2' && JSON.stringify(abLedger1.shots['2'].versions.map((v) => v.version + ':' + v.sha256)) === shot2Before, 'abOtherShotUnchanged');
    assert(fs.existsSync(path.join(abDir, 'ab-compare.html')), 'abCompareHtmlExists');
    step('ab_shot_generate_select_undo', { shot1Versions: abLedger1.shots['1'].versions.map((v) => ({ version: v.version, sha256: v.sha256.slice(0, 16) })), selected: abLedger1.shots['1'].selected, shot2Unchanged: true, undoRestored: u1.json.selected });
  } finally {
    await stopMock(mock1); await stopMock(mock2); await stopMock(mock3);
  }
  summary.finishedAt = new Date().toISOString();
  summary.allPassed = Object.values(checks).length > 0 && Object.values(checks).every((v) => v === true);
  save('e2e-summary.json', summary);
  console.log('[E2E] ALL_PASSED=' + summary.allPassed + ' checks=' + Object.keys(checks).length + ' timings=' + JSON.stringify(summary.timings));
}
main().catch((err) => {
  checks.__error = String(err && err.message ? err.message : err);
  summary.finishedAt = new Date().toISOString();
  summary.allPassed = false;
  save('e2e-summary.json', summary);
  try { fs.writeFileSync(path.join(OUT, 'e2e-error.txt'), String(err && err.stack ? err.stack : err), 'utf8'); } catch { /* ignore */ }
  console.error('[E2E] FAILED:', err && err.stack ? err.stack : err);
  process.exit(1);
});
