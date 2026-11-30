'use strict';
/**
 * 局域网主机开房与零配置自动发现服务（M4.4）：
 * - 当客户端选择「局域网主机模式」开启协同房间时，在本地启动同构协同服务端；
 * - 周期性向同网段广播 UDP 心跳包，供其他同事电脑自动发现局域网房间，免手工输入 IP。
 */
const os = require('os');
const dgram = require('dgram');
const path = require('path');
const { createCollabEngine } = require('../../shared/collab-sync-engine.cjs');

const DISCOVERY_PORT = 19621;

function getLocalLanIps() {
  const ifaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(ifaces)) {
    for (const info of ifaces[name] || []) {
      if (info.family === 'IPv4' && !info.internal) {
        ips.push(info.address);
      }
    }
  }
  return ips.length > 0 ? ips : ['127.0.0.1'];
}

function createLanHostManager({ getUserDataDir }) {
  let activeEngine = null;
  let hostMeta = null;
  let beaconSocket = null;
  let beaconTimer = null;

  async function startHost({ port = 19620, roomCode = '', roomName = '造物局域网协作房', hostMemberName = '房主编导' } = {}) {
    if (activeEngine) {
      await stopHost();
    }
    const dataDir = path.join(getUserDataDir(), 'collab-host-data');
    activeEngine = createCollabEngine({ dataDir, roomCode: String(roomCode || '').trim(), roomName });
    const bound = await activeEngine.listen(port, '0.0.0.0');
    const resolvedRoomCode = activeEngine.getSnapshot().roomCode;
    const ips = getLocalLanIps();
    hostMeta = {
      running: true,
      port: bound.port,
      roomCode: resolvedRoomCode,
      roomName,
      hostMemberName,
      ips,
      primaryUrl: `http://${ips[0]}:${bound.port}`,
      localUrl: `http://127.0.0.1:${bound.port}`,
    };

    try {
      beaconSocket = dgram.createSocket('udp4');
      beaconSocket.bind(() => {
        try { beaconSocket.setBroadcast(true); } catch {}
      });
      const sendBeacon = () => {
        if (!beaconSocket || !hostMeta) return;
        const msg = Buffer.from(JSON.stringify({
          magic: 'ZAOWU_LAN_ROOM_V1',
          roomName: hostMeta.roomName,
          port: hostMeta.port,
          url: hostMeta.primaryUrl,
          ips: hostMeta.ips,
          hostMemberName: hostMeta.hostMemberName,
          onlineCount: activeEngine ? activeEngine.getSnapshot().members.length : 0,
        }));
        try { beaconSocket.send(msg, 0, msg.length, DISCOVERY_PORT, '255.255.255.255'); } catch {}
      };
      beaconTimer = setInterval(sendBeacon, 1800);
      setTimeout(sendBeacon, 150);
    } catch {
      // UDP 广播受限时仍保留 HTTP/WS 直连可用
    }

    return hostMeta;
  }

  async function stopHost() {
    if (beaconTimer) {
      clearInterval(beaconTimer);
      beaconTimer = null;
    }
    if (beaconSocket) {
      try { beaconSocket.close(); } catch {}
      beaconSocket = null;
    }
    if (activeEngine) {
      await activeEngine.close();
      activeEngine = null;
    }
    hostMeta = null;
    return { running: false };
  }

  function getHostStatus() {
    return hostMeta ? {
      ...hostMeta,
      onlineCount: activeEngine ? activeEngine.getSnapshot().members.length : 0,
    } : { running: false };
  }

  return { startHost, stopHost, getHostStatus };
}

function discoverLanRooms(timeoutMs = 1500) {
  return new Promise((resolve) => {
    const rooms = new Map();
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const done = () => {
      try { sock.close(); } catch {}
      resolve(Array.from(rooms.values()));
    };
    const timer = setTimeout(done, timeoutMs);
    sock.on('error', () => {
      clearTimeout(timer);
      done();
    });
    sock.on('message', (msg, rinfo) => {
      try {
        const parsed = JSON.parse(msg.toString('utf8'));
        if (parsed && parsed.magic === 'ZAOWU_LAN_ROOM_V1' && parsed.port) {
          const url = `http://${rinfo.address}:${parsed.port}`;
          rooms.set(url, {
            url,
            roomName: parsed.roomName || '局域网房间',
            hostMemberName: parsed.hostMemberName || '房主',
            onlineCount: parsed.onlineCount || 0,
            port: parsed.port,
          });
        }
      } catch {}
    });
    try {
      sock.bind(DISCOVERY_PORT);
    } catch {
      clearTimeout(timer);
      done();
    }
  });
}

module.exports = {
  DISCOVERY_PORT,
  getLocalLanIps,
  createLanHostManager,
  discoverLanRooms,
};
