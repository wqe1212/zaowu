import React, { useState, useMemo } from 'react';
import { ZwIcon } from './Icons.jsx';

const GATE_META = {
  1: {
    key: 'gate1',
    zhLabel: '第 1 步确认 · 选定创意方案',
    enLabel: 'Step 1 · Choose Creative Option',
    zhDesc: '并排对比几套方案的成本、耗时与预期效果，点选你最满意的一套继续。',
    enDesc: 'Compare creative options side by side on cost, ETA, and expected impact.',
    icon: 'sparkles',
  },
  2: {
    key: 'gate2',
    zhLabel: '第 2 步确认 · 确认视觉风格',
    enLabel: 'Step 2 · Confirm Visual Style',
    zhDesc: '确认配色、字体、字幕位置和整体画面气质，确认后就开始批量生成素材。',
    enDesc: 'Confirm palette, typography, subtitle safe zone, and brand look before batch rendering.',
    icon: 'palette',
  },
  3: {
    key: 'gate3',
    zhLabel: '第 3 步确认 · 复核异常镜头',
    enLabel: 'Step 3 · Review Flagged Shots',
    zhDesc: '只检查自动质检标出来的个别镜头，点画面即可标注问题，只重做这一镜。',
    enDesc: 'Pin feedback only on flagged shots; rejecting recomputes only that shot.',
    icon: 'crosshair',
  },
  4: {
    key: 'gate4',
    zhLabel: '最终确认 · 签字导出成片',
    enLabel: 'Final Step · Sign & Export Film',
    zhDesc: '核对成片标识与实际花费账单，勾选确认后即可生成最终交付包。',
    enDesc: 'Verify AI disclosure marks and actual cost before exporting the final package.',
    icon: 'shield-check',
  },
};

function formatCurrency(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return '$0.00';
  return `$${n.toFixed(n < 0.1 ? 3 : 2)}`;
}

/**
 * 4-Gate HITL 极简决策卡片。
 * 遵循「把流程交还造物，把时间还给创意」原则，仅把 4 个高价值审美与合规拍板点呈现给人类。
 */
