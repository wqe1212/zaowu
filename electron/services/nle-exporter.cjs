'use strict';
/**
 * 剪映专业版草稿 & Final Cut Pro / Premiere 兼容 FCPXML 1.9 无损导出器（nle-exporter.cjs）：
 * 1. 导出标准剪映专业版草稿目录：
 *    - draft_content.json（视频轨、旁白音轨、BGM 轨、SFX 音效轨、字幕轨与关键帧）
 *    - draft_meta_info.json（草稿元数据与相对/本地素材清单）
 *    - 可选 copyAssets 将素材复制到草稿 assets/ 目录并使用相对路径映射，便于跨机迁移。
 * 2. 导出 FCPXML 1.9（兼容 Final Cut Pro、Premiere Pro、DaVinci Resolve）：
 *    - 严格 XML 转义与有理数时间戳（N/Ds）表示。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  documentToTimelineIR,
  validateEditorialExport,
  exportOpenTimelineIO,
  parseOpenTimelineIO,
  exportCmx3600Edl,
} = require('../../shared/editorial-interchange.cjs');

function makeId(prefix = 'id') {
  const uuid = typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().toUpperCase()
    : crypto.randomBytes(16).toString('hex').toUpperCase();
  return prefix ? `${prefix}_${uuid}` : uuid;
}

function secToMicros(sec) {
  return Math.max(0, Math.round((Number(sec) || 0) * 1000000));
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toFileUrl(filePath) {
  const clean = path.resolve(String(filePath || '')).replace(/\\/g, '/');
  if (/^[A-Za-z]:\//.test(clean)) return `file:///${encodeURI(clean)}`;
  return `file://${encodeURI(clean)}`;
}

function gcd(a, b) {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

/**
 * 将秒数转换为 FCPXML 标准的精确有理数时间字符串，例如 "2500/25s" -> "100/1s" 或 "75/25s" -> "3/1s"。
 */
function secToFcpxmlTime(sec, fps = 25) {
  const rate = Math.max(1, Math.round(Number(fps) || 25));
  const frames = Math.max(0, Math.round((Number(sec) || 0) * rate));
  if (frames === 0) return '0s';
  const d = gcd(frames, rate);
  return `${frames / d}/${rate / d}s`;
}

function normalizeAssetMapping(srcPath, { assetsDir = '', copyAssets = false, relativeMode = false } = {}) {
  const raw = String(srcPath || '').trim();
  if (!raw) return { path: '', displayName: '' };
  const resolved = path.resolve(raw);
  const fileName = path.basename(resolved);
  if (copyAssets && assetsDir && fs.existsSync(resolved)) {
    fs.mkdirSync(assetsDir, { recursive: true });
    const dest = path.join(assetsDir, fileName);
    if (dest !== resolved) {
      try { fs.copyFileSync(resolved, dest); } catch {}
    }
    return {
      path: relativeMode ? `./assets/${fileName}` : dest.replace(/\\/g, '/'),
      absolutePath: dest,
      displayName: fileName,
    };
  }
  return {
    path: resolved.replace(/\\/g, '/'),
    absolutePath: resolved,
    displayName: fileName,
  };
}

function buildJianyingKeyframes(rawKeyframes = [], segDurationUs = 0) {
  const list = Array.isArray(rawKeyframes) ? rawKeyframes : [];
  if (list.length === 0) return [];
  const grouped = {};
  for (const kf of list) {
    if (!kf || typeof kf !== 'object') continue;
    const prop = String(kf.property || 'scale').trim();
    if (!grouped[prop]) grouped[prop] = [];
    const offsetUs = kf.timeSec !== undefined
      ? Math.min(segDurationUs, secToMicros(kf.timeSec))
      : Math.min(segDurationUs, Math.round(segDurationUs * Math.max(0, Math.min(1, Number(kf.progress) || 0))));
    grouped[prop].push({
      id: makeId('KF'),
      time_offset: offsetUs,
      values: Array.isArray(kf.values) ? kf.values.map(Number) : [Number(kf.value ?? 1)],
      curveType: kf.curveType || 'Line',
    });
  }
  return Object.entries(grouped).map(([propertyType, keyframeList]) => ({
    id: makeId('KFG'),
    material_id: '',
    property_type: propertyType,
    keyframe_list: keyframeList.sort((a, b) => a.time_offset - b.time_offset),
  }));
}

