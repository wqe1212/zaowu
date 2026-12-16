'use strict';
/**
 * ZW-P1-PRO-HEADLESS-COMFY 防回归测试：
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
const { spawnSync } = require('child_process');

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
