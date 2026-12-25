import React, { useRef, useState } from 'react';
import { usePresence } from '../../hooks/usePresence.js';
import { useI18n } from '../../hooks/useI18n.js';
import { toMediaUrl } from '../../utils/output-format.js';
import { ZwIcon } from '../Icons.jsx';
import { ZwSelect, ZwModelPicker } from '../ui/index.js';
import {
  getResultImage,
  resolveNodeDownloadable,
  getDefaultSlotModel,
  getDefaultSlotProviderId,
  hasConfiguredVideoSlot,
  hasConfiguredImageSlot,
  resolveEffectiveVideoRoute,
  decodeNodeModelOptionValue,
  findNodeModelOptionValue,
} from './CardNode.jsx';
import {
  IMAGE_ASPECT_RATIO_OPTIONS,
  VIDEO_MODE_LABELS,
  VIDEO_ASPECT_RATIO_OPTIONS,
  VIDEO_CAMERA_MOVE_OPTIONS,
  resolveImageModelCapabilities,
  resolveVideoModelCapabilities,
  resolvePixelDimensions,
  sanitizeNodeResolution,
} from '../../../shared/media-capabilities.cjs';
import { composeCinematicVideoPrompt } from '../../../shared/director-video-prompt.cjs';

function resolveEffectiveProvider(appState, nodeProviderId = '', kind = 'image') {
  const providersMap = appState?.providers && typeof appState.providers === 'object' ? appState.providers : {};
  const pid = nodeProviderId || getDefaultSlotProviderId(kind, appState);
  if (pid && !Array.isArray(providersMap) && providersMap[pid]) {
    return providersMap[pid];
  }
  return appState?.provider || {};
}

