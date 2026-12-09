'use strict';
/**
 * 测试用 FFmpeg 环境适配器。
 *
 * 目标：干净机（没有 FFmpeg）上不把“缺依赖”误报成“产品坏了”。
 * - 需要真实合成的用例：显式 skip，并给出中文安装引导；
 * - 不需要真实合成的用例：用 mock / 纯函数继续跑；
 * - 设置 ZAOWU_DISABLE_FFMPEG=1 可稳定模拟无 FFmpeg 环境。
 */

const finder = require('../../electron/services/ffmpeg-finder.cjs');

let cached = null;

function getFfmpegInfo() {
  if (!cached) cached = finder.detectFfmpeg();
  return cached;
}

function resetFfmpegInfo() {
  cached = null;
  finder.clearFfmpegDetectCache();
}

function ffmpegSkipReason(prefix = '当前环境未检测到 FFmpeg') {
  const info = getFfmpegInfo();
  if (info.ok) return false;
  return `${prefix}，跳过需要真实视频合成的用例。${info.error || ''}`.trim();
}

function requireFfmpeg(t, prefix = '当前环境未检测到 FFmpeg') {
  const info = getFfmpegInfo();
  if (info.ok) return info;
  t.skip(ffmpegSkipReason(prefix));
  return null;
}

module.exports = {
  getFfmpegInfo,
  resetFfmpegInfo,
  ffmpegSkipReason,
  requireFfmpeg,
};
