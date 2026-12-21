import React, { useState, useEffect, useCallback, useRef } from 'react';
import { usePresence } from '../hooks/usePresence.js';
import { useI18n } from '../hooks/useI18n.js';
import { DEFAULT_THEME_ACCENT } from '../styles/theme-tokens.js';
import { ZwIcon } from './Icons.jsx';
import { getNavGroups } from './settings/settings-shared.jsx';
import GeneralPage from './settings/GeneralPage.jsx';
import AppearancePage from './settings/AppearancePage.jsx';
import LayoutCubePage from './settings/LayoutCubePage.jsx';
import ShortcutsPage from './settings/ShortcutsPage.jsx';
import AgentPrefsPage from './settings/AgentPrefsPage.jsx';
import ModelHubPage from './settings/ModelHubPage.jsx';
import CreatorRulesPage from './settings/CreatorRulesPage.jsx';
import TeamCollabPage from './settings/TeamCollabPage.jsx';
import ExtensionsPage from './settings/ExtensionsPage.jsx';
import IntegrationsPage from './settings/IntegrationsPage.jsx';
import AboutGiftPage from './settings/AboutGiftPage.jsx';
import AdvancedPage from './settings/AdvancedPage.jsx';

function resolveSettingsPage(rawPage) {
  if (rawPage === 'model') return 'model';
  if (rawPage === 'connect' || rawPage === 'agent' || rawPage === 'rules' || rawPage === 'ext' || rawPage === 'integr' || rawPage === 'team') return 'connect';
  if (rawPage === 'about' || rawPage === 'adv') return 'about';
  return 'general';
}

function resolveConnectTab(rawPage) {
  if (rawPage === 'ext' || rawPage === 'integr') return 'ext';
  if (rawPage === 'team') return 'team';
  return 'prefs';
}

