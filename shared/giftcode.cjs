'use strict';
/**
 * 公益共创码（君子协定式小门槛，不是安全机制，算法随源码公开）。
 * 格式：ZW26-XXXX-XXXX-CCCC
 *   - 字符集去掉易混的 0 1 I O，共 32 个字符
 *   - CCCC = SHA-256("zaowu-gift-v1:" + "ZW26" + 主体8位) 前 20 bit 的 4 位编码
 * 必须与官网 https://psa-archive.pages.dev/zaowu.js 保持一致，test/giftcode.test.cjs 用固定向量守住。
 */
const crypto = require('crypto');

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const PREFIX = 'ZW26';
const SALT = 'zaowu-gift-v1:';

function checksum(body) {
  const b = crypto.createHash('sha256').update(SALT + PREFIX + body).digest();
  const n = (b[0] << 12) | (b[1] << 4) | (b[2] >> 4);
  let out = '';
  for (let i = 3; i >= 0; i--) out += ALPHABET[(n >> (i * 5)) & 31];
  return out;
}

/** 规范化：转大写、去掉空格和分隔符，再按 4-4-4-4 重新分组。 */
function normalize(input) {
  const raw = String(input || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (raw.length !== 16) return '';
  return raw.slice(0, 4) + '-' + raw.slice(4, 8) + '-' + raw.slice(8, 12) + '-' + raw.slice(12);
}

/** 返回 { ok, code, reason }，reason 为中文说明。 */
function verify(input) {
  const code = normalize(input);
  if (!code) return { ok: false, code: '', reason: '共创码应为 16 位字符，例如 ZW26-ABCD-EFGH-JKLM' };
  const parts = code.split('-');
  if (parts[0] !== PREFIX) return { ok: false, code, reason: '共创码应以 ZW26 开头' };
  const body = parts[1] + parts[2];
  if (![...body, ...parts[3]].every((ch) => ALPHABET.includes(ch))) {
    return { ok: false, code, reason: '共创码里有无效字符（不会出现 0、1、I、O）' };
  }
  if (checksum(body) !== parts[3]) return { ok: false, code, reason: '校验位不匹配，请检查是否抄错' };
  return { ok: true, code, reason: '' };
}

/** 生成一个共创码（主要给测试与开发者自用）。 */
function generate(randomBytes = crypto.randomBytes) {
  const bytes = randomBytes(8);
  let body = '';
  for (let i = 0; i < 8; i++) body += ALPHABET[bytes[i] & 31];
  return PREFIX + '-' + body.slice(0, 4) + '-' + body.slice(4) + '-' + checksum(body);
}

module.exports = { ALPHABET, PREFIX, SALT, checksum, normalize, verify, generate };
