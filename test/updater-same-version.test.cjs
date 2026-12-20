'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const {
  createUpdateService,
  parseLatestYml,
  hasSameVersionUpdate,
  readLocalFingerprint,
} = require('../electron/services/updater.cjs');

const ROOT = path.resolve(__dirname, '..');
const VERSION = '0.0.8';

function sha512Base64(buf) {
  return crypto.createHash('sha512').update(buf).digest('base64');
}

function buildLatestYml({ version, fileName, sha512, size, releaseDate }) {
  return [
    `version: ${version}`,
    'files:',
    `  - url: ${fileName}`,
    `    sha512: ${sha512}`,
    `    size: ${size}`,
    `path: ${fileName}`,
    `sha512: ${sha512}`,
    `releaseDate: '${releaseDate}'`,
    '',
  ].join('\n');
}

/** 启动本地 HTTP 模拟更新源。 */
function startFeedServer({ installer, ymlOverride = null, tamper = false } = {}) {
  const fileName = `ZaoWu-${VERSION}-x64-Setup.exe`;
  const sha512 = sha512Base64(installer);
  const hits = { yml: 0, installer: 0 };
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    if (url === '/latest.yml') {
      hits.yml += 1;
      const yml = ymlOverride || buildLatestYml({
        version: VERSION,
        fileName,
        sha512,
        size: installer.length,
        releaseDate: '2099-01-01T00:00:00.000Z',
      });
      res.writeHead(200, { 'Content-Type': 'text/yaml' });
      res.end(yml);
      return;
    }
    if (url === `/${fileName}`) {
      hits.installer += 1;
      const body = tamper ? Buffer.concat([installer, Buffer.from('tampered')]) : installer;
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length });
      // 分块写出，验证流式下载与 progress
      const half = Math.floor(body.length / 2);
      res.write(body.subarray(0, half));
      setTimeout(() => res.end(body.subarray(half)), 10);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        hits,
        fileName,
        sha512,
        feedUrl: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function makeEnv(feedUrl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-updater-sv-'));
  return {
    dir,
    env: { ZAOWU_UPDATE_FEED: feedUrl },
    fingerprintPaths: {
      userDataFpPath: path.join(dir, 'userData', 'updater-fingerprint.json'),
      bundleFpPath: path.join(dir, 'resources', 'build-fingerprint.json'),
      downloadDir: path.join(dir, 'updates'),
    },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function makeApp() {
  let quit = 0;
  return {
    getVersion: () => VERSION,
    isPackaged: true,
    quit: () => { quit += 1; },
    get quitCount() { return quit; },
  };
}

test('版本号锁检：package.json version 严格等于 0.0.8', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '0.0.8');
});

test('parseLatestYml / hasSameVersionUpdate：同版本 sha512 与 releaseDate 判定', () => {
  const yml = buildLatestYml({
    version: VERSION, fileName: 'a.exe', sha512: 'AAA==', size: 1, releaseDate: '2099-01-01T00:00:00.000Z',
  });
  const remote = parseLatestYml(yml);
  assert.equal(remote.version, VERSION);
  assert.equal(remote.path, 'a.exe');
  assert.equal(remote.sha512, 'AAA==');

  assert.equal(hasSameVersionUpdate(null, remote, VERSION), true, '无本地指纹且远端有包应视为可刷新');
  assert.equal(hasSameVersionUpdate({ sha512: 'AAA==' }, remote, VERSION), false, 'sha512 相同不应更新');
  assert.equal(
    hasSameVersionUpdate({ sha512: 'BBB==', builtAt: '2000-01-01T00:00:00.000Z' }, remote, VERSION),
    true,
    '本机构建更早且 sha512 不同应更新'
  );
  assert.equal(
    hasSameVersionUpdate({ sha512: 'BBB==', builtAt: '2100-01-01T00:00:00.000Z' }, remote, VERSION),
    false,
    '本机构建比远端更新则不应降级'
  );
  assert.equal(hasSameVersionUpdate(null, { ...remote, version: '0.0.9' }, VERSION), false, '不同版本不走同版本通道');
});

test('同 commit 但 sha512 不同且远端发布时间晚于本机构建：绝不误报同版本热更新', () => {
  const remote = parseLatestYml(buildLatestYml({
    version: VERSION, fileName: 'a.exe', sha512: 'REMOTE_SHA==', size: 1, releaseDate: '2099-01-01T00:00:00.000Z',
  }));
  const local = { version: VERSION, commit: 'abc1234', sha512: 'LOCAL_SHA==', builtAt: '2026-01-01T00:00:00.000Z' };
  // 同一 commit：即便 sha512 不同（重新打包产生不同哈希）且远端更晚，也必须判定为无更新
  assert.equal(hasSameVersionUpdate(local, remote, VERSION, { commit: 'abc1234' }), false, '同 commit 不得误报');
  // 对照：commit 不同才允许提示同版本更新
  assert.equal(hasSameVersionUpdate(local, remote, VERSION, { commit: 'def5678' }), true, '不同 commit 且更晚应提示');
  // 远端指纹缺失 + 仅 10 分钟构建抖动：不得误报
  const jitterRemote = { ...remote, releaseDate: '2026-01-01T00:10:00.000Z' };
  assert.equal(hasSameVersionUpdate(local, jitterRemote, VERSION, null), false, '20 分钟内构建抖动不得误报');
  // commit 为 unknown 视为无指纹，不应误把它当作同 commit
  assert.equal(
    hasSameVersionUpdate({ ...local, commit: 'unknown' }, remote, VERSION, { commit: 'unknown' }),
    true,
    'unknown commit 不参与同 commit 判定'
  );
});

