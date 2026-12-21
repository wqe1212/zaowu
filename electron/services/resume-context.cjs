'use strict';
/**
 * 续接上下文与执行护栏（P0-2A / 1C）
 *
 * 纯逻辑模块：
 * - 把 ProjectExecutionState 组装成每轮注入的续接记忆块；
 * - 识别「继续执行」类消息；
 * - 续接执行时拦截重复立项、画布重置/重复建卡、已确认非阻塞事项的重复澄清；
 * - 保留必要的安全/高风险询问（删除、付费、密钥、权限、外部发布等绝不拦截）。
 */
const pes = require('./project-execution-state.cjs');

const CONTINUATION_RE = /^(?:请|麻烦|好的|好|嗯|ok|okay)?[\s,，。:：]*(?:继续|接着|继续执行|接着执行|继续做|继续完成|继续推进|接着做|接着完成|按计划继续|按原计划继续|往下做|往下推进|下一步|go\s*on|continue|resume|keep\s*going|proceed)\b/i;
const RESET_RE = /(?:重新规划|重做计划|重建计划|重新立项|另起计划|新计划|重置画布|清空画布|重建画布|清空节点|重置项目|重新开始|从头开始|推翻重来|reset\s*(?:canvas|plan|board))/i;
const EXPLICIT_DELETE_RE = /(?:删除|删掉|移除|清空|清理|重置|重建)/;
const EXPLICIT_ADD_RE = /(?:新增|再加|加一个|添加|补一个|增加|再来一个|新建|多加)/;
const SAFETY_SENSITIVE_RE = /(?:删除|删掉|清空|重置|覆盖|替换|抹除|销毁|付费|扣费|充值|购买|支付|费用|价格|预算|密钥|api[\s_-]*key|token|密码|隐私|权限|授权|安装|卸载|执行命令|运行命令|终端|shell|脚本|格式化|危险|高风险|不可逆|上传|外发|发布|公开|分享到|root|管理员|安全风险|合同|license|版权)/i;

function isContinuationMessage(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return false;
  if (RESET_RE.test(t)) return false;
  if (CONTINUATION_RE.test(t)) return true;
  return t.length <= 30
    && /(?:继续|接着|下一步|往下|按计划)/.test(t)
    && !/(?:重新|改做|改拍|新项目|新建|不要|取消|停)/.test(t);
}

function isResetOrRebuildRequest(text) {
  return RESET_RE.test(String(text || ''));
}

function isExplicitDeleteRequest(text) {
  return EXPLICIT_DELETE_RE.test(String(text || ''));
}

function isExplicitAddRequest(text) {
  return EXPLICIT_ADD_RE.test(String(text || ''));
}

function isSafetySensitiveQuestion(text) {
  return SAFETY_SENSITIVE_RE.test(String(text || ''));
}

