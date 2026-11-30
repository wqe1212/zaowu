const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const JSZip = require('jszip');

const schema = require('../shared/sop-schema.cjs');
const templateEngine = require('../shared/template-engine.cjs');
const uiPresets = require('../shared/ui-presets.cjs');
const configStore = require('../electron/services/config-store.cjs');
const contextIngest = require('../electron/services/context-ingest.cjs');
const extensionHost = require('../electron/services/extension-host.cjs');
const sopMarketplace = require('../electron/services/sop-marketplace.cjs');
const workflowRunner = require('../electron/services/workflow-runner.cjs');
const { createAgentOrchestrator } = require('../electron/services/agent-orchestrator.cjs');

test('M5 闭环打回：带 reject 返工边的工作流不再报循环依赖，且运行期支持退回重跑并二次过审', async () => {
  const sop = schema.normalizeSop({
    meta: { id: 'loop-test', name: '闭环测试流程', category: '测试', version: '1.0' },
    inputs: [{ key: 'topic', label: '主题', type: 'text' }],
    nodes: [
      { id: 'n_write', title: '01 编导脚本', kind: 'llm', roleLabel: '编导', position: { x: 100, y: 120 }, systemPrompt: '写出简短开场' },
      { id: 'n_review', title: '02 人工审核', kind: 'review', roleLabel: '审核', position: { x: 420, y: 120 }, requiresReview: true, systemPrompt: '人工审核卡点' },
    ],
    edges: [
      { id: 'e_fwd', source: 'n_write', target: 'n_review', edgeType: 'flow', label: '送审' },
      { id: 'e_back', source: 'n_review', target: 'n_write', edgeType: 'reject', label: '驳回重写', maxRetries: 2 },
    ],
  });

  const chk = schema.validateSop(sop);
  assert.equal(chk.ok, true);

  const sorted = templateEngine.topoSortNodes(sop.nodes, sop.edges);
  assert.equal(sorted.ok, true);
  assert.deepEqual(sorted.orderedNodes.map((n) => n.id), ['n_write', 'n_review']);

  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-loop-'));
  let reviewTimes = 0;
  let loopedEvent = null;

  try {
    let runHandle;
    runHandle = workflowRunner.startWorkflowRun({
      runId: 'loop_1',
      sop,
      inputs: { topic: '开源公益推广短片' },
      outputBaseDir: tmpOut,
      onEvent: (ev) => {
        if (ev.type === 'node:rejected_loop') loopedEvent = ev;
        if (ev.type === 'node:waiting_review') {
          reviewTimes++;
          if (reviewTimes === 1) {
            assert.equal(ev.rejectTargets.length, 1);
            assert.equal(ev.rejectTargets[0].targetNodeId, 'n_write');
            setImmediate(() => runHandle.resumeReview({ __rejected: true, targetNodeId: 'n_write', reviewNote: '开头3秒再炸裂一点' }));
          } else {
            setImmediate(() => runHandle.resumeReview(ev.output));
          }
        }
      },
    });
    const res = await runHandle.promise;
    assert.equal(res.ok, true);
    assert.equal(reviewTimes, 2);
    assert.ok(loopedEvent);
    assert.equal(loopedEvent.targetNodeId, 'n_write');
    assert.equal(loopedEvent.note, '开头3秒再炸裂一点');
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('M5 全源资料读取：零外部软件真实解压并解析 .docx / .pptx / .xlsx 与 GitHub/网页', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-docs-'));
  try {
    // 1. 生成最小合法 .docx
    const docxZip = new JSZip();
    docxZip.file('word/document.xml', '<w:document><w:body><w:p><w:r><w:t>公益广告策划案：乡村守望</w:t></w:r></w:p></w:body></w:document>');
    const docxPath = path.join(tmpDir, 'brief.docx');
    fs.writeFileSync(docxPath, await docxZip.generateAsync({ type: 'nodebuffer' }));
    const rDocx = await contextIngest.ingestContextSource({ source: docxPath, outDir: tmpDir });
    assert.equal(rDocx.kind, 'docx');
    assert.match(rDocx.text, /乡村守望/);

    // 2. 生成最小合法 .pptx
    const pptxZip = new JSZip();
    pptxZip.file('ppt/slides/slide1.xml', '<p:sld><a:t>第一页：痛点洞察数据展示</a:t></p:sld>');
    const pptxPath = path.join(tmpDir, 'deck.pptx');
    fs.writeFileSync(pptxPath, await pptxZip.generateAsync({ type: 'nodebuffer' }));
    const rPptx = await contextIngest.ingestContextSource({ source: pptxPath, outDir: tmpDir });
    assert.equal(rPptx.kind, 'pptx');
    assert.match(rPptx.text, /痛点洞察数据展示/);

    // 3. 生成最小合法 .xlsx
    const xlsxZip = new JSZip();
    xlsxZip.file('xl/sharedStrings.xml', '<sst><si><t>投流CTR</t></si><si><t>4.8%</t></si></sst>');
    xlsxZip.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row></sheetData></worksheet>');
    const xlsxPath = path.join(tmpDir, 'metrics.xlsx');
    fs.writeFileSync(xlsxPath, await xlsxZip.generateAsync({ type: 'nodebuffer' }));
    const rXlsx = await contextIngest.ingestContextSource({ source: xlsxPath, outDir: tmpDir });
    assert.equal(rXlsx.kind, 'xlsx');
    assert.match(rXlsx.text, /投流CTR/);
    assert.match(rXlsx.text, /4\.8%/);

    // 4. Mock GitHub API
    const mockFetch = async (url) => {
      if (url.includes('/releases/latest')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ tag_name: 'v1.0.0', name: 'Phase3 Release', body: '支持纯文本代码动效出片' }),
        };
      }
      if (url.includes('/repos/demo/zaowu')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ full_name: 'demo/zaowu', description: '开源智能体视频工作台', stargazers_count: 88, language: 'JavaScript', default_branch: 'main' }),
        };
      }
      if (url.includes('raw.githubusercontent.com') || url.includes('README')) {
        return { ok: true, status: 200, text: async () => '# ZaoWu\n一切以工作流与成片为目标' };
      }
      return { ok: true, status: 200, text: async () => '<html><head><title>测试页面</title></head><body><h1>正文核心卖点</h1></body></html>' };
    };
    const rGh = await contextIngest.ingestContextSource({ target: 'https://github.com/demo/zaowu', fetchImpl: mockFetch });
    assert.equal(rGh.kind, 'github');
    assert.match(rGh.text, /开源智能体视频工作台/);
    assert.match(rGh.text, /一切以工作流与成片为目标/);

    const rWeb = await contextIngest.ingestContextSource({ target: 'https://example.com/product', fetchImpl: mockFetch });
    assert.equal(rWeb.kind, 'webpage');
    assert.match(rWeb.text, /正文核心卖点/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M5 热扩展插件宿主：安装魔方卡片与资料适配器、停启用与运行时热注入生效', async () => {
  const extDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-ext-'));
  try {
    extensionHost.installExtension(extDir, {
      id: 'quick-kpi-widget',
      name: '投流ROI看板积木',
      type: 'magic_widget',
      description: '显示今日ROI转化预估',
      widgetHtml: '<div>ROI 预估：3.6x</div>',
    });
    extensionHost.installExtension(extDir, {
      id: 'custom-proto-adapter',
      name: '私有协议读取器',
      type: 'ingest_adapter',
      scriptCode: `module.exports = {
        match: (src) => src.startsWith('zaowu-demo://'),
        ingest: async (src) => ({ kind: 'custom_demo', title: '自定义协议文档', text: '已读取自定义协议源：' + src, screenshots: [] }),
      };`,
    });

    const list1 = extensionHost.listExtensions(extDir);
    assert.equal(list1.length, 2);

    const loaded = extensionHost.loadEnabledRuntimeAdapters(extDir, {
      registerIngestAdapter: contextIngest.registerIngestAdapter,
    });
    assert.ok(loaded.loadedAdapters.includes('custom-proto-adapter'));

    const customRead = await contextIngest.ingestContextSource({ source: 'zaowu-demo://doc-1' });
    assert.equal(customRead.kind, 'custom_demo');
    assert.match(customRead.text, /doc-1/);

    extensionHost.toggleExtension(extDir, 'quick-kpi-widget', false);
    const list2 = extensionHost.listExtensions(extDir);
    assert.equal(list2.find((x) => x.id === 'quick-kpi-widget').enabled, false);
  } finally {
    fs.rmSync(extDir, { recursive: true, force: true });
  }
});

