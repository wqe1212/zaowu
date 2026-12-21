'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const fileExport = require('../electron/services/file-export.cjs');
const outputPaths = require('../electron/services/output-paths.cjs');
const i18n = require('../shared/i18n.cjs');
const tr = (lang, key, vars = null) => (typeof i18n.translate === 'function' ? i18n.translate(lang, key, vars) : (typeof i18n.t === 'function' ? i18n.t(lang, key, vars) : i18n.createTranslator(lang)(key, vars)));

test('DL-01: 文件名清洗与扩展名拼装应过滤非法字符、保留名且不重复拼扩展名', () => {
  assert.equal(fileExport.sanitizeDownloadFilename('A · 经典白底正装: 2K / 版?'), 'A · 经典白底正装- 2K - 版');
  assert.equal(fileExport.sanitizeDownloadFilename('CON', 'fallback-img'), 'fallback-img');
  assert.equal(fileExport.sanitizeDownloadFilename('   ...   ', 'fallback-img'), 'fallback-img');
  assert.equal(fileExport.buildSuggestedFilename('证件照定稿', '.png'), '证件照定稿.png');
  assert.equal(fileExport.buildSuggestedFilename('证件照定稿.PNG', '.png'), '证件照定稿.PNG');

  const zhFilters = fileExport.buildSaveFilters('.png', false);
  assert.equal(zhFilters[0].name, '图片文件');
  assert.equal(zhFilters[0].extensions[0], 'png');
  const enFilters = fileExport.buildSaveFilters('.mp4', true);
  assert.equal(enFilters[0].name, 'Video Files');
  assert.equal(enFilters[0].extensions[0], 'mp4');
});

