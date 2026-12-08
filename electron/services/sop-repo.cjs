'use strict';
/**
 * SOP 明文工作流文件（workflows/*.sop.json）加载、同步、校验与写入服务。
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { parseSopJson, validateSop, normalizeSop } = require('../../shared/sop-schema.cjs');
const sopHistory = require('./sop-history.cjs');

const DELETED_SEEDS_FILE = '.deleted-seeds.json';

function loadDeletedSeeds(targetDir) {
  try {
    const f = path.join(targetDir, DELETED_SEEDS_FILE);
    if (!fs.existsSync(f)) return new Set();
    const arr = JSON.parse(fs.readFileSync(f, 'utf8'));
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function saveDeletedSeeds(targetDir, setObj) {
  try {
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, DELETED_SEEDS_FILE), JSON.stringify(Array.from(setObj), null, 2), 'utf8');
  } catch {}
}

const SEED_STAMPS_FILE = '.seed-stamps.json';
const SEED_BACKUP_DIR = '.seed-backup';
const sha1 = (text) => crypto.createHash('sha1').update(text).digest('hex');

/**
 * 启动时把内置模板同步到可写的用户工作流目录。
 * - 用户在界面里删掉的内置模板不恢复。
 * - 每个内置模板记一个“已同步到哪一版”的指纹：这一版同步过就不再动它，用户对它的修改会一直保留。
 * - 内置模板随新版本更新后换成新模板（否则模板里的修复永远到不了老用户）；用户改过的旧文件先复制进备份目录。
 */
function syncSeedWorkflows(seedDir, targetDir) {
  if (!seedDir || !fs.existsSync(seedDir)) return;
  fs.mkdirSync(targetDir, { recursive: true });
  const deletedSet = loadDeletedSeeds(targetDir);
  const stampsPath = path.join(targetDir, SEED_STAMPS_FILE);
  let stamps = {};
  try {
    stamps = JSON.parse(fs.readFileSync(stampsPath, 'utf8')) || {};
  } catch {}
  let stampsChanged = false;
  for (const name of fs.readdirSync(seedDir)) {
    if (!name.endsWith('.sop.json')) continue;
    if (deletedSet.has(name)) continue;
    const seedText = fs.readFileSync(path.join(seedDir, name), 'utf8');
    const seedStamp = sha1(seedText);
    const dest = path.join(targetDir, name);
    const destText = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : null;
    if (destText !== null && stamps[name] === seedStamp) continue;
    // 旧文件和新模板不一样、又不是上一版内置模板的原样：说明用户改过（或者是还没有指纹记录的老版本），先留一份备份
    if (destText !== null && destText !== seedText && sha1(destText) !== stamps[name]) {
      const backupDir = path.join(targetDir, SEED_BACKUP_DIR);
      fs.mkdirSync(backupDir, { recursive: true });
      fs.writeFileSync(path.join(backupDir, `${Date.now().toString(36)}-${name}`), destText, 'utf8');
    }
    if (destText !== seedText) fs.writeFileSync(dest, seedText, 'utf8');
    stamps[name] = seedStamp;
    stampsChanged = true;
  }
  if (stampsChanged) fs.writeFileSync(stampsPath, JSON.stringify(stamps, null, 2), 'utf8');
}

/**
 * 清理历史版本遗留在用户目录的旧模板。
 * - 先复制到 .seed-backup（可人工找回），再从工作流目录删除；
 * - 写入 .deleted-seeds.json，防止后续种子同步把旧模板复活；
 * - 同步移除 .seed-stamps.json 中的旧指纹。
 */
const LEGACY_TEMPLATE_FILES = [['psa', 'short', 'classic'].join('-') + '.sop.json'];
const LEGACY_CLEANUP_LOG = '.legacy-cleanup.json';

function cleanupLegacyWorkflows(targetDir) {
  const result = { ok: true, removed: [], backedUp: [], errors: [] };
  if (!targetDir) return result;
  try {
    if (!fs.existsSync(targetDir)) return result;
  } catch (err) {
    return { ...result, ok: false, errors: [err.message] };
  }

  const removedNames = [];
  for (const name of LEGACY_TEMPLATE_FILES) {
    const filePath = path.join(targetDir, name);
    if (!fs.existsSync(filePath)) continue;
    try {
      const backupDir = path.join(targetDir, SEED_BACKUP_DIR);
      fs.mkdirSync(backupDir, { recursive: true });
      const backupName = `legacy-${Date.now().toString(36)}-${name}`;
      fs.copyFileSync(filePath, path.join(backupDir, backupName));
      fs.unlinkSync(filePath);
      removedNames.push(name);
      result.removed.push(name);
      result.backedUp.push(backupName);
    } catch (err) {
      result.ok = false;
      result.errors.push(`${name}: ${err.message}`);
    }
  }

  if (removedNames.length > 0) {
    const deletedSet = loadDeletedSeeds(targetDir);
    removedNames.forEach((name) => deletedSet.add(name));
    saveDeletedSeeds(targetDir, deletedSet);
    try {
      const stampsPath = path.join(targetDir, SEED_STAMPS_FILE);
      if (fs.existsSync(stampsPath)) {
        const stamps = JSON.parse(fs.readFileSync(stampsPath, 'utf8')) || {};
        removedNames.forEach((name) => { delete stamps[name]; });
        fs.writeFileSync(stampsPath, JSON.stringify(stamps, null, 2), 'utf8');
      }
    } catch (err) {
      result.errors.push(`seed-stamps: ${err.message}`);
    }
    try {
      const logPath = path.join(targetDir, LEGACY_CLEANUP_LOG);
      const previous = fs.existsSync(logPath) ? JSON.parse(fs.readFileSync(logPath, 'utf8')) : [];
      const log = Array.isArray(previous) ? previous : [];
      log.push({ at: new Date().toISOString(), removed: removedNames.slice() });
      fs.writeFileSync(logPath, JSON.stringify(log.slice(-20), null, 2), 'utf8');
    } catch {}
  }
  return result;
}

