'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  FIRST_CLASS_ARTIFACT_KINDS,
  TWEAK_CATEGORIES,
  BRIDGE_MESSAGE_TYPES,
} = require('../shared/live-artifact-contract.cjs');
const tokenContract = require('../shared/design-token-contract.cjs');
const { createDesignStudioService } = require('../electron/services/design-studio-service.cjs');

test('W1-DS-ENGINE: supports 4 first-class live artifacts, 4-tool lifecycle, 6-dim tweaksManifest, and HyperFrames contract', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-w1-ds-'));
  try {
    const svc = createDesignStudioService({
      baseDir: tmpDir,
      getLlmConfig: () => ({ providerId: 'claude', providerType: 'acp', baseUrl: 'acp://claude', model: 'claude-sonnet-4-5', apiKey: '' }),
      llmClient: {
        async callChatCompletion(req = {}) {
          const allText = `${(req.messages || []).map((m) => m.content || '').join('\n')}\n${String(req.systemPrompt || '')}\n${String(req.userPrompt || '')}`;
          const isHf = /hyperframes|动效|timeline/i.test(allText);
          if (isHf) {
            return {
              text: '<!doctype html><html><head><style>:root{--zw-ds-accent:#D9774F;--zw-ds-primary:#2C6E69;}</style></head><body><section data-zw-id="hf-1" data-start="0" data-duration="4" data-track-index="0"><h1>HyperFrames 动效</h1></section><script>window.__timelines={main:{duration:function(){return 4;},seek:function(){}}};</script></body></html>',
            };
          }
          return {
            text: '<!doctype html><html><head><style>:root{--zw-ds-accent:#D9774F;--zw-ds-primary:#2C6E69;}</style></head><body><main><h1 data-zw-id="hero-title">商业活产物</h1><p data-zw-id="hero-sub">实时设计系统预览</p></main></body></html>',
          };
        },
      },
    });
    assert.equal(typeof svc.updateArtifact, 'function', 'must expose updateArtifact');
    assert.equal(typeof svc.refreshArtifact, 'function', 'must expose refreshArtifact');
    assert.equal(typeof svc.applyTouchEditQueue, 'function', 'must expose applyTouchEditQueue');

    // 1. Verify all 4 first-class kinds can be created
    const created = {};
    for (const kind of FIRST_CLASS_ARTIFACT_KINDS) {
      const res = await svc.createArtifact({
        title: `测试产物-${kind}`,
        templateId: kind,
        kind,
        brief: `面向商业发布的高级 ${kind} 产物`,
        durationSec: 4,
        fps: 30,
      });
      assert.equal(res.ok, true, `createArtifact(${kind}) should succeed`);
      assert.equal(res.artifact.kind, kind);
      created[kind] = res.artifact;
    }

    // 2. HyperFrames artifact must contain declarative data-start/data-duration and window.__timelines registry
    const hf = created.hyperframes;
    assert.match(hf.html, /data-start=/, 'hyperframes html must contain data-start attribute');
    assert.match(hf.html, /data-duration=/, 'hyperframes html must contain data-duration attribute');
    assert.match(hf.html, /window\.__timelines/, 'hyperframes html must register deterministic window.__timelines');

    // 3. Tweaks manifest must cover all 6 categories (color/typography/radius/spacing/motion/copy)
    const controls = hf.tweaksManifest?.controls || [];
    const cats = new Set(controls.map((c) => c.category));
    for (const reqCat of TWEAK_CATEGORIES) {
      assert.equal(cats.has(reqCat), true, `tweaksManifest must include category: ${reqCat}`);
    }

    // 4. Live artifact update & refresh lifecycle
    const upd = await svc.updateArtifact({
      artifactId: created.prototype.id,
      title: '测试产物-prototype-v2',
      vars: { '--zw-ds-accent': '#FF5500' },
    });
    assert.equal(upd.ok, true);
    assert.equal(upd.artifact.title, '测试产物-prototype-v2');
    assert.match(upd.artifact.html, /#FF5500/i);

    const ref = await svc.refreshArtifact({
      artifactId: created.prototype.id,
      syncBrandKit: true,
    });
    assert.equal(ref.ok, true);
    assert.ok(ref.artifact.refreshedAt, 'refreshArtifact must stamp refreshedAt');
    assert.ok(ref.subtitleStyle, 'refreshArtifact with syncBrandKit must return synced video subtitleStyle');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('W1-DS-ENGINE: applyTouchEditQueue returns minimal DOM patches and locks untouched regions', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-w1-queue-'));
  try {
    const svc = createDesignStudioService({ baseDir: tmpDir });
    const created = await svc.createArtifact({
      title: '海报精修测试',
      templateId: 'poster',
      kind: 'poster',
      brief: '秋季精品咖啡特展海报',
      templateHtml: `<!doctype html><html><head><style>:root{--zw-ds-accent:#D9774F;}</style></head><body>
        <h1 data-zw-id="hero-title">原始主标题</h1>
        <p data-zw-id="hero-sub">锁定不可变更的副标题文案</p>
        <button data-zw-id="hero-cta">立即预约</button>
      </body></html>`,
    });
    assert.equal(created.ok, true);

    const queued = await svc.applyTouchEditQueue({
      artifactId: created.artifact.id,
      items: [
        {
          id: 'q1',
          dataZwId: 'hero-title',
          selector: '[data-zw-id="hero-title"]',
          instruction: '把主标题改为「秋日手冲特展」',
          textPatch: '秋日手冲特展',
        },
        {
          id: 'q2',
          dataZwId: 'hero-cta',
          selector: '[data-zw-id="hero-cta"]',
          instruction: '按钮改为「抢先领票」并加粗',
          textPatch: '抢先领票',
          stylePatch: { fontWeight: '700' },
        },
      ],
    });

    assert.equal(queued.ok, true);
    assert.equal(queued.lockedIntact, true);
    assert.ok(Array.isArray(queued.domPatches) && queued.domPatches.length === 2);
    assert.equal(queued.domPatches[0].type, BRIDGE_MESSAGE_TYPES.APPLY_DOM_PATCH);
    assert.match(queued.artifact.html, /秋日手冲特展/);
    assert.match(queued.artifact.html, /抢先领票/);
    assert.match(queued.artifact.html, /锁定不可变更的副标题文案/, 'untouched region must remain intact');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('W1-DS-ENGINE: OpenDesign A1/A2/B token contract evaluation & deterministic SVG/PNG/MP4 export + Track-A CLI/ACP routing', async () => {
  // 1. A1/A2/B self-check scoring
  assert.equal(typeof tokenContract.evaluateTokenContract, 'function', 'tokenContract must expose evaluateTokenContract');
  const defaultTokens = tokenContract.getDefaultTokens();
  const report = tokenContract.evaluateTokenContract(defaultTokens);
  assert.equal(report.ok, true);
  assert.ok(report.score >= 80 && report.score <= 100);
  assert.ok(['excellent', 'usable', 'needs-review', 'needs-rebuild'].includes(report.grade));
  assert.ok(report.layers && report.layers.A1 && report.layers.A2 && report.layers.B);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-w1-exp-'));
  try {
    let routedEndpoint = '';
    const mockLlmClient = {
      async callChatCompletion({ cfg }) {
        routedEndpoint = cfg.baseUrl;
        return {
          text: '<!doctype html><html><head><style>:root{--zw-ds-accent:#2563EB;}</style></head><body><section data-zw-id="hf-scene" data-start="0" data-duration="2" data-track-index="0"><h1>ACP Generated</h1></section><script>window.__timelines={main:{duration:function(){return 2;},seek:function(){}}};</script></body></html>',
        };
      },
    };

    const TINY_PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const svc = createDesignStudioService({
      baseDir: tmpDir,
      llmClient: mockLlmClient,
      capturePngBuffer: async () => TINY_PNG,
      getLlmConfig: () => ({
        providerId: 'claude',
        baseUrl: 'acp://claude',
        model: 'claude-sonnet-4-5',
        apiKey: '', // Track A subscription requires NO apiKey
      }),
    });

    const created = await svc.createArtifact({
      title: '轨道A实时动效',
      templateId: 'hyperframes',
      kind: 'hyperframes',
      brief: '用官方订阅直连生成一个产品发布片头',
      useLlm: true,
    });
    assert.equal(created.ok, true);
    assert.equal(routedEndpoint, 'acp://claude', 'Track A acp://claude without apiKey must be accepted and routed');

    // Deterministic SVG export
    const svgExp = await svc.exportHandoff({ artifactId: created.artifact.id, format: 'svg' });
    assert.equal(svgExp.ok, true, 'SVG export must succeed');
    assert.equal(fs.existsSync(svgExp.outputPath), true);
    assert.match(fs.readFileSync(svgExp.outputPath, 'utf8'), /<svg\b/i);

    // Deterministic PNG export (supports pure fallback rasterizer or offscreen renderer)
    const pngExp = await svc.exportHandoff({ artifactId: created.artifact.id, format: 'png' });
    assert.equal(pngExp.ok, true, 'PNG export must succeed');
    assert.equal(fs.existsSync(pngExp.outputPath), true);
    const pngHead = fs.readFileSync(pngExp.outputPath).subarray(0, 8);
    assert.deepEqual([...pngHead], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'PNG magic header must be valid');

    // HyperFrames deterministic manifest/MP4 export contract
    const hfAdapter = require('../electron/services/hyperframes-adapter.cjs');
    const parsed = hfAdapter.parseHyperframesComposition(created.artifact.html, { fps: 30, durationSec: 2 });
    assert.equal(parsed.ok, true);
    assert.equal(parsed.totalFrames, 60);
    assert.ok(parsed.tracks.length >= 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
