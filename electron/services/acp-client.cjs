'use strict';
/**
 * 标准 ACP (Agent Client Protocol) JSON-RPC 2.0 over stdio 客户端与连接池：
 * - 支持 initialize -> authenticate -> session/new -> session/set_config_option -> session/prompt -> session/cancel
 * - 支持挂载 HTTP MCP Server（通过 acp-mcp-bridge.cjs 透传造物创作工具）
 * - 支持流式 thinking / text 增量、工具调用进度同步与服务端 session/request_permission 自动/交互响应
 * - 完整处理 Windows 进程树清理（taskkill /T /F /PID）
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { StringDecoder } = require('string_decoder');
const { resolveExecutableSpec, getCandidateBinDirs } = require('./acp-registry.cjs');
const { createAcpMcpBridge } = require('./acp-mcp-bridge.cjs');
const { createStreamTagSplitter } = require('../../shared/stream-tag-splitter.cjs');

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

function buildAcpChildEnv(binPath = '') {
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
  env.FORCE_COLOR = '0';
  env.NO_COLOR = '1';
  return env;
}

const ACP_ERROR_CODES = {
  IDLE_TIMEOUT: 'ACP_IDLE_TIMEOUT',
  TOTAL_TIMEOUT: 'ACP_TOTAL_TIMEOUT',
  NETWORK_ERROR: 'ACP_NETWORK_ERROR',
};

function createAcpError(message, code, extra = {}) {
  const err = new Error(message);
  if (code) err.code = code;
  if (code === ACP_ERROR_CODES.IDLE_TIMEOUT || code === ACP_ERROR_CODES.TOTAL_TIMEOUT) {
    err.isStalled = true;
  }
  if (code === ACP_ERROR_CODES.NETWORK_ERROR) {
    err.isNetworkError = true;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) err[key] = value;
  }
  return err;
}

class AcpConnection {
  constructor({ binaryPath, args = [], cwd = os.tmpdir(), env = null, idleTimeoutMs = 120000 }) {
    this.binaryPath = binaryPath;
    this.args = Array.isArray(args) ? args : [];
    this.cwd = cwd || os.tmpdir();
    this.customEnv = env;
    this.idleTimeoutMs = idleTimeoutMs;

    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.initialized = false;
    this.initResult = null;
    this.closed = false;
    this.stderrRing = [];
    this.notificationHandlers = new Set();
    this.requestHandlers = new Set();
    this.idleTimer = null;
  }

  touchIdleTimer() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.idleTimeoutMs > 0 && !this.closed) {
      this.idleTimer = setTimeout(() => {
        if (this.pending.size === 0) {
          this.close();
        } else {
          this.touchIdleTimer();
        }
      }, this.idleTimeoutMs);
      this.idleTimer.unref?.();
    }
  }

  ensureStarted() {
    if (this.child && !this.closed) return;
    const spec = resolveExecutableSpec(this.binaryPath, this.args);
    if (!spec || !spec.command) {
      throw new Error(`ACP 可执行文件路径无效：${this.binaryPath || '未指定'}`);
    }
    const env = { ...buildAcpChildEnv(spec.command), ...(this.customEnv || {}) };
    const spawnCmd = spec.isCmd
      ? 'cmd.exe'
      : (spec.isPs1 ? 'powershell.exe' : spec.command);
    const spawnArgs = spec.isCmd
      ? ['/d', '/s', '/c', `"${[spec.command, ...spec.args].map((a) => `"${String(a)}"`).join(' ')}"`]
      : (spec.isPs1 ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', spec.command, ...spec.args] : spec.args);

    this.closed = false;
    this.child = spawn(spawnCmd, spawnArgs, {
      cwd: this.cwd,
      env,
      windowsHide: true,
      ...(spec.isCmd ? { windowsVerbatimArguments: true } : {}),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stdoutDecoder = new StringDecoder('utf8');
    let lineBuf = '';

    this.child.stdout.on('data', (chunk) => {
      this.touchIdleTimer();
      lineBuf += Buffer.isBuffer(chunk) ? stdoutDecoder.write(chunk) : String(chunk || '');
      let nl;
      while ((nl = lineBuf.indexOf('\n')) >= 0) {
        const rawLine = lineBuf.slice(0, nl).trim();
        lineBuf = lineBuf.slice(nl + 1);
        if (rawLine) this.handleLine(rawLine);
      }
    });

    this.child.stderr.on('data', (chunk) => {
      const txt = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk || '');
      if (txt) {
        this.stderrRing.push(txt);
        if (this.stderrRing.length > 30) this.stderrRing.shift();
      }
    });

    this.child.on('error', (err) => {
      this.rejectAllPending(createAcpError(
        `ACP 进程启动失败：${err?.message || '未知错误'}`,
        ACP_ERROR_CODES.NETWORK_ERROR,
        { cause: err },
      ));
      this.close();
    });

    this.child.on('close', (code) => {
      const tail = stdoutDecoder.end();
      if (tail.trim()) this.handleLine(tail.trim());
      if (lineBuf.trim()) this.handleLine(lineBuf.trim());
      const hint = this.stderrRing.join('').trim().slice(-280);
      this.rejectAllPending(createAcpError(
        `ACP 进程已退出（code=${code}）${hint ? `：${hint}` : ''}`,
        ACP_ERROR_CODES.NETWORK_ERROR,
      ));
      this.closed = true;
      this.child = null;
    });

    this.touchIdleTimer();
  }

  armActivityIdleTimer(id, entry) {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      if (!this.pending.has(id)) return;
      this.pending.delete(id);
      if (entry.maxTimer) clearTimeout(entry.maxTimer);
      entry.reject(createAcpError(
        `ACP 请求长时间无响应（${entry.method} > ${Math.round(entry.idleMs / 1000)}s）`,
        ACP_ERROR_CODES.IDLE_TIMEOUT,
      ));
    }, entry.idleMs);
  }

  refreshActivityTimers(sessionId = '') {
    const targetSessionId = String(sessionId || '');
    if (!targetSessionId) return 0;
    let refreshed = 0;
    for (const [id, entry] of this.pending.entries()) {
      if (!entry.resetOnActivity || !entry.idleMs) continue;
      if (entry.sessionId !== targetSessionId) continue;
      this.armActivityIdleTimer(id, entry);
      refreshed += 1;
    }
    return refreshed;
  }

  rejectAllPending(err) {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      if (p.maxTimer) clearTimeout(p.maxTimer);
      p.reject(err);
    }
    this.pending.clear();
  }

  handleLine(rawLine) {
    let msg;
    try {
      msg = JSON.parse(rawLine);
    } catch {
      return;
    }

    // 仅携带明确 sessionId 的消息可为对应会话的活跃请求续期，非本会话活动不得续命。
    if (msg && msg.method && typeof msg.params?.sessionId === 'string' && msg.params.sessionId) {
      this.refreshActivityTimers(msg.params.sessionId);
    }

    // 1. 服务端对客户端发起的反向 RPC 请求（如 session/request_permission）
    if (msg.method && msg.id !== undefined && msg.id !== null) {
      this.handleServerRequest(msg);
      return;
    }

    // 2. 服务端推送通知（如 session/update）
    if (msg.method && (msg.id === undefined || msg.id === null)) {
      for (const h of this.notificationHandlers) {
        try { h(msg); } catch {}
      }
      return;
    }

    // 3. 对客户端请求的响应
    if (msg.id !== undefined && msg.id !== null && this.pending.has(msg.id)) {
      const entry = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (entry.maxTimer) clearTimeout(entry.maxTimer);
      if (msg.error) {
        const extraData = typeof msg.error.data === 'string'
          ? msg.error.data
          : (msg.error.data?.message || (msg.error.data ? JSON.stringify(msg.error.data) : ''));
        const baseMsg = msg.error.message || JSON.stringify(msg.error);
        const fullMsg = extraData && !baseMsg.includes(extraData) ? `${baseMsg}: ${extraData}` : baseMsg;
        const err = new Error(fullMsg);
        err.rpcCode = msg.error.code;
        err.rpcData = msg.error.data;
        entry.reject(err);
      } else {
        entry.resolve(msg.result);
      }
    }
  }

  async handleServerRequest(msg) {
    let handled = false;
    for (const h of this.requestHandlers) {
      try {
        const res = await h(msg);
        if (res !== undefined) {
          this.sendRaw({ jsonrpc: '2.0', id: msg.id, result: res });
          handled = true;
          break;
        }
      } catch (err) {
        this.sendRaw({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32000, message: err?.message || 'Permission rejected' },
        });
        handled = true;
        break;
      }
    }
    if (!handled) {
      if (msg.method === 'session/request_permission') {
        const options = msg.params?.options || [];
        const allowOpt = options.find((o) => /allow|approve/i.test(o.kind || o.optionId || '')) || options[0];
        this.sendRaw({
          jsonrpc: '2.0',
          id: msg.id,
          result: allowOpt
            ? { outcome: { outcome: 'selected', optionId: allowOpt.optionId } }
            : { outcome: { outcome: 'cancelled' } },
        });
      } else {
        this.sendRaw({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: `Method not implemented: ${msg.method}` },
        });
      }
    }
  }

  sendRaw(obj) {
    if (!this.child || !this.child.stdin || this.child.stdin.destroyed) {
      throw createAcpError('ACP 进程 stdin 不可写', ACP_ERROR_CODES.NETWORK_ERROR);
    }
    this.child.stdin.write(`${JSON.stringify(obj)}\n`, 'utf8');
  }

  request(method, params = {}, timeoutMs = 45000, { resetOnActivity = false, maxTotalMs = 0, activitySessionId = '' } = {}) {
    this.ensureStarted();
    this.touchIdleTimer();
    const id = this.nextId++;
    const idleMs = Math.max(2000, timeoutMs);
    const paramSessionId = params && typeof params === 'object' && typeof params.sessionId === 'string'
      ? params.sessionId
      : '';
    return new Promise((resolve, reject) => {
      const entry = {
        resolve,
        reject,
        method,
        resetOnActivity,
        sessionId: String(activitySessionId || paramSessionId || ''),
        idleMs,
        timer: null,
        maxTimer: null,
      };
      entry.timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          if (entry.maxTimer) clearTimeout(entry.maxTimer);
          reject(createAcpError(
            `ACP 请求超时（${method} > ${Math.round(idleMs / 1000)}s）`,
            ACP_ERROR_CODES.IDLE_TIMEOUT,
          ));
        }
      }, idleMs);
      const totalMs = Number(maxTotalMs);
      if (resetOnActivity && Number.isFinite(totalMs) && totalMs > 0) {
        entry.maxTimer = setTimeout(() => {
          if (this.pending.has(id)) {
            this.pending.delete(id);
            clearTimeout(entry.timer);
            reject(createAcpError(
              `ACP 任务总时长超过上限（${method} > ${Math.round(totalMs / 1000)}s）`,
              ACP_ERROR_CODES.TOTAL_TIMEOUT,
            ));
          }
        }, totalMs);
      }
      this.pending.set(id, entry);
      try {
        this.sendRaw({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(entry.timer);
        if (entry.maxTimer) clearTimeout(entry.maxTimer);
        const sendErr = err && err.code === ACP_ERROR_CODES.NETWORK_ERROR
          ? err
          : createAcpError(
              `ACP 请求发送失败（${method}）：${err?.message || '未知错误'}`,
              ACP_ERROR_CODES.NETWORK_ERROR,
              { cause: err },
            );
        reject(sendErr);
      }
    });
  }

  notify(method, params = {}) {
    if (!this.child || this.closed) return;
    try {
      this.sendRaw({ jsonrpc: '2.0', method, params });
    } catch {}
  }

  async initialize(timeoutMs = 20000) {
    if (this.initialized && this.initResult) return this.initResult;
    const res = await this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: {
        name: 'zaowu-desktop',
        version: '0.1.0',
      },
    }, timeoutMs);
    this.initialized = true;
    this.initResult = res || {};
    return this.initResult;
  }

  close() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.closed = true;
    this.initialized = false;
    this.rejectAllPending(createAcpError('ACP 连接已关闭', ACP_ERROR_CODES.NETWORK_ERROR));
    if (this.child) {
      const c = this.child;
      this.child = null;
      killProcessTree(c);
    }
  }
}

const connectionPool = new Map();

function getPoolKey({ binaryPath, args = [], cwd = '' }) {
  return `${binaryPath}::${JSON.stringify(args)}::${cwd}`;
}

function getOrCreateConnection(spec) {
  const key = getPoolKey(spec);
  let conn = connectionPool.get(key);
  if (!conn || conn.closed || (conn.child && conn.child.exitCode !== null)) {
    if (conn) {
      try { conn.close(); } catch {}
    }
    conn = new AcpConnection({ idleTimeoutMs: 120000, ...spec });
    conn.lastUsedAt = Date.now();
    connectionPool.set(key, conn);
  }
  conn.lastUsedAt = Date.now();
  conn.touchIdleTimer();
  return conn;
}

function pruneIdleConnections(maxIdleMs = 120000) {
  const now = Date.now();
  let pruned = 0;
  for (const [key, conn] of connectionPool.entries()) {
    const idleFor = now - (conn.lastUsedAt || 0);
    const dead = !conn || conn.closed || (conn.child && conn.child.exitCode !== null);
    if (dead || (conn.pending.size === 0 && idleFor >= maxIdleMs)) {
      try { conn.close(); } catch {}
      connectionPool.delete(key);
      pruned += 1;
    }
  }
  return pruned;
}

function getPoolStats() {
  const items = [];
  for (const [key, conn] of connectionPool.entries()) {
    items.push({
      key,
      closed: Boolean(conn.closed),
      initialized: Boolean(conn.initialized),
      pendingCount: conn.pending?.size || 0,
      lastUsedAt: conn.lastUsedAt || 0,
    });
  }
  return { size: connectionPool.size, connections: items };
}

function closeAllConnections() {
  for (const conn of connectionPool.values()) {
    try { conn.close(); } catch {}
  }
  connectionPool.clear();
}

/**
 * 将多模态图片附件（data URL、{ data, mimeType } 或本地路径）转为 ACP content block。
 */
