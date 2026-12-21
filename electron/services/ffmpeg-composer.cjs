'use strict';
/**
 * 本地 1080P 成片合成引擎（M3）：
 * 调用本机 FFmpeg 将逐镜视觉画面、配音音轨与对齐后的字幕合成为真正可播放的 1080P MP4，
 * 并同步导出精美排版的拍摄通告单 HTML（支持浏览器直接打印存 PDF）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const { normalizeShot } = require('../../shared/shot-normalizer.cjs');

const SUPPORTED_XFADE_TRANSITIONS = new Set([
  'fade', 'wipeleft', 'wiperight', 'wipeup', 'wipedown',
  'slideleft', 'slideright', 'slideup', 'slidedown',
  'circlecrop', 'rectcrop', 'dissolve', 'fadeblack', 'fadewhite', 'smoothleft', 'smoothright',
]);

function fileMetaSignature(filePath) {
  const clean = String(filePath || '').trim();
  if (!clean) return '';
  try {
    const stat = fs.statSync(clean);
    return `${path.resolve(clean)}:${stat.size}:${Math.floor(stat.mtimeMs)}`;
  } catch {
    return `${clean}:missing`;
  }
}

/**
 * 计算单镜分段内容指纹（SHA-256）：
 * 涵盖镜号、素材文件元数据、配音文件元数据、时长、分辨率、转场与字幕文本。
 */
