import React from 'react';
import { ACCENT_PRESETS, DEFAULT_THEME_ACCENT } from '../../styles/theme-tokens.js';
import { ZwIcon } from '../Icons.jsx';
import { BrandLockup, BrandTile } from '../BrandMark.jsx';
import { getFontSizeOptions, getStatusLegend } from './settings-shared.jsx';

export default function AppearancePage({ theme, onSaveUiPrefs, t: tProp, language = 'zh-CN' }) {
  const t = typeof tProp === 'function' ? tProp : (k) => k;
  const isEn = language === 'en-US';
  const fontSizeOptions = getFontSizeOptions(language);
  const statusLegend = getStatusLegend(language);
  return (
    <div>
      <h3>{t('settings.appearance.title')}</h3>
      <div className="sub">{t('settings.appearance.sub')}</div>

      <div className="zw-srow">
        <div className="l">
          <b>{t('settings.appearance.style')}</b>
          <span>{t('settings.appearance.styleDesc')}</span>
        </div>
        <div className="r">
          <div className="zw-seg">
            {[
              ['light', t('settings.appearance.light')],
              ['dark', t('settings.appearance.dark')],
              ['system', t('settings.appearance.system')],
            ].map(([m, label]) => (
              <button
                key={m}
                type="button"
                className={theme.mode === m ? 'on' : ''}
                onClick={() => onSaveUiPrefs?.({ themePrefs: { mode: m } })}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="zw-srow">
        <div className="l">
          <b>{t('settings.appearance.fontSize')}</b>
          <span>{t('settings.appearance.fontSizeDesc')}</span>
        </div>
        <div className="r">
          <div className="zw-seg">
            {fontSizeOptions.map((f) => (
              <button
                key={f.id}
                type="button"
                className={(theme.fontSize || 'standard') === f.id ? 'on' : ''}
                onClick={() => onSaveUiPrefs?.({ themePrefs: { fontSize: f.id } })}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="zw-srow">
        <div className="l">
          <b>{t('settings.appearance.accent')}</b>
          <span>{t('settings.appearance.accentDesc')}</span>
        </div>
        <div className="r">
          <div className="zw-swatches">
            {ACCENT_PRESETS.map((c) => (
              <button
                key={c.value}
                type="button"
                className={`zw-swatch-dot${(theme.accent || DEFAULT_THEME_ACCENT).toUpperCase() === c.value.toUpperCase() ? ' on' : ''}`}
                style={{ backgroundColor: c.value }}
                title={c.name}
                onClick={() => onSaveUiPrefs?.({ themePrefs: { accent: c.value } })}
              />
            ))}
          </div>
          <label className="zw-cpick" title={t('settings.appearance.accent')}>
            <input
              type="color"
              value={theme.accent || DEFAULT_THEME_ACCENT}
              onChange={(e) => onSaveUiPrefs?.({ themePrefs: { accent: e.target.value } })}
            />
            <span className="zw-mono zw-note">{theme.accent || DEFAULT_THEME_ACCENT}</span>
          </label>
        </div>
      </div>

      <h4>{isEn ? 'Status Indicators' : '状态指示色'}</h4>
      <div className="zw-legend2">
        {statusLegend.map((s) => (
          <span key={s.text}>
            <i className={s.cls} />
            {s.text}
          </span>
        ))}
      </div>

      <h4><ZwIcon name="layers" size={15} />{isEn ? 'Brand Identity (Opening)' : '品牌标志（全局唯一识别 · 开物 Opening）'}</h4>
      <div className="zw-brand-preview-card">
        <BrandTile size={44} />
        <div className="u-f1 u-minw0">
          <BrandLockup height={24} showMark={false} />
          <div className="zw-note u-mt4">
            {isEn
              ? 'Unified Opening vector identity across hero canvas, sidebar, and desktop installer.'
              : '主视觉、侧栏应用图标与桌面安装包图标已全局统一为「开物 (Opening)」字体轮廓矢量方案。'}
          </div>
        </div>
      </div>
    </div>
  );
}
