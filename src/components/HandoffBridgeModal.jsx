import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ZwIcon } from './Icons.jsx';
import { usePresence } from '../hooks/usePresence.js';

const TARGET_OPTIONS = [
  {
    id: 'chatgpt-web',
    title: 'ChatGPT Plus / Pro 网页生图',
    subtitle: 'chatgpt.com',
    capabilities: ['图片', '设计参考'],
    icon: 'sparkles',
    officialUrl: 'https://chatgpt.com/',
  },
  {
    id: 'google-flow',
    title: 'Google Flow / Gemini 生图生视频',
    subtitle: 'labs.google/fx/tools/flow',
    capabilities: ['图片', '视频'],
    icon: 'video',
    officialUrl: 'https://labs.google/fx/tools/flow',
  },
];

const SUPPORTED_EXT_HINT = '.png / .jpg / .jpeg / .webp / .mp4 / .mov / .webm / .svg';

function buildStructuredPromptPreview({
  prompt = '',
  style = '',
  aspectRatio = '',
  characterAnchor = '',
  negativePrompt = '',
  brandTokensSummary = '',
}) {
  const sections = [];
  if (String(prompt || '').trim()) sections.push(`[核心画面指令]\n${String(prompt).trim()}`);
  if (String(characterAnchor || '').trim()) sections.push(`[角色锁角一致性要求]\n${String(characterAnchor).trim()}`);
  if (String(style || '').trim()) sections.push(`[画风与视觉风格]\n${String(style).trim()}`);
  if (String(brandTokensSummary || '').trim()) sections.push(`[品牌设计系统约束]\n${String(brandTokensSummary).trim()}`);
  if (String(aspectRatio || '').trim()) sections.push(`[画幅比例] ${String(aspectRatio).trim()}`);
  if (String(negativePrompt || '').trim()) sections.push(`[规避项] ${String(negativePrompt).trim()}`);
  return sections.join('\n\n');
}

function getFileBaseName(filePath) {
  const str = String(filePath || '');
  const parts = str.split(/[\\/]/);
  return parts[parts.length - 1] || str;
}

