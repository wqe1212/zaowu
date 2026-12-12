'use strict';
/**
 * 主进程 IPC 通道域：dual-loop（专家工作流与无限画布双向联动）。
 *
 * 红线：
 * - 只允许读写工作流目录内的 .sop.json；
 * - 只允许写无限画布目录内的 board；
 * - 所有写回先过 schema.validateSop，失败即拒绝，绝不写坏文件。
 */
const path = require('path');
const sync = require('../../shared/sop-canvas-sync.cjs');

function createDualLoopIpc(ctx) {
  const {
    ipcMain,
    fs,
    schema,
    configStore,
    infiniteBoardRepo,
    getConfigPath,
    getUserWorkflowsDir,
    getInfiniteBoardsDir,
    isPathInsideDir,
    getPublicAppState,
  } = ctx;

  const uiLocale = () => {
    try { return getPublicAppState?.()?.uiPrefs?.language || 'zh-CN'; } catch { return 'zh-CN'; }
  };

  const allowedSopDirs = () => {
    const cfg = configStore.loadRawConfig(getConfigPath());
    return [getUserWorkflowsDir(), cfg.customWorkflowDir].filter(Boolean);
  };

  const resolveSopPath = (filePath) => {
    const clean = path.resolve(String(filePath || ''));
    if (!/\.sop\.json$/i.test(clean)) return { ok: false, error: '只能回写 .sop.json 工作流文件' };
    const allowed = allowedSopDirs().some((dir) => isPathInsideDir(dir, clean));
    if (!allowed) return { ok: false, error: '只能回写工作流目录内的 .sop.json 文件' };
    if (!fs.existsSync(clean)) return { ok: false, error: '工作流文件不存在，请先在专家画布保存一次' };
    return { ok: true, filePath: clean };
  };

  const writeSopAtomic = (filePath, sop) => {
    const tmp = `${filePath}.tmp-${process.pid}-${Date.now().toString(36)}`;
    fs.writeFileSync(tmp, `${JSON.stringify(sop, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, filePath);
  };

  ipcMain.handle('dual-loop:syncSopToBoard', async (_event, { sop, sopPath = '', boardId = '', nodeOutputs = {} } = {}) => {
    const check = schema.validateSop(sop);
    if (!check.ok) return { ok: false, errors: check.errors };
    const locale = uiLocale();
    const normalized = schema.normalizeSop(sop);
    const targetBoardId = String(boardId || `sop-${normalized.meta?.id || 'workflow'}`)
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .slice(0, 64) || 'sop-board';
    let existingBoard = null;
    try {
      existingBoard = await infiniteBoardRepo.loadBoardAsync(getInfiniteBoardsDir(), targetBoardId);
    } catch {}
    const built = sync.buildBoardFromSop(normalized, {
      boardId: targetBoardId,
      sopPath,
      locale,
      nodeOutputs,
      existingBoard,
    });
    if (!built.ok) return built;
    await infiniteBoardRepo.saveBoardAsync(getInfiniteBoardsDir(), built.board);
    return { ok: true, board: built.board, boardId: built.boardId, sopId: built.sopId };
  });

  ipcMain.handle('dual-loop:writeBackCards', (_event, { sopPath = '', patches = [] } = {}) => {
    const target = resolveSopPath(sopPath);
    if (!target.ok) return { ok: false, errors: [target.error] };
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(target.filePath, 'utf8').replace(/^\uFEFF/, ''));
    } catch (err) {
      return { ok: false, errors: [`工作流文件解析失败：${err.message}`] };
    }
    const applied = sync.applyCardPatchesToSop(parsed, patches);
    if (!applied.ok && applied.changedNodeIds.length === 0) {
      return { ok: false, errors: applied.errors };
    }
    const check = schema.validateSop(applied.sop);
    if (!check.ok) {
      return { ok: false, errors: check.errors, changedNodeIds: applied.changedNodeIds };
    }
    if (applied.changedNodeIds.length === 0) {
      return { ok: true, changedNodeIds: [], filePath: target.filePath, sop: applied.sop, warnings: applied.errors };
    }
    // 高频微调只做原子写盘，不每次生成版本快照；用户在专家画布显式保存时再落版本。
    writeSopAtomic(target.filePath, applied.sop);
    return {
      ok: true,
      changedNodeIds: applied.changedNodeIds,
      filePath: target.filePath,
      sop: applied.sop,
      warnings: applied.errors,
    };
  });

  ipcMain.handle('dual-loop:readSopFile', (_event, { sopPath = '' } = {}) => {
    const target = resolveSopPath(sopPath);
    if (!target.ok) return { ok: false, errors: [target.error] };
    const parsed = schema.parseSopJson(fs.readFileSync(target.filePath, 'utf8'));
    if (!parsed.ok) return { ok: false, errors: parsed.errors };
    return { ok: true, sop: parsed.sop, filePath: target.filePath };
  });
}

function registerDualLoopIpc(ctx) {
  createDualLoopIpc(ctx);
}

module.exports = { registerDualLoopIpc, createDualLoopIpc };
