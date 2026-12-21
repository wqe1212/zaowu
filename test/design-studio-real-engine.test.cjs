'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('jszip');

const {
  createDesignStudioService,
  evaluateDesignArtifact,
  applyAutoFixes,
  deriveSafeTitle,
  extractUrlsFromText,
} = require('../electron/services/design-studio-service.cjs');
const { buildHyperframesRuntimeScript } = require('../electron/services/hyperframes-adapter.cjs');

const SAMPLE_REAL_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>星河智造旗舰官网</title>
  <style>
    :root {
      --zw-ds-bg: #F6F6F4;
      --zw-ds-surface: #FFFFFF;
      --zw-ds-text: #18181B;
      --zw-ds-text-muted: #52525B;
      --zw-ds-primary: #2C6E69;
      --zw-ds-accent: #D9774F;
      --zw-ds-on-primary: #FFFFFF;
      --zw-ds-border: #DCDCD8;
      --zw-ds-fs-base: 15px;
      --zw-ds-r-md: 10px;
      --zw-ds-r-lg: 16px;
      --zw-ds-density: 1;
      --zw-ds-section-gap: 40px;
      --zw-ds-duration-base: 260ms;
      --zw-ds-motion-scale: 1;
    }
    body { margin: 0; background: var(--zw-ds-bg); color: var(--zw-ds-text); font-size: var(--zw-ds-fs-base); line-height: 1.6; }
    .hero { display: flex; flex-direction: column; gap: 16px; padding: 48px; background: var(--zw-ds-surface); border-radius: var(--zw-ds-r-lg); box-shadow: 0 8px 24px rgba(0,0,0,0.06); }
    .cta { background: var(--zw-ds-primary); color: var(--zw-ds-on-primary); border-radius: var(--zw-ds-r-md); transition: opacity 200ms ease; }
    @media (max-width: 760px) { .hero { padding: 20px; } }
    /* __ZW_SURGICAL_PATCHES__ */
  </style>
</head>
<body>
  <main>
    <section class="hero">
      <h1 data-zw-id="hero-title">星河智造旗舰发布会官网</h1>
      <p data-zw-id="hero-sub">专为新一代智能硬件打造的极简品牌官网，支持参数对比与在线预约。</p>
      <button id="plain-btn" type="button" class="cta" aria-label="立即预约">立即预约体验</button>
      <button data-zw-id="hero-cta" type="button" aria-label="查看规格">查看完整规格</button>
    </section>
    <section>
      <h2 data-zw-id="sec-1">核心光学与声学突破</h2>
      <p data-zw-id="sec-1-desc">自研纳米微晶镜片搭配空间音频阵列，提供影院级沉浸体验。</p>
      <h2 data-zw-id="sec-2">工业级续航架构</h2>
      <p data-zw-id="sec-2-desc">全天候 48 小时续航与 15 分钟极速快充。</p>
    </section>
  </main>
  <script>
    document.querySelector('[data-zw-id="hero-cta"]').addEventListener('click', function () {});
  </script>
