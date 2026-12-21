import React, { useState, useEffect, useMemo, useRef } from 'react';
import { ACTION_OPTIONS, ROLE_PRESETS } from '../constants.js';
import { toMediaUrl } from '../utils/output-format.js';
import { ZwIcon } from './Icons.jsx';
import { ZwSelect } from './ui/index.js';
import { extractBoundInputKeysForNode } from './SopFormBuilderPanel.jsx';

function hasPlaceholderInOutput(out) {
  if (!out || typeof out !== 'object') return false;
  if (out._placeholder === true || out.isPlaceholder === true) return true;
  if (Array.isArray(out.visualFrames) && out.visualFrames.some((f) => f?._placeholder === true || f?.isPlaceholder === true)) {
    return true;
  }
  if (Array.isArray(out.shotAssets) && out.shotAssets.some((s) => s?._placeholder === true || s?.isPlaceholder === true)) {
    return true;
  }
  return false;
}

function readFailurePolicy(node) {
  const fp = node?.failurePolicy;
  if (fp && typeof fp === 'object') {
    const retryCount = Number.isFinite(Number(fp.retryCount)) ? Math.max(0, Math.min(2, Number(fp.retryCount))) : 0;
    const onFailure = fp.onFailure === 'skip' ? 'skip' : 'stop';
    return { retryCount, onFailure };
  }
  if (node?.onError === 'retry_2') return { retryCount: 2, onFailure: 'stop' };
  if (node?.onError === 'skip') return { retryCount: 0, onFailure: 'skip' };
  return { retryCount: 0, onFailure: 'stop' };
}

