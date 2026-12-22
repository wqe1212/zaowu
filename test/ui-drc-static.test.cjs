'use strict';

/**
 * WP-0 UI-DRC 静态与反波将金村门禁测试。
 *
 * 覆盖：
 * 1. 全仓业务 CSS 文件零硬编码十六进制 / rgb / rgba 色值（排除 tokens.css 令牌定义层）；
 * 2. 单一真源能力注册表（shared/media-capabilities.cjs）：1K/2K/4K 全面开放，严禁静默阉割新模型；
 * 3. 设计工作室反波将金村：无可用 LLM 时诚实报错严禁静默套死模板、禁止空 HTML 保底假高分、禁止 manifest 冒充 MP4；
 * 4. 禁止前端用英文句点 . 劈断带 URL 的中文需求。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function walkFiles(dir, exts) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(p, exts));
    else if (exts.some((ext) => ent.name.toLowerCase().endsWith(ext))) out.push(p);
  }
  return out;
}

test('UI-DRC-01：全仓业务 CSS 严禁未令牌化硬编码 Hex 与 rgb/rgba 色值', () => {
  const cssFiles = walkFiles(path.join(ROOT, 'src'), ['.css']).filter((f) => {
    const rel = path.relative(ROOT, f).replace(/\\/g, '/');
    // 仅允许设计令牌定义层 tokens.css 包含原始色板值
    return rel !== 'src/styles/tokens.css';
  });
  const violations = [];
  for (const file of cssFiles) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      const stripped = line.replace(/\/\*.*?\*\//g, '');
      if (/#[0-9a-fA-F]{3,8}\b/.test(stripped) || /\brgba?\s*\(/i.test(stripped)) {
        violations.push(`${rel}:${idx + 1}: ${stripped.trim().slice(0, 100)}`);
      }
    });
  }
  assert.equal(
    violations.length,
    0,
    `发现 ${violations.length} 处 CSS 未令牌化硬编码色值（前 10 条）：\n${violations.slice(0, 10).join('\n')}`,
  );
});

test('UI-DRC-02：模型能力注册表默认开放 1K/2K/4K，禁止把 Nano Banana Pro / 自定义模型静默踢进 1K/2K 阉割态', () => {
  const caps = require('../shared/media-capabilities.cjs');
  const mustSupport4K = [
    ['codex-image-gen', { baseUrl: 'acp://chatgpt' }],
    ['antigravity-nano-banana', { baseUrl: 'acp://gemini' }],
    ['antigravity-nano-banana-pro-4k-preview', { baseUrl: 'https://proxy.example/v1' }],
    ['nano-banana-pro', { baseUrl: 'https://proxy.example/v1' }],
    ['gemini-3-pro-image-preview', { baseUrl: 'https://proxy.example/v1' }],
    ['gpt-image-1', { baseUrl: 'https://api.openai.com/v1' }],
    ['qwen-image-plus', { baseUrl: 'https://dashscope.aliyuncs.com/api/v1' }],
    ['doubao-seedream-4-5', { baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' }],
    ['flux-kontext-pro', { baseUrl: 'https://api.example/v1' }],
    ['custom-brand-new-image-v9', { baseUrl: 'https://api.example/v1' }],
  ];
  for (const [modelId, pv] of mustSupport4K) {
    const profile = caps.resolveImageModelCapabilities(modelId, pv);
    assert.ok(
      Array.isArray(profile.resolutions) && profile.resolutions.includes('4K'),
      `模型 ${modelId} 应开放 4K 分辨率，实际=${JSON.stringify(profile.resolutions)}`,
    );
    assert.ok(
      profile.maxRefImages >= 1,
      `模型 ${modelId} 不应被误杀参考图能力，实际 maxRefImages=${profile.maxRefImages}`,
    );
  }
});

test('UI-DRC-03：设计工作室反波将金村 — 无 LLM 诚实报错、禁止空 HTML 保底假高分、禁止 URL 被英文句点劈断', async () => {
  const { createDesignStudioService, evaluateDesignArtifact } = require('../electron/services/design-studio-service.cjs');

  // 1. 评分器严禁给空 HTML / 无效 HTML 打虚高保底分
  if (typeof evaluateDesignArtifact === 'function') {
    const emptyEval = evaluateDesignArtifact({ html: '', tokens: {}, designMd: '' });
    const actualScore = Number(emptyEval?.total ?? emptyEval?.score ?? emptyEval?.totalScore ?? 50);
    assert.ok(
      Number.isFinite(actualScore) && actualScore <= 15,
      `空 HTML 评分不得虚高（上限 15/50），实际拿到 ${actualScore}/50`,
    );
  } else {
    // 即使函数未直接导出，也检查源码中是否存在写死的保底分与不读 HTML 的审美满分
    const src = fs.readFileSync(path.join(ROOT, 'electron/services/design-studio-service.cjs'), 'utf8');
    assert.doesNotMatch(
      src,
      /let\s+tokenScore\s*=\s*6\b|let\s+hierarchyScore\s*=\s*5\b|let\s+tasteScore\s*=\s*5\b/,
      'evaluateDesignArtifact 仍存在波将金村式写死高保底分',
    );
  }

  // 2. 无可用模型时，createArtifact 必须诚实报错而非静默套本地假模板
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-drc-ds-'));
  try {
    const svc = createDesignStudioService({
      baseDir: tmpDir,
      getLlmConfig: () => null,
      llmClient: {
        async callChatCompletion() {
          throw new Error('should not be called');
        },
      },
    });
    let threw = false;
    let res = null;
    try {
      res = await svc.createArtifact({
        brief: '帮我参考 https://www.apple.com/cn/ 做一个官网',
        templateId: 'landing',
      });
    } catch (err) {
      threw = true;
      assert.match(String(err.message || err), /模型|配置|LLM|API|订阅/i);
    }
    if (!threw) {
      assert.equal(
        res?.ok,
        false,
        '无可用模型时 createArtifact 必须返回 ok: false 或抛出错误，严禁静默降级套本地假模板！',
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3. 前端禁止用英文句点 . 劈断含 URL 的标题
  const panelSrc = fs.readFileSync(path.join(ROOT, 'src/components/DesignStudioPanel.jsx'), 'utf8');
  assert.doesNotMatch(
    panelSrc,
    /\.split\(\s*\/\[[^\]]*\.[^\]]*\]\/\s*\)/,
    'DesignStudioPanel.jsx 禁止在标题提取正则中使用英文句点 . 切分，防止把 https://www.xxx 劈成残片',
  );
});

test('UI-DRC-04：设计工作室导出反造假 — 未接通真编码器时严禁吐 manifest 冒充 MP4 成功', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron/services/design-studio-service.cjs'), 'utf8');
  // 检查是否仍然把 .hyperframes-manifest.json 伪装成 ok: true, format: 'mp4'
  const fakeMp4Block = /hyperframes-manifest\.json[\s\S]{0,400}ok:\s*true[\s\S]{0,120}format:\s*'mp4'/;
  assert.doesNotMatch(
    src,
    fakeMp4Block,
    'design-studio-service.cjs 严禁把 .hyperframes-manifest.json 伪装成 ok: true, format: "mp4"',
  );

  // 同时检查 html-motion-renderer.cjs 的 buffers 变量笔误
  const motionSrc = fs.readFileSync(path.join(ROOT, 'electron/services/html-motion-renderer.cjs'), 'utf8');
  assert.doesNotMatch(
    motionSrc,
    /encodeFramesViaPipe\(\{\s*ffmpegPath:\s*deps\.ffmpegPath,\s*frames,/m,
    'html-motion-renderer.cjs: encodeFramesViaPipe 应传 buffers 而非文件路径数组 frames',
  );
});

test('UI-DRC-05：全仓 JSX 严禁原生 <select> 与研发黑话外露（一等公民活产物 / 智能安全放行）', () => {
  const jsxFiles = walkFiles(path.join(ROOT, 'src'), ['.js', '.jsx']);
  const selectHits = [];
  const jargonHits = [];
  for (const file of jsxFiles) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    const content = fs.readFileSync(file, 'utf8');
    if (/<select\b/.test(content)) selectHits.push(rel);
    if (/一等公民活产物|智能安全放行/.test(content)) {
      jargonHits.push(rel);
    }
  }
  assert.equal(selectHits.length, 0, `检测到残余原生 <select>: ${selectHits.join(', ')}`);
  assert.equal(jargonHits.length, 0, `检测到研发黑话外露到界面: ${jargonHits.join(', ')}`);
});

