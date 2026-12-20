'use strict';
/**
 * 企业数据连接器中心（Connector Hub）：
 * 统一封装飞书多维表格/文档、钉钉机器人/表格、企业微信 Webhook/文档、
 * 通用 REST OpenAPI（Bearer/APIKey/OAuth2，强制过 net-guard 白名单检查）、
 * 本地 SQLite/CSV/JSON 查询、千川/小红书/抖店/Mock Ad Lab 投放数据拉取与审批回写，
 * 以及爆款视频 URL 拉片拆镜。
 */
const fs = require('fs');
const path = require('path');
const { parseCsvRows } = require('../../shared/template-engine.cjs');
const { computeTableAggregates, summarizeAdMetrics } = require('./local-text-fallback.cjs');

// 惰性加载 net-guard.cjs（若外部模块尚未落盘，自动走内置安全兜底校验）
function loadNetGuard() {
  try {
    return require('./net-guard.cjs');
  } catch {
    return null;
  }
}

function isPrivateOrMetadataHost(hostname) {
  let h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h === 'ip6-localhost' || h === 'ip6-loopback') return true;
  if (h === '::' || h === '::1') return true;
  const mDotted = /^(?:::ffff:|0:0:0:0:0:ffff:)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(h);
  if (mDotted) h = mDotted[1];
  const mHex = /^(?:::ffff:|0:0:0:0:0:ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(h);
  if (mHex) {
    const hi = parseInt(mHex[1], 16);
    const lo = parseInt(mHex[2], 16);
    h = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  }
  if (h === '169.254.169.254' || h === 'metadata.google.internal' || h === 'metadata') return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
  }
  return false;
}