/**
 * 导出标准剪映专业版草稿目录（draft_content.json + draft_meta_info.json）。
 */
function exportJianyingDraft({
  outDir = '',
  draftName = '造物成片草稿',
  width = 1920,
  height = 1080,
  fps = 25,
  clips = [],
  voiceTracks = [],
  bgmTrack = null,
  sfxTracks = [],
  subtitles = [],
  keyframes = {},
  copyAssets = false,
  useRelativePaths = false,
} = {}) {
  if (!outDir) throw new Error('exportJianyingDraft 缺少输出目录 outDir');
  const safeName = String(draftName || '造物成片草稿').trim().slice(0, 80);
  const draftDir = path.resolve(outDir);
  const assetsDir = path.join(draftDir, 'assets');
  fs.mkdirSync(draftDir, { recursive: true });
  if (copyAssets) fs.mkdirSync(assetsDir, { recursive: true });

  const canvasW = Math.max(64, Math.round(Number(width) || 1920));
  const canvasH = Math.max(64, Math.round(Number(height) || 1080));
  const safeFps = Math.max(1, Number(fps) || 25);

  const materials = {
    videos: [],
    audios: [],
    texts: [],
    speeds: [],
  };
  const metaMaterials = [];
  const videoSegments = [];
  const voiceSegments = [];
  const bgmSegments = [];
  const sfxSegments = [];
  const textSegments = [];

  let timelineCursorUs = 0;
  const normalizedClips = Array.isArray(clips) ? clips : [];

  normalizedClips.forEach((clip, idx) => {
    const filePath = String(clip?.path || clip?.videoPath || clip?.filePath || '').trim();
    const mapped = normalizeAssetMapping(filePath, { assetsDir, copyAssets, relativeMode: useRelativePaths });
    const durSec = Math.max(0.1, Number(clip?.durationSec) || 4);
    const durUs = secToMicros(durSec);
    const startUs = clip?.startSec !== undefined ? secToMicros(clip.startSec) : timelineCursorUs;
    const matId = makeId('VID');
    const speedId = makeId('SPD');
    const isPhoto = /\.(png|jpe?g|webp|bmp)$/i.test(filePath) || clip?.mediaKind === 'image';

    materials.videos.push({
      id: matId,
      type: isPhoto ? 'photo' : 'video',
      path: mapped.path,
      material_name: clip?.title || mapped.displayName || `镜头 ${idx + 1}`,
      duration: durUs,
      width: Number(clip?.width) || canvasW,
      height: Number(clip?.height) || canvasH,
      category_name: 'local',
    });
    materials.speeds.push({
      id: speedId,
      type: 'speed',
      mode: 0,
      speed: Number(clip?.speed) || 1.0,
    });
    metaMaterials.push({
      id: matId,
      type: isPhoto ? 1 : 0,
      file_Path: mapped.path,
      metetype: isPhoto ? 'photo' : 'video',
      duration: durUs,
      width: Number(clip?.width) || canvasW,
      height: Number(clip?.height) || canvasH,
    });

    const clipKeyframes = Array.isArray(clip?.keyframes)
      ? clip.keyframes
      : (Array.isArray(keyframes?.[idx]) ? keyframes[idx] : (Array.isArray(keyframes?.[clip?.shotNo]) ? keyframes[clip.shotNo] : []));

    videoSegments.push({
      id: makeId('SEG_V'),
      material_id: matId,
      target_timerange: { start: startUs, duration: durUs },
      source_timerange: { start: secToMicros(clip?.sourceStartSec || 0), duration: durUs },
      extra_material_refs: [speedId],
      volume: Number(clip?.volume ?? 1.0),
      common_keyframes: buildJianyingKeyframes(clipKeyframes, durUs),
    });

    if (startUs + durUs > timelineCursorUs) timelineCursorUs = startUs + durUs;
  });

  // 旁白音轨
  let voiceCursorUs = 0;
  (Array.isArray(voiceTracks) ? voiceTracks : []).forEach((track, idx) => {
    const audioPath = String(track?.audioPath || track?.path || '').trim();
    if (!audioPath || track?.engineUsed === 'silent') {
      voiceCursorUs += secToMicros(track?.durationSec || normalizedClips[idx]?.durationSec || 0);
      return;
    }
    const mapped = normalizeAssetMapping(audioPath, { assetsDir, copyAssets, relativeMode: useRelativePaths });
    const durUs = secToMicros(track?.durationSec || normalizedClips[idx]?.durationSec || 3);
    const startUs = track?.startSec !== undefined ? secToMicros(track.startSec) : voiceCursorUs;
    const matId = makeId('AUD_VO');
    materials.audios.push({
      id: matId,
      type: 'extract_music',
      name: mapped.displayName || `旁白 ${idx + 1}`,
      path: mapped.path,
      duration: durUs,
    });
    metaMaterials.push({
      id: matId,
      type: 2,
      file_Path: mapped.path,
      metetype: 'music',
      duration: durUs,
    });
    voiceSegments.push({
      id: makeId('SEG_VO'),
      material_id: matId,
      target_timerange: { start: startUs, duration: durUs },
      source_timerange: { start: 0, duration: durUs },
      volume: Number(track?.volume ?? 1.0),
    });
    voiceCursorUs = Math.max(voiceCursorUs, startUs + durUs);
    if (startUs + durUs > timelineCursorUs) timelineCursorUs = startUs + durUs;
  });

  // BGM 音轨
  if (bgmTrack && (bgmTrack.path || bgmTrack.audioPath)) {
    const bgmPath = String(bgmTrack.path || bgmTrack.audioPath).trim();
    const mapped = normalizeAssetMapping(bgmPath, { assetsDir, copyAssets, relativeMode: useRelativePaths });
    const durUs = bgmTrack.durationSec ? secToMicros(bgmTrack.durationSec) : Math.max(timelineCursorUs, secToMicros(5));
    const matId = makeId('AUD_BGM');
    materials.audios.push({
      id: matId,
      type: 'music',
      name: bgmTrack.name || mapped.displayName || 'BGM',
      path: mapped.path,
      duration: durUs,
    });
    metaMaterials.push({
      id: matId,
      type: 2,
      file_Path: mapped.path,
      metetype: 'music',
      duration: durUs,
    });
    bgmSegments.push({
      id: makeId('SEG_BGM'),
      material_id: matId,
      target_timerange: { start: secToMicros(bgmTrack.startSec || 0), duration: durUs },
      source_timerange: { start: 0, duration: durUs },
      volume: Number(bgmTrack.volume ?? 0.28),
    });
  }

  // SFX 音效轨
  (Array.isArray(sfxTracks) ? sfxTracks : []).forEach((sfx, idx) => {
    const sfxPath = String(sfx?.path || sfx?.audioPath || '').trim();
    if (!sfxPath) return;
    const mapped = normalizeAssetMapping(sfxPath, { assetsDir, copyAssets, relativeMode: useRelativePaths });
    const durUs = secToMicros(sfx?.durationSec || 1.5);
    const startUs = secToMicros(sfx?.startSec || 0);
    const matId = makeId('AUD_SFX');
    materials.audios.push({
      id: matId,
      type: 'sound',
      name: sfx?.name || mapped.displayName || `音效 ${idx + 1}`,
      path: mapped.path,
      duration: durUs,
    });
    metaMaterials.push({
      id: matId,
      type: 2,
      file_Path: mapped.path,
      metetype: 'music',
      duration: durUs,
    });
    sfxSegments.push({
      id: makeId('SEG_SFX'),
      material_id: matId,
      target_timerange: { start: startUs, duration: durUs },
      source_timerange: { start: 0, duration: durUs },
      volume: Number(sfx?.volume ?? 0.8),
    });
  });

  // 字幕轨
  let textCursorUs = 0;
  (Array.isArray(subtitles) ? subtitles : []).forEach((sub, idx) => {
    const text = String(sub?.text || '').trim();
    if (!text) return;
    const durUs = secToMicros(sub?.durationSec || Math.max(0.5, (Number(sub?.endSec) || 0) - (Number(sub?.startSec) || 0)) || 2);
    const startUs = sub?.startSec !== undefined ? secToMicros(sub.startSec) : textCursorUs;
    const matId = makeId('TXT');
    materials.texts.push({
      id: matId,
      type: 'subtitle',
      content: JSON.stringify({
        text,
        styles: [{ fill: { content: { solid: { color: [1, 1, 1] } } }, size: 6.0, range: [0, text.length] }],
      }),
      name: `字幕 ${idx + 1}`,
    });
    textSegments.push({
      id: makeId('SEG_TXT'),
      material_id: matId,
      target_timerange: { start: startUs, duration: durUs },
      source_timerange: { start: 0, duration: durUs },
    });
    textCursorUs = Math.max(textCursorUs, startUs + durUs);
  });

  const tracks = [];
  if (videoSegments.length > 0) tracks.push({ id: makeId('TRK_V'), type: 'video', segments: videoSegments });
  if (voiceSegments.length > 0) tracks.push({ id: makeId('TRK_VO'), type: 'audio', attribute: 0, flag: 0, segments: voiceSegments });
  if (bgmSegments.length > 0) tracks.push({ id: makeId('TRK_BGM'), type: 'audio', attribute: 0, flag: 0, segments: bgmSegments });
  if (sfxSegments.length > 0) tracks.push({ id: makeId('TRK_SFX'), type: 'audio', attribute: 0, flag: 0, segments: sfxSegments });
  if (textSegments.length > 0) tracks.push({ id: makeId('TRK_TXT'), type: 'text', segments: textSegments });

  const draftId = makeId('DRAFT');
  const nowUs = Date.now() * 1000;
  const draftContent = {
    id: draftId,
    name: safeName,
    duration: timelineCursorUs,
    fps: safeFps,
    canvas_config: { width: canvasW, height: canvasH, ratio: 'original' },
    color_space: 0,
    materials,
    tracks,
    version: 360000,
  };

  const draftMetaInfo = {
    draft_id: draftId,
    draft_name: safeName,
    draft_fold_path: draftDir.replace(/\\/g, '/'),
    draft_root_path: path.dirname(draftDir).replace(/\\/g, '/'),
    tm_draft_create: nowUs,
    tm_draft_modified: nowUs,
    tm_duration: timelineCursorUs,
    draft_materials: [
      { type: 0, value: metaMaterials.filter((m) => m.type === 0 || m.type === 1) },
      { type: 1, value: metaMaterials.filter((m) => m.type === 2) },
    ],
  };

  const draftContentPath = path.join(draftDir, 'draft_content.json');
  const draftMetaPath = path.join(draftDir, 'draft_meta_info.json');
  fs.writeFileSync(draftContentPath, JSON.stringify(draftContent, null, 2), 'utf8');
  fs.writeFileSync(draftMetaPath, JSON.stringify(draftMetaInfo, null, 2), 'utf8');

  return {
    ok: true,
    format: 'jianying_draft',
    draftDir,
    draftContentPath,
    draftMetaPath,
    durationSec: Number((timelineCursorUs / 1000000).toFixed(3)),
    trackCount: tracks.length,
    counts: {
      videos: videoSegments.length,
      voice: voiceSegments.length,
      bgm: bgmSegments.length,
      sfx: sfxSegments.length,
      subtitles: textSegments.length,
    },
  };
}

