import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { SLOT_META, FALLBACK_SLOT_META } from '../../constants.js';
import { ZwIcon } from '../Icons.jsx';
import { ZwSelect, ZwModelPicker } from '../ui/index.js';
import FfmpegSetupCard from '../FfmpegSetupCard.jsx';
import { renderSwitch } from './settings-shared.jsx';
import ProviderDetailPanel, { getProviderIconName, cleanIpcError } from './ProviderDetailPanel.jsx';
import { useI18n } from '../../hooks/useI18n.js';
import { translate as translateMessage } from '../../../shared/i18n.cjs';
import {
  resolveImageModelCapabilities,
  resolveVideoModelCapabilities,
} from '../../../shared/media-capabilities.cjs';

const SLOT_ICONS = {
  llm: 'brain',
  fallbackLlm: 'shield-check',
  image: 'image',
  video: 'video',
  tts: 'audio-lines',
};

function encodeSlotValue(providerId, modelId) {
  if (!modelId) return '';
  return `${providerId || ''}::${modelId}`;
}

function decodeSlotValue(val) {
  const s = String(val || '');
  const idx = s.indexOf('::');
  if (idx < 0) return { providerId: '', modelId: s };
  return { providerId: s.slice(0, idx), modelId: s.slice(idx + 2) };
}

function isProviderConnected(provider, runtimeInfo, slotBindings = {}) {
  if (!provider) return false;
  if (provider.enabled) return true;
  if (provider.hasSavedKey) return true;
  if (provider.type === 'acp' && runtimeInfo?.installed && (runtimeInfo.loggedIn || provider.id === 'opencode')) {
    return true;
  }
  if (provider.type === 'local' && Array.isArray(provider.cachedModels) && provider.cachedModels.length > 0) {
    return true;
  }
  for (const b of Object.values(slotBindings || {})) {
    if (b?.providerId === provider.id && b?.modelId) return true;
  }
  return false;
}

function buildProviderSubtitle(provider, runtimeInfo, localServerInfo, language = 'zh-CN') {
  const tr = (key, vars) => translateMessage(language, key, vars);
  if (!provider) return '';
  if (provider.type === 'acp') {
    const installed = Boolean(runtimeInfo?.installed || provider.binaryPath);
    if (!installed) return tr('modelHub.runtimeNotDownloaded');
    const tier = provider.tierLabel || runtimeInfo?.tierLabel || '';
    const account = provider.accountLabel || runtimeInfo?.accountLabel || '';
    const freeCount = (provider.cachedModels || []).filter((m) => Boolean(m?.isFree) || /free/i.test(m?.id || '')).length;
    const totalCount = (provider.cachedModels || []).length;
    if (tier && account) return `${tier} · ${account}`;
    if (tier || account) return tr('modelHub.tierOnPc', { tier: tier || account });
    if (freeCount > 0) return tr('modelHub.availableFree', { n: freeCount });
    if (totalCount > 0) return tr('modelHub.availableModels', { n: totalCount });
    if (runtimeInfo?.loggedIn === false && provider.id !== 'opencode') return tr('modelHub.runtimeNotLoggedIn');
    return tr('modelHub.availableOnPc');
  }
  if (provider.type === 'local') {
    const count = (provider.cachedModels || []).length || (localServerInfo?.models?.length || 0);
    if (localServerInfo?.online || count > 0) {
      return tr('modelHub.localRunning', { n: count });
    }
    return tr('modelHub.localNotFound');
  }
  if (provider.quota?.rateLimit?.limited) {
    return tr('modelHub.rateLimit', { n: provider.quota.rateLimit.remainingSec });
  }
  if (provider.quota?.statusText && provider.quota.kind !== 'no_key') {
    const count = (provider.cachedModels || []).length;
    return count > 0 ? tr('modelHub.statusModels', { status: provider.quota.statusText, n: count }) : provider.quota.statusText;
  }
  if (provider.hasSavedKey || provider.enabled) {
    const count = (provider.cachedModels || []).length;
    return count > 0
      ? `${tr('modelHub.connectedModels', { n: count })}${provider.keyHint ? ` (${provider.keyHint})` : ''}`
      : `${tr('modelHub.keyConfigured')}${provider.keyHint ? ` (${provider.keyHint})` : ''}`;
  }
  return tr('modelHub.enterKey');
}

