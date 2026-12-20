'use strict';
/**
 * 无头 CLI 批量矩阵 / MCP stdio / ComfyUI 适配 / 单镜 A/B 抽卡与回灌主片防回归测试：
 * CLI 无头 CSV 批量矩阵（指纹增量/坏行隔离/resume/汇总审校账本）、带理由与 SHA-256 乐观锁的单镜重做、
 * 原生 MCP stdio 握手与工具调用、ComfyUI 标准 API 适配与断线续跑、单镜 A/B 抽卡选优与撤销。
 * 单测使用 fake worker 跑快速逻辑；真实 Electron/FFmpeg 真机证据见共享回执。
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'zaowu-cli.cjs');
const FAKE = path.join(ROOT, 'test', 'helpers', 'fake-headless-worker.cjs');
const core = require('../shared/headless-core.cjs');
const comfy = require('../shared/comfyui-adapter.cjs');
const { createMockComfyServer } = require('../scripts/mock-comfyui-server.cjs');

function runCli(args, env = {}, timeout = 120000) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout, windowsHide: true, env: { ...process.env, ZAOWU_CLI_WORKER: FAKE, ...env } });
  let json = null;
  try { json = JSON.parse(String(r.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop()); } catch { /* ignore */ }
  return { status: r.status, json, stdout: String(r.stdout || ''), stderr: String(r.stderr || '') };
}
const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-headless-test-'));
/** 以独立子进程启动本地 mock ComfyUI（避免 spawnSync CLI 阻塞同进程 HTTP 事件循环）。 */
function spawnMockComfy(logFile) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'mock-comfyui-server.cjs'), '--port=0', `--log=${logFile}`], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let buf = ''; let err = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } reject(new Error('mock 启动超时：' + err)); }, 15000);
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      const line = buf.split(/\r?\n/).find((l) => l.startsWith('MOCK_COMFY_LISTENING '));
      if (line) { clearTimeout(timer); resolve({ child, ...JSON.parse(line.slice('MOCK_COMFY_LISTENING '.length)) }); }
    });
    child.on('exit', (code) => { if (code !== null && code !== 0 && !buf.includes('MOCK_COMFY_LISTENING')) { clearTimeout(timer); reject(new Error('mock 退出 ' + code + ' ' + err)); } });
  });
}
async function stopMockComfy(m) { if (!m || !m.child) return; try { m.child.kill('SIGTERM'); } catch { /* ignore */ } await new Promise((r) => { const t = setTimeout(() => { try { m.child.kill('SIGKILL'); } catch { /* ignore */ } r(); }, 2500); m.child.once('exit', () => { clearTimeout(t); r(); }); }); }
const fakeWorkerEnv = () => ({ ZAOWU_CLI_WORKER: FAKE });

test('指纹与 CSV 校验：同输入指纹稳定，改单镜只影响该镜指纹；坏行可隔离', () => {
  const base = { id: 'r1', scene: 'ecommerce', brand: '青禾', title: '晨露修护精华', spec: '350 毫升' };
  const a = core.validateAndNormalizeRow(base, 0); const b = core.validateAndNormalizeRow({ ...base }, 0);
  assert.equal(a.ok, true); assert.equal(a.normalized.rowFingerprint, b.normalized.rowFingerprint);
  assert.equal(a.normalized.shotFingerprints.length, 6);
  const c = core.validateAndNormalizeRow({ ...base, line3: '青禾晨露修护精华，350 毫升日常装，轻盈好吸收，早晚都安心。' }, 0);
  assert.equal(c.ok, true);
  assert.notEqual(c.normalized.rowFingerprint, a.normalized.rowFingerprint);
  const changed = core.diffShotFingerprints(a.normalized.shotFingerprints, c.normalized.shotFingerprints);
  assert.deepEqual(changed, [3], '只改第 3 镜台词时仅第 3 镜内容指纹变化');
  assert.equal(core.validateAndNormalizeRow({ id: 'bad', scene: 'unknown_scene' }, 1).ok, false);
  assert.equal(core.validateAndNormalizeRow({ id: 'bad', scene: 'ecommerce', line1: 'x'.repeat(81) }, 1).ok, false);
  assert.equal(core.validateAndNormalizeRow({ id: 'bad', scene: 'drama', speaker2: 'x' }, 1).ok, false);
  const csv = core.parseCsv('id,scene,brand\n"a,1",ecommerce,"青禾"\n"broken,ecommerce,青禾\n');
  assert.equal(csv.rows.length, 2);
  assert.equal(csv.rows[0].brand, '青禾');
  assert.equal(core.validateAndNormalizeRow(csv.rows[1], 1).ok, false);
  const drama = core.validateAndNormalizeRow({ id: 'd1', scene: 'drama', speaker1: 'a', speaker2: 'b', speaker3: 'b' }, 0);
  assert.equal(drama.ok, true); assert.deepEqual(drama.normalized.speakers.slice(0, 3), ['a', 'b', 'b']);
});

