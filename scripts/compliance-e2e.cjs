#!/usr/bin/env node
'use strict';
/**
 * 企业级合规预检阻断 + 单镜素材回灌撤销 + 视觉零遮挡 真机 E2E 编排（Node）：
 *   node scripts/compliance-e2e.cjs --out <evidenceDir> --ffmpeg-dir <binDir> [--skip-mcp] [--skip-ab]
 * 用真实 Electron worker + 私有 FFmpeg + 本地 mock ComfyUI 跑：
 *   合规只读预检（内置词库 + 自定义词表）
 *   → strict 违规行 compose 阻断（exit 2 COMPLIANCE_BLOCKED，不创建任何产物）
 *   → warn 违规行 compose 通过并导出（15 文件 / checksums 14/14，含 warn compliance-report.json，HTML 合规预检摘要）
 *   → strict 合规行首片合成（1080P H.264+AAC，6 镜前景非空）
 *   → redo strict 违规台词阻断（不改 row-result / 不调 worker）→ 改合规词通过（只重做该镜）
 *   → A/B：违规行 ab-apply strict 阻断 → main 生成两版 → ab-select v2 --apply 回灌（抽帧像素对比）→ ab-undo --apply 回退 v1 → 导出 15 文件 / 14/14（pass 报告，含免责声明）
 *   → 真实批量两行 strict：违规行隔离为 compliance_blocked（不调 worker、无行产物），合规行正常出片并导出 15 文件 / 14/14
 *   → Electron 视觉校验：.e-callout 与 .shot-asset 间隙 18.34px、徽章区域逐像素零差异、底边 744 ≤ 790
 *   → MCP stdio 真机合规闭环（scripts/mcp-compliance-verify.cjs）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const JSZip = require('jszip');
const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'zaowu-cli.cjs');
const { extractAndCheckVideo } = require('./check-video-foreground.cjs');
const { compareFrameImages } = require('./compare-frame-pixels.cjs');
const { RULE_VERSION } = require('../shared/compliance-guard.cjs');

const args = {};
for (let i = 2; i < process.argv.length; i += 1) {
  const t = process.argv[i]; if (!t.startsWith('--')) continue;
  const eq = t.indexOf('=');
  if (eq > 0) args[t.slice(2, eq)] = t.slice(eq + 1);
  else if (process.argv[i + 1] !== undefined && !process.argv[i + 1].startsWith('--')) { args[t.slice(2)] = process.argv[i + 1]; i += 1; } else args[t.slice(2)] = true;
}
const OUT = path.resolve(String(args.out || ''));
const FF = path.resolve(String(args['ffmpeg-dir'] || args.ffmpegDir || ''));
if (!args.out || !FF) { console.error('用法：node scripts/compliance-e2e.cjs --out <evidenceDir> --ffmpeg-dir <binDir> [--skip-mcp] [--skip-ab]'); process.exit(2); }
const CHILD_ENV = { ...process.env, ZAOWU_CLI_WORKER_TIMEOUT_MS: '600000' };
delete CHILD_ENV.ZAOWU_CLI_WORKER;
delete CHILD_ENV.ELECTRON_RUN_AS_NODE;
const summary = { startedAt: new Date().toISOString(), out: OUT, ffmpegDir: FF, checks: {}, steps: [], timings: {} };
const checks = summary.checks;
const BAD_LINE2 = '全网最低价，根治干燥，100%有效！';
const GOOD_LINE2 = '换季干燥，换一套温和护理，早晚都安心。';

function save(name, data) { fs.mkdirSync(path.dirname(path.join(OUT, name)), { recursive: true }); fs.writeFileSync(path.join(OUT, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n', 'utf8'); }
function readJson(file, fallback = null) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function fileSha(file) { return sha256(fs.readFileSync(file)); }
function assert(cond, msg) { if (!cond) { checks[msg] = false; throw new Error('ASSERT FAILED: ' + msg); } checks[msg] = true; }
function step(name, detail) { summary.steps.push({ at: new Date().toISOString(), name, ok: true, ...detail }); console.log('[COMPLIANCE-E2E]', name, JSON.stringify(detail || {})); }
function runCli(extraArgs, name) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [CLI, ...extraArgs, '--json'], { encoding: 'utf8', timeout: 600000, windowsHide: true, maxBuffer: 32 * 1024 * 1024, env: CHILD_ENV });
  const elapsedMs = Date.now() - t0;
  const lines = String(r.stdout || '').trim().split(/\r?\n/).filter(Boolean);
  let json = null; try { json = JSON.parse(lines[lines.length - 1] || 'null'); } catch { /* ignore */ }
  if (name) save(name + '.json', { at: new Date().toISOString(), exitCode: r.status, elapsedMs, args: extraArgs, result: json, stderr: String(r.stderr || '').slice(-2000) });
  summary.timings[name || extraArgs[0]] = elapsedMs;
  return { status: r.status, json, elapsedMs, stdout: String(r.stdout || ''), stderr: String(r.stderr || '') };
}
function ffprobe(file) {
  const exe = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';
  const r = spawnSync(path.join(FF, exe), ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  try { return JSON.parse(r.stdout || '{}'); } catch { return {}; }
}
function checkVideo(videoPath, videoBytes, label) {
  const p = ffprobe(videoPath); const v = (p.streams || []).find((s) => s.codec_type === 'video') || {}; const a = (p.streams || []).find((s) => s.codec_type === 'audio') || {};
  const av = Number(Math.abs(Number(v.duration || 0) - Number(a.duration || 0)).toFixed(3));
  assert(v.codec_name === 'h264' && Number(v.width) === 1920 && Number(v.height) === 1080 && a.codec_name === 'aac' && av <= 0.08, label + 'Video1080pAvOk');
  const fg = extractAndCheckVideo({ videoPath, ffmpegDir: FF, outDir: path.join(OUT, 'frames-check', label), label, shots: 6 });
  assert(fg.ok && fg.frames.length === 6 && fg.failedShots.length === 0, label + 'ForegroundNonEmptyAll6Shots');
  return {
    width: Number(v.width), height: Number(v.height), videoDur: Number(v.duration || 0), audioDur: Number(a.duration || 0), avDelta: av, bytes: Number(videoBytes || 0),
    foreground: { ok: fg.ok, shotCount: fg.shotCount, failedShots: fg.failedShots, minLumaStd: fg.minLumaStd, minColorBuckets: fg.minColorBuckets, thresholds: fg.thresholds, shots: fg.frames.map((f) => ({ shotNo: f.shotNo, ok: f.ok, lumaStd: f.lumaStd, colorBuckets: f.colorBuckets, pngPath: f.pngPath })) },
  };
}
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
    if (sha256(await f.async('nodebuffer')) !== m[1].toLowerCase()) errors.push('mismatch ' + m[2]);
  }
  const unchecked = names.filter((n) => n !== 'checksums.txt' && !checked.includes(n));
  const report = zip.file('compliance-report.json') ? JSON.parse(await zip.file('compliance-report.json').async('string')) : null;
  const html = zip.file('acceptance-report.html') ? await zip.file('acceptance-report.html').async('string') : '';
  return { zipSha256: sha256(buf), zipBytes: buf.length, files: names.sort(), fileCount: names.length, checksumLines: lines.length, checkedCount: checked.length, unchecked, errors, checksumsOk: errors.length === 0 && unchecked.length === 0 && checked.length === names.length - 1, complianceReport: report, html, htmlHasSection: html.includes('合规预检摘要'), htmlHasPass: html.includes('词库筛查通过：未命中词库词条（仅为词库筛查，未命中不代表合规）') && html.includes('data-compliance-disclaimer'), htmlHasWarn: html.includes('词库筛查提示'), htmlHasDisclaimer: html.includes('未命中不代表合规') && html.includes('不构成法律意见') };
}
function spawnMock(logFile) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'mock-comfyui-server.cjs'), '--port=0', `--log=${logFile}`], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let buf = ''; let err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } reject(new Error('mock 启动超时：' + err)); }, 15000);
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      const line = buf.split(/\r?\n/).find((l) => l.startsWith('MOCK_COMFY_LISTENING '));
      if (line) { clearTimeout(timer); resolve({ child, ...JSON.parse(line.slice('MOCK_COMFY_LISTENING '.length)) }); }
    });
    child.on('exit', (code) => { if (code !== null && code !== 0 && !buf.includes('MOCK_COMFY_LISTENING')) { clearTimeout(timer); reject(new Error('mock 退出 ' + code + ' ' + err)); } });
  });
}
async function stopMock(m) { if (!m || !m.child) return; try { m.child.kill('SIGTERM'); } catch { /* ignore */ } await new Promise((r) => { const t = setTimeout(() => { try { m.child.kill('SIGKILL'); } catch { /* ignore */ } r(); }, 2500); m.child.once('exit', () => { clearTimeout(t); r(); }); }); }

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
  save('ffmpeg-dir.txt', FF + '\n');
  const badRow = { id: 'ab-warn', scene: 'ecommerce', brand: '青禾', title: '晨露修护精华', spec: '350 毫升', line2: BAD_LINE2 };
  const goodRow = { id: 'ab-1', scene: 'ecommerce', brand: '青禾', title: '晨露修护精华', spec: '350 毫升' };
  const badRowFile = path.join(OUT, 'row-bad.json'); const goodRowFile = path.join(OUT, 'row-good.json');
  fs.writeFileSync(badRowFile, JSON.stringify(badRow, null, 2) + '\n', 'utf8');
  fs.writeFileSync(goodRowFile, JSON.stringify(goodRow, null, 2) + '\n', 'utf8');

  // 1) 合规只读预检（内置词库 + 自定义词表）
  const badReportFile = path.join(OUT, 'compliance-report-bad.json');
  const chk = runCli(['compliance-check', '--row', '@' + badRowFile, '--compliance-mode', 'strict', '--report-out', badReportFile], '01a-compliance-check-bad');
  assert(chk.status === 0 && chk.json && chk.json.ok === true && chk.json.blocked === true, 'complianceCheckBadBlocked');
  assert(chk.json.compliance && chk.json.compliance.ruleVersion === RULE_VERSION && chk.json.compliance.hits.length === 3 && chk.json.compliance.hits.map((h) => h.word).join('|') === '全网最低|根治|100%有效', 'complianceCheckBadHits');
  assert(chk.json.compliance.manualFixRequiredCount === 3 && chk.json.compliance.autoFixableCount === 0, 'complianceCheckBadManualOnly');
  assert(chk.json.compliance.hits.every((h) => h.action === 'manual' && h.autoFix === false && h.suggestion === '' && typeof h.handFixHint === 'string' && h.handFixHint.length > 10 && h.handFixHint.includes('手改')), 'complianceCheckBadManualHints');
  assert(chk.json.suggestions && chk.json.suggestions.length === 1 && chk.json.suggestions[0].field === 'line2' && chk.json.suggestions[0].changed === false && chk.json.suggestions[0].after === chk.json.suggestions[0].before && chk.json.suggestions[0].autoChanges.length === 0 && chk.json.suggestions[0].manualChanges.length === 3, 'complianceCheckBadNoAutoRewrite');
  assert(typeof chk.json.compliance.disclaimer === 'string' && chk.json.compliance.disclaimer.includes('未命中不代表合规') && chk.json.compliance.summaryText.includes('未命中不代表合规'), 'complianceCheckBadDisclaimer');
  for (const bad of ['高性价比优选', '用户反馈良好', '舒缓改善', '国标级品质', '销量靠前']) assert(!chk.stdout.includes(bad), 'complianceCheckBadNoBackstopSuggestion_' + bad);
  assert(fs.existsSync(badReportFile) && readJson(badReportFile).status === 'blocked' && readJson(badReportFile).manualFixRequiredCount === 3, 'complianceCheckReportFileWritten');
  const dictFile = path.join(OUT, 'custom-legal-dict.json');
  save('custom-legal-dict.json', { version: 'e2e-legal', add: [
    { word: '顶奢', category: 'custom', level: 'block', suggestion: '高阶' },
    { word: '神价', category: 'promo', categoryLabel: '促销词', level: 'warn', autoFix: true, suggestion: '日常价', scenes: ['ecommerce'] },
  ], disabledCategories: ['finance'] });
  const chkDict = runCli(['compliance-check', '--row-json', JSON.stringify({ id: 'd1', scene: 'ecommerce', line1: '顶奢体验，保本高收益，神价', line2: 'x', line3: 'y', line4: 'z', line5: 'w', line6: 'v' }), '--compliance-mode', 'strict', '--compliance-dict', dictFile], '01b-compliance-check-custom-dict');
  const dictHits = chkDict.json && chkDict.json.compliance ? chkDict.json.compliance.hits || [] : [];
  assert(chkDict.status === 0 && chkDict.json.blocked === true && chkDict.json.compliance.ruleVersion === `${RULE_VERSION}+e2e-legal` && dictHits.length === 2, 'complianceCheckCustomDictHits');
  assert(dictHits.some((h) => h.word === '顶奢' && h.action === 'manual' && h.autoFix === false && h.suggestion === '' && typeof h.handFixHint === 'string' && h.handFixHint.length > 10), 'complianceCheckCustomManualDefault');
  assert(dictHits.some((h) => h.word === '神价' && h.action === 'auto' && h.autoFix === true && h.suggestion === '日常价' && h.categoryLabel === '促销词'), 'complianceCheckCustomExplicitAutoOnly');
  assert(chkDict.json.suggestions[0].after === '顶奢体验，保本高收益，日常价' && !dictHits.some((h) => h.category === 'finance') && !chkDict.stdout.includes('高阶'), 'complianceCheckCustomDictSafeOnly');
  step('compliance_check_readonly', { badHits: chk.json.compliance.hits.map((h) => h.word), manual: chk.json.compliance.manualFixRequiredCount, auto: chk.json.compliance.autoFixableCount, ruleVersion: chk.json.compliance.ruleVersion, customRuleVersion: chkDict.json.compliance.ruleVersion, customAfter: chkDict.json.suggestions[0].after });

  // 2) strict 违规行 compose：阻断且不创建 outDir
  const strictOut = path.join(OUT, 'strict-blocked');
  const blocked = runCli(['compose', '--out', strictOut, '--row', '@' + badRowFile, '--compliance-mode', 'strict', '--ffmpeg-dir', FF], '02-strict-blocked');
  assert(blocked.status === 2 && blocked.json && blocked.json.ok === false && blocked.json.code === 'COMPLIANCE_BLOCKED' && blocked.json.compliance.status === 'blocked', 'composeStrictBlocked');
  assert(Array.isArray(blocked.json.suggestions) && blocked.json.suggestions.length === 1 && blocked.json.suggestions[0].changed === false && blocked.json.suggestions[0].after === blocked.json.suggestions[0].before && blocked.json.suggestions[0].manualChanges.length === 3, 'composeStrictBlockedSuggestionsManualOnly');
  assert(blocked.json.compliance.manualFixRequiredCount === 3 && blocked.json.compliance.autoFixableCount === 0 && blocked.json.compliance.disclaimer.includes('未命中不代表合规'), 'composeStrictBlockedManualAndDisclaimer');
  for (const bad of ['高性价比优选', '用户反馈良好', '舒缓改善', '国标级品质', '销量靠前']) assert(!blocked.stdout.includes(bad), 'composeStrictBlockedNoBackstop_' + bad);
  assert(!fs.existsSync(strictOut), 'composeStrictBlockedWroteNothing');
  step('strict_blocked_no_files', { exit: blocked.status, code: blocked.json.code, outDirExists: fs.existsSync(strictOut), hits: blocked.json.compliance.hits.map((h) => h.word) });

  // 3) warn 违规行 compose 通过 + 导出含 warn 合规报告的验收包
  const warnOut = path.join(OUT, 'warn-run');
  const warnCompose = runCli(['compose', '--out', warnOut, '--row', '@' + badRowFile, '--compliance-mode', 'warn', '--ffmpeg-dir', FF], '03-warn-compose');
  assert(warnCompose.status === 0 && warnCompose.json && warnCompose.json.ok === true && warnCompose.json.row.compliance.status === 'warn' && warnCompose.json.row.compliance.totalHits === 3, 'warnComposeAllowedWithReport');
  const wr = warnCompose.json.row;
  summary.video_warn = checkVideo(wr.videoPath, wr.videoBytes, 'warn');
  assert(summary.video_warn.foreground.ok === true, 'warnVideoForegroundOk');
  const warnSha = wr.videoSha256; const warnRunId = wr.runId;
  const warnExport = runCli(['export', '--out', warnOut, '--row', 'ab-warn', '--ffmpeg-dir', FF], '04-warn-export');
  assert(warnExport.status === 0 && warnExport.json.ok === true && warnExport.json.verify.ok === true, 'warnExportOk');
  assert(warnExport.json.verify.checkedCount === 14 && warnExport.json.verify.totalFilesExcludingChecksums === 14 && warnExport.json.verify.unchecked.length === 0 && warnExport.json.verify.errors.length === 0, 'warnExportChecksums14of14');
  const warnZip = await inspectZip(warnExport.json.zipPath);
  save('warn-zip-inspection.json', { ...warnZip, html: undefined });
  assert(warnZip.fileCount === 15 && warnZip.checkedCount === 14 && warnZip.checksumsOk === true, 'warnZipIndependentChecksumsOk');
  assert(warnZip.complianceReport && warnZip.complianceReport.status === 'warn' && warnZip.complianceReport.totalHits === 3 && warnZip.complianceReport.hits.length === 3 && warnZip.complianceReport.manualFixRequiredCount === 3 && warnZip.complianceReport.autoFixableCount === 0 && String(warnZip.complianceReport.disclaimer || '').includes('未命中不代表合规'), 'warnZipComplianceReportWarnManualOnly');
  assert(warnZip.htmlHasSection && warnZip.htmlHasWarn && warnZip.htmlHasDisclaimer && warnZip.html.includes('全网最低') && warnZip.html.includes('根治') && warnZip.html.includes('需按证据手改') && warnZip.htmlHasPass === false, 'warnZipAcceptanceHtmlWarnSummary');
  for (const bad of ['高性价比优选', '用户反馈良好', '舒缓改善', '国标级品质', '销量靠前', '合规预检通过']) assert(!warnZip.html.includes(bad), 'warnZipHtmlNoBackstopOrPassWording_' + bad);
  step('warn_compose_and_export', { elapsedMs: warnCompose.elapsedMs, videoSha256: warnSha, compliance: wr.compliance.status, hits: wr.compliance.totalHits, zipSha256: warnExport.json.zipSha256, checked: '14/14', zipFiles: warnZip.fileCount, zipReportStatus: warnZip.complianceReport.status, htmlWarnSummary: true });

  // 4) strict 合规行首片合成
  const mainDir = path.join(OUT, 'main');
  const mainCompose = runCli(['compose', '--out', mainDir, '--row', '@' + goodRowFile, '--compliance-mode', 'strict', '--ffmpeg-dir', FF], '05-main-compose-strict');
  assert(mainCompose.status === 0 && mainCompose.json && mainCompose.json.ok === true && mainCompose.json.row.compliance.status === 'pass' && mainCompose.json.row.compliance.totalHits === 0, 'mainComposeStrictPass');
  const r0 = mainCompose.json.row;
  const base = { videoSha256: r0.videoSha256, videoPath: r0.videoPath, videoBytes: r0.videoBytes, frames: r0.framesFingerprints, wavs: r0.wavFingerprints, runId: r0.runId };
  summary.video_base = checkVideo(base.videoPath, base.videoBytes, 'base');
  assert(summary.video_base.foreground.ok === true, 'mainBaseVideoForegroundOk');
  step('main_compose_strict', { elapsedMs: mainCompose.elapsedMs, videoSha256: base.videoSha256, videoBytes: base.videoBytes, compliance: r0.compliance.status, foreground: { minLumaStd: summary.video_base.foreground.minLumaStd, minColorBuckets: summary.video_base.foreground.minColorBuckets } });

  // 5) redo strict 违规台词阻断（不改 row-result / 不调 worker）→ 合规改词通过
  const rowFileMain = path.join(mainDir, 'row-result.json');
  const rowBefore = fs.readFileSync(rowFileMain, 'utf8'); const jobsBefore = fs.readdirSync(path.join(mainDir, 'jobs')).length;
  const redoBlocked = runCli(['redo', '--out', mainDir, '--row', 'ab-1', '--shot', '2', '--line', BAD_LINE2, '--reason', '违规台词严格合规阻断验证', '--if-sha', base.videoSha256, '--compliance-mode', 'strict', '--ffmpeg-dir', FF], '06-redo-strict-blocked');
  assert(redoBlocked.status === 2 && redoBlocked.json.code === 'COMPLIANCE_BLOCKED' && redoBlocked.json.compliance.status === 'blocked', 'redoStrictBlocked');
  assert(fs.readFileSync(rowFileMain, 'utf8') === rowBefore, 'redoStrictBlockedNoRowResultChange');
  assert(fs.readdirSync(path.join(mainDir, 'jobs')).length === jobsBefore, 'redoStrictBlockedNoWorkerCall');
  const redoGood = runCli(['redo', '--out', mainDir, '--row', 'ab-1', '--shot', '2', '--line', GOOD_LINE2, '--reason', '改成合规卖点句并局部重做', '--if-sha', base.videoSha256, '--compliance-mode', 'strict', '--ffmpeg-dir', FF], '07-redo-strict-good');
  assert(redoGood.status === 0 && redoGood.json.ok === true && redoGood.json.compliance.status === 'pass' && redoGood.json.after.videoSha256 !== base.videoSha256, 'redoStrictGoodPass');
  assert(redoGood.json.othersWavsUnchanged === true && redoGood.json.othersFramesUnchanged === true, 'redoStrictGoodOnlyTargetChanged');
  const liveFrames = redoGood.json.after.framesFingerprints; const liveSha = redoGood.json.after.videoSha256;
  assert(liveFrames[1].sha256 !== base.frames[1].sha256 && liveFrames[1].path.includes('scene-ecommerce-shot-02.png'), 'redoStrictGoodTargetFrameChanged');
  const liveVideoPath = redoGood.json.after.videoPath;
  summary.video_live = checkVideo(liveVideoPath, redoGood.json.after.videoBytes || r0.videoBytes, 'live');
  step('redo_strict_blocked_then_good', { blockedCode: redoBlocked.json.code, blockedNoMutation: true, goodElapsedMs: redoGood.elapsedMs, liveVideoSha256: liveSha, targetFrameSha256: liveFrames[1].sha256, othersWavsUnchanged: true, othersFramesUnchanged: true });

  // 6) A/B：违规行 ab-apply strict 阻断 → main 生成两版 → v2 回灌 → undo 回退 v1
  const mock = await spawnMock(path.join(OUT, 'mock-comfy.log'));
  let v2Info = null; let undoInfo = null; let exportInfo = null;
  try {
    if (!args['skip-ab']) {
      const warnAb = runCli(['ab-apply', '--out', warnOut, '--row', 'ab-warn', '--shot', '2', '--reason', '违规行回灌严格阻断验证', '--if-sha', warnSha, '--compliance-mode', 'strict', '--ffmpeg-dir', FF], '08a-ab-apply-strict-blocked');
      assert(warnAb.status === 2 && warnAb.json.code === 'COMPLIANCE_BLOCKED' && warnAb.json.compliance.status === 'blocked', 'abApplyStrictBlocked');
      assert(!fs.existsSync(path.join(warnOut, 'ab-ledger.json')), 'abApplyStrictBlockedNoLedger');
      const g = runCli(['ab-generate', '--out', mainDir, '--url', mock.url, '--shot', '2', '--versions', '2', '--scene', 'ecommerce', '--brand', goodRow.brand, '--title', goodRow.title], '08b-ab-generate');
      assert(g.status === 0 && g.json.ok === true && g.json.versions.length === 2 && g.json.versions[0].sha256 !== g.json.versions[1].sha256, 'abGenerateTwoVersions');
      const matDiff = compareFrameImages(g.json.versions[0].file, g.json.versions[1].file, { ffmpegDir: FF });
      assert(matDiff.changedPixelRatio >= 0.2 && matDiff.meanAbsDiff >= 8, 'abMaterialVersionsDistinct');
      const selOnly = runCli(['ab-select', '--out', mainDir, '--shot', '2', '--version', 'v1'], '08c-ab-select-v1-pointer');
      assert(selOnly.status === 0 && selOnly.json.selected === 'v1', 'abSelectV1PointerOk');
      const sel2 = runCli(['ab-select', '--out', mainDir, '--shot', '2', '--version', 'v2', '--apply', '--row', 'ab-1', '--reason', '第 2 镜换用 A/B v2 素材', '--if-sha', liveSha, '--compliance-mode', 'strict', '--ffmpeg-dir', FF], '09-ab-select-v2-apply');
      assert(sel2.status === 0 && sel2.json.ok === true && sel2.json.selected === 'v2' && sel2.json.applied && sel2.json.applied.version === 'v2' && sel2.json.compliance.status === 'pass', 'abSelectV2ApplyStrictPass');
      assert(sel2.json.applied.compliance && sel2.json.applied.compliance.status === 'pass', 'abSelectV2AppliedCompliancePass');
      assert(sel2.json.othersWavsUnchanged === true && sel2.json.othersFramesUnchanged === true && sel2.json.targetFrameChanged === true, 'abSelectV2OnlyTargetChanged');
      assert(sel2.json.applied.shotAsset && sel2.json.applied.shotAsset.frameForeground && sel2.json.applied.shotAsset.frameForeground.ok === true && sel2.json.applied.shotAsset.ttsCallsDelta === 0 && sel2.json.applied.shotAsset.reusedShots === 5, 'abSelectV2ForegroundGuardZeroTts');
      const f2 = sel2.json.after.framesFingerprints[1]; const v2Sha = sel2.json.after.videoSha256;
      assert(f2.assetVersion === 'v2' && f2.sha256 !== liveFrames[1].sha256 && fs.existsSync(f2.path) && fileSha(f2.path) === f2.sha256, 'abSelectV2TargetFrameFileOk');
      const rl2 = sel2.json.reviewLog || [];
      assert(rl2.length === 5 && rl2[3].decision === 'reject' && rl2[3].targetNodeId === 'shot_2' && String(rl2[3].note).includes('驳回理由：第 2 镜换用 A/B v2 素材') && rl2[4].decision === 'approve', 'abSelectV2ReviewLogWithReason');
      for (let i = 0; i < 6; i += 1) { if (i === 1) continue; assert(sel2.json.after.framesFingerprints[i].sha256 === liveFrames[i].sha256, 'abSelectV2OtherFrameUnchanged_' + (i + 1)); assert(sel2.json.after.wavFingerprints[i].sha256 === base.wavs[i].sha256, 'abSelectV2OtherWavUnchanged_' + (i + 1)); }
      summary.video_ab_v2 = checkVideo(sel2.json.after.videoPath, sel2.json.after.videoBytes, 'ab-v2');
      assert(summary.video_ab_v2.foreground.ok === true, 'abV2VideoForegroundOk');
      // 抽帧像素对比：live vs v2，目标镜显著变化、其余 5 镜一致
      const midPaths = (label) => Array.from({ length: 6 }, (_, i) => path.join(OUT, 'frames-check', label, `shot-${String(i + 1).padStart(2, '0')}-mid.png`));
      const fLive = midPaths('live'); const fV2 = midPaths('ab-v2');
      const diff = fLive.map((p, i) => ({ shotNo: i + 1, ...compareFrameImages(p, fV2[i], { ffmpegDir: FF }) }));
      save('pixel-diff/live-vs-ab-v2.json', diff);
      assert(diff[1].changedPixelRatio >= 0.03 && diff[1].meanAbsDiff >= 2, 'abV2TargetShotPixelsChanged');
      assert(diff.filter((d) => d.shotNo !== 2).every((d) => d.changedPixelRatio <= 0.01 && d.meanAbsDiff <= 1.0), 'abV2OtherShotsPixelsUnchanged');
      v2Info = { videoSha256: v2Sha, videoPath: sel2.json.after.videoPath, targetFramePath: f2.path, targetFrameSha256: f2.sha256, baseFramePath: f2.basePath || liveFrames[1].path, targetPixelDiff: { changedPixelRatio: diff[1].changedPixelRatio, meanAbsDiff: diff[1].meanAbsDiff } };
      // 再回灌 v1（为 undo 提供可回退的上一版素材帧）
      const sel1 = runCli(['ab-select', '--out', mainDir, '--shot', '2', '--version', 'v1', '--apply', '--row', 'ab-1', '--reason', '先回灌 v1 作为回退基线', '--if-sha', v2Sha, '--compliance-mode', 'strict', '--ffmpeg-dir', FF], '10-ab-select-v1-apply');
      assert(sel1.status === 0 && sel1.json.ok === true && sel1.json.selected === 'v1' && sel1.json.applied.version === 'v1' && sel1.json.compliance.status === 'pass', 'abSelectV1ApplyStrictPass');
      const v1Sha = sel1.json.after.videoSha256; const f1 = sel1.json.after.framesFingerprints[1];
      assert(f1.assetVersion === 'v1' && f1.sha256 !== f2.sha256 && f1.sha256 !== liveFrames[1].sha256, 'abSelectV1TargetFrameNew');
      summary.video_ab_v1 = checkVideo(sel1.json.after.videoPath, sel1.json.after.videoBytes, 'ab-v1');
      // 再切到 v2（使 undoStack=[v1] 且当前为 v2）→ 再 undo 回退 v1，核对目标镜帧与抽帧恢复 v1
      const s2again = runCli(['ab-select', '--out', mainDir, '--shot', '2', '--version', 'v2', '--apply', '--row', 'ab-1', '--reason', '再次回灌 v2 以验证撤销回退', '--if-sha', v1Sha, '--compliance-mode', 'strict', '--ffmpeg-dir', FF], '11-ab-select-v2-again');
      assert(s2again.status === 0 && s2again.json.applied.version === 'v2' && s2again.json.after.videoSha256 === v2Sha, 'abSelectV2AgainSameVideoSha');
      const undo = runCli(['ab-undo', '--out', mainDir, '--shot', '2', '--apply', '--row', 'ab-1', '--reason', '撤销 v2 回退 v1 素材', '--if-sha', v2Sha, '--compliance-mode', 'strict', '--ffmpeg-dir', FF], '12-ab-undo-apply');
      assert(undo.status === 0 && undo.json.ok === true && undo.json.selected === 'v1' && undo.json.undo.selected === 'v1' && undo.json.applied.version === 'v1', 'abUndoApplyStrictPass');
      assert(undo.json.compliance.status === 'pass' && undo.json.after.videoSha256 === v1Sha, 'abUndoVideoMatchesV1Exactly');
      assert(undo.json.after.framesFingerprints[1].sha256 === f1.sha256 && undo.json.after.framesFingerprints[1].assetVersion === 'v1', 'abUndoRestoresV1FrameAsset');
      assert(undo.json.othersWavsUnchanged === true && undo.json.othersFramesUnchanged === true, 'abUndoOnlyTargetChanged');
      summary.video_ab_undo = checkVideo(undo.json.after.videoPath, undo.json.after.videoBytes, 'ab-undo');
      undoInfo = { videoSha256: undo.json.after.videoSha256, targetFrameSha256: undo.json.after.framesFingerprints[1].sha256, targetFramePath: undo.json.after.framesFingerprints[1].path };
      step('ab_v2_v1_undo', { v2VideoSha256: v2Sha, v2TargetPixelDiff: v2Info.targetPixelDiff, v1VideoSha256: v1Sha, undoVideoSha256: undo.json.after.videoSha256, undoMatchesV1: undo.json.after.videoSha256 === v1Sha, undoFrameSha256: undoInfo.targetFrameSha256, foregroundMinLumaStd: summary.video_ab_undo.foreground.minLumaStd });

      // 7) 导出 pass 包（15 文件 / 14/14，含 pass 合规报告；ZIP 内 shot-02 = 回退后的 v1 素材帧）
      const exp = runCli(['export', '--out', mainDir, '--row', 'ab-1', '--ffmpeg-dir', FF], '13-export');
      assert(exp.status === 0 && exp.json.ok === true && exp.json.verify.ok === true, 'exportPassOk');
      assert(exp.json.verify.checkedCount === 14 && exp.json.verify.totalFilesExcludingChecksums === 14 && exp.json.verify.unchecked.length === 0 && exp.json.verify.errors.length === 0, 'exportPassChecksums14of14');
      assert(exp.json.zipSha256 === undo.json.after.zipSha256, 'exportZipMatchesUndoZip');
      assert(exp.json.complianceSummary && exp.json.complianceSummary.status === 'pass', 'exportComplianceSummaryPass');
      const zip = await inspectZip(exp.json.zipPath);
      save('main-zip-inspection.json', { ...zip, html: undefined });
      assert(zip.fileCount === 15 && zip.checkedCount === 14 && zip.checksumsOk === true, 'exportZipIndependentChecksumsOk');
      assert(zip.complianceReport && zip.complianceReport.status === 'pass' && zip.complianceReport.totalHits === 0 && zip.complianceReport.ruleVersion === RULE_VERSION && String(zip.complianceReport.disclaimer || '').includes('未命中不代表合规') && zip.complianceReport.manualFixRequiredCount === 0 && zip.complianceReport.autoFixableCount === 0, 'exportZipComplianceReportPass');
      assert(zip.htmlHasSection && zip.htmlHasPass && zip.htmlHasDisclaimer && !zip.htmlHasWarn && zip.html.includes('未命中不代表合规') && zip.html.includes('不构成法律意见') && !zip.html.includes('合规预检通过：未命中违禁词'), 'exportZipAcceptanceHtmlPassSummary');
      assert(sha256(zip.files.includes('final/shot-02.png') ? await (await JSZip.loadAsync(fs.readFileSync(exp.json.zipPath))).file('final/shot-02.png').async('nodebuffer') : Buffer.alloc(0)) === undoInfo.targetFrameSha256, 'exportZipShot2IsRestoredV1AssetFrame');
      exportInfo = { zipPath: exp.json.zipPath, zipName: exp.json.zipName, zipBytes: exp.json.zipBytes, zipSha256: exp.json.zipSha256, checkedCount: 14, totalFilesExcludingChecksums: 14, zipFileCount: zip.fileCount, zipFiles: zip.files, complianceSummary: exp.json.complianceSummary, reviewSummary: exp.json.reviewSummary };
      step('export_pass_pack', { elapsedMs: exp.elapsedMs, zipBytes: exp.json.zipBytes, zipSha256: exp.json.zipSha256, checked: '14/14', zipFiles: zip.fileCount, complianceStatus: exp.json.complianceSummary.status, reviewSummary: exp.json.reviewSummary });

      // 8) 真实批量两行（真实 Electron worker + FFmpeg + strict）：违规行仅隔离为 compliance_blocked（不调 worker、无产物），合规行正常出片并导出含合规报告的验收包
      const batchDir = path.join(OUT, 'batch-strict');
      const batchCsv = path.join(OUT, 'batch-strict-matrix.csv');
      fs.writeFileSync(batchCsv, ['id,scene,brand,title,spec,line2', `batch-bad,ecommerce,青禾,晨露修护精华,350 毫升,"${BAD_LINE2}"`, `batch-good,ecommerce,青禾,晨露修护精华,350 毫升,${GOOD_LINE2}`].join('\n') + '\n', 'utf8');
      const tBatch = Date.now();
      const batchRun = runCli(['batch', '--csv', batchCsv, '--out', batchDir, '--compliance-mode', 'strict', '--ffmpeg-dir', FF], '14-batch-strict-two-rows');
      assert(batchRun.status === 2 && batchRun.json && batchRun.json.ok === false, 'batchStrictExit2BecauseOneRowBlocked');
      assert(batchRun.json.workerCalls === 1 && batchRun.json.summary.total === 2 && batchRun.json.summary.ok === 1 && batchRun.json.summary.complianceBlocked === 1 && batchRun.json.summary.badRow === 0 && batchRun.json.summary.error === 0, 'batchStrictIsolatesOnlyViolatingRow');
      const bBad = (batchRun.json.rows || []).find((r) => r.rowId === 'batch-bad');
      const bGood = (batchRun.json.rows || []).find((r) => r.rowId === 'batch-good');
      assert(bBad && bBad.status === 'compliance_blocked' && bBad.code === 'COMPLIANCE_BLOCKED' && bBad.complianceStatus === 'blocked' && bBad.videoSha256 === '' && bBad.workerInvoked === false, 'batchBadRowIsolatedNoWorker');
      assert(bGood && bGood.status === 'ok' && bGood.complianceStatus === 'pass' && bGood.workerInvoked === true && /^[a-f0-9]{64}$/.test(bGood.videoSha256) && /^[a-f0-9]{64}$/.test(bGood.zipSha256), 'batchGoodRowProducedNormally');
      assert(fs.existsSync(path.join(batchDir, 'rows', 'batch-good', 'row-result.json')), 'batchGoodRowHasRowResult');
      assert(!fs.existsSync(path.join(batchDir, 'rows', 'batch-bad', 'row-result.json')), 'batchBadRowHasNoRowResult');
      const batchLedger = readJson(path.join(batchDir, 'batch-ledger.json'), null);
      assert(batchLedger && batchLedger.complianceSummary && batchLedger.complianceSummary.blocked === 1 && batchLedger.complianceSummary.pass === 1, 'batchLedgerComplianceSummary');
      const ledgerBad = (batchLedger.rows || []).find((r) => r.rowId === 'batch-bad');
      const ledgerGood = (batchLedger.rows || []).find((r) => r.rowId === 'batch-good');
      assert(ledgerBad && ledgerBad.compliance && ledgerBad.compliance.status === 'blocked' && ledgerBad.compliance.hits.length === 3 && ledgerBad.compliance.manualFixRequiredCount === 3 && ledgerBad.compliance.autoFixableCount === 0 && ledgerBad.compliance.hits.every((h) => h.autoFix === false && h.action === 'manual' && h.suggestion === '' && typeof h.handFixHint === 'string' && h.handFixHint.length > 10), 'batchBlockedRowReportManualOnly');
      assert(String(ledgerBad.compliance.disclaimer).includes('未命中不代表合规') && Array.isArray(ledgerBad.suggestions) && ledgerBad.suggestions[0].after === ledgerBad.suggestions[0].before && ledgerBad.suggestions[0].changed === false, 'batchBlockedRowDisclaimerAndNoAutoRewrite');
      for (const bad of ['高性价比优选', '用户反馈良好', '舒缓改善', '国标级品质', '销量靠前']) assert(!JSON.stringify(ledgerBad).includes(bad), 'batchBlockedRowNoBackstop_' + bad);
      assert(ledgerGood && ledgerGood.compliance && ledgerGood.compliance.status === 'pass' && String(ledgerGood.compliance.disclaimer).includes('未命中不代表合规') && ledgerGood.workerInvoked === true, 'batchGoodRowCompliancePassWithDisclaimer');
      // 违规行不得产生成片：sandbox-runs 下只能有合规行的 1 个 run 目录
      const batchRuns = fs.existsSync(path.join(batchDir, 'sandbox-runs', 'offline-sandbox')) ? fs.readdirSync(path.join(batchDir, 'sandbox-runs', 'offline-sandbox')) : [];
      assert(batchRuns.length === 1 && batchRuns[0] === ledgerGood.runId, 'batchOnlyOneRunProducedForGoodRow');
      summary.video_batch_good = checkVideo(ledgerGood.videoPath, ledgerGood.videoBytes, 'batch-good');
      assert(summary.video_batch_good.foreground.ok === true, 'batchGoodVideo1080pForegroundOk');
      const batchExport = runCli(['export', '--out', batchDir, '--row', 'batch-good', '--ffmpeg-dir', FF], '15-batch-export-good');
      assert(batchExport.status === 0 && batchExport.json.ok === true && batchExport.json.verify.ok === true && batchExport.json.verify.checkedCount === 14 && batchExport.json.verify.totalFilesExcludingChecksums === 14 && batchExport.json.complianceSummary.status === 'pass', 'batchGoodExportChecksums14of14');
      const batchZip = await inspectZip(batchExport.json.zipPath);
      save('batch-strict-zip-inspection.json', { ...batchZip, html: undefined });
      assert(batchZip.fileCount === 15 && batchZip.checkedCount === 14 && batchZip.checksumsOk === true && batchZip.complianceReport && batchZip.complianceReport.status === 'pass' && batchZip.complianceReport.totalHits === 0 && String(batchZip.complianceReport.disclaimer || '').includes('未命中不代表合规') && batchZip.htmlHasPass && batchZip.htmlHasDisclaimer && !batchZip.htmlHasWarn, 'batchGoodZipCompliancePassAndDisclaimer');
      summary.batchStrict = { exitCode: batchRun.status, workerCalls: batchRun.json.workerCalls, summary: batchRun.json.summary, ledgerComplianceSummary: batchLedger.complianceSummary, badRow: { rowId: 'batch-bad', status: bBad.status, code: bBad.code, workerInvoked: false, hits: ledgerBad.compliance.hits.map((h) => h.word), manualFixRequiredCount: ledgerBad.compliance.manualFixRequiredCount, autoFixableCount: ledgerBad.compliance.autoFixableCount, disclaimer: ledgerBad.compliance.disclaimer }, goodRow: { rowId: 'batch-good', status: bGood.status, runId: ledgerGood.runId, videoSha256: bGood.videoSha256, zipSha256: bGood.zipSha256, exportZipSha256: batchExport.json.zipSha256, exportCheckedCount: batchExport.json.verify.checkedCount, exportTotal: batchExport.json.verify.totalFilesExcludingChecksums, zipFileCount: batchZip.fileCount, complianceStatus: ledgerGood.compliance.status, disclaimer: ledgerGood.compliance.disclaimer }, video: { durationSec: summary.video_batch_good.videoDur, bytes: summary.video_batch_good.bytes, foreground: { minLumaStd: summary.video_batch_good.foreground.minLumaStd, minColorBuckets: summary.video_batch_good.foreground.minColorBuckets } }, csvPath: batchCsv, ledgerPath: path.join(batchDir, 'batch-ledger.json'), goodZipPath: batchExport.json.zipPath };
      step('batch_strict_two_rows', { elapsedMs: Date.now() - tBatch, exit: batchRun.status, workerCalls: batchRun.json.workerCalls, summary: batchRun.json.summary, badStatus: bBad.status, goodStatus: bGood.status, goodVideoSha256: bGood.videoSha256, goodZipSha256: batchExport.json.zipSha256, checked: '14/14', zipFiles: batchZip.fileCount, foreground: { minLumaStd: summary.video_batch_good.foreground.minLumaStd, minColorBuckets: summary.video_batch_good.foreground.minColorBuckets } });

      // 9) Electron 视觉校验：徽章区域逐像素零遮挡（真实模板渲染帧 + 真实 worker 产出的原始帧/素材帧）
      const elec = require('electron');
      const visualDir = path.join(OUT, 'visual');
      const tVis = Date.now();
      const vis = spawnSync(elec, [path.join(ROOT, 'scripts', 'frame-visual-check.cjs'), '--out-dir', visualDir, '--ffmpeg-dir', FF, '--orig-frame', v2Info.baseFramePath, '--asset-frame', v2Info.targetFramePath], { encoding: 'utf8', timeout: 240000, windowsHide: true, env: CHILD_ENV, maxBuffer: 16 * 1024 * 1024 });
      summary.timings.frame_visual_check = Date.now() - tVis;
      save('visual/visual-check-stdout.log', String(vis.stdout || '') + '\n--- stderr ---\n' + String(vis.stderr || '') + '\nexit=' + vis.status + '\n');
      const visualJson = readJson(path.join(visualDir, 'visual-check.json'), null);
      assert(vis.status === 0 && visualJson && visualJson.ok === true, 'visualCheckOk');
      assert(visualJson.checks.noOverlap === true && visualJson.checks.gapAtLeast8px === true && visualJson.geometry.gapPx >= 8, 'visualCalloutNotOverlapped');
      assert(visualJson.checks.bottomLeq790 === true && visualJson.geometry.bottomPx === 744 && visualJson.geometry.bottomPx <= 790, 'visualAssetFrameBottomWithinSafeLine');
      assert(visualJson.checks.calloutRegionIdenticalRendered === true && visualJson.calloutRegionDiff.diffPixels === 0 && visualJson.calloutRegionDiff.checkedPixels > 20000, 'visualRenderedCalloutRegionPixelZeroDiff');
      assert(visualJson.checks.renderedForegroundOk === true, 'visualRenderedFramesForegroundNonEmpty');
      assert(visualJson.realFrames && visualJson.realFrames.sameCalloutRegion.identical === true && visualJson.realFrames.sameCalloutRegion.diffPixels === 0, 'visualRealFramesCalloutRegionZeroDiff');
      assert(visualJson.realFrames.assetForeground && visualJson.realFrames.assetForeground.ok === true && visualJson.realFrames.origForeground && visualJson.realFrames.origForeground.ok === true, 'visualRealFramesForegroundNonEmpty');
      summary.visual = { ok: visualJson.ok, gapPx: visualJson.geometry.gapPx, callout: visualJson.geometry.callout, shotAsset: visualJson.geometry.shotAsset, calloutRegionDiff: visualJson.calloutRegionDiff, realFramesDiff: visualJson.realFrames.sameCalloutRegion, realAssetForeground: visualJson.realFrames.assetForeground, realOrigForeground: visualJson.realFrames.origForeground };
      step('visual_zero_overlap', { gapPx: visualJson.geometry.gapPx, bottomPx: visualJson.geometry.bottomPx, calloutRegionDiffPixels: visualJson.calloutRegionDiff.diffPixels, calloutRegionCheckedPixels: visualJson.calloutRegionDiff.checkedPixels, realFramesDiffPixels: visualJson.realFrames.sameCalloutRegion.diffPixels, assetForegroundLumaStd: visualJson.realFrames.assetForeground.lumaStd });
    } else {
      summary.abSkipped = true;
    }
  } finally { await stopMock(mock); }

  // 9) MCP stdio 真机合规闭环
  if (!args['skip-mcp']) {
    const mcpOut = path.join(OUT, 'mcp');
    const tMcp = Date.now();
    const mcpRun = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'mcp-compliance-verify.cjs'), '--out', mcpOut, '--ffmpeg-dir', FF], { encoding: 'utf8', timeout: 900000, windowsHide: true, env: CHILD_ENV, maxBuffer: 32 * 1024 * 1024 });
    summary.timings.mcp_compliance_real = Date.now() - tMcp;
    save('14-mcp-compliance-console.log', String(mcpRun.stdout || '') + '\n--- stderr ---\n' + String(mcpRun.stderr || '') + '\nexit=' + mcpRun.status + '\n');
    const mcpSummary = readJson(path.join(mcpOut, 'mcp-compliance-verify-summary.json'), null);
    assert(mcpRun.status === 0 && mcpSummary && mcpSummary.ok === true && mcpSummary.checks.requiredCoreOk === true, 'mcpComplianceRealOk');
    assert(mcpSummary.mode === 'full-real-worker' && mcpSummary.checks.toolsCount === 10 && mcpSummary.checks.hasAllRequiredTools === true, 'mcpComplianceRealTools10');
    assert(mcpSummary.checks.warnExportOk === true && mcpSummary.checks.goodExportOk === true && mcpSummary.checks.warnZipChecksumsIndependentOk === true && mcpSummary.checks.goodZipChecksumsIndependentOk === true && mcpSummary.checks.goodZipHasComplianceReport === true && mcpSummary.checks.warnZipHasComplianceReport === true, 'mcpComplianceRealExportsWithReports');
    assert(mcpSummary.checks.runStrictBlocked === true && mcpSummary.checks.strictBlockedNoArtifacts === true && mcpSummary.checks.redoStrictBlocked === true && mcpSummary.checks.redoBlockedNoMutation === true && mcpSummary.checks.redoGoodOk === true, 'mcpComplianceRealStrictGuards');
    summary.mcpCompliance = { ok: mcpSummary.ok, mode: mcpSummary.mode, toolsCount: mcpSummary.toolsCount, transcriptEvents: mcpSummary.transcriptEvents, evidence: mcpSummary.evidence, timingsMs: summary.timings.mcp_compliance_real };
    step('mcp_compliance_real', { elapsedMs: summary.timings.mcp_compliance_real, transcriptEvents: mcpSummary.transcriptEvents, warnZip: mcpSummary.evidence.warnExport, goodZip: mcpSummary.evidence.goodExport });
  } else {
    summary.mcpSkipped = true;
  }

  summary.video_base = summary.video_base || null;
  summary.finishedAt = new Date().toISOString();
  summary.allPassed = Object.values(checks).every((v) => v === true) && Object.keys(checks).length > 0;
  save('e2e-summary.json', summary);
  console.log('COMPLIANCE_E2E_SUMMARY ' + JSON.stringify({ allPassed: summary.allPassed, checksCount: Object.keys(checks).length, failedChecks: Object.keys(checks).filter((k) => checks[k] !== true), timings: summary.timings }));
  process.exitCode = summary.allPassed ? 0 : 2;
}

main().catch((err) => {
  checks.exception = String(err && err.message ? err.message : err);
  summary.allPassed = false; summary.finishedAt = new Date().toISOString();
  try { save('e2e-summary.json', summary); } catch { /* ignore */ }
  console.error('COMPLIANCE_E2E_ERROR', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
