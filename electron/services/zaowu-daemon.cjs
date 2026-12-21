'use strict';
/**
 * 造物本地常驻 HTTP/SSE + Streamable HTTP MCP Daemon：
 * - 监听 127.0.0.1（默认端口 47920，占用时自动顺延至随机可用端口）；
 * - 写入 userData/daemon.json（含 { pid, port, host, token, startedAt, version }）；
 * - 强制 Host / Origin 白名单校验 + Authorization: Bearer <token> 鉴权（/health 除外，仅返回无敏感信息存活状态）；
 * - 完整覆盖 REST/SSE 路由与 Streamable HTTP /mcp 端点（共享 bin/zaowu-mcp.cjs 40+ 工具注册表）；
 * - 支持关窗/重启不断跑与 /api/v1/tasks/recover 断点自动恢复。
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const { createSqliteStore } = require('./sqlite-store.cjs');
const unifiedCatalog = require('../../shared/unified-tool-catalog.cjs');

function loadZaowuMcp() {
  const candidates = [
    path.resolve(__dirname, '../../bin/zaowu-mcp.cjs'),
    process.resourcesPath ? path.join(process.resourcesPath, 'bin', 'zaowu-mcp.cjs') : '',
    path.resolve(__dirname, '../../../bin/zaowu-mcp.cjs'),
  ].filter(Boolean);
  let lastErr = null;
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch (err) {
      lastErr = err;
    }
  }
  console.error('[zaowu-daemon] 加载 bin/zaowu-mcp.cjs 失败，已降级为空工具注册表：', lastErr && lastErr.message ? lastErr.message : lastErr);
  return {
    TOOLS: [],
    handleJsonRpc: async (msg) => ({
      jsonrpc: '2.0',
      id: msg && msg.id !== undefined ? msg.id : null,
      error: { code: -32603, message: 'MCP 模块未就绪' },
    }),
    callTool: async () => ({ isError: true, text: 'MCP 模块未就绪' }),
  };
}

const zaowuMcp = loadZaowuMcp();

const DEFAULT_DAEMON_HOST = '127.0.0.1';
const DEFAULT_DAEMON_PORT = 47920;
const DAEMON_STATE_FILENAME = 'daemon.json';
const MAX_BODY_BYTES = 16 * 1024 * 1024;

function getDaemonVersion() {
  try {
    return require('../../package.json').version || '0.0.8';
  } catch {
    return '0.0.8';
  }
}

function getDefaultUserDataDir(overrideDir = '') {
  if (overrideDir && String(overrideDir).trim()) return path.resolve(String(overrideDir).trim());
  if (process.env.ZAOWU_USER_DATA && String(process.env.ZAOWU_USER_DATA).trim()) {
    return path.resolve(String(process.env.ZAOWU_USER_DATA).trim());
  }
  return path.join(os.homedir(), '.zaowu');
}

function getDaemonStatePath(userDataDir = '') {
  return path.join(getDefaultUserDataDir(userDataDir), DAEMON_STATE_FILENAME);
}

function isAllowedHost(hostHeader = '') {
  const raw = String(hostHeader || '').trim().toLowerCase();
  if (!raw) return false;
  // 允许 127.0.0.1 / localhost / [::1] 及其任意合法端口
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/.test(raw);
}

function isAllowedOrigin(originHeader = '', extraAllowed = []) {
  const raw = String(originHeader || '').trim();
  if (!raw) return true; // 非浏览器 CLI / MCP 客户端通常无 Origin
  const lower = raw.toLowerCase();
  if (lower === 'file://' || lower === 'app://zaowu' || lower.startsWith('app://')) return true;
  if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/.test(lower)) return true;
  if (Array.isArray(extraAllowed)) {
    return extraAllowed.some((item) => String(item || '').trim().toLowerCase() === lower);
  }
  return false;
}

function safeTimingEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  try {
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

function verifyBearerToken(authHeader = '', expectedToken = '') {
  const raw = String(authHeader || '').trim();
  const match = /^Bearer\s+(.+)$/i.exec(raw);
  if (!match) return false;
  return safeTimingEqual(match[1].trim(), expectedToken);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('请求体超过上限（16MB）'), { statusCode: 413, code: 'PAYLOAD_TOO_LARGE' }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) { resolve({}); return; }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('请求体不是合法 JSON'), { statusCode: 400, code: 'INVALID_JSON' }));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function readDaemonState(userDataDir = '') {
  const statePath = getDaemonStatePath(userDataDir);
  if (!fs.existsSync(statePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function writeDaemonState(userDataDir, state) {
  const statePath = getDaemonStatePath(userDataDir);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const tmpPath = `${statePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, statePath);
  return statePath;
}

function tryLoadService(relPath) {
  try {
    return require(path.join(__dirname, relPath));
  } catch {
    return null;
  }
}

/**
 * 探测已有 daemon 状态并向 /health 发起轻量存活检查。
 */
