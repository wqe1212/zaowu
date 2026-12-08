'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  buildAcceptanceReport,
  escapeHtml,
  REPORT_FILE_NAME,
} = require('../shared/acceptance-report.cjs');

const SOP = {
  meta: { id: 'emotion-short-30s', name: '情绪短片 30 秒', version: '1.0.0' },
  nodes: [{ id: 'n1', title: '开场' }],
};
const MANIFEST = {
  version: 2,
  sha256: 'a'.repeat(64),
  modelSlots: ['llm', 'tts'],
  estimatedCost: 12.5,
};

function makeChecksums(count = 3) {
  return Array.from({ length: count }, (_, i) => ({
    path: `final/file-${String(i + 1).padStart(3, '0')}.txt`,
    sha256: String(i + 1).padStart(64, '0'),
  }));
}

test('生成基本验收报告：项目名、SOP 名、版本与 SOP 哈希齐全', () => {
  const res = buildAcceptanceReport({
    projectTitle: '我的第一支片',
    sop: SOP,
    sopVersion: 2,
    manifest: MANIFEST,
    reviewLog: [],
    createdAt: '2026-12-08T00:00:00.000Z',
  });
  assert.equal(res.ok, true);
  assert.equal(res.fileName, REPORT_FILE_NAME);
  assert.match(res.html, /我的第一支片/);
  assert.match(res.html, /情绪短片 30 秒/);
  assert.match(res.html, /v2/);
  assert.match(res.html, new RegExp('a{64}'));
});

test('空审校账本不写“通过”，明确显示尚无审校记录', () => {
  const res = buildAcceptanceReport({ sop: SOP, reviewLog: [] });
  assert.equal(res.reviewSummary.hasRecords, false);
  assert.match(res.verdict, /尚无审校记录/);
  assert.match(res.verdict, /不构成验收通过/);
  assert.match(res.html, /本报告不构成验收通过/);
  assert.equal(res.reviewSummary.total, 0);
});

test('有审校账本时展示驳回理由、审核人和重试次数', () => {
  const res = buildAcceptanceReport({
    sop: SOP,
    reviewLog: [
      {
        decision: 'reject',
        nodeId: 'n1',
        nodeTitle: '开场',
        note: '把雨夜改成清晨',
        reviewer: '禹建喜',
        reviewerRole: '导演',
        attempt: 1,
        maxRetries: 3,
        outputHash: 'b'.repeat(64),
        createdAt: '2026-12-08T01:00:00.000Z',
      },
    ],
  });
  assert.match(res.html, /把雨夜改成清晨/);
  assert.match(res.html, /禹建喜/);
  assert.match(res.html, /1 \/ 3/);
  assert.match(res.verdict, /驳回/);
});

test('成本缺失显示“未配置”，不写成 0 元', () => {
  const res = buildAcceptanceReport({ sop: SOP, reviewLog: [], cost: null, manifest: {} });
  assert.equal(res.costConfigured, false);
  assert.match(res.html, /未配置/);
  assert.doesNotMatch(res.html, /0 元/);
});

test('成本存在时展示估算与实际费用', () => {
  const res = buildAcceptanceReport({
    sop: SOP,
    cost: { item: '配音', estimatedCost: 3.2, actualCost: 2.8, note: 'Fish Audio' },
  });
  assert.equal(res.costConfigured, true);
  assert.match(res.html, /3\.2/);
  assert.match(res.html, /2\.8/);
  assert.match(res.html, /Fish Audio/);
});

test('未提供 cost 时自动使用 manifest.estimatedCost，不编造其他金额', () => {
  const res = buildAcceptanceReport({ sop: SOP, manifest: MANIFEST, cost: null });
  assert.equal(res.costConfigured, true);
  assert.match(res.html, /12\.5/);
});

test('版本 diff 有上一版时显示 from → to 与摘要', () => {
  const res = buildAcceptanceReport({
    sop: SOP,
    versionDiff: { from: 1, to: 2, summaryText: '节点 +2 · 参数 ~1' },
  });
  assert.match(res.html, /v1 → v2/);
  assert.match(res.html, /节点 \+2/);
});

