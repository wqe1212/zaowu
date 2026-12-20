'use strict';
/**
 * 全维度轻量化外部资料接入引擎（M5.3）：
 * 支持：本地 Word(.docx) / PowerPoint(.pptx) / Excel(.xlsx) / PDF / MD / CSV / JSON、
 *       网页正文 + 真实屏幕截图、GitHub 仓库（README/Release/目录）、
 *       飞书云文档（自建应用 OpenAPI + 公开链接双模）、Notion/语雀，
 *       以及可扩展的第三方数据源插件适配器。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
// 启动段瘦身（工单 47）：JSZip 延后到解析文档时再加载。
let __zwJSZip = null;
function loadJSZip() {
  if (!__zwJSZip) __zwJSZip = require('jszip');
  return __zwJSZip;
}

const customAdapters = [];

function registerIngestAdapter(adapter) {
  if (!adapter || typeof adapter.match !== 'function' || typeof adapter.ingest !== 'function') {
    throw new Error('自定义资料适配器必须包含 match(target) 与 ingest(target, options) 方法。');
  }
  const idx = customAdapters.findIndex((a) => a.id && a.id === adapter.id);
  if (idx >= 0) customAdapters[idx] = adapter;
  else customAdapters.push(adapter);
}

function decodeXmlEntities(xml) {
  return String(xml || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function stripTagsPreserveLines(xml, breakTagRe) {
  return decodeXmlEntities(
    String(xml || '')
      .replace(breakTagRe, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .split(/\r?\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .join('\n');
}

async function parseDocxBuffer(buf) {
  const zip = await loadJSZip().loadAsync(buf);
  const docFile = zip.file('word/document.xml');
  if (!docFile) throw new Error('无效的 Word (.docx) 文件：缺少 word/document.xml。');
  const xml = await docFile.async('string');
  const text = stripTagsPreserveLines(xml, /<\/w:p>|<w:br[^>]*\/?>/gi);
  return { kind: 'docx', text, fullLength: text.length };
}

async function parsePptxBuffer(buf) {
  const zip = await loadJSZip().loadAsync(buf);
  const slideNames = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n))
    .sort((a, b) => {
      const na = parseInt(/slide(\d+)\.xml/i.exec(a)?.[1] || '0', 10);
      const nb = parseInt(/slide(\d+)\.xml/i.exec(b)?.[1] || '0', 10);
      return na - nb;
    });
  if (slideNames.length === 0) throw new Error('无效的 PPT (.pptx) 文件：未发现幻灯片页面。');

  const slides = [];
  for (let i = 0; i < slideNames.length; i++) {
    const slideXml = await zip.file(slideNames[i]).async('string');
    const slideText = stripTagsPreserveLines(slideXml, /<\/a:p>|<a:br[^>]*\/?>/gi);
    const num = /slide(\d+)\.xml/i.exec(slideNames[i])?.[1] || String(i + 1);
    const noteFile = zip.file(`ppt/notesSlides/notesSlide${num}.xml`);
    let notes = '';
    if (noteFile) {
      notes = stripTagsPreserveLines(await noteFile.async('string'), /<\/a:p>/gi);
    }
    slides.push(`【第 ${num} 页】\n${slideText || '（纯图或空页）'}${notes ? `\n[演讲备注] ${notes}` : ''}`);
  }
  const full = slides.join('\n\n');
  return { kind: 'pptx', slideCount: slides.length, text: full, fullLength: full.length };
}

function colLettersToIndex(letters) {
  let idx = 0;
  const upper = String(letters || '').toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    const code = upper.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      idx = idx * 26 + (code - 64);
    }
  }
  return idx > 0 ? idx - 1 : -1;
}

/** RFC4180 兼容的 CSV/TSV 解析器（支持 BOM、引号逗号、双引号转义与引号内换行） */
function parseDelimitedTable(rawText, delimiter = ',') {
  const input = String(rawText || '').replace(/^\uFEFF/, '');
  if (!input.trim()) return { headers: [], rows: [] };
  const sep = delimiter === '\t' ? '\t' : ',';
  const records = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === sep) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && input[i + 1] === '\n') i += 1;
      row.push(field.trim());
      field = '';
      if (row.some((cell) => cell !== '')) records.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell !== '')) records.push(row);

  if (records.length === 0) return { headers: [], rows: [] };
  const maxCols = records.reduce((m, r) => Math.max(m, r.length), 0);
  const rawHeaders = records[0];
  const headers = [];
  const used = new Set();
  for (let c = 0; c < maxCols; c++) {
    let name = String(rawHeaders[c] || '').trim() || `col_${c + 1}`;
    if (used.has(name)) name = `${name}_${c + 1}`;
    used.add(name);
    headers.push(name);
  }
  const rows = records.slice(1).map((r) => {
    const normalized = new Array(maxCols);
    for (let c = 0; c < maxCols; c++) {
      normalized[c] = r[c] !== undefined ? String(r[c]).trim() : '';
    }
    return normalized;
  });
  return { headers, rows };
}

