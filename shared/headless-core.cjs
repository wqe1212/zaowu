'use strict';
/**
 * ZW-P1-PRO-HEADLESS-COMFY · CLI 无头批量矩阵的纯逻辑层（无 Electron 依赖）：
 * - 标准 CSV（逐行解析，未闭合引号等坏行可隔离）；
 * - 行输入规范化 + 行级/镜头级确定性内容指纹（sha256）；
 * - 坏行校验与错误码；文件哈希与 JSON 读写。
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  ONBOARDING_SCENES, DYNAMIC_SCENE_IDS, getOnboardingScene, normalizeSceneInputs, resolveOnboardingShots,
} = require('./onboarding-scenes.cjs');

const TEMPLATE_VERSION = 'headless-v1';
const ROW_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}
function fileSha256(file) {
  return sha256(fs.readFileSync(file));
}
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}
function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

/** 解析 CSV 的单个逻辑行（支持英文逗号分隔、双引号包裹与 "" 转义；不支持字段内换行）。 */
function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuote = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuote) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i += 1; } else { inQuote = false; }
      } else cur += ch;
    } else if (ch === '"' && cur === '') {
      inQuote = true;
    } else if (ch === ',') {
      out.push(cur); cur = '';
    } else {
      cur += ch;
    }
  }
  if (inQuote) return { ok: false, error: 'CSV 引号未闭合（unterminated quote）' };
  out.push(cur);
  return { ok: true, fields: out.map((x) => x.trim()) };
}

function parseCsv(text) {
  const rawLines = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  let headers = null;
  const rows = [];
  rawLines.forEach((raw, idx) => {
    const lineNo = idx + 1;
    if (!raw.trim()) return;
    if (!headers) {
      const h = parseCsvLine(raw);
      if (!h.ok) throw new Error(`CSV 表头解析失败：${h.error}`);
      headers = h.fields.map((x) => x.trim());
      if (!headers.includes('scene')) throw new Error('CSV 缺少必需列 scene');
      return;
    }
    const parsed = parseCsvLine(raw);
    const row = { __line: lineNo, __raw: raw };
    if (!parsed.ok) {
      row.__parseError = parsed.error;
      rows.push(row);
      return;
    }
    headers.forEach((h, i) => { row[h] = parsed.fields[i] !== undefined ? parsed.fields[i] : ''; });
    if (parsed.fields.slice(headers.length).some((x) => x !== '')) row.__extraFields = parsed.fields.slice(headers.length);
    rows.push(row);
  });
  if (!headers) throw new Error('CSV 为空或缺少表头');
  return { headers, rows };
}

