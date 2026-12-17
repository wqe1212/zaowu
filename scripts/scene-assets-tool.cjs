'use strict';
/**
 * 造物场景素材与动态模板自检工具（Electron）：
 *   npx electron scripts/scene-assets-tool.cjs --mode=assets           生成 6 张专属封面 + 2 个预览场景 × 6 镜专属示意帧
 *   npx electron scripts/scene-assets-tool.cjs --mode=dynamic-check --out=<dir>  用 4 个动态场景的默认/改词输入各渲染 6 镜并校验字幕净空
 *   npx electron scripts/scene-assets-tool.cjs --mode=all
 */
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const scenes = require('../shared/onboarding-scenes.cjs');
const tpl = require('../shared/scene-frame-templates.cjs');
const renderer = require('../electron/services/scene-frame-renderer.cjs');

function arg(name, def = '') {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
}

const ROOT = path.resolve(__dirname, '..');
const SRC_SCENES = path.join(ROOT, 'src', 'assets', 'scenes');
const ELECTRON_SCENES = path.join(ROOT, 'electron', 'assets', 'scenes');

const DYNAMIC_CASES = [
  {
    key: 'ecommerce-default', sceneId: 'ecommerce',
    inputs: scenes.defaultSceneInputs('ecommerce'),
  },
  {
    key: 'ecommerce-custom', sceneId: 'ecommerce',
    inputs: { brand: '青禾', title: '晨露修护精华', spec: '350毫升', lines: [] },
  },
  {
    key: 'knowledge-default', sceneId: 'knowledge',
    inputs: scenes.defaultSceneInputs('knowledge'),
  },
  {
    key: 'knowledge-custom', sceneId: 'knowledge',
    inputs: { brand: '晚风笔记', title: '毛利率与加价率', sourceText: '毛利率和加价率有什么区别？进价80元，售价100元，毛利率20%，加价率25%。', lines: [] },
  },
  {
    key: 'drama-default', sceneId: 'drama',
    inputs: scenes.defaultSceneInputs('drama'),
  },
  {
    key: 'drama-custom', sceneId: 'drama',
    inputs: {
      brand: '晨雾车站', title: '第七次重逢',
      roles: { a: '林晚', b: '周屿' },
      speakers: ['a', 'b', 'b', 'a', 'a', 'b'],
      lines: [
        '三年了，你还是习惯坐最后一班车？',
        '那我现在告诉你，我每天都在这一站下车。',
        '不是习惯，是怕有人在站台等太久。',
        '你手里的那杯咖啡，还是加两块糖吗？',
        '早就不加了，只是今天想给自己一点甜。',
        '{title}，今晚八点更新，{brand}不见不散。',
      ],
    },
  },
  {
    key: 'training-default', sceneId: 'training',
    inputs: scenes.defaultSceneInputs('training'),
  },
  {
    key: 'training-custom', sceneId: 'training',
    inputs: {
      brand: '澄明设备', title: '退货处理流程',
      lines: [
        '欢迎学习澄明设备退货处理流程，本课演示标准四步处理规范。',
        '第一步，核对订单编号与签收时间，确认商品外包装完好。',
        '第二步，按图示复检配件清单，确认指示灯由红转绿后再登记。',
        '第三步，连接诊断工具，记录设备编号与故障代码。',
        '第四步，上传工单并请复核人签字，全程留痕可追溯。',
        '本课内容仅作示范，请结合所在单位售后规范执行。',
      ],
    },
  },
];