function parseNumericCell(val) {
  const s = String(val ?? '').trim();
  if (!s) return null;
  const cleaned = s.replace(/,/g, '');
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function roundStat(num) {
  if (!Number.isFinite(num)) return 0;
  return Number(num.toFixed(4));
}

/** 对表格全量行构建统计摘要：总行数、列类型推断、数值列 sum/avg/min/max、文本列 Top-10 高频值与抽样行 */
function buildTableSummary(headers = [], rows = [], { sheetName = '' } = {}) {
  const totalRows = rows.length;
  const totalColumns = headers.length;
  const columns = headers.map((colName, colIdx) => {
    let nonEmptyCount = 0;
    let emptyCount = 0;
    let numericCount = 0;
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;
    const freqMap = new Map();

    for (let r = 0; r < totalRows; r++) {
      const raw = rows[r]?.[colIdx];
      const str = raw !== undefined && raw !== null ? String(raw).trim() : '';
      if (!str) {
        emptyCount += 1;
        continue;
      }
      nonEmptyCount += 1;
      const num = parseNumericCell(str);
      if (num !== null) {
        numericCount += 1;
        sum += num;
        if (num < min) min = num;
        if (num > max) max = num;
      }
      freqMap.set(str, (freqMap.get(str) || 0) + 1);
    }

    if (nonEmptyCount === 0) {
      return { name: colName, type: 'empty', nonEmptyCount: 0, emptyCount };
    }

    const isNumeric = numericCount > 0 && (numericCount / nonEmptyCount) >= 0.8;
    if (isNumeric) {
      return {
        name: colName,
        type: 'number',
        nonEmptyCount,
        emptyCount,
        sum: roundStat(sum),
        avg: roundStat(sum / numericCount),
        min: roundStat(min),
        max: roundStat(max),
      };
    }

    const topValues = Array.from(freqMap.entries())
      .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
      .slice(0, 10)
      .map(([value, count]) => ({ value, count }));

    return {
      name: colName,
      type: 'text',
      nonEmptyCount,
      emptyCount,
      uniqueCount: freqMap.size,
      topValues,
    };
  });

  const sampleIndices = [];
  const pushIdx = (idx) => {
    if (idx >= 0 && idx < totalRows && !sampleIndices.includes(idx)) sampleIndices.push(idx);
  };
  pushIdx(0);
  pushIdx(1);
  pushIdx(2);
  if (totalRows > 5) pushIdx(Math.floor(totalRows / 2));
  if (totalRows > 3) pushIdx(totalRows - 1);

  const sampleRows = sampleIndices.map((idx) => {
    const obj = {};
    for (let c = 0; c < totalColumns; c++) {
      obj[headers[c]] = rows[idx]?.[c] ?? '';
    }
    return obj;
  });

  const colLines = columns.map((col) => {
    if (col.type === 'number') {
      return `- ${col.name} [数值]: sum=${col.sum}, avg=${col.avg}, min=${col.min}, max=${col.max}（非空 ${col.nonEmptyCount}）`;
    }
    if (col.type === 'text') {
      const topStr = (col.topValues || []).slice(0, 5).map((item) => `${item.value}(${item.count})`).join('、');
      return `- ${col.name} [文本]: 唯一值 ${col.uniqueCount}，高频值 ${topStr}`;
    }
    return `- ${col.name} [空列]`;
  });

  const titlePrefix = sheetName ? `【工作表 ${sheetName} 全表统计摘要】` : '【表格全表统计摘要】';
  const summaryText = [
    `${titlePrefix} 总数据行数：${totalRows}，列数：${totalColumns}`,
    colLines.length > 0 ? colLines.join('\n') : '',
  ].filter(Boolean).join('\n');

  return {
    ...(sheetName ? { sheetName } : {}),
    totalRows,
    totalColumns,
    headers,
    columns,
    sampleRows,
    summaryText,
  };
}

async function parseXlsxBuffer(buf) {
  const zip = await loadJSZip().loadAsync(buf);
  const sharedFile = zip.file('xl/sharedStrings.xml');
  const shared = [];
  if (sharedFile) {
    const ssXml = await sharedFile.async('string');
    const siMatches = ssXml.match(/<si>[\s\S]*?<\/si>/g) || [];
    for (const si of siMatches) {
      shared.push(stripTagsPreserveLines(si, /<\/t>/gi).replace(/\n+/g, ''));
    }
  }
  const sheetNames = Object.keys(zip.files)
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n))
    .sort((a, b) => {
      const na = parseInt(/sheet(\d+)\.xml/i.exec(a)?.[1] || '0', 10);
      const nb = parseInt(/sheet(\d+)\.xml/i.exec(b)?.[1] || '0', 10);
      return na - nb;
    });
  if (sheetNames.length === 0) throw new Error('无效的 Excel (.xlsx) 文件：缺少工作表。');

  const sheetsText = [];
  const sheetSummaries = [];
  for (let i = 0; i < sheetNames.length && i < 5; i++) {
    const xml = await zip.file(sheetNames[i]).async('string');
    const rowBlocks = xml.match(/<row[^>]*>[\s\S]*?<\/row>/g) || [];
    const parsedRows = [];
    for (const rowXml of rowBlocks.slice(0, 50000)) {
      const cells = rowXml.match(/<c\b[^>]*>[\s\S]*?<\/c>/g) || [];
      const rowVals = [];
      for (const c of cells) {
        const refMatch = /\br=["']([A-Za-z]+)\d+["']/.exec(c);
        const colIdx = refMatch ? colLettersToIndex(refMatch[1]) : -1;
        const isShared = /\bt=["']s["']/.test(c);
        const isInline = /\bt=["']inlineStr["']/.test(c);
        let valText = '';
        if (isInline) {
          valText = stripTagsPreserveLines(c, /<\/t>/gi).replace(/\n+/g, ' ');
        } else {
          const val = /<v>([\s\S]*?)<\/v>/.exec(c)?.[1] || '';
          valText = isShared ? (shared[Number(val)] ?? val) : decodeXmlEntities(val);
        }
        if (colIdx >= 0) {
          while (rowVals.length < colIdx) rowVals.push('');
          rowVals[colIdx] = valText;
        } else {
          rowVals.push(valText);
        }
      }
      if (rowVals.some(Boolean)) parsedRows.push(rowVals);
    }

    const maxCols = parsedRows.reduce((m, r) => Math.max(m, r.length), 0);
    const headers = parsedRows.length > 0
      ? Array.from({ length: maxCols }, (_x, ci) => String(parsedRows[0][ci] || '').trim() || `col_${ci + 1}`)
      : [];
    const dataRows = parsedRows.slice(1).map((r) => Array.from({ length: maxCols }, (_x, ci) => String(r[ci] ?? '').trim()));
    const sheetSummary = buildTableSummary(headers, dataRows, { sheetName: `Sheet${i + 1}` });
    sheetSummaries.push(sheetSummary);

    const previewLines = parsedRows.slice(0, 80).map((r) => r.join(' | '));
    sheetsText.push(`【工作表 ${i + 1}】\n${sheetSummary.summaryText}\n${previewLines.join('\n')}`);
  }
  const full = sheetsText.join('\n\n');
  const primarySummary = sheetSummaries[0] || buildTableSummary([], []);
  const summary = sheetSummaries.length > 1
    ? { ...primarySummary, sheets: sheetSummaries }
    : primarySummary;
  return { kind: 'xlsx', text: full, fullLength: full.length, summary };
}

/** 文本解码：优先 UTF-8；不是合法 UTF-8 时按 GB18030 解码（中文 Windows 上 Excel 导出的 CSV、记事本存的 ANSI 文本都是 GBK） */
function decodeTextBuffer(buf) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('gb18030').decode(buf);
  }
}

