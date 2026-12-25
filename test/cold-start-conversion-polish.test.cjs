'use strict';

/**
 * 冷启动转化收口微调回归测试：
 * 1. 窄栏「（推荐）」防单字折行（white-space: nowrap + flex-shrink: 0）
 * 2. 5 秒一键反馈 / 提需求直通车（URL 预填版本/平台/模块 + 脱敏 + UI-DRC + 多入口接线）
 * 3. 中英文 README 品牌自主铁律（首屏/卖点零第三方招牌）与 10 秒下载转化漏斗（零日文/零公益站词汇）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');

test('CS-01：窄栏（推荐）标签禁止单字折行', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/styles/director-chat.css'), 'utf8');
  const m = css.match(/\.zw-ask-row-rec\s*\{([^}]*)\}/);
  assert.ok(m, '应存在 .zw-ask-row-rec 样式规则');
  assert.match(m[1], /white-space\s*:\s*nowrap/);
  assert.match(m[1], /flex-shrink\s*:\s*0/);
});

test('CS-02：diagnostics.js 预填 GitHub Issue 链接并彻底脱敏', async () => {
  const mod = await import(pathToFileURL(path.join(ROOT, 'src/utils/diagnostics.js')).href);
  assert.equal(mod.resolveAppVersion({ appVersion: '0.0.8' }), '0.0.8');
  assert.equal(mod.resolveAppVersion({ version: 'v0.0.8' }), '0.0.8');
  assert.equal(mod.resolveAppVersion({}), '0.0.8');

  assert.equal(mod.detectFeedbackPlatform({ platform: 'Win32', userAgent: '' }), 'Windows');
  assert.equal(mod.detectFeedbackPlatform({ platform: 'MacIntel', userAgent: '' }), 'macOS');
  assert.equal(mod.detectFeedbackPlatform({ platform: 'Linux x86_64', userAgent: '' }), 'Linux');

  const bugUrl = mod.buildFeedbackIssueUrl({
    appState: {
      appVersion: '0.0.8',
      ffmpeg: { ok: true },
      slotBindings: { llm: { providerId: 'openai', modelId: 'gpt-4o' } },
    },
    area: 'design-studio',
    errorText: 'Error with sk-1234567890abcdef and Bearer secret_tok_99999 at C:\\Users\\alice\\demo',
    kind: 'bug',
  });
  const parsedBug = new URL(bugUrl);
  assert.equal(parsedBug.origin + parsedBug.pathname, 'https://github.com/wqe1212/zaowu/issues/new');
  assert.equal(parsedBug.searchParams.get('labels'), 'bug');
  assert.match(parsedBug.searchParams.get('title'), /v0\.0\.8/);
  assert.match(parsedBug.searchParams.get('title'), /设计工作室/);
  const body = parsedBug.searchParams.get('body');
  assert.match(body, /\*\*应用版本\*\*: 0\.0\.8/);
  assert.match(body, /\*\*问题模块\*\*: design-studio/);
  assert.match(body, /\[REDACTED_KEY\]/);
  assert.match(body, /\[REDACTED_TOKEN\]/);
  assert.match(body, /C:\\Users\\<user>/);
  assert.doesNotMatch(body, /sk-1234567890abcdef|secret_tok_99999|Users\\alice/);

  const featUrl = mod.buildFeedbackIssueUrl({
    appState: { appVersion: '0.0.8' },
    area: 'director',
    kind: 'feature',
  });
  const parsedFeat = new URL(featUrl);
  assert.equal(parsedFeat.searchParams.get('labels'), 'enhancement');
  assert.match(parsedFeat.searchParams.get('title'), /\[建议\]\[v0\.0\.8\]/);
});

test('CS-03：FeedbackTrigger 严守 UI-DRC 且全部持久/错误入口已接线', () => {
  const triggerSrc = fs.readFileSync(path.join(ROOT, 'src/components/FeedbackTrigger.jsx'), 'utf8');
  assert.doesNotMatch(triggerSrc, /<\s*(select|option)\b/i, '严禁使用原生 select/option');
  assert.doesNotMatch(triggerSrc, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(/, '严禁硬编码颜色值');
  assert.doesNotMatch(triggerSrc, /zIndex\s*:/, '严禁内联魔数 zIndex');
  assert.doesNotMatch(triggerSrc, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u, '严禁出现 Emoji 字面量');
  assert.match(triggerSrc, /ZwPopover/);
  assert.match(triggerSrc, /openFeedbackIssue/);
  assert.match(triggerSrc, /copyDiagnosticsText/);

  const cssSrc = fs.readFileSync(path.join(ROOT, 'src/styles/app.css'), 'utf8');
  const fbCss = cssSrc.slice(cssSrc.indexOf('.zw-sb-feedback-row'));
  assert.ok(fbCss.length > 0);
  assert.doesNotMatch(fbCss, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(/, '反馈样式严禁硬编码颜色');

  const sidebarSrc = fs.readFileSync(path.join(ROOT, 'src/components/Sidebar.jsx'), 'utf8');
  assert.match(sidebarSrc, /variant="rail"/);
  assert.match(sidebarSrc, /variant="sidebar-foot"/);
  const railSlice = sidebarSrc.slice(sidebarSrc.indexOf('zw-sb-rail'), sidebarSrc.indexOf('zw-sb-body'));
  assert.ok(railSlice.indexOf('variant="rail"') < railSlice.indexOf("onOpenSettings?.('general')"), '收起态反馈按钮必须位于设置按钮上方');

  const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8');
  assert.match(appSrc, /variant="topbar"/);

  const directorCardSrc = fs.readFileSync(path.join(ROOT, 'src/components/DirectorGuidedCards.jsx'), 'utf8');
  assert.match(directorCardSrc, /data-testid="director-error-feedback"/);
  assert.match(directorCardSrc, /data-testid="director-error-copy-diag"/);

  const wfCardSrc = fs.readFileSync(path.join(ROOT, 'src/components/WorkflowErrorRecoveryCard.jsx'), 'utf8');
  assert.match(wfCardSrc, /data-testid="workflow-error-feedback"/);
  assert.match(wfCardSrc, /data-testid="workflow-error-copy-diag"/);

  const dsSrc = fs.readFileSync(path.join(ROOT, 'src/components/DesignStudioPanel.jsx'), 'utf8');
  assert.match(dsSrc, /data-testid="ds-error-feedback"/);

  const aboutSrc = fs.readFileSync(path.join(ROOT, 'src/components/settings/AboutGiftPage.jsx'), 'utf8');
  assert.doesNotMatch(aboutSrc, /'0\.0\.2'/, 'AboutGiftPage 不应残留旧版本号 0.0.2');
  assert.match(aboutSrc, /data-testid="about-feedback-btn"/);
});

test('CS-04：中英文 README 严守品牌自主铁律并焊死 10 秒下载漏斗', () => {
  const thirdPartyNames = ['UI UX Pro Max', 'OpenUI', 'OpenDesign', 'OpenTV', 'HyperFrames', 'awesome-design-md'];
  const downloadArtifacts = [
    'ZaoWu-0.0.8-x64-Portable.exe',
    'ZaoWu-0.0.8-x64-Setup.exe',
    'ZaoWu-0.0.8-arm64.dmg',
    'ZaoWu-0.0.8-x64.dmg',
    'ZaoWu-0.0.8-x86_64.AppImage',
    'SHA256SUMS.txt',
  ];

  const cases = [
    { file: 'README.md', ackHeading: '## 开源致谢与参考来源', smartScreen: /更多信息\s*→\s*仍要运行/, replay: /样例回放/, reply24h: /24\s*小时/ },
    { file: 'README.en.md', ackHeading: '## Acknowledgments & Inspirations', smartScreen: /More info\s*->\s*Run anyway/, replay: /Showcase Replay/, reply24h: /24\s*hours/ },
  ];

  for (const c of cases) {
    const md = fs.readFileSync(path.join(ROOT, c.file), 'utf8');
    const ackIdx = md.indexOf(c.ackHeading);
    assert.ok(ackIdx > 0, `${c.file} 必须保留底部致谢章节：${c.ackHeading}`);

    const heroAndBody = md.slice(0, ackIdx);
    const ackSection = md.slice(ackIdx);

    for (const name of thirdPartyNames) {
      const re = new RegExp(name.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&'), 'i');
      assert.doesNotMatch(heroAndBody, re, `${c.file} 首屏及卖点区严禁出现外部第三方项目名：${name}`);
      assert.match(ackSection, re, `${c.file} 底部致谢区必须保留合规署名：${name}`);
    }

    for (const asset of downloadArtifacts) {
      assert.ok(heroAndBody.includes(`https://github.com/wqe1212/zaowu/releases/latest/download/${asset}`), `${c.file} 缺少下载直链：${asset}`);
    }

    assert.match(heroAndBody, c.smartScreen, `${c.file} 缺少 SmartScreen 放行指引`);
    assert.match(heroAndBody, c.replay, `${c.file} 缺少零密钥样例体验说明`);
    assert.match(heroAndBody, c.reply24h, `${c.file} 缺少 24 小时响应承诺`);
    assert.doesNotMatch(md, /[\u3040-\u30ff]/, `${c.file} 严禁包含任何日文假名`);
    assert.doesNotMatch(md, /公益站|公益/, `${c.file} 严禁出现公益站相关词汇`);
  }
});
