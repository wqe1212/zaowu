'use strict';
/**
 * 长文口播切片矩阵服务（Electron 主进程 / headless worker 复用）：
 * - 每条切片 3 镜，横屏 16:9（1920×1080）与竖屏 9:16（1080×1920）各出 1080P 有声成片；
 * - 帧渲染前实测前景底边，强制不进入底部字幕烧录带；
 * - 本机 TTS 逐镜真实配音（批量 SAPI 优先，失败回退逐段），全系列锁定同一音色；
 * - 每条切片独立指纹与产物目录，改一段/重做一段绝不动其他切片；
 * - 可导出双比例交付包（含逐条审校记录、checksums 与前景区实测数据）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const clipsLib = require('../../shared/longform-clips.cjs');
const tpl = require('../../shared/longform-frame-templates.cjs');
const { validateForegroundImage, captureStableFrame } = require('../../shared/frame-foreground-check.cjs');

const { ORIENTATIONS, RATIO_KEYS, clipIsCurrent } = clipsLib;
const pad2 = (n) => String(n).padStart(2, '0');
const sha256Buf = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const fileSha = (file) => sha256Buf(fs.readFileSync(file));
const nowIso = () => new Date().toISOString();

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function srtTime(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000); const m = Math.floor((ms % 3600000) / 60000); const s = Math.floor((ms % 60000) / 1000); const r = ms % 1000;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)},${String(r).padStart(3, '0')}`;
}
function vttTime(sec) {
  return srtTime(sec).replace(',', '.');
}
/** 为非 zh-CN 语言生成逐镜对齐的 sidecar SRT/VTT（字幕文案来自清单 subtitleI18n，不机翻造假）。 */
function buildSidecarSubtitles(lines, tracks) {
  const srt = []; const vtt = ['WEBVTT', ''];
  let t = 0;
  for (let i = 0; i < tracks.length; i += 1) {
    const dur = Number(tracks[i].durationSec) || 2;
    const text = String(lines[i] || '').trim() || String(tracks[i].subtitle || tracks[i].text || '').trim();
    srt.push(`${i + 1}\r\n${srtTime(t)} --> ${srtTime(t + dur)}\r\n${text}\r\n`);
    vtt.push(`${vttTime(t)} --> ${vttTime(t + dur)}`, text, '');
    t += dur;
  }
  return { srt: srt.join('\r\n'), vtt: vtt.join('\n') + '\n' };
}

