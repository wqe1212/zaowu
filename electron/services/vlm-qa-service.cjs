'use strict';
/**
 * VLM 视觉与音画质检闭环服务（vlm-qa-service.cjs）：
 * 1. 基于 ffprobe / FFmpeg 进行本地客观质检：
 *    - 音画时长探测与对齐偏差
 *    - 黑帧检测（blackdetect）
 *    - 静音段检测（silencedetect）
 *    - 关键帧抽取（均匀抽帧 PNG）
 * 2. 可选 VLM 多模态打分（画面一致性、文字乱码、构图、音画同步、品牌色契合度）；
 *    未配置 VLM 模型或离线环境下自动退回本地确定性技术评分，绝不中断主流程。
 * 3. 低于阈值时输出结构化重抽建议（retryAdvice）与改写后的提示词（revisedPrompt）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const DEFAULT_PASS_SCORE = 75;
const SCORE_DIMENSIONS = Object.freeze([
  'visualConsistency',
  'textIntegrity',
  'composition',
  'avSync',
  'brandColorMatch',
]);

function execFilePromise(bin, args, opts = {}) {
  return new Promise((resolve) => {
    if (!bin) {
      resolve({ ok: false, stdout: '', stderr: '缺少可执行文件路径' });
      return;
    }
    execFile(
      bin,
      args,
      { windowsHide: true, timeout: opts.timeout || 60000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          error: err ? String(err.message || err) : '',
        });
      },
    );
  });
}

function resolveFfprobeFromFfmpeg(ffmpegPath = '', ffprobePath = '') {
  if (ffprobePath && fs.existsSync(ffprobePath)) return ffprobePath;
  if (!ffmpegPath) return '';
  const exe = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';
  const sibling = path.join(path.dirname(ffmpegPath), exe);
  return fs.existsSync(sibling) ? sibling : '';
}

/**
 * 探测视频/音频文件元数据与音画时长偏差。
 */
async function probeMediaStats(mediaPath, { ffprobePath = '', ffmpegPath = '' } = {}) {
  const cleanPath = String(mediaPath || '').trim();
  if (!cleanPath || !fs.existsSync(cleanPath)) {
    return { ok: false, exists: false, error: '媒体文件不存在' };
  }
  const stat = fs.statSync(cleanPath);
  const probeBin = resolveFfprobeFromFfmpeg(ffmpegPath, ffprobePath);
  if (!probeBin) {
    return {
      ok: true,
      exists: true,
      sizeBytes: stat.size,
      durationSec: 0,
      videoDurationSec: 0,
      audioDurationSec: 0,
      avDiffSec: 0,
      width: 0,
      height: 0,
      hasVideo: /\.(mp4|mov|webm|mkv)$/i.test(cleanPath),
      hasAudio: false,
      probeAvailable: false,
    };
  }
  const res = await execFilePromise(probeBin, [
    '-v', 'error',
    '-show_format',
    '-show_streams',
    '-of', 'json',
    cleanPath,
  ], { timeout: 15000 });
  if (!res.ok) {
    return {
      ok: false,
      exists: true,
      sizeBytes: stat.size,
      probeAvailable: true,
      error: res.stderr || res.error || 'ffprobe 探测失败',
    };
  }
  let parsed = {};
  try { parsed = JSON.parse(res.stdout || '{}'); } catch { parsed = {}; }
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const vStream = streams.find((s) => s.codec_type === 'video');
  const aStream = streams.find((s) => s.codec_type === 'audio');
  const formatDur = Number(parsed.format?.duration) || 0;
  const videoDur = Number(vStream?.duration) || formatDur;
  const audioDur = Number(aStream?.duration) || (aStream ? formatDur : 0);
  const avDiff = (vStream && aStream) ? Number(Math.abs(videoDur - audioDur).toFixed(3)) : 0;

  return {
    ok: true,
    exists: true,
    probeAvailable: true,
    sizeBytes: stat.size,
    durationSec: Number(formatDur.toFixed(3)),
    videoDurationSec: Number(videoDur.toFixed(3)),
    audioDurationSec: Number(audioDur.toFixed(3)),
    avDiffSec: avDiff,
    width: Number(vStream?.width) || 0,
    height: Number(vStream?.height) || 0,
    fps: (() => {
      const r = String(vStream?.r_frame_rate || '');
      const m = /^(\d+)\/(\d+)$/.exec(r);
      if (m && Number(m[2]) > 0) return Number((Number(m[1]) / Number(m[2])).toFixed(2));
      return Number(r) || 0;
    })(),
    codecVideo: vStream?.codec_name || '',
    codecAudio: aStream?.codec_name || '',
    hasVideo: Boolean(vStream),
    hasAudio: Boolean(aStream),
  };
}

