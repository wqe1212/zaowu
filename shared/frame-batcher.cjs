'use strict';
/**
 * 流式 chunk 合帧纯函数（v6 模块三）
 *
 * 真实 UI 由 requestAnimationFrame 每帧最多提交一次；
 * 这里用纯函数模拟“500 个 SSE chunk 按 33ms 帧窗口合并”的提交次数，
 * 便于 Node 单测与 perf 脚本在不启动 React 的情况下验收 ≥85% 降幅。
 */

function simulateCoalescedCommits(chunkTimes = [], frameIntervalMs = 33) {
  const interval = Math.max(1, Number(frameIntervalMs) || 33);
  const frames = new Set();
  for (const value of Array.isArray(chunkTimes) ? chunkTimes : []) {
    const t = Number(value);
    if (!Number.isFinite(t) || t < 0) continue;
    frames.add(Math.floor(t / interval));
  }
  return frames.size;
}

function createChunkArrivalSimulator({ chunks = 500, durationMs = 1000 } = {}) {
  const total = Math.max(1, Math.floor(Number(chunks) || 500));
  const duration = Math.max(1, Number(durationMs) || 1000);
  return Array.from({ length: total }, (_, index) => (duration * index) / Math.max(1, total - 1));
}

module.exports = {
  simulateCoalescedCommits,
  createChunkArrivalSimulator,
};
