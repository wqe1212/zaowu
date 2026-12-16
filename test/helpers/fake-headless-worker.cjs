'use strict';
/** 单测用 fake headless worker：与 electron/workers/headless-worker.cjs 同协议，不启动 Electron/FFmpeg。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const JSZip = require('jszip');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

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
    const zip = await makeZip(path.join(baseDir, 'pack.zip'), entries);
    const reviewLog = [{ decision: 'approve', reviewer: '一屏预检助手', reviewerRole: '发布前预检', note: 'fake precheck approve', targetNodeId: '', outputHash: sha256(Buffer.from(video.sha256)), attempt: 1, createdAt: new Date().toISOString() }];
    result = {
      ok: true, action: 'compose', runId, stage: 'exported', sceneId: job.sceneId, projectTitle: job.projectTitle,
      videoPath: video.path, videoSha256: video.sha256, videoBytes: video.bytes, durationSec: 9.0, width: 1920, height: 1080,
      framesMode: job.sceneId === 'training' ? 'preview-static' : 'dynamic', motionMode: 'kenburns_push_1.04_bottom_anchor', fastLane: true, subtitleMode: 'per_shot_burn',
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
    const zip = await makeZip(path.join(baseDir, 'pack.zip'), entries);
    const reject = { decision: 'reject', reviewer: '一屏导演台', reviewerRole: '单镜重做', note: `驳回理由：${job.reason}；第 ${shotNo} 镜台词重写为「${line}」；仅重做该镜本机配音，其余 5 镜复用已有 WAV。`, targetNodeId: `shot_${shotNo}`, outputHash: sha256(Buffer.from(String(attempt))), attempt, createdAt: new Date().toISOString() };
    const approve = { decision: 'approve', reviewer: '一屏预检助手', reviewerRole: '发布前预检', note: `第 ${shotNo} 镜局部重做自动复检通过`, targetNodeId: '', outputHash: sha256(Buffer.from(String(attempt) + 'a')), attempt: attempt + 1, createdAt: new Date().toISOString() };
    const reviewLog = [...(prev.reviewLog || []), reject, approve];
    result = {
      ok: true, action: 'redo', runId: job.runId, stage: 'exported', sceneId: '', videoPath: video.path, videoSha256: video.sha256, videoBytes: video.bytes,
      durationSec: 9.0, width: 1920, height: 1080, framesMode: 'dynamic', motionMode: 'kenburns_push_1.04_bottom_anchor', fastLane: true, subtitleMode: 'per_shot_burn',
      posterPath: frames[0].path, srtPath: '', srtText: '', frames, wavs, tracks, shots, reviewLog,
      delivery: { zipPath: zip.zipPath, zipName: 'fake-pack.zip', bytes: zip.bytes, zipSha256: zip.zipSha256, files: Object.keys(entries), unpackDir: '' },
      verify: { ok: true, checkedCount: Object.keys(entries).length, totalFilesExcludingChecksums: Object.keys(entries).length, unchecked: [], errors: [] },
      redo: { shotNo, line, reusedShots: 5, reusedShotNos: [1, 2, 3, 4, 5, 6].filter((n) => n !== shotNo), ttsCallsDelta: 1, frameRendered: true },
    };
  } else {
    result = { ok: false, code: 'BAD_ACTION', error: 'fake worker unknown action ' + job.action };
  }
  write(job.resultPath, JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 2);
}
main().catch((e) => { try { const jobPath = arg('job'); const j = JSON.parse(fs.readFileSync(jobPath, 'utf8')); write(j.resultPath, JSON.stringify({ ok: false, code: 'FAKE_WORKER_ERROR', error: String(e.stack || e) })); } catch { /* ignore */ } process.exit(2); });