export default function SettingsModal({
  open,
  initialPage = 'general',
  initialTeamTab = 'connect',
  appState,
  uiPrefs,
  projects = [],
  activeProjectId = '',
  collabState,
  activeSop,
  onStateChange,
  onSaveUiPrefs,
  onSaveTeamCollab,
  onRefreshCollab,
  onUseSharedSop,
  onSaveFeishu,
  onApplyTier,
  onToggleBlock,
  onAskAgentCreateExt,
  onRefreshState,
  onShowToast,
  onRequestConfirm,
  onClose,
}) {
  const [page, setPage] = useState(() => resolveSettingsPage(initialPage));
  const [connectTab, setConnectTab] = useState(() => resolveConnectTab(initialPage));
  const [toolsCatalog, setToolsCatalog] = useState(appState?.agentTools || []);
  const [dirtyMap, setDirtyMap] = useState({ model: false, rules: false, integr: false });
  const { mounted, state } = usePresence(open, 170);
  const { language, t } = useI18n(uiPrefs?.language);
  const navGroups = getNavGroups(t);
  const closingConfirmRef = useRef(false);

  const theme = uiPrefs?.themePrefs || { mode: 'light', accent: DEFAULT_THEME_ACCENT, fontSize: 'standard' };
  const agentPrefs = uiPrefs?.agentPrefs || {
    permissionMode: 'auto',
    thinkingDisplay: 'collapsed',
    translateThinkingToZh: true,
    pulseEffect: false,
    useRouterWorker: true,
    devSourceMode: false,
    sourceRepoDir: '',
    videoRoute: 'model',
  };
  const ideLayout = uiPrefs?.ideLayout || { layoutMode: 'centered', autoSlideCanvas: true, startupView: 'last' };
  const savedProfile = uiPrefs?.userProfile || { name: '', role: '', globalRules: '' };

  const handleDirtyChange = useCallback((key, isDirty) => {
    setDirtyMap((prev) => (prev[key] === isDirty ? prev : { ...prev, [key]: isDirty }));
  }, []);

  useEffect(() => {
    if (!open) return;
    setPage(resolveSettingsPage(initialPage));
    setConnectTab(resolveConnectTab(initialPage));
    setDirtyMap({ model: false, rules: false, integr: false });
    onRefreshCollab?.();
  }, [open, initialPage]);

  // 随授权模式切换刷新工具列表（ST-15）
  useEffect(() => {
    if (!open) return;
    if (window.zaowuAPI?.getAgentToolsCatalog) {
      window.zaowuAPI.getAgentToolsCatalog(agentPrefs.permissionMode || 'auto')
        .then((list) => { if (Array.isArray(list)) setToolsCatalog(list); })
        .catch(() => {});
    } else if (Array.isArray(appState?.agentTools)) {
      setToolsCatalog(appState.agentTools);
    }
  }, [open, agentPrefs.permissionMode, appState?.agentTools]);

  const hasUnsavedChanges = Boolean(dirtyMap.model || dirtyMap.rules || dirtyMap.integr);

  const isNavItemDirty = (id) => {
    if (id === 'model') return Boolean(dirtyMap.model);
    if (id === 'connect') return Boolean(dirtyMap.rules || dirtyMap.integr);
    return false;
  };

  const handleRequestClose = useCallback(async () => {
    if (hasUnsavedChanges && onRequestConfirm) {
      if (closingConfirmRef.current) return;
      closingConfirmRef.current = true;
      try {
        const discard = await onRequestConfirm({
          title: '放弃未保存的更改？',
          message: '你有未保存的设置更改，确定放弃并关闭吗？',
          detail: '请确认是否放弃尚未保存的设置修改。',
          confirmLabel: '放弃并关闭',
          cancelLabel: '继续编辑',
          tone: 'warn',
        });
        if (!discard) return;
      } finally {
        closingConfirmRef.current = false;
      }
    }
    onClose?.();
  }, [hasUnsavedChanges, onRequestConfirm, onClose]);

  // Esc 关闭弹层（带未保存保护）
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[role="alertdialog"]')) return;
        // 如果当前弹窗内有打开的 Radix Popover / Select / Menu，先交由浮层自身消费 Escape，绝不连带把整个设置窗口关掉
        if (document.querySelector('[data-radix-popper-content-wrapper], [role="listbox"], [role="menu"]')) return;
        e.preventDefault();
        e.stopPropagation();
        handleRequestClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, handleRequestClose]);

  if (!mounted) return null;

  return (
    <div className="zw-ov is-submodal" data-state={state} role="dialog" aria-modal="true" aria-label={t('settings.title')} onClick={handleRequestClose}>
      <div className="zw-sheet" data-state={state} onClick={(e) => e.stopPropagation()}>
        {/* 左侧精简 4 页导航 */}
        <aside className="zw-snav">
          <h5>
            {t('settings.heading')}
            {hasUnsavedChanges && (
              <span className="zw-dirty-dot" style={{ marginLeft: 8, fontWeight: 400 }}>{t('settings.unsaved')}</span>
            )}
          </h5>
          {navGroups.map((g) => (
            <div key={g.group}>
              <div className="grp">{g.group}</div>
              {g.items.map((it) => (
                <button
                  key={it.id}
                  type="button"
                  className={page === it.id ? 'on' : ''}
                  onClick={() => setPage(it.id)}
                >
                  <ZwIcon name={it.icon} size={15} />
                  <span>{it.label}</span>
                  {isNavItemDirty(it.id) && <i className="zw-snav-dirty" title={t('settings.unsaved')} aria-label={t('settings.unsaved')} />}
                </button>
              ))}
            </div>
          ))}
        </aside>

        {/* 右侧设置内容页 */}
        <section className="zw-spane">
          <button type="button" className="zw-ib zw-sclose" onClick={handleRequestClose} title={t('settings.close')}>
            <ZwIcon name="x" size={18} />
          </button>

          {page === 'general' && (
            <div key="general" className="zw-spane-page">
              <div className="zw-set-sec">
                <GeneralPage
                  appState={appState}
                  uiPrefs={uiPrefs}
                  ideLayout={ideLayout}
                  t={t}
                  language={language}
                  onApplyTier={onApplyTier}
                  onStateChange={onStateChange}
                  onSaveUiPrefs={onSaveUiPrefs}
                  onShowToast={onShowToast}
                  onClose={onClose}
                  extraSlot={(
                    <>
                      <LayoutCubePage
                        ideLayout={ideLayout}
                        language={language}
                        onSaveUiPrefs={onSaveUiPrefs}
                      />
                      <ShortcutsPage />
                    </>
                  )}
                  appearanceSlot={(
                    <AppearancePage
                      theme={theme}
                      t={t}
                      language={language}
                      onSaveUiPrefs={onSaveUiPrefs}
                    />
                  )}
                />
              </div>
            </div>
          )}

          <div className="zw-spane-keep" data-active={page === 'model' ? 'true' : 'false'} style={{ display: page === 'model' ? undefined : 'none' }}>
            <ModelHubPage
              active={page === 'model'}
              appState={appState}
              agentPrefs={agentPrefs}
              onStateChange={onStateChange}
              onSaveUiPrefs={onSaveUiPrefs}
              onShowToast={onShowToast}
              onDirtyChange={handleDirtyChange}
              language={language}
            />
          </div>

          <div className="zw-spane-keep" data-active={page === 'connect' ? 'true' : 'false'} style={{ display: page === 'connect' ? undefined : 'none' }}>
            <div className="zw-set-tabs" role="tablist" aria-label={t('settings.nav.connect')}>
              <button
                type="button"
                role="tab"
                aria-selected={connectTab === 'prefs'}
                className={`zw-set-tab${connectTab === 'prefs' ? ' is-active' : ''}`}
                data-testid="settings-connect-tab-prefs"
                onClick={() => setConnectTab('prefs')}
              >
                {t('settings.connect.tabPrefs')}
                {dirtyMap.rules ? ' *' : ''}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={connectTab === 'ext'}
                className={`zw-set-tab${connectTab === 'ext' ? ' is-active' : ''}`}
                data-testid="settings-connect-tab-ext"
                onClick={() => setConnectTab('ext')}
              >
                {t('settings.connect.tabExt')}
                {dirtyMap.integr ? ' *' : ''}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={connectTab === 'team'}
                className={`zw-set-tab${connectTab === 'team' ? ' is-active' : ''}`}
                data-testid="settings-connect-tab-team"
                onClick={() => setConnectTab('team')}
              >
                {t('settings.connect.tabTeam')}
              </button>
            </div>

            <div style={{ display: connectTab === 'prefs' ? undefined : 'none' }}>
              <div className="zw-set-sec">
                <AgentPrefsPage
                  agentPrefs={agentPrefs}
                  toolsCatalog={toolsCatalog}
                  t={t}
                  language={language}
                  onSaveUiPrefs={onSaveUiPrefs}
                />
              </div>
              <div className="zw-set-sec">
                <CreatorRulesPage
                  savedProfile={savedProfile}
                  projects={projects}
                  activeProjectId={activeProjectId}
                  onSaveUiPrefs={onSaveUiPrefs}
                  onRefreshState={onRefreshState}
                  onDirtyChange={handleDirtyChange}
                />
              </div>
            </div>

            <div style={{ display: connectTab === 'ext' ? undefined : 'none' }}>
              <div className="zw-set-sec">
                <ExtensionsPage
                  appState={appState}
                  onStateChange={onStateChange}
                  onRefreshState={onRefreshState}
                  onShowToast={onShowToast}
                  onAskAgentCreateExt={onAskAgentCreateExt}
                  onClose={onClose}
                />
              </div>
              <div className="zw-set-sec">
                <IntegrationsPage
                  appState={appState}
                  onSaveFeishu={onSaveFeishu}
                  onDirtyChange={handleDirtyChange}
                />
              </div>
            </div>

            <div style={{ display: connectTab === 'team' ? undefined : 'none' }}>
              <TeamCollabPage
                initialTeamTab={initialTeamTab}
                appState={appState}
                collabState={collabState}
                activeSop={activeSop}
                onSaveTeamCollab={onSaveTeamCollab}
                onRefreshCollab={onRefreshCollab}
                onUseSharedSop={onUseSharedSop}
                onClose={onClose}
              />
            </div>
          </div>

          <div className="zw-spane-keep" data-active={page === 'about' ? 'true' : 'false'} style={{ display: page === 'about' ? undefined : 'none' }}>
            <div className="zw-set-sec">
              <AboutGiftPage appState={appState} onStateChange={onStateChange} />
            </div>
            <details className="zw-set-more" data-testid="settings-advanced-details">
              <summary>
                <span>{t('settings.moreAdvanced')}</span>
                <ZwIcon name="chevron-down" size={14} />
              </summary>
              <div className="zw-set-more-body">
                <AdvancedPage
                  appState={appState}
                  agentPrefs={agentPrefs}
                  onStateChange={onStateChange}
                  onSaveUiPrefs={onSaveUiPrefs}
                  onShowToast={onShowToast}
                />
              </div>
            </details>
          </div>
        </section>
      </div>
    </div>
  );
}
