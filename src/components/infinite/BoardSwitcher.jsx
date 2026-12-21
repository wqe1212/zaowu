import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ZwIcon } from '../Icons.jsx';
import { toMediaUrl } from '../../utils/output-format.js';
import useThumbnail from '../../hooks/useThumbnail.js';
import { getResultImage } from './CardNode.jsx';
import './BoardSwitcher.css';

export const MAX_BOARD_SWITCH_ITEMS = 20;
const DIRECT_MEDIA_RE = /^(?:https?:|data:|blob:|zaowu-media:)/i;

function pickPreviewPathFromNode(node) {
  if (!node || typeof node !== 'object') return '';
  const data = node.data && typeof node.data === 'object' ? node.data : {};
  const direct = getResultImage(data);
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  // 兼容旧版画布节点与不同卡片的封面字段
  const fallbackFields = [
    data.thumbnailPath, data.thumbPath, data.previewPath, data.coverPath,
    data.startPngPath, data.snapshotPath, data.videoPoster,
  ];
  for (const item of fallbackFields) {
    if (typeof item === 'string' && item.trim()) return item.trim();
  }
  const variants = Array.isArray(data.variants)
    ? data.variants
    : (Array.isArray(data.images) ? data.images : []);
  for (const item of variants) {
    if (typeof item === 'string' && item.trim()) return item.trim();
    if (item && typeof item === 'object') {
      const p = item.path || item.imagePath || item.filePath || item.url || '';
      if (typeof p === 'string' && p.trim()) return p.trim();
    }
  }
  return '';
}

/** 从一组节点中提取画板摘要缩略图路径（复用卡片产物解析并兼容旧数据）。 */
export function getBoardPreviewPath(nodes) {
  const list = Array.isArray(nodes) ? nodes : [];
  for (const node of list) {
    const p = pickPreviewPathFromNode(node);
    if (p) return p;
  }
  return '';
}

function normalizeBoardList(boardsList, boardMeta) {
  const out = [];
  const seen = new Set();
  const push = (raw, isCurrent) => {
    if (!raw || typeof raw !== 'object') return;
    const id = String(raw.id || (isCurrent ? boardMeta?.id : '') || '').trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    const rawCount = Number(raw.nodeCount);
    out.push({
      ...raw,
      id,
      title: String((isCurrent ? (boardMeta?.title || raw.title) : raw.title) || '').trim() || id,
      nodeCount: Number.isFinite(rawCount) ? Math.max(0, rawCount) : 0,
      updatedAt: raw.updatedAt || '',
      linkedNodeTitle: raw.linkedNodeTitle || '',
    });
  };
  if (Array.isArray(boardsList)) {
    for (const raw of boardsList) {
      push(raw, Boolean(boardMeta && raw && raw.id === boardMeta.id));
    }
  }
  if (boardMeta?.id && !seen.has(boardMeta.id)) push(boardMeta, true);
  return out;
}