/** 扫描一个或多个目录中的 .sop.json，返回解析结果与友好错误状态。 */
function listWorkflows(dirs) {
  const dirList = (Array.isArray(dirs) ? dirs : [dirs]).filter(Boolean);
  const seenPaths = new Set();
  const items = [];

  for (const dir of dirList) {
    if (!fs.existsSync(dir)) continue;
    let names;
    try {
      names = fs.readdirSync(dir).filter((n) => n.endsWith('.sop.json')).sort();
    } catch {
      continue;
    }
    for (const fileName of names) {
      const filePath = path.resolve(dir, fileName);
      if (seenPaths.has(filePath)) continue;
      seenPaths.add(filePath);
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = parseSopJson(raw);
      items.push({
        filePath,
        fileName,
        dir,
        ok: parsed.ok,
        errors: parsed.errors,
        sop: parsed.sop,
        raw,
      });
    }
  }
  return items;
}

/** 校验并格式化写入工作流文件；校验失败拒绝写盘。写入成功后自动生成版本快照。 */
function saveWorkflow(filePath, sopObj, options = {}) {
  const check = validateSop(sopObj);
  if (!check.ok) {
    return { ok: false, errors: check.errors, sop: null };
  }
  const normalized = normalizeSop(sopObj);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now().toString(36)}.part`;
  fs.writeFileSync(tmp, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
  let history = null;
  try {
    history = sopHistory.snapshotFile(filePath, {
      note: options.note || '',
      createdBy: options.createdBy || '本地用户',
      estimatedCost: options.estimatedCost ?? null,
      force: Boolean(options.forceSnapshot),
    });
  } catch (err) {
    history = { ok: false, error: `版本快照失败：${err.message}` };
  }
  return { ok: true, errors: [], sop: normalized, history };
}

/** 根据现有工作流生成不覆盖原件的新文件名并另存。 */
function cloneWorkflow(targetDir, sopObj, newName) {
  const safeBase = String(newName || sopObj?.meta?.name || 'custom-sop')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'custom-sop';
  const idSlug = `sop-${Date.now().toString(36)}`;
  const copy = JSON.parse(JSON.stringify(sopObj));
  copy.meta = {
    ...(copy.meta || {}),
    id: idSlug,
    name: String(newName || `${copy.meta?.name || '工作流'}（副本）`).trim(),
  };
  let fileName = `${safeBase}.sop.json`;
  if (fs.existsSync(path.join(targetDir, fileName))) {
    fileName = `${safeBase}-${Date.now().toString(36)}.sop.json`;
  }
  const destPath = path.join(targetDir, fileName);
  const res = saveWorkflow(destPath, copy);
  return { ...res, filePath: destPath, fileName };
}

function deleteWorkflow(filePath, allowedDirs = [], seedTrackingDir = '') {
  const clean = String(filePath || '').trim();
  if (!clean) return { ok: false, error: '缺少工作流文件路径。' };
  const resolved = path.resolve(clean);
  if (!resolved.endsWith('.sop.json')) {
    return { ok: false, error: '仅允许删除 .sop.json 工作流文件。' };
  }
  const realAllowed = (Array.isArray(allowedDirs) ? allowedDirs : [allowedDirs])
    .filter(Boolean)
    .map((d) => path.resolve(d));
  const inside = realAllowed.some((dir) => {
    const rel = path.relative(dir, resolved);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  });
  if (!inside) {
    return { ok: false, error: '拒绝删除工作流目录之外的文件。' };
  }
  if (!fs.existsSync(resolved)) {
    return { ok: false, error: '该 SOP 文件已不存在。' };
  }
  fs.unlinkSync(resolved);
  if (seedTrackingDir) {
    const deletedSet = loadDeletedSeeds(seedTrackingDir);
    deletedSet.add(path.basename(resolved));
    saveDeletedSeeds(seedTrackingDir, deletedSet);
  }
  return { ok: true, filePath: resolved, fileName: path.basename(resolved) };
}

module.exports = { syncSeedWorkflows, cleanupLegacyWorkflows, listWorkflows, saveWorkflow, cloneWorkflow, deleteWorkflow };
