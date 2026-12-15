'use strict';
/**
 * FFmpeg 应用内一键下载安装闭环专项测试：
 * - 官方 SHA-256 校验解析（Gyan.dev 单行格式 + BtbN 多行清单格式）
 * - HTTPS 与官方域名白名单校验（含重定向拦截）
 * - ZIP 路径穿越防护（../、盘符、绝对路径）+ 白名单仅提取 ffmpeg/ffprobe
 * - 完整端到端安装、取消清理、SHA-256 校验失败、体积越界、备源自动回退、二进制自检失败保护
 * - 隔离屏蔽系统 FFmpeg 下自动由红转绿（绝不修改系统 PATH）
 * - 首启向导 / 模型中心 / 通用设置 UI 接线与中英双语文案对齐
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const JSZip = require('jszip');

const installer = require('../electron/services/ffmpeg-installer.cjs');
const finder = require('../electron/services/ffmpeg-finder.cjs');
const { assessFirstRunReadiness } = require('../shared/onboarding-plan.cjs');
const { MESSAGES } = require('../shared/i18n.cjs');

const ROOT = path.resolve(__dirname, '..');

function makeTmp(prefix = 'zaowu-ffmpeg-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sha256Of(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function buildTestZip(entries) {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) {
    zip.file(name, content);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function startLocalHttpServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => { try { server.closeAllConnections?.(); } catch {} server.close(() => r()); }),
      });
    });
  });
}

test('官方 SHA-256 校验文件解析：兼容 Gyan.dev 单行与 BtbN 多行清单并拒绝非法格式', () => {
  const hashA = 'a'.repeat(64);
  const hashB = 'b'.repeat(64);
  assert.equal(installer.parseOfficialSha256(`${hashA}\n`, 'ffmpeg-release-essentials.zip'), hashA);

  const btbnManifest = [
    `${hashA}  ffmpeg-master-latest-linux64-gpl.tar.xz`,
    `${hashB}  ffmpeg-master-latest-win64-gpl.zip`,
  ].join('\n');
  assert.equal(installer.parseOfficialSha256(btbnManifest, 'ffmpeg-master-latest-win64-gpl.zip'), hashB);

  assert.throws(
    () => installer.parseOfficialSha256(btbnManifest, 'missing.zip'),
    (err) => err.code === 'CHECKSUM_PARSE_FAILED',
  );
  assert.throws(
    () => installer.parseOfficialSha256('not-a-valid-sha256'),
    (err) => err.code === 'CHECKSUM_PARSE_FAILED',
  );
});

test('URL 安全校验：强制 HTTPS 且限制官方域名白名单', () => {
  assert.equal(
    installer.validateTrustedUrl('https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip', ['www.gyan.dev']),
    'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip',
  );
  assert.throws(
    () => installer.validateTrustedUrl('http://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip', ['www.gyan.dev']),
    (err) => err.code === 'UNTRUSTED_URL',
  );
  assert.throws(
    () => installer.validateTrustedUrl('https://evil.example.com/ffmpeg.zip', ['www.gyan.dev', 'github.com']),
    (err) => err.code === 'UNTRUSTED_URL',
  );
});

test('ZIP 路径穿越防护与白名单单提：拒绝 ../ 与盘符路径，正常包仅提 ffmpeg.exe 与 ffprobe.exe', async () => {
  const tmp = makeTmp('zaowu-zip-guard-');
  try {
    // 1) 正常压缩包：包含多余文档与 dll，仅应提取 ffmpeg.exe 和 ffprobe.exe
    const goodZipBuf = await buildTestZip({
      'ffmpeg-9.1-essentials_build/README.txt': 'readme text',
      'ffmpeg-9.1-essentials_build/bin/ffmpeg.exe': Buffer.from('FAKE_FFMPEG_BINARY_DATA_001'),
      'ffmpeg-9.1-essentials_build/bin/ffprobe.exe': Buffer.from('FAKE_FFPROBE_BINARY_DATA_002'),
      'ffmpeg-9.1-essentials_build/bin/extra.dll': Buffer.from('SHOULD_NOT_BE_EXTRACTED'),
    });
    const goodZipPath = path.join(tmp, 'good.zip');
    const goodOut = path.join(tmp, 'out-good');
    fs.writeFileSync(goodZipPath, goodZipBuf);

    const extracted = await installer.extractFfmpegBinariesFromZip(goodZipPath, goodOut, { platform: 'win32' });
    assert.equal(path.basename(extracted.ffmpegPath), 'ffmpeg.exe');
    assert.equal(path.basename(extracted.ffprobePath), 'ffprobe.exe');
    assert.equal(fs.readFileSync(extracted.ffmpegPath, 'utf8'), 'FAKE_FFMPEG_BINARY_DATA_001');
    assert.equal(fs.readFileSync(extracted.ffprobePath, 'utf8'), 'FAKE_FFPROBE_BINARY_DATA_002');
    assert.deepEqual(fs.readdirSync(goodOut).sort(), ['ffmpeg.exe', 'ffprobe.exe']);

    // 2) 路径穿越压缩包（../evil.exe）：即使不是 ffmpeg，也必须整体拒绝且 0 文件落盘
    const evilZipBuf = await buildTestZip({
      'ffmpeg-9.1-essentials_build/bin/ffmpeg.exe': Buffer.from('FAKE_FFMPEG'),
      '../escaped-evil.exe': Buffer.from('EVIL'),
    });
    const evilZipPath = path.join(tmp, 'evil-dotdot.zip');
    const evilOut = path.join(tmp, 'out-evil-dotdot');
    fs.writeFileSync(evilZipPath, evilZipBuf);

    await assert.rejects(
      () => installer.extractFfmpegBinariesFromZip(evilZipPath, evilOut, { platform: 'win32' }),
      (err) => err.code === 'ZIP_PATH_TRAVERSAL',
    );
    assert.deepEqual(fs.readdirSync(evilOut), []);

    // 3) Windows 盘符绝对路径注入也必须直接拒绝
    assert.throws(
      () => installer.validateZipEntryName('C:\\Windows\\System32\\evil.exe', evilOut),
      (err) => err.code === 'ZIP_PATH_TRAVERSAL',
    );
    assert.throws(
      () => installer.validateZipEntryName('/usr/local/bin/evil', evilOut),
      (err) => err.code === 'ZIP_PATH_TRAVERSAL',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('端到端安装闭环与首启门禁自动转绿：隔离无系统 FFmpeg -> 下载校验解压自检 -> 即时转绿且不改系统 PATH', async () => {
  const tmp = makeTmp('zaowu-ffmpeg-e2e-');
  const userDataDir = path.join(tmp, 'userData');
  const ffmpegPayload = Buffer.from('STUB_VALID_FFMPEG_BINARY_V9');
  const ffprobePayload = Buffer.from('STUB_VALID_FFPROBE_BINARY_V9');
  const zipBuf = await buildTestZip({
    'ffmpeg-9.1-essentials_build/bin/ffmpeg.exe': ffmpegPayload,
    'ffmpeg-9.1-essentials_build/bin/ffprobe.exe': ffprobePayload,
    'ffmpeg-9.1-essentials_build/LICENSE': 'GPLv3',
  });
  const zipHash = sha256Of(zipBuf);

  const srv = await startLocalHttpServer((req, res) => {
    if (req.url === '/ffmpeg.zip.sha256') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`${zipHash}\n`);
      return;
    }
    if (req.url === '/ffmpeg.zip') {
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': String(zipBuf.length),
      });
      res.end(zipBuf);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  const oldIgnore = process.env.ZAOWU_FFMPEG_IGNORE_SYSTEM;
  const oldUserData = process.env.ZAOWU_USER_DATA_DIR;
  const oldPathEnv = process.env.PATH;
  process.env.ZAOWU_FFMPEG_IGNORE_SYSTEM = '1';
  process.env.ZAOWU_USER_DATA_DIR = userDataDir;
  finder.clearFfmpegDetectCache();

  try {
    // 1) 安装前在隔离环境下应为红灯
    const beforeDetect = finder.detectFfmpeg('');
    assert.equal(beforeDetect.ok, false);
    const beforeGate = assessFirstRunReadiness({ ffmpegOk: beforeDetect.ok, llmConfigured: true, ttsConfigured: false });
    assert.equal(beforeGate.canRunReal, false);
    assert.deepEqual(beforeGate.blockingMissing, ['ffmpeg']);

    // 2) 执行一键下载校验安装
    const phases = [];
    let installedCallbackPayload = null;
    const mgr = installer.createFfmpegInstaller({
      userDataDir,
      platform: 'win32',
      allowHttpForTest: true,
      sources: [
        {
          id: 'test-official',
          provider: 'Gyan.dev (Test)',
          archiveName: 'ffmpeg.zip',
          homepage: srv.baseUrl,
          archiveUrl: `${srv.baseUrl}/ffmpeg.zip`,
          sha256Url: `${srv.baseUrl}/ffmpeg.zip.sha256`,
          sha256FileName: 'ffmpeg.zip',
          minBytes: 64,
          maxBytes: 10 * 1024 * 1024,
          allowedHosts: ['127.0.0.1'],
        },
      ],
      checkBinary: (binPath, opts) => {
        assert.ok(opts && Number(opts.timeoutMs) >= 30000, '安装自检必须为官方大型静态包预留至少 30 秒冷启动超时');
        if (fs.existsSync(binPath) && fs.readFileSync(binPath).equals(ffmpegPayload)) {
          return { ok: true, path: binPath, version: 'ffmpeg version 9.1-test-static' };
        }
        return null;
      },
      onProgress: (st) => phases.push(st.phase),
      onInstalled: (info) => { installedCallbackPayload = info; },
    });

    const res = await mgr.startInstall();
    assert.equal(res.ok, true, res.error || '');
    assert.equal(res.sha256, zipHash);
    assert.equal(res.version, 'ffmpeg version 9.1-test-static');
    assert.ok(installedCallbackPayload && installedCallbackPayload.ffmpegPath);

    // 3) 仅提取了 ffmpeg.exe 与 ffprobe.exe 到应用隔离私有目录，且临时目录 0 残留
    const privateBin = path.join(userDataDir, 'bin');
    assert.deepEqual(fs.readdirSync(privateBin).sort(), ['ffmpeg.exe', 'ffprobe.exe']);
    const tmpRoot = path.join(userDataDir, 'tools', 'ffmpeg-tmp');
    assert.deepEqual(fs.existsSync(tmpRoot) ? fs.readdirSync(tmpRoot) : [], []);

    // 4) 关键阶段完整覆盖
    for (const p of ['fetching_checksum', 'downloading', 'verifying', 'extracting', 'testing', 'ready']) {
      assert.ok(phases.includes(p), `缺少阶段 ${p}，实际阶段：${phases.join(', ')}`);
    }

    // 5) 门禁自动由红转绿，且不污染系统 PATH
    const afterGate = assessFirstRunReadiness({ ffmpegOk: Boolean(res.ok && res.ffmpegPath), llmConfigured: true, ttsConfigured: false });
    assert.equal(afterGate.canRunReal, true);
    assert.deepEqual(afterGate.blockingMissing, []);
    assert.equal(process.env.PATH, oldPathEnv, '安装器不得擅自改写进程外系统 PATH');
  } finally {
    await srv.close();
    if (oldIgnore === undefined) delete process.env.ZAOWU_FFMPEG_IGNORE_SYSTEM;
    else process.env.ZAOWU_FFMPEG_IGNORE_SYSTEM = oldIgnore;
    if (oldUserData === undefined) delete process.env.ZAOWU_USER_DATA_DIR;
    else process.env.ZAOWU_USER_DATA_DIR = oldUserData;
    finder.clearFfmpegDetectCache();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('SHA-256 校验失败必须拒绝安装并清理临时文件，私有目录保持洁净', async () => {
  const tmp = makeTmp('zaowu-ffmpeg-badsha-');
  const userDataDir = path.join(tmp, 'userData');
  const zipBuf = await buildTestZip({ 'bin/ffmpeg.exe': Buffer.from('BYTES_A') });
  const wrongHash = '0'.repeat(64);

  const srv = await startLocalHttpServer((req, res) => {
    if (req.url === '/sha256') {
      res.writeHead(200);
      res.end(wrongHash);
      return;
    }
    if (req.url === '/pkg.zip') {
      res.writeHead(200, { 'Content-Length': String(zipBuf.length) });
      res.end(zipBuf);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const mgr = installer.createFfmpegInstaller({
      userDataDir,
      platform: 'win32',
      allowHttpForTest: true,
      sources: [{
        id: 'bad-sha-src',
        provider: 'Test',
        archiveName: 'pkg.zip',
        homepage: srv.baseUrl,
        archiveUrl: `${srv.baseUrl}/pkg.zip`,
        sha256Url: `${srv.baseUrl}/sha256`,
        minBytes: 10,
        maxBytes: 1024 * 1024,
        allowedHosts: ['127.0.0.1'],
      }],
    });
    const res = await mgr.startInstall();
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, 'SHA256_MISMATCH');
    assert.equal(fs.existsSync(path.join(userDataDir, 'bin', 'ffmpeg.exe')), false);
    const tmpRoot = path.join(userDataDir, 'tools', 'ffmpeg-tmp');
    assert.deepEqual(fs.existsSync(tmpRoot) ? fs.readdirSync(tmpRoot) : [], []);
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('下载中途取消：立即中止下载、返回 cancelled 并清空临时 .part 文件', async () => {
  const tmp = makeTmp('zaowu-ffmpeg-cancel-');
  const userDataDir = path.join(tmp, 'userData');
  const totalBytes = 256 * 1024;
  let chunkTimer = null;

  const srv = await startLocalHttpServer((req, res) => {
    if (req.url === '/sha256') {
      res.writeHead(200);
      res.end('a'.repeat(64));
      return;
    }
    if (req.url === '/slow.zip') {
      res.writeHead(200, { 'Content-Length': String(totalBytes) });
      let sent = 0;
      const chunk = Buffer.alloc(16 * 1024, 0x41);
      chunkTimer = setInterval(() => {
        if (res.writableEnded || res.destroyed) {
          clearInterval(chunkTimer);
          return;
        }
        res.write(chunk);
        sent += chunk.length;
        if (sent >= totalBytes) {
          clearInterval(chunkTimer);
          res.end();
        }
      }, 40);
      req.on('close', () => clearInterval(chunkTimer));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    let cancelTriggered = false;
    const mgr = installer.createFfmpegInstaller({
      userDataDir,
      platform: 'win32',
      allowHttpForTest: true,
      sources: [{
        id: 'slow-src',
        provider: 'SlowTest',
        archiveName: 'slow.zip',
        homepage: srv.baseUrl,
        archiveUrl: `${srv.baseUrl}/slow.zip`,
        sha256Url: `${srv.baseUrl}/sha256`,
        minBytes: 1024,
        maxBytes: 10 * 1024 * 1024,
        allowedHosts: ['127.0.0.1'],
      }],
      onProgress: (st) => {
        if (!cancelTriggered && st.phase === 'downloading' && st.downloadedBytes > 0) {
          cancelTriggered = true;
          mgr.cancelInstall();
        }
      },
    });
    const res = await mgr.startInstall();
    assert.equal(res.ok, false);
    assert.equal(res.cancelled, true);
    assert.equal(mgr.getStatus().phase, 'cancelled');
    assert.equal(fs.existsSync(path.join(userDataDir, 'bin', 'ffmpeg.exe')), false);
    const tmpRoot = path.join(userDataDir, 'tools', 'ffmpeg-tmp');
    assert.deepEqual(fs.existsSync(tmpRoot) ? fs.readdirSync(tmpRoot) : [], []);
  } finally {
    if (chunkTimer) clearInterval(chunkTimer);
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('主源网络故障自动回退官方备源，重定向至不可信域名被拦截，自检失败不污染私有目录', async () => {
  const tmp = makeTmp('zaowu-ffmpeg-fallback-');
  const userDataDir = path.join(tmp, 'userData');
  const ffmpegPayload = Buffer.from('FALLBACK_OK_FFMPEG');
  const zipBuf = await buildTestZip({ 'bin/ffmpeg.exe': ffmpegPayload });
  const zipHash = sha256Of(zipBuf);

  const srv = await startLocalHttpServer((req, res) => {
    if (req.url === '/primary.sha256') {
      res.writeHead(503);
      res.end('service unavailable');
      return;
    }
    if (req.url === '/backup.sha256') {
      res.writeHead(200);
      res.end(`${zipHash}  backup.zip\n`);
      return;
    }
    if (req.url === '/backup.zip') {
      res.writeHead(200, { 'Content-Length': String(zipBuf.length) });
      res.end(zipBuf);
      return;
    }
    if (req.url === '/bad-redirect') {
      res.writeHead(302, { Location: 'https://evil.example.com/ffmpeg.zip' });
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    // 1) 主源 503 自动回退备源成功
    const mgrFallback = installer.createFfmpegInstaller({
      userDataDir,
      platform: 'win32',
      allowHttpForTest: true,
      sources: [
        {
          id: 'primary',
          provider: 'Primary',
          archiveName: 'primary.zip',
          homepage: srv.baseUrl,
          archiveUrl: `${srv.baseUrl}/primary.zip`,
          sha256Url: `${srv.baseUrl}/primary.sha256`,
          minBytes: 10,
          maxBytes: 1024 * 1024,
          allowedHosts: ['127.0.0.1'],
        },
        {
          id: 'backup',
          provider: 'Backup',
          archiveName: 'backup.zip',
          homepage: srv.baseUrl,
          archiveUrl: `${srv.baseUrl}/backup.zip`,
          sha256Url: `${srv.baseUrl}/backup.sha256`,
          sha256FileName: 'backup.zip',
          minBytes: 10,
          maxBytes: 1024 * 1024,
          allowedHosts: ['127.0.0.1'],
        },
      ],
      checkBinary: (binPath) => ({ ok: true, path: binPath, version: 'ffmpeg version backup-ok' }),
    });
    const res1 = await mgrFallback.startInstall();
    assert.equal(res1.ok, true);
    assert.equal(res1.source.id, 'backup');

    // 2) 重定向到非白名单域名直接拦截
    const mgrRedirect = installer.createFfmpegInstaller({
      userDataDir: path.join(tmp, 'userData-redir'),
      platform: 'win32',
      allowHttpForTest: true,
      sources: [{
        id: 'redir',
        provider: 'Redir',
        archiveName: 'backup.zip',
        homepage: srv.baseUrl,
        archiveUrl: `${srv.baseUrl}/bad-redirect`,
        sha256Url: `${srv.baseUrl}/backup.sha256`,
        sha256FileName: 'backup.zip',
        minBytes: 10,
        maxBytes: 1024 * 1024,
        allowedHosts: ['127.0.0.1'],
      }],
    });
    const res2 = await mgrRedirect.startInstall();
    assert.equal(res2.ok, false);
    assert.equal(res2.errorCode, 'UNTRUSTED_URL');

    // 3) ffmpeg -version 自检失败时先自动重试一次，仍失败则绝不写入私有目录
    const udVerifyFail = path.join(tmp, 'userData-verify-fail');
    let verifyFailCalls = 0;
    const mgrVerifyFail = installer.createFfmpegInstaller({
      userDataDir: udVerifyFail,
      platform: 'win32',
      allowHttpForTest: true,
      sources: [{
        id: 'backup-badbin',
        provider: 'Backup',
        archiveName: 'backup.zip',
        homepage: srv.baseUrl,
        archiveUrl: `${srv.baseUrl}/backup.zip`,
        sha256Url: `${srv.baseUrl}/backup.sha256`,
        sha256FileName: 'backup.zip',
        minBytes: 10,
        maxBytes: 1024 * 1024,
        allowedHosts: ['127.0.0.1'],
      }],
      checkBinary: () => { verifyFailCalls += 1; return null; },
    });
    const res3 = await mgrVerifyFail.startInstall();
    assert.equal(res3.ok, false);
    assert.equal(res3.errorCode, 'BINARY_VERIFY_FAILED');
    assert.ok(verifyFailCalls >= 2, `自检失败应自动重试一次后再中止，实际调用 ${verifyFailCalls} 次`);
    assert.equal(fs.existsSync(path.join(udVerifyFail, 'bin', 'ffmpeg.exe')), false);
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('首启向导、模型中心、通用设置与双语词典全部完成接线且无硬编码中文', () => {
  const wizardSrc = fs.readFileSync(path.join(ROOT, 'src/components/FirstRunWizard.jsx'), 'utf8');
  const modelHubSrc = fs.readFileSync(path.join(ROOT, 'src/components/settings/ModelHubPage.jsx'), 'utf8');
  const generalSrc = fs.readFileSync(path.join(ROOT, 'src/components/settings/GeneralPage.jsx'), 'utf8');
  const cardSrc = fs.readFileSync(path.join(ROOT, 'src/components/FfmpegSetupCard.jsx'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron/preload.cjs'), 'utf8');
  const ipcCfgSrc = fs.readFileSync(path.join(ROOT, 'electron/ipc/config.cjs'), 'utf8');

  assert.match(wizardSrc, /FfmpegSetupCard/);
  assert.match(modelHubSrc, /FfmpegSetupCard/);
  assert.match(generalSrc, /FfmpegSetupCard/);
  assert.match(preloadSrc, /installFfmpeg:/);
  assert.match(preloadSrc, /cancelFfmpegInstall:/);
  assert.match(preloadSrc, /redetectFfmpeg:/);
  assert.match(preloadSrc, /onFfmpegInstallProgress:/);
  assert.match(ipcCfgSrc, /config:installFfmpeg/);
  assert.match(ipcCfgSrc, /config:cancelFfmpegInstall/);
  assert.match(ipcCfgSrc, /config:redetectFfmpeg/);

  // FfmpegSetupCard 内不应残留硬编码中文可见文案
  assert.doesNotMatch(cardSrc, /[\u4e00-\u9fff]/, 'FfmpegSetupCard.jsx 不得包含硬编码中文，所有文案必须走 i18n');

  // 所有 ffmpegSetup.* 词条中英对齐
  const keys = Object.keys(MESSAGES['zh-CN']).filter((k) => k.startsWith('ffmpegSetup.'));
  assert.ok(keys.length >= 20, 'ffmpegSetup 词条数量不足');
  for (const k of keys) {
    assert.equal(typeof MESSAGES['en-US'][k], 'string', `缺少英文词条 ${k}`);
    assert.doesNotMatch(MESSAGES['en-US'][k], /[\u4e00-\u9fff]/, `英文词条 ${k} 不得含中文`);
  }
});
