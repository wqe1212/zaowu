'use strict';
/**
 * U202 产物目录统一管理、U205 本地媒体白名单、M4 八套模板完整性与 M6 after-pack 瘦身单测。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const outputPaths = require('../electron/services/output-paths.cjs');
const { afterPack } = require('../scripts/after-pack.cjs');
const schema = require('../shared/sop-schema.cjs');
const { topoSortNodes } = require('../shared/template-engine.cjs');

const ROOT = path.resolve(__dirname, '..');
const makeTmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `zaowu-${prefix}-`));

test('U202 getOutputBaseDir：配置目录可写时采用，指向文件或不可写/UNC 时回退默认', () => {
  const dir = makeTmp('outbase');
  try {
    const defaultDir = path.join(dir, 'default-outputs');
    const customDir = path.join(dir, 'custom-outputs');
    const notADir = path.join(dir, 'plain-file.txt');
    fs.writeFileSync(notADir, 'not a dir', 'utf8');

    // 不存在但父目录可写：可自动创建并采用
    const picked1 = outputPaths.getOutputBaseDir({
      config: { outputBaseDir: customDir },
      defaultBaseDir: defaultDir,
    });
    assert.equal(picked1, path.resolve(customDir));
    assert.equal(fs.existsSync(customDir), true);

    // 指向已存在的普通文件：必须回退默认
    const pickedFile = outputPaths.getOutputBaseDir({
      config: { outputBaseDir: notADir },
      defaultBaseDir: defaultDir,
    });
    assert.equal(pickedFile, path.resolve(defaultDir));

    // UNC 网络路径：必须回退默认
    const pickedUnc = outputPaths.getOutputBaseDir({
      config: { outputBaseDir: '\\\\evil-server\\share\\outputs' },
      defaultBaseDir: defaultDir,
    });
    assert.equal(pickedUnc, path.resolve(defaultDir));

    // accessSync 报错（模拟无写权限）：回退默认
    const realAccess = fs.accessSync;
    fs.accessSync = () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); };
    try {
      const pickedReadOnly = outputPaths.getOutputBaseDir({
        config: { outputBaseDir: customDir },
        defaultBaseDir: defaultDir,
      });
      assert.equal(pickedReadOnly, path.resolve(defaultDir));
    } finally {
      fs.accessSync = realAccess;
    }

    // 持久化读写 storage prefs
    outputPaths.saveStoragePrefs(dir, {
      outputBaseDir: customDir,
      legacyOutputBaseDirs: [defaultDir],
    });
    const loaded = outputPaths.loadStoragePrefs(dir);
    assert.equal(loaded.outputBaseDir, customDir);
    assert.deepEqual(loaded.legacyOutputBaseDirs, [defaultDir]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('U202 resolveOutputDir：严格按 <baseDir>/session-<safeSessionId>/<safeRunId> 生成并防路径穿越', () => {
  const baseDir = makeTmp('resolve');
  try {
    const normal = outputPaths.resolveOutputDir({
      baseDir,
      sessionId: 'sess_abc_123',
      runId: 'run_xyz_01',
    });
    assert.equal(normal, path.join(path.resolve(baseDir), 'session-sess_abc_123', 'run_xyz_01'));

    const noSession = outputPaths.resolveOutputDir({
      baseDir,
      sessionId: '',
      runId: 'member-captures',
    });
    assert.equal(noSession, path.join(path.resolve(baseDir), 'session-none', 'member-captures'));

    const traversal = outputPaths.resolveOutputDir({
      baseDir,
      sessionId: '../../Windows/System32',
      runId: '../../../escape/run',
    });
    assert.equal(outputPaths.isPathInsideRoot(baseDir, traversal), true, '穿越注入必须被限制在 baseDir 内部');
    const rel = path.relative(path.resolve(baseDir), traversal);
    assert.equal(rel.startsWith('..'), false);
    assert.equal(path.isAbsolute(rel), false);
    assert.equal(rel.split(path.sep)[0].startsWith('session-'), true);
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

test('U205 createMediaAllowlist：允许目录内放行，目录外、同前缀越界、.. 穿越与 UNC 网络路径全部拦截', () => {
  const base = makeTmp('allowlist');
  try {
    const allowedDir = path.join(base, 'outputs');
    const siblingDir = path.join(base, 'outputs2');
    const secretDir = path.join(base, 'secret');
    const pickedDir = path.join(base, 'user-picked');
    fs.mkdirSync(allowedDir, { recursive: true });
    fs.mkdirSync(siblingDir, { recursive: true });
    fs.mkdirSync(secretDir, { recursive: true });
    fs.mkdirSync(pickedDir, { recursive: true });

    const okImg = path.join(allowedDir, 'frame1.png');
    const siblingImg = path.join(siblingDir, 'leak.png');
    const secretImg = path.join(secretDir, 'private.png');
    const pickedImg = path.join(pickedDir, 'ref.jpg');
    fs.writeFileSync(okImg, 'png');
    fs.writeFileSync(siblingImg, 'png');
    fs.writeFileSync(secretImg, 'png');
    fs.writeFileSync(pickedImg, 'jpg');

    const allowlist = outputPaths.createMediaAllowlist([allowedDir]);
    assert.ok(allowlist.getRoots().length >= 1);

    // 白名单内放行
    assert.equal(allowlist.isAllowedMediaPath(okImg), true);
    // 目录外与同前缀目录拒绝
    assert.equal(allowlist.isAllowedMediaPath(siblingImg), false, '同前缀目录 outputs2 不得绕过白名单');
    assert.equal(allowlist.isAllowedMediaPath(secretImg), false, '未登记目录必须拒绝');
    // .. 越界拒绝
    assert.equal(allowlist.isAllowedMediaPath(path.join(allowedDir, '..', 'secret', 'private.png')), false);
    // UNC 网络路径拒绝
    assert.equal(allowlist.isAllowedMediaPath('\\\\192.168.1.9\\share\\a.png'), false);
    assert.equal(allowlist.isAllowedMediaPath('//192.168.1.9/share/a.png'), false);

    // 动态传入文件路径登记其父目录后放行
    allowlist.allowMediaRoot(pickedImg);
    assert.equal(allowlist.isAllowedMediaPath(pickedImg), true);
    // UNC 不能被登记进白名单
    assert.equal(allowlist.allowMediaRoot('\\\\attacker\\share\\a.png'), '');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('M6 after-pack 瘦身：保留中英 locales、gzip 压缩 LICENSES.chromium.html 并删原文件、移除 WebGPU 着色器 DLL', async () => {
  const appOutDir = makeTmp('afterpack');
  try {
    const localesDir = path.join(appOutDir, 'locales');
    fs.mkdirSync(localesDir, { recursive: true });
    for (const f of ['zh-CN.pak', 'en-US.pak', 'fr.pak', 'ja.pak', 'de.pak']) {
      fs.writeFileSync(path.join(localesDir, f), `locale-${f}`, 'utf8');
    }
    const licenseContent = '<html><body>Chromium Open Source Licenses Demo Content '.repeat(200) + '</body></html>';
    fs.writeFileSync(path.join(appOutDir, 'LICENSES.chromium.html'), licenseContent, 'utf8');
    fs.writeFileSync(path.join(appOutDir, 'dxcompiler.dll'), 'mock-dxcompiler', 'utf8');
    fs.writeFileSync(path.join(appOutDir, 'dxil.dll'), 'mock-dxil', 'utf8');
    fs.writeFileSync(path.join(appOutDir, 'libGLESv2.dll'), 'keep-webgl', 'utf8');

    const summary = await afterPack({ appOutDir, electronPlatformName: 'win32' });
    assert.equal(summary.removedLocales, 3);
    assert.equal(summary.compressedLicense, true);
    assert.deepEqual(summary.removedShaderDlls.sort(), ['dxcompiler.dll', 'dxil.dll']);

    assert.deepEqual(fs.readdirSync(localesDir).sort(), ['en-US.pak', 'zh-CN.pak']);
    assert.equal(fs.existsSync(path.join(appOutDir, 'LICENSES.chromium.html')), false);
    assert.equal(fs.existsSync(path.join(appOutDir, 'LICENSES.chromium.html.gz')), true);
    const unzipped = zlib.gunzipSync(fs.readFileSync(path.join(appOutDir, 'LICENSES.chromium.html.gz'))).toString('utf8');
    assert.equal(unzipped, licenseContent, '压缩后的许可证解压内容必须与原文完全一致');

    assert.equal(fs.existsSync(path.join(appOutDir, 'dxcompiler.dll')), false);
    assert.equal(fs.existsSync(path.join(appOutDir, 'dxil.dll')), false);
    assert.equal(fs.existsSync(path.join(appOutDir, 'libGLESv2.dll')), true, 'WebGL 核心库必须保留');
  } finally {
    fs.rmSync(appOutDir, { recursive: true, force: true });
  }
});

test('M4 T01-T04：全部 11 套 workflows/*.sop.json 合法、拓扑无环、上游字段引用 100% 闭环、含审核打回且无 Emoji/品类硬编码', () => {
  const wfDir = path.join(ROOT, 'workflows');
  const files = fs.readdirSync(wfDir).filter((f) => f.endsWith('.sop.json')).sort();
  assert.equal(files.length, 11, `应恰好包含 11 套内置模板，当前为 ${files.length} 套：${files.join(', ')}`);

  const expectedFiles = [
    'brand-design-video-sync.sop.json',
    'brand-story-launch.sop.json',
    'campaign-review.sop.json',
    'direct-assets-to-film.sop.json',
    'ecommerce-ad-variants.sop.json',
    'ecommerce-data-script.sop.json',
    'emotion-short-30s.sop.json',
    'enterprise-data-video-loop.sop.json',
    'product-launch-ad-loop.sop.json',
    'short-drama-industrial.sop.json',
    'short-drama-pilot.sop.json',
  ];
  assert.deepEqual(files, expectedFiles);

  const emojiRe = /[\u2600-\u27BF\u2B00-\u2BFF\u{1F000}-\u{1FAFF}]/gu;

  for (const file of files) {
    const raw = fs.readFileSync(path.join(wfDir, file), 'utf8');
    assert.equal(raw.match(emojiRe), null, `${file} 含禁止 Emoji`);

    const parsed = schema.parseSopJson(raw);
    assert.equal(parsed.ok, true, `${file} 校验失败：${parsed.errors.join('；')}`);
    const sop = parsed.sop;

    const sorted = topoSortNodes(sop.nodes, sop.edges);
    assert.equal(sorted.ok, true, `${file} 拓扑排序失败：${sorted.error}`);

    const orderIndex = new Map(sorted.orderedNodes.map((n, idx) => [n.id, idx]));
    const inputKeys = new Set((sop.inputs || []).map((i) => i.key));
    const outputMap = new Map();
    for (const node of sop.nodes) {
      outputMap.set(node.id, new Set((node.outputSchema || []).map((f) => f.key)));
    }

    // 检查所有 inputMapping 引用的 inputs.key 和 upstreamNode.field 均声明且来自上游
    for (const node of sop.nodes) {
      const curOrder = orderIndex.get(node.id);
      for (const item of node.inputMapping || []) {
        const matches = [...String(item.source || '').matchAll(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g)];
        for (const m of matches) {
          const expr = m[1];
          const parts = expr.split('.');
          if (parts[0] === 'inputs') {
            assert.ok(inputKeys.has(parts[1]), `${file} 节点 ${node.id} 引用了未声明的表单输入 inputs.${parts[1]}`);
          } else {
            const upId = parts[0];
            assert.ok(outputMap.has(upId), `${file} 节点 ${node.id} 引用了不存在的上游节点 ${upId}`);
            assert.ok(orderIndex.get(upId) < curOrder, `${file} 节点 ${node.id} 引用了非上游节点 ${upId}`);
            if (parts[1]) {
              assert.ok(
                outputMap.get(upId).has(parts[1]),
                `${file} 节点 ${node.id} 引用了 ${upId}.${parts[1]}，但上游 outputSchema 未声明该字段`,
              );
            }
          }
        }
      }
    }

    // T01：每套模板必须具备审核卡点与合法的上游打回连线
    const reviewNodes = sop.nodes.filter((n) => n.requiresReview || n.kind === 'review');
    assert.ok(reviewNodes.length >= 1, `${file} 缺少审核卡点`);
    const rejectEdges = (sop.edges || []).filter((e) => e.edgeType === 'reject');
    assert.ok(rejectEdges.length >= 1, `${file} 缺少打回连线`);
    for (const re of rejectEdges) {
      assert.ok(orderIndex.get(re.target) < orderIndex.get(re.source), `${file} 打回连线 ${re.id} 目标不在上游`);
    }
  }

  // T02 专项核查：short-drama-industrial 10 环节含 video 节点
  const drama = JSON.parse(fs.readFileSync(path.join(wfDir, 'short-drama-industrial.sop.json'), 'utf8'));
  assert.equal(drama.nodes.length, 10, 'short-drama-industrial 应升级为 10 个工业环节');
  assert.ok(drama.nodes.some((n) => n.kind === 'video' && n.slot === 'video'), 'short-drama-industrial 必须包含逐镜视频节点');

  // T03 专项核查：ecommerce-data-script 无破壁机/噪音硬编码；ecommerce-ad-variants 含 5 种钩子与 9:16 默认画幅
  const ecomDataRaw = fs.readFileSync(path.join(wfDir, 'ecommerce-data-script.sop.json'), 'utf8');
  assert.doesNotMatch(ecomDataRaw, /破壁机|噪音对比静音/, 'ecommerce-data-script 应已清理品类硬编码');

  const adVar = JSON.parse(fs.readFileSync(path.join(wfDir, 'ecommerce-ad-variants.sop.json'), 'utf8'));
  const hookInput = adVar.inputs.find((i) => i.key === 'hookType');
  assert.deepEqual(hookInput.options, ['痛点提问', '反差对比', '数据冲击', '场景代入', '直接演示']);
  const ratioInput = adVar.inputs.find((i) => i.key === 'ratio');
  assert.match(String(ratioInput.defaultValue), /9:16/);
  const hookNode = adVar.nodes.find((n) => n.id === 'n2_hook');
  for (const h of hookInput.options) {
    assert.ok(hookNode.systemPrompt.includes(h), `ecommerce-ad-variants 开场钩子提示词缺少「${h}」说明`);
  }

  // T04 专项核查：campaign-review 为纯文字报告不出片
  const reviewSop = JSON.parse(fs.readFileSync(path.join(wfDir, 'campaign-review.sop.json'), 'utf8'));
  assert.equal(reviewSop.nodes.some((n) => ['image', 'video', 'tts', 'compose'].includes(n.kind)), false, '投放复盘模板应为纯文字报告不出片');
});
