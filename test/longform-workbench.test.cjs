'use strict';
/**
 * 工单 35 长文口播切片桌面工作台（应用层编排服务）测试：
 * - 粘贴 ≥2000 字长文 → 3–6 条可编辑切片清单（每条 3 镜）与逐条审校状态；
 * - 改一段只重做该段（横竖两版 1080P），其余切片文件字节与修改时间不变；
 * - 审校结论按切片指纹绑定，改词重做后自动失效回待审校；导出含审校记录 + checksums 的交付包；
 * - 输出目录限制在 outputRoot 内（renderer 不能传任意 outDir）。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const lib = require('../shared/longform-clips.cjs');
const { createLongformWorkbenchService, normalizeReviews, isInsideRoot } = require('../electron/services/longform-workbench-service.cjs');

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function makeArticle(minChars = 2300) {
  const sentences = [
    '小店拍口播，先把一个具体场景讲清楚，不要一口气把店里所有货都念一遍。',
    '顾客刷到视频时，心里只想弄明白你卖什么、适不适合自己、凭什么相信你。',
    '开场的头一句话要让人知道跟自己有关，比如赶时间的上班族或者想少放糖的家长。',
    '把镜头带到操作台，让观众看清刚出锅的状态和手上的动作，比堆形容词更有用。',
    '写完脚本自己读一遍，念着拗口的地方就改短，长句子拆成两段再说。',
    '录音时离手机近一点，关掉电视和风扇，语速比平常慢半拍，句号的地方停一下。',
    '剪辑只做三件事：删掉停顿、加大字字幕、把声音调清楚，别套太多花哨特效。',
    '发出去以后，看有多少人看到后半段、有多少人留言问地址、有多少人到店核销。',
  ];
  const paras = [];
  let total = 0;
  for (let p = 0; total < minChars; p += 1) {
    const block = [];
    for (let s = 0; s < 7; s += 1) block.push(sentences[(p + s) % sentences.length]);
    const text = `## 第 ${p + 1} 天练习重点\n\n${block.join('')}`;
    paras.push(text);
    total += lib.countSourceChars(block.join(''));
  }
  return paras.join('\n\n');
}

function makeFakeDeps() {
  const out = { calls: { frames: [], voice: 0, compose: [], ttsShots: 0 } };
  const renderFrames = async (jobs) => {
    out.calls.frames.push(...jobs.map((j) => ({ ratio: j.ratio, clipId: j.clipId, shotNo: j.shotNo, width: j.width, height: j.height, maxFgBottomPx: j.maxFgBottomPx })));
    const results = jobs.map((job) => {
      fs.mkdirSync(path.dirname(job.outPath), { recursive: true });
      const buf = Buffer.from(`PNG-${job.clipId}-${job.ratio}-${job.shotNo}-${job.width}x${job.height}`, 'utf8');
      fs.writeFileSync(job.outPath, buf);
      return { ok: true, path: job.outPath, sha256: sha(buf), bytes: buf.length, width: job.width, height: job.height, maxFgBottom: job.maxFgBottomPx - 90, limitPx: job.maxFgBottomPx, foregroundOk: true, shotNo: job.shotNo };
    });
    return { ok: true, results, elapsedMs: 1 };
  };
  const ttsEngine = {
    synthesizeShotsLocalBatch: async ({ shots, outDirRoot }) => {
      out.calls.voice += 1;
      return shots.map((shot, i) => {
        const dir = path.join(outDirRoot, `shot-${String(i + 1).padStart(2, '0')}`);
        fs.mkdirSync(dir, { recursive: true });
        const wav = path.join(dir, `audio-${String(i + 1).padStart(2, '0')}.wav`);
        fs.writeFileSync(wav, Buffer.from(`RIFF-${shot.narration}-${shot.shotNo}`));
        out.calls.ttsShots += 1;
        return { ok: true, audioPath: wav, durationSec: 3.2, text: shot.narration, engineUsed: 'windows-sapi-zh', voiceId: 'windows-sapi-zh' };
      });
    },
  };
  const ffmpegComposer = {
    composeFilm: async (payload) => {
      out.calls.compose.push({ width: payload.width, height: payload.height, outDir: payload.outDir, shots: payload.shots.length, title: payload.projectTitle });
      fs.mkdirSync(payload.outDir, { recursive: true });
      const mp4Path = path.join(payload.outDir, 'video-1080p.mp4');
      const srtPath = path.join(payload.outDir, 'subtitles.zh.srt');
      const vttPath = path.join(payload.outDir, 'subtitles.zh.vtt');
      fs.writeFileSync(mp4Path, Buffer.from(`MP4-${payload.width}x${payload.height}-${payload.shots.map((s) => s.narration).join('|')}`));
      fs.writeFileSync(srtPath, '1\n00:00:00,000 --> 00:00:03,200\n字幕\n');
      fs.writeFileSync(vttPath, 'WEBVTT\n\n00:00:00.000 --> 00:00:03.200\n字幕\n');
      return { ok: true, mp4Path, srtPath, vttPath, totalDurationSec: 9.6, plannedDurationSec: 9.6, width: payload.width, height: payload.height, fastLane: true, motionMode: 'kenburns', subtitleMode: 'per_shot_burn' };
    },
  };
  const complianceGuard = { checkCompliance: () => ({ allowed: true, status: 'pass', ruleVersion: 'test', mode: 'strict', summaryText: 'ok', hits: [] }) };
  out.deps = { renderFrames, ttsEngine, ffmpegComposer, complianceGuard };
  return out;
}

function walkFiles(dir, rel = '') {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) Object.assign(out, walkFiles(p, r));
    else if (e.isFile()) out[r] = { sha256: sha(fs.readFileSync(p)), mtimeMs: fs.statSync(p).mtimeMs, bytes: fs.statSync(p).size };
  }
  return out;
}

test('35 工作台：≥2000 字长文分析与不足 2000 字拒绝；输出目录限制在 outputRoot 内', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-lf-wb-'));
  const fake = makeFakeDeps();
  const wb = createLongformWorkbenchService({ outputRoot: root, getFfmpegInfo: () => ({ ok: true, ffmpegPath: process.execPath, ffprobePath: process.execPath }), serviceDeps: fake.deps });

  const tooShort = await wb.analyze({ text: '太短的文章，只有几句话。'.repeat(30) });
  assert.equal(tooShort.ok, false);
  assert.equal(tooShort.code, 'SOURCE_TOO_SHORT');
  assert.ok(tooShort.actualChars < 2000);

  const st = await wb.analyze({ text: makeArticle(2300), title: '小店口播练习课', brand: '邻街小店', languages: ['zh-CN', 'en-US'], clipCount: 3 });
  assert.equal(st.ok, true, st.error || '');
  assert.equal(isInsideRoot(root, st.outDir), true);
  assert.equal(fs.existsSync(path.join(st.outDir, 'series.json')), true);
  assert.equal(fs.existsSync(path.join(st.outDir, 'source.txt')), true);
  assert.equal(st.clips.length, 3);
  for (const c of st.clips) {
    assert.equal(c.shots.length, 3);
    assert.equal(c.composed, false);
    assert.equal(c.review.status, 'pending_review');
    assert.ok(c.fingerprint);
  }
  assert.deepEqual(st.totals, { clips: 3, composed: 0, stale: 0, approved: 0, needsRedo: 0, pending: 3 });

  // 非法 outDir（根外 / 根本身 / 穿越）一律拒绝
  const outside = path.join(os.tmpdir(), 'zw-lf-outside-not-allowed');
  for (const bad of [outside, root, path.join(root, '..', 'elsewhere')]) {
    const r1 = await wb.get({ outDir: bad });
    assert.equal(r1.ok, false);
    assert.equal(r1.code, 'OUTDIR_NOT_ALLOWED');
    const r2 = await wb.compose({ outDir: bad });
    assert.equal(r2.ok, false);
    assert.equal(r2.code, 'OUTDIR_NOT_ALLOWED');
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test('35 工作台：合成全部 → 改一段只重做该段（其余切片字节/时间戳不变）→ 审校结论绑定指纹 → 导出交付包', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-lf-wb-'));
  const fake = makeFakeDeps();
  const wb = createLongformWorkbenchService({ outputRoot: root, getFfmpegInfo: () => ({ ok: true, ffmpegPath: process.execPath, ffprobePath: process.execPath }), serviceDeps: fake.deps });

  const analyzed = await wb.analyze({ text: makeArticle(2300), title: '长文口播测试系列', brand: '邻街小店', languages: ['zh-CN', 'en-US'], clipCount: 3 });
  assert.equal(analyzed.ok, true);
  const outDir = analyzed.outDir;
  const clipIds = analyzed.clips.map((c) => c.id);
  assert.deepEqual(clipIds, ['clip-01', 'clip-02', 'clip-03']);

  // 合成全部未完成切片：3 切片 × 2 比例 = 6 次 compose，仅本条系列
  const composed = await wb.compose({ outDir });
  assert.equal(composed.ok, true, composed.error || '');
  assert.equal(composed.totals.composed, 3);
  assert.equal(composed.totals.stale, 0);
  assert.equal(fake.calls.compose.length, 6);
  for (const c of composed.clips) {
    assert.equal(c.composed, true);
    assert.equal(Boolean(c.videos['16:9'] && c.videos['9:16']), true);
    assert.equal(c.videos['16:9'].width, 1920); assert.equal(c.videos['16:9'].height, 1080);
    assert.equal(c.videos['9:16'].width, 1080); assert.equal(c.videos['9:16'].height, 1920);
    assert.equal(c.voiceLock.voiceId, 'windows-sapi-zh');
    assert.equal(c.voiceLock.consistent, true);
    assert.ok(c.videos['16:9'].subtitleFiles.includes('subtitles.zh-CN.srt'));
    assert.ok(c.videos['16:9'].subtitleFiles.includes('subtitles.en-US.srt'));
    assert.equal(typeof c.ratioTimingsMs['16:9'], 'number');
    assert.equal(typeof c.ratioTimingsMs['9:16'], 'number');
  }
  // 再点合成全部：全部复用，不新增渲染/TTS/合成调用
  const callsAfterAll = { frames: fake.calls.frames.length, voice: fake.calls.voice, compose: fake.calls.compose.length };
  const noop = await wb.compose({ outDir });
  assert.equal(noop.ok, true);
  assert.deepEqual(noop.results.map((r) => r.reused), [true, true, true]);
  assert.equal(fake.calls.frames.length, callsAfterAll.frames);
  assert.equal(fake.calls.voice, callsAfterAll.voice);
  assert.equal(fake.calls.compose.length, callsAfterAll.compose);

  // 审校校验：通过必须填审校人；需重做必须填意见
  const noReviewer = await wb.review({ outDir, clipId: 'clip-01', status: 'approved', reviewer: '', note: '' });
  assert.equal(noReviewer.ok, false); assert.equal(noReviewer.code, 'REVIEWER_REQUIRED');
  const noNote = await wb.review({ outDir, clipId: 'clip-03', status: 'needs_redo', reviewer: '审校员甲', note: '' });
  assert.equal(noNote.ok, false); assert.equal(noNote.code, 'REVIEW_NOTE_REQUIRED');
  // 先给 clip-01 通过审校，稍后改词重做后应自动回到待审校
  const rv1 = await wb.review({ outDir, clipId: 'clip-01', status: 'approved', reviewer: '审校员甲', note: '首段通过' });
  assert.equal(rv1.ok, true);
  const rv2 = await wb.review({ outDir, clipId: 'clip-02', status: 'approved', reviewer: '审校员甲', note: '口播顺' });
  assert.equal(rv2.ok, true);
  const rv3 = await wb.review({ outDir, clipId: 'clip-03', status: 'needs_redo', reviewer: '审校员甲', note: '结尾再短一点' });
  assert.equal(rv3.ok, true);
  assert.equal(rv3.totals.approved, 2); assert.equal(rv3.totals.needsRedo, 1); assert.equal(rv3.totals.pending, 0);
  // 非法的 status
  const badStatus = await wb.review({ outDir, clipId: 'clip-02', status: 'shipped', reviewer: 'x' });
  assert.equal(badStatus.ok, false); assert.equal(badStatus.code, 'BAD_REVIEW_STATUS');

  // 改一段：缺理由直接拒绝；OutDir 合法后只重做 clip-01
  const noReason = await wb.redo({ outDir, clipId: 'clip-01', lines: ['x', 'y', 'z'] });
  assert.equal(noReason.ok, false); assert.equal(noReason.code, 'REASON_REQUIRED');
  const unchanged = await wb.redo({ outDir, clipId: 'clip-01', title: analyzed.clips[0].title, lines: analyzed.clips[0].shots.map((s) => s.narration), reason: '没有改动' });
  assert.equal(unchanged.ok, false); assert.equal(unchanged.code, 'NO_CHANGE');

  // 记录改前 clip-02 / clip-03 全部文件哈希与修改时间
  const clipsRoot = path.join(outDir, 'clips');
  const keep2 = walkFiles(path.join(clipsRoot, 'clip-02'));
  const keep3 = walkFiles(path.join(clipsRoot, 'clip-03'));
  const before1 = walkFiles(path.join(clipsRoot, 'clip-01'));
  const callsBeforeRedo = { frames: fake.calls.frames.length, voice: fake.calls.voice, compose: fake.calls.compose.length };
  const newLine = '这是桌面工作台里改过的第二句口播，更短更像人话。';
  const redone = await wb.redo({ outDir, clipId: 'clip-01', shotNo: 2, narration: newLine, reason: '第二句太长，改短' });
  assert.equal(redone.ok, true, redone.error || '');
  // 只重做 clip-01：只新增 6 帧、1 次配音、2 次合成（横竖两版），全部 clipId=clip-01
  assert.equal(fake.calls.frames.length, callsBeforeRedo.frames + 6);
  assert.equal(fake.calls.frames.slice(callsBeforeRedo.frames).every((f) => f.clipId === 'clip-01'), true);
  assert.equal(fake.calls.voice, callsBeforeRedo.voice + 1);
  assert.equal(fake.calls.compose.length, callsBeforeRedo.compose + 2);
  assert.deepEqual(fake.calls.compose.slice(callsBeforeRedo.compose).map((c) => `${c.width}x${c.height}`).sort(), ['1080x1920', '1920x1080']);
  assert.deepEqual(fake.calls.compose.slice(callsBeforeRedo.compose).map((c) => c.outDir.replace(/\\/g, '/').split('/').slice(-2).join('/')).sort(), ['clip-01/16x9', 'clip-01/9x16']);
  // 其余片段文件字节与修改时间完全不变
  assert.equal(JSON.stringify(walkFiles(path.join(clipsRoot, 'clip-02'))), JSON.stringify(keep2));
  assert.equal(JSON.stringify(walkFiles(path.join(clipsRoot, 'clip-03'))), JSON.stringify(keep3));
  // clip-01 两版成片确实变了（含新词，不含旧句）
  const c1After = walkFiles(path.join(clipsRoot, 'clip-01'));
  assert.notEqual(c1After['16x9/video-1080p.mp4'].sha256, before1['16x9/video-1080p.mp4'].sha256);
  assert.notEqual(c1After['9x16/video-1080p.mp4'].sha256, before1['9x16/video-1080p.mp4'].sha256);
  const mp4Text = fs.readFileSync(path.join(clipsRoot, 'clip-01', '16x9', 'video-1080p.mp4'), 'utf8');
  assert.ok(mp4Text.includes(newLine));
  assert.ok(!mp4Text.includes(analyzed.clips[0].shots[1].narration));
  assert.deepEqual(redone.redo.changedFields, ['shot2.narration']);
  assert.equal(redone.redo.reason, '第二句太长，改短');
  assert.equal(redone.redo.clipId, 'clip-01');
  assert.equal(typeof redone.redo.elapsedMs, 'number');
  assert.equal(redone.redo.before['16:9'].sha256, before1['16x9/video-1080p.mp4'].sha256);
  assert.equal(redone.redo.after['16:9'].sha256, c1After['16x9/video-1080p.mp4'].sha256);
  assert.equal(typeof redone.redo.ratioTimingsMs['16:9'], 'number');
  // 审校：clip-01 改词后自动回到待审校；clip-02 / clip-03 审校保留
  const byId = Object.fromEntries(redone.clips.map((c) => [c.id, c]));
  assert.equal(byId['clip-01'].review.status, 'pending_review');
  assert.equal(byId['clip-02'].review.status, 'approved');
  assert.equal(byId['clip-02'].review.reviewer, '审校员甲');
  assert.equal(byId['clip-03'].review.status, 'needs_redo');
  assert.equal(redone.totals.approved, 1); assert.equal(redone.totals.needsRedo, 1); assert.equal(redone.totals.pending, 1);

  // 导出系列交付包：checksums 100% 通过；review-log 带逐条审校状态/审校人/意见
  const exp = await wb.exportPack({ outDir });
  assert.equal(exp.ok, true, exp.error || '');
  assert.equal(exp.export.checksumOk, true);
  assert.equal(exp.export.checkedCount, exp.export.checksumLines);
  assert.deepEqual(exp.export.reviewTotals, { clips: 3, deliverables: 6, pending: 2, approved: 2, needs_redo: 2 });
  const JSZip = require('jszip');
  const zip = await JSZip.loadAsync(fs.readFileSync(exp.export.zipPath));
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
  for (const cid of ['clip-01', 'clip-02', 'clip-03']) {
    assert.ok(names.includes(`${cid}/${cid}-16x9-1080p.mp4`));
    assert.ok(names.includes(`${cid}/${cid}-9x16-1080p.mp4`));
  }
  assert.ok(names.includes('review-log.json'));
  assert.ok(names.includes('acceptance-report.html'));
  assert.ok(names.includes('checksums.txt'));
  assert.ok(names.includes('series.json'));
  const checksumText = await zip.file('checksums.txt').async('string');
  const checksumLines = checksumText.trim().split(/\r?\n/);
  assert.equal(checksumLines.length, names.length - 1, 'zip 内文件数 = checksums 行数 + checksums.txt');
  for (const line of checksumLines) {
    const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
    assert.ok(m, `checksum 行格式：${line}`);
    const data = await zip.file(m[2]).async('nodebuffer');
    assert.equal(sha(data), m[1], `zip 内 ${m[2]} 哈希一致`);
  }
  const reviewLog = JSON.parse(await zip.file('review-log.json').async('string'));
  const e1 = reviewLog.entries.find((e) => e.clipId === 'clip-01');
  const e2 = reviewLog.entries.find((e) => e.clipId === 'clip-02');
  const e3 = reviewLog.entries.find((e) => e.clipId === 'clip-03');
  assert.equal(e1.reviewStatus, 'pending_review'); assert.equal(e1.reviewer, '');
  assert.equal(e2.reviewStatus, 'approved'); assert.equal(e2.reviewer, '审校员甲'); assert.equal(e2.reviewNote, '口播顺');
  assert.equal(e3.reviewStatus, 'needs_redo'); assert.equal(e3.reviewNote, '结尾再短一点');
  // 改词后的 clip-01 成片指纹与 clip-result 一致
  const res1 = JSON.parse(fs.readFileSync(path.join(clipsRoot, 'clip-01', 'clip-result.json'), 'utf8'));
  assert.equal(e1.mp4Sha256, res1.videos['16:9'].sha256);
  // 旧审校绑定旧指纹：手工伪造旧指纹的审校记录在 normalizeReviews 后失效回待审
  const seriesNow = JSON.parse(fs.readFileSync(path.join(outDir, 'series.json'), 'utf8'));
  const forged = { ...seriesNow, reviews: { ...(seriesNow.reviews || {}), 'clip-02': { ...(seriesNow.reviews['clip-02'] || {}), fingerprint: 'deadbeef' } } };
  assert.equal(normalizeReviews(forged)['clip-02'].status, 'pending_review');
  // 改词后未重做 → 导出被明确拒绝（旧片不能冒充）
  const seriesStale = JSON.parse(fs.readFileSync(path.join(outDir, 'series.json'), 'utf8'));
  const libEdit = lib.applyClipEdit(seriesStale, { clipId: 'clip-02', shotNo: 1, narration: '改了一句但还没重做。', reason: '测试未重做' });
  fs.writeFileSync(path.join(outDir, 'series.json'), JSON.stringify(libEdit.series, null, 2) + '\n', 'utf8');
  const blocked = await wb.exportPack({ outDir });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'CLIPS_NOT_COMPOSED');
  assert.deepEqual(blocked.missing, ['clip-02']);

  fs.rmSync(root, { recursive: true, force: true });
});
