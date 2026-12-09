const fs = require('fs');
const path = require('path');
const {
  DEFAULT_AUDIO_MODE,
  normalizeAudioMode,
  normalizeVoiceCast,
} = require('../../shared/voice-cast.cjs');

const UNGROUPED_PROJECT_ID = 'proj_ungrouped';
const UNGROUPED_PROJECT_NAME = '未分组项目';
const INDEX_FILE_NAME = 'projects-index.json';
const PROJECT_FILE_NAME = 'project.json';

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function safeProjectId(rawId) {
  const cleaned = String(rawId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleaned) {
    throw new Error('非法的项目 ID');
  }
  return cleaned;
}

function getProjectDir(projectsDir, projectId) {
  return path.join(projectsDir, safeProjectId(projectId));
}

function getProjectFilePath(projectsDir, projectId) {
  return path.join(getProjectDir(projectsDir, projectId), PROJECT_FILE_NAME);
}

function getIndexFilePath(projectsDir) {
  return path.join(projectsDir, INDEX_FILE_NAME);
}

/**
 * [legacy-sync] 保留同步写盘的原因：
 * project-store 全部 API 为同步签名，被 IPC handler、command bus 与大量单测直接依赖；
 * 本轮 v6 模块三只异步化 session-store / infinite-board-repo / TTS 热路径，避免破坏调用方同步语义。
 * 已做的低风险优化：紧凑 JSON（去掉 2 空格缩进）。
 */
function writeJsonAtomic(filePath, data) {
  ensureDir(path.dirname(filePath));
  const payload = JSON.stringify(data);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, payload, 'utf8'); // [legacy-sync]
  try {
    fs.renameSync(tmpPath, filePath); // [legacy-sync]
  } catch {
    fs.writeFileSync(filePath, payload, 'utf8'); // [legacy-sync]
    try { fs.unlinkSync(tmpPath); } catch {}
  }
}

function uniqStringList(list) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const val = String(item || '').trim();
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out;
}

