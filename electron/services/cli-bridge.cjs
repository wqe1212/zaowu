'use strict';
/**
 * 本机 ACP / CLI 助手探测、登录引导与纯本地模型引擎检测：
 * - 已彻底移除 CC Switch 与喜鹊 Magpie 本地反代扫描及一键激活逻辑；
 * - 统一基于 acp-registry.cjs 解析本机 .exe / .cmd / .bat / .ps1（支持穿透 .ps1 解析真实可执行路径）；
 * - 保留兼容旧 CLI 调用入口（cli:// 与 cli_subscription），供未迁移的旧调用方平滑过渡。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFile, execFileSync } = require('child_process');
const { StringDecoder } = require('string_decoder');
const acpRegistry = require('./acp-registry.cjs');
const { createStreamTagSplitter } = require('../../shared/stream-tag-splitter.cjs');

const CLI_TOOL_SPECS = [
  {
    id: 'claude',
    name: 'Claude',
    membershipLabel: 'Claude Pro / Max 会员订阅',
    binaryNames: ['claude'],
    loginCommand: 'claude login',
    officialUrl: 'https://claude.ai',
    baseUrl: 'acp://claude',
    defaultModels: [
      { id: 'claude-sonnet-4-5', kind: 'llm', label: 'claude-sonnet-4-5' },
      { id: 'claude-opus-4-1', kind: 'llm', label: 'claude-opus-4-1' },
      { id: 'claude-haiku-4-5', kind: 'llm', label: 'claude-haiku-4-5' },
    ],
  },
  {
    id: 'codex',
    name: 'ChatGPT',
    membershipLabel: 'ChatGPT Plus / Pro 会员订阅',
    binaryNames: ['codex'],
    loginCommand: 'codex login',
    officialUrl: 'https://chatgpt.com',
    baseUrl: 'acp://chatgpt',
    defaultModels: [
      { id: 'codex-default', kind: 'llm', label: 'codex-default' },
      { id: 'gpt-5', kind: 'llm', label: 'gpt-5' },
      { id: 'o4-mini', kind: 'llm', label: 'o4-mini' },
      { id: 'codex-image-gen', kind: 'image', label: 'ChatGPT / Codex 原生生图（会员额度）' },
    ],
  },
  {
    id: 'gemini',
    name: 'Gemini',
    membershipLabel: 'Google AI 账号授权',
    binaryNames: ['agy', 'gemini'],
    loginCommand: 'agy --login',
    officialUrl: 'https://antigravity.google',
    baseUrl: 'acp://gemini',
    defaultModels: [
      { id: 'gemini-2.5-pro', kind: 'llm', label: 'gemini-2.5-pro' },
      { id: 'gemini-2.5-flash', kind: 'llm', label: 'gemini-2.5-flash' },
      { id: 'antigravity-nano-banana', kind: 'image', label: 'Antigravity Nano Banana 生图（会员额度）' },
    ],
  },
];

const EXTRA_LOGIN_SPECS = {
  opencode: {
    id: 'opencode',
    name: 'OpenCode',
    binaryNames: ['opencode'],
    loginCommand: 'opencode auth login',
    officialUrl: 'https://opencode.ai',
  },
};

function getCandidateBinDirs() {
  return acpRegistry.getCandidateBinDirs();
}

function buildCliChildEnv(binPath = '') {
  const env = { ...process.env };
  const sysRoot = env.SystemRoot || env.WINDIR || 'C:\\Windows';
  const binDir = binPath ? path.dirname(binPath) : '';
  const systemDirs = process.platform === 'win32'
    ? [path.join(sysRoot, 'System32'), sysRoot, path.join(sysRoot, 'System32', 'Wbem')]
    : ['/usr/bin', '/bin'];
  const merged = Array.from(new Set([
    binDir,
    ...getCandidateBinDirs(),
    ...systemDirs,
  ].filter(Boolean))).join(path.delimiter);
  delete env.Path;
  env.PATH = merged;
  env.PYTHONIOENCODING = 'utf-8';
  env.LANG = 'en_US.UTF-8';
  env.FORCE_COLOR = '0';
  env.NO_COLOR = '1';
  return env;
}

function quoteCmdArg(arg) {
  const s = String(arg ?? '');
  if (!s) return '""';
  if (/[\s"&|<>^()%!]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buildWinCmdArgs(binPath, args = []) {
  const cmdStr = [`"${String(binPath)}"`, ...args.map(quoteCmdArg)].join(' ');
  return ['/d', '/s', '/c', `"${cmdStr}"`];
}

function resolveCommandBinary(binName, options = {}) {
  return acpRegistry.resolveCommandBinary(binName, options);
}

function probeVersion(binPath) {
  if (!binPath) return '';
  try {
    const spec = acpRegistry.resolveExecutableSpec(binPath, ['--version']);
    if (!spec) return '';
    const opts = {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
      cwd: os.tmpdir(),
      env: buildCliChildEnv(spec.command),
      ...(spec.isCmd ? { windowsVerbatimArguments: true } : {}),
    };
    const out = spec.isCmd
      ? execFileSync('cmd.exe', buildWinCmdArgs(spec.command, spec.args), opts)
      : (spec.isPs1
        ? execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', spec.command, ...spec.args], opts)
        : execFileSync(spec.command, spec.args, opts));
    return String(out || '').trim().split(/\r?\n/)[0].slice(0, 60);
  } catch {
    return '';
  }
}

function probeVersionAsync(binPath) {
  if (!binPath) return Promise.resolve('');
  const spec = acpRegistry.resolveExecutableSpec(binPath, ['--version']);
  if (!spec) return Promise.resolve('');
  const cmd = spec.isCmd ? 'cmd.exe' : (spec.isPs1 ? 'powershell.exe' : spec.command);
  const args = spec.isCmd
    ? buildWinCmdArgs(spec.command, spec.args)
    : (spec.isPs1 ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', spec.command, ...spec.args] : spec.args);
  const opts = {
    encoding: 'utf8',
    timeout: 8000,
    windowsHide: true,
    cwd: os.tmpdir(),
    env: buildCliChildEnv(spec.command),
    ...(spec.isCmd && process.platform === 'win32' ? { windowsVerbatimArguments: true } : {}),
  };
  return new Promise((resolve) => {
    execFile(cmd, args, opts, (err, stdout) => {
      if (err) { resolve(''); return; }
      resolve(String(stdout || '').trim().split(/\r?\n/)[0].slice(0, 60));
    });
  });
}

function detectCliTools({ skipVersionProbe = false } = {}) {
  return CLI_TOOL_SPECS.map((spec) => {
    let resolvedPath = '';
    for (const name of spec.binaryNames) {
      resolvedPath = resolveCommandBinary(name);
      if (resolvedPath) break;
    }
    const installed = Boolean(resolvedPath);
    const version = installed && !skipVersionProbe ? probeVersion(resolvedPath) : '';
    return {
      id: spec.id,
      name: spec.name,
      membershipLabel: spec.membershipLabel,
      command: spec.binaryNames[0],
      resolvedPath,
      installed,
      version,
      loginCommand: spec.loginCommand,
      officialUrl: spec.officialUrl,
      baseUrl: spec.baseUrl,
      defaultModels: spec.defaultModels,
    };
  });
}

async function detectCliToolsAsync({ skipVersionProbe = false } = {}) {
  return Promise.all(CLI_TOOL_SPECS.map(async (spec) => {
    let resolvedPath = '';
    for (const name of spec.binaryNames) {
      resolvedPath = resolveCommandBinary(name);
      if (resolvedPath) break;
    }
    const installed = Boolean(resolvedPath);
    const version = installed && !skipVersionProbe ? await probeVersionAsync(resolvedPath) : '';
    return {
      id: spec.id,
      name: spec.name,
      membershipLabel: spec.membershipLabel,
      command: spec.binaryNames[0],
      resolvedPath,
      installed,
      version,
      loginCommand: spec.loginCommand,
      officialUrl: spec.officialUrl,
      baseUrl: spec.baseUrl,
      defaultModels: spec.defaultModels,
    };
  }));
}

function parseCliTarget(baseUrl = '', model = '', apiProtocol = '') {
  const rawBase = String(baseUrl || '').trim();
  const rawModel = String(model || '').trim().toLowerCase();
  const m = /^cli:\/\/([a-z0-9_-]+)/i.exec(rawBase);
  if (m) return m[1].toLowerCase();
  if (apiProtocol === 'cli_subscription') {
    if (rawModel.includes('codex') || rawModel.includes('gpt') || /^o[134]/.test(rawModel)) return 'codex';
    if (rawModel.includes('gemini')) return 'gemini';
    if (rawModel.includes('opencode')) return 'opencode';
    return 'claude';
  }
  return '';
}

function getCliModels(baseUrl = '') {
  const cliId = parseCliTarget(baseUrl, '', 'cli_subscription');
  const spec = CLI_TOOL_SPECS.find((s) => s.id === cliId);
  if (spec) return spec.defaultModels;
  return CLI_TOOL_SPECS.flatMap((s) => s.defaultModels);
}

function launchCliLogin(cliId, { shell, userDataDir = '' } = {}) {
  const mappedId = cliId === 'chatgpt' ? 'codex' : cliId;
  const spec = EXTRA_LOGIN_SPECS[mappedId] || CLI_TOOL_SPECS.find((s) => s.id === mappedId) || CLI_TOOL_SPECS[0];
  let resolved = '';
  for (const name of spec.binaryNames) {
    resolved = resolveCommandBinary(name, { userDataDir });
    if (resolved) break;
  }
  if (!resolved) {
    if (shell?.openExternal) {
      shell.openExternal(spec.officialUrl).catch(() => {});
    }
    return {
      ok: false,
      installed: false,
      error: `本机尚未安装 ${spec.name}，可先点击「下载运行时」或前往官网：${spec.officialUrl}`,
    };
  }
  if (process.platform === 'win32') {
    const execSpec = acpRegistry.resolveExecutableSpec(resolved, []);
    const binDir = path.dirname(execSpec?.command || resolved);
    const loginArgs = spec.loginCommand.replace(/^\S+\s*/, '');
    const innerCmd = execSpec?.prefixArgs?.length
      ? `"${execSpec.command}" "${execSpec.prefixArgs[0]}" ${loginArgs}`
      : `"${execSpec?.command || resolved}" ${loginArgs}`;
    const cmdLine = `set "PATH=${binDir};%PATH%" && ${innerCmd}`;
    const child = spawn('cmd.exe', ['/c', 'start', `"${spec.name} 登录授权"`, 'cmd.exe', '/k', cmdLine], {
      detached: true,
      cwd: os.tmpdir(),
      env: buildCliChildEnv(resolved),
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
    return {
      ok: true,
      installed: true,
      message: `已打开终端窗口执行「${spec.loginCommand}」，请在弹出的浏览器中完成账号授权。`,
    };
  }
  if (shell?.openExternal) {
    shell.openExternal(spec.officialUrl).catch(() => {});
  }
  return {
    ok: true,
    installed: true,
    message: `请在终端执行「${spec.loginCommand}」完成账号登录授权。`,
  };
}

