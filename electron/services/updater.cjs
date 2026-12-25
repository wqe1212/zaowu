'use strict';
/**
 * 应用内自动更新服务（electron-updater + generic provider + 同版本 0.0.8 线上热更新闭环）。
 *
 * 设计要点：
 * 1. 更新源固定为 GitHub 最新 Release 的 latest.yml，支持 ZAOWU_UPDATE_FEED 覆盖（便于内网镜像与端到端测试）；
 * 2. 检查 → 下载 → 重启并安装全流程在主进程完成，界面只展示状态；
 * 3. 同版本热更新：当远端 latest.yml 的 version === currentVersion（如 0.0.8）时，
 *    对比 remote.sha512 与本机已安装指纹（userData/updater-fingerprint.json 或 resources/build-fingerprint.json 的 builtAt vs remote.releaseDate）；
 *    若检测到同版有更新构建，状态置为 available 并携带 sameVersionRefresh: true、remoteSha512、remotePath、releaseDate；
 * 4. download() 支持流式下载远端安装包并严格校验 SHA-512 完整性（实时回报 progress）；
 * 5. install() 记录新指纹并启动安装包覆盖当前安装目录后退出应用；
 * 6. 未打包环境（npm start / electron .）不触碰网络，直接返回 dev 状态；
 * 7. 错误信息统一脱敏，避免把账号、令牌或用户目录带进界面。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const DEFAULT_FEED_URL = 'https://github.com/wqe1212/zaowu/releases/latest/download';
const MAX_MESSAGE_LENGTH = 500;

function sanitizeMessage(raw) {
  return String(raw || '')
    .replace(/Bearer\s+\S+/gi, 'Bearer ***')
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
    .replace(/ghp_[A-Za-z0-9]{8,}/g, 'ghp-***')
    .replace(/AQ\.[A-Za-z0-9_-]{8,}/g, 'AQ.***')
    .replace(/([A-Za-z]:\\Users\\)[^\\\s]+/g, '$1***')
    .replace(/\/home\/[^/\s]+/g, '/home/***')
    .slice(0, MAX_MESSAGE_LENGTH);
}

function normalizeFeedUrl(value) {
  const text = String(value || '').trim();
  if (!text) return DEFAULT_FEED_URL;
  if (!/^https?:\/\//i.test(text)) return DEFAULT_FEED_URL;
  return text.replace(/\/+$/, '');
}

/**
 * 解析 electron-builder 生成的 latest.yml 关键字段（零第三方 YAML 依赖）。
 */
function parseLatestYml(yamlText) {
  const text = String(yamlText || '');
  const versionMatch = text.match(/^version:\s*['"]?([^'"\r\n]+)['"]?/m);
  const pathMatch = text.match(/^path:\s*['"]?([^'"\r\n]+)['"]?/m);
  const shaMatch = text.match(/^sha512:\s*['"]?([^'"\r\n]+)['"]?/m);
  const dateMatch = text.match(/^releaseDate:\s*['"]?([^'"\r\n]+)['"]?/m);
  const urlMatch = text.match(/^\s*-\s*url:\s*['"]?([^'"\r\n]+)['"]?/m);
  const fileShaMatch = text.match(/^\s+sha512:\s*['"]?([^'"\r\n]+)['"]?/m);

  const remotePath = (pathMatch && pathMatch[1].trim()) || (urlMatch && urlMatch[1].trim()) || '';
  const remoteSha512 = (shaMatch && shaMatch[1].trim()) || (fileShaMatch && fileShaMatch[1].trim()) || '';
  return {
    version: versionMatch ? versionMatch[1].trim() : '',
    path: remotePath,
    sha512: remoteSha512,
    releaseDate: dateMatch ? dateMatch[1].trim() : '',
  };
}

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const obj = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

function getLocalFingerprintPaths(app) {
  let userDataDir = '';
  try {
    userDataDir = typeof app.getPath === 'function' ? app.getPath('userData') : '';
  } catch {}
  const resourcesPath = process.resourcesPath || '';
  return {
    userDataFpPath: userDataDir ? path.join(userDataDir, 'updater-fingerprint.json') : '',
    bundleFpPath: resourcesPath ? path.join(resourcesPath, 'build-fingerprint.json') : '',
    downloadDir: userDataDir ? path.join(userDataDir, 'updates') : path.join(os.tmpdir(), 'zaowu-updates'),
  };
}