function buildMultimodalPromptBlocks(promptText, images = []) {
  const blocks = [{ type: 'text', text: String(promptText || '') }];
  if (!Array.isArray(images) || images.length === 0) return blocks;
  for (const img of images) {
    if (!img) continue;
    if (typeof img === 'string') {
      const s = img.trim();
      if (s.startsWith('data:image/')) {
        const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(s);
        if (match) {
          blocks.push({ type: 'image', mimeType: match[1].toLowerCase(), data: match[2] });
        }
      } else if (fs.existsSync(s)) {
        try {
          const buf = fs.readFileSync(s);
          const ext = path.extname(s).toLowerCase().replace('.', '');
          const mimeMap = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
          blocks.push({ type: 'image', mimeType: mimeMap[ext] || 'image/png', data: buf.toString('base64') });
        } catch {}
      }
    } else if (typeof img === 'object' && img.data) {
      blocks.push({
        type: 'image',
        mimeType: img.mimeType || 'image/png',
        data: String(img.data).replace(/^data:image\/[^;]+;base64,/i, ''),
      });
    }
  }
  return blocks;
}

function extractThoughtOptionFromConfig(configOptions = []) {
  if (!Array.isArray(configOptions)) return null;
  const hit = configOptions.find((c) => c && c.category === 'thought_level');
  if (!hit) return null;
  return {
    supported: true,
    source: 'acp',
    configId: hit.id || 'thought_level',
    name: hit.name || '思考程度',
    description: hit.description || '',
    currentValue: hit.currentValue || '',
    options: Array.isArray(hit.options)
      ? hit.options.map((o) => ({
          value: String(o.value ?? ''),
          label: String(o.name || o.label || o.value || ''),
          description: String(o.description || ''),
        })).filter((o) => o.value)
      : [],
  };
}