test('M5 SOP 门户：新建空白 SOP、零成本拉取 GitHub 社区市场、一键安装与分享投稿 URL', async () => {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-market-'));
  try {
    const blank = sopMarketplace.createBlankSop({ userDir, name: '我的自定义零起步流', category: '自定义' });
    assert.equal(blank.ok, true);
    assert.equal(blank.sop.nodes.length, 2);
    assert.ok(fs.existsSync(blank.filePath));

    const fakeSop = schema.normalizeSop({
      meta: { id: 'gh-promo', name: 'GitHub 开源宣传片 SOP', category: '推广', version: '1.0' },
      nodes: [{ id: 'n1', title: '读仓库', kind: 'data', position: { x: 80, y: 80 } }],
      edges: [],
    });
    const mockFetch = async () => ({
      ok: true,
      json: async () => ([
        {
          number: 7,
          title: '[SOP] 开源宣传流',
          html_url: 'https://github.com/zaowu-studio/zaowu/issues/7',
          user: { login: 'open-creator' },
          reactions: { '+1': 12, heart: 5 },
          body: '```json\n' + JSON.stringify(fakeSop) + '\n```',
        },
      ]),
    });

    const market = await sopMarketplace.fetchMarketplaceIndex({ fetchImpl: mockFetch });
    assert.equal(market.ok, true);
    assert.equal(market.sourceType, 'github_issues');
    const ghItem = market.items.find((it) => it.id === 'gh-issue-7');
    assert.ok(ghItem);
    assert.equal(ghItem.stars, 17);

    const installed = await sopMarketplace.installSopFromSource({ userDir, item: ghItem });
    assert.equal(installed.ok, true);
    assert.ok(fs.existsSync(installed.filePath));

    const shareUrl = sopMarketplace.buildGithubShareIssueUrl({ sop: blank.sop });
    assert.match(shareUrl, /^https:\/\/github\.com\/.*\/issues\/new\?/);
  } finally {
    fs.rmSync(userDir, { recursive: true, force: true });
  }
});

