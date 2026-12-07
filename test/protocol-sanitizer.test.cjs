'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { sanitizeProtocolText, createProtocolStreamGuard } = require('../shared/protocol-sanitizer.cjs');
const llmClient = require('../electron/services/llm-client.cjs');

test('静态清洗剥离 DeepSeek ｜DSML｜invoke / DSML / tool_call 块，不泄露内部参数', () => {
  const raw = [
    '开头。',
    '<｜DSML｜invoke name="canvas_add_node">',
    '{"prompt":"内部参数不应出现","apiKey":"secret"}',
    '</｜DSML｜invoke>',
    '<|DSML|invoke name="x">内部DSML</|DSML|invoke>',
    '<tool_call>{"tool":"x"}</tool_call>',
    '<tool_result>内部结果</tool_result>',
    '结尾。',
  ].join('\n');
  const clean = sanitizeProtocolText(raw);
  assert.match(clean, /开头/);
  assert.match(clean, /结尾/);
  assert.doesNotMatch(clean, /内部参数|内部DSML|内部结果|apiKey|invoke/);
  assert.equal(llmClient.stripProtocolMarkers(raw).includes('内部参数'), false);
});

test('流式状态机跨 chunk 拆分标签时零裸漏', () => {
  const full = '先看结论。<｜DSML｜invoke name="x">{"secret":"不应出现"}</｜DSML｜invoke>然后执行。';
  for (let split = 1; split < full.length; split++) {
    const guard = createProtocolStreamGuard();
    const a = guard.push(full.slice(0, split));
    const b = guard.push(full.slice(split));
    const c = guard.flush();
    const visible = `${a}${b}${c}`;
    assert.doesNotMatch(visible, /invoke|secret|不应出现/, `split=${split}`);
    assert.match(visible, /先看结论/);
    assert.match(visible, /然后执行/);
  }
});

test('未闭合协议块 flush 时丢弃，不把内部参数漏给用户', () => {
  const guard = createProtocolStreamGuard();
  const a = guard.push('正常开头<｜DSML｜invoke name="x">{"secret"');
  const b = guard.flush();
  assert.equal(a, '正常开头');
  assert.equal(b, '');
});

test('正常文本里的小于号与代码比较符不被误删', () => {
  const raw = '如果 a < b 且 b <= c，就输出 <3 的表情。';
  assert.equal(sanitizeProtocolText(raw), raw);
});
