import React, { useState, useEffect, useMemo } from 'react';
import { ZwIcon } from './Icons.jsx';
import { toMediaUrl } from '../utils/output-format.js';
import { useI18n } from '../hooks/useI18n.js';
import {
  buildSanitizedDiagnosticsReport,
  copyDiagnosticsText,
  openFeedbackIssue,
} from '../utils/diagnostics.js';
import {
  classifyDirectorError,
  formatAskResolvedSummary,
  formatProductionPlanCompactSummary,
} from '../../shared/director-ui-helpers.cjs';

export { classifyDirectorError, formatAskResolvedSummary };

// 按 interactionId 暂存未提交草稿（有界 LRU，上限 24 条防长期使用内存常驻泄漏）
const MAX_DRAFT_CACHE = 24;
const askDraftCache = new Map();
const planDraftCache = new Map();

function setBoundedDraft(cache, key, value) {
  if (!key) return;
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > MAX_DRAFT_CACHE) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
}

export function clearInteractionDraft(interactionId) {
  if (!interactionId) return;
  askDraftCache.delete(interactionId);
  planDraftCache.delete(interactionId);
}

function normalizeQuestion(rawQ, index) {
  const q = rawQ && typeof rawQ === 'object' ? rawQ : { question: String(rawQ || '') };
  const id = String(q.id || q.key || `q_${index + 1}`);
  const rawOpts = Array.isArray(q.options) ? q.options : [];
  const options = rawOpts.map((rawOpt, optIdx) => {
    if (typeof rawOpt === 'string') {
      return {
        id: `${id}_opt_${optIdx}`,
        value: rawOpt,
        label: rawOpt,
        description: '',
        recommended: false,
      };
    }
    const opt = rawOpt && typeof rawOpt === 'object' ? rawOpt : {};
    const label = String(opt.label || opt.title || opt.name || opt.value || `选项 ${optIdx + 1}`);
    const optId = String(opt.id || `${id}_opt_${optIdx}`);
    return {
      id: optId,
      value: label,
      label,
      description: String(opt.description || opt.desc || ''),
      recommended: Boolean(opt.recommended || opt.isRecommended),
    };
  });
  return {
    id,
    question: String(q.question || q.title || q.label || `问题 ${index + 1}`),
    multiSelect: Boolean(q.multiSelect || q.multiple || q.type === 'multi'),
    allowCustomText: q.allowCustomText !== false,
    otherPlaceholder: String(q.otherPlaceholder || q.notePlaceholder || '').trim(),
    options,
  };
}

function isImeComposingEvent(e) {
  return Boolean(e?.nativeEvent?.isComposing || e?.keyCode === 229);
}

function buildInitialSelections(questions) {
  const map = {};
  for (const q of questions) {
    const recIds = q.options.filter((o) => o.recommended).map((o) => o.id);
    if (recIds.length > 0) {
      map[q.id] = q.multiSelect ? recIds : [recIds[0]];
    } else {
      map[q.id] = [];
    }
  }
  return map;
}

