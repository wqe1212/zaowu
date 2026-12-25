/**
 * 造物 ZaoWu 解耦多轨时间线编辑器组件。
 *
 * Adapted from:
 * - nexu-io/opentv (Apache-2.0): web/src/components/workbenches/videoeditor/EditorTimeline.tsx
 * Modifications for ZaoWu:
 * - Uses ZaoWu design tokens & ZwIcon (zero open-design-ui dependency, zero Emoji).
 * - Isolates high-frequency playhead updates to PlayheadNeedle / PlayheadHead / PlayheadTimecode
 *   via playheadStore so TrackList stays completely free of re-renders during scrubbing.
 * - Submits all mutations through onDispatchCommand / onChangeTimeline callbacks.
 */

import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ZwIcon } from '../Icons.jsx';
import { ZwMenu } from '../ui/index.js';
import { usePlayheadSec, usePlayheadPlaying } from '../../state/playheadStore.js';
import timelineContract from '../../../shared/timeline-contract.cjs';
import timelineEngine from '../../../shared/timeline-engine.cjs';
import './editor-timeline.css';

const {
  DEFAULT_TIMELINE_FPS,
  DEFAULT_TIMELINE_PX_PER_SEC,
  MIN_TIMELINE_PX_PER_SEC,
  MAX_TIMELINE_PX_PER_SEC,
  MIN_CLIP_DURATION_SEC,
  TIMELINE_COMMAND_IDS,
} = timelineContract;

const {
  clampNum,
  roundSec,
  computeActualContentEndSec,
  computeTimelineDuration,
  computeRulerTickStep,
  computeFitPxPerSec,
  formatTimecode,
  formatRulerTime,
  snapTimeSec,
  findSplittableClipAtTime,
  splitClipAtTime,
  rippleCompactVideoTrack,
  deleteClipFromTimeline,
} = timelineEngine;

const HEADER_COL_PX = 164;
const TIMELINE_PAD_LEFT = 14;
const EMPTY_SET = new Set();

