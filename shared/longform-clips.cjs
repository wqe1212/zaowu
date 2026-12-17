'use strict';
/**
 * 长文 / 网页 / 长资料转口播切片矩阵的纯逻辑层（无 Electron / 无文件 IO）：
 * - 规整长文（txt / md / html），按非空白字符计字数（原规格 ≥ 2000 字）；
 * - 确定性提炼分段钩子与可编辑 3 镜口播分镜清单（不调用模型，不失真改写原文句子）；
 * - 每段切片独立指纹；改一段只改该段指纹，其他切片字节级不变；单段重做只重做该段；
 * - 同一清单输出 16:9（1920×1080）与 9:16（1080×1920）双比例 1080P。
 */
const crypto = require('crypto');

const LONGFORM_SCHEMA = 'zaowu-longform-series-v1';
const LONGFORM_TEMPLATE_VERSION = 'longform-v1';
const MIN_SOURCE_CHARS = 2000;
const MAX_CLIPS = 6;
const MIN_CLIPS = 3;
const SHOTS_PER_CLIP = 3;

const ORIENTATIONS = {
  '16:9': { key: '16:9', slug: '16x9', width: 1920, height: 1080, label: '横屏 16:9 1080P', maxFgBottomPx: 790 },
  '9:16': { key: '9:16', slug: '9x16', width: 1080, height: 1920, label: '竖屏 9:16 1080P', maxFgBottomPx: 1380 },
};
const RATIO_KEYS = Object.keys(ORIENTATIONS);

function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

/** 稳定序列化（key 字典序，去掉 undefined）。 */
function stableStringify(value) {
  if (value === null || value === undefined || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}

function decodeHtmlEntities(input) {
  return String(input || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; } })
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(Number(d)); } catch { return ''; } });
}

function stripHtml(html) {
  return decodeHtmlEntities(String(html || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, '')
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|h[1-6]|li|blockquote|tr|table|header|footer)>/gi, '\n\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<[^>]+>/g, ''));
}

function stripMarkdown(md) {
  return String(md || '')
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]{0,3}>[ \t]?/gm, '')
    .replace(/^[ \t]*([-*+]|\d+\.)[ \t]+/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)([^*_]+)\1/g, '$2')
    .replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*\|.*$/gm, '')
    .replace(/\|/g, ' ');
}