function normalizeAssetList(list, kind) {
  const now = new Date().toISOString();
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || '').trim().slice(0, 120);
    const description = String(item.description || '').slice(0, 4000);
    const refImagePath = String(item.refImagePath || '').trim().slice(0, 1024);
    if (!name && !description && !refImagePath) continue;
    const id = String(item.id || `asset_${kind}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name: name || '未命名资产',
      description,
      refImagePath,
      updatedAt: String(item.updatedAt || now),
    });
  }
  return out;
}

function normalizeProjectAssets(rawAssets) {
  const src = rawAssets && typeof rawAssets === 'object' ? rawAssets : {};
  return {
    characters: normalizeAssetList(src.characters, 'char'),
    scenes: normalizeAssetList(src.scenes, 'scene'),
    props: normalizeAssetList(src.props, 'prop'),
  };
}

function normalizeProject(raw) {
  if (!raw || typeof raw !== 'object' || !raw.id) return null;
  const now = new Date().toISOString();
  const id = safeProjectId(raw.id);
  const isUngrouped = Boolean(raw.isDefaultUngrouped || id === UNGROUPED_PROJECT_ID);
  return {
    id,
    name: String(raw.name || (isUngrouped ? UNGROUPED_PROJECT_NAME : '未命名项目')).trim().slice(0, 80),
    description: String(raw.description || '').slice(0, 500),
    isDefaultUngrouped: isUngrouped,
    rules: String(raw.rules || '').slice(0, 12000),
    sopId: String(raw.sopId || ''),
    sopName: String(raw.sopName || ''),
    sopPath: String(raw.sopPath || ''),
    sessionIds: uniqStringList(raw.sessionIds),
    boardIds: uniqStringList(raw.boardIds),
    artifacts: Array.isArray(raw.artifacts) ? raw.artifacts.filter((x) => x && typeof x === 'object') : [],
    runRecords: Array.isArray(raw.runRecords) ? raw.runRecords.filter((x) => x && typeof x === 'object') : [],
    assets: normalizeProjectAssets(raw.assets),
    voiceCast: normalizeVoiceCast(raw.voiceCast),
    audioMode: normalizeAudioMode(raw.audioMode),
    createdAt: raw.createdAt || now,
    updatedAt: raw.updatedAt || now,
  };
}

function toIndexEntry(project) {
  const assets = normalizeProjectAssets(project.assets);
  return {
    id: project.id,
    name: project.name,
    description: project.description,
    isDefaultUngrouped: project.isDefaultUngrouped,
    sopId: project.sopId,
    sopName: project.sopName,
    sopPath: project.sopPath,
    sessionCount: project.sessionIds.length,
    boardCount: project.boardIds.length,
    artifactCount: project.artifacts.length,
    runCount: project.runRecords.length,
    assetCount: assets.characters.length + assets.scenes.length + assets.props.length,
    voiceCastCount: Array.isArray(project.voiceCast) ? project.voiceCast.length : 0,
    audioMode: normalizeAudioMode(project.audioMode),
    hasRules: Boolean(project.rules && project.rules.trim()),
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

function scanAllProjectsFromDisk(projectsDir) {
  ensureDir(projectsDir);
  const items = [];
  const entries = fs.readdirSync(projectsDir, { withFileTypes: true });
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const f = path.join(projectsDir, ent.name, PROJECT_FILE_NAME);
    if (!fs.existsSync(f)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(f, 'utf8')); // [legacy-sync]
      const norm = normalizeProject(parsed);
      if (norm) items.push(norm);
    } catch {
      // 忽略损坏的单个项目目录文件，避免拖垮列表
    }
  }
  items.sort((a, b) => {
    if (a.isDefaultUngrouped !== b.isDefaultUngrouped) return a.isDefaultUngrouped ? 1 : -1;
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
  return items;
}

function rebuildIndex(projectsDir) {
  const all = scanAllProjectsFromDisk(projectsDir);
  const idx = all.map(toIndexEntry);
  writeJsonAtomic(getIndexFilePath(projectsDir), idx);
  return idx;
}

function readIndex(projectsDir) {
  ensureDir(projectsDir);
  const idxPath = getIndexFilePath(projectsDir);
  if (!fs.existsSync(idxPath)) {
    return rebuildIndex(projectsDir);
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(idxPath, 'utf8')); // [legacy-sync]
    if (!Array.isArray(parsed)) return rebuildIndex(projectsDir);
    return parsed;
  } catch {
    return rebuildIndex(projectsDir);
  }
}

function getProject(projectsDir, projectId) {
  try {
    const f = getProjectFilePath(projectsDir, projectId);
    if (!fs.existsSync(f)) return null;
    const parsed = JSON.parse(fs.readFileSync(f, 'utf8')); // [legacy-sync]
    return normalizeProject(parsed);
  } catch {
    return null;
  }
}

function listProjects(projectsDir) {
  const idx = readIndex(projectsDir);
  const full = [];
  for (const item of idx) {
    if (!item || !item.id) continue;
    const proj = getProject(projectsDir, item.id);
    if (proj) full.push(proj);
  }
  if (full.length === 0) {
    const scanned = scanAllProjectsFromDisk(projectsDir);
    if (scanned.length > 0) {
      writeJsonAtomic(getIndexFilePath(projectsDir), scanned.map(toIndexEntry));
      return scanned;
    }
  }
  return full;
}

function saveProject(projectsDir, projectObj) {
  const norm = normalizeProject(projectObj);
  if (!norm) throw new Error('无效的项目对象');
  norm.updatedAt = new Date().toISOString();
  writeJsonAtomic(getProjectFilePath(projectsDir, norm.id), norm);

  const currentIdx = readIndex(projectsDir).filter((x) => x && x.id !== norm.id);
  currentIdx.unshift(toIndexEntry(norm));
  currentIdx.sort((a, b) => {
    if (Boolean(a.isDefaultUngrouped) !== Boolean(b.isDefaultUngrouped)) {
      return a.isDefaultUngrouped ? 1 : -1;
    }
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
  writeJsonAtomic(getIndexFilePath(projectsDir), currentIdx);
  return norm;
}

function createProject(projectsDir, options = {}) {
  ensureDir(projectsDir);
  const isUngrouped = Boolean(options.isDefaultUngrouped || options.id === UNGROUPED_PROJECT_ID);
  const id = isUngrouped
    ? UNGROUPED_PROJECT_ID
    : safeProjectId(options.id || `proj_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  const existing = getProject(projectsDir, id);
  if (existing) {
    return existing;
  }
  const now = new Date().toISOString();
  const project = normalizeProject({
    id,
    name: options.name || (isUngrouped ? UNGROUPED_PROJECT_NAME : '新建创作项目'),
    description: options.description || '',
    isDefaultUngrouped: isUngrouped,
    rules: options.rules || '',
    sopId: options.sopId || '',
    sopName: options.sopName || '',
    sopPath: options.sopPath || '',
    sessionIds: options.sessionIds || [],
    boardIds: options.boardIds || [],
    artifacts: options.artifacts || [],
    runRecords: options.runRecords || [],
    voiceCast: options.voiceCast || [],
    audioMode: options.audioMode || DEFAULT_AUDIO_MODE,
    createdAt: now,
    updatedAt: now,
  });
  return saveProject(projectsDir, project);
}

