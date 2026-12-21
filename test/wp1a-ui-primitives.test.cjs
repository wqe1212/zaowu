'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

test('WP-1A-01：UI 原语库文件齐全、使用 Radix Portal + collisionPadding 且零原生 select/硬编码色', () => {
  const uiFiles = [
    'src/components/ui/ZwSelect.jsx',
    'src/components/ui/ZwModelPicker.jsx',
    'src/components/ui/ZwPopover.jsx',
    'src/components/ui/ZwMenu.jsx',
    'src/components/ui/ui-primitives.css',
    'src/components/ui/index.js',
  ];
  for (const rel of uiFiles) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `缺少文件 ${rel}`);
    const content = fs.readFileSync(abs, 'utf8');
    assert.doesNotMatch(content, /<select\b|<option\b/, `${rel} 严禁包含原生 select/option`);
    assert.doesNotMatch(content, /#[0-9a-fA-F]{3,8}\b/, `${rel} 严禁硬编码 Hex 色值`);
    assert.doesNotMatch(content, /\brgba?\s*\(/i, `${rel} 严禁硬编码 rgb/rgba 色值`);
  }

  const selectSrc = fs.readFileSync(path.join(ROOT, 'src/components/ui/ZwSelect.jsx'), 'utf8');
  assert.match(selectSrc, /Select\.Portal/, 'ZwSelect 必须走 Radix Portal 防止 container-type 裁切');
  assert.match(selectSrc, /collisionPadding/, 'ZwSelect 必须配置 collisionPadding 防视口越界');
  assert.match(selectSrc, /EMPTY_SENTINEL/, 'ZwSelect 必须透明处理空字符串 value');

  const pickerSrc = fs.readFileSync(path.join(ROOT, 'src/components/ui/ZwModelPicker.jsx'), 'utf8');
  assert.match(pickerSrc, /Popover\.Portal/, 'ZwModelPicker 必须走 Portal');
  assert.match(pickerSrc, /role="listbox"/, 'ZwModelPicker 必须暴露 listbox 角色');

  const menuSrc = fs.readFileSync(path.join(ROOT, 'src/components/ui/ZwMenu.jsx'), 'utf8');
  assert.match(menuSrc, /anchorPoint/, 'ZwMenu 必须支持坐标点右键菜单防越界模式');
});

test('WP-1A-02：tokens.css 包含统一 --z-* 分层令牌与时间线/长文语义变量', () => {
  const tokensCss = fs.readFileSync(path.join(ROOT, 'src/styles/tokens.css'), 'utf8');
  for (const v of [
    '--z-canvas-dock',
    '--z-canvas-prompt',
    '--z-timeline',
    '--z-modal',
    '--z-popover',
    '--z-menu',
    '--z-select',
    '--k-video-border',
    '--k-compose-border',
    '--k-tts-border',
    '--lf-backdrop',
    '--shadow-up',
  ]) {
    assert.ok(tokensCss.includes(v), `tokens.css 缺少令牌 ${v}`);
  }
});

test('WP-1A-03：electron/main.cjs 完成标题栏底色同步、ACP 透传、真渲染导出与外部接力绑定接线', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /win\.setBackgroundColor\(overlay\.color\)/, '切主题必须同步 win.setBackgroundColor');
  assert.doesNotMatch(mainSrc, /if\s*\(!rt\s*\|\|\s*rt\.providerType\s*===\s*'acp'\)\s*return\s*null/, '不得在设计工作室拦杀 ACP 轨道');
  assert.match(mainSrc, /capturePngBuffer:/, 'createDesignStudioService 必须接入 capturePngBuffer');
  assert.match(mainSrc, /captureAnimationFrames,/, 'createDesignStudioService 必须接入 captureAnimationFrames');
  assert.match(mainSrc, /onBindCardAsset:/, 'createExternalHandoffService 必须接入 onBindCardAsset');
});

test('WP-1A-04：useAppearance 主题切换在 system 模式下按实际解析主题翻转', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/hooks/useAppearance.js'), 'utf8');
  assert.match(src, /currentResolved/, 'handleToggleTheme 需按解析后的实际明暗翻转');
});
