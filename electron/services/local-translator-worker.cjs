'use strict';
/**
 * 本地离线神经翻译 Worker（Mozilla Bergamot WASM v4.0 / v0.6.0，en -> zh-Hans v3.0）：
 * - 运行于独立 worker_threads 线程，纯 CPU 推理不阻塞 Electron 主线程或 UI 渲染；
 * - 由主进程通过 fs.readFileSync + new Worker(src, { eval: true }) 启动，兼容开发态与 app.asar；
 * - 严格按官方对齐要求写入 AlignedMemory，并在每次调用 finally 中 .delete() 释放 WASM 对象。
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { parentPort, workerData } = require('node:worker_threads');

if (!parentPort) {
  throw new Error('local-translator-worker 必须在 worker_threads 中运行');
}

const packDir = String(workerData?.packDir || '').trim();
if (!packDir) {
  parentPort.postMessage({ type: 'init_error', error: '缺少语言包目录 packDir' });
  process.exit(1);
}

const MARIAN_CONFIG = [
  'beam-size: 1',
  'normalize: 1.0',
  'word-penalty: 0',
  'max-length-break: 128',
  'mini-batch-words: 1024',
  'workspace: 128',
  'max-length-factor: 2.0',
  'skip-cost: true',
  'cpu-threads: 0',
  'quiet: true',
  'quiet-translation: true',
  'gemm-precision: int8shiftAlphaAll',
  'alignment: soft',
].join('\n');

let bergamotMod = null;
let translationModel = null;
let blockingService = null;
let allocatedMemories = [];
let vocabList = null;
let disposed = false;

function cleanupWasmResources() {
  disposed = true;
  const targets = [
    blockingService,
    translationModel,
    vocabList,
    ...allocatedMemories,
  ];
  blockingService = null;
  translationModel = null;
  vocabList = null;
  allocatedMemories = [];
  for (const obj of targets) {
    if (obj && typeof obj.delete === 'function') {
      try { obj.delete(); } catch {}
    }
  }
}

function loadAlignedMemory(mod, filePath, alignment) {
  const buf = fs.readFileSync(filePath);
  const mem = new mod.AlignedMemory(buf.byteLength, alignment);
  mem.getByteArrayView().set(buf);
  allocatedMemories.push(mem);
  return mem;
}

function initBergamot() {
  return new Promise((resolve, reject) => {
    try {
      const jsPath = path.join(packDir, 'bergamot-translator.js');
      const wasmPath = path.join(packDir, 'bergamot-translator.wasm');
      const modelPath = path.join(packDir, 'model.enzh.intgemm.alphas.bin');
      const lexPath = path.join(packDir, 'lex.50.50.enzh.s2t.bin');
      const srcVocabPath = path.join(packDir, 'srcvocab.enzh.spm');
      const trgVocabPath = path.join(packDir, 'trgvocab.enzh.spm');

      const jsCode = fs.readFileSync(jsPath, 'utf8');
      const wasmBinary = fs.readFileSync(wasmPath);

      // 屏蔽 Emscripten / Bergamot 启动期间向 stdout/stderr 打印的非必要诊断输出
      const origLog = console.log;
      const origWarn = console.warn;
      console.log = () => {};
      console.warn = () => {};
      try {
        if (typeof globalThis.loadBergamot !== 'function') {
          vm.runInThisContext(jsCode, { filename: 'bergamot-translator.js' });
        }
      } finally {
        console.log = origLog;
        console.warn = origWarn;
      }

      if (typeof globalThis.loadBergamot !== 'function') {
        throw new Error('bergamot-translator.js 未导出 loadBergamot');
      }

      let settled = false;
      const mod = globalThis.loadBergamot({
        wasmBinary,
        INITIAL_MEMORY: 234291200,
        print: () => {},
        printErr: () => {},
        onAbort: (reason) => {
          if (!settled) {
            settled = true;
            reject(new Error(`Bergamot WASM 中止: ${String(reason || 'unknown')}`));
          }
        },
        onRuntimeInitialized: () => {
          if (settled || disposed) return;
          try {
            bergamotMod = mod;
            const modelMem = loadAlignedMemory(mod, modelPath, 256);
            const lexMem = loadAlignedMemory(mod, lexPath, 64);
            const srcVocabMem = loadAlignedMemory(mod, srcVocabPath, 64);
            const trgVocabMem = loadAlignedMemory(mod, trgVocabPath, 64);

            vocabList = new mod.AlignedMemoryList();
            vocabList.push_back(srcVocabMem);
            vocabList.push_back(trgVocabMem);

            translationModel = new mod.TranslationModel(
              'en',
              'zh-Hans',
              MARIAN_CONFIG,
              modelMem,
              lexMem,
              vocabList,
              null,
            );
            blockingService = new mod.BlockingService({ cacheSize: 0 });
            settled = true;
            resolve();
          } catch (err) {
            settled = true;
            cleanupWasmResources();
            reject(err);
          }
        },
      });
    } catch (err) {
      reject(err);
    }
  });
}

const readyPromise = initBergamot()
  .then(() => {
    parentPort.postMessage({ type: 'ready' });
  })
  .catch((err) => {
    parentPort.postMessage({ type: 'init_error', error: err?.message || String(err) });
  });

parentPort.on('message', async (msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'dispose') {
    cleanupWasmResources();
    process.exit(0);
    return;
  }

  const reqId = msg.id;
  if (!reqId) return;

  try {
    await readyPromise;
    if (disposed || !bergamotMod || !translationModel || !blockingService) {
      throw new Error('本地翻译引擎已释放');
    }
    const texts = Array.isArray(msg.texts) ? msg.texts.map((t) => String(t ?? '')) : [];
    if (texts.length === 0) {
      parentPort.postMessage({ id: reqId, ok: true, results: [] });
      return;
    }
    const useHtml = Boolean(msg.html);
    const inputs = new bergamotMod.VectorString();
    const options = new bergamotMod.VectorResponseOptions();
    let responses = null;
    try {
      for (const item of texts) {
        inputs.push_back(item);
        options.push_back({
          qualityScores: false,
          alignment: true,
          html: useHtml,
          sentenceMappings: false,
        });
      }
      responses = blockingService.translate(translationModel, inputs, options);
      const results = [];
      for (let i = 0; i < texts.length; i++) {
        const resp = responses.get(i);
        results.push(String(resp?.getTranslatedText?.() || ''));
      }
      parentPort.postMessage({ id: reqId, ok: true, results });
    } finally {
      if (responses && typeof responses.delete === 'function') {
        try { responses.delete(); } catch {}
      }
      if (typeof options.delete === 'function') {
        try { options.delete(); } catch {}
      }
      if (typeof inputs.delete === 'function') {
        try { inputs.delete(); } catch {}
      }
    }
  } catch (err) {
    parentPort.postMessage({
      id: reqId,
      ok: false,
      error: err?.message || String(err),
    });
  }
});
