'use strict';

/**
 * 造物设计工作室升级全面回归测试：
 * 1. P0 修复验证：工具 schema 双字段兼容（四协议非空）、参考图多模态直传、模板枚举 100% 对齐、capturePngBuffer 双签名、selfReview/updateArtifact 补传 brief/rawTokens；
 * 2. 流式预览防闪烁增量 morphing 与沙盒安全隔离；
 * 3. 统一主创作台实时活动流（实时思考、无框工具流、等待心跳、不吞错且保留已完成步骤、多题确认卡）；
 * 4. 零门槛开聊 + 切 Tab 保活不卸载 + 对话与工作态磁盘持久化恢复；
 * 5. 开放复合型 Skill 技能底座（多根扫描、防路径穿越、BM25 检索、分段读取、显式授权受控子进程脚本执行、外部目录持久化与移除）+ 真实挂载 MIT ui-ux-pro-max-skill；
 * 6. 中英文主页与软件关于页开源致谢补齐（零日文假名）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const VENDOR_UIUX_DIR = 'D:\\OpenBot专用\\产出与文档\\2026-12-25\\zaowu_design_studio_v2\\vendor_test_skills\\ui-ux-pro-max-skill';

const {
  createDesignStudioService,
  TEMPLATE_IDS,
  ALL_TEMPLATES,
} = require('../electron/services/design-studio-service.cjs');
const {
  buildDesignAgentTools,
  extractValidImageDataUrls,
  normalizeClarificationCard,
} = require('../electron/services/design-agent-loop.cjs');
const {
  buildProtocolPayloads,
  mapMessagesForOpenAiResponses,
} = require('../electron/services/llm-client.cjs');
const {
  createSkillRegistry,
  parseCsvRows,
  resolveInsideRoot,
} = require('../electron/services/skill-registry.cjs');

const VALID_DATA_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const SAMPLE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>静谧医疗健康工作台</title>
  <style>
    :root {
      --zw-ds-bg: #ECFEFF;
      --zw-ds-surface: #FFFFFF;
      --zw-ds-text: #164E63;
      --zw-ds-text-muted: #475569;
      --zw-ds-primary: #0891B2;
      --zw-ds-accent: #059669;
      --zw-ds-on-primary: #FFFFFF;
      --zw-ds-border: #A5F3FC;
    }
    body { margin: 0; background: var(--zw-ds-bg); color: var(--zw-ds-text); font-size: 15px; line-height: 1.6; }
    .hero { display: flex; flex-direction: column; gap: 12px; padding: 32px; background: var(--zw-ds-surface); border-radius: 14px; }
    @media (max-width: 760px) { .hero { padding: 16px; } }
    /* __ZW_SURGICAL_PATCHES__ */
  </style>
</head>
<body>
  <main>
    <section class="hero">
      <h1 data-zw-id="hero-title">静谧医疗健康预约平台</h1>
      <p data-zw-id="hero-sub">专注家庭医生问诊、电子病历管理与慢性病随访提醒。</p>
      <button data-zw-id="hero-cta" aria-label="预约门诊">预约门诊</button>
    </section>
    <section>
      <h2 data-zw-id="sec-feat">核心诊疗能力</h2>
      <p>提供线上复诊、体检报告解读、用药提醒与全天候健康顾问服务。</p>
    </section>
  </main>
  <script>document.querySelector('[data-zw-id="hero-cta"]').addEventListener('click', function () {});</script>
