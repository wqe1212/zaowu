'use strict';
/**
 * 应用内自动更新服务（electron-updater + generic provider）。
 *
 * 设计要点：
 * 1. 更新源固定为 GitHub 最新 Release 的 latest.yml，无需用户访问 GitHub；
 * 2. 检查 → 下载 → 重启并安装全流程在主进程完成，界面只展示状态；
 * 3. 支持 ZAOWU_UPDATE_FEED 覆盖更新源，便于内网镜像与发布前端到端验证；
 * 4. 未打包环境（npm start / electron .）不触碰网络，直接返回 dev 状态；
 * 5. 错误信息统一脱敏，避免把账号、令牌或用户目录带进界面。
 */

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

function createUpdateService(options = {}) {
  const { app, getWindow, env = process.env, autoCheckDelayMs = 12000 } = options;
  if (!app || typeof app.getVersion !== 'function') {
    throw new Error('createUpdateService 需要传入 Electron app');
  }

  const feedUrl = normalizeFeedUrl(env.ZAOWU_UPDATE_FEED);
  let updater = null;
  let autoCheckTimer = null;
  let state = {
    status: 'idle',
    currentVersion: app.getVersion(),
    version: '',
    percent: 0,
    message: '',
    feedUrl,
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
      message: '',
      percent: 0,
      checkedAt: new Date().toISOString(),
    }));
    autoUpdater.on('update-not-available', (info) => emit({
      status: 'up-to-date',
      version: info && info.version ? String(info.version) : state.currentVersion,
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

  async function check() {
    const dev = devGuard();
    if (dev) return { ok: false, reason: 'dev', state: dev };
    try {
      const instance = ensureUpdater();
      emit({ status: 'checking', message: '', percent: 0 });
      await instance.checkForUpdates();
      return { ok: true, state: { ...state } };
    } catch (err) {
      const next = emit({ status: 'error', message: sanitizeMessage(err && err.message) });
      return { ok: false, reason: 'error', state: next };
    }
  }

  async function download() {
    const dev = devGuard();
    if (dev) return { ok: false, reason: 'dev', state: dev };
    if (state.status !== 'available' && state.status !== 'error') {
      return { ok: false, reason: 'not-available', state: { ...state } };
    }
    try {
      const instance = ensureUpdater();
      emit({ status: 'downloading', percent: 0, message: '' });
      await instance.downloadUpdate();
      return { ok: true, state: { ...state } };
    } catch (err) {
      const next = emit({ status: 'error', message: sanitizeMessage(err && err.message) });
      return { ok: false, reason: 'error', state: next };
    }
  }

  function install() {
    const dev = devGuard();
    if (dev) return { ok: false, reason: 'dev', state: dev };
    if (state.status !== 'downloaded') {
      return { ok: false, reason: 'not-downloaded', state: { ...state } };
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

module.exports = { createUpdateService, sanitizeMessage, normalizeFeedUrl, DEFAULT_FEED_URL };
