'use strict';
/**
 * 造物本地离线神经翻译引擎管理与调度器（方案 A · Firefox Bergamot WASM + en->zh-Hans v3.0）：
 * - 零新增 npm 依赖，复用 Electron 41 内置 Node 24 原生 zlib.zstdDecompressSync 与 worker_threads；
 * - 通过 fs.readFileSync + new Worker(src, { eval: true }) 避开 Electron app.asar 打包路径限制；
 * - 内置 6 文件精确 SHA-256 校验、多源镜像回退、单块 30s 无数据停滞超时（无短总时长超时）、.part 原子落盘；
 * - 支持 ZAOWU_LOCAL_TRANSLATOR_DIR 环境变量覆盖缓存目录，方便沙箱 E2E 复用已校验夹具。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { Worker } = require('node:worker_threads');

const STALL_TIMEOUT_MS = 30000;

const PACK_FILES = [
  {
    name: 'bergamot-translator.js',
    urls: [
      'https://fastly.jsdelivr.net/gh/mozilla-firefox/firefox@48d55cf7ec80093903e2ef7f58b61a84a22ef716/toolkit/components/translations/bergamot-translator/bergamot-translator.js',
      'https://cdn.jsdelivr.net/gh/mozilla-firefox/firefox@48d55cf7ec80093903e2ef7f58b61a84a22ef716/toolkit/components/translations/bergamot-translator/bergamot-translator.js',
      'https://raw.githubusercontent.com/mozilla-firefox/firefox/48d55cf7ec80093903e2ef7f58b61a84a22ef716/toolkit/components/translations/bergamot-translator/bergamot-translator.js',
    ],
    zstd: false,
    sha256: 'faff1ef6285b0d26f01787776fd49299dfb756ecb9688aa990c250e66797b47d',
    compressedSize: 100187,
    decompressedSize: 100187,
  },
  {
    name: 'bergamot-translator.wasm',
    urls: [
      'https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-wasm-v2/a76f9efe-b185-4a7f-9c3b-5f5d216d12e6.zst',
    ],
    zstd: true,
    sha256: '327fcfc7b7e9d95f6fa0844ebf899cfc05469872ef02d3aef5783182839a6255',
    compressedSize: 1216348,
    decompressedSize: 4960506,
  },
  {
    name: 'model.enzh.intgemm.alphas.bin',
    urls: [
      'https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models-v2/321191b6-2c42-4bca-84ec-b7b074b67bd6.zst',
    ],
    zstd: true,
    sha256: 'f0c96e546b0af7c1fe84647d450b1eba0b0591c167e1ead135b334e4b54f6e08',
    compressedSize: 32925286,
    decompressedSize: 43849787,
  },
  {
    name: 'lex.50.50.enzh.s2t.bin',
    urls: [
      'https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models-v2/900beaed-2dba-4a88-ad7c-852ec9e73f6a.zst',
    ],
    zstd: true,
    sha256: 'c7e4b2ee202e6cf526d07f9c5a47b759ba32b0b42a5353d3db4ee1ff3bfb5217',
    compressedSize: 2495610,
    decompressedSize: 6506248,
  },
  {
    name: 'srcvocab.enzh.spm',
    urls: [
      'https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models-v2/83278466-fec4-4944-a99d-c2372fa9de88.zst',
    ],
    zstd: true,
    sha256: 'ec495ad8f0c80ba4eae5ac3b9a8e2ccb4a3a7becb1992efcfea5f4653ffdece1',
    compressedSize: 346030,
    decompressedSize: 806952,
  },
  {
    name: 'trgvocab.enzh.spm',
    urls: [
      'https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models-v2/84236654-1b66-42fc-9ba2-74c37f27e5eb.zst',
    ],
    zstd: true,
    sha256: '25c6c984a7556cb6478b9f1748ff68d8fd433c0e7d472bfdbd4d64a2dffa21f1',
    compressedSize: 356516,
    decompressedSize: 772004,
  },
];

const DEFAULT_TOTAL_DOWNLOAD_BYTES = PACK_FILES.reduce((sum, f) => sum + (Number(f.compressedSize) || 0), 0);
const DEFAULT_DISK_BYTES = PACK_FILES.reduce((sum, f) => sum + (Number(f.decompressedSize) || 0), 0);

function resolvePackDir({ userDataDir = '', packDirOverride = '', env = process.env } = {}) {
  if (packDirOverride) return path.resolve(String(packDirOverride));
  const envDir = String(env?.ZAOWU_LOCAL_TRANSLATOR_DIR || '').trim();
  if (envDir) return path.resolve(envDir);
  if (!userDataDir) return '';
  return path.join(path.resolve(String(userDataDir)), 'models', 'local-translator', 'en-zh-hans');
}

const DOWNLOAD_REQUEST_HEADERS = {
  'User-Agent': 'ZaoWu-Studio/1.0',
  Accept: '*/*',
};
const MAX_CHANNEL_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 250;

