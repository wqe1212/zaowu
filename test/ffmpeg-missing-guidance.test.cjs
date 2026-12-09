'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const finder = require('../electron/services/ffmpeg-finder.cjs');

test('无 FFmpeg 时返回清晰中文引导，并可稳定模拟干净机', () => {
  const old = process.env.ZAOWU_DISABLE_FFMPEG;
  process.env.ZAOWU_DISABLE_FFMPEG = '1';
  finder.clearFfmpegDetectCache();
  try {
    const info = finder.detectFfmpeg();
    assert.equal(info.ok, false);
    assert.equal(info.disabledBy, 'ZAOWU_DISABLE_FFMPEG');
    assert.match(info.error, /未检测到 FFmpeg/);
    assert.match(info.error, /设置 → 模型中心/);
    assert.ok(Array.isArray(info.guidance) && info.guidance.length >= 4);
    assert.ok(info.guidance.some((line) => /winget/i.test(line)));
    assert.ok(info.guidance.some((line) => /ffmpeg -version/i.test(line)));

    const env = finder.injectFfmpegIntoEnv(info, { PATH: 'C:\\Windows\\System32' });
    assert.equal(env.FFMPEG_PATH, undefined);
    assert.equal(env.FFPROBE_PATH, undefined);
    assert.equal(env.PATH, 'C:\\Windows\\System32');
  } finally {
    if (old === undefined) delete process.env.ZAOWU_DISABLE_FFMPEG;
    else process.env.ZAOWU_DISABLE_FFMPEG = old;
    finder.clearFfmpegDetectCache();
  }
});

test('FFmpeg 引导文案包含可执行的安装与手动指定路径', () => {
  assert.ok(finder.FFMPEG_GUIDANCE.length >= 4);
  const text = finder.FFMPEG_GUIDANCE.join('\n');
  assert.match(text, /Gyan\.FFmpeg/);
  assert.match(text, /scoop install ffmpeg/i);
  assert.match(text, /ffmpeg\.exe/);
  assert.match(text, /生图、文本、SOP 编排仍可用/);
});
