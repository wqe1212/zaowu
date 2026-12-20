'use strict';
/**
 * ComfyUI 标准 API 适配器（无外部依赖，Node 18+ fetch）与单镜 A/B 抽卡状态。
 * - 标准 ComfyUI /prompt → /history/{id} → /view 流程（API workflow JSON，可对接本机/内网 ComfyUI 或 mock）；
 * - 按镜状态落盘：服务中断时保留已完成镜头，重连后 --resume 只补失败/未完成镜头；
 * - A/B 抽卡：单镜多版本素材 + selected/undoStack；选择/撤销只改指针，不改其它镜头素材指纹。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const readJson = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** 标准 ComfyUI API Prompt（节点图）：Checkpoint → CLIP 正/负提示 → EmptyLatentImage → KSampler → VAEDecode → SaveImage。 */
function buildComfyWorkflow({
  positive, negative = '低质量，文字水印，畸形', width = 1920, height = 1080, seed = 1,
  steps = 20, cfg = 7, samplerName = 'euler', scheduler = 'normal', denoise = 1,
  checkpoint = 'sdxl_base.safetensors', filenamePrefix = 'zaowu/shot',
} = {}) {
  return {
    3: { class_type: 'KSampler', inputs: { seed: Number(seed), steps: Number(steps), cfg: Number(cfg), sampler_name: samplerName, scheduler, denoise: Number(denoise), model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } },
    4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: checkpoint } },
    5: { class_type: 'EmptyLatentImage', inputs: { width: Number(width), height: Number(height), batch_size: 1 } },
    6: { class_type: 'CLIPTextEncode', inputs: { text: String(positive || ''), clip: ['4', 1] } },
    7: { class_type: 'CLIPTextEncode', inputs: { text: String(negative || ''), clip: ['4', 1] } },
    8: { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    9: { class_type: 'SaveImage', inputs: { filename_prefix: String(filenamePrefix || 'zaowu/shot'), images: ['8', 0] } },
  };
}

function promptForShot(row = {}, shotNo = 1, shotText = '') {
  const sceneId = String(row.sceneId || row.scene || 'zaowu');
  const brand = row.brand || '';
  const title = row.title || '';
  const spec = row.spec ? ` ${row.spec}` : '';
  const text = shotText || (Array.isArray(row.lines) ? row.lines[shotNo - 1] : '') || row.sourceText || '';
  return `ZaoWu commercial storyboard, scene=${sceneId}, brand=${brand}, product=${title}${spec}, cinematic lighting, clean layout, high detail. SHOT-${shotNo}. ${text}`.trim();
}

function buildShotWorkflow(row = {}, shotNo = 1, seed = 1, opts = {}) {
  return buildComfyWorkflow({
    positive: promptForShot(row, shotNo, opts.shotText || ''),
    seed, width: opts.width || 1920, height: opts.height || 1080,
    checkpoint: opts.checkpoint || 'sdxl_base.safetensors',
    filenamePrefix: `zaowu/${row.sceneId || 'scene'}-shot-${String(shotNo).padStart(2, '0')}`,
  });
}

