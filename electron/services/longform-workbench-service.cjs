'use strict';
/**
 * 长文口播切片桌面工作台的应用层编排服务（工单 35 / ZW-P2-LONGFORM-WORKBENCH）：
 * - 只做桌面端状态/目录/审校编排，复用既有 shared/longform-clips.cjs 与 electron/services/longform-service.cjs；
 * - 不调用模型、不联网；所有目录限制在显式 outputRoot 内（防止 renderer 传入任意 outDir）；
 * - 每个切片独立指纹/产物目录：改一段（redo）只把该段标黄并只合成该段，其余切片文件一个字节都不动；
 * - 逐条审校（pending_review / approved / needs_redo）按切片指纹绑定：片段重做后旧审校自动失效回待审，
 *   导出时写入 review-log.json 与 acceptance-report.html，并随 checksums.txt 一起校验。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const clipsLib = require('../../shared/longform-clips.cjs');
const { createLongformService } = require('./longform-service.cjs');

const REVIEW_STATUSES = ['pending_review', 'approved', 'needs_redo'];
const REVIEW_LABELS = { pending_review: '待审校', approved: '已通过', needs_redo: '需重做' };

function fileSha(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function isInsideRoot(rootDir, target) {
  const root = path.resolve(rootDir);
  const t = path.resolve(target);
  const rel = path.relative(root, t);
  return rel !== '' && !rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel);
}

function normalizeReviews(series) {
  const src = (series && series.reviews && typeof series.reviews === 'object') ? series.reviews : {};
  const out = {};
  for (const clip of (series && series.clips) || []) {
    const r = src[clip.id] && typeof src[clip.id] === 'object' ? src[clip.id] : null;
    // 审校记录必须对应当前切片指纹；切片改词/重做后旧审校不再生效。
    if (r && r.fingerprint === clip.fingerprint && REVIEW_STATUSES.includes(r.status)) {
      out[clip.id] = {
        status: r.status, reviewer: String(r.reviewer || ''), note: String(r.note || '').slice(0, 400),
        updatedAt: String(r.updatedAt || ''), fingerprint: clip.fingerprint, revision: Number(clip.revision) || 1,
      };
    } else {
      out[clip.id] = { status: 'pending_review', reviewer: '', note: '', updatedAt: '', fingerprint: clip.fingerprint, revision: Number(clip.revision) || 1 };
    }
  }
  return out;
}

function createLongformWorkbenchService(deps = {}) {
  const lib = deps.clipsLib || clipsLib;
  const outputRoot = path.resolve(String(deps.outputRoot || ''));
  const getFfmpegInfo = deps.getFfmpegInfo || (() => ({ ok: true, ffmpegPath: '', ffprobePath: '' }));
  const service = deps.service || createLongformService(deps.serviceDeps || {});
  const now = deps.now || (() => new Date().toISOString());
  const fsImpl = deps.fs || fs;
  let busy = false;
  let seq = 0;

  function readSeries(outDir) {
    const p = path.join(outDir, 'series.json');
    if (!fsImpl.existsSync(p)) throw Object.assign(new Error('未找到切片清单，请先生成长文切片。'), { code: 'SERIES_NOT_FOUND' });
    const s = JSON.parse(fsImpl.readFileSync(p, 'utf8'));
    const problems = lib.validateSeries(s);
    if (problems.length) throw Object.assign(new Error('切片清单损坏：' + problems.join('；')), { code: 'SERIES_INVALID' });
    return s;
  }

  function writeSeries(outDir, series) {
    const p = path.join(outDir, 'series.json');
    const tmp = `${p}.tmp`;
    fsImpl.writeFileSync(tmp, JSON.stringify(series, null, 2) + '\n', 'utf8');
    fsImpl.renameSync(tmp, p);
  }

  function resolveOutDir(outDir) {
    const resolved = path.resolve(String(outDir || ''));
    if (!isInsideRoot(outputRoot, resolved)) throw Object.assign(new Error('输出目录必须位于长文切片工作区内。'), { code: 'OUTDIR_NOT_ALLOWED' });
    return resolved;
  }

  function newOutDir() {
    seq += 1;
    const stamp = now().replace(/[-:.TZ]/g, '').slice(0, 14);
    const dir = path.join(outputRoot, `series-${stamp}-${process.pid % 1000}-${seq}`);
    fsImpl.mkdirSync(dir, { recursive: true });
    return dir;
  }

  function resultOf(outDir, clipId) {
    try {
      const p = path.join(outDir, 'clips', clipId, 'clip-result.json');
      if (!fsImpl.existsSync(p)) return null;
      const r = JSON.parse(fsImpl.readFileSync(p, 'utf8'));
      return r && r.ok === true ? r : null;
    } catch { return null; }
  }

  /** 生成渲染层需要的完整工作台状态；不写盘。 */
  function buildState(outDir) {
    const series = readSeries(outDir);
    const reviews = normalizeReviews(series);
    const orientations = series.orientations && series.orientations.length ? series.orientations : lib.RATIO_KEYS;
    const clips = series.clips.map((clip) => {
      const r = resultOf(outDir, clip.id);
      const current = Boolean(r && lib.clipIsCurrent(clip, r, orientations, fsImpl.existsSync));
      const videos = {};
      if (current && r.videos) {
        for (const ratio of orientations) {
          const v = r.videos[ratio];
          if (!v) continue;
          const meta = lib.ORIENTATIONS[ratio] || {};
          videos[ratio] = {
            ratio, slug: meta.slug || v.slug, mp4Path: v.mp4Path, posterPath: (v.frames && v.frames[0] && v.frames[0].path) || '',
            width: v.width, height: v.height, durationSec: v.durationSec, bytes: v.bytes, sha256: v.sha256,
            subtitleFiles: (v.subtitleFiles || []).map((p) => path.basename(p)), srtPath: v.srtPath || '', vttPath: v.vttPath || '',
            ratioMs: r.ratioTimingsMs && Number(r.ratioTimingsMs[ratio]) || null,
          };
        }
      }
      const review = reviews[clip.id] || { status: 'pending_review', reviewer: '', note: '', updatedAt: '', fingerprint: clip.fingerprint };
      return {
        id: clip.id, index: clip.index, title: clip.title, hook: clip.hook, points: clip.points || [], keyQuote: clip.keyQuote || '',
        fingerprint: clip.fingerprint, revision: clip.revision || 1,
        composed: current, stale: Boolean(r) && !current,
        shots: clip.shots.map((s) => ({ shotNo: s.shotNo, role: s.role, narration: s.narration, subtitle: s.subtitle })),
        videos, voiceLock: current ? (r.voiceLock || null) : null,
        subtitleLanguages: clip.subtitleI18n ? Object.keys(clip.subtitleI18n) : ['zh-CN'],
        ratioTimingsMs: current && r.ratioTimingsMs ? r.ratioTimingsMs : null,
        review,
      };
    });
    return {
      ok: true, outDir, id: series.id, schema: series.schema, title: series.title, brand: series.brand || '',
      source: { chars: series.source && series.source.chars, filename: series.source && series.source.filename },
      languages: series.languages || ['zh-CN'], voiceProfile: series.voiceProfile || 'brand-lock',
      orientations, createdAt: series.createdAt, updatedAt: series.updatedAt,
      clips, totals: {
        clips: clips.length, composed: clips.filter((c) => c.composed).length, stale: clips.filter((c) => c.stale).length,
        approved: Object.values(reviews).filter((r) => r.status === 'approved').length,
        needsRedo: Object.values(reviews).filter((r) => r.status === 'needs_redo').length,
        pending: Object.values(reviews).filter((r) => r.status === 'pending_review').length,
      },
    };
  }

  function ffmpegInfoOrThrow() {
    const info = getFfmpegInfo();
    if (!info || !info.ok || !info.ffmpegPath || !fsImpl.existsSync(info.ffmpegPath)) {
      throw Object.assign(new Error('未找到可用 FFmpeg，请先在设置中完成一键配置。'), { code: 'FFMPEG_MISSING' });
    }
    return { ffmpegPath: info.ffmpegPath, ffprobePath: info.ffprobePath || '' };
  }

  async function withBusy(fn) {
    if (busy) return { ok: false, code: 'LONGFORM_BUSY', error: '工作台正在处理上一个任务，请稍候再试。' };
    busy = true;
    try { return await fn(); } catch (e) {
      return { ok: false, code: (e && e.code) || 'LONGFORM_WORKBENCH_ERROR', error: String((e && e.message) || e) };
    } finally { busy = false; }
  }

  async function analyze({ text, title = '', brand = '', languages = ['zh-CN'], clipCount = 0, voiceProfile = 'brand-lock', filename = 'inline.txt' } = {}) {
    return withBusy(async () => {
      let series;
      try {
        series = lib.analyzeLongform({
          text: String(text === null || text === undefined ? '' : text), filename: filename || 'inline.txt',
          title: String(title || ''), brand: String(brand || ''),
          languages: Array.isArray(languages) ? languages : String(languages || 'zh-CN').split(',').map((s) => s.trim()).filter(Boolean),
          clipCount: Number(clipCount) || 0, voiceProfile: String(voiceProfile || 'brand-lock'), now: now(),
        });
      } catch (e) {
        return { ok: false, code: (e && e.code) || 'LONGFORM_ANALYZE_FAILED', error: String((e && e.message) || e), actualChars: e && e.actualChars, minChars: e && e.minChars };
      }
      const outDir = newOutDir();
      const clean = lib.normalizeSourceText(String(text === null || text === undefined ? '' : text), filename || 'inline.txt');
      writeSeries(outDir, series);
      fsImpl.writeFileSync(path.join(outDir, 'source.txt'), clean + '\n', 'utf8');
      return buildState(outDir);
    });
  }

  async function get({ outDir } = {}) {
    try { return buildState(resolveOutDir(outDir)); } catch (e) { return { ok: false, code: (e && e.code) || 'LONGFORM_GET_FAILED', error: String((e && e.message) || e) }; }
  }

  async function compose({ outDir, clipIds = [], force = false } = {}) {
    return withBusy(async () => {
      const dir = resolveOutDir(outDir);
      const series = readSeries(dir);
      const ffmpegInfo = ffmpegInfoOrThrow();
      const orientations = series.orientations && series.orientations.length ? series.orientations : lib.RATIO_KEYS;
      const wanted = Array.isArray(clipIds) ? clipIds.filter(Boolean) : [];
      for (const id of wanted) if (!series.clips.some((c) => c.id === id)) return { ok: false, code: 'CLIP_NOT_FOUND', error: `未找到切片：${id}` };
      const targets = series.clips.filter((c) => !wanted.length || wanted.includes(c.id));
      const results = [];
      for (const clip of targets) {
        const prev = resultOf(dir, clip.id);
        const needs = force === true || !(prev && lib.clipIsCurrent(clip, prev, orientations, fsImpl.existsSync));
        if (!needs) { results.push({ clipId: clip.id, ok: true, reused: true }); continue; }
        const r = await service.composeClip({ outDir: dir, series, clip, orientations, force: false, ffmpegInfo });
        results.push({ clipId: clip.id, ok: r.ok === true, reused: r.reused === true, code: r.code || '', error: r.error || '', fingerprint: r.fingerprint || clip.fingerprint, ratioTimingsMs: r.result && r.result.ratioTimingsMs || null });
        if (!r.ok) return { ok: false, code: r.code || 'LONGFORM_COMPOSE_FAILED', error: r.error || '切片合成失败', clipId: clip.id, results };
      }
      try { return { ...buildState(dir), results }; } catch (e) { return { ok: false, code: (e && e.code) || 'LONGFORM_GET_FAILED', error: String((e && e.message) || e) }; }
    });
  }

  /** 改一段（可改标题/整段3行/单镜词/多语言字幕）+ 仅重做该段；理由必填并写入审校记录。 */
  async function redo({ outDir, clipId, reason, title, shotNo, narration, subtitle, lines, subtitleI18n } = {}) {
    return withBusy(async () => {
      const dir = resolveOutDir(outDir);
      const series = readSeries(dir);
      const ffmpegInfo = ffmpegInfoOrThrow();
      const beforeClip = series.clips.find((c) => c.id === clipId);
      if (!beforeClip) return { ok: false, code: 'CLIP_NOT_FOUND', error: `未找到切片：${clipId}` };
      const beforeVideos = resultOf(dir, clipId);
      const edit = { clipId, reason };
      if (typeof title === 'string' && title.trim()) edit.title = title;
      if (Array.isArray(lines)) edit.lines = lines;
      if (shotNo !== undefined && shotNo !== null && shotNo !== '') edit.shotNo = Number(shotNo);
      if (typeof narration === 'string' && narration.trim()) edit.narration = narration;
      if (typeof subtitle === 'string' && subtitle.trim()) edit.subtitle = subtitle;
      if (subtitleI18n && typeof subtitleI18n === 'object') edit.subtitleI18n = subtitleI18n;
      let applied;
      try { applied = lib.applyClipEdit(series, edit, now()); } catch (e) { return { ok: false, code: (e && e.code) || 'LONGFORM_EDIT_FAILED', error: String((e && e.message) || e) }; }
      if (!applied.changed) return { ok: false, code: 'NO_CHANGE', error: '内容没有变化，无需重做。' };
      const nextSeries = { ...applied.series, updatedAt: now() };
      // 旧审校记录绑定旧指纹，切片已改：回到待审校，等人工重新审阅。
      nextSeries.reviews = { ...(nextSeries.reviews || {}) };
      delete nextSeries.reviews[clipId];
      writeSeries(dir, nextSeries);
      const orientations = nextSeries.orientations && nextSeries.orientations.length ? nextSeries.orientations : lib.RATIO_KEYS;
      const nextClip = nextSeries.clips.find((c) => c.id === clipId);
      const t0 = Date.now();
      const r = await service.composeClip({ outDir: dir, series: nextSeries, clip: nextClip, orientations, force: false, ffmpegInfo });
      const elapsedMs = Date.now() - t0;
      if (!r.ok) {
        return { ok: false, code: r.code || 'LONGFORM_COMPOSE_FAILED', error: r.error || '该段重做失败（已保存改词，可重试）', clipId, changedFields: applied.changedFields, elapsedMs };
      }
      const afterVideos = resultOf(dir, clipId) || r.result;
      return {
        ...buildState(dir), results: [{ clipId, ok: true, reused: false, ratioTimingsMs: (afterVideos && afterVideos.ratioTimingsMs) || null }],
        redo: {
          clipId, changedFields: applied.changedFields || [], reason: String(reason).trim(), elapsedMs,
          ratioTimingsMs: (afterVideos && afterVideos.ratioTimingsMs) || null,
          before: beforeVideos && beforeVideos.videos ? Object.fromEntries(Object.entries(beforeVideos.videos).map(([k, v]) => [k, { sha256: v.sha256, bytes: v.bytes, durationSec: v.durationSec }])) : null,
          after: afterVideos && afterVideos.videos ? Object.fromEntries(Object.entries(afterVideos.videos).map(([k, v]) => [k, { sha256: v.sha256, bytes: v.bytes, durationSec: v.durationSec }])) : null,
        },
      };
    });
  }

  /** 逐条审校：状态绑定当前切片指纹；approved / needs_redo 必须填审校人；needs_redo 必须填意见。 */
  async function review({ outDir, clipId, status, reviewer = '', note = '' } = {}) {
    return withBusy(async () => {
      const dir = resolveOutDir(outDir);
      const series = readSeries(dir);
      const clip = series.clips.find((c) => c.id === clipId);
      if (!clip) return { ok: false, code: 'CLIP_NOT_FOUND', error: `未找到切片：${clipId}` };
      const nextStatus = String(status || 'pending_review');
      if (!REVIEW_STATUSES.includes(nextStatus)) return { ok: false, code: 'BAD_REVIEW_STATUS', error: `不支持的审校状态：${nextStatus}` };
      const who = String(reviewer || '').trim().slice(0, 40);
      const why = String(note || '').trim().slice(0, 400);
      if (nextStatus !== 'pending_review' && !who) return { ok: false, code: 'REVIEWER_REQUIRED', error: '填写审校人后才能保存审校结论。' };
      if (nextStatus === 'needs_redo' && !why) return { ok: false, code: 'REVIEW_NOTE_REQUIRED', error: '标记为需重做时必须填写修改意见。' };
      series.reviews = { ...(normalizeReviews(series)) };
      series.reviews[clipId] = { status: nextStatus, reviewer: who, note: why, updatedAt: now(), fingerprint: clip.fingerprint, revision: clip.revision || 1 };
      series.updatedAt = now();
      writeSeries(dir, series);
      return buildState(dir);
    });
  }

  async function exportPack({ outDir } = {}) {
    return withBusy(async () => {
      const dir = resolveOutDir(outDir);
      const series = readSeries(dir);
      // 把审校结论与过期审校失效后的规范态写回 series，再由 service 导出（review-log 会读取 series.reviews）
      const normalized = { ...series, reviews: normalizeReviews(series) };
      writeSeries(dir, normalized);
      const exp = await service.exportSeriesPack({ outDir: dir, series: normalized });
      if (!exp.ok) return { ok: false, code: exp.code || 'LONGFORM_EXPORT_FAILED', error: exp.error || '导出失败', missing: exp.missing || [] };
      return { ...buildState(dir), export: exp };
    });
  }

  return { analyze, get, compose, redo, review, exportPack, REVIEW_STATUSES, REVIEW_LABELS, isInsideRoot };
}

module.exports = { createLongformWorkbenchService, normalizeReviews, isInsideRoot, REVIEW_STATUSES, REVIEW_LABELS };