function updateProject(projectsDir, projectId, patch = {}) {
  const current = getProject(projectsDir, projectId);
  if (!current) {
    throw new Error(`项目不存在: ${projectId}`);
  }
  const next = {
    ...current,
    ...(patch.name !== undefined ? { name: current.isDefaultUngrouped ? current.name : String(patch.name || current.name) } : {}),
    ...(patch.description !== undefined ? { description: String(patch.description || '') } : {}),
    ...(patch.rules !== undefined ? { rules: String(patch.rules || '') } : {}),
    ...(patch.sopId !== undefined ? { sopId: String(patch.sopId || '') } : {}),
    ...(patch.sopName !== undefined ? { sopName: String(patch.sopName || '') } : {}),
    ...(patch.sopPath !== undefined ? { sopPath: String(patch.sopPath || '') } : {}),
    ...(patch.voiceCast !== undefined ? { voiceCast: patch.voiceCast } : {}),
    ...(patch.audioMode !== undefined ? { audioMode: patch.audioMode } : {}),
  };
  return saveProject(projectsDir, next);
}

function ensureUngroupedProject(projectsDir) {
  const existing = getProject(projectsDir, UNGROUPED_PROJECT_ID);
  if (existing) return existing;
  return createProject(projectsDir, {
    id: UNGROUPED_PROJECT_ID,
    name: UNGROUPED_PROJECT_NAME,
    description: '历史与未显式归属的创作会话和无限画布将统一保留于此，原始文件保持原地不变。',
    isDefaultUngrouped: true,
  });
}

