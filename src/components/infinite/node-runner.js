import {
  normalizeNodeKind,
  getDefaultSlotModel,
  getDefaultSlotProviderId,
  hasConfiguredImageSlot,
  resolveEffectiveVideoRoute,
} from './CardNode.jsx';
import {
  resolveImageModelCapabilities,
  resolveVideoModelCapabilities,
} from '../../../shared/media-capabilities.cjs';

function resolveProviderObj(appState, providerId = '') {
  const providersMap = appState?.providers;
  if (!providersMap || typeof providersMap !== 'object') return appState?.provider || {};
  if (providerId && !Array.isArray(providersMap) && providersMap[providerId]) {
    return providersMap[providerId];
  }
  return appState?.provider || {};
}

export async function executeInfiniteCanvasNode({
  nodeId,
  nodes,
  boardId,
  appState,
  characterBank,
  cancelledIdsRef,
  nextRunToken,
  isRunActive,
  collectUpstream,
  patchNodeData,
  appendSideCards,
  forceLocal = false,
  archiveLocal = false,
}) {
  const target = nodes.find((n) => n.id === nodeId);
  if (!target || typeof window === 'undefined' || !window.zaowuAPI?.runInfiniteNode) return;
  const kind = normalizeNodeKind(target.type);
  const up = collectUpstream(nodeId);
  const runToken = typeof nextRunToken === 'function'
    ? nextRunToken(boardId, nodeId)
    : `${boardId}::${nodeId}::${Date.now()}`;
  const canCommit = () => (typeof isRunActive === 'function'
    ? isRunActive(boardId, nodeId, runToken)
    : !cancelledIdsRef?.current?.has?.(nodeId));
  cancelledIdsRef?.current?.delete?.(nodeId);

  const promptText = String(target.data?.prompt || '');
  const matchedChars = (Array.isArray(characterBank) ? characterBank : [])
    .filter((ch) => ch && ch.name && promptText.includes(`@${ch.name}`));
  const refChars = matchedChars.map((ch) => ch.prompt || ch.name).filter(Boolean);
  const refCharImages = matchedChars
    .flatMap((ch) => [
      ch.path,
      ch.referenceImage,
      ch.imagePath,
      ch.avatarPath,
      ...(Array.isArray(ch.referenceImages) ? ch.referenceImages : []),
    ])
    .map((item) => (typeof item === 'string' ? item.trim() : String(item?.path || '').trim()))
    .filter(Boolean);

  const combinedPrompt = [target.data?.prompt, ...refChars, ...up.notes].filter(Boolean).join('；');
  const count = (kind === 'image' || kind === 'character') ? Math.max(1, Number(target.data?.count) || 1) : 1;
  const nodeModel = String(target.data?.model || '').trim();
  const nodeProviderId = String(target.data?.modelProviderId || '').trim();
  const slotModel = getDefaultSlotModel(kind, appState);
  const effectiveProviderId = nodeModel
    ? (nodeProviderId || getDefaultSlotProviderId(kind, appState))
    : getDefaultSlotProviderId(kind, appState);
  const effectiveProviderObj = resolveProviderObj(appState, effectiveProviderId);
  const activeModelId = nodeModel || slotModel || '';
  const activeModelLabel = activeModelId || '内置预演引擎';

  const nodeOwnRefImages = Array.isArray(target.data?.refImages)
    ? target.data.refImages.map((item) => (typeof item === 'string' ? item : item?.path)).filter(Boolean)
    : [];
  const allRefImages = Array.from(new Set([
    ...refCharImages,
    ...(up.imagePaths || []),
    ...(up.stage3d?.snapshotPath ? [up.stage3d.snapshotPath] : []),
    ...nodeOwnRefImages,
  ].filter(Boolean)));

  const swappedFrames = Boolean(target.data?.swapFrames);
  const baseFrames = swappedFrames && allRefImages.length >= 2
    ? [allRefImages[1], allRefImages[0], ...allRefImages.slice(2)]
    : allRefImages;
  const firstFramePath = target.data?.firstFramePath || baseFrames[0] || '';
  const lastFramePath = target.data?.lastFramePath || baseFrames[1] || '';
  const sourceImagePath = firstFramePath || up.imagePaths[0] || up.stage3d?.snapshotPath || '';

  const videoRouteInfo = kind === 'video'
    ? resolveEffectiveVideoRoute({
        nodeData: target.data,
        hasUpstreamVisual: Boolean(sourceImagePath),
        appState,
      })
    : null;

  if (kind === 'video' && !forceLocal && videoRouteInfo?.missingExplicitModel) {
    patchNodeData(nodeId, {
      isBusy: false,
      busyText: '',
      status: 'error',
      errorText: '当前已选「视频模型直出」，尚未绑定外部视频模型。可前往设置绑定，或切回免配置动态预演。',
    });
    return;
  }

  let busyText = forceLocal
    ? '正在生成高清中文分镜构图预演图…'
    : `正在调用 ${activeModelLabel} 生成…`;
  if (kind === 'image' || kind === 'character') {
    if (!forceLocal && !nodeModel && !hasConfiguredImageSlot(appState)) {
      busyText = '正在生成高清中文分镜构图预演图…';
    }
  } else if (kind === 'video' && (forceLocal || videoRouteInfo)) {
    if (forceLocal || videoRouteInfo.route === 'motion') {
      busyText = '正在渲染本机动态运镜 MP4…';
    } else if (videoRouteInfo.route === 'llm') {
      busyText = '正在渲染大模型代码动效 MP4…';
    }
  } else if (kind === 'compose') {
    busyText = '正在拼接音视频合成完整 MP4 成片…';
  }

  patchNodeData(nodeId, {
    isBusy: true,
    status: 'running',
    errorText: '',
    _placeholder: false,
    placeholderReason: '',
    busyText,
    busyPercent: null,
    busyStage: 'submitted',
  });

  try {
    if (kind === 'image' || kind === 'character') {
      const imgCaps = resolveImageModelCapabilities(activeModelId, effectiveProviderObj);
      const rawMode = String(target.data?.mode || '').trim();
      const autoRefMode = (allRefImages.length > 0 && imgCaps.maxRefImages > 0)
        ? (imgCaps.modes.includes('i2i_ref')
          ? 'i2i_ref'
          : (imgCaps.defaultRefMode && imgCaps.defaultRefMode !== 't2i' ? imgCaps.defaultRefMode : 'image_edit'))
        : 't2i';
      const effectiveMode = (rawMode === 'inpaint_outpaint' && allRefImages.length > 0)
        ? rawMode
        : autoRefMode;
      const rawRes = String(target.data?.resolution || '').trim();
      const effectiveResolution = imgCaps.resolutions.includes(rawRes)
        ? rawRes
        : (imgCaps.defaultResolution || imgCaps.resolutions[0] || '1K');

      const res = await window.zaowuAPI.runInfiniteNode({
        boardId,
        nodeId,
        runToken,
        nodeType: kind,
        prompt: combinedPrompt || target.data?.title || '温暖电影胶片感写实视觉画面',
        refImagePaths: effectiveMode === 't2i' ? [] : allRefImages,
        stage3d: up.stage3d,
        count,
        aspectRatio: target.data?.ratio || '16:9',
        resolution: effectiveResolution,
        mode: effectiveMode,
        model: nodeModel,
        modelProviderId: nodeProviderId,
        forceLocal: Boolean(forceLocal),
      });
      if (!canCommit()) return;
      if (res?.pendingRemote === true || res?.status === 'remote_pending') {
        patchNodeData(nodeId, {
          isBusy: false,
          busyText: '',
          busyPercent: null,
          busyStage: '',
          status: 'remote_pending',
          errorText: '',
          remoteTask: res?.remoteTask || target.data?.remoteTask || null,
        });
        return;
      }
      const variants = res?.variants || [];
      if (count > 1 && variants.length > 1) {
        // I-14：一卡一结果，在右侧并排新建 N 张卡，原卡保持不变
        patchNodeData(nodeId, { isBusy: false, status: 'prompted', busyText: '', busyPercent: null, busyStage: '', remoteTask: null });
        appendSideCards(
          target,
          variants.map((v, idx) => {
            const isPh = Boolean(v?._placeholder === true || v?.isPlaceholder === true || res?._placeholder === true);
            const vw = Number(v?.actualWidth || res?.actualWidth || 0);
            const vh = Number(v?.actualHeight || res?.actualHeight || 0);
            const vRatio = (target.data?.ratio === 'match_input' && v?.ratio)
              ? v.ratio
              : (target.data?.ratio || '16:9');
            return {
              type: kind,
              edgeLabel: `方案 ${idx + 1}`,
              data: {
                title: `${target.data?.title || '图片'} · ${v.label || `方案${idx + 1}`}`,
                ratio: vRatio,
                ...(vw > 0 && vh > 0 ? { actualWidth: vw, actualHeight: vh } : {}),
                resolution: effectiveResolution,
                mode: effectiveMode,
                prompt: combinedPrompt,
                model: nodeModel,
                modelProviderId: nodeProviderId,
                imagePath: v.path,
                badgeText: isPh ? '高清分镜预演' : (nodeModel || slotModel || '生图完成'),
                _placeholder: isPh,
                placeholderReason: v?.placeholderReason || res?.placeholderReason || '',
                status: 'done',
              },
            };
          }),
        );
      } else {
        const firstVar = variants[0] || {};
        const isPh = Boolean(firstVar._placeholder === true || firstVar.isPlaceholder === true || res?._placeholder === true);
        const aw = Number(firstVar.actualWidth || res?.actualWidth || 0);
        const ah = Number(firstVar.actualHeight || res?.actualHeight || 0);
        const nextRatio = (target.data?.ratio === 'match_input' && (firstVar.ratio || res?.inferredRatio))
          ? (firstVar.ratio || res.inferredRatio)
          : target.data?.ratio;
        patchNodeData(nodeId, {
          isBusy: false,
          busyText: '',
          busyPercent: null,
          busyStage: '',
          status: 'done',
          remoteTask: null,
          imagePath: firstVar.path || '',
          variants,
          selectedVariantIndex: 0,
          ...(nextRatio ? { ratio: nextRatio } : {}),
          ...(aw > 0 && ah > 0 ? { actualWidth: aw, actualHeight: ah } : {}),
          _placeholder: isPh,
          placeholderReason: firstVar.placeholderReason || res?.placeholderReason || '',
          badgeText: isPh ? '高清分镜预演' : (nodeModel || slotModel || firstVar.note || ''),
        });
      }
      return;
    }

    if (kind === 'video') {
      const route = forceLocal ? 'motion' : (videoRouteInfo ? videoRouteInfo.route : 'motion');
      const vidCaps = resolveVideoModelCapabilities(activeModelId, effectiveProviderObj);
      const rawVidMode = String(target.data?.videoMode || target.data?.mode || '').trim();
      const autoVidMode = baseFrames.length >= 2 && vidCaps.modes.includes('i2v_first_last')
        ? 'i2v_first_last'
        : (baseFrames.length >= 1 && vidCaps.modes.includes('i2v_first') ? 'i2v_first' : 't2v');
      const effectiveVidMode = vidCaps.modes.includes(rawVidMode) ? rawVidMode : autoVidMode;
      const rawDur = target.data?.duration !== undefined && target.data?.duration !== ''
        ? target.data.duration
        : (target.data?.durationSec !== undefined ? target.data.durationSec : vidCaps.defaultDuration);
      const rawVidRes = String(target.data?.resolution || '').trim();
      const effectiveVidRes = vidCaps.resolutions.includes(rawVidRes)
        ? rawVidRes
        : (vidCaps.defaultResolution || vidCaps.resolutions[0] || '720p');

      const res = await window.zaowuAPI.runInfiniteNode({
        boardId,
        nodeId,
        runToken,
        nodeType: 'video',
        route,
        videoMode: effectiveVidMode,
        prompt: combinedPrompt || target.data?.title || '温暖电影纪实动态镜头',
        sourceImagePath,
        firstFramePath: effectiveVidMode === 't2v' ? '' : firstFramePath,
        lastFramePath: effectiveVidMode === 'i2v_first_last' ? lastFramePath : '',
        refImagePaths: effectiveVidMode === 'ref2v' ? baseFrames.slice(0, vidCaps.maxRefImages || 4) : baseFrames,
        cameraMove: target.data?.cameraMove || up.stage3d?.cameraMove || '缓慢前推（Dolly In）',
        shotSize: target.data?.shotSize || '',
        scenePrompt: target.data?.scenePrompt || '',
        moodPrompt: target.data?.moodPrompt || '',
        actionBeats: target.data?.actionBeats || '',
        audioPrompt: target.data?.audioPrompt || '',
        fps: target.data?.fps,
        seed: target.data?.seed,
        negativePrompt: target.data?.negativePrompt || '',
        customParams: target.data?.customParams || null,
        durationSec: rawDur,
        duration: rawDur,
        aspectRatio: target.data?.ratio || '16:9',
        resolution: effectiveVidRes,
        generateAudio: vidCaps.supportsAudio ? Boolean(target.data?.generateAudio) : undefined,
        model: nodeModel,
        modelProviderId: nodeProviderId,
        forceLocal: Boolean(forceLocal),
      });
      if (!canCommit()) return;
      if (res?.pendingRemote === true || res?.status === 'remote_pending') {
        patchNodeData(nodeId, {
          isBusy: false,
          busyText: '',
          busyPercent: null,
          busyStage: '',
          status: 'remote_pending',
          errorText: '',
          remoteTask: res?.remoteTask || target.data?.remoteTask || null,
        });
        return;
      }
      const routeBadge = route === 'motion'
        ? '本机动态运镜'
        : route === 'llm'
          ? '大模型动效'
          : (res.badgeText || nodeModel || slotModel || '视频模型直出');
      patchNodeData(nodeId, {
        isBusy: false,
        busyText: '',
        busyPercent: null,
        busyStage: '',
        status: 'done',
        remoteTask: null,
        videoPath: res.videoPath,
        durationSec: res.durationSec,
        _placeholder: Boolean(res?._placeholder === true || res?.isPlaceholder === true),
        placeholderReason: res?.placeholderReason || '',
        badgeText: routeBadge,
      });
      return;
    }

    if (kind === 'text') {
      const textPrompt = String(target.data?.prompt || '').trim()
        || (up.notes.length > 0 ? '' : (target.data?.title || '温暖治愈的生活光影短片分镜脚本'));
      const res = await window.zaowuAPI.runInfiniteNode({
        boardId,
        nodeId,
        runToken,
        nodeType: 'text',
        prompt: textPrompt,
        refTexts: up.notes,
        model: nodeModel,
        modelProviderId: nodeProviderId,
      });
      if (!canCommit()) return;
      patchNodeData(nodeId, {
        isBusy: false,
        busyText: '',
        status: 'done',
        textResult: res.text,
        _placeholder: Boolean(res?._placeholder === true || res?.isPlaceholder === true),
        placeholderReason: res?.placeholderReason || '',
      });
      return;
    }

    if (kind === 'audio') {
      const voiceText = String(target.data?.prompt || '').trim()
        || up.notes.join('；').slice(0, 220)
        || '愿每一个平凡的日子，都有温暖的光照进心里。';
      const res = await window.zaowuAPI.runInfiniteNode({
        boardId,
        nodeId,
        runToken,
        nodeType: 'audio',
        text: voiceText,
        voice: target.data?.voice || '',
        roleName: target.data?.roleName || target.data?.speaker || target.data?.title || '',
        model: nodeModel,
        modelProviderId: nodeProviderId,
      });
      if (!canCommit()) return;
      patchNodeData(nodeId, {
        isBusy: false,
        busyText: '',
        status: 'done',
        audioPath: res.audioPath,
        durationSec: res.durationSec,
        engineUsed: res.engineUsed,
        _placeholder: Boolean(res?._placeholder === true || res?.isPlaceholder === true),
        placeholderReason: res?.placeholderReason || '',
      });
      return;
    }

    if (kind === 'compose') {
      if (archiveLocal || up.videoPaths.length === 0) {
        const res = await window.zaowuAPI.archiveInfiniteLocalFilm({ boardId, nodeId });
        if (!canCommit()) return;
        if (res?.canceled) {
          patchNodeData(nodeId, { isBusy: false, status: target.data?.status || 'prompted', busyText: '', busyPercent: null, busyStage: '' });
          return;
        }
        if (!res?.ok) throw new Error(res?.error || '已有成片归档失败，请重试已有文件。');
        const savedNode = res.board?.nodes?.find((node) => node.id === nodeId);
        if (!savedNode?.data?.localFilm) throw new Error('归档未返回已保存的文件记录，请重试已有文件。');
        patchNodeData(nodeId, savedNode.data);
        return;
      }
      const res = await window.zaowuAPI.runInfiniteNode({
        boardId,
        nodeId,
        runToken,
        nodeType: 'compose',
        videoPaths: up.videoPaths,
        audioPaths: up.audioPaths,
        audioMode: target.data?.audioMode || up.audioMode || '',
        aspectRatio: target.data?.ratio || '',
      });
      if (!canCommit()) return;
      patchNodeData(nodeId, {
        isBusy: false,
        busyText: '',
        status: 'done',
        videoPath: res.videoPath,
        badgeText: `成片合成 · ${res.clipCount || up.videoPaths.length || 1} 段拼接`,
        _placeholder: Boolean(res?._placeholder === true || res?.isPlaceholder === true),
        placeholderReason: res?.placeholderReason || '',
      });
    }
  } catch (err) {
    if (!canCommit()) return;
    let cleanErr = String(err?.message || '生成失败')
      .replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, '')
      .trim();
    const abortedLike = /取消|abort(?:ed)?/i.test(cleanErr);
    if (/<!doctype\s+html|<html[\s>]/i.test(cleanErr)) {
      const codeM = /\b(408|413|502|503|504)\b/.exec(cleanErr);
      const st = codeM ? Number(codeM[1]) : 504;
      cleanErr = st === 504
        ? '上游网关响应超时（HTTP 504），模型服务暂未在时限内返回，请稍后重试或切换其他生图模型'
        : `上游网关异常（HTTP ${st}），请稍后重试或切换模型渠道`;
    }
    patchNodeData(nodeId, {
      isBusy: false,
      busyText: '',
      busyPercent: null,
      busyStage: '',
      status: abortedLike ? 'prompted' : 'error',
      errorText: abortedLike ? '' : (cleanErr || '生成失败'),
      ...(abortedLike ? { remoteTask: null } : {}),
    });
  }
}