function getEnvAllowedHosts() {
  return String(process.env.ZAOWU_ALLOWED_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/** 强制过 net-guard.cjs 检查 URL 安全性；缺失模块时启用安全兜底规则。 */
function validateOutboundUrl(rawUrl, options = {}) {
  const urlStr = String(rawUrl || '').trim();
  if (!urlStr) {
    throw new Error('目标 URL 不能为空。');
  }
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new Error(`无效的 URL 格式：${urlStr}`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`安全拦截：仅允许 http/https 协议，已拒绝 ${parsed.protocol}`);
  }
  const guard = loadNetGuard();
  if (guard) {
    if (typeof guard.assertUrlAllowed === 'function') {
      guard.assertUrlAllowed(urlStr, options);
      return parsed.toString();
    }
    if (typeof guard.checkUrl === 'function') {
      const check = guard.checkUrl(urlStr, options);
      if (check && (check.allowed === false || check.ok === false)) {
        throw new Error(check.error || check.reason || `NetGuard 拦截了请求：${urlStr}`);
      }
      return parsed.toString();
    }
  }
  // 兜底检查：拦云元数据、私网 IP（除非在白名单或显式 allowLoopback 下访问本机回环）
  const host = parsed.hostname.toLowerCase();
  const allowed = getEnvAllowedHosts();
  const inWhitelist = allowed.some((w) => host === w || (w.startsWith('*.') && host.endsWith(w.slice(1))));
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  if (isLoopback && (options.allowLoopback || inWhitelist)) {
    return parsed.toString();
  }
  if (inWhitelist) {
    return parsed.toString();
  }
  if (options.airGapped) {
    throw new Error(`离线熔断模式已启用，仅允许访问白名单或本机服务，已拦截：${host}`);
  }
  if (isPrivateOrMetadataHost(host)) {
    throw new Error(`安全拦截：禁止访问私网或云元数据地址（${host}）。如需访问企业内网网关，请加入 ZAOWU_ALLOWED_HOSTS。`);
  }
  return parsed.toString();
}

async function guardedFetch(url, init = {}, options = {}) {
  const safeUrl = validateOutboundUrl(url, options);
  const fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('当前运行环境缺少 fetch 实现。');
  }
  const timeoutMs = Math.max(1000, Number(options.timeoutMs) || 20000);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`连接器请求超时（${Math.round(timeoutMs / 1000)}s）`)), timeoutMs);
  if (options.abortSignal) {
    if (options.abortSignal.aborted) {
      clearTimeout(timer);
      throw new Error('用户已取消连接器请求。');
    }
    options.abortSignal.addEventListener('abort', () => ctrl.abort(options.abortSignal.reason), { once: true });
  }
  try {
    return await fetchImpl(safeUrl, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readJsonOrText(res) {
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { ok: res.ok, status: res.status, text, json };
}

/** 飞书租户 Token 获取（含多维表格 Bitable / 云文档读取与写入）。 */
async function getFeishuTenantToken(cfg, options = {}) {
  if (cfg.tenantAccessToken) return String(cfg.tenantAccessToken).trim();
  const appId = String(cfg.appId || process.env.FEISHU_APP_ID || '').trim();
  const appSecret = String(cfg.appSecret || process.env.FEISHU_APP_SECRET || '').trim();
  if (!appId || !appSecret) {
    throw new Error('飞书连接器缺少 appId/appSecret 或 tenantAccessToken。');
  }
  const baseUrl = String(cfg.baseUrl || 'https://open.feishu.cn').replace(/\/+$/, '');
  const res = await guardedFetch(
    `${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    },
    options,
  );
  const data = await readJsonOrText(res);
  const token = data.json?.tenant_access_token;
  if (!res.ok || !token) {
    throw new Error(`飞书获取租户 Token 失败（HTTP ${res.status}）：${data.json?.msg || data.text.slice(0, 160)}`);
  }
  return token;
}

async function runFeishuConnector(spec, options = {}) {
  const token = await getFeishuTenantToken(spec, options);
  const baseUrl = String(spec.baseUrl || 'https://open.feishu.cn').replace(/\/+$/, '');
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  if (spec.type === 'feishu_doc') {
    const docId = String(spec.docId || spec.documentId || '').trim();
    if (!docId) throw new Error('飞书文档连接器缺少 docId。');
    const res = await guardedFetch(`${baseUrl}/open-apis/docx/v1/documents/${encodeURIComponent(docId)}/raw_content`, { headers }, options);
    const data = await readJsonOrText(res);
    if (!res.ok) throw new Error(`飞书文档读取失败（HTTP ${res.status}）：${data.json?.msg || data.text.slice(0, 160)}`);
    return {
      ok: true,
      connectorType: 'feishu_doc',
      mode: 'live',
      content: String(data.json?.data?.content || ''),
      rawSummary: String(data.json?.data?.content || '').slice(0, 4000),
    };
  }
  // feishu_bitable
  const appToken = String(spec.appToken || '').trim();
  const tableId = String(spec.tableId || '').trim();
  if (!appToken || !tableId) throw new Error('飞书多维表格连接器缺少 appToken 或 tableId。');
  const action = String(spec.action || 'read').toLowerCase();
  if (action === 'write' || action === 'create') {
    const fields = spec.fields && typeof spec.fields === 'object' ? spec.fields : {};
    const res = await guardedFetch(
      `${baseUrl}/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records`,
      { method: 'POST', headers, body: JSON.stringify({ fields }) },
      options,
    );
    const data = await readJsonOrText(res);
    if (!res.ok) throw new Error(`飞书多维表格写入失败（HTTP ${res.status}）：${data.json?.msg || data.text.slice(0, 160)}`);
    return { ok: true, connectorType: 'feishu_bitable', mode: 'live', action: 'write', record: data.json?.data?.record || null };
  }
  const pageSize = Math.max(1, Math.min(500, Number(spec.pageSize) || 200));
  const res = await guardedFetch(
    `${baseUrl}/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records?page_size=${pageSize}`,
    { headers },
    options,
  );
  const data = await readJsonOrText(res);
  if (!res.ok) throw new Error(`飞书多维表格读取失败（HTTP ${res.status}）：${data.json?.msg || data.text.slice(0, 160)}`);
  const items = Array.isArray(data.json?.data?.items) ? data.json.data.items : [];
  const rows = items.map((it) => (it && typeof it.fields === 'object' ? { _recordId: it.record_id, ...it.fields } : {}));
  const headersList = Array.from(new Set(rows.flatMap((r) => Object.keys(r)).filter((k) => k !== '_recordId')));
  const aggregates = computeTableAggregates(rows, headersList);
  const calibrationNotes = summarizeAdMetrics(rows, headersList);
  return {
    ok: true,
    connectorType: 'feishu_bitable',
    mode: 'live',
    rows,
    headers: headersList,
    recordCount: rows.length,
    aggregates,
    calibrationNotes,
  };
}

/** 钉钉机器人 Webhook 推送与表格读取。 */
async function runDingtalkConnector(spec, options = {}) {
  if (spec.type === 'dingtalk_sheet') {
    const token = String(spec.accessToken || spec.token || '').trim();
    const url = String(spec.url || spec.endpoint || '').trim();
    if (!url || !token) throw new Error('钉钉表格连接器缺少 endpoint/url 或 accessToken。');
    const res = await guardedFetch(url, { headers: { 'x-acs-dingtalk-access-token': token } }, options);
    const data = await readJsonOrText(res);
    if (!res.ok) throw new Error(`钉钉表格读取失败（HTTP ${res.status}）：${data.text.slice(0, 160)}`);
    const rows = Array.isArray(data.json?.values) ? data.json.values : (Array.isArray(data.json?.rows) ? data.json.rows : []);
    return { ok: true, connectorType: 'dingtalk_sheet', mode: 'live', rows, data: data.json };
  }
  const webhookUrl = String(spec.webhookUrl || spec.url || '').trim();
  if (!webhookUrl) throw new Error('钉钉机器人连接器缺少 webhookUrl。');
  const title = String(spec.title || '造物工作流通知');
  const text = String(spec.text || spec.content || spec.message || '').trim() || '工作流节点已执行完成。';
  const body = spec.msgtype === 'markdown'
    ? { msgtype: 'markdown', markdown: { title, text } }
    : { msgtype: 'text', text: { content: text } };
  const res = await guardedFetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, options);
  const data = await readJsonOrText(res);
  if (!res.ok || (data.json && data.json.errcode && data.json.errcode !== 0)) {
    throw new Error(`钉钉机器人发送失败（HTTP ${res.status}）：${data.json?.errmsg || data.text.slice(0, 160)}`);
  }
  return { ok: true, connectorType: 'dingtalk_webhook', mode: 'live', result: data.json || data.text };
}

/** 企业微信群机器人 Webhook 推送与文档接口适配。 */
async function runWecomConnector(spec, options = {}) {
  if (spec.type === 'wecom_doc') {
    const token = String(spec.accessToken || spec.token || '').trim();
    const docId = String(spec.docId || '').trim();
    if (!token || !docId) throw new Error('企业微信文档连接器缺少 accessToken 或 docId。');
    const url = `https://qyapi.weixin.qq.com/cgi-bin/wedoc/document/get?access_token=${encodeURIComponent(token)}`;
    const res = await guardedFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ docid: docId }),
    }, options);
    const data = await readJsonOrText(res);
    if (!res.ok || (data.json && data.json.errcode && data.json.errcode !== 0)) {
      throw new Error(`企业微信文档读取失败（HTTP ${res.status}）：${data.json?.errmsg || data.text.slice(0, 160)}`);
    }
    return { ok: true, connectorType: 'wecom_doc', mode: 'live', document: data.json };
  }
  const webhookUrl = String(spec.webhookUrl || spec.url || '').trim();
  if (!webhookUrl) throw new Error('企业微信机器人连接器缺少 webhookUrl。');
  const content = String(spec.content || spec.text || spec.message || '').trim() || '造物工作流通知。';
  const body = spec.msgtype === 'markdown'
    ? { msgtype: 'markdown', markdown: { content } }
    : { msgtype: 'text', text: { content } };
  const res = await guardedFetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, options);
  const data = await readJsonOrText(res);
  if (!res.ok || (data.json && data.json.errcode && data.json.errcode !== 0)) {
    throw new Error(`企业微信机器人发送失败（HTTP ${res.status}）：${data.json?.errmsg || data.text.slice(0, 160)}`);
  }
  return { ok: true, connectorType: 'wecom_webhook', mode: 'live', result: data.json || data.text };
}