function makeComfyError(message, code, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

/** 标准 ComfyUI HTTP 客户端。 */
function createComfyClient({ baseUrl, fetchImpl = globalThis.fetch, pollMs = 80, timeoutMs = 20000 } = {}) {
  if (!baseUrl) throw makeComfyError('缺少 ComfyUI baseUrl', 'BAD_URL');
  const base = String(baseUrl).replace(/\/+$/, '');
  const f = fetchImpl;
  async function request(url, options = {}) {
    let res;
    try {
      res = await f(url, options);
    } catch (e) {
      throw makeComfyError(`ComfyUI 不可达：${e.message || e}`, 'COMFY_UNREACHABLE');
    }
    if (!res || !res.ok) {
      let detail = '';
      try { detail = (await res.text()).slice(0, 200); } catch { /* ignore */ }
      throw makeComfyError(`ComfyUI HTTP ${res ? res.status : '?'}：${detail}`, `COMFY_HTTP_${res ? res.status : 'ERR'}`);
    }
    return res;
  }
  async function health() {
    try {
      const res = await request(`${base}/system_stats`, { method: 'GET' });
      return { ok: true, status: res.status };
    } catch (e) {
      return { ok: false, code: e.code || 'COMFY_UNREACHABLE', error: String(e.message || e) };
    }
  }
  async function runPrompt(workflow, opts = {}) {
    const limit = Number(opts.timeoutMs) || timeoutMs;
    const submitRes = await request(`${base}/prompt`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: workflow, client_id: opts.clientId || 'zaowu-headless' }),
    });
    const submitted = await submitRes.json();
    const promptId = submitted && submitted.prompt_id;
    if (!promptId) throw makeComfyError('ComfyUI /prompt 未返回 prompt_id', 'COMFY_NO_PROMPT_ID');
    const t0 = Date.now();
    let outputs = null;
    while (Date.now() - t0 < limit) {
      const res = await request(`${base}/history/${encodeURIComponent(promptId)}`, { method: 'GET' });
      const hist = await res.json();
      const entry = hist && hist[promptId];
      if (entry && entry.outputs && Object.keys(entry.outputs).length) { outputs = entry.outputs; break; }
      if (entry && entry.status && entry.status.status_str === 'error') throw makeComfyError('ComfyUI 执行失败（status_str=error）', 'COMFY_EXEC_ERROR', { promptId });
      await sleep(pollMs);
    }
    if (!outputs) throw makeComfyError('等待 ComfyUI 生成结果超时', 'COMFY_TIMEOUT', { promptId });
    const images = [];
    for (const nodeId of Object.keys(outputs)) {
      const list = outputs[nodeId] && Array.isArray(outputs[nodeId].images) ? outputs[nodeId].images : [];
      for (const img of list) {
        const qs = new URLSearchParams({ filename: img.filename || '', subfolder: img.subfolder || '', type: img.type || 'output' }).toString();
        const viewRes = await request(`${base}/view?${qs}`, { method: 'GET' });
        const arr = Buffer.from(await viewRes.arrayBuffer());
        images.push({ filename: img.filename || '', subfolder: img.subfolder || '', type: img.type || 'output', buffer: arr, sha256: sha256(arr), bytes: arr.length });
      }
    }
    if (!images.length) throw makeComfyError('ComfyUI 未返回图片输出', 'COMFY_NO_IMAGES', { promptId });
    return { ok: true, promptId, images };
  }
  return { baseUrl: base, health, runPrompt };
}

const COMFY_LEDGER = 'comfy-ledger.json';
function comfyLedgerPath(outDir) { return path.join(outDir, COMFY_LEDGER); }

/**
 * 按镜生成（或续跑）：每镜状态独立写盘；已 done 且文件存在则复用（不请求服务）；
 * 单镜失败不中断其他镜，返回 failed 列表；重连后再次调用只补失败/未完成镜头。
 */
