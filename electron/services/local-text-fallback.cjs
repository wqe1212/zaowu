'use strict';
/**
 * 工作流上下文查找、结构化保底文案生成与样式样张辅助模块。
 */
const fs = require('fs');
const path = require('path');
const { topoSortNodes } = require('../../shared/template-engine.cjs');
const { findMotif } = require('../../shared/emotion-motifs.cjs');
const mediaGen = require('./media-gen.cjs');
const textCreativeEngine = require('./text-creative-engine.cjs');
const { normalizeShotsList } = require('../../shared/shot-normalizer.cjs');

function parseScriptLinesToShots(scriptText, fallbackTopic = '短片故事', en = false) {
  const lines = String(scriptText || '')
    .split(/\r?\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];
  const types = en
    ? ['Close-up', 'Medium shot', 'Medium close-up', 'Close-up', 'Medium wide', 'Wide shot']
    : ['特写', '中景', '近景', '特写', '中全景', '全景'];
  const cams = en
    ? ['Locked-off', 'Slow push-in', 'Slow truck left', 'Shallow focus', 'Tracking move', 'Slow pull-back']
    : ['固定稳镜', '轻微推近', '缓慢横移', '浅景深聚焦', '跟拍移动', '缓慢拉远留白'];
  return lines.map((line, i) => ({
    shotNo: i + 1,
    shotType: types[i % types.length],
    durationSec: Math.max(3, Math.min(8, Math.ceil(line.length / 5) + 1)),
    camera: cams[i % cams.length],
    visualPrompt: en
      ? `Cinematic, lived-in realism matching the line: "${line}" (topic: ${fallbackTopic})`
      : `真实生活电影质感画面，契合台词意境：「${line}」（主题：${fallbackTopic}）`,
    narration: line,
    sfx: en
      ? (i === 0 ? 'Natural room tone' : 'Soft ambience')
      : (i === 0 ? '环境自然底噪起' : '柔和环境音'),
  }));
}

/** 递归移除对象中以 _ 开头的内部字段（如 _placeholder、__rejected），防止混入提示词。 */
function stripInternalFields(value, seen = new WeakMap()) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  // 同一对象被多个上游字段共享引用时（例如 data 与 stats 指向同一份 JSON），
  // 返回已剥离的同一份结果，而不是把兄弟字段清空。
  if (seen.has(value)) return seen.get(value);
  if (Array.isArray(value)) {
    const cleanArray = [];
    seen.set(value, cleanArray);
    for (const item of value) cleanArray.push(stripInternalFields(item, seen));
    return cleanArray;
  }
  const clean = {};
  seen.set(value, clean);
  for (const [k, v] of Object.entries(value)) {
    if (String(k).startsWith('_')) continue;
    clean[k] = stripInternalFields(v, seen);
  }
  return clean;
}

function getContextKeysReversed(ctx, sop = null) {
  if (!ctx || typeof ctx !== 'object') return [];
  const keys = Object.keys(ctx).filter((k) => k !== 'inputs' && !k.startsWith('_'));
  const revKeys = [...keys].reverse();
  if (!sop || !Array.isArray(sop.nodes) || sop.nodes.length === 0) {
    return revKeys;
  }
  const sorted = topoSortNodes(sop.nodes, sop.edges || []);
  const ordered = sorted.ok ? sorted.orderedNodes : sop.nodes;
  const orderedIdsRev = ordered.map((n) => n.id).reverse();
  const orderedSet = new Set(orderedIdsRev);
  const extraRev = revKeys.filter((k) => !orderedSet.has(k));
  return [...extraRev, ...orderedIdsRev.filter((id) => Object.prototype.hasOwnProperty.call(ctx, id))];
}

function findArrayInContext(ctx, keyName, sop = null) {
  if (String(keyName || '').startsWith('_')) return [];
  for (const k of getContextKeysReversed(ctx, sop)) {
    const v = ctx[k];
    if (v && Array.isArray(v[keyName]) && v[keyName].length > 0) {
      if (keyName === 'shots') {
        return normalizeShotsList(v[keyName], typeof v.voScript === 'string' ? v.voScript : '');
      }
      return v[keyName];
    }
  }
  return [];
}

