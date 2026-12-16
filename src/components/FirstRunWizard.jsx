import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ZwIcon } from './Icons.jsx';
import FfmpegSetupCard from './FfmpegSetupCard.jsx';
import {
  ONBOARDING_STEPS,
  DEFAULT_TEMPLATE_FILE,
  createOnboardingState,
  goToStep,
  nextStep,
  prevStep,
  summarizeProbe,
  assessFirstRunReadiness,
  findTemplateItem,
  isTemplateLoaded,
  summarizeRun,
  collectRunArtifacts,
} from '../../shared/onboarding-plan.cjs';
import { explainError } from '../../shared/error-explain.cjs';
import { partitionTemplateItems, FEATURED_TEMPLATE_FILE } from '../../shared/template-catalog.cjs';
import { useI18n } from '../hooks/useI18n.js';

const PANEL_STYLE = {
  width: 'min(780px, 94vw)',
  maxHeight: '90vh',
  overflow: 'auto',
};

const ROW_STYLE = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: 12,
  padding: '10px 0',
  borderBottom: '1px solid var(--line)',
};

const CODE_STYLE = {
  display: 'inline-block',
  padding: '2px 7px',
  borderRadius: 6,
  background: 'var(--line)',
  fontFamily: 'var(--mono, ui-monospace, monospace)',
  fontSize: 12,
};

function stepBadgeStyle(active, done) {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    padding: '6px 10px',
    borderRadius: 999,
    fontSize: 12,
    fontWeight: 600,
    border: '1px solid var(--line)',
    background: active ? 'var(--accent-weak)' : 'transparent',
    color: done ? 'var(--accent)' : 'var(--text-2)',
  };
}

