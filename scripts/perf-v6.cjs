'use strict';
/**
 * v6 模块三 · 整机性能实测脚本
 *
 * 运行：node scripts/perf-v6.cjs
 * 输出：18 轮会话瘦身前/后体积与压缩率、500 chunk 合帧提交次数、
 *      2MB PNG 缩略图原始/缩略图字节与缓存命中、同步 IO 前后数量。
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const sessionStore = require('../electron/services/session-store.cjs');
const thumbnailCache = require('../electron/services/thumbnail-cache.cjs');
const { auditSyncIo } = require('./verify-sync-io.cjs');
const { simulateCoalescedCommits, createChunkArrivalSimulator } = require('../shared/frame-batcher.cjs');

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function repeat(text, times) {
  return String(text).repeat(times);
}

function dirSize(dir) {
  let total = 0;
  if (!fs.existsSync(dir)) return total;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirSize(full) : fs.statSync(full).size;
  }
  return total;
}

function makeHeavyMessages(count = 18) {
  const list = [];
  for (let i = 0; i < count; i += 1) {
    const isAssistant = i % 2 === 1;
    const step = isAssistant
      ? {
        id: `step_${i}`,
        tool: 'generate_image',
        toolLabel: '生成分镜图',
        status: 'done',
        durationMs: 3200 + i,
        summary: `第 ${i} 镜生成完成，光影与角色一致性已校验。`,
        argsPreview: repeat('提示词参数', 320),
        outputTail: [repeat('工具输出结果', 320)],
        progressText: repeat('进度', 320),
      }
      : null;
    list.push({
      id: `msg_${i}`,
      role: isAssistant ? 'assistant' : 'user',
      createdAt: new Date(1700000000000 + i * 1000).toISOString(),
      text: `${repeat('镜头需求与画面描述', 10)} #${i}`,
      ...(isAssistant ? { thinking: repeat('思考', 40) } : {}),
      ...(isAssistant ? {
        toolSteps: [step],
        timeline: [
          { id: `tl_${i}`, kind: 'text', text: repeat('过程文本', 320) },
          { id: `grp_${i}`, kind: 'tool_group', steps: [step] },
        ],
      } : {}),
      attachments: [{ kind: 'image', name: `ref_${i}.png`, path: `C:/tmp/ref_${i}.png` }],
    });
  }
  return list;
}

function makeLegacy742Messages() {
  const list = makeHeavyMessages(18);
  const current = Buffer.byteLength(JSON.stringify(list), 'utf8');
  const target = 742 * 1024;
  const pad = Math.max(0, target - current);
  if (pad > 0) {
    const last = list[list.length - 1];
    last.timeline = Array.isArray(last.timeline) ? last.timeline : [];
    last.timeline.push({ id: 'legacy_pad', kind: 'text', text: 'x'.repeat(Math.max(0, pad)) });
  }
  return list;
}

/* --------------------------- 2MB PNG + 假 nativeImage --------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i += 1) crc = CRC_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function makeNoisyPng(width = 900, height = 800) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rowBytes = 1 + width * 3;
  const raw = Buffer.alloc(rowBytes * height);
  crypto.randomFillSync(raw);
  for (let y = 0; y < height; y += 1) raw[y * rowBytes] = 0;
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 1 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeFakeNativeImage(thumbBytes = 40 * 1024) {
  return {
    createFromBuffer() {
      return {
        isEmpty: () => false,
        getSize: () => ({ width: 900, height: 800 }),
        resize: () => ({
          toJPEG: () => Buffer.concat([
            Buffer.from([0xFF, 0xD8, 0xFF]),
            Buffer.alloc(Math.max(3, thumbBytes - 5), 0x22),
            Buffer.from([0xFF, 0xD9]),
          ]),
        }),
      };
    },
  };
}

async function main() {
  console.log('=== v6 模块三 · 整机性能实测 ===');
  console.log('');

  /* 1) 会话瘦身 */
  const sessionDir = tempDir('zaowu-perf-session-');
  let beforeBytes = 0;
  let afterBytes = 0;
  let maxMessageBytes = 0;
  try {
    const messages = makeHeavyMessages(18);
    beforeBytes = Buffer.byteLength(JSON.stringify(messages), 'utf8');
    sessionStore.saveSession(sessionDir, { id: 'perf_sess', title: '18 轮性能样本', messages });
    afterBytes = dirSize(sessionDir);
    const loaded = sessionStore.loadSession(sessionDir, 'perf_sess');
    for (const msg of loaded.messages) {
      maxMessageBytes = Math.max(maxMessageBytes, Buffer.byteLength(JSON.stringify(msg), 'utf8'));
    }
  } finally {
    fs.rmSync(sessionDir, { recursive: true, force: true });
  }
  const ratio = 1 - afterBytes / beforeBytes;
  console.log('[1] 18 轮会话瘦身');
  console.log(`    瘦身前: ${(beforeBytes / 1024).toFixed(1)} KB`);
  console.log(`    瘦身后: ${(afterBytes / 1024).toFixed(1)} KB`);
  console.log(`    压缩率: ${(ratio * 100).toFixed(1)}%（目标 ≥89%，硬上限 80KB）`);
  console.log(`    单条最大: ${(maxMessageBytes / 1024).toFixed(1)} KB（目标 ≤15KB）`);
  console.log('');

  /* 1b) 742KB 旧脏样本直测 */
  const legacyDir = tempDir('zaowu-perf-legacy-');
  let legacyBefore = 0;
  let legacyAfter = 0;
  try {
    const legacyMessages = makeLegacy742Messages();
    legacyBefore = Buffer.byteLength(JSON.stringify(legacyMessages), 'utf8');
    sessionStore.saveSession(legacyDir, { id: 'legacy_742', title: '742KB 旧会话', messages: legacyMessages });
    legacyAfter = dirSize(legacyDir);
  } finally {
    fs.rmSync(legacyDir, { recursive: true, force: true });
  }
  console.log('[1b] 742KB 旧脏样本直测:');
  console.log(`    瘦身前: ${(legacyBefore / 1024).toFixed(1)} KB`);
  console.log(`    瘦身后: ${(legacyAfter / 1024).toFixed(1)} KB`);
  console.log(`    压缩率: ${((1 - legacyAfter / legacyBefore) * 100).toFixed(1)}%（目标 ≤80KB）`);
  console.log('');

  /* 2) 500 chunk 合帧 */
  const chunkTimes = createChunkArrivalSimulator({ chunks: 500, durationMs: 1000 });
  const commits = simulateCoalescedCommits(chunkTimes, 33);
  const commitReduction = 1 - commits / 500;
  console.log('[2] 流式 500 chunk 合帧（33ms/帧，1000ms 到达）');
  console.log(`    直接 setState 提交: 500 次`);
  console.log(`    合帧后提交: ${commits} 次`);
  console.log(`    降幅: ${(commitReduction * 100).toFixed(1)}%（目标 ≥85%）`);
  console.log('');

  /* 3) 缩略图 */
  const thumbDir = tempDir('zaowu-perf-thumb-');
  let thumbInfo = { originalBytes: 0, thumbBytes: 0, cached: false };
  try {
    const src = path.join(thumbDir, 'sample.png');
    fs.writeFileSync(src, makeNoisyPng(900, 800));
    const fake = makeFakeNativeImage();
    const cacheDir = path.join(thumbDir, 'assets', '.thumbs');
    const first = await thumbnailCache.getThumbnail(src, { cacheDir, nativeImage: fake });
    const second = await thumbnailCache.getThumbnail(src, { cacheDir, nativeImage: fake });
    thumbInfo = {
      originalBytes: first.originalBytes,
      thumbBytes: first.thumbBytes,
      cached: second.cached,
      hitPathSame: first.path === second.path,
    };
  } finally {
    fs.rmSync(thumbDir, { recursive: true, force: true });
  }
  console.log('[3] 缩略图缓存');
  console.log(`    原始 PNG: ${(thumbInfo.originalBytes / 1024).toFixed(1)} KB`);
  console.log(`    缩略图:   ${(thumbInfo.thumbBytes / 1024).toFixed(1)} KB（目标 ≤80KB）`);
  console.log(`    第二次命中缓存: ${thumbInfo.cached}（路径一致: ${thumbInfo.hitPathSame}）`);
  console.log('');

  /* 4) 同步 IO */
  const audit = auditSyncIo();
  console.log('[4] 热路径同步 IO（writeFileSync/readFileSync/execFileSync）');
  for (const row of audit.rows) {
    console.log(`    ${row.file.padEnd(28)} ${row.before} -> ${row.now}（legacy 标注 ${row.marked}，未标注 ${row.unmarked}，异步API内 ${row.asyncSyncIo}）`);
  }
  console.log(`    合计: ${audit.totals.before} -> ${audit.totals.now}；热路径判定: ${audit.hotPathClear ? 'PASS' : 'FAIL'}`);
}

main().catch((err) => {
  console.error('[perf-v6] 失败：', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