test('同版本 0.0.8 热更新端到端：检测 -> 流式下载 -> SHA-512 校验 -> 记录指纹并启动安装', async () => {
  const installer = crypto.randomBytes(256 * 1024);
  const feed = await startFeedServer({ installer });
  const ctx = makeEnv(feed.feedUrl);
  try {
    const app = makeApp();
    const launched = [];
    const states = [];
    const service = createUpdateService({
      app,
      getWindow: () => null,
      env: ctx.env,
      fingerprintPaths: ctx.fingerprintPaths,
      launchInstallerImpl: (p, meta) => launched.push({ p, meta }),
    });

    // 本机已安装指纹：sha512 不同且构建更早
    fs.mkdirSync(path.dirname(ctx.fingerprintPaths.bundleFpPath), { recursive: true });
    fs.writeFileSync(ctx.fingerprintPaths.bundleFpPath, JSON.stringify({
      version: VERSION, commit: 'old', builtAt: '2020-01-01T00:00:00.000Z', sha512: 'old-sha',
    }));

    const checked = await service.check();
    assert.equal(checked.ok, true, JSON.stringify(checked));
    const st = service.getState();
    assert.equal(st.status, 'available');
    assert.equal(st.sameVersionRefresh, true);
    assert.equal(st.remoteSha512, feed.sha512);
    assert.equal(st.remotePath, feed.fileName);
    assert.ok(st.releaseDate);
    assert.equal(feed.hits.yml >= 1, true);

    const dl = await service.download();
    assert.equal(dl.ok, true, JSON.stringify(dl));
    assert.equal(service.getState().status, 'downloaded');
    assert.equal(service.getState().percent, 100);
    const installerPath = service.getState().installerPath;
    assert.ok(installerPath && fs.existsSync(installerPath), '安装包应落盘');
    assert.equal(sha512Base64(fs.readFileSync(installerPath)), feed.sha512, '落盘安装包 sha512 必须一致');
    assert.equal(feed.hits.installer, 1);

    const inst = service.install();
    assert.equal(inst.ok, true);
    assert.equal(inst.sameVersionRefresh, true);
    const fp = JSON.parse(fs.readFileSync(ctx.fingerprintPaths.userDataFpPath, 'utf8'));
    assert.equal(fp.sha512, feed.sha512, '安装后应记录新指纹');
    assert.equal(fp.version, VERSION);

    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(launched.length, 1, '应启动安装包');
    assert.equal(launched[0].p, installerPath);
    assert.equal(app.quitCount, 1, '应退出应用以便覆盖安装');

    // 安装后再次检查：指纹 sha512 相同，不再提示同版更新
    const service2 = createUpdateService({
      app: makeApp(),
      getWindow: () => null,
      env: ctx.env,
      fingerprintPaths: ctx.fingerprintPaths,
    });
    const again = await service2.check();
    assert.equal(again.ok, true);
    assert.equal(service2.getState().status, 'up-to-date');
    assert.equal(service2.getState().sameVersionRefresh, false);
    const merged = readLocalFingerprint({ getPath: () => '' }, ctx.fingerprintPaths);
    assert.equal(merged.sha512, feed.sha512);
    service.dispose();
    service2.dispose();
    void states;
  } finally {
    await feed.close();
    ctx.cleanup();
  }
});

test('同版本热更新：SHA-512 被篡改时下载必须失败且不得落盘安装包', async () => {
  const installer = crypto.randomBytes(64 * 1024);
  const feed = await startFeedServer({ installer, tamper: true });
  const ctx = makeEnv(feed.feedUrl);
  try {
    const launched = [];
    const service = createUpdateService({
      app: makeApp(),
      getWindow: () => null,
      env: ctx.env,
      fingerprintPaths: ctx.fingerprintPaths,
      launchInstallerImpl: (p) => launched.push(p),
    });
    const checked = await service.check();
    assert.equal(checked.ok, true);
    assert.equal(service.getState().sameVersionRefresh, true);

    const dl = await service.download();
    assert.equal(dl.ok, false);
    assert.equal(service.getState().status, 'error');
    assert.match(service.getState().message, /SHA-512|完整性/);
    const leftovers = fs.existsSync(ctx.fingerprintPaths.downloadDir)
      ? fs.readdirSync(ctx.fingerprintPaths.downloadDir)
      : [];
    assert.deepEqual(leftovers, [], '校验失败不得遗留安装包或 .part 临时文件');

    const inst = service.install();
    assert.equal(inst.ok, false, '校验失败后必须拒绝安装');
    assert.equal(launched.length, 0);
    service.dispose();
  } finally {
    await feed.close();
    ctx.cleanup();
  }
});

test('同版本热更新：远端 sha512 与本机指纹一致时判定已是最新，不触发下载', async () => {
  const installer = crypto.randomBytes(32 * 1024);
  const feed = await startFeedServer({ installer });
  const ctx = makeEnv(feed.feedUrl);
  try {
    fs.mkdirSync(path.dirname(ctx.fingerprintPaths.userDataFpPath), { recursive: true });
    fs.writeFileSync(ctx.fingerprintPaths.userDataFpPath, JSON.stringify({
      version: VERSION, sha512: feed.sha512, installedAt: new Date().toISOString(),
    }));
    const service = createUpdateService({
      app: makeApp(),
      getWindow: () => null,
      env: ctx.env,
      fingerprintPaths: ctx.fingerprintPaths,
    });
    const res = await service.check();
    assert.equal(res.ok, true);
    assert.equal(service.getState().status, 'up-to-date');
    assert.equal(service.getState().sameVersionRefresh, false);
    const dl = await service.download();
    assert.equal(dl.ok, false);
    assert.equal(dl.reason, 'not-available');
    assert.equal(feed.hits.installer, 0, '已是最新不应下载安装包');
    service.dispose();
  } finally {
    await feed.close();
    ctx.cleanup();
  }
});