function findObjectInContext(ctx, keyName, sop = null) {
  if (String(keyName || '').startsWith('_')) return null;
  for (const k of getContextKeysReversed(ctx, sop)) {
    const v = ctx[k];
    if (v && v[keyName] && typeof v[keyName] === 'object') return v[keyName];
  }
  return null;
}

function findLatestComposeOutput(ctx, sop = null) {
  for (const k of getContextKeysReversed(ctx, sop)) {
    const v = ctx[k];
    if (v && typeof v === 'object' && typeof v.mp4Path === 'string' && v.mp4Path.trim() && fs.existsSync(v.mp4Path)) {
      return v;
    }
  }
  return null;
}

function resolveFromContext(ctx, keyName, sop = null) {
  if (String(keyName || '').startsWith('_')) return '';
  for (const k of getContextKeysReversed(ctx, sop)) {
    const v = ctx[k];
    if (!v) continue;
    if (typeof v[keyName] === 'string' && v[keyName]) return v[keyName];
    if (v[keyName] && typeof v[keyName] === 'object' && !Array.isArray(v[keyName])) {
      const cleaned = stripInternalFields(v[keyName]);
      return cleaned.name || cleaned.label || JSON.stringify(cleaned);
    }
  }
  if (ctx?.inputs && typeof ctx.inputs[keyName] === 'string' && ctx.inputs[keyName]) {
    return ctx.inputs[keyName];
  }
  return '';
}

function pickBySchema(schema, fullObj) {
  if (!Array.isArray(schema) || schema.length === 0) return fullObj;
  const res = {};
  schema.forEach((f) => {
    if (f && f.key && fullObj[f.key] !== undefined) res[f.key] = fullObj[f.key];
  });
  return Object.keys(res).length > 0 ? res : fullObj;
}

function resolveUpstreamReviewPayload(node, sop, context) {
  const flowEdges = (sop?.edges || []).filter((e) => e.target === node.id && e.edgeType !== 'reject');
  const merged = {};
  for (const edge of flowEdges) {
    const srcOut = context?.[edge.source];
    if (srcOut && typeof srcOut === 'object') {
      Object.assign(merged, JSON.parse(JSON.stringify(srcOut)));
    }
  }
  const hydrateOutput = (obj) => {
    if (!obj || typeof obj !== 'object') return obj;
    if (Array.isArray(obj.shots) && obj.shots.length > 0) {
      obj.shots = normalizeShotsList(obj.shots, typeof obj.voScript === 'string' ? obj.voScript : '');
    }
    if ((!Array.isArray(obj.stylePreviewImages) || obj.stylePreviewImages.length === 0) && Array.isArray(obj.styleOptions)) {
      const fromPreviews = obj.styleOptions
        .filter((opt) => opt && opt.previewPath)
        .map((opt, idx) => ({
          id: opt.id || String.fromCharCode(65 + idx),
          label: opt.name || `方案 ${opt.id || idx + 1}`,
          fileName: path.basename(opt.previewPath),
          path: opt.previewPath,
          summary: opt.summary || opt.motion || '',
          palette: opt.palette || '',
        }));
      if (fromPreviews.length > 0) obj.stylePreviewImages = fromPreviews;
    }
    return obj;
  };
  if (Object.keys(merged).length > 0) return hydrateOutput(merged);

  const nodes = Array.isArray(sop?.nodes) ? sop.nodes : [];
  const curIdx = nodes.findIndex((n) => n.id === node.id);
  for (let idx = curIdx - 1; idx >= 0; idx--) {
    const candidateOut = context?.[nodes[idx].id];
    if (candidateOut && typeof candidateOut === 'object' && Object.keys(candidateOut).length > 0) {
      return hydrateOutput(JSON.parse(JSON.stringify(candidateOut)));
    }
  }
  return null;
}

