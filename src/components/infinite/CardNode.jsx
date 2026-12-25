import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Handle, Position } from '@xyflow/react';
import './CardNode.agent-tag.css';
import { toMediaUrl } from '../../utils/output-format.js';
import useThumbnail from '../../hooks/useThumbnail.js';
import Stage3DViewport from '../Stage3DViewport.jsx';
import { ZwIcon } from '../Icons.jsx';
import { ZwSelect } from '../ui/index.js';
import { useI18n } from '../../hooks/useI18n.js';
import { translate as translateMessage } from '../../../shared/i18n.cjs';
import {
  resolveImageModelCapabilities,
  resolveVideoModelCapabilities,
  sanitizeNodeResolution,
} from '../../../shared/media-capabilities.cjs';
import {
  formatRemoteWaitDuration,
  shortRemoteTaskId,
} from '../../../shared/infinite-recovery.cjs';

export const CARD_TYPE_META = {
  text: { label: '文本', labelKey: 'card.type.text', descKey: 'card.desc.text', icon: 'type', desc: '剧本、设定、分镜描述', portVar: 'var(--p-text)' },
  image: { label: '图片', labelKey: 'card.type.image', descKey: 'card.desc.image', icon: 'image', desc: '文生图 / 图生图 / 上传', portVar: 'var(--p-image)' },
  video: { label: '视频', labelKey: 'card.type.video', descKey: 'card.desc.video', icon: 'video', desc: '动态运镜、代码动效或视频模型直出', portVar: 'var(--p-video)' },
  audio: { label: '音频', labelKey: 'card.type.audio', descKey: 'card.desc.audio', icon: 'audio-lines', desc: '配音、旁白、音乐', portVar: 'var(--p-audio)' },
  character: { label: '人物', labelKey: 'card.type.character', descKey: 'card.desc.character', icon: 'user-round', desc: '人物形象与三视图', portVar: 'var(--p-image)' },
  stage3d: { label: '3D 导演台', labelKey: 'card.type.stage3d', descKey: 'card.desc.stage3d', icon: 'box', desc: '站位、机位与运镜参考', portVar: 'var(--p-image)' },
  compose: { label: '合成成片', labelKey: 'card.type.compose', descKey: 'card.desc.compose', icon: 'clapperboard', desc: '把视频、音频、字幕合成', portVar: 'var(--p-video)' },
  note: { label: '便签', labelKey: 'card.type.note', descKey: 'card.desc.note', icon: 'file-text', desc: '只做备注，不参与生成', portVar: 'var(--text-3)' },
};

// 旧版节点兼容映射
export function normalizeNodeKind(rawType) {
  if (rawType === 'infNote') return 'note';
  if (rawType === 'infRefImage' || rawType === 'infImageGen') return 'image';
  if (rawType === 'infStage3d') return 'stage3d';
  if (rawType === 'infVideoGen') return 'video';
  return CARD_TYPE_META[rawType] ? rawType : 'image';
}

export function getCardDimensions(kind, ratio = '16:9', actualWidth = 0, actualHeight = 0) {
  if (kind === 'text') return { w: 260, h: 184 };
  if (kind === 'audio') return { w: 280, h: 86 };
  if (kind === 'note') return { w: 230, h: 136 };
  const aw = Number(actualWidth);
  const ah = Number(actualHeight);
  if (Number.isFinite(aw) && Number.isFinite(ah) && aw > 0 && ah > 0) {
    const MIN_W = 220;
    const MAX_W = 320;
    const MIN_H = 148;
    const MAX_H = 340;
    const ar = aw / ah;
    const TARGET_AREA = 56000;
    let w = Math.sqrt(TARGET_AREA * ar);
    let h = Math.sqrt(TARGET_AREA / ar);
    if (w > MAX_W) {
      h = (h * MAX_W) / w;
      w = MAX_W;
    } else if (w < MIN_W) {
      h = (h * MIN_W) / w;
      w = MIN_W;
    }
    if (h > MAX_H) {
      w = (w * MAX_H) / h;
      h = MAX_H;
    } else if (h < MIN_H) {
      w = (w * MIN_H) / h;
      h = MIN_H;
    }
    return {
      w: Math.round(Math.max(MIN_W, Math.min(MAX_W, w))),
      h: Math.round(Math.max(MIN_H, Math.min(MAX_H, h))),
    };
  }
  if (ratio === '9:16') return { w: 220, h: 330 };
  if (ratio === '3:4') return { w: 220, h: 280 };
  if (ratio === '2:3') return { w: 220, h: 310 };
  if (ratio === '4:3') return { w: 264, h: 198 };
  if (ratio === '3:2') return { w: 270, h: 180 };
  if (ratio === '1:1') return { w: 224, h: 224 };
  return { w: 300, h: 170 };
}

export function getResultImage(data) {
  if (data?.imagePath) return data.imagePath;
  if (data?.snapshotPath) return data.snapshotPath;
  if (Array.isArray(data?.variants) && data.variants.length > 0) {
    const idx = Math.min(data.selectedVariantIndex || 0, data.variants.length - 1);
    return data.variants[idx]?.path || '';
  }
  return '';
}

export function resolveNodeDownloadable(node) {
  if (!node || typeof node !== 'object') {
    return { canDownload: false, isTextOnly: false, filePath: '', dataUrl: '', remoteUrl: '', textContent: '', kind: '', suggestedName: '' };
  }
  const kind = normalizeNodeKind(node.type);
  const data = node.data || {};
  const suggestedName = String(data.title || node.id || 'zaowu-card').trim();
  const img = getResultImage(data);
  const vid = typeof data.videoPath === 'string' ? data.videoPath.trim() : '';
  const aud = typeof data.audioPath === 'string' ? data.audioPath.trim() : '';
  const docFile = typeof data.filePath === 'string' ? data.filePath.trim() : '';
  const textContent = String(data.textResult || (kind === 'note' ? data.prompt || '' : '')).trim();

  let chosenMedia = '';
  if (kind === 'video' || kind === 'compose') {
    chosenMedia = vid || img;
  } else if (kind === 'audio') {
    chosenMedia = aud;
  } else if (kind === 'text' || kind === 'note') {
    chosenMedia = docFile;
  } else {
    chosenMedia = img || vid || aud;
  }

  if (chosenMedia) {
    const isDataUrl = /^data:/i.test(chosenMedia);
    const isRemoteUrl = /^https?:\/\//i.test(chosenMedia);
    return {
      canDownload: true,
      isTextOnly: false,
      filePath: (isDataUrl || isRemoteUrl) ? '' : chosenMedia,
      dataUrl: isDataUrl ? chosenMedia : '',
      remoteUrl: isRemoteUrl ? chosenMedia : '',
      textContent: '',
      kind,
      suggestedName,
    };
  }
  if (textContent) {
    return {
      canDownload: true,
      isTextOnly: true,
      filePath: '',
      dataUrl: '',
      remoteUrl: '',
      textContent,
      kind,
      suggestedName,
    };
  }
  return {
    canDownload: false,
    isTextOnly: false,
    filePath: '',
    dataUrl: '',
    remoteUrl: '',
    textContent: '',
    kind,
    suggestedName,
  };
}

