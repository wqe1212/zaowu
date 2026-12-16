'use strict';
/**
 * 本地 ComfyUI 标准 API mock（仅用于离线测试/演示，不连接外部网络）：
 *   node scripts/mock-comfyui-server.cjs --port=8188 [--fail-shots=3] [--log=<jsonl>]
 * 实现 /system_stats、POST /prompt、GET /history/{id}、GET /view；按 SHOT-N 标记模拟服务中断/恢复。
 * /view 返回真实 640×360 PNG（按 seed 奇偶/取模切换配色与几何图案，便于 A/B 两版肉眼与像素级对比）。
 */
const http = require('http');
const fs = require('fs');
const zlib = require('zlib');

// 1x1 透明 PNG（保留导出以兼容旧脚本；/view 实际返回下方 makeMockShotPng 的真实图案）
const PNG_BASE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lp3J0AAAAABJRU5ErkJggg==', 'base64');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}
function encodePngRgb(width, height, rgb) {
  const sig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })), pngChunk('IEND', Buffer.alloc(0))]);
}

const THEMES = [
  { name: 'midnight-gold', bg: [[9, 22, 48], [22, 58, 112]], a: [241, 208, 141], b: [125, 180, 240], c: [255, 246, 228], pattern: 'rings' },
  { name: 'sunset-coral', bg: [[58, 14, 30], [150, 52, 40]], a: [255, 196, 96], b: [86, 220, 186], c: [255, 244, 230], pattern: 'checker' },
  { name: 'forest-mint', bg: [[8, 46, 40], [22, 104, 82]], a: [252, 232, 170], b: [255, 142, 96], c: [244, 250, 240], pattern: 'diamonds' },
  { name: 'violet-lemon', bg: [[26, 16, 62], [76, 46, 152]], a: [246, 236, 110], b: [112, 226, 255], c: [250, 244, 255], pattern: 'stripes' },
];
function clamp8(v) { return v < 0 ? 0 : v > 255 ? 255 : Math.round(v); }
function mix(a, b, t) { return [clamp8(a[0] + (b[0] - a[0]) * t), clamp8(a[1] + (b[1] - a[1]) * t), clamp8(a[2] + (b[2] - a[2]) * t)]; }

/**
 * 生成可辨的 mock 镜头素材 PNG（640×360 RGB）：
 * 同一 shot 下不同 seed 走不同主题与几何图案，v1/v2 两版在配色与构图上都明显不同；
 * 同一 seed 输出完全确定（可指纹复现）。
 */
function makeMockShotPng({ shot = 1, seed = 1, width = 640, height = 360 } = {}) {
  const w = Number(width) || 640; const h = Number(height) || 360;
  const shotNo = Number(shot) || 1; const seedNo = Number(seed) || 0;
  const theme = THEMES[Math.abs(seedNo) % THEMES.length];
  const alt = seedNo % 2 === 0 ? 1 : 0;
  const rgb = Buffer.alloc(w * h * 3);
  const cx = w * (alt ? 0.36 : 0.64); const cy = h * (0.46 + 0.08 * ((shotNo % 3) - 1));
  const R = Math.min(w, h) * 0.34;
  const slant = 0.9 + (shotNo % 4) * 0.35;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const gx = x / (w - 1); const gy = y / (h - 1);
      let col = mix(theme.bg[0], theme.bg[1], Math.min(1, Math.max(0, gx * 0.55 + gy * 0.55)));
      // 斜向宽条带（所有主题共有，方向随 seed 奇偶翻转）
      const band = ((alt ? x : w - x) * 0.64 + y * 0.76 + seedNo * 13 + shotNo * 29) % 168;
      if (band < 46) col = mix(col, theme.b, 0.34);
      const dx = x - cx; const dy = y - cy; const dist = Math.sqrt(dx * dx + dy * dy);
      if (theme.pattern === 'rings') {
        if (dist < R && ((Math.floor(dist / (R / 5)) % 2) === 0)) col = theme.a;
        else if (dist < R * 1.42 && dist > R * 1.28) col = theme.c;
        if (Math.abs(dist - R * 0.62) < 3) col = theme.bg[0];
      } else if (theme.pattern === 'checker') {
        const c = 42; const inside = Math.abs(dx) < R * 1.22 && Math.abs(dy) < R * 1.22;
        if (inside && (((Math.floor((x + seedNo) / c) + Math.floor((y + shotNo) / c)) % 2) === 0)) col = theme.a;
        else if (inside) col = mix(col, theme.bg[1], 0.72);
        if (inside && Math.abs(Math.abs(dx) - R * 1.22) < 2) col = theme.c;
      } else if (theme.pattern === 'diamonds') {
        const d = Math.abs(dx) / (R * 1.3) + Math.abs(dy) / (R * 1.05);
        if (d < 1) col = (Math.floor(d * 5) % 2 === 0) ? theme.a : theme.b;
        else if (d < 1.16) col = theme.c;
      } else {
        const sw = Math.abs(((x * slant + y * 0.42 + seedNo * 9) % 54) - 27);
        if (Math.hypot(dx, dy) < R * 1.12 && sw < 11) col = theme.a;
        if (Math.hypot(dx, dy) < R * 0.34) col = theme.c;
        if (Math.hypot(dx, dy) > R * 1.12 && Math.hypot(dx, dy) < R * 1.2) col = theme.b;
      }
      // 右下角「SHOT-N」色块条（便于肉眼确认镜号）
      const pillX0 = w - 170; const pillY0 = h - 64;
      if (x >= pillX0 && x < w - 22 && y >= pillY0 && y < h - 24) {
        const cell = Math.floor((x - pillX0 - 10) / 12);
        const on = ((cell + shotNo) % 3) !== 0 && ((y - pillY0) % 20) > 4 && ((y - pillY0) % 20) < 16;
        col = mix(theme.bg[0], theme.c, on ? 0.94 : 0.18);
      }
      // 左上角版本标记条：偶数 seed 三条横杠，奇数两条（肉眼一眼区分 v1/v2）
      if (x >= 22 && x < 132 && y >= 22 && y < 66) {
        const row = Math.floor((y - 22) / 15); const lines = alt ? 2 : 3;
        if (row < lines && ((y - 22) % 15) < 9) col = alt ? theme.b : theme.a;
      }
      const i = (y * w + x) * 3;
      rgb[i] = col[0]; rgb[i + 1] = col[1]; rgb[i + 2] = col[2];
    }
  }
  const png = encodePngRgb(w, h, rgb);
  // 追加 tEXt 注释块记录 mock 元数据（放在 IEND 前，便于追溯且不影响解码）
  const text = Buffer.from(`Comment\0zaowu-mock-comfyui shot=${shotNo} seed=${seedNo} theme=${theme.name}`, 'latin1');
  const iendStart = png.length - 12;
  return Buffer.concat([png.subarray(0, iendStart), pngChunk('tEXt', text), png.subarray(iendStart)]);
}

function createMockComfyServer({ host = '127.0.0.1', port = 0, failShots = [], logFile = '', pngWidth = 640, pngHeight = 360 } = {}) {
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
      send(200, { system: { os: 'mock-windows', comfyui_version: 'mock-0.2' }, devices: [{ name: 'mock-cpu', type: 'cpu' }] });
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
      log({ event: 'view', promptId: job.promptId, filename, shot: job.shot, seed: job.seed });
      const buf = makeMockShotPng({ shot: job.shot, seed: job.seed, width: pngWidth, height: pngHeight });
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

module.exports = { createMockComfyServer, makeMockShotPng, encodePngRgb, PNG_BASE };
