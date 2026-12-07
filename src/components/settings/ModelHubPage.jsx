import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { SLOT_META, FALLBACK_SLOT_META } from '../../constants.js';
import { ZwIcon } from '../Icons.jsx';
import { renderSwitch } from './settings-shared.jsx';
import ProviderDetailPanel, { getProviderIconName, cleanIpcError } from './ProviderDetailPanel.jsx';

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

function buildProviderSubtitle(provider, runtimeInfo, localServerInfo) {
  if (!provider) return '';
  if (provider.type === 'acp') {
    const installed = Boolean(runtimeInfo?.installed || provider.binaryPath);
    if (!installed) return '未下载 · 点击查看并一键安装托管运行时';
    const tier = provider.tierLabel || runtimeInfo?.tierLabel || '';
    const account = provider.accountLabel || runtimeInfo?.accountLabel || '';
    const freeCount = (provider.cachedModels || []).filter((m) => Boolean(m?.isFree) || /free/i.test(m?.id || '')).length;
    const totalCount = (provider.cachedModels || []).length;
    if (tier && account) return `${tier} · ${account}`;
    if (tier || account) return `${tier || account} · 在这台电脑上可用`;
    if (freeCount > 0) return `在这台电脑上可用 · ${freeCount} 个免费模型可用`;
    if (totalCount > 0) return `在这台电脑上可用 · ${totalCount} 个模型`;
    if (runtimeInfo?.loggedIn === false && provider.id !== 'opencode') return '已检测运行时 · 尚未登录账号';
    return '在这台电脑上可用';
  }
  if (provider.type === 'local') {
    const count = (provider.cachedModels || []).length || (localServerInfo?.models?.length || 0);
    if (localServerInfo?.online || count > 0) {
      return `本机运行中 · ${count} 个本地模型`;
    }
    return '未检测到本机服务 · 可配置地址';
  }
  if (provider.quota?.rateLimit?.limited) {
    return `限流冷却中（剩余 ${provider.quota.rateLimit.remainingSec} 秒）`;
  }
  if (provider.quota?.statusText && provider.quota.kind !== 'no_key') {
    const count = (provider.cachedModels || []).length;
    return count > 0 ? `${provider.quota.statusText} · ${count} 个模型` : provider.quota.statusText;
  }
  if (provider.hasSavedKey || provider.enabled) {
    const count = (provider.cachedModels || []).length;
    return count > 0
      ? `已连接 · ${count} 个模型${provider.keyHint ? ` (${provider.keyHint})` : ''}`
      : `已配置密钥${provider.keyHint ? ` (${provider.keyHint})` : ''}`;
  }
  return '可填写 API Key';
}

