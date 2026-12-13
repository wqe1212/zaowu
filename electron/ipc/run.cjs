'use strict';
/**
 * 主进程 IPC 通道域：run（单次工作流运行 U201/U202/CV13/CV38 与批量出片队列 U401）
 */
const batchRunner = require('../services/batch-runner.cjs');
const sopHistory = require('../services/sop-history.cjs');
const { redactForCollab, mergeCollabReviewedOutput } = require('../../shared/collab-sync-engine.cjs');

function registerRunIpc(ctx) {
  const {
    app,
    BrowserWindow,
    ipcMain,
    dialog,
    session,
    path,
    fs,
    topoSortNodes,
    sliceSubgraphFrom,
    workflowRunner,
    projectStore,
    activeRuns,
    batchManager,
    outputPaths,
    allowMediaRoot,
    allowMediaPathsFromObject,
    ALLOWED_ARTIFACT_SAVE_EXT,
    collabClient,
    runHistoryStore,
    agentOrchestrator,
    ensureProjectsBootstrapped,
    getMainWindow,
    getUserWorkflowsDir,
    getOutputBaseDir,
    getDefaultOutputBaseDir,
    getProjectsDir,
    isPathInsideDir,
    resolvePathWithExistingAncestor,
    resolveRealDir,
    getFeishuConfig,
    getFfmpegInfo,
    getRuntimeProvider,
    renderHtmlToPng,
    captureWebPage,
    captureAnimationFrames,
  } = ctx;

  function makeAppScreenshotCapturer() {
    return async (outPngPath) => {
      try {
        if (getMainWindow() && !getMainWindow().isDestroyed()) {
          const img = await getMainWindow().webContents.capturePage();
          fs.mkdirSync(path.dirname(outPngPath), { recursive: true });
          fs.writeFileSync(outPngPath, img.toPNG());
          return outPngPath;
        }
      } catch {}
      return '';
    };
  }

  function startManagedWorkflowRun({
    runId,
    sop,
    sopPath = '',
    inputs = {},
    startFromNodeId = '',
    initialContext = {},
    existingProjectOutDir = '',
    projectId = '',
    sessionId = '',
    singleNodeOnly = false,
    approvedShotAssets = null,
    redoShots = null,
    forceLocalNodeIds = [],
    skipNodeIds = [],
    skipFailedNode = false,
    skipVideoFallback = false,
    offlineRender = false,
    localTtsOnly = false,
    nodePromptOverrides = {},
    batchMeta = null,
    reviewPolicy = 'manual',
    onRowEvent = null,
  }) {
    if (!sop || !Array.isArray(sop.nodes)) {
      throw new Error('缺少有效的工作流结构，无法启动执行。');
    }
    const sortRes = topoSortNodes(sop.nodes, sop.edges);
    if (!sortRes.ok) throw new Error(sortRes.error);
    const targetNodes = singleNodeOnly && startFromNodeId
      ? sortRes.orderedNodes.filter((n) => n.id === startFromNodeId)
      : sliceSubgraphFrom(sortRes.orderedNodes, sop.edges, startFromNodeId || '');
    if (targetNodes.length === 0) throw new Error('没有可执行的工作流节点。');
    const targetNodeIds = targetNodes.map((n) => n.id);

    ensureProjectsBootstrapped();
    const resolvedProjectId = projectId
      || (sessionId ? projectStore.findProjectBySession(getProjectsDir(), sessionId)?.id : '')
      || projectStore.UNGROUPED_PROJECT_ID;
    const activeProj = (typeof projectStore?.getProject === "function" && typeof getProjectsDir === "function") ? projectStore.getProject(getProjectsDir(), resolvedProjectId) : null;
    const effectiveInputs = {
      ...(activeProj?.audioMode ? { audioMode: activeProj.audioMode } : {}),
      ...(Array.isArray(activeProj?.voiceCast) && activeProj.voiceCast.length > 0 ? { voiceCast: activeProj.voiceCast } : {}),
      ...(inputs && typeof inputs === 'object' ? inputs : {}),
    };
    const finalRunId = runId || `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

    // U202 产物目录统一命名：<outputBaseDir>/session-<safeSessionId>/<safeRunId>
    const outputBaseDir = getOutputBaseDir();
    const resolvedProjectOutDir = existingProjectOutDir && fs.existsSync(existingProjectOutDir)
      ? path.resolve(existingProjectOutDir)
      : outputPaths.resolveOutputDir({ baseDir: outputBaseDir, sessionId, runId: finalRunId });
    fs.mkdirSync(resolvedProjectOutDir, { recursive: true });
    if (allowMediaRoot) allowMediaRoot(resolvedProjectOutDir);
    if (allowMediaPathsFromObject) allowMediaPathsFromObject(effectiveInputs);
    const latestSopVersion = sopPath ? sopHistory.getLatestVersion(sopPath) : 0;
    const reviewLogPath = latestSopVersion ? sopHistory.getReviewLogPath(sopPath, latestSopVersion) : '';

    const trackedStates = {};
    const targetSet = new Set(targetNodeIds);
    if (startFromNodeId && initialContext && typeof initialContext === 'object') {
      for (const n of sop.nodes) {
        if (!targetSet.has(n.id) && Object.prototype.hasOwnProperty.call(initialContext, n.id)) {
          trackedStates[n.id] = 'done';
        }
      }
    }
    let sessionRef = null;
    // 协同审核工单的编号：审核一旦有了结论（通过、打回或重新发起），之前发出去的工单结果就必须作废
    let reviewSeq = 0;

    runHistoryStore.initRun({
      runId: finalRunId,
      projectId: resolvedProjectId,
      sessionId,
      sop,
      inputs: effectiveInputs,
      totalSteps: sop.nodes.length,
      targetNodeIds,
      initialContext: startFromNodeId ? initialContext : null,
    });
    projectStore.recordRun(getProjectsDir(), resolvedProjectId, {
      runId: finalRunId,
      sessionId,
      sopId: sop.meta?.id || '',
      sopName: sop.meta?.name || '',
      status: 'running',
      projectOutDir: resolvedProjectOutDir,
    });

    const mergedInitialContext = {
      ...(initialContext && typeof initialContext === 'object' ? initialContext : {}),
      ...(approvedShotAssets ? { __approvedShotAssets: approvedShotAssets } : {}),
      ...(redoShots ? { __redoShots: redoShots } : {}),
    };

    const runSession = workflowRunner.startWorkflowRun({
      runId: finalRunId,
      sessionId,
      projectId: resolvedProjectId,
      sop,
      inputs: effectiveInputs,
      startFromNodeId: startFromNodeId || '',
      singleNodeOnly: Boolean(singleNodeOnly),
      initialContext: mergedInitialContext,
      approvedShotAssets,
      redoShots,
      providerConfig: getRuntimeProvider(),
      ffmpegInfo: getFfmpegInfo(),
      outputBaseDir,
      existingProjectOutDir: resolvedProjectOutDir,
      renderHtmlToPng,
      captureWebPage,
      captureAnimationFrames,
      captureAppScreenshot: makeAppScreenshotCapturer(),
      feishuConfig: getFeishuConfig(),
      reviewLogPath,
      sopVersion: latestSopVersion || 1,
      forceLocalNodeIds: Array.isArray(forceLocalNodeIds) ? forceLocalNodeIds : [],
      skipNodeIds: Array.isArray(skipNodeIds) ? skipNodeIds : [],
      skipFailedNode: Boolean(skipFailedNode),
      skipVideoFallback: Boolean(skipVideoFallback),
      offlineRender: Boolean(offlineRender),
      localTtsOnly: Boolean(localTtsOnly),
      nodePromptOverrides: nodePromptOverrides && typeof nodePromptOverrides === 'object' ? nodePromptOverrides : {},
      sessionObj: session,
      BrowserWindow,
      onEvent: (rawEv) => {
        const ev = rawEv && typeof rawEv === 'object'
          ? {
              ...rawEv,
              runId: rawEv.runId || finalRunId,
              sessionId: rawEv.sessionId !== undefined && rawEv.sessionId !== '' ? rawEv.sessionId : sessionId,
              projectId: rawEv.projectId || resolvedProjectId,
              ...(batchMeta ? { batchId: batchMeta.batchId, rowIndex: batchMeta.rowIndex } : {}),
            }
          : rawEv;

        if (ev) {
          if (ev.type === 'node:done' || ev.type === 'node:rejected_loop') reviewSeq += 1;
          if (ev.projectOutDir && allowMediaRoot) allowMediaRoot(ev.projectOutDir);
          if (ev.output && allowMediaPathsFromObject) allowMediaPathsFromObject(ev.output);

          // 批量自动放行策略
          if (ev.type === 'node:waiting_review' && reviewPolicy === 'auto' && sessionRef) {
            setImmediate(() => {
              try { sessionRef.resumeReview(ev.output, ev.nodeId); } catch {}
            });
          }

          if (typeof onRowEvent === 'function') {
            try { onRowEvent(ev); } catch {}
          }

          const snap = runHistoryStore.applyRunEvent(finalRunId, ev);
          if (['run:started', 'node:waiting_review', 'node:done', 'run:completed', 'run:failed', 'run:cancelled'].includes(ev.type)) {
            try {
              projectStore.recordRun(getProjectsDir(), resolvedProjectId, {
                runId: finalRunId,
                sessionId,
                sopId: sop.meta?.id || '',
                sopName: sop.meta?.name || '',
                status: snap.status,
                projectOutDir: snap.projectOutDir || resolvedProjectOutDir,
                mp4Path: snap.mp4Path,
                error: snap.error,
                endedAt: snap.endedAt,
              });
              if (ev.type === 'node:done' && ev.output && typeof ev.output === 'object') {
                const candidateFile = ev.output.mp4Path || ev.output.videoPath || ev.output.pngPath || ev.output.audioPath;
                if (candidateFile) {
                  projectStore.addArtifact(getProjectsDir(), resolvedProjectId, {
                    runId: finalRunId,
                    nodeId: ev.nodeId || '',
                    sessionId,
                    title: `${ev.nodeTitle || ev.nodeId || '节点产出'}`,
                    type: ev.output.mp4Path || ev.output.videoPath ? 'video' : (ev.output.audioPath ? 'audio' : 'image'),
                    filePath: String(candidateFile),
                  });
                }
              }
              if ((ev.type === 'run:completed' || ev.type === 'run:failed' || ev.type === 'run:cancelled') && getMainWindow() && !getMainWindow().isDestroyed()) {
                getMainWindow().webContents.send('projects:updated', projectStore.listProjects(getProjectsDir()));
              }
            } catch {}
          }
        }
        if (getMainWindow() && !getMainWindow().isDestroyed()) {
          getMainWindow().webContents.send('run:event', ev);
        }
        // 企业/局域网在线协同自动进度广播与岗位认领工单流转
        if (collabClient.getStatus().connected && ev) {
          if (ev.type === 'node:running' || ev.type === 'node:waiting_review' || ev.type === 'node:done' || ev.type === 'node:error') {
            trackedStates[ev.nodeId] = ev.type === 'node:running' ? 'running'
              : ev.type === 'node:waiting_review' ? 'waiting_review'
                : ev.type === 'node:done' ? 'done' : 'error';
            collabClient.syncRunProgress(redactForCollab({
              runId: finalRunId,
              sopId: sop.meta?.id || '',
              sopName: sop.meta?.name || '创作工单',
              status: ev.type === 'node:waiting_review' ? 'waiting_review' : 'running',
              activeNodeId: ev.nodeId,
              activeNodeTitle: ev.nodeTitle || '',
              nodeStates: trackedStates,
            })).catch(() => {});
          }
          if (ev.type === 'node:waiting_review' && reviewPolicy !== 'auto') {
            const reviewToken = ++reviewSeq;
            const curNode = (sop.nodes || []).find((n) => n.id === ev.nodeId);
            const targetRole = curNode?.roleLabel || '编导审核';
            collabClient.dispatchTaskAndAwait(redactForCollab({
              runId: finalRunId,
              sopName: sop.meta?.name || '创作工单',
              nodeId: ev.nodeId,
              nodeTitle: ev.nodeTitle || curNode?.title || '审核卡点',
              requiredRole: targetRole,
              payload: ev.output || {},
            })).then((completedTask) => {
              if (sessionRef && reviewToken === reviewSeq) {
                const safeOutput = mergeCollabReviewedOutput(ev.output, completedTask?.editedOutput);
                sessionRef.resumeReview(safeOutput, ev.nodeId);
              }
            }).catch((err) => {
              if (sessionRef && reviewToken === reviewSeq && /退回/.test(err?.message || '')) {
                sessionRef.cancel();
              }
            });
          }
          if (ev.type === 'run:completed') {
            (async () => {
              let finalAssetId = '';
              try {
                const composeOut = Object.values(ev.context || {}).find((v) => v && v.mp4Path);
                if (composeOut?.mp4Path && fs.existsSync(composeOut.mp4Path) && fs.statSync(composeOut.mp4Path).size < 20 * 1024 * 1024) {
                  const up = await collabClient.uploadAssetFile(composeOut.mp4Path, 'video/mp4');
                  if (up?.asset?.assetId) finalAssetId = up.asset.assetId;
                }
              } catch {}
              await collabClient.syncRunProgress(redactForCollab({
                runId: finalRunId,
                sopId: sop.meta?.id || '',
                sopName: sop.meta?.name || '创作工单',
                status: 'completed',
                nodeStates: trackedStates,
                finalAssetId,
              }));
            })().catch(() => {});
          }
        }
      },
    });
    runSession.sessionId = sessionId;
    runSession.projectId = resolvedProjectId;
    sessionRef = runSession;
    activeRuns.set(finalRunId, runSession);
    runSession.promise.finally(() => activeRuns.delete(finalRunId));
    return { runId: finalRunId, sessionId, projectId: resolvedProjectId, projectOutDir: runSession.projectOutDir || resolvedProjectOutDir, runSession };
  }

  ipcMain.handle('run:start', (_event, payload = {}) => {
    const started = startManagedWorkflowRun(payload);
    return {
      runId: started.runId,
      sessionId: started.sessionId,
      projectId: started.projectId,
      projectOutDir: started.projectOutDir,
    };
  });

  ipcMain.handle('run:resume', (_event, { runId, editedOutput, expectedNodeId = '' } = {}) => {
    const runSession = activeRuns.get(runId);
    if (!runSession) return { ok: false, error: '当前运行会话已结束或不存在。' };
    const result = runSession.resumeReview(editedOutput, expectedNodeId);
    if (result && typeof result === 'object') {
      return result;
    }
    return result
      ? { ok: true }
      : { ok: false, error: expectedNodeId ? '当前审核节点不匹配或审核会话已关闭。' : '当前没有等待审核的节点。' };
  });

  ipcMain.handle('run:cancel', (_event, { runId } = {}) => {
    const runSession = activeRuns.get(runId);
    if (!runSession) return { ok: false };
    runSession.cancel();
    activeRuns.delete(runId);
    return { ok: true };
  });

  // U401 批量出片队列 IPC
  ipcMain.handle('batch:previewCsv', async (_event, { csvPath = '', csvText = '', sop = null } = {}) => {
    let targetCsvPath = String(csvPath || '').trim();
    if (!targetCsvPath && !csvText) {
      const picked = await dialog.showOpenDialog(getMainWindow(), {
        title: '选择批量出片 CSV 表格文件',
        filters: [
          { name: 'CSV / TSV 表格', extensions: ['csv', 'tsv'] },
          { name: '全部文件', extensions: ['*'] },
        ],
        properties: ['openFile'],
      });
      if (picked.canceled || !picked.filePaths.length) {
        return { canceled: true, ok: false, canStart: false, rows: [] };
      }
      targetCsvPath = picked.filePaths[0];
    }
    if (targetCsvPath && allowMediaRoot) allowMediaRoot(targetCsvPath);
    const preview = batchRunner.previewBatchCsv({ csvPath: targetCsvPath, csvText, sop: sop || {} });
    return { canceled: false, ...preview };
  });

  ipcMain.handle('batch:start', (_event, {
    batchId,
    sop,
    rows,
    csvPath = '',
    csvText = '',
    sessionId = '',
    projectId = '',
    reviewPolicy = 'manual',
    failedOnly = false,
    previousBatchId = '',
    previousRecords = [],
  } = {}) => {
    if (!sop || !Array.isArray(sop.nodes)) {
      throw new Error('缺少有效的工作流结构，无法启动批量队列。');
    }
    const outputBaseDir = getOutputBaseDir();
    const runner = batchManager.start({
      batchId,
      sop,
      rows,
      csvPath,
      csvText,
      outputBaseDir,
      sessionId,
      projectId,
      reviewPolicy,
      failedOnly: Boolean(failedOnly),
      previousBatchId,
      previousRecords,
      onEvent: (ev) => {
        if (getMainWindow() && !getMainWindow().isDestroyed()) {
          getMainWindow().webContents.send('batch:event', ev);
        }
      },
      runRowFn: ({ batchId: bId, rowIndex, runId, sop: rowSop, inputs, sessionId: sId, projectId: pId, outputDir, reviewPolicy: policy, onRowEvent }) => {
        const started = startManagedWorkflowRun({
          runId,
          sop: rowSop,
          inputs,
          existingProjectOutDir: outputDir,
          projectId: pId,
          sessionId: sId,
          batchMeta: { batchId: bId, rowIndex },
          reviewPolicy: policy,
          onRowEvent,
        });
        return started.runSession;
      },
    });
    if (allowMediaRoot) allowMediaRoot(runner.batchDir);
    return {
      ok: true,
      batchId: runner.batchId,
      batchDir: runner.batchDir,
      manifestPath: runner.manifestPath,
      snapshot: runner.getSnapshot(),
    };
  });

  ipcMain.handle('batch:cancel', (_event, { batchId = '' } = {}) => batchManager.cancel(batchId));

  ipcMain.handle('batch:status', (_event, { batchId = '' } = {}) => batchManager.getStatus(batchId));

  ipcMain.handle('run:getOutputs', (_event, { runId, nodeId } = {}) => {
    const out = runHistoryStore.getRunOutputs(runId, { nodeId: nodeId || '' });
    if (out && allowMediaPathsFromObject) allowMediaPathsFromObject(out);
    return out;
  });

  ipcMain.handle('run:list', (_event, { limit } = {}) => {
    const max = limit || 50;
    const history = runHistoryStore.listRuns(max);
    let projectRuns = [];
    try {
      const projects = projectStore.listProjects(getProjectsDir()) || [];
      projectRuns = projects.flatMap((p) => (p.runRecords || []).map((r) => ({ ...r, projectId: p.id })));
    } catch {}
    const seen = new Set((history || []).map((r) => r && r.runId));
    const merged = [
      ...(history || []),
      ...projectRuns.filter((r) => r && r.runId && !seen.has(r.runId)),
    ];
    merged.sort((a, b) => String(b.endedAt || b.updatedAt || b.startedAt || '')
      .localeCompare(String(a.endedAt || a.updatedAt || a.startedAt || '')));
    return merged.slice(0, max);
  });

  ipcMain.handle('run:delete', (_event, { runId } = {}) => {
    const res = runHistoryStore.deleteRun(runId);
    if (res?.ok) {
      try { projectStore.removeRunRecord(getProjectsDir(), runId); } catch {}
      if (getMainWindow() && !getMainWindow().isDestroyed()) {
        getMainWindow().webContents.send('projects:updated', projectStore.listProjects(getProjectsDir()));
      }
    }
    return res;
  });

  ipcMain.handle('run:pickDataFile', async () => {
    const res = await dialog.showOpenDialog(getMainWindow(), {
      title: '选择本地文档或数据文件（Word / PPT / Excel / PDF / MD / CSV / JSON）',
      filters: [
        { name: '文档与数据', extensions: ['docx', 'pptx', 'xlsx', 'pdf', 'md', 'csv', 'tsv', 'json', 'txt'] },
      ],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true, path: '' };
    if (allowMediaRoot) allowMediaRoot(res.filePaths[0]);
    return { canceled: false, path: res.filePaths[0] };
  });

  ipcMain.handle('run:pickFolder', async () => {
    const res = await dialog.showOpenDialog(getMainWindow(), {
      title: '选择实拍图、分镜图或视频素材文件夹',
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true, path: '' };
    if (allowMediaRoot) allowMediaRoot(res.filePaths[0]);
    return { canceled: false, path: res.filePaths[0] };
  });

  ipcMain.handle('run:exportMarkdown', async (_event, { title, markdown } = {}) => {
    const cleanName = String(title || 'zaowu-output')
      .replace(/[\\/:*?"<>|]+/g, '-')
      .slice(0, 48) || 'zaowu-output';
    const res = await dialog.showSaveDialog(getMainWindow(), {
      title: '导出本次分镜脚本与字幕包（Markdown）',
      defaultPath: `${cleanName}.md`,
      filters: [{ name: 'Markdown 文档', extensions: ['md'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    fs.writeFileSync(res.filePath, String(markdown || ''), 'utf8');
    return { canceled: false, ok: true, filePath: res.filePath };
  });

  ipcMain.handle('artifact:readFile', (_event, { filePath } = {}) => {
    const clean = String(filePath || '').trim();
    if (!clean) return { ok: false, error: '缺少文件路径' };
    const resolved = path.resolve(clean);
    if (!fs.existsSync(resolved)) {
      return { ok: false, error: '文件不存在或已被移除' };
    }
    let realTarget = '';
    let stat;
    try {
      realTarget = fs.realpathSync(resolved);
      stat = fs.statSync(realTarget);
    } catch {
      return { ok: false, error: '文件不存在或已被移除' };
    }
    if (!stat.isFile()) {
      return { ok: false, error: '文件不存在或已被移除' };
    }
    const storagePrefs = outputPaths.loadStoragePrefs(app.getPath('userData'));
    const allowedRoots = [
      resolveRealDir(getOutputBaseDir()),
      resolveRealDir(getDefaultOutputBaseDir()),
      resolveRealDir(getUserWorkflowsDir()),
      ...(storagePrefs.legacyOutputBaseDirs || []).map((d) => resolveRealDir(d)),
    ];
    if (!allowedRoots.some((root) => isPathInsideDir(root, realTarget))) {
      return { ok: false, error: '仅允许预览造物沙盒产物或工作流目录内的文件' };
    }
    if (stat.size > 2 * 1024 * 1024) {
      return { ok: false, error: '文件超过 2MB，暂不支持在应用内编辑；请用系统文件管理器打开原文件' };
    }
    return {
      ok: true,
      filePath: realTarget,
      fileName: path.basename(realTarget),
      content: fs.readFileSync(realTarget, 'utf8'),
      sizeBytes: stat.size,
      updatedAt: stat.mtime.toISOString(),
    };
  });

  ipcMain.handle('artifact:saveFile', (_event, { filePath, content } = {}) => {
    const clean = String(filePath || '').trim();
    if (!clean) return { ok: false, error: '缺少文件路径' };
    const resolved = path.resolve(clean);
    const ext = path.extname(resolved).toLowerCase();
    if (!ALLOWED_ARTIFACT_SAVE_EXT.has(ext)) {
      return { ok: false, error: '仅允许保存文本/文档类产物（.md / .txt / .json / .html / .vtt / .srt / .csv）' };
    }
    try {
      if (fs.lstatSync(resolved).isSymbolicLink()) {
        return { ok: false, error: '拒绝写入符号链接目标路径' };
      }
    } catch {}
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return { ok: false, error: '目标路径是目录而非文件' };
    }
    const realTarget = resolvePathWithExistingAncestor(resolved);
    const realOutRoot = resolveRealDir(getOutputBaseDir());
    if (!isPathInsideDir(realOutRoot, realTarget)) {
      return { ok: false, error: '仅允许编辑保存造物产物目录内的文本文件' };
    }
    fs.mkdirSync(path.dirname(realTarget), { recursive: true });
    fs.writeFileSync(realTarget, String(content || ''), 'utf8');
    return { ok: true, filePath: realTarget, fileName: path.basename(realTarget) };
  });

  ipcMain.handle('director:respondInteraction', (_event, payload = {}) => {
    if (!agentOrchestrator || typeof agentOrchestrator.respondInteraction !== 'function') {
      return { ok: false, error: '导演交互调度器尚未就绪。' };
    }
    return agentOrchestrator.respondInteraction(payload || {});
  });
}

module.exports = { registerRunIpc };