async function runComfyShots({ outDir, url, shots = [1, 2, 3], row = {}, resume = true, fetchImpl, client, pollMs = 80, timeoutMs = 20000 } = {}) {
  if (!outDir) throw new Error('runComfyShots 缺少 outDir');
  fs.mkdirSync(path.join(outDir, 'comfy'), { recursive: true });
  const lp = comfyLedgerPath(outDir);
  const ledger = readJson(lp, null) || { schema: 'zaowu-comfy-ledger-v1', createdAt: new Date().toISOString(), shots: {}, runs: [] };
  if (!ledger.shots) ledger.shots = {};
  const cli = client || createComfyClient({ baseUrl: url, fetchImpl, pollMs, timeoutMs });
  const shotList = [...new Set((Array.isArray(shots) ? shots : [1, 2, 3]).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 6))].sort((a, b) => a - b);
  const requested = []; const reused = []; const failed = [];
  for (const shotNo of shotList) {
    const key = String(shotNo);
    const prev = ledger.shots[key];
    if (resume && prev && prev.status === 'done' && prev.file && fs.existsSync(prev.file)) {
      reused.push(shotNo);
      continue;
    }
    requested.push(shotNo);
    const seed = 100 + shotNo * 101;
    const attempt = (prev && prev.attempts ? prev.attempts : 0) + 1;
    const workflow = buildShotWorkflow(row, shotNo, seed, { shotText: row.lines ? row.lines[shotNo - 1] : '' });
    try {
      const res = await cli.runPrompt(workflow, { timeoutMs });
      const img = res.images[0];
      const file = path.join(outDir, 'comfy', `shot-${String(shotNo).padStart(2, '0')}-${seed}.png`);
      fs.writeFileSync(file, img.buffer);
      ledger.shots[key] = { shotNo, status: 'done', file, sha256: img.sha256, bytes: img.bytes, seed, promptId: res.promptId, attempts: attempt, error: '', updatedAt: new Date().toISOString() };
    } catch (e) {
      ledger.shots[key] = { shotNo, status: 'failed', file: prev && prev.file && fs.existsSync(prev.file) ? prev.file : '', sha256: '', bytes: 0, seed, promptId: (e && e.promptId) || '', attempts: attempt, error: String(e.message || e), errorCode: (e && e.code) || 'COMFY_ERROR', updatedAt: new Date().toISOString() };
      failed.push({ shotNo, code: (e && e.code) || 'COMFY_ERROR', error: String(e.message || e) });
    }
  }
  const ordered = shotList.map((n) => ledger.shots[String(n)].sha256 || '').join('|');
  ledger.runs = [...(ledger.runs || []), { at: new Date().toISOString(), url: cli.baseUrl, resume: Boolean(resume), requested, reused, failed: failed.map((f) => f.shotNo) }];
  ledger.updatedAt = new Date().toISOString();
  ledger.shotHashes = Object.fromEntries(shotList.map((n) => [String(n), ledger.shots[String(n)].sha256 || '']));
  writeJson(lp, ledger);
  return { ok: failed.length === 0, outDir, ledgerPath: lp, url: cli.baseUrl, requested, reused, failed, done: shotList.filter((n) => ledger.shots[String(n)].status === 'done'), shotHashes: ledger.shotHashes, ledger };
}

