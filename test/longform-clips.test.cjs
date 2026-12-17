'use strict';
/**
 * 长文口播切片矩阵测试：
 * - ≥2000 字长文 → 3-6 条切片、每条 3 镜；不足 2000 字明确拒绝；
 * - 改一段只改该切片指纹，其余切片原样不动；单段重做只重做该段（其余产物字节/时间戳不变）；
 * - 同一清单横屏 16:9（1920×1080）与竖屏 9:16（1080×1920）双 1080P；
 * - 导出系列交付包：逐条审校记录 + checksums + zip。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const lib = require('../shared/longform-clips.cjs');
const tpl = require('../shared/longform-frame-templates.cjs');
const { createLongformService } = require('../electron/services/longform-service.cjs');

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
    // 加一个固定编号的小标题段落，检验小标题不假装口播句子
    const text = `## ${['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'][p % 12]}、第 ${p + 1} 天练习重点\n\n${block.join('')}`;
    paras.push(text);
    total += lib.countSourceChars(block.join(''));
  }
  return paras.join('\n\n');
}

test('长文分析：≥2000 字生成 3-6 条切片，每条 3 镜，标题行不入口播', () => {
  const article = makeArticle(2300);
  assert.ok(lib.countSourceChars(article) >= 2300);
  const s = lib.analyzeLongform({ text: article, filename: 'guide.md', brand: '邻街小店', title: '小店口播练习课' });
  assert.equal(s.schema, 'zaowu-longform-series-v1');
  assert.equal(s.source.chars >= 2300, true);
  assert.ok(s.clips.length >= 3 && s.clips.length <= 6, `切片数 ${s.clips.length}`);
  assert.deepEqual(s.orientations, ['16:9', '9:16']);
  assert.equal(s.brand, '邻街小店');
  assert.equal(s.voiceProfile, 'brand-lock');
  assert.deepEqual(lib.validateSeries(s), []);
  for (const c of s.clips) {
    assert.equal(c.shots.length, 3);
    assert.deepEqual(c.shots.map((x) => x.role), ['hook', 'point', 'takeaway']);
    for (const shot of c.shots) {
      assert.ok(shot.narration.length > 4);
      assert.ok(shot.subtitle.length > 0);
      assert.ok(!/^[一二三四五六七八九十]+、/.test(shot.narration), `小标题混进口播：${shot.narration}`);
      assert.ok(!/第 \d+ 天练习重点/.test(shot.narration), '小标题不应被当口播');
    }
    assert.equal(c.fingerprint, lib.clipFingerprint(c));
    assert.equal(c.subtitleI18n['zh-CN'].length, 3);
  }
  // 确定性：同文再跑一遍，指纹与切片完全一致
  const s2 = lib.analyzeLongform({ text: article, filename: 'guide.md', brand: '邻街小店', title: '小店口播练习课' });
  assert.deepEqual(s2.clips.map((c) => c.fingerprint), s.clips.map((c) => c.fingerprint));
});

test('长文不足 2000 字与 HTML/网页输入边界', () => {
  assert.throws(() => lib.analyzeLongform({ text: '太短的文章，只有几句话。'.repeat(30) }), (e) => e.code === 'SOURCE_TOO_SHORT' && e.actualChars < 2000);
  const article = makeArticle(2100);
  const html = `<!doctype html><html><head><style>body{color:red}</style><script>alert(1)</script></head><body><article><h1>网页长文标题</h1>${article.split('\n\n').map((p) => `<p>${p.replace(/^## .+\n\n/, '')}</p>`).join('')}</article></body></html>`;
  const s = lib.analyzeLongform({ text: html, filename: 'long.html', brand: '网页品牌' });
  assert.ok(s.source.chars >= 2000, `HTML 剥离后字数 ${s.source.chars}`);
  assert.ok(!s.clips.some((c) => c.shots.some((x) => /<p>|alert|color:red/.test(x.narration))));
  assert.equal(lib.stripHtml(html).includes('alert'), false);
  assert.deepEqual(lib.normalizeSourceText('a &amp; b &lt;c&gt;', 'x.html'), 'a & b <c>');
});

test('改一段只改该切片：其余切片指纹与内容原样，reason 必填', () => {
  const s = lib.analyzeLongform({ text: makeArticle(2300), filename: 'a.md', brand: '邻街小店' });
  const beforeOthers = JSON.stringify(s.clips.slice(1));
  assert.throws(() => lib.applyClipEdit(s, { clipId: 'clip-01', narration: '改词' }), (e) => e.code === 'REASON_REQUIRED');
  assert.throws(() => lib.applyClipEdit(s, { clipId: 'clip-99', narration: '改词', reason: 'x' }), (e) => e.code === 'CLIP_NOT_FOUND');
  const r = lib.applyClipEdit(s, { clipId: 'clip-01', shotNo: 2, narration: '把要点改成一句更短的人话，观众一听就懂。', reason: '口播太长' });
  assert.equal(r.changed, true);
  assert.equal(r.series.clips[0].fingerprint, r.afterFingerprint);
  assert.notEqual(r.afterFingerprint, r.beforeFingerprint);
  assert.equal(r.series.clips[0].revision, 2);
  assert.equal(r.series.clips[0].redoHistory.length, 1);
  assert.equal(r.series.clips[0].shots[1].narration, '把要点改成一句更短的人话，观众一听就懂。');
  assert.equal(r.series.clips[0].shots[1].subtitle, '把要点改成一句更短的人话，观众一听就懂。');
  // 其余切片对象与改前完全一致（指纹/内容零变化）
  assert.equal(JSON.stringify(r.series.clips.slice(1)), beforeOthers);
  assert.deepEqual(r.changedFields, ['shot2.narration']);
  // 改回/无变化不触发指纹变化
  const r2 = lib.applyClipEdit(r.series, { clipId: 'clip-01', shotNo: 2, narration: '把要点改成一句更短的人话，观众一听就懂。', reason: '原样' });
  assert.equal(r2.changed, false);
  // 多语言字幕与标题由编辑者提供，不机翻造假
  const r3 = lib.applyClipEdit(r.series, { clipId: 'clip-01', title: '新标题：三句话讲清口播', subtitleI18n: { 'en-US': ['Opening line', 'One clear point', 'Remember this'] }, reason: '加英文字幕并改标题' });
  assert.equal(r3.changed, true);
  assert.equal(r3.series.clips[0].title, '新标题：三句话讲清口播');
  assert.deepEqual(r3.series.clips[0].subtitleI18n['en-US'], ['Opening line', 'One clear point', 'Remember this']);
  assert.equal(r3.series.clips[0].subtitleI18n['zh-CN'].length, 3);
  assert.ok(r3.series.languages.includes('en-US'));
  assert.equal(JSON.stringify(r3.series.clips.slice(1)), beforeOthers);
});

test('双比例模板：1920×1080 与 1080×1920 各自原生尺寸，底部字幕净空留白，无脚本/外链', () => {
  const s = lib.analyzeLongform({ text: makeArticle(2300), filename: 'a.md', brand: '邻街小店' });
  const clip = s.clips[0];
  for (const ratio of ['16:9', '9:16']) {
    const m = tpl.longformFrameMetrics(ratio);
    assert.equal(ratio === '16:9' ? m.width === 1920 && m.height === 1080 : m.width === 1080 && m.height === 1920, true);
    for (const shotNo of [1, 2, 3]) {
      const html = tpl.buildLongformShotHtml(clip, shotNo, { ratio, series: s, totalClips: s.clips.length });
      assert.ok(html.includes(`html, body { width: ${m.width}px; height: ${m.height}px;`), `${ratio} 画布尺寸`);
      assert.ok(html.includes('data-subtitle-fg="content"'));
      const pad = m.height - m.maxFgBottomPx + 4;
      assert.ok(new RegExp(`padding:\\s*\\d+px\\s+\\d+px\\s+${pad}px\\s+\\d+px;`).test(html), `${ratio} 底部净空（frame padding-bottom ${pad}px）`);
      assert.ok(html.includes(`.main {\n    flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; justify-content: center;`), 'main 前景容器不得用 padding 撑到画布底，其盒底须落在净空带上限内');
      assert.ok(!/<script/i.test(html), '模板不得含脚本');
      assert.ok(!/https?:\/\//i.test(html), '模板不得引外链资源');
      assert.ok(html.includes('longform') || html.includes('data-ratio'));
    }
    // 横屏前景上限 790px（对齐现有 12 帧字幕烧录带 802-958），竖屏 1380px（按高度等比）
    assert.equal(m.maxFgBottomPx, ratio === '16:9' ? 790 : 1380);
  }
  const xss = JSON.parse(JSON.stringify(clip));
  xss.title = '<img src=x onerror=alert(1)>';
  const html = tpl.buildLongformShotHtml(xss, 1, { ratio: '16:9', series: s });
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!html.includes('<img src=x'));
});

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

test('服务：单段重做只重做该段，其余切片产物字节与内容不变；横竖双 1080P；导出包自校验', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-longform-svc-'));
  const series = lib.analyzeLongform({ text: makeArticle(2300), filename: 'a.md', brand: '邻街小店', title: '长文口播测试系列', languages: ['zh-CN', 'en-US'], clipCount: 3 });
  const ffmpegInfo = { ffmpegPath: process.execPath }; // 仅用于存在性校验；fake composer 不真的执行 ffmpeg
  const fake = makeFakeDeps();
  const svc = createLongformService(fake.deps);

  // 先合成 clip-02（准备阶段存量产物），记下字节
  const r2 = await svc.composeClip({ outDir, series, clip: series.clips[1], orientations: ['16:9', '9:16'], ffmpegInfo });
  assert.equal(r2.ok, true);
  assert.equal(r2.reused, false);
  assert.deepEqual(Object.keys(r2.result.videos).sort(), ['16:9', '9:16']);
  assert.equal(r2.result.videos['16:9'].width, 1920); assert.equal(r2.result.videos['16:9'].height, 1080);
  assert.equal(r2.result.videos['9:16'].width, 1080); assert.equal(r2.result.videos['9:16'].height, 1920);
  assert.equal(fake.calls.compose.length, 2);
  assert.deepEqual(fake.calls.compose.map((c) => `${c.width}x${c.height}`).sort(), ['1080x1920', '1920x1080']);
  assert.equal(fake.calls.voice, 1);
  assert.equal(fake.calls.ttsShots, 3);
  assert.equal(r2.result.voiceLock.voiceId, 'windows-sapi-zh');
  assert.equal(r2.result.voiceLock.consistent, true);
  assert.equal(fs.existsSync(path.join(outDir, 'clips', 'clip-02', '16x9', 'subtitles.en-US.srt')), true);
  assert.equal(fs.existsSync(path.join(outDir, 'clips', 'clip-02', '16x9', 'subtitles.zh-CN.srt')), true);
  const c2Dir = path.join(outDir, 'clips', 'clip-02');
  const keep = {
    r169: fs.readFileSync(path.join(c2Dir, '16x9', 'video-1080p.mp4')),
    r916: fs.readFileSync(path.join(c2Dir, '9x16', 'video-1080p.mp4')),
    frames169: fs.readFileSync(path.join(c2Dir, '16x9', 'frames', 'shot-02.png')),
    voice: fs.readFileSync(path.join(c2Dir, 'voice', 'shot-02', 'audio-02.wav')),
    result: fs.readFileSync(path.join(c2Dir, 'clip-result.json')),
  };
  const mtimeBefore = fs.statSync(path.join(c2Dir, '16x9', 'video-1080p.mp4')).mtimeMs;
  const callsBefore = { frames: fake.calls.frames.length, voice: fake.calls.voice, compose: fake.calls.compose.length };

  // 未改动再次 compose clip-02 → 全部复用，不新增渲染/TTS/合成
  const again = await svc.composeClip({ outDir, series, clip: series.clips[1], orientations: ['16:9', '9:16'], ffmpegInfo });
  assert.equal(again.reused, true);
  assert.equal(fake.calls.frames.length, callsBefore.frames);
  assert.equal(fake.calls.voice, callsBefore.voice);
  assert.equal(fake.calls.compose.length, callsBefore.compose);
  assert.equal(fs.readFileSync(path.join(c2Dir, '16x9', 'video-1080p.mp4')).equals(keep.r169), true);

  // 改另一段（clip-01）并只重做该段：clip-02 的 mp4/帧/配音/结果文件字节与修改时间全部不变
  const edit = lib.applyClipEdit(series, { clipId: 'clip-01', shotNo: 2, narration: '把要点改成一句更短的人话，观众一听就懂。', reason: '改短一点' });
  assert.equal(edit.changed, true);
  const callsBeforeEdit = { frames: fake.calls.frames.length, voice: fake.calls.voice, compose: fake.calls.compose.length };
  const r1 = await svc.composeClip({ outDir, series: edit.series, clip: edit.series.clips[0], orientations: ['16:9', '9:16'], ffmpegInfo });
  assert.equal(r1.ok, true);
  assert.equal(fake.calls.frames.length, callsBeforeEdit.frames + 6, '只渲染被改切片的 3 镜 × 2 比例');
  assert.equal(fake.calls.voice, callsBeforeEdit.voice + 1, '只重新配音被改切片');
  assert.equal(fake.calls.compose.length, callsBeforeEdit.compose + 2, '只重新合成被改切片的两条片');
  assert.equal(fake.calls.frames.slice(callsBeforeEdit.frames).every((f) => f.clipId === 'clip-01'), true);
  assert.equal(fs.readFileSync(path.join(c2Dir, '16x9', 'video-1080p.mp4')).equals(keep.r169), true);
  assert.equal(fs.readFileSync(path.join(c2Dir, '9x16', 'video-1080p.mp4')).equals(keep.r916), true);
  assert.equal(fs.readFileSync(path.join(c2Dir, '16x9', 'frames', 'shot-02.png')).equals(keep.frames169), true);
  assert.equal(fs.readFileSync(path.join(c2Dir, 'voice', 'shot-02', 'audio-02.wav')).equals(keep.voice), true);
  assert.equal(fs.readFileSync(path.join(c2Dir, 'clip-result.json')).equals(keep.result), true);
  assert.equal(fs.statSync(path.join(c2Dir, '16x9', 'video-1080p.mp4')).mtimeMs, mtimeBefore);
  // 被改切片的新成片包含新词，旧词不在其中
  assert.ok(fs.readFileSync(r1.result.videos['16:9'].mp4Path, 'utf8').includes('把要点改成一句更短的人话'));
  assert.ok(!fs.readFileSync(r1.result.videos['16:9'].mp4Path, 'utf8').includes('开场的头一句话'));
  // 写回 series（模拟 CLI 落盘）
  const nextSeries = edit.series;
  fs.writeFileSync(path.join(outDir, 'series.json'), JSON.stringify(nextSeries, null, 2), 'utf8');
  fs.writeFileSync(path.join(outDir, 'source.txt'), '测试源文\n', 'utf8');

  // clip-03 尚未合成 → 导出被明确拒绝
  const early = await svc.exportSeriesPack({ outDir, series: nextSeries });
  assert.equal(early.ok, false);
  assert.equal(early.code, 'CLIPS_NOT_COMPOSED');
  assert.deepEqual(early.missing, ['clip-03']);
  // 合成 clip-03 → 三條切片齐全后导出
  const r3 = await svc.composeClip({ outDir, series: nextSeries, clip: nextSeries.clips[2], orientations: ['16:9', '9:16'], ffmpegInfo });
  assert.equal(r3.ok, true);
  const exp = await svc.exportSeriesPack({ outDir, series: nextSeries });
  assert.equal(exp.ok, true, exp.error || '');
  assert.equal(exp.checksumOk, true);
  assert.equal(exp.checkedCount, exp.checksumLines);
  assert.equal(exp.reviewTotals.clips, 3);
  assert.equal(exp.reviewTotals.deliverables, 6);
  assert.equal(exp.reviewTotals.pending, 6);
  assert.ok(fs.existsSync(exp.zipPath));
  assert.ok(fs.existsSync(exp.reportPath));
  assert.ok(fs.existsSync(exp.checksumsPath));
  const JSZip = require('jszip');
  const zip = await JSZip.loadAsync(fs.readFileSync(exp.zipPath));
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
  for (const cid of ['clip-01', 'clip-02', 'clip-03']) {
    assert.ok(names.includes(`${cid}/${cid}-16x9-1080p.mp4`), `${cid} 横屏成片进包`);
    assert.ok(names.includes(`${cid}/${cid}-9x16-1080p.mp4`), `${cid} 竖屏成片进包`);
  }
  assert.ok(names.includes('review-log.json'));
  assert.ok(names.includes('acceptance-report.html'));
  assert.ok(names.includes('checksums.txt'));
  // 双比例字幕各自成文件，不得同名覆盖（包内每个 checksums 条目唯一且文件数 = 校验行数 + checksums.txt）
  for (const cid of ['clip-01', 'clip-02', 'clip-03']) {
    for (const slug of ['16x9', '9x16']) {
      assert.ok(names.includes(`${cid}/${cid}-${slug}-subtitles.zh-CN.srt`), `${cid} ${slug} zh-CN srt`);
      assert.ok(names.includes(`${cid}/${cid}-${slug}-subtitles.zh-CN.vtt`), `${cid} ${slug} zh-CN vtt`);
      assert.ok(names.includes(`${cid}/${cid}-${slug}-subtitles.en-US.srt`), `${cid} ${slug} en-US srt`);
    }
  }
  assert.equal(exp.checkedCount, exp.checksumLines);
  const checksumLines = fs.readFileSync(exp.checksumsPath, 'utf8').trim().split(/\r?\n/);
  assert.equal(new Set(checksumLines.map((l) => l.slice(66))).size, checksumLines.length, 'checksums.txt 不得有重复文件名');
  assert.equal(names.filter((n) => n !== 'checksums.txt').length, checksumLines.length, '包内文件数必须与 checksums 行数一致');
  const reviewLog = JSON.parse(fs.readFileSync(exp.reviewLogPath, 'utf8'));
  assert.equal(reviewLog.entries.length, 6);
  assert.equal(reviewLog.entries.every((e) => e.reviewStatus === 'pending_review' && ['16:9', '9:16'].includes(e.orientation)), true);
  assert.equal(reviewLog.entries.filter((e) => e.clipId === 'clip-01' && e.orientation === '16:9')[0].width, 1920);

  // 改词后未重做就导出 → 明确拒绝（不能拿旧片冒充）
  const stale = lib.applyClipEdit(nextSeries, { clipId: 'clip-03', shotNo: 1, narration: '新的开场白已经改了但是还没有重做。', reason: '改词' });
  const blocked = await svc.exportSeriesPack({ outDir, series: stale.series });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'CLIPS_NOT_COMPOSED');
  assert.deepEqual(blocked.missing, ['clip-03']);

  fs.rmSync(outDir, { recursive: true, force: true });
});

test('合规阻断与画幅校验：strict 命中即拒绝合成，不写任何产物', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-longform-block-'));
  const series = lib.analyzeLongform({ text: makeArticle(2300), filename: 'a.md', clipCount: 3 });
  const fake = makeFakeDeps();
  fake.deps.complianceGuard = { checkCompliance: () => ({ allowed: false, status: 'blocked', summaryText: '命中阻断词', hits: [{ word: '违禁词' }] }) };
  const svc = createLongformService(fake.deps);
  const r = await svc.composeClip({ outDir, series, clip: series.clips[0], orientations: ['16:9', '9:16'], ffmpegInfo: { ffmpegPath: process.execPath } });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'COMPLIANCE_BLOCKED');
  assert.equal(fake.calls.frames.length, 0);
  assert.equal(fake.calls.voice, 0);
  assert.equal(fs.existsSync(path.join(outDir, 'clips', 'clip-01', 'clip-result.json')), false);
  assert.throws(() => lib.parseOrientations('4:3'), (e) => e.code === 'BAD_ORIENTATION');
  fs.rmSync(outDir, { recursive: true, force: true });
});