function resolveSelectedStyleObject(context, sop = null) {
  const chosenOpt = findObjectInContext(context, 'chosenStyleOption', sop);
  if (chosenOpt) return chosenOpt;
  const chosenStr = resolveFromContext(context, 'chosenStyle', sop);
  const styleOptions = findArrayInContext(context, 'styleOptions', sop);
  if (chosenStr && styleOptions.length > 0) {
    const matched = styleOptions.find((o) => (
      o && (o.name === chosenStr || o.id === chosenStr || chosenStr.includes(String(o.name || '')))
    ));
    if (matched) return matched;
  }
  if (chosenStr) return { name: chosenStr };
  return styleOptions[0] || { id: 'A', name: '深色科技胶片 (Dark Reel)' };
}

async function attachStylePreviewsIfNeeded(outputObj, context, sop, projectTitle, projectOutDir, renderHtmlToPng) {
  if (!outputObj || typeof outputObj !== 'object') return outputObj;
  const opts = Array.isArray(outputObj.styleOptions) ? outputObj.styleOptions : [];
  if (opts.length === 0) return outputObj;
  const existingValid = Array.isArray(outputObj.stylePreviewImages)
    && outputObj.stylePreviewImages.length > 0
    && outputObj.stylePreviewImages.every((im) => im?.path && fs.existsSync(im.path));
  if (existingValid) return outputObj;
  if (typeof renderHtmlToPng !== 'function' || !projectOutDir) return outputObj;

  const stylesDir = path.join(projectOutDir, 'styles');
  fs.mkdirSync(stylesDir, { recursive: true });
  const shots = findArrayInContext(context, 'shots', sop);
  const previewImages = [];

  for (let idx = 0; idx < Math.min(4, opts.length); idx++) {
    const opt = opts[idx] && typeof opts[idx] === 'object' ? opts[idx] : { id: String.fromCharCode(65 + idx), name: String(opts[idx] || '') };
    const optId = String(opt.id || String.fromCharCode(65 + idx)).replace(/[^a-zA-Z0-9_-]/g, '') || String(idx + 1);
    const outPng = path.join(stylesDir, `style_preview_${optId}.png`);
    try {
      const html = textCreativeEngine.buildStyleOptionPreviewHtml(opt, projectTitle, shots);
      await renderHtmlToPng(html, outPng, 1920, 1080);
      opt.previewPath = outPng;
      previewImages.push({
        id: optId,
        label: opt.name || `方案 ${optId}`,
        fileName: path.basename(outPng),
        path: outPng,
        summary: opt.summary || opt.motion || '',
        palette: opt.palette || '',
      });
    } catch {
      // 忽略单张风格预览失败以免阻塞主流程
    }
  }

  if (previewImages.length > 0) {
    outputObj.stylePreviewImages = previewImages;
  }
  return outputObj;
}

function parseDurationSecFromText(rawText, fallbackSec = 30) {
  const raw = String(rawText || '').trim();
  const minMatch = /(\d+(?:\.\d+)?)\s*(?:分钟|min\b)/i.exec(raw);
  if (minMatch) {
    const sec = Math.round(Number(minMatch[1]) * 60);
    if (sec >= 5 && sec <= 600) return sec;
  }
  const secMatch = /(\d{2,3})\s*(?:秒|s\b)/i.exec(raw);
  if (secMatch) {
    const sec = Number(secMatch[1]);
    if (sec >= 5 && sec <= 600) return sec;
  }
  const numOnly = parseInt(raw, 10);
  if (Number.isFinite(numOnly) && numOnly >= 5 && numOnly <= 600) return numOnly;
  return fallbackSec;
}