const SCANNED_PDF_WARNING = '该 PDF 为扫描件或加密流，无法直接提取正文';

function decodePdfLiteralString(rawStr) {
  const bytes = [];
  for (let i = 0; i < rawStr.length; i++) {
    const ch = rawStr[i];
    if (ch === '\\' && i + 1 < rawStr.length) {
      const next = rawStr[i + 1];
      if (next === 'n') { bytes.push(10); i += 1; continue; }
      if (next === 'r') { bytes.push(13); i += 1; continue; }
      if (next === 't') { bytes.push(9); i += 1; continue; }
      if (next === 'b') { bytes.push(8); i += 1; continue; }
      if (next === 'f') { bytes.push(12); i += 1; continue; }
      if (next === '(' || next === ')' || next === '\\') { bytes.push(next.charCodeAt(0)); i += 1; continue; }
      if (next === '\r' || next === '\n') {
        if (next === '\r' && rawStr[i + 2] === '\n') i += 2;
        else i += 1;
        continue;
      }
      if (/[0-7]/.test(next)) {
        const oct = rawStr.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)[0];
        bytes.push(parseInt(oct, 8) & 0xff);
        i += oct.length;
        continue;
      }
    }
    bytes.push(rawStr.charCodeAt(i) & 0xff);
  }
  const b = Buffer.from(bytes);
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
    let out = '';
    for (let j = 2; j + 1 < b.length; j += 2) {
      out += String.fromCharCode((b[j] << 8) | b[j + 1]);
    }
    return out;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return b.toString('latin1');
  }
}

function decodePdfHexString(hexStr) {
  const clean = String(hexStr || '').replace(/\s+/g, '');
  if (!clean || !/^[0-9a-fA-F]+$/.test(clean)) return '';
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const b = Buffer.from(padded, 'hex');
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
    let out = '';
    for (let j = 2; j + 1 < b.length; j += 2) {
      out += String.fromCharCode((b[j] << 8) | b[j + 1]);
    }
    return out;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return b.toString('latin1');
  }
}