export function hasConfiguredVideoSlot(appState) {
  return Boolean(
    String(appState?.slotBindings?.video?.modelId || '').trim()
    || String(appState?.slots?.video || '').trim(),
  );
}

export function hasConfiguredImageSlot(appState) {
  return Boolean(
    String(appState?.slotBindings?.image?.modelId || '').trim()
    || String(appState?.slots?.image || '').trim(),
  );
}

export function hasConfiguredLlmSlot(appState) {
  return Boolean(
    String(appState?.slotBindings?.llm?.modelId || '').trim()
    || String(appState?.slots?.llm || '').trim(),
  );
}

export function getDefaultSlotModel(kind, appState) {
  const bindings = appState?.slotBindings || {};
  const slots = appState?.slots || {};
  if (kind === 'image' || kind === 'character') return bindings.image?.modelId || slots.image || '';
  if (kind === 'video') return bindings.video?.modelId || slots.video || '';
  if (kind === 'audio') return slots.tts || 'edge-tts-free';
  if (kind === 'text') return bindings.llm?.modelId || slots.llm || '';
  return '';
}

export function getDefaultSlotProviderId(kind, appState) {
  const bindings = appState?.slotBindings || {};
  const fallbackPid = appState?.provider?.id || '';
  if (kind === 'image' || kind === 'character') return bindings.image?.providerId || fallbackPid;
  if (kind === 'video') return bindings.video?.providerId || fallbackPid;
  if (kind === 'text') return bindings.llm?.providerId || fallbackPid;
  return '';
}

export function resolveEffectiveVideoRoute({ nodeData = {}, hasUpstreamVisual = false, appState = null } = {}) {
  const nodeModel = String(nodeData?.model || '').trim();
  const hasGlobalVideo = hasConfiguredVideoSlot(appState);
  const hasAnyVideoModel = Boolean(nodeModel || hasGlobalVideo);
  const rawRoute = String(nodeData?.route || 'auto').trim();

  if (rawRoute === 'motion') {
    return { route: 'motion', label: '本机动态运镜', missingExplicitModel: false, isAuto: false };
  }
  if (rawRoute === 'llm') {
    return { route: 'llm', label: '大模型动效', missingExplicitModel: false, isAuto: false };
  }
  if (rawRoute === 'model') {
    if (hasAnyVideoModel) {
      return { route: 'model', label: '视频模型直出', missingExplicitModel: false, isAuto: false };
    }
    if (nodeData?.userExplicitRoute === true) {
      return { route: 'model', label: '视频模型直出', missingExplicitModel: true, isAuto: false };
    }
  }

  if (hasAnyVideoModel) {
    return { route: 'model', label: '视频模型直出', missingExplicitModel: false, isAuto: true };
  }
  if (hasUpstreamVisual) {
    return { route: 'motion', label: '本机动态运镜', missingExplicitModel: false, isAuto: true };
  }
  if (hasConfiguredLlmSlot(appState)) {
    return { route: 'llm', label: '大模型动效', missingExplicitModel: false, isAuto: true };
  }
  return { route: 'motion', label: '本机动态运镜', missingExplicitModel: false, isAuto: true };
}

export function encodeNodeModelOptionValue(providerId = '', modelId = '') {
  const cleanId = String(modelId || '').trim();
  if (!cleanId) return '';
  return `${String(providerId || '').trim()}::${cleanId}`;
}

export function decodeNodeModelOptionValue(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return { providerId: '', modelId: '' };
  const idx = s.indexOf('::');
  if (idx < 0) return { providerId: '', modelId: s };
  return {
    providerId: s.slice(0, idx),
    modelId: s.slice(idx + 2),
  };
}

export function findNodeModelOptionValue(options = [], modelId = '', providerId = '') {
  const cleanModel = String(modelId || '').trim();
  if (!cleanModel) return '';
  const cleanPid = String(providerId || '').trim();
  if (cleanPid) {
    const exact = options.find((o) => o.id === cleanModel && o.providerId === cleanPid);
    if (exact) return exact.value;
  }
  const byModel = options.find((o) => o.id === cleanModel);
  return byModel ? byModel.value : encodeNodeModelOptionValue(cleanPid, cleanModel);
}