function extractModelsFromSessionResult(sessionRes = {}) {
  const configOpts = Array.isArray(sessionRes.configOptions) ? sessionRes.configOptions : [];
  const modelOpt = configOpts.find((c) => c && (c.category === 'model' || c.id === 'model'));
  if (modelOpt && Array.isArray(modelOpt.options)) {
    return modelOpt.options.map((o) => ({
      id: String(o.value || ''),
      name: String(o.name || o.value || ''),
    })).filter((m) => m.id);
  }
  if (Array.isArray(sessionRes.models?.availableModels)) {
    return sessionRes.models.availableModels.map((m) => ({
      id: String(m.modelId || m.id || ''),
      name: String(m.name || m.modelId || m.id || ''),
    })).filter((m) => m.id);
  }
  return [];
}

/**
 * 探测 ACP 运行时与指定模型的能力（真实模型清单 + 真实 thought_level 选项）。
 */
async function probeSessionCapabilities({
  binaryPath,
  args = [],
  cwd = os.tmpdir(),
  modelId = '',
  env = null,
  timeoutMs = 25000,
} = {}) {
  const conn = new AcpConnection({ binaryPath, args, cwd, env, idleTimeoutMs: 0 });
  try {
    const initRes = await conn.initialize(timeoutMs);
    const sessRes = await conn.request('session/new', {
      cwd,
      mcpServers: [],
    }, timeoutMs);

    let configOptions = Array.isArray(sessRes?.configOptions) ? sessRes.configOptions : [];
    const models = extractModelsFromSessionResult(sessRes);

    if (modelId && sessRes?.sessionId) {
      try {
        const setRes = await conn.request('session/set_config_option', {
          sessionId: sessRes.sessionId,
          configId: 'model',
          value: modelId,
        }, timeoutMs);
        if (Array.isArray(setRes?.configOptions)) {
          configOptions = setRes.configOptions;
        }
      } catch {
        // 某些 ACP 助手用 session/set_model
        try {
          await conn.request('session/set_model', {
            sessionId: sessRes.sessionId,
            modelId,
          }, timeoutMs);
        } catch {}
      }
    }

    const thoughtLevel = extractThoughtOptionFromConfig(configOptions);
    return {
      ok: true,
      agentInfo: initRes?.agentInfo || null,
      agentCapabilities: initRes?.agentCapabilities || null,
      authMethods: initRes?.authMethods || [],
      models,
      configOptions,
      thoughtLevel: thoughtLevel || {
        supported: false,
        source: 'acp',
        configId: '',
        currentValue: '',
        options: [],
      },
    };
  } finally {
    conn.close();
  }
}