function buildCliPrompt({ systemPrompt = '', userPrompt = '', messages = null, tools = null, expectJson = false }) {
  const parts = [];
  if (systemPrompt) {
    parts.push(`=== SYSTEM INSTRUCTIONS ===\n${systemPrompt}`);
  }
  if (Array.isArray(tools) && tools.length > 0) {
    const toolGuide = tools.map((t) => (
      `- ${t.name}: ${t.description || ''} | params: ${JSON.stringify(t.parameters || {})}`
    )).join('\n');
    parts.push([
      '=== AVAILABLE TOOLS ===',
      '如果你需要调用下列工具，请严格使用 <｜DSML｜invoke name="工具名"><｜DSML｜parameter name="参数名" string="true">参数值</｜DSML｜parameter></｜DSML｜invoke> 格式输出调用块；不需要调用工具时，直接用自然中文作答。',
      toolGuide,
    ].join('\n'));
  }
  if (expectJson) {
    parts.push('=== FORMAT REQUIREMENT ===\n你必须仅输出一个合法的 JSON 对象，不要包含额外的 Markdown 说明文字。');
  }
  if (Array.isArray(messages) && messages.length > 0) {
    parts.push('=== CONVERSATION ===');
    for (const m of messages) {
      if (!m || !m.role) continue;
      if (m.role === 'tool') {
        parts.push(`[Tool Result (${m.name || ''})]: ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content || {})}`);
      } else if (m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
        parts.push(`[Assistant Tool Calls]: ${JSON.stringify(m.toolCalls)}\n${m.content || ''}`);
      } else {
        parts.push(`[${m.role.toUpperCase()}]: ${String(m.content || '')}`);
      }
    }
  } else if (userPrompt) {
    parts.push(`=== USER REQUEST ===\n${userPrompt}`);
  }
  return parts.join('\n\n');
}