</body>
</html>`;

test('DS-REAL-01：无 LLM 与 LLM 失败均诚实报错，严禁静默降级套假模板', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-ds-real-01-'));
  try {
    const svcNoLlm = createDesignStudioService({
      baseDir: tmpDir,
      getLlmConfig: () => null,
    });
    const res1 = await svcNoLlm.createArtifact({
      brief: '帮我参考 https://www.apple.com/cn/ 做一个官网',
      templateId: 'landing',
    });
    assert.equal(res1.ok, false);
    assert.equal(res1.errorCode, 'LLM_NOT_CONFIGURED');

    const svcFailLlm = createDesignStudioService({
      baseDir: tmpDir,
      getLlmConfig: () => ({ providerId: 'claude', providerType: 'acp', baseUrl: 'acp://claude', model: 'claude-sonnet-4-5', apiKey: '' }),
      llmClient: {
        async callChatCompletion() {
          throw new Error('upstream 503 overloaded');
        },
      },
    });
    const res2 = await svcFailLlm.createArtifact({
      brief: '设计一个极简旗舰产品官网',
      templateId: 'landing',
    });
    assert.equal(res2.ok, false);
    assert.equal(res2.errorCode, 'LLM_GENERATION_FAILED');
    assert.match(res2.error, /503/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DS-REAL-02：ACP 轨道真实驱动 + URL 抓取上下文注入 + 标题不被英文句点劈断', async () => {
  assert.deepEqual(extractUrlsFromText('帮我参考 https://www.apple.com/cn/ 做一个官网'), ['https://www.apple.com/cn/']);
  const safeTitle = deriveSafeTitle('', '帮我参考 https://www.apple.com/cn/ 做一个旗舰官网', '品牌落地页');
  assert.doesNotMatch(safeTitle, /https?:\/\//i);
  assert.doesNotMatch(safeTitle, /www/i);
  assert.match(safeTitle, /旗舰官网/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-ds-real-02-'));
  try {
    let capturedUserPrompt = '';
    const svc = createDesignStudioService({
      baseDir: tmpDir,
      getLlmConfig: () => ({ providerId: 'gemini', providerType: 'acp', baseUrl: 'acp://gemini', model: 'gemini-3-pro', apiKey: '' }),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        async text() {
          return '<html><head><title>Apple 中国官网</title><meta name="description" content="探索创新硬件与极简工业美学"></head><body><h1>iPhone 旗舰系列</h1><h2>钛金属设计</h2></body></html>';
        },
      }),
      llmClient: {
        async callChatCompletion({ userPrompt }) {
          capturedUserPrompt = userPrompt;
          return { content: SAMPLE_REAL_HTML, modelUsed: 'gemini-3-pro' };
        },
      },
    });

    const res = await svc.createArtifact({
      brief: '帮我参考 https://www.apple.com/cn/ 做一个星河智造旗舰官网',
      templateId: 'landing',
    });
    assert.equal(res.ok, true, res.error);
    assert.equal(res.usedLlm, true);
    assert.match(capturedUserPrompt, /Apple 中国官网/);
    assert.match(capturedUserPrompt, /iPhone 旗舰系列/);
    assert.doesNotMatch(res.artifact.title, /https?:\/\/|www/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DS-REAL-03：真实 5 维审计器零保底注水 + applyAutoFixes 真实落地所有修复项', () => {
  const emptyEv = evaluateDesignArtifact({ html: '', tokens: {}, designMd: '' });
  assert.ok(emptyEv.totalScore <= 4, `空 HTML 应 <= 4/50，实际=${emptyEv.totalScore}`);
  assert.equal(emptyEv.score, emptyEv.totalScore);

  const realEv = evaluateDesignArtifact({
    html: SAMPLE_REAL_HTML,
    tokens: { colors: { bg: '#F6F6F4', surface: '#FFFFFF', text: '#18181B', primary: '#2C6E69', accent: '#D9774F' } },
    designMd: 'zaowu-tokens',
    brief: '星河智造旗舰发布会官网 光学 续航',
  });
  assert.ok(realEv.totalScore >= 38, `高质量真实 HTML（无私有类）应获得高分，实际=${realEv.totalScore}`);

  // 测试 applyAutoFixes：亮主色智能选深色字 + tokenize-colors + ensure-heading-meta
  const brokenHtml = '<html><head><style>:root{--zw-ds-primary:#FACC15;--zw-ds-on-primary:#FFFFFF;}</style></head><body><div style="color:#FACC15"><h2>标题</h2><button>提交</button></div></body></html>';
  const fixed = applyAutoFixes(brokenHtml, { colors: { primary: '#FACC15', onPrimary: '#FFFFFF', bg: '#FFFFFF', text: '#18181B' } });
  assert.equal(fixed.tokens.colors.onPrimary, '#18181B', '亮黄色主色反色文字应智能选深色 #18181B 而非白字');
  assert.match(fixed.html, /var\(--zw-ds-primary\)/, '正文内联主色应被收敛为 CSS 变量');
  assert.match(fixed.html, /<meta[^>]+viewport/i, '应补齐 meta viewport');
  assert.match(fixed.html, /<h1/i, '应将 h2 升级为 h1');
  assert.match(fixed.html, /aria-label="提交"/, '应补齐按钮 aria-label');
});

test('DS-REAL-04：修复 Patch stylePatch、无 data-zw-id 写盘、Tweaks 全量持久化、Brand Kit 同步与 Pins 持久化', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-ds-real-04-'));
  try {
    const svc = createDesignStudioService({ baseDir: tmpDir });
    const c1 = await svc.createArtifact({ title: '官网稿 A', templateId: 'landing', templateHtml: SAMPLE_REAL_HTML });
    const c2 = await svc.createArtifact({ title: '官网稿 B', templateId: 'landing', templateHtml: SAMPLE_REAL_HTML });
    assert.equal(c1.ok, true);
    assert.equal(c2.ok, true);

    // 1. patchElement：带自然语言样式 + 无 data-zw-id 元素 #plain-btn 文本写盘
    const pRes = await svc.patchElement({
      artifactId: c1.artifact.id,
      selector: '#plain-btn',
      instruction: '加粗并改成「马上预订」',
      offlineOnly: true,
    });
    assert.equal(pRes.ok, true);
    assert.ok(pRes.patch.stylePatch && pRes.patch.stylePatch.fontWeight === '700', 'patchElement 必须返回标准化 stylePatch');
    assert.match(pRes.artifact.html, /马上预订/, '无 data-zw-id 的 #id 元素改字必须落盘');

    // 2. applyTweaks：全量变量 + copy 落盘并在 getArtifact 回显
    const tRes = await svc.applyTweaks({
      artifactId: c1.artifact.id,
      vars: { '--zw-ds-bg': '#101218', '--zw-ds-r-md': '14px', '--zw-ds-motion-scale': '1.5' },
      copy: { 'hero-title': '星河智造 2027 旗舰发布' },
      surfaceMode: 'dark',
    });
    assert.equal(tRes.ok, true);
    assert.equal(tRes.artifact.tweaks.currentVars['--zw-ds-bg'], '#101218');
    assert.equal(tRes.artifact.tweaks.currentVars['--zw-ds-motion-scale'], '1.5');
    assert.equal(tRes.artifact.tweaks.copy['hero-title'], '星河智造 2027 旗舰发布');
    assert.match(tRes.artifact.html, /星河智造 2027 旗舰发布/);

    // 3. Brand Kit：refreshArtifact 不再倒退覆盖用户编辑色，syncBrandKitToAllArtifacts 同步全项目产物
    const syncRes = await svc.syncBrandKitToAllArtifacts({
      tokens: { colors: { primary: '#1D4ED8', accent: '#E11D48' } },
    });
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.updatedCount, 2);
    const reloaded2 = await svc.getArtifact({ artifactId: c2.artifact.id });
    assert.equal(reloaded2.artifact.tokens.colors.primary, '#1D4ED8');
    assert.match(reloaded2.artifact.html, /#1D4ED8/i);

    // 4. savePins 持久化并在 getArtifact 回显
    const pinRes = await svc.savePins({
      artifactId: c1.artifact.id,
      pins: [{ id: 'p1', dataZwId: 'hero-title', comment: '字号再大一档', xPct: 30, yPct: 20 }],
    });
    assert.equal(pinRes.ok, true);
    const reloaded1 = await svc.getArtifact({ artifactId: c1.artifact.id });
    assert.equal(reloaded1.artifact.pins.length, 1);
    assert.equal(reloaded1.artifact.pins[0].comment, '字号再大一档');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DS-REAL-05：导出反造假（PNG/MP4 缺渲染器诚实报错；有真渲染器真导出；SVG/PPTX/React/Vue 映射真实页面）与 HyperFrames 60fps', async () => {
  const rtScript = buildHyperframesRuntimeScript({ durationSec: 3 });
  assert.match(rtScript, /var fps = 60;/);
  assert.match(rtScript, /tfParts\.join\(' '\)/, 'HyperFrames transform 必须合并 x/y/scale/rotate 不互相覆盖');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-ds-real-05-'));
  try {
    // 1. 未注入真渲染器时：PNG / MP4 诚实返回 ok: false，绝不冒充成功
    const svcNoRenderer = createDesignStudioService({ baseDir: tmpDir });
    const created = await svcNoRenderer.createArtifact({
      title: '星河官网',
      templateId: 'landing',
      templateHtml: SAMPLE_REAL_HTML,
    });
    assert.equal(created.ok, true);

    const pngFail = await svcNoRenderer.exportHandoff({ artifactId: created.artifact.id, format: 'png' });
    assert.equal(pngFail.ok, false);
    assert.equal(pngFail.errorCode, 'RENDERER_UNAVAILABLE');

    const mp4Fail = await svcNoRenderer.exportHandoff({ artifactId: created.artifact.id, format: 'mp4' });
    assert.equal(mp4Fail.ok, false);
    assert.equal(mp4Fail.errorCode, 'MP4_ENCODER_UNAVAILABLE');
    assert.ok(mp4Fail.manifestPath && fs.existsSync(mp4Fail.manifestPath));

    // 2. SVG / PPTX / React / Vue 反映当前真实 HTML 内容
    const svgRes = await svcNoRenderer.exportHandoff({ artifactId: created.artifact.id, format: 'svg' });
    assert.equal(svgRes.ok, true);
    const svgText = fs.readFileSync(svgRes.outputPath, 'utf8');
    assert.match(svgText, /<foreignObject/i);
    assert.match(svgText, /星河智造旗舰发布会官网/);

    const pptxRes = await svcNoRenderer.exportHandoff({ artifactId: created.artifact.id, format: 'pptx' });
    assert.equal(pptxRes.ok, true);
    const pptxZip = await JSZip.loadAsync(fs.readFileSync(pptxRes.outputPath));
    const slide1Xml = await pptxZip.file('ppt/slides/slide1.xml').async('string');
    assert.match(slide1Xml, /星河智造旗舰发布会官网/);
    assert.doesNotMatch(slide1Xml, /上海 · 西岸艺术中心/);

    const reactRes = await svcNoRenderer.exportHandoff({ artifactId: created.artifact.id, format: 'react-tailwind' });
    assert.equal(reactRes.ok, true);
    const reactZip = await JSZip.loadAsync(fs.readFileSync(reactRes.outputPath));
    const jsxFile = Object.keys(reactZip.files).find((k) => k.endsWith('.jsx'));
    const jsxText = await reactZip.file(jsxFile).async('string');
    assert.match(jsxText, /核心光学与声学突破/);
    assert.match(jsxText, /立即预约体验/);

    // 3. 注入真实离屏 PNG 捕获器时正常输出真 PNG
    const validPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const svcRealPng = createDesignStudioService({
      baseDir: tmpDir,
      capturePngBuffer: async () => validPng,
    });
    const pngOk = await svcRealPng.exportHandoff({ artifactId: created.artifact.id, format: 'png' });
    assert.equal(pngOk.ok, true);
    assert.equal(pngOk.size, validPng.length);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
