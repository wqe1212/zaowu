'use strict';
/**
 * 交付包：成片 + SOP + 审校账本 + 成本报告 + SHA-256 校验清单。
 * 产物是一份可交给客户/平台/法务的 zip，不依赖造物客户端即可核对。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
// 启动段瘦身（工单 47）：JSZip 延后到导出压缩包时再加载。
let __zwJSZip = null;
function loadJSZip() {
  if (!__zwJSZip) __zwJSZip = require('jszip');
  return __zwJSZip;
}
const { summarizeReviewLog, reviewLogToCsv } = require('../../shared/review-log.cjs');
const { buildAcceptanceReport } = require('../../shared/acceptance-report.cjs');

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function safeName(name, fallback = 'artifact') {
  const base = path.basename(String(name || '')).replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-').trim();
  return base && base !== '.' && base !== '..' ? base : fallback;
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function uniqueName(used, name) {
  let candidate = name;
  let i = 2;
  while (used.has(candidate)) {
    const ext = path.extname(name);
    const stem = ext ? name.slice(0, -ext.length) : name;
    candidate = `${stem}-${i}${ext}`;
    i += 1;
  }
  used.add(candidate);
  return candidate;
}

function isInsideAllowedRoots(targetPath, allowedRoots) {
  if (!Array.isArray(allowedRoots) || allowedRoots.length === 0) return true;
  const resolvedTarget = path.resolve(String(targetPath || ''));
  return allowedRoots.some((root) => {
    if (!root) return false;
    const rel = path.relative(path.resolve(String(root)), resolvedTarget);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
}

function copyArtifact(srcPath, destDir, usedNames, fallbackName = '', allowedRoots = null) {
  if (!srcPath) {
    return { ok: false, error: '素材不存在：(空)' };
  }
  if (!isInsideAllowedRoots(srcPath, allowedRoots)) {
    return { ok: false, error: `素材路径超出项目允许目录范围：${path.basename(String(srcPath))}` };
  }
  if (!fs.existsSync(srcPath) || !fs.statSync(srcPath).isFile()) {
    return { ok: false, error: `素材不存在：${srcPath || '(空)'}` };
  }
  const legacyBase = path.basename(String(srcPath));
  const asciiFallback = !fallbackName && /^成片-1080p\.mp4$/i.test(legacyBase) ? 'video-1080p.mp4' : '';
  const name = uniqueName(usedNames, safeName(fallbackName || asciiFallback || path.basename(srcPath)));
  const dest = path.join(destDir, name);
  fs.copyFileSync(srcPath, dest);
  return { ok: true, source: srcPath, name, dest, bytes: fs.statSync(dest).size, sha256: sha256File(dest) };
}

function buildReadme({ projectTitle, sop, sopVersion, manifest, reviewSummary, artifacts, costRows, createdAt, demoMode = false, sampleNotice = '', ffmpegMissing = false, versionDiff = null, locale = 'zh-CN', hasComplianceReport = false }) {
  const en = /^en(-|$)/i.test(String(locale || ''));
  const t = (zh, english) => (en ? english : zh);
  const lines = [
    `# ${projectTitle || sop?.meta?.name || t('造物交付包', 'ZaoWu Delivery Package')}`,
    '',
  ];
  if (sampleNotice) {
    lines.push(
      `> **${sampleNotice}**`,
      '>',
      t('> 剧本、画面与成本为离线样板数据；本机配音与 1080P 成片由本机真实合成；审校账本记录本次本机体验中的打回与签字操作。', '> Script, visuals and cost are offline sample data; voice-over and the 1080P film are really composed on this machine; the review ledger records the reject and signature actions taken in this local session.'),
      '',
    );
  } else if (demoMode) {
    lines.push(
      t('> **Demo Data（演示样本）**', '> **Demo Data (sample)**'),
      '>',
      t('> 本包用于演示交付流程与证据结构，**非真人审校、非真实 AI 成片**；不调用任何模型 API，不代表真实项目验收结果。', '> This package demonstrates the delivery flow and evidence structure. It is **not a human review and not a real AI film**; no model API is called and it does not represent real project acceptance.'),
      '',
    );
  }
  lines.push(
    en ? `- Generated at: ${createdAt}` : `- 生成时间：${createdAt}`,
    en
      ? `- SOP: ${sop?.meta?.name || 'Untitled'} (${sop?.meta?.id || 'No ID'})`
      : `- SOP：${sop?.meta?.name || '未命名'}（${sop?.meta?.id || '无 ID'}）`,
    en ? `- SOP version: v${sopVersion}` : `- SOP 版本：v${sopVersion}`,
    en ? `- SOP SHA-256: ${manifest?.sha256 || '(not recorded)'}` : `- SOP SHA-256：${manifest?.sha256 || '(未记录)'}`,
    en
      ? `- Review records: ${reviewSummary.total} (approved ${reviewSummary.approves} / rejected ${reviewSummary.rejects})`
      : `- 审校记录：${reviewSummary.total} 条（通过 ${reviewSummary.approves} / 驳回 ${reviewSummary.rejects}）`,
    en
      ? `- Version change: ${versionDiff?.summaryText ? `v${versionDiff.from} → v${versionDiff.to} · ${versionDiff.summaryText}` : 'No previous version (first version)'}`
      : `- 版本变化：${versionDiff?.summaryText ? `v${versionDiff.from} → v${versionDiff.to} · ${versionDiff.summaryText}` : '无上一版（首版）'}`,
    '',
  );
  if (ffmpegMissing) {
    lines.push(
      t('## 未合成项', '## Not composed'),
      '',
      t('- 视频未合成：本机缺少 FFmpeg。', '- Video not composed: FFmpeg is missing on this machine.'),
      t('- SOP、审校账本与文件哈希不受影响，仍可正常校验。', '- The SOP, review ledger and file hashes are unaffected and remain verifiable.'),
      t('- 安装 FFmpeg 后可在造物中重新运行合成；也可把 ffmpeg.exe 放入应用数据目录的 bin 文件夹。', '- Install FFmpeg and rerun composition in ZaoWu, or place ffmpeg.exe in the bin folder of the app data directory.'),
      '',
    );
  }
  lines.push(
    t('## 文件说明', '## Package contents'),
    '',
    t('- `sop/`：本版明文工作流 `.sop.json`，可直接文本编辑或进 Git。', '- `sop/`: the plain-text workflow `.sop.json` for this version; edit directly or commit to Git.'),
    t('- `review-log.json`：审校账本，记录审校节点、驳回理由、重试次数、输出哈希。', '- `review-log.json`: the review ledger with review gates, rejection reasons, retry counts and output hashes.'),
    t('- `review-log.csv`：同一账本的表格版，便于客户/财务查看。', '- `review-log.csv`: the same ledger as a spreadsheet for clients and finance.'),
    ...(hasComplianceReport ? [t('- `compliance-report.json`：合规违禁词词库筛查报告（命中镜头、字段、原文片段、词条、类别、级别、处置与手改指引；仅为离线词库筛查，未命中不代表合规，需按证据手改的词条不提供自动替换词）。', '- `compliance-report.json`: compliance keyword-screening report (matched shot, field, source snippet, term, category, level, handling and manual guidance; offline screening only, no hit does not mean compliance; evidence-dependent terms have no auto replacement).')] : []),
    t('- `cost-report.csv`：本版成本估算/实际记录（没有价格数据时留空，不编造）。', '- `cost-report.csv`: estimated/actual cost for this version (left empty when no price data exists, never fabricated).'),
    t('- `acceptance-report.html`：离线验收报告，含审校结论、成本、版本变化、产物与校验清单，可直接打印或存档。', '- `acceptance-report.html`: offline acceptance report with verdict, cost, version change, artifacts and checksums; print or archive it directly.'),
    t('- `final/`：成片/图片/音频等交付物。', '- `final/`: films, images, audio and other deliverables.'),
    t('- `checksums.txt`：所有文件的 SHA-256，可用 `sha256sum -c checksums.txt` 校验。', '- `checksums.txt`: SHA-256 for every file; verify with `sha256sum -c checksums.txt`.'),
    '',
    t('## 校验方法', '## How to verify'),
    '',
    t('Windows PowerShell：', 'Windows PowerShell:'),
    '```powershell',
    t('Get-FileHash .\\final\\<文件名> -Algorithm SHA256', 'Get-FileHash .\\final\\<file-name> -Algorithm SHA256'),
    '```',
    '',
    t('macOS / Linux：', 'macOS / Linux:'),
    '```bash',
    'sha256sum -c checksums.txt',
    '```',
    '',
    t('## 成本', '## Cost'),
    '',
  );
  if (Array.isArray(costRows) && costRows.length) {
    lines.push(t('| 项目 | SOP 版本 | 模型槽位 | 估算 | 实际 | 备注 |', '| Item | SOP version | Model slot | Estimated | Actual | Note |'));
    lines.push('|---|---|---|---|---|---|');
    costRows.forEach((row) => {
      lines.push(`| ${row.item || ''} | ${row.sopVersion || `v${sopVersion}`} | ${row.modelSlot || ''} | ${row.estimatedCost ?? ''} | ${row.actualCost ?? ''} | ${row.note || ''} |`);
    });
  } else {
    lines.push(t('本包未提供成本明细；造物不会在缺少价格数据时编造金额。', 'No cost breakdown was provided; ZaoWu never fabricates amounts without price data.'));
  }
  lines.push('', t('## 审校摘要', '## Review summary'), '');
  lines.push(en
    ? `- Last decision: ${reviewSummary.lastDecision || 'None'}`
    : `- 最后决定：${reviewSummary.lastDecision || '无'}`);
  lines.push(en
    ? `- Last time: ${reviewSummary.lastAt || 'None'}`
    : `- 最后时间：${reviewSummary.lastAt || '无'}`);
  lines.push(en
    ? `- Rejected nodes: ${reviewSummary.rejectedNodeIds.length ? reviewSummary.rejectedNodeIds.join(', ') : 'None'}`
    : `- 被驳回节点：${reviewSummary.rejectedNodeIds.length ? reviewSummary.rejectedNodeIds.join('、') : '无'}`);
  lines.push('', t('> 本交付包由造物 ZaoWu 生成；SOP 与审校记录是交付证据，不替代客户/平台的最终验收。', '> Generated by ZaoWu. The SOP and review records are delivery evidence, not a substitute for customer or platform acceptance.'));
  return lines.join('\n') + '\n';
}

async function exportDeliveryPackage({
  projectTitle = '',
  sop,
  sopVersion = 1,
  manifest = null,
  reviewLog = [],
  artifacts = [],
  costRows = [],
  outDir,
  allowedRoots = null,
  createdAt = new Date().toISOString(),
  demoMode = false,
  sampleNotice = '',
  ffmpegMissing = false,
  versionDiff = null,
  locale = 'zh-CN',
  complianceReport = null,
} = {}) {
  const en = /^en(-|$)/i.test(String(locale || ''));
  const t = (zh, english) => (en ? english : zh);
  if (!sop || typeof sop !== 'object') return { ok: false, error: t('缺少 SOP 内容', 'Missing SOP content') };
  if (!outDir) return { ok: false, error: t('缺少交付包输出目录', 'Missing delivery package output directory') };
  if (!isInsideAllowedRoots(outDir, allowedRoots)) {
    return { ok: false, error: t('交付包输出目录超出项目允许目录范围', 'Delivery package output directory is outside the allowed project roots') };
  }
  const root = ensureDir(path.resolve(outDir));
  const workDir = ensureDir(path.join(root, `.delivery-${Date.now().toString(36)}`));
  const finalDir = ensureDir(path.join(workDir, 'final'));
  const sopDir = ensureDir(path.join(workDir, 'sop'));
  const used = new Set();
  const copied = [];
  const skipped = [];

  for (const item of Array.isArray(artifacts) ? artifacts : []) {
    const src = typeof item === 'string' ? item : item?.path;
    const name = typeof item === 'string' ? '' : item?.name;
    const res = copyArtifact(src, finalDir, used, name, allowedRoots);
    if (res.ok) copied.push(res);
    else skipped.push(res.error);
  }

  const sopName = safeName(`${sop?.meta?.id || 'workflow'}.v${sopVersion}.sop.json`, 'workflow.sop.json');
  fs.writeFileSync(path.join(sopDir, sopName), JSON.stringify(sop, null, 2) + '\n', 'utf8');

  const reviewSummary = summarizeReviewLog(reviewLog);
  fs.writeFileSync(path.join(workDir, 'review-log.json'), JSON.stringify(reviewLog, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(workDir, 'review-log.csv'), reviewLogToCsv(reviewLog), 'utf8');

  // 合规预检报告随包落盘：其哈希随后由 checksums.txt 统一收录，verifyChecksums 会一并校验
  const compliance = complianceReport && typeof complianceReport === 'object' ? complianceReport : null;
  if (compliance) {
    fs.writeFileSync(path.join(workDir, 'compliance-report.json'), JSON.stringify(compliance, null, 2) + '\n', 'utf8');
  }

  const costHeader = en
    ? 'Item,SOP version,Model slot,Estimated cost,Actual cost,Note\n'
    : '项目,SOP版本,模型槽位,估算费用,实际费用,备注\n';
  const costBody = (Array.isArray(costRows) && costRows.length ? costRows : [{
    item: projectTitle || sop?.meta?.name || t('项目', 'Project'),
    sopVersion: `v${sopVersion}`,
    modelSlot: manifest?.modelSlots?.join(' / ') || '',
    estimatedCost: manifest?.estimatedCost ?? '',
    actualCost: '',
    note: t('未提供逐项成本数据', 'No itemized cost data provided'),
  }]).map((row) => [
    row.item, row.sopVersion, row.modelSlot, row.estimatedCost ?? '', row.actualCost ?? '', row.note || '',
  ].map((v) => {
    const text = String(v ?? '');
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }).join(',')).join('\n') + '\n';
  fs.writeFileSync(path.join(workDir, 'cost-report.csv'), costHeader + costBody, 'utf8');

  fs.writeFileSync(path.join(workDir, 'README.md'), buildReadme({
    projectTitle, sop, sopVersion, manifest, reviewSummary, artifacts: copied, costRows, createdAt,
    demoMode, sampleNotice, ffmpegMissing, versionDiff, locale, hasComplianceReport: Boolean(compliance),
  }), 'utf8');

  // 验收报告在最终 checksums.txt 之前生成：报告内列出其余文件的哈希，自身哈希由 checksums.txt 收录。
  const collectFiles = (dir) => {
    const files = [];
    const walkForReport = (current) => {
      fs.readdirSync(current, { withFileTypes: true }).forEach((entry) => {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) walkForReport(full);
        else if (entry.isFile()) files.push(full);
      });
    };
    walkForReport(dir);
    return files;
  };
  const preReportChecksums = collectFiles(workDir)
    .map((file) => `${sha256File(file)}  ${path.relative(workDir, file).replace(/\\/g, '/')}`)
    .sort();
  const acceptanceReport = buildAcceptanceReport({
    projectTitle,
    sop,
    sopVersion,
    manifest,
    reviewLog,
    cost: costRows,
    artifacts: copied,
    checksums: preReportChecksums,
    versionDiff,
    demoMode,
    sampleNotice,
    ffmpegMissing,
    createdAt,
    locale,
    complianceReport: compliance,
  });
  fs.writeFileSync(path.join(workDir, acceptanceReport.fileName), acceptanceReport.html, 'utf8');

  const allFiles = [];
  const walk = (dir) => {
    fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) allFiles.push(full);
    });
  };
  walk(workDir);
  const checksumLines = allFiles
    .map((file) => `${sha256File(file)}  ${path.relative(workDir, file).replace(/\\/g, '/')}`)
    .sort();
  fs.writeFileSync(path.join(workDir, 'checksums.txt'), checksumLines.join('\n') + '\n', 'utf8');

  const zip = new (loadJSZip())();
  const zipEntries = [];
  const addDir = (dir, prefix = '') => {
    fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
      const full = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) addDir(full, rel);
      else if (entry.isFile()) {
        const relNorm = rel.replace(/\\/g, '/');
        const buf = fs.readFileSync(full);
        // 已压缩媒体（MP4 / PNG 等）再 deflate 几乎不省体积却耗时明显，直接 STORE 无损写入；文本类仍走 DEFLATE。
        const alreadyCompressed = ['.mp4', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.zip'].includes(path.extname(full).toLowerCase());
        if (alreadyCompressed) zip.file(relNorm, buf, { compression: 'STORE' });
        else zip.file(relNorm, buf);
        zipEntries.push(relNorm);
      }
    });
  };
  addDir(workDir);
  const safeProject = safeName(projectTitle || sop?.meta?.name || 'zaowu', 'zaowu').replace(/\.zip$/i, '');
  const zipName = `${safeProject}.v${sopVersion}.delivery.zip`;
  const zipPath = path.join(root, zipName);
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  const tmpZip = `${zipPath}.${process.pid}.part`;
  fs.writeFileSync(tmpZip, buffer);
  fs.renameSync(tmpZip, zipPath);
  const zipSha = sha256File(zipPath);

  // 清理临时目录；只保留 zip
  try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}

  return {
    ok: true,
    zipPath,
    zipName,
    zipSha256: zipSha,
    bytes: fs.statSync(zipPath).size,
    files: zipEntries,
    artifacts: copied,
    skipped,
    reviewSummary,
    checksums: checksumLines,
    acceptanceReport: {
      fileName: acceptanceReport.fileName,
      verdict: acceptanceReport.verdict,
      demoMode: acceptanceReport.demoMode,
      sampleNotice: acceptanceReport.sampleNotice,
      costConfigured: acceptanceReport.costConfigured,
      versionText: acceptanceReport.versionText,
      complianceStatus: acceptanceReport.complianceStatus,
      complianceHitCount: acceptanceReport.complianceHitCount,
    },
    complianceReport: compliance ? {
      fileName: 'compliance-report.json',
      status: compliance.status || '',
      ruleVersion: compliance.ruleVersion || '',
      totalHits: Number(compliance.totalHits) || 0,
      blockCount: Number(compliance.blockCount) || 0,
      warnCount: Number(compliance.warnCount) || 0,
    } : null,
    reportHtml: acceptanceReport.html,
  };
}

function verifyChecksums(dir) {
  const root = path.resolve(dir);
  const checksumPath = path.join(root, 'checksums.txt');
  if (!fs.existsSync(checksumPath)) return { ok: false, errors: ['缺少 checksums.txt'] };
  const errors = [];
  const checked = [];
  fs.readFileSync(checksumPath, 'utf8').split(/\r?\n/).forEach((line) => {
    const match = line.match(/^([a-f0-9]{64})\s{2}(.+)$/i);
    if (!match) return;
    const [, expected, rel] = match;
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) {
      errors.push(`缺少文件：${rel}`);
      return;
    }
    const actual = sha256File(file);
    checked.push(rel);
    if (actual !== expected.toLowerCase()) errors.push(`哈希不一致：${rel}`);
  });
  return { ok: errors.length === 0 && checked.length > 0, errors, checked };
}

module.exports = {
  exportDeliveryPackage,
  verifyChecksums,
  sha256File,
  safeName,
};
