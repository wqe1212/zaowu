'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const tokenContract = require('../shared/design-token-contract.cjs');
const dtcgTokens = require('../shared/dtcg-tokens.cjs');
const designService = require('../electron/services/design-studio-service.cjs');

const ROOT = path.resolve(__dirname, '..');

test('P3-INT-01: design-token-contract 与 design-studio-service 已接入 W3C DTCG 与 AST 双向同步编译路径', () => {
  const dtcg = dtcgTokens.toDtcgTokens(tokenContract.getDefaultTokens());
  const validation = dtcgTokens.validateDtcgTokens(dtcg);
  assert.equal(validation.ok, true);

  const scene = designService.createDesignScene({
    id: 'scene_p3_int',
    title: '造物精修集成测试',
    width: 960,
    height: 540,
    dtcgTokens: dtcg,
    nodes: [
      {
        id: 'cta_main',
        kind: 'button',
        name: '主按钮',
        x: 80,
        y: 160,
        width: 180,
        height: 44,
        text: '开始创作',
        style: { background: '{color.primary}', color: '{color.onPrimary}', borderRadius: 10, fontSize: 15 },
      },
    ],
  });
  const html = designService.compileSceneToCode(scene, { dtcgTokens: dtcg });
  assert.match(html, /data-zw-node="cta_main"/);

  // 通过 applySurgicalPatchToHtml 修改带 data-zw-node 的结构化场景图 HTML：必须走 AST Round-Trip 路径
  const patched = designService.applySurgicalPatchToHtml(html, {
    dataZwId: 'cta_main',
    instruction: '圆角更柔和，改用强调色',
    textPatch: '立即生成',
  });
  assert.equal(patched.roundTripAst, true);
  assert.match(patched.html, /立即生成/);

  const reparsed = designService.parseCodeToScene(patched.html);
  assert.equal(reparsed.ok, true);
  const btn = reparsed.scene.nodes.find((n) => n.id === 'cta_main');
  assert.equal(btn.text, '立即生成');
  assert.equal(btn.style.background, '{color.accent}');
  assert.ok(btn.style.borderRadius > 10);
});

test('P3-INT-02: DesignStudioPanel 已按需接入 DirectManipulationCanvas 与事务历史', () => {
  const panelSrc = fs.readFileSync(path.join(ROOT, 'src/components/DesignStudioPanel.jsx'), 'utf8');
  assert.match(panelSrc, /DirectManipulationCanvas/);
  assert.match(panelSrc, /visual-code-sync\.cjs/);
  assert.match(panelSrc, /dtcg-tokens\.cjs/);
  assert.match(panelSrc, /command-transaction\.cjs/);
  assert.match(panelSrc, /directEditOpen/);
});