function parseLightweightDsml(text) {
  const raw = String(text || '');
  if (!/<[|｜]\s*DSML\s*[|｜]/i.test(raw)) return [];
  const results = [];
  const invokeRe = /<[|｜]\s*DSML\s*[|｜]\s*invoke\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/[|｜]\s*DSML\s*[|｜]\s*invoke>/gi;
  let m;
  while ((m = invokeRe.exec(raw)) !== null) {
    const toolName = String(m[1] || '').trim();
    const body = m[2] || '';
    const args = {};
    const paramRe = /<[|｜]\s*DSML\s*[|｜]\s*parameter\s+name="([^"]+)"(?:\s+string="(true|false)")?[^>]*>([\s\S]*?)<\/[|｜]\s*DSML\s*[|｜]\s*parameter>/gi;
    let pm;
    while ((pm = paramRe.exec(body)) !== null) {
      const pName = String(pm[1] || '').trim();
      const isString = pm[2] === 'true';
      let pVal = (pm[3] || '').trim();
      if (pVal.startsWith('{') || pVal.startsWith('[')) {
        try {
          const parsedJson = JSON.parse(pVal);
          if (parsedJson !== null && typeof parsedJson === 'object') {
            pVal = parsedJson;
          }
        } catch {}
      } else if (!isString && /^(true|false|-?\d+(\.\d+)?)$/i.test(pVal)) {
        try { pVal = JSON.parse(pVal); } catch {}
      }
      if (pName) args[pName] = pVal;
    }
    if (toolName) {
      results.push({ id: `cli_dsml_${results.length + 1}`, name: toolName, args });
    }
  }
  return results;
}