function buildWaveformBars(clipId, durationSec, barCount = 36) {
  const seedStr = `${clipId || 'aud'}:${Number(durationSec || 3).toFixed(2)}`;
  let hash = 2166136261;
  for (let i = 0; i < seedStr.length; i += 1) {
    hash ^= seedStr.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const count = Math.max(12, Math.min(64, barCount));
  const bars = new Array(count);
  for (let i = 0; i < count; i += 1) {
    hash ^= hash << 13;
    hash ^= hash >>> 17;
    hash ^= hash << 5;
    const norm = ((hash >>> 0) % 1000) / 1000;
    const phase = (i / Math.max(1, count - 1)) * Math.PI;
    const envelope = 0.35 + 0.65 * Math.sin(phase);
    const beat = 0.65 + 0.35 * Math.abs(Math.sin(i * 0.72 + (hash & 7)));
    const h = Math.round(3 + 17 * Math.min(1, norm * 0.55 + envelope * beat * 0.62));
    bars[i] = Math.max(3, Math.min(20, h));
  }
  return bars;
}

const PlayheadTransport = memo(function PlayheadTransport({ store, maxDuration, isZh }) {
  const playing = usePlayheadPlaying(store);
  const [rate, setRate] = useState(1);

  useEffect(() => {
    if (typeof store?.setDuration === 'function') {
      store.setDuration(maxDuration);
    }
  }, [store, maxDuration]);

  const cycleRate = () => {
    const next = rate === 1 ? 1.5 : (rate === 1.5 ? 2 : (rate === 2 ? 0.5 : 1));
    setRate(next);
    store?.setPlaybackRate?.(next);
  };

  return (
    <>
      <button
        type="button"
        className={`zw-tl-btn zw-tl-play-btn ${playing ? 'is-play-active' : ''}`}
        aria-label={playing ? (isZh ? '暂停 (Space)' : 'Pause (Space)') : (isZh ? '播放 (Space)' : 'Play (Space)')}
        title={playing ? (isZh ? '暂停 (Space)' : 'Pause (Space)') : (isZh ? '播放 (Space)' : 'Play (Space)')}
        onClick={() => store?.togglePlay?.(maxDuration)}
      >
        <ZwIcon name={playing ? 'pause' : 'play'} size={12} />
        <span className="zw-tl-play-lb">{playing ? (isZh ? '暂停' : 'Pause') : (isZh ? '播放' : 'Play')}</span>
      </button>
      <button
        type="button"
        className="zw-tl-btn zw-tl-rate-btn"
        title={isZh ? '切换播放倍速' : 'Playback speed'}
        onClick={cycleRate}
      >
        <span>{rate}x</span>
      </button>
    </>
  );
});

function resolveMissingIds(missingClipIds) {
  if (!missingClipIds) return EMPTY_SET;
  if (missingClipIds instanceof Set) return missingClipIds;
  if (Array.isArray(missingClipIds)) return new Set(missingClipIds);
  return EMPTY_SET;
}

const PlayheadTimecode = memo(function PlayheadTimecode({ store, fps }) {
  const sec = usePlayheadSec(store);
  return (
    <span className="zw-tl-timecode" aria-live="off">
      {formatTimecode(sec, fps)}
    </span>
  );
});

const PlayheadHead = memo(function PlayheadHead({ store, pxPerSec, onPointerDown, isZh }) {
  const sec = usePlayheadSec(store);
  const x = TIMELINE_PAD_LEFT + sec * pxPerSec;
  return (
    <div
      className="zw-tl-playhead-head"
      style={{ transform: `translate3d(${x}px, 0, 0)` }}
      onPointerDown={onPointerDown}
      role="slider"
      aria-label={isZh ? '拖动调整播放头位置' : 'Drag playhead'}
      aria-valuenow={roundSec(sec)}
      title={isZh ? '拖动调整播放头位置' : 'Drag playhead'}
    />
  );
});

const PlayheadNeedle = memo(function PlayheadNeedle({ store, pxPerSec }) {
  const sec = usePlayheadSec(store);
  const x = HEADER_COL_PX + TIMELINE_PAD_LEFT + sec * pxPerSec;
  return (
    <div
      className="zw-tl-playhead-needle"
      style={{ transform: `translate3d(${x}px, 0, 0)` }}
      aria-hidden="true"
    />
  );
});

const TrackClipItem = memo(function TrackClipItem({
  clip,
  pxPerSec,
  isSelected,
  isMissing,
  isZh,
  onStartDrag,
  onSelectClip,
  onSeekTo,
}) {
  const widthPx = Math.max(28, Math.round(clip.durationSec * pxPerSec));
  const leftPx = TIMELINE_PAD_LEFT + Math.round(clip.startSec * pxPerSec);
  const isAudio = clip.track === 'audio' || clip.track === 'voice';
  const roleTag = clip.track === 'voice' ? 'VO' : clip.track === 'audio' ? 'AUD' : 'V';
  const titleText = isMissing
    ? `${isZh ? '缺少素材' : 'Missing media'} · ${clip.label} (${clip.assetPath})`
    : `${clip.label} · ${Number(clip.durationSec).toFixed(1)}s`;

  const className = [
    'zw-tl-clip',
    `is-${clip.track}`,
    clip.muted ? 'is-muted' : '',
    isMissing ? 'is-missing' : '',
    isSelected ? 'is-selected' : '',
    widthPx < 72 ? 'is-compact' : '',
  ].filter(Boolean).join(' ');

  return (
    <div
      role="button"
      tabIndex={0}
      className={className}
      style={{ left: leftPx, width: widthPx }}
      title={titleText}
      onPointerDown={(e) => onStartDrag(e, clip, 'move')}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onSeekTo(clip.startSec);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelectClip(clip.id);
        }
      }}
    >
      <div
        className="zw-tl-trim-handle is-left"
        onPointerDown={(e) => onStartDrag(e, clip, 'trim-left')}
        aria-hidden="true"
      />
      <div className="zw-tl-clip-body">
        <div className="zw-tl-clip-header">
          <span className="zw-tl-clip-tag">{roleTag}</span>
          <span className="zw-tl-clip-title">{clip.label}</span>
          <span className="zw-tl-clip-dur">{Number(clip.durationSec).toFixed(1)}s</span>
        </div>
        {isAudio ? (() => {
          const bars = buildWaveformBars(clip.id, clip.durationSec, Math.round(widthPx / 5));
          return (
            <svg
              className="zw-tl-waveform"
              viewBox={`0 0 ${bars.length * 5} 22`}
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              {bars.map((h, i) => (
                <rect
                  key={i}
                  x={i * 5 + 1}
                  y={(22 - h) / 2}
                  width={2.6}
                  height={h}
                  rx={1.3}
                  fill="currentColor"
                />
              ))}
            </svg>
          );
        })() : (
          <div className="zw-tl-clip-meta">
            {isMissing && (
              <span className="zw-tl-badge is-err">
                {isZh ? '缺素材' : 'Missing'}
              </span>
            )}
            {clip.transition && <span className="zw-tl-badge">{clip.transition}</span>}
            {clip.filter && <span className="zw-tl-badge">{clip.filter}</span>}
          </div>
        )}
      </div>
      <div
        className="zw-tl-trim-handle is-right"
        onPointerDown={(e) => onStartDrag(e, clip, 'trim-right')}
        aria-hidden="true"
      />
    </div>
  );
});

const SubtitleClipItem = memo(function SubtitleClipItem({
  sub,
  pxPerSec,
  isSelected,
  hidden,
  isZh,
  onStartDrag,
  onSelectSubtitle,
  onSeekTo,
  onEditSubtitleText,
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(sub.text || ''));
  const dur = Math.max(MIN_CLIP_DURATION_SEC, (Number(sub.endSec) || 0) - (Number(sub.startSec) || 0));
  const leftPx = TIMELINE_PAD_LEFT + Math.round((Number(sub.startSec) || 0) * pxPerSec);
  const widthPx = Math.max(28, Math.round(dur * pxPerSec));
  const label = String(sub.text || '').trim() || (isZh ? '空字幕' : 'Empty subtitle');

  const commitEdit = () => {
    setEditing(false);
    const clean = draft.trim();
    if (clean !== String(sub.text || '').trim() && typeof onEditSubtitleText === 'function') {
      onEditSubtitleText(sub.id, clean);
    }
  };

  const className = [
    'zw-tl-clip',
    'is-subtitle',
    hidden ? 'is-muted' : '',
    isSelected ? 'is-selected' : '',
    widthPx < 72 ? 'is-compact' : '',
  ].filter(Boolean).join(' ');

  return (
    <div
      role="button"
      tabIndex={0}
      className={className}
      style={{ left: leftPx, width: widthPx }}
      title={isZh ? `双击编辑字幕 · ${sub.speaker ? `${sub.speaker}: ` : ''}${label}` : `Double-click to edit · ${label}`}
      onPointerDown={(e) => {
        if (editing) {
          e.stopPropagation();
          return;
        }
        onStartDrag(e, sub, 'move');
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onSeekTo(sub.startSec);
        setDraft(String(sub.text || ''));
        setEditing(true);
      }}
      onKeyDown={(e) => {
        if (editing) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelectSubtitle(sub.id);
        }
      }}
    >
      <div
        className="zw-tl-trim-handle is-left"
        onPointerDown={(e) => onStartDrag(e, sub, 'trim-left')}
        aria-hidden="true"
      />
      <div className={`zw-tl-clip-body ${editing ? 'is-editing' : ''}`}>
        {editing ? (
          <input
            type="text"
            className="zw-tl-subtitle-input"
            value={draft}
            autoFocus
            onPointerDown={(e) => e.stopPropagation()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitEdit}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') {
                e.preventDefault();
                commitEdit();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setEditing(false);
              }
            }}
          />
        ) : (
          <div className="zw-tl-clip-header">
            <span className="zw-tl-clip-title">{label}</span>
            <span className="zw-tl-clip-dur">{dur.toFixed(1)}s</span>
          </div>
        )}
      </div>
      <div
        className="zw-tl-trim-handle is-right"
        onPointerDown={(e) => onStartDrag(e, sub, 'trim-right')}
        aria-hidden="true"
      />
    </div>
  );
});

