import React from 'react';
import { Handle, Position } from '@xyflow/react';
import { NODE_KIND_META } from '../constants.js';
import { ZwIcon } from './Icons.jsx';

const KIND_ICON_MAP = {
  input: 'text-cursor-input',
  data: 'book-open',
  llm: 'brain',
  image: 'image',
  video: 'video',
  motion: 'clapperboard',
  tts: 'audio-lines',
  compose: 'clapperboard',
  review: 'clipboard-check',
};

const KIND_VAR = {
  input: 'var(--k-input)',
  data: 'var(--k-data)',
  llm: 'var(--k-llm)',
  image: 'var(--k-image)',
  video: 'var(--k-video)',
  motion: 'var(--k-video)',
  tts: 'var(--k-tts)',
  compose: 'var(--k-compose)',
  review: 'var(--gate)',
};

const STATUS_LABELS = {
  running: ['运行中…', 'Running…'],
  waiting_review: ['待你拍板', 'Waiting for you'],
  done: ['已完成', 'Done'],
  error: ['异常', 'Error'],
  stale: ['需重跑', 'Needs rerun'],
};

function SopNode({ id, data, selected }) {
  const isEn = typeof document !== 'undefined' && document.documentElement.lang === 'en-US';
  const tr = (zh, en) => (isEn ? en : zh);
  const kind = data.kind || 'llm';
  const meta = NODE_KIND_META[kind] || NODE_KIND_META.llm;
  const roleTitle = (data.roleLabel && String(data.roleLabel).trim()) || (isEn ? meta.labelEn : meta.label);
  const hasSlot = data.slot && data.slot !== 'none';
  const boundModel = hasSlot ? data.boundModel : null;
  const engineHint = hasSlot
    ? (boundModel || (kind === 'tts' ? tr('内置中文语音', 'Built-in voice') : tr('本地智能引擎', 'Local engine')))
    : tr('本地管线', 'Local pipeline');

  const status = data.runStatus || '';
  const statusCls = status === 'running'
    ? 's-run'
    : status === 'waiting_review'
      ? 's-wait'
      : status === 'error'
        ? 's-fail'
        : '';

  const stepLabel = data.stepIndex !== undefined
    ? String(data.stepIndex + 1).padStart(2, '0')
    : '';

  const colorToken = KIND_VAR[kind] || 'var(--k-llm)';
  const iconName = KIND_ICON_MAP[kind] || 'brain';

  const ioSummary = data.previewCaption
    ? data.previewCaption
    : (data.hasOutput ? tr('已产出本轮结果', 'Output ready') : (isEn ? `${Array.isArray(data.outputSchema) ? data.outputSchema.length : 0} output fields` : `${Array.isArray(data.outputSchema) ? data.outputSchema.length : 0} 项产出`));

  return (
    <div
      className={`zw-wf${selected ? ' is-sel' : ''}${statusCls ? ` ${statusCls}` : ''}${data.locked ? ' is-lock' : ''}`}
    >
      {data.locked && (
        <span className="zw-wf-gate is-lock" title={tr('产物已锁定，整体重跑时保持不变', 'Output locked; kept during a full rerun')}>
          <ZwIcon name="lock" size={10} />
          <span>{tr('已锁定', 'Locked')}</span>
        </span>
      )}
      {data.requiresReview && (
        <span className="zw-wf-gate" title={tr('执行到此步骤将暂停等待人工确认', 'Pauses here for human confirmation')}>
          <ZwIcon name="clipboard-check" size={10} />
          <span>{tr('人工卡点', 'Review gate')}</span>
        </span>
      )}

      <Handle type="target" position={Position.Left} className="mac-handle mac-handle-semantic" />

      <div className="zw-wf-top">
        <span
          className="zw-wf-ic"
          style={{
            color: colorToken,
            background: `color-mix(in srgb, ${colorToken} 14%, transparent)`,
          }}
        >
          <ZwIcon name={iconName === 'text-cursor-input' ? 'type' : iconName} size={15} />
        </span>

        <div className="zw-wf-tt">
          <b>{data.title || tr('未命名步骤', 'Untitled step')}</b>
          <span>{roleTitle} · {engineHint}</span>
        </div>

        {stepLabel && (
          <span className="zw-mono zw-num u-fs11 u-c3">
            {stepLabel}
          </span>
        )}
      </div>

      <div className="zw-wf-ft">
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            flexShrink: 0,
            color: status === 'done'
              ? 'var(--ok)'
              : status === 'running'
                ? 'var(--accent)'
                : status === 'waiting_review'
                  ? 'var(--gate)'
                  : status === 'error'
                    ? 'var(--err)'
                    : status === 'stale'
                      ? 'var(--warn)'
                      : 'var(--text-3)',
          }}
        >
          <ZwIcon
            name={status === 'done'
              ? 'circle-check'
              : status === 'running'
                ? 'loader-circle'
                : status === 'waiting_review'
                  ? 'clipboard-check'
                  : status === 'error'
                    ? 'circle-x'
                    : 'circle-dashed'}
            size={12}
            className={status === 'running' ? 'zw-spin' : ''}
          />
          <span>{(STATUS_LABELS[status] && STATUS_LABELS[status][isEn ? 1 : 0]) || tr('未开始', 'Not started')}</span>
        </span>

        <span
          title={ioSummary}
          style={{
            flex: 1,
            minWidth: 0,
            textAlign: 'right',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            color: data.previewCaption ? 'var(--text-2)' : 'var(--text-3)',
          }}
        >
          {ioSummary}
        </span>

        {typeof data.onQuickRerun === 'function' && (
          <button
            type="button"
            className="zw-ib nodrag"
            style={{ width: 20, height: 20, borderRadius: 5 }}
            title={data.isWorkflowRunning ? tr('工作流运行中，暂不可重跑', 'Workflow running; rerun disabled') : tr('从此步骤重跑', 'Rerun from this step')}
            disabled={Boolean(data.isWorkflowRunning)}
            onClick={(e) => {
              e.stopPropagation();
              if (data.isWorkflowRunning) return;
              data.onQuickRerun(id);
            }}
          >
            <ZwIcon name="refresh-cw" size={11} />
          </button>
        )}
      </div>

      <Handle type="source" position={Position.Right} className="mac-handle mac-handle-semantic" />
    </div>
  );
}

export default React.memo(SopNode);