export function buildNodeModelOptions(kind, appState, currentNodeModel = '', currentProviderId = '', language = 'zh-CN') {
  const isEn = language === 'en-US';
  const tr = (key, vars) => translateMessage(language, key, vars);
  const defaultSlot = getDefaultSlotModel(kind, appState);
  const defaultSlotPid = getDefaultSlotProviderId(kind, appState);
  const items = [];
  const seen = new Set();

  const resolveCapTag = (id, prov) => {
    if (kind === 'image' || kind === 'character') {
      return resolveImageModelCapabilities(id, prov).capabilityTag;
    }
    if (kind === 'video') {
      return resolveVideoModelCapabilities(id, prov).capabilityTag;
    }
    return '';
  };

  const pushOpt = (id, label, group = 'recommended', providerId = '', providerName = '', provObj = null) => {
    const clean = String(id || '').trim();
    if (!clean) return;
    const cleanPid = String(providerId || '').trim();
    const key = `${cleanPid}::${clean}`;
    if (seen.has(key)) return;
    seen.add(key);
    const capTag = resolveCapTag(clean, provObj || {});
    items.push({
      value: encodeNodeModelOptionValue(cleanPid, clean),
      id: clean,
      providerId: cleanPid,
      providerName: String(providerName || '').trim(),
      capabilityTag: capTag,
      label: label || (providerName ? `[${providerName}] ${clean}${capTag ? ` · ${capTag}` : ''}` : clean),
      group,
    });
  };

  const providersMap = appState?.providers && typeof appState.providers === 'object' ? appState.providers : {};
  const providerEntries = Array.isArray(providersMap) ? providersMap : Object.values(providersMap);

  if (currentNodeModel) {
    const curProv = currentProviderId && !Array.isArray(providersMap) ? providersMap[currentProviderId] : null;
    const curTag = resolveCapTag(currentNodeModel, curProv || {});
    const pPrefix = curProv?.name ? `[${curProv.name}] ` : '';
    pushOpt(
      currentNodeModel,
      `${pPrefix}${isEn
        ? tr('card.modelCurrent', { model: currentNodeModel, tag: curTag ? ` · ${curTag}` : '' })
        : `${currentNodeModel}（当前卡片${curTag ? ` · ${curTag}` : ''}）`}`,
      'current',
      currentProviderId,
      curProv?.name || currentProviderId,
      curProv,
    );
  }
  if (defaultSlot) {
    const slotProv = defaultSlotPid && !Array.isArray(providersMap) ? providersMap[defaultSlotPid] : null;
    const slotTag = resolveCapTag(defaultSlot, slotProv || {});
    pushOpt(
      defaultSlot,
      `${slotProv?.name ? `[${slotProv.name}] ` : ''}${isEn
        ? tr('card.modelSlot', { model: defaultSlot, tag: slotTag ? ` · ${slotTag}` : '' })
        : `${defaultSlot}（默认槽位${slotTag ? ` · ${slotTag}` : ''}）`}`,
      'slot',
      defaultSlotPid,
      slotProv?.name || defaultSlotPid,
      slotProv,
    );
  }

  // 聚合多服务商中的可用模型（图像/角色卡允许官方 ACP 原生 CLI 生图；视频卡排除纯文本 ACP）
  const allProviderModels = [];
  providerEntries.forEach((prov) => {
    if (!prov || prov.enabled === false) return;
    const isAcp = prov.type === 'acp';
    if (isAcp && kind === 'video') return;
    const pid = prov.id || '';
    const pName = prov.name || prov.id || '';
    (Array.isArray(prov.cachedModels) ? prov.cachedModels : []).forEach((m) => {
      if (m && m.id) {
        allProviderModels.push({ ...m, providerId: pid, providerName: pName, provObj: prov });
      }
    });
  });
  (Array.isArray(appState?.cachedModels) ? appState.cachedModels : []).forEach((m) => {
    if (m && m.id) {
      allProviderModels.push({
        ...m,
        providerId: appState?.provider?.id || '',
        providerName: appState?.provider?.name || '',
        provObj: appState?.provider || null,
      });
    }
  });

  if (kind === 'image' || kind === 'character') {
    allProviderModels
      .filter((m) => m?.kind === 'image')
      .forEach((m) => {
        const capTag = resolveCapTag(m.id, m.provObj);
        const lbl = m.providerName
          ? `[${m.providerName}] ${m.id}${capTag ? ` · ${capTag}` : ''}`
          : isEn ? tr('card.modelImage', { model: m.id, tag: capTag ? ` · ${capTag}` : '' }) : `${m.id}（生图${capTag ? ` · ${capTag}` : ''}）`;
        pushOpt(m.id, lbl, 'cached', m.providerId, m.providerName, m.provObj);
      });
  } else if (kind === 'video') {
    allProviderModels
      .filter((m) => m?.kind === 'video')
      .forEach((m) => {
        const capTag = resolveCapTag(m.id, m.provObj);
        const lbl = m.providerName
          ? `[${m.providerName}] ${m.id}${capTag ? ` · ${capTag}` : ''}`
          : isEn ? tr('card.modelVideo', { model: m.id, tag: capTag ? ` · ${capTag}` : '' }) : `${m.id}（视频${capTag ? ` · ${capTag}` : ''}）`;
        pushOpt(m.id, lbl, 'cached', m.providerId, m.providerName, m.provObj);
      });
  } else if (kind === 'text') {
    allProviderModels
      .filter((m) => !m?.kind || m.kind === 'llm')
      .forEach((m) => pushOpt(m.id, m.providerName ? `[${m.providerName}] ${m.id}` : m.id, 'cached', m.providerId, m.providerName, m.provObj));
  } else if (kind === 'audio') {
    pushOpt('edge-tts-free', tr('card.edgeTts'), 'member');
    pushOpt('windows-tts-native', tr('card.windowsTts'), 'member');
    allProviderModels
      .filter((m) => m?.kind === 'tts')
      .forEach((m) => pushOpt(m.id, m.id, 'cached', m.providerId, m.providerName, m.provObj));
  }

  return items;
}

/** 视口懒加载视频组件：离屏时降级 preload 并自动暂停解码，防止大画布显存暴涨。 */
function LazyCanvasVideo({ src, poster, className, onLoadedMetadata }) {
  const wrapRef = useRef(null);
  const videoRef = useRef(null);
  const [inView, setInView] = useState(true);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        const visible = Boolean(entry?.isIntersecting);
        setInView(visible);
        if (!visible && videoRef.current && !videoRef.current.paused) {
          try { videoRef.current.pause(); } catch {}
        }
      },
      { rootMargin: '180px 0px 180px 0px', threshold: 0.05 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={wrapRef} className="u-w100 u-h100">
      <video
        ref={videoRef}
        controls
        loop
        muted
        playsInline
        preload={inView ? 'metadata' : 'none'}
        poster={poster || undefined}
        className={className}
        src={inView ? src : undefined}
        onLoadedMetadata={onLoadedMetadata}
      />
    </div>
  );
}