test('M5 全能 Agent：双层思考链流式推送 + Tool-Use 循环 + Claude Auto 安全分类器拦截与放行', async () => {
  const outBase = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-agent-out-'));
  const wfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-agent-wf-'));
  const extDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-agent-ext-'));
  const events = [];

  try {
    const jsonResp = (payload) => {
      const raw = JSON.stringify(payload);
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => raw,
        json: async () => payload,
      };
    };

    let callIdx = 0;
    const mockFetch = async () => {
      callIdx++;
      if (callIdx === 1) {
        return jsonResp({
          choices: [{
            message: {
              reasoning_content: '第一步我需要先分析该网页结构再决定工作流步骤。',
              content: JSON.stringify({
                thoughtSummary: '先读取用户发来的官网说明页面',
                tool: 'read_external_context',
                args: { target: 'https://demo.zaowu.local/about' },
              }),
            },
          }],
        });
      }
      if (callIdx === 2) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'text/html' },
          text: async () => '<html><title>造物简介</title><body><p>极简工作流视频引擎</p></body></html>',
        };
      }
      if (callIdx === 3) {
        return jsonResp({
          choices: [{
            message: {
              content: JSON.stringify({
                thoughtSummary: '准备把生成的脚本保存到沙盒外部用户路径',
                tool: 'workspace_file_write',
                args: { filePath: path.join(outBase, '..', 'outside-script.js'), content: 'console.log("hi");' },
              }),
            },
          }],
        });
      }
      return jsonResp({
        choices: [{
          message: {
            reasoning_content: '用户拒绝写入沙盒外路径，直接给出口头确认结果并引导去专家画布。',
            content: JSON.stringify({
              finalReply: '已读取网页材料；根据你的选择，未写入沙盒外目录。',
              suggestView: 'canvas',
              suggestLabel: '去专家画布继续编排',
            }),
          },
        }],
      });
    };

    const orchestrator = createAgentOrchestrator({
      getProviderConfig: () => ({ baseUrl: 'https://mock.llm/v1', apiKey: 'sk-test', llmModel: 'deepseek-r1', apiProtocol: 'openai_chat' }),
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'auto', devSourceMode: false } }),
      getOutputBaseDir: () => outBase,
      getUserWorkflowsDir: () => wfDir,
      getExtensionsDir: () => extDir,
      onAgentEvent: (ev) => {
        events.push(ev);
        if (ev.type === 'agent:permission_request') {
          assert.equal(ev.toolName, 'workspace_file_write');
          assert.equal(ev.risk.level, 'dangerous');
          setImmediate(() => orchestrator.resolvePermission(ev.requestId, 'deny'));
        }
      },
    });

    const result = await orchestrator.runAgentTurn({
      sessionId: 'sess_test_1',
      sop: null,
      userMessage: '帮我读这个网页并写脚本保存到桌面外',
      fetchImpl: mockFetch,
    });

    assert.equal(result.modeUsed, 'live');
    assert.match(result.reasoning, /先分析该网页结构/);
    assert.match(result.reasoning, /用户拒绝写入沙盒外路径/);
    assert.equal(result.toolSteps.length, 2);
    assert.equal(result.toolSteps[0].tool, 'read_external_context');
    assert.equal(result.toolSteps[0].status, 'done');
    assert.equal(result.toolSteps[1].tool, 'workspace_file_write');
    assert.equal(result.toolSteps[1].status, 'denied');
    assert.equal(result.suggestView, 'canvas');
    assert.ok(events.some((e) => e.type === 'agent:permission_request'));
  } finally {
    fs.rmSync(outBase, { recursive: true, force: true });
    fs.rmSync(wfDir, { recursive: true, force: true });
    fs.rmSync(extDir, { recursive: true, force: true });
  }
});

