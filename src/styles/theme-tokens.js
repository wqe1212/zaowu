/**
 * 前端 Token 读取与共享配置桥接层（属于 design token 定义层）。
 * 供 ReactFlow SVG / Three.js Canvas 等仅接受具体颜色字符串而非 var(...) 的场景动态解析样式值。
 */

export const DEFAULT_THEME_ACCENT = '#2C6E69';

export const ACCENT_PRESETS = [
  { name: '墨青（默认）', value: '#2C6E69' },
  { name: '经典蓝', value: '#007AFF' },
  { name: '星云紫', value: '#5E5CE6' },
  { name: '翡翠青', value: '#0D9488' },
  { name: '琥珀金', value: '#D97706' },
  { name: '珊瑚红', value: '#E11D48' },
];

export const STAGE3D_ITEM_COLORS = {
  human: { token: '--d3-human', hex: '#93C5FD' },
  desk: { token: '--d3-prop', hex: '#64748B' },
  round_table: { token: '--d3-round-table', hex: '#78716C' },
  chair: { token: '--d3-chair', hex: '#94A3B8' },
  sofa: { token: '--d3-sofa', hex: '#6B7280' },
  phone: { token: '--d3-phone', hex: '#38BDF8' },
  cup: { token: '--d3-cup', hex: '#F59E0B' },
  box: { token: '--d3-box', hex: '#FB7185' },
  lamp: { token: '--d3-lamp', hex: '#FDE047' },
  window: { token: '--d3-window', hex: '#475569' },
};

export const STAGE3D_THREE_COLORS = {
  headHex: 0xf8fafc,
  eyeHex: 0x2563eb,
  eyeEmissiveHex: 0x1d4ed8,
  phoneEmissiveHex: 0x0284c7,
  bulbHex: 0xfef08a,
  bulbEmissiveHex: 0xfacc15,
};

export function readCssToken(tokenName, fallback = '') {
  if (typeof window === 'undefined' || typeof document === 'undefined') return fallback;
  const val = getComputedStyle(document.documentElement).getPropertyValue(tokenName).trim();
  return val || fallback;
}

export function resolveStageItemColor(item) {
  if (!item) return STAGE3D_ITEM_COLORS.desk.hex;
  if (item.colorToken) {
    const fallback = STAGE3D_ITEM_COLORS[item.kind]?.hex || STAGE3D_ITEM_COLORS.desk.hex;
    return readCssToken(item.colorToken, fallback);
  }
  return item.color || STAGE3D_ITEM_COLORS[item.kind]?.hex || STAGE3D_ITEM_COLORS.desk.hex;
}
