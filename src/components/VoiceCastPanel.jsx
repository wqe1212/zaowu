import React, { useMemo, useState } from 'react';
import { ZwIcon } from './Icons.jsx';
import { ZwSelect } from './ui/index.js';
import { toMediaUrl } from '../utils/output-format.js';

function normalizeRows(list) {
  return (Array.isArray(list) ? list : []).map((item, index) => ({
    id: item?.id || `voice_${Date.now().toString(36)}_${index}`,
    roleName: String(item?.roleName || item?.name || ''),
    providerId: String(item?.providerId || ''),
    voiceId: String(item?.voiceId || item?.voice_id || ''),
    speed: Number(item?.speed) || 1,
    emotion: String(item?.emotion || ''),
    notes: String(item?.notes || ''),
  }));
}

export default function VoiceCastPanel({
  open,
  project,
  providers = {},
  onClose,
  onSaved,
  onShowToast,
}) {
  const initial = useMemo(() => normalizeRows(project?.voiceCast), [project?.id, project?.voiceCast]);
  const [rows, setRows] = useState(initial);
  const [audioMode, setAudioMode] = useState(project?.audioMode || 'tts_override');
  const [busy, setBusy] = useState('');
  const [previewUrl, setPreviewUrl] = useState('');
  const [error, setError] = useState('');

  React.useEffect(() => {
    if (open) {
      setRows(normalizeRows(project?.voiceCast));
      setAudioMode(project?.audioMode || 'tts_override');
      setPreviewUrl('');
      setError('');
    }
  }, [open, project?.id, project?.voiceCast]);

  if (!open) return null;

  const providerOptions = Object.values(providers || {}).filter((p) => p && (p.type === 'tts' || p.ttsProtocol));

  const updateRow = (id, patch) => {
    setRows((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };

  const addRow = () => {
    setRows((prev) => [...prev, {
      id: `voice_${Date.now().toString(36)}_${prev.length + 1}`,
      roleName: '',
      providerId: '',
      voiceId: '',
      speed: 1,
      emotion: '',
      notes: '',
    }]);
  };

  const removeRow = (id) => setRows((prev) => prev.filter((row) => row.id !== id));

  const preview = async (row) => {
    if (!row.voiceId.trim()) {
      setError('请先填写该角色的音色 ID 再试听');
      return;
    }
    setBusy(`preview-${row.id}`);
    setError('');
    try {
      const res = await window.zaowuAPI?.previewTtsVoice?.({
        providerId: row.providerId || undefined,
        voiceId: row.voiceId,
        speed: row.speed,
        emotion: row.emotion,
        text: `你好，我是${row.roleName || '这个角色'}，这是造物角色音色试听。`,
      });
      if (!res?.ok) {
        setError(res?.error || '试听失败');
        return;
      }
      setPreviewUrl(toMediaUrl(res.audioPath));
    } catch (err) {
      setError(err.message || '试听失败');
    } finally {
      setBusy('');
    }
  };

  const save = async () => {
    if (!project?.id) {
      setError('当前没有可保存的项目');
      return;
    }
    const clean = rows
      .map((row) => ({ ...row, roleName: row.roleName.trim(), voiceId: row.voiceId.trim(), providerId: row.providerId.trim() }))
      .filter((row) => row.roleName && row.voiceId);
    setBusy('save');
    setError('');
    try {
      const res = await window.zaowuAPI?.updateProject?.({
        projectId: project.id,
        patch: { voiceCast: clean, audioMode },
      });
      if (!res) {
        setError('保存失败：主进程未返回项目数据');
        return;
      }
      onShowToast?.('角色音色表已保存，后续分镜会按角色自动命中音色', 'ok');
      await onSaved?.(res);
      onClose?.();
    } catch (err) {
      setError(err.message || '保存角色音色表失败');
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="zw-ov" data-state="open" role="dialog" aria-modal="true" aria-label="角色音色表" onClick={onClose}>
      <div className="zw-big" data-state="open" onClick={(e) => e.stopPropagation()}>
        <div className="zw-big-h">
          <ZwIcon name="audio-lines" size={18} />
          <b>角色音色表（Cast Voice Map）</b>
          <span>为每个角色锁定 TTS 服务商、音色 ID、语速与情绪，全剧跨镜一致</span>
          <span className="sp" />
          <button type="button" className="zw-btn sm ghost" onClick={onClose}>
            <ZwIcon name="x" size={15} />
          </button>
        </div>
        <div className="zw-big-b u-grid u-g12">
          {error && <div className="zw-badge err" style={{ height: 'auto', padding: '8px 12px' }}>{error}</div>}
          <div className="zw-grid2">
            <div className="zw-fld">
              <label>项目音频模式</label>
              <ZwSelect
                ariaLabel="项目音频模式"
                value={audioMode}
                onValueChange={setAudioMode}
                options={[
                  { value: 'tts_override', label: '外置 TTS 覆盖配音（推荐短剧跨镜一致）' },
                  { value: 'keep_native', label: '保留视频原生声（MiniMax H3 等音画同步）' },
                  { value: 'mix_native_bgm', label: '保留原生声并混 BGM' },
                ]}
              />
            </div>
            <div className="zw-fld">
              <label>说明</label>
              <div className="u-fs12 u-c3">单镜头可在画布节点属性中覆盖项目设置。</div>
            </div>
          </div>
          {rows.length === 0 && (
            <div className="u-bd u-r14 u-p16 u-fs12 u-c3">
              还没有角色音色。先添加旁白/男主/女主/反派，再为每个角色填 TTS 服务商与音色 ID。
            </div>
          )}
          {rows.map((row) => (
            <div key={row.id} className="u-bd u-r14 u-p16 u-grid u-g8">
              <div className="zw-grid2">
                <div className="zw-fld">
                  <label>角色名</label>
                  <input
                    className="zw-inp"
                    value={row.roleName}
                    onChange={(e) => updateRow(row.id, { roleName: e.target.value })}
                    placeholder="旁白 / 男主 / 女主 / 反派"
                  />
                </div>
                <div className="zw-fld">
                  <label>TTS 服务商</label>
                  <ZwSelect
                    ariaLabel="TTS 服务商"
                    value={row.providerId}
                    onValueChange={(nextVal) => updateRow(row.id, { providerId: nextVal })}
                    options={[
                      { value: '', label: '跟随项目 TTS 槽位' },
                      ...providerOptions.map((p) => ({ value: p.id, label: p.name || p.id })),
                    ]}
                  />
                </div>
              </div>
              <div className="zw-grid2">
                <div className="zw-fld">
                  <label>音色 ID（voice / reference_id）</label>
                  <input
                    className="zw-inp zw-mono"
                    value={row.voiceId}
                    onChange={(e) => updateRow(row.id, { voiceId: e.target.value })}
                    placeholder="32 位 reference_id / alloy / zh-CN-YunxiNeural"
                    spellCheck={false}
                  />
                </div>
                <div className="zw-fld">
                  <label>语速（0.25–4）</label>
                  <input
                    type="number"
                    min="0.25"
                    max="4"
                    step="0.05"
                    className="zw-inp"
                    value={row.speed}
                    onChange={(e) => updateRow(row.id, { speed: Number(e.target.value) || 1 })}
                  />
                </div>
              </div>
              <div className="zw-grid2">
                <div className="zw-fld">
                  <label>情绪/风格（可选）</label>
                  <input
                    className="zw-inp"
                    value={row.emotion}
                    onChange={(e) => updateRow(row.id, { emotion: e.target.value })}
                    placeholder="如 warm / calm / excited"
                  />
                </div>
                <div className="zw-fld">
                  <label>备注（可选）</label>
                  <input
                    className="zw-inp"
                    value={row.notes}
                    onChange={(e) => updateRow(row.id, { notes: e.target.value })}
                    placeholder="如：低沉、克制、略带沙哑"
                  />
                </div>
              </div>
              <div className="zw-inline u-wrap">
                <button type="button" className="zw-btn sm" onClick={() => preview(row)} disabled={Boolean(busy)}>
                  <ZwIcon name="play" size={13} />
                  <span>{busy === `preview-${row.id}` ? '试听生成中…' : '试听'}</span>
                </button>
                <button type="button" className="zw-btn sm ghost" onClick={() => removeRow(row.id)}>删除角色</button>
              </div>
            </div>
          ))}
          {previewUrl && <audio controls autoPlay src={previewUrl} style={{ width: '100%', maxWidth: 420 }} />}
          <div className="zw-inline u-wrap">
            <button type="button" className="zw-btn sm ghost" onClick={addRow}>
              <ZwIcon name="plus" size={13} />
              <span>添加角色</span>
            </button>
            <span className="sp" />
            <button type="button" className="zw-btn sm pri" onClick={save} disabled={busy === 'save'}>
              <ZwIcon name="save" size={13} />
              <span>{busy === 'save' ? '保存中…' : '保存角色音色表'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