test('首版没有上一版时明确显示“无上一版”', () => {
  const res = buildAcceptanceReport({ sop: SOP, versionDiff: null });
  assert.match(res.html, /无上一版（首版）/);
});

test('用户文本中的 HTML/脚本被严格转义', () => {
  const res = buildAcceptanceReport({
    projectTitle: '<img src=x onerror=alert(1)>',
    sop: { meta: { id: 'x', name: '<script>alert("x")</script>' } },
    reviewLog: [{ decision: 'reject', nodeId: 'n1', nodeTitle: '开场', note: '<b>加粗</b>', reviewer: 'a', outputHash: 'c'.repeat(64), createdAt: '2026-12-08T00:00:00Z' }],
  });
  assert.match(res.html, /&lt;script&gt;/);
  assert.doesNotMatch(res.html, /<script>alert/);
  assert.match(res.html, /&lt;b&gt;加粗&lt;\/b&gt;/);
});

test('报告本身不含任何 <script> 标签', () => {
  const res = buildAcceptanceReport({ sop: SOP, reviewLog: [] });
  assert.doesNotMatch(res.html, /<script/i);
});

test('报告不含 http(s) 外链，也不含 link/img/src 外链载体', () => {
  const res = buildAcceptanceReport({
    sop: SOP,
    projectTitle: '项目 https://example.com/a',
    reviewLog: [],
  });
  assert.doesNotMatch(res.html, /https?:\/\//i);
  assert.doesNotMatch(res.html, /<link/i);
  assert.doesNotMatch(res.html, /<img/i);
  assert.doesNotMatch(res.html, /\ssrc=/i);
});

test('自带 A4 打印 CSS 与分页保护', () => {
  const res = buildAcceptanceReport({ sop: SOP });
  assert.match(res.html, /@page\s*\{[^}]*size:\s*A4/i);
  assert.match(res.html, /page-break-inside:\s*avoid/i);
  assert.match(res.html, /@media print/i);
});

test('大校验清单全部保留，不丢哈希', () => {
  const checksums = makeChecksums(120);
  const res = buildAcceptanceReport({ sop: SOP, checksums });
  checksums.forEach((item) => {
    assert.match(res.html, new RegExp(item.sha256));
    assert.match(res.html, new RegExp(item.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  });
});

test('checksums 同时支持字符串行与对象格式', () => {
  const line = `${'d'.repeat(64)}  final/a.mp4`;
  const res = buildAcceptanceReport({
    sop: SOP,
    checksums: [line, { path: 'final/b.png', sha256: 'e'.repeat(64) }],
  });
  assert.match(res.html, /final\/a\.mp4/);
  assert.match(res.html, /final\/b\.png/);
  assert.match(res.html, new RegExp('d{64}'));
  assert.match(res.html, new RegExp('e{64}'));
});

test('Demo Data 模式在顶部强标注，并说明非真人审校、非真实 AI 成片', () => {
  const res = buildAcceptanceReport({ sop: SOP, demoMode: true });
  assert.equal(res.demoMode, true);
  assert.match(res.html, /Demo Data（演示样本）/);
  assert.match(res.html, /非真人审校/);
  assert.match(res.html, /非真实 AI 成片/);
});

test('缺少 FFmpeg 时标注未合成，并说明不影响哈希校验', () => {
  const res = buildAcceptanceReport({ sop: SOP, ffmpegMissing: true });
  assert.match(res.html, /缺少 FFmpeg/);
  assert.match(res.html, /未合成/);
  assert.match(res.html, /哈希仍然有效/);
});

test('没有产物时明确写“未包含成片”，不伪造文件表', () => {
  const res = buildAcceptanceReport({ sop: SOP, artifacts: [] });
  assert.match(res.html, /本包未包含成片或图片产物/);
});

test('产物包含文件名、大小与哈希前缀', () => {
  const res = buildAcceptanceReport({
    sop: SOP,
    artifacts: [{ name: '成片.mp4', bytes: 2048, sha256: 'f'.repeat(64) }],
  });
  assert.match(res.html, /成片\.mp4/);
  assert.match(res.html, /2\.0 KB/);
  assert.match(res.html, new RegExp('f{16}'));
});

test('escapeHtml 处理单引号、双引号与 &', () => {
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
});
