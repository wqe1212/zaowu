import { useMemo, useCallback, useEffect, useRef } from 'react';
import { DEFAULT_THEME_ACCENT } from '../styles/theme-tokens.js';
import { TIER_PRESETS } from '../constants.js';
import { FONT_SCALE_MAP } from '../app/flow-helpers.js';

export function useAppearance({ appState, setAppState, hasElectron, showToast }) {
  const slotsRef = useRef({});

  const uiPrefs = useMemo(() => appState?.uiPrefs || {
    tier: 'pro',
    onboarded: true,
    language: 'zh-CN',
    muteHints: false,
    dismissedHints: [],
    blocks: TIER_PRESETS.pro.blocks,
    themePrefs: { mode: 'light', accent: DEFAULT_THEME_ACCENT, fontSize: 'standard' },
    agentPrefs: { permissionMode: 'auto', thinkingDisplay: 'collapsed', translateThinkingToZh: true, pulseEffect: false, useRouterWorker: true, devSourceMode: false, sourceRepoDir: '' },
    ideLayout: { layoutMode: 'centered', autoSlideCanvas: true, startupView: 'last', sidebarOpen: false },
    magicCube: { enabled: false, items: [], recipes: [] },
    userProfile: { name: '', role: '', globalRules: '' },
  }, [appState?.uiPrefs]);

  const slots = useMemo(() => appState?.slots || {}, [appState?.slots]);
  slotsRef.current = slots;
  const blocks = useMemo(() => uiPrefs.blocks || TIER_PRESETS.pro.blocks, [uiPrefs.blocks]);
  const themePrefs = useMemo(() => uiPrefs.themePrefs || { mode: 'light', accent: DEFAULT_THEME_ACCENT, fontSize: 'standard' }, [uiPrefs.themePrefs]);
  const ideLayout = useMemo(() => uiPrefs.ideLayout || { layoutMode: 'centered', autoSlideCanvas: true, startupView: 'last' }, [uiPrefs.ideLayout]);
  const isTriMode = false;

  const updateUiPrefs = useCallback(async (patch) => {
    if (!hasElectron || !window.zaowuAPI.saveUiPrefs) return null;
    const nextState = await window.zaowuAPI.saveUiPrefs(patch);
    setAppState(nextState);
    return nextState;
  }, [hasElectron, setAppState]);

  // 同步昼夜模式、强调色与字号缩放至全局 CSS Variables 与标题栏覆层
  useEffect(() => {
    const syncAppearance = () => {
      let resolved = themePrefs.mode || 'light';
      if (resolved === 'system' && window.matchMedia) {
        resolved = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      }
      document.documentElement.setAttribute('data-theme', resolved);

      const accentVal = (themePrefs.accent || '').trim();
      if (accentVal && accentVal.toUpperCase() !== DEFAULT_THEME_ACCENT) {
        document.documentElement.style.setProperty('--accent', accentVal);
        document.documentElement.style.setProperty('--accent-soft', `color-mix(in srgb, ${accentVal} 12%, transparent)`);
        document.documentElement.style.setProperty('--accent-ring', `color-mix(in srgb, ${accentVal} 28%, transparent)`);
      } else {
        document.documentElement.style.removeProperty('--accent');
        document.documentElement.style.removeProperty('--accent-soft');
        document.documentElement.style.removeProperty('--accent-ring');
      }

      const fsScale = FONT_SCALE_MAP[themePrefs.fontSize] || '1';
      document.documentElement.style.setProperty('--fs-scale', fsScale);
      const prefLang = String(uiPrefs?.language || '');
      const effectiveLang = prefLang === 'system'
        ? (/^en/i.test((typeof navigator !== 'undefined' && navigator.language) || '') ? 'en-US' : 'zh-CN')
        : (prefLang === 'en-US' ? 'en-US' : 'zh-CN');
      document.documentElement.lang = effectiveLang;

      if (hasElectron && window.zaowuAPI?.setWindowThemeOverlay) {
        window.zaowuAPI.setWindowThemeOverlay({ theme: resolved, dark: resolved === 'dark' });
      }
    };
    syncAppearance();
    if (themePrefs.mode === 'system' && window.matchMedia) {
      const mql = window.matchMedia('(prefers-color-scheme: dark)');
      mql.addEventListener?.('change', syncAppearance);
      return () => mql.removeEventListener?.('change', syncAppearance);
    }
    return undefined;
  }, [hasElectron, uiPrefs?.language, themePrefs.mode, themePrefs.accent, themePrefs.fontSize]);

  const handleToggleTheme = useCallback(() => {
    const currentResolved = themePrefs.mode === 'system'
      ? (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : (themePrefs.mode || 'light');
    const next = currentResolved === 'dark' ? 'light' : 'dark';
    updateUiPrefs({ themePrefs: { mode: next } });
    showToast(`已切换为「${next === 'dark' ? '沉浸暗夜' : '清透浅色'}」模式`, 'ok');
  }, [themePrefs.mode, updateUiPrefs, showToast]);

  return {
    uiPrefs,
    slots,
    slotsRef,
    blocks,
    themePrefs,
    ideLayout,
    isTriMode,
    updateUiPrefs,
    handleToggleTheme,
  };
}