export default function HandoffBridgeModal({
  open = false,
  initialTarget = 'chatgpt-web',
  boardId = '',
  cardId = '',
  cardTitle = '',
  artifactId = '',
  prompt = '',
  style = '',
  aspectRatio = '',
  characterAnchor = '',
  negativePrompt = '',
  brandTokensSummary = '',
  refImagePaths = [],
  onClose,
  onPrepare,
  onIngestFile,
  onIngestClipboard,
  onOpenWatchDir,
  onGetHandoff,
  onCancel,
  onIngested,
}) {
  const { mounted, state } = usePresence(open, 170);
  const titleId = useId();
  const fileInputRef = useRef(null);

  const [selectedTarget, setSelectedTarget] = useState(initialTarget || 'chatgpt-web');
  const [handoff, setHandoff] = useState(null);
  const [busyAction, setBusyAction] = useState('');
  const [copied, setCopied] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [ingestResult, setIngestResult] = useState(null);

  const previewPrompt = useMemo(
    () => (handoff?.promptText || buildStructuredPromptPreview({
      prompt,
      style,
      aspectRatio,
      characterAnchor,
      negativePrompt,
      brandTokensSummary,
    })),
    [handoff?.promptText, prompt, style, aspectRatio, characterAnchor, negativePrompt, brandTokensSummary],
  );

  const displayRefs = useMemo(
    () => (handoff?.refFiles?.length ? handoff.refFiles : (Array.isArray(refImagePaths) ? refImagePaths : [])),
    [handoff?.refFiles, refImagePaths],
  );

  useEffect(() => {
    if (!open) return;
    setSelectedTarget(initialTarget || 'chatgpt-web');
    setErrorMsg('');
    setCopied(false);
    setDragOver(false);
  }, [open, initialTarget]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  const queryHandoff = useCallback(async (id) => {
    if (!id) return null;
    if (typeof onGetHandoff === 'function') return onGetHandoff(id);
    if (window.zaowuAPI?.handoffGet) return window.zaowuAPI.handoffGet(id);
    return null;
  }, [onGetHandoff]);

  useEffect(() => {
    if (!open || !handoff?.id || handoff.status !== 'waiting') return undefined;
    let alive = true;
    const timer = setInterval(async () => {
      try {
        const res = await queryHandoff(handoff.id);
        if (!alive || !res?.ok || !res.handoff) return;
        setHandoff(res.handoff);
        if (res.handoff.status === 'ingested' && res.handoff.ingestedAssets?.length) {
          const latest = res.handoff.ingestedAssets[res.handoff.ingestedAssets.length - 1];
          const result = {
            ok: true,
            assetPath: latest.assetPath,
            sha256: latest.sha256,
            boundCardId: res.handoff.cardId,
            deduped: false,
          };
          setIngestResult(result);
          onIngested?.(result);
        }
      } catch {
        // 轮询失败保持静默，等待下次周期
      }
    }, 800);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [open, handoff?.id, handoff?.status, queryHandoff, onIngested]);

  const handleCopyPrompt = useCallback(async () => {
    if (!previewPrompt) return;
    try {
      await navigator.clipboard.writeText(previewPrompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setErrorMsg('无法写入系统剪贴板，请手动选中复制 Prompt。');
    }
  }, [previewPrompt]);

  const handlePrepare = useCallback(async (openBrowser = true) => {
    setBusyAction('prepare');
    setErrorMsg('');
    setIngestResult(null);
    const payload = {
      target: selectedTarget,
      boardId,
      cardId,
      artifactId,
      prompt,
      style,
      aspectRatio,
      characterAnchor,
      negativePrompt,
      brandTokensSummary,
      refImagePaths,
      openBrowser,
    };
    try {
      const fn = typeof onPrepare === 'function'
        ? onPrepare
        : window.zaowuAPI?.handoffPrepare;
      if (!fn) {
        setErrorMsg('当前环境未连接主进程接力服务（handoff:prepare）。');
        return;
      }
      const res = await fn(payload);
      if (!res?.ok || !res.handoff) {
        setErrorMsg(res?.error || '创建外部网页接力任务失败');
        return;
      }
      setHandoff(res.handoff);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      setErrorMsg(String(err?.message || err || '准备接力任务失败'));
    } finally {
      setBusyAction('');
    }
  }, [
    selectedTarget,
    boardId,
    cardId,
    artifactId,
    prompt,
    style,
    aspectRatio,
    characterAnchor,
    negativePrompt,
    brandTokensSummary,
    refImagePaths,
    onPrepare,
  ]);

  const ensureActiveHandoff = useCallback(async () => {
    if (handoff?.id) return handoff;
    const fn = typeof onPrepare === 'function'
      ? onPrepare
      : window.zaowuAPI?.handoffPrepare;
    if (!fn) {
      setErrorMsg('当前环境未连接主进程接力服务。');
      return null;
    }
    const res = await fn({
      target: selectedTarget,
      boardId,
      cardId,
      artifactId,
      prompt,
      style,
      aspectRatio,
      characterAnchor,
      negativePrompt,
      brandTokensSummary,
      refImagePaths,
      openBrowser: false,
    });
    if (!res?.ok || !res.handoff) {
      setErrorMsg(res?.error || '初始化回流任务失败');
      return null;
    }
    setHandoff(res.handoff);
    return res.handoff;
  }, [
    handoff,
    selectedTarget,
    boardId,
    cardId,
    artifactId,
    prompt,
    style,
    aspectRatio,
    characterAnchor,
    negativePrompt,
    brandTokensSummary,
    refImagePaths,
    onPrepare,
  ]);

  const handleIngestDroppedFile = useCallback(async (file) => {
    if (!file) return;
    setBusyAction('ingest-file');
    setErrorMsg('');
    try {
      const active = await ensureActiveHandoff();
      if (!active) return;

      const filePath = file.path || '';
      if (filePath) {
        const fn = typeof onIngestFile === 'function'
          ? onIngestFile
          : window.zaowuAPI?.handoffIngestFile;
        if (!fn) {
          setErrorMsg('当前环境未连接文件回流通道（handoff:ingestFile）。');
          return;
        }
        const res = await fn({ handoffId: active.id, filePath });
        if (!res?.ok) {
          setErrorMsg(res?.error || '文件回流失败');
          return;
        }
        setIngestResult(res);
        setHandoff((prev) => (prev ? { ...prev, status: 'ingested' } : prev));
        onIngested?.(res);
        return;
      }

      const clipFn = typeof onIngestClipboard === 'function'
        ? onIngestClipboard
        : window.zaowuAPI?.handoffIngestClipboard;
      if (!clipFn) {
        setErrorMsg('无法获取本地文件路径，请直接将文件保存到回流目录。');
        return;
      }
      const extMatch = /\.([a-z0-9]+)$/i.exec(file.name || '');
      const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : '.png';
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
      const res = await clipFn({
        handoffId: active.id,
        imageBuffer: btoa(binary),
        ext,
      });
      if (!res?.ok) {
        setErrorMsg(res?.error || '拖入文件回流失败');
        return;
      }
      setIngestResult(res);
      setHandoff((prev) => (prev ? { ...prev, status: 'ingested' } : prev));
      onIngested?.(res);
    } catch (err) {
      setErrorMsg(String(err?.message || err || '文件回流失败'));
    } finally {
      setBusyAction('');
    }
  }, [ensureActiveHandoff, onIngestFile, onIngestClipboard, onIngested]);

  const handleClipboardIngest = useCallback(async () => {
    setBusyAction('ingest-clipboard');
    setErrorMsg('');
    try {
      const active = await ensureActiveHandoff();
      if (!active) return;
      const fn = typeof onIngestClipboard === 'function'
        ? onIngestClipboard
        : window.zaowuAPI?.handoffIngestClipboard;
      if (!fn) {
        setErrorMsg('当前环境未连接剪贴板回流通道（handoff:ingestClipboard）。');
        return;
      }
      const res = await fn({ handoffId: active.id, ext: '.png' });
      if (!res?.ok) {
        setErrorMsg(res?.error || '剪贴板中没有可回流的图片，请先在官方网页复制图片。');
        return;
      }
      setIngestResult(res);
      setHandoff((prev) => (prev ? { ...prev, status: 'ingested' } : prev));
      onIngested?.(res);
    } catch (err) {
      setErrorMsg(String(err?.message || err || '读取剪贴板图片失败'));
    } finally {
      setBusyAction('');
    }
  }, [ensureActiveHandoff, onIngestClipboard, onIngested]);

  const handleOpenDir = useCallback(async (kind = 'watch') => {
    if (!handoff?.id) return;
    setErrorMsg('');
    try {
      const fn = typeof onOpenWatchDir === 'function'
        ? onOpenWatchDir
        : window.zaowuAPI?.handoffOpenWatchDir;
      if (!fn) {
        setErrorMsg('当前环境不支持直接打开系统文件夹。');
        return;
      }
      const res = await fn({ handoffId: handoff.id, kind });
      if (res && !res.ok) {
        setErrorMsg(res.error || '打开文件夹失败');
      }
    } catch (err) {
      setErrorMsg(String(err?.message || err || '打开文件夹失败'));
    }
  }, [handoff?.id, onOpenWatchDir]);

  const handleCancelHandoff = useCallback(async () => {
    if (!handoff?.id) return;
    try {
      const fn = typeof onCancel === 'function'
        ? onCancel
        : window.zaowuAPI?.handoffCancel;
      if (fn) {
        const res = await fn({ handoffId: handoff.id });
        if (res?.ok && res.handoff) setHandoff(res.handoff);
      }
    } catch {
      // 忽略取消异常
    }
  }, [handoff?.id, onCancel]);

  if (!mounted) return null;

  const isIngested = handoff?.status === 'ingested' || Boolean(ingestResult?.ok);
  const isWaiting = handoff?.status === 'waiting' && !isIngested;

  return (
    <div
      className="zw-ov is-top"
      data-state={state}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={() => onClose?.()}
    >
      <div
        className="zw-big"
        data-state={state}
        style={{ width: 'min(740px, 94vw)', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="zw-big-h">
          <ZwIcon name="external-link" size={17} />
          <b id={titleId}>合规双轨 · 外部网页会员接力</b>
          {(cardTitle || cardId) && (
            <span
              className="zw-mono"
              style={{
                marginLeft: 8,
                fontSize: 'var(--fs-11)',
                color: 'var(--text-3)',
                background: 'var(--surface-2)',
                padding: '2px 8px',
                borderRadius: 'var(--r-pill)',
              }}
            >
              {cardTitle || cardId}
            </span>
          )}
          <span className="sp" />
          <button type="button" className="zw-ib" aria-label="关闭弹窗" onClick={() => onClose?.()}>
            <ZwIcon name="x" size={17} />
          </button>
        </div>

        <div className="zw-big-b" style={{ display: 'grid', gap: 14, overflowY: 'auto', padding: 18 }}>
          <div
            style={{
              display: 'flex',
              gap: 10,
              alignItems: 'flex-start',
              padding: '10px 12px',
              borderRadius: 'var(--r-md)',
              background: 'var(--accent-soft)',
              border: '1px solid var(--accent-ring)',
              fontSize: 'var(--fs-12)',
              color: 'var(--text-2)',
              lineHeight: 1.55,
            }}
          >
            <ZwIcon name="shield-check" size={16} className="u-shrink0" />
            <span>
              合规轨道 B：造物仅通过系统默认浏览器打开官方网页、复制结构化 Prompt 并准备锁角参考图目录。
              不会读取任何网页登录态或发起非官方请求；生成后保存到回流目录、拖入下方落区或复制图片即可自动绑定原卡片。
            </span>
          </div>

          <section style={{ display: 'grid', gap: 8 }}>
            <div style={{ fontSize: 'var(--fs-12)', fontWeight: 600, color: 'var(--text)' }}>
              1. 选择外部官方网页目标
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
              {TARGET_OPTIONS.map((opt) => {
                const active = selectedTarget === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setSelectedTarget(opt.id)}
                    style={{
                      textAlign: 'left',
                      display: 'grid',
                      gap: 6,
                      padding: '12px 14px',
                      borderRadius: 'var(--r-md)',
                      cursor: 'pointer',
                      border: `1px solid ${active ? 'var(--accent)' : 'var(--line-strong)'}`,
                      background: active ? 'var(--accent-soft)' : 'var(--surface)',
                      color: 'var(--text)',
                      transition: 'border-color 160ms ease, background 160ms ease',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <ZwIcon name={opt.icon} size={15} />
                      <b style={{ fontSize: 'var(--fs-13)' }}>{opt.title}</b>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span className="zw-mono" style={{ fontSize: 'var(--fs-11)', color: 'var(--text-3)' }}>
                        {opt.subtitle}
                      </span>
                      {opt.capabilities.map((cap) => (
                        <span
                          key={cap}
                          style={{
                            fontSize: 'var(--fs-11)',
                            color: active ? 'var(--accent)' : 'var(--text-2)',
                            background: 'var(--surface-2)',
                            padding: '1px 6px',
                            borderRadius: 'var(--r-sm)',
                          }}
                        >
                          {cap}
                        </span>
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          <section style={{ display: 'grid', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 'var(--fs-12)', fontWeight: 600, color: 'var(--text)' }}>
                2. 结构化 Prompt（含锁角与品牌约束）
              </span>
              <button type="button" className="zw-btn sm" onClick={handleCopyPrompt} disabled={!previewPrompt}>
                <ZwIcon name={copied ? 'check' : 'copy'} size={13} />
                <span>{copied ? '已复制' : '一键复制'}</span>
              </button>
            </div>
            <pre
              className="zw-mono"
              style={{
                margin: 0,
                padding: '10px 12px',
                borderRadius: 'var(--r-md)',
                background: 'var(--surface-2)',
                border: '1px solid var(--line)',
                fontSize: 'var(--fs-12)',
                color: 'var(--text)',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                maxHeight: 150,
                overflowY: 'auto',
                lineHeight: 1.55,
              }}
            >
              {previewPrompt || '暂无可复制的画面指令。'}
            </pre>
          </section>

          <section style={{ display: 'grid', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 'var(--fs-12)', fontWeight: 600, color: 'var(--text)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <ZwIcon name="lock" size={13} />
                <span>锁角参考图 ({displayRefs.length})</span>
              </span>
              {handoff?.refsDir && (
                <button type="button" className="zw-btn sm ghost" onClick={() => handleOpenDir('refs')}>
                  <ZwIcon name="folder-open" size={13} />
                  <span>打开参考图目录</span>
                </button>
              )}
            </div>
            {displayRefs.length === 0 ? (
              <div style={{ fontSize: 'var(--fs-12)', color: 'var(--text-3)' }}>
                未附加参考图；如需保持角色一致性，可先在卡片中绑定角色三视图或参考图。
              </div>
            ) : (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {displayRefs.map((refPath) => (
                  <div
                    key={refPath}
                    title={refPath}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '5px 10px',
                      borderRadius: 'var(--r-sm)',
                      background: 'var(--surface-2)',
                      border: '1px solid var(--line)',
                      fontSize: 'var(--fs-12)',
                      color: 'var(--text-2)',
                    }}
                  >
                    <ZwIcon name="image" size={13} />
                    <span className="zw-mono">{getFileBaseName(refPath)}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <button
              type="button"
              className="zw-btn pri"
              disabled={busyAction === 'prepare'}
              onClick={() => handlePrepare(true)}
            >
              <ZwIcon name={busyAction === 'prepare' ? 'loader-circle' : 'external-link'} size={14} />
              <span>{handoff ? '重新复制并打开官方网页' : '复制 Prompt 并打开官方网页'}</span>
            </button>
            <button
              type="button"
              className="zw-btn"
              disabled={!handoff?.watchDir}
              onClick={() => handleOpenDir('watch')}
            >
              <ZwIcon name="folder-open" size={14} />
              <span>打开回流文件夹</span>
            </button>
            <button
              type="button"
              className="zw-btn ok"
              disabled={busyAction === 'ingest-clipboard'}
              onClick={handleClipboardIngest}
            >
              <ZwIcon name={busyAction === 'ingest-clipboard' ? 'loader-circle' : 'clipboard-check'} size={14} />
              <span>读取剪贴板图片回流</span>
            </button>
            {isWaiting && (
              <button type="button" className="zw-btn sm ghost" onClick={handleCancelHandoff}>
                <ZwIcon name="circle-x" size={13} />
                <span>停止监听</span>
              </button>
            )}
          </div>

          <section
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const file = e.dataTransfer?.files?.[0];
              if (file) void handleIngestDroppedFile(file);
            }}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            style={{
              display: 'grid',
              placeItems: 'center',
              gap: 6,
              padding: '20px 16px',
              borderRadius: 'var(--r-lg)',
              border: `1.5px dashed ${dragOver ? 'var(--accent)' : isIngested ? 'var(--ok)' : 'var(--line-strong)'}`,
              background: dragOver ? 'var(--accent-soft)' : isIngested ? 'var(--ok-soft)' : 'var(--surface-2)',
              cursor: 'pointer',
              textAlign: 'center',
              transition: 'border-color 160ms ease, background 160ms ease',
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".png,.jpg,.jpeg,.webp,.mp4,.mov,.webm,.svg"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleIngestDroppedFile(file);
                e.target.value = '';
              }}
            />
            <ZwIcon name={isIngested ? 'circle-check' : 'upload'} size={20} />
            <div style={{ fontSize: 'var(--fs-13)', fontWeight: 600, color: 'var(--text)' }}>
              {isIngested
                ? '已回流并自动绑定回原卡片'
                : '将生成的图片 / 视频拖入此处，或点击选择文件'}
            </div>
            <div style={{ fontSize: 'var(--fs-11)', color: 'var(--text-3)' }}>
              {isWaiting
                ? `正在自动监听回流目录（支持 ${SUPPORTED_EXT_HINT}）`
                : `支持格式：${SUPPORTED_EXT_HINT}`}
            </div>
            {handoff?.watchDir && (
              <div className="zw-mono" style={{ fontSize: 'var(--fs-11)', color: 'var(--text-2)', wordBreak: 'break-all' }}>
                {handoff.watchDir}
              </div>
            )}
          </section>

          {isIngested && ingestResult && (
            <div
              style={{
                display: 'grid',
                gap: 4,
                padding: '10px 12px',
                borderRadius: 'var(--r-md)',
                background: 'var(--ok-soft)',
                border: '1px solid var(--ok)',
                fontSize: 'var(--fs-12)',
                color: 'var(--text)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, color: 'var(--ok)' }}>
                <ZwIcon name="circle-check" size={15} />
                <span>
                  {ingestResult.deduped ? '检测到相同内容资产，已去重复用' : '回流成功并已绑定原卡片'}
                </span>
              </div>
              {ingestResult.boundCardId && (
                <div>绑定目标卡片：<span className="zw-mono">{ingestResult.boundCardId}</span></div>
              )}
              {ingestResult.assetPath && (
                <div style={{ wordBreak: 'break-all' }}>
                  归档路径：<span className="zw-mono">{ingestResult.assetPath}</span>
                </div>
              )}
              {ingestResult.sha256 && (
                <div>
                  SHA-256：<span className="zw-mono">{String(ingestResult.sha256).slice(0, 16)}</span>
                </div>
              )}
            </div>
          )}

          {errorMsg && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '9px 12px',
                borderRadius: 'var(--r-md)',
                background: 'var(--err-soft)',
                border: '1px solid var(--err)',
                fontSize: 'var(--fs-12)',
                color: 'var(--err)',
              }}
            >
              <ZwIcon name="triangle-alert" size={15} />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