function computeSegmentFingerprint({
  shotIndex = 0,
  shotNo = 1,
  visualPath = '',
  mediaKind = 'image',
  startOffsetSec = 0,
  noLoop = false,
  voicePath = '',
  keepNativeAudio = false,
  durationSec = 4,
  width = 1920,
  height = 1080,
  subtitleText = '',
  transition = '',
  transitionDurationSec = 0,
  audioMode = 'narration',
  perShotSubtitle = false,
} = {}) {
  const payload = {
    v: 1,
    shotIndex,
    shotNo,
    visual: fileMetaSignature(visualPath),
    mediaKind,
    startOffsetSec: Number(startOffsetSec) || 0,
    noLoop: Boolean(noLoop),
    voice: fileMetaSignature(voicePath),
    keepNativeAudio: Boolean(keepNativeAudio),
    durationSec: Number(Number(durationSec).toFixed(3)),
    width,
    height,
    subtitleText: perShotSubtitle ? String(subtitleText || '') : '',
    transition: String(transition || ''),
    transitionDurationSec: Number(transitionDurationSec) || 0,
    audioMode: String(audioMode || ''),
    perShotSubtitle: Boolean(perShotSubtitle),
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function loadSegmentCacheManifest(cacheDir) {
  const manifestPath = path.join(cacheDir, 'manifest.json');
  try {
    if (!fs.existsSync(manifestPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveSegmentCacheManifest(cacheDir, manifest) {
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    const manifestPath = path.join(cacheDir, 'manifest.json');
    const tmpPath = `${manifestPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2), 'utf8');
    try { fs.renameSync(tmpPath, manifestPath); } catch { fs.copyFileSync(tmpPath, manifestPath); try { fs.unlinkSync(tmpPath); } catch {} }
  } catch {
    // 缓存清单写入失败不阻断合片
  }
}

function createAbortError(message = '用户已取消成片合成任务。') {
  const err = new Error(message);
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  err.aborted = true;
  return err;
}

function isAbortError(err, signal = null) {
  return Boolean(
    signal?.aborted
    || err?.aborted
    || err?.name === 'AbortError'
    || err?.code === 'ABORT_ERR',
  );
}

/**
 * CV08：支持 width/height 或 aspectRatio 动态分辨率（9:16 竖屏输出 1080x1920，不加左右黑边）
 */
function resolveOutputDimensions({ width = 0, height = 0, aspectRatio = '', isVertical = false } = {}) {
  const even = (n) => Math.max(64, Math.round(Number(n) / 2) * 2);
  const wNum = Number(width);
  const hNum = Number(height);
  if (Number.isFinite(wNum) && wNum >= 64 && Number.isFinite(hNum) && hNum >= 64) {
    return { width: even(wNum), height: even(hNum) };
  }
  const raw = String(aspectRatio || '').trim().toLowerCase();
  const explicit = /^(\d{3,4})\s*[x×]\s*(\d{3,4})$/i.exec(raw);
  if (explicit) {
    return { width: even(explicit[1]), height: even(explicit[2]) };
  }
  if (raw === '1:1' || /1\s*[:：]\s*1/.test(raw) || raw === 'square' || raw.includes('方')) {
    return { width: 1080, height: 1080 };
  }
  if (raw === '4:5' || /4\s*[:：]\s*5/.test(raw)) {
    return { width: 1080, height: 1350 };
  }
  if (raw === '9:16' || /9\s*[:：]\s*16/.test(raw) || raw.includes('竖') || (!raw && isVertical)) {
    return { width: 1080, height: 1920 };
  }
  if (raw === '3:4' || /3\s*[:：]\s*4/.test(raw)) {
    return { width: 1080, height: 1440 };
  }
  if (raw === '4:3' || /4\s*[:：]\s*3/.test(raw)) {
    return { width: 1440, height: 1080 };
  }
  return { width: 1920, height: 1080 };
}

function normalizeVideoClips(videoClips = []) {
  if (!Array.isArray(videoClips)) return [];
  const list = [];
  videoClips.forEach((clip, idx) => {
    if (!clip) return;
    const p = typeof clip === 'string'
      ? clip.trim()
      : String(clip.path || clip.filePath || clip.videoPath || '').trim();
    if (!p) return;
    try {
      if (!fs.existsSync(p) || fs.statSync(p).size <= 0) return;
    } catch {
      return;
    }
    const obj = typeof clip === 'object' ? clip : {};
    list.push({
      ...obj,
      path: p,
      mediaKind: 'video',
      shotIndex: Number.isInteger(obj.shotIndex) ? obj.shotIndex : idx,
      shotNo: obj.shotNo || idx + 1,
    });
  });
  return list;
}

function killChildProcess(child) {
  if (!child || child.killed) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    } catch {}
  }
  try {
    child.kill('SIGKILL');
  } catch {
    try { child.kill(); } catch {}
  }
}

function runFfmpeg(ffmpegPath, args, cwd, abortSignal = null, options = {}) {
  if (abortSignal?.aborted) {
    return Promise.reject(createAbortError());
  }
  const idleTimeoutMs = Math.max(15000, Number(options?.idleTimeoutMs) || 120000);
  const spawnImpl = typeof options?.spawnImpl === 'function' ? options.spawnImpl : spawn;
  return new Promise((resolve, reject) => {
    let settled = false;
    let stderrTail = '';
    const MAX_STDERR_CHARS = 16384;
    let idleTimer = null;

    const child = spawnImpl(ffmpegPath, args, {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const cleanup = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (abortSignal) {
        try { abortSignal.removeEventListener('abort', onAbort); } catch {}
      }
    };

    const resetIdleTimer = () => {
      if (settled) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        killChildProcess(child);
        reject(new Error(`FFmpeg 持续无进度输出超时（空闲 >${Math.round(idleTimeoutMs / 1000)} 秒）：${stderrTail.slice(-400)}`));
      }, idleTimeoutMs);
    };
    resetIdleTimer();

    const onAbort = () => {
      killChildProcess(child);
      if (settled) return;
      settled = true;
      cleanup();
      reject(createAbortError());
    };

    if (abortSignal) {
      if (abortSignal.aborted) {
        onAbort();
        return;
      }
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout?.on('data', () => {
      resetIdleTimer();
    });

    child.stderr?.on('data', (chunk) => {
      resetIdleTimer();
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk || '');
      if (text) {
        stderrTail += text;
        if (stderrTail.length > MAX_STDERR_CHARS) {
          stderrTail = stderrTail.slice(-MAX_STDERR_CHARS);
        }
      }
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (abortSignal?.aborted) {
        reject(createAbortError());
      } else {
        reject(new Error(`FFmpeg 执行出错：${(stderrTail || err?.message || '').slice(-400)}`));
      }
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (abortSignal?.aborted) {
        reject(createAbortError());
      } else if (code !== 0) {
        reject(new Error(`FFmpeg 执行出错（exit ${code}）：${stderrTail.slice(-400)}`));
      } else {
        resolve();
      }
    });
  });
}

function formatSrtTime(sec) {
  const totalMs = Math.max(0, Math.round((Number(sec) || 0) * 1000));
  const hh = String(Math.floor(totalMs / 3600000)).padStart(2, '0');
  const mm = String(Math.floor((totalMs % 3600000) / 60000)).padStart(2, '0');
  const ss = String(Math.floor((totalMs % 60000) / 1000)).padStart(2, '0');
  const ms = String(totalMs % 1000).padStart(3, '0');
  return `${hh}:${mm}:${ss},${ms}`;
}

function formatVttTime(sec) {
  return formatSrtTime(sec).replace(',', '.');
}

function wrapSubtitleText(text, maxChars = 18) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  const cjkCount = (raw.match(/[\u4e00-\u9fff]/g) || []).length;
  const latinCount = (raw.match(/[A-Za-z]/g) || []).length;
  const isLatin = /\s/.test(raw) && latinCount > 0 && (cjkCount === 0 || latinCount > cjkCount * 2);
  const limit = Math.max(8, Number(maxChars) || (isLatin ? 40 : 18));
  if (isLatin) {
    const words = raw.split(' ');
    const lines = [];
    let cur = '';
    for (const word of words) {
      if (!cur) cur = word;
      else if ((cur + ' ' + word).length <= limit) cur += ` ${word}`;
      else { lines.push(cur); cur = word; }
    }
    if (cur) lines.push(cur);
    return lines.join('\n');
  }
  // 中英混排保护连续型号/英文词组/数字（如 N1 Pro、1699、4.2）不被强行拆断，同时不让标点落到行首
  const closingPunct = /^[。，、；：！？）》」』…,.!?;:)\]]$/;
  const tokens = raw.match(/[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*(?:\s+[A-Za-z][A-Za-z0-9]*)?|\s+|./g) || [raw];
  const lines = [];
  let cur = '';
  for (const tok of tokens) {
    if (/^\s+$/.test(tok)) {
      if (cur && !cur.endsWith(' ')) cur += ' ';
      continue;
    }
    if (closingPunct.test(tok)) {
      cur += tok;
      continue;
    }
    const candidate = cur + tok;
    if (!cur || candidate.length <= limit) {
      cur = candidate;
    } else {
      // 优先在当前行最后一个标点（或空格）处换行，避免把词组拆碎（例如“不见不散”被拆成“不 / 见不散”）
      let breakAt = -1;
      for (const mark of ['，', '。', '！', '？', '；', '：', '、', ',', '.', '!', '?', ';', ' ']) {
        const idx = cur.lastIndexOf(mark);
        if (idx > breakAt) breakAt = idx;
      }
      const rest = breakAt >= Math.floor(limit * 0.4) ? cur.slice(breakAt + 1).trim() : '';
      if (rest && rest.length + tok.length <= limit) {
        lines.push(cur.slice(0, breakAt + 1).trim());
        cur = rest + tok;
      } else {
        lines.push(cur.trim());
        cur = tok.trimStart();
      }
    }
  }
  if (cur.trim()) lines.push(cur.trim());
  return lines.join('\n');
}

/**
 * 统一单镜时长对齐：
 * 旁白模式下只要该镜有真实配音，就贴合实际语音时长（允许 0.35–0.55s 自然换气停顿），
 * 既不截断长台词，也不因规划 durationSec 虚高把镜尾拖出数秒死静音。
 * 标记 durationMode: 'voice_aligned' 的镜头（如零密钥离线沙盒样片）不设固定秒数：
 * 有真实配音时始终取「配音实际时长 + 0.35s 换气停顿」，与其他机器的语音快慢无关。
 */
function resolveAlignedShotDuration(shot, voiceTrack = null, { audioMode = 'narration', maxTailSilenceSec = 0.55 } = {}) {
  const plannedDur = Number(shot?.durationSec) || 0;
  const voiceAligned = String(shot?.durationMode || '').trim() === 'voice_aligned';
  const hasRealVoice = audioMode === 'narration'
    && voiceTrack
    && voiceTrack.engineUsed !== 'silent'
    && Number(voiceTrack.durationSec) > 0;
  if (hasRealVoice) {
    const voiceDur = Number(voiceTrack.durationSec);
    const minDur = voiceDur + 0.35;
    if (voiceAligned) return Number(minDur.toFixed(2));
    const maxDur = voiceDur + Math.max(0.35, Number(maxTailSilenceSec) || 0.55);
    const aligned = plannedDur > 0
      ? Math.max(minDur, Math.min(plannedDur, maxDur))
      : minDur;
    return Number(aligned.toFixed(2));
  }
  return Number(Math.max(1.5, plannedDur || 4).toFixed(2));
}

function buildAlignedSubtitles(shots, voiceTracks, endingLine = '', totalDurationSec = 0) {
  const vtt = ['WEBVTT', ''];
  const srt = [];
  let cursor = 0;
  let idx = 1;
  let lastCueTimeLineIdx = -1;
  let lastCueStart = 0;
  let lastCueText = '';

  shots.forEach((rawShot, i) => {
    const shot = normalizeShot(rawShot, i, shots.length);
    const track = voiceTracks[i];
    const explicitSegDur = Number(rawShot?.actualSegDurationSec);
    let dur = (Number.isFinite(explicitSegDur) && explicitSegDur > 0.1)
      ? explicitSegDur
      : resolveAlignedShotDuration(shot, track, { audioMode: 'narration' });
    if (totalDurationSec > 0) {
      dur = Math.min(dur, Math.max(0, totalDurationSec - cursor));
    }
    if (dur <= 0.08) return;
    const text = wrapSubtitleText(String(shot?.subtitle || shot?.narration || track?.text || '')
      .replace(/\\n/g, '\n')
      .replace(/\r\n/g, '\n')
      .trim());
    if (text) {
      vtt.push(String(idx));
      lastCueTimeLineIdx = vtt.length;
      lastCueStart = cursor;
      lastCueText = text;
      vtt.push(`${formatVttTime(cursor)} --> ${formatVttTime(cursor + dur)}`);
      vtt.push(text);
      vtt.push('');

      srt.push(String(idx));
      srt.push(`${formatSrtTime(cursor)} --> ${formatSrtTime(cursor + dur)}`);
      srt.push(text);
      srt.push('');
      idx++;
    }
    cursor += dur;
  });

  // srt 与 vtt 都不重叠：vtt 的收尾号召只在末镜留出位置时从末镜尾部切出，切不出或重复就不加（srt 与硬烧画面完全不受影响）
  const endingText = endingLine && String(endingLine).trim() ? wrapSubtitleText(String(endingLine).trim()) : '';
  if (endingText && lastCueTimeLineIdx >= 0 && endingText.replace(/\s+/g, '') !== lastCueText.replace(/\s+/g, '')) {
    const splitAt = Math.max(lastCueStart, cursor - 2.5);
    if (splitAt - lastCueStart >= 0.3 && cursor - splitAt >= 0.3) {
      vtt[lastCueTimeLineIdx] = `${formatVttTime(lastCueStart)} --> ${formatVttTime(splitAt)}`;
      vtt.push(String(idx));
      vtt.push(`${formatVttTime(splitAt)} --> ${formatVttTime(cursor)}`);
      vtt.push(endingText);
      vtt.push('');
    }
  }

  return { vttText: vtt.join('\n'), srtText: srt.join('\n'), totalDurationSec: Number(cursor.toFixed(2)) };
}

function buildCallSheetHtml({ projectTitle, shots, visualFrames, totalDurationSec, mp4FileName }) {
  const rows = shots.map((rawShot, i) => {
    const s = normalizeShot(rawShot, i, shots.length);
    const vf = visualFrames[i];
    const thumbTag = vf && vf.mediaKind === 'image' && fs.existsSync(vf.path)
      ? `<img src="file:///${vf.path.replace(/\\/g, '/')}" alt="镜 ${s.shotNo || i + 1}">`
      : `<span>${vf?.source === 'local_asset' ? '本地视频片段' : (vf?.source === 'code_motion' ? '代码动效实录' : '分镜画面')}</span>`;
    return `<tr>
      <td><b>#${s.shotNo || i + 1}</b><br><small>${s.shotType || ''} · ${s.durationSec || 5}s</small></td>
      <td class="thumb">${thumbTag}</td>
      <td>${s.camera || '稳镜'}</td>
      <td>${s.visualPrompt || ''}</td>
      <td>${s.narration || '（无台词）'}</td>
    </tr>`;
  }).join('\n');

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
  <title>拍摄与合成通告单 · ${projectTitle || '造物 ZaoWu'}</title>
  <style>
    body { font-family: "PingFang SC", "Microsoft YaHei", sans-serif; color: #1D1D1F; padding: 32px 40px; max-width: 1080px; margin: 0 auto; }
    h1 { font-size: 24px; margin: 0 0 8px; }
    .meta { color: #6E6E73; font-size: 13px; margin-bottom: 22px; display: flex; justify-content: space-between; border-bottom: 2px solid #1D1D1F; padding-bottom: 12px; }
    table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    th, td { border: 1px solid #D1D5DB; padding: 10px 12px; text-align: left; vertical-align: top; }
    th { background: #F5F5F7; font-weight: 600; }
    td.thumb { width: 160px; }
    td.thumb img { width: 150px; border-radius: 6px; display: block; }
    @media print { body { padding: 12px; } .no-print { display: none; } }
  </style></head><body>
  <h1>拍摄与后期交付通告单 · ${projectTitle || '造物工程'}</h1>
  <div class="meta">
    <span>镜头总数：${shots.length} 镜 · 总时长：${totalDurationSec} 秒 · 成片文件：${mp4FileName}</span>
    <button class="no-print" onclick="window.print()">打印 / 存为 PDF</button>
  </div>
  <table>
    <thead><tr><th>镜号/时长</th><th>参考画面</th><th>运镜</th><th>画面内容与提示词</th><th>旁白 / 台词</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  </body></html>`;
}

function resolveFfprobePath(ffmpegPath = '', explicitFfprobePath = '') {
  if (explicitFfprobePath && fs.existsSync(explicitFfprobePath)) return explicitFfprobePath;
  if (!ffmpegPath) return '';
  const dir = path.dirname(ffmpegPath);
  const exe = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';
  const candidate = path.join(dir, exe);
  return fs.existsSync(candidate) ? candidate : '';
}

function probeHasAudioStream(ffprobePath, filePath) {
  if (!ffprobePath || !filePath || !fs.existsSync(filePath)) return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile(
      ffprobePath,
      ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', filePath],
      { windowsHide: true, timeout: 8000 },
      (err, stdout) => {
        if (err) {
          resolve(false);
          return;
        }
        resolve(Boolean(String(stdout || '').trim()));
      },
    );
  });
}

function probeDurationSec(ffprobePath, filePath) {
  if (!ffprobePath || !filePath || !fs.existsSync(filePath)) return Promise.resolve(0);
  return new Promise((resolve) => {
    execFile(
      ffprobePath,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', filePath],
      { windowsHide: true, timeout: 8000 },
      (err, stdout) => {
        if (err) {
          resolve(0);
          return;
        }
        const value = Number(String(stdout || '').trim());
        resolve(Number.isFinite(value) && value > 0 ? value : 0);
      },
    );
  });
}

function resolveAudioMode({ audioMode = '', voiceTracks = [], bgmPath = '', addTechBgm = false, hasNativeAudio = false } = {}) {
  const clean = String(audioMode || '').trim().toLowerCase();
  if (clean === 'tts_override') return 'narration';
  if (clean === 'keep_native' || clean === 'mix_native_bgm') return 'video_native';
  if (clean === 'bgm_only' || clean === 'video_native' || clean === 'narration') {
    return clean;
  }
  const hasRealVoice = Array.isArray(voiceTracks) && voiceTracks.some((v) => (
    v && v.audioPath && fs.existsSync(v.audioPath) && v.engineUsed !== 'silent'
  ));
  if (hasRealVoice) return 'narration';
  if (bgmPath && fs.existsSync(bgmPath)) return 'bgm_only';
  if (addTechBgm) return 'bgm_only';
  if (hasNativeAudio) return 'video_native';
  return 'bgm_only';
}

async function composeFilm({
  ffmpegPath,
  ffprobePath = '',
  projectTitle = '造物成片',
  shots = [],
  visualFrames = [],
  videoClips = [],
  voiceTracks = [],
  endingLine = '',
  outDir,
  isVertical = false,
  aspectRatio = '',
  width: explicitWidth = 0,
  height: explicitHeight = 0,
  burnSubtitles,
  addTechBgm = false,
  audioMode = '',
  bgmPath = '',
  bgmVolume = null,
  sfxTracks = [],
  ducking = true,
  transition = '',
  transitionDurationSec = 0.4,
  enableSegmentCache = true,
  segmentCacheDir = '',
  outputFileName = 'video-1080p.mp4',
  onProgress = null,
  abortSignal = null,
  signal = null,
}) {
  const effSignal = abortSignal || signal || null;
  if (effSignal?.aborted) throw createAbortError();
  if (!ffmpegPath) throw new Error('未检测到本机 FFmpeg，无法合成 MP4 成片。');
  if (!Array.isArray(shots) || shots.length === 0) throw new Error('没有可用的分镜列表，无法合成。');

  const emitProgress = (stage, progressText, progressPercent) => {
    if (typeof onProgress !== 'function') return;
    try { onProgress({ stage, progressText, progressPercent }); } catch {}
  };

  fs.mkdirSync(outDir, { recursive: true });
  emitProgress('prepare', '准备分镜与视听素材…', 15);
  const { width, height } = resolveOutputDimensions({
    width: explicitWidth,
    height: explicitHeight,
    aspectRatio,
    isVertical,
  });
  const resolvedFfprobe = resolveFfprobePath(ffmpegPath, ffprobePath);
  const cleanBgmPath = String(bgmPath || '').trim();
  const hasExternalBgm = Boolean(cleanBgmPath && fs.existsSync(cleanBgmPath) && fs.statSync(cleanBgmPath).size > 0);

  // U301：标准化上游视频片段数组，优先按镜号/下标匹配视频片段拼接，无则沿用静态图合成
  const validVideoClips = normalizeVideoClips(videoClips);
  const clipByIndex = new Map();
  const clipByShotNo = new Map();
  validVideoClips.forEach((clip, idx) => {
    clipByIndex.set(Number.isInteger(clip.shotIndex) ? clip.shotIndex : idx, clip);
    if (clip.shotNo !== undefined && clip.shotNo !== null) {
      clipByShotNo.set(String(clip.shotNo), clip);
    }
  });

  const framePlans = [];
  let hasAnyNativeAudio = false;
  for (let i = 0; i < shots.length; i++) {
    const shot = normalizeShot(shots[i], i, shots.length);
    const matchedClip = clipByIndex.get(i)
      || clipByShotNo.get(String(shot?.shotNo || i + 1))
      || validVideoClips[i]
      || null;
    const frame = matchedClip || visualFrames[i];
    const hasVisualFile = Boolean(frame && frame.path && fs.existsSync(frame.path) && fs.statSync(frame.path).size > 0);
    let nativeAudio = false;
    if (hasVisualFile && frame.mediaKind === 'video') {
      nativeAudio = await probeHasAudioStream(resolvedFfprobe, frame.path);
      if (nativeAudio) hasAnyNativeAudio = true;
    }
    framePlans.push({ shot, matchedClip, frame, hasVisualFile, nativeAudio });
  }

  const effectiveAudioMode = resolveAudioMode({
    audioMode,
    voiceTracks,
    bgmPath: cleanBgmPath,
    addTechBgm,
    hasNativeAudio: hasAnyNativeAudio,
  });

  const segPaths = [];
  const alignedShots = [];
  const effectiveFrames = [];
  let usedVideoClipsCount = 0;

  // 安全提速快车道：静态分镜图 + 真实逐镜配音 + 无 BGM + 烧录字幕时，
  // 每镜在分段编码时直接烧录本段字幕（每段独立 SRT，从 0 起算），concat 后视频流直接复制，
  // 省掉对全片 1080P 的第二遍 libx264 重编码。不满足条件时完整保留原有两遍流程。
  const SUB_FORCE_STYLE = "force_style='FontName=Microsoft YaHei,FontSize=20,PrimaryColour=&H00FFFFFF,OutlineColour=&H00111111,Outline=1.5,MarginV=34'";
  const wantsNativeBgmMix = String(audioMode || '').trim().toLowerCase() === 'mix_native_bgm';
  const willApplyBgm = wantsNativeBgmMix
    || hasExternalBgm
    || (effectiveAudioMode === 'bgm_only' && Boolean(addTechBgm || hasExternalBgm))
    || Boolean(addTechBgm);
  const effectiveBurnSub = burnSubtitles === undefined
    ? (effectiveAudioMode === 'narration')
    : Boolean(burnSubtitles);
  const shotSubtitleTexts = framePlans.map(({ shot }, i) => wrapSubtitleText(String(shot?.subtitle || shot?.narration || voiceTracks[i]?.text || '')
    .replace(/\\n/g, '\n')
    .replace(/\r\n/g, '\n')
    .trim()));
  const perShotSubtitlePlan = Boolean(
    effectiveBurnSub
    && effectiveAudioMode === 'narration'
    && !willApplyBgm
    && framePlans.length > 0
    && framePlans.every((p) => !p.matchedClip && p.hasVisualFile && p.frame?.mediaKind !== 'video')
    && framePlans.every((_, i) => Boolean(voiceTracks[i]?.audioPath && fs.existsSync(voiceTracks[i].audioPath) && voiceTracks[i]?.engineUsed !== 'silent'))
    && shotSubtitleTexts.every(Boolean)
  );
  const segSubPaths = [];
  const composeT0 = Date.now();
  const segPerf = [];
  const cacheDir = segmentCacheDir ? path.resolve(segmentCacheDir) : path.join(outDir, '.segment-cache');
  const cacheManifest = enableSegmentCache ? loadSegmentCacheManifest(cacheDir) : {};
  let cacheHitCount = 0;
  let cacheMissCount = 0;
  const effTransition = SUPPORTED_XFADE_TRANSITIONS.has(String(transition || '').trim().toLowerCase())
    ? String(transition).trim().toLowerCase()
    : '';
  const effTransitionDur = Math.max(0.1, Math.min(2.0, Number(transitionDurationSec) || 0.4));
  // 分段编码相互独立：并发池压制（编码参数/滤镜/字幕完全不变，仅并发调度；ZAOWU_COMPOSE_CONCURRENCY 可覆盖，默认 2）
  // 2026-12-18 同素材本地实测：单路并发 2 与 3 基本持平（15.36s vs 15.47s）；双路并发 2 对比 3 墙钟中位 32.3s vs 41.1s（-21%）；并发 2 对 3 成片 SSIM 0.997158 / PSNR 49.721 dB，音频解码 PCM MD5 一致。
  const encodeConcurrency = Math.max(1, Math.min(Number(process.env.ZAOWU_COMPOSE_CONCURRENCY) || 2, framePlans.length));
  // 分段编码线程预算（仅并发调度约束，不改 preset/crf/滤镜/时长）：
  // 默认 2 线程/段（8 逻辑核）。固定并发 2 下双路编码对照：单段 2 线程（t2）对默认自动 6 线程（t6），合并 8 个实例墙钟中位 48,110→41,509ms（-13.7%），t2 对 t6 参考 SSIM 0.997158 / PSNR 49.721 dB、音频解码 PCM MD5 一致；
  // 2026-12-18 隔离便携解压版完整冷启 E2E（固定并发 2）：单路冷启 t2 3/3 ≤45s（42.1–44.4s），t6 仅 1/3 过。
  // ZAOWU_COMPOSE_THREADS 可显式覆盖（>0 生效，上限 16）；未设或为 0 时默认 2 线程/段。
  const envThreads = Math.floor(Number(process.env.ZAOWU_COMPOSE_THREADS) || 0);
  const encodeThreads = envThreads > 0 ? Math.min(16, envThreads) : 2;
  const segTasks = [];
  for (let i = 0; i < framePlans.length; i++) {
    if (effSignal?.aborted) throw createAbortError();
    const { shot, matchedClip, frame, hasVisualFile, nativeAudio } = framePlans[i];
    if (matchedClip) usedVideoClipsCount++;
    effectiveFrames.push(frame);

    const audio = effectiveAudioMode === 'narration' ? voiceTracks[i] : null;
    const dur = resolveAlignedShotDuration(shot, audio, { audioMode: effectiveAudioMode });
    const alignedShot = { ...shot, durationSec: dur };
    alignedShots.push(alignedShot);

    const segPath = path.join(outDir, `seg-${String(i + 1).padStart(2, '0')}.mp4`);
    const hasVoiceFile = Boolean(effectiveAudioMode === 'narration' && audio && audio.audioPath && fs.existsSync(audio.audioPath));
    const keepNativeAudio = effectiveAudioMode === 'video_native' && nativeAudio;
    const fingerprint = computeSegmentFingerprint({
      shotIndex: i,
      shotNo: shot?.shotNo || i + 1,
      visualPath: hasVisualFile ? frame.path : '',
      mediaKind: frame?.mediaKind || 'image',
      startOffsetSec: frame?.startOffsetSec || 0,
      noLoop: Boolean(frame?.noLoop),
      voicePath: hasVoiceFile ? audio.audioPath : '',
      keepNativeAudio,
      durationSec: dur,
      width,
      height,
      subtitleText: shotSubtitleTexts[i] || '',
      transition: effTransition,
      transitionDurationSec: effTransitionDur,
      audioMode: effectiveAudioMode,
      perShotSubtitle: perShotSubtitlePlan,
    });
    const cachedSegPath = path.join(cacheDir, `${fingerprint}.mp4`);
    const cacheEntry = enableSegmentCache ? cacheManifest[fingerprint] : null;
    const isCacheHit = Boolean(
      enableSegmentCache
      && cacheEntry
      && fs.existsSync(cachedSegPath)
      && fs.statSync(cachedSegPath).size > 512,
    );
    if (isCacheHit) {
      if (path.resolve(cachedSegPath) !== path.resolve(segPath)) {
        fs.copyFileSync(cachedSegPath, segPath);
      }
      const cachedDur = Number(cacheEntry.durationSec) || 0;
      if (cachedDur > 0.1) {
        alignedShot.actualSegDurationSec = Number(cachedDur.toFixed(3));
        alignedShot.durationSec = Number(cachedDur.toFixed(2));
      }
      cacheHitCount += 1;
      segPerf[i] = { index: i + 1, elapsedMs: 0, cacheHit: true, fingerprint };
      segPaths.push(segPath);
      continue;
    }
    cacheMissCount += 1;

    const args = ['-y'];
    if (hasVisualFile && frame.mediaKind === 'video') {
      if (Number(frame.startOffsetSec) > 0) {
        args.push('-ss', Number(frame.startOffsetSec).toFixed(2));
      }
      if (frame.noLoop) {
        args.push('-i', frame.path);
      } else {
        args.push('-stream_loop', '-1', '-i', frame.path);
      }
    } else if (hasVisualFile) {
      args.push('-loop', '1', '-i', frame.path);
    } else {
      args.push('-f', 'lavfi', '-i', `color=c=#1C2331:s=${width}x${height}:r=25`);
    }

    if (hasVoiceFile) {
      args.push('-i', audio.audioPath);
    } else if (!keepNativeAudio) {
      args.push('-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo');
    }

    const totalFrames = Math.max(25, Math.round(dur * 25));
    const segTargetDur = perShotSubtitlePlan ? totalFrames / 25 : dur;
    // CV08：视频片段铺满裁切，静态图按动态分辨率缩放，9:16 竖屏输出 1080x1920 不加左右黑边。
    // 安全快车道微运镜（去静态 PPT 感）：每镜 1.00→1.04 平滑推近；以画面底部为锚点，
    // 页脚与底部烧录字幕区固定不动，前景只会略向上移，不会进入 y≥802 的字幕安全带。
    let videoFilter;
    if (frame?.mediaKind === 'video') {
      videoFilter = `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1,fps=25,tpad=stop_mode=clone:stop_duration=30,format=yuv420p`;
    } else if (perShotSubtitlePlan) {
      const kbDenom = Math.max(1, totalFrames - 1);
      const kbZoom = `1+0.04*on/${kbDenom}`;
      videoFilter = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,zoompan=z='${kbZoom}':x='iw/2-(iw/zoom/2)':y='ih-(ih/zoom)':d=${totalFrames}:s=${width}x${height}:fps=25,format=yuv420p`;
    } else {
      videoFilter = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,zoompan=z='min(zoom+0.0006,1.08)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${totalFrames}:s=${width}x${height}:fps=25,format=yuv420p`;
    }
    if (perShotSubtitlePlan) {
      const segSrtName = `seg-${String(i + 1).padStart(2, '0')}.zh.srt`;
      const segSrtPath = path.join(outDir, segSrtName);
      fs.writeFileSync(
        segSrtPath,
        `1\n${formatSrtTime(0)} --> ${formatSrtTime(segTargetDur)}\n${shotSubtitleTexts[i]}\n`,
        'utf8',
      );
      segSubPaths.push(segSrtPath);
      videoFilter = `${videoFilter},subtitles=${segSrtName}:${SUB_FORCE_STYLE}`;
    }

    args.push(
      '-t', perShotSubtitlePlan ? segTargetDur.toFixed(3) : dur.toFixed(2),
      '-map', '0:v:0',
      '-map', keepNativeAudio ? '0:a:0' : '1:a:0',
      '-vf', videoFilter,
      '-af', `aresample=44100,aformat=channel_layouts=stereo,apad,afade=t=in:ss=0:d=0.04,afade=t=out:st=${Math.max(0.2, segTargetDur - 0.1).toFixed(2)}:d=0.08`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-maxrate', '10M', '-bufsize', '20M', '-pix_fmt', 'yuv420p',
      ...(encodeThreads > 0 ? ['-threads', String(encodeThreads)] : []),
      '-c:a', 'aac', '-b:a', '128k',
      '-shortest',
      segPath,
    );

    segPaths.push(segPath);
    segTasks.push({ i, segPath, args, fingerprint, cachedSegPath });
  }
  let segNext = 0;
  let segDone = cacheHitCount;
  const runSegWorker = async () => {
    while (true) {
      if (effSignal?.aborted) throw createAbortError();
      const taskIdx = segNext;
      segNext += 1;
      if (taskIdx >= segTasks.length) return;
      const task = segTasks[taskIdx];
      const tSeg = Date.now();
      await runFfmpeg(ffmpegPath, task.args, outDir, effSignal);
      const probedSegDur = await probeDurationSec(resolvedFfprobe, task.segPath);
      if (probedSegDur > 0.1) {
        const alignedShot = alignedShots[task.i];
        alignedShot.actualSegDurationSec = Number(probedSegDur.toFixed(3));
        alignedShot.durationSec = Number(probedSegDur.toFixed(2));
      }
      if (enableSegmentCache && task.fingerprint && task.cachedSegPath) {
        try {
          fs.mkdirSync(cacheDir, { recursive: true });
          fs.copyFileSync(task.segPath, task.cachedSegPath);
          cacheManifest[task.fingerprint] = {
            durationSec: probedSegDur > 0.1 ? Number(probedSegDur.toFixed(3)) : alignedShots[task.i].durationSec,
            updatedAt: new Date().toISOString(),
          };
        } catch {}
      }
      segPerf[task.i] = { index: task.i + 1, elapsedMs: Date.now() - tSeg, cacheHit: false, fingerprint: task.fingerprint };
      segDone += 1;
      const segPct = Math.min(72, 35 + Math.round((segDone / framePlans.length) * 37));
      emitProgress('segment_encode', `已压制分镜片段 ${segDone} / ${framePlans.length}`, segPct);
    }
  };
  if (segTasks.length > 0) {
    const segSettled = await Promise.allSettled(Array.from({ length: Math.min(encodeConcurrency, segTasks.length) }, () => runSegWorker()));
    const segErr = segSettled.find((s) => s.status === 'rejected');
    if (segErr) throw segErr.reason;
  }
  if (enableSegmentCache && cacheMissCount > 0) {
    saveSegmentCacheManifest(cacheDir, cacheManifest);
  }
  const segmentsTotalMs = Date.now() - composeT0;
  if (effSignal?.aborted) throw createAbortError();

  // 2. 拼接所有片段为总视频（支持可选 xfade 转场；默认或回退使用秒级 concat -c copy）
  emitProgress('ffmpeg_merge', '正在 FFmpeg 混流封装 1080P 成片…', 80);
  const rawMerged = path.join(outDir, 'merged-raw.mp4');
  let usedTransition = 'cut';
  if (effTransition && segPaths.length >= 2) {
    try {
      const segDurs = alignedShots.map((s) => Math.max(0.6, Number(s.actualSegDurationSec || s.durationSec) || 2));
      const minDur = Math.min(...segDurs);
      const tDur = Math.max(0.1, Math.min(effTransitionDur, minDur * 0.4));
      const xInputs = [];
      for (const p of segPaths) {
        xInputs.push('-i', path.basename(p));
      }
      const filterParts = [];
      let prevV = '0:v';
      let prevA = '0:a';
      let offset = segDurs[0] - tDur;
      for (let k = 1; k < segPaths.length; k++) {
        const outV = k === segPaths.length - 1 ? 'vout' : `v${k}`;
        const outA = k === segPaths.length - 1 ? 'aout' : `a${k}`;
        filterParts.push(`[${prevV}][${k}:v]xfade=transition=${effTransition}:duration=${tDur.toFixed(2)}:offset=${Math.max(0, offset).toFixed(2)}[${outV}]`);
        filterParts.push(`[${prevA}][${k}:a]acrossfade=d=${tDur.toFixed(2)}[${outA}]`);
        prevV = outV;
        prevA = outA;
        offset += segDurs[k] - tDur;
      }
      await runFfmpeg(
        ffmpegPath,
        [
          '-y',
          ...xInputs,
          '-filter_complex', filterParts.join(';'),
          '-map', '[vout]',
          '-map', '[aout]',
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
          '-c:a', 'aac', '-b:a', '128k',
          '-movflags', '+faststart',
          'merged-raw.mp4',
        ],
        outDir,
        effSignal,
      );
      usedTransition = effTransition;
    } catch (err) {
      if (isAbortError(err, effSignal)) throw createAbortError();
      usedTransition = 'cut';
    }
  }
  if (usedTransition === 'cut') {
    const concatFile = path.join(outDir, 'concat.txt');
    fs.writeFileSync(
      concatFile,
      segPaths.map((p) => `file '${path.basename(p).replace(/'/g, "'\\''")}'`).join('\n'),
      'utf8',
    );
    await runFfmpeg(
      ffmpegPath,
      // 分段 AAC 各有独立的编码延迟。按时间戳去除交界处的重叠采样，视频保持流复制。
      ['-y', '-f', 'concat', '-safe', '0', '-i', 'concat.txt', '-c:v', 'copy',
        ...(segPaths.length === 1 ? ['-c:a', 'copy'] : [
          '-af', 'aresample=async=1:min_hard_comp=0.001:first_pts=0', '-c:a', 'aac', '-b:a', '192k',
        ]),
        '-movflags', '+faststart', 'merged-raw.mp4'],
      outDir,
      effSignal,
    );
  }

  if (effSignal?.aborted) throw createAbortError();

  // 3. 写入字幕文件；按 audioMode 控制默认是否硬烧字幕（无旁白动效片默认不强制遮挡底部排版）
  const rawMergedDurationSec = await probeDurationSec(resolvedFfprobe, rawMerged);
  const subs = buildAlignedSubtitles(alignedShots, voiceTracks, endingLine, rawMergedDurationSec);
  const vttPath = path.join(outDir, 'subtitles.zh.vtt');
  const srtPath = path.join(outDir, 'subtitles.zh.srt');
  fs.writeFileSync(vttPath, subs.vttText, 'utf8');
  fs.writeFileSync(srtPath, subs.srtText, 'utf8');

  const finalMp4 = path.join(outDir, outputFileName || 'video-1080p.mp4');
  const shouldBurnSub = Boolean(effectiveBurnSub && subs.srtText.trim());
  const totalDur = Math.max(2, subs.totalDurationSec || 10);

  // 收集独立 SFX 音效轨（支持外部传入 sfxTracks 与各镜自带 shot.sfxPath）
  const collectedSfx = [];
  let shotCursorSec = 0;
  for (let i = 0; i < alignedShots.length; i++) {
    const s = alignedShots[i];
    if (s?.sfxPath && fs.existsSync(s.sfxPath) && fs.statSync(s.sfxPath).size > 0) {
      collectedSfx.push({ path: s.sfxPath, startSec: shotCursorSec, volume: Number(s.sfxVolume ?? 0.75) });
    }
    shotCursorSec += Number(s?.actualSegDurationSec || s?.durationSec) || 0;
  }
  if (Array.isArray(sfxTracks)) {
    for (const sfx of sfxTracks) {
      const sp = String(sfx?.path || sfx?.audioPath || '').trim();
      if (sp && fs.existsSync(sp) && fs.statSync(sp).size > 0) {
        collectedSfx.push({
          path: sp,
          startSec: Math.max(0, Number(sfx.startSec) || 0),
          volume: Math.max(0.05, Math.min(2.0, Number(sfx.volume ?? 0.75))),
        });
      }
    }
  }
  const hasSfxTracks = collectedSfx.length > 0;
  const shouldApplyBgm = willApplyBgm;
  const wantsDucking = Boolean(ducking && effectiveAudioMode === 'narration' && shouldApplyBgm);
  let duckingApplied = false;
  const defaultVol = effectiveAudioMode === 'bgm_only' ? 0.92 : (effectiveAudioMode === 'video_native' ? 0.35 : 0.28);
  const resolvedBgmVol = Math.max(0.05, Math.min(1.5, Number(bgmVolume) || defaultVol));

  if (shouldApplyBgm || hasSfxTracks) {
    try {
      const extraInputs = [];
      const mixParts = [];
      let nextInputIdx = 1;
      let bgmInputIdx = -1;
      if (shouldApplyBgm) {
        const bgmExpr = `0.065*sin(2*PI*110*t)*(0.5+0.5*sin(2*PI*0.5*t))+0.035*sin(2*PI*164.81*t)+0.025*sin(2*PI*220*t)*exp(-3.5*mod(t,0.75))`;
        if (hasExternalBgm) {
          extraInputs.push('-stream_loop', '-1', '-i', cleanBgmPath);
        } else {
          extraInputs.push('-f', 'lavfi', '-i', `aevalsrc=${bgmExpr}:s=44100:d=${totalDur.toFixed(2)}:c=stereo`);
        }
        bgmInputIdx = nextInputIdx++;
      }
      const sfxInputMeta = [];
      for (const sfx of collectedSfx) {
        extraInputs.push('-i', sfx.path);
        sfxInputMeta.push({ idx: nextInputIdx++, startSec: sfx.startSec, volume: sfx.volume });
      }

      const mixLabels = [];
      if (shouldApplyBgm && effectiveAudioMode === 'bgm_only' && !hasSfxTracks) {
        mixParts.push(`[${bgmInputIdx}:a]aformat=sample_rates=44100:channel_layouts=stereo,volume=${resolvedBgmVol.toFixed(2)},afade=t=in:ss=0:d=0.15,afade=t=out:st=${Math.max(0.4, totalDur - 0.8).toFixed(2)}:d=0.7[aout]`);
      } else {
        if (effectiveAudioMode !== 'bgm_only') {
          if (wantsDucking && bgmInputIdx >= 0) {
            mixParts.push('[0:a]aformat=sample_rates=44100:channel_layouts=stereo,asplit=2[vo_main][vo_sc]');
            mixParts.push(`[${bgmInputIdx}:a]aformat=sample_rates=44100:channel_layouts=stereo,volume=${resolvedBgmVol.toFixed(2)},afade=t=in:ss=0:d=0.4,afade=t=out:st=${Math.max(0.4, totalDur - 0.9).toFixed(2)}:d=0.8[bgm_raw]`);
            mixParts.push('[bgm_raw][vo_sc]sidechaincompress=threshold=0.04:ratio=6:attack=40:release=320[bgm_duck]');
            mixLabels.push('[vo_main]', '[bgm_duck]');
            duckingApplied = true;
          } else {
            mixParts.push('[0:a]aformat=sample_rates=44100:channel_layouts=stereo[v0]');
            mixLabels.push('[v0]');
            if (bgmInputIdx >= 0) {
              mixParts.push(`[${bgmInputIdx}:a]aformat=sample_rates=44100:channel_layouts=stereo,volume=${resolvedBgmVol.toFixed(2)},afade=t=in:ss=0:d=0.4,afade=t=out:st=${Math.max(0.4, totalDur - 0.9).toFixed(2)}:d=0.8[bgm]`);
              mixLabels.push('[bgm]');
            }
          }
        } else if (bgmInputIdx >= 0) {
          mixParts.push(`[${bgmInputIdx}:a]aformat=sample_rates=44100:channel_layouts=stereo,volume=${resolvedBgmVol.toFixed(2)},afade=t=in:ss=0:d=0.15,afade=t=out:st=${Math.max(0.4, totalDur - 0.8).toFixed(2)}:d=0.7[bgm]`);
          mixLabels.push('[bgm]');
        }
        sfxInputMeta.forEach((meta, sIdx) => {
          const delayMs = Math.max(0, Math.round(meta.startSec * 1000));
          const lbl = `sfx${sIdx}`;
          mixParts.push(`[${meta.idx}:a]aformat=sample_rates=44100:channel_layouts=stereo,volume=${meta.volume.toFixed(2)},adelay=${delayMs}|${delayMs}[${lbl}]`);
          mixLabels.push(`[${lbl}]`);
        });
        if (mixLabels.length === 1) {
          mixParts.push(`${mixLabels[0]}anull[aout]`);
        } else {
          mixParts.push(`${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=first:normalize=0[aout]`);
        }
      }
      const audioGraph = mixParts.join(';');

      const bgmArgs = [
        '-y',
        '-i', 'merged-raw.mp4',
        ...extraInputs,
        '-t', totalDur.toFixed(2),
        '-filter_complex', audioGraph,
        '-map', '0:v',
        '-map', '[aout]',
        ...(shouldBurnSub
          ? ['-vf', "subtitles=subtitles.zh.srt:force_style='FontName=Microsoft YaHei,FontSize=20,PrimaryColour=&H00FFFFFF,OutlineColour=&H00111111,Outline=1.5,MarginV=34'", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-maxrate', '10M', '-bufsize', '20M', '-pix_fmt', 'yuv420p']
          : ['-c:v', 'copy']),
        '-c:a', 'aac', '-b:a', '192k',
        '-shortest',
        '-movflags', '+faststart',
        path.basename(finalMp4),
      ];
      await runFfmpeg(ffmpegPath, bgmArgs, outDir, effSignal);
      try { fs.unlinkSync(rawMerged); } catch {}
    } catch (err) {
      if (isAbortError(err, effSignal)) throw createAbortError();
      duckingApplied = false;
      if (shouldBurnSub) {
        await runFfmpeg(
          ffmpegPath,
          [
            '-y', '-i', 'merged-raw.mp4',
            '-vf', "subtitles=subtitles.zh.srt:force_style='FontName=Microsoft YaHei,FontSize=20,PrimaryColour=&H00FFFFFF,OutlineColour=&H00111111,Outline=1.5,MarginV=34'",
            '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-maxrate', '10M', '-bufsize', '20M', '-pix_fmt', 'yuv420p',
            '-c:a', 'copy',
            '-movflags', '+faststart',
            path.basename(finalMp4),
          ],
          outDir,
          effSignal,
        );
        try { fs.unlinkSync(rawMerged); } catch {}
      } else {
        fs.renameSync(rawMerged, finalMp4);
      }
    }
  } else if (shouldBurnSub && perShotSubtitlePlan) {
    // 快车道：字幕已在分段编码时烧录，这里直接流复制封装，避免第二遍全片重编码。
    fs.renameSync(rawMerged, finalMp4);
  } else if (shouldBurnSub) {
    await runFfmpeg(
      ffmpegPath,
      [
        '-y', '-i', 'merged-raw.mp4',
        '-vf', "subtitles=subtitles.zh.srt:force_style='FontName=Microsoft YaHei,FontSize=20,PrimaryColour=&H00FFFFFF,OutlineColour=&H00111111,Outline=1.5,MarginV=34'",
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-maxrate', '10M', '-bufsize', '20M', '-pix_fmt', 'yuv420p',
        '-c:a', 'copy',
        '-movflags', '+faststart',
        path.basename(finalMp4),
      ],
      outDir,
      effSignal,
    );
    try { fs.unlinkSync(rawMerged); } catch {}
  } else {
    fs.renameSync(rawMerged, finalMp4);
  }
  for (const segSubPath of segSubPaths) {
    try { fs.unlinkSync(segSubPath); } catch {}
  }

  // 4. 导出可打印通告单 HTML
  const callSheetPath = path.join(outDir, '拍摄通告单.html');
  fs.writeFileSync(
    callSheetPath,
    buildCallSheetHtml({
      projectTitle,
      shots: alignedShots,
      visualFrames: effectiveFrames,
      totalDurationSec: subs.totalDurationSec,
      mp4FileName: path.basename(finalMp4),
    }),
    'utf8',
  );

  const probedDurationSec = await probeDurationSec(resolvedFfprobe, finalMp4);
  const actualDurationSec = probedDurationSec > 0
    ? Number(probedDurationSec.toFixed(2))
    : subs.totalDurationSec;

  return {
    ok: true,
    mp4Path: finalMp4,
    vttPath,
    srtPath,
    callSheetPath,
    vttText: subs.vttText,
    totalDurationSec: actualDurationSec,
    plannedDurationSec: subs.totalDurationSec,
    width,
    height,
    audioMode: effectiveAudioMode,
    usedVideoClipsCount,
    fastLane: perShotSubtitlePlan,
    subtitleMode: perShotSubtitlePlan ? 'per_shot_burn' : (shouldBurnSub ? 'full_burn' : 'none'),
    motionMode: (perShotSubtitlePlan && framePlans.every((p) => p.frame?.mediaKind !== 'video')) ? 'kenburns_push_1.04_bottom_anchor' : 'none',
    transition: usedTransition,
    duckingApplied,
    sfxCount: collectedSfx.length,
    cacheStats: {
      enabled: Boolean(enableSegmentCache),
      hitCount: cacheHitCount,
      missCount: cacheMissCount,
      totalSegments: framePlans.length,
    },
    perf: { concurrency: encodeConcurrency, segmentsTotalMs, segments: segPerf.filter(Boolean), totalMs: Date.now() - composeT0 },
  };
}

module.exports = {
  resolveOutputDimensions,
  resolveAudioMode,
  resolveAlignedShotDuration,
  buildAlignedSubtitles,
  wrapSubtitleText,
  buildCallSheetHtml,
  computeSegmentFingerprint,
  probeDurationSec,
  runFfmpeg,
  composeFilm,
};
