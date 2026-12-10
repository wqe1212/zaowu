import React, { useCallback, useEffect, useState } from 'react';
import { ZwIcon } from './Icons.jsx';

function fmtTime(value) {
  if (!value) return '';
  try {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    return d.toLocaleString('zh-CN', { hour12: false });
  } catch {
    return String(value);
  }
}

function shortHash(value) {
  return String(value || '').slice(0, 12);
}

export default function SopVersionHistoryPanel({ filePath, sopName, onBack, onRestored, onStatus, language = 'zh-CN' }) {
  const [loading, setLoading] = useState(false);
  const [versions, setVersions] = useState([]);
  const [error, setError] = useState('');
  const [diff, setDiff] = useState(null);
  const [reviewLog, setReviewLog] = useState([]);
  const [busy, setBusy] = useState('');
  const [estimateInput, setEstimateInput] = useState('');
  const [estimateBusy, setEstimateBusy] = useState(false);

  const load = useCallback(async () => {
    if (!filePath || !window.zaowuAPI?.listSopVersions) return;
    setLoading(true);
    setError('');
    try {
      const res = await window.zaowuAPI.listSopVersions({ filePath });
      if (!res?.ok) {
        setError(res?.error || '读取版本历史失败');
        setVersions([]);
        return;
      }
      setVersions(Array.isArray(res.versions) ? res.versions : []);
      const latest = res.versions?.[0];
      if (latest) {
        setEstimateInput(typeof latest.estimatedCost === 'number' ? String(latest.estimatedCost) : '');
        const log = await window.zaowuAPI.getSopReviewLog({ filePath, version: latest.version });
        setReviewLog(Array.isArray(log?.records) ? log.records : []);
      } else {
        setReviewLog([]);
      }
    } catch (err) {
      setError(err.message || '读取版本历史失败');
    } finally {
      setLoading(false);
    }
  }, [filePath]);

  useEffect(() => { load(); }, [load]);

  const handleDiff = async (version) => {
    const prev = versions.find((v) => v.version < version);
    if (!prev) {
      setDiff({ summaryText: '这是首个版本，没有可对比的上一版。', diff: null });
      return;
    }
    setBusy(`diff-${version}`);
    setError('');
    try {
      const res = await window.zaowuAPI.diffSopVersions({ filePath, fromVersion: prev.version, toVersion: version });
      if (!res?.ok) {
        setError(res?.error || '版本对比失败');
        return;
      }
      setDiff(res);
    } catch (err) {
      setError(err.message || '版本对比失败');
    } finally {
      setBusy('');
    }
  };

  const handleRestore = async (version) => {
    if (!window.confirm(`回滚到 v${version}？当前内容会被覆盖，但会生成一个新的版本记录，历史不会丢失。`)) return;
    setBusy(`restore-${version}`);
    setError('');
    try {
      const res = await window.zaowuAPI.restoreSopVersion({ filePath, version });
      if (!res?.ok) {
        setError((res?.errors || [res?.error || '回滚失败']).join('；'));
        return;
      }
      onStatus?.(`已回滚到 v${version}，并生成新版本 v${res.history?.version || ''}`);
      await load();
      await onRestored?.(res);
    } catch (err) {
      setError(err.message || '回滚失败');
    } finally {
      setBusy('');
    }
  };

  const handleSaveEstimate = async () => {
    if (!filePath || !window.zaowuAPI?.setSopVersionEstimatedCost) return;
    setEstimateBusy(true);
    setError('');
    try {
      const res = await window.zaowuAPI.setSopVersionEstimatedCost({ filePath, estimatedCost: estimateInput });
      if (!res?.ok) {
        setError(res?.error || '记录预估成本失败');
        return;
      }
      onStatus?.(res.estimatedCost === null
        ? `已清空 v${res.version} 的预估成本，显示为「未填写」`
        : `已记录 v${res.version} 本版预估成本 ¥${res.estimatedCost}`);
      await load();
    } catch (err) {
      setError(err.message || '记录预估成本失败');
    } finally {
      setEstimateBusy(false);
    }
  };

  const handleExport = async () => {
    setBusy('export');
    setError('');
    try {
      const res = await window.zaowuAPI.exportSopDeliveryPackage({
        filePath,
        projectTitle: sopName,
        locale: /^en/i.test(String(language)) ? 'en-US' : 'zh-CN',
      });
      if (!res?.ok) {
        setError(res?.error || '导出交付包失败');
        return;
      }
      onStatus?.(`交付包已导出：${res.zipPath}`);
    } catch (err) {
      setError(err.message || '导出交付包失败');
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="u-grid u-g14">
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <button type="button" className="zw-btn sm ghost" onClick={onBack}>
          <ZwIcon name="chevron-left" size={14} />
          <span>返回工作流列表</span>
        </button>
        <b className="u-fs14">{sopName || '工作流'} · 版本与交付</b>
        <span className="sp" />
        <button type="button" className="zw-btn sm" onClick={load} disabled={loading || Boolean(busy)}>
          <ZwIcon name="refresh-cw" size={13} />
          <span>刷新</span>
        </button>
        <button type="button" className="zw-btn sm pri" onClick={handleExport} disabled={Boolean(busy) || versions.length === 0}>
          <ZwIcon name="box" size={13} />
          <span>{busy === 'export' ? '正在打包…' : '导出交付包'}</span>
        </button>
      </div>

      {error && (
        <div className="zw-badge warn" style={{ height: 'auto', padding: '8px 12px' }}>
          {error}
        </div>
      )}

      {versions.length > 0 && (
        <div className="u-bd u-r14 u-p16 u-grid u-g8">
          <div className="u-flex u-ac u-g8">
            <b className="u-fs13">本版预估成本（可选）</b>
            <span className="u-fs12 u-c3">写入最新版 manifest；留空显示「未填写」，不编造、不做比价。</span>
          </div>
          <div className="u-flex u-ac u-g8">
            <input
              type="number"
              min="0"
              step="0.01"
              className="zw-inp"
              style={{ maxWidth: 180 }}
              placeholder="未填写"
              value={estimateInput}
              onChange={(e) => setEstimateInput(e.target.value)}
              disabled={estimateBusy}
            />
            <span className="u-fs12 u-c3">元</span>
            <button type="button" className="zw-btn sm" onClick={handleSaveEstimate} disabled={estimateBusy}>
              {estimateBusy ? '保存中…' : '记录到最新版'}
            </button>
            <span className="u-fs12 u-c3">当前最新版：v{versions[0]?.version}</span>
          </div>
        </div>
      )}

      {loading && <div className="u-fs12 u-c3">正在读取版本历史…</div>}
      {!loading && versions.length === 0 && (
        <div className="u-bd u-r14 u-p16 u-fs12 u-c3">
          还没有版本快照。保存一次工作流后会自动生成 v1；之后每次保存都会生成新版本。
        </div>
      )}

      {versions.map((v) => (
        <div
          key={v.version}
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 12,
            padding: '12px 0',
            borderBottom: '1px solid var(--line)',
          }}
        >
          <span className="zw-badge acc" style={{ flex: 'none' }}>v{v.version}</span>
          <div className="u-f1 u-minw0">
            <b className="u-fs14 u-block">{v.note || '保存快照'}</b>
            <span className="u-fs12 u-c3 u-block">
              {fmtTime(v.createdAt)} · {v.createdBy || '本地用户'} · {v.nodeCount} 节点 / {v.edgeCount} 连线
              {' · '}审校 {v.reviewCount || 0} 条
              {' · '}本版预估成本 {typeof v.estimatedCost === 'number' ? `¥${v.estimatedCost}` : '未填写'}
              {v.sha256 ? ` · ${shortHash(v.sha256)}` : ''}
            </span>
          </div>
          <button
            type="button"
            className="zw-btn sm ghost"
            onClick={() => handleDiff(v.version)}
            disabled={Boolean(busy)}
          >
            {busy === `diff-${v.version}` ? '对比中…' : '对比上一版'}
          </button>
          <button
            type="button"
            className="zw-btn sm"
            onClick={() => handleRestore(v.version)}
            disabled={Boolean(busy) || v.version === versions[0]?.version}
          >
            {busy === `restore-${v.version}` ? '回滚中…' : '回滚到此版'}
          </button>
        </div>
      ))}

      {diff && (
        <div className="u-bd u-r14 u-p16 u-grid u-g10">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <b className="u-fs14">版本对比</b>
            <span className="u-fs12 u-c3">{diff.summaryText || ''}</span>
            <span className="sp" />
            <button type="button" className="zw-btn sm ghost" onClick={() => setDiff(null)}>收起</button>
          </div>
          {Array.isArray(diff.diff?.nodesChanged) && diff.diff.nodesChanged.length > 0 && (
            <div className="u-grid u-g8">
              {diff.diff.nodesChanged.map((node) => (
                <div key={node.id} className="u-fs12">
                  <b>{node.title || node.id}</b>
                  <span className="u-c3">：{(node.fields || []).map((f) => f.path).filter(Boolean).slice(0, 8).join('、')}</span>
                </div>
              ))}
            </div>
          )}
          {Array.isArray(diff.diff?.nodesAdded) && diff.diff.nodesAdded.length > 0 && (
            <div className="u-fs12 u-c3">新增节点：{diff.diff.nodesAdded.map((n) => n.title || n.id).join('、')}</div>
          )}
          {Array.isArray(diff.diff?.nodesRemoved) && diff.diff.nodesRemoved.length > 0 && (
            <div className="u-fs12 u-c3">删除节点：{diff.diff.nodesRemoved.map((n) => n.title || n.id).join('、')}</div>
          )}
          {Array.isArray(diff.diff?.edgesAdded) && diff.diff.edgesAdded.length > 0 && (
            <div className="u-fs12 u-c3">新增连线：{diff.diff.edgesAdded.map((e) => e.label || `${e.source}→${e.target}`).join('、')}</div>
          )}
        </div>
      )}

      {reviewLog.length > 0 && (
        <div className="u-bd u-r14 u-p16 u-grid u-g8">
          <b className="u-fs14">最新版审校账本</b>
          {reviewLog.slice(-5).map((record) => (
            <div key={record.reviewId} className="u-fs12">
              <span className={`zw-badge ${record.decision === 'reject' ? 'warn' : 'acc'}`}>
                {record.decision === 'reject' ? '驳回' : '通过'}
              </span>
              <span className="u-c3"> {record.nodeTitle || record.nodeId} · {record.reviewer || '审核人'} · {fmtTime(record.createdAt)}</span>
              {record.note ? <span>：{record.note}</span> : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