/** 构造贴合主题与现有脚本的分镜及剧本兜底（未接 LLM 或单步本地保底时仍真实驱动后续出图配音与 FFmpeg 成片） */
function buildStructuredTextOutput(node, sop, context) {
  const inputs = context.inputs || {};
  const EN = /^en(-|$)/i.test(String(sop?.meta?.locale || ''));
  const pick = (zh, en) => (EN ? en : zh);
  const topic = inputs.projectTitle || inputs.topic || inputs.brandName || inputs.productName || inputs.logline || sop.meta?.name || pick('短片主题', 'Untitled short film');
  // 受众只认用户填的「受众」；不能拿调性、题材来顶替，否则会拼出「面向悬疑强反转输出方案」这种不通的句子
  const audience = inputs.audience || pick('目标观众', 'your target viewers');
  const targetSec = parseDurationSecFromText(inputs.durationSec, 30);
  const rejInfo = context.__nodeRejectionNotes?.[node.id];
  const rejectHint = String(rejInfo?.note || inputs.__reviewRejectionNote || '').trim();
  const refFilm = inputs.referenceFilm || '';
  const markPlaceholder = (obj) => {
    if (!obj || typeof obj !== 'object') return obj;
    return { ...obj, _placeholder: true };
  };

  if (node.kind === 'input') {
    const parsedLines = parseScriptLinesToShots(inputs.scriptText, topic, EN).map((s) => s.narration);
    const assetCount = inputs.assetFolder ? mediaGen.scanAssetFolder(inputs.assetFolder).length : 0;
    const out = {
      summary: pick(
        `围绕「${topic}」面向${audience}输出 ${targetSec} 秒视频方案`,
        `A ${targetSec}-second video plan around "${topic}" for ${audience}`,
      ),
      coreMessage: pick(
        `用真实细节打动${audience}，聚焦「${topic}」`,
        `Win ${audience} with concrete detail, not adjectives. Keep the focus on "${topic}".`,
      ),
      tone: inputs.extraNote
        ? pick(`克制纪实 · ${inputs.extraNote}`, `Restrained documentary · ${inputs.extraNote}`)
        : pick('真实自然、不喊口号的生活质感', 'Natural, lived-in realism. No slogans.'),
      brandKeyword: pick(`${topic} · 质感陪伴`, `${topic} · quiet companionship`),
      visualMood: String(inputs.tone || pick('自然光电影感', 'Natural-light cinematic')),
      openingHook: pick(
        `前 3 秒聚焦「${topic}」的一个真实微表情或冲突物件`,
        `Open the first 3 seconds on one real micro-expression or object tied to "${topic}"`,
      ),
      cliffhanger: pick('片尾留下耐人寻味的动作反转与悬念', 'Close on an unresolved gesture that stays with the viewer'),
      parsedLines: parsedLines.length > 0
        ? parsedLines
        : [pick(`围绕「${topic}」建立开场`, `Open on "${topic}"`), pick('用关键细节完成反转', 'Turn on one concrete detail'), pick('克制收尾留白', 'End restrained')],
      assetSummary: assetCount > 0
        ? pick(`已扫入本地素材目录共 ${assetCount} 个实拍文件，将自动对齐分配至分镜`, `Found ${assetCount} local footage files. ZaoWu will assign them across the shot list.`)
        : pick('未指定实拍文件夹，将按分镜内容自动出图/渲染动态分镜帧', 'No footage folder selected. ZaoWu will render animated storyboard frames from the shot descriptions.'),
    };
    const picked = pickBySchema(node.outputSchema, out);
    return node.slot === 'llm' ? markPlaceholder(picked) : picked;
  }

  // LLM / 分镜 / 自定义思考环节
  const schemaKeys = new Set((node.outputSchema || []).map((s) => s.key));
  const isShotsNode = schemaKeys.has('shots') || schemaKeys.has('voScript') || /分镜|口播|定稿|storyboard|polish|copy/i.test(node.id + node.title);

  if (schemaKeys.has('sellingPoints') || schemaKeys.has('storyline')) {
    const out = {
      sellingPoints: [
        { point: pick(`围绕「${topic}」最常见的使用场景展开，不堆砌形容词`, `Lead with the everyday use case around "${topic}". No adjective stacking.`), basis: pick('来自需求入口填写的主题', 'From the topic entered in the brief') },
        { point: pick(`说清楚它为${audience}解决了哪一个具体麻烦`, `Name the one concrete problem it solves for ${audience}.`), basis: pick('来自需求入口填写的受众', 'From the audience entered in the brief') },
        { point: pick('给出一个看得见的前后对比或使用结果', 'Show a visible before/after or a real usage result.'), basis: pick('占位内容：接入文本模型后由模型按资料提炼', 'Placeholder: a text model will refine this from your sources') },
      ],
      storyline: pick(
        `痛点切入（${audience}遇到的具体麻烦） → 方案演示（「${topic}」如何解决） → 结果对比 → 行动号召`,
        `Pain point for ${audience} → live demo ("${topic}" in use) → before/after → call to action`,
      ),
    };
    return markPlaceholder(pickBySchema(node.outputSchema, out));
  }

  if (schemaKeys.has('styleOptions')) {
    return markPlaceholder(pickBySchema(node.outputSchema, {
      styleOptions: [
        {
          id: 'A',
          name: pick('深色科技胶片 (Dark Cinema)', 'Dark Cinema'),
          palette: pick('深炭黑 #0D1117 + 松石青 #2C6E69 + 冷白排版', 'Charcoal black #0D1117 · teal #2C6E69 · cool white type'),
          motion: pick('扫描线微光 + 关键句逐字浮现 + 150ms 克制弹性推镜', 'Subtle scanlines · key line appears word by word · restrained 150ms push'),
        },
        {
          id: 'B',
          name: pick('极简工程蓝图 (Engineering Blueprint)', 'Engineering Blueprint'),
          palette: pick('纸白 #F6F7F9 + 细点阵网格 + 等宽技术字标', 'Paper white #F6F7F9 · fine dot grid · mono technical labels'),
          motion: pick('流程图连线生长动画 + 虚线卡点脉冲高亮', 'Flow-chart lines grow in · dashed gate pulses'),
        },
        {
          id: 'C',
          name: pick('暖色手作质感 (Warm Studio Paper)', 'Warm Studio Paper'),
          palette: pick('米纸底 #F4EFE6 + 墨黑宋体 + 朱红印章点缀', 'Rice paper #F4EFE6 · ink serif · cinnabar stamp accents'),
          motion: pick('柔和纸张推拉 + 手写批注逐帧显影', 'Soft paper push · handwritten notes develop frame by frame'),
        },
      ],
    }));
  }

  if (isShotsNode) {
    // 如果编导已经直投了现成台词或文稿，完整保留原有台词并优化前 3 秒！
    if (inputs.scriptText && String(inputs.scriptText).trim()) {
      const directShots = parseScriptLinesToShots(inputs.scriptText, topic, EN);
      if (directShots.length > 0) {
        const painHints = findArrayInContext(context, 'painPoints', sop);
        if (painHints.length > 0 && directShots[0]) {
          directShots[0].camera = pick('强特写急推（按投流数据强化前3秒停留）', 'Hard close-up, fast push (keeps viewers past 3s per ad data)');
        }
        return markPlaceholder(pickBySchema(node.outputSchema, {
          title: pick(`《${topic}》`, `"${topic}"`),
          shots: directShots,
          voScript: directShots.map((s) => s.narration).filter(Boolean).join(' '),
        }));
      }
    }

    const count = Math.max(4, Math.min(18, Math.round(targetSec / 6)));
    const avgDur = Math.max(4, Math.round(targetSec / count));
    const actHints = findArrayInContext(context, 'acts', sop);
    const detailSuffix = rejectHint
      ? pick(`（已按修改要求强化：${rejectHint.slice(0, 36)}）`, ` (revised per note: ${rejectHint.slice(0, 36)})`)
      : '';
    const stages = [
      { t: pick('特写', 'Close-up'), cam: pick('微晃手持跟拍', 'Handheld, slight sway'), act: actHints[0] || pick(`开场直击「${topic}」的核心冲突`, `Open straight on the core conflict of "${topic}"`), line: pick(`这是「${String(topic).slice(0, 20)}」的开场，先用一个具体画面抓住${audience}。${detailSuffix}`, `We open on "${String(topic).slice(0, 20)}" with one concrete image that hooks ${audience}.${detailSuffix}`), sfx: pick('真实环境底噪', 'Natural room tone') },
      { t: pick('中景', 'Medium shot'), cam: pick('缓慢横移推镜', 'Slow lateral push'), act: pick('交代主体是谁、此刻最想要什么', 'Establish who this is and what they want right now'), line: pick('接着交代主角是谁，此刻最想要的是什么。', 'Next, we learn who the lead is and what they want right now.'), sfx: pick('柔和转场音', 'Soft transition') },
      { t: pick('近景', 'Medium close-up'), cam: pick('聚焦关键动作', 'Focus on the action'), act: actHints[1] || pick('阻碍出现，矛盾升级', 'The obstacle arrives; the tension rises'), line: pick('然后阻碍出现，矛盾在这里升级。', 'Then the obstacle lands and the tension rises here.'), sfx: pick('环境音渐强', 'Ambience swells') },
      { t: pick('特写', 'Close-up'), cam: pick('浅景深静止聚焦', 'Static shallow focus'), act: pick('用一个关键细节完成转折', 'One key detail turns the scene'), line: pick('一个关键细节，让局面发生转折。', 'One key detail turns the situation around.'), sfx: pick('单音旋律铺底', 'Single-note bed') },
      { t: pick('中全景', 'Medium wide'), cam: pick('平稳拉远', 'Steady pull-back'), act: actHints[2] || pick('把情绪推到最高点', 'Push the emotion to its peak'), line: pick('情绪被推到最高点。', 'The emotion reaches its peak.'), sfx: pick('节奏鼓点渐强', 'Drums build') },
      { t: pick('全景', 'Wide shot'), cam: pick('稳镜落版定格', 'Locked-off final frame'), act: pick('收尾与行动号召', 'Close and call to action'), line: pick(`最后一句收束，回到「${String(topic).slice(0, 16)}」。`, `The last line lands and returns to "${String(topic).slice(0, 16)}".`), sfx: pick('音乐自然淡出', 'Music fades naturally') },
    ];
    let accSec = 0;
    const shots = Array.from({ length: count }, (_, i) => {
      const no = i + 1;
      const tpl = stages[i % stages.length];
      const d = i === count - 1 ? Math.max(3, targetSec - accSec) : avgDur;
      const startStr = `${String(Math.floor(accSec / 60)).padStart(2, '0')}:${String(accSec % 60).padStart(2, '0')}`;
      accSec += d;
      const endStr = `${String(Math.floor(accSec / 60)).padStart(2, '0')}:${String(accSec % 60).padStart(2, '0')}`;
      return {
        shotNo: no,
        timecode: `${startStr}–${endStr}`,
        shotType: tpl.t,
        durationSec: d,
        camera: tpl.cam,
        visualPrompt: pick(
          `高清动态分镜画面，${tpl.t}，${tpl.act}，围绕「${topic}」真实细节呈现`,
          `Hi-res animated storyboard frame, ${tpl.t.toLowerCase()}, ${tpl.act}, grounded in real detail around "${topic}"`,
        ),
        narration: tpl.line,
        sfx: tpl.sfx,
      };
    });
    return markPlaceholder(pickBySchema(node.outputSchema, {
      title: pick(`《${topic}》`, `"${topic}"`),
      shots,
      voScript: shots.map((s) => s.narration).filter(Boolean).join(' '),
    }));
  }

  const isEmotionStory = Boolean(refFilm) || /等待|回家|陪伴|电话|陌生人|善意|早餐|雨伞|距离|思念|亲情|友情/.test(`${topic} ${sop?.meta?.name || ''}`)
    || /wait|home|family|call|stranger|kindness|breakfast|umbrella|distance|miss|mother|father|friend|love|answer/i.test(`${topic} ${sop?.meta?.name || ''}`);
  const motifProp = isEmotionStory
    ? pick(findMotif(refFilm || topic).propAnchor, 'one small physical detail that carries the feeling')
    : pick(`${String(topic).slice(0, 12)}真实工作现场与实操画面`, `real workplace footage of ${String(topic).slice(0, 12)}`);
  const out = {
    title: pick(`《${String(topic).slice(0, 16)}》`, `"${String(topic).slice(0, 16)}"`),
    episodeTitle: pick(`第 1 集：${String(topic).slice(0, 14)}`, `Episode 1: ${String(topic).slice(0, 14)}`),
    hookLine: pick(`前 3 秒先声夺人：从「${topic}」最直击痛点的一刻直接切入`, `Hook in the first 3 seconds: cut straight into the sharpest moment of "${topic}."`),
    structure: pick('前 3 秒场景痛点 → 核心方案演示 → 克制闭环落版', '0–3s pain point → live demo → restrained close'),
    acts: [
      pick(`第一幕：围绕「${audience}」常见的使用阻力建立代入，聚焦核心锚点「${motifProp}」。`, `Act 1: start from the friction ${audience} already feels, anchored on ${motifProp}.`),
      pick('第二幕：避免空洞口号，用一个看得见的动作或前后对比把核心信息讲清楚。', 'Act 2: skip slogans. Use one visible action or a before/after to make the point.'),
      pick(`第三幕：用一句清晰有力的行动号召，完成「${topic}」的成果落地。`, `Act 3: land "${topic}" with one clear, quiet call to action.`),
    ],
    beats: [
      pick(`00–10 秒：围绕「${topic}」建立强冲突开场`, `00–10s: open on the core tension of "${topic}"`),
      pick('10–35 秒：核心细节展开，讲透优势与场景价值', '10–35s: expand the one detail that carries the value'),
      pick('35–60 秒：情绪落地并给出清晰行动号召', '35–60s: resolve the feeling, then one clear call to action'),
    ],
    dialogues: pick(['“等等，这件事不对劲。”', '“你到底还瞒着我什么？”'], ['"Wait. Something is off."', '"What are you not telling me?"']),
    endingLine: pick(`「${String(topic).slice(0, 18)}」，从这一刻开始。`, `"${String(topic).slice(0, 18)}" starts right here.`),
    sloganLine: String(inputs.coreValue || topic),
    assetBible: pick(
      `角色与视觉设定（占位）：围绕「${topic}」与受众「${audience}」，基调「${String(inputs.tone || inputs.genre || inputs.ratio || '纪实自然光')}」，接入文本模型后将自动细化角色与场景定妆提示词。`,
      `Character and visual bible (placeholder): built around "${topic}" for ${audience}, in a "${String(inputs.tone || inputs.genre || inputs.ratio || 'natural documentary light')}" register. Connect a text model to refine character and set prompts.`,
    ),
  };
  return markPlaceholder(pickBySchema(node.outputSchema, out));
}

