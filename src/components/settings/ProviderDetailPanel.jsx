import React, { useState, useMemo, useEffect, useRef } from 'react';
import { API_PROTOCOL_OPTIONS } from '../../constants.js';
import { toMediaUrl } from '../../utils/output-format.js';
import { ZwIcon } from '../Icons.jsx';

export function cleanIpcError(errOrMsg, fallback = '操作失败') {
  const raw = typeof errOrMsg === 'string'
    ? errOrMsg
    : (errOrMsg?.message || String(errOrMsg || ''));
  const stripped = String(raw || '')
    .replace(/^(?:Error invoking remote method '[^']+':\s*)+/i, '')
    .replace(/^(?:Error:\s*)+/i, '')
    .trim();
  return stripped || fallback;
}

export function getProviderIconName(provider) {
  const id = String(provider?.id || '').toLowerCase();
  if (id === 'gemini' || id === 'google_aistudio') return 'sparkles';
  if (id === 'opencode') return 'terminal';
  if (id === 'claude' || id === 'anthropic') return 'brain';
  if (id === 'chatgpt' || id === 'openai') return 'message-square';
  if (id === 'ollama' || provider?.type === 'local') return 'database';
  return 'cpu';
}

function formatTokenCount(n) {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return String(num);
}

function formatThoughtSummary(thoughtInfo) {
  if (!thoughtInfo) return '';
  if (thoughtInfo.fixedReasoning) return '固定深度思考';
  if (thoughtInfo.supported && Array.isArray(thoughtInfo.options) && thoughtInfo.options.length > 0) {
    return `支持思考调节：${thoughtInfo.options.map((o) => o.label || o.value).join(' / ')}`;
  }
  return '';
}

const KIND_LABELS = {
  llm: '创作大脑',
  image: '画面生图',
  video: '动态视频',
};

export default function ProviderDetailPanel({
  provider,
  runtimeInfo,
  slotBindings = {},
  usageSummary: initialUsageSummary = null,
  installProgress = null,
  isBuiltin = true,
  onBack,
  onStateChange,
  onShowToast,
  onBindSlot,
}) {
  const [customName, setCustomName] = useState(provider?.name || '');
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl || '');
  const [apiProtocol, setApiProtocol] = useState(provider?.apiProtocol || 'auto');
  const [customChatPath, setCustomChatPath] = useState(provider?.customChatPath || '');
  const [customHeaders, setCustomHeaders] = useState(provider?.customHeaders || '');
  const [apiKey, setApiKey] = useState('');
  const [ttsProtocol, setTtsProtocol] = useState(provider?.ttsProtocol || 'openai_tts');
  const [ttsModelId, setTtsModelId] = useState(provider?.ttsModelId || '');
  const [ttsVoiceId, setTtsVoiceId] = useState(provider?.ttsVoiceId || '');
  const [ttsSpeed, setTtsSpeed] = useState(1);
  const [ttsEndpoint, setTtsEndpoint] = useState(provider?.ttsEndpoint || '');
  const [ttsPreviewBusy, setTtsPreviewBusy] = useState(false);
  const [ttsPreviewUrl, setTtsPreviewUrl] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [clearKeyArmed, setClearKeyArmed] = useState(false);
  const [disconnectArmed, setDisconnectArmed] = useState(false);
  const [statusNotice, setStatusNotice] = useState({ type: '', text: '' });

  const [busyAction, setBusyAction] = useState(''); // '' | 'probe' | 'test' | 'save' | 'install' | 'login' | 'quota' | 'manual'
  const [probingModelId, setProbingModelId] = useState('');
  const [filterKind, setFilterKind] = useState('all');
  const [modelSearch, setModelSearch] = useState('');
  const [manualModelId, setManualModelId] = useState('');
  const [manualModelKind, setManualModelKind] = useState('video');
  const [usageSummary, setUsageSummary] = useState(initialUsageSummary);
  const autoProbedRef = useRef(new Set());

  const isCustomEditable = !isBuiltin
    || Boolean(provider?.isCustom)
    || provider?.id === 'custom'
    || String(provider?.id || '').startsWith('custom_');

  useEffect(() => {
    setCustomName(provider?.name || '');
    setBaseUrl(provider?.baseUrl || '');
    setApiProtocol(provider?.apiProtocol || 'auto');
    setCustomChatPath(provider?.customChatPath || '');
    setCustomHeaders(provider?.customHeaders || '');
    setApiKey('');
    setTtsProtocol(provider?.ttsProtocol || 'openai_tts');
    setTtsModelId(provider?.ttsModelId || '');
    setTtsVoiceId(provider?.ttsVoiceId || '');
    setTtsEndpoint(provider?.ttsEndpoint || '');
    setTtsPreviewUrl('');
    setClearKeyArmed(false);
    setDisconnectArmed(false);
    setStatusNotice({ type: '', text: '' });
  }, [provider?.id, provider?.name, provider?.baseUrl, provider?.apiProtocol, provider?.customChatPath, provider?.customHeaders]);

  useEffect(() => {
    setUsageSummary(initialUsageSummary || provider?.quota?.usageSummary || null);
  }, [initialUsageSummary, provider?.quota?.usageSummary, provider?.id]);

  useEffect(() => {
    if (!provider?.id) return undefined;
    let cancelled = false;
    window.zaowuAPI?.getUsageSummary?.({ providerId: provider.id })
      .then((res) => {
        if (!cancelled && res) setUsageSummary(res);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [provider?.id]);

  useEffect(() => {
    const pid = provider?.id;
    if (!pid || !window.zaowuAPI?.probeProvider) return undefined;
    const isAcpReady = provider?.type === 'acp' && Boolean(runtimeInfo?.installed || provider?.binaryPath);
    const hasModels = Array.isArray(provider?.cachedModels) && provider.cachedModels.length > 0;
    if (!isAcpReady || hasModels || autoProbedRef.current.has(pid)) return undefined;
    autoProbedRef.current.add(pid);
    let cancelled = false;
    setBusyAction((prev) => prev || 'probe');
    setStatusNotice({ type: 'info', text: `正在探测 ${provider.name || pid} 可用模型与能力...` });
    window.zaowuAPI.probeProvider({ providerId: pid })
      .then((res) => {
        if (cancelled) return;
        if (res?.state) onStateChange?.(res.state);
        if (res?.ok) {
          const c = res.counts || {};
          setStatusNotice({
            type: 'ok',
            text: `已加载 ${c.total ?? res.models?.length ?? 0} 个模型（文本 ${c.llm || 0} / 生图 ${c.image || 0} / 视频 ${c.video || 0}）`,
          });
        } else if (res?.error) {
          setStatusNotice({ type: 'err', text: cleanIpcError(res.error) });
        }
      })
      .catch((err) => {
        if (!cancelled) setStatusNotice({ type: 'err', text: cleanIpcError(err, '探测可用模型失败') });
      })
      .finally(() => {
        if (!cancelled) setBusyAction((prev) => (prev === 'probe' ? '' : prev));
      });
    return () => { cancelled = true; };
  }, [provider?.id, provider?.type, provider?.name, provider?.binaryPath, provider?.cachedModels, runtimeInfo?.installed, onStateChange]);

  useEffect(() => {
    if (!clearKeyArmed) return undefined;
    const t = setTimeout(() => setClearKeyArmed(false), 3000);
    return () => clearTimeout(t);
  }, [clearKeyArmed]);

  useEffect(() => {
    if (!disconnectArmed) return undefined;
    const t = setTimeout(() => setDisconnectArmed(false), 3500);
    return () => clearTimeout(t);
  }, [disconnectArmed]);

  const models = Array.isArray(provider?.cachedModels) ? provider.cachedModels : [];
  const thoughtCache = provider?.thoughtCache || {};

  const filteredModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    return models.filter((m) => {
      if (!m?.id || m.kind === 'tts') return false;
      if (filterKind === 'free') {
        const isFree = Boolean(m.isFree) || /free/i.test(m.id);
        if (!isFree) return false;
      } else if (filterKind !== 'all' && m.kind !== filterKind) {
        return false;
      }
      if (q && !m.id.toLowerCase().includes(q) && !String(m.label || '').toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [models, filterKind, modelSearch]);

  if (!provider) return null;

  const isAcp = provider.type === 'acp';
  const isLocal = provider.type === 'local';
  const isTts = provider.type === 'tts' || Boolean(provider.ttsProtocol);
  const binaryPath = runtimeInfo?.binaryPath || provider.binaryPath || '';
  const acpInstalled = Boolean(runtimeInfo?.installed || binaryPath);
  const accountLabel = provider.accountLabel || runtimeInfo?.accountLabel || '';
  const tierLabel = provider.tierLabel || runtimeInfo?.tierLabel || '';
  const quota = provider.quota || null;
  const consoleUrl = quota?.consoleUrl || provider.consoleUrl || provider.officialUrl || '';

  const activeProgress = installProgress && (
    installProgress.providerId === provider.id
    || (provider.acpAgentId && installProgress.agentId === provider.acpAgentId)
  ) ? installProgress : null;

  const handleInstallAcp = async () => {
    const agentId = provider.acpAgentId || provider.id;
    if (!agentId) return;
    setBusyAction('install');
    setStatusNotice({ type: 'info', text: `正在从官方 ACP 注册表下载并安装 ${provider.name} 运行时...` });
    try {
      const res = await window.zaowuAPI?.installAcpRuntime?.({
        agentId,
        providerId: provider.id,
      });
      if (res?.state) onStateChange?.(res.state);
      if (res?.ok) {
        setStatusNotice({ type: 'ok', text: `${provider.name} 运行时已安装就绪，正在拉取可用模型...` });
        const probeRes = await window.zaowuAPI?.probeProvider?.({
          providerId: provider.id,
          autoBindIfEmpty: true,
        });
        if (probeRes?.state) onStateChange?.(probeRes.state);
        if (probeRes?.ok) {
          setStatusNotice({ type: 'ok', text: `${provider.name} 已就绪，共发现 ${probeRes.models?.length || 0} 个模型。` });
        }
        onShowToast?.(`${provider.name} 运行时安装完成`, 'ok');
      } else {
        setStatusNotice({ type: 'err', text: cleanIpcError(res?.error, '安装托管运行时失败') });
      }
    } catch (err) {
      setStatusNotice({ type: 'err', text: cleanIpcError(err, '安装托管运行时失败') });
    } finally {
      setBusyAction('');
    }
  };

  const handleLoginAcp = async () => {
    setBusyAction('login');
    try {
      const res = await window.zaowuAPI?.loginAcpProvider?.({
        providerId: provider.id,
        acpAgentId: provider.acpAgentId,
        binaryPath,
      });
      if (res?.state) onStateChange?.(res.state);
      if (res?.ok) {
        setStatusNotice({ type: 'ok', text: res.message || '已拉起账号登录流程，登录完成后请刷新检测。' });
      } else {
        setStatusNotice({ type: 'err', text: cleanIpcError(res?.error, '拉起账号登录失败') });
      }
    } catch (err) {
      setStatusNotice({ type: 'err', text: cleanIpcError(err, '拉起账号登录失败') });
    } finally {
      setBusyAction('');
    }
  };

  const handleProbeProvider = async () => {
    setBusyAction('probe');
    setStatusNotice({ type: 'info', text: isAcp ? `正在探测 ${provider.name} 可用模型与账号状态...` : '正在连接服务商并拉取模型列表...' });
    try {
      if (!isAcp && isCustomEditable && customName.trim() && customName.trim() !== provider.name) {
        await window.zaowuAPI?.saveProviderConfig?.({
          providerId: provider.id,
          name: customName.trim(),
        });
      }
      const res = await window.zaowuAPI?.probeProvider?.({
        providerId: provider.id,
        baseUrl: isAcp ? provider.baseUrl : baseUrl,
        apiProtocol: isAcp ? 'acp' : apiProtocol,
        customChatPath,
        customHeaders,
        apiKey: apiKey.trim() ? apiKey.trim() : undefined,
        autoBindIfEmpty: true,
      });
      if (res?.state) onStateChange?.(res.state);
      if (res?.ok) {
        setApiKey('');
        const c = res.counts || {};
        setStatusNotice({
          type: 'ok',
          text: `连接成功：共发现 ${c.total ?? res.models?.length ?? 0} 个模型（文本 ${c.llm || 0} / 生图 ${c.image || 0} / 视频 ${c.video || 0}）`,
        });
        window.zaowuAPI?.fetchProviderQuota?.({ providerId: provider.id })
          .then((qRes) => {
            if (qRes?.state) onStateChange?.(qRes.state);
            if (qRes?.usageSummary) setUsageSummary(qRes.usageSummary);
          })
          .catch(() => {});
      } else {
        setStatusNotice({ type: 'err', text: cleanIpcError(res?.error, '连接或拉取模型失败') });
      }
    } catch (err) {
      setStatusNotice({ type: 'err', text: cleanIpcError(err, '连接失败') });
    } finally {
      setBusyAction('');
    }
  };

  const handleSaveApiConfig = async () => {
    setBusyAction('save');
    try {
      const nextName = isCustomEditable && customName.trim() ? customName.trim() : provider.name;
      const res = await window.zaowuAPI?.saveProviderConfig?.({
        providerId: provider.id,
        ...(isCustomEditable && nextName ? { name: nextName } : {}),
        baseUrl,
        apiProtocol,
        ...(isTts ? { type: 'tts', ttsProtocol, ttsModelId: ttsModelId.trim(), ttsVoiceId: ttsVoiceId.trim(), ttsEndpoint: ttsEndpoint.trim() } : {}),
        customChatPath,
        customHeaders,
        enabled: true,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      if (res?.state) onStateChange?.(res.state);
      if (isTts && window.zaowuAPI?.saveSlotBindings) {
        const ttsModelIdForBinding = ttsModelId.trim() || provider.cachedModels?.find((m) => m?.kind === 'tts')?.id || '';
        const bindRes = await window.zaowuAPI.saveSlotBindings({
          ...(slotBindings || {}),
          tts: {
            ...(slotBindings?.tts || {}),
            providerId: provider.id,
            modelId: ttsModelIdForBinding,
            defaultVoiceId: ttsVoiceId.trim(),
            speed: Number(ttsSpeed) || 1,
          },
        });
        if (bindRes?.state) onStateChange?.(bindRes.state);
      }
      setApiKey('');
      setStatusNotice({ type: 'ok', text: '服务商配置已保存（密钥经本机系统级加密存储）。' });
      onShowToast?.(`${nextName || provider.name} 配置已保存`, 'ok');
    } catch (err) {
      setStatusNotice({ type: 'err', text: cleanIpcError(err, '保存配置失败') });
    } finally {
      setBusyAction('');
    }
  };

  const handleAddManualModel = async () => {
    const cleanId = manualModelId.trim();
    if (!cleanId) {
      onShowToast?.('请先输入要添加的模型 ID（如 seedance2.0mini）', 'warn');
      return;
    }
    setBusyAction('manual');
    try {
      const nextName = isCustomEditable && customName.trim() ? customName.trim() : provider.name;
      const saveRes = await window.zaowuAPI?.saveProviderConfig?.({
        providerId: provider.id,
        ...(isCustomEditable && nextName ? { name: nextName } : {}),
        ...(!isAcp ? { baseUrl, apiProtocol, customChatPath, customHeaders, enabled: true } : {}),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        addManualModel: { id: cleanId, kind: manualModelKind, label: cleanId },
      });
      if (saveRes?.state) onStateChange?.(saveRes.state);
      if (apiKey.trim()) setApiKey('');

      await onBindSlot?.(manualModelKind, provider.id, cleanId, saveRes?.state?.slotBindings || null);
      setManualModelId('');
      if (filterKind !== 'all' && filterKind !== manualModelKind) {
        setFilterKind('all');
      }
      const slotName = KIND_LABELS[manualModelKind] || manualModelKind;
      setStatusNotice({ type: 'ok', text: `已手动添加模型「${cleanId}」并绑定到「${slotName}」槽位。` });
      onShowToast?.(`已添加「${cleanId}」并设为默认${slotName}模型`, 'ok');
    } catch (err) {
      const msg = cleanIpcError(err, '手动添加模型失败');
      setStatusNotice({ type: 'err', text: msg });
      onShowToast?.(msg, 'err');
    } finally {
      setBusyAction('');
    }
  };

  const handleRemoveManualModel = async (modelId) => {
    if (!modelId) return;
    try {
      const res = await window.zaowuAPI?.saveProviderConfig?.({
        providerId: provider.id,
        removeManualModel: modelId,
      });
      if (res?.state) onStateChange?.(res.state);
      onShowToast?.(`已移除手动模型「${modelId}」`, 'info');
    } catch (err) {
      onShowToast?.(cleanIpcError(err, '移除模型失败'), 'err');
    }
  };

  const handlePreviewTts = async () => {
    setTtsPreviewBusy(true);
    setStatusNotice({ type: 'info', text: '正在调用 TTS 服务商生成试听音频…' });
    try {
      const res = await window.zaowuAPI?.previewTtsVoice?.({
        providerId: provider.id,
        modelId: ttsModelId || provider.ttsModelId || '',
        voiceId: ttsVoiceId,
        speed: ttsSpeed,
        ttsProtocol,
        baseUrl: baseUrl.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ttsEndpoint: ttsEndpoint.trim(),
        customHeaders,
        text: '你好，我是造物角色音色试听。今天也要把故事讲得更好。',
      });
      if (!res?.ok) {
        setStatusNotice({ type: 'err', text: cleanIpcError(res?.error, 'TTS 试听失败') });
        return;
      }
      setTtsPreviewUrl(toMediaUrl(res.audioPath));
      setStatusNotice({ type: 'ok', text: `试听生成成功：${res.engineUsed || ttsProtocol} · ${Number(res.durationSec || 0).toFixed(2)}s` });
    } catch (err) {
      setStatusNotice({ type: 'err', text: cleanIpcError(err, 'TTS 试听失败') });
    } finally {
      setTtsPreviewBusy(false);
    }
  };

  const handleTestChat = async () => {
    const testModel = (slotBindings?.llm?.providerId === provider.id && slotBindings?.llm?.modelId)
      || models.find((m) => m.kind === 'llm')?.id
      || (manualModelKind === 'llm' && manualModelId.trim() ? manualModelId.trim() : '')
      || models[0]?.id
      || '';
    if (!testModel) {
      setStatusNotice({ type: 'err', text: '请先拉取模型列表或手动添加一个文本模型后再测试对话。' });
      return;
    }
    setBusyAction('test');
    setStatusNotice({ type: 'info', text: `正在使用模型「${testModel}」发起实测对话...` });
    try {
      const res = await window.zaowuAPI?.testModelChat?.({
        providerId: provider.id,
        baseUrl: isAcp ? provider.baseUrl : baseUrl,
        apiProtocol: isAcp ? 'acp' : apiProtocol,
        customChatPath,
        customHeaders,
        apiKey: apiKey.trim() ? apiKey.trim() : undefined,
        model: testModel,
      });
      if (res?.state) onStateChange?.(res.state);
      if (res?.ok) {
        setApiKey('');
        setStatusNotice({
          type: 'ok',
          text: `对话测通成功！模型：${res.modelUsed || testModel}`,
        });
      } else {
        setStatusNotice({ type: 'err', text: cleanIpcError(res?.error, '对话测通失败') });
      }
    } catch (err) {
      setStatusNotice({ type: 'err', text: cleanIpcError(err, '对话测通失败') });
    } finally {
      setBusyAction('');
    }
  };

  const handleClearKey = async () => {
    if (!clearKeyArmed) {
      setClearKeyArmed(true);
      return;
    }
    setClearKeyArmed(false);
    const res = await window.zaowuAPI?.saveProviderConfig?.({
      providerId: provider.id,
      clearKey: true,
    });
    if (res?.state) onStateChange?.(res.state);
    setApiKey('');
    setStatusNotice({ type: 'ok', text: '已从本机清除该服务商保存的 API Key。' });
  };

  const handleDisconnect = async () => {
    if (!disconnectArmed) {
      setDisconnectArmed(true);
      return;
    }
    setDisconnectArmed(false);
    const removeCustom = !isBuiltin;
    const res = await window.zaowuAPI?.disconnectProvider?.({
      providerId: provider.id,
      removeCustom,
    });
    if (res?.state) onStateChange?.(res.state);
    onShowToast?.(removeCustom ? `已移除自定义服务商 ${provider.name}` : `已断开 ${provider.name}`, 'info');
    if (removeCustom) onBack?.();
  };

  const handleFetchQuota = async () => {
    setBusyAction('quota');
    try {
      const res = await window.zaowuAPI?.fetchProviderQuota?.({ providerId: provider.id });
      if (res?.state) onStateChange?.(res.state);
      if (res?.usageSummary) setUsageSummary(res.usageSummary);
      if (isAcp && acpInstalled && models.length === 0 && window.zaowuAPI?.probeProvider) {
        const probeRes = await window.zaowuAPI.probeProvider({ providerId: provider.id }).catch(() => null);
        if (probeRes?.state) onStateChange?.(probeRes.state);
      }
      if (res?.quota?.statusText) {
        setStatusNotice({ type: res.ok ? 'ok' : 'info', text: `额度状态：${res.quota.statusText}` });
      }
    } catch (err) {
      setStatusNotice({ type: 'err', text: cleanIpcError(err, '额度探测失败') });
    } finally {
      setBusyAction('');
    }
  };

  const handleProbeModelThought = async (modelId) => {
    if (!modelId || probingModelId) return;
    setProbingModelId(modelId);
    try {
      const res = await window.zaowuAPI?.probeModelThinking?.({
        providerId: provider.id,
        modelId,
        forceRefresh: true,
      });
      if (res?.state) onStateChange?.(res.state);
      if (res?.supported) {
        const optsText = (res.options || []).map((o) => o.label || o.value).join(' / ');
        onShowToast?.(`探测到 ${modelId} 思考程度：${optsText}`, 'ok');
      } else if (res?.fixedReasoning) {
        onShowToast?.(`${modelId} 默认固定启用深度思考`, 'info');
      } else {
        onShowToast?.(`${modelId} 暂不提供思考程度切换`, 'info');
      }
    } catch (err) {
      onShowToast?.(cleanIpcError(err, '探测思考能力失败'), 'err');
    } finally {
      setProbingModelId('');
    }
  };

  const todayStats = usageSummary?.today || { inputTokens: 0, outputTokens: 0, imageCount: 0, videoSeconds: 0, videoCount: 0 };
  const monthStats = usageSummary?.month || { inputTokens: 0, outputTokens: 0, imageCount: 0, videoSeconds: 0, videoCount: 0 };

  return (
    <div>
      <div className="zw-pv-detail-head">
        <button type="button" className="zw-btn sm ghost" onClick={onBack}>
          <ZwIcon name="chevron-left" size={14} />
          <span>返回服务商列表</span>
        </button>

        <div className="zw-pv-ic">
          <ZwIcon name={getProviderIconName(provider)} size={18} />
        </div>

        <div className="zw-pv-detail-title">
          <h3>
            <span>{provider.name}</span>
            <span className="zw-badge">
              {isAcp ? 'ACP 本地助手' : isLocal ? '本地模型引擎' : 'API 服务商'}
            </span>
            {tierLabel && <span className="zw-badge ok">{tierLabel}</span>}
            {accountLabel && <span className="zw-badge acc">{accountLabel}</span>}
          </h3>
          {provider.subtitle && <div className="zw-note">{provider.subtitle}</div>}
        </div>

        <div className="zw-inline">
          {consoleUrl && (
            <button
              type="button"
              className="zw-btn sm ghost"
              onClick={() => window.zaowuAPI?.openExternal?.(consoleUrl)}
            >
              <ZwIcon name="external-link" size={13} />
              <span>官网控制台</span>
            </button>
          )}
          {(provider.enabled || provider.hasSavedKey || !isBuiltin) && (
            <button
              type="button"
              className={`zw-btn sm ${disconnectArmed ? 'danger-solid' : 'ghost danger'}`}
              onClick={handleDisconnect}
            >
              {disconnectArmed ? '再次点击确认断开' : (isBuiltin ? '断开并清除密钥' : '删除服务商')}
            </button>
          )}
        </div>
      </div>

      {/* 接入配置卡片 */}
      {isAcp ? (
        <div className="zw-box u-grid u-g10">
          <div className="u-flex u-ac u-jb u-wrap u-g8">
            <div className="u-grid u-g4">
              <div className="u-flex u-ac u-g8">
                <b className="u-fs13">运行环境</b>
                <span className={`zw-badge ${acpInstalled ? 'ok' : 'warn'}`}>
                  {acpInstalled ? '已安装就绪' : '未安装'}
                </span>
                {runtimeInfo?.version && <span className="zw-code">{runtimeInfo.version}</span>}
              </div>
              <div className="zw-note u-breakall">
                {acpInstalled
                  ? `可执行路径：${binaryPath}`
                  : '尚未在本机检测到该助手，可一键从官方 ACP 注册表下载托管运行时。'}
              </div>
            </div>

            <div className="zw-inline u-wrap">
              {provider.supportsManagedDownload && (
                <button
                  type="button"
                  className="zw-btn sm pri"
                  disabled={busyAction === 'install'}
                  onClick={handleInstallAcp}
                >
                  <ZwIcon name="download" size={13} />
                  <span>{busyAction === 'install' ? '正在安装...' : (acpInstalled ? '更新 / 重装运行时' : '一键下载托管运行时')}</span>
                </button>
              )}
              <button
                type="button"
                className="zw-btn sm"
                disabled={busyAction === 'login'}
                onClick={handleLoginAcp}
              >
                <ZwIcon name="user-round" size={13} />
                <span>{busyAction === 'login' ? '正在打开...' : (accountLabel ? '切换 / 重新登录账号' : '官网账号登录')}</span>
              </button>
              <button
                type="button"
                className="zw-btn sm"
                disabled={busyAction === 'probe' || !acpInstalled}
                onClick={handleProbeProvider}
              >
                <ZwIcon name="refresh-cw" size={13} />
                <span>{busyAction === 'probe' ? '探测中...' : '刷新模型与能力'}</span>
              </button>
            </div>
          </div>

          {activeProgress && (
            <div className="u-grid u-g4">
              <div className="u-flex u-jb u-fs11 u-c2">
                <span>{activeProgress.message || '正在下载运行时...'}</span>
                <span className="zw-mono">{typeof activeProgress.percent === 'number' ? `${Math.round(activeProgress.percent)}%` : ''}</span>
              </div>
              <div className="zw-prog-track">
                <div
                  className="zw-prog-fill"
                  style={{ transform: `scaleX(${Math.max(0.05, Math.min(1, (activeProgress.percent || 0) / 100))})` }}
                />
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="zw-box u-grid u-g12">
          {isCustomEditable && (
            <div className="zw-fld">
              <label>服务商名称（可自定义区分对话站 / 生图站 / 视频站）</label>
              <input
                type="text"
                className="zw-inp"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder="如：我的视频站 / 生图站"
              />
            </div>
          )}

          <div className="zw-grid2">
            <div className="zw-fld">
              <label>接口地址 (Base URL)</label>
              <input
                type="text"
                className="zw-inp zw-mono"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.example.com/v1"
                spellCheck={false}
              />
            </div>

            {provider.needsApiKey !== false && !isLocal && (
              <div className="zw-fld">
                <label>
                  <span>API Key</span>
                  {provider.hasSavedKey && (
                    <span className="zw-badge ok">已加密保存：{provider.keyHint}</span>
                  )}
                </label>
                <div className="zw-inline">
                  <input
                    type={showKey ? 'text' : 'password'}
                    className="zw-inp zw-mono"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder={provider.hasSavedKey ? '留空沿用已存密钥，或填新密钥覆盖' : '填写 API Key（系统级加密存储）'}
                    spellCheck={false}
                  />
                  <button type="button" className="zw-btn sm ghost" onClick={() => setShowKey((v) => !v)}>
                    {showKey ? '隐藏' : '显示'}
                  </button>
                  {provider.hasSavedKey && (
                    <button
                      type="button"
                      className={`zw-btn sm ${clearKeyArmed ? 'danger-solid' : 'ghost danger'}`}
                      onClick={handleClearKey}
                    >
                      {clearKeyArmed ? '再点确认' : '清除'}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="zw-inline u-wrap">
            <button
              type="button"
              className="zw-btn sm pri"
              disabled={busyAction !== ''}
              onClick={handleProbeProvider}
            >
              <ZwIcon name="refresh-cw" size={13} />
              <span>{busyAction === 'probe' ? '连接中...' : '一键连接并拉取模型'}</span>
            </button>
            <button
              type="button"
              className="zw-btn sm"
              disabled={busyAction !== '' || (models.length === 0 && !manualModelId.trim())}
              onClick={handleTestChat}
            >
              <ZwIcon name="message-square" size={13} />
              <span>{busyAction === 'test' ? '测通中...' : '测试对话连通性'}</span>
            </button>
            <button
              type="button"
              className="zw-btn sm ghost"
              disabled={busyAction !== ''}
              onClick={handleSaveApiConfig}
            >
              <ZwIcon name="save" size={13} />
              <span>{busyAction === 'save' ? '保存中...' : '仅保存配置'}</span>
            </button>
          </div>

          {isTts && (
            <div className="zw-pv-tts-block u-mt12">
              <div className="zw-grid2">
                <div className="zw-fld">
                  <label>TTS 协议</label>
                  <select className="zw-sel" value={ttsProtocol} onChange={(e) => setTtsProtocol(e.target.value)}>
                    <option value="openai_tts">OpenAI 兼容 TTS (/v1/audio/speech)</option>
                    <option value="fish_audio">Fish Audio 原生 (/v1/tts)</option>
                    <option value="minimax_tts">MiniMax Speech</option>
                    <option value="edge_tts_free">Edge TTS 免费兜底</option>
                  </select>
                </div>
                <div className="zw-fld">
                  <label>默认音色 ID（voice / reference_id）</label>
                  <input
                    type="text"
                    className="zw-inp zw-mono"
                    value={ttsVoiceId}
                    onChange={(e) => setTtsVoiceId(e.target.value)}
                    placeholder="如 s3-pro-free 的 32 位 reference_id / alloy / zh-CN-YunxiNeural"
                    spellCheck={false}
                  />
                </div>
                <div className="zw-fld">
                  <label>TTS 模型 ID</label>
                  <input
                    type="text"
                    className="zw-inp zw-mono"
                    value={ttsModelId}
                    onChange={(e) => setTtsModelId(e.target.value)}
                    placeholder="如 s3-pro-free / tts-1 / speech-02-hd"
                    spellCheck={false}
                  />
                </div>
                <div className="zw-fld">
                  <label>语速（0.25–4）</label>
                  <input
                    type="number"
                    min="0.25"
                    max="4"
                    step="0.05"
                    className="zw-inp"
                    value={ttsSpeed}
                    onChange={(e) => setTtsSpeed(Number(e.target.value) || 1)}
                  />
                </div>
                <div className="zw-fld">
                  <label>MiniMax Endpoint（仅 minimax_tts）</label>
                  <input
                    type="text"
                    className="zw-inp zw-mono"
                    value={ttsEndpoint}
                    onChange={(e) => setTtsEndpoint(e.target.value)}
                    placeholder="留空则用 baseUrl + /v1/t2a_v2"
                    spellCheck={false}
                  />
                </div>
              </div>
              <div className="zw-inline u-wrap u-mt8">
                <button type="button" className="zw-btn sm" disabled={ttsPreviewBusy} onClick={handlePreviewTts}>
                  <ZwIcon name="audio-lines" size={13} />
                  <span>{ttsPreviewBusy ? '试听生成中…' : '一键试听测试'}</span>
                </button>
                {ttsPreviewUrl && <audio controls autoPlay src={ttsPreviewUrl} style={{ height: 32, maxWidth: 280 }} />}
              </div>
            </div>
          )}

          <details className="zw-pv-fold" open={Boolean(customChatPath || customHeaders)}>
            <summary>
              <ZwIcon name="chevron-right" size={13} className="zw-chev" />
              <span>高级设置（API 协议、自定义路径与请求头）</span>
            </summary>
            <div className="zw-pv-fold-body">
              <div className="zw-fld">
                <label>API 协议</label>
                <select
                  className="zw-sel"
                  value={apiProtocol}
                  onChange={(e) => setApiProtocol(e.target.value)}
                >
                  {API_PROTOCOL_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
              <div className="zw-grid2">
                <div className="zw-fld">
                  <label>自定义对话末端路径或完整 URL</label>
                  <input
                    type="text"
                    className="zw-inp zw-mono"
                    value={customChatPath}
                    onChange={(e) => setCustomChatPath(e.target.value)}
                    placeholder="/chat/completions"
                    spellCheck={false}
                  />
                </div>
                <div className="zw-fld">
                  <label>自定义 HTTP 请求头（每行 Key: Value）</label>
                  <textarea
                    rows={2}
                    className="zw-ta zw-mono"
                    value={customHeaders}
                    onChange={(e) => setCustomHeaders(e.target.value)}
                    placeholder="X-Org: zaowu"
                    spellCheck={false}
                  />
                </div>
              </div>
            </div>
          </details>
        </div>
      )}

      {statusNotice.text && (
        <div className="zw-kv u-mt10">
          <span className={`zw-badge ${statusNotice.type === 'ok' ? 'ok' : statusNotice.type === 'err' ? 'err' : 'acc'}`}>
            {statusNotice.type === 'ok' ? '就绪' : statusNotice.type === 'err' ? '异常' : '提示'}
          </span>
          <span>{statusNotice.text}</span>
        </div>
      )}

      {/* 额度与本月消耗面板 */}
      <h4 className="u-jb">
        <span className="u-iflex u-g8 u-ac">
          <ZwIcon name="scale" size={15} />额度与本月消耗
        </span>
        <button
          type="button"
          className="zw-btn sm ghost"
          disabled={busyAction === 'quota'}
          onClick={handleFetchQuota}
        >
          <ZwIcon name="refresh-cw" size={12} />
          <span>{busyAction === 'quota' ? '查询中...' : '刷新额度'}</span>
        </button>
      </h4>
      <div className="zw-box">
        <div className="u-flex u-ac u-jb u-wrap u-g8">
          <div className="u-flex u-ac u-g8 u-wrap">
            <span className={`zw-badge ${quota?.rateLimit?.limited ? 'warn' : quota?.ok ? 'ok' : ''}`}>
              {quota?.rateLimit?.limited
                ? `限流冷却 · ${quota.rateLimit.remainingSec}s`
                : (quota?.statusText || (isAcp ? '官方客户端托管额度' : isLocal ? '本机离线免费推理' : '点击右上角「刷新额度」拉取最新状态'))}
            </span>
            {quota?.kind === 'console_only' && (
              <span className="zw-note">该平台未开放程序化余额接口，请以上方控制台或官方账单为准。</span>
            )}
          </div>
          {consoleUrl && (
            <button
              type="button"
              className="zw-btn sm ghost"
              onClick={() => window.zaowuAPI?.openExternal?.(consoleUrl)}
            >
              <ZwIcon name="external-link" size={12} />
              <span>前往官网控制台</span>
            </button>
          )}
        </div>

        <div className="zw-pv-quota-grid">
          <div className="zw-pv-stat">
            <span>今日文本 Token</span>
            <b>{formatTokenCount((todayStats.inputTokens || 0) + (todayStats.outputTokens || 0))}</b>
            <small>输入 {formatTokenCount(todayStats.inputTokens)} / 输出 {formatTokenCount(todayStats.outputTokens)}</small>
          </div>
          <div className="zw-pv-stat">
            <span>本月文本 Token</span>
            <b>{formatTokenCount((monthStats.inputTokens || 0) + (monthStats.outputTokens || 0))}</b>
            <small>共 {monthStats.requests || 0} 次请求</small>
          </div>
          <div className="zw-pv-stat">
            <span>本月生图</span>
            <b>{monthStats.imageCount || 0} 张</b>
            <small>今日 {todayStats.imageCount || 0} 张</small>
          </div>
          <div className="zw-pv-stat">
            <span>本月视频生成</span>
            <b>{monthStats.videoSeconds || 0} 秒</b>
            <small>共 {monthStats.videoCount || 0} 次 · 今日 {todayStats.videoSeconds || 0} 秒</small>
          </div>
        </div>
      </div>

      {/* 可用模型列表与手动添加模型 */}
      <h4>
        <ZwIcon name="layers" size={15} />可用模型（{models.length}）
      </h4>
      <div className="zw-box u-grid u-g10">
        {!isAcp && (
          <div className="zw-pv-manual-bar">
            <input
              type="text"
              className="zw-inp zw-mono"
              value={manualModelId}
              onChange={(e) => setManualModelId(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleAddManualModel();
              }}
              placeholder="手动输入模型 ID（当接口未自动列出时填写，如 seedance2.0mini）"
              spellCheck={false}
            />
            <div className="zw-seg" role="group" aria-label="手动模型类别">
              {[
                ['llm', '文本'],
                ['image', '生图'],
                ['video', '视频'],
              ].map(([k, lb]) => (
                <button
                  key={k}
                  type="button"
                  className={manualModelKind === k ? 'on' : ''}
                  onClick={() => setManualModelKind(k)}
                >
                  {lb}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="zw-btn sm pri"
              disabled={busyAction !== ''}
              onClick={handleAddManualModel}
            >
              <ZwIcon name="plus" size={13} />
              <span>{busyAction === 'manual' ? '添加中...' : '添加并设为默认'}</span>
            </button>
          </div>
        )}

        <div className="zw-inline u-wrap u-jb">
          <div className="zw-seg">
            {[
              ['all', '全部'],
              ['llm', '文本'],
              ['image', '生图'],
              ['video', '视频'],
              ['free', '免费'],
            ].map(([k, lb]) => (
              <button key={k} type="button" className={filterKind === k ? 'on' : ''} onClick={() => setFilterKind(k)}>
                {lb}
              </button>
            ))}
          </div>
          <input
            type="search"
            className="zw-inp"
            style={{ maxWidth: 220, padding: '4px 10px' }}
            value={modelSearch}
            onChange={(e) => setModelSearch(e.target.value)}
            placeholder="筛选模型名称..."
          />
        </div>

        {models.length === 0 ? (
          <div className="zw-empty-n u-m0">
            暂无缓存模型。{isAcp ? '请先安装运行时并点击「刷新模型与能力」。' : '可点击上方「一键连接并拉取模型」，或直接在上方手动输入模型 ID 添加。'}
          </div>
        ) : filteredModels.length === 0 ? (
          <div className="zw-empty-n u-m0">没有匹配当前筛选条件的模型。</div>
        ) : (
          <div className="zw-pv-model-list u-m0">
            {filteredModels.map((m) => {
              const isFree = Boolean(m.isFree) || /free/i.test(m.id);
              const tInfo = thoughtCache[m.id];
              const thoughtSummary = formatThoughtSummary(tInfo);
              const isLlmBound = slotBindings?.llm?.providerId === provider.id && slotBindings?.llm?.modelId === m.id;
              const isFallbackBound = slotBindings?.fallbackLlm?.providerId === provider.id && slotBindings?.fallbackLlm?.modelId === m.id;
              const isImgBound = slotBindings?.image?.providerId === provider.id && slotBindings?.image?.modelId === m.id;
              const isVidBound = slotBindings?.video?.providerId === provider.id && slotBindings?.video?.modelId === m.id;

              return (
                <div key={m.id} className="zw-pv-model-item">
                  <div className="zw-pv-model-info">
                    <div className="zw-pv-model-name">
                      <span>{m.id}</span>
                      {isFree && <span className="zw-pv-tag free">免费</span>}
                      {m.manual && <span className="zw-pv-tag">手动</span>}
                      <span className="zw-pv-tag">
                        {m.kind === 'image' ? '生图' : m.kind === 'video' ? '视频' : m.kind === 'other' ? '其他' : '文本'}
                      </span>
                    </div>
                    {thoughtSummary && (
                      <div className="zw-pv-model-tags">
                        <span className="zw-pv-tag think">{thoughtSummary}</span>
                      </div>
                    )}
                  </div>

                  <div className="zw-pv-model-acts">
                    {m.kind === 'llm' && (
                      <>
                        {!tInfo && (
                          <button
                            type="button"
                            className="zw-btn sm ghost"
                            disabled={probingModelId === m.id}
                            onClick={() => handleProbeModelThought(m.id)}
                          >
                            <span>{probingModelId === m.id ? '探测中...' : '探测思考'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className={`zw-btn sm ${isLlmBound ? 'ok' : ''}`}
                          onClick={() => onBindSlot?.('llm', provider.id, m.id)}
                        >
                          {isLlmBound ? '已设为创作大脑' : '设为创作大脑'}
                        </button>
                        <button
                          type="button"
                          className={`zw-btn sm ${isFallbackBound ? 'ok' : 'ghost'}`}
                          onClick={() => onBindSlot?.('fallbackLlm', provider.id, m.id)}
                        >
                          {isFallbackBound ? '已设为备用' : '设为备用'}
                        </button>
                      </>
                    )}
                    {m.kind === 'image' && (
                      <button
                        type="button"
                        className={`zw-btn sm ${isImgBound ? 'ok' : ''}`}
                        onClick={() => onBindSlot?.('image', provider.id, m.id)}
                      >
                        {isImgBound ? '已设为生图' : '设为画面生图'}
                      </button>
                    )}
                    {m.kind === 'video' && (
                      <button
                        type="button"
                        className={`zw-btn sm ${isVidBound ? 'ok' : ''}`}
                        onClick={() => onBindSlot?.('video', provider.id, m.id)}
                      >
                        {isVidBound ? '已设为视频' : '设为动态视频'}
                      </button>
                    )}
                    {m.manual && (
                      <button
                        type="button"
                        className="zw-btn sm ghost danger"
                        title="移除此手动添加的模型"
                        onClick={() => handleRemoveManualModel(m.id)}
                      >
                        <ZwIcon name="trash-2" size={12} />
                        <span>移除</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