const TrackList = memo(function TrackList({
  videoClips,
  audioClips,
  voiceClips,
  subtitles,
  burnSubtitles,
  trackWidthPx,
  pxPerSec,
  selection,
  missingSet,
  isZh,
  onLanePointerDown,
  onStartClipDrag,
  onStartSubtitleDrag,
  onSelectClip,
  onSelectSubtitle,
  onSeekTo,
  onToggleTrackMute,
  onToggleSubtitles,
  onRequestAddMedia,
  onAddSubtitle,
  onEditSubtitleText,
}) {
  const isMutedGroup = (list) => list.length > 0 && list.every((c) => Boolean(c.muted));
  const videoMuted = isMutedGroup(videoClips);
  const audioMuted = isMutedGroup(audioClips);
  const voiceMuted = isMutedGroup(voiceClips);

  const renderMediaTrack = (kind, title, iconName, clips, muted) => (
    <div key={kind} className={`zw-tl-row is-${kind}`}>
      <div className="zw-tl-track-header">
        <div className="zw-tl-track-title">
          <ZwIcon name={iconName} size={13} />
          <span>{title}</span>
        </div>
        <div className="zw-tl-track-actions">
          <button
            type="button"
            className={`zw-tl-icon-btn ${muted ? 'is-active' : ''}`}
            aria-pressed={muted}
            title={isZh ? '静音切换' : 'Toggle mute'}
            onClick={() => onToggleTrackMute(kind, !muted)}
          >
            <ZwIcon name={muted ? 'eye-off' : 'eye'} size={12} />
          </button>
          {onRequestAddMedia && (
            <button
              type="button"
              className="zw-tl-icon-btn"
              title={isZh ? '添加素材' : 'Add media'}
              onClick={() => onRequestAddMedia(kind)}
            >
              <ZwIcon name="plus" size={12} />
            </button>
          )}
        </div>
      </div>
      <div
        className={`zw-tl-track-lane is-${kind}`}
        style={{ width: trackWidthPx }}
        onPointerDown={onLanePointerDown}
      >
        {clips.map((clip) => (
          <TrackClipItem
            key={clip.id}
            clip={clip}
            pxPerSec={pxPerSec}
            isSelected={selection?.kind === 'clip' && selection.id === clip.id}
            isMissing={missingSet.has(clip.id)}
            isZh={isZh}
            onStartDrag={onStartClipDrag}
            onSelectClip={onSelectClip}
            onSeekTo={onSeekTo}
          />
        ))}
      </div>
    </div>
  );

  return (
    <div className="zw-tl-tracks">
      {renderMediaTrack('video', isZh ? 'V1 视频轨' : 'V1 Video', 'film', videoClips, videoMuted)}
      {renderMediaTrack('audio', isZh ? 'A1 音频轨' : 'A1 Audio', 'audio-lines', audioClips, audioMuted)}
      {renderMediaTrack('voice', isZh ? 'A2 配音轨' : 'A2 Voice', 'mic', voiceClips, voiceMuted)}
      <div className="zw-tl-row is-subtitle">
        <div className="zw-tl-track-header">
          <div className="zw-tl-track-title">
            <ZwIcon name="type" size={13} />
            <span>{isZh ? 'T1 字幕轨' : 'T1 Subtitles'}</span>
          </div>
          <div className="zw-tl-track-actions">
            <button
              type="button"
              className={`zw-tl-icon-btn ${!burnSubtitles ? 'is-active' : ''}`}
              aria-pressed={burnSubtitles}
              title={isZh ? '显示并烧录字幕' : 'Show and burn subtitles'}
              onClick={onToggleSubtitles}
            >
              <ZwIcon name={burnSubtitles ? 'eye' : 'eye-off'} size={12} />
            </button>
            {onAddSubtitle && (
              <button
                type="button"
                className="zw-tl-icon-btn"
                title={isZh ? '添加字幕' : 'Add subtitle'}
                onClick={onAddSubtitle}
              >
                <ZwIcon name="plus" size={12} />
              </button>
            )}
          </div>
        </div>
        <div
          className="zw-tl-track-lane is-subtitle"
          style={{ width: trackWidthPx }}
          onPointerDown={onLanePointerDown}
        >
          {subtitles.map((sub) => (
            <SubtitleClipItem
              key={sub.id}
              sub={sub}
              pxPerSec={pxPerSec}
              isSelected={selection?.kind === 'subtitle' && selection.id === sub.id}
              hidden={!burnSubtitles}
              isZh={isZh}
              onStartDrag={onStartSubtitleDrag}
              onSelectSubtitle={onSelectSubtitle}
              onSeekTo={onSeekTo}
              onEditSubtitleText={onEditSubtitleText}
            />
          ))}
        </div>
      </div>
    </div>
  );
});

