'use strict';
/**
 * 造物团队协同客户端连接器（M4.4 · 安全加固版）：
 * - HTTP 请求凭证统一放 Header（X-ZaoWu-Room-Code / X-ZaoWu-Member-Id / X-ZaoWu-Session-Token）；
 * - WebSocket 连接严禁在 URL Query 中携带 roomCode 或凭证，改用首帧认证消息完成握手；
 * - 实时 WebSocket 接收团队待办卡、角色变更、其他同事进度。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { redactForCollab } = require('../../shared/collab-sync-engine.cjs');

function createCollabClient({ onEvent }) {
  let ws = null;
  let connInfo = null;
  let latestSnapshot = null;
  const taskWaiters = new Map(); // taskId -> { resolve, reject }

  function headers() {
    const h = { 'Content-Type': 'application/json' };
    if (connInfo?.roomCode) h['X-ZaoWu-Room-Code'] = connInfo.roomCode;
    if (connInfo?.memberId) h['X-ZaoWu-Member-Id'] = connInfo.memberId;
    if (connInfo?.sessionToken) h['X-ZaoWu-Session-Token'] = connInfo.sessionToken;
    return h;
  }

  async function apiJson(apiPath, method = 'GET', body = null) {
    if (!connInfo?.baseUrl) throw new Error('尚未连接到团队房间或协同服务器。');
    const url = `${connInfo.baseUrl.replace(/\/+$/, '')}${apiPath}`;
    const secrets = [connInfo?.roomCode, connInfo?.sessionToken].filter(Boolean);
    const res = await fetch(url, {
      method,
      headers: headers(),
      body: body ? JSON.stringify(redactForCollab(body, 0, secrets)) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const json = await res.json();
    if (!res.ok || json.error) {
      throw new Error(redactForCollab(json.error || `协同请求失败（HTTP ${res.status}）`, 0, secrets));
    }
    if (json.snapshot) latestSnapshot = json.snapshot;
    return json;
  }

  function connectWebSocket() {
    if (!connInfo) return;
    if (ws) {
      try { ws.close(); } catch {}
      ws = null;
    }
    const wsBase = connInfo.baseUrl.replace(/\/+$/, '').replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    // 禁止把 roomCode 或 token 放进 URL Query，统一在 WS open 后通过首帧认证消息发送
    const socket = new globalThis.WebSocket(`${wsBase}/ws`);
    ws = socket;

    socket.addEventListener('open', () => {
      if (ws !== socket || !connInfo) return;
      try {
        socket.send(JSON.stringify({
          type: 'auth',
          roomCode: connInfo.roomCode || '',
          memberId: connInfo.memberId,
          name: connInfo.memberName,
          roleLabel: connInfo.memberRole,
        }));
      } catch {}
    });

    socket.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.snapshot) latestSnapshot = msg.snapshot;
        if (msg.event?.kind === 'task_completed' && msg.event.task?.taskId) {
          const waiter = taskWaiters.get(msg.event.task.taskId);
          if (waiter) {
            taskWaiters.delete(msg.event.task.taskId);
            if (msg.event.task.status === 'rejected') {
              waiter.reject(new Error(`岗位同事「${msg.event.task.assigneeName}」退回了此流程节点：${msg.event.task.comment || '需重做'}`));
            } else {
              waiter.resolve(msg.event.task);
            }
          }
        }
        onEvent?.({ type: 'collab:sync', snapshot: latestSnapshot, event: msg.event, connected: true, connInfo });
      } catch {}
    });

    socket.addEventListener('close', () => {
      if (ws === socket) {
        ws = null;
        onEvent?.({ type: 'collab:disconnected', connInfo });
      }
    });
  }

  async function connect({ baseUrl, roomCode = '', memberName = '同事', memberRole = '总编导 / 流程负责人', rbacRole = '', adminToken = '' }) {
    const cleanUrl = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!cleanUrl) throw new Error('请先输入局域网主机或团队服务器地址。');
    const cleanCode = String(roomCode || '').trim();
    if (!cleanCode) throw new Error('请填写协作房间口令后再加入。');

    const memberId = `m_${crypto.randomBytes(4).toString('hex')}`;
    connInfo = { baseUrl: cleanUrl, roomCode: cleanCode, memberId, memberName, memberRole, sessionToken: '' };

    const joined = await apiJson('/api/collab/join', 'POST', {
      memberId,
      name: memberName,
      roleLabel: memberRole,
      ...(rbacRole ? { rbacRole } : {}),
      ...(adminToken ? { adminToken } : {}),
    });
    if (joined.sessionToken) connInfo.sessionToken = joined.sessionToken;
    if (joined.member?.rbacRole) connInfo.rbacRole = joined.member.rbacRole;
    connectWebSocket();
    onEvent?.({ type: 'collab:sync', snapshot: joined.snapshot, connected: true, connInfo });
    return { connected: true, connInfo, member: joined.member, snapshot: joined.snapshot };
  }

  function disconnect() {
    if (ws) {
      try { ws.close(); } catch {}
      ws = null;
    }
    for (const [, waiter] of taskWaiters) {
      waiter.reject(new Error('已主动断开团队协同连接。'));
    }
    taskWaiters.clear();
    connInfo = null;
    latestSnapshot = null;
    onEvent?.({ type: 'collab:disconnected', connInfo: null });
    return { connected: false };
  }

  async function saveRole(role) {
    return apiJson('/api/collab/roles', 'POST', role);
  }

  async function publishSop(sop) {
    return apiJson('/api/collab/sops', 'POST', {
      sop,
      publishedBy: connInfo?.memberName || '流程总监',
    });
  }

  async function syncRunProgress(payload) {
    if (!connInfo) return null;
    return apiJson('/api/collab/runs/sync', 'POST', {
      initiatorName: connInfo.memberName,
      ...payload,
    });
  }

  async function dispatchTaskAndAwait({ runId, sopName, nodeId, nodeTitle, requiredRole, payload }) {
    const created = await apiJson('/api/collab/tasks', 'POST', {
      runId,
      sopName,
      nodeId,
      nodeTitle,
      requiredRole,
      initiatorName: connInfo?.memberName || '发起人',
      payload,
    });
    const task = created.task;
    return new Promise((resolve, reject) => {
      taskWaiters.set(task.taskId, { resolve, reject });
    });
  }

  async function submitTask(taskId, { editedOutput, rejected = false, comment = '' } = {}) {
    return apiJson(`/api/collab/tasks/${encodeURIComponent(taskId)}/submit`, 'POST', {
      assigneeName: connInfo?.memberName || '处理同事',
      editedOutput,
      rejected,
      comment,
    });
  }

  async function uploadAssetFile(filePath, mime = 'application/octet-stream') {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const base64 = fs.readFileSync(filePath).toString('base64');
    return apiJson('/api/collab/assets', 'POST', {
      originalName: path.basename(filePath),
      mime,
      base64,
    });
  }

  function getStatus() {
    return {
      connected: Boolean(connInfo && ws && ws.readyState === 1),
      hasConfig: Boolean(connInfo),
      connInfo,
      snapshot: latestSnapshot,
    };
  }

  return {
    connect,
    disconnect,
    saveRole,
    publishSop,
    syncRunProgress,
    dispatchTaskAndAwait,
    submitTask,
    uploadAssetFile,
    getStatus,
    async fetchSnapshot() {
      const res = await apiJson('/api/collab/state', 'GET');
      return res.snapshot;
    },
  };
}

module.exports = {
  createCollabClient,
};
