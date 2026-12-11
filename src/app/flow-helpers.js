export const FONT_SCALE_MAP = {
  compact: '0.92',
  standard: '1',
  comfortable: '1.08',
  large: '1.16',
};

export function emptyRunState() {
  return {
    status: 'idle',
    runId: '',
    projectOutDir: '',
    nodeStates: {},
    nodeOutputs: {},
    nodeErrors: {},
    failedNodeId: '',
    reviewPending: null,
    error: '',
    unreadCompleted: false,
  };
}

/**
 * U305: 启动前估算工作流模型调用次数（只统计调用量与配音字数，不显示金额）
 */
export function estimateWorkflowCalls(sop, inputs = {}, options = {}) {
  const allNodes = Array.isArray(sop?.nodes) ? sop.nodes : [];
  if (allNodes.length === 0) {
    return {
      llmCalls: 0,
      imageCalls: 0,
      videoCalls: 0,
      ttsChars: 0,
      estimatedShots: 0,
      needsConfirm: false,
      summaryText: '预计调用：本地处理（不消耗模型调用）',
      confirmMessage: '',
    };
  }

  let nodes = allNodes;
  if (options?.startFromNodeId) {
    if (options.singleNodeOnly) {
      nodes = allNodes.filter((n) => n.id === options.startFromNodeId);
    } else {
      const resetSet = new Set([options.startFromNodeId]);
      const edges = Array.isArray(sop?.edges) ? sop.edges : [];
      if (edges.length > 0) {
        let changed = true;
        while (changed) {
          changed = false;
          for (const e of edges) {
            if (e && e.edgeType !== 'reject' && resetSet.has(e.source) && !resetSet.has(e.target)) {
              resetSet.add(e.target);
              changed = true;
            }
          }
        }
        nodes = allNodes.filter((n) => resetSet.has(n.id));
      } else {
        const idx = allNodes.findIndex((n) => n.id === options.startFromNodeId);
        if (idx >= 0) nodes = allNodes.slice(idx);
      }
    }
  }

  const safeInputs = inputs && typeof inputs === 'object' ? inputs : {};
  const parsePositiveInt = (val) => {
    const m = String(val ?? '').match(/\d+/);
    if (!m) return 0;
    const n = Number(m[0]);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };

  let estimatedShots = parsePositiveInt(
    safeInputs.shotCount ?? safeInputs.shotsCount ?? safeInputs.sceneCount ?? safeInputs.shots,
  );
  if (!estimatedShots) {
    const dur = parsePositiveInt(safeInputs.durationSec ?? safeInputs.duration ?? safeInputs.videoDuration);
    if (dur > 0) {
      estimatedShots = Math.max(3, Math.min(24, Math.round(dur / 4.5)));
    } else {
      estimatedShots = 6;
    }
  }

  const variantCount = Math.max(1, parsePositiveInt(safeInputs.variantCount ?? safeInputs.variants) || 1);
  const rawScriptText = String(
    safeInputs.script || safeInputs.voScript || safeInputs.narration || safeInputs.parsedLines || safeInputs.copy || '',
  ).trim();

  let llmCalls = 0;
  let imageCalls = 0;
  let videoCalls = 0;
  let ttsChars = 0;

  for (const n of nodes) {
    if (!n) continue;
    const kind = String(n.kind || '').toLowerCase();
    const slot = String(n.slot || '').toLowerCase();
    const titleAndId = `${n.id || ''} ${n.title || ''}`;

    if (kind === 'llm' || slot === 'llm') {
      llmCalls += 1;
    }
    if (kind === 'image' || slot === 'image') {
      const explicitBatch = parsePositiveInt(n.batchSize ?? n.imageCount);
      if (explicitBatch > 0) {
        imageCalls += explicitBatch;
      } else if (/定妆|角色|场景|风格|样张|封面|海报|首图|参考/.test(titleAndId) && !/逐镜|分镜画面|每镜|镜头画面/.test(titleAndId)) {
        imageCalls += 3;
      } else {
        imageCalls += estimatedShots;
      }
    }
    if (kind === 'video' || slot === 'video') {
      const explicitClips = parsePositiveInt(n.clipCount ?? n.videoCount);
      if (explicitClips > 0) {
        videoCalls += explicitClips;
      } else if (/逐镜|分镜|镜头|shot/i.test(titleAndId)) {
        videoCalls += estimatedShots;
      } else {
        videoCalls += 1;
      }
    }
    if (kind === 'tts' || slot === 'tts') {
      const chars = rawScriptText.length > 20 ? rawScriptText.length : estimatedShots * 28;
      ttsChars += chars;
    }
  }

  if (variantCount > 1 && nodes.some((n) => /变体|多版本|variant/i.test(`${n?.id || ''} ${n?.title || ''}`))) {
    llmCalls += Math.max(0, variantCount - 1);
  }

  const parts = [];
  if (llmCalls > 0) parts.push(`文本 ${llmCalls} 次`);
  if (imageCalls > 0) parts.push(`图片 ${imageCalls} 张`);
  if (videoCalls > 0) parts.push(`视频 ${videoCalls} 段`);
  if (ttsChars > 0) parts.push(`配音约 ${ttsChars} 字`);

  const summaryText = parts.length > 0
    ? `预计调用：${parts.join(' · ')}`
    : '预计调用：本地处理（不消耗模型调用）';

  const needsConfirm = videoCalls > 0 || imageCalls > 10;
  const reasons = [];
  if (videoCalls > 0) reasons.push(`将生成约 ${videoCalls} 段视频`);
  if (imageCalls > 10) reasons.push(`将生成约 ${imageCalls} 张图片（超过 10 张）`);
  const confirmMessage = needsConfirm
    ? `本次工作流${reasons.join('，且')}。\n${summaryText}\n\n确认立即启动运行吗？`
    : '';

  return {
    llmCalls,
    imageCalls,
    videoCalls,
    ttsChars,
    estimatedShots,
    needsConfirm,
    summaryText,
    confirmMessage,
  };
}