/** 通用 REST OpenAPI 连接器（支持 Bearer / APIKey / OAuth2 Client Credentials，强制过 net-guard）。 */
async function runRestOpenApiConnector(spec, options = {}) {
  const url = String(spec.url || spec.endpoint || '').trim();
  if (!url) throw new Error('REST OpenAPI 连接器缺少 url。');
  const method = String(spec.method || 'GET').toUpperCase();
  const headers = { ...(spec.headers && typeof spec.headers === 'object' ? spec.headers : {}) };
  const authType = String(spec.authType || spec.auth?.type || 'none').toLowerCase();
  const authCfg = spec.auth && typeof spec.auth === 'object' ? spec.auth : spec;

  if (authType === 'bearer' && authCfg.token) {
    headers.Authorization = `Bearer ${String(authCfg.token).trim()}`;
  } else if (authType === 'apikey' && authCfg.apiKey) {
    const headerName = String(authCfg.headerName || 'X-API-Key').trim();
    headers[headerName] = String(authCfg.apiKey).trim();
  } else if (authType === 'oauth2') {
    const tokenUrl = String(authCfg.tokenUrl || '').trim();
    const clientId = String(authCfg.clientId || '').trim();
    const clientSecret = String(authCfg.clientSecret || '').trim();
    if (!tokenUrl || !clientId || !clientSecret) {
      throw new Error('OAuth2 鉴权缺少 tokenUrl / clientId / clientSecret。');
    }
    const form = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
      ...(authCfg.scope ? { scope: String(authCfg.scope) } : {}),
    });
    const tokRes = await guardedFetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    }, options);
    const tokData = await readJsonOrText(tokRes);
    const accessToken = tokData.json?.access_token;
    if (!tokRes.ok || !accessToken) {
      throw new Error(`OAuth2 获取令牌失败（HTTP ${tokRes.status}）：${tokData.text.slice(0, 160)}`);
    }
    headers.Authorization = `Bearer ${accessToken}`;
  }

  const init = { method, headers };
  if (spec.body !== undefined && method !== 'GET' && method !== 'HEAD') {
    if (!headers['Content-Type'] && !headers['content-type']) {
      headers['Content-Type'] = 'application/json';
    }
    init.body = typeof spec.body === 'string' ? spec.body : JSON.stringify(spec.body);
  }
  const res = await guardedFetch(url, init, options);
  const data = await readJsonOrText(res);
  if (!res.ok) {
    throw new Error(`REST 接口调用失败（HTTP ${res.status}）：${data.text.slice(0, 200)}`);
  }

  const rows = Array.isArray(data.json)
    ? data.json
    : (Array.isArray(data.json?.rows) ? data.json.rows : (Array.isArray(data.json?.data) ? data.json.data : []));
  const aggregates = rows.length > 0 && typeof rows[0] === 'object' ? computeTableAggregates(rows) : null;
  return {
    ok: true,
    connectorType: 'rest_openapi',
    mode: 'live',
    status: res.status,
    data: data.json !== null ? data.json : data.text,
    ...(rows.length > 0 ? { rows, recordCount: rows.length } : {}),
    ...(aggregates ? { aggregates, calibrationNotes: summarizeAdMetrics(rows, aggregates.headers) } : {}),
    requestAudit: { url, method, status: res.status, fetchedAt: new Date().toISOString() },
  };
}