test('CLI batch：3 行首跑 → 改中间行只重算 1 条 → 坏行隔离 → 修复后 --resume 只补 1 条', () => {
  const tmp = tmpRoot();
  try {
    const outDir = path.join(tmp, 'batch'); const csvPath = path.join(tmp, 'matrix.csv');
    const header = 'id,scene,brand,title,spec,sourceText';
    const rows3 = [
      'ecom-1,ecommerce,青禾,晨露修护精华,350 毫升,',
      'know-1,knowledge,晚风笔记,财务小课,,毛利率和加价率有什么区别？进价 80 元，售价 100 元，毛利率 20%，加价率 25%。',
      'drama-1,drama,晨雾车站,第七次重逢,,',
    ];
    fs.writeFileSync(csvPath, [header, ...rows3].join('\n') + '\n', 'utf8');
    const r1 = runCli(['batch', '--csv', csvPath, '--out', outDir, '--json']);
    assert.equal(r1.status, 0, r1.stderr); assert.equal(r1.json.ok, true);
    assert.equal(r1.json.workerCalls, 3);
    assert.equal(r1.json.summary.total, 3); assert.equal(r1.json.summary.ok, 3); assert.equal(r1.json.summary.reused, 0); assert.equal(r1.json.summary.workerInvoked, 3); assert.equal(r1.json.summary.badRow, 0);
    assert.equal(r1.json.reviewCount, 3);
    let ledger = JSON.parse(fs.readFileSync(path.join(outDir, 'batch-ledger.json'), 'utf8'));
    assert.equal(ledger.reviewLedger.length, 3);
    assert.ok(ledger.rows.every((r) => r.status === 'ok' && r.videoSha256 && r.zipSha256 && r.shotFingerprints.length === 6));
    const before = Object.fromEntries(ledger.rows.map((r) => [r.rowId, { videoSha256: r.videoSha256, zipSha256: r.zipSha256, frames: r.frames.map((f) => f.sha256) }]));

    // 修改中间行标题 → 复跑只重算该行
    const rows4 = [rows3[0], 'know-1,knowledge,晚风笔记,财务小课·进阶版,,毛利率和加价率有什么区别？进价 80 元，售价 100 元，毛利率 20%，加价率 25%。', rows3[2]];
    fs.writeFileSync(csvPath, [header, ...rows4].join('\n') + '\n', 'utf8');
    const r2 = runCli(['batch', '--csv', csvPath, '--out', outDir, '--json']);
    assert.equal(r2.status, 0); assert.equal(r2.json.ok, true);
    assert.equal(r2.json.workerCalls, 1, '改中间行复跑只能调用 1 次 worker');
    assert.equal(r2.json.summary.reused, 2); assert.equal(r2.json.summary.workerInvoked, 1);
    ledger = JSON.parse(fs.readFileSync(path.join(outDir, 'batch-ledger.json'), 'utf8'));
    const after2 = Object.fromEntries(ledger.rows.map((r) => [r.rowId, r]));
    assert.equal(after2['ecom-1'].reused, true); assert.equal(after2['ecom-1'].videoSha256, before['ecom-1'].videoSha256); assert.equal(after2['ecom-1'].zipSha256, before['ecom-1'].zipSha256);
    assert.deepEqual(after2['ecom-1'].frames.map((f) => f.sha256), before['ecom-1'].frames);
    assert.equal(after2['drama-1'].reused, true); assert.equal(after2['drama-1'].videoSha256, before['drama-1'].videoSha256);
    assert.equal(after2['know-1'].reused, false); assert.equal(after2['know-1'].workerInvoked, true); assert.notEqual(after2['know-1'].videoSha256, before['know-1'].videoSha256);
    assert.equal(ledger.workerCallsTotal, 4);
    const know2Sha = after2['know-1'].videoSha256; const know2Zip = after2['know-1'].zipSha256;

    // 插入坏行 → 正常行成功、坏行隔离、退出码非 0
    const rowsBad = [...rows4, 'bad-1,unknown_scene,坏行,未知场景,,'];
    fs.writeFileSync(csvPath, [header, ...rowsBad].join('\n') + '\n', 'utf8');
    const r3 = runCli(['batch', '--csv', csvPath, '--out', outDir, '--resume', '--json']);
    assert.equal(r3.status, 2); assert.equal(r3.json.ok, false);
    assert.equal(r3.json.workerCalls, 0, '坏行不应调用 worker，其余行全部复用');
    assert.equal(r3.json.summary.total, 4); assert.equal(r3.json.summary.ok, 3); assert.equal(r3.json.summary.badRow, 1); assert.equal(r3.json.summary.reused, 3);
    const badRow = r3.json.rows.find((r) => r.rowId === 'bad-1');
    assert.equal(badRow.status, 'bad_row'); assert.ok(badRow.errors.join(';').includes('未知场景'));
    ledger = JSON.parse(fs.readFileSync(path.join(outDir, 'batch-ledger.json'), 'utf8'));
    assert.equal(ledger.rows.find((r) => r.rowId === 'ecom-1').videoSha256, before['ecom-1'].videoSha256);
    assert.equal(ledger.rows.find((r) => r.rowId === 'know-1').videoSha256, know2Sha);

    // 修复坏行 → --resume 只补跑修复行
    const rowsFixed = [...rows4, 'bad-1,training,澄明设备,退货处理流程,,'];
    fs.writeFileSync(csvPath, [header, ...rowsFixed].join('\n') + '\n', 'utf8');
    const r4 = runCli(['batch', '--csv', csvPath, '--out', outDir, '--resume', '--json']);
    assert.equal(r4.status, 0, r4.stderr); assert.equal(r4.json.ok, true);
    assert.equal(r4.json.workerCalls, 1, '修复坏行后 --resume 只应补跑该行');
    assert.equal(r4.json.summary.total, 4); assert.equal(r4.json.summary.ok, 4); assert.equal(r4.json.summary.reused, 3); assert.equal(r4.json.summary.badRow, 0); assert.equal(r4.json.summary.workerInvoked, 1);
    ledger = JSON.parse(fs.readFileSync(path.join(outDir, 'batch-ledger.json'), 'utf8'));
    const fixed = ledger.rows.find((r) => r.rowId === 'bad-1');
    assert.equal(fixed.status, 'ok'); assert.ok(fixed.videoSha256 && fixed.zipSha256);
    assert.equal(ledger.rows.find((r) => r.rowId === 'ecom-1').videoSha256, before['ecom-1'].videoSha256);
    assert.equal(ledger.rows.find((r) => r.rowId === 'drama-1').videoSha256, before['drama-1'].videoSha256);
    assert.equal(ledger.rows.find((r) => r.rowId === 'know-1').videoSha256, know2Sha);
    assert.equal(ledger.rows.find((r) => r.rowId === 'know-1').zipSha256, know2Zip);
    assert.equal(ledger.reviewLedger.length, 4, '汇总审校账本应包含 4 行各自的审校记录');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('CLI redo：reason 必填、SHA-256 乐观锁拒绝陈旧重做、成功只重算该镜并可 export 校验', () => {
  const tmp = tmpRoot();
  try {
    const out = path.join(tmp, 'single');
    const row = { id: 'single-1', scene: 'ecommerce', brand: '青禾', title: '晨露修护精华', spec: '350 毫升' };
    const c = runCli(['compose', '--out', out, '--row-json', JSON.stringify(row), '--json']);
    assert.equal(c.status, 0, c.stderr); assert.equal(c.json.ok, true);
    const beforeSha = c.json.row.videoSha256; assert.ok(/^[a-f0-9]{64}$/.test(beforeSha));
    assert.equal(c.json.row.reviewLog.length, 1);
    const beforeShots = c.json.row.shotFingerprints.slice();
    // 无 reason 被拒绝
    const noReason = runCli(['redo', '--out', out, '--row', 'single-1', '--shot', '3', '--line', '新句', '--if-sha', beforeSha, '--json']);
    assert.equal(noReason.status, 2); assert.equal(noReason.json.code, 'REASON_REQUIRED');
    // 错误 SHA 乐观锁冲突（不修改任何内容）
    const lock = runCli(['redo', '--out', out, '--row', 'single-1', '--shot', '3', '--line', '新句', '--reason', '锁测试', '--if-sha', 'f'.repeat(64), '--json']);
    assert.equal(lock.status, 3); assert.equal(lock.json.ok, false); assert.equal(lock.json.code, 'LOCK_CONFLICT'); assert.equal(lock.json.currentVideoSha256, beforeSha);
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'row-result.json'), 'utf8')).videoSha256, beforeSha);
    // 正确 SHA + 具体理由
    const newLine = '青禾晨露修护精华，350 毫升日常装，轻盈好吸收，早晚都安心。';
    const reason = '第 3 镜卖点句与新版卖点卡不一致，局部重写';
    const redo = runCli(['redo', '--out', out, '--row', 'single-1', '--shot', '3', '--line', newLine, '--reason', reason, '--if-sha', beforeSha, '--json']);
    assert.equal(redo.status, 0, redo.stderr); assert.equal(redo.json.ok, true);
    assert.equal(redo.json.lockChecked, true); assert.notEqual(redo.json.after.videoSha256, beforeSha);
    assert.equal(redo.json.othersWavsUnchanged, true, '其余 5 镜 WAV 指纹不变'); assert.equal(redo.json.othersFramesUnchanged, true, '其余 5 镜动态帧指纹不变');
    assert.equal(redo.json.reviewLog.length, 3);
    assert.equal(redo.json.reviewLog[1].decision, 'reject'); assert.equal(redo.json.reviewLog[1].targetNodeId, 'shot_3'); assert.ok(redo.json.reviewLog[1].note.includes(`驳回理由：${reason}`));
    assert.equal(redo.json.reviewLog[2].decision, 'approve');
    const rowAfter = JSON.parse(fs.readFileSync(path.join(out, 'row-result.json'), 'utf8'));
    assert.equal(rowAfter.effectiveRowFingerprint !== rowAfter.sourceRowFingerprint, true);
    assert.equal(rowAfter.shotFingerprints[2] !== beforeShots[2], true); assert.deepEqual([0, 1, 3, 4, 5].map((i) => rowAfter.shotFingerprints[i]), [0, 1, 3, 4, 5].map((i) => beforeShots[i]));
    assert.equal(rowAfter.redoHistory.length, 1); assert.equal(rowAfter.redoHistory[0].reason, reason); assert.deepEqual(rowAfter.redoHistory[0].recomputedShots, [3]);
    // status / export
    const st = runCli(['status', '--out', out, '--json']);
    assert.equal(st.status, 0); assert.equal(st.json.ok, true); assert.equal(st.json.rows[0].videoSha256, redo.json.after.videoSha256); assert.equal(st.json.rows[0].rowId, 'single-1');
    const ex = runCli(['export', '--out', out, '--row', 'single-1', '--json']);
    assert.equal(ex.status, 0, ex.stderr); assert.equal(ex.json.ok, true); assert.equal(ex.json.verify.ok, true);
    assert.ok(ex.json.verify.checkedCount > 0 && ex.json.verify.checkedCount === ex.json.verify.totalFilesExcludingChecksums);
    assert.equal(ex.json.reviewSummary.rejects, 1); assert.equal(ex.json.reviewSummary.approves, 2);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('MCP stdio 握手、resources、作用域校验与 6 个工具调用（fake worker 全链路）', () => {
  const tmp = tmpRoot();
  try {
    const hs = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'mcp-verify.cjs'), '--handshake-only'], { encoding: 'utf8', timeout: 60000, windowsHide: true });
    assert.equal(hs.status, 0, hs.stderr);
    const hsJson = JSON.parse(String(hs.stdout).trim().split(/\r?\n/).filter((l) => l.startsWith('MCP_VERIFY_SUMMARY ')).pop().slice('MCP_VERIFY_SUMMARY '.length));
    assert.equal(hsJson.ok, true); assert.equal(hsJson.mode, 'handshake-only'); assert.equal(hsJson.checks.initializeOk, true); assert.equal(hsJson.checks.hasAllRequiredTools, true);
    assert.ok(hsJson.checks.toolsCount >= 6); assert.equal(hsJson.checks.listScenesSopsOk, true); assert.equal(hsJson.checks.resourcesListOk, true); assert.equal(hsJson.checks.noScopeRejected, true);

    const out = path.join(tmp, 'mcp-real');
    const row = { id: 'mcp-1', scene: 'training', brand: '澄明设备', title: '退货处理流程' };
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'mcp-verify.cjs'), '--out', out, '--worker', FAKE, '--row-json', JSON.stringify(row)], { encoding: 'utf8', timeout: 180000, windowsHide: true });
    assert.equal(r.status, 0, r.stderr + '\n' + String(r.stdout).slice(-1200));
    const summary = JSON.parse(String(r.stdout).trim().split(/\r?\n/).filter((l) => l.startsWith('MCP_VERIFY_SUMMARY ')).pop().slice('MCP_VERIFY_SUMMARY '.length));
    assert.equal(summary.ok, true, JSON.stringify(summary.checks));
    assert.equal(summary.mode, 'full-fake-worker');
    for (const k of ['initializeOk', 'pingOk', 'hasAllRequiredTools', 'everyToolHasInputSchema', 'listScenesSopsOk', 'resourcesListOk', 'resourcesReadOk', 'noScopeRejected', 'ambiguousScopeRejected', 'redoMissingReasonRejected', 'runJobOk', 'statusOk', 'optimisticLockRejectsStale', 'redoOk', 'redoReviewLogOk', 'exportOk']) {
      assert.equal(summary.checks[k], true, 'MCP check 未通过：' + k);
    }
    assert.ok(fs.existsSync(path.join(out, 'mcp-stdio-transcript.jsonl')));
    assert.ok(fs.readFileSync(path.join(out, 'mcp-stdio-transcript.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).length > 10);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('一键接入 setup：输出 Claude/Codex/Cursor 可复制配置并支持 --write（不改全局配置）', () => {
  const tmp = tmpRoot();
  try {
    const setup = path.join(ROOT, 'scripts', 'zaowu-setup.cjs');
    const run = (args) => spawnSync(process.execPath, [setup, ...args], { encoding: 'utf8', timeout: 30000, windowsHide: true });
    const claude = run(['--host', 'claude']); assert.equal(claude.status, 0); const cj = JSON.parse(claude.stdout);
    assert.equal(cj.ok, true); assert.ok(cj.snippet.includes('mcpServers')); assert.ok(cj.snippet.includes('bin') && cj.snippet.includes('zaowu-mcp.cjs'));
    const codex = run(['--host', 'codex']); assert.equal(codex.status, 0); assert.ok(JSON.parse(codex.stdout).snippet.includes('codex mcp add zaowu'));
    const cursor = run(['--host', 'cursor']); assert.equal(cursor.status, 0); assert.equal(JSON.parse(cursor.stdout).target, '.cursor/mcp.json');
    const w = run(['--host', 'claude', '--write', '--out-dir', tmp]); assert.equal(w.status, 0);
    const file = path.join(tmp, '.mcp.json'); assert.ok(fs.existsSync(file));
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8')); assert.ok(cfg.mcpServers.zaowu.args[0].endsWith(path.join('bin', 'zaowu-mcp.cjs')));
    const again = run(['--host', 'claude', '--write', '--out-dir', tmp]); assert.equal(again.status, 2); assert.equal(JSON.parse(again.stderr).code, 'CONFIG_EXISTS');
    assert.ok(fs.existsSync(path.join(ROOT, 'mcp', 'zaowu.mcp.example.json')));
    assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'mcp-setup.md')));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('ComfyUI 标准 API 适配：断线保留已完成镜头、重连只补失败镜；A/B 选优与撤销不改其他镜头指纹', async () => {
  const tmp = tmpRoot();
  const mock = createMockComfyServer({ port: 0, failShots: [3] });
  const { url } = await mock.listen();
  try {
    // 契约
    const wf = comfy.buildShotWorkflow({ sceneId: 'training', brand: '澄明设备', title: '退货处理流程', lines: ['l1', 'l2'] }, 2, 777);
    assert.equal(wf['3'].class_type, 'KSampler'); assert.equal(wf['3'].inputs.seed, 777); assert.equal(wf['4'].class_type, 'CheckpointLoaderSimple');
    assert.equal(wf['5'].inputs.width, 1920); assert.equal(wf['5'].inputs.height, 1080); assert.ok(wf['6'].inputs.text.includes('SHOT-2')); assert.equal(wf['9'].class_type, 'SaveImage');
    // 第一次：镜 3 模拟断线
    const d1 = path.join(tmp, 'comfy');
    const first = await comfy.runComfyShots({ outDir: d1, url, shots: [1, 2, 3], row: { sceneId: 'training', brand: '澄明设备', title: '退货处理流程' }, pollMs: 5, timeoutMs: 4000 });
    assert.equal(first.ok, false); assert.deepEqual(first.done, [1, 2]); assert.deepEqual(first.requested, [1, 2, 3]); assert.deepEqual(first.reused, []);
    assert.equal(first.failed.length, 1); assert.equal(first.failed[0].shotNo, 3); assert.equal(first.failed[0].code, 'COMFY_HTTP_503');
    const sha1 = first.shotHashes['1']; const sha2 = first.shotHashes['2']; assert.ok(sha1 && sha2);
    assert.ok(fs.existsSync(comfy.comfyLedgerPath(d1)));
    const submitsBefore = mock.requests.filter((x) => x.event === 'submit').length; assert.equal(submitsBefore, 2, '镜 3 断线不应被记为已完成');
    // 重连（服务恢复）→ 只请求失败镜 3
    mock.setFailShots([]);
    const second = await comfy.runComfyShots({ outDir: d1, url, shots: [1, 2, 3], row: { sceneId: 'training' }, pollMs: 5, timeoutMs: 4000 });
    assert.equal(second.ok, true); assert.deepEqual(second.requested, [3], '重连后只补失败镜 3'); assert.deepEqual(second.reused, [1, 2], '已完成镜 1/2 复用不重发');
    assert.equal(second.shotHashes['1'], sha1); assert.equal(second.shotHashes['2'], sha2); assert.ok(second.shotHashes['3']);
    assert.equal(mock.requests.filter((x) => x.event === 'submit').length, 3, '镜 1/2 不得被再次提交');
    assert.equal(mock.requests.filter((x) => x.event === 'submit' && x.shot === 3).length, 1);
    assert.equal(mock.requests.filter((x) => x.event === 'fail').length, 1);

    // A/B 抽卡：镜 1、镜 2 各两版；选择/撤销只改指针，未改动镜头素材指纹不变
    const abDir = path.join(tmp, 'ab');
    const g1 = await comfy.abGenerate({ outDir: abDir, url, shotNo: 1, versions: 2, row: { sceneId: 'training' }, pollMs: 5, timeoutMs: 4000 });
    assert.equal(g1.ok, true); assert.equal(g1.versions.length, 2); assert.notEqual(g1.versions[0].sha256, g1.versions[1].sha256);
    const g2 = await comfy.abGenerate({ outDir: abDir, url, shotNo: 2, versions: 2, row: { sceneId: 'training' }, pollMs: 5, timeoutMs: 4000 });
    assert.equal(g2.ok, true);
    const l0 = JSON.parse(fs.readFileSync(comfy.abLedgerPath(abDir), 'utf8'));
    const shot2Before = l0.shots['2'].versions.map((v) => `${v.version}:${v.sha256}`).join(','); const shot2FileSha = crypto.createHash('sha256').update(fs.readFileSync(l0.shots['2'].versions[0].file)).digest('hex');
    assert.equal(shot2FileSha, l0.shots['2'].versions[0].sha256);
    const sel1 = comfy.abSelect({ outDir: abDir, shotNo: 1, version: 'v1' }); assert.equal(sel1.ok, true); assert.equal(sel1.selected, 'v1');
    const sel2 = comfy.abSelect({ outDir: abDir, shotNo: 1, version: 'v2' }); assert.equal(sel2.ok, true); assert.equal(sel2.selected, 'v2');
    assert.equal(sel2.othersUnchanged, true, '选择不应改动其它镜头素材指纹'); assert.equal(sel2.versionsUnchanged, true, '选择不应改动任何版本文件指纹');
    const undo = comfy.abUndo({ outDir: abDir, shotNo: 1 }); assert.equal(undo.ok, true); assert.equal(undo.selected, 'v1'); assert.equal(undo.othersUnchanged, true); assert.equal(undo.versionsUnchanged, true);
    const sel3 = comfy.abSelect({ outDir: abDir, shotNo: 1, version: 'v2' }); assert.equal(sel3.selected, 'v2');
    const l1 = JSON.parse(fs.readFileSync(comfy.abLedgerPath(abDir), 'utf8'));
    assert.equal(l1.shots['1'].selected, 'v2'); assert.equal(l1.shots['2'].versions.map((v) => `${v.version}:${v.sha256}`).join(','), shot2Before);
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(l1.shots['2'].versions[0].file)).digest('hex'), shot2FileSha);
    assert.ok(fs.existsSync(path.join(abDir, 'ab-compare.html')));
    const undoEmpty = comfy.abUndo({ outDir: abDir, shotNo: 1 }); assert.equal(undoEmpty.ok, true); // 撤销回 v1（栈中尚有 v1 之前记录）
  } finally { await mock.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('产品 redoShot 兼容 reason 参数：带理由写入审校账本，不传时保持旧文案', async () => {
  const { createSandboxService } = require('../electron/services/sandbox-service.cjs');
  const tmp = tmpRoot();
  try {
    const ttsCalls = [];
    const ttsEngine = { synthesizeShotAudio: async ({ shot, index, outDir }) => { ttsCalls.push({ index, narration: shot.narration }); fs.mkdirSync(outDir, { recursive: true }); const p = path.join(outDir, `audio-0${index + 1}.wav`); fs.writeFileSync(p, Buffer.from('RIFF-fake-' + index + shot.narration)); return { ok: true, audioPath: p, durationSec: 2.4, text: shot.narration, engineUsed: 'fake-local-voice', voiceId: 'fake' }; } };
    const frameRenderer = { renderSceneFrames: async ({ sceneId, inputs, outDir, onlyShotNos }) => { fs.mkdirSync(outDir, { recursive: true }); const list = onlyShotNos && onlyShotNos.length ? onlyShotNos : [1, 2, 3, 4, 5, 6]; const frames = list.map((n) => { const p = path.join(outDir, `scene-${sceneId}-shot-0${n}.png`); const buf = Buffer.from(`PNG-${sceneId}-${n}-${inputs.brand}-${(inputs.lines || [])[n - 1] || ''}-${Date.now()}-${Math.random()}`); fs.writeFileSync(p, buf); return { shotNo: n, path: p, bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), width: 1920, height: 1080, htmlSha256: 'h', maxFgBottom: 700, footer: { top: 1010, bottom: 1034 } }; }); return { ok: true, sceneId, frames, elapsedMs: 1 }; } };
    const ffmpegComposer = { composeFilm: async (payload) => { fs.mkdirSync(payload.outDir, { recursive: true }); const mp4Path = path.join(payload.outDir, 'video-1080p.mp4'); fs.writeFileSync(mp4Path, Buffer.from('MP4-' + Date.now() + Math.random())); return { ok: true, mp4Path, vttPath: path.join(payload.outDir, 'v.vtt'), srtPath: path.join(payload.outDir, 's.srt'), callSheetPath: path.join(payload.outDir, 'c.html'), totalDurationSec: 16.8, width: 1920, height: 1080, audioMode: 'narration', fastLane: true, subtitleMode: 'per_shot_burn', motionMode: 'kenburns_push_1.04_bottom_anchor' }; } };
    const svc = createSandboxService({ getFfmpegInfo: () => ({ ok: true, ffmpegPath: path.join(tmp, 'ffmpeg.exe'), ffprobePath: path.join(tmp, 'ffprobe.exe') }), templatesDir: path.join(ROOT, 'workflows'), framesDir: path.join(ROOT, 'electron', 'assets', 'sandbox'), ttsEngine, ffmpegComposer, frameRenderer, applyVoiceCharacter: async ({ shot, res }) => ({ engineUsed: 'windows-sapi-zh', voiceId: `windows-sapi-zh:${shot.speakerId === 'b' ? 'role-b-low' : 'role-a-clear'}`, durationSec: Number(res.durationSec) || 2.4 }), getOutputBaseDir: () => tmp });
    const first = await svc.quickCompose({ sceneId: 'ecommerce', inputs: { brand: '青禾', title: '晨露修护精华', spec: '350 毫升', lines: [] } });
    assert.equal(first.ok, true, first.error);
    const runId = first.state.runId;
    const withReason = await svc.redoShot({ runId, shotNo: 3, line: '青禾晨露修护精华，350 毫升日常装，轻盈好吸收，早晚都安心。', reason: '第 3 镜卖点句与新版卖点卡不一致' });
    assert.equal(withReason.ok, true, withReason.error);
    const reject1 = withReason.state.reviewLog.find((r) => r.decision === 'reject' && r.targetNodeId === 'shot_3');
    assert.ok(reject1.note.includes('驳回理由：第 3 镜卖点句与新版卖点卡不一致')); assert.equal(reject1.rejectReason, '第 3 镜卖点句与新版卖点卡不一致');
    const noReason = await svc.redoShot({ runId, shotNo: 4, line: '低温萃取保留植物活性，每一批经过十二道品控检验。' });
    assert.equal(noReason.ok, true, noReason.error);
    const reject2 = noReason.state.reviewLog.filter((r) => r.decision === 'reject').pop();
    assert.ok(!reject2.note.includes('驳回理由：'), '不传 reason 时保持旧文案'); assert.equal(reject2.rejectReason, '');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('CLI A/B 回灌主片：ab-select v1/v2 --apply、独立 ab-apply、ab-undo --apply 回退 v1、守卫与导出（fake worker + mock ComfyUI）', async () => {
  const tmp = tmpRoot();
  const mock = await spawnMockComfy(path.join(tmp, 'mock.log'));
  try {
    const out = path.join(tmp, 'ab-flow');
    const row = { id: 'ab-1', scene: 'ecommerce', brand: '青禾', title: '晨露修护精华', spec: '350 毫升' };
    const c = runCli(['compose', '--out', out, '--row-json', JSON.stringify(row), '--json']);
    assert.equal(c.status, 0, c.stderr); assert.equal(c.json.ok, true);
    const beforeSha = c.json.row.videoSha256; const beforeFrames = c.json.row.framesFingerprints.slice(); const beforeWavs = c.json.row.wavFingerprints.slice();
    assert.equal(c.json.row.reviewLog.length, 1);
    // 单镜抽卡两版：真实 640×360 PNG 且两版指纹不同
    const g = runCli(['ab-generate', '--out', out, '--url', mock.url, '--shot', '2', '--versions', '2', '--json']);
    assert.equal(g.status, 0, g.stderr); assert.equal(g.json.ok, true); assert.equal(g.json.versions.length, 2);
    const [gv1, gv2] = g.json.versions; assert.notEqual(gv1.sha256, gv2.sha256);
    for (const v of g.json.versions) {
      const b = fs.readFileSync(v.file);
      assert.equal(b[0], 0x89); assert.equal(b[1], 0x50); assert.equal(b.readUInt32BE(16), 640); assert.equal(b.readUInt32BE(20), 360); assert.ok(b.length > 5000);
    }
    // --force + --seed-base 重新生成新素材：两版指纹都变化
    const gf = runCli(['ab-generate', '--out', out, '--url', mock.url, '--shot', '2', '--versions', '2', '--force', '--seed-base', '500', '--json']);
    assert.equal(gf.status, 0, gf.stderr); const newV2 = gf.json.versions.find((v) => v.version === 'v2'); assert.notEqual(newV2.sha256, gv2.sha256);
    // 守卫：缺理由 / 缺锁 / 错锁不修改账本与主片
    const noReason = runCli(['ab-select', '--out', out, '--shot', '2', '--version', 'v2', '--apply', '--row', 'ab-1', '--if-sha', beforeSha, '--json']);
    assert.equal(noReason.status, 2); assert.equal(noReason.json.code, 'REASON_REQUIRED');
    const noLock = runCli(['ab-select', '--out', out, '--shot', '2', '--version', 'v2', '--apply', '--row', 'ab-1', '--reason', '缺锁', '--json']);
    assert.equal(noLock.status, 2); assert.equal(noLock.json.code, 'LOCK_REQUIRED');
    const badLock = runCli(['ab-select', '--out', out, '--shot', '2', '--version', 'v2', '--apply', '--row', 'ab-1', '--reason', '错锁', '--if-sha', 'f'.repeat(64), '--json']);
    assert.equal(badLock.status, 3); assert.equal(badLock.json.code, 'LOCK_CONFLICT'); assert.equal(badLock.json.currentVideoSha256, beforeSha);
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'ab-ledger.json'), 'utf8')).shots['2'].selected, '', '乐观锁冲突不得改动 A/B 指针');
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'row-result.json'), 'utf8')).videoSha256, beforeSha);
    const noSel = runCli(['ab-apply', '--out', out, '--row', 'ab-1', '--shot', '2', '--reason', '未选中', '--if-sha', beforeSha, '--json']);
    assert.equal(noSel.status, 2); assert.equal(noSel.json.code, 'NO_SELECTION');
    const applyNoLock = runCli(['ab-apply', '--out', out, '--row', 'ab-1', '--shot', '2', '--reason', '缺锁', '--json']);
    assert.equal(applyNoLock.status, 2); assert.equal(applyNoLock.json.code, 'LOCK_REQUIRED');
    const undoNoReason = runCli(['ab-undo', '--out', out, '--shot', '2', '--apply', '--row', 'ab-1', '--if-sha', beforeSha, '--json']);
    assert.equal(undoNoReason.status, 2); assert.equal(undoNoReason.json.code, 'REASON_REQUIRED');
    // 只 select 不带 --apply：只改指针不改主片（兼容旧行为）
    const selOnly = runCli(['ab-select', '--out', out, '--shot', '2', '--version', 'v1', '--json']);
    assert.equal(selOnly.status, 0); assert.equal(selOnly.json.selected, 'v1');
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'row-result.json'), 'utf8')).videoSha256, beforeSha);
    // 独立 ab-apply 回灌 v1（基线）
    const ap1 = runCli(['ab-apply', '--out', out, '--row', 'ab-1', '--shot', '2', '--reason', '先回灌 v1 基线', '--if-sha', beforeSha, '--json']);
    assert.equal(ap1.status, 0, ap1.stderr); assert.equal(ap1.json.ok, true); assert.equal(ap1.json.action, 'ab-apply'); assert.equal(ap1.json.version, 'v1');
    assert.notEqual(ap1.json.after.videoSha256, beforeSha);
    assert.equal(ap1.json.othersWavsUnchanged, true); assert.equal(ap1.json.othersFramesUnchanged, true); assert.equal(ap1.json.targetFrameChanged, true);
    assert.equal(ap1.json.shotAsset.frameForeground.ok, true); assert.equal(ap1.json.shotAsset.ttsCallsDelta, 0); assert.equal(ap1.json.shotAsset.reusedShots, 5);
    const v1VideoSha = ap1.json.after.videoSha256; const v1FrameSha = ap1.json.after.framesFingerprints[1].sha256; const v1FramePath = ap1.json.after.framesFingerprints[1].path;
    assert.notEqual(v1FrameSha, beforeFrames[1].sha256);
    assert.equal(ap1.json.reviewLog.length, 3); assert.equal(ap1.json.reviewLog[1].decision, 'reject'); assert.equal(ap1.json.reviewLog[1].targetNodeId, 'shot_2'); assert.ok(ap1.json.reviewLog[1].note.includes('驳回理由：先回灌 v1 基线')); assert.equal(ap1.json.reviewLog[2].decision, 'approve');
    // ab-select v2 --apply（选新生成的 v2 素材回灌）
    const s2 = runCli(['ab-select', '--out', out, '--shot', '2', '--version', 'v2', '--apply', '--row', 'ab-1', '--reason', '换用重新生成的 v2', '--if-sha', v1VideoSha, '--json']);
    assert.equal(s2.status, 0, s2.stderr); assert.equal(s2.json.ok, true); assert.equal(s2.json.selected, 'v2'); assert.equal(s2.json.applied.version, 'v2');
    assert.equal(s2.json.applied.shotAsset.assetSha256, newV2.sha256);
    assert.equal(s2.json.othersWavsUnchanged, true); assert.equal(s2.json.othersFramesUnchanged, true); assert.equal(s2.json.targetFrameChanged, true);
    const v2FrameSha = s2.json.after.framesFingerprints[1].sha256; assert.notEqual(v2FrameSha, v1FrameSha);
    const v2VideoSha = s2.json.after.videoSha256; assert.notEqual(v2VideoSha, v1VideoSha);
    assert.equal(s2.json.reviewLog.length, 5); assert.ok(s2.json.reviewLog[3].note.includes('驳回理由：换用重新生成的 v2'));
    // ab-undo --apply 回退 v1：目标镜帧 SHA 与路径恢复为 v1
    const u = runCli(['ab-undo', '--out', out, '--shot', '2', '--apply', '--row', 'ab-1', '--reason', 'v2 偏亮回退 v1', '--if-sha', v2VideoSha, '--json']);
    assert.equal(u.status, 0, u.stderr); assert.equal(u.json.ok, true); assert.equal(u.json.selected, 'v1'); assert.equal(u.json.undo.selected, 'v1'); assert.equal(u.json.action, 'ab-undo');
    assert.notEqual(u.json.after.videoSha256, v2VideoSha); assert.equal(u.json.othersWavsUnchanged, true); assert.equal(u.json.othersFramesUnchanged, true);
    assert.equal(u.json.after.framesFingerprints[1].sha256, v1FrameSha, '回退后目标镜帧 SHA 必须恢复为 v1 帧');
    assert.equal(u.json.after.framesFingerprints[1].assetVersion, 'v1'); assert.equal(u.json.after.framesFingerprints[1].path, v1FramePath);
    assert.equal(u.json.reviewLog.length, 7); assert.equal(u.json.reviewLog[5].decision, 'reject'); assert.equal(u.json.reviewLog[5].targetNodeId, 'shot_2'); assert.ok(u.json.reviewLog[5].note.includes('驳回理由：v2 偏亮回退 v1')); assert.equal(u.json.reviewLog[6].decision, 'approve');
    for (let i = 0; i < 6; i += 1) { if (i === 1) continue; assert.equal(u.json.after.framesFingerprints[i].sha256, beforeFrames[i].sha256); assert.equal(u.json.after.wavFingerprints[i].sha256, beforeWavs[i].sha256); }
    // 导出一致
    const ex = runCli(['export', '--out', out, '--row', 'ab-1', '--json']);
    assert.equal(ex.status, 0, ex.stderr); assert.equal(ex.json.ok, true); assert.equal(ex.json.verify.ok, true); assert.equal(ex.json.verify.checkedCount, ex.json.verify.totalFilesExcludingChecksums);
    assert.equal(ex.json.zipSha256, u.json.after.zipSha256); assert.equal(ex.json.reviewSummary.total, 7); assert.equal(ex.json.reviewSummary.rejects, 3); assert.equal(ex.json.reviewSummary.approves, 4); assert.equal(ex.json.reviewSummary.lastDecision, 'approve');
    const rowFile = JSON.parse(fs.readFileSync(path.join(out, 'rows', 'ab-1', 'row-result.json'), 'utf8'));
    assert.equal(rowFile.assetHistory.length, 3); assert.deepEqual(rowFile.assetHistory.map((h) => [h.action, h.version]), [['ab-apply', 'v1'], ['ab-apply', 'v2'], ['ab-undo', 'v1']]);
    assert.equal(rowFile.videoSha256, u.json.after.videoSha256);
    assert.ok(fs.existsSync(v1FramePath));
  } finally { await stopMockComfy(mock); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('MCP stdio A/B 回灌工具链（fake worker）：9 工具、作用域/理由/乐观锁守卫、生成→回灌 v1→v2→撤销回退→导出全通', () => {
  const tmp = tmpRoot();
  try {
    const out = path.join(tmp, 'mcp-ab');
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'mcp-ab-verify.cjs'), '--out', out, '--worker', FAKE, '--scene', 'ecommerce', '--shot', '2'], { encoding: 'utf8', timeout: 180000, windowsHide: true });
    assert.equal(r.status, 0, r.stderr + '\n' + String(r.stdout).slice(-1200));
    const line = String(r.stdout).trim().split(/\r?\n/).filter((l) => l.startsWith('MCP_AB_VERIFY_SUMMARY ')).pop();
    const summary = JSON.parse(line.slice('MCP_AB_VERIFY_SUMMARY '.length));
    assert.equal(summary.ok, true, JSON.stringify(summary.checks));
    assert.equal(summary.mode, 'full-fake-worker'); assert.ok(summary.checks.toolsCount >= 40, 'MCP 工具总数应扩展至 40+，实际=' + summary.checks.toolsCount);
    for (const k of ['initializeOk', 'pingOk', 'hasAllRequiredTools', 'everyToolHasInputSchema', 'abSelectScopeRejected', 'abSelectMissingReasonRejected', 'abSelectMissingLockRejected', 'abUndoScopeRejected', 'abUndoMissingReasonRejected', 'abUndoMissingLockRejected', 'runJobOk', 'abGenerateOk', 'selectLockRejectsStale', 'lockConflictNoMutation', 'abSelectV1Ok', 'abSelectV1ReviewLog', 'abSelectV2Ok', 'abSelectV2ReviewLog', 'undoLockRejectsStale', 'abUndoOk', 'abUndoReviewLog', 'exportOk', 'exportReviewSummary', 'exportZipShaMatchesUndo']) {
      assert.equal(summary.checks[k], true, 'MCP A/B check 未通过：' + k);
    }
    assert.ok(summary.transcriptEvents > 20);
    assert.ok(fs.existsSync(path.join(out, 'mcp-stdio-transcript.jsonl')));
    assert.ok(fs.readFileSync(path.join(out, 'mcp-stdio-transcript.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).length > 20);
    assert.ok(fs.existsSync(path.join(out, 'mcp-ab-verify-summary.json')));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('sandbox-service.applyShotAsset：只重渲染目标镜并复用 5 镜帧与 6 镜 WAV、审校留痕、素材 SHA 校验、前景空白失败不写 state、预览场景不支持', async () => {
  const { createSandboxService } = require('../electron/services/sandbox-service.cjs');
  const tmp = tmpRoot();
  try {
    const ttsCalls = []; const renderCalls = []; const composeCalls = []; let failNextAssetRender = false;
    const ttsEngine = { synthesizeShotAudio: async ({ shot, index, outDir }) => { ttsCalls.push(index); fs.mkdirSync(outDir, { recursive: true }); const p = path.join(outDir, `audio-0${index + 1}.wav`); fs.writeFileSync(p, Buffer.from('RIFF-fake-' + index + shot.narration)); return { ok: true, audioPath: p, durationSec: 2.4, text: shot.narration, engineUsed: 'fake-local-voice', voiceId: 'fake' }; } };
    const frameRenderer = { renderSceneFrames: async ({ sceneId, inputs, outDir, onlyShotNos, shotAssets, fileSuffix }) => {
      renderCalls.push({ sceneId, outDir, onlyShotNos: onlyShotNos || null, shotAssets: shotAssets || null, fileSuffix: fileSuffix || '' });
      if (failNextAssetRender && shotAssets && Object.keys(shotAssets).length) { failNextAssetRender = false; const err = new Error('第 2 镜连续 3 次前景空白（测试注入）'); err.code = 'FRAME_FOREGROUND_EMPTY'; throw err; }
      fs.mkdirSync(outDir, { recursive: true });
      const list = onlyShotNos && onlyShotNos.length ? onlyShotNos : [1, 2, 3, 4, 5, 6];
      const frames = list.map((n) => {
        const asset = shotAssets && (shotAssets[n] || shotAssets[String(n)]);
        const p = path.join(outDir, `scene-${sceneId}-shot-0${n}${fileSuffix || ''}.png`);
        const buf = Buffer.from(`PNG-${sceneId}-${n}-${asset ? asset.sha256 : 'base'}-${(inputs.lines || [])[n - 1] || ''}`);
        fs.writeFileSync(p, buf);
        return { shotNo: n, path: p, bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), width: 1920, height: 1080, htmlSha256: 'h', maxFgBottom: 700, footer: { top: 1010, bottom: 1034 }, foreground: { ok: true, lumaStd: 42, colorBuckets: 300 }, foregroundAttempts: 1, asset: asset ? { version: asset.version, sha256: asset.sha256 } : null };
      });
      return { ok: true, sceneId, frames, elapsedMs: 1 };
    } };
    const ffmpegComposer = { composeFilm: async (payload) => { composeCalls.push(payload); fs.mkdirSync(payload.outDir, { recursive: true }); const mp4Path = path.join(payload.outDir, 'video-1080p.mp4'); fs.writeFileSync(mp4Path, Buffer.from('MP4|' + payload.visualFrames.map((f) => f.path).join('|'))); return { ok: true, mp4Path, vttPath: path.join(payload.outDir, 'v.vtt'), srtPath: path.join(payload.outDir, 's.srt'), callSheetPath: path.join(payload.outDir, 'c.html'), totalDurationSec: 16.8, width: 1920, height: 1080, audioMode: 'narration', fastLane: true, subtitleMode: 'per_shot_burn', motionMode: 'kenburns_push_1.04_bottom_anchor' }; } };
    const svc = createSandboxService({ getFfmpegInfo: () => ({ ok: true, ffmpegPath: path.join(tmp, 'ffmpeg.exe'), ffprobePath: path.join(tmp, 'ffprobe.exe') }), templatesDir: path.join(ROOT, 'workflows'), framesDir: path.join(ROOT, 'electron', 'assets', 'sandbox'), sceneFramesDir: path.join(ROOT, 'electron', 'assets', 'scenes'), ttsEngine, ffmpegComposer, frameRenderer, getOutputBaseDir: () => tmp });
    const first = await svc.quickCompose({ sceneId: 'ecommerce', inputs: { brand: '青禾', title: '晨露修护精华', spec: '350 毫升', lines: [] } });
    assert.equal(first.ok, true, first.error);
    const runId = first.state.runId;
    assert.equal(renderCalls.length, 1); assert.equal(ttsCalls.length, 6); assert.equal(composeCalls.length, 1);
    const orig = svc.get({ runId }).state;
    const origFrames = orig.frames.dynamicFrames.map((f) => ({ path: f.path, sha256: f.sha256, baseSha256: f.baseSha256 }));
    const origWavs = orig.voice.tracks.map((t) => ({ path: t.audioPath, sha: crypto.createHash('sha256').update(fs.readFileSync(t.audioPath)).digest('hex') }));
    assert.equal(orig.reviewLog.length, 1); assert.equal(origFrames[1].baseSha256, origFrames[1].sha256);
    const assetBuf = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(64, 7)]);
    const assetSha = crypto.createHash('sha256').update(assetBuf).digest('hex');
    const assetFile = path.join(tmp, 'asset-v2.png'); fs.writeFileSync(assetFile, assetBuf);
    const badSha = await svc.applyShotAsset({ runId, shotNo: 2, assetPath: assetFile, assetSha256: '0'.repeat(64), version: 'v2', reason: '错 SHA' });
    assert.equal(badSha.ok, false); assert.equal(badSha.code, 'ASSET_SHA_MISMATCH');
    const notImg = path.join(tmp, 'not-img.bin'); fs.writeFileSync(notImg, Buffer.from('this is not an image at all, just text bytes'));
    const badImg = await svc.applyShotAsset({ runId, shotNo: 2, assetPath: notImg, assetSha256: crypto.createHash('sha256').update(fs.readFileSync(notImg)).digest('hex'), version: 'v2', reason: '非图片' });
    assert.equal(badImg.ok, false); assert.equal(badImg.code, 'ASSET_INVALID');
    const noReason = await svc.applyShotAsset({ runId, shotNo: 2, assetPath: assetFile, assetSha256: assetSha, version: 'v2', reason: '  ' });
    assert.equal(noReason.ok, false); assert.equal(noReason.code, 'REASON_REQUIRED');
    assert.equal(svc.get({ runId }).state.reviewLog.length, 1, '失败校验不得写入审校账本');
    // 正常回灌 v2
    const ap = await svc.applyShotAsset({ runId, shotNo: 2, assetPath: assetFile, assetSha256: assetSha, version: 'v2', label: 'ComfyUI · v2', reason: '第 2 镜换用 v2 素材', action: 'ab-apply' });
    assert.equal(ap.ok, true, ap.error);
    assert.ok(ap.apply.framePath.includes('-asset-v2.png')); assert.equal(ap.apply.ttsCallsDelta, 0); assert.equal(ap.apply.reusedShots, 5); assert.equal(ap.apply.frameForeground.ok, true);
    const call2 = renderCalls[1]; assert.deepEqual(call2.onlyShotNos, [2]); assert.equal(call2.fileSuffix, '-asset-v2'); assert.equal(call2.shotAssets[2].sha256, assetSha); assert.ok(call2.shotAssets[2].dataUrl.startsWith('data:image/png;base64,'));
    assert.equal(ttsCalls.length, 6, '素材回灌不得重新调用 TTS'); assert.equal(composeCalls.length, 2);
    const vf = composeCalls[1].visualFrames; assert.equal(vf.length, 6); assert.ok(vf[1].path.includes('-asset-v2.png'));
    for (let i = 0; i < 6; i += 1) { if (i === 1) continue; assert.equal(vf[i].path, origFrames[i].path); }
    const st1 = svc.get({ runId }).state;
    assert.equal(st1.frames.dynamicFrames[1].assetVersion, 'v2'); assert.equal(st1.frames.dynamicFrames[1].assetSha256, assetSha); assert.equal(st1.frames.dynamicFrames[1].baseSha256, origFrames[1].sha256);
    for (let i = 0; i < 6; i += 1) { if (i === 1) continue; assert.equal(st1.frames.dynamicFrames[i].sha256, origFrames[i].sha256); }
    assert.equal(st1.reviewLog.length, 3); assert.equal(st1.reviewLog[1].decision, 'reject'); assert.equal(st1.reviewLog[1].targetNodeId, 'shot_2'); assert.ok(st1.reviewLog[1].note.includes('驳回理由：第 2 镜换用 v2 素材')); assert.equal(st1.reviewLog[1].rejectReason, '第 2 镜换用 v2 素材'); assert.equal(st1.reviewLog[2].decision, 'approve');
    assert.equal(st1.shotAssetHistory.length, 1); assert.equal(st1.shotAssetHistory[0].version, 'v2'); assert.equal(st1.counters.ttsShotSynthCalls, 6);
    for (let i = 0; i < 6; i += 1) assert.equal(crypto.createHash('sha256').update(fs.readFileSync(origWavs[i].path)).digest('hex'), origWavs[i].sha);
    const mp4ShaV2 = crypto.createHash('sha256').update(fs.readFileSync(st1.compose.mp4Path)).digest('hex');
    // 前景空白失败：不写 state、不改审校、不重新合成
    failNextAssetRender = true;
    const blank = await svc.applyShotAsset({ runId, shotNo: 2, assetPath: assetFile, assetSha256: assetSha, version: 'v3', reason: '空白注入测试' });
    assert.equal(blank.ok, false); assert.equal(blank.code, 'FRAME_FOREGROUND_EMPTY');
    const st2 = svc.get({ runId }).state;
    assert.equal(st2.reviewLog.length, 3); assert.equal(st2.shotAssetHistory.length, 1); assert.equal(st2.frames.dynamicFrames[1].assetVersion, 'v2'); assert.equal(composeCalls.length, 2);
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(st2.compose.mp4Path)).digest('hex'), mp4ShaV2);
    // 回退 v1
    const back = await svc.applyShotAsset({ runId, shotNo: 2, assetPath: assetFile, assetSha256: assetSha, version: 'v1', label: 'ComfyUI · v1', reason: '撤销回退 v1', action: 'ab-undo' });
    assert.equal(back.ok, true, back.error); assert.ok(back.apply.framePath.includes('-asset-v1.png')); assert.equal(back.apply.action, 'ab-undo');
    const st3 = svc.get({ runId }).state; assert.equal(st3.frames.dynamicFrames[1].assetVersion, 'v1'); assert.equal(st3.reviewLog.length, 5); assert.equal(st3.shotAssetHistory.length, 2);
    // 预览静态场景不支持素材回灌（企业培训已升级为动态版式，改用文章场景）
    const pre = await svc.quickCompose({ sceneId: 'article', inputs: { brand: '城市观察笔记', title: '一份关于睡眠的真相清单' } });
    assert.equal(pre.ok, true, pre.error);
    const preApply = await svc.applyShotAsset({ runId: pre.state.runId, shotNo: 2, assetPath: assetFile, assetSha256: assetSha, version: 'v2', reason: '预览场景测试' });
    assert.equal(preApply.ok, false); assert.equal(preApply.code, 'NOT_DYNAMIC_SCENE');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('导演技能包与文档洁净化：skills/zaowu-producer/SKILL.md 覆盖标准流程、setup 输出 skill 加载说明、仓库无内部工单号；像素对比纯函数与 mock 两版图案可辨', () => {
  const skillPath = path.join(ROOT, 'skills', 'zaowu-producer', 'SKILL.md');
  assert.ok(fs.existsSync(skillPath), '缺少 skills/zaowu-producer/SKILL.md');
  const skillText = fs.readFileSync(skillPath, 'utf8');
  assert.ok(skillText.startsWith('---\nname: zaowu-producer\ndescription:'), 'SKILL.md 需标准 frontmatter');
  for (const kw of ['zaowu_list_scenes_sops', 'zaowu_compliance_check', 'SCOPE_REQUIRED', 'csvPath', 'zaowu_status_fingerprints', 'zaowu_redo_shot', 'expectedSha256', 'zaowu_comfyui_run', 'zaowu_ab_generate', 'zaowu_ab_select', 'zaowu_ab_undo', 'zaowu_export_pack', 'checksums', 'FRAME_FOREGROUND_EMPTY', 'COMPLIANCE_BLOCKED']) {
    assert.ok(skillText.includes(kw), 'SKILL.md 缺少关键规程：' + kw);
  }
  const setup = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'zaowu-setup.cjs'), '--host', 'claude'], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  assert.equal(setup.status, 0);
  const sj = JSON.parse(setup.stdout);
  assert.equal(sj.skill.name, 'zaowu-producer'); assert.equal(sj.skill.exists, true); assert.equal(sj.skill.path, skillPath);
  assert.ok(sj.skill.howToLoad.claude && sj.skill.howToLoad.claude.length > 0); assert.ok(sj.note.includes('skills/zaowu-producer/SKILL.md'));
  const docs = fs.readFileSync(path.join(ROOT, 'docs', 'mcp-setup.md'), 'utf8');
  for (const kw of ['加载导演技能包', 'zaowu_ab_generate', 'zaowu_ab_select', 'zaowu_ab_undo', 'zaowu_compliance_check', 'compliance-report.json', 'ab-apply', 'LOCK_CONFLICT', 'COMPLIANCE_BLOCKED']) assert.ok(docs.includes(kw), 'docs/mcp-setup.md 缺少内容：' + kw);
  // 仓库关键目录不得残留内部工单号字样（拼接关键字避免测试自身命中）
  const forbidden = ['ZW-' + 'P1-', 'ZW-' + 'M1-', 'HEADLESS' + '-COMFY', 'VERTICAL' + '-3PACK', 'PSA' + '-EXP'];
  const scanRoots = ['docs', 'skills', 'mcp', 'bin', 'shared', 'scripts', 'test', path.join('electron', 'workers'), path.join('src', 'styles')];
  const textExt = /\.(cjs|js|jsx|mjs|json|md|html|css|toml|yml|yaml|txt)$/i;
  const hits = [];
  const scanFile = (file, rel) => {
    if (!textExt.test(rel)) return;
    const text = fs.readFileSync(file, 'utf8');
    for (const k of forbidden) if (text.includes(k)) hits.push(`${rel} :: ${k}`);
  };
  for (const r of scanRoots) {
    const dir = path.join(ROOT, r);
    if (!fs.existsSync(dir)) continue;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) { for (const f of fs.readdirSync(full)) { if (fs.statSync(path.join(full, f)).isFile()) scanFile(path.join(full, f), path.join(r, ent.name, f)); } } else if (ent.isFile()) scanFile(full, path.join(r, ent.name));
    }
  }
  for (const rootFile of ['README.md', 'README.en.md', 'package.json', 'docs/mcp-setup.md']) { const f = path.join(ROOT, rootFile); if (fs.existsSync(f)) scanFile(f, rootFile); }
  assert.deepEqual(hits, [], '发现内部工单号残留：' + hits.join('; '));
  // mock ComfyUI 两版图案：真实 640×360 PNG 且字节/像素显著不同
  const { makeMockShotPng } = require('../scripts/mock-comfyui-server.cjs');
  const pa = makeMockShotPng({ shot: 2, seed: 2048 }); const pb = makeMockShotPng({ shot: 2, seed: 2085 });
  assert.equal(pa.readUInt32BE(16), 640); assert.equal(pa.readUInt32BE(20), 360); assert.ok(pa.length > 5000 && pb.length > 5000); assert.equal(pa.equals(pb), false);
  const { diffRgb24 } = require('../scripts/compare-frame-pixels.cjs');
  const w = 8; const h = 8; const a = Buffer.alloc(w * h * 3, 40); const b = Buffer.alloc(w * h * 3, 40);
  assert.equal(diffRgb24(a, b, w, h).identical, true);
  for (let i = 0; i < 4 * 3; i += 1) b[i] = 200;
  const d = diffRgb24(a, b, w, h);
  assert.equal(d.identical, false); assert.equal(d.changedPixels, 4); assert.equal(d.changedPixelRatio, Number((4 / 64).toFixed(6))); assert.ok(d.meanAbsDiff > 0 && d.maxAbsDiff === 160);
});