/**
 * 解析 FFmpeg blackdetect 输出。
 */
function parseBlackDetectLog(stderrText = '') {
  const segments = [];
  const re = /black_start:([\d.]+)\s+black_end:([\d.]+)\s+black_duration:([\d.]+)/g;
  let m;
  while ((m = re.exec(String(stderrText || ''))) !== null) {
    segments.push({
      startSec: Number(Number(m[1]).toFixed(3)),
      endSec: Number(Number(m[2]).toFixed(3)),
      durationSec: Number(Number(m[3]).toFixed(3)),
    });
  }
  return segments;
}

/**
 * 解析 FFmpeg silencedetect 输出。
 */
function parseSilenceDetectLog(stderrText = '') {
  const segments = [];
  const text = String(stderrText || '');
  const starts = [];
  const startRe = /silence_start:\s*([\d.]+)/g;
  const endRe = /silence_end:\s*([\d.]+)(?:\s*\|\s*silence_duration:\s*([\d.]+))?/g;
  let m;
  while ((m = startRe.exec(text)) !== null) {
    starts.push(Number(m[1]));
  }
  let idx = 0;
  while ((m = endRe.exec(text)) !== null) {
    const endSec = Number(Number(m[1]).toFixed(3));
    const dur = m[2] !== undefined ? Number(Number(m[2]).toFixed(3)) : 0;
    const startSec = idx < starts.length ? Number(starts[idx].toFixed(3)) : Number(Math.max(0, endSec - dur).toFixed(3));
    segments.push({
      startSec,
      endSec,
      durationSec: dur > 0 ? dur : Number(Math.max(0, endSec - startSec).toFixed(3)),
    });
    idx += 1;
  }
  return segments;
}

/**
 * 黑帧检测。
 */
async function detectBlackFrames(mediaPath, { ffmpegPath = '', minDurationSec = 0.25, pixTh = 0.1 } = {}) {
  if (!ffmpegPath || !fs.existsSync(mediaPath)) return { ok: false, segments: [], totalBlackSec: 0 };
  const res = await execFilePromise(ffmpegPath, [
    '-hide_banner',
    '-i', mediaPath,
    '-vf', `blackdetect=d=${Number(minDurationSec) || 0.25}:pix_th=${Number(pixTh) || 0.1}`,
    '-an',
    '-f', 'null',
    '-',
  ], { timeout: 60000 });
  const segments = parseBlackDetectLog(res.stderr);
  const totalBlackSec = Number(segments.reduce((acc, s) => acc + s.durationSec, 0).toFixed(3));
  return { ok: true, segments, totalBlackSec };
}

/**
 * 静音段检测。
 */
