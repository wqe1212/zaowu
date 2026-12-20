'use strict';
/**
 * 造物团队私有服务器独立启动入口（zaowu-server · Apache-2.0 开源）。
 * 与桌面客户端「局域网主机模式」共用 100% 同构协同引擎，支持 Docker / Node 长期运行。
 * 安全加固：强制 >= 12 位强口令、支持 TLS 证书开关、OIDC/飞书/钉钉/企微 SSO 配置适配器与结构化审计日志。
 */
const path = require('path');
const fs = require('fs');
const { createSsoAdapter } = require('./auth-sso');

function resolveSyncEngine() {
  const localShared = path.resolve(__dirname, './shared/collab-sync-engine.cjs');
  if (fs.existsSync(localShared)) return require(localShared);
  return require('../shared/collab-sync-engine.cjs');
}

const { createCollabEngine } = resolveSyncEngine();

const PORT = Number(process.env.PORT || 19620);
const HOST = process.env.HOST || '127.0.0.1';
const ROOM_CODE = String(process.env.ZAOWU_ROOM_CODE || '').trim();
const ADMIN_TOKEN = String(process.env.ZAOWU_ADMIN_TOKEN || '').trim();
const ROOM_NAME = process.env.ZAOWU_ROOM_NAME || '造物企业协同服务器';
const DATA_DIR = path.resolve(process.env.ZAOWU_DATA_DIR || path.join(__dirname, 'data'));
const AUDIT_LOG_PATH = process.env.ZAOWU_AUDIT_LOG_PATH || path.join(DATA_DIR, 'audit.log');
const TLS_ENABLED = process.env.TLS_ENABLED === '1' || process.env.TLS_ENABLED === 'true';
const TLS_CERT_PATH = String(process.env.TLS_CERT_PATH || '').trim();
const TLS_KEY_PATH = String(process.env.TLS_KEY_PATH || '').trim();

if (!ROOM_CODE) {
  console.error('[zaowu-server] 拒绝启动：请设置 ZAOWU_ROOM_CODE 强口令（至少 12 位）后再运行。');
  process.exit(1);
}
if (ROOM_CODE.length < 12) {
  console.error('[zaowu-server] 拒绝启动：ZAOWU_ROOM_CODE 至少需要 12 位字符，请使用随机强口令。');
  process.exit(1);
}

(async () => {
  const ssoAdapter = createSsoAdapter(process.env);
  const engine = createCollabEngine({
    dataDir: DATA_DIR,
    roomCode: ROOM_CODE,
    roomName: ROOM_NAME,
    adminToken: ADMIN_TOKEN,
    auditLogPath: AUDIT_LOG_PATH,
    ssoAdapter,
    tls: TLS_ENABLED ? { enabled: true, certPath: TLS_CERT_PATH, keyPath: TLS_KEY_PATH } : null,
  });
  const bound = await engine.listen(PORT, HOST);
  const proto = engine.isTlsEnabled ? 'https' : 'http';
  console.log(`[zaowu-server] 已启动监听 ${proto}://${bound.host}:${bound.port}`);
  console.log(`[zaowu-server] 房间名: ${ROOM_NAME} | 口令: 已设置（不回显） | SSO: ${ssoAdapter.listPublicProviders().map((p) => p.id).join(',') || '未启用'} | 审计日志: ${engine.getAuditLogPath()}`);

  const shutdown = async () => {
    console.log('\n[zaowu-server] 正在安全关闭...');
    await engine.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
})();