/**
 * 导出标准 Final Cut Pro / Premiere 兼容 FCPXML 1.9。
 */
function exportFcpxml({
  outPath = '',
  projectName = '造物成片',
  width = 1920,
  height = 1080,
  fps = 25,
  clips = [],
  voiceTracks = [],
  bgmTrack = null,
  sfxTracks = [],
  subtitles = [],
} = {}) {
  if (!outPath) throw new Error('exportFcpxml 缺少输出文件路径 outPath');
  const safeFps = Math.max(1, Math.round(Number(fps) || 25));
  const canvasW = Math.max(64, Math.round(Number(width) || 1920));
  const canvasH = Math.max(64, Math.round(Number(height) || 1080));
  const safeName = String(projectName || '造物成片').trim();

  const resources = [];
  const assetIdMap = new Map();
  let assetSeq = 1;
  const registerAsset = (filePath, name, durSec, hasVideo, hasAudio) => {
    const key = path.resolve(String(filePath || ''));
    if (assetIdMap.has(key)) return assetIdMap.get(key);
    const id = `r${++assetSeq}`;
    assetIdMap.set(key, id);
    resources.push(
      `    <asset id="${id}" name="${escapeXml(name || path.basename(key))}" start="0s" duration="${secToFcpxmlTime(durSec, safeFps)}" hasVideo="${hasVideo ? 1 : 0}" hasAudio="${hasAudio ? 1 : 0}">`
      + `<media-rep kind="original-media" src="${escapeXml(toFileUrl(key))}"/></asset>`,
    );
    return id;
  };

  const spineNodes = [];
  let cursorSec = 0;
  (Array.isArray(clips) ? clips : []).forEach((clip, idx) => {
    const filePath = String(clip?.path || clip?.videoPath || clip?.filePath || '').trim();
    if (!filePath) return;
    const durSec = Math.max(0.1, Number(clip?.durationSec) || 4);
    const startSec = clip?.startSec !== undefined ? Number(clip.startSec) : cursorSec;
    const isPhoto = /\.(png|jpe?g|webp|bmp)$/i.test(filePath) || clip?.mediaKind === 'image';
    const refId = registerAsset(filePath, clip?.title || `镜头 ${idx + 1}`, durSec, true, !isPhoto);
    spineNodes.push(
      `            <asset-clip name="${escapeXml(clip?.title || `镜头 ${idx + 1}`)}" ref="${refId}" offset="${secToFcpxmlTime(startSec, safeFps)}" start="0s" duration="${secToFcpxmlTime(durSec, safeFps)}" format="r1"/>`,
    );
    cursorSec = Math.max(cursorSec, startSec + durSec);
  });

  const laneNodes = [];
  let voiceCursorSec = 0;
  (Array.isArray(voiceTracks) ? voiceTracks : []).forEach((track, idx) => {
    const p = String(track?.audioPath || track?.path || '').trim();
    const durSec = Math.max(0.1, Number(track?.durationSec) || 2);
    if (!p || track?.engineUsed === 'silent') {
      voiceCursorSec += durSec;
      return;
    }
    const startSec = track?.startSec !== undefined ? Number(track.startSec) : voiceCursorSec;
    const refId = registerAsset(p, track?.name || `旁白 ${idx + 1}`, durSec, false, true);
    laneNodes.push(
      `            <asset-clip lane="-1" name="${escapeXml(track?.name || `旁白 ${idx + 1}`)}" ref="${refId}" offset="${secToFcpxmlTime(startSec, safeFps)}" start="0s" duration="${secToFcpxmlTime(durSec, safeFps)}"/>`,
    );
    voiceCursorSec = Math.max(voiceCursorSec, startSec + durSec);
    cursorSec = Math.max(cursorSec, startSec + durSec);
  });

  if (bgmTrack && (bgmTrack.path || bgmTrack.audioPath)) {
    const p = String(bgmTrack.path || bgmTrack.audioPath).trim();
    const durSec = Number(bgmTrack.durationSec) || Math.max(cursorSec, 5);
    const refId = registerAsset(p, bgmTrack.name || 'BGM', durSec, false, true);
    laneNodes.push(
      `            <asset-clip lane="-2" name="${escapeXml(bgmTrack.name || 'BGM')}" ref="${refId}" offset="${secToFcpxmlTime(bgmTrack.startSec || 0, safeFps)}" start="0s" duration="${secToFcpxmlTime(durSec, safeFps)}"/>`,
    );
  }

  (Array.isArray(sfxTracks) ? sfxTracks : []).forEach((sfx, idx) => {
    const p = String(sfx?.path || sfx?.audioPath || '').trim();
    if (!p) return;
    const durSec = Math.max(0.1, Number(sfx?.durationSec) || 1.5);
    const startSec = Number(sfx?.startSec) || 0;
    const refId = registerAsset(p, sfx?.name || `音效 ${idx + 1}`, durSec, false, true);
    laneNodes.push(
      `            <asset-clip lane="-3" name="${escapeXml(sfx?.name || `音效 ${idx + 1}`)}" ref="${refId}" offset="${secToFcpxmlTime(startSec, safeFps)}" start="0s" duration="${secToFcpxmlTime(durSec, safeFps)}"/>`,
    );
  });

  let subCursorSec = 0;
  (Array.isArray(subtitles) ? subtitles : []).forEach((sub, idx) => {
    const text = String(sub?.text || '').trim();
    if (!text) return;
    const durSec = Math.max(0.2, Number(sub?.durationSec) || ((Number(sub?.endSec) || 0) - (Number(sub?.startSec) || 0)) || 2);
    const startSec = sub?.startSec !== undefined ? Number(sub.startSec) : subCursorSec;
    laneNodes.push(
      `            <title lane="1" name="${escapeXml(`字幕 ${idx + 1}`)}" offset="${secToFcpxmlTime(startSec, safeFps)}" start="0s" duration="${secToFcpxmlTime(durSec, safeFps)}"><text><text-style ref="ts1">${escapeXml(text)}</text-style></text><text-style-def id="ts1"><text-style font="PingFang SC" fontSize="48"/></text-style-def></title>`,
    );
    subCursorSec = Math.max(subCursorSec, startSec + durSec);
  });

  const totalDurStr = secToFcpxmlTime(cursorSec, safeFps);
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE fcpxml>',
    '<fcpxml version="1.9">',
    '  <resources>',
    `    <format id="r1" name="FFVideoFormat${canvasH}p${safeFps}" frameDuration="1/${safeFps}s" width="${canvasW}" height="${canvasH}"/>`,
    ...resources,
    '  </resources>',
    `  <library location="${escapeXml(toFileUrl(path.dirname(outPath)))}">`,
    `    <event name="${escapeXml(safeName)}">`,
    `      <project name="${escapeXml(safeName)}">`,
    `        <sequence format="r1" duration="${totalDurStr}" tcStart="0s" tcFormat="NDF">`,
    '          <spine>',
    ...spineNodes,
    ...laneNodes,
    '          </spine>',
    '        </sequence>',
    '      </project>',
    '    </event>',
    '  </library>',
    '</fcpxml>',
    '',
  ].join('\n');

  const resolvedOut = path.resolve(outPath);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
  fs.writeFileSync(resolvedOut, xml, 'utf8');

  return {
    ok: true,
    format: 'fcpxml_1.9',
    outPath: resolvedOut,
    durationSec: Number(cursorSec.toFixed(3)),
    assetCount: resources.length,
    clipCount: spineNodes.length,
  };
}

