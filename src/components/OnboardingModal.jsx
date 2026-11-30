import React, { useEffect } from 'react';
import { TIER_PRESETS } from '../constants.js';
import { BrandTile } from './BrandMark.jsx';
import { ZwIcon } from './Icons.jsx';
import { usePresence } from '../hooks/usePresence.js';

const TIER_ICONS = {
  lite: 'user-round',
  pro: 'zw-expert',
  enterprise: 'users',
};

export default function OnboardingModal({ open, currentTier, onSelectTier, onOpenBlocks, onDismiss }) {
  const { mounted, state } = usePresence(open, 170);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[role="alertdialog"]')) return;
        e.preventDefault();
        e.stopPropagation();
        onDismiss?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onDismiss]);

  if (!mounted) return null;

  return (
    <div className="zw-ov" data-state={state} role="dialog" aria-modal="true" aria-label="选择你的工作台模式" onClick={onDismiss}>
      <div className="zw-big" data-state={state} onClick={(e) => e.stopPropagation()}>
        <div className="zw-big-h">
          <BrandTile size={28} />
          <b>选择你的工作台模式</b>
          <span>选择最顺手的工作台模式进入，随时可一键切换或自由拼装</span>
          <span className="sp" />
          <button type="button" className="zw-ib" onClick={onDismiss} title="保持当前视图先浏览">
            <ZwIcon name="x" size={18} />
          </button>
        </div>

        <div className="zw-big-b u-flex u-col u-jc">
          <div className="zw-tier">
            {['lite', 'pro', 'enterprise'].map((key) => {
              const preset = TIER_PRESETS[key];
              const isCurrent = (currentTier || 'pro') === key;
              return (
                <div
                  key={key}
                  className={`zw-tier-card${isCurrent ? ' on' : ''}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectTier?.(key)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectTier?.(key);
                    }
                  }}
                >
                  <ZwIcon name={TIER_ICONS[key] || 'sparkles'} size={22} />
                  <span className={`zw-badge${key === 'pro' ? ' acc' : ''}`}>{preset.badge}</span>
                  <b>{preset.name}</b>
                  <p style={{ color: 'var(--text-2)', fontSize: 'var(--fs-12)' }}>{preset.subtitle}</p>
                  <p className="u-f1">{preset.description}</p>
                  <button
                    type="button"
                    className={`zw-btn sm${key === 'pro' || isCurrent ? ' pri' : ''} u-mt8`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectTier?.(key);
                    }}
                  >
                    进入此工作台 →
                  </button>
                </div>
              );
            })}
          </div>

          <div className="u-flex u-ac u-g10 u-mt22 u-wrap">
            <span style={{ marginRight: 'auto', fontSize: 'var(--fs-12)', color: 'var(--text-3)' }}>
              造物全部功能永久开源免费；选定档位只调整默认界面简洁度，不限制任何功能。
            </span>
            <button type="button" className="zw-btn ghost" onClick={onDismiss}>
              保持当前视图先浏览
            </button>
            <button type="button" className="zw-btn" onClick={onOpenBlocks}>
              <ZwIcon name="layout-grid" size={14} />
              我要自己挑功能积木拼界面
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
