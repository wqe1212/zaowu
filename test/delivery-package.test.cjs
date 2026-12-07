'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const JSZip = require('jszip');

const { exportDeliveryPackage, verifyChecksums } = require('../electron/services/delivery-package.cjs');
const { createReviewRecord } = require('../shared/review-log.cjs');

function makeSop() {
  return {
    schemaVersion: '1.0',
    meta: { id: 'delivery-demo', name: '交付包演示', version: '1.0.0' },
    inputs: [{ key: 'topic', label: '主题', type: 'text' }],
    nodes: [
      { id: 'n1', title: '01 输入', kind: 'input', slot: 'none' },
      { id: 'n2', title: '02 审校', kind: 'review', slot: 'none', requiresReview: true },
    ],
    edges: [{ id: 'e1', source: 'n1', target: 'n2', edgeType: 'flow' }],
  };
}

test('交付包包含成片、SOP、审校账本、成本报告与 SHA-256 清单，可离线校验', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-delivery-'));
  const outDir = path.join(dir, 'deliveries');
  try {
    const videoPath = path.join(dir, 'final.mp4');
    fs.writeFileSync(videoPath, Buffer.from('fake-mp4-bytes-for-checksum-test'));
    const sop = makeSop();
    const reviewLog = [
      createReviewRecord({
        sopId: 'delivery-demo', sopVersion: 3, nodeId: 'n2', nodeTitle: '02 审校',
        decision: 'reject', note: '第 1 镜产品露出太晚', targetNodeId: 'n1',
        attempt: 1, maxRetries: 2, output: { shot: 1 }, reviewer: '制片人', reviewerRole: '制片',
      }),
      createReviewRecord({
        sopId: 'delivery-demo', sopVersion: 3, nodeId: 'n2', nodeTitle: '02 审校',
        decision: 'approve', note: '通过', attempt: 1, maxRetries: 2, output: { shot: 1, fixed: true },
        reviewer: '制片人', reviewerRole: '制片',
      }),
    ];
    const res = await exportDeliveryPackage({
      projectTitle: '交付包演示项目',
      sop,
      sopVersion: 3,
      manifest: { sha256: 'a'.repeat(64), modelSlots: ['llm', 'video'], estimatedCost: 12.5 },
      reviewLog,
      artifacts: [{ path: videoPath, name: 'final.mp4', kind: 'video' }],
      costRows: [{ item: '交付包演示项目', sopVersion: 'v3', modelSlot: 'llm / video', estimatedCost: 12.5, actualCost: 11.8, note: '测试数据' }],
      outDir,
    });
    assert.equal(res.ok, true);
    assert.ok(fs.existsSync(res.zipPath));
    assert.ok(res.zipSha256.length === 64);
    assert.ok(res.files.includes('checksums.txt'));
    assert.ok(res.files.includes('review-log.json'));
    assert.ok(res.files.includes('review-log.csv'));
    assert.ok(res.files.includes('cost-report.csv'));
    assert.ok(res.files.includes('README.md'));
    assert.ok(res.files.some((name) => name.startsWith('final/')));

    const zip = await JSZip.loadAsync(fs.readFileSync(res.zipPath));
    const extractDir = path.join(dir, 'extract');
    for (const [name, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      const dest = path.join(extractDir, name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, await entry.async('nodebuffer'));
    }
    const checksum = verifyChecksums(extractDir);
    assert.equal(checksum.ok, true, checksum.errors.join('; '));
    assert.ok(checksum.checked.length >= 5);
    const readme = fs.readFileSync(path.join(extractDir, 'README.md'), 'utf8');
    assert.match(readme, /SHA-256/);
    assert.match(readme, /审校记录：2 条/);
    const log = JSON.parse(fs.readFileSync(path.join(extractDir, 'review-log.json'), 'utf8'));
    assert.equal(log.length, 2);
    assert.equal(log[0].decision, 'reject');

    // 篡改一个文件后，校验必须失败
    fs.appendFileSync(path.join(extractDir, 'final', 'final.mp4'), 'tampered');
    const tampered = verifyChecksums(extractDir);
    assert.equal(tampered.ok, false);
    assert.ok(tampered.errors.some((e) => /哈希不一致/.test(e)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('交付包拒绝空 SOP 与缺失输出目录', async () => {
  const res1 = await exportDeliveryPackage({ sop: null, outDir: os.tmpdir() });
  assert.equal(res1.ok, false);
  const res2 = await exportDeliveryPackage({ sop: makeSop(), outDir: '' });
  assert.equal(res2.ok, false);
});

test('交付包强制拦截越出 allowedRoots 白名单的外部敏感文件与输出目录', async () => {
  const safeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-safe-root-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-outside-root-'));
  try {
    const outsideSecret = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(outsideSecret, 'never-pack-me', 'utf8');
    const safeVideo = path.join(safeDir, 'ok.mp4');
    fs.writeFileSync(safeVideo, 'ok-video-bytes', 'utf8');

    const blockedOut = await exportDeliveryPackage({
      sop: makeSop(),
      outDir: path.join(outsideDir, 'deliveries'),
      allowedRoots: [safeDir],
    });
    assert.equal(blockedOut.ok, false);
    assert.match(blockedOut.error, /超出项目允许目录范围/);

    const okPkg = await exportDeliveryPackage({
      sop: makeSop(),
      outDir: path.join(safeDir, 'deliveries'),
      artifacts: [safeVideo, outsideSecret],
      allowedRoots: [safeDir],
    });
    assert.equal(okPkg.ok, true);
    assert.ok(okPkg.files.includes('final/ok.mp4'));
    assert.ok(!okPkg.files.some((f) => f.includes('secret.txt')));
    assert.ok(okPkg.skipped.some((msg) => /超出项目允许目录范围/.test(msg)));
  } finally {
    fs.rmSync(safeDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});