function safeShorten(text, maxLen) {
  const s = String(text === undefined || text === null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.length > maxLen ? `${s.slice(0, Math.max(1, maxLen - 1))}…` : s;
}

function getBoardsList(state) {
  const boards = state && state.canvas && typeof state.canvas.boards === 'object' ? state.canvas.boards : {};
  return Object.entries(boards)
    .map(([boardId, board]) => ({ boardId: board?.boardId || boardId, ...(board || {}) }))
    .filter((b) => Array.isArray(b.nodes));
}

function buildResumeContextBlock(state, options = {}) {
  if (!state || typeof state !== 'object' || !pes.hasMeaningfulState(state)) return '';
  const lines = [];
  const projectId = safeShorten(options.projectId || state.projectId || 'default-project', 80);
  const chatSessionId = safeShorten(options.chatSessionId || state.chatSessionId || 'default-session', 80);
  const runtimePermissionMode = pes.normalizePermissionMode(options.permissionMode || '')
    || pes.normalizePermissionMode(state.authorization?.permissionMode || '')
    || 'auto';

  lines.push('【项目执行记忆 · ProjectExecutionState（按项目 + 会话隔离原子落盘，重启与后续轮次自动恢复）】');
  lines.push(`- 隔离键：项目=${projectId}；会话=${chatSessionId}；状态版本=${state.version || pes.STATE_VERSION}`);

  const goalTitle = safeShorten(state.goal?.title || '', 80);
  const goalSummary = safeShorten(state.goal?.summary || '', 320);
  if (goalTitle || goalSummary) {
    lines.push(`- 目标设定：${goalTitle ? `《${goalTitle.replace(/^《|》$/g, '')}》` : ''}${goalTitle && goalSummary ? '｜' : ''}${goalSummary}`);
  }

  const decisions = Array.isArray(state.decisions) ? state.decisions.slice(-12) : [];
  if (decisions.length > 0) {
    lines.push('- 已确认决策 / 非阻塞延后项：');
    for (const d of decisions) {
      const tag = pes.isNonBlockingDecision(d)
        ? '非阻塞延后项：已确认，继续执行不得重复澄清'
        : '已确认决策';
      const topicNote = d.topic && !String(d.text || '').includes(d.topic) ? `（主题：${d.topic}）` : '';
      lines.push(`  - [${tag}] ${safeShorten(d.text || d.topic || '', 140)}${topicNote}`);
    }
  }

  lines.push(`- 当前授权：${runtimePermissionMode}（仅沿用当前运行时权限策略；历史执行记忆绝不允许扩大当前授权，删除/付费/密钥/权限变更/外部发布等必要安全询问仍必须保留）`);

  const planSteps = Array.isArray(state.plan?.steps) ? state.plan.steps : [];
  if (planSteps.length > 0) {
    lines.push(`- 已立项计划：${safeShorten(state.plan?.title || '执行计划', 80)}（禁止重复调用 publish_plan_steps 重复立项，直接推进未完成步骤）`);
    planSteps.slice(0, 20).forEach((step, idx) => {
      lines.push(`  ${idx + 1}. [${step.status || 'pending'}] ${safeShorten(step.title || '', 80)}`);
    });
  }

  const boards = getBoardsList(state).filter((b) => b.nodes.length > 0);
  if (boards.length > 0) {
    lines.push('- 画布与素材索引（真实工具结果落盘；继续执行禁止重置、清空或删除既有画布节点）：');
    for (const board of boards.slice(0, 4)) {
      const nodes = board.nodes.slice(0, 48).map((n) => (
        `${safeShorten(n.title || n.id || '节点', 60)}${n.type ? `[${safeShorten(n.type, 20)}]` : ''}${n.status ? `（${safeShorten(n.status, 16)}）` : ''}`
      )).join('、');
      lines.push(`  - 画布 ${safeShorten(board.boardId, 60)}${board.title ? `「${safeShorten(board.title, 40)}」` : ''}：${nodes}`);
    }
  }

  const materials = Array.isArray(state.materials) ? state.materials.slice(-12) : [];
  if (materials.length > 0) {
    lines.push(`- 素材索引（仅文件名，共 ${state.materials.length} 项）：${materials.map((m) => `${safeShorten(m.fileName || m.path || '', 60)}${m.kind ? `[${m.kind}]` : ''}`).join('、')}`);
  }

  const remoteTasks = Array.isArray(state.checkpoint?.remoteTasks)
    ? state.checkpoint.remoteTasks.filter((t) => t && t.taskId && !['done', 'completed', 'failed', 'expired', 'cancelled'].includes(String(t.status || '').toLowerCase()))
    : [];
  if (remoteTasks.length > 0) {
    lines.push(`- 未完成远端异步任务（重启续查，严禁重复提交）：${remoteTasks.slice(-8).map((t) => `${safeShorten(t.taskId, 40)}${t.nodeId ? `@${safeShorten(t.nodeId, 32)}` : ''}${t.status ? `[${safeShorten(t.status, 16)}]` : ''}`).join('、')}`);
  }

  const recentTools = Array.isArray(state.toolLog) ? state.toolLog.slice(-6) : [];
  if (recentTools.length > 0) {
    lines.push(`- 最近工具执行轨迹（共 ${state.toolLog.length} 步）：${recentTools.map((t) => `${safeShorten(t.toolName, 36)}[${safeShorten(t.status || 'done', 12)}]${t.summary ? `:${safeShorten(t.summary, 42)}` : ''}`).join(' → ')}`);
  }

  lines.push('- 续接执行铁律：');
  lines.push('  1. 沿用上述目标与已立项计划，禁止重复立项；请接着推进尚未完成的步骤并基于已有结果收尾。');
  lines.push('  2. 既有画布与节点不得被重置、清空或删除（除非创作者本轮消息明确要求重建/删除）。');
  lines.push('  3. 已确认的延后/非阻塞决策（如“音频后补”）不得再次用 ask_user_choices 重复澄清；仅对新的、未确认的安全/高风险事项发起必要询问。');
  lines.push('  4. 只把真实工具结果与上述磁盘记忆当事实，严禁编造未执行的操作或重复生成已有产物。');

  const block = lines.join('\n');
  const maxChars = Math.max(800, Number(options.maxChars) || 3200);
  return block.length > maxChars ? `${block.slice(0, maxChars - 20)}\n…（执行记忆已按预算截断）` : block;
}

/* ---------------------------------------------------------------------------
 * 重复澄清判定
 * ------------------------------------------------------------------------- */

function extractQuestions(args = {}) {
  const list = Array.isArray(args?.questions) ? args.questions : [];
  const out = [];
  list.forEach((raw, idx) => {
    if (typeof raw === 'string') {
      const text = safeShorten(raw, 240);
      if (text) out.push({ id: `q_${idx + 1}`, text, options: [] });
      return;
    }
    const q = (raw && typeof raw === 'object') ? raw : {};
    const text = safeShorten(q.question || q.title || q.label || q.prompt || '', 240);
    const options = Array.isArray(q.options)
      ? q.options.map((o) => (typeof o === 'string' ? o : String(o?.label || o?.text || o?.value || ''))).filter(Boolean)
      : [];
    if (text || options.length > 0) {
      out.push({ id: String(q.id || `q_${idx + 1}`), text: text || options.join('、'), options });
    }
  });
  return out;
}

function decisionMatchesQuestion(decision, questionText) {
  if (!decision || !questionText) return false;
  if (decision.kind === 'execution_authorization' || decision.kind === 'plan_approval') return false;
  if (!['deferred_nonblocking', 'non_blocking', 'confirmed'].includes(decision.status)) return false;
  const q = String(questionText).toLowerCase();
  const needles = [decision.topic, ...(Array.isArray(decision.keywords) ? decision.keywords : [])]
    .map((x) => String(x || '').trim().toLowerCase())
    .filter((x) => x.length >= 2 && !/后补|稍后|待补/.test(x));
  for (const needle of needles) {
    if (q.includes(needle)) return true;
  }
  return false;
}

function looksLikeClarificationQuestion(question) {
  const text = `${question?.text || ''} ${(question?.options || []).join(' ')}`;
  return /(?:是否|要不要|需不需要|还是|确认|请问|哪一|哪个|怎么|如何|吗[？?]?)/.test(text)
    || /^(?:是|否|好|不用|需要|不需要)$/.test(String(question?.options?.[0] || '').trim());
}

function evaluateAskGuard(state, args = {}, options = {}) {
  const questions = extractQuestions(args);
  if (questions.length === 0) return { intercept: false };
  const matched = [];
  const unresolved = [];

  for (const question of questions) {
    const haystack = `${question.text} ${question.options.join(' ')}`;
    // 安全敏感/高风险问题永不拦截：保留必要安全询问
    if (isSafetySensitiveQuestion(haystack)) {
      unresolved.push({ question, reason: 'safety_sensitive' });
      continue;
    }
    // 明确变更意图（换方案/新增/放弃）不当作重复澄清
    if (/(?:取消|放弃|不采用|改为|换成|新增|另一个|其他方案)/.test(question.text)) {
      unresolved.push({ question, reason: 'explicit_change' });
      continue;
    }
    const decision = (Array.isArray(state?.decisions) ? state.decisions : [])
      .find((d) => decisionMatchesQuestion(d, haystack));
    if (decision) {
      if (looksLikeClarificationQuestion(question) || options.isContinuation) {
        matched.push({ question, decision });
      } else {
        unresolved.push({ question, reason: 'not_clarification' });
      }
    } else {
      unresolved.push({ question, reason: 'no_recorded_decision' });
    }
  }

  if (matched.length > 0 && unresolved.length === 0) {
    const primary = matched[0];
    return {
      intercept: true,
      decision: primary.decision,
      matched,
      reason: `已确认决策「${primary.decision.text || primary.decision.topic}」（非阻塞延后项/已确认事项），不得在续接执行时重复澄清`,
    };
  }
  return { intercept: false, matched, unresolved };
}

/* ---------------------------------------------------------------------------
 * 重复立项与画布保护
 * ------------------------------------------------------------------------- */

function evaluatePlanGuard(state, args = {}, options = {}) {
  const existingSteps = Array.isArray(state?.plan?.steps) ? state.plan.steps : [];
  if (existingSteps.length === 0) return { block: false };
  const nextSig = pes.computePlanSignature(args?.steps || []);
  const same = Boolean(nextSig && nextSig === state.plan.signature);
  const isContinuation = Boolean(options.isContinuation);
  const explicitRebuild = isResetOrRebuildRequest(options.userMessage || '');
  if (same || (isContinuation && !explicitRebuild)) {
    return {
      block: true,
      reason: same
        ? '相同任务计划已立项，禁止重复调用 publish_plan_steps 重复立项'
        : '继续执行禁止重复立项，沿用已立项计划直接推进未完成步骤',
      plan: state.plan,
    };
  }
  return { block: false };
}

function evaluateCanvasGuard(state, toolName, args = {}, options = {}) {
  const boards = getBoardsList(state);
  const hasAnyNodes = boards.some((b) => b.nodes.length > 0);
  if (!hasAnyNodes) return { block: false };

  const boardId = String(args?.boardId || state?.canvas?.lastBoardId || 'default-board').trim() || 'default-board';
  const board = boards.find((b) => b.boardId === boardId);
  const nodes = Array.isArray(board?.nodes) ? board.nodes : [];
  const isContinuation = Boolean(options.isContinuation);
  const userMessage = String(options.userMessage || '');
  const explicitReset = isResetOrRebuildRequest(userMessage) || isExplicitDeleteRequest(userMessage);

  if (toolName === 'infinite_delete_node') {
    const nodeId = String(args?.nodeId || '').trim();
    const hit = nodeId && nodes.some((n) => n.id === nodeId);
    if (hit && isContinuation && !explicitReset) {
      return {
        block: true,
        reason: '续接保护：继续执行禁止删除既有画布节点，请沿用已有画布推进',
        nodeId,
      };
    }
    return { block: false };
  }

  if (toolName === 'infinite_build_storyboard' && (args?.resetBoard === true || args?.resetBoard === 'true')) {
    if (!explicitReset) {
      return {
        block: true,
        reason: '续接保护：继续执行禁止以 resetBoard 重置既有画布，请沿用已有节点推进',
      };
    }
    return { block: false };
  }

  if (toolName === 'infinite_delete_board' || /^infinite_(?:reset|clear)/i.test(String(toolName || ''))) {
    if (!explicitReset) {
      return {
        block: true,
        reason: '续接保护：继续执行禁止重置、清空或删除既有画布',
      };
    }
    return { block: false };
  }

  if (toolName === 'infinite_add_node' && isContinuation && !isExplicitAddRequest(userMessage)) {
    const title = String(
      args?.title || args?.node?.title || args?.node?.data?.title || '',
    ).trim();
    if (title) {
      const dup = nodes.find((n) => String(n.title || '').trim() === title);
      if (dup) {
        return {
          block: false,
          duplicateSkipped: true,
          existingNode: dup,
          reason: `续接保护：画布已存在节点「${title}」，无需重复建卡，请直接复用现有节点推进`,
        };
      }
    }
  }

  return { block: false };
}

module.exports = {
  isContinuationMessage,
  isResetOrRebuildRequest,
  isExplicitDeleteRequest,
  isExplicitAddRequest,
  isSafetySensitiveQuestion,
  buildResumeContextBlock,
  extractQuestions,
  decisionMatchesQuestion,
  evaluateAskGuard,
  evaluatePlanGuard,
  evaluateCanvasGuard,
};