export const EMPTY_AGENT_STATE = {
  turnSid: '',
  assisting: false,
  startedAt: 0,
  agentPhase: null,
  elapsedSec: 0,
  liveThinking: '',
  liveText: '',
  liveTools: [],
  livePlan: null,
  pendingPerm: null,
  waitTelemetry: null,
  lastCanvasFocus: null,
  attachments: [],
  queuedMessages: [],
};

export function computeAutoLayoutPositions(sop) {
  const nodes = sop?.nodes || [];
  const edges = sop?.edges || [];
  if (nodes.length === 0) return {};

  const inDegree = new Map();
  const children = new Map();
  nodes.forEach((n) => {
    inDegree.set(n.id, 0);
    children.set(n.id, []);
  });
  edges.forEach((e) => {
    if (e.edgeType === 'reject') return;
    if (inDegree.has(e.target) && children.has(e.source) && e.source !== e.target) {
      inDegree.set(e.target, inDegree.get(e.target) + 1);
      children.get(e.source).push(e.target);
    }
  });

  const levelMap = new Map();
  const queue = [];
  nodes.forEach((n) => {
    if (inDegree.get(n.id) === 0) {
      levelMap.set(n.id, 0);
      queue.push(n.id);
    }
  });

  let idx = 0;
  while (idx < queue.length) {
    const cur = queue[idx++];
    const curLvl = levelMap.get(cur) || 0;
    for (const nextId of children.get(cur) || []) {
      const nextLvl = Math.max(levelMap.get(nextId) ?? 0, curLvl + 1);
      levelMap.set(nextId, nextLvl);
      inDegree.set(nextId, inDegree.get(nextId) - 1);
      if (inDegree.get(nextId) <= 0 && !queue.includes(nextId)) {
        queue.push(nextId);
      }
    }
  }

  let maxLvl = 0;
  nodes.forEach((n) => {
    if (!levelMap.has(n.id)) levelMap.set(n.id, maxLvl);
    maxLvl = Math.max(maxLvl, levelMap.get(n.id));
  });

  const layers = new Map();
  nodes.forEach((n) => {
    const lvl = levelMap.get(n.id) || 0;
    if (!layers.has(lvl)) layers.set(lvl, []);
    layers.get(lvl).push(n);
  });

  const posMap = {};
  const colWidth = 340;
  const rowHeight = 190;
  const startX = 72;
  const startY = 84;
  Array.from(layers.keys()).sort((a, b) => a - b).forEach((lvl) => {
    const list = layers.get(lvl).sort((a, b) => (a.position?.y || 0) - (b.position?.y || 0));
    const offsetY = list.length === 1 ? 70 : 0;
    list.forEach((n, rowIdx) => {
      posMap[n.id] = {
        x: Math.round(startX + lvl * colWidth),
        y: Math.round(startY + offsetY + rowIdx * rowHeight),
      };
    });
  });
  return posMap;
}

