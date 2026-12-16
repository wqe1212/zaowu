#!/usr/bin/env node
'use strict';
/**
 * 桌面工作台真机 E2E（真实 Electron 应用 + 私有 FFmpeg + CDP 驱动真实界面）：
 *   node scripts/desktop-compliance-e2e.cjs --out <evidenceDir> --ffmpeg-dir <binDir>
 * 验证（终审修正后的“仅词库筛查”语义）：
 *   一屏式 6 场景画廊结构完好 → 进入电商场景主画布（6 镜台词区，默认 strict 词库筛查通过并带免责声明）
 *   → 第 2 镜输入混合违规词「国家级品质，销量第一，100%有效，爆款必买！」（3 条需按证据手改 + 2 条安全项）：
 *     即时标红；需按证据手改项显示“需按证据手改，不会自动改写”+ 手改指引、不提供替换词；
 *     安全项显示可快捷替换；界面上绝不出现“用户反馈良好/国标级品质/销量靠前”等换一种背书的措辞
 *   → 未改词点合成被 strict 拦截：提示可安全替换 2 条、其余 3 条需按证据手改；不产生任何 run/成片/账本
 *   → 点“仅一键替换 2 条安全项”：只把爆款→常规款、必买→可选；国家级/销量第一/100%有效 原文保留；仍阻断；
 *     再点合成仍被拦截；按钮消失（无可自动处理的项）
 *   → 用户手动按证据改为合规台词：标红消失、免责声明仍在；正常合成 1080P 成片（约 45 秒）
 *   → 打开第 2 镜“替换该镜配图”面板：列出已有 A/B 版本（v1/v2），点选 A/B v1 + 填理由回灌并重新合成
 *   → 选本地 PNG（真实 <input type=file> + CDP DOM.setFileInputFiles）+ 填理由回灌并重新合成
 *   → 点“撤销恢复上一版”+ 填理由：恢复上一版 A/B v1 素材帧，成片 SHA 与此前 A/B v1 回灌成片完全一致
 *   → 一键导出离线验收包：ZIP 15 文件、checksums 14/14（独立复算）、含 compliance-report.json（pass + 免责声明）与 HTML 词库筛查摘要
 * 证据：<out>/desktop-e2e-summary.json、<out>/screenshots/*.png、<out>/desktop-zip-inspection.json。
 */