</body>
</html>`;

test('DS-FIX-01：P0 工具参数字段双兼容 — 四大 HTTP 协议均下发完整非空 Schema（修前/修后对照）', () => {
  const tools = buildDesignAgentTools({ templateIds: TEMPLATE_IDS });
  assert.ok(tools.length >= 10, '应包含设计工具 + 复合型 Skill 工具');

  for (const t of tools) {
    assert.ok(t.parameters && typeof t.parameters === 'object', `工具 ${t.name} 必须提供 parameters`);
    assert.ok(t.inputSchema && typeof t.inputSchema === 'object', `工具 ${t.name} 必须保留 inputSchema`);
    assert.deepEqual(t.parameters, t.inputSchema, `工具 ${t.name} 的 parameters 与 inputSchema 必须一致`);
  }

  // 模拟修前仅写 inputSchema 的历史工具，验证 llm-client 四协议都能正确提取非空 schema
  const legacyOnlyInputSchemaTool = [{
    name: 'legacy_probe',
    description: 'test tool',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string' }, depth: { type: 'number' } },
      required: ['url'],
    },
  }];

  const openaiChat = buildProtocolPayloads({ protocol: 'openai_chat', model: 'gpt-4o', userPrompt: 'hi', tools: legacyOnlyInputSchemaTool })[0];
  assert.deepEqual(openaiChat.tools[0].function.parameters.required, ['url']);
  assert.ok(openaiChat.tools[0].function.parameters.properties.url);

  const openaiResp = buildProtocolPayloads({ protocol: 'openai_responses', model: 'gpt-5', userPrompt: 'hi', tools: legacyOnlyInputSchemaTool })[0];
  assert.deepEqual(openaiResp.tools[0].parameters.required, ['url']);

  const anthropic = buildProtocolPayloads({ protocol: 'anthropic_messages', model: 'claude-sonnet-4-5', userPrompt: 'hi', tools: legacyOnlyInputSchemaTool })[0];
  assert.deepEqual(anthropic.tools[0].input_schema.required, ['url']);

  const gemini = buildProtocolPayloads({ protocol: 'gemini_native', model: 'gemini-2.5-pro', userPrompt: 'hi', tools: legacyOnlyInputSchemaTool })[0];
  assert.deepEqual(gemini.tools[0].functionDeclarations[0].parameters.required, ['url']);
});

test('DS-FIX-02：P0 多模态参考图透传 — agentTurn / createArtifact / Responses 协议不丢弃 dataUrl', async () => {
  const urls = extractValidImageDataUrls([
    { name: 'ok.png', dataUrl: VALID_DATA_PNG },
    { name: 'evil.svg', dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' },
    { name: 'empty.png', dataUrl: '' },
    { name: 'http.png', dataUrl: 'https://example.com/a.png' },
  ]);
  assert.equal(urls.length, 1);
  assert.equal(urls[0], VALID_DATA_PNG);

  const respInput = mapMessagesForOpenAiResponses('看图设计', [
    { role: 'user', content: '参考此图', images: [VALID_DATA_PNG] },
  ]);
  assert.ok(Array.isArray(respInput), '含图片时 Responses 协议应转为结构化多模态数组');
  assert.equal(respInput[0].content[1].type, 'input_image');
  assert.equal(respInput[0].content[1].image_url, VALID_DATA_PNG);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-ds-img-'));
  try {
    const capturedCalls = [];
    const svc = createDesignStudioService({
      baseDir: tmpDir,
      getLlmConfig: () => ({ providerType: 'api', providerId: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'gpt-4o' }),
      llmClient: {
        async callChatCompletion(params) {
          capturedCalls.push(params);
          if (capturedCalls.length === 1) {
            return {
              cleanText: '',
              toolCalls: [{ id: 'tc1', name: 'design_create_artifact', arguments: { title: '参考图官网', brief: '呼应截图配色与版式', templateId: 'landing' } }],
            };
          }
          if (capturedCalls.length === 2) {
            return { content: SAMPLE_HTML };
          }
          return { cleanText: '已参考图片完成生成。', toolCalls: [] };
        },
      },
    });

    const res = await svc.agentChatTurn({
      message: '请参考这张截图做官网',
      attachments: [{ name: 'ref.png', mime: 'image/png', dataUrl: VALID_DATA_PNG }],
    });
    assert.equal(res.ok, true, res.error);
    assert.ok(capturedCalls[0].messages.some((m) => Array.isArray(m.images) && m.images[0] === VALID_DATA_PNG), 'agentTurn 必须向模型透传 images');
    assert.ok(capturedCalls[1].messages.some((m) => Array.isArray(m.images) && m.images[0] === VALID_DATA_PNG), 'createArtifact 必须向模型透传 images');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DS-FIX-03：P0 模板枚举 100% 对齐 + capturePngBuffer 双向签名 + selfReview/updateArtifact 透传 brief/rawTokens', async () => {
  const tools = buildDesignAgentTools({ templateIds: TEMPLATE_IDS });
  const createTool = tools.find((t) => t.name === 'design_create_artifact');
  assert.deepEqual(
    [...createTool.parameters.properties.templateId.enum].sort(),
    [...TEMPLATE_IDS].sort(),
    'design_create_artifact 的 templateId 枚举必须与 ALL_TEMPLATES 100% 对齐',
  );
  assert.equal(TEMPLATE_IDS.length, ALL_TEMPLATES.length);
  assert.equal(TEMPLATE_IDS.includes('hyperframes'), true);
  assert.equal(TEMPLATE_IDS.includes('social-pack'), true);
  assert.equal(TEMPLATE_IDS.includes('email-edm'), true);
  assert.equal(TEMPLATE_IDS.includes('matrix'), true);

  // 核查 main.cjs capturePngBuffer 支持对象签名
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /capturePngBuffer:\s*async\s*\(htmlOrOpts,\s*maybeOpts/, 'main.cjs capturePngBuffer 必须兼容对象参数与旧双参数签名');

  // 核查 UI 文案统一为 11 类商业/动效场景，且流式防闪烁 morphing 与沙盒安全隔离仍在
  const panelSrc = fs.readFileSync(path.join(ROOT, 'src/components/DesignStudioPanel.jsx'), 'utf8');
  assert.match(panelSrc, /11\s*类商业\/动效场景/);
  assert.doesNotMatch(panelSrc, /10\s*类商业场景/);
  assert.match(panelSrc, /function morphChildren\(/);
  assert.match(panelSrc, /requestAnimationFrame/);
  assert.match(panelSrc, /sandbox="allow-scripts"/);

  // 校验 selfReview 与 updateArtifact 真正传入 brief（匹配 vs 不匹配评分不同）
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-ds-rev-'));
  try {
    const svc = createDesignStudioService({ baseDir: tmpDir });
    const matchArt = await svc.createArtifact({
      title: '医疗健康平台',
      brief: '静谧医疗健康预约平台 电子病历 门诊 体检报告',
      templateId: 'landing',
      templateHtml: SAMPLE_HTML,
    });
    const mismatchArt = await svc.createArtifact({
      title: '无关需求测试',
      brief: '火箭发射航天器燃料推力遥测控制台',
      templateId: 'landing',
      templateHtml: SAMPLE_HTML,
    });
    const rMatch = await svc.selfReview({ artifactId: matchArt.artifact.id });
    const rMismatch = await svc.selfReview({ artifactId: mismatchArt.artifact.id });
    const matchContentScore = rMatch.review.dimensions.find((d) => d.key === 'contentFidelity').score;
    const mismatchContentScore = rMismatch.review.dimensions.find((d) => d.key === 'contentFidelity').score;
    assert.ok(matchContentScore > mismatchContentScore, `selfReview 应真实传入 brief（匹配=${matchContentScore} 应 > 不匹配=${mismatchContentScore}）`);

    const updMatch = await svc.updateArtifact({ artifactId: matchArt.artifact.id, title: '医疗健康平台 v2' });
    const updMismatch = await svc.updateArtifact({ artifactId: mismatchArt.artifact.id, title: '无关需求测试 v2' });
    assert.ok(
      updMatch.artifact.latestReview.dimensions.find((d) => d.key === 'contentFidelity').score
      > updMismatch.artifact.latestReview.dimensions.find((d) => d.key === 'contentFidelity').score,
      'updateArtifact 应真实传入 brief',
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DS-UX-01：零门槛开聊 + 统一活动流（不吞错保留步骤）+ 多题确认卡 + 切 Tab 保活 + 对话磁盘持久化重启恢复', async () => {
  // 静态核查 App.jsx 保活与 DesignStudioPanel 复用主创作台组件
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8');
  assert.match(appSrc, /data-testid="design-studio-host"[\s\S]{0,160}hidden=\{!isDesignTabActive\}/, 'App.jsx 必须用 hidden/display:none 保活设计工作室不卸载');
  assert.match(appSrc, /hidden=\{isDesignTabActive\}/, 'App.jsx 必须保活主创作台不卸载');

  const panelSrc = fs.readFileSync(path.join(ROOT, 'src/components/DesignStudioPanel.jsx'), 'utf8');
  for (const sym of ['ThinkingFold', 'ExecutionFeed', 'DirectorAskChoicesCard', 'LiveStatusFooter', 'MarkdownMessageView', 'ZwPopover']) {
    assert.match(panelSrc, new RegExp(`\\b${sym}\\b`), `DesignStudioPanel 必须复用统一组件 ${sym}`);
  }
  assert.match(panelSrc, /自动匹配风格（可随时切换）/);

  // 多题确认卡规整测试
  const multiCard = normalizeClarificationCard({
    title: '确认设计方向',
    questions: [
      { id: 'style', question: '偏好哪种气质？', multiSelect: false, options: [{ label: '极简医疗', recommended: true }, { label: '暗夜科技' }] },
      { id: 'modules', question: '需要哪些模块？', multiSelect: true, options: ['预约表单', '医生团队', '价目对比'] },
    ],
  });
  assert.equal(multiCard.questions.length, 2);
  assert.equal(multiCard.questions[1].multiSelect, true);
  assert.equal(multiCard.options[0].label, '极简医疗');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-ds-ux-'));
  try {
    const events = [];
    let callStep = 0;
    const svc = createDesignStudioService({
      baseDir: tmpDir,
      onStreamEvent: (ev) => events.push(ev),
      getLlmConfig: () => ({ providerType: 'api', providerId: 'demo', baseUrl: 'http://127.0.0.1:9999/v1', apiKey: '', model: 'mock-designer' }),
      llmClient: {
        async callChatCompletion(params) {
          callStep += 1;
          params.onWaitStatus?.({ message: '正在等待 mock-designer 响应…' });
          params.onStreamDelta?.({ type: 'thinking', delta: '先分析受众与医疗配色对比度。' });
          if (callStep === 1) {
            return {
              cleanText: '',
              toolCalls: [{ id: 't1', name: 'design_create_artifact', arguments: { title: '自动匹配医疗页', brief: '静谧医疗健康预约平台', templateId: 'landing' } }],
            };
          }
          if (callStep === 2) {
            return { content: SAMPLE_HTML };
          }
          // 第 3 次模拟模型突发错误，验证错误不吞错且保留已完成 toolSteps + thinking
          throw new Error('upstream 502 bad gateway');
        },
      },
    });

    // designSystemId 为空（零门槛）
    const turnErr = await svc.agentChatTurn({
      message: '做一个医疗健康预约平台官网',
      designSystemId: '',
    });
    assert.equal(turnErr.ok, false);
    assert.equal(turnErr.errorCode, 'LLM_GENERATION_FAILED');
    assert.match(turnErr.error, /502/);
    assert.match(turnErr.thinking, /医疗配色对比度/, '报错后必须保留已产生的思考内容');
    assert.equal(turnErr.toolSteps.length, 1, '报错后必须保留已完成的工具步骤');
    assert.equal(turnErr.toolSteps[0].status, 'done');
    assert.ok(events.some((e) => e.stage === 'wait_status'));
    assert.ok(events.some((e) => e.stage === 'thinking'));
    assert.ok(events.some((e) => e.stage === 'tool'));

    // 对话持久化与“重启”（重新创建 service 实例）完整恢复
    const artList = await svc.listArtifacts();
    assert.equal(artList.artifacts.length, 1, '零门槛自动匹配应成功落盘产物');
    const saved = await svc.saveConversation({
      messages: [
        { id: 'u1', role: 'user', text: '做一个医疗官网' },
        { id: 'a1', role: 'assistant', text: '已生成草稿', thinking: turnErr.thinking, toolSteps: turnErr.toolSteps, clarification: multiCard },
      ],
      activeArtifactId: artList.artifacts[0].id,
      selectedSystemId: '',
      activeSkillIds: ['ui-ux-pro-max'],
      autoMatchSkills: true,
      queueItems: [{ id: 'q1', dataZwId: 'hero-title', instruction: '放大标题' }],
    });
    assert.equal(saved.ok, true);

    const svcRestarted = createDesignStudioService({ baseDir: tmpDir });
    const loaded = await svcRestarted.loadConversation();
    assert.equal(loaded.ok, true);
    assert.equal(loaded.state.messages.length, 2);
    assert.equal(loaded.state.activeArtifactId, artList.artifacts[0].id);
    assert.deepEqual(loaded.state.activeSkillIds, ['ui-ux-pro-max']);
    assert.equal(loaded.state.queueItems.length, 1);
    assert.equal(loaded.state.messages[1].clarification.questions.length, 2);
    assert.match(loaded.state.messages[1].thinking, /医疗配色对比度/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DS-SKILL-01：开放复合型 Skill 底座 — 真实挂载 MIT ui-ux-pro-max-skill、BM25 检索、防穿越与受控脚本执行', async () => {
  assert.equal(fs.existsSync(VENDOR_UIUX_DIR), true, `隔离测试技能目录必须存在：${VENDOR_UIUX_DIR}`);

  // CSV RFC4180 边界解析测试
  const csvSample = parseCsvRows('Name,Notes\n"SaaS, Pro","Quote ""Test"" ok"\nHealth,Calm\n');
  assert.equal(csvSample.records.length, 2);
  assert.equal(csvSample.records[0].Name, 'SaaS, Pro');
  assert.equal(csvSample.records[0].Notes, 'Quote "Test" ok');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-ds-skill-'));
  const cfgPath = path.join(tmpDir, 'skills-registry.json');
  const userSkillsDir = path.join(tmpDir, 'user-skills');
  fs.mkdirSync(userSkillsDir, { recursive: true });

  // 在 userSkillsDir 造一个带 Node 脚本的小技能包以验证显式授权执行器
  const scriptSkillDir = path.join(userSkillsDir, 'token-check');
  fs.mkdirSync(path.join(scriptSkillDir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(scriptSkillDir, 'SKILL.md'), '---\nname: token-check\ntitle: 令牌检查器\ndescription: 检查设计令牌\n---\n# Token Check\n', 'utf8');
  fs.writeFileSync(path.join(scriptSkillDir, 'scripts', 'echo-arg.cjs'), 'console.log(JSON.stringify({ argv: process.argv.slice(2), hasSecret: Boolean(process.env.DEMO_API_KEY) }));\n', 'utf8');

  try {
    const reg = createSkillRegistry({
      skillsDir: path.join(ROOT, 'skills'),
      userSkillsDir,
      configPath: cfgPath,
    });

    // 1. 导入整个 ui-ux-pro-max-skill 复合仓库根目录，应自动发现 .claude/skills/ui-ux-pro-max 等技能
    const imp = reg.importSkillDir(VENDOR_UIUX_DIR);
    assert.equal(imp.ok, true, imp.error);
    assert.ok(imp.importedCount >= 1, '应至少自动发现 ui-ux-pro-max');

    const proMax = reg.resolveSkill('ui-ux-pro-max');
    assert.ok(proMax, '必须成功挂载 ui-ux-pro-max');
    assert.equal(proMax.source, 'external');
    assert.ok(proMax.resources.counts.data >= 10, `应索引到真实 CSV/JSON 数据表，实际=${proMax.resources.counts.data}`);
    assert.ok(proMax.resources.counts.references >= 1, '应索引到真实 references/ 参考文档');
    assert.ok(proMax.resources.counts.scripts >= 1, '应索引到真实 scripts/ 脚本');

    // 2. 防路径穿越校验
    assert.equal(resolveInsideRoot(proMax.rootDir, '../../package.json'), null);
    assert.equal(resolveInsideRoot(proMax.rootDir, 'C:\\Windows\\System32\\drivers\\etc\\hosts'), null);
    const badRef = reg.readSkillReference('ui-ux-pro-max', '../../../package.json');
    assert.equal(badRef.ok, false);

    // 3. 真实 BM25 检索 CSV（配色 / 字体 / 推理反坑清单，且支持中文关键词桥接）
    const colorHit = reg.searchSkillData('ui-ux-pro-max', '医疗 健康 配色', { domain: 'colors', topK: 3 });
    assert.equal(colorHit.ok, true);
    assert.ok(colorHit.results.length >= 1, '中文「医疗 健康 配色」应命中 Healthcare App 配色行');
    assert.match(JSON.stringify(colorHit.results), /Healthcare/i);
    assert.ok(JSON.stringify(colorHit).length < 10000, '检索返回必须精简控量，严禁整张大表爆上下文');

    const fontHit = reg.searchSkillData('ui-ux-pro-max', 'minimal swiss dashboard', { domain: 'typography', topK: 3 });
    assert.equal(fontHit.ok, true);
    assert.ok(fontHit.results.length >= 1);
    assert.match(JSON.stringify(fontHit.results), /Inter/i);

    const reasoningHit = reg.searchSkillData('ui-ux-pro-max', 'financial dashboard', { domain: 'ui-reasoning', topK: 3 });
    assert.equal(reasoningHit.ok, true);
    assert.ok(reasoningHit.results.length >= 1);
    assert.ok(reasoningHit.results[0].data.Anti_Patterns, '应真实检索到 Anti_Patterns 反坑清单');

    // 4. 分段读取参考文档
    const skillMdChunk = reg.readSkillReference('ui-ux-pro-max', 'SKILL.md', { offset: 0, limit: 800 });
    assert.equal(skillMdChunk.ok, true);
    assert.equal(skillMdChunk.hasMore, true);
    assert.ok(skillMdChunk.content.length <= 800);

    // 5. 受控子进程脚本执行器：未授权拦截 + 非白名单拒绝 + 显式授权运行（裁剪敏感环境变量且无 shell 拼接）
    process.env.DEMO_API_KEY = 'must-be-stripped';
    const deniedNoAuth = await reg.runSkillScript('token-check', 'scripts/echo-arg.cjs', ['hello']);
    assert.equal(deniedNoAuth.ok, false);
    assert.equal(deniedNoAuth.errorCode, 'SCRIPT_AUTH_REQUIRED');

    const deniedTraversal = await reg.runSkillScript('token-check', '../evil.cjs', [], { authorized: true });
    assert.equal(deniedTraversal.ok, false);
    assert.equal(deniedTraversal.errorCode, 'SCRIPT_PATH_DENIED');

    const ran = await reg.runSkillScript('token-check', 'scripts/echo-arg.cjs', ['a & echo hacked'], { authorized: true });
    assert.equal(ran.ok, true, ran.error);
    const parsedOut = JSON.parse(ran.stdout.trim());
    assert.deepEqual(parsedOut.argv, ['a & echo hacked'], '参数数组必须按字面量传递，绝不触发 shell 注入');
    assert.equal(parsedOut.hasSecret, false, '敏感环境变量必须被裁剪');

    // 6. 持久化与重启恢复 + 移除外部目录
    const reg2 = createSkillRegistry({
      skillsDir: path.join(ROOT, 'skills'),
      userSkillsDir,
      configPath: cfgPath,
    });
    assert.ok(reg2.resolveSkill('ui-ux-pro-max'), '重启后应自动恢复已导入的外部 Skill 目录');

    // 7. 设计智能体通过工具循环真正检索 ui-ux-pro-max CSV 数据并生成作品
    const svc = createDesignStudioService({ baseDir: tmpDir, skillRegistry: reg2 });
    const searchViaSvc = await svc.searchSkillData({ skillId: 'ui-ux-pro-max', query: 'SaaS analytics', domain: 'colors', topK: 2 });
    assert.equal(searchViaSvc.ok, true);
    assert.ok(searchViaSvc.results.length >= 1);

    // 校验真实 llm-client.cjs 返回的 tc.args 字段（而非仅 tc.arguments）可被正确解包并执行
    const argsRes = await (async () => {
      let stepCount = 0;
      const tmpLoop = createDesignStudioService({
        baseDir: tmpDir,
        skillRegistry: reg2,
        getLlmConfig: () => ({ providerType: 'api', providerId: 'mock', baseUrl: 'http://127.0.0.1:9999/v1', apiKey: '', model: 'mock' }),
        llmClient: {
          async callChatCompletion() {
            stepCount += 1;
            if (stepCount === 1) {
              return {
                cleanText: '',
                toolCalls: [{ id: 'tc_real_args', name: 'skill_search_data', args: { skillId: 'ui-ux-pro-max', query: 'healthcare', domain: 'colors', topK: 2 } }],
              };
            }
            return { cleanText: '已检索医疗配色。', toolCalls: [] };
          },
        },
      });
      return tmpLoop.agentChatTurn({ message: '查一下医疗配色', activeSkillIds: ['ui-ux-pro-max'] });
    })();
    assert.equal(argsRes.ok, true, argsRes.error);
    assert.equal(argsRes.toolSteps[0].status, 'done', 'tc.args 必须被正确解析执行而不能变成空对象 {}');
    assert.match(argsRes.toolSteps[0].detail || '', /ui-ux-pro-max/);

    const rm = reg2.removeSkillDir(VENDOR_UIUX_DIR);
    assert.equal(rm.ok, true);
    assert.equal(reg2.resolveSkill('ui-ux-pro-max'), null, '移除外部目录后应彻底卸载');
  } finally {
    delete process.env.DEMO_API_KEY;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DS-DOCS-01：中英文主页、NOTICE 与关于页均补齐开源致谢且零日文假名', () => {
  const files = [
    'README.md',
    'README.en.md',
    'NOTICE',
    'src/components/settings/AboutGiftPage.jsx',
  ];
  const requiredNames = ['OpenDesign', 'OpenTV', 'HyperFrames', 'UI UX Pro Max', 'awesome-design-md', 'OpenUI'];
  for (const rel of files) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const name of requiredNames) {
      assert.match(content, new RegExp(name.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&'), 'i'), `${rel} 缺少开源致谢项：${name}`);
    }
    assert.doesNotMatch(content, /[\u3040-\u30ff]/, `${rel} 严禁包含日文假名字符`);
  }
});