function extractPdfStringsFromOperators(contentStr) {
  const chunks = [];
  const str = String(contentStr || '');
  // 1. 提取 [...] TJ 数组操作符中的文本
  const tjArrayRe = /\[([\s\S]*?)\]\s*TJ/g;
  let arrMatch;
  while ((arrMatch = tjArrayRe.exec(str)) !== null) {
    const inner = arrMatch[1];
    let piece = '';
    const tokenRe = /\(((?:\\.|[^()\\])*)\)|<([0-9a-fA-F\s]+)>/g;
    let tok;
    while ((tok = tokenRe.exec(inner)) !== null) {
      if (tok[1] !== undefined) piece += decodePdfLiteralString(tok[1]);
      else if (tok[2] !== undefined) piece += decodePdfHexString(tok[2]);
    }
    if (piece.trim()) chunks.push(piece.trim());
  }
  // 2. 提取 (...) Tj / ' / " 及 <...> Tj 单段文本操作符
  const singleRe = /(?:\(((?:\\.|[^()\\])*)\)|<([0-9a-fA-F\s]+)>)\s*(?:Tj|'|")/g;
  let m;
  while ((m = singleRe.exec(str)) !== null) {
    const decoded = m[1] !== undefined ? decodePdfLiteralString(m[1]) : decodePdfHexString(m[2]);
    if (decoded.trim()) chunks.push(decoded.trim());
  }
  return chunks;
}

function evaluateReadableTextQuality(text) {
  const raw = String(text || '');
  const nonWs = raw.replace(/\s+/g, '');
  if (!nonWs) return { validRatio: 0, meaningfulCount: 0, totalNonWs: 0 };
  let validCount = 0;
  let meaningfulCount = 0;
  for (const ch of nonWs) {
    const code = ch.charCodeAt(0);
    const isCjk = code >= 0x4e00 && code <= 0x9fff;
    const isAlphaNum = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    const isAsciiPunct = code >= 33 && code <= 126;
    const isCjkPunct = /[\u3000-\u303f\uff00-\uffef—…·“”‘’《》【】（）]/.test(ch);
    if (isCjk || isAlphaNum) {
      validCount += 1;
      meaningfulCount += 1;
    } else if (isAsciiPunct || isCjkPunct) {
      validCount += 1;
    }
  }
  return {
    validRatio: validCount / nonWs.length,
    meaningfulCount,
    totalNonWs: nonWs.length,
  };
}

/**
 * 零外部依赖 PDF 正文提取器（AG15）：
 * - 按字节定位 stream/endstream，使用 Node 内置 zlib.inflateSync 解压 FlateDecode 内容流；
 * - 解析 PDF 文本操作符（Tj / TJ / UTF-16BE / UTF-8 / ASCII）；
 * - 校验有效中文与可打印字符占比；扫描件或加密流明确标记 isScannedPdf 与 warning，绝不返回乱码。
 */
function extractTextFromPdfBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    return {
      text: SCANNED_PDF_WARNING,
      isScannedPdf: true,
      warning: SCANNED_PDF_WARNING,
      validRatio: 0,
    };
  }

  const rawLatin1 = buf.toString('latin1');
  const hasEncryptMarker = /\/Encrypt\b/.test(rawLatin1);
  const extractedChunks = [];

  // 1. 扫描并解压所有 PDF stream 内容流
  const streamToken = Buffer.from('stream');
  const endStreamToken = Buffer.from('endstream');
  let cursor = 0;
  while (cursor < buf.length) {
    const sIdx = buf.indexOf(streamToken, cursor);
    if (sIdx < 0) break;
    // 确保不是 endstream 中的 stream
    if (sIdx >= 3 && buf.slice(sIdx - 3, sIdx).toString('latin1') === 'end') {
      cursor = sIdx + 6;
      continue;
    }
    let dataStart = sIdx + 6;
    if (buf[dataStart] === 0x0d && buf[dataStart + 1] === 0x0a) dataStart += 2;
    else if (buf[dataStart] === 0x0a || buf[dataStart] === 0x0d) dataStart += 1;
    else {
      cursor = sIdx + 6;
      continue;
    }

    const eIdx = buf.indexOf(endStreamToken, dataStart);
    if (eIdx < 0) break;
    let dataEnd = eIdx;
    while (dataEnd > dataStart && (buf[dataEnd - 1] === 0x0a || buf[dataEnd - 1] === 0x0d)) {
      dataEnd -= 1;
    }
    const headerSlice = buf.slice(Math.max(0, sIdx - 400), sIdx).toString('latin1');
    const streamBytes = buf.slice(dataStart, dataEnd);
    cursor = eIdx + 9;

    if (streamBytes.length === 0 || /\/Subtype\s*\/Image\b/i.test(headerSlice)) {
      continue;
    }

    let decodedStream = null;
    const isFlate = /\/FlateDecode\b/i.test(headerSlice);
    if (isFlate) {
      try {
        decodedStream = zlib.inflateSync(streamBytes);
      } catch {
        try {
          decodedStream = zlib.inflateRawSync(streamBytes);
        } catch {
          decodedStream = null;
        }
      }
    } else if (!/\/DCTDecode|\/JPXDecode|\/CCITTFaxDecode|\/JBIG2Decode/i.test(headerSlice)) {
      decodedStream = streamBytes;
    }

    if (decodedStream && decodedStream.length > 0) {
      const contentStr = decodedStream.toString('latin1');
      const ops = extractPdfStringsFromOperators(contentStr);
      if (ops.length > 0) extractedChunks.push(...ops);
    }
  }

  // 2. 若未在 stream 中提取出文本，尝试扫描未压缩裸文本操作符（兼容最简 PDF）
  if (extractedChunks.length === 0 && !hasEncryptMarker) {
    const bareOps = extractPdfStringsFromOperators(rawLatin1);
    if (bareOps.length > 0) extractedChunks.push(...bareOps);
  }

  const candidateText = extractedChunks
    .join('\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const quality = evaluateReadableTextQuality(candidateText);
  // 若文本为空、有效字母/汉字极少、或可读字符占比过低（疑似乱码/字体编码损坏/扫描件/加密流），绝不装成功返回乱码
  const isUnreadable = !candidateText
    || quality.meaningfulCount < 4
    || quality.validRatio < 0.6
    || (hasEncryptMarker && quality.meaningfulCount < 12);

  if (isUnreadable) {
    return {
      text: SCANNED_PDF_WARNING,
      isScannedPdf: true,
      warning: SCANNED_PDF_WARNING,
      validRatio: Number(quality.validRatio.toFixed(4)),
    };
  }

  return {
    text: candidateText,
    isScannedPdf: false,
    warning: '',
    validRatio: Number(quality.validRatio.toFixed(4)),
  };
}