export function EditorTimeline({
  timeline,
  playheadStore,
  playhead,
  missingClipIds,
  missingMessage = '',
  selection = null,
  canUndo = false,
  canRedo = false,
  isZh = true,
  onSelect,
  onChangeTimeline,
  onDispatchCommand,
  onUndo,
  onRedo,
  onRequestAddMedia,
  onAddSubtitle,
}) {
  const store = playheadStore || playhead;
  const safeTimeline = timeline || { fps: DEFAULT_TIMELINE_FPS, burnSubtitles: true, clips: [], subtitles: [] };
  const fps = safeTimeline.fps || DEFAULT_TIMELINE_FPS;
  const missingSet = useMemo(() => resolveMissingIds(missingClipIds), [missingClipIds]);

  const [pxPerSec, setPxPerSec] = useState(DEFAULT_TIMELINE_PX_PER_SEC);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [snapEnabled, setSnapEnabled] = useState(true);

  const scrollRef = useRef(null);
  const rulerLaneRef = useRef(null);
  const timelineRef = useRef(safeTimeline);
  timelineRef.current = safeTimeline;
  const pxPerSecRef = useRef(pxPerSec);
  pxPerSecRef.current = pxPerSec;
  const snapRef = useRef(snapEnabled);
  snapRef.current = snapEnabled;
  const pendingAnchorRef = useRef(null);

  const contentDuration = useMemo(() => computeTimelineDuration(safeTimeline), [safeTimeline]);
  const actualContentEnd = useMemo(() => computeActualContentEndSec(safeTimeline), [safeTimeline]);
  const rulerDuration = Math.max(contentDuration + 4, 12);
  const availLaneWidth = Math.max(360, (viewportWidth || 800) - HEADER_COL_PX);
  const trackWidthPx = Math.max(
    availLaneWidth,
    Math.ceil(rulerDuration * pxPerSec) + TIMELINE_PAD_LEFT + 64,
  );

  const { videoClips, audioClips, voiceClips, subtitles } = useMemo(() => {
    const clips = Array.isArray(safeTimeline.clips) ? safeTimeline.clips : [];
    const byStart = (a, b) => (Number(a.startSec) || 0) - (Number(b.startSec) || 0);
    return {
      videoClips: clips.filter((c) => c.track === 'video').sort(byStart),
      audioClips: clips.filter((c) => c.track === 'audio').sort(byStart),
      voiceClips: clips.filter((c) => c.track === 'voice').sort(byStart),
      subtitles: (Array.isArray(safeTimeline.subtitles) ? safeTimeline.subtitles.slice() : []).sort(byStart),
    };
  }, [safeTimeline.clips, safeTimeline.subtitles]);

  const emitChange = useCallback((commandId, payload, nextTimeline, recordHistory = true) => {
    if (typeof onDispatchCommand === 'function') {
      onDispatchCommand({ id: commandId, payload, timeline: nextTimeline, recordHistory });
    }
    if (typeof onChangeTimeline === 'function') {
      onChangeTimeline(nextTimeline, recordHistory);
    }
  }, [onDispatchCommand, onChangeTimeline]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return undefined;
    const updateWidth = () => {
      if (scroller.clientWidth > 0) setViewportWidth(scroller.clientWidth);
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(updateWidth);
    ro.observe(scroller);
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    const anchor = pendingAnchorRef.current;
    const scroller = scrollRef.current;
    if (!anchor || !scroller) return;
    pendingAnchorRef.current = null;
    scroller.scrollLeft = Math.max(0, anchor.sec * pxPerSec + TIMELINE_PAD_LEFT - anchor.viewportX);
  }, [pxPerSec]);

  const zoomTo = useCallback((nextPx) => {
    const prevPx = pxPerSecRef.current;
    const clamped = Math.round(clampNum(nextPx, MIN_TIMELINE_PX_PER_SEC, MAX_TIMELINE_PX_PER_SEC) * 10) / 10;
    const scroller = scrollRef.current;
    if (scroller) {
      const laneW = Math.max(100, scroller.clientWidth - HEADER_COL_PX);
      const sec = store ? store.getSec() : 0;
      const phX = sec * prevPx + TIMELINE_PAD_LEFT - scroller.scrollLeft;
      const viewportX = phX >= 0 && phX <= laneW ? phX : laneW / 2;
      const anchorSec = Math.max(0, (scroller.scrollLeft + viewportX - TIMELINE_PAD_LEFT) / prevPx);
      pendingAnchorRef.current = { sec: anchorSec, viewportX };
    }
    pxPerSecRef.current = clamped;
    setPxPerSec(clamped);
  }, [store]);

  const handleFitAll = useCallback(() => {
    const scroller = scrollRef.current;
    const availW = scroller ? Math.max(240, scroller.clientWidth - HEADER_COL_PX - TIMELINE_PAD_LEFT) : 720;
    const fit = computeFitPxPerSec(actualContentEnd, availW);
    pendingAnchorRef.current = null;
    pxPerSecRef.current = fit;
    setPxPerSec(fit);
    if (scroller) scroller.scrollLeft = 0;
  }, [actualContentEnd]);

  const seekTo = useCallback((sec) => {
    if (store) store.setSec(roundSec(sec));
  }, [store]);

  const seekFromClientX = useCallback((clientX, laneEl) => {
    if (!store || !laneEl) return;
    const rect = laneEl.getBoundingClientRect();
    const x = Math.max(0, clientX - rect.left - TIMELINE_PAD_LEFT);
    const maxSec = Math.max(rulerDuration, (trackWidthPx - TIMELINE_PAD_LEFT) / pxPerSecRef.current);
    store.setSec(roundSec(clampNum(x / pxPerSecRef.current, 0, maxSec)));
  }, [store, rulerDuration, trackWidthPx]);

  const beginScrub = useCallback((e, laneEl) => {
    if (e.button !== 0) return;
    e.preventDefault();
    seekFromClientX(e.clientX, laneEl);
    const onMove = (ev) => seekFromClientX(ev.clientX, laneEl);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, [seekFromClientX]);

  const handleRulerPointerDown = useCallback((e) => {
    beginScrub(e, rulerLaneRef.current || e.currentTarget);
  }, [beginScrub]);

  const handlePlayheadPointerDown = useCallback((e) => {
    e.stopPropagation();
    beginScrub(e, rulerLaneRef.current);
  }, [beginScrub]);

  const handleLanePointerDown = useCallback((e) => {
    if (e.button !== 0 || e.target !== e.currentTarget) return;
    if (onSelect) onSelect(null);
    beginScrub(e, e.currentTarget);
  }, [onSelect, beginScrub]);

  const handleSelectClip = useCallback((id) => {
    if (onSelect) onSelect({ kind: 'clip', id });
  }, [onSelect]);

  const handleSelectSubtitle = useCallback((id) => {
    if (onSelect) onSelect({ kind: 'subtitle', id });
  }, [onSelect]);

  const handleStartClipDrag = useCallback((e, clip, mode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    if (onSelect) onSelect({ kind: 'clip', id: clip.id });

    const startX = e.clientX;
    const snapshot = timelineRef.current;
    const origStart = Number(clip.startSec) || 0;
    const origDur = Number(clip.durationSec) || MIN_CLIP_DURATION_SEC;
    const origTrimStart = Number(clip.trimStartSec) || 0;
    let moved = false;
    let latest = snapshot;

    const buildNext = (deltaSec) => {
      const pps = pxPerSecRef.current;
      const threshold = 10 / pps;
      const clips = snapshot.clips.map((c) => {
        if (c.id !== clip.id) return c;
        if (mode === 'move') {
          const rawStart = Math.max(0, origStart + deltaSec);
          const nextStart = snapRef.current
            ? snapTimeSec(rawStart, snapshot.clips, clip.id, threshold)
            : roundSec(rawStart);
          return { ...c, startSec: nextStart };
        }
        if (mode === 'trim-left') {
          const minShift = Math.max(-origStart, -origTrimStart);
          const maxShift = origDur - MIN_CLIP_DURATION_SEC;
          const clampedDelta = clampNum(deltaSec, minShift, maxShift);
          const snapped = snapRef.current
            ? snapTimeSec(origStart + clampedDelta, snapshot.clips, clip.id, threshold)
            : roundSec(origStart + clampedDelta);
          const finalDelta = clampNum(snapped - origStart, minShift, maxShift);
          return {
            ...c,
            startSec: roundSec(origStart + finalDelta),
            durationSec: roundSec(origDur - finalDelta),
            trimStartSec: roundSec(Math.max(0, origTrimStart + finalDelta)),
          };
        }
        const rawEnd = origStart + Math.max(MIN_CLIP_DURATION_SEC, origDur + deltaSec);
        const snappedEnd = snapRef.current
          ? snapTimeSec(rawEnd, snapshot.clips, clip.id, threshold)
          : roundSec(rawEnd);
        return {
          ...c,
          durationSec: roundSec(Math.max(MIN_CLIP_DURATION_SEC, snappedEnd - origStart)),
        };
      });
      return { ...snapshot, clips };
    };

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      if (Math.abs(dx) > 2) moved = true;
      latest = buildNext(dx / pxPerSecRef.current);
      emitChange(
        mode === 'move' ? TIMELINE_COMMAND_IDS.MUTATE : TIMELINE_COMMAND_IDS.TRIM_CLIP,
        { clipId: clip.id, mode },
        latest,
        false,
      );
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (moved) {
        emitChange(
          mode === 'move' ? TIMELINE_COMMAND_IDS.MUTATE : TIMELINE_COMMAND_IDS.TRIM_CLIP,
          { clipId: clip.id, mode },
          latest,
          true,
        );
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, [onSelect, emitChange]);

  const handleStartSubtitleDrag = useCallback((e, sub, mode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    if (onSelect) onSelect({ kind: 'subtitle', id: sub.id });

    const startX = e.clientX;
    const snapshot = timelineRef.current;
    const origStart = Number(sub.startSec) || 0;
    const origEnd = Number(sub.endSec) || origStart + MIN_CLIP_DURATION_SEC;
    const origDur = Math.max(MIN_CLIP_DURATION_SEC, origEnd - origStart);
    let moved = false;
    let latest = snapshot;

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      if (Math.abs(dx) > 2) moved = true;
      const deltaSec = dx / pxPerSecRef.current;
      const nextSubs = snapshot.subtitles.map((s) => {
        if (s.id !== sub.id) return s;
        if (mode === 'move') {
          const nextStart = roundSec(Math.max(0, origStart + deltaSec));
          return { ...s, startSec: nextStart, endSec: roundSec(nextStart + origDur) };
        }
        if (mode === 'trim-left') {
          const nextStart = roundSec(clampNum(origStart + deltaSec, 0, origEnd - MIN_CLIP_DURATION_SEC));
          return { ...s, startSec: nextStart };
        }
        const nextEnd = roundSec(Math.max(origStart + MIN_CLIP_DURATION_SEC, origEnd + deltaSec));
        return { ...s, endSec: nextEnd };
      });
      latest = { ...snapshot, subtitles: nextSubs };
      emitChange(TIMELINE_COMMAND_IDS.MUTATE, { subtitleId: sub.id, mode }, latest, false);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (moved) {
        emitChange(TIMELINE_COMMAND_IDS.MUTATE, { subtitleId: sub.id, mode }, latest, true);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, [onSelect, emitChange]);

  const handleToggleTrackMute = useCallback((kind, nextMuted) => {
    const cur = timelineRef.current;
    const nextClips = cur.clips.map((c) => (c.track === kind ? { ...c, muted: nextMuted } : c));
    emitChange(TIMELINE_COMMAND_IDS.MUTATE, { track: kind, muted: nextMuted }, { ...cur, clips: nextClips }, true);
  }, [emitChange]);

  const handleToggleSubtitles = useCallback(() => {
    const cur = timelineRef.current;
    const nextBurn = cur.burnSubtitles === false;
    emitChange(TIMELINE_COMMAND_IDS.MUTATE, { burnSubtitles: nextBurn }, { ...cur, burnSubtitles: nextBurn }, true);
  }, [emitChange]);

  const handleSplit = useCallback(() => {
    if (!store) return;
    const cur = timelineRef.current;
    const splitSec = store.getSec();
    const targetClip = selection?.kind === 'clip'
      ? cur.clips.find((c) => c.id === selection.id)
      : findSplittableClipAtTime(cur, splitSec);
    if (!targetClip) return;
    const next = splitClipAtTime(cur, targetClip.id, splitSec);
    if (next !== cur) {
      emitChange(TIMELINE_COMMAND_IDS.SPLIT_CLIP, { clipId: targetClip.id, splitSec }, next, true);
    }
  }, [store, selection, emitChange]);

  const handleDelete = useCallback(() => {
    if (!selection) return;
    const cur = timelineRef.current;
    if (selection.kind === 'clip') {
      const next = deleteClipFromTimeline(cur, selection.id, { ripple: false });
      emitChange(TIMELINE_COMMAND_IDS.DELETE_CLIP, { clipId: selection.id, ripple: false }, next, true);
    } else if (selection.kind === 'subtitle') {
      const next = { ...cur, subtitles: cur.subtitles.filter((s) => s.id !== selection.id) };
      emitChange(TIMELINE_COMMAND_IDS.MUTATE, { deleteSubtitleId: selection.id }, next, true);
    }
    if (onSelect) onSelect(null);
  }, [selection, emitChange, onSelect]);

  const handleRippleCompact = useCallback(() => {
    const cur = timelineRef.current;
    const next = rippleCompactVideoTrack(cur);
    emitChange(TIMELINE_COMMAND_IDS.RIPPLE_COMPACT, {}, next, true);
  }, [emitChange]);

  const handleEditSubtitleText = useCallback((subtitleId, nextText) => {
    const cur = timelineRef.current;
    const nextSubs = (cur.subtitles || []).map((s) => (s.id === subtitleId ? { ...s, text: nextText } : s));
    emitChange(TIMELINE_COMMAND_IDS.MUTATE, { subtitleId, text: nextText }, { ...cur, subtitles: nextSubs }, true);
  }, [emitChange]);

  const handleRootKeyDown = useCallback((e) => {
    const tag = String(e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;
    if (e.code === 'Space') {
      e.preventDefault();
      store?.togglePlay?.(actualContentEnd);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) {
        if (canRedo && onRedo) onRedo();
      } else if (canUndo && onUndo) {
        onUndo();
      }
    } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      handleSplit();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && selection) {
      e.preventDefault();
      handleDelete();
    }
  }, [store, actualContentEnd, canUndo, canRedo, onUndo, onRedo, handleSplit, handleDelete, selection]);

  const handleTimelineWheel = useCallback((e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    zoomTo(pxPerSecRef.current * factor);
  }, [zoomTo]);

  const handleFocusMissing = useCallback(() => {
    const el = scrollRef.current?.querySelector('.zw-tl-clip.is-missing');
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest', inline: 'center' });
    }
  }, []);

  const { majorSec, minorDivisions } = computeRulerTickStep(pxPerSec);
  const { ticks, subTicks } = useMemo(() => {
    const maxTickSec = Math.max(rulerDuration, (trackWidthPx - TIMELINE_PAD_LEFT) / pxPerSec);
    const count = Math.ceil(maxTickSec / majorSec);
    const major = [];
    const minor = [];
    for (let i = 0; i <= count; i += 1) {
      const sec = roundSec(i * majorSec);
      major.push(sec);
      if (i < count) {
        for (let m = 1; m < minorDivisions; m += 1) {
          const subSec = roundSec(sec + (majorSec * m) / minorDivisions);
          if (subSec <= maxTickSec) minor.push(subSec);
        }
      }
    }
    return { ticks: major, subTicks: minor };
  }, [rulerDuration, trackWidthPx, pxPerSec, majorSec, minorDivisions]);

  const hasMissing = Boolean(missingMessage) || missingSet.size > 0;
  const overflowMenuItems = useMemo(() => ([
    {
      key: 'compact',
      icon: <ZwIcon name="layers" size={13} />,
      label: isZh ? '紧缩视频轨空隙' : 'Ripple Compact',
      disabled: videoClips.length < 2,
      onSelect: handleRippleCompact,
    },
    { type: 'separator' },
    {
      key: 'undo',
      icon: <ZwIcon name="rotate-ccw" size={13} />,
      label: isZh ? '撤销 (Ctrl+Z)' : 'Undo (Ctrl+Z)',
      disabled: !canUndo,
      onSelect: () => onUndo?.(),
    },
    {
      key: 'redo',
      icon: <ZwIcon name="rotate-cw" size={13} />,
      label: isZh ? '重做 (Ctrl+Shift+Z)' : 'Redo (Ctrl+Shift+Z)',
      disabled: !canRedo,
      onSelect: () => onRedo?.(),
    },
    { type: 'separator' },
    {
      key: 'snap',
      icon: <ZwIcon name="link" size={13} />,
      label: isZh ? '磁性吸附对齐' : 'Magnetic Snap',
      badge: snapEnabled ? (isZh ? '开' : 'On') : (isZh ? '关' : 'Off'),
      active: snapEnabled,
      onSelect: () => setSnapEnabled((v) => !v),
    },
    {
      key: 'zoom-in',
      icon: <ZwIcon name="zoom-in" size={13} />,
      label: isZh ? '放大时间轴' : 'Zoom In',
      disabled: pxPerSec >= MAX_TIMELINE_PX_PER_SEC - 0.1,
      onSelect: () => zoomTo(pxPerSec * 1.3),
    },
    {
      key: 'zoom-out',
      icon: <ZwIcon name="zoom-out" size={13} />,
      label: isZh ? '缩小时间轴' : 'Zoom Out',
      disabled: pxPerSec <= MIN_TIMELINE_PX_PER_SEC + 0.1,
      onSelect: () => zoomTo(pxPerSec / 1.3),
    },
    {
      key: 'fit-all',
      icon: <ZwIcon name="maximize" size={13} />,
      label: isZh ? '适配全片视野' : 'Fit Timeline',
      onSelect: handleFitAll,
    },
  ]), [
    isZh,
    videoClips.length,
    handleRippleCompact,
    canUndo,
    canRedo,
    onUndo,
    onRedo,
    snapEnabled,
    pxPerSec,
    zoomTo,
    handleFitAll,
  ]);

  return (
    <div
      className="zw-tl-root"
      tabIndex={0}
      onKeyDown={handleRootKeyDown}
    >
      <div className="zw-tl-toolbar">
        <div className="zw-tl-tool-group is-primary">
          {store && <PlayheadTransport store={store} maxDuration={actualContentEnd} isZh={isZh} />}
          {store && <PlayheadTimecode store={store} fps={fps} />}
          <span className="zw-tl-duration-pill">{actualContentEnd.toFixed(1)}s</span>
          <span className="zw-tl-divider" aria-hidden="true" />
          <button
            type="button"
            className="zw-tl-btn zw-tl-edit-btn"
            aria-label={isZh ? '在播放头位置分割片段 (S)' : 'Split clip at playhead (S)'}
            title={isZh ? '在播放头位置分割片段 (S)' : 'Split clip at playhead (S)'}
            onClick={handleSplit}
          >
            <ZwIcon name="sliders-horizontal" size={13} />
            <span className="zw-tl-btn-lb">{isZh ? '分割' : 'Split'}</span>
          </button>
          <button
            type="button"
            className="zw-tl-btn zw-tl-edit-btn"
            disabled={!selection}
            aria-label={isZh ? '删除选中项 (Delete)' : 'Delete selected (Delete)'}
            title={isZh ? '删除选中项 (Delete)' : 'Delete selected (Delete)'}
            onClick={handleDelete}
          >
            <ZwIcon name="trash-2" size={13} />
            <span className="zw-tl-btn-lb">{isZh ? '删除' : 'Delete'}</span>
          </button>
          {onAddSubtitle && (
            <button
              type="button"
              className="zw-tl-btn zw-tl-edit-btn"
              aria-label={isZh ? '在播放头位置添加字幕' : 'Add subtitle at playhead'}
              title={isZh ? '在播放头位置添加字幕' : 'Add subtitle at playhead'}
              onClick={onAddSubtitle}
            >
              <ZwIcon name="type" size={13} />
              <span className="zw-tl-btn-lb">{isZh ? '字幕' : 'Subtitle'}</span>
            </button>
          )}
        </div>

        <div className="zw-tl-tool-group is-secondary">
          <button
            type="button"
            className="zw-tl-btn zw-tl-edit-btn"
            disabled={videoClips.length < 2}
            aria-label={isZh ? '紧缩视频轨消除空隙' : 'Ripple compact video track'}
            title={isZh ? '紧缩视频轨消除空隙' : 'Ripple compact video track'}
            onClick={handleRippleCompact}
          >
            <ZwIcon name="layers" size={13} />
            <span className="zw-tl-btn-lb">{isZh ? '紧缩' : 'Compact'}</span>
          </button>
          <span className="zw-tl-divider" aria-hidden="true" />
          <button
            type="button"
            className="zw-tl-icon-btn"
            disabled={!canUndo}
            aria-label={isZh ? '撤销' : 'Undo'}
            title={isZh ? '撤销' : 'Undo'}
            onClick={onUndo}
          >
            <ZwIcon name="rotate-ccw" size={13} />
          </button>
          <button
            type="button"
            className="zw-tl-icon-btn"
            disabled={!canRedo}
            aria-label={isZh ? '重做' : 'Redo'}
            title={isZh ? '重做' : 'Redo'}
            onClick={onRedo}
          >
            <ZwIcon name="rotate-cw" size={13} />
          </button>
          <span className="zw-tl-divider" aria-hidden="true" />
          <button
            type="button"
            className={`zw-tl-btn zw-tl-edit-btn ${snapEnabled ? 'is-active' : ''}`}
            aria-pressed={snapEnabled}
            aria-label={isZh ? '吸附对齐开关' : 'Toggle magnetic snap'}
            title={isZh ? '吸附对齐开关' : 'Toggle magnetic snap'}
            onClick={() => setSnapEnabled((v) => !v)}
          >
            <ZwIcon name="link" size={13} />
            <span className="zw-tl-btn-lb">{isZh ? '吸附' : 'Snap'}</span>
          </button>
          <span className="zw-tl-divider" aria-hidden="true" />
          <button
            type="button"
            className="zw-tl-icon-btn"
            disabled={pxPerSec <= MIN_TIMELINE_PX_PER_SEC + 0.1}
            aria-label={isZh ? '缩小' : 'Zoom out'}
            onClick={() => zoomTo(pxPerSec / 1.3)}
          >
            <ZwIcon name="zoom-out" size={13} />
          </button>
          <input
            type="range"
            className="zw-tl-zoom-range"
            min={MIN_TIMELINE_PX_PER_SEC}
            max={MAX_TIMELINE_PX_PER_SEC}
            step={1}
            value={Math.round(pxPerSec)}
            aria-label={isZh ? '时间线缩放' : 'Timeline zoom'}
            onChange={(e) => zoomTo(Number(e.target.value))}
          />
          <button
            type="button"
            className="zw-tl-icon-btn"
            disabled={pxPerSec >= MAX_TIMELINE_PX_PER_SEC - 0.1}
            aria-label={isZh ? '放大' : 'Zoom in'}
            onClick={() => zoomTo(pxPerSec * 1.3)}
          >
            <ZwIcon name="zoom-in" size={13} />
          </button>
          <button
            type="button"
            className="zw-tl-btn zw-tl-edit-btn"
            aria-label={isZh ? '适配全长' : 'Fit timeline'}
            title={isZh ? '适配全长' : 'Fit timeline'}
            onClick={handleFitAll}
          >
            <ZwIcon name="maximize" size={12} />
            <span className="zw-tl-btn-lb">{isZh ? '全览' : 'Fit'}</span>
          </button>
        </div>

        <div className="zw-tl-more-wrap">
          <ZwMenu
            side="top"
            align="end"
            items={overflowMenuItems}
            trigger={
              <button
                type="button"
                className="zw-tl-icon-btn"
                aria-label={isZh ? '更多时间线工具' : 'More timeline tools'}
                title={isZh ? '更多时间线工具（紧缩 / 撤销 / 吸附 / 缩放）' : 'More timeline tools'}
              >
                <ZwIcon name="more-horizontal" size={14} />
              </button>
            }
          />
        </div>
      </div>

      {hasMissing && (
        <div className="zw-tl-missing-banner" role="alert">
          <ZwIcon name="triangle-alert" size={13} />
          <span className="zw-tl-missing-text">
            {missingMessage || (isZh
              ? `检测到 ${missingSet.size} 个片段缺少素材文件`
              : `${missingSet.size} clip(s) are missing source media`)}
          </span>
          {missingSet.size > 0 && (
            <button type="button" className="zw-tl-missing-jump" onClick={handleFocusMissing}>
              {isZh ? '定位' : 'Locate'}
            </button>
          )}
        </div>
      )}

      <div className="zw-tl-scroll" ref={scrollRef} onWheel={handleTimelineWheel}>
        <div className="zw-tl-grid" style={{ minWidth: HEADER_COL_PX + trackWidthPx }}>
          <div className="zw-tl-row is-ruler">
            <div className="zw-tl-track-header is-ruler">
              <span>{isZh ? '时间轴' : 'Timecode'}</span>
              <span className="zw-tl-fps-pill">{fps} fps</span>
            </div>
            <div
              ref={rulerLaneRef}
              className="zw-tl-ruler-lane"
              style={{ width: trackWidthPx }}
              onPointerDown={handleRulerPointerDown}
            >
              {subTicks.map((subSec) => (
                <div
                  key={`sub-${subSec}`}
                  className="zw-tl-ruler-subtick"
                  style={{ left: TIMELINE_PAD_LEFT + Math.round(subSec * pxPerSec) }}
                />
              ))}
              {ticks.map((sec) => (
                <div
                  key={sec}
                  className="zw-tl-ruler-tick"
                  style={{ left: TIMELINE_PAD_LEFT + Math.round(sec * pxPerSec) }}
                >
                  <span>{formatRulerTime(sec, majorSec)}</span>
                </div>
              ))}
              {store && (
                <PlayheadHead
                  store={store}
                  pxPerSec={pxPerSec}
                  onPointerDown={handlePlayheadPointerDown}
                  isZh={isZh}
                />
              )}
            </div>
          </div>

          <TrackList
            videoClips={videoClips}
            audioClips={audioClips}
            voiceClips={voiceClips}
            subtitles={subtitles}
            burnSubtitles={safeTimeline.burnSubtitles !== false}
            trackWidthPx={trackWidthPx}
            pxPerSec={pxPerSec}
            selection={selection}
            missingSet={missingSet}
            isZh={isZh}
            onLanePointerDown={handleLanePointerDown}
            onStartClipDrag={handleStartClipDrag}
            onStartSubtitleDrag={handleStartSubtitleDrag}
            onSelectClip={handleSelectClip}
            onSelectSubtitle={handleSelectSubtitle}
            onSeekTo={seekTo}
            onToggleTrackMute={handleToggleTrackMute}
            onToggleSubtitles={handleToggleSubtitles}
            onRequestAddMedia={onRequestAddMedia}
            onAddSubtitle={onAddSubtitle}
            onEditSubtitleText={handleEditSubtitleText}
          />

          {store && <PlayheadNeedle store={store} pxPerSec={pxPerSec} />}
        </div>
      </div>
    </div>
  );
}

export default EditorTimeline;
