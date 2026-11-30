'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let reduceSessionRunEvent;
let resolveEventSessionId;
let markSessionRunRead;
let getSessionRunBadge;
let shouldApplyRemoteCommandEnvelope;
let emptyRunState;
let estimateWorkflowCalls;

test.before(async () => {
  const reducerMod = await import(pathToFileURL(path.join(ROOT, 'src/app/run-reducer.js')).href);
  const helpersMod = await import(pathToFileURL(path.join(ROOT, 'src/app/flow-helpers.js')).href);
  reduceSessionRunEvent = reducerMod.reduceSessionRunEvent;
  resolveEventSessionId = reducerMod.resolveEventSessionId;
  markSessionRunRead = reducerMod.markSessionRunRead;
  getSessionRunBadge = reducerMod.getSessionRunBadge;
  shouldApplyRemoteCommandEnvelope = reducerMod.shouldApplyRemoteCommandEnvelope;
  emptyRunState = helpersMod.emptyRunState;
  estimateWorkflowCalls = helpersMod.estimateWorkflowCalls;
});

test('U201：reduceSessionRunEvent 严格按会话隔离并发运行态、不认领无归属事件并标记后台跑完未读', () => {
  const runToSession = new Map([
    ['run_A', 'chat_A'],
    ['run_B', 'chat_B'],
  ]);
  const superseded = new Set(['run_old']);
  let map = {};

  // 1. 未知归属事件不得被任意认领
  const ignoredUnknown = reduceSessionRunEvent(
    map,
    { type: 'node:running', runId: 'run_stranger', nodeId: 'n1' },
    { runToSessionMap: runToSession, activeSessionId: 'chat_A', supersededRunIds: superseded },
  );
  assert.equal(ignoredUnknown, map, '无法确定 sessionId 的事件不得污染状态表');

  // 2. 已作废 runId 的事件被忽略
  const ignoredOld = reduceSessionRunEvent(
    map,
    { type: 'run:started', runId: 'run_old', sessionId: 'chat_A', nodeIds: ['n1'] },
    { runToSessionMap: runToSession, activeSessionId: 'chat_A', supersededRunIds: superseded },
  );
  assert.equal(ignoredOld, map);

  // 3. chat_A 和 chat_B 交错推进，互不串流
  map = reduceSessionRunEvent(
    map,
    { type: 'run:started', runId: 'run_A', sessionId: 'chat_A', nodeIds: ['n1', 'n2'] },
    { runToSessionMap: runToSession, activeSessionId: 'chat_B', supersededRunIds: superseded },
  );
  map = reduceSessionRunEvent(
    map,
    { type: 'run:started', runId: 'run_B', sessionId: 'chat_B', nodeIds: ['m1'] },
    { runToSessionMap: runToSession, activeSessionId: 'chat_B', supersededRunIds: superseded },
  );
  map = reduceSessionRunEvent(
    map,
    { type: 'node:waiting_review', runId: 'run_A', nodeId: 'n2', nodeTitle: '脚本审核', output: { ok: true } },
    { runToSessionMap: runToSession, activeSessionId: 'chat_B', supersededRunIds: superseded },
  );

  assert.equal(map.chat_A.status, 'waiting_review');
  assert.equal(map.chat_A.reviewPending?.nodeId, 'n2');
  assert.equal(map.chat_B.status, 'running');
  assert.equal(map.chat_B.reviewPending, null);

  // 4. 后台 chat_A 跑完（当前前台是 chat_B），应标记 unreadCompleted = true
  map = reduceSessionRunEvent(
    map,
    { type: 'run:completed', runId: 'run_A' },
    { runToSessionMap: runToSession, activeSessionId: 'chat_B', supersededRunIds: superseded },
  );
  assert.equal(map.chat_A.status, 'completed');
  assert.equal(map.chat_A.unreadCompleted, true, '后台会话跑完应置未读标记');
  assert.equal(map.chat_B.status, 'running', '前台会话状态不受后台结束影响');

  // 5. 切回 chat_A 时清除未读标记
  map = markSessionRunRead(map, 'chat_A');
  assert.equal(map.chat_A.unreadCompleted, false);

  // 6. resolveEventSessionId 优先级校验：ev.sessionId > runToSessionMap > stateMap
  assert.equal(resolveEventSessionId({ sessionId: 'chat_X', runId: 'run_A' }, runToSession, map), 'chat_X');
  assert.equal(resolveEventSessionId({ runId: 'run_B' }, runToSession, map), 'chat_B');
  assert.equal(resolveEventSessionId({ runId: 'run_A' }, null, map), 'chat_A');
  assert.equal(resolveEventSessionId({ runId: 'run_missing' }, null, map), '');
});

