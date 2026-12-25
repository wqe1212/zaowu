import React from 'react';
import { ZwIcon } from '../Icons.jsx';
import { ZwPopover } from '../ui/index.js';
import { CHAT_MODE_META } from '../../../shared/director-ui-helpers.cjs';

/**
 * 基于 Radix ZwPopover 的纯净底栏浮层菜单（附件 / 模式 / 权限策略）：
 * 消除手工 getBoundingClientRect() 算坐标，天然避碰视口边界并支持键盘导航与 Escape。
 */
export function AttachPopoverMenu({
  open,
  onOpenChange,
  trigger,
  isEn,
  t,
  activeProject,
  safeDirectorSkills,
  safeActiveSkillIds,
  validWorkflows,
  sop,
  templatePartition,
  showMoreTemplates,
  onToggleMoreTemplates,
  onMountFiles,
  onOpenUrlPrompt,
  onOpenVoiceCast,
  onToggleDirectorSkill,
  onSelectSopForSession,
  onClearSopForSession,
  onShowToast,
}) {
  return (
    <ZwPopover
      open={open}
      onOpenChange={onOpenChange}
      trigger={trigger}
      side="top"
      align="start"
      sideOffset={8}
      className="zw-menu zw-att-menu zw-popover-menu"
    >
      <h6>{t('director.attachMenuTitle')}</h6>
      <button type="button" onClick={() => { onOpenChange(false); onMountFiles('files'); }}>
        <span className="mi"><ZwIcon name="image" size={14} /></span>
        <span className="md"><b>{t('director.attachMenuFile')}</b><span>{t('director.attachMenuFileDesc')}</span></span>
      </button>
      <button type="button" onClick={() => { onOpenChange(false); onMountFiles('folder'); }}>
        <span className="mi"><ZwIcon name="folder" size={14} /></span>
        <span className="md"><b>{t('director.attachMenuFolder')}</b><span>{t('director.attachMenuFolderDesc')}</span></span>
      </button>
      <button type="button" onClick={() => { onOpenChange(false); onOpenUrlPrompt('feishu'); }}>
        <span className="mi"><ZwIcon name="book-open" size={14} /></span>
        <span className="md"><b>{t('director.attachMenuFeishu')}</b><span>{t('director.attachMenuFeishuDesc')}</span></span>
      </button>
      <button type="button" onClick={() => { onOpenChange(false); onOpenUrlPrompt('web'); }}>
        <span className="mi"><ZwIcon name="link" size={14} /></span>
        <span className="md"><b>{t('director.attachMenuUrl')}</b><span>{t('director.attachMenuUrlDesc')}</span></span>
      </button>
      {activeProject?.id && (
        <button type="button" onClick={() => { onOpenChange(false); onOpenVoiceCast(); }}>
          <span className="mi"><ZwIcon name="audio-lines" size={14} /></span>
          <span className="md">
            <b>{isEn ? 'Cast voice mapping' : '角色音色映射'}</b>
            <span>
              {Array.isArray(activeProject.voiceCast) && activeProject.voiceCast.length > 0
                ? (isEn ? `${activeProject.voiceCast.length} characters bound` : t('director.voiceCastBound', { n: activeProject.voiceCast.length }))
                : t('director.voiceCastHint')}
            </span>
          </span>
        </button>
      )}

      {safeDirectorSkills.length > 0 && (
        <>
          <hr />
          <h6>{t('director.skillMenuTitle')}</h6>
          {safeDirectorSkills.map((sk) => {
            const checked = safeActiveSkillIds.includes(sk.id);
            return (
              <button
                key={sk.id}
                type="button"
                className={checked ? 'hl' : ''}
                onClick={() => {
                  onToggleDirectorSkill?.(sk.id);
                  onShowToast?.(
                    checked ? t('director.skillRemoved', { name: sk.name }) : t('director.skillMounted', { name: sk.name }),
                    checked ? 'info' : 'ok',
                  );
                  onOpenChange(false);
                }}
              >
                <span className="mi"><ZwIcon name={sk.icon || 'clapperboard'} size={14} /></span>
                <span className="md">
                  <b>{sk.name}</b>
                  <span>{sk.description || sk.roleTag || t('director.skillDefault')}</span>
                </span>
                <span className="zw-menu-badge">{checked ? t('director.badgeMounted') : (sk.roleTag || t('director.castRole'))}</span>
              </button>
            );
          })}
        </>
      )}

      <hr />
      <h6>{t('director.sopMenuTitle')}</h6>
      {validWorkflows.length === 0 ? (
        <div className="u-p6-10 u-fs12 u-c3">{t('director.noSop')}</div>
      ) : (
        validWorkflows.map((w) => {
          const isCurrentSop = Boolean(sop?.meta?.id && w.sop?.meta?.id && sop.meta.id === w.sop.meta.id);
          return (
            <button
              key={w.filePath || w.fileName}
              type="button"
              className={isCurrentSop ? 'hl' : ''}
              onClick={() => {
                onSelectSopForSession?.(w);
                onShowToast?.(t('director.sopSelected', { name: w.sop?.meta?.name || w.fileName }), 'ok');
                onOpenChange(false);
              }}
            >
              <span className="mi"><ZwIcon name="workflow" size={14} /></span>
              <span className="md">
                <b>{w.sop?.meta?.name || w.fileName || t('director.unnamedTemplate')}</b>
                <span>{w.sop?.meta?.description || t('director.nodeCount', { n: (w.sop?.nodes || []).length })}</span>
              </span>
              {isCurrentSop && <span className="zw-menu-badge">{t('director.currentSop')}</span>}
            </button>
          );
        })
      )}
      {sop && onClearSopForSession && (
        <button
          type="button"
          onClick={() => {
            onClearSopForSession();
            onOpenChange(false);
          }}
        >
          <span className="mi"><ZwIcon name="x" size={14} /></span>
          <span>{t('director.detachSop')}</span>
        </button>
      )}

      {templatePartition.others.length > 0 && (
        <>
          <hr />
          <div data-testid="hero-featured-template">
            <button
              type="button"
              data-testid="hero-more-templates-btn"
              onClick={onToggleMoreTemplates}
            >
              <span className="mi"><ZwIcon name={showMoreTemplates ? 'chevron-down' : 'chevron-right'} size={14} /></span>
              <span className="md">
                <b>{isEn ? `More templates (${templatePartition.others.length})` : `更多模板（${templatePartition.others.length}）`}</b>
                <span>{templatePartition.featured?.sop?.meta?.name || ''}</span>
              </span>
            </button>
            {showMoreTemplates && (
              <div className="zw-hero-more-row" data-testid="hero-more-templates-list">
                {templatePartition.others.map((item) => (
                  <button
                    key={item.filePath || item.fileName}
                    type="button"
                    className="zw-btn sm ghost"
                    onClick={() => {
                      onSelectSopForSession?.(item);
                      onOpenChange(false);
                    }}
                    title={item.sop?.meta?.description || ''}
                  >
                    <ZwIcon name="workflow" size={12} />
                    {item.sop?.meta?.name || item.fileName}
                  </button>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </ZwPopover>
  );
}

export function ModePopoverMenu({
  open,
  onOpenChange,
  trigger,
  currentChatMode,
  isEn,
  t,
  onChangeChatMode,
  onShowToast,
}) {
  return (
    <ZwPopover
      open={open}
      onOpenChange={onOpenChange}
      trigger={trigger}
      side="top"
      align="start"
      sideOffset={8}
      className="zw-menu zw-popover-menu"
    >
      <h6>{isEn ? 'Execution Mode (per-chat)' : '对话执行模式（每个对话独立记忆）'}</h6>
      {['agent', 'plan', 'ask'].map((modeKey) => {
        const rawMeta = CHAT_MODE_META[modeKey];
        const isOn = currentChatMode === modeKey;
        const modeTitle = t(`mode.${modeKey}.title`);
        const modeDesc = t(`mode.${modeKey}.desc`);
        return (
          <button
            key={modeKey}
            type="button"
            className={isOn ? 'hl' : ''}
            onClick={() => {
              onChangeChatMode?.(modeKey);
              onShowToast?.(`${modeTitle}`, 'ok');
              onOpenChange(false);
            }}
          >
            <span className="mi"><ZwIcon name={rawMeta.icon} size={14} /></span>
            <span className="md"><b>{modeTitle}</b><span>{modeDesc}</span></span>
            {isOn && <small><ZwIcon name="check" size={13} /></small>}
          </button>
        );
      })}
      <div className="zw-mode-menu-foot">{isEn ? 'Shortcut: Shift + Tab' : '快捷键：Shift + Tab 循环切换'}</div>
    </ZwPopover>
  );
}

export function ApprovalPopoverMenu({
  open,
  onOpenChange,
  trigger,
  permMode,
  t,
  onSaveUiPrefs,
}) {
  return (
    <ZwPopover
      open={open}
      onOpenChange={onOpenChange}
      trigger={trigger}
      side="top"
      align="start"
      sideOffset={8}
      className="zw-menu zw-popover-menu"
    >
      <h6>{t('director.permMenuTitle')}</h6>
      {[
        ['auto', t('chat.permAuto'), t('director.permAutoDesc')],
        ['allow_all', t('chat.permAllowAll'), t('director.permAllowAllDesc')],
        ['ask', t('chat.permAsk'), t('director.permAskDesc')],
      ].map(([k, title, desc]) => (
        <button
          key={k}
          type="button"
          className={permMode === k ? 'hl' : ''}
          onClick={() => {
            onSaveUiPrefs?.({ agentPrefs: { permissionMode: k } });
            onOpenChange(false);
          }}
        >
          <span className="md"><b>{title}</b><span>{desc}</span></span>
          {permMode === k && <small><ZwIcon name="check" size={13} /></small>}
        </button>
      ))}
    </ZwPopover>
  );
}
