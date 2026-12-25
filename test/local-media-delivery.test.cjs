'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const repo = require('../electron/services/infinite-board-repo.cjs');
const { createM2CommandHandlers } = require('../electron/services/command-handlers.cjs');
const { createAgentToolExecutor } = require('../electron/services/agent-tools.cjs');
const localMedia = require('../electron/services/local-media-delivery.cjs');
const { createMediaAllowlist } = require('../electron/services/output-paths.cjs');
const ff = require('../electron/services/ffmpeg-finder.cjs').detectFfmpeg(process.env.ZAOWU_TEST_FFMPEG_PATH || '');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-delivery-'));
  const video = path.join(dir, '已有 成片 (终版).mp4');
  execFileSync(ff.ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x64:rate=10:duration=0.6', '-an', '-c:v', 'libx264', '-y', video], { windowsHide: true });
  return { dir, video };
}

test('本地媒体链接：历史 Markdown、Windows 路径和转义括号可识别，危险协议保持文本', async () => {
  const md = await import('../src/utils/markdown-sanitize.js');
  for (const text of [
    '[交付](file:///D:/作品/已有%20成片%20(终版).mp4)',
    '[交付](D:\\作品\\已有 成片 \\(终版\\).mp4)',
    'D:\\作品\\已有 成片 (终版).mp4',
    '`D:\\作品\\已有 成片 (终版).mp4`',
  ]) {
    const tokens = md.tokenizeInlineMarkdown(text);
    assert.equal(tokens.filter((t) => t.type === 'localMedia').length, 1, text);
    assert.equal(tokens.find((t) => t.type === 'localMedia').path, 'D:/作品/已有 成片 (终版).mp4');
  }
  assert.equal(md.tokenizeInlineMarkdown('[坏](javascript:alert(1))').some((t) => t.type === 'link' || t.type === 'localMedia'), false);
  assert.match(md.sanitizeUiText('[交付](file:///C:/Users/yu/作品/已有%20成片.mp4)'), /file:\/\/\/C:/);
});

