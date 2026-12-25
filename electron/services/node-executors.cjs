'use strict';
/**
 * 工作流单步节点执行器（data / llm / image / video / tts / compose）与导演引导。
 */
const fs = require('fs');
const path = require('path');
const {
  interpolate,
  resolveNodeInputs,
  parseCsvRows,
} = require('../../shared/template-engine.cjs');
const { findMotif } = require('../../shared/emotion-motifs.cjs');
const ttsEngine = require('./tts-engine.cjs');
const { applyVoiceCastToShots } = require('../../shared/voice-cast.cjs');
const mediaGen = require('./media-gen.cjs');
const ffmpegComposer = require('./ffmpeg-composer.cjs');
const contextIngest = require('./context-ingest.cjs');
const textCreativeEngine = require('./text-creative-engine.cjs');
const localHttpClient = require('./local-http-client.cjs');
const htmlMotionRenderer = require('./html-motion-renderer.cjs');
const stage3dRenderer = require('./stage3d-renderer.cjs');
const cliBridge = require('./cli-subscription-bridge.cjs');
const connectorHub = require('./connector-hub.cjs');
const brandMemoryStore = require('./brand-memory-store.cjs');
const { normalizeShot, normalizeShotsList } = require('../../shared/shot-normalizer.cjs');

// 惰性加载可选的增强服务（设计工作台、VLM 质检服务），缺失时安全降级
function tryRequireOptional(relPath) {
  try {
    return require(relPath);
  } catch {
    return null;
  }
}

/** 精确画幅分辨率映射：补齐 1:1 / 4:5 / 3:4 / 4:3 / 16:9 / 9:16，不再仅判 isVertical。 */
function resolveCanvasDimensions(aspectRatio = '', isVertical = false) {
  const raw = String(aspectRatio || '').trim().toLowerCase();
  const explicit = /^(\d{3,4})\s*[x×]\s*(\d{3,4})$/i.exec(raw);
  if (explicit) {
    const even = (n) => Math.max(64, Math.round(Number(n) / 2) * 2);
    return { width: even(explicit[1]), height: even(explicit[2]) };
  }
  if (/1\s*[:：]\s*1/.test(raw) || raw === 'square' || raw.includes('方')) {
    return { width: 1080, height: 1080 };
  }
  if (/4\s*[:：]\s*5/.test(raw)) {
    return { width: 1080, height: 1350 };
  }
  if (/3\s*[:：]\s*4/.test(raw)) {
    return { width: 1080, height: 1440 };
  }
  if (/4\s*[:：]\s*3/.test(raw)) {
    return { width: 1440, height: 1080 };
  }
  if (/9\s*[:：]\s*16/.test(raw) || raw.includes('竖') || (!raw && isVertical)) {
    return { width: 1080, height: 1920 };
  }
  return { width: 1920, height: 1080 };
}
const {
  PROTOCOL_LABELS,
  callChatCompletion,
  extractJsonObject,
  stripReasoningTags,
} = require('./llm-client.cjs');
const {
  stripInternalFields,
  parseScriptLinesToShots,
  findArrayInContext,
  findLatestComposeOutput,
  resolveFromContext,
  pickBySchema,
  resolveUpstreamReviewPayload,
  resolveSelectedStyleObject,
  attachStylePreviewsIfNeeded,
  buildStructuredTextOutput,
  summarizeAdMetrics,
} = require('./local-text-fallback.cjs');

const IMAGE_FILE_EXT_RE = /\.(png|jpe?g|webp|bmp|gif)$/i;

function throwIfAborted(abortSignal) {
  if (abortSignal && abortSignal.aborted) {
    const err = new Error('用户已取消本次执行。');
    err.name = 'AbortError';
    err.code = 'ABORT_ERR';
    throw err;
  }
}

function hasInternalPathSegment(expr) {
  return String(expr || '')
    .trim()
    .split('.')
    .some((seg) => seg.startsWith('_'));
}

/** U306: 安全模板插值，自动跳过以 _ 开头的内部字段与路径，防止 _placeholder 混入提示词。 */
function safeInterpolate(template, context) {
  const sanitizedCtx = stripInternalFields(context || {});
  const text = String(template || '');
  return text.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (match, expr) => {
    if (hasInternalPathSegment(expr)) return '';
    return interpolate(match, sanitizedCtx);
  });
}

/** U306: 安全上游取数映射，自动跳过以 _ 开头的内部字段，防止 _placeholder 等污染下游提示词。 */
function safeResolveNodeInputs(node, context) {
  const sanitizedCtx = stripInternalFields(context || {});
  const list = Array.isArray(node && node.inputMapping) ? node.inputMapping : [];
  const filteredNode = {
    ...node,
    inputMapping: list.map((item) => {
      if (!item || !item.key) return item;
      const rawSource = String(item.source || '').trim();
      const wholeMatch = /^\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}$/.exec(rawSource);
      if (wholeMatch && hasInternalPathSegment(wholeMatch[1])) {
        return { ...item, source: '' };
      }
      const cleanedSource = rawSource.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (m, expr) => (
        hasInternalPathSegment(expr) ? '' : m
      ));
      return { ...item, source: cleanedSource };
    }),
  };
  const resolved = resolveNodeInputs(filteredNode, sanitizedCtx);
  return stripInternalFields(resolved);
}

/** 将角色设定、场景设定等上游值整理为干净的提示词文本（自动剔除 _ 内部字段）。 */
function formatSettingText(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim();
  const clean = stripInternalFields(val);
  if (Array.isArray(clean)) {
    return clean
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object') {
          const name = item.name || item.role || item.title || item.sceneName || '';
          const desc = item.appearance || item.description || item.summary || item.look || item.lighting || item.visualPrompt || '';
          if (name && desc) return `${name}：${desc}`;
          return name || desc || JSON.stringify(item);
        }
        return '';
      })
      .filter(Boolean)
      .join('；');
  }
  if (typeof clean === 'object') {
    const text = clean.summary || clean.description || clean.text || clean.name || '';
    if (text) return String(text).trim();
    const keys = Object.keys(clean);
    if (keys.length === 0) return '';
    return JSON.stringify(clean);
  }
  return String(clean).trim();
}