export default function HitlDecisionCard({
  gate = 1,
  title = '',
  runId = '',
  nodeId = '',
  language = 'zh-CN',
  proposals = [],
  brandTokens = null,
  flaggedShots = [],
  complianceSummary = null,
  costSummary = null,
  busy = false,
  onSelectProposal,
  onOpenDesignStudio,
  onApprove,
  onRejectShot,
  onSignDelivery,
  onDismiss,
}) {
  const isEn = language === 'en-US';
  const normalizedGate = [1, 2, 3, 4].includes(Number(gate)) ? Number(gate) : 1;
  const meta = GATE_META[normalizedGate] || GATE_META[1];

  const [selectedProposalId, setSelectedProposalId] = useState(
    () => (Array.isArray(proposals) && proposals[0]?.id) || '',
  );
  const [activeShotIndex, setActiveShotIndex] = useState(0);
  const [pinPos, setPinPos] = useState(null); // { xPct, yPct }
  const [timecodeSec, setTimecodeSec] = useState('0.0');
  const [rejectNote, setRejectNote] = useState('');
  const [signChecked, setSignChecked] = useState(false);

  const safeProposals = useMemo(() => (Array.isArray(proposals) ? proposals : []), [proposals]);
  const safeShots = useMemo(() => (Array.isArray(flaggedShots) ? flaggedShots : []), [flaggedShots]);
  const currentShot = safeShots[Math.min(activeShotIndex, Math.max(0, safeShots.length - 1))] || null;

  const handleStageClick = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const xPct = Math.max(0, Math.min(100, Math.round(((e.clientX - rect.left) / rect.width) * 100)));
    const yPct = Math.max(0, Math.min(100, Math.round(((e.clientY - rect.top) / rect.height) * 100)));
    setPinPos({ xPct, yPct });
  };

  const handleApproveGate = () => {
    if (busy) return;
    if (normalizedGate === 1) {
      const chosen = safeProposals.find((p) => p.id === selectedProposalId) || safeProposals[0] || null;
      if (chosen && typeof onSelectProposal === 'function') {
        onSelectProposal(chosen, { runId, nodeId, gate: 1 });
      }
      onApprove?.({ gate: 1, runId, nodeId, decision: 'approve', selectedProposal: chosen });
      return;
    }
    if (normalizedGate === 4) {
      if (typeof onSignDelivery === 'function') {
        onSignDelivery({ gate: 4, runId, nodeId, dualWatermarkVerified: true });
      }
      onApprove?.({ gate: 4, runId, nodeId, decision: 'approve', signed: true });
      return;
    }
    onApprove?.({ gate: normalizedGate, runId, nodeId, decision: 'approve' });
  };

  const handleRejectCurrentShot = () => {
    if (busy) return;
    const cleanNote = String(rejectNote || '').trim();
    const payload = {
      gate: 3,
      runId,
      nodeId,
      shotIndex: currentShot?.shotIndex ?? activeShotIndex,
      shotId: currentShot?.id || '',
      timecodeSec: Number(timecodeSec) || 0,
      pin: pinPos,
      note: cleanNote || (isEn ? 'Regenerate only this flagged shot' : '仅重算该异常镜头'),
      recomputeSingleShot: true,
    };
    onRejectShot?.(payload);
    setRejectNote('');
    setPinPos(null);
  };

  return (
    <section
      className="zw-hitl-card"
      data-testid={`hitl-gate-${normalizedGate}`}
      aria-label={isEn ? meta.enLabel : meta.zhLabel}
    >
      <header className="zw-hitl-head">
        <div className="zw-hitl-title-row">
          <span className="zw-hitl-badge">
            <ZwIcon name={meta.icon} size={13} />
            <span>{isEn ? meta.enLabel : meta.zhLabel}</span>
          </span>
          <div className="zw-hitl-head-right">
            {runId && <span className="zw-mono zw-hitl-meta">#{String(runId).slice(-8)}</span>}
            {typeof onDismiss === 'function' && (
              <button
                type="button"
                className="zw-btn sm ghost zw-hitl-close-btn"
                data-testid="hitl-dismiss-btn"
                onClick={onDismiss}
                title={isEn ? 'Collapse to check progress' : '收起查看进度'}
              >
                <ZwIcon name="x" size={13} />
                <span>{isEn ? 'Hide' : '收起查看进度'}</span>
              </button>
            )}
          </div>
        </div>
        {title && <h4 className="zw-hitl-heading">{title}</h4>}
        <p className="zw-hitl-desc">{isEn ? meta.enDesc : meta.zhDesc}</p>
      </header>

      <div className="zw-hitl-body">
        {normalizedGate === 1 && (
          <div className="zw-hitl-proposals" role="radiogroup" aria-label={isEn ? 'Creative proposals' : '创意提案对比'}>
            {safeProposals.length === 0 ? (
              <div className="zw-hitl-empty">
                {isEn ? 'Waiting for creative director options…' : '等待多专家团队生成并排对比方案…'}
              </div>
            ) : safeProposals.map((item, idx) => {
              const id = item.id || `proposal_${idx + 1}`;
              const isSelected = (selectedProposalId || safeProposals[0]?.id || 'proposal_1') === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  className={`zw-hitl-prop-card${isSelected ? ' is-selected' : ''}`}
                  onClick={() => setSelectedProposalId(id)}
                >
                  <div className="zw-hitl-prop-head">
                    <b>{item.title || (isEn ? `Option ${idx + 1}` : `方案 ${idx + 1}`)}</b>
                    {item.recommended && (
                      <span className="zw-badge acc">{isEn ? 'Recommended' : '推荐'}</span>
                    )}
                  </div>
                  {item.hook && <p className="zw-hitl-prop-hook">{item.hook}</p>}
                  <div className="zw-hitl-metrics">
                    <span>{isEn ? 'Cost' : '成本'} <b className="zw-num">{formatCurrency(item.estimatedCostUsd)}</b></span>
                    <span>{isEn ? 'ETA' : '耗时'} <b className="zw-num">{item.etaSec ? `${item.etaSec}s` : (isEn ? 'Est. 1m' : '约 1 分钟')}</b></span>
                    {item.projectedRoi !== undefined && (
                      <span>{isEn ? 'Est. ROI' : '预估 ROI'} <b className="zw-num">{item.projectedRoi}</b></span>
                    )}
                    {item.projectedCtr && (
                      <span>{isEn ? 'Est. CTR' : '预估点击率'} <b className="zw-num">{item.projectedCtr}</b></span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {normalizedGate === 2 && (
          <div className="zw-hitl-brand">
            <div className="zw-hitl-brand-row">
              <div>
                <div className="zw-hitl-kv-label">{isEn ? 'Design System' : '品牌设计系统'}</div>
                <div className="zw-hitl-kv-val">{brandTokens?.name || 'DESIGN.md'}</div>
              </div>
              <div>
                <div className="zw-hitl-kv-label">{isEn ? 'Token Coverage' : '令牌覆盖率'}</div>
                <div className="zw-hitl-kv-val zw-num">
                  {brandTokens?.coveragePct !== undefined ? `${brandTokens.coveragePct}%` : (isEn ? 'Pending' : '待检出')}
                </div>
              </div>
              <div>
                <div className="zw-hitl-kv-label">{isEn ? 'Subtitle Safe Area' : '字幕安全区'}</div>
                <div className="zw-hitl-kv-val">{brandTokens?.subtitleSafeArea || '10% / 16%'}</div>
              </div>
            </div>
            {Array.isArray(brandTokens?.swatches) && brandTokens.swatches.length > 0 && (
              <div className="zw-hitl-swatch-list">
                {brandTokens.swatches.map((sw, idx) => (
                  <span key={`${sw.name || idx}`} className="zw-hitl-swatch-pill">
                    <span className="zw-hitl-swatch-dot" data-role={sw.role || 'accent'} />
                    <span>{sw.name || sw.role}</span>
                  </span>
                ))}
              </div>
            )}
            {typeof onOpenDesignStudio === 'function' && (
              <button type="button" className="zw-btn sm" onClick={onOpenDesignStudio}>
                <ZwIcon name="palette" size={13} />
                <span>{isEn ? 'Fine-tune in Design Studio' : '进入 Design Studio 微调定调'}</span>
              </button>
            )}
          </div>
        )}

        {normalizedGate === 3 && (
          <div className="zw-hitl-qa">
            {safeShots.length === 0 ? (
              <div className="zw-hitl-empty">
                {isEn ? 'No VLM flagged shots. Safe to approve.' : 'VLM 自动质检未发现异常镜头，可直接放行进入终审。'}
              </div>
            ) : (
              <>
                <div className="zw-hitl-shot-tabs" role="tablist">
                  {safeShots.map((sh, idx) => (
                    <button
                      key={sh.id || idx}
                      type="button"
                      role="tab"
                      aria-selected={idx === activeShotIndex}
                      className={`zw-hitl-shot-tab${idx === activeShotIndex ? ' is-active' : ''}`}
                      onClick={() => {
                        setActiveShotIndex(idx);
                        setPinPos(null);
                        setTimecodeSec(String(sh.timecodeSec ?? '0.0'));
                      }}
                    >
                      <span>{isEn ? `Shot ${(sh.shotIndex ?? idx) + 1}` : `镜 ${(sh.shotIndex ?? idx) + 1}`}</span>
                      {typeof sh.score === 'number' && <span className="zw-num">{sh.score}</span>}
                    </button>
                  ))}
                </div>
                {currentShot && (
                  <div className="zw-hitl-pin-layout">
                    <div
                      className="zw-hitl-pin-stage"
                      onClick={handleStageClick}
                      title={isEn ? 'Click anywhere to drop a spatial review pin' : '点击画面任意位置打点标注问题区域'}
                    >
                      {currentShot.thumbUrl ? (
                        <img src={currentShot.thumbUrl} alt={currentShot.label || 'Shot'} className="zw-hitl-pin-img" />
                      ) : (
                        <div className="zw-hitl-pin-placeholder">
                          <ZwIcon name="image" size={18} />
                          <span>{isEn ? 'Click to place spatial pin' : '点击画面添加空间批注点'}</span>
                        </div>
                      )}
                      {pinPos && (
                        <span
                          className="zw-hitl-pin-dot"
                          style={{ left: `${pinPos.xPct}%`, top: `${pinPos.yPct}%` }}
                          aria-label={isEn ? 'Pinned coordinate' : '已打点坐标'}
                        />
                      )}
                    </div>
                    <div className="zw-hitl-pin-controls">
                      <div className="zw-hitl-qa-issue">
                        <b>{isEn ? 'VLM Finding' : 'VLM 检出问题'}</b>
                        <span>{currentShot.reason || (isEn ? 'Spot-check requested' : '抽检镜头待人工复核')}</span>
                      </div>
                      <label className="zw-hitl-field">
                        <span>{isEn ? 'Timecode (sec)' : '问题时间码（秒）'}</span>
                        <input
                          type="number"
                          min="0"
                          step="0.1"
                          className="zw-input"
                          value={timecodeSec}
                          onChange={(e) => setTimecodeSec(e.target.value)}
                        />
                      </label>
                      <label className="zw-hitl-field">
                        <span>{isEn ? 'Targeted fix note' : '定点返工说明（仅重算此镜）'}</span>
                        <textarea
                          rows={2}
                          className="zw-ta"
                          value={rejectNote}
                          placeholder={isEn ? 'e.g. Fix product logo clarity at bottom-right' : '例如：右下角产品文字发虚，保持构图不变仅重算本镜'}
                          onChange={(e) => setRejectNote(e.target.value)}
                        />
                      </label>
                      <button
                        type="button"
                        className="zw-btn sm warn"
                        disabled={busy}
                        onClick={handleRejectCurrentShot}
                      >
                        <ZwIcon name="rotate-ccw" size={12} />
                        <span>{isEn ? 'Reject & Recompute Shot' : '打回并仅重算该镜'}</span>
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {normalizedGate === 4 && (
          <div className="zw-hitl-final">
            <div className="zw-hitl-check-grid">
              <div className="zw-hitl-check-item">
                <ZwIcon name={complianceSummary?.visibleWatermark ? 'circle-check' : 'triangle-alert'} size={14} />
                <span>{isEn ? 'Visible AIGC badge' : '显性 AIGC 标识角标'}</span>
              </div>
              <div className="zw-hitl-check-item">
                <ZwIcon name={complianceSummary?.implicitMetadata ? 'circle-check' : 'triangle-alert'} size={14} />
                <span>{isEn ? 'Implicit C2PA / XMP manifest' : '隐性 C2PA / XMP 元数据'}</span>
              </div>
              <div className="zw-hitl-check-item">
                <ZwIcon name="scale" size={14} />
                <span>
                  {isEn ? 'Actual Cost' : '真实总成本'}{' '}
                  <b className="zw-num">{formatCurrency(costSummary?.actualCostUsd)}</b>
                </span>
              </div>
              <div className="zw-hitl-check-item">
                <ZwIcon name="lock" size={14} />
                <span>
                  {isEn ? 'Ed25519 Signed Delivery' : 'Ed25519 签名交付包'}
                </span>
              </div>
            </div>
            <label className="zw-hitl-sign-row">
              <input
                type="checkbox"
                checked={signChecked}
                onChange={(e) => setSignChecked(e.target.checked)}
              />
              <span>
                {isEn
                  ? 'I confirm the dual AIGC watermarks and cost ledger are accurate for release.'
                  : '我已核验显隐双水印合规与真实成本账单，同意终审签字并生成交付包。'}
              </span>
            </label>
          </div>
        )}
      </div>

      <footer className="zw-hitl-foot">
        <span className="zw-hitl-hint">
          {normalizedGate === 3 && pinPos
            ? (isEn ? `Pin at (${pinPos.xPct}%, ${pinPos.yPct}%)` : `已标注坐标 (${pinPos.xPct}%, ${pinPos.yPct}%)`)
            : (isEn ? 'Only this key gate needs human sign-off.' : '其余机械流程已由造物自动收束。')}
        </span>
        <button
          type="button"
          className="zw-btn sm pri"
          disabled={busy || (normalizedGate === 4 && !signChecked)}
          onClick={handleApproveGate}
        >
          <ZwIcon name="check" size={13} />
          <span>
            {normalizedGate === 1
              ? (isEn ? 'Lock Option & Continue' : '选定方案并继续')
              : normalizedGate === 4
                ? (isEn ? 'Sign & Export Package' : '终审签字并导出')
                : (isEn ? 'Approve & Continue' : '批准通过并继续')}
          </span>
        </button>
      </footer>
    </section>
  );
}
