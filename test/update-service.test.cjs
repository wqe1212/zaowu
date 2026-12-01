'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const {
  createUpdateService,
  sanitizeMessage,
  normalizeFeedUrl,
  DEFAULT_FEED_URL,
} = require('../electron/services/updater.cjs');

function makeApp(overrides = {}) {
  return {
    getVersion: () => '0.0.2',
    isPackaged: false,
    ...overrides,
  };
}

test('更新源：默认值、非法协议回退与末尾斜杠归一', () => {
  assert.equal(normalizeFeedUrl(''), DEFAULT_FEED_URL);
  assert.equal(normalizeFeedUrl('ftp://example.com/feed'), DEFAULT_FEED_URL);
  assert.equal(normalizeFeedUrl('https://mirror.example.com/feed/'), 'https://mirror.example.com/feed');
  assert.equal(normalizeFeedUrl('  https://a.b/c  '), 'https://a.b/c');
});

test('更新源：ZAOWU_UPDATE_FEED 可覆盖', () => {
  const service = createUpdateService({
    app: makeApp(),
    getWindow: () => null,
    env: { ZAOWU_UPDATE_FEED: 'https://mirror.example.com/zaowu/' },
  });
  assert.equal(service.feedUrl, 'https://mirror.example.com/zaowu');
  service.dispose();
});

test('错误信息：脱敏令牌、密钥与用户目录', () => {
  const msg = sanitizeMessage(
    'Bearer abcdef123456 failed at C:\\Users\\yu\\AppData with sk-1234567890abcd and AQ.abcdefgh123'
  );
  assert.ok(!msg.includes('abcdef123456'));
  assert.ok(!msg.includes('sk-1234567890abcd'));
  assert.ok(!msg.includes('AQ.abcdefgh123'));
  assert.ok(!msg.includes('\\yu\\'));
  assert.ok(msg.length <= 500);
});

test('未打包环境：检查更新返回 dev，状态可读', async () => {
  const service = createUpdateService({
    app: makeApp(),
    getWindow: () => null,
    env: {},
    autoCheckDelayMs: 1,
  });
  assert.equal(service.getState().status, 'idle');
  const res = await service.check();
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'dev');
  assert.equal(service.getState().status, 'dev');
  assert.equal(service.getState().currentVersion, '0.0.2');
  service.dispose();
});

test('未打包环境：下载与安装同样被 dev 拦截', async () => {
  const service = createUpdateService({ app: makeApp(), getWindow: () => null, env: {} });
  const download = await service.download();
  assert.equal(download.ok, false);
  assert.equal(download.reason, 'dev');
  const install = service.install();
  assert.equal(install.ok, false);
  assert.equal(install.reason, 'dev');
  service.dispose();
});

test('未下载完成时安装被拒绝', () => {
  const service = createUpdateService({
    app: makeApp({ isPackaged: true }),
    getWindow: () => null,
    env: {},
  });
  const res = service.install();
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'not-downloaded');
  service.dispose();
});

test('未发现更新时下载被拒绝', async () => {
  const service = createUpdateService({
    app: makeApp({ isPackaged: true }),
    getWindow: () => null,
    env: {},
  });
  const res = await service.download();
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'not-available');
  service.dispose();
});