export function buildDefaultInputs(sop) {
  const init = {};
  (sop?.inputs || []).forEach((f) => {
    // 下拉字段没写默认值时取第一个选项：界面上显示的就是第一项，提交的值必须和显示的一致
    const firstOption = f.type === 'select' && Array.isArray(f.options) ? f.options[0] : undefined;
    const hasDefault = f.defaultValue !== undefined && f.defaultValue !== null && f.defaultValue !== '';
    init[f.key] = hasDefault ? f.defaultValue : (firstOption ?? '');
  });
  return init;
}

export function extractNodeCardPreview(out) {
  if (!out || typeof out !== 'object') return { thumb: '', caption: '' };
  const thumb = out.visualFrames?.[0]?.path || out.selectedFrame?.path || out.imagePath || '';
  const durRounded = Math.round(Number(out.totalDurationSec) || 0);
  const titleText = String(out.title || out.episodeTitle || '').trim();
  const shotsLen = Array.isArray(out.shots) ? out.shots.length : 0;
  const imgLen = Array.isArray(out.visualFrames) && out.visualFrames.length > 0
    ? out.visualFrames.length
    : (Array.isArray(out.imagePaths) ? out.imagePaths.length : 0);
  const vidLen = Array.isArray(out.videoClips) && out.videoClips.length > 0
    ? out.videoClips.length
    : (Array.isArray(out.videoPaths) ? out.videoPaths.length : 0);
  const voiceLen = Array.isArray(out.voiceTracks) ? out.voiceTracks.length : 0;

  const en = /^en/i.test(String(typeof document !== 'undefined' ? document.documentElement.lang : ''));
  let caption = '';
  if (out.mp4Path) {
    caption = en
      ? (durRounded > 0 ? `Film ready · ${durRounded}s` : 'Film MP4 ready')
      : (durRounded > 0 ? `成片 ${durRounded}s 已就绪` : '成片 MP4 已就绪');
  } else if (vidLen > 0) {
    const vidDur = Array.isArray(out.videoClips)
      ? Math.round(out.videoClips.reduce((acc, c) => acc + (Number(c?.durationSec) || 0), 0))
      : durRounded;
    caption = en
      ? `${vidLen} video clip(s)${vidDur > 0 ? ` · ${vidDur}s` : ''}`
      : `已生成 ${vidLen} 段视频${vidDur > 0 ? ` · ${vidDur}s` : ''}`;
  } else if (imgLen > 0) {
    caption = en ? `${imgLen} frame(s) generated` : `已生成 ${imgLen} 张画面`;
  } else if (voiceLen > 0) {
    const ttsDur = out.voiceTracks.reduce((acc, t) => acc + (Number(t?.durationSec) || 0), 0);
    caption = en
      ? `${voiceLen} voice track(s)${ttsDur > 0 ? ` · ${ttsDur.toFixed(1)}s` : ''}`
      : `配音 ${voiceLen} 条${ttsDur > 0 ? ` · ${ttsDur.toFixed(1)}s` : ''}`;
  } else if (titleText && shotsLen > 0) {
    caption = en ? `${titleText} · ${shotsLen} shots` : `${titleText} · ${shotsLen} 镜分镜`;
  } else if (shotsLen > 0) {
    caption = en ? `${shotsLen} storyboard shots` : `已输出 ${shotsLen} 镜分镜`;
  } else if (titleText) {
    caption = en ? `Title: ${titleText}` : `片名：${titleText}`;
  } else if (Array.isArray(out.stylePreviewImages) && out.stylePreviewImages.length > 0) {
    caption = en ? `${out.stylePreviewImages.length} style option(s)` : `已生成 ${out.stylePreviewImages.length} 套风格方案`;
  } else if (Array.isArray(out.styles) && out.styles.length > 0) {
    caption = en ? `${out.styles.length} visual style(s) drafted` : `已拟定 ${out.styles.length} 套视觉风格`;
  } else if (out.chosenStyle) {
    caption = en ? `Style: ${out.chosenStyle}` : `已选定风格：${out.chosenStyle}`;
  } else if (Number(out.recordCount) > 0) {
    caption = en ? `${out.recordCount} record(s) read` : `已读取 ${out.recordCount} 条记录`;
  } else {
    caption = out.summary || out.endingLine || out.rawSummary || '';
  }
  return { thumb, caption: caption ? String(caption).replace(/\s+/g, ' ').trim().slice(0, 68) : '' };
}

