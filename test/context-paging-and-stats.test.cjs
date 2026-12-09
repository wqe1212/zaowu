'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('jszip');

const contextIngest = require('../electron/services/context-ingest.cjs');
const { createAgentToolExecutor } = require('../electron/services/agent-tools.cjs');

test('U501: 5 万字超长文档支持 offset/limit 字符分页逐页完整读到结尾，并兼容无分页旧调用', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-u501-'));
  try {
    const sentinel = 'END_OF_50K_DOCUMENT_SENTINEL_999';
    const unit = '【公益档案长文段落】记录乡村守望与生态保护的真实影像叙事。';
    const repeatCount = Math.ceil(52000 / unit.length);
    const fullDoc = `${unit.repeat(repeatCount)}\n${sentinel}`;
    assert.ok(fullDoc.length > 50000, `文档长度应超过 5 万字，当前 ${fullDoc.length}`);

    const docPath = path.join(tmpDir, 'long-report.md');
    fs.writeFileSync(docPath, fullDoc, 'utf8');

    // 1. 不传 offset/limit（兼容旧调用）：默认 offset=0, limit=8000，同时返回 totalChars / hasMore / nextOffset
    const firstDefault = await contextIngest.ingestContextSource({ target: docPath, outDir: tmpDir });
    assert.equal(firstDefault.kind, 'md');
    assert.equal(firstDefault.offset, 0);
    assert.equal(firstDefault.limit, 8000);
    assert.equal(firstDefault.totalChars, fullDoc.length);
    assert.equal(firstDefault.hasMore, true);
    assert.equal(firstDefault.nextOffset, 8000);
    assert.equal(firstDefault.text.length, 8000);
    assert.equal(firstDefault.content, firstDefault.text);

    // 2. 循环分页读取全量 5 万+字直到 hasMore=false，验证与原文 100% 一致且命中结尾哨兵
    let offset = 0;
    const limit = 8000;
    let assembled = '';
    let pageCount = 0;
    while (true) {
      const page = await contextIngest.ingestContextSource({ target: docPath, outDir: tmpDir, offset, limit });
      pageCount += 1;
      assert.equal(page.offset, offset);
      assert.equal(page.limit, limit);
      assert.equal(page.totalChars, fullDoc.length);
      assembled += page.content;
      if (!page.hasMore) {
        assert.equal(page.nextOffset, fullDoc.length);
        break;
      }
      assert.ok(page.nextOffset > offset, 'nextOffset 必须严格递增避免死循环');
      offset = page.nextOffset;
      assert.ok(pageCount < 20, '页数应在合理范围内');
    }
    assert.ok(pageCount >= 7, `5 万字按 8000 分页至少 7 页，实际 ${pageCount} 页`);
    assert.equal(assembled.length, fullDoc.length);
    assert.equal(assembled, fullDoc);
    assert.ok(assembled.endsWith(sentinel), '必须完整读到文档结尾哨兵');

    // 3. 验证 agent-tools.cjs 的 read_external_context 透传 offset/limit 并精准命中结尾
    const { runSingleTool } = createAgentToolExecutor({});
    const tailOffset = fullDoc.length - 500;
    const toolRes = await runSingleTool({
      toolName: 'read_external_context',
      args: { target: docPath, offset: tailOffset, limit: 1000 },
      outDir: tmpDir,
      providerConfig: {},
      uiPrefs: {},
    });
    assert.equal(toolRes.data.offset, tailOffset);
    assert.equal(toolRes.data.totalChars, fullDoc.length);
    assert.equal(toolRes.data.hasMore, false);
    assert.equal(toolRes.data.nextOffset, fullDoc.length);
    assert.ok(toolRes.data.content.includes(sentinel), 'read_external_context 必须能翻页读到尾部哨兵');
    assert.match(toolRes.summary, /已到底/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('U502: 千行 CSV 解析附带精准全表统计 summary（总行数、数值列统计、文本列 Top-10 高频词与抽样行）', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-u502-csv-'));
  try {
    const totalDataRows = 1200;
    const channels = [
      '抖音信息流', // 高频 #1
      '小红书种草', // 高频 #2
      '视频号推荐',
      'B站UP主',
      '微博热搜',
      '快手短剧',
      '知乎专栏',
      '百度搜索',
      '今日头条',
      '豆瓣小组',
      '长尾渠道A',
      '长尾渠道B',
    ];

    const lines = ['\uFEFFchannel,region,spend,clicks,note'];
    let expectedSpendSum = 0;
    let expectedClicksSum = 0;
    let expectedMinSpend = Infinity;
    let expectedMaxSpend = -Infinity;

    for (let i = 0; i < totalDataRows; i++) {
      let ch;
      if (i < 420) ch = channels[0];
      else if (i < 720) ch = channels[1];
      else ch = channels[2 + ((i - 720) % 10)];

      const region = i % 3 === 0 ? '华东' : (i % 3 === 1 ? '华南' : '华北');
      const spend = 100 + (i % 50) * 10; // min=100, max=590
      const clicks = 20 + i;
      expectedSpendSum += spend;
      expectedClicksSum += clicks;
      if (spend < expectedMinSpend) expectedMinSpend = spend;
      if (spend > expectedMaxSpend) expectedMaxSpend = spend;

      // 混入引号内逗号以校验 RFC4180 解析健壮性
      lines.push(`"${ch}",${region},${spend},${clicks},"第${i + 1}条,转化备注"`);
    }

    const csvPath = path.join(tmpDir, 'ad-metrics-1200.csv');
    fs.writeFileSync(csvPath, lines.join('\n'), 'utf8');

    const res = await contextIngest.ingestContextSource({ target: csvPath, outDir: tmpDir });
    assert.equal(res.kind, 'csv');
    assert.ok(res.summary, 'CSV 解析结果必须包含 summary 全表统计');
    assert.equal(res.summary.totalRows, totalDataRows);
    assert.equal(res.summary.totalColumns, 5);
    assert.deepEqual(res.summary.headers, ['channel', 'region', 'spend', 'clicks', 'note']);

    const byName = Object.fromEntries(res.summary.columns.map((c) => [c.name, c]));
    assert.equal(byName.spend.type, 'number');
    assert.equal(byName.spend.sum, expectedSpendSum);
    assert.equal(byName.spend.avg, Number((expectedSpendSum / totalDataRows).toFixed(4)));
    assert.equal(byName.spend.min, expectedMinSpend);
    assert.equal(byName.spend.max, expectedMaxSpend);

    assert.equal(byName.clicks.type, 'number');
    assert.equal(byName.clicks.sum, expectedClicksSum);
    assert.equal(byName.clicks.min, 20);
    assert.equal(byName.clicks.max, 20 + totalDataRows - 1);

    assert.equal(byName.channel.type, 'text');
    assert.equal(byName.channel.uniqueCount, 12);
    assert.equal(byName.channel.topValues.length, 10, '文本列高频值必须截取 Top-10');
    assert.deepEqual(byName.channel.topValues[0], { value: '抖音信息流', count: 420 });
    assert.deepEqual(byName.channel.topValues[1], { value: '小红书种草', count: 300 });

    assert.ok(Array.isArray(res.summary.sampleRows) && res.summary.sampleRows.length >= 3);
    assert.equal(res.summary.sampleRows[0].note, '第1条,转化备注');
    assert.match(res.text, /总数据行数：1200/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('U502: 多行 XLSX 解析附带全表统计 summary（突破 80 行预览截断）', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-u502-xlsx-'));
  try {
    const zip = new JSZip();
    const sharedStrings = ['category', 'amount', '城市短片', '科普动画', '纪录片'];
    const sstXml = `<sst>${sharedStrings.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>`;

    const rowXmls = ['<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'];
    const totalRows = 150;
    let sumAmount = 0;
    for (let i = 1; i <= totalRows; i++) {
      const catIdx = i <= 90 ? 2 : (i <= 130 ? 3 : 4);
      const val = i * 2;
      sumAmount += val;
      rowXmls.push(`<row r="${i + 1}"><c r="A${i + 1}" t="s"><v>${catIdx}</v></c><c r="B${i + 1}"><v>${val}</v></c></row>`);
    }
    const sheetXml = `<worksheet><sheetData>${rowXmls.join('')}</sheetData></worksheet>`;

    zip.file('xl/sharedStrings.xml', sstXml);
    zip.file('xl/worksheets/sheet1.xml', sheetXml);

    const xlsxPath = path.join(tmpDir, 'budget-150.xlsx');
    fs.writeFileSync(xlsxPath, await zip.generateAsync({ type: 'nodebuffer' }));

    const res = await contextIngest.ingestContextSource({ target: xlsxPath, outDir: tmpDir });
    assert.equal(res.kind, 'xlsx');
    assert.ok(res.summary, 'XLSX 解析必须附带全表 summary');
    assert.equal(res.summary.totalRows, totalRows);

    const byName = Object.fromEntries(res.summary.columns.map((c) => [c.name, c]));
    assert.equal(byName.amount.type, 'number');
    assert.equal(byName.amount.sum, sumAmount);
    assert.equal(byName.amount.min, 2);
    assert.equal(byName.amount.max, 300);
    assert.equal(byName.amount.avg, Number((sumAmount / totalRows).toFixed(4)));

    assert.equal(byName.category.type, 'text');
    assert.deepEqual(byName.category.topValues[0], { value: '城市短片', count: 90 });
    assert.deepEqual(byName.category.topValues[1], { value: '科普动画', count: 40 });
    assert.ok(res.summary.sampleRows.length >= 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
