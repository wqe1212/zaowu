'use strict';
/**
 * U401 批量出片串行队列引擎：
 * - 完整 RFC4180 CSV 解析（支持引号、逗号、单元格内换行、UTF-8 BOM 与 GBK 解码）
 * - 表头同时兼容表单字段键名（key）与中文显示名（label）
 * - 严格串行队列执行（一行跑完再跑下一行，严禁并发），目录按 U202 规则带行号
 * - 支持 reviewPolicy（'manual' 逐条审 | 'auto' 全部自动放行）、中途 cancel、仅重试失败行（failedOnly）
 * - 结束或中止时写出 UTF-8 BOM 的 素材清单.csv
 */
const fs = require('fs');
const path = require('path');
const { resolveOutputDir } = require('./output-paths.cjs');

let contextIngest = null;
try {
  contextIngest = require('./context-ingest.cjs');
} catch {
  contextIngest = null;
}

function decodeCsvBuffer(buf) {
  if (contextIngest && typeof contextIngest.decodeTextBuffer === 'function') {
    return contextIngest.decodeTextBuffer(buf);
  }
  return Buffer.from(buf).toString('utf8');
}

/**
 * 严格按 RFC4180 解析 CSV/TSV 文本为二维字符串数组（保留引号内逗号与换行，剥离 UTF-8 BOM）。
 */
function parseCsvMatrix(rawText) {
  const clean = String(rawText || '').replace(/^\uFEFF/, '');
  if (!clean.trim()) return [];

  // 探测分隔符：只看首行未加引号的部分
  let firstLineNoQuote = '';
  let inQ = false;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch === '"') inQ = !inQ;
    else if ((ch === '\n' || ch === '\r') && !inQ) break;
    else if (!inQ) firstLineNoQuote += ch;
  }
  const delimiter = firstLineNoQuote.includes('\t') && !firstLineNoQuote.includes(',') ? '\t' : ',';

  const matrix = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"' && cell === '') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      if (row.some((c) => c !== '')) matrix.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c !== '')) matrix.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell !== '' || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c !== '')) matrix.push(row);
  }
  return matrix;
}