test('DL-02: 图片/视频/音频实体文件另存为应校验白名单并精准拷贝到目标路径', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-dl-test-'));
  const allowedDir = path.join(tmpRoot, 'outputs');
  const downloadsDir = path.join(tmpRoot, 'downloads');
  const outDir = path.join(tmpRoot, 'user-dest');
  fs.mkdirSync(allowedDir, { recursive: true });
  fs.mkdirSync(downloadsDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03]);
  const srcImg = path.join(allowedDir, 'gen-portrait.png');
  fs.writeFileSync(srcImg, pngBytes);

  const allowlist = outputPaths.createMediaAllowlist([allowedDir]);
  let capturedOpts = null;
  const mockApp = { getPath: (k) => (k === 'downloads' ? downloadsDir : tmpRoot) };
  const destImg = path.join(outDir, '我的证件照.png');
  const mockDialog = {
    showSaveDialog: async (_win, opts) => {
      capturedOpts = opts;
      return { canceled: false, filePath: destImg };
    },
  };

  try {
    const res = await fileExport.exportLocalOrTextFile({
      payload: {
        filePath: srcImg,
        suggestedName: 'A · 经典白底正装',
        language: 'zh-CN',
      },
      dialog: mockDialog,
      app: mockApp,
      getMainWindow: () => null,
      mediaAllowlist: allowlist,
      syncBaseMediaRoots: () => {},
    });

    assert.equal(res.ok, true);
    assert.equal(res.canceled, false);
    assert.equal(res.filePath, destImg);
    assert.equal(res.fileName, '我的证件照.png');
    assert.equal(res.sizeBytes, pngBytes.length);
    assert.equal(capturedOpts.defaultPath, path.join(downloadsDir, 'A · 经典白底正装.png'));
    assert.deepEqual(fs.readFileSync(destImg), pngBytes);

    // 源与目标为同一文件时应安全跳过不破坏原文件
    const sameRes = await fileExport.exportLocalOrTextFile({
      payload: { filePath: srcImg, suggestedName: 'gen-portrait' },
      dialog: { showSaveDialog: async () => ({ canceled: false, filePath: srcImg }) },
      app: mockApp,
      getMainWindow: () => null,
      mediaAllowlist: allowlist,
    });
    assert.equal(sameRes.ok, true);
    assert.equal(sameRes.unchanged, true);
    assert.deepEqual(fs.readFileSync(srcImg), pngBytes);

    // 用户取消另存为对话框
    const cancelRes = await fileExport.exportLocalOrTextFile({
      payload: { filePath: srcImg },
      dialog: { showSaveDialog: async () => ({ canceled: true, filePath: '' }) },
      app: mockApp,
      getMainWindow: () => null,
      mediaAllowlist: allowlist,
    });
    assert.equal(cancelRes.ok, false);
    assert.equal(cancelRes.canceled, true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('DL-03: 安全边界必须拦截 UNC 路径、白名单外路径与可执行文件', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-dl-sec-'));
  const allowedDir = path.join(tmpRoot, 'allowed');
  const outsideDir = path.join(tmpRoot, 'outside');
  fs.mkdirSync(allowedDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const outsideFile = path.join(outsideDir, 'secret.png');
  const exeInAllowed = path.join(allowedDir, 'evil.exe');
  fs.writeFileSync(outsideFile, 'outside');
  fs.writeFileSync(exeInAllowed, 'MZ');

  const allowlist = outputPaths.createMediaAllowlist([allowedDir]);
  let dialogCalled = false;
  const mockDialog = {
    showSaveDialog: async () => {
      dialogCalled = true;
      return { canceled: true };
    },
  };
  const mockApp = { getPath: () => tmpRoot };

  try {
    const uncRes = await fileExport.exportLocalOrTextFile({
      payload: { filePath: '\\\\192.168.1.9\\share\\a.png' },
      dialog: mockDialog,
      app: mockApp,
      mediaAllowlist: allowlist,
    });
    assert.equal(uncRes.ok, false);
    assert.match(uncRes.error, /网络共享/);

    const outsideRes = await fileExport.exportLocalOrTextFile({
      payload: { filePath: outsideFile },
      dialog: mockDialog,
      app: mockApp,
      mediaAllowlist: allowlist,
    });
    assert.equal(outsideRes.ok, false);
    assert.match(outsideRes.error, /仅允许下载/);

    const exeRes = await fileExport.exportLocalOrTextFile({
      payload: { filePath: exeInAllowed },
      dialog: mockDialog,
      app: mockApp,
      mediaAllowlist: allowlist,
    });
    assert.equal(exeRes.ok, false);
    assert.match(exeRes.error, /可执行文件/);

    assert.equal(dialogCalled, false, '安全校验失败时绝不应弹出系统保存框');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('DL-04: 纯文本/便签卡片应支持导出 UTF-8 Markdown 文件', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-dl-txt-'));
  const destMd = path.join(tmpRoot, '脚本大纲.md');
  try {
    const res = await fileExport.exportLocalOrTextFile({
      payload: {
        content: '# 证件照提示词\n\n白底正装，柔和棚拍光。',
        suggestedName: '证件照通用提示词',
        defaultExt: '.md',
      },
      dialog: { showSaveDialog: async () => ({ canceled: false, filePath: destMd }) },
      app: { getPath: () => tmpRoot },
    });
    assert.equal(res.ok, true);
    assert.equal(res.fileName, '脚本大纲.md');
    const saved = fs.readFileSync(destMd, 'utf8');
    assert.equal(saved.startsWith('\uFEFF'), false, '导出的文本应为 UTF-8 无 BOM');
    assert.match(saved, /白底正装/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('DL-05: 无限画布右键菜单、工具栏、全屏预览与 IPC 桥接均已完整接线并支持中英双语', () => {
  const root = path.resolve(__dirname, '..');
  const preloadSrc = fs.readFileSync(path.join(root, 'electron/preload.cjs'), 'utf8');
  const configIpcSrc = fs.readFileSync(path.join(root, 'electron/ipc/config.cjs'), 'utf8');
  const menusSrc = fs.readFileSync(path.join(root, 'src/components/infinite/AssetsAndBoardsDrawer.jsx'), 'utf8');
  const toolbarSrc = fs.readFileSync(path.join(root, 'src/components/infinite/PromptToolbar.jsx'), 'utf8');
  const canvasSrc = fs.readFileSync(path.join(root, 'src/components/InfiniteCanvasView.jsx'), 'utf8');

  assert.match(preloadSrc, /saveFileAs:\s*\(payload\)\s*=>\s*ipcRenderer\.invoke\('app:saveFileAs'/);
  assert.match(configIpcSrc, /ipcMain\.handle\('app:saveFileAs'/);
  assert.match(menusSrc, /data-action="download-node"|dataAction:\s*'download-node'/);
  assert.match(menusSrc, /data-action="reveal-node"|dataAction:\s*'reveal-node'/);
  assert.match(menusSrc, /data-action="fullscreen-node"|dataAction:\s*'fullscreen-node'/);
  assert.match(toolbarSrc, /data-action="toolbar-download"/);
  assert.match(canvasSrc, /handleDownloadNode/);
  assert.match(canvasSrc, /zw-inf-toast/);
  assert.match(canvasSrc, /dl\.dataUrl/, 'data URI 应走主进程安全落盘通道');
  assert.match(canvasSrc, /dl\.remoteUrl/, '远程媒体应走受控主进程下载通道');

  assert.equal(tr('zh-CN', 'infinite.menu.downloadFile'), '下载到本地');
  assert.equal(tr('en-US', 'infinite.menu.downloadFile'), 'Download File');
  assert.equal(tr('zh-CN', 'infinite.menu.showInFolder'), '打开所在文件夹');
  assert.equal(tr('en-US', 'infinite.menu.showInFolder'), 'Show in Folder');
});

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_BYTES = Buffer.from(PNG_BASE64, 'base64');

test('DL-06: data: URI 图片应解码并原子落盘，返回真实大小与 SHA-256', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-dl-data-'));
  const dest = path.join(tmpRoot, '内嵌生成图.png');
  let dialogCount = 0;
  try {
    const res = await fileExport.exportLocalOrTextFile({
      payload: {
        dataUrl: `data:image/png;base64,${PNG_BASE64}`,
        suggestedName: '内嵌生成图',
        language: 'zh-CN',
      },
      dialog: {
        showSaveDialog: async () => {
          dialogCount += 1;
          return { canceled: false, filePath: dest };
        },
      },
      app: { getPath: () => tmpRoot },
    });
    assert.equal(res.ok, true);
    assert.equal(res.canceled, false);
    assert.equal(res.fileName, '内嵌生成图.png');
    assert.equal(res.sizeBytes, PNG_BYTES.length);
    assert.match(res.sha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(fs.readFileSync(dest), PNG_BYTES);
    assert.equal(dialogCount, 1);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('DL-07: data: URI 声明的图片类型与真实魔数不符、非法 MIME 或超大内容必须拒绝且不弹保存框', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-dl-data-sec-'));
  let dialogCount = 0;
  const mockDialog = {
    showSaveDialog: async () => {
      dialogCount += 1;
      return { canceled: false, filePath: path.join(tmpRoot, 'x.png') };
    },
  };
  try {
    const jpegHead = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]).toString('base64');
    const mismatch = await fileExport.exportLocalOrTextFile({
      payload: { dataUrl: `data:image/png;base64,${jpegHead}` },
      dialog: mockDialog,
      app: { getPath: () => tmpRoot },
    });
    assert.equal(mismatch.ok, false);
    assert.match(mismatch.error, /文件类型不符/);

    const html = await fileExport.exportLocalOrTextFile({
      payload: { dataUrl: 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==' },
      dialog: mockDialog,
      app: { getPath: () => tmpRoot },
    });
    assert.equal(html.ok, false);
    assert.match(html.error, /不支持的内嵌媒体类型/);

    const broken = await fileExport.exportLocalOrTextFile({
      payload: { dataUrl: 'data:image/png;base64,%%%not-base64%%%' },
      dialog: mockDialog,
      app: { getPath: () => tmpRoot },
    });
    assert.equal(broken.ok, false);

    assert.equal(dialogCount, 0, '安全校验失败时绝不应弹出系统保存框');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('DL-08: 受控 http/https 拉取应支持重定向、类型嗅探与原子落盘，并拦截非法协议与非 2xx', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-dl-http-'));
  const server = http.createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/img.png' });
      res.end();
      return;
    }
    if (req.url === '/img.png') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': PNG_BYTES.length });
      res.end(PNG_BYTES);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const dest = path.join(tmpRoot, '远程生成图.png');
  try {
    const res = await fileExport.exportLocalOrTextFile({
      payload: {
        remoteUrl: `http://127.0.0.1:${port}/redirect`,
        suggestedName: '远程生成图',
        language: 'zh-CN',
      },
      dialog: { showSaveDialog: async () => ({ canceled: false, filePath: dest }) },
      app: { getPath: () => tmpRoot },
    });
    assert.equal(res.ok, true);
    assert.equal(res.fileName, '远程生成图.png');
    assert.deepEqual(fs.readFileSync(dest), PNG_BYTES);
    assert.match(res.sha256, /^[a-f0-9]{64}$/);

    let dialogCount = 0;
    const mockDialog = {
      showSaveDialog: async () => {
        dialogCount += 1;
        return { canceled: false, filePath: path.join(tmpRoot, 'x.png') };
      },
    };

    const ftp = await fileExport.exportLocalOrTextFile({
      payload: { remoteUrl: 'ftp://example.com/a.png' },
      dialog: mockDialog,
      app: { getPath: () => tmpRoot },
    });
    assert.equal(ftp.ok, false);
    assert.match(ftp.error, /仅支持 http\/https/);

    const credentials = await fileExport.exportLocalOrTextFile({
      payload: { remoteUrl: `http://user:pass@127.0.0.1:${port}/img.png` },
      dialog: mockDialog,
      app: { getPath: () => tmpRoot },
    });
    assert.equal(credentials.ok, false);
    assert.match(credentials.error, /账号密码/);

    const missing = await fileExport.exportLocalOrTextFile({
      payload: { remoteUrl: `http://127.0.0.1:${port}/missing` },
      dialog: mockDialog,
      app: { getPath: () => tmpRoot },
    });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /HTTP 404/);
    assert.equal(dialogCount, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('DL-09: 目标扩展名必须过滤脚本与伪装扩展，缺省时自动补齐正确扩展', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-dl-dest-'));
  const src = path.join(tmpRoot, 'src.png');
  fs.writeFileSync(src, PNG_BYTES);
  const allowlist = outputPaths.createMediaAllowlist([tmpRoot]);
  const app = { getPath: () => tmpRoot };
  try {
    for (const bad of ['bad.exe', 'bad.cmd', 'bad.js']) {
      const res = await fileExport.exportLocalOrTextFile({
        payload: { filePath: src },
        dialog: { showSaveDialog: async () => ({ canceled: false, filePath: path.join(tmpRoot, bad) }) },
        app,
        mediaAllowlist: allowlist,
      });
      assert.equal(res.ok, false);
      assert.match(res.error, /可执行文件或脚本/);
      assert.equal(fs.existsSync(path.join(tmpRoot, bad)), false);
    }

    const noExt = path.join(tmpRoot, 'photo');
    const res = await fileExport.exportLocalOrTextFile({
      payload: { filePath: src },
      dialog: { showSaveDialog: async () => ({ canceled: false, filePath: noExt }) },
      app,
      mediaAllowlist: allowlist,
    });
    assert.equal(res.ok, true);
    assert.equal(res.filePath, `${noExt}.png`);
    assert.deepEqual(fs.readFileSync(`${noExt}.png`), PNG_BYTES);

    const textExe = await fileExport.exportLocalOrTextFile({
      payload: { content: 'hello' },
      dialog: { showSaveDialog: async () => ({ canceled: false, filePath: path.join(tmpRoot, 'note.exe') }) },
      app,
    });
    assert.equal(textExe.ok, false);
    assert.equal(fs.existsSync(path.join(tmpRoot, 'note.exe')), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('DL-10: 中英词典键集合完全对齐且下载相关文案无漏翻', () => {
  const zhKeys = Object.keys(i18n.MESSAGES['zh-CN']).sort();
  const enKeys = Object.keys(i18n.MESSAGES['en-US']).sort();
  assert.deepEqual(zhKeys, enKeys, '中英词典键集合必须完全一致');
  assert.equal(tr('zh-CN', 'infinite.download.saved', { name: '图.png' }), '已保存到「图.png」');
  assert.equal(tr('en-US', 'infinite.download.saved', { name: 'image.png' }), 'Saved to "image.png"');
  assert.equal(tr('zh-CN', 'infinite.menu.exportText'), '导出文本到本地');
  assert.equal(tr('en-US', 'infinite.menu.exportText'), 'Export Text');
  assert.equal(tr('zh-CN', 'settings.lang.translateEnHint'), '仅当界面语言为简体中文时，英文思考过程才会自动翻译为中文。');
  assert.equal(tr('en-US', 'settings.lang.translateEnHint'), 'Thinking translation is available when the UI language is Simplified Chinese.');
});

test('DL-11: ZAOWU_DOWNLOAD_DIR 可覆盖默认另存为目录，便于便携版与受控环境指定落盘位置', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-dl-override-'));
  const overrideDir = path.join(tmpRoot, 'custom downloads');
  const previous = process.env.ZAOWU_DOWNLOAD_DIR;
  try {
    process.env.ZAOWU_DOWNLOAD_DIR = overrideDir;
    const resolved = fileExport.getDefaultDownloadsDir({ getPath: () => path.join(tmpRoot, 'system-downloads') });
    assert.equal(resolved, overrideDir);
    assert.equal(fs.existsSync(overrideDir), true);
  } finally {
    if (previous === undefined) delete process.env.ZAOWU_DOWNLOAD_DIR;
    else process.env.ZAOWU_DOWNLOAD_DIR = previous;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
