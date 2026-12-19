import React, { useEffect, useMemo, useRef, useState } from 'react';
import '../styles/longform.css';
import { ZwIcon } from './Icons.jsx';

import { markStartup } from '../startup-marks.js';

markStartup('longformWorkbenchModule');

// 本地演示长文（不联网、不调用模型）：用于小白零素材预览「粘贴长文 → 切片清单 → 改一段只重做该段」。
// 内容为口播练习稿，不含外部事实断言。
const SAMPLE_ARTICLE = `很多小店老板第一次拍口播，最常问的一句话是：我到底该讲什么。其实答案就在每天的经营里。顾客为什么买、为什么犹豫、为什么回头，这三件事本身就是最真实的口播素材。把顾客最常问的三个问题写下来，每个问题用三句话说清楚：先讲现象，再讲原因，最后给一个今天就能照做的办法。这样一条三十秒左右的口播就有了骨架。
第一段先讲现象。比如有人问，为什么同样的东西，邻居家的店看起来更可信。不要急着报价格，先给顾客一个能马上验证的细节。门头是不是干净，价格牌是不是写清楚了规格，柜台前是不是有人愿意抬头回应。这些细节不需要花钱，却会直接影响顾客愿不愿意停下来听你说完。
第二段讲原因。顾客犹豫通常不是嫌贵，而是不知道买了以后会不会后悔。你可以把退换办法、使用注意事项、适合和不适合的人，提前用三句话讲明白。把丑话说在前面，看起来少了一单，实际上省掉了后面很多解释和争执。信任不是喊出来的，是一次次把话说完整攒出来的。
第三段给办法。拍口播不要一上来就追求完美，先用手机竖屏录三十秒，把一句重点讲透。回看的时候只检查三件事：开头有没有直接说出问题，中间有没有一句具体例子，结尾有没有告诉观众下一步做什么。每一遍只改一个地方，连续改三遍，你就会发现自己的表达比第一遍清楚很多。
如果你想把这件事坚持下去，可以给自己定一个很轻的节奏：每天只准备一个顾客问题，只录三句话，只改一个地方。录完顺手存进同一个文件夹，一周之后回头听一遍，挑出最顺耳的三条再重新拍。这样既不会因为准备太重而放弃，也能慢慢积累出属于自己店铺的口播语气。
最后提醒一句：口播不是背稿子，而是把你会对老顾客说的话，对着镜头再说一遍。可以先对着一位熟客讲，讲顺了再开镜头。镜头不是考官，只是把你说清楚的话多留一份记录。把顾客的问题当成题目，把每天的经营当成答案，内容就会越拍越有底气。

小店口播练习稿，欢迎修改成你自己的门店故事。`;

function toFileUrl(mp4Path, cacheKey) {
  const raw = String(mp4Path || '').trim();
  if (!raw) return '';
  const norm = raw.replace(/\\/g, '/');
  const parts = norm.split('/');
  const drive = parts[0] || '';
  const rest = parts.slice(1).map((seg) => encodeURIComponent(seg)).join('/');
  const base = `file:///${drive}/${rest}`;
  return cacheKey ? `${base}?v=${encodeURIComponent(cacheKey)}` : base;
}

function countChars(text) {
  return String(text || '').replace(/\s+/g, '').length;
}

const REVIEW_LABELS_ZH = { pending_review: '待审校', approved: '已通过', needs_redo: '需重做' };
const REVIEW_LABELS_EN = { pending_review: 'Pending review', approved: 'Approved', needs_redo: 'Needs redo' };