/** 解析用户传入的真实素材输入（支持单文件、逗号/分号/换行分隔多文件、或文件夹自动展开常见图片/视频/文档）。 */
function parseUserAssetsInput(rawInput) {
  const tokens = [];
  if (Array.isArray(rawInput)) {
    rawInput.forEach((it) => {
      const s = String(it || '').trim().replace(/^["']|["']$/g, '');
      if (s) tokens.push(s);
    });
  } else if (typeof rawInput === 'string' && rawInput.trim()) {
    rawInput
      .split(/[\r\n,;，；]+/)
      .map((s) => s.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean)
      .forEach((s) => tokens.push(s));
  }

  const imageExtRe = /\.(png|jpe?g|webp|gif|bmp)$/i;
  const videoExtRe = /\.(mp4|mov|webm|mkv|m4v)$/i;
  const docExtRe = /\.(txt|md|markdown|csv|tsv|json|jsonl|ndjson|pdf|docx?)$/i;
  const seen = new Set();
  const imagePaths = [];
  const videoPaths = [];
  const docPaths = [];
  const missingPaths = [];

  const registerFile = (fp) => {
    const abs = path.resolve(fp);
    if (seen.has(abs)) return;
    seen.add(abs);
    if (imageExtRe.test(abs)) imagePaths.push(abs);
    else if (videoExtRe.test(abs)) videoPaths.push(abs);
    else if (docExtRe.test(abs)) docPaths.push(abs);
  };

  for (const tok of tokens) {
    try {
      if (!fs.existsSync(tok)) {
        missingPaths.push(tok);
        continue;
      }
      const st = fs.statSync(tok);
      if (st.isFile()) {
        registerFile(tok);
      } else if (st.isDirectory()) {
        const entries = fs.readdirSync(tok, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
        for (const ent of entries) {
          if (ent.isFile()) registerFile(path.join(tok, ent.name));
          if (imagePaths.length + videoPaths.length + docPaths.length >= 60) break;
        }
      }
    } catch {
      missingPaths.push(tok);
    }
  }

  const allPaths = [...imagePaths, ...videoPaths, ...docPaths];
  const parts = [];
  if (allPaths.length > 0) {
    const namesPreview = allPaths.slice(0, 8).map((p) => path.basename(p)).join('、');
    parts.push(`已载入真实参考素材 ${allPaths.length} 个（图片 ${imagePaths.length} / 视频 ${videoPaths.length} / 文档 ${docPaths.length}）：${namesPreview}${allPaths.length > 8 ? ' 等' : ''}`);
  }
  if (missingPaths.length > 0) {
    parts.push(`未找到以下素材路径：${missingPaths.slice(0, 4).join('、')}`);
  }
  return {
    allPaths,
    imagePaths,
    videoPaths,
    docPaths,
    missingPaths,
    summaryText: parts.join('；'),
  };
}

/** U302: 收集上游角色图/场景图本地路径作为 refImagePaths（仅保留存在且为图片的文件，自动去重）。 */
function collectRefImagePaths(node, sop, context, mappedInputs) {
  const seen = new Set();
  const refs = [];
  const pushCandidate = (item) => {
    if (!item) return;
    if (typeof item === 'string') {
      const p = item.trim();
      if (p && IMAGE_FILE_EXT_RE.test(p) && fs.existsSync(p) && !seen.has(p)) {
        seen.add(p);
        refs.push(p);
      }
      return;
    }
    if (Array.isArray(item)) {
      item.forEach(pushCandidate);
      return;
    }
    if (typeof item === 'object') {
      const p = String(item.filePath || item.path || '').trim();
      const isVideo = item.mediaKind === 'video' || /\.(mp4|mov|webm|mkv)$/i.test(p);
      if (!isVideo && p && IMAGE_FILE_EXT_RE.test(p) && fs.existsSync(p) && !seen.has(p)) {
        seen.add(p);
        refs.push(p);
      }
    }
  };

  pushCandidate(mappedInputs.refImagePaths);
  pushCandidate(mappedInputs.refImages);
  pushCandidate(mappedInputs.characterRefs);
  pushCandidate(mappedInputs.sceneRefs);
  pushCandidate(mappedInputs.visualFrames);
  pushCandidate(mappedInputs.productImage);
  pushCandidate(mappedInputs.productImages);
  pushCandidate(mappedInputs.referenceImages);
  pushCandidate(context?.inputs?.refImagePaths);
  pushCandidate(context?.inputs?.characterRefImages);
  pushCandidate(context?.inputs?.productImage);
  pushCandidate(context?.inputs?.productImages);
  pushCandidate(context?.inputs?.referenceImages);
  const parsedAssets = parseUserAssetsInput(mappedInputs.assetsInput || context?.inputs?.assetsInput || '');
  if (parsedAssets.imagePaths.length > 0) {
    pushCandidate(parsedAssets.imagePaths);
  }

  const nodes = Array.isArray(sop?.nodes) ? sop.nodes : [];
  for (const upstream of nodes) {
    if (!upstream || upstream.id === node?.id) continue;
    const out = context?.[upstream.id];
    if (!out || typeof out !== 'object') continue;
    if (upstream.kind === 'image' || /角色|定妆|场景|参考|look|character|scene|ref/i.test(`${upstream.id} ${upstream.title || ''}`)) {
      pushCandidate(out.visualFrames);
      pushCandidate(out.shotAssets);
      pushCandidate(out.imagePaths);
      pushCandidate(out.refImagePaths);
    }
  }
  return refs;
}

/** U303: 抽取某节点已确认的镜头资产与指定重做镜头集合。 */
function extractShotRedoState(node, context, explicitApproved = null, explicitRedo = null) {
  const approvedMap = new Map();
  const redoMap = new Map();

  const pickListForNode = (source) => {
    if (!source) return [];
    if (Array.isArray(source)) return source;
    if (typeof source === 'object') {
      if (node?.id && Array.isArray(source[node.id])) return source[node.id];
      if (Array.isArray(source.default)) return source.default;
      const all = [];
      for (const v of Object.values(source)) {
        if (Array.isArray(v)) all.push(...v);
      }
      return all;
    }
    return [];
  };

  const addApprovedList = (list) => {
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      if (item.status !== 'approved') continue;
      const sIdx = Number.isInteger(item.shotIndex)
        ? item.shotIndex
        : (Number(item.shotNo) > 0 ? Number(item.shotNo) - 1 : -1);
      if (sIdx < 0) continue;
      const fp = String(item.filePath || item.path || '').trim();
      if (!fp || !fs.existsSync(fp)) continue;
      approvedMap.set(sIdx, {
        ...item,
        shotIndex: sIdx,
        filePath: fp,
        path: fp,
        status: 'approved',
      });
    }
  };

  const addRedoList = (list) => {
    for (const item of list) {
      if (typeof item === 'number' && Number.isInteger(item) && item >= 0) {
        redoMap.set(item, { shotIndex: item, note: '', prompt: '' });
      } else if (typeof item === 'string' && /^\d+$/.test(item.trim())) {
        const idx = Number(item.trim());
        redoMap.set(idx, { shotIndex: idx, note: '', prompt: '' });
      } else if (item && typeof item === 'object') {
        const sIdx = Number.isInteger(item.shotIndex)
          ? item.shotIndex
          : (Number(item.shotNo) > 0 ? Number(item.shotNo) - 1 : -1);
        if (sIdx < 0) continue;
        redoMap.set(sIdx, {
          shotIndex: sIdx,
          note: String(item.note || item.reason || '').trim(),
          prompt: String(item.prompt || '').trim(),
        });
      }
    }
  };

  // 先读既有节点产出里标记为 approved 的记录，再按优先级覆盖
  if (Array.isArray(context?.[node?.id]?.shotAssets)) {
    addApprovedList(context[node.id].shotAssets);
  }
  addApprovedList(pickListForNode(context?.__approvedShotAssets));
  addApprovedList(pickListForNode(explicitApproved));

  addRedoList(pickListForNode(context?.__redoShots));
  addRedoList(pickListForNode(explicitRedo));

  return { approvedMap, redoMap };
}

function normalizeVideoClipEntry(clip, idx = 0) {
  if (!clip) return null;
  if (typeof clip === 'string') {
    const p = clip.trim();
    if (!p || !fs.existsSync(p)) return null;
    return {
      shotIndex: idx,
      shotNo: idx + 1,
      path: p,
      filePath: p,
      mediaKind: 'video',
      noLoop: true,
      source: 'ai_video',
      note: '动态视频片段',
    };
  }
  if (typeof clip === 'object') {
    const p = String(clip.filePath || clip.videoPath || clip.path || '').trim();
    if (!p || !fs.existsSync(p)) return null;
    const sIdx = Number.isInteger(clip.shotIndex) ? clip.shotIndex : idx;
    return {
      ...clip,
      shotIndex: sIdx,
      shotNo: clip.shotNo || sIdx + 1,
      path: p,
      filePath: p,
      mediaKind: 'video',
      noLoop: clip.noLoop !== false,
      source: clip.source || 'ai_video',
      note: clip.note || '动态视频片段',
    };
  }
  return null;
}

async function executeDataNode(node, sop, context, mappedInputs, fetchImpl = globalThis.fetch, extraOpts = {}) {
  const forceLocal = Boolean(extraOpts.forceLocal);
  const reportDataProgress = (label, current = 1, total = 1) => {
    if (typeof extraOpts.onProgress !== 'function') return;
    try {
      extraOpts.onProgress({
        current,
        total,
        percent: Math.round((current / Math.max(1, total)) * 100),
        stage: 'data',
        label,
      });
    } catch {}
  };
  const httpAction = String(node?.dataAction || mappedInputs.httpAction || context.inputs?.dataAction || '').trim().toLowerCase();
  if (httpAction === 'http_get' || httpAction === 'http_post') {
    const baseUrl = String(
      interpolate(
        node?.httpUrl
        || mappedInputs.httpUrl
        || context.inputs?.adPlatformUrl
        || context.inputs?.localHttpUrl
        || 'http://127.0.0.1:19850',
        context,
      ),
    ).trim().replace(/\/+$/, '');
    const campaignId = String(
      interpolate(
        node?.campaignId
        || mappedInputs.campaignId
        || context.inputs?.campaignId
        || 'demo-campaign',
        context,
      ),
    ).trim() || 'demo-campaign';
    const explicitEndpoint = String(interpolate(node?.httpEndpoint || mappedInputs.httpEndpoint || '', context)).trim();
    const endpoint = explicitEndpoint || (httpAction === 'http_get'
      ? `/api/campaigns/${encodeURIComponent(campaignId)}/stats`
      : `/api/campaigns/${encodeURIComponent(campaignId)}/optimize`);
    const url = /^https?:\/\//i.test(endpoint) ? endpoint : `${baseUrl}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;
    const body = httpAction === 'http_post'
      ? {
          campaignId,
          strategy: mappedInputs.optimizationPlan || mappedInputs.strategy || {
            diagnosis: mappedInputs.diagnosis || [],
            actions: mappedInputs.actions || [],
            budgetShift: mappedInputs.budgetShift || null,
            summary: mappedInputs.summary || mappedInputs.approvalSummary || '',
          },
          approval: mappedInputs.approval || mappedInputs.approvalRecord || {
            approver: node?.approverLabel || '人工审批卡点',
            note: mappedInputs.approvalSummary || mappedInputs.summary || '',
          },
          summary: mappedInputs.summary || mappedInputs.approvalSummary || '',
          source: 'zaowu-workflow',
          nodeId: node?.id || '',
          sentAt: new Date().toISOString(),
        }
      : null;
    reportDataProgress(httpAction === 'http_get' ? '正在从本地投流分析台拉取数据' : '正在把审批通过的策略回写投流分析台', 1, 1);
    const res = await localHttpClient.requestLocalJson({
      url,
      method: httpAction === 'http_get' ? 'GET' : 'POST',
      body,
      timeoutMs: Number(node?.httpTimeoutMs) || 20000,
      fetchImpl,
    });
    return {
      ok: true,
      httpAction,
      campaignId,
      sourceUrl: res.url,
      requestAudit: {
        method: res.method,
        url: res.url,
        requestBodySummary: res.requestBodySummary,
        responseSummary: res.responseSummary,
        fetchedAt: res.fetchedAt,
      },
      data: res.json,
      ...(httpAction === 'http_get' ? { stats: res.json } : { optimizationResult: res.json }),
      responseSummary: res.responseSummary,
      responseText: res.text,
    };
  }

  // 通用多源资料读取：一个 data 节点可同时挂外部评价、内部规格、历史爆款等多个来源。
  const rawMultiSources = Array.isArray(node?.dataSources) && node.dataSources.length > 0
    ? node.dataSources
    : (Array.isArray(mappedInputs.dataSources) ? mappedInputs.dataSources : null);
  if (rawMultiSources && rawMultiSources.length > 0) {
    const resolvedSources = rawMultiSources
      .map((item) => (typeof item === 'string' ? interpolate(item, context).trim() : String(item || '').trim()))
      .filter(Boolean);
    if (resolvedSources.length > 0) {
      const merged = [];
      for (let i = 0; i < resolvedSources.length; i++) {
        throwIfAborted(extraOpts.abortSignal);
        reportDataProgress(`正在读取第 ${i + 1}/${resolvedSources.length} 个资料来源`, i + 1, resolvedSources.length);
        try {
          const one = await executeDataNode(
            { ...node, dataSources: undefined },
            sop,
            context,
            { ...mappedInputs, dataSource: resolvedSources[i], dataSources: undefined },
            fetchImpl,
            { ...extraOpts, onProgress: null },
          );
          merged.push({ source: resolvedSources[i], ok: true, data: one });
        } catch (err) {
          merged.push({ source: resolvedSources[i], ok: false, error: String(err?.message || err) });
        }
      }
      const okItems = merged.filter((m) => m.ok);
      const painPoints = [];
      const calibrationNotes = [];
      okItems.forEach((m) => {
        const d = m.data || {};
        (Array.isArray(d.painPoints) ? d.painPoints : []).slice(0, 6).forEach((x) => painPoints.push(String(x)));
        (Array.isArray(d.calibrationNotes) ? d.calibrationNotes : []).slice(0, 6).forEach((x) => calibrationNotes.push(String(x)));
        if (d.rawSummary) calibrationNotes.push(String(d.rawSummary).slice(0, 600));
      });
      return {
        multiSource: true,
        sourceCount: merged.length,
        okSourceCount: okItems.length,
        sources: merged,
        painPoints: painPoints.slice(0, 24),
        calibrationNotes: calibrationNotes.slice(0, 24),
        rawSummary: okItems.map((m, i) => `来源 ${i + 1}：${String(m.data?.rawSummary || m.data?.title || m.source).slice(0, 500)}`).join('\n'),
      };
    }
  }

  const ds = String(mappedInputs.dataSource || context.inputs?.dataSource || context.inputs?.adMetricsFile || '').trim();
  const refFilm = String(mappedInputs.referenceFilm || context.inputs?.referenceFilm || '').trim();
  const query = refFilm || context.inputs?.topic || context.inputs?.brandName || context.inputs?.projectTitle || context.inputs?.productName || context.inputs?.logline || '';

  if (!forceLocal && /^https?:\/\//i.test(ds)) {
    reportDataProgress('正在抓取外部参考资料', 1, 1);
    const isRichDocUrl = /(github\.com|feishu\.cn|larksuite\.com|notion\.so|notion\.site|yuque\.com)/i.test(ds)
      || Boolean(extraOpts.captureWebPage && !/\.(json|csv|tsv)(?:\?|$)/i.test(ds));
    if (isRichDocUrl) {
      try {
        const ingested = await contextIngest.ingestContextSource({
          target: ds,
          outDir: extraOpts.projectOutDir || '',
          feishu: extraOpts.feishu || {},
          captureWebPage: extraOpts.captureWebPage || null,
          fetchImpl,
        });
        if (ingested && ingested.text) {
          const lines = ingested.text.split(/\r?\n+/).filter(Boolean);
          return {
            sourceUrl: ds,
            kind: ingested.kind,
            title: ingested.title || ds,
            rawSummary: ingested.text.slice(0, 12000),
            painPoints: lines.slice(0, 8),
            calibrationNotes: lines.slice(0, 6),
            screenshots: ingested.screenshots || [],
            praiseWords: [],
          };
        }
      } catch (err) {
        if (/(github\.com|feishu\.cn|larksuite\.com)/i.test(ds)) throw err;
      }
    }

    const res = await fetchImpl(ds, {
      method: 'GET',
      headers: { Accept: 'application/json, text/plain, text/csv, text/html, */*' },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) throw new Error(`外部数据抓取失败（HTTP ${res.status}）：${ds}`);
    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    const text = (await res.text()).slice(0, 256 * 1024);
    if (contentType.includes('json') || text.trim().startsWith('{') || text.trim().startsWith('[')) {
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : (parsed.items || parsed.data || parsed.reviews || [parsed]);
      const items = Array.isArray(list) ? list.slice(0, 20) : [list];
      const tips = items.slice(0, 5).map((x) => (typeof x === 'string' ? x : JSON.stringify(x)));
      return {
        sourceUrl: ds,
        recordCount: items.length,
        records: items,
        painPoints: tips,
        calibrationNotes: tips,
        praiseWords: [],
        rawSummary: text.slice(0, 600),
      };
    }
    if (contentType.includes('html') || /^\s*<!doctype|^\s*<html/i.test(text)) {
      const ingested = await contextIngest.ingestContextSource({
        target: ds,
        outDir: extraOpts.projectOutDir || '',
        feishu: extraOpts.feishu || {},
        captureWebPage: extraOpts.captureWebPage || null,
        fetchImpl: async () => new Response(text, { status: 200, headers: { 'Content-Type': 'text/html' } }),
      });
      return {
        sourceUrl: ds,
        kind: ingested.kind,
        title: ingested.title,
        rawSummary: ingested.text.slice(0, 10000),
        painPoints: ingested.text.split(/\n+/).slice(0, 6),
        calibrationNotes: ingested.text.split(/\n+/).slice(0, 5),
        screenshots: ingested.screenshots || [],
        praiseWords: [],
      };
    }
    const csv = parseCsvRows(text, 200);
    const notes = summarizeAdMetrics(csv.rows, csv.headers);
    return {
      sourceUrl: ds,
      headers: csv.headers,
      recordCount: csv.rows.length,
      rows: csv.rows,
      painPoints: notes,
      calibrationNotes: notes,
      praiseWords: [],
    };
  }

  if (!forceLocal && ds) {
    const resolvedPath = path.resolve(ds);
    if (!fs.existsSync(resolvedPath)) {
      throw new Error(`找不到本地数据文件：${resolvedPath}`);
    }
    reportDataProgress(`正在解析本地资料：${path.basename(resolvedPath)}`, 1, 1);
    const ext = path.extname(resolvedPath).toLowerCase();
    if (['.docx', '.pptx', '.xlsx', '.pdf', '.md'].includes(ext) || fs.statSync(resolvedPath).isDirectory()) {
      const ingested = await contextIngest.ingestContextSource({
        target: resolvedPath,
        outDir: extraOpts.projectOutDir || '',
        captureWebPage: extraOpts.captureWebPage || null,
        fetchImpl,
      });
      const lines = String(ingested.text || '').split(/\r?\n+/).filter(Boolean);
      return {
        filePath: resolvedPath,
        kind: ingested.kind,
        title: ingested.title,
        rawSummary: String(ingested.text || '').slice(0, 15000),
        painPoints: lines.slice(0, 8),
        calibrationNotes: lines.slice(0, 6),
        screenshots: ingested.screenshots || [],
        praiseWords: [],
      };
    }
    const stat = fs.statSync(resolvedPath);
    if (stat.size > 5 * 1024 * 1024) {
      throw new Error('本地数据文件超过 5MB，请先裁剪或分批读取。');
    }
    const content = contextIngest.decodeTextBuffer(fs.readFileSync(resolvedPath));
    if (resolvedPath.toLowerCase().endsWith('.json')) {
      const parsed = JSON.parse(content);
      const list = Array.isArray(parsed) ? parsed : (parsed.items || parsed.data || [parsed]);
      const items = Array.isArray(list) ? list.slice(0, 25) : [list];
      const tips = items.slice(0, 5).map((x) => (typeof x === 'string' ? x : JSON.stringify(x)));
      return {
        filePath: resolvedPath,
        recordCount: items.length,
        records: items,
        painPoints: tips,
        calibrationNotes: tips,
        // 通用底座：JSON 资料来源也向文本节点提供可读摘要，避免下游只能拿到一条 JSON 字符串。
        rawSummary: content.slice(0, 12000),
        praiseWords: [],
      };
    }
    const csv = parseCsvRows(content, 200);
    const notes = summarizeAdMetrics(csv.rows, csv.headers);
    return {
      filePath: resolvedPath,
      headers: csv.headers,
      recordCount: csv.rows.length,
      rows: csv.rows,
      painPoints: notes,
      calibrationNotes: notes,
      praiseWords: [],
      sceneAnchor: csv.rows[0] ? Object.values(csv.rows[0]).join(' / ') : '',
    };
  }

  const combinedContextText = `${query} ${sop?.meta?.name || ''} ${node?.title || ''} ${context.inputs?.topic || ''}`;
  const wantsEmotionMotif = Boolean(refFilm) || /等待|回家|陪伴|电话|陌生人|善意|早餐|雨伞|距离|思念|亲情|友情/.test(combinedContextText);
  if (wantsEmotionMotif && !/造物|zaowu/i.test(String(query || ''))) {
    const motif = findMotif(query);
    return pickBySchema(node.outputSchema, {
      matchedMotif: motif.title,
      propAnchor: motif.propAnchor,
      beatSheet: motif.beatSheet,
      quotes: motif.quotes,
      writingRule: motif.writingRule,
      calibrationNotes: [
        '暂未挂载历史投流数据表：已启用黄金前 3 秒留存结构（先出痛点或关键画面反差，再切产品或叙事主体）',
        '可在右侧表单导入投流 CSV（含完播率/点击率/转化率）做精准校准',
      ],
      painPoints: [
        `围绕「${context.inputs?.productName || query}」暂无外部评价表，建议导入买家评论或投流 CSV 获取真实痛点校准`,
      ],
      praiseWords: ['真实细节还原', '温和直击痛点'],
      sceneAnchor: `真实生活切入 · 节奏参考：${motif.title}（${motif.propAnchor}）`,
      avoidCliche: '忌喊口号、忌枯燥罗列参数',
    });
  }

  // 只看用户自己填的主题：模板名、节点标题里常带「SOP」「工具」「工作流」等字样，拿来匹配会把无关项目误判成造物自家宣传片
  const isZaowuOrOpenSource = /造物|zaowu/i.test(String(query || ''));
  if (isZaowuOrOpenSource) {
    const productFactNotes = [
      '三栏创作 IDE：左侧专家画布（可视化 DAG 工作流编排与节点提示词修改）+ 中央造物 Agent + 右侧无限画布與 3D 导演台',
      '关键人工卡点闭环：可在口播稿、视觉风格节点自动暂停审批，支持写明修改意见打回指定上游节点重做',
      '极低成本直连：支持 Claude Code / OpenAI Codex / Google Gemini 官方 CLI 会员订阅免 Key 额度，以及 DeepSeek 等高性价比纯文本模型',
      '本地离线可控制作：纯文本大模型可驱动本机 Chromium 逐帧渲染 1080P 代码动效与软件实操演示录屏 + 本机语音字幕合成，素材不出本机硬盘',
      '开源可扩展架构：工作流明文 .sop.json 保存，支持魔法积木与热扩展插件，拒绝云端黑盒锁死',
    ];
    return pickBySchema(node.outputSchema, {
      kind: 'product_workspace_facts',
      title: '造物 ZaoWu 开源产品核心能力事实清单',
      rawSummary: productFactNotes.join('\n'),
      painPoints: [
        '痛点：独立创作者制作产品片时文案、分镜、配音、剪辑工具分散，来回导入导出极易中断',
        '痛点：云端闭源生成订阅昂贵、数据隐私不可控，且成片难以局部返工调整',
      ],
      calibrationNotes: productFactNotes,
      praiseWords: ['三栏同屏联动', '人工卡点可打回', '本地 1080P 代码动效出片', '开源完全可控'],
      sceneAnchor: '真实现场软件三栏工作台录屏 + 开源工作流 JSON 与节点实时亮灯',
      avoidCliche: '禁止杜撰未经核验的 Star 数、下载量或虚假第三方评测榜单',
    });
  }

  return pickBySchema(node.outputSchema, {
    kind: 'general_research_brief',
    title: String(query || '视频创作资料').slice(0, 48),
    rawSummary: `围绕「${query || '核心主题'}」提炼核心场景与受众痛点。暂未挂载外部资料源，已启用前 3 秒痛点切入 -> 核心演示 -> 行动号召结构。`,
    painPoints: [`围绕「${query}」的前 3 秒痛点场景切入与解决对比`],
    calibrationNotes: ['前 3 秒抛出具体使用瓶颈', '中段用可看可证的操作/画面建立信任', '结尾给出明确下一步行动'],
    praiseWords: ['真实细节', '结构清晰', '直接给结果'],
    sceneAnchor: `聚焦「${String(query || '核心主题').slice(0, 24)}」的真实交互或场景切片`,
    avoidCliche: '忌空泛概念词与无证据夸大数值',
  });
}

/** 多轮引导式对话导演：无资料时追问并给快捷回答胶囊；有资料直接整理开拍参数 */
async function assistDirectorBrief({
  sop,
  userMessage,
  currentInputs = {},
  history = [],
  providerConfig = {},
  fetchImpl = globalThis.fetch,
}) {
  const msg = String(userMessage || '').trim();
  if (!msg) throw new Error('请先输入你的创作想法或需求。');

  const inputDefs = Array.isArray(sop?.inputs) ? sop.inputs : [];
  // 调用方可能把本轮用户消息也放进 history；这里剔除，避免首轮被误判为追问轮次
  const historyList = (Array.isArray(history) ? history : []).filter((m, i, arr) => (
    !(i === arr.length - 1 && m?.role === 'user' && String(m.text || '').trim() === msg)
  ));
  const hasLiveLlm = Boolean(
    providerConfig.llmModel
    && (providerConfig.baseUrl || cliBridge.parseCliTarget(providerConfig.baseUrl, providerConfig.llmModel, providerConfig.apiProtocol))
  );
  const needsModel = !hasLiveLlm;

  if (hasLiveLlm) {
    const schemaHint = inputDefs.map((f) => ({
      key: f.key,
      label: f.label,
      type: f.type,
      options: f.options || undefined,
      currentValue: currentInputs[f.key] ?? f.defaultValue ?? '',
    }));
    const sys = [
      '你是开源创作软件「造物 ZaoWu」的金牌引导导演。',
      '若用户脑中只有模糊点子、没有资料，请在 2 句之内友善引导追问关键缺失维度（如目标受众、情绪调性或时长），同时提供 2–3 个极简快捷选项供用户直接点击回复；如果核心参数已清晰，则提示用户可直接点击「开始创作并生成成片」。',
      '必须只输出合法 JSON 对象：',
      '{ "reply": "中文导演引导语", "extractedInputs": { ...对应表单 key }, "quickReplies": ["选项1", "选项2"], "readyToShoot": true/false }',
    ].join('\n');
    const recent = (Array.isArray(history) ? history : []).slice(-4).map((m) => `${m.role === 'user' ? '用户' : '导演'}：${m.text}`).join('\n');
    const usr = `当前工作流：${sop?.meta?.name || ''}\n参数定义：\n${JSON.stringify(schemaHint, null, 2)}\n\n近期对话：\n${recent || '（首轮对话）'}\n\n用户最新消息：${msg}`;

    const res = await callChatCompletion({
      baseUrl: providerConfig.baseUrl,
      apiKey: providerConfig.apiKey || '',
      model: providerConfig.llmModel,
      apiProtocol: providerConfig.apiProtocol || 'auto',
      customChatPath: providerConfig.customChatPath || '',
      customHeaders: providerConfig.customHeaders || '',
      sessionKey: `brief_${sop?.meta?.id || 'default'}`,
      systemPrompt: sys,
      userPrompt: usr,
      expectJson: true,
      fetchImpl: wrapFastStopFetch(fetchImpl),
    });
    const protocolLabel = `${PROTOCOL_LABELS[res.protocolUsed] || res.protocolUsed || ''}${res.streamUsed ? ' · SSE' : ''}`.trim();

    const parsed = extractJsonObject(res.content);
    if (parsed && typeof parsed === 'object') {
      const nextInputs = { ...currentInputs };
      const extracted = parsed.extractedInputs && typeof parsed.extractedInputs === 'object' ? parsed.extractedInputs : {};
      inputDefs.forEach((f) => {
        if (extracted[f.key] !== undefined && String(extracted[f.key]).trim() !== '') {
          nextInputs[f.key] = String(extracted[f.key]).trim();
        }
      });
      const keyFieldKeys = ['topic', 'durationSec', 'audience'].filter((k) => inputDefs.some((f) => f.key === k));
      const missingKeys = keyFieldKeys.filter((k) => !String(nextInputs[k] || '').trim());
      if (missingKeys.length > 0 && parsed.readyToShoot !== false) {
        const labels = missingKeys.map((k) => inputDefs.find((f) => f.key === k)?.label || k).join('、');
        const firstKey = missingKeys[0];
        const firstDef = inputDefs.find((f) => f.key === firstKey);
        const presetOptions = (Array.isArray(firstDef?.options) ? firstDef.options : []).slice(0, 3);
        let fallbackQuickReplies = [];
        if (presetOptions.length > 0) {
          fallbackQuickReplies = presetOptions;
        } else if (firstKey === 'durationSec') {
          fallbackQuickReplies = ['30 秒，温暖克制日常感（推荐）', '60 秒，强细节故事代入感', '15 秒，直接点题高节奏'];
        } else if (firstKey === 'audience') {
          fallbackQuickReplies = ['年轻上班族与城市家庭', '高校学生与青年群体', '中老年及家人群体'];
        }
        const firstLabel = firstDef?.label || firstKey;
        const promptReply = fallbackQuickReplies.length > 0
          ? `开拍前还差 ${labels} 没确认。先补「${firstLabel}」这一项，我就能按完整参数生成计划卡：`
          : `开拍前还差 ${labels} 没确认。请直接补充说明「${firstLabel}」，确认后我就能生成计划卡：`;
        return {
          modeUsed: 'live',
          modelUsed: res.modelUsed,
          protocolLabel,
          reply: promptReply,
          extractedInputs: nextInputs,
          quickReplies: fallbackQuickReplies,
          readyToShoot: false,
        };
      }
      return {
        modeUsed: 'live',
        modelUsed: res.modelUsed,
        protocolLabel,
        reply: parsed.reply || '参数已整理完成，确认无误即可直接启动创作生成成片。',
        extractedInputs: nextInputs,
        quickReplies: Array.isArray(parsed.quickReplies) ? parsed.quickReplies.slice(0, 3) : [],
        readyToShoot: parsed.readyToShoot !== false,
      };
    }
    return {
      modeUsed: 'live',
      modelUsed: res.modelUsed,
      protocolLabel,
      reply: stripReasoningTags(res.content) || '已完成梳理。',
      extractedInputs: { ...currentInputs },
      quickReplies: [],
      readyToShoot: true,
    };
  }

  // 本地免模型智能多轮引导（帮助零基础创作者理清 3 个要素再开拍）
  const nextInputs = { ...currentInputs };
  inputDefs.forEach((f) => {
    if (nextInputs[f.key] === undefined) nextInputs[f.key] = f.defaultValue || '';
  });

  const mainKey = inputDefs[0]?.key;
  const isFollowUpReply = /^(风格|时长|受众|直接|确认|温暖|节奏|30秒|60秒|15秒)/.test(msg) || historyList.length >= 2;

  if (mainKey && !isFollowUpReply) {
    nextInputs[mainKey] = msg.length > 60 ? msg.slice(0, 60) : msg;
  }
  if (/15\s*秒/.test(msg) && nextInputs.durationSec !== undefined) nextInputs.durationSec = '15 秒（4 镜头）';
  else if (/60\s*秒/.test(msg) && nextInputs.durationSec !== undefined) nextInputs.durationSec = '60 秒（10 镜头）';
  else if (/30\s*秒/.test(msg) && nextInputs.durationSec !== undefined) nextInputs.durationSec = '30 秒（6 镜头）';

  if (/筷子|早餐/.test(msg) && nextInputs.referenceFilm !== undefined) nextInputs.referenceFilm = '小事与心意 · 三幕结构';
  else if (/献血|谢谢|陌生人|善意/.test(msg) && nextInputs.referenceFilm !== undefined) nextInputs.referenceFilm = '陌生人的善意 · 三幕结构';
  else if (/洗脚|妈妈|等待|回家/.test(msg) && nextInputs.referenceFilm !== undefined) nextInputs.referenceFilm = '等待与回应 · 三幕结构';

  if (/竖屏|9:16/.test(msg) && nextInputs.ratio !== undefined) {
    const opt = (inputDefs.find((f) => f.key === 'ratio')?.options || []).find((o) => o.includes('9:16'));
    if (opt) nextInputs.ratio = opt;
  }

  if (nextInputs.audience !== undefined) {
    if (/老人|父母|农村|留守/.test(msg)) nextInputs.audience = '中老年群体与异地牵挂的家人';
    else if (/学生|校园|老师/.test(msg)) nextInputs.audience = '高校及中小学师生';
    else if (/年轻|上班族|女性|宝妈/.test(msg)) nextInputs.audience = '年轻上班族与城市家庭用户';
  }
  if (nextInputs.extraNote !== undefined && /温暖|克制|反差|痛点|不要|避免/.test(msg)) {
    nextInputs.extraNote = msg;
  }

  const turnCount = historyList.filter((m) => m.role === 'user').length;
  if (turnCount === 0 && !/30\s*秒|60\s*秒|15\s*秒/.test(msg)) {
    return {
      modeUsed: 'local_guide',
      modelUsed: '本地引导向导',
      reply: `明白！你想做「${nextInputs[mainKey] || msg}」。再确认一个小问题就能拍：你偏爱哪种节奏与时长？${needsModel ? '\n\n（当前还没有配置创作模型；可以先聊清方向，配好模型后才能真正生成成片。）' : ''}`,
      extractedInputs: nextInputs,
      quickReplies: needsModel
        ? ['30 秒，温暖克制日常感（推荐）', '60 秒，强细节故事代入感', '15 秒，直接点题高节奏', '去模型中心配置']
        : [
          '30 秒，温暖克制日常感（推荐）',
          '60 秒，强细节故事代入感',
          '15 秒，直接点题高节奏',
        ],
      readyToShoot: false,
      needsModel,
    };
  }

  if (needsModel) {
    return {
      modeUsed: 'local_guide',
      modelUsed: '本地引导向导',
      reply: '参数已经整理好了；但当前还没有可用的创作模型，无法真正生成画面与成片。请先到「模型中心」配置并测通一个大模型，配好后回复「开始生成」即可开拍。',
      extractedInputs: nextInputs,
      quickReplies: ['去模型中心配置'],
      readyToShoot: false,
      needsModel: true,
    };
  }

  return {
    modeUsed: 'local_guide',
    modelUsed: '本地引导向导',
    reply: `方案已齐全！将围绕「${nextInputs[mainKey] || msg}」分步生成剧本、画面分镜、中文配音并合成 1080P 成片。点下方「开始生成」按钮即可开拍！`,
    extractedInputs: nextInputs,
    quickReplies: [],
    readyToShoot: true,
    needsModel: false,
  };
}

/** 内部单节点真实执行调度（含 M3 生图 / 视频 / 配音 / FFmpeg 合成 MP4 与分镜级子进度上报） */
async function runNodeStep({
  node,
  sop,
  context,
  projectOutDir,
  providerConfig = {},
  ffmpegInfo = { ok: false, ffmpegPath: '', ffprobePath: '' },
  renderHtmlToPng,
  captureWebPage,
  captureAnimationFrames,
  captureAppScreenshot,
  feishuConfig,
  forceLocalNodeIds = [],
  skipVideoFallback = false,
  offlineRender = false,
  localTtsOnly = false,
  nodePromptOverrides = {},
  approvedShotAssets = null,
  redoShots = null,
  sessionObj = null,
  BrowserWindow = null,
  videoGenerator = null,
  imageGenerator = null,
  onProgress = null,
  fetchImpl = globalThis.fetch,
  abortSignal = null,
  signal = null,
}) {
  const effectiveSignal = abortSignal || signal || null;
  throwIfAborted(effectiveSignal);

  const emitProgress = (current, total, label, stage = node?.kind || 'step') => {
    if (typeof onProgress !== 'function') return;
    const safeTotal = Math.max(1, Number(total) || 1);
    const safeCurrent = Math.max(0, Math.min(safeTotal, Number(current) || 0));
    const percent = Math.max(0, Math.min(100, Math.round((safeCurrent / safeTotal) * 100)));
    try {
      onProgress({
        current: safeCurrent,
        total: safeTotal,
        percent,
        stage,
        label: String(label || ''),
      });
    } catch {}
  };

  const mappedInputs = safeResolveNodeInputs(node, context);
  const ratioStr = String(node.ratio || mappedInputs.ratio || mappedInputs.aspectRatio || context.inputs?.ratio || context.inputs?.aspectRatio || '');
  const isVertical = /9\s*[:：]\s*16|3\s*[:：]\s*4|4\s*[:：]\s*5|2\s*[:：]\s*3|竖/.test(ratioStr);
  const matchedRatioToken = /\b(16:9|9:16|1:1|4:5|3:4|4:3|2:3|3:2)\b/.exec(ratioStr)?.[1] || '';
  const resolvedAspectRatio = matchedRatioToken || (isVertical ? '9:16' : '16:9');
  const resolvedDimensions = resolveCanvasDimensions(resolvedAspectRatio, isVertical);
  const resolvedImageResolution = String(node.resolution || mappedInputs.resolution || context.inputs?.resolution || '').trim();
  const projectTitle = context.inputs?.projectTitle || context.inputs?.topic || context.inputs?.brandName || sop.meta?.name || '造物成片';
  const isForcedLocal = Array.isArray(forceLocalNodeIds) && forceLocalNodeIds.includes(node.id);
  // 整轮「本机动态预演」：零远端调用。离线模式下文本、图像、视频、配音全部走本机能力。
  const isOfflinePreview = Boolean(offlineRender);
  const extraPromptOverride = String(nodePromptOverrides?.[node.id] || '').trim();
  const effectiveLlmModel = String(node.llmModel || providerConfig.llmModel || '').trim();
  const memoryBaseDir = String(providerConfig.memoryDir || providerConfig.userDataDir || '').trim();

  // v2.0: 触发器节点（记录触发源与参数上下文，不阻断主流程）
  if (node.kind === 'trigger') {
    return {
      triggered: true,
      triggerType: String(node.triggerType || mappedInputs.triggerType || 'manual'),
      schedule: String(node.schedule || mappedInputs.schedule || ''),
      payload: mappedInputs.payload !== undefined ? mappedInputs.payload : (context.inputs || {}),
      triggeredAt: new Date().toISOString(),
    };
  }

  // v2.0: 企业数据连接器节点（优先自动路由用户上传的真实本地数据库/表格文件）
  if (node.kind === 'connector') {
    const rawAction = String(node.connectorAction || node.connector?.action || mappedInputs.action || '').trim().toLowerCase();
    const isWritebackAction = rawAction === 'writeback' || rawAction === 'optimize' || rawAction === 'apply' || rawAction === 'write' || rawAction === 'create';
    const rawFilePath = String(mappedInputs.filePath || mappedInputs.dataSource || node.connector?.filePath || context.inputs?.dataSource || '').trim();
    const rawUrl = String(mappedInputs.url || node.connector?.url || node.httpUrl || context.inputs?.adPlatformUrl || '').trim();
    const rawAssetsInput = mappedInputs.assetsInput || context.inputs?.assetsInput || '';
    const rawTalentSpec = String(mappedInputs.talentSpec || context.inputs?.talentSpec || '').trim();
    const userAssets = parseUserAssetsInput(rawAssetsInput);

    let resolvedType = String(node.connectorType || node.connector?.type || mappedInputs.connectorType || mappedInputs.type || '').trim().toLowerCase();
    let allowMockFallback = node.allowMockFallback !== undefined ? Boolean(node.allowMockFallback) : true;
    let routedFromLocalFile = false;
    let fileMissingWarning = '';

    if (!isWritebackAction && rawFilePath) {
      let existsLocalFile = false;
      try {
        existsLocalFile = fs.existsSync(rawFilePath) && fs.statSync(rawFilePath).isFile();
      } catch {
        existsLocalFile = false;
      }
      if (existsLocalFile) {
        const ext = path.extname(rawFilePath).toLowerCase();
        if (ext === '.csv' || ext === '.tsv') {
          resolvedType = 'local_csv';
          routedFromLocalFile = true;
          allowMockFallback = false;
        } else if (ext === '.json' || ext === '.jsonl' || ext === '.ndjson') {
          resolvedType = 'local_json';
          routedFromLocalFile = true;
          allowMockFallback = false;
        } else if (ext === '.sqlite' || ext === '.sqlite3' || ext === '.db') {
          resolvedType = 'local_sqlite';
          routedFromLocalFile = true;
          allowMockFallback = false;
        }
      } else {
        fileMissingWarning = `警告：未找到指定的本地数据文件「${rawFilePath}」，请确认路径是否正确。`;
      }
    }

    // 仅在未提供本地真实文件且未提供 live URL 时才允许回退 mock_ad_lab
    if (!routedFromLocalFile && rawUrl && (!resolvedType || resolvedType === 'mock_ad_lab')) {
      const explicitAdType = ['qianchuan', 'xiaohongshu', 'doudian'].includes(resolvedType);
      if (!explicitAdType) {
        resolvedType = node.connectorType && node.connectorType !== 'mock_ad_lab' ? node.connectorType : 'rest_openapi';
        allowMockFallback = false;
      }
    }

    const connSpec = {
      ...(node.connector && typeof node.connector === 'object' ? node.connector : {}),
      ...(mappedInputs.connector && typeof mappedInputs.connector === 'object' ? mappedInputs.connector : {}),
      type: resolvedType,
      url: rawUrl,
      filePath: rawFilePath,
      dbPath: rawFilePath,
      campaignId: mappedInputs.campaignId || node.connector?.campaignId || context.inputs?.campaignId || '',
      action: rawAction,
      actions: mappedInputs.actions || node.connector?.actions,
      budgetShift: mappedInputs.budgetShift || node.connector?.budgetShift,
      allowMockFallback,
    };
    const connRes = await connectorHub.executeConnector(connSpec, {
      fetchImpl,
      abortSignal: effectiveSignal,
      allowLoopback: Boolean(node.allowLoopback || connSpec.allowLoopback || /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(rawUrl)),
      airGapped: Boolean(providerConfig.airGapped || node.airGapped),
    });
    if (!connRes.ok && node.fallbackPolicy !== 'skip' && node.fallbackPolicy !== 'local') {
      throw new Error(connRes.error || `连接器「${connSpec.type || node.id}」执行失败。`);
    }
    if (connRes && typeof connRes === 'object' && connRes.ok) {
      let existingNotes = Array.isArray(connRes.calibrationNotes) ? [...connRes.calibrationNotes] : [];
      if (isWritebackAction && connRes.mode === 'mock_fallback') {
        const mp4Ref = String(mappedInputs.mp4Path || '').trim();
        existingNotes = [
          `计划 ${connSpec.campaignId || 'default'} 已完成终审模拟回写（未配置投放平台实时回写 URL，仅保留本轮真实输入结论）${mp4Ref ? `（成片：${path.basename(mp4Ref)}）` : ''}`,
        ];
      }
      if (fileMissingWarning) existingNotes.unshift(fileMissingWarning);
      if (userAssets.summaryText) existingNotes.push(userAssets.summaryText);
      if (rawTalentSpec) existingNotes.push(`人选与画面风格要求：${rawTalentSpec}`);
      if (isWritebackAction && existingNotes.length === 0) {
        const upNotes = findArrayInContext(context, 'calibrationNotes', sop);
        const mp4Ref = String(mappedInputs.mp4Path || '').trim();
        existingNotes.push(
          `计划 ${connSpec.campaignId || 'default'} 已完成终审与投放策略回写${mp4Ref ? `（成片：${path.basename(mp4Ref)}）` : ''}`,
          ...upNotes.slice(0, 4).map((x) => String(x)),
        );
      }
      return {
        ...connRes,
        ...(routedFromLocalFile ? { dataSourceRouted: resolvedType, liveFileUsed: true } : {}),
        calibrationNotes: existingNotes,
        summary: connRes.summary || existingNotes.join('；'),
        userAssets,
        assetsSummary: userAssets.summaryText,
        talentSpec: rawTalentSpec,
      };
    }
    return connRes;
  }

  // v2.0: 品牌记忆回写节点
  if (node.kind === 'memory_write') {
    const targetDir = memoryBaseDir || projectOutDir;
    const brand = String(mappedInputs.brand || mappedInputs.brandName || context.inputs?.brandName || context.inputs?.productName || 'default').trim();
    const rawEntries = Array.isArray(mappedInputs.entries) ? mappedInputs.entries : [];
    const singleContent = mappedInputs.content || mappedInputs.note || mappedInputs.summary || node.systemPrompt || '';
    const entries = rawEntries.length > 0
      ? rawEntries.map((e) => (typeof e === 'string'
        ? { brand, category: node.memoryCategory || 'note', content: e, source: `${sop?.meta?.id || 'sop'}:${node.id}` }
        : { brand, source: `${sop?.meta?.id || 'sop'}:${node.id}`, ...e }))
      : (singleContent ? [{
          brand,
          category: node.memoryCategory || mappedInputs.category || 'note',
          content: typeof singleContent === 'string' ? singleContent : JSON.stringify(singleContent),
          tags: Array.isArray(mappedInputs.tags) ? mappedInputs.tags : [],
          source: `${sop?.meta?.id || 'sop'}:${node.id}`,
        }] : []);
    const writeRes = brandMemoryStore.writeBrandMemoryBatch(targetDir, entries);
    return {
      ok: writeRes.ok,
      writtenCount: writeRes.written,
      totalCount: writeRes.total,
      brand,
      memoryFile: brandMemoryStore.resolveMemoryFile(targetDir),
      results: writeRes.results,
    };
  }

  // v2.0: 条件路由节点
  if (node.kind === 'router') {
    const routes = Array.isArray(node.routes) ? node.routes : [];
    let selectedBranch = String(node.defaultBranch || 'default');
    let matchedTarget = '';
    const evalCtx = { ...context, inputs: context.inputs || {}, mapped: mappedInputs };
    const evalCond = (cond) => {
      if (typeof cond === 'boolean') return cond;
      const raw = String(cond || '').trim();
      if (!raw) return false;
      const mEq = /^\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}\s*(==|===|!=|!==|>=|<=|>|<)\s*(.+)$/.exec(raw);
      if (mEq) {
        const left = safeInterpolate(`{{${mEq[1]}}}`, evalCtx);
        const right = mEq[3].trim().replace(/^['"]|['"]$/g, '');
        const lNum = Number(left);
        const rNum = Number(right);
        const bothNum = left !== '' && right !== '' && Number.isFinite(lNum) && Number.isFinite(rNum);
        switch (mEq[2]) {
          case '==':
          case '===': return bothNum ? lNum === rNum : String(left) === right;
          case '!=':
          case '!==': return bothNum ? lNum !== rNum : String(left) !== right;
          case '>': return bothNum && lNum > rNum;
          case '>=': return bothNum && lNum >= rNum;
          case '<': return bothNum && lNum < rNum;
          case '<=': return bothNum && lNum <= rNum;
          default: return false;
        }
      }
      const val = safeInterpolate(raw, evalCtx).trim();
      return Boolean(val && val !== 'false' && val !== '0');
    };
    for (const r of routes) {
      if (r && evalCond(r.when || r.condition)) {
        selectedBranch = String(r.branch || r.label || r.target || 'matched');
        matchedTarget = String(r.target || '');
        break;
      }
    }
    return {
      selectedBranch,
      matchedTarget,
      evaluatedAt: new Date().toISOString(),
    };
  }

  // v2.0: 批量扇出节点（对数组各项做并发批处理）
  if (node.kind === 'map_fanout') {
    const rawItems = Array.isArray(mappedInputs.items)
      ? mappedInputs.items
      : (Array.isArray(mappedInputs.shots) ? mappedInputs.shots : findArrayInContext(context, 'shots', sop));
    const concurrency = Math.max(1, Math.min(8, Number(node.concurrency) || 3));
    const results = new Array(rawItems.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < rawItems.length) {
        throwIfAborted(effectiveSignal);
        const idx = cursor++;
        const item = rawItems[idx];
        emitProgress(idx + 1, Math.max(1, rawItems.length), `批量扇出处理 ${idx + 1}/${rawItems.length}`, 'map_fanout');
        results[idx] = {
          index: idx,
          item,
          status: 'ok',
          summary: typeof item === 'string'
            ? item
            : String(item?.title || item?.shotNo || item?.name || `第 ${idx + 1} 项`),
        };
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, rawItems.length)) }, () => worker()));
    return { items: results, count: results.length, concurrency };
  }

  // v2.0: 归约汇总节点
  if (node.kind === 'reduce') {
    const upstreamEdges = (sop?.edges || []).filter((e) => e.target === node.id && e.edgeType !== 'reject');
    const collected = [];
    for (const e of upstreamEdges) {
      if (context[e.source] !== undefined) {
        collected.push({ sourceNodeId: e.source, output: stripInternalFields(context[e.source]) });
      }
    }
    const mappedItems = Array.isArray(mappedInputs.items) ? mappedInputs.items : [];
    const mergedItems = mappedItems.length > 0 ? mappedItems : collected;
    return {
      merged: mergedItems,
      count: mergedItems.length,
      sources: collected.map((c) => c.sourceNodeId),
      summary: `已归约 ${collected.length} 路上游分支（共 ${mergedItems.length} 项记录）`,
    };
  }

  // v2.0: 设计产物节点（惰性调用 design-studio-service.cjs）
  if (node.kind === 'design_artifact') {
    const designService = tryRequireOptional('./design-studio-service.cjs');
    const designSpec = {
      projectTitle,
      artifactType: node.artifactType || mappedInputs.artifactType || 'marketing_page',
      designMd: String(mappedInputs.designMd || mappedInputs.designSystem || ''),
      tokens: mappedInputs.tokens || null,
      prompt: safeInterpolate(node.systemPrompt || '', context),
      outDir: path.join(projectOutDir, 'design'),
      aspectRatio: resolvedAspectRatio,
      width: resolvedDimensions.width,
      height: resolvedDimensions.height,
    };
    if (designService) {
      const fn = designService.generateDesignArtifact || designService.generateArtifact || designService.runDesignArtifact;
      if (typeof fn === 'function') {
        return await fn(designSpec, { providerConfig, fetchImpl, signal: effectiveSignal });
      }
    }
    // 优雅兜底：生成本地设计令牌与页面骨架清单
    fs.mkdirSync(designSpec.outDir, { recursive: true });
    const manifestPath = path.join(designSpec.outDir, 'design-artifact-manifest.json');
    const manifest = {
      ok: true,
      _placeholder: true,
      artifactType: designSpec.artifactType,
      projectTitle,
      note: 'design-studio-service.cjs 尚未挂载，已生成结构化设计契约清单。',
      tokens: designSpec.tokens || {},
      createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    return { ...manifest, manifestPath, outputDir: designSpec.outDir };
  }

  // v2.0: 多模态 VLM 自动质检节点（惰性调用 vlm-qa-service.cjs，低于阈值自动局部重抽直至达标或达上限）
  if (node.kind === 'vlm_judge') {
    const vlmService = tryRequireOptional('./vlm-qa-service.cjs');
    const threshold = Number.isFinite(Number(node.passThreshold)) ? Number(node.passThreshold) : 0.75;
    const maxAttempts = Math.max(1, Math.min(5, Number(node.maxRetries || node.retryPolicy?.maxRetries) || 2));
    const shots = findArrayInContext(context, 'shots', sop);
    const frames = Array.isArray(mappedInputs.visualFrames) && mappedInputs.visualFrames.length > 0
      ? mappedInputs.visualFrames
      : findArrayInContext(context, 'visualFrames', sop);
    const clips = Array.isArray(mappedInputs.videoClips) && mappedInputs.videoClips.length > 0
      ? mappedInputs.videoClips
      : findArrayInContext(context, 'videoClips', sop);
    const mediaList = clips.length > 0 ? clips : frames;

    if (vlmService) {
      const judgeFn = vlmService.judgeAssets || vlmService.evaluateMedia || vlmService.runVlmQa;
      if (typeof judgeFn === 'function') {
        let attempt = 0;
        let lastReport = null;
        while (attempt < maxAttempts) {
          attempt += 1;
          lastReport = await judgeFn({
            assets: mediaList,
            shots,
            threshold,
            attempt,
            criteria: safeInterpolate(node.systemPrompt || '', context),
            providerConfig,
            fetchImpl,
            signal: effectiveSignal,
          });
          const failedIndices = Array.isArray(lastReport?.failedShotIndices) ? lastReport.failedShotIndices : [];
          if (lastReport?.passed || failedIndices.length === 0 || attempt >= maxAttempts) break;
          // 局部重抽未达标镜头（仅在存在外部生图器且非离线时执行）
          if (typeof imageGenerator === 'function' && !isOfflinePreview) {
            for (const sIdx of failedIndices) {
              const targetShot = shots[sIdx];
              if (!targetShot) continue;
              const retryOut = path.join(projectOutDir, 'frames', `shot-${String(sIdx + 1).padStart(2, '0')}-qa-${attempt}.png`);
              await imageGenerator({
                shot: targetShot,
                shotIndex: sIdx,
                shotNo: targetShot.shotNo || sIdx + 1,
                prompt: `${targetShot.visualPrompt || ''}（质检重抽第 ${attempt} 次）`,
                outPngPath: retryOut,
                outPath: retryOut,
                aspectRatio: resolvedAspectRatio,
                providerConfig,
                signal: effectiveSignal,
              });
            }
          } else {
            break;
          }
        }
        return { ...(lastReport || {}), attempts: attempt, threshold };
      }
    }
    // 兜底：基于文件存在性与占位标记做确定性启发式质检
    const checks = mediaList.map((m, idx) => {
      const fp = String(m?.filePath || m?.path || '').trim();
      const exists = Boolean(fp && fs.existsSync(fp));
      const isPh = Boolean(m?.isPlaceholder || m?._placeholder);
      const score = exists ? (isPh ? 0.65 : 0.88) : 0.2;
      return {
        shotIndex: Number.isInteger(m?.shotIndex) ? m.shotIndex : idx,
        exists,
        isPlaceholder: isPh,
        score,
        passed: score >= threshold,
        reason: !exists ? '文件缺失' : (isPh ? '当前为本地占位图，建议接入真实生图/视频模型重抽' : '素材文件完整'),
      };
    });
    const avgScore = checks.length > 0
      ? Number((checks.reduce((a, c) => a + c.score, 0) / checks.length).toFixed(3))
      : 0;
    const failedShotIndices = checks.filter((c) => !c.passed).map((c) => c.shotIndex);
    return {
      ok: true,
      _placeholder: true,
      passed: failedShotIndices.length === 0 && checks.length > 0,
      threshold,
      avgScore,
      failedShotIndices,
      checks,
      note: 'vlm-qa-service.cjs 尚未挂载，已执行确定性媒体完整性与占位率质检。',
    };
  }

  // v2.0: 子工作流节点（支持内联 subSop 或按 subflowId 从 workflows 目录加载）
  if (node.kind === 'subflow') {
    const subId = String(node.subflowId || mappedInputs.subflowId || '').trim();
    let subSop = node.subSop && typeof node.subSop === 'object' ? node.subSop : null;
    if (!subSop && subId) {
      const safeId = path.basename(subId).replace(/\.sop\.json$/i, '');
      const sopPath = path.resolve(__dirname, '../../workflows', `${safeId}.sop.json`);
      if (fs.existsSync(sopPath)) {
        subSop = JSON.parse(fs.readFileSync(sopPath, 'utf8'));
      }
    }
    if (!subSop) {
      throw new Error(`子工作流节点「${node.title || node.id}」未指定有效的 subSop 或 subflowId（${subId || '空'}）。`);
    }
    // 惰性引用 workflow-runner 避免顶层循环依赖
    const wfRunner = require('./workflow-runner.cjs');
    const subRun = wfRunner.startWorkflowRun({
      sop: subSop,
      inputs: { ...(context.inputs || {}), ...(mappedInputs.inputs || mappedInputs) },
      providerConfig,
      ffmpegInfo,
      outputBaseDir: path.join(projectOutDir, 'subflows', node.id),
      offlineRender: isOfflinePreview,
      localTtsOnly,
      fetchImpl,
      abortSignal: effectiveSignal,
      imageGenerator,
      videoGenerator,
      renderHtmlToPng,
    });
    const subRes = await subRun.promise;
    return {
      ok: Boolean(subRes?.ok),
      subflowId: subSop.meta?.id || subId,
      projectOutDir: subRes?.projectOutDir || '',
      context: subRes?.context || {},
      ...(subRes?.error ? { error: subRes.error } : {}),
    };
  }

  if (node.kind === 'data') {
    const dataOut = await executeDataNode(node, sop, context, mappedInputs, fetchImpl, {
      projectOutDir,
      captureWebPage,
      feishu: feishuConfig,
      forceLocal: isForcedLocal,
      onProgress: (prog) => emitProgress(prog?.current || 1, prog?.total || 1, prog?.label || '正在整理参考资料', 'data'),
      abortSignal: effectiveSignal,
    });
    if (isForcedLocal && dataOut && typeof dataOut === 'object') {
      return { ...dataOut, _placeholder: true, fallbackMode: 'local_data_fallback' };
    }
    return dataOut;
  }

  // HTML/SVG 动效与通用 3D 白模舞台：零视频生成模型，逐帧确定性渲染后交给 FFmpeg 编码。
  if (node.kind === 'motion') {
    if (!ffmpegInfo.ok) {
      const ffErr = new Error(ffmpegInfo.error || '未检测到 FFmpeg，无法编码动效镜头。');
      ffErr.code = 'FFMPEG_MISSING';
      throw ffErr;
    }
    const { width, height } = resolvedDimensions;
    const voiceTracks = findArrayInContext(context, 'voiceTracks', sop);
    let shots = findArrayInContext(context, 'shots', sop);
    if (shots.length === 0 && context.inputs?.scriptText) {
      shots = parseScriptLinesToShots(context.inputs.scriptText, projectTitle);
    }
    const explicitScenes = [
      mappedInputs.scenes,
      mappedInputs.htmlScenes,
      resolveFromContext(context, 'motionScenes', sop),
      resolveFromContext(context, 'htmlScenes', sop),
    ].find((list) => Array.isArray(list) && list.length > 0) || [];
    const sceneInputs = explicitScenes.length > 0
      ? explicitScenes
      : (shots.length > 0 ? shots : [{
          shotNo: 1,
          title: projectTitle,
          narration: String(context.inputs?.topic || context.inputs?.productName || projectTitle || ''),
          durationSec: Number(node.durationSec) || 4,
        }]).map((shot, index, arr) => {
          const voice = voiceTracks[index];
          const baseDur = Number(shot?.durationSec) || Number(node.durationSec) || 4;
          const durationSec = Math.min(30, ffmpegComposer.resolveAlignedShotDuration({ ...shot, durationSec: baseDur }, voice, { audioMode: 'narration' }));
          const rawStage = shot?.stageSpec || shot?.stage || null;
          const wants3d = Boolean(node.preferStage3d || shot?.visualMode === 'stage3d' || rawStage);
          const resolvedStage = wants3d
            ? stage3dRenderer.buildFallbackStageSpecFromShot(
                { ...shot, durationSec, stageSpec: rawStage },
                index,
                Math.max(1, arr.length),
                { productName: context.inputs?.productName || '', projectTitle },
              )
            : null;
          return {
            shotNo: shot?.shotNo !== undefined ? shot.shotNo : index + 1,
            title: shot?.title || shot?.shotType || `镜头 ${index + 1}`,
            html: wants3d ? '' : (shot?.html || shot?.htmlScene || ''),
            stageSpec: resolvedStage,
            durationSec,
            narration: shot?.narration || shot?.vo || '',
          };
        });
    const chosenStyle = resolveSelectedStyleObject(context, sop);
    const rendered = await htmlMotionRenderer.renderMotionScenes(sceneInputs, {
      outDir: path.join(projectOutDir, 'motion'),
      width,
      height,
      fps: Math.max(1, Math.min(30, Number(node.sceneFps) || 24)),
      imageFormat: 'jpeg',
      jpegQuality: 90,
      ffmpegPath: ffmpegInfo.ffmpegPath,
      captureAnimationFrames,
      onProgress: (prog) => emitProgress(prog?.current || 1, prog?.total || 1, prog?.label || '正在渲染动效镜头', 'motion'),
      buildFallbackHtml: (shot, index) => textCreativeEngine.buildHighImpactPromoSceneHtml({
        shot,
        shotIndex: index,
        totalShots: Math.max(1, sceneInputs.length),
        projectTitle,
        chosenStyle,
        allShots: sceneInputs,
        realScreenDataUrl: '',
        width,
        height,
        showSubtitle: false,
      }),
    });
    const videoClips = rendered.clips;
    const totalDurationSec = videoClips.reduce((sum, clip) => sum + (Number(clip.durationSec) || 0), 0);
    return {
      videoClips,
      visualFrames: videoClips.map((clip) => ({
        shotNo: clip.shotNo,
        path: clip.keyframePath || clip.path,
        mediaKind: clip.keyframePath && fs.existsSync(clip.keyframePath) ? 'image' : 'video',
        source: clip.source,
        note: clip.note,
      })),
      renderMode: 'html_motion',
      totalDurationSec,
      sceneCount: videoClips.length,
      fps: rendered.fps,
      outputDir: path.join(projectOutDir, 'motion'),
    };
  }

  // LLM / 思考撰写节点；输入节点与审核节点只有显式挂了 llm 槽位才调用模型，否则走本地确定性逻辑
  const hasLiveLlm = !isForcedLocal && !isOfflinePreview && Boolean(
    effectiveLlmModel
    && (providerConfig.baseUrl || cliBridge.parseCliTarget(providerConfig.baseUrl, effectiveLlmModel, providerConfig.apiProtocol))
  );
  const usesLlm = node.kind === 'llm' || ((node.kind === 'review' || node.kind === 'input') && node.slot === 'llm');
  const nodeLanguage = /^en(-|$)/i.test(String(sop?.meta?.locale || ''));
  if (usesLlm && hasLiveLlm) {
    emitProgress(1, 1, nodeLanguage ? `Generating "${node.title || node.id}"` : `正在生成「${node.title || node.id}」内容`, 'llm');
    const renderedSystem = safeInterpolate(node.systemPrompt || (nodeLanguage ? 'Complete the creative task based on the context.' : '请根据上下文完成创作任务。'), context);
    const schemaFields = (node.outputSchema || []).map((f) => `- "${f.key}" (${f.type || 'string'}): ${f.label || f.key}`).join('\n');
    const rejInfo = context.__nodeRejectionNotes?.[node.id];
    const prevDraft = context.__rejectedPrevOutputs?.[node.id];
    const cleanPrevDraft = prevDraft ? stripInternalFields(prevDraft) : null;
    const activeRejectionNote = rejInfo?.note || context.inputs?.__reviewRejectionNote || '';

    const memoryBlock = memoryBaseDir
      ? brandMemoryStore.buildBrandMemoryContext(memoryBaseDir, {
          brand: context.inputs?.brandName || context.inputs?.productName || '',
          limit: 12,
        }).promptBlock
      : '';
    const systemPrompt = nodeLanguage
      ? [
          renderedSystem,
          memoryBlock ? `\n${memoryBlock}` : '',
          extraPromptOverride ? `\n[Additional revision request from the user]\n${extraPromptOverride}` : '',
          '',
          '[Output format]',
          'Return one valid JSON object only. Field names and meanings:',
          schemaFields || '- "result" (string): output text for this step',
        ].filter(Boolean).join('\n')
      : [
          renderedSystem,
          memoryBlock ? `\n${memoryBlock}` : '',
          extraPromptOverride ? `\n【用户补充修改要求】\n${extraPromptOverride}` : '',
          '',
          '【输出格式要求】',
          '必须严格输出一个合法 JSON 对象，字段名与含义如下：',
          schemaFields || '- "result" (string): 本环节输出正文',
        ].filter(Boolean).join('\n');

    const rejectionBlock = activeRejectionNote
      ? (nodeLanguage ? [
          `[Human review rejection - rework attempt ${rejInfo?.attempt || 1}, highest priority]`,
          rejInfo?.fromTitle ? `Review gate "${rejInfo.fromTitle}" sent back the previous output of this step. The operator's revision request:` : 'The operator sent this step back for rework. Revision request:',
          `"${activeRejectionNote}"`,
          cleanPrevDraft ? `Previous rejected draft (revise it strictly according to the notes above, e.g. longer duration, more shots or stronger product proof):\n${JSON.stringify(cleanPrevDraft, null, 2)}` : '',
        ].filter(Boolean).join('\n') : [
          `【人工审核驳回重做指令（第 ${rejInfo?.attempt || 1} 次返工 · 最高优先级）】`,
          rejInfo?.fromTitle ? `审核卡点「${rejInfo.fromTitle}」退回了本环节的上一版产出，站长明确修改要求如下：` : '站长审核后退回重做，明确修改要求如下：',
          `"${activeRejectionNote}"`,
          cleanPrevDraft ? `上一版被退回的原稿如下（请务必在此基础上严格按上述意见修改完善，例如延长时长、增加分镜或深化产品优势）：\n${JSON.stringify(cleanPrevDraft, null, 2)}` : '',
        ].filter(Boolean).join('\n'))
      : '';

    const cleanInputsForPrompt = stripInternalFields(context.inputs || {});
    const llmUserAssets = parseUserAssetsInput(mappedInputs.assetsInput || context.inputs?.assetsInput || '');
    const llmAssetsSummary = String(mappedInputs.assetsSummary || llmUserAssets.summaryText || resolveFromContext(context, 'assetsSummary', sop) || '').trim();
    const llmTalentSpec = String(mappedInputs.talentSpec || context.inputs?.talentSpec || resolveFromContext(context, 'talentSpec', sop) || '').trim();
    const contextExtraLines = [];
    if (llmAssetsSummary) {
      contextExtraLines.push(nodeLanguage ? `User reference assets:\n${llmAssetsSummary}` : `【用户上传参考素材】\n${llmAssetsSummary}`);
    }
    if (llmTalentSpec) {
      contextExtraLines.push(nodeLanguage ? `Talent & visual style requirements:\n${llmTalentSpec}` : `【人选与画面风格要求（请贯穿脚本/分镜/视觉）】\n${llmTalentSpec}`);
    }
    const userPrompt = nodeLanguage
      ? [
          rejectionBlock,
          extraPromptOverride ? `[Additional instruction for this rerun]\n${extraPromptOverride}` : '',
          `Current step: ${node.title}`,
          ...contextExtraLines,
          `Workflow input parameters:\n${JSON.stringify(cleanInputsForPrompt, null, 2)}`,
          `Directly mapped parameters:\n${JSON.stringify(mappedInputs, null, 2)}`,
          'Write all user-facing text in English.',
        ].filter(Boolean).join('\n\n')
      : [
          rejectionBlock,
          extraPromptOverride ? `【本次重跑补充指令】\n${extraPromptOverride}` : '',
          `当前环节：${node.title}`,
          ...contextExtraLines,
          `工作流输入参数：\n${JSON.stringify(cleanInputsForPrompt, null, 2)}`,
          `本环节直接引用参数：\n${JSON.stringify(mappedInputs, null, 2)}`,
        ].filter(Boolean).join('\n\n');

    const res = await callChatCompletion({
      baseUrl: providerConfig.baseUrl,
      apiKey: providerConfig.apiKey || '',
      model: effectiveLlmModel,
      apiProtocol: providerConfig.apiProtocol || 'auto',
      customChatPath: providerConfig.customChatPath || '',
      customHeaders: providerConfig.customHeaders || '',
      sessionKey: `node_${sop?.meta?.id || 'default'}_${projectTitle}`,
      systemPrompt,
      userPrompt,
      expectJson: true,
      abortSignal: effectiveSignal,
      fetchImpl: wrapFastStopFetch(fetchImpl),
    });
    const parsed = extractJsonObject(res.content);
    let llmOut;
    if (parsed && typeof parsed === 'object') {
      llmOut = parsed;
      if (Array.isArray(llmOut.shots) && llmOut.shots.length > 0) {
        llmOut.shots = normalizeShotsList(llmOut.shots, typeof llmOut.voScript === 'string' ? llmOut.voScript : '');
      }
    } else {
      const schemaList = node.outputSchema || [];
      const onlyTextField = schemaList.length <= 1 && !/array|object/i.test(String(schemaList[0]?.type || 'string'));
      if (!onlyTextField) {
        // 多字段或数组字段解析不出来时必须报错：把整段文本塞进第一个字段会让下游拿到错误类型，最后静默用模板造片
        throw new Error(`「${node.title}」的模型回复不是合法 JSON，无法取出字段：${schemaList.map((f) => f.key).join('、')}。请从该环节重跑，或换用更稳定的文本模型。`);
      }
      llmOut = { [schemaList[0]?.key || 'result']: res.content };
    }
    return attachStylePreviewsIfNeeded(llmOut, context, sop, projectTitle, projectOutDir, renderHtmlToPng);
  }

  if (node.kind === 'input') {
    return buildStructuredTextOutput(node, sop, context);
  }

  if (node.kind === 'review') {
    const upstreamPayload = resolveUpstreamReviewPayload(node, sop, context);
    if (upstreamPayload) {
      return attachStylePreviewsIfNeeded(upstreamPayload, context, sop, projectTitle, projectOutDir, renderHtmlToPng);
    }
  }

  if (node.kind === 'llm') {
    const built = buildStructuredTextOutput(node, sop, context);
    return attachStylePreviewsIfNeeded(built, context, sop, projectTitle, projectOutDir, renderHtmlToPng);
  }

  // Image 节点（U302 & X04 + U303 + AG13）：三段式拼接提示词 + 参考图收集 + 逐镜确认复用 + 透传 sessionObj/BrowserWindow
  if (node.kind === 'image') {
    const mappedShots = Array.isArray(mappedInputs.shots) && mappedInputs.shots.length > 0 ? mappedInputs.shots : [];
    const upstreamShots = mappedShots.length > 0 ? mappedShots : findArrayInContext(context, 'shots', sop);
    const mappedCharacters = Array.isArray(mappedInputs.characters) && mappedInputs.characters.length > 0 ? mappedInputs.characters : [];

    const characterSetting = formatSettingText(
      mappedInputs.characterBible
      || resolveFromContext(context, 'characterBible', sop)
      || (mappedCharacters.length > 0 ? mappedCharacters : '')
      || resolveFromContext(context, 'assetBible', sop)
      || ''
    );
    const sceneSetting = formatSettingText(
      mappedInputs.sceneBible
      || resolveFromContext(context, 'sceneBible', sop)
      || resolveFromContext(context, 'globalStyle', sop)
      || mappedInputs.styleBible
      || resolveFromContext(context, 'styleBible', sop)
      || ''
    );
    const refImagePaths = collectRefImagePaths(node, sop, context, mappedInputs);

    let shotsForVisual;
    if (upstreamShots.length > 0) {
      shotsForVisual = normalizeShotsList(upstreamShots, resolveFromContext(context, 'voScript', sop));
    } else if (mappedCharacters.length > 0) {
      shotsForVisual = mappedCharacters.map((ch, idx) => ({
        shotNo: idx + 1,
        shotType: '角色定妆图',
        durationSec: 4,
        visualPrompt: formatSettingText(ch) || `${projectTitle} 角色 ${idx + 1} 定妆图`,
        narration: '',
      }));
    } else {
      const basePrompt = formatSettingText(mappedInputs.turnaroundPrompt || mappedInputs.keyVisualPrompt || characterSetting || sceneSetting)
        || `${projectTitle} 视觉参考`;
      shotsForVisual = [{
        shotNo: 1,
        shotType: '视觉设定图',
        durationSec: 4,
        visualPrompt: basePrompt,
        narration: '',
      }];
    }

    const framesDir = path.join(projectOutDir, 'frames');
    fs.mkdirSync(framesDir, { recursive: true });
    const assetFolder = context.inputs?.assetFolder || mappedInputs.assetFolder || '';
    const folderAssets = mediaGen.scanAssetFolder(assetFolder);
    const userAssetsParsed = parseUserAssetsInput(mappedInputs.assetsInput || context.inputs?.assetsInput || '');
    const userTalentSpec = String(mappedInputs.talentSpec || context.inputs?.talentSpec || resolveFromContext(context, 'talentSpec', sop) || '').trim();
    const mappedUserMediaAssets = [
      ...userAssetsParsed.imagePaths.map((fp) => ({ fullPath: fp, fileName: path.basename(fp), kind: 'image' })),
      ...userAssetsParsed.videoPaths.map((fp) => ({ fullPath: fp, fileName: path.basename(fp), kind: 'video' })),
    ];
    const localAssets = folderAssets.length > 0 ? folderAssets : mappedUserMediaAssets;
    const targetImageModel = String(node.imageModel || providerConfig.imageModel || '').trim();
    const imgBaseUrl = providerConfig.imageBaseUrl || providerConfig.baseUrl || '';
    const imgApiKey = providerConfig.imageApiKey !== undefined ? providerConfig.imageApiKey : (providerConfig.apiKey || '');
    const imgCustomHeaders = providerConfig.imageCustomHeaders !== undefined ? providerConfig.imageCustomHeaders : (providerConfig.customHeaders || '');
    const useRemoteImg = !isForcedLocal && !isOfflinePreview && Boolean(targetImageModel && imgBaseUrl);
    const aspectRatio = resolvedAspectRatio;
    const { approvedMap, redoMap } = extractShotRedoState(node, context, approvedShotAssets, redoShots);

    const visualFrames = [];
    const shotAssets = [];
    let hasAnyPlaceholder = false;

    for (let i = 0; i < shotsForVisual.length; i++) {
      throwIfAborted(effectiveSignal);
      const shot = normalizeShot(shotsForVisual[i], i, shotsForVisual.length);
      const no = String(shot.shotNo || i + 1).padStart(2, '0');
      const redoInfo = redoMap.get(i);
      const shotVisualRaw = String(redoInfo?.prompt || shot.visualPrompt || shot.action || shot.narration || '').trim();

      const promptParts = [];
      if (characterSetting) promptParts.push(`角色设定：${characterSetting}`);
      if (userTalentSpec) promptParts.push(`人选与画面风格要求：${userTalentSpec}`);
      if (sceneSetting) promptParts.push(`场景设定：${sceneSetting}`);
      if (shotVisualRaw) promptParts.push(`本镜画面：${shotVisualRaw}`);
      if (redoInfo?.note) promptParts.push(`修改要求：${redoInfo.note}`);
      if (extraPromptOverride) promptParts.push(`补充指令：${extraPromptOverride}`);
      const composedPrompt = promptParts.join('；') || `${projectTitle} 镜 ${no}`;

      // U303: 已确认且不在 redoShots 中的镜头直接复用，不重复调用生图
      if (!redoInfo && approvedMap.has(i)) {
        emitProgress(i + 1, shotsForVisual.length, `第 ${i + 1}/${shotsForVisual.length} 镜复用已确认画面`, 'image');
        const reused = approvedMap.get(i);
        const fp = reused.filePath || reused.path;
        const isPh = Boolean(reused.isPlaceholder || reused._placeholder);
        if (isPh) hasAnyPlaceholder = true;
        visualFrames.push({
          shotNo: shot.shotNo || i + 1,
          shotIndex: i,
          path: fp,
          filePath: fp,
          mediaKind: 'image',
          source: reused.source || 'approved_reuse',
          note: reused.note || '复用已确认镜头',
          prompt: reused.prompt || composedPrompt,
          ...(isPh ? { isPlaceholder: true, _placeholder: true } : { isPlaceholder: false }),
        });
        shotAssets.push({
          shotIndex: i,
          shotNo: shot.shotNo || i + 1,
          filePath: fp,
          path: fp,
          status: 'approved',
          prompt: reused.prompt || composedPrompt,
          isPlaceholder: isPh,
          ...(isPh ? { _placeholder: true } : {}),
        });
        continue;
      }

      emitProgress(i + 1, shotsForVisual.length, `第 ${i + 1}/${shotsForVisual.length} 镜生成中`, 'image');

      // 1. 支持外部注入 imageGenerator（测试桩或扩展生图器；若用户主动选择本机保底则跳过外部生成器）
      if (!isForcedLocal && !isOfflinePreview && typeof imageGenerator === 'function') {
        const outPng = path.join(framesDir, `shot-${no}.png`);
        const genRes = await imageGenerator({
          shot,
          shotIndex: i,
          shotNo: shot.shotNo || i + 1,
          prompt: composedPrompt,
          refImagePaths,
          outPngPath: outPng,
          outPath: outPng,
          isVertical,
          aspectRatio,
          providerConfig,
          sessionObj,
          BrowserWindow,
          signal: effectiveSignal,
          abortSignal: effectiveSignal,
        });
        throwIfAborted(effectiveSignal);
        const generatedPath = typeof genRes === 'string'
          ? genRes
          : String(genRes?.filePath || genRes?.path || genRes?.imagePath || outPng);
        const isPh = Boolean(genRes && typeof genRes === 'object' && (genRes.isPlaceholder || genRes._placeholder));
        if (isPh) hasAnyPlaceholder = true;
        visualFrames.push({
          shotNo: shot.shotNo || i + 1,
          shotIndex: i,
          path: generatedPath,
          filePath: generatedPath,
          mediaKind: 'image',
          source: (genRes && typeof genRes === 'object' && genRes.source) || 'ai_image',
          note: (genRes && typeof genRes === 'object' && genRes.note) || 'AI 生图',
          prompt: composedPrompt,
          ...(isPh ? { isPlaceholder: true, _placeholder: true } : { isPlaceholder: false }),
        });
        shotAssets.push({
          shotIndex: i,
          shotNo: shot.shotNo || i + 1,
          filePath: generatedPath,
          path: generatedPath,
          status: 'generated',
          prompt: composedPrompt,
          isPlaceholder: isPh,
          ...(isPh ? { _placeholder: true } : {}),
        });
        continue;
      }

      // 2. 优先复用本地实拍素材文件夹
      if (localAssets[i]) {
        const fp = localAssets[i].fullPath;
        visualFrames.push({
          shotNo: shot.shotNo || i + 1,
          shotIndex: i,
          path: fp,
          filePath: fp,
          mediaKind: localAssets[i].kind,
          source: 'local_asset',
          note: `本地素材：${localAssets[i].fileName}`,
          prompt: composedPrompt,
          isPlaceholder: false,
        });
        shotAssets.push({
          shotIndex: i,
          shotNo: shot.shotNo || i + 1,
          filePath: fp,
          path: fp,
          status: 'generated',
          prompt: composedPrompt,
          isPlaceholder: false,
        });
        continue;
      }

      // 3. 调用远程或网页会员生图模型（透传 refImagePaths / sessionObj / BrowserWindow / signal）
      if (useRemoteImg) {
        const aiPng = path.join(framesDir, `shot-${no}.png`);
        try {
          const outFile = await mediaGen.callImageGeneration({
            baseUrl: imgBaseUrl,
            apiKey: imgApiKey,
            customHeaders: imgCustomHeaders,
            model: targetImageModel,
            prompt: composedPrompt,
            refImagePaths,
            outPngPath: aiPng,
            isVertical,
            aspectRatio,
            resolution: resolvedImageResolution,
            userDataDir: providerConfig.userDataDir || '',
            providerId: providerConfig.imageProviderId || providerConfig.providerId || '',
            signal: effectiveSignal,
            fetchImpl,
          });
          throwIfAborted(effectiveSignal);
          // B4: 兼容返回字符串路径或 { ok, filePath / path / imagePath } 对象两种形态
          if (outFile && typeof outFile === 'object' && outFile.ok === false) {
            throw new Error(outFile.error || '生图接口返回失败状态');
          }
          const finalFile = typeof outFile === 'string'
            ? (outFile.trim() || aiPng)
            : String(outFile?.filePath || outFile?.path || outFile?.imagePath || aiPng);
          const remoteIsPh = Boolean(outFile && typeof outFile === 'object' && (outFile.isPlaceholder || outFile._placeholder));
          if (remoteIsPh) hasAnyPlaceholder = true;
          visualFrames.push({
            shotNo: shot.shotNo || i + 1,
            shotIndex: i,
            path: finalFile,
            filePath: finalFile,
            mediaKind: 'image',
            source: (outFile && typeof outFile === 'object' && outFile.source) || 'ai_image',
            note: (outFile && typeof outFile === 'object' && outFile.note) || `AI 生图：${targetImageModel}`,
            prompt: composedPrompt,
            ...(remoteIsPh ? { isPlaceholder: true, _placeholder: true } : { isPlaceholder: false }),
          });
          shotAssets.push({
            shotIndex: i,
            shotNo: shot.shotNo || i + 1,
            filePath: finalFile,
            path: finalFile,
            status: 'generated',
            prompt: composedPrompt,
            isPlaceholder: remoteIsPh,
            ...(remoteIsPh ? { _placeholder: true } : {}),
          });
          continue;
        } catch (imgErr) {
          if (effectiveSignal && effectiveSignal.aborted) throw imgErr;
          // 远程生图超时或失败时回退至本地分镜预演帧（显式标记占位）
        }
      }

      // 4. 本地高分辨率中文分镜预演帧占位兜底
      const framePath = path.join(framesDir, `frame-${no}.png`);
      if (typeof renderHtmlToPng === 'function') {
        const html = mediaGen.buildStoryboardHtml({
          shot: { ...shot, visualPrompt: composedPrompt },
          index: i,
          total: shotsForVisual.length,
          projectTitle,
          isVertical,
        });
        await renderHtmlToPng(html, framePath, isVertical ? 1080 : 1920, isVertical ? 1920 : 1080);
      } else {
        fs.writeFileSync(framePath, '');
      }
      hasAnyPlaceholder = true;
      visualFrames.push({
        shotNo: shot.shotNo || i + 1,
        shotIndex: i,
        path: framePath,
        filePath: framePath,
        mediaKind: 'image',
        source: 'storyboard_frame',
        note: '分镜动态预演帧（本地占位）',
        prompt: composedPrompt,
        isPlaceholder: true,
        _placeholder: true,
      });
      shotAssets.push({
        shotIndex: i,
        shotNo: shot.shotNo || i + 1,
        filePath: framePath,
        path: framePath,
        status: 'generated',
        prompt: composedPrompt,
        isPlaceholder: true,
        _placeholder: true,
      });
    }

    const firstPrompt = shotAssets[0]?.prompt || shotsForVisual[0]?.visualPrompt || '';
    return {
      visualFrames,
      imagePaths: visualFrames.map((f) => f.filePath || f.path),
      shotAssets,
      refImagePaths,
      characterBible: characterSetting,
      sceneBible: sceneSetting,
      turnaroundPrompt: firstPrompt,
      keyVisualPrompt: firstPrompt,
      styleBible: sceneSetting,
      ...(hasAnyPlaceholder ? { _placeholder: true } : {}),
    };
  }

  // Video 节点（U301 + U303）：按分镜列表真正调用视频生成，输出 videoClips 与 shotAssets
  if (node.kind === 'video') {
    const mappedShots = Array.isArray(mappedInputs.shots) && mappedInputs.shots.length > 0 ? mappedInputs.shots : [];
    let shots = mappedShots.length > 0 ? mappedShots : findArrayInContext(context, 'shots', sop);
    if (shots.length === 0) {
      shots = parseScriptLinesToShots(context.inputs?.scriptText, projectTitle);
    }
    const mappedFrames = Array.isArray(mappedInputs.visualFrames) && mappedInputs.visualFrames.length > 0 ? mappedInputs.visualFrames : [];
    const upstreamFrames = mappedFrames.length > 0 ? mappedFrames : findArrayInContext(context, 'visualFrames', sop);
    if (shots.length === 0 && upstreamFrames.length > 0) {
      shots = upstreamFrames.map((f, idx) => ({
        shotNo: f?.shotNo || idx + 1,
        shotType: '动态镜头',
        durationSec: 4,
        visualPrompt: f?.prompt || f?.note || `${projectTitle} 镜头 ${idx + 1}`,
        narration: '',
      }));
    }
    if (shots.length === 0) {
      shots = buildStructuredTextOutput({ id: 'fallback', title: '分镜', kind: 'llm', outputSchema: [{ key: 'shots' }] }, sop, context).shots;
    }
    shots = normalizeShotsList(shots, resolveFromContext(context, 'voScript', sop));

    const targetVideoModel = String(node.videoModel || providerConfig?.videoModel || '').trim();
    const vidBaseUrl = providerConfig?.videoBaseUrl || providerConfig?.baseUrl || '';
    const vidApiKey = providerConfig?.videoApiKey !== undefined ? providerConfig.videoApiKey : (providerConfig?.apiKey || '');
    const vidCustomHeaders = providerConfig?.videoCustomHeaders !== undefined ? providerConfig.videoCustomHeaders : (providerConfig?.customHeaders || '');
    const hasConfiguredVideoModel = Boolean(targetVideoModel && vidBaseUrl);
    const hasCustomGenerator = typeof videoGenerator === 'function';
    const shouldFallbackLocalVideo = Boolean(isForcedLocal || isOfflinePreview || skipVideoFallback);

    if (shouldFallbackLocalVideo) {
      emitProgress(shots.length, shots.length, '已切换本机动态分镜预演继续', 'video');
      const placeholderAssets = shots.map((s, idx) => {
        const fp = String(upstreamFrames[idx]?.filePath || upstreamFrames[idx]?.path || '');
        return {
          shotIndex: idx,
          shotNo: s.shotNo || idx + 1,
          filePath: fp,
          path: fp,
          status: 'generated',
          prompt: String(s.visualPrompt || s.narration || '').trim(),
          isPlaceholder: true,
          _placeholder: true,
        };
      });
      return {
        videoClips: [],
        videoPaths: [],
        shotAssets: placeholderAssets,
        skippedVideoGen: true,
        fallbackMode: 'local_storyboard_motion',
        _placeholder: true,
        placeholderReason: '已选择改用本机动态预演保底引擎继续，将沿用分镜画面合成 1080P 有声成片',
      };
    }

    if (!hasCustomGenerator && !hasConfiguredVideoModel) {
      const noModelErr = new Error('未配置视频模型：请前往「设置 -> 模型中心」配置视频模型，或选择降级跳过视频生成改用本机动态分镜预演合成。');
      noModelErr.code = 'NO_VIDEO_MODEL';
      throw noModelErr;
    }

    const videosDir = path.join(projectOutDir, 'videos');
    fs.mkdirSync(videosDir, { recursive: true });
    const aspectRatio = resolvedAspectRatio;
    const characterSetting = formatSettingText(
      mappedInputs.characterBible || resolveFromContext(context, 'characterBible', sop) || ''
    );
    const sceneSetting = formatSettingText(
      mappedInputs.sceneBible || resolveFromContext(context, 'sceneBible', sop) || ''
    );
    const { approvedMap, redoMap } = extractShotRedoState(node, context, approvedShotAssets, redoShots);

    const videoClips = [];
    const shotAssets = [];
    let hasAnyPlaceholder = false;

    for (let i = 0; i < shots.length; i++) {
      throwIfAborted(effectiveSignal);
      const shot = normalizeShot(shots[i], i, shots.length);
      const no = String(shot.shotNo || i + 1).padStart(2, '0');
      const redoInfo = redoMap.get(i);
      const frameCandidate = upstreamFrames[i];
      const rawFramePath = String(frameCandidate?.filePath || frameCandidate?.path || '').trim();
      const sourceImagePath = rawFramePath && fs.existsSync(rawFramePath) ? rawFramePath : '';

      const promptParts = [];
      if (characterSetting) promptParts.push(`角色设定：${characterSetting}`);
      if (sceneSetting) promptParts.push(`场景设定：${sceneSetting}`);
      const baseShotDesc = String(redoInfo?.prompt || shot.visualPrompt || shot.action || shot.narration || '').trim();
      if (baseShotDesc) promptParts.push(`本镜画面：${baseShotDesc}`);
      if (shot.camera) promptParts.push(`运镜：${shot.camera}`);
      if (redoInfo?.note) promptParts.push(`修改要求：${redoInfo.note}`);
      if (extraPromptOverride) promptParts.push(`补充指令：${extraPromptOverride}`);
      const shotPrompt = promptParts.join('；') || `${projectTitle} 镜头 ${no}`;

      // U303: 跳过已确认且未指定重做的视频镜头
      if (!redoInfo && approvedMap.has(i)) {
        emitProgress(i + 1, shots.length, `第 ${i + 1}/${shots.length} 镜复用已确认视频`, 'video');
        const reused = approvedMap.get(i);
        const fp = reused.filePath || reused.path;
        const isPh = Boolean(reused.isPlaceholder || reused._placeholder);
        if (isPh) hasAnyPlaceholder = true;
        videoClips.push({
          shotIndex: i,
          shotNo: shot.shotNo || i + 1,
          path: fp,
          filePath: fp,
          mediaKind: 'video',
          noLoop: true,
          durationSec: Number(reused.durationSec || shot.durationSec || 4),
          source: reused.source || 'approved_reuse',
          prompt: reused.prompt || shotPrompt,
          note: reused.note || '复用已确认视频镜头',
          ...(isPh ? { isPlaceholder: true, _placeholder: true } : { isPlaceholder: false }),
        });
        shotAssets.push({
          shotIndex: i,
          shotNo: shot.shotNo || i + 1,
          filePath: fp,
          path: fp,
          status: 'approved',
          prompt: reused.prompt || shotPrompt,
          isPlaceholder: isPh,
          ...(isPh ? { _placeholder: true } : {}),
        });
        continue;
      }

      emitProgress(i + 1, shots.length, `第 ${i + 1}/${shots.length} 镜生成中`, 'video');

      const outMp4Path = path.join(videosDir, `clip-${no}.mp4`);
      let clipPath = outMp4Path;
      let clipDuration = Number(shot.durationSec) || 4;
      let modelUsed = targetVideoModel;
      let isPh = false;
      // SOP 轨视频多模态控制参数透传：Ref2V 参考图、首尾帧、分辨率与原生音频开关
      const shotRefImages = collectRefImagePaths(node, sop, context, mappedInputs);
      const firstFramePath = String(shot.firstFramePath || shot.startFramePath || sourceImagePath || '').trim();
      const nextFrameCandidate = upstreamFrames[i + 1];
      const nextFramePath = String(nextFrameCandidate?.filePath || nextFrameCandidate?.path || '').trim();
      const lastFramePath = String(shot.lastFramePath || shot.endFramePath || (node.useNextFrameAsEnd && nextFramePath && fs.existsSync(nextFramePath) ? nextFramePath : '') || '').trim();
      const resolvedVideoResolution = String(node.resolution || shot.resolution || mappedInputs.resolution || context.inputs?.resolution || `${resolvedDimensions.width}x${resolvedDimensions.height}`).trim();
      const wantNativeAudio = node.nativeAudio !== undefined
        ? Boolean(node.nativeAudio)
        : (shot.nativeAudio !== undefined ? Boolean(shot.nativeAudio) : (node.generateAudio !== undefined ? Boolean(node.generateAudio) : String(context.inputs?.audioMode || sop?.meta?.audioMode || '').toLowerCase() === 'video_native'));

      if (hasCustomGenerator) {
        const genRes = await videoGenerator({
          shot,
          shotIndex: i,
          shotNo: shot.shotNo || i + 1,
          prompt: shotPrompt,
          imagePath: sourceImagePath,
          firstFramePath,
          ...(lastFramePath ? { lastFramePath } : {}),
          ...(shotRefImages.length > 0 ? { refImagePaths: shotRefImages } : {}),
          resolution: resolvedVideoResolution,
          nativeAudio: wantNativeAudio,
          generateAudio: wantNativeAudio,
          durationSec: clipDuration,
          aspectRatio,
          width: resolvedDimensions.width,
          height: resolvedDimensions.height,
          outMp4Path,
          providerConfig,
          sessionObj,
          BrowserWindow,
          signal: effectiveSignal,
          abortSignal: effectiveSignal,
        });
        throwIfAborted(effectiveSignal);
        if (typeof genRes === 'string') {
          clipPath = genRes;
        } else if (genRes && typeof genRes === 'object') {
          clipPath = String(genRes.videoPath || genRes.filePath || genRes.path || outMp4Path);
          if (Number(genRes.durationSec) > 0) clipDuration = Number(genRes.durationSec);
          if (genRes.modelUsed) modelUsed = String(genRes.modelUsed);
          isPh = Boolean(genRes.isPlaceholder || genRes._placeholder);
        }
      } else {
        const genRes = await mediaGen.callVideoGeneration({
          baseUrl: vidBaseUrl,
          apiKey: vidApiKey,
          customHeaders: vidCustomHeaders,
          model: targetVideoModel,
          prompt: shotPrompt,
          imagePath: sourceImagePath,
          firstFramePath,
          ...(lastFramePath ? { lastFramePath } : {}),
          ...(shotRefImages.length > 0 ? { refImagePaths: shotRefImages } : {}),
          resolution: resolvedVideoResolution,
          nativeAudio: wantNativeAudio,
          generateAudio: wantNativeAudio,
          durationSec: clipDuration,
          aspectRatio,
          outMp4Path,
          ffmpegPath: ffmpegInfo?.ffmpegPath || '',
          ffprobePath: ffmpegInfo?.ffprobePath || '',
          userDataDir: providerConfig.userDataDir || '',
          providerId: providerConfig.videoProviderId || providerConfig.providerId || '',
          signal: effectiveSignal,
          fetchImpl,
        });
        throwIfAborted(effectiveSignal);
        clipPath = String(genRes?.videoPath || genRes?.filePath || outMp4Path);
        if (Number(genRes?.durationSec) > 0) clipDuration = Number(genRes.durationSec);
        if (genRes?.modelUsed) modelUsed = String(genRes.modelUsed);
        isPh = Boolean(genRes?.isPlaceholder || genRes?._placeholder);
        if (genRes && typeof genRes === 'object') {
          if (Number(genRes.requestedDurationSec) > 0) {
            shot.requestedDurationSec = Number(genRes.requestedDurationSec);
          }
          if (Number(genRes.actualDurationSec) > 0) {
            shot.actualDurationSec = Number(genRes.actualDurationSec);
          }
        }
      }

      if (isPh) hasAnyPlaceholder = true;
      videoClips.push({
        shotIndex: i,
        shotNo: shot.shotNo || i + 1,
        path: clipPath,
        filePath: clipPath,
        mediaKind: 'video',
        noLoop: true,
        durationSec: clipDuration,
        ...(Number(shot.requestedDurationSec) > 0 ? { requestedDurationSec: Number(shot.requestedDurationSec) } : {}),
        ...(Number(shot.actualDurationSec) > 0 ? { actualDurationSec: Number(shot.actualDurationSec) } : {}),
        source: 'ai_video',
        prompt: shotPrompt,
        note: `AI 视频：${modelUsed || 'video'}`,
        ...(isPh ? { isPlaceholder: true, _placeholder: true } : { isPlaceholder: false }),
      });
      shotAssets.push({
        shotIndex: i,
        shotNo: shot.shotNo || i + 1,
        filePath: clipPath,
        path: clipPath,
        status: 'generated',
        prompt: shotPrompt,
        isPlaceholder: isPh,
        ...(isPh ? { _placeholder: true } : {}),
      });
    }

    return {
      videoClips,
      videoPaths: videoClips.map((c) => c.filePath || c.path),
      shotAssets,
      modelUsed: targetVideoModel || (hasCustomGenerator ? 'custom_video_generator' : ''),
      ...(hasAnyPlaceholder ? { _placeholder: true } : {}),
    };
  }

  // TTS 节点：逐镜真实合成音频文件并对齐 VTT（自动应用项目/SOP 角色音色表）
  if (node.kind === 'tts') {
    let shots = findArrayInContext(context, 'shots', sop);
    if (shots.length === 0 && context.inputs?.scriptText) {
      shots = parseScriptLinesToShots(context.inputs.scriptText, projectTitle);
    }
    const activeCast = context.inputs?.voiceCast || sop?.meta?.voiceCast || [];
    if (Array.isArray(activeCast) && activeCast.length > 0) {
      shots = applyVoiceCastToShots(shots, activeCast);
    }
    const ttsTalentSpec = String(mappedInputs.talentSpec || context.inputs?.talentSpec || resolveFromContext(context, 'talentSpec', sop) || '').trim();
    if (ttsTalentSpec) {
      shots = shots.map((s) => (s && typeof s === 'object' ? { ...s, voiceStyleHint: s.voiceStyleHint || ttsTalentSpec } : s));
    }
    const audioDir = path.join(projectOutDir, 'audio');
    // 本机预演 / 离线 / 用户只允许本机配音时，清空远端 TTS 运行时并强制 localOnly，绝不发网络请求。
    const useLocalTts = Boolean(isForcedLocal || isOfflinePreview || localTtsOnly);
    const ttsProviderConfig = useLocalTts
      ? { ...providerConfig, ttsModel: '', ttsBaseUrl: '', ttsApiKey: '', ttsProtocol: '', ttsEndpoint: '', ttsVoiceId: '', ttsDefaultVoiceId: '', ttsCustomHeaders: '' }
      : providerConfig;
    const voiceTracks = [];
    for (let i = 0; i < shots.length; i++) {
      throwIfAborted(effectiveSignal);
      emitProgress(i + 1, shots.length, `第 ${i + 1}/${shots.length} 镜配音合成中`, 'tts');
      const shotItem = shots[i];
      const shotTtsCfg = (!useLocalTts && shotItem?.ttsModel)
        ? { ...ttsProviderConfig, ttsModel: shotItem.ttsModel }
        : ttsProviderConfig;
      voiceTracks.push(await ttsEngine.synthesizeShotAudio({
        shot: shotItem,
        index: i,
        outDir: audioDir,
        providerConfig: shotTtsCfg,
        ffmpegPath: ffmpegInfo.ffmpegPath,
        ffprobePath: ffmpegInfo.ffprobePath,
        localOnly: useLocalTts,
        fetchImpl,
      }));
    }
    const ending = resolveFromContext(context, 'endingLine', sop) || resolveFromContext(context, 'sloganLine', sop) || '';
    const subs = ffmpegComposer.buildAlignedSubtitles(shots, voiceTracks, ending);
    return {
      voiceTracks,
      vttText: subs.vttText,
      voiceGuide: voiceTracks.map((v, i) => `镜 ${i + 1}（${v.durationSec.toFixed(1)}s · ${v.engineUsed}）`),
    };
  }

  // Compose 成片节点：真用 FFmpeg 合成 1080P MP4，优先拼接上游 videoClips！
  if (node.kind === 'compose') {
    if (!ffmpegInfo.ok) {
      const ffErr = new Error(ffmpegInfo.error || '未检测到 FFmpeg，无法合成 MP4 成片。');
      ffErr.code = 'FFMPEG_MISSING';
      throw ffErr;
    }

    const upstreamNodes = Array.isArray(sop?.nodes) ? sop.nodes : [];
    const hasSkippedTtsNode = upstreamNodes.some((n) => n?.kind === 'tts' && context?.[n.id]?._skipped === true);
    const hasSkippedImageNode = upstreamNodes.some((n) => n?.kind === 'image' && context?.[n.id]?._skipped === true);
    // 本机预演、只允许本机配音、或用户跳过了 TTS 环节时，compose 的自动补配音也必须走本机，不再请求远端 TTS。
    const composeLocalTts = Boolean(isForcedLocal || isOfflinePreview || localTtsOnly || hasSkippedTtsNode);
    const effectiveTtsConfig = composeLocalTts
      ? { ...providerConfig, ttsModel: '', ttsBaseUrl: '', ttsApiKey: '', ttsProtocol: '', ttsEndpoint: '', ttsVoiceId: '', ttsDefaultVoiceId: '', ttsCustomHeaders: '' }
      : providerConfig;
    const effectiveVisualConfig = (isForcedLocal || isOfflinePreview || skipVideoFallback || hasSkippedImageNode)
      ? { ...providerConfig, imageModel: '', imageBaseUrl: '', imageApiKey: '' }
      : providerConfig;

    let shots = findArrayInContext(context, 'shots', sop);
    if (shots.length === 0) {
      shots = parseScriptLinesToShots(context.inputs?.scriptText, projectTitle);
    }
    if (shots.length === 0) {
      shots = buildStructuredTextOutput({ id: 'fallback', title: '分镜', kind: 'llm', outputSchema: [{ key: 'shots' }] }, sop, context).shots;
    }
    const voCtx = resolveFromContext(context, 'voScript', sop);
    shots = normalizeShotsList(shots, voCtx);
    const composeCast = context.inputs?.voiceCast || sop?.meta?.voiceCast || [];
    if (Array.isArray(composeCast) && composeCast.length > 0) {
      shots = applyVoiceCastToShots(shots, composeCast);
    }

    const prevCompose = findLatestComposeOutput(context, sop);
    const isDeliveryOnlyNode = Boolean(
      prevCompose
      && fs.existsSync(prevCompose.mp4Path)
      && fs.statSync(prevCompose.mp4Path).size > 8192
      && (/交付|归档|导出|deliver|archive|export/i.test(`${node.id} ${node.title}`) || prevCompose.renderMode === 'text_code_motion'),
    );
    if (isDeliveryOnlyNode) {
      emitProgress(1, 1, '正在整理成片交付物与通告单', 'compose');
      fs.mkdirSync(projectOutDir, { recursive: true });
      const deliveredMp4 = path.join(projectOutDir, 'video-1080p.mp4');
      if (path.resolve(prevCompose.mp4Path) !== path.resolve(deliveredMp4)) {
        fs.copyFileSync(prevCompose.mp4Path, deliveredMp4);
      }
      const prevFrames = Array.isArray(prevCompose.visualFrames) && prevCompose.visualFrames.length > 0
        ? prevCompose.visualFrames
        : findArrayInContext(context, 'visualFrames', sop);
      const prevVoices = findArrayInContext(context, 'voiceTracks', sop);
      const ending = resolveFromContext(context, 'endingLine', sop) || resolveFromContext(context, 'sloganLine', sop) || '';
      const subs = prevCompose.vttText && prevCompose.vttText.trim().length > 10
        ? { vttText: prevCompose.vttText, totalDurationSec: prevCompose.totalDurationSec }
        : ffmpegComposer.buildAlignedSubtitles(shots, prevVoices, ending);
      const vttPath = prevCompose.vttPath || path.join(projectOutDir, 'subtitles.zh.vtt');
      if (!fs.existsSync(vttPath) || fs.statSync(vttPath).size < 16) {
        fs.writeFileSync(vttPath, subs.vttText || 'WEBVTT\n', 'utf8');
      }
      const callSheetPath = prevCompose.callSheetPath || path.join(projectOutDir, '拍摄通告单.html');
      if (!fs.existsSync(callSheetPath)) {
        fs.writeFileSync(
          callSheetPath,
          ffmpegComposer.buildCallSheetHtml({
            projectTitle,
            shots,
            visualFrames: prevFrames,
            totalDurationSec: subs.totalDurationSec || prevCompose.totalDurationSec || 30,
            mp4FileName: path.basename(deliveredMp4),
          }),
          'utf8',
        );
      }
      return {
        mp4Path: deliveredMp4,
        vttPath,
        callSheetPath,
        vttText: subs.vttText || '',
        totalDurationSec: prevCompose.totalDurationSec || subs.totalDurationSec || 0,
        visualFrames: prevFrames,
        outputDir: projectOutDir,
        renderMode: prevCompose.renderMode || 'delivered_from_upstream',
        deliveryMode: prevCompose.deliveryMode || 'delivered_from_upstream',
      };
    }

    let voiceTracks = findArrayInContext(context, 'voiceTracks', sop);
    const hasAnyNarration = shots.some((s) => Boolean(String(s?.narration || '').trim()));
    const rawComposeMode = String(context.inputs?.audioMode || sop?.meta?.audioMode || node.audioMode || '').trim().toLowerCase();
    const skipAutoTts = rawComposeMode === 'keep_native'
      || rawComposeMode === 'mix_native_bgm'
      || rawComposeMode === 'video_native'
      || rawComposeMode === 'bgm_only';
    if (voiceTracks.length === 0 && hasAnyNarration && !skipAutoTts) {
      voiceTracks = [];
      const audioDir = path.join(projectOutDir, 'audio');
      for (let i = 0; i < shots.length; i++) {
        throwIfAborted(effectiveSignal);
        emitProgress(i + 1, shots.length, `第 ${i + 1}/${shots.length} 镜配音合成中`, 'compose');
        const shotItem = shots[i];
        const shotTtsCfg = (!composeLocalTts && shotItem?.ttsModel)
          ? { ...effectiveTtsConfig, ttsModel: shotItem.ttsModel }
          : effectiveTtsConfig;
        voiceTracks.push(await ttsEngine.synthesizeShotAudio({
          shot: shotItem,
          index: i,
          outDir: audioDir,
          providerConfig: shotTtsCfg,
          ffmpegPath: ffmpegInfo.ffmpegPath,
          ffprobePath: ffmpegInfo.ffprobePath,
          localOnly: composeLocalTts,
          fetchImpl,
        }));
      }
    }

    const upstreamVideoClips = findArrayInContext(context, 'videoClips', sop);
    const wantsCodeMotion = /动效|HTML|Canvas|代码渲染|文本大模型出视频|宣传|录屏/.test(String(node.title + node.systemPrompt))
      && !context.inputs?.assetFolder
      && upstreamVideoClips.length === 0;
    if (wantsCodeMotion && typeof captureAnimationFrames === 'function') {
      const chosenStyle = resolveSelectedStyleObject(context, sop);
      const framesDir = path.join(projectOutDir, 'frames');
      fs.mkdirSync(framesDir, { recursive: true });
      let realScreenDataUrl = '';
      if (typeof captureAppScreenshot === 'function') {
        try {
          const liveShot = await captureAppScreenshot(path.join(framesDir, '_app_live_screen.png'));
          if (liveShot && fs.existsSync(liveShot) && fs.statSync(liveShot).size > 2048) {
            realScreenDataUrl = `data:image/png;base64,${fs.readFileSync(liveShot).toString('base64')}`;
          }
        } catch {}
      }
      const { width, height } = resolvedDimensions;
      const segFrames = [];

      for (let i = 0; i < shots.length; i++) {
        throwIfAborted(effectiveSignal);
        emitProgress(i + 1, shots.length + 1, `第 ${i + 1}/${shots.length} 镜动效渲染中`, 'compose');
        const shot = shots[i];
        const voice = voiceTracks[i];
        const dur = ffmpegComposer.resolveAlignedShotDuration(shot, voice, { audioMode: 'narration' });
        const no = String(shot?.shotNo || i + 1).padStart(2, '0');
        const sceneHtml = textCreativeEngine.buildHighImpactPromoSceneHtml({
          shot,
          shotIndex: i,
          totalShots: shots.length,
          projectTitle,
          chosenStyle,
          allShots: shots,
          realScreenDataUrl,
          width,
          height,
          showSubtitle: false,
        });
        const motionClipPath = path.join(projectOutDir, `_motion-clip-${no}.mp4`);
        const keyframePath = path.join(framesDir, `frame-${no}.png`);
        await textCreativeEngine.renderHtmlAnimationToMp4({
          html: sceneHtml,
          outMp4Path: motionClipPath,
          durationSec: dur,
          fps: 12,
          width,
          height,
          ffmpegPath: ffmpegInfo.ffmpegPath,
          captureAnimationFrames,
          audioPath: voice?.audioPath || '',
          keyframeOutPath: keyframePath,
        });
        segFrames.push({
          shotNo: shot.shotNo || i + 1,
          path: motionClipPath,
          keyframePath,
          mediaKind: 'video',
          noLoop: true,
          source: 'code_motion',
          note: `${shot.shotType || '代码动效'}（含实操录屏与字幕）`,
        });
      }

      emitProgress(shots.length + 1, shots.length + 1, '正在合成 1080P 有声成片', 'compose');
      const ending = resolveFromContext(context, 'endingLine', sop) || resolveFromContext(context, 'sloganLine', sop) || '';
      const composed = await ffmpegComposer.composeFilm({
        ffmpegPath: ffmpegInfo.ffmpegPath,
        ffprobePath: ffmpegInfo.ffprobePath || '',
        projectTitle,
        shots,
        visualFrames: segFrames,
        voiceTracks,
        endingLine: ending,
        outDir: projectOutDir,
        isVertical,
        aspectRatio: resolvedAspectRatio,
        width: resolvedDimensions.width,
        height: resolvedDimensions.height,
        burnSubtitles: false,
        addTechBgm: true,
        audioMode: context.inputs?.audioMode || sop?.meta?.audioMode || node.audioMode || '',
      });
      const motionOutPath = path.join(projectOutDir, 'final-motion-1080p.mp4');
      try { fs.copyFileSync(composed.mp4Path, motionOutPath); } catch {}
      const displayFrames = segFrames.map((sf) => ({
        shotNo: sf.shotNo,
        path: fs.existsSync(sf.keyframePath) ? sf.keyframePath : sf.path,
        mediaKind: fs.existsSync(sf.keyframePath) ? 'image' : 'video',
        source: 'code_motion',
        note: sf.note,
      }));
      return {
        mp4Path: composed.mp4Path,
        motionMp4Path: motionOutPath,
        vttPath: composed.vttPath,
        callSheetPath: composed.callSheetPath,
        vttText: composed.vttText,
        totalDurationSec: composed.totalDurationSec,
        visualFrames: displayFrames,
        voiceTracks,
        outputDir: projectOutDir,
        renderMode: 'text_code_motion',
      };
    }

    // U301: 若上游存在有效 videoClips，优先按分镜传给 ffmpeg-composer 拼接；缺口镜头再由上游静态画面或补图兜底
    const rawMappedClips = Array.isArray(mappedInputs.videoClips) && mappedInputs.videoClips.length > 0
      ? mappedInputs.videoClips
      : [];
    const rawUpstreamClips = rawMappedClips.length > 0
      ? rawMappedClips
      : findArrayInContext(context, 'videoClips', sop);
    const validVideoClips = rawUpstreamClips
      .map((clip, idx) => normalizeVideoClipEntry(clip, idx))
      .filter(Boolean);

    // 保留上游已有的合法画面帧；仅当覆盖不了全部分镜时补齐缺口分镜，绝不丢弃用户实拍图或已出图
    let visualFrames = findArrayInContext(context, 'visualFrames', sop);
    // 上游占位图（例如“核心画面”单张设定图）的数量和本次分镜数不一致时，其镜号角标（如 SHOT 01 / 01）会顶替第 1 镜造成穿帮，一律丢弃重渲染；真实图片/视频不受影响。
    const frameSetMismatch = visualFrames.length !== shots.length;
    const validVisualFrames = visualFrames.filter((f) => f && f.path && fs.existsSync(f.path)
      && !(frameSetMismatch && (f.isPlaceholder || f._placeholder)));

    if (validVideoClips.length > 0) {
      // B2: 严格按 shotIndex 映射视频与静态图，禁止 validVideoClips[i] 错位借镜
      const clipByIndex = new Map();
      validVideoClips.forEach((c, idx) => {
        const sIdx = Number.isInteger(c.shotIndex) ? c.shotIndex : idx;
        clipByIndex.set(sIdx, c);
      });
      const frameByIndex = new Map();
      validVisualFrames.forEach((f, idx) => {
        const sIdx = Number.isInteger(f.shotIndex) ? f.shotIndex : (Number(f.shotNo) > 0 ? Number(f.shotNo) - 1 : idx);
        frameByIndex.set(sIdx, f);
      });
      const mergedFrames = [];
      for (let i = 0; i < shots.length; i++) {
        const clip = clipByIndex.get(i);
        if (clip) {
          mergedFrames.push(clip);
        } else if (frameByIndex.has(i)) {
          mergedFrames.push(frameByIndex.get(i));
        }
      }
      if (mergedFrames.length < shots.length) {
        emitProgress(1, 2, `正在补齐 ${shots.length} 镜分镜素材`, 'compose');
        visualFrames = await mediaGen.resolveShotVisuals({
          shots,
          assetFolder: context.inputs?.assetFolder || '',
          projectTitle,
          isVertical,
          aspectRatio: resolvedAspectRatio,
          outDir: path.join(projectOutDir, 'frames-fill'),
          providerConfig: effectiveVisualConfig,
          existingFrames: mergedFrames,
          renderHtmlToPng,
          fetchImpl,
        });
      } else {
        visualFrames = mergedFrames;
      }
    } else if (validVisualFrames.length < shots.length) {
      emitProgress(1, 2, `正在准备 ${shots.length} 镜视觉画面`, 'compose');
      visualFrames = await mediaGen.resolveShotVisuals({
        shots,
        assetFolder: context.inputs?.assetFolder || '',
        projectTitle,
        isVertical,
        aspectRatio: resolvedAspectRatio,
        outDir: validVisualFrames.length > 0 ? path.join(projectOutDir, 'frames-fill') : path.join(projectOutDir, 'frames'),
        providerConfig: effectiveVisualConfig,
        existingFrames: validVisualFrames,
        renderHtmlToPng,
        fetchImpl,
      });
    } else {
      visualFrames = validVisualFrames;
    }

    emitProgress(2, 2, `正在合成 ${resolvedDimensions.width}x${resolvedDimensions.height} 成片（共 ${shots.length} 镜）`, 'compose');
    const ending = resolveFromContext(context, 'endingLine', sop) || resolveFromContext(context, 'sloganLine', sop) || '';
    const composed = await ffmpegComposer.composeFilm({
      ffmpegPath: ffmpegInfo.ffmpegPath,
      ffprobePath: ffmpegInfo.ffprobePath || '',
      projectTitle,
      shots,
      visualFrames,
      videoClips: validVideoClips,
      voiceTracks,
      endingLine: ending,
      outDir: projectOutDir,
      isVertical,
      aspectRatio: resolvedAspectRatio,
      width: resolvedDimensions.width,
      height: resolvedDimensions.height,
      addTechBgm: true,
      bgmVolume: 0.22,
      audioMode: context.inputs?.audioMode || sop?.meta?.audioMode || node.audioMode || '',
    });

    // B2: 逐镜精确标注局部占位，杜绝局部占位漏标
    const placeholderShots = [];
    visualFrames.forEach((f, idx) => {
      if (f && (f.isPlaceholder || f._placeholder)) {
        placeholderShots.push(Number.isInteger(f.shotIndex) ? f.shotIndex : (Number(f.shotNo) > 0 ? Number(f.shotNo) - 1 : idx));
      }
    });
    const allPlaceholder = visualFrames.length > 0 && placeholderShots.length === visualFrames.length;
    const partialPlaceholder = placeholderShots.length > 0 && !allPlaceholder;
    const deliveryMode = validVideoClips.length > 0
      ? 'final_video'
      : (allPlaceholder ? 'placeholder_preview' : 'image_compose');
    return {
      mp4Path: composed.mp4Path,
      vttPath: composed.vttPath,
      callSheetPath: composed.callSheetPath,
      vttText: composed.vttText,
      totalDurationSec: composed.totalDurationSec,
      width: resolvedDimensions.width,
      height: resolvedDimensions.height,
      aspectRatio: resolvedAspectRatio,
      visualFrames,
      ...(validVideoClips.length > 0 ? { videoClips: validVideoClips } : {}),
      voiceTracks,
      outputDir: projectOutDir,
      deliveryMode,
      partialPlaceholder,
      placeholderShots,
      ...(allPlaceholder
        ? { _placeholder: true, placeholderReason: '画面来自本地占位图，结果为分镜预演占位片，不是正式成片。' }
        : (partialPlaceholder
          ? { _placeholder: true, placeholderReason: `第 ${placeholderShots.map((s) => s + 1).join('、')} 镜使用了本地占位素材，存在局部占位，请重点复核或重抽。` }
          : {})),
    };
  }

  return buildStructuredTextOutput(node, sop, context);
}

/**
 * 包装 fetchImpl 以对 HTTP 402/余额不足/配额耗尽及硬断网进行 1 次快速止损，避免底层重试矩阵重复探测。
 */
function wrapFastStopFetch(fetchImpl) {
  const baseFetch = typeof fetchImpl === 'function'
    ? fetchImpl
    : (typeof globalThis.fetch === 'function' ? globalThis.fetch : null);
  if (!baseFetch) return fetchImpl;
  if (baseFetch._zaowuFastStopWrapped) return baseFetch;

  const wrappedFetch = async (...args) => {
    let res;
    try {
      res = await baseFetch(...args);
    } catch (netErr) {
      if (netErr && typeof netErr === 'object') {
        const msg = String(netErr.message || netErr.code || '');
        const code = String(netErr.code || '');
        const isAbort = netErr.name === 'AbortError' || netErr.aborted === true || netErr.code === 'ABORT_ERR';
        // 仅对确定性 DNS/不可达/无网硬故障做快速止损；ECONNRESET/ETIMEDOUT/普通 fetch failed 属于瞬时网络抖动，禁止误标硬中止。
        const isHardNetDown = /ENOTFOUND|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ERR_INTERNET_DISCONNECTED|getaddrinfo/i.test(`${code} ${msg}`);
        if (!isAbort && isHardNetDown) {
          netErr.isHardAbort = true;
        }
      }
      throw netErr;
    }

    if (res && !res.ok && typeof res.clone === 'function') {
      const status = Number(res.status || 0);
      let bodyText = '';
      if (status === 402 || status === 429 || status >= 400) {
        try {
          bodyText = await res.clone().text();
        } catch {
          bodyText = '';
        }
      }
      const isProtocolMismatch = status !== 402
        && /does not allow \/|not allow .* dispatch|unsupported protocol|endpoint .* not|route .* not|<!doctype html|<html/i.test(bodyText);
      const isBalanceOrBilling = status === 402
        || /insufficient[\s_-]*balance|payment\s*required|billing.*(?:limit|disabled|exceeded)|余额不足|欠费/i.test(bodyText);
      const isQuotaOrLimit = /free-limit|free\s+usage\s+limit|usage[\s_-]*limit|limit reached|quota[\s_-]*exceeded|insufficient[\s_-]*quota|配额耗尽|额度用尽|额度已用尽|额度不足/i.test(bodyText);

      if (!isProtocolMismatch && (isBalanceOrBilling || isQuotaOrLimit)) {
        const snippet = String(bodyText || '')
          .replace(/\b(sk|oc|pk|rk|ak|ghp|AIza)[a-zA-Z0-9_-]{8,}\b/g, '$1-***')
          .replace(/(Bearer\s+)[a-zA-Z0-9._-]{8,}/gi, '$1***')
          .slice(0, 240);
        const prefix = isBalanceOrBilling
          ? `账户余额不足 (HTTP ${status || 402})`
          : `模型额度或配额已用尽 (HTTP ${status || 429})`;
        const err = new Error(`${prefix}：${snippet || '请求被上游拒绝'}`);
        err.httpStatus = status || 402;
        err.isHardAbort = true;
        err.isRateLimited = true;
        err.rawError = snippet;
        throw err;
      }
    }

    return res;
  };
  wrappedFetch._zaowuFastStopWrapped = true;
  return wrappedFetch;
}

module.exports = {
  resolveCanvasDimensions,
  collectRefImagePaths,
  safeInterpolate,
  safeResolveNodeInputs,
  executeDataNode,
  assistDirectorBrief,
  runNodeStep,
  wrapFastStopFetch,
};
