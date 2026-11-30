'use strict';
/**
 * U202 产物目录统一管理与 U205 本地媒体协议目录白名单服务。
 * 规则：
 * - 产物目录配置独立持久化于 userData/zaowu-storage-prefs.json（原子写，不被其他配置补丁覆盖）；
 * - 每次运行的产物路径统一落于 <baseDir>/session-<safeSessionId>/<safeRunId>；
 * - 媒体协议严格拦截 UNC 网络路径、符号链接逃逸与允许目录外/.. 越界访问。
 */
const fs = require('fs');
const path = require('path');

const STORAGE_PREFS_FILE = 'zaowu-storage-prefs.json';
const MEDIA_LIKE_EXT = /\.(mp4|webm|mov|mkv|avi|png|jpe?g|webp|gif|bmp|svg|wav|mp3|ogg|m4a|vtt|srt|glb|gltf|obj|fbx|csv|tsv|json|txt|md|html|pdf|docx|pptx|xlsx)$/i;

function isUncNetworkPath(rawPath) {
  if (typeof rawPath !== 'string') return false;
  const trimmed = rawPath.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) return true;
  try {
    const resolved = path.resolve(trimmed);
    if (resolved.startsWith('\\\\') || resolved.startsWith('//')) return true;
  } catch {
    return true;
  }
  return false;
}

function sanitizePathSegment(raw, fallback = 'none') {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/\0/g, '')
    .replace(/\.\.+/g, '_')
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 72);
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned;
}