export default function LongformWorkbench({
  open = false,
  language = 'zh-CN',
  appState,
  onClose,
  onShowToast,
}) {
  const en = /^en(-i)?/i.test(String(language || ''));
  const tr = (zh, english) => (en ? english : zh);
  const api = typeof window !== 'undefined' ? window.zaowuAPI : null;
  const [sourceText, setSourceText] = useState('');
  const [title, setTitle] = useState('');
  const [brand, setBrand] = useState('');
  const [langInput, setLangInput] = useState('zh-CN,en-US');
  const [ws, setWs] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [lastRedo, setLastRedo] = useState(null);
  const [exportInfo, setExportInfo] = useState(null);
  const exportRef = useRef(null);
  const chars = useMemo(() => countChars(sourceText), [sourceText]);
  const ffmpegMissing = appState && appState.ffmpeg && appState.ffmpeg.ok === false;

  useEffect(() => {
    if (!open || !ws) return;
    setDrafts((prev) => {
      const next = {};
      for (const c of ws.clips || []) {
        const p = prev[c.id] || {};
        next[c.id] = {
          title: c.title,
          lines: (c.shots || []).map((s) => s.narration || ''),
          reason: p.reason || '',
          reviewer: p.reviewer || (c.review && c.review.reviewer) || '',
          note: p.note || (c.review && c.review.note) || '',
          reviewStatus: p.reviewStatus || (c.review && c.review.status) || 'pending_review',
          reviewDirty: false,
        };
      }
      return next;
    });
  }, [open, ws]);

  if (!open) return null;

  const call = async (name, payload, busyKey, okMsg) => {
    if (!api || typeof api[name] !== 'function') { setError(tr('当前环境缺少长文工作台接口，请使用桌面应用。', 'Longform workbench API is only available in the desktop app.')); return null; }
    setBusy(busyKey); setError(''); setNotice('');
    try {
      const res = await api[name](payload);
      if (!res || res.ok !== true) {
        setError((res && res.error) || tr('操作失败，请重试。', 'Operation failed, please retry.'));
        return null;
      }
      if (okMsg) { setNotice(okMsg); if (onShowToast) onShowToast(okMsg, 'ok'); }
      return res;
    } catch (err) {
      setError(String((err && err.message) || err));
      return null;
    } finally {
      setBusy('');
    }
  };

  const applyState = (res) => {
    if (!res || res.ok !== true) return;
    setWs(res);
  };

  const handleAnalyze = async () => {
    if (chars < 2000) { setError(tr(`还差 ${2000 - chars} 字：请粘贴或导入不少于 2000 字的长文。`, `Need ${2000 - chars} more non-space characters (minimum 2000).`)); return; }
    const res = await call('longformAnalyze', {
      text: sourceText, title, brand, filename: 'inline.txt',
      languages: String(langInput || 'zh-CN').split(',').map((s) => s.trim()).filter(Boolean),
      voiceProfile: 'brand-lock',
    }, 'analyze', tr('切片清单已生成：可逐条改词、合成、审校。', 'Clip list generated: edit, compose and review each clip.'));
    if (res) { applyState(res); setExportInfo(null); setLastRedo(null); }
  };

  const handleFile = async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    try {
      const text = await f.text();
      setSourceText(text);
      setTitle((prev) => prev || f.name.replace(/\.[^.]+$/, ''));
      setNotice(tr(`已导入 ${f.name}（${countChars(text)} 字非空白）`, `Imported ${f.name} (${countChars(text)} non-space chars)`));
      setError('');
    } catch (err) { setError(String((err && err.message) || err)); }
  };

  const updateDraft = (clipId, patch) => setDrafts((prev) => ({ ...prev, [clipId]: { ...(prev[clipId] || {}), ...patch } }));

  const handleComposeAll = async () => {
    if (!ws) return;
    const res = await call('longformCompose', { outDir: ws.outDir }, 'compose', tr('已合成全部未完成或待重做的切片。', 'All pending clips composed.'));
    if (res) applyState(res);
  };

  const handleComposeClip = async (clipId) => {
    if (!ws) return;
    const res = await call('longformCompose', { outDir: ws.outDir, clipIds: [clipId] }, `compose-${clipId}`, tr(`切片 ${clipId} 已合成横竖两版 1080P。`, `Clip ${clipId} composed in both 1080P ratios.`));
    if (res) applyState(res);
  };

  const handleRedo = async (clipId) => {
    if (!ws) return;
    const d = drafts[clipId] || {};
    if (!String(d.reason || '').trim()) { setError(tr('改词重做必须填写理由（会写入审校记录）。', 'A reason is required and will be recorded for review.')); return; }
    const res = await call('longformRedo', {
      outDir: ws.outDir, clipId, reason: d.reason, title: d.title, lines: d.lines,
    }, `redo-${clipId}`, '');
    if (!res) return;
    applyState(res);
    setExportInfo(null);
    setLastRedo(res.redo || null);
    const secs = res.redo ? (res.redo.elapsedMs / 1000).toFixed(1) : '?';
    setNotice(tr(`切片 ${clipId} 已只重做本段（${secs} 秒，横竖双 1080P），其余切片未触碰。`, `Clip ${clipId} recomposed only (${secs}s, both 1080P ratios); other clips untouched.`));
  };

  const handleReview = async (clipId) => {
    if (!ws) return;
    const d = drafts[clipId] || {};
    const res = await call('longformReview', {
      outDir: ws.outDir, clipId, status: d.reviewStatus || 'pending_review', reviewer: d.reviewer || '', note: d.note || '',
    }, `review-${clipId}`, '');
    if (!res) return;
    setExportInfo(null);
    setWs(res);
    setNotice(tr(`切片 ${clipId} 审校结论已保存。`, `Review saved for ${clipId}.`));
  };

  const handleExport = async () => {
    if (!ws) return;
    const res = await call('longformExport', { outDir: ws.outDir }, 'export', '');
    if (!res) return;
    setWs(res);
    setExportInfo(res.export || null);
    setNotice(tr('系列交付包已导出并完成 checksums 自校验。', 'Series delivery pack exported with checksums verified.'));
    setTimeout(() => { try { exportRef.current && exportRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch { /* ignore */ } }, 60);
  };

  const allComposed = Boolean(ws && ws.totals && ws.totals.clips > 0 && ws.totals.composed === ws.totals.clips && ws.totals.stale === 0);
  const labels = en ? REVIEW_LABELS_EN : REVIEW_LABELS_ZH;

  return (
    <div className="zw-lf" data-testid="longform-workbench" data-out-dir={ws ? ws.outDir : ''} data-busy={busy} data-composed-count={ws && ws.totals ? ws.totals.composed : 0} data-clips-count={ws && ws.totals ? ws.totals.clips : 0}>
      <header className="zw-lf-top">
        <div className="zw-lf-brand">
          <b>{tr('造物 · 长文口播切片工作台', 'ZaoWu · Longform Talking-Head Clips')}</b>
          <span>{tr('粘贴长文 → 可编辑切片清单 → 改一段只重做该段 → 横竖双 1080P + 可验交付包', 'Paste a long article → editable clip list → redo one clip only → dual 1080P + verifiable delivery pack')}</span>
        </div>
        <span className="zw-lf-spacer" />
        <button type="button" className="zw-lf-btn is-ghost" onClick={() => onClose && onClose()} data-testid="lf-close-btn">
          <ZwIcon name="x" size={14} />{tr('返回工作台', 'Back to workspace')}
        </button>
      </header>

      <div className="zw-lf-scroll">
        {!ws && (
          <section className="zw-lf-panel zw-lf-input-panel">
            <div className="zw-lf-steps">
              <div className="zw-lf-step"><b>1</b><span>{tr('粘贴或导入 ≥2000 字长文', 'Paste or import a 2000+ character article')}</span></div>
              <div className="zw-lf-step"><b>2</b><span>{tr('生成 3–6 条可编辑切片（每条 3 镜）', 'Generate 3–6 editable clips (3 shots each)')}</span></div>
              <div className="zw-lf-step"><b>3</b><span>{tr('改一段只重做该段，双比例成片', 'Redo one clip only in both ratios')}</span></div>
              <div className="zw-lf-step"><b>4</b><span>{tr('逐条审校 + 导出可验交付包', 'Review each clip + export verifiable pack')}</span></div>
            </div>
            <div className="zw-lf-row">
              <label className="zw-lf-field"><span>{tr('系列标题（选填）', 'Series title (optional)')}</span>
                <input type="text" className="zw-lf-input" data-testid="lf-title-input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={60} placeholder={tr('例如：小店口播练习课', 'e.g. Shop talking-head practice')} />
              </label>
              <label className="zw-lf-field"><span>{tr('品牌 / 门店名（选填）', 'Brand / shop name (optional)')}</span>
                <input type="text" className="zw-lf-input" data-testid="lf-brand-input" value={brand} onChange={(e) => setBrand(e.target.value)} maxLength={40} placeholder={tr('例如：邻街小店', 'e.g. Corner Shop')} />
              </label>
              <label className="zw-lf-field"><span>{tr('字幕语言（逗号分隔；非中文 sidecar 用清单中的对应语言行，不机翻）', 'Subtitle languages (comma separated; no machine translation)')}</span>
                <input type="text" className="zw-lf-input" data-testid="lf-languages-input" value={langInput} onChange={(e) => setLangInput(e.target.value)} maxLength={120} />
              </label>
            </div>
            <textarea
              className="zw-lf-textarea" data-testid="lf-source-input" value={sourceText}
              onChange={(e) => { setSourceText(e.target.value); setError(''); }}
              placeholder={tr('在这里粘贴 ≥2000 字中文长文（也支持导入 .txt / .md / .html）。本工作台不调用模型、不联网。', 'Paste your 2000+ character article here (.txt / .md / .html import also supported). No model calls, no network.')}
              aria-label={tr('长文原文', 'Longform source text')}
            />
            <div className="zw-lf-row zw-lf-actions-row">
              <span className={`zw-lf-counter${chars >= 2000 ? ' is-ok' : ''}`} data-testid="lf-char-count">{tr('非空白字数：', 'Non-space characters: ')}<b>{chars}</b> / 2000</span>
              <input type="file" accept=".txt,.md,.markdown,.html,.htm,text/plain,text/markdown,text/html" className="zw-lf-file" data-testid="lf-file-input" onChange={handleFile} aria-label={tr('导入长文文件', 'Import article file')} />
              <button type="button" className="zw-lf-btn" data-testid="lf-sample-btn" disabled={Boolean(busy)} onClick={() => { setSourceText(SAMPLE_ARTICLE); setTitle((p) => p || '小店口播练习课'); setBrand((p) => p || '邻街小店'); setNotice(tr('已填入本地示例长文（约 1200 字？请核对字数，不足会自动提示）。', 'Local sample article filled.')); setError(''); }}>{tr('填入本地示例长文', 'Fill local sample')}</button>
              <span className="zw-lf-spacer" />
              <button type="button" className="zw-lf-btn is-primary" data-testid="lf-analyze-btn" disabled={Boolean(busy) || chars < 2000} onClick={handleAnalyze}>
                <ZwIcon name="sparkles" size={14} />{busy === 'analyze' ? tr('正在生成切片清单…', 'Building clip list…') : tr('生成可编辑切片清单', 'Generate editable clip list')}
              </button>
            </div>
            {ffmpegMissing && <div className="zw-lf-warn" data-testid="lf-ffmpeg-warning">{tr('当前未检测到 FFmpeg：仍可生成与编辑切片清单，合成前请先在设置里完成一键配置。', 'FFmpeg is not detected: you can still analyze/edit the list; configure FFmpeg before composing.')}</div>}
          </section>
        )}

        {ws && (
          <>
            <section className="zw-lf-panel zw-lf-series-head" data-testid="lf-series-head">
              <div className="zw-lf-series-title">
                <p className="zw-lf-kicker">{tr('切片清单 · 每条 3 镜 · 改一段只重做该段', 'Clip list · 3 shots per clip · redo one clip only')}</p>
                <h1>{ws.title}</h1>
                <p className="zw-lf-sub">{tr('原文 ', 'Source ')}<b>{ws.source && ws.source.chars}</b>{tr(' 字', ' chars')} · <b>{ws.totals.clips}</b>{tr(' 条切片', ' clips')} · {tr('语言 ', 'Languages ')}{(ws.languages || []).join(' / ')} · {tr('音色锁定 ', 'Voice lock ')}<b>{ws.voiceProfile || 'brand-lock'}</b> · {tr('已合成 ', 'Composed ')}<b>{ws.totals.composed}/{ws.totals.clips}</b>{ws.totals.stale > 0 ? ` · ${tr('待重做 ', 'Needs redo ')}${ws.totals.stale}` : ''}</p>
              </div>
              <div className="zw-lf-head-actions">
                <button type="button" className="zw-lf-btn" data-testid="lf-new-btn" disabled={Boolean(busy)} onClick={() => { setWs(null); setExportInfo(null); setLastRedo(null); setError(''); setNotice(''); }}>{tr('重新粘贴长文', 'New article')}</button>
                <button type="button" className="zw-lf-btn" data-testid="lf-compose-all-btn" disabled={Boolean(busy) || allComposed} onClick={handleComposeAll}>
                  {busy === 'compose' ? tr('正在合成未完成切片…', 'Composing pending clips…') : tr('合成全部未完成/待重做切片', 'Compose all pending clips')}
                </button>
                <button type="button" className="zw-lf-btn is-primary" data-testid="lf-export-btn" disabled={Boolean(busy) || !allComposed} onClick={handleExport} title={allComposed ? '' : tr('需全部切片合成完成且审校后导出', 'All clips must be composed and reviewed before export')}>
                  {busy === 'export' ? tr('正在导出并校验…', 'Exporting & verifying…') : tr('导出系列交付包（含审校记录+checksums）', 'Export delivery pack (review + checksums)')}
                </button>
              </div>
            </section>

            {(ws.clips || []).map((c) => {
              const d = drafts[c.id] || { title: c.title, lines: c.shots.map((s) => s.narration), reason: '', reviewer: '', note: '', reviewStatus: 'pending_review' };
              const badge = c.composed ? (c.review && c.review.status === 'approved' ? tr('已合成 · 审校通过', 'Composed · Approved') : tr('已合成 · 待审校', 'Composed · Pending review')) : (c.stale ? tr('词已改 · 待重做', 'Edited · Needs redo') : tr('待合成', 'Not composed'));
              return (
                <section key={c.id} className={`zw-lf-panel zw-lf-clip${c.composed ? ' is-composed' : ''}${c.stale ? ' is-stale' : ''}`} data-testid={`lf-clip-card-${c.id}`} data-clip-id={c.id} data-composed={c.composed ? 'true' : 'false'} data-stale={c.stale ? 'true' : 'false'} data-fingerprint={c.fingerprint} data-review={c.review ? c.review.status : 'pending_review'}>
                  <div className="zw-lf-clip-head">
                    <div className="zw-lf-clip-index">{c.index}</div>
                    <div className="zw-lf-clip-title-wrap">
                      <input type="text" className="zw-lf-input zw-lf-clip-title" data-testid={`lf-clip-title-${c.id}`} value={d.title || ''} maxLength={40} onChange={(e) => updateDraft(c.id, { title: e.target.value })} aria-label={tr('切片标题', 'Clip title')} />
                      <small>{tr('指纹 ', 'Fingerprint ')}<code>{String(c.fingerprint).slice(0, 12)}</code> · {tr('第 ', 'rev ')}{c.revision || 1}{tr(' 版', '')} · {badge}</small>
                    </div>
                    <span className={`zw-lf-badge${c.composed ? (c.review && c.review.status === 'approved' ? ' is-ok' : '') : ' is-warn'}`}>{labels[c.review ? c.review.status : 'pending_review']}</span>
                  </div>

                  <div className="zw-lf-shots">
                    {(c.shots || []).map((s, i) => (
                      <label key={s.shotNo} className="zw-lf-shot">
                        <span className="zw-lf-shot-tag">{tr('第 ', 'Shot ')}{s.shotNo}{tr(' 镜', '')} · {s.role}</span>
                        <textarea className="zw-lf-textarea is-shot" data-testid={`lf-line-${c.id}-${s.shotNo}`} value={(d.lines && d.lines[i]) || ''} rows={2}
                          onChange={(e) => { const lines = (d.lines || ['', '', '']).slice(); lines[i] = e.target.value; updateDraft(c.id, { lines }); }}
                          aria-label={tr(`切片 ${c.id} 第 ${s.shotNo} 镜口播词`, `Clip ${c.id} shot ${s.shotNo} narration`)} />
                        <small className="zw-lf-subtitle-preview">{tr('字幕：', 'Subtitle: ')}{s.subtitle}</small>
                      </label>
                    ))}
                  </div>

                  <div className="zw-lf-row zw-lf-edit-row">
                    <label className="zw-lf-field zw-lf-grow"><span>{tr('改词理由（必填，写入审校记录）', 'Reason for edit (required, recorded)')}</span>
                      <input type="text" className="zw-lf-input" data-testid={`lf-reason-${c.id}`} value={d.reason || ''} maxLength={120} onChange={(e) => updateDraft(c.id, { reason: e.target.value })} placeholder={tr('例如：第二句太长，改短更像人话', 'e.g. shorten shot 2 for spoken flow')} />
                    </label>
                    <button type="button" className="zw-lf-btn is-primary" data-testid={`lf-redo-btn-${c.id}`} disabled={Boolean(busy) || !String(d.reason || '').trim()} onClick={() => handleRedo(c.id)}>
                      {busy === `redo-${c.id}` ? tr('正在仅重做此段（横竖两版）…', 'Redoing this clip only (both ratios)…') : tr('改词并仅重做此段', 'Save & redo this clip only')}
                    </button>
                    {!c.composed && (
                      <button type="button" className="zw-lf-btn" data-testid={`lf-compose-btn-${c.id}`} disabled={Boolean(busy)} onClick={() => handleComposeClip(c.id)}>
                        {busy === `compose-${c.id}` ? tr('正在合成此段…', 'Composing…') : (c.stale ? tr('重做此段', 'Redo this clip') : tr('合成此段', 'Compose this clip'))}
                      </button>
                    )}
                  </div>

                  {c.composed && c.videos && Object.keys(c.videos).length > 0 ? (
                    <div className="zw-lf-videos">
                      {['16:9', '9:16'].map((ratio) => {
                        const v = c.videos[ratio];
                        if (!v) return null;
                        const ratioKey = ratio.replace(':', 'x');
                        const url = toFileUrl(v.mp4Path, `${v.sha256 ? v.sha256.slice(0, 12) : ''}-${v.bytes}`);
                        const poster = v.posterPath ? toFileUrl(v.posterPath, v.sha256 ? v.sha256.slice(0, 12) : '') : '';
                        return (
                          <div key={ratio} className={`zw-lf-video-card is-${ratioKey}`} data-testid={`lf-video-card-${c.id}-${ratioKey}`}>
                            <div className="zw-lf-video-frame">
                              <video controls preload="metadata" poster={poster} src={url} data-testid={`lf-video-${c.id}-${ratioKey}`} data-sha={v.sha256 || ''} data-width={v.width} data-height={v.height} data-duration={v.durationSec} />
                            </div>
                            <div className="zw-lf-video-meta">
                              <b>{ratio === '16:9' ? tr('横屏 16:9', 'Landscape 16:9') : tr('竖屏 9:16', 'Portrait 9:16')} · {v.width}×{v.height}</b>
                              <span>{Number(v.durationSec || 0).toFixed(2)}s · {Math.round((v.bytes || 0) / 1024)} KB{v.ratioMs ? ` · ${(v.ratioMs / 1000).toFixed(1)}s` : ''}</span>
                              <small>SHA-256 {String(v.sha256 || '').slice(0, 12)}… · {tr('字幕 ', 'Subs ')}{(v.subtitleFiles || []).join(', ')}</small>
                            </div>
                          </div>
                        );
                      })}
                      <div className="zw-lf-voice-line" data-testid={`lf-voice-${c.id}`}>
                        {tr('音色锁定：', 'Voice lock: ')}<b>{c.voiceLock && c.voiceLock.voiceId ? c.voiceLock.voiceId : (ws.voiceProfile || 'brand-lock')}</b>
                        {c.voiceLock ? ` · ${tr('全段一致', 'consistent')}=${c.voiceLock.consistent ? 'true' : 'false'}` : ''}
                        {' · '}{tr('字幕语言：', 'Subtitle languages: ')}{(c.subtitleLanguages || ['zh-CN']).join(' / ')}
                        {c.ratioTimingsMs ? ` · ${tr('本次横/竖耗时 ', 'ratio ms ')}${Number(c.ratioTimingsMs['16:9'] || 0)}ms / ${Number(c.ratioTimingsMs['9:16'] || 0)}ms` : ''}
                      </div>
                    </div>
                  ) : (
                    <div className="zw-lf-empty-videos" data-testid={`lf-video-empty-${c.id}`}>{c.stale ? tr('本段词语已改动，当前成片是旧版：点击「重做此段」只重做本段横竖两版 1080P。', 'This clip was edited; its videos are stale. Click redo to rebuild only this clip.') : tr('尚未合成：点击「合成此段」或上方「合成全部未完成/待重做切片」。', 'Not composed yet: compose this clip or all pending clips.')}</div>
                  )}

                  <div className="zw-lf-review">
                    <span className="zw-lf-review-label"><ZwIcon name="shield-check" size={13} />{tr('逐条审校台', 'Per-clip review')}</span>
                    <select className="zw-lf-select" data-testid={`lf-review-status-${c.id}`} value={d.reviewStatus || 'pending_review'} onChange={(e) => updateDraft(c.id, { reviewStatus: e.target.value, reviewDirty: true })} aria-label={tr('审校状态', 'Review status')}>
                      <option value="pending_review">{labels.pending_review}</option>
                      <option value="approved">{labels.approved}</option>
                      <option value="needs_redo">{labels.needs_redo}</option>
                    </select>
                    <input type="text" className="zw-lf-input" data-testid={`lf-reviewer-${c.id}`} value={d.reviewer || ''} maxLength={40} placeholder={tr('审校人', 'Reviewer')} onChange={(e) => updateDraft(c.id, { reviewer: e.target.value })} aria-label={tr('审校人', 'Reviewer')} />
                    <input type="text" className="zw-lf-input zw-lf-grow" data-testid={`lf-review-note-${c.id}`} value={d.note || ''} maxLength={200} placeholder={tr('审校意见（需重做时必填）', 'Review note (required for needs redo)')} onChange={(e) => updateDraft(c.id, { note: e.target.value })} aria-label={tr('审校意见', 'Review note')} />
                    <button type="button" className="zw-lf-btn is-sm" data-testid={`lf-review-btn-${c.id}`} disabled={Boolean(busy)} onClick={() => handleReview(c.id)}>
                      {busy === `review-${c.id}` ? tr('保存中…', 'Saving…') : tr('保存审校', 'Save review')}
                    </button>
                  </div>
                  <div className="zw-lf-review-meta" data-testid={`lf-review-meta-${c.id}`}>
                    {tr('当前已保存：', 'Saved: ')}{labels[c.review && c.review.status ? c.review.status : 'pending_review']}
                    {c.review && c.review.reviewer ? ` · ${tr('审校人 ', 'by ')}${c.review.reviewer}` : ''}
                    {c.review && c.review.updatedAt ? ` · ${c.review.updatedAt}` : ''}
                    {c.review && c.review.note ? ` · ${c.review.note}` : ''}
                  </div>
                </section>
              );
            })}

            {lastRedo && (
              <section className="zw-lf-panel zw-lf-redo-summary" data-testid="lf-redo-summary" data-clip={lastRedo.clipId} data-elapsed-ms={lastRedo.elapsedMs} data-changed={JSON.stringify(lastRedo.changedFields || [])}>
                <b>{tr('本次只重做 ', 'Last redo: ')}{lastRedo.clipId}</b>
                <span>{tr('耗时 ', 'elapsed ')}<b>{Number(lastRedo.elapsedMs || 0)} ms</b>{lastRedo.ratioTimingsMs ? `（16:9 ${Number(lastRedo.ratioTimingsMs['16:9'] || 0)} ms / 9:16 ${Number(lastRedo.ratioTimingsMs['9:16'] || 0)} ms）` : ''} · {tr('改动字段：', 'changed: ')}{(lastRedo.changedFields || []).join(', ')} · {tr('理由：', 'reason: ')}{lastRedo.reason}</span>
              </section>
            )}

            {exportInfo && (
              <section ref={exportRef} className="zw-lf-panel zw-lf-export-result" data-testid="lf-export-result" data-zip-path={exportInfo.zipPath} data-checksum-ok={exportInfo.checksumOk ? 'true' : 'false'} data-checked-count={exportInfo.checkedCount} data-checksum-lines={exportInfo.checksumLines} data-zip-sha256={exportInfo.zipSha256}>
                <h2><ZwIcon name="circle-check" size={16} />{tr('系列交付包已导出并通过自校验', 'Series delivery pack exported & verified')}</h2>
                <div className="zw-lf-export-grid">
                  <div><span>{tr('交付 ZIP', 'Delivery ZIP')}</span><code data-testid="lf-export-zip-path">{exportInfo.zipPath}</code></div>
                  <div><span>{tr('checksums 自校验', 'Checksums verify')}</span><b data-testid="lf-export-checksum-line">{exportInfo.checksumOk ? tr('通过', 'PASS') : tr('失败', 'FAIL')} · {exportInfo.checkedCount}/{exportInfo.checksumLines}</b></div>
                  <div><span>{tr('审校汇总', 'Review totals')}</span><b>{tr('待审校 ', 'pending ')}{exportInfo.reviewTotals ? exportInfo.reviewTotals.pending : '?'} · {tr('已通过 ', 'approved ')}{exportInfo.reviewTotals ? exportInfo.reviewTotals.approved : '?'} · {tr('需重做 ', 'needs redo ')}{exportInfo.reviewTotals ? (exportInfo.reviewTotals.needs_redo || 0) : '?'}</b></div>
                  <div><span>ZIP SHA-256</span><code>{String(exportInfo.zipSha256 || '').slice(0, 32)}…</code></div>
                  <div><span>{tr('包内文件', 'Files in pack')}</span><b>{exportInfo.filesCount}{tr(' 个（含 review-log.json / acceptance-report.html / checksums.txt）', ' files (with review-log, report, checksums)')}</b></div>
                </div>
                <div className="zw-lf-row">
                  <button type="button" className="zw-lf-btn is-sm" data-testid="lf-export-open-btn" onClick={() => api && api.showInFolder && api.showInFolder(exportInfo.zipPath)}>{tr('打开交付包所在目录', 'Show delivery folder')}</button>
                  <span className="zw-lf-spacer" />
                  <small>{tr('导出前确保全部切片已合成且当前；审校记录按切片指纹绑定，改词重做后会自动回到待审校。', 'All clips must be current; reviews are bound to clip fingerprints and reset after edits.')}</small>
                </div>
              </section>
            )}
          </>
        )}

        {error && <div className="zw-lf-error" data-testid="lf-error" role="alert">{error}</div>}
        {notice && <div className="zw-lf-notice" data-testid="lf-notice">{notice}</div>}
      </div>
    </div>
  );
}