function extractAsciiUtfTextFromPdfBuffer(buf) {
  const res = extractTextFromPdfBuffer(buf);
  return res.isScannedPdf ? '' : res.text;
}

const DEFAULT_PAGE_LIMIT = 8000;
const RECOMMENDED_AGENT_PAGE_LIMIT = 4000;

/** 根据序列化预算对齐分页步长，确保单页正文加元数据不超过序列化上限且不跳过字符 */
function alignPageLimitForBudget(budgetChars = 10000, overheadChars = 1200) {
  const safeBudget = Math.max(1600, Math.floor(Number(budgetChars) || 10000));
  const safeOverhead = Math.max(400, Math.floor(Number(overheadChars) || 1200));
  return Math.max(400, safeBudget - safeOverhead);
}

/** 统一字符分页包装器（U501）：默认 offset=0, limit=8000，支持 maxLimit 预算对齐并返回 totalChars / hasMore / nextOffset */
function applyTextPaging(result, { offset, limit, budgetChars } = {}) {
  if (!result || typeof result !== 'object') return result;
  const fullText = String(result.text ?? '');
  const totalChars = fullText.length;
  const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
  const requestedLimit = limit !== undefined && limit !== null && limit !== ''
    ? Math.max(1, Math.floor(Number(limit) || DEFAULT_PAGE_LIMIT))
    : DEFAULT_PAGE_LIMIT;
  const budgetLimit = budgetChars ? alignPageLimitForBudget(budgetChars) : requestedLimit;
  const safeLimit = Math.max(1, Math.min(requestedLimit, budgetLimit));
  const paged = fullText.slice(safeOffset, safeOffset + safeLimit);
  const nextOffset = Math.min(totalChars, safeOffset + paged.length);
  const hasMore = nextOffset < totalChars;
  return {
    ...result,
    text: paged,
    content: paged,
    offset: safeOffset,
    limit: safeLimit,
    totalChars,
    hasMore,
    nextOffset,
  };
}

