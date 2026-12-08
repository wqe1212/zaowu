const fs = require('fs');
const path = require('path');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function safeRunId(runId) {
  const cleaned = String(runId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleaned) throw new Error('非法的 runId');
  return cleaned;
}

function writeJsonAtomic(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(tmpPath, filePath);
  } catch {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
    try { fs.unlinkSync(tmpPath); } catch {}
  }
}

function createRunHistoryStore({ runsDir } = {}) {
  const memMap = new Map();

  function getRunFilePath(runId) {
    if (!runsDir) return '';
    return path.join(runsDir, `${safeRunId(runId)}.json`);
  }

  function persistSnapshot(snapshot) {
    if (!snapshot || !snapshot.runId) return;
    memMap.set(snapshot.runId, snapshot);
    if (runsDir) {
      try {
        writeJsonAtomic(getRunFilePath(snapshot.runId), snapshot);
      } catch {
        // 避免日志落盘偶发报错中断主流程
      }
    }
  }

  function loadSnapshot(runId) {
    const cleanId = safeRunId(runId);
    if (memMap.has(cleanId)) return memMap.get(cleanId);
    if (runsDir) {
      const f = getRunFilePath(cleanId);
      if (fs.existsSync(f)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(f, 'utf8'));
          if (parsed && typeof parsed === 'object') {
            memMap.set(cleanId, parsed);
            return parsed;
          }
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  function initRun({
    runId,
    projectId = '',
    sessionId = '',
    sop = {},
    inputs = {},
    projectOutDir = '',
    modeUsed = 'live',
    totalSteps = 0,
    targetNodeIds = null,
    initialContext = null,
  }) {
    const now = new Date().toISOString();
    const targetSet = Array.isArray(targetNodeIds) ? new Set(targetNodeIds) : null;
    const initCtx = initialContext && typeof initialContext === 'object' ? initialContext : {};
    const nodeStates = {};
    const nodeOutputs = {};
    let mp4Path = '';
    for (const node of Array.isArray(sop?.nodes) ? sop.nodes : []) {
      const isSkippedWithOutput = Boolean(
        targetSet
        && !targetSet.has(node.id)
        && Object.prototype.hasOwnProperty.call(initCtx, node.id)
      );
      nodeStates[node.id] = {
        nodeId: node.id,
        title: node.title || node.id,
        kind: node.kind || 'llm',
        status: isSkippedWithOutput ? 'done' : 'pending',
        ...(isSkippedWithOutput ? { endedAt: now } : {}),
      };
      if (isSkippedWithOutput) {
        nodeOutputs[node.id] = initCtx[node.id];
        const foundMp4 = extractMp4FromOutput(initCtx[node.id]);
        if (foundMp4) mp4Path = foundMp4;
      }
    }
    const completedSteps = Object.values(nodeStates).filter((s) => s.status === 'done').length;

    const snapshot = {
      runId: safeRunId(runId),
      projectId: String(projectId || ''),
      sessionId: String(sessionId || ''),
      sopId: String(sop?.meta?.id || ''),
      sopName: String(sop?.meta?.name || ''),
      status: 'running',
      modeUsed,
      projectOutDir: String(projectOutDir || ''),
      inputs: inputs && typeof inputs === 'object' ? JSON.parse(JSON.stringify(inputs)) : {},
      totalSteps: Math.max(Number(totalSteps) || 0, Object.keys(nodeStates).length),
      completedSteps,
      currentNodeId: '',
      currentNodeTitle: '',
      waitingReviewNodeId: '',
      waitingReviewTargets: [],
      nodeStates,
      nodeOutputs,
      rejectHistory: [],
      mp4Path,
      error: '',
      startedAt: now,
      updatedAt: now,
      endedAt: '',
    };
    persistSnapshot(snapshot);
    return snapshot;
  }

  function extractMp4FromOutput(output) {
    if (!output || typeof output !== 'object') return '';
    if (typeof output.mp4Path === 'string' && output.mp4Path) return output.mp4Path;
    if (typeof output.videoPath === 'string' && output.videoPath) return output.videoPath;
    if (output.filePath && /\.mp4$/i.test(String(output.filePath))) return String(output.filePath);
    return '';
  }

  function applyRunEvent(runId, ev = {}) {
    let snap = loadSnapshot(runId);
    if (!snap) {
      snap = initRun({ runId, projectOutDir: ev.projectOutDir || '', totalSteps: ev.totalSteps || 0 });
    }
    const now = new Date().toISOString();
    snap.updatedAt = now;

    if (ev.type === 'run:started') {
      snap.status = 'running';
      if (ev.projectOutDir) snap.projectOutDir = ev.projectOutDir;
      if (ev.modeUsed) snap.modeUsed = ev.modeUsed;
      if (ev.totalSteps) snap.totalSteps = Math.max(ev.totalSteps, Object.keys(snap.nodeStates || {}).length);
    } else if (ev.type === 'node:running') {
      snap.status = 'running';
      snap.waitingReviewNodeId = '';
      snap.waitingReviewTargets = [];
      snap.currentNodeId = ev.nodeId || '';
      snap.currentNodeTitle = ev.nodeTitle || '';
      snap.nodeStates[ev.nodeId] = {
        ...(snap.nodeStates[ev.nodeId] || { nodeId: ev.nodeId }),
        title: ev.nodeTitle || snap.nodeStates[ev.nodeId]?.title || ev.nodeId,
        status: 'running',
        startedAt: now,
        error: '',
      };
    } else if (ev.type === 'node:waiting_review') {
      snap.status = 'waiting_review';
      snap.waitingReviewNodeId = ev.nodeId || '';
      snap.waitingReviewTargets = Array.isArray(ev.rejectTargets) ? ev.rejectTargets : [];
      snap.currentNodeId = ev.nodeId || '';
      snap.currentNodeTitle = ev.nodeTitle || '';
      snap.nodeStates[ev.nodeId] = {
        ...(snap.nodeStates[ev.nodeId] || { nodeId: ev.nodeId }),
        title: ev.nodeTitle || snap.nodeStates[ev.nodeId]?.title || ev.nodeId,
        status: 'waiting_review',
        rejectTargets: snap.waitingReviewTargets,
      };
      if (ev.output !== undefined) {
        snap.nodeOutputs[ev.nodeId] = ev.output;
      }
    } else if (ev.type === 'node:rejected_loop') {
      snap.status = 'running';
      snap.waitingReviewNodeId = '';
      snap.error = '';
      const resetIds = Array.isArray(ev.resetNodeIds) ? ev.resetNodeIds : [];
      const resetSet = new Set(resetIds);
      resetIds.forEach((nid) => {
        if (snap.nodeStates[nid]) {
          snap.nodeStates[nid] = { ...snap.nodeStates[nid], status: 'pending', error: '' };
        }
        delete snap.nodeOutputs[nid];
      });
      // 保留复用的并行分支 / 锁定节点不得被清回 pending，产出继续有效。
      const reusedIds = Array.isArray(ev.reusedNodeIds) ? ev.reusedNodeIds : [];
      reusedIds.forEach((nid) => {
        if (!nid || resetSet.has(nid)) return;
        if (snap.nodeOutputs[nid] === undefined) return;
        snap.nodeStates[nid] = {
          ...(snap.nodeStates[nid] || { nodeId: nid }),
          status: 'done',
          error: '',
        };
      });
      snap.rejectHistory.push({
        fromNodeId: ev.fromNodeId || '',
        targetNodeId: ev.targetNodeId || '',
        note: ev.note || '',
        attempt: Number(ev.attempt) || 1,
        resetNodeIds: resetIds.slice(),
        reusedNodeIds: reusedIds.filter((nid) => nid && !resetSet.has(nid)),
        at: now,
      });
    } else if (ev.type === 'node:done') {
      if (snap.waitingReviewNodeId === ev.nodeId) {
        snap.waitingReviewNodeId = '';
        snap.waitingReviewTargets = [];
      }
      snap.nodeStates[ev.nodeId] = {
        ...(snap.nodeStates[ev.nodeId] || { nodeId: ev.nodeId }),
        title: ev.nodeTitle || snap.nodeStates[ev.nodeId]?.title || ev.nodeId,
        status: 'done',
        endedAt: now,
      };
      if (ev.output !== undefined) {
        snap.nodeOutputs[ev.nodeId] = ev.output;
        const foundMp4 = extractMp4FromOutput(ev.output);
        if (foundMp4) snap.mp4Path = foundMp4;
      }
      snap.completedSteps = Object.values(snap.nodeStates).filter((s) => s.status === 'done').length;
    } else if (ev.type === 'node:error') {
      snap.nodeStates[ev.nodeId] = {
        ...(snap.nodeStates[ev.nodeId] || { nodeId: ev.nodeId }),
        status: 'error',
        error: ev.error || '节点执行失败',
        endedAt: now,
      };
    } else if (ev.type === 'run:completed') {
      snap.status = 'completed';
      snap.waitingReviewNodeId = '';
      snap.currentNodeId = '';
      snap.endedAt = now;
      if (ev.projectOutDir) snap.projectOutDir = ev.projectOutDir;
      if (ev.context && typeof ev.context === 'object') {
        for (const [k, v] of Object.entries(ev.context)) {
          if (k === 'inputs' || k.startsWith('__')) continue;
          snap.nodeOutputs[k] = v;
          const foundMp4 = extractMp4FromOutput(v);
          if (foundMp4) snap.mp4Path = foundMp4;
        }
      }
      snap.completedSteps = Object.values(snap.nodeStates).filter((s) => s.status === 'done').length;
    } else if (ev.type === 'run:failed') {
      snap.status = 'failed';
      snap.waitingReviewNodeId = '';
      snap.error = ev.error || '工作流运行失败';
      snap.endedAt = now;
    } else if (ev.type === 'run:cancelled') {
      snap.status = 'cancelled';
      snap.waitingReviewNodeId = '';
      snap.endedAt = now;
    }

    persistSnapshot(snap);
    return snap;
  }

  function getRunStatus(runId) {
    const snap = loadSnapshot(runId);
    if (!snap) return null;
    const total = Math.max(snap.totalSteps || 0, Object.keys(snap.nodeStates || {}).length);
    const done = Object.values(snap.nodeStates || {}).filter((s) => s.status === 'done').length;
    return {
      runId: snap.runId,
      projectId: snap.projectId,
      sessionId: snap.sessionId,
      sopId: snap.sopId,
      sopName: snap.sopName,
      status: snap.status,
      modeUsed: snap.modeUsed,
      projectOutDir: snap.projectOutDir,
      totalSteps: total,
      completedSteps: done,
      progressPercent: total > 0 ? Math.round((done / total) * 100) : 0,
      currentNodeId: snap.currentNodeId,
      currentNodeTitle: snap.currentNodeTitle,
      waitingReviewNodeId: snap.waitingReviewNodeId,
      waitingReviewTargets: snap.waitingReviewTargets,
      nodeStates: snap.nodeStates,
      rejectHistory: snap.rejectHistory,
      mp4Path: snap.mp4Path,
      error: snap.error,
      interruptedReason: snap.interruptedReason || '',
      startedAt: snap.startedAt,
      updatedAt: snap.updatedAt,
      endedAt: snap.endedAt,
    };
  }

  function getRunOutputs(runId, { nodeId = '' } = {}) {
    const snap = loadSnapshot(runId);
    if (!snap) return null;
    if (nodeId) {
      const hasNode = Object.prototype.hasOwnProperty.call(snap.nodeOutputs || {}, nodeId);
      return {
        runId: snap.runId,
        status: snap.status,
        interruptedReason: snap.interruptedReason || '',
        projectOutDir: snap.projectOutDir,
        mp4Path: snap.mp4Path,
        nodeId,
        found: hasNode,
        output: hasNode ? snap.nodeOutputs[nodeId] : null,
        nodeState: snap.nodeStates?.[nodeId] || null,
      };
    }
    return {
      runId: snap.runId,
      status: snap.status,
      interruptedReason: snap.interruptedReason || '',
      sopId: snap.sopId,
      sopName: snap.sopName,
      sessionId: snap.sessionId || '',
      projectId: snap.projectId || '',
      inputs: snap.inputs || {},
      projectOutDir: snap.projectOutDir,
      mp4Path: snap.mp4Path,
      error: snap.error || '',
      nodeOutputs: snap.nodeOutputs || {},
      nodeStates: snap.nodeStates || {},
    };
  }

  function deleteRun(runId) {
    const cleanId = safeRunId(runId);
    memMap.delete(cleanId);
    if (runsDir) {
      const f = getRunFilePath(cleanId);
      if (fs.existsSync(f)) {
        fs.unlinkSync(f);
      }
    }
    return { ok: true, runId: cleanId };
  }

  function cleanupStaleRuns() {
    const staleStatuses = new Set(['running', 'waiting_review']);
    const now = new Date().toISOString();
    const touchedIds = new Set();
    let cleanedCount = 0;

    const markStaleSnapshot = (snap, diskFilePath = '') => {
      if (!snap || typeof snap !== 'object') return false;
      if (!staleStatuses.has(snap.status)) return false;
      snap.status = 'cancelled';
      snap.interruptedReason = '应用重启自动清理残留运行态';
      snap.waitingReviewNodeId = '';
      snap.waitingReviewTargets = [];
      snap.currentNodeId = '';
      snap.currentNodeTitle = '';
      snap.updatedAt = now;
      if (!snap.endedAt) snap.endedAt = now;
      if (snap.nodeStates && typeof snap.nodeStates === 'object') {
        for (const nodeState of Object.values(snap.nodeStates)) {
          if (nodeState && staleStatuses.has(nodeState.status)) {
            nodeState.status = 'cancelled';
            if (!nodeState.endedAt) nodeState.endedAt = now;
          }
        }
      }
      if (snap.runId) {
        memMap.set(snap.runId, snap);
      }
      const targetPath = diskFilePath || (snap.runId && runsDir ? getRunFilePath(snap.runId) : '');
      if (targetPath) {
        writeJsonAtomic(targetPath, snap);
      }
      return true;
    };

    if (runsDir && fs.existsSync(runsDir)) {
      let files = [];
      try { files = fs.readdirSync(runsDir); } catch { files = []; }
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        const fullPath = path.join(runsDir, file);
        let parsed = null;
        try {
          parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        } catch {
          continue;
        }
        const id = parsed?.runId || file.replace(/\.json$/i, '');
        if (id) touchedIds.add(id);
        if (markStaleSnapshot(parsed, fullPath)) {
          cleanedCount += 1;
        }
      }
    }

    for (const [id, snap] of memMap.entries()) {
      if (touchedIds.has(id)) continue;
      if (markStaleSnapshot(snap)) {
        cleanedCount += 1;
      }
    }

    return cleanedCount;
  }

  function listRuns(limit = 50) {
    const byId = new Map();
    for (const [k, v] of memMap.entries()) {
      byId.set(k, v);
    }
    if (runsDir && fs.existsSync(runsDir)) {
      for (const file of fs.readdirSync(runsDir)) {
        if (!file.endsWith('.json')) continue;
        const id = file.replace(/\.json$/i, '');
        if (!byId.has(id)) {
          const loaded = loadSnapshot(id);
          if (loaded) byId.set(id, loaded);
        }
      }
    }
    return Array.from(byId.values())
      .sort((a, b) => String(b.updatedAt || b.startedAt || '').localeCompare(String(a.updatedAt || a.startedAt || '')))
      .slice(0, Math.max(1, Number(limit) || 50))
      .map((s) => ({
        runId: s.runId,
        projectId: s.projectId,
        sessionId: s.sessionId,
        sopId: s.sopId,
        sopName: s.sopName,
        status: s.status,
        completedSteps: s.completedSteps,
        totalSteps: s.totalSteps,
        projectOutDir: s.projectOutDir,
        mp4Path: s.mp4Path,
        error: s.error || '',
        interruptedReason: s.interruptedReason || '',
        startedAt: s.startedAt,
        updatedAt: s.updatedAt,
        endedAt: s.endedAt,
      }));
  }

  return {
    initRun,
    applyRunEvent,
    getRunStatus,
    getRunOutputs,
    listRuns,
    deleteRun,
    loadSnapshot,
    cleanupStaleRuns,
  };
}

function cleanupStaleRuns(runsDir) {
  return createRunHistoryStore({ runsDir }).cleanupStaleRuns();
}

module.exports = {
  createRunHistoryStore,
  cleanupStaleRuns,
};