export function toFlowNodes(sop, slots, runState, onQuickRerun = null) {
  if (!sop) return [];
  const isWorkflowRunning = runState?.status === 'running' || runState?.status === 'waiting_review';
  return (sop.nodes || []).map((n) => {
    const out = runState?.nodeOutputs?.[n.id];
    const prev = extractNodeCardPreview(out);
    return {
      id: n.id,
      type: 'sopNode',
      position: n.position || { x: 100, y: 100 },
      data: {
        ...n,
        boundModel: n.slot && n.slot !== 'none' ? slots?.[n.slot] || '' : '',
        runStatus: runState?.nodeStates?.[n.id] || '',
        hasOutput: Boolean(out),
        previewThumb: prev.thumb,
        previewCaption: prev.caption,
        isWorkflowRunning,
        onQuickRerun,
      },
    };
  });
}

export function toFlowEdges(sop, runState = null) {
  if (!sop) return [];
  const nodeStates = runState?.nodeStates && typeof runState.nodeStates === 'object' ? runState.nodeStates : {};
  const activeReject = runState?.activeReject || runState?.lastReject || null;
  return (sop.edges || []).map((e) => {
    const isReject = e.edgeType === 'reject';
    const srcState = nodeStates[e.source] || '';
    const tgtState = nodeStates[e.target] || '';
    if (isReject) {
      const isRejectTriggered = Boolean(
        (activeReject && activeReject.fromNodeId === e.source && activeReject.targetNodeId === e.target)
        || (runState?.rejectedEdgeId && runState.rejectedEdgeId === e.id)
        || (tgtState === 'running' && (srcState === 'waiting_review' || srcState === 'rejected')),
      );
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        label: e.label || '打回重做线',
        type: 'smoothstep',
        className: 'zw-edge-reject',
        animated: isRejectTriggered,
        pathOptions: { borderRadius: 16, offset: 24 },
        style: {
          stroke: 'var(--rf-edge-reject)',
          strokeWidth: isRejectTriggered ? 2.75 : 2,
          strokeDasharray: '6 4',
        },
        labelStyle: {
          fill: 'var(--rf-edge-reject)',
          fontSize: 11,
          fontWeight: isRejectTriggered ? 700 : 500,
        },
        labelBgStyle: { fill: 'var(--rf-label-bg)', fillOpacity: 0.94 },
      };
    }

    const isActiveForward = tgtState === 'running';
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      label: e.label || '',
      type: 'smoothstep',
      className: isActiveForward ? 'zw-edge-flow' : undefined,
      animated: isActiveForward,
      pathOptions: { borderRadius: 16, offset: 24 },
      style: isActiveForward
        ? { stroke: 'var(--accent)', strokeWidth: 2.5 }
        : { stroke: 'var(--rf-edge)', strokeWidth: 1.75 },
      labelStyle: {
        fill: isActiveForward ? 'var(--accent)' : 'var(--text-2)',
        fontSize: 11,
        fontWeight: isActiveForward ? 600 : 500,
      },
      labelBgStyle: { fill: 'var(--rf-label-bg)', fillOpacity: 0.92 },
    };
  });
}