export default function ModelHubPage({
  active,
  appState,
  agentPrefs = {},
  onStateChange,
  onSaveUiPrefs,
  onShowToast,
  onDirtyChange,
}) {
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
      if (!quiet) onShowToast?.('已完成服务商与本机助手刷新检测', 'ok');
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

  // 跨服务商聚合各槽位候选模型（ACP 仅限文本大脑，生图/视频严格按 kind 精确过滤）
  const buildCrossProviderOptions = useCallback((slotKey) => {
    const targetKind = slotKey === 'fallbackLlm' ? 'llm' : slotKey;
    const isMediaSlot = targetKind === 'image' || targetKind === 'video' || targetKind === 'tts';
    const groups = [];
    for (const p of Object.values(providersMap)) {
      if (!p || !p.id) continue;
      if (isMediaSlot && p.type === 'acp') continue;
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
      onShowToast?.(modelId ? `已更新「${slotKey === 'fallbackLlm' ? '备用大脑' : (SLOT_META.find((s) => s.key === slotKey)?.label || slotKey)}」` : '已清空槽位绑定', 'ok');
    } catch (err) {
      onShowToast?.(cleanIpcError(err, '保存槽位绑定失败'), 'err');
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
      onShowToast?.('请先填写服务商名称（如：我的视频站）', 'warn');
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
      onShowToast?.(`已创建自定义服务商「${cleanName}」，可拉取或手动输入模型 ID`, 'ok');
    } catch (err) {
      onShowToast?.(cleanIpcError(err, '创建自定义服务商失败'), 'err');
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
    onShowToast?.(enabled ? '已开启本机模型和助手自动检测' : '已暂停本机自动检测', 'info');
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
    onShowToast?.('已添加本机/局域网模型服务地址', 'ok');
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
      onShowToast?.('请填写助手名称与可执行路径', 'warn');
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
    onShowToast?.(`已添加自定义 ACP 助手「${name}」`, 'ok');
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
        onShowToast?.(res?.error || '查询官方 ACP 注册表失败', 'err');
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
        onShowToast?.(`已从官方注册表安装 ${agent.name || agent.id}`, 'ok');
        refreshProvidersAndLocal(true);
      } else {
        onShowToast?.(res?.error || '安装失败', 'err');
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
      />
    );
  }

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
      : (thoughtEntry?.fixedReasoning ? '深度推理' : '');
    const quotaHint = boundProvider?.quota?.statusText || '';

    const emptyOptionLabel = slotMeta.key === 'fallbackLlm'
      ? '不启用备用（或选模型自动兜底）'
      : slotMeta.key === 'image'
        ? (groups.length === 0 ? '暂未添加生图模型（可不配，或点下方服务商添加）' : '选择生图模型（留空自动使用本机分镜构图）...')
        : slotMeta.key === 'video'
          ? (groups.length === 0 ? '暂未添加视频模型（可不配，或点下方服务商添加）' : '选择视频模型（留空自动使用本机动态合成）...')
          : slotMeta.key === 'tts'
            ? (groups.length === 0 ? '暂未添加 TTS 服务商（可在下方新建 Fish Audio / OpenAI TTS）' : '选择配音服务商与音色模型...')
            : '选择服务商与模型...';

    return (
      <div key={slotMeta.key} className="zw-pv-slot-card">
        <div className="h">
          <span className="ic"><ZwIcon name={SLOT_ICONS[slotMeta.key] || 'cpu'} size={14} /></span>
          <span className="zw-pv-slot-name" title={slotMeta.label}>{slotMeta.label}</span>
          <span className={`zw-badge ${binding.modelId ? 'ok' : ''}`} title={boundProvider?.name || (binding.modelId ? '已选择' : '未配置')}>
            {binding.modelId ? (boundProvider?.name || '已选择') : '未配置'}
          </span>
        </div>

        <select
          className="zw-sel"
          value={encodedCur}
          onChange={(e) => handleQuickSelectSlot(slotMeta.key, e.target.value)}
        >
          <option value="">{emptyOptionLabel}</option>
          {binding.modelId && !groups.some((g) => g.provider.id === binding.providerId && g.models.some((m) => m.id === binding.modelId)) && (
            <option value={encodedCur}>
              {boundProvider?.name ? `[${boundProvider.name}] ` : ''}{binding.modelId}
            </option>
          )}
          {groups.map((g) => (
            <optgroup key={g.provider.id} label={g.provider.name}>
              {g.models.map((m) => (
                <option key={`${g.provider.id}::${m.id}`} value={encodeSlotValue(g.provider.id, m.id)}>
                  {m.id}{Boolean(m.isFree) || /free/i.test(m.id) ? ' (免费)' : ''}
                </option>
              ))}
            </optgroup>
          ))}
        </select>

        <div className="zw-pv-slot-meta">
          <span className="u-ellipsis">
            {binding.modelId
              ? (activeThoughtLabel ? `思考：${activeThoughtLabel}` : (quotaHint || slotMeta.placeholder))
              : (slotMeta.key === 'image' || slotMeta.key === 'video' ? '不配也可正常出片（本机分镜/动效保底）' : slotMeta.placeholder)}
          </span>
          {boundProvider ? (
            <button
              type="button"
              className="zw-btn sm ghost"
              style={{ height: 22, padding: '0 6px', fontSize: 'var(--fs-11)' }}
              onClick={() => setSelectedProviderId(boundProvider.id)}
            >
              管理
            </button>
          ) : (slotMeta.key === 'image' || slotMeta.key === 'video') ? (
            <button
              type="button"
              className="zw-btn sm ghost"
              style={{ height: 22, padding: '0 6px', fontSize: 'var(--fs-11)' }}
              onClick={() => {
                setShowNewPvForm(true);
                if (!newPvName.trim()) {
                  setNewPvName(slotMeta.key === 'video' ? '我的视频站' : '我的生图站');
                }
              }}
            >
              去添加
            </button>
          ) : null}
        </div>
      </div>
    );
  };

  const renderProviderRow = (p, isReady) => {
    const rt = runtimeByProviderId[p.id];
    const ls = localServerById[p.id];
    const sub = buildProviderSubtitle(p, rt, ls);
    const usedSlots = [];
    if (slotBindings.llm?.providerId === p.id && slotBindings.llm?.modelId) usedSlots.push('创作大脑');
    if (slotBindings.image?.providerId === p.id && slotBindings.image?.modelId) usedSlots.push('生图');
    if (slotBindings.video?.providerId === p.id && slotBindings.video?.modelId) usedSlots.push('视频');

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
      <h3>服务商</h3>
      <div className="sub">统一管理本地 ACP 助手、云端模型 API 与本机离线引擎；支持跨服务商自由混搭创作槽位。</div>

      {/* 顶部默认服务商与创作槽位 */}
      <h4><ZwIcon name="layers" size={15} />默认服务商与创作槽位</h4>
      <div className="zw-pv-slots">
        {SLOT_META.map((slot) => renderSlotCard(slot))}
      </div>

      <details className="zw-pv-fold">
        <summary>
          <ZwIcon name="chevron-right" size={13} className="zw-chev" />
          <span>备用大脑与视频出片方式</span>
          <span className="u-f1" />
          <span className="zw-note">
            {slotBindings.fallbackLlm?.modelId ? `备用：${slotBindings.fallbackLlm.modelId}` : '未设备用大脑'}
            {' · '}
            {agentPrefs.videoRoute === 'llm' ? '大模型渲染' : '视频模型直出'}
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
              <b><ZwIcon name="video" size={14} />视频模型直出（默认）</b>
              <span>调用已配置的动态视频模型直接出片；也支持通过大模型代码动效渲染。</span>
            </button>
            <button
              type="button"
              className={agentPrefs.videoRoute === 'llm' ? 'on' : ''}
              onClick={() => onSaveUiPrefs?.({ agentPrefs: { videoRoute: 'llm' } })}
            >
              <b><ZwIcon name="code-xml" size={14} />大模型渲染</b>
              <span>文本大模型编写 HTML5/SVG 动效，本机采样后压制为 1080P MP4。</span>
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
            placeholder="搜索服务商（如 Gemini、OpenCode、DeepSeek、火山方舟...）"
          />
        </div>
        <button
          type="button"
          className="zw-btn sm pri"
          onClick={() => setShowNewPvForm((v) => !v)}
        >
          <ZwIcon name="plus" size={13} />
          <span>{showNewPvForm ? '收起新建' : '添加自定义服务商'}</span>
        </button>
        <button
          type="button"
          className="zw-btn sm"
          disabled={detecting}
          onClick={() => refreshProvidersAndLocal(false)}
        >
          <ZwIcon name="refresh-cw" size={13} />
          <span>{detecting ? '检测中...' : '刷新检测'}</span>
        </button>
      </div>

      {showNewPvForm && (
        <div className="zw-box soft u-mt10 u-grid u-g10">
          <div className="u-flex u-ac u-jb u-wrap u-g8">
            <b className="u-fs13">新建独立自定义 API 服务商（可分别创建对话站、生图站、视频站）</b>
            <button type="button" className="zw-btn sm ghost" onClick={() => setShowNewPvForm(false)}>
              取消
            </button>
          </div>
          <div className="zw-fld" style={{ maxWidth: 260 }}>
            <label>服务商类型</label>
            <select className="zw-sel" value={newPvType} onChange={(e) => setNewPvType(e.target.value)}>
              <option value="api">AI 模型 API（对话 / 生图 / 视频）</option>
              <option value="tts">TTS 配音服务商（BYOK）</option>
            </select>
          </div>
          <div className="zw-grid2">
            <div className="zw-fld">
              <label>服务商名称</label>
              <input
                type="text"
                className="zw-inp"
                value={newPvName}
                onChange={(e) => setNewPvName(e.target.value)}
                placeholder="如：我的视频站 / 生图站"
                autoFocus
              />
            </div>
            <div className="zw-fld">
              <label>接口地址 (Base URL)</label>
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
              placeholder="API Key（本机系统级加密存储，也可创建后再填）"
              spellCheck={false}
            />
            <button
              type="button"
              className="zw-btn sm pri"
              disabled={creatingPv}
              onClick={handleCreateCustomProvider}
            >
              <ZwIcon name="arrow-right" size={13} />
              <span>{creatingPv ? '创建中...' : '创建并进入配置'}</span>
            </button>
          </div>
        </div>
      )}

      {/* 已连接服务商 */}
      <h4><ZwIcon name="circle-check" size={15} />已连接（{connectedProviders.length}）</h4>
      {connectedProviders.length === 0 ? (
        <div className="zw-empty-n">
          暂无已连接服务商。请从下方「其他服务商」中任选一项，一键安装本机助手或填写 API Key 连接。
        </div>
      ) : (
        <div className="zw-pv-list">
          {connectedProviders.map((p) => renderProviderRow(p, true))}
        </div>
      )}

      {/* 其他服务商 */}
      <h4><ZwIcon name="plug" size={15} />其他服务商（{otherProviders.length}）</h4>
      {otherProviders.length > 0 && (
        <div className="zw-pv-list">
          {otherProviders.map((p) => renderProviderRow(p, false))}
        </div>
      )}

      {/* 底部 ACP 注册表与本地检测 */}
      <h4><ZwIcon name="terminal" size={15} />ACP 注册表与本地检测</h4>
      <div className="zw-box u-grid u-g12">
        <div className="zw-srow" style={{ padding: '4px 0 10px' }}>
          <div className="l">
            <b>查找本地模型和助手</b>
            <span>自动扫描本机 Ollama / LM Studio 接口以及 PATH 中的 ACP 助手</span>
          </div>
          <div className="r">
            {renderSwitch(localDetection.enabled !== false, handleToggleLocalDetection)}
          </div>
        </div>

        {/* 额外本地模型服务器地址 */}
        <div className="zw-fld">
          <label>其他本地模型服务器地址（如 LM Studio / vLLM）</label>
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
              <span>添加地址</span>
            </button>
          </div>
          {(localDetection.extraServerUrls || []).length > 0 && (
            <div className="zw-chips u-mt6">
              {localDetection.extraServerUrls.map((url) => (
                <span key={url} className="zw-chip zw-mono">
                  <span>{url}</span>
                  <button
                    type="button"
                    className="u-b0 u-bg-none u-ptr u-c3"
                    onClick={() => handleRemoveExtraServerUrl(url)}
                    title="移除该地址"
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
            <label>官方 ACP 注册表（一键搜索并安装第三方助手）</label>
            <button
              type="button"
              className="zw-btn sm ghost"
              onClick={() => setShowCustomAgentForm((v) => !v)}
            >
              <ZwIcon name="plus" size={12} />
              <span>{showCustomAgentForm ? '收起自定义助手' : '添加自定义 ACP 助手'}</span>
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
              placeholder="搜索官方 ACP 注册表名称或描述..."
            />
            <button
              type="button"
              className="zw-btn sm"
              disabled={registryLoading}
              onClick={() => handleSearchRegistry(true)}
            >
              <ZwIcon name="search" size={13} />
              <span>{registryLoading ? '查询中...' : '查询官方注册表'}</span>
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
                  placeholder="助手名称（如 My ACP Agent）"
                />
                <input
                  type="text"
                  className="zw-inp zw-mono"
                  value={customAgentCmd}
                  onChange={(e) => setCustomAgentCmd(e.target.value)}
                  placeholder="可执行文件或命令路径"
                />
              </div>
              <div className="zw-inline">
                <input
                  type="text"
                  className="zw-inp zw-mono"
                  value={customAgentArgs}
                  onChange={(e) => setCustomAgentArgs(e.target.value)}
                  placeholder="启动参数（空格分隔，如 acp --stdio）"
                />
                <button type="button" className="zw-btn sm pri" onClick={handleAddCustomAcpAgent}>
                  添加并探测
                </button>
              </div>
            </div>
          )}

          {(localDetection.customAcpAgents || []).length > 0 && (
            <div className="zw-chips u-mt6">
              {localDetection.customAcpAgents.map((ca) => (
                <span key={ca.id} className="zw-chip">
                  <span>{ca.name}</span>
                  <span className="zw-mono u-fs11 u-c3">{ca.binaryPath}</span>
                  <button
                    type="button"
                    className="u-b0 u-bg-none u-ptr u-c3"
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
                      <span>{isInstalling ? '安装中...' : (isInstalled ? '重新安装' : '一键安装')}</span>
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
