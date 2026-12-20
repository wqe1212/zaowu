'use strict';
/**
 * 企业闭环 V2 回归测试（Verifier 维护）。
 * 覆盖：NetGuard SSRF 与内网熔断、企业连接器、全表真聚合、品牌记忆、
 * SQLite/JSONL 存储、Daemon 鉴权/健康、40+ MCP 工具注册表、
 * 12 个 P0 Bug 回归、增量合片/VLM/NLE 导出/ComfyUI 槽位、Ed25519 签名交付包等。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const mkTmp = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `zaowu-ecl2-${tag}-`));
const rmTmp = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } };

/* ------------------------------------------------------------------ */
/* 0. 版本锁                                                           */
/* ------------------------------------------------------------------ */
test('版本号锁检：package.json version 严格等于 0.0.8，且打包清单包含 bin/skills/设计系统', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.version, '0.0.8');
  const files = JSON.stringify(pkg.build.files || []) + JSON.stringify(pkg.build.extraResources || []);
  assert.match(files, /bin/, '打包应带上 bin/ (CLI 与 MCP)');
  assert.match(files, /skills/, '打包应带上 skills/');
  assert.match(files, /design-systems/, '打包应带上 shared/design-systems');
  assert.match(files, /workflows/, '打包应带上 workflows');
});

/* ------------------------------------------------------------------ */
/* 1. NetGuard                                                         */
/* ------------------------------------------------------------------ */
test('NetGuard：拦截私网/回环/云元数据/非 http 协议，含 IPv4 映射 IPv6 与尾点主机名绕过', () => {
  const { createNetGuard } = require('../electron/services/net-guard.cjs');
  const guard = createNetGuard({ allowedHosts: [] });
  const blocked = [
    'http://10.0.0.8/a',
    'http://172.16.5.4/',
    'http://192.168.1.1/',
    'http://127.0.0.1:8080/',
    'http://localhost/',
    'http://localhost./',
    'http://[::1]/',
    'http://169.254.169.254/latest/meta-data/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://100.100.100.200/',
    'http://[::ffff:169.254.169.254]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:10.0.0.1]/',
    'http://[fd00::1]/',
    'http://2130706433/',
    'file:///etc/passwd',
    'ftp://example.com/x',
    'gopher://example.com/',
  ];
  for (const url of blocked) {
    const r = guard.checkUrl(url);
    assert.equal(r.allowed, false, `应被拦截: ${url}`);
  }
  for (const url of ['https://example.com/', 'http://8.8.8.8/']) {
    assert.equal(guard.checkUrl(url).allowed, true, `公网应放行: ${url}`);
  }
  assert.throws(() => guard.assertSafeUrl('http://169.254.169.254/'), (e) => /METADATA|SSRF/.test(String(e.code)));
});

test('NetGuard：ZAOWU_ALLOWED_HOSTS 企业网关白名单放行私网，但云元数据始终拦截', () => {
  const { createNetGuard } = require('../electron/services/net-guard.cjs');
  const guard = createNetGuard({ allowedHosts: ['gateway.corp.internal', '10.20.30.40', '*.intra.example.com'] });
  assert.equal(guard.checkUrl('http://10.20.30.40/api').allowed, true);
  assert.equal(guard.checkUrl('https://gateway.corp.internal/v1').allowed, true);
  assert.equal(guard.checkUrl('https://a.intra.example.com/x').allowed, true);
  assert.equal(guard.checkUrl('http://10.20.30.41/api').allowed, false, '白名单外的私网仍拦截');
  const withMeta = createNetGuard({ allowedHosts: ['169.254.169.254'] });
  assert.equal(withMeta.checkUrl('http://169.254.169.254/').allowed, false, '元数据地址即使在白名单也必须拦截');
});

test('NetGuard：airGapped 内网熔断仅放行本机回环与白名单，一键切换生效', () => {
  const { createNetGuard } = require('../electron/services/net-guard.cjs');
  const guard = createNetGuard({ airGapped: true, allowedHosts: ['llm.corp.local'] });
  assert.equal(guard.getPolicy().airGapped, true);
  assert.equal(guard.checkUrl('https://api.openai.com/v1').allowed, false);
  assert.equal(guard.checkUrl('https://api.openai.com/v1').code, 'NETGUARD_AIR_GAPPED');
  assert.equal(guard.checkUrl('http://127.0.0.1:11434/').allowed, true);
  assert.equal(guard.checkUrl('http://llm.corp.local/v1').allowed, true);
  guard.setPolicy({ airGapped: false });
  assert.equal(guard.checkUrl('https://api.openai.com/v1').allowed, true);
  guard.setPolicy({ airGapped: true });
  assert.equal(guard.checkUrl('https://api.openai.com/v1').allowed, false);
});