function sanitizeSystemPromptForDsml(rawPrompt = '') {
  return String(rawPrompt || '')
    .replace(/通过原生\s*Function\s*Calling\s*\/\s*MCP\s*调工具[，,]?\s*严禁在回复中手写\s*JSON\s*协议、输出\s*<｜DSML｜calls>\s*标记或伪造\s*<tool_result>[。.]?/gi, '如需调用工具，请使用下方提供的 DSML 工具调用格式；严禁伪造 <tool_result>。')
    .replace(/工具通过原生接口调用[，,]?\s*禁止在正文中手写协议标签或伪造工具结果[。.]?/gi, '如需调用工具，请使用下方提供的 DSML 工具格式；禁止伪造工具返回结果。')
    .replace(/(?:严禁|禁止|不得)(?:在回复中)?(?:输出|手写|使用)[^。\n]*DSML[^。\n]*[。.]?/gi, '')
    .trim();
}

function detectEmbeddedAcpError(rawText = '', stopReason = '') {
  const txt = String(rawText || '').trim();
  if (!txt) return null;
  const tail = txt.slice(-600);
  // 仅匹配明确的上游 ACP / Google / transport 错误格式，避免误伤普通讨论中的文字
  const invalidArgMatch = /(?:transport error\s*\([^)]*InvalidArgument[^)]*\)\s*:?\s*)?(INVALID_ARGUMENT\s*\(code\s*400\)\s*:?\s*[^\r\n]{0,200})/i.exec(tail)
    || /transport error\s*\(InvalidArgument,\s*HTTP\s*400\)\s*:?\s*([^\r\n]{0,200})/i.exec(tail);
  if (invalidArgMatch) {
    const rawMsg = String(invalidArgMatch[0] || invalidArgMatch[1] || 'INVALID_ARGUMENT (code 400)').trim();
    return {
      code: 'INVALID_ARGUMENT',
      status: 400,
      isInvalidArgument: true,
      stopReason: String(stopReason || 'end_turn'),
      message: rawMsg.slice(0, 260),
    };
  }
  const rpc400Line = /(?:^|\n)\s*[\u26a0!\s]*((?:FAILED_PRECONDITION|INVALID_ARGUMENT)\s*\(code\s*400\)\s*:[^\r\n]{0,200})/i.exec(tail);
  if (rpc400Line) {
    return {
      code: 'INVALID_ARGUMENT',
      status: 400,
      isInvalidArgument: true,
      stopReason: String(stopReason || 'end_turn'),
      message: String(rpc400Line[1] || '').trim().slice(0, 260),
    };
  }
  return null;
}

