'use strict';
/**
 * 客户端离线验收报告（Acceptance Report）。
 *
 * 纯函数：不联网、不读盘、不依赖 Electron；输出单文件 HTML，内联 A4 打印 CSS，
 * 无 <script>、无外链、无外部字体/图片。可直接随交付包交给客户或打印存档。
 */

const REPORT_FILE_NAME = 'acceptance-report.html';

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 纯文本里也不保留可点击/可抓取的外链协议，避免报告成为外链载体。 */
function safeText(value, fallback = '') {
  const text = String(value === null || value === undefined ? '' : value).trim();
  if (!text) return fallback;
  return text.replace(/https?:\/\//gi, (m) => m.replace('://', '：//'));
}

function fmtBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function fmtTime(value) {
  const raw = String(value || '').trim();
  if (!raw) return '未记录';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return safeText(raw);
  return date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

function normalizeReviewLog(reviewLog) {
  return Array.isArray(reviewLog) ? reviewLog : [];
}

function summarizeReview(reviewLog) {
  const list = normalizeReviewLog(reviewLog);
  const rejects = list.filter((r) => r && r.decision === 'reject');
  const approves = list.filter((r) => r && r.decision === 'approve');
  const last = list.length ? list[list.length - 1] : null;
  return {
    total: list.length,
    approves: approves.length,
    rejects: rejects.length,
    rejectedNodeIds: Array.from(new Set(rejects.map((r) => r.targetNodeId || r.nodeId).filter(Boolean))),
    lastDecision: last?.decision || '',
    lastAt: last?.createdAt || '',
    hasRecords: list.length > 0,
  };
}

function normalizeCostRows(cost, manifest) {
  const rows = [];
  if (Array.isArray(cost)) {
    cost.forEach((row) => {
      if (!row || typeof row !== 'object') return;
      rows.push({
        item: row.item || row.label || '',
        slot: row.modelSlot || row.slot || '',
        estimatedCost: row.estimatedCost,
        actualCost: row.actualCost,
        note: row.note || '',
      });
    });
  } else if (cost && typeof cost === 'object') {
    rows.push({
      item: cost.item || cost.label || '',
      slot: cost.modelSlot || cost.slot || '',
      estimatedCost: cost.estimatedCost,
      actualCost: cost.actualCost,
      note: cost.note || '',
    });
  }
  if (rows.length === 0 && manifest && manifest.estimatedCost !== null && manifest.estimatedCost !== undefined && manifest.estimatedCost !== '') {
    rows.push({
      item: 'SOP 版本成本估算',
      slot: Array.isArray(manifest.modelSlots) ? manifest.modelSlots.join(' / ') : '',
      estimatedCost: manifest.estimatedCost,
      actualCost: '',
      note: '来自版本 manifest',
    });
  }
  return rows;
}

function isConfiguredCost(value) {
  return value !== null && value !== undefined && String(value).trim() !== '';
}

function normalizeChecksums(checksums) {
  const list = Array.isArray(checksums) ? checksums : [];
  const out = [];
  list.forEach((item) => {
    if (!item) return;
    if (typeof item === 'string') {
      const m = item.match(/^([a-f0-9]{64})\s{2}(.+)$/i);
      if (m) out.push({ sha256: m[1].toLowerCase(), path: m[2] });
      return;
    }
    if (typeof item === 'object') {
      const sha256 = String(item.sha256 || item.hash || '').trim().toLowerCase();
      const filePath = String(item.path || item.name || '').trim();
      if (sha256 && filePath) out.push({ sha256, path: filePath });
    }
  });
  return out;
}

function normalizeArtifacts(artifacts) {
  return (Array.isArray(artifacts) ? artifacts : [])
    .map((item) => {
      if (!item) return null;
      if (typeof item === 'string') return { name: item, bytes: null, sha256: '' };
      if (typeof item === 'object') {
        return {
          name: String(item.name || item.path || '未命名产物'),
          bytes: item.bytes ?? null,
          sha256: String(item.sha256 || ''),
        };
      }
      return null;
    })
    .filter(Boolean);
}

function normalizeVersionDiff(versionDiff) {
  if (!versionDiff || typeof versionDiff !== 'object') {
    return { hasPrevious: false, text: '无上一版（首版）' };
  }
  const from = Number(versionDiff.from);
  const to = Number(versionDiff.to);
  const summary = String(versionDiff.summaryText || versionDiff.summary || '').trim();
  if (!from || !to) {
    return { hasPrevious: false, text: '无上一版（首版）' };
  }
  return {
    hasPrevious: true,
    text: `v${from} → v${to}${summary ? ` · ${summary}` : ' · 版本内容有变化'}`,
  };
}

function stateCell(value) {
  const text = String(value || '').trim();
  if (text === 'approve') return '通过';
  if (text === 'reject') return '驳回';
  return text || '—';
}

/**
 * 生成验收报告 HTML。
 *
 * @param {object} options
 * @param {string} [options.projectTitle]
 * @param {object} [options.sop]
 * @param {number} [options.sopVersion]
 * @param {object} [options.manifest]
 * @param {Array} [options.reviewLog]
 * @param {Array|object} [options.cost]
 * @param {Array} [options.artifacts]
 * @param {Array} [options.checksums]
 * @param {object} [options.versionDiff]
 * @param {boolean} [options.demoMode]
 * @param {boolean} [options.ffmpegMissing]
 * @param {string} [options.createdAt]
 * @param {string} [options.generatedBy]
 * @returns {{ok: boolean, html: string, fileName: string, reviewSummary: object,
 *   verdict: string, demoMode: boolean, costConfigured: boolean, versionText: string}}
 */
function buildAcceptanceReport(options = {}) {
  const reviewLog = normalizeReviewLog(options.reviewLog);
  const reviewSummary = summarizeReview(reviewLog);
  const costRows = normalizeCostRows(options.cost, options.manifest);
  const costConfigured = costRows.some((row) => isConfiguredCost(row.estimatedCost) || isConfiguredCost(row.actualCost));
  const checksums = normalizeChecksums(options.checksums);
  const artifacts = normalizeArtifacts(options.artifacts);
  const version = normalizeVersionDiff(options.versionDiff);
  const demoMode = options.demoMode === true;
  const ffmpegMissing = options.ffmpegMissing === true;
  const projectTitle = safeText(options.projectTitle || options.sop?.meta?.name || '造物交付项目', '造物交付项目');
  const sopName = safeText(options.sop?.meta?.name || '未命名 SOP', '未命名 SOP');
  const sopId = safeText(options.sop?.meta?.id || '无 ID', '无 ID');
  const sopVersion = Number(options.sopVersion) > 0 ? Number(options.sopVersion) : 1;
  const manifest = options.manifest && typeof options.manifest === 'object' ? options.manifest : {};
  const createdAt = fmtTime(options.createdAt || new Date().toISOString());
  const generatedBy = safeText(options.generatedBy || '本地审核人', '本地审核人');

  const verdict = reviewSummary.hasRecords
    ? (reviewSummary.lastDecision === 'approve'
      ? '最后一次审核为通过（仅代表审核动作，不替代客户验收）'
      : '最后一次审核为驳回（请查看驳回理由与重试记录）')
    : '尚无审校记录（本报告不构成验收通过）';

  const reviewRows = reviewLog.length
    ? reviewLog.map((r) => `<tr>
      <td>${escapeHtml(fmtTime(r?.createdAt))}</td>
      <td>${escapeHtml(safeText(r?.nodeTitle || r?.nodeId, '—'))}</td>
      <td>${escapeHtml(stateCell(r?.decision))}</td>
      <td>${escapeHtml(safeText(r?.note, '—'))}</td>
      <td class="num">${escapeHtml(String(r?.attempt ?? ''))}${r?.maxRetries ? ` / ${escapeHtml(String(r.maxRetries))}` : ''}</td>
      <td>${escapeHtml(safeText(r?.reviewer, '—'))}${r?.reviewerRole ? `（${escapeHtml(safeText(r.reviewerRole))}）` : ''}</td>
      <td class="mono hash">${escapeHtml(String(r?.outputHash || '').slice(0, 16) || '—')}</td>
    </tr>`).join('\n')
    : '<tr><td colspan="7" class="empty">尚无审校记录。本报告不构成验收通过。</td></tr>';

  const costBody = costRows.length
    ? costRows.map((row) => `<tr>
      <td>${escapeHtml(safeText(row.item, '项目'))}</td>
      <td>${escapeHtml(safeText(row.slot, '—'))}</td>
      <td class="num">${isConfiguredCost(row.estimatedCost) ? escapeHtml(String(row.estimatedCost)) : '未配置'}</td>
      <td class="num">${isConfiguredCost(row.actualCost) ? escapeHtml(String(row.actualCost)) : '未配置'}</td>
      <td>${escapeHtml(safeText(row.note, '—'))}</td>
    </tr>`).join('\n')
    : '<tr><td colspan="5" class="empty">成本未配置（不显示为零额，也不编造金额）。</td></tr>';

  const artifactRows = artifacts.length
    ? artifacts.map((item) => `<tr>
      <td>${escapeHtml(item.name)}</td>
      <td class="num">${escapeHtml(fmtBytes(item.bytes))}</td>
      <td class="mono hash">${escapeHtml(String(item.sha256 || '').slice(0, 16) || '—')}</td>
    </tr>`).join('\n')
    : '<tr><td colspan="3" class="empty">本包未包含成片或图片产物。</td></tr>';

  const checksumRows = checksums.length
    ? checksums.map((item) => `<tr>
      <td>${escapeHtml(safeText(item.path))}</td>
      <td class="mono hash">${escapeHtml(item.sha256)}</td>
    </tr>`).join('\n')
    : '<tr><td colspan="2" class="empty">校验清单为空或尚未生成。</td></tr>';

  const demoBanner = demoMode
    ? `<div class="demo-banner">
      <b>Demo Data（演示样本）</b>
      <span>非真人审校 · 非真实 AI 成片 · 不调用任何模型 API</span>
    </div>`
    : '';

  const ffmpegNotice = ffmpegMissing
    ? `<div class="notice warn">
      <b>视频未合成：缺少 FFmpeg。</b>
      本包的 SOP、审校账本与文件哈希仍然有效；视频项不会被伪装成成片。
      安装 FFmpeg 后可在造物中重新运行合成，或把 ffmpeg.exe 放到应用数据目录的 bin 文件夹。
    </div>`
    : '';

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(projectTitle)} · 验收报告</title>
<style>
  @page { size: A4; margin: 14mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; color: #1f2328; }
  body { font-family: "Noto Sans CJK SC", "Source Han Sans SC", "Microsoft YaHei", "PingFang SC", sans-serif; font-size: 12px; line-height: 1.55; }
  .sheet { max-width: 920px; margin: 0 auto; padding: 10px 4px 28px; }
  h1 { font-size: 22px; margin: 0 0 4px; letter-spacing: .02em; }
  h2 { font-size: 14px; margin: 22px 0 8px; padding-bottom: 5px; border-bottom: 1px solid #d8dcE2; }
  .sub { color: #5b6573; font-size: 11px; }
  .demo-banner { margin: 12px 0 4px; padding: 10px 12px; border: 2px solid #d9480f; background: #fff4e6; color: #a61e00; border-radius: 6px; }
  .demo-banner b { display: block; font-size: 14px; margin-bottom: 2px; }
  .meta { width: 100%; border-collapse: collapse; margin-top: 8px; }
  .meta th { width: 120px; text-align: left; color: #5b6573; font-weight: 500; padding: 4px 0; }
  .meta td { padding: 4px 0; }
  .verdict { margin: 10px 0 0; padding: 9px 12px; background: #f6f8fa; border-left: 3px solid #6b7785; }
  .notice { margin: 10px 0 0; padding: 9px 12px; border-radius: 6px; }
  .notice.warn { background: #fff8e1; border: 1px solid #e0b34d; color: #6b4d00; }
  table.grid { width: 100%; border-collapse: collapse; margin-top: 6px; }
  table.grid th, table.grid td { border: 1px solid #d8dcE2; padding: 5px 7px; text-align: left; vertical-align: top; }
  table.grid th { background: #f2f4f7; font-weight: 600; font-size: 11px; }
  table.grid td.num { text-align: right; white-space: nowrap; }
  table.grid td.empty { color: #6b7785; text-align: center; padding: 14px 8px; }
  .mono { font-family: "Cascadia Mono", "JetBrains Mono", Consolas, monospace; font-size: 10px; }
  .hash { word-break: break-all; }
  .footer { margin-top: 26px; padding-top: 10px; border-top: 1px solid #d8dcE2; color: #6b7785; font-size: 10px; }
  @media print {
    body { font-size: 11px; }
    .sheet { max-width: none; padding: 0; }
    h2 { break-after: avoid; page-break-after: avoid; }
    table.grid { page-break-inside: auto; }
    table.grid tr { page-break-inside: avoid; break-inside: avoid; }
    .demo-banner, .verdict, .notice { page-break-inside: avoid; break-inside: avoid; }
  }
</style>
</head>
<body>
<main class="sheet">
  <header>
    <h1>${escapeHtml(projectTitle)} · 交付验收报告</h1>
    <div class="sub">造物 ZaoWu · 离线生成 · ${escapeHtml(createdAt)}</div>
    ${demoBanner}
    ${ffmpegNotice}
  </header>

  <section>
    <h2>一、项目与版本</h2>
    <table class="meta">
      <tr><th>项目名称</th><td>${escapeHtml(projectTitle)}</td></tr>
      <tr><th>SOP 名称</th><td>${escapeHtml(sopName)}</td></tr>
      <tr><th>SOP ID</th><td class="mono">${escapeHtml(sopId)}</td></tr>
      <tr><th>SOP 版本</th><td>v${escapeHtml(String(sopVersion))}</td></tr>
      <tr><th>SOP SHA-256</th><td class="mono hash">${escapeHtml(String(manifest.sha256 || '未记录'))}</td></tr>
      <tr><th>版本变化</th><td>${escapeHtml(version.text)}</td></tr>
      <tr><th>生成人</th><td>${escapeHtml(generatedBy)}</td></tr>
    </table>
  </section>

  <section>
    <h2>二、审校结论</h2>
    <div class="verdict">${escapeHtml(verdict)}</div>
    <table class="grid">
      <thead><tr><th>时间</th><th>审校节点</th><th>决定</th><th>理由 / 修改要求</th><th>重试</th><th>审核人</th><th>输出哈希</th></tr></thead>
      <tbody>
${reviewRows}
      </tbody>
    </table>
    <div class="sub" style="margin-top:6px;">审校记录共 ${reviewSummary.total} 条：通过 ${reviewSummary.approves} 条 / 驳回 ${reviewSummary.rejects} 条${reviewSummary.rejectedNodeIds.length ? `；被驳回节点：${escapeHtml(reviewSummary.rejectedNodeIds.join('、'))}` : ''}。</div>
  </section>

  <section>
    <h2>三、成本记录</h2>
    <table class="grid">
      <thead><tr><th>项目</th><th>模型槽位</th><th>估算费用</th><th>实际费用</th><th>备注</th></tr></thead>
      <tbody>
${costBody}
      </tbody>
    </table>
    <div class="sub" style="margin-top:6px;">${costConfigured ? '以上为本地记录值，未做在线计费校验。' : '未配置成本数据；造物不会在缺少价格数据时编造金额。'}</div>
  </section>

  <section>
    <h2>四、交付产物</h2>
    <table class="grid">
      <thead><tr><th>文件名</th><th>大小</th><th>SHA-256（前 16 位）</th></tr></thead>
      <tbody>
${artifactRows}
      </tbody>
    </table>
  </section>

  <section>
    <h2>五、校验清单</h2>
    <table class="grid">
      <thead><tr><th>文件</th><th>SHA-256</th></tr></thead>
      <tbody>
${checksumRows}
      </tbody>
    </table>
    <div class="sub" style="margin-top:6px;">本报告自身未列入上表，其哈希见包内 checksums.txt；使用 sha256sum -c checksums.txt 可整体校验。</div>
  </section>

  <footer class="footer">
    本报告由造物 ZaoWu 在本地离线生成，不调用模型、不联网、不包含外部脚本或外链。
    ${demoMode ? 'Demo Data：演示样本，非真人审校、非真实 AI 成片。' : '审校记录与 SOP 哈希用于交付留痕，不替代客户或平台的最终验收。'}
  </footer>
</main>
</body>
</html>`;

  return {
    ok: true,
    html,
    fileName: REPORT_FILE_NAME,
    reviewSummary,
    verdict,
    demoMode,
    costConfigured,
    versionText: version.text,
  };
}

module.exports = {
  REPORT_FILE_NAME,
  buildAcceptanceReport,
  escapeHtml,
  safeText,
  normalizeChecksums,
  normalizeReviewLog,
  summarizeReview,
};