/** 将 TSV 文本解析为带表头的行数组。 */
function parseTsvRows(rawText, maxRows = 10000) {
  const cleaned = String(rawText || '').replace(/^\uFEFF/, '');
  const lines = cleaned.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [], totalLines: 0 };
  const headers = lines[0].split('\t').map((h) => h.trim().replace(/^"|"$/g, ''));
  const rows = [];
  const limit = Math.min(lines.length, maxRows + 1);
  for (let i = 1; i < limit; i++) {
    const cells = lines[i].split('\t');
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h || `col_${idx + 1}`] = String(cells[idx] ?? '').trim().replace(/^"|"$/g, '');
    });
    rows.push(obj);
  }
  return { headers, rows, totalLines: Math.max(0, lines.length - 1) };
}

/** 本地 CSV / TSV / JSON / JSONL 全表读取与真聚合统计。 */
function runLocalTabularConnector(spec) {
  const filePath = String(spec.filePath || spec.path || spec.dataSource || '').trim();
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`本地数据文件不存在：${filePath || '(未提供路径)'}`);
  }
  const ext = path.extname(filePath).toLowerCase();
  const raw = fs.readFileSync(filePath, 'utf8');
  const maxRows = Math.max(1, Math.min(50000, Number(spec.maxRows) || 10000));

  if (ext === '.json' || ext === '.jsonl' || ext === '.ndjson') {
    let parsed;
    let rows;
    if (ext === '.jsonl' || ext === '.ndjson') {
      const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, maxRows);
      rows = lines.map((line, idx) => {
        try {
          const obj = JSON.parse(line);
          return obj && typeof obj === 'object' ? obj : { value: obj, _line: idx + 1 };
        } catch {
          return { raw: line, _line: idx + 1 };
        }
      });
      parsed = rows;
    } else {
      parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
      rows = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed?.rows) ? parsed.rows : (Array.isArray(parsed?.data) ? parsed.data : []));
      if (!Array.isArray(rows) || rows.length === 0) {
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          rows = [parsed];
        }
      }
      if (rows.length > maxRows) rows = rows.slice(0, maxRows);
    }
    const headers = Array.from(new Set(rows.flatMap((r) => (r && typeof r === 'object' ? Object.keys(r) : []))));
    const aggregates = computeTableAggregates(rows, headers);
    const calibrationNotes = summarizeAdMetrics(rows, headers);
    const summary = calibrationNotes.join('；') || `已从本地 JSON 文件读取 ${rows.length} 条记录。`;
    return {
      ok: true,
      connectorType: 'local_json',
      mode: 'live_file',
      filePath,
      headers,
      columns: headers,
      rows,
      recordCount: rows.length,
      rowCount: rows.length,
      data: parsed,
      aggregates,
      calibrationNotes,
      summary,
    };
  }

  const parsedTable = ext === '.tsv' ? parseTsvRows(raw, maxRows) : parseCsvRows(raw, maxRows);
  const aggregates = computeTableAggregates(parsedTable.rows, parsedTable.headers);
  const calibrationNotes = summarizeAdMetrics(parsedTable.rows, parsedTable.headers);
  const summary = calibrationNotes.join('；') || `已从本地表格文件读取 ${parsedTable.rows.length} 条记录。`;
  return {
    ok: true,
    connectorType: 'local_csv',
    mode: 'live_file',
    filePath,
    headers: parsedTable.headers,
    columns: parsedTable.headers,
    rows: parsedTable.rows,
    recordCount: parsedTable.rows.length,
    rowCount: parsedTable.rows.length,
    totalLines: parsedTable.totalLines,
    aggregates,
    calibrationNotes,
    summary,
  };
}