function buildAcpTextPrompt({ systemPrompt = '', userPrompt = '', messages = null, tools = null, useMcpTools = false, expectJson = false }) {
  const parts = [];
  parts.push('当前会话运行于「造物 ZaoWu」桌面端独立工作区，请优先准确理解并直接执行用户本轮指令，保持模型原生推理习惯。');
  if (useMcpTools && Array.isArray(tools) && tools.some((t) => t && t.name === 'ask_user_choices')) {
    parts.push('提示：当任务确有需用户拍板的关键决策或方案选择（如多组待确认选项）时，必须调用 ask_user_choices 弹出结构化选项界面并等待答复，勿仅在正文列编号让用户手打回复；普通说明性列举无需调用。');
  }
  const effSystemPrompt = (!useMcpTools && systemPrompt)
    ? sanitizeSystemPromptForDsml(systemPrompt)
    : String(systemPrompt || '').trim();
  if (effSystemPrompt) {
    parts.push(`=== 系统指令 ===\n${effSystemPrompt}`);
  }
  if (!useMcpTools && Array.isArray(tools) && tools.length > 0) {
    const toolGuide = tools.map((t) => (
      `- ${t.name}: ${t.description || ''} | params: ${JSON.stringify(t.parameters || {})}`
    )).join('\n');
    parts.push([
      '=== 可用工具（当前为非 MCP 通道，请使用以下 DSML 块调用工具）===',
      '<｜DSML｜invoke name="工具名"><｜DSML｜parameter name="参数名" string="true">参数值</｜DSML｜parameter></｜DSML｜invoke>',
      toolGuide,
    ].join('\n'));
  }
  if (expectJson) {
    parts.push('=== 格式要求 ===\n请仅输出一个合法的 JSON 对象，不要包含额外的 Markdown 说明文字。');
  }
  if (Array.isArray(messages) && messages.length > 0) {
    parts.push('=== 对话上下文 ===');
    for (const m of messages) {
      if (!m || !m.role || m.role === 'system') continue;
      if (m.role === 'tool') {
        parts.push(`[工具返回 (${m.name || ''})]: ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content || {})}`);
      } else if (m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
        parts.push(`[助手工具调用]: ${JSON.stringify(m.toolCalls)}\n${m.content || ''}`);
      } else {
        parts.push(`[${m.role.toUpperCase()}]: ${String(m.content || '')}`);
      }
    }
  } else if (userPrompt) {
    parts.push(userPrompt);
  }
  return parts.join('\n\n');
}

