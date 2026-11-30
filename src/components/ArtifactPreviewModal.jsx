import React, { useState, useEffect } from 'react';
import { toMediaUrl } from '../utils/output-format.js';
import MarkdownMessageView from './MarkdownMessageView.jsx';
import { ZwIcon } from './Icons.jsx';
import { usePresence } from '../hooks/usePresence.js';

export default function ArtifactPreviewModal({
  artifact: rawArtifact,
  onClose,
  onApplyBlueprint,
  onContinueWithEditedFile,
  onOpenExpertCanvas,
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [content, setContent] = useState('');
  const [originalContent, setOriginalContent] = useState('');
  const [editMode, setEditMode] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState('');
  const [cachedArtifact, setCachedArtifact] = useState(rawArtifact);
  const { mounted, state } = usePresence(Boolean(rawArtifact), 170);

  useEffect(() => {
    if (rawArtifact) setCachedArtifact(rawArtifact);
  }, [rawArtifact]);

  const artifact = rawArtifact || cachedArtifact;

  useEffect(() => {
    if (!rawArtifact) return;
    setError('');
    setSavedNotice('');
    setEditMode(false);
    if (artifact.kind === 'file' && artifact.filePath) {
      setLoading(true);
      window.zaowuAPI?.readArtifactFile?.({ filePath: artifact.filePath })
        .then((res) => {
          if (res?.ok) {
            setContent(res.content || '');
            setOriginalContent(res.content || '');
          } else {
            setError(res?.error || '无法读取该产物文件内容');
          }
        })
        .catch((err) => setError(err?.message || '读取产物失败'))
        .finally(() => setLoading(false));
    }
  }, [rawArtifact]);

  useEffect(() => {
    if (!rawArtifact) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [rawArtifact, onClose]);

  if (!mounted || !artifact) return null;

  const isDirty = content !== originalContent;
  const handleSave = async (andContinue = false) => {
    if (!artifact.filePath) return;
    setSaving(true);
    setError('');
    try {
      const res = await window.zaowuAPI?.saveArtifactFile?.({ filePath: artifact.filePath, content });
      if (!res?.ok) {
        setError(res?.error || '保存修改失败');
        return;
      }
      setOriginalContent(content);
      setSavedNotice('已保存修改到工作区文件');
      if (andContinue) {
        onContinueWithEditedFile?.(artifact, content);
        onClose?.();
      }
    } catch (err) {
      setError(err?.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="zw-ov" data-state={state} onClick={onClose} role="dialog" aria-modal="true" aria-label="产物预览器">
      <div className="zw-big zw-art-modal" data-state={state} onClick={(e) => e.stopPropagation()}>
        <div className="zw-big-h">
          <ZwIcon
            name={
              artifact.kind === 'image' ? 'image'
                : artifact.kind === 'plan' ? 'list-checks'
                  : artifact.kind === 'blueprint' ? 'zw-expert'
                    : 'file-text'
            }
            size={17}
          />
          <b>{artifact.label || artifact.fileName || '产物预览'}</b>
          {artifact.fileName && <span className="zw-mono">{artifact.fileName}</span>}
          <span className="sp" />

          {artifact.kind === 'file' && (
            <>
              <div className="zw-seg">
                <button type="button" className={!editMode ? 'on' : ''} onClick={() => setEditMode(false)}>
                  预览排版
                </button>
                <button type="button" className={editMode ? 'on' : ''} onClick={() => setEditMode(true)}>
                  编辑源码
                </button>
              </div>
              {artifact.filePath && (
                <button
                  type="button"
                  className="zw-btn sm ghost"
                  onClick={() => window.zaowuAPI?.showInFolder?.(artifact.filePath)}
                  title="打开所在文件夹"
                >
                  <ZwIcon name="folder-open" size={13} />
                </button>
              )}
            </>
          )}

          <button type="button" className="zw-ib" onClick={onClose} title="关闭预览 (Esc)">
            <ZwIcon name="x" size={16} />
          </button>
        </div>

        <div className="zw-big-b u-grid u-cols1 u-g12 u-ac-start">
          {error && (
            <div className="zw-err-banner">
              <ZwIcon name="triangle-alert" size={15} />
              <span>{error}</span>
            </div>
          )}

          {savedNotice && (
            <div className="u-fs12 u-cok u-flex u-ac u-g6">
              <ZwIcon name="circle-check" size={14} />
              <span>{savedNotice}</span>
            </div>
          )}

          {artifact.kind === 'file' && (
            loading ? (
              <div className="u-p28 u-tc u-c3">正在读取文件内容…</div>
            ) : editMode ? (
              <textarea
                className="zw-ta zw-mono"
                style={{ minHeight: 380, fontSize: 'var(--fs-13)', lineHeight: 1.65 }}
                value={content}
                onChange={(e) => {
                  setSavedNotice('');
                  setContent(e.target.value);
                }}
              />
            ) : (
              <div className="u-p4-6 u-minw0">
                {/\.(md|markdown|txt)$/i.test(artifact.fileName || '') ? (
                  <MarkdownMessageView text={content} />
                ) : (
                  <pre className="zw-md-pre" style={{ maxHeight: '62vh', overflow: 'auto', minWidth: 0 }}>
                    <code>{content}</code>
                  </pre>
                )}
              </div>
            )
          )}

          {artifact.kind === 'image' && artifact.path && (
            <div className="u-tc">
              <img
                src={toMediaUrl(artifact.path)}
                alt={artifact.label || '预览图'}
                style={{ maxWidth: '100%', maxHeight: '68vh', borderRadius: 12, border: '1px solid var(--line)' }}
              />
            </div>
          )}

          {artifact.kind === 'plan' && artifact.planSteps && (
            <div className="u-grid u-cols1 u-g10">
              <div className="u-fs13 u-c3">
                当前共 {artifact.planSteps.steps?.length || 0} 个阶段 · 用于跟踪全流程落地进度
              </div>
              {(artifact.planSteps.steps || []).map((ps, i) => (
                <div key={ps.id || i} className="u-flex u-ac u-g10 u-p10-12 u-r10 u-bd u-bg">
                  <ZwIcon
                    name={ps.status === 'done' ? 'circle-check' : ps.status === 'running' ? 'loader-circle' : 'circle-dashed'}
                    size={15}
                  />
                  <b className="u-fs13 u-fw5">{ps.title}</b>
                  <span className="u-ml-a u-fs11 u-c3">
                    {ps.status === 'done' ? '已完成' : ps.status === 'running' ? '待确认/推进中' : '待执行'}
                  </span>
                </div>
              ))}
            </div>
          )}

          {artifact.kind === 'blueprint' && artifact.sop && (
            <div className="u-grid u-cols1 u-g10">
              <div className="u-fs13 u-c2 u-lh16">
                {artifact.sop.meta?.description || '以下展示 Agent 实际规划的全部工作流环节、执行模型与指令提示词：'}
              </div>
              {(artifact.sop.nodes || []).map((n, idx) => (
                <div key={n.id || idx} className="u-bd u-r10 u-p10-12 u-bg u-grid u-cols1 u-g4 u-minw0">
                  <div className="u-flex u-ac u-g8">
                    <span className="zw-mono u-fs11 u-c3">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <b className="u-fs13">{n.title}</b>
                    <span className="zw-badge">{n.roleLabel || n.kind}</span>
                    {n.requiresReview && <span className="zw-badge warn">人工卡点</span>}
                  </div>
                  {n.systemPrompt && (
                    <div className="u-fs12 u-c2 u-lh155">
                      {n.systemPrompt}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="zw-big-f" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 18px', borderTop: '1px solid var(--line)' }}>
          {artifact.kind === 'file' && editMode && (
            <>
              <button type="button" className="zw-btn sm" disabled={!isDirty || saving} onClick={() => handleSave(false)}>
                <ZwIcon name="save" size={13} />
                <span>{saving ? '保存中…' : '保存修改'}</span>
              </button>
              {onContinueWithEditedFile && (
                <button type="button" className="zw-btn sm pri" disabled={saving} onClick={() => handleSave(true)}>
                  <ZwIcon name="check" size={13} />
                  <span>保存并让 Agent 按此修改继续</span>
                </button>
              )}
            </>
          )}
          {artifact.kind === 'blueprint' && artifact.sop && (
            <button
              type="button"
              className="zw-btn sm pri"
              onClick={() => {
                onApplyBlueprint?.(artifact.sop);
                onOpenExpertCanvas?.();
                onClose?.();
              }}
            >
              <ZwIcon name="zw-expert" size={13} />
              <span>应用并打开专家画布</span>
            </button>
          )}
          <span className="u-f1" />
          <button type="button" className="zw-btn sm ghost" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