async function getDaemonStatus({ userDataDir = '' } = {}) {
  const state = readDaemonState(userDataDir);
  if (!state || !state.port) {
    return { ok: true, running: false, state: null };
  }
  const host = state.host || DEFAULT_DAEMON_HOST;
  const url = `http://${host}:${state.port}/health`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return { ok: true, running: false, state, reason: `HTTP ${res.status}` };
    const health = await res.json();
    return {
      ok: true,
      running: Boolean(health && health.ok),
      pid: state.pid,
      port: state.port,
      host,
      startedAt: state.startedAt,
      health,
    };
  } catch (err) {
    return { ok: true, running: false, state, reason: err?.message || '无法连接' };
  }
}

function listenWithFallback(server, host, preferredPort) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      if (preferredPort !== 0 && err && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) {
        server.removeListener('error', onError);
        server.listen(0, host, () => resolve(server.address()));
        return;
      }
      reject(err);
    };
    server.once('error', onError);
    server.listen(preferredPort, host, () => {
      server.removeListener('error', onError);
      resolve(server.address());
    });
  });
}

/**
 * 创建并管理一个 Zaowu Daemon 实例（可被 Electron 主进程、CLI 或测试直接调用）。
 */
function createZaowuDaemon(options = {}) {
  const userDataDir = getDefaultUserDataDir(options.userDataDir);
  const host = DEFAULT_DAEMON_HOST; // 安全红线：仅绑定回环地址
  const preferredPort = options.port !== undefined ? Number(options.port) : DEFAULT_DAEMON_PORT;
  const token = String(options.token || crypto.randomBytes(24).toString('hex'));
  const webhookSecret = String(options.webhookSecret || token);
  const allowedOrigins = Array.isArray(options.allowedOrigins) ? options.allowedOrigins : [];
  const version = getDaemonVersion();
  const store = options.store || createSqliteStore({ userDataDir });
  const ownsStore = !options.store;
  let commandBus = options.commandBus || null;
  const setCommandBus = (bus) => {
    commandBus = bus && typeof bus.dispatch === 'function' ? bus : null;
    if (commandBus && typeof zaowuMcp.setUnifiedCommandBus === 'function') {
      zaowuMcp.setUnifiedCommandBus(commandBus);
    }
  };
  if (commandBus) setCommandBus(commandBus);

  /** @type {Map<string, Set<import('http').ServerResponse>>} */
  const sseClients = new Map();
  let server = null;
  let state = null;
  let startedAtMs = 0;
  let stateFilePath = '';

  function emitRunEvent(runId, eventName, data = {}) {
    const clients = sseClients.get(String(runId || ''));
    if (!clients || clients.size === 0) return 0;
    const frame = `event: ${eventName}\ndata: ${JSON.stringify({ runId, event: eventName, at: new Date().toISOString(), ...data })}\n\n`;
    let sent = 0;
    for (const res of clients) {
      try {
        res.write(frame);
        sent += 1;
      } catch {
        clients.delete(res);
      }
    }
    return sent;
  }

  function applyCorsHeaders(req, res) {
    const origin = String(req.headers.origin || '').trim();
    if (origin && isAllowedOrigin(origin, allowedOrigins)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Zaowu-Signature, Mcp-Session-Id');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }
  }

  function recoverInterruptedTasks() {
    const runs = store.list('workflow_runs', { limit: 500 });
    const remoteTasks = store.list('remote_tasks', { limit: 500 });
    const recoveredRuns = [];
    const recoveredRemoteTasks = [];

    for (const run of runs) {
      if (['running', 'resuming', 'interrupted', 'queued'].includes(String(run.status || ''))) {
        const checkpoints = store.list('workflow_checkpoints', { scopeKey: run.id, limit: 200 });
        const nextStatus = checkpoints.length > 0 ? 'waiting_resume' : 'queued';
        const updated = store.upsert('workflow_runs', {
          ...run,
          status: nextStatus,
          recoveredAt: new Date().toISOString(),
          checkpointCount: checkpoints.length,
        });
        recoveredRuns.push({ id: updated.id, status: updated.status, checkpointCount: checkpoints.length });
        emitRunEvent(updated.id, 'task_recovered', { status: updated.status, checkpointCount: checkpoints.length });
      }
    }

    for (const task of remoteTasks) {
      if (['running', 'submitted', 'polling', 'pending'].includes(String(task.status || ''))) {
        const updated = store.upsert('remote_tasks', {
          ...task,
          status: 'waiting_poll',
          recoveredAt: new Date().toISOString(),
        });
        recoveredRemoteTasks.push({ id: updated.id, status: updated.status });
      }
    }

    store.appendAudit({
      action: 'daemon_tasks_recover',
      target: 'daemon',
      detail: { recoveredRuns: recoveredRuns.length, recoveredRemoteTasks: recoveredRemoteTasks.length },
    });

    return {
      ok: true,
      recoveredRuns,
      recoveredRemoteTasks,
      totalRecovered: recoveredRuns.length + recoveredRemoteTasks.length,
    };
  }

  async function handleRequest(req, res) {
    // 1. 强制 Host 白名单校验（防 DNS Rebinding）
    if (!isAllowedHost(req.headers.host)) {
      sendJson(res, 403, { ok: false, code: 'FORBIDDEN_HOST', error: 'Host 不在本地白名单内' });
      return;
    }

    // 2. 强制 Origin 白名单校验（防跨站本地劫持）
    if (!isAllowedOrigin(req.headers.origin, allowedOrigins)) {
      sendJson(res, 403, { ok: false, code: 'FORBIDDEN_ORIGIN', error: 'Origin 不在本地白名单内' });
      return;
    }

    applyCorsHeaders(req, res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', `http://${req.headers.host || `${host}:${preferredPort}`}`);
    } catch {
      sendJson(res, 400, { ok: false, code: 'BAD_URL', error: '非法请求路径' });
      return;
    }
    const pathname = parsedUrl.pathname;

    // 3. 免鉴权 /health 探针（绝不泄露 token / pid / 本地路径）
    if (req.method === 'GET' && pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        service: 'zaowu-daemon',
        status: 'alive',
        version,
        uptimeSec: startedAtMs ? Math.max(0, Math.round((Date.now() - startedAtMs) / 1000)) : 0,
      });
      return;
    }

    // 4. Webhook 支持 Bearer Token 或 HMAC-SHA256 签名鉴权
    const webhookMatch = /^\/api\/v1\/webhooks\/([^/]+)$/.exec(pathname);
    if (req.method === 'POST' && webhookMatch) {
      const triggerId = decodeURIComponent(webhookMatch[1]);
      const sigHeader = String(req.headers['x-zaowu-signature'] || '').trim();
      const bearerOk = verifyBearerToken(req.headers.authorization, token);
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, err.statusCode || 400, { ok: false, code: err.code || 'BAD_BODY', error: err.message });
        return;
      }
      let sigOk = false;
      if (sigHeader) {
        const expectedHex = crypto.createHmac('sha256', webhookSecret).update(JSON.stringify(body)).digest('hex');
        sigOk = safeTimingEqual(sigHeader.replace(/^sha256=/i, ''), expectedHex);
      }
      if (!bearerOk && !sigOk) {
        sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', error: 'Webhook 需要有效的 Bearer Token 或 X-Zaowu-Signature' });
        return;
      }
      const runId = `wh_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      const run = store.upsert('workflow_runs', {
        id: runId,
        runId,
        scopeKey: triggerId,
        kind: 'webhook_trigger',
        triggerId,
        status: 'queued',
        payload: body,
      });
      store.appendAudit({ action: 'webhook_received', target: triggerId, detail: { runId } });
      emitRunEvent(runId, 'queued', { triggerId });
      sendJson(res, 202, { ok: true, triggerId, runId, status: run.status });
      return;
    }

    // 5. 其余所有路由强制 Bearer Token 鉴权
    if (!verifyBearerToken(req.headers.authorization, token)) {
      sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', error: '缺少或无效的 Authorization: Bearer <token>' });
      return;
    }

    try {
      // Streamable HTTP /mcp 端点
      if (pathname === '/mcp') {
        if (req.method === 'GET') {
          sendJson(res, 200, {
            ok: true,
            name: 'zaowu-mcp',
            version,
            transport: 'streamable-http',
            toolsCount: zaowuMcp.TOOLS.length,
          });
          return;
        }
        if (req.method === 'POST') {
          const msg = await readJsonBody(req);
          const rpcResp = await zaowuMcp.handleJsonRpc(msg, { commandBus, source: 'mcp-http' });
          if (rpcResp === null) {
            res.writeHead(202);
            res.end();
            return;
          }
          sendJson(res, 200, rpcResp);
          return;
        }
        sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: '仅支持 POST/GET' });
        return;
      }

      // 统一 Headless 工具面 REST 路由（与 MCP / Agent 共享同一 CommandBus）
      if (pathname === '/api/v1/tools/unified') {
        if (req.method === 'GET') {
          const tools = unifiedCatalog.listUnifiedTools();
          sendJson(res, 200, { ok: true, count: tools.length, tools });
          return;
        }
        if (req.method === 'POST') {
          const body = await readJsonBody(req);
          const toolName = String(body.name || '').trim();
          const toolArgs = body.arguments && typeof body.arguments === 'object' ? body.arguments : {};
          if (!toolName) {
            sendJson(res, 400, { ok: false, code: 'TOOL_NAME_REQUIRED', error: '缺少工具名称 name' });
            return;
          }
          const result = await zaowuMcp.callTool(toolName, toolArgs, { commandBus, source: 'daemon-rest' });
          sendJson(res, result && result.ok === false ? 400 : 200, result);
          return;
        }
      }

      if (req.method === 'GET' && pathname === '/api/v1/status') {
        sendJson(res, 200, {
          ok: true,
          service: 'zaowu-daemon',
          version,
          host,
          port: state?.port || preferredPort,
          startedAt: state?.startedAt || '',
          store: store.stats(),
          mcpToolsCount: zaowuMcp.TOOLS.length,
          sseActiveChannels: sseClients.size,
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/v1/sops') {
        const resSops = await zaowuMcp.callTool('zaowu_sop_list', {});
        sendJson(res, 200, resSops);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/v1/sops/validate') {
        const body = await readJsonBody(req);
        const resVal = await zaowuMcp.callTool('zaowu_sop_validate', body);
        sendJson(res, resVal.ok ? 200 : 400, resVal);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/v1/runs') {
        const status = parsedUrl.searchParams.get('status') || undefined;
        const limit = Number(parsedUrl.searchParams.get('limit') || 100);
        const runs = store.list('workflow_runs', { status, limit });
        sendJson(res, 200, { ok: true, count: runs.length, runs });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/v1/runs') {
        const body = await readJsonBody(req);
        const runId = body.runId || `run_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
        const run = store.upsert('workflow_runs', {
          id: runId,
          runId,
          projectId: body.projectId || '',
          scopeKey: body.sopId || body.projectId || 'default',
          sopId: body.sopId || '',
          kind: body.kind || 'sop_run',
          status: 'queued',
          inputs: body.inputs || {},
          outDir: body.outDir || '',
        });
        store.appendAudit({ action: 'run_created', target: runId, detail: { sopId: run.sopId } });
        emitRunEvent(runId, 'created', { status: run.status, sopId: run.sopId });
        sendJson(res, 201, { ok: true, run });
        return;
      }

      const runEventsMatch = /^\/api\/v1\/runs\/([^/]+)\/events$/.exec(pathname);
      if (req.method === 'GET' && runEventsMatch) {
        const runId = decodeURIComponent(runEventsMatch[1]);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write(`: connected ${runId}\n\n`);
        const run = store.get('workflow_runs', runId);
        if (run) {
          res.write(`event: snapshot\ndata: ${JSON.stringify({ runId, status: run.status, run })}\n\n`);
        }
        if (!sseClients.has(runId)) sseClients.set(runId, new Set());
        sseClients.get(runId).add(res);
        const heartbeat = setInterval(() => {
          try { res.write(': ping\n\n'); } catch { clearInterval(heartbeat); }
        }, 15000);
        heartbeat.unref?.();
        req.on('close', () => {
          clearInterval(heartbeat);
          const set = sseClients.get(runId);
          if (set) {
            set.delete(res);
            if (set.size === 0) sseClients.delete(runId);
          }
        });
        return;
      }

      const runActionMatch = /^\/api\/v1\/runs\/([^/]+)(?:\/(resume|cancel))?$/.exec(pathname);
      if (runActionMatch) {
        const runId = decodeURIComponent(runActionMatch[1]);
        const action = runActionMatch[2] || '';
        const existing = store.get('workflow_runs', runId);
        if (!existing) {
          sendJson(res, 404, { ok: false, code: 'RUN_NOT_FOUND', error: `未找到运行记录：${runId}` });
          return;
        }
        if (req.method === 'GET' && !action) {
          const checkpoints = store.list('workflow_checkpoints', { scopeKey: runId, limit: 200 });
          sendJson(res, 200, { ok: true, run: existing, checkpoints });
          return;
        }
        if (req.method === 'POST' && action === 'resume') {
          const updated = store.upsert('workflow_runs', { ...existing, status: 'resuming', resumedAt: new Date().toISOString() });
          emitRunEvent(runId, 'resumed', { status: updated.status });
          sendJson(res, 200, { ok: true, run: updated });
          return;
        }
        if (req.method === 'POST' && action === 'cancel') {
          const updated = store.upsert('workflow_runs', { ...existing, status: 'cancelled', cancelledAt: new Date().toISOString() });
          emitRunEvent(runId, 'cancelled', { status: updated.status });
          sendJson(res, 200, { ok: true, run: updated });
          return;
        }
      }

      const reviewMatch = /^\/api\/v1\/reviews\/([^/]+)\/decision$/.exec(pathname);
      if (req.method === 'POST' && reviewMatch) {
        const runId = decodeURIComponent(reviewMatch[1]);
        const body = await readJsonBody(req);
        const decision = String(body.decision || '').trim().toLowerCase();
        if (decision !== 'approve' && decision !== 'reject') {
          sendJson(res, 400, { ok: false, code: 'BAD_DECISION', error: 'decision 必须是 approve 或 reject' });
          return;
        }
        if (decision === 'reject' && !String(body.reason || body.note || '').trim()) {
          sendJson(res, 400, { ok: false, code: 'REASON_REQUIRED', error: '驳回决定必须填写具体理由 reason' });
          return;
        }
        const existing = store.get('workflow_runs', runId) || { id: runId, runId, status: 'waiting_review' };
        const entry = {
          decision,
          gateId: body.gateId || 'gate_default',
          targetNodeId: body.targetNodeId || '',
          reviewer: body.reviewer || 'human',
          note: body.reason || body.note || '',
          at: new Date().toISOString(),
        };
        const updated = store.upsert('workflow_runs', {
          ...existing,
          status: decision === 'approve' ? 'approved' : 'rejected',
          lastReview: entry,
          reviewLog: [...(Array.isArray(existing.reviewLog) ? existing.reviewLog : []), entry],
        });
        store.appendAudit({ action: `review_${decision}`, target: runId, actor: entry.reviewer, detail: entry });
        emitRunEvent(runId, 'review_decision', entry);
        sendJson(res, 200, { ok: true, run: updated, decision: entry });
        return;
      }

      // Design Studio 路由族
      if (pathname.startsWith('/api/v1/design/')) {
        if (req.method === 'GET' && pathname === '/api/v1/design/artifacts') {
          const artifacts = store.list('design_artifacts', { limit: 100 });
          sendJson(res, 200, { ok: true, count: artifacts.length, artifacts });
          return;
        }
        if (req.method === 'POST' && pathname === '/api/v1/design/artifacts') {
          const body = await readJsonBody(req);
          const result = await zaowuMcp.callTool('zaowu_design_create_artifact', { ...body, dataDir: userDataDir });
          sendJson(res, result.ok ? 201 : 400, result);
          return;
        }
        if (req.method === 'POST' && pathname === '/api/v1/design/tokens') {
          const body = await readJsonBody(req);
          const result = await zaowuMcp.callTool('zaowu_design_extract_tokens', body);
          sendJson(res, result.ok ? 200 : 503, result);
          return;
        }
        if (req.method === 'POST' && pathname === '/api/v1/design/handoff') {
          const body = await readJsonBody(req);
          const result = await zaowuMcp.callTool('zaowu_design_export_handoff', { ...body, dataDir: userDataDir });
          sendJson(res, result.ok ? 200 : 503, result);
          return;
        }
      }

      // 企业连接器路由族
      if (pathname.startsWith('/api/v1/connectors')) {
        if (req.method === 'GET' && pathname === '/api/v1/connectors') {
          const hub = tryLoadService('./connector-hub.cjs');
          const list = hub && typeof hub.listConnectors === 'function'
            ? hub.listConnectors()
            : ['feishu', 'dingtalk', 'wecom', 'openapi', 'csv', 'sqlite', 'mock_ad_lab'];
          sendJson(res, 200, { ok: true, connectors: list });
          return;
        }
        if (req.method === 'POST' && pathname === '/api/v1/connectors/sync') {
          const body = await readJsonBody(req);
          const result = await zaowuMcp.callTool('zaowu_connector_sync', { ...body, dataDir: userDataDir });
          sendJson(res, result.ok ? 200 : 503, result);
          return;
        }
        if (req.method === 'POST' && pathname === '/api/v1/connectors/analyze-csv') {
          const body = await readJsonBody(req);
          const result = await zaowuMcp.callTool('zaowu_analyze_csv', body);
          sendJson(res, result.ok ? 200 : 400, result);
          return;
        }
      }

      if (req.method === 'POST' && pathname === '/api/v1/tasks/recover') {
        const recovered = recoverInterruptedTasks();
        sendJson(res, 200, recovered);
        return;
      }

      sendJson(res, 404, { ok: false, code: 'NOT_FOUND', error: `未知路由：${req.method} ${pathname}` });
    } catch (err) {
      const code = err?.statusCode || 500;
      sendJson(res, code, { ok: false, code: err?.code || 'INTERNAL_ERROR', error: String(err?.message || err) });
    }
  }

  async function start() {
    if (server) return { ok: true, ...state };
    server = http.createServer(handleRequest);
    const addr = await listenWithFallback(server, host, preferredPort);
    startedAtMs = Date.now();
    state = {
      pid: process.pid,
      host,
      port: addr.port,
      token,
      version,
      startedAt: new Date(startedAtMs).toISOString(),
    };
    stateFilePath = writeDaemonState(userDataDir, state);
    return {
      ok: true,
      ...state,
      stateFilePath,
      url: `http://${host}:${addr.port}`,
      mcpUrl: `http://${host}:${addr.port}/mcp`,
    };
  }

  async function stop() {
    for (const clients of sseClients.values()) {
      for (const res of clients) {
        try { res.end(); } catch { /* ignore */ }
      }
    }
    sseClients.clear();
    if (server) {
      const s = server;
      server = null;
      await new Promise((resolve) => s.close(() => resolve()));
    }
    if (stateFilePath && fs.existsSync(stateFilePath)) {
      try {
        const disk = readDaemonState(userDataDir);
        if (!disk || disk.pid === process.pid) fs.unlinkSync(stateFilePath);
      } catch { /* ignore */ }
    }
    if (ownsStore) {
      try { store.close(); } catch { /* ignore */ }
    }
    return { ok: true, stopped: true };
  }

  return {
    start,
    stop,
    emitRunEvent,
    recoverInterruptedTasks,
    setCommandBus,
    getState: () => (state ? { ...state } : null),
    store,
  };
}

let singletonDaemon = null;

async function startZaowuDaemon(options = {}) {
  if (singletonDaemon && options.reuseSingleton !== false) {
    return singletonDaemon.start();
  }
  const inst = createZaowuDaemon(options);
  const info = await inst.start();
  if (options.reuseSingleton !== false) singletonDaemon = inst;
  return { ...info, daemon: inst };
}

async function stopZaowuDaemon() {
  if (!singletonDaemon) return { ok: true, stopped: false };
  const inst = singletonDaemon;
  singletonDaemon = null;
  return inst.stop();
}

module.exports = {
  DEFAULT_DAEMON_HOST,
  DEFAULT_DAEMON_PORT,
  DAEMON_STATE_FILENAME,
  isAllowedHost,
  isAllowedOrigin,
  verifyBearerToken,
  readDaemonState,
  getDaemonStatePath,
  getDaemonStatus,
  createZaowuDaemon,
  startZaowuDaemon,
  stopZaowuDaemon,
};