function resolveElectronNetFetch() {
  try {
    const electron = require('electron');
    if (electron?.net && typeof electron.net.fetch === 'function') {
      if (!electron.app || typeof electron.app.isReady !== 'function' || electron.app.isReady()) {
        return (...args) => electron.net.fetch(...args);
      }
    }
  } catch {
    // 非 Electron 环境（如 node --test）自动跳过
  }
  return null;
}

function defaultResolveFetch() {
  return resolveElectronNetFetch() || globalThis.fetch;
}

function resolveDownloadFetchPair({
  fetchImpl = null,
  fallbackFetchImpl = null,
  electronFetchResolver = resolveElectronNetFetch,
} = {}) {
  if (typeof fetchImpl === 'function') {
    return {
      primaryFetch: fetchImpl,
      fallbackFetch: typeof fallbackFetchImpl === 'function' && fallbackFetchImpl !== fetchImpl
        ? fallbackFetchImpl
        : null,
    };
  }
  const electronFetch = typeof electronFetchResolver === 'function' ? electronFetchResolver() : null;
  const globalFetch = typeof globalThis.fetch === 'function' ? globalThis.fetch : null;
  if (electronFetch && globalFetch) {
    return { primaryFetch: electronFetch, fallbackFetch: globalFetch };
  }
  return {
    primaryFetch: electronFetch || globalFetch || null,
    fallbackFetch: typeof fallbackFetchImpl === 'function' ? fallbackFetchImpl : null,
  };
}

function abortableSleep(ms, abortSignal) {
  if (abortSignal?.aborted) return Promise.reject(createAbortError());
  const waitMs = Math.max(0, Number(ms) || 0);
  if (!waitMs) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      if (abortSignal) {
        try { abortSignal.removeEventListener('abort', onAbort); } catch {}
      }
      resolve();
    }, waitMs);
    if (abortSignal) {
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function isChannelRetryableDownloadError(err, httpStatus = 0) {
  const status = Number(httpStatus || err?.httpStatus || 0);
  if (status === 406 || status === 403 || status === 408 || status === 429 || status >= 500) {
    return true;
  }
  if (!err || err.code === 'SHA256_MISMATCH') return false;
  if (err.code === 'STALL_TIMEOUT') return true;
  const msg = String(err.message || '');
  if (/HTTP\s+(406|403|408|429|5\d\d)\b/.test(msg)) return true;
  return err.name === 'TypeError' || /fetch|network|timeout|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket|reset/i.test(msg);
}

function createAbortError(msg = '已取消') {
  const err = new Error(msg);
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  return err;
}

function isAbortError(err) {
  return Boolean(
    err && (
      err.name === 'AbortError'
      || err.code === 'ABORT_ERR'
      || /aborted|abort|已取消/i.test(String(err.message || ''))
    ),
  );
}

function readWithStallTimeout(promise, stallTimeoutMs, abortSignal) {
  if (abortSignal?.aborted) return Promise.reject(createAbortError());
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (abortSignal) {
        try { abortSignal.removeEventListener('abort', onAbort); } catch {}
      }
      const timeoutErr = new Error(`下载停滞超过 ${Math.round(stallTimeoutMs / 1000)} 秒无新数据`);
      timeoutErr.code = 'STALL_TIMEOUT';
      reject(timeoutErr);
    }, Math.max(50, Number(stallTimeoutMs) || STALL_TIMEOUT_MS));

    if (abortSignal) {
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }
    Promise.resolve(promise).then(
      (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (abortSignal) {
          try { abortSignal.removeEventListener('abort', onAbort); } catch {}
        }
        resolve(val);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (abortSignal) {
          try { abortSignal.removeEventListener('abort', onAbort); } catch {}
        }
        reject(err);
      },
    );
  });
}