export default function ModelHubPage({
  active,
  appState,
  agentPrefs = {},
  onStateChange,
  onSaveUiPrefs,
  onShowToast,
  onDirtyChange,
  language = 'zh-CN',
}) {
  const { t } = useI18n(language);
  const [selectedProviderId, setSelectedProviderId] = useState('');
  const [providerSearch, setProviderSearch] = useState('');
  const [detecting, setDetecting] = useState(false);
  const [localServices, setLocalServices] = useState({ acpRuntimes: [], localServers: [] });
  const [installProgress, setInstallProgress] = useState(null);

  // 新建自定义服务商内联表单状态
  const [showNewPvForm, setShowNewPvForm] = useState(false);
  const [newPvName, setNewPvName] = useState('');
  const [newPvUrl, setNewPvUrl] = useState('');
  const [newPvKey, setNewPvKey] = useState('');
  const [newPvType, setNewPvType] = useState('api');
  const [creatingPv, setCreatingPv] = useState(false);

  // 底部 ACP 注册表与本地检测状态
  const [registryQuery, setRegistryQuery] = useState('');
  const [registryLoading, setRegistryLoading] = useState(false);
  const [registryAgents, setRegistryAgents] = useState([]);
  const [installingAgentId, setInstallingAgentId] = useState('');
  const [extraUrlInput, setExtraUrlInput] = useState('');
  const [customAgentName, setCustomAgentName] = useState('');
  const [customAgentCmd, setCustomAgentCmd] = useState('');
  const [customAgentArgs, setCustomAgentArgs] = useState('');
  const [showCustomAgentForm, setShowCustomAgentForm] = useState(false);

  const providersMap = useMemo(() => appState?.providers || {}, [appState?.providers]);
  const slotBindings = useMemo(() => appState?.slotBindings || {}, [appState?.slotBindings]);
  const localDetection = useMemo(
    () => appState?.localDetection || { enabled: true, extraServerUrls: [], customAcpAgents: [] },
    [appState?.localDetection],
  );

  useEffect(() => {
    onDirtyChange?.('model', false);
  }, [onDirtyChange]);

  const refreshProvidersAndLocal = useCallback(async (quiet = true) => {
    if (!window.zaowuAPI) return;
    setDetecting(true);
    try {
      const [detRes, listRes] = await Promise.all([
        window.zaowuAPI.detectLocalServices?.().catch(() => null),
        window.zaowuAPI.listProviders?.().catch(() => null),
      ]);
      if (detRes) {
        setLocalServices({
          acpRuntimes: Array.isArray(detRes.acpRuntimes) ? detRes.acpRuntimes : [],
          localServers: Array.isArray(detRes.localServers) ? detRes.localServers : [],
        });
        if (detRes.state) onStateChange?.(detRes.state);
      }
      if (listRes?.providers && !detRes?.state) {
        const full = await window.zaowuAPI.getState?.().catch(() => null);
        if (full) onStateChange?.(full);
      }
      if (!quiet) onShowToast?.(t('modelHub.refreshed'), 'ok');
    } finally {
      setDetecting(false);
    }
  }, [onStateChange, onShowToast]);

  useEffect(() => {
    if (!active) return undefined;
    refreshProvidersAndLocal(true);
    return undefined;
  }, [active, refreshProvidersAndLocal]);

  useEffect(() => {
    if (!window.zaowuAPI?.onAcpInstallProgress) return undefined;
    return window.zaowuAPI.onAcpInstallProgress((prog) => {
      if (!prog) return;
      setInstallProgress(prog);
      if (prog.stage === 'done' || prog.stage === 'error') {
        setTimeout(() => setInstallProgress(null), 1800);
      }
    });
  }, []);

  const runtimeByProviderId = useMemo(() => {
    const map = {};
    for (const rt of localServices.acpRuntimes || []) {
      if (rt?.id) map[rt.id] = rt;
    }
    return map;
  }, [localServices.acpRuntimes]);

  const localServerById = useMemo(() => {
    const map = {};
    for (const srv of localServices.localServers || []) {
      if (srv?.id) map[srv.id] = srv;
    }
    return map;
  }, [localServices.localServers]);

  const providerList = useMemo(() => {
    const list = Object.values(providersMap);
    const q = providerSearch.trim().toLowerCase();
    return list.filter((p) => {
      if (!p || !p.id) return false;
      if (!q) return true;
      return (
        String(p.name || '').toLowerCase().includes(q)
        || String(p.id || '').toLowerCase().includes(q)
        || String(p.subtitle || '').toLowerCase().includes(q)
      );
    });
  }, [providersMap, providerSearch]);

  const { connectedProviders, otherProviders } = useMemo(() => {
    const conn = [];
    const other = [];
    for (const p of providerList) {
      if (isProviderConnected(p, runtimeByProviderId[p.id], slotBindings)) {
        conn.push(p);
      } else {
        other.push(p);
      }
    }
    return { connectedProviders: conn, otherProviders: other };
  }, [providerList, runtimeByProviderId, slotBindings]);

  // 跨服务商聚合各槽位候选模型：
  // - 文本大脑与图像槽位均允许官方 ACP/CLI 订阅（如 ChatGPT Codex 原生生图、Antigravity Nano Banana 生图）；
  // - 视频与 TTS 槽位仍按正规媒体服务商精确过滤（Google Flow 网页会员视频走画布「网页接力」）。
  const buildCrossProviderOptions = useCallback((slotKey) => {
    const targetKind = slotKey === 'fallbackLlm' ? 'llm' : slotKey;
    const blockAcpSlot = targetKind === 'video' || targetKind === 'tts';
    const groups = [];
    for (const p of Object.values(providersMap)) {
      if (!p || !p.id) continue;
      if (blockAcpSlot && p.type === 'acp') continue;
      const models = Array.isArray(p.cachedModels) ? p.cachedModels : [];
      if (models.length === 0) continue;
      if (targetKind === 'image') {
        const imgModels = models.filter((m) => m && m.id && m.kind === 'image');
        if (imgModels.length > 0) groups.push({ provider: p, models: imgModels });
      } else if (targetKind === 'video') {
        const vidModels = models.filter((m) => m && m.id && m.kind === 'video');
        if (vidModels.length > 0) groups.push({ provider: p, models: vidModels });
      } else if (targetKind === 'tts') {
        const ttsModels = models.filter((m) => m && m.id && (m.kind === 'tts' || p.type === 'tts'));
        if (ttsModels.length > 0) groups.push({ provider: p, models: ttsModels });
      } else {
        const llmModels = models.filter((m) => m && m.id && m.kind === 'llm');
        const neutralModels = models.filter(
          (m) => m && m.id && m.kind !== 'llm' && m.kind !== 'image' && m.kind !== 'video' && m.kind !== 'tts' && m.kind !== 'other',
        );
        const items = [...llmModels, ...neutralModels];
        if (items.length > 0) groups.push({ provider: p, models: items });
      }
    }
    return groups;
  }, [providersMap]);

  // 保留名称 handleQuickSelectSlot 兼容槽位直选逻辑
  const handleQuickSelectSlot = async (slotKey, encodedValue, baseBindingsOverride = null) => {
    const { providerId, modelId } = decodeSlotValue(encodedValue);
    const baseBindings = baseBindingsOverride || slotBindings;
    const nextBindings = {
      ...baseBindings,
      [slotKey]: {
        ...(baseBindings[slotKey] && typeof baseBindings[slotKey] === 'object' ? baseBindings[slotKey] : {}),
        providerId,
        modelId,
        ...(slotKey === 'llm' || slotKey === 'fallbackLlm' ? { thoughtLevel: '' } : {}),
      },
    };
    try {
      const res = await window.zaowuAPI?.saveSlotBindings?.(nextBindings);
      if (res?.state) onStateChange?.(res.state);
      if (modelId && (slotKey === 'llm' || slotKey === 'fallbackLlm')) {
        window.zaowuAPI?.probeModelThinking?.({ providerId, modelId })
          .then((pRes) => {
            if (pRes?.state) onStateChange?.(pRes.state);
          })
          .catch(() => {});
      }
      onShowToast?.(modelId ? t('modelHub.bindingUpdated', { name: slotLabelOf(slotKey) }) : t('modelHub.bindingCleared'), 'ok');
    } catch (err) {
      onShowToast?.(cleanIpcError(err, t('modelHub.bindingSaveFailed')), 'err');
    }
  };

  const handleBindSlotFromDetail = async (slotKey, providerId, modelId, latestBindings = null) => {
    await handleQuickSelectSlot(slotKey, encodeSlotValue(providerId, modelId), latestBindings);
  };

  const handleCreateCustomProvider = async () => {
    const cleanName = newPvName.trim();
    const cleanUrl = newPvUrl.trim();
    const cleanKey = newPvKey.trim();
    if (!cleanName) {
      onShowToast?.(t('modelHub.nameRequired'), 'warn');
      return;
    }
    setCreatingPv(true);
    try {
      const pid = `custom_${Date.now().toString(36)}`;
      const res = await window.zaowuAPI?.saveProviderConfig?.({
        providerId: pid,
        name: cleanName,
        type: newPvType === 'tts' ? 'tts' : 'api',
        baseUrl: cleanUrl,
        ...(cleanKey ? { apiKey: cleanKey } : {}),
        ...(newPvType === 'tts' ? { ttsProtocol: 'openai_tts' } : {}),
        apiProtocol: 'auto',
        enabled: true,
      });
      if (res?.state) onStateChange?.(res.state);
      setNewPvName('');
      setNewPvUrl('');
      setNewPvKey('');
      setNewPvType('api');
      setShowNewPvForm(false);
      setSelectedProviderId(pid);
      onShowToast?.(t('modelHub.createdProvider', { name: cleanName }), 'ok');
    } catch (err) {
      onShowToast?.(cleanIpcError(err, t('modelHub.createProviderFailed')), 'err');
    } finally {
      setCreatingPv(false);
    }
  };

  const handleToggleLocalDetection = async (enabled) => {
    const res = await window.zaowuAPI?.saveLocalDetection?.({
      ...localDetection,
      enabled,
      detectNow: enabled,
    });
    if (res?.state) onStateChange?.(res.state);
    if (res?.detected) {
      setLocalServices({
        acpRuntimes: Array.isArray(res.detected.acpRuntimes) ? res.detected.acpRuntimes : [],
        localServers: Array.isArray(res.detected.localServers) ? res.detected.localServers : [],
      });
    }
    onShowToast?.(enabled ? t('modelHub.detectionOn') : t('modelHub.detectionOff'), 'info');
  };

  const handleAddExtraServerUrl = async () => {
    const clean = extraUrlInput.trim();
    if (!clean) return;
    const nextUrls = Array.from(new Set([...(localDetection.extraServerUrls || []), clean]));
    const res = await window.zaowuAPI?.saveLocalDetection?.({
      ...localDetection,
      extraServerUrls: nextUrls,
      detectNow: true,
    });
    if (res?.state) onStateChange?.(res.state);
    setExtraUrlInput('');
    onShowToast?.(t('modelHub.urlAdded'), 'ok');
  };

  const handleRemoveExtraServerUrl = async (url) => {
    const nextUrls = (localDetection.extraServerUrls || []).filter((u) => u !== url);
    const res = await window.zaowuAPI?.saveLocalDetection?.({
      ...localDetection,
      extraServerUrls: nextUrls,
    });
    if (res?.state) onStateChange?.(res.state);
  };

  const handleAddCustomAcpAgent = async () => {
    const name = customAgentName.trim();
    const binaryPath = customAgentCmd.trim();
    if (!name || !binaryPath) {
      onShowToast?.(t('modelHub.agentFieldsRequired'), 'warn');
      return;
    }
    const id = `custom_acp_${Date.now().toString(36)}`;
    const args = customAgentArgs.trim() ? customAgentArgs.trim().split(/\s+/) : [];
    const nextCustom = [...(localDetection.customAcpAgents || []), { id, name, binaryPath, args }];
    const res = await window.zaowuAPI?.saveLocalDetection?.({
      ...localDetection,
      customAcpAgents: nextCustom,
      detectNow: true,
    });
    if (res?.state) onStateChange?.(res.state);
    setCustomAgentName('');
    setCustomAgentCmd('');
    setCustomAgentArgs('');
    setShowCustomAgentForm(false);
    onShowToast?.(t('modelHub.agentAdded', { name }), 'ok');
  };

  const handleRemoveCustomAcpAgent = async (id) => {
    const nextCustom = (localDetection.customAcpAgents || []).filter((a) => a.id !== id);
    const res = await window.zaowuAPI?.saveLocalDetection?.({
      ...localDetection,
      customAcpAgents: nextCustom,
    });
    if (res?.state) onStateChange?.(res.state);
  };

  const handleSearchRegistry = async (forceRefresh = false) => {
    setRegistryLoading(true);
    try {
      const res = await window.zaowuAPI?.searchAcpRegistry?.({
        query: registryQuery,
        forceRefresh,
      });
      if (res?.ok && Array.isArray(res.agents)) {
        setRegistryAgents(res.agents);
      } else {
        onShowToast?.(res?.error || t('modelHub.registryFailed'), 'err');
      }
    } finally {
      setRegistryLoading(false);
    }
  };

  const handleInstallRegistryAgent = async (agent) => {
    if (!agent?.id) return;
    setInstallingAgentId(agent.id);
    try {
      const res = await window.zaowuAPI?.installAcpRuntime?.({ agentId: agent.id });
      if (res?.state) onStateChange?.(res.state);
      if (res?.ok) {
        onShowToast?.(t('modelHub.agentInstalled', { name: agent.name || agent.id }), 'ok');
        refreshProvidersAndLocal(true);
      } else {
        onShowToast?.(res?.error || t('modelHub.installFailed'), 'err');
      }
    } finally {
      setInstallingAgentId('');
    }
  };

  // 进入服务商详情视图
  const selectedProvider = selectedProviderId ? providersMap[selectedProviderId] : null;
  if (selectedProvider) {
    return (
      <ProviderDetailPanel
        provider={selectedProvider}
        runtimeInfo={runtimeByProviderId[selectedProvider.id]}
        slotBindings={slotBindings}
        usageSummary={appState?.usageSummary?.byProvider?.[selectedProvider.id] || null}
        installProgress={installProgress}
        isBuiltin={Boolean(appState?.providerCatalog?.some((c) => c.id === selectedProvider.id))}
        onBack={() => setSelectedProviderId('')}
        onStateChange={onStateChange}
        onShowToast={onShowToast}
        onBindSlot={handleBindSlotFromDetail}
        language={language}
      />
    );
  }

  const slotLabelOf = (key) => t(`modelHub.slot.${key === 'fallbackLlm' ? 'fallback' : key}Label`);
  const slotPlaceholderOf = (key) => t(`modelHub.slot.${key === 'fallbackLlm' ? 'fallback' : key}Placeholder`);

  const renderSlotCard = (slotMeta) => {
    const binding = slotBindings[slotMeta.key] || {};
    const boundProvider = binding.providerId ? providersMap[binding.providerId] : null;
    const encodedCur = encodeSlotValue(binding.providerId, binding.modelId);
    const groups = buildCrossProviderOptions(slotMeta.key);
    const thoughtEntry = (slotMeta.key === 'llm' || slotMeta.key === 'fallbackLlm') && binding.modelId
      ? boundProvider?.thoughtCache?.[binding.modelId]
      : null;
    const activeThoughtLabel = thoughtEntry?.supported
      ? (thoughtEntry.options?.find((o) => o.value === (binding.thoughtLevel || thoughtEntry.currentValue))?.label || binding.thoughtLevel || thoughtEntry.currentValue)
      : (thoughtEntry?.fixedReasoning ? t('director.deepReasoning') : '');
    const quotaHint = boundProvider?.quota?.statusText || '';

    const emptyOptionLabel = slotMeta.key === 'fallbackLlm'
      ? t('modelHub.fallbackOff')
      : slotMeta.key === 'image'
        ? (groups.length === 0 ? t('modelHub.pickImageNone') : t('modelHub.pickImage'))
        : slotMeta.key === 'video'
          ? (groups.length === 0 ? t('modelHub.pickVideoNone') : t('modelHub.pickVideo'))
          : slotMeta.key === 'tts'
            ? (groups.length === 0 ? t('modelHub.pickTtsNone') : t('modelHub.pickTts'))
            : t('modelHub.pickModel');

    const buildModelItem = (pv, m) => {
      const val = encodeSlotValue(pv.id, m.id);
      const isFree = Boolean(m.isFree) || /free/i.test(m.id);
      const badges = [];
      let desc = '';
      if (slotMeta.key === 'image') {
        const caps = resolveImageModelCapabilities(m.id, pv);
        if (Array.isArray(caps.badges) && caps.badges.length > 0) {
          badges.push(...caps.badges);
        } else {
          if (Array.isArray(caps.resolutions) && caps.resolutions.includes('4K')) badges.push('4K');
          if (caps.maxRefImages > 0) badges.push(`参考图×${caps.maxRefImages}`);
        }
        desc = caps.note || '';
      } else if (slotMeta.key === 'video') {
        const caps = resolveVideoModelCapabilities(m.id, pv);
        if (Array.isArray(caps.badges) && caps.badges.length > 0) {
          badges.push(...caps.badges);
        } else {
          if (Array.isArray(caps.resolutions) && caps.resolutions.includes('1080p')) badges.push('1080p');
          if (caps.supportsAudio) badges.push('伴音');
        }
        desc = caps.note || '';
      } else {
        if (pv.type === 'acp') badges.push('ACP');
        if (isFree) badges.push(t('modelHub.free').replace(/[()（）\s]/g, '') || '免费');
      }
      return {
        value: val,
        label: m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id,
        modelId: m.id,
        providerName: pv.name || pv.id,
        badges: [...new Set(badges)].slice(0, 3),
        desc,
      };
    };

    const pickerGroups = [];
    if (slotMeta.key !== 'llm') {
      pickerGroups.push({
        id: '__clear__',
        label: '',
        items: [
          {
            value: '',
            label: emptyOptionLabel,
            modelId: '',
            providerName: '',
            badges: [],
            desc: '',
          },
        ],
      });
    }
    if (
      binding.modelId
      && !groups.some((g) => g.provider.id === binding.providerId && g.models.some((m) => m.id === binding.modelId))
    ) {
      const currentBadges = [];
      if (slotMeta.key === 'image') {
        const caps = resolveImageModelCapabilities(binding.modelId, boundProvider || {});
        if (Array.isArray(caps.badges)) currentBadges.push(...caps.badges);
      } else if (slotMeta.key === 'video') {
        const caps = resolveVideoModelCapabilities(binding.modelId, boundProvider || {});
        if (Array.isArray(caps.badges)) currentBadges.push(...caps.badges);
      }
      pickerGroups.push({
        id: '__current__',
        label: boundProvider?.name || t('modelHub.selected'),
        items: [
          {
            value: encodedCur,
            label: boundProvider?.name ? `[${boundProvider.name}] ${binding.modelId}` : binding.modelId,
            modelId: binding.modelId,
            providerName: boundProvider?.name || '',
            badges: [...new Set(currentBadges)].slice(0, 3),
          },
        ],
      });
    }
    for (const g of groups) {
      pickerGroups.push({
        id: g.provider.id,
        label: g.provider.name,
        badge: g.provider.type === 'acp' ? 'ACP' : (g.provider.type === 'local' ? 'LOCAL' : ''),
        items: g.models.map((m) => buildModelItem(g.provider, m)),
      });
    }

    return (
      <div key={slotMeta.key} className="zw-pv-slot-card">
        <div className="h">
          <span className="ic"><ZwIcon name={SLOT_ICONS[slotMeta.key] || 'cpu'} size={14} /></span>
          <span className="zw-pv-slot-name" title={slotLabelOf(slotMeta.key)}>{slotLabelOf(slotMeta.key)}</span>
          <span className={`zw-badge ${binding.modelId ? 'ok' : ''}`} title={boundProvider?.name || (binding.modelId ? t('modelHub.selected') : t('modelHub.notConfigured'))}>
            {binding.modelId ? (boundProvider?.name || t('modelHub.selected')) : t('modelHub.notConfigured')}
          </span>
        </div>

        <ZwModelPicker
          value={encodedCur}
          onValueChange={(nextVal) => handleQuickSelectSlot(slotMeta.key, nextVal)}
          groups={pickerGroups}
          placeholder={emptyOptionLabel}
          size="sm"
          ariaLabel={slotLabelOf(slotMeta.key)}
        />

        <div className="zw-pv-slot-meta">
          <span className="u-ellipsis u-minw0 u-f1" title={binding.modelId ? (activeThoughtLabel ? t('modelHub.thinking', { name: activeThoughtLabel }) : (quotaHint || slotPlaceholderOf(slotMeta.key))) : slotPlaceholderOf(slotMeta.key)}>
            {binding.modelId
              ? (activeThoughtLabel ? t('modelHub.thinking', { name: activeThoughtLabel }) : (quotaHint || slotPlaceholderOf(slotMeta.key)))
              : (slotMeta.key === 'image' || slotMeta.key === 'video' ? t('modelHub.optionalHint') : slotPlaceholderOf(slotMeta.key))}
          </span>
          {boundProvider ? (
            <button
              type="button"
              className="zw-btn sm ghost zw-pv-slot-action"
              onClick={() => setSelectedProviderId(boundProvider.id)}
            >
              {t('modelHub.manage')}
            </button>
          ) : (slotMeta.key === 'image' || slotMeta.key === 'video') ? (
            <button
              type="button"
              className="zw-btn sm ghost zw-pv-slot-action"
              onClick={() => {
                setShowNewPvForm(true);
                if (!newPvName.trim()) {
                  setNewPvName(slotMeta.key === 'video' ? t('modelHub.defaultVideoSite') : t('modelHub.defaultImageSite'));
                }
              }}
            >
              {t('modelHub.goAdd')}
            </button>
          ) : null}
        </div>
      </div>
    );
  };

  const renderProviderRow = (p, isReady) => {
    const rt = runtimeByProviderId[p.id];
    const ls = localServerById[p.id];
    const sub = buildProviderSubtitle(p, rt, ls, language);
    const usedSlots = [];
    if (slotBindings.llm?.providerId === p.id && slotBindings.llm?.modelId) usedSlots.push(t('modelHub.slotLlm'));
    if (slotBindings.image?.providerId === p.id && slotBindings.image?.modelId) usedSlots.push(t('modelHub.slotImage'));
    if (slotBindings.video?.providerId === p.id && slotBindings.video?.modelId) usedSlots.push(t('modelHub.slotVideo'));

    return (
      <button
        key={p.id}
        type="button"
        className={`zw-pv-row${isReady ? ' is-ready' : ''}`}
        onClick={() => setSelectedProviderId(p.id)}
      >
        <span className="zw-pv-ic">
          <ZwIcon name={getProviderIconName(p)} size={16} />
        </span>
        <span className="zw-pv-row-main">
          <span className="zw-pv-row-title">
            <span>{p.name}</span>
            {p.type === 'acp' && <span className="zw-badge">ACP</span>}
          </span>
          <span className="zw-pv-row-sub">{sub}</span>
        </span>
        <span className="zw-pv-row-right">
          {usedSlots.map((label) => (
            <span key={label} className="zw-badge acc">{label}</span>
          ))}
          <ZwIcon name="chevron-right" size={15} />
        </span>
      </button>
    );
  };

  return (
    <div>
      <h3>{t('modelHub.providers')}</h3>
      <div className="sub">{t('modelHub.subtitle')}</div>

      {appState?.ffmpeg?.ok === false && (
        <div className="u-mb12" data-testid="modelhub-ffmpeg-alert">
          <h4><ZwIcon name="clapperboard" size={15} />{t('ffmpegSetup.title')}</h4>
          <div className="u-fs12 u-c3 u-mb6">{t('ffmpegSetup.modelHubDesc')}</div>
          <FfmpegSetupCard
            appState={appState}
            language={language}
            onStateChange={onStateChange}
            onShowToast={onShowToast}
          />
        </div>
      )}

      {/* 顶部{t('modelHub.defaultSlots')} */}
      <h4><ZwIcon name="layers" size={15} />{t('modelHub.defaultSlots')}</h4>
      <div className="zw-pv-slots">
        {SLOT_META.map((slot) => renderSlotCard(slot))}
      </div>

      <details className="zw-pv-fold">
        <summary>
          <ZwIcon name="chevron-right" size={13} className="zw-chev" />
          <span>{t('modelHub.fallbackAndRoute')}</span>
          <span className="u-f1" />
          <span className="zw-note">
            {slotBindings.fallbackLlm?.modelId ? t('modelHub.fallbackModel', { model: slotBindings.fallbackLlm.modelId }) : t('modelHub.noFallback')}
            {' · '}
            {agentPrefs.videoRoute === 'llm' ? t('modelHub.llmRender') : t('modelHub.directVideo')}
          </span>
        </summary>
        <div className="zw-pv-fold-body">
          {renderSlotCard(FALLBACK_SLOT_META)}
          <div className="zw-route-o">
            <button
              type="button"
              className={(agentPrefs.videoRoute || 'model') === 'model' ? 'on' : ''}
              onClick={() => onSaveUiPrefs?.({ agentPrefs: { videoRoute: 'model' } })}
            >
              <b><ZwIcon name="video" size={14} />{t('modelHub.directVideoTitle')}</b>
              <span>{t('modelHub.directVideoDesc')}</span>
            </button>
            <button
              type="button"
              className={agentPrefs.videoRoute === 'llm' ? 'on' : ''}
              onClick={() => onSaveUiPrefs?.({ agentPrefs: { videoRoute: 'llm' } })}
            >
              <b><ZwIcon name="code-xml" size={14} />{t('modelHub.llmRender')}</b>
              <span>{t('modelHub.llmRenderDesc')}</span>
            </button>
          </div>
        </div>
      </details>

      {/* 搜索与新建自定义服务商 */}
      <div className="zw-pv-toolbar">
        <div className="zw-pv-search">
          <ZwIcon name="search" size={14} />
          <input
            type="search"
            className="zw-inp"
            value={providerSearch}
            onChange={(e) => setProviderSearch(e.target.value)}
            placeholder={t('modelHub.searchPlaceholder')}
          />
        </div>
        <button
          type="button"
          className="zw-btn sm pri"
          onClick={() => setShowNewPvForm((v) => !v)}
        >
          <ZwIcon name="plus" size={13} />
          <span>{showNewPvForm ? t('modelHub.collapseNew') : t('modelHub.addCustom')}</span>
        </button>
        <button
          type="button"
          className="zw-btn sm"
          disabled={detecting}
          onClick={() => refreshProvidersAndLocal(false)}
        >
          <ZwIcon name="refresh-cw" size={13} />
          <span>{detecting ? t('modelHub.detecting') : t('modelHub.refresh')}</span>
        </button>
      </div>

      {showNewPvForm && (
        <div className="zw-box soft u-mt10 u-grid u-g10">
          <div className="u-flex u-ac u-jb u-wrap u-g8">
            <b className="u-fs13">{t('modelHub.newProviderTitle')}</b>
            <button type="button" className="zw-btn sm ghost" onClick={() => setShowNewPvForm(false)}>
              {t('director.cancel')}
            </button>
          </div>
          <div className="zw-fld" style={{ maxWidth: 260 }}>
            <label>{t('modelHub.providerType')}</label>
            <ZwSelect
              value={newPvType}
              onValueChange={setNewPvType}
              ariaLabel={t('modelHub.providerType')}
              options={[
                { value: 'api', label: t('modelHub.typeApi') },
                { value: 'tts', label: t('modelHub.typeTts') },
              ]}
            />
          </div>
          <div className="zw-grid2">
            <div className="zw-fld">
              <label>{t('modelHub.providerName')}</label>
              <input
                type="text"
                className="zw-inp"
                value={newPvName}
                onChange={(e) => setNewPvName(e.target.value)}
                placeholder={t('modelHub.providerNamePlaceholder')}
                autoFocus
              />
            </div>
            <div className="zw-fld">
              <label>{t('modelHub.baseUrl')}</label>
              <input
                type="text"
                className="zw-inp zw-mono"
                value={newPvUrl}
                onChange={(e) => setNewPvUrl(e.target.value)}
                placeholder="https://api.example.com/v1"
                spellCheck={false}
              />
            </div>
          </div>
          <div className="zw-inline u-wrap">
            <input
              type="password"
              className="zw-inp zw-mono"
              value={newPvKey}
              onChange={(e) => setNewPvKey(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleCreateCustomProvider();
              }}
              placeholder={t('modelHub.apiKeyPlaceholder')}
              spellCheck={false}
            />
            <button
              type="button"
              className="zw-btn sm pri"
              disabled={creatingPv}
              onClick={handleCreateCustomProvider}
            >
              <ZwIcon name="arrow-right" size={13} />
              <span>{creatingPv ? t('modelHub.creating') : t('modelHub.createAndConfigure')}</span>
            </button>
          </div>
        </div>
      )}

      {/* 已连接服务商 */}
      <h4><ZwIcon name="circle-check" size={15} />{t('modelHub.connected', { n: connectedProviders.length })}</h4>
      {connectedProviders.length === 0 ? (
        <div className="zw-empty-n">
          {t('modelHub.noConnected')}
        </div>
      ) : (
        <div className="zw-pv-list">
          {connectedProviders.map((p) => renderProviderRow(p, true))}
        </div>
      )}

      {/* 其他服务商 */}
      <h4><ZwIcon name="plug" size={15} />{t('modelHub.others', { n: otherProviders.length })}</h4>
      {otherProviders.length > 0 && (
        <div className="zw-pv-list">
          {otherProviders.map((p) => renderProviderRow(p, false))}
        </div>
      )}

      {appState?.ffmpeg?.ok !== false && (
        <div className="u-mt12" data-testid="modelhub-ffmpeg-section">
          <h4><ZwIcon name="clapperboard" size={15} />{t('ffmpegSetup.title')}</h4>
          <div className="u-fs12 u-c3 u-mb6">{t('ffmpegSetup.modelHubDesc')}</div>
          <FfmpegSetupCard
            appState={appState}
            language={language}
            onStateChange={onStateChange}
            onShowToast={onShowToast}
          />
        </div>
      )}

      {/* 底部 {t('modelHub.registry')} */}
      <h4><ZwIcon name="terminal" size={15} />{t('modelHub.registry')}</h4>
      <div className="zw-box u-grid u-g12">
        <div className="zw-srow" style={{ padding: '4px 0 10px' }}>
          <div className="l">
            <b>{t('modelHub.findLocal')}</b>
            <span>{t('modelHub.findLocalDesc')}</span>
          </div>
          <div className="r">
            {renderSwitch(localDetection.enabled !== false, handleToggleLocalDetection)}
          </div>
        </div>

        {/* 额外本地模型服务器地址 */}
        <div className="zw-fld">
          <label>{t('modelHub.extraServer')}</label>
          <div className="zw-inline">
            <input
              type="text"
              className="zw-inp zw-mono"
              value={extraUrlInput}
              onChange={(e) => setExtraUrlInput(e.target.value)}
              placeholder="http://127.0.0.1:1234/v1"
              spellCheck={false}
            />
            <button type="button" className="zw-btn sm" onClick={handleAddExtraServerUrl}>
              <ZwIcon name="plus" size={13} />
              <span>{t('modelHub.addAddress')}</span>
            </button>
          </div>
          {(localDetection.extraServerUrls || []).length > 0 && (
            <div className="zw-chips u-mt6">
              {localDetection.extraServerUrls.map((url) => (
                <span key={url} className="zw-chip zw-mono" title={url}>
                  <span className="u-ellipsis u-minw0">{url}</span>
                  <button
                    type="button"
                    className="u-b0 u-bg-none u-ptr u-c3 u-shrink0"
                    onClick={() => handleRemoveExtraServerUrl(url)}
                    title={t('modelHub.removeAddress')}
                  >
                    <ZwIcon name="x" size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* 官方 ACP 注册表搜索与一键安装 */}
        <div className="zw-fld">
          <div className="u-flex u-jb u-ac u-wrap u-g8">
            <label>{t('modelHub.registryLabel')}</label>
            <button
              type="button"
              className="zw-btn sm ghost"
              onClick={() => setShowCustomAgentForm((v) => !v)}
            >
              <ZwIcon name="plus" size={12} />
              <span>{showCustomAgentForm ? t('modelHub.collapseCustomAgent') : t('modelHub.addCustomAgent')}</span>
            </button>
          </div>
          <div className="zw-inline">
            <input
              type="search"
              className="zw-inp"
              value={registryQuery}
              onChange={(e) => setRegistryQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSearchRegistry(false);
              }}
              placeholder={t('modelHub.registryPlaceholder')}
            />
            <button
              type="button"
              className="zw-btn sm"
              disabled={registryLoading}
              onClick={() => handleSearchRegistry(true)}
            >
              <ZwIcon name="search" size={13} />
              <span>{registryLoading ? t('modelHub.querying') : t('modelHub.queryRegistry')}</span>
            </button>
          </div>

          {showCustomAgentForm && (
            <div className="zw-box soft u-mt8 u-grid u-g8">
              <div className="zw-grid2">
                <input
                  type="text"
                  className="zw-inp"
                  value={customAgentName}
                  onChange={(e) => setCustomAgentName(e.target.value)}
                  placeholder={t('modelHub.agentNamePlaceholder')}
                />
                <input
                  type="text"
                  className="zw-inp zw-mono"
                  value={customAgentCmd}
                  onChange={(e) => setCustomAgentCmd(e.target.value)}
                  placeholder={t('modelHub.agentPathPlaceholder')}
                />
              </div>
              <div className="zw-inline">
                <input
                  type="text"
                  className="zw-inp zw-mono"
                  value={customAgentArgs}
                  onChange={(e) => setCustomAgentArgs(e.target.value)}
                  placeholder={t('modelHub.agentArgsPlaceholder')}
                />
                <button type="button" className="zw-btn sm pri" onClick={handleAddCustomAcpAgent}>
                  {t('modelHub.addAndProbe')}
                </button>
              </div>
            </div>
          )}

          {(localDetection.customAcpAgents || []).length > 0 && (
            <div className="zw-chips u-mt6">
              {localDetection.customAcpAgents.map((ca) => (
                <span key={ca.id} className="zw-chip" title={`${ca.name}: ${ca.binaryPath}`}>
                  <span className="u-shrink0">{ca.name}</span>
                  <span className="zw-mono u-fs11 u-c3 u-ellipsis u-minw0">{ca.binaryPath}</span>
                  <button
                    type="button"
                    className="u-b0 u-bg-none u-ptr u-c3 u-shrink0"
                    onClick={() => handleRemoveCustomAcpAgent(ca.id)}
                  >
                    <ZwIcon name="x" size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}

          {registryAgents.length > 0 && (
            <div className="zw-pv-reg-list u-mt8">
              {registryAgents.map((agent) => {
                const isInstalled = (localServices.acpRuntimes || []).some(
                  (r) => (r.acpAgentId === agent.id || r.id === agent.id) && r.installed,
                );
                const isInstalling = installingAgentId === agent.id;
                return (
                  <div key={agent.id} className="zw-pv-reg-row">
                    <div className="zw-pv-reg-main">
                      <b>
                        <span>{agent.name || agent.id}</span>
                        {agent.version && <span className="zw-badge">{agent.version}</span>}
                      </b>
                      <span>{agent.description || agent.id}</span>
                    </div>
                    <button
                      type="button"
                      className={`zw-btn sm ${isInstalled ? 'ok' : 'pri'}`}
                      disabled={isInstalling}
                      onClick={() => handleInstallRegistryAgent(agent)}
                    >
                      <span>{isInstalling ? t('modelHub.installing') : (isInstalled ? t('modelHub.reinstall') : t('modelHub.oneClickInstall'))}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
