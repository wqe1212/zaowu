'use strict';
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { test } = require('node:test');
const thumbnailCache = require('../electron/services/thumbnail-cache.cjs');

function makeTempDir(prefix = 'zaowu-v6-thumb-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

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
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  }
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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const rowBytes = 1 + width * 3;
  const raw = Buffer.alloc(rowBytes * height);
  crypto.randomFillSync(raw);
  for (let y = 0; y < height; y += 1) raw[y * rowBytes] = 0; // filter none
  const idat = zlib.deflateSync(raw, { level: 1 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeFakeNativeImage(thumbBytes = 40 * 1024) {
  const state = { createCalls: 0, resizeCalls: 0 };
  return {
    state,
    createFromBuffer(buffer) {
      state.createCalls += 1;
      assert.ok(Buffer.isBuffer(buffer) && buffer.length > 1024, '应把原图 Buffer 交给 nativeImage');
      return {
        isEmpty: () => false,
        getSize: () => ({ width: 900, height: 800 }),
        resize({ width, height }) {
          state.resizeCalls += 1;
          assert.ok(width <= 640 && height <= 640, '缩略图最大边必须 ≤640px');
          return {
            toJPEG(quality) {
              assert.ok(quality >= 40 && quality <= 100);
              return Buffer.concat([
                Buffer.from([0xFF, 0xD8, 0xFF]),
                Buffer.alloc(Math.max(3, thumbBytes - 5), 0x22),
                Buffer.from([0xFF, 0xD9]),
              ]);
            },
          };
        },
      };
    },
  };
}

test('V6-T1: 2MB 级 PNG 生成 ≤80KB 缩略图，内容哈希命名且二次调用命中缓存', async () => {
  const dir = makeTempDir();
  try {
    const src = path.join(dir, 'big-shot.png');
    const png = makeNoisyPng(900, 800);
    fs.writeFileSync(src, png);
    const originalBytes = fs.statSync(src).size;
    assert.ok(originalBytes >= 2 * 1024 * 1024, `测试原图应 ≥2MB，实测 ${(originalBytes / 1024 / 1024).toFixed(2)}MB`);

    const cacheDir = path.join(dir, 'assets', '.thumbs');
    const fake = makeFakeNativeImage();
    const first = await thumbnailCache.getThumbnail(src, { cacheDir, nativeImage: fake });
    assert.equal(first.ok, true);
    assert.equal(first.cached, false);
    assert.ok(first.thumbBytes <= 80 * 1024, `缩略图应 ≤80KB，实测 ${(first.thumbBytes / 1024).toFixed(1)}KB`);
    assert.ok(first.thumbBytes < originalBytes / 10, '缩略图至少应压到原图 1/10');
    assert.equal(path.dirname(first.path), cacheDir);
    assert.match(path.basename(first.path), /^[a-f0-9]{32}-640\.jpg$/);
    assert.equal(fake.state.createCalls, 1);
    assert.ok(fs.statSync(first.path).size > 0);

    console.log(`[perf] 缩略图：原图 ${(originalBytes / 1024).toFixed(1)}KB -> ${(first.thumbBytes / 1024).toFixed(1)}KB`);

    const second = await thumbnailCache.getThumbnail(src, { cacheDir, nativeImage: fake });
    assert.equal(second.ok, true);
    assert.equal(second.cached, true);
    assert.equal(second.path, first.path);
    assert.equal(fake.state.createCalls, 1, '缓存命中时不得再次解码原图');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V6-T2: 原图内容变化后缓存自动失效并重建', async () => {
  const dir = makeTempDir();
  try {
    const src = path.join(dir, 'mutable.png');
    fs.writeFileSync(src, makeNoisyPng(320, 240));
    const cacheDir = path.join(dir, '.thumbs');
    const fake = makeFakeNativeImage(24 * 1024);

    const first = await thumbnailCache.getThumbnail(src, { cacheDir, nativeImage: fake });
    assert.equal(first.ok, true);

    // 修改内容（不是只改 mtime），内容哈希应变化
    fs.appendFileSync(src, Buffer.from('changed-content', 'utf8'));
    const second = await thumbnailCache.getThumbnail(src, { cacheDir, nativeImage: fake });
    assert.equal(second.ok, true);
    assert.equal(second.cached, false, '原图变化后不得命中旧缓存');
    assert.notEqual(second.path, first.path, '新内容应生成新哈希文件');
    assert.equal(fake.state.createCalls, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V6-T3: nativeImage 不可用时返回原图并给出明确原因，不抛异常', async () => {
  const dir = makeTempDir();
  try {
    const src = path.join(dir, 'no-native.png');
    fs.writeFileSync(src, makeNoisyPng(64, 64));
    const result = await thumbnailCache.getThumbnail(src, {
      cacheDir: path.join(dir, '.thumbs'),
      nativeImage: null,
    });
    assert.equal(result.ok, false);
    assert.equal(result.path, src);
    assert.equal(result.cached, false);
    assert.match(result.reason, /nativeImage/);
    assert.equal(result.originalBytes, result.thumbBytes);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V6-T4: 同一张图并发生成只解码一次', async () => {
  const dir = makeTempDir();
  try {
    const src = path.join(dir, 'parallel.png');
    fs.writeFileSync(src, makeNoisyPng(320, 240));
    const fake = makeFakeNativeImage(18 * 1024);
    const cacheDir = path.join(dir, '.thumbs');
    const [a, b] = await Promise.all([
      thumbnailCache.getThumbnail(src, { cacheDir, nativeImage: fake }),
      thumbnailCache.getThumbnail(src, { cacheDir, nativeImage: fake }),
    ]);
    assert.equal(a.path, b.path);
    assert.equal(fake.state.createCalls, 1, '并发请求应合并且只解码一次');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
