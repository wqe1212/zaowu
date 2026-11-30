'use strict';
/**
 * 轻量级本地开发启动器：先启动 Vite 渲染服务，待端口就绪后拉起 Electron 窗口。
 * 不依赖 cross-env / concurrently / wait-on，跨 Windows 与 Linux 直接可用。
 */
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DEV_URL = 'http://127.0.0.1:5173';
const isWin = process.platform === 'win32';

function waitServer(url, timeoutMs = 20000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const req = http.get(url, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() - start > timeoutMs) {
          reject(new Error(`等待渲染开发服务超时：${url}`));
          return;
        }
        setTimeout(tick, 250);
      });
    };
    tick();
  });
}

(async () => {
  const viteBin = path.join(ROOT, 'node_modules', '.bin', isWin ? 'vite.cmd' : 'vite');
  const viteProc = spawn(viteBin, ['--host', '127.0.0.1', '--port', '5173'], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: isWin,
  });

  const cleanup = () => {
    try { viteProc.kill(); } catch {}
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  await waitServer(DEV_URL);

  const electronBin = require('electron');
  const elecProc = spawn(electronBin, ['.'], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, VITE_DEV_SERVER_URL: DEV_URL },
  });

  elecProc.on('exit', (code) => {
    cleanup();
    process.exit(code ?? 0);
  });
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