/**
 * 导出标准 OpenTimelineIO (.otio) 文件。
 */
function exportOtioFile({ outPath = '', timelineIR = null, document = null, name = '造物时间轴', fps = 25, width = 1920, height = 1080 } = {}) {
  if (!outPath) throw new Error('exportOtioFile 缺少输出路径 outPath');
  const ir = timelineIR || documentToTimelineIR(document || {}, { fps, width, height });
  const check = validateEditorialExport(ir);
  const otio = exportOpenTimelineIO(ir, { name });
  const resolvedOut = path.resolve(outPath);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
  fs.writeFileSync(resolvedOut, otio.json, 'utf8');
  return {
    ok: true,
    format: 'otio_timeline_1',
    outPath: resolvedOut,
    durationSec: ir.durationSec,
    validation: check,
  };
}

/**
 * 导出工业标准 CMX 3600 EDL (.edl) 文件。
 */
function exportEdlFile({ outPath = '', timelineIR = null, document = null, title = 'ZAOWU_TIMELINE', fps = 25, width = 1920, height = 1080 } = {}) {
  if (!outPath) throw new Error('exportEdlFile 缺少输出路径 outPath');
  const ir = timelineIR || documentToTimelineIR(document || {}, { fps, width, height });
  const edl = exportCmx3600Edl(ir, { title });
  const resolvedOut = path.resolve(outPath);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
  fs.writeFileSync(resolvedOut, edl, 'utf8');
  return {
    ok: true,
    format: 'cmx_3600_edl',
    outPath: resolvedOut,
    durationSec: ir.durationSec,
  };
}