test('U201：getSessionRunBadge 区分运行中 / 待审核 / 后台跑完未读三类纯 Token 角标', () => {
  const waitBadge = getSessionRunBadge({ ...emptyRunState(), status: 'waiting_review', reviewPending: { nodeId: 'n2' } }, false, false);
  assert.deepEqual(waitBadge, { kind: 'waiting_review', label: '待审核', badgeCls: 'warn' });

  const runBadge = getSessionRunBadge({ ...emptyRunState(), status: 'running' }, false, false);
  assert.deepEqual(runBadge, { kind: 'running', label: '运行中', badgeCls: 'acc' });

  const agentRunBadge = getSessionRunBadge(emptyRunState(), true, false);
  assert.deepEqual(agentRunBadge, { kind: 'running', label: '运行中', badgeCls: 'acc' });

  const unreadDoneBadge = getSessionRunBadge({ ...emptyRunState(), status: 'completed', unreadCompleted: true }, false, false);
  assert.deepEqual(unreadDoneBadge, { kind: 'unread_completed', label: '已完成', badgeCls: 'ok' });

  // 前台或已读不显示未读完成角标
  assert.equal(getSessionRunBadge({ ...emptyRunState(), status: 'completed', unreadCompleted: true }, false, true), null);
  assert.equal(getSessionRunBadge({ ...emptyRunState(), status: 'completed', unreadCompleted: false }, false, false), null);
});

test('SH07：shouldApplyRemoteCommandEnvelope 拦截非前台会话的 command-bus 广播', () => {
  assert.equal(shouldApplyRemoteCommandEnvelope({ commandId: 'workflow.patchNodes', sessionId: 'chat_B' }, 'chat_A'), false);
  assert.equal(shouldApplyRemoteCommandEnvelope({ commandId: 'infinite.createNode', args: { chatSessionId: 'chat_B' } }, 'chat_A'), false);
  assert.equal(shouldApplyRemoteCommandEnvelope({ commandId: 'workflow.patchNodes', sessionId: 'chat_A' }, 'chat_A'), true);
  assert.equal(shouldApplyRemoteCommandEnvelope({ commandId: 'theme.toggle' }, 'chat_A'), true);
});

test('U305：estimateWorkflowCalls 准确估算调用量、绝不显示金额，并在含视频或图片 > 10 时触发确认', () => {
  // 场景 1：纯文本 + 6 张图片（不触发确认）
  const normalSop = {
    nodes: [
      { id: 'n1', title: '01 剧本', kind: 'llm', slot: 'llm' },
      { id: 'n2', title: '02 分镜', kind: 'llm', slot: 'llm' },
      { id: 'n3', title: '03 逐镜画面', kind: 'image', slot: 'image' },
      { id: 'n4', title: '04 配音', kind: 'tts', slot: 'tts' },
    ],
  };
  const normalEst = estimateWorkflowCalls(normalSop, { shotCount: '6' });
  assert.equal(normalEst.llmCalls, 2);
  assert.equal(normalEst.imageCalls, 6);
  assert.equal(normalEst.videoCalls, 0);
  assert.ok(normalEst.ttsChars > 0);
  assert.equal(normalEst.needsConfirm, false);
  assert.doesNotMatch(normalEst.summaryText, /[¥$￥元块美金USD]/, '调用预估严禁显示金额');

  // 场景 2：图片数 > 10（触发启动前确认）
  const manyImagesEst = estimateWorkflowCalls(normalSop, { shotCount: '12' });
  assert.equal(manyImagesEst.imageCalls, 12);
  assert.equal(manyImagesEst.needsConfirm, true);
  assert.match(manyImagesEst.confirmMessage, /超过 10 张/);

  // 场景 3：包含视频生成节点（触发启动前确认）
  const videoSop = {
    nodes: [
      { id: 'n1', title: '01 剧本', kind: 'llm', slot: 'llm' },
      { id: 'n2', title: '02 逐镜视频', kind: 'video', slot: 'video' },
    ],
  };
  const videoEst = estimateWorkflowCalls(videoSop, { shotCount: '4' });
  assert.equal(videoEst.videoCalls, 4);
  assert.equal(videoEst.needsConfirm, true);
  assert.match(videoEst.confirmMessage, /视频/);
  assert.doesNotMatch(videoEst.confirmMessage, /[¥$￥元块美金USD]/, '确认文案严禁显示金额');
});