function normalizeHeaderToken(text) {
  return String(text || '')
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function defaultInputValue(field) {
  if (!field || typeof field !== 'object') return '';
  if (field.defaultValue !== undefined && field.defaultValue !== null && field.defaultValue !== '') {
    return field.defaultValue;
  }
  if (field.type === 'select' && Array.isArray(field.options) && field.options.length > 0) {
    return field.options[0];
  }
  return '';
}

function matchHeaderToInput(header, inputDefs, usedKeys) {
  const raw = String(header || '').replace(/^\uFEFF/, '').trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  const norm = normalizeHeaderToken(raw);

  // 1. 精确匹配 key 或 label
  for (const field of inputDefs) {
    if (usedKeys.has(field.key)) continue;
    if (field.key === raw || field.key.toLowerCase() === lower || String(field.label || '').trim() === raw) {
      return { field, matchBy: field.key.toLowerCase() === lower ? 'key' : 'label' };
    }
  }
  // 2. 去括号及空格后的 label 匹配
  for (const field of inputDefs) {
    if (usedKeys.has(field.key)) continue;
    const fNorm = normalizeHeaderToken(field.label);
    if (fNorm && norm && (fNorm === norm || fNorm.startsWith(norm) || norm.startsWith(fNorm))) {
      return { field, matchBy: 'label_fuzzy' };
    }
  }
  return null;
}

/**
 * 预览并校验批量 CSV。
 */
function previewBatchCsv({ csvPath = '', csvText = '', sop = {} } = {}) {
  let sourceText = typeof csvText === 'string' ? csvText : '';
  let resolvedCsvPath = '';
  if (!sourceText && csvPath) {
    resolvedCsvPath = path.resolve(String(csvPath).trim());
    if (!fs.existsSync(resolvedCsvPath)) {
      return {
        ok: false,
        canStart: false,
        error: `找不到批量表格文件：${resolvedCsvPath}`,
        headers: [],
        columnMappings: [],
        unmappedColumns: [],
        missingRequiredFields: [],
        totalRows: 0,
        validRows: 0,
        invalidRows: 0,
        rows: [],
      };
    }
    sourceText = decodeCsvBuffer(fs.readFileSync(resolvedCsvPath));
  }

  const matrix = parseCsvMatrix(sourceText);
  if (matrix.length < 2) {
    return {
      ok: false,
      canStart: false,
      error: matrix.length === 0 ? 'CSV 内容为空，请检查表格文件。' : 'CSV 只有表头，没有待执行的数据行。',
      csvPath: resolvedCsvPath,
      headers: matrix[0] || [],
      columnMappings: [],
      unmappedColumns: [],
      missingRequiredFields: [],
      totalRows: 0,
      validRows: 0,
      invalidRows: 0,
      rows: [],
    };
  }

  const headers = matrix[0];
  const inputDefs = Array.isArray(sop?.inputs) ? sop.inputs : [];
  const usedKeys = new Set();
  const columnMappings = [];
  const unmappedColumns = [];

  headers.forEach((header, colIndex) => {
    const matched = matchHeaderToInput(header, inputDefs, usedKeys);
    if (matched) {
      usedKeys.add(matched.field.key);
      columnMappings.push({
        colIndex,
        header,
        fieldKey: matched.field.key,
        fieldLabel: matched.field.label || matched.field.key,
        required: Boolean(matched.field.required),
        matchBy: matched.matchBy,
      });
    } else {
      unmappedColumns.push({ colIndex, header });
    }
  });

  const missingRequiredFields = inputDefs
    .filter((f) => f.required && !usedKeys.has(f.key) && defaultInputValue(f) === '')
    .map((f) => ({ key: f.key, label: f.label || f.key }));

  const rows = [];
  let validRows = 0;
  let invalidRows = 0;

  for (let r = 1; r < matrix.length; r += 1) {
    const cols = matrix[r];
    const rowIndex = r;
    const rawRow = {};
    headers.forEach((h, idx) => {
      rawRow[h] = cols[idx] !== undefined ? cols[idx] : '';
    });

    const inputs = {};
    for (const f of inputDefs) {
      inputs[f.key] = defaultInputValue(f);
    }
    for (const m of columnMappings) {
      const cellVal = cols[m.colIndex] !== undefined ? String(cols[m.colIndex]).trim() : '';
      if (cellVal !== '') {
        inputs[m.fieldKey] = cellVal;
      } else {
        // 如果 CSV 显式给了这一列但该行留空，对于必填项不允许用默认值静默糊弄
        const fieldDef = inputDefs.find((f) => f.key === m.fieldKey);
        if (fieldDef?.required) {
          inputs[m.fieldKey] = '';
        }
      }
    }

    const errors = [];
    const warnings = [];
    for (const f of inputDefs) {
      const val = String(inputs[f.key] ?? '').trim();
      if (f.required && !val) {
        errors.push(`缺少必填字段「${f.label || f.key}」`);
      }
    }
    if (inputDefs.length === 0) {
      // 无表单定义时直接使用原始表头键值
      Object.assign(inputs, rawRow);
    }

    const valid = errors.length === 0;
    if (valid) validRows += 1;
    else invalidRows += 1;

    rows.push({
      rowIndex,
      inputs,
      rawRow,
      valid,
      errors,
      warnings,
    });
  }

  return {
    ok: true,
    canStart: rows.length > 0 && invalidRows === 0,
    csvPath: resolvedCsvPath,
    headers,
    columnMappings,
    unmappedColumns,
    missingRequiredFields,
    totalRows: rows.length,
    validRows,
    invalidRows,
    rows,
  };
}

function escapeCsvCell(val) {
  const str = String(val ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function detectPlaceholderFromResult(res) {
  if (!res || typeof res !== 'object') return false;
  if (res.hasPlaceholder === true || res._placeholder === true) return true;
  if (res.modeUsed === 'local_render') return true;
  if (Array.isArray(res.localTextNodes) && res.localTextNodes.length > 0) return true;
  if (Array.isArray(res.placeholderNodes) && res.placeholderNodes.length > 0) return true;
  if (res.context && typeof res.context === 'object') {
    for (const [k, v] of Object.entries(res.context)) {
      if (k === 'inputs' || !v || typeof v !== 'object') continue;
      if (v._placeholder === true) return true;
      if (Array.isArray(v.shotAssets) && v.shotAssets.some((s) => s && (s.isPlaceholder || s._placeholder))) {
        return true;
      }
    }
  }
  return false;
}

function extractMp4FromResult(res) {
  if (!res || typeof res !== 'object') return '';
  if (typeof res.mp4Path === 'string' && res.mp4Path.trim()) return res.mp4Path.trim();
  if (res.context && typeof res.context === 'object') {
    const values = Object.values(res.context).reverse();
    for (const v of values) {
      if (v && typeof v === 'object' && typeof v.mp4Path === 'string' && v.mp4Path.trim()) {
        return v.mp4Path.trim();
      }
    }
  }
  return '';
}

function writeManifestCsv(manifestPath, records, inputFields = []) {
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  const fieldDefs = Array.isArray(inputFields) && inputFields.length > 0
    ? inputFields.map((f) => ({ key: f.key, label: f.label || f.key }))
    : Array.from(new Set(records.flatMap((r) => Object.keys(r.inputs || {})))).map((k) => ({ key: k, label: k }));

  const headerRow = [
    '行号',
    ...fieldDefs.map((f) => f.label),
    '成片路径',
    '输出目录',
    '状态',
    '失败原因',
    '是否含占位内容',
    '运行编号',
  ];

  const statusText = {
    completed: '成功',
    failed: '失败',
    cancelled: '已中止',
    skipped: '未执行',
    running: '运行中',
    pending: '待执行',
  };

  const lines = [headerRow.map(escapeCsvCell).join(',')];
  for (const rec of records) {
    const cells = [
      rec.rowIndex,
      ...fieldDefs.map((f) => (rec.inputs && rec.inputs[f.key] !== undefined ? rec.inputs[f.key] : '')),
      rec.mp4Path || '',
      rec.outputDir || '',
      statusText[rec.status] || rec.status || '',
      rec.error || '',
      rec.hasPlaceholder ? '是' : '否',
      rec.runId || '',
    ];
    lines.push(cells.map(escapeCsvCell).join(','));
  }

  const content = `\uFEFF${lines.join('\r\n')}\r\n`;
  const tmpPath = `${manifestPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  try {
    fs.renameSync(tmpPath, manifestPath);
  } catch {
    fs.writeFileSync(manifestPath, content, 'utf8');
    try { fs.unlinkSync(tmpPath); } catch {}
  }
  return manifestPath;
}

/**
 * 启动一次严格串行的批量出片任务。
 */
function startBatchRun({
  batchId = `batch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
  sop = {},
  rows = null,
  csvPath = '',
  csvText = '',
  outputBaseDir = '',
  sessionId = '',
  projectId = '',
  reviewPolicy = 'manual',
  failedOnly = false,
  previousRecords = [],
  runRowFn,
  onEvent = () => {},
} = {}) {
  if (typeof runRowFn !== 'function') {
    throw new Error('批量执行引擎缺少 runRowFn 回调。');
  }

  let normalizedRows = [];
  if (Array.isArray(rows) && rows.length > 0) {
    normalizedRows = rows.map((r, idx) => ({
      rowIndex: Number(r.rowIndex) || idx + 1,
      inputs: r.inputs && typeof r.inputs === 'object' ? { ...r.inputs } : { ...r },
      valid: r.valid !== false,
      errors: Array.isArray(r.errors) ? r.errors : [],
    }));
  } else {
    const preview = previewBatchCsv({ csvPath, csvText, sop });
    if (!preview.ok) {
      throw new Error(preview.error || '批量 CSV 解析失败。');
    }
    if (!preview.canStart) {
      throw new Error(`CSV 存在 ${preview.invalidRows} 行缺失必填字段，请修正后再启动批量出片。`);
    }
    normalizedRows = preview.rows;
  }

  const invalid = normalizedRows.filter((r) => r.valid === false);
  if (invalid.length > 0) {
    throw new Error(`批量队列包含 ${invalid.length} 条校验未通过的数据行，已禁止启动。`);
  }

  const safePolicy = reviewPolicy === 'auto' ? 'auto' : 'manual';
  const batchDir = resolveOutputDir({ baseDir: outputBaseDir, sessionId, runId: batchId });
  fs.mkdirSync(batchDir, { recursive: true });
  const manifestPath = path.join(batchDir, '素材清单.csv');
  const inputFields = Array.isArray(sop?.inputs) ? sop.inputs : [];

  const prevMap = new Map();
  for (const prev of Array.isArray(previousRecords) ? previousRecords : []) {
    if (prev && prev.rowIndex !== undefined) {
      prevMap.set(Number(prev.rowIndex), prev);
    }
  }

  const records = normalizedRows.map((row) => {
    const prev = prevMap.get(row.rowIndex);
    if (failedOnly && prev && prev.status === 'completed') {
      return {
        ...prev,
        rowIndex: row.rowIndex,
        inputs: { ...row.inputs },
        status: 'completed',
      };
    }
    const rowRunId = `${batchId}-row-${row.rowIndex}`;
    return {
      rowIndex: row.rowIndex,
      runId: rowRunId,
      inputs: { ...row.inputs },
      outputDir: resolveOutputDir({ baseDir: outputBaseDir, sessionId, runId: rowRunId }),
      mp4Path: '',
      status: 'pending',
      error: '',
      hasPlaceholder: false,
      startedAt: '',
      endedAt: '',
    };
  });

  let status = 'running';
  let cancelled = false;
  let activeRowIndex = -1;
  let activeRowHandle = null;
  let activeAbort = null;
  const startedAt = new Date().toISOString();
  let endedAt = '';

  const getSnapshot = () => {
    const completedCount = records.filter((r) => r.status === 'completed').length;
    const failedCount = records.filter((r) => r.status === 'failed').length;
    const cancelledCount = records.filter((r) => r.status === 'cancelled').length;
    const pendingCount = records.filter((r) => r.status === 'pending' || r.status === 'running').length;
    return {
      batchId,
      sessionId,
      projectId,
      sopId: sop?.meta?.id || '',
      sopName: sop?.meta?.name || '',
      reviewPolicy: safePolicy,
      status,
      batchDir,
      manifestPath,
      totalRows: records.length,
      completedCount,
      failedCount,
      cancelledCount,
      pendingCount,
      activeRowIndex,
      startedAt,
      endedAt,
      records: records.map((r) => ({ ...r, inputs: { ...r.inputs } })),
    };
  };

  const emit = (type, extra = {}) => {
    try {
      onEvent({
        batchId,
        sessionId,
        projectId,
        type,
        snapshot: getSnapshot(),
        ...extra,
      });
    } catch {
      // 防止监听器报错中断主队列
    }
  };

  const cancel = () => {
    if (cancelled || status === 'completed' || status === 'cancelled') return false;
    cancelled = true;
    status = 'cancelling';
    try {
      if (activeAbort) activeAbort.abort(new Error('用户已中止批量队列。'));
    } catch {}
    try {
      if (activeRowHandle && typeof activeRowHandle.cancel === 'function') {
        activeRowHandle.cancel();
      }
    } catch {}
    return true;
  };

  const promise = (async () => {
    emit('batch:started');
    writeManifestCsv(manifestPath, records, inputFields);

    for (let idx = 0; idx < records.length; idx += 1) {
      const rec = records[idx];
      if (rec.status === 'completed') {
        continue;
      }
      if (cancelled) {
        rec.status = 'skipped';
        continue;
      }

      activeRowIndex = rec.rowIndex;
      rec.status = 'running';
      rec.error = '';
      rec.startedAt = new Date().toISOString();
      fs.mkdirSync(rec.outputDir, { recursive: true });
      emit('batch:row_started', { rowIndex: rec.rowIndex, runId: rec.runId, outputDir: rec.outputDir });

      activeAbort = new AbortController();
      let rowResult = null;
      let rowError = '';
      try {
        const handleOrPromise = runRowFn({
          batchId,
          rowIndex: rec.rowIndex,
          runId: rec.runId,
          sop,
          inputs: { ...rec.inputs },
          sessionId,
          projectId,
          outputDir: rec.outputDir,
          reviewPolicy: safePolicy,
          signal: activeAbort.signal,
          onRowEvent: (rowEv) => {
            if (rowEv?.type === 'node:waiting_review' && safePolicy === 'manual') {
              emit('batch:row_waiting_review', {
                rowIndex: rec.rowIndex,
                runId: rec.runId,
                nodeId: rowEv.nodeId || '',
                nodeTitle: rowEv.nodeTitle || '',
              });
            }
          },
        });
        if (handleOrPromise && typeof handleOrPromise.then === 'function') {
          activeRowHandle = null;
          rowResult = await handleOrPromise;
        } else if (handleOrPromise && handleOrPromise.promise && typeof handleOrPromise.promise.then === 'function') {
          activeRowHandle = handleOrPromise;
          rowResult = await handleOrPromise.promise;
        } else {
          activeRowHandle = null;
          rowResult = handleOrPromise;
        }
      } catch (err) {
        rowError = err?.message || '批量行执行异常';
      } finally {
        activeRowHandle = null;
        activeAbort = null;
      }

      rec.endedAt = new Date().toISOString();
      if (cancelled || rowResult?.cancelled) {
        rec.status = 'cancelled';
        rec.error = rowError || '用户已中止批量队列';
        rec.hasPlaceholder = detectPlaceholderFromResult(rowResult);
        emit('batch:row_cancelled', { rowIndex: rec.rowIndex, runId: rec.runId });
        writeManifestCsv(manifestPath, records, inputFields);
        break;
      }

      const ok = !rowError && rowResult?.ok !== false;
      rec.hasPlaceholder = detectPlaceholderFromResult(rowResult);
      if (ok) {
        rec.status = 'completed';
        rec.mp4Path = extractMp4FromResult(rowResult);
        rec.outputDir = rowResult?.projectOutDir || rowResult?.outputDir || rec.outputDir;
        rec.error = '';
        emit('batch:row_completed', {
          rowIndex: rec.rowIndex,
          runId: rec.runId,
          mp4Path: rec.mp4Path,
          outputDir: rec.outputDir,
          hasPlaceholder: rec.hasPlaceholder,
        });
      } else {
        rec.status = 'failed';
        rec.error = rowError || rowResult?.error || '该行执行失败';
        emit('batch:row_failed', {
          rowIndex: rec.rowIndex,
          runId: rec.runId,
          error: rec.error,
        });
      }
      writeManifestCsv(manifestPath, records, inputFields);
    }

    if (cancelled) {
      for (const rec of records) {
        if (rec.status === 'pending') rec.status = 'skipped';
      }
      status = 'cancelled';
    } else {
      status = 'completed';
    }
    activeRowIndex = -1;
    endedAt = new Date().toISOString();
    writeManifestCsv(manifestPath, records, inputFields);

    const finalSnap = getSnapshot();
    emit(cancelled ? 'batch:cancelled' : 'batch:completed', { manifestPath });
    return finalSnap;
  })();

  return {
    batchId,
    batchDir,
    manifestPath,
    promise,
    cancel,
    getSnapshot,
  };
}

/**
 * 主进程批量队列状态容器：支持按 batchId 查询、取消与只重试失败行。
 */
function createBatchManager() {
  const batches = new Map();
  let latestBatchId = '';

  const start = (opts) => {
    let previousRecords = opts.previousRecords || [];
    let inheritedRows = opts.rows;
    if (opts.failedOnly && opts.previousBatchId && batches.has(opts.previousBatchId)) {
      const prev = batches.get(opts.previousBatchId).getSnapshot();
      previousRecords = prev.records;
      if (!inheritedRows && !opts.csvPath && !opts.csvText) {
        inheritedRows = prev.records.map((r) => ({ rowIndex: r.rowIndex, inputs: r.inputs, valid: true }));
      }
    }
    const runner = startBatchRun({
      ...opts,
      rows: inheritedRows,
      previousRecords,
    });
    batches.set(runner.batchId, runner);
    latestBatchId = runner.batchId;
    return runner;
  };

  const cancel = (batchId = '') => {
    const id = batchId || latestBatchId;
    const target = id ? batches.get(id) : null;
    if (!target) return { ok: false, error: '未找到运行中的批量队列。' };
    const cancelled = target.cancel();
    return { ok: cancelled, batchId: id, snapshot: target.getSnapshot() };
  };

  const getStatus = (batchId = '') => {
    const id = batchId || latestBatchId;
    const target = id ? batches.get(id) : null;
    if (!target) return { ok: false, exists: false, snapshot: null };
    return { ok: true, exists: true, snapshot: target.getSnapshot() };
  };

  const cancelAll = () => {
    for (const runner of batches.values()) {
      try { runner.cancel(); } catch {}
    }
  };

  return {
    start,
    cancel,
    getStatus,
    cancelAll,
  };
}

module.exports = {
  parseCsvMatrix,
  previewBatchCsv,
  writeManifestCsv,
  detectPlaceholderFromResult,
  startBatchRun,
  createBatchManager,
};
