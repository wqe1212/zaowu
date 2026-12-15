'use strict';
/**
 * 探测本机可用的 FFmpeg 与 FFprobe 可执行文件。
 * 优先级：用户指定路径 -> 环境变量/应用目录 -> 祖先目录 tools/ffmpeg -> 系统常见安装路径 -> 系统 PATH。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const BIN_FFMPEG = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
const BIN_FFPROBE = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';

const FFMPEG_GUIDANCE = [
  'Windows 可执行：winget install --id Gyan.FFmpeg -e',
  '或 Scoop：scoop install ffmpeg',
  '也可从 https://www.gyan.dev/ffmpeg/builds/ 下载 essentials 版，解压后把 bin 目录加入 PATH',
  '安装后在终端运行 ffmpeg -version 确认；再回到造物「设置 → 模型中心」点“重新检测”或手动选择 ffmpeg.exe',
  '没有 FFmpeg 时：生图、文本、SOP 编排仍可用；视频抽帧与 1080P 成片合成会不可用，并会给出明确提示',
];

function isFfmpegDisabled() {
  return /^(1|true|yes|on)$/i.test(String(process.env.ZAOWU_DISABLE_FFMPEG || '').trim());
}

/** 隔离测试或干净环境模式：忽略系统 PATH、系统安装路径与祖先目录 tools/ffmpeg，仅允许用户显式指定或应用私有目录 */
function isSystemFfmpegIgnored() {
  return /^(1|true|yes|on)$/i.test(String(process.env.ZAOWU_FFMPEG_IGNORE_SYSTEM || '').trim());
}

function buildMissingFfmpegInfo(extra = {}) {
  return {
    ok: false,
    ffmpegPath: '',
    ffprobePath: '',
    version: '',
    error: '本机未检测到 FFmpeg：视频抽帧与 1080P 成片合成不可用。可在「设置 → 模型中心」指定 ffmpeg.exe 路径，或先安装 FFmpeg。',
    guidance: FFMPEG_GUIDANCE.slice(),
    ...extra,
  };
}

function isBareCommand(p) {
  const s = String(p || '').trim().toLowerCase();
  return s === 'ffmpeg' || s === 'ffmpeg.exe' || s === 'ffprobe' || s === 'ffprobe.exe';
}

function checkBinary(binPath, options = {}) {
  if (!binPath) return null;
  const rawTimeout = Number(options && options.timeoutMs);
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 5000;
  try {
    const out = execFileSync(binPath, ['-version'], { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'ignore'] });
    const first = (out.split(/\r?\n/)[0] || '').trim();
    return { ok: true, path: binPath, version: first };
  } catch {
    return null;
  }
}

function resolveBinaryInPath(binName) {
  const rawPath = process.env.PATH || process.env.Path || '';
  const dirs = rawPath
    .split(path.delimiter)
    .map((s) => s.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
  const names = process.platform === 'win32'
    ? (binName.toLowerCase().endsWith('.exe') ? [binName] : [`${binName}.exe`, `${binName}.cmd`, `${binName}.bat`, binName])
    : [binName];

  for (const dir of dirs) {
    for (const n of names) {
      const full = path.join(dir, n);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          return path.resolve(full);
        }
      } catch {
        // 忽略无权限或失效的 PATH 目录
      }
    }
  }
  return '';
}

function resolveCommandLocation(binName) {
  const viaPath = resolveBinaryInPath(binName);
  if (viaPath) return viaPath;
  try {
    const tool = process.platform === 'win32' ? 'where.exe' : 'which';
    const out = execFileSync(tool, [binName], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
    const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      if (fs.existsSync(line)) return path.resolve(line);
    }
  } catch {
    // 忽略命令查找失败
  }
  return '';
}

