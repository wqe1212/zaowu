'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { normalizeLocalMediaReference, VIDEO_EXT_RE } = require('../../shared/local-media-links.cjs');
const { createMediaAllowlist, isUncNetworkPath } = require('./output-paths.cjs');
const { probeMediaStats } = require('./vlm-qa-service.cjs');

function failure(code, message) { return Object.assign(new Error(message), { code }); }
function signature(stat) { return `${stat.size}:${stat.mtimeMs}:${stat.ino}`; }

async function verifyLocalMedia(filePath, { allowlist, ffmpegInfo = {}, videoOnly = false, decode = false } = {}) {
  const clean = normalizeLocalMediaReference(filePath);
  if (!clean || !path.isAbsolute(clean) || (videoOnly && !VIDEO_EXT_RE.test(clean))) {
    throw failure('MEDIA_TYPE_BLOCKED', '仅支持本地媒体文件，不能打开程序、脚本、网络共享或其他协议。');
  }
  if (!allowlist?.isAllowedMediaPath(clean)) throw failure('MEDIA_PATH_BLOCKED', '文件不在可信素材或产物目录，请通过文件选择器重新选择。');
  let realPath;
  let before;
  try {
    realPath = await fs.promises.realpath(clean);
    if (isUncNetworkPath(realPath) || !allowlist.isAllowedMediaPath(realPath)) throw failure('MEDIA_PATH_BLOCKED', '文件真实位置超出可信目录，请重新选择本地文件。');
    before = await fs.promises.stat(realPath);
    if (!before.isFile()) throw failure('MEDIA_NOT_FILE', '所选路径不是媒体文件，请重新选择。');
    const handle = await fs.promises.open(realPath, 'r');
    await handle.close();
  } catch (err) {
    if (err.code === 'ENOENT') throw failure('MEDIA_MISSING', '媒体文件不存在或已移动，请重新选择已有文件，无需重新生成。');
    if (['EACCES', 'EPERM', 'EBUSY'].includes(err.code)) throw failure('MEDIA_UNREADABLE', '媒体文件无法读取或正被独占，请检查权限或等待写入结束后重试。');
    throw err;
  }
  if (before.size === 0) throw failure('MEDIA_INCOMPLETE', '媒体文件尚未写入完成，请等待制作结束后重试。');
  await new Promise((resolve) => setTimeout(resolve, 180));
  if (signature(before) !== signature(await fs.promises.stat(realPath))) throw failure('MEDIA_INCOMPLETE', '媒体文件仍在写入，请等待制作结束后重试。');
  const isImage = /\.(png|jpe?g|webp|gif|avif)$/i.test(realPath);
  let stats;
  if (isImage && !videoOnly) {
    const handle = await fs.promises.open(realPath, 'r');
    const header = Buffer.alloc(32);
    try { await handle.read(header, 0, header.length, 0); } finally { await handle.close(); }
    const valid = /\.png$/i.test(realPath) ? header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : /\.jpe?g$/i.test(realPath) ? header[0] === 255 && header[1] === 216 && header[2] === 255
        : /\.gif$/i.test(realPath) ? /^GIF8[79]a/.test(header.toString('ascii'))
          : /\.webp$/i.test(realPath) ? header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP'
            : header.toString('ascii', 4, 8) === 'ftyp' && /avif|avis/.test(header.toString('ascii', 8));
    if (!valid) throw failure('MEDIA_INVALID', '文件内容与媒体类型不符或已损坏，请重新选择有效文件。');
    stats = { sizeBytes: before.size };
  } else {
    stats = await probeMediaStats(realPath, ffmpegInfo);
    if (!stats.probeAvailable) throw failure('MEDIA_PROBE_UNAVAILABLE', '未找到媒体检测工具，暂未验证文件；请配置本机 FFmpeg 后重试。');
    if (!stats.ok || !(stats.durationSec > 0) || (videoOnly ? !stats.hasVideo : !(stats.hasVideo || stats.hasAudio))) {
      throw failure('MEDIA_INVALID', '媒体无法解析或尚未封装完成，请等待写入结束后重试，或重新选择有效文件。');
    }
    if (decode) {
      if (!ffmpegInfo.ffmpegPath) throw failure('MEDIA_PROBE_UNAVAILABLE', '未找到本机 FFmpeg，暂不能完成媒体完整性验证。');
      await new Promise((resolve, reject) => execFile(ffmpegInfo.ffmpegPath, ['-v', 'error', '-xerror', '-i', realPath, '-map', '0:v:0', '-map', '0:a?', '-f', 'null', '-'], { windowsHide: true, timeout: 120000, maxBuffer: 1024 * 1024 }, (err) => err ? reject(failure('MEDIA_INVALID', '媒体解码未通过，文件可能损坏或未写完；请检查已有文件后重试归档。')) : resolve()));
    }
  }
  if (signature(before) !== signature(await fs.promises.stat(realPath))) throw failure('MEDIA_INCOMPLETE', '验证期间媒体发生变化，请等待写入结束后重试。');
  return { filePath: realPath, ...stats, fingerprint: signature(before), verification: { scope: decode ? 'media-integrity' : 'media-readable', checkedAt: new Date().toISOString() } };
}