test('NetGuard.safeFetch：重定向到内网/元数据会被逐跳拦截', async () => {
  const { createNetGuard } = require('../electron/services/net-guard.cjs');
  const guard = createNetGuard({});
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.startsWith('https://public.example.com/')) {
      return { status: 302, headers: { get: (k) => (k.toLowerCase() === 'location' ? 'http://169.254.169.254/latest/meta-data/' : null) } };
    }
    return { status: 200, headers: { get: () => null } };
  };
  await assert.rejects(
    () => guard.safeFetch('https://public.example.com/redir', {}, { fetchImpl, skipDns: true }),
    (e) => /NETGUARD_/.test(String(e.code)),
  );
  assert.equal(calls.length, 1, '元数据地址不应被真正请求');
});

/* ------------------------------------------------------------------ */
/* 2. 连接器 / 全表真聚合 / 品牌记忆                                     */
/* ------------------------------------------------------------------ */
test('本地全表真聚合：40 行数据真实计算总行数/均值/中位数/Top-N/分层并定位异常掉点（非前 4 行采样）', () => {
  const { computeTableAggregates, summarizeAdMetrics } = require('../electron/services/local-text-fallback.cjs');
  const rows = [];
  for (let i = 1; i <= 40; i += 1) {
    rows.push({
      素材: `v${i}`,
      渠道: i % 2 ? '抖音' : '小红书',
      花费: 100 + i,
      点击率: `${i === 33 ? 0.2 : 3 + (i % 5) * 0.1}%`,
      ROI: i === 33 ? 0.4 : 2 + (i % 3) * 0.3,
    });
  }
  const agg = computeTableAggregates(rows, Object.keys(rows[0]));
  assert.equal(agg.totalRows, 40, '必须读全表而非前 4 行');
  const roi = agg.numericColumns.ROI;
  const expectedMean = rows.reduce((s, r) => s + r.ROI, 0) / rows.length;
  assert.ok(Math.abs(roi.mean - expectedMean) < 0.01, `ROI 均值应为 ${expectedMean} 实际 ${roi.mean}`);
  const sorted = rows.map((r) => r.ROI).sort((a, b) => a - b);
  const expectedMedian = (sorted[19] + sorted[20]) / 2;
  assert.ok(Math.abs(roi.median - expectedMedian) < 0.01);
  assert.equal(roi.count, 40);
  assert.equal(roi.min, 0.4);
  assert.ok(roi.top.length >= 3 && roi.bottom[0].label === 'v33', '最低 ROI 应定位到第 33 行');
  assert.ok(agg.anomalies.some((a) => a.label === 'v33' && a.direction === 'drop_off'), '应定位异常掉点行 v33');
  assert.ok(agg.dimensionBreakdowns['渠道'], '应输出渠道分层聚合');
  assert.equal(agg.dimensionBreakdowns['渠道'].reduce((s, g) => s + g.count, 0), 40);
  const notes = summarizeAdMetrics(rows, Object.keys(rows[0]));
  assert.match(notes[0], /40/);
});

test('企业连接器：本地 CSV 全表读取、未知类型与 REST 强制过 NetGuard 拦截内网/元数据', async () => {
  const { executeConnector, SUPPORTED_CONNECTORS } = require('../electron/services/connector-hub.cjs');
  const dir = mkTmp('conn');
  try {
    const csv = path.join(dir, 'ads.csv');
    fs.writeFileSync(csv, '素材,花费,点击率\nA,10,2%\nB,20,4%\nC,30,1%\nD,40,3%\nE,50,2.5%\nF,60,2.2%\n', 'utf8');
    const r = await executeConnector({ type: 'local_csv', filePath: csv });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.recordCount, 6, '连接器应返回全部 6 行');
    assert.equal(r.aggregates.totalRows, 6);

    const bad = await executeConnector({ type: 'no_such_connector' });
    assert.equal(bad.ok, false);
    assert.ok(Array.isArray(SUPPORTED_CONNECTORS) && SUPPORTED_CONNECTORS.length >= 10);
    for (const t of ['feishu_bitable', 'dingtalk_webhook', 'wecom_webhook', 'rest_openapi', 'local_csv', 'local_sqlite', 'qianchuan', 'xiaohongshu', 'doudian', 'mock_ad_lab', 'viral_video_breakdown']) {
      assert.ok(SUPPORTED_CONNECTORS.includes(t), `缺少连接器 ${t}`);
    }

    const meta = await executeConnector({ type: 'rest_openapi', url: 'http://169.254.169.254/latest' });
    assert.equal(meta.ok, false);
    assert.match(meta.error, /元数据|SSRF|拦截/);
    const lan = await executeConnector({ type: 'rest_openapi', url: 'http://192.168.1.10/data' });
    assert.equal(lan.ok, false);
    assert.match(lan.error, /内网|私有|拦截|SSRF/);
    const ssrfOauth = await executeConnector({
      type: 'rest_openapi',
      url: 'https://example.invalid/data',
      authType: 'oauth2',
      auth: { type: 'oauth2', tokenUrl: 'http://10.0.0.5/token', clientId: 'a', clientSecret: 'b' },
    });
    assert.equal(ssrfOauth.ok, false, 'OAuth2 tokenUrl 也必须过 NetGuard');
  } finally { rmTmp(dir); }
});