const AB_LEDGER = 'ab-ledger.json';
function abLedgerPath(outDir) { return path.join(outDir, AB_LEDGER); }
function othersFingerprint(ledger, excludeShotNo) {
  const obj = {};
  for (const k of Object.keys(ledger.shots || {}).map(Number).sort((a, b) => a - b)) {
    if (k === Number(excludeShotNo)) continue;
    const s = ledger.shots[String(k)];
    obj[String(k)] = (s.versions || []).map((v) => `${v.version}:${v.sha256}`).join(',');
  }
  return sha256(JSON.stringify(obj));
}
function writeAbCompareHtml(outDir, ledger) {
  const items = Object.keys(ledger.shots || {}).map(Number).sort((a, b) => a - b).map((k) => {
    const s = ledger.shots[String(k)];
    return s.versions.map((v) => `<figure><img src="ab/${encodeURIComponent(path.basename(v.file))}" alt="${v.version}"><figcaption>SHOT ${String(k).padStart(2, '0')} · ${v.version} · ${v.sha256.slice(0, 12)}</figcaption></figure>`).join('');
  }).join('');
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>造物单镜 A/B 抽卡对比</title><style>body{background:#0b0f18;color:#f3eee2;font-family:sans-serif;padding:24px}h1{font-size:20px}section{margin:18px 0;display:flex;gap:18px;flex-wrap:wrap}figure{margin:0;background:#131a28;border:1px solid #2a3550;border-radius:12px;padding:10px}img{max-width:520px;display:block;border-radius:8px}figcaption{padding-top:8px;font-size:13px;color:#b8c2d6}</style><h1>造物单镜 A/B 抽卡对比（mock / ComfyUI 输出）</h1><section>${items}</section></html>`;
  fs.writeFileSync(path.join(outDir, 'ab-compare.html'), html, 'utf8');
}

async function abGenerate({ outDir, url, shotNo = 1, versions = 2, row = {}, fetchImpl, client, force = false, seedBase = 0, pollMs = 80, timeoutMs = 20000 } = {}) {
  if (!outDir) throw new Error('abGenerate 缺少 outDir');
  const n = Math.max(2, Math.min(4, Number(versions) || 2));
  fs.mkdirSync(path.join(outDir, 'ab'), { recursive: true });
  const lp = abLedgerPath(outDir);
  const ledger = readJson(lp, null) || { schema: 'zaowu-ab-ledger-v1', createdAt: new Date().toISOString(), shots: {}, history: [] };
  if (!ledger.shots) ledger.shots = {};
  const cli = client || createComfyClient({ baseUrl: url, fetchImpl, pollMs, timeoutMs });
  const key = String(shotNo);
  const beforeOthers = othersFingerprint(ledger, shotNo);
  const prev = ledger.shots[key] || { versions: [], selected: '', undoStack: [] };
  const generated = [];
  const seedOffset = Math.max(0, Math.floor(Number(seedBase) || 0));
  for (let i = 1; i <= n; i += 1) {
    const version = `v${i}`;
    const existing = prev.versions.find((v) => v.version === version);
    if (existing && !force && existing.file && fs.existsSync(existing.file)) { generated.push({ ...existing, reused: true }); continue; }
    const seed = Number(shotNo) * 1000 + i * 37 + 11 + seedOffset;
    const workflow = buildShotWorkflow(row, shotNo, seed, { shotText: row.lines ? row.lines[shotNo - 1] : '' });
    const res = await cli.runPrompt(workflow, { timeoutMs });
    const img = res.images[0];
    const file = path.join(outDir, 'ab', `shot-${String(shotNo).padStart(2, '0')}-${version}.png`);
    fs.writeFileSync(file, img.buffer);
    generated.push({ version, seed, file, sha256: img.sha256, bytes: img.bytes, promptId: res.promptId, createdAt: new Date().toISOString() });
  }
  const selected = prev.selected && generated.some((v) => v.version === prev.selected) ? prev.selected : '';
  ledger.shots[key] = { shotNo: Number(shotNo), versions: generated.map(({ reused: _r, ...v }) => v), selected, undoStack: prev.undoStack || [] };
  ledger.history = [...(ledger.history || []), { at: new Date().toISOString(), action: 'generate', shotNo: Number(shotNo), versions: generated.map((v) => v.version), beforeOthers }];
  writeJson(lp, ledger);
  writeAbCompareHtml(outDir, ledger);
  return { ok: true, outDir, ledgerPath: lp, shotNo: Number(shotNo), versions: ledger.shots[key].versions.map((v) => ({ version: v.version, sha256: v.sha256, file: v.file })), selected: ledger.shots[key].selected, otherShotsFingerprint: othersFingerprint(ledger, shotNo), othersUnchanged: othersFingerprint(ledger, shotNo) === beforeOthers, compareHtml: path.join(outDir, 'ab-compare.html') };
}

function abSelect({ outDir, shotNo = 1, version } = {}) {
  const lp = abLedgerPath(outDir);
  const ledger = readJson(lp, null);
  if (!ledger || !ledger.shots || !ledger.shots[String(shotNo)]) return { ok: false, code: 'NOT_FOUND', error: `未找到第 ${shotNo} 镜 A/B 记录` };
  const shot = ledger.shots[String(shotNo)];
  if (!shot.versions.some((v) => v.version === version)) return { ok: false, code: 'VERSION_NOT_FOUND', error: `版本不存在：${version}` };
  const beforeOthers = othersFingerprint(ledger, shotNo);
  const beforeVersionShas = shot.versions.map((v) => `${v.version}:${v.sha256}`).join(',');
  if (shot.selected !== version) {
    if (shot.selected) shot.undoStack = [...(shot.undoStack || []), shot.selected];
    shot.selected = version;
  }
  ledger.history = [...(ledger.history || []), { at: new Date().toISOString(), action: 'select', shotNo: Number(shotNo), version, beforeOthers }];
  writeJson(lp, ledger);
  writeAbCompareHtml(outDir, ledger);
  const afterVersionShas = shot.versions.map((v) => `${v.version}:${v.sha256}`).join(',');
  return { ok: true, outDir, shotNo: Number(shotNo), selected: shot.selected, undoDepth: (shot.undoStack || []).length, othersUnchanged: othersFingerprint(ledger, shotNo) === beforeOthers, versionsUnchanged: beforeVersionShas === afterVersionShas, otherShotsFingerprint: othersFingerprint(ledger, shotNo), versions: shot.versions.map((v) => ({ version: v.version, sha256: v.sha256 })) };
}

function abUndo({ outDir, shotNo = 1 } = {}) {
  const lp = abLedgerPath(outDir);
  const ledger = readJson(lp, null);
  if (!ledger || !ledger.shots || !ledger.shots[String(shotNo)]) return { ok: false, code: 'NOT_FOUND', error: `未找到第 ${shotNo} 镜 A/B 记录` };
  const shot = ledger.shots[String(shotNo)];
  if (!Array.isArray(shot.undoStack) || !shot.undoStack.length) return { ok: false, code: 'NOTHING_TO_UNDO', error: '没有可撤销的选择' };
  const beforeOthers = othersFingerprint(ledger, shotNo);
  const beforeVersionShas = shot.versions.map((v) => `${v.version}:${v.sha256}`).join(',');
  const restored = shot.undoStack[shot.undoStack.length - 1];
  shot.undoStack = shot.undoStack.slice(0, -1);
  shot.selected = restored;
  ledger.history = [...(ledger.history || []), { at: new Date().toISOString(), action: 'undo', shotNo: Number(shotNo), restored, beforeOthers }];
  writeJson(lp, ledger);
  writeAbCompareHtml(outDir, ledger);
  return { ok: true, outDir, shotNo: Number(shotNo), selected: shot.selected, undoDepth: shot.undoStack.length, othersUnchanged: othersFingerprint(ledger, shotNo) === beforeOthers, versionsUnchanged: beforeVersionShas === shot.versions.map((v) => `${v.version}:${v.sha256}`).join(','), otherShotsFingerprint: othersFingerprint(ledger, shotNo) };
}

/**
 * 解析某镜可回灌的 A/B 素材：显式 version 优先，否则取 ledger 当前 selected；
 * 校验文件存在且实际 SHA-256 与账本记录一致（防账本与素材漂移）。
 */
function resolveAbAsset({ outDir, shotNo = 1, version = '' } = {}) {
  const lp = abLedgerPath(outDir);
  const ledger = readJson(lp, null);
  if (!ledger || !ledger.shots || !ledger.shots[String(shotNo)]) return { ok: false, code: 'NOT_FOUND', error: `未找到第 ${shotNo} 镜 A/B 记录` };
  const shot = ledger.shots[String(shotNo)];
  const wanted = String(version || shot.selected || '');
  if (!wanted) return { ok: false, code: 'NO_SELECTION', error: `第 ${shotNo} 镜尚未选中任何版本，请先 ab-select 或显式指定版本` };
  const v = (shot.versions || []).find((x) => x.version === wanted);
  if (!v) return { ok: false, code: 'VERSION_NOT_FOUND', error: `第 ${shotNo} 镜版本不存在：${wanted}` };
  if (!v.file || !fs.existsSync(v.file)) return { ok: false, code: 'ASSET_NOT_FOUND', error: `第 ${shotNo} 镜 ${wanted} 素材文件不存在：${v.file || '(空)'}` };
  const actual = sha256(fs.readFileSync(v.file));
  if (v.sha256 && actual !== v.sha256) {
    return { ok: false, code: 'ASSET_SHA_MISMATCH', error: `第 ${shotNo} 镜 ${wanted} 素材文件指纹与 A/B 账本不一致，拒绝回灌`, expected: v.sha256, actual };
  }
  return { ok: true, shotNo: Number(shotNo), version: wanted, assetPath: v.file, sha256: actual, selected: shot.selected || '', promptId: v.promptId || '', seed: v.seed || 0 };
}

/**
 * 识别自定义 ComfyUI Workflow JSON（API 格式）中的节点类型与可映射参数槽位。
 * 支持自动识别：prompt / negative / seed / image_input / width / height / steps / denoise。
 */
function inspectCustomWorkflow(rawWorkflow) {
  const wf = typeof rawWorkflow === 'string' ? JSON.parse(rawWorkflow) : rawWorkflow;
  if (!wf || typeof wf !== 'object' || Array.isArray(wf)) {
    throw makeComfyError('无效的 ComfyUI API Workflow JSON（必须是以节点 ID 为键的对象）', 'COMFY_INVALID_WORKFLOW');
  }
  const nodes = [];
  const slots = {
    prompt: [],
    negative: [],
    seed: [],
    image_input: [],
    width: [],
    height: [],
    steps: [],
    denoise: [],
  };

  // 先建立正向/负向 CLIP 引用关系
  const positiveRefs = new Set();
  const negativeRefs = new Set();
  for (const [nodeId, node] of Object.entries(wf)) {
    if (!node || typeof node !== 'object') continue;
    const inputs = node.inputs && typeof node.inputs === 'object' ? node.inputs : {};
    if (Array.isArray(inputs.positive) && inputs.positive[0] !== undefined) positiveRefs.add(String(inputs.positive[0]));
    if (Array.isArray(inputs.negative) && inputs.negative[0] !== undefined) negativeRefs.add(String(inputs.negative[0]));
    nodes.push({ id: String(nodeId), classType: String(node.class_type || '') });
  }

  for (const [nodeId, node] of Object.entries(wf)) {
    if (!node || typeof node !== 'object') continue;
    const id = String(nodeId);
    const classType = String(node.class_type || '');
    const lowerType = classType.toLowerCase();
    const inputs = node.inputs && typeof node.inputs === 'object' ? node.inputs : {};

    // 正/负提示词槽位识别
    if (/cliptextencode|prompt|textencode/.test(lowerType)) {
      const textField = ['text', 'prompt', 'string', 'text_g', 'text_l'].find((k) => k in inputs) || 'text';
      if (negativeRefs.has(id) || /negative|neg/.test(String(node._meta?.title || '').toLowerCase())) {
        slots.negative.push({ nodeId: id, classType, field: textField });
      } else if (positiveRefs.has(id) || /positive|pos/.test(String(node._meta?.title || '').toLowerCase())) {
        slots.prompt.push({ nodeId: id, classType, field: textField });
      } else if (slots.prompt.length === 0) {
        slots.prompt.push({ nodeId: id, classType, field: textField });
      } else {
        slots.negative.push({ nodeId: id, classType, field: textField });
      }
    }

    // 采样器参数：seed / steps / denoise
    if (/ksampler|sampler/.test(lowerType)) {
      if ('seed' in inputs) slots.seed.push({ nodeId: id, classType, field: 'seed' });
      else if ('noise_seed' in inputs) slots.seed.push({ nodeId: id, classType, field: 'noise_seed' });
      if ('steps' in inputs) slots.steps.push({ nodeId: id, classType, field: 'steps' });
      if ('denoise' in inputs) slots.denoise.push({ nodeId: id, classType, field: 'denoise' });
    }

    // 图片输入槽位
    if (/loadimage/.test(lowerType) && 'image' in inputs) {
      slots.image_input.push({ nodeId: id, classType, field: 'image' });
    }

    // 分辨率槽位
    if (/emptylatent|latentimage|imagescale|resize/.test(lowerType)) {
      if ('width' in inputs && typeof inputs.width !== 'object') slots.width.push({ nodeId: id, classType, field: 'width' });
      if ('height' in inputs && typeof inputs.height !== 'object') slots.height.push({ nodeId: id, classType, field: 'height' });
    }
  }

  return { ok: true, nodeCount: nodes.length, nodes, slots };
}

/**
 * 深拷贝自定义工作流并按自动识别槽位（或自定义 slotMap）动态注入参数。
 */
function injectWorkflowParams(rawWorkflow, params = {}, slotMap = null) {
  const wf = JSON.parse(JSON.stringify(typeof rawWorkflow === 'string' ? JSON.parse(rawWorkflow) : rawWorkflow));
  const inspected = inspectCustomWorkflow(wf);
  const applied = {};

  const applySlot = (slotKey, value, transform = (v) => v) => {
    if (value === undefined || value === null || value === '') return;
    const explicitTarget = slotMap && slotMap[slotKey];
    const targets = explicitTarget
      ? (Array.isArray(explicitTarget) ? explicitTarget : [explicitTarget])
      : inspected.slots[slotKey];
    if (!Array.isArray(targets) || targets.length === 0) return;
    const target = targets[0];
    const node = wf[String(target.nodeId)];
    if (!node || !node.inputs) return;
    node.inputs[target.field] = transform(value);
    applied[slotKey] = { nodeId: String(target.nodeId), field: target.field, value: node.inputs[target.field] };
  };

  applySlot('prompt', params.prompt !== undefined ? params.prompt : params.positive, String);
  applySlot('negative', params.negative !== undefined ? params.negative : params.negativePrompt, String);
  applySlot('seed', params.seed, (v) => Number(v));
  applySlot('image_input', params.image_input !== undefined ? params.image_input : params.imageInput, String);
  applySlot('width', params.width, (v) => Math.max(64, Math.round(Number(v))));
  applySlot('height', params.height, (v) => Math.max(64, Math.round(Number(v))));
  applySlot('steps', params.steps, (v) => Math.max(1, Math.round(Number(v))));
  applySlot('denoise', params.denoise, (v) => Math.max(0, Math.min(1, Number(v))));

  return { workflow: wf, applied, slots: inspected.slots };
}

function loadCustomWorkflow(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw makeComfyError(`未找到自定义 ComfyUI 工作流文件：${filePath || '(空)'}`, 'COMFY_WORKFLOW_NOT_FOUND');
  }
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return { workflow: raw, ...inspectCustomWorkflow(raw) };
}

