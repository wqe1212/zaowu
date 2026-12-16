'use strict';
/**
 * 本地 ComfyUI 标准 API mock（仅用于离线测试/演示，不连接外部网络）：
 *   node scripts/mock-comfyui-server.cjs --port=8188 [--fail-shots=3] [--log=<jsonl>]
 * 实现 /system_stats、POST /prompt、GET /history/{id}、GET /view；按 SHOT-N 标记模拟服务中断/恢复。
 */
const http = require('http');
const fs = require('fs');

// 1x1 透明 PNG（mock 返回图像；附加 seed 注释字节使不同 seed 指纹不同）
const PNG_BASE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lp3J0AAAAABJRU5ErkJggg==', 'base64');

function createMockComfyServer({ host = '127.0.0.1', port = 0, failShots = [], logFile = '' } = {}) {
  const failSet = new Set((failShots || []).map(Number));
  const requests = [];
  const jobs = new Map();
  let seq = 0;
  const log = (entry) => {
    const row = { at: new Date().toISOString(), ...entry };
    requests.push(row);
    if (logFile) { try { fs.appendFileSync(logFile, JSON.stringify(row) + '\n', 'utf8'); } catch { /* ignore */ } }
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${host}`);
    const send = (status, body, type = 'application/json') => {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
      res.writeHead(status, { 'content-type': type, 'content-length': buf.length });
      res.end(buf);
    };
    if (req.method === 'GET' && url.pathname === '/system_stats') {
      log({ event: 'system_stats' });
      send(200, { system: { os: 'mock-windows', comfyui_version: 'mock-0.1' }, devices: [{ name: 'mock-cpu', type: 'cpu' }] });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/prompt') {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; if (raw.length > 4 * 1024 * 1024) req.destroy(); });
      req.on('end', () => {
        let body = null;
        try { body = JSON.parse(raw || '{}'); } catch { send(400, { error: 'bad json' }); return; }
        const prompt = body.prompt || {};
        const seed = Number((prompt['3'] && prompt['3'].inputs && prompt['3'].inputs.seed) || 0);
        const positive = String((prompt['6'] && prompt['6'].inputs && prompt['6'].inputs.text) || '');
        const m = /SHOT-(\d+)/.exec(positive);
        const shot = m ? Number(m[1]) : 0;
        if (failSet.has(shot)) {
          log({ event: 'fail', seed, shot, status: 503 });
          send(503, { error: 'mock comfyui temporarily unavailable (simulated outage)', shot });
          return;
        }
        seq += 1;
        const promptId = `mock-${String(seq).padStart(4, '0')}`;
        jobs.set(promptId, { promptId, seed, shot, filename: `mock-${promptId}.png` });
        log({ event: 'submit', promptId, seed, shot });
        send(200, { prompt_id: promptId, number: seq, node_errors: {} });
      });
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/history/')) {
      const id = decodeURIComponent(url.pathname.slice('/history/'.length));
      const job = jobs.get(id);
      if (!job) { send(200, {}); return; }
      send(200, { [id]: { outputs: { 9: { images: [{ filename: job.filename, subfolder: '', type: 'output' }] } }, status: { status_str: 'success', completed: true } } });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/view') {
      const filename = url.searchParams.get('filename') || '';
      const job = [...jobs.values()].find((j) => j.filename === filename);
      if (!job) { send(404, { error: 'image not found' }); return; }
      log({ event: 'view', promptId: job.promptId, filename });
      const buf = Buffer.concat([PNG_BASE, Buffer.from(`\nmock-comfyui seed=${job.seed} shot=${job.shot} filename=${filename}\n`, 'utf8')]);
      send(200, buf, 'image/png');
      return;
    }
    send(404, { error: 'not found' });
  });
  return {
    server, get requests() { return requests; },
    setFailShots(list) { failSet.clear(); for (const n of list || []) failSet.add(Number(n)); },
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          const addr = server.address();
          resolve({ url: `http://${host}:${addr.port}`, port: addr.port });
        });
      });
    },
    close() {
      return new Promise((resolve) => { try { server.close(() => resolve()); } catch { resolve(); } });
    },
  };
}

if (require.main === module) {
  const args = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)=(.*)$/.exec(a); return m ? [m[1], m[2]] : [a.replace(/^--/, ''), 'true']; }));
  const failShots = String(args['fail-shots'] || '').split(',').map((x) => Number(x.trim())).filter((n) => n >= 1);
  const mock = createMockComfyServer({ port: Number(args.port || 0), failShots, logFile: args.log || '' });
  mock.listen().then(({ url, port }) => {
    console.log('MOCK_COMFY_LISTENING ' + JSON.stringify({ url, port, failShots }));
    const stop = () => { mock.close().then(() => process.exit(0)); };
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
  }).catch((err) => { console.error('mock comfyui failed:', err); process.exit(1); });
}

module.exports = { createMockComfyServer, PNG_BASE };