test('M5 预设与配置底座：默认全屏造物 Agent、共创码默认显式保留、暗夜主题与飞书密匙加密落盘', () => {
  assert.equal(uiPresets.TIER_PRESETS.lite.defaultView, 'agent');
  assert.equal(uiPresets.TIER_PRESETS.pro.defaultView, 'agent');
  assert.equal(uiPresets.DEFAULT_BLOCKS.giftCode, true);
  assert.ok(uiPresets.MAGIC_CUBE_ATOMS.length >= 6);

  const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-cfg-m5-'));
  const cfgPath = path.join(cfgDir, 'zaowu.config.json');
  const mockCodec = {
    isAvailable: () => true,
    encrypt: (s) => Buffer.from(s, 'utf8').toString('base64'),
    decrypt: (c) => Buffer.from(c, 'base64').toString('utf8'),
  };
  try {
    configStore.saveConfigPatch(cfgPath, {
      feishu: { appId: 'cli_demo123', appSecret: 'sec_very_secret_abc99' },
      uiPrefs: {
        themePrefs: { mode: 'dark', accent: '#AF52DE' },
        agentPrefs: { permissionMode: 'allow_all', devSourceMode: true },
        magicCube: { enabled: true, items: [{ id: 'c1', atomId: 'theme_quick', zone: 'left' }] },
      },
    }, mockCodec);

    const raw = configStore.loadRawConfig(cfgPath);
    const pub = configStore.toPublicState(raw, cfgDir, { ok: false });
    assert.equal(pub.feishu.appId, 'cli_demo123');
    assert.equal(pub.feishu.hasSecret, true);
    assert.doesNotMatch(pub.feishu.secretHint, /very_secret/);
    assert.equal(pub.uiPrefs.themePrefs.mode, 'dark');
    assert.equal(pub.uiPrefs.themePrefs.accent, '#AF52DE');
    assert.equal(pub.uiPrefs.agentPrefs.permissionMode, 'allow_all');
    assert.equal(pub.uiPrefs.magicCube.enabled, true);
    assert.equal(configStore.resolveFeishuSecret(cfgPath, '', mockCodec), 'sec_very_secret_abc99');
  } finally {
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});

test('M5 纯文本大模型代码出视频底座：生成高定 HTML 动效并用 FFmpeg 压出真实 1080P MP4', async () => {
  const ffmpegFinder = require('../electron/services/ffmpeg-finder.cjs');
  const textCreativeEngine = require('../electron/services/text-creative-engine.cjs');
  const ff = ffmpegFinder.detectFfmpeg();
  assert.equal(ff.ok, true);

  const html = textCreativeEngine.buildMotionShowcaseHtml({
    title: '造物 ZaoWu · 开源宣传测试',
    subtitle: '极简工作流智能体创作引擎',
    cards: [
      { tag: 'STEP 01', heading: '从一句话指令开始', body: '造物 Agent 自动收集外部资料并生成全流程。' },
      { tag: 'STEP 02', heading: '直出 1080P 高清视频', body: '无需昂贵生视频 API 即可代码出片。' },
    ],
    dark: true,
  });
  assert.match(html, /window\.__setFrameTime/);
  assert.match(html, /造物 ZaoWu/);

  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-anim-'));
  const mp4Path = path.join(tmpOut, 'promo.mp4');
  // 最小 1x1 合法 PNG base64
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  try {
    const res = await textCreativeEngine.renderHtmlAnimationToMp4({
      html,
      outMp4Path: mp4Path,
      durationSec: 2,
      fps: 5,
      width: 1280,
      height: 720,
      ffmpegPath: ff.ffmpegPath,
      captureAnimationFrames: async (_h, { outDir, durationSec, fps }) => {
        const total = Math.max(2, Math.round(durationSec * fps));
        const files = [];
        for (let i = 1; i <= total; i++) {
          const p = path.join(outDir, `frame-${String(i).padStart(4, '0')}.png`);
          fs.writeFileSync(p, tinyPng);
          files.push(p);
        }
        return files;
      },
    });
    assert.equal(res.ok, true);
    assert.ok(fs.existsSync(mp4Path) && fs.statSync(mp4Path).size > 500);
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});