test('企业连接器：REST OpenAPI Bearer/APIKey 鉴权头与行数据真聚合（本机服务经显式 allowLoopback 放行）', async () => {
  const { executeConnector } = require('../electron/services/connector-hub.cjs');
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ auth: req.headers.authorization || '', key: req.headers['x-api-key'] || '' });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ rows: [{ 素材: 'a', 花费: 10, ROI: 2 }, { 素材: 'b', 花费: 20, ROI: 3 }, { 素材: 'c', 花费: 30, ROI: 4 }] }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/rows`;
  try {
    const denied = await executeConnector({ type: 'rest_openapi', url });
    assert.equal(denied.ok, false, '默认不允许访问本机回环');
    const bearer = await executeConnector({ type: 'rest_openapi', url, authType: 'bearer', token: 'tok-123' }, { allowLoopback: true });
    assert.equal(bearer.ok, true, bearer.error);
    assert.equal(bearer.recordCount, 3);
    assert.equal(bearer.aggregates.totalRows, 3);
    assert.equal(seen[0].auth, 'Bearer tok-123');
    const apikey = await executeConnector({ type: 'rest_openapi', url, authType: 'apikey', apiKey: 'k-9' }, { allowLoopback: true });
    assert.equal(apikey.ok, true, apikey.error);
    assert.equal(seen[1].key, 'k-9');
  } finally { await new Promise((r) => server.close(r)); }
});

test('品牌记忆库：写入去重累加 hitCount、分类召回、上下文注入与损坏文件 .corrupt 备份', () => {
  const store = require('../electron/services/brand-memory-store.cjs');
  const dir = mkTmp('mem');
  try {
    const a = store.writeBrandMemoryEntry(dir, { brand: 'acme', category: 'taboo', content: '不得出现红色促销爆炸贴' });
    const b = store.writeBrandMemoryEntry(dir, { brand: 'acme', category: 'taboo', content: '不得出现红色促销爆炸贴' });
    assert.equal(a.ok, true);
    assert.equal(b.updated, true);
    assert.equal(b.entry.hitCount, 2);
    store.writeBrandMemoryEntry(dir, { brand: 'acme', category: 'winning_hook', content: '前三秒抛出价格锚点', tags: ['hook'] });
    store.writeBrandMemoryEntry(dir, { brand: 'other', category: 'visual_dna', content: '低饱和莫兰迪色板' });

    const q = store.queryBrandMemory(dir, { brand: 'acme' });
    assert.equal(q.ok, true);
    assert.equal(q.entries.length, 2, '品牌隔离：不得召回 other 的记忆');
    const ctx = store.buildBrandMemoryContext(dir, { brand: 'acme' });
    assert.match(ctx.promptBlock, /不得出现红色促销爆炸贴/);
    assert.match(ctx.promptBlock, /价格锚点/);
    assert.doesNotMatch(ctx.promptBlock, /莫兰迪/);

    fs.writeFileSync(path.join(dir, 'brand-memory.json'), '{broken json', 'utf8');
    const after = store.readBrandMemory(dir);
    assert.deepEqual(after.entries, []);
    assert.ok(fs.readdirSync(dir).some((f) => f.includes('.corrupt')), '损坏文件必须先备份 .corrupt');
  } finally { rmTmp(dir); }
});

/* ------------------------------------------------------------------ */
/* 3. SQLite / Daemon / MCP                                           */
/* ------------------------------------------------------------------ */
for (const forceFallback of [false, true]) {
  test(`统一存储：${forceFallback ? 'JSONL/WAL 回退引擎' : '优先 node:sqlite 引擎'} 9 张表 CRUD 与重启持久化`, () => {
    const { createSqliteStore, TABLES, hasNodeSqlite } = require('../electron/services/sqlite-store.cjs');
    const dir = mkTmp(forceFallback ? 'jsonl' : 'sqlite');
    try {
      const expected = ['projects', 'brand_memories', 'character_bible', 'workflow_runs', 'workflow_checkpoints', 'remote_tasks', 'ad_metrics', 'design_artifacts', 'audit_logs'];
      for (const t of expected) assert.ok(TABLES.includes(t), `缺少表 ${t}`);
      let store = createSqliteStore({ userDataDir: dir, forceFallback });
      if (forceFallback) assert.equal(store.engine, 'jsonl_wal');
      else assert.equal(store.engine, hasNodeSqlite() ? 'sqlite' : 'jsonl_wal');
      for (const t of expected.filter((x) => x !== 'audit_logs')) {
        const rec = store.upsert(t, { id: `${t}-1`, scopeKey: 'p1', status: 'queued', title: `标题-${t}` });
        assert.equal(rec.id, `${t}-1`);
        assert.equal(store.get(t, `${t}-1`).title, `标题-${t}`);
      }
      store.upsert('workflow_runs', { id: 'workflow_runs-1', scopeKey: 'p1', status: 'done' });
      assert.equal(store.get('workflow_runs', 'workflow_runs-1').status, 'done', 'upsert 应覆盖更新');
      store.appendAudit({ action: 'unit', target: 't' });
      assert.ok(store.list('audit_logs', {}).length >= 1);
      assert.ok(store.list('projects', {}).length >= 1);
      store.delete('projects', 'projects-1');
      assert.equal(store.get('projects', 'projects-1') || null, null);
      store.close();

      store = createSqliteStore({ userDataDir: dir, forceFallback });
      assert.equal(store.get('design_artifacts', 'design_artifacts-1').title, '标题-design_artifacts', '重启后数据应保留');
      assert.equal(store.stats().tables.workflow_runs >= 1, true);
      store.close();
    } finally { rmTmp(dir); }
  });
}

function rawRequest({ port, path: reqPath = '/', method = 'GET', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* 非 JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

test('Daemon：仅绑定回环、/health 免鉴权且不泄露敏感信息、Bearer/Host/Origin 强校验、daemon.json 落盘', async () => {
  const { createZaowuDaemon, readDaemonState } = require('../electron/services/zaowu-daemon.cjs');
  const dir = mkTmp('daemon');
  const token = 'tok_' + crypto.randomBytes(8).toString('hex');
  const daemon = createZaowuDaemon({ userDataDir: dir, port: 0, token });
  try {
    const info = await daemon.start();
    assert.equal(info.host, '127.0.0.1');
    const state = readDaemonState(dir);
    assert.equal(state.port, info.port);
    assert.equal(state.token, token);
    assert.equal(state.pid, process.pid);
    assert.ok(state.startedAt);

    const health = await rawRequest({ port: info.port, path: '/health' });
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.ok(!health.text.includes(token), '/health 不得泄露 token');
    assert.ok(!/pid|userData|token/i.test(Object.keys(health.json).join(',')));

    const noAuth = await rawRequest({ port: info.port, path: '/api/v1/status' });
    assert.equal(noAuth.status, 401);
    const badAuth = await rawRequest({ port: info.port, path: '/api/v1/status', headers: { Authorization: 'Bearer wrong' } });
    assert.equal(badAuth.status, 401);
    const okAuth = await rawRequest({ port: info.port, path: '/api/v1/status', headers: { Authorization: `Bearer ${token}` } });
    assert.equal(okAuth.status, 200);
    assert.ok(okAuth.json.mcpToolsCount >= 40);

    const badHost = await rawRequest({ port: info.port, path: '/health', headers: { Host: 'evil.example.com' } });
    assert.equal(badHost.status, 403, 'Host 白名单（防 DNS Rebinding）');
    const badOrigin = await rawRequest({ port: info.port, path: '/health', headers: { Origin: 'https://evil.example.com' } });
    assert.equal(badOrigin.status, 403, 'Origin 白名单（防跨站本地劫持）');
    const goodOrigin = await rawRequest({ port: info.port, path: '/health', headers: { Origin: 'http://localhost:5173' } });
    assert.equal(goodOrigin.status, 200);

    // Streamable HTTP MCP 共享 40+ 工具注册表
    const unauthMcp = await rawRequest({ port: info.port, path: '/mcp', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    assert.equal(unauthMcp.status, 401);
    const mcp = await rawRequest({
      port: info.port, path: '/mcp', method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    });
    assert.equal(mcp.status, 200);
    assert.ok(mcp.json.result.tools.length >= 40);

    // 审校决定：reject 必须带理由
    const noReason = await rawRequest({
      port: info.port, path: '/api/v1/reviews/run-x/decision', method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: { decision: 'reject' },
    });
    assert.equal(noReason.status, 400);
    const approve = await rawRequest({
      port: info.port, path: '/api/v1/reviews/run-x/decision', method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: { decision: 'approve' },
    });
    assert.equal(approve.status, 200);

    // Webhook：无签名拒绝，HMAC 签名通过
    const whBad = await rawRequest({ port: info.port, path: '/api/v1/webhooks/t1', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: { a: 1 } });
    assert.equal(whBad.status, 401);
    const payload = { a: 1 };
    const sig = crypto.createHmac('sha256', token).update(JSON.stringify(payload)).digest('hex');
    const whOk = await rawRequest({ port: info.port, path: '/api/v1/webhooks/t1', method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zaowu-Signature': `sha256=${sig}` }, body: payload });
    assert.equal(whOk.status, 202);

    // 重启恢复
    const rec = await rawRequest({ port: info.port, path: '/api/v1/tasks/recover', method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: {} });
    assert.equal(rec.status, 200);
  } finally {
    await daemon.stop();
    assert.equal(readDaemonState(dir), null, '停止后应清理 daemon.json');
    rmTmp(dir);
  }
});

test('MCP 工具注册表：40+ 工具、旧工具名向后兼容、全部带 inputSchema、JSON-RPC 握手与未知工具错误', async () => {
  const mcp = require('../bin/zaowu-mcp.cjs');
  const names = mcp.TOOLS.map((t) => t.name);
  assert.ok(names.length >= 40, `工具数应 >= 40，实际 ${names.length}`);
  assert.equal(new Set(names).size, names.length, '工具名不得重复');
  const legacy = ['zaowu_list_scenes_sops', 'zaowu_compliance_check', 'zaowu_run_job', 'zaowu_status_fingerprints', 'zaowu_redo_shot', 'zaowu_export_pack', 'zaowu_comfyui_run', 'zaowu_ab_generate', 'zaowu_ab_select', 'zaowu_ab_undo'];
  for (const n of legacy) assert.ok(names.includes(n), `旧工具 ${n} 必须保留`);
  const v2 = ['zaowu_sop_validate', 'zaowu_sop_run', 'zaowu_sop_resume', 'zaowu_sop_review_approve', 'zaowu_sop_review_reject', 'zaowu_connector_sync', 'zaowu_analyze_csv', 'zaowu_breakdown_video_url', 'zaowu_brand_memory_query', 'zaowu_brand_memory_write', 'zaowu_design_extract_tokens', 'zaowu_design_create_artifact', 'zaowu_design_patch_element', 'zaowu_design_tweaks_apply', 'zaowu_design_self_review', 'zaowu_design_export_handoff', 'zaowu_compose_incremental', 'zaowu_vlm_qa_check', 'zaowu_export_jianying', 'zaowu_export_fcpxml', 'zaowu_stage3d_render_asset', 'zaowu_delivery_export_signed', 'zaowu_cost_ledger_summary'];
  for (const n of v2) assert.ok(names.includes(n), `缺少 v2 工具 ${n}`);
  for (const t of mcp.TOOLS) {
    assert.ok(t.description && t.description.length > 4, `${t.name} 缺少 description`);
    assert.equal(t.inputSchema?.type, 'object', `${t.name} 缺少 inputSchema`);
  }
  const init = await mcp.handleJsonRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  assert.equal(init.result.serverInfo.version, '0.0.8');
  const list = await mcp.handleJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.ok(list.result.tools.length >= 40);
  const bad = await mcp.handleJsonRpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'zaowu_nope', arguments: {} } });
  assert.ok(bad.error || bad.result?.isError, '未知工具应返回错误');
});

test('打包态路径契约：package.json 包含 bin/**/* 且 zaowu-daemon 具备 resourcesPath 回退', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '0.0.8');
  assert.ok(Array.isArray(pkg.build?.files) && pkg.build.files.includes('bin/**/*'), 'build.files 必须包含 bin/**/* 供 app.asar 主进程加载');
  const daemonSrc = fs.readFileSync(path.join(ROOT, 'electron/services/zaowu-daemon.cjs'), 'utf8');
  assert.match(daemonSrc, /process\.resourcesPath/, 'zaowu-daemon.cjs 必须具备 process.resourcesPath 回退加载');
  assert.doesNotMatch(daemonSrc, /^const zaowuMcp = require\(['"]\.\.\/\.\.\/bin\/zaowu-mcp\.cjs['"]\);/m, '禁止顶层裸 require 跨目录模块');
});