function readLocalFingerprint(app, customPaths = null) {
  const paths = customPaths || getLocalFingerprintPaths(app);
  const userFp = readJsonSafe(paths.userDataFpPath);
  const bundleFp = readJsonSafe(paths.bundleFpPath);
  if (userFp && bundleFp) {
    const userTime = Date.parse(userFp.releaseDate || userFp.installedAt || userFp.builtAt || '') || 0;
    const bundleTime = Date.parse(bundleFp.builtAt || '') || 0;
    if (bundleTime > userTime) return { ...bundleFp, source: 'bundle' };
    return { ...userFp, source: 'userData' };
  }
  if (userFp) return { ...userFp, source: 'userData' };
  if (bundleFp) return { ...bundleFp, source: 'bundle' };
  return null;
}

const SAME_VERSION_JITTER_MS = 20 * 60 * 1000;

function hasSameVersionUpdate(localFp, remote, currentVersion, remoteFp = null) {
  if (!remote || !remote.version || remote.version !== currentVersion) return false;
  if (!remote.path || !remote.sha512) return false;
  if (localFp) {
    const localCommit = String(localFp.commit || '').trim();
    const remoteCommit = String((remoteFp && remoteFp.commit) || '').trim();
    const hasLocalCommit = Boolean(localCommit && localCommit !== 'unknown');
    const hasRemoteCommit = Boolean(remoteCommit && remoteCommit !== 'unknown');
    // 同一次提交的本地/云端构建，绝不误报同版本更新
    if (hasLocalCommit && hasRemoteCommit && localCommit === remoteCommit) {
      return false;
    }
    if (localFp.sha512 && String(localFp.sha512).trim() === String(remote.sha512).trim()) {
      return false;
    }
    if (localFp.builtAt && remote.releaseDate) {
      const localTs = Date.parse(localFp.builtAt);
      const remoteTs = Date.parse(remote.releaseDate);
      if (Number.isFinite(localTs) && Number.isFinite(remoteTs)) {
        if (remoteTs <= localTs) {
          return false;
        }
        // 远端指纹缺失（无法证明是新提交）时，20 分钟内的同版本构建抖动不误报
        if (hasLocalCommit && !hasRemoteCommit && (remoteTs - localTs) < SAME_VERSION_JITTER_MS) {
          return false;
        }
      }
    }
    return true;
  }
  // 无本地指纹文件时，只要远端提供同版本 sha512 与安装包即视为可刷新更新
  return true;
}

