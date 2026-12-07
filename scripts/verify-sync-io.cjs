'use strict';
/**
 * v6 模块三：主进程热路径同步 IO 审计
 *
 * 统计以下文件中的 writeFileSync / readFileSync / execFileSync：
 *   session-store.cjs / infinite-board-repo.cjs / project-store.cjs /
 *   tts-engine.cjs / media-gen.cjs / infinite-runner.cjs
 *
 * 约定：
 * - 异步主路径（*Async / IPC 调用链）内同步 IO 必须为 0；
 * - 旧同步 API 作为兼容层保留时，必须在同一行或上一行标注 [legacy-sync]；
 * - session-store / infinite-board-repo 的未标注同步 IO 必须清零。
 *
 * 运行：node scripts/verify-sync-io.cjs
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SERVICE_DIR = path.join(ROOT, 'electron', 'services');
const FILES = [
  'session-store.cjs',
  'infinite-board-repo.cjs',
  'project-store.cjs',
  'tts-engine.cjs',
  'media-gen.cjs',
  'infinite-runner.cjs',
];
const HOT_PATH_FILES = new Set(['session-store.cjs', 'infinite-board-repo.cjs']);
const SYNC_IO_RE = /\b(?:fs\.)?(?:writeFileSync|readFileSync|execFileSync)\s*\(/g;

function countMatches(text) {
  const matches = String(text || '').match(SYNC_IO_RE);
  return matches ? matches.length : 0;
}

function readBaselineFromGit(relPath) {
  try {
    return execFileSync('git', ['show', `HEAD:${relPath}`], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10000,
    });
  } catch {
    return null;
  }
}

function countLegacyMarked(text) {
  const lines = String(text || '').split(/\r?\n/);
  let marked = 0;
  let unmarked = 0;
  const unmarkedLines = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!/(?:writeFileSync|readFileSync|execFileSync)\s*\(/.test(line)) continue;
    if (line.includes('[legacy-sync]') || (lines[i - 1] || '').includes('[legacy-sync]')) {
      marked += 1;
    } else {
      unmarked += 1;
      unmarkedLines.push(i + 1);
    }
  }
  return { marked, unmarked, unmarkedLines };
}

function countSyncIoInsideAsyncFunctions(text) {
  // 粗略按顶层 async function 分块；本仓库服务函数均为顶层声明，足以覆盖热路径
  const source = String(text || '');
  const blocks = source.match(/async function\s+\w+Async[\s\S]*?\n\}/g) || [];
  return blocks.reduce((sum, block) => sum + countMatches(block), 0);
}

function auditSyncIo() {
  const rows = [];
  let totalBefore = 0;
  let totalNow = 0;
  let totalMarked = 0;
  let totalUnmarked = 0;
  let hotPathClear = true;

  for (const file of FILES) {
    const abs = path.join(SERVICE_DIR, file);
    const nowText = fs.readFileSync(abs, 'utf8');
    const rel = `electron/services/${file}`;
    const beforeText = readBaselineFromGit(rel);
    const before = beforeText === null ? countMatches(nowText) : countMatches(beforeText);
    const now = countMatches(nowText);
    const { marked, unmarked, unmarkedLines } = countLegacyMarked(nowText);
    const asyncSyncIo = countSyncIoInsideAsyncFunctions(nowText);

    totalBefore += before;
    totalNow += now;
    totalMarked += marked;
    totalUnmarked += unmarked;

    if (HOT_PATH_FILES.has(file) && unmarked > 0) hotPathClear = false;
    if (HOT_PATH_FILES.has(file) && asyncSyncIo > 0) hotPathClear = false;

    rows.push({
      file,
      before,
      now,
      marked,
      unmarked,
      unmarkedLines,
      asyncSyncIo,
      hotPath: HOT_PATH_FILES.has(file),
    });
  }

  return {
    rows,
    totals: { before: totalBefore, now: totalNow, marked: totalMarked, unmarked: totalUnmarked },
    hotPathClear,
  };
}

function printReport(result = auditSyncIo()) {
  console.log('v6 模块三 · 主进程热路径同步 IO 审计（writeFileSync/readFileSync/execFileSync）');
  console.log('');
  console.log('文件                          改造前  现在  已标注 legacy  未标注  异步API内同步IO');
  for (const row of result.rows) {
    console.log([
      row.file.padEnd(28, ' '),
      String(row.before).padStart(4, ' '),
      String(row.now).padStart(5, ' '),
      String(row.marked).padStart(12, ' '),
      String(row.unmarked).padStart(8, ' '),
      String(row.asyncSyncIo).padStart(13, ' '),
    ].join('  '));
  }
  console.log('');
  console.log(`合计：改造前 ${result.totals.before} 处 -> 现在 ${result.totals.now} 处；` +
    `其中 ${result.totals.marked} 处为 [legacy-sync] 兼容层，${result.totals.unmarked} 处未标注。`);
  console.log(result.hotPathClear
    ? '热路径判定：PASS —— session-store / infinite-board-repo 的异步主路径同步 IO 已清零，剩余同步调用全部位于已标注兼容层。'
    : '热路径判定：FAIL —— 仍存在未标注的同步 IO 或异步函数体内同步 IO，请检查。');
  return result;
}

if (require.main === module) {
  const result = printReport();
  process.exitCode = result.hotPathClear ? 0 : 1;
}

module.exports = {
  FILES,
  HOT_PATH_FILES,
  auditSyncIo,
  printReport,
};
