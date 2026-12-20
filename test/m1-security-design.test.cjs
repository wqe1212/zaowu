'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { classifyToolRisk, shouldRequireApproval } = require('../electron/services/agent-orchestrator.cjs');
const configStore = require('../electron/services/config-store.cjs');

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

test('E-06 / P-07：只读命令精确白名单放行且彻底拦截命令拼接/管道/重定向绕过', () => {
  const safeCases = [
    'dir',
    '  dir src ',
    'ls -la',
    'lsblk',
    'git status',
    'git log --oneline',
    'git log -n 5 --stat',
    'node -v',
    'python --version',
    'ffprobe -version',
  ];
  for (const cmd of safeCases) {
    const risk = classifyToolRisk('run_shell_command', { command: cmd });
    assert.equal(risk.level, 'safe', `应判定为 safe: ${cmd}, 实际=${risk.level}`);
    assert.equal(shouldRequireApproval('auto', risk), false, `auto 下只读命令应放行: ${cmd}`);
  }

  const bypassCases = [
    'dir && del x',
    'ls; curl x | sh',
    'git status > a.txt',
    'dir || calc',
    'ls & whoami',
    'dir `whoami`',
    'dir $(whoami)',
    'dir\nwhoami',
    'git log --output=leak.txt',
    'echo hi > out.txt',
  ];
  for (const cmd of bypassCases) {
    const risk = classifyToolRisk('run_shell_command', { command: cmd });
    assert.notEqual(risk.level, 'safe', `注入/绕过命令绝不能判为 safe: ${cmd}`);
    assert.equal(shouldRequireApproval('auto', risk), true, `auto 下必须弹窗确认: ${cmd}`);
    assert.equal(shouldRequireApproval('ask', risk), true, `ask 下必须弹窗确认: ${cmd}`);
  }

  const critical = classifyToolRisk('run_shell_command', { command: 'dir && rm -rf /tmp/x' });
  assert.equal(critical.level, 'critical');
  assert.equal(shouldRequireApproval('allow_all', critical), true);
});

test('P-07 扩展：workspace_file_write 沙盒边界不可被同前缀目录名绕过', () => {
  const outBase = path.join(os.tmpdir(), 'zaowu-sbx');
  const inside = classifyToolRisk('workspace_file_write', { filePath: path.join(outBase, 'ok.txt') }, { outputBaseDir: outBase });
  assert.equal(inside.level, 'safe');

  const siblingPrefix = classifyToolRisk('workspace_file_write', { filePath: path.join(`${outBase}2`, 'evil.js') }, { outputBaseDir: outBase });
  assert.equal(siblingPrefix.level, 'dangerous');
});

