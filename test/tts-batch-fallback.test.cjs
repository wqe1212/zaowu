'use strict';
/**
 * 6 镜本机配音批量路径测试（直连真实 tts-engine，不再依赖已拔除的 sandbox-service）：
 * - 批量 SAPI（synthesizeShotsLocalBatch）成功：只调用一次批量，返回 localOnly 的统一音色音轨；
 * - 批量实现抛错：错误向上抛出，由调用方（longform-service）回退逐段并行 synthesizeShotAudio；
 * - 导出面包含 speakBatchWithWindowsSapi 与 synthesizeShotsLocalBatch。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ttsEngine = require('../electron/services/tts-engine.cjs');

/** 生成合法 PCM16 WAV（16kHz 单声道），携带可探测的时长头信息。 */
function makeWavBuffer(seconds = 1.5, sampleRate = 16000) {
  const samples = Math.round(seconds * sampleRate);
  const dataLen = samples * 2;
  const buf = Buffer.alloc(44 + dataLen);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataLen, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(dataLen, 40);
  for (let i = 0; i < samples; i += 1) buf.writeInt16LE(Math.round(8000 * Math.sin(i / 20)), 44 + i * 2);
  return buf;
}

const SHOTS = [
  { shotNo: 1, narration: '第一镜口播台词。', durationSec: 3 },
  { shotNo: 2, narration: '第二镜口播台词。', durationSec: 3 },
  { shotNo: 3, narration: '第三镜口播台词。', durationSec: 3 },
  { shotNo: 4, narration: '第四镜口播台词。', durationSec: 3 },
  { shotNo: 5, narration: '第五镜口播台词。', durationSec: 3 },
  { shotNo: 6, narration: '第六镜口播台词。', durationSec: 3 },
];

test('批量配音导出面：speakBatchWithWindowsSapi 与 synthesizeShotsLocalBatch 已提供', () => {
  assert.equal(typeof ttsEngine.speakBatchWithWindowsSapi, 'function');
  assert.equal(typeof ttsEngine.synthesizeShotsLocalBatch, 'function');
  assert.equal(typeof ttsEngine.speakWithWindowsSapi, 'function');
  assert.equal(typeof ttsEngine.synthesizeShotAudio, 'function');
});

test('批量配音成功路径：只调用一次批量实现，6 镜统一音色、localOnly、文件落盘且时长来自 WAV 头', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-tts-batch-'));
  let batchCalls = 0;
  let received = null;
  try {
    const results = await ttsEngine.synthesizeShotsLocalBatch({
      shots: SHOTS,
      outDirRoot: tmp,
      sapiBatchImpl: async (items) => {
        batchCalls += 1;
        received = items;
        for (const it of items) {
          fs.mkdirSync(path.dirname(it.outWavPath), { recursive: true });
          fs.writeFileSync(it.outWavPath, makeWavBuffer(1.5));
        }
      },
    });
    assert.equal(batchCalls, 1, '批量实现只应被调用一次');
    assert.equal(received.length, 6);
    assert.deepEqual(received.map((it) => it.text), SHOTS.map((s) => s.narration));
    assert.equal(results.length, 6);
    for (let i = 0; i < 6; i += 1) {
      const r = results[i];
      assert.equal(r.ok, true);
      assert.equal(r.engineUsed, 'windows-sapi-zh');
      assert.equal(r.voiceId, 'windows-sapi-zh', '6 镜必须使用同一音色');
      assert.equal(r.localOnly, true);
      assert.equal(r.protocol, 'local_preview');
      assert.equal(r.text, SHOTS[i].narration);
      assert.ok(r.audioPath.includes(`audio-0${i + 1}.wav`));
      assert.ok(fs.existsSync(r.audioPath));
      assert.ok(r.fileSizeBytes > 512);
      assert.ok(Math.abs(r.durationSec - 1.5) < 0.05, `时长应读自 WAV 头，实际=${r.durationSec}`);
    }
    const voiceIds = new Set(results.map((r) => r.voiceId));
    assert.equal(voiceIds.size, 1, '同一批次音色锁定');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('批量配音抛错：错误向上抛出供调用方回退逐段；缺少 outDirRoot 直接拒绝', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-tts-batch-fail-'));
  try {
    await assert.rejects(
      () => ttsEngine.synthesizeShotsLocalBatch({
        shots: SHOTS,
        outDirRoot: tmp,
        sapiBatchImpl: async () => { throw new Error('simulated batch SAPI failure'); },
      }),
      /simulated batch SAPI failure/,
    );
    await assert.rejects(
      () => ttsEngine.synthesizeShotsLocalBatch({ shots: SHOTS, sapiBatchImpl: async () => {} }),
      /outDirRoot/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('批量配音取消信号：已 abort 时不继续合成并抛出取消错误', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-tts-batch-abort-'));
  try {
    const ctrl = new AbortController();
    await assert.rejects(
      () => ttsEngine.synthesizeShotsLocalBatch({
        shots: SHOTS,
        outDirRoot: tmp,
        abortSignal: ctrl.signal,
        sapiBatchImpl: async (items) => {
          for (const it of items) {
            fs.mkdirSync(path.dirname(it.outWavPath), { recursive: true });
            fs.writeFileSync(it.outWavPath, makeWavBuffer(1));
          }
          ctrl.abort();
        },
      }),
      (err) => /取消|abort/i.test(String(err && (err.message || err.name))),
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