async function detectSilenceSegments(mediaPath, { ffmpegPath = '', noiseDb = '-38dB', minDurationSec = 1.2 } = {}) {
  if (!ffmpegPath || !fs.existsSync(mediaPath)) return { ok: false, segments: [], totalSilenceSec: 0 };
  const res = await execFilePromise(ffmpegPath, [
    '-hide_banner',
    '-i', mediaPath,
    '-af', `silencedetect=noise=${String(noiseDb || '-38dB')}:d=${Number(minDurationSec) || 1.2}`,
    '-vn',
    '-f', 'null',
    '-',
  ], { timeout: 60000 });
  const segments = parseSilenceDetectLog(res.stderr);
  const totalSilenceSec = Number(segments.reduce((acc, s) => acc + s.durationSec, 0).toFixed(3));
  return { ok: true, segments, totalSilenceSec };
}

/**
 * 从视频均匀抽取关键帧 PNG。
 */
async function extractKeyframes(mediaPath, {
  ffmpegPath = '',
  ffprobePath = '',
  outDir = '',
  count = 4,
  durationSec = 0,
} = {}) {
  if (!mediaPath || !fs.existsSync(mediaPath)) return { ok: false, frames: [], error: '媒体文件不存在' };
  if (/\.(png|jpe?g|webp)$/i.test(mediaPath)) {
    return { ok: true, frames: [{ timeSec: 0, path: mediaPath }], tempDir: '' };
  }
  if (!ffmpegPath) return { ok: false, frames: [], error: '缺少 FFmpeg' };

  const targetDir = outDir || fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-vlm-qa-'));
  fs.mkdirSync(targetDir, { recursive: true });
  let totalDur = Number(durationSec) || 0;
  if (totalDur <= 0) {
    const stats = await probeMediaStats(mediaPath, { ffprobePath, ffmpegPath });
    totalDur = stats.durationSec || 4;
  }
  const n = Math.max(1, Math.min(12, Math.floor(Number(count) || 4)));
  const frames = [];
  for (let i = 0; i < n; i++) {
    const ratio = n === 1 ? 0.5 : (i + 0.5) / n;
    const t = Number(Math.max(0, Math.min(Math.max(0, totalDur - 0.1), totalDur * ratio)).toFixed(3));
    const framePath = path.join(targetDir, `qa-frame-${String(i + 1).padStart(2, '0')}.png`);
    const res = await execFilePromise(ffmpegPath, [
      '-y',
      '-ss', t.toFixed(3),
      '-i', mediaPath,
      '-frames:v', '1',
      '-q:v', '2',
      framePath,
    ], { timeout: 20000 });
    if (res.ok && fs.existsSync(framePath) && fs.statSync(framePath).size > 0) {
      frames.push({ timeSec: t, path: framePath });
    }
  }
  return { ok: frames.length > 0, frames, tempDir: outDir ? '' : targetDir };
}