/** 规整外部长资料为纯文本（保留段落边界）。 */
function normalizeSourceText(raw, filename = '') {
  let text = String(raw === null || raw === undefined ? '' : raw).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const isHtml = /\.html?$/i.test(filename) || /<(html|body|article|p|div|h[1-6])[\s>]/i.test(text);
  if (isHtml) text = stripHtml(text);
  else if (/\.mdx?$/i.test(filename) || /^#{1,6}\s|\*\*[^*]+\*\*/m.test(text)) text = stripMarkdown(text);
  return text
    .replace(/[ \t\u3000]+\n/g, '\n')
    .replace(/\n[ \t\u3000]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 原规格字数：非空白字符数（中文文章以汉字为主）。 */
function countSourceChars(text) {
  return String(text || '').replace(/\s+/g, '').length;
}

function cleanSentence(s) {
  return String(s || '').replace(/^[\s\-*•·]+/, '').replace(/\s+/g, ' ').trim();
}

/** 小标题行（如「一、先想明白：顾客为什么要听你讲」）不当口播句子；它作为结构留在清单标题里。 */
function isHeadingLine(line) {
  const s = cleanSentence(line);
  return s.length >= 4 && s.length <= 30 && /^[一二三四五六七八九十]+、/.test(s) && !/[。！？!?；;]$/.test(s);
}

/** 一个语义块可按多行/多段组织：逐行拆句并过滤小标题行。 */
function sentencesOfBlock(block) {
  const lines = String(block || '').split(/\n+/).map(cleanSentence).filter(Boolean);
  const out = [];
  for (const line of lines) {
    if (isHeadingLine(line)) continue;
    out.push(...splitSentences(line));
  }
  return out;
}

/** 按中文/英文句末标点拆句，保留标点；过短碎句并入相邻句。 */
function splitSentences(block) {
  const raw = String(block || '').replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!raw) return [];
  const parts = raw.split(/(?<=[。！？!?；;])/).map(cleanSentence).filter(Boolean);
  const out = [];
  for (const p of parts) {
    if (out.length && p.length < 6 && !/[。！？!?]$/.test(out[out.length - 1])) out[out.length - 1] += p;
    else if (out.length && out[out.length - 1].length < 6) out[out.length - 1] += p;
    else out.push(p);
  }
  return out;
}

/** 在标点处截短（不硬切半句），找不到标点时按字符截断并加省略号。 */
function shortenAtPunct(text, maxLen) {
  const s = cleanSentence(text);
  if (s.length <= maxLen) return s;
  const windowText = s.slice(0, maxLen + 1);
  const stops = ['。', '！', '？', '；', '，', '、', ',', ';', '：', ':'];
  let best = -1;
  for (const ch of stops) {
    const idx = windowText.lastIndexOf(ch);
    if (idx > best) best = idx;
  }
  if (best >= Math.ceil(maxLen * 0.45)) {
    const cut = windowText.slice(0, best + 1);
    return cut.replace(/[，,、；;：:]$/, '。');
  }
  return s.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…';
}

/** 字幕文本：口播短句，保留完整语义，不带换行。 */
function subtitleOf(text, maxLen = 34) {
  const s = cleanSentence(text);
  if (s.length <= maxLen) return s;
  return shortenAtPunct(s, maxLen);
}

function splitParagraphs(text) {
  let byBlank = String(text || '').split(/\n\s*\n+/).map((x) => x.replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (byBlank.length < 3) {
    const byLine = String(text || '').split(/\n+/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
    if (byLine.length >= 3) byBlank = byLine;
  }
  // 独立成段的小标题与下一段合并，避免标题被当成口播句子或独占一个空切片
  const merged = [];
  for (let i = 0; i < byBlank.length; i += 1) {
    const firstLineTitle = i === 0 && byBlank[i].length <= 40 && !/[。！？!?；;]/.test(byBlank[i]);
    if (isHeadingLine(byBlank[i]) || firstLineTitle) continue; // 标题/小标题只作结构，不入口播句子
    merged.push(byBlank[i]);
  }
  if (merged.length >= 3) return merged;
  // 极少分段的输入：按句子聚合成至少 3 个语义块
  const sents = splitSentences(text);
  if (!sents.length) return merged.length ? merged : byBlank;
  const total = sents.reduce((a, s) => a + s.length, 0);
  const target = Math.max(120, Math.ceil(total / MIN_CLIPS));
  const out = [];
  let cur = '';
  for (const s of sents) {
    cur += s;
    if (cur.length >= target) { out.push(cur); cur = ''; }
  }
  if (cur.trim()) {
    if (out.length >= MIN_CLIPS) out[out.length - 1] += cur; else out.push(cur);
  }
  return out;
}

/** 把过长段落按句子拆成 ≤ 800 字的子块，避免某段独占大半篇长文。 */
function normalizeBlocks(paragraphs) {
  const blocks = [];
  for (const p of paragraphs) {
    const clean = String(p || '').trim();
    if (!clean) continue;
    if (countSourceChars(clean) <= 900) { blocks.push(clean); continue; }
    const sents = splitSentences(clean);
    let cur = '';
    for (const s of sents) {
      if (cur && countSourceChars(cur + s) > 700) { blocks.push(cur); cur = ''; }
      cur += s;
    }
    if (cur.trim()) blocks.push(cur);
  }
  return blocks;
}

function defaultClipCount(totalChars, blockCount) {
  const bySize = Math.round(totalChars / 700);
  const n = Math.max(MIN_CLIPS, Math.min(MAX_CLIPS, bySize));
  return Math.max(1, Math.min(n, Math.max(1, blockCount)));
}

/** 按字数目标用动态规划把语义块均衡分成 n 组，保持原文顺序与段落完整。 */
function groupBlocks(blocks, n) {
  const m = blocks.length;
  if (n >= m) return blocks.slice();
  if (n <= 1) return [blocks.join('\n\n')];
  const counts = blocks.map((b) => countSourceChars(b));
  const pref = [0];
  for (const c of counts) pref.push(pref[pref.length - 1] + c);
  const total = pref[m] || 1;
  const avg = total / n;
  const cost = (a, b) => { const c = pref[b] - pref[a]; return (c - avg) * (c - avg); };
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(Infinity));
  const cut = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(-1));
  dp[0][0] = 0;
  for (let g = 1; g <= n; g += 1) {
    for (let j = g; j <= m - (n - g); j += 1) {
      for (let i = g - 1; i < j; i += 1) {
        if (!Number.isFinite(dp[g - 1][i])) continue;
        const v = dp[g - 1][i] + cost(i, j);
        if (v < dp[g][j]) { dp[g][j] = v; cut[g][j] = i; }
      }
    }
  }
  const bounds = [];
  let j = m;
  for (let g = n; g >= 1; g -= 1) { const i = cut[g][j]; if (i < 0) return [blocks.join('\n\n')]; bounds.push([i, j]); j = i; }
  bounds.reverse();
  return bounds.map(([a, b]) => blocks.slice(a, b).join('\n\n')).filter((g) => countSourceChars(g) > 0);
}

function sentenceScore(s) {
  const len = cleanSentence(s).length;
  let score = 0;
  if (len >= 16 && len <= 46) score += 2;
  else if (len > 70) score -= 1;
  if (len < 10) score -= 2;
  if (/\d/.test(s)) score += 1;
  if (/(因为|所以|关键|其实|不要|记住|方法|先|别|要|才|比)/.test(s)) score += 1;
  return score;
}

function pickShotSentences(sentences, fallback) {
  const cleanList = (Array.isArray(sentences) ? sentences : []).map(cleanSentence).filter((s) => s.length >= 4 && !isHeadingLine(s));
  let list = cleanList;
  if (!list.length) {
    list = sentencesOfBlock(fallback).filter((s) => cleanSentence(s).length >= 4);
    if (!list.length) { const fallbackSentences = splitSentences(String(fallback || '').replace(/\n+/g, ' ')).filter((s) => cleanSentence(s).length >= 4 && !isHeadingLine(s)); list = fallbackSentences; }
  }
  if (!list.length) list = ['先讲清楚这一段的重点。'];
  const hookRaw = list[0];
  const tailRaw = list.length > 1 ? list[list.length - 1] : list[0];
  const mids = list.slice(1, -1);
  let middleRaw = '';
  if (mids.length) {
    const ranked = mids.map((s, i) => ({ s, i, score: sentenceScore(s) })).sort((a, b) => (b.score - a.score) || (a.i - b.i));
    middleRaw = ranked[0].s;
  } else if (list.length > 1) middleRaw = list[1];
  else middleRaw = list[0];
  if (mids.length >= 2) {
    // 中间有两句都短且语义连贯时合成一条 2 点式要点镜（总长 ≤ 60 字，字幕完整呈现）
    const shortMids = mids.filter((s) => cleanSentence(s).length >= 10 && cleanSentence(s).length <= 28);
    if (shortMids.length >= 2 && countSourceChars(shortMids[0] + shortMids[1]) <= 60 && countSourceChars(shortMids[0] + shortMids[1]) >= 20) {
      middleRaw = shortMids[0] + shortMids[1];
    }
  }
  const hookNarration = shortenAtPunct(hookRaw, 48);
  const pointNarration = shortenAtPunct(middleRaw, 56);
  const tailNarration = shortenAtPunct(tailRaw, 46);
  return [hookNarration, pointNarration, tailNarration];
}

function deriveClipPoints(shots) {
  const pointText = (shots && shots[1] && shots[1].narration) || '';
  const pieces = splitSentences(pointText).map((s) => shortenAtPunct(s, 30)).filter(Boolean);
  const out = [];
  for (const p of pieces) if (p && !out.includes(p)) out.push(p);
  if (!out.length && pointText.trim()) out.push(shortenAtPunct(pointText, 30));
  return out.slice(0, 3);
}

function deriveClipKeyQuote(shots) {
  const tail = (shots && shots[2] && shots[2].narration) || '';
  return shortenAtPunct(tail, 42);
}

function deriveClipTitle(shots, index, sourceBlock) {
  const hook = (shots && shots[0] && shots[0].narration) || '';
  let t = cleanSentence(hook).replace(/[。！？!?；;：:，,、]+$/, '');
  if (t.length > 16) t = shortenAtPunct(t, 16).replace(/[。！？!?；;：:，,、…]+$/, '');
  return t || `第 ${index + 1} 段口播`;
}

function clipFingerprint(clip) {
  return sha256(stableStringify({
    templateVersion: LONGFORM_TEMPLATE_VERSION,
    title: clip.title || '',
    shots: (clip.shots || []).map((s, i) => ({ shotNo: i + 1, narration: s.narration || '', subtitle: s.subtitle || '' })),
    subtitleI18n: clip.subtitleI18n || {},
  }));
}

function buildClipFromBlock(block, index, { id, languages }) {
  const sentences = sentencesOfBlock(block);
  const [hookN, pointN, tailN] = pickShotSentences(sentences, block);
  const shots = [
    { shotNo: 1, role: 'hook', narration: hookN, subtitle: subtitleOf(hookN, 34) },
    { shotNo: 2, role: 'point', narration: pointN, subtitle: subtitleOf(pointN, 34) },
    { shotNo: 3, role: 'takeaway', narration: tailN, subtitle: subtitleOf(tailN, 34) },
  ];
  const langs = Array.from(new Set(['zh-CN', ...(Array.isArray(languages) ? languages : [])]));
  const subtitleI18n = {};
  for (const lang of langs) subtitleI18n[lang] = shots.map((s) => s.subtitle);
  const clip = {
    id,
    index: index + 1,
    title: deriveClipTitle(shots, index, block),
    hook: hookN,
    shots,
    points: deriveClipPoints(shots),
    keyQuote: deriveClipKeyQuote(shots),
    subtitleI18n,
    sourceChars: countSourceChars(block),
    sourceExcerpt: cleanSentence(block).slice(0, 120),
    revision: 1,
  };
  clip.fingerprint = clipFingerprint(clip);
  return clip;
}

function validateLanguages(languages) {
  const langs = Array.isArray(languages) ? languages : [];
  const out = [];
  for (const raw of ['zh-CN', ...langs]) {
    const s = String(raw || '').trim();
    if (!/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(s)) throw new LongformError('BAD_LANGUAGE', `字幕语言代码非法：${raw}`);
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

class LongformError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'LongformError';
    this.code = code;
    Object.assign(this, extra);
  }
}

/**
 * 长文 → 口播切片清单（可编辑分镜）。
 * 不调用任何模型，不编造原文没有的事实：每镜台词与字幕均来自原文句子（仅按标点截短）。
 */
function analyzeLongform({ text, filename = '', title = '', brand = '', languages = ['zh-CN'], clipCount = 0, voiceProfile = 'brand-lock', now = new Date().toISOString() } = {}) {
  const clean = normalizeSourceText(text, filename);
  const charCount = countSourceChars(clean);
  if (charCount < MIN_SOURCE_CHARS) {
    throw new LongformError('SOURCE_TOO_SHORT', `原文不足 ${MIN_SOURCE_CHARS} 字（当前 ${charCount} 字），未达到长文切片原规格。`, { actualChars: charCount, minChars: MIN_SOURCE_CHARS });
  }
  const langs = validateLanguages(languages);
  const paragraphs = splitParagraphs(clean);
  const blocks = normalizeBlocks(paragraphs);
  if (blocks.length < 1) throw new LongformError('SOURCE_EMPTY', '原文没有可用段落。');
  let n = Number(clipCount) > 0 ? Math.max(1, Math.min(MAX_CLIPS, Math.floor(Number(clipCount)))) : defaultClipCount(charCount, blocks.length);
  n = Math.min(n, blocks.length);
  const groups = groupBlocks(blocks, n);
  const effectiveTitle = String(title || '').trim() || (() => {
    const first = clean.split(/\n/).map((x) => cleanSentence(x)).find(Boolean) || '长文口播切片';
    return shortenAtPunct(first.replace(/^#+\s*/, ''), 24).replace(/[。！？!?；;]+$/, '') || '长文口播切片';
  })();
  const effectiveBrand = String(brand || '').trim() || '造物口播';
  const clips = groups.map((g, i) => buildClipFromBlock(g, i, { id: `clip-${String(i + 1).padStart(2, '0')}`, languages: langs }));
  for (const c of clips) {
    if (!c.title) c.title = `第 ${c.index} 段口播`;
    c.fingerprint = clipFingerprint(c);
  }
  const series = {
    schema: LONGFORM_SCHEMA,
    templateVersion: LONGFORM_TEMPLATE_VERSION,
    title: effectiveTitle,
    brand: effectiveBrand,
    voiceProfile: String(voiceProfile || 'brand-lock'),
    languages: langs,
    orientations: RATIO_KEYS.slice(),
    source: {
      filename: String(filename || ''),
      chars: charCount,
      paragraphs: paragraphs.length,
      sha256: sha256(clean),
    },
    createdAt: now,
    updatedAt: now,
    clips,
  };
  return series;
}

/** 改一段：只改目标切片的指定镜台词/字幕/标题/多语言字幕；其余切片保持原对象引用不变。 */
function applyClipEdit(series, edit = {}, now = new Date().toISOString()) {
  const clipId = String(edit.clipId || edit.clip || '').trim();
  const reason = String(edit.reason || '').trim();
  if (!clipId) throw new LongformError('CLIP_REQUIRED', '必须指定要改的切片 clipId。');
  if (!reason) throw new LongformError('REASON_REQUIRED', '改词重做必须填写理由 reason。');
  const idx = (series.clips || []).findIndex((c) => c.id === clipId);
  if (idx < 0) throw new LongformError('CLIP_NOT_FOUND', `未找到切片：${clipId}`);
  const before = series.clips[idx];
  const nextClip = JSON.parse(JSON.stringify(before));
  const changedFields = [];
  let nextLanguages = (series.languages || ['zh-CN']).slice();

  if (typeof edit.title === 'string' && edit.title.trim() && edit.title.trim() !== nextClip.title) {
    nextClip.title = edit.title.trim().slice(0, 40);
    changedFields.push('title');
  }
  // 全量 lines：[string | { narration, subtitle }] 最多 3 条
  if (Array.isArray(edit.lines)) {
    const lines = edit.lines.slice(0, SHOTS_PER_CLIP);
    lines.forEach((line, i) => {
      if (!nextClip.shots[i]) return;
      if (typeof line === 'string') {
        const n = line.trim();
        if (n && n !== nextClip.shots[i].narration) { nextClip.shots[i].narration = n; nextClip.shots[i].subtitle = subtitleOf(n, 34); changedFields.push(`shot${i + 1}.narration`); }
      } else if (line && typeof line === 'object') {
        if (typeof line.narration === 'string' && line.narration.trim() && line.narration.trim() !== nextClip.shots[i].narration) {
          nextClip.shots[i].narration = line.narration.trim();
          nextClip.shots[i].subtitle = subtitleOf(line.narration, 34);
          changedFields.push(`shot${i + 1}.narration`);
        }
        if (typeof line.subtitle === 'string' && line.subtitle.trim() && line.subtitle.trim() !== nextClip.shots[i].subtitle) {
          nextClip.shots[i].subtitle = line.subtitle.trim();
          changedFields.push(`shot${i + 1}.subtitle`);
        }
      }
    });
    // 同步 zh-CN 字幕行
    nextClip.subtitleI18n = nextClip.subtitleI18n || {};
    nextClip.subtitleI18n['zh-CN'] = nextClip.shots.map((s) => s.subtitle);
  }
  // 单镜编辑：--shot N --narration / --subtitle
  if (edit.shotNo || edit.narration || edit.subtitle) {
    const shotIdx = Math.max(1, Math.min(SHOTS_PER_CLIP, Number(edit.shotNo) || 1)) - 1;
    const shot = nextClip.shots[shotIdx];
    if (typeof edit.narration === 'string' && edit.narration.trim() && edit.narration.trim() !== shot.narration) {
      shot.narration = edit.narration.trim();
      shot.subtitle = subtitleOf(shot.narration, 34);
      changedFields.push(`shot${shotIdx + 1}.narration`);
    }
    if (typeof edit.subtitle === 'string' && edit.subtitle.trim() && edit.subtitle.trim() !== shot.subtitle) {
      shot.subtitle = edit.subtitle.trim();
      changedFields.push(`shot${shotIdx + 1}.subtitle`);
    }
    nextClip.subtitleI18n = nextClip.subtitleI18n || {};
    nextClip.subtitleI18n['zh-CN'] = nextClip.shots.map((s) => s.subtitle);
  }
  // 多语言字幕（由编辑者提供译文，不自动机翻造假）
  if (edit.subtitleI18n && typeof edit.subtitleI18n === 'object') {
    for (const [lang, lines] of Object.entries(edit.subtitleI18n)) {
      const code = validateLanguages([lang]).find((l) => l !== 'zh-CN') || '';
      if (!code || !Array.isArray(lines)) continue;
      const nextLines = nextClip.shots.map((s, i) => String(lines[i] || '').trim() || s.subtitle);
      const prev = (nextClip.subtitleI18n || {})[code] || [];
      if (JSON.stringify(prev) !== JSON.stringify(nextLines)) {
        nextClip.subtitleI18n[code] = nextLines;
        changedFields.push(`subtitleI18n.${code}`);
      }
    }
    for (const lang of Object.keys(nextClip.subtitleI18n)) {
      if (lang !== 'zh-CN' && !nextLanguages.includes(lang)) nextLanguages = [...nextLanguages, lang];
    }
  }
  nextClip.points = deriveClipPoints(nextClip.shots);
  nextClip.keyQuote = deriveClipKeyQuote(nextClip.shots);
  nextClip.hook = nextClip.shots[0].narration;
  const nextFp = clipFingerprint(nextClip);
  const changed = nextFp !== before.fingerprint || changedFields.length > 0;
  if (!changed) {
    return { series, clip: before, changed: false, beforeFingerprint: before.fingerprint, afterFingerprint: before.fingerprint, changedFields: [] };
  }
  nextClip.fingerprint = nextFp;
  nextClip.revision = (Number(before.revision) || 1) + 1;
  nextClip.updatedAt = now;
  nextClip.updatedReason = reason;
  if (!Array.isArray(nextClip.redoHistory)) nextClip.redoHistory = [];
  nextClip.redoHistory.push({ at: now, reason, beforeFingerprint: before.fingerprint, afterFingerprint: nextFp, changedFields: changedFields.slice() });
  const nextSeries = { ...series, languages: nextLanguages, clips: series.clips.map((c, i) => (i === idx ? nextClip : c)), updatedAt: now };
  return { series: nextSeries, clip: nextClip, changed: true, beforeFingerprint: before.fingerprint, afterFingerprint: nextFp, changedFields };
}

function parseOrientations(raw) {
  if (!raw) return RATIO_KEYS.slice();
  const list = (Array.isArray(raw) ? raw : String(raw).split(','))
    .map((x) => String(x || '').trim().replace(/16x9/i, '16:9').replace(/9x16/i, '9:16'))
    .filter(Boolean);
  const out = [];
  for (const r of list) {
    if (!ORIENTATIONS[r]) throw new LongformError('BAD_ORIENTATION', `不支持的画幅比例：${r}（可选 16:9、9:16）`);
    if (!out.includes(r)) out.push(r);
  }
  return out.length ? out : RATIO_KEYS.slice();
}

/** 判断切片现有产物是否与当前指纹和画幅一致（决定能否复用、不重做）。 */
function clipIsCurrent(clip, result, orientations = RATIO_KEYS, fileExists = () => true) {
  if (!result || result.ok !== true) return false;
  if (result.fingerprint !== clip.fingerprint) return false;
  for (const ratio of orientations) {
    const v = result.videos && result.videos[ratio];
    if (!v || !v.mp4Path || !fileExists(v.mp4Path)) return false;
    const meta = ORIENTATIONS[ratio];
    if (Number(v.width) !== meta.width || Number(v.height) !== meta.height) return false;
  }
  return true;
}

function validateSeries(series) {
  const problems = [];
  if (!series || typeof series !== 'object') return ['series 不是对象'];
  if (series.schema !== LONGFORM_SCHEMA) problems.push(`schema 不符：${series.schema}`);
  if (!Array.isArray(series.clips) || !series.clips.length) problems.push('没有切片');
  const seen = new Set();
  for (const c of series.clips || []) {
    if (!c.id || seen.has(c.id)) problems.push(`切片 id 缺失或重复：${c.id}`);
    seen.add(c.id);
    if (!Array.isArray(c.shots) || c.shots.length !== SHOTS_PER_CLIP) problems.push(`${c.id} 分镜数不是 ${SHOTS_PER_CLIP}`);
    for (const s of c.shots || []) {
      if (!String(s.narration || '').trim()) problems.push(`${c.id} 第 ${s.shotNo} 镜口播为空`);
      if (!String(s.subtitle || '').trim()) problems.push(`${c.id} 第 ${s.shotNo} 镜字幕为空`);
    }
    if (c.fingerprint !== clipFingerprint(c)) problems.push(`${c.id} 指纹与内容不一致`);
  }
  return problems;
}

module.exports = {
  LONGFORM_SCHEMA,
  LONGFORM_TEMPLATE_VERSION,
  MIN_SOURCE_CHARS,
  MAX_CLIPS,
  MIN_CLIPS,
  SHOTS_PER_CLIP,
  ORIENTATIONS,
  RATIO_KEYS,
  LongformError,
  sha256,
  stableStringify,
  decodeHtmlEntities,
  stripHtml,
  stripMarkdown,
  normalizeSourceText,
  countSourceChars,
  splitSentences,
  splitParagraphs,
  shortenAtPunct,
  subtitleOf,
  deriveClipPoints,
  deriveClipKeyQuote,
  deriveClipTitle,
  clipFingerprint,
  analyzeLongform,
  applyClipEdit,
  parseOrientations,
  clipIsCurrent,
  validateSeries,
};
