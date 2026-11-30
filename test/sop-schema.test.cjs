'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const schema = require('../shared/sop-schema.cjs');

const WORKFLOWS_DIR = path.resolve(__dirname, '../workflows');

test('workflows 目录中所有内置 .sop.json 文件均可解析并校验通过', () => {
  const files = fs.readdirSync(WORKFLOWS_DIR).filter((f) => f.endsWith('.sop.json'));
  assert.ok(files.length >= 2, '应至少内置公益与电商两套基础 SOP 模板');
  for (const file of files) {
    const raw = fs.readFileSync(path.join(WORKFLOWS_DIR, file), 'utf8');
    const res = schema.parseSopJson(raw);
    assert.equal(res.ok, true, `${file} 校验失败：${res.errors.join('；')}`);
    assert.ok(res.sop.nodes.length >= 4, `${file} 节点数不足`);
    assert.ok(res.sop.inputs.length >= 2, `${file} 表单输入项不足`);
  }
});

test('缺失关键字段、悬空连线或自环时返回可读的中文错误列表', () => {
  const bad = {
    meta: { id: '', name: '' },
    inputs: [{ key: 'a', label: 'A' }, { key: 'a', label: '' }],
    nodes: [
      { id: 'n1', title: '起点', kind: 'unknown_kind', slot: 'bad_slot' },
      { id: 'n1', title: '', kind: 'llm' },
    ],
    edges: [
      { source: 'n1', target: 'n1' },
      { source: 'n1', target: 'missing' },
    ],
  };
  const check = schema.validateSop(bad);
  assert.equal(check.ok, false);
  const text = check.errors.join('\n');
  assert.match(text, /meta\.id/);
  assert.match(text, /重复/);
  assert.match(text, /不受支持/);
  assert.match(text, /自己连自己/);
  assert.match(text, /不存在的终点节点/);
});

test('残缺 JSON 文本返回中文解析错误，normalizeSop 可自动补齐坐标与边 id', () => {
  const badJson = schema.parseSopJson('{ invalid');
  assert.equal(badJson.ok, false);
  assert.match(badJson.errors[0], /JSON 格式解析失败/);

  const minimal = schema.parseSopJson(JSON.stringify({
    meta: { id: 'demo', name: '测试流程' },
    nodes: [
      { id: 'a', title: '需求', kind: 'input' },
      { id: 'b', title: '写作', kind: 'llm' },
    ],
    edges: [{ source: 'a', target: 'b' }],
  }));
  assert.equal(minimal.ok, true);
  assert.equal(typeof minimal.sop.nodes[0].position.x, 'number');
  assert.equal(minimal.sop.nodes[1].slot, 'llm');
  assert.ok(minimal.sop.edges[0].id);
});
