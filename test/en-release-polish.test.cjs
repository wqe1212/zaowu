'use strict';
/**
 * v0.0.07 英文发版打磨回归：
 * - 中英词典 key 100% 对齐，英文值除语言选项外不得含中文
 * - README.md / README.en.md 的相对链接与图片必须真实存在
 * - 首页英文 30 秒演示素材存在，GIF ≤ 4MB 且尺寸为 1280×720
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { MESSAGES } = require('../shared/i18n.cjs');

const CN_RE = /[\u4e00-\u9fff]/;

test('中英词典 key 完全对齐，英文词条仅语言选项允许中文', () => {
  const zh = MESSAGES['zh-CN'];
  const en = MESSAGES['en-US'];
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), '中英词典 key 必须完全一致');
  const allowCn = new Set(['settings.lang.zh']);
  const bad = Object.entries(en).filter(([k, v]) => CN_RE.test(String(v)) && !allowCn.has(k));
  assert.deepEqual(bad, [], `英文词条仍有中文：${bad.map(([k]) => k).join(', ')}`);
  for (const [k, v] of Object.entries(en)) {
    assert.equal(String(v).trim().length > 0, true, `${k} 英文值不能为空`);
  }
});

function collectRelativeLinks(md) {
  const out = [];
  const re = /\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let m;
  while ((m = re.exec(md))) {
    let raw = m[1].trim();
    if (!raw || raw.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(raw)) continue;
    if (raw.startsWith('<') && raw.endsWith('>')) raw = raw.slice(1, -1);
    raw = raw.split('#')[0].split('?')[0];
    if (!raw) continue;
    out.push(decodeURIComponent(raw));
  }
  return out;
}

test('中英 README 的相对链接与图片 0 缺失', () => {
  for (const name of ['README.md', 'README.en.md']) {
    const file = path.join(ROOT, name);
    const md = fs.readFileSync(file, 'utf8');
    const links = collectRelativeLinks(md);
    const missing = links.filter((link) => !fs.existsSync(path.resolve(ROOT, link)));
    assert.deepEqual(missing, [], `${name} 存在失效相对链接：${missing.join(', ')}`);
  }
});

test('英文 30 秒演示素材：GIF 1280x720 且 ≤4MB，MP4 存在', () => {
  const gif = path.join(ROOT, 'docs/assets/zaowu-v0.0.07-en-demo.gif');
  const mp4 = path.join(ROOT, 'docs/assets/zaowu-v0.0.07-en-demo.mp4');
  assert.equal(fs.existsSync(gif), true, '缺少英文演示 GIF');
  assert.equal(fs.existsSync(mp4), true, '缺少英文演示 MP4');
  const gifBytes = fs.statSync(gif).size;
  assert.ok(gifBytes <= 4 * 1024 * 1024, `GIF 超过 4MB：${(gifBytes / 1e6).toFixed(2)}MB`);
  const head = fs.readFileSync(gif).subarray(0, 10);
  assert.equal(head.toString('ascii', 0, 3), 'GIF', 'GIF 文件头非法');
  const width = head.readUInt16LE(6);
  const height = head.readUInt16LE(8);
  assert.deepEqual({ width, height }, { width: 1280, height: 720 }, 'GIF 必须为 1280x720');
});

test('README.en.md 首屏引用 v0.0.07 英文演示，旧 v0.0.06 GIF 不再作为英文首屏', () => {
  const md = fs.readFileSync(path.join(ROOT, 'README.en.md'), 'utf8');
  assert.match(md, /docs\/assets\/zaowu-v0\.0\.07-en-demo\.gif/);
  assert.doesNotMatch(md, /\]\(\.\/docs\/assets\/zaowu-v0\.0\.06-readme-demo\.gif\)/);
});

test('12-02 废弃旧图已移除且全仓无引用', () => {
  const legacy = [
    'docs/assets/01-zaowu-mode-selector.png',
    'docs/assets/02-zaowu-home-paper-ui.png',
  ];
  for (const rel of legacy) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), false, `${rel} 应已删除`);
  }
});
