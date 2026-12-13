'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const JSZip = require('jszip');

const ROOT = path.resolve(__dirname, '..');
const plan = require('../shared/onboarding-plan.cjs');
const { explainError } = require('../shared/error-explain.cjs');
const onboarding = require('../electron/services/onboarding.cjs');
const sopHistory = require('../electron/services/sop-history.cjs');
const { exportDeliveryPackage, verifyChecksums } = require('../electron/services/delivery-package.cjs');
const schema = require('../shared/sop-schema.cjs');

const TEMPLATE_PATH = path.join(ROOT, 'workflows', 'emotion-short-30s.sop.json');
const FORBIDDEN = [
  ['psa', 'short', 'classic'].join('-'),
  '公益' + '影像' + '档案' + '馆',
  ['妈妈', '洗脚'].join('，'),
  ['筷子', '篇'].join(''),
  ['psa', 'archive'].join('-'),
  ['PSA', 'Archive'].join(' '),
];

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.sop-history') continue;
      walkFiles(full, out);
    } else if (/\.(cjs|js|jsx|json|md|html|css)$/i.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

test('向导状态机从第 1 步开始，且只能在 1-3 步之间移动', () => {
  const initial = plan.createOnboardingState();
  assert.equal(initial.step, 1);
  const at3 = plan.nextStep(plan.nextStep(initial));
  assert.equal(at3.step, 3);
  assert.equal(plan.nextStep(at3).step, 3);
  assert.equal(plan.prevStep(plan.prevStep(at3)).step, 1);
  assert.equal(plan.prevStep(initial).step, 1);
  assert.equal(at3.maxStepReached, 3);
});

test('没有 Ollama 也没有 Key 时仍给出两条最低成本路径（绝不报死）', () => {
  const route = plan.decideRoute({ ollamaOnline: false, hasProviderKey: false });
  assert.equal(route.route, 'choose');
  assert.equal(route.ready, false);
  assert.equal(route.options.length, 2);
  assert.equal(route.options[0].id, 'ollama');
  assert.equal(route.options[1].id, 'byok');
  assert.ok(route.options[0].command.includes('ollama pull'));
});

test('Ollama 在线时优先走本机零 API 费用路线', () => {
  const route = plan.decideRoute({ ollamaOnline: true, ollamaModels: ['qwen2.5:7b'], hasProviderKey: false });
  assert.equal(route.route, 'ollama');
  assert.equal(route.ready, true);
  assert.match(route.options[0].detail, /1 个本机模型/);
});

test('只有已保存 Key 时走 BYOK 路线', () => {
  const route = plan.decideRoute({ ollamaOnline: false, hasProviderKey: true, providerName: 'DeepSeek' });
  assert.equal(route.route, 'byok');
  assert.match(route.options[1].detail, /DeepSeek/);
});

test('Ollama 服务在线但 0 模型时不得宣称已就绪', () => {
  const route = plan.decideRoute({ ollamaOnline: true, ollamaModels: [], hasProviderKey: false });
  assert.equal(route.route, 'choose');
  assert.equal(route.ready, false);
  assert.equal(route.options[0].available, false);
  assert.doesNotMatch(route.headline, /Ollama 已就绪/);
  assert.match(route.headline, /还没有可用模型/);
});

test('Ollama 在线但 0 模型且已有 Key 时推荐 BYOK，且只推荐不自动消费', () => {
  const route = plan.decideRoute({
    ollamaOnline: true,
    ollamaModels: [],
    hasProviderKey: true,
    providerName: 'DeepSeek',
  });
  assert.equal(route.route, 'byok');
  assert.equal(route.ready, true);
  assert.equal(route.options[0].available, false);
  assert.equal(route.options[1].available, true);
  assert.match(route.headline, /BYOK/);
  assert.equal(Object.prototype.hasOwnProperty.call(route, 'autoRun'), false);
});

test('summarizeProbe 把主进程探测结果收敛为可展示结构', () => {
  const view = plan.summarizeProbe({
    ollama: { online: true, models: ['a', 'b'], elapsedMs: 12 },
    providers: { hasKey: true, count: 2, activeName: 'DeepSeek' },
  });
  assert.equal(view.ollama.modelCount, 2);
  assert.equal(view.providers.count, 2);
  assert.equal(view.route.route, 'ollama');
});

test('模板查找与已载入判断兼容文件名和 meta.id', () => {
  const item = { fileName: 'emotion-short-30s.sop.json', sop: { meta: { id: 'emotion-short-30s' } } };
  assert.equal(plan.findTemplateItem([item]), item);
  assert.equal(plan.findTemplateItem([{ fileName: 'x.sop.json', sop: { meta: { id: 'other' } } }]), null);
  assert.equal(plan.isTemplateLoaded({ meta: { id: 'emotion-short-30s' } }, ''), true);
  assert.equal(plan.isTemplateLoaded({ meta: { id: 'other' } }, 'C:\\x\\emotion-short-30s.sop.json'), true);
  assert.equal(plan.isTemplateLoaded({ meta: { id: 'other' } }, 'C:\\x\\other.sop.json'), false);
});

test('运行态与进度汇总覆盖等待审校、运行、完成和失败', () => {
  assert.equal(plan.deriveRunPhase({ status: 'waiting_review' }), 'waiting_review');
  assert.equal(plan.deriveRunPhase({ status: 'running' }), 'running');
  assert.equal(plan.deriveRunPhase({ status: 'completed' }), 'completed');
  assert.equal(plan.deriveRunPhase({ status: 'error' }), 'error');
  const summary = plan.summarizeRun({
    status: 'running',
    nodeStates: { a: 'completed', b: 'error', c: 'running', d: 'skipped' },
    failedNodeId: 'b',
  });
  assert.equal(summary.done, 2);
  assert.equal(summary.failed, 1);
  assert.equal(summary.percent, 50);
});

test('collectRunArtifacts 只收真实媒体后缀并去重', () => {
  const artifacts = plan.collectRunArtifacts({
    nodeOutputs: {
      n1: { mp4Path: 'C:\\out\\a.mp4', vttPath: 'C:\\out\\a.vtt' },
      n2: { voiceTracks: [{ path: 'C:\\out\\a.mp4' }, { path: 'C:\\out\\b.wav' }], shots: [{ imagePath: 'C:\\out\\c.png' }] },
      n3: { mp4Path: 'not-a-path', shots: [{ videoPath: 'C:\\out\\d.txt' }] },
    },
  });
  assert.deepEqual(artifacts.map((x) => path.basename(x.path)).sort(), ['a.mp4', 'a.vtt', 'b.wav', 'c.png']);
});

test('本机 Ollama 探测成功时读回模型名', async () => {
  const server = http.createServer((req, res) => {
    assert.equal(req.url, '/api/tags');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ models: [{ name: 'qwen2.5:7b' }, { name: 'llama3.2' }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const res = await onboarding.probeOllama({ port, timeoutMs: 2000 });
    assert.equal(res.online, true);
    assert.deepEqual(res.models, ['qwen2.5:7b', 'llama3.2']);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('本机 Ollama 不响应时按严格超时返回人话错误', async () => {
  const server = http.createServer(() => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const res = await onboarding.probeOllama({ port, timeoutMs: 120 });
    assert.equal(res.online, false);
    assert.match(res.error, /超时/);
    assert.ok(res.elapsedMs < 2000, `探测耗时异常：${res.elapsedMs}ms`);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('本机没有 Ollama 服务时给出安装引导而不是抛异常', async () => {
  const res = await onboarding.probeOllama({ port: 1, timeoutMs: 200 });
  assert.equal(res.online, false);
  assert.ok(res.error.length > 0);
});

test('服务商检测只返回数量与名称，不泄露密钥内容', () => {
  const info = onboarding.inspectProviders({
    activeProviderId: 'deepseek',
    providers: {
      deepseek: { id: 'deepseek', type: 'api', enabled: true, name: 'DeepSeek', encryptedKey: 'SECRET-CIPHER-TEXT' },
      off: { id: 'off', type: 'api', enabled: false, name: 'Off', encryptedKey: 'ANOTHER-SECRET' },
    },
  });
  assert.equal(info.hasKey, true);
  assert.equal(info.count, 1);
  assert.equal(info.activeName, 'DeepSeek');
  assert.equal(JSON.stringify(info).includes('SECRET'), false);
});

test('explainError 覆盖 401：给出渠道域名、状态码与 Key 修复动作', () => {
  const card = explainError({ message: 'HTTP 401 Unauthorized', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' });
  assert.equal(card.category, 'auth');
  assert.equal(card.httpStatus, 401);
  assert.equal(card.channel, 'api.deepseek.com');
  assert.match(card.card.headline, /api\.deepseek\.com · HTTP 401/);
  assert.ok(card.nextActions.some((x) => /API Key/.test(x)));
});

test('explainError 覆盖 404：提示模型 ID 与 /v1 路径', () => {
  const card = explainError('404 model not found');
  assert.equal(card.category, 'not_found');
  assert.ok(card.nextActions.some((x) => /\/v1/.test(x)));
});

test('explainError 覆盖 429：提示限流与余额', () => {
  const card = explainError({ status: 429, message: 'rate limit exceeded' });
  assert.equal(card.category, 'rate_limit');
  assert.ok(card.nextActions.some((x) => /余额|额度/.test(x)));
});

test('explainError 覆盖 ENOTFOUND：提示 DNS、代理与域名拼写', () => {
  const card = explainError(new Error('getaddrinfo ENOTFOUND api.example.invalid'));
  assert.equal(card.category, 'network');
  assert.match(card.summary, /域名/);
  assert.ok(card.nextActions.some((x) => /代理|网络/.test(x)));
});

test('explainError 覆盖超时：提示减小任务量与换小模型', () => {
  const card = explainError('request timeout after 120s');
  assert.equal(card.category, 'timeout');
  assert.ok(card.nextActions.some((x) => /分镜|模型/.test(x)));
});

test('explainError 不会只裸抛 HTTP 400', () => {
  const card = explainError({ status: 400, message: 'HTTP 400 bad request' });
  assert.equal(card.category, 'bad_request');
  assert.ok(card.title.length > 0);
  assert.ok(card.nextActions.length >= 2);
  assert.notEqual(card.title, 'HTTP 400');
});

test('通用 30 秒情绪模板 schema 合法、无视频节点也声明降级交付模式', () => {
  const parsed = schema.parseSopJson(fs.readFileSync(TEMPLATE_PATH, 'utf8'));
  assert.equal(parsed.ok, true, (parsed.errors || []).join('；'));
  assert.equal(parsed.sop.meta.id, 'emotion-short-30s');
  assert.ok(parsed.sop.nodes.some((n) => n.kind === 'review'), '应保留人工审校卡点');
  assert.equal(parsed.sop.nodes.some((n) => n.kind === 'video'), false, '零视频模型也应能跑通');
  const compose = parsed.sop.nodes.find((n) => n.kind === 'compose');
  assert.ok(compose.outputSchema.some((f) => f.key === 'deliveryMode'));
  assert.match(compose.systemPrompt, /占位|预演/);
});

test('交付包在审校账本为空时仍生成合法 review-log / 空成本 / 可校验 checksums', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-delivery-empty-'));
  try {
    const parsed = schema.parseSopJson(fs.readFileSync(TEMPLATE_PATH, 'utf8'));
    const res = await exportDeliveryPackage({
      projectTitle: '空账本交付测试',
      sop: parsed.sop,
      sopVersion: 1,
      manifest: { sha256: 'a'.repeat(64), modelSlots: ['llm'], estimatedCost: null },
      reviewLog: [],
      artifacts: [],
      costRows: [],
      outDir: tmp,
    });
    assert.equal(res.ok, true, res.error || '');
    assert.ok(fs.existsSync(res.zipPath));
    const extract = path.join(tmp, 'extract');
    const zip = await JSZip.loadAsync(fs.readFileSync(res.zipPath));
    for (const [name, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      const target = path.join(extract, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, await entry.async('nodebuffer'));
    }
    const json = JSON.parse(fs.readFileSync(path.join(extract, 'review-log.json'), 'utf8'));
    assert.deepEqual(json, []);
    const csv = fs.readFileSync(path.join(extract, 'cost-report.csv'), 'utf8');
    assert.match(csv, /估算费用/);
    assert.equal(/编造/.test(csv), false);
    const verify = verifyChecksums(extract);
    assert.equal(verify.ok, true, verify.errors.join('；'));
    assert.ok(verify.checked.length >= 5);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('estimatedCost 空值保持 null，填写后才写入 manifest 且不伪造数字', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-estimate-'));
  try {
    const file = path.join(tmp, 'demo.sop.json');
    fs.copyFileSync(TEMPLATE_PATH, file);
    const snap = sopHistory.snapshotFile(file, { note: '测试快照' });
    assert.equal(snap.ok, true, snap.error || '');
    assert.equal(snap.manifest.estimatedCost, null);

    const cleared = sopHistory.setVersionEstimatedCost(file, 1, '');
    assert.equal(cleared.ok, true);
    assert.equal(sopHistory.readVersion(file, 1).manifest.estimatedCost, null);

    const saved = sopHistory.setVersionEstimatedCost(file, 1, '12.50');
    assert.equal(saved.ok, true);
    assert.equal(saved.estimatedCost, 12.5);
    assert.equal(sopHistory.readVersion(file, 1).manifest.estimatedCost, 12.5);

    const bad = sopHistory.setVersionEstimatedCost(file, 1, '-1');
    assert.equal(bad.ok, false);
    assert.match(bad.error, /非负/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('全仓隔离扫描：workflows/shared/electron/src/test/scripts/docs 零隔离站点名与旧片名', () => {
  const scanDirs = ['workflows', 'shared', 'electron', 'src', 'test', 'scripts', 'docs'].map((d) => path.join(ROOT, d));
  const hits = [];
  for (const file of scanDirs.flatMap((dir) => walkFiles(dir))) {
    const text = fs.readFileSync(file, 'utf8');
    for (const key of FORBIDDEN) {
      if (text.includes(key)) hits.push(`${path.relative(ROOT, file)} -> ${key}`);
    }
  }
  assert.deepEqual(hits, []);
});

test('工作流与共享代码不含硬编码长密钥或个人邮箱', () => {
  const scanDirs = ['workflows', 'shared', 'electron', 'src', 'scripts'].map((d) => path.join(ROOT, d));
  const secretRe = /\bsk-[A-Za-z0-9]{32,}\b/g;
  const emailRe = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{3,}@(?!example\.|localhost|b\.com)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  const hits = [];
  for (const file of scanDirs.flatMap((dir) => walkFiles(dir))) {
    const text = fs.readFileSync(file, 'utf8');
    if (secretRe.test(text)) hits.push(`${path.relative(ROOT, file)} 含疑似 API Key`);
    if (emailRe.test(text)) hits.push(`${path.relative(ROOT, file)} 含疑似个人邮箱`);
    secretRe.lastIndex = 0;
    emailRe.lastIndex = 0;
  }
  assert.deepEqual(hits, []);
});