/** 同卡多 Take 版本栈切换条，支持快速浏览与 Pick Winner 锁定胜出版本。 */
function TakeVersionStack({ variants = [], selectedIndex = 0, winnerIndex = -1, isEn = false, onSelectTake, onPickWinner }) {
  if (!Array.isArray(variants) || variants.length <= 1) return null;
  const safeIdx = Math.max(0, Math.min(selectedIndex, variants.length - 1));
  const isWinner = winnerIndex === safeIdx;
  return (
    <div className="zw-take-stack nodrag" onClick={(e) => e.stopPropagation()}>
      <div className="zw-take-pills" role="tablist" aria-label={isEn ? 'Take versions' : '多版 Take 切换'}>
        {variants.map((v, idx) => {
          const active = idx === safeIdx;
          const won = idx === winnerIndex;
          return (
            <button
              key={v?.path || idx}
              type="button"
              role="tab"
              aria-selected={active}
              className={`zw-take-pill${active ? ' is-active' : ''}${won ? ' is-winner' : ''}`}
              title={v?.label || `Take ${idx + 1}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelectTake?.(idx, v);
              }}
            >
              <span>T{idx + 1}</span>
              {won && <ZwIcon name="check" size={10} />}
            </button>
          );
        })}
      </div>
      <button
        type="button"
        className={`zw-take-winner-btn${isWinner ? ' is-active' : ''}`}
        onClick={(e) => {
          e.stopPropagation();
          onPickWinner?.(safeIdx, variants[safeIdx]);
        }}
      >
        <ZwIcon name="star" size={11} />
        <span>{isWinner ? (isEn ? 'Winner' : '已胜出') : (isEn ? 'Pick Winner' : '设为胜出')}</span>
      </button>
    </div>
  );
}

function CanvasCardNode({ id, data, selected }) {
  const kind = normalizeNodeKind(data.nodeType || data.kind);
  const isEn = data.uiLanguage === 'en-US';
  const { t } = useI18n(data.uiLanguage || 'zh-CN');
  const meta = CARD_TYPE_META[kind] || CARD_TYPE_META.image;
  const metaLabel = meta.labelKey ? t(meta.labelKey) : meta.label;
  const selfWidth = Number(data.actualWidth || 0);
  const selfHeight = Number(data.actualHeight || 0);
  const isFollowUpstreamRatio = data.ratio === 'match_input' || data.ratio === 'adaptive';
  const effWidth = (selfWidth > 0 && selfHeight > 0)
    ? selfWidth
    : (isFollowUpstreamRatio ? Number(data.upstreamWidth || 0) : 0);
  const effHeight = (selfWidth > 0 && selfHeight > 0)
    ? selfHeight
    : (isFollowUpstreamRatio ? Number(data.upstreamHeight || 0) : 0);
  const effRatio = (isFollowUpstreamRatio && !(selfWidth > 0 && selfHeight > 0) && data.upstreamRatio)
    ? data.upstreamRatio
    : (data.ratio || '16:9');
  const dims = getCardDimensions(kind, effRatio, effWidth, effHeight);
  const [editingTitle, setEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState(data.title || metaLabel);
  const cardRef = useRef(null);
  const [agentTagTarget, setAgentTagTarget] = useState(null);
  const audioRef = useRef(null);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [errorExpanded, setErrorExpanded] = useState(false);
  const [copiedError, setCopiedError] = useState(false);
  const remoteTask = (data.remoteTask && String(data.remoteTask.taskId || '').trim())
    ? data.remoteTask
    : null;
  const [remoteTick, setRemoteTick] = useState(() => Date.now());

  useEffect(() => {
    if (!remoteTask) return undefined;
    setRemoteTick(Date.now());
    const timer = setInterval(() => setRemoteTick(Date.now()), 15000);
    return () => clearInterval(timer);
  }, [remoteTask?.taskId, remoteTask?.submittedAt]);

  useEffect(() => {
    setDraftTitle(data.title || metaLabel);
  }, [data.title, metaLabel]);

  useEffect(() => {
    setErrorExpanded(false);
    setCopiedError(false);
  }, [data.errorText]);

  useLayoutEffect(() => {
    if (kind === 'note' || !data.isAgentFocus) {
      setAgentTagTarget(null);
      return undefined;
    }
    const resolveTarget = () => {
      const scope = cardRef.current?.closest('.zw-pcard');
      const target = scope ? scope.querySelector('.zw-pfoot') : null;
      setAgentTagTarget((prev) => (prev === target ? prev : target));
    };
    resolveTarget();
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(resolveTarget) : 0;
    const timer = setTimeout(resolveTarget, 120);
    return () => {
      if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  }, [kind, data.isAgentFocus]);

  const imgPath = getResultImage(data);
  const thumb = useThumbnail(imgPath, {
    enabled: Boolean(imgPath) && kind !== 'video' && kind !== 'audio',
  });
  const imgSrc = imgPath ? toMediaUrl(thumb.src || imgPath) : '';
  const vidSrc = data.videoPath ? toMediaUrl(data.videoPath) : '';
  const audSrc = data.audioPath ? toMediaUrl(data.audioPath) : '';
  const hasResult = Boolean(imgSrc || vidSrc || audSrc || data.textResult || (kind === 'stage3d' && data.previsMp4Path));
  const activeVariant = Array.isArray(data.variants) && data.variants.length > 0
    ? data.variants[Math.min(data.selectedVariantIndex || 0, data.variants.length - 1)]
    : null;
  const isPlaceholder = Boolean(
    data._placeholder === true
    || data.isPlaceholder === true
    || activeVariant?._placeholder === true
    || activeVariant?.isPlaceholder === true,
  );

  const status = data.status === 'error'
    ? 'error'
    : data.status === 'remote_pending'
      ? 'remote_pending'
      : data.status === 'interrupted'
        ? 'interrupted'
        : ((data.isBusy && !['done', 'error', 'interrupted', 'cancelled', 'prompted'].includes(data.status)) || data.status === 'running' || data.status === 'queued')
          ? 'busy'
          : hasResult
            ? 'done'
            : data.prompt
              ? 'prompted'
              : 'empty';

  const rawVideoRouteInfo = kind === 'video'
    ? (data.effectiveVideoRoute || { route: 'motion', label: '本机动态运镜', missingExplicitModel: false })
    : null;
  const videoRouteInfo = rawVideoRouteInfo
    ? {
      ...rawVideoRouteInfo,
      label: rawVideoRouteInfo.route === 'llm'
        ? t('toolbar.routeNameLlm')
        : (rawVideoRouteInfo.route === 'model' ? t('toolbar.routeNameModel') : t('toolbar.routeNameMotion')),
    }
    : null;

  const isMissingVideoModelErr = kind === 'video' && String(data.errorText || '').includes('尚未绑定外部视频模型');
  const canRunLocalFallbackPreview = (kind === 'image' || kind === 'character' || kind === 'video') && !isMissingVideoModelErr;

  const headerSpecText = (() => {
    if (data.locked) return t('card.locked');
    const parts = [];
    if (data.ratio) {
      if (data.ratio === 'match_input' && Number(data.actualWidth) > 0 && Number(data.actualHeight) > 0) {
        parts.push(`${data.actualWidth}×${data.actualHeight}`);
      } else {
        parts.push(data.ratio === 'match_input' ? t('card.originalRatio') : (data.ratio === 'adaptive' ? t('card.followFirstFrame') : data.ratio));
      }
    }
    if ((kind === 'image' || kind === 'character') && data.resolution) {
      const imgCaps = resolveImageModelCapabilities(data.model || '');
      parts.push(sanitizeNodeResolution(data.resolution, imgCaps));
    }
    if (kind === 'video') {
      const durVal = data.duration !== undefined && data.duration !== '' ? data.duration : data.durationSec;
      if (durVal === 'auto' || Number(durVal) === -1) parts.push(t('card.autoDuration'));
      else if (Number(durVal) > 0) parts.push(`${durVal}s`);
      if (data.resolution) parts.push(data.resolution);
    }
    return parts.join(' · ');
  })();

  const commitTitle = () => {
    setEditingTitle(false);
    const clean = draftTitle.trim();
    if (clean && clean !== data.title) {
      data.onRenameNode?.(id, clean);
    }
  };

  if (kind === 'note') {
    return (
      <div className="zw-inf-card" style={{ width: dims.w }}>
        <div className="zw-inf-hd">
          <ZwIcon name="file-text" size={12} />
          <span className="zw-inf-name">{data.title || (isEn ? 'Creative note' : '创作便签（只做备注）')}</span>
        </div>
        <div
          className={`zw-inf-body${selected ? ' is-sel' : ''}`}
          style={{ minHeight: dims.h, padding: 10, borderStyle: 'dashed', background: 'var(--bg)' }}
        >
          <textarea
            className="zw-ta nodrag u-b0 u-bg-none u-p0 u-fs12"
            rows={4}
            value={data.content || ''}
            placeholder={isEn ? 'Notes only. Not scheduled for generation.' : '便签仅作创作备注，不参与生成调度...'}
            onChange={(e) => data.onPatchData?.(id, { content: e.target.value })}
          />
        </div>
      </div>
    );
  }

  const agentTagText = `${isEn ? 'ZaoWu Agent is working' : '造物 Agent 正在操作'}${data.agentActionLabel ? ` · ${data.agentActionLabel}` : ''}`;

  return (
    <div ref={cardRef} className={`zw-inf-card${data.isAgentFocus ? ' is-agent-focus' : ''}`} style={{ width: dims.w }}>
      {data.isAgentFocus && agentTagTarget && createPortal(
        <div className="zw-inf-agent-tag" title={agentTagText}>
          <ZwIcon name="sparkles" size={11} />
          <span>{agentTagText}</span>
        </div>,
        agentTagTarget,
      )}
      <Handle type="target" position={Position.Left} style={{ borderColor: meta.portVar, background: 'var(--surface)' }} />
      <div className="zw-inf-hd">
        <span style={{ color: meta.portVar, display: 'inline-flex' }}>
          <ZwIcon name={meta.icon} size={13} />
        </span>
        {editingTitle ? (
          <input
            type="text"
            className="zw-inp nodrag"
            style={{ height: 22, padding: '0 6px', fontSize: 'var(--fs-12)' }}
            value={draftTitle}
            autoFocus
            onChange={(e) => setDraftTitle(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitTitle();
              else if (e.key === 'Escape') {
                setDraftTitle(data.title || metaLabel);
                setEditingTitle(false);
              }
            }}
          />
        ) : (
          <span
            className="zw-inf-name"
            onDoubleClick={(e) => {
              e.stopPropagation();
              setEditingTitle(true);
            }}
            title={isEn ? 'Double-click to rename' : '双击重命名卡片'}
          >
            {data.title || metaLabel}
          </span>
        )}
        {isPlaceholder && (
          <span
            className="zw-badge acc"
            title={data.placeholderReason || (isEn ? 'Built-in HD storyboard preview. Bind an external model in Settings for live-action style.' : '当前使用内置高清分镜构图预演，可在设置中绑定外部模型生成实景画风')}
          >
            {isEn ? 'Storyboard preview' : '分镜预演'}
          </span>
        )}
        <span className="zw-mono zw-num u-fs11 u-c3">
          {headerSpecText}
        </span>
      </div>

      <div className={`zw-inf-body${selected ? ' is-sel' : ''}${status === 'error' ? ' is-err' : ''}${status === 'remote_pending' ? ' is-remote-pending' : ''}`} style={{ height: dims.h }}>
        {kind === 'stage3d' ? (
          <Stage3DViewport data={data} mediaSrc={imgSrc} onOpenEditor={() => data.onOpenStage3D?.(id)} />
        ) : status === 'busy' ? (() => {
          const rawBusyPct = typeof data.busyPercent === 'number' && Number.isFinite(data.busyPercent)
            ? Math.max(0, Math.min(100, Math.round(data.busyPercent)))
            : null;
          const stageLabelMap = {
            submitted: isEn ? 'Submitted' : '已提交',
            local_queued: isEn ? 'Local Queue' : '本地排队',
            queued: isEn ? 'Queued' : '排队中',
            processing: isEn ? 'Generating' : '生成推理中',
            downloading: isEn ? 'Downloading' : '拉取结果',
            rendering: isEn ? 'Rendering' : '渲染处理中',
            retrying: isEn ? 'Retrying' : '重试中',
            prepare: isEn ? 'Preparing' : '准备轨道',
            encode: isEn ? 'Encoding' : '视频编码中',
            mux: isEn ? 'Muxing' : '混音合成中',
          };
          const stageLabel = stageLabelMap[data.busyStage] || '';
          const defaultBusyText = kind === 'video'
            ? (isEn ? 'Generating video…' : '正在生成动态视频…')
            : (isEn ? 'Generating…' : '正在生成…');
          return (
            <div className="u-h100 u-flex u-col u-ac u-jc u-g8 u-surf2 u-p12 u-tc">
              <div className="u-flex u-ac u-jc u-g6">
                <ZwIcon name="loader-circle" size={18} className="zw-spin" />
                {stageLabel && <span className="zw-inf-busy-stage">{stageLabel}</span>}
                {rawBusyPct !== null && (
                  <span className="zw-inf-busy-pct zw-mono zw-num">{rawBusyPct}%</span>
                )}
              </div>
              <div className="u-fs12 u-c2 zw-inf-busy-msg">
                {data.busyText || defaultBusyText}
              </div>
              <div
                className={`zw-inf-busy-bar${rawBusyPct === null ? ' is-indeterminate' : ''}`}
                role="progressbar"
                aria-valuenow={rawBusyPct !== null ? rawBusyPct : undefined}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className="zw-inf-busy-bar-fill"
                  style={rawBusyPct !== null ? { width: `${rawBusyPct}%` } : undefined}
                />
              </div>
              <button
                type="button"
                className="zw-btn sm ghost nodrag"
                onClick={(e) => {
                  e.stopPropagation();
                  data.onCancelNode?.(id);
                }}
              >
                {isEn ? 'Cancel' : '取消'}
              </button>
            </div>
          );
        })() : status === 'interrupted' ? (
          <div className="u-h100 u-flex u-col u-ac u-jc u-g8 u-surf2 u-p12 u-tc">
            <div className="u-flex u-ac u-jc u-g6">
              <ZwIcon name="triangle-alert" size={16} />
              <span className="zw-inf-busy-stage">{isEn ? 'Interrupted · Needs review' : '已中断待核实'}</span>
            </div>
            <span className="u-fs11 u-c2 u-lh145">{isEn ? 'Task stopped before completion. It will not be resent automatically.' : '任务未完成即中断，不会自动重发；请核实后手动重新生成。'}</span>
            <button type="button" className="zw-btn sm pri nodrag" onClick={(e) => { e.stopPropagation(); data.onRunNode?.(id); }}>
              {isEn ? 'Regenerate' : '重新生成'}
            </button>
          </div>
        ) : status === 'remote_pending' ? (() => {
          const rt = data.remoteTask || {};
          const submittedMs = Number(rt.submittedAt) > 0 ? Number(rt.submittedAt) : Date.now();
          const elapsedSec = Math.max(0, Math.floor((remoteTick - submittedMs) / 1000));
          const queuePos = rt.queuePosition !== null && rt.queuePosition !== undefined ? Number(rt.queuePosition) : null;
          const pct = typeof rt.progress === 'number' && Number.isFinite(rt.progress)
            ? Math.max(0, Math.min(100, Math.round(rt.progress)))
            : null;
          const taskTail = shortRemoteTaskId(rt);
          return (
            <div className="u-h100 u-flex u-col u-ac u-jc u-g8 u-surf2 u-p12 u-tc">
              <div className="u-flex u-ac u-jc u-g6">
                <ZwIcon name="loader-circle" size={18} className="zw-spin" />
                <span className="zw-inf-busy-stage">{isEn ? 'Processing' : '生成中'}</span>
                {pct !== null && (
                  <span className="zw-inf-busy-pct zw-mono zw-num">{pct}%</span>
                )}
              </div>
              <div className="u-fs12 u-c2 zw-inf-busy-msg">
                {isEn ? 'Waiting ' : '已等待 '}
                <span className="zw-mono zw-num">{formatRemoteWaitDuration(elapsedSec, isEn)}</span>
                {queuePos !== null && Number.isFinite(queuePos) && queuePos > 0
                  ? (isEn ? ` · Queue #${queuePos}` : ` · 排队第 ${queuePos} 位`)
                  : ''}
              </div>
              {taskTail && (
                <div className="u-fs10 u-c3 zw-mono">{isEn ? 'Task' : '任务'} …{taskTail}</div>
              )}
              <div className="u-flex u-g6 nodrag">
                <button
                  type="button"
                  className="zw-btn sm ghost"
                  onClick={(e) => { e.stopPropagation(); data.onRefreshRemoteTask?.(id); }}
                >
                  {isEn ? 'Refresh' : '刷新状态'}
                </button>
                <button
                  type="button"
                  className="zw-btn sm ghost"
                  onClick={(e) => { e.stopPropagation(); data.onAbandonRemoteTask?.(id); }}
                >
                  {isEn ? 'Cancel' : '取消'}
                </button>
              </div>
            </div>
          );
        })() : status === 'error' ? (
          <div className="zw-inf-err-box zw-msg-enter">
            <div className="zw-inf-err-head">
              <ZwIcon name="triangle-alert" size={16} />
              <b className="u-fs12">
                {kind === 'compose' ? (isEn ? 'Film needs attention' : '成片处理待恢复') : isMissingVideoModelErr ? (isEn ? 'No External Video Model Bound' : '尚未绑定外部视频模型') : (isEn ? 'Generation Failed' : '模型生成失败')}
              </b>
            </div>
            <div
              className={`zw-inf-err-text${errorExpanded ? ' is-expanded' : ''}`}
              title={data.errorText || (isEn ? 'Execution failed' : '执行过程出现异常')}
            >
              {data.errorText || (isEn ? 'Execution failed' : '执行过程出现异常')}
            </div>
            {String(data.errorText || '').length > 52 && (
              <div className="nodrag zw-inf-err-meta">
                <button
                  type="button"
                  className="zw-inf-err-link"
                  onClick={(e) => {
                    e.stopPropagation();
                    setErrorExpanded((v) => !v);
                  }}
                >
                  {errorExpanded ? (isEn ? 'Hide' : '收起详情') : (isEn ? 'Details' : '查看详情')}
                </button>
                <button
                  type="button"
                  className="zw-inf-err-link"
                  onClick={(e) => {
                    e.stopPropagation();
                    try {
                      navigator.clipboard?.writeText?.(String(data.errorText || ''));
                      setCopiedError(true);
                      setTimeout(() => setCopiedError(false), 1500);
                    } catch {}
                  }}
                >
                  {copiedError ? (isEn ? 'Copied' : '已复制') : (isEn ? 'Copy Error' : '复制错误')}
                </button>
              </div>
            )}
            <div className="nodrag u-flex u-g6 u-wrap u-jc">
              {isMissingVideoModelErr ? (
                <>
                  <button
                    type="button"
                    className="zw-btn sm pri"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (data.onSwitchToAutoVideo) data.onSwitchToAutoVideo(id);
                      else data.onSwitchToLlmRender?.(id);
                    }}
                  >
                    {isEn ? 'Local Motion Preview' : '免配置生成动态预演'}
                  </button>
                  <button type="button" className="zw-btn sm" onClick={(e) => { e.stopPropagation(); data.onOpenVideoConfig?.(); }}>
                    {isEn ? 'Configure Video Model' : '前往设置绑定视频模型'}
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className="zw-btn sm pri" onClick={(e) => { e.stopPropagation(); data.onRunNode?.(id); }}>
                    {kind === 'compose' && !Number(data.upstreamVideoCount) ? (isEn ? 'Archive existing film' : '归档已有成片') : (isEn ? 'Retry' : '重试')}
                  </button>
                  {kind !== 'compose' && typeof data.onSwitchModel === 'function' && (
                    <button type="button" className="zw-btn sm" onClick={(e) => { e.stopPropagation(); data.onSwitchModel(id); }}>
                      {isEn ? 'Switch Model' : '切换模型'}
                    </button>
                  )}
                  {canRunLocalFallbackPreview && (
                    <button
                      type="button"
                      className="zw-btn sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (data.onRunLocalPreview) data.onRunLocalPreview(id);
                        else data.onRunNode?.(id, { forceLocal: true });
                      }}
                    >
                      {isEn ? 'Local Preview Only' : '仅生成本地分镜预演'}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        ) : status === 'done' ? (
          <>
            {kind === 'text' ? (
              <div className="u-p10-12 u-fs12 u-c2 u-lh16 u-h100 u-ova u-prewrap">
                {data.textResult}
              </div>
            ) : kind === 'audio' ? (
              <div className="u-h100 u-flex u-ac u-g10 u-p0-12">
                <button
                  type="button"
                  className="zw-btn sm pri nodrag"
                  style={{ width: 32, height: 32, borderRadius: '50%', padding: 0 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!audioRef.current) return;
                    if (audioPlaying) {
                      audioRef.current.pause();
                      setAudioPlaying(false);
                    } else {
                      audioRef.current.play();
                      setAudioPlaying(true);
                    }
                  }}
                >
                  <ZwIcon name={audioPlaying ? 'pause' : 'play'} size={13} />
                </button>
                <div className="u-f1 u-minw0">
                  <div className="u-ellipsis u-fs12 u-fw5">
                    {data.engineUsed || (isEn ? 'Voice-over' : '中文配音')}
                  </div>
                  <div className="u-fs11 u-c3 zw-num">
                    {data.durationSec ? `${Number(data.durationSec).toFixed(1)}s` : (isEn ? 'Ready' : '已就绪')}
                  </div>
                </div>
                <audio ref={audioRef} src={audSrc} onEnded={() => setAudioPlaying(false)} className="u-none" />
              </div>
            ) : vidSrc ? (
              <div className="u-rel u-w100 u-h100">
                <LazyCanvasVideo
                  poster={imgSrc || undefined}
                  className="nodrag u-w100 u-h100 u-block u-bg-media zw-inf-img-contain"
                  src={vidSrc}
                  onLoadedMetadata={(e) => {
                    const vw = Number(e.currentTarget?.videoWidth || 0);
                    const vh = Number(e.currentTarget?.videoHeight || 0);
                    if (vw > 0 && vh > 0 && (!Number(data.actualWidth) || !Number(data.actualHeight))) {
                      data.onPatchData?.(id, { actualWidth: vw, actualHeight: vh });
                    }
                  }}
                />
                {(data.badgeText || videoRouteInfo?.label) && (
                  <span style={{ position: 'absolute', left: 8, top: 8, padding: '2px 7px', borderRadius: 6, background: 'var(--media-control-dim)', color: 'var(--text-inverse)', fontSize: 'var(--fs-11)', pointerEvents: 'none' }}>
                    {data.badgeText || videoRouteInfo?.label}
                  </span>
                )}
              </div>
            ) : (
              <div
                className="u-rel u-w100 u-h100 zw-inf-media-wrap"
                title={isEn ? 'Double-click to view fullscreen' : '双击图片全屏查看'}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  data.onOpenViewer?.(id);
                }}
              >
                <img
                  src={imgSrc}
                  alt={data.title || (isEn ? 'Canvas frame' : '画布画面')}
                  loading="lazy"
                  decoding="async"
                  className="u-w100 u-h100 u-block zw-inf-img-contain"
                  onLoad={(e) => {
                    const nw = Number(e.currentTarget?.naturalWidth || 0);
                    const nh = Number(e.currentTarget?.naturalHeight || 0);
                    if (nw > 0 && nh > 0 && (!Number(data.actualWidth) || !Number(data.actualHeight))) {
                      data.onPatchData?.(id, { actualWidth: nw, actualHeight: nh });
                    }
                  }}
                />
                {data.badgeText && (
                  <span style={{ position: 'absolute', left: 8, bottom: 8, padding: '2px 7px', borderRadius: 6, background: 'var(--media-control-dim)', color: 'var(--text-inverse)', fontSize: 'var(--fs-11)', pointerEvents: 'none' }}>
                    {data.badgeText}
                  </span>
                )}
              </div>
            )}
          </>
        ) : videoRouteInfo?.missingExplicitModel ? (
          <div className="u-h100 u-flex u-col u-ac u-jc u-p12 u-tc u-g6 u-bg">
            <span className="zw-badge warn">{isEn ? 'No external video model' : '尚未绑定外部视频模型'}</span>
            <span className="u-fs11 u-c2 u-lh145">
              {isEn ? 'Bind a video model in Settings, or render a local motion preview MP4 with no setup.' : '可前往设置绑定视频模型，或直接免配置生成动态预演 MP4'}
            </span>
            <div className="nodrag u-flex u-g6 u-wrap u-jc">
              <button type="button" className="zw-btn sm" onClick={(e) => { e.stopPropagation(); data.onOpenVideoConfig?.(); }}>
                {isEn ? 'Bind video model' : '前往设置绑定视频模型'}
              </button>
              <button type="button" className="zw-btn sm pri" onClick={(e) => { e.stopPropagation(); data.onSwitchToAutoVideo?.(id); }}>
                {isEn ? 'Generate locally' : '免配置生成'}
              </button>
            </div>
          </div>
        ) : status === 'prompted' ? (
          <div className="u-h100 u-flex u-col u-ac u-jc u-p14 u-tc u-g6 u-bg">
            <div className="u-flex u-ac u-g6 u-wrap u-jc">
              <span className="zw-badge acc">{isEn ? 'Ready' : '已就绪'}</span>
              {kind === 'video' && (Number(data.durationSec || data.duration) > 0) && (
                <span className="zw-badge" data-testid="card-video-duration-badge">
                  {`${Math.round(Number(data.durationSec || data.duration))}s`}
                </span>
              )}
              {kind === 'video' && Number(data.fps) > 0 && (
                <span className="zw-badge">{`${Math.round(Number(data.fps))}fps`}</span>
              )}
              {kind === 'video' && data.shotSize && (
                <span className="zw-badge">{String(data.shotSize).slice(0, 14)}</span>
              )}
              {kind === 'video' && data.moodPrompt && (
                <span className="zw-badge">{String(data.moodPrompt).slice(0, 12)}</span>
              )}
              {videoRouteInfo && <span className="zw-badge">{videoRouteInfo.label}</span>}
            </div>
            {(kind === 'video' && (data.scenePrompt || data.cameraMove || data.audioPrompt)) && (
              <div className="u-fs11 u-c3 u-lh14" style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {[
                  data.cameraMove && data.cameraMove !== 'auto' ? `运镜:${data.cameraMove}` : '',
                  data.scenePrompt ? `场景:${String(data.scenePrompt).slice(0, 22)}` : '',
                  data.audioPrompt ? `声景:${String(data.audioPrompt).slice(0, 18)}` : '',
                ].filter(Boolean).join(' · ')}
              </div>
            )}
            <span
              className="zw-inf-prompt-preview nodrag"
              title={data.prompt}
              onClick={(e) => {
                e.stopPropagation();
                setErrorExpanded((v) => !v);
              }}
              style={{
                fontSize: 'var(--fs-12)',
                color: 'var(--text-2)',
                lineHeight: 1.5,
                display: '-webkit-box',
                WebkitLineClamp: errorExpanded ? 8 : 3,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
              }}
            >
              {data.prompt}
            </span>
            <button type="button" className="zw-btn sm pri nodrag" onClick={(e) => { e.stopPropagation(); data.onRunNode?.(id); }}>
              <ZwIcon name="sparkles" size={11} />
              <span>{isEn ? 'Generate now' : '立即生成'}</span>
            </button>
          </div>
        ) : (
          <div className="u-h100 u-flex u-col u-ac u-jc u-g6 u-p10 u-c3 u-fs12 u-bg">
            {kind === 'compose' ? (
              <>
                <span>
                  {Number(data.upstreamVideoCount) > 0
                    ? (isEn
                      ? `${data.upstreamVideoCount} video clip(s) linked${Number(data.upstreamAudioCount) > 0 ? ` · ${data.upstreamAudioCount} voice clip(s)` : ''}`
                      : `已连入 ${data.upstreamVideoCount} 段视频${Number(data.upstreamAudioCount) > 0 ? ` · ${data.upstreamAudioCount} 段配音` : ''}`)
                    : (isEn ? 'Archive an existing film, or link clips to compose' : '可归档已有成片，或连入视频卡合成')}
                </span>
                <div className="nodrag u-flex u-g6 u-wrap u-jc">
                  <button type="button" className="zw-btn sm pri" onClick={() => data.onRunNode?.(id)}>
                    {Number(data.upstreamVideoCount) > 0 ? (isEn ? 'Compose the final film' : '立即合成完整成片') : (isEn ? 'Archive existing film' : '归档已有成片')}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="u-flex u-ac u-g6 u-wrap u-jc">
                  <span>{metaLabel}</span>
                  {videoRouteInfo && <span className="zw-badge">{videoRouteInfo.label}</span>}
                </div>
                <div className="nodrag u-flex u-g6 u-wrap u-jc">
                  {(kind === 'image' || kind === 'character') ? (
                    <>
                      <button type="button" className="zw-btn sm pri" onClick={() => data.onRunNode?.(id)}>{kind === 'character' ? (isEn ? 'Generate character' : '生成人物') : (isEn ? 'Generate image' : '生成画面')}</button>
                      <button type="button" className="zw-btn sm" onClick={() => data.onPickLocalImage?.(id)}>{isEn ? 'Upload image' : '上传图片'}</button>
                    </>
                  ) : kind === 'video' ? (
                    <button type="button" className="zw-btn sm pri" onClick={() => data.onRunNode?.(id)}>
                      {isEn ? 'Generate motion video' : '生成动态视频'}
                    </button>
                  ) : kind === 'audio' ? (
                    <button type="button" className="zw-btn sm pri" onClick={() => data.onRunNode?.(id)}>{isEn ? 'Voice-over (TTS)' : '配音 (TTS)'}</button>
                  ) : (
                    <button type="button" className="zw-btn sm pri" onClick={() => data.onRunNode?.(id)}>{isEn ? 'Generate text / storyboard' : '生成文本 / 分镜'}</button>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      <Handle type="source" position={Position.Right} style={{ borderColor: meta.portVar, background: 'var(--surface)' }} />

      {vidSrc && (
        <div className="zw-inf-audio-bar nodrag" onClick={(e) => e.stopPropagation()}>
          <span className="zw-inf-audio-bar-label">{isEn ? 'Audio' : '音轨'}</span>
          <ZwSelect
            size="xs"
            ariaLabel={isEn ? 'Audio mode' : '音频模式'}
            title={isEn ? 'Audio mode' : '音频模式'}
            value={data.audioMode || 'tts_override'}
            options={[
              { value: 'tts_override', label: isEn ? 'TTS override' : '外置 TTS 覆盖' },
              { value: 'keep_native', label: isEn ? 'Keep native' : '保留原生声' },
              { value: 'mix_native_bgm', label: isEn ? 'Native + BGM' : '原生声 + BGM' },
            ]}
            onValueChange={(val) => data.onPatchData?.(id, { audioMode: val })}
          />
        </div>
      )}

      {(typeof data.onExternalHandoff === 'function' || typeof data.onTouchEdit === 'function') && (
        <div className={`zw-inf-quick-actions nodrag${selected ? ' is-sel' : ''}`} onClick={(e) => e.stopPropagation()}>
          {typeof data.onExternalHandoff === 'function' && (
            <button
              type="button"
              className="zw-inf-quick-btn"
              title={isEn ? 'External web handoff (ChatGPT Web / Google Flow)' : '合规外部网页接力（ChatGPT Web / Google Flow）'}
              onClick={(e) => {
                e.stopPropagation();
                data.onExternalHandoff(id);
              }}
            >
              <ZwIcon name="external-link" size={11} />
              <span>{isEn ? 'Web Handoff' : '网页接力'}</span>
            </button>
          )}
          {typeof data.onTouchEdit === 'function' && (
            <button
              type="button"
              className="zw-inf-quick-btn"
              title={isEn ? 'Surgical touch edit / Design Studio refine' : '局部精修 / 点选改稿或打开 Design Studio'}
              onClick={(e) => {
                e.stopPropagation();
                data.onTouchEdit(id);
              }}
            >
              <ZwIcon name="sliders-horizontal" size={11} />
              <span>{isEn ? 'Touch Edit' : '局部精修'}</span>
            </button>
          )}
        </div>
      )}

      {Array.isArray(data.variants) && data.variants.length > 1 && (
        <TakeVersionStack
          variants={data.variants}
          selectedIndex={Number(data.selectedVariantIndex) || 0}
          winnerIndex={typeof data.winnerVariantIndex === 'number' ? data.winnerVariantIndex : -1}
          isEn={isEn}
          onSelectTake={(idx, v) => {
            const patch = { selectedVariantIndex: idx };
            if (v?.path && kind === 'video') patch.videoPath = v.path;
            else if (v?.path) patch.imagePath = v.path;
            data.onPatchData?.(id, patch);
          }}
          onPickWinner={(idx, v) => {
            const patch = {
              selectedVariantIndex: idx,
              winnerVariantIndex: idx,
              badgeText: v?.label ? `${v.label} · ${isEn ? 'Winner' : '胜出'}` : (isEn ? 'Winner' : '已定稿'),
            };
            if (v?.path && kind === 'video') patch.videoPath = v.path;
            else if (v?.path) patch.imagePath = v.path;
            data.onPatchData?.(id, patch);
          }}
        />
      )}

      {status === 'done' && (kind === 'text' || kind === 'image' || kind === 'character' || kind === 'video' || kind === 'stage3d') && typeof data.onDeriveNextStep === 'function' && (
        <div
          className="nodrag u-flex u-ac u-jb u-g6 u-mt4"
          style={{
            padding: '4px 8px',
            borderRadius: 8,
            background: 'var(--surface)',
            border: '1px solid var(--line)',
            fontSize: 'var(--fs-11)',
          }}
        >
          <span className="u-c3">{isEn ? 'Next step' : '下一步'}</span>
          {kind === 'text' ? (
            <button
              type="button"
              className="zw-btn sm acc nodrag"
              style={{ height: 22, padding: '0 8px', fontSize: 'var(--fs-11)' }}
              onClick={(e) => {
                e.stopPropagation();
                data.onDeriveNextStep(id, 'text_to_image');
              }}
            >
              <ZwIcon name="image" size={11} />
              <span>{isEn ? 'Derived frame card' : '衍生画面卡'}</span>
            </button>
          ) : (kind === 'image' || kind === 'character' || kind === 'stage3d') ? (
            <button
              type="button"
              className="zw-btn sm acc nodrag"
              style={{ height: 22, padding: '0 8px', fontSize: 'var(--fs-11)' }}
              onClick={(e) => {
                e.stopPropagation();
                data.onDeriveNextStep(id, 'image_to_video');
              }}
            >
              <ZwIcon name="video" size={11} />
              <span>{isEn ? 'Generate motion study' : '生成视频分镜'}</span>
            </button>
          ) : (
            <button
              type="button"
              className="zw-btn sm acc nodrag"
              style={{ height: 22, padding: '0 8px', fontSize: 'var(--fs-11)' }}
              onClick={(e) => {
                e.stopPropagation();
                data.onDeriveNextStep(id, 'video_to_compose');
              }}
            >
              <ZwIcon name="clapperboard" size={11} />
              <span>{isEn ? 'Link to composition card' : '连入合成成片卡'}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default React.memo(CanvasCardNode);
