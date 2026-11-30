'use strict';
/**
 * U401 批量出片串行队列引擎单测：
 * - CSV 解析（BOM、引号逗号、中英文表头兼容、缺失必填项阻断）
 * - 3 行 CSV 串行执行（严禁并发）、第 2 行失败、U202 行号目录命名
 * - UTF-8 BOM 素材清单.csv 字段与内容核验
 * - 中途 cancel 保留已完成行、failedOnly 仅重试失败行
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const batchRunner = require('../electron/services/batch-runner.cjs');

const makeTmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `zaowu-batch-${name}-`));

const DEMO_SOP = {
  schemaVersion: '1.0',
  meta: { id: 'ecommerce-ad-variants', name: '电商投流素材裂变' },
  inputs: [
    { key: 'productName', label: '商品名称', type: 'text', required: true, defaultValue: '' },
    { key: 'sellingPoints', label: '核心卖点', type: 'textarea', required: true, defaultValue: '' },
    { key: 'hookType', label: '钩子类型', type: 'select', options: ['痛点提问', '反差对比', '直接演示'], required: true, defaultValue: '痛点提问' },
  ],
  nodes: [],
  edges: [],
};

test('U401 previewBatchCsv：支持 UTF-8 BOM、引号内逗号、key 与中文 label 混合表头，并标出缺必填问题行', () => {
  const csvWithBadRow = '\uFEFF商品名称,sellingPoints,钩子类型,备注列\r\n'
    + '"轻量保温杯,350ml","单手开盖,长效保冷",反差对比,第一组\r\n'
    + ',"缺少商品名这一必填项",直接演示,问题行\r\n';

  const preview = batchRunner.previewBatchCsv({ csvText: csvWithBadRow, sop: DEMO_SOP });
  assert.equal(preview.ok, true);
  assert.equal(preview.totalRows, 2);
  assert.equal(preview.validRows, 1);
  assert.equal(preview.invalidRows, 1);
  assert.equal(preview.canStart, false, '存在缺失必填字段的问题行时必须禁止启动');
  assert.equal(preview.rows[0].valid, true);
  assert.equal(preview.rows[0].inputs.productName, '轻量保温杯,350ml');
  assert.equal(preview.rows[0].inputs.sellingPoints, '单手开盖,长效保冷');
  assert.equal(preview.rows[0].inputs.hookType, '反差对比');
  assert.equal(preview.rows[1].valid, false);
  assert.match(preview.rows[1].errors[0], /商品名称/);
  assert.equal(preview.unmappedColumns.length, 1);
  assert.equal(preview.unmappedColumns[0].header, '备注列');
});

test('U401 3 行 CSV 严格串行执行、第 2 行失败、校验 UTF-8 BOM 素材清单.csv 与 failedOnly 仅重试失败行', async () => {
  const outBase = makeTmp('serial');
  try {
    const csvText = '\uFEFF商品名称,核心卖点,钩子类型\n'
      + '极简保温杯,"轻巧便携,一键开盖",痛点提问\n'
      + '速干运动巾,吸水快干不闷热,反差对比\n'
      + '折叠收纳箱,可承重叠放省空间,直接演示\n';

    const executionLog = [];
    let activeConcurrency = 0;
    let maxConcurrency = 0;

    const batch1 = batchRunner.startBatchRun({
      batchId: 'batch-demo1',
      sop: DEMO_SOP,
      csvText,
      outputBaseDir: outBase,
      sessionId: 'sess_u401',
      reviewPolicy: 'auto',
      runRowFn: async ({ rowIndex, runId, inputs, outputDir }) => {
        activeConcurrency += 1;
        maxConcurrency = Math.max(maxConcurrency, activeConcurrency);
        executionLog.push({ phase: 'start', rowIndex, runId, productName: inputs.productName, outputDir });

        await new Promise((r) => setTimeout(r, 20));

        // 校验目录命名严格遵循 U202 规范且含行号
        assert.equal(
          outputDir,
          path.join(path.resolve(outBase), 'session-sess_u401', `batch-demo1-row-${rowIndex}`),
        );

        activeConcurrency -= 1;
        executionLog.push({ phase: 'end', rowIndex });

        if (rowIndex === 2) {
          return { ok: false, error: '第 2 行上游生图超时' };
        }
        const mp4Path = path.join(outputDir, `final-${rowIndex}.mp4`);
        fs.writeFileSync(mp4Path, 'mock-mp4');
        return {
          ok: true,
          mp4Path,
          outputDir,
          context: rowIndex === 3 ? { n1: { _placeholder: true } } : { n1: { title: '真模型产出' } },
        };
      },
    });

    const snap1 = await batch1.promise;
    assert.equal(maxConcurrency, 1, '批量队列必须严格串行，最大并发数只能为 1');
    assert.deepEqual(
      executionLog.map((e) => `${e.phase}:${e.rowIndex}`),
      ['start:1', 'end:1', 'start:2', 'end:2', 'start:3', 'end:3'],
      '必须严格按 1 -> 2 -> 3 串行顺序执行',
    );
    assert.equal(snap1.status, 'completed');
    assert.equal(snap1.completedCount, 2);
    assert.equal(snap1.failedCount, 1);

    // 校验素材清单.csv：存在、UTF-8 BOM、内容准确
    assert.equal(fs.existsSync(snap1.manifestPath), true);
    const rawBuf = fs.readFileSync(snap1.manifestPath);
    assert.equal(rawBuf[0], 0xef);
    assert.equal(rawBuf[1], 0xbb);
    assert.equal(rawBuf[2], 0xbf, '素材清单.csv 必须带 UTF-8 BOM');

    const matrix = batchRunner.parseCsvMatrix(rawBuf.toString('utf8'));
    assert.equal(matrix.length, 4, '应有 1 行表头 + 3 行记录');
    assert.equal(matrix[0][0], '行号');
    // 第 1 行成功、无占位
    assert.equal(matrix[1][0], '1');
    assert.equal(matrix[1][1], '极简保温杯');
    assert.equal(matrix[1][2], '轻巧便携,一键开盖');
    assert.equal(matrix[1][6], '成功');
    assert.equal(matrix[1][8], '否');
    // 第 2 行失败及原因
    assert.equal(matrix[2][0], '2');
    assert.equal(matrix[2][6], '失败');
    assert.equal(matrix[2][7], '第 2 行上游生图超时');
    // 第 3 行成功但含占位内容
    assert.equal(matrix[3][0], '3');
    assert.equal(matrix[3][6], '成功');
    assert.equal(matrix[3][8], '是');

    // failedOnly 重试：应跳过已成功的第 1、3 行，只跑第 2 行
    const retriedRows = [];
    const batch2 = batchRunner.startBatchRun({
      batchId: 'batch-demo2',
      sop: DEMO_SOP,
      csvText,
      outputBaseDir: outBase,
      sessionId: 'sess_u401',
      reviewPolicy: 'auto',
      failedOnly: true,
      previousRecords: snap1.records,
      runRowFn: async ({ rowIndex, outputDir }) => {
        retriedRows.push(rowIndex);
        const mp4Path = path.join(outputDir, `retry-${rowIndex}.mp4`);
        fs.writeFileSync(mp4Path, 'mock-retry-mp4');
        return { ok: true, mp4Path, outputDir };
      },
    });
    const snap2 = await batch2.promise;
    assert.deepEqual(retriedRows, [2], 'failedOnly 必须只重试第 2 行失败行');
    assert.equal(snap2.completedCount, 3);
    assert.equal(snap2.failedCount, 0);
    assert.ok(snap2.records[0].mp4Path.endsWith('final-1.mp4'), '第 1 行已完成结果必须保留');
    assert.ok(snap2.records[1].mp4Path.endsWith('retry-2.mp4'), '第 2 行重试成片应更新');
  } finally {
    fs.rmSync(outBase, { recursive: true, force: true });
  }
});

test('U401 中途 cancel 保留已完成行、中止运行中行并写出素材清单.csv', async () => {
  const outBase = makeTmp('cancel');
  try {
    const csvText = '商品名称,核心卖点,钩子类型\nA品,卖点A,痛点提问\nB品,卖点B,反差对比\nC品,卖点C,直接演示\n';
    let triggerRow2Started;
    const row2Started = new Promise((resolve) => { triggerRow2Started = resolve; });

    const batch = batchRunner.startBatchRun({
      batchId: 'batch-cancel',
      sop: DEMO_SOP,
      csvText,
      outputBaseDir: outBase,
      sessionId: 'sess_cancel',
      reviewPolicy: 'auto',
      runRowFn: ({ rowIndex, outputDir, signal }) => {
        if (rowIndex === 1) {
          const mp4Path = path.join(outputDir, 'row1.mp4');
          fs.writeFileSync(mp4Path, 'mp4');
          return Promise.resolve({ ok: true, mp4Path, outputDir });
        }
        let cancelled = false;
        let finish;
        const promise = new Promise((resolve) => {
          finish = resolve;
          if (rowIndex === 2) triggerRow2Started();
          signal.addEventListener('abort', () => {
            cancelled = true;
            resolve({ ok: false, cancelled: true });
          });
        });
        return {
          promise,
          cancel: () => {
            if (!cancelled) {
              cancelled = true;
              finish({ ok: false, cancelled: true });
            }
          },
        };
      },
    });

    await row2Started;
    assert.equal(batch.cancel(), true);
    const snap = await batch.promise;
    assert.equal(snap.status, 'cancelled');
    assert.equal(snap.records[0].status, 'completed');
    assert.equal(snap.records[1].status, 'cancelled');
    assert.equal(snap.records[2].status, 'skipped');
    assert.equal(fs.existsSync(snap.manifestPath), true, '中止时同样必须写出素材清单.csv');
  } finally {
    fs.rmSync(outBase, { recursive: true, force: true });
  }
});