function clampScore(val, fallback = 80) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function extractJsonObject(rawText = '') {
  const text = String(rawText || '').trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced ? fenced[1].trim() : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * 调用 OpenAI 兼容多模态 VLM 进行五维质检打分。
 */
async function scoreWithVlm({
  frames = [],
  originalPrompt = '',
  brandColors = [],
  expectedText = '',
  baseUrl = '',
  apiKey = '',
  model = '',
  fetchImpl = globalThis.fetch,
  timeoutMs = 30000,
} = {}) {
  if (!baseUrl || !model || !Array.isArray(frames) || frames.length === 0 || typeof fetchImpl !== 'function') {
    return { ok: false, usedVlm: false, reason: '未配置 VLM 模型或无可用关键帧' };
  }
  const cleanBase = String(baseUrl).replace(/\/+$/, '');
  const endpoint = /\/chat\/completions$/i.test(cleanBase)
    ? cleanBase
    : (/\/v\d+(alpha\d*|beta\d*)?$/i.test(cleanBase) ? `${cleanBase}/chat/completions` : `${cleanBase}/v1/chat/completions`);

  const imageContents = [];
  for (const frame of frames.slice(0, 6)) {
    try {
      if (!frame?.path || !fs.existsSync(frame.path)) continue;
      const buf = fs.readFileSync(frame.path);
      const ext = path.extname(frame.path).toLowerCase();
      const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : (ext === '.webp' ? 'image/webp' : 'image/png');
      imageContents.push({
        type: 'image_url',
        image_url: { url: `data:${mime};base64,${buf.toString('base64')}` },
      });
    } catch {
      // 单帧读取失败不影响其他帧
    }
  }
  if (imageContents.length === 0) {
    return { ok: false, usedVlm: false, reason: '关键帧读取失败' };
  }

  const instruction = [
    '你是广告视频视觉质检总监。请基于提供的关键帧严格打分（0-100），仅返回 JSON 对象，字段如下：',
    '{',
    '  "visualConsistency": 0-100,',
    '  "textIntegrity": 0-100,',
    '  "composition": 0-100,',
    '  "avSync": 0-100,',
    '  "brandColorMatch": 0-100,',
    '  "issues": ["发现的具体问题"],',
    '  "retryAdvice": ["可执行重抽建议"],',
    '  "revisedPrompt": "改写后的提示词"',
    '}',
    originalPrompt ? `原始提示词：${originalPrompt}` : '',
    expectedText ? `期望出现的文字：${expectedText}` : '',
    Array.isArray(brandColors) && brandColors.length ? `品牌主色：${brandColors.join(', ')}` : '',
  ].filter(Boolean).join('\n');

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.1,
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: instruction }, ...imageContents],
          },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return { ok: false, usedVlm: false, reason: `VLM 请求失败（HTTP ${res.status}）` };
    }
    const json = await res.json();
    const content = json?.choices?.[0]?.message?.content || '';
    const parsed = extractJsonObject(content);
    if (!parsed) {
      return { ok: false, usedVlm: false, reason: 'VLM 未返回可解析的 JSON 质检结果' };
    }
    const scores = {
      visualConsistency: clampScore(parsed.visualConsistency, 80),
      textIntegrity: clampScore(parsed.textIntegrity, 85),
      composition: clampScore(parsed.composition, 80),
      avSync: clampScore(parsed.avSync, 85),
      brandColorMatch: clampScore(parsed.brandColorMatch, 80),
    };
    return {
      ok: true,
      usedVlm: true,
      model,
      scores,
      issues: Array.isArray(parsed.issues) ? parsed.issues.map(String).filter(Boolean) : [],
      retryAdvice: Array.isArray(parsed.retryAdvice) ? parsed.retryAdvice.map(String).filter(Boolean) : [],
      revisedPrompt: String(parsed.revisedPrompt || '').trim(),
    };
  } catch (err) {
    return { ok: false, usedVlm: false, reason: `VLM 调用异常：${err?.message || err}` };
  }
}

/**
 * 基于发现的问题构建改进后的重抽提示词。
 */
function buildRevisedPrompt(originalPrompt = '', { issues = [], brandColors = [], expectedText = '' } = {}) {
  const base = String(originalPrompt || '').trim();
  const additions = [];
  const joined = issues.join(' ');
  if (/黑帧|过暗|曝光不足|black/i.test(joined)) {
    additions.push('明亮清晰的主体布光，避免纯黑或欠曝画面，保持画面通透层次');
  }
  if (/乱码|错字|文字|text/i.test(joined) || expectedText) {
    additions.push(expectedText
      ? `准确清晰呈现文字「${expectedText}」，无乱码无水印无畸形字符`
      : '禁止出现任何乱码、错别字或无意义水印文字');
  }
  if (/构图|裁切|居中|压字|composition/i.test(joined)) {
    additions.push('三分法商业构图，主体完整居于视觉安全区，预留底部字幕空间');
  }
  if (/一致|漂移|consistency/i.test(joined)) {
    additions.push('严格保持产品外观、配色与参考图一致，细节稳定不变形');
  }
  if (/品牌色|色调|color/i.test(joined) || (Array.isArray(brandColors) && brandColors.length > 0)) {
    const colorText = Array.isArray(brandColors) && brandColors.length > 0 ? brandColors.join('、') : '';
    additions.push(colorText ? `统一采用品牌色板（${colorText}），光影色温协调` : '整体色调统一克制，贴合品牌调性');
  }
  if (additions.length === 0) {
    additions.push('提升主体清晰度与商业级光影质感，构图稳定干净');
  }
  return [base, ...additions].filter(Boolean).join('，');
}

