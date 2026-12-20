'use strict';
/**
 * 升级老用户首屏场景画廊入口防回归测试：
 * 旧版 0.0.5 数据升级后（缺少 uiPrefs 或旧 uiPrefs.onboarded=true），
 * 老用户首屏必须可见显眼的 6 场景画廊入口，同时旧项目/旧偏好零丢失。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { normalizeUiPrefs, defaultUiPrefs } = require('../shared/ui-presets.cjs');
const { loadRawConfig } = require('../electron/services/config-store.cjs');

test('旧配置缺少 uiPrefs 时按新用户默认自动进画廊（onboarded=false）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-legacy-cfg-nouiprefs-'));
  const cfgPath = path.join(tmp, 'zaowu-config.json');
  const legacy = {
    provider: { id: 'deepseek', baseUrl: '', apiProtocol: 'auto' },
    slots: {},
    localDetection: { enabled: true },
    customWorkflowDir: '',
    ffmpegPath: '',
  };
  const rawText = JSON.stringify(legacy);
  fs.writeFileSync(cfgPath, rawText, 'utf8');

  const cfg = loadRawConfig(cfgPath);
  assert.equal(cfg.uiPrefs.onboarded, false);
  assert.deepEqual(cfg.uiPrefs, defaultUiPrefs());
  // 读取旧配置不得改写字库
  assert.equal(fs.readFileSync(cfgPath, 'utf8'), rawText);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('旧版已写入 uiPrefs.onboarded=true 时保留旧工作台偏好原样不丢', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-legacy-cfg-prefs-'));
  const cfgPath = path.join(tmp, 'zaowu-config.json');
  const legacy = {
    provider: { id: 'deepseek', baseUrl: '', apiProtocol: 'auto' },
    slots: {},
    uiPrefs: {
      language: 'en-US',
      tier: 'lite',
      onboarded: true,
      muteHints: true,
      blocks: { expertCanvas: false, infiniteCanvas: false },
      themePrefs: { mode: 'dark', accent: '#E11D48', fontSize: 'large' },
      agentPrefs: { chatMode: 'plan', permissionMode: 'ask' },
      userProfile: { name: '老用户', role: '编导', globalRules: '先审校再发布' },
      ideLayout: { startupView: 'new', sidebarOpen: true, leftWidth: 300 },
    },
  };
  const rawText = JSON.stringify(legacy);
  fs.writeFileSync(cfgPath, rawText, 'utf8');

  const cfg = loadRawConfig(cfgPath);
  const prefs = cfg.uiPrefs;
  assert.equal(prefs.onboarded, true);
  assert.equal(prefs.language, 'en-US');
  assert.equal(prefs.tier, 'lite');
  assert.equal(prefs.muteHints, true);
  assert.equal(prefs.blocks.expertCanvas, false);
  assert.equal(prefs.blocks.infiniteCanvas, false);
  assert.equal(prefs.themePrefs.mode, 'dark');
  assert.equal(prefs.themePrefs.accent, '#E11D48');
  assert.equal(prefs.themePrefs.fontSize, 'large');
  assert.equal(prefs.agentPrefs.chatMode, 'plan');
  assert.equal(prefs.agentPrefs.permissionMode, 'ask');
  assert.equal(prefs.userProfile.name, '老用户');
  assert.equal(prefs.userProfile.role, '编导');
  assert.equal(prefs.userProfile.globalRules, '先审校再发布');
  assert.equal(prefs.ideLayout.startupView, 'new');
  assert.equal(prefs.ideLayout.sidebarOpen, true);
  assert.equal(prefs.ideLayout.leftWidth, 300);
  assert.equal(fs.readFileSync(cfgPath, 'utf8'), rawText);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('normalizeUiPrefs 合并旧偏好时不覆盖无关字段', () => {
  const merged = normalizeUiPrefs(
    { onboarded: true, tier: 'pro', language: 'zh-CN', themePrefs: { mode: 'light' } },
    { onboarded: true },
  );
  assert.equal(merged.onboarded, true);
  assert.equal(merged.tier, 'pro');
  assert.equal(merged.language, 'zh-CN');
  assert.equal(merged.themePrefs.mode, 'light');
});

test('极简主页首屏含显眼的 6 场景画廊入口，点击走同一 OnboardingStudio 画廊', () => {
  const director = fs.readFileSync(path.join(ROOT, 'src', 'components', 'DirectorPanel.jsx'), 'utf8');
  assert.match(director, /data-testid="hero-open-gallery-btn"/);
  assert.match(director, /onClick=\{\(\) => onOpenFirstRun\(\)\}[\s\S]{0,80}data-testid="hero-open-gallery-btn"/);
  assert.ok(director.includes('一键做视频'));
  assert.ok(director.includes('6 大商业场景画廊'));
});

test('App 顶栏收束为简洁 4 项互斥导航，常驻「做视频」按钮直达场景画廊', () => {
  const app = fs.readFileSync(path.join(ROOT, 'src', 'App.jsx'), 'utf8');
  assert.match(app, /data-testid="top-open-gallery-btn"/);
  assert.match(app, /data-testid="top-open-gallery-btn"[\s\S]{0,200}openOnboardingStudio\(\)/);
  assert.match(app, /data-testid="top-more-tools-btn"/);
  // 旧数据升级：uiPrefs 缺失归一化后 onboarded=false → 自动打开画廊；onboarded=true 走显眼入口卡
  assert.match(app, /if \(!st\.uiPrefs\.onboarded\) \{[\s\S]{0,140}setStudioEntry\(\{ mode: 'gallery', sceneId: '' \}\);/);
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles', 'v3.css'), 'utf8');
  assert.ok(css.includes('.zw-hero-gallery-entry'));
  assert.ok(css.includes('.zw-tbtn.is-gallery'));
});

test('画廊仍是一屏 6 场景，点场景直达主画布', () => {
  const studio = fs.readFileSync(path.join(ROOT, 'src', 'components', 'OnboardingStudio.jsx'), 'utf8');
  const { ONBOARDING_SCENES } = require('../shared/onboarding-scenes.cjs');
  assert.equal(ONBOARDING_SCENES.length, 6);
  assert.equal(new Set(ONBOARDING_SCENES.map((s) => s.id)).size, 6);
  assert.ok(studio.includes('data-testid="scene-gallery"'));
  assert.ok(studio.includes('data-testid={`scene-card-${item.id}`}'));
  assert.match(studio, /onClick=\{\(\) => enterScene\(item\.id\)\}/);
  assert.match(studio, /setView\('studio'\)/);
});
