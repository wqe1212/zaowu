import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ZwIcon } from './Icons.jsx';
import {
  ONBOARDING_STEPS,
  DEFAULT_TEMPLATE_FILE,
  createOnboardingState,
  goToStep,
  nextStep,
  prevStep,
  summarizeProbe,
  findTemplateItem,
  isTemplateLoaded,
  summarizeRun,
  collectRunArtifacts,
} from '../../shared/onboarding-plan.cjs';
import { explainError } from '../../shared/error-explain.cjs';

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

function fmtSeconds(ms) {
  if (!ms) return '0 秒';
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec} 秒`;
  return `${Math.floor(sec / 60)} 分 ${sec % 60} 秒`;
}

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
  appState,
  slots,
  workflowItems,
  activeSop,
  activePath,
  runState,
  onLoadTemplate,
  onStartRun,
  onResumeReview,
  onCancelRun,
  onOpenSettings,
  onOpenMarket,
  onShowToast,
  onDone,
}) {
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
  const probeRequestedRef = useRef(false);

  const runInfo = useMemo(() => summarizeRun(runState), [runState]);
  const loaded = isTemplateLoaded(activeSop, activePath);
  const templateItem = useMemo(
    () => findTemplateItem(workflowItems),
    [workflowItems],
  );
  const rowCount = Array.isArray(activeSop?.nodes) ? activeSop.nodes.length : 0;

  const errorCard = useMemo(() => {
    if (runInfo.phase !== 'error') return null;
    return explainError({
      message: runInfo.error || '模型调用失败',
      providerName: appState?.provider?.name || '',
      baseUrl: appState?.provider?.baseUrl || '',
    });
  }, [runInfo.phase, runInfo.error, appState]);

  const modelPathText = useMemo(() => {
    const bindings = appState?.slotBindings || {};
    const parts = [];
    const llm = bindings.llm?.modelId || slots?.llm || '';
    const image = bindings.image?.modelId || slots?.image || '';
    const tts = bindings.tts?.modelId || slots?.tts || '';
    if (llm) parts.push(`创作大脑：${llm}`);
    if (image) parts.push(`生图：${image}`);
    if (tts) parts.push(`配音：${tts}`);
    return parts.length ? parts.join(' · ') : '本机本地保底（未绑定外部模型）';
  }, [appState, slots]);

  const artifactList = useMemo(() => collectRunArtifacts(runState), [runState]);
  const runSeconds = runStartedAt ? fmtSeconds((runInfo.phase === 'running' ? nowTick : Date.now()) - runStartedAt) : '0 秒';

  const runProbe = useCallback(async () => {
    setProbeBusy(true);
    setProbeError('');
    try {
      if (!window.zaowuAPI?.probeOnboarding) {
        setProbeError('当前环境不支持自动探测，可直接点「下一步」继续。');
        return;
      }
      const data = await window.zaowuAPI.probeOnboarding();
      if (!data?.ok) {
        setProbeError(data?.error || '探测失败，可直接点「下一步」继续。');
        return;
      }
      setProbeData(summarizeProbe(data));
    } catch (err) {
      setProbeError(`探测失败：${err?.message || err}。可直接点「下一步」继续。`);
    } finally {
      setProbeBusy(false);
    }
  }, []);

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
    if (!open) return undefined;
    if (runInfo.phase !== 'running' && runInfo.phase !== 'waiting_review') return undefined;
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [open, runInfo.phase]);

  const handleStartRun = useCallback(() => {
    setRunStartedAt(Date.now());
    setNowTick(Date.now());
    onStartRun?.();
  }, [onStartRun]);

  const handleApproveReview = useCallback(async () => {
    setReviewBusy(true);
    try {
      await onResumeReview?.({});
    } finally {
      setReviewBusy(false);
    }
  }, [onResumeReview]);

  const handleLoadTemplate = useCallback(() => {
    if (!templateItem) {
      onShowToast?.('本地工作流目录里没有找到通用模板，请在模板市场重新安装', 'err');
      return;
    }
    onLoadTemplate?.(templateItem);
    setState((prev) => ({
      ...goToStep(prev, 3),
      template: { status: 'loaded', filePath: templateItem.filePath || '', error: '' },
    }));
  }, [templateItem, onLoadTemplate, onShowToast]);

  const handleExport = useCallback(async (demo = false) => {
    const filePath = activePath || templateItem?.filePath || '';
    if (!filePath) {
      setDeliveryError('还没有可导出的工作流文件，请先在第 2 步载入模板。');
      return;
    }
    if (!window.zaowuAPI?.exportSopDeliveryPackage) {
      setDeliveryError('当前环境不支持导出交付包，请在桌面客户端中操作。');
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
          note: demo ? '首启向导 · 演示交付包（Demo Data）' : '首启向导 · 我的第一支片',
          createdBy: '首启向导',
        });
        if (snap && snap.ok === false) throw new Error(snap.error || '版本快照失败');
      }
      const res = await window.zaowuAPI.exportSopDeliveryPackage({
        filePath,
        projectTitle: demo
          ? `${activeSop?.meta?.name || '我的第一支片'}（Demo Data 演示样本）`
          : (activeSop?.meta?.name || '我的第一支片'),
        artifacts: demo ? [] : collectRunArtifacts(runState),
        demoMode: demo === true,
        ffmpegMissing: appState?.ffmpeg?.ok === false,
      });
      if (!res?.ok) throw new Error(res?.error || '导出交付包失败');
      setDeliveryResult({ ...res, demoMode: demo === true });
      onShowToast?.(
        demo
          ? '演示交付包已生成：包内明确标注 Demo Data，不调用模型'
          : '交付包已导出，可用 checksums.txt 校验',
        'ok',
      );
    } catch (err) {
      setDeliveryError(err?.message || String(err));
    } finally {
      setDeliveryBusy(false);
    }
  }, [activePath, templateItem, activeSop, runState, onShowToast, appState]);

  if (!open) return null;

  const step = Number(state.step) || 1;
  const route = probeData?.route || null;
  const needsSetup = route && !route.ready;

  return (
    <div className="zw-ov" data-state="open" role="dialog" aria-modal="true" aria-label="首启 3 步开箱向导">
      <div className="zw-big" style={PANEL_STYLE}>
        <div className="zw-big-h">
          <ZwIcon name="sparkles" size={20} />
          <b>我的第一支片 · 3 步开箱</b>
          <span>先跑通，再谈规模化。全程只用本机已配置的模型，不替你发任何外网请求。</span>
          <span className="sp" />
          <button type="button" className="zw-ib" onClick={onDone} title="跳过向导，直接进入工作台">
            <ZwIcon name="x" size={18} />
          </button>
        </div>

        <div className="zw-big-b u-grid u-g14">
          <div className="u-flex u-ac u-g8 u-wrap">
            {ONBOARDING_STEPS.map((item, idx) => (
              <React.Fragment key={item.id}>
                <span style={stepBadgeStyle(step === item.index, step > item.index)}>
                  <ZwIcon name={step > item.index ? 'circle-check' : 'circle-dashed'} size={13} />
                  {item.index}. {item.title}
                </span>
                {idx < ONBOARDING_STEPS.length - 1 && <ZwIcon name="chevron-right" size={13} />}
              </React.Fragment>
            ))}
          </div>

          {step === 1 && (
            <>
              <div className="zw-note">
                只探测本机 <span style={CODE_STYLE}>127.0.0.1:11434</span> 与本地已保存的 Key，3 秒严格超时；不读取 Key 内容、不写入磁盘、不发外网请求。
              </div>

              <div className="u-bd u-r14 u-p16 u-grid u-g10">
                <div style={ROW_STYLE}>
                  <ZwIcon name="cpu" size={16} />
                  <div className="u-f1">
                    <b>本机 Ollama</b>
                    <div className="u-fs12 u-c3">
                      {probeBusy ? '正在探测 127.0.0.1:11434 …' : probeData?.ollama.online
                        ? `已连接，${probeData.ollama.modelCount} 个模型，耗时 ${probeData.ollama.elapsedMs} ms`
                        : (probeData?.ollama.error || '尚未探测')}
                    </div>
                  </div>
                  <span className={`zw-badge ${probeData?.ollama.online ? 'ok' : ''}`}>
                    {probeData?.ollama.online ? '可用' : '未检测到'}
                  </span>
                </div>

                <div style={ROW_STYLE}>
                  <ZwIcon name="key" size={16} />
                  <div className="u-f1">
                    <b>已保存的模型 Key</b>
                    <div className="u-fs12 u-c3">
                      {probeData?.providers.hasKey
                        ? `已配置 ${probeData.providers.count} 个可用服务商${probeData.providers.activeName ? `，当前：${probeData.providers.activeName}` : ''}`
                        : '还没有可用 Key；也可以先装本机 Ollama，0 API 费用'}
                    </div>
                  </div>
                  <span className={`zw-badge ${probeData?.providers.hasKey ? 'ok' : ''}`}>
                    {probeData?.providers.hasKey ? '已配置' : '未配置'}
                  </span>
                </div>

                <div className="u-fs12 u-c3">
                  {route?.headline || '正在给出最低成本路径…'}
                  {needsSetup ? '。两条路径任选一条；不配置也能先载入模板看结构。' : ''}
                </div>

                {needsSetup && (
                  <div className="u-grid u-g8">
                    <div className="u-bd u-r12 u-p12">
                      <b className="u-fs13">路径 A：本机 Ollama（0 API 费用）</b>
                      <div className="u-fs12 u-c3 u-mt4">
                        安装后执行 <span style={CODE_STYLE}>ollama pull qwen2.5:7b</span>，再点「重新探测」。
                      </div>
                    </div>
                    <div className="u-bd u-r12 u-p12">
                      <b className="u-fs13">路径 B：最便宜的 BYOK Key</b>
                      <div className="u-fs12 u-c3 u-mt4">
                        适合不想装本机模型：用 DeepSeek 等低价文本模型，按量付费，Key 只保存在本机加密配置里。
                      </div>
                      <button type="button" className="zw-btn sm ghost u-mt8" onClick={() => onOpenSettings?.('model')}>
                        <ZwIcon name="settings" size={13} />
                        打开模型中心
                      </button>
                    </div>
                  </div>
                )}

                {probeError && <div className="zw-badge warn" style={{ height: 'auto', padding: '8px 10px' }}>{probeError}</div>}

                <div className="u-flex u-g8">
                  <button type="button" className="zw-btn sm" onClick={runProbe} disabled={probeBusy}>
                    <ZwIcon name="refresh-cw" size={13} />
                    {probeBusy ? '探测中…' : '重新探测'}
                  </button>
                  <span className="sp" />
                  <button type="button" className="zw-btn pri" onClick={() => setState((prev) => nextStep(prev))}>
                    下一步：载入模板
                    <ZwIcon name="arrow-right" size={14} />
                  </button>
                </div>
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <div className="u-bd u-r14 u-p16 u-grid u-g10">
                <div className="u-flex u-ac u-g10">
                  <ZwIcon name="clapperboard" size={18} />
                  <b>{templateItem?.sop?.meta?.name || '情绪短片 · 30 秒三幕通用模板'}</b>
                  <span className="sp" />
                  <span className={`zw-badge ${loaded ? 'ok' : ''}`}>{loaded ? '已载入' : '待载入'}</span>
                </div>
                <div className="u-fs12 u-c3">
                  {templateItem?.sop?.meta?.description || '日常细节开场 → 情绪转折 → 温暖留白收尾；支持本机 Ollama，无视频模型时显式降级为脚本、分镜表、字幕与占位图。'}
                </div>
                <div className="u-fs12 u-c3">
                  文件名：<span style={CODE_STYLE}>{templateItem?.fileName || DEFAULT_TEMPLATE_FILE}</span>
                  {rowCount > 0 ? ` · 当前 ${rowCount} 个环节` : ''}
                </div>
                {!templateItem && (
                  <div className="zw-badge warn" style={{ height: 'auto', padding: '8px 10px' }}>
                    本地工作流目录暂时没有这个模板。打开模板市场重新安装，或先跳过向导。
                  </div>
                )}
                <div className="u-flex u-g8">
                  <button type="button" className="zw-btn ghost" onClick={() => setState((prev) => prevStep(prev))}>
                    <ZwIcon name="chevron-left" size={14} />
                    上一步
                  </button>
                  <span className="sp" />
                  <button type="button" className="zw-btn sm ghost" onClick={onOpenMarket}>
                    打开模板市场
                  </button>
                  <button type="button" className="zw-btn pri" onClick={handleLoadTemplate} disabled={!templateItem}>
                    <ZwIcon name="play" size={13} />
                    一键载入并继续
                  </button>
                </div>
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <div className="u-bd u-r14 u-p16 u-grid u-g10">
                <div className="u-flex u-ac u-g10">
                  <ZwIcon name="play" size={16} />
                  <b>一键跑通</b>
                  <span className="sp" />
                  <span className={`zw-badge ${runInfo.phase === 'completed' ? 'ok' : (runInfo.phase === 'error' ? 'warn' : '')}`}>
                    {runInfo.phase === 'idle' && '等待启动'}
                    {runInfo.phase === 'running' && '运行中'}
                    {runInfo.phase === 'waiting_review' && '等待审校'}
                    {runInfo.phase === 'completed' && '已完成'}
                    {runInfo.phase === 'error' && '需要处理'}
                    {runInfo.phase === 'cancelled' && '已取消'}
                  </span>
                </div>

                {runInfo.phase === 'idle' && (
                  <>
                    <div className="u-fs12 u-c3">
                      两条路任选：已配好本机 Ollama / API Key 就跑真实项目；暂时没有模型也能先生成演示交付包，1 分钟内看清造物到底交付什么。
                    </div>
                    <div className="u-grid u-cols2 u-g8">
                      <div className="u-bd u-r12 u-p12">
                        <b className="u-fs13">路径 A · 跑真实项目</b>
                        <div className="u-fs12 u-c3 u-mt4">
                          {needsSetup
                            ? '当前还没有可用模型；仍可运行，但文本与画面会按本地模板占位，不会冒充 AI 成片。'
                            : `当前模型：${modelPathText}`}
                        </div>
                        <button type="button" className="zw-btn pri u-mt8" onClick={handleStartRun}>
                          <ZwIcon name="play" size={13} />
                          一键跑通（约 30 秒模板）
                        </button>
                      </div>
                      <div className="u-bd u-r12 u-p12" style={{ borderColor: 'var(--warn)' }}>
                        <b className="u-fs13">路径 B · 演示交付包（Demo Data）</b>
                        <div className="u-fs12 u-c3 u-mt4">
                          0 API、0 联网、不跑模型：直接生成带 Demo Data 标注的交付包，含明文 SOP、审校账本骨架、成本未配置说明、验收报告与 checksums。
                        </div>
                        <button type="button" className="zw-btn u-mt8" onClick={() => handleExport(true)} disabled={deliveryBusy}>
                          <ZwIcon name="box" size={13} />
                          {deliveryBusy ? '正在打包…' : '一键生成演示包'}
                        </button>
                      </div>
                    </div>
                    {appState?.ffmpeg?.ok === false && (
                      <div className="zw-badge warn" style={{ height: 'auto', padding: '8px 10px' }}>
                        未检测到 FFmpeg：真实运行只到脚本/分镜，不会合成视频；交付包仍可导出，README 与验收报告会明确标注「未合成（缺少 FFmpeg）」。
                      </div>
                    )}
                    <div className="u-flex u-g8">
                      <button type="button" className="zw-btn ghost" onClick={() => setState((prev) => prevStep(prev))}>
                        <ZwIcon name="chevron-left" size={14} />
                        上一步
                      </button>
                    </div>
                  </>
                )}

                {(runInfo.phase === 'running' || runInfo.phase === 'waiting_review') && (
                  <>
                    <div className="u-fs12 u-c3">
                      已用 {runSeconds} · {runInfo.done}/{runInfo.total || '?'} 个环节完成
                    </div>
                    <div style={{ height: 8, borderRadius: 999, background: 'var(--line)', overflow: 'hidden' }}>
                      <div style={{ width: `${runInfo.percent}%`, height: '100%', background: 'var(--accent)', transition: 'width .3s' }} />
                    </div>
                    {runInfo.phase === 'waiting_review' && (
                      <div className="u-bd u-r12 u-p12 u-grid u-g8">
                        <b className="u-fs13">人工审校卡点：{runInfo.reviewPending?.nodeTitle || '脚本审校'}</b>
                        <div className="u-fs12 u-c3">
                          这是「人工审校驳回账本」的入口：通过后继续出片；驳回可带修改意见退回上一环节重做。
                        </div>
                        <div className="u-flex u-g8">
                          <button type="button" className="zw-btn pri" onClick={handleApproveReview} disabled={reviewBusy}>
                            <ZwIcon name="circle-check" size={13} />
                            {reviewBusy ? '正在继续…' : '通过审校并继续'}
                          </button>
                          <button type="button" className="zw-btn ghost" onClick={onCancelRun}>取消本次运行</button>
                        </div>
                      </div>
                    )}
                  </>
                )}

                {runInfo.phase === 'completed' && (
                  <div className="u-grid u-g8">
                    <div className="zw-badge ok" style={{ height: 'auto', padding: '8px 10px' }}>我的第一支片 · 已跑通</div>
                    <div className="u-fs13">耗时：{runStartedAt ? fmtSeconds(Date.now() - runStartedAt) : '本次会话未记录'}</div>
                    <div className="u-fs12 u-c3">模型路径：{modelPathText}</div>
                    <div className="u-fs12 u-c3">产物：{artifactList.length ? artifactList.map((x) => x.path.split(/[\\/]/).pop()).join('、') : '脚本 / 分镜 / 字幕已在本会话中，可在画布查看'}</div>
                    <div className="u-fs12 u-c3">
                      如实说明：没有视频生成模型时，画面来自本地占位图，结果为「分镜预演占位片」；接入正式视频模型后可替换画面重新合成。
                    </div>
                  </div>
                )}

                {runInfo.phase === 'error' && errorCard && (
                  <div className="u-bd u-r12 u-p12 u-grid u-g8" style={{ borderColor: 'var(--warn)' }}>
                    <b className="u-fs13">{errorCard.card.headline}</b>
                    <div className="u-fs12 u-c3">{errorCard.summary}</div>
                    <div className="u-fs12">
                      <b>下一步：</b>
                      <ol style={{ margin: '4px 0 0 18px', padding: 0 }}>
                        {errorCard.nextActions.map((action) => <li key={action}>{action}</li>)}
                      </ol>
                    </div>
                    <div className="u-flex u-g8">
                      <button type="button" className="zw-btn sm" onClick={() => onOpenSettings?.('model')}>
                        <ZwIcon name="settings" size={13} />
                        去模型中心
                      </button>
                      <button type="button" className="zw-btn sm ghost" onClick={handleStartRun}>再试一次</button>
                    </div>
                  </div>
                )}

                {runInfo.phase === 'cancelled' && (
                  <div className="u-fs12 u-c3">本次运行已取消，可以从头再跑，或直接导出当前 SOP 的交付包骨架。</div>
                )}

                {runInfo.phase === 'completed' && (
                  <div className="u-flex u-g8">
                    <button type="button" className="zw-btn ghost" onClick={handleStartRun}>再跑一次</button>
                    <span className="sp" />
                    <button type="button" className="zw-btn pri" onClick={() => handleExport(false)} disabled={deliveryBusy}>
                      <ZwIcon name="download" size={13} />
                      {deliveryBusy ? '正在打包…' : '导出「我的第一支片」交付包'}
                    </button>
                  </div>
                )}
              </div>

              <div className="u-bd u-r14 u-p16 u-grid u-g8">
                <div className="u-flex u-ac u-g8">
                  <ZwIcon name="box" size={15} />
                  <b className="u-fs13">交付证据（即使审校账本为空也可导出）</b>
                  <span className="sp" />
                  <button type="button" className="zw-btn sm" onClick={() => handleExport(false)} disabled={deliveryBusy}>
                    {deliveryBusy ? '打包中…' : '导出交付包'}
                  </button>
                </div>
                <div className="u-fs12 u-c3">
                  包内包含：明文 SOP、review-log.json/csv、cost-report.csv（没有价格数据时留空，不编造）、final/ 产物与 checksums.txt（SHA-256）。
                </div>
                {deliveryError && <div className="zw-badge warn" style={{ height: 'auto', padding: '8px 10px' }}>{deliveryError}</div>}
                {deliveryResult && (
                  <div className="u-grid u-g6">
                    {deliveryResult.demoMode && (
                      <div className="zw-badge warn" style={{ height: 'auto', padding: '8px 10px' }}>
                        Demo Data（演示样本）· 非真人审校、非真实 AI 成片
                      </div>
                    )}
                    <div className="u-fs12"><b>已生成：</b><span style={{ wordBreak: 'break-all' }}>{deliveryResult.zipPath}</span></div>
                    <div className="u-fs12 u-c3">
                      文件 {deliveryResult.files?.length || 0} 个 · 校验清单 {deliveryResult.checksums?.length || 0} 项 · SHA-256 {String(deliveryResult.zipSha256 || '').slice(0, 16)}…
                    </div>
                    {deliveryResult.acceptanceReport && (
                      <div className="u-fs12 u-c3">
                        验收报告：{deliveryResult.acceptanceReport.fileName} · {deliveryResult.acceptanceReport.verdict}
                      </div>
                    )}
                    <button type="button" className="zw-btn sm ghost" onClick={() => window.zaowuAPI?.showInFolder?.(deliveryResult.zipPath)}>
                      <ZwIcon name="folder-open" size={13} />
                      打开所在文件夹
                    </button>
                  </div>
                )}
              </div>

              <div className="u-flex u-g8">
                <button type="button" className="zw-btn ghost" onClick={() => setState((prev) => prevStep(prev))}>上一步</button>
                <span className="sp" />
                <button type="button" className="zw-btn pri" onClick={onDone}>
                  完成，进入工作台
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