function extractTextFromContentBlock(block) {
  if (!block) return '';
  if (typeof block === 'string') return block;
  if (block.type === 'text' && typeof block.text === 'string') return block.text;
  if (typeof block.text === 'string') return block.text;
  return '';
}

/**
 * 通过标准 ACP 协议执行一轮推理，支持 HTTP MCP 原生工具桥接与流式增量。
 */
async function runAcpPrompt({
  binaryPath,
  args = [],
  cwd = os.tmpdir(),
  env = null,
  modelId = '',
  thoughtLevel = '',
  thoughtConfigId = '',
  systemPrompt = '',
  systemPromptFactory = null,
  userPrompt = '',
  messages = null,
  tools = null,
  executeTool = null,
  expectJson = false,
  permissionMode = 'auto',
  abortSignal = null,
  timeoutMs = 240000,
  promptIdleTimeoutMs = 0,
  toolKeepaliveIntervalMs = 10000,
  maxTotalMs = 0,
  onStreamDelta = null,
  onToolEvent = null,
  onPermissionRequest = null,
  onUnifiedApproval = null,
  images = null,
  attachments = null,
  usePool = true,
  idleTimeoutMs = 120000,
} = {}) {
  const conn = usePool
    ? getOrCreateConnection({ binaryPath, args, cwd, env, idleTimeoutMs })
    : new AcpConnection({ binaryPath, args, cwd, env, idleTimeoutMs: 0 });
  let mcpBridge = null;
  let sessionId = '';
  let aborted = false;
  let shouldEvictFromPool = false;

  const onAbort = () => {
    aborted = true;
    shouldEvictFromPool = true;
    // 中止瞬间立即从连接池摘除，彻底消除 150~300ms 窗口内新请求复用待死连接的竞态。
    if (usePool) {
      const key = getPoolKey({ binaryPath, args, cwd });
      if (connectionPool.get(key) === conn) connectionPool.delete(key);
    }
    if (sessionId) {
      conn.notify('session/cancel', { sessionId });
    }
    setTimeout(() => conn.close(), 150).unref?.();
  };
  if (abortSignal) {
    if (abortSignal.aborted) {
      const abortErr = new Error('已由用户中止当前 ACP 执行。');
      abortErr.name = 'AbortError';
      abortErr.aborted = true;
      throw abortErr;
    }
    abortSignal.addEventListener('abort', onAbort, { once: true });
  }

  let accText = '';
  let accThinking = '';
  let afterToolBoundary = false;
  let pendingNewSegment = false;
  const acpToolEvents = [];
  const executedMcpTools = [];
  const msgSplitter = createStreamTagSplitter({ suppressLegacyProtocolTags: false });

  const emitAcpSplitEvent = (ev) => {
    if (!ev || !ev.delta) return;
    if (ev.type === 'thinking') {
      accThinking += ev.delta;
      onStreamDelta?.({ type: 'thinking', delta: ev.delta });
    } else if (ev.type === 'text') {
      let delta = ev.delta;
      let isNewSegment = false;
      if (pendingNewSegment) {
        if (accText) {
          isNewSegment = true;
          if (!/\n$/.test(accText)) {
            if (/^\n\n/.test(delta)) {
              // 增量自身已带分段空行，无需重复拼接
            } else if (/^\n/.test(delta)) {
              delta = `\n${delta}`;
            } else {
              delta = `\n\n${delta}`;
            }
          } else if (!/\n\n$/.test(accText) && !/^\n/.test(delta)) {
            delta = `\n${delta}`;
          }
        }
        pendingNewSegment = false;
      }
      accText += delta;
      onStreamDelta?.({
        type: 'text',
        delta,
        ...(isNewSegment ? { newSegment: true } : {}),
      });
    }
  };

  const notifHandler = (msg) => {
    if (msg.method !== 'session/update') return;
    const upd = msg.params?.update;
    if (!upd) return;
    if (msg.params?.sessionId && sessionId && msg.params.sessionId !== sessionId) return;

    const kind = upd.sessionUpdate;
    if (kind === 'agent_thought_chunk') {
      const delta = extractTextFromContentBlock(upd.content);
      if (delta) {
        accThinking += delta;
        onStreamDelta?.({ type: 'thinking', delta });
      }
    } else if (kind === 'agent_message_chunk') {
      const rawDelta = extractTextFromContentBlock(upd.content);
      if (rawDelta) {
        if (afterToolBoundary) {
          pendingNewSegment = true;
          afterToolBoundary = false;
        }
        msgSplitter.push(rawDelta, emitAcpSplitEvent);
      }
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      msgSplitter.flush(emitAcpSplitEvent);
      afterToolBoundary = true;
      acpToolEvents.push(upd);
      if (acpToolEvents.length > 300) acpToolEvents.shift();
      onToolEvent?.(upd);
    }
  };

  const reqHandler = async (msg) => {
    if (msg.method !== 'session/request_permission') return undefined;
    const options = msg.params?.options || [];
    if (typeof onPermissionRequest === 'function') {
      return onPermissionRequest(msg.params);
    }
    // 转发外部 Agent 权限审批请求至造物统一审批通道
    if (typeof onUnifiedApproval === 'function') {
      const decision = await onUnifiedApproval({
        source: 'acp_agent',
        agentBinary: path.basename(binaryPath || ''),
        params: msg.params || {},
        toolName: msg.params?.toolCall?.title || msg.params?.toolCall?.name || 'external_acp_tool',
        risk: { level: 'elevated', reason: '外部 ACP Agent 请求执行工具权限' },
        abortSignal,
      });
      if (decision === 'deny' || decision === 'cancel' || decision === 'cancelled' || decision === false) {
        const denyOpt = options.find((o) => /reject|deny|cancel/i.test(o.kind || o.optionId || ''));
        return denyOpt
          ? { outcome: { outcome: 'selected', optionId: denyOpt.optionId } }
          : { outcome: { outcome: 'cancelled' } };
      }
      const allowKey = decision === 'allow_session' || decision === 'allow_always'
        ? /allow_always|allow_once|allow/i
        : /allow_once|allow/i;
      const allowOpt = options.find((o) => allowKey.test(o.kind || o.optionId || '')) || options[0];
      return allowOpt
        ? { outcome: { outcome: 'selected', optionId: allowOpt.optionId } }
        : { outcome: { outcome: 'cancelled' } };
    }
    if (permissionMode === 'allow_all' || permissionMode === 'auto') {
      const allowOpt = options.find((o) => /allow_always|allow_once|allow/i.test(o.kind || o.optionId || '')) || options[0];
      return allowOpt
        ? { outcome: { outcome: 'selected', optionId: allowOpt.optionId } }
        : { outcome: { outcome: 'cancelled' } };
    }
    const allowOnce = options.find((o) => /allow_once|allow/i.test(o.kind || o.optionId || '')) || options[0];
    return allowOnce
      ? { outcome: { outcome: 'selected', optionId: allowOnce.optionId } }
      : { outcome: { outcome: 'cancelled' } };
  };

  conn.notificationHandlers.add(notifHandler);
  conn.requestHandlers.add(reqHandler);

  try {
    const initRes = await conn.initialize(Math.min(30000, timeoutMs));
    const supportsHttpMcp = Boolean(initRes?.agentCapabilities?.mcpCapabilities?.http);

    const mcpServers = [];
    const hasTools = Array.isArray(tools) && tools.length > 0 && typeof executeTool === 'function';
    const useMcpTools = Boolean(hasTools && supportsHttpMcp);

    if (useMcpTools) {
      const keepaliveMs = Math.max(50, Number(toolKeepaliveIntervalMs) || 10000);
      mcpBridge = createAcpMcpBridge({
        name: 'zaowu-tools',
        tools,
        executeTool: async (tName, tArgs) => {
          conn.refreshActivityTimers(sessionId);
          conn.touchIdleTimer();
          const keepaliveTimer = setInterval(() => {
            conn.refreshActivityTimers(sessionId);
            conn.touchIdleTimer();
          }, keepaliveMs);
          keepaliveTimer.unref?.();
          try {
            msgSplitter.flush(emitAcpSplitEvent);
            afterToolBoundary = true;
            const res = await executeTool(tName, tArgs);
            executedMcpTools.push({
              name: tName,
              ok: res?.ok !== false,
              filePath: res?.filePath || res?.outputPath || '',
              summary: typeof res?.summary === 'string' ? res.summary.slice(0, 200) : '',
            });
            return res;
          } catch (toolErr) {
            executedMcpTools.push({
              name: tName,
              ok: false,
              error: toolErr?.message || '工具执行异常',
            });
            throw toolErr;
          } finally {
            afterToolBoundary = true;
            clearInterval(keepaliveTimer);
            conn.refreshActivityTimers(sessionId);
            conn.touchIdleTimer();
          }
        },
        onToolActivity: (act) => {
          conn.refreshActivityTimers(sessionId);
          conn.touchIdleTimer();
          onToolEvent?.({ source: 'mcp_bridge', ...act });
        },
      });
      const spec = await mcpBridge.start();
      if (spec) mcpServers.push(spec);
    }

    const sessRes = await conn.request('session/new', {
      cwd,
      mcpServers,
    }, Math.min(45000, timeoutMs));
    sessionId = sessRes?.sessionId || '';
    if (!sessionId) {
      throw new Error('ACP session/new 未返回有效的 sessionId');
    }

    let configOptions = Array.isArray(sessRes?.configOptions) ? sessRes.configOptions : [];
    if (modelId) {
      try {
        const setModelRes = await conn.request('session/set_config_option', {
          sessionId,
          configId: 'model',
          value: modelId,
        }, 25000);
        if (Array.isArray(setModelRes?.configOptions)) {
          configOptions = setModelRes.configOptions;
        }
      } catch {
        try {
          await conn.request('session/set_model', { sessionId, modelId }, 25000);
        } catch {}
      }
    }

    const thoughtOpt = extractThoughtOptionFromConfig(configOptions);
    if (thoughtLevel && thoughtOpt?.supported) {
      const targetConfigId = thoughtConfigId || thoughtOpt.configId || 'effort';
      const validVal = thoughtOpt.options.find((o) => o.value === thoughtLevel);
      if (validVal) {
        try {
          await conn.request('session/set_config_option', {
            sessionId,
            configId: targetConfigId,
            value: validVal.value,
          }, 15000);
        } catch {}
      }
    }

    const effectiveSystemPrompt = typeof systemPromptFactory === 'function'
      ? systemPromptFactory({
          useMcpTools,
          protocolMode: useMcpTools ? 'native' : 'dsml',
        })
      : systemPrompt;

    const promptText = buildAcpTextPrompt({
      systemPrompt: effectiveSystemPrompt,
      userPrompt,
      messages,
      tools,
      useMcpTools,
      expectJson,
    });

    const effectiveIdleTimeoutMs = Number(promptIdleTimeoutMs) > 0
      ? Number(promptIdleTimeoutMs)
      : Math.max(120000, timeoutMs);
    // 默认不设置固定总时限；仅当调用方显式传入正值 maxTotalMs 时启用上限。
    const effectiveMaxTotalMs = Number(maxTotalMs) > 0 ? Number(maxTotalMs) : 0;
    const promptBlocks = buildMultimodalPromptBlocks(promptText, [...(Array.isArray(images) ? images : []), ...(Array.isArray(attachments) ? attachments : [])]);
    const promptRes = await conn.request('session/prompt', {
      sessionId,
      prompt: promptBlocks,
    }, effectiveIdleTimeoutMs, {
      resetOnActivity: true,
      maxTotalMs: effectiveMaxTotalMs,
      activitySessionId: sessionId,
    });

    msgSplitter.flush(emitAcpSplitEvent);
    if (aborted) {
      const abortErr = new Error('已由用户中止当前 ACP 执行。');
      abortErr.name = 'AbortError';
      abortErr.aborted = true;
      throw abortErr;
    }

    const cleanFinalText = accText.trim();
    const embeddedError = detectEmbeddedAcpError(cleanFinalText, promptRes?.stopReason || 'end_turn');
    return {
      content: cleanFinalText,
      cleanText: cleanFinalText,
      reasoning: accThinking.trim(),
      toolCalls: [],
      acpToolEvents,
      executedMcpTools,
      usedMcpTools: useMcpTools,
      stopReason: promptRes?.stopReason || 'end_turn',
      usage: promptRes?.usage || null,
      modelUsed: modelId || initRes?.agentInfo?.name || 'acp',
      endpointUsed: `acp://${path.basename(binaryPath)}`,
      protocolUsed: 'acp',
      streamUsed: true,
      ...(embeddedError ? { embeddedError } : {}),
    };
  } catch (err) {
    shouldEvictFromPool = true;
    let finalErr = err;
    msgSplitter.flush(emitAcpSplitEvent);
    if (aborted) {
      finalErr = new Error('已由用户中止当前 ACP 执行。');
      finalErr.name = 'AbortError';
      finalErr.aborted = true;
    }
    if (finalErr && typeof finalErr === 'object') {
      finalErr.executedMcpTools = executedMcpTools;
      finalErr.partialContent = accText.trim();
      finalErr.acpSessionId = sessionId;
    }
    throw finalErr;
  } finally {
    if (abortSignal) abortSignal.removeEventListener('abort', onAbort);
    conn.notificationHandlers.delete(notifHandler);
    conn.requestHandlers.delete(reqHandler);
    if (mcpBridge) {
      try { await mcpBridge.stop(); } catch {}
    }
    if (!usePool || shouldEvictFromPool) {
      conn.close();
      if (usePool) {
        const key = getPoolKey({ binaryPath, args, cwd });
        if (connectionPool.get(key) === conn) connectionPool.delete(key);
      }
    } else {
      conn.lastUsedAt = Date.now();
      conn.touchIdleTimer();
    }
  }
}

module.exports = {
  ACP_ERROR_CODES,
  AcpConnection,
  getOrCreateConnection,
  pruneIdleConnections,
  getPoolStats,
  closeAllConnections,
  buildMultimodalPromptBlocks,
  extractThoughtOptionFromConfig,
  extractModelsFromSessionResult,
  probeSessionCapabilities,
  sanitizeSystemPromptForDsml,
  detectEmbeddedAcpError,
  buildAcpTextPrompt,
  runAcpPrompt,
};