test('媒体安全：拒绝网络、协议、可执行伪装、越权真实路径，准确区分缺失、空文件和写入中', { skip: !ff.ok }, async () => {
  const { dir, video } = fixture();
  try {
    const options = { allowlist: createMediaAllowlist([dir]), ffmpegInfo: ff, videoOnly: true };
    const verify = (p) => localMedia.verifyLocalMedia(p, options);
    for (const p of ['file://server/share/a.mp4', '\\\\server\\share\\a.mp4', 'javascript:alert(1)', 'https://a.test/a.mp4', video + ':payload.mp4', video + '.exe', 'file:///%255c%255cserver/share/a.mp4']) {
      await assert.rejects(() => verify(p), { code: 'MEDIA_TYPE_BLOCKED' }, p);
    }
    await assert.rejects(() => verify(path.join(dir, '缺失.mp4')), { code: 'MEDIA_MISSING' });
    const empty = path.join(dir, '空.mp4');
    fs.writeFileSync(empty, '');
    await assert.rejects(() => verify(empty), { code: 'MEDIA_INCOMPLETE' });
    const corrupt = path.join(dir, '坏.mp4');
    fs.writeFileSync(corrupt, 'MZ executable renamed as media');
    await assert.rejects(() => verify(corrupt), { code: 'MEDIA_INVALID' });
    const timer = setTimeout(() => fs.appendFileSync(video, 'still writing'), 50);
    try { await assert.rejects(() => verify(video), { code: 'MEDIA_INCOMPLETE' }); } finally { clearTimeout(timer); }
    const trusted = path.join(dir, 'trusted');
    fs.mkdirSync(trusted);
    fs.symlinkSync(dir, path.join(trusted, 'escape'), 'junction');
    await assert.rejects(() => localMedia.verifyLocalMedia(path.join(trusted, 'escape', path.basename(video)), { ...options, allowlist: createMediaAllowlist([trusted]) }), { code: 'MEDIA_PATH_BLOCKED' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('归档写盘失败不报成功，原文件与画布保持可恢复', { skip: !ff.ok }, async () => {
  const { dir, video } = fixture();
  try {
    repo.saveBoard(dir, { id: 'save_failure', nodes: [{ id: 'film', type: 'compose', data: { status: 'error' } }], edges: [] });
    const before = fs.readFileSync(path.join(dir, 'save_failure.board.json'), 'utf8');
    await assert.rejects(() => localMedia.archiveLocalFilm({ boardsDir: dir, boardId: 'save_failure', nodeId: 'film', filePath: video, allowlist: createMediaAllowlist([dir]), ffmpegInfo: ff, repo: { ...repo, saveBoardAsync: async () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); } } }), { code: 'ARCHIVE_SAVE_FAILED' });
    assert.equal(fs.readFileSync(path.join(dir, 'save_failure.board.json'), 'utf8'), before);
    assert.ok(fs.existsSync(video));
    const handlers = createM2CommandHandlers({ getInfiniteBoardsDir: () => dir, infiniteBoardRepo: repo });
    assert.throws(() => handlers['infinite.updateNode']({ boardId: 'save_failure', nodeId: 'film', patch: { status: 'done' } }), /尚无已验证成片/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('会话隔离：同项目不同会话不能覆盖已绑定成片，跨项目与会话外路径拒绝', { skip: !ff.ok }, async () => {
  const { dir, video } = fixture();
  try {
    const sessions = require('../electron/services/session-store.cjs');
    for (const [id, projectId] of [['chat_a', 'p_a'], ['chat_b', 'p_a'], ['chat_c', 'p_c']]) sessions.saveSession(dir, { id, projectId, messages: [] });
    repo.saveBoard(dir, { id: 'scoped_board', projectId: 'p_a', nodes: [{ id: 'film', type: 'compose', data: {} }], edges: [] });
    const handlers = createM2CommandHandlers({ getInfiniteBoardsDir: () => dir, getSessionsDir: () => dir, sessionStore: sessions, infiniteBoardRepo: repo, getFfmpegInfo: () => ff });
    const args = { boardId: 'scoped_board', nodeId: 'film', localVideoPath: video, mode: 'compose' };
    await handlers['infinite.generateNode'](args, { source: 'agent', chatId: 'chat_a', outDir: dir });
    await assert.rejects(() => handlers['infinite.generateNode'](args, { source: 'agent', chatId: 'chat_b', outDir: dir }), { code: 'SESSION_MISMATCH' });
    await assert.rejects(() => handlers['infinite.generateNode'](args, { source: 'agent', chatId: 'chat_c', outDir: dir }), { code: 'PROJECT_MISMATCH' });
    const other = path.join(dir, 'other-session');
    fs.mkdirSync(other);
    await assert.rejects(() => handlers['infinite.generateNode'](args, { source: 'agent', chatId: 'chat_a', outDir: other }), { code: 'MEDIA_PATH_BLOCKED' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('正常两段视频仍真实合成，缺失输入不会冒充完整成片', { skip: !ff.ok }, async () => {
  const { dir, video } = fixture();
  try {
    const runner = require('../electron/services/infinite-runner.cjs');
    const result = await runner.runInfiniteComposeGen({ boardId: 'compose_regression', nodeId: 'film', videoPaths: [video, video], width: 320, height: 180, outDir: dir, ffmpegInfo: ff });
    const checked = await localMedia.verifyLocalMedia(result.videoPath, { allowlist: createMediaAllowlist([dir]), ffmpegInfo: ff, videoOnly: true, decode: true });
    assert.ok(checked.durationSec >= 1);
    assert.equal(result.clipCount, 2);
    await assert.rejects(() => runner.runInfiniteComposeGen({ videoPaths: [video, path.join(dir, 'missing.mp4')], outDir: dir, ffmpegInfo: ff }), /部分输入视频/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('已有成片：验证归档、重复归档和持久化重开复用原节点，保留零输入合成校验', { skip: !ff.ok }, async () => {
  const { dir, video } = fixture();
  try {
    repo.saveBoard(dir, { id: 'board_a', projectId: 'project_a', nodes: [{ id: 'film', type: 'compose', position: { x: 0, y: 0 }, data: { status: 'error', errorText: '旧合成失败' } }], edges: [] });
    const handlers = createM2CommandHandlers({ getInfiniteBoardsDir: () => dir, getFfmpegInfo: () => ff, infiniteBoardRepo: repo });
    const args = { boardId: 'board_a', nodeId: 'film', localVideoPath: video, mode: 'compose' };
    const first = await handlers['infinite.generateNode'](args, { source: 'ui', approvedFilePath: video });
    assert.equal(first.ok, true);
    const again = await handlers['infinite.generateNode'](args, { source: 'ui', approvedFilePath: video });
    assert.equal(again.idempotentReplay, true);
    const loaded = repo.loadBoard(dir, 'board_a');
    assert.equal(loaded.nodes.length, 1);
    assert.equal(loaded.nodes[0].data.status, 'done');
    assert.equal(loaded.nodes[0].data.localFilm.verification.scope, 'media-integrity');
    assert.equal(loaded.nodes[0].data.videoPath, fs.realpathSync(video));
    await assert.rejects(() => require('../electron/services/local-media-delivery.cjs').archiveLocalFilm({ boardsDir: dir, boardId: 'board_a', nodeId: 'film', filePath: video, projectId: 'project_b', allowlist: require('../electron/services/output-paths.cjs').createMediaAllowlist([dir]), ffmpegInfo: ff, repo }), /项目/);
    await assert.rejects(() => require('../electron/services/infinite-runner.cjs').runInfiniteComposeGen({ videoPaths: [], outDir: dir, ffmpegInfo: ff }), /至少一张/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('纯代码命令实际新增的有效视频进入媒体交付，只有口头路径不算产物', { skip: !ff.ok }, async () => {
  const { dir, video } = fixture();
  try {
    const outDir = path.join(dir, 'session-chat_a');
    fs.mkdirSync(outDir);
    const run = createAgentToolExecutor().runSingleTool;
    const result = await run({ toolName: 'run_shell_command', args: { command: 'copy /Y "' + video + '" "新 影片.mp4"' }, outDir, chatId: 'chat_a', sessionId: 'turn_a', ffmpegInfo: ff });
    assert.equal(result.data.code, 0);
    assert.ok(result.mediaArtifact?.mp4Path, JSON.stringify(result.data));
    assert.equal(result.mediaArtifact.localFilms[0].sourceSessionId, 'chat_a');
    const oral = await run({ toolName: 'run_shell_command', args: { command: 'echo already finished imaginary.mp4' }, outDir, chatId: 'chat_a', ffmpegInfo: ff });
    assert.equal(oral.mediaArtifact, undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