/** 校验并规范化 CSV 行；返回 { ok, rowId, errors, normalized, inputs }。坏行只影响本行。 */
function validateAndNormalizeRow(rawRow, rowIndex = 0) {
  const rowId = String(rawRow.id || '').trim() || `row-${rawRow.__line || rowIndex + 1}`;
  const errors = [];
  if (!ROW_ID_RE.test(rowId)) errors.push(`id 非法（仅允许字母数字 . _ -，≤48 字符）：${rowId}`);
  if (rawRow.__parseError) errors.push(rawRow.__parseError);
  if (rawRow.__extraFields && rawRow.__extraFields.length) errors.push('列数多于表头，疑似未加引号的英文逗号');
  const sceneRaw = String(rawRow.scene || '').trim();
  const scene = ONBOARDING_SCENES.find((s) => s.id === sceneRaw);
  if (!sceneRaw) errors.push('缺少 scene');
  else if (!scene) errors.push(`未知场景 scene=${sceneRaw}（允许：${ONBOARDING_SCENES.map((s) => s.id).join(', ')}）`);
  if (!scene) return { ok: false, rowId, errors, sceneId: sceneRaw, raw: rawRow };

  const tooLong = (v, max, label) => { if (String(v || '').length > max) errors.push(`${label} 超过 ${max} 字（实际 ${String(v || '').length}）`); };
  tooLong(rawRow.brand, 24, 'brand');
  tooLong(rawRow.title, 28, 'title');
  tooLong(rawRow.spec, 20, 'spec');
  tooLong(rawRow.roleA, 12, 'roleA');
  tooLong(rawRow.roleB, 12, 'roleB');
  tooLong(rawRow.sourceText, 2000, 'sourceText');
  const csvLines = [];
  let anyLine = false;
  for (let i = 1; i <= 6; i += 1) {
    const v = String(rawRow[`line${i}`] || '');
    tooLong(v, 80, `line${i}`);
    if (v.trim()) anyLine = true;
    csvLines.push(v);
  }
  let speakers = null;
  if (scene.id === 'drama') {
    const csvSp = [];
    let anySp = false;
    for (let i = 1; i <= 6; i += 1) {
      const v = String(rawRow[`speaker${i}`] || '').trim();
      if (v) {
        anySp = true;
        if (v !== 'a' && v !== 'b') errors.push(`speaker${i} 只能是 a 或 b（实际：${v}）`);
      }
      csvSp.push(v || (scene.speakers ? scene.speakers[i - 1] : 'a'));
    }
    if (anySp) speakers = csvSp;
  }
  if (errors.length) return { ok: false, rowId, errors, sceneId: scene.id, raw: rawRow };

  const brand = String(rawRow.brand || '').trim() || scene.brandDefault;
  const title = String(rawRow.title || '').trim() || scene.titleDefault;
  const spec = scene.specDefault ? (String(rawRow.spec || '').trim() || scene.specDefault) : '';
  const roles = scene.roles ? {
    a: String(rawRow.roleA || '').trim() || scene.roles[0].nameDefault,
    b: String(rawRow.roleB || '').trim() || scene.roles[1].nameDefault,
  } : null;
  const sourceText = scene.id === 'knowledge' ? String(rawRow.sourceText || '').trim() : '';
  const linesInput = anyLine ? csvLines : [];
  const rawInputs = {
    brand, title, spec: spec || '',
    roles: roles || undefined,
    speakers: speakers || undefined,
    sourceText: sourceText || undefined,
    lines: linesInput,
  };
  const clean = normalizeSceneInputs(scene.id, rawInputs);
  const inputs = {
    brand: clean.brand, title: clean.title, spec: clean.spec || '',
    roles: clean.roles || null, speakers: clean.speakers || [],
    sourceText: clean.sourceText || '',
    lines: anyLine ? csvLines.map((v, i) => (v.trim() ? v : '')) : [],
  };
  // 若 sourceText 驱动拆分（未显式给 lines），实际台词由 clean.lines 决定；统一用实际 6 句作为 lines
  const effectiveLines = clean.lines.slice(0, 6);
  const shots = resolveOnboardingShots(scene.id, { ...inputs, lines: effectiveLines });
  const normalized = {
    rowId, sceneId: scene.id, frameMode: scene.frameMode,
    brand: clean.brand, title: clean.title, spec: clean.spec || '',
    roles: clean.roles || null, speakers: clean.speakers || [],
    sourceText: clean.sourceText || '',
    lines: effectiveLines,
    inputs: { ...inputs, lines: effectiveLines },
    projectTitle: String(rawRow.projectTitle || '').trim() || `${clean.brand} · ${scene.title}（无头批量样片）`,
    shots: shots.map((s) => ({ shotNo: s.shotNo, subtitle: s.subtitle, narration: s.narration, speakerId: s.speakerId || '', speakerName: s.speakerName || '', voiceProfile: s.voiceProfile || '' })),
  };
  normalized.rowFingerprint = sha256(stableStringify({
    templateVersion: TEMPLATE_VERSION, sceneId: normalized.sceneId, brand: normalized.brand, title: normalized.title, spec: normalized.spec,
    roles: normalized.roles, speakers: normalized.speakers, sourceText: normalized.sourceText, shots: normalized.shots,
  }));
  normalized.shotFingerprints = normalized.shots.map((s) => sha256(stableStringify({
    templateVersion: TEMPLATE_VERSION, sceneId: normalized.sceneId, shotNo: s.shotNo, subtitle: s.subtitle, narration: s.narration,
    speakerId: s.speakerId, speakerName: s.speakerName, voiceProfile: s.voiceProfile, spec: normalized.spec,
  })));
  return { ok: true, rowId, errors: [], sceneId: scene.id, normalized };
}

function diffShotFingerprints(prev = [], next = []) {
  const changed = [];
  for (let i = 0; i < Math.max(prev.length, next.length); i += 1) {
    if (prev[i] !== next[i]) changed.push(i + 1);
  }
  return changed;
}

module.exports = {
  TEMPLATE_VERSION, ROW_ID_RE, sha256, fileSha256, stableStringify, readJson, writeJson,
  parseCsvLine, parseCsv, validateAndNormalizeRow, diffShotFingerprints,
  ONBOARDING_SCENES, DYNAMIC_SCENE_IDS,
};
