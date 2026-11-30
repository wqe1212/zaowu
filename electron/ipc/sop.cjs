'use strict';
/**
 * 主进程 IPC 通道域：sop
 */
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
    isPathInsideDir,
    getSeedWorkflowsDir,
    cryptoCodec,
    getPublicAppState,
  } = ctx;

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

  ipcMain.handle('sop:save', (_event, { filePath, sop } = {}) => {
    if (!filePath || !sop) return { ok: false, errors: ['缺少文件路径或工作流内容。'] };
    // 只允许写进工作流目录里的 .sop.json，防止这个接口被借来覆盖本机任意文件
    const cfg = configStore.loadRawConfig(getConfigPath());
    const allowedDirs = [getUserWorkflowsDir(), cfg.customWorkflowDir].filter(Boolean);
    if (!/\.sop\.json$/i.test(filePath) || !allowedDirs.some((dir) => isPathInsideDir(dir, filePath))) {
      return { ok: false, errors: ['只能保存到工作流目录内的 .sop.json 文件。'] };
    }
    return sopRepo.saveWorkflow(filePath, sop);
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

}

module.exports = { registerSopIpc };
