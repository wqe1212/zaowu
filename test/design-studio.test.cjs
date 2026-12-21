'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('jszip');

const {
  TOKEN_SCHEMA,
  normalizeTokens,
  validateTokenContrast,
  serializeDesignMarkdown,
  parseDesignMarkdown,
} = require('../shared/design-token-contract.cjs');
const { extractTokens } = require('../shared/design-token-evidence.cjs');
const {
  createDesignStudioService,
  TEMPLATE_CATALOG,
} = require('../electron/services/design-studio-service.cjs');
const { registerDesignIpc } = require('../electron/ipc/design.cjs');

const ROOT = path.resolve(__dirname, '..');
const PRESETS_PATH = path.join(ROOT, 'shared/design-systems/presets.json');

test('Design Studio：6 套内置预设完整性与 DESIGN.md 往返序列化一致', () => {
  const raw = JSON.parse(fs.readFileSync(PRESETS_PATH, 'utf8'));
  assert.ok(Array.isArray(raw.presets), 'presets.json 必须包含 presets 数组');
  assert.ok(raw.presets.length >= 6, `至少内置 6 套设计系统预设，实际=${raw.presets.length}`);
  assert.ok(TOKEN_SCHEMA.colors && TOKEN_SCHEMA.typography && TOKEN_SCHEMA.videoSpec);

  for (const preset of raw.presets) {
    assert.ok(preset.id && preset.name, '预设必须包含 id 与 name');
    const normalized = normalizeTokens(preset.tokens);
    const md = serializeDesignMarkdown({ name: preset.name, id: preset.id, tokens: normalized });
    assert.match(md, /# /);
    const parsed = parseDesignMarkdown(md);
    assert.equal(parsed.tokens.colors.primary, normalized.colors.primary, `${preset.id} primary 往返应一致`);
    assert.equal(parsed.tokens.colors.bg, normalized.colors.bg, `${preset.id} bg 往返应一致`);
    assert.equal(parsed.tokens.colors.text, normalized.colors.text, `${preset.id} text 往返应一致`);
    const contrast = validateTokenContrast(normalized);
    assert.equal(typeof contrast.score, 'number');
  }
});

test('Design Studio：16 套内置预设完整性（唯一 id、关键 Token、色值合法、对比度达标、listSystems 全量可见）', async () => {
  const raw = JSON.parse(fs.readFileSync(PRESETS_PATH, 'utf8'));
  assert.equal(raw.presets.length, 16, `内置预设必须恰好 16 套，实际=${raw.presets.length}`);
  const ids = raw.presets.map((p) => p.id);
  assert.equal(new Set(ids).size, 16, '预设 id 不得重复');
  const names = raw.presets.map((p) => p.name);
  assert.equal(new Set(names).size, 16, '预设名称不得重复');
  const hexRe = /^#[0-9a-fA-F]{6}$/;
  for (const preset of raw.presets) {
    assert.ok(preset.id && preset.name, `预设缺少 id/name: ${JSON.stringify(preset.id)}`);
    const t = normalizeTokens(preset.tokens);
    for (const key of ['bg', 'surface', 'text', 'textMuted', 'primary', 'accent', 'border']) {
      assert.match(t.colors[key], hexRe, `${preset.id}.colors.${key} 不是合法 6 位色值: ${t.colors[key]}`);
    }
    assert.ok(t.typography && t.typography.fontSans, `${preset.id} 缺少字体栈`);
    const c = validateTokenContrast(t);
    assert.equal(typeof c.score, 'number');
    assert.ok(c.score > 0, `${preset.id} 对比度评分应大于 0`);
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-ds-16-'));
  try {
    const svc = createDesignStudioService({ baseDir: tmpDir });
    const res = await svc.listSystems();
    assert.equal(res.ok, true);
    const builtin = res.systems.filter((s) => s.builtin);
    assert.equal(builtin.length, 16);
    for (const s of builtin) {
      assert.ok(Array.isArray(s.swatches) && s.swatches.length >= 3, `${s.id} 色板预览不足`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Design Studio：网上常见格式 DESIGN.md（Markdown 表格 + CSS 变量 + 列表键值）粘贴解析并导入生效', async () => {
  const pasted = [
    '# Acme Fintech Design System',
    '',
    '## Colors',
    '| Token | Value | Usage |',
    '| --- | --- | --- |',
    '| Primary | #2563EB | 主按钮 |',
    '| Background | #F8FAFC | 页面背景 |',
    '| Surface | #FFFFFF | 卡片 |',
    '',
    '## CSS Variables',
    '```css',
    ':root {',
    '  --color-accent: #F97316;',
    '  --color-border: #E2E8F0;',
    '  --font-sans: Inter, "PingFang SC", sans-serif;',
    '  --radius-md: 10px;',
    '}',
    '```',
    '',
    '## Foundations',
    '- Text: #0F172A',
    '- **Text Muted**: `#64748B`',
    '- Base size: 16px',
    '',
  ].join('\n');

  const parsed = parseDesignMarkdown(pasted);
  assert.equal(parsed.tokens.colors.primary.toUpperCase(), '#2563EB', '表格 Primary');
  assert.equal(parsed.tokens.colors.bg.toUpperCase(), '#F8FAFC', '表格 Background');
  assert.equal(parsed.tokens.colors.surface.toUpperCase(), '#FFFFFF', '表格 Surface');
  assert.equal(parsed.tokens.colors.accent.toUpperCase(), '#F97316', 'CSS 变量 accent');
  assert.equal(parsed.tokens.colors.border.toUpperCase(), '#E2E8F0', 'CSS 变量 border');
  assert.equal(parsed.tokens.colors.text.toUpperCase(), '#0F172A', '列表 Text');
  assert.equal(parsed.tokens.colors.textMuted.toUpperCase(), '#64748B', '粗体键值 Text Muted');
  assert.match(parsed.tokens.typography.fontSans, /Inter/, 'CSS 变量字体栈');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-ds-import-'));
  try {
    const svc = createDesignStudioService({ baseDir: tmpDir });
    const imp = await svc.importDesignMarkdown({ markdown: pasted, name: 'Acme 粘贴导入' });
    assert.equal(imp.ok, true, imp.error);
    assert.equal(imp.system.tokens.colors.primary.toUpperCase(), '#2563EB');
    assert.equal(imp.system.builtin, false);
    assert.ok(imp.designMd.includes('#2563EB') || imp.designMd.toUpperCase().includes('#2563EB'));

    // 导入后立即出现在 listSystems 且可用于生成活稿，Token 真实注入产物
    const list = await svc.listSystems();
    const found = list.systems.find((s) => s.id === imp.system.id);
    assert.ok(found, '导入的系统应出现在系统列表');
    assert.equal(list.systems.length, 17);
    const art = await svc.createArtifact({
      title: '导入系统活稿',
      brief: '验证导入的设计系统生效',
      templateId: 'landing',
      designSystemId: imp.system.id,
      offlineOnly: true,
    });
    assert.equal(art.ok, true, art.error);
    assert.equal(art.artifact.tokens.colors.primary.toUpperCase(), '#2563EB');
    assert.match(art.artifact.html.toUpperCase(), /#2563EB/, '活稿 HTML 应注入导入的主色');

    const empty = await svc.importDesignMarkdown({ markdown: '   ' });
    assert.equal(empty.ok, false, '空内容必须拒绝');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

function createMockDesignLlm() {
  return {
    getLlmConfig: () => ({
      providerId: 'claude',
      providerType: 'acp',
      baseUrl: 'acp://claude',
      model: 'claude-sonnet-4-5',
      apiKey: '',
    }),
    llmClient: {
      async callChatCompletion(req = {}) {
        const { messages = [], onStreamDelta, userPrompt = '', systemPrompt = '' } = req;
        const userText = String((messages || []).map((m) => m.content || '').join('\n'));
        const allUser = `${userText}\n${String(userPrompt || '')}\n${String(systemPrompt || '')}`;
        const titleMatch = allUser.match(/(?:标题|Title|产物名称|需求标题|主题)[：:]\s*([^\n]{2,40})/)
          || allUser.match(/「([^」]{2,40})」/)
          || allUser.match(/品牌焕新发布会汇报/);
        const title = titleMatch ? (titleMatch[1] || titleMatch[0]).trim() : '造物设计演示';
        const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><style>:root{--zw-ds-bg:#F6F6F4;--zw-ds-surface:#FFFFFF;--zw-ds-text:#18181B;--zw-ds-primary:#2C6E69;--zw-ds-accent:#D9774F;--zw-ds-r-lg:16px;--zw-ds-density:1;}body{margin:0;background:var(--zw-ds-bg);color:var(--zw-ds-text);font-family:sans-serif;line-height:1.6;}main{display:grid;gap:24px;padding:32px;}@media(max-width:768px){main{padding:16px;}}</style></head><body><header><h1 data-zw-id="hero-title">${title}</h1><p data-zw-id="hero-sub">全渠道视觉规范与品牌增长复盘</p></header><main><section data-zw-id="sec-1"><h2>核心指标</h2><p>品牌视觉一致性与数据增长表现</p><button data-zw-id="cta-1" aria-label="立即体验">立即体验</button></section><section data-zw-id="sec-2"><h2>执行方案</h2><p>模块化设计系统驱动多端同步落地</p></section><section data-zw-id="sec-3"><h2>交付路线</h2><p>端到端交付与持续优化闭环</p></section></main><script>document.querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>{}));</script></body></html>`;
        if (typeof onStreamDelta === 'function') {
          const mid = Math.floor(html.length / 2);
          onStreamDelta({ type: 'text', delta: html.slice(0, mid) });
          await new Promise((r) => setTimeout(r, 15));
          onStreamDelta({ type: 'text', delta: html.slice(mid) });
        }
        return { text: html };
      },
    },
  };
}

test('Design Studio：onStreamEvent 流式回调按序推送 planning -> streaming -> done 且进度单调不减', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-ds-stream-'));
  try {
    const events = [];
    const svc = createDesignStudioService({
      baseDir: tmpDir,
      ...createMockDesignLlm(),
      onStreamEvent: (ev) => events.push(ev),
    });
    const res = await svc.createArtifact({
      title: '流式验证',
      brief: '验证实时绘制事件',
      templateId: 'dashboard',
      requestId: 'req-stream-1',
    });
    assert.equal(res.ok, true, res.error);
    assert.ok(events.length >= 3, `至少 3 个流式事件，实际=${events.length}`);
    for (const ev of events) {
      assert.equal(ev.requestId, 'req-stream-1');
      assert.equal(ev.artifactId, res.artifact.id);
      assert.equal(typeof ev.timestamp, 'number');
      assert.equal(typeof ev.progress, 'number');
    }
    const stages = events.map((e) => e.stage);
    assert.equal(stages[0], 'planning');
    assert.ok(stages.includes('streaming'));
    assert.equal(stages[stages.length - 1], 'done');
    assert.ok(stages.indexOf('planning') < stages.indexOf('streaming'));
    for (let i = 1; i < events.length; i++) {
      assert.ok(events[i].progress >= events[i - 1].progress, '进度不得倒退');
    }
    assert.equal(events[events.length - 1].progress, 100);
    const streamEv = events.find((e) => e.stage === 'streaming');
    assert.ok(streamEv.previewHtml && streamEv.previewHtml.length > 200, '流式事件应携带可渲染预览 HTML');
    assert.equal(events[events.length - 1].artifact.id, res.artifact.id);

    // 回调抛错不得影响主流程
    const svc2 = createDesignStudioService({
      baseDir: tmpDir,
      ...createMockDesignLlm(),
      onStreamEvent: () => { throw new Error('boom'); },
    });
    const res2 = await svc2.createArtifact({ title: '容错', brief: 'x', templateId: 'poster' });
    assert.equal(res2.ok, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Design Studio：Token 证据链支持本地目录、截图色板提取并拦截非法 URL', async () => {
  const dirRes = await extractTokens({
    mode: 'directory',
    dirPath: path.join(ROOT, 'src/styles'),
  });
  assert.equal(dirRes.ok, true, dirRes.error);
  assert.ok(Array.isArray(dirRes.evidences) && dirRes.evidences.length > 0, '应提取出 CSS 变量证据');
  assert.ok(dirRes.evidenceCount > 0, 'evidenceCount 应大于 0');
  assert.ok(dirRes.coveragePct > 0, '覆盖率应大于 0');
  assert.ok(typeof dirRes.complianceScore === 'number', '应给出合规分');
  assert.ok(dirRes.evidences.some((e) => e.sourceFile && e.line > 0), '每条证据应包含文件来源与行号');

  const paletteRes = await extractTokens({
    mode: 'palette',
    palette: [
      { hex: '#18181B', ratio: 0.4, role: 'text' },
      { hex: '#F6F6F4', ratio: 0.4, role: 'bg' },
      { hex: '#2C6E69', ratio: 0.15, role: 'primary' },
      { hex: '#D9774F', ratio: 0.05, role: 'accent' },
    ],
  });
  assert.equal(paletteRes.ok, true, paletteRes.error);
  assert.equal(paletteRes.tokens.colors.primary, '#2C6E69');

  await assert.rejects(
    () => extractTokens({ mode: 'url', url: 'http://169.254.169.254/latest/meta-data/' }),
    /内网|安全策略|不支持|拦截|私网/,
    '应拦截云元数据地址提取'
  );
  await assert.rejects(
    () => extractTokens({ mode: 'url', url: 'http://127.0.0.1:8080/secret' }),
    /内网|回环|安全策略/,
    '应拦截本机回环地址提取'
  );
});

test('Design Studio：5 类活产物创建、DOM 定点 Patch、Tweaks 与五维评审一键修复', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-ds-test-'));
  try {
    const svc = createDesignStudioService({ baseDir: tmpDir, ...createMockDesignLlm() });
    const systems = await svc.listSystems();
    assert.equal(systems.ok, true);
    assert.ok(systems.systems.length >= 16);
    assert.equal(TEMPLATE_CATALOG.length, 10, '活稿模板目录必须为 10 类');
    assert.equal(new Set(TEMPLATE_CATALOG.map((t) => t.id)).size, 10, '模板 id 不得重复');

    for (const tpl of TEMPLATE_CATALOG) {
      const created = await svc.createArtifact({
        title: `测试产物-${tpl.id}`,
        brief: '面向企业高管的新品发布视觉演示',
        templateId: tpl.id,
        designSystemId: systems.systems[0].id,
      });
      assert.equal(created.ok, true, `${tpl.id} 创建失败: ${created.error}`);
      const art = created.artifact;
      assert.ok(fs.existsSync(path.join(art.dir, 'index.html')));
      assert.ok(fs.existsSync(path.join(art.dir, 'DESIGN.md')));
      assert.ok(fs.existsSync(path.join(art.dir, 'tokens.json')));
      assert.ok(fs.existsSync(path.join(art.dir, 'tweaks.manifest.json')));
    }

    const deckRes = await svc.createArtifact({
      title: '季度经营复盘演示',
      brief: '聚焦数据增长与品牌色板一致性的管理层汇报',
      templateId: 'deck',
      designSystemId: systems.systems[0].id,
    });
    const deckId = deckRes.artifact.id;
    const origHtml = deckRes.artifact.html;
    const anchorMatch = origHtml.match(/data-zw-id="([^"]+)"/);
    assert.ok(anchorMatch, '产物 HTML 必须包含 data-zw-id 锚点');
    const anchorId = anchorMatch[1];

    const patched = await svc.patchElement({
      artifactId: deckId,
      dataZwId: anchorId,
      instruction: '将主标题修改为「2026 年度增长复盘」',
      textPatch: '2026 年度增长复盘',
    });
    assert.equal(patched.ok, true, patched.error);
    assert.match(patched.artifact.html, /2026 年度增长复盘/);
    assert.ok(patched.artifact.pins.length >= 1, '应记录定点批注 pin');
    assert.ok(patched.patch.preservedPct > 80, `局部 patch 应保留绝大多数结构，实际=${patched.patch.preservedPct}`);

    const tweaked = await svc.applyTweaks({
      artifactId: deckId,
      vars: {
        '--zw-ds-primary': '#1F5F5B',
        '--zw-ds-r-lg': '14px',
        '--zw-ds-density': '1.15',
      },
    });
    assert.equal(tweaked.ok, true, tweaked.error);
    assert.equal(tweaked.artifact.tokens.colors.primary, '#1F5F5B');
    assert.ok(fs.existsSync(tweaked.artifact.htmlPath));

    const review = await svc.selfReview({ artifactId: deckId, autoFix: true });
    assert.equal(review.ok, true, review.error);
    assert.equal(review.review.dimensions.length, 5, '必须包含 5 维评审结果');
    assert.equal(review.review.maxScore, 50);
    assert.ok(review.review.totalScore > 0 && review.review.totalScore <= 50);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Design Studio：Handoff 导出真实可编辑 OpenXML PPTX、React/Vue 与 MCP Payload', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-ds-export-'));
  try {
    const svc = createDesignStudioService({ baseDir: tmpDir, ...createMockDesignLlm() });
    const created = await svc.createArtifact({
      title: '品牌焕新发布会汇报',
      brief: '全渠道视觉规范与投放复盘',
      templateId: 'deck',
    });
    const artifactId = created.artifact.id;

    // 真实 PPTX OpenXML ZIP 校验
    const pptxRes = await svc.exportHandoff({ artifactId, format: 'pptx' });
    assert.equal(pptxRes.ok, true, pptxRes.error);
    assert.ok(fs.existsSync(pptxRes.outputPath));
    const pptxBuf = fs.readFileSync(pptxRes.outputPath);
    assert.ok(pptxBuf.length > 2000, 'PPTX 文件体积应大于 2KB');
    const zip = await JSZip.loadAsync(pptxBuf);
    const names = Object.keys(zip.files);
    assert.ok(names.includes('[Content_Types].xml'), 'PPTX 缺少 [Content_Types].xml');
    assert.ok(names.includes('_rels/.rels'), 'PPTX 缺少 _rels/.rels');
    assert.ok(names.includes('ppt/presentation.xml'), 'PPTX 缺少 ppt/presentation.xml');
    const slides = names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
    assert.ok(slides.length >= 3, `PPTX 应包含多页幻灯片，实际=${slides.length}`);
    assert.ok(names.some((n) => n.startsWith('ppt/theme/')), 'PPTX 缺少 theme 定义');
    const slide1Xml = await zip.file(slides.sort()[0]).async('string');
    assert.match(slide1Xml, /<a:t>.*品牌焕新发布会汇报.*<\/a:t>/, 'slide1 应包含真实可编辑文本');
    assert.match(slide1Xml, /<a:srgbClr val="[0-9A-F]{6}"\/>/, 'slide1 应包含主题色板定义');

    // 其他导出格式
    for (const format of ['html', 'pdf-pack', 'react-tailwind', 'vue3', 'mcp-handoff']) {
      const r = await svc.exportHandoff({ artifactId, format });
      assert.equal(r.ok, true, `${format} 导出失败: ${r.error}`);
      assert.ok(fs.existsSync(r.outputPath), `${format} 输出文件应存在`);
    }
    const mcpRes = await svc.exportHandoff({ artifactId, format: 'mcp-handoff' });
    assert.equal(mcpRes.payload.protocol, 'zaowu.design.mcp-handoff/v1');
    assert.ok(Array.isArray(mcpRes.payload.domAnchors) && mcpRes.payload.domAnchors.length > 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Design Studio：9 个 IPC 通道完整注册并可端到端调用', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-ds-ipc-'));
  try {
    const handlers = new Map();
    const mockIpcMain = {
      removeHandler: (ch) => handlers.delete(ch),
      handle: (ch, fn) => handlers.set(ch, fn),
    };
    const service = createDesignStudioService({ baseDir: tmpDir });
    registerDesignIpc({ ipcMain: mockIpcMain, service });

    const expectedChannels = [
      'design:listSystems',
      'design:extractTokens',
      'design:listArtifacts',
      'design:createArtifact',
      'design:getArtifact',
      'design:patchElement',
      'design:applyTweaks',
      'design:selfReview',
      'design:exportHandoff',
    ];
    for (const ch of expectedChannels) {
      assert.ok(handlers.has(ch), `缺少 IPC 通道 ${ch}`);
    }
    const sysRes = await handlers.get('design:listSystems')({}, {});
    assert.equal(sysRes.ok, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Design Studio 前端红线：零硬编码色值与零 Emoji', () => {
  const files = [
    'src/components/DesignStudioPanel.jsx',
    'src/components/ArtifactPreviewModal.jsx',
  ];
  const hexRe = /#[0-9a-fA-F]{3,8}\b/g;
  const rgbRe = /\brgba?\s*\(/gi;
  const emojiRe = /[\u2600-\u27BF\u2B00-\u2BFF\u{1F000}-\u{1FAFF}]/gu;

  for (const rel of files) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const hexHits = content.match(hexRe) || [];
    const rgbHits = content.match(rgbRe) || [];
    const emojiHits = content.match(emojiRe) || [];
    assert.equal(hexHits.length, 0, `${rel} 含硬编码色值: ${hexHits.join(', ')}`);
    assert.equal(rgbHits.length, 0, `${rel} 含硬编码 rgb/rgba: ${rgbHits.join(', ')}`);
    assert.equal(emojiHits.length, 0, `${rel} 含禁止的 Emoji/装饰字符: ${emojiHits.join(', ')}`);
  }
});
