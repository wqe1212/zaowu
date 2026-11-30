import React, { useEffect, useState } from 'react';
import { ZwIcon } from './Icons.jsx';
import { usePresence } from '../hooks/usePresence.js';

export default function ProjectDrawerModal({
  projectDrawer: rawDrawer,
  activeProject,
  projects = [],
  runRecords = [],
  onChangeTab,
  onOpenRules,
  onClose,
}) {
  const isOpen = Boolean(rawDrawer?.open);
  const [cachedDrawer, setCachedDrawer] = useState(rawDrawer);
  const { mounted, state } = usePresence(isOpen, 170);

  useEffect(() => {
    if (isOpen && rawDrawer) setCachedDrawer(rawDrawer);
  }, [isOpen, rawDrawer]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[role="alertdialog"]')) return;
        e.preventDefault();
        e.stopPropagation();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const projectDrawer = isOpen ? rawDrawer : (cachedDrawer || rawDrawer || {});
  if (!mounted) return null;

  // SH30: 统一解析目标项目对象，并严格按目标项目 projectId 过滤运行记录，绝不混入全局记录
  const rawProj = projectDrawer.project;
  const targetProject = typeof rawProj === 'string'
    ? (projects.find((p) => p && p.id === rawProj) || activeProject)
    : (rawProj || activeProject);
  const targetProjectId = targetProject?.id || '';
  const scopedRunRecords = targetProjectId
    ? (runRecords || []).filter((r) => r && r.projectId === targetProjectId)
    : (runRecords || []);
  const artifactRuns = scopedRunRecords.filter((r) => r.projectOutDir);

  return (
    <div className="zw-ov" data-state={state} role="dialog" aria-modal="true" aria-label="项目产物与运行记录" onClick={onClose}>
      <div className="zw-big" data-state={state} onClick={(e) => e.stopPropagation()}>
        <div className="zw-big-h">
          <ZwIcon name="folder" size={17} />
          <b>{targetProject?.name || '项目工作台'}</b>
          <div className="zw-tabs" style={{ borderBottom: 0, marginLeft: 12 }}>
            <button
              type="button"
              className={projectDrawer.tab === 'artifacts' ? 'on' : ''}
              onClick={() => onChangeTab('artifacts')}
            >
              产物目录
            </button>
            <button
              type="button"
              className={projectDrawer.tab === 'runs' ? 'on' : ''}
              onClick={() => onChangeTab('runs')}
            >
              运行记录 ({scopedRunRecords.length})
            </button>
          </div>
          <span className="sp" />
          <button
            type="button"
            className="zw-btn sm ghost"
            onClick={() => onOpenRules(targetProjectId)}
          >
            <ZwIcon name="file-text" size={13} />
            <span>编辑项目规则</span>
          </button>
          <button type="button" className="zw-ib" onClick={onClose}>
            <ZwIcon name="x" size={17} />
          </button>
        </div>
        <div className="zw-big-b">
          {projectDrawer.tab === 'artifacts' ? (
            <div className="u-grid u-g10">
              <div className="zw-note">
                项目内工作流产出的 1080P 成片、分镜图与字幕统一落盘至输出目录，支持直接打开或定位到所在文件夹。
              </div>
              {artifactRuns.length === 0 ? (
                <div className="zw-empty-n">尚未产生本机成片产物。在对话中发出需求或运行专家画布工作流即可产出文件。</div>
              ) : (
                artifactRuns.map((r) => (
                  <div key={r.runId} className="zw-srow">
                    <div className="l">
                      <b>
                        {r.sopName || '工作流成片'} · {r.status === 'completed' ? '已完成' : (r.status === 'error' || r.status === 'failed') ? '异常' : r.status === 'cancelled' ? '已取消' : r.status}
                      </b>
                      <span className="zw-mono">{r.projectOutDir}</span>
                    </div>
                    <div className="r">
                      <button type="button" className="zw-btn sm" onClick={() => window.zaowuAPI?.showInFolder?.(r.projectOutDir)}>
                        <ZwIcon name="folder-open" size={13} />
                        <span>打开目录</span>
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : (
            <div className="u-grid u-g8">
              {scopedRunRecords.length === 0 ? (
                <div className="zw-empty-n">暂无本项目历史运行记录。</div>
              ) : (
                scopedRunRecords.map((r) => {
                  const isErrStatus = r.status === 'error' || r.status === 'failed';
                  const statusLabel = r.status === 'completed'
                    ? '已完成'
                    : isErrStatus
                      ? '异常'
                      : r.status === 'cancelled'
                        ? '已取消'
                        : r.status === 'waiting_review'
                          ? '待审核'
                          : r.status === 'running'
                            ? '运行中'
                            : r.status;
                  return (
                    <div key={r.runId} className="zw-srow">
                      <div className="l">
                        <b>
                          {r.sopName || 'SOP 运行'}{' '}
                          <span className={`zw-badge ${r.status === 'completed' ? 'ok' : isErrStatus ? 'err' : 'warn'}`}>
                            {statusLabel}
                          </span>
                        </b>
                        <span>{r.startedAt ? new Date(r.startedAt).toLocaleString('zh-CN') : ''} · {r.runId}</span>
                      </div>
                      <div className="r">
                        {r.projectOutDir && (
                          <button type="button" className="zw-btn sm ghost" onClick={() => window.zaowuAPI?.showInFolder?.(r.projectOutDir)}>
                            定位产物
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