async function snapshotSessionVideos(outDir) {
  const found = new Map();
  const visit = async (dir) => {
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (err) { if (err.code === 'ENOENT') return; throw err; }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) await visit(target);
      else if (entry.isFile() && VIDEO_EXT_RE.test(entry.name)) found.set(target, signature(await fs.promises.stat(target)));
    }
  };
  if (outDir) await visit(outDir);
  return found;
}

async function discoverSessionFilms(outDir, before, { ffmpegInfo, sourceSessionId = '' } = {}) {
  const after = await snapshotSessionVideos(outDir);
  const allowlist = createMediaAllowlist([outDir]);
  const films = [];
  const errors = [];
  for (const [filePath, fingerprint] of after) {
    if (before.get(filePath) === fingerprint) continue;
    try { films.push({ ...(await verifyLocalMedia(filePath, { allowlist, ffmpegInfo, videoOnly: true, decode: true })), sourceSessionId }); }
    catch (err) { errors.push({ filePath, code: err.code || 'MEDIA_VERIFY_FAILED', error: err.message }); }
  }
  return { films, errors };
}

async function archiveLocalFilm({ boardsDir, boardId, nodeId, filePath, projectId = '', sourceSessionId = '', allowlist, ffmpegInfo, repo }) {
  const verified = await verifyLocalMedia(filePath, { allowlist, ffmpegInfo, videoOnly: true, decode: true });
  const boardFile = path.join(boardsDir, `${repo.safeBoardId(boardId)}.board.json`);
  if (!fs.existsSync(boardFile)) throw failure('BOARD_MISSING', '原画布已不存在，请重新选择归档画布。');
  const board = await repo.loadBoardAsync(boardsDir, boardId);
  if (projectId && board.projectId !== projectId) throw failure('PROJECT_MISMATCH', '归档项目与画布不一致，已阻止跨项目绑定。');
  const node = board.nodes.find((item) => item.id === nodeId);
  if (!node || node.type !== 'compose') throw failure('ARCHIVE_NODE_MISSING', '请先选择已有成片归档节点，归档不会自动新建卡片。');
  if (sourceSessionId && node.data?.localFilm?.sourceSessionId && sourceSessionId !== node.data.localFilm.sourceSessionId) throw failure('SESSION_MISMATCH', '该归档节点已绑定其他会话的成片，请选择本会话的归档节点。');
  const key = crypto.createHash('sha256').update(`${verified.filePath}\0${verified.fingerprint}\0${sourceSessionId}`).digest('hex');
  if (node.data?.localFilm?.key === key && node.data?.status === 'done') return { ok: true, idempotentReplay: true, videoPath: verified.filePath, localFilm: node.data.localFilm, boardId, nodeId, board };
  const localFilm = { key, sourceSessionId, ...verified };
  node.data = { ...node.data, localFilm, videoPath: verified.filePath, status: 'done', isBusy: false, errorText: '', busyText: '', busyPercent: null, busyStage: '', remoteTask: null, _placeholder: false, placeholderReason: '', durationSec: verified.durationSec, actualWidth: verified.width, actualHeight: verified.height, badgeText: '本地成片已归档 · 媒体完整性已验证' };
  let saved;
  try { saved = await repo.saveBoardAsync(boardsDir, board); }
  catch { throw failure('ARCHIVE_SAVE_FAILED', '影片已验证，但归档保存失败；请检查磁盘或权限后重试，已有视频无需重新生成。'); }
  return { ok: true, videoPath: verified.filePath, localFilm, boardId, nodeId, board: saved };
}

module.exports = { verifyLocalMedia, snapshotSessionVideos, discoverSessionFilms, archiveLocalFilm, failure };