function averageScore(scores = {}) {
  const vals = SCORE_DIMENSIONS.map((k) => Number(scores[k])).filter((n) => Number.isFinite(n));
  if (vals.length === 0) return 0;
  return Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
}

/**
 * 执行完整视觉质检闭环：技术探测 + 抽帧 + 可选 VLM 打分 + 阈值判定与重抽建议。
 */
async function runVisualQaCheck({
  mediaPath = '',
  ffmpegPath = '',
  ffprobePath = '',
  originalPrompt = '',
  expectedText = '',
  brandColors = [],
  passScore = DEFAULT_PASS_SCORE,
  frameCount = 4,
  outDir = '',
  vlmConfig = null,
  fetchImpl = globalThis.fetch,
  keepFrames = false,
} = {}) {
  const threshold = Math.max(1, Math.min(100, Number(passScore) || DEFAULT_PASS_SCORE));
  const stats = await probeMediaStats(mediaPath, { ffprobePath, ffmpegPath });
  if (!stats.exists) {
    return {
      ok: false,
      passed: false,
      score: 0,
      threshold,
      scores: { visualConsistency: 0, textIntegrity: 0, composition: 0, avSync: 0, brandColorMatch: 0 },
      issues: ['待质检媒体文件不存在'],
      retryAdvice: ['请先确认生成节点已产出有效的图片或视频文件'],
      revisedPrompt: buildRevisedPrompt(originalPrompt, { brandColors, expectedText }),
      usedVlm: false,
      stats,
    };
  }

  const isVideo = Boolean(stats.hasVideo && !/\.(png|jpe?g|webp)$/i.test(String(mediaPath)));
  const blackResult = isVideo && ffmpegPath
    ? await detectBlackFrames(mediaPath, { ffmpegPath })
    : { ok: false, segments: [], totalBlackSec: 0 };
  const silenceResult = isVideo && stats.hasAudio && ffmpegPath
    ? await detectSilenceSegments(mediaPath, { ffmpegPath })
    : { ok: false, segments: [], totalSilenceSec: 0 };
  const frameResult = await extractKeyframes(mediaPath, {
    ffmpegPath,
    ffprobePath,
    outDir,
    count: frameCount,
    durationSec: stats.durationSec,
  });

  const technicalIssues = [];
  const technicalAdvice = [];
  const baseScores = {
    visualConsistency: 82,
    textIntegrity: 86,
    composition: 82,
    avSync: 90,
    brandColorMatch: 80,
  };

  if (stats.sizeBytes < 512) {
    technicalIssues.push('媒体文件体积异常过小，可能为空文件或损坏');
    technicalAdvice.push('重新生成该镜头并检查上游接口响应');
    baseScores.visualConsistency = 20;
    baseScores.composition = 20;
  }
  if (blackResult.totalBlackSec >= 0.4) {
    technicalIssues.push(`检测到 ${blackResult.segments.length} 段黑帧（共 ${blackResult.totalBlackSec}s）`);
    technicalAdvice.push('检查镜头首尾曝光或重新抽卡生成明亮主体画面');
    const penalty = Math.min(55, Math.round(blackResult.totalBlackSec * 25));
    baseScores.visualConsistency = Math.max(15, baseScores.visualConsistency - penalty);
    baseScores.composition = Math.max(20, baseScores.composition - Math.round(penalty * 0.6));
  }
  if (stats.durationSec > 0 && silenceResult.totalSilenceSec >= Math.max(2.0, stats.durationSec * 0.55)) {
    technicalIssues.push(`检测到较长静音段（共 ${silenceResult.totalSilenceSec}s）`);
    technicalAdvice.push('检查配音轨是否生成成功，或适当补充 BGM/SFX 氛围声');
    baseScores.avSync = Math.max(30, baseScores.avSync - 30);
  }
  if (stats.avDiffSec > 0.6) {
    technicalIssues.push(`音画时长偏差过大（偏差 ${stats.avDiffSec}s）`);
    technicalAdvice.push('重新对齐配音时长与镜头时长后再合成');
    baseScores.avSync = Math.max(25, baseScores.avSync - Math.min(50, Math.round(stats.avDiffSec * 20)));
  }

  let usedVlm = false;
  let vlmModel = '';
  let finalScores = { ...baseScores };
  let vlmIssues = [];
  let vlmAdvice = [];
  let vlmRevisedPrompt = '';
  let vlmReason = '';

  if (vlmConfig && vlmConfig.baseUrl && vlmConfig.model && frameResult.frames.length > 0) {
    const vlmRes = await scoreWithVlm({
      frames: frameResult.frames,
      originalPrompt,
      brandColors,
      expectedText,
      baseUrl: vlmConfig.baseUrl,
      apiKey: vlmConfig.apiKey || '',
      model: vlmConfig.model,
      fetchImpl,
      timeoutMs: vlmConfig.timeoutMs || 30000,
    });
    if (vlmRes.ok && vlmRes.usedVlm) {
      usedVlm = true;
      vlmModel = vlmRes.model;
      finalScores = {
        visualConsistency: Math.min(vlmRes.scores.visualConsistency, baseScores.visualConsistency + 10),
        textIntegrity: vlmRes.scores.textIntegrity,
        composition: Math.min(vlmRes.scores.composition, baseScores.composition + 10),
        avSync: Math.min(vlmRes.scores.avSync, baseScores.avSync),
        brandColorMatch: vlmRes.scores.brandColorMatch,
      };
      vlmIssues = vlmRes.issues;
      vlmAdvice = vlmRes.retryAdvice;
      vlmRevisedPrompt = vlmRes.revisedPrompt;
    } else {
      vlmReason = vlmRes.reason || '';
    }
  }

  const score = averageScore(finalScores);
  const allIssues = [...new Set([...technicalIssues, ...vlmIssues])];
  const allAdvice = [...new Set([...technicalAdvice, ...vlmAdvice])];
  const passed = score >= threshold && stats.sizeBytes >= 512;

  if (!passed && allAdvice.length === 0) {
    allAdvice.push('建议提高画面主体清晰度与构图稳定性后重新抽取该镜头');
  }
  const revisedPrompt = !passed
    ? (vlmRevisedPrompt || buildRevisedPrompt(originalPrompt, { issues: allIssues, brandColors, expectedText }))
    : String(originalPrompt || '').trim();

  const tempDir = frameResult.tempDir;
  if (tempDir && !keepFrames) {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
  }

  return {
    ok: true,
    passed,
    score,
    threshold,
    scores: finalScores,
    issues: allIssues,
    retryAdvice: allAdvice,
    revisedPrompt,
    usedVlm,
    vlmModel,
    ...(vlmReason ? { vlmFallbackReason: vlmReason } : {}),
    checks: {
      blackFrames: blackResult,
      silence: silenceResult,
      avDiffSec: stats.avDiffSec || 0,
      frameCount: frameResult.frames.length,
    },
    frames: keepFrames ? frameResult.frames : [],
    stats,
  };
}

module.exports = {
  DEFAULT_PASS_SCORE,
  SCORE_DIMENSIONS,
  probeMediaStats,
  parseBlackDetectLog,
  parseSilenceDetectLog,
  detectBlackFrames,
  detectSilenceSegments,
  extractKeyframes,
  scoreWithVlm,
  buildRevisedPrompt,
  runVisualQaCheck,
};
