'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const gift = require('../shared/giftcode.cjs');

test('官网浏览器生成的共创码固定向量在桌面端校验通过', () => {
  // 以下两个向量由官网 deployment-work/psa-archive-20260712/zaowu.js 实测生成
  for (const vec of ['ZW26-ED4D-QHZY-C5LT', 'ZW26-W6A9-MP5N-SHUE']) {
    const res = gift.verify(vec);
    assert.equal(res.ok, true, `固定向量应校验通过：${vec}，实际原因：${res.reason}`);
    assert.equal(res.code, vec);
  }
});

test('支持小写、去分隔符与前后空格的规范化校验', () => {
  const res = gift.verify('  zw26 ed4d qhzy c5lt  ');
  assert.equal(res.ok, true);
  assert.equal(res.code, 'ZW26-ED4D-QHZY-C5LT');
});

test('随机生成 20 个共创码全部合法且互不撞车', () => {
  const seen = new Set();
  for (let i = 0; i < 20; i++) {
    const code = gift.generate();
    assert.match(code, /^ZW26-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    assert.equal(gift.verify(code).ok, true);
    seen.add(code);
  }
  assert.equal(seen.size, 20);
});

test('篡改校验位、前缀错误与易混字符均给出清晰中文原因', () => {
  const badCheck = gift.verify('ZW26-ED4D-QHZY-AAAA');
  assert.equal(badCheck.ok, false);
  assert.match(badCheck.reason, /校验位/);

  const badPrefix = gift.verify('ABCD-ED4D-QHZY-C5LT');
  assert.equal(badPrefix.ok, false);
  assert.match(badPrefix.reason, /ZW26/);

  const badChar = gift.verify('ZW26-01IO-QHZY-C5LT');
  assert.equal(badChar.ok, false);
  assert.match(badChar.reason, /无效字符/);

  const badLen = gift.verify('ZW26-SHORT');
  assert.equal(badLen.ok, false);
  assert.match(badLen.reason, /16 位/);
});
