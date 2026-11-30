'use strict';
/**
 * 造物团队私有服务器独立启动入口（zaowu-server · Apache-2.0 开源）。
 * 与桌面客户端「局域网主机模式」共用 100% 同构协同引擎，支持 Docker / Node 长期运行。
 */
const path = require('path');
const fs = require('fs');

function resolveSyncEngine() {
  const localShared = path.resolve(__dirname, './shared/collab-sync-engine.cjs');
  if (fs.existsSync(localShared)) return require(localShared);
  return require('../shared/collab-sync-engine.cjs');
}

const { createCollabEngine } = resolveSyncEngine();

const PORT = Number(process.env.PORT || 19620);
const HOST = process.env.HOST || '0.0.0.0';
const ROOM_CODE = process.env.ZAOWU_ROOM_CODE || 'ZW-TEAM';
const ROOM_NAME = process.env.ZAOWU_ROOM_NAME || '造物企业协同服务器';
const DATA_DIR = path.resolve(process.env.ZAOWU_DATA_DIR || path.join(__dirname, 'data'));

(async () => {
  const engine = createCollabEngine({
    dataDir: DATA_DIR,
    roomCode: ROOM_CODE,
    roomName: ROOM_NAME,
  });
  const bound = await engine.listen(PORT, HOST);
  console.log(`[zaowu-server] 已启动监听 http://${bound.host}:${bound.port}`);
  console.log(`[zaowu-server] 房间名: ${ROOM_NAME} | 口令: ${ROOM_CODE || '(无口令)'} | 数据目录: ${DATA_DIR}`);

  const shutdown = async () => {
    console.log('\n[zaowu-server] 正在安全关闭...');
    await engine.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
})();