function walkBinaryInDir(rootDir, targetName, maxDepth = 4) {
  const results = [];
  if (!rootDir || !fs.existsSync(rootDir)) return results;
  const queue = [{ dir: rootDir, depth: 0 }];
  const lowerTarget = targetName.toLowerCase();

  while (queue.length > 0) {
    const { dir, depth } = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    const subDirs = [];
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isFile() && ent.name.toLowerCase() === lowerTarget) {
        results.push(full);
      } else if (ent.isDirectory() && depth < maxDepth) {
        subDirs.push({ dir: full, depth: depth + 1 });
      }
    }
    subDirs.sort((a, b) => {
      const score = (d) => (/(\\|\/)bin$/i.test(d) ? 0 : /(\\|\/)extracted$/i.test(d) ? 1 : 2);
      return score(a.dir) - score(b.dir);
    });
    queue.push(...subDirs);
  }
  return results;
}

function collectAncestorToolFfmpeg() {
  const bases = [
    __dirname,
    process.cwd(),
    process.execPath ? path.dirname(process.execPath) : '',
    process.resourcesPath || '',
  ].filter(Boolean);
  const toolRoots = [];
  const seenRoots = new Set();

  for (const base of bases) {
    let cur = path.resolve(base);
    for (let up = 0; up <= 7; up += 1) {
      const toolRoot = path.join(cur, 'tools', 'ffmpeg');
      if (!seenRoots.has(toolRoot)) {
        seenRoots.add(toolRoot);
        if (fs.existsSync(toolRoot)) {
          toolRoots.push(toolRoot);
        }
      }
      const parent = path.dirname(cur);
      if (!parent || parent === cur) break;
      cur = parent;
    }
  }

  const hits = [];
  for (const root of toolRoots) {
    hits.push(...walkBinaryInDir(root, BIN_FFMPEG, 4));
  }
  return hits;
}

function findFfprobeNear(ffmpegPath) {
  if (!ffmpegPath) return '';
  if (isBareCommand(ffmpegPath)) {
    const resolvedFfmpeg = resolveCommandLocation(ffmpegPath);
    if (resolvedFfmpeg) {
      const sibling = path.join(path.dirname(resolvedFfmpeg), BIN_FFPROBE);
      if (fs.existsSync(sibling)) return sibling;
    }
    return resolveCommandLocation(BIN_FFPROBE) || '';
  }
  const dir = path.dirname(path.resolve(ffmpegPath));
  const candidate = path.join(dir, BIN_FFPROBE);
  if (fs.existsSync(candidate)) return candidate;
  return resolveCommandLocation(BIN_FFPROBE) || '';
}

function buildFfmpegEnvDirs(ffmpegInfo = {}) {
  const dirs = [];
  const fPath = String(ffmpegInfo?.ffmpegPath || '').trim();
  const pPath = String(ffmpegInfo?.ffprobePath || '').trim();
  if (fPath && !isBareCommand(fPath)) {
    dirs.push(path.dirname(path.resolve(fPath)));
  }
  if (pPath && !isBareCommand(pPath)) {
    dirs.push(path.dirname(path.resolve(pPath)));
  }
  return Array.from(new Set(dirs.filter(Boolean)));
}

/** 将已探测/配置的 FFmpeg 目录置顶注入环境变量，确保派生子进程可直接调用 ffmpeg/ffprobe */
function injectFfmpegIntoEnv(ffmpegInfo = {}, baseEnv = process.env) {
  const env = { ...(baseEnv || {}) };
  const dirs = buildFfmpegEnvDirs(ffmpegInfo);
  if (dirs.length > 0) {
    const rawPath = env.PATH || env.Path || '';
    const existing = rawPath.split(path.delimiter).filter(Boolean);
    const merged = Array.from(new Set([...dirs, ...existing]));
    delete env.Path;
    env.PATH = merged.join(path.delimiter);
  }
  if (ffmpegInfo?.ffmpegPath) {
    env.FFMPEG_PATH = ffmpegInfo.ffmpegPath;
  }
  if (ffmpegInfo?.ffprobePath) {
    env.FFPROBE_PATH = ffmpegInfo.ffprobePath;
  }
  return env;
}

function applyFfmpegToProcessEnv(ffmpegInfo = {}) {
  const dirs = buildFfmpegEnvDirs(ffmpegInfo);
  if (dirs.length > 0) {
    const rawPath = process.env.PATH || process.env.Path || '';
    const existing = rawPath.split(path.delimiter).filter(Boolean);
    const merged = Array.from(new Set([...dirs, ...existing]));
    if (process.env.Path !== undefined && process.env.PATH === undefined) {
      delete process.env.Path;
    }
    process.env.PATH = merged.join(path.delimiter);
  }
  if (ffmpegInfo?.ffmpegPath) process.env.FFMPEG_PATH = ffmpegInfo.ffmpegPath;
  if (ffmpegInfo?.ffprobePath) process.env.FFPROBE_PATH = ffmpegInfo.ffprobePath;
}

