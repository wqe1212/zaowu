'use strict';
/**
 * 合规双轨外部网页会员接力服务（轨道 B）。
 *
 * 合规边界：
 * - 仅将结构化 Prompt 复制到系统剪贴板、准备锁角参考图目录，并通过系统默认浏览器打开官方网页。
 * - 通过本地专属回流目录监听（fs.watch + 低开销轮询兜底）或用户主动读取剪贴板/拖入文件完成资产回流。
 * - 严格按 SHA-256 去重落盘，并自动绑定回原画布卡片或设计产物。
 * - 零新增 npm 依赖，不含任何网页登录态读取、隔离窗口或非官方请求逻辑。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');

const {
  EXTERNAL_HANDOFF_TARGETS,
  SUPPORTED_INGEST_EXTENSIONS,
  HANDOFF_STATUS,
  resolveHandoffTarget,
  formatStructuredHandoffPrompt,
} = require('../../shared/external-handoff-contract.cjs');

const TEMP_EXT_SET = new Set([
  '.crdownload',
  '.tmp',
  '.part',
  '.download',
  '.partial',
  '.opdownload',
]);

const SUPPORTED_EXT_SET = new Set(
  SUPPORTED_INGEST_EXTENSIONS.map((ext) => String(ext || '').toLowerCase()),
);

const ALLOWED_OFFICIAL_URLS = new Set(
  Object.values(EXTERNAL_HANDOFF_TARGETS).map((spec) => spec.officialUrl),
);

function generateHandoffId() {
  return `hf_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function normalizeExt(rawExt, fallback = '.png') {
  let ext = String(rawExt || '').trim().toLowerCase();
  if (!ext) ext = fallback;
  if (!ext.startsWith('.')) ext = `.${ext}`;
  return SUPPORTED_EXT_SET.has(ext) ? ext : fallback;
}

function isSupportedMediaFileName(fileName) {
  const base = String(fileName || '').trim();
  if (!base || base.startsWith('.')) return false;
  const ext = path.extname(base).toLowerCase();
  if (!ext || TEMP_EXT_SET.has(ext)) return false;
  return SUPPORTED_EXT_SET.has(ext);
}

function sanitizeFileName(rawName, fallback) {
  const base = path.basename(String(rawName || '')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return base || fallback;
}

function coerceImageBuffer(input) {
  if (!input) return null;
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array || input instanceof ArrayBuffer) {
    return Buffer.from(input);
  }
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return null;
    const dataUrlMatch = /^data:[^;]+;base64,(.+)$/i.exec(trimmed);
    return Buffer.from(dataUrlMatch ? dataUrlMatch[1] : trimmed, 'base64');
  }
  return null;
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function isSafeOfficialUrl(url) {
  try {
    const parsed = new URL(String(url || ''));
    return parsed.protocol === 'https:' && ALLOWED_OFFICIAL_URLS.has(parsed.href);
  } catch {
    return false;
  }
}

function writeJsonSafe(filePath, data) {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  } catch {
    // 元数据持久化失败不阻断内存主流程
  }
}

function serializeHandoff(entry) {
  return {
    id: entry.id,
    target: entry.target,
    officialUrl: entry.officialUrl,
    label: entry.label,
    instructionsZh: entry.instructionsZh,
    boardId: entry.boardId,
    cardId: entry.cardId,
    artifactId: entry.artifactId,
    promptText: entry.promptText,
    watchDir: entry.watchDir,
    refsDir: entry.refsDir,
    refFiles: [...entry.refFiles],
    status: entry.status,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    ingestedAssets: entry.ingestedAssets.map((item) => ({ ...item })),
  };
}

/**
 * 创建合规外部网页会员接力服务实例。
 */