/**
 * 从统一 DocumentGraph 一键导出全套非编互操作包（OTIO + CMX 3600 EDL + FCPXML 1.9 + 剪映草稿）。
 */
function exportEditorialBundleFromDocument({ document, outDir, name = '造物成片时间轴', fps = 25, width = 1920, height = 1080 } = {}) {
  if (!outDir) throw new Error('exportEditorialBundleFromDocument 缺少输出目录 outDir');
  const resolvedDir = path.resolve(String(outDir));
  const safeBase = String(name || 'zaowu-timeline').replace(/[\\/:*?"<>|]/g, '_');
  const ir = documentToTimelineIR(document || {}, { fps, width, height });
  const videoTrack = (ir.tracks || []).find((t) => t.kind === 'video');
  const audioTrack = (ir.tracks || []).find((t) => t.kind === 'audio');
  const clips = (videoTrack?.clips || []).map((c) => ({
    title: c.title,
    path: c.src,
    startSec: c.startSec,
    durationSec: c.durationSec,
  }));
  const voiceTracks = (audioTrack?.clips || []).map((c) => ({
    title: c.title,
    path: c.src,
    startSec: c.startSec,
    durationSec: c.durationSec,
  }));
  const nle = exportNlePackage({ outDir: resolvedDir, projectName: safeBase, draftName: name, fps, width, height, clips, voiceTracks });
  const otio = exportOtioFile({ outPath: path.join(resolvedDir, `${safeBase}.otio`), timelineIR: ir, name });
  const edl = exportEdlFile({ outPath: path.join(resolvedDir, `${safeBase}.edl`), timelineIR: ir, title: safeBase.toUpperCase() });
  return {
    ok: Boolean(nle.ok && otio.ok && edl.ok),
    outDir: resolvedDir,
    timelineIR: ir,
    jianying: nle.jianying,
    fcpxml: nle.fcpxml,
    otio,
    edl,
  };
}

/**
 * 统一 NLE 导出包入口：同时导出剪映草稿目录与 FCPXML 1.9。
 */
function exportNlePackage(opts = {}) {
  const outDir = path.resolve(String(opts.outDir || ''));
  const jianying = exportJianyingDraft({
    ...opts,
    outDir: path.join(outDir, 'jianying-draft'),
  });
  const fcpxml = exportFcpxml({
    ...opts,
    outPath: path.join(outDir, `${String(opts.projectName || opts.draftName || 'zaowu-timeline').replace(/[\\/:*?"<>|]/g, '_')}.fcpxml`),
  });
  return {
    ok: Boolean(jianying.ok && fcpxml.ok),
    outDir,
    jianying,
    fcpxml,
  };
}

module.exports = {
  secToMicros,
  secToFcpxmlTime,
  exportJianyingDraft,
  exportFcpxml,
  exportOtioFile,
  exportEdlFile,
  exportEditorialBundleFromDocument,
  exportNlePackage,
  parseOpenTimelineIO,
};
