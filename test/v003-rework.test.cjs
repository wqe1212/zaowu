'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mediaGen = require('../electron/services/media-gen.cjs');
const agentTools = require('../electron/services/agent-tools.cjs');
const { createAgentOrchestrator } = require('../electron/services/agent-orchestrator.cjs');
const {
  createCollabEngine,
  redactForCollab,
  mergeCollabReviewedOutput,
} = require('../shared/collab-sync-engine.cjs');
const { createTranslator } = require('../shared/i18n.cjs');
const { TOOL_CATEGORY_LABELS, getToolDisplayLabel } = require('../shared/agent-tool-labels.cjs');
const nodeExecutors = require('../electron/services/node-executors.cjs');
const { registerRunIpc } = require('../electron/ipc/run.cjs');
const sopSchema = require('../shared/sop-schema.cjs');

const ROOT = path.resolve(__dirname, '..');
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const FAKE_MP4 = Buffer.concat([Buffer.from('00000018667479706d703432', 'hex'), Buffer.alloc(2048, 9)]);

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTimeoutError(msg = 'The operation was aborted due to timeout') {
  const err = new Error(msg);
  err.name = 'TimeoutError';
  return err;
}

test('V003-01: 生图(generations/edits)遇 TimeoutError 与残缺 JSON 严格仅 POST 1 次、带 Idempotency-Key 且抛中文防扣费提示', async () => {
  const tmp = makeTempDir('zaowu-v003-img-');
  try {
    const refPng = path.join(tmp, 'ref.png');
    fs.writeFileSync(refPng, Buffer.from(PNG_B64, 'base64'));

    // 1. generations 分支遇 TimeoutError -> POST === 1，带 Idempotency-Key，抛中文防扣费提示
    let genTimeoutPosts = 0;
    const genTimeoutKeys = [];
    await assert.rejects(
      () => mediaGen.callImageGeneration({
        baseUrl: 'https://mock-img.example.test/v1',
        apiKey: 'sk-mock-img-key',
        model: 'gpt-image-1',
        prompt: '城市公园清晨',
        outPngPath: path.join(tmp, 'gen-to.png'),
        maxTransientRetries: 3,
        retryDelaysMs: [5, 5, 5],
        fetchImpl: async (_url, init = {}) => {
          if (String(init.method || 'GET').toUpperCase() === 'POST') {
            genTimeoutPosts += 1;
            genTimeoutKeys.push(init.headers?.['Idempotency-Key'] || '');
          }
          throw makeTimeoutError();
        },
      }),
      /可能已受理并扣费.*服务商后台确认/,
    );
    assert.equal(genTimeoutPosts, 1, '生图 generations 遇 TimeoutError 绝不可重发 POST');
    assert.match(genTimeoutKeys[0], /^[0-9a-f-]{36}$/i);

    // 2. generations 分支遇残缺 JSON -> POST === 1
    let genTruncPosts = 0;
    await assert.rejects(
      () => mediaGen.callImageGeneration({
        baseUrl: 'https://mock-img.example.test/v1',
        apiKey: 'sk-mock-img-key',
        model: 'gpt-image-1',
        prompt: '残缺响应',
        outPngPath: path.join(tmp, 'gen-trunc.png'),
        maxTransientRetries: 3,
        retryDelaysMs: [5, 5],
        fetchImpl: async (_url, init = {}) => {
          if (String(init.method || 'GET').toUpperCase() === 'POST') genTruncPosts += 1;
          return new Response('{"data":[{"b64_json":"BROKEN', {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        },
      }),
      /可能已受理并扣费.*服务商后台确认/,
    );
    assert.equal(genTruncPosts, 1, '生图 generations 遇残缺 JSON 绝不可重发 POST');

    // 3. edits 分支遇 TimeoutError -> POST === 1，绝不重试也不降级到 /images/generations
    const editTimeoutUrls = [];
    const editTimeoutKeys = [];
    await assert.rejects(
      () => mediaGen.callImageGeneration({
        baseUrl: 'https://mock-img.example.test/v1',
        apiKey: 'sk-mock-img-key',
        model: 'gpt-image-1',
        prompt: '参考图重绘',
        refImagePaths: [refPng],
        outPngPath: path.join(tmp, 'edit-to.png'),
        maxTransientRetries: 3,
        retryDelaysMs: [5, 5],
        fetchImpl: async (url, init = {}) => {
          editTimeoutUrls.push(String(url));
          editTimeoutKeys.push(init.headers?.['Idempotency-Key'] || '');
          throw makeTimeoutError();
        },
      }),
      /可能已受理并扣费.*服务商后台确认/,
    );
    assert.equal(editTimeoutUrls.length, 1, '生图 edits 遇 TimeoutError 绝不可重发或降级');
    assert.match(editTimeoutUrls[0], /\/images\/edits$/);
    assert.match(editTimeoutKeys[0], /^[0-9a-f-]{36}$/i);

    // 4. edits 分支遇残缺 JSON -> POST === 1，绝不降级
    const editTruncUrls = [];
    await assert.rejects(
      () => mediaGen.callImageGeneration({
        baseUrl: 'https://mock-img.example.test/v1',
        apiKey: 'sk-mock-img-key',
        model: 'gpt-image-1',
        prompt: '参考图残缺 JSON',
        refImagePaths: [refPng],
        outPngPath: path.join(tmp, 'edit-trunc.png'),
        maxTransientRetries: 3,
        retryDelaysMs: [5, 5],
        fetchImpl: async (url) => {
          editTruncUrls.push(String(url));
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => { throw new SyntaxError('Unterminated string in JSON'); },
          };
        },
      }),
      /可能已受理并扣费.*服务商后台确认/,
    );
    assert.equal(editTruncUrls.length, 1);

    // 5. 确定未到达上游的网络错误(ECONNREFUSED)受控重试且复用同一 Idempotency-Key
    let refusedCalls = 0;
    const refusedKeys = [];
    const okPng = path.join(tmp, 'refused-recover.png');
    await mediaGen.callImageGeneration({
      baseUrl: 'https://mock-img.example.test/v1',
      apiKey: 'sk-mock-img-key',
      model: 'gpt-image-1',
      prompt: '连接被拒恢复',
      outPngPath: okPng,
      maxTransientRetries: 2,
      retryDelaysMs: [5, 5],
      fetchImpl: async (_url, init = {}) => {
        refusedCalls += 1;
        refusedKeys.push(init.headers?.['Idempotency-Key'] || '');
        if (refusedCalls === 1) {
          const e = new Error('connect ECONNREFUSED 127.0.0.1:443');
          e.code = 'ECONNREFUSED';
          throw e;
        }
        return new Response(JSON.stringify({ data: [{ b64_json: PNG_B64 }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });
    assert.equal(refusedCalls, 2);
    assert.ok(refusedKeys[0] && refusedKeys[0] === refusedKeys[1], '重试必须复用同一个 Idempotency-Key');
    assert.equal(fs.existsSync(okPng), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('V003-01B: 生视频提交(通用与方舟)遇 TimeoutError 与残缺 JSON 严格仅 POST 1 次、带 Idempotency-Key 且抛中文防扣费提示', async () => {
  const tmp = makeTempDir('zaowu-v003-vid-');
  try {
    // 1. 通用视频提交 TimeoutError
    let vidToPosts = 0;
    const vidToKeys = [];
    await assert.rejects(
      () => mediaGen.callVideoGeneration({
        baseUrl: 'https://mock-vid.example.test/v1',
        apiKey: 'sk-mock-vid',
        model: 'sora-2',
        prompt: '海浪拍岸',
        outMp4Path: path.join(tmp, 'v-to.mp4'),
        maxTransientRetries: 3,
        retryDelaysMs: [5, 5],
        fetchImpl: async (_url, init = {}) => {
          if (String(init.method || 'GET').toUpperCase() === 'POST') {
            vidToPosts += 1;
            vidToKeys.push(init.headers?.['Idempotency-Key'] || '');
          }
          throw makeTimeoutError();
        },
      }),
      /可能已受理并扣费.*服务商后台确认/,
    );
    assert.equal(vidToPosts, 1, '通用生视频提交遇 TimeoutError 必须仅 POST 1 次');
    assert.match(vidToKeys[0], /^[0-9a-f-]{36}$/i);

    // 2. 通用视频提交残缺 JSON
    let vidTruncPosts = 0;
    const vidTruncKeys = [];
    await assert.rejects(
      () => mediaGen.callVideoGeneration({
        baseUrl: 'https://mock-vid.example.test/v1',
        apiKey: 'sk-mock-vid',
        model: 'sora-2',
        prompt: '海浪残缺响应',
        outMp4Path: path.join(tmp, 'v-trunc.mp4'),
        maxTransientRetries: 3,
        retryDelaysMs: [5, 5],
        fetchImpl: async (_url, init = {}) => {
          if (String(init.method || 'GET').toUpperCase() === 'POST') {
            vidTruncPosts += 1;
            vidTruncKeys.push(init.headers?.['Idempotency-Key'] || '');
          }
          return new Response('{"id":"vid_broken', {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        },
      }),
      /可能已受理并扣费.*服务商后台确认/,
    );
    assert.equal(vidTruncPosts, 1, '通用生视频提交遇残缺 JSON 必须仅 POST 1 次');
    assert.match(vidTruncKeys[0], /^[0-9a-f-]{36}$/i);

    // 3. 方舟 Ark 视频提交 TimeoutError
    let arkToPosts = 0;
    const arkToKeys = [];
    await assert.rejects(
      () => mediaGen.callVideoGeneration({
        baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        apiKey: 'ark-secret-key',
        model: 'doubao-seedance-1-0-pro-250528',
        prompt: '方舟超时测试',
        outMp4Path: path.join(tmp, 'ark-to.mp4'),
        maxTransientRetries: 3,
        retryDelaysMs: [5, 5],
        fetchImpl: async (_url, init = {}) => {
          if (String(init.method || 'GET').toUpperCase() === 'POST') {
            arkToPosts += 1;
            arkToKeys.push(init.headers?.['Idempotency-Key'] || '');
          }
          throw makeTimeoutError();
        },
      }),
      /可能已受理并扣费.*服务商后台确认/,
    );
    assert.equal(arkToPosts, 1, '方舟视频提交遇 TimeoutError 必须仅 POST 1 次');
    assert.match(arkToKeys[0], /^[0-9a-f-]{36}$/i);

    // 4. 方舟 Ark 视频提交残缺 JSON
    let arkTruncPosts = 0;
    const arkTruncKeys = [];
    await assert.rejects(
      () => mediaGen.callVideoGeneration({
        baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        apiKey: 'ark-secret-key',
        model: 'doubao-seedance-1-0-pro-250528',
        prompt: '方舟残缺 JSON 测试',
        outMp4Path: path.join(tmp, 'ark-trunc.mp4'),
        maxTransientRetries: 3,
        retryDelaysMs: [5, 5],
        fetchImpl: async (_url, init = {}) => {
          if (String(init.method || 'GET').toUpperCase() === 'POST') {
            arkTruncPosts += 1;
            arkTruncKeys.push(init.headers?.['Idempotency-Key'] || '');
          }
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => { throw new SyntaxError('Unexpected end of JSON input'); },
          };
        },
      }),
      /可能已受理并扣费.*服务商后台确认/,
    );
    assert.equal(arkTruncPosts, 1, '方舟视频提交遇残缺 JSON 必须仅 POST 1 次');
    assert.match(arkTruncKeys[0], /^[0-9a-f-]{36}$/i);

    // 5. 生视频 429 限流重试复用同一 Idempotency-Key 并完成下载
    const vid429Keys = [];
    const out429 = path.join(tmp, 'vid-429.mp4');
    const okRes = await mediaGen.callVideoGeneration({
      baseUrl: 'https://mock-vid.example.test/v1',
      apiKey: 'sk-mock-vid',
      model: 'sora-2',
      prompt: '429 恢复测试',
      outMp4Path: out429,
      pollIntervalMs: 5,
      maxTransientRetries: 2,
      retryDelaysMs: [5, 5],
      fetchImpl: async (url, init = {}) => {
        const u = String(url);
        if (u.endsWith('/videos/generations')) {
          vid429Keys.push(init.headers?.['Idempotency-Key'] || '');
          if (vid429Keys.length === 1) {
            return new Response('rate limit', { status: 429, headers: { 'retry-after': '0' } });
          }
          return new Response(JSON.stringify({ id: 'vid_ok_429', video_url: 'https://mock-vid.example.test/out.mp4' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (u === 'https://mock-vid.example.test/out.mp4') {
          return new Response(FAKE_MP4, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
        }
        throw new Error(`unexpected url: ${u}`);
      },
    });
    assert.equal(okRes.ok, true);
    assert.equal(vid429Keys.length, 2);
    assert.ok(vid429Keys[0] && vid429Keys[0] === vid429Keys[1], '生视频 429 重试必须复用同一 Idempotency-Key');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('V003-02: 安全权限审批事件带中文 toolLabel 且 DirectorPanel 审批卡不裸露内部工具名并支持长参数展开', async () => {
  // 1. 映射覆盖与中文兜底
  for (const tool of agentTools.AGENT_TOOLS_SCHEMA) {
    assert.ok(TOOL_CATEGORY_LABELS[tool.name], `工具 ${tool.name} 缺少中文映射`);
    assert.notEqual(getToolDisplayLabel(tool.name, ''), tool.name);
  }
  assert.equal(getToolDisplayLabel('run_shell_command', ''), '命令行工具');
  assert.equal(getToolDisplayLabel('run_shell_command', 'run_shell_command'), '命令行工具');
  assert.equal(getToolDisplayLabel('unknown_internal_tool', ''), '扩展工具操作');

  // 2. 编排器触发 permission_request 下发中文 toolLabel
  const tmp = makeTempDir('zaowu-v003-perm-');
  try {
    const events = [];
    let orch;
    orch = createAgentOrchestrator({
      getProviderConfig: () => ({
        baseUrl: 'https://mock-llm.example.test/v1',
        apiKey: 'sk-mock-llm',
        llmModel: 'mock-llm',
        apiProtocol: 'openai_chat',
      }),
      getOutputBaseDir: () => tmp,
      getUserWorkflowsDir: () => tmp,
      getExtensionsDir: () => tmp,
      getUiPrefs: () => ({ agentPrefs: { permissionMode: 'ask', chatMode: 'agent' } }),
      onAgentEvent: (ev) => {
        events.push(ev);
        if (ev.type === 'agent:permission_request') {
          setImmediate(() => orch.resolvePermission(ev.requestId, 'deny'));
        }
      },
    });

    let round = 0;
    await orch.runAgentTurn({
      sessionId: 'sess_perm_label',
      chatSessionId: 'chat_perm_label',
      userMessage: '执行命令查看目录',
      fetchImpl: async () => {
        round += 1;
        if (round === 1) {
          return new Response(JSON.stringify({
            choices: [{
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [{
                  id: 'tc_shell_1',
                  type: 'function',
                  function: {
                    name: 'run_shell_command',
                    arguments: JSON.stringify({ command: 'echo hello && whoami' }),
                  },
                }],
              },
            }],
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: '已收到拒绝。' } }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });

    const permEv = events.find((e) => e.type === 'agent:permission_request');
    assert.ok(permEv, '必须下发 agent:permission_request 事件');
    assert.equal(permEv.toolName, 'run_shell_command');
    assert.equal(permEv.toolLabel, '命令行工具');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // 3. DirectorPanel.jsx 审批卡本体静态校验
  const dpSrc = fs.readFileSync(path.join(ROOT, 'src/components/DirectorPanel.jsx'), 'utf8');
  assert.equal(dpSrc.includes('{pendingPerm.toolName}'), false, '审批卡禁止直接裸露 pendingPerm.toolName');
  assert.equal(dpSrc.includes('getToolDisplayLabel(pendingPerm.toolName, pendingPerm.toolLabel)'), true);
  assert.equal(dpSrc.includes('zw-perm-args'), true);
  assert.equal(dpSrc.includes('director.permArgsExpand'), true);
});

test('V003-03: 只读命令白名单真实路径边界校验（全部系统路径/盘符/穿越/危险参数判 dangerous，沙盒内放行）', () => {
  const tmpRoot = makeTempDir('zaowu-v003-sbx-');
  const sandboxDir = path.join(tmpRoot, 'sandbox');
  const siblingDir = path.join(tmpRoot, 'sandbox2');
  fs.mkdirSync(path.join(sandboxDir, 'shots'), { recursive: true });
  fs.mkdirSync(siblingDir, { recursive: true });
  const ctx = { outputBaseDir: sandboxDir, workspaceDir: path.join(sandboxDir, 'shots') };

  try {
    const bypassCommands = [
      'ls /etc',
      'ls /etc/passwd',
      'dir /etc',
      'dir C:\\Windows',
      'dir C:\\Windows\\',
      'dir C:/Windows',
      'dir C:/Users/demo',
      'dir C:\\Users\\demo\\',
      'dir D:\\',
      'dir D:/',
      'dir C:',
      'dir ~',
      'ls ~/',
      'ls ..',
      'dir ../sandbox2',
      'ls ../../etc/passwd',
      'ffprobe -i C:/Windows/win.ini',
      'ffprobe -i C:\\Windows\\win.ini',
      'ffprobe -report -i clip.mp4',
      'ffprobe -o leak.txt -i clip.mp4',
      'ffprobe --output=leak.txt -i clip.mp4',
      `dir "${siblingDir}"`,
      `ls "${path.join(siblingDir, 'a.txt')}"`,
      'ffprobe -i file:///etc/passwd',
    ];
    for (const cmd of bypassCommands) {
      for (const testCtx of [{}, ctx]) {
        const risk = agentTools.classifyToolRisk('run_shell_command', { command: cmd }, testCtx);
        assert.equal(risk.level, 'dangerous', `绕过命令必须判为 dangerous: ${cmd} (实际 ${risk.level})`);
        assert.equal(agentTools.shouldRequireApproval('auto', risk), true);
        assert.equal(agentTools.shouldRequireApproval('allow_all', risk), true);
      }
    }

    // args.cwd 越界必须拦截
    const cwdEscapeRisk = agentTools.classifyToolRisk(
      'run_shell_command',
      { command: 'dir .', cwd: 'C:\\Windows' },
      ctx,
    );
    assert.equal(cwdEscapeRisk.level, 'dangerous', '越界 args.cwd 必须判为 dangerous');

    // 受管沙盒内合法只读命令 & 纯查询保持 safe
    const insideShot = path.join(sandboxDir, 'shots', 'shot1.mp4');
    const safeCommands = [
      'ffmpeg -version',
      'ffprobe -version',
      'node -v',
      'python --version',
      'git status',
      'git log --oneline',
      'dir',
      'dir /b shots',
      'ls -la',
      'ls ./clip.mp4',
      `dir "${path.join(sandboxDir, 'shots')}"`,
      `ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 -i "${insideShot}"`,
    ];
    for (const cmd of safeCommands) {
      const risk = agentTools.classifyToolRisk('run_shell_command', { command: cmd }, ctx);
      assert.equal(risk.level, 'safe', `沙盒内合法只读或纯查询应为 safe: ${cmd} (实际 ${risk.level}: ${risk.reason})`);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('V003-04: Gemini 密钥与原串脱敏、404 带脱敏 URL、协同口令哈希落盘与迁移、CORS 拒 null 与 run.cjs 脱敏', async () => {
  // 1. Gemini AIza... 与任意 apiKey 原串脱敏 + 404 带出脱敏后实际请求 URL（去敏感 query 参数）
  const geminiKey = 'AIzaSyDummyMockGeminiKey1234567890';
  const customKey = 'my-secret-custom-token-8899';
  const msg1 = mediaGen.sanitizeUpstreamErrorBody(
    `Invalid key ${geminiKey} and ${customKey}`,
    400,
    'application/json',
    { apiKey: customKey },
  );
  assert.doesNotMatch(msg1, new RegExp(geminiKey));
  assert.doesNotMatch(msg1, new RegExp(customKey));
  assert.ok(msg1.includes('<KEY>'));

  const msg404 = mediaGen.sanitizeUpstreamErrorBody(
    '<html><title>404 Not Found</title></html>',
    404,
    'text/html',
    {
      apiKey: geminiKey,
      requestUrl: `https://generativelanguage.googleapis.com/v1beta/openai/images/generations?key=${geminiKey}&api_key=${customKey}&foo=bar`,
    },
  );
  assert.match(msg404, /HTTP 404/);
  assert.match(msg404, /https:\/\/generativelanguage\.googleapis\.com\/v1beta\/openai\/images\/generations\?foo=bar/);
  assert.doesNotMatch(msg404, new RegExp(geminiKey));
  assert.doesNotMatch(msg404, new RegExp(customKey));
  assert.doesNotMatch(msg404, /[?&](?:key|api_key)=/i);

  const tmpImg = makeTempDir('zaowu-v003-404-');
  try {
    await assert.rejects(
      () => mediaGen.callImageGeneration({
        baseUrl: 'https://mock-404.example.test',
        apiKey: geminiKey,
        model: 'gemini-2.5-flash-image',
        prompt: '测试 404 URL',
        outPngPath: path.join(tmpImg, 'x.png'),
        fetchImpl: async () => new Response(JSON.stringify({ error: { message: `bad ${geminiKey}` } }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        }),
      }),
      (err) => err?.httpStatus === 404
        && /https:\/\/mock-404\.example\.test\/v1\/images\/generations/.test(err.message)
        && !err.message.includes(geminiKey),
    );
  } finally {
    fs.rmSync(tmpImg, { recursive: true, force: true });
  }

  // 2. collab-state.json 落盘无明文口令、旧明文迁移兼容、Origin: null 拒回写 ACAO
  const collabDir = makeTempDir('zaowu-v003-collab-');
  const engine = createCollabEngine({ dataDir: collabDir, roomCode: '' });
  try {
    const code = engine.getRoomCode();
    assert.ok(code && code.length >= 8);
    const stateFile = path.join(collabDir, 'collab-state.json');
    assert.equal(fs.existsSync(stateFile), true);
    const diskRaw = fs.readFileSync(stateFile, 'utf8');
    const diskJson = JSON.parse(diskRaw);
    assert.equal(Object.prototype.hasOwnProperty.call(diskJson, 'roomCode'), false, 'collab-state.json 不得落盘明文 roomCode');
    assert.equal(diskRaw.includes(code), false, 'collab-state.json 文件内容不得包含明文口令');
    assert.ok(diskJson.roomCodeHash && diskJson.roomCodeSalt);

    const bound = await engine.listen(0, '127.0.0.1');
    const nullOriginRes = await fetch(`http://127.0.0.1:${bound.port}/api/health`, {
      headers: { Origin: 'null' },
    });
    assert.equal(nullOriginRes.status, 200);
    assert.equal(nullOriginRes.headers.get('access-control-allow-origin'), null, 'Origin: null 绝不得回写 Access-Control-Allow-Origin');

    const localOriginRes = await fetch(`http://127.0.0.1:${bound.port}/api/health`, {
      headers: { Origin: 'http://127.0.0.1:5173' },
    });
    assert.equal(localOriginRes.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5173');
  } finally {
    await engine.close();
  }

  // 旧版明文 collab-state.json 加载时迁移并清除明文
  const legacyCode = 'LEGACY-ROOM-9988';
  fs.writeFileSync(path.join(collabDir, 'collab-state.json'), JSON.stringify({
    roomCode: legacyCode,
    roomName: '旧版协同房间',
    roles: [],
    sharedSops: [],
    tasks: [],
    runs: [],
    assets: {},
  }), 'utf8');
  const migratedEngine = createCollabEngine({ dataDir: collabDir, roomCode: '' });
  try {
    assert.equal(migratedEngine.getRoomCode(), legacyCode);
    const afterDisk = fs.readFileSync(path.join(collabDir, 'collab-state.json'), 'utf8');
    assert.equal(afterDisk.includes(legacyCode), false, '旧明文迁移后磁盘不得残留明文口令');
    const afterJson = JSON.parse(afterDisk);
    assert.ok(afterJson.roomCodeHash && afterJson.roomCodeSalt);
    assert.equal(Object.prototype.hasOwnProperty.call(afterJson, 'roomCode'), false);

    const bound2 = await migratedEngine.listen(0, '127.0.0.1');
    const ok2 = await fetch(`http://127.0.0.1:${bound2.port}/api/collab/state`, {
      headers: { 'X-ZaoWu-Room-Code': legacyCode },
    });
    assert.equal(ok2.status, 200);
    const bad2 = await fetch(`http://127.0.0.1:${bound2.port}/api/collab/state`, {
      headers: { 'X-ZaoWu-Room-Code': 'WRONG-CODE' },
    });
    assert.equal(bad2.status, 403);
  } finally {
    await migratedEngine.close();
    fs.rmSync(collabDir, { recursive: true, force: true });
  }

  // 3. redactForCollab 与 electron/ipc/run.cjs 协同出口脱敏校验
  const redacted = redactForCollab({
    token: 'secret-token',
    note: `使用 ${geminiKey} 和 Bearer sk-live-abcdefg999 在 C:\\Users\\alice\\Videos\\out.mp4`,
    unixPath: '/home/bob/work/clip.mp4',
  });
  assert.equal(redacted.token, '<REDACTED>');
  assert.doesNotMatch(redacted.note, new RegExp(geminiKey));
  assert.doesNotMatch(redacted.note, /sk-live-abcdefg999/);
  assert.doesNotMatch(redacted.note, /Users\\alice/);
  assert.doesNotMatch(redacted.unixPath, /\/home\/bob/);

  const merged = mergeCollabReviewedOutput(
    { endingLine: '原词', mp4Path: 'C:\\Users\\alice\\out.mp4' },
    { endingLine: '审核改词', mp4Path: '~\\out.mp4' },
  );
  assert.equal(merged.endingLine, '审核改词');
  assert.equal(merged.mp4Path, 'C:\\Users\\alice\\out.mp4', '协同脱敏占位不得覆写本地真实路径');

  // 实测 registerRunIpc 协同出口确实调用 redactForCollab
  const runTmp = makeTempDir('zaowu-v003-runipc-');
  try {
    const syncPayloads = [];
    const handlers = {};
    const noop = () => {};
    registerRunIpc({
      app: {},
      BrowserWindow: null,
      ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
      dialog: {},
      session: null,
      path,
      fs,
      topoSortNodes: (nodes) => ({ ok: true, orderedNodes: nodes }),
      sliceSubgraphFrom: (nodes) => nodes,
      workflowRunner: {
        startWorkflowRun: ({ onEvent }) => {
          onEvent({
            type: 'node:waiting_review',
            nodeId: 'n_rev',
            nodeTitle: `审核 ${geminiKey}`,
            output: {
              endingLine: `使用 Bearer ${geminiKey}`,
              filePath: 'C:\\Users\\alice\\secret\\clip.mp4',
            },
          });
          return {
            promise: Promise.resolve({ ok: true }),
            resumeReview: noop,
            cancel: noop,
          };
        },
      },
      projectStore: {
        UNGROUPED_PROJECT_ID: 'ungrouped',
        findProjectBySession: () => null,
        recordRun: noop,
        addArtifact: noop,
        listProjects: () => [],
      },
      activeRuns: new Map(),
      batchManager: {},
      outputPaths: { resolveOutputDir: ({ baseDir }) => baseDir },
      allowMediaRoot: noop,
      allowMediaPathsFromObject: noop,
      ALLOWED_ARTIFACT_SAVE_EXT: new Set(),
      collabClient: {
        getStatus: () => ({ connected: true }),
        syncRunProgress: async (p) => { syncPayloads.push({ kind: 'progress', p }); },
        dispatchTaskAndAwait: async (p) => {
          syncPayloads.push({ kind: 'task', p });
          return { editedOutput: p.payload };
        },
      },
      runHistoryStore: {
        initRun: noop,
        applyRunEvent: () => ({ status: 'waiting_review' }),
      },
      agentOrchestrator: {},
      ensureProjectsBootstrapped: noop,
      getMainWindow: () => null,
      getUserWorkflowsDir: () => runTmp,
      getOutputBaseDir: () => runTmp,
      getDefaultOutputBaseDir: () => runTmp,
      getProjectsDir: () => runTmp,
      isPathInsideDir: () => true,
      resolvePathWithExistingAncestor: (p) => p,
      resolveRealDir: (p) => p,
      getFeishuConfig: () => ({}),
      getFfmpegInfo: () => ({ ok: false }),
      getRuntimeProvider: () => ({}),
      renderHtmlToPng: null,
      captureWebPage: null,
      captureAnimationFrames: null,
    });

    await handlers['run:start']({}, {
      sop: {
        meta: { id: 'sop_r1', name: `项目 ${geminiKey}` },
        nodes: [{ id: 'n_rev', title: '审核', kind: 'review' }],
        edges: [],
      },
      inputs: {},
    });
    const dumped = JSON.stringify(syncPayloads);
    assert.ok(syncPayloads.length >= 2);
    assert.doesNotMatch(dumped, new RegExp(geminiKey));
    assert.doesNotMatch(dumped, /Users\\\\alice|Users\\alice/);
  } finally {
    fs.rmSync(runTmp, { recursive: true, force: true });
  }
});

test('V003-05: shared/i18n.cjs 翻译语言包与 Select FFmpeg Executable 文案彻底同步', () => {
  const tZh = createTranslator('zh-CN');
  const tEn = createTranslator('en-US');
  assert.equal(tZh('thinking.downloadPack'), '下载翻译语言包 (36MB)');
  assert.equal(tEn('thinking.downloadPack'), 'Download Translation Pack (36MB)');
  assert.equal(tEn('settings.general.pickFfmpeg'), 'Select FFmpeg Executable');

  const i18nSrc = fs.readFileSync(path.join(ROOT, 'shared/i18n.cjs'), 'utf8');
  assert.equal(i18nSrc.includes('下载离线包 (36MB)'), false);
  assert.equal(i18nSrc.includes('Download Offline Pack (36MB)'), false);
  assert.equal(i18nSrc.includes('Select ffmpeg.exe'), false);
});

test('V003-06: 3D 导演台 Ctrl+Z 仅在 open=true 且非输入元素时拦截，以及追问卡不把时长选项错配给 topic/audience', async () => {
  const vm = require('node:vm');
  // 1. Stage3DViewport.jsx Ctrl+Z 守卫验证与行为级模拟
  const s3dSrc = fs.readFileSync(path.join(ROOT, 'src/components/Stage3DViewport.jsx'), 'utf8');
  const undoFnIdx = s3dSrc.indexOf('const onUndo = (e) =>');
  assert.ok(undoFnIdx >= 0, '必须存在 onUndo 处理函数');
  const effectStart = s3dSrc.lastIndexOf('useEffect(', undoFnIdx);
  const effectEnd = s3dSrc.indexOf('}, [open]);', undoFnIdx);
  assert.ok(effectStart >= 0 && effectEnd > undoFnIdx, 'onUndo useEffect 必须把 open 纳入依赖数组 [open]');
  const undoEffectCode = s3dSrc.slice(effectStart, effectEnd + '}, [open]);'.length);
  assert.match(undoEffectCode, /if\s*\(!open\)\s*return/);
  assert.match(undoEffectCode, /INPUT\|TEXTAREA/);
  assert.match(undoEffectCode, /isContentEditable/);

  // 抽出 onUndo 纯函数做行为测试：open=false / INPUT / TEXTAREA / contentEditable 均不拦截，open=true 时拦截并撤销
  const onUndoStart = undoEffectCode.indexOf('const onUndo = (e) =>');
  const onUndoEnd = undoEffectCode.indexOf("window.addEventListener('keydown'", onUndoStart);
  const onUndoSnippet = undoEffectCode.slice(onUndoStart, onUndoEnd);
  const runUndoSimulation = (openVal, target) => {
    let prevented = false;
    let stopped = false;
    let poppedTo = null;
    const ctx = {
      open: openVal,
      sceneUndoRef: { current: [[{ id: 'prev_1' }]] },
      setSceneItems: (v) => { poppedTo = v; },
      setSelectedId: () => {},
    };
    vm.runInNewContext(`${onUndoSnippet}\nthis.__handler = onUndo;`, ctx);
    ctx.__handler({
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      key: 'z',
      target,
      preventDefault: () => { prevented = true; },
      stopPropagation: () => { stopped = true; },
    });
    return { prevented, stopped, poppedTo };
  };

  assert.deepEqual(runUndoSimulation(false, { tagName: 'DIV' }), { prevented: false, stopped: false, poppedTo: null });
  assert.deepEqual(runUndoSimulation(true, { tagName: 'INPUT' }), { prevented: false, stopped: false, poppedTo: null });
  assert.deepEqual(runUndoSimulation(true, { tagName: 'TEXTAREA' }), { prevented: false, stopped: false, poppedTo: null });
  assert.deepEqual(runUndoSimulation(true, { tagName: 'DIV', isContentEditable: true }), { prevented: false, stopped: false, poppedTo: null });
  const activeRes = runUndoSimulation(true, { tagName: 'DIV', isContentEditable: false });
  assert.equal(activeRes.prevented, true);
  assert.equal(activeRes.stopped, true);
  assert.deepEqual(activeRes.poppedTo, [{ id: 'prev_1' }]);

  // 2. assistDirectorBrief 追问卡兜底选项验证
  const sopNoPreset = {
    meta: { id: 'test_sop', name: '测试流程' },
    inputs: [
      { key: 'topic', label: '公益主题', type: 'text' },
      { key: 'audience', label: '目标受众', type: 'text' },
      { key: 'durationSec', label: '目标时长', type: 'text' },
    ],
  };

  // 2a. 缺失 topic 且无预设 options -> quickReplies 不得错配时长选项
  const askTopic = await nodeExecutors.assistDirectorBrief({
    sop: sopNoPreset,
    userMessage: '帮我做个短片',
    providerConfig: { baseUrl: 'https://mock-llm.example.test/v1', apiKey: 'sk-test', llmModel: 'mock-llm' },
    fetchImpl: async () => new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            reply: '好的',
            extractedInputs: {},
            readyToShoot: true,
          }),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  });
  assert.equal(askTopic.readyToShoot, false);
  assert.equal(askTopic.quickReplies.some((q) => /30\s*秒|60\s*秒|15\s*秒/.test(q)), false, '缺失 topic 时严禁错配时长选项');

  // 2b. 仅缺失 audience（无预设 options）-> 给受众引导，不错配时长选项
  const askAudience = await nodeExecutors.assistDirectorBrief({
    sop: sopNoPreset,
    userMessage: '拍关爱独居老人',
    currentInputs: { topic: '关爱独居老人', durationSec: '30 秒' },
    providerConfig: { baseUrl: 'https://mock-llm.example.test/v1', apiKey: 'sk-test', llmModel: 'mock-llm' },
    fetchImpl: async () => new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            reply: '好的',
            extractedInputs: { topic: '关爱独居老人', durationSec: '30 秒' },
            readyToShoot: true,
          }),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  });
  assert.equal(askAudience.readyToShoot, false);
  assert.equal(askAudience.quickReplies.some((q) => /30\s*秒|60\s*秒|15\s*秒/.test(q)), false, '缺失 audience 时严禁错配时长选项');

  // 2c. 仅缺失 durationSec（无预设 options）-> 兜底返回时长选项
  const askDuration = await nodeExecutors.assistDirectorBrief({
    sop: sopNoPreset,
    userMessage: '主题有了受众也有了',
    currentInputs: { topic: '关爱独居老人', audience: '城市青年子女' },
    providerConfig: { baseUrl: 'https://mock-llm.example.test/v1', apiKey: 'sk-test', llmModel: 'mock-llm' },
    fetchImpl: async () => new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            reply: '好的',
            extractedInputs: { topic: '关爱独居老人', audience: '城市青年子女' },
            readyToShoot: true,
          }),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  });
  assert.equal(askDuration.readyToShoot, false);
  assert.equal(askDuration.quickReplies.some((q) => /30\s*秒/.test(q)), true, '仅缺失 durationSec 且无预设 options 时应兜底时长选项');
});
