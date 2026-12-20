'use strict';
/**
 * 主进程 IPC 通道域：sop
 */
const sopHistory = require('../services/sop-history.cjs');
const deliveryPackage = require('../services/delivery-package.cjs');
const { mergeReviewLogs, readRunReviewLogs } = require('../../shared/review-log.cjs');

function registerSopIpc(ctx) {
  const {
    ipcMain,
    dialog,
    path,
    fs,
    schema,
    configStore,
    sopRepo,
    sopMarketplace,
    allowMediaRoot,
    allowMediaPathsFromObject,
    getMainWindow,
    getConfigPath,
    getUserWorkflowsDir,
    getOutputBaseDir,
    getDefaultOutputBaseDir,
    getInfiniteBoardsDir,
    getSessionsDir,
    getProjectsDir,
    isPathInsideDir,
    getSeedWorkflowsDir,
    cryptoCodec,
    getPublicAppState,
  } = ctx;

  const allowedSopDirs = () => {
    const cfg = configStore.loadRawConfig(getConfigPath());
    return [getUserWorkflowsDir(), cfg.customWorkflowDir].filter(Boolean);
  };

  const resolveSopPath = (filePath) => {
    const clean = path.resolve(String(filePath || ''));
    if (!/\.sop\.json$/i.test(clean)) return { ok: false, error: '只能操作 .sop.json 工作流文件' };
    const allowed = allowedSopDirs().some((dir) => isPathInsideDir(dir, clean));
    if (!allowed) return { ok: false, error: '只能操作工作流目录内的 .sop.json 文件' };
    if (!fs.existsSync(clean)) return { ok: false, error: '工作流文件不存在' };
    return { ok: true, filePath: clean };
  };

  ipcMain.handle('sop:createBlank', (_event, { name, category } = {}) => (
    sopMarketplace.createBlankSop({ userDir: getUserWorkflowsDir(), name, category })
  ));

  ipcMain.handle('sop:marketList', async () => {
    const cfg = configStore.loadRawConfig(getConfigPath());
    return sopMarketplace.fetchMarketplaceIndex({ registryUrl: cfg.sopMarketUrl || '' });
  });

  ipcMain.handle('sop:marketInstall', async (_event, { item, url } = {}) => (
    sopMarketplace.installSopFromSource({ userDir: getUserWorkflowsDir(), item, url })
  ));

  ipcMain.handle('sop:shareUrl', (_event, { sop } = {}) => ({
    url: sopMarketplace.buildGithubShareIssueUrl({ sop }),
  }));


  ipcMain.handle('sop:list', () => {
    const cfg = configStore.loadRawConfig(getConfigPath());
    const userDir = getUserWorkflowsDir();
    sopRepo.syncSeedWorkflows(getSeedWorkflowsDir(), userDir);
    const dirs = [userDir];
    if (cfg.customWorkflowDir) {
      dirs.push(cfg.customWorkflowDir);
      if (allowMediaRoot) allowMediaRoot(cfg.customWorkflowDir);
    }
    const items = sopRepo.listWorkflows(dirs);
    if (allowMediaPathsFromObject) allowMediaPathsFromObject(items);
    return {
      userDir,
      customDir: cfg.customWorkflowDir || '',
      items,
    };
  });

  ipcMain.handle('sop:save', (_event, { filePath, sop, note, estimatedCost } = {}) => {
    if (!filePath || !sop) return { ok: false, errors: ['缺少文件路径或工作流内容。'] };
    // 只允许写进工作流目录里的 .sop.json，防止这个接口被借来覆盖本机任意文件
    const cfg = configStore.loadRawConfig(getConfigPath());
    const allowedDirs = [getUserWorkflowsDir(), cfg.customWorkflowDir].filter(Boolean);
    if (!/\.sop\.json$/i.test(filePath) || !allowedDirs.some((dir) => isPathInsideDir(dir, filePath))) {
      return { ok: false, errors: ['只能保存到工作流目录内的 .sop.json 文件。'] };
    }
    return sopRepo.saveWorkflow(filePath, sop, { note, estimatedCost });
  });

  ipcMain.handle('sop:clone', (_event, { sop, newName } = {}) => {
    if (!sop) return { ok: false, errors: ['缺少源工作流数据。'] };
    return sopRepo.cloneWorkflow(getUserWorkflowsDir(), sop, newName);
  });

  ipcMain.handle('sop:delete', (_event, { filePath } = {}) => {
    const cfg = configStore.loadRawConfig(getConfigPath());
    const userDir = getUserWorkflowsDir();
    const dirs = [userDir];
    if (cfg.customWorkflowDir) dirs.push(cfg.customWorkflowDir);
    return sopRepo.deleteWorkflow(filePath, dirs, userDir);
  });

  ipcMain.handle('sop:importFile', async () => {
    const res = await dialog.showOpenDialog(getMainWindow(), {
      title: '导入团队或个人 SOP 工作流（.sop.json）',
      filters: [{ name: '造物 SOP 文件', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const srcPath = res.filePaths[0];
    const parsed = schema.parseSopJson(fs.readFileSync(srcPath, 'utf8'));
    if (!parsed.ok) return { canceled: false, ok: false, errors: parsed.errors };
    const baseName = path.basename(srcPath).replace(/(\.sop)?\.json$/i, '') + '.sop.json';
    const destPath = path.join(getUserWorkflowsDir(), baseName);
    if (fs.existsSync(destPath)) {
      const answer = await dialog.showMessageBox(getMainWindow(), {
        type: 'warning',
        buttons: ['覆盖', '取消'],
        defaultId: 1,
        cancelId: 1,
        title: '工作流已存在',
        message: `工作流目录里已经有「${baseName}」。`,
        detail: '继续导入会覆盖现有文件，且无法撤销。',
      });
      if (answer.response !== 0) return { canceled: true };
    }
    const saved = sopRepo.saveWorkflow(destPath, parsed.sop);
    if (allowMediaPathsFromObject) allowMediaPathsFromObject(parsed.sop);
    return { canceled: false, ...saved, filePath: destPath, fileName: baseName };
  });

  ipcMain.handle('sop:exportFile', async (_event, { sop } = {}) => {
    if (!sop) return { canceled: true, ok: false, errors: ['没有可导出的工作流。'] };
    const check = schema.validateSop(sop);
    if (!check.ok) return { canceled: false, ok: false, errors: check.errors };
    const defaultName = `${(sop.meta && sop.meta.id) || 'workflow'}.sop.json`;
    const res = await dialog.showSaveDialog(getMainWindow(), {
      title: '导出为团队通用 SOP 胶囊（.sop.json）',
      defaultPath: defaultName,
      filters: [{ name: '造物 SOP 文件', extensions: ['sop.json', 'json'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    const saved = sopRepo.saveWorkflow(res.filePath, sop);
    return { canceled: false, ...saved, filePath: res.filePath };
  });

  ipcMain.handle('sop:pickCustomDir', async () => {
    const res = await dialog.showOpenDialog(getMainWindow(), {
      title: '选择团队共享 SOP 文件夹',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const dir = res.filePaths[0];
    if (allowMediaRoot) allowMediaRoot(dir);
    configStore.saveConfigPatch(getConfigPath(), { customWorkflowDir: dir }, cryptoCodec);
    return { canceled: false, dir, state: getPublicAppState() };
  });

  ipcMain.handle('sop:history:list', (_event, { filePath } = {}) => {
    const target = resolveSopPath(filePath);
    if (!target.ok) return target;
    return sopHistory.listVersions(target.filePath);
  });

  ipcMain.handle('sop:history:snapshot', (_event, { filePath, note, createdBy } = {}) => {
    const target = resolveSopPath(filePath);
    if (!target.ok) return target;
    return sopHistory.snapshotFile(target.filePath, { note, createdBy });
  });

  ipcMain.handle('sop:history:diff', (_event, { filePath, fromVersion, toVersion } = {}) => {
    const target = resolveSopPath(filePath);
    if (!target.ok) return target;
    return sopHistory.diffVersions(target.filePath, fromVersion, toVersion);
  });

  ipcMain.handle('sop:history:restore', (_event, { filePath, version } = {}) => {
    const target = resolveSopPath(filePath);
    if (!target.ok) return target;
    const restored = sopHistory.restoreVersion(target.filePath, version);
    if (!restored.ok) return restored;
    const saved = sopRepo.saveWorkflow(target.filePath, restored.sop, {
      note: `回滚到 v${restored.version}`,
      createdBy: '本地用户',
    });
    return { ...saved, restoredFrom: restored.version };
  });

  ipcMain.handle('sop:history:reviewLog', (_event, { filePath, version } = {}) => {
    const target = resolveSopPath(filePath);
    if (!target.ok) return target;
    const v = Number(version) || sopHistory.getLatestVersion(target.filePath);
    if (!v) return { ok: true, version: 0, records: [] };
    return { ok: true, version: v, records: sopHistory.readReviewLog(target.filePath, v) };
  });

  ipcMain.handle('sop:history:setEstimatedCost', (_event, { filePath, version, estimatedCost } = {}) => {
    const target = resolveSopPath(filePath);
    if (!target.ok) return target;
    return sopHistory.setVersionEstimatedCost(target.filePath, version, estimatedCost);
  });

  ipcMain.handle('sop:delivery:export', async (_event, {
    filePath, version, artifacts = [], projectTitle = '', outDir = '', demoMode = false, ffmpegMissing = false, locale = '', runId = '', projectId = '',
  } = {}) => {
    const target = resolveSopPath(filePath);
    if (!target.ok) return target;
    const cfg = configStore.loadRawConfig(getConfigPath());
    const preferred = String(locale || cfg?.uiPrefs?.language || '');
    const resolvedLocale = /^en/i.test(preferred) ? 'en-US' : 'zh-CN';
    const v = Number(version) || sopHistory.getLatestVersion(target.filePath);
    if (!v) return { ok: false, error: resolvedLocale === 'en-US' ? 'No version snapshot yet. Save the SOP once first.' : '还没有版本快照，请先保存一次 SOP' };
    const versionRes = sopHistory.readVersion(target.filePath, v);
    if (!versionRes.ok) return versionRes;
    const allowedRoots = [
      ...allowedSopDirs(),
      typeof getOutputBaseDir === 'function' ? getOutputBaseDir() : '',
      typeof getDefaultOutputBaseDir === 'function' ? getDefaultOutputBaseDir() : '',
      typeof getInfiniteBoardsDir === 'function' ? getInfiniteBoardsDir() : '',
      typeof getSessionsDir === 'function' ? getSessionsDir() : '',
      typeof getProjectsDir === 'function' ? getProjectsDir() : '',
    ].filter(Boolean);
    const baseOut = outDir || path.join(getOutputBaseDir ? getOutputBaseDir() : path.dirname(target.filePath), 'deliveries');
    let versionDiff = null;
    if (v > 1) {
      const diff = sopHistory.diffVersions(target.filePath, v - 1, v);
      if (diff?.ok) versionDiff = diff;
    }
    const filterRunId = String(runId || '').trim();
    const filterProjectId = String(projectId || '').trim();
    const rawMergedLogs = mergeReviewLogs(
      sopHistory.readReviewLog(target.filePath, v),
      demoMode === true ? [] : readRunReviewLogs(artifacts),
    );
    // B10：按 runId / projectId 精准过滤审校日志，彻底杜绝跨项目串日志
    const filteredReviewLog = rawMergedLogs.filter((rec) => {
      if (!rec || typeof rec !== 'object') return false;
      if (filterRunId && String(rec.runId || '').trim() !== filterRunId) return false;
      if (filterProjectId) {
        const recProj = String(rec.projectId || rec.sopId || '').trim();
        if (recProj !== filterProjectId) return false;
      }
      return true;
    });
    return deliveryPackage.exportDeliveryPackage({
      projectTitle: projectTitle || versionRes.sop?.meta?.name || (resolvedLocale === 'en-US' ? 'ZaoWu Delivery' : '造物交付包'),
      sop: versionRes.sop,
      sopVersion: v,
      manifest: versionRes.manifest,
      reviewLog: filteredReviewLog,
      artifacts,
      outDir: baseOut,
      allowedRoots,
      demoMode: demoMode === true,
      ffmpegMissing: ffmpegMissing === true,
      versionDiff,
      locale: resolvedLocale,
    });
  });

}

module.exports = { registerSopIpc };