test('SH05/SH06/SH07/SH09/SH11/SH28/SH30/SH34/CV13/CV38 关键隔离与修复源码门禁验证', () => {
  const wfRun = readSrc('src/hooks/useWorkflowRun.js');
  // SH05: 归档通过目标会话写入而非只写 activeSession，且不因 run:event 强切 expert
  assert.match(wfRun, /appendMessagesToTargetSessionRef\?\.current\?\.\(targetSessionId/);
  assert.doesNotMatch(wfRun, /if \(ev\.type === 'run:started' \|\| ev\.type === 'node:waiting_review'\)\s*\{\s*setActiveCanvasTarget\('expert'\)/);
  // SH11: 开新运行前先 cancelRun 旧运行
  assert.match(wfRun, /await window\.zaowuAPI\.cancelRun\?\.\(\{ runId: curRun\.runId \}\)/);
  // CV13: singleNodeOnly 透传
  assert.match(wfRun, /singleNodeOnly/);
  // CV38: resumeRun 传 expectedNodeId 且对 ok:false 弹 toast
  assert.match(wfRun, /expectedNodeId/);
  assert.match(wfRun, /res && res\.ok === false/);

  // SH09: 切会话仅按 sessionId 严格匹配，移除按 sopId 借用别会话兜底
  const sessionsHook = readSrc('src/hooks/useSessions.js');
  assert.match(sessionsHook, /safeRuns\.find\(\(r\) => r\.sessionId === sessionId\)/);
  assert.doesNotMatch(sessionsHook, /r\.sopId === embeddedSop\.meta\.id/);

  // SH06 / AG04: Agent 返回后校验前台会话且 autoStart 显式传 sessionId
  const agentTurn = readSrc('src/hooks/useAgentTurn.js');
  assert.match(agentTurn, /const isStillForeground = targetChatId === activeSessionRef\.current\?\.id/);
  assert.match(agentTurn, /sessionId:\s*targetChatId/);

  // SH07 & SH28 & SH30 in App / Sidebar / ProjectDrawerModal
  const appJsx = readSrc('src/App.jsx');
  assert.match(appJsx, /shouldApplyRemoteCommandEnvelope/);
  assert.match(appJsx, /openSopMarket/);
  const sidebarJsx = readSrc('src/components/Sidebar.jsx');
  assert.doesNotMatch(sidebarJsx, /onOpenMarket\?\.\('comm'\)/);
  assert.match(sidebarJsx, /onOpenMarket\?\.\('market'\)/);
  assert.match(sidebarJsx, /getSessionRunBadge/);
  const drawerJsx = readSrc('src/components/ProjectDrawerModal.jsx');
  assert.match(drawerJsx, /r\.projectId === targetProjectId/);

  // SH34: DirectorPanel 使用 Promise.all 多图粘贴并带下标 ID
  const directorJsx = readSrc('src/components/DirectorPanel.jsx');
  assert.match(directorJsx, /Promise\.all\(imageFiles\.map/);
  assert.match(directorJsx, /clip_\$\{baseTs\}_\$\{idx\}/);
});
