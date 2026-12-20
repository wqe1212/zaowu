import React, { useEffect, useMemo, useRef, useState } from 'react';
import frameRuntime from '../../../shared/frame-runtime.cjs';

const { normalizeTimelineIR, evaluateFrame, createLivePlayerController } = frameRuntime;

/**
 * 浏览器内低开销实时播放器（与离线 1080P 确定性渲染器共享同一份 Timeline IR 与 evaluateFrame 纯函数）。
 * 严守令牌化 CSS 变量与零 Emoji 约束，按需展开，绝不常驻抢占创作者注意力。
 */
export default function LiveMotionPlayer({
  timeline,
  className = '',
  onFrameChange,
}) {
  const ir = useMemo(() => normalizeTimelineIR(timeline || {}), [timeline]);
  const [frameDesc, setFrameDesc] = useState(() => evaluateFrame(ir, 0));
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const controllerRef = useRef(null);

  useEffect(() => {
    const ctrl = createLivePlayerController(ir, {
      onFrame: (desc) => {
        setFrameDesc(desc);
        if (typeof onFrameChange === 'function') onFrameChange(desc);
      },
    });
    controllerRef.current = ctrl;
    setFrameDesc(evaluateFrame(ir, 0));
    setPlaying(false);
    return () => {
      ctrl.destroy();
      controllerRef.current = null;
    };
  }, [ir, onFrameChange]);

  const togglePlay = () => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    if (ctrl.getState().playing) {
      ctrl.pause();
      setPlaying(false);
    } else {
      ctrl.play();
      setPlaying(true);
    }
  };

  const handleSeek = (e) => {
    const idx = Number(e.target.value) || 0;
    controllerRef.current?.seekFrame(idx);
  };

  const handleRateChange = (nextRate) => {
    setRate(nextRate);
    controllerRef.current?.setPlaybackRate(nextRate);
  };

  const maxFrame = Math.max(0, (ir.totalFrames || 1) - 1);

  return (
    <div
      className={className}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--sp-2, 8px)',
        padding: 'var(--sp-3, 12px)',
        borderRadius: 'var(--r-md, 10px)',
        border: '1px solid var(--border)',
        background: 'var(--surface)',
        color: 'var(--text)',
      }}
    >
      <div
        style={{
          position: 'relative',
          width: '100%',
          aspectRatio: `${ir.width || 1920} / ${ir.height || 1080}`,
          overflow: 'hidden',
          borderRadius: 'var(--r-sm, 6px)',
          background: 'var(--surface-2)',
        }}
      >
        {(frameDesc.activeClips || []).map((clip) => {
          const props = clip.props || {};
          const transform = `translate(${Number(props.x || 0)}px, ${Number(props.y || 0)}px) scale(${Number(props.scale ?? 1)}) rotate(${Number(props.rotation || 0)}deg)`;
          if (clip.kind === 'text') {
            return (
              <div
                key={clip.clipId}
                style={{
                  position: 'absolute',
                  left: '8%',
                  right: '8%',
                  bottom: '12%',
                  textAlign: 'center',
                  fontSize: '15px',
                  fontWeight: 600,
                  color: 'var(--text)',
                  background: 'var(--surface)',
                  padding: '6px 12px',
                  borderRadius: 'var(--r-sm, 6px)',
                  opacity: Number(props.opacity ?? 1),
                  transform,
                }}
              >
                {clip.text || clip.title || ''}
              </div>
            );
          }
          return (
            <div
              key={clip.clipId}
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                opacity: Number(props.opacity ?? 1),
                transform,
              }}
            >
              <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                {clip.title || clip.clipId}
              </span>
            </div>
          );
        })}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px' }}>
        <button type="button" onClick={togglePlay} className="btn-ghost">
          {playing ? '暂停' : '实时预览'}
        </button>
        <input
          type="range"
          min={0}
          max={maxFrame}
          value={frameDesc.frameIndex || 0}
          onChange={handleSeek}
          style={{ flex: 1 }}
        />
        <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--text-muted)' }}>
          {`${Number(frameDesc.timeSec || 0).toFixed(2)}s / ${Number(ir.durationSec || 0).toFixed(2)}s`}
        </span>
        {[1, 1.5, 2].map((r) => (
          <button
            key={r}
            type="button"
            className="btn-ghost"
            onClick={() => handleRateChange(r)}
            style={{ fontWeight: rate === r ? 700 : 400 }}
          >
            {`${r}x`}
          </button>
        ))}
      </div>
    </div>
  );
}
