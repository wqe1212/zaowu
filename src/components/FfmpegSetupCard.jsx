import React, { useCallback, useEffect, useState } from 'react';
import { ZwIcon } from './Icons.jsx';
import { useI18n } from '../hooks/useI18n.js';

const ACTIVE_PHASES = new Set(['fetching_checksum', 'downloading', 'verifying', 'extracting', 'testing']);

function formatMb(bytes) {
  return ((Number(bytes) || 0) / (1024 * 1024)).toFixed(1);
}

export default function FfmpegSetupCard({
  appState,
  language = 'zh-CN',
  compact = false,
  onStateChange,
  onShowToast,
}) {
  const { t } = useI18n(language);
  const [ffmpegStatus, setFfmpegStatus] = useState(() => appState?.ffmpeg || null);
  const [installState, setInstallState] = useState(() => ({
    phase: 'idle',
    supported: true,
    percent: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    sourceProvider: 'Gyan.dev',
    error: '',
    errorCode: '',
    installDir: appState?.ffmpegRecommendedDir || '',
    sources: [],
  }));
  const [redetecting, setRedetecting] = useState(false);

  useEffect(() => {
    if (appState?.ffmpeg) {
      setFfmpegStatus(appState.ffmpeg);
    }
  }, [appState?.ffmpeg]);

  useEffect(() => {
    const api = window.zaowuAPI || window.zaowu;
    if (typeof api?.getFfmpegInstallState === 'function') {
      Promise.resolve(api.getFfmpegInstallState()).then((st) => {
        if (st && typeof st === 'object') {
          setInstallState((prev) => ({ ...prev, ...st }));
          if (st.ffmpeg) setFfmpegStatus(st.ffmpeg);
        }
      }).catch(() => {});
    } else if (typeof api?.getFfmpegStatus === 'function') {
      Promise.resolve(api.getFfmpegStatus()).then((st) => {
        if (st && typeof st === 'object') {
          setFfmpegStatus(st);
          if (st.installState) setInstallState((prev) => ({ ...prev, ...st.installState }));
        }
      }).catch(() => {});
    }

    if (typeof api?.onFfmpegInstallProgress === 'function') {
      return api.onFfmpegInstallProgress((payload) => {
        if (!payload || typeof payload !== 'object') return;
        setInstallState((prev) => ({ ...prev, ...payload }));
        if (payload.ffmpeg) setFfmpegStatus(payload.ffmpeg);
        if (payload.phase === 'ready' && payload.state) {
          onStateChange?.(payload.state);
        }
      });
    }
    return undefined;
  }, [onStateChange]);

  const effectiveFfmpeg = ffmpegStatus || appState?.ffmpeg || { ok: false, ffmpegPath: '', version: '' };
  const isReady = effectiveFfmpeg?.ok === true;
  const phase = installState?.phase || 'idle';
  const isBusy = ACTIVE_PHASES.has(phase);
  const supported = installState?.supported !== false;
  const pct = Math.max(0, Math.min(100, Number(installState?.percent) || 0));
  const providerLabel = installState?.sourceProvider || 'Gyan.dev';
  const recommendedPath = appState?.ffmpegRecommendedPath
    || (installState?.installDir ? `${installState.installDir}\ffmpeg.exe` : '');

  const handleInstall = useCallback(async () => {
    const api = window.zaowuAPI || window.zaowu;
    if (typeof api?.installFfmpeg !== 'function') {
      onShowToast?.(t('ffmpegSetup.desktopOnlyToast'), 'info');
      return;
    }
    setInstallState((prev) => ({
      ...prev,
      phase: 'fetching_checksum',
      percent: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      error: '',
      errorCode: '',
    }));
    try {
      const res = await api.installFfmpeg({});
      if (res?.installState) {
        setInstallState((prev) => ({ ...prev, ...res.installState }));
      }
      if (res?.ffmpeg) {
        setFfmpegStatus(res.ffmpeg);
      }
      if (res?.state) {
        onStateChange?.(res.state);
      }
      if (res?.ok) {
        onShowToast?.(t('ffmpegSetup.installedToast'), 'ok');
      } else if (res?.cancelled) {
        setInstallState((prev) => ({ ...prev, phase: 'cancelled', error: '' }));
      } else if (res?.error) {
        setInstallState((prev) => ({
          ...prev,
          phase: 'error',
          error: res.error,
          errorCode: res.errorCode || 'INSTALL_FAILED',
        }));
      }
    } catch (err) {
      const msg = err?.message || String(err);
      setInstallState((prev) => ({ ...prev, phase: 'error', error: msg, errorCode: 'IPC_ERROR' }));
      onShowToast?.(t('ffmpegSetup.errorPrefix', { err: msg }), 'err');
    }
  }, [onStateChange, onShowToast, t]);

  const handleCancel = useCallback(async () => {
    const api = window.zaowuAPI || window.zaowu;
    if (typeof api?.cancelFfmpegInstall !== 'function') return;
    try {
      const res = await api.cancelFfmpegInstall();
      if (res?.state) {
        setInstallState((prev) => ({ ...prev, ...res.state }));
      } else {
        setInstallState((prev) => ({ ...prev, phase: 'cancelled', error: '' }));
      }
    } catch {}
  }, []);

  const handlePick = useCallback(async () => {
    const api = window.zaowuAPI || window.zaowu;
    const fn = api?.pickFfmpegPath || api?.pickFfmpeg;
    if (typeof fn !== 'function') {
      onShowToast?.(t('ffmpegSetup.desktopOnlyToast'), 'info');
      return;
    }
    try {
      const res = await fn();
      if (!res || res.canceled) return;
      if (res.ok === false) {
        onShowToast?.(res.error || t('ffmpegSetup.redetectMissingToast'), 'err');
        return;
      }
      if (res.ffmpeg) setFfmpegStatus(res.ffmpeg);
      if (res.state) onStateChange?.(res.state);
      onShowToast?.(t('ffmpegSetup.pickedToast'), 'ok');
    } catch (err) {
      onShowToast?.(err?.message || String(err), 'err');
    }
  }, [onStateChange, onShowToast, t]);

  const handleRedetect = useCallback(async () => {
    const api = window.zaowuAPI || window.zaowu;
    const fn = api?.redetectFfmpeg || api?.getFfmpegStatus;
    if (typeof fn !== 'function') return;
    setRedetecting(true);
    try {
      const res = await fn();
      const ff = res?.ffmpeg || (typeof res?.ok === 'boolean' ? res : null);
      if (ff) setFfmpegStatus(ff);
      if (res?.state) onStateChange?.(res.state);
      if (ff?.ok) {
        onShowToast?.(t('ffmpegSetup.redetectOkToast'), 'ok');
      } else {
        onShowToast?.(t('ffmpegSetup.redetectMissingToast'), 'info');
      }
    } catch (err) {
      onShowToast?.(err?.message || String(err), 'err');
    } finally {
      setRedetecting(false);
    }
  }, [onStateChange, onShowToast, t]);

  const phaseText = (() => {
    if (phase === 'fetching_checksum') {
      return t('ffmpegSetup.phaseFetchingChecksum', { provider: providerLabel });
    }
    if (phase === 'downloading') {
      const dl = formatMb(installState.downloadedBytes);
      if (Number(installState.totalBytes) > 0) {
        return t('ffmpegSetup.phaseDownloading', {
          provider: providerLabel,
          pct,
          dl,
          total: formatMb(installState.totalBytes),
        });
      }
      return t('ffmpegSetup.phaseDownloadingUnknown', { provider: providerLabel, dl });
    }
    if (phase === 'verifying') return t('ffmpegSetup.phaseVerifying');
    if (phase === 'extracting') return t('ffmpegSetup.phaseExtracting');
    if (phase === 'testing') return t('ffmpegSetup.phaseTesting');
    return '';
  })();

  const barPct = phase === 'downloading'
    ? Math.max(2, pct)
    : (phase === 'fetching_checksum' ? 6 : 100);

  return (
    <div className={compact ? 'u-bd u-r12 u-p12 u-grid u-g8' : 'zw-box u-grid u-g10'} data-testid="ffmpeg-setup-card">
      <div className="u-flex u-ac u-jb u-g8 u-wrap">
        <div className="u-flex u-ac u-g8 u-wrap">
          <span
            className={`zw-badge ${isReady ? 'ok' : 'warn'}`}
            data-testid="ffmpeg-status-badge"
          >
            {isReady ? t('ffmpegSetup.readyBadge') : t('ffmpegSetup.missingBadge')}
          </span>
          {isReady && effectiveFfmpeg?.ffmpegPath && (
            <span className="zw-code u-breakall" data-testid="ffmpeg-resolved-path">
              {effectiveFfmpeg.ffmpegPath}
            </span>
          )}
        </div>

        <div className="u-flex u-ac u-g6 u-wrap">
          {!isReady && supported && !isBusy && (
            <button
              type="button"
              className="zw-btn sm pri"
              data-testid="ffmpeg-one-click-btn"
              onClick={handleInstall}
            >
              <ZwIcon name="download" size={13} />
              <span>{phase === 'error' ? t('ffmpegSetup.retryBtn') : t('ffmpegSetup.oneClickBtn')}</span>
            </button>
          )}
          {isBusy && (
            <button
              type="button"
              className="zw-btn sm ghost"
              data-testid="ffmpeg-cancel-btn"
              onClick={handleCancel}
            >
              <ZwIcon name="x" size={13} />
              <span>{t('ffmpegSetup.cancelBtn')}</span>
            </button>
          )}
          <button
            type="button"
            className={`zw-btn sm ${isReady ? 'ghost' : ''}`}
            data-testid="ffmpeg-pick-btn"
            disabled={isBusy}
            onClick={handlePick}
          >
            <ZwIcon name="file-up" size={13} />
            <span>{compact ? t('ffmpegSetup.pickBtn') : t('settings.general.pickFfmpeg')}</span>
          </button>
          <button
            type="button"
            className="zw-btn sm ghost"
            data-testid="ffmpeg-redetect-btn"
            disabled={isBusy || redetecting}
            onClick={handleRedetect}
          >
            <ZwIcon name="refresh-cw" size={13} />
            <span>{t('ffmpegSetup.redetectBtn')}</span>
          </button>
        </div>
      </div>

      {isReady && effectiveFfmpeg?.version && (
        <div className="u-fs11 u-c3 u-breakall" data-testid="ffmpeg-version-text">
          {effectiveFfmpeg.version}
        </div>
      )}

      {isBusy && (
        <div className="u-grid u-g6" data-testid="ffmpeg-progress-box">
          <div className="u-fs12 u-c2" data-testid="ffmpeg-progress-text">{phaseText}</div>
          <div className="zw-prog-track" role="progressbar" aria-valuenow={barPct} aria-valuemin={0} aria-valuemax={100}>
            <div
              className="zw-prog-fill"
              style={{ transform: `scaleX(${Math.max(0.02, barPct / 100)})` }}
            />
          </div>
        </div>
      )}

      {!isBusy && phase === 'cancelled' && !isReady && (
        <div className="u-fs12 u-c3" data-testid="ffmpeg-cancelled-note">
          {t('ffmpegSetup.cancelledNote')}
        </div>
      )}

      {!isBusy && phase === 'error' && !isReady && (
        <div className="u-grid u-g4" data-testid="ffmpeg-error-box">
          <div className="zw-badge warn" style={{ height: 'auto', padding: '6px 10px' }}>
            {t('ffmpegSetup.errorPrefix', { err: installState.error })}
          </div>
          <div className="u-fs12 u-c3">{t('ffmpegSetup.fallbackHint')}</div>
        </div>
      )}

      {!isReady && !supported && (
        <div className="u-fs12 u-c3">{t('ffmpegSetup.unsupportedNote')}</div>
      )}

      {!isReady && supported && (
        <div className="u-grid u-g4 u-fs12 u-c3 u-lh145">
          <div>
            <ZwIcon name="shield-check" size={12} /> {t('ffmpegSetup.sourceSummary')}
          </div>
          <div>{t('ffmpegSetup.securitySummary')}</div>
        </div>
      )}

      {!compact && (
        <>
          {recommendedPath && (
            <div className="zw-note u-breakall">
              {t('ffmpegSetup.privateDirLabel')}
              <span className="zw-code">{recommendedPath}</span>
            </div>
          )}
          <details className="u-fs12 u-c2">
            <summary className="u-ptr u-fw5">{t('ffmpegSetup.manualSummary')}</summary>
            <div className="u-mt6 u-p10 u-r8 u-bg u-bd u-lh16 u-grid u-g4">
              <div>1. {t('ffmpegSetup.manualStep1')}</div>
              <div>2. {t('ffmpegSetup.manualStep2')}</div>
              <div>3. {t('ffmpegSetup.manualStep3')}</div>
            </div>
          </details>
        </>
      )}
    </div>
  );
}
