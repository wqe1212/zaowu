import React, { useState, useEffect } from 'react';
import { toMediaUrl } from '../utils/output-format.js';
import { ZwIcon } from './Icons.jsx';

export default function StyleGalleryCard({
  images = [],
  mode = 'asset_preview', // 'asset_preview' | 'style_select'
  onConfirmStyle,
  onSendToInfinite,
  onZoomImage,
  confirmLabel = '选定此风格并继续',
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [confirmedPath, setConfirmedPath] = useState('');

  const list = Array.isArray(images) ? images.filter((im) => im && im.path) : [];
  useEffect(() => {
    if (activeIndex >= list.length && list.length > 0) {
      setActiveIndex(0);
    }
  }, [activeIndex, list.length]);

  if (list.length === 0) return null;

  const isSelectMode = mode === 'style_select';
  const cur = list[activeIndex] || list[0];
  const hasMultiple = list.length > 1;
  const goPrev = () => setActiveIndex((idx) => (idx - 1 + list.length) % list.length);
  const goNext = () => setActiveIndex((idx) => (idx + 1) % list.length);
  const isConfirmed = confirmedPath === cur.path;

  return (
    <div
      className="zw-gallery"
      aria-label={isSelectMode ? '渲染风格预览与选定画廊' : '渲染视觉产物预览画廊'}
    >
      <div className="zw-gallery-h">
        <div className="zw-gallery-tabs" role="tablist">
          {list.map((im, idx) => (
            <button
              key={im.path || idx}
              type="button"
              role="tab"
              aria-selected={idx === activeIndex}
              className={`zw-gallery-tab${idx === activeIndex ? ' on' : ''}`}
              onClick={() => setActiveIndex(idx)}
            >
              <span>{im.label || im.fileName || (isSelectMode ? `方案 ${idx + 1}` : `画面 ${idx + 1}`)}</span>
            </button>
          ))}
        </div>
        {hasMultiple && (
          <div className="zw-gallery-nav">
            <button
              type="button"
              className="zw-ib"
              onClick={goPrev}
              title={isSelectMode ? '上一套风格' : '上一张画面'}
              aria-label={isSelectMode ? '上一套风格' : '上一张画面'}
            >
              <ZwIcon name="chevron-left" size={14} />
            </button>
            <span className="zw-mono">{activeIndex + 1} / {list.length}</span>
            <button
              type="button"
              className="zw-ib"
              onClick={goNext}
              title={isSelectMode ? '下一套风格' : '下一张画面'}
              aria-label={isSelectMode ? '下一套风格' : '下一张画面'}
            >
              <ZwIcon name="chevron-right" size={14} />
            </button>
          </div>
        )}
      </div>

      <div className="zw-gallery-stage">
        {hasMultiple && (
          <button
            type="button"
            className="zw-gallery-arrow prev"
            onClick={goPrev}
            title={isSelectMode ? '切换上一套' : '切换上一张'}
            aria-label={isSelectMode ? '切换上一套' : '切换上一张'}
          >
            <ZwIcon name="chevron-left" size={18} />
          </button>
        )}
        <img
          src={toMediaUrl(cur.path)}
          alt={cur.label || cur.fileName || '渲染视觉稿'}
          onClick={() => onZoomImage?.(cur, activeIndex)}
        />
        {hasMultiple && (
          <button
            type="button"
            className="zw-gallery-arrow next"
            onClick={goNext}
            title={isSelectMode ? '切换下一套' : '切换下一张'}
            aria-label={isSelectMode ? '切换下一套' : '切换下一张'}
          >
            <ZwIcon name="chevron-right" size={18} />
          </button>
        )}
      </div>

      {hasMultiple && (
        <div className="zw-gallery-thumbs">
          {list.map((im, idx) => (
            <button
              key={im.path || idx}
              type="button"
              className={`zw-gallery-thumb${idx === activeIndex ? ' on' : ''}`}
              onClick={() => setActiveIndex(idx)}
              title={im.label || im.fileName}
            >
              <img src={toMediaUrl(im.path)} alt={im.label || `画面 ${idx + 1}`} />
              <span>{im.label || im.fileName || (isSelectMode ? `方案 ${idx + 1}` : `画面 ${idx + 1}`)}</span>
            </button>
          ))}
        </div>
      )}

      <div className="zw-gallery-f">
        <div className="zw-gallery-meta">
          <b>{cur.label || cur.fileName}</b>
          <span>{cur.fileName}</span>
        </div>
        <div className="zw-gallery-acts">
          <button
            type="button"
            className="zw-btn sm ghost"
            onClick={() => onZoomImage?.(cur, activeIndex)}
          >
            <ZwIcon name="maximize" size={12} />
            <span>大图预览</span>
          </button>
          {onSendToInfinite && (
            <button
              type="button"
              className="zw-btn sm ghost"
              onClick={() => onSendToInfinite(list)}
            >
              <ZwIcon name="zw-infinite" size={13} />
              <span>平铺到无限画布</span>
            </button>
          )}
          <button
            type="button"
            className="zw-btn sm ghost"
            onClick={() => window.zaowuAPI?.showInFolder?.(cur.path)}
            title="在系统文件夹中定位此图"
          >
            <ZwIcon name="folder-open" size={12} />
          </button>
          {isSelectMode && onConfirmStyle && (
            <button
              type="button"
              className={`zw-btn sm ${isConfirmed ? 'ok' : 'pri'}`}
              onClick={() => {
                setConfirmedPath(cur.path);
                onConfirmStyle(cur, activeIndex);
              }}
            >
              <ZwIcon name="check" size={13} />
              <span>{isConfirmed ? '已确认选定' : confirmLabel}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