function formatUpdatedAt(iso, isEn) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const minutes = Math.floor(Math.max(0, Date.now() - ts) / 60000);
  if (minutes < 1) return isEn ? 'just now' : '刚刚';
  if (minutes < 60) return isEn ? `${minutes}m ago` : `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return isEn ? `${hours}h ago` : `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return isEn ? `${days}d ago` : `${days} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function BoardThumb({ previewPath, loading }) {
  const directMedia = Boolean(previewPath) && DIRECT_MEDIA_RE.test(previewPath);
  const thumb = useThumbnail(directMedia ? '' : previewPath, {
    enabled: Boolean(previewPath) && !directMedia,
    maxEdge: 160,
  });
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [previewPath]);
  const src = previewPath
    ? (directMedia ? previewPath : toMediaUrl(thumb.src || previewPath))
    : '';
  return (
    <span className={`zw-bs-thumb${loading ? ' is-loading' : ''}`} aria-hidden="true">
      {src && !failed ? (
        <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
      ) : (
        <ZwIcon name={loading ? 'loader-circle' : 'layers'} size={14} />
      )}
    </span>
  );
}

function TitleRenameInput({ boardId, value, onChange, onCommit, onCancel, label }) {
  const doneRef = useRef(false);
  const inputRef = useRef(null);
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select?.();
  }, []);
  const finish = (cancel, rawValue) => {
    if (doneRef.current) return;
    doneRef.current = true;
    if (cancel) onCancel?.();
    else onCommit?.(boardId, String(rawValue ?? value));
  };
  return (
    <input
      ref={inputRef}
      type="text"
      className="zw-inp xs zw-bs-title-input"
      value={value}
      maxLength={80}
      autoFocus
      aria-label={label}
      onChange={(e) => onChange?.(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(false, e.currentTarget.value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(true);
        }
      }}
      onBlur={(e) => finish(false, e.currentTarget.value)}
    />
  );
}

function InlineRenameInput({ initialValue, label, onCommit, onCancel }) {
  const [value, setValue] = useState(initialValue || '');
  const doneRef = useRef(false);
  const inputRef = useRef(null);
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select?.();
  }, []);
  const finish = (cancel, rawValue) => {
    if (doneRef.current) return;
    doneRef.current = true;
    if (cancel) onCancel?.();
    else onCommit?.(String(rawValue ?? value));
  };
  return (
    <input
      ref={inputRef}
      type="text"
      className="zw-bs-inline-inp"
      value={value}
      maxLength={80}
      autoFocus
      aria-label={label}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(false, e.currentTarget.value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(true);
        }
      }}
      onBlur={(e) => finish(false, e.currentTarget.value)}
    />
  );
}

export function BoardSwitcher({
  boardsList = [],
  boardMeta,
  agentFocus,
  renamingBoardId = '',
  renameDraft = '',
  setRenameDraft,
  setRenamingBoardId,
  onConfirmRename,
  onCreateBoard,
  onLoadBoard,
  onDeleteBoard,
  currentPreviewPath = '',
  currentNodeCount = null,
  language = 'zh-CN',
}) {
  const isEn = language === 'en-US';
  const currentBoardId = String(boardMeta?.id || 'default-board');
  const currentBoardTitle = String(boardMeta?.title || '').trim() || (isEn ? 'Main visual board' : '主视觉创作无限画布');
  const isRenamingTitle = renamingBoardId === currentBoardId;

  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [menuPos, setMenuPos] = useState({ left: 12, top: 52, width: 380, maxHeight: 480 });
  const [editingId, setEditingId] = useState('');
  const [summaryById, setSummaryById] = useState({});
  const [loadingIds, setLoadingIds] = useState(() => new Set());
  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const clickTimerRef = useRef(null);
  const summaryCacheRef = useRef(new Map());

  const normalizedBoards = useMemo(() => {
    const list = normalizeBoardList(boardsList, boardMeta);
    const count = currentNodeCount === null || currentNodeCount === undefined ? null : Number(currentNodeCount);
    if (count === null || !Number.isFinite(count)) return list;
    return list.map((b) => (
      b.id === currentBoardId ? { ...b, nodeCount: Math.max(0, count) } : b
    ));
  }, [boardsList, boardMeta, currentBoardId, currentNodeCount]);

  const query = search.trim().toLowerCase();
  const matchedBoards = useMemo(() => {
    if (!query) return normalizedBoards;
    return normalizedBoards.filter((b) => (
      `${b.title} ${b.id} ${b.linkedNodeTitle}`.toLowerCase().includes(query)
    ));
  }, [normalizedBoards, query]);
  const visibleBoards = useMemo(
    () => matchedBoards.slice(0, MAX_BOARD_SWITCH_ITEMS),
    [matchedBoards],
  );
  const visibleLoadKey = useMemo(
    () => visibleBoards.map((b) => `${b.id}:${b.updatedAt || ''}:${b.nodeCount || 0}`).join('|'),
    [visibleBoards],
  );

  const closeMenu = useCallback(() => {
    if (clickTimerRef.current) {
      clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    setOpen(false);
    setSearch('');
    setEditingId('');
  }, []);

  const positionMenu = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect?.();
    const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;
    const width = Math.min(400, Math.max(280, viewportW - 24));
    const left = Math.max(12, Math.min(rect?.left ?? 12, viewportW - width - 12));
    const top = Math.max(12, Math.min((rect?.bottom ?? 46) + 6, viewportH - 220));
    setMenuPos({ left, top, width, maxHeight: Math.max(200, viewportH - top - 16) });
  }, []);

  const openMenu = useCallback(() => {
    positionMenu();
    setOpen(true);
  }, [positionMenu]);

  useEffect(() => {
    if (isRenamingTitle && open) closeMenu();
  }, [isRenamingTitle, open, closeMenu]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (e) => {
      if (panelRef.current?.contains(e.target)) return;
      if (triggerRef.current?.contains(e.target)) return;
      closeMenu();
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') closeMenu();
    };
    const onResize = () => positionMenu();
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [open, closeMenu, positionMenu]);

  useEffect(() => () => {
    if (clickTimerRef.current) clearTimeout(clickTimerRef.current);
  }, []);

  // 打开下拉时按批读取可见画板摘要（最多 20 块），并复用现有缩略图 IPC。
  useEffect(() => {
    if (!open) return undefined;
    const api = typeof window !== 'undefined' ? window.zaowuAPI : null;
    if (!api?.loadInfiniteBoard) return undefined;
    const pending = visibleBoards.filter((b) => {
      if (b.id === currentBoardId) return false;
      const key = `${b.updatedAt || ''}:${b.nodeCount || 0}`;
      const cached = summaryCacheRef.current.get(b.id);
      return !cached || cached.key !== key;
    });
    if (pending.length === 0) return undefined;
    let alive = true;
    setLoadingIds((prev) => {
      const next = new Set(prev);
      pending.forEach((b) => next.add(b.id));
      return next;
    });
    (async () => {
      for (let i = 0; i < pending.length && alive; i += 4) {
        const batch = pending.slice(i, i + 4);
        const results = await Promise.all(batch.map(async (b) => {
          try {
            const board = await api.loadInfiniteBoard({ boardId: b.id });
            return { b, previewPath: getBoardPreviewPath(board?.nodes) };
          } catch {
            return { b, previewPath: '' };
          }
        }));
        if (!alive) return;
        const patch = {};
        results.forEach(({ b, previewPath }) => {
          const key = `${b.updatedAt || ''}:${b.nodeCount || 0}`;
          summaryCacheRef.current.set(b.id, { key, previewPath });
          patch[b.id] = previewPath;
        });
        setSummaryById((prev) => ({ ...prev, ...patch }));
        setLoadingIds((prev) => {
          const next = new Set(prev);
          batch.forEach((b) => next.delete(b.id));
          return next;
        });
      }
    })();
    return () => {
      alive = false;
    };
    // visibleLoadKey 已覆盖 visibleBoards 的 id/updatedAt/nodeCount 变化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, visibleLoadKey, currentBoardId]);

  const startTitleRename = () => {
    setRenameDraft?.(currentBoardTitle);
    setRenamingBoardId?.(currentBoardId);
  };

  const commitTitleRename = (boardId, rawValue) => {
    const clean = String(rawValue ?? '').trim();
    setRenamingBoardId?.('');
    if (!clean) return;
    onConfirmRename?.(boardId, clean);
  };

  const handleTriggerClick = (e) => {
    e.stopPropagation();
    if (e.detail > 1) return;
    if (open) {
      closeMenu();
      return;
    }
    if (clickTimerRef.current) clearTimeout(clickTimerRef.current);
    // 延迟区分单击打开与双击改名，避免双击时菜单闪烁
    clickTimerRef.current = setTimeout(() => {
      clickTimerRef.current = null;
      openMenu();
    }, 120);
  };

  const handleTriggerDoubleClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (clickTimerRef.current) {
      clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    closeMenu();
    startTitleRename();
  };

  const agentBoardId = agentFocus?.targetCanvas === 'infinite'
    ? String(agentFocus.boardId || '')
    : '';
  const countText = matchedBoards.length > visibleBoards.length
    ? (isEn ? `Showing ${visibleBoards.length} of ${matchedBoards.length}` : `显示前 ${visibleBoards.length} / ${matchedBoards.length} 块`)
    : (isEn ? `${normalizedBoards.length} boards` : `共 ${normalizedBoards.length} 块画板`);

  return (
    <>
      {isRenamingTitle ? (
        <TitleRenameInput
          boardId={currentBoardId}
          value={renameDraft}
          onChange={(v) => setRenameDraft?.(v)}
          onCommit={commitTitleRename}
          onCancel={() => setRenamingBoardId?.('')}
          label={isEn ? 'Rename board' : '重命名画板'}
        />
      ) : (
        <button
          ref={triggerRef}
          type="button"
          className="zw-bs-trigger"
          data-board-title
          aria-haspopup="listbox"
          aria-expanded={open}
          title={isEn ? 'Click to switch boards · Double-click to rename' : '点击切换画板 · 双击标题重命名'}
          onClick={handleTriggerClick}
          onDoubleClick={handleTriggerDoubleClick}
        >
          <b>{currentBoardTitle}</b>
          <ZwIcon name="chevron-down" size={12} className="zw-bs-caret" />
        </button>
      )}

      {open && !isRenamingTitle && typeof document !== 'undefined' && createPortal(
        <div
          ref={panelRef}
          className="zw-bs-panel"
          role="listbox"
          aria-label={isEn ? 'Board switcher' : '画板切换'}
          style={{
            left: menuPos.left,
            top: menuPos.top,
            width: menuPos.width,
            maxHeight: menuPos.maxHeight,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="zw-bs-top">
            <label className="zw-bs-search">
              <ZwIcon name="search" size={13} />
              <input
                type="search"
                data-board-search
                value={search}
                autoFocus
                autoComplete="off"
                spellCheck={false}
                placeholder={isEn ? 'Search boards' : '搜索画板'}
                aria-label={isEn ? 'Search boards' : '搜索画板'}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    closeMenu();
                  }
                }}
              />
            </label>
            <button
              type="button"
              className="zw-bs-new"
              title={isEn ? 'Create blank board' : '新建空白画板'}
              onClick={() => {
                closeMenu();
                onCreateBoard?.();
              }}
            >
              <ZwIcon name="plus" size={13} />
              <span>{isEn ? 'New' : '新建'}</span>
            </button>
          </div>

          <div className="zw-bs-list">
            {visibleBoards.map((b) => {
              const isCurrent = b.id === currentBoardId;
              const isAgentWorking = Boolean(agentBoardId && agentBoardId === b.id);
              const previewPath = isCurrent
                ? currentPreviewPath
                : (summaryById[b.id] || '');
              const loading = !isCurrent && loadingIds.has(b.id) && !previewPath;
              const isEditing = editingId === b.id;
              const title = b.title || b.id;
              const metaParts = [isEn ? `${b.nodeCount} cards` : `${b.nodeCount} 张节点`];
              if (b.linkedNodeTitle) metaParts.push(b.linkedNodeTitle);
              const timeText = formatUpdatedAt(b.updatedAt, isEn);
              if (timeText) metaParts.push(timeText);
              const selectBoard = () => {
                if (!isCurrent) onLoadBoard?.(b.id);
                closeMenu();
              };
              return (
                <div
                  key={b.id}
                  className={`zw-bs-item${isCurrent ? ' is-active' : ''}`}
                  data-board-item={b.id}
                  data-board-id={b.id}
                  data-active={isCurrent ? 'true' : 'false'}
                  role="option"
                  aria-selected={isCurrent}
                >
                  {isEditing ? (
                    <div className="zw-bs-main zw-bs-main-editing">
                      <BoardThumb previewPath={previewPath} loading={loading} />
                      <span className="zw-bs-info">
                        <InlineRenameInput
                          initialValue={title}
                          label={isEn ? 'Rename board' : '重命名画板'}
                          onCancel={() => setEditingId('')}
                          onCommit={(value) => {
                            const clean = value.trim();
                            setEditingId('');
                            if (clean && clean !== title) onConfirmRename?.(b.id, clean);
                          }}
                        />
                      </span>
                    </div>
                  ) : (
                    <button type="button" className="zw-bs-main" title={title} onClick={selectBoard}>
                      <BoardThumb previewPath={previewPath} loading={loading} />
                      <span className="zw-bs-info">
                        <span className="zw-bs-title-row">
                          <span className="zw-bs-title">{title}</span>
                          {isAgentWorking && (
                            <span className="zw-bs-badge is-agent">{isEn ? 'Agent active' : 'Agent 操作中'}</span>
                          )}
                          {isCurrent && (
                            <span className="zw-bs-badge is-current">{isEn ? 'Active' : '当前活跃'}</span>
                          )}
                        </span>
                        <span className="zw-bs-meta">{metaParts.join(' · ')}</span>
                      </span>
                    </button>
                  )}
                  {!isEditing && (
                    <span className="zw-bs-actions">
                      <button
                        type="button"
                        className="zw-bs-act"
                        title={isEn ? 'Rename this board' : '重命名此画板'}
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingId(b.id);
                        }}
                      >
                        <ZwIcon name="square-pen" size={11} />
                        <span>{isEn ? 'Rename' : '重命名'}</span>
                      </button>
                      <button
                        type="button"
                        className="zw-bs-act is-danger"
                        title={isEn ? 'Delete this board' : '删除此画板'}
                        onClick={(e) => {
                          e.stopPropagation();
                          closeMenu();
                          onDeleteBoard?.(b.id);
                        }}
                      >
                        <ZwIcon name="trash" size={11} />
                        <span>{isEn ? 'Delete' : '删除'}</span>
                      </button>
                    </span>
                  )}
                </div>
              );
            })}
            {visibleBoards.length === 0 && (
              <div className="zw-bs-empty">
                {isEn ? 'No matching boards' : '没有匹配的画板'}
              </div>
            )}
          </div>

          <div className="zw-bs-foot">
            <span>{countText}</span>
            <span>{isEn ? 'Double-click title to rename' : '双击标题可重命名'}</span>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

export default BoardSwitcher;
