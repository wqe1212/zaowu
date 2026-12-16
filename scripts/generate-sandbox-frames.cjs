'use strict';
/**
 * 生成离线沙盒的内置商业分镜视觉帧（1920x1080 PNG，12 张：旧版暖橙 v1 6 张 + 新版深蓝金 v2 6 张）。
 * 纯程序化极简商业构图，不联网、不依赖字体或第三方图像库；仅用于离线演示样板数据。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const W = 1920;
const H = 1080;
const OUT_DIR = path.resolve(__dirname, '../electron/assets/sandbox');

function crc32(buf) {
  const table = crc32.table || (crc32.table = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })());
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgb) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 1; // Sub filter，RGB bpp=3
    const left = [0, 0, 0];
    const rowStart = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const cur = rgb[rowStart + x];
      const c = x % 3;
      raw[y * (stride + 1) + 1 + x] = (cur - left[c]) & 0xff;
      left[c] = cur;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const clamp = (v, a = 0, b = 1) => (v < a ? a : (v > b ? b : v));
const mix = (a, b, t) => a + (b - a) * t;
const smoothstep = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
const aa = (d, w = 1.6) => clamp(0.5 - d / w);
function hex(h) {
  const s = h.replace('#', '');
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}
function blend(col, c, a) {
  if (a <= 0.001) return;
  const k = a > 1 ? 1 : a;
  col[0] = col[0] + (c[0] - col[0]) * k;
  col[1] = col[1] + (c[1] - col[1]) * k;
  col[2] = col[2] + (c[2] - col[2]) * k;
}
function sdCircle(x, y, cx, cy, r) { return Math.hypot(x - cx, y - cy) - r; }
function sdRoundBox(x, y, cx, cy, hw, hh, r) {
  const dx = Math.abs(x - cx) - hw + r;
  const dy = Math.abs(y - cy) - hh + r;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}
function sdSegment(x, y, ax, ay, bx, by) {
  const pax = x - ax, pay = y - ay, bax = bx - ax, bay = by - ay;
  const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay));
  return Math.hypot(pax - bax * h, pay - bay * h);
}
function sdDrop(x, y, cx, cy, s) {
  const c = sdCircle(x, y, cx, cy, s);
  const top = y - (cy - s * 2.1);
  const tri = Math.max(top * 0.9, -x + cx - top * 0.42, x - cx - top * 0.42);
  return Math.min(c, tri * 0.85);
}

const COLORS = {
  white: hex('#FFFFFF'),
  v1Card: hex('#FFF8EF'), v1Sun: hex('#FFE3BE'), v1Line: hex('#8A4A2B'),
  v2Gold: hex('#E3BC73'), v2GoldSoft: hex('#F2D9A4'), v2Deep: hex('#081226'),
  v2Bottle: hex('#0E2044'), v2Blue: hex('#4172B8'), v2Navy: hex('#040A16'),
};
const PALETTES = {
  v1: { bgTop: hex('#F8EADB'), bgBottom: hex('#E8B383'), deep: hex('#8A4A2B'), mid: hex('#D9824C'), accent: hex('#C96A36'), glow: hex('#FFE8C9'), ink: hex('#5A3622'), dark: false },
  v2: { bgTop: hex('#081226'), bgBottom: hex('#173463'), deep: hex('#050B18'), mid: hex('#2A5CA8'), accent: hex('#E3BC73'), glow: hex('#9FBFFF'), ink: hex('#F4ECDD'), dark: true },
};

function renderFrame(shotIdx, variant) {
  const P = PALETTES[variant];
  const C = COLORS;
  const rgb = Buffer.alloc(W * H * 3);
  const cx = W / 2;
  const isDark = P.dark;
  const gold = P.accent;
  const ink = P.ink;

  for (let y = 0; y < H; y += 1) {
    const ny = y / H;
    for (let x = 0; x < W; x += 1) {
      const nx = x / W;
      const dx = (x - cx) / H;
      const dy = (y - H / 2) / H;
      const col = [
        mix(P.bgTop[0], P.bgBottom[0], clamp(ny * 0.95 + nx * 0.05)),
        mix(P.bgTop[1], P.bgBottom[1], clamp(ny * 0.95 + nx * 0.05)),
        mix(P.bgTop[2], P.bgBottom[2], clamp(ny * 0.95 + nx * 0.05)),
      ];

      // 对角光束 + 主光晕 + 小光斑
      const beam = Math.exp(-(((nx * 0.9 + ny * 0.55) - 0.78) ** 2) / 0.018);
      blend(col, P.glow, beam * (isDark ? 0.10 : 0.16));
      const gx = shotIdx === 2 ? 0.5 : (shotIdx % 2 === 0 ? 0.70 : 0.30);
      const glow = Math.exp(-((nx - gx) ** 2 * 5.2 + (ny - 0.34) ** 2 * 7.5) * (isDark ? 1.6 : 1.25));
      blend(col, P.glow, glow * (isDark ? 0.24 : 0.34));
      if (shotIdx === 0 || shotIdx === 5) {
        for (let b = 0; b < 4; b += 1) {
          const bx = 0.16 + b * 0.22 + (b % 2) * 0.04;
          const by = 0.22 + ((b * 37) % 10) * 0.035;
          const br = Math.exp(-(((nx - bx) ** 2 + (ny - by) ** 2) * 300));
          blend(col, P.glow, br * (isDark ? 0.20 : 0.18));
        }
      }

      // 统一四角细线框，增加版式秩序
      const frameD = Math.min(
        Math.abs(sdSegment(x, y, 84, 84, W - 84, 84)),
        Math.abs(sdSegment(x, y, 84, H - 84, W - 84, H - 84)),
        Math.abs(sdSegment(x, y, 84, 84, 84, H - 84)),
        Math.abs(sdSegment(x, y, W - 84, 84, W - 84, H - 84)),
      ) - 1.2;
      blend(col, gold, aa(frameD, 2.2) * (isDark ? 0.28 : 0.34));

      if (shotIdx === 0) {
        // 01 开场：地平线 + 旭日 + 同心圆
        if (ny > 0.68) blend(col, P.deep, smoothstep(0.68, 1.06, ny) * (isDark ? 0.72 : 0.58));
        blend(col, isDark ? hex('#F0D39A') : hex('#FFE5C4'), aa(sdCircle(x, y, cx, H * 0.62, 232)) * 0.95);
        blend(col, ink, aa(Math.abs(sdCircle(x, y, cx, H * 0.62, 306)) - 2.4, 2.4) * 0.85);
        blend(col, ink, aa(Math.abs(sdCircle(x, y, cx, H * 0.62, 392)) - 1.2, 2.0) * 0.42);
        for (let k = 0; k < 3; k += 1) {
          const d = Math.abs(sdSegment(x, y, 170 + k * 18, 150 + k * 32, 600 - k * 40, 150 + k * 32)) - (k === 0 ? 2.4 : 1.4);
          blend(col, k === 0 ? gold : ink, aa(d, 2.2) * (k === 0 ? 0.85 : 0.4));
        }
        const sub = Math.abs(sdSegment(x, y, 860, 820, 1060, 820)) - 1.8;
        blend(col, ink, aa(sub, 2.2) * 0.55);
      } else if (shotIdx === 1) {
        // 02 痛点：波纹与同心涟漪
        const wave = Math.sin((nx * 5.4 + ny * 2.2) * Math.PI) * 26;
        const gridH = Math.abs(((y + wave) % 96) - 48) - 1.2;
        blend(col, P.mid, aa(gridH, 2.2) * 0.34 * smoothstep(0.06, 0.9, nx));
        const ripples = [[0.68, 0.46, 180], [0.68, 0.46, 270], [0.68, 0.46, 360]];
        ripples.forEach(([px, py, r], i) => {
          const d = Math.abs(sdCircle(x, y, W * px, H * py, r)) - (2.2 - i * 0.4);
          blend(col, i === 0 ? gold : ink, aa(d, 2.4) * (0.75 - i * 0.18));
        });
        blend(col, isDark ? hex('#2F5FA8') : hex('#E29A62'), aa(sdCircle(x, y, W * 0.68, H * 0.46, 132)) * 0.92);
        blend(col, isDark ? hex('#E9C987') : hex('#FFF2E2'), aa(sdCircle(x, y, W * 0.68, H * 0.46, 64)) * 0.95);
        // 左侧三条节奏线
        for (let k = 0; k < 3; k += 1) {
          const d = Math.abs(sdSegment(x, y, 170, 430 + k * 46, 170 + (k === 1 ? 420 : 300), 430 + k * 46)) - 2;
          blend(col, k === 0 ? gold : ink, aa(d, 2.2) * (k === 0 ? 0.8 : 0.36));
        }
      } else if (shotIdx === 2) {
        // 03 产品：深蓝瓶身 + 金色瓶盖 + 高光 + 标签 + 底座投影
        const baseY = H * 0.80;
        const shadow = Math.exp(-(((x - cx) / 340) ** 2 + ((y - baseY - 22) / 34) ** 2));
        blend(col, P.deep, shadow * (isDark ? 0.6 : 0.3));
        const bottle = sdRoundBox(x, y, cx, H * 0.51, 138, 252, 48);
        blend(col, isDark ? C.v2Bottle : C.v1Card, aa(bottle) * 0.97);
        const label = sdRoundBox(x, y, cx, H * 0.55, 104, 108, 16);
        blend(col, isDark ? hex('#132B57') : hex('#FBEEDF'), aa(label) * 0.95);
        blend(col, gold, aa(Math.abs(label) - 1.5, 2.2) * 0.8);
        for (let k = 0; k < 3; k += 1) {
          const d = Math.abs(sdSegment(x, y, cx - 62, H * 0.55 - 26 + k * 26, cx + 62, H * 0.55 - 26 + k * 26)) - 1.8;
          blend(col, k === 0 ? gold : (isDark ? C.v2GoldSoft : ink), aa(d, 2.2) * (k === 0 ? 0.85 : 0.42));
        }
        const cap = sdRoundBox(x, y, cx, H * 0.51 - 254, 84, 62, 20);
        blend(col, gold, aa(cap) * 0.97);
        const capLine = Math.abs(sdSegment(x, y, cx - 56, H * 0.51 - 276, cx + 56, H * 0.51 - 276)) - 1.4;
        blend(col, isDark ? C.v2Deep : hex('#8A4A2B'), aa(capLine, 2.2) * 0.5);
        // 斜向高光扫过瓶身
        const band = Math.exp(-(((nx - 0.48) - (ny - 0.52) * 0.62) ** 2) / 0.0016);
        const inside = aa(bottle) * (1 - aa(label) * 0.0);
        blend(col, C.white, band * inside * (isDark ? 0.26 : 0.4));
        // 两侧竖向细线 + 短标尺
        for (const sx of [-1, 1]) {
          const d = Math.abs(sdSegment(x, y, cx + sx * 372, H * 0.20, cx + sx * 372, H * 0.84)) - 1;
          blend(col, gold, aa(d, 2.2) * 0.42);
        }
        for (let k = 0; k < 5; k += 1) {
          const yy = H * 0.62 + k * 26;
          const d = Math.abs(sdSegment(x, y, cx - 470, yy, cx - 470 + (k === 2 ? 46 : 24), yy)) - 1.2;
          blend(col, gold, aa(d, 2) * 0.5);
        }
      } else if (shotIdx === 3) {
        // 04 工艺：滴管 + 液滴 + 同心圆秩序
        const tube = sdRoundBox(x, y, cx - 300, H * 0.20, 30, 190, 18);
        blend(col, gold, aa(tube) * 0.94);
        const tip = sdRoundBox(x, y, cx - 300, H * 0.48, 15, 44, 10);
        blend(col, ink, aa(tip) * 0.9);
        blend(col, gold, aa(sdDrop(x, y, cx - 300, H * 0.60, 38)) * 0.96);
        for (let k = 1; k <= 3; k += 1) {
          const ring = Math.abs(sdCircle(x, y, W * 0.64, H * 0.53, 74 + k * 96)) - (1.2 + k * 0.28);
          blend(col, k === 1 ? gold : ink, aa(ring, 2.4) * (0.62 - k * 0.12));
        }
        blend(col, gold, aa(sdDrop(x, y, W * 0.64, H * 0.53, 58)) * 0.95);
        blend(col, isDark ? C.v2Blue : hex('#E9A15C'), aa(sdCircle(x, y, W * 0.64, H * 0.53, 26)) * 0.9);
        blend(col, gold, aa(sdDrop(x, y, W * 0.64 + 214, H * 0.35, 21)) * 0.9);
        blend(col, gold, aa(sdDrop(x, y, W * 0.64 - 236, H * 0.40, 13)) * 0.75);
        for (let k = 0; k < 3; k += 1) {
          const d = Math.abs(sdSegment(x, y, 180, 770 + k * 38, 180 + 520 - k * 120, 770 + k * 38)) - 2;
          blend(col, k === 0 ? gold : ink, aa(d, 2.2) * (k === 0 ? 0.75 : 0.32));
        }
      } else if (shotIdx === 4) {
        // 05 场景：晨光窗景 + 城市剪影
        const wx0 = W * 0.56;
        const wy0 = H * 0.15;
        const win = sdRoundBox(x, y, wx0 + 300, wy0 + 250, 300, 250, 14);
        if (win < 0) {
          const sun = Math.exp(-(((nx - 0.795) ** 2) * 20 + ((ny - 0.34) ** 2) * 20));
          blend(col, isDark ? C.v2Blue : hex('#FFD7A0'), 0.58 + sun * 0.32);
          blend(col, C.v1Sun, sun * 0.5);
        }
        blend(col, isDark ? gold : ink, aa(Math.abs(win) - 3, 2.8) * 0.9);
        for (const off of [-100, 100]) {
          const d = Math.abs(sdSegment(x, y, wx0 + 300 + off, wy0, wx0 + 300 + off, wy0 + 500)) - 2;
          blend(col, isDark ? gold : ink, aa(d, 2.4) * 0.8);
        }
        blend(col, isDark ? gold : ink, aa(Math.abs(sdSegment(x, y, wx0, wy0 + 260, wx0 + 600, wy0 + 260)) - 2, 2.4) * 0.8);
        const bld = (bx, bw, bh) => (x > bx && x < bx + bw && y > H - bh ? 1 : 0);
        const sil = Math.max(bld(0, 150, 250), bld(170, 110, 360), bld(300, 170, 210), bld(1420, 130, 300), bld(1570, 180, 230), bld(1770, 150, 330));
        if (sil) blend(col, P.deep, isDark ? 0.84 : 0.66);
        for (let k = 0; k < 3; k += 1) {
          const d = Math.abs(sdSegment(x, y, 170, 420 + k * 44, 170 + (k === 2 ? 320 : 500), 420 + k * 44)) - 2;
          blend(col, k === 0 ? gold : ink, aa(d, 2.4) * (k === 0 ? 0.85 : 0.4));
        }
      } else {
        // 06 收尾：品牌徽记 + 落版线
        blend(col, gold, aa(Math.abs(sdCircle(x, y, cx, H * 0.44, 120)) - 2.6, 2.8) * 0.92);
        blend(col, ink, aa(Math.abs(sdCircle(x, y, cx, H * 0.44, 176)) - 1.2, 2.2) * 0.45);
        blend(col, gold, aa(Math.abs(x - cx) + Math.abs(y - H * 0.44) - 62) * 0.95);
        blend(col, isDark ? P.bgTop : C.v1Card, aa(Math.abs(x - cx) + Math.abs(y - H * 0.44) - 27) * 0.95);
        blend(col, gold, aa(Math.abs(sdCircle(x, y, cx, H * 0.44, 6)) - 1.0, 2) * 0.9);
        blend(col, gold, aa(Math.abs(sdSegment(x, y, cx - 230, H * 0.71, cx + 230, H * 0.71)) - 2.2, 2.4) * 0.82);
        blend(col, ink, aa(Math.abs(sdSegment(x, y, cx - 120, H * 0.755, cx + 120, H * 0.755)) - 1.4, 2.2) * 0.42);
        blend(col, ink, aa(Math.abs(sdSegment(x, y, cx - 70, H * 0.79, cx + 70, H * 0.79)) - 1.2, 2.2) * 0.26);
      }

      const vig = 1 - 0.24 * smoothstep(0.55, 1.28, Math.hypot(dx * 0.82, dy));
      const o = (y * W + x) * 3;
      rgb[o] = clamp(col[0] * vig, 0, 255) | 0;
      rgb[o + 1] = clamp(col[1] * vig, 0, 255) | 0;
      rgb[o + 2] = clamp(col[2] * vig, 0, 255) | 0;
    }
  }
  return encodePng(W, H, rgb);
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const t0 = Date.now();
  for (const variant of ['v1', 'v2']) {
    for (let i = 0; i < 6; i += 1) {
      const name = `frame-${variant}-${String(i + 1).padStart(2, '0')}.png`;
      const buf = renderFrame(i, variant);
      fs.writeFileSync(path.join(OUT_DIR, name), buf);
      console.log(name, buf.length, 'bytes');
    }
  }
  console.log('done in', Date.now() - t0, 'ms');
}

if (require.main === module) main();
module.exports = { renderFrame, encodePng, W, H };