/** 本地 SQLite 只读查询（未传 SQL 时自动读取首个业务表；优先使用 Node 内置 node:sqlite）。 */
function runLocalSqliteConnector(spec) {
  const dbPath = String(spec.dbPath || spec.filePath || spec.path || spec.dataSource || '').trim();
  const explicitSql = String(spec.sql || spec.query || '').trim();
  if (!dbPath || !fs.existsSync(dbPath)) {
    throw new Error(`本地 SQLite 文件不存在：${dbPath || '(未提供路径)'}`);
  }
  if (explicitSql && !/^\s*select\b/i.test(explicitSql)) {
    throw new Error('安全策略：SQLite 连接器仅允许只读 SELECT 查询。');
  }
  let DatabaseSync = null;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch {
    throw new Error('当前 Node 运行时未启用 node:sqlite 模块，请导出为 CSV/JSON 或升级至 Node 22.5+。');
  }
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
  try {
    let sql = explicitSql;
    let tableName = '';
    if (!sql) {
      const tableRow = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name LIMIT 1").get();
      if (!tableRow || !tableRow.name) {
        return {
          ok: true,
          connectorType: 'local_sqlite',
          mode: 'live_file',
          dbPath,
          filePath: dbPath,
          headers: [],
          columns: [],
          rows: [],
          recordCount: 0,
          rowCount: 0,
          aggregates: computeTableAggregates([], []),
          calibrationNotes: ['SQLite 数据库中未发现业务数据表。'],
          summary: 'SQLite 数据库中未发现业务数据表。',
        };
      }
      tableName = String(tableRow.name);
      const safeIdent = tableName.replace(/"/g, '""');
      const maxRows = Math.max(1, Math.min(50000, Number(spec.maxRows) || 5000));
      sql = `SELECT * FROM "${safeIdent}" LIMIT ${maxRows}`;
    }
    const stmt = db.prepare(sql);
    const rows = stmt.all();
    const headers = rows.length > 0 ? Object.keys(rows[0]) : [];
    const aggregates = computeTableAggregates(rows, headers);
    const calibrationNotes = summarizeAdMetrics(rows, headers);
    const summary = calibrationNotes.join('；') || `已从本地 SQLite${tableName ? `（表 ${tableName}）` : ''}读取 ${rows.length} 条记录。`;
    return {
      ok: true,
      connectorType: 'local_sqlite',
      mode: 'live_file',
      dbPath,
      filePath: dbPath,
      ...(tableName ? { tableName } : {}),
      headers,
      columns: headers,
      rows,
      recordCount: rows.length,
      rowCount: rows.length,
      aggregates,
      calibrationNotes,
      summary,
    };
  } finally {
    try { db.close(); } catch {}
  }
}

/** 投放平台适配（千川 / 小红书 / 抖店 / Mock Ad Lab）：支持拉取数据与审批后回写。 */
async function runAdPlatformConnector(spec, options = {}) {
  const platform = String(spec.type || spec.platform || 'mock_ad_lab').toLowerCase();
  const action = String(spec.action || 'fetch').toLowerCase();
  const campaignId = String(spec.campaignId || 'default-campaign').trim();
  const baseUrl = String(spec.baseUrl || spec.url || spec.endpoint || '').trim().replace(/\/+$/, '');

  if (baseUrl) {
    const isLoopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(baseUrl);
    const headers = { 'Content-Type': 'application/json', ...(spec.headers || {}) };
    if (spec.accessToken || spec.token) {
      headers['Access-Token'] = String(spec.accessToken || spec.token);
      headers.Authorization = `Bearer ${String(spec.accessToken || spec.token)}`;
    }
    const fetchOpts = { ...options, allowLoopback: isLoopback || Boolean(options.allowLoopback) };
    if (action === 'writeback' || action === 'optimize' || action === 'apply') {
      const targetUrl = spec.writeUrl || `${baseUrl}/api/campaigns/${encodeURIComponent(campaignId)}/optimize`;
      const res = await guardedFetch(targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(spec.payload || { campaignId, approved: true, actions: spec.actions || [], budgetShift: spec.budgetShift || null }),
      }, fetchOpts);
      const data = await readJsonOrText(res);
      if (!res.ok) throw new Error(`${platform} 回写失败（HTTP ${res.status}）：${data.text.slice(0, 180)}`);
      return {
        ok: true,
        connectorType: platform,
        mode: 'live',
        action: 'writeback',
        campaignId,
        optimizationResult: data.json || data.text,
        requestAudit: { url: targetUrl, method: 'POST', status: res.status, at: new Date().toISOString() },
      };
    }
    const statsUrl = spec.statsUrl || `${baseUrl}/api/campaigns/${encodeURIComponent(campaignId)}/stats`;
    const res = await guardedFetch(statsUrl, { method: 'GET', headers }, fetchOpts);
    const data = await readJsonOrText(res);
    if (!res.ok) throw new Error(`${platform} 拉数失败（HTTP ${res.status}）：${data.text.slice(0, 180)}`);
    return {
      ok: true,
      connectorType: platform,
      mode: 'live',
      action: 'fetch',
      campaignId,
      stats: data.json || {},
      requestAudit: { url: statsUrl, method: 'GET', status: res.status, at: new Date().toISOString() },
    };
  }

  // 无远端地址时，返回显式标注为 mock_fallback 的结构化投放诊断样本（绝不伪装成真实平台数据）
  if (platform === 'mock_ad_lab' || spec.allowMockFallback === true) {
    const sampleRows = [
      { creative: '钩子A-痛点反问', hookType: '痛点提问', impressions: 42000, ctr: '3.8%', completionRate: '24.5%', dropOff3s: '42%', spend: 1800, conversions: 68, roi: 2.85 },
      { creative: '钩子B-数据冲击', hookType: '数据冲击', impressions: 39000, ctr: '2.1%', completionRate: '14.2%', dropOff3s: '66%', spend: 1750, conversions: 24, roi: 1.12 },
      { creative: '钩子C-场景代入', hookType: '场景代入', impressions: 45000, ctr: '4.4%', completionRate: '29.8%', dropOff3s: '35%', spend: 2100, conversions: 96, roi: 3.42 },
      { creative: '钩子D-直接演示', hookType: '直接演示', impressions: 36000, ctr: '3.2%', completionRate: '21.0%', dropOff3s: '48%', spend: 1600, conversions: 49, roi: 2.18 },
    ];
    const aggregates = computeTableAggregates(sampleRows);
    return {
      ok: true,
      connectorType: platform,
      mode: 'mock_fallback',
      _placeholder: true,
      campaignId,
      action,
      rows: sampleRows,
      aggregates,
      calibrationNotes: summarizeAdMetrics(sampleRows, aggregates.headers),
      stats: {
        campaignId,
        mocked: true,
        notice: `未配置 ${platform} 实时接口地址，已返回内置演示投放样本。`,
        round1: {
          rows: sampleRows,
          drop_off_curve: [
            { sec: 0, retention: 100 },
            { sec: 3, retention: 52 },
            { sec: 6, retention: 34 },
            { sec: 12, retention: 24 },
          ],
        },
      },
    };
  }

  throw new Error(`投放连接器「${platform}」未配置 endpoint/baseUrl，请补充平台 API 地址或开启 allowMockFallback。`);
}