async function parseGithubRepo(url, fetchImpl = globalThis.fetch) {
  const m = /github\.com\/([^/]+)\/([^/#?]+)/i.exec(url);
  if (!m) return null;
  const owner = m[1];
  const repo = m[2].replace(/\.git$/i, '');
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'ZaoWu-Studio/1.0',
  };

  let repoInfo = {};
  try {
    const r = await fetchImpl(`https://api.github.com/repos/${owner}/${repo}`, {
      headers,
      signal: AbortSignal.timeout(12000),
    });
    if (r.ok) repoInfo = await r.json();
  } catch {}

  let readme = '';
  for (const branch of [repoInfo.default_branch || 'main', 'master']) {
    for (const fname of ['README.md', 'README_CN.md', 'readme.md']) {
      try {
        const rr = await fetchImpl(`https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${fname}`, {
          headers: { 'User-Agent': 'ZaoWu-Studio/1.0' },
          signal: AbortSignal.timeout(10000),
        });
        if (rr.ok) {
          readme = await rr.text();
          break;
        }
      } catch {}
    }
    if (readme) break;
  }

  let releaseText = '';
  try {
    const rel = await fetchImpl(`https://api.github.com/repos/${owner}/${repo}/releases/latest`, {
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (rel.ok) {
      const rJson = await rel.json();
      releaseText = `最新版本 ${rJson.tag_name || ''}（${rJson.name || ''}）：\n${String(rJson.body || '').slice(0, 1200)}`;
    }
  } catch {}

  const summary = [
    `GitHub 开源项目：${owner}/${repo}`,
    repoInfo.description ? `简介：${repoInfo.description}` : '',
    repoInfo.stargazers_count !== undefined ? `Stars：${repoInfo.stargazers_count} | 语言：${repoInfo.language || '未知'}` : '',
    releaseText,
    readme ? `\n--- README 正文摘要 ---\n${readme.slice(0, 24000)}` : '',
  ].filter(Boolean).join('\n');

  return {
    kind: 'github',
    title: repoInfo.full_name || `${owner}/${repo}`,
    url: `https://github.com/${owner}/${repo}`,
    stars: repoInfo.stargazers_count || 0,
    text: summary,
  };
}

async function fetchFeishuViaOpenApi({ url, appId, appSecret, fetchImpl = globalThis.fetch }) {
  if (!appId || !appSecret) return null;
  const docxMatch = /\/docx\/([a-zA-Z0-9]+)/.exec(url);
  const wikiMatch = /\/wiki\/([a-zA-Z0-9]+)/.exec(url);
  if (!docxMatch && !wikiMatch) return null;

  const tokenRes = await fetchImpl('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    signal: AbortSignal.timeout(12000),
  });
  const tokenJson = await tokenRes.json().catch(() => ({}));
  if (!tokenJson.tenant_access_token) {
    throw new Error(`飞书自建应用换取凭证失败：${tokenJson.msg || tokenRes.status}`);
  }
  const token = tokenJson.tenant_access_token;
  let docToken = docxMatch?.[1] || '';

  if (!docToken && wikiMatch) {
    const wikiRes = await fetchImpl(`https://open.feishu.cn/open-apis/wiki/v2/spaces/get_node?token=${wikiMatch[1]}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(12000),
    });
    const wJson = await wikiRes.json().catch(() => ({}));
    docToken = wJson?.data?.node?.obj_token || '';
  }
  if (!docToken) throw new Error('未能从飞书链接解析出可读取的文档 Token。');

  const metaRes = await fetchImpl(`https://open.feishu.cn/open-apis/docx/v1/documents/${docToken}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(12000),
  });
  const metaJson = await metaRes.json().catch(() => ({}));
  const rawRes = await fetchImpl(`https://open.feishu.cn/open-apis/docx/v1/documents/${docToken}/raw_content`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(12000),
  });
  const rawJson = await rawRes.json().catch(() => ({}));
  const content = rawJson?.data?.content || '';
  if (!content) {
    throw new Error(`读取飞书文档失败（${rawJson.msg || rawRes.status}），请确认自建应用已被授权该文档权限。`);
  }
  return {
    kind: 'feishu_openapi',
    title: metaJson?.data?.document?.title || `飞书文档 (${docToken})`,
    url,
    text: content.slice(0, 60000),
  };
}

function extractPlainTextFromHtml(html) {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() || '';
  const body = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<(?:p|div|h[1-6]|li|tr|br)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const text = decodeXmlEntities(body)
    .split(/\r?\n+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 1)
    .join('\n');
  return { title, text: text.slice(0, 40000) };
}

/**
 * 统一资料接入核心函数：
 * @param {string} target 本地文件绝对路径 / 文件夹 / http(s) 网址 / GitHub / 飞书 / Notion / 语雀
 */
async function ingestContextSource({
  target,
  source,
  outDir = '',
  feishu = {},
  ffmpegInfo = {},
  captureWebPage = null, // 主进程注入：(url, screenshotPath) => Promise<{ title, text, screenshots: [] }>
  fetchImpl = globalThis.fetch,
  offset,
  limit,
}) {
  const rawResult = await ingestContextSourceCore({
    target,
    source,
    outDir,
    feishu,
    ffmpegInfo,
    captureWebPage,
    fetchImpl,
  });
  return applyTextPaging(rawResult, { offset, limit });
}

async function ingestContextSourceCore({
  target,
  source,
  outDir = '',
  feishu = {},
  ffmpegInfo = {},
  captureWebPage = null,
  fetchImpl = globalThis.fetch,
}) {
  const src = String(target || source || '').trim();
  if (!src) throw new Error('请提供有效的文件路径或网页链接。');

  // 1. 先检查用户扩展注册的自定义资料适配器
  for (const adapter of customAdapters) {
    try {
      if (await adapter.match(src)) {
        const customRes = await adapter.ingest(src, { outDir, fetchImpl, captureWebPage });
        if (customRes) return customRes;
      }
    } catch {}
  }

  // 2. HTTP / HTTPS 远程资料（GitHub / 飞书 / Notion / 语雀 / 任意官网）
  if (/^https?:\/\//i.test(src)) {
    if (/github\.com\/[^/]+\/[^/]+/i.test(src)) {
      const gh = await parseGithubRepo(src, fetchImpl);
      if (gh) {
        let screenshots = [];
        if (typeof captureWebPage === 'function' && outDir) {
          try {
            const shot = await captureWebPage(src, outDir);
            screenshots = shot?.screenshots || [];
          } catch {}
        }
        return { ...gh, screenshots };
      }
    }

    if (/(feishu\.cn|larksuite\.com)/i.test(src)) {
      if (feishu?.appId && feishu?.appSecret) {
        try {
          const apiDoc = await fetchFeishuViaOpenApi({ url: src, appId: feishu.appId, appSecret: feishu.appSecret, fetchImpl });
          if (apiDoc) return { ...apiDoc, screenshots: [] };
        } catch (err) {
          // 若自建应用读公开外链失败，回退尝试渲染抓取；否则把明确错误带出
          if (typeof captureWebPage !== 'function') throw err;
        }
      }
    }

    if (typeof captureWebPage === 'function') {
      const rendered = await captureWebPage(src, outDir);
      if (rendered && (rendered.text || (rendered.screenshots && rendered.screenshots.length > 0))) {
        return {
          kind: /(feishu\.cn|larksuite\.com)/i.test(src)
            ? 'feishu_public'
            : /(notion\.so|notion\.site|yuque\.com)/i.test(src)
              ? 'knowledge_doc'
              : 'webpage',
          title: rendered.title || src,
          url: src,
          text: String(rendered.text || '').slice(0, 50000),
          screenshots: rendered.screenshots || [],
        };
      }
    }

    const res = await fetchImpl(src, {
      headers: { 'User-Agent': 'ZaoWu-Studio/1.0', Accept: 'text/html,application/json,text/plain,*/*' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`网页抓取失败（HTTP ${res.status}）：${src}`);
    const body = await res.text();
    const { title, text } = extractPlainTextFromHtml(body);
    return {
      kind: 'webpage',
      title: title || src,
      url: src,
      text: text || body.slice(0, 20000),
      screenshots: [],
    };
  }

  // 3. 本地文件或文件夹递归全模态解析（支持文件夹树、图片 DataUrl、视频抽关键帧、Office、PDF、音频与文本）
  const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;
  const VIDEO_EXT_RE = /\.(mp4|mov|webm|mkv|avi)$/i;
  const AUDIO_EXT_RE = /\.(mp3|wav|m4a|aac|ogg|flac)$/i;
  const DOC_TEXT_EXT_RE = /\.(md|txt|csv|tsv|json|srt|vtt|docx|pptx|xlsx|pdf|js|jsx|ts|tsx|py|html|css|yml|yaml)$/i;

  const toImageMime = (ext) => {
    if (ext === '.png') return 'image/png';
    if (ext === '.webp') return 'image/webp';
    if (ext === '.gif') return 'image/gif';
    if (ext === '.bmp') return 'image/bmp';
    return 'image/jpeg';
  };

  const probeMediaMeta = (filePath) => new Promise((resolve) => {
    if (!ffmpegInfo?.ffprobePath) return resolve(null);
    const { execFile } = require('child_process');
    execFile(
      ffmpegInfo.ffprobePath,
      ['-v', 'error', '-show_entries', 'format=duration:stream=width,height,codec_type', '-of', 'json', filePath],
      { windowsHide: true, timeout: 8000 },
      (err, stdout) => {
        if (err || !stdout) return resolve(null);
        try {
          const parsed = JSON.parse(stdout);
          const vStream = (parsed.streams || []).find((s) => s.codec_type === 'video') || {};
          resolve({
            durationSec: parsed.format?.duration ? Number(Number(parsed.format.duration).toFixed(2)) : 0,
            width: vStream.width || 0,
            height: vStream.height || 0,
          });
        } catch {
          resolve(null);
        }
      },
    );
  });

  const extractVideoKeyframes = async (filePath, dur) => {
    if (!ffmpegInfo?.ffmpegPath || !outDir) return [];
    const { execFile } = require('child_process');
    const dir = path.join(outDir, `vframes_${Date.now().toString(36)}`);
    fs.mkdirSync(dir, { recursive: true });
    const total = Math.max(1, dur || 6);
    const stamps = total > 2 ? [0.2, Number((total * 0.5).toFixed(2)), Math.max(0.5, Number((total - 0.3).toFixed(2)))] : [0.1];
    const frames = [];
    for (let i = 0; i < stamps.length; i++) {
      const outPath = path.join(dir, `kf_${i + 1}.jpg`);
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        execFile(
          ffmpegInfo.ffmpegPath,
          ['-y', '-ss', String(stamps[i]), '-i', filePath, '-frames:v', '1', '-q:v', '3', '-vf', 'scale=960:-2', outPath],
          { windowsHide: true, timeout: 10000 },
          () => resolve(),
        );
      });
      if (fs.existsSync(outPath)) frames.push(outPath);
    }
    return frames;
  };

  const scanFolderRecursive = (rootDir, maxItems = 120) => {
    const results = [];
    const walk = (curDir, relPrefix, depth) => {
      if (depth > 3 || results.length >= maxItems) return;
      let items = [];
      try { items = fs.readdirSync(curDir, { withFileTypes: true }); } catch { return; }
      for (const d of items) {
        if (results.length >= maxItems) break;
        if (d.name.startsWith('.') || d.name === 'node_modules' || d.name === 'dist' || d.name === 'release') continue;
        const abs = path.join(curDir, d.name);
        const rel = relPrefix ? `${relPrefix}/${d.name}` : d.name;
        if (d.isDirectory()) walk(abs, rel, depth + 1);
        else results.push({ abs, rel, name: d.name, ext: path.extname(d.name).toLowerCase() });
      }
    };
    walk(rootDir, '', 0);
    return results;
  };

  const resolved = path.resolve(src);
  if (!fs.existsSync(resolved)) {
    throw new Error(`找不到本地文件或目录：${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (stat.isDirectory()) {
    const allFiles = scanFolderRecursive(resolved, 120);
    const images = allFiles.filter((f) => IMAGE_EXT_RE.test(f.ext));
    const videos = allFiles.filter((f) => VIDEO_EXT_RE.test(f.ext));
    const docs = allFiles.filter((f) => DOC_TEXT_EXT_RE.test(f.ext));
    const docSnippets = [];

    for (const d of docs.slice(0, 6)) {
      try {
        const sub = await ingestContextSource({ target: d.abs, outDir, feishu, ffmpegInfo, fetchImpl });
        if (sub?.text) {
          docSnippets.push(`【文件：${d.rel}】\n${String(sub.text).slice(0, 2600)}`);
        }
      } catch {}
    }

    const treeSummary = [
      `本地项目文件夹：${resolved}（扫描共 ${allFiles.length} 个文件：文档 ${docs.length} 份、图片 ${images.length} 张、视频 ${videos.length} 段）`,
      docs.length > 0 ? `文档清单：${docs.map((x) => x.rel).slice(0, 25).join('、')}` : '',
      images.length > 0 ? `图片清单：${images.map((x) => x.rel).slice(0, 25).join('、')}` : '',
      videos.length > 0 ? `视频清单：${videos.map((x) => x.rel).slice(0, 15).join('、')}` : '',
      docSnippets.length > 0 ? `\n--- 核心文档正文摘要 ---\n${docSnippets.join('\n\n')}` : '',
    ].filter(Boolean).join('\n');

    return {
      kind: 'folder',
      title: path.basename(resolved),
      filePath: resolved,
      files: allFiles.map((f) => f.abs),
      images: images.map((f) => f.abs),
      videos: videos.map((f) => f.abs),
      docs: docs.map((f) => f.abs),
      text: treeSummary.slice(0, 40000),
      screenshots: images.slice(0, 4).map((f) => f.abs),
    };
  }

  const ext = path.extname(resolved).toLowerCase();
  if (IMAGE_EXT_RE.test(ext)) {
    const sizeKb = Math.round(stat.size / 1024);
    let imageDataUrl = '';
    if (stat.size <= 3 * 1024 * 1024) {
      const b64 = fs.readFileSync(resolved).toString('base64');
      imageDataUrl = `data:${toImageMime(ext)};base64,${b64}`;
    }
    return {
      kind: 'image',
      title: path.basename(resolved),
      filePath: resolved,
      sizeKb,
      imageDataUrl,
      text: `已挂载本地图片：${path.basename(resolved)}（${sizeKb} KB，路径：${resolved}），多模态模型可直接查看分析该图片细节。`,
      screenshots: [resolved],
    };
  }

  if (VIDEO_EXT_RE.test(ext)) {
    const meta = await probeMediaMeta(resolved);
    const keyframes = await extractVideoKeyframes(resolved, meta?.durationSec || 0);
    const metaStr = meta
      ? `${meta.width}x${meta.height} · 时长 ${meta.durationSec} 秒`
      : `${Math.round((stat.size / (1024 * 1024)) * 10) / 10} MB`;
    return {
      kind: 'video',
      title: path.basename(resolved),
      filePath: resolved,
      durationSec: meta?.durationSec || 0,
      width: meta?.width || 0,
      height: meta?.height || 0,
      screenshots: keyframes,
      text: `已挂载本地视频：${path.basename(resolved)}（${metaStr}，已自动抽取 ${keyframes.length} 张关键帧画面供视觉理解，路径：${resolved}）。`,
    };
  }

  if (AUDIO_EXT_RE.test(ext)) {
    const meta = await probeMediaMeta(resolved);
    return {
      kind: 'audio',
      title: path.basename(resolved),
      filePath: resolved,
      durationSec: meta?.durationSec || 0,
      screenshots: [],
      text: `已挂载本地音频：${path.basename(resolved)}（${meta?.durationSec ? `时长 ${meta.durationSec}s` : '音频文件'}，路径：${resolved}）。`,
    };
  }

  const buf = fs.readFileSync(resolved);
  if (ext === '.docx') {
    const parsed = await parseDocxBuffer(buf);
    return { ...parsed, title: path.basename(resolved), filePath: resolved, screenshots: [] };
  }
  if (ext === '.pptx') {
    const parsed = await parsePptxBuffer(buf);
    return { ...parsed, title: path.basename(resolved), filePath: resolved, screenshots: [] };
  }
  if (ext === '.xlsx') {
    const parsed = await parseXlsxBuffer(buf);
    return { ...parsed, title: path.basename(resolved), filePath: resolved, screenshots: [] };
  }
  if (ext === '.pdf') {
    const pdfParsed = extractTextFromPdfBuffer(buf);
    let finalText = pdfParsed.text;
    let isScannedPdf = Boolean(pdfParsed.isScannedPdf);
    let warning = pdfParsed.warning || '';
    let screenshots = [];
    if (typeof captureWebPage === 'function' && outDir) {
      try {
        const fileUrl = `file:///${resolved.replace(/\\/g, '/')}`;
        const shot = await captureWebPage(fileUrl, outDir);
        screenshots = shot?.screenshots || [];
        if (shot?.text) {
          const shotQuality = evaluateReadableTextQuality(shot.text);
          if (shotQuality.meaningfulCount >= 6 && shotQuality.validRatio >= 0.6 && (isScannedPdf || shot.text.length > finalText.length)) {
            finalText = String(shot.text).trim();
            isScannedPdf = false;
            warning = '';
          }
        }
      } catch {}
    }
    if (isScannedPdf) {
      finalText = SCANNED_PDF_WARNING;
      warning = SCANNED_PDF_WARNING;
    }
    return {
      kind: 'pdf',
      title: path.basename(resolved),
      filePath: resolved,
      text: finalText,
      isScannedPdf,
      ...(warning ? { warning } : {}),
      screenshots,
    };
  }

  const rawText = decodeTextBuffer(buf);
  if (ext === '.csv' || ext === '.tsv') {
    const delimiter = ext === '.tsv' ? '\t' : ',';
    const { headers, rows } = parseDelimitedTable(rawText, delimiter);
    const summary = buildTableSummary(headers, rows);
    const composedText = `${summary.summaryText}\n\n--- 原始数据 ---\n${rawText}`;
    return {
      kind: ext.replace('.', ''),
      title: path.basename(resolved),
      filePath: resolved,
      text: composedText,
      summary,
      screenshots: [],
    };
  }

  return {
    kind: ext.replace('.', '') || 'text',
    title: path.basename(resolved),
    filePath: resolved,
    text: rawText,
    screenshots: [],
  };
}

module.exports = {
  SCANNED_PDF_WARNING,
  DEFAULT_PAGE_LIMIT,
  RECOMMENDED_AGENT_PAGE_LIMIT,
  alignPageLimitForBudget,
  registerIngestAdapter,
  parseDocxBuffer,
  parsePptxBuffer,
  parseXlsxBuffer,
  parseDelimitedTable,
  buildTableSummary,
  extractTextFromPdfBuffer,
  evaluateReadableTextQuality,
  applyTextPaging,
  parseGithubRepo,
  ingestContextSource,
  decodeTextBuffer,
};