export default function FirstRunWizard({
  open,
  settingsOpen = false,
  appState,
  slots,
  workflowItems,
  activeSop,
  activePath,
  runState,
  language = 'zh-CN',
  onLoadTemplate,
  onStartRun,
  onResumeReview,
  onCancelRun,
  onOpenSettings,
  onOpenMarket,
  onOpenSandbox,
  onStateChange,
  onShowToast,
  onDone,
}) {
  const { t, isEn } = useI18n(language);
  const [state, setState] = useState(() => createOnboardingState());
  const [probeData, setProbeData] = useState(null);
  const [probeBusy, setProbeBusy] = useState(false);
  const [probeError, setProbeError] = useState('');
  const [runStartedAt, setRunStartedAt] = useState(0);
  const [nowTick, setNowTick] = useState(Date.now());
  const [deliveryBusy, setDeliveryBusy] = useState(false);
  const [deliveryResult, setDeliveryResult] = useState(null);
  const [deliveryError, setDeliveryError] = useState('');
  const [reviewBusy, setReviewBusy] = useState(false);
  const [showMoreTemplates, setShowMoreTemplates] = useState(false);
  const probeRequestedRef = useRef(false);
  const prevSettingsOpenRef = useRef(false);

  const formatSeconds = useCallback((ms) => {
    if (!ms) return t('onboarding.sec0');
    const sec = Math.round(ms / 1000);
    if (sec < 60) return t('onboarding.sec', { n: sec });
    return t('onboarding.minSec', { m: Math.floor(sec / 60), s: sec % 60 });
  }, [t]);

  const runInfo = useMemo(() => summarizeRun(runState), [runState]);
  const loaded = isTemplateLoaded(activeSop, activePath);
  const templateItem = useMemo(
    () => findTemplateItem(workflowItems),
    [workflowItems],
  );
  const templatePartition = useMemo(
    () => partitionTemplateItems((Array.isArray(workflowItems) ? workflowItems : []).filter((w) => w && w.ok && w.sop)),
    [workflowItems],
  );
  const featuredItem = templatePartition.featured || templateItem;
  const featuredIsRecommended = Boolean(templatePartition.featured);
  const rowCount = Array.isArray(activeSop?.nodes) ? activeSop.nodes.length : 0;

  const errorCard = useMemo(() => {
    if (runInfo.phase !== 'error') return null;
    return explainError({
      message: runInfo.error || t('onboarding.modelCallFailed'),
      providerName: appState?.provider?.name || '',
      baseUrl: appState?.provider?.baseUrl || '',
    });
  }, [runInfo.phase, runInfo.error, appState, t]);

  const modelPathText = useMemo(() => {
    const bindings = appState?.slotBindings || {};
    const parts = [];
    const llm = bindings.llm?.modelId || slots?.llm || '';
    const image = bindings.image?.modelId || slots?.image || '';
    const tts = bindings.tts?.modelId || slots?.tts || '';
    if (llm) parts.push(t('onboarding.modelBrain', { model: llm }));
    if (image) parts.push(t('onboarding.modelImage', { model: image }));
    if (tts) parts.push(t('onboarding.modelVoice', { model: tts }));
    return parts.length ? parts.join(' · ') : t('onboarding.localFallback');
  }, [appState, slots, t]);

  const artifactList = useMemo(() => collectRunArtifacts(runState), [runState]);
  const completedMp4Path = useMemo(() => {
    const outputs = runState?.nodeOutputs && typeof runState.nodeOutputs === 'object' ? runState.nodeOutputs : {};
    for (const output of Object.values(outputs)) {
      if (output && typeof output === 'object' && typeof output.mp4Path === 'string' && output.mp4Path.trim()) {
        return output.mp4Path.trim();
      }
    }
    return '';
  }, [runState]);
  const hasComposeNode = useMemo(
    () => (Array.isArray(activeSop?.nodes) ? activeSop.nodes : []).some((n) => n && n.kind === 'compose'),
    [activeSop],
  );
  const completedWithoutFilm = runInfo.phase === 'completed' && hasComposeNode && !completedMp4Path;
  const readiness = useMemo(() => assessFirstRunReadiness({
    ffmpegOk: appState?.ffmpeg ? appState.ffmpeg.ok === true : null,
    llmConfigured: Boolean(appState?.slotBindings?.llm?.modelId || slots?.llm),
    ttsConfigured: Boolean(appState?.slotBindings?.tts?.modelId || slots?.tts),
  }), [appState, slots]);
  const gateLabels = useMemo(() => readiness.blockingMissing.map((id) => (
    id === 'ffmpeg' ? t('onboarding.gateFfmpeg') : t('onboarding.gateLlm')
  )), [readiness.blockingMissing, t]);
  const runSeconds = runStartedAt
    ? formatSeconds((runInfo.phase === 'running' ? nowTick : Date.now()) - runStartedAt)
    : t('onboarding.sec0');

  const runProbe = useCallback(async () => {
    setProbeBusy(true);
    setProbeError('');
    try {
      if (!window.zaowuAPI?.probeOnboarding) {
        setProbeError(t('onboarding.detectUnsupported'));
        return;
      }
      const data = await window.zaowuAPI.probeOnboarding();
      if (!data?.ok) {
        setProbeError(data?.error || t('onboarding.detectFailed'));
        return;
      }
      setProbeData(summarizeProbe(data));
    } catch (err) {
      setProbeError(t('onboarding.detectFailedDetail', { err: err?.message || err }));
    } finally {
      setProbeBusy(false);
    }
  }, [t]);

  useEffect(() => {
    if (!open) {
      probeRequestedRef.current = false;
      return;
    }
    setState(createOnboardingState());
    setProbeData(null);
    setProbeError('');
    setDeliveryResult(null);
    setDeliveryError('');
    setRunStartedAt(0);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (probeRequestedRef.current) return;
    probeRequestedRef.current = true;
    runProbe();
  }, [open, runProbe]);

  useEffect(() => {
    const wasOpen = prevSettingsOpenRef.current;
    prevSettingsOpenRef.current = Boolean(settingsOpen);
    if (open && wasOpen && !settingsOpen) {
      runProbe();
    }
  }, [open, settingsOpen, runProbe]);

  useEffect(() => {
    if (!open) return undefined;
    if (runInfo.phase !== 'running' && runInfo.phase !== 'waiting_review') return undefined;
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [open, runInfo.phase]);

  const handleStartRun = useCallback(() => {
    if (!readiness.canRunReal) {
      onShowToast?.(t('onboarding.gateBlockedToast'), 'info');
      return;
    }
    setRunStartedAt(Date.now());
    setNowTick(Date.now());
    onStartRun?.({ localTtsOnly: readiness.localTtsOnly });
  }, [onStartRun, readiness.canRunReal, readiness.localTtsOnly, onShowToast, t]);

  const handleApproveReview = useCallback(async () => {
    setReviewBusy(true);
    try {
      await onResumeReview?.(runInfo.reviewPending?.output || undefined);
    } finally {
      setReviewBusy(false);
    }
  }, [onResumeReview, runInfo.reviewPending?.output]);

  const handleLoadTemplate = useCallback((itemOverride = null) => {
    const item = (itemOverride && itemOverride.filePath) ? itemOverride : featuredItem;
    if (!item) {
      onShowToast?.(t('onboarding.templateMissingToast'), 'err');
      return;
    }
    onLoadTemplate?.(item);
    setState((prev) => ({
      ...goToStep(prev, 3),
      template: { status: 'loaded', filePath: item.filePath || '', error: '' },
    }));
  }, [featuredItem, onLoadTemplate, onShowToast, t]);

  const handleExport = useCallback(async (demo = false) => {
    if (!demo && (runInfo.phase === 'running' || runInfo.phase === 'waiting_review')) {
      setDeliveryError(t('onboarding.exportWaitHint'));
      return;
    }
    const filePath = activePath || templateItem?.filePath || '';
    if (!filePath) {
      setDeliveryError(t('onboarding.noFile'));
      return;
    }
    if (!window.zaowuAPI?.exportSopDeliveryPackage) {
      setDeliveryError(t('onboarding.exportUnsupported'));
      return;
    }
    setDeliveryBusy(true);
    setDeliveryError('');
    setDeliveryResult(null);
    try {
      const versions = await window.zaowuAPI.listSopVersions?.({ filePath });
      if (!versions?.ok || !Array.isArray(versions.versions) || versions.versions.length === 0) {
        const snap = await window.zaowuAPI.snapshotSopVersion?.({
          filePath,
          note: demo ? t('onboarding.snapshotNoteDemo') : t('onboarding.snapshotNoteRun'),
          createdBy: t('onboarding.createdBy'),
        });
        if (snap && snap.ok === false) throw new Error(snap.error || t('onboarding.snapshotFailed'));
      }
      const baseTitle = activeSop?.meta?.name || t('onboarding.filmTitle');
      const res = await window.zaowuAPI.exportSopDeliveryPackage({
        filePath,
        projectTitle: demo ? `${baseTitle} (${t('onboarding.demoSample')})` : baseTitle,
        artifacts: demo ? [] : collectRunArtifacts(runState),
        demoMode: demo === true,
        ffmpegMissing: appState?.ffmpeg?.ok === false,
        locale: isEn ? 'en-US' : 'zh-CN',
      });
      if (!res?.ok) throw new Error(res?.error || t('onboarding.exportFailed'));
      setDeliveryResult({ ...res, demoMode: demo === true });
      onShowToast?.(
        demo ? t('onboarding.demoToast') : t('onboarding.exportToast'),
        'ok',
      );
    } catch (err) {
      setDeliveryError(err?.message || String(err));
    } finally {
      setDeliveryBusy(false);
    }
  }, [activePath, templateItem, activeSop, runState, runInfo.phase, onShowToast, appState, t]);

  if (!open) return null;

  const runInProgress = runInfo.phase === 'running' || runInfo.phase === 'waiting_review';

  const step = Number(state.step) || 1;
  const route = probeData?.route || null;
  const needsSetup = route && !route.ready;

  return (
    <div className="zw-ov" data-state="open" role="dialog" aria-modal={settingsOpen ? 'false' : 'true'} aria-hidden={settingsOpen ? 'true' : undefined} aria-label={t('onboarding.title')}>
      <div className="zw-big" style={PANEL_STYLE}>
        <div className="zw-big-h">
          <ZwIcon name="sparkles" size={20} />
          <b>{t('onboarding.title')}</b>
          <span>{t('onboarding.subtitle')}</span>
          <span className="sp" />
          <button type="button" className="zw-ib" onClick={onDone} title={t('onboarding.skip')}>
            <ZwIcon name="x" size={18} />
          </button>
        </div>

        <div className="zw-big-b u-grid u-g14">
          <div className="u-flex u-ac u-g8 u-wrap">
            {ONBOARDING_STEPS.map((item, idx) => (
              <React.Fragment key={item.id}>
                <span style={stepBadgeStyle(step === item.index, step > item.index)}>
                  <ZwIcon name={step > item.index ? 'circle-check' : 'circle-dashed'} size={13} />
                  {item.index}. {t(`onboarding.step${item.index}`)}
                </span>
                {idx < ONBOARDING_STEPS.length - 1 && <ZwIcon name="chevron-right" size={13} />}
              </React.Fragment>
            ))}
          </div>

          {step === 1 && (
            <>
              <div className="zw-note">
                {t('onboarding.probeNote')}
              </div>
              <div className="u-fs12 u-c3 u-lh145">
                {t('onboarding.audienceNote')}
              </div>

              <div className="u-bd u-r14 u-p16 u-grid u-g10">
                <div style={ROW_STYLE}>
                  <ZwIcon name="cpu" size={16} />
                  <div className="u-f1">
                    <b>{t('onboarding.localOllama')}</b>
                    <div className="u-fs12 u-c3">
                      {probeBusy ? t('onboarding.detecting') : probeData?.ollama.online
                        ? (probeData.ollama.modelCount > 0
                          ? t('onboarding.connected', { count: probeData.ollama.modelCount, ms: probeData.ollama.elapsedMs })
                          : t('onboarding.ollamaZeroModels'))
                        : (isEn ? t('onboarding.ollamaOffline') : (probeData?.ollama.error || t('onboarding.notProbed')))}
                    </div>
                  </div>
                  <span className={`zw-badge ${probeData?.ollama.online && probeData.ollama.modelCount > 0 ? 'ok' : (probeData?.ollama.online ? 'warn' : '')}`}>
                    {probeData?.ollama.online
                      ? (probeData.ollama.modelCount > 0 ? t('onboarding.ready') : t('onboarding.needModel'))
                      : t('onboarding.notFound')}
                  </span>
                </div>

                <div style={ROW_STYLE}>
                  <ZwIcon name="key" size={16} />
                  <div className="u-f1">
                    <b>{t('onboarding.savedKeys')}</b>
                    <div className="u-fs12 u-c3">
                      {probeData?.providers.hasKey
                        ? t('onboarding.keysConfigured', {
                          count: probeData.providers.count,
                          name: probeData.providers.activeName
                            ? t('onboarding.keysConfiguredName', { name: probeData.providers.activeName })
                            : '',
                        })
                        : t('onboarding.noKey')}
                    </div>
                  </div>
                  <div className="u-flex u-ac u-g6">
                    {onOpenSettings && (
                      <button type="button" className="zw-btn sm ghost" onClick={() => onOpenSettings('model')}>
                        <ZwIcon name="settings" size={13} />
                        {t('onboarding.openModelHub')}
                      </button>
                    )}
                    <span className={`zw-badge ${probeData?.providers.hasKey ? 'ok' : ''}`}>
                      {probeData?.providers.hasKey ? t('onboarding.configured') : t('onboarding.notConfigured')}
                    </span>
                  </div>
                </div>

                <div style={ROW_STYLE} data-testid="onboarding-ffmpeg-row">
                  <ZwIcon name="film" size={16} />
                  <div className="u-f1 u-grid u-g8">
                    <div>
                      <b>{t('onboarding.ffmpegRowTitle')}</b>
                      <div className="u-fs12 u-c3">
                        {appState?.ffmpeg?.ok
                          ? t('onboarding.ffmpegRowReady')
                          : t('onboarding.ffmpegRowMissing')}
                      </div>
                    </div>
                    {appState?.ffmpeg?.ok === false && (
                      <FfmpegSetupCard
                        appState={appState}
                        language={language}
                        compact
                        onStateChange={onStateChange}
                        onShowToast={onShowToast}
                      />
                    )}
                  </div>
                  <span className={`zw-badge ${appState?.ffmpeg?.ok ? 'ok' : (appState?.ffmpeg?.ok === false ? 'warn' : '')}`}>
                    {appState?.ffmpeg?.ok
                      ? t('onboarding.gateOk')
                      : (appState?.ffmpeg?.ok === false ? t('onboarding.gateMissing') : t('onboarding.gateDetecting'))}
                  </span>
                </div>

                <div className="u-fs12 u-c3">
                  {isEn ? t('onboarding.routeHint') : (route?.headline || t('onboarding.pathHint'))}
                  {!isEn && needsSetup ? t('onboarding.pathPick') : ''}
                </div>

                {needsSetup && (
                  <div className="u-grid u-g8">
                    <div className="u-bd u-r12 u-p12">
                      <b className="u-fs13">{t('onboarding.pathA')}</b>
                      <div className="u-fs12 u-c3 u-mt4">
                        {t('onboarding.pathACommand', { cmd: 'ollama pull qwen2.5:7b' })}
                      </div>
                      {probeData?.ollama?.online && (probeData.ollama.models || []).length === 0 && (
                        <div className="u-grid u-g6 u-mt8">
                          <div className="u-fs12 u-cwarn u-lh145">{t('onboarding.ollamaNoModel')}</div>
                          <div>
                            <button
                              type="button"
                              className="zw-btn sm ghost"
                              onClick={async () => {
                                try {
                                  await navigator.clipboard.writeText('ollama pull qwen2.5:7b');
                                  onShowToast?.(t('onboarding.commandCopied'), 'ok');
                                } catch {
                                  onShowToast?.('ollama pull qwen2.5:7b', 'ok');
                                }
                              }}
                            >
                              <ZwIcon name="copy" size={13} />
                              {t('onboarding.copyCommand')}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                    <div className="u-bd u-r12 u-p12">
                      <b className="u-fs13">{t('onboarding.pathB')}</b>
                      <div className="u-fs12 u-c3 u-mt4">
                        {t('onboarding.pathBDesc')}
                      </div>
                      <button type="button" className="zw-btn sm ghost u-mt8" onClick={() => onOpenSettings?.('model')}>
                        <ZwIcon name="settings" size={13} />
                        {t('onboarding.openModelHub')}
                      </button>
                    </div>
                  </div>
                )}

                {probeError && <div className="zw-badge warn" style={{ height: 'auto', padding: '8px 10px' }}>{probeError}</div>}

                <div className="u-flex u-g8">
                  <button type="button" className="zw-btn sm" onClick={runProbe} disabled={probeBusy}>
                    <ZwIcon name="refresh-cw" size={13} />
                    {probeBusy ? t('onboarding.detectingShort') : t('onboarding.redetect')}
                  </button>
                  <span className="sp" />
                  <button type="button" className="zw-btn pri" onClick={() => setState((prev) => nextStep(prev))}>
                    {t('onboarding.nextLoad')}
                    <ZwIcon name="arrow-right" size={14} />
                  </button>
                </div>
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <div className="u-bd u-r14 u-p16 u-grid u-g10" data-testid="onboarding-featured-template" style={{ borderColor: featuredIsRecommended ? 'var(--accent)' : undefined }}>
                <div className="u-flex u-ac u-g8 u-wrap">
                  <ZwIcon name="clapperboard" size={18} />
                  <b>{featuredIsRecommended ? t('onboarding.featuredName') : (templateItem?.sop?.meta?.name || t('onboarding.templateName'))}</b>
                  <span className="sp" />
                  {featuredIsRecommended && <span className="zw-badge acc">{t('onboarding.featuredBadge')}</span>}
                  <span className={`zw-badge ${loaded ? 'ok' : ''}`}>{loaded ? t('onboarding.loaded') : t('onboarding.notLoaded')}</span>
                </div>
                <div className="u-fs12 u-c3">
                  {featuredIsRecommended ? t('onboarding.featuredDesc') : (templateItem?.sop?.meta?.description || t('onboarding.templateDesc'))}
                </div>
                <div className="u-fs12 u-c3">
                  {t('onboarding.fileName')}<span style={CODE_STYLE}>{featuredItem?.fileName || (featuredIsRecommended ? FEATURED_TEMPLATE_FILE : DEFAULT_TEMPLATE_FILE)}</span>
                  {rowCount > 0 ? t('onboarding.stepsCount', { count: rowCount }) : ''}
                </div>
                {!featuredItem && (
                  <div className="zw-badge warn" style={{ height: 'auto', padding: '8px 10px' }}>
                    {t('onboarding.templateMissing')}
                  </div>
                )}
                <div className="u-flex u-g8 u-wrap">
                  <button type="button" className="zw-btn ghost" onClick={() => setState((prev) => prevStep(prev))}>
                    <ZwIcon name="chevron-left" size={14} />
                    {t('onboarding.prev')}
                  </button>
                  <span className="sp" />
                  {onOpenSandbox && (
                    <button type="button" className="zw-btn sm ghost" onClick={onOpenSandbox} data-testid="onboarding-sandbox-btn">
                      <ZwIcon name="play" size={13} />
                      {t('onboarding.sandboxBtn')}
                    </button>
                  )}
                  <button type="button" className="zw-btn sm ghost" onClick={onOpenMarket}>
                    {t('onboarding.openMarket')}
                  </button>
                  <button type="button" className="zw-btn pri" onClick={() => handleLoadTemplate()} disabled={!featuredItem} data-testid="onboarding-load-featured-btn">
                    <ZwIcon name="play" size={13} />
                    {t('onboarding.loadFeatured')}
                  </button>
                </div>
                {templatePartition.others.length > 0 && (
                  <div className="u-grid u-g6">
                    <button
                      type="button"
                      className="zw-btn sm ghost"
                      onClick={() => setShowMoreTemplates((v) => !v)}
                      style={{ justifySelf: 'start' }}
                      data-testid="onboarding-more-templates-btn"
                    >
                      <ZwIcon name={showMoreTemplates ? 'chevron-down' : 'chevron-right'} size={13} />
                      {t('onboarding.moreTemplates')}{t('onboarding.moreCount', { count: templatePartition.others.length })}
                    </button>
                    {showMoreTemplates && (
                      <div className="u-grid u-g6" data-testid="onboarding-more-templates-list">
                        {templatePartition.others.map((item) => (
                          <div key={item.filePath || item.fileName} className="u-flex u-ac u-g8 u-bd u-r10 u-p8 u-wrap">
                            <span className="u-f1 u-fs12">
                              <b>{item.sop?.meta?.name || item.fileName}</b>
                              <span className="u-c3"> · {item.sop?.meta?.category || ''} · {item.sop?.nodes?.length || 0} 个节点</span>
                            </span>
                            <button type="button" className="zw-btn sm ghost" onClick={() => handleLoadTemplate(item)}>
                              {t('onboarding.loadOther')}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <div className="u-bd u-r14 u-p16 u-grid u-g10">
                <div className="u-flex u-ac u-g10">
                  <ZwIcon name="play" size={16} />
                  <b>{t('onboarding.runTitle')}</b>
                  <span className="sp" />
                  <span className={`zw-badge ${runInfo.phase === 'completed' ? 'ok' : (runInfo.phase === 'error' ? 'warn' : '')}`}>
                    {runInfo.phase === 'idle' && t('onboarding.statusIdle')}
                    {runInfo.phase === 'running' && t('onboarding.statusRunning')}
                    {runInfo.phase === 'waiting_review' && t('onboarding.statusReview')}
                    {runInfo.phase === 'completed' && t('onboarding.statusCompleted')}
                    {runInfo.phase === 'error' && t('onboarding.statusError')}
                    {runInfo.phase === 'cancelled' && t('onboarding.statusCancelled')}
                  </span>
                </div>

                {runInfo.phase === 'idle' && (
                  <>
                    <div className="u-fs12 u-c3">
                      {t('onboarding.runIntro')}
                    </div>
                    <div className="u-bd u-r12 u-p12 u-grid u-g6">
                      <div className="u-flex u-ac u-g8 u-wrap">
                        <b className="u-fs13">{t('onboarding.gateTitle')}</b>
                        <span className="sp" />
                        <span className={`zw-badge ${readiness.canRunReal ? 'ok' : 'warn'}`}>
                          {readiness.unknown
                            ? t('onboarding.gateDetecting')
                            : readiness.canRunReal
                              ? t('onboarding.gateAllOk')
                              : t('onboarding.gateNeedSetup')}
                        </span>
                      </div>
                      {readiness.checks.map((check) => (
                        <div key={check.id} className="u-flex u-ac u-g8 u-fs12">
                          <ZwIcon name={check.id === 'ffmpeg' ? 'film' : (check.id === 'llm' ? 'cpu' : 'mic')} size={13} />
                          <span className="u-f1">
                            {t(check.id === 'ffmpeg'
                              ? 'onboarding.gateFfmpeg'
                              : (check.id === 'llm' ? 'onboarding.gateLlm' : 'onboarding.gateTts'))}
                          </span>
                          <span className={`zw-badge ${check.status === 'ok' ? 'ok' : (check.status === 'warn' ? 'warn' : '')}`}>
                            {check.status === 'ok'
                              ? t('onboarding.gateOk')
                              : check.status === 'warn'
                                ? t('onboarding.gateOptional')
                                : check.status === 'unknown'
                                  ? t('onboarding.gateDetecting')
                                  : t('onboarding.gateMissing')}
                          </span>
                        </div>
                      ))}
                      {!readiness.canRunReal && !readiness.unknown && (
                        <div className="u-grid u-g4">
                          <div className="u-fs12 u-cwarn u-lh145">
                            {t('onboarding.gateBlockedHint', { list: gateLabels.join('、') })}
                          </div>
                          {readiness.blockingMissing.includes('ffmpeg') && (
                            <div className="u-grid u-g6 u-mt4">
                              <div className="u-fs12 u-c3 u-lh145">
                                {t('onboarding.ffmpegQuickFix')}
                              </div>
                              <FfmpegSetupCard
                                appState={appState}
                                language={language}
                                compact
                                onStateChange={onStateChange}
                                onShowToast={onShowToast}
                              />
                            </div>
                          )}
                        </div>
                      )}
                      {readiness.canRunReal && readiness.localTtsOnly && (
                        <div className="u-fs12 u-c3">{t('onboarding.localVoiceNote')}</div>
                      )}
                    </div>
                    <div className="u-grid u-cols2 u-g8">
                      <div className="u-bd u-r12 u-p12">
                        <b className="u-fs13">{t('onboarding.pathRun')}</b>
                        <div className="u-fs12 u-c3 u-mt4">
                          {readiness.blockingMissing.includes('llm')
                            ? t('onboarding.noModelNote')
                            : t('onboarding.currentModels', { path: modelPathText })}
                        </div>
                        <button
                          type="button"
                          className={`zw-btn u-mt8${readiness.canRunReal ? ' pri' : ''}`}
                          onClick={handleStartRun}
                          disabled={!readiness.canRunReal}
                          title={readiness.canRunReal ? '' : t('onboarding.gateBlockedHint', { list: gateLabels.join('、') })}
                        >
                          <ZwIcon name="play" size={13} />
                          {readiness.canRunReal ? t('onboarding.runNow') : t('onboarding.runGateBlocked')}
                        </button>
                        {!readiness.canRunReal && onOpenSettings && (
                          <button type="button" className="zw-btn sm ghost u-mt8" onClick={() => onOpenSettings?.('model')}>
                            <ZwIcon name="settings" size={13} />
                            {t('onboarding.openModelHub')}
                          </button>
                        )}
                      </div>
                      <div className="u-bd u-r12 u-p12 u-grid u-g6" style={{ borderColor: 'var(--accent)' }} data-testid="onboarding-sandbox-card">
                        <b className="u-fs13">{t('onboarding.sandboxTitle')}</b>
                        <div className="u-fs12 u-c3">
                          {t('onboarding.sandboxDesc')}
                        </div>
                        <div className="u-fs12 u-cwarn u-lh145">
                          {t('onboarding.sandboxNote')}
                        </div>
                        <button
                          type="button"
                          className={`zw-btn u-mt4${readiness.canRunReal ? '' : ' pri'}`}
                          onClick={() => onOpenSandbox?.()}
                          disabled={!onOpenSandbox}
                          data-testid="onboarding-open-sandbox-btn"
                        >
                          <ZwIcon name="play" size={13} />
                          {t('onboarding.sandboxBtn')}
                        </button>
                        <button
                          type="button"
                          className="zw-btn sm ghost"
                          onClick={() => handleExport(true)}
                          disabled={deliveryBusy}
                        >
                          <ZwIcon name="box" size={13} />
                          {deliveryBusy ? t('onboarding.packing') : t('onboarding.legacyDemoBtn')}
                        </button>
                      </div>
                    </div>
                    <div className="u-flex u-g8">
                      <button type="button" className="zw-btn ghost" onClick={() => setState((prev) => prevStep(prev))}>
                        <ZwIcon name="chevron-left" size={14} />
                        {t('onboarding.prev')}
                      </button>
                    </div>
                  </>
                )}

                {(runInfo.phase === 'running' || runInfo.phase === 'waiting_review') && (
                  <>
                    <div className="u-fs12 u-c3">
                      {t('onboarding.progress', { time: runSeconds, done: runInfo.done, total: runInfo.total || '?' })}
                    </div>
                    <div style={{ height: 8, borderRadius: 999, background: 'var(--line)', overflow: 'hidden' }}>
                      <div style={{ width: `${runInfo.percent}%`, height: '100%', background: 'var(--accent)', transition: 'width .3s' }} />
                    </div>
                    {runInfo.phase === 'waiting_review' && (
                      <div className="u-bd u-r12 u-p12 u-grid u-g8">
                        <b className="u-fs13">{t('onboarding.reviewCheckpoint', { title: runInfo.reviewPending?.nodeTitle || t('onboarding.scriptReview') })}</b>
                        <div className="u-fs12 u-c3">
                          {t('onboarding.reviewNote')}
                        </div>
                        <div className="u-flex u-g8">
                          <button type="button" className="zw-btn pri" onClick={handleApproveReview} disabled={reviewBusy}>
                            <ZwIcon name="circle-check" size={13} />
                            {reviewBusy ? t('onboarding.continuing') : t('onboarding.approve')}
                          </button>
                          <button type="button" className="zw-btn ghost" onClick={onCancelRun}>{t('onboarding.cancelRun')}</button>
                        </div>
                      </div>
                    )}
                  </>
                )}

                {runInfo.phase === 'completed' && (
                  <div className="u-grid u-g8">
                    <div className="zw-badge ok" style={{ height: 'auto', padding: '8px 10px' }}>{t('onboarding.doneBadge')}</div>
                    {completedWithoutFilm && (
                      <div className="zw-badge warn" style={{ height: 'auto', padding: '8px 10px' }}>
                        {t('onboarding.completedNoFilm')}
                      </div>
                    )}
                    <div className="u-fs13">{t('onboarding.elapsed', { time: runStartedAt ? formatSeconds(Date.now() - runStartedAt) : t('onboarding.notRecorded') })}</div>
                    <div className="u-fs12 u-c3">{t('onboarding.modelPath', { path: modelPathText })}</div>
                    <div className="u-fs12 u-c3">
                      {t('onboarding.artifacts', {
                        list: artifactList.length
                          ? artifactList.map((x) => x.path.split(/[\\/]/).pop()).join(', ')
                          : t('onboarding.artifactsFallback'),
                      })}
                    </div>
                    <div className="u-fs12 u-c3">
                      {t('onboarding.honestNote')}
                    </div>
                    {completedWithoutFilm && onOpenSettings && (
                      <div className="u-flex u-g8">
                        <button type="button" className="zw-btn sm" onClick={() => onOpenSettings?.('model')}>
                          <ZwIcon name="settings" size={13} />
                          {t('onboarding.openModelHub')}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {runInfo.phase === 'error' && errorCard && (
                  <div className="u-bd u-r12 u-p12 u-grid u-g8" style={{ borderColor: 'var(--warn)' }}>
                    <b className="u-fs13">{errorCard.card.headline}</b>
                    <div className="u-fs12 u-c3">{errorCard.summary}</div>
                    <div className="u-fs12">
                      <b>{t('onboarding.nextLabel')}</b>
                      <ol style={{ margin: '4px 0 0 18px', padding: 0 }}>
                        {errorCard.nextActions.map((action) => <li key={action}>{action}</li>)}
                      </ol>
                    </div>
                    <div className="u-flex u-g8">
                      <button type="button" className="zw-btn sm" onClick={() => onOpenSettings?.('model')}>
                        <ZwIcon name="settings" size={13} />
                        {t('onboarding.openModelHub')}
                      </button>
                      <button type="button" className="zw-btn sm ghost" onClick={handleStartRun}>{t('onboarding.tryAgain')}</button>
                    </div>
                  </div>
                )}

                {runInfo.phase === 'cancelled' && (
                  <div className="u-fs12 u-c3">{t('onboarding.cancelledNote')}</div>
                )}

                {runInfo.phase === 'completed' && (
                  <div className="u-flex u-g8">
                    <button type="button" className="zw-btn ghost" onClick={handleStartRun}>{t('onboarding.runAgain')}</button>
                    <span className="sp" />
                    <button type="button" className="zw-btn pri" onClick={() => handleExport(false)} disabled={deliveryBusy}>
                      <ZwIcon name="download" size={13} />
                      {deliveryBusy ? t('onboarding.packing') : t('onboarding.exportFirstFilm')}
                    </button>
                  </div>
                )}
              </div>

              <div className="u-bd u-r14 u-p16 u-grid u-g8">
                <div className="u-flex u-ac u-g8">
                  <ZwIcon name="box" size={15} />
                  <b className="u-fs13">{t('onboarding.evidenceTitle')}</b>
                  <span className="sp" />
                  <button type="button" className="zw-btn sm" onClick={() => handleExport(false)} disabled={deliveryBusy || runInProgress} title={runInProgress ? t('onboarding.exportWaitHint') : undefined} data-testid="export-pack-btn">
                    {deliveryBusy ? t('onboarding.packingShort') : t('onboarding.exportPack')}
                  </button>
                </div>
                {runInProgress && <div className="u-fs12 u-c3">{t('onboarding.exportWaitHint')}</div>}
                <div className="u-fs12 u-c3">
                  {t('onboarding.packContains')}
                </div>
                {deliveryError && <div className="zw-badge warn" style={{ height: 'auto', padding: '8px 10px' }}>{deliveryError}</div>}
                {deliveryResult && (
                  <div className="u-grid u-g6">
                    {deliveryResult.demoMode && (
                      <div className="zw-badge warn" style={{ height: 'auto', padding: '8px 10px' }}>
                        {t('onboarding.demoBadge')}
                      </div>
                    )}
                    <div className="u-fs12"><b>{t('onboarding.generated')}</b><span style={{ wordBreak: 'break-all' }}>{deliveryResult.zipPath}</span></div>
                    <div className="u-fs12 u-c3">
                      {t('onboarding.fileStats', {
                        files: deliveryResult.files?.length || 0,
                        checksums: deliveryResult.checksums?.length || 0,
                        hash: String(deliveryResult.zipSha256 || '').slice(0, 16),
                      })}
                    </div>
                    {deliveryResult.acceptanceReport && (
                      <div className="u-fs12 u-c3">
                        {t('onboarding.acceptanceReport', {
                          file: deliveryResult.acceptanceReport.fileName,
                          verdict: (() => {
                            const raw = String(deliveryResult.acceptanceReport.verdict || '');
                            if (!isEn) return raw;
                            if (raw.includes('尚无审校记录')) return 'No review records yet (this report is not an acceptance pass)';
                            if (raw.includes('最后一次审核为通过')) return 'Last review approved (an approval action, not client acceptance)';
                            if (raw.includes('最后一次审核为驳回')) return 'Last review rejected (see notes and retry history)';
                            return raw;
                          })(),
                        })}
                      </div>
                    )}
                    <button type="button" className="zw-btn sm ghost" onClick={() => window.zaowuAPI?.showInFolder?.(deliveryResult.zipPath)}>
                      <ZwIcon name="folder-open" size={13} />
                      {t('onboarding.openFolder')}
                    </button>
                  </div>
                )}
              </div>

              <div className="u-flex u-g8">
                <button type="button" className="zw-btn ghost" onClick={() => setState((prev) => prevStep(prev))}>{t('onboarding.prev')}</button>
                <span className="sp" />
                <button type="button" className="zw-btn pri" onClick={onDone}>
                  {t('onboarding.finish')}
                  <ZwIcon name="arrow-right" size={14} />
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
