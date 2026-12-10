'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const JSZip = require('jszip');

const { localizeSop } = require('../shared/sop-localize.cjs');
const { exportDeliveryPackage, verifyChecksums } = require('../electron/services/delivery-package.cjs');
const { createReviewRecord } = require('../shared/review-log.cjs');
const { buildAcceptanceReport } = require('../shared/acceptance-report.cjs');

const CN_RE = /[\u4e00-\u9fff]/;

function loadBuiltin(id) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'workflows', `${id}.sop.json`), 'utf8'));
}

function displayText(sop) {
  const parts = [sop.meta?.name, sop.meta?.category, sop.meta?.description];
  (sop.inputs || []).forEach((input) => {
    parts.push(input.label, input.placeholder, input.defaultValue);
    (input.options || []).forEach((option) => parts.push(option));
  });
  (sop.nodes || []).forEach((node) => {
    parts.push(node.title, node.roleLabel);
    (node.outputSchema || []).forEach((field) => parts.push(field.label));
  });
  (sop.edges || []).forEach((edge) => parts.push(edge.label));
  return parts.filter((item) => typeof item === 'string').join('\n');
}

test('英文模式：8 个内置模板的可见文案全部英文化且保留原结构', () => {
  const ids = fs.readdirSync(path.join(__dirname, '..', 'workflows'))
    .filter((name) => name.endsWith('.sop.json'))
    .map((name) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'workflows', name), 'utf8')).meta.id);
  assert.ok(ids.length >= 6);
  ids.forEach((id) => {
    const source = loadBuiltin(id);
    const localized = localizeSop(source, 'en-US');
    assert.equal(localized.meta.id, source.meta.id);
    assert.equal(localized.nodes.length, source.nodes.length);
    assert.equal(localized.edges.length, source.edges.length);
    assert.equal(localized.meta.locale, 'en-US');
    assert.doesNotMatch(displayText(localized), CN_RE, `${id} 可见文案仍有中文`);
  });
});

test('默认演示模板英文模式：模型提示词也已英文化', () => {
  const sop = localizeSop(loadBuiltin('emotion-short-30s'), 'en-US');
  sop.nodes.forEach((node) => {
    assert.doesNotMatch(String(node.systemPrompt || ''), CN_RE, `${node.id} systemPrompt 仍有中文`);
  });
  assert.match(sop.nodes[0].systemPrompt, /structured creative brief/i);
  assert.equal(sop.nodes[6].title, '07 Voice-Over & Subtitle Track');
});

test('旧模板经过 schema 补齐的默认岗位名也会英文化', () => {
  const { normalizeSop } = require('../shared/sop-schema.cjs');
  const raw = loadBuiltin('brand-story-launch');
  raw.nodes.forEach((node) => { delete node.roleLabel; });
  const normalized = normalizeSop(raw);
  assert.ok(normalized.nodes.every((node) => node.roleLabel));
  const localized = localizeSop(normalized, 'en-US');
  localized.nodes.forEach((node) => {
    assert.doesNotMatch(String(node.roleLabel || ''), CN_RE, `${node.id} roleLabel 仍有中文`);
  });
});

test('中文模式与未知模板不做本地化，返回原对象', () => {
  const source = loadBuiltin('emotion-short-30s');
  assert.equal(localizeSop(source, 'zh-CN'), source);
  const custom = { meta: { id: 'my-private-sop', name: '我的模板' }, inputs: [], nodes: [], edges: [] };
  assert.equal(localizeSop(custom, 'en-US'), custom);
});

