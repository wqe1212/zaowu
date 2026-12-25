'use strict';
/**
 * 导演面板纯同构判定与 AI IDE 三段式错误引导工具（切片卡 4 · 模块 D）：
 * - 统一 classifyDirectorError，彻底拆清 OpenCode provider.free-limit、429 临时限流、402 余额不足、401/403 鉴权与断网；
 * - 严格判定 shouldShowInfiniteSyncHint，消除只读查询或报错时的假画布同步提示；
 * - 提供 switchBackupAndRetryTurn 一键切备用模型并自动续跑纯逻辑。
 */

const INFINITE_WRITE_TOOLS = new Set([
  'infinite_add_node',
  'infinite_update_node',
  'infinite_connect_nodes',
  'infinite_generate_node',
]);

function cleanErrorStackText(raw = '') {
  return String(raw || '')
    .replace(/^(?:Error invoking remote method '[^']+':\s*)+/i, '')
    .replace(/^(?:Error:\s*)+/i, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^at\s+\S+/i.test(line))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function shouldShowInfiniteSyncHint(message) {
  if (!message || message.isError) return false;
  if (message.suggestView === 'infinite') return true;
  const steps = Array.isArray(message.toolSteps) ? message.toolSteps : [];
  return steps.some((st) => {
    if (!st || st.isError || st.status === 'error' || st.status === 'denied') return false;
    const toolName = String(st.tool || st.toolName || '').trim();
    return INFINITE_WRITE_TOOLS.has(toolName);
  });
}

function classifyDirectorError(rawText = '', errorInfo = null) {
  const info = errorInfo && typeof errorInfo === 'object' ? errorInfo : {};
  const code = String(info.errorCode || info.code || '').toUpperCase();
  const cat = String(info.errorCategory || '').toLowerCase();
  const detailSource = info.errorDetail || info.userMessage || info.message || info.detail || info.rawError || rawText || '';
  const cleaned = cleanErrorStackText(detailSource);
  const rawErrSnippet = info.rawError ? cleanErrorStackText(info.rawError).slice(0, 180) : '';
  const combined = `${code} ${cat} ${cleaned} ${rawErrSnippet}`;

  if (
    code === 'USER_CANCELLED'
    || cat === 'cancelled'
    || /已取消|已暂停|AbortError|用户中止|用户取消/i.test(combined)
  ) {
    return {
      category: 'cancelled',
      code: 'USER_CANCELLED',
      title: '已暂停 · 已完成步骤均已保留',
      reason: info.errorDetail || '你已手动暂停本轮执行；已生成的画布节点与产物不会丢失。',
      solutionSteps: [
        '点击「继续未完成节点」让 Agent 接着推进，不重跑已完成部分',
        '或切换到备选模型重试当前卡点',
      ],
      detail: rawErrSnippet,
      canSwitchModel: true,
      canOpenModelHub: true,
      canResume: true,
    };
  }

  // 1. OpenCode 免费额度耗尽（优先于通用 429 与配额）
  if (
    code === 'FREE_LIMIT'
    || /provider\.free-limit|free[-_ ]?limit|free\s+usage\s+limit|opencode\s*go/i.test(combined)
  ) {
    return {
      category: 'free_limit',
      code: 'FREE_LIMIT',
      title: 'OpenCode 免费额度已用尽',
      reason: '当前 OpenCode 免费或体验模型用量已达上限（provider.free-limit），系统已立即止损停止无意义重试。',
      solutionSteps: [
        '点击下方主按钮一键切换至备用模型并自动续跑本轮',
        '或前往「模型中心」绑定你自己的服务商 API Key / 订阅 OpenCode Go',
      ],
      detail: rawErrSnippet,
      canSwitchModel: true,
      canOpenModelHub: true,
    };
  }

  // 2. 密钥鉴权失败（401 / 403）
  if (
    code === 'AUTH_401'
    || code === 'AUTH_403'
    || code === 'UNAUTHORIZED'
    || code === 'FORBIDDEN'
    || cat === 'auth'
    || /\b401\b|\b403\b|unauthorized|forbidden|invalid[_ ]?api[_ ]?key|authentication|鉴权失败|密钥无效|权限不足|无权访问/i.test(combined)
  ) {
    const is403 = code === 'AUTH_403' || /\b403\b|forbidden|权限/i.test(combined);
    return {
      category: 'auth',
      code: code || (is403 ? 'AUTH_403' : 'AUTH_401'),
      title: is403 ? '模型接口拒绝访问（403）' : '模型 API 密钥鉴权失败（401）',
      reason: '当前填入的 API Key 无效、已过期或无权限访问目标模型及渠道分组。',
      solutionSteps: [
        '点击下方「去模型中心」核对并更新 API Key 或渠道权限分组',
        '或点击一键切换至其他可用的备用模型并自动续跑本轮',
      ],
      detail: rawErrSnippet,
      canSwitchModel: true,
      canOpenModelHub: true,
    };
  }

  // 3. 账户余额不足 / 欠费（402）
  if (
    code === 'INSUFFICIENT_BALANCE'
    || /\b402\b|insufficient[\s_-]*balance|余额不足|欠费|payment required|billing.*(?:limit|disabled|exceeded)|credit.*exhaust/i.test(combined)
  ) {
    return {
      category: 'balance',
      code: 'INSUFFICIENT_BALANCE',
      title: '模型账户余额不足或已欠费（402）',
      reason: '当前模型服务商账户余额不足或计费受限，接口已拒绝执行，系统已立即止损。',
      solutionSteps: [
        '前往对应服务商控制台充值或检查账户账单后点击「重试本轮」',
        '或点击下方按钮一键切换至其他已配置渠道的备用模型继续',
      ],
      detail: rawErrSnippet,
      canSwitchModel: true,
      canOpenModelHub: true,
    };
  }

  // 4. 接口高频限流（429，排除已命中的 free-limit 与明确余额/配额耗尽）
  if (
    (code === 'RATE_LIMIT' || code === 'RATE_LIMIT_429' || /\b429\b|rate[\s_-]*limit|too many requests|限流|请求过于频繁/i.test(combined))
    && !/insufficient[\s_-]*quota|quota[\s_-]*exceeded|配额耗尽/i.test(combined)
  ) {
    return {
      category: 'rate_limit',
      code: 'RATE_LIMIT_429',
      title: '接口触发高频限流（429）',
      reason: '短时间内并发或请求频率过高触发了服务商临时限流（并非账户余额耗尽）。',
      solutionSteps: [
        '建议等待 10–30 秒后点击「重试本轮」即可恢复',
        '或直接一键切换至下方备用模型并自动续跑本轮',
      ],
      detail: rawErrSnippet,
      canSwitchModel: true,
      canOpenModelHub: true,
    };
  }

  // 5. 通用配额耗尽
  if (
    code === 'QUOTA_EXCEEDED'
    || code === 'INSUFFICIENT_QUOTA'
    || cat === 'quota'
    || /quota|insufficient|配额|额度|次数已用完|用量上限/i.test(combined)
  ) {
    return {
      category: 'quota',
      code: code || 'QUOTA_EXCEEDED',
      title: '当前模型配额已用尽',
      reason: '所选模型的账户配额或周期调用上限已满，已立即止损停止重试。',
      solutionSteps: [
        '点击下方按钮一键切换至备用模型并自动续跑本轮',
        '或前往模型中心检查配额并绑定其他可用渠道',
      ],
      detail: rawErrSnippet,
      canSwitchModel: true,
      canOpenModelHub: true,
    };
  }

  // 6. 网络连接异常 / 断网 / 超时
  if (
    code === 'NETWORK_ERROR'
    || code === 'OFFLINE'
    || code === 'TIMEOUT'
    || cat === 'network'
    || /fetch failed|econnrefused|econnreset|enotfound|etimedout|err_internet_disconnected|network|socket hang up|网络|断网|离线|无法连接|连接超时|超时/i.test(combined)
  ) {
    return {
      category: 'network',
      code: code || 'NETWORK_ERROR',
      title: '网络连接异常或请求超时',
      reason: '本机当前无法连通目标模型服务（可能存在断网、代理配置失效或远端响应超时）。',
      solutionSteps: [
        '检查本机网络与系统代理节点状态后点击「重试本轮」',
        '也可切换本地模型，或点击「离线基础模式响应」继续体验',
      ],
      detail: rawErrSnippet,
      canSwitchModel: true,
      canOpenModelHub: true,
    };
  }

  // 7. 未配置可用模型
  if (
    code === 'NO_LLM_MODEL'
    || code === 'NO_LLM_CONFIGURED'
    || code === 'NO_PROVIDER'
    || /未配置.*模型|没有可用.*模型|尚未连接可用模型|no[_ ]?llm/i.test(combined)
  ) {
    return {
      category: 'no_model',
      code: code || 'NO_LLM_CONFIGURED',
      title: '尚未配置可用创作模型',
      reason: '当前未绑定可用的对话大模型，无法发起云端推理。',
      solutionSteps: [
        '前往「模型中心」选择服务商并绑定任意创作大脑模型',
        '或点击「离线基础模式响应」使用本机离线引擎继续',
      ],
      detail: '',
      canSwitchModel: true,
      canOpenModelHub: true,
    };
  }

  return {
    category: 'generic',
    code: code || 'LLM_ERROR',
    title: info.errorTitle || info.title || '本轮模型调用未完成',
    reason: info.errorDetail
      || info.userMessage
      || (cleaned ? cleaned.slice(0, 220) : '模型调用未能完成，已中断当前轮次。'),
    solutionSteps: [
      '可点击下方「切换备用模型」自动切到其他模型续跑本轮',
      '或点击「重试本轮」再次请求，必要时前往模型中心排查',
    ],
    detail: rawErrSnippet && rawErrSnippet !== info.errorDetail ? rawErrSnippet : '',
    canSwitchModel: true,
    canOpenModelHub: true,
  };
}

async function switchBackupAndRetryTurn({
  modelItem,
  failedPrompt = '',
  selectLlmModelAndThought,
  getThoughtInfo,
  submitMessage,
  onOpenSettings,
  onShowToast,
} = {}) {
  if (!modelItem?.id) {
    onShowToast?.('当前暂无其他备用模型，正在前往模型中心配置', 'info');
    onOpenSettings?.('model');
    return { switched: false, autoRetried: false };
  }
  const tInfo = typeof getThoughtInfo === 'function' ? getThoughtInfo(modelItem.providerId, modelItem.id) : null;
  const defaultThought = tInfo?.supported && Array.isArray(tInfo.options) && tInfo.options.length > 0
    ? (tInfo.currentValue || tInfo.options[0]?.value || '')
    : '';
  if (typeof selectLlmModelAndThought === 'function') {
    await selectLlmModelAndThought(modelItem.providerId, modelItem.id, defaultThought);
  }
  const cleanPrompt = String(failedPrompt || '').trim();
  if (cleanPrompt && typeof submitMessage === 'function') {
    onShowToast?.(`已切换至备用模型「${modelItem.id}」，正在自动续跑本轮…`, 'ok');
    await submitMessage(cleanPrompt, false);
    return { switched: true, autoRetried: true, modelId: modelItem.id };
  }
  onShowToast?.(`已切换至备用模型「${modelItem.id}」，可点击「重试本轮」继续`, 'ok');
  return { switched: true, autoRetried: false, modelId: modelItem.id };
}

const VALID_CHAT_MODES = ['agent', 'plan', 'ask'];

const CHAT_MODE_META = {
  agent: {
    id: 'agent',
    label: 'Agent',
    title: 'Agent 执行',
    icon: 'sparkles',
    desc: '完整创作、画布编辑、调用媒体模型与成片合成',
    placeholder: '描述你的想法…（/ 指令，@ 引用）',
  },
  plan: {
    id: 'plan',
    label: 'Plan',
    title: 'Plan 计划',
    icon: 'list-checks',
    desc: '只读探查并输出可执行计划卡，批准后再切入执行',
    placeholder: '先梳理计划，确认后再执行…',
  },
  ask: {
    id: 'ask',
    label: 'Ask',
    title: 'Ask 问答',
    icon: 'message-square',
    desc: '纯讨论、写脚本与答疑，不改动画布或外部生成',
    placeholder: '只讨论与写脚本，不改画布…',
  },
};

function normalizeChatMode(mode) {
  const clean = String(mode || '').trim().toLowerCase();
  return VALID_CHAT_MODES.includes(clean) ? clean : 'agent';
}

function cycleChatMode(currentMode) {
  const cur = normalizeChatMode(currentMode);
  const idx = VALID_CHAT_MODES.indexOf(cur);
  return VALID_CHAT_MODES[(idx + 1) % VALID_CHAT_MODES.length];
}

const SLASH_COMMANDS = [
  {
    id: 'agent',
    command: '/agent',
    title: '切换到 Agent 执行模式',
    desc: '完整创作、画布编辑、媒体模型调用与成片合成',
    icon: 'sparkles',
    badge: '模式',
    keywords: 'agent 执行 创作 制作 写',
  },
  {
    id: 'plan',
    command: '/plan',
    title: '切换到 Plan 计划模式',
    desc: '只读探查并先输出拍摄/制作计划卡，批准后再开拍',
    icon: 'list-checks',
    badge: '模式',
    keywords: 'plan 计划 规划 分镜 方案',
  },
  {
    id: 'ask',
    command: '/ask',
    title: '切换到 Ask 问答模式',
    desc: '纯讨论、创意脑暴、写脚本与答疑，不动手改画布',
    icon: 'message-square',
    badge: '模式',
    keywords: 'ask 问答 讨论 聊天 只读',
  },
  {
    id: 'compact',
    command: '/compact',
    title: '压缩上下文记忆',
    desc: '归纳早期历史对话释放上下文窗口',
    icon: 'layers',
    badge: '记忆',
    keywords: 'compact compress 压缩 记忆 上下文',
  },
  {
    id: 'new',
    command: '/new',
    title: '新建创作对话',
    desc: '开启一个干净的全新对话与上下文',
    icon: 'square-pen',
    badge: '会话',
    keywords: 'new 新建 对话 清空',
  },
  {
    id: 'canvas',
    command: '/canvas',
    title: '打开或聚焦无限画布',
    desc: '展开右侧无限画布与 3D 导演台',
    icon: 'zw-infinite',
    badge: '视图',
    keywords: 'canvas 无限画布 分镜',
  },
  {
    id: 'expert',
    command: '/expert',
    title: '打开或聚焦专家画布',
    desc: '展开左侧 SOP 工作流节点编排画布',
    icon: 'zw-expert',
    badge: '视图',
    keywords: 'expert 专家画布 sop 节点',
  },
];

function detectSlashTrigger(text, cursorPos) {
  const safeText = String(text || '');
  const pos = typeof cursorPos === 'number' ? cursorPos : safeText.length;
  const before = safeText.slice(0, pos);
  const m = /^\s*\/([a-zA-Z0-9_-]{0,24})$/.exec(before);
  if (!m) return null;
  const slashStart = before.indexOf('/');
  return {
    start: slashStart,
    end: pos,
    query: m[1] || '',
  };
}

function filterSlashCommands(query = '') {
  const q = String(query || '').trim().toLowerCase().replace(/^\//, '');
  if (!q) return SLASH_COMMANDS.slice();
  return SLASH_COMMANDS.filter((item) => (
    item.id.toLowerCase().includes(q)
    || item.command.toLowerCase().includes(q)
    || item.title.toLowerCase().includes(q)
    || item.desc.toLowerCase().includes(q)
    || item.keywords.toLowerCase().includes(q)
  ));
}

function parseSlashCommand(rawText = '') {
  const trimmed = String(rawText || '').trim();
  if (!trimmed.startsWith('/')) return null;
  const m = /^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!m) return null;
  const cmdId = m[1].toLowerCase();
  const rest = String(m[2] || '').trim();
  const matched = SLASH_COMMANDS.find((c) => c.id === cmdId);
  if (!matched) return null;
  return { command: matched, id: matched.id, argsText: rest };
}

function formatAskResolvedSummary(card, response) {
  if (!response) return '';
  if (typeof response === 'string') return response;
  if (response.cancelled) return String(response.summaryText || '已取消本次提问');
  if (response.summaryText) return String(response.summaryText);
  const parts = [];
  const questions = Array.isArray(card?.questions) ? card.questions : [];
  const answers = response.answers && typeof response.answers === 'object' ? response.answers : null;
  const questionNotes = (response.questionNotes && typeof response.questionNotes === 'object')
    ? response.questionNotes
    : ((response.otherTexts && typeof response.otherTexts === 'object') ? response.otherTexts : null);
  const seenQ = new Set();
  if (answers) {
    for (const [qId, val] of Object.entries(answers)) {
      const qObj = questions.find((q) => q && (q.id === qId || q.key === qId));
      const qTitle = qObj?.question || qObj?.title || qId;
      const valText = Array.isArray(val) ? val.filter(Boolean).join('、') : String(val || '').trim();
      const noteText = String(questionNotes?.[qId] || '').trim();
      if (valText && noteText) {
        parts.push(`${qTitle}：${valText}（补充：${noteText}）`);
        seenQ.add(qId);
      } else if (valText) {
        parts.push(`${qTitle}：${valText}`);
        seenQ.add(qId);
      } else if (noteText) {
        parts.push(`${qTitle}：${noteText}`);
        seenQ.add(qId);
      }
    }
  }
  if (questionNotes) {
    for (const [qId, rawNote] of Object.entries(questionNotes)) {
      if (seenQ.has(qId)) continue;
      const noteText = String(rawNote || '').trim();
      if (!noteText) continue;
      const qObj = questions.find((q) => q && (q.id === qId || q.key === qId));
      const qTitle = qObj?.question || qObj?.title || qId;
      parts.push(`${qTitle}：${noteText}`);
    }
  }
  const free = String(response.freeText || response.customText || '').trim();
  if (free) {
    parts.push(parts.length > 0 ? `补充：${free}` : free);
  }
  return parts.join('；');
}

function formatProductionPlanCompactSummary(card = {}) {
  const title = String(card.title || card.filmTitle || '拍摄制作计划').trim();
  const status = card.status || 'pending';
  const shotsCount = Array.isArray(card.shots) ? card.shots.length : 0;
  const durSec = Number(card.durationSec || card.shotsEstimatedDurationSec) || 0;
  const durText = durSec > 0 ? `${durSec}s` : (card.duration || card.durationText || '');
  const metaParts = [
    shotsCount > 0 ? `共 ${shotsCount} 镜` : '',
    durText,
  ].filter(Boolean);
  const metaTail = metaParts.length > 0 ? ` · ${metaParts.join(' · ')}` : '';
  if (status === 'approved') {
    return `已批准拍摄计划《${title}》${metaTail}`;
  }
  if (status === 'aborted') {
    return `已中止拍摄计划《${title}》`;
  }
  const fb = String(card.feedback || card.response?.feedback || card.submittedText || '').trim();
  return `已提修改意见《${title}》${fb ? `：${fb.slice(0, 48)}` : ''}`;
}

function appendTimelineThinking(timeline = [], delta = '') {
  const chunk = String(delta || '');
  if (!chunk) return timeline;
  const next = Array.isArray(timeline) ? timeline.slice() : [];
  const last = next[next.length - 1];
  if (last && last.kind === 'thinking') {
    next[next.length - 1] = { ...last, text: (last.text || '') + chunk };
  } else {
    next.push({ id: `tl_thk_${next.length + 1}`, kind: 'thinking', text: chunk });
  }
  return next;
}

function appendTimelineText(timeline = [], delta = '', newSegment = false) {
  const chunk = String(delta || '');
  if (!chunk) return timeline;
  const next = Array.isArray(timeline) ? timeline.slice() : [];
  const last = next[next.length - 1];
  if (!newSegment && last && last.kind === 'text') {
    next[next.length - 1] = { ...last, text: (last.text || '') + chunk };
    return next;
  }
  const cleanStart = chunk.replace(/^\n+/, '');
  if (!cleanStart) return timeline;
  next.push({ id: `tl_txt_${next.length + 1}`, kind: 'text', text: cleanStart });
  return next;
}

function appendTimelineUserSteer(timeline = [], entry = {}) {
  const rawObj = typeof entry === 'string'
    ? { text: entry }
    : (entry && typeof entry === 'object' ? entry : {});
  const cleanText = String(rawObj.text || '').trim();
  if (!cleanText) return timeline;
  const next = Array.isArray(timeline) ? timeline.slice() : [];
  const entryId = String(rawObj.id || '').trim();
  const createdAt = rawObj.createdAt || new Date().toISOString();
  if (entryId) {
    const idxById = next.findIndex((it) => it && it.kind === 'user_steer' && it.id === entryId);
    if (idxById >= 0) {
      next[idxById] = { ...next[idxById], text: cleanText, createdAt };
      return next;
    }
  }
  const existingOptIdx = next.findIndex((it) => (
    it
    && it.kind === 'user_steer'
    && String(it.text || '').trim() === cleanText
    && it.optimistic === true
  ));
  if (existingOptIdx >= 0) {
    next[existingOptIdx] = {
      id: entryId || next[existingOptIdx].id,
      kind: 'user_steer',
      text: cleanText,
      createdAt,
    };
    return next;
  }
  next.push({
    id: entryId || `tl_steer_${Date.now().toString(36)}_${next.length + 1}`,
    kind: 'user_steer',
    text: cleanText,
    createdAt,
    ...(rawObj.optimistic ? { optimistic: true } : {}),
  });
  return next;
}

function upsertTimelineToolStep(timeline = [], step) {
  if (!step || !step.id) return timeline;
  const next = Array.isArray(timeline) ? timeline.slice() : [];
  for (let i = next.length - 1; i >= 0; i--) {
    const item = next[i];
    if (item.kind !== 'tool_group') continue;
    const steps = Array.isArray(item.steps) ? item.steps : [];
    const hitIdx = steps.findIndex((s) => s.id === step.id);
    if (hitIdx >= 0) {
      const updatedSteps = steps.slice();
      updatedSteps[hitIdx] = step;
      next[i] = { ...item, steps: updatedSteps };
      return next;
    }
  }
  const last = next[next.length - 1];
  if (last && last.kind === 'tool_group') {
    next[next.length - 1] = { ...last, steps: [...(last.steps || []), step] };
  } else {
    next.push({ id: `tl_grp_${next.length + 1}`, kind: 'tool_group', steps: [step] });
  }
  return next;
}

function resolveCardStateUpdate(existing = {}, { kind, source = 'card', response = null } = {}) {
  const cardKind = kind || existing.kind || (Array.isArray(existing.questions) ? 'ask_user_choices' : 'present_production_plan');
  if (cardKind === 'present_production_plan') {
    const approved = Boolean(response?.approved);
    const feedback = String(response?.feedback || response?.freeText || response?.text || '').trim();
    return {
      ...existing,
      kind: cardKind,
      status: approved ? 'approved' : (source === 'free_text' ? 'free_text' : 'revised'),
      source,
      response,
      feedback,
      submittedText: feedback,
    };
  }
  const summary = formatAskResolvedSummary(existing, response)
    || String(response?.freeText || response?.customText || response?.text || '').trim();
  return {
    ...existing,
    kind: cardKind,
    status: source === 'free_text' ? 'free_text' : 'submitted',
    source,
    response,
    submittedSummary: summary,
    submittedText: String(response?.freeText || response?.customText || '').trim(),
  };
}

function upsertTimelineGuidedCard(timeline = [], nextCard) {
  if (!nextCard || !nextCard.interactionId) return Array.isArray(timeline) ? timeline : [];
  const next = Array.isArray(timeline) ? timeline.slice() : [];
  const idx = next.findIndex((it) => it && it.kind === 'guided_card' && it.interactionId === nextCard.interactionId);
  if (idx >= 0) {
    next[idx] = {
      ...next[idx],
      card: { ...(next[idx].card || {}), ...nextCard },
    };
    return next;
  }
  next.push({
    id: `tl_card_${next.length + 1}`,
    kind: 'guided_card',
    interactionId: nextCard.interactionId,
    card: { ...nextCard },
  });
  return next;
}

function resolveTimelineGuidedCard(timeline = [], { interactionId, kind, source = 'card', response = null } = {}) {
  if (!interactionId) return Array.isArray(timeline) ? timeline : [];
  const next = Array.isArray(timeline) ? timeline.slice() : [];
  const idx = next.findIndex((it) => it && it.kind === 'guided_card' && it.interactionId === interactionId);
  if (idx < 0) return next;
  const updatedCard = resolveCardStateUpdate(next[idx].card || {}, { kind, source, response });
  next[idx] = { ...next[idx], card: updatedCard };
  return next;
}

function cancelTimelineGuidedCards(timeline = [], interactionId = '') {
  const next = Array.isArray(timeline) ? timeline.slice() : [];
  return next.map((it) => {
    if (!it || it.kind !== 'guided_card') return it;
    if (interactionId && it.interactionId !== interactionId) return it;
    const card = it.card || {};
    if (card.status && card.status !== 'pending') return it;
    return { ...it, card: { ...card, status: 'aborted' } };
  });
}

function upsertTimelineSopEntry(timeline = [], sopEntry) {
  if (!sopEntry) return Array.isArray(timeline) ? timeline : [];
  const next = Array.isArray(timeline) ? timeline.slice() : [];
  const entryKey = String(sopEntry.filePath || sopEntry.sopId || sopEntry.sopName || '').trim();
  if (entryKey) {
    const idx = next.findIndex((it) => (
      it && it.kind === 'sop_entry'
      && String(it.sopEntry?.filePath || it.sopEntry?.sopId || it.sopEntry?.sopName || '').trim() === entryKey
    ));
    if (idx >= 0) {
      next[idx] = { ...next[idx], sopEntry: { ...sopEntry } };
      return next;
    }
  }
  next.push({
    id: `tl_sop_${next.length + 1}`,
    kind: 'sop_entry',
    sopEntry: { ...sopEntry },
  });
  return next;
}

function buildFallbackTimeline({ liveTimeline = [], reasoning = '', toolSteps = [], reply = '', planSteps = null } = {}) {
  if (Array.isArray(liveTimeline) && liveTimeline.length > 0) {
    const out = liveTimeline
      .map((item) => {
        if (!item) return null;
        if (item.kind === 'tool_group') {
          return Array.isArray(item.steps) && item.steps.length > 0
            ? { id: item.id, kind: 'tool_group', steps: item.steps }
            : null;
        }
        if (item.kind === 'plan_board' && (item.planSteps || item.plan)) {
          const p = item.planSteps || item.plan;
          return {
            id: item.id,
            kind: 'plan_board',
            planSteps: {
              ...p,
              steps: Array.isArray(p.steps) ? p.steps.map((s) => ({ ...s })) : [],
            },
          };
        }
        if (item.kind === 'guided_card' && item.card) {
          return {
            id: item.id,
            kind: 'guided_card',
            interactionId: item.interactionId || item.card.interactionId || '',
            card: { ...item.card },
          };
        }
        if (item.kind === 'sop_entry' && item.sopEntry) {
          return {
            id: item.id,
            kind: 'sop_entry',
            sopEntry: { ...item.sopEntry },
          };
        }
        if (item.kind === 'user_steer') {
          const sTxt = String(item.text || '').trim();
          return sTxt
            ? {
                id: item.id,
                kind: 'user_steer',
                text: sTxt,
                ...(item.createdAt ? { createdAt: item.createdAt } : {}),
              }
            : null;
        }
        const txt = String(item.text || '').trim();
        return txt ? { id: item.id, kind: item.kind, text: txt } : null;
      })
      .filter(Boolean);
    if (out.length > 0) return out;
  }
  const out = [];
  if (String(reasoning || '').trim()) {
    out.push({ id: 'tl_thk_1', kind: 'thinking', text: String(reasoning).trim() });
  }
  if (planSteps && Array.isArray(planSteps.steps) && planSteps.steps.length > 0) {
    out.push({
      id: 'tl_plan_1',
      kind: 'plan_board',
      planSteps: {
        title: planSteps.title || '任务执行计划',
        steps: planSteps.steps.map((s) => ({ ...s })),
      },
    });
  }
  if (Array.isArray(toolSteps) && toolSteps.length > 0) {
    out.push({ id: 'tl_grp_1', kind: 'tool_group', steps: toolSteps });
  }
  if (String(reply || '').trim()) {
    out.push({ id: 'tl_txt_1', kind: 'text', text: String(reply).trim() });
  }
  return out;
}

function upsertTimelinePlanBoard(timeline = [], planObj = null) {
  const safeTimeline = Array.isArray(timeline) ? timeline.slice() : [];
  if (!planObj || !Array.isArray(planObj.steps) || planObj.steps.length === 0) {
    return safeTimeline;
  }
  const normalizedPlan = {
    title: String(planObj.title || '任务执行计划').trim() || '任务执行计划',
    steps: planObj.steps.map((s, idx) => ({
      id: s?.id || `plan_${idx + 1}`,
      title: String(s?.title || `阶段 ${idx + 1}`),
      status: String(s?.status || 'pending'),
    })),
  };
  const existingIdx = safeTimeline.findIndex((it) => it && it.kind === 'plan_board');
  if (existingIdx >= 0) {
    safeTimeline[existingIdx] = {
      ...safeTimeline[existingIdx],
      planSteps: normalizedPlan,
    };
    return safeTimeline;
  }
  const newBoardItem = {
    id: `tl_plan_${safeTimeline.length + 1}`,
    kind: 'plan_board',
    planSteps: normalizedPlan,
  };
  // 将一级 Task 看板始终置顶在所有工具执行组之前（仅保留思考条在其上方）
  const firstToolIdx = safeTimeline.findIndex((it) => it && it.kind === 'tool_group');
  if (firstToolIdx >= 0) {
    safeTimeline.splice(firstToolIdx, 0, newBoardItem);
  } else {
    safeTimeline.push(newBoardItem);
  }
  return safeTimeline;
}

function finalizeStaleToolSteps(steps = [], reason = 'aborted') {
  if (!Array.isArray(steps)) return [];
  const now = Date.now();
  return steps.map((st) => {
    if (!st || typeof st !== 'object') return st;
    if (st.status !== 'running' && st.status !== 'waiting_approval') {
      return st;
    }
    const endedAt = Number(st.endedAt) > 0 ? Number(st.endedAt) : now;
    const startedAt = Number(st.startedAt) || 0;
    const durationMs = st.durationMs !== undefined && st.durationMs !== null
      ? Number(st.durationMs)
      : (startedAt > 0 ? Math.max(0, endedAt - startedAt) : undefined);
    const nextStatus = reason === 'error' ? 'error' : 'cancelled';
    const defaultSummary = reason === 'aborted'
      ? '已手工中止'
      : reason === 'error'
        ? '执行已中断'
        : '该步骤未正常结束';
    return {
      ...st,
      status: nextStatus,
      summary: st.summary || defaultSummary,
      endedAt,
      ...(durationMs !== undefined ? { durationMs } : {}),
    };
  });
}

function finalizeStalePlan(planSteps = null, reason = 'aborted') {
  if (!planSteps || typeof planSteps !== 'object') return planSteps;
  const rawSteps = Array.isArray(planSteps.steps) ? planSteps.steps : [];
  const nextStatus = reason === 'error' ? 'cancelled' : 'cancelled';
  return {
    ...planSteps,
    steps: rawSteps.map((s) => {
      if (!s || typeof s !== 'object') return s;
      if (s.status === 'running') {
        return { ...s, status: nextStatus };
      }
      return { ...s };
    }),
  };
}

function finalizeStaleTimeline(timeline = [], reason = 'aborted') {
  if (!Array.isArray(timeline)) return [];
  return timeline.map((item) => {
    if (!item || typeof item !== 'object') return item;
    if (item.kind === 'tool_group') {
      return {
        ...item,
        steps: finalizeStaleToolSteps(item.steps || [], reason),
      };
    }
    if (item.kind === 'plan_board' && item.planSteps) {
      return {
        ...item,
        planSteps: finalizeStalePlan(item.planSteps, reason),
      };
    }
    if (item.kind === 'guided_card' && item.card && reason !== 'done') {
      const cardStatus = item.card.status || 'pending';
      if (cardStatus === 'pending') {
        return {
          ...item,
          card: { ...item.card, status: 'aborted' },
        };
      }
    }
    return item;
  });
}

function shouldTranslateThinkingText(text = '') {
  const str = String(text || '').trim();
  if (str.length < 20) return false;
  const nonWs = str.replace(/\s+/g, '');
  if (!nonWs) return false;
  const zhMatches = nonWs.match(/[\u4e00-\u9fff]/g) || [];
  const latinMatches = nonWs.match(/[A-Za-z]/g) || [];
  const zhRatio = zhMatches.length / nonWs.length;
  const latinRatio = latinMatches.length / nonWs.length;
  return zhRatio < 0.15 && latinRatio > 0.40 && latinMatches.length >= 12;
}

const TOOL_ACTION_SKIP = new Set([
  'ask_user_choices',
  'present_production_plan',
  'publish_plan_steps',
  'fallback_llm_switch',
  'design_ask_clarification',
]);

const TOOL_ACTION_COMMAND = new Set([
  'run_shell_command',
  'execute_workflow_run',
  'skill_run_script',
]);

const TOOL_ACTION_READ = new Set([
  'read_file',
  'list_directory',
  'read_external_context',
  'inspect_workspace',
  'infinite_list_boards_and_nodes',
  'infinite_read_node_result',
  'get_workflow_run_status',
  'read_workflow_run_outputs',
  'tts_list_cast',
  'zaowu_live_artifact_list',
  'zaowu_brand_kit_get',
  'zaowu_timeline_get',
  'zaowu_timeline_preflight',
  'zaowu_skills_list',
  'skill_list',
  'skill_read_ref',
  'design_fetch_reference_url',
  'design_self_review',
]);

const TOOL_ACTION_SEARCH = new Set([
  'glob_files',
  'grep_files',
  'search_files',
  'zaowu_skills_invoke',
  'skill_search_data',
]);

const TOOL_ACTION_EDIT = new Set([
  'edit_file',
  'workspace_file_write',
  'save_sop',
  'create_blank_sop',
  'design_or_patch_sop',
  'patch_workflow_nodes',
  'install_or_create_extension',
  'zaowu_live_artifact_create',
  'zaowu_live_artifact_update',
  'zaowu_live_artifact_refresh',
  'zaowu_design_touch_edit_queue',
  'zaowu_brand_kit_update',
  'zaowu_timeline_mutate',
  'zaowu_timeline_export',
  'tts_upsert_cast_voice',
  'design_patch_element',
  'design_apply_tweaks',
  'design_export_handoff',
]);

const TOOL_ACTION_GENERATE = new Set([
  'generate_media',
  'generate_media_with_member',
  'render_text_creative_video',
  'record_web_video',
  'render_poster_png',
  'synthesize_procedural_bgm',
  'capture_app_screen_recording',
  'compose_final_video_from_assets',
  'tts_preview_voice',
  'tts_synthesize_shot',
  'zaowu_director_grid9_previs',
  'zaowu_character_turnaround_lock',
  'zaowu_external_handoff_prepare',
  'zaowu_external_handoff_ingest',
  'design_create_artifact',
]);

const TOOL_ACTION_CANVAS = new Set([
  'infinite_create_board',
  'infinite_organize_board',
  'infinite_switch_board',
  'infinite_rename_board',
  'infinite_build_storyboard',
  'infinite_auto_layout',
  'infinite_add_node',
  'infinite_update_node',
  'infinite_delete_node',
  'infinite_connect_nodes',
  'infinite_generate_node',
]);

function getStepToolName(step) {
  if (typeof step === 'string') return step.trim();
  if (!step || typeof step !== 'object') return '';
  return String(step.tool || step.toolName || step.name || '').trim();
}

function isStepAbortedStatus(status) {
  const s = String(status || '').trim().toLowerCase();
  return s === 'cancelled' || s === 'canceled' || s === 'aborted';
}

function classifyToolAction(step) {
  if (step && typeof step === 'object' && step.internalGuard === true) {
    return 'skip';
  }
  const toolName = getStepToolName(step);
  if (!toolName || TOOL_ACTION_SKIP.has(toolName)) return 'skip';
  if (step && typeof step === 'object' && step.displayAction) {
    const da = String(step.displayAction).trim().toLowerCase();
    if (da === 'list') return 'read';
    if (da === 'skip' || da === 'other') {
      if (da === 'skip') return 'skip';
    } else if (['command', 'read', 'search', 'edit', 'generate', 'canvas'].includes(da)) {
      return da;
    }
  }
  if (TOOL_ACTION_COMMAND.has(toolName)) return 'command';
  if (TOOL_ACTION_READ.has(toolName)) return 'read';
  if (TOOL_ACTION_SEARCH.has(toolName)) return 'search';
  if (TOOL_ACTION_EDIT.has(toolName)) return 'edit';
  if (TOOL_ACTION_GENERATE.has(toolName)) return 'generate';
  if (TOOL_ACTION_CANVAS.has(toolName)) return 'canvas';
  return 'other';
}

function formatToolActionVerb(step, opts = {}) {
  const isEn = Boolean(opts.isEn);
  const status = String(step?.effectiveStatus || step?.status || '').trim().toLowerCase();
  if (status === 'error' || status === 'denied') return isEn ? 'Failed' : '失败';
  if (isStepAbortedStatus(status)) return isEn ? 'Aborted' : '已中止';
  const toolName = getStepToolName(step);
  const action = classifyToolAction(step);
  if (toolName === 'list_directory' || (action === 'read' && (step?.isDirectory || step?.displayAction === 'list'))) {
    return isEn ? 'Listed' : '列出目录';
  }
  if (toolName === 'workspace_file_write') {
    return isEn ? 'Wrote' : '写入';
  }
  if (action === 'command') return isEn ? 'Ran' : '运行';
  if (action === 'read') return isEn ? 'Read' : '读取';
  if (action === 'search') return isEn ? 'Searched' : '搜索';
  if (action === 'edit') return isEn ? 'Edited' : '编辑';
  if (action === 'generate') return isEn ? 'Generated' : '生成';
  if (action === 'canvas') return isEn ? 'Canvas' : '画布';
  return isEn ? 'Action' : '执行';
}

function resolveStepDisplayTarget(step) {
  if (!step || typeof step !== 'object') return '';
  const toolName = getStepToolName(step);
  const candidates = [
    step.displayTarget,
    step.relPath,
    toolName === 'run_shell_command' ? step.command : '',
    step.argsPreview,
    step.targetPath,
    step.summary,
  ];
  for (const raw of candidates) {
    const val = String(raw || '').trim();
    if (!val) continue;
    if (toolName === 'run_shell_command') {
      return val.replace(/^\$\s+/, '');
    }
    return val;
  }
  return '';
}

function formatToolGroupSummary(steps = [], opts = {}) {
  const isEn = Boolean(opts.isEn);
  const list = Array.isArray(steps) ? steps : [];
  const counts = {
    command: 0,
    read: 0,
    search: 0,
    edit: 0,
    generate: 0,
    canvas: 0,
  };
  let failedCount = 0;
  let abortedCount = 0;
  let countedTotal = 0;

  for (const st of list) {
    if (!st || typeof st !== 'object') continue;
    const action = classifyToolAction(st);
    if (action === 'skip') continue;
    countedTotal += 1;
    if (Object.prototype.hasOwnProperty.call(counts, action)) {
      counts[action] += 1;
    }
    const status = String(st.effectiveStatus || st.status || '').trim().toLowerCase();
    if (status === 'error' || status === 'denied') failedCount += 1;
    else if (isStepAbortedStatus(status)) abortedCount += 1;
  }

  if (countedTotal === 0) return '';

  const parts = [];
  if (isEn) {
    if (counts.command > 0) parts.push(`Ran ${counts.command} ${counts.command === 1 ? 'command' : 'commands'}`);
    if (counts.read > 0) parts.push(`Read ${counts.read} ${counts.read === 1 ? 'file' : 'files'}`);
    if (counts.search > 0) parts.push(`Searched ${counts.search} ${counts.search === 1 ? 'time' : 'times'}`);
    if (counts.edit > 0) parts.push(`Edited ${counts.edit} ${counts.edit === 1 ? 'file' : 'files'}`);
    if (counts.generate > 0) parts.push(`Generated ${counts.generate} ${counts.generate === 1 ? 'asset' : 'assets'}`);
    if (counts.canvas > 0) parts.push(`Updated ${counts.canvas} canvas ${counts.canvas === 1 ? 'item' : 'items'}`);
  } else {
    if (counts.command > 0) parts.push(`已运行 ${counts.command} 条命令`);
    if (counts.read > 0) parts.push(`已读取 ${counts.read} 个文件`);
    if (counts.search > 0) parts.push(`已搜索 ${counts.search} 处`);
    if (counts.edit > 0) parts.push(`已编辑 ${counts.edit} 个文件`);
    if (counts.generate > 0) parts.push(`已生成 ${counts.generate} 项素材`);
    if (counts.canvas > 0) parts.push(`已更新 ${counts.canvas} 项画布`);
  }

  if (parts.length === 0) {
    parts.push(isEn ? `${countedTotal} ${countedTotal === 1 ? 'action' : 'actions'}` : `已执行 ${countedTotal} 步`);
  }

  let head = parts.join(isEn ? ', ' : '、');
  const tails = [];
  if (failedCount > 0) {
    tails.push(isEn ? `${failedCount} failed` : `${failedCount} 个失败`);
  }
  if (abortedCount > 0) {
    tails.push(isEn ? `${abortedCount} aborted` : `${abortedCount} 个已中止`);
  }
  if (tails.length > 0) {
    head = `${head} · ${tails.join(' · ')}`;
  }
  return head;
}

function sanitizeCommandForDisplay(rawCommand = '', opts = {}) {
  const preserveNewlines = Boolean(opts.preserveNewlines);
  let out = String(rawCommand || '')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1***')
    .replace(/((?:--?(?:api[-_]?key|token|access[-_]?token|secret|password|passwd|auth(?:orization)?))\s*[= ]\s*['"]?)([^\s'"]+)/gi, '$1***')
    .replace(/\b((?:OPENAI|ANTHROPIC|GEMINI|GOOGLE|DEEPSEEK|API|ACCESS|AUTH)[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)\s*=\s*['"]?)([^\s'"]+)/gi, '$1***')
    .replace(/\b(sk|pk|rk|ak|ghp|gho|AIza|ya29)[._-]?[A-Za-z0-9_-]{8,}/g, '$1-***');
  if (preserveNewlines) {
    return out.replace(/[ \t]+$/gm, '').trim();
  }
  return out.replace(/\s+/g, ' ').trim();
}

function normalizeDisplayPathAgainstRoots(rawPath = '', roots = []) {
  const clean = String(rawPath || '').trim();
  if (!clean) return '';
  if (/^https?:\/\//i.test(clean)) return clean;
  const normalized = clean.replace(/\\/g, '/');
  if (!/^(?:[A-Za-z]:\/|\/)/.test(normalized)) {
    return normalized.replace(/^\.\//, '');
  }
  const lowerTarget = normalized.toLowerCase();
  if (Array.isArray(roots)) {
    for (const rootRaw of roots) {
      const rootClean = String(rootRaw || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
      if (!rootClean) continue;
      const lowerRoot = rootClean.toLowerCase();
      if (lowerTarget === lowerRoot) return '.';
      if (lowerTarget.startsWith(`${lowerRoot}/`)) {
        return normalized.slice(rootClean.length + 1);
      }
    }
  }
  // 回退仅保留最后 3 段路径，避免泄露本机用户根
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length > 3) return parts.slice(-3).join('/');
  return normalized;
}

function computeSimpleDiffCounts(oldText = '', newText = '') {
  const aStr = String(oldText || '').replace(/\r\n/g, '\n');
  const bStr = String(newText || '').replace(/\r\n/g, '\n');
  if (aStr === bStr) return { added: 0, removed: 0 };
  const a = aStr === '' ? [] : aStr.split('\n');
  const b = bStr === '' ? [] : bStr.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let aEnd = a.length - 1;
  let bEnd = b.length - 1;
  while (aEnd >= start && bEnd >= start && a[aEnd] === b[bEnd]) {
    aEnd -= 1;
    bEnd -= 1;
  }
  const removed = Math.max(0, aEnd - start + 1);
  const added = Math.max(0, bEnd - start + 1);
  return { added, removed };
}

function mapAcpKindToDisplayAction(acpKind = '', title = '') {
  const k = String(acpKind || '').trim().toLowerCase();
  const t = String(title || '').trim().toLowerCase();
  if (k === 'execute' || k === 'terminal' || k === 'command' || /^(?:run|exec|bash|sh|cmd|powershell)\b/.test(t)) return 'command';
  if (k === 'edit' || k === 'write' || k === 'delete' || k === 'move' || /\b(?:edit|write|patch|replace|create_file|save)\b/.test(t)) return 'edit';
  if (k === 'search' || k === 'grep' || k === 'glob' || /\b(?:search|grep|find|glob|rg)\b/.test(t)) return 'search';
  if (k === 'read' || /\b(?:read|view|list_dir|ls|cat|inspect)\b/.test(t)) return 'read';
  if (k === 'fetch') return 'read';
  if (/\b(?:render|ffmpeg|audio|video|compose|image)\b/.test(t)) return 'generate';
  return 'other';
}

function extractAcpRawOutputText(rawOutput) {
  if (!rawOutput) return '';
  if (typeof rawOutput === 'string') return rawOutput;
  if (Array.isArray(rawOutput)) {
    return rawOutput.map((it) => (typeof it === 'string' ? it : (it?.text || it?.content?.text || ''))).filter(Boolean).join('\n');
  }
  if (typeof rawOutput === 'object') {
    if (typeof rawOutput.text === 'string') return rawOutput.text;
    if (typeof rawOutput.output === 'string') return rawOutput.output;
    if (typeof rawOutput.stdout === 'string') return rawOutput.stdout;
    try { return JSON.stringify(rawOutput); } catch { return ''; }
  }
  return String(rawOutput);
}

function normalizeAcpToolEvent(upd = {}, opts = {}) {
  if (!upd || typeof upd !== 'object') return null;
  const roots = Array.isArray(opts.roots) ? opts.roots : [];
  const prev = opts.prevStep && typeof opts.prevStep === 'object' ? opts.prevStep : null;
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const rawId = String(upd.toolCallId || upd.id || prev?.acpToolCallId || '').trim();
  if (!rawId) return null;
  const stepId = rawId.startsWith('acp_') ? rawId : `acp_${rawId}`;
  const rawStatus = String(upd.status || '').trim().toLowerCase();
  let status = prev?.status || 'running';
  if (rawStatus === 'completed' || rawStatus === 'done' || rawStatus === 'succeeded') status = 'done';
  else if (rawStatus === 'failed' || rawStatus === 'error' || rawStatus === 'denied') status = 'error';
  else if (rawStatus === 'cancelled' || rawStatus === 'canceled' || rawStatus === 'aborted') status = 'cancelled';
  else if (rawStatus === 'pending' || rawStatus === 'in_progress' || rawStatus === 'running') status = 'running';

  // 防乱序：已终态的步骤不被迟到的 running 覆盖
  if (prev && ['done', 'error', 'cancelled'].includes(prev.status) && status === 'running') {
    status = prev.status;
  }

  const rawInput = (upd.rawInput && typeof upd.rawInput === 'object') ? upd.rawInput : {};
  const title = String(upd.title || prev?.rawTitle || '').trim();
  const displayAction = (upd.kind || title)
    ? mapAcpKindToDisplayAction(upd.kind, title)
    : (prev?.displayAction || 'other');

  const rawCmd = String(
    rawInput.command
    || rawInput.CommandLine
    || rawInput.cmd
    || (displayAction === 'command' && /^(?:run_command|execute|bash|powershell|cmd)/i.test(title) ? '' : (displayAction === 'command' ? title : ''))
    || prev?.command
    || '',
  ).trim();
  const command = rawCmd ? sanitizeCommandForDisplay(rawCmd).slice(0, 220) : '';

  const contentBlocks = Array.isArray(upd.content) ? upd.content : [];
  const diffFiles = Array.isArray(prev?.diffFiles) ? prev.diffFiles.slice() : [];
  let addedTotal = Number(prev?.diffStats?.added) || 0;
  let removedTotal = Number(prev?.diffStats?.removed) || 0;
  let hasDiffUpdate = false;
  const outputSnippets = [];
  for (const blk of contentBlocks) {
    if (!blk || typeof blk !== 'object') continue;
    if (blk.type === 'diff' && blk.path) {
      const relDiffPath = normalizeDisplayPathAgainstRoots(blk.path, roots);
      const dCount = computeSimpleDiffCounts(blk.oldText, blk.newText);
      const existing = diffFiles.findIndex((f) => f.path === relDiffPath);
      if (existing >= 0) {
        diffFiles[existing] = { path: relDiffPath, added: dCount.added, removed: dCount.removed };
      } else {
        diffFiles.push({ path: relDiffPath, added: dCount.added, removed: dCount.removed });
      }
      hasDiffUpdate = true;
    } else if (blk.type === 'content' && blk.content?.text) {
      outputSnippets.push(sanitizeCommandForDisplay(blk.content.text).slice(0, 200));
    }
  }
  if (hasDiffUpdate) {
    addedTotal = diffFiles.reduce((acc, f) => acc + (Number(f.added) || 0), 0);
    removedTotal = diffFiles.reduce((acc, f) => acc + (Number(f.removed) || 0), 0);
  }

  const locations = Array.isArray(upd.locations) ? upd.locations : [];
  const firstLocPath = locations.find((l) => l && l.path)?.path || '';
  const inputPath = String(rawInput.path || rawInput.filePath || rawInput.Path || rawInput.target || firstLocPath || diffFiles[0]?.path || '').trim();
  const relPath = inputPath ? normalizeDisplayPathAgainstRoots(inputPath, roots) : (prev?.relPath || '');
  const isDirectory = Boolean(
    /\b(?:list_dir|list_directory|ls|dir|get-childitem)\b/i.test(title)
    || (relPath && /\/$/.test(relPath))
    || prev?.isDirectory,
  );
  const queryText = String(rawInput.query || rawInput.pattern || rawInput.Query || '').trim();
  const displayTarget = command
    || (queryText ? `${queryText}${relPath ? ` in ${relPath}` : ''}` : '')
    || relPath
    || sanitizeCommandForDisplay(title).slice(0, 140)
    || prev?.displayTarget
    || '';

  const rawOutText = sanitizeCommandForDisplay(extractAcpRawOutputText(upd.rawOutput));
  const exitMatch = /exit(?:\s*code)?\s*[:=]?\s*(-?\d+)/i.exec(rawOutText);
  const exitCode = exitMatch ? Number(exitMatch[1]) : prev?.exitCode;

  const toolNameMap = {
    command: 'run_shell_command',
    edit: 'edit_file',
    read: isDirectory ? 'list_directory' : 'read_file',
    search: 'search_files',
    generate: 'render_text_creative_video',
  };
  const tool = prev?.tool || toolNameMap[displayAction] || 'acp_native_tool';
  const labelMap = {
    command: '运行命令',
    edit: '编辑文件',
    read: isDirectory ? '列出目录' : '读取文件',
    search: '搜索文件',
    generate: '生成与渲染',
  };
  const toolLabel = prev?.toolLabel || labelMap[displayAction] || (title ? sanitizeCommandForDisplay(title).slice(0, 48) : '工具操作');

  const tailLines = [
    ...(outputSnippets.length > 0 ? outputSnippets : []),
    ...(rawOutText ? [rawOutText.slice(-260)] : []),
  ].filter(Boolean);
  const outputTail = tailLines.length > 0
    ? tailLines.slice(-4)
    : (Array.isArray(prev?.outputTail) ? prev.outputTail : []);

  const startedAt = prev?.startedAt || now;
  const isFinished = status === 'done' || status === 'error' || status === 'cancelled';
  const endedAt = isFinished ? (prev?.endedAt || now) : null;
  const durationMs = isFinished && endedAt !== null ? Math.max(0, endedAt - startedAt) : (prev?.durationMs ?? null);
  const summaryBase = status === 'done'
    ? (displayTarget ? `已完成 ${displayTarget}` : '执行完成')
    : (status === 'error' ? (rawOutText ? rawOutText.slice(0, 140) : '执行失败') : (status === 'cancelled' ? '已中止' : (displayTarget || toolLabel)));

  return {
    ...(prev || {}),
    id: stepId,
    acpToolCallId: rawId,
    source: 'acp_native',
    tool,
    toolLabel,
    rawTitle: title || prev?.rawTitle || '',
    displayAction: displayAction === 'read' && isDirectory ? 'list' : displayAction,
    displayTarget,
    ...(relPath ? { relPath } : {}),
    command,
    argsPreview: command ? `$ ${command}` : displayTarget,
    isDirectory,
    internalGuard: false,
    riskLevel: 'safe',
    status,
    summary: sanitizeCommandForDisplay(summaryBase).slice(0, 180),
    thoughtSummary: prev?.thoughtSummary || (displayTarget ? `${toolLabel}：${displayTarget}` : toolLabel),
    startedAt,
    endedAt,
    durationMs,
    outputTail,
    ...(diffFiles.length > 0 ? { diffFiles, diffStats: { added: addedTotal, removed: removedTotal } } : (prev?.diffStats ? { diffStats: prev.diffStats } : {})),
    ...(exitCode !== undefined && Number.isFinite(exitCode) ? { exitCode } : {}),
  };
}

function collectChangedFiles(steps = []) {
  const seen = new Set();
  const list = Array.isArray(steps) ? steps : [];
  for (const st of list) {
    if (!st || typeof st !== 'object' || st.internalGuard) continue;
    const action = classifyToolAction(st);
    if (action !== 'edit') continue;
    if (Array.isArray(st.diffFiles) && st.diffFiles.length > 0) {
      for (const df of st.diffFiles) {
        if (df?.path) seen.add(String(df.path).replace(/\\/g, '/'));
      }
      continue;
    }
    const target = String(st.relPath || st.displayTarget || '').trim().replace(/\\/g, '/');
    if (target && !target.startsWith('type=')) seen.add(target);
  }
  return Array.from(seen);
}

function formatLiveActivitySummary(steps = [], opts = {}) {
  const isEn = Boolean(opts.isEn);
  const list = (Array.isArray(steps) ? steps : []).filter(
    (st) => st && typeof st === 'object' && !st.synthetic && classifyToolAction(st) !== 'skip',
  );
  if (list.length === 0) return null;

  const isActive = (st) => {
    const s = String(st.effectiveStatus || st.status || '').toLowerCase();
    return s === 'running' || s === 'waiting_approval';
  };

  // 优先聚焦当前运行中的步骤；若无，则取最后一个步骤做摘要
  let focus = null;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (isActive(list[i])) {
      focus = list[i];
      break;
    }
  }
  if (!focus) focus = list[list.length - 1];

  const kind = classifyToolAction(focus);
  const sameKindSteps = list.filter((st) => classifyToolAction(st) === kind);
  const activeSameKind = sameKindSteps.filter(isActive);

  // 对标补图一/补图二：
  // - command: 累计已执行/运行中命令数 + 当前脱敏命令
  // - edit: 本次正在编辑的文件数 N vs 累计去重变更文件数 M（Diff M files）
  const changedFiles = collectChangedFiles(list);
  const totalChangedFiles = Math.max(
    Number(opts.totalChangedFiles) || 0,
    changedFiles.length,
  );
  const commandCount = Math.max(activeSameKind.length, sameKindSteps.length);
  const editActiveCount = activeSameKind.length > 0 ? activeSameKind.length : Math.max(1, sameKindSteps.length);
  const displayTargetRaw = resolveStepDisplayTarget(focus);
  const detail = kind === 'command'
    ? sanitizeCommandForDisplay(focus.command || displayTargetRaw)
    : String(displayTargetRaw || '').trim();

  const iconMap = {
    command: 'terminal',
    edit: 'pencil',
    read: focus.isDirectory || focus.displayAction === 'list' || focus.tool === 'list_directory' ? 'folder' : 'file-text',
    search: 'search',
    generate: 'sparkles',
    canvas: 'layers',
    other: 'wrench',
  };
  const icon = iconMap[kind] || 'wrench';

  let headline = '';
  let diffLabel = '';
  let phaseLabel = '';
  if (kind === 'command') {
    headline = isEn ? `Running ${commandCount} ${commandCount === 1 ? 'command' : 'commands'}` : `正在运行 ${commandCount} 条命令`;
    phaseLabel = isEn ? 'Running commands' : '正在执行命令';
  } else if (kind === 'edit') {
    headline = isEn ? `Editing ${editActiveCount} ${editActiveCount === 1 ? 'file' : 'files'}` : `正在编辑 ${editActiveCount} 个文件`;
    if (totalChangedFiles > 0) {
      diffLabel = totalChangedFiles === 1 ? 'Diff 1 file' : `Diff ${totalChangedFiles} files`;
    }
    phaseLabel = isEn ? 'Editing files' : '正在编辑文件';
  } else if (kind === 'read') {
    const isDir = focus.isDirectory || focus.displayAction === 'list' || focus.tool === 'list_directory';
    const cnt = activeSameKind.length > 0 ? activeSameKind.length : sameKindSteps.length;
    headline = isDir
      ? (isEn ? `Listing ${cnt} ${cnt === 1 ? 'directory' : 'directories'}` : `正在列出 ${cnt} 个目录`)
      : (isEn ? `Reading ${cnt} ${cnt === 1 ? 'file' : 'files'}` : `正在读取 ${cnt} 个文件`);
    phaseLabel = isDir ? (isEn ? 'Listing directory' : '正在列出目录') : (isEn ? 'Reading files' : '正在读取文件');
  } else if (kind === 'search') {
    const cnt = activeSameKind.length > 0 ? activeSameKind.length : sameKindSteps.length;
    headline = isEn ? `Searching ${cnt} ${cnt === 1 ? 'place' : 'places'}` : `正在搜索 ${cnt} 处`;
    phaseLabel = isEn ? 'Searching workspace' : '正在搜索工作区';
  } else if (kind === 'generate') {
    const cnt = activeSameKind.length > 0 ? activeSameKind.length : sameKindSteps.length;
    headline = isEn ? `Generating ${cnt} ${cnt === 1 ? 'asset' : 'assets'}` : `正在生成 ${cnt} 项素材`;
    phaseLabel = isEn ? 'Generating assets' : '正在生成与渲染';
  } else if (kind === 'canvas') {
    const cnt = activeSameKind.length > 0 ? activeSameKind.length : sameKindSteps.length;
    headline = isEn ? `Updating ${cnt} canvas ${cnt === 1 ? 'item' : 'items'}` : `正在更新 ${cnt} 项画布`;
    phaseLabel = isEn ? 'Updating canvas' : '正在更新画布';
  } else {
    const cnt = activeSameKind.length > 0 ? activeSameKind.length : sameKindSteps.length;
    headline = isEn ? `Running ${cnt} ${cnt === 1 ? 'step' : 'steps'}` : `正在执行 ${cnt} 个步骤`;
    phaseLabel = isEn ? 'Working' : '正在执行操作';
  }

  return {
    kind,
    icon,
    headline,
    detail: kind === 'edit' ? '' : detail,
    rawDetail: detail,
    diffLabel,
    activeCount: kind === 'edit' ? editActiveCount : (activeSameKind.length || sameKindSteps.length),
    totalChangedFiles,
    changedFiles,
    phaseLabel,
  };
}

module.exports = {
  INFINITE_WRITE_TOOLS,
  cleanErrorStackText,
  shouldShowInfiniteSyncHint,
  classifyDirectorError,
  switchBackupAndRetryTurn,
  VALID_CHAT_MODES,
  CHAT_MODE_META,
  normalizeChatMode,
  cycleChatMode,
  SLASH_COMMANDS,
  detectSlashTrigger,
  filterSlashCommands,
  parseSlashCommand,
  formatAskResolvedSummary,
  formatProductionPlanCompactSummary,
  classifyToolAction,
  formatToolActionVerb,
  resolveStepDisplayTarget,
  formatToolGroupSummary,
  sanitizeCommandForDisplay,
  normalizeAcpToolEvent,
  collectChangedFiles,
  formatLiveActivitySummary,
  appendTimelineThinking,
  appendTimelineText,
  appendTimelineUserSteer,
  upsertTimelineToolStep,
  upsertTimelinePlanBoard,
  resolveCardStateUpdate,
  upsertTimelineGuidedCard,
  resolveTimelineGuidedCard,
  cancelTimelineGuidedCards,
  upsertTimelineSopEntry,
  buildFallbackTimeline,
  finalizeStaleToolSteps,
  finalizeStaleTimeline,
  finalizeStalePlan,
  shouldTranslateThinkingText,
};