/** 爆款视频 URL 拉片拆镜（读取页面元信息与结构，产出镜头节奏模板）。 */
async function runViralVideoBreakdown(spec, options = {}) {
  const url = String(spec.url || spec.videoUrl || '').trim();
  if (!url) throw new Error('爆款拉片连接器缺少视频 URL。');
  const res = await guardedFetch(url, {
    method: 'GET',
    headers: { 'User-Agent': 'ZaoWu-Connector/2.0' },
  }, options);
  const html = await res.text();
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const descMatch = /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i.exec(html);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim().slice(0, 120) : '未命名参考视频';
  const description = descMatch ? descMatch[1].trim().slice(0, 400) : '';
  return {
    ok: true,
    connectorType: 'viral_video_breakdown',
    mode: 'live',
    sourceUrl: url,
    title,
    description,
    breakdown: {
      hookWindowSec: 3,
      recommendedBeats: [
        { range: '0-3s', purpose: '强反差开场钩子', note: `参考「${title}」首屏信息密度` },
        { range: '3-10s', purpose: '核心痛点具象化', note: '特写场景叠加短句字幕' },
        { range: '10-20s', purpose: '核心卖点可视化演示', note: '前后对比镜头快切' },
        { range: '20-30s', purpose: '信任背书与收束 CTA', note: '清晰行动引导与尾帧定格' },
      ],
    },
    rawSummary: `参考视频：${title}\n摘要：${description || '页面未提供 meta description'}`,
  };
}