test('英文交付包：README、成本表头与验收报告均为英文且校验通过', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-en-delivery-'));
  try {
    const videoPath = path.join(dir, 'final.mp4');
    fs.writeFileSync(videoPath, Buffer.from('fake-mp4-bytes-for-english-delivery'));
    const sop = localizeSop(loadBuiltin('emotion-short-30s'), 'en-US');
    const reviewLog = [
      createReviewRecord({
        sopId: sop.meta.id, sopVersion: 1, nodeId: 'n3b_review', nodeTitle: '04 Script Review Gate',
        decision: 'reject', note: 'First shot appears too late', targetNodeId: 'n3_director',
        attempt: 1, maxRetries: 2, output: { act: 1 }, reviewer: 'Producer', reviewerRole: 'Review',
      }),
      createReviewRecord({
        sopId: sop.meta.id, sopVersion: 2, nodeId: 'n3b_review', nodeTitle: '04 Script Review Gate',
        decision: 'approve', note: 'Approved', attempt: 1, maxRetries: 2, output: { act: 1 },
        reviewer: 'Producer', reviewerRole: 'Review',
      }),
    ];
    const res = await exportDeliveryPackage({
      projectTitle: 'English Delivery Demo',
      sop,
      sopVersion: 2,
      manifest: { sha256: 'b'.repeat(64), modelSlots: ['llm'], estimatedCost: 1.5 },
      reviewLog,
      artifacts: [{ path: videoPath, name: 'final.mp4', kind: 'video' }],
      outDir: path.join(dir, 'deliveries'),
      locale: 'en-US',
    });
    assert.equal(res.ok, true);
    const zip = await JSZip.loadAsync(fs.readFileSync(res.zipPath));
    const extractDir = path.join(dir, 'extract');
    for (const [name, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      const dest = path.join(extractDir, name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, await entry.async('nodebuffer'));
    }
    const readme = fs.readFileSync(path.join(extractDir, 'README.md'), 'utf8');
    assert.match(readme, /## Package contents/);
    assert.match(readme, /## How to verify/);
    assert.match(readme, /Review records: 2/);
    assert.doesNotMatch(readme, /文件说明|校验方法|审校记录：/);
    const costCsv = fs.readFileSync(path.join(extractDir, 'cost-report.csv'), 'utf8');
    assert.ok(costCsv.startsWith('Item,SOP version,Model slot,Estimated cost,Actual cost,Note'));
    const report = fs.readFileSync(path.join(extractDir, 'acceptance-report.html'), 'utf8');
    assert.match(report, /<html lang="en">/);
    assert.match(report, /Acceptance Report/);
    assert.match(report, /Review Verdict/);
    assert.match(report, /Checksum Manifest/);
    assert.doesNotMatch(report, /<script/i);
    assert.doesNotMatch(report, /https?:\/\//i);
    const checksum = verifyChecksums(extractDir);
    assert.equal(checksum.ok, true, checksum.errors.join('; '));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('中文交付包零回归：README 与验收报告保持中文', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-zh-delivery-'));
  try {
    const res = await exportDeliveryPackage({
      projectTitle: '中文交付包',
      sop: loadBuiltin('emotion-short-30s'),
      sopVersion: 1,
      manifest: { sha256: 'c'.repeat(64) },
      reviewLog: [],
      artifacts: [],
      outDir: path.join(dir, 'deliveries'),
    });
    assert.equal(res.ok, true);
    const zip = await JSZip.loadAsync(fs.readFileSync(res.zipPath));
    const readme = await zip.file('README.md').async('string');
    const report = await zip.file('acceptance-report.html').async('string');
    const costCsv = await zip.file('cost-report.csv').async('string');
    assert.match(readme, /## 文件说明/);
    assert.match(readme, /审校记录：0 条/);
    assert.match(report, /交付验收报告/);
    assert.ok(costCsv.startsWith('项目,SOP版本,模型槽位,估算费用,实际费用,备注'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('验收报告默认无审校记录时明确声明不构成验收', () => {
  const report = buildAcceptanceReport({ projectTitle: 'Demo', locale: 'en-US' });
  assert.equal(report.ok, true);
  assert.match(report.html, /does not constitute acceptance/i);
  assert.match(report.html, /No review records/);
});
