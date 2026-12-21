import React, { useState, useCallback, useEffect } from 'react';
import { ZwIcon } from '../Icons.jsx';
import { ZwSelect } from '../ui/index.js';

export default function CreatorRulesPage({
  savedProfile,
  projects,
  activeProjectId,
  onSaveUiPrefs,
  onRefreshState,
  onDirtyChange,
}) {
  const [profileName, setProfileName] = useState(savedProfile?.name || '');
  const [profileRole, setProfileRole] = useState(savedProfile?.role || '');
  const [globalRules, setGlobalRules] = useState(savedProfile?.globalRules || '');
  const [rulesSaved, setRulesSaved] = useState(true);

  const initialProjId = activeProjectId || projects?.[0]?.id || '';
  const initialProj = (projects || []).find((p) => p.id === initialProjId);
  const [selectedRuleProjectId, setSelectedRuleProjectId] = useState(initialProjId);
  const [projectRulesText, setProjectRulesText] = useState(initialProj?.rules || '');
  const [projectRulesSaved, setProjectRulesSaved] = useState(true);
  const [rulesNote, setRulesNote] = useState('');

  useEffect(() => {
    onDirtyChange?.('rules', !rulesSaved || !projectRulesSaved);
  }, [rulesSaved, projectRulesSaved, onDirtyChange]);

  const handlePickRuleProject = useCallback(async (pid) => {
    setSelectedRuleProjectId(pid);
    const mem = (projects || []).find((p) => p.id === pid);
    if (mem && typeof mem.rules === 'string') {
      setProjectRulesText(mem.rules);
    } else if (window.zaowuAPI?.getProject) {
      try {
        const loaded = await window.zaowuAPI.getProject({ projectId: pid });
        setProjectRulesText(loaded?.rules || '');
      } catch {
        setProjectRulesText('');
      }
    }
    setProjectRulesSaved(true);
  }, [projects]);

  return (
    <div>
      <h3>身份与全局指令</h3>
      <div className="sub">类 AGENTS.md，Agent 每次执行都会参考；下方还可按项目独立设置专属项目规则。</div>

      <div className="zw-grid2">
        <div className="zw-fld">
          <label>你的称呼（可选，用于主页欢迎语与落款）</label>
          <input
            type="text"
            className="zw-inp"
            value={profileName}
            onChange={(e) => { setProfileName(e.target.value); setRulesSaved(false); }}
            placeholder="例如：阿宇 / 主创导演"
          />
        </div>
        <div className="zw-fld">
          <label>常用创作角色 / 团队身份（可选）</label>
          <input
            type="text"
            className="zw-inp"
            value={profileRole}
            onChange={(e) => { setProfileRole(e.target.value); setRulesSaved(false); }}
            placeholder="例如：短剧制片人 / 独立视频创作者 / 品牌编导"
          />
        </div>
      </div>

      <div className="zw-fld u-mt14">
        <label>全体项目默认遵循指令（Global Rules）</label>
        <textarea
          rows={4}
          className="zw-ta"
          value={globalRules}
          onChange={(e) => { setGlobalRules(e.target.value); setRulesSaved(false); }}
          placeholder="例如：成片文案禁止空洞喊口号，优先使用真实镜头细节与口语短句；横屏默认 16:9 1080P。"
        />
      </div>

      <div className="zw-inline u-mt10">
        <button
          type="button"
          className="zw-btn pri sm"
          onClick={async () => {
            await onSaveUiPrefs?.({ userProfile: { name: profileName, role: profileRole, globalRules } });
            setRulesSaved(true);
            setRulesNote('创作者身份与全局指令已保存（Agent 将长期自动遵循）。');
          }}
        >
          <ZwIcon name="save" size={13} />
          <span>{rulesSaved ? '已保存全局设定' : '保存全局设定'}</span>
        </button>
        {!rulesSaved && <span className="zw-dirty-dot">全局指令有未保存改动</span>}
      </div>

      <h4 className="u-mt22"><ZwIcon name="folder" size={15} />项目专属规则（Project Rules · A1）</h4>
      <div className="zw-box soft">
        <div className="zw-fld">
          <label>选择要配置规则的项目</label>
          <ZwSelect
            value={selectedRuleProjectId}
            onValueChange={handlePickRuleProject}
            ariaLabel="选择要配置规则的项目"
            placeholder="暂无项目"
            options={
              (projects || []).length === 0
                ? [{ value: '', label: '暂无项目' }]
                : (projects || []).map((p) => ({
                  value: p.id,
                  label: `${p.name}${p.id === activeProjectId ? '（当前活跃项目）' : ''}`,
                }))
            }
          />
        </div>
        <div className="zw-fld u-mt10">
          <label>该项目内 Agent 必须额外遵循的创作规范（写入 project.json）</label>
          <textarea
            rows={3}
            className="zw-ta"
            value={projectRulesText}
            onChange={(e) => { setProjectRulesText(e.target.value); setProjectRulesSaved(false); }}
            placeholder="例如：本项目全部人物对话需克制生活化；禁止出现具体商业品牌Logo；统一 2.35:1 宽银幕构图参考。"
          />
        </div>
        <div className="zw-inline u-mt10">
          <button
            type="button"
            className="zw-btn sm"
            disabled={!selectedRuleProjectId}
            onClick={async () => {
              if (!selectedRuleProjectId || !window.zaowuAPI?.updateProject) return;
              await window.zaowuAPI.updateProject({ id: selectedRuleProjectId, rules: projectRulesText });
              setProjectRulesSaved(true);
              setRulesNote('已保存所选项目的专属规则（Agent 在该项目对话中立即自动遵循）。');
              onRefreshState?.();
            }}
          >
            <ZwIcon name="save" size={13} />
            <span>保存项目规则</span>
          </button>
          {!projectRulesSaved && <span className="zw-dirty-dot">项目规则有未保存改动</span>}
        </div>
      </div>

      {rulesNote && (
        <div className="zw-kv u-mt12">
          <span className="zw-badge ok">已生效</span>
          <span>{rulesNote}</span>
        </div>
      )}
    </div>
  );
}
