'use strict';
/** 单测用 fake headless worker：与 electron/workers/headless-worker.cjs 同协议，不启动 Electron/FFmpeg。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const JSZip = require('jszip');
const complianceGuard = require('../../shared/compliance-guard.cjs');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** 与真实 worker/sandbox-service 一致：按 job.complianceMode / complianceDictPath 生成合规报告。 */
function buildComplianceReport(job, sceneId, inputs) {
  let dict = null;
  if (job.complianceDictPath) dict = complianceGuard.loadComplianceDict(job.complianceDictPath);
  return complianceGuard.checkCompliance({ sceneId: sceneId || 'ecommerce', inputs: inputs || {}, mode: job.complianceMode || 'warn', dict });
}

function arg(name) { const h = process.argv.find((a) => a.startsWith(`--${name}=`)); return h ? h.slice(name.length + 3) : ''; }
function write(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, 'utf8'); return { path: file, sha256: sha256(Buffer.from(text, 'utf8')), bytes: Buffer.byteLength(text) }; }

async function makeZip(zipPath, entries) {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  const checks = Object.entries(entries).map(([name, content]) => `${sha256(Buffer.from(content, typeof content === 'string' ? 'utf8' : undefined))}  ${name}`).join('\n') + '\n';
  zip.file('checksums.txt', checks);
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  fs.mkdirSync(path.dirname(zipPath), { recursive: true }); fs.writeFileSync(zipPath, buf);
  return { zipPath, zipSha256: sha256(buf), bytes: buf.length };
}

