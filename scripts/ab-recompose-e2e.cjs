#!/usr/bin/env node
'use strict';
/**
 * 单镜 A/B 选优回灌主片 + 撤销回退 + 导出校验 真机 E2E 编排（Node）：
 *   node scripts/ab-recompose-e2e.cjs --out <evidenceDir> --ffmpeg-dir <binDir>
 * 用真实 Electron worker + 私有 FFmpeg + 本地 mock ComfyUI 跑：
 *   首片合成（1080P H.264+AAC，6 镜前景非空）
 *   → ab-generate 第 2 镜两版（v1/v2 真实 PNG，图案显著可辨）
 *   → ab-select v1 --apply 回灌主片（基线）
 *   → ab-select v2 --apply 回灌主片（目标镜帧/抽帧真实变化，其余 5 镜 WAV/帧 SHA 不变，前景非空）
 *   → ab-undo --apply 回退 v1（目标镜帧资产与抽帧恢复为 v1）
 *   → 作用域/理由/乐观锁守卫测试
 *   → export 15 文件可验交付包（checksums 14/14，含 compliance-report.json）
 *   → MCP stdio 真机 A/B 回灌全链路（scripts/mcp-ab-verify.cjs）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'zaowu-cli.cjs');
const JSZip = require('jszip');

const args = {};
for (let i = 2; i < process.argv.length; i += 1) {
  const t = process.argv[i]; if (!t.startsWith('--')) continue;
  const eq = t.indexOf('=');
  if (eq > 0) args[t.slice(2, eq)] = t.slice(eq + 1);
  else if (process.argv[i + 1] !== undefined && !process.argv[i + 1].startsWith('--')) { args[t.slice(2)] = process.argv[i + 1]; i += 1; } else args[t.slice(2)] = true;
}
const OUT = path.resolve(String(args.out || ''));
const FF = path.resolve(String(args['ffmpeg-dir'] || args.ffmpegDir || ''));
if (!args.out || !FF) { console.error('用法：node scripts/ab-recompose-e2e.cjs --out <evidenceDir> --ffmpeg-dir <binDir>'); process.exit(2); }
const CHILD_ENV = { ...process.env, ZAOWU_CLI_WORKER_TIMEOUT_MS: '600000' };
delete CHILD_ENV.ZAOWU_CLI_WORKER;
delete CHILD_ENV.ELECTRON_RUN_AS_NODE;
const summary = { startedAt: new Date().toISOString(), out: OUT, ffmpegDir: FF, checks: {}, steps: [], timings: {} };
const checks = summary.checks;
const { extractAndCheckVideo, analyzeFramePng } = require('./check-video-foreground.cjs');
const { compareFrameImages } = require('./compare-frame-pixels.cjs');
const THRESH = {
  materialMinChangedRatio: 0.2, materialMinMeanAbsDiff: 8,
  targetMinChangedRatio: 0.03, targetMinMeanAbsDiff: 2,
  otherMaxChangedRatio: 0.01, otherMaxMeanAbsDiff: 1.0,
  restoreMaxChangedRatio: 0.01, restoreMaxMeanAbsDiff: 0.5,
};

function save(name, data) { fs.mkdirSync(path.dirname(path.join(OUT, name)), { recursive: true }); fs.writeFileSync(path.join(OUT, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n', 'utf8'); }
function readJson(file, fallback = null) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function fileSha(file) { return sha256(fs.readFileSync(file)); }
function assert(cond, msg) { if (!cond) { checks[msg] = false; throw new Error('ASSERT FAILED: ' + msg); } checks[msg] = true; }
function step(name, detail) { summary.steps.push({ at: new Date().toISOString(), name, ok: true, ...detail }); console.log('[AB-E2E]', name, JSON.stringify(detail || {})); }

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
    foreground: { ok: fg.ok, shotCount: fg.shotCount, failedShots: fg.failedShots, minLumaStd: fg.minLumaStd, minColorBuckets: fg.minColorBuckets, thresholds: fg.thresholds, shots: fg.frames.map((f) => ({ shotNo: f.shotNo, ok: f.ok, lumaStd: f.lumaStd, colorBuckets: f.colorBuckets, pngBytes: f.pngBytes, pngPath: f.pngPath })) },
  };
}
function othersUnchangedFromInitial(rowAfter, initial, shotNo) {
  const wavOk = initial.wavs.filter((w) => w.shotNo !== shotNo).every((w) => (rowAfter.wavFingerprints || []).some((n) => n.shotNo === w.shotNo && n.sha256 === w.sha256));
  const frameOk = initial.frames.filter((f) => f.shotNo !== shotNo).every((f) => (rowAfter.framesFingerprints || []).some((n) => n.shotNo === f.shotNo && n.sha256 === f.sha256));
  return { wavOk, frameOk };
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
  const mainDir = path.join(OUT, 'main');
  const row = { id: 'ab-1', scene: 'ecommerce', brand: '青禾', title: '晨露修护精华', spec: '350 毫升' };
  save('row.json', row);
  const shotNo = 2;

  // 1) 首片合成
  const c = runCli(['compose', '--out', mainDir, '--row-json', JSON.stringify(row), '--ffmpeg-dir', FF], '01-compose-initial');
  assert(c.status === 0 && c.json && c.json.ok === true && c.json.row && c.json.row.status === 'ok', 'composeInitialOk');
  const r0 = c.json.row;
  assert(/^[a-f0-9]{64}$/.test(r0.videoSha256) && Array.isArray(r0.frames) && r0.frames.length === 6 && Array.isArray(r0.wavs) && r0.wavs.length === 6, 'composeInitialArtifacts');
  const initial = {
    videoSha256: r0.videoSha256, videoPath: r0.videoPath, videoBytes: r0.videoBytes, zipSha256: r0.zipSha256,
    frames: r0.frames.map((f) => ({ shotNo: f.shotNo, path: f.path, sha256: f.sha256, bytes: f.bytes })),
    wavs: r0.wavs.map((w) => ({ shotNo: w.shotNo, path: w.path, sha256: w.sha256, bytes: w.bytes })),
    reviewCount: (r0.reviewLog || []).length,
  };
  assert(initial.reviewCount === 1 && fs.existsSync(initial.videoPath), 'composeInitialVideoAndReview');
  summary['video_initial'] = checkVideo(initial.videoPath, initial.videoBytes, 'v0-initial');
  step('compose_initial', { elapsedMs: c.elapsedMs, videoSha256: initial.videoSha256, videoBytes: initial.videoBytes, zipSha256: initial.zipSha256, foreground: { minLumaStd: summary['video_initial'].foreground.minLumaStd, minColorBuckets: summary['video_initial'].foreground.minColorBuckets } });

  // 2) 起本地 mock ComfyUI，第 2 镜生成两版
  const mock = await spawnMock(path.join(OUT, 'mock-comfy.log'));
  try {
    const g = runCli(['ab-generate', '--out', mainDir, '--url', mock.url, '--shot', String(shotNo), '--versions', '2', '--scene', 'ecommerce', '--brand', row.brand, '--title', row.title], '02-ab-generate');
    assert(g.status === 0 && g.json && g.json.ok === true && Array.isArray(g.json.versions) && g.json.versions.length === 2, 'abGenerateOk');
    const [ver1, ver2] = g.json.versions;
    assert(ver1.sha256 !== ver2.sha256 && fs.existsSync(ver1.file) && fs.existsSync(ver2.file), 'abGenerateTwoDistinctFiles');
    for (const v of g.json.versions) {
      const b = fs.readFileSync(v.file);
      assert(b.length > 5000 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47, 'abMaterialPngValid_' + v.version);
      assert(b.readUInt32BE(16) === 640 && b.readUInt32BE(20) === 360, 'abMaterialPng640x360_' + v.version);
      assert(fileSha(v.file) === v.sha256, 'abMaterialShaMatchesLedger_' + v.version);
    }
    const matDiff = compareFrameImages(ver1.file, ver2.file, { ffmpegDir: FF });
    save('pixel-diff/material-v1-vs-v2.json', matDiff);
    assert(matDiff.changedPixelRatio >= THRESH.materialMinChangedRatio && matDiff.meanAbsDiff >= THRESH.materialMinMeanAbsDiff, 'abMaterialV1V2VisuallyDistinct');
    summary.abVersions = { v1: { file: ver1.file, sha256: ver1.sha256, bytes: fs.statSync(ver1.file).size }, v2: { file: ver2.file, sha256: ver2.sha256, bytes: fs.statSync(ver2.file).size }, materialDiff: { changedPixelRatio: matDiff.changedPixelRatio, meanAbsDiff: matDiff.meanAbsDiff } };
    step('ab_generate_shot2', { elapsedMs: g.elapsedMs, v1: ver1.sha256, v2: ver2.sha256, materialChangedRatio: matDiff.changedPixelRatio, materialMeanAbsDiff: matDiff.meanAbsDiff });

    // 3) ab-select v1 --apply（回灌主片基线）
    const reasonV1 = '先回灌抽卡 v1 作为主片对比基线';
    const s1 = runCli(['ab-select', '--out', mainDir, '--shot', String(shotNo), '--version', 'v1', '--apply', '--row', row.id, '--reason', reasonV1, '--if-sha', initial.videoSha256, '--ffmpeg-dir', FF], '03-ab-select-v1-apply');
    assert(s1.status === 0 && s1.json && s1.json.ok === true && s1.json.selected === 'v1' && s1.json.lockChecked === true && s1.json.action === 'ab-apply', 'abSelectV1ApplyOk');
    const a1 = s1.json.after || {};
    const f1 = (a1.framesFingerprints || [])[shotNo - 1] || {};
    assert(a1.videoSha256 && a1.videoSha256 !== initial.videoSha256, 'abSelectV1VideoResynthesized');
    assert(s1.json.othersWavsUnchanged === true && s1.json.othersFramesUnchanged === true && s1.json.targetFrameChanged === true, 'abSelectV1OnlyTargetChanged');
    assert(s1.json.shotAsset && s1.json.shotAsset.frameForeground && s1.json.shotAsset.frameForeground.ok === true && s1.json.shotAsset.ttsCallsDelta === 0 && s1.json.shotAsset.reusedShots === 5, 'abSelectV1ForegroundGuardAndZeroTts');
    const rl1 = s1.json.reviewLog || [];
    assert(rl1.length === 3 && rl1[1].decision === 'reject' && rl1[1].targetNodeId === 'shot_2' && String(rl1[1].note).includes('驳回理由：' + reasonV1) && rl1[2].decision === 'approve', 'abSelectV1ReviewLogWithReason');
    const o1 = othersUnchangedFromInitial({ ...initial, framesFingerprints: a1.framesFingerprints, wavFingerprints: a1.wavFingerprints }, initial, shotNo);
    assert(o1.wavOk && o1.frameOk, 'abSelectV1OthersMatchInitial');
    const v1 = { videoSha256: a1.videoSha256, videoPath: a1.videoPath, videoBytes: a1.videoBytes, zipSha256: a1.zipSha256, targetFrameSha256: f1.sha256 || '', targetFramePath: f1.path || '', targetFrames: a1.framesFingerprints || [], targetWavs: a1.wavFingerprints || [] };
    assert(f1.sha256 && f1.sha256 !== initial.frames[shotNo - 1].sha256 && fs.existsSync(f1.path) && fileSha(f1.path) === f1.sha256, 'abSelectV1TargetFrameNewFile');
    summary['video_ab_v1'] = checkVideo(v1.videoPath, v1.videoBytes, 'v1');
    step('ab_select_v1_apply', { elapsedMs: s1.elapsedMs, videoSha256: v1.videoSha256, targetFrameSha256: v1.targetFrameSha256, othersWavsUnchanged: true, othersFramesUnchanged: true, foreground: { minLumaStd: summary['video_ab_v1'].foreground.minLumaStd, minColorBuckets: summary['video_ab_v1'].foreground.minColorBuckets } });

    // 4) ab-select v2 --apply（目标镜变化，其余 5 镜不变）
    const reasonV2 = '第 2 镜改用抽卡 v2，配色与构图更清晰';
    const s2 = runCli(['ab-select', '--out', mainDir, '--shot', String(shotNo), '--version', 'v2', '--apply', '--row', row.id, '--reason', reasonV2, '--if-sha', v1.videoSha256, '--ffmpeg-dir', FF], '04-ab-select-v2-apply');
    assert(s2.status === 0 && s2.json && s2.json.ok === true && s2.json.selected === 'v2' && s2.json.lockChecked === true && s2.json.action === 'ab-apply', 'abSelectV2ApplyOk');
    const a2 = s2.json.after || {};
    const f2 = (a2.framesFingerprints || [])[shotNo - 1] || {};
    assert(a2.videoSha256 && a2.videoSha256 !== v1.videoSha256, 'abSelectV2VideoResynthesized');
    assert(s2.json.othersWavsUnchanged === true && s2.json.othersFramesUnchanged === true && s2.json.targetFrameChanged === true && f2.sha256 !== v1.targetFrameSha256, 'abSelectV2OnlyTargetChanged');
    assert(s2.json.shotAsset && s2.json.shotAsset.frameForeground && s2.json.shotAsset.frameForeground.ok === true && s2.json.shotAsset.ttsCallsDelta === 0, 'abSelectV2ForegroundGuardAndZeroTts');
    const rl2 = s2.json.reviewLog || [];
    assert(rl2.length === 5 && rl2[3].decision === 'reject' && rl2[3].targetNodeId === 'shot_2' && String(rl2[3].note).includes('驳回理由：' + reasonV2) && rl2[4].decision === 'approve', 'abSelectV2ReviewLogWithReason');
    const o2 = othersUnchangedFromInitial({ framesFingerprints: a2.framesFingerprints, wavFingerprints: a2.wavFingerprints }, initial, shotNo);
    assert(o2.wavOk && o2.frameOk, 'abSelectV2OthersMatchInitial');
    const v2 = { videoSha256: a2.videoSha256, videoPath: a2.videoPath, videoBytes: a2.videoBytes, zipSha256: a2.zipSha256, targetFrameSha256: f2.sha256 || '', targetFramePath: f2.path || '', targetFrames: a2.framesFingerprints || [], targetWavs: a2.wavFingerprints || [] };
    assert(f2.sha256 && fs.existsSync(f2.path) && fileSha(f2.path) === f2.sha256, 'abSelectV2TargetFrameFileSha');
    const f2Fg = analyzeFramePng(f2.path, { ffmpegDir: FF });
    assert(f2Fg.ok === true, 'abSelectV2TargetFrameForegroundNonEmpty');
    summary['video_ab_v2'] = checkVideo(v2.videoPath, v2.videoBytes, 'v2');
    // 抽帧像素对比：目标镜显著变化，其余 5 镜一致
    const midFrames = (label) => Array.from({ length: 6 }, (_, i) => path.join(OUT, 'frames-check', label, `shot-${String(i + 1).padStart(2, '0')}-mid.png`));
    const fV1 = midFrames('v1'); const fV2 = midFrames('v2');
    const diffV1V2 = fV1.map((p, i) => ({ shotNo: i + 1, ...compareFrameImages(p, fV2[i], { ffmpegDir: FF }) }));
    save('pixel-diff/v1-vs-v2.json', diffV1V2);
    const dTarget = diffV1V2[shotNo - 1];
    assert(dTarget.changedPixelRatio >= THRESH.targetMinChangedRatio && dTarget.meanAbsDiff >= THRESH.targetMinMeanAbsDiff, 'abV2TargetShotPixelsChangedSignificantly');
    const othersPixOk = diffV1V2.filter((d) => d.shotNo !== shotNo).every((d) => d.changedPixelRatio <= THRESH.otherMaxChangedRatio && d.meanAbsDiff <= THRESH.otherMaxMeanAbsDiff);
    assert(othersPixOk, 'abV2OtherShotsPixelsUnchanged');
    step('ab_select_v2_apply', { elapsedMs: s2.elapsedMs, videoSha256: v2.videoSha256, targetFrameSha256: v2.targetFrameSha256, targetFrameForeground: { lumaStd: f2Fg.lumaStd, colorBuckets: f2Fg.colorBuckets }, targetPixelDiff: { changedPixelRatio: dTarget.changedPixelRatio, meanAbsDiff: dTarget.meanAbsDiff }, otherShotsMaxMeanAbsDiff: Math.max(...diffV1V2.filter((d) => d.shotNo !== shotNo).map((d) => d.meanAbsDiff)) });

    // 5) ab-undo --apply（回退 v1：帧资产 + 成片抽帧恢复为 v1）
    const reasonUndo = 'v2 亮度偏高，撤销回退 v1 重新交付';
    const u = runCli(['ab-undo', '--out', mainDir, '--shot', String(shotNo), '--apply', '--row', row.id, '--reason', reasonUndo, '--if-sha', v2.videoSha256, '--ffmpeg-dir', FF], '05-ab-undo-apply');
    assert(u.status === 0 && u.json && u.json.ok === true && u.json.selected === 'v1' && u.json.undo && u.json.undo.selected === 'v1' && u.json.lockChecked === true && u.json.action === 'ab-undo', 'abUndoApplyOk');
    const au = u.json.after || {};
    const fu = (au.framesFingerprints || [])[shotNo - 1] || {};
    assert(au.videoSha256 && au.videoSha256 !== v2.videoSha256, 'abUndoVideoResynthesized');
    assert(u.json.othersWavsUnchanged === true && u.json.othersFramesUnchanged === true, 'abUndoOnlyTargetChanged');
    assert(fu.sha256 === v1.targetFrameSha256 && fs.existsSync(fu.path) && fileSha(fu.path) === v1.targetFrameSha256, 'abUndoTargetFrameAssetRestoredToV1');
    const rlu = u.json.reviewLog || [];
    assert(rlu.length === 7 && rlu[5].decision === 'reject' && rlu[5].targetNodeId === 'shot_2' && String(rlu[5].note).includes('驳回理由：' + reasonUndo) && rlu[6].decision === 'approve', 'abUndoReviewLogWithReason');
    const ou = othersUnchangedFromInitial({ framesFingerprints: au.framesFingerprints, wavFingerprints: au.wavFingerprints }, initial, shotNo);
    assert(ou.wavOk && ou.frameOk, 'abUndoOthersMatchInitial');
    const undo = { videoSha256: au.videoSha256, videoPath: au.videoPath, videoBytes: au.videoBytes, zipSha256: au.zipSha256, targetFrameSha256: fu.sha256 || '', targetFramePath: fu.path || '', targetFrames: au.framesFingerprints || [], targetWavs: au.wavFingerprints || [] };
    summary['video_ab_undo'] = checkVideo(undo.videoPath, undo.videoBytes, 'undo-v1');
    const fUndo = midFrames('undo-v1');
    const diffUndoV1 = fUndo.map((p, i) => ({ shotNo: i + 1, ...compareFrameImages(p, fV1[i], { ffmpegDir: FF }) }));
    const diffUndoV2 = fUndo.map((p, i) => ({ shotNo: i + 1, ...compareFrameImages(p, fV2[i], { ffmpegDir: FF }) }));
    save('pixel-diff/undo-vs-v1.json', diffUndoV1);
    save('pixel-diff/undo-vs-v2.json', diffUndoV2);
    const du1 = diffUndoV1[shotNo - 1]; const du2 = diffUndoV2[shotNo - 1];
    assert(du1.changedPixelRatio <= THRESH.restoreMaxChangedRatio && du1.meanAbsDiff <= THRESH.restoreMaxMeanAbsDiff, 'abUndoTargetShotPixelsRestoredToV1');
    assert(du2.changedPixelRatio >= THRESH.targetMinChangedRatio && du2.meanAbsDiff >= THRESH.targetMinMeanAbsDiff, 'abUndoTargetShotStillDiffersFromV2');
    assert(diffUndoV1.filter((d) => d.shotNo !== shotNo).every((d) => d.changedPixelRatio <= THRESH.otherMaxChangedRatio && d.meanAbsDiff <= THRESH.otherMaxMeanAbsDiff), 'abUndoOtherShotsStillUnchanged');
    step('ab_undo_apply', { elapsedMs: u.elapsedMs, selected: u.json.selected, videoSha256: undo.videoSha256, targetFrameRestoredToV1: true, undoVsV1: { changedPixelRatio: du1.changedPixelRatio, meanAbsDiff: du1.meanAbsDiff }, undoVsV2: { changedPixelRatio: du2.changedPixelRatio, meanAbsDiff: du2.meanAbsDiff }, foreground: { minLumaStd: summary['video_ab_undo'].foreground.minLumaStd, minColorBuckets: summary['video_ab_undo'].foreground.minColorBuckets } });

    // 6) 守卫测试（缺理由 / 缺乐观锁 / 错乐观锁；均不修改主片与账本）
    const missingReason = runCli(['ab-select', '--out', mainDir, '--shot', String(shotNo), '--version', 'v2', '--apply', '--row', row.id, '--if-sha', undo.videoSha256, '--ffmpeg-dir', FF], '06a-guard-missing-reason');
    assert(missingReason.status === 2 && missingReason.json && missingReason.json.code === 'REASON_REQUIRED', 'guardAbSelectMissingReason');
    const missingLock = runCli(['ab-select', '--out', mainDir, '--shot', String(shotNo), '--version', 'v2', '--apply', '--row', row.id, '--reason', '缺锁测试', '--ffmpeg-dir', FF], '06b-guard-missing-lock');
    assert(missingLock.status === 2 && missingLock.json && missingLock.json.code === 'LOCK_REQUIRED', 'guardAbSelectMissingLock');
    const staleLock = runCli(['ab-select', '--out', mainDir, '--shot', String(shotNo), '--version', 'v2', '--apply', '--row', row.id, '--reason', '乐观锁冲突测试', '--if-sha', 'f'.repeat(64), '--ffmpeg-dir', FF], '06c-guard-stale-lock');
    assert(staleLock.status === 3 && staleLock.json && staleLock.json.code === 'LOCK_CONFLICT' && staleLock.json.currentVideoSha256 === undo.videoSha256, 'guardAbSelectLockConflict');
    const abAfterGuards = readJson(path.join(mainDir, 'ab-ledger.json'));
    const rowAfterGuards = readJson(path.join(mainDir, 'row-result.json'));
    assert(abAfterGuards.shots['2'].selected === 'v1' && rowAfterGuards.videoSha256 === undo.videoSha256, 'guardsNoMutation');
    const applyNoLock = runCli(['ab-apply', '--out', mainDir, '--row', row.id, '--shot', String(shotNo), '--reason', '缺锁测试', '--ffmpeg-dir', FF], '06d-guard-apply-missing-lock');
    assert(applyNoLock.status === 2 && applyNoLock.json && applyNoLock.json.code === 'LOCK_REQUIRED', 'guardAbApplyMissingLock');
    const undoNoReason = runCli(['ab-undo', '--out', mainDir, '--shot', String(shotNo), '--apply', '--row', row.id, '--if-sha', undo.videoSha256, '--ffmpeg-dir', FF], '06e-guard-undo-missing-reason');
    assert(undoNoReason.status === 2 && undoNoReason.json && undoNoReason.json.code === 'REASON_REQUIRED', 'guardAbUndoMissingReason');
    const undoStale = runCli(['ab-undo', '--out', mainDir, '--shot', String(shotNo), '--apply', '--row', row.id, '--reason', '乐观锁冲突测试', '--if-sha', 'e'.repeat(64), '--ffmpeg-dir', FF], '06f-guard-undo-stale-lock');
    assert(undoStale.status === 3 && undoStale.json && undoStale.json.code === 'LOCK_CONFLICT', 'guardAbUndoLockConflict');
    step('guards_no_mutation', { missingReason: missingReason.json && missingReason.json.code, missingLock: missingLock.json && missingLock.json.code, staleLock: staleLock.status + ':' + (staleLock.json && staleLock.json.code), selectedStill: abAfterGuards.shots['2'].selected, videoStill: rowAfterGuards.videoSha256.slice(0, 16) });

    // 7) export 校验（15 文件 ZIP / checksums 14/14，含 compliance-report.json；目标镜帧为回退后的 v1）
    const exp = runCli(['export', '--out', mainDir, '--row', row.id, '--ffmpeg-dir', FF], '07-export');
    assert(exp.status === 0 && exp.json && exp.json.ok === true && exp.json.verify && exp.json.verify.ok === true, 'exportOk');
    assert(exp.json.verify.checkedCount === 14 && exp.json.verify.totalFilesExcludingChecksums === 14 && exp.json.verify.unchecked.length === 0 && exp.json.verify.errors.length === 0, 'exportChecksums14of14');
    assert(exp.json.zipSha256 === undo.zipSha256, 'exportZipMatchesUndo');
    assert(exp.json.reviewSummary && exp.json.reviewSummary.total === 7 && exp.json.reviewSummary.rejects === 3 && exp.json.reviewSummary.approves === 4 && exp.json.reviewSummary.lastDecision === 'approve', 'exportReviewSummary7_3_4');
    const zip = await JSZip.loadAsync(fs.readFileSync(exp.json.zipPath));
    const zipNames = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
    assert(zipNames.length === 15 && zipNames.includes('checksums.txt') && zipNames.includes('compliance-report.json') && zipNames.includes('final/video-1080p.mp4') && zipNames.includes('final/shot-02.png'), 'exportZipHas15Files');
    const zipShot2Sha = sha256(await zip.file('final/shot-02.png').async('nodebuffer'));
    const zipVideoSha = sha256(await zip.file('final/video-1080p.mp4').async('nodebuffer'));
    assert(zipShot2Sha === v1.targetFrameSha256, 'exportZipShot2IsRestoredV1Frame');
    assert(zipVideoSha === undo.videoSha256, 'exportZipVideoMatchesUndo');
    summary.export = { zipPath: exp.json.zipPath, zipName: exp.json.zipName, zipBytes: exp.json.zipBytes, zipSha256: exp.json.zipSha256, checkedCount: exp.json.verify.checkedCount, totalFilesExcludingChecksums: exp.json.verify.totalFilesExcludingChecksums, zipFileCount: zipNames.length, zipFiles: zipNames.sort(), zipShot2Sha, zipVideoSha, reviewSummary: exp.json.reviewSummary };
    step('export_pack', { elapsedMs: exp.elapsedMs, zipBytes: exp.json.zipBytes, zipSha256: exp.json.zipSha256, checked: exp.json.verify.checkedCount + '/' + exp.json.verify.totalFilesExcludingChecksums, zipFiles: zipNames.length, reviewSummary: exp.json.reviewSummary });

    // 8) MCP stdio 真机 A/B 回灌全链路
    const mcpOut = path.join(OUT, 'mcp_ab');
    const tMcp = Date.now();
    const mcpRun = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'mcp-ab-verify.cjs'), '--out', mcpOut, '--ffmpeg-dir', FF, '--scene', 'ecommerce', '--shot', String(shotNo)], { encoding: 'utf8', timeout: 900000, windowsHide: true, env: CHILD_ENV, maxBuffer: 32 * 1024 * 1024 });
    summary.timings.mcp_ab_real = Date.now() - tMcp;
    save('08-mcp-ab-verify-console.log', String(mcpRun.stdout || '') + '\n--- stderr ---\n' + String(mcpRun.stderr || ''));
    const mcpLine = String(mcpRun.stdout || '').split(/\r?\n/).find((l) => l.startsWith('MCP_AB_VERIFY_SUMMARY '));
    let mcpSummary = null; try { mcpSummary = JSON.parse(mcpLine.slice('MCP_AB_VERIFY_SUMMARY '.length)); } catch { /* ignore */ }
    assert(mcpRun.status === 0 && mcpSummary && mcpSummary.ok === true && mcpSummary.mode === 'full-real-worker', 'mcpAbStdioRealOk');
    for (const k of ['initializeOk', 'pingOk', 'hasAllRequiredTools', 'everyToolHasInputSchema', 'abSelectScopeRejected', 'abSelectMissingReasonRejected', 'abSelectMissingLockRejected', 'abUndoScopeRejected', 'abUndoMissingReasonRejected', 'abUndoMissingLockRejected', 'runJobOk', 'abGenerateOk', 'selectLockRejectsStale', 'lockConflictNoMutation', 'abSelectV1Ok', 'abSelectV1ReviewLog', 'abSelectV2Ok', 'abSelectV2ReviewLog', 'undoLockRejectsStale', 'abUndoOk', 'abUndoReviewLog', 'exportOk', 'exportReviewSummary', 'exportZipShaMatchesUndo']) assert(mcpSummary.checks[k] === true, 'mcpAb_' + k);
    save('mcp-ab-verify-summary-copy.json', mcpSummary);
    const mcpLedger = readJson(path.join(mcpOut, 'batch-ledger.json'), null);
    const mcpRow = mcpLedger && Array.isArray(mcpLedger.rows) ? mcpLedger.rows.find((r) => r.status === 'ok') : null;
    assert(Boolean(mcpRow && mcpRow.videoPath && fs.existsSync(mcpRow.videoPath)), 'mcpAbVideoExists');
    const mcpFg = extractAndCheckVideo({ videoPath: mcpRow.videoPath, ffmpegDir: FF, outDir: path.join(OUT, 'frames-check', 'mcp-ab-undo'), label: 'mcp-ab-undo', shots: 6 });
    assert(mcpFg.ok && mcpFg.frames.length === 6 && mcpFg.failedShots.length === 0, 'mcpAbUndoVideoForegroundNonEmptyAll6Shots');
    // MCP 真机自检内部已对 v2 成片（undo 覆盖前）与 undo 成片抽帧留证并做像素对比（mcp_ab/frames-check-v2|undo、mcp-ab-v2-vs-undo-pixels.json）
    for (const k of ['v2VideoForegroundOk', 'undoVideoForegroundOk', 'v2VsUndoTargetPixelsChanged', 'v2VsUndoOtherShotsUnchanged', 'pixelChecksOk']) assert(mcpSummary.checks[k] === true, 'mcpAbPixel_' + k);
    if (mcpSummary.pixel) {
      save('pixel-diff/mcp-ab-v2-vs-undo.json', mcpSummary.pixel.diffs);
      summary.mcpAbPixelDiff = { targetShot: mcpSummary.pixel.targetShotDiff, othersMaxMeanAbsDiff: Math.max(...mcpSummary.pixel.diffs.filter((d) => d.shotNo !== shotNo).map((d) => d.meanAbsDiff)) };
    }
    summary.mcpAbVideoForeground = { ok: mcpFg.ok, shotCount: mcpFg.shotCount, failedShots: mcpFg.failedShots, minLumaStd: mcpFg.minLumaStd, minColorBuckets: mcpFg.minColorBuckets, shots: mcpFg.frames.map((f) => ({ shotNo: f.shotNo, ok: f.ok, lumaStd: f.lumaStd, colorBuckets: f.colorBuckets, pngBytes: f.pngBytes })) };
    step('mcp_ab_real_stdio', { elapsedMs: summary.timings.mcp_ab_real, transcriptEvents: mcpSummary.transcriptEvents, toolsCount: mcpSummary.checks.toolsCount, reviewSummary: mcpSummary.evidence.reviewSummary, exportVerify: mcpSummary.steps.find((s) => s.step === 'export_pack') && mcpSummary.steps.find((s) => s.step === 'export_pack').verify, foreground: { minLumaStd: mcpFg.minLumaStd, minColorBuckets: mcpFg.minColorBuckets }, pixelDiff: summary.mcpAbPixelDiff || null });
  } finally {
    await stopMock(mock);
  }

  summary.finishedAt = new Date().toISOString();
  summary.allPassed = Object.values(checks).length > 0 && Object.values(checks).every((v) => v === true);
  save('e2e-summary.json', summary);
  console.log('[AB-E2E] ALL_PASSED=' + summary.allPassed + ' checks=' + Object.keys(checks).length + ' timings=' + JSON.stringify(summary.timings));
}
main().catch((err) => {
  checks.__error = String(err && err.message ? err.message : err);
  summary.finishedAt = new Date().toISOString();
  summary.allPassed = false;
  save('e2e-summary.json', summary);
  try { fs.writeFileSync(path.join(OUT, 'e2e-error.txt'), String(err && err.stack ? err.stack : err), 'utf8'); } catch { /* ignore */ }
  console.error('[AB-E2E] FAILED:', err && err.stack ? err.stack : err);
  process.exit(1);
});
