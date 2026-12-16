#!/usr/bin/env node
'use strict';
/**
 * 桌面工作台真机 E2E（真实 Electron 应用 + 私有 FFmpeg + CDP 驱动真实界面）：
 *   node scripts/desktop-compliance-e2e.cjs --out <evidenceDir> --ffmpeg-dir <binDir>
 * 验证：
 *   一屏式 6 场景画廊结构完好 → 进入电商场景主画布（6 镜台词区）
 *   → 第 2 镜输入违规极限词：即时标红 + 展示命中词条/类别/级别/建议替换词
 *   → 严格合规（strict）点合成被拦截：提示合规未通过、不产生任何 run/成片/账本
 *   → 点「一键采用建议词」：标红消失、合规摘要变绿
 *   → 正常合成 1080P 成片（约 45 秒）
 *   → 打开第 2 镜「替换该镜配图」面板：列出已有 A/B 版本（v1/v2），点选 A/B v1 + 填理由回灌并重新合成（只重渲染本镜，其余 5 镜与 6 镜配音复用）
 *   → 选本地 PNG（真实 <input type=file> + CDP DOM.setFileInputFiles）+ 填理由回灌并重新合成
 *   → 点「撤销恢复上一版」+ 填理由：恢复上一版 A/B v1 素材帧，成片 SHA 与此前 A/B v1 回灌成片完全一致
 *   → 一键导出离线验收包：ZIP 15 文件、checksums 14/14（独立复算）、含 compliance-report.json（pass）与 HTML 合规预检摘要
 * 证据：<out>/desktop-e2e-summary.json、<out>/screenshots/*.png、<out>/desktop-* 检查 JSON。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const JSZip = require('jszip');
const ROOT = path.resolve(__dirname, '..');
const { makeMockShotPng } = require('./mock-comfyui-server.cjs');
const { RULE_VERSION } = require('../shared/compliance-guard.cjs');

const args = {};
for (let i = 2; i < process.argv.length; i += 1) {
  const t = process.argv[i]; if (!t.startsWith('--')) continue;
  const eq = t.indexOf('=');
  if (eq > 0) args[t.slice(2, eq)] = t.slice(eq + 1);
  else if (process.argv[i + 1] !== undefined && !process.argv[i + 1].startsWith('--')) { args[t.slice(2)] = process.argv[i + 1]; i += 1; } else args[t.slice(2)] = true;
}
const OUT = path.resolve(String(args.out || ''));
const FF = path.resolve(String(args['ffmpeg-dir'] || args.ffmpegDir || ''));
if (!args.out || !FF) { console.error('用法：node scripts/desktop-compliance-e2e.cjs --out <evidenceDir> --ffmpeg-dir <binDir>'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const fileSha = (f) => sha256(fs.readFileSync(f));
const BAD_LINE2 = '全网最低价，根治干燥，100%有效！';
const EXPECTED_FIXED = '高性价比优选价，舒缓改善干燥，用户反馈良好！';

const summary = { startedAt: new Date().toISOString(), out: OUT, ffmpegDir: FF, checks: {}, steps: [], timings: {}, screenshots: [], evidence: {} };
const checks = summary.checks;
function assert(cond, msg) { if (!cond) { checks[msg] = false; throw new Error('ASSERT FAILED: ' + msg); } checks[msg] = true; }
function step(name, detail) { summary.steps.push({ at: new Date().toISOString(), name, ok: true, ...detail }); console.log('[DESKTOP-E2E]', name, JSON.stringify(detail || {})); }
function readJson(file, fallback = null) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const port = srv.address().port; srv.close(() => resolve(port)); });
  });
}
async function waitMainTarget(port, timeoutMs = 45000) {
  const start = Date.now(); let last = [];
  while (Date.now() - start < timeoutMs) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      last = list.map((t) => ({ type: t.type, url: String(t.url || '').slice(0, 120), title: t.title }));
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && /index\.html/i.test(String(t.url || '')));
      if (page) return page;
    } catch { /* 端口尚未就绪 */ }
    await sleep(300);
  }
  throw new Error('等待 Electron 主窗口 CDP 就绪超时：' + JSON.stringify(last));
}
function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let seq = 0; const pending = new Map(); const pageErrors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id); pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || 'CDP 错误')); else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      pageErrors.push(String(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || ''));
    }
  });
  const openPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 15000);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); });
    ws.addEventListener('error', (e) => { clearTimeout(timer); reject(e.error || new Error('CDP WebSocket 连接失败')); });
  });
  const send = (method, params = {}, timeoutMs = 30000) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(`CDP 命令超时（${timeoutMs}ms）：${method}`)); } }, timeoutMs);
    pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    try { ws.send(JSON.stringify({ id, method, params })); } catch (e) { clearTimeout(timer); pending.delete(id); reject(e); }
  });
  return openPromise.then(async () => {
    await send('Page.enable'); await send('Runtime.enable'); await send('DOM.enable');
    return {
      send, pageErrors,
      async eval(expr) {
        const res = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
        if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || '页面 JS 执行异常');
        return res.result ? res.result.value : undefined;
      },
      async waitFor(expr, timeout = 45000, label = '') {
        const start = Date.now();
        while (Date.now() - start < timeout) {
          try { const v = await this.eval(expr); if (v) return v; } catch { /* 页面切换中 */ }
          await sleep(220);
        }
        throw new Error(`等待条件超时${label ? `（${label}）` : ''}：${expr}`);
      },
      async scrollTo(selector) {
        try {
          await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (el) el.scrollIntoView({ block: 'center', inline: 'nearest' }); return Boolean(el); })()`);
          await sleep(320);
        } catch { /* ignore */ }
      },
      async shot(name, dir) {
        let data = '';
        try { data = (await send('Page.captureScreenshot', { format: 'png' }, 20000)).data; } catch { data = ''; }
        if (!data) { summary.screenshots.push(`(failed:${name})`); return ''; }
        const file = path.join(dir, `${name}.png`);
        fs.writeFileSync(file, Buffer.from(data, 'base64'));
        summary.screenshots.push(path.relative(OUT, file).replace(/\\/g, '/'));
        return file;
      },
      close() { try { ws.close(); } catch { /* ignore */ } },
    };
  });
}

/** 运行期读取 userData/outputs/offline-sandbox 下的状态文件。 */
function stateFileOf(userData, runId) { return path.join(userData, 'outputs', 'offline-sandbox', runId, 'sandbox-state.json'); }
function readState(userData, runId) { return readJson(stateFileOf(userData, runId)); }
async function inspectZip(zipPath) {
  const buf = fs.readFileSync(zipPath);
  const zip = await JSZip.loadAsync(buf);
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
  const lines = (await zip.file('checksums.txt').async('string')).split(/\r?\n/).filter(Boolean);
  const errors = []; const checked = [];
  for (const line of lines) {
    const m = /^([a-f0-9]{64})\s{2}(.+)$/i.exec(line.trim());
    if (!m) { errors.push('bad line'); continue; }
    const f = zip.file(m[2]);
    if (!f) { errors.push('missing ' + m[2]); continue; }
    checked.push(m[2]);
    if (sha256(await f.async('nodebuffer')) !== m[1].toLowerCase()) errors.push('mismatch ' + m[2]);
  }
  const unchecked = names.filter((n) => n !== 'checksums.txt' && !checked.includes(n));
  const report = zip.file('compliance-report.json') ? JSON.parse(await zip.file('compliance-report.json').async('string')) : null;
  const html = zip.file('acceptance-report.html') ? await zip.file('acceptance-report.html').async('string') : '';
  const shot2 = zip.file('final/shot-02.png') ? sha256(await zip.file('final/shot-02.png').async('nodebuffer')) : '';
  const video = zip.file('final/video-1080p.mp4') ? sha256(await zip.file('final/video-1080p.mp4').async('nodebuffer')) : '';
  return { zipPath, zipSha256: sha256(buf), zipBytes: buf.length, zipFiles: names.sort(), fileCount: names.length, checkedCount: checked.length, unchecked, errors, checksumsOk: errors.length === 0 && unchecked.length === 0 && checked.length === names.length - 1, complianceReport: report, htmlHasSection: html.includes('合规预检摘要'), htmlHasPass: html.includes('合规预检通过：未命中违禁词'), htmlHasWarn: html.includes('合规预检提示'), shot2Sha: shot2, videoSha: video };
}

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
  const shotsDir = path.join(OUT, 'screenshots'); fs.mkdirSync(shotsDir, { recursive: true });
  const userData = path.join(OUT, 'userData'); fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'zaowu-config.json'), JSON.stringify({ ffmpegPath: path.join(FF, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg') }, null, 2), 'utf8');
  fs.writeFileSync(path.join(OUT, 'ffmpeg-dir.txt'), FF + '\n', 'utf8');

  // 先准备「已有 A/B 版本」目录（真实 CLI + 本地 mock ComfyUI），供桌面面板列表使用
  const abSource = path.join(OUT, 'ab-source');
  let mockChild = null;
  const envCli = { ...process.env, ZAOWU_CLI_WORKER_TIMEOUT_MS: '600000' }; delete envCli.ZAOWU_CLI_WORKER; delete envCli.ELECTRON_RUN_AS_NODE;
  try {
    const mock = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'mock-comfyui-server.cjs'), '--port=0', `--log=${path.join(OUT, 'mock-comfy.log')}`], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let buf = ''; let err = '';
      const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } reject(new Error('mock 启动超时：' + err)); }, 15000);
      child.stderr.on('data', (d) => { err += d.toString('utf8'); });
      child.stdout.on('data', (d) => { buf += d.toString('utf8'); const line = buf.split(/\r?\n/).find((l) => l.startsWith('MOCK_COMFY_LISTENING ')); if (line) { clearTimeout(timer); resolve({ child, ...JSON.parse(line.slice('MOCK_COMFY_LISTENING '.length)) }); } });
    });
    mockChild = mock.child;
    const gen = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'zaowu-cli.cjs'), 'ab-generate', '--out', abSource, '--url', mock.url, '--shot', '2', '--versions', '2', '--scene', 'ecommerce', '--brand', '青禾', '--title', '晨露修护精华', '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 60000, windowsHide: true, env: envCli });
    const genJson = JSON.parse(String(gen.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || 'null');
    assert(gen.status === 0 && genJson && genJson.ok === true && genJson.versions.length === 2, 'abSourceGenerated');
    fs.writeFileSync(path.join(OUT, 'ab-source-generate.json'), JSON.stringify(genJson, null, 2) + '\n', 'utf8');
    try { mockChild.kill('SIGTERM'); } catch { /* ignore */ }
    mockChild = null;
  } finally {
    if (mockChild) { try { mockChild.kill('SIGTERM'); } catch { /* ignore */ } }
  }
  const localAssetPath = path.join(OUT, 'local-asset-desktop.png');
  fs.writeFileSync(localAssetPath, makeMockShotPng({ shot: 2, seed: 9001, width: 640, height: 360 }));
  summary.evidence.localAsset = { path: localAssetPath, bytes: fs.statSync(localAssetPath).size, sha256: fileSha(localAssetPath) };

  const port = await freePort();
  const electronBin = require('electron');
  const env = { ...process.env, ZAOWU_AB_DIR: abSource, ZAOWU_HIDE_WINDOW: '1', ZAOWU_FFMPEG_IGNORE_SYSTEM: '1' };
  delete env.ZAOWU_CLI_WORKER; delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electronBin, ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let elecLog = '';
  child.stdout.on('data', (d) => { elecLog += d.toString('utf8'); });
  child.stderr.on('data', (d) => { elecLog += d.toString('utf8'); });
  let cdp = null;
  const killApp = async () => {
    try { if (cdp) cdp.close(); } catch { /* ignore */ }
    try { if (child && !child.killed) child.kill('SIGTERM'); } catch { /* ignore */ }
    await sleep(700);
    if (child && child.pid && process.platform === 'win32') { try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000 }); } catch { /* ignore */ } }
    try { fs.writeFileSync(path.join(OUT, 'electron-app.log'), elecLog.slice(-8000), 'utf8'); } catch { /* ignore */ }
  };
  try {
    const tStart = Date.now();
    console.log('[DESKTOP-E2E] start', JSON.stringify({ port, userData, abSource }));
    const target = await waitMainTarget(port);
    cdp = await connectCdp(target.webSocketDebuggerUrl);
    try { await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1100, deviceScaleFactor: 1, mobile: false }, 6000); } catch (e) { console.log('[DESKTOP-E2E] viewport override skipped:', String(e && e.message || e)); }
    summary.timings.rendererReadyMs = Date.now() - tStart;

    // 1) 首启一屏场景画廊
    await cdp.waitFor(`Boolean(document.querySelector('[data-testid="scene-card-ecommerce"]'))`, 60000, '场景画廊出现');
    await cdp.waitFor(`!document.querySelector('.mac-modal-onboard, .zw-welcome-modal') || Boolean(document.querySelector('[data-testid="scene-card-ecommerce"]'))`, 8000, '首启层').catch(() => {});
    const sceneCards = await cdp.eval(`Array.from(document.querySelectorAll('[data-testid^="scene-card-"]')).map((el) => el.getAttribute('data-testid'))`);
    assert(Array.isArray(sceneCards) && sceneCards.length === 6 && sceneCards.includes('scene-card-ecommerce') && sceneCards.includes('scene-card-knowledge') && sceneCards.includes('scene-card-drama'), 'gallerySixScenesIntact');
    await cdp.shot('desktop-01-gallery', shotsDir);
    step('gallery', { sceneCards });

    // 2) 进入电商场景主画布
    await cdp.eval(`document.querySelector('[data-testid="scene-card-ecommerce"]').click(); true`);
    await cdp.waitFor(`Boolean(document.querySelector('[data-testid="studio-director-form"]')) && Boolean(document.querySelector('[data-testid="studio-line-2"]'))`, 20000, '主画布表单');
    const defaultCompliance = await cdp.eval(`(() => { const el = document.querySelector('[data-testid="studio-compliance-summary"]'); return el ? { status: el.getAttribute('data-compliance-status'), mode: el.getAttribute('data-compliance-mode'), hits: el.getAttribute('data-compliance-hits'), strict: document.querySelector('[data-testid="studio-compliance-strict"]').checked } : null; })()`);
    assert(defaultCompliance && defaultCompliance.status === 'pass' && defaultCompliance.hits === '0' && defaultCompliance.strict === true && defaultCompliance.mode === 'strict', 'defaultStrictCompliancePass');
    step('enter_studio', { defaultCompliance });

    // 3) 第 2 镜输入违规极限词 → 即时标红 + 命中词条/级别/建议替换词
    const setInput = (testId, value, isTextArea = true) => cdp.eval(`(() => { const el = document.querySelector('[data-testid="${testId}"]'); if (!el) return false; const proto = ${isTextArea ? 'HTMLTextAreaElement' : 'HTMLInputElement'}.prototype; const setter = Object.getOwnPropertyDescriptor(proto, 'value').set; setter.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return el.value; })()`);
    await setInput('studio-line-2', BAD_LINE2, true);
    await cdp.waitFor(`Boolean(document.querySelector('[data-testid="studio-line-hit-2"]'))`, 8000, '第 2 镜标红提示');
    const hitInfo = await cdp.eval(`(() => { const hit = document.querySelector('[data-testid="studio-line-hit-2"]'); const ta = document.querySelector('[data-testid="studio-line-2"]'); const sum = document.querySelector('[data-testid="studio-compliance-summary"]'); const fix = document.querySelector('[data-testid="studio-line-fix-2"]'); return { text: hit.innerText, worst: hit.getAttribute('data-worst-level'), hits: hit.getAttribute('data-hits'), taClass: ta.className, taInvalid: ta.getAttribute('aria-invalid'), summaryStatus: sum.getAttribute('data-compliance-status'), summaryTitle: document.querySelector('[data-testid="studio-compliance-title"]').innerText, fixText: fix ? fix.innerText : '', fixVisible: Boolean(fix) }; })()`);
    assert(hitInfo.worst === 'block' && hitInfo.hits === '3' && hitInfo.taClass.includes('is-compliance-block') && hitInfo.taInvalid === 'true', 'line2InlineRedBlock');
    for (const kw of ['全网最低', '根治', '100%有效', '广告法极限词', '医疗功效夸大词', '高性价比优选', '舒缓改善', '用户反馈良好', '阻断']) assert(hitInfo.text.includes(kw), 'inlineHitShows_' + kw);
    assert(hitInfo.summaryStatus === 'blocked' && hitInfo.summaryTitle.includes('3'), 'summaryShowsBlocked3Hits');
    assert(hitInfo.fixVisible && hitInfo.fixText.includes('高性价比优选价'), 'oneClickFixButtonShown');
    summary.evidence.inlineCompliance = hitInfo;
    await cdp.shot('desktop-02-compliance-red', shotsDir);
    step('inline_red_hint', { worst: hitInfo.worst, hits: hitInfo.hits, summaryStatus: hitInfo.summaryStatus, fixText: hitInfo.fixText.slice(0, 60) });

    // 4) 严格合规拦截：点合成不产生任何 run / 成片 / 账本
    const outputsBefore = fs.existsSync(path.join(userData, 'outputs', 'offline-sandbox')) ? fs.readdirSync(path.join(userData, 'outputs', 'offline-sandbox')).length : 0;
    await cdp.eval(`document.querySelector('[data-testid="studio-compose-btn"]').click(); true`);
    await cdp.waitFor(`Boolean(document.querySelector('[data-testid="studio-error-form"]'))`, 6000, '合规拦截错误提示');
    const blockError = await cdp.eval(`document.querySelector('[data-testid="studio-error-form"]').innerText`);
    const afterBlock = await cdp.eval(`({ video: Boolean(document.querySelector('[data-testid="studio-video-result"]')), error: Boolean(document.querySelector('[data-testid="studio-error-form"]')), stage: document.querySelector('[data-testid="onboarding-studio"]').getAttribute('data-stage'), runId: document.querySelector('[data-testid="onboarding-studio"]').getAttribute('data-run-id') })`);
    const outputsAfter = fs.existsSync(path.join(userData, 'outputs', 'offline-sandbox')) ? fs.readdirSync(path.join(userData, 'outputs', 'offline-sandbox')).length : 0;
    assert(blockError.includes('合规预检未通过') && blockError.includes('一键采用建议词') && blockError.includes('高性价比优选价，舒缓改善干燥，用户反馈良好！'), 'strictBlockedErrorExplainsAndSuggests');
    assert(afterBlock.video === false && (afterBlock.runId || '') === '' && outputsAfter === outputsBefore && outputsBefore === 0, 'strictBlockedNoRunOrFilesWritten');
    summary.evidence.strictBlocked = { error: blockError, outputsBefore, outputsAfter, afterBlock };
    await cdp.shot('desktop-03-blocked', shotsDir);
    step('strict_compose_blocked', { error: blockError.slice(0, 120), outputsBefore, outputsAfter, runId: afterBlock.runId || '' });

    // 5) 一键采用建议词 → 标红消失，合规摘要变绿
    await cdp.eval(`document.querySelector('[data-testid="studio-line-fix-2"]').click(); true`);
    await cdp.waitFor(`!document.querySelector('[data-testid="studio-line-hit-2"]') && document.querySelector('[data-testid="studio-compliance-summary"]').getAttribute('data-compliance-status') === 'pass'`, 8000, '一键采用后合规通过');
    const fixedLine = await cdp.eval(`document.querySelector('[data-testid="studio-line-2"]').value`);
    assert(fixedLine === EXPECTED_FIXED, 'oneClickFixAppliedExpectedWording');
    const summaryAfterFix = await cdp.eval(`document.querySelector('[data-testid="studio-compliance-summary"]').innerText`);
    assert(summaryAfterFix.includes('合规预检通过') && summaryAfterFix.includes('未命中违禁词'), 'complianceSummaryGreenPass');
    await cdp.shot('desktop-04-fixed', shotsDir);
    step('one_click_fix', { fixedLine, summary: summaryAfterFix.replace(/\n/g, ' | ').slice(0, 120) });

    // 6) 正常合成 1080P 成片（strict 合规通过）
    const tCompose = Date.now();
    await cdp.eval(`document.querySelector('[data-testid="studio-compose-btn"]').click(); true`);
    await cdp.waitFor(`(() => { const v = document.querySelector('[data-testid="studio-video-result"]'); const b = document.querySelector('[data-testid="studio-compose-btn"]'); const st = document.querySelector('[data-testid="onboarding-studio"]'); return Boolean(v) && Number(v.getAttribute('data-compose-calls') || 0) >= 1 && b && !b.textContent.includes('正在') && ['composed', 'exported'].includes(st.getAttribute('data-stage')); })()`, 180000, '首次合成完成');
    summary.timings.firstComposeMs = Date.now() - tCompose;
    const runId = await cdp.eval(`document.querySelector('[data-testid="onboarding-studio"]').getAttribute('data-run-id')`);
    assert(/^sbx_[a-z0-9_]+$/.test(runId || ''), 'composeCreatedRun');
    const st0 = readState(userData, runId);
    assert(st0 && st0.compose && fs.existsSync(st0.compose.mp4Path) && st0.compliance && st0.compliance.status === 'pass' && st0.compliance.ruleVersion === RULE_VERSION, 'composeStateAndCompliancePass');
    assert(st0.shots[1].subtitle === EXPECTED_FIXED, 'fixedLineEnteredPipeline');
    let mp4Stat = spawnSync(path.join(FF, process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'), ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', st0.compose.mp4Path], { encoding: 'utf8', windowsHide: true });
    let probe = {}; try { probe = JSON.parse(mp4Stat.stdout || '{}'); } catch { /* ignore */ }
    const vStream = (probe.streams || []).find((s) => s.codec_type === 'video') || {}; const aStream = (probe.streams || []).find((s) => s.codec_type === 'audio') || {};
    assert(vStream.codec_name === 'h264' && Number(vStream.width) === 1920 && Number(vStream.height) === 1080 && aStream.codec_name === 'aac', 'composedVideo1080pH264Aac');
    const baseVideoSha = fileSha(st0.compose.mp4Path); const baseFrameSha = st0.frames.dynamicFrames[1].sha256;
    await cdp.waitFor(`Boolean(document.querySelector('[data-testid="studio-asset-btn-2"]'))`, 8000, '分镜卡素材按钮出现');
    await cdp.shot('desktop-05-composed', shotsDir);
    summary.evidence.compose = { runId, videoSha256: baseVideoSha, videoBytes: fs.statSync(st0.compose.mp4Path).size, width: vStream.width, height: vStream.height, videoDur: Number(vStream.duration || 0), audioDur: Number(aStream.duration || 0), complianceStatus: st0.compliance.status, fixedLine };
    step('compose_ok', { runId, elapsedMs: summary.timings.firstComposeMs, videoSha256: baseVideoSha.slice(0, 16), compliance: st0.compliance.status });

    // 7) 打开第 2 镜素材面板：已有 A/B 版本 v1/v2 列出
    const openAssetPanel = async () => {
      await cdp.eval(`document.querySelector('[data-testid="studio-asset-btn-2"]').click(); true`);
      await cdp.waitFor(`Boolean(document.querySelector('[data-testid="studio-asset-panel-2"]'))`, 8000, '素材面板出现');
    };
    await openAssetPanel();
    await cdp.waitFor(`Boolean(document.querySelector('[data-testid="studio-asset-ab-2-v1"]'))`, 12000, '已有 A/B 版本列表');
    const abButtons = await cdp.eval(`Array.from(document.querySelectorAll('[data-testid^="studio-asset-ab-2-"]')).map((el) => ({ testid: el.getAttribute('data-testid'), text: el.innerText }))`);
    assert(abButtons.some((b) => b.testid === 'studio-asset-ab-2-v1') && abButtons.some((b) => b.testid === 'studio-asset-ab-2-v2'), 'assetPanelListsExistingABVersions');
    await cdp.scrollTo('[data-testid="studio-shot-2"]');
    await cdp.shot('desktop-06-asset-panel', shotsDir);
    step('asset_panel_open', { abButtons: abButtons.map((b) => b.testid) });

    // 8) 接入已有 A/B v1 + 填理由 → 回灌并重新合成（只重渲染目标镜）
    const tAb1 = Date.now();
    const ttsBefore = st0.counters.ttsShotSynthCalls;
    await cdp.eval(`document.querySelector('[data-testid="studio-asset-ab-2-v1"]').click(); true`);
    await cdp.waitFor(`Boolean(document.querySelector('[data-testid="studio-asset-picked-2"]')) && document.querySelector('[data-testid="studio-asset-picked-2"]').innerText.includes('shot-02-v1.png')`, 6000, '已选 A/B v1 素材');
    await setInput('studio-asset-reason-2', '桌面端接入已有 A/B v1 素材，替换第 2 镜配图', false);
    await cdp.waitFor(`!document.querySelector('[data-testid="studio-asset-apply-2"]').disabled`, 5000, '回灌按钮可用');
    await cdp.eval(`document.querySelector('[data-testid="studio-asset-apply-2"]').click(); true`);
    await cdp.waitFor(`(() => { const badge = document.querySelector('[data-testid="studio-asset-badge-2"]'); const info = document.querySelector('[data-testid="studio-asset-info-2"]'); return Boolean(badge && badge.innerText.includes('v1')) && !document.querySelector('[data-testid="studio-asset-panel-2"]') && Boolean(info) && info.getAttribute('data-asset-action') === 'ab-apply' && info.innerText.includes('v1'); })()`, 180000, 'A/B v1 回灌完成');
    summary.timings.applyAbV1Ms = Date.now() - tAb1;
    const st1 = readState(userData, runId);
    const v1VideoSha = fileSha(st1.compose.mp4Path); const v1FrameSha = st1.frames.dynamicFrames[1].sha256;
    assert(v1VideoSha !== baseVideoSha && st1.frames.dynamicFrames[1].assetVersion === 'v1' && st1.frames.dynamicFrames[1].path.includes('-asset-v1.png') && fileSha(st1.frames.dynamicFrames[1].path) === v1FrameSha, 'desktopAbV1AppliedFrameAndVideoChanged');
    assert(st1.frames.dynamicFrames[1].sha256 !== baseFrameSha && st1.frames.dynamicFrames[1].baseSha256 === baseFrameSha, 'desktopAbV1KeepsBaseFrameRecord');
    for (let i = 0; i < 6; i += 1) { if (i !== 1) assert(st1.frames.dynamicFrames[i].sha256 === st0.frames.dynamicFrames[i].sha256, 'desktopAbV1OtherFramesUnchanged_' + (i + 1)); }
    assert(st1.counters.ttsShotSynthCalls === ttsBefore, 'desktopAbV1ZeroExtraTts');
    assert(st1.compliance.status === 'pass' && st1.shotAssetHistory.length === 1 && st1.shotAssetHistory[0].version === 'v1', 'desktopAbV1HistoryAndCompliance');
    const reject1 = st1.reviewLog.filter((r) => r.decision === 'reject').slice(-1)[0];
    assert(reject1 && reject1.targetNodeId === 'shot_2' && String(reject1.note).includes('驳回理由：桌面端接入已有 A/B v1 素材'), 'desktopAbV1ReviewReasonLogged');
    summary.evidence.abV1 = { videoSha256: v1VideoSha, videoBytes: fs.statSync(st1.compose.mp4Path).size, framePath: st1.frames.dynamicFrames[1].path, frameSha256: v1FrameSha, ttsShotSynthCalls: st1.counters.ttsShotSynthCalls, reviewLogCount: st1.reviewLog.length };
    await cdp.scrollTo('[data-testid="studio-shot-2"]');
    await cdp.shot('desktop-07-ab-v1-applied', shotsDir);
    step('desktop_ab_v1_apply', { elapsedMs: summary.timings.applyAbV1Ms, videoSha256: v1VideoSha.slice(0, 16), frameSha256: v1FrameSha.slice(0, 16), ttsCalls: st1.counters.ttsShotSynthCalls });

    // 9) 选本地 PNG（真实 file input）+ 填理由 → 回灌并重新合成
    const tLocal = Date.now();
    await openAssetPanel();
    const docNode = await cdp.send('DOM.getDocument', { depth: -1 });
    const q = await cdp.send('DOM.querySelector', { nodeId: docNode.root.nodeId, selector: '[data-testid="studio-asset-file-2"]' });
    assert(q && q.nodeId, 'fileInputFound');
    await cdp.send('DOM.setFileInputFiles', { files: [localAssetPath], nodeId: q.nodeId });
    await cdp.waitFor(`Boolean(document.querySelector('[data-testid="studio-asset-picked-2"]')) && document.querySelector('[data-testid="studio-asset-picked-2"]').innerText.includes('local-asset-desktop.png')`, 8000, '本地 PNG 已被选中');
    const pickedLocal = await cdp.eval(`document.querySelector('[data-testid="studio-asset-picked-2"]').innerText`);
    assert(pickedLocal.includes('local-'), 'localAssetVersionAssigned');
    await setInput('studio-asset-reason-2', '桌面端替换本地 PNG 配图，第 2 镜换用高对比度素材', false);
    await cdp.waitFor(`!document.querySelector('[data-testid="studio-asset-apply-2"]').disabled`, 5000, '本地图回灌按钮可用');
    await cdp.scrollTo('[data-testid="studio-shot-2"]');
    await cdp.shot('desktop-08a-local-png-picked', shotsDir);
    await cdp.eval(`document.querySelector('[data-testid="studio-asset-apply-2"]').click(); true`);
    await cdp.waitFor(`(() => { const badge = document.querySelector('[data-testid="studio-asset-badge-2"]'); const info = document.querySelector('[data-testid="studio-asset-info-2"]'); return Boolean(badge && badge.innerText.includes('local-')) && !document.querySelector('[data-testid="studio-asset-panel-2"]') && Boolean(info) && info.getAttribute('data-asset-action') === 'ab-apply' && info.innerText.includes('local-'); })()`, 180000, '本地 PNG 回灌完成');
    summary.timings.applyLocalPngMs = Date.now() - tLocal;
    const st2 = readState(userData, runId);
    const localVideoSha = fileSha(st2.compose.mp4Path); const localFrameRec = st2.frames.dynamicFrames[1];
    assert(localVideoSha !== v1VideoSha && String(localFrameRec.assetVersion).startsWith('local-') && localFrameRec.sha256 !== v1FrameSha && fs.existsSync(localFrameRec.path) && fileSha(localFrameRec.path) === localFrameRec.sha256, 'desktopLocalPngAppliedFrameAndVideoChanged');
    assert(st2.frames.dynamicFrames[1].assetSha256 === fileSha(localAssetPath), 'desktopLocalAssetShaMatchesSelectedPng');
    assert(st2.counters.ttsShotSynthCalls === ttsBefore, 'desktopLocalPngZeroExtraTts');
    assert(st2.shotAssetHistory.length === 2 && st2.shotAssetHistory[1].previousFrameRecord && st2.shotAssetHistory[1].previousFrameRecord.assetVersion === 'v1', 'desktopLocalPngHistoryKeepsPreviousV1');
    for (let i = 0; i < 6; i += 1) { if (i !== 1) assert(st2.frames.dynamicFrames[i].sha256 === st0.frames.dynamicFrames[i].sha256, 'desktopLocalPngOtherFramesUnchanged_' + (i + 1)); }
    summary.evidence.localApply = { videoSha256: localVideoSha, videoBytes: fs.statSync(st2.compose.mp4Path).size, assetVersion: localFrameRec.assetVersion, assetSha256: localFrameRec.assetSha256, framePath: localFrameRec.path, frameSha256: localFrameRec.sha256, ttsShotSynthCalls: st2.counters.ttsShotSynthCalls, reviewLogCount: st2.reviewLog.length };
    await cdp.scrollTo('[data-testid="studio-shot-2"]');
    await cdp.shot('desktop-08-local-asset-applied', shotsDir);
    step('desktop_local_png_apply', { elapsedMs: summary.timings.applyLocalPngMs, videoSha256: localVideoSha.slice(0, 16), assetVersion: localFrameRec.assetVersion, frameSha256: localFrameRec.sha256.slice(0, 16) });

    // 10) 撤销恢复上一版（本地图 → 上一版 A/B v1）：成片字节恢复为 A/B v1 回灌成片
    const tUndo = Date.now();
    await openAssetPanel();
    await setInput('studio-asset-reason-2', '撤销本地 PNG，恢复上一版 A/B v1 素材', false);
    await cdp.waitFor(`!document.querySelector('[data-testid="studio-asset-undo-2"]').disabled`, 5000, '撤销按钮可用');
    await cdp.scrollTo('[data-testid="studio-shot-2"]');
    await cdp.shot('desktop-08b-undo-ready', shotsDir);
    await cdp.eval(`document.querySelector('[data-testid="studio-asset-undo-2"]').click(); true`);
    await cdp.waitFor(`(() => { const badge = document.querySelector('[data-testid="studio-asset-badge-2"]'); const info = document.querySelector('[data-testid="studio-asset-info-2"]'); return Boolean(badge && badge.innerText.includes('v1') && !badge.innerText.includes('local-')) && !document.querySelector('[data-testid="studio-asset-panel-2"]') && Boolean(info) && info.getAttribute('data-asset-action') === 'undo-asset'; })()`, 180000, '撤销恢复上一版完成');
    summary.timings.undoAssetMs = Date.now() - tUndo;
    const st3 = readState(userData, runId);
    const undoVideoSha = fileSha(st3.compose.mp4Path); const undoFrameRec = st3.frames.dynamicFrames[1];
    assert(undoFrameRec.assetVersion === 'v1' && undoFrameRec.sha256 === v1FrameSha && fs.existsSync(undoFrameRec.path) && fileSha(undoFrameRec.path) === v1FrameSha, 'desktopUndoRestoresV1FrameAsset');
    assert(undoVideoSha === v1VideoSha, 'desktopUndoVideoBytesMatchPreviousV1');
    assert(st3.counters.ttsShotSynthCalls === ttsBefore, 'desktopUndoZeroExtraTts');
    assert(st3.shotAssetHistory.length === 3 && st3.shotAssetHistory[2].action === 'undo-asset' && st3.shotAssetHistory[2].undoneVersion === st2.frames.dynamicFrames[1].assetVersion && st3.shotAssetHistory[2].version === 'v1', 'desktopUndoHistoryRecorded');
    assert(st3.shotAssetHistory[1].undone === true && st3.shotAssetHistory[0].undone !== true, 'desktopUndoMarksOnlyLastApplied');
    const undoReject = st3.reviewLog.filter((r) => r.decision === 'reject').slice(-1)[0];
    assert(undoReject && undoReject.targetNodeId === 'shot_2' && String(undoReject.note).includes('驳回理由：撤销本地 PNG，恢复上一版 A/B v1 素材') && undoReject.composeAction === 'undo-asset', 'desktopUndoReviewReasonLogged');
    const noticeUndo = await cdp.eval(`document.querySelector('[data-testid="studio-notice"]') ? document.querySelector('[data-testid="studio-notice"]').innerText : (document.querySelector('[data-testid="studio-toast"]') ? document.querySelector('[data-testid="studio-toast"]').innerText : '')`);
    summary.evidence.undo = { videoSha256: undoVideoSha, videoBytes: fs.statSync(st3.compose.mp4Path).size, equalsAbV1Video: undoVideoSha === v1VideoSha, framePath: undoFrameRec.path, frameSha256: undoFrameRec.sha256, ttsShotSynthCalls: st3.counters.ttsShotSynthCalls, reviewLogCount: st3.reviewLog.length, assetHistoryActions: st3.shotAssetHistory.map((h) => h.action), notice: noticeUndo };
    await cdp.scrollTo('[data-testid="studio-shot-2"]');
    await cdp.shot('desktop-09-undo-restored-v1', shotsDir);
    step('desktop_undo_restore', { elapsedMs: summary.timings.undoAssetMs, videoSha256: undoVideoSha.slice(0, 16), equalsAbV1Video: undoVideoSha === v1VideoSha, frameSha256: undoFrameRec.sha256.slice(0, 16), notice: noticeUndo.slice(0, 100) });

    // 11) 一键导出离线验收包并独立校验 ZIP
    const tExport = Date.now();
    await cdp.eval(`document.querySelector('[data-testid="studio-export-btn"]').click(); true`);
    await cdp.waitFor(`(() => { const el = document.querySelector('[data-testid="studio-export-result"]'); const b = document.querySelector('[data-testid="studio-export-btn"]'); return Boolean(el) && el.innerText.includes('校验') && el.innerText.includes('通过') && b && !b.textContent.includes('正在'); })()`, 60000, '导出完成');
    summary.timings.exportMs = Date.now() - tExport;
    const exportText = await cdp.eval(`document.querySelector('[data-testid="studio-export-result"]').innerText`);
    const st4 = readState(userData, runId);
    const zipPath = st4.delivery.zipPath;
    assert(st4.delivery.checksum && st4.delivery.checksum.ok === true && st4.delivery.checksum.checked === 14 && st4.delivery.zippedFileCount === 15, 'desktopExportChecksum14of14In15Files');
    const zip = await inspectZip(zipPath);
    fs.writeFileSync(path.join(OUT, 'desktop-zip-inspection.json'), JSON.stringify({ ...zip, html: undefined, complianceReport: zip.complianceReport }, null, 2) + '\n', 'utf8');
    assert(zip.fileCount === 15 && zip.checkedCount === 14 && zip.unchecked.length === 0 && zip.errors.length === 0 && zip.checksumsOk === true, 'desktopZipIndependentChecksumsOk');
    assert(zip.complianceReport && zip.complianceReport.status === 'pass' && zip.complianceReport.totalHits === 0 && zip.complianceReport.ruleVersion === RULE_VERSION, 'desktopZipComplianceReportPass');
    assert(zip.htmlHasSection && zip.htmlHasPass && !zip.htmlHasWarn, 'desktopZipHtmlCompliancePassSummary');
    assert(zip.shot2Sha === v1FrameSha, 'desktopZipShot2IsRestoredV1Frame');
    assert(zip.videoSha === v1VideoSha, 'desktopZipVideoIsRestoredV1Film');
    assert(exportText.includes('compliance-report.json') && exportText.includes('14'), 'desktopExportNoticeMentionsComplianceReport');
    summary.evidence.export = { zipPath, zipName: st4.delivery.zipName, zipBytes: zip.zipBytes, zipSha256: zip.zipSha256, zipFileCount: zip.fileCount, checkedCount: zip.checkedCount, complianceStatus: zip.complianceReport.status, shot2Sha: zip.shot2Sha, videoSha: zip.videoSha, exportText: exportText.replace(/\n/g, ' | ').slice(0, 220) };
    await cdp.scrollTo('[data-testid="studio-export-result"]');
    await cdp.shot('desktop-10-exported', shotsDir);
    step('desktop_export', { elapsedMs: summary.timings.exportMs, zipBytes: zip.zipBytes, zipSha256: zip.zipSha256.slice(0, 16), checked: `${zip.checkedCount}/14`, zipFiles: zip.fileCount, complianceStatus: zip.complianceReport.status });

    // 12) 账本与 TTS 复用复核
    assert(st4.reviewLog.length === 7 && st4.reviewLog.filter((r) => r.decision === 'reject').length === 3 && st4.reviewLog.filter((r) => r.decision === 'approve').length === 4, 'desktopReviewLog7With3Rejects');
    assert(st4.counters.ttsShotSynthCalls === 6 && st4.shotAssetHistory.length === 3, 'desktopTotalTtsCallsOnly6AcrossAllAssetOps');
    assert(Array.isArray(cdp.pageErrors) && cdp.pageErrors.length === 0 || cdp.pageErrors.every((e) => !/TypeError|ReferenceError/.test(e)), 'noPageJsTypeErrors');
    summary.evidence.reviewLog = st4.reviewLog.map((r) => ({ decision: r.decision, targetNodeId: r.targetNodeId || '', reviewerRole: r.reviewerRole || '', note: String(r.note || '').slice(0, 120) }));
    summary.evidence.stateSummary = { runId, sceneId: st4.sceneId, stage: st4.stage, ttsShotSynthCalls: st4.counters.ttsShotSynthCalls, composeCalls: st4.counters.composeCalls, shotAssetHistory: st4.shotAssetHistory.map((h) => ({ action: h.action, version: h.version, undoneVersion: h.undoneVersion || '', undone: h.undone === true, ttsCallsDelta: h.ttsCallsDelta, reusedShots: h.reusedShots })), finalFrame: { assetVersion: undoFrameRec.assetVersion, assetSha256: undoFrameRec.assetSha256, sha256: undoFrameRec.sha256, path: undoFrameRec.path, baseSha256: undoFrameRec.baseSha256 } };
    summary.finishedAt = new Date().toISOString();
    summary.allPassed = Object.values(checks).every((v) => v === true) && Object.keys(checks).length > 0;
    fs.writeFileSync(path.join(OUT, 'desktop-e2e-summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
    console.log('DESKTOP_E2E_SUMMARY ' + JSON.stringify({ allPassed: summary.allPassed, checksCount: Object.keys(checks).length, failedChecks: Object.keys(checks).filter((k) => checks[k] !== true), timings: summary.timings, screenshots: summary.screenshots.length }));
    await killApp();
    process.exit(summary.allPassed ? 0 : 2);
  } catch (err) {
    checks.exception = String(err && err.message ? err.message : err);
    summary.allPassed = false; summary.finishedAt = new Date().toISOString();
    try { summary.pageErrors = cdp ? cdp.pageErrors.slice(-8) : []; } catch { /* ignore */ }
    try { summary.rendererText = cdp ? String(await cdp.eval(`document.body ? document.body.innerText.slice(0, 1500) : ''`)).slice(0, 1500) : ''; } catch { /* ignore */ }
    try { fs.writeFileSync(path.join(OUT, 'desktop-e2e-summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8'); } catch { /* ignore */ }
    try { if (cdp) await cdp.shot('desktop-error-state', shotsDir); } catch { /* ignore */ }
    console.error('DESKTOP_E2E_ERROR', err && err.stack ? err.stack : err);
    await killApp();
    process.exit(1);
  }
}

main().catch(async (err) => { console.error('DESKTOP_E2E_FATAL', err && err.stack ? err.stack : err); process.exitCode = 1; });
