import React, { useState, useEffect, useRef, useCallback } from 'react';
import { usePresence } from '../../hooks/usePresence.js';
import { useI18n } from '../../hooks/useI18n.js';
import { toMediaUrl } from '../../utils/output-format.js';
import { ZwIcon } from '../Icons.jsx';
import { CARD_TYPE_META, normalizeNodeKind, getResultImage, resolveNodeDownloadable } from './CardNode.jsx';

export function AssetsAndBoardsDrawer({
  drawerKind,
  drawerTab,
  setDrawerKind,
  setDrawerTab,
  boardsList,
  boardMeta,
  agentFocus,
  characterBank,
  completedNodes,
  onAppendSideCards,
  onLoadBoard,
  onStartRenameBoard,
  onDeleteBoard,
  onFocusCompletedNode,
  onDownloadNode,
  onDownloadFile,
  language = 'zh-CN',
}) {
  const isEn = language === 'en-US';
  const drawerPresence = usePresence(Boolean(drawerKind), 170);
  const lastKindRef = useRef(drawerKind);
  if (drawerKind) lastKindRef.current = drawerKind;
  const activeKind = drawerKind || lastKindRef.current;

  useEffect(() => {
    if (!drawerKind) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setDrawerKind('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerKind, setDrawerKind]);

  if (!drawerPresence.mounted || !activeKind) return null;

  return (
    <div className="zw-insp u-top0 u-bot0" data-state={drawerPresence.state} onClick={(e) => e.stopPropagation()}>
      <div className="u-p12-14 u-bb u-flex u-ac u-g8">
        <b>{activeKind === 'assets' ? (isEn ? 'Assets & Character Bank' : '资产库与角色库') : (isEn ? 'Boards & Outputs' : '画板与产出管理')}</b>
        <span className="u-f1" />
        <button type="button" className="zw-ib" onClick={() => setDrawerKind('')}>
          <ZwIcon name="x" size={15} />
        </button>
      </div>
      {activeKind === 'history' && (
        <div style={{ display: 'flex', gap: 6, padding: '8px 14px 0', borderBottom: '1px solid var(--line)' }}>
          <button
            type="button"
            className={`zw-tbtn${drawerTab === 'boards' ? ' on' : ''} u-f1 u-jc u-pb8`}
            onClick={() => setDrawerTab('boards')}
          >
            {isEn ? 'All Boards' : '全部画板'} (<span className="zw-num">{boardsList.length}</span>)
          </button>
          <button
            type="button"
            className={`zw-tbtn${drawerTab === 'nodes' ? ' on' : ''} u-f1 u-jc u-pb8`}
            onClick={() => setDrawerTab('nodes')}
          >
            {isEn ? 'Board Outputs' : '本板已产出'} (<span className="zw-num">{completedNodes.length}</span>)
          </button>
        </div>
      )}
      <div className="u-f1 u-ova u-p14 u-grid u-g10 u-ac-start">
        {activeKind === 'assets' ? (
          <>
            <div className="u-fs12 u-c3">
              {isEn ? 'Character Bank' : '角色库'}（{isEn ? 'Saved ' : '已保存 '}
              <span className="zw-num">{characterBank.length}</span>
              {isEn ? ' items' : ' 个形象'}）
            </div>
            {characterBank.map((ch) => (
              <div key={ch.id} className="u-flex u-ac u-g8 u-p8 u-bd u-r10">
                <img src={toMediaUrl(ch.path)} alt={ch.name} style={{ width: 40, height: 40, borderRadius: 6, objectFit: 'cover' }} />
                <div className="u-f1 u-minw0">
                  <b className="u-fs12">{ch.name}</b>
                  <div className="u-fs11 u-c3">{isEn ? `Use @${ch.name} in prompt` : `可在提示词写 @${ch.name}`}</div>
                </div>
                {ch.path && onDownloadFile && (
                  <button
                    type="button"
                    className="zw-ib"
                    title={isEn ? 'Download File' : '下载到本地'}
                    onClick={(e) => { e.stopPropagation(); onDownloadFile(ch.path, ch.name); }}
                  >
                    <ZwIcon name="download" size={13} />
                  </button>
                )}
                <button
                  type="button"
                  className="zw-btn sm"
                  onClick={() => onAppendSideCards(null, [{ type: 'character', data: { title: ch.name, imagePath: ch.path, prompt: ch.prompt, status: 'done' } }])}
                >
                  {isEn ? 'Insert' : '插入画布'}
                </button>
              </div>
            ))}
            {characterBank.length === 0 && (
              <div className="u-fs12 u-c3">
                {isEn
                  ? 'Select a character card and click Save to Bank to reuse across boards.'
                  : '选中人物卡片后点击「存入角色库」，即可在此跨画布复用形象。'}
              </div>
            )}
          </>
        ) : drawerTab === 'boards' ? (
          boardsList.map((b) => {
            const isCurrent = b.id === boardMeta.id;
            const isAgentWorking = agentFocus?.targetCanvas === 'infinite' && agentFocus?.boardId === b.id;
            return (
              <div key={b.id} className={`zw-board-mgr-item${isCurrent ? ' on' : ''}`}>
                <div
                  className="u-f1 u-minw0 u-ptr"
                  onClick={() => onLoadBoard(b.id)}
                >
                  <div className="u-flex u-ac u-g6">
                    <b className="u-ellipsis u-fs12">{b.title}</b>
                    {isAgentWorking && <span className="zw-badge ok">Agent 操作中</span>}
                    {isCurrent && <span className="zw-badge">当前</span>}
                  </div>
                  <div className="u-fs11 u-c3 u-mt2">
                    共 <span className="zw-num">{b.nodeCount || 0}</span> 张节点 · 点击切入此画板
                  </div>
                </div>
                <button
                  type="button"
                  className="zw-ib"
                  title="重命名此画板"
                  onClick={() => onStartRenameBoard(b)}
                >
                  <ZwIcon name="square-pen" size={12} />
                </button>
                <button
                  type="button"
                  className="zw-ib"
                  title="删除此画板"
                  onClick={() => onDeleteBoard(b.id)}
                >
                  <ZwIcon name="trash" size={12} />
                </button>
              </div>
            );
          })
        ) : completedNodes.length === 0 ? (
          <div className="u-fs12 u-c3">
            当前画板暂无已生成产出的节点；双击空白处新增卡片并生成即可在此定位。
          </div>
        ) : (
          completedNodes.map((n) => (
            <div key={n.id} className="u-flex u-ac u-g6">
              <button
                type="button"
                className="zw-todo u-f1 u-minw0"
                onClick={() => onFocusCompletedNode(n)}
              >
                <b>{n.data?.title || n.id}</b>
                <span>{isEn ? 'Click to focus card' : '点击移动镜头定位回卡片'}</span>
              </button>
              {onDownloadNode && (
                <button
                  type="button"
                  className="zw-ib"
                  title={isEn ? 'Download File' : '下载到本地'}
                  onClick={(e) => { e.stopPropagation(); onDownloadNode(n); }}
                >
                  <ZwIcon name="download" size={14} />
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export function FullscreenNodeViewer({
  viewerNode,
  onDownloadNode,
  onRevealNodeFile,
  language = 'zh-CN',
  onClose,
}) {
  const isEn = language === 'en-US';
  const viewerPresence = usePresence(Boolean(viewerNode), 170);
  const lastViewerRef = useRef(viewerNode);
  if (viewerNode) lastViewerRef.current = viewerNode;
  const activeViewer = viewerNode || lastViewerRef.current;

  const [zoom, setZoom] = useState(1);
  const [actualPixelMode, setActualPixelMode] = useState(false);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [naturalSize, setNaturalSize] = useState({ w: 0, h: 0 });
  const dragStartRef = useRef(null);
  const viewerStageRef = useRef(null);

  useEffect(() => {
    setZoom(1);
    setActualPixelMode(false);
    setPan({ x: 0, y: 0 });
    setIsDragging(false);
    const aw = Number(viewerNode?.data?.actualWidth || 0);
    const ah = Number(viewerNode?.data?.actualHeight || 0);
    setNaturalSize(aw > 0 && ah > 0 ? { w: aw, h: ah } : { w: 0, h: 0 });
  }, [viewerNode?.id, viewerNode?.data?.imagePath, viewerNode?.data?.actualWidth, viewerNode?.data?.actualHeight]);

  useEffect(() => {
    if (!viewerNode) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewerNode, onClose]);

  const imageFile = activeViewer ? getResultImage(activeViewer.data) : '';
  const isImagePreview = Boolean(
    activeViewer
    && !activeViewer.data?.videoPath
    && !activeViewer.data?.audioPath
    && imageFile,
  );
  const clampZoomVal = (z) => Math.max(0.5, Math.min(3, Math.round(z * 100) / 100));
  const handleStepZoom = useCallback((delta) => {
    setActualPixelMode(false);
    setZoom((prev) => {
      const next = clampZoomVal(prev + delta);
      if (next <= 1) setPan({ x: 0, y: 0 });
      return next;
    });
  }, []);

  useEffect(() => {
    const el = viewerStageRef.current;
    if (!el || !isImagePreview || !viewerPresence.mounted) return undefined;
    const onNativeWheel = (e) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.2 : -0.2;
      handleStepZoom(delta);
    };
    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, [isImagePreview, viewerPresence.mounted, handleStepZoom]);

  if (!viewerPresence.mounted || !activeViewer) return null;

  const dl = resolveNodeDownloadable(activeViewer);
  const canPan = isImagePreview && (actualPixelMode || zoom > 1);
  const displayW = naturalSize.w || Number(activeViewer.data?.actualWidth || 0);
  const displayH = naturalSize.h || Number(activeViewer.data?.actualHeight || 0);

  const handleResetFit = () => {
    setActualPixelMode(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };
  const handleEnableActual = () => {
    setActualPixelMode(true);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  return (
    <div className="zw-ov" data-state={viewerPresence.state} onClick={onClose}>
      <div className="zw-big" data-state={viewerPresence.state} style={{ width: 'min(1280px, 95vw)', height: 'min(820px, 92vh)' }} onClick={(e) => e.stopPropagation()}>
        <div className="zw-big-h">
          <b>{activeViewer.data?.title || (isEn ? 'Output Preview' : '产物查看')}</b>
          {isImagePreview && displayW > 0 && displayH > 0 && (
            <span className="zw-mono zw-num zw-viewer-dims">{displayW} × {displayH}</span>
          )}
          <span className="sp" />
          {isImagePreview && (
            <div className="zw-viewer-controls">
              <button
                type="button"
                className="zw-btn sm ghost"
                aria-label={isEn ? 'Zoom Out' : '缩小'}
                disabled={!actualPixelMode && zoom <= 0.5}
                onClick={() => handleStepZoom(-0.25)}
              >
                <ZwIcon name="zoom-out" size={13} />
              </button>
              <span className="zw-mono zw-num zw-viewer-zoom-val">
                {actualPixelMode ? '1:1' : `${Math.round(zoom * 100)}%`}
              </span>
              <button
                type="button"
                className="zw-btn sm ghost"
                aria-label={isEn ? 'Zoom In' : '放大'}
                disabled={!actualPixelMode && zoom >= 3}
                onClick={() => handleStepZoom(0.25)}
              >
                <ZwIcon name="zoom-in" size={13} />
              </button>
              <button
                type="button"
                className={`zw-btn sm ${!actualPixelMode && zoom === 1 ? 'acc' : 'ghost'}`}
                onClick={handleResetFit}
              >
                {isEn ? 'Fit' : '适应屏幕'}
              </button>
              <button
                type="button"
                className={`zw-btn sm ${actualPixelMode ? 'acc' : 'ghost'}`}
                onClick={handleEnableActual}
              >
                {isEn ? '1:1' : '1:1 原图'}
              </button>
            </div>
          )}
          {dl.canDownload && onDownloadNode && (
            <button
              type="button"
              className="zw-btn sm pri"
              onClick={() => onDownloadNode(activeViewer)}
            >
              <ZwIcon name="download" size={13} />
              <span>{dl.isTextOnly ? (isEn ? 'Export Text' : '导出文本') : (isEn ? 'Download' : '下载到本地')}</span>
            </button>
          )}
          {dl.filePath && onRevealNodeFile && typeof window !== 'undefined' && window.zaowuAPI?.showInFolder && (
            <button
              type="button"
              className="zw-btn sm ghost"
              onClick={() => onRevealNodeFile(activeViewer)}
            >
              <ZwIcon name="folder-open" size={13} />
              <span>{isEn ? 'Show in Folder' : '打开所在文件夹'}</span>
            </button>
          )}
          <button type="button" className="zw-ib" onClick={onClose}>
            <ZwIcon name="x" size={18} />
          </button>
        </div>
        <div
          ref={viewerStageRef}
          className={`zw-viewer-stage${canPan ? ' can-pan' : ''}${isDragging ? ' is-dragging' : ''}`}
          onMouseDown={canPan ? (e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            setIsDragging(true);
            dragStartRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
          } : undefined}
          onMouseMove={canPan ? (e) => {
            if (!isDragging || !dragStartRef.current) return;
            const dx = e.clientX - dragStartRef.current.x;
            const dy = e.clientY - dragStartRef.current.y;
            setPan({ x: dragStartRef.current.panX + dx, y: dragStartRef.current.panY + dy });
          } : undefined}
          onMouseUp={() => { setIsDragging(false); dragStartRef.current = null; }}
          onMouseLeave={() => { setIsDragging(false); dragStartRef.current = null; }}
        >
          {activeViewer.data?.videoPath ? (
            <video controls autoPlay src={`${toMediaUrl(activeViewer.data.videoPath)}`} className="u-mw100 u-mh100 u-r8" />
          ) : activeViewer.data?.audioPath ? (
            <audio controls autoPlay src={`${toMediaUrl(activeViewer.data.audioPath)}`} />
          ) : imageFile ? (
            <img
              src={toMediaUrl(imageFile)}
              alt={isEn ? 'Fullscreen Preview' : '全屏预览'}
              draggable={false}
              className={`zw-viewer-img${actualPixelMode ? ' is-actual' : ''}`}
              style={actualPixelMode
                ? {
                    width: displayW > 0 ? displayW : 'auto',
                    height: displayH > 0 ? displayH : 'auto',
                    transform: `translate3d(${pan.x}px, ${pan.y}px, 0)`,
                  }
                : {
                    transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                  }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (actualPixelMode || zoom !== 1) handleResetFit();
                else {
                  setActualPixelMode(false);
                  setZoom(2);
                }
              }}
              onLoad={(e) => {
                const nw = Number(e.currentTarget?.naturalWidth || 0);
                const nh = Number(e.currentTarget?.naturalHeight || 0);
                if (nw > 0 && nh > 0) setNaturalSize({ w: nw, h: nh });
              }}
            />
          ) : (
            <div style={{ background: 'var(--surface)', color: 'var(--text)', padding: 24, borderRadius: 12, maxWidth: 680, maxHeight: '100%', overflow: 'auto', whiteSpace: 'pre-wrap' }}>
              {activeViewer.data?.textResult || ''}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function BoardFloatingMenus({
  addMenuPos,
  ctxMenu,
  nodes,
  onAddNodeByType,
  onArrangeByType,
  onEditStage3D,
  onOpenViewer,
  onDownloadNode,
  onRevealNodeFile,
  onRunNode,
  onDeleteNode,
  onCloseCtx,
  language = 'zh-CN',
}) {
  const { t } = useI18n(language);
  const addPresence = usePresence(Boolean(addMenuPos), 160);
  const ctxPresence = usePresence(Boolean(ctxMenu), 160);
  const lastAddRef = useRef(addMenuPos);
  const lastCtxRef = useRef(ctxMenu);
  if (addMenuPos) lastAddRef.current = addMenuPos;
  if (ctxMenu) lastCtxRef.current = ctxMenu;
  const activeAdd = addMenuPos || lastAddRef.current;
  const activeCtx = ctxMenu || lastCtxRef.current;
  const ctxTargetNode = activeCtx?.kind === 'node'
    ? nodes.find((n) => n.id === activeCtx.nodeId) || null
    : null;
  const ctxTargetKind = ctxTargetNode ? normalizeNodeKind(ctxTargetNode.type) : '';
  const ctxDownloadable = resolveNodeDownloadable(ctxTargetNode);
  const canPreviewCtxNode = Boolean(
    ctxTargetNode
    && (getResultImage(ctxTargetNode.data) || ctxTargetNode.data?.videoPath || ctxTargetNode.data?.audioPath || ctxTargetNode.data?.textResult),
  );

  return (
    <>
      {addPresence.mounted && activeAdd && (
        <div className="zw-menu from-tl" data-state={addPresence.state} style={{ left: activeAdd.x, top: activeAdd.y, minWidth: 260 }} onClick={(e) => e.stopPropagation()}>
          <h6>{language === 'en-US' ? 'Add Creative Card' : '新增创作节点卡片'}</h6>
          {Object.entries(CARD_TYPE_META).map(([type, info]) => (
            <button key={type} type="button" onClick={() => onAddNodeByType(type, activeAdd.flowPos)}>
              <span className="mi" style={{ color: info.portVar }}><ZwIcon name={info.icon} size={14} /></span>
              <span className="md"><b>{info.labelKey ? t(info.labelKey) : info.label}</b><span>{info.descKey ? t(info.descKey) : info.desc}</span></span>
            </button>
          ))}
        </div>
      )}

      {ctxPresence.mounted && activeCtx && (
        <div className="zw-menu from-tl" data-state={ctxPresence.state} style={{ left: activeCtx.x, top: activeCtx.y }} onClick={(e) => e.stopPropagation()}>
          {activeCtx.kind === 'pane' ? (
            <>
              <h6>{t('infinite.menu.paneActions')}</h6>
              <button type="button" onClick={() => { onAddNodeByType('image', activeCtx.flowPos); onCloseCtx(); }}>
                <ZwIcon name="image" size={14} /><span>{t('infinite.menu.addImage')}</span>
              </button>
              <button type="button" onClick={() => { onAddNodeByType('video', activeCtx.flowPos); onCloseCtx(); }}>
                <ZwIcon name="video" size={14} /><span>{t('infinite.menu.addVideo')}</span>
              </button>
              <button type="button" onClick={() => { onAddNodeByType('stage3d', activeCtx.flowPos); onCloseCtx(); }}>
                <ZwIcon name="box" size={14} /><span>{t('infinite.menu.addStage3d')}</span>
              </button>
              <button type="button" onClick={() => { onArrangeByType(); onCloseCtx(); }}>
                <ZwIcon name="layout-grid" size={14} /><span>{t('infinite.menu.arrange')}</span>
              </button>
            </>
          ) : (
            <>
              <h6>{t('infinite.menu.nodeActions')}</h6>
              {ctxTargetKind === 'stage3d' && (
                <button type="button" onClick={() => { onEditStage3D(activeCtx.nodeId); onCloseCtx(); }}>
                  <ZwIcon name="box" size={14} /><span>{t('infinite.menu.openStage3d')}</span>
                </button>
              )}
              {ctxTargetKind !== 'note' && (
                <button type="button" onClick={() => { onRunNode(activeCtx.nodeId); onCloseCtx(); }}>
                  <ZwIcon name="sparkles" size={14} /><span>{t('infinite.menu.runCard')}</span>
                </button>
              )}
              {ctxDownloadable.canDownload && onDownloadNode && (
                <>
                  <hr />
                  <button
                    type="button"
                    data-action="download-node"
                    onClick={() => { onDownloadNode(ctxTargetNode); onCloseCtx(); }}
                  >
                    <ZwIcon name="download" size={14} />
                    <span>{ctxDownloadable.isTextOnly ? t('infinite.menu.exportText') : t('infinite.menu.downloadFile')}</span>
                  </button>
                  {ctxDownloadable.filePath && onRevealNodeFile && typeof window !== 'undefined' && window.zaowuAPI?.showInFolder && (
                    <button
                      type="button"
                      data-action="reveal-node"
                      onClick={() => { onRevealNodeFile(ctxTargetNode); onCloseCtx(); }}
                    >
                      <ZwIcon name="folder-open" size={14} />
                      <span>{t('infinite.menu.showInFolder')}</span>
                    </button>
                  )}
                  {canPreviewCtxNode && onOpenViewer && (
                    <button
                      type="button"
                      data-action="fullscreen-node"
                      onClick={() => { onOpenViewer(activeCtx.nodeId); onCloseCtx(); }}
                    >
                      <ZwIcon name="maximize" size={14} />
                      <span>{t('infinite.menu.fullscreen')}</span>
                    </button>
                  )}
                </>
              )}
              <hr />
              <button type="button" style={{ color: 'var(--err)' }} onClick={() => { onDeleteNode(activeCtx.nodeId); onCloseCtx(); }}>
                <ZwIcon name="trash" size={14} /><span>{t('infinite.menu.deleteCard')}</span>
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}

export function BoardHeader({
  boardsList,
  boardMeta,
  agentFocus,
  renamingBoardId,
  renameDraft,
  setRenameDraft,
  setRenamingBoardId,
  onConfirmRename,
  onCreateNewBoard,
  onLoadBoard,
  onDeleteBoard,
  followAgent,
  onToggleFollowAgent,
  drawerKind,
  setDrawerKind,
  completedCount,
  maximized,
  onToggleMax,
  isTriMode,
  onClosePanel,
  drillContext,
  selectedNode,
  onCommitToExpertNode,
  onClearDrill,
  language = 'zh-CN',
}) {
  const { isEn, t } = useI18n(language);
  return (
    <>
      <div className="zw-phead">
        <ZwIcon name="zw-infinite" size={16} />
        <b>{t('infinite.title')}</b>
        {renamingBoardId === boardMeta.id ? (
          <input
            type="text"
            className="zw-inp xs"
            style={{ maxWidth: 168, height: 26, fontSize: 'var(--fs-12)' }}
            value={renameDraft}
            autoFocus
            onChange={(e) => setRenameDraft(e.target.value)}
            onBlur={() => onConfirmRename(boardMeta.id, renameDraft)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onConfirmRename(boardMeta.id, renameDraft);
              else if (e.key === 'Escape') setRenamingBoardId('');
            }}
          />
        ) : (
          <select
            className="zw-sel xs"
            style={{ maxWidth: 190, minWidth: 110 }}
            value={boardMeta.id}
            onChange={(e) => {
              if (e.target.value === '__new__') onCreateNewBoard();
              else onLoadBoard(e.target.value);
            }}
          >
            {boardsList.map((b) => (
              <option key={b.id} value={b.id}>
                {b.title}{agentFocus?.targetCanvas === 'infinite' && agentFocus?.boardId === b.id ? (isEn ? ' [Agent Active]' : ' [Agent 操作中]') : ''}
              </option>
            ))}
            <option value="__new__">{isEn ? '+ New Blank Board…' : '+ 新建空白画板…'}</option>
          </select>
        )}

        <button
          type="button"
          className="zw-ib"
          title={isEn ? 'Rename current board' : '重命名当前画板'}
          onClick={(e) => {
            e.stopPropagation();
            setRenameDraft(boardMeta.title || '');
            setRenamingBoardId(boardMeta.id);
          }}
        >
          <ZwIcon name="square-pen" size={13} />
        </button>

        <button
          type="button"
          className="zw-ib"
          title={isEn ? 'Delete current board' : '删除当前画板'}
          onClick={(e) => {
            e.stopPropagation();
            onDeleteBoard(boardMeta.id);
          }}
        >
          <ZwIcon name="trash" size={13} />
        </button>

        <span className="sp" />

        {onToggleFollowAgent && (
          <button
            type="button"
            className={`zw-tbtn${followAgent ? ' on' : ''}`}
            title={isEn ? 'Follow Agent camera' : '跟随 Agent 视角：开启后操作任意画板或节点将自动切换并移动镜头聚焦'}
            onClick={(e) => {
              e.stopPropagation();
              onToggleFollowAgent();
            }}
          >
            <ZwIcon name="crosshair" size={13} />
            <span className="lb">{t('infinite.follow')}</span>
          </button>
        )}

        <button
          type="button"
          className={`zw-tbtn${drawerKind === 'assets' ? ' on' : ''}`}
          title={isEn ? 'Open Assets & Character Bank' : '打开跨画板素材资产库'}
          onClick={() => setDrawerKind((k) => (k === 'assets' ? '' : 'assets'))}
        >
          <ZwIcon name="folder-open" size={14} />
          <span className="lb">{t('infinite.assets')}</span>
        </button>

        <button
          type="button"
          className={`zw-tbtn${drawerKind === 'history' ? ' on' : ''}`}
          title={isEn ? `Boards (${boardsList.length}) · Outputs (${completedCount})` : `画板与产出管理（共 ${boardsList.length} 块画板 · 本板 ${completedCount} 项产出）`}
          onClick={() => setDrawerKind((k) => (k === 'history' ? '' : 'history'))}
        >
          <ZwIcon name="layers" size={14} />
          <span className="lb">{t('infinite.boards')} (<span className="zw-num">{boardsList.length}</span>)</span>
        </button>

        <button type="button" className="zw-ib" onClick={onToggleMax} title={maximized ? (isEn ? 'Restore' : '恢复大小') : (isEn ? 'Maximize' : '最大化无限画布')}>
          <ZwIcon name={maximized ? 'minimize' : 'maximize'} size={15} />
        </button>

        {!isTriMode && (
          <button type="button" className="zw-ib" onClick={onClosePanel} title={isEn ? 'Close Infinite Canvas' : '收起无限画布'}>
            <ZwIcon name="x" size={16} />
          </button>
        )}
      </div>

      {drillContext?.nodeId && (
        <div className="u-flex u-ac u-g8 u-p6-12 u-bg-acc-soft u-bb u-fs12">
          <ZwIcon name="sparkles" size={13} />
          <span>
            正在无限画布精调「{drillContext.nodeTitle}」
            {typeof selectedNode?.data?.drillShotIndex === 'number'
              ? ` · 镜 ${selectedNode.data.drillShotNo || selectedNode.data.drillShotIndex + 1}`
              : ''}
          </span>
          <span className="u-f1" />
          {selectedNode && (getResultImage(selectedNode.data) || selectedNode.data?.videoPath) && (
            <button
              type="button"
              className="zw-btn sm pri"
              onClick={() => {
                const mediaPath = getResultImage(selectedNode.data) || selectedNode.data?.videoPath || '';
                const hasShotIdx = typeof selectedNode.data?.drillShotIndex === 'number';
                const shotIndex = hasShotIdx ? selectedNode.data.drillShotIndex : undefined;
                const shotNo = selectedNode.data?.drillShotNo ?? (hasShotIdx ? shotIndex + 1 : undefined);
                onCommitToExpertNode?.({
                  prompt: '',
                  ...(hasShotIdx ? { shotIndex } : {}),
                  chosenVariant: {
                    path: mediaPath,
                    mediaKind: selectedNode.data?.videoPath && !getResultImage(selectedNode.data) ? 'video' : 'image',
                    label: selectedNode.data?.title || '无限画布定稿',
                    ...(hasShotIdx ? { shotIndex } : {}),
                    ...(shotNo !== undefined ? { shotNo } : {}),
                    _placeholder: Boolean(selectedNode.data?._placeholder === true),
                  },
                });
              }}
            >
              {typeof selectedNode?.data?.drillShotIndex === 'number'
                ? `回传定稿（镜 ${selectedNode.data.drillShotNo || selectedNode.data.drillShotIndex + 1}）`
                : '回传定稿'}
            </button>
          )}
          <button type="button" className="zw-btn sm ghost" onClick={onClearDrill}>返回工作流画布</button>
        </div>
      )}
    </>
  );
}
