import React from 'react';
import { ZwIcon } from '../Icons.jsx';
import { ZwMenu } from '../ui/index.js';

/**
 * 无限画布底部悬浮控制坞（收敛与顶栏重复的“整理排版”，按容器宽度自适应收纳低频视角控制）。
 */
export function InfiniteCanvasDock({
  isEn,
  zoomPct,
  timelineOpen,
  onOpenAddMenu,
  onFitView,
  onZoomIn,
  onZoomOut,
  onToggleTimeline,
}) {
  return (
    <div className="zw-inf-tools-dock" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className="zw-inf-dock-add"
        title={isEn ? 'Add Node' : '新增节点'}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          onOpenAddMenu({ x: r.left, y: r.top, flowPos: { x: 180, y: 140 } });
        }}
      >
        <ZwIcon name="plus" size={13} />
        <span>{isEn ? 'Add Node' : '新增节点'}</span>
      </button>
      <span className="zw-inf-dock-sep" aria-hidden="true" />
      <span className="zw-inf-dock-secondary">
        <button type="button" title={isEn ? 'Fit View' : '适应屏幕'} onClick={onFitView}>
          <ZwIcon name="crosshair" size={13} />
          <span>{isEn ? 'Fit' : '适应屏幕'}</span>
        </button>
        <button type="button" aria-label={isEn ? 'Zoom Out' : '缩小视图'} title={isEn ? 'Zoom Out' : '缩小视图'} onClick={onZoomOut}>
          <ZwIcon name="zoom-out" size={13} />
        </button>
      </span>
      <span className="zw-mono zw-num zw-inf-dock-zoom">{zoomPct}%</span>
      <span className="zw-inf-dock-secondary">
        <button type="button" aria-label={isEn ? 'Zoom In' : '放大视图'} title={isEn ? 'Zoom In' : '放大视图'} onClick={onZoomIn}>
          <ZwIcon name="zoom-in" size={13} />
        </button>
      </span>
      <span className="zw-inf-dock-more">
        <ZwMenu
          side="top"
          align="center"
          items={[
            {
              key: 'fit',
              icon: <ZwIcon name="crosshair" size={13} />,
              label: isEn ? 'Fit View' : '适应屏幕',
              onSelect: onFitView,
            },
            {
              key: 'zoom-in',
              icon: <ZwIcon name="zoom-in" size={13} />,
              label: isEn ? 'Zoom In' : '放大视图',
              onSelect: onZoomIn,
            },
            {
              key: 'zoom-out',
              icon: <ZwIcon name="zoom-out" size={13} />,
              label: isEn ? 'Zoom Out' : '缩小视图',
              onSelect: onZoomOut,
            },
          ]}
          trigger={
            <button type="button" aria-label={isEn ? 'Canvas View Tools' : '更多画布视角工具'} title={isEn ? 'Canvas View Tools' : '更多画布视角工具'}>
              <ZwIcon name="more-horizontal" size={13} />
            </button>
          }
        />
      </span>
      <span className="zw-inf-dock-sep" aria-hidden="true" />
      <button
        type="button"
        className={timelineOpen ? 'on' : ''}
        aria-pressed={timelineOpen}
        title={isEn ? 'Toggle Multi-track Timeline' : '展开/收起多轨时间线'}
        onClick={onToggleTimeline}
      >
        <ZwIcon name="film" size={13} />
        <span>{isEn ? 'Timeline' : '时间线'}</span>
      </button>
    </div>
  );
}

/**
 * 无限画布多轨时间线抽屉壳体（包含顶部拖拽手柄与统一动作栏，内容槽承载 EditorTimeline）。
 */
export function InfiniteTimelineDrawerShell({
  isEn,
  timelineHeight,
  tlResizing,
  clipsCount,
  subtitlesCount,
  timelineStatus,
  onStartResize,
  onSyncCanvas,
  onPreflight,
  onExportFilm,
  onCollapse,
  children,
}) {
  return (
    <section
      className="zw-inf-tl-drawer"
      style={{ height: timelineHeight }}
      aria-label={isEn ? 'Multi-track timeline' : '多轨时间线'}
    >
      <div
        className={`zw-inf-tl-resizer${tlResizing ? ' is-dragging' : ''}`}
        role="separator"
        aria-orientation="horizontal"
        title={isEn ? 'Drag to resize timeline' : '上下拖拽调节时间线高度'}
        onPointerDown={onStartResize}
      />
      <div className="zw-inf-tl-head">
        <span className="zw-inf-tl-title">
          <ZwIcon name="film" size={13} />
          <span>{isEn ? 'Multi-track Timeline' : '多轨时间线'}</span>
        </span>
        <span className="zw-inf-tl-count zw-mono zw-num u-fs11 u-c3">
          {clipsCount} {isEn ? 'clips' : '片段'} · {subtitlesCount} {isEn ? 'subs' : '字幕'}
        </span>
        {timelineStatus && (
          <span className={`zw-inf-tl-status is-${timelineStatus.kind || 'info'}`} title={timelineStatus.text}>
            {timelineStatus.text}
          </span>
        )}
        <span className="u-f1" />
        <button type="button" className="zw-btn sm ghost" title={isEn ? 'Sync Canvas' : '同步画布'} onClick={onSyncCanvas}>
          <ZwIcon name="refresh-cw" size={12} />
          <span>{isEn ? 'Sync' : '同步'}</span>
        </button>
        <button type="button" className="zw-btn sm ghost" title={isEn ? 'Media Preflight' : '缺素材预检'} onClick={onPreflight}>
          <ZwIcon name="shield-check" size={12} />
          <span>{isEn ? 'Check' : '预检'}</span>
        </button>
        <button type="button" className="zw-btn sm pri" onClick={onExportFilm}>
          <ZwIcon name="clapperboard" size={12} />
          <span>{isEn ? 'Export Film' : '导出成片'}</span>
        </button>
        <button
          type="button"
          className="zw-ib"
          aria-label={isEn ? 'Collapse timeline' : '收起时间线'}
          onClick={onCollapse}
        >
          <ZwIcon name="chevron-down" size={14} />
        </button>
      </div>
      <div className="zw-inf-tl-body">
        {children}
      </div>
    </section>
  );
}

/**
 * 无限画布底部克制状态微栏。
 */
export function InfiniteCanvasFooter({
  isEn,
  nodesCount,
  edgesCount,
  saveFailed,
  boardStatsText,
}) {
  return (
    <div className="zw-pfoot">
      {isEn ? (
        <span><span className="zw-num">{nodesCount}</span> cards · <span className="zw-num">{edgesCount}</span> edges</span>
      ) : (
        <span>{boardStatsText}</span>
      )}
      {saveFailed && (
        <span className="u-cerr u-ml10">
          {isEn ? 'Failed to save board' : '画板保存失败，请检查磁盘空间或权限'}
        </span>
      )}
      <span className="sp" />
    </div>
  );
}
