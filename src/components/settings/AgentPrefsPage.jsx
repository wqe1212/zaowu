import React from 'react';
import { ZwIcon } from '../Icons.jsx';
import { getThinkingDisplayOptions, renderSwitch } from './settings-shared.jsx';

export default function AgentPrefsPage({ agentPrefs, toolsCatalog, onSaveUiPrefs, t: tProp, language = 'zh-CN' }) {
  const t = typeof tProp === 'function' ? tProp : (k) => k;
  const isEn = language === 'en-US';
  const thinkingOptions = getThinkingDisplayOptions(language);
  const translateThinkingOn = agentPrefs?.translateThinkingToZh !== false;
  return (
    <div>
      <h3>{t('settings.agent.title')}</h3>
      <div className="sub">{t('settings.agent.sub')}</div>

      <h4><ZwIcon name="shield-check" size={15} />{t('settings.agent.permTitle')}</h4>
      <div className="sub" style={{ marginTop: -2, marginBottom: 8 }}>
        {t('settings.agent.permNote')}
      </div>
      <div className="zw-radios">
        {(isEn ? [
          ['ask', 'Ask Before Key Actions', 'Confirm every file write, terminal command, or external media generation'],
          ['auto', 'Smart Safety Auto-Approve (Recommended)', 'Auto-allow reads, layout, and local rendering; confirm destructive or paid API calls'],
          ['allow_all', 'Full Auto Mode', 'Execute autonomously end-to-end except explicit review checkpoints'],
        ] : [
          ['ask', '关键操作先问我', '写文件、终端命令与生图生视频 API 每次都弹出确认'],
          ['auto', '智能安全放行（推荐）', '读网页/飞书、排版、本地免费动效自动放行；高危/消费步拦截确认'],
          ['allow_all', '全自动直通模式', '除工作流明确人工卡点外全自主完成并交付（仍拦截毁灭系统命令）'],
        ]).map(([mode, title, desc]) => (
          <button
            key={mode}
            type="button"
            className={`zw-radio${(agentPrefs.permissionMode || 'auto') === mode ? ' on' : ''}`}
            onClick={() => onSaveUiPrefs?.({ agentPrefs: { permissionMode: mode } })}
          >
            <i />
            <div>
              <b>{title}</b>
              <span>{desc}</span>
            </div>
          </button>
        ))}
      </div>

      <h4><ZwIcon name="brain" size={15} />{t('settings.agent.thinkingTitle')}</h4>
      <div className="zw-srow">
        <div className="l">
          <b>{t('settings.agent.thinkingLabel')}</b>
          <span>{t('settings.agent.thinkingDesc')}</span>
        </div>
        <div className="r">
          <div className="zw-seg">
            {thinkingOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={(agentPrefs.thinkingDisplay || 'collapsed') === opt.id ? 'on' : ''}
                onClick={() => onSaveUiPrefs?.({ agentPrefs: { thinkingDisplay: opt.id } })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {isEn ? (
        <div className="zw-note u-mt6">{t('settings.agent.translateQuickEnHint')}</div>
      ) : (
        <div className="zw-srow">
          <div className="l">
            <b>{t('settings.agent.translateQuick')}</b>
            <span>{t('settings.agent.translateQuickDesc')}</span>
          </div>
          <div className="r">
            {renderSwitch(translateThinkingOn, (v) => onSaveUiPrefs?.({ agentPrefs: { translateThinkingToZh: v } }))}
          </div>
        </div>
      )}

      <h4>
        <ZwIcon name="wrench" size={15} />
        <span>{t('settings.agent.tools', { count: toolsCatalog.length })}</span>
        <span className="u-f1" />
        <span className="zw-note">{t('settings.agent.toolsByMode', { mode: agentPrefs.permissionMode || 'auto' })}</span>
      </h4>
      <div className="zw-tools">
        {toolsCatalog.map((toolItem) => (
          <div key={toolItem.name} className="zw-tool">
            <span className="u-ovh u-ellip" title={toolItem.title || toolItem.name}>{toolItem.title || toolItem.name}</span>
            <span>{toolItem.description || toolItem.title}</span>
            <span className={`zw-badge ${toolItem.requiresApproval ? 'warn' : 'ok'}`}>
              {toolItem.requiresApproval ? (isEn ? 'Confirm' : '需确认') : (isEn ? 'Auto' : '自动放行')}
            </span>
          </div>
        ))}
      </div>

      <div className="zw-srow u-mt10">
        <div className="l">
          <b>{t('settings.agent.routerTitle')}</b>
          <span>{t('settings.agent.routerDesc')}</span>
        </div>
        <div className="r">
          {renderSwitch(agentPrefs.useRouterWorker !== false, (v) => onSaveUiPrefs?.({ agentPrefs: { useRouterWorker: v } }))}
        </div>
      </div>
    </div>
  );
}
