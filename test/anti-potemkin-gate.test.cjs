'use strict';

/**
 * Super MVP Wave 0 反波将金村（Anti-Potemkin）红线门禁测试。
 *
 * 物理锁死以下底线：
 * 1. 设计工作室彻底清除 allowOfflineScaffold 旁路与本地硬编码假网站模板/假 46/50 仪表盘数据；
 * 2. 无可用 LLM 时即使外部强传 allowOfflineScaffold: true 也必须诚实返回 LLM_NOT_CONFIGURED；
 * 3. 五维自评审器对空/劣质 HTML 严禁虚高保底分；
 * 4. 所有支持 4K 的主流与自定义生图模型 100% 开放 1K/2K/4K，禁止静默封顶 2K；
 * 5. 核心长任务服务禁止硬编码 900s 固定总超时强杀。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function collectServiceSource(relPaths) {
  let combined = '';
  for (const rel of relPaths) {
    const abs = path.join(ROOT, rel);
    if (fs.existsSync(abs)) {
      combined += `\n/* === ${rel} === */\n` + fs.readFileSync(abs, 'utf8');
    }
  }
  return combined;
}

test('AP-01：设计工作室彻底清剿 allowOfflineScaffold 旁路与本地硬编码假模板/假分数数据', async () => {
  const designDir = path.join(ROOT, 'electron/services/design');
  const designFiles = ['electron/services/design-studio-service.cjs'];
  if (fs.existsSync(designDir)) {
    for (const ent of fs.readdirSync(designDir)) {
      if (ent.endsWith('.cjs')) designFiles.push(`electron/services/design/${ent}`);
    }
  }
  const src = collectServiceSource(designFiles);

  assert.doesNotMatch(
    src,
    /\ballowOfflineScaffold\b/,
    'design-studio-service 仍存在 allowOfflineScaffold 离线假模板旁路，必须彻底移除',
  );
  assert.doesNotMatch(
    src,
    /function\s+renderArtifactHtml\b/,
    'design-studio-service 仍残留本地硬编码假 HTML 模板引擎 renderArtifactHtml，必须彻底移除',
  );
  assert.doesNotMatch(
    src,
    /46\/50|45\/50|48\/50|score:\s*47\b/,
    'design-studio-service 仍残留硬编码假评分模板数据（46/50、45/50 等）',
  );

  // 行为门禁：即使调用方强传 allowOfflineScaffold: true，无 LLM 时也必须诚实报错
  const { createDesignStudioService } = require('../electron/services/design-studio-service.cjs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-ap01-'));
  try {
    const svc = createDesignStudioService({
      baseDir: tmpDir,
      getLlmConfig: () => null,
      llmClient: {
        async callChatCompletion() {
          throw new Error('不应被调用');
        },
      },
    });
    const res = await svc.createArtifact({
      brief: '做一个极简咖啡品牌官网',
      templateId: 'landing',
      allowOfflineScaffold: true,
    });
    assert.equal(res?.ok, false, '无 LLM 时严禁经 allowOfflineScaffold 旁路吐出假模板');
    assert.equal(res?.errorCode, 'LLM_NOT_CONFIGURED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AP-02：设计自评审器对空/劣质硬编码 HTML 严禁虚高保底分', () => {
  const { evaluateDesignArtifact } = require('../electron/services/design-studio-service.cjs');
  assert.equal(typeof evaluateDesignArtifact, 'function', 'evaluateDesignArtifact 必须导出供单测审计');

  const emptyRes = evaluateDesignArtifact({ html: '', tokens: {}, designMd: '' });
  assert.ok(emptyRes.score <= 5, `空 HTML 得分必须 <= 5/50，实际 ${emptyRes.score}`);
  assert.ok(Array.isArray(emptyRes.issues) && emptyRes.issues.length > 0);

  const poorHtml = '<html><body><div style="color:#111;background:#fff;width:1800px">hello</div></body></html>';
  const poorRes = evaluateDesignArtifact({ html: poorHtml, tokens: {}, designMd: '' });
  assert.ok(poorRes.score < 20, `劣质硬编码 HTML 得分必须 < 20/50，实际 ${poorRes.score}`);
  assert.ok(poorRes.issues.some((i) => i.id === 'inline-hex' || i.id === 'missing-token-vars'));
});

test('AP-03：单一真源模型能力注册表完整开放 1K/2K/4K，禁止静默降级封顶 2K', () => {
  const caps = require('../shared/media-capabilities.cjs');
  const models = [
    ['nano-banana-pro', { baseUrl: 'https://proxy.example/v1' }],
    ['antigravity-nano-banana-pro-4k-preview', { baseUrl: 'acp://gemini' }],
    ['doubao-seedream-4-5', { baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' }],
    ['gpt-image-1', { baseUrl: 'https://api.openai.com/v1' }],
    ['flux-kontext-pro', { baseUrl: 'https://api.example/v1' }],
    ['my-private-custom-4k-model', { baseUrl: 'https://custom.local/v1' }],
  ];
  for (const [id, pv] of models) {
    const info = caps.resolveImageModelCapabilities(id, pv);
    assert.deepEqual(info.resolutions, ['1K', '2K', '4K'], `${id} 必须完整开放 1K/2K/4K`);
    assert.equal(caps.sanitizeNodeResolution('4K', info), '4K', `${id} 禁止把 4K 静默降级为 2K`);
  }
});

test('AP-04：长任务执行核心严禁硬编码 900s (900000ms) 固定总超时强杀', () => {
  const watched = [
    'electron/services/agent-orchestrator.cjs',
    'electron/services/cli-bridge.cjs',
    'electron/services/cli-image-gen.cjs',
    'electron/services/acp-client.cjs',
    'electron/services/ffmpeg-composer.cjs',
  ];
  for (const rel of watched) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(
      src,
      /\b900_?000\b|15\s*\*\s*60\s*\*\s*1000/,
      `${rel} 禁止硬编码 900s (900000ms) 固定总超时强杀正在运行的任务`,
    );
  }
});