function deleteProject(projectsDir, projectId, { reassignToUngrouped = true } = {}) {
  const id = safeProjectId(projectId);
  if (id === UNGROUPED_PROJECT_ID) {
    throw new Error('默认「未分组项目」不可删除');
  }
  const target = getProject(projectsDir, id);
  if (!target) return { ok: false, error: '项目不存在' };

  if (reassignToUngrouped && (target.sessionIds.length > 0 || target.boardIds.length > 0 || target.artifacts.length > 0 || target.runRecords.length > 0)) {
    const ungrouped = ensureUngroupedProject(projectsDir);
    ungrouped.sessionIds = uniqStringList([...ungrouped.sessionIds, ...target.sessionIds]);
    ungrouped.boardIds = uniqStringList([...ungrouped.boardIds, ...target.boardIds]);
    const existingArtifactKeys = new Set(ungrouped.artifacts.map((a) => a.id || a.filePath));
    for (const art of target.artifacts) {
      const k = art.id || art.filePath;
      if (!existingArtifactKeys.has(k)) {
        ungrouped.artifacts.push(art);
        existingArtifactKeys.add(k);
      }
    }
    const existingRunIds = new Set(ungrouped.runRecords.map((r) => r.runId));
    for (const run of target.runRecords) {
      if (run.runId && !existingRunIds.has(run.runId)) {
        ungrouped.runRecords.push(run);
        existingRunIds.add(run.runId);
      }
    }
    saveProject(projectsDir, ungrouped);
  }

  fs.rmSync(getProjectDir(projectsDir, id), { recursive: true, force: true });
  const nextIdx = readIndex(projectsDir).filter((x) => x && x.id !== id);
  writeJsonAtomic(getIndexFilePath(projectsDir), nextIdx);
  return { ok: true, deletedId: id };
}

function attachSession(projectsDir, projectId, sessionId) {
  const sid = String(sessionId || '').trim();
  if (!sid) throw new Error('缺少 sessionId');
  const targetId = projectId ? safeProjectId(projectId) : UNGROUPED_PROJECT_ID;
  if (targetId === UNGROUPED_PROJECT_ID) ensureUngroupedProject(projectsDir);

  const all = listProjects(projectsDir);
  for (const proj of all) {
    if (proj.id !== targetId && proj.sessionIds.includes(sid)) {
      proj.sessionIds = proj.sessionIds.filter((x) => x !== sid);
      saveProject(projectsDir, proj);
    }
  }

  const target = getProject(projectsDir, targetId) || ensureUngroupedProject(projectsDir);
  target.sessionIds = uniqStringList([sid, ...target.sessionIds]);
  return saveProject(projectsDir, target);
}

function detachSession(projectsDir, projectId, sessionId) {
  const sid = String(sessionId || '').trim();
  if (!sid) return null;
  const target = getProject(projectsDir, projectId);
  if (!target) return null;
  target.sessionIds = target.sessionIds.filter((x) => x !== sid);
  return saveProject(projectsDir, target);
}

function attachBoard(projectsDir, projectId, boardId) {
  const bid = String(boardId || '').trim();
  if (!bid) throw new Error('缺少 boardId');
  const targetId = projectId ? safeProjectId(projectId) : UNGROUPED_PROJECT_ID;
  if (targetId === UNGROUPED_PROJECT_ID) ensureUngroupedProject(projectsDir);

  const all = listProjects(projectsDir);
  for (const proj of all) {
    if (proj.id !== targetId && proj.boardIds.includes(bid)) {
      proj.boardIds = proj.boardIds.filter((x) => x !== bid);
      saveProject(projectsDir, proj);
    }
  }

  const target = getProject(projectsDir, targetId) || ensureUngroupedProject(projectsDir);
  target.boardIds = uniqStringList([bid, ...target.boardIds]);
  return saveProject(projectsDir, target);
}

function detachBoard(projectsDir, projectId, boardId) {
  const bid = String(boardId || '').trim();
  if (!bid) return null;
  const target = getProject(projectsDir, projectId);
  if (!target) return null;
  target.boardIds = target.boardIds.filter((x) => x !== bid);
  return saveProject(projectsDir, target);
}