function stripCliMarkers(text) {
  let s = String(text || '');
  s = s.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '');
  s = s.replace(/<[|｜]\s*DSML\s*[|｜]\s*calls>[\s\S]*?(?:<\/[|｜]\s*DSML\s*[|｜]\s*calls>|$)/gi, '');
  s = s.replace(/<[|｜]\s*DSML\s*[|｜]\s*invoke[^>]*>[\s\S]*?(?:<\/[|｜]\s*DSML\s*[|｜]\s*invoke>|$)/gi, '');
  s = s.replace(/<\/?[|｜]\s*DSML\s*[|｜][^>\n]*>?/gi, '');
  return s.trim();
}

function buildCliSpawnSpec(cliId, resolvedBin, model) {
  const cleanModel = String(model || '').trim();
  const isDefaultAlias = !cleanModel || /^(claude-cli|codex-cli|gemini-cli|codex-default)$/i.test(cleanModel);
  if (cliId === 'codex') {
    const args = ['exec', '--skip-git-repo-check', '-'];
    if (!isDefaultAlias) args.splice(1, 0, '-m', cleanModel);
    return acpRegistry.resolveExecutableSpec(resolvedBin, args) || { command: resolvedBin, args };
  }
  if (cliId === 'gemini') {
    const args = ['-p', '-'];
    if (!isDefaultAlias) args.unshift('-m', cleanModel);
    return acpRegistry.resolveExecutableSpec(resolvedBin, args) || { command: resolvedBin, args };
  }
  const args = ['-p', '--output-format', 'text'];
  if (!isDefaultAlias) args.push('--model', cleanModel);
  return acpRegistry.resolveExecutableSpec(resolvedBin, args) || { command: resolvedBin, args };
}

function killProcessTree(child) {
  if (!child) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      execFile('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }, () => {
        try { child.kill(); } catch {}
      });
    } catch {
      try { child.kill(); } catch {}
    }
    return;
  }
  try { child.kill(); } catch {}
}