function createUpdateService(options = {}) {
  const {
    app,
    getWindow,
    env = process.env,
    autoCheckDelayMs = 12000,
    fetchImpl = null,
    launchInstallerImpl = null,
    fingerprintPaths = null,
  } = options;
  if (!app || typeof app.getVersion !== 'function') {
    throw new Error('createUpdateService 需要传入 Electron app');
  }

  const feedUrl = normalizeFeedUrl(env.ZAOWU_UPDATE_FEED);
  let updater = null;
  let autoCheckTimer = null;
  let downloadedInstallerPath = '';
  let checkInFlight = null;
  let downloadInFlight = null;
  let state = {
    status: 'idle',
    currentVersion: app.getVersion(),
    version: '',
    percent: 0,
    message: '',
    feedUrl,
    sameVersionRefresh: false,
    remoteSha512: '',
    remotePath: '',
    remoteCommit: '',
    remoteBuiltAt: '',
    releaseDate: '',
    checkedAt: null,
    updatedAt: new Date().toISOString(),
  };

  function emit(patch) {
    state = {
      ...state,
      ...patch,
      currentVersion: app.getVersion(),
      feedUrl,
      updatedAt: new Date().toISOString(),
    };
    const win = typeof getWindow === 'function' ? getWindow() : null;
    if (win && typeof win.isDestroyed === 'function' && !win.isDestroyed()) {
      try {
        win.webContents.send('update:status', state);
      } catch {}
    }
    return { ...state };
  }

  function ensureUpdater() {
    if (updater) return updater;
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowPrerelease = false;
    autoUpdater.disableWebInstaller = true;
    autoUpdater.logger = { info() {}, warn() {}, error() {}, debug() {} };
    autoUpdater.setFeedURL({ provider: 'generic', url: feedUrl, channel: 'latest' });

    autoUpdater.on('checking-for-update', () => emit({ status: 'checking', message: '', percent: 0 }));
    autoUpdater.on('update-available', (info) => emit({
      status: 'available',
      version: info && info.version ? String(info.version) : '',
      sameVersionRefresh: false,
      remoteSha512: info && info.sha512 ? String(info.sha512) : '',
      remotePath: info && info.path ? String(info.path) : '',
      releaseDate: info && info.releaseDate ? String(info.releaseDate) : '',
      message: '',
      percent: 0,
      checkedAt: new Date().toISOString(),
    }));
    autoUpdater.on('update-not-available', (info) => emit({
      status: 'up-to-date',
      version: info && info.version ? String(info.version) : state.currentVersion,
      sameVersionRefresh: false,
      message: '',
      percent: 0,
      checkedAt: new Date().toISOString(),
    }));
    autoUpdater.on('download-progress', (progress) => emit({
      status: 'downloading',
      percent: Math.max(0, Math.min(100, Math.round((progress && progress.percent) || 0))),
      transferred: (progress && progress.transferred) || 0,
      total: (progress && progress.total) || 0,
      bytesPerSecond: (progress && progress.bytesPerSecond) || 0,
    }));
    autoUpdater.on('update-downloaded', (info) => emit({
      status: 'downloaded',
      version: info && info.version ? String(info.version) : state.version,
      percent: 100,
      message: '',
    }));
    autoUpdater.on('error', (err) => emit({
      status: 'error',
      message: sanitizeMessage(err && err.message),
    }));

    updater = autoUpdater;
    return updater;
  }

  function devGuard() {
    if (app.isPackaged) return null;
    return emit({
      status: 'dev',
      message: '开发模式（未打包）不支持应用内更新，请使用安装版验证。',
    });
  }

  async function fetchRemoteFingerprint(doFetch) {
    try {
      const fpUrl = `${feedUrl}/build-fingerprint.json?t=${Date.now()}`;
      const fpRes = await doFetch(fpUrl, {
        headers: { 'Cache-Control': 'no-cache' },
        signal: AbortSignal.timeout ? AbortSignal.timeout(5000) : undefined,
      });
      if (!fpRes || !fpRes.ok) return null;
      const data = await fpRes.json();
      return data && typeof data === 'object' ? data : null;
    } catch {
      return null;
    }
  }

  async function checkSameVersionFeed() {
    const doFetch = fetchImpl || globalThis.fetch;
    if (typeof doFetch !== 'function') return null;
    const latestUrl = `${feedUrl}/latest.yml?t=${Date.now()}`;
    const res = await doFetch(latestUrl, {
      headers: { 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined,
    });
    if (!res || !res.ok) return null;
    const yml = await res.text();
    const remote = parseLatestYml(yml);
    const currentVersion = app.getVersion();
    if (!remote.version) return null;
    if (remote.version === currentVersion) {
      const localFp = readLocalFingerprint(app, fingerprintPaths);
      const remoteFp = await fetchRemoteFingerprint(doFetch);
      if (hasSameVersionUpdate(localFp, remote, currentVersion, remoteFp)) {
        return { kind: 'same-version-available', remote, remoteFp };
      }
      return { kind: 'up-to-date', remote, remoteFp };
    }
    return { kind: 'different-version', remote };
  }

  async function check() {
    const dev = devGuard();
    if (dev) return { ok: false, reason: 'dev', state: dev };
    if (checkInFlight) return checkInFlight;
    const run = (async () => {
      try {
        emit({ status: 'checking', message: '', percent: 0, sameVersionRefresh: false });
        // 优先探测远端 latest.yml 是否为同版本 0.0.8 的更新构建
        const probe = await checkSameVersionFeed().catch(() => null);
        if (probe && probe.kind === 'same-version-available') {
          const next = emit({
            status: 'available',
            version: probe.remote.version,
            sameVersionRefresh: true,
            remoteSha512: probe.remote.sha512,
            remotePath: probe.remote.path,
            remoteCommit: String(probe.remoteFp?.commit || '').trim(),
            remoteBuiltAt: String(probe.remoteFp?.builtAt || '').trim(),
            releaseDate: probe.remote.releaseDate,
            message: `检测到 ${probe.remote.version} 新构建（同版本热更新），点击即可下载并覆盖更新。`,
            percent: 0,
            checkedAt: new Date().toISOString(),
          });
          return { ok: true, state: next };
        }
        if (probe && probe.kind === 'up-to-date') {
          const next = emit({
            status: 'up-to-date',
            version: probe.remote.version,
            sameVersionRefresh: false,
            remoteSha512: probe.remote.sha512,
            remotePath: probe.remote.path,
            remoteCommit: String(probe.remoteFp?.commit || '').trim(),
            remoteBuiltAt: String(probe.remoteFp?.builtAt || '').trim(),
            releaseDate: probe.remote.releaseDate,
            message: '',
            percent: 0,
            checkedAt: new Date().toISOString(),
          });
          return { ok: true, state: next };
        }

        const instance = ensureUpdater();
        await instance.checkForUpdates();
        return { ok: true, state: { ...state } };
      } catch (err) {
        const next = emit({ status: 'error', message: sanitizeMessage(err && err.message) });
        return { ok: false, reason: 'error', state: next };
      }
    })();
    checkInFlight = run;
    try {
      return await run;
    } finally {
      if (checkInFlight === run) checkInFlight = null;
    }
  }

  async function downloadSameVersionRefresh() {
    const doFetch = fetchImpl || globalThis.fetch;
    if (typeof doFetch !== 'function') {
      throw new Error('当前环境不支持网络下载。');
    }
    const paths = fingerprintPaths || getLocalFingerprintPaths(app);
    fs.mkdirSync(paths.downloadDir, { recursive: true });
    const safeFile = path.basename(String(state.remotePath || `ZaoWu-${state.version}-Setup.exe`)).replace(/[<>:"/\\|?*\0]+/g, '-');
    const downloadUrl = `${feedUrl}/${encodeURIComponent(path.basename(String(state.remotePath || safeFile)))}`;
    const targetPath = path.join(paths.downloadDir, safeFile);
    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.part`;

    emit({ status: 'downloading', percent: 0, message: '', sameVersionRefresh: true });
    const res = await doFetch(downloadUrl, {
      signal: AbortSignal.timeout ? AbortSignal.timeout(300000) : undefined,
    });
    if (!res || !res.ok) {
      throw new Error(`下载安装包失败（HTTP ${res ? res.status : 'unknown'}）`);
    }
    const total = Number(res.headers?.get?.('content-length') || 0);
    const hasher = crypto.createHash('sha512');
    const outStream = fs.createWriteStream(tmpPath);
    let transferred = 0;
    const startAt = Date.now();

    try {
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = Buffer.from(value);
          hasher.update(chunk);
          transferred += chunk.length;
          if (!outStream.write(chunk)) {
            await new Promise((r) => outStream.once('drain', r));
          }
          const elapsed = Math.max(0.05, (Date.now() - startAt) / 1000);
          emit({
            status: 'downloading',
            percent: total > 0 ? Math.min(99, Math.round((transferred / total) * 100)) : 0,
            transferred,
            total,
            bytesPerSecond: Math.round(transferred / elapsed),
            sameVersionRefresh: true,
          });
        }
      } else {
        const buf = Buffer.from(await res.arrayBuffer());
        hasher.update(buf);
        transferred = buf.length;
        outStream.write(buf);
      }
      await new Promise((resolve, reject) => {
        outStream.once('error', reject);
        outStream.end(resolve);
      });
    } catch (err) {
      try { outStream.destroy(); } catch {}
      try { fs.unlinkSync(tmpPath); } catch {}
      throw err;
    }

    const actualSha512 = hasher.digest('base64');
    const expectedSha512 = String(state.remoteSha512 || '').trim();
    if (!expectedSha512 || actualSha512 !== expectedSha512) {
      try { fs.unlinkSync(tmpPath); } catch {}
      throw new Error('同版本更新包 SHA-512 完整性校验失败，已中止安装。');
    }

    fs.renameSync(tmpPath, targetPath);
    downloadedInstallerPath = targetPath;
    const next = emit({
      status: 'downloaded',
      percent: 100,
      transferred,
      total: total || transferred,
      sameVersionRefresh: true,
      installerPath: targetPath,
      message: '更新包下载并校验完成，点击即可覆盖安装并重启。',
    });
    return { ok: true, state: next };
  }

  async function download() {
    const dev = devGuard();
    if (dev) return { ok: false, reason: 'dev', state: dev };
    if (downloadInFlight) return { ok: true, inFlight: true, state: { ...state } };
    if (state.status !== 'available' && state.status !== 'error') {
      return { ok: false, reason: 'not-available', state: { ...state } };
    }
    const run = (async () => {
      try {
        if (state.sameVersionRefresh && state.remotePath) {
          return await downloadSameVersionRefresh();
        }
        const instance = ensureUpdater();
        emit({ status: 'downloading', percent: 0, message: '' });
        await instance.downloadUpdate();
        return { ok: true, state: { ...state } };
      } catch (err) {
        const next = emit({ status: 'error', message: sanitizeMessage(err && err.message) });
        return { ok: false, reason: 'error', state: next };
      }
    })();
    downloadInFlight = run;
    try {
      return await run;
    } finally {
      if (downloadInFlight === run) downloadInFlight = null;
    }
  }

  function install() {
    const dev = devGuard();
    if (dev) return { ok: false, reason: 'dev', state: dev };
    if (state.status !== 'downloaded') {
      return { ok: false, reason: 'not-downloaded', state: { ...state } };
    }
    if (state.sameVersionRefresh && downloadedInstallerPath) {
      if (typeof launchInstallerImpl !== 'function' && process.platform !== 'win32') {
        const next = emit({
          status: 'error',
          message: '当前平台暂不支持同版本静默覆盖安装，请前往 Release 页面下载最新安装包手动覆盖。',
        });
        return { ok: false, reason: 'unsupported-platform', state: next };
      }
      const paths = fingerprintPaths || getLocalFingerprintPaths(app);
      if (paths.userDataFpPath) {
        fs.mkdirSync(path.dirname(paths.userDataFpPath), { recursive: true });
        fs.writeFileSync(paths.userDataFpPath, `${JSON.stringify({
          version: state.version || app.getVersion(),
          sha512: state.remoteSha512,
          remotePath: state.remotePath,
          releaseDate: state.releaseDate,
          commit: state.remoteCommit || '',
          builtAt: state.remoteBuiltAt || state.releaseDate || '',
          installedAt: new Date().toISOString(),
        }, null, 2)}\n`, 'utf8');
      }
      const targetInstaller = downloadedInstallerPath;
      setImmediate(() => {
        try {
          if (typeof launchInstallerImpl === 'function') {
            launchInstallerImpl(targetInstaller, {
              version: state.version,
              sha512: state.remoteSha512,
              commit: state.remoteCommit || '',
              builtAt: state.remoteBuiltAt || state.releaseDate || '',
            });
          } else {
            const child = spawn(targetInstaller, ['/S'], { detached: true, stdio: 'ignore' });
            child.unref();
          }
          if (typeof app.quit === 'function') app.quit();
        } catch (err) {
          emit({ status: 'error', message: sanitizeMessage(err && err.message) });
        }
      });
      return { ok: true, sameVersionRefresh: true, installerPath: targetInstaller, state: { ...state } };
    }

    const instance = ensureUpdater();
    setImmediate(() => {
      try {
        instance.quitAndInstall(false, true);
      } catch (err) {
        emit({ status: 'error', message: sanitizeMessage(err && err.message) });
      }
    });
    return { ok: true, state: { ...state } };
  }

  function startAutoCheck() {
    if (!app.isPackaged) return false;
    if (autoCheckTimer) clearTimeout(autoCheckTimer);
    autoCheckTimer = setTimeout(() => {
      check().catch(() => {});
    }, Math.max(2000, Number(autoCheckDelayMs) || 12000));
    if (autoCheckTimer.unref) autoCheckTimer.unref();
    return true;
  }

  function dispose() {
    if (autoCheckTimer) {
      clearTimeout(autoCheckTimer);
      autoCheckTimer = null;
    }
  }

  return {
    check,
    download,
    install,
    startAutoCheck,
    dispose,
    getState: () => ({ ...state }),
    feedUrl,
  };
}

module.exports = {
  createUpdateService,
  sanitizeMessage,
  normalizeFeedUrl,
  parseLatestYml,
  readLocalFingerprint,
  hasSameVersionUpdate,
  DEFAULT_FEED_URL,
};
