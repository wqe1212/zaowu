'use strict';
/**
 * 媒体任务与产物凭证持久化（项目目录 · 板 · 节点隔离）。
 *
 * 设计目标：
 * 1. 以「项目目录 + 板节点 + 模型/服务商 + 输入文件内容摘要 + 参数摘要」生成稳定指纹；
 * 2. 把任务状态（submitting / pending / done / unknown / failed / stale / expired）、
 *    远程任务号与已物化产物凭证（路径 / 大小 / SHA-256）原子落盘到项目目录；
 * 3. 相同指纹恢复时优先复用真实存在的产物，避免重复付费提交；
 * 4. 存储损坏、状态非法、产物缺失等异常各自收敛，不拖垮其他节点。
 *
 * 说明：落盘仅保存生成任务所需的非敏感元数据，绝不写入 apiKey / Authorization / 请求头。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STORE_VERSION = 1;
const STORE_DIR_NAME = '.media-jobs';
const MAX_JOBS_PER_NODE = 64;
const JOB_STATUSES = new Set(['submitting', 'pending', 'done', 'unknown', 'failed', 'stale', 'expired']);

function safeId(raw, fallback = 'default') {
  const clean = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  return clean || fallback;
}

function safeKind(raw, fallback = 'media') {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean) return fallback;
  return clean.replace(/[^a-z0-9_-]+/g, '') || fallback;
}

/** 去掉 URL 中的 query / hash，避免把临时凭据参数写入摘要或磁盘。 */
function sanitizeBaseUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  try {
    const u = new URL(text);
    return `${u.origin}${u.pathname}`.replace(/\/+$/, '');
  } catch {
    return text.split(/[?#]/)[0].replace(/\/+$/, '');
  }
}

function resolveJobStoreDir(outDir) {
  const base = String(outDir || '').trim();
  if (!base) return '';
  try {
    return path.join(path.resolve(base), STORE_DIR_NAME);
  } catch {
    return '';
  }
}

function resolveJobStoreFile({ outDir, boardId, nodeId } = {}) {
  const dir = resolveJobStoreDir(outDir);
  if (!dir) return '';
  return path.join(
    dir,
    `${safeId(boardId, 'default-board')}__${safeId(nodeId, 'node')}.jobs.json`,
  );
}

function createEmptyStore() {
  return { version: STORE_VERSION, updatedAt: '', jobs: {} };
}

/** 稳定 JSON 序列化（对象键排序，数组保持顺序），用于生成可复现的参数摘要。 */
function stableStringify(value) {
  if (value === null || value === undefined) return 'null';
  const t = typeof value;
  if (t === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (t === 'string' || t === 'boolean') return JSON.stringify(value);
  if (t !== 'object') return 'null';
  if (Array.isArray(value)) {
    return `[${value.map((v) => (v === undefined ? 'null' : stableStringify(v))).join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => {
      const v = value[k];
      return v !== undefined && typeof v !== 'function' && typeof v !== 'symbol';
    })
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function sha256Text(text = '') {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

/** 异步计算文件内容 SHA-256（不把大文件整体读入内存）。 */
async function digestFileContents(filePath) {
  const cleanPath = String(filePath || '').trim();
  const info = { exists: false, size: 0, sha256: '' };
  if (!cleanPath) return info;
  let stat = null;
  try {
    stat = await fs.promises.stat(cleanPath);
  } catch {
    return info;
  }
  if (!stat || !stat.isFile()) return info;
  info.exists = true;
  info.size = Number(stat.size) || 0;
  try {
    info.sha256 = await new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(cleanPath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('error', reject);
      stream.on('end', () => resolve(hash.digest('hex')));
    });
  } catch {
    info.exists = false;
    info.size = 0;
    info.sha256 = '';
  }
  return info;
}

function isUsableOutputFile(filePath) {
  try {
    const st = fs.statSync(String(filePath || ''));
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

function truncateText(raw, max = 360) {
  const text = String(raw || '');
  const limit = Math.max(16, Number(max) || 360);
  return text.length > limit ? `${text.slice(0, limit - 3)}...` : text;
}

function redactJobText(text = '') {
  return String(text || '')
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer <KEY>')
    .replace(/\b(?:sk-|AQ\.)[A-Za-z0-9._-]{8,}/g, '<KEY>')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '<KEY>')
    .replace(/([?&](?:key|api_key|apikey|token|access_token|secret|password)=)[^&\s"']+/gi, '$1<KEY>');
}

function serializeJobError(err) {
  if (!err) return null;
  if (typeof err === 'string') {
    return { message: truncateText(redactJobText(err), 420) };
  }
  return {
    name: String(err.name || 'Error'),
    code: String(err.code || ''),
    httpStatus: Number(err.httpStatus || err.status || 0) || 0,
    message: truncateText(redactJobText(err.message || ''), 420),
  };
}

/** 对远程任务元数据做裁剪：去掉可能混入的鉴权字段，保留轮询所需信息。 */
function sanitizeRemoteTask(raw = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  const blocked = /^(?:api[-_]?key|imageApiKey|videoApiKey|ttsApiKey|authorization|customHeaders|imageCustomHeaders|videoCustomHeaders|ttsCustomHeaders|headers|password|secret)$/i;
  for (const [k, v] of Object.entries(raw)) {
    if (blocked.test(k)) continue;
    if (v === undefined || typeof v === 'function') continue;
    if (k === 'pollUrls' && Array.isArray(v)) {
      out.pollUrls = v.map((u) => String(u || '').trim()).filter(Boolean);
      continue;
    }
    out[k] = v;
  }
  return out;
}

function normalizeFingerprintInput(input = {}) {
  const files = [];
  const rawList = Array.isArray(input.inputFiles)
    ? input.inputFiles
    : (input.inputFiles ? [input.inputFiles] : []);
  return rawList;
}

/**
 * 生成媒体任务指纹与可审计摘要。
 * 指纹包含：kind / boardId / nodeId / model / providerId / baseUrl / prompt / params / 输入文件内容哈希。
 * 不包含：apiKey、请求头、输出路径、时间戳。
 */
async function buildMediaJobFingerprint({
  kind = 'media',
  boardId = '',
  nodeId = '',
  model = '',
  providerId = '',
  baseUrl = '',
  prompt = '',
  params = {},
  inputFiles = [],
} = {}) {
  const validatedFiles = [];
  const rawInputs = normalizeFingerprintInput({ inputFiles });
  for (let i = 0; i < rawInputs.length; i += 1) {
    const item = rawInputs[i];
    if (!item) continue;
    const rawPath = typeof item === 'string'
      ? item
      : String(item.path || item.filePath || item.fullPath || '').trim();
    if (!rawPath) continue;
    const role = typeof item === 'object' && item && item.role
      ? String(item.role)
      : `input_${i}`;
    const digest = await digestFileContents(rawPath);
    let absPath = rawPath;
    try { absPath = path.resolve(rawPath); } catch {}
    validatedFiles.push({
      role,
      path: absPath,
      exists: digest.exists,
      size: digest.size,
      sha256: digest.sha256,
    });
  }

  const normalizedParams = params && typeof params === 'object' && !Array.isArray(params)
    ? params
    : {};
  const normalizedPrompt = String(prompt || '');
  const kindClean = safeKind(kind, 'media');
  const boardClean = String(boardId || '');
  const nodeClean = String(nodeId || '');
  const modelClean = String(model || '').trim();
  const providerClean = String(providerId || '').trim();
  const baseUrlClean = sanitizeBaseUrl(baseUrl);

  const inputDigest = sha256Text(stableStringify(validatedFiles.map((f) => ({
    role: f.role,
    exists: f.exists,
    size: f.size,
    sha256: f.sha256,
  }))));
  const paramsDigest = sha256Text(stableStringify({
    kind: kindClean,
    boardId: boardClean,
    nodeId: nodeClean,
    model: modelClean,
    providerId: providerClean,
    baseUrl: baseUrlClean,
    prompt: normalizedPrompt,
    params: normalizedParams,
  }));
  const fingerprint = sha256Text(stableStringify({
    version: STORE_VERSION,
    inputDigest,
    paramsDigest,
  }));

  return {
    fingerprint,
    inputDigest,
    paramsDigest,
    summary: {
      kind: kindClean,
      boardId: boardClean,
      nodeId: nodeClean,
      model: modelClean,
      providerId: providerClean,
      baseUrl: baseUrlClean,
      prompt: truncateText(redactJobText(normalizedPrompt), 400),
      params: normalizedParams,
      inputDigest,
      paramsDigest,
      inputs: validatedFiles.map((f) => ({
        role: f.role,
        path: f.path,
        exists: f.exists,
        size: f.size,
        sha256: f.sha256,
      })),
    },
  };
}

/** 读取节点任务存储；损坏文件自动备份并重置，避免单节点异常拖垮其他任务。 */
function readJobStore(scope = {}) {
  const file = resolveJobStoreFile(scope);
  if (!file) return { file: '', store: createEmptyStore(), corrupted: false };
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8'); // [legacy-sync]
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { file, store: createEmptyStore(), corrupted: false };
    }
    return { file, store: createEmptyStore(), corrupted: true, error: String(err?.message || err) };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !parsed.jobs || typeof parsed.jobs !== 'object' || Array.isArray(parsed.jobs)) {
      throw new Error('媒体任务存储结构非法');
    }
    const jobs = {};
    for (const [key, rec] of Object.entries(parsed.jobs)) {
      if (!key || !rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
      jobs[key] = rec;
    }
    return {
      file,
      store: { version: STORE_VERSION, updatedAt: String(parsed.updatedAt || ''), jobs },
      corrupted: false,
    };
  } catch (err) {
    try {
      fs.renameSync(file, `${file}.corrupt-${Date.now()}`); // [legacy-sync]
    } catch {}
    return { file, store: createEmptyStore(), corrupted: true, error: String(err?.message || err) };
  }
}

function writeJobStore(scope = {}, store = {}) {
  const file = resolveJobStoreFile(scope);
  if (!file) return false;
  try {
    const jobs = (store && typeof store.jobs === 'object' && store.jobs) ? store.jobs : {};
    const keys = Object.keys(jobs);
    if (keys.length > MAX_JOBS_PER_NODE) {
      keys.sort((a, b) => (Number(jobs[a]?.updatedAtMs) || 0) - (Number(jobs[b]?.updatedAtMs) || 0));
      for (const k of keys.slice(0, keys.length - MAX_JOBS_PER_NODE)) delete jobs[k];
    }
    const payload = JSON.stringify({
      version: STORE_VERSION,
      updatedAt: new Date().toISOString(),
      jobs,
    });
    fs.mkdirSync(path.dirname(file), { recursive: true }); // [legacy-sync]
    const tmp = `${file}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, payload, 'utf8'); // [legacy-sync]
    try {
      fs.renameSync(tmp, file); // [legacy-sync]
    } catch {
      fs.copyFileSync(tmp, file); // [legacy-sync]
      try { fs.unlinkSync(tmp); } catch {}
    }
    return true;
  } catch {
    return false;
  }
}

function getJobRecord(scope = {}, fingerprint = '') {
  if (!fingerprint) return null;
  const { store } = readJobStore(scope);
  const record = store.jobs[fingerprint];
  return (record && typeof record === 'object') ? record : null;
}

/**
 * 原子读改写单条任务记录（同步读写保证状态落盘在请求回调内即时完成）。
 * mutator 返回 null 表示删除该记录。
 */
function mutateJobRecord(scope = {}, fingerprint = '', mutator = null) {
  if (!fingerprint || typeof mutator !== 'function') return null;
  const { store } = readJobStore(scope);
  const prevRaw = store.jobs[fingerprint];
  const prev = (prevRaw && typeof prevRaw === 'object') ? { ...prevRaw } : null;
  let next = mutator(prev);
  if (next === null || next === undefined) {
    if (prev) {
      delete store.jobs[fingerprint];
      writeJobStore(scope, store);
    }
    return null;
  }
  const now = Date.now();
  next = {
    ...(prev || {}),
    ...next,
    fingerprint,
    updatedAtMs: Number(next.updatedAtMs) || now,
    updatedAt: next.updatedAt || new Date(now).toISOString(),
  };
  store.jobs[fingerprint] = next;
  writeJobStore(scope, store);
  return next;
}

function deleteJobRecord(scope = {}, fingerprint = '') {
  if (!fingerprint) return false;
  const { store, file } = readJobStore(scope);
  if (!file || !store.jobs[fingerprint]) return false;
  delete store.jobs[fingerprint];
  return writeJobStore(scope, store);
}

/** 计算单个产物文件凭证；文件不存在或为空返回 null。 */
async function describeArtifact(filePath, role = 'primary') {
  const cleanPath = String(filePath || '').trim();
  if (!cleanPath) return null;
  const digest = await digestFileContents(cleanPath);
  if (!digest.exists || digest.size <= 0) return null;
  let absPath = cleanPath;
  try { absPath = path.resolve(cleanPath); } catch {}
  return {
    role: String(role || 'primary'),
    path: absPath,
    size: digest.size,
    sha256: digest.sha256,
    verifiedAt: Date.now(),
  };
}

/** 校验记录的全部产物凭证是否仍与磁盘一致。 */
async function verifyJobArtifacts(record = {}) {
  const artifacts = Array.isArray(record?.artifacts)
    ? record.artifacts.filter((a) => a && String(a.path || '').trim())
    : [];
  if (artifacts.length === 0) return { ok: false, reason: 'missing_artifacts', artifacts: [] };
  for (const artifact of artifacts) {
    const filePath = String(artifact.path || '').trim();
    let stat = null;
    try {
      stat = await fs.promises.stat(filePath);
    } catch {
      return { ok: false, reason: 'artifact_missing', artifact };
    }
    if (!stat || !stat.isFile()) return { ok: false, reason: 'artifact_not_file', artifact };
    if (stat.size <= 0) return { ok: false, reason: 'artifact_empty', artifact };
    if (Number(artifact.size) > 0 && Number(stat.size) !== Number(artifact.size)) {
      return { ok: false, reason: 'artifact_size_changed', artifact };
    }
    if (artifact.sha256) {
      const digest = await digestFileContents(filePath);
      if (!digest.exists || digest.sha256 !== artifact.sha256) {
        return { ok: false, reason: 'artifact_digest_changed', artifact };
      }
    }
  }
  return { ok: true, artifacts };
}

module.exports = {
  STORE_VERSION,
  STORE_DIR_NAME,
  MAX_JOBS_PER_NODE,
  JOB_STATUSES,
  safeId,
  safeKind,
  sanitizeBaseUrl,
  truncateText,
  redactJobText,
  serializeJobError,
  sanitizeRemoteTask,
  resolveJobStoreDir,
  resolveJobStoreFile,
  createEmptyStore,
  stableStringify,
  sha256Text,
  digestFileContents,
  isUsableOutputFile,
  buildMediaJobFingerprint,
  readJobStore,
  writeJobStore,
  getJobRecord,
  mutateJobRecord,
  deleteJobRecord,
  describeArtifact,
  verifyJobArtifacts,
};
