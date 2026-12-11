import React, { useRef } from 'react';
import { usePresence } from '../../hooks/usePresence.js';
import { toMediaUrl } from '../../utils/output-format.js';
import { ZwIcon } from '../Icons.jsx';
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
  resolveImageModelCapabilities,
  resolveVideoModelCapabilities,
  resolvePixelDimensions,
} from '../../../shared/media-capabilities.cjs';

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
  const isEn = language === 'en-US';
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
  const uiIsEn = isEn || activeNode.data?.uiLanguage === 'en-US';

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

  const defaultSlotLabel = getDefaultSlotModel(activeKind, appState);
  const defaultOptionText = defaultSlotLabel
    ? `跟随默认槽位（${defaultSlotLabel}）`
    : isImageKind
      ? (hasConfiguredImageSlot(appState) ? '跟随默认生图槽位' : '内置高清中文分镜预演（免配生图模型）')
      : isVideoKind
        ? '未绑定视频模型（请点右侧去设置绑定）'
        : '自动选择默认引擎';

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
      return p ? { nodeId: `local_${idx}`, title: `本地图 ${idx + 1}`, path: p, origin: 'local', localIdx: idx } : null;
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
    ? (imgCaps.resolutions.includes(rawImgRes) ? rawImgRes : (imgCaps.defaultResolution || imgCaps.resolutions[0] || '1K'))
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
      if (!nextCaps.resolutions.includes(effectiveImgResolution)) {
        patch.resolution = nextCaps.defaultResolution || nextCaps.resolutions[0] || '1K';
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
            <span>{isEn ? 'Open 3D stage fullscreen' : '全屏打开 3D 导演台'}</span>
          </button>
        )}
        {isImageKind && (
          <>
            <button type="button" className="zw-btn sm ghost" onClick={() => onAppendSideCards(activeNode, [{ type: 'image', edgeLabel: '重绘变体', data: { title: `${activeNode.data?.title || '图'} · 重绘`, prompt: activeNode.data?.prompt } }])}>
              重绘
            </button>
            <button type="button" className="zw-btn sm ghost" onClick={handlePickAddRefImage}>
              <ZwIcon name="plus" size={11} />
              <span>参考图</span>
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
                  edgeLabel: '转动态片',
                  data: {
                    title: `${activeNode.data?.title || '图'} · 视频分镜`,
                    route: 'auto',
                    prompt: activeNode.data?.prompt,
                  },
                }]);
              }}
            >
              <ZwIcon name="video" size={12} />
              <span>生成视频分镜</span>
            </button>
          </>
        )}
        {activeKind === 'character' && getResultImage(activeNode.data) && (
          <button
            type="button"
            className="zw-btn sm ghost"
            onClick={() => {
              const entry = { id: activeNode.id, name: activeNode.data?.title || '人物', path: getResultImage(activeNode.data), prompt: activeNode.data?.prompt || '' };
              const next = [entry, ...characterBank.filter((x) => x.name !== entry.name)];
              setCharacterBank(next);
              try { localStorage.setItem('zaowu_char_bank', JSON.stringify(next)); } catch {}
            }}
          >
            存入角色库
          </button>
        )}
        {activeKind === 'text' && (
          <>
            <button
              type="button"
              className={isDone ? 'zw-btn sm acc' : 'zw-btn sm ghost'}
              onClick={() => (onDeriveNextStep
                ? onDeriveNextStep(activeNode.id, 'text_to_image')
                : onAppendSideCards(activeNode, [{ type: 'image', edgeLabel: '衍生画面', data: { title: `${activeNode.data?.title || '文本'} · 画面分镜`, prompt: activeNode.data?.textResult || activeNode.data?.prompt || '' } }]))}
            >
              <ZwIcon name="image" size={12} />
              <span>衍生画面卡</span>
            </button>
            <button type="button" className="zw-btn sm ghost" onClick={() => onAppendSideCards(activeNode, [{ type: 'text', edgeLabel: '扩写分镜', data: { title: `${activeNode.data?.title || '文本'} · 分镜拆解`, prompt: `把下面设定拆成分镜表：${activeNode.data?.textResult || activeNode.data?.prompt || ''}` } }])}>
              拆成分镜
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
            <span>连入合成成片卡</span>
          </button>
        )}
        {isVideoKind && videoRouteInfo && (
          <span className="zw-badge acc" title="当前视频卡片实际采用的出片路线">
            出片方式：{videoRouteInfo.label}
          </span>
        )}
        {isVideoKind && videoRouteInfo?.missingExplicitModel && (
          <button
            type="button"
            className="zw-btn sm"
            onClick={() => onOpenSettings?.('model')}
          >
            <ZwIcon name="settings" size={12} />
            <span>前往设置绑定视频模型</span>
          </button>
        )}
        {(getResultImage(activeNode.data) || activeNode.data?.videoPath || activeNode.data?.audioPath || activeNode.data?.textResult) && (
          <button type="button" className="zw-btn sm ghost" onClick={() => onOpenViewer(activeNode.id)}>
            {uiIsEn ? 'Fullscreen' : '全屏'}
          </button>
        )}
        {downloadable.canDownload && onDownloadNode && (
          <button
            type="button"
            className="zw-btn sm ghost"
            data-action="toolbar-download"
            title={downloadable.isTextOnly ? (uiIsEn ? 'Export Text' : '导出文本到本地') : (uiIsEn ? 'Download File' : '下载到本地')}
            onClick={() => onDownloadNode(activeNode)}
          >
            <ZwIcon name="download" size={12} />
            <span>{uiIsEn ? 'Download' : '下载'}</span>
          </button>
        )}
        {downloadable.filePath && typeof window !== 'undefined' && window.zaowuAPI?.showInFolder && (
          <button
            type="button"
            className="zw-btn sm ghost"
            title={uiIsEn ? 'Show in Folder' : '打开所在文件夹'}
            onClick={() => (onRevealNodeFile ? onRevealNodeFile(activeNode) : window.zaowuAPI.showInFolder(downloadable.filePath))}
          >
            <ZwIcon name="folder-open" size={12} />
            <span>{uiIsEn ? 'Folder' : '所在文件夹'}</span>
          </button>
        )}
        <button type="button" className="zw-btn sm ghost" onClick={() => onPatchNodeData(activeNode.id, { locked: !activeNode.data?.locked })}>
          <ZwIcon name={activeNode.data?.locked ? 'lock' : 'unlock'} size={12} />
          <span>{activeNode.data?.locked ? '解锁' : '锁定'}</span>
        </button>
        <span className="u-f1" />
        <button type="button" className="zw-btn sm ghost danger" onClick={() => onDeleteNode(activeNode.id)}>
          <ZwIcon name="trash" size={12} />
        </button>
      </div>

      {/* 底部提示词与能力参数面板 */}
      <div style={{ borderRadius: 16, background: 'var(--surface)', border: '1px solid var(--line-strong)', boxShadow: 'var(--shadow-lg)', padding: '10px 12px' }}>
        {/* 生图节点参考图缩略图条 + 角色标签 + 不支持提示胶囊 */}
        {isImageKind && combinedRefItems.length > 0 && (
          <div className="zw-inf-refstrip" aria-label="已连入参考图">
            {combinedRefItems.slice(0, Math.max(1, imgCaps?.maxRefImages || 10)).map((item, idx) => (
              <div key={`${item.nodeId}_${idx}`} className="zw-inf-refchip">
                <img src={toMediaUrl(item.path)} alt={item.title || `参考图 ${idx + 1}`} />
                <span className="zw-badge acc" title={`第 ${idx + 1} 张参考图（自动参与参考图生图/编辑）`}>
                  图{idx + 1}
                </span>
                {item.origin === 'local' && (
                  <button
                    type="button"
                    className="zw-ib"
                    style={{ width: 18, height: 18 }}
                    title="移除此参考图"
                    onClick={() => handleRemoveLocalRef(item.localIdx)}
                  >
                    <ZwIcon name="x" size={10} />
                  </button>
                )}
              </div>
            ))}
            <span className="zw-badge" title="无需手动选择上游模式：有参考图自动参考图生图/编辑，无参考图自动文生图">
              自动参考图模式 · {combinedRefItems.length} 张
            </span>
          </div>
        )}

        {isImageKind && imgCaps && imgCaps.maxRefImages === 0 && combinedRefItems.length > 0 && (
          <div className="zw-inf-cap-warn" role="status">
            <ZwIcon name="triangle-alert" size={12} />
            <span>
              当前模型（{activeEffectiveModel || '文生图'}）仅支持文生图，不支持参考图/编辑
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
              {firstRefCapableOpt ? `切换至 ${firstRefCapableOpt.id}` : '点击切换支持参考图模型'}
            </button>
          </div>
        )}

        {/* 生视频节点直出模式关键帧 / 首尾帧槽位条 */}
        {isModelVideoMode && effectiveVidMode !== 't2v' && (
          <div className="zw-inf-frame-slots" aria-label="视频关键帧槽位">
            {effectiveVidMode === 'i2v_first_last' ? (
              <>
                <div className="zw-inf-frameslot">
                  <span className="zw-badge acc">首帧</span>
                  {firstFrameSrc ? (
                    <img src={toMediaUrl(firstFrameSrc)} alt="首帧缩略图" />
                  ) : (
                    <span className="u-fs11 u-c3">请连入第 1 张图</span>
                  )}
                </div>
                <button
                  type="button"
                  className="zw-btn sm ghost zw-inf-swap-btn"
                  title="一键对调首尾帧"
                  aria-label="对调首尾帧"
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
                  <span>对调</span>
                </button>
                <div className="zw-inf-frameslot">
                  <span className="zw-badge">尾帧</span>
                  {lastFrameSrc ? (
                    <img src={toMediaUrl(lastFrameSrc)} alt="尾帧缩略图" />
                  ) : (
                    <span className="u-fs11 u-c3">请连入第 2 张图</span>
                  )}
                </div>
              </>
            ) : effectiveVidMode === 'i2v_first' ? (
              <div className="zw-inf-frameslot">
                <span className="zw-badge acc">首帧</span>
                {firstFrameSrc ? (
                  <img src={toMediaUrl(firstFrameSrc)} alt="首帧缩略图" />
                ) : (
                  <span className="u-fs11 u-c3">从左侧连入图片作为视频首帧</span>
                )}
              </div>
            ) : (
              <div className="u-flex u-ac u-g6 u-wrap">
                <span className="zw-badge acc">主体参考图（最多 {vidCaps?.maxRefImages || 4} 张）</span>
                {orderedFrames.slice(0, vidCaps?.maxRefImages || 4).map((fp, idx) => (
                  <img
                    key={`${fp}_${idx}`}
                    src={toMediaUrl(fp)}
                    alt={`视频参考图 ${idx + 1}`}
                    style={{ width: 30, height: 30, borderRadius: 6, objectFit: 'cover', border: '1px solid var(--line)' }}
                  />
                ))}
                {orderedFrames.length === 0 && (
                  <span className="u-fs11 u-c3">连入左侧人物或场景图片卡</span>
                )}
              </div>
            )}
          </div>
        )}

        {activeKind === 'compose' ? (
          <div className="u-fs12 u-c2 u-lh15">
            {Number(activeNode.data?.upstreamVideoCount) > 0
              ? `已自动识别上游 ${activeNode.data.upstreamVideoCount} 段视频片段${Number(activeNode.data?.upstreamAudioCount) > 0 ? ` 与 ${activeNode.data.upstreamAudioCount} 段配音音轨` : ''}，点击右侧按钮即可按顺序拼接压制成完整 MP4 成片。`
              : '请将左侧已完成生成的视频卡片（及可选配音卡片）连线到此卡，再点击合成成片。'}
          </div>
        ) : activeKind === 'stage3d' ? (
          <div className="u-fs12 u-c2 u-lh15">
            {isEn
              ? 'Click "Open 3D stage fullscreen" above or click the card to draw camera paths on the 2D plan, place characters and props, then send HD first/last frames and a motion-preview MP4 back to the canvas.'
              : '点击上方「全屏打开 3D 导演台」或直接单击卡片，即可在 2D 俯视图画运镜轨迹、摆人物道具并一键回传高清首尾帧与运镜预演 MP4。'}
          </div>
        ) : (
          <textarea
            className="zw-ta"
            rows={2}
            style={{ border: 0, padding: 0, minHeight: 42, background: 'transparent' }}
            value={activeNode.data?.prompt || ''}
            placeholder={activeKind === 'audio' ? '输入需要合成配音的中文台词或旁白（可用 @ 引用角色）...' : '描述画面、编辑指令或动态创意（支持输入 @ 引用角色库，留空也可直接生成）...'}
            onChange={(e) => onPatchNodeData(activeNode.id, { prompt: e.target.value })}
          />
        )}

        <div className="u-flex u-ac u-g6 u-wrap u-mt6">
          {/* 生图节点：功能模式 + 比例 + 分辨率 + 张数 */}
          {isImageKind && imgCaps && (
            <>
              <select
                className="zw-sel xs"
                aria-label="画幅比例"
                value={effectiveImgRatio}
                onChange={(e) => {
                  const val = e.target.value;
                  onPatchNodeData(activeNode.id, val === 'match_input'
                    ? { ratio: val }
                    : { ratio: val, actualWidth: 0, actualHeight: 0 });
                }}
              >
                {IMAGE_ASPECT_RATIO_OPTIONS.filter((opt) => imgCaps.aspectRatios.includes(opt.value)).map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>

              <select
                className="zw-sel xs"
                aria-label="分辨率"
                title="按画幅比例自动换算目标输出像素"
                value={effectiveImgResolution}
                onChange={(e) => onPatchNodeData(activeNode.id, { resolution: e.target.value })}
              >
                {imgCaps.resolutions.map((resKey) => {
                  const dims = resolvePixelDimensions({
                    aspectRatio: effectiveImgRatio,
                    resolution: resKey,
                  });
                  return (
                    <option key={resKey} value={resKey}>
                      {resKey} ({dims.width}×{dims.height})
                    </option>
                  );
                })}
              </select>

              <select
                className="zw-sel xs"
                aria-label="生成张数"
                value={activeNode.data?.count || 1}
                onChange={(e) => onPatchNodeData(activeNode.id, { count: Number(e.target.value) })}
              >
                <option value={1}>1 张</option>
                <option value={2}>2 张</option>
                <option value={4}>4 张</option>
              </select>
            </>
          )}

          {/* 合成成片节点保留比例选择 */}
          {activeKind === 'compose' && (
            <select
              className="zw-sel xs"
              aria-label="成片画幅"
              value={activeNode.data?.ratio || '16:9'}
              onChange={(e) => onPatchNodeData(activeNode.id, { ratio: e.target.value })}
            >
              <option value="16:9">16:9 横屏</option>
              <option value="9:16">9:16 竖屏</option>
              <option value="1:1">1:1 方画幅</option>
            </select>
          )}

          {/* 视频与合成节点：生成前/后随时可调音频策略（外置 TTS 覆盖 / 保留原生声 / 原生声+BGM） */}
          {(isVideoKind || activeKind === 'compose') && (
            <select
              className="zw-sel xs"
              aria-label="音频模式"
              title="选择使用外置 TTS 角色配音覆盖，或保留视频模型（如 MiniMax H3）原生音轨"
              value={activeNode.data?.audioMode || 'tts_override'}
              onChange={(e) => onPatchNodeData(activeNode.id, { audioMode: e.target.value })}
            >
              <option value="tts_override">{uiIsEn ? 'TTS override' : '外置 TTS 覆盖'}</option>
              <option value="keep_native">{uiIsEn ? 'Keep native' : '保留原生声'}</option>
              <option value="mix_native_bgm">{uiIsEn ? 'Native + BGM' : '原生声 + BGM'}</option>
            </select>
          )}

          {/* 配音节点：绑定角色名自动命中项目角色音色表 */}
          {activeKind === 'audio' && (
            <input
              className="zw-inp"
              style={{ height: 26, fontSize: 'var(--fs-11)', width: 148, padding: '0 8px' }}
              value={activeNode.data?.roleName || ''}
              placeholder="角色名（自动命中音色表）"
              title="填写角色名（如：旁白 / 男主 / 女主）将自动锁定项目角色音色表中的声线与语速"
              onChange={(e) => onPatchNodeData(activeNode.id, { roleName: e.target.value })}
            />
          )}

          {/* 视频节点：出片路线 + 模型直出动态参数（模式/时长/清晰度/比例/原生伴音） */}
          {isVideoKind && (
            <>
              <select
                className="zw-sel xs"
                aria-label="出片路线"
                value={selectRouteValue}
                onChange={(e) => {
                  const val = e.target.value;
                  onPatchNodeData(activeNode.id, {
                    route: val,
                    userExplicitRoute: val === 'model',
                    errorText: '',
                  });
                }}
              >
                <option value="auto">智能自动（{videoRouteInfo?.label || '本机动态运镜'}）</option>
                <option value="motion">本机动态运镜（免视频模型）</option>
                <option value="llm">大模型动效（代码动画）</option>
                <option value="model">视频模型直出{hasConfiguredVideoSlot(appState) ? '' : '（需绑定视频模型）'}</option>
              </select>

              {isModelVideoMode && vidCaps ? (
                <>
                  <select
                    className="zw-sel xs"
                    aria-label="视频模式"
                    value={effectiveVidMode}
                    onChange={(e) => onPatchNodeData(activeNode.id, { videoMode: e.target.value })}
                  >
                    {['t2v', 'i2v_first', 'i2v_first_last', 'ref2v'].map((vk) => {
                      const supported = vidCaps.modes.includes(vk);
                      return (
                        <option key={vk} value={vk} disabled={!supported}>
                          {VIDEO_MODE_LABELS[vk] || vk}{supported ? '' : '（不支持）'}
                        </option>
                      );
                    })}
                  </select>

                  <select
                    className="zw-sel xs"
                    aria-label="视频时长"
                    value={String(effectiveVidDuration)}
                    onChange={(e) => {
                      const v = e.target.value;
                      onPatchNodeData(activeNode.id, {
                        duration: v === 'auto' ? 'auto' : Number(v),
                        durationSec: v === 'auto' ? 'auto' : Number(v),
                      });
                    }}
                  >
                    {vidCaps.durations.map((d) => (
                      <option key={String(d)} value={String(d)}>
                        {d === 'auto' ? '自动时长' : `${d}s`}
                      </option>
                    ))}
                  </select>

                  <select
                    className="zw-sel xs"
                    aria-label="视频清晰度"
                    value={effectiveVidRes}
                    onChange={(e) => onPatchNodeData(activeNode.id, { resolution: e.target.value })}
                  >
                    {vidCaps.resolutions.map((r) => (
                      <option key={r} value={r}>{r}</option>
                    ))}
                  </select>

                  <select
                    className="zw-sel xs"
                    aria-label="视频比例"
                    value={effectiveVidRatio}
                    onChange={(e) => onPatchNodeData(activeNode.id, { ratio: e.target.value })}
                  >
                    {VIDEO_ASPECT_RATIO_OPTIONS.filter((opt) => vidCaps.aspectRatios.includes(opt.value)).map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>

                  {vidCaps.supportsAudio && (
                    <button
                      type="button"
                      className={`zw-btn sm ${activeNode.data?.generateAudio ? 'acc' : 'ghost'}`}
                      aria-label="原生伴音开关"
                      aria-pressed={Boolean(activeNode.data?.generateAudio)}
                      style={{ height: 26, padding: '0 8px', fontSize: 'var(--fs-11)' }}
                      onClick={() => onPatchNodeData(activeNode.id, { generateAudio: !activeNode.data?.generateAudio })}
                    >
                      <ZwIcon name="audio-lines" size={11} />
                      <span>{activeNode.data?.generateAudio ? '原生伴音：开' : '原生伴音：关'}</span>
                    </button>
                  )}
                </>
              ) : (
                <select
                  className="zw-sel xs"
                  aria-label="画幅比例"
                  value={activeNode.data?.ratio || '16:9'}
                  onChange={(e) => onPatchNodeData(activeNode.id, { ratio: e.target.value })}
                >
                  <option value="16:9">16:9 横屏</option>
                  <option value="9:16">9:16 竖版</option>
                  <option value="1:1">1:1 方图</option>
                </select>
              )}
            </>
          )}

          {/* 模型选择器（同步写入 model + modelProviderId） */}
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
                  placeholder="输入任意模型 ID 回车确认"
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
                  应用
                </button>
                <button
                  type="button"
                  className="zw-btn sm ghost"
                  style={{ height: 26, padding: '0 8px' }}
                  onClick={() => setCustomModelMode(false)}
                >
                  取消
                </button>
              </span>
            ) : (
              <select
                className="zw-sel xs"
                aria-label="选择或自定义当前卡片模型"
                title="直接为当前卡片选择模型（同步路由对应服务商地址与密钥）"
                style={{ maxWidth: 250 }}
                value={selectedModelOptionVal}
                onChange={(e) => handleModelSelectionChange(e.target.value)}
              >
                <option value="">{defaultOptionText}</option>
                {activeModelOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
                <option value="__custom__">自定义输入模型名…</option>
              </select>
            )
          )}
          <span className="u-f1" />
          {activeKind === 'stage3d' ? (
            <button type="button" className="zw-btn sm pri" onClick={() => onEditStage3D(activeNode.id)}>
              <ZwIcon name="box" size={12} />
              <span>{isEn ? 'Open 3D stage' : '打开 3D 导演台'}</span>
            </button>
          ) : (activeNode.data?.isBusy || activeNode.data?.status === 'running') ? (
            <button
              type="button"
              className="zw-btn sm danger"
              onClick={() => (onCancelNode ? onCancelNode(activeNode.id) : activeNode.data?.onCancelNode?.(activeNode.id))}
            >
              <ZwIcon name="square" size={12} />
              <span>取消生成</span>
            </button>
          ) : isVideoKind && videoRouteInfo?.missingExplicitModel ? (
            <button type="button" className="zw-btn sm pri" onClick={() => onOpenSettings?.('model')}>
              <ZwIcon name="settings" size={12} />
              <span>前往设置绑定视频模型</span>
            </button>
          ) : (
            <button type="button" className="zw-btn sm pri" onClick={() => onRunNode?.(activeNode.id)}>
              <ZwIcon name={activeKind === 'compose' ? 'clapperboard' : 'sparkles'} size={12} />
              <span>
                {activeKind === 'compose'
                  ? (isDone ? '重新合成成片' : '合成完整成片')
                  : (isDone ? '重新生成' : '生成')}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