async function main() {
  const job = JSON.parse(fs.readFileSync(arg('job'), 'utf8'));
  const jobId = job.jobId || 'job';
  const baseDir = path.join(job.outRoot, 'fake-artifacts', jobId);
  let result;
  if (job.action === 'compose') {
    const runId = `fake-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const seedKey = JSON.stringify({ scene: job.sceneId, inputs: job.inputs, title: job.projectTitle });
    const lines = (job.inputs && job.inputs.lines && job.inputs.lines.length ? job.inputs.lines : ['l1', 'l2', 'l3', 'l4', 'l5', 'l6']);
    const frames = []; const wavs = []; const tracks = []; const shots = [];
    for (let i = 1; i <= 6; i += 1) {
      const f = write(path.join(baseDir, `frame-${i}.png`), `FAKE-PNG|${runId}|${i}|${seedKey}|${lines[i - 1] || ''}`);
      frames.push({ shotNo: i, path: f.path, sha256: f.sha256, bytes: f.bytes });
      const w = write(path.join(baseDir, `audio-${i}.wav`), `FAKE-WAV|${runId}|${i}|${lines[i - 1] || ''}`);
      wavs.push({ shotNo: i, path: w.path, sha256: w.sha256, bytes: w.bytes, voiceId: 'fake:voice', engineUsed: 'fake-local-voice', speakerId: '', speakerName: '', text: lines[i - 1] || '', durationSec: 1.5 });
      tracks.push({ shotNo: i, voiceId: 'fake:voice', engineUsed: 'fake-local-voice', text: lines[i - 1] || '', durationSec: 1.5, audioPath: w.path });
      shots.push({ shotNo: i, subtitle: lines[i - 1] || '', narration: lines[i - 1] || '' });
    }
    const video = write(path.join(baseDir, 'video-1080p.mp4'), `FAKE-MP4|${runId}|${seedKey}`);
    const srt = '1\n00:00:00,000 --> 00:00:09,000\nfake\n';
    const srtInfo = write(path.join(baseDir, 'subtitles.zh.srt'), srt);
    const entries = { 'final/video-1080p.mp4': fs.readFileSync(video.path), 'sop/sample.sop.json': '{"meta":{"id":"product-launch-ad-loop"}}' };
    for (let i = 1; i <= 6; i += 1) entries[`final/shot-0${i}.png`] = fs.readFileSync(frames[i - 1].path);
    entries['review-log.json'] = JSON.stringify([{ decision: 'approve', reviewer: 'fake', note: 'fake approve' }]);
    const compliance = buildComplianceReport(job, job.sceneId, job.inputs || {});
    entries['compliance-report.json'] = JSON.stringify(compliance, null, 2) + '\n';
    const zip = await makeZip(path.join(baseDir, 'pack.zip'), entries);
    const reviewLog = [{ decision: 'approve', reviewer: '一屏预检助手', reviewerRole: '发布前预检', note: 'fake precheck approve', targetNodeId: '', outputHash: sha256(Buffer.from(video.sha256)), attempt: 1, createdAt: new Date().toISOString() }];
    result = {
      ok: true, action: 'compose', runId, stage: 'exported', sceneId: job.sceneId, projectTitle: job.projectTitle, compliance,
      videoPath: video.path, videoSha256: video.sha256, videoBytes: video.bytes, durationSec: 9.0, width: 1920, height: 1080,
      framesMode: (job.sceneId === 'article' || job.sceneId === 'stage3d') ? 'preview-static' : 'dynamic', motionMode: 'kenburns_push_1.04_bottom_anchor', fastLane: true, subtitleMode: 'per_shot_burn',
      posterPath: frames[0].path, srtPath: srtInfo.path, srtText: srt, frames, wavs, tracks, shots, reviewLog,
      delivery: { zipPath: zip.zipPath, zipName: 'fake-pack.zip', bytes: zip.bytes, zipSha256: zip.zipSha256, files: Object.keys(entries), unpackDir: '' },
      verify: { ok: true, checkedCount: Object.keys(entries).length, totalFilesExcludingChecksums: Object.keys(entries).length, unchecked: [], errors: [] },
    };
  } else if (job.action === 'redo') {
    const prev = job.previous || {};
    const shotNo = Number(job.shotNo); const line = job.line || '';
    const attempt = (prev.reviewLog || []).length + 1;
    const frames = []; const wavs = []; const tracks = []; const shots = [];
    for (let i = 1; i <= 6; i += 1) {
      if (i === shotNo) {
        const f = write(path.join(baseDir, `frame-${i}-redo.png`), `FAKE-PNG-REDO|${job.runId}|${i}|${line}|${attempt}`);
        frames.push({ shotNo: i, path: f.path, sha256: f.sha256, bytes: f.bytes });
        const w = write(path.join(baseDir, `audio-${i}-redo.wav`), `FAKE-WAV-REDO|${job.runId}|${i}|${line}|${attempt}`);
        wavs.push({ shotNo: i, path: w.path, sha256: w.sha256, bytes: w.bytes, voiceId: 'fake:voice', engineUsed: 'fake-local-voice', speakerId: job.speakerId || '', speakerName: '', text: line, durationSec: 1.5 });
        tracks.push({ shotNo: i, voiceId: 'fake:voice', engineUsed: 'fake-local-voice', text: line, durationSec: 1.5, audioPath: w.path });
        shots.push({ shotNo: i, subtitle: line, narration: line });
      } else {
        const pf = (prev.frames || []).find((x) => x.shotNo === i); const pw = (prev.wavs || []).find((x) => x.shotNo === i);
        frames.push({ shotNo: i, path: pf.path, sha256: pf.sha256, bytes: pf.bytes });
        wavs.push({ shotNo: i, path: pw.path, sha256: pw.sha256, bytes: pw.bytes, voiceId: pw.voiceId, engineUsed: pw.engineUsed, text: (prev.lines || [])[i - 1] || pw.text || '', durationSec: pw.durationSec });
        tracks.push({ shotNo: i, voiceId: pw.voiceId, engineUsed: pw.engineUsed, text: (prev.lines || [])[i - 1] || pw.text || '', durationSec: pw.durationSec, audioPath: pw.path });
        shots.push({ shotNo: i, subtitle: (prev.lines || [])[i - 1] || '', narration: (prev.lines || [])[i - 1] || '' });
      }
    }
    const video = write(path.join(baseDir, 'video-1080p.mp4'), `FAKE-MP4-REDO|${job.runId}|${shotNo}|${line}|${attempt}|${prev.videoSha256 || ''}`);
    const entries = { 'final/video-1080p.mp4': fs.readFileSync(video.path) };
    for (let i = 1; i <= 6; i += 1) entries[`final/shot-0${i}.png`] = fs.readFileSync(frames[i - 1].path);
    const redoLines = (prev.lines || []).slice(); redoLines[shotNo - 1] = line;
    const compliance = buildComplianceReport(job, job.sceneId || prev.sceneId || 'ecommerce', { ...(prev.inputs || {}), lines: redoLines });
    entries['compliance-report.json'] = JSON.stringify(compliance, null, 2) + '\n';
    const zip = await makeZip(path.join(baseDir, 'pack.zip'), entries);
    const reject = { decision: 'reject', reviewer: '一屏导演台', reviewerRole: '单镜重做', note: `驳回理由：${job.reason}；第 ${shotNo} 镜台词重写为「${line}」；仅重做该镜本机配音，其余 5 镜复用已有 WAV。`, targetNodeId: `shot_${shotNo}`, outputHash: sha256(Buffer.from(String(attempt))), attempt, createdAt: new Date().toISOString() };
    const approve = { decision: 'approve', reviewer: '一屏预检助手', reviewerRole: '发布前预检', note: `第 ${shotNo} 镜局部重做自动复检通过`, targetNodeId: '', outputHash: sha256(Buffer.from(String(attempt) + 'a')), attempt: attempt + 1, createdAt: new Date().toISOString() };
    const reviewLog = [...(prev.reviewLog || []), reject, approve];
    result = {
      ok: true, action: 'redo', runId: job.runId, stage: 'exported', sceneId: job.sceneId || prev.sceneId || '', compliance, videoPath: video.path, videoSha256: video.sha256, videoBytes: video.bytes,
      durationSec: 9.0, width: 1920, height: 1080, framesMode: 'dynamic', motionMode: 'kenburns_push_1.04_bottom_anchor', fastLane: true, subtitleMode: 'per_shot_burn',
      posterPath: frames[0].path, srtPath: '', srtText: '', frames, wavs, tracks, shots, reviewLog,
      delivery: { zipPath: zip.zipPath, zipName: 'fake-pack.zip', bytes: zip.bytes, zipSha256: zip.zipSha256, files: Object.keys(entries), unpackDir: '' },
      verify: { ok: true, checkedCount: Object.keys(entries).length, totalFilesExcludingChecksums: Object.keys(entries).length, unchecked: [], errors: [] },
      redo: { shotNo, line, reusedShots: 5, reusedShotNos: [1, 2, 3, 4, 5, 6].filter((n) => n !== shotNo), ttsCallsDelta: 1, frameRendered: true },
    };
  } else if (job.action === 'applyShotAsset') {
    const prev = job.previous || {};
    const shotNo = Number(job.shotNo); const version = String(job.version || ''); const action = job.composeAction === 'ab-undo' ? 'ab-undo' : 'ab-apply';
    // 与真实场景一致：素材回灌帧落在同一 run 的固定目录/固定文件名（scene-…-shot-0N-asset-vN.png），回退同一版本路径与指纹都恢复
    const assetBaseDir = path.join(job.outRoot, 'fake-artifacts', `run-${job.runId}`);
    const frames = []; const wavs = (prev.wavs || []).map((w) => ({ ...w })); const tracks = (prev.tracks || []).map((t) => ({ ...t })); const shots = (prev.shots || []).map((s) => ({ ...s }));
    for (let i = 1; i <= 6; i += 1) {
      const pf = (prev.frames || []).find((x) => x.shotNo === i) || {};
      if (i === shotNo) {
        // 同一 runId + 同一素材版本/指纹 → 同一帧指纹（模拟确定性渲染，确保 ab-undo 回退到 v1 可核验）
        const f = write(path.join(assetBaseDir, `frame-${i}-asset-${version}.png`), `FAKE-PNG-ASSET|${job.runId}|${i}|${version}|${job.assetSha256}`);
        frames.push({ shotNo: i, path: f.path, sha256: f.sha256, bytes: f.bytes, assetVersion: version, assetSha256: job.assetSha256, assetAction: action, basePath: pf.basePath || pf.path || '', baseSha256: pf.baseSha256 || pf.sha256 || '' });
      } else {
        frames.push({ ...pf });
      }
    }
    const video = write(path.join(assetBaseDir, 'video-1080p.mp4'), `FAKE-MP4-ASSET|${job.runId}|${shotNo}|${version}|${action}|${prev.videoSha256 || ''}|${prev.reviewLog ? prev.reviewLog.length : 0}`);
    const entries = { 'final/video-1080p.mp4': fs.readFileSync(video.path) };
    for (let i = 1; i <= 6; i += 1) entries[`final/shot-0${i}.png`] = fs.readFileSync(frames[i - 1].path);
    const prevReview = prev.reviewLog || [];
    const reject = {
      decision: 'reject', reviewer: '一屏导演台', reviewerRole: action === 'ab-undo' ? '单镜素材回退' : '单镜素材回灌',
      note: `驳回理由：${job.reason}；第 ${shotNo} 镜画面${action === 'ab-undo' ? '回退' : '回灌'}为抽卡版本 ${version}（素材 SHA-256 ${String(job.assetSha256 || '').slice(0, 12)}…）；仅重渲染该镜动态帧并重新合成 1080P 成片，其余 5 镜动态帧与本机 WAV 全部复用（0 次 TTS 调用）。`,
      targetNodeId: `shot_${shotNo}`, targetNodeTitle: `第 ${shotNo} 镜`, rejectReason: job.reason, shotAssetVersion: version, shotAssetSha256: job.assetSha256, composeAction: action,
      attempt: prevReview.length + 1, createdAt: new Date().toISOString(),
    };
    const approve = {
      decision: 'approve', reviewer: '一屏预检助手', reviewerRole: '发布前预检',
      note: `第 ${shotNo} 镜素材${action === 'ab-undo' ? '回退' : '回灌'}自动复检通过：新动态帧已通过前景非空与字幕净空校验，成片重新合成完成；其余 5 镜动态帧与本机 WAV 复用未改动。`,
      targetNodeId: '', shotAssetVersion: version, shotAssetSha256: job.assetSha256, composeAction: action,
      attempt: prevReview.length + 2, createdAt: new Date().toISOString(),
    };
    const reviewLog = [...prevReview, reject, approve];
    entries['review-log.json'] = JSON.stringify(reviewLog);
    const compliance = buildComplianceReport(job, job.sceneId || prev.sceneId || 'ecommerce', { ...(prev.inputs || {}), lines: prev.lines || [] });
    entries['compliance-report.json'] = JSON.stringify(compliance, null, 2) + '\n';
    const zip = await makeZip(path.join(assetBaseDir, 'pack.zip'), entries);
    const targetFrame = frames[shotNo - 1];
    result = {
      ok: true, action: 'applyShotAsset', runId: job.runId, stage: 'exported', sceneId: job.sceneId || prev.sceneId || '', compliance, videoPath: video.path, videoSha256: video.sha256, videoBytes: video.bytes,
      durationSec: 9.0, width: 1920, height: 1080, framesMode: 'dynamic', motionMode: 'kenburns_push_1.04_bottom_anchor', fastLane: true, subtitleMode: 'per_shot_burn',
      posterPath: frames[0].path, srtPath: '', srtText: '', frames, wavs, tracks, shots, reviewLog,
      delivery: { zipPath: zip.zipPath, zipName: 'fake-pack.zip', bytes: zip.bytes, zipSha256: zip.zipSha256, files: Object.keys(entries), unpackDir: '' },
      verify: { ok: true, checkedCount: Object.keys(entries).length, totalFilesExcludingChecksums: Object.keys(entries).length, unchecked: [], errors: [] },
      shotAsset: { action, shotNo, version, assetSha256: job.assetSha256, reason: job.reason, framePath: targetFrame.path, frameSha256: targetFrame.sha256, frameForeground: { ok: true, lumaStd: 42, colorBuckets: 300 }, frameAttempts: 1, reusedShots: 5, reusedShotNos: [1, 2, 3, 4, 5, 6].filter((n) => n !== shotNo), ttsCallsDelta: 0 },
    };
  } else {
    result = { ok: false, code: 'BAD_ACTION', error: 'fake worker unknown action ' + job.action };
  }
  write(job.resultPath, JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 2);
}
main().catch((e) => { try { const jobPath = arg('job'); const j = JSON.parse(fs.readFileSync(jobPath, 'utf8')); write(j.resultPath, JSON.stringify({ ok: false, code: 'FAKE_WORKER_ERROR', error: String(e.stack || e) })); } catch { /* ignore */ } process.exit(2); });
