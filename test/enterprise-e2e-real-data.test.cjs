'use strict';
/**
 * 真实企业数据库端到端闭环回归测试：
 * 造一份真实临时 CSV（8 行企业投放与产品指标）+ 2 张真实 PNG 商品参考图 + 明确人选要求，
 * 用真实 workflow-runner + node-executors + connector-hub 在离线媒体合成模式下
 * 一口气跑完 workflows/enterprise-data-video-loop.sop.json 全部 14 个节点（自动放行 4 个审核卡点）。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const { startWorkflowRun } = require('../electron/services/workflow-runner.cjs');
const { detectFfmpeg } = require('../electron/services/ffmpeg-finder.cjs');

const ROOT = path.resolve(__dirname, '..');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function writeSolidPng(filePath, width, height, r, g, b) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 3);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 3;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
    }
  }
  const idat = zlib.deflateSync(raw);
  const out = Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
  fs.writeFileSync(filePath, out);
}

test('企业真数据 E2E：真实 8 行 CSV + 2 张 PNG 商品图 + 人选要求一口气跑通 14 节点', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-ent-e2e-'));
  try {
    const csvPath = path.join(tmpDir, 'enterprise-campaigns.csv');
    const csvLines = [
      'sku,channel,ctr,completion3s,roi,dropSec,spend,revenue',
      'SKU-A01,千川,4.8,42.5,3.2,8.4,12000,38400',
      'SKU-A02,抖店,5.1,46.0,3.6,11.2,9500,34200',
      'SKU-A03,小红书,2.1,21.0,1.1,2.6,8000,8800',
      'SKU-A04,千川,4.3,38.8,2.9,7.5,10500,30450',
      'SKU-A05,抖店,1.9,18.5,0.9,2.1,7000,6300',
      'SKU-A06,小红书,3.9,35.4,2.4,6.8,6500,15600',
      'SKU-A07,千川,5.4,49.2,4.1,12.5,15000,61500',
      'SKU-A08,抖店,3.2,29.0,1.8,4.9,5200,9360',
    ];
    fs.writeFileSync(csvPath, csvLines.join('\n'), 'utf8');

    const img1 = path.join(tmpDir, 'product-hero.png');
    const img2 = path.join(tmpDir, 'product-detail.png');
    writeSolidPng(img1, 160, 240, 32, 92, 118);
    writeSolidPng(img2, 160, 240, 212, 152, 96);

    const sop = JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows', 'enterprise-data-video-loop.sop.json'), 'utf8'));
    const outputBaseDir = path.join(tmpDir, 'outputs');
    const memoryDir = path.join(tmpDir, 'memory');
    fs.mkdirSync(outputBaseDir, { recursive: true });
    fs.mkdirSync(memoryDir, { recursive: true });

    const ffmpegInfo = detectFfmpeg();
    const talentSpec = '28岁女性产品总监出镜、自然窗光、禁绝对化用语';
    const events = [];
    const approvedGates = [];

    let handle;
    handle = startWorkflowRun({
      sop,
      inputs: {
        brandName: '青禾实验室 · 精华系列',
        dataSource: csvPath,
        assetsInput: `${img1}\n${img2}`,
        talentSpec,
        campaignId: 'ent-real-csv-01',
        ratio: '9:16 竖屏信息流 (1080x1920)',
        complianceNote: '禁用第一、最有效等绝对化用语，保留 AI 生成标识。',
      },
      providerConfig: {
        memoryDir,
        userDataDir: memoryDir,
        airGapped: true,
      },
      ffmpegInfo,
      outputBaseDir,
      offlineRender: true,
      onEvent: (ev) => {
        events.push(ev);
        if (ev.type === 'node:waiting_review') {
          approvedGates.push(ev.nodeId);
          setImmediate(() => handle.resumeReview(ev.output || {}, ev.nodeId));
        }
      },
    });

    const result = await handle.promise;
    assert.equal(result.ok, true, `14 节点应全部跑通，实际错误: ${result.error || 'unknown'}`);

    const ctx = result.context || {};
    // 1. n2_fetch_data 真实读取 CSV
    assert.ok(ctx.n2_fetch_data, '缺少 n2_fetch_data 输出');
    assert.equal(ctx.n2_fetch_data.mode, 'live_file', 'n2_fetch_data 必须走真实本地文件而非 mock');
    assert.equal(ctx.n2_fetch_data.rowCount, 8, 'CSV 必须完整读取 8 行数据');
    assert.ok(Array.isArray(ctx.n2_fetch_data.rows) && ctx.n2_fetch_data.rows.length === 8);

    // 2. 下游收到真实素材路径与人选要求
    assert.equal(ctx.inputs.talentSpec, talentSpec);
    assert.ok(String(ctx.inputs.assetsInput || '').includes('product-hero.png'));
    const visualsOut = ctx.n7_batch_visuals || {};
    const visualsJson = JSON.stringify(visualsOut);
    assert.ok(
      visualsJson.includes('product-hero.png') || visualsJson.includes('local_asset'),
      '视觉节点应接收并复用用户上传的真实 PNG 商品图',
    );

    // 3. 14 个节点全部完成（按 SOP 拓扑顺序），且 4 个人工审核卡点均已触发并放行
    const doneIds = events.filter((e) => e.type === 'node:done').map((e) => e.nodeId);
    assert.deepEqual(doneIds, sop.nodes.map((n) => n.id), '14 个节点必须全部完成且顺序与 SOP 一致');
    assert.equal(sop.nodes.length, 14);
    assert.equal(approvedGates.length, 4, `应经历 4 个审核卡点，实际: ${approvedGates.join(',')}`);
    assert.deepEqual(approvedGates, ['n4_gate1_proposal', 'n6_gate2_style', 'n10_gate3_exception', 'n12_gate4_compliance']);

    // 2b. 真实素材：前两镜必须直接复用用户 PNG（真实存在、字节一致），提示词携带人选要求
    const frames = (ctx.n7_batch_visuals || {}).visualFrames || [];
    assert.ok(frames.length >= 2, '视觉节点至少产出 2 帧');
    assert.equal(path.resolve(frames[0].path), path.resolve(img1));
    assert.equal(path.resolve(frames[1].path), path.resolve(img2));
    assert.equal(frames[0].source, 'local_asset');
    assert.equal(frames[1].source, 'local_asset');
    assert.ok(fs.existsSync(frames[0].path) && fs.existsSync(frames[1].path));
    assert.ok(frames[0].prompt.includes('28岁女性产品总监'), '分镜提示词必须携带人选要求');
    assert.ok(String(ctx.n2_fetch_data.talentSpec || '').includes('28岁女性产品总监'));
    assert.ok(String(ctx.n2_fetch_data.assetsSummary || '').includes('product-hero.png'));
    assert.deepEqual(
      (ctx.n2_fetch_data.userAssets.imagePaths || []).map((p) => path.resolve(p)),
      [path.resolve(img1), path.resolve(img2)],
      'n2 必须解析出 2 张真实图片路径',
    );

    // 4. 最终合成产物：本机有 ffmpeg 时必须产出真实 MP4（存在且 > 5000 字节），绝不静默放过
    const composeOut = ctx.n11_compose || {};
    if (ffmpegInfo && ffmpegInfo.ok) {
      assert.ok(composeOut.mp4Path, 'n11_compose 必须返回 mp4Path');
      assert.ok(fs.existsSync(composeOut.mp4Path), `MP4 未落盘: ${composeOut.mp4Path}`);
      const stat = fs.statSync(composeOut.mp4Path);
      assert.ok(stat.size > 5000, `MP4 文件过小: ${stat.size} bytes`);
      assert.equal(composeOut.width, 1080);
      assert.equal(composeOut.height, 1920);
      const head = fs.readFileSync(composeOut.mp4Path).subarray(4, 8).toString('ascii');
      assert.equal(head, 'ftyp', '文件头必须是真实 MP4 (ftyp)');
    } else {
      // 本机无 ffmpeg：明确标注并至少要求完整结构化产出
      t.diagnostic('本机无 ffmpeg：跳过真实 MP4 字节断言，仅校验合成节点结构化产出');
      assert.ok(Object.keys(composeOut).length > 0, '合成节点必须返回结构化产出');
    }

    // 5. n14_memory_write 真实落盘 brand-memory.json 且含对应品牌记录
    assert.ok(ctx.n14_memory_write?.ok, '品牌记忆回写节点应成功');
    assert.ok(ctx.n14_memory_write?.writtenCount >= 1, '应至少写入 1 条品牌记忆');
    const memFile = ctx.n14_memory_write.memoryFile;
    assert.equal(path.basename(memFile), 'brand-memory.json');
    assert.ok(memFile && fs.existsSync(memFile), `品牌记忆文件未落盘: ${memFile}`);
    assert.ok(path.resolve(memFile).startsWith(path.resolve(memoryDir)), '记忆必须写入隔离的临时目录');
    const memJson = JSON.parse(fs.readFileSync(memFile, 'utf8'));
    const memText = JSON.stringify(memJson);
    assert.ok(memText.includes('青禾实验室'), '品牌记忆文件应包含本次品牌名');
    assert.ok(memText.includes('28岁女性产品总监'), '品牌记忆应沉淀人选要求');  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
