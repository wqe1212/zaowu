import React, { useEffect } from 'react';
import { BrandTile } from './BrandMark.jsx';
import { ZwIcon } from './Icons.jsx';
import { usePresence } from '../hooks/usePresence.js';
import { useI18n } from '../hooks/useI18n.js';

const TIER_ICONS = {
  lite: 'user-round',
  pro: 'zw-expert',
  enterprise: 'users',
};

export default function OnboardingModal({ open, currentTier, onSelectTier, onOpenBlocks, onDismiss, language = 'zh-CN' }) {
  const { mounted, state } = usePresence(open, 170);
  const { t } = useI18n(language);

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
    <div className="zw-ov" data-state={state} role="dialog" aria-modal="true" aria-label={t('onboarding.tierPickTitle')} onClick={onDismiss}>
      <div className="zw-big" data-state={state} onClick={(e) => e.stopPropagation()}>
        <div className="zw-big-h">
          <BrandTile size={28} />
          <b>{t('onboarding.tierPickTitle')}</b>
          <span>{t('onboarding.tierPickSub')}</span>
          <span className="sp" />
          <button type="button" className="zw-ib" onClick={onDismiss} title={t('onboarding.tierKeep')}>
            <ZwIcon name="x" size={18} />
          </button>
        </div>

        <div className="zw-big-b u-flex u-col u-jc">
          <div className="zw-tier">
            {['lite', 'pro', 'enterprise'].map((key) => {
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
                  <span className={`zw-badge${key === 'pro' ? ' acc' : ''}`}>{t(`tier.${key}.badge`)}</span>
                  <b>{t(`tier.${key}.name`)}</b>
                  <p style={{ color: 'var(--text-2)', fontSize: 'var(--fs-12)' }}>{t(`tier.${key}.subtitle`)}</p>
                  <p className="u-f1">{t(`tier.${key}.description`)}</p>
                  <button
                    type="button"
                    className={`zw-btn sm${key === 'pro' || isCurrent ? ' pri' : ''} u-mt8`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectTier?.(key);
                    }}
                  >
                    {t('onboarding.tierEnter')}
                  </button>
                </div>
              );
            })}
          </div>

          <div className="u-flex u-ac u-g10 u-mt22 u-wrap">
            <span style={{ marginRight: 'auto', fontSize: 'var(--fs-12)', color: 'var(--text-3)' }}>
              {t('onboarding.tierNote')}
            </span>
            <button type="button" className="zw-btn ghost" onClick={onDismiss}>
              {t('onboarding.tierKeep')}
            </button>
            <button type="button" className="zw-btn" onClick={onOpenBlocks}>
              <ZwIcon name="layout-grid" size={14} />
              {t('onboarding.tierCustomize')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
