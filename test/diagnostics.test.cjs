'use strict';

/**
 * 脱敏诊断报告工具安全测试：确保绝不向 GitHub Issue 泄露 API Key、Bearer Token 或本机用户名。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('DIAG-01：彻底脱敏 API Key、Bearer Token 与 Windows/macOS 用户名路径', async () => {
  const mod = await import(pathToFileURL(path.resolve(__dirname, '../src/utils/diagnostics.js')).href);
  const report = mod.buildSanitizedDiagnosticsReport({
    appState: {
      version: '0.0.8',
      ffmpeg: { ok: false },
      slotBindings: { llm: { providerId: 'openai', modelId: 'gpt-5' } },
    },
    area: 'design-studio',
    errorText: 'Error with sk-abc1234567890xyz and Bearer eyJhbGciOiJIUzI1NiJ9.xxx at C:\\Users\\yu\\AppData\\zaowu',
  });

  assert.doesNotMatch(report, /sk-abc1234567890xyz/);
  assert.doesNotMatch(report, /eyJhbGciOiJIUzI1NiJ9/);
  assert.doesNotMatch(report, /C:\\Users\\yu\\/);
  assert.match(report, /\[REDACTED_KEY\]/);
  assert.match(report, /\[REDACTED_TOKEN\]/);
  assert.match(report, /<user>/);
});
