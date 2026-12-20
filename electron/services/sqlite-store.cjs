'use strict';
/**
 * 造物统一持久化存算底座（零原生 C++ 编译依赖）：
 * - 优先探测 Node 22/24 内置 node:sqlite（DatabaseSync），开启 PRAGMA journal_mode=WAL；
 * - 若运行环境无 node:sqlite（或显式 forceFallback=true），自动无感回退到带原子临时文件锁的 JSONL/WAL 引擎；
 * - 统一 9 大核心表/集合：projects、brand_memories、character_bible、workflow_runs、
 *   workflow_checkpoints、remote_tasks、ad_metrics、design_artifacts、audit_logs；
 * - 所有 CRUD 方法同步返回（同时兼容 await 异步调用）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TABLES = Object.freeze([
  'projects',
  'brand_memories',
  'character_bible',
  'workflow_runs',
  'workflow_checkpoints',
  'remote_tasks',
  'ad_metrics',
  'design_artifacts',
  'audit_logs',
]);

const TABLE_SET = new Set(TABLES);

let cachedNodeSqlite = undefined;
function loadNodeSqlite() {
  if (cachedNodeSqlite !== undefined) return cachedNodeSqlite;
  try {
    // 仅探测 Node 内置模块，绝不引入 better-sqlite3 等原生编译依赖
    const mod = require('node:sqlite');
    if (mod && typeof mod.DatabaseSync === 'function') {
      cachedNodeSqlite = mod;
      return mod;
    }
  } catch {
    // 运行环境不支持 node:sqlite，自动回退 JSONL/WAL
  }
  cachedNodeSqlite = null;
  return null;
}

function hasNodeSqlite() {
  return Boolean(loadNodeSqlite());
}

function assertValidTable(table) {
  const name = String(table || '').trim();
  if (!TABLE_SET.has(name)) {
    throw new Error(`未知存储表名：${name}（允许：${TABLES.join(', ')}）`);
  }
  return name;
}

function nowIso() {
  return new Date().toISOString();
}

function makeRecordId(prefix = 'rec') {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function normalizeRecord(table, record = {}) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new Error(`写入 ${table} 的记录必须是普通对象`);
  }
  const ts = nowIso();
  const id = String(record.id || record.recordId || record.runId || record.taskId || makeRecordId(table.slice(0, 4)));
  const projectId = String(record.projectId || record.project_id || '');
  const scopeKey = String(record.scopeKey || record.scope_key || record.sopId || record.brand || record.channel || '');
  const status = String(record.status || '');
  const kind = String(record.kind || record.type || record.category || '');
  const createdAt = String(record.createdAt || record.created_at || ts);
  const updatedAt = String(record.updatedAt || record.updated_at || ts);
  const full = {
    ...record,
    id,
    ...(projectId ? { projectId } : {}),
    ...(scopeKey ? { scopeKey } : {}),
    ...(status ? { status } : {}),
    ...(kind ? { kind } : {}),
    createdAt,
    updatedAt,
  };
  return {
    id,
    project_id: projectId,
    scope_key: scopeKey,
    status,
    kind,
    data_json: JSON.stringify(full),
    created_at: createdAt,
    updated_at: updatedAt,
    parsed: full,
  };
}

function matchWhere(item, where = {}) {
  if (!where || typeof where !== 'object') return true;
  for (const [k, expected] of Object.entries(where)) {
    if (expected === undefined) continue;
    const actual = item[k];
    if (typeof expected === 'function') {
      if (!expected(actual, item)) return false;
    } else if (Array.isArray(expected)) {
      if (!expected.includes(actual)) return false;
    } else if (actual !== expected) {
      return false;
    }
  }
  return true;
}

function sortRecords(items, orderBy = 'updatedAt', order = 'desc') {
  const dir = String(order || 'desc').toLowerCase() === 'asc' ? 1 : -1;
  const fieldMap = {
    updated_at: 'updatedAt',
    created_at: 'createdAt',
    project_id: 'projectId',
    scope_key: 'scopeKey',
  };
  const key = fieldMap[orderBy] || orderBy || 'updatedAt';
  return items.slice().sort((a, b) => {
    const va = a?.[key] ?? '';
    const vb = b?.[key] ?? '';
    if (va < vb) return -1 * dir;
    if (va > vb) return 1 * dir;
    return 0;
  });
}

function atomicWriteFileSync(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  try {
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    // Windows 下偶发目标占用时先清理临时文件并重试一次
    try {
      fs.copyFileSync(tmpPath, filePath);
    } finally {
      try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    }
    if (err && !fs.existsSync(filePath)) throw err;
  }
}

function createSqliteBackend(dbPath, sqliteMod) {
  const isMemory = dbPath === ':memory:';
  if (!isMemory) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new sqliteMod.DatabaseSync(dbPath);
  if (!isMemory) {
    try { db.exec('PRAGMA journal_mode = WAL;'); } catch { /* ignore */ }
    try { db.exec('PRAGMA synchronous = NORMAL;'); } catch { /* ignore */ }
    try { db.exec('PRAGMA busy_timeout = 5000;'); } catch { /* ignore */ }
  }
  try { db.exec('PRAGMA foreign_keys = ON;'); } catch { /* ignore */ }

  function ensureSchema() {
    for (const tbl of TABLES) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS "${tbl}" (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL DEFAULT '',
          scope_key TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT '',
          kind TEXT NOT NULL DEFAULT '',
          data_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS "idx_${tbl}_project" ON "${tbl}" (project_id);
        CREATE INDEX IF NOT EXISTS "idx_${tbl}_status" ON "${tbl}" (status);
        CREATE INDEX IF NOT EXISTS "idx_${tbl}_scope" ON "${tbl}" (scope_key);
        CREATE INDEX IF NOT EXISTS "idx_${tbl}_updated" ON "${tbl}" (updated_at);
      `);
    }
  }
  ensureSchema();

  const stmtCache = new Map();
  function getStmt(sql) {
    let s = stmtCache.get(sql);
    if (!s) {
      s = db.prepare(sql);
      stmtCache.set(sql, s);
    }
    return s;
  }

  function parseRow(row) {
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.data_json);
      return { ...parsed, id: row.id, createdAt: parsed.createdAt || row.created_at, updatedAt: parsed.updatedAt || row.updated_at };
    } catch {
      return { id: row.id, projectId: row.project_id, scopeKey: row.scope_key, status: row.status, kind: row.kind, createdAt: row.created_at, updatedAt: row.updated_at };
    }
  }

  return {
    engine: 'sqlite',
    dbPath,
    ensureSchema,
    upsert(table, record) {
      const t = assertValidTable(table);
      const norm = normalizeRecord(t, record);
      getStmt(`
        INSERT INTO "${t}" (id, project_id, scope_key, status, kind, data_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          project_id = excluded.project_id,
          scope_key = excluded.scope_key,
          status = excluded.status,
          kind = excluded.kind,
          data_json = excluded.data_json,
          updated_at = excluded.updated_at
      `).run(norm.id, norm.project_id, norm.scope_key, norm.status, norm.kind, norm.data_json, norm.created_at, norm.updated_at);
      return norm.parsed;
    },
    get(table, id) {
      const t = assertValidTable(table);
      const key = String(id || '').trim();
      if (!key) return null;
      const row = getStmt(`SELECT * FROM "${t}" WHERE id = ? LIMIT 1`).get(key);
      return parseRow(row);
    },
    list(table, opts = {}) {
      const t = assertValidTable(table);
      const clauses = [];
      const params = [];
      if (opts.projectId !== undefined && opts.projectId !== null && opts.projectId !== '') {
        clauses.push('project_id = ?');
        params.push(String(opts.projectId));
      }
      if (opts.scopeKey !== undefined && opts.scopeKey !== null && opts.scopeKey !== '') {
        clauses.push('scope_key = ?');
        params.push(String(opts.scopeKey));
      }
      if (opts.status !== undefined && opts.status !== null && opts.status !== '') {
        clauses.push('status = ?');
        params.push(String(opts.status));
      }
      if (opts.kind !== undefined && opts.kind !== null && opts.kind !== '') {
        clauses.push('kind = ?');
        params.push(String(opts.kind));
      }
      const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const rows = getStmt(`SELECT * FROM "${t}" ${whereSql} ORDER BY updated_at DESC`).all(...params);
      let items = rows.map(parseRow).filter(Boolean);
      if (opts.where) items = items.filter((it) => matchWhere(it, opts.where));
      if (typeof opts.filter === 'function') items = items.filter(opts.filter);
      if (opts.orderBy || opts.order) items = sortRecords(items, opts.orderBy || 'updatedAt', opts.order || 'desc');
      const offset = Math.max(0, Math.floor(Number(opts.offset) || 0));
      const limit = opts.limit !== undefined ? Math.max(0, Math.floor(Number(opts.limit))) : items.length;
      return items.slice(offset, offset + limit);
    },
    delete(table, id) {
      const t = assertValidTable(table);
      const key = String(id || '').trim();
      if (!key) return { ok: false, deleted: 0 };
      const res = getStmt(`DELETE FROM "${t}" WHERE id = ?`).run(key);
      return { ok: true, deleted: Number(res?.changes || 0) };
    },
    query(tableOrSql, params = []) {
      const raw = String(tableOrSql || '').trim();
      if (TABLE_SET.has(raw)) {
        const filterOpts = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
        return this.list(raw, filterOpts);
      }
      // 仅允许 SELECT / WITH / PRAGMA 只读查询，防误操作毁库
      if (!/^(select|with|pragma)\b/i.test(raw)) {
        throw new Error('query() 仅允许表名过滤查询或 SELECT/WITH/PRAGMA 只读 SQL');
      }
      const stmt = db.prepare(raw);
      const bindArgs = Array.isArray(params) ? params : [];
      return stmt.all(...bindArgs).map((r) => (r && r.data_json ? parseRow(r) : { ...r }));
    },
    stats() {
      const counts = {};
      for (const tbl of TABLES) {
        const r = getStmt(`SELECT COUNT(*) AS cnt FROM "${tbl}"`).get();
        counts[tbl] = Number(r?.cnt || 0);
      }
      let walMode = '';
      try {
        const p = db.prepare('PRAGMA journal_mode').get();
        walMode = String(p?.journal_mode || '');
      } catch { /* ignore */ }
      return { engine: 'sqlite', dbPath, walMode, tables: counts };
    },
    close() {
      stmtCache.clear();
      try { db.close(); } catch { /* ignore */ }
    },
  };
}

function createJsonlWalBackend(baseDir) {
  fs.mkdirSync(baseDir, { recursive: true });
  const walPath = path.join(baseDir, 'store.wal.jsonl');
  const lockPath = path.join(baseDir, 'store.lock');
  const snapshotDir = path.join(baseDir, 'tables');
  fs.mkdirSync(snapshotDir, { recursive: true });

  /** @type {Map<string, Map<string, object>>} */
  const mem = new Map();
  let walOpsSinceCompact = 0;

  function withFileLock(fn) {
    const start = Date.now();
    const timeoutMs = 4000;
    let acquired = false;
    while (Date.now() - start < timeoutMs) {
      try {
        const fd = fs.openSync(lockPath, 'wx');
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: nowIso() }));
        fs.closeSync(fd);
        acquired = true;
        break;
      } catch (err) {
        if (err && err.code !== 'EEXIST') throw err;
        try {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs > 10000) {
            fs.unlinkSync(lockPath);
            continue;
          }
        } catch { /* ignore */ }
        // 短暂同步退避，避免忙等占满 CPU
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
    try {
      return fn();
    } finally {
      if (acquired) {
        try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
      }
    }
  }

  function snapshotPath(table) {
    return path.join(snapshotDir, `${table}.jsonl`);
  }

  function loadTableSnapshot(table) {
    const map = new Map();
    const fp = snapshotPath(table);
    if (!fs.existsSync(fp)) return map;
    const raw = fs.readFileSync(fp, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const obj = JSON.parse(trimmed);
        if (obj && obj.id) map.set(String(obj.id), obj);
      } catch { /* skip damaged tail line */ }
    }
    return map;
  }

  function replayWal() {
    if (!fs.existsSync(walPath)) return;
    const raw = fs.readFileSync(walPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const entry = JSON.parse(trimmed);
        if (!entry || !TABLE_SET.has(entry.table)) continue;
        const map = mem.get(entry.table);
        if (entry.op === 'upsert' && entry.record && entry.record.id) {
          map.set(String(entry.record.id), entry.record);
        } else if (entry.op === 'delete' && entry.id) {
          map.delete(String(entry.id));
        }
        walOpsSinceCompact += 1;
      } catch { /* skip damaged wal tail */ }
    }
  }

  function ensureSchema() {
    for (const tbl of TABLES) {
      if (!mem.has(tbl)) mem.set(tbl, loadTableSnapshot(tbl));
    }
    replayWal();
  }

  function persistSnapshot(table) {
    const map = mem.get(table) || new Map();
    const lines = [];
    for (const rec of map.values()) lines.push(JSON.stringify(rec));
    atomicWriteFileSync(snapshotPath(table), lines.length ? `${lines.join('\n')}\n` : '');
  }

  function appendWal(entry) {
    fs.appendFileSync(walPath, `${JSON.stringify(entry)}\n`, 'utf8');
    walOpsSinceCompact += 1;
    if (walOpsSinceCompact >= 200) {
      compact();
    }
  }

  function compact() {
    for (const tbl of TABLES) persistSnapshot(tbl);
    atomicWriteFileSync(walPath, '');
    walOpsSinceCompact = 0;
  }

  ensureSchema();

  return {
    engine: 'jsonl_wal',
    dbPath: baseDir,
    ensureSchema,
    upsert(table, record) {
      const t = assertValidTable(table);
      const norm = normalizeRecord(t, record);
      return withFileLock(() => {
        const map = mem.get(t);
        map.set(norm.id, norm.parsed);
        appendWal({ op: 'upsert', table: t, record: norm.parsed, at: nowIso() });
        persistSnapshot(t);
        return norm.parsed;
      });
    },
    get(table, id) {
      const t = assertValidTable(table);
      const key = String(id || '').trim();
      if (!key) return null;
      const map = mem.get(t);
      const found = map ? map.get(key) : null;
      return found ? { ...found } : null;
    },
    list(table, opts = {}) {
      const t = assertValidTable(table);
      const map = mem.get(t);
      let items = map ? Array.from(map.values()).map((r) => ({ ...r })) : [];
      if (opts.projectId !== undefined && opts.projectId !== null && opts.projectId !== '') {
        items = items.filter((it) => String(it.projectId || it.project_id || '') === String(opts.projectId));
      }
      if (opts.scopeKey !== undefined && opts.scopeKey !== null && opts.scopeKey !== '') {
        items = items.filter((it) => String(it.scopeKey || it.scope_key || '') === String(opts.scopeKey));
      }
      if (opts.status !== undefined && opts.status !== null && opts.status !== '') {
        items = items.filter((it) => String(it.status || '') === String(opts.status));
      }
      if (opts.kind !== undefined && opts.kind !== null && opts.kind !== '') {
        items = items.filter((it) => String(it.kind || it.type || '') === String(opts.kind));
      }
      if (opts.where) items = items.filter((it) => matchWhere(it, opts.where));
      if (typeof opts.filter === 'function') items = items.filter(opts.filter);
      items = sortRecords(items, opts.orderBy || 'updatedAt', opts.order || 'desc');
      const offset = Math.max(0, Math.floor(Number(opts.offset) || 0));
      const limit = opts.limit !== undefined ? Math.max(0, Math.floor(Number(opts.limit))) : items.length;
      return items.slice(offset, offset + limit);
    },
    delete(table, id) {
      const t = assertValidTable(table);
      const key = String(id || '').trim();
      if (!key) return { ok: false, deleted: 0 };
      return withFileLock(() => {
        const map = mem.get(t);
        const existed = map && map.delete(key) ? 1 : 0;
        if (existed) {
          appendWal({ op: 'delete', table: t, id: key, at: nowIso() });
          persistSnapshot(t);
        }
        return { ok: true, deleted: existed };
      });
    },
    query(tableOrSpec, params = {}) {
      const name = String(tableOrSpec || '').trim();
      if (TABLE_SET.has(name)) {
        const filterOpts = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
        return this.list(name, filterOpts);
      }
      throw new Error('JSONL/WAL 回退引擎不支持原生 SQL 字符串，请传入表名与结构化过滤条件对象');
    },
    stats() {
      const counts = {};
      for (const tbl of TABLES) {
        counts[tbl] = mem.get(tbl)?.size || 0;
      }
      return { engine: 'jsonl_wal', dbPath: baseDir, walMode: 'jsonl-atomic-wal', tables: counts };
    },
    close() {
      try {
        withFileLock(() => {
          compact();
        });
      } catch { /* ignore */ }
    },
  };
}

/**
 * 创建统一持久化存储实例。
 * @param {object} [options]
 * @param {string} [options.dbPath] SQLite 文件路径（默认 userData/zaowu-store.sqlite）
 * @param {string} [options.userDataDir] 应用数据目录
 * @param {boolean} [options.forceFallback] 强制使用 JSONL/WAL 原子文件回退引擎（供自测/兼容）
 */
function createSqliteStore(options = {}) {
  const userDataDir = String(options.userDataDir || path.join(process.cwd(), '.zaowu-data'));
  const targetDbPath = options.dbPath
    ? (options.dbPath === ':memory:' ? ':memory:' : path.resolve(String(options.dbPath)))
    : path.join(userDataDir, 'zaowu-store.sqlite');
  const forceFallback = options.forceFallback === true;
  const sqliteMod = forceFallback ? null : loadNodeSqlite();

  let backend;
  if (sqliteMod) {
    try {
      backend = createSqliteBackend(targetDbPath, sqliteMod);
    } catch {
      const fallbackDir = targetDbPath === ':memory:'
        ? path.join(userDataDir, 'store-jsonl-wal')
        : `${targetDbPath}.jsonl-wal`;
      backend = createJsonlWalBackend(fallbackDir);
    }
  } else {
    const fallbackDir = targetDbPath === ':memory:'
      ? path.join(userDataDir, 'store-jsonl-wal')
      : `${targetDbPath}.jsonl-wal`;
    backend = createJsonlWalBackend(fallbackDir);
  }

  function appendAudit(entry = {}) {
    return backend.upsert('audit_logs', {
      id: entry.id || makeRecordId('aud'),
      projectId: entry.projectId || '',
      scopeKey: entry.scopeKey || entry.action || '',
      kind: entry.kind || entry.action || 'event',
      status: entry.status || 'ok',
      actor: entry.actor || 'system',
      action: entry.action || '',
      target: entry.target || '',
      detail: entry.detail || {},
      at: entry.at || nowIso(),
    });
  }

  return {
    engine: backend.engine,
    dbPath: backend.dbPath,
    tables: TABLES,
    ensureSchema: () => backend.ensureSchema(),
    upsert: (table, record) => backend.upsert(table, record),
    get: (table, id) => backend.get(table, id),
    list: (table, opts) => backend.list(table, opts),
    delete: (table, id) => backend.delete(table, id),
    query: (tableOrSql, params) => backend.query(tableOrSql, params),
    appendAudit,
    stats: () => backend.stats(),
    close: () => backend.close(),
  };
}

module.exports = {
  TABLES,
  hasNodeSqlite,
  createSqliteStore,
};
