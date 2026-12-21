import React, { useState, useEffect, useRef } from 'react';
import { usePresence } from '../hooks/usePresence.js';
import { ZwIcon } from './Icons.jsx';
import { ZwSelect } from './ui/index.js';
import { normalizeShotsList } from '../../shared/shot-normalizer.cjs';
import {
  computeRejectImpact,
  hasReusableNonPlaceholderOutput,
} from '../../shared/reject-impact.cjs';
import { toMediaUrl } from '../utils/output-format.js';
import { useI18n } from '../hooks/useI18n.js';

function summarizePalette(pal) {
  if (!pal) return [];
  const raw = typeof pal === 'string' ? pal : JSON.stringify(pal);
  return Array.from(new Set(raw.match(/#[0-9a-fA-F]{6}\b/g) || [])).slice(0, 5);
}

export default function ReviewCard({
  pending,
  sop,
  nodeOutputs = {},
  reviewerName = '',
  language = 'zh-CN',
  onConfirm,
  onCancel,
  onInspectNode,
}) {
  const { t } = useI18n(language);
  const [draft, setDraft] = useState({});
  const [dirty, setDirty] = useState(false);
  const [rejectNote, setRejectNote] = useState('');
  const [selectedTarget, setSelectedTarget] = useState('');
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [noteError, setNoteError] = useState(false);
  const [selectedStyleIdx, setSelectedStyleIdx] = useState(0);
  const [zoomImg, setZoomImg] = useState(null);
  const [shakeSeq, setShakeSeq] = useState(0);
  const [shotDecisions, setShotDecisions] = useState({});
  const zoomPresence = usePresence(Boolean(zoomImg), 170);
  const lastZoomImgRef = useRef(null);
  if (zoomImg) lastZoomImgRef.current = zoomImg;
  const activeZoomImg = zoomImg || lastZoomImgRef.current;

  useEffect(() => {
    if (!zoomImg) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setZoomImg(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [zoomImg]);

  const rejectTargets = Array.isArray(pending?.rejectTargets) ? pending.rejectTargets : [];
  const upstreamChoices = rejectTargets.length > 0
    ? rejectTargets
    : (sop?.nodes || [])
        .slice(0, Math.max(0, (sop?.nodes || []).findIndex((n) => n.id === pending?.nodeId)))
        .filter((n) => !['compose', 'review'].includes(n.kind))
        .slice(-3)
        .map((n) => ({ targetNodeId: n.id, targetTitle: n.title, label: t('review.rejectTargetLabel') }));

  useEffect(() => {
    setDraft(pending?.output ? JSON.parse(JSON.stringify(pending.output)) : {});
    setDirty(false);
    setRejectNote('');
    setShowRejectBox(false);
    setNoteError(false);
    setSelectedTarget(upstreamChoices[0]?.targetNodeId || '');
    const opts = Array.isArray(pending?.output?.styleOptions) ? pending.output.styleOptions : [];
    const recIdx = opts.findIndex((o) => o && o.recommended);
    setSelectedStyleIdx(recIdx >= 0 ? recIdx : 0);
    const rawAssets = Array.isArray(pending?.output?.shotAssets) ? pending.output.shotAssets : [];
    const initDec = {};
    rawAssets.forEach((asset, idx) => {
      const sIdx = typeof asset?.shotIndex === 'number' ? asset.shotIndex : idx;
      initDec[sIdx] = {
        status: asset?.status === 'approved' ? 'approved' : (asset?.status === 'failed' ? 'redo' : 'generated'),
        note: '',
      };
    });
    setShotDecisions(initDec);
  }, [pending?.nodeId, pending?.output]);

  const previewTargetId = selectedTarget || upstreamChoices[0]?.targetNodeId || '';
  const rejectImpactPreview = computeRejectImpact({
    nodes: sop?.nodes || [],
    edges: sop?.edges || [],
    targetNodeId: previewTargetId,
    reviewNodeId: pending?.nodeId || '',
    canReuse: (id) => hasReusableNonPlaceholderOutput(nodeOutputs?.[id]),
  });
  const nodeTitleById = new Map((sop?.nodes || []).map((n) => [n.id, n.title || n.id]));
  const resetTitles = rejectImpactPreview.resetNodeIds.map((id) => nodeTitleById.get(id) || id);
  const reusedTitles = rejectImpactPreview.reusedNodeIds.map((id) => nodeTitleById.get(id) || id);

  if (!pending) return null;

  const nodeObj = (sop?.nodes || []).find((n) => n.id === pending.nodeId);
  const labelMap = new Map((nodeObj?.outputSchema || []).map((f) => [f.key, f.label || f.key]));

  const friendlyLabel = (k) => {
    if (labelMap.has(k)) return labelMap.get(k);
    const known = [
      'title', 'episodeTitle', 'hookLine', 'acts', 'beats', 'dialogues', 'endingLine',
      'sloganLine', 'shots', 'voScript', 'styleOptions', 'sellingPoints', 'storyline',
      'chosenStyle', 'summary',
    ];
    if (known.includes(k)) return t(`review.field.${k}`);
    return k;
  };

  const updateField = (key, rawVal, original) => {
    setDirty(true);
    if (Array.isArray(original)) {
      const nextArr = rawVal.split('\n').map((s) => s.trim()).filter(Boolean);
      setDraft((prev) => ({ ...prev, [key]: nextArr }));
    } else {
      setDraft((prev) => ({ ...prev, [key]: rawVal }));
    }
  };

  const handleSubmitSendBack = () => {
    const clean = rejectNote.trim();
    if (!clean) {
      setNoteError(true);
      setShakeSeq((n) => n + 1);
      return;
    }
    const targetId = selectedTarget || upstreamChoices[0]?.targetNodeId;
    if (!targetId) return;
    onConfirm?.({ __rejected: true, targetNodeId: targetId, reviewNote: clean });
  };

  const previewImgList = Array.isArray(pending.output?.stylePreviewImages) ? pending.output.stylePreviewImages : [];
  const styleOptions = Array.isArray(pending.output?.styleOptions) ? pending.output.styleOptions : [];
  const shotAssets = Array.isArray(pending.output?.shotAssets) ? pending.output.shotAssets : [];
  const outputHasPlaceholder = Boolean(
    pending.output?._placeholder === true
    || pending.output?.isPlaceholder === true
    || shotAssets.some((s) => s?._placeholder === true || s?.isPlaceholder === true)
    || (Array.isArray(pending.output?.visualFrames) && pending.output.visualFrames.some((f) => f?._placeholder === true || f?.isPlaceholder === true)),
  );

  const buildShotReviewData = (autoApproveRemaining = false) => {
    if (shotAssets.length === 0) return { nextShotAssets: [], approvedShotAssets: [], redoShots: [] };
    const nextShotAssets = shotAssets.map((asset, idx) => {
      const sIdx = typeof asset?.shotIndex === 'number' ? asset.shotIndex : idx;
      const dec = shotDecisions[sIdx] || { status: asset?.status || 'generated', note: '' };
      let nextStatus = dec.status;
      if (autoApproveRemaining && nextStatus !== 'redo') nextStatus = 'approved';
      return {
        ...asset,
        shotIndex: sIdx,
        status: nextStatus === 'redo' ? 'generated' : nextStatus,
      };
    });
    const approvedShotAssets = nextShotAssets.filter((a) => a.status === 'approved');
    const redoShots = shotAssets
      .map((asset, idx) => {
        const sIdx = typeof asset?.shotIndex === 'number' ? asset.shotIndex : idx;
        const dec = shotDecisions[sIdx];
        if (!dec || dec.status !== 'redo') return null;
        return {
          shotIndex: sIdx,
          shotNo: asset?.shotNo || sIdx + 1,
          note: String(dec.note || '').trim(),
          reason: String(dec.note || '').trim(),
          prompt: asset?.prompt || '',
        };
      })
      .filter(Boolean);
    return { nextShotAssets, approvedShotAssets, redoShots };
  };

  const { approvedShotAssets: curApprovedShots, redoShots: curRedoShots } = buildShotReviewData(false);

  const setShotDecision = (sIdx, patch) => {
    setDirty(true);
    setShotDecisions((prev) => ({
      ...prev,
      [sIdx]: {
        status: prev[sIdx]?.status || 'generated',
        note: prev[sIdx]?.note || '',
        ...patch,
      },
    }));
  };

  const handleConfirmShotRedo = () => {
    const { nextShotAssets, approvedShotAssets, redoShots } = buildShotReviewData(false);
    if (redoShots.length === 0) return;
    const targetId = selectedTarget || upstreamChoices[0]?.targetNodeId || pending.nodeId;
    const summaryNote = redoShots
      .map((r) => t('review.shotNoteSummary', { no: r.shotNo, note: r.note || t('review.redoDefaultNote') }))
      .join('; ');
    onConfirm?.({
      ...draft,
      __rejected: true,
      targetNodeId: targetId,
      reviewNote: summaryNote,
      shotAssets: nextShotAssets,
      approvedShotAssets,
      redoShots,
    });
  };

  const renderShotAssetsReviewer = (assets) => {
    const approvedCount = curApprovedShots.length;
    const redoCount = curRedoShots.length;
    return (
      <div key="shotAssets" className="u-grid u-g8">
        <div className="u-flex u-ac u-jb u-wrap u-g8">
          <div className="u-fs12 u-c3 zw-num">
            {t('review.shotsTitle', { total: assets.length, approved: approvedCount, redo: redoCount })}
          </div>
          <div className="u-flex u-g6">
            <button
              type="button"
              className="zw-btn sm ghost"
              onClick={() => {
                setDirty(true);
                const allOk = {};
                assets.forEach((a, idx) => {
                  const sIdx = typeof a?.shotIndex === 'number' ? a.shotIndex : idx;
                  allOk[sIdx] = { status: 'approved', note: '' };
                });
                setShotDecisions(allOk);
              }}
            >
              <ZwIcon name="check" size={12} />
              <span>{t('review.approveAll')}</span>
            </button>
          </div>
        </div>

        <div className="u-grid u-cols2 u-g10">
          {assets.map((asset, idx) => {
            const sIdx = typeof asset?.shotIndex === 'number' ? asset.shotIndex : idx;
            const shotNo = asset?.shotNo || sIdx + 1;
            const dec = shotDecisions[sIdx] || { status: asset?.status || 'generated', note: '' };
            const fp = asset?.filePath || asset?.path || '';
            const isVid = /\.(mp4|mov|webm|mkv)$/i.test(fp);
            const isPh = Boolean(asset?._placeholder === true || asset?.isPlaceholder === true);
            const badgeCls = dec.status === 'approved' ? 'ok' : dec.status === 'redo' ? 'warn' : (asset?.status === 'failed' ? 'err' : '');
            const badgeText = dec.status === 'approved'
              ? t('review.approved')
              : dec.status === 'redo'
                ? t('review.redo')
                : (asset?.status === 'failed' ? t('review.failed') : t('review.pending'));

            return (
              <div key={sIdx} className="u-bd u-r10 u-p8 u-bg u-grid u-g6">
                <div className="u-rel u-r8 u-ovh u-surf2" style={{ height: 112 }}>
                  {fp ? (
                    isVid ? (
                      <video controls muted preload="metadata" src={`${toMediaUrl(fp)}#t=0.5`} className="u-w100 u-h100 u-cover u-block u-bg-media" />
                    ) : (
                      <img
                        src={toMediaUrl(fp)}
                        alt={t('review.shotAlt', { no: shotNo })}
                        className="u-w100 u-h100 u-cover u-block u-ptr"
                        onClick={() => setZoomImg({ path: fp, label: t('review.shotLabel', { no: shotNo }) })}
                      />
                    )
                  ) : (
                    <div className="u-h100 u-grid u-pc u-fs11 u-c3">{t('review.noPreview')}</div>
                  )}
                </div>

                <div className="u-flex u-ac u-g6 u-wrap">
                  <b className="u-fs12 zw-num">{t('review.shotLabel', { no: String(shotNo).padStart(2, '0') })}</b>
                  <span className={`zw-badge ${badgeCls}`}>{badgeText}</span>
                  {isPh && <span className="zw-badge warn">{t('review.placeholderBadge')}</span>}
                </div>

                {asset?.prompt && (
                  <div className="u-fs11 u-c3 u-ellipsis" title={asset.prompt}>
                    {asset.prompt}
                  </div>
                )}

                <div className="u-flex u-g6">
                  <button
                    type="button"
                    className={`zw-btn sm ${dec.status === 'approved' ? 'pri' : 'ghost'} u-f1 u-jc`}
                    onClick={() => setShotDecision(sIdx, { status: 'approved', note: '' })}
                  >
                    <ZwIcon name="check" size={12} />
                    <span>{t('review.approveShot')}</span>
                  </button>
                  <button
                    type="button"
                    className={`zw-btn sm ${dec.status === 'redo' ? 'danger' : 'ghost'} u-f1 u-jc`}
                    onClick={() => setShotDecision(sIdx, { status: dec.status === 'redo' ? 'generated' : 'redo' })}
                  >
                    <ZwIcon name="rotate-ccw" size={12} />
                    <span>{t('review.redoShot')}</span>
                  </button>
                </div>

                {dec.status === 'redo' && (
                  <input
                    type="text"
                    className="zw-inp u-fs12"
                    value={dec.note || ''}
                    placeholder={t('review.shotNotePlaceholder')}
                    onChange={(e) => setShotDecision(sIdx, { status: 'redo', note: e.target.value })}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const handleConfirmWithStyle = (opt, idx) => {
    if (!opt) {
      onConfirm?.(draft);
      return;
    }
    const label = opt.name || t('review.planDefault', { id: opt.id || String.fromCharCode(65 + idx) });
    const matchedPreview = opt.previewPath || previewImgList[idx]?.path || '';
    onConfirm?.({
      ...draft,
      chosenStyle: label,
      chosenStyleOption: opt,
      chosenStylePath: matchedPreview,
    });
  };

  const renderStyleOptionsPicker = (opts) => {
    const chosenOpt = opts[selectedStyleIdx] || opts[0];
    return (
      <div key="styleOptions">
        <label className="u-block u-fs12 u-c3 u-mb8">
          {t('review.stylePickerTitle', { count: opts.length })}
        </label>
        <div className="zw-rv-styles">
          {opts.map((opt, idx) => {
            const isSel = idx === selectedStyleIdx;
            const optId = opt?.id || String.fromCharCode(65 + idx);
            const name = opt?.name || t('review.planDefault', { id: optId });
            const summary = opt?.summary || opt?.motion || (Array.isArray(opt?.whyFit) ? opt.whyFit[0] : '') || t('review.styleFallback');
            const previewPath = opt?.previewPath || previewImgList[idx]?.path || '';
            const swatches = summarizePalette(opt?.palette);
            return (
              <div
                key={optId + idx}
                className={`zw-rv-style-card${isSel ? ' on' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => {
                  setSelectedStyleIdx(idx);
                  setDirty(true);
                  setDraft((prev) => ({
                    ...prev,
                    chosenStyle: name,
                    chosenStyleOption: opt,
                    chosenStylePath: previewPath,
                  }));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSelectedStyleIdx(idx);
                  }
                }}
              >
                <div className="zw-rv-style-thumb">
                  {previewPath ? (
                    <img src={toMediaUrl(previewPath)} alt={name} />
                  ) : (
                    <div className="zw-rv-style-fallback" style={{ background: swatches[0] || 'var(--media-backdrop)', color: 'var(--text-inverse)' }}>
                      <b>{name}</b>
                      <span>{swatches.join(' · ') || t('review.stylePalette')}</span>
                    </div>
                  )}
                  {opt?.recommended && <span className="zw-rv-rec">{t('review.recommended')}</span>}
                  {previewPath && (
                    <button
                      type="button"
                      className="zw-rv-zoom"
                      title={t('review.zoom')}
                      onClick={(e) => {
                        e.stopPropagation();
                        setZoomImg({ path: previewPath, label: name });
                      }}
                    >
                      <ZwIcon name="maximize-2" size={12} />
                    </button>
                  )}
                </div>
                <div className="zw-rv-style-body">
                  <div className="zw-rv-style-head">
                    <b>{name}</b>
                    <div className="zw-rv-swatches">
                      {swatches.map((hex) => <i key={hex} style={{ background: hex }} title={hex} />)}
                    </div>
                  </div>
                  <p>{summary}</p>
                  <button
                    type="button"
                    className={`zw-btn sm ${isSel ? 'pri' : 'ghost'} u-w100 u-jc`}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleConfirmWithStyle(opt, idx);
                    }}
                  >
                    <ZwIcon name="check" size={13} />
                    <span>{t('review.chooseStyle', { name: name.slice(0, 12) })}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
        {chosenOpt && (
          <div className="u-mt8 u-fs12 u-c2">
            {t('review.currentChoice')}<b>{chosenOpt.name || t('review.planDefault', { id: chosenOpt.id || selectedStyleIdx + 1 })}</b>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="zw-rv zw-msg-enter">
      <div className="zw-rv-h">
        <span className="lk">
          <ZwIcon name="clipboard-check" size={15} />
        </span>
        <div className="u-minw0">
          <div className="u-flex u-ac u-g6 u-wrap">
            <b>{t('review.title', { title: pending.nodeTitle })}</b>
            {outputHasPlaceholder && (
              <span className="zw-badge warn" title={pending.output?.placeholderReason || t('review.placeholderReason')}>
                {t('review.placeholder')}
              </span>
            )}
          </div>
          <div className="u-fs12 u-c3">
            {styleOptions.length > 0
              ? t('review.subtitleStyle')
              : shotAssets.length > 0
                ? t('review.subtitleShots')
                : t('review.subtitleDefault')}
          </div>
        </div>
        <span className="u-f1" />
        {onInspectNode && (
          <button
            type="button"
            className="zw-btn sm ghost"
            onClick={() => onInspectNode(pending.nodeId)}
          >
            <ZwIcon name="zw-expert" size={13} />
            <span>{t('review.inspect')}</span>
          </button>
        )}
      </div>

      <div className="zw-rv-b">
        {Object.entries(pending.output || {}).map(([key, orig]) => {
          if (
            key.startsWith('_')
            || key === 'placeholderReason'
            || key === 'approvedShotAssets'
            || key === 'redoShots'
            || key === 'stylePreviewImages'
            || key === 'chosenStyleOption'
            || key === 'chosenStylePath'
          ) {
            return null;
          }
          if (key === 'shotAssets' && Array.isArray(orig) && orig.length > 0) {
            return renderShotAssetsReviewer(orig);
          }
          if (key === 'styleOptions' && Array.isArray(orig) && orig.length > 0) {
            return renderStyleOptionsPicker(orig);
          }

          const cur = draft[key] !== undefined ? draft[key] : orig;
          const title = friendlyLabel(key);
          const isComplexArr = Array.isArray(orig) && orig.some((x) => typeof x === 'object' && x !== null);

          if (isComplexArr) {
            if (key === 'shots') {
              const list = Array.isArray(cur) ? cur : [];
              const normList = normalizeShotsList(list, draft.voScript || '');
              return (
                <div key={key}>
                  <label className="u-block u-fs12 u-c3 u-mb6">
                    {t('review.shotsFieldLabel', { title, count: list.length })}
                  </label>
                  <div className="zw-rv-shots">
                    {list.map((rawShot, idx) => {
                      const norm = normList[idx];
                      return (
                        <div key={norm.shotNo || idx} className="zw-rv-shot">
                          <b>
                            {t('review.shotLabel', { no: String(norm.shotNo || idx + 1).padStart(2, '0') })}
                            <em style={{ float: 'right', fontStyle: 'normal', opacity: 0.72 }}>{norm.durationSec}s</em>
                          </b>
                          <input
                            type="text"
                            className="zw-inp"
                            style={{ padding: '4px 6px', fontSize: 'var(--fs-12)', marginTop: 4 }}
                            value={norm.narration}
                            placeholder={t('review.shotNarrationPlaceholder')}
                            onChange={(e) => {
                              const nextVal = e.target.value;
                              setDirty(true);
                              const next = [...list];
                              next[idx] = {
                                ...rawShot,
                                narration: nextVal,
                                ...(Object.prototype.hasOwnProperty.call(rawShot || {}, '口播文案') ? { '口播文案': nextVal } : {}),
                              };
                              const allOwn = next.every((s) => s?.narration || s?.['口播文案']);
                              setDraft((prev) => ({
                                ...prev,
                                [key]: next,
                                ...(allOwn ? { voScript: next.map((s) => s.narration || s['口播文案']).join('\n') } : {}),
                              }));
                            }}
                          />
                          {norm.visualPrompt && (
                            <div className="u-ellipsis u-fs11 u-c3 u-mt4" title={norm.visualPrompt}>
                              {t('review.visual', { prompt: norm.visualPrompt })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            }
            return (
              <div key={key}>
                <label className="u-block u-fs12 u-c3 u-mb5">
                  {t('review.arrayFieldLabel', { title, count: orig.length })}
                </label>
                <textarea
                  className="zw-ta"
                  rows={4}
                  value={JSON.stringify(cur, null, 2)}
                  onChange={(e) => {
                    try {
                      const parsed = JSON.parse(e.target.value);
                      setDirty(true);
                      setDraft((prev) => ({ ...prev, [key]: parsed }));
                    } catch {}
                  }}
                />
              </div>
            );
          }

          const displayText = Array.isArray(cur) ? cur.join('\n') : String(cur ?? '');
          const isShortSingle = !Array.isArray(orig) && displayText.length <= 42 && ['title', 'episodeTitle', 'hookLine', 'endingLine', 'sloganLine', 'chosenStyle'].includes(key);

          return (
            <div key={key}>
              <label className="u-block u-fs12 u-c3 u-mb5">
                {Array.isArray(orig)
                  ? t('review.arrayFieldEachLine', { title, count: orig.length })
                  : title}
              </label>
              {isShortSingle ? (
                <input
                  type="text"
                  className="zw-inp"
                  value={displayText}
                  onChange={(e) => updateField(key, e.target.value, orig)}
                />
              ) : (
                <textarea
                  className="zw-ta"
                  rows={Array.isArray(orig) ? Math.min(5, Math.max(2, orig.length)) : 3}
                  value={displayText}
                  onChange={(e) => updateField(key, e.target.value, orig)}
                />
              )}
            </div>
          );
        })}
      </div>

      {pending.notice && (
        <div className="u-p0-14-10">
          <span className="zw-badge warn">{pending.notice}</span>
        </div>
      )}

      {showRejectBox && upstreamChoices.length > 0 && (
        <div style={{ padding: '0 14px 12px', display: 'grid', gap: 8 }}>
          <div>
            <label className="u-block u-fs12 u-c3 u-mb5">
              {t('review.rejectLabel')}
            </label>
            <textarea
              className={`zw-ta${noteError ? ' bad' : ''}`}
              style={{ minHeight: 52 }}
              value={rejectNote}
              placeholder={t('review.rejectPlaceholder')}
              onChange={(e) => {
                setRejectNote(e.target.value);
                if (e.target.value.trim()) setNoteError(false);
              }}
            />
            {noteError && (
              <div key={`err-${shakeSeq}`} className="u-fs12 u-cerr u-mt4 zw-shake">
                {t('review.rejectRequired')}
              </div>
            )}
          </div>
          <div className="u-flex u-ac u-g8">
            <span className="u-fs12 u-c3">{t('review.jumpBack')}</span>
            <div style={{ minWidth: 160 }}>
              <ZwSelect
                size="sm"
                ariaLabel={t('review.jumpBack')}
                value={selectedTarget}
                onValueChange={setSelectedTarget}
                options={upstreamChoices.map((tChoice) => ({
                  value: tChoice.targetNodeId,
                  label: tChoice.targetTitle,
                }))}
              />
            </div>
            <span className="u-f1" />
            <button type="button" className="zw-btn sm ghost" onClick={() => setShowRejectBox(false)}>
              {t('review.cancel')}
            </button>
            <button type="button" className="zw-btn sm" onClick={handleSubmitSendBack}>
              <ZwIcon name="corner-up-left" size={13} />
              <span>{t('review.sendBack')}</span>
            </button>
          </div>
          {rejectImpactPreview.ok ? (
            <div className="u-grid u-cols2 u-g8">
              <div style={{ border: '1px solid var(--line)', borderRadius: 8, padding: '8px 10px', background: 'var(--surface-2)' }}>
                <div className="u-fs12 u-cwarn" style={{ marginBottom: 4 }}>
                  {t('review.willRerun', { count: resetTitles.length })}
                </div>
                <div className="u-fs12 u-c2">{resetTitles.join(', ') || '—'}</div>
              </div>
              <div style={{ border: '1px solid var(--line)', borderRadius: 8, padding: '8px 10px', background: 'var(--surface-2)' }}>
                <div className="u-fs12 u-c3" style={{ marginBottom: 4 }}>
                  {t('review.willReuse', { count: reusedTitles.length })}
                </div>
                <div className="u-fs12 u-c2">{reusedTitles.join(', ') || t('review.noReuse')}</div>
              </div>
            </div>
          ) : previewTargetId ? (
            <div className="u-fs12 u-cerr">{rejectImpactPreview.error || t('review.impactError')}</div>
          ) : null}
        </div>
      )}

      <div className="zw-rv-f">
        <span className="who">
          {dirty ? (
            <span className="u-cwarn">{t('review.edited')}</span>
          ) : (
            <>
              <span className="zw-avatar u-w20 u-h20 u-fs11">
                {String(reviewerName || t('review.defaultReviewer')).slice(0, 1)}
              </span>
              <span>{t('review.reviewer', { name: reviewerName || t('review.defaultReviewer') })}</span>
            </>
          )}
        </span>
        <button type="button" className="zw-btn sm ghost danger" onClick={onCancel}>
          {t('review.abort')}
        </button>
        {upstreamChoices.length > 0 && (
          <>
            <button
              type="button"
              className="zw-btn sm ghost"
              title={t('review.rejectUpstreamTitle')}
              onClick={() => {
                setSelectedTarget(upstreamChoices[0].targetNodeId);
                setShowRejectBox(true);
              }}
            >
              <ZwIcon name="rotate-ccw" size={13} />
              <span>{t('review.rejectUpstream')}</span>
            </button>
            <button
              type="button"
              className="zw-btn sm"
              onClick={() => setShowRejectBox((v) => !v)}
            >
              <ZwIcon name="corner-up-left" size={13} />
              <span>{t('review.rejectRequest')}</span>
            </button>
          </>
        )}
        {curRedoShots.length > 0 ? (
          <button
            type="button"
            className="zw-btn sm pri"
            onClick={handleConfirmShotRedo}
          >
            <ZwIcon name="rotate-ccw" size={13} />
            <span>{t('review.redoSelected', { redo: curRedoShots.length, approved: curApprovedShots.length })}</span>
          </button>
        ) : (
          <button
            type="button"
            className="zw-btn sm pri"
            onClick={() => {
              if (styleOptions.length > 0) {
                handleConfirmWithStyle(styleOptions[selectedStyleIdx] || styleOptions[0], selectedStyleIdx);
              } else if (shotAssets.length > 0) {
                const { nextShotAssets, approvedShotAssets, redoShots } = buildShotReviewData(true);
                onConfirm?.({
                  ...draft,
                  shotAssets: nextShotAssets,
                  approvedShotAssets,
                  redoShots,
                });
              } else {
                onConfirm?.(draft);
              }
            }}
          >
            <ZwIcon name="check" size={13} />
            <span>{styleOptions.length > 0 ? t('review.confirmStyle') : t('review.confirm')}</span>
          </button>
        )}
      </div>

      {zoomPresence.mounted && activeZoomImg && (
        <div className="zw-ov" data-state={zoomPresence.state} onClick={() => setZoomImg(null)}>
          <div className="zw-big" data-state={zoomPresence.state} style={{ maxWidth: 'min(1080px, 92vw)', height: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <div className="zw-big-h">
              <ZwIcon name="image" size={16} />
              <b>{activeZoomImg.label}</b>
              <span className="sp" />
              <button type="button" className="zw-ib" onClick={() => setZoomImg(null)}>
                <ZwIcon name="x" size={16} />
              </button>
            </div>
            <div className="zw-big-b u-p14 u-tc">
              <img src={toMediaUrl(activeZoomImg.path)} alt={activeZoomImg.label} style={{ maxWidth: '100%', maxHeight: '76vh', borderRadius: 12 }} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