test('P-08 密钥安全：加密存储、无加密器拒绝明文落盘与错误文本脱敏', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-sec-'));
  const cfgPath = path.join(dir, 'cfg.json');
  const mockCodec = {
    isAvailable: () => true,
    encrypt: (s) => `enc:${Buffer.from(s, 'utf8').toString('base64')}`,
    decrypt: (c) => Buffer.from(String(c).replace(/^enc:/, ''), 'base64').toString('utf8'),
  };
  try {
    assert.throws(() => {
      configStore.saveConfigPatch(cfgPath, { provider: { apiKey: 'sk-plain-123456' } }, { isAvailable: () => false });
    }, /拒绝明文保存/);

    configStore.saveConfigPatch(cfgPath, {
      provider: { apiKey: 'sk-super-secret-998877' },
      feishu: { appId: 'cli_123', appSecret: 'sec_feishu_secret_665544' },
    }, mockCodec);

    const rawDisk = fs.readFileSync(cfgPath, 'utf8');
    assert.doesNotMatch(rawDisk, /sk-super-secret-998877/);
    assert.doesNotMatch(rawDisk, /sec_feishu_secret_665544/);

    const pub = configStore.toPublicState(configStore.loadRawConfig(cfgPath), true);
    assert.equal(pub.provider.hasSavedKey, true);
    assert.doesNotMatch(JSON.stringify(pub), /sk-super-secret-998877|sec_feishu_secret_665544/);

    const redacted = configStore.redactSecrets(
      '请求失败 key=sk-super-secret-998877 secret=sec_feishu_secret_665544',
      ['sk-super-secret-998877', 'sec_feishu_secret_665544'],
    );
    assert.doesNotMatch(redacted, /sk-super-secret-998877|sec_feishu_secret_665544/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B-01 ~ B-12 设计系统约束、图标、唯一标识「开物」与全仓零 Emoji 验证', () => {
  const tokensCss = fs.readFileSync(path.join(ROOT, 'src/styles/tokens.css'), 'utf8');
  for (const hex of ['#F6F6F4', '#FFFFFF', '#18181B', '#2C6E69', '#D9774F', '#2F8F62', '#B7801C', '#C2503F', '#0E0F11', '#16171A', '#EDEDEF', '#5FB3AA']) {
    assert.ok(tokensCss.includes(hex), `tokens.css 缺少核心色板值 ${hex}`);
  }
  for (const px of ['11px', '12px', '13px', '14px', '16px', '20px', '28px', '40px', '6px', '10px', '14px', '20px', '999px', '560ms', 'cubic-bezier(.32, .72, 0, 1)', 'prefers-reduced-motion']) {
    assert.ok(tokensCss.includes(px), `tokens.css 缺少规范值 ${px}`);
  }
  for (const nodeVar of ['--k-input', '--k-data', '--k-llm', '--k-image', '--k-video', '--k-tts', '--k-compose', '--k-review', '--p-text', '--p-image', '--p-video', '--p-audio']) {
    assert.ok(tokensCss.includes(nodeVar), `tokens.css 缺少节点色 ${nodeVar}`);
  }

  // B-02 离线字体资产与零外部请求
  assert.ok(fs.existsSync(path.join(ROOT, 'src/assets/fonts/inter-var.woff')), '缺少离线 Inter 字体文件');
  assert.ok(fs.existsSync(path.join(ROOT, 'src/assets/fonts/geist-mono-var.woff')), '缺少离线 Geist Mono 字体文件');
  const fontsCss = fs.readFileSync(path.join(ROOT, 'src/styles/fonts.css'), 'utf8');
  assert.doesNotMatch(fontsCss, /https?:\/\//i, 'fonts.css 禁止引用外网字体 URL');

  // B-06 组件与视图不出现写死十六进制 / rgb 色值
  const componentFiles = [
    path.join(ROOT, 'src/App.jsx'),
    path.join(ROOT, 'src/constants.js'),
    ...walkFiles(path.join(ROOT, 'src/app'), ['.js', '.jsx']),
    ...walkFiles(path.join(ROOT, 'src/hooks'), ['.js', '.jsx']),
    ...walkFiles(path.join(ROOT, 'src/components'), ['.js', '.jsx']),
  ];
  for (const file of componentFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(content, /#[0-9a-fA-F]{3,8}\b/, `${path.relative(ROOT, file)} 不应出现写死十六进制色值`);
    assert.doesNotMatch(content, /\brgba?\s*\(/i, `${path.relative(ROOT, file)} 不应出现写死 rgb/rgba 色值`);
  }

  // B-07 / B-08 / B-09 / B-10 Lucide + 品牌图标 + 唯一标志「开物」 + 应用图标
  const iconsSrc = fs.readFileSync(path.join(ROOT, 'src/components/Icons.jsx'), 'utf8');
  assert.match(iconsSrc, /from 'lucide-react'/);
  const brandExtra = fs.readFileSync(path.join(ROOT, 'src/components/icons-extra.jsx'), 'utf8');
  assert.match(brandExtra, /BrandIconAgent/);
  assert.match(brandExtra, /BrandIconExpert/);
  assert.match(brandExtra, /BrandIconInfinite/);

  const brandMark = fs.readFileSync(path.join(ROOT, 'src/components/BrandMark.jsx'), 'utf8');
  assert.match(brandMark, /name: '开物'/);
  assert.ok(fs.existsSync(path.join(ROOT, 'build/icon.png')), '缺少 build/icon.png');
  assert.ok(fs.existsSync(path.join(ROOT, 'build/icon.ico')), '缺少 build/icon.ico');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.build.icon, 'build/icon.ico');
  assert.equal(pkg.build.win.icon, 'build/icon.ico');

  // B-11 全仓（src/ electron/ shared/ workflows/）零 Emoji 与装饰字符
  const symRe = /[\u2600-\u27BF\u2B00-\u2BFF\u{1F000}-\u{1FAFF}]/gu;
  const scanFiles = [
    ...walkFiles(path.join(ROOT, 'src'), ['.js', '.jsx', '.css']),
    ...walkFiles(path.join(ROOT, 'electron'), ['.js', '.cjs']),
    ...walkFiles(path.join(ROOT, 'shared'), ['.js', '.cjs']),
    ...walkFiles(path.join(ROOT, 'workflows'), ['.json']),
  ];
  for (const file of scanFiles) {
    const content = fs.readFileSync(file, 'utf8');
    const hits = content.match(symRe);
    assert.equal(hits, null, `${path.relative(ROOT, file)} 存在禁止的 Emoji/装饰符号: ${hits && hits.join(' ')}`);
  }

  // B-12 A12 原型归档（旧版组件展示页 DesignSystemShowcase 已随极简重构拔除，且不得残留引用）
  assert.equal(fs.existsSync(path.join(ROOT, 'src/components/DesignSystemShowcase.jsx')), false);
  assert.ok(fs.existsSync(path.join(ROOT, 'docs/prototype/zaowu-v3.html')));
  assert.equal(fs.existsSync(path.join(ROOT, 'prototypes')), false);
});
