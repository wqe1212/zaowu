import React, { useState, useEffect, useRef } from 'react';
import { BrandTile, BrandWordmark } from './BrandMark.jsx';
import { ZwIcon } from './Icons.jsx';
import FeedbackTrigger from './FeedbackTrigger.jsx';
import { getSessionRunBadge } from '../app/run-reducer.js';
import { useI18n } from '../hooks/useI18n.js';

const RUN_STATUS_META = {
  completed: { cls: 'ok', text: '已完成', enText: 'Done' },
  running: { cls: 'run', text: '运行中', enText: 'Running' },
  waiting_review: { cls: 'wait', text: '待确认', enText: 'Review' },
  error: { cls: 'err', text: '异常', enText: 'Error' },
  failed: { cls: 'err', text: '异常', enText: 'Failed' },
  cancelled: { cls: 'muted', text: '已取消', enText: 'Cancelled' },
};

function formatRunTime(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${mm}-${dd} ${hh}:${mi}`;
  } catch {
    return '';
  }
}

export default function Sidebar({
  open,
  onToggleOpen,
  onNewChat,
  onOpenPalette,
  todos = [],
  onClickTodo,
  projects = [],
  activeProjectId = '',
  onSelectProject,
  onCreateProject,
  onOpenProjectTab,
  sops = [],
  activeSopPath = '',
  runningRunsBySopId = {},
  onSelectSop,
  onOpenSopForm,
  onDeleteSop,
  onOpenMarket,
  sessions = [],
  activeSessionId = '',
  runningChatIds = null,
  runStatesBySession = {},
  onSelectSession,
  onDeleteSession,
  runRecords = [],
  activeRunId = '',
  onSelectRunRecord,
  onDeleteRunRecord,
  userProfile = {},
  teamOnline = false,
  language = 'zh-CN',
  appState = null,
  feedbackArea = 'general',
  onShowToast,
  onOpenSettings,
  onRequestConfirm,
}) {
  const { isEn, t } = useI18n(language);
  const [creatingProj, setCreatingProj] = useState(false);
  const [newProjName, setNewProjName] = useState('');
  const newProjInputRef = useRef(null);
  const [sectionsOpen, setSectionsOpen] = useState({
    todos: todos.length > 0,
    chats: true,
    runs: true,
    projects: false,
    sops: true,
  });

  const runningSopMap = React.useMemo(() => {
    const map = {};
    if (runningRunsBySopId && typeof runningRunsBySopId === 'object') {
      Object.entries(runningRunsBySopId).forEach(([k, v]) => {
        if (k && v && (v.isRunning || v.isWaitingReview || v.status === 'running' || v.status === 'waiting_review')) {
          map[k] = v;
        }
      });
    }
    if (runStatesBySession && typeof runStatesBySession === 'object') {
      Object.entries(runStatesBySession).forEach(([sid, st]) => {
        if (!st || !st.sopId) return;
        const active = st.status === 'running' || st.status === 'waiting_review' || Boolean(st.reviewPending);
        if (!active || map[st.sopId]) return;
        const total = Number(st.totalCount) || Object.keys(st.nodeStates || {}).length || 0;
        const done = Number(st.completedCount)
          || Object.values(st.nodeStates || {}).filter((v) => v === 'done' || v === 'skipped').length;
        map[st.sopId] = {
          sessionId: sid,
          runId: st.runId || '',
          sopId: st.sopId,
          sopName: st.sopName || '',
          status: st.status,
          isRunning: st.status === 'running',
          isWaitingReview: st.status === 'waiting_review' || Boolean(st.reviewPending),
          completedCount: done,
          totalCount: total,
          stepText: total > 0 ? `${done}/${total}` : '',
          currentNodeId: st.currentNodeId || '',
          currentNodeTitle: st.currentNodeTitle || '',
          activeProgress: st.activeProgress || null,
        };
      });
    }
    return map;
  }, [runningRunsBySopId, runStatesBySession]);

  const runningSopCount = Object.keys(runningSopMap).length;

  useEffect(() => {
    if (todos.length > 0) {
      setSectionsOpen((prev) => (prev.todos ? prev : { ...prev, todos: true }));
    }
  }, [todos.length]);

  useEffect(() => {
    if (runningSopCount > 0) {
      setSectionsOpen((prev) => (prev.sops ? prev : { ...prev, sops: true }));
    }
  }, [runningSopCount]);

  useEffect(() => {
    if (!creatingProj) return undefined;
    const raf = requestAnimationFrame(() => newProjInputRef.current?.focus?.());
    return () => cancelAnimationFrame(raf);
  }, [creatingProj]);

  const toggleSec = (key) => {
    setSectionsOpen((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleConfirmCreateProj = async () => {
    const clean = newProjName.trim();
    if (!clean) return;
    await onCreateProject?.(clean);
    setNewProjName('');
    setCreatingProj(false);
  };

  const displayName = userProfile?.name?.trim() || (isEn ? 'ZaoWu Creator' : '造物创作者');
  const displayRole = userProfile?.role?.trim() || (teamOnline ? (isEn ? 'Team Online' : '团队在线协同') : (isEn ? 'Independent Studio' : '独立创作工作台'));
  const avatarChar = displayName.slice(0, 1).toUpperCase();

  return (
    <aside className="zw-sb" aria-label={isEn ? 'Primary Navigation' : '主导航侧栏'}>
      <div className="zw-sb-head">
        <span onClick={!open ? onToggleOpen : undefined} style={{ cursor: !open ? 'pointer' : 'default', display: 'inline-flex' }}>
          <BrandTile size={30} />
        </span>
        <span className="zw-wm">
          <BrandWordmark size={15} />
        </span>
        <span className="u-f1" />
        <button
          type="button"
          className="zw-ib"
          onClick={onToggleOpen}
          title={open ? t('sidebar.collapse') : t('sidebar.expand')}
        >
          <ZwIcon name={open ? 'panel-left-close' : 'panel-left'} size={17} />
        </button>
      </div>

      {/* 收起态 5 个高频图标 */}
      <div className="zw-sb-rail">
        <button type="button" className="zw-ib" onClick={onToggleOpen} title={t('sidebar.expand')}>
          <ZwIcon name="panel-left" size={18} />
        </button>
        <button type="button" className="zw-ib" onClick={onNewChat} title={t('sidebar.newChat')}>
          <ZwIcon name="square-pen" size={18} />
        </button>
        <button type="button" className="zw-ib" onClick={onOpenPalette} title={t('sidebar.searchTooltip')}>
          <ZwIcon name="search" size={18} />
        </button>
        <button type="button" className="zw-ib" onClick={() => onOpenMarket?.('market')} title={t('sidebar.sopMarketTooltip')}>
          <ZwIcon name="workflow" size={18} />
          {(todos.length > 0 || runningSopCount > 0) && <i className="dot" aria-hidden="true" />}
        </button>
        <span className="zw-sb-rail-spacer" />
        <FeedbackTrigger
          variant="rail"
          appState={appState}
          area={feedbackArea}
          language={language}
          onShowToast={onShowToast}
        />
        <button type="button" className="zw-ib" onClick={() => onOpenSettings?.('general')} title={t('sidebar.settings')}>
          <ZwIcon name="settings" size={18} />
        </button>
      </div>

      {/* 展开态 IDE 分组可折叠侧栏 */}
      <div className="zw-sb-body">
        <button type="button" className="zw-sb-new" onClick={onNewChat}>
          <ZwIcon name="square-pen" size={15} />
          <span>{t('sidebar.newChat')}</span>
        </button>

        <button type="button" className="zw-sb-search" onClick={onOpenPalette}>
          <ZwIcon name="search" size={15} />
          <span className="zw-sb-search-txt">{t('sidebar.search')}</span>
          <span className="zw-kbd">Ctrl K</span>
        </button>

        {/* 分组 1：待我处理 */}
        <div className="zw-sb-sec">
          <button type="button" className="zw-sb-acc" aria-expanded={sectionsOpen.todos} onClick={() => toggleSec('todos')}>
            <span className={`zw-chev${sectionsOpen.todos ? ' is-open' : ''}`}>
              <ZwIcon name="chevron-right" size={13} />
            </span>
            <span>{t('sidebar.pending')}</span>
            {todos.length > 0 ? <span className="zw-cnt zw-num">{todos.length}</span> : <span className="acc-cnt zw-num">0</span>}
          </button>
          <div className={`zw-fold-wrap${sectionsOpen.todos ? ' is-open' : ''}`} aria-hidden={!sectionsOpen.todos}>
            <div className="zw-fold-inner">
              <div className="zw-sb-acc-body">
                {todos.length === 0 ? (
                  <div className="zw-sb-empty">{t('sidebar.pendingEmpty')}</div>
                ) : (
                  todos.map((td) => (
                    <button key={td.id} type="button" className="zw-todo" onClick={() => onClickTodo?.(td)}>
                      <b>
                        <i className="d" />
                        <span className="u-ellipsis">{td.title}</span>
                      </b>
                      <span>{td.meta}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>

        {/* 分组 2：历史对话记录（默认展开置顶） */}
        <div className="zw-sb-sec">
          <button type="button" className="zw-sb-acc" aria-expanded={sectionsOpen.chats} onClick={() => toggleSec('chats')}>
            <span className={`zw-chev${sectionsOpen.chats ? ' is-open' : ''}`}>
              <ZwIcon name="chevron-right" size={13} />
            </span>
            <span>{t('sidebar.history')}</span>
            <span className="acc-cnt zw-num">{sessions.length}</span>
          </button>
          <div className={`zw-fold-wrap${sectionsOpen.chats ? ' is-open' : ''}`} aria-hidden={!sectionsOpen.chats}>
            <div className="zw-fold-inner">
              <div className="zw-sb-acc-body">
                {sessions.length === 0 ? (
                  <div className="zw-sb-empty">{t('sidebar.historyEmpty')}</div>
                ) : (
                  sessions.map((s) => {
                    const isCurrent = s.id === activeSessionId;
                    const isAgentRunning = Boolean(runningChatIds?.has?.(s.id));
                    const statusBadge = getSessionRunBadge(runStatesBySession?.[s.id], isAgentRunning, isCurrent);
                    const rawTitle = String(s.title || '').trim();
                    const chatTitle = (!rawTitle || (language !== 'en-US' && rawTitle === 'New creative chat') || (language === 'en-US' && rawTitle === '新建创作对话'))
                      ? t('nav.newChatTitle')
                      : rawTitle;
                    return (
                      <div
                        key={s.id}
                        className={`zw-sb-item${isCurrent ? ' on' : ''}`}
                        role="button"
                        tabIndex={0}
                        onClick={() => onSelectSession?.(s.id)}
                        onKeyDown={(e) => { if (e.key === 'Enter') onSelectSession?.(s.id); }}
                        title={chatTitle}
                      >
                        <ZwIcon name="message-square" size={14} />
                        <span className="txt">{chatTitle}</span>
                        {statusBadge ? (
                          <span className={`zw-badge ${statusBadge.badgeCls} u-p0-6`}>{statusBadge.label}</span>
                        ) : ((s.messageCount || 0) > 0 && <span className="meta zw-num">{s.messageCount}</span>)}
                        {onDeleteSession && (
                          <button
                            type="button"
                            className="zw-sb-item-del"
                            title={t('sidebar.deleteChatTitle')}
                            onClick={async (e) => {
                              e.stopPropagation();
                              if (onRequestConfirm) {
                                const ok = await onRequestConfirm({
                                  title: t('sidebar.deleteChatConfirmTitle'),
                                  message: t('sidebar.deleteChatMsg', { title: chatTitle }),
                                  detail: t('sidebar.deleteChatDetail'),
                                  confirmLabel: t('sidebar.deleteChatConfirm'),
                                  cancelLabel: t('sidebar.deleteChatCancel'),
                                  tone: 'danger',
                                });
                                if (!ok) return;
                              }
                              onDeleteSession(s.id);
                            }}
                          >
                            <ZwIcon name="trash-2" size={12} />
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>

        {/* 分组 3：历史运行与成片（默认展开，支持直接还原当次画布与成片） */}
        <div className="zw-sb-sec">
          <div className="zw-sb-acc-row">
            <button type="button" className="zw-sb-acc" aria-expanded={sectionsOpen.runs} onClick={() => toggleSec('runs')}>
              <span className={`zw-chev${sectionsOpen.runs ? ' is-open' : ''}`}>
                <ZwIcon name="chevron-right" size={13} />
              </span>
              <span>{t('sidebar.runs')}</span>
              <span className="acc-cnt zw-num">{runRecords.length}</span>
            </button>
            <button
              type="button"
              className="zw-ib"
              onClick={() => onOpenProjectTab?.(projects.find((p) => p.id === activeProjectId) || activeProjectId, 'runs')}
              title={isEn ? 'View all run details and outputs' : '查看全部运行详情与产出目录'}
            >
              <ZwIcon name="external-link" size={12} />
            </button>
          </div>
          <div className={`zw-fold-wrap${sectionsOpen.runs ? ' is-open' : ''}`} aria-hidden={!sectionsOpen.runs}>
            <div className="zw-fold-inner">
              <div className="zw-sb-acc-body">
                {runRecords.length === 0 ? (
                  <div className="zw-sb-empty">{isEn ? 'No run records yet' : '暂无运行与成片记录'}</div>
                ) : (
                  runRecords.slice(0, 12).map((r) => {
                    const stMeta = RUN_STATUS_META[r.status] || { cls: 'muted', text: r.status || '记录', enText: r.status || 'Record' };
                    const statusLabel = isEn ? stMeta.enText : stMeta.text;
                    const titleText = r.sopName || r.runId;
                    return (
                      <div
                        key={r.runId}
                        className={`zw-sb-item${r.runId === activeRunId ? ' on' : ''}`}
                        role="button"
                        tabIndex={0}
                        onClick={() => onSelectRunRecord?.(r)}
                        onKeyDown={(e) => { if (e.key === 'Enter') onSelectRunRecord?.(r); }}
                        title={`${titleText} (${statusLabel})`}
                      >
                        <i className={`zw-run-dot ${stMeta.cls}`} aria-hidden="true" />
                        <span className="txt">{titleText}</span>
                        <span className="meta zw-num">{r.mp4Path ? (isEn ? 'Film' : '成片') : formatRunTime(r.updatedAt || r.startedAt)}</span>
                        {r.projectOutDir && (
                          <button
                            type="button"
                            className="zw-sb-item-del"
                            title={isEn ? 'Open output folder' : '打开成片目录'}
                            onClick={(e) => {
                              e.stopPropagation();
                              window.zaowuAPI?.showInFolder?.(r.mp4Path || r.projectOutDir);
                            }}
                          >
                            <ZwIcon name="folder-open" size={12} />
                          </button>
                        )}
                        {onDeleteRunRecord && (
                          <button
                            type="button"
                            className="zw-sb-item-del"
                            title={isEn ? 'Delete run record' : '删除此运行记录'}
                            onClick={async (e) => {
                              e.stopPropagation();
                              if (onRequestConfirm) {
                                const ok = await onRequestConfirm({
                                  title: isEn ? 'Delete run record?' : '删除运行记录？',
                                  message: isEn ? `Delete run record "${titleText}"?` : `确定删除运行记录「${titleText}」吗？`,
                                  detail: isEn ? 'This action cannot be undone.' : '删除后该条运行记录与历史节点快照将从列表中移除，无法恢复。',
                                  confirmLabel: isEn ? 'Delete' : '删除记录',
                                  cancelLabel: isEn ? 'Keep' : '保留',
                                  tone: 'danger',
                                });
                                if (!ok) return;
                              }
                              onDeleteRunRecord(r);
                            }}
                          >
                            <ZwIcon name="trash-2" size={12} />
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>

        {/* 分组 4：项目归属分组（可折叠） */}
        <div className="zw-sb-sec">
          <div className="zw-sb-acc-row">
            <button type="button" className="zw-sb-acc" aria-expanded={sectionsOpen.projects} onClick={() => toggleSec('projects')}>
              <span className={`zw-chev${sectionsOpen.projects ? ' is-open' : ''}`}>
                <ZwIcon name="chevron-right" size={13} />
              </span>
              <span>{t('sidebar.projects')}</span>
              <span className="acc-cnt zw-num">{projects.length}</span>
            </button>
            <button
              type="button"
              className="zw-ib"
              onClick={() => {
                setSectionsOpen((p) => ({ ...p, projects: true }));
                setCreatingProj((v) => !v);
              }}
              title={isEn ? 'New Project' : '新建项目'}
            >
              <ZwIcon name="plus" size={14} />
            </button>
          </div>
          <div className={`zw-fold-wrap${sectionsOpen.projects ? ' is-open' : ''}`} aria-hidden={!sectionsOpen.projects}>
            <div className="zw-fold-inner">
              <div className="zw-sb-acc-body">
                {creatingProj && (
                  <div style={{ display: 'flex', gap: 6, margin: '4px 0 8px' }}>
                    <input
                      ref={newProjInputRef}
                      type="text"
                      className="zw-inp"
                      style={{ height: 28, padding: '0 8px', fontSize: 'var(--fs-12)' }}
                      placeholder={isEn ? 'New project name...' : '输入新项目名称...'}
                      value={newProjName}
                      autoFocus
                      onChange={(e) => setNewProjName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleConfirmCreateProj();
                        else if (e.key === 'Escape') {
                          e.stopPropagation();
                          setCreatingProj(false);
                          setNewProjName('');
                        }
                      }}
                    />
                    <button type="button" className="zw-btn sm pri" onClick={handleConfirmCreateProj}>{isEn ? 'Create' : '创建'}</button>
                  </div>
                )}

                {projects.length === 0 ? (
                  <div className="zw-sb-empty">{isEn ? 'No projects' : '暂无项目'}</div>
                ) : (
                  projects.map((proj) => {
                    const isSel = proj.id === activeProjectId;
                    const projSessions = (proj.sessionIds || [])
                      .map((sid) => sessions.find((s) => s.id === sid))
                      .filter(Boolean);
                    const artifactCount = (proj.artifacts || []).length;
                    const runCount = (proj.runRecords || []).length;
                    return (
                      <React.Fragment key={proj.id}>
                        <button
                          type="button"
                          className={`zw-sb-item${isSel ? ' on' : ''}`}
                          onClick={() => onSelectProject?.(proj.id)}
                        >
                          <ZwIcon name={isSel ? 'folder-open' : 'folder'} size={15} />
                          <span className="txt">
                            {(proj.id === 'proj_ungrouped' || proj.isDefaultUngrouped || proj.name === '未分组项目')
                              ? t('nav.ungroupedProject')
                              : proj.name}
                          </span>
                          <span className="meta zw-num">{projSessions.length || (isSel ? (isEn ? 'Active' : '当前') : '')}</span>
                        </button>
                        {isSel && (
                          <div className="zw-sb-sub">
                            <button type="button" className="zw-sb-item" onClick={() => onOpenProjectTab?.(proj, 'artifacts')}>
                              <ZwIcon name="film" size={13} />
                              <span className="txt">{isEn ? 'Artifacts & Renders' : '产物 · 成片与分镜'}</span>
                              <span className="meta zw-num">{artifactCount}</span>
                            </button>
                            <button type="button" className="zw-sb-item" onClick={() => onOpenProjectTab?.(proj, 'runs')}>
                              <ZwIcon name="history" size={13} />
                              <span className="txt">{isEn ? 'Project Run History' : '本项目运行记录'}</span>
                              <span className="meta zw-num">{runCount}</span>
                            </button>
                          </div>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>

        {/* 分组 5：SOP 工作流库（直达填单 + 后台运行徽标 + 逐条删除） */}
        <div className="zw-sb-sec">
          <div className="zw-sb-acc-row">
            <button type="button" className="zw-sb-acc" aria-expanded={sectionsOpen.sops} onClick={() => toggleSec('sops')}>
              <span className={`zw-chev${sectionsOpen.sops ? ' is-open' : ''}`}>
                <ZwIcon name="chevron-right" size={13} />
              </span>
              <span>{t('sidebar.sops')}</span>
              {runningSopCount > 0 && (
                <span className="zw-badge acc zw-num u-p0-6" title={isEn ? 'Background SOP running' : '有 SOP 正在后台运行'}>
                  {isEn ? `Running ${runningSopCount}` : `运行 ${runningSopCount}`}
                </span>
              )}
              <span className="acc-cnt zw-num">{sops.length}</span>
            </button>
            <button
              type="button"
              className="zw-ib"
              onClick={() => onOpenMarket?.('new')}
              title={isEn ? 'New or import SOP' : '新建或导入 SOP'}
            >
              <ZwIcon name="plus" size={14} />
            </button>
          </div>
          <div className={`zw-fold-wrap${sectionsOpen.sops ? ' is-open' : ''}`} aria-hidden={!sectionsOpen.sops}>
            <div className="zw-fold-inner">
              <div className="zw-sb-acc-body">
                {sops.length === 0 ? (
                  <div className="zw-sb-empty">{isEn ? 'No local workflows' : '暂无本地工作流'}</div>
                ) : (
                  sops.map((item) => {
                    const name = item.sop?.meta?.name || item.fileName || (isEn ? 'Untitled SOP' : '未命名 SOP');
                    const sopId = item.sop?.meta?.id || '';
                    const isCur = item.filePath === activeSopPath;
                    const sopRun = sopId ? runningSopMap[sopId] : null;
                    const isWaitingReview = Boolean(sopRun?.isWaitingReview || sopRun?.status === 'waiting_review');
                    const progressText = sopRun
                      ? (isWaitingReview
                        ? (isEn ? 'Review' : '待审核')
                        : (sopRun.stepText
                          || (Number(sopRun.totalCount) > 0 ? `${sopRun.completedCount || 0}/${sopRun.totalCount}` : (isEn ? 'Running' : '运行中'))))
                      : '';
                    const itemTooltip = sopRun
                      ? `${name} · ${isWaitingReview ? (isEn ? 'Pending review' : '待人工审核，点右侧徽标回到表单确认') : `${progressText}`}`
                      : `${name}`;

                    return (
                      <div
                        key={item.filePath}
                        className={`zw-sb-item zw-sb-sop-item${isCur ? ' on' : ''}`}
                        role="button"
                        tabIndex={0}
                        onClick={() => onSelectSop?.(item)}
                        onKeyDown={(e) => { if (e.key === 'Enter') onSelectSop?.(item); }}
                        title={itemTooltip}
                      >
                        <ZwIcon name="workflow" size={14} />
                        <span className="txt">{name}</span>
                        {sopRun ? (
                          <button
                            type="button"
                            className={`zw-sb-sop-run${isWaitingReview ? ' is-wait' : ''}`}
                            title={isWaitingReview ? (isEn ? 'Pending Review' : '待审核：点击直达表单确认') : (isEn ? 'Running in background' : '后台运行中：点击查看实时进度')}
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenSopForm?.(item, sopRun);
                            }}
                          >
                            <ZwIcon
                              name={isWaitingReview ? 'clipboard-check' : 'loader-circle'}
                              size={11}
                              className={isWaitingReview ? '' : 'zw-spin'}
                            />
                            <span className="zw-num">{progressText}</span>
                          </button>
                        ) : onOpenSopForm ? (
                          <button
                            type="button"
                            className="zw-sb-sop-fill"
                            title={isEn ? `Open form for ${name}` : `直接打开「${name}」员工填单表单`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenSopForm(item, null);
                            }}
                          >
                            {isEn ? 'Run' : '填单'}
                          </button>
                        ) : null}
                        {onDeleteSop && (
                          <button
                            type="button"
                            className="zw-sb-item-del"
                            title={isEn ? 'Delete SOP workflow' : '删除此 SOP 工作流'}
                            onClick={async (e) => {
                              e.stopPropagation();
                              if (onRequestConfirm) {
                                const ok = await onRequestConfirm({
                                  title: isEn ? 'Delete workflow?' : '删除工作流文件？',
                                  message: isEn ? `Delete SOP workflow "${name}"?` : `确定删除 SOP 工作流「${name}」吗？`,
                                  detail: isEn ? 'This action cannot be undone.' : '本地工作流文件将被删除且不会在重启后自动还原，请确认是否继续。',
                                  confirmLabel: isEn ? 'Delete' : '确认删除',
                                  cancelLabel: isEn ? 'Cancel' : '取消',
                                  tone: 'danger',
                                });
                                if (!ok) return;
                              }
                              onDeleteSop(item);
                            }}
                          >
                            <ZwIcon name="trash-2" size={12} />
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
                <button type="button" className="zw-sb-item" onClick={() => onOpenMarket?.('market')}>
                  <ZwIcon name="layout-grid" size={14} />
                  <span className="txt">{isEn ? 'SOP Marketplace & Templates' : '打开 SOP 市场与模板导入'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 底部反馈直通车（位于设置上方，持久但不打扰） */}
      <div className="zw-sb-feedback-row">
        <FeedbackTrigger
          variant="sidebar-foot"
          appState={appState}
          area={feedbackArea}
          language={language}
          onShowToast={onShowToast}
        />
      </div>

      {/* 底部用户区 */}
      <div className="zw-sb-foot">
        <span className="zw-avatar">{avatarChar}</span>
        <div style={{ lineHeight: 1.3, minWidth: 0, flex: 1 }}>
          <div className="u-ellipsis u-fs13 u-fw5">
            {displayName}
          </div>
          <div className="u-ellipsis u-fs11 u-c3">
            {displayRole}
          </div>
        </div>
        <button type="button" className="zw-ib" onClick={() => onOpenSettings?.('general')} title={t('sidebar.settings')}>
          <ZwIcon name="settings" size={16} />
        </button>
      </div>
    </aside>
  );
}
