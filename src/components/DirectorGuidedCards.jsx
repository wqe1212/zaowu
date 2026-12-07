import React, { useState, useEffect, useMemo } from 'react';
import { ZwIcon } from './Icons.jsx';
import { toMediaUrl } from '../utils/output-format.js';
import {
  classifyDirectorError,
  formatAskResolvedSummary,
  formatProductionPlanCompactSummary,
} from '../../shared/director-ui-helpers.cjs';

export { classifyDirectorError, formatAskResolvedSummary };

// 按 interactionId 暂存未提交草稿，确保切换会话后再切回原会话时勾选与输入内容不丢失
const askDraftCache = new Map();
const planDraftCache = new Map();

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
    askDraftCache.set(interactionId, { selections, customText });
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
}) {
  const interactionId = card?.interactionId || '';
  const cachedDraft = interactionId ? planDraftCache.get(interactionId) : null;

  const [editingFeedback, setEditingFeedback] = useState(() => Boolean(cachedDraft?.editingFeedback));
  const [feedbackText, setFeedbackText] = useState(() => cachedDraft?.feedbackText || '');
  const [submitting, setSubmitting] = useState(false);
  const [detailExpanded, setDetailExpanded] = useState(false);

  useEffect(() => {
    const draft = interactionId ? planDraftCache.get(interactionId) : null;
    setEditingFeedback(Boolean(draft?.editingFeedback));
    setFeedbackText(draft?.feedbackText || '');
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
    planDraftCache.set(interactionId, { editingFeedback, feedbackText });
  }, [interactionId, card?.status, editingFeedback, feedbackText]);

  const shots = useMemo(() => normalizeShots(card?.shots), [card?.shots]);

  if (!card) return null;

  const status = card.status || 'pending';
  const isPending = status === 'pending';
  const enginesText = formatEnginesText(card.engines, card.enginesSummary);
  const zeroCost = Boolean(card.zeroCost ?? card.isZeroCost);
  const shotsEstSec = Number(card.shotsEstimatedDurationSec) || 0;
  const durationSource = card.durationSource
    || (typeof card.durationSec === 'number' && card.durationSec > 0 && shotsEstSec > 0 && card.durationSec !== shotsEstSec ? 'manual' : 'auto_estimated');
  const durationLabel = typeof card.durationSec === 'number' && card.durationSec > 0
    ? `${card.durationSec} 秒`
    : (card.duration || card.durationText || (shotsEstSec > 0 ? `${shotsEstSec} 秒` : ''));
  const durationSourceLabel = durationLabel
    ? (durationSource === 'manual' ? '已手动指定总时长' : '按分镜智能估算（支持随时修改）')
    : '';

  const handleApproveClick = async () => {
    if (!isPending || disabled || submitting || !onApprove) return;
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
    if (!isPending || disabled || submitting || !clean || !onRequestChanges) return;
    setSubmitting(true);
    try {
      clearInteractionDraft(interactionId);
      await onRequestChanges(clean);
    } finally {
      setSubmitting(false);
    }
  };

  const statusBadge = status === 'pending'
    ? { cls: 'acc', label: '待你拍板' }
    : status === 'approved'
      ? { cls: 'ok', label: '已批准开拍' }
      : status === 'revised' || status === 'free_text'
        ? { cls: 'warn', label: '已提修改意见' }
        : { cls: '', label: '已中止' };

  const compactSummary = formatProductionPlanCompactSummary(card);

  const renderPlanBody = () => (
    <div className="zw-guide-b">
      <div className="zw-plan-meta-grid">
        {card.positioning && (
          <div className="zw-plan-meta-item">
            <span>片子定位</span>
            <b>{card.positioning}</b>
          </div>
        )}
        {card.style && (
          <div className="zw-plan-meta-item">
            <span>视觉风格</span>
            <b>{card.style}</b>
          </div>
        )}
        {(durationLabel || card.aspectRatio) && (
          <div className="zw-plan-meta-item">
            <span>规格与时长</span>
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
            <span>将动用引擎</span>
            <b>{enginesText}</b>
          </div>
        )}
      </div>

      <div className={`zw-plan-cost-note${zeroCost ? ' is-zero' : ''}`}>
        <ZwIcon name={zeroCost ? 'shield-check' : 'cpu'} size={14} />
        <span>
          {card.costNotice
            || (zeroCost
              ? '零成本本机渲染：无需外接生图或视频模型，直接通过本机高清动效与语音合成 1080P 有声 MP4 成片。'
              : '本次制作将调用已配置的外接媒体模型算力，关键调用会按当前授权模式把控。')}
        </span>
      </div>

      {shots.length > 0 && (
        <div className="zw-plan-shots">
          <div className="zw-plan-shots-h">
            <span>分镜梗概（共 {shots.length} 镜）</span>
          </div>
          <div className="zw-plan-shots-list">
            {shots.map((shot, idx) => (
              <div key={`${shot.no}_${idx}`} className="zw-plan-shot-row">
                <span className="zw-plan-shot-no zw-mono">
                  {String(shot.no).padStart(2, '0')}
                </span>
                <div className="u-minw0 u-f1">
                  <div className="zw-plan-shot-t">
                    <b>{shot.title}</b>
                    {shot.camera && <span className="zw-badge">{shot.camera}</span>}
                    {shot.durationSec > 0 && (
                      <span className="zw-mono u-fs11 u-c3">{shot.durationSec}s</span>
                    )}
                  </div>
                  {shot.detail && <div className="zw-plan-shot-d">{shot.detail}</div>}
                  {shot.narration && (
                    <div className="zw-plan-shot-vo">旁白：{shot.narration}</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {card.notes && card.summary && card.notes !== card.summary && (
        <div className="u-fs12 u-c3 u-lh15">备注：{card.notes}</div>
      )}

      {isPending && editingFeedback && (
        <div className="zw-plan-fb-box">
          <div className="u-flex u-ac u-g6 u-wrap">
            <span className="u-fs12 u-c3">快捷指定时长：</span>
            {[
              { label: '15 秒', hint: '请将总时长手动指定为 15 秒并精简分镜' },
              { label: '30 秒', hint: '请将总时长手动指定为 30 秒调整节奏' },
              { label: '60 秒', hint: '请将总时长手动指定为 60 秒扩展细节' },
              { label: '按分镜智能估算', hint: '请取消固定时长，改为按分镜内容智能估算总时长' },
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
            placeholder="输入你的修改意见，例如：把节奏加快到 30 秒，第 2 镜突出产品特写…"
            onChange={(e) => setFeedbackText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && feedbackText.trim()) {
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
              收起
            </button>
            <button
              type="button"
              className="zw-btn sm pri"
              disabled={disabled || submitting || !feedbackText.trim()}
              onClick={handleFeedbackSubmit}
            >
              <ZwIcon name="send" size={13} />
              <span>{submitting ? '提交中…' : '提交修改意见'}</span>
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
          <b>{card.title || card.filmTitle || '拍摄制作计划'}</b>
          <div className="zw-guide-sub">
            {card.summary || card.notes || '请核对片名、定位、风格、分镜与引擎方案，确认后立即开拍'}
          </div>
        </div>
        <div className="u-flex u-ac u-g6 u-wrap">
          <span className={`zw-badge ${zeroCost ? 'ok' : 'warn'}`}>
            {zeroCost ? '零成本 · 本机出片' : '将动用外接模型'}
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
          <span>在下方主输入框直接打字也将自动视为本计划的修改意见</span>
        </span>
        <div className="u-flex u-ac u-g8 u-wrap">
          <button
            type="button"
            className="zw-btn sm"
            disabled={disabled || submitting}
            onClick={() => setEditingFeedback((v) => !v)}
          >
            <ZwIcon name="square-pen" size={13} />
            <span>输入修改意见</span>
          </button>
          <button
            type="button"
            className="zw-btn sm pri"
            disabled={disabled || submitting}
            onClick={handleApproveClick}
          >
            <ZwIcon name="play" size={13} />
            <span>{submitting ? '启动中…' : '批准开拍并执行'}</span>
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