async function runAssets() {
  fs.mkdirSync(SRC_SCENES, { recursive: true });
  fs.mkdirSync(ELECTRON_SCENES, { recursive: true });
  const jobs = [];
  for (const scene of scenes.ONBOARDING_SCENES) {
    jobs.push({
      html: tpl.buildCoverHtml(scene.id),
      outPath: path.join(SRC_SCENES, `${scene.coverKey}.jpg`),
      width: 1280, height: 720, format: 'jpeg', quality: 86, verifySafe: false,
      debugName: `cover-${scene.id}`, meta: { kind: 'cover', sceneId: scene.id },
    });
  }
  for (const sceneId of ['article', 'stage3d']) {
    for (let i = 0; i < 6; i += 1) {
      const html = tpl.buildPreviewFrameHtml(sceneId, i);
      const no = String(i + 1).padStart(2, '0');
      jobs.push({
        html, outPath: path.join(ELECTRON_SCENES, `${sceneId}-shot-${no}.jpg`),
        width: 1920, height: 1080, format: 'jpeg', quality: 88, verifySafe: true,
        debugName: `${sceneId}-shot-${no}`, meta: { kind: 'preview-frame', sceneId, shotNo: i + 1 },
      });
      jobs.push({
        html, outPath: path.join(SRC_SCENES, `${sceneId}-${no}.jpg`),
        width: 960, height: 540, format: 'jpeg', quality: 82, verifySafe: false,
        debugName: `${sceneId}-thumb-${no}`, meta: { kind: 'preview-thumb', sceneId, shotNo: i + 1 },
      });
    }
  }
  const res = await renderer.renderHtmlJobs(jobs);
  const covers = res.results.filter((r) => r.meta?.kind === 'cover');
  const frames = res.results.filter((r) => r.meta?.kind === 'preview-frame');
  const report = {
    generatedAt: new Date().toISOString(),
    covers: covers.map((r) => ({ sceneId: r.meta.sceneId, path: r.outPath, width: r.width, height: r.height, bytes: r.bytes, sha256: r.sha256 })),
    previewFrames: frames.map((r) => ({
      sceneId: r.meta.sceneId, shotNo: r.meta.shotNo, path: r.outPath, width: r.width, height: r.height, bytes: r.bytes, sha256: r.sha256,
      maxFgBottom: r.maxFgBottom, footer: r.footer,
    })),
    summary: {
      covers: covers.length,
      previewFrames: frames.length,
      maxFgBottomPx: Math.max(...frames.map((r) => r.maxFgBottom)),
      minFooterTopPx: Math.min(...frames.map((r) => r.footer.top)),
      maxFooterBottomPx: Math.max(...frames.map((r) => r.footer.bottom)),
    },
  };
  fs.writeFileSync(path.join(ELECTRON_SCENES, 'scene-assets-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log('[scene-assets] covers/frames done in', res.elapsedMs, 'ms summary=', JSON.stringify(report.summary));
}

async function runDynamicCheck(outDir) {
  if (!outDir) throw new Error('dynamic-check 需要 --out=<目录>');
  fs.mkdirSync(outDir, { recursive: true });
  const jobs = [];
  for (const c of DYNAMIC_CASES) {
    for (let i = 0; i < 6; i += 1) {
      jobs.push({
        html: tpl.buildSceneFrameHtml(c.sceneId, c.inputs, i),
        outPath: path.join(outDir, `${c.key}-shot-${String(i + 1).padStart(2, '0')}.png`),
        width: 1920, height: 1080, format: 'png', verifySafe: true,
        debugName: `${c.key}-shot-${i + 1}`, meta: { caseKey: c.key, sceneId: c.sceneId, shotNo: i + 1 },
      });
    }
  }
  const res = await renderer.renderHtmlJobs(jobs);
  const rows = res.results.map((r) => ({
    caseKey: r.meta.caseKey, sceneId: r.meta.sceneId, shotNo: r.meta.shotNo, path: r.outPath,
    bytes: r.bytes, sha256: r.sha256, htmlSha256: r.htmlSha256,
    maxFgBottom: r.maxFgBottom, footer: r.footer,
    foreground: r.foreground || null, foregroundAttempts: r.foregroundAttempts || 1,
    items: (r.items || []).map((it) => ({ role: it.role, cls: it.cls, top: it.top, bottom: it.bottom })),
  }));
  const fgLuma = rows.map((r) => (r.foreground && typeof r.foreground.lumaStd === 'number' ? r.foreground.lumaStd : null)).filter((v) => v !== null);
  const fgBuckets = rows.map((r) => (r.foreground && typeof r.foreground.colorBuckets === 'number' ? r.foreground.colorBuckets : null)).filter((v) => v !== null);
  const summary = {
    frames: rows.length,
    maxFgBottomPx: Math.max(...rows.map((r) => r.maxFgBottom)),
    minFooterTopPx: Math.min(...rows.map((r) => r.footer.top)),
    maxFooterBottomPx: Math.max(...rows.map((r) => r.footer.bottom)),
    allForegroundOk: rows.every((r) => r.foreground && r.foreground.ok === true),
    minForegroundLumaStd: fgLuma.length ? Math.min(...fgLuma) : null,
    minForegroundColorBuckets: fgBuckets.length ? Math.min(...fgBuckets) : null,
    maxForegroundAttempts: Math.max(...rows.map((r) => r.foregroundAttempts || 1)),
  };
  fs.writeFileSync(path.join(outDir, 'dynamic-template-check.json'), JSON.stringify({ generatedAt: new Date().toISOString(), elapsedMs: res.elapsedMs, summary, frames: rows }, null, 2) + '\n', 'utf8');
  console.log('[dynamic-check] done in', res.elapsedMs, 'ms summary=', JSON.stringify(summary));
  for (const r of rows) {
    if (r.maxFgBottom > 745) console.log('  high-bottom', r.caseKey, 'shot', r.shotNo, 'max', r.maxFgBottom, 'items', r.items.map((i) => `${i.role}:${i.bottom}`).join(', '));
  }
}

async function main() {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('force-device-scale-factor', '1');
  app.on('window-all-closed', () => {});
  await app.whenReady();
  const mode = arg('mode', 'all');
  try {
    if (mode === 'assets' || mode === 'all') await runAssets();
    if (mode === 'dynamic-check' || mode === 'all') {
      const out = arg('out', '') || path.join(require('os').tmpdir(), 'zaowu-dynamic-check');
      await runDynamicCheck(out);
    }
    app.quit();
  } catch (err) {
    console.error('[scene-assets] FAILED:', err && err.stack ? err.stack : err);
    app.exit(1);
  }
}

main();