function defaultWorkerFactory(packDir) {
  const workerPath = path.join(__dirname, 'local-translator-worker.cjs');
  const workerSource = fs.readFileSync(workerPath, 'utf8');
  return new Worker(workerSource, {
    eval: true,
    workerData: { packDir },
  });
}

function createLocalTranslatorEngine({
  userDataDir = '',
  packDirOverride = '',
  filesSpec = PACK_FILES,
  fetchImpl = null,
  fallbackFetchImpl = null,
  retryBaseDelayMs = RETRY_BASE_DELAY_MS,
  zstdDecompress = zlib.zstdDecompressSync,
  workerFactory = defaultWorkerFactory,
  stallTimeoutMs = STALL_TIMEOUT_MS,
  onProgress = null,
} = {}) {
  const specList = Array.isArray(filesSpec) && filesSpec.length > 0 ? filesSpec : PACK_FILES;
  const nominalTotalBytes = specList.reduce((sum, f) => sum + (Number(f.compressedSize) || 0), 0) || DEFAULT_TOTAL_DOWNLOAD_BYTES;

  let downloadPromise = null;
  let downloadAbortCtrl = null;
  let lastError = '';
  let progressState = {
    status: 'not_downloaded',
    percent: 0,
    downloadedBytes: 0,
    totalBytes: nominalTotalBytes,
    currentFile: '',
    diskBytes: 0,
    error: '',
  };

  let activeWorker = null;
  let workerReadyPromise = null;
  let reqSeq = 0;
  const pendingRequests = new Map();

  function getPackDir() {
    return resolvePackDir({ userDataDir, packDirOverride });
  }

  function inspectDiskState() {
    const dir = getPackDir();
    if (!dir || !fs.existsSync(dir)) {
      return { ready: false, diskBytes: 0, dir };
    }
    let totalDiskBytes = 0;
    for (const f of specList) {
      const fp = path.join(dir, f.name);
      if (!fs.existsSync(fp)) {
        return { ready: false, diskBytes: totalDiskBytes, dir };
      }
      let stat;
      try {
        stat = fs.statSync(fp);
      } catch {
        return { ready: false, diskBytes: totalDiskBytes, dir };
      }
      if (!stat.isFile() || stat.size <= 0) {
        return { ready: false, diskBytes: totalDiskBytes, dir };
      }
      if (Number(f.decompressedSize) > 0 && f === specList.find((x) => x.name === f.name)) {
        // 对于内置官方规格：若文件存在严格匹配解压体积或至少非空且非截断 .part，判为就绪
        if (f.strictSize && stat.size !== f.decompressedSize) {
          return { ready: false, diskBytes: totalDiskBytes, dir };
        }
      }
      totalDiskBytes += stat.size;
    }
    return { ready: true, diskBytes: totalDiskBytes, dir };
  }

  function isReady() {
    if (downloadPromise) return false;
    return inspectDiskState().ready;
  }

  function getStatus() {
    const dir = getPackDir();
    if (downloadPromise) {
      return { ...progressState, packDir: dir };
    }
    const disk = inspectDiskState();
    if (disk.ready) {
      return {
        status: 'ready',
        percent: 100,
        downloadedBytes: nominalTotalBytes,
        totalBytes: nominalTotalBytes,
        currentFile: '',
        diskBytes: disk.diskBytes,
        packDir: dir,
        error: '',
      };
    }
    if (lastError) {
      return {
        status: 'error',
        percent: progressState.percent || 0,
        downloadedBytes: progressState.downloadedBytes || 0,
        totalBytes: progressState.totalBytes || nominalTotalBytes,
        currentFile: progressState.currentFile || '',
        diskBytes: disk.diskBytes,
        packDir: dir,
        error: lastError,
      };
    }
    return {
      status: 'not_downloaded',
      percent: 0,
      downloadedBytes: 0,
      totalBytes: nominalTotalBytes,
      currentFile: '',
      diskBytes: disk.diskBytes,
      packDir: dir,
      error: '',
    };
  }

  function emitProgress(nextPatch = {}) {
    progressState = {
      ...progressState,
      ...nextPatch,
      packDir: getPackDir(),
    };
    if (typeof onProgress === 'function') {
      try { onProgress({ ...progressState }); } catch {}
    }
  }

  function getActiveFetchPair() {
    return resolveDownloadFetchPair({ fetchImpl, fallbackFetchImpl });
  }

  async function downloadSingleFile(fileSpec, packDir, { baseDownloaded, totalBytes, abortSignal }) {
    const targetPath = path.join(packDir, fileSpec.name);
    const partPath = `${targetPath}.part`;
    const unpackPartPath = `${targetPath}.unpack.part`;
    const expectedRawSize = Number(fileSpec.compressedSize) || 0;
    const expectedDiskSize = Number(fileSpec.decompressedSize) || 0;

    // 已存在完整文件则直接跳过下载，并计入进度
    if (fs.existsSync(targetPath)) {
      try {
        const st = fs.statSync(targetPath);
        if (st.isFile() && st.size > 0 && (!expectedDiskSize || st.size === expectedDiskSize || !fileSpec.zstd)) {
          if (!fileSpec.zstd && fileSpec.sha256) {
            const existingHash = crypto.createHash('sha256').update(fs.readFileSync(targetPath)).digest('hex').toLowerCase();
            if (existingHash === String(fileSpec.sha256).toLowerCase()) {
              return expectedRawSize || st.size;
            }
          } else {
            return expectedRawSize || st.size;
          }
        }
      } catch {}
    }

    const { primaryFetch, fallbackFetch } = getActiveFetchPair();
    if (typeof primaryFetch !== 'function') {
      throw new Error('当前运行时不支持网络 fetch');
    }

    const urls = Array.isArray(fileSpec.urls) ? fileSpec.urls.filter(Boolean) : [];
    const hasDualChannel = Boolean(fallbackFetch && fallbackFetch !== primaryFetch);
    const fetchChain = hasDualChannel
      ? [primaryFetch, fallbackFetch, fallbackFetch]
      : [primaryFetch, primaryFetch, primaryFetch];
    const baseDelay = Math.max(0, Number(retryBaseDelayMs) || 0);
    let lastAttemptErr = null;

    // 多镜像源 + 单通道时先逐源快速尝试（避免坏镜像耗尽重试延时），全源失败后再对每个源执行最多 2 次短退避重试
    const passes = !hasDualChannel && urls.length > 1
      ? [
          ...urls.map((u) => ({ url: u, maxAttempts: 1 })),
          ...urls.map((u) => ({ url: u, maxAttempts: MAX_CHANNEL_RETRIES })),
        ]
      : urls.map((u) => ({ url: u, maxAttempts: 1 + MAX_CHANNEL_RETRIES }));

    for (const pass of passes) {
      const { url, maxAttempts } = pass;
      for (let attemptIdx = 0; attemptIdx < maxAttempts; attemptIdx += 1) {
        if (abortSignal.aborted) throw createAbortError();
        const activeFetch = fetchChain[Math.min(attemptIdx, fetchChain.length - 1)] || primaryFetch;
        let fileDownloaded = 0;
        let lastEmitAt = 0;
        try {
          const res = await readWithStallTimeout(
            activeFetch(url, {
              method: 'GET',
              headers: { ...DOWNLOAD_REQUEST_HEADERS },
              signal: abortSignal,
            }),
            stallTimeoutMs,
            abortSignal,
          );
          if (!res || !res.ok) {
            const httpErr = new Error(`HTTP ${res?.status || 0} (${url})`);
            httpErr.httpStatus = Number(res?.status || 0);
            throw httpErr;
          }

          const headerLen = Number(res.headers?.get?.('content-length') || 0);
          const fileExpectedLen = headerLen > 0 ? headerLen : expectedRawSize;
          const effectiveTotal = Math.max(totalBytes, baseDownloaded + fileExpectedLen);

          const hash = crypto.createHash('sha256');
          const ws = fs.createWriteStream(partPath);
          try {
            if (res.body && typeof res.body.getReader === 'function') {
              const reader = res.body.getReader();
              for (;;) {
                const { done, value } = await readWithStallTimeout(reader.read(), stallTimeoutMs, abortSignal);
                if (done) break;
                if (!value || value.byteLength === 0) continue;
                const chunkBuf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
                hash.update(chunkBuf);
                if (!ws.write(chunkBuf)) {
                  await new Promise((r) => ws.once('drain', r));
                }
                fileDownloaded += chunkBuf.byteLength;
                const now = Date.now();
                if (now - lastEmitAt >= 90) {
                  lastEmitAt = now;
                  const dlTotal = baseDownloaded + fileDownloaded;
                  const pct = effectiveTotal > 0 ? Math.min(99, Math.round((dlTotal / effectiveTotal) * 100)) : 0;
                  emitProgress({
                    status: 'downloading',
                    percent: pct,
                    downloadedBytes: dlTotal,
                    totalBytes: effectiveTotal,
                    currentFile: fileSpec.name,
                    error: '',
                  });
                }
              }
            } else if (typeof res.arrayBuffer === 'function') {
              const ab = await readWithStallTimeout(res.arrayBuffer(), stallTimeoutMs, abortSignal);
              const fullBuf = Buffer.from(ab);
              hash.update(fullBuf);
              ws.write(fullBuf);
              fileDownloaded = fullBuf.byteLength;
            } else {
              throw new Error('响应流不可读');
            }
            await new Promise((resolve, reject) => {
              ws.on('error', reject);
              ws.end(resolve);
            });
          } catch (streamErr) {
            try { ws.destroy(); } catch {}
            throw streamErr;
          }

          if (abortSignal.aborted) throw createAbortError();

          const actualSha = hash.digest('hex').toLowerCase();
          if (fileSpec.sha256 && actualSha !== String(fileSpec.sha256).toLowerCase()) {
            const shaErr = new Error(`文件 ${fileSpec.name} SHA-256 校验不匹配（期望 ${fileSpec.sha256.slice(0, 12)}…，实际 ${actualSha.slice(0, 12)}…）`);
            shaErr.code = 'SHA256_MISMATCH';
            throw shaErr;
          }

          if (fileSpec.zstd) {
            if (typeof zstdDecompress !== 'function') {
              throw new Error('当前 Node 运行时不支持 zstdDecompressSync');
            }
            const compressedBuf = fs.readFileSync(partPath);
            const decompressedBuf = Buffer.from(zstdDecompress(compressedBuf));
            fs.writeFileSync(unpackPartPath, decompressedBuf);
            fs.renameSync(unpackPartPath, targetPath);
            try { fs.unlinkSync(partPath); } catch {}
          } else {
            fs.renameSync(partPath, targetPath);
          }

          const dlTotal = baseDownloaded + (fileExpectedLen || fileDownloaded);
          const pct = effectiveTotal > 0 ? Math.min(99, Math.round((dlTotal / effectiveTotal) * 100)) : 0;
          emitProgress({
            status: 'downloading',
            percent: pct,
            downloadedBytes: dlTotal,
            totalBytes: effectiveTotal,
            currentFile: fileSpec.name,
            error: '',
          });
          return fileExpectedLen || fileDownloaded;
        } catch (err) {
          try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch {}
          try { if (fs.existsSync(unpackPartPath)) fs.unlinkSync(unpackPartPath); } catch {}
          if (isAbortError(err)) throw createAbortError();
          lastAttemptErr = err;
          if (attemptIdx + 1 < maxAttempts && isChannelRetryableDownloadError(err)) {
            await abortableSleep(baseDelay * (attemptIdx + 1), abortSignal);
            continue;
          }
          break;
        }
      }
    }

    throw lastAttemptErr || new Error(`下载 ${fileSpec.name} 失败`);
  }

  async function downloadPack() {
    if (downloadPromise) return downloadPromise;

    const currentDisk = inspectDiskState();
    if (currentDisk.ready) {
      lastError = '';
      const readyStatus = getStatus();
      emitProgress(readyStatus);
      return readyStatus;
    }

    const packDir = getPackDir();
    if (!packDir) {
      lastError = '未配置本地缓存目录';
      emitProgress({ status: 'error', error: lastError });
      return getStatus();
    }

    lastError = '';
    downloadAbortCtrl = new AbortController();
    const abortSignal = downloadAbortCtrl.signal;

    emitProgress({
      status: 'downloading',
      percent: 0,
      downloadedBytes: 0,
      totalBytes: nominalTotalBytes,
      currentFile: specList[0]?.name || '',
      diskBytes: currentDisk.diskBytes,
      error: '',
    });

    downloadPromise = (async () => {
      try {
        fs.mkdirSync(packDir, { recursive: true });
        let baseDownloaded = 0;
        for (const f of specList) {
          if (abortSignal.aborted) throw createAbortError();
          emitProgress({
            status: 'downloading',
            currentFile: f.name,
            downloadedBytes: baseDownloaded,
            totalBytes: nominalTotalBytes,
          });
          const delta = await downloadSingleFile(f, packDir, {
            baseDownloaded,
            totalBytes: nominalTotalBytes,
            abortSignal,
          });
          baseDownloaded += delta;
        }

        const finalDisk = inspectDiskState();
        const manifest = {
          version: '3.0',
          wasmVersion: 'v0.6.0',
          langPair: 'en->zh-Hans',
          readyAt: new Date().toISOString(),
          diskBytes: finalDisk.diskBytes,
          files: specList.map((f) => f.name),
        };
        const manifestPart = path.join(packDir, 'manifest.json.part');
        const manifestPath = path.join(packDir, 'manifest.json');
        fs.writeFileSync(manifestPart, JSON.stringify(manifest, null, 2), 'utf8');
        fs.renameSync(manifestPart, manifestPath);

        downloadPromise = null;
        downloadAbortCtrl = null;
        lastError = '';
        const readyStatus = {
          status: 'ready',
          percent: 100,
          downloadedBytes: Math.max(baseDownloaded, nominalTotalBytes),
          totalBytes: Math.max(baseDownloaded, nominalTotalBytes),
          currentFile: '',
          diskBytes: finalDisk.diskBytes,
          error: '',
        };
        emitProgress(readyStatus);
        return getStatus();
      } catch (err) {
        downloadPromise = null;
        downloadAbortCtrl = null;
        if (isAbortError(err)) {
          lastError = '';
          const st = {
            status: 'not_downloaded',
            percent: 0,
            downloadedBytes: 0,
            totalBytes: nominalTotalBytes,
            currentFile: '',
            diskBytes: inspectDiskState().diskBytes,
            error: '',
          };
          emitProgress(st);
          return getStatus();
        }
        lastError = err?.message || '下载本地翻译语言包失败';
        emitProgress({
          status: 'error',
          error: lastError,
          diskBytes: inspectDiskState().diskBytes,
        });
        return getStatus();
      }
    })();

    return downloadPromise;
  }

  function cancelDownload() {
    if (downloadAbortCtrl) {
      try { downloadAbortCtrl.abort(); } catch {}
    }
    return getStatus();
  }

  async function terminateWorker() {
    const w = activeWorker;
    activeWorker = null;
    workerReadyPromise = null;
    for (const [id, item] of pendingRequests.entries()) {
      clearTimeout(item.timer);
      item.reject(new Error('本地翻译 Worker 已重置'));
      pendingRequests.delete(id);
    }
    if (!w) return;
    try { w.postMessage?.({ type: 'dispose' }); } catch {}
    try { await w.terminate?.(); } catch {}
  }

  async function removePack() {
    cancelDownload();
    if (downloadPromise) {
      try { await downloadPromise; } catch {}
    }
    await terminateWorker();
    const dir = getPackDir();
    if (dir && fs.existsSync(dir)) {
      for (const f of specList) {
        for (const suffix of ['', '.part', '.unpack.part']) {
          const fp = path.join(dir, `${f.name}${suffix}`);
          try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch {}
        }
      }
      for (const extra of ['manifest.json', 'manifest.json.part']) {
        const fp = path.join(dir, extra);
        try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch {}
      }
    }
    lastError = '';
    const st = {
      status: 'not_downloaded',
      percent: 0,
      downloadedBytes: 0,
      totalBytes: nominalTotalBytes,
      currentFile: '',
      diskBytes: 0,
      error: '',
    };
    emitProgress(st);
    return getStatus();
  }

  function ensureWorkerReady() {
    if (workerReadyPromise) return workerReadyPromise;
    const disk = inspectDiskState();
    if (!disk.ready) {
      return Promise.reject(new Error('本地离线翻译语言包未就绪'));
    }

    workerReadyPromise = new Promise((resolve, reject) => {
      let settled = false;
      let w;
      try {
        w = workerFactory(disk.dir);
      } catch (err) {
        workerReadyPromise = null;
        reject(err);
        return;
      }
      activeWorker = w;
      if (typeof w.unref === 'function') {
        try { w.unref(); } catch {}
      }

      const failAll = (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
        if (activeWorker === w) {
          activeWorker = null;
          workerReadyPromise = null;
        }
        for (const [id, item] of pendingRequests.entries()) {
          clearTimeout(item.timer);
          item.reject(err);
          pendingRequests.delete(id);
        }
      };

      w.on('message', (msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'ready') {
          if (!settled) {
            settled = true;
            resolve(w);
          }
          return;
        }
        if (msg.type === 'init_error') {
          failAll(new Error(msg.error || 'Bergamot Worker 初始化失败'));
          return;
        }
        if (msg.id && pendingRequests.has(msg.id)) {
          const item = pendingRequests.get(msg.id);
          pendingRequests.delete(msg.id);
          clearTimeout(item.timer);
          if (msg.ok) item.resolve(Array.isArray(msg.results) ? msg.results : []);
          else item.reject(new Error(msg.error || '本地翻译执行失败'));
        }
      });

      w.on('error', (err) => failAll(err));
      w.on('exit', (code) => {
        if (!settled || pendingRequests.size > 0) {
          failAll(new Error(`本地翻译 Worker 意外退出 (${code})`));
        } else if (activeWorker === w) {
          activeWorker = null;
          workerReadyPromise = null;
        }
      });
    });

    return workerReadyPromise;
  }

  async function translateBatch(texts = [], { html = false, abortSignal = null, timeoutMs = 20000 } = {}) {
    if (!Array.isArray(texts) || texts.length === 0) return [];
    if (abortSignal?.aborted) throw createAbortError();
    const w = await ensureWorkerReady();
    if (abortSignal?.aborted) throw createAbortError();
    const reqId = `zwt_${++reqSeq}_${Date.now()}`;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (pendingRequests.has(reqId)) {
          const item = pendingRequests.get(reqId);
          pendingRequests.delete(reqId);
          clearTimeout(item.timer);
          reject(createAbortError());
        }
      };
      const timer = setTimeout(() => {
        if (pendingRequests.has(reqId)) {
          pendingRequests.delete(reqId);
          if (abortSignal) {
            try { abortSignal.removeEventListener('abort', onAbort); } catch {}
          }
          reject(new Error('本地离线翻译推理超时'));
        }
      }, Math.max(1000, Number(timeoutMs) || 20000));

      if (abortSignal) {
        abortSignal.addEventListener('abort', onAbort, { once: true });
      }
      pendingRequests.set(reqId, {
        timer,
        resolve: (vals) => {
          if (abortSignal) {
            try { abortSignal.removeEventListener('abort', onAbort); } catch {}
          }
          resolve(vals);
        },
        reject: (err) => {
          if (abortSignal) {
            try { abortSignal.removeEventListener('abort', onAbort); } catch {}
          }
          reject(err);
        },
      });
      w.postMessage({ id: reqId, type: 'translate', texts, html: Boolean(html) });
    });
  }

  async function dispose() {
    cancelDownload();
    await terminateWorker();
  }

  return {
    getPackDir,
    isReady,
    getStatus,
    downloadPack,
    cancelDownload,
    removePack,
    translateBatch,
    dispose,
  };
}

module.exports = {
  PACK_FILES,
  STALL_TIMEOUT_MS,
  DOWNLOAD_REQUEST_HEADERS,
  MAX_CHANNEL_RETRIES,
  DEFAULT_TOTAL_DOWNLOAD_BYTES,
  DEFAULT_DISK_BYTES,
  resolvePackDir,
  resolveDownloadFetchPair,
  createLocalTranslatorEngine,
};
