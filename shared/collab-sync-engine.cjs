'use strict';
/**
 * 造物 M4.4 同构协同内核（零原生编译依赖 · 企业安全加固版）：
 * 客户端「局域网主机开房」与独立开源服务端「zaowu-server」共用同一份引擎：
 * - 服务端强制 RBAC（owner / editor / reviewer / viewer）：所有写操作严格校验服务端角色与会话凭证；
 * - 禁用 URL Query 传递房间口令或凭证：仅允许 HTTP Header / WS Sec-WebSocket-Protocol 或首帧认证消息；
 * - WebSocket 握手与认证复用 roomCodeFailures 防爆破锁（5 次失败锁定 60 秒）；
 * - 支持可选 TLS 证书开关与结构化 JSONL 审计日志。
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const RBAC_ROLES = Object.freeze(['owner', 'editor', 'reviewer', 'viewer']);

const RBAC_PERMISSIONS = Object.freeze({
  owner: new Set(['read', 'manage_roles', 'publish_sop', 'sync_run', 'create_task', 'submit_task', 'upload_asset']),
  editor: new Set(['read', 'publish_sop', 'sync_run', 'create_task', 'submit_task', 'upload_asset']),
  reviewer: new Set(['read', 'submit_task', 'upload_asset']),
  viewer: new Set(['read']),
});

const DEFAULT_ROLES = [
  { id: 'role_director', name: '总编导 / 流程负责人', group: '编导组', rbacRole: 'owner', canEditWorkflow: true, canClaimTask: true, canApproveReview: true, canRunSop: true },
  { id: 'role_metrics', name: '投流数据专员', group: '投放组', rbacRole: 'editor', canEditWorkflow: false, canClaimTask: true, canApproveReview: false, canRunSop: true },
  { id: 'role_editor_review', name: '编导审核', group: '编导组', rbacRole: 'reviewer', canEditWorkflow: false, canClaimTask: true, canApproveReview: true, canRunSop: true },
  { id: 'role_legal', name: '法务 / 负责人终审', group: '合规组', rbacRole: 'reviewer', canEditWorkflow: false, canClaimTask: true, canApproveReview: true, canRunSop: false },
  { id: 'role_visual', name: '视觉美术师', group: '视觉组', rbacRole: 'editor', canEditWorkflow: false, canClaimTask: true, canApproveReview: false, canRunSop: true },
  { id: 'role_audio', name: '配音剪辑师', group: '后期组', rbacRole: 'editor', canEditWorkflow: false, canClaimTask: true, canApproveReview: false, canRunSop: false },
  { id: 'role_compose', name: '后期合成师', group: '后期组', rbacRole: 'editor', canEditWorkflow: false, canClaimTask: true, canApproveReview: false, canRunSop: true },
];

function inferRbacRoleFromLabel(roleLabel = '', { isFirstMember = false, hasAdminToken = false, requestedRbacRole = '' } = {}) {
  const req = String(requestedRbacRole || '').trim().toLowerCase();
  if (hasAdminToken) return 'owner';
  const label = String(roleLabel || '').trim().toLowerCase();
  const isExplicitViewerLabel = /观察|只读|viewer|observer|guest|访客|围观/.test(label);
  if (RBAC_ROLES.includes(req)) {
    // 非管理员令牌不允许客户端直接自封 owner
    if (req === 'owner' && !isFirstMember) return 'editor';
    return req;
  }
  if (isExplicitViewerLabel) return 'viewer';
  if (isFirstMember) return 'owner';
  if (!label) return 'viewer';
  if (/法务|合规|审核|终审|审校|reviewer|legal|audit/.test(label)) return 'reviewer';
  if (/总编导|负责人|admin|owner|director|管理员/.test(label)) return 'editor';
  if (/专员|美术|配音|剪辑|合成|编辑|editor|creator/.test(label)) return 'editor';
  return 'viewer';
}

function hasRbacPermission(rbacRole, permission) {
  const role = RBAC_ROLES.includes(rbacRole) ? rbacRole : 'viewer';
  return RBAC_PERMISSIONS[role].has(permission);
}

function generateRandomRoomCode() {
  const raw = crypto.randomBytes(10).toString('base64url').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return (raw + crypto.randomBytes(6).toString('hex').toUpperCase()).slice(0, 14);
}

function hashRoomCode(code, saltHex = '') {
  const clean = String(code || '').trim();
  if (!clean) return { hash: '', salt: '' };
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(clean, salt, 32).toString('hex');
  return { hash, salt };
}

function verifyRoomCodeHash(providedCode, expectedHash, salt) {
  const clean = String(providedCode || '').trim();
  const hashHex = String(expectedHash || '').trim();
  const saltStr = String(salt || '').trim();
  if (!clean || !hashHex || !saltStr) return false;
  try {
    const derived = crypto.scryptSync(clean, saltStr, 32);
    const expectedBuf = Buffer.from(hashHex, 'hex');
    if (derived.length === 0 || derived.length !== expectedBuf.length) return false;
    return crypto.timingEqual ? crypto.timingEqual(derived, expectedBuf) : crypto.timingSafeEqual(derived, expectedBuf);
  } catch {
    return false;
  }
}

function redactCollabString(text, extraSecrets = []) {
  let out = String(text || '');
  for (const sec of Array.isArray(extraSecrets) ? extraSecrets : []) {
    const clean = String(sec || '').trim();
    if (clean.length >= 4) {
      out = out.split(clean).join('<KEY>');
    }
  }
  return out
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer <KEY>')
    .replace(/\b(?:sk-|AQ\.)[A-Za-z0-9._-]{8,}/g, '<KEY>')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '<KEY>')
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{16,}/g, '<KEY>')
    .replace(/([?&](?:key|api_key|apikey|token|access_token|secret|password)=)[^&\s"']+/gi, '$1<KEY>')
    .replace(/[a-z]:[\\/]Users[\\/][^\\/\s"'`]+/gi, '~')
    .replace(/\/(?:Users|home)[\\/][^\\/\s"'`]+/gi, '~')
    .replace(/(^|[^a-zA-Z0-9_])([a-zA-Z]:[\\/][^\s"'`<>|]+)/g, (_, pfx, absPath) => {
      const base = path.win32.basename(absPath.replace(/[\\/]+$/, ''));
      return `${pfx}${base ? `<LOCAL_PATH>/${base}` : '<LOCAL_PATH>'}`;
    });
}

function redactForCollab(value, depth = 0, extraSecrets = []) {
  if (depth > 8) return value;
  if (typeof value === 'string') {
    return redactCollabString(value, extraSecrets);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactForCollab(item, depth + 1, extraSecrets));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/^(apiKey|api_key|secret|token|accessToken|refreshToken|password|authorization|roomCode|roomCodeHash|roomCodeSalt|sessionToken|adminToken)$/i.test(k)) {
        out[k] = '<REDACTED>';
      } else {
        out[k] = redactForCollab(v, depth + 1, extraSecrets);
      }
    }
    return out;
  }
  return value;
}

function mergeCollabReviewedOutput(originalOutput, editedOutput) {
  if (!editedOutput || typeof editedOutput !== 'object') return originalOutput;
  if (!originalOutput || typeof originalOutput !== 'object') return editedOutput;
  if (Array.isArray(editedOutput)) {
    if (!Array.isArray(originalOutput) || originalOutput.length !== editedOutput.length) return editedOutput;
    return editedOutput.map((item, idx) => mergeCollabReviewedOutput(originalOutput[idx], item));
  }
  const merged = { ...originalOutput };
  for (const [k, v] of Object.entries(editedOutput)) {
    const origVal = originalOutput[k];
    if (typeof v === 'string' && typeof origVal === 'string') {
      const looksRedacted = v.includes('<KEY>') || v.includes('<REDACTED>') || v.includes('<LOCAL_PATH>') || /(?:^|[\s/\\])~(?:[\\/]|$)/.test(v);
      merged[k] = looksRedacted ? origVal : v;
    } else if (v && typeof v === 'object' && origVal && typeof origVal === 'object') {
      merged[k] = mergeCollabReviewedOutput(origVal, v);
    } else {
      merged[k] = v;
    }
  }
  return merged;
}

function parseWsSubprotocolAuth(req) {
  const raw = String(req?.headers?.['sec-websocket-protocol'] || '').trim();
  if (!raw) return null;
  const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (p.startsWith('zaowu-auth.')) {
      try {
        const b64 = p.slice('zaowu-auth.'.length);
        const decoded = Buffer.from(b64, 'base64url').toString('utf8');
        return { roomCode: decoded, protocol: p };
      } catch {}
    }
  }
  return null;
}

function hasCredentialInQuery(urlObj) {
  if (!urlObj || !urlObj.searchParams) return false;
  return ['roomCode', 'room_code', 'token', 'access_token', 'secret', 'password', 'apiKey', 'api_key'].some(
    (k) => urlObj.searchParams.has(k),
  );
}

function extractRoomCodeFromHeaders(req) {
  const headerCode = String(req?.headers?.['x-zaowu-room-code'] || '').trim();
  if (headerCode) return headerCode;
  const auth = String(req?.headers?.authorization || '').trim();
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  return '';
}

function createCollabEngine({
  dataDir,
  roomCode = '',
  roomName = '造物团队协作空间',
  adminToken = '',
  tls = null,
  auditLogPath = '',
  ssoAdapter = null,
} = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const assetsDir = path.join(dataDir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  const statePath = path.join(dataDir, 'collab-state.json');
  const effectiveAuditPath = auditLogPath ? path.resolve(auditLogPath) : path.join(dataDir, 'audit.log');

  let runtimeRoomCode = '';
  let needsInitialPersist = false;
  let ownerAssigned = false;

  function writeAudit(event, detail = {}, req = null) {
    const entry = {
      ts: new Date().toISOString(),
      event: String(event || 'unknown'),
      ip: req ? String(req?.socket?.remoteAddress || 'unknown') : '',
      ...redactForCollab(detail, 0, runtimeRoomCode ? [runtimeRoomCode] : []),
    };
    try {
      fs.mkdirSync(path.dirname(effectiveAuditPath), { recursive: true });
      fs.appendFileSync(effectiveAuditPath, `${JSON.stringify(entry)}\n`, 'utf8');
    } catch {}
  }

  function loadInitialState() {
    const cleanInputCode = String(roomCode || '').trim();
    const base = {
      roomCodeHash: '',
      roomCodeSalt: '',
      roomName: String(roomName || '造物团队协作空间').trim(),
      roles: [...DEFAULT_ROLES],
      sharedSops: [],
      tasks: [],
      runs: [],
      assets: {},
    };
    try {
      if (!fs.existsSync(statePath)) {
        runtimeRoomCode = cleanInputCode || generateRandomRoomCode();
        const hashed = hashRoomCode(runtimeRoomCode);
        base.roomCodeHash = hashed.hash;
        base.roomCodeSalt = hashed.salt;
        needsInitialPersist = true;
        return base;
      }
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      const legacyPlainCode = String(parsed.roomCode || '').trim();
      const existingHash = String(parsed.roomCodeHash || '').trim();
      const existingSalt = String(parsed.roomCodeSalt || '').trim();

      let finalHash = existingHash;
      let finalSalt = existingSalt;

      if (cleanInputCode) {
        runtimeRoomCode = cleanInputCode;
        if (!existingHash || !existingSalt || !verifyRoomCodeHash(cleanInputCode, existingHash, existingSalt)) {
          const hashed = hashRoomCode(cleanInputCode);
          finalHash = hashed.hash;
          finalSalt = hashed.salt;
          needsInitialPersist = true;
        }
      } else if (existingHash && existingSalt) {
        runtimeRoomCode = '';
      } else if (legacyPlainCode) {
        runtimeRoomCode = legacyPlainCode;
        const hashed = hashRoomCode(legacyPlainCode);
        finalHash = hashed.hash;
        finalSalt = hashed.salt;
        needsInitialPersist = true;
      } else {
        runtimeRoomCode = generateRandomRoomCode();
        const hashed = hashRoomCode(runtimeRoomCode);
        finalHash = hashed.hash;
        finalSalt = hashed.salt;
        needsInitialPersist = true;
      }

      if (Object.prototype.hasOwnProperty.call(parsed, 'roomCode')) {
        needsInitialPersist = true;
      }

      const { roomCode: _ignoredLegacyCode, ...safeParsed } = parsed;
      return {
        ...base,
        ...safeParsed,
        roomCodeHash: finalHash,
        roomCodeSalt: finalSalt,
        roles: Array.isArray(parsed.roles) && parsed.roles.length ? parsed.roles : base.roles,
        sharedSops: Array.isArray(parsed.sharedSops) ? parsed.sharedSops : [],
        tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
        runs: Array.isArray(parsed.runs) ? parsed.runs : [],
        assets: parsed.assets && typeof parsed.assets === 'object' ? parsed.assets : {},
      };
    } catch {
      runtimeRoomCode = cleanInputCode || generateRandomRoomCode();
      const hashed = hashRoomCode(runtimeRoomCode);
      base.roomCodeHash = hashed.hash;
      base.roomCodeSalt = hashed.salt;
      needsInitialPersist = true;
      return base;
    }
  }

  const state = loadInitialState();
  const onlineMembers = new Map(); // memberId -> public info
  const memberSessions = new Map(); // memberId -> { memberId, rbacRole, sessionToken, name, roleLabel }
  const wsClients = new Set();
  const roomCodeFailures = new Map();

  function persist() {
    const tmpPath = `${statePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify({
      roomCodeHash: state.roomCodeHash,
      roomCodeSalt: state.roomCodeSalt,
      roomName: state.roomName,
      roles: state.roles,
      sharedSops: state.sharedSops,
      tasks: state.tasks.slice(-100),
      runs: state.runs.slice(-60),
      assets: state.assets,
    }, null, 2), 'utf8');
    try {
      fs.renameSync(tmpPath, statePath);
    } catch {
      try { fs.copyFileSync(tmpPath, statePath); } finally { try { fs.unlinkSync(tmpPath); } catch {} }
    }
  }

  if (needsInitialPersist) persist();

  function getSnapshot() {
    return {
      roomName: state.roomName,
      members: Array.from(onlineMembers.values()),
      roles: state.roles,
      sharedSops: state.sharedSops,
      tasks: state.tasks.slice().reverse(),
      runs: state.runs.slice().reverse(),
    };
  }

  function getRoomCode() {
    return runtimeRoomCode;
  }

  function broadcast(payload) {
    const raw = JSON.stringify(payload);
    for (const ws of wsClients) {
      if (ws.readyState === 1) {
        try { ws.send(raw); } catch {}
      }
    }
  }

  function emitSnapshot(event = null) {
    broadcast({
      type: 'sync:state',
      event,
      snapshot: getSnapshot(),
    });
  }

  function readJsonBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > 25 * 1024 * 1024) {
          reject(new Error('请求体过大（超过 25MB）'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve(text ? JSON.parse(text) : {});
        } catch (err) {
          reject(err);
        }
      });
      req.on('error', reject);
    });
  }

  function sendJson(res, status, data) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      ...(res.__corsOrigin ? { 'Access-Control-Allow-Origin': res.__corsOrigin } : {}),
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-ZaoWu-Room-Code, X-ZaoWu-Member-Id, X-ZaoWu-Session-Token, X-ZaoWu-Admin-Token',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    });
    res.end(JSON.stringify(data));
  }

  function allowedCorsOrigin(req) {
    const origin = String(req?.headers?.origin || '').trim();
    if (!origin) return '';
    if (/^file:\/\//i.test(origin)) return origin;
    if (/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)(?::\d+)?$/i.test(origin)) {
      return origin;
    }
    return '';
  }

  function getClientIp(req) {
    return String(req?.socket?.remoteAddress || 'unknown');
  }

  function isIpLocked(ip) {
    const rec = roomCodeFailures.get(ip);
    return Boolean(rec?.lockedUntil && rec.lockedUntil > Date.now());
  }

  function recordAuthFailure(ip) {
    const now = Date.now();
    const prev = roomCodeFailures.get(ip);
    const withinWindow = prev && (now - (prev.firstAt || 0)) < 60000;
    const count = (withinWindow ? Number(prev.count || 0) : 0) + 1;
    roomCodeFailures.set(ip, {
      count,
      firstAt: withinWindow ? prev.firstAt : now,
      lockedUntil: count >= 5 ? now + 60000 : 0,
    });
    return count >= 5;
  }

  function verifyRoomCodeForIp(code, ip, req = null) {
    if (isIpLocked(ip)) {
      writeAudit('auth_locked', { ip }, req);
      return { ok: false, locked: true };
    }
    const ok = verifyRoomCodeHash(String(code || '').trim(), state.roomCodeHash, state.roomCodeSalt);
    if (ok) {
      roomCodeFailures.delete(ip);
      return { ok: true, locked: false };
    }
    const nowLocked = recordAuthFailure(ip);
    writeAudit('auth_failed', { ip, locked: nowLocked }, req);
    return { ok: false, locked: nowLocked };
  }

  function checkRoomCode(req) {
    const ip = getClientIp(req);
    const code = extractRoomCodeFromHeaders(req);
    return verifyRoomCodeForIp(code, ip, req).ok;
  }

  function isRoomCodeLocked(req) {
    return isIpLocked(getClientIp(req));
  }

  function resolveSessionMember(req) {
    const memberId = String(req?.headers?.['x-zaowu-member-id'] || '').trim();
    const sessionToken = String(req?.headers?.['x-zaowu-session-token'] || '').trim();
    if (!memberId || !sessionToken || !memberSessions.has(memberId)) return null;
    const sess = memberSessions.get(memberId);
    if (!sess || !sess.sessionToken) return null;
    const a = Buffer.from(sessionToken, 'utf8');
    const b = Buffer.from(sess.sessionToken, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    return sess;
  }

  function authorizeWrite(req, res, permission, actionName) {
    const session = resolveSessionMember(req);
    // 严格 RBAC：写操作必须持有效服务端注册会话且具备对应角色权限
    if (!session) {
      writeAudit('rbac_denied', { action: actionName, reason: 'missing_session' }, req);
      sendJson(res, 403, { error: 'RBAC 校验失败：请先通过 /api/collab/join 注册成员身份后再执行写操作。' });
      return null;
    }
    if (!hasRbacPermission(session.rbacRole, permission)) {
      writeAudit('rbac_denied', { action: actionName, memberId: session.memberId, rbacRole: session.rbacRole, permission }, req);
      sendJson(res, 403, { error: `RBAC 权限不足：当前角色「${session.rbacRole}」无权执行 ${actionName}。` });
      return null;
    }
    return session;
  }

  const requestHandler = async (req, res) => {
    res.__corsOrigin = allowedCorsOrigin(req);
    if (req.method === 'OPTIONS') {
      sendJson(res, 204, {});
      return;
    }

    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    if (pathname === '/api/health') {
      sendJson(res, 200, { ok: true });
      return;
    }

    // SSO 配置发现接口（仅返回启用状态，不泄露密钥）
    if (pathname === '/api/auth/sso/providers' && req.method === 'GET') {
      const list = ssoAdapter && typeof ssoAdapter.listPublicProviders === 'function'
        ? ssoAdapter.listPublicProviders()
        : [];
      sendJson(res, 200, { ok: true, providers: list });
      return;
    }

    // 严禁在 URL Query 中传递房间口令或凭证
    if (hasCredentialInQuery(urlObj)) {
      writeAudit('auth_query_rejected', { path: pathname }, req);
      sendJson(res, 400, { error: '安全策略禁止在 URL Query 中传递房间口令或凭证，请使用 X-ZaoWu-Room-Code 请求头。' });
      return;
    }

    if (pathname.startsWith('/api/collab/assets/') && req.method === 'GET') {
      if (!checkRoomCode(req)) {
        sendJson(res, isRoomCodeLocked(req) ? 429 : 403, {
          error: isRoomCodeLocked(req) ? '口令尝试次数过多，请 60 秒后再试。' : '房间口令不匹配，无法读取该团队素材。',
        });
        return;
      }
      const assetId = pathname.slice('/api/collab/assets/'.length).replace(/[^a-zA-Z0-9_.-]/g, '');
      const meta = state.assets[assetId];
      if (!meta || !meta.fileName || !fs.existsSync(path.join(assetsDir, meta.fileName))) {
        sendJson(res, 404, { error: '资产不存在' });
        return;
      }
      const fullPath = path.join(assetsDir, meta.fileName);
      res.writeHead(200, {
        'Content-Type': meta.mime || 'application/octet-stream',
        ...(res.__corsOrigin ? { 'Access-Control-Allow-Origin': res.__corsOrigin } : {}),
      });
      fs.createReadStream(fullPath).pipe(res);
      return;
    }

    if (!checkRoomCode(req)) {
      sendJson(res, isRoomCodeLocked(req) ? 429 : 403, {
        error: isRoomCodeLocked(req) ? '口令尝试次数过多，请 60 秒后再试。' : '房间口令不匹配，无法接入该团队空间。',
      });
      return;
    }

    try {
      if (pathname === '/api/collab/state' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, snapshot: getSnapshot() });
        return;
      }

      if (pathname === '/api/collab/join' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const memberId = String(body.memberId || `m_${crypto.randomBytes(4).toString('hex')}`).trim();
        const providedAdminToken = String(req.headers['x-zaowu-admin-token'] || body.adminToken || '').trim();
        const hasValidAdmin = Boolean(
          adminToken && providedAdminToken && providedAdminToken.length === adminToken.length
          && crypto.timingSafeEqual(Buffer.from(providedAdminToken), Buffer.from(adminToken)),
        );
        const isFirst = !ownerAssigned && !adminToken;
        const rbacRole = inferRbacRoleFromLabel(body.roleLabel || '', {
          isFirstMember: isFirst,
          hasAdminToken: hasValidAdmin,
          requestedRbacRole: body.rbacRole || '',
        });
        if (rbacRole === 'owner') ownerAssigned = true;

        const sessionToken = crypto.randomBytes(24).toString('base64url');
        const info = {
          memberId,
          name: String(body.name || '协作同事').trim(),
          roleLabel: String(body.roleLabel || '团队成员').trim(),
          rbacRole,
          joinedAt: new Date().toISOString(),
        };
        onlineMembers.set(memberId, info);
        memberSessions.set(memberId, { ...info, sessionToken });
        writeAudit('member_joined', { memberId, name: info.name, roleLabel: info.roleLabel, rbacRole }, req);
        emitSnapshot({ kind: 'member_joined', member: info });
        sendJson(res, 200, { ok: true, member: info, sessionToken, snapshot: getSnapshot() });
        return;
      }

      if (pathname === '/api/collab/roles' && req.method === 'POST') {
        const session = authorizeWrite(req, res, 'manage_roles', 'manage_roles');
        if (!session) return;
        const body = await readJsonBody(req);
        const roleName = String(body.name || '').trim();
        if (!roleName) {
          sendJson(res, 400, { error: '岗位名称不能为空' });
          return;
        }
        const roleId = body.id || `role_${Date.now().toString(36)}`;
        const nextRole = {
          id: roleId,
          name: roleName,
          group: String(body.group || '自定义岗位组').trim(),
          rbacRole: RBAC_ROLES.includes(body.rbacRole) ? body.rbacRole : (body.canApproveReview ? 'reviewer' : 'editor'),
          canEditWorkflow: Boolean(body.canEditWorkflow),
          canClaimTask: body.canClaimTask !== false,
          canApproveReview: Boolean(body.canApproveReview),
          canRunSop: body.canRunSop !== false,
        };
        const idx = state.roles.findIndex((r) => r.id === roleId || r.name === roleName);
        if (idx >= 0) state.roles[idx] = nextRole;
        else state.roles.push(nextRole);
        persist();
        writeAudit('role_saved', { actor: session.memberId, roleId, roleName }, req);
        emitSnapshot({ kind: 'roles_updated', role: nextRole });
        sendJson(res, 200, { ok: true, role: nextRole, snapshot: getSnapshot() });
        return;
      }

      if (pathname === '/api/collab/sops' && req.method === 'POST') {
        const session = authorizeWrite(req, res, 'publish_sop', 'publish_sop');
        if (!session) return;
        const body = await readJsonBody(req);
        if (!body.sop || !body.sop.meta?.id) {
          sendJson(res, 400, { error: '缺少有效工作流定义' });
          return;
        }
        const entry = {
          sopId: body.sop.meta.id,
          name: body.sop.meta.name || body.sop.meta.id,
          category: body.sop.meta.category || '团队共享',
          publishedBy: body.publishedBy || session.name || '流程管理员',
          updatedAt: new Date().toISOString(),
          sop: body.sop,
        };
        const idx = state.sharedSops.findIndex((s) => s.sopId === entry.sopId);
        if (idx >= 0) state.sharedSops[idx] = entry;
        else state.sharedSops.unshift(entry);
        persist();
        writeAudit('sop_published', { actor: session.memberId, sopId: entry.sopId }, req);
        emitSnapshot({ kind: 'sop_published', sopId: entry.sopId, name: entry.name });
        sendJson(res, 200, { ok: true, entry, snapshot: getSnapshot() });
        return;
      }

      if (pathname === '/api/collab/runs/sync' && req.method === 'POST') {
        const session = authorizeWrite(req, res, 'sync_run', 'sync_run');
        if (!session) return;
        const body = await readJsonBody(req);
        if (!body.runId) {
          sendJson(res, 400, { error: '缺少 runId' });
          return;
        }
        const idx = state.runs.findIndex((r) => r.runId === body.runId);
        const entry = {
          runId: body.runId,
          sopId: body.sopId || '',
          sopName: body.sopName || '团队创作工单',
          initiatorName: body.initiatorName || session.name || '同事',
          status: body.status || 'running',
          activeNodeId: body.activeNodeId || '',
          activeNodeTitle: body.activeNodeTitle || '',
          nodeStates: body.nodeStates || {},
          finalAssetId: body.finalAssetId || '',
          updatedAt: new Date().toISOString(),
        };
        if (idx >= 0) state.runs[idx] = { ...state.runs[idx], ...entry };
        else state.runs.push(entry);
        persist();
        writeAudit('run_synced', { actor: session.memberId, runId: entry.runId, status: entry.status }, req);
        emitSnapshot({ kind: 'run_progress', run: entry });
        sendJson(res, 200, { ok: true, run: entry });
        return;
      }

      if (pathname === '/api/collab/tasks' && req.method === 'POST') {
        const session = authorizeWrite(req, res, 'create_task', 'create_task');
        if (!session) return;
        const body = await readJsonBody(req);
        const taskId = body.taskId || `task_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
        const task = {
          taskId,
          runId: body.runId || '',
          sopName: body.sopName || '标准 SOP 流程',
          nodeId: body.nodeId || '',
          nodeTitle: body.nodeTitle || '待办确认',
          requiredRole: String(body.requiredRole || '编导审核').trim(),
          status: 'pending',
          initiatorName: String(body.initiatorName || session.name || '发起人'),
          assigneeName: '',
          payload: body.payload || {},
          editedOutput: null,
          createdAt: new Date().toISOString(),
          completedAt: '',
        };
        state.tasks.push(task);
        persist();
        writeAudit('task_created', { actor: session.memberId, taskId, requiredRole: task.requiredRole }, req);
        emitSnapshot({ kind: 'task_created', task });
        sendJson(res, 200, { ok: true, task, snapshot: getSnapshot() });
        return;
      }

      if (pathname.startsWith('/api/collab/tasks/') && pathname.endsWith('/submit') && req.method === 'POST') {
        const session = authorizeWrite(req, res, 'submit_task', 'submit_task');
        if (!session) return;
        const taskId = pathname.slice('/api/collab/tasks/'.length, -'/submit'.length);
        const body = await readJsonBody(req);
        const task = state.tasks.find((t) => t.taskId === taskId);
        if (!task) {
          sendJson(res, 404, { error: '找不到该待办工单' });
          return;
        }
        task.status = body.rejected ? 'rejected' : 'completed';
        task.assigneeName = String(body.assigneeName || session.name || task.requiredRole || '处理人');
        task.editedOutput = body.editedOutput || task.payload;
        task.comment = String(body.comment || '');
        task.completedAt = new Date().toISOString();
        persist();
        writeAudit('task_submitted', { actor: session.memberId, taskId, status: task.status }, req);
        emitSnapshot({ kind: 'task_completed', task });
        sendJson(res, 200, { ok: true, task, snapshot: getSnapshot() });
        return;
      }

      if (pathname === '/api/collab/assets' && req.method === 'POST') {
        const session = authorizeWrite(req, res, 'upload_asset', 'upload_asset');
        if (!session) return;
        const body = await readJsonBody(req);
        if (!body.base64) {
          sendJson(res, 400, { error: '缺少资产文件内容' });
          return;
        }
        const buf = Buffer.from(body.base64, 'base64');
        const hash = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 14);
        const ext = path.extname(body.originalName || '') || '.bin';
        const fileName = `${hash}${ext}`;
        fs.writeFileSync(path.join(assetsDir, fileName), buf);
        state.assets[hash] = {
          assetId: hash,
          fileName,
          originalName: body.originalName || fileName,
          mime: body.mime || 'application/octet-stream',
          sizeBytes: buf.length,
          createdAt: new Date().toISOString(),
        };
        persist();
        writeAudit('asset_uploaded', { actor: session.memberId, assetId: hash, bytes: buf.length }, req);
        sendJson(res, 200, { ok: true, asset: state.assets[hash] });
        return;
      }

      sendJson(res, 404, { error: `未知接口 ${pathname}` });
    } catch (err) {
      sendJson(res, 500, { error: err?.message || '协同服务器内部错误' });
    }
  };

  const server = (tls && tls.enabled && tls.certPath && tls.keyPath && fs.existsSync(tls.certPath) && fs.existsSync(tls.keyPath))
    ? https.createServer({ cert: fs.readFileSync(tls.certPath), key: fs.readFileSync(tls.keyPath) }, requestHandler)
    : http.createServer(requestHandler);

  const wss = new WebSocketServer({
    server,
    path: '/ws',
    handleProtocols: (protocols) => {
      for (const p of protocols) {
        if (p === 'zaowu-collab-v1' || p.startsWith('zaowu-auth.')) return p;
      }
      return false;
    },
  });

  wss.on('connection', (ws, req) => {
    const ip = getClientIp(req);
    const urlObj = new URL(req.url || '/ws', 'http://127.0.0.1');

    // 禁止 URL Query 传口令或凭证
    if (hasCredentialInQuery(urlObj)) {
      writeAudit('ws_query_rejected', { ip }, req);
      ws.close(4001, 'Credentials in query string are forbidden');
      return;
    }

    // 复用防爆破锁
    if (isIpLocked(ip)) {
      writeAudit('ws_locked', { ip }, req);
      ws.close(4029, 'Too many failed auth attempts');
      return;
    }

    let authenticated = false;
    let info = null;
    let authTimer = null;

    const finalizeAuth = (payload = {}) => {
      if (authenticated) return;
      const providedCode = String(payload.roomCode || '').trim();
      const check = verifyRoomCodeForIp(providedCode, ip, req);
      if (!check.ok) {
        ws.close(check.locked ? 4029 : 4003, check.locked ? 'Too many failed auth attempts' : 'Invalid room code');
        return;
      }
      authenticated = true;
      if (authTimer) {
        clearTimeout(authTimer);
        authTimer = null;
      }
      const memberId = String(payload.memberId || urlObj.searchParams.get('memberId') || `m_${crypto.randomBytes(4).toString('hex')}`).trim();
      const existingSess = memberSessions.get(memberId);
      const rbacRole = existingSess?.rbacRole || inferRbacRoleFromLabel(payload.roleLabel || '', { isFirstMember: false });
      info = {
        memberId,
        name: String(payload.name || existingSess?.name || '同事').trim(),
        roleLabel: String(payload.roleLabel || existingSess?.roleLabel || '团队成员').trim(),
        rbacRole,
        joinedAt: new Date().toISOString(),
      };
      onlineMembers.set(memberId, info);
      wsClients.add(ws);
      writeAudit('ws_authenticated', { memberId, rbacRole }, req);
      ws.send(JSON.stringify({ type: 'sync:state', event: { kind: 'welcome', member: info }, snapshot: getSnapshot() }));
      emitSnapshot({ kind: 'member_joined', member: info });
    };

    // 优先检查 Sec-WebSocket-Protocol 子协议头凭证
    const protoAuth = parseWsSubprotocolAuth(req);
    const headerCode = extractRoomCodeFromHeaders(req);
    if (protoAuth?.roomCode) {
      finalizeAuth({ roomCode: protoAuth.roomCode });
    } else if (headerCode) {
      finalizeAuth({ roomCode: headerCode });
    } else {
      // 否则等待首帧认证消息（5 秒超时）
      authTimer = setTimeout(() => {
        if (!authenticated) {
          ws.close(4003, 'Authentication timeout');
        }
      }, 5000);
      if (authTimer.unref) authTimer.unref();
    }

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(String(data || ''));
        if (!authenticated) {
          if (msg && msg.type === 'auth') {
            finalizeAuth(msg);
          } else {
            recordAuthFailure(ip);
            ws.close(4003, 'Auth frame required');
          }
        }
      } catch {
        if (!authenticated) {
          recordAuthFailure(ip);
          ws.close(4003, 'Invalid auth message');
        }
      }
    });

    ws.on('close', () => {
      if (authTimer) clearTimeout(authTimer);
      if (authenticated && info) {
        wsClients.delete(ws);
        onlineMembers.delete(info.memberId);
        emitSnapshot({ kind: 'member_left', memberId: info.memberId });
      }
    });
  });

  return {
    server,
    wss,
    state,
    getSnapshot,
    getRoomCode,
    isTlsEnabled: Boolean(server instanceof https.Server),
    getAuditLogPath: () => effectiveAuditPath,
    async listen(port = 19620, host = '0.0.0.0') {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, resolve);
      });
      const addr = server.address();
      return { port: addr.port, host };
    },
    async close() {
      for (const ws of wsClients) {
        try { ws.close(); } catch {}
      }
      try { server.closeAllConnections?.(); } catch {}
      await new Promise((r) => server.close(() => r()));
    },
  };
}

module.exports = {
  DEFAULT_ROLES,
  RBAC_ROLES,
  RBAC_PERMISSIONS,
  inferRbacRoleFromLabel,
  hasRbacPermission,
  hashRoomCode,
  verifyRoomCodeHash,
  redactForCollab,
  mergeCollabReviewedOutput,
  createCollabEngine,
};
