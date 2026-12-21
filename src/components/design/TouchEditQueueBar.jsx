import React, { useState, useEffect, useCallback } from 'react';
import { ZwIcon } from '../Icons.jsx';
import liveArtifactContractMod from '../../../shared/live-artifact-contract.cjs';

const lac = liveArtifactContractMod?.default || liveArtifactContractMod || {};
const { normalizeTouchEditQueueItem, normalizePinnedAnnotation } = lac;

function makePin(raw, idx) {
  if (typeof normalizePinnedAnnotation === 'function') {
    return normalizePinnedAnnotation(raw, idx);
  }
  return {
    id: `pin_${Date.now()}_${idx}`,
    dataZwId: raw.dataZwId || '',
    selector: raw.selector || '',
    label: String(raw.label || raw.textPreview || `批注 #${idx + 1}`).slice(0, 80),
    comment: String(raw.comment || '').trim(),
    xPct: Number.isFinite(Number(raw.xPct)) ? Number(raw.xPct) : 50,
    yPct: Number.isFinite(Number(raw.yPct)) ? Number(raw.yPct) : 50,
    resolved: Boolean(raw.resolved),
    createdAt: new Date().toISOString(),
  };
}

function makeQueueItem(raw, idx) {
  if (typeof normalizeTouchEditQueueItem === 'function') {
    return normalizeTouchEditQueueItem(raw, idx);
  }
  return {
    id: `teq_${Date.now()}_${idx}`,
    artifactId: raw.artifactId || '',
    dataZwId: raw.dataZwId || '',
    selector: raw.selector || '',
    label: String(raw.label || raw.selector || `区域 ${idx + 1}`).slice(0, 80),
    instruction: String(raw.instruction || '').trim(),
    textPatch: raw.textPatch !== undefined ? String(raw.textPatch) : '',
    stylePatch: raw.stylePatch || null,
    rect: raw.rect || null,
    status: 'queued',
    createdAt: new Date().toISOString(),
  };
}

/**
 * 可视化锚点批注（Pinned Review Annotations）与局部点选修改队列（Add to Queue）。
 * 支持多点编号图钉同步至预览 iframe，并原子应用修改队列锁定其余版面。
 */