function getElectron() {
  // eslint-disable-next-line global-require
  const electron = require('electron');
  if (!electron || !electron.app || !electron.BrowserWindow) throw new Error('当前不在 Electron 主进程环境，无法渲染长文切片版式帧。');
  if (!electron.app.isReady || !electron.app.isReady()) throw new Error('Electron app 尚未就绪。');
  return electron;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function settleOffscreen(win) {
  try {
    win.webContents.invalidate();
    await win.webContents.executeJavaScript(`new Promise((resolve) => {
      var done = false;
      function fin() { if (!done) { done = true; resolve(true); } }
      function afterLayout() {
        try { void document.documentElement.offsetHeight; void document.body.offsetHeight; } catch (e) {}
        requestAnimationFrame(function () { requestAnimationFrame(function () { setTimeout(fin, 140); }); });
      }
      try { (document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()).then(afterLayout, afterLayout); } catch (e) { afterLayout(); }
      setTimeout(fin, 3000);
    })`);
  } catch { await sleep(220); }
}

const MEASURE_JS = `(() => {
  const round = (n) => Math.round(n * 100) / 100;
  const items = Array.from(document.querySelectorAll('[data-subtitle-fg]')).map((el) => {
    const r = el.getBoundingClientRect();
    return { role: el.getAttribute('data-subtitle-fg') || '', top: round(r.top), bottom: round(r.bottom), left: round(r.left), right: round(r.right) };
  });
  return { items, viewport: { w: window.innerWidth, h: window.innerHeight } };
})()`;

/** 真实离屏渲染：每个 job 用其目标宽高开窗口（1920×1080 或 1080×1920），不做横竖拉伸。 */
async function defaultRenderLongformFrames(jobs, opts = {}) {
  if (!Array.isArray(jobs) || !jobs.length) return { ok: true, results: [], elapsedMs: 0 };
  const { BrowserWindow } = getElectron();
  const t0 = Date.now();
  const concurrency = Math.max(1, Math.min(Number(opts.concurrency) || 2, jobs.length));
  const results = new Array(jobs.length);
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const index = cursor; cursor += 1;
      if (index >= jobs.length) return;
      const job = jobs[index];
      const win = new BrowserWindow({
        show: false, width: job.width, height: job.height, useContentSize: true, frame: false, backgroundColor: '#0a1322',
        webPreferences: { offscreen: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false, webSecurity: true },
      });
      win.setContentSize(job.width, job.height);
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-longform-'));
      const tmpHtml = path.join(tmpDir, 'frame.html');
      try {
        fs.writeFileSync(tmpHtml, job.html, 'utf8');
        let loaded = false; let lastErr = null;
        for (let attempt = 0; attempt < 3 && !loaded; attempt += 1) {
          try { await win.loadFile(tmpHtml); loaded = true; } catch (e) { lastErr = e; await sleep(160 + attempt * 200); }
        }
        if (!loaded) throw lastErr || new Error(`加载长文切片帧失败：${job.debugName || index}`);
        await settleOffscreen(win);
        const measurement = await win.webContents.executeJavaScript(MEASURE_JS);
        const items = (measurement && measurement.items) || [];
        if (!items.length) throw Object.assign(new Error(`长文切片帧缺少前景测量：${job.debugName || index}`), { code: 'LONGFORM_LAYOUT_MISSING' });
        if (Number(measurement.viewport.w) !== job.width || Number(measurement.viewport.h) !== job.height) {
          throw Object.assign(new Error(`长文切片帧视口尺寸异常 ${measurement.viewport.w}x${measurement.viewport.h}（期望 ${job.width}x${job.height}）`), { code: 'LONGFORM_VIEWPORT_MISMATCH' });
        }
        const maxFgBottom = Math.max(...items.map((it) => it.bottom));
        if (maxFgBottom > job.maxFgBottomPx + 0.5) {
          throw Object.assign(new Error(`长文切片帧前景底边 ${maxFgBottom}px 进入底部字幕烧录带（上限 ${job.maxFgBottomPx}px）：${job.debugName || index}`), { code: 'LONGFORM_SAFE_ZONE_VIOLATION', maxFgBottom, limitPx: job.maxFgBottomPx });
        }
        const stable = await captureStableFrame({
          maxAttempts: 3,
          capture: async () => {
            let img = await win.webContents.capturePage();
            const sz = img.getSize();
            if (sz.width !== job.width || sz.height !== job.height) img = img.resize({ width: job.width, height: job.height, quality: 'best' });
            return img;
          },
          evaluate: (img) => validateForegroundImage(img),
          onRetry: async () => { try { win.webContents.invalidate(); } catch { /* ignore */ } await settleOffscreen(win); },
        });
        let img = stable.image;
        const sz = img.getSize();
        if (sz.width !== job.width || sz.height !== job.height) img = img.resize({ width: job.width, height: job.height, quality: 'best' });
        const buf = img.toPNG();
        fs.mkdirSync(path.dirname(job.outPath), { recursive: true });
        fs.writeFileSync(job.outPath, buf);
        results[index] = {
          ok: true, path: job.outPath, bytes: buf.length, sha256: sha256Buf(buf), width: job.width, height: job.height,
          maxFgBottom: Math.round(maxFgBottom * 100) / 100, limitPx: job.maxFgBottomPx, foregroundOk: stable.foreground.ok === true,
          lumaStd: stable.foreground.lumaStd, colorBuckets: stable.foreground.colorBuckets, items: items.length,
          clipId: job.clipId || '', ratio: job.ratio || '', shotNo: job.shotNo || 0, debugName: job.debugName || '',
        };
      } catch (err) {
        results[index] = { ok: false, code: err.code || 'LONGFORM_RENDER_FAILED', error: String(err.message || err), clipId: job.clipId || '', ratio: job.ratio || '', shotNo: job.shotNo || 0 };
      } finally {
        try { win.destroy(); } catch { /* ignore */ }
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return { ok: results.every((r) => r && r.ok === true), results, elapsedMs: Date.now() - t0 };
}

function createLongformService(deps = {}) {
  const renderFrames = deps.renderFrames || defaultRenderLongformFrames;
  const ttsEngine = deps.ttsEngine || require('./tts-engine.cjs');
  const ffmpegComposer = deps.ffmpegComposer || require('./ffmpeg-composer.cjs');
  const complianceGuard = deps.complianceGuard || require('../../shared/compliance-guard.cjs');
  // 启动段瘦身（工单 47）：JSZip 延后到首次导出交付包时再加载，不阻塞冷启。
  let lazyJSZip = deps.JSZip || null;
  const getJSZip = () => {
    if (!lazyJSZip) lazyJSZip = require('jszip');
    return lazyJSZip;
  };
  const now = deps.now || nowIso;

  function clipShotsForSpeech(clip, series) {
    return (clip.shots || []).slice(0, 3).map((s, i) => ({
      shotNo: i + 1, role: s.role || ['hook', 'point', 'takeaway'][i], sceneId: 'article',
      narration: s.narration || '', subtitle: s.subtitle || '', durationSec: 6, voiceProfile: series.voiceProfile || 'brand-lock',
    }));
  }

  async function synthVoices({ clip, series, shots, voiceDir, ffmpegInfo }) {
    const voiceMetaPath = path.join(voiceDir, 'voice.json');
    const prev = readJson(voiceMetaPath, null);
    // 配音缓存只看台词本身：仅改标题或补多语言字幕 sidecar 时，同一套 WAV 可直接复用（不重配音）。
    const voiceKey = sha256Buf(JSON.stringify(shots.map((s) => [s.shotNo, s.narration])));
    if (prev && prev.ok === true && prev.voiceKey === voiceKey && Array.isArray(prev.tracks) && prev.tracks.length === shots.length
      && prev.tracks.every((t) => t.audioPath && fs.existsSync(t.audioPath) && Number(t.durationSec) > 0)) {
      return prev;
    }
    fs.rmSync(voiceDir, { recursive: true, force: true });
    fs.mkdirSync(voiceDir, { recursive: true });
    let raw = null;
    if (typeof ttsEngine.synthesizeShotsLocalBatch === 'function') {
      try {
        const batch = await ttsEngine.synthesizeShotsLocalBatch({ shots, outDirRoot: voiceDir, ffmpegPath: ffmpegInfo.ffmpegPath || '', ffprobePath: ffmpegInfo.ffprobePath || '' });
        if (Array.isArray(batch) && batch.length === shots.length && batch.every((r) => r && r.ok && r.audioPath && fs.existsSync(r.audioPath))) raw = batch;
      } catch { raw = null; }
    }
    if (!raw) {
      raw = [];
      for (let i = 0; i < shots.length; i += 1) {
        const res = await ttsEngine.synthesizeShotAudio({
          shot: shots[i], index: i, outDir: path.join(voiceDir, `shot-${pad2(i + 1)}`),
          providerConfig: {}, ffmpegPath: ffmpegInfo.ffmpegPath || '', ffprobePath: ffmpegInfo.ffprobePath || '', localOnly: true,
        });
        if (!res || !res.ok || !res.audioPath || !fs.existsSync(res.audioPath)) throw Object.assign(new Error(`第 ${i + 1} 镜本机配音失败`), { code: 'LONGFORM_TTS_FAILED' });
        raw.push(res);
      }
    }
    const tracks = raw.map((res, i) => ({
      shotNo: i + 1, audioPath: res.audioPath, durationSec: Number(res.durationSec) || 0,
      text: res.text || shots[i].narration, engineUsed: res.engineUsed || 'local', voiceId: res.voiceId || '',
      sha256: fileSha(res.audioPath), bytes: fs.statSync(res.audioPath).size,
    }));
    if (tracks.some((t) => !(t.durationSec > 0))) throw Object.assign(new Error('配音时长无效（probe 返回 0）'), { code: 'LONGFORM_TTS_DURATION_INVALID' });
    const voiceIds = Array.from(new Set(tracks.map((t) => t.voiceId)));
    if (voiceIds.length !== 1) throw Object.assign(new Error(`音色锁定失败：同一切片出现多个声线 ${voiceIds.join(', ')}`), { code: 'LONGFORM_VOICE_LOCK_MISMATCH' });
    const meta = {
      ok: true, voiceKey, fingerprint: clip.fingerprint, profile: series.voiceProfile || 'brand-lock',
      voiceLock: { profile: series.voiceProfile || 'brand-lock', engineUsed: tracks[0].engineUsed, voiceId: tracks[0].voiceId, consistent: true },
      tracks, synthesizedAt: now(),
    };
    writeJson(voiceMetaPath, meta);
    return meta;
  }

  function writeSubtitleSidecars(clip, tracks, res, ratioDir) {
    const out = [];
    const copy = (from, to) => { if (from && fs.existsSync(from)) { fs.copyFileSync(from, to); out.push(to); } };
    const zhSrt = path.join(ratioDir, 'subtitles.zh-CN.srt');
    const zhVtt = path.join(ratioDir, 'subtitles.zh-CN.vtt');
    copy(res.srtPath, zhSrt); copy(res.vttPath, zhVtt);
    const i18n = clip.subtitleI18n || {};
    for (const [lang, lines] of Object.entries(i18n)) {
      if (lang === 'zh-CN' || !Array.isArray(lines)) continue;
      const sub = buildSidecarSubtitles(lines, tracks);
      const srtPath = path.join(ratioDir, `subtitles.${lang}.srt`);
      const vttPath = path.join(ratioDir, `subtitles.${lang}.vtt`);
      fs.writeFileSync(srtPath, sub.srt, 'utf8'); fs.writeFileSync(vttPath, sub.vtt, 'utf8');
      out.push(srtPath, vttPath);
    }
    return out;
  }

  /** 合成单条切片（横竖双比例 1080P）。未变且产物齐全时直接复用，不启动渲染/TTS/FFmpeg。 */
  async function composeClip({ outDir, series, clip, orientations = RATIO_KEYS, force = false, ffmpegInfo = {} } = {}) {
    const clipDir = path.join(outDir, 'clips', clip.id);
    const resultPath = path.join(clipDir, 'clip-result.json');
    const prev = readJson(resultPath, null);
    if (!force && clipIsCurrent(clip, prev, orientations, fs.existsSync)) {
      return { ok: true, reused: true, clipId: clip.id, fingerprint: clip.fingerprint, result: prev };
    }
    if (!ffmpegInfo.ffmpegPath || !fs.existsSync(ffmpegInfo.ffmpegPath)) {
      return { ok: false, clipId: clip.id, code: 'FFMPEG_MISSING', error: '未找到 FFmpeg：请通过 --ffmpeg-dir 指定包含 ffmpeg/ffprobe 的目录' };
    }
    const shots = clipShotsForSpeech(clip, series);
    // 合规词库预检（strict）：命中阻断级词条直接拒绝合成，不写任何成片
    let compliance = null;
    try {
      compliance = complianceGuard.checkCompliance({
        sceneId: 'article', mode: 'strict',
        inputs: { title: clip.title, brand: series.brand || '', lines: clip.shots.map((s) => s.narration), sourceText: '' },
      });
    } catch (e) {
      return { ok: false, clipId: clip.id, code: e.code || 'COMPLIANCE_ERROR', error: String(e.message || e) };
    }
    if (compliance && compliance.allowed === false) {
      return { ok: false, clipId: clip.id, code: 'COMPLIANCE_BLOCKED', error: `合规预检未通过（strict）：${compliance.summaryText}`, compliance };
    }
    const voiceDir = path.join(clipDir, 'voice');
    let voice;
    try {
      voice = await synthVoices({ clip, series, shots, voiceDir, ffmpegInfo });
    } catch (e) {
      return { ok: false, clipId: clip.id, code: e.code || 'LONGFORM_TTS_FAILED', error: String(e.message || e) };
    }
    const tracks = voice.tracks;
    const voiceTracks = tracks.map((t) => ({ shotNo: t.shotNo, audioPath: t.audioPath, durationSec: t.durationSec, text: t.text, engineUsed: t.engineUsed, voiceId: t.voiceId }));
    const newVideos = {};
    const ratioTimingsMs = {};
    for (const ratio of orientations) {
      const ratioT0 = Date.now();
      const meta = ORIENTATIONS[ratio];
      if (!meta) return { ok: false, clipId: clip.id, code: 'BAD_ORIENTATION', error: `不支持的画幅比例：${ratio}` };
      const ratioDir = path.join(clipDir, meta.slug);
      const framesDir = path.join(ratioDir, 'frames');
      fs.mkdirSync(framesDir, { recursive: true });
      const jobs = shots.map((s) => ({
        html: tpl.buildLongformShotHtml(clip, s.shotNo, { ratio, series, totalClips: (series.clips || []).length }),
        outPath: path.join(framesDir, `shot-${pad2(s.shotNo)}.png`),
        width: meta.width, height: meta.height, maxFgBottomPx: meta.maxFgBottomPx,
        debugName: `${clip.id}-${meta.slug}-shot-${pad2(s.shotNo)}`, clipId: clip.id, ratio, shotNo: s.shotNo,
      }));
      const fr = await renderFrames(jobs, { concurrency: 2 });
      if (!fr || fr.ok !== true) {
        const bad = (fr && Array.isArray(fr.results) ? fr.results.find((r) => r && r.ok === false) : null) || {};
        return { ok: false, clipId: clip.id, code: bad.code || 'LONGFORM_RENDER_FAILED', error: bad.error || '长文切片版式帧渲染失败' };
      }
      const visualFrames = fr.results.map((r, i) => ({ path: r.path, shotNo: i + 1, mediaKind: 'image' }));
      let res;
      try {
        res = await ffmpegComposer.composeFilm({
          ffmpegPath: ffmpegInfo.ffmpegPath, ffprobePath: ffmpegInfo.ffprobePath || '',
          projectTitle: `${series.title || '长文口播切片'} · ${clip.title}`,
          shots: shots.map((s) => ({ shotNo: s.shotNo, subtitle: s.subtitle, narration: s.narration, role: s.role })),
          visualFrames, voiceTracks, outDir: ratioDir, width: meta.width, height: meta.height,
          audioMode: 'narration', burnSubtitles: true,
        });
      } catch (e) {
        return { ok: false, clipId: clip.id, code: 'LONGFORM_COMPOSE_FAILED', error: `FFmpeg 合成失败（${ratio}）：${e.message || e}` };
      }
      if (!res || !res.ok || !res.mp4Path || !fs.existsSync(res.mp4Path)) {
        return { ok: false, clipId: clip.id, code: 'LONGFORM_COMPOSE_FAILED', error: `FFmpeg 合成未产出有效 MP4（${ratio}）` };
      }
      const subtitleFiles = writeSubtitleSidecars(clip, tracks, res, ratioDir);
      newVideos[ratio] = {
        ratio, slug: meta.slug, mp4Path: res.mp4Path, bytes: fs.statSync(res.mp4Path).size, sha256: fileSha(res.mp4Path),
        width: Number(res.width) || meta.width, height: Number(res.height) || meta.height,
        durationSec: Number(res.totalDurationSec) || 0, plannedDurationSec: Number(res.plannedDurationSec) || 0,
        fastLane: res.fastLane === true, motionMode: res.motionMode || '', subtitleMode: res.subtitleMode || '',
        srtPath: res.srtPath || '', vttPath: res.vttPath || '', subtitleFiles,
        frames: fr.results.map((r) => ({ shotNo: r.shotNo, path: r.path, sha256: r.sha256, bytes: r.bytes, maxFgBottom: r.maxFgBottom, limitPx: r.limitPx, width: r.width, height: r.height, foregroundOk: r.foregroundOk === true })),
      };
      ratioTimingsMs[ratio] = Date.now() - ratioT0;
    }
    const prevVideos = (prev && prev.fingerprint === clip.fingerprint && prev.videos) ? prev.videos : {};
    const mergedVideos = { ...prevVideos, ...newVideos };
    const result = {
      ok: true, clipId: clip.id, fingerprint: clip.fingerprint, revision: clip.revision || 1,
      orientations: RATIO_KEYS.filter((r) => mergedVideos[r]), videos: mergedVideos, ratioTimingsMs,
      voiceLock: voice.voiceLock, voiceTracks: tracks.map((t) => ({ shotNo: t.shotNo, sha256: t.sha256, bytes: t.bytes, durationSec: t.durationSec, voiceId: t.voiceId, engineUsed: t.engineUsed })),
      subtitleLanguages: Object.keys(clip.subtitleI18n || { 'zh-CN': [] }), burnedLanguages: ['zh-CN'],
      compliance: compliance ? { status: compliance.status, ruleVersion: compliance.ruleVersion, mode: compliance.mode } : null,
      composedAt: now(),
    };
    writeJson(resultPath, result);
    return { ok: true, reused: false, clipId: clip.id, fingerprint: clip.fingerprint, revision: clip.revision || 1, result };
  }

  /** 导出双比例系列交付包（zip + checksums + 逐条审校记录 + 汇总报告）。 */
  async function exportSeriesPack({ outDir, series } = {}) {
    const orientations = series.orientations && series.orientations.length ? series.orientations : RATIO_KEYS;
    // 逐条审校结论只对当前切片指纹有效；改词重做后旧审校自动失效回待审校。
    const reviews = (series.reviews && typeof series.reviews === 'object') ? series.reviews : {};
    const _reviewStatuses = ['pending_review', 'approved', 'needs_redo'];
    const missing = [];
    const results = {};
    for (const clip of series.clips || []) {
      const r = readJson(path.join(outDir, 'clips', clip.id, 'clip-result.json'), null);
      if (!clipIsCurrent(clip, r, orientations, fs.existsSync)) missing.push(clip.id);
      else results[clip.id] = r;
    }
    if (missing.length) return { ok: false, code: 'CLIPS_NOT_COMPOSED', error: `以下切片尚未完成双比例 1080P 合成或词已改动待重做：${missing.join(', ')}`, missing };
    const deliveryDir = path.join(outDir, 'delivery');
    fs.rmSync(deliveryDir, { recursive: true, force: true });
    fs.mkdirSync(deliveryDir, { recursive: true });
    const entries = []; // {rel, sha256, bytes, kind, clipId, ratio}；rel 唯一（不允许两比例同名文件互相覆盖）
    const entryByRel = new Map();
    const addFile = (src, rel, extra = {}) => {
      if (!src || !fs.existsSync(src)) return null;
      const dest = path.join(deliveryDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
      const st = fs.statSync(dest);
      const e = { rel, sha256: fileSha(dest), bytes: st.size, ...extra };
      if (entryByRel.has(rel)) entries[entries.indexOf(entryByRel.get(rel))] = e;
      else entries.push(e);
      entryByRel.set(rel, e);
      return e;
    };
    const reviewEntries = [];
    const clipSummaries = [];
    for (const clip of series.clips) {
      const r = results[clip.id];
      const clipSummary = { id: clip.id, index: clip.index, title: clip.title, fingerprint: clip.fingerprint, revision: clip.revision || 1, shots: clip.shots.length, orientations: {} };
      for (const ratio of orientations) {
        const meta = ORIENTATIONS[ratio];
        const v = r.videos[ratio];
        addFile(v.mp4Path, `${clip.id}/${clip.id}-${meta.slug}-1080p.mp4`, { kind: 'video', clipId: clip.id, ratio });
        addFile((v.frames && v.frames[0] && v.frames[0].path) || '', `${clip.id}/${clip.id}-${meta.slug}-poster.png`, { kind: 'poster', clipId: clip.id, ratio });
        // 字幕必须按画幅分别入包：横屏与竖屏各自一份（此前同名会互相覆盖导致 checksums 行数 > 包内文件数）
        for (const sub of v.subtitleFiles || []) addFile(sub, `${clip.id}/${clip.id}-${meta.slug}-${path.basename(sub)}`, { kind: 'subtitle', clipId: clip.id, ratio });
        clipSummary.orientations[ratio] = { width: v.width, height: v.height, durationSec: v.durationSec, mp4Sha256: v.sha256, bytes: v.bytes, voiceId: r.voiceLock?.voiceId || '' };
        const rvRaw = reviews[clip.id] && reviews[clip.id].fingerprint === clip.fingerprint ? reviews[clip.id] : null;
        const rvStatus = rvRaw && _reviewStatuses.includes(rvRaw.status) ? rvRaw.status : 'pending_review';
        reviewEntries.push({
          clipId: clip.id, clipIndex: clip.index, title: clip.title, orientation: ratio, width: v.width, height: v.height,
          durationSec: v.durationSec, mp4Sha256: v.sha256, fingerprint: clip.fingerprint, revision: clip.revision || 1,
          voiceId: r.voiceLock?.voiceId || '', burnedSubtitleLanguages: r.burnedLanguages || ['zh-CN'],
          sidecarSubtitleLanguages: (clip.subtitleI18n ? Object.keys(clip.subtitleI18n) : ['zh-CN']),
          reviewStatus: rvStatus, reviewer: rvRaw ? String(rvRaw.reviewer || '') : '', reviewedAt: rvRaw ? String(rvRaw.updatedAt || '') : '', reviewNote: rvRaw ? String(rvRaw.note || '') : '',
        });
      }
      clipSummaries.push(clipSummary);
    }
    for (const rel of ['series.json', 'source.txt']) addFile(path.join(outDir, rel), rel, { kind: 'manifest' });
    const reviewLog = {
      schema: 'zaowu-longform-review-log-v1', generatedAt: now(), title: series.title,
      totals: {
        clips: series.clips.length, deliverables: reviewEntries.length,
        pending: reviewEntries.filter((e) => e.reviewStatus === 'pending_review').length,
        approved: reviewEntries.filter((e) => e.reviewStatus === 'approved').length,
        needs_redo: reviewEntries.filter((e) => e.reviewStatus === 'needs_redo').length,
      },
      entries: reviewEntries,
    };
    const reviewLogPath = path.join(deliveryDir, 'review-log.json');
    writeJson(reviewLogPath, reviewLog);
    entries.push({ rel: 'review-log.json', sha256: fileSha(reviewLogPath), bytes: fs.statSync(reviewLogPath).size, kind: 'review-log' });

    const reviewLabelOf = (st) => ({ pending_review: '待审校', approved: '已通过', needs_redo: '需重做' }[st] || '待审校');
    const rowsHtml = reviewEntries.map((e) => `<tr><td>${e.clipId}</td><td>${e.title}</td><td>${e.orientation}</td><td>${e.width}×${e.height}</td><td>${Number(e.durationSec).toFixed(2)}s</td><td><code>${String(e.mp4Sha256).slice(0, 16)}…</code></td><td>${reviewLabelOf(e.reviewStatus)}${e.reviewer ? ` · ${e.reviewer}` : ''}${e.reviewNote ? `<br><small>${e.reviewNote}</small>` : ''}</td></tr>`).join('');
    const reportHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${series.title} · 系列交付报告</title><style>body{font-family:"Microsoft YaHei",system-ui,sans-serif;margin:32px;color:#16202e}h1{font-size:24px}table{border-collapse:collapse;width:100%;font-size:13px}th,td{border:1px solid #cfd8e3;padding:8px 10px;text-align:left;vertical-align:top}th{background:#f1f5f9}small{color:#52637a}</style></head><body><h1>${series.title} · 长文口播切片系列交付报告</h1><p>原文 ${series.source?.chars || 0} 字 · ${series.clips.length} 条切片 · ${reviewEntries.length} 条 1080P 成片（16:9 横屏 + 9:16 竖屏）· 音色锁定 ${(results[series.clips[0].id]?.voiceLock?.voiceId) || ''}</p><p><small>每条切片独立指纹；改一段只重做该段；字幕 zh-CN 已烧录进画面，其他语言为清单提供的 sidecar 字幕（未机翻）。审校为逐条待审状态，须人工审核后使用。</small></p><table><thead><tr><th>切片</th><th>标题</th><th>画幅</th><th>分辨率</th><th>时长</th><th>成片 SHA-256</th><th>审校</th></tr></thead><tbody>${rowsHtml}</tbody></table></body></html>`;
    const reportPath = path.join(deliveryDir, 'acceptance-report.html');
    fs.writeFileSync(reportPath, reportHtml, 'utf8');
    entries.push({ rel: 'acceptance-report.html', sha256: fileSha(reportPath), bytes: fs.statSync(reportPath).size, kind: 'report' });

    // checksums.txt：sha256  相对路径（不含 checksums.txt 自身，zip 也不参与）
    const checksumLines = entries.slice().sort((a, b) => a.rel.localeCompare(b.rel)).map((e) => `${e.sha256}  ${e.rel}`);
    const checksumsPath = path.join(deliveryDir, 'checksums.txt');
    fs.writeFileSync(checksumsPath, checksumLines.join('\n') + '\n', 'utf8');
    // 立即复算 checksums
    let checksumOk = true; const checked = [];
    for (const line of checksumLines) {
      const m = /^([0-9a-f]{64})  (.*)$/.exec(line);
      if (!m) { checksumOk = false; continue; }
      const f = path.join(deliveryDir, m[2]);
      if (!fs.existsSync(f) || fileSha(f) !== m[1]) { checksumOk = false; continue; }
      checked.push(m[2]);
    }
    const zipName = `${(series.title || 'longform').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40)}-longform-series-pack.zip`;
    const zipPath = path.join(outDir, zipName);
    const zip = new (getJSZip())();
    zip.file('checksums.txt', fs.readFileSync(checksumsPath));
    for (const e of entries) zip.file(e.rel, fs.readFileSync(path.join(deliveryDir, e.rel)));
    const zipBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    fs.writeFileSync(zipPath, zipBuf);
    return {
      ok: true, deliveryDir, zipPath, zipName, zipBytes: zipBuf.length, zipSha256: sha256Buf(zipBuf),
      filesCount: entries.length + 1, checksumOk, checkedCount: checked.length, checksumLines: checksumLines.length,
      checksumsPath, checksumsSha256: fileSha(checksumsPath), reviewLogPath, reviewLogSha256: fileSha(reviewLogPath), reportPath,
      reviewTotals: reviewLog.totals, clips: clipSummaries,
    };
  }

  return { composeClip, synthVoices, exportSeriesPack, writeSubtitleSidecars };
}

/** headless worker action=longformCompose 入口：只处理 job.clipIds 指定的切片，未列出的切片绝不触碰。 */
async function runLongformComposeJob(job = {}) {
  const seriesPath = job.seriesPath || path.join(job.outDir, 'series.json');
  const series = readJson(seriesPath, null);
  if (!series) return { ok: false, code: 'SERIES_NOT_FOUND', error: `未找到切片清单：${seriesPath}` };
  const clipIds = Array.isArray(job.clipIds) ? job.clipIds.filter(Boolean) : [];
  const targets = series.clips.filter((c) => !clipIds.length || clipIds.includes(c.id));
  const ffmpegInfo = { ok: Boolean(job.ffmpegPath), ffmpegPath: job.ffmpegPath || '', ffprobePath: job.ffprobePath || '' };
  if (!ffmpegInfo.ffmpegPath || !fs.existsSync(ffmpegInfo.ffmpegPath)) return { ok: false, code: 'FFMPEG_MISSING', error: '未找到 FFmpeg/FFprobe：请通过 --ffmpeg-dir 指定包含 ffmpeg/ffprobe 的目录' };
  const svc = createLongformService({});
  const orientations = clipsLib.parseOrientations(job.orientations || RATIO_KEYS);
  const results = [];
  for (const clip of targets) {
    const r = await svc.composeClip({ outDir: job.outDir, series, clip, orientations, force: job.force === true, ffmpegInfo });
    results.push({ ok: r.ok, reused: r.reused === true, clipId: clip.id, fingerprint: r.fingerprint || clip.fingerprint, code: r.code || '', error: r.error || '', videos: r.result ? Object.fromEntries(Object.entries(r.result.videos || {}).map(([k, v]) => [k, { mp4Path: v.mp4Path, sha256: v.sha256, bytes: v.bytes, width: v.width, height: v.height, durationSec: v.durationSec }])) : {} });
    if (!r.ok) return { ok: false, action: 'longformCompose', code: r.code || 'LONGFORM_COMPOSE_FAILED', error: r.error || '切片合成失败', clipId: clip.id, results };
  }
  return { ok: true, action: 'longformCompose', clipIds: targets.map((c) => c.id), orientations, results };
}

/** 从现有设计与审校体系读取审校表（长文口播沿用知识口播审校纲要）。 */
function listReviewPlaybooks() {
  try { return require('../../shared/review-playbooks.cjs').listPlaybooks ? require('../../shared/review-playbooks.cjs').listPlaybooks() : null; } catch { return null; }
}

module.exports = {
  createLongformService,
  runLongformComposeJob,
  defaultRenderLongformFrames,
  buildSidecarSubtitles,
  srtTime,
  vttTime,
  listReviewPlaybooks,
};
