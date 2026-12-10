import React, { useState, useEffect } from 'react';
import { TIER_PRESETS } from '../../constants.js';
import { ZwIcon } from '../Icons.jsx';
import { renderSwitch } from './settings-shared.jsx';

export default function GeneralPage({
  appState,
  uiPrefs,
  ideLayout,
  t: tProp,
  language = 'zh-CN',
  onApplyTier,
  onSaveUiPrefs,
  onOpenOnboarding,
  onShowToast,
  onClose,
}) {
  const t = typeof tProp === 'function' ? tProp : (k) => k;
  const rawLanguage = uiPrefs?.language || 'zh-CN';
  const activeLanguage = (rawLanguage === 'en-US' || language === 'en-US') ? 'en-US' : 'zh-CN';
  const isWindows = /^win/i.test(String(navigator.platform || '')) || /\.exe$/i.test(String(appState?.ffmpegRecommendedPath || ''));
  const ffmpegBinaryName = isWindows ? 'ffmpeg.exe' : 'ffmpeg';
  const translateThinkingOn = uiPrefs?.agentPrefs?.translateThinkingToZh !== false;
  const defaultOutPath = appState?.defaultOutputBaseDir
    || (appState?.userDataDir ? `${appState.userDataDir}\\outputs` : '应用数据目录/outputs');
  const [outputDir, setOutputDir] = useState(appState?.outputBaseDir || defaultOutPath);
  const [previousDir, setPreviousDir] = useState(appState?.legacyOutputBaseDirs?.[0] || '');
  const [ffmpegStatus, setFfmpegStatus] = useState(() => ({
    ...(appState?.ffmpeg || {}),
    recommendedPath: appState?.ffmpegRecommendedPath
      || (appState?.userDataDir
        ? `${appState.userDataDir}${isWindows ? '\\bin\\ffmpeg.exe' : '/bin/ffmpeg'}`
        : `应用数据目录/bin/${ffmpegBinaryName}`),
  }));
  const [storageNote, setStorageNote] = useState('');
  const [packStatus, setPackStatus] = useState({
    status: 'not_downloaded',
    percent: 0,
    downloadedBytes: 0,
    totalBytes: 37439977,
    currentFile: '',
    diskBytes: 0,
    error: '',
  });

  useEffect(() => {
    const getPack = window.zaowu?.getTranslatorPackStatus || window.zaowuAPI?.getTranslatorPackStatus;
    if (typeof getPack === 'function') {
      Promise.resolve(getPack()).then((st) => {
        if (st && typeof st === 'object') setPackStatus(st);
      }).catch(() => {});
    }
    const sub = window.zaowu?.onTranslatorPackProgress || window.zaowuAPI?.onTranslatorPackProgress;
    if (typeof sub === 'function') {
      return sub((st) => {
        if (st && typeof st === 'object') setPackStatus(st);
      });
    }
    return undefined;
  }, []);

  const handleDownloadPack = async () => {
    const fn = window.zaowu?.downloadTranslatorPack || window.zaowuAPI?.downloadTranslatorPack;
    if (typeof fn !== 'function') return;
    try {
      const res = await fn();
      if (res && typeof res === 'object') setPackStatus(res);
    } catch (err) {
      onShowToast?.(err?.message || '下载本地翻译语言包失败', 'err');
    }
  };

  const handleCancelPack = async () => {
    const fn = window.zaowu?.cancelTranslatorPackDownload || window.zaowuAPI?.cancelTranslatorPackDownload;
    if (typeof fn !== 'function') return;
    try {
      const res = await fn();
      if (res && typeof res === 'object') setPackStatus(res);
    } catch {}
  };

  const handleRemovePack = async () => {
    const fn = window.zaowu?.removeTranslatorPack || window.zaowuAPI?.removeTranslatorPack;
    if (typeof fn !== 'function') return;
    try {
      const res = await fn();
      if (res && typeof res === 'object') setPackStatus(res);
      onShowToast?.('已删除本地离线翻译语言包', 'info');
    } catch (err) {
      onShowToast?.(err?.message || '删除翻译语言包失败', 'err');
    }
  };

  const handleToggleTranslateThinking = (nextVal) => {
    onSaveUiPrefs?.({ agentPrefs: { translateThinkingToZh: nextVal } });
    if (nextVal && (packStatus?.status === 'not_downloaded' || packStatus?.status === 'error')) {
      onShowToast?.('开始下载免费本地翻译语言包（约 36 MB）', 'info');
      handleDownloadPack();
    }
  };

  useEffect(() => {
    if (appState?.outputBaseDir) setOutputDir(appState.outputBaseDir);
    else setOutputDir(defaultOutPath);
  }, [appState?.outputBaseDir, defaultOutPath]);

  useEffect(() => {
    const getStatus = window.zaowu?.getFfmpegStatus || window.zaowuAPI?.getFfmpegStatus;
    if (!getStatus) return;
    Promise.resolve(getStatus()).then((res) => {
      if (res && typeof res === 'object') setFfmpegStatus(res);
    }).catch(() => {});
  }, [appState?.ffmpeg?.ffmpegPath, appState?.ffmpeg?.ok]);

  const handlePickOutputDir = async () => {
    const fn = window.zaowu?.pickOutputDir || window.zaowuAPI?.pickOutputDir;
    if (!fn) {
      onShowToast?.('当前为浏览器预览环境，请在桌面端选择产物保存位置', 'info');
      return;
    }
    try {
      const res = await fn();
      if (!res || res.canceled) return;
      if (res.ok === false) {
        onShowToast?.(res.error || '所选目录不可写，请更换本机目录', 'err');
        return;
      }
      if (res.previousDir) setPreviousDir(res.previousDir);
      if (res.path) setOutputDir(res.path);
      setStorageNote(res.note || '修改后旧产物仍保留在原位置，不会自动迁移。');
      onShowToast?.('产物保存位置已更新，旧产物仍保留在原位置', 'ok');
    } catch (err) {
      onShowToast?.(err?.message || '切换产物目录失败', 'err');
    }
  };

  const handleResetOutputDir = async () => {
    const fn = window.zaowu?.resetOutputDir || window.zaowuAPI?.resetOutputDir;
    if (!fn) {
      onShowToast?.('当前为浏览器预览环境，无法重置本机产物目录', 'info');
      return;
    }
    try {
      const res = await fn();
      if (res?.previousDir) setPreviousDir(res.previousDir);
      if (res?.path) setOutputDir(res.path);
      setStorageNote(res?.note || '已恢复默认产物目录，旧位置产物保留不变。');
      onShowToast?.('已恢复默认产物保存位置', 'ok');
    } catch (err) {
      onShowToast?.(err?.message || '恢复默认目录失败', 'err');
    }
  };

  const handleOpenLegacyOutputDir = async () => {
    const fn = window.zaowu?.openLegacyOutputDir
      || window.zaowuAPI?.openLegacyOutputDir
      || window.zaowuAPI?.openDataDir;
    if (!fn) {
      onShowToast?.('当前为浏览器预览环境，无法打开本地文件夹', 'info');
      return;
    }
    try {
      await fn(previousDir ? { dir: previousDir } : {});
    } catch (err) {
      onShowToast?.(err?.message || '打开原位置失败', 'err');
    }
  };

  const handlePickFfmpeg = async () => {
    const fn = window.zaowu?.pickFfmpegPath || window.zaowuAPI?.pickFfmpegPath || window.zaowuAPI?.pickFfmpeg;
    if (!fn) {
      onShowToast?.('当前为浏览器预览环境，请在桌面端选择 FFmpeg 可执行文件', 'info');
      return;
    }
    try {
      const res = await fn();
      if (!res || res.canceled) return;
      if (res.ok === false) {
        onShowToast?.(res.error || '所选文件不是有效的 FFmpeg 可执行文件', 'err');
        return;
      }
      if (res.ffmpeg) {
        setFfmpegStatus((prev) => ({ ...prev, ...res.ffmpeg }));
      } else {
        const getStatus = window.zaowu?.getFfmpegStatus || window.zaowuAPI?.getFfmpegStatus;
        const fresh = await getStatus?.().catch(() => null);
        if (fresh) setFfmpegStatus(fresh);
      }
      onShowToast?.('已绑定本机 FFmpeg 可执行文件', 'ok');
    } catch (err) {
      onShowToast?.(err?.message || '选择 FFmpeg 失败', 'err');
    }
  };

  const isEn = activeLanguage === 'en-US';
  return (
    <div>
      <h3>{t('settings.general.title')}</h3>
      <div className="sub">{t('settings.general.sub')}</div>

      <h4><ZwIcon name="arrow-left-right" size={15} />{t('settings.lang.section')}</h4>
      <div className="zw-srow">
        <div className="l">
          <b>{t('settings.lang.label')}</b>
          <span>{t('settings.lang.desc')}</span>
        </div>
        <div className="r">
          <div className="zw-seg">
            <button
              type="button"
              data-testid="lang-switch-system"
              className={rawLanguage === 'system' ? 'on' : ''}
              onClick={() => onSaveUiPrefs?.({ language: 'system' })}
            >
              {t('settings.lang.system')}
            </button>
            <button
              type="button"
              data-testid="lang-switch-zh"
              className={rawLanguage === 'zh-CN' ? 'on' : ''}
              onClick={() => onSaveUiPrefs?.({ language: 'zh-CN' })}
            >
              {t('settings.lang.zh')}
            </button>
            <button
              type="button"
              data-testid="lang-switch-en"
              className={rawLanguage === 'en-US' ? 'on' : ''}
              onClick={() => onSaveUiPrefs?.({ language: 'en-US' })}
            >
              {t('settings.lang.en')}
            </button>
          </div>
        </div>
      </div>

      {isEn ? (
        <div className="zw-note u-mt6 u-mb12" data-testid="translate-thinking-en-hint">
          Thinking translation is available when UI language is Simplified Chinese.
        </div>
      ) : (
        <>
          <div className="zw-srow">
            <div className="l">
              <b>{t('settings.lang.translateTitle')}</b>
              <span>{t('settings.lang.translateDesc')}</span>
            </div>
            <div className="r" data-testid="translate-thinking-switch-wrap">
              {renderSwitch(translateThinkingOn, handleToggleTranslateThinking)}
            </div>
          </div>

          <div className="zw-box zw-pack-card" data-testid="translator-pack-card">
            {(() => {
              const st = packStatus?.status || 'not_downloaded';
              const pct = Math.max(0, Math.min(100, Number(packStatus?.percent) || 0));
              const dlMb = ((Number(packStatus?.downloadedBytes) || 0) / (1024 * 1024)).toFixed(1);
              const totalMb = ((Number(packStatus?.totalBytes) || 37439977) / (1024 * 1024)).toFixed(1);
              const diskMb = Math.max(1, Math.round((Number(packStatus?.diskBytes) || 57000000) / (1024 * 1024)));

              if (st === 'downloading') {
                return (
                  <>
                    <div className="u-flex u-ac u-jb u-g8 u-wrap">
                      <span className="u-fs12 u-c2" data-testid="translator-pack-downloading">
                        正在下载本地翻译语言包 {pct}%（{dlMb} / {totalMb} MB）
                      </span>
                      <button
                        type="button"
                        className="zw-btn sm ghost"
                        data-testid="translator-pack-cancel-btn"
                        onClick={handleCancelPack}
                      >
                        取消
                      </button>
                    </div>
                    <div className="zw-prog-track u-mt8" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                      <div
                        className="zw-prog-fill"
                        style={{ transform: `scaleX(${Math.max(0.02, pct / 100)})` }}
                      />
                    </div>
                  </>
                );
              }

              if (st === 'ready') {
                return (
                  <div className="u-flex u-ac u-jb u-g8 u-wrap">
                    <span className="zw-badge ok" data-testid="translator-pack-ready">
                      翻译语言包已就绪（{diskMb} MB · 纯本地 0 额度）
                    </span>
                    <button
                      type="button"
                      className="zw-btn sm ghost"
                      data-testid="translator-pack-remove-btn"
                      onClick={handleRemovePack}
                    >
                      删除语言包
                    </button>
                  </div>
                );
              }

              if (st === 'error') {
                return (
                  <div className="u-flex u-ac u-jb u-g8 u-wrap">
                    <span className="zw-badge warn" data-testid="translator-pack-error">
                      离线包下载受阻：{packStatus?.error || '网络连接异常'}
                    </span>
                    <button
                      type="button"
                      className="zw-btn sm pri"
                      data-testid="translator-pack-retry-btn"
                      onClick={handleDownloadPack}
                    >
                      重试下载
                    </button>
                  </div>
                );
              }

              return (
                <div className="u-flex u-ac u-jb u-g8 u-wrap">
                  <span className="u-fs12 u-c3" data-testid="translator-pack-not-downloaded">
                    未下载 · 英译中语言包（约 36 MB · 永久免费离线）
                  </span>
                  <button
                    type="button"
                    className="zw-btn sm pri"
                    data-testid="translator-pack-download-btn"
                    onClick={handleDownloadPack}
                  >
                    下载翻译语言包
                  </button>
                </div>
              );
            })()}
          </div>
        </>
      )}

      <h4><ZwIcon name="layers" size={15} />{t('settings.general.tiers')}</h4>
      <div className="zw-tiersc">
        {Object.values(TIER_PRESETS).map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={`zw-tierc${uiPrefs?.tier === preset.id ? ' on' : ''}`}
            onClick={() => onApplyTier?.(preset.id)}
          >
            <span className="zw-badge">{t(`tier.${preset.id}.badge`)}</span>
            <b>{t(`tier.${preset.id}.name`)}</b>
            <span>{t(`tier.${preset.id}.subtitle`)}</span>
          </button>
        ))}
      </div>

      <h4><ZwIcon name="folder-open" size={15} />{t('settings.general.outputDir')}</h4>
      <div className="zw-box">
        <div className="u-flex u-ac u-g8 u-wrap">
          <span className="u-fs12 u-c3">{t('settings.general.currentDir')}</span>
          <span className="zw-code u-f1 u-minw0 u-breakall">{outputDir}</span>
        </div>
        <div className="u-flex u-ac u-g6 u-wrap u-mt10">
          <button type="button" className="zw-btn sm pri" onClick={handlePickOutputDir}>
            <ZwIcon name="folder" size={13} />
            <span>{t('settings.general.pickDir')}</span>
          </button>
          <button type="button" className="zw-btn sm ghost" onClick={handleResetOutputDir}>
            <ZwIcon name="rotate-ccw" size={13} />
            <span>{t('settings.general.resetDir')}</span>
          </button>
          <button type="button" className="zw-btn sm" onClick={handleOpenLegacyOutputDir}>
            <ZwIcon name="folder-open" size={13} />
            <span>{t('settings.general.openLegacyDir')}</span>
          </button>
        </div>
        <div className="zw-note u-mt8">
          {isEn
            ? 'Previous outputs remain at the original location without automatic migration.'
            : '修改后旧产物仍保留在原位置，不会自动迁移。'}
          {storageNote && storageNote !== '修改后旧产物仍保留在原位置，不会自动迁移。' ? ` ${storageNote}` : ''}
        </div>
      </div>

      <h4><ZwIcon name="clapperboard" size={15} />{t('settings.general.ffmpegTitle')}</h4>
      <div className="zw-box">
        <div className="u-flex u-ac u-jb u-g8 u-wrap">
          <div className="u-flex u-ac u-g8 u-wrap">
            <span className={`zw-badge ${ffmpegStatus?.ok ? 'ok' : 'warn'}`}>
              {ffmpegStatus?.ok ? t('settings.general.ffmpegOk') : t('settings.general.ffmpegMissing')}
            </span>
            {ffmpegStatus?.ffmpegPath && (
              <span className="zw-code u-breakall">{ffmpegStatus.ffmpegPath}</span>
            )}
          </div>
          <button type="button" className="zw-btn sm pri" onClick={handlePickFfmpeg}>
            <ZwIcon name="file-up" size={13} />
            <span>{t('settings.general.pickFfmpeg')}</span>
          </button>
        </div>
        <div className="zw-note u-mt8 u-breakall">
          {isEn ? 'Recommended path: ' : '应用数据目录推荐存放路径：'}
          <span className="zw-code">{ffmpegStatus?.recommendedPath || '应用数据目录\\bin\\ffmpeg.exe'}</span>
        </div>
        <details className="u-mt8 u-fs12 u-c2">
          <summary className="u-ptr u-fw5">{isEn ? 'Show FFmpeg setup guide' : '展开 FFmpeg 手动安装指引'}</summary>
          <div className="u-mt6 u-p10 u-r8 u-bg u-bd u-lh16">
            {isEn ? (
              <>
                <div>1. To keep the installer lightweight, ZaoWu does not bundle third-party binaries.</div>
                <div>2. Download static release essentials from FFmpeg official releases and extract the <span className="zw-code">ffmpeg</span> executable.</div>
                <div>3. Place it in the recommended folder above or click &quot;{t('settings.general.pickFfmpeg')}&quot; to bind it.</div>
              </>
            ) : (
              <>
                <div>1. 为保持安装包精简，造物不内置也不自动下载第三方二进制程序。</div>
                <div>2. 请自行前往 FFmpeg 官方发布页下载静态构建压缩包，解压获取 <span className="zw-code">ffmpeg</span> 可执行文件。</div>
                <div>3. 将其放入上方推荐路径（软件启动会自动探测），或直接点击「{t('settings.general.pickFfmpeg')}」手动绑定。</div>
              </>
            )}
          </div>
        </details>
      </div>

      <div className="zw-srow u-mt12">
        <div className="l">
          <b>{t('settings.general.onboarding')}</b>
          <span>{t('settings.general.onboardingDesc')}</span>
        </div>
        <div className="r">
          <button
            type="button"
            className="zw-btn sm"
            onClick={() => { onClose?.(); onOpenOnboarding?.(); }}
          >
            <ZwIcon name="rotate-ccw" size={13} />
            <span>{t('settings.general.reopenOnboarding')}</span>
          </button>
        </div>
      </div>

      <div className="zw-srow">
        <div className="l">
          <b>{t('settings.general.hints')}</b>
          <span>{t('settings.general.hintsDesc')}</span>
        </div>
        <div className="r">
          <span className="zw-note u-ml4">{t('settings.general.noMoreHints')}</span>
          {renderSwitch(Boolean(uiPrefs?.muteHints), (v) => onSaveUiPrefs?.({ muteHints: v }))}
          <button
            type="button"
            className="zw-btn sm ghost"
            onClick={() => {
              onSaveUiPrefs?.({ muteHints: false, dismissedHints: [] });
              onShowToast?.(isEn ? 'Contextual hints reset' : '已重置全部功能微提示', 'ok');
            }}
          >
            {t('settings.general.resetHints')}
          </button>
        </div>
      </div>

      <div className="zw-srow">
        <div className="l">
          <b>{t('settings.general.startup')}</b>
          <span>{t('settings.general.startupDesc')}</span>
        </div>
        <div className="r">
          <div className="zw-seg">
            <button
              type="button"
              className={(ideLayout.startupView || 'last') === 'last' ? 'on' : ''}
              onClick={() => onSaveUiPrefs?.({ ideLayout: { startupView: 'last' } })}
            >
              {t('settings.general.startupLast')}
            </button>
            <button
              type="button"
              className={ideLayout.startupView === 'new' ? 'on' : ''}
              onClick={() => onSaveUiPrefs?.({ ideLayout: { startupView: 'new' } })}
            >
              {t('settings.general.startupNew')}
            </button>
          </div>
        </div>
      </div>

      <div className="zw-srow">
        <div className="l">
          <b>{t('settings.general.version')}</b>
          <span>{t('app.brand')} {appState?.appVersion || '0.0.2'}</span>
        </div>
        <div className="r">
          <span className="zw-badge">{activeLanguage === 'en-US' ? 'Installed' : '已安装'}</span>
        </div>
      </div>
    </div>
  );
}