function createExternalHandoffService(options = {}) {
  const baseDir = options.baseDir
    ? path.resolve(options.baseDir)
    : path.join(os.tmpdir(), 'zaowu-handoffs');
  const assetsDir = options.assetsDir
    ? path.resolve(options.assetsDir)
    : path.join(baseDir, '_assets');
  const writeClipboardText = typeof options.writeClipboardText === 'function'
    ? options.writeClipboardText
    : () => {};
  const openExternalUrl = typeof options.openExternalUrl === 'function'
    ? options.openExternalUrl
    : () => false;
  const onIngested = typeof options.onIngested === 'function'
    ? options.onIngested
    : () => {};
  const onBindCardAsset = typeof options.onBindCardAsset === 'function'
    ? options.onBindCardAsset
    : async () => ({ ok: true });
  const pollIntervalMs = Number.isFinite(options.pollIntervalMs) && options.pollIntervalMs > 20
    ? Number(options.pollIntervalMs)
    : 500;
  const debounceMs = Number.isFinite(options.debounceMs) && options.debounceMs >= 0
    ? Number(options.debounceMs)
    : 40;
  const ttlMs = Number.isFinite(options.ttlMs) && options.ttlMs > 0
    ? Number(options.ttlMs)
    : 30 * 60 * 1000;

  /** @type {Map<string, any>} */
  const handoffs = new Map();
  /** @type {Map<string, { fsWatcher: any, pollTimer: any, debounceTimer: any, expiryTimer: any }>} */
  const watchers = new Map();
  /** @type {Set<string>} */
  const inFlightFiles = new Set();
  let disposed = false;

  function isEntryExpired(entry, nowMs = Date.now()) {
    if (!entry || entry.status !== HANDOFF_STATUS.WAITING) return false;
    const baseTime = Date.parse(entry.updatedAt || entry.createdAt || '') || nowMs;
    const expiresAt = Number.isFinite(entry.expiresAtMs) ? entry.expiresAtMs : (baseTime + ttlMs);
    return nowMs >= expiresAt;
  }

  function markExpired(entry) {
    if (!entry || entry.status !== HANDOFF_STATUS.WAITING) return false;
    stopWatcher(entry.id);
    entry.status = HANDOFF_STATUS.EXPIRED;
    entry.updatedAt = new Date().toISOString();
    persistEntry(entry);
    return true;
  }

  function persistEntry(entry) {
    const metaPath = path.join(entry.handoffDir, 'handoff.json');
    writeJsonSafe(metaPath, serializeHandoff(entry));
  }

  function stopWatcher(handoffId) {
    const handle = watchers.get(handoffId);
    if (!handle) return;
    watchers.delete(handoffId);
    if (handle.debounceTimer) {
      clearTimeout(handle.debounceTimer);
      handle.debounceTimer = null;
    }
    if (handle.pollTimer) {
      clearInterval(handle.pollTimer);
      handle.pollTimer = null;
    }
    if (handle.expiryTimer) {
      clearTimeout(handle.expiryTimer);
      handle.expiryTimer = null;
    }
    if (handle.fsWatcher) {
      try {
        handle.fsWatcher.close();
      } catch {
        // 忽略重复关闭异常
      }
      handle.fsWatcher = null;
    }
  }

  async function commitIngestBuffer({ entry, buffer, ext, sourcePath = '', originalName = '' }) {
    if (!buffer || buffer.length === 0) {
      return { ok: false, code: 'EMPTY_ASSET_BUFFER', error: '回流文件或剪贴板图片内容为空' };
    }

    const safeExt = normalizeExt(ext, '.png');
    const sha256 = sha256Hex(buffer);
    ensureDir(assetsDir);

    const existingPath = entry.ingestedHashes.get(sha256);
    if (existingPath) {
      return {
        ok: true,
        handoffId: entry.id,
        assetPath: existingPath,
        sha256,
        boundCardId: entry.cardId,
        deduped: true,
      };
    }

    const assetFileName = `${sha256.slice(0, 16)}${safeExt}`;
    const assetPath = path.join(assetsDir, assetFileName);
    if (!fs.existsSync(assetPath)) {
      fs.writeFileSync(assetPath, buffer);
    }

    const ingestedAt = new Date().toISOString();
    entry.ingestedHashes.set(sha256, assetPath);
    entry.status = HANDOFF_STATUS.INGESTED;
    entry.updatedAt = ingestedAt;
    entry.ingestedAssets.push({
      assetPath,
      sha256,
      sourcePath,
      originalName: originalName || assetFileName,
      ingestedAt,
    });
    persistEntry(entry);

    const bindingPayload = {
      handoffId: entry.id,
      boardId: entry.boardId,
      cardId: entry.cardId,
      artifactId: entry.artifactId,
      assetPath,
      sha256,
      target: entry.target,
    };

    let binding = null;
    try {
      binding = await onBindCardAsset(bindingPayload);
    } catch (err) {
      // 外部绑定回调异常不回滚已落盘资产，避免丢失用户作品
      binding = { ok: false, error: String(err?.message || err || 'bind failed') };
    }

    try {
      onIngested({
        ...bindingPayload,
        binding,
        sourcePath,
        originalName: originalName || assetFileName,
        ingestedAt,
      });
    } catch {
      // 通知回调异常不影响返回值
    }

    return {
      ok: true,
      handoffId: entry.id,
      assetPath,
      sha256,
      boundCardId: entry.cardId,
      binding,
      deduped: false,
    };
  }

  async function ingestFile({ handoffId, filePath } = {}) {
    const entry = handoffs.get(String(handoffId || '').trim());
    if (!entry) {
      return { ok: false, code: 'HANDOFF_NOT_FOUND', error: `未找到接力任务：${handoffId}` };
    }
    const resolvedFile = path.resolve(String(filePath || ''));
    if (!filePath || !fs.existsSync(resolvedFile)) {
      return { ok: false, code: 'FILE_NOT_FOUND', error: '回流文件不存在' };
    }
    const fileName = path.basename(resolvedFile);
    if (!isSupportedMediaFileName(fileName)) {
      return {
        ok: false,
        code: 'UNSUPPORTED_MEDIA_TYPE',
        error: `不支持的回流文件格式：${path.extname(fileName) || fileName}`,
      };
    }

    let stat;
    try {
      stat = fs.statSync(resolvedFile);
    } catch (err) {
      return { ok: false, code: 'FILE_READ_ERROR', error: String(err?.message || err) };
    }
    if (!stat.isFile() || stat.size === 0) {
      return { ok: false, code: 'EMPTY_ASSET_FILE', error: '回流文件为空或尚未写入完成' };
    }

    let buffer;
    try {
      buffer = fs.readFileSync(resolvedFile);
    } catch (err) {
      return { ok: false, code: 'FILE_READ_ERROR', error: String(err?.message || err) };
    }

    entry.seenFiles.add(resolvedFile);
    return commitIngestBuffer({
      entry,
      buffer,
      ext: path.extname(fileName).toLowerCase(),
      sourcePath: resolvedFile,
      originalName: fileName,
    });
  }

  async function scanWatchDir(entry) {
    if (disposed || entry.status === HANDOFF_STATUS.CANCELLED || entry.status === HANDOFF_STATUS.EXPIRED) {
      return;
    }
    if (isEntryExpired(entry)) {
      markExpired(entry);
      return;
    }
    if (!fs.existsSync(entry.watchDir)) return;

    let dirEntries;
    try {
      dirEntries = fs.readdirSync(entry.watchDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const dirent of dirEntries) {
      if (!dirent.isFile()) continue;
      if (!isSupportedMediaFileName(dirent.name)) continue;
      const fullPath = path.resolve(entry.watchDir, dirent.name);
      if (entry.seenFiles.has(fullPath) || inFlightFiles.has(fullPath)) continue;

      let stat;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }
      if (!stat.isFile() || stat.size === 0) continue;

      inFlightFiles.add(fullPath);
      try {
        const res = await ingestFile({ handoffId: entry.id, filePath: fullPath });
        if (!res.ok && res.code === 'FILE_READ_ERROR') {
          // 读取冲突（可能仍在写入）时允许下次轮询重试
          entry.seenFiles.delete(fullPath);
        }
      } finally {
        inFlightFiles.delete(fullPath);
      }
    }
  }

  function startWatcher(entry) {
    if (disposed) return;
    if (isEntryExpired(entry)) {
      markExpired(entry);
      return;
    }
    stopWatcher(entry.id);

    const handle = {
      fsWatcher: null,
      pollTimer: null,
      debounceTimer: null,
      expiryTimer: null,
    };

    const scheduleScan = () => {
      if (disposed || !watchers.has(entry.id)) return;
      if (handle.debounceTimer) clearTimeout(handle.debounceTimer);
      handle.debounceTimer = setTimeout(() => {
        handle.debounceTimer = null;
        void scanWatchDir(entry);
      }, debounceMs);
      handle.debounceTimer.unref?.();
    };

    try {
      handle.fsWatcher = fs.watch(entry.watchDir, { persistent: false }, () => {
        scheduleScan();
      });
      handle.fsWatcher.on?.('error', () => {
        // 个别平台 fs.watch 异常时降级依赖轮询兜底
      });
    } catch {
      handle.fsWatcher = null;
    }

    handle.pollTimer = setInterval(() => {
      void scanWatchDir(entry);
    }, pollIntervalMs);
    handle.pollTimer.unref?.();

    const baseTime = Date.parse(entry.updatedAt || entry.createdAt || '') || Date.now();
    const expiresAtMs = Number.isFinite(entry.expiresAtMs) ? entry.expiresAtMs : (baseTime + ttlMs);
    const remainMs = Math.max(10, expiresAtMs - Date.now());
    handle.expiryTimer = setTimeout(() => {
      markExpired(entry);
    }, remainMs);
    handle.expiryTimer.unref?.();

    watchers.set(entry.id, handle);
  }

  function restoreEntriesFromDisk() {
    if (!fs.existsSync(baseDir)) return;
    let dirents = [];
    try {
      dirents = fs.readdirSync(baseDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of dirents) {
      if (!d.isDirectory() || d.name.startsWith('_')) continue;
      const handoffDir = path.join(baseDir, d.name);
      const metaPath = path.join(handoffDir, 'handoff.json');
      if (!fs.existsSync(metaPath)) continue;
      let raw;
      try {
        raw = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      } catch {
        continue;
      }
      if (!raw || typeof raw !== 'object' || !raw.id) continue;
      const targetSpec = resolveHandoffTarget(raw.target);
      const ingestedAssets = Array.isArray(raw.ingestedAssets) ? raw.ingestedAssets : [];
      const seenFiles = new Set();
      const ingestedHashes = new Map();
      for (const a of ingestedAssets) {
        if (a?.sourcePath) seenFiles.add(path.resolve(String(a.sourcePath)));
        if (a?.sha256 && a?.assetPath) ingestedHashes.set(String(a.sha256), String(a.assetPath));
      }
      const createdAt = raw.createdAt || new Date().toISOString();
      const updatedAt = raw.updatedAt || createdAt;
      const entry = {
        id: String(raw.id),
        target: targetSpec?.id || String(raw.target || ''),
        officialUrl: raw.officialUrl || targetSpec?.officialUrl || '',
        label: raw.label || targetSpec?.label || '',
        instructionsZh: raw.instructionsZh || targetSpec?.instructionsZh || '',
        boardId: String(raw.boardId || ''),
        cardId: String(raw.cardId || ''),
        artifactId: String(raw.artifactId || ''),
        promptText: String(raw.promptText || ''),
        handoffDir,
        watchDir: raw.watchDir || path.join(handoffDir, 'inbox'),
        refsDir: raw.refsDir || path.join(handoffDir, 'refs'),
        refFiles: Array.isArray(raw.refFiles) ? raw.refFiles : [],
        status: raw.status || HANDOFF_STATUS.WAITING,
        createdAt,
        updatedAt,
        expiresAtMs: (Date.parse(updatedAt) || Date.now()) + ttlMs,
        ingestedAssets,
        seenFiles,
        ingestedHashes,
      };
      if (isEntryExpired(entry)) {
        entry.status = HANDOFF_STATUS.EXPIRED;
        entry.updatedAt = new Date().toISOString();
        persistEntry(entry);
        handoffs.set(entry.id, entry);
        continue;
      }
      handoffs.set(entry.id, entry);
      if (entry.status === HANDOFF_STATUS.WAITING && fs.existsSync(entry.watchDir)) {
        startWatcher(entry);
      }
    }
  }

  async function prepareHandoff(params = {}) {
    if (disposed) {
      return { ok: false, code: 'SERVICE_DISPOSED', error: '接力服务已关闭' };
    }

    const targetSpec = resolveHandoffTarget(params.target);
    if (!targetSpec) {
      return {
        ok: false,
        code: 'INVALID_HANDOFF_TARGET',
        error: `不支持的外部网页接力目标：${String(params.target || '')}`,
      };
    }

    const id = generateHandoffId();
    const handoffDir = path.join(baseDir, id);
    const watchDir = path.join(handoffDir, 'inbox');
    const refsDir = path.join(handoffDir, 'refs');
    ensureDir(watchDir);
    ensureDir(refsDir);
    ensureDir(assetsDir);

    const promptText = formatStructuredHandoffPrompt({
      prompt: params.prompt,
      style: params.style,
      aspectRatio: params.aspectRatio,
      characterAnchor: params.characterAnchor,
      negativePrompt: params.negativePrompt,
      brandTokensSummary: params.brandTokensSummary,
    });

    const refFiles = [];
    const inputRefs = Array.isArray(params.refImagePaths) ? params.refImagePaths : [];
    for (let i = 0; i < inputRefs.length; i += 1) {
      const srcPath = String(inputRefs[i] || '').trim();
      if (!srcPath || !fs.existsSync(srcPath)) continue;
      let stat;
      try {
        stat = fs.statSync(srcPath);
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;
      const safeName = sanitizeFileName(path.basename(srcPath), `ref-${i + 1}.png`);
      let destPath = path.join(refsDir, safeName);
      if (fs.existsSync(destPath)) {
        const ext = path.extname(safeName);
        const stem = path.basename(safeName, ext);
        destPath = path.join(refsDir, `${stem}-${i + 1}${ext}`);
      }
      fs.copyFileSync(srcPath, destPath);
      refFiles.push(destPath);
    }

    fs.writeFileSync(path.join(handoffDir, 'prompt.txt'), promptText, 'utf8');

    const now = new Date().toISOString();
    const entry = {
      id,
      target: targetSpec.id,
      officialUrl: targetSpec.officialUrl,
      label: targetSpec.label,
      instructionsZh: targetSpec.instructionsZh,
      boardId: String(params.boardId || ''),
      cardId: String(params.cardId || ''),
      artifactId: String(params.artifactId || ''),
      promptText,
      handoffDir,
      watchDir,
      refsDir,
      refFiles,
      status: HANDOFF_STATUS.WAITING,
      createdAt: now,
      updatedAt: now,
      expiresAtMs: Date.now() + ttlMs,
      ingestedAssets: [],
      seenFiles: new Set(),
      ingestedHashes: new Map(),
    };

    handoffs.set(id, entry);
    persistEntry(entry);

    try {
      await writeClipboardText(promptText);
    } catch {
      // 剪贴板写入失败不阻断目录准备
    }

    if (params.openBrowser !== false && isSafeOfficialUrl(targetSpec.officialUrl)) {
      try {
        await openExternalUrl(targetSpec.officialUrl);
      } catch {
        // 浏览器拉起失败由用户手动点击链接兜底
      }
    }

    startWatcher(entry);

    return { ok: true, handoff: serializeHandoff(entry) };
  }

  async function ingestClipboardImage({ handoffId, imageBuffer, ext = '.png' } = {}) {
    const entry = handoffs.get(String(handoffId || '').trim());
    if (!entry) {
      return { ok: false, code: 'HANDOFF_NOT_FOUND', error: `未找到接力任务：${handoffId}` };
    }
    const buffer = coerceImageBuffer(imageBuffer);
    if (!buffer || buffer.length === 0) {
      return { ok: false, code: 'EMPTY_CLIPBOARD_IMAGE', error: '剪贴板中没有可用的图片数据' };
    }
    return commitIngestBuffer({
      entry,
      buffer,
      ext: normalizeExt(ext, '.png'),
      sourcePath: 'clipboard',
      originalName: `clipboard-${Date.now()}${normalizeExt(ext, '.png')}`,
    });
  }

  function listHandoffs() {
    const list = Array.from(handoffs.values())
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .map(serializeHandoff);
    return { ok: true, handoffs: list };
  }

  function getHandoff(handoffId) {
    const key = typeof handoffId === 'object' && handoffId !== null
      ? String(handoffId.handoffId || handoffId.id || '').trim()
      : String(handoffId || '').trim();
    const entry = handoffs.get(key);
    if (!entry) {
      return { ok: false, code: 'HANDOFF_NOT_FOUND', error: `未找到接力任务：${key}` };
    }
    return { ok: true, handoff: serializeHandoff(entry) };
  }

  function cancelHandoff(handoffId) {
    const key = typeof handoffId === 'object' && handoffId !== null
      ? String(handoffId.handoffId || handoffId.id || '').trim()
      : String(handoffId || '').trim();
    const entry = handoffs.get(key);
    if (!entry) {
      return { ok: false, code: 'HANDOFF_NOT_FOUND', error: `未找到接力任务：${key}` };
    }
    stopWatcher(entry.id);
    if (entry.status === HANDOFF_STATUS.WAITING) {
      entry.status = HANDOFF_STATUS.CANCELLED;
      entry.updatedAt = new Date().toISOString();
      persistEntry(entry);
    }
    return { ok: true, handoff: serializeHandoff(entry) };
  }

  async function dispose() {
    if (disposed) return;
    disposed = true;
    for (const handoffId of Array.from(watchers.keys())) {
      stopWatcher(handoffId);
    }
    inFlightFiles.clear();
  }

  function getActiveWatcherCount() {
    return watchers.size;
  }

  restoreEntriesFromDisk();

  return {
    prepareHandoff,
    ingestFile,
    ingestClipboardImage,
    listHandoffs,
    getHandoff,
    cancelHandoff,
    getActiveWatcherCount,
    dispose,
  };
}

module.exports = {
  createExternalHandoffService,
};
