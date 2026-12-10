import React, { useState, useEffect, useRef } from 'react';
import { usePresence } from '../hooks/usePresence.js';
import { extractFinalHighlight, toMediaUrl } from '../utils/output-format.js';
import { ZwIcon } from './Icons.jsx';

export default function ResultSummary({
  sop,
  nodeOutputs,
  onCopyMarkdown,
  onExportMarkdown,
  onOpenInfinite,
  onSaveAsSop,
  onShowToast,
}) {
  const isEn = typeof document !== 'undefined' && document.documentElement.lang === 'en-US';
  const tr = (zh, en) => (isEn ? en : zh);
  const [viewerKind, setViewerKind] = useState(''); // '' | 'sheet' | 'vtt'
  const [copied, setCopied] = useState(false);
  const viewerPresence = usePresence(Boolean(viewerKind), 170);
  const lastViewerKindRef = useRef('');
  if (viewerKind) lastViewerKindRef.current = viewerKind;
  const activeViewerKind = viewerKind || lastViewerKindRef.current;

  useEffect(() => {
    if (!viewerKind) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setViewerKind('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewerKind]);

  const {
    title,
    shots,
    vttText,
    endingLine,
    mp4Path,
    callSheetPath,
    totalDurationSec,
    visualFrames,
    chosenStyle,
  } = extractFinalHighlight(sop, nodeOutputs);

  if (shots.length === 0 && !vttText && !title && !mp4Path) return null;

  const vttCount = vttText
    ? vttText.split(/\r?\n\r?\n/).filter((b) => /\d{2}:\d{2}:\d{2}/.test(b)).length
    : 0;

  const placeholderNodes = [];
  const nodeTitleMap = new Map((sop?.nodes || []).map((n) => [n.id, n.title || n.id]));
  Object.entries(nodeOutputs || {}).forEach(([nid, out]) => {
    if (!out || typeof out !== 'object') return;
    const flagged = out._placeholder === true
      || out.isPlaceholder === true
      || (Array.isArray(out.visualFrames) && out.visualFrames.some((f) => f?._placeholder === true || f?.isPlaceholder === true))
      || (Array.isArray(out.shotAssets) && out.shotAssets.some((s) => s?._placeholder === true || s?.isPlaceholder === true));
    if (flagged) placeholderNodes.push(nodeTitleMap.get(nid) || nid);
  });
  const hasPlaceholderContent = placeholderNodes.length > 0
    || visualFrames.some((f) => f?._placeholder === true || f?.isPlaceholder === true);

  const handleCopy = () => {
    onCopyMarkdown?.();
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="zw-res zw-msg-enter">
      {mp4Path && (
        <video
          controls
          playsInline
          preload="metadata"
          src={`${toMediaUrl(mp4Path)}#t=0.5`}
        />
      )}

      <div className="zw-res-m">
        <div className="u-flex u-ac u-g8 u-wrap">
          <b>{mp4Path
            ? (isEn ? `1080P film ready · ${title || 'Film'}` : `1080P 成片已生成 · ${title || '成片'}`)
            : (title || tr('脚本与分镜已就绪', 'Script and storyboard ready'))}</b>
          {hasPlaceholderContent && (
            <span
              className="zw-badge warn"
              title={placeholderNodes.length > 0
                ? (isEn ? `Local placeholders used in: ${placeholderNodes.join(', ')}` : `以下环节使用了本地占位内容：${placeholderNodes.join('、')}`)
                : tr('部分画面或文本为本地占位内容', 'Some visuals or text are local placeholders')}
            >
              {tr('占位内容', 'Placeholder')}
            </span>
          )}
        </div>
        <span className="zw-num">
          {totalDurationSec ? (isEn ? `Video ${totalDurationSec}s` : `视频 ${totalDurationSec} 秒`) : ''}
          {shots.length > 0 ? (isEn ? ` · ${shots.length} shots` : ` · 镜头 ${shots.length}`) : ''}
          {vttCount > 0 ? (isEn ? ` · ${vttCount} subtitles` : ` · 字幕 ${vttCount} 条`) : ''}
          {chosenStyle ? (isEn ? ` · Style: ${chosenStyle}` : ` · 风格：${chosenStyle}`) : ''}
        </span>
        {hasPlaceholderContent && (
          <div className="u-fs11 u-cwarn u-mt4">
            {isEn
              ? `Note: this run contains placeholders${placeholderNodes.length > 0 ? ` (${placeholderNodes.join(', ')})` : ''}. Configure the matching model and rerun to replace them with final assets.`
              : `提示：本轮产出含占位内容${placeholderNodes.length > 0 ? `（${placeholderNodes.join('、')}）` : ''}，配置对应模型后可重新生成替换为正式素材。`}
          </div>
        )}
      </div>

      <div className="zw-res-a">
        <button type="button" onClick={handleCopy}>
          <span className={`zw-copy-ic${copied ? ' is-copied' : ''}`}>
            <ZwIcon name={copied ? 'check' : 'copy'} size={14} />
          </span>
          <span style={copied ? { color: 'var(--ok)' } : undefined}>{copied ? tr('已复制脚本', 'Copied script') : tr('复制脚本', 'Copy script')}</span>
        </button>
        <button type="button" onClick={onExportMarkdown}>
          <ZwIcon name="file-text" size={14} />
          <span>{tr("导出文稿", "Export document")}</span>
        </button>
        {mp4Path && (
          <button
            type="button"
            onClick={async () => {
              const api = window.zaowuAPI?.saveFileAs;
              if (!api) return;
              const res = await api({ filePath: mp4Path, suggestedName: title || 'zaowu-film' });
              if (res?.ok) onShowToast?.(isEn ? `Saved to "${res.fileName || 'film'}"` : `已保存到「${res.fileName || '成片'}」`, 'ok');
              else if (!res?.canceled) onShowToast?.(isEn ? `Download failed: ${res?.error || 'unknown error'}` : `下载失败：${res?.error || '未知错误'}`, 'err');
            }}
          >
            <ZwIcon name="download" size={14} />
            <span>{tr("下载到本地", "Download")}</span>
          </button>
        )}
        {mp4Path && (
          <button type="button" onClick={() => window.zaowuAPI?.openFile?.(mp4Path)}>
            <ZwIcon name="play" size={14} />
            <span>{tr("系统播放器打开", "Open in player")}</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            if (callSheetPath && window.zaowuAPI?.openFile) {
              window.zaowuAPI.openFile(callSheetPath);
            } else {
              setViewerKind('sheet');
            }
          }}
        >
          <ZwIcon name="calendar-clock" size={14} />
          <span>{tr("打开拍摄通告单", "Open call sheet")}</span>
        </button>
        {mp4Path && (
          <button type="button" onClick={() => window.zaowuAPI?.showInFolder?.(mp4Path)}>
            <ZwIcon name="folder-open" size={14} />
            <span>{tr("打开成片位置", "Show film file")}</span>
          </button>
        )}
        {vttText && (
          <button type="button" onClick={() => setViewerKind('vtt')}>
            <ZwIcon name="type" size={14} />
            <span>{tr("WebVTT 字幕", "WebVTT subtitles")}</span>
          </button>
        )}
      </div>

      {visualFrames.length > 0 && (
        <div className="u-flex u-g8 u-ox-auto u-p0-14-10">
          {visualFrames.map((vf, idx) => (
            <div
              key={idx}
              style={{
                width: 88,
                flex: 'none',
                borderRadius: 8,
                overflow: 'hidden',
                border: '1px solid var(--line)',
                background: 'var(--bg)',
              }}
            >
              {vf.mediaKind === 'image' && (
                <img
                  src={toMediaUrl(vf.path)}
                  alt={isEn ? `Shot ${vf.shotNo}` : `镜 ${vf.shotNo}`}
                  style={{ width: '100%', height: 52, objectFit: 'cover', display: 'block' }}
                />
              )}
              <div className="u-fs11 u-c3 u-p4-6 u-flex u-ac u-jb u-g4">
                <span>{isEn ? `Shot ${vf.shotNo}` : `镜 ${vf.shotNo}`}</span>
                {(vf._placeholder === true || vf.isPlaceholder === true) && (
                  <span className="u-cwarn">{tr("占位", "Placeholder")}</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {endingLine && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '2px 16px 10px', fontSize: 'var(--fs-12)', color: 'var(--text-3)' }}>
          <span>{tr("片尾落版：", "End card:")}</span>
          <b style={{ fontWeight: 500, color: 'var(--text-2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {endingLine}
          </b>
        </div>
      )}

      <div className="zw-res-f">
        {onOpenInfinite && (
          <button type="button" className="zw-btn sm" onClick={onOpenInfinite}>
            <ZwIcon name="zw-infinite" size={13} />
            <span>{tr('前往「无限画布」查看 →', 'Open Infinite Canvas →')}</span>
          </button>
        )}
        {onSaveAsSop && (
          <button type="button" className="zw-btn sm ghost" onClick={onSaveAsSop}>
            <ZwIcon name="workflow" size={13} />
            <span>{tr("把这次流程存为 SOP", "Save this flow as SOP")}</span>
          </button>
        )}
      </div>

      {/* 拍摄通告单 & WebVTT 字幕内联查看模态 */}
      {viewerPresence.mounted && activeViewerKind && (
        <div className="zw-ov" data-state={viewerPresence.state} onClick={() => setViewerKind('')}>
          <div className="zw-big" data-state={viewerPresence.state} onClick={(e) => e.stopPropagation()}>
            <div className="zw-big-h">
              <ZwIcon name={activeViewerKind === 'vtt' ? 'type' : 'calendar-clock'} size={17} />
              <b>{activeViewerKind === 'vtt'
                ? tr('同步生成的 WebVTT 字幕文件', 'Generated WebVTT subtitle file')
                : (isEn ? `Call sheet · ${title || 'Film'}` : `拍摄通告单 · ${title || '成片'}`)}</b>
              <span>{activeViewerKind === 'vtt'
                ? (isEn ? `${vttCount} timed subtitles` : `共 ${vttCount} 条时间轴字幕`)
                : (isEn ? `${shots.length} shots · ${totalDurationSec || 0}s` : `共 ${shots.length} 镜 · ${totalDurationSec || 0} 秒`)}</span>
              <span className="sp" />
              {activeViewerKind === 'sheet' && onExportMarkdown && (
                <button type="button" className="zw-btn sm" onClick={onExportMarkdown}>
                  <ZwIcon name="download" size={13} />
                  <span>{tr("导出文稿", "Export document")}</span>
                </button>
              )}
              <button type="button" className="zw-ib" onClick={() => setViewerKind('')}>
                <ZwIcon name="x" size={17} />
              </button>
            </div>
            <div className="zw-big-b">
              {activeViewerKind === 'vtt' ? (
                <pre className="u-m0 u-mono u-fs12 u-lh17 u-bg u-bd u-r12 u-p16 u-prewrap">
                  {vttText}
                </pre>
              ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-13)' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--line)', color: 'var(--text-3)', textAlign: 'left' }}>
                      <th className="u-p8-10">{tr("镜号", "Shot")}</th>
                      <th className="u-p8-10">{tr("内容 / 画面说明", "Content / visual")}</th>
                      <th className="u-p8-10">{tr("景别 · 运镜", "Framing · camera")}</th>
                      <th className="u-p8-10">{tr("时长", "Duration")}</th>
                      <th className="u-p8-10">{tr("台词 / 旁白", "Dialogue / VO")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shots.map((s, i) => (
                      <tr key={s.shotNo || i} className="u-bb">
                        <td className="u-p8-10 u-mono">{isEn ? `Shot ${s.shotNo || i + 1}` : `镜 ${s.shotNo || i + 1}`}</td>
                        <td className="u-p8-10">{s.visualPrompt || s.scene || '-'}</td>
                        <td className="u-p8-10 u-c2">{[s.shotType, s.camera].filter(Boolean).join(' · ') || '-'}</td>
                        <td className="u-p8-10 u-mono">{s.durationSec || 5}s</td>
                        <td className="u-p8-10 u-c2">{s.narration || s.dialogue || tr('（无旁白）', '(no voice-over)')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
