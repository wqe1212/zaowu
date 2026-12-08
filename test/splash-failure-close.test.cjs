'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { buildSplashHtml } = require('../electron/splash-html.cjs');

const ROOT = path.join(__dirname, '..');

function extractSplashScript(html) {
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, '启动加载窗应内联失败切换脚本');
  return match[1];
}

function createFakeDocument() {
  const ids = ['zw-bar', 'zw-err', 'zw-close', 'zw-status'];
  const els = {};
  for (const id of ids) els[id] = { style: {}, textContent: '', className: '' };
  return { els, document: { getElementById: (id) => els[id] || null } };
}

test('启动加载窗：关闭按钮默认隐藏且不参与窗口拖拽', () => {
  const html = buildSplashHtml();
  assert.match(html, /id="zw-close"/, '应提供失败态关闭按钮');
  assert.match(html, /class="zw-close"/, '关闭按钮默认不带 show 类，保持隐藏');
  assert.match(html, /onclick="window\.close\(\)"/, '关闭按钮点击后关闭加载窗');
  assert.match(html, /\.zw-close\{[^}]*display:none/, '关闭按钮默认 display:none');
  assert.match(html, /\.zw-close\{[^}]*webkit-app-region:no-drag/, '关闭按钮不能继承父级拖拽区域');
  assert.match(html, /\.zw-close\.show\{[^}]*display:inline-flex/, '失败态显示关闭按钮');
  assert.match(html, /id="zw-bar"/, '加载进度条应可被失败态隐藏');
});

test('启动加载窗：失败切换停进度条、给人话提示并显示关闭按钮', () => {
  const html = buildSplashHtml();
  const { els, document } = createFakeDocument();
  const context = { window: {}, document };
  vm.runInNewContext(extractSplashScript(html), context, { timeout: 1000 });
  assert.equal(typeof context.window.__zwShowFailure, 'function', '应暴露失败切换入口');
  assert.notEqual(els['zw-bar'].style.display, 'none', '初始进度条可见');

  context.window.__zwShowFailure('工作台没能加载完成（ERR_FILE_NOT_FOUND）。');

  assert.equal(els['zw-bar'].style.display, 'none', '失败后停止显示进度条动画');
  assert.equal(els['zw-err'].style.display, 'block', '失败后显示错误说明');
  assert.match(els['zw-err'].textContent, /ERR_FILE_NOT_FOUND/, '失败原因应透传给用户');
  assert.match(els['zw-status'].textContent, /可以安全关闭/, '状态文案应人话化');
  assert.match(els['zw-close'].className, /\bshow\b/, '失败后显示关闭退出按钮');
});

test('启动加载窗：缺少具体错误描述时仍给出可关闭的兜底提示', () => {
  const html = buildSplashHtml({ dark: true });
  const { els, document } = createFakeDocument();
  const context = { window: {}, document };
  vm.runInNewContext(extractSplashScript(html), context, { timeout: 1000 });
  context.window.__zwShowFailure('');
  assert.match(els['zw-err'].textContent, /重新打开造物/, '空原因也要给出兜底指引');
  assert.match(els['zw-close'].className, /\bshow\b/);
});

test('主进程：did-fail-load 仅处理主框架并调用失败切换；就绪前关闭加载窗会退出应用', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'main.cjs'), 'utf8');
  assert.match(src, /if \(!isMainFrame\) return;/, '子框架加载失败不应误伤启动窗');
  assert.match(src, /__zwShowFailure/, '主框架失败应调用加载窗失败切换');
  assert.match(src, /splash\.once\('closed'[\s\S]*?if \(mainWindowReady\) return;[\s\S]*?app\.quit\(\)/, '就绪前关闭加载窗应退出应用');
  assert.match(src, /mainWindow\.once\('ready-to-show'[\s\S]*?mainWindowReady = true;/, '主窗口就绪后不再触发退出保护');
  assert.doesNotMatch(src, /function buildSplashHtml/, '启动窗 HTML 已拆到独立模块，主进程不再内联重复实现');
});