function addArtifact(projectsDir, projectId, artifact = {}) {
  const targetId = projectId ? safeProjectId(projectId) : UNGROUPED_PROJECT_ID;
  const target = getProject(projectsDir, targetId) || ensureUngroupedProject(projectsDir);
  const now = new Date().toISOString();
  const entry = {
    id: String(artifact.id || `art_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
    runId: String(artifact.runId || ''),
    nodeId: String(artifact.nodeId || ''),
    sessionId: String(artifact.sessionId || ''),
    title: String(artifact.title || '创作产物'),
    type: String(artifact.type || 'file'),
    filePath: String(artifact.filePath || ''),
    previewUrl: String(artifact.previewUrl || ''),
    mimeType: String(artifact.mimeType || ''),
    createdAt: artifact.createdAt || now,
  };
  const dedupKey = entry.filePath || entry.id;
  target.artifacts = [
    entry,
    ...target.artifacts.filter((a) => (a.filePath || a.id) !== dedupKey),
  ];
  return saveProject(projectsDir, target);
}

function recordRun(projectsDir, projectId, runSummary = {}) {
  if (!runSummary || !runSummary.runId) throw new Error('缺少 runId');
  const targetId = projectId ? safeProjectId(projectId) : UNGROUPED_PROJECT_ID;
  const target = getProject(projectsDir, targetId) || ensureUngroupedProject(projectsDir);
  const now = new Date().toISOString();
  const existing = target.runRecords.find((r) => r.runId === runSummary.runId);
  const entry = {
    runId: String(runSummary.runId),
    sessionId: String(runSummary.sessionId || existing?.sessionId || ''),
    sopId: String(runSummary.sopId || existing?.sopId || ''),
    sopName: String(runSummary.sopName || existing?.sopName || ''),
    status: String(runSummary.status || existing?.status || 'running'),
    projectOutDir: String(runSummary.projectOutDir || existing?.projectOutDir || ''),
    mp4Path: String(runSummary.mp4Path || existing?.mp4Path || ''),
    error: runSummary.error !== undefined ? String(runSummary.error || '') : String(existing?.error || ''),
    startedAt: runSummary.startedAt || existing?.startedAt || now,
    updatedAt: now,
    endedAt: runSummary.endedAt || existing?.endedAt || '',
  };
  target.runRecords = [
    entry,
    ...target.runRecords.filter((r) => r.runId !== entry.runId),
  ];
  return saveProject(projectsDir, target);
}

function findProjectBySession(projectsDir, sessionId) {
  const sid = String(sessionId || '').trim();
  if (!sid) return null;
  return listProjects(projectsDir).find((p) => p.sessionIds.includes(sid)) || null;
}

function findProjectByBoard(projectsDir, boardId) {
  const bid = String(boardId || '').trim();
  if (!bid) return null;
  return listProjects(projectsDir).find((p) => p.boardIds.includes(bid)) || null;
}

function discoverLegacySessionIds(sessionsDir) {
  if (!sessionsDir || !fs.existsSync(sessionsDir)) return [];
  const ids = new Set();
  const indexPath = path.join(sessionsDir, 'index.json');
  if (fs.existsSync(indexPath)) {
    try {
      const idx = JSON.parse(fs.readFileSync(indexPath, 'utf8')); // [legacy-sync]
      for (const item of Array.isArray(idx) ? idx : []) {
        if (item && item.id) ids.add(String(item.id));
      }
    } catch {}
  }
  const entries = fs.readdirSync(sessionsDir, { withFileTypes: true });
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.json') || ent.name === 'index.json') continue;
    ids.add(ent.name.replace(/\.json$/i, ''));
  }
  return Array.from(ids);
}

function discoverLegacyBoardIds(boardsDir) {
  if (!boardsDir || !fs.existsSync(boardsDir)) return [];
  const ids = [];
  const entries = fs.readdirSync(boardsDir, { withFileTypes: true });
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.board.json')) continue;
    ids.push(ent.name.replace(/\.board\.json$/i, ''));
  }
  return ids;
}

/**
 * 首次升级或启动时执行零风险兼容迁移（P-05 / E-04 / A9）：
 * - 原始 `userData/sessions/` 与 `userData/infinite-boards/` 保持原地不动；
 * - 任何尚未归属具体项目的存量会话与无限画布，自动收纳到默认「未分组项目」（`proj_ungrouped`）。
 */
function ensureMigrated({ projectsDir, sessionsDir, boardsDir } = {}) {
  if (!projectsDir) throw new Error('缺少 projectsDir');
  ensureDir(projectsDir);
  const ungrouped = ensureUngroupedProject(projectsDir);
  const allProjects = listProjects(projectsDir);

  const ownedSessions = new Set();
  const ownedBoards = new Set();
  for (const proj of allProjects) {
    for (const sid of proj.sessionIds) ownedSessions.add(sid);
    for (const bid of proj.boardIds) ownedBoards.add(bid);
  }

  const unownedSessions = discoverLegacySessionIds(sessionsDir).filter((id) => !ownedSessions.has(id));
  const unownedBoards = discoverLegacyBoardIds(boardsDir).filter((id) => !ownedBoards.has(id));

  let latestUngrouped = ungrouped;
  if (unownedSessions.length > 0 || unownedBoards.length > 0) {
    latestUngrouped = {
      ...ungrouped,
      sessionIds: uniqStringList([...ungrouped.sessionIds, ...unownedSessions]),
      boardIds: uniqStringList([...ungrouped.boardIds, ...unownedBoards]),
    };
    latestUngrouped = saveProject(projectsDir, latestUngrouped);
  }

  return {
    ungroupedProject: latestUngrouped,
    migratedSessions: unownedSessions,
    migratedBoards: unownedBoards,
    totalProjects: listProjects(projectsDir).length,
  };
}

function removeRunRecord(projectsDir, runId) {
  const rid = String(runId || '').trim();
  if (!rid || !projectsDir || !fs.existsSync(projectsDir)) return;
  for (const summary of listProjects(projectsDir)) {
    const proj = getProject(projectsDir, summary.id);
    if (!proj) continue;
    const nextRuns = (proj.runRecords || []).filter((r) => r.runId !== rid);
    const nextArts = (proj.artifacts || []).filter((a) => a.runId !== rid);
    if (nextRuns.length !== (proj.runRecords || []).length || nextArts.length !== (proj.artifacts || []).length) {
      saveProject(projectsDir, { ...proj, runRecords: nextRuns, artifacts: nextArts });
    }
  }
}

function getProjectAssets(projectsDir, projectId) {
  const targetId = projectId ? safeProjectId(projectId) : UNGROUPED_PROJECT_ID;
  const proj = getProject(projectsDir, targetId);
  if (!proj) return normalizeProjectAssets(null);
  return normalizeProjectAssets(proj.assets);
}

function saveProjectAssets(projectsDir, projectId, assets = {}) {
  const targetId = projectId ? safeProjectId(projectId) : UNGROUPED_PROJECT_ID;
  let proj = getProject(projectsDir, targetId);
  if (!proj && targetId === UNGROUPED_PROJECT_ID) {
    proj = ensureUngroupedProject(projectsDir);
  }
  if (!proj) {
    throw new Error(`项目不存在: ${projectId}`);
  }
  const normalizedAssets = normalizeProjectAssets(assets);
  const saved = saveProject(projectsDir, {
    ...proj,
    assets: normalizedAssets,
  });
  return saved.assets;
}

module.exports = {
  UNGROUPED_PROJECT_ID,
  UNGROUPED_PROJECT_NAME,
  DEFAULT_AUDIO_MODE,
  normalizeAudioMode,
  normalizeVoiceCast,
  safeProjectId,
  normalizeProjectAssets,
  listProjects,
  getProject,
  getProjectAssets,
  saveProjectAssets,
  createProject,
  updateProject,
  deleteProject,
  attachSession,
  detachSession,
  attachBoard,
  detachBoard,
  addArtifact,
  recordRun,
  removeRunRecord,
  findProjectBySession,
  findProjectByBoard,
  ensureUngroupedProject,
  ensureMigrated,
};
