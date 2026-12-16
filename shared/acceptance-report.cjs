'use strict';
/**
 * 客户端离线验收报告（Acceptance Report）。
 *
 * 纯函数：不联网、不读盘、不依赖 Electron；输出单文件 HTML，内联 A4 打印 CSS，
 * 无 <script>、无外链、无外部字体/图片。可直接随交付包交给客户或打印存档。
 * 支持 zh-CN / en-US 两种输出语言。
 */

const REPORT_FILE_NAME = 'acceptance-report.html';

function isEnglishLocale(locale) {
  return /^en(-|$)/i.test(String(locale || ''));
}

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

function fmtTime(value, locale = 'zh-CN') {
  const raw = String(value || '').trim();
  if (!raw) return isEnglishLocale(locale) ? 'Not recorded' : '未记录';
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

function normalizeCostRows(cost, manifest, locale = 'zh-CN') {
  const en = isEnglishLocale(locale);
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
      item: en ? 'SOP version cost estimate' : 'SOP 版本成本估算',
      slot: Array.isArray(manifest.modelSlots) ? manifest.modelSlots.join(' / ') : '',
      estimatedCost: manifest.estimatedCost,
      actualCost: '',
      note: en ? 'From version manifest' : '来自版本 manifest',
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

function normalizeArtifacts(artifacts, locale = 'zh-CN') {
  const en = isEnglishLocale(locale);
  return (Array.isArray(artifacts) ? artifacts : [])
    .map((item) => {
      if (!item) return null;
      if (typeof item === 'string') return { name: item, bytes: null, sha256: '' };
      if (typeof item === 'object') {
        return {
          name: String(item.name || item.path || (en ? 'Unnamed artifact' : '未命名产物')),
          bytes: item.bytes ?? null,
          sha256: String(item.sha256 || ''),
        };
      }
      return null;
    })
    .filter(Boolean);
}

function normalizeVersionDiff(versionDiff, locale = 'zh-CN') {
  const en = isEnglishLocale(locale);
  const noPrev = en ? 'No previous version (first version)' : '无上一版（首版）';
  if (!versionDiff || typeof versionDiff !== 'object') {
    return { hasPrevious: false, text: noPrev };
  }
  const from = Number(versionDiff.from);
  const to = Number(versionDiff.to);
  const summary = String(versionDiff.summaryText || versionDiff.summary || '').trim();
  if (!from || !to) {
    return { hasPrevious: false, text: noPrev };
  }
  return {
    hasPrevious: true,
    text: `v${from} → v${to}${summary ? ` · ${summary}` : (en ? ' · content changed' : ' · 版本内容有变化')}`,
  };
}

function stateCell(value, locale = 'zh-CN') {
  const text = String(value || '').trim();
  if (text === 'approve') return isEnglishLocale(locale) ? 'Approved' : '通过';
  if (text === 'reject') return isEnglishLocale(locale) ? 'Rejected' : '驳回';
  return text || '—';
}

/**
 * 生成验收报告 HTML。
 *
 * @param {object} options
 * @param {string} [options.locale] zh-CN | en-US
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
  const locale = options.locale || 'zh-CN';
  const en = isEnglishLocale(locale);
  const t = (zh, english) => (en ? english : zh);
  const reviewLog = normalizeReviewLog(options.reviewLog);
  const reviewSummary = summarizeReview(reviewLog);
  const costRows = normalizeCostRows(options.cost, options.manifest, locale);
  const costConfigured = costRows.some((row) => isConfiguredCost(row.estimatedCost) || isConfiguredCost(row.actualCost));
  const checksums = normalizeChecksums(options.checksums);
  const artifacts = normalizeArtifacts(options.artifacts, locale);
  const version = normalizeVersionDiff(options.versionDiff, locale);
  const demoMode = options.demoMode === true;
  const ffmpegMissing = options.ffmpegMissing === true;
  const sampleNotice = safeText(options.sampleNotice || '', '');
  const projectTitle = safeText(options.projectTitle || options.sop?.meta?.name || t('造物交付项目', 'ZaoWu Delivery'), t('造物交付项目', 'ZaoWu Delivery'));
  const sopName = safeText(options.sop?.meta?.name || t('未命名 SOP', 'Untitled SOP'), t('未命名 SOP', 'Untitled SOP'));
  const sopId = safeText(options.sop?.meta?.id || t('无 ID', 'No ID'), t('无 ID', 'No ID'));
  const sopVersion = Number(options.sopVersion) > 0 ? Number(options.sopVersion) : 1;
  const manifest = options.manifest && typeof options.manifest === 'object' ? options.manifest : {};
  const createdAt = fmtTime(options.createdAt || new Date().toISOString(), locale);
  const generatedBy = safeText(options.generatedBy || t('本地审核人', 'Local reviewer'), t('本地审核人', 'Local reviewer'));

  const verdict = reviewSummary.hasRecords
    ? (reviewSummary.lastDecision === 'approve'
      ? t('最后一次审核为通过（仅代表审核动作，不替代客户验收）', 'Last review decision: approved (represents the review action only, not customer acceptance)')
      : t('最后一次审核为驳回（请查看驳回理由与重试记录）', 'Last review decision: rejected (see rejection notes and retry records)'))
    : t('尚无审校记录（本报告不构成验收通过）', 'No review records yet (this report does not constitute acceptance)');

  const reviewRows = reviewLog.length
    ? reviewLog.map((r) => `<tr>
      <td>${escapeHtml(fmtTime(r?.createdAt, locale))}</td>
      <td>${escapeHtml(safeText(r?.nodeTitle || r?.nodeId, '—'))}</td>
      <td>${escapeHtml(stateCell(r?.decision, locale))}</td>
      <td>${escapeHtml(safeText(r?.note, '—'))}</td>
      <td class="num">${escapeHtml(String(r?.attempt ?? ''))}${r?.maxRetries ? ` / ${escapeHtml(String(r.maxRetries))}` : ''}</td>
      <td>${escapeHtml(safeText(r?.reviewer, '—'))}${r?.reviewerRole ? ` (${escapeHtml(safeText(r.reviewerRole))})` : ''}</td>
      <td class="mono hash">${escapeHtml(String(r?.outputHash || '').slice(0, 16) || '—')}</td>
    </tr>`).join('\n')
    : `<tr><td colspan="7" class="empty">${t('尚无审校记录。本报告不构成验收通过。', 'No review records. This report does not constitute acceptance.')}</td></tr>`;

  const costBody = costRows.length
    ? costRows.map((row) => `<tr>
      <td>${escapeHtml(safeText(row.item, t('项目', 'Item')))}</td>
      <td>${escapeHtml(safeText(row.slot, '—'))}</td>
      <td class="num">${isConfiguredCost(row.estimatedCost) ? escapeHtml(String(row.estimatedCost)) : t('未配置', 'Not set')}</td>
      <td class="num">${isConfiguredCost(row.actualCost) ? escapeHtml(String(row.actualCost)) : t('未配置', 'Not set')}</td>
      <td>${escapeHtml(safeText(row.note, '—'))}</td>
    </tr>`).join('\n')
    : `<tr><td colspan="5" class="empty">${t('成本未配置（不显示为零额，也不编造金额）。', 'Cost is not configured (shown as not set, never fabricated as zero).')}</td></tr>`;

  const artifactRows = artifacts.length
    ? artifacts.map((item) => `<tr>
      <td>${escapeHtml(item.name)}</td>
      <td class="num">${escapeHtml(fmtBytes(item.bytes))}</td>
      <td class="mono hash">${escapeHtml(String(item.sha256 || '').slice(0, 16) || '—')}</td>
    </tr>`).join('\n')
    : `<tr><td colspan="3" class="empty">${t('本包未包含成片或图片产物。', 'This package contains no film or image artifacts.')}</td></tr>`;

  const checksumRows = checksums.length
    ? checksums.map((item) => `<tr>
      <td>${escapeHtml(safeText(item.path))}</td>
      <td class="mono hash">${escapeHtml(item.sha256)}</td>
    </tr>`).join('\n')
    : `<tr><td colspan="2" class="empty">${t('校验清单为空或尚未生成。', 'Checksum manifest is empty or not generated yet.')}</td></tr>`;

  const demoBanner = sampleNotice
    ? `<div class="demo-banner">
      <b>${escapeHtml(sampleNotice)}</b>
      <span>${t('剧本、画面与成本为离线样板数据；本机配音与 1080P 成片由本机真实合成；审校账本记录本次本机体验中的打回与签字操作。', 'Script, visuals and cost are offline sample data; voice-over and the 1080P film are really composed on this machine; the review ledger records the reject and signature actions taken in this local session.')}</span>
    </div>`
    : (demoMode
      ? `<div class="demo-banner">
      <b>${t('Demo Data（演示样本）', 'Demo Data (sample)')}</b>
      <span>${t('非真人审校 · 非真实 AI 成片 · 不调用任何模型 API', 'No human review · not a real AI film · no model API called')}</span>
    </div>`
      : '');

  const ffmpegNotice = ffmpegMissing
    ? `<div class="notice warn">
      <b>${t('视频未合成：缺少 FFmpeg。', 'Video not composed: FFmpeg is missing.')}</b>
      ${t('本包的 SOP、审校账本与文件哈希仍然有效；视频项不会被伪装成成片。安装 FFmpeg 后可在造物中重新运行合成，或把 ffmpeg.exe 放到应用数据目录的 bin 文件夹。', 'The SOP, review ledger and file hashes in this package remain valid; video items are not disguised as finished films. Install FFmpeg and rerun composition in ZaoWu, or place ffmpeg.exe in the bin folder of the app data directory.')}
    </div>`
    : '';

  // 合规词库筛查摘要：明确仅为词库筛查、未命中不代表合规；需按证据手改的词条绝不展示或生成自动替换词
  const compliance = options.complianceReport && typeof options.complianceReport === 'object' ? options.complianceReport : null;
  const screeningOnlyDisclaimer = t(
    '仅为离线词库筛查结果，不构成法律意见，也不替代平台审核、法务审查或事实核验；未命中不代表合规，命中词条须结合事实依据逐条手改，请勿把筛查措辞直接对外发布。',
    'Screening only: this report comes from an offline keyword list. It is not legal advice and does not replace platform review, legal counsel or fact verification. No hit does not mean compliance; matched terms must be revised manually with evidence.',
  );
  let complianceNotice = '';
  let complianceRows = '';
  if (!compliance) {
    complianceNotice = `<div class="notice muted">${t('本包未随附合规词库筛查报告（仅离线样板成片流程随包生成 compliance-report.json）。', 'No compliance keyword-screening report was provided with this package.')}</div>`;
  } else {
    const hits = Array.isArray(compliance.hits) ? compliance.hits : [];
    const cStatus = String(compliance.status || '');
    const ruleVersion = safeText(compliance.ruleVersion || '', '—');
    const checkedAtText = fmtTime(compliance.checkedAt || '', locale);
    const manualCount = Number(compliance.manualFixRequiredCount) || hits.filter((h) => !(h && h.autoFix === true)).length;
    const autoCount = Number(compliance.autoFixableCount) || hits.filter((h) => h && h.autoFix === true).length;
    const summaryLine = t(
      `检查字段 ${Number(compliance.fieldCount) || 0} 个 · 命中 ${hits.length} 条（阻断级 ${Number(compliance.blockCount) || 0} / 提示级 ${Number(compliance.warnCount) || 0}；需按证据手改 ${manualCount} 条 / 安全项可快捷替换 ${autoCount} 条） · 模式 ${safeText(compliance.mode || '', '—')} · 规则版本 ${ruleVersion} · 校验时间 ${checkedAtText}`,
      `Fields checked: ${Number(compliance.fieldCount) || 0} · hits: ${hits.length} (block ${Number(compliance.blockCount) || 0} / warn ${Number(compliance.warnCount) || 0}; manual with evidence ${manualCount} / safe quick-replace ${autoCount}) · mode ${safeText(compliance.mode || '', '—')} · rules ${ruleVersion} · checked ${checkedAtText}`,
    );
    if (cStatus === 'pass') {
      complianceNotice = `<div class="compliance-ok"><b>${t('词库筛查通过：未命中词库词条（仅为词库筛查，未命中不代表合规）', 'Keyword screening passed: no list terms found (screening only; no hit does not mean compliance)')}</b><br>${escapeHtml(summaryLine)}</div>`;
    } else if (cStatus === 'skipped') {
      complianceNotice = `<div class="notice muted"><b>${t('词库筛查已跳过（模式 off 或该场景已关闭筛查；未命中不代表合规）', 'Keyword screening skipped (mode off or scene disabled; no hit does not mean compliance)')}</b><br>${escapeHtml(summaryLine)}</div>`;
    } else {
      const label = cStatus === 'blocked'
        ? t('词库筛查阻断：命中阻断级词条（strict 模式已拒绝出片）', 'Keyword screening blocked: strict mode rejected this script')
        : t('词库筛查提示：命中词库词条，需按证据逐条手改并交法务 / 甲方复核签字（需依据词条不自动改写）', 'Keyword screening notice: terms found; manual revision with evidence and legal/client sign-off required (evidence-dependent terms are never auto-replaced)');
      complianceNotice = `<div class="notice ${cStatus === 'blocked' ? 'danger' : 'warn'}"><b>${escapeHtml(label)}</b><br>${escapeHtml(summaryLine)}</div>`;
    }
    complianceRows = hits.length
      ? hits.map((h) => {
        const isAuto = h && h.autoFix === true && Boolean(h.suggestion);
        return `<tr>
      <td>${escapeHtml(h.shotNo ? `第 ${h.shotNo} 镜` : t('全局字段', 'Global'))}</td>
      <td>${escapeHtml(safeText(h.fieldLabel || h.field || '—'))}</td>
      <td>${escapeHtml(safeText(h.snippet || '—'))}</td>
      <td>${escapeHtml(safeText(h.word || '—'))}</td>
      <td>${escapeHtml(safeText(h.categoryLabel || h.category || '—'))}</td>
      <td>${escapeHtml(h.level === 'block' ? t('阻断', 'Block') : t('提示', 'Warn'))}</td>
      <td>${escapeHtml(isAuto ? t('安全项 · 可快捷替换', 'Safe item · quick replace') : t('需按证据手改', 'Manual fix with evidence'))}</td>
      <td>${escapeHtml(safeText(isAuto ? h.suggestion : (h.handFixHint || t('请按事实依据与法务意见手改，系统不提供自动替换', 'Revise manually with evidence; no auto replacement')), '—'))}</td>
    </tr>`;
      }).join('\n')
      : `<tr><td colspan="8" class="empty">${t('未命中词库词条（仅为词库筛查，未命中不代表合规）。', 'No list terms found (screening only; no hit does not mean compliance).')}</td></tr>`;
  }
  const complianceTable = compliance
    ? `<table class="grid">
      <thead><tr><th>${t('镜头', 'Shot')}</th><th>${t('字段', 'Field')}</th><th>${t('原文片段', 'Source snippet')}</th><th>${t('命中词条', 'Matched term')}</th><th>${t('类别', 'Category')}</th><th>${t('级别', 'Level')}</th><th>${t('处置', 'Handling')}</th><th>${t('替换建议（仅安全项）/ 手改指引（需按证据）', 'Suggestion (safe items only) / manual guidance (evidence required)')}</th></tr></thead>
      <tbody>
${complianceRows}
      </tbody>
    </table>
    <div class="sub" style="margin-top:6px;">${t('完整结构化报告见包内 compliance-report.json，其哈希已计入 checksums.txt。', 'The full structured report is in compliance-report.json and is covered by checksums.txt.')}</div>
    <div class="sub compliance-disclaimer" data-compliance-disclaimer="1" style="margin-top:6px;"><b>${t('声明', 'Disclaimer')}：</b>${escapeHtml(en ? screeningOnlyDisclaimer : safeText(compliance.disclaimer || screeningOnlyDisclaimer))}</div>`
    : `<div class="sub compliance-disclaimer" data-compliance-disclaimer="1" style="margin-top:6px;"><b>${t('声明', 'Disclaimer')}：</b>${escapeHtml(screeningOnlyDisclaimer)}</div>`;

  const html = `<!doctype html>
<html lang="${en ? 'en' : 'zh-CN'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(projectTitle)} · ${t('验收报告', 'Acceptance Report')}</title>
<style>
  @page { size: A4; margin: 14mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; color: #1f2328; }
  body { font-family: "Noto Sans CJK SC", "Source Han Sans SC", "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif; font-size: 12px; line-height: 1.55; }
  .sheet { max-width: 920px; margin: 0 auto; padding: 10px 4px 28px; }
  h1 { font-size: 22px; margin: 0 0 4px; letter-spacing: .02em; }
  h2 { font-size: 14px; margin: 22px 0 8px; padding-bottom: 5px; border-bottom: 1px solid #d8dcE2; }
  .sub { color: #5b6573; font-size: 11px; }
  .demo-banner { margin: 12px 0 4px; padding: 10px 12px; border: 2px solid #d9480f; background: #fff4e6; color: #a61e00; border-radius: 6px; }
  .demo-banner b { display: block; font-size: 14px; margin-bottom: 2px; }
  .meta { width: 100%; border-collapse: collapse; margin-top: 8px; }
  .meta th { width: 140px; text-align: left; color: #5b6573; font-weight: 500; padding: 4px 0; }
  .meta td { padding: 4px 0; }
  .verdict { margin: 10px 0 0; padding: 9px 12px; background: #f6f8fa; border-left: 3px solid #6b7785; }
  .notice { margin: 10px 0 0; padding: 9px 12px; border-radius: 6px; }
  .notice.warn { background: #fff8e1; border: 1px solid #e0b34d; color: #6b4d00; }
  .notice.danger { background: #fff0f0; border: 1px solid #d9480f; color: #a61e00; }
  .notice.muted { background: #f6f8fa; border: 1px solid #d8dcE2; color: #5b6573; }
  .compliance-ok { margin: 10px 0 0; padding: 10px 12px; border-radius: 6px; background: #ecfdf3; border: 1px solid #3fb950; color: #14532d; }
  .compliance-ok b { font-size: 13px; }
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
    <h1>${escapeHtml(projectTitle)} · ${t('交付验收报告', 'Acceptance Report')}</h1>
    <div class="sub">${t('造物 ZaoWu · 离线生成', 'ZaoWu · generated offline')} · ${escapeHtml(createdAt)}</div>
    ${demoBanner}
    ${ffmpegNotice}
  </header>

  <section>
    <h2>${t('一、项目与版本', '1. Project & Version')}</h2>
    <table class="meta">
      <tr><th>${t('项目名称', 'Project')}</th><td>${escapeHtml(projectTitle)}</td></tr>
      <tr><th>${t('SOP 名称', 'SOP name')}</th><td>${escapeHtml(sopName)}</td></tr>
      <tr><th>SOP ID</th><td class="mono">${escapeHtml(sopId)}</td></tr>
      <tr><th>${t('SOP 版本', 'SOP version')}</th><td>v${escapeHtml(String(sopVersion))}</td></tr>
      <tr><th>SOP SHA-256</th><td class="mono hash">${escapeHtml(String(manifest.sha256 || t('未记录', 'Not recorded')))}</td></tr>
      <tr><th>${t('版本变化', 'Version change')}</th><td>${escapeHtml(version.text)}</td></tr>
      <tr><th>${t('生成人', 'Generated by')}</th><td>${escapeHtml(generatedBy)}</td></tr>
    </table>
  </section>

  <section>
    <h2>${t('二、审校结论', '2. Review Verdict')}</h2>
    <div class="verdict">${escapeHtml(verdict)}</div>
    <table class="grid">
      <thead><tr><th>${t('时间', 'Time')}</th><th>${t('审校节点', 'Review gate')}</th><th>${t('决定', 'Decision')}</th><th>${t('理由 / 修改要求', 'Reason / revision request')}</th><th>${t('重试', 'Retries')}</th><th>${t('审核人', 'Reviewer')}</th><th>${t('输出哈希', 'Output hash')}</th></tr></thead>
      <tbody>
${reviewRows}
      </tbody>
    </table>
    <div class="sub" style="margin-top:6px;">${t(`审校记录共 ${reviewSummary.total} 条：通过 ${reviewSummary.approves} 条 / 驳回 ${reviewSummary.rejects} 条${reviewSummary.rejectedNodeIds.length ? `；被驳回节点：${escapeHtml(reviewSummary.rejectedNodeIds.join('、'))}` : ''}。`, `${reviewSummary.total} review record(s): ${reviewSummary.approves} approved / ${reviewSummary.rejects} rejected${reviewSummary.rejectedNodeIds.length ? `; rejected nodes: ${escapeHtml(reviewSummary.rejectedNodeIds.join(', '))}` : ''}.`)}</div>
  </section>

  <section>
    <h2>${t('三、合规预检摘要', '3. Compliance Pre-check Summary')}</h2>
    ${complianceNotice}
    ${complianceTable}
  </section>

  <section>
    <h2>${t('四、成本记录', '4. Cost Records')}</h2>
    <table class="grid">
      <thead><tr><th>${t('项目', 'Item')}</th><th>${t('模型槽位', 'Model slot')}</th><th>${t('估算费用', 'Estimated cost')}</th><th>${t('实际费用', 'Actual cost')}</th><th>${t('备注', 'Note')}</th></tr></thead>
      <tbody>
${costBody}
      </tbody>
    </table>
    <div class="sub" style="margin-top:6px;">${costConfigured ? t('以上为本地记录值，未做在线计费校验。', 'Values are local records and were not checked against online billing.') : t('未配置成本数据；造物不会在缺少价格数据时编造金额。', 'Cost data is not configured; ZaoWu never fabricates amounts without price data.')}</div>
  </section>

  <section>
    <h2>${t('五、交付产物', '5. Deliverables')}</h2>
    <table class="grid">
      <thead><tr><th>${t('文件名', 'File')}</th><th>${t('大小', 'Size')}</th><th>${t('SHA-256（前 16 位）', 'SHA-256 (first 16)')}</th></tr></thead>
      <tbody>
${artifactRows}
      </tbody>
    </table>
  </section>

  <section>
    <h2>${t('六、校验清单', '6. Checksum Manifest')}</h2>
    <table class="grid">
      <thead><tr><th>${t('文件', 'File')}</th><th>SHA-256</th></tr></thead>
      <tbody>
${checksumRows}
      </tbody>
    </table>
    <div class="sub" style="margin-top:6px;">${t('本报告自身未列入上表，其哈希见包内 checksums.txt；使用 sha256sum -c checksums.txt 可整体校验。', 'This report is not listed above; its hash is in checksums.txt. Verify the whole package with sha256sum -c checksums.txt.')}</div>
  </section>

  <footer class="footer">
    ${t('本报告由造物 ZaoWu 在本地离线生成，不调用模型、不联网、不包含外部脚本或外链。', 'This report was generated offline by ZaoWu. It calls no model, uses no network and contains no external scripts or links.')}
    ${sampleNotice
    ? t('离线演示样板数据：剧本、画面与成本为样板数据；配音与成片由本机真实合成，审校账本记录本机体验操作。', 'Offline demo sample data: script, visuals and cost are samples; voice-over and the film are composed locally; the review ledger records this local session.')
    : (demoMode ? t('Demo Data：演示样本，非真人审校、非真实 AI 成片。', 'Demo Data: sample only, no human review and no real AI film.') : t('审校记录与 SOP 哈希用于交付留痕，不替代客户或平台的最终验收。', 'Review records and SOP hashes are delivery evidence, not a substitute for customer or platform acceptance.'))}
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
    sampleNotice: Boolean(sampleNotice),
    costConfigured,
    versionText: version.text,
    complianceStatus: compliance ? String(compliance.status || '') : 'unavailable',
    complianceHitCount: compliance && Array.isArray(compliance.hits) ? compliance.hits.length : 0,
  };
}

module.exports = {
  REPORT_FILE_NAME,
  buildAcceptanceReport,
  escapeHtml,
  safeText,
  normalizeChecksums,
  normalizeArtifacts,
  normalizeVersionDiff,
  summarizeReview,
  fmtTime,
  isEnglishLocale,
};