/** 对投流回传 CSV 表格做真实列分析与痛点提炼 */
function summarizeAdMetrics(rows, headers) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const notes = [];
  const lowerHeaders = headers.map((h) => String(h).toLowerCase());
  const rateCol = headers[lowerHeaders.findIndex((h) => /跳出|流失|完播|ctr|点击|转化|rate/.test(h))];
  const nameCol = headers[0];

  notes.push(`共读取 ${rows.length} 条历史数据记录（字段：${headers.join('、')}）`);
  rows.slice(0, 4).forEach((r, idx) => {
    const label = r[nameCol] || `样本 ${idx + 1}`;
    const metric = rateCol ? ` · ${rateCol}: ${r[rateCol]}` : '';
    const detail = Object.entries(r).slice(1, 4).map(([k, v]) => `${k}=${v}`).join('，');
    notes.push(`${label}${metric}（${detail}）`);
  });
  return notes;
}

/** 真实读取数据节点：支持网页、飞书/GitHub/Notion/语雀、Word/PPT/Excel/PDF、CSV/JSON 或馆藏经典母题 */

module.exports = {
  stripInternalFields,
  parseScriptLinesToShots,
  getContextKeysReversed,
  findArrayInContext,
  findObjectInContext,
  findLatestComposeOutput,
  resolveFromContext,
  pickBySchema,
  resolveUpstreamReviewPayload,
  resolveSelectedStyleObject,
  attachStylePreviewsIfNeeded,
  parseDurationSecFromText,
  buildStructuredTextOutput,
  summarizeAdMetrics,
};