const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const JSZip = require('jszip');
const ROOT = path.resolve(__dirname, '..');
const { makeMockShotPng } = require('./mock-comfyui-server.cjs');
const { RULE_VERSION, COMPLIANCE_DISCLAIMER } = require('../shared/compliance-guard.cjs');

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
// 混合反例：3 条需按证据手改（阻断级）+ 2 条安全项（提示级）
const BAD_LINE2 = '国家级品质，销量第一，100%有效，爆款必买！';
const SAFE_ONLY_AFTER = '国家级品质，销量第一，100%有效，常规款可选！';
const FINAL_LINE2 = '换季干燥，换一套温和护理，早晚都安心。';
// 旧版“换一种背书”的错误建议新版本绝不能再出现
const FORBIDDEN_BACKSTOP = ['用户反馈良好', '国标级品质', '销量靠前', '舒缓改善', '高性价比优选', '国际水准', '人气靠前', '排名靠前', '广受好评', '行业靠前', '优选品牌'];
const PASS_TITLE = '词库筛查通过：未命中词库词条（仅为词库筛查，未命中不代表合规）';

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
          await sleep(520);
        } catch { /* ignore */ }
      },
      async shot(name, dir) {
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          try { await send('Page.bringToFront', {}, 5000); } catch { /* ignore */ }
          try {
            const data = (await send('Page.captureScreenshot', { format: 'png' }, 45000)).data;
            if (data) {
              const file = path.join(dir, `${name}.png`);
              fs.writeFileSync(file, Buffer.from(data, 'base64'));
              summary.screenshots.push(path.relative(OUT, file).replace(/\\/g, '/'));
              return file;
            }
          } catch { await sleep(900); }
        }
        summary.screenshots.push(`(failed:${name})`);
        return '';
      },
      close() { try { ws.close(); } catch { /* ignore */ } },
    };
  });
}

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
  return {
    zipPath, zipSha256: sha256(buf), zipBytes: buf.length, zipFiles: names.sort(), fileCount: names.length,
    checkedCount: checked.length, unchecked, errors, checksumsOk: errors.length === 0 && unchecked.length === 0 && checked.length === names.length - 1,
    complianceReport: report,
    htmlHasSection: html.includes('合规预检摘要'),
    htmlHasPass: html.includes(PASS_TITLE) && html.includes('data-compliance-disclaimer'),
    htmlHasWarn: html.includes('词库筛查提示'),
    htmlHasDisclaimer: html.includes('未命中不代表合规') && html.includes('不构成法律意见'),
    htmlHasLegacyBackstop: FORBIDDEN_BACKSTOP.some((w) => html.includes(w)),
    shot2Sha: shot2, videoSha: video,
  };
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
  // 注意：不隐藏窗口，保证 CDP captureScreenshot 在合成器正常出帧（隐藏窗口下偶发截图超时）；ZAOWU_AB_DIR 提供已有 A/B 版本
  const env = { ...process.env, ZAOWU_AB_DIR: abSource, ZAOWU_FFMPEG_IGNORE_SYSTEM: '1' };
  delete env.ZAOWU_CLI_WORKER; delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electronBin, ['.', `--remote-debugging-port=${port}`, `--user-data-dir=${userData}`], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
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

    // 页面可见文本 + 所有输入框/文本域当前值（用于检查绝不出现旧版换背书替换词）
    const pageSurfaceText = () => cdp.eval(`(() => { const fields = Array.from(document.querySelectorAll('textarea,input')).map((el) => el.value || '').join('\\n'); return (document.body ? document.body.innerText : '') + '\\n' + fields; })()`);
    const assertNoLegacyBackstop = async (label) => {
      const txt = await pageSurfaceText();
      for (const bad of FORBIDDEN_BACKSTOP) assert(!txt.includes(bad), `${label}_noBackstop_${bad}`);
    };

    // 1) 首启一屏场景画廊
    await cdp.waitFor(`Boolean(document.querySelector('[data-testid="scene-card-ecommerce"]'))`, 60000, '场景画廊出现');
    const sceneCards = await cdp.eval(`Array.from(document.querySelectorAll('[data-testid^="scene-card-"]')).map((el) => el.getAttribute('data-testid'))`);
    assert(Array.isArray(sceneCards) && sceneCards.length === 6 && sceneCards.includes('scene-card-ecommerce') && sceneCards.includes('scene-card-knowledge') && sceneCards.includes('scene-card-drama'), 'gallerySixScenesIntact');
    await cdp.shot('desktop-01-gallery', shotsDir);
    step('gallery', { sceneCards });

    // 2) 进入电商场景主画布：默认词库筛查通过，并明确展示“仅为词库筛查，未命中不代表合规”免责声明
    await cdp.eval(`document.querySelector('[data-testid="scene-card-ecommerce"]').click(); true`);
    await cdp.waitFor(`Boolean(document.querySelector('[data-testid="studio-director-form"]')) && Boolean(document.querySelector('[data-testid="studio-line-2"]'))`, 20000, '主画布表单');
    const defaultCompliance = await cdp.eval(`(() => { const el = document.querySelector('[data-testid="studio-compliance-summary"]'); const d = document.querySelector('[data-testid="studio-compliance-disclaimer"]'); const t = document.querySelector('[data-testid="studio-compliance-title"]'); return el ? { status: el.getAttribute('data-compliance-status'), mode: el.getAttribute('data-compliance-mode'), hits: el.getAttribute('data-compliance-hits'), strict: document.querySelector('[data-testid="studio-compliance-strict"]').checked, title: t ? t.innerText : '', disclaimer: d ? d.innerText : '' } : null; })()`);
    assert(defaultCompliance && defaultCompliance.status === 'pass' && defaultCompliance.hits === '0' && defaultCompliance.strict === true && defaultCompliance.mode === 'strict', 'defaultStrictScreeningPass');
    assert(defaultCompliance.title.includes('词库筛查通过') && defaultCompliance.title.includes('未命中不代表合规'), 'defaultPassTitleSaysScreeningOnly');
    for (const kw of ['仅为内置词库离线筛查', '不构成法律意见', '未命中不代表合规', '绝不自动改写', '写入替换词', '安全项仅限去修辞语气词']) assert(defaultCompliance.disclaimer.includes(kw), 'desktopDisclaimerShown_' + kw);
    assert(COMPLIANCE_DISCLAIMER.includes('未命中不代表合规'));
    step('enter_studio', { defaultCompliance: { status: defaultCompliance.status, mode: defaultCompliance.mode, hits: defaultCompliance.hits, strict: defaultCompliance.strict, title: defaultCompliance.title } });

    // 3) 第 2 镜输入混合违规词（3 需按证据手改 + 2 安全项）：即时标红；manual 无替换词、只给手改指引；安全项可快捷替换
    const setInput = (testId, value, isTextArea = true) => cdp.eval(`(() => { const el = document.querySelector('[data-testid="${testId}"]'); if (!el) return false; const proto = ${isTextArea ? 'HTMLTextAreaElement' : 'HTMLInputElement'}.prototype; const setter = Object.getOwnPropertyDescriptor(proto, 'value').set; setter.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return el.value; })()`);
    await setInput('studio-line-2', BAD_LINE2, true);
    await cdp.waitFor(`Boolean(document.querySelector('[data-testid="studio-line-hit-2"]'))`, 8000, '第 2 镜标红提示');
    const hitInfo = await cdp.eval(`(() => { const hit = document.querySelector('[data-testid="studio-line-hit-2"]'); const ta = document.querySelector('[data-testid="studio-line-2"]'); const sum = document.querySelector('[data-testid="studio-compliance-summary"]'); const fix = document.querySelector('[data-testid="studio-line-fix-2"]'); const note = document.querySelector('[data-testid="studio-line-manual-note-2"]'); return { text: hit.innerText, worst: hit.getAttribute('data-worst-level'), hits: hit.getAttribute('data-hits'), manualHits: hit.getAttribute('data-manual-hits'), autoHits: hit.getAttribute('data-auto-hits'), taClass: ta.className, taInvalid: ta.getAttribute('aria-invalid'), summaryStatus: sum.getAttribute('data-compliance-status'), summaryManual: sum.getAttribute('data-manual-count'), summaryAuto: sum.getAttribute('data-auto-count'), summaryTitle: document.querySelector('[data-testid="studio-compliance-title"]').innerText, fixText: fix ? fix.innerText : '', fixVisible: Boolean(fix), noteText: note ? note.innerText : '', rows: Array.from(hit.querySelectorAll('[data-hit-action]')).map((el) => ({ action: el.getAttribute('data-hit-action'), text: el.innerText })) }; })()`);
    assert(hitInfo.worst === 'block' && hitInfo.hits === '5' && hitInfo.manualHits === '3' && hitInfo.autoHits === '2' && hitInfo.taClass.includes('is-compliance-block') && hitInfo.taInvalid === 'true', 'line2InlineRedMixedHits');
    assert(hitInfo.summaryStatus === 'blocked' && hitInfo.summaryManual === '3' && hitInfo.summaryAuto === '2' && hitInfo.summaryTitle.includes('不会自动改写'), 'summaryShowsBlockedAndManualCounts');
    for (const kw of ['国家级', '销量第一', '100%有效', '爆款', '必买', '广告法极限词', '阻断', '需按证据手改，不会自动改写', '安全项，可快捷替换为', '常规款', '可选', '不会纳入一键替换']) assert(hitInfo.text.includes(kw), 'inlineHitShows_' + kw);
    const manualRows = hitInfo.rows.filter((r) => r.action === 'manual');
    const autoRows = hitInfo.rows.filter((r) => r.action === 'auto');
    assert(manualRows.length === 3 && autoRows.length === 2, 'hitRowsSplitManual3Auto2');
    for (const r of manualRows) { assert(r.text.includes('需按证据手改，不会自动改写') && r.text.includes('请删除') && !r.text.includes('可快捷替换为'), 'manualHitHasGuidanceNoSuggestion'); }
    for (const r of autoRows) assert(r.text.includes('安全项，可快捷替换为'), 'autoHitMarkedSafe');
    assert(hitInfo.fixVisible && hitInfo.fixText.includes('仅一键替换 2 条安全项') && hitInfo.fixText.includes('3 条需按证据手改') && hitInfo.fixText.includes('常规款可选'), 'safeOnlyFixButtonExplainsScope');
    assert(hitInfo.noteText.includes('其中 3 条需按证据手改') && hitInfo.noteText.includes('不会纳入一键替换') && hitInfo.noteText.includes('未命中不代表合规'), 'manualNoteExplainsNoAutoReplace');
    await assertNoLegacyBackstop('inlineRed');
    summary.evidence.inlineCompliance = hitInfo;
    await cdp.scrollTo('[data-testid="studio-line-hit-2"]');
    await cdp.shot('desktop-02-compliance-red', shotsDir);
    step('inline_red_hint_mixed', { hits: hitInfo.hits, manualHits: hitInfo.manualHits, autoHits: hitInfo.autoHits, summaryStatus: hitInfo.summaryStatus, fixText: hitInfo.fixText.slice(0, 90) });

    // 4) 严格合规拦截：未改词点合成不产生任何 run / 成片 / 账本，错误说明“可安全替换 2 条 + 需按证据手改 3 条”
    const outputsBefore = fs.existsSync(path.join(userData, 'outputs', 'offline-sandbox')) ? fs.readdirSync(path.join(userData, 'outputs', 'offline-sandbox')).length : 0;
    await cdp.eval(`document.querySelector('[data-testid="studio-compose-btn"]').click(); true`);
    await cdp.waitFor(`Boolean(document.querySelector('[data-testid="studio-error-form"]'))`, 6000, '词库筛查拦截错误提示');
    const blockError = await cdp.eval(`document.querySelector('[data-testid="studio-error-form"]').innerText`);
    const afterBlock = await cdp.eval(`({ video: Boolean(document.querySelector('[data-testid="studio-video-result"]')), error: Boolean(document.querySelector('[data-testid="studio-error-form"]')), stage: document.querySelector('[data-testid="onboarding-studio"]').getAttribute('data-stage'), runId: document.querySelector('[data-testid="onboarding-studio"]').getAttribute('data-run-id') })`);
    const outputsAfter = fs.existsSync(path.join(userData, 'outputs', 'offline-sandbox')) ? fs.readdirSync(path.join(userData, 'outputs', 'offline-sandbox')).length : 0;
    for (const kw of ['合规词库筛查未通过（strict）', '一键替换安全项', '2 条安全词条', '需按证据手改', '3 条', '不会自动改写', '仅为词库筛查，未命中不代表合规']) assert(blockError.includes(kw), 'strictBlockedErrorHas_' + kw);
    assert(afterBlock.video === false && (afterBlock.runId || '') === '' && outputsAfter === outputsBefore && outputsBefore === 0, 'strictBlockedNoRunOrFilesWritten');
    await assertNoLegacyBackstop('strictBlocked');
    summary.evidence.strictBlocked = { error: blockError, outputsBefore, outputsAfter, afterBlock };
    await cdp.scrollTo('[data-testid="studio-error-form"]');
    await cdp.shot('desktop-03-blocked', shotsDir);
    step('strict_compose_blocked', { error: blockError.slice(0, 150), outputsBefore, outputsAfter, runId: afterBlock.runId || '' });

    // 5) 一键只替换安全项：国家级/销量第一/100%有效 原文保留；摘要仍阻断；再点合成仍拦截；快捷键消失（幂等）
    await cdp.eval(`document.querySelector('[data-testid="studio-line-fix-2"]').click(); true`);
    await cdp.waitFor(`(() => { const ta = document.querySelector('[data-testid="studio-line-2"]'); const hit = document.querySelector('[data-testid="studio-line-hit-2"]'); const sum = document.querySelector('[data-testid="studio-compliance-summary"]'); return ta && ta.value === ${JSON.stringify(SAFE_ONLY_AFTER)} && hit && hit.getAttribute('data-hits') === '3' && hit.getAttribute('data-auto-hits') === '0' && sum.getAttribute('data-compliance-status') === 'blocked' && !document.querySelector('[data-testid="studio-line-fix-2"]'); })()`, 9000, '仅安全项被替换');
    const afterSafe = await cdp.eval(`(() => { const hit = document.querySelector('[data-testid="studio-line-hit-2"]'); const ta = document.querySelector('[data-testid="studio-line-2"]'); const sum = document.querySelector('[data-testid="studio-compliance-summary"]'); return { line: ta.value, hitText: hit.innerText, hits: hit.getAttribute('data-hits'), manualHits: hit.getAttribute('data-manual-hits'), autoHits: hit.getAttribute('data-auto-hits'), summaryStatus: sum.getAttribute('data-compliance-status'), summaryManual: sum.getAttribute('data-manual-count'), summaryAuto: sum.getAttribute('data-auto-count'), fixExists: Boolean(document.querySelector('[data-testid="studio-line-fix-2"]')), noteText: (document.querySelector('[data-testid="studio-line-manual-note-2"]') || {}).innerText || '' }; })()`);
    assert(afterSafe.line === SAFE_ONLY_AFTER && afterSafe.hits === '3' && afterSafe.manualHits === '3' && afterSafe.autoHits === '0', 'oneClickReplacedOnlySafeItems');
    assert(afterSafe.summaryStatus === 'blocked' && afterSafe.summaryManual === '3' && afterSafe.summaryAuto === '0' && afterSafe.fixExists === false, 'afterSafeFixStillBlockedAndNoFixButton');
    for (const kw of ['国家级', '销量第一', '100%有效', '需按证据手改，不会自动改写', '不会纳入一键替换']) assert(afterSafe.hitText.includes(kw), 'manualHitsRemainAfterSafeFix_' + kw);
    assert(!afterSafe.hitText.includes('可快捷替换为'), 'manualOnlyHitHasNoSuggestionAfterSafeFix');
    await assertNoLegacyBackstop('afterSafeFix');
    await cdp.scrollTo('[data-testid="studio-line-hit-2"]');
    await cdp.shot('desktop-04-safe-only-replaced', shotsDir);
    // 再次点合成仍被 strict 拦截（manual 3 条未改）
    await cdp.eval(`document.querySelector('[data-testid="studio-compose-btn"]').click(); true`);
    await sleep(500);
    const stillBlocked = await cdp.eval(`({ error: (document.querySelector('[data-testid="studio-error-form"]') || {}).innerText || '', video: Boolean(document.querySelector('[data-testid="studio-video-result"]')), runId: document.querySelector('[data-testid="onboarding-studio"]').getAttribute('data-run-id') || '' })`);
    const outputsAfterSafe = fs.existsSync(path.join(userData, 'outputs', 'offline-sandbox')) ? fs.readdirSync(path.join(userData, 'outputs', 'offline-sandbox')).length : 0;
    assert(stillBlocked.error.includes('合规词库筛查未通过（strict）') && stillBlocked.error.includes('需按证据手改') && stillBlocked.video === false && stillBlocked.runId === '' && outputsAfterSafe === 0, 'stillBlockedAfterSafeFixNoFiles');
    await cdp.scrollTo('[data-testid="studio-error-form"]');
    await cdp.shot('desktop-05-still-blocked-after-safe', shotsDir);
    summary.evidence.safeOnlyFix = { lineAfter: afterSafe.line, lineBefore: BAD_LINE2, manualRemaining: ['国家级', '销量第一', '100%有效'], summaryStatus: afterSafe.summaryStatus, fixButtonGone: afterSafe.fixExists === false, stillBlockedError: stillBlocked.error };
    step('one_click_safe_only', { lineAfter: afterSafe.line, summaryStatus: afterSafe.summaryStatus, manualHits: afterSafe.manualHits, autoHits: afterSafe.autoHits, fixButtonGone: afterSafe.fixExists === false, stillBlockedNoFiles: stillBlocked.video === false && outputsAfterSafe === 0 });

    // 6) 用户按证据手动改为合规台词 → 标红消失、摘要变绿（仍带免责声明）
    await setInput('studio-line-2', FINAL_LINE2, true);
    await cdp.waitFor(`!document.querySelector('[data-testid="studio-line-hit-2"]') && document.querySelector('[data-testid="studio-compliance-summary"]').getAttribute('data-compliance-status') === 'pass'`, 8000, '手动改合规后筛查通过');
    const manualFixed = await cdp.eval(`({ line: document.querySelector('[data-testid="studio-line-2"]').value, title: document.querySelector('[data-testid="studio-compliance-title"]').innerText, disclaimer: document.querySelector('[data-testid="studio-compliance-disclaimer"]').innerText, summary: document.querySelector('[data-testid="studio-compliance-summary"]').innerText })`);
    assert(manualFixed.line === FINAL_LINE2, 'manualRevisionApplied');
    assert(manualFixed.title.includes('词库筛查通过') && manualFixed.title.includes('未命中不代表合规'), 'manualFixPassTitleWithDisclaimer');
    assert(manualFixed.summary.includes('未命中不代表合规') && manualFixed.disclaimer.includes('未命中不代表合规') && manualFixed.disclaimer.includes('不构成法律意见'), 'passStillShowsDisclaimer');
    assert(!manualFixed.title.includes('合规预检通过'), 'passTitleNeverClaimsCompliance');
    await assertNoLegacyBackstop('manualFixedPass');
    await cdp.scrollTo('[data-testid="studio-compliance-summary"]');
    await cdp.shot('desktop-06-manual-fixed-pass', shotsDir);
    step('manual_fix_pass', { line: manualFixed.line, title: manualFixed.title });

    // 7) 正常合成 1080P 成片（strict 词库筛查通过）
    const tCompose = Date.now();
    await cdp.eval(`document.querySelector('[data-testid="studio-compose-btn"]').click(); true`);
    await cdp.waitFor(`(() => { const v = document.querySelector('[data-testid="studio-video-result"]'); const b = document.querySelector('[data-testid="studio-compose-btn"]'); const st = document.querySelector('[data-testid="onboarding-studio"]'); return Boolean(v) && Number(v.getAttribute('data-compose-calls') || 0) >= 1 && b && !b.textContent.includes('正在') && ['composed', 'exported'].includes(st.getAttribute('data-stage')); })()`, 180000, '首次合成完成');
    summary.timings.firstComposeMs = Date.now() - tCompose;
    const runId = await cdp.eval(`document.querySelector('[data-testid="onboarding-studio"]').getAttribute('data-run-id')`);
    assert(/^sbx_[a-z0-9_]+$/.test(runId || ''), 'composeCreatedRun');
    const st0 = readState(userData, runId);
    assert(st0 && st0.compose && fs.existsSync(st0.compose.mp4Path) && st0.compliance && st0.compliance.status === 'pass' && st0.compliance.ruleVersion === RULE_VERSION && String(st0.compliance.disclaimer || '').includes('未命中不代表合规'), 'composeStateAndScreeningPassWithDisclaimer');
    assert(st0.shots[1].subtitle === FINAL_LINE2, 'manualFixedLineEnteredPipeline');
    const probeRun = spawnSync(path.join(FF, process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'), ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', st0.compose.mp4Path], { encoding: 'utf8', windowsHide: true });
    let probe = {}; try { probe = JSON.parse(probeRun.stdout || '{}'); } catch { /* ignore */ }
    const vStream = (probe.streams || []).find((s) => s.codec_type === 'video') || {}; const aStream = (probe.streams || []).find((s) => s.codec_type === 'audio') || {};
    assert(vStream.codec_name === 'h264' && Number(vStream.width) === 1920 && Number(vStream.height) === 1080 && aStream.codec_name === 'aac', 'composedVideo1080pH264Aac');
    const baseVideoSha = fileSha(st0.compose.mp4Path); const baseFrameSha = st0.frames.dynamicFrames[1].sha256;
    await cdp.waitFor(`Boolean(document.querySelector('[data-testid="studio-asset-btn-2"]'))`, 8000, '分镜卡素材按钮出现');
    await cdp.scrollTo('[data-testid="studio-shot-2"]');
    await cdp.shot('desktop-07-composed', shotsDir);
    summary.evidence.compose = { runId, videoSha256: baseVideoSha, videoBytes: fs.statSync(st0.compose.mp4Path).size, width: vStream.width, height: vStream.height, videoDur: Number(vStream.duration || 0), audioDur: Number(aStream.duration || 0), complianceStatus: st0.compliance.status, complianceRuleVersion: st0.compliance.ruleVersion, complianceDisclaimer: st0.compliance.disclaimer, finalLine: FINAL_LINE2 };
    step('compose_ok', { runId, elapsedMs: summary.timings.firstComposeMs, videoSha256: baseVideoSha.slice(0, 16), compliance: st0.compliance.status });

    // 8) 打开第 2 镜素材面板：已有 A/B 版本 v1/v2 列出
    const openAssetPanel = async () => {
      await cdp.eval(`document.querySelector('[data-testid="studio-asset-btn-2"]').click(); true`);
      await cdp.waitFor(`Boolean(document.querySelector('[data-testid="studio-asset-panel-2"]'))`, 8000, '素材面板出现');
    };
    await openAssetPanel();
    await cdp.waitFor(`Boolean(document.querySelector('[data-testid="studio-asset-ab-2-v1"]'))`, 12000, '已有 A/B 版本列表');
    const abButtons = await cdp.eval(`Array.from(document.querySelectorAll('[data-testid^="studio-asset-ab-2-"]')).map((el) => ({ testid: el.getAttribute('data-testid'), text: el.innerText }))`);
    assert(abButtons.some((b) => b.testid === 'studio-asset-ab-2-v1') && abButtons.some((b) => b.testid === 'studio-asset-ab-2-v2'), 'assetPanelListsExistingABVersions');
    await cdp.scrollTo('[data-testid="studio-shot-2"]');
    await cdp.shot('desktop-08-asset-panel', shotsDir);
    step('asset_panel_open', { abButtons: abButtons.map((b) => b.testid) });

    // 9) 接入已有 A/B v1 + 填理由 → 回灌并重新合成（只重渲染目标镜，0 次新增 TTS）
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
    assert(st1.compliance.status === 'pass' && String(st1.compliance.disclaimer || '').includes('未命中不代表合规') && st1.shotAssetHistory.length === 1 && st1.shotAssetHistory[0].version === 'v1', 'desktopAbV1HistoryAndCompliance');
    const reject1 = st1.reviewLog.filter((r) => r.decision === 'reject').slice(-1)[0];
    assert(reject1 && reject1.targetNodeId === 'shot_2' && String(reject1.note).includes('驳回理由：桌面端接入已有 A/B v1 素材'), 'desktopAbV1ReviewReasonLogged');
    summary.evidence.abV1 = { videoSha256: v1VideoSha, videoBytes: fs.statSync(st1.compose.mp4Path).size, framePath: st1.frames.dynamicFrames[1].path, frameSha256: v1FrameSha, ttsShotSynthCalls: st1.counters.ttsShotSynthCalls, reviewLogCount: st1.reviewLog.length };
    await cdp.scrollTo('[data-testid="studio-shot-2"]');
    await cdp.shot('desktop-09-ab-v1-applied', shotsDir);
    step('desktop_ab_v1_apply', { elapsedMs: summary.timings.applyAbV1Ms, videoSha256: v1VideoSha.slice(0, 16), frameSha256: v1FrameSha.slice(0, 16), ttsCalls: st1.counters.ttsShotSynthCalls });

    // 10) 选本地 PNG（真实 file input）+ 填理由 → 回灌并重新合成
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
    await cdp.shot('desktop-10a-local-png-picked', shotsDir);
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
    await cdp.shot('desktop-10b-local-asset-applied', shotsDir);
    step('desktop_local_png_apply', { elapsedMs: summary.timings.applyLocalPngMs, videoSha256: localVideoSha.slice(0, 16), assetVersion: localFrameRec.assetVersion, frameSha256: localFrameRec.sha256.slice(0, 16) });

    // 11) 撤销恢复上一版（本地图 → 上一版 A/B v1）：成片字节恢复为 A/B v1 回灌成片
    const tUndo = Date.now();
    await openAssetPanel();
    await setInput('studio-asset-reason-2', '撤销本地 PNG，恢复上一版 A/B v1 素材', false);
    await cdp.waitFor(`!document.querySelector('[data-testid="studio-asset-undo-2"]').disabled`, 5000, '撤销按钮可用');
    await cdp.scrollTo('[data-testid="studio-shot-2"]');
    await cdp.shot('desktop-11a-undo-ready', shotsDir);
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
    await cdp.shot('desktop-11-undo-restored-v1', shotsDir);
    step('desktop_undo_restore', { elapsedMs: summary.timings.undoAssetMs, videoSha256: undoVideoSha.slice(0, 16), equalsAbV1Video: undoVideoSha === v1VideoSha, frameSha256: undoFrameRec.sha256.slice(0, 16), notice: noticeUndo.slice(0, 100) });

    // 12) 一键导出离线验收包并独立校验 ZIP（含 pass 合规报告与免责声明）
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
    assert(zip.complianceReport && zip.complianceReport.status === 'pass' && zip.complianceReport.totalHits === 0 && zip.complianceReport.ruleVersion === RULE_VERSION && String(zip.complianceReport.disclaimer || '').includes('未命中不代表合规') && zip.complianceReport.manualFixRequiredCount === 0 && zip.complianceReport.autoFixableCount === 0, 'desktopZipComplianceReportPassWithDisclaimer');
    assert(zip.htmlHasSection && zip.htmlHasPass && zip.htmlHasDisclaimer && !zip.htmlHasWarn && !zip.htmlHasLegacyBackstop, 'desktopZipHtmlScreeningPassSummaryWithDisclaimer');
    assert(zip.shot2Sha === v1FrameSha, 'desktopZipShot2IsRestoredV1Frame');
    assert(zip.videoSha === v1VideoSha, 'desktopZipVideoIsRestoredV1Film');
    assert(exportText.includes('compliance-report.json') && exportText.includes('14'), 'desktopExportNoticeMentionsComplianceReport');
    summary.evidence.export = { zipPath, zipName: st4.delivery.zipName, zipBytes: zip.zipBytes, zipSha256: zip.zipSha256, zipFileCount: zip.fileCount, checkedCount: zip.checkedCount, complianceStatus: zip.complianceReport.status, complianceDisclaimer: zip.complianceReport.disclaimer, shot2Sha: zip.shot2Sha, videoSha: zip.videoSha, exportText: exportText.replace(/\n/g, ' | ').slice(0, 240) };
    await cdp.scrollTo('[data-testid="studio-export-result"]');
    await cdp.shot('desktop-12-exported', shotsDir);
    step('desktop_export', { elapsedMs: summary.timings.exportMs, zipBytes: zip.zipBytes, zipSha256: zip.zipSha256.slice(0, 16), checked: `${zip.checkedCount}/14`, zipFiles: zip.fileCount, complianceStatus: zip.complianceReport.status });

    // 13) 账本与 TTS 复用复核
    assert(st4.reviewLog.length === 7 && st4.reviewLog.filter((r) => r.decision === 'reject').length === 3 && st4.reviewLog.filter((r) => r.decision === 'approve').length === 4, 'desktopReviewLog7With3Rejects');
    assert(st4.counters.ttsShotSynthCalls === 6 && st4.shotAssetHistory.length === 3, 'desktopTotalTtsCallsOnly6AcrossAllAssetOps');
    assert(Array.isArray(cdp.pageErrors) && (cdp.pageErrors.length === 0 || cdp.pageErrors.every((e) => !/TypeError|ReferenceError/.test(e))), 'noPageJsTypeErrors');
    summary.evidence.reviewLog = st4.reviewLog.map((r) => ({ decision: r.decision, targetNodeId: r.targetNodeId || '', reviewerRole: r.reviewerRole || '', note: String(r.note || '').slice(0, 120) }));
    summary.evidence.stateSummary = { runId, sceneId: st4.sceneId, stage: st4.stage, ttsShotSynthCalls: st4.counters.ttsShotSynthCalls, composeCalls: st4.counters.composeCalls, shotAssetHistory: st4.shotAssetHistory.map((h) => ({ action: h.action, version: h.version, undoneVersion: h.undoneVersion || '', undone: h.undone === true, ttsCallsDelta: h.ttsCallsDelta, reusedShots: h.reusedShots })), finalFrame: { assetVersion: undoFrameRec.assetVersion, assetSha256: undoFrameRec.assetSha256, sha256: undoFrameRec.sha256, path: undoFrameRec.path, baseSha256: undoFrameRec.baseSha256 } };
    summary.finishedAt = new Date().toISOString();
    summary.allPassed = Object.values(checks).every((v) => v === true) && Object.keys(checks).length > 0;
    fs.writeFileSync(path.join(OUT, 'desktop-e2e-summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
    console.log('DESKTOP_E2E_SUMMARY ' + JSON.stringify({ allPassed: summary.allPassed, checksCount: Object.keys(checks).length, failedChecks: Object.keys(checks).filter((k) => checks[k] !== true), timings: summary.timings, screenshotsOk: summary.screenshots.filter((s) => !s.startsWith('(failed:')).length, screenshotsFailed: summary.screenshots.filter((s) => s.startsWith('(failed:')) }));
    await killApp();
    process.exit(summary.allPassed ? 0 : 2);
  } catch (err) {
    checks.exception = String(err && err.message ? err.message : err);
    summary.allPassed = false; summary.finishedAt = new Date().toISOString();
    try { summary.pageErrors = cdp ? cdp.pageErrors.slice(-8) : []; } catch { /* ignore */ }
    try { summary.rendererText = cdp ? String(await cdp.eval(`document.body ? document.body.innerText.slice(0, 1800) : ''`)).slice(0, 1800) : ''; } catch { /* ignore */ }
    try { fs.writeFileSync(path.join(OUT, 'desktop-e2e-summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8'); } catch { /* ignore */ }
    try { if (cdp) await cdp.shot('desktop-error-state', shotsDir); } catch { /* ignore */ }
    console.error('DESKTOP_E2E_ERROR', err && err.stack ? err.stack : err);
    await killApp();
    process.exit(1);
  }
}

main().catch(async (err) => { console.error('DESKTOP_E2E_FATAL', err && err.stack ? err.stack : err); process.exitCode = 1; });
