'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const te = require('../shared/template-engine.cjs');
const motifs = require('../shared/emotion-motifs.cjs');

test('模板插值可深层读取上下文并在缺失字段时安全置空', () => {
  const ctx = {
    inputs: { topic: '农村防诈骗', durationSec: '30 秒' },
    n1_brief: { coreMessage: '多看一眼来电号码', tags: ['老人', '亲情'] },
  };
  const out = te.interpolate('主题：{{inputs.topic}}，核心：{{n1_brief.coreMessage}}，缺省：{{missing.field}}', ctx);
  assert.equal(out, '主题：农村防诈骗，核心：多看一眼来电号码，缺省：');

  const mapped = te.resolveNodeInputs({
    inputMapping: [
      { key: 'brief', source: '{{n1_brief}}' },
      { key: 'title', source: '{{inputs.topic}}-成片' },
    ],
  }, ctx);
  assert.deepEqual(mapped.brief, ctx.n1_brief);
  assert.equal(mapped.title, '农村防诈骗-成片');
});

test('拓扑排序能按依赖定序、切片局部重跑子图并拦截循环依赖', () => {
  const nodes = [
    { id: 'c', title: 'C' },
    { id: 'a', title: 'A' },
    { id: 'b', title: 'B' },
    { id: 'd', title: 'D' },
  ];
  const edges = [
    { source: 'a', target: 'b' },
    { source: 'b', target: 'c' },
    { source: 'b', target: 'd' },
  ];
  const res = te.topoSortNodes(nodes, edges);
  assert.equal(res.ok, true);
  assert.deepEqual(res.orderedNodes.map((n) => n.id), ['a', 'b', 'c', 'd']);

  const sub = te.sliceSubgraphFrom(res.orderedNodes, edges, 'b');
  assert.deepEqual(sub.map((n) => n.id), ['b', 'c', 'd']);

  const cyclic = te.topoSortNodes(
    [{ id: 'x', title: 'X' }, { id: 'y', title: 'Y' }],
    [{ source: 'x', target: 'y' }, { source: 'y', target: 'x' }],
  );
  assert.equal(cyclic.ok, false);
  assert.match(cyclic.error, /循环依赖/);
});

test('CSV 解析器正确处理带引号逗号、BOM 头与条数限制', () => {
  const csv = '\uFEFF商品名,评价痛点,价格\n"静音破壁机, 迷你款","早上太吵, 邻居投诉",299\n"手冲壶",出水慢,169\n';
  const parsed = te.parseCsvRows(csv, 10);
  assert.deepEqual(parsed.headers, ['商品名', '评价痛点', '价格']);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0]['商品名'], '静音破壁机, 迷你款');
  assert.equal(parsed.rows[0]['评价痛点'], '早上太吵, 邻居投诉');
});

test('通用情绪母题库能按关键词匹配三幕结构', () => {
  const waiting = motifs.findMotif('深夜等待家人回家');
  assert.equal(waiting.id, 'waiting-light');
  assert.ok(waiting.beatSheet.length >= 3);

  const stranger = motifs.findMotif('雨天陌生人帮忙');
  assert.equal(stranger.id, 'stranger-kindness');
});
