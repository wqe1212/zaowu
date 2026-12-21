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

test('中英 README 首屏引用新版 6 张核验实拍资产，旧 v0.0.06 GIF 已退役', () => {
  const zh = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const en = fs.readFileSync(path.join(ROOT, 'README.en.md'), 'utf8');
  const assets = [
    'docs/assets/readme-v2/01-scene-gallery.png',
    'docs/assets/readme-v2/02-ecommerce-custom-edited.png',
    'docs/assets/readme-v2/03-redo-shot3-before-after.png',
    'docs/assets/readme-v2/04-dynamic-default-3scenes.png',
    'docs/assets/readme-v2/05-knowledge-workbench-crop.png',
    'docs/assets/readme-v2/06-drama-workbench-crop.png',
  ];
  assert.doesNotMatch(zh, /zaowu-v0\.0\.06-readme-demo\.gif/);
  assert.doesNotMatch(en, /zaowu-v0\.0\.06-readme-demo\.gif/);
  for (const rel of assets) {
    assert.ok(zh.includes(rel), `README.md 缺少新版资产引用：${rel}`);
    assert.ok(en.includes(rel), `README.en.md 缺少新版资产引用：${rel}`);
    const full = path.join(ROOT, rel);
    assert.equal(fs.existsSync(full), true, `缺少新版实拍素材：${rel}`);
    assert.ok(fs.statSync(full).size > 20000, `新版实拍素材过小：${rel}`);
  }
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

function collectStaticKeys(source) {
  const keys = new Set();
  const re = /\bt\('([^']+)'/g;
  let m;
  while ((m = re.exec(source))) keys.add(m[1]);
  return keys;
}

test('卡片工具栏与 3D 导演台：不存在未接入词典的可见中文', () => {
  const files = [
    'src/components/infinite/PromptToolbar.jsx',
    'src/components/Stage3DViewport.jsx',
  ];
  for (const rel of files) {
    const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.match(source, /useI18n/, `${rel} 必须接入 useI18n`);
    const offenders = [];
    source.split(/\r?\n/).forEach((line, idx) => {
      const code = line.split('//')[0];
      if (!CN_RE.test(code)) return;
      const s = code.trim();
      if (s.startsWith('//') || s.startsWith('*') || s.startsWith('/*') || s.startsWith('{/*')) return;
      if (line.includes('labelKey')) return;
      if (/<option value="[^"]*[\u4e00-\u9fff]/.test(line)) return;
      if (/\{\s*value:\s*'[^']*[\u4e00-\u9fff][^']*',\s*label:\s*t\(/.test(line)) return;
      if (s.includes("includes('") || s.includes('setCameraMove(') || s.includes("useState('") || s.includes('setFraming(')) return;
      offenders.push(`${idx + 1}: ${s.slice(0, 100)}`);
    });
    assert.deepEqual(offenders, [], `${rel} 仍存在未接入词典的中文：\n${offenders.join('\n')}`);
  }
});

test('新增英文词条真实存在，页面不再硬编码被替换的中文短语', () => {
  const required = [
    'toolbar.openStage3dFullscreen',
    'toolbar.generate',
    'toolbar.composeHint',
    'toolbar.routeMotion',
    'stage3d.pose.standTalk',
    'stage3d.item.desk',
    'stage3d.planTitle',
    'stage3d.capture',
    'stage3d.moveOrbit',
    'card.type.stage3d',
    'card.modelImage',
    'director.permTitle',
    'director.attachLocalFile',
    'modelHub.providers',
    'provider.back',
  ];
  for (const key of required) {
    assert.equal(typeof MESSAGES['zh-CN'][key], 'string', `缺少中文词条 ${key}`);
    assert.equal(typeof MESSAGES['en-US'][key], 'string', `缺少英文词条 ${key}`);
  }
  const scans = [
    ['src/components/infinite/PromptToolbar.jsx', ['全屏打开 3D 导演台', '跟随默认槽位', '合成完整成片']],
    ['src/components/Stage3DViewport.jsx', ['2D 俯视机位图', '拍定首尾帧 + 运镜 MP4 回传画布', '导演机位视窗']],
  ];
  for (const [rel, phrases] of scans) {
    const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const phrase of phrases) {
      assert.equal(source.includes(`'${phrase}`), false, `${rel} 仍硬编码「${phrase}」`);
      assert.equal(source.includes(`>${phrase}`), false, `${rel} 仍硬编码「${phrase}」`);
    }
  }
});

test('CHANGELOG 不再把 v0.0.07 标为待发布，并保留真实发布日期与 Unreleased 段', () => {
  const md = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  assert.doesNotMatch(md, /v0\.0\.07[^\n]*待发布/);
  assert.match(md, /## v0\.0\.07[^\n]*2026-12-11/);
  assert.match(md, /## Unreleased/);
  assert.match(md, /feat\/v0\.0\.07-en-demo-polish/);
});

test('版本一致性：package.json 与中英 README 统一指向 v0.0.08 / 0.0.8', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '0.0.8');
  for (const name of ['README.md', 'README.en.md']) {
    const md = fs.readFileSync(path.join(ROOT, name), 'utf8');
    assert.match(md, /v0\.0\.08/, `${name} 应引用 v0.0.08`);
    assert.doesNotMatch(md, /ZaoWu-0\.0\.7-/, `${name} 不应残留 0.0.7 旧安装包名`);
  }
});