export default function TouchEditQueueBar({
  artifactId = '',
  pickedElement = null,
  pins = [],
  queueItems = [],
  busy = false,
  onClearPicked,
  onAddPin,
  onTogglePinResolved,
  onRemovePin,
  onHighlightElement,
  onAddToQueue,
  onRemoveQueueItem,
  onClearQueue,
  onApplyQueue,
  onSyncPins,
}) {
  const [noteInput, setNoteInput] = useState('');
  const [textPatchInput, setTextPatchInput] = useState('');
  const [expandedTab, setExpandedTab] = useState(''); // '' | 'queue' | 'pins'
  const [applying, setApplying] = useState(false);

  // 将批注列表实时同步到 iframe 编号图钉
  useEffect(() => {
    onSyncPins?.(pins);
  }, [pins, onSyncPins]);

  // 选中新元素时预填现有文案便于快速改字
  const pickedKey = `${pickedElement?.dataZwId || ''}::${pickedElement?.selector || ''}`;
  const pickedPreview = pickedElement?.textPreview || '';
  useEffect(() => {
    if (pickedKey !== '::') {
      setNoteInput('');
      setTextPatchInput(pickedPreview);
    }
  }, [pickedKey, pickedPreview]);

  const unresolvedPinCount = pins.filter((p) => !p.resolved).length;
  const queuedCount = queueItems.filter((it) => it.status !== 'applied').length;

  const handleCreatePin = useCallback(() => {
    if (!pickedElement) return;
    const comment = noteInput.trim() || `请复查「${pickedElement.textPreview || pickedElement.selector}」`;
    const nextPin = makePin({
      dataZwId: pickedElement.dataZwId || '',
      selector: pickedElement.selector || '',
      label: pickedElement.textPreview || pickedElement.selector || `批注 #${pins.length + 1}`,
      comment,
      xPct: pickedElement.xPct ?? 50,
      yPct: pickedElement.yPct ?? 50,
      resolved: false,
    }, pins.length);
    onAddPin?.(nextPin);
    setNoteInput('');
    setTextPatchInput('');
    setExpandedTab('pins');
    onClearPicked?.();
  }, [pickedElement, noteInput, pins.length, onAddPin, onClearPicked]);

  const handleCreateQueueItem = useCallback(() => {
    if (!pickedElement) return;
    const trimmedText = textPatchInput.trim();
    const originalPreview = String(pickedElement.textPreview || '').trim();
    const hasTextChange = Boolean(trimmedText && trimmedText !== originalPreview);
    const instruction = noteInput.trim() || (hasTextChange ? `将文案替换为「${trimmedText}」` : '优化此区域视觉细节');
    const item = makeQueueItem({
      artifactId,
      dataZwId: pickedElement.dataZwId || '',
      selector: pickedElement.selector || '',
      label: originalPreview || pickedElement.selector || `区域 ${queueItems.length + 1}`,
      instruction,
      textPatch: hasTextChange ? trimmedText : '',
      rect: {
        xPct: pickedElement.xPct ?? 50,
        yPct: pickedElement.yPct ?? 50,
      },
      status: 'queued',
    }, queueItems.length);
    onAddToQueue?.(item);
    setNoteInput('');
    setTextPatchInput('');
    setExpandedTab('queue');
    onClearPicked?.();
  }, [pickedElement, textPatchInput, noteInput, artifactId, queueItems.length, onAddToQueue, onClearPicked]);

  const handleApplyAll = useCallback(async () => {
    const pending = queueItems.filter((it) => it.status !== 'applied');
    if (pending.length === 0 || busy || applying) return;
    setApplying(true);
    try {
      await onApplyQueue?.(pending);
    } finally {
      setApplying(false);
    }
  }, [queueItems, busy, applying, onApplyQueue]);

  return (
    <div className="zw-ds-teq-bar" data-testid="touch-edit-queue-bar">
      {/* 选中元素的快捷入队 / 批注栏 */}
      {pickedElement && (
        <div className="zw-ds-teq-picker-row">
          <span className="zw-ds-teq-target" title={pickedElement.selector || pickedElement.dataZwId}>
            <ZwIcon name="crosshair" size={12} />
            <b>{pickedElement.textPreview || pickedElement.selector || '已选元素'}</b>
          </span>
          <input
            type="text"
            className="zw-ds-mini-input zw-ds-teq-input"
            placeholder="输入修改指令或批注说明…"
            value={noteInput}
            onChange={(e) => setNoteInput(e.target.value)}
            aria-label="点选修改指令或批注说明"
          />
          <input
            type="text"
            className="zw-ds-mini-input zw-ds-teq-input-sm"
            placeholder="替换文案（可选）"
            value={textPatchInput}
            onChange={(e) => setTextPatchInput(e.target.value)}
            aria-label="替换文案"
          />
          <div className="zw-ds-teq-picker-btns">
            <button
              type="button"
              className="zw-btn sm ghost"
              onClick={handleCreatePin}
              data-testid="teq-add-pin-btn"
            >
              <ZwIcon name="plus" size={12} />
              <span>加入批注 (Pin)</span>
            </button>
            <button
              type="button"
              className="zw-btn sm pri"
              onClick={handleCreateQueueItem}
              data-testid="teq-add-queue-btn"
            >
              <ZwIcon name="list-checks" size={12} />
              <span>加入队列 (Add to Queue)</span>
            </button>
            <button
              type="button"
              className="zw-ds-icon-btn"
              onClick={onClearPicked}
              aria-label="取消当前点选"
            >
              <ZwIcon name="x" size={13} />
            </button>
          </div>
        </div>
      )}

      {/* 紧凑汇总状态栏 */}
      <div className="zw-ds-teq-summary">
        <div className="zw-ds-teq-tabs">
          <button
            type="button"
            className={`zw-ds-teq-pill${expandedTab === 'queue' ? ' is-on' : ''}`}
            onClick={() => setExpandedTab((t) => (t === 'queue' ? '' : 'queue'))}
          >
            <ZwIcon name="list-checks" size={12} />
            <span>修改队列 {queuedCount > 0 ? `(${queuedCount})` : `(${queueItems.length})`}</span>
          </button>
          <button
            type="button"
            className={`zw-ds-teq-pill${expandedTab === 'pins' ? ' is-on' : ''}`}
            onClick={() => setExpandedTab((t) => (t === 'pins' ? '' : 'pins'))}
          >
            <ZwIcon name="crosshair" size={12} />
            <span>锚点批注 {pins.length > 0 ? `(${unresolvedPinCount}/${pins.length})` : '(0)'}</span>
          </button>
        </div>

        <div className="zw-ds-teq-actions">
          {queueItems.length > 0 && (
            <button
              type="button"
              className="zw-btn sm ghost"
              disabled={busy || applying}
              onClick={onClearQueue}
            >
              清空
            </button>
          )}
          <button
            type="button"
            className="zw-btn sm pri"
            disabled={queuedCount === 0 || busy || applying}
            onClick={handleApplyAll}
            data-testid="teq-apply-queue-btn"
          >
            <ZwIcon name="check" size={12} />
            <span>{applying ? '正在应用…' : `原子应用队列${queuedCount > 0 ? ` (${queuedCount})` : ''}`}</span>
          </button>
        </div>
      </div>

      {/* 展开的修改队列清单 */}
      {expandedTab === 'queue' && (
        <div className="zw-ds-teq-list">
          {queueItems.length === 0 ? (
            <small className="zw-ds-muted">开启「点选改稿」点击画布元素，可将多处局部修改先加入队列，再一次性原子应用并锁定其余版面。</small>
          ) : (
            queueItems.map((item, idx) => (
              <div key={item.id} className={`zw-ds-teq-item is-${item.status || 'queued'}`}>
                <button
                  type="button"
                  className="zw-ds-teq-idx"
                  onClick={() => onHighlightElement?.({ dataZwId: item.dataZwId, selector: item.selector })}
                  title="在画布中高亮定位"
                >
                  {idx + 1}
                </button>
                <div className="zw-ds-teq-item-main">
                  <b>{item.label || item.selector}</b>
                  <span>{item.instruction}{item.textPatch ? ` → 「${item.textPatch}」` : ''}</span>
                </div>
                <span className={`zw-ds-teq-status is-${item.status || 'queued'}`}>
                  {item.status === 'applied' ? '已应用' : (item.status === 'failed' ? '失败' : '待应用')}
                </span>
                <button
                  type="button"
                  className="zw-ds-icon-btn"
                  onClick={() => onRemoveQueueItem?.(item.id)}
                  aria-label="移除队列项"
                >
                  <ZwIcon name="trash-2" size={12} />
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {/* 展开的锚点批注清单 */}
      {expandedTab === 'pins' && (
        <div className="zw-ds-teq-list">
          {pins.length === 0 ? (
            <small className="zw-ds-muted">暂无锚点批注。点选元素后点击「加入批注 (Pin)」，编号图钉会实时同步至预览画布。</small>
          ) : (
            pins.map((pin, idx) => (
              <div key={pin.id} className={`zw-ds-teq-item${pin.resolved ? ' is-resolved' : ''}`}>
                <button
                  type="button"
                  className="zw-ds-teq-idx"
                  onClick={() => onHighlightElement?.({ dataZwId: pin.dataZwId, selector: pin.selector })}
                  title="点击定位到画布图钉"
                >
                  {idx + 1}
                </button>
                <div className="zw-ds-teq-item-main">
                  <b>{pin.label || pin.selector}</b>
                  <span>{pin.comment}</span>
                </div>
                <button
                  type="button"
                  className="zw-btn sm ghost"
                  onClick={() => onTogglePinResolved?.(pin.id)}
                >
                  {pin.resolved ? '重开' : '已解决'}
                </button>
                <button
                  type="button"
                  className="zw-ds-icon-btn"
                  onClick={() => onRemovePin?.(pin.id)}
                  aria-label="删除批注"
                >
                  <ZwIcon name="trash-2" size={12} />
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