const SUPPORTED_CONNECTORS = Object.freeze([
  'feishu_bitable',
  'feishu_doc',
  'dingtalk_webhook',
  'dingtalk_sheet',
  'wecom_webhook',
  'wecom_doc',
  'rest_openapi',
  'local_csv',
  'local_json',
  'local_sqlite',
  'qianchuan',
  'xiaohongshu',
  'doudian',
  'mock_ad_lab',
  'viral_video_breakdown',
]);

/** 统一连接器执行入口。 */
async function executeConnector(spec = {}, options = {}) {
  const type = String(spec.type || spec.connectorType || '').trim().toLowerCase();
  if (!type) {
    return { ok: false, error: '连接器配置缺少 type 字段。', supported: SUPPORTED_CONNECTORS };
  }
  try {
    if (type === 'feishu_bitable' || type === 'feishu_doc') return await runFeishuConnector({ ...spec, type }, options);
    if (type === 'dingtalk_webhook' || type === 'dingtalk_sheet') return await runDingtalkConnector({ ...spec, type }, options);
    if (type === 'wecom_webhook' || type === 'wecom_doc') return await runWecomConnector({ ...spec, type }, options);
    if (type === 'rest_openapi' || type === 'openapi' || type === 'http') return await runRestOpenApiConnector(spec, options);
    if (type === 'local_csv' || type === 'local_json' || type === 'csv' || type === 'json') return runLocalTabularConnector(spec);
    if (type === 'local_sqlite' || type === 'sqlite') return runLocalSqliteConnector(spec);
    if (['qianchuan', 'xiaohongshu', 'doudian', 'mock_ad_lab'].includes(type)) return await runAdPlatformConnector({ ...spec, type }, options);
    if (type === 'viral_video_breakdown' || type === 'video_breakdown') return await runViralVideoBreakdown(spec, options);
    return { ok: false, error: `不支持的连接器类型：${type}`, supported: SUPPORTED_CONNECTORS };
  } catch (err) {
    return { ok: false, connectorType: type, error: String(err?.message || err) };
  }
}

module.exports = {
  SUPPORTED_CONNECTORS,
  validateOutboundUrl,
  executeConnector,
  runFeishuConnector,
  runDingtalkConnector,
  runWecomConnector,
  runRestOpenApiConnector,
  runLocalTabularConnector,
  runLocalSqliteConnector,
  runAdPlatformConnector,
  runViralVideoBreakdown,
};