/**
 * 执行任意自定义 ComfyUI API Workflow 并落盘结果图片，便于主媒体网关调用。
 */
async function runCustomWorkflow({
  baseUrl,
  workflow,
  workflowPath = '',
  params = {},
  slotMap = null,
  outPngPath = '',
  fetchImpl,
  client,
  pollMs = 80,
  timeoutMs = 60000,
} = {}) {
  const sourceWorkflow = workflow || (workflowPath ? loadCustomWorkflow(workflowPath).workflow : null);
  if (!sourceWorkflow) {
    throw makeComfyError('缺少 workflow 或 workflowPath 参数', 'COMFY_INVALID_WORKFLOW');
  }
  const injected = injectWorkflowParams(sourceWorkflow, params, slotMap);
  const cli = client || createComfyClient({ baseUrl, fetchImpl, pollMs, timeoutMs });
  const res = await cli.runPrompt(injected.workflow, { timeoutMs });
  const firstImage = res.images[0];
  let savedPath = '';
  if (outPngPath && firstImage?.buffer) {
    fs.mkdirSync(path.dirname(outPngPath), { recursive: true });
    fs.writeFileSync(outPngPath, firstImage.buffer);
    savedPath = outPngPath;
  }
  return {
    ok: true,
    promptId: res.promptId,
    filePath: savedPath,
    path: savedPath,
    images: res.images,
    applied: injected.applied,
    slots: injected.slots,
    protocolFamily: 'comfyui_custom_workflow',
  };
}

module.exports = {
  buildComfyWorkflow, buildShotWorkflow, promptForShot, createComfyClient, makeComfyError,
  runComfyShots, comfyLedgerPath, othersFingerprint,
  abGenerate, abSelect, abUndo, abLedgerPath, writeAbCompareHtml, resolveAbAsset,
  inspectCustomWorkflow, injectWorkflowParams, loadCustomWorkflow, runCustomWorkflow,
};