export default function InspectorDrawer({
  drawerState = 'open',
  node,
  nodeIndex = 0,
  sop,
  slots,
  nodeOutput,
  nodeStatus = '',
  nodeError = '',
  runRecords = [],
  isRunning,
  canDrillInfinite,
  onDrillToInfiniteCanvas,
  onChangeNode,
  onDeleteNode,
  onSaveFile,
  onRerunFromNode,
  onRetryNodeWithOptions,
  onRunSingleNode,
  onOpenSettings,
  onOpenFormBuilder,
  dirty,
  saving,
  onClose,
  language = 'zh-CN',
}) {
  const isEn = language === 'en-US';
  const [tab, setTab] = useState(nodeOutput ? 'output' : 'edit');
  const [pickedSourceId, setPickedSourceId] = useState('inputs');
  const [pickedFieldKey, setPickedFieldKey] = useState('');
  const [newOutLabel, setNewOutLabel] = useState('');
  const [copiedKey, setCopiedKey] = useState('');
  const [insertedInputKey, setInsertedInputKey] = useState('');
  const [videoConfigHint, setVideoConfigHint] = useState(false);
  const [downloadNotice, setDownloadNotice] = useState(null);
  const downloadNoticeTimerRef = useRef(null);
  const promptTextareaRef = useRef(null);

  useEffect(() => {
    setNewOutLabel('');
    setTab(nodeOutput ? 'output' : 'edit');
  }, [node?.id, Boolean(nodeOutput)]);

  const showDownloadNotice = (notice) => {
    if (downloadNoticeTimerRef.current) clearTimeout(downloadNoticeTimerRef.current);
    setDownloadNotice(notice);
    if (notice) {
      downloadNoticeTimerRef.current = setTimeout(() => setDownloadNotice(null), 4800);
    }
  };

  useEffect(() => () => {
    if (downloadNoticeTimerRef.current) clearTimeout(downloadNoticeTimerRef.current);
  }, []);

  const handleExportFile = async (filePath, suggestedName) => {
    const clean = String(filePath || '').trim();
    if (!clean || !window.zaowuAPI?.saveFileAs) {
      showDownloadNotice({ kind: 'err', text: isEn ? 'This output has no downloadable file.' : '该产物暂无本地文件可下载。' });
      return;
    }
    try {
      const res = await window.zaowuAPI.saveFileAs({
        filePath: clean,
        suggestedName: suggestedName || node?.title || 'zaowu-export',
        language: isEn ? 'en-US' : 'zh-CN',
      });
      if (res?.canceled) {
        showDownloadNotice({ kind: 'info', text: isEn ? 'Save canceled' : '已取消保存' });
        return;
      }
      if (res?.ok) {
        showDownloadNotice({
          kind: 'ok',
          text: isEn
            ? `Saved to "${res.fileName || suggestedName || 'file'}"`
            : `已保存到「${res.fileName || suggestedName || '文件'}」`,
        });
        return;
      }
      showDownloadNotice({
        kind: 'err',
        text: isEn
          ? `Download failed: ${res?.error || 'unknown error'}`
          : `下载失败：${res?.error || '未知错误'}`,
      });
    } catch (err) {
      showDownloadNotice({
        kind: 'err',
        text: isEn
          ? `Download failed: ${err?.message || 'unknown error'}`
          : `下载失败：${err?.message || '未知错误'}`,
      });
    }
  };

  const upstreamSources = useMemo(() => {
    if (!sop) return [];
    const sources = [{
      id: 'inputs',
      title: isEn ? 'Original creative brief and inputs' : '最初提交的创作参数 / 资料',
      fields: (sop.inputs || []).map((f) => ({ key: f.key, label: f.label })),
    }];
    const ancestors = new Set();
    const stack = node ? [node.id] : [];
    while (stack.length > 0) {
      const cur = stack.pop();
      (sop.edges || []).forEach((e) => {
        if (e.edgeType !== 'reject' && e.target === cur && !ancestors.has(e.source)) {
          ancestors.add(e.source);
          stack.push(e.source);
        }
      });
    }
    (sop.nodes || []).forEach((n) => {
      if (!node || !ancestors.has(n.id)) return;
      const fields = (n.outputSchema || []).map((f) => ({ key: f.key, label: f.label || f.key }));
      if (fields.length > 0) {
        sources.push({ id: n.id, title: n.title, fields });
      }
    });
    return sources;
  }, [sop, node?.id]);

  useEffect(() => {
    const src = upstreamSources.find((s) => s.id === pickedSourceId) || upstreamSources[0];
    if (src) {
      if (src.id !== pickedSourceId) setPickedSourceId(src.id);
      if (!src.fields.some((f) => f.key === pickedFieldKey)) {
        setPickedFieldKey(src.fields[0]?.key || '');
      }
    }
  }, [upstreamSources, pickedSourceId, pickedFieldKey]);

  const describeMappingSource = (rawSource) => {
    const m = /^\{\{\s*([a-zA-Z0-9_-]+)(?:\.([a-zA-Z0-9_-]+))?\s*\}\}$/.exec(String(rawSource || '').trim());
    if (!m) return String(rawSource || '');
    const [, srcId, fieldKey] = m;
    const src = upstreamSources.find((s) => s.id === srcId);
    if (!src) return fieldKey || srcId;
    if (!fieldKey) return isEn ? `All outputs from "${src.title}"` : `来自「${src.title}」的全部成果`;
    const f = src.fields.find((item) => item.key === fieldKey);
    return isEn ? `"${f ? f.label : fieldKey}" from "${src.title}"` : `来自「${src.title}」的「${f ? f.label : fieldKey}」`;
  };

  const sopInputFields = useMemo(
    () => (Array.isArray(sop?.inputs) ? sop.inputs.filter((f) => f && String(f.key || '').trim()) : []),
    [sop?.inputs],
  );
  const boundInputKeys = useMemo(() => extractBoundInputKeysForNode(node), [node]);

  if (!node) return null;

  const updateField = (field, value) => {
    onChangeNode?.({ ...node, [field]: value });
  };

  const handleActionChange = (kindVal) => {
    const chosen = ACTION_OPTIONS.find((a) => a.kind === kindVal) || ACTION_OPTIONS[0];
    onChangeNode?.({
      ...node,
      kind: chosen.kind,
      slot: chosen.slot,
      requiresReview: chosen.kind === 'review' ? true : node.requiresReview,
    });
  };

  const handleAddVisualMapping = () => {
    if (!pickedSourceId || !pickedFieldKey) return;
    const expr = `{{${pickedSourceId}.${pickedFieldKey}}}`;
    const exists = (node.inputMapping || []).some((m) => m.source === expr);
    if (exists) return;
    const taken = (node.inputMapping || []).some((m) => m.key === pickedFieldKey);
    updateField('inputMapping', [...(node.inputMapping || []), { key: taken ? `${pickedSourceId}_${pickedFieldKey}` : pickedFieldKey, source: expr }]);
  };

  const addOutputField = () => {
    const label = newOutLabel.trim();
    if (!label) return;
    const autoKey = `out_${Date.now().toString(36).slice(-4)}`;
    updateField('outputSchema', [...(node.outputSchema || []), { key: autoKey, label, type: 'string' }]);
    setNewOutLabel('');
  };

  const activeSourceObj = upstreamSources.find((s) => s.id === pickedSourceId) || upstreamSources[0];
  const outputLabelMap = new Map((node.outputSchema || []).map((f) => [f.key, f.label || f.key]));
  const currentSlotModel = node.slot && node.slot !== 'none' ? slots?.[node.slot] : '';
  const outputIsPlaceholder = hasPlaceholderInOutput(nodeOutput);
  const failurePolicy = readFailurePolicy(node);
  const isVideoModelError = node.kind === 'video'
    || /NO_VIDEO_MODEL|未配置视频模型|缺少视频模型|视频模型/i.test(String(nodeError || ''));

  const updateFailurePolicy = (patch) => {
    const nextPolicy = { ...failurePolicy, ...patch };
    const nextNode = { ...node, failurePolicy: nextPolicy };
    delete nextNode.onError;
    onChangeNode?.(nextNode);
  };

  const handleOpenVideoModelSettings = () => {
    if (typeof onOpenSettings === 'function') {
      onOpenSettings('model');
      return;
    }
    if (window.zaowuAPI?.dispatchCommand) {
      Promise.resolve(window.zaowuAPI.dispatchCommand('settings.open', { page: 'model' }, 'ui')).catch(() => {
        setVideoConfigHint(true);
      });
      return;
    }
    setVideoConfigHint(true);
  };

  const handleCopyText = (key, text) => {
    navigator.clipboard?.writeText?.(String(text || '')).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(''), 1400);
  };

  const handleInsertInputVariable = (field) => {
    const cleanKey = String(field?.key || '').trim();
    if (!cleanKey) return;
    const token = `{{inputs.${cleanKey}}}`;
    const curText = String(node.systemPrompt || '');
    const ta = promptTextareaRef.current;
    let nextPrompt = '';
    let nextCursor = 0;

    if (ta && typeof ta.selectionStart === 'number' && typeof ta.selectionEnd === 'number') {
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      nextPrompt = `${curText.slice(0, start)}${token}${curText.slice(end)}`;
      nextCursor = start + token.length;
    } else {
      const sep = curText && !/\s$/.test(curText) ? ' ' : '';
      nextPrompt = `${curText}${sep}${token}`;
      nextCursor = nextPrompt.length;
    }

    const curMappings = Array.isArray(node.inputMapping) ? node.inputMapping : [];
    const alreadyMapped = curMappings.some((m) => String(m?.source || '').trim() === token);
    let nextMappings = curMappings;
    if (!alreadyMapped) {
      const takenKey = curMappings.some((m) => m?.key === cleanKey);
      nextMappings = [...curMappings, { key: takenKey ? `inputs_${cleanKey}` : cleanKey, source: token }];
    }

    onChangeNode?.({
      ...node,
      systemPrompt: nextPrompt,
      inputMapping: nextMappings,
    });
    setInsertedInputKey(cleanKey);
    setTimeout(() => setInsertedInputKey((prev) => (prev === cleanKey ? '' : prev)), 1200);

    requestAnimationFrame(() => {
      if (promptTextareaRef.current) {
        promptTextareaRef.current.focus();
        try {
          promptTextareaRef.current.setSelectionRange(nextCursor, nextCursor);
        } catch {}
      }
    });
  };

  return (
    <aside className="zw-insp" data-state={drawerState} aria-label={isEn ? 'Step inspector' : '环节检查器'}>
      <div className="u-flex u-ac u-g8 u-p12-14">
        <div className="u-minw0 u-f1">
          <div className="u-fs11 u-c3">
            {isEn ? 'Step ' : '第 '}<span className="zw-num">{String(nodeIndex + 1).padStart(2, '0')}</span>{isEn ? ' · ' : ' 步 · '}{node.roleLabel || (isEn ? 'Step settings' : '环节设置')}
          </div>
          <b className="u-ellipsis u-fs14 u-block">
            {node.title || (isEn ? 'Untitled step' : '未命名环节')}
          </b>
        </div>
        {outputIsPlaceholder && (
          <span className="zw-badge warn" title={nodeOutput?.placeholderReason || (isEn ? 'This step produced local placeholder content. Connect a real model and rerun to replace it.' : '本环节产出包含本地占位内容，接入真实模型后可重跑替换')}>
            {isEn ? 'Placeholder' : '占位内容'}
          </span>
        )}
        {dirty && <span className="zw-badge warn">{isEn ? 'Unsaved' : '有改动'}</span>}
        <button type="button" className="zw-ib" onClick={onClose} title={isEn ? 'Collapse inspector' : '收起检查器'}>
          <ZwIcon name="x" size={16} />
        </button>
      </div>

      {/* 三页签：环节设置 / 本轮结果 / 运行记录 (X-13) */}
      <div className="zw-tabs">
        <button type="button" className={tab === 'edit' ? 'on' : ''} onClick={() => setTab('edit')}>
          {isEn ? 'Step settings' : '环节设置'}
        </button>
        <button type="button" className={tab === 'output' ? 'on' : ''} onClick={() => setTab('output')}>
          {isEn ? 'This run' : '本轮结果'}{nodeOutput ? '' : (isEn ? ' (empty)' : ' (空)')}
        </button>
        <button type="button" className={tab === 'log' ? 'on' : ''} onClick={() => setTab('log')}>
          {isEn ? 'Run history' : '运行记录'} (<span className="zw-num">{runRecords.length}</span>)
        </button>
      </div>

      <div className="u-f1 u-oy-auto u-p12-14 u-grid u-g14 u-ac-start">
        {nodeStatus === 'error' && (
          <div className="zw-err-card u-m0 u-p12">
            <div className="u-flex u-ac u-g6 u-cerr u-fw6 u-fs13">
              <ZwIcon name="triangle-alert" size={14} />
              <span>{isVideoModelError ? (isEn ? 'Video step is not ready or failed' : '视频环节未就绪或生成失败') : (isEn ? 'This step was interrupted' : '本环节执行异常中断')}</span>
            </div>
            <div className="zw-err-detail zw-mono u-m6-0">
              {nodeError || (isVideoModelError ? (isEn ? 'No video model configured (NO_VIDEO_MODEL)' : '未配置视频生成模型（NO_VIDEO_MODEL）') : (isEn ? 'The node hit a network or model error' : '节点执行遇到网络或模型异常'))}
            </div>
            {isVideoModelError ? (
              <div className="u-grid u-g8">
                <div className="u-flex u-g6 u-wrap">
                  <button
                    type="button"
                    className="zw-btn sm pri"
                    onClick={handleOpenVideoModelSettings}
                  >
                    <ZwIcon name="settings" size={12} />
                    <span>{isEn ? 'Configure video model' : '去配置视频模型'}</span>
                  </button>
                  <button
                    type="button"
                    className="zw-btn sm"
                    disabled={isRunning}
                    onClick={() => (onRetryNodeWithOptions
                      ? onRetryNodeWithOptions(node.id, { forceLocal: true, skipVideoFallback: true })
                      : onRerunFromNode?.(node.id, { singleNodeOnly: false, forceLocal: true, skipVideoFallback: true }))}
                  >
                    <ZwIcon name="image" size={12} />
                    <span>{isEn ? 'Skip video, compose from stills' : '跳过视频，改用静态图合成'}</span>
                  </button>
                </div>
                {videoConfigHint && (
                  <div className="u-fs11 u-c2 u-lh15">
                    {isEn ? 'Open Settings → Model Hub in the top right, bind a working video model (or authorize a web member session) to the video slot, then retry.' : '请点击主界面右上角「设置」→「模型中心」，为视频槽位绑定可用视频模型或授权网页会员通道后重试。'}
                  </div>
                )}
              </div>
            ) : (
              <div className="u-flex u-g6 u-wrap">
                <button
                  type="button"
                  className="zw-btn sm pri"
                  disabled={isRunning}
                  onClick={() => (onRetryNodeWithOptions ? onRetryNodeWithOptions(node.id, { forceLocal: false }) : onRerunFromNode?.(node.id, { singleNodeOnly: false }))}
                >
                  <ZwIcon name="refresh-cw" size={12} />
                  <span>{isEn ? 'Retry this step' : '原地重试此步'}</span>
                </button>
                {onRetryNodeWithOptions && (
                  <button
                    type="button"
                    className="zw-btn sm"
                    disabled={isRunning}
                    onClick={() => onRetryNodeWithOptions(node.id, { forceLocal: true })}
                  >
                    <ZwIcon name="shield-check" size={12} />
                    <span>{isEn ? 'Run with local engine' : '本地引擎保底跑通'}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {tab === 'output' && (
          !nodeOutput ? (
            <div className="u-fs12 u-c3 u-p14 u-bd-dash u-r10">
              {isEn ? 'This step has no output yet. Use "Rerun from this step" below, or start the full run.' : '本轮运行尚未产出此环节结果，可点击下方「从此步重跑」或发起主流程运行。'}
            </div>
          ) : (
            <div className="u-grid u-g12">
              {downloadNotice && (
                <div
                  className="u-flex u-ac u-g8 u-p8-10 u-r8 u-bd u-bg u-fs12"
                  role="status"
                  style={{
                    color: downloadNotice.kind === 'err'
                      ? 'var(--err)'
                      : (downloadNotice.kind === 'ok' ? 'var(--ok)' : 'var(--text-2)'),
                  }}
                >
                  <ZwIcon
                    name={downloadNotice.kind === 'err' ? 'circle-x' : (downloadNotice.kind === 'ok' ? 'circle-check' : 'info')}
                    size={13}
                  />
                  <span className="u-f1">{downloadNotice.text}</span>
                  <button type="button" className="zw-ib" onClick={() => showDownloadNotice(null)}>
                    <ZwIcon name="x" size={11} />
                  </button>
                </div>
              )}
              {outputIsPlaceholder && (
                <div className="u-flex u-ac u-g8 u-p8-10 u-r8 u-bd u-bg u-fs12">
                  <span className="zw-badge warn">{isEn ? 'Placeholder' : '占位内容'}</span>
                  <span className="u-c2 u-f1 u-lh145">
                    {nodeOutput?.placeholderReason || (isEn ? 'This step produced local placeholder output. Bind the matching model and rerun to replace it with a real result.' : '本环节包含本地占位示意产出，配置对应模型后可重新运行替换为真实生成结果。')}
                  </span>
                </div>
              )}
              {Object.entries(nodeOutput).map(([key, val]) => {
                if (key.startsWith('_') || key === 'placeholderReason') return null;
                const cnTitle = outputLabelMap.get(key)
                  || (key === 'mp4Path' ? (isEn ? 'Final film' : '合成成片')
                    : key === 'visualFrames' ? (isEn ? 'Shot visuals' : '各镜视觉画面')
                      : key === 'shotAssets' ? (isEn ? 'Shot assets' : '逐镜素材资产')
                        : key === 'vttText' ? (isEn ? 'Subtitle timeline' : '中文字幕时间轴')
                          : key === 'callSheetPath' ? (isEn ? 'Call sheet' : '拍摄通告单') : key);

                if (key === 'mp4Path' && typeof val === 'string' && val.endsWith('.mp4')) {
                  return (
                    <div key={key} className="u-grid u-g8">
                      <div className="u-fs12 u-fw5 u-c3">{isEn ? 'Final film (1080P MP4)' : '成片预览（1080P MP4）'}</div>
                      <video
                        controls
                        preload="metadata"
                        className="u-w100 u-r10 u-bg-media"
                        src={`${toMediaUrl(val)}#t=0.5`}
                      />
                      <div className="u-flex u-g6 u-wrap">
                        {window.zaowuAPI?.saveFileAs && (
                          <button
                            type="button"
                            className="zw-btn sm pri u-f1"
                            onClick={() => handleExportFile(val, node?.title || 'zaowu-final-film')}
                          >
                            <ZwIcon name="download" size={12} />
                            <span>{isEn ? 'Download Final Film' : '下载成片'}</span>
                          </button>
                        )}
                        <button type="button" className="zw-btn sm u-f1" onClick={() => window.zaowuAPI?.showInFolder?.(val)}>
                          {isEn ? 'Show in Folder' : '在文件夹中定位'}
                        </button>
                      </div>
                    </div>
                  );
                }

                if (key === 'visualFrames' && Array.isArray(val)) {
                  return (
                    <div key={key} className="u-grid u-g8">
                      <div className="u-flex u-ac u-jb">
                        <span className="u-fs12 u-fw5 u-c3">
                          {cnTitle}{isEn ? ` (${val.length})` : `（${val.length} 张）`}
                        </span>
                        {onDrillToInfiniteCanvas && (
                          <button type="button" className="zw-btn sm ghost" onClick={() => onDrillToInfiniteCanvas(node, nodeOutput)}>
                            {isEn ? `View these ${val.length} on the Infinite Canvas` : `在无限画布中查看这 ${val.length} 张`}
                          </button>
                        )}
                      </div>
                      <div className="u-grid u-cols2 u-g8">
                        {val.map((vf, idx) => {
                          const vfPath = String(vf?.path || '');
                          const isVid = vf?.mediaKind === 'video' || /\.(mp4|mov|webm|mkv)$/i.test(vfPath);
                          return (
                          <figure key={idx} className="u-m0">
                            {vf.mediaKind === 'image' ? (
                              <img
                                src={toMediaUrl(vf.path)}
                                alt={isEn ? `Shot ${vf.shotNo || idx + 1}` : `第 ${vf.shotNo || idx + 1} 镜`}
                                className="u-w100 u-r8 u-cover u-block u-surf2"
                                style={{ height: 74 }}
                              />
                            ) : (
                              <div className="u-r8 u-surf2 u-grid u-pc u-fs11 u-c3" style={{ height: 74 }}>
                                {isVid ? (isEn ? 'Video clip' : '视频片段') : (isEn ? 'No frame yet' : '暂无画面')}
                              </div>
                            )}
                            <figcaption className="u-fs11 u-c3 u-mt3 u-flex u-ac u-g4 u-wrap">
                              <span className="u-f1 u-minw0 u-ellipsis">{isEn ? 'Shot ' : '镜 '}{vf.shotNo || idx + 1} · {vf.note || vf.source}</span>
                              {(vf._placeholder === true || vf.isPlaceholder === true) && (
                                <span className="zw-badge warn">{isEn ? 'Placeholder' : '占位'}</span>
                              )}
                              {vf.path && window.zaowuAPI?.saveFileAs && (
                                <button
                                  type="button"
                                  className="zw-ib"
                                  style={{ width: 20, height: 20 }}
                                  title={isEn ? 'Download this shot file' : '下载此分镜文件'}
                                  onClick={() => handleExportFile(vf.path, `shot-${vf.shotNo || idx + 1}`)}
                                >
                                  <ZwIcon name="download" size={11} />
                                </button>
                              )}
                            </figcaption>
                          </figure>
                          );
                        })}
                      </div>
                    </div>
                  );
                }

                if (key === 'shotAssets' && Array.isArray(val)) {
                  return (
                    <div key={key} className="u-grid u-g8">
                      <div className="u-flex u-ac u-jb">
                        <span className="u-fs12 u-fw5 u-c3">
                          {cnTitle}{isEn ? ` (${val.length} shots)` : `（${val.length} 镜）`}
                        </span>
                        {onDrillToInfiniteCanvas && !Array.isArray(nodeOutput.visualFrames) && (
                          <button type="button" className="zw-btn sm ghost" onClick={() => onDrillToInfiniteCanvas(node, nodeOutput)}>
                            {isEn ? `View these ${val.length} on the Infinite Canvas` : `在无限画布中查看这 ${val.length} 张`}
                          </button>
                        )}
                      </div>
                      <div className="u-grid u-cols2 u-g8">
                        {val.map((sa, idx) => {
                          const fp = sa?.filePath || sa?.path || '';
                          const isVid = /\.(mp4|mov|webm|mkv)$/i.test(fp);
                          const isPh = Boolean(sa?._placeholder === true || sa?.isPlaceholder === true);
                          return (
                            <figure key={sa?.shotIndex ?? idx} className="u-m0">
                              {fp && !isVid ? (
                                <img
                                  src={toMediaUrl(fp)}
                                  alt={isEn ? `Shot ${(sa?.shotIndex ?? idx) + 1}` : `第 ${(sa?.shotIndex ?? idx) + 1} 镜`}
                                  className="u-w100 u-r8 u-cover u-block u-surf2"
                                  style={{ height: 74 }}
                                />
                              ) : (
                                <div className="u-r8 u-surf2 u-grid u-pc u-fs11 u-c3" style={{ height: 74 }}>
                                  {isVid ? (isEn ? 'Video clip' : '视频片段') : (isEn ? 'No frame yet' : '暂无画面')}
                                </div>
                              )}
                              <figcaption className="u-fs11 u-c3 u-mt3 u-flex u-ac u-g4 u-wrap">
                                <span>{isEn ? 'Shot ' : '镜 '}{(sa?.shotIndex ?? idx) + 1} · {sa?.status === 'approved' ? (isEn ? 'Confirmed' : '已确认') : sa?.status === 'failed' ? (isEn ? 'Failed' : '失败') : (isEn ? 'Generated' : '已生成')}</span>
                                {isPh && <span className="zw-badge warn">{isEn ? 'Placeholder' : '占位内容'}</span>}
                                {fp && window.zaowuAPI?.saveFileAs && (
                                  <button
                                    type="button"
                                    className="zw-ib"
                                    style={{ width: 20, height: 20 }}
                                    title={isEn ? 'Download this shot asset' : '下载此镜素材'}
                                    onClick={() => handleExportFile(fp, `shot-${(sa?.shotIndex ?? idx) + 1}-asset`)}
                                  >
                                    <ZwIcon name="download" size={11} />
                                  </button>
                                )}
                              </figcaption>
                            </figure>
                          );
                        })}
                      </div>
                    </div>
                  );
                }

                if (key === 'shots' && Array.isArray(val)) {
                  return (
                    <div key={key} className="u-grid u-g6">
                      <div className="u-fs12 u-fw5 u-c3">{cnTitle}{isEn ? ` (${val.length} shots)` : `（${val.length} 镜）`}</div>
                      {val.map((s, idx) => (
                        <div key={s.shotNo || idx} className="u-bd u-r8 u-p8 u-bg u-fs12">
                          <b>{isEn ? 'Shot ' : '镜 '}{s.shotNo || idx + 1} · {s.shotType || (isEn ? 'Shot' : '镜头')} ({s.durationSec || 5}s)</b>
                          {s.visualPrompt && <div className="u-c2 u-mt2">{s.visualPrompt}</div>}
                          {(s.narration || s.dialogue) && <div className="u-c3 u-mt2">“{s.narration || s.dialogue}”</div>}
                        </div>
                      ))}
                    </div>
                  );
                }

                const textVal = Array.isArray(val)
                  ? val.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n')
                  : (typeof val === 'object' && val !== null ? JSON.stringify(val, null, 2) : String(val ?? ''));

                return (
                  <div key={key} className="u-bd u-r10 u-p8-10 u-bg">
                    <div className="u-flex u-ac u-jb u-mb4">
                      <span className="u-fs12 u-fw5 u-c3">{cnTitle}</span>
                      <button type="button" className="zw-btn sm ghost" style={{ height: 22, padding: '0 6px' }} onClick={() => handleCopyText(key, textVal)}>
                        <span className={`zw-copy-ic${copiedKey === key ? ' is-copied' : ''}`}>
                          <ZwIcon name={copiedKey === key ? 'check' : 'copy'} size={11} />
                        </span>
                        <span style={copiedKey === key ? { color: 'var(--ok)' } : undefined}>{copiedKey === key ? (isEn ? 'Copied' : '已复制') : (isEn ? 'Copy' : '复制')}</span>
                      </button>
                    </div>
                    <pre className="u-m0 u-prewrap u-font-inh u-fs12 u-c2 u-lh16">
                      {textVal}
                    </pre>
                  </div>
                );
              })}
            </div>
          )
        )}

        {tab === 'log' && (
          <div className="u-grid u-g10">
            <div className="u-fs12 u-c3 u-lh16">
              {isEn ? 'Rerun from this step keeps upstream outputs, regenerates only downstream steps, and never overwrites the original records.' : '从此步重跑保留上游产物，只重新生成后续步骤，原记录不会被覆盖。'}
            </div>
            {runRecords.length === 0 ? (
              <div className="u-fs12 u-c3 u-p14 u-bd-dash u-r10">
                {isEn ? 'No linked runs yet. Each run records its inputs and outputs automatically.' : '暂无关联运行记录，启动一次工作流后将自动记录每轮输入与产出。'}
              </div>
            ) : (
              runRecords.map((rec) => (
                <div key={rec.runId} style={{ display: 'grid', gridTemplateColumns: '16px 1fr auto', gap: 8, alignItems: 'center', padding: '8px 10px', borderRadius: 8, background: 'var(--surface-2)', fontSize: 'var(--fs-12)' }}>
                  <ZwIcon
                    name={rec.status === 'completed' ? 'circle-check' : rec.status === 'failed' ? 'circle-x' : 'loader-circle'}
                    size={14}
                  />
                  <div className="u-minw0">
                    <b className="u-ellipsis u-block">
                      {rec.sopName || rec.runId}
                    </b>
                    <span className="u-c3">{rec.status}</span>
                  </div>
                  <small className="zw-mono u-c3">
                    {(rec.startedAt || '').slice(11, 16)}
                  </small>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'edit' && (
          <>
            <div>
              <label className="u-block u-fs12 u-c3 u-mb4">{isEn ? 'Step name' : '环节名称'}</label>
              <input
                type="text"
                className="zw-inp"
                value={node.title || ''}
                onChange={(e) => updateField('title', e.target.value)}
                placeholder={isEn ? 'e.g. Director review & ad calibration' : '例如：编导审核与投流校准'}
              />
            </div>

            <div>
              <label className="u-block u-fs12 u-c3 u-mb4">{isEn ? 'Custom role label' : '自定义角色分工标签'}</label>
              <input
                type="text"
                className="zw-inp"
                value={node.roleLabel || ''}
                onChange={(e) => updateField('roleLabel', e.target.value)}
                placeholder={isEn ? 'e.g. Director review / Ad data review / Visual lead' : '例如：编导审核 / 投流数据复盘 / 视觉总监'}
              />
              <div className="u-flex u-wrap u-g5 u-mt6">
                {ROLE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className={`zw-badge${node.roleLabel === preset ? ' acc' : ''}`}
                    style={{ border: 0 }}
                    onClick={() => updateField('roleLabel', preset)}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="u-block u-fs12 u-c3 u-mb4">{isEn ? 'What does this step do?' : '这一步主要做什么？'}</label>
              <ZwSelect
                ariaLabel={isEn ? 'What does this step do?' : '这一步主要做什么？'}
                value={node.kind || 'llm'}
                onValueChange={(nextVal) => handleActionChange(nextVal)}
                options={ACTION_OPTIONS.map((opt) => ({ value: opt.kind, label: opt.label }))}
              />
              {node.slot && node.slot !== 'none' && (
                <div className="u-fs12 u-c3 u-mt5">
                  {isEn ? 'Model: ' : '已配模型：'}{currentSlotModel || (isEn ? 'Built-in engine' : '自动启用内置引擎处理')}
                </div>
              )}
            </div>

            {/* 人工审核卡点、锁定产出、失败策略 (CV12 / U305) */}
            <div className="u-grid u-g10 u-pt10 u-pb8 u-bt u-bb">
              <div className="u-flex u-ac u-jb u-g10">
                <div>
                  <div className="u-fs13 u-fw5">{isEn ? 'Human review gate' : '人工审核卡点'}</div>
                  <div className="u-fs11 u-c3">{isEn ? 'Pauses here until you confirm.' : '执行到此暂停，等你确认再往下走'}</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(node.requiresReview)}
                  className={`zw-sw${node.requiresReview ? '' : ' off'}`}
                  onClick={() => updateField('requiresReview', !node.requiresReview)}
                />
              </div>

              {node.requiresReview && (
                <div>
                  <label className="u-block u-fs11 u-c3 u-mb3">{isEn ? 'Review role' : '审核岗位'}</label>
                  <input
                    type="text"
                    className="zw-inp"
                    value={node.reviewRole || node.roleLabel || (isEn ? 'Me' : '我')}
                    onChange={(e) => updateField('reviewRole', e.target.value)}
                  />
                </div>
              )}

              {['video', 'audio', 'compose'].includes(node.kind) && (
                <div className="u-flex u-ac u-jb u-g10">
                  <div>
                    <div className="u-fs13 u-fw5">{isEn ? 'Audio mode' : '音频模式'}</div>
                    <div className="u-fs11 u-c3">{isEn ? 'Override voice-over / keep native audio / mix native with BGM' : '覆盖配音 / 保留原生声 / 原生声混 BGM'}</div>
                  </div>
                  <ZwSelect
                    size="xs"
                    ariaLabel={isEn ? 'Audio mode' : '音频模式'}
                    value={node.audioMode || ''}
                    onValueChange={(nextVal) => updateField('audioMode', nextVal)}
                    options={[
                      { value: '', label: isEn ? 'Follow project' : '跟随项目' },
                      { value: 'tts_override', label: isEn ? 'External TTS override' : '外置 TTS 覆盖' },
                      { value: 'keep_native', label: isEn ? 'Keep native audio' : '保留原生声' },
                      { value: 'mix_native_bgm', label: isEn ? 'Native audio + BGM' : '原生声 + BGM' },
                    ]}
                  />
                </div>
              )}

              <div className="u-flex u-ac u-jb u-g10">
                <div>
                  <div className="u-fs13 u-fw5">{isEn ? 'Lock output' : '锁定产出'}</div>
                  <div className="u-fs11 u-c3">{isEn ? 'Reuse existing non-placeholder output on full reruns or Agent edits.' : '整条重跑或 Agent 增量修改时复用已有非占位结果'}</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(node.locked)}
                  className={`zw-sw${node.locked ? '' : ' off'}`}
                  onClick={() => updateField('locked', !node.locked)}
                />
              </div>

              <div className="u-flex u-ac u-jb u-g10">
                <span className="u-fs13">{isEn ? 'Auto-retry on failure' : '失败自动重试'}</span>
                <ZwSelect
                  size="xs"
                  ariaLabel={isEn ? 'Auto-retry on failure' : '失败自动重试'}
                  value={String(failurePolicy.retryCount)}
                  onValueChange={(nextVal) => updateFailurePolicy({ retryCount: Number(nextVal) || 0 })}
                  options={[
                    { value: '0', label: isEn ? 'No retry' : '不重试' },
                    { value: '1', label: isEn ? 'Retry once' : '自动重试 1 次' },
                    { value: '2', label: isEn ? 'Retry twice' : '自动重试 2 次' },
                  ]}
                />
              </div>

              <div className="u-flex u-ac u-jb u-g10">
                <span className="u-fs13">{isEn ? 'On failure' : '失败后策略'}</span>
                <ZwSelect
                  size="xs"
                  ariaLabel={isEn ? 'On failure' : '失败后策略'}
                  value={failurePolicy.onFailure}
                  onValueChange={(nextVal) => updateFailurePolicy({ onFailure: nextVal === 'skip' ? 'skip' : 'stop' })}
                  options={[
                    { value: 'stop', label: isEn ? 'Stop and report' : '停止并报错' },
                    { value: 'skip', label: isEn ? 'Skip and continue' : '跳过继续下一步' },
                  ]}
                />
              </div>
            </div>

            <div>
              <div className="u-flex u-ac u-jb u-mb4">
                <label className="u-fs12 u-c3">{isEn ? 'Instructions for this step' : '给这一步的具体工作要求'}</label>
                <button
                  type="button"
                  className="zw-btn sm ghost"
                  style={{ height: 22, padding: '0 6px' }}
                  onClick={() => handleCopyText('__system_prompt__', node.systemPrompt || '')}
                  title={isEn ? 'Copy this step prompt' : '复制这一步的工作提示词'}
                >
                  <span className={`zw-copy-ic${copiedKey === '__system_prompt__' ? ' is-copied' : ''}`}>
                    <ZwIcon name={copiedKey === '__system_prompt__' ? 'check' : 'copy'} size={11} />
                  </span>
                  <span style={copiedKey === '__system_prompt__' ? { color: 'var(--ok)' } : undefined}>
                    {copiedKey === '__system_prompt__' ? (isEn ? 'Copied' : '已复制') : (isEn ? 'Copy prompt' : '复制提示词')}
                  </span>
                </button>
              </div>

              {/* 表单变量一键插入胶囊区：表单项 -> 节点提示词/输入映射 */}
              <div className="zw-var-bar" aria-label={isEn ? 'Insert SOP form variables' : '插入 SOP 表单变量'}>
                <div className="u-flex u-ac u-jb u-g6 u-mb4">
                  <span className="u-fs11 u-c3">
                    {isEn ? 'Click a form field to insert it into the prompt.' : '点选表单字段一键插入提示词'}
                    {sopInputFields.length > 0 && (
                      <span className="zw-num u-ml4">
                        {isEn ? ' (' : '（本步已绑 '}{sopInputFields.filter((f) => boundInputKeys.has(f.key)).length}/{sopInputFields.length}{isEn ? ' bound)' : '）'}
                      </span>
                    )}
                  </span>
                  {onOpenFormBuilder && (
                    <button
                      type="button"
                      className="zw-var-link"
                      onClick={onOpenFormBuilder}
                    >
                      {isEn ? 'Configure form' : '配置表单'}
                    </button>
                  )}
                </div>
                {sopInputFields.length === 0 ? (
                  <div className="u-fs11 u-c3 u-lh145">
                    {isEn ? 'This SOP has no form fields yet. Open "Form settings" to add parameters.' : '当前 SOP 尚未定义表单字段，可先打开「表单配置」新增参数项。'}
                  </div>
                ) : (
                  <div className="u-flex u-wrap u-g5">
                    {sopInputFields.map((f) => {
                      const isBound = boundInputKeys.has(f.key);
                      const justInserted = insertedInputKey === f.key;
                      return (
                        <button
                          key={f.key}
                          type="button"
                          className={`zw-var-pill${isBound ? ' is-bound' : ''}${justInserted ? ' is-flash' : ''}`}
                          title={isEn ? `Insert {{inputs.${f.key}}} at the cursor (${f.label || f.key})` : `点击在光标处插入 {{inputs.${f.key}}}（${f.label || f.key}）`}
                          onClick={() => handleInsertInputVariable(f)}
                        >
                          <ZwIcon name={justInserted || isBound ? 'check' : 'plus'} size={11} />
                          <span className="zw-mono">{`{{inputs.${f.key}}}`}</span>
                          <span className="zw-var-pill-lb">{f.label || f.key}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <textarea
                ref={promptTextareaRef}
                className="zw-ta"
                rows={5}
                value={node.systemPrompt || ''}
                onChange={(e) => updateField('systemPrompt', e.target.value)}
                placeholder={isEn ? 'Write your instructions, e.g. use {{inputs.topic}} and make the first 3 seconds harder to scroll past...' : '写下你的要求，例如：围绕 {{inputs.topic}} 创作，重点把前 3 秒开场改得更抓人...'}
              />
            </div>

            <div>
              <label className="u-block u-fs12 u-c3 u-mb4">{isEn ? 'Reference earlier step outputs' : '参考前面步骤的成果'}</label>
              <div className="u-flex u-wrap u-g6 u-mb6">
                {(node.inputMapping || []).map((item, idx) => (
                  <span key={`${item.key}-${idx}`} className="zw-badge">
                    <span>{describeMappingSource(item.source)}</span>
                    <button
                      type="button"
                      className="u-b0 u-bg-none u-p0 u-iflex u-c3"
                      onClick={() => updateField('inputMapping', (node.inputMapping || []).filter((_, i) => i !== idx))}
                    >
                      <ZwIcon name="x" size={11} />
                    </button>
                  </span>
                ))}
              </div>
              {activeSourceObj && (
                <div className="u-flex u-g6">
                  <div className="u-f1 u-minw0">
                    <ZwSelect
                      size="sm"
                      ariaLabel={isEn ? 'Source step' : '来源步骤'}
                      value={pickedSourceId}
                      onValueChange={setPickedSourceId}
                      options={upstreamSources.map((s) => ({ value: s.id, label: s.title }))}
                    />
                  </div>
                  <div className="u-f1 u-minw0">
                    <ZwSelect
                      size="sm"
                      ariaLabel={isEn ? 'Source field' : '来源字段'}
                      value={pickedFieldKey}
                      onValueChange={setPickedFieldKey}
                      options={activeSourceObj.fields.map((f) => ({ value: f.key, label: f.label }))}
                    />
                  </div>
                  <button type="button" className="zw-ib" onClick={handleAddVisualMapping} title={isEn ? 'Add reference' : '加入参考'}>
                    <ZwIcon name="plus" size={14} />
                  </button>
                </div>
              )}
            </div>

            <div>
              <label className="u-block u-fs12 u-c3 u-mb4">{isEn ? 'What should this step produce?' : '希望这一步产出哪些结果？'}</label>
              <div className="u-flex u-wrap u-g6 u-mb6">
                {(node.outputSchema || []).map((item, idx) => (
                  <span key={`${item.key}-${idx}`} className="zw-badge">
                    <span>{item.label || item.key}</span>
                    <button
                      type="button"
                      className="u-b0 u-bg-none u-p0 u-iflex u-c3"
                      onClick={() => updateField('outputSchema', (node.outputSchema || []).filter((_, i) => i !== idx))}
                    >
                      <ZwIcon name="x" size={11} />
                    </button>
                  </span>
                ))}
              </div>
              <div className="u-flex u-g6">
                <input
                  type="text"
                  className="zw-inp"
                  placeholder={isEn ? 'Output field name, e.g. ad-optimized opening line' : '输入产出项名称，如：投流升级版开场白'}
                  value={newOutLabel}
                  onChange={(e) => setNewOutLabel(e.target.value)}
                />
                <button type="button" className="zw-ib" onClick={addOutputField} title={isEn ? 'Add output field' : '添加产出项'}>
                  <ZwIcon name="plus" size={14} />
                </button>
              </div>
            </div>

            {canDrillInfinite && onDrillToInfiniteCanvas && ['image', 'video', 'llm'].includes(node.kind) && (
              <div className="u-p12 u-r12 u-bds u-bg u-grid u-g8">
                <div className="u-fs12 u-fw5">{isEn ? 'Fine-tune this step on the Infinite Canvas / 3D stage' : '在 AIGC 无限画布精调本步骤画面 / 3D 机位'}</div>
                <button
                  type="button"
                  className="zw-btn sm"
                  onClick={() => onDrillToInfiniteCanvas(node, nodeOutput)}
                >
                  <ZwIcon name="zw-infinite" size={13} />
                  <span>{isEn ? 'Open in Infinite Canvas →' : '进入无限画布精调 →'}</span>
                </button>
              </div>
            )}

            <details className="u-fs12 u-c3">
              <summary className="u-ptr">{isEn ? 'Raw data structure (collapsed)' : '底层数据结构参考（折叠）'}</summary>
              <pre className="u-mt8 u-m0 u-ova u-mono u-fs11 u-bg u-bd u-r8 u-p8" style={{ maxHeight: 180 }}>
                {JSON.stringify({ id: node.id, kind: node.kind, slot: node.slot, locked: Boolean(node.locked), failurePolicy, inputMapping: node.inputMapping, outputSchema: node.outputSchema }, null, 2)}
              </pre>
            </details>
          </>
        )}
      </div>

      <div className="u-p10-12 u-bt u-flex u-g6 u-surf">
        <button
          type="button"
          className="zw-btn sm ghost danger"
          disabled={isRunning}
          title={isRunning ? (isEn ? 'Workflow running; cannot delete this step' : '工作流运行中，暂不可删除环节') : (isEn ? 'Delete this step' : '删除此环节')}
          onClick={() => {
            if (isRunning) return;
            onDeleteNode?.(node.id);
          }}
        >
          <ZwIcon name="trash" size={13} />
          <span>{isEn ? 'Delete' : '删除'}</span>
        </button>
        <span className="u-f1" />
        {(onRunSingleNode || onRerunFromNode) && (
          <button
            type="button"
            className="zw-btn sm ghost"
            onClick={() => (onRunSingleNode ? onRunSingleNode(node.id, { singleNodeOnly: true }) : onRerunFromNode?.(node.id, { singleNodeOnly: true }))}
            disabled={isRunning}
            title={isEn ? 'Keep existing upstream and downstream outputs; run only this step' : '保留上下游已有产物，仅运行这单一步骤'}
          >
            <ZwIcon name="play" size={12} />
            <span>{isEn ? 'Run this step' : '运行此步'}</span>
          </button>
        )}
        <button
          type="button"
          className="zw-btn sm"
          onClick={() => onRerunFromNode?.(node.id, { singleNodeOnly: false })}
          disabled={isRunning}
          title={isEn ? 'Keep upstream outputs and regenerate from this step' : '保留上游产物，从此步向后重新生成'}
        >
          <ZwIcon name="refresh-cw" size={12} />
          <span>{isEn ? 'Rerun from here' : '从此步重跑'}</span>
        </button>
        <button
          type="button"
          className="zw-btn sm pri"
          onClick={onSaveFile}
          disabled={!dirty || saving}
        >
          {saving ? (isEn ? 'Saving…' : '保存中…') : dirty ? (isEn ? 'Save' : '保存') : (isEn ? 'Saved' : '已保存')}
        </button>
      </div>
    </aside>
  );
}
