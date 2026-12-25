import React from 'react';
import { ZwIcon } from '../Icons.jsx';
import { ZwSelect } from '../ui/index.js';

/**
 * SOP 流程运行参数弹窗（从 DirectorPanel.jsx 拆出以瘦身主组件）。
 */
function SopParamsModal({
  presence,
  sop,
  sopInputList,
  inputs,
  paramsSavedTip,
  callEstimate,
  t,
  onClose,
  onInputsChange,
  onSetSavedTip,
  onStartRun,
}) {
  if (!presence?.mounted) return null;

  return (
    <div className="zw-ov" data-state={presence.state} onClick={onClose}>
      <div
        className="zw-big zw-sop-params-modal"
        data-state={presence.state}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="zw-big-h">
          <ZwIcon name="sliders-horizontal" size={16} />
          <b>{t('director.sopInputsTitle', { n: sopInputList.length })}</b>
          <span>{sop?.meta?.name || t('director.noSopBound')}</span>
          <span className="sp" />
          <button type="button" className="zw-btn sm ghost" onClick={onClose}>
            {t('director.collapse')}
          </button>
        </div>
        <div className="zw-big-b u-grid u-g14">
          {sopInputList.length === 0 ? (
            <div className="u-c3 u-fs13">{t('director.sopNoParams')}</div>
          ) : (
            sopInputList.map((f) => (
              <div key={f.key}>
                <label className="u-block u-fs12 u-c3 u-mb5">
                  {f.label}
                  {f.required && <span className="zw-sop-req">{t('director.required')}</span>}
                </label>
                {f.type === 'select' && Array.isArray(f.options) ? (
                  <ZwSelect
                    ariaLabel={f.label || f.key}
                    value={inputs?.[f.key] ?? f.default ?? ''}
                    onValueChange={(nextVal) => {
                      onSetSavedTip(false);
                      onInputsChange?.({ ...inputs, [f.key]: nextVal });
                    }}
                    options={f.options.map((o) => ({ value: o, label: o }))}
                  />
                ) : f.type === 'textarea' ? (
                  <textarea
                    className="zw-ta"
                    value={inputs?.[f.key] ?? f.default ?? ''}
                    placeholder={f.placeholder || ''}
                    onChange={(e) => {
                      onSetSavedTip(false);
                      onInputsChange?.({ ...inputs, [f.key]: e.target.value });
                    }}
                  />
                ) : (
                  <input
                    type="text"
                    className="zw-inp"
                    value={inputs?.[f.key] ?? f.default ?? ''}
                    placeholder={f.placeholder || ''}
                    onChange={(e) => {
                      onSetSavedTip(false);
                      onInputsChange?.({ ...inputs, [f.key]: e.target.value });
                    }}
                  />
                )}
              </div>
            ))
          )}

          <div className="u-flex u-ac u-wrap u-g10">
            <button type="button" className="zw-btn sm" onClick={() => onSetSavedTip(true)}>
              {t('director.saveParams')}
            </button>
            {onStartRun && sop && (
              <button
                type="button"
                className="zw-btn sm pri"
                onClick={() => {
                  onSetSavedTip(true);
                  onClose();
                  onStartRun('', sop, inputs);
                }}
              >
                <ZwIcon name="play" size={13} />
                <span>{t('director.startWorkflow')}</span>
              </button>
            )}
            {callEstimate && (
              <span className="u-fs12 u-c2" title={t('director.estimateTitle')}>
                {callEstimate.summaryText}
              </span>
            )}
          </div>
          <div className={`zw-sop-params-tip${paramsSavedTip ? ' is-saved' : ''}`}>
            {paramsSavedTip ? t('director.paramsSaved') : t('director.paramsHint')}
          </div>
        </div>
      </div>
    </div>
  );
}

export default React.memo(SopParamsModal);
