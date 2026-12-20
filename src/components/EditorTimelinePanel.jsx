import React, { useState, useMemo, useRef } from 'react';
import { ZwIcon } from './Icons.jsx';

const TRACK_DEFS = [
  { id: 'video', zh: '视频轨', en: 'Video', icon: 'video', cls: 'is-video' },
  { id: 'voice', zh: '配音轨', en: 'Voice', icon: 'mic', cls: 'is-voice' },
  { id: 'bgm', zh: 'BGM 闪避轨', en: 'BGM Duck', icon: 'audio-lines', cls: 'is-bgm' },
  { id: 'sfx', zh: 'SFX 轨', en: 'SFX', icon: 'sparkles', cls: 'is-sfx' },
  { id: 'subtitle', zh: '字幕轨', en: 'Subtitles', icon: 'type', cls: 'is-sub' },
];

const DEFAULT_CLIPS = [
  { id: 'v1', track: 'video', label: '镜 1 · 开场钩子', start: 0, duration: 3.5, trimIn: 0, trimOut: 3.5 },
  { id: 'v2', track: 'video', label: '镜 2 · 核心卖点', start: 3.5, duration: 4.5, trimIn: 0, trimOut: 4.5 },
  { id: 'v3', track: 'video', label: '镜 3 · 行动收口', start: 8.0, duration: 3.0, trimIn: 0, trimOut: 3.0 },
  { id: 'a1', track: 'voice', label: '主旁白 · 段落 A', start: 0.2, duration: 7.2, trimIn: 0, trimOut: 7.2 },
  { id: 'b1', track: 'bgm', label: '品牌背景乐（人声自动闪避）', start: 0, duration: 11.0, trimIn: 0, trimOut: 11.0, ducking: true },
  { id: 's1', track: 'sfx', label: '转场 Whoosh', start: 3.4, duration: 0.8, trimIn: 0, trimOut: 0.8 },
  { id: 'sub1', track: 'subtitle', label: '开场字幕行', start: 0.2, duration: 3.2, trimIn: 0, trimOut: 3.2 },
];

function fmtTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(Math.floor(s % 60)).padStart(2, '0');
  const ds = Math.floor((s % 1) * 10);
  return `${mm}:${ss}.${ds}`;
}

/**
 * 按需展开的轻量多轨时间线面板。
 * 默认折叠不占首屏；展开后支持 5 轨查看、拖拽调序、裁剪入出点、播放头定位与三格式一键导出。
 */