async function runCliChatCompletion({
  cliId = 'claude',
  model = '',
  systemPrompt = '',
  userPrompt = '',
  messages = null,
  tools = null,
  expectJson = false,
  timeoutMs = 120000,
  abortSignal = null,
  onStreamDelta = null,
  spawnImpl = spawn,
  resolveBinaryImpl = resolveCommandBinary,
}) {
  const spec = CLI_TOOL_SPECS.find((s) => s.id === cliId) || CLI_TOOL_SPECS[0];
  let resolvedBin = '';
  for (const bName of spec.binaryNames) {
    resolvedBin = resolveBinaryImpl(bName);
    if (resolvedBin) break;
  }
  if (!resolvedBin) {
    throw new Error(`未检测到本机安装的 ${spec.name}（${spec.binaryNames[0]}），请在服务商详情页下载运行时或改用其他服务商。`);
  }

  const promptText = buildCliPrompt({ systemPrompt, userPrompt, messages, tools, expectJson });
  const execSpec = buildCliSpawnSpec(spec.id, resolvedBin, model);
  const bin = execSpec.command;
  const args = execSpec.args || [];
  const env = buildCliChildEnv(bin);

  return new Promise((resolve, reject) => {
    const isWinCmd = Boolean(execSpec.isCmd || (process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin)));
    const isWinPs1 = Boolean(execSpec.isPs1 || (process.platform === 'win32' && /\.ps1$/i.test(bin)));
    const child = isWinCmd
      ? spawnImpl('cmd.exe', buildWinCmdArgs(bin, args), {
          env,
          cwd: os.tmpdir(),
          windowsHide: true,
          windowsVerbatimArguments: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      : (isWinPs1
        ? spawnImpl('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', bin, ...args], {
            env,
            cwd: os.tmpdir(),
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
          })
        : spawnImpl(bin, args, {
            env,
            cwd: os.tmpdir(),
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
          }));

    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');
    const stdoutSplitter = createStreamTagSplitter({ suppressLegacyProtocolTags: false });
    let stdoutAcc = '';
    let reasoningAcc = '';
    let stderrAcc = '';
    let settled = false;

    const emitCliSplitEvent = (ev) => {
      if (!ev || !ev.delta) return;
      if (ev.type === 'thinking') {
        reasoningAcc += ev.delta;
        onStreamDelta?.({ type: 'thinking', delta: ev.delta });
      } else if (ev.type === 'text') {
        onStreamDelta?.({ type: 'text', delta: ev.delta });
      }
    };

    const idleLimitMs = Math.max(5000, Number(timeoutMs) || 120000);
    let timer = null;
    const clearIdleTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const cleanupListeners = () => {
      try { child.stdout?.removeAllListeners('data'); } catch {}
      try { child.stderr?.removeAllListeners('data'); } catch {}
    };

    const resetIdleTimer = () => {
      if (settled) return;
      clearIdleTimer();
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        abortSignal?.removeEventListener?.('abort', onAbort);
        killProcessTree(child);
        reject(new Error(`${spec.name} 持续无输出超时（空闲 >${Math.round(idleLimitMs / 1000)} 秒），请确认已完成登录授权或网络连通。`));
      }, idleLimitMs);
    };
    resetIdleTimer();

    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearIdleTimer();
      cleanupListeners();
      killProcessTree(child);
      const abortErr = new Error('已由用户中止当前 CLI 模型执行。');
      abortErr.name = 'AbortError';
      abortErr.aborted = true;
      reject(abortErr);
    };
    if (abortSignal) {
      if (abortSignal.aborted) {
        onAbort();
        return;
      }
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout?.on('data', (chunk) => {
      if (settled) return;
      resetIdleTimer();
      const str = Buffer.isBuffer(chunk) ? stdoutDecoder.write(chunk) : String(chunk || '');
      if (!str) return;
      stdoutAcc += str;
      stdoutSplitter.push(str, emitCliSplitEvent);
    });

    child.stderr?.on('data', (chunk) => {
      if (settled) return;
      resetIdleTimer();
      const str = Buffer.isBuffer(chunk) ? stderrDecoder.write(chunk) : String(chunk || '');
      if (str) stderrAcc += str;
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearIdleTimer();
      cleanupListeners();
      abortSignal?.removeEventListener?.('abort', onAbort);
      reject(new Error(`启动 ${spec.name} 失败：${err?.message || '未知进程异常'}`));
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearIdleTimer();
      cleanupListeners();
      abortSignal?.removeEventListener?.('abort', onAbort);

      const stdoutTail = stdoutDecoder.end();
      if (stdoutTail) {
        stdoutAcc += stdoutTail;
        stdoutSplitter.push(stdoutTail, emitCliSplitEvent);
      }
      stdoutSplitter.flush(emitCliSplitEvent);
      const stderrTail = stderrDecoder.end();
      if (stderrTail) stderrAcc += stderrTail;

      const cleanContent = stdoutAcc.trim();
      if (code !== 0 && !cleanContent) {
        const errHint = stderrAcc.trim().slice(0, 260) || `退出码 ${code}`;
        reject(new Error(`${spec.name} 返回异常（${errHint}）。如提示未登录或配额不足，请在服务商详情页重新登录授权。`));
        return;
      }

      const toolCalls = parseLightweightDsml(cleanContent);
      resolve({
        content: cleanContent,
        cleanText: stripCliMarkers(cleanContent),
        reasoning: reasoningAcc.trim(),
        toolCalls,
        modelUsed: model || spec.defaultModels[0].id,
        endpointUsed: spec.baseUrl,
        protocolUsed: 'cli_subscription',
        streamUsed: true,
      });
    });

    if (child.stdin) {
      if (typeof child.stdin.on === 'function') {
        child.stdin.on('error', () => {});
      }
      try {
        child.stdin.write(promptText, 'utf8');
        child.stdin.end();
      } catch {}
    }
  });
}

