'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { toDtcgTokens } = require('../shared/dtcg-tokens.cjs');
const {
  createDesignScene,
  compileSceneToCode,
  parseCodeToScene,
  applyDirectManipulation,
  applyDesignCommand,
} = require('../shared/visual-code-sync.cjs');

function makeSampleScene() {
  const dtcg = toDtcgTokens({
    colors: {
      bg: '#F6F6F4',
      surface: '#FFFFFF',
      text: '#18181B',
      primary: '#2C6E69',
      onPrimary: '#FFFFFF',
      accent: '#D9774F',
      border: '#E2E2DE',
    },
    radius: { sm: 6, md: 10, lg: 16 },
  });
  const scene = createDesignScene({
    id: 'scene_poster_01',
    title: '造物春季新品主视觉',
    width: 960,
    height: 540,
    dtcgTokens: dtcg,
    nodes: [
      {
        id: 'n_title',
        kind: 'text',
        name: '主标题',
        x: 64,
        y: 72,
        width: 520,
        height: 80,
        text: '把流程交还造物',
        style: { fontSize: 42, fontWeight: 700, color: '{color.text}' },
      },
      {
        id: 'n_cta',
        kind: 'button',
        name: '主行动按钮',
        x: 64,
        y: 200,
        width: 180,
        height: 44,
        text: '立即体验',
        style: { background: '{color.primary}', color: '{color.onPrimary}', borderRadius: 10, fontSize: 15 },
      },
      {
        id: 'n_badge_svg',
        kind: 'svg',
        name: '几何徽章',
        x: 720,
        y: 72,
        width: 120,
        height: 120,
        svgContent: '<circle cx="60" cy="60" r="48" fill="var(--zw-dtcg-color-accent)" />',
      },
    ],
  });
  return { scene, dtcg };
}

test('VCS-01: 结构化图层树确定性编译为离线明文 HTML/CSS/SVG，且无外部依赖', () => {
  const { scene, dtcg } = makeSampleScene();
  const code = compileSceneToCode(scene, { dtcgTokens: dtcg });
  assert.match(code, /<!DOCTYPE html>/i);
  assert.match(code, /--zw-dtcg-color-primary:\s*#2C6E69/i);
  assert.match(code, /data-zw-node="n_title"/);
  assert.match(code, /data-zw-node="n_cta"/);
  assert.match(code, /data-zw-node="n_badge_svg"/);
  assert.match(code, /把流程交还造物/);
  assert.match(code, /<svg\b/i);
  assert.doesNotMatch(code, /https?:\/\//i, '编译产物必须 100% 离线，禁止外链');
});

test('VCS-02: Direct Manipulation 画布微调 -> 代码重编译 -> 手改明文 HTML 双向同步回画布（Round-Trip Sync）', () => {
  const { scene, dtcg } = makeSampleScene();

  // 1) 画布直接拖拽与文本内联修改
  const moved = applyDirectManipulation(scene, {
    nodeId: 'n_title',
    patch: { x: 120, y: 96, text: '流程归造物，创意归你' },
  });
  assert.equal(moved.nodes.find((n) => n.id === 'n_title').x, 120);
  assert.equal(moved.nodes.find((n) => n.id === 'n_title').text, '流程归造物，创意归你');
  // 原场景不可变
  assert.equal(scene.nodes.find((n) => n.id === 'n_title').x, 64);

  // 2) 编译为明文 HTML 代码
  const compiled = compileSceneToCode(moved, { dtcgTokens: dtcg });
  assert.match(compiled, /left:\s*120px/);
  assert.match(compiled, /top:\s*96px/);
  assert.match(compiled, /流程归造物，创意归你/);

  // 3) 模拟开发者/设计师在代码编辑器中直接手改 HTML 里的按钮文案与位置
  const handEdited = compiled
    .replace('立即体验', '免费开始创作')
    .replace('left:64px;top:200px', 'left:88px;top:240px');

  // 4) 双向解析回场景图 AST：手改结果精准反映在图层节点上
  const parsed = parseCodeToScene(handEdited);
  assert.equal(parsed.ok, true, `代码反向解析失败: ${(parsed.errors || []).join('; ')}`);
  const cta = parsed.scene.nodes.find((n) => n.id === 'n_cta');
  assert.ok(cta);
  assert.equal(cta.text, '免费开始创作');
  assert.equal(cta.x, 88);
  assert.equal(cta.y, 240);
  // 未手改的节点与 SVG 完整保留
  assert.equal(parsed.scene.nodes.find((n) => n.id === 'n_title').text, '流程归造物，创意归你');
  assert.match(parsed.scene.nodes.find((n) => n.id === 'n_badge_svg').svgContent, /<circle/);
});

test('VCS-03: 对话指令微调走同一 AST 路径并保留完整结构', () => {
  const { scene } = makeSampleScene();
  const res = applyDesignCommand(scene, {
    nodeId: 'n_cta',
    instruction: '圆角更柔和，放大字号，改用强调色',
  });
  assert.equal(res.ok, true);
  const cta = res.scene.nodes.find((n) => n.id === 'n_cta');
  assert.ok(cta.style.borderRadius > 10, '圆角应更柔和');
  assert.ok(cta.style.fontSize > 15, '字号应放大');
  assert.equal(cta.style.background, '{color.accent}', '应绑定到 DTCG 强调色令牌而非硬编码色值');
});