export function DirectorAskChoicesCard({
  card,
  onSubmit,
  disabled = false,
}) {
  const questions = useMemo(() => {
    const list = Array.isArray(card?.questions) ? card.questions : [];
    return list.map((q, idx) => normalizeQuestion(q, idx));
  }, [card?.questions]);

  const interactionId = card?.interactionId || '';
  const cachedDraft = interactionId ? askDraftCache.get(interactionId) : null;
  const questionSig = useMemo(
    () => questions.map((q) => `${q.id}:${q.options.map((o) => o.id).join(',')}`).join('|'),
    [questions],
  );

  const [selections, setSelections] = useState(
    () => (cachedDraft?.selections ? cachedDraft.selections : buildInitialSelections(questions)),
  );
  const [questionNotes, setQuestionNotes] = useState(() => (cachedDraft?.questionNotes ? cachedDraft.questionNotes : {}));
  const [customText, setCustomText] = useState(() => cachedDraft?.customText || '');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [detailExpanded, setDetailExpanded] = useState(false);
  const [focusedRow, setFocusedRow] = useState({ qIdx: 0, oIdx: -1 });

  useEffect(() => {
    const draft = interactionId ? askDraftCache.get(interactionId) : null;
    setSelections(draft?.selections ? draft.selections : buildInitialSelections(questions));
    setQuestionNotes(draft?.questionNotes ? draft.questionNotes : {});
    setCustomText(draft?.customText || '');
    setSubmitting(false);
    setSubmitError('');
    setDetailExpanded(false);
    setFocusedRow({ qIdx: 0, oIdx: -1 });
  }, [interactionId, questionSig]);

  useEffect(() => {
    if ((card?.status || 'pending') !== 'pending') {
      setDetailExpanded(false);
    }
  }, [card?.status]);

  useEffect(() => {
    if (!interactionId || (card?.status || 'pending') !== 'pending') return;
    setBoundedDraft(askDraftCache, interactionId, { selections, questionNotes, customText });
  }, [interactionId, card?.status, selections, questionNotes, customText]);

  const hasAnySelection = useMemo(
    () => questions.some((q) => {
      const selOk = Array.isArray(selections[q.id]) && selections[q.id].length > 0;
      const noteOk = String(questionNotes[q.id] || '').trim().length > 0;
      return selOk || noteOk;
    }),
    [questions, selections, questionNotes],
  );

  if (!card) return null;

  const status = card.status || 'pending';
  const isPending = status === 'pending';
  const allowCustom = card.allowCustomText !== false || questions.some((q) => q.allowCustomText);

  const toggleOption = (q, optId) => {
    if (!isPending || disabled || submitting) return;
    setSelections((prev) => {
      const cur = Array.isArray(prev[q.id]) ? prev[q.id] : [];
      if (q.multiSelect) {
        const exists = cur.includes(optId);
        return {
          ...prev,
          [q.id]: exists ? cur.filter((v) => v !== optId) : [...cur, optId],
        };
      }
      return {
        ...prev,
        [q.id]: cur.includes(optId) ? [] : [optId],
      };
    });
  };

  const submitWithSelections = async (
    overrideSelections = selections,
    overrideNotes = questionNotes,
    overrideNote = customText,
  ) => {
    if (!isPending || disabled || submitting || !onSubmit) return;
    setSubmitting(true);
    setSubmitError('');
    try {
      const answers = {};
      const cleanedQuestionNotes = {};
      const answerLines = [];
      for (const q of questions) {
        const chosenIds = Array.isArray(overrideSelections[q.id]) ? overrideSelections[q.id] : [];
        const chosenLabels = chosenIds.map((oid) => {
          const hit = q.options.find((o) => o.id === oid);
          return hit ? hit.label : oid;
        });
        const qNote = String(overrideNotes?.[q.id] || '').trim();
        if (qNote) cleanedQuestionNotes[q.id] = qNote;
        if (q.multiSelect) {
          answers[q.id] = chosenLabels;
        } else {
          answers[q.id] = chosenLabels[0] || '';
        }
        if (chosenLabels.length > 0 && qNote) {
          answerLines.push(`${q.question}：${chosenLabels.join('、')}（补充：${qNote}）`);
        } else if (chosenLabels.length > 0) {
          answerLines.push(`${q.question}：${chosenLabels.join('、')}`);
        } else if (qNote) {
          answerLines.push(`${q.question}：${qNote}`);
        }
      }
      const trimmedNote = String(overrideNote || '').trim();
      if (trimmedNote) {
        answerLines.push(`补充说明：${trimmedNote}`);
      }
      // 先等待提交结果，成功后再清草稿，失败则保留草稿供重试
      const res = await onSubmit({
        answers,
        questionNotes: cleanedQuestionNotes,
        customText: trimmedNote,
        freeText: trimmedNote,
        summaryText: answerLines.join('；'),
      });
      if (res && res.ok === false) {
        setSubmitError(res.error || '提交失败，草稿已保留，请重试。');
        return;
      }
      clearInteractionDraft(interactionId);
    } catch (err) {
      setSubmitError(String(err?.message || '提交失败，草稿已保留，请重试。'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (!isPending || disabled || submitting || !onSubmit) return;
    setSubmitting(true);
    setSubmitError('');
    try {
      const res = await onSubmit({
        cancelled: true,
        summaryText: '已取消本次确认',
      });
      if (res && res.ok === false) {
        setSubmitError(res.error || '取消失败，请重试。');
        return;
      }
      clearInteractionDraft(interactionId);
    } catch (err) {
      setSubmitError(String(err?.message || '取消失败，请重试。'));
    } finally {
      setSubmitting(false);
    }
  };

  const canSubmit = isPending && !disabled && !submitting && (hasAnySelection || customText.trim().length > 0);

  const handleConfirm = async () => {
    if (!canSubmit) return;
    await submitWithSelections(selections, questionNotes, customText);
  };

  const handleSingleClickOrKey = async (q, opt) => {
    if (!isPending || disabled || submitting) return;
    if (q.multiSelect) {
      toggleOption(q, opt.id);
      return;
    }
    const nextSel = { ...selections, [q.id]: [opt.id] };
    setSelections(nextSel);
    const curQNote = String(questionNotes[q.id] || '').trim();
    // 单题单选无任何补充文字时点击/回车直接秒选提交
    if (questions.length === 1 && !customText.trim() && !curQNote && onSubmit) {
      await submitWithSelections(nextSel, questionNotes, '');
    }
  };

  const isCancelled = status === 'cancelled' || status === 'canceled' || status === 'aborted' || Boolean(card.response?.cancelled);
  const resolvedSummary = card.submittedSummary
    || formatAskResolvedSummary(card, card.response)
    || card.submittedText
    || (status === 'aborted' ? '已中止' : (isCancelled ? '已取消确认' : '已提交'));

  if (!isPending) {
    const savedQNotes = (card.response?.questionNotes && typeof card.response.questionNotes === 'object')
      ? card.response.questionNotes
      : (card.response?.otherTexts && typeof card.response.otherTexts === 'object' ? card.response.otherTexts : {});
    return (
      <div
        className="zw-ask-inline is-resolved is-compact"
        role="region"
        aria-label="导演澄清问答卡"
        data-interaction-id={interactionId}
        data-interaction-kind="ask_user_choices"
        data-interaction-status={status}
      >
        <div className="zw-guide-compact">
          <span className={`zw-guide-compact-ic${isCancelled ? ' is-aborted' : ' is-ok'}`}>
            <ZwIcon name={isCancelled ? 'circle-x' : 'check'} size={12} />
          </span>
          <span className="zw-guide-compact-summary">
            {isCancelled ? resolvedSummary : `已选：${resolvedSummary}`}
          </span>
          <button
            type="button"
            className="zw-guide-toggle"
            aria-expanded={detailExpanded}
            onClick={() => setDetailExpanded((v) => !v)}
          >
            <span>{detailExpanded ? '收起' : '展开详情'}</span>
          </button>
        </div>

        {detailExpanded && (
          <div className="zw-guide-compact-detail">
            {questions.map((q, qIdx) => {
              const rawAns = card.response?.answers?.[q.id];
              const ansStr = Array.isArray(rawAns) ? rawAns.join('、') : String(rawAns || '');
              const qNote = String(savedQNotes[q.id] || '').trim();
              return (
                <div key={q.id} className="zw-guide-detail-row">
                  <b>{questions.length > 1 ? `${qIdx + 1}. ` : ''}{q.question}</b>
                  <span>
                    {ansStr && qNote ? `${ansStr}（补充：${qNote}）` : (ansStr || qNote || '未选项（通过文字/默认推进）')}
                  </span>
                </div>
              );
            })}
            {(card.submittedText || card.response?.customText || card.response?.freeText) && (
              <div className="zw-guide-detail-row">
                <b>补充文字</b>
                <span>{card.submittedText || card.response?.customText || card.response?.freeText}</span>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className="zw-ask-inline zw-msg-enter is-pending"
      role="region"
      aria-label="导演澄清问答卡"
      data-interaction-id={interactionId}
      data-interaction-kind="ask_user_choices"
      data-interaction-status={status}
    >
      {card.title && (
        <div className="zw-ask-inline-title">
          <b>{card.title}</b>
          {card.summary && <span className="zw-ask-inline-sub">{card.summary}</span>}
        </div>
      )}

      <div className="zw-ask-inline-body">
        {questions.map((q, qIdx) => {
          const selectedIds = Array.isArray(selections[q.id]) ? selections[q.id] : [];
          return (
            <div key={q.id} className="zw-ask-q-flat">
              <div className="zw-ask-qt-flat">
                <span>{questions.length > 1 ? `${qIdx + 1}. ` : ''}{q.question}</span>
              </div>
              <div className="zw-ask-opts-flat" role={q.multiSelect ? 'group' : 'radiogroup'}>
                {q.options.map((opt, oIdx) => {
                  const active = selectedIds.includes(opt.id);
                  const isFocused = focusedRow.qIdx === qIdx && focusedRow.oIdx === oIdx;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      className={`zw-ask-row${active ? ' is-on' : ''}${isFocused ? ' is-focused' : ''}`}
                      role={q.multiSelect ? 'checkbox' : 'radio'}
                      aria-checked={active}
                      aria-pressed={active}
                      disabled={disabled || submitting}
                      onFocus={() => setFocusedRow({ qIdx, oIdx })}
                      onClick={() => handleSingleClickOrKey(q, opt)}
                      onKeyDown={(e) => {
                        if (isImeComposingEvent(e)) return;
                        if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          const nextO = (oIdx + 1) % q.options.length;
                          setFocusedRow({ qIdx, oIdx: nextO });
                          e.currentTarget.parentElement?.querySelectorAll('button')[nextO]?.focus();
                        } else if (e.key === 'ArrowUp') {
                          e.preventDefault();
                          const prevO = (oIdx - 1 + q.options.length) % q.options.length;
                          setFocusedRow({ qIdx, oIdx: prevO });
                          e.currentTarget.parentElement?.querySelectorAll('button')[prevO]?.focus();
                        } else if (e.key === 'Enter') {
                          e.preventDefault();
                          handleSingleClickOrKey(q, opt);
                        }
                      }}
                    >
                      <span className="zw-ask-row-mark" aria-hidden="true">
                        <ZwIcon
                          name={active ? 'circle-check' : 'circle-dashed'}
                          size={13}
                        />
                      </span>
                      <span className="zw-ask-row-label">
                        {opt.label}
                        {opt.recommended && <span className="zw-ask-row-rec">（推荐）</span>}
                      </span>
                      {opt.description && (
                        <span className="zw-ask-row-desc">{`— ${opt.description}`}</span>
                      )}
                    </button>
                  );
                })}
              </div>
              {q.allowCustomText && (
                <div className="zw-ask-q-note">
                  <input
                    type="text"
                    className="zw-ask-inp-flat zw-ask-q-note-inp"
                    value={questionNotes[q.id] || ''}
                    disabled={disabled || submitting}
                    placeholder={q.otherPlaceholder || '其他自由描述或补充…'}
                    aria-label={`${q.question} 其他补充`}
                    onChange={(e) => {
                      const val = e.target.value;
                      setQuestionNotes((prev) => ({ ...prev, [q.id]: val }));
                    }}
                    onKeyDown={(e) => {
                      if (isImeComposingEvent(e)) return;
                      if (e.key === 'Enter' && !e.shiftKey && canSubmit) {
                        e.preventDefault();
                        handleConfirm();
                      }
                    }}
                  />
                </div>
              )}
            </div>
          );
        })}

        {allowCustom && questions.length > 1 && (
          <div className="zw-ask-custom-flat">
            <input
              type="text"
              className="zw-ask-inp-flat"
              value={customText}
              disabled={disabled || submitting}
              placeholder="整体补充说明（可选）…"
              onChange={(e) => setCustomText(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposingEvent(e)) return;
                if (e.key === 'Enter' && !e.shiftKey && canSubmit) {
                  e.preventDefault();
                  handleConfirm();
                }
              }}
            />
          </div>
        )}
      </div>

      {submitError && (
        <div className="zw-ask-error" role="alert">
          {submitError}
        </div>
      )}

      <div className="zw-ask-inline-foot">
        <button
          type="button"
          className="zw-btn sm pri"
          disabled={!canSubmit}
          onClick={handleConfirm}
        >
          <span>{submitting ? '提交中…' : '提交选择'}</span>
        </button>
        <button
          type="button"
          className="zw-btn sm ghost"
          disabled={disabled || submitting}
          onClick={handleCancel}
        >
          <span>取消</span>
        </button>
      </div>
    </div>
  );
}

function normalizeShots(rawShots) {
  if (!Array.isArray(rawShots)) return [];
  return rawShots.map((item, idx) => {
    if (typeof item === 'string') {
      return {
        no: idx + 1,
        title: `镜头 ${String(idx + 1).padStart(2, '0')}`,
        detail: item,
        narration: '',
        durationSec: 0,
        camera: '',
      };
    }
    const obj = item && typeof item === 'object' ? item : {};
    const no = Number(obj.shotNo || obj.no || obj.index) || idx + 1;
    return {
      no,
      title: String(obj.title || obj.scene || `镜头 ${String(no).padStart(2, '0')}`),
      detail: String(obj.visual || obj.summary || obj.visualPrompt || obj.description || obj.content || ''),
      narration: String(obj.narration || obj.dialogue || obj.voiceover || ''),
      durationSec: Number(obj.durationSec || obj.duration) || 0,
      camera: String(obj.camera || obj.shotType || ''),
    };
  });
}

function formatEnginesText(engines, enginesSummary = '') {
  if (enginesSummary && String(enginesSummary).trim()) return String(enginesSummary).trim();
  if (!engines) return '';
  if (typeof engines === 'string') return engines;
  if (Array.isArray(engines)) {
    return engines
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') return item.label || item.name || item.engine || '';
        return '';
      })
      .filter(Boolean)
      .join(' · ');
  }
  if (typeof engines === 'object') {
    return Object.entries(engines)
      .filter(([, v]) => Boolean(v))
      .map(([k, v]) => `${k}: ${v}`)
      .join(' · ');
  }
  return String(engines);
}

export function DirectorProductionPlanCard({
  card,
  onApprove,
  onRequestChanges,
  disabled = false,
  language = 'zh-CN',
}) {
  const { isEn } = useI18n(language);
  const tr = (zh, en) => (isEn ? en : zh);
  const interactionId = card?.interactionId || '';
  const cachedDraft = interactionId ? planDraftCache.get(interactionId) : null;

  const [editingFeedback, setEditingFeedback] = useState(() => Boolean(cachedDraft?.editingFeedback));
  const [feedbackText, setFeedbackText] = useState(() => cachedDraft?.feedbackText || '');
  const [shotEdits, setShotEdits] = useState(() => cachedDraft?.shotEdits || {});
  const [submitting, setSubmitting] = useState(false);
  const [detailExpanded, setDetailExpanded] = useState(false);

  useEffect(() => {
    const draft = interactionId ? planDraftCache.get(interactionId) : null;
    setEditingFeedback(Boolean(draft?.editingFeedback));
    setFeedbackText(draft?.feedbackText || '');
    setShotEdits(draft?.shotEdits || {});
    setSubmitting(false);
    setDetailExpanded(false);
  }, [interactionId]);

  useEffect(() => {
    if ((card?.status || 'pending') !== 'pending') {
      setDetailExpanded(false);
    }
  }, [card?.status]);

  useEffect(() => {
    if (!interactionId || (card?.status || 'pending') !== 'pending') return;
    setBoundedDraft(planDraftCache, interactionId, { editingFeedback, feedbackText, shotEdits });
  }, [interactionId, card?.status, editingFeedback, feedbackText, shotEdits]);

  const shots = useMemo(() => normalizeShots(card?.shots), [card?.shots]);

  const shotAdjustmentLines = useMemo(() => {
    const lines = [];
    shots.forEach((shot, idx) => {
      const edit = shotEdits[idx];
      if (!edit) return;
      if (edit.omitted) {
        lines.push(tr(`删除第 ${shot.no} 镜「${shot.title}」`, `Remove shot #${shot.no} "${shot.title}"`));
      } else if (typeof edit.durationSec === 'number' && edit.durationSec !== shot.durationSec) {
        lines.push(tr(`第 ${shot.no} 镜「${shot.title}」时长改为 ${edit.durationSec}s`, `Set shot #${shot.no} "${shot.title}" duration to ${edit.durationSec}s`));
      }
    });
    return lines;
  }, [shots, shotEdits, isEn]);

  const adjustShotDuration = (idx, baseSec, delta) => {
    setShotEdits((prev) => {
      const cur = prev[idx] || {};
      const curSec = typeof cur.durationSec === 'number' ? cur.durationSec : (Number(baseSec) || 4);
      const nextSec = Math.max(1, Math.min(30, curSec + delta));
      return { ...prev, [idx]: { ...cur, durationSec: nextSec } };
    });
  };

  const toggleShotOmit = (idx) => {
    setShotEdits((prev) => {
      const cur = prev[idx] || {};
      return { ...prev, [idx]: { ...cur, omitted: !cur.omitted } };
    });
  };

  if (!card) return null;

  const status = card.status || 'pending';
  const isPending = status === 'pending';
  const enginesText = formatEnginesText(card.engines, card.enginesSummary);
  const zeroCost = Boolean(card.zeroCost ?? card.isZeroCost);
  const shotsEstSec = Number(card.shotsEstimatedDurationSec) || 0;
  const durationSource = card.durationSource
    || (typeof card.durationSec === 'number' && card.durationSec > 0 && shotsEstSec > 0 && card.durationSec !== shotsEstSec ? 'manual' : 'auto_estimated');
  const durationLabel = typeof card.durationSec === 'number' && card.durationSec > 0
    ? `${card.durationSec}${tr(' 秒', 's')}`
    : (card.duration || card.durationText || (shotsEstSec > 0 ? `${shotsEstSec}${tr(' 秒', 's')}` : ''));
  const durationSourceLabel = durationLabel
    ? (durationSource === 'manual'
      ? tr('已手动指定总时长', 'Manual total duration')
      : tr('按分镜智能估算（支持随时修改）', 'Estimated from shots (editable)'))
    : '';

  const handleApproveClick = async () => {
    if (!isPending || disabled || submitting) return;
    if (shotAdjustmentLines.length > 0 && onRequestChanges) {
      setSubmitting(true);
      try {
        clearInteractionDraft(interactionId);
        const note = `${tr('按以下分镜微调并立即开拍：', 'Apply these shot adjustments and start production: ')}${shotAdjustmentLines.join('；')}`;
        await onRequestChanges(note);
      } finally {
        setSubmitting(false);
      }
      return;
    }
    if (!onApprove) return;
    setSubmitting(true);
    try {
      clearInteractionDraft(interactionId);
      await onApprove();
    } finally {
      setSubmitting(false);
    }
  };

  const handleFeedbackSubmit = async () => {
    const clean = feedbackText.trim();
    const merged = [clean, shotAdjustmentLines.length > 0 ? `${tr('分镜微调：', 'Shot edits: ')}${shotAdjustmentLines.join('；')}` : '']
      .filter(Boolean)
      .join('\n');
    if (!isPending || disabled || submitting || !merged || !onRequestChanges) return;
    setSubmitting(true);
    try {
      clearInteractionDraft(interactionId);
      await onRequestChanges(merged);
    } finally {
      setSubmitting(false);
    }
  };

  const statusBadge = status === 'pending'
    ? { cls: 'acc', label: tr('待你拍板', 'Awaiting approval') }
    : status === 'approved'
      ? { cls: 'ok', label: tr('已批准开拍', 'Approved') }
      : status === 'revised' || status === 'free_text'
        ? { cls: 'warn', label: tr('已提修改意见', 'Revision requested') }
        : { cls: '', label: tr('已中止', 'Aborted') };

  const compactSummary = formatProductionPlanCompactSummary(card);

  const renderPlanBody = () => (
    <div className="zw-plan-flat-body">
      <div className="zw-plan-flat-meta">
        {[
          card.positioning ? `${tr('定位', 'Focus')}: ${card.positioning}` : '',
          card.style ? `${tr('风格', 'Style')}: ${card.style}` : '',
          [durationLabel, card.aspectRatio].filter(Boolean).join(' · '),
          durationSourceLabel || '',
          enginesText ? `${tr('引擎', 'Engines')}: ${enginesText}` : '',
        ].filter(Boolean).map((item, mi) => (
          <span key={mi} className="zw-plan-flat-meta-item">{item}</span>
        ))}
      </div>

      {card.costNotice && (
        <div className="zw-plan-flat-note">{card.costNotice}</div>
      )}

      {shots.length > 0 && (
        <div className="zw-plan-flat-shots">
          {shots.map((shot, idx) => {
            const edit = shotEdits[idx] || {};
            const displaySec = typeof edit.durationSec === 'number' ? edit.durationSec : shot.durationSec;
            const isOmitted = Boolean(edit.omitted);
            return (
              <div key={`${shot.no}_${idx}`} className={`zw-plan-shot-row${isOmitted ? ' is-omitted' : ''}`}>
                <span className="zw-plan-shot-no zw-mono zw-tabular">
                  {String(shot.no).padStart(2, '0')}
                </span>
                <div className="u-minw0 u-f1">
                  <div className="zw-plan-shot-t">
                    <b>{shot.title}</b>
                    {shot.camera && <span className="zw-plan-shot-cam">{shot.camera}</span>}
                    {displaySec > 0 && (
                      <span className="zw-mono zw-tabular u-fs11 u-c3">{displaySec}s</span>
                    )}
                    {isPending && !disabled && (
                      <span className="zw-plan-shot-ctrls">
                        <button
                          type="button"
                          className="zw-inline-link-btn"
                          title={tr('缩短 1 秒', '-1s')}
                          disabled={isOmitted || submitting}
                          onClick={() => adjustShotDuration(idx, shot.durationSec, -1)}
                        >
                          -1s
                        </button>
                        <button
                          type="button"
                          className="zw-inline-link-btn"
                          title={tr('延长 1 秒', '+1s')}
                          disabled={isOmitted || submitting}
                          onClick={() => adjustShotDuration(idx, shot.durationSec, 1)}
                        >
                          +1s
                        </button>
                        <button
                          type="button"
                          className="zw-inline-link-btn"
                          title={isOmitted ? tr('恢复此镜', 'Restore shot') : tr('标记删减此镜', 'Omit shot')}
                          disabled={submitting}
                          onClick={() => toggleShotOmit(idx)}
                        >
                          {isOmitted ? tr('恢复', 'Restore') : tr('删减', 'Omit')}
                        </button>
                      </span>
                    )}
                  </div>
                  {shot.detail && <div className="zw-plan-shot-d">{shot.detail}</div>}
                  {shot.narration && (
                    <div className="zw-plan-shot-vo">{tr('旁白：', 'VO: ')}{shot.narration}</div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {card.notes && card.summary && card.notes !== card.summary && (
        <div className="u-fs12 u-c3 u-lh15">{tr('备注：', 'Note: ')}{card.notes}</div>
      )}

      {isPending && editingFeedback && (
        <div className="zw-plan-fb-box">
          <div className="u-flex u-ac u-g8 u-wrap">
            <span className="u-fs12 u-c3">{tr('快捷指定时长：', 'Quick duration: ')}</span>
            {[
              { label: tr('15 秒', '15s'), hint: tr('请将总时长手动指定为 15 秒并精简分镜', 'Set total duration to 15s and tighten shots') },
              { label: tr('30 秒', '30s'), hint: tr('请将总时长手动指定为 30 秒调整节奏', 'Set total duration to 30s and adjust pacing') },
              { label: tr('60 秒', '60s'), hint: tr('请将总时长手动指定为 60 秒扩展细节', 'Set total duration to 60s and expand details') },
              { label: tr('按分镜智能估算', 'Auto-estimate'), hint: tr('请取消固定时长，改为按分镜内容智能估算总时长', 'Estimate duration automatically from shots') },
            ].map((preset) => (
              <button
                key={preset.label}
                type="button"
                className="zw-inline-link-btn"
                disabled={disabled || submitting}
                onClick={() => setFeedbackText(preset.hint)}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <textarea
            className="zw-ta"
            rows={2}
            value={feedbackText}
            disabled={disabled || submitting}
            placeholder={tr('输入修改意见…', 'Enter revisions…')}
            onChange={(e) => setFeedbackText(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposingEvent(e)) return;
              if (e.key === 'Enter' && !e.shiftKey && (feedbackText.trim() || shotAdjustmentLines.length > 0)) {
                e.preventDefault();
                handleFeedbackSubmit();
              }
            }}
          />
          <div className="u-flex u-je u-g8">
            <button
              type="button"
              className="zw-btn sm ghost"
              disabled={submitting}
              onClick={() => setEditingFeedback(false)}
            >
              {tr('收起', 'Collapse')}
            </button>
            <button
              type="button"
              className="zw-btn sm pri"
              disabled={disabled || submitting || (!feedbackText.trim() && shotAdjustmentLines.length === 0)}
              onClick={handleFeedbackSubmit}
            >
              <span>{submitting ? tr('提交中…', 'Submitting…') : tr('提交修改意见', 'Submit revisions')}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );

  if (!isPending) {
    return (
      <div
        className="zw-plan-inline is-resolved is-compact"
        role="region"
        aria-label="拍摄制作计划卡"
        data-interaction-id={interactionId}
        data-interaction-kind="present_production_plan"
        data-interaction-status={status}
      >
        <div className="zw-guide-compact">
          <span className={`zw-guide-compact-ic${status === 'approved' ? ' is-ok' : status === 'aborted' ? ' is-aborted' : ' is-warn'}`}>
            <ZwIcon
              name={status === 'approved' ? 'check' : status === 'aborted' ? 'circle-x' : 'square-pen'}
              size={12}
            />
          </span>
          <span className="zw-guide-compact-summary">{compactSummary}</span>
          <button
            type="button"
            className="zw-guide-toggle"
            aria-expanded={detailExpanded}
            onClick={() => setDetailExpanded((v) => !v)}
          >
            <span>{detailExpanded ? '收起' : '展开详情'}</span>
          </button>
        </div>
        {detailExpanded && (
          <div className="zw-guide-compact-detail-wrap">
            {renderPlanBody()}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className="zw-plan-inline zw-msg-enter is-pending"
      role="region"
      aria-label="拍摄制作计划卡"
      data-interaction-id={interactionId}
      data-interaction-kind="present_production_plan"
      data-interaction-status={status}
    >
      <div className="zw-plan-inline-head">
        <b>{card.title || card.filmTitle || tr('制作计划', 'Production Plan')}</b>
        {card.summary && <span className="zw-plan-inline-sub">{card.summary}</span>}
      </div>

      {renderPlanBody()}

      <div className="zw-plan-inline-foot">
        <span className="zw-plan-inline-hint">
          {tr('计划已就绪 · 按此执行？', 'Ready to execute?')}
        </span>
        <button
          type="button"
          className="zw-btn sm pri"
          disabled={disabled || submitting}
          onClick={handleApproveClick}
        >
          <span>
            {submitting
              ? tr('启动中…', 'Starting…')
              : (shotAdjustmentLines.length > 0
                ? tr(`应用 ${shotAdjustmentLines.length} 处微调并开拍`, `Apply ${shotAdjustmentLines.length} edits & start`)
                : tr('批准开拍并执行', 'Approve & start'))}
          </span>
        </button>
        <button
          type="button"
          className="zw-inline-link-btn"
          disabled={disabled || submitting}
          onClick={() => setEditingFeedback((v) => !v)}
        >
          {tr('提修改意见', 'Request changes')}
        </button>
      </div>
    </div>
  );
}

export function DirectorSopEntryCard({
  sopEntry,
  onOpenExpertCanvas,
  onOpenSopForm,
  onPreviewBlueprint,
}) {
  if (!sopEntry) return null;
  const sopObj = sopEntry.sop || null;
  const sopName = sopEntry.sopName || sopEntry.name || sopObj?.meta?.name || '团队 SOP 工作流';
  const inputs = Array.isArray(sopEntry.inputs)
    ? sopEntry.inputs
    : (Array.isArray(sopObj?.inputs) ? sopObj.inputs : []);
  const inputCount = typeof sopEntry.inputCount === 'number' ? sopEntry.inputCount : inputs.length;
  const nodeCount = typeof sopEntry.nodeCount === 'number'
    ? sopEntry.nodeCount
    : (Array.isArray(sopObj?.nodes) ? sopObj.nodes.length : 0);

  const metaParts = [
    nodeCount > 0 ? `${nodeCount} 节点` : '',
    `${inputCount} 表单项`,
  ].filter(Boolean).join(' · ');

  return (
    <div className="zw-sop-inline" role="region" aria-label="SOP 直达入口卡">
      <ZwIcon name="workflow" size={12} />
      <span className="zw-sop-inline-title">
        {`已同步 SOP「${sopName}」${metaParts ? `（${metaParts}）` : ''}`}
      </span>
      <span className="zw-sop-inline-acts">
        <button type="button" className="zw-inline-link-btn" onClick={() => onOpenSopForm?.(sopEntry)}>
          打开表单
        </button>
        <span className="zw-sop-inline-sep">·</span>
        <button type="button" className="zw-inline-link-btn" onClick={() => onOpenExpertCanvas?.(sopEntry)}>
          去专家画布
        </button>
        {sopObj && onPreviewBlueprint && (
          <>
            <span className="zw-sop-inline-sep">·</span>
            <button type="button" className="zw-inline-link-btn" onClick={() => onPreviewBlueprint(sopEntry)}>
              预览
            </button>
          </>
        )}
      </span>
    </div>
  );
}

export function DirectorMinimalVideoCard({
  artifact,
  onOpenFolder,
  onOpenFile,
  onShowToast,
}) {
  if (!artifact?.mp4Path) return null;
  const durationSec = Number(artifact.durationSec || artifact.totalDurationSec) || 0;
  const title = artifact.title || artifact.fileName || '1080P 成片已就绪';

  return (
    <div className="zw-res zw-mini-video zw-msg-enter" role="region" aria-label="成片交付预览卡">
      <video
        controls
        playsInline
        preload="metadata"
        src={`${toMediaUrl(artifact.mp4Path)}#t=0.5`}
      />
      <div className="zw-mini-video-bar">
        <div className="u-minw0 u-f1">
          <div className="u-flex u-ac u-g8 u-wrap">
            <b>{title}</b>
            {durationSec > 0 && <span className="zw-badge ok zw-num">{durationSec} 秒</span>}
            {artifact.resolution && <span className="zw-badge">{artifact.resolution}</span>}
          </div>
          <div className="zw-mini-video-hint">
            想改画面或文案直接发消息说明；满意后可说“把刚才流程存成团队 SOP 表单”
          </div>
        </div>
        <div className="u-flex u-ac u-g8 u-shrink0">
          <button
            type="button"
            className="zw-btn sm pri"
            onClick={async () => {
              const api = window.zaowuAPI?.saveFileAs;
              if (!api) return;
              const res = await api({ filePath: artifact.mp4Path, suggestedName: title });
              if (res?.ok) onShowToast?.(`已保存到「${res.fileName || '成片'}」`, 'ok');
              else if (!res?.canceled) onShowToast?.(`下载失败：${res?.error || '未知错误'}`, 'err');
            }}
          >
            <ZwIcon name="download" size={13} />
            <span>下载到本地</span>
          </button>
          <button
            type="button"
            className="zw-btn sm ghost"
            onClick={() => (onOpenFolder ? onOpenFolder(artifact.mp4Path) : window.zaowuAPI?.showInFolder?.(artifact.mp4Path))}
          >
            <ZwIcon name="folder-open" size={13} />
            <span>打开成片目录</span>
          </button>
          <button
            type="button"
            className="zw-btn sm ghost"
            onClick={() => (onOpenFile ? onOpenFile(artifact.mp4Path) : window.zaowuAPI?.openFile?.(artifact.mp4Path))}
          >
            <ZwIcon name="play" size={13} />
            <span>系统播放器打开</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export function DirectorFallbackNoticeCard({
  notice,
  onOpenModelHub,
}) {
  if (!notice) return null;
  return (
    <div className="zw-fallback-inline" role="status" aria-label="离线基础模式提示">
      <ZwIcon name="info" size={13} />
      <span>{notice.title || '当前为离线基础模式'}</span>
      {onOpenModelHub && (
        <button type="button" className="zw-inline-link-btn" onClick={onOpenModelHub}>
          前往模型中心
        </button>
      )}
    </div>
  );
}

export function DirectorErrorGuideCard({
  errorText = '',
  errorInfo = null,
  failedPrompt = '',
  backupModels = [],
  appState = null,
  errorArea = 'director',
  onShowToast,
  onSelectBackupModel,
  onOpenModelMenu,
  onOpenModelHub,
  onRetryPrompt,
  onFallbackOffline,
}) {
  const [switching, setSwitching] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  const diagnosed = useMemo(
    () => classifyDirectorError(errorText, errorInfo),
    [errorText, errorInfo],
  );
  const firstBackup = Array.isArray(backupModels) && backupModels.length > 0 ? backupModels[0] : null;
  const solutionSteps = Array.isArray(diagnosed.solutionSteps) ? diagnosed.solutionSteps : [];
  const hasDiag = Boolean(solutionSteps.length > 0 || diagnosed.detail);

  const handleBackupClick = async () => {
    if (!firstBackup || !onSelectBackupModel || switching) return;
    setSwitching(true);
    try {
      await onSelectBackupModel(firstBackup, failedPrompt);
    } finally {
      setSwitching(false);
    }
  };

  return (
    <div className="zw-err-card zw-net-err" role="alert" aria-label="模型与连接异常引导卡">
      <div className="zw-err-card-h">
        <span className="zw-err-ic">
          <ZwIcon
            name={diagnosed.category === 'network' ? 'wifi' : diagnosed.category === 'auth' ? 'key' : 'triangle-alert'}
            size={14}
          />
        </span>
        <div className="u-minw0 u-f1">
          <div className="zw-err-title-row">
            <b>{diagnosed.title}</b>
            {diagnosed.code && <span className="zw-err-code zw-mono">{diagnosed.code}</span>}
          </div>
          <div className="zw-err-reason">{diagnosed.reason}</div>
        </div>
      </div>

      <div className="zw-err-acts">
        {firstBackup && onSelectBackupModel ? (
          <button
            type="button"
            className="zw-btn sm pri"
            disabled={switching}
            onClick={handleBackupClick}
          >
            <ZwIcon name="refresh-cw" size={12} className={switching ? 'zw-spin' : ''} />
            <span>
              {switching
                ? `正在切换至 ${firstBackup.id}…`
                : (failedPrompt ? `切备用并继续 (${firstBackup.id})` : `切备用 (${firstBackup.id})`)}
            </span>
          </button>
        ) : diagnosed.canResume && onRetryPrompt ? (
          <button
            type="button"
            className="zw-btn sm pri"
            onClick={() => onRetryPrompt(failedPrompt || '继续未完成节点：保留已完成画布与产物，只推进剩余节点，不要重跑已完成部分。')}
          >
            <ZwIcon name="play" size={12} />
            <span>继续未完成节点</span>
          </button>
        ) : failedPrompt && onRetryPrompt ? (
          <button
            type="button"
            className="zw-btn sm pri"
            onClick={() => onRetryPrompt(failedPrompt)}
          >
            <ZwIcon name="rotate-cw" size={12} />
            <span>重试本轮</span>
          </button>
        ) : (
          <button
            type="button"
            className="zw-btn sm pri"
            onClick={(e) => (onOpenModelMenu ? onOpenModelMenu(e) : onOpenModelHub?.())}
          >
            <ZwIcon name="refresh-cw" size={12} />
            <span>切备用模型</span>
          </button>
        )}

        <button type="button" className="zw-inline-link-btn" onClick={() => onOpenModelHub?.()}>
          模型中心
        </button>

        {firstBackup && failedPrompt && onRetryPrompt && (
          <button type="button" className="zw-inline-link-btn" onClick={() => onRetryPrompt(failedPrompt)}>
            重试
          </button>
        )}

        {failedPrompt && onFallbackOffline && (
          <button type="button" className="zw-inline-link-btn" onClick={() => onFallbackOffline(failedPrompt)}>
            离线响应
          </button>
        )}

        {hasDiag && (
          <button
            type="button"
            className="zw-inline-link-btn"
            aria-expanded={diagOpen}
            onClick={() => setDiagOpen((v) => !v)}
          >
            {diagOpen ? '收起诊断' : '查看诊断'}
          </button>
        )}

        <button
          type="button"
          className="zw-inline-link-btn"
          data-testid="director-error-copy-diag"
          onClick={async () => {
            const diag = buildSanitizedDiagnosticsReport({
              appState,
              area: errorArea,
              errorText: diagnosed.detail || errorText,
            });
            const ok = await copyDiagnosticsText(diag);
            onShowToast?.(ok ? '已复制脱敏诊断摘要，可随时粘贴反馈' : '复制失败，请检查剪贴板权限', ok ? 'ok' : 'err');
          }}
        >
          复制诊断
        </button>

        <button
          type="button"
          className="zw-inline-link-btn"
          data-testid="director-error-feedback"
          onClick={async () => {
            const res = await openFeedbackIssue({
              appState,
              area: errorArea,
              errorText: diagnosed.detail || errorText,
              kind: 'bug',
            });
            onShowToast?.(res.ok ? '已打开反馈页（已预填版本与脱敏错误）' : '无法打开浏览器，请先复制诊断摘要反馈', res.ok ? 'ok' : 'warn');
          }}
        >
          反馈问题
        </button>
      </div>

      {diagOpen && hasDiag && (
        <div className="zw-err-diag-drawer">
          {solutionSteps.length > 0 && (
            <div className="zw-err-steps" aria-label="解决建议">
              {solutionSteps.map((stepTxt, sIdx) => (
                <div key={sIdx} className="zw-err-step-item">
                  <span className="zw-err-step-no zw-num">{sIdx + 1}.</span>
                  <span>{stepTxt}</span>
                </div>
              ))}
            </div>
          )}
          {diagnosed.detail && (
            <div className="zw-net-err-note u-fs11 u-c3">
              原始诊断：{diagnosed.detail}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 3 条标杆垂直导演 Skill 声明式元数据（与 skills/catalog.json 对齐，零 Emoji）
 */
export const VERTICAL_DIRECTOR_SKILLS = [
  {
    id: 'vertical-short-drama-director',
    icon: 'clapperboard',
    title: '短剧 / 漫剧垂直导演',
    titleEn: 'Short Drama / Comic Director',
    badge: '6 步导拍',
    badgeEn: '6 Steps',
    summary: '锁角三视图 + 9 宫格低成本构图门禁 + 逐镜视频配音成片',
    summaryEn: '3-view character lock, 9-grid previs gate, shot-by-shot render & dubbing',
    steps: [
      '一句话立项',
      '节奏/画风/画幅确认',
      '角色三视图锁角',
      '9 宫格预演',
      '逐镜视频配音',
      '成片导出',
    ],
    stepsEn: [
      'One-line Pitch',
      'Style & Aspect',
      'Character Lock',
      '9-Grid Previs',
      'Shot & Voice',
      '1080P Export',
    ],
    prompt: '启动「短剧 / 漫剧垂直导演」流程（Skill: vertical-short-drama-director）。请按 6 步引导我完成：一句话立项 → 节奏/画风/画幅确认 → 角色三视图锁角 → 9 宫格低成本构图预演与确认门禁 → 逐镜图像/视频/配音生成 → 1080P 带字幕成片导出。请先用选择卡确认关键立项参数，未确认 9 宫格构图前不要直接启动视频生成。',
  },
  {
    id: 'brand-campaign-studio',
    icon: 'palette',
    title: '品牌全案设计工作室',
    titleEn: 'Brand Campaign Studio',
    badge: '5 步全案',
    badgeEn: '5 Steps',
    summary: 'DESIGN.md Brand Kit + 海报 / 落地页原型 / 发布会 Deck 并行衍生',
    summaryEn: 'DESIGN.md Brand Kit, posters, landing prototype & launch deck in parallel',
    steps: [
      '品牌简报对齐',
      'DESIGN.md 规范',
      '海报/落地页/Deck 衍生',
      '标注精修队列',
      '多格式包导出',
    ],
    stepsEn: [
      'Brand Brief',
      'DESIGN.md Kit',
      'Multi-Asset Gen',
      'Touch Edit',
      'Bundle Export',
    ],
    prompt: '启动「品牌全案设计工作室」流程（Skill: brand-campaign-studio）。请按 5 步引导我完成：一句话品牌简报与调性对齐 → 生成项目级 DESIGN.md Brand Kit（DTCG Token）→ 并行衍生 Logo / 主视觉海报 / 落地页交互原型 / 发布会 Deck → 标注局部精修 → 一键导出多格式交付包。请先确认品牌调性与核心交付物。',
  },
  {
    id: 'product-launch-motion',
    icon: 'film',
    title: '产品动态发布片',
    titleEn: 'Product Launch Motion',
    badge: '4 步出片',
    badgeEn: '4 Steps',
    summary: 'HyperFrames 声明式动态分镜 + 60fps 实时 Tweaks + 1080P MP4',
    summaryEn: 'HyperFrames declarative storyboard, 60fps live Tweaks & 1080P MP4',
    steps: [
      '卖点与截图输入',
      'HyperFrames 动态分镜',
      '60fps 实时 Tweaks',
      '1080P MP4 导出',
    ],
    stepsEn: [
      'Screenshots & Value',
      'HyperFrames Script',
      '60fps Tweaks',
      '1080P MP4',
    ],
    prompt: '启动「产品动态发布片」流程（Skill: product-launch-motion）。请按 4 步引导我完成：产品截图与核心卖点结构化输入 → 编写 HyperFrames 声明式动态分镜脚本 → 浏览器 60fps 实时 Tweaks 调参 → 确定性 1080P MP4 导出。请先让我提供或选择产品卖点与节奏偏好。',
  },
];

/**
 * 垂直导演场景快速启航台（呈现 3 条标杆垂直 Skill 及其步进阶段预览）
 */
export function VerticalSkillLaunchpad({
  skills = VERTICAL_DIRECTOR_SKILLS,
  onSelectSkill,
  language = 'zh-CN',
  disabled = false,
}) {
  const isEn = String(language || '').toLowerCase().startsWith('en');
  const list = Array.isArray(skills) && skills.length > 0 ? skills : VERTICAL_DIRECTOR_SKILLS;

  return (
    <div
      className="zw-skill-launchpad"
      data-testid="vertical-skill-launchpad"
      aria-label={isEn ? 'Vertical Director Skills' : '标杆垂直导演场景'}
    >
      <div className="zw-skill-launchpad-head">
        <span className="zw-skill-launchpad-title">
          <ZwIcon name="layers" size={13} />
          <span>{isEn ? 'Guided vertical workflows' : '垂直场景步进引导'}</span>
        </span>
        <span className="zw-skill-launchpad-sub">
          {isEn ? 'Select a skill to launch structured direction' : '选择一条标杆场景，自动带入结构化导演流程'}
        </span>
      </div>

      <div className="zw-skill-launchpad-grid">
        {list.map((skill) => {
          const title = isEn ? (skill.titleEn || skill.title) : skill.title;
          const badge = isEn ? (skill.badgeEn || skill.badge) : skill.badge;
          const summary = isEn ? (skill.summaryEn || skill.summary) : skill.summary;
          const stepList = isEn
            ? (Array.isArray(skill.stepsEn) ? skill.stepsEn : (skill.steps || []))
            : (Array.isArray(skill.steps) ? skill.steps : []);

          return (
            <button
              key={skill.id}
              type="button"
              disabled={disabled}
              data-skill-id={skill.id}
              data-testid={`vertical-skill-card-${skill.id}`}
              className="zw-skill-launchpad-card"
              onClick={() => onSelectSkill?.(skill)}
            >
              <div className="zw-skill-card-head">
                <span className="zw-guide-ic is-acc zw-skill-card-ic">
                  <ZwIcon name={skill.icon || 'clapperboard'} size={14} />
                </span>
                <div className="zw-skill-card-title-wrap">
                  <div className="zw-skill-card-title">{title}</div>
                </div>
                {badge && <span className="zw-badge acc zw-skill-card-badge">{badge}</span>}
              </div>

              <div className="zw-skill-card-summary">{summary}</div>

              {stepList.length > 0 && (
                <div className="zw-skill-card-steps">
                  {stepList.map((st, idx) => (
                    <React.Fragment key={`${skill.id}_st_${idx}`}>
                      <span className="zw-skill-step-pill">{`${idx + 1}.${st}`}</span>
                      {idx < stepList.length - 1 && <ZwIcon name="chevron-right" size={10} />}
                    </React.Fragment>
                  ))}
                </div>
              )}

              <div className="zw-skill-card-foot">
                <span>{isEn ? 'Launch guided flow' : '一键带入并启动引导'}</span>
                <ZwIcon name="arrow-right" size={12} />
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

const DEFAULT_GRID9_CELLS = [
  { index: 1, shotType: '远景', label: '开场建立环境与空间氛围' },
  { index: 2, shotType: '中景', label: '主角登场与动作引入' },
  { index: 3, shotType: '近景', label: '眼神与情绪核心钩子' },
  { index: 4, shotType: '特写', label: '关键道具或细节线索' },
  { index: 5, shotType: '过肩', label: '冲突对话与关系张力' },
  { index: 6, shotType: '低仰拍', label: '转折瞬间与压迫感' },
  { index: 7, shotType: '跟拍', label: '情绪推进或追逐节奏' },
  { index: 8, shotType: '反打', label: '反转揭示与高潮落点' },
  { index: 9, shotType: '定格', label: '收束悬念与片尾记忆点' },
];

function normalizeGrid9Cells(card) {
  const raw = Array.isArray(card?.cells)
    ? card.cells
    : (Array.isArray(card?.frames)
      ? card.frames
      : (Array.isArray(card?.panels) ? card.panels : []));
  const out = [];
  for (let i = 0; i < 9; i += 1) {
    const item = raw[i];
    if (typeof item === 'string') {
      out.push({
        index: i + 1,
        shotType: `镜 ${String(i + 1).padStart(2, '0')}`,
        label: item,
        imagePath: '',
        imageUrl: '',
        camera: '',
      });
    } else if (item && typeof item === 'object') {
      out.push({
        index: Number(item.index || item.shotNo || item.no) || i + 1,
        shotType: String(item.shotType || item.framing || item.title || `镜 ${String(i + 1).padStart(2, '0')}`),
        label: String(item.label || item.caption || item.summary || item.description || item.prompt || ''),
        imagePath: String(item.imagePath || item.path || ''),
        imageUrl: String(item.imageUrl || item.url || ''),
        camera: String(item.camera || item.cameraMove || ''),
      });
    } else {
      out.push({ ...DEFAULT_GRID9_CELLS[i], imagePath: '', imageUrl: '', camera: '' });
    }
  }
  return out;
}

/**
 * 9 宫格低成本构图预演确认卡（避免未确认构图直接启动视频生成消耗算力）
 */
export function Grid9PrevisApprovalCard({
  card,
  onApprove,
  onAdjust,
  disabled = false,
  language = 'zh-CN',
}) {
  const isEn = String(language || '').toLowerCase().startsWith('en');
  const [editing, setEditing] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [detailExpanded, setDetailExpanded] = useState(false);

  const interactionId = card?.interactionId || '';
  const status = card?.status || 'pending';
  const isPending = status === 'pending';

  const cells = useMemo(() => normalizeGrid9Cells(card), [card]);
  const lockTags = useMemo(() => {
    const raw = card?.lockedCharacters || card?.characterLocks || card?.lockTags || [];
    if (!Array.isArray(raw)) return [];
    return raw
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object') return String(item.name || item.label || item.role || '').trim();
        return '';
      })
      .filter(Boolean);
  }, [card?.lockedCharacters, card?.characterLocks, card?.lockTags]);

  if (!card) return null;

  const statusBadge = status === 'pending'
    ? { cls: 'acc', label: isEn ? 'Awaiting approval' : '待确认构图' }
    : status === 'approved'
      ? { cls: 'ok', label: isEn ? 'Approved for video' : '已确认 · 启动视频生成' }
      : status === 'revised' || status === 'adjusted' || status === 'free_text'
        ? { cls: 'warn', label: isEn ? 'Adjustments requested' : '已提交微调意见' }
        : { cls: '', label: isEn ? 'Aborted' : '已中止' };

  const handleApproveClick = async () => {
    if (!isPending || disabled || submitting || !onApprove) return;
    setSubmitting(true);
    try {
      await onApprove(card);
    } finally {
      setSubmitting(false);
    }
  };

  const handleAdjustSubmit = async () => {
    if (!isPending || disabled || submitting || !onAdjust) return;
    const text = feedback.trim() || (isEn ? 'Please adjust the 9-grid framing composition.' : '请微调当前 9 宫格构图与景别节奏');
    setSubmitting(true);
    try {
      await onAdjust(text, card);
      setEditing(false);
      setFeedback('');
    } finally {
      setSubmitting(false);
    }
  };

  const renderGridPreview = () => (
    <div className="zw-guide-b">
      {lockTags.length > 0 && (
        <div
          className="zw-grid9-locks"
          aria-label={isEn ? 'Locked characters and anchors' : '角色与场景锁角标签'}
        >
          <span className="zw-grid9-locks-label">
            <ZwIcon name="lock" size={11} />
            <span>{isEn ? 'Locked:' : '锁角锚点：'}</span>
          </span>
          {lockTags.map((tag, idx) => (
            <span key={`${tag}_${idx}`} className="zw-badge ok">
              {tag}
            </span>
          ))}
        </div>
      )}

      <div className="zw-grid9-matrix" data-testid="grid9-previs-matrix">
        {cells.map((cell) => {
          const mediaSrc = cell.imageUrl || (cell.imagePath ? toMediaUrl(cell.imagePath) : '');
          return (
            <div key={`g9_${cell.index}`} className="zw-grid9-cell">
              <div className="zw-grid9-cell-head">
                <span className="zw-mono zw-grid9-cell-idx">
                  {String(cell.index).padStart(2, '0')}
                </span>
                <span className="zw-grid9-cell-type">{cell.shotType}</span>
              </div>
              {mediaSrc ? (
                <img
                  src={mediaSrc}
                  alt={`${cell.index} ${cell.shotType}`}
                  className="zw-grid9-cell-img"
                />
              ) : (
                <div className="zw-grid9-cell-label">
                  {cell.label || (isEn ? 'Framing preview' : '构图占位')}
                </div>
              )}
              {cell.camera && <div className="zw-grid9-cell-cam">{cell.camera}</div>}
            </div>
          );
        })}
      </div>

      <div className="zw-plan-cost-note is-zero zw-grid9-cost-note">
        <ZwIcon name="shield-check" size={14} />
        <span>
          {card.costNotice
            || (isEn
              ? 'Low-cost 9-grid previs gate: video generation will NOT start until you confirm this framing.'
              : '低成本 9 宫格构图门禁：未确认构图前不会启动逐镜视频生成，避免直接消耗视频算力。')}
        </span>
      </div>

      {isPending && editing && (
        <div className="zw-plan-fb-box">
          <div className="u-flex u-ac u-g6 u-wrap">
            <span className="u-fs12 u-c3">{isEn ? 'Quick hints:' : '常见微调：'}</span>
            {[
              '强化第 3 镜近景情绪钩子',
              '把第 1 镜改为俯拍全景',
              '保持角色服化道与三视图一致',
            ].map((hint) => (
              <button
                key={hint}
                type="button"
                className="zw-btn sm ghost"
                disabled={disabled || submitting}
                onClick={() => setFeedback(hint)}
              >
                {hint}
              </button>
            ))}
          </div>
          <textarea
            className="zw-ta"
            rows={2}
            value={feedback}
            disabled={disabled || submitting}
            placeholder={isEn ? 'Describe framing or pacing adjustments...' : '输入构图微调意见，例如：第 4 镜改为特写推镜头，第 8 镜增加反打留白…'}
            onChange={(e) => setFeedback(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposingEvent(e)) return;
              if (e.key === 'Enter' && !e.shiftKey && feedback.trim()) {
                e.preventDefault();
                handleAdjustSubmit();
              }
            }}
          />
          <div className="u-flex u-je u-g8">
            <button
              type="button"
              className="zw-btn sm ghost"
              disabled={submitting}
              onClick={() => setEditing(false)}
            >
              {isEn ? 'Cancel' : '收起'}
            </button>
            <button
              type="button"
              className="zw-btn sm pri"
              disabled={disabled || submitting || !feedback.trim()}
              onClick={handleAdjustSubmit}
            >
              <ZwIcon name="send" size={13} />
              <span>{submitting ? (isEn ? 'Submitting...' : '提交中…') : (isEn ? 'Submit adjustments' : '提交微调意见')}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );

  if (!isPending) {
    return (
      <div
        className="zw-guide-card zw-grid9-card is-resolved is-compact"
        role="region"
        aria-label={isEn ? '9-Grid Previs Approval Card' : '9 宫格构图预演确认卡'}
        data-interaction-id={interactionId}
        data-interaction-kind="grid9_previs_approval"
        data-interaction-status={status}
      >
        <div className="zw-guide-compact">
          <span className={`zw-guide-compact-ic${status === 'approved' ? ' is-ok' : status === 'aborted' ? ' is-aborted' : ' is-warn'}`}>
            <ZwIcon name={status === 'approved' ? 'circle-check' : status === 'aborted' ? 'circle-x' : 'square-pen'} size={14} />
          </span>
          <div className="zw-guide-compact-main">
            <span className="zw-guide-compact-title">{card.title || '9 宫格构图预演'}</span>
            <span className="zw-guide-compact-summary">
              {card.submittedSummary || (status === 'approved' ? '已确认构图并放行视频生成' : '已提交构图微调意见')}
            </span>
          </div>
          <span className={`zw-badge${statusBadge.cls ? ` ${statusBadge.cls}` : ''}`}>
            {statusBadge.label}
          </span>
          <button
            type="button"
            className="zw-guide-toggle"
            aria-expanded={detailExpanded}
            onClick={() => setDetailExpanded((v) => !v)}
          >
            <span>{detailExpanded ? (isEn ? 'Collapse' : '收起') : (isEn ? 'Details' : '展开详情')}</span>
            <ZwIcon name={detailExpanded ? 'chevron-up' : 'chevron-down'} size={13} />
          </button>
        </div>
        {detailExpanded && (
          <div className="zw-guide-compact-detail-wrap">
            {renderGridPreview()}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className="zw-guide-card zw-grid9-card zw-msg-enter is-pending"
      role="region"
      aria-label={isEn ? '9-Grid Previs Approval Card' : '9 宫格构图预演确认卡'}
      data-interaction-id={interactionId}
      data-interaction-kind="grid9_previs_approval"
      data-interaction-status={status}
      data-testid="grid9-previs-approval-card"
    >
      <div className="zw-guide-h">
        <span className="zw-guide-ic is-acc">
          <ZwIcon name="layout-grid" size={15} />
        </span>
        <div className="u-minw0 u-f1">
          <b>{card.title || (isEn ? '9-Grid Framing Previs Confirmation' : '9 宫格低成本构图预演确认')}</b>
          <div className="zw-guide-sub">
            {card.summary || (isEn ? 'Review framing and locked character tags before spending video compute' : '先低成本核对 3×3 构图节奏与锁角一致性，确认后再启动逐镜视频生成')}
          </div>
        </div>
        <span className={`zw-badge${statusBadge.cls ? ` ${statusBadge.cls}` : ''}`}>
          {statusBadge.label}
        </span>
      </div>

      {renderGridPreview()}

      <div className="zw-guide-f">
        <span className="zw-guide-tip">
          <ZwIcon name="info" size={12} />
          <span>{isEn ? 'Unapproved previs never triggers video generation.' : '确认前仅保留预演稿，不会直接烧视频算力'}</span>
        </span>
        <div className="u-flex u-ac u-g8 u-wrap">
          <button
            type="button"
            className="zw-btn sm"
            disabled={disabled || submitting}
            onClick={() => setEditing((v) => !v)}
          >
            <ZwIcon name="square-pen" size={13} />
            <span>{isEn ? 'Adjust framing' : '微调构图'}</span>
          </button>
          <button
            type="button"
            className="zw-btn sm pri"
            disabled={disabled || submitting}
            onClick={handleApproveClick}
          >
            <ZwIcon name="play" size={13} />
            <span>{submitting ? (isEn ? 'Starting...' : '启动中…') : (isEn ? 'Confirm & Start Video' : '确认构图并启动视频生成')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