export default function EditorTimelinePanel({
  expanded = false,
  onToggleExpanded,
  clips = null,
  language = 'zh-CN',
  projectTitle = 'zaowu-timeline',
  onClipsChange,
  onExportIncrementalMp4,
  onExportJianying,
  onExportFcpxml,
  onShowToast,
}) {
  const isEn = language === 'en-US';
  const [internalClips, setInternalClips] = useState(() => (Array.isArray(clips) && clips.length > 0 ? clips : DEFAULT_CLIPS));
  const [selectedClipId, setSelectedClipId] = useState('');
  const [playheadSec, setPlayheadSec] = useState(0);
  const [draggingId, setDraggingId] = useState('');
  const [exportBusy, setExportBusy] = useState('');
  const rulerRef = useRef(null);

  const activeClips = Array.isArray(clips) && clips.length > 0 ? clips : internalClips;

  const totalDuration = useMemo(() => {
    const maxEnd = activeClips.reduce((acc, c) => Math.max(acc, (Number(c.start) || 0) + (Number(c.duration) || 1)), 0);
    return Math.max(8, Math.ceil(maxEnd));
  }, [activeClips]);

  const selectedClip = useMemo(
    () => activeClips.find((c) => c.id === selectedClipId) || null,
    [activeClips, selectedClipId],
  );

  const commitClips = (next) => {
    setInternalClips(next);
    onClipsChange?.(next);
  };

  const handleRulerClick = (e) => {
    const rect = rulerRef.current?.getBoundingClientRect();
    if (!rect || !rect.width) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setPlayheadSec(Number((ratio * totalDuration).toFixed(1)));
  };

  const handleDropReorder = (targetId) => {
    if (!draggingId || draggingId === targetId) {
      setDraggingId('');
      return;
    }
    const list = [...activeClips];
    const fromIdx = list.findIndex((c) => c.id === draggingId);
    const toIdx = list.findIndex((c) => c.id === targetId);
    if (fromIdx < 0 || toIdx < 0 || list[fromIdx].track !== list[toIdx].track) {
      setDraggingId('');
      return;
    }
    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved);
    // 同一轨道重排后自动顺次对齐起始时间
    const track = moved.track;
    let cursor = 0;
    const aligned = list.map((item) => {
      if (item.track !== track) return item;
      const updated = { ...item, start: Number(cursor.toFixed(2)) };
      cursor += Math.max(0.2, (Number(item.trimOut) || Number(item.duration) || 1) - (Number(item.trimIn) || 0));
      return updated;
    });
    commitClips(aligned);
    setDraggingId('');
  };

  const handleTrimChange = (field, rawValue) => {
    if (!selectedClip) return;
    const val = Math.max(0, Number(rawValue) || 0);
    const next = activeClips.map((c) => {
      if (c.id !== selectedClip.id) return c;
      const origDur = Math.max(0.5, Number(c.duration) || 1);
      if (field === 'trimIn') {
        const nextIn = Math.min(val, Math.max(0, (Number(c.trimOut) || origDur) - 0.2));
        return { ...c, trimIn: Number(nextIn.toFixed(2)) };
      }
      const nextOut = Math.max((Number(c.trimIn) || 0) + 0.2, Math.min(origDur, val));
      return { ...c, trimOut: Number(nextOut.toFixed(2)) };
    });
    commitClips(next);
  };

  const triggerExport = async (kind) => {
    if (exportBusy) return;
    setExportBusy(kind);
    const payload = { projectTitle, clips: activeClips, totalDuration, playheadSec };
    try {
      if (kind === 'mp4') {
        if (typeof onExportIncrementalMp4 === 'function') {
          await onExportIncrementalMp4(payload);
        } else if (window.zaowuAPI?.composeIncremental) {
          await window.zaowuAPI.composeIncremental(payload);
        } else {
          onShowToast?.(isEn ? 'Incremental MP4 export queued.' : '已准备增量秒级合成 MP4 参数（等待绑定合成服务）', 'info');
        }
      } else if (kind === 'jianying') {
        if (typeof onExportJianying === 'function') {
          await onExportJianying(payload);
        } else if (window.zaowuAPI?.exportJianying) {
          await window.zaowuAPI.exportJianying(payload);
        } else {
          onShowToast?.(isEn ? 'JianYing draft export queued.' : '已准备剪映草稿导出结构（draft_content.json）', 'info');
        }
      } else if (kind === 'fcpxml') {
        if (typeof onExportFcpxml === 'function') {
          await onExportFcpxml(payload);
        } else if (window.zaowuAPI?.exportFcpxml) {
          await window.zaowuAPI.exportFcpxml(payload);
        } else {
          onShowToast?.(isEn ? 'FCPXML 1.9 export queued.' : '已准备 FCPXML 1.9 导出结构', 'info');
        }
      }
    } catch (err) {
      onShowToast?.(String(err?.message || (isEn ? 'Export failed' : '导出失败')), 'err');
    } finally {
      setExportBusy('');
    }
  };

  const playheadPct = Math.max(0, Math.min(100, (playheadSec / totalDuration) * 100));

  return (
    <section
      className={`zw-timeline-panel${expanded ? ' is-open' : ' is-collapsed'}`}
      data-testid="editor-timeline-panel"
      aria-label={isEn ? 'Multi-track timeline' : '多轨时间线'}
    >
      <div className="zw-tl-bar">
        <button
          type="button"
          className="zw-tl-toggle"
          aria-expanded={expanded}
          data-testid="timeline-toggle-btn"
          onClick={() => onToggleExpanded?.(!expanded)}
        >
          <ZwIcon name={expanded ? 'chevron-down' : 'chevron-up'} size={14} />
          <ZwIcon name="layers" size={14} />
          <b>{isEn ? 'Timeline' : '多轨时间线'}</b>
          <span className="zw-mono zw-tl-time">{fmtTime(playheadSec)} / {fmtTime(totalDuration)}</span>
          <span className="zw-tl-count">{activeClips.length} {isEn ? 'clips' : '片段'}</span>
        </button>

        <div className="zw-tl-exports">
          <button
            type="button"
            className="zw-btn sm pri"
            disabled={Boolean(exportBusy)}
            onClick={() => triggerExport('mp4')}
          >
            <ZwIcon name="clapperboard" size={12} />
            <span>{exportBusy === 'mp4' ? (isEn ? 'Composing…' : '合成中…') : (isEn ? 'Fast MP4' : '增量合成 MP4')}</span>
          </button>
          <button
            type="button"
            className="zw-btn sm"
            disabled={Boolean(exportBusy)}
            onClick={() => triggerExport('jianying')}
          >
            <ZwIcon name="download" size={12} />
            <span>{isEn ? 'JianYing Draft' : '剪映草稿'}</span>
          </button>
          <button
            type="button"
            className="zw-btn sm"
            disabled={Boolean(exportBusy)}
            onClick={() => triggerExport('fcpxml')}
          >
            <ZwIcon name="external-link" size={12} />
            <span>FCPXML</span>
          </button>
        </div>
      </div>

      {expanded && (
        <div className="zw-tl-body">
          <div className="zw-tl-ruler-row">
            <div className="zw-tl-lane-label">{isEn ? 'Playhead' : '播放头'}</div>
            <div
              ref={rulerRef}
              className="zw-tl-ruler"
              role="slider"
              aria-label={isEn ? 'Timeline playhead' : '时间线播放头'}
              aria-valuemin={0}
              aria-valuemax={totalDuration}
              aria-valuenow={playheadSec}
              tabIndex={0}
              onClick={handleRulerClick}
            >
              {Array.from({ length: Math.min(12, totalDuration + 1) }).map((_, i) => {
                const sec = Math.round((totalDuration / Math.max(1, Math.min(11, totalDuration))) * i);
                const pct = (sec / totalDuration) * 100;
                return (
                  <span key={i} className="zw-tl-tick" style={{ left: `${pct}%` }}>
                    {sec}s
                  </span>
                );
              })}
              <span className="zw-tl-playhead-pin" style={{ left: `${playheadPct}%` }} />
            </div>
          </div>

          <div className="zw-tl-lanes">
            {TRACK_DEFS.map((track) => {
              const laneClips = activeClips.filter((c) => c.track === track.id);
              return (
                <div key={track.id} className="zw-tl-lane">
                  <div className="zw-tl-lane-label">
                    <ZwIcon name={track.icon} size={12} />
                    <span>{isEn ? track.en : track.zh}</span>
                  </div>
                  <div className="zw-tl-lane-track">
                    <span className="zw-tl-playhead-line" style={{ left: `${playheadPct}%` }} />
                    {laneClips.map((clip) => {
                      const effStart = Number(clip.start) || 0;
                      const effDur = Math.max(0.2, (Number(clip.trimOut ?? clip.duration) || 1) - (Number(clip.trimIn) || 0));
                      const leftPct = Math.max(0, Math.min(98, (effStart / totalDuration) * 100));
                      const widthPct = Math.max(4, Math.min(100 - leftPct, (effDur / totalDuration) * 100));
                      const active = clip.id === selectedClipId;
                      return (
                        <button
                          key={clip.id}
                          type="button"
                          draggable
                          onDragStart={() => setDraggingId(clip.id)}
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={() => handleDropReorder(clip.id)}
                          onClick={() => setSelectedClipId(clip.id)}
                          className={`zw-tl-clip ${track.cls}${active ? ' is-selected' : ''}`}
                          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                          title={`${clip.label} (${fmtTime(effStart)} · ${effDur.toFixed(1)}s)`}
                        >
                          <span className="zw-tl-clip-text">{clip.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          {selectedClip && (
            <div className="zw-tl-trim-bar">
              <b>{selectedClip.label}</b>
              <label className="zw-tl-trim-field">
                <span>{isEn ? 'In (s)' : '入点 (s)'}</span>
                <input
                  type="number"
                  min="0"
                  step="0.1"
                  className="zw-input"
                  value={selectedClip.trimIn ?? 0}
                  onChange={(e) => handleTrimChange('trimIn', e.target.value)}
                />
              </label>
              <label className="zw-tl-trim-field">
                <span>{isEn ? 'Out (s)' : '出点 (s)'}</span>
                <input
                  type="number"
                  min="0.2"
                  step="0.1"
                  className="zw-input"
                  value={selectedClip.trimOut ?? selectedClip.duration ?? 1}
                  onChange={(e) => handleTrimChange('trimOut', e.target.value)}
                />
              </label>
              <span className="zw-tl-trim-tip">
                {isEn ? 'Drag clips in the same track to reorder.' : '同轨片段支持拖拽调序，改动单镜导出时自动走增量缓存。'}
              </span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
