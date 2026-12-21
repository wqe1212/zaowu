import React, { useState, useEffect, useMemo } from 'react';
import { ZwIcon } from './Icons.jsx';
import { toMediaUrl } from '../utils/output-format.js';
import { useI18n } from '../hooks/useI18n.js';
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
    options,
  };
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

  const [selections, setSelections] = useState(
    () => (cachedDraft?.selections ? cachedDraft.selections : buildInitialSelections(questions)),
  );
  const [customText, setCustomText] = useState(() => cachedDraft?.customText || '');
  const [submitting, setSubmitting] = useState(false);
  const [detailExpanded, setDetailExpanded] = useState(false);

  useEffect(() => {
    const draft = interactionId ? askDraftCache.get(interactionId) : null;
    setSelections(draft?.selections ? draft.selections : buildInitialSelections(questions));
    setCustomText(draft?.customText || '');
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
    setBoundedDraft(askDraftCache, interactionId, { selections, customText });
  }, [interactionId, card?.status, selections, customText]);

  const hasAnySelection = useMemo(
    () => questions.some((q) => Array.isArray(selections[q.id]) && selections[q.id].length > 0),
    [questions, selections],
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

  const canSubmit = isPending && !disabled && !submitting && (hasAnySelection || customText.trim().length > 0);

  const handleConfirm = async () => {
    if (!canSubmit || !onSubmit) return;
    setSubmitting(true);
    try {
      const answers = {};
      const answerLines = [];
      for (const q of questions) {
        const chosenIds = Array.isArray(selections[q.id]) ? selections[q.id] : [];
        const chosenLabels = chosenIds.map((oid) => {
          const hit = q.options.find((o) => o.id === oid);
          return hit ? hit.label : oid;
        });
        if (q.multiSelect) {
          answers[q.id] = chosenLabels;
        } else {
          answers[q.id] = chosenLabels[0] || '';
        }
        if (chosenLabels.length > 0) {
          answerLines.push(`${q.question}：${chosenLabels.join('、')}`);
        }
      }
      const trimmedNote = customText.trim();
      if (trimmedNote) {
        answerLines.push(`补充说明：${trimmedNote}`);
      }
      clearInteractionDraft(interactionId);
      await onSubmit({
        answers,
        customText: trimmedNote,
        freeText: trimmedNote,
        summaryText: answerLines.join('；'),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const statusBadge = status === 'pending'
    ? { cls: 'acc', label: '待你选择' }
    : status === 'aborted'
      ? { cls: '', label: '已中止' }
      : status === 'free_text'
        ? { cls: 'ok', label: '已通过文字回答' }
        : { cls: 'ok', label: '已提交选择' };

  const resolvedSummary = card.submittedSummary
    || formatAskResolvedSummary(card, card.response)
    || card.submittedText
    || (status === 'aborted' ? '本轮澄清问答已中止' : '已收到你的选择，继续推进创作');

  if (!isPending) {
    return (
      <div
        className="zw-guide-card zw-ask-card is-resolved is-compact"
        role="region"
        aria-label="导演澄清问答卡"
        data-interaction-id={interactionId}
        data-interaction-kind="ask_user_choices"
        data-interaction-status={status}
      >
        <div className="zw-guide-compact">
          <span className={`zw-guide-compact-ic${status === 'aborted' ? ' is-aborted' : ' is-ok'}`}>
            <ZwIcon name={status === 'aborted' ? 'circle-x' : 'circle-check'} size={14} />
          </span>
          <div className="zw-guide-compact-main">
            <span className="zw-guide-compact-title">{card.title || '澄清问答'}</span>
            <span className="zw-guide-compact-summary">{resolvedSummary}</span>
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
            <span>{detailExpanded ? '收起' : '展开详情'}</span>
            <ZwIcon name={detailExpanded ? 'chevron-up' : 'chevron-down'} size={13} />
          </button>
        </div>

        {detailExpanded && (
          <div className="zw-guide-compact-detail">
            {questions.map((q, qIdx) => {
              const rawAns = card.response?.answers?.[q.id];
              const ansStr = Array.isArray(rawAns) ? rawAns.join('、') : String(rawAns || '');
              return (
                <div key={q.id} className="zw-guide-detail-row">
                  <b>{questions.length > 1 ? `${qIdx + 1}. ` : ''}{q.question}</b>
                  <span>{ansStr || '未选项（通过文字/默认推进）'}</span>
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
      className={`zw-guide-card zw-ask-card zw-msg-enter${isPending ? ' is-pending' : ' is-resolved'}`}
      role="region"
      aria-label="导演澄清问答卡"
      data-interaction-id={interactionId}
      data-interaction-kind="ask_user_choices"
      data-interaction-status={status}
    >
      <div className="zw-guide-h">
        <span className="zw-guide-ic is-acc">
          <ZwIcon name="list-checks" size={15} />
        </span>
        <div className="u-minw0 u-f1">
          <b>{card.title || '确认几个关键创作决策'}</b>
          {card.summary && <div className="zw-guide-sub">{card.summary}</div>}
        </div>
        <span className={`zw-badge${statusBadge.cls ? ` ${statusBadge.cls}` : ''}`}>
          {statusBadge.label}
        </span>
      </div>

      <div className="zw-guide-b">
        {questions.map((q, qIdx) => {
          const selectedIds = Array.isArray(selections[q.id]) ? selections[q.id] : [];
          return (
            <div key={q.id} className="zw-ask-q">
              <div className="zw-ask-qt">
                <span>{questions.length > 1 ? `${qIdx + 1}. ` : ''}{q.question}</span>
                <span className="zw-badge">{q.multiSelect ? '可多选' : '单选'}</span>
              </div>
              <div className="zw-ask-opts">
                {q.options.map((opt) => {
                  const active = selectedIds.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      className={`zw-ask-opt${active ? ' is-on' : ''}`}
                      aria-pressed={active}
                      disabled={disabled || submitting}
                      onClick={() => toggleOption(q, opt.id)}
                    >
                      <span className="zw-ask-opt-mark" aria-hidden="true">
                        <ZwIcon
                          name={active ? 'circle-check' : 'circle-dashed'}
                          size={14}
                        />
                      </span>
                      <span className="zw-ask-opt-body">
                        <span className="zw-ask-opt-top">
                          <b>{opt.label}</b>
                          {opt.recommended && <span className="zw-badge ok">推荐</span>}
                        </span>
                        {opt.description && <small>{opt.description}</small>}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}

        {allowCustom && (
          <div className="zw-ask-custom">
            <input
              type="text"
              className="zw-inp"
              value={customText}
              disabled={disabled || submitting}
              placeholder="补充说明（可选），或直接在下方主输入框打字回答…"
              onChange={(e) => setCustomText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && canSubmit) {
                  e.preventDefault();
                  handleConfirm();
                }
              }}
            />
          </div>
        )}
      </div>

      <div className="zw-guide-f">
        <span className="zw-guide-tip">
          <ZwIcon name="message-square" size={12} />
          <span>也可直接在下方主输入框打字补充或手动指定目标时长，将自动作为本卡答复提交</span>
        </span>
        <button
          type="button"
          className="zw-btn sm pri"
          disabled={!canSubmit}
          onClick={handleConfirm}
        >
          <ZwIcon name="check" size={13} />
          <span>{submitting ? '提交中…' : '提交选择'}</span>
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
    <div className="zw-guide-b">
      <div className="zw-plan-meta-grid">
        {card.positioning && (
          <div className="zw-plan-meta-item">
            <span>{tr('片子定位', 'Positioning')}</span>
            <b>{card.positioning}</b>
          </div>
        )}
        {card.style && (
          <div className="zw-plan-meta-item">
            <span>{tr('视觉风格', 'Visual Style')}</span>
            <b>{card.style}</b>
          </div>
        )}
        {(durationLabel || card.aspectRatio) && (
          <div className="zw-plan-meta-item">
            <span>{tr('规格与时长', 'Specs & Duration')}</span>
            <b className="zw-num">
              {[durationLabel, card.aspectRatio].filter(Boolean).join(' · ')}
            </b>
            {durationSourceLabel && (
              <span className="u-fs12 u-c3">{durationSourceLabel}</span>
            )}
          </div>
        )}
        {enginesText && (
          <div className="zw-plan-meta-item">
            <span>{tr('将动用引擎', 'Engines')}</span>
            <b>{enginesText}</b>
          </div>
        )}
      </div>

      <div className={`zw-plan-cost-note${zeroCost ? ' is-zero' : ''}`}>
        <ZwIcon name={zeroCost ? 'shield-check' : 'cpu'} size={14} />
        <span>
          {card.costNotice
            || (zeroCost
              ? tr('零成本本机渲染：无需外接生图或视频模型，直接通过本机高清动效与语音合成 1080P 有声 MP4 成片。', 'Zero-cost local render: builds 1080p MP4 locally without external media API charges.')
              : tr('本次制作将调用已配置的外接媒体模型算力，关键调用会按当前授权模式把控。', 'Uses configured media generation models under your current approval policy.'))}
        </span>
      </div>

      {shots.length > 0 && (
        <div className="zw-plan-shots">
          <div className="zw-plan-shots-h">
            <span>{tr(`分镜梗概（共 ${shots.length} 镜）`, `Shot Breakdown (${shots.length} shots)`)}</span>
          </div>
          <div className="zw-plan-shots-list">
            {shots.map((shot, idx) => {
              const edit = shotEdits[idx] || {};
              const displaySec = typeof edit.durationSec === 'number' ? edit.durationSec : shot.durationSec;
              const isOmitted = Boolean(edit.omitted);
              return (
                <div key={`${shot.no}_${idx}`} className={`zw-plan-shot-row${isOmitted ? ' is-omitted' : ''}`}>
                  <span className="zw-plan-shot-no zw-mono">
                    {String(shot.no).padStart(2, '0')}
                  </span>
                  <div className="u-minw0 u-f1">
                    <div className="zw-plan-shot-t">
                      <b>{shot.title}</b>
                      {shot.camera && <span className="zw-badge">{shot.camera}</span>}
                      {displaySec > 0 && (
                        <span className="zw-mono u-fs11 u-c3">{displaySec}s</span>
                      )}
                      {isPending && !disabled && (
                        <span className="zw-plan-shot-ctrls">
                          <button
                            type="button"
                            className="zw-btn sm ghost"
                            title={tr('缩短 1 秒', '-1s')}
                            disabled={isOmitted || submitting}
                            onClick={() => adjustShotDuration(idx, shot.durationSec, -1)}
                          >
                            -1s
                          </button>
                          <button
                            type="button"
                            className="zw-btn sm ghost"
                            title={tr('延长 1 秒', '+1s')}
                            disabled={isOmitted || submitting}
                            onClick={() => adjustShotDuration(idx, shot.durationSec, 1)}
                          >
                            +1s
                          </button>
                          <button
                            type="button"
                            className="zw-btn sm ghost"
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
        </div>
      )}

      {card.notes && card.summary && card.notes !== card.summary && (
        <div className="u-fs12 u-c3 u-lh15">{tr('备注：', 'Note: ')}{card.notes}</div>
      )}

      {isPending && editingFeedback && (
        <div className="zw-plan-fb-box">
          <div className="u-flex u-ac u-g6 u-wrap">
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
                className="zw-btn sm ghost"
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
            placeholder={tr('输入你的修改意见，例如：把节奏加快到 30 秒，第 2 镜突出产品特写…', 'Enter revisions, e.g. tighten to 30s and highlight product close-up in shot 2…')}
            onChange={(e) => setFeedbackText(e.target.value)}
            onKeyDown={(e) => {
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
              <ZwIcon name="send" size={13} />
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
        className="zw-guide-card zw-plan-card is-resolved is-compact"
        role="region"
        aria-label="拍摄制作计划卡"
        data-interaction-id={interactionId}
        data-interaction-kind="present_production_plan"
        data-interaction-status={status}
      >
        <div className="zw-guide-compact">
          <span className={`zw-guide-compact-ic${status === 'approved' ? ' is-ok' : status === 'aborted' ? ' is-aborted' : ' is-warn'}`}>
            <ZwIcon
              name={status === 'approved' ? 'circle-check' : status === 'aborted' ? 'circle-x' : 'square-pen'}
              size={14}
            />
          </span>
          <div className="zw-guide-compact-main">
            <span className="zw-guide-compact-summary">{compactSummary}</span>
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
            <span>{detailExpanded ? '收起' : '展开详情'}</span>
            <ZwIcon name={detailExpanded ? 'chevron-up' : 'chevron-down'} size={13} />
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
      className="zw-guide-card zw-plan-card zw-msg-enter is-pending"
      role="region"
      aria-label="拍摄制作计划卡"
      data-interaction-id={interactionId}
      data-interaction-kind="present_production_plan"
      data-interaction-status={status}
    >
      <div className="zw-guide-h">
        <span className="zw-guide-ic is-acc">
          <ZwIcon name="clapperboard" size={15} />
        </span>
        <div className="u-minw0 u-f1">
          <b>{card.title || card.filmTitle || tr('拍摄制作计划', 'Production Plan')}</b>
          <div className="zw-guide-sub">
            {card.summary || card.notes || tr('请核对片名、定位、风格、分镜与引擎方案，确认后立即开拍', 'Review title, style, shots, and engines before starting production')}
          </div>
        </div>
        <div className="u-flex u-ac u-g6 u-wrap">
          <span className={`zw-badge ${zeroCost ? 'ok' : 'warn'}`}>
            {zeroCost ? tr('零成本 · 本机出片', 'Zero-cost local') : tr('将动用外接模型', 'External models')}
          </span>
          <span className={`zw-badge${statusBadge.cls ? ` ${statusBadge.cls}` : ''}`}>
            {statusBadge.label}
          </span>
        </div>
      </div>

      {renderPlanBody()}

      <div className="zw-guide-f">
        <span className="zw-guide-tip">
          <ZwIcon name="message-square" size={12} />
          <span>{tr('在下方主输入框直接打字也将自动视为本计划的修改意见', 'Typing below also sends revision notes for this plan')}</span>
        </span>
        <div className="u-flex u-ac u-g8 u-wrap">
          <button
            type="button"
            className="zw-btn sm"
            disabled={disabled || submitting}
            onClick={() => setEditingFeedback((v) => !v)}
          >
            <ZwIcon name="square-pen" size={13} />
            <span>{tr('输入修改意见', 'Request changes')}</span>
          </button>
          <button
            type="button"
            className="zw-btn sm pri"
            disabled={disabled || submitting}
            onClick={handleApproveClick}
          >
            <ZwIcon name="play" size={13} />
            <span>
              {submitting
                ? tr('启动中…', 'Starting…')
                : (shotAdjustmentLines.length > 0
                  ? tr(`应用 ${shotAdjustmentLines.length} 处分镜微调并开拍`, `Apply ${shotAdjustmentLines.length} shot edits & start`)
                  : tr('批准开拍并执行', 'Approve & start'))}
            </span>
          </button>
        </div>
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
  const description = sopEntry.description || sopObj?.meta?.description || '';
  const inputs = Array.isArray(sopEntry.inputs)
    ? sopEntry.inputs
    : (Array.isArray(sopObj?.inputs) ? sopObj.inputs : []);
  const inputCount = typeof sopEntry.inputCount === 'number' ? sopEntry.inputCount : inputs.length;
  const nodeCount = typeof sopEntry.nodeCount === 'number'
    ? sopEntry.nodeCount
    : (Array.isArray(sopObj?.nodes) ? sopObj.nodes.length : 0);

  return (
    <div className="zw-guide-card zw-sop-entry zw-msg-enter" role="region" aria-label="SOP 直达入口卡">
      <div className="zw-guide-h">
        <span className="zw-guide-ic is-ok">
          <ZwIcon name="workflow" size={15} />
        </span>
        <div className="u-minw0 u-f1">
          <b>{sopName}</b>
          <div className="zw-guide-sub">
            {description || '已保存为明文 .sop.json 团队标准流程，支持一线员工直接填单出片或前往专家画布编排微调'}
          </div>
        </div>
        <div className="u-flex u-ac u-g6 u-wrap">
          {sopEntry.category && <span className="zw-badge">{sopEntry.category}</span>}
          {nodeCount > 0 && <span className="zw-badge">{nodeCount} 节点</span>}
          <span className="zw-badge acc">{inputCount} 个表单项</span>
        </div>
      </div>

      {inputs.length > 0 && (
        <div className="zw-sop-entry-fields">
          {inputs.slice(0, 6).map((f, idx) => (
            <span key={f.key || idx} className="zw-chip">
              <span>{f.label || f.key}</span>
              {f.required && <span className="u-cerr">*</span>}
            </span>
          ))}
          {inputs.length > 6 && <span className="zw-chip">+{inputs.length - 6} 项</span>}
        </div>
      )}

      <div className="zw-guide-f">
        <span className="zw-guide-tip">
          <ZwIcon name="circle-check" size={12} />
          <span>已同步到左侧 SOP 工作流库，随时可复用</span>
        </span>
        <div className="u-flex u-ac u-g8 u-wrap">
          {sopObj && onPreviewBlueprint && (
            <button
              type="button"
              className="zw-btn sm ghost"
              onClick={() => onPreviewBlueprint(sopEntry)}
            >
              <ZwIcon name="eye" size={13} />
              <span>预览节点</span>
            </button>
          )}
          <button
            type="button"
            className="zw-btn sm"
            onClick={() => onOpenExpertCanvas?.(sopEntry)}
          >
            <ZwIcon name="zw-expert" size={13} />
            <span>去专家画布</span>
          </button>
          <button
            type="button"
            className="zw-btn sm pri"
            onClick={() => onOpenSopForm?.(sopEntry)}
          >
            <ZwIcon name="clipboard-check" size={13} />
            <span>打开 SOP 表单</span>
          </button>
        </div>
      </div>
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
    <div className="zw-guide-card zw-fallback-notice zw-msg-enter" role="status" aria-label="离线基础模式提示">
      <div className="zw-guide-h">
        <span className="zw-guide-ic is-warn">
          <ZwIcon name="info" size={15} />
        </span>
        <div className="u-minw0 u-f1">
          <b>{notice.title || '当前处于离线基础模式'}</b>
          <div className="zw-guide-sub">
            {notice.detail || '暂未配置可用大模型，已由本机离线基础引擎响应。配置模型后可解锁完整自然引导对话成片与智能编排。'}
          </div>
        </div>
        {onOpenModelHub && (
          <button type="button" className="zw-btn sm" onClick={onOpenModelHub}>
            <ZwIcon name="cpu" size={13} />
            <span>去模型中心</span>
          </button>
        )}
      </div>
    </div>
  );
}

export function DirectorErrorGuideCard({
  errorText = '',
  errorInfo = null,
  failedPrompt = '',
  backupModels = [],
  onSelectBackupModel,
  onOpenModelMenu,
  onOpenModelHub,
  onRetryPrompt,
  onFallbackOffline,
}) {
  const [switching, setSwitching] = useState(false);
  const diagnosed = useMemo(
    () => classifyDirectorError(errorText, errorInfo),
    [errorText, errorInfo],
  );
  const firstBackup = Array.isArray(backupModels) && backupModels.length > 0 ? backupModels[0] : null;
  const solutionSteps = Array.isArray(diagnosed.solutionSteps) ? diagnosed.solutionSteps : [];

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
    <div className="zw-err-card zw-net-err zw-msg-enter" role="alert" aria-label="模型与连接异常引导卡">
      <div className="zw-err-card-h">
        <span className="zw-err-ic">
          <ZwIcon
            name={diagnosed.category === 'network' ? 'wifi' : diagnosed.category === 'auth' ? 'key' : 'triangle-alert'}
            size={15}
          />
        </span>
        <div className="u-minw0 u-f1">
          <div className="u-flex u-ac u-g8 u-wrap">
            <b>{diagnosed.title}</b>
            {diagnosed.code && <span className="zw-badge err zw-mono">{diagnosed.code}</span>}
          </div>
          <div className="u-fs12 u-c2 u-mt4 u-lh155">
            {diagnosed.reason}
          </div>
        </div>
      </div>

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

      <div className="zw-err-acts">
        {firstBackup && onSelectBackupModel ? (
          <button
            type="button"
            className="zw-btn sm pri"
            disabled={switching}
            onClick={handleBackupClick}
          >
            <ZwIcon name="refresh-cw" size={13} className={switching ? 'zw-spin' : ''} />
            <span>
              {switching
                ? `正在切换至 ${firstBackup.id}…`
                : (failedPrompt ? `切换至 ${firstBackup.id} 并继续` : `切备用模型（${firstBackup.id}）`)}
            </span>
          </button>
        ) : (
          <button
            type="button"
            className="zw-btn sm pri"
            onClick={(e) => (onOpenModelMenu ? onOpenModelMenu(e) : onOpenModelHub?.())}
          >
            <ZwIcon name="refresh-cw" size={13} />
            <span>切备用模型</span>
          </button>
        )}

        {diagnosed.canResume && onRetryPrompt && (
          <button
            type="button"
            className="zw-btn sm pri"
            onClick={() => onRetryPrompt(failedPrompt || '继续未完成节点：保留已完成画布与产物，只推进剩余节点，不要重跑已完成部分。')}
          >
            <ZwIcon name="play" size={13} />
            <span>继续未完成节点</span>
          </button>
        )}

        <button
          type="button"
          className="zw-btn sm"
          onClick={() => onOpenModelHub?.()}
        >
          <ZwIcon name="cpu" size={13} />
          <span>去模型中心</span>
        </button>

        {failedPrompt && onRetryPrompt && (
          <button
            type="button"
            className="zw-btn sm ghost"
            onClick={() => onRetryPrompt(failedPrompt)}
          >
            <ZwIcon name="rotate-cw" size={13} />
            <span>重试本轮</span>
          </button>
        )}

        {failedPrompt && onFallbackOffline && (
          <button
            type="button"
            className="zw-btn sm ghost"
            onClick={() => onFallbackOffline(failedPrompt)}
          >
            <ZwIcon name="sparkles" size={13} />
            <span>离线基础模式响应</span>
          </button>
        )}
      </div>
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
      style={{
        width: '100%',
        maxWidth: 780,
        marginTop: 20,
        boxSizing: 'border-box',
        textAlign: 'left',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          marginBottom: 10,
          padding: '0 2px',
          flexWrap: 'wrap',
        }}
      >
        <span
          style={{
            fontSize: 'var(--fs-12, 12px)',
            fontWeight: 600,
            color: 'var(--text-2)',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <ZwIcon name="layers" size={13} />
          <span>{isEn ? 'Guided vertical workflows' : '垂直场景步进引导'}</span>
        </span>
        <span style={{ fontSize: 'var(--fs-11, 11px)', color: 'var(--text-3)' }}>
          {isEn ? 'Select a skill to launch structured direction' : '选择一条标杆场景，自动带入结构化导演流程'}
        </span>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: 10,
          width: '100%',
          boxSizing: 'border-box',
        }}
      >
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
              onClick={() => onSelectSkill?.(skill)}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'stretch',
                gap: 8,
                padding: '12px 13px',
                minWidth: 0,
                width: '100%',
                boxSizing: 'border-box',
                textAlign: 'left',
                borderRadius: 'var(--r-md, 10px)',
                border: '1px solid var(--line)',
                background: 'var(--surface)',
                color: 'var(--text)',
                cursor: disabled ? 'not-allowed' : 'pointer',
                opacity: disabled ? 0.6 : 1,
                transition: 'border-color 0.16s ease, transform 0.16s ease, background 0.16s ease',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <span
                  className="zw-guide-ic is-acc"
                  style={{ width: 26, height: 26, borderRadius: 7, flexShrink: 0 }}
                >
                  <ZwIcon name={skill.icon || 'clapperboard'} size={14} />
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      fontSize: 'var(--fs-13, 13px)',
                      fontWeight: 600,
                      color: 'var(--text)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {title}
                  </div>
                </div>
                {badge && (
                  <span className="zw-badge acc" style={{ flexShrink: 0 }}>
                    {badge}
                  </span>
                )}
              </div>

              <div
                style={{
                  fontSize: 'var(--fs-12, 12px)',
                  lineHeight: 1.45,
                  color: 'var(--text-3)',
                  display: '-webkit-box',
                  WebkitLineClamp: 2,
                  WebkitBoxOrient: 'vertical',
                  overflow: 'hidden',
                }}
              >
                {summary}
              </div>

              {stepList.length > 0 && (
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: '4px 5px',
                    fontSize: 'var(--fs-11, 11px)',
                    color: 'var(--text-2)',
                    lineHeight: 1.4,
                    marginTop: 2,
                  }}
                >
                  {stepList.map((st, idx) => (
                    <React.Fragment key={`${skill.id}_st_${idx}`}>
                      <span
                        style={{
                          padding: '1px 6px',
                          borderRadius: 5,
                          background: 'var(--surface-2, var(--surface))',
                          border: '1px solid var(--line)',
                          whiteSpace: 'nowrap',
                          maxWidth: '100%',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {`${idx + 1}.${st}`}
                      </span>
                      {idx < stepList.length - 1 && (
                        <ZwIcon name="chevron-right" size={10} />
                      )}
                    </React.Fragment>
                  ))}
                </div>
              )}

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginTop: 'auto',
                  paddingTop: 6,
                  borderTop: '1px solid var(--line)',
                  fontSize: 'var(--fs-11, 11px)',
                  color: 'var(--accent, var(--text-2))',
                  fontWeight: 500,
                }}
              >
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
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 6,
            marginBottom: 10,
          }}
          aria-label={isEn ? 'Locked characters and anchors' : '角色与场景锁角标签'}
        >
          <span
            style={{
              fontSize: 'var(--fs-11, 11px)',
              color: 'var(--text-3)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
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

      <div
        className="zw-grid9-matrix"
        data-testid="grid9-previs-matrix"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
          gap: 8,
          width: '100%',
          boxSizing: 'border-box',
        }}
      >
        {cells.map((cell) => {
          const mediaSrc = cell.imageUrl || (cell.imagePath ? toMediaUrl(cell.imagePath) : '');
          return (
            <div
              key={`g9_${cell.index}`}
              style={{
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: 4,
                minHeight: 74,
                padding: 7,
                minWidth: 0,
                borderRadius: 8,
                border: '1px solid var(--line)',
                background: 'var(--surface-2, var(--surface))',
                overflow: 'hidden',
                boxSizing: 'border-box',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                <span className="zw-mono" style={{ fontSize: 10, color: 'var(--text-3)' }}>
                  {String(cell.index).padStart(2, '0')}
                </span>
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 600,
                    color: 'var(--text-2)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {cell.shotType}
                </span>
              </div>
              {mediaSrc ? (
                <img
                  src={mediaSrc}
                  alt={`${cell.index} ${cell.shotType}`}
                  style={{
                    width: '100%',
                    height: 54,
                    objectFit: 'cover',
                    borderRadius: 5,
                    display: 'block',
                  }}
                />
              ) : (
                <div
                  style={{
                    flex: 1,
                    display: 'flex',
                    alignItems: 'center',
                    fontSize: 11,
                    lineHeight: 1.35,
                    color: 'var(--text-2)',
                  }}
                >
                  {cell.label || (isEn ? 'Framing preview' : '构图占位')}
                </div>
              )}
              {cell.camera && (
                <div
                  style={{
                    fontSize: 10,
                    color: 'var(--text-3)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {cell.camera}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="zw-plan-cost-note is-zero" style={{ marginTop: 10 }}>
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