export default function PromptToolbar({
  selectedNode,
  selectedKind,
  appState,
  characterBank,
  setCharacterBank,
  customModelMode,
  setCustomModelMode,
  customModelDraft,
  setCustomModelDraft,
  selectedEffectiveModel,
  selectedNodeModelOptions,
  onEditStage3D,
  onAppendSideCards,
  onDeriveNextStep,
  onOpenViewer,
  onDownloadNode,
  onRevealNodeFile,
  onOpenSettings,
  onPatchNodeData,
  onDeleteNode,
  onRunNode,
  onCancelNode,
  language = 'zh-CN',
}) {
  const { t } = useI18n(language);
  const [proDrawerOpen, setProDrawerOpen] = useState(false);
  const [customJsonError, setCustomJsonError] = useState('');
  const open = Boolean(selectedNode && selectedKind !== 'note');
  const presence = usePresence(open, 160);
  const snapshotRef = useRef(null);
  if (open) {
    snapshotRef.current = {
      node: selectedNode,
      kind: selectedKind,
      effectiveModel: selectedEffectiveModel,
      modelOptions: selectedNodeModelOptions,
    };
  }
  const snap = open
    ? { node: selectedNode, kind: selectedKind, effectiveModel: selectedEffectiveModel, modelOptions: selectedNodeModelOptions }
    : snapshotRef.current;

  if (!presence.mounted || !snap?.node) return null;

  const activeNode = snap.node;
  const activeKind = snap.kind;
  const activeEffectiveModel = snap.effectiveModel;
  const activeModelOptions = snap.modelOptions || [];
  const isDone = Boolean(
    activeNode.data?.status === 'done'
    || getResultImage(activeNode.data)
    || activeNode.data?.videoPath
    || activeNode.data?.audioPath
    || activeNode.data?.textResult,
  );
  const downloadable = resolveNodeDownloadable(activeNode);

  const isImageKind = activeKind === 'image' || activeKind === 'character';
  const isVideoKind = activeKind === 'video';

  const videoRouteInfo = isVideoKind
    ? (activeNode.data?.effectiveVideoRoute || resolveEffectiveVideoRoute({
        nodeData: activeNode.data,
        hasUpstreamVisual: Boolean(activeNode.data?.hasUpstreamVisual),
        appState,
      }))
    : null;

  const selectRouteValue = isVideoKind
    ? (activeNode.data?.userExplicitRoute
        ? (activeNode.data?.route || 'auto')
        : (activeNode.data?.route === 'motion' || activeNode.data?.route === 'llm' ? activeNode.data.route : 'auto'))
    : 'auto';

  const videoRouteLabel = isVideoKind && videoRouteInfo
    ? (videoRouteInfo.route === 'llm'
      ? t('toolbar.routeNameLlm')
      : videoRouteInfo.route === 'model'
        ? t('toolbar.routeNameModel')
        : t('toolbar.routeNameMotion'))
    : '';

  const defaultSlotLabel = getDefaultSlotModel(activeKind, appState);
  const defaultOptionText = defaultSlotLabel
    ? t('toolbar.followDefaultSlot', { model: defaultSlotLabel })
    : isImageKind
      ? (hasConfiguredImageSlot(appState) ? t('toolbar.followDefaultImageSlot') : t('toolbar.builtinStoryboard'))
      : isVideoKind
        ? t('toolbar.noVideoModel')
        : t('toolbar.autoEngine');

  const effectiveProvObj = resolveEffectiveProvider(
    appState,
    activeNode.data?.model ? activeNode.data?.modelProviderId : '',
    activeKind,
  );

  const upstreamImages = Array.isArray(activeNode.data?.upstreamImages) ? activeNode.data.upstreamImages : [];
  const ownRefImages = Array.isArray(activeNode.data?.refImages) ? activeNode.data.refImages : [];
  const combinedRefItems = [
    ...upstreamImages.map((im) => ({ ...im, origin: 'upstream' })),
    ...ownRefImages.map((item, idx) => {
      const p = typeof item === 'string' ? item : item?.path;
      return p ? { nodeId: `local_${idx}`, title: t('toolbar.localImage', { n: idx + 1 }), path: p, origin: 'local', localIdx: idx } : null;
    }).filter(Boolean),
  ];

  // 生图模型能力画像与当前有效参数
  const imgCaps = isImageKind ? resolveImageModelCapabilities(activeEffectiveModel, effectiveProvObj) : null;
  const imgSupportsRef = Boolean(imgCaps && imgCaps.maxRefImages > 0 && (imgCaps.modes.includes('i2i_ref') || imgCaps.modes.includes('image_edit')));
  const rawImgMode = String(activeNode.data?.mode || '').trim();
  const effectiveImgMode = imgCaps
    ? (imgCaps.modes.includes(rawImgMode)
      ? rawImgMode
      : (combinedRefItems.length > 0 && imgSupportsRef ? imgCaps.defaultRefMode : imgCaps.defaultMode))
    : 't2i';
  const effectiveImgRatio = String(activeNode.data?.ratio || '16:9');
  const rawImgRes = String(activeNode.data?.resolution || '').trim();
  const effectiveImgResolution = imgCaps
    ? sanitizeNodeResolution(rawImgRes, imgCaps)
    : '1K';
  const firstRefCapableOpt = isImageKind
    ? activeModelOptions.find((opt) => resolveImageModelCapabilities(opt.id).maxRefImages > 0)
    : null;

  // 生视频模型能力画像与首尾帧槽位
  const vidCaps = isVideoKind ? resolveVideoModelCapabilities(activeEffectiveModel, effectiveProvObj) : null;
  const isModelVideoMode = isVideoKind && videoRouteInfo?.route === 'model';
  const swappedFrames = Boolean(activeNode.data?.swapFrames);
  const rawFrameList = combinedRefItems.map((it) => it.path).filter(Boolean);
  const orderedFrames = swappedFrames && rawFrameList.length >= 2
    ? [rawFrameList[1], rawFrameList[0], ...rawFrameList.slice(2)]
    : rawFrameList;
  const firstFrameSrc = activeNode.data?.firstFramePath || orderedFrames[0] || '';
  const lastFrameSrc = activeNode.data?.lastFramePath || orderedFrames[1] || '';

  const rawVidMode = String(activeNode.data?.videoMode || activeNode.data?.mode || '').trim();
  const autoVidMode = vidCaps
    ? (orderedFrames.length >= 2 && vidCaps.modes.includes('i2v_first_last')
      ? 'i2v_first_last'
      : (orderedFrames.length >= 1 && vidCaps.modes.includes('i2v_first') ? 'i2v_first' : 't2v'))
    : 't2v';
  const effectiveVidMode = vidCaps
    ? (vidCaps.modes.includes(rawVidMode) ? rawVidMode : autoVidMode)
    : 't2v';
  const rawVidDur = activeNode.data?.duration !== undefined && activeNode.data?.duration !== ''
    ? activeNode.data.duration
    : activeNode.data?.durationSec;
  const effectiveVidDuration = vidCaps
    ? (vidCaps.durations.some((d) => String(d) === String(rawVidDur))
      ? (rawVidDur === 'auto' ? 'auto' : Number(rawVidDur))
      : vidCaps.defaultDuration)
    : 5;
  const rawVidRes = String(activeNode.data?.resolution || '').trim();
  const effectiveVidRes = vidCaps
    ? (vidCaps.resolutions.includes(rawVidRes) ? rawVidRes : (vidCaps.defaultResolution || vidCaps.resolutions[0] || '720p'))
    : '720p';
  const effectiveVidRatio = String(activeNode.data?.ratio || '16:9');

  const selectedModelOptionVal = activeNode.data?.model
    ? findNodeModelOptionValue(activeModelOptions, activeNode.data.model, activeNode.data.modelProviderId)
    : '';

  const handleModelSelectionChange = (nextRawVal) => {
    if (nextRawVal === '__custom__') {
      setCustomModelDraft(activeEffectiveModel);
      setCustomModelMode(true);
      return;
    }
    if (!nextRawVal) {
      onPatchNodeData(activeNode.id, { model: '', modelProviderId: '', errorText: '' });
      return;
    }
    const { providerId, modelId } = decodeNodeModelOptionValue(nextRawVal);
    const nextProvObj = resolveEffectiveProvider(appState, providerId, activeKind);
    const patch = { model: modelId, modelProviderId: providerId, errorText: '' };
    if (isImageKind) {
      const nextCaps = resolveImageModelCapabilities(modelId, nextProvObj);
      if (!nextCaps.modes.includes(effectiveImgMode)) {
        patch.mode = nextCaps.defaultMode || 't2i';
      }
      const nextRes = sanitizeNodeResolution(effectiveImgResolution, nextCaps);
      if (nextRes !== effectiveImgResolution) {
        patch.resolution = nextRes;
      }
    } else if (isVideoKind) {
      const nextVCaps = resolveVideoModelCapabilities(modelId, nextProvObj);
      if (!nextVCaps.modes.includes(effectiveVidMode)) {
        patch.videoMode = nextVCaps.defaultMode || 't2v';
      }
      if (!nextVCaps.durations.some((d) => String(d) === String(effectiveVidDuration))) {
        patch.duration = nextVCaps.defaultDuration;
      }
      if (!nextVCaps.resolutions.includes(effectiveVidRes)) {
        patch.resolution = nextVCaps.defaultResolution || nextVCaps.resolutions[0] || '720p';
      }
      if (!nextVCaps.supportsAudio) {
        patch.generateAudio = false;
      }
    }
    onPatchNodeData(activeNode.id, patch);
  };

  const handlePickAddRefImage = async () => {
    const picked = await window.zaowuAPI?.pickInfiniteImage?.();
    if (!picked?.canceled && picked?.path) {
      const nextRefs = [...ownRefImages, picked.path];
      onPatchNodeData(activeNode.id, {
        refImages: nextRefs,
        ...(isImageKind && imgCaps?.maxRefImages > 0 && effectiveImgMode === 't2i'
          ? { mode: imgCaps.modes.includes('i2i_ref') ? 'i2i_ref' : (imgCaps.defaultRefMode || 'image_edit') }
          : {}),
      });
    }
  };

  const handleRemoveLocalRef = (localIdx) => {
    const nextRefs = ownRefImages.filter((_, idx) => idx !== localIdx);
    onPatchNodeData(activeNode.id, { refImages: nextRefs });
  };

  return (
    <div
      className="zw-inf-prompt"
      data-state={presence.state}
      onClick={(e) => e.stopPropagation()}
    >
      {/* 类型上下文工具条 */}
      <div className="u-flex u-ac u-g4 u-wrap u-p4-6 u-r12 u-surf u-bd u-shmd">
        {activeKind === 'stage3d' && (
          <button type="button" className="zw-btn sm pri" onClick={() => onEditStage3D(activeNode.id)}>
            <ZwIcon name="box" size={12} />
            <span>{t('toolbar.openStage3dFullscreen')}</span>
          </button>
        )}
        {isImageKind && (
          <>
            <button type="button" className="zw-btn sm ghost" onClick={() => onAppendSideCards(activeNode, [{ type: 'image', edgeLabel: t('toolbar.edgeRedraw'), data: { title: t('toolbar.redrawCardTitle', { title: activeNode.data?.title || t('toolbar.imageFallback') }), prompt: activeNode.data?.prompt } }])}>
              {t('toolbar.redraw')}
            </button>
            <button type="button" className="zw-btn sm ghost" onClick={handlePickAddRefImage}>
              <ZwIcon name="plus" size={11} />
              <span>{t('toolbar.refImage')}</span>
            </button>
            <button
              type="button"
              className={isDone ? 'zw-btn sm acc' : 'zw-btn sm ghost'}
              onClick={() => {
                if (onDeriveNextStep) {
                  onDeriveNextStep(activeNode.id, 'image_to_video');
                  return;
                }
                onAppendSideCards(activeNode, [{
                  type: 'video',
                  edgeLabel: t('toolbar.edgeMotion'),
                  data: {
                    title: t('toolbar.motionCardTitle', { title: activeNode.data?.title || t('toolbar.imageFallback') }),
                    route: 'auto',
                    prompt: activeNode.data?.prompt,
                  },
                }]);
              }}
            >
              <ZwIcon name="video" size={12} />
              <span>{t('toolbar.genMotion')}</span>
            </button>
          </>
        )}
        {activeKind === 'character' && getResultImage(activeNode.data) && (
          <button
            type="button"
            className="zw-btn sm ghost"
            onClick={() => {
              const entry = { id: activeNode.id, name: activeNode.data?.title || t('toolbar.characterFallback'), path: getResultImage(activeNode.data), prompt: activeNode.data?.prompt || '' };
              const next = [entry, ...characterBank.filter((x) => x.name !== entry.name)];
              setCharacterBank(next);
              try { localStorage.setItem('zaowu_char_bank', JSON.stringify(next)); } catch {}
            }}
          >
            {t('toolbar.saveToCharacterBank')}
          </button>
        )}
        {activeKind === 'text' && (
          <>
            <button
              type="button"
              className={isDone ? 'zw-btn sm acc' : 'zw-btn sm ghost'}
              onClick={() => (onDeriveNextStep
                ? onDeriveNextStep(activeNode.id, 'text_to_image')
                : onAppendSideCards(activeNode, [{ type: 'image', edgeLabel: t('toolbar.edgeDerived'), data: { title: t('toolbar.derivedCardTitle', { title: activeNode.data?.title || t('toolbar.textFallback') }), prompt: activeNode.data?.textResult || activeNode.data?.prompt || '' } }]))}
            >
              <ZwIcon name="image" size={12} />
              <span>{t('toolbar.derivedCard')}</span>
            </button>
            <button type="button" className="zw-btn sm ghost" onClick={() => onAppendSideCards(activeNode, [{ type: 'text', edgeLabel: t('toolbar.edgeStoryboard'), data: { title: t('toolbar.breakdownCardTitle', { title: activeNode.data?.title || t('toolbar.textFallback') }), prompt: t('toolbar.breakdownPrompt', { text: activeNode.data?.textResult || activeNode.data?.prompt || '' }) } }])}>
              {t('toolbar.breakdown')}
            </button>
          </>
        )}
        {isVideoKind && isDone && (
          <button
            type="button"
            className="zw-btn sm acc"
            onClick={() => onDeriveNextStep?.(activeNode.id, 'video_to_compose')}
          >
            <ZwIcon name="clapperboard" size={12} />
            <span>{t('toolbar.linkCompose')}</span>
          </button>
        )}
        {isVideoKind && videoRouteInfo && (
          <span className="zw-badge acc" title={t('toolbar.routeTitle')}>
            {t('toolbar.routeLabel', { label: videoRouteLabel })}
          </span>
        )}
        {isVideoKind && videoRouteInfo?.missingExplicitModel && (
          <button
            type="button"
            className="zw-btn sm"
            onClick={() => onOpenSettings?.('model')}
          >
            <ZwIcon name="settings" size={12} />
            <span>{t('toolbar.goBindVideo')}</span>
          </button>
        )}
        {(getResultImage(activeNode.data) || activeNode.data?.videoPath || activeNode.data?.audioPath || activeNode.data?.textResult) && (
          <button type="button" className="zw-btn sm ghost" onClick={() => onOpenViewer(activeNode.id)}>
            {t('toolbar.fullscreen')}
          </button>
        )}
        {downloadable.canDownload && onDownloadNode && (
          <button
            type="button"
            className="zw-btn sm ghost"
            data-action="toolbar-download"
            title={downloadable.isTextOnly ? t('toolbar.exportText') : t('toolbar.downloadFile')}
            onClick={() => onDownloadNode(activeNode)}
          >
            <ZwIcon name="download" size={12} />
            <span>{t('toolbar.download')}</span>
          </button>
        )}
        {downloadable.filePath && typeof window !== 'undefined' && window.zaowuAPI?.showInFolder && (
          <button
            type="button"
            className="zw-btn sm ghost"
            title={t('toolbar.showInFolder')}
            onClick={() => (onRevealNodeFile ? onRevealNodeFile(activeNode) : window.zaowuAPI.showInFolder(downloadable.filePath))}
          >
            <ZwIcon name="folder-open" size={12} />
            <span>{t('toolbar.folder')}</span>
          </button>
        )}
        <button type="button" className="zw-btn sm ghost" onClick={() => onPatchNodeData(activeNode.id, { locked: !activeNode.data?.locked })}>
          <ZwIcon name={activeNode.data?.locked ? 'lock' : 'unlock'} size={12} />
          <span>{activeNode.data?.locked ? t('toolbar.unlock') : t('toolbar.lock')}</span>
        </button>
        {activeNode.data?.sopNodeId && (
          <button
            type="button"
            className="zw-btn sm ghost"
            title={t('toolbar.sopLinked')}
            onClick={() => {
              try {
                window.dispatchEvent(new CustomEvent('zaowu:run-sop-node', {
                  detail: { nodeId: activeNode.data.sopNodeId, sopPath: activeNode.data.sopPath || '' },
                }));
              } catch {}
            }}
          >
            <ZwIcon name="play" size={12} />
            <span>{t('toolbar.runSopNode')}</span>
          </button>
        )}
        <span className="u-f1" />
        <button type="button" className="zw-btn sm ghost danger" onClick={() => onDeleteNode(activeNode.id)}>
          <ZwIcon name="trash" size={12} />
        </button>
      </div>

      {/* 底部提示词与能力参数面板 */}
      <div style={{ borderRadius: 16, background: 'var(--surface)', border: '1px solid var(--line-strong)', boxShadow: 'var(--shadow-lg)', padding: '10px 12px' }}>
        {/* 生图节点参考图缩略图条 + 角色标签 + 不支持提示胶囊 */}
        {isImageKind && combinedRefItems.length > 0 && (
          <div className="zw-inf-refstrip" aria-label={t('toolbar.refStripAria')}>
            {combinedRefItems.slice(0, Math.max(1, imgCaps?.maxRefImages || 10)).map((item, idx) => (
              <div key={`${item.nodeId}_${idx}`} className="zw-inf-refchip">
                <img src={toMediaUrl(item.path)} alt={item.title || t('toolbar.refImageN', { n: idx + 1 })} />
                <span className="zw-badge acc" title={t('toolbar.refChipTitle', { n: idx + 1 })}>
                  {t('toolbar.imageN', { n: idx + 1 })}
                </span>
                {item.origin === 'local' && (
                  <button
                    type="button"
                    className="zw-ib"
                    style={{ width: 18, height: 18 }}
                    title={t('toolbar.removeRef')}
                    onClick={() => handleRemoveLocalRef(item.localIdx)}
                  >
                    <ZwIcon name="x" size={10} />
                  </button>
                )}
              </div>
            ))}
            <span className="zw-badge" title={t('toolbar.autoRefHint')}>
              {t('toolbar.autoRefCount', { n: combinedRefItems.length })}
            </span>
          </div>
        )}

        {isImageKind && imgCaps && imgCaps.maxRefImages === 0 && combinedRefItems.length > 0 && (
          <div className="zw-inf-cap-warn" role="status">
            <ZwIcon name="triangle-alert" size={12} />
            <span>
              {t('toolbar.noRefSupport', { model: activeEffectiveModel || t('toolbar.textToImageModel') })}
            </span>
            <button
              type="button"
              className="zw-btn sm acc"
              style={{ height: 22, padding: '0 8px', fontSize: 'var(--fs-11)' }}
              onClick={() => {
                if (firstRefCapableOpt) {
                  handleModelSelectionChange(firstRefCapableOpt.value);
                } else {
                  onOpenSettings?.('model');
                }
              }}
            >
              {firstRefCapableOpt ? t('toolbar.switchTo', { model: firstRefCapableOpt.id }) : t('toolbar.switchRefModel')}
            </button>
          </div>
        )}

        {/* 生视频节点直出模式关键帧 / 首尾帧槽位条 */}
        {isModelVideoMode && effectiveVidMode !== 't2v' && (
          <div className="zw-inf-frame-slots" aria-label={t('toolbar.frameSlotsAria')}>
            {effectiveVidMode === 'i2v_first_last' ? (
              <>
                <div className="zw-inf-frameslot">
                  <span className="zw-badge acc">{t('toolbar.firstFrame')}</span>
                  {firstFrameSrc ? (
                    <img src={toMediaUrl(firstFrameSrc)} alt={t('toolbar.firstFrameThumb')} />
                  ) : (
                    <span className="u-fs11 u-c3">{t('toolbar.connectFirstImage')}</span>
                  )}
                </div>
                <button
                  type="button"
                  className="zw-btn sm ghost zw-inf-swap-btn"
                  title={t('toolbar.swapFramesTitle')}
                  aria-label={t('toolbar.swapFramesAria')}
                  onClick={() => {
                    if (activeNode.data?.firstFramePath || activeNode.data?.lastFramePath) {
                      onPatchNodeData(activeNode.id, {
                        firstFramePath: lastFrameSrc,
                        lastFramePath: firstFrameSrc,
                      });
                    } else {
                      onPatchNodeData(activeNode.id, { swapFrames: !swappedFrames });
                    }
                  }}
                >
                  <ZwIcon name="arrow-left-right" size={12} />
                  <span>{t('toolbar.swap')}</span>
                </button>
                <div className="zw-inf-frameslot">
                  <span className="zw-badge">{t('toolbar.lastFrame')}</span>
                  {lastFrameSrc ? (
                    <img src={toMediaUrl(lastFrameSrc)} alt={t('toolbar.lastFrameThumb')} />
                  ) : (
                    <span className="u-fs11 u-c3">{t('toolbar.connectSecondImage')}</span>
                  )}
                </div>
              </>
            ) : effectiveVidMode === 'i2v_first' ? (
              <div className="zw-inf-frameslot">
                <span className="zw-badge acc">{t('toolbar.firstFrame')}</span>
                {firstFrameSrc ? (
                  <img src={toMediaUrl(firstFrameSrc)} alt={t('toolbar.firstFrameThumb')} />
                ) : (
                  <span className="u-fs11 u-c3">{t('toolbar.connectFirstFromLeft')}</span>
                )}
              </div>
            ) : (
              <div className="u-flex u-ac u-g6 u-wrap">
                <span className="zw-badge acc">{t('toolbar.subjectRefs', { n: vidCaps?.maxRefImages || 4 })}</span>
                {orderedFrames.slice(0, vidCaps?.maxRefImages || 4).map((fp, idx) => (
                  <img
                    key={`${fp}_${idx}`}
                    src={toMediaUrl(fp)}
                    alt={t('toolbar.videoRefN', { n: idx + 1 })}
                    style={{ width: 30, height: 30, borderRadius: 6, objectFit: 'cover', border: '1px solid var(--line)' }}
                  />
                ))}
                {orderedFrames.length === 0 && (
                  <span className="u-fs11 u-c3">{t('toolbar.connectSubjectFromLeft')}</span>
                )}
              </div>
            )}
          </div>
        )}

        {activeKind === 'compose' ? (
          <div className="u-fs12 u-c2 u-lh15">
            {Number(activeNode.data?.upstreamVideoCount) > 0
              ? (Number(activeNode.data?.upstreamAudioCount) > 0
                ? t('toolbar.composeReadyAudio', { videos: activeNode.data.upstreamVideoCount, audios: activeNode.data.upstreamAudioCount })
                : t('toolbar.composeReady', { videos: activeNode.data.upstreamVideoCount }))
              : t('toolbar.composeHint')}
          </div>
        ) : activeKind === 'stage3d' ? (
          <div className="u-fs12 u-c2 u-lh15">
            {t('toolbar.stage3dHint')}
          </div>
        ) : (
          <textarea
            className="zw-ta"
            rows={2}
            style={{ border: 0, padding: 0, minHeight: 42, background: 'transparent' }}
            value={activeNode.data?.prompt || ''}
            placeholder={activeKind === 'audio' ? t('toolbar.audioPlaceholder') : t('toolbar.promptPlaceholder')}
            onChange={(e) => onPatchNodeData(activeNode.id, { prompt: e.target.value })}
          />
        )}

        <div className="u-flex u-ac u-g6 u-wrap u-mt6">
          {/* 生图节点：功能模式 + 比例 + 分辨率 + 张数 */}
          {isImageKind && imgCaps && (
            <>
              <ZwSelect
                size="xs"
                ariaLabel={t('toolbar.aspectRatio')}
                value={effectiveImgRatio}
                options={IMAGE_ASPECT_RATIO_OPTIONS
                  .filter((opt) => imgCaps.aspectRatios.includes(opt.value))
                  .map((opt) => ({ value: opt.value, label: opt.label, desc: opt.desc }))}
                onValueChange={(val) => {
                  onPatchNodeData(activeNode.id, val === 'match_input'
                    ? { ratio: val }
                    : { ratio: val, actualWidth: 0, actualHeight: 0 });
                }}
              />

              <ZwSelect
                size="xs"
                ariaLabel={t('toolbar.resolution')}
                title={t('toolbar.resolutionTitle')}
                value={effectiveImgResolution}
                options={imgCaps.resolutions.map((resKey) => {
                  const dims = resolvePixelDimensions({
                    aspectRatio: effectiveImgRatio,
                    resolution: resKey,
                  });
                  return {
                    value: resKey,
                    label: `${resKey} (${dims.width}×${dims.height})`,
                    badge: resKey === '4K' ? '4K' : '',
                  };
                })}
                onValueChange={(val) => onPatchNodeData(activeNode.id, { resolution: val })}
              />

              <ZwSelect
                size="xs"
                ariaLabel={t('toolbar.count')}
                value={String(activeNode.data?.count || 1)}
                options={[1, 2, 4].map((n) => ({ value: String(n), label: t('toolbar.sheets', { n }) }))}
                onValueChange={(val) => onPatchNodeData(activeNode.id, { count: Number(val) })}
              />
            </>
          )}

          {/* 合成成片节点保留比例选择 */}
          {activeKind === 'compose' && (
            <ZwSelect
              size="xs"
              ariaLabel={t('toolbar.finalAspect')}
              value={activeNode.data?.ratio || '16:9'}
              options={[
                { value: '16:9', label: t('toolbar.ratioLandscape') },
                { value: '9:16', label: t('toolbar.ratioPortrait') },
                { value: '1:1', label: t('toolbar.ratioSquare') },
              ]}
              onValueChange={(val) => onPatchNodeData(activeNode.id, { ratio: val })}
            />
          )}

          {/* 视频与合成节点：生成前/后随时可调音频策略（外置 TTS 覆盖 / 保留原生声 / 原生声+BGM） */}
          {(isVideoKind || activeKind === 'compose') && (
            <ZwSelect
              size="xs"
              ariaLabel={t('toolbar.audioMode')}
              title={t('toolbar.audioModeTitle')}
              value={activeNode.data?.audioMode || 'tts_override'}
              options={[
                { value: 'tts_override', label: t('toolbar.ttsOverride') },
                { value: 'keep_native', label: t('toolbar.keepNative') },
                { value: 'mix_native_bgm', label: t('toolbar.nativePlusBgm') },
              ]}
              onValueChange={(val) => onPatchNodeData(activeNode.id, { audioMode: val })}
            />
          )}

          {/* 配音节点：绑定角色名自动命中项目角色音色表 */}
          {activeKind === 'audio' && (
            <input
              className="zw-inp"
              style={{ height: 26, fontSize: 'var(--fs-11)', width: 148, padding: '0 8px' }}
              value={activeNode.data?.roleName || ''}
              placeholder={t('toolbar.roleNamePlaceholder')}
              title={t('toolbar.roleNameTitle')}
              onChange={(e) => onPatchNodeData(activeNode.id, { roleName: e.target.value })}
            />
          )}

          {/* 视频节点：出片路线 + 模型直出动态参数（模式/时长/清晰度/比例/原生伴音） */}
          {isVideoKind && (
            <>
              <ZwSelect
                size="xs"
                ariaLabel={t('toolbar.route')}
                value={selectRouteValue}
                options={[
                  { value: 'auto', label: t('toolbar.routeAuto', { label: videoRouteLabel || t('toolbar.routeNameMotion') }) },
                  { value: 'motion', label: t('toolbar.routeMotion') },
                  { value: 'llm', label: t('toolbar.routeLlm') },
                  { value: 'model', label: `${t('toolbar.routeModel')}${hasConfiguredVideoSlot(appState) ? '' : t('toolbar.routeModelNeedsBinding')}` },
                ]}
                onValueChange={(val) => {
                  onPatchNodeData(activeNode.id, {
                    route: val,
                    userExplicitRoute: val === 'model',
                    errorText: '',
                  });
                }}
              />

              {isModelVideoMode && vidCaps ? (
                <>
                  <ZwSelect
                    size="xs"
                    ariaLabel={t('toolbar.videoMode')}
                    value={effectiveVidMode}
                    options={['t2v', 'i2v_first', 'i2v_first_last', 'ref2v'].map((vk) => {
                      const supported = vidCaps.modes.includes(vk);
                      return {
                        value: vk,
                        label: `${VIDEO_MODE_LABELS[vk] || vk}${supported ? '' : t('toolbar.unsupported')}`,
                        disabled: !supported,
                      };
                    })}
                    onValueChange={(val) => onPatchNodeData(activeNode.id, { videoMode: val })}
                  />

                  <ZwSelect
                    size="xs"
                    ariaLabel={t('toolbar.videoDuration')}
                    value={String(effectiveVidDuration)}
                    options={vidCaps.durations.map((d) => ({
                      value: String(d),
                      label: d === 'auto' ? t('toolbar.autoDuration') : `${d}s`,
                    }))}
                    onValueChange={(v) => {
                      onPatchNodeData(activeNode.id, {
                        duration: v === 'auto' ? 'auto' : Number(v),
                        durationSec: v === 'auto' ? 'auto' : Number(v),
                      });
                    }}
                  />

                  <ZwSelect
                    size="xs"
                    ariaLabel={t('toolbar.videoResolution')}
                    value={effectiveVidRes}
                    options={vidCaps.resolutions.map((r) => ({ value: r, label: r }))}
                    onValueChange={(val) => onPatchNodeData(activeNode.id, { resolution: val })}
                  />

                  <ZwSelect
                    size="xs"
                    ariaLabel={t('toolbar.videoAspect')}
                    value={effectiveVidRatio}
                    options={VIDEO_ASPECT_RATIO_OPTIONS
                      .filter((opt) => vidCaps.aspectRatios.includes(opt.value))
                      .map((opt) => ({ value: opt.value, label: opt.label, desc: opt.desc }))}
                    onValueChange={(val) => onPatchNodeData(activeNode.id, { ratio: val })}
                  />

                  {Array.isArray(vidCaps.fpsOptions) && vidCaps.fpsOptions.length > 0 && (
                    <ZwSelect
                      size="xs"
                      ariaLabel={t('toolbar.fpsLabel')}
                      title={t('toolbar.fpsTitle')}
                      value={String(activeNode.data?.fps || vidCaps.defaultFps || vidCaps.fpsOptions[0])}
                      options={vidCaps.fpsOptions.map((f) => ({ value: String(f), label: `${f}fps` }))}
                      onValueChange={(val) => onPatchNodeData(activeNode.id, { fps: Number(val) })}
                    />
                  )}

                  {vidCaps.supportsCameraControl && (
                    <ZwSelect
                      size="xs"
                      ariaLabel={t('toolbar.cameraMoveLabel')}
                      title={t('toolbar.cameraMoveTitle')}
                      value={activeNode.data?.cameraMove && VIDEO_CAMERA_MOVE_OPTIONS.some((o) => o.value === activeNode.data.cameraMove) ? activeNode.data.cameraMove : 'auto'}
                      options={VIDEO_CAMERA_MOVE_OPTIONS}
                      onValueChange={(val) => {
                        const nextPatch = { cameraMove: val };
                        const mergedPrompt = composeCinematicVideoPrompt({ ...activeNode.data, ...nextPatch });
                        if (mergedPrompt) nextPatch.prompt = mergedPrompt;
                        onPatchNodeData(activeNode.id, nextPatch);
                      }}
                    />
                  )}

                  {vidCaps.supportsAudio && (
                    <button
                      type="button"
                      className={`zw-btn sm ${activeNode.data?.generateAudio ? 'acc' : 'ghost'}`}
                      aria-label={t('toolbar.nativeAudioToggle')}
                      aria-pressed={Boolean(activeNode.data?.generateAudio)}
                      style={{ height: 26, padding: '0 8px', fontSize: 'var(--fs-11)' }}
                      onClick={() => onPatchNodeData(activeNode.id, { generateAudio: !activeNode.data?.generateAudio })}
                    >
                      <ZwIcon name="audio-lines" size={11} />
                      <span>{activeNode.data?.generateAudio ? t('toolbar.nativeAudioOn') : t('toolbar.nativeAudioOff')}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    className={`zw-btn sm ${proDrawerOpen ? 'acc' : 'ghost'}`}
                    data-testid="toolbar-director-pro-toggle"
                    style={{ height: 26, padding: '0 8px', fontSize: 'var(--fs-11)' }}
                    title={t('toolbar.directorProTitle')}
                    onClick={() => setProDrawerOpen((v) => !v)}
                  >
                    <ZwIcon name="sliders-horizontal" size={11} />
                    <span>{proDrawerOpen ? t('toolbar.directorProClose') : t('toolbar.directorProOpen')}</span>
                  </button>
                </>
              ) : (
                <ZwSelect
                  size="xs"
                  ariaLabel={t('toolbar.aspectRatio')}
                  value={activeNode.data?.ratio || '16:9'}
                  options={[
                    { value: '16:9', label: t('toolbar.ratioLandscape') },
                    { value: '9:16', label: t('toolbar.ratioPortraitShort') },
                    { value: '1:1', label: t('toolbar.ratioSquareShort') },
                  ]}
                  onValueChange={(val) => onPatchNodeData(activeNode.id, { ratio: val })}
                />
              )}
            </>
          )}

          {/* 模型选择器（同步写入 model + modelProviderId，分组可搜索 + 能力徽章） */}
          {(isImageKind
            || activeKind === 'text'
            || activeKind === 'audio'
            || isModelVideoMode) && (
            customModelMode ? (
              <span className="u-iflex u-ac u-g4">
                <input
                  className="zw-inp"
                  style={{ height: 26, fontSize: 'var(--fs-11)', width: 190, padding: '0 8px' }}
                  value={customModelDraft}
                  placeholder={t('toolbar.customModelPlaceholder')}
                  autoFocus
                  onChange={(e) => setCustomModelDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const clean = customModelDraft.trim();
                      if (clean) onPatchNodeData(activeNode.id, { model: clean, modelProviderId: '', errorText: '' });
                      setCustomModelMode(false);
                    } else if (e.key === 'Escape') {
                      setCustomModelMode(false);
                    }
                  }}
                />
                <button
                  type="button"
                  className="zw-btn sm pri"
                  style={{ height: 26, padding: '0 8px' }}
                  onClick={() => {
                    const clean = customModelDraft.trim();
                    if (clean) onPatchNodeData(activeNode.id, { model: clean, modelProviderId: '', errorText: '' });
                    setCustomModelMode(false);
                  }}
                >
                  {t('toolbar.apply')}
                </button>
                <button
                  type="button"
                  className="zw-btn sm ghost"
                  style={{ height: 26, padding: '0 8px' }}
                  onClick={() => setCustomModelMode(false)}
                >
                  {t('toolbar.cancel')}
                </button>
              </span>
            ) : (
              <ZwModelPicker
                size="xs"
                ariaLabel={t('toolbar.modelAria')}
                title={t('toolbar.modelTitle')}
                value={selectedModelOptionVal}
                placeholder={defaultOptionText}
                groups={(() => {
                  const byGroup = new Map();
                  const groups = [
                    {
                      id: '__default__',
                      label: t('toolbar.defaultSlotGroup'),
                      items: [
                        {
                          value: '',
                          label: defaultOptionText,
                          modelId: defaultSlotLabel || 'default',
                          badges: isImageKind && imgCaps?.badges?.length ? imgCaps.badges.slice(0, 2) : [],
                        },
                      ],
                    },
                  ];
                  for (const opt of activeModelOptions) {
                    const pvName = opt.providerName || t('toolbar.availableModelsGroup');
                    if (!byGroup.has(pvName)) {
                      byGroup.set(pvName, { id: `pv_${opt.providerId || pvName}`, label: pvName, items: [] });
                    }
                    const pvObj = resolveEffectiveProvider(appState, opt.providerId, activeKind);
                    const badges = isImageKind
                      ? (resolveImageModelCapabilities(opt.id, pvObj)?.badges || [])
                      : isVideoKind
                        ? (() => {
                            const vc = resolveVideoModelCapabilities(opt.id, pvObj);
                            return (Array.isArray(vc?.badges) && vc.badges.length > 0)
                              ? vc.badges.slice(0, 4)
                              : [
                                  vc?.resolutions?.includes('4K') ? '4K' : (vc?.resolutions?.includes('1080p') ? '1080p' : ''),
                                  vc?.supportsAudio ? t('toolbar.audioBadge') : '',
                                ].filter(Boolean);
                          })()
                        : [];
                    byGroup.get(pvName).items.push({
                      value: opt.value,
                      label: opt.label,
                      modelId: opt.id || opt.value,
                      providerName: pvName,
                      badges,
                    });
                  }
                  groups.push(...byGroup.values());
                  groups.push({
                    id: '__custom_group__',
                    label: t('toolbar.customGroup'),
                    items: [{ value: '__custom__', label: t('toolbar.customModelOption'), modelId: '__custom__' }],
                  });
                  return groups;
                })()}
                onValueChange={handleModelSelectionChange}
              />
            )
          )}
          <span className="u-f1" />
          {activeKind === 'stage3d' ? (
            <button type="button" className="zw-btn sm pri" onClick={() => onEditStage3D(activeNode.id)}>
              <ZwIcon name="box" size={12} />
              <span>{t('toolbar.openStage3d')}</span>
            </button>
          ) : (activeNode.data?.isBusy || activeNode.data?.status === 'running') ? (
            <button
              type="button"
              className="zw-btn sm danger"
              onClick={() => (onCancelNode ? onCancelNode(activeNode.id) : activeNode.data?.onCancelNode?.(activeNode.id))}
            >
              <ZwIcon name="square" size={12} />
              <span>{t('toolbar.cancelRun')}</span>
            </button>
          ) : isVideoKind && videoRouteInfo?.missingExplicitModel ? (
            <button type="button" className="zw-btn sm pri" onClick={() => onOpenSettings?.('model')}>
              <ZwIcon name="settings" size={12} />
              <span>{t('toolbar.goBindVideo')}</span>
            </button>
          ) : (
            <>
            {activeKind === 'compose' && Number(activeNode.data?.upstreamVideoCount) > 0 && (
              <button type="button" className="zw-btn sm" onClick={() => onRunNode?.(activeNode.id, { archiveLocal: true })}>
                <span>{t('toolbar.archiveLocalFilm')}</span>
              </button>
            )}
            <button type="button" className="zw-btn sm pri" onClick={() => onRunNode?.(activeNode.id)}>
              <ZwIcon name={activeKind === 'compose' ? 'clapperboard' : 'sparkles'} size={12} />
              <span>
                {activeKind === 'compose'
                  ? (Number(activeNode.data?.upstreamVideoCount) > 0 ? (isDone ? t('toolbar.recompose') : t('toolbar.compose')) : t('toolbar.archiveLocalFilm'))
                  : (isDone ? t('toolbar.regenerate') : t('toolbar.generate'))}
              </span>
            </button>
            </>
          )}
        </div>

        {isVideoKind && isModelVideoMode && proDrawerOpen && (
          <div
            className="zw-inf-pro-drawer u-mt8 u-p8"
            data-testid="toolbar-director-pro-drawer"
            style={{
              borderTop: '1px solid var(--line)',
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: 6,
            }}
          >
            {vidCaps && (
              <div style={{ gridColumn: '1 / -1', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4 }}>
                <span className="u-fs11 u-c2" style={{ fontWeight: 600 }}>
                  {`${t('toolbar.probedCapsPrefix')} (${activeEffectiveModel || vidCaps.modelId || t('toolbar.probedGenericVideo')}):`}
                </span>
                {(vidCaps.badges || []).map((b) => (
                  <span key={b} className="zw-badge acc">{b}</span>
                ))}
                {vidCaps.autoProbed && <span className="zw-badge">{t('toolbar.probedRemoteMeta')}</span>}
              </div>
            )}
            <input
              className="zw-inp"
              style={{ height: 26, fontSize: 'var(--fs-11)', padding: '0 8px' }}
              placeholder={t('toolbar.shotSizePh')}
              value={activeNode.data?.shotSize || ''}
              onChange={(e) => {
                const next = { shotSize: e.target.value };
                next.prompt = composeCinematicVideoPrompt({ ...activeNode.data, ...next });
                onPatchNodeData(activeNode.id, next);
              }}
            />
            <input
              className="zw-inp"
              style={{ height: 26, fontSize: 'var(--fs-11)', padding: '0 8px' }}
              placeholder={t('toolbar.moodPromptPh')}
              value={activeNode.data?.moodPrompt || ''}
              onChange={(e) => {
                const next = { moodPrompt: e.target.value };
                next.prompt = composeCinematicVideoPrompt({ ...activeNode.data, ...next });
                onPatchNodeData(activeNode.id, next);
              }}
            />
            <input
              className="zw-inp"
              style={{ height: 26, fontSize: 'var(--fs-11)', padding: '0 8px', gridColumn: '1 / -1' }}
              placeholder={t('toolbar.scenePromptPh')}
              value={activeNode.data?.scenePrompt || ''}
              onChange={(e) => {
                const next = { scenePrompt: e.target.value };
                next.prompt = composeCinematicVideoPrompt({ ...activeNode.data, ...next });
                onPatchNodeData(activeNode.id, next);
              }}
            />
            <input
              className="zw-inp"
              style={{ height: 26, fontSize: 'var(--fs-11)', padding: '0 8px', gridColumn: '1 / -1' }}
              placeholder={t('toolbar.actionBeatsPh')}
              value={activeNode.data?.actionBeats || ''}
              onChange={(e) => {
                const next = { actionBeats: e.target.value };
                next.prompt = composeCinematicVideoPrompt({ ...activeNode.data, ...next });
                onPatchNodeData(activeNode.id, next);
              }}
            />
            <input
              className="zw-inp"
              style={{ height: 26, fontSize: 'var(--fs-11)', padding: '0 8px', gridColumn: '1 / -1' }}
              placeholder={t('toolbar.audioPromptPh')}
              value={activeNode.data?.audioPrompt || ''}
              onChange={(e) => {
                const next = { audioPrompt: e.target.value, generateAudio: Boolean(e.target.value.trim()) || activeNode.data?.generateAudio };
                next.prompt = composeCinematicVideoPrompt({ ...activeNode.data, ...next });
                onPatchNodeData(activeNode.id, next);
              }}
            />
            <input
              className="zw-inp"
              style={{ height: 26, fontSize: 'var(--fs-11)', padding: '0 8px' }}
              type="number"
              placeholder={t('toolbar.seedPh')}
              value={activeNode.data?.seed ?? ''}
              onChange={(e) => onPatchNodeData(activeNode.id, { seed: e.target.value === '' ? undefined : Number(e.target.value) })}
            />
            <input
              className="zw-inp"
              style={{ height: 26, fontSize: 'var(--fs-11)', padding: '0 8px' }}
              placeholder={t('toolbar.negativePromptPh')}
              value={activeNode.data?.negativePrompt || ''}
              onChange={(e) => onPatchNodeData(activeNode.id, { negativePrompt: e.target.value })}
            />
            <input
              className="zw-inp zw-mono"
              style={{ height: 26, fontSize: 'var(--fs-11)', padding: '0 8px', gridColumn: '1 / -1' }}
              placeholder={t('toolbar.customParamsPh')}
              defaultValue={activeNode.data?.customParams ? JSON.stringify(activeNode.data.customParams) : ''}
              onBlur={(e) => {
                const raw = e.target.value.trim();
                if (!raw) {
                  setCustomJsonError('');
                  onPatchNodeData(activeNode.id, { customParams: null });
                  return;
                }
                try {
                  const parsed = JSON.parse(raw);
                  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    setCustomJsonError(t('toolbar.customJsonMustObj'));
                    return;
                  }
                  setCustomJsonError('');
                  onPatchNodeData(activeNode.id, { customParams: parsed });
                } catch {
                  setCustomJsonError(t('toolbar.customJsonInvalid'));
                }
              }}
            />
            {customJsonError && (
              <span className="u-fs11 u-cerr" style={{ gridColumn: '1 / -1' }}>{customJsonError}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
