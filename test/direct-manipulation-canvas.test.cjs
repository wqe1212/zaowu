'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const CANVAS_PATH = path.join(ROOT, 'src/components/design/DirectManipulationCanvas.jsx');

test('DM-01: DirectManipulationCanvas 存在、接线 visual-code-sync 与 DTCG 令牌，且严守零硬编码色值与零 Emoji 铁律', () => {
  assert.ok(fs.existsSync(CANVAS_PATH), '缺少 src/components/design/DirectManipulationCanvas.jsx');
  const src = fs.readFileSync(CANVAS_PATH, 'utf8');

  // 必须接入 visual-code-sync 与 dtcg-tokens
  assert.match(src, /visual-code-sync\.cjs/);
  assert.match(src, /compileSceneToCode/);
  assert.match(src, /parseCodeToScene/);
  assert.match(src, /applyDirectManipulation/);
  assert.match(src, /applyDesignCommand/);

  // 必须具备画布拖拽操控、内联文本编辑与按需切换的双向代码同步视图
  assert.match(src, /onPointerDown/);
  assert.match(src, /onDoubleClick|contentEditable|editingText/);
  assert.match(src, /codeDrawerOpen|showCode|codeOpen/);

  // 严守 BRAND-PHILOSOPHY 与 m1-security-design 零硬编码色值与零 Emoji 红线
  assert.doesNotMatch(src, /#[0-9a-fA-F]{3,8}\b/, '组件禁止硬编码十六进制色值');
  assert.doesNotMatch(src, /\brgba?\s*\(/i, '组件禁止硬编码 rgb/rgba 色值');
  const emojiRe = /[\u2600-\u27BF\u2B00-\u2BFF\u{1F000}-\u{1FAFF}]/gu;
  assert.equal(src.match(emojiRe), null, '组件禁止出现任何 Emoji');
});