/**
 * 探测纯本机离线模型引擎（Ollama / LM Studio / 用户自定义本地地址），
 * 已彻底移除 CC Switch 与喜鹊 Magpie 本地反代扫描。
 */
async function detectLocalProxySoftwares({ fetchImpl = globalThis.fetch, extraServerUrls = [] } = {}) {
  const results = [];
  const targets = [
    { id: 'ollama', name: 'Ollama 本地模型服务', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: 'ollama' },
    { id: 'lmstudio', name: 'LM Studio 本地模型服务', baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'lm-studio' },
    ...((Array.isArray(extraServerUrls) ? extraServerUrls : []).map((u, idx) => ({
      id: `local_custom_${idx + 1}`,
      name: `本地模型服务 (${u})`,
      baseUrl: String(u || '').trim().replace(/\/+$/, ''),
      apiKey: '',
    })).filter((x) => x.baseUrl)),
  ];

  for (const t of targets) {
    let running = false;
    const models = [];
    if (typeof fetchImpl === 'function') {
      try {
        const url = /\/models$/i.test(t.baseUrl)
          ? t.baseUrl
          : (/\/v\d+$/i.test(t.baseUrl) ? `${t.baseUrl}/models` : `${t.baseUrl}/v1/models`);
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(1200) });
        if (res.ok) {
          running = true;
          const oj = await res.json().catch(() => ({}));
          for (const m of (oj?.data || oj?.models || [])) {
            const id = typeof m === 'string' ? m : (m?.id || m?.name || m?.model);
            if (id) models.push(id);
          }
        }
      } catch {}
    }
    results.push({
      id: t.id,
      name: t.name,
      detected: running,
      running,
      baseUrl: t.baseUrl,
      apiProtocol: 'openai_chat',
      apiKey: t.apiKey,
      hasSecret: Boolean(t.apiKey),
      textModels: models,
      imageModels: [],
      boundaryNote: '纯本机离线模型推理服务',
    });
  }

  return results;
}

module.exports = {
  CLI_TOOL_SPECS,
  getCandidateBinDirs,
  buildCliChildEnv,
  buildWinCmdArgs,
  resolveCommandBinary,
  probeVersion,
  probeVersionAsync,
  detectCliTools,
  detectCliToolsAsync,
  parseCliTarget,
  getCliModels,
  launchCliLogin,
  buildCliPrompt,
  parseLightweightDsml,
  stripCliMarkers,
  runCliChatCompletion,
  detectLocalProxySoftwares,
};