// 探测一次要同步起一个 ffmpeg 进程；成功结果按「用户指定路径」缓存，失败不缓存（用户装好 FFmpeg 后立即生效）
const detectCache = new Map();

function detectFfmpeg(customPath = '') {
  const customClean = String(customPath || '').trim();
  const ignoreSystem = isSystemFfmpegIgnored();
  const cacheKey = ignoreSystem ? `__isolated__:${customClean}` : customClean;
  const disabledKey = `__disabled__:${customClean}`;
  if (isFfmpegDisabled()) {
    if (!detectCache.has(disabledKey)) detectCache.set(disabledKey, buildMissingFfmpegInfo({ disabledBy: 'ZAOWU_DISABLE_FFMPEG' }));
    return detectCache.get(disabledKey);
  }
  if (detectCache.has(cacheKey)) return detectCache.get(cacheKey);

  const candidates = [];
  if (customClean) {
    candidates.push(customClean);
    try {
      if (fs.existsSync(customClean) && fs.statSync(customClean).isDirectory()) {
        candidates.push(path.join(customClean, BIN_FFMPEG));
      }
    } catch {
      // 忽略失效自定义路径检测异常
    }
  }
  if (process.env.ZAOWU_USER_DATA_DIR) {
    candidates.push(path.join(process.env.ZAOWU_USER_DATA_DIR, 'bin', BIN_FFMPEG));
  }
  if (!ignoreSystem && process.env.FFMPEG_PATH) candidates.push(process.env.FFMPEG_PATH);
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'bin', BIN_FFMPEG));
  }

  if (!ignoreSystem) {
    candidates.push(...collectAncestorToolFfmpeg());

    if (process.platform === 'win32') {
      const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
      const userProfile = process.env.USERPROFILE || os.homedir();
      candidates.push(
        path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'),
        path.join(userProfile, 'scoop', 'shims', 'ffmpeg.exe'),
        'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe',
        'D:\\tools\\ffmpeg\\bin\\ffmpeg.exe',
        'C:\\ffmpeg\\bin\\ffmpeg.exe',
      );
    } else {
      candidates.push('/usr/local/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/bin/ffmpeg');
    }

    const pathResolved = resolveBinaryInPath(BIN_FFMPEG);
    if (pathResolved) candidates.push(pathResolved);
    candidates.push('ffmpeg');
  }

  const uniqueCandidates = Array.from(new Set(candidates.filter(Boolean)));

  for (const c of uniqueCandidates) {
    if (!isBareCommand(c) && !fs.existsSync(c)) continue;
    const hit = checkBinary(c);
    if (hit) {
      let resolvedPath = hit.path;
      if (isBareCommand(resolvedPath)) {
        const abs = resolveCommandLocation(resolvedPath) || resolveCommandLocation(BIN_FFMPEG);
        if (abs && fs.existsSync(abs)) {
          resolvedPath = abs;
        }
      } else {
        resolvedPath = path.resolve(resolvedPath);
      }
      const ffprobe = findFfprobeNear(resolvedPath);
      const info = {
        ok: true,
        ffmpegPath: resolvedPath,
        ffprobePath: ffprobe,
        version: hit.version,
      };
      applyFfmpegToProcessEnv(info);
      detectCache.set(cacheKey, info);
      return info;
    }
  }
  return buildMissingFfmpegInfo();
}

function clearFfmpegDetectCache() {
  detectCache.clear();
}

module.exports = {
  detectFfmpeg,
  checkBinary,
  findFfprobeNear,
  injectFfmpegIntoEnv,
  applyFfmpegToProcessEnv,
  buildMissingFfmpegInfo,
  isFfmpegDisabled,
  isSystemFfmpegIgnored,
  clearFfmpegDetectCache,
  FFMPEG_GUIDANCE,
};
