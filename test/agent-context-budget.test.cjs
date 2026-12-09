'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const orchestrator = require('../electron/services/agent-orchestrator.cjs');

test('工具返回值进入模型上下文默认 ≤2KB，仍是合法 JSON 且带截断提示', () => {
  const huge = {
    ok: true,
    nodes: Array.from({ length: 80 }, (_, i) => ({
      id: `node_${i}`,
      title: `节点 ${i}`,
      prompt: '很长的提示词'.repeat(80),
      params: { width: 1920, height: 1080, nested: { a: 'x'.repeat(200) } },
    })),
  };
  const text = orchestrator.serializeToolDataSafely(huge);
  assert.ok(text.length <= 2200, `tool context too large: ${text.length}`);
  const parsed = JSON.parse(text);
  assert.equal(parsed.ok, true);
  assert.ok(parsed._truncated || parsed.truncated || JSON.stringify(parsed).includes('截断'));
});