function isPathInsideRoot(rootDir, targetPath) {
  if (!rootDir || !targetPath) return false;
  const normRoot = path.resolve(rootDir);
  const normTarget = path.resolve(targetPath);
  const cmpRoot = process.platform === 'win32' ? normRoot.toLowerCase() : normRoot;
  const cmpTarget = process.platform === 'win32' ? normTarget.toLowerCase() : normTarget;
  const rel = path.relative(cmpRoot, cmpTarget);
  if (rel === '') return true;
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

function isWritableDir(dirPath) {
  if (typeof dirPath !== 'string') return false;
  const trimmed = dirPath.trim();
  if (!trimmed || trimmed.includes('\0') || isUncNetworkPath(trimmed)) return false;
  let resolved;
  try {
    resolved = path.resolve(trimmed);
  } catch {
    return false;
  }
  try {
    if (fs.existsSync(resolved)) {
      const stat = fs.statSync(resolved);
      if (!stat.isDirectory()) return false;
      fs.accessSync(resolved, fs.constants.W_OK);
      return true;
    }
    fs.mkdirSync(resolved, { recursive: true });
    fs.accessSync(resolved, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * 读取生效的产物根目录：
 * 配置里 outputBaseDir 存在且可写（fs.accessSync W_OK 或可 mkdirSync）则使用它，否则回退 defaultBaseDir。
 */
function getOutputBaseDir({ config = {}, defaultBaseDir = '' } = {}) {
  const fallback = defaultBaseDir ? path.resolve(defaultBaseDir) : path.resolve(process.cwd(), 'outputs');
  const candidate = typeof config?.outputBaseDir === 'string'
    ? config.outputBaseDir.trim()
    : '';
  if (candidate && isWritableDir(candidate)) {
    return path.resolve(candidate);
  }
  return fallback;
}

/**
 * 统一解析某次运行的产物目录：<baseDir>/session-<safeSessionId>/<safeRunId>
 * 无 sessionId 时固定使用 session-none，并严格防止路径穿越。
 */
function resolveOutputDir({ baseDir, sessionId = '', runId = '' } = {}) {
  const resolvedBase = path.resolve(baseDir || path.join(process.cwd(), 'outputs'));
  const safeSession = sanitizePathSegment(sessionId, 'none');
  const sessionFolder = safeSession.startsWith('session-') ? safeSession : `session-${safeSession}`;
  const defaultRunId = `run_${Date.now().toString(36)}`;
  const safeRun = sanitizePathSegment(runId, defaultRunId);
  const target = path.resolve(resolvedBase, sessionFolder, safeRun);
  if (!isPathInsideRoot(resolvedBase, target)) {
    throw new Error('非法的产物目录路径：检测到目录越界。');
  }
  return target;
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(tmpPath, filePath);
  } catch {
    fs.copyFileSync(tmpPath, filePath);
    try { fs.unlinkSync(tmpPath); } catch {}
  }
}

function getStoragePrefsPath(userDataDir) {
  return path.join(path.resolve(userDataDir), STORAGE_PREFS_FILE);
}

function loadStoragePrefs(userDataDir) {
  if (!userDataDir) return { outputBaseDir: '', legacyOutputBaseDirs: [] };
  const filePath = getStoragePrefsPath(userDataDir);
  if (!fs.existsSync(filePath)) {
    return { outputBaseDir: '', legacyOutputBaseDirs: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const outputBaseDir = typeof parsed?.outputBaseDir === 'string' ? parsed.outputBaseDir.trim() : '';
    const legacy = Array.isArray(parsed?.legacyOutputBaseDirs)
      ? parsed.legacyOutputBaseDirs.map((x) => String(x || '').trim()).filter(Boolean)
      : [];
    return { outputBaseDir, legacyOutputBaseDirs: Array.from(new Set(legacy)) };
  } catch {
    return { outputBaseDir: '', legacyOutputBaseDirs: [] };
  }
}

function saveStoragePrefs(userDataDir, patch = {}) {
  if (!userDataDir) throw new Error('缺少 userDataDir');
  const current = loadStoragePrefs(userDataDir);
  const next = {
    outputBaseDir: patch.outputBaseDir !== undefined
      ? String(patch.outputBaseDir || '').trim()
      : current.outputBaseDir,
    legacyOutputBaseDirs: Array.isArray(patch.legacyOutputBaseDirs)
      ? Array.from(new Set(patch.legacyOutputBaseDirs.map((x) => String(x || '').trim()).filter(Boolean)))
      : current.legacyOutputBaseDirs,
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(getStoragePrefsPath(userDataDir), next);
  return next;
}

function resolveCandidateRootDir(dirOrFile) {
  if (typeof dirOrFile !== 'string') return '';
  const trimmed = dirOrFile.trim();
  if (!trimmed || trimmed.includes('\0') || isUncNetworkPath(trimmed)) return '';
  if (!path.isAbsolute(trimmed)) return '';
  let resolved;
  try {
    resolved = path.resolve(trimmed);
  } catch {
    return '';
  }
  try {
    if (fs.existsSync(resolved)) {
      const stat = fs.statSync(resolved);
      return stat.isDirectory() ? resolved : path.dirname(resolved);
    }
  } catch {
    return '';
  }
  // 路径尚未创建时，按是否存在典型文件扩展名区分文件与目录
  if (MEDIA_LIKE_EXT.test(resolved)) {
    return path.dirname(resolved);
  }
  return resolved;
}

/**
 * 创建本地媒体目录白名单管理器（U205）。
 */
function createMediaAllowlist(initialRoots = []) {
  const rootMap = new Map();

  const registerResolvedDir = (dirPath) => {
    if (!dirPath) return '';
    const norm = path.resolve(dirPath);
    const key = process.platform === 'win32' ? norm.toLowerCase() : norm;
    if (!rootMap.has(key)) {
      rootMap.set(key, norm);
    }
    try {
      if (fs.existsSync(norm)) {
        const real = fs.realpathSync(norm);
        const realKey = process.platform === 'win32' ? real.toLowerCase() : real;
        if (!rootMap.has(realKey)) {
          rootMap.set(realKey, real);
        }
      }
    } catch {
      // 忽略暂不可解析的真实路径
    }
    return norm;
  };

  const allowMediaRoot = (dirOrFile) => {
    const rootDir = resolveCandidateRootDir(dirOrFile);
    if (!rootDir) return '';
    return registerResolvedDir(rootDir);
  };

  const getRoots = () => Array.from(rootMap.values());

  const isAllowedMediaPath = (filePath) => {
    if (typeof filePath !== 'string') return false;
    const raw = filePath.trim();
    if (!raw || raw.includes('\0')) return false;
    if (isUncNetworkPath(raw)) return false;

    let resolved;
    try {
      resolved = path.resolve(raw);
    } catch {
      return false;
    }
    if (isUncNetworkPath(resolved)) return false;

    const roots = getRoots();
    if (roots.length === 0) return false;
    if (!roots.some((root) => isPathInsideRoot(root, resolved))) {
      return false;
    }

    // 若目标文件已存在，再校验真实路径（防符号链接逃逸到白名单外）
    try {
      if (fs.existsSync(resolved)) {
        const realTarget = fs.realpathSync(resolved);
        if (isUncNetworkPath(realTarget)) return false;
        if (!roots.some((root) => isPathInsideRoot(root, realTarget))) {
          return false;
        }
      }
    } catch {
      return false;
    }
    return true;
  };

  const allowMediaPathsFromObject = (obj, maxDepth = 6) => {
    const visited = new Set();
    const walk = (val, depth) => {
      if (depth > maxDepth || val === null || val === undefined) return;
      if (typeof val === 'string') {
        const s = val.trim();
        if (s.length >= 3 && s.length <= 1024 && !/^https?:\/\//i.test(s) && !/^data:/i.test(s)) {
          if (path.isAbsolute(s) && !isUncNetworkPath(s)) {
            if (MEDIA_LIKE_EXT.test(s) || fs.existsSync(s)) {
              allowMediaRoot(s);
            }
          }
        }
        return;
      }
      if (typeof val !== 'object') return;
      if (visited.has(val)) return;
      visited.add(val);
      if (Array.isArray(val)) {
        for (let i = 0; i < Math.min(val.length, 300); i += 1) {
          walk(val[i], depth + 1);
        }
        return;
      }
      for (const value of Object.values(val)) {
        walk(value, depth + 1);
      }
    };
    walk(obj, 0);
  };

  for (const r of Array.isArray(initialRoots) ? initialRoots : []) {
    allowMediaRoot(r);
  }

  return {
    allowMediaRoot,
    isAllowedMediaPath,
    getRoots,
    allowMediaPathsFromObject,
  };
}

module.exports = {
  STORAGE_PREFS_FILE,
  isUncNetworkPath,
  sanitizePathSegment,
  isPathInsideRoot,
  isWritableDir,
  getOutputBaseDir,
  resolveOutputDir,
  loadStoragePrefs,
  saveStoragePrefs,
  createMediaAllowlist,
};
