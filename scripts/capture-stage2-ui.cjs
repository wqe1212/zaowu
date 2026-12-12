'use strict';
/**
 * 采集造物桌面端真实界面截图（阶段 2 成品 2 素材）。
 * 用 CDP 驱动真实 Electron 主窗口，只做视图切换与截图，不改任何数据。
 *
 * 用法：node scripts/capture-stage2-ui.cjs [--user-data-dir=...] [--out=...]
 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const ROOT = path.resolve(__dirname, '..');
const args = {};
for (const token of process.argv.slice(2)) {
  if (!token.startsWith('--')) continue;
  const eq = token.indexOf('=');
  if (eq > 0) args[token.slice(2, eq)] = token.slice(eq + 1);
  else args[token.slice(2)] = true;
}
const userDataDir = path.resolve(String(args['user-data-dir'] || path.join(process.env.APPDATA || '', '造物 ZaoWu')));
const OUT = path.resolve(String(args.out || path.join(ROOT, 'outputs', 'stage2-ui', new Date().toISOString().replace(/[:.]/g, '-'))));
fs.mkdirSync(OUT, { recursive: true });
const PORT = Number(args.port || 9333);

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function httpJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let data = '';
      res.on('data', (d) => { data += d; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

async function waitPageTarget(timeoutMs = 40000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const list = await httpJson(`http://127.0.0.1:${PORT}/json/list`);
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch {}
    await sleep(400);
  }
  throw new Error('等待 Electron CDP 端口就绪超时');
}

function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let seq = 0;
  const pending = new Map();
  ws.on('message', (raw) => {
    let msg = null;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
      else resolve(msg.result);
    }
  });
  const opened = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 15000);
    ws.once('open', () => { clearTimeout(timer); resolve(); });
    ws.once('error', (err) => { clearTimeout(timer); reject(err); });
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP ${method} 超时`)); }, 30000);
    pending.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
  return opened.then(async () => {
    await send('Page.enable');
    await send('Runtime.enable');
    return {
      send,
      async eval(expr) {
        const res = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
        if (res.exceptionDetails) {
          throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'JS error');
        }
        return res.result?.value;
      },
      async waitFor(expr, timeout = 30000) {
        const start = Date.now();
        while (Date.now() - start < timeout) {
          try { if (await this.eval(expr)) return true; } catch {}
          await sleep(250);
        }
        return false;
      },
      async shot(name) {
        try { await this.send('Page.bringToFront'); } catch {}
        await sleep(300);
        const { data } = await this.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
        const file = path.join(OUT, `${name}.png`);
        fs.writeFileSync(file, Buffer.from(data, 'base64'));
        return file;
      },
      close() { try { ws.close(); } catch {} },
    };
  });
}

async function main() {
  const electronPath = require('electron');
  const child = spawn(String(electronPath), ['.', `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*', `--user-data-dir=${userDataDir}`], {
    cwd: ROOT,
    env: { ...process.env, ELECTRON_ENABLE_LOGGING: '0' },
    stdio: 'ignore',
    windowsHide: false,
  });
  let cdp = null;
  const report = { out: OUT, steps: [] };
  try {
    console.log('[UI] waiting CDP ...');
    const page = await waitPageTarget();
    console.log('[UI] connecting', page.webSocketDebuggerUrl);
    cdp = await connectCdp(page.webSocketDebuggerUrl);
    console.log('[UI] connected');
    const ready = await cdp.waitFor("Boolean(document.querySelector('.mac-ide-three-col') || document.querySelector('.mac-app'))", 40000);
    await sleep(1200);
    await cdp.eval(`(async function(){ try { if (window.zaowuAPI && window.zaowuAPI.updateUiPrefs) { await window.zaowuAPI.updateUiPrefs({ onboarded: true }); } } catch(e){} return true; })()`).catch(() => {});
    for (let attempt = 0; attempt < 4; attempt++) {
      const closed = await cdp.eval(`(function(){
        var ovs = Array.from(document.querySelectorAll('.zw-ov'));
        if (!ovs.length) return 'none';
        var top = ovs[ovs.length - 1];
        var btn = top.querySelector('.zw-big-h .zw-ib') || top.querySelector('button[title*="跳过"]') || top.querySelector('button[aria-label*="关闭"]') || top.querySelector('.zw-ib');
        if (btn) { btn.click(); return 'clicked-close'; }
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return 'sent-esc';
      })()`);
      report.steps.push({ name: 'dismiss-wizard-' + attempt, result: closed });
      if (closed === 'none') break;
      await sleep(700);
    }
    report.steps.push({ name: 'ready', ok: ready, text: String(await cdp.eval('document.body.innerText').catch(() => '')).slice(0, 400) });
    await cdp.shot('01-workbench');

    const dispatch = async (id) => {
      const res = await cdp.eval(`window.zaowuAPI && window.zaowuAPI.dispatchCommand ? window.zaowuAPI.dispatchCommand(${JSON.stringify(id)}, {}, 'automation').then(r => JSON.stringify(r)).catch(e => 'ERR:' + e.message) : 'NO_API'`);
      return res;
    };

    report.steps.push({ name: 'view-expert', result: await dispatch('view-expert') });
    await sleep(1600);
    const openMarket = await cdp.eval(`(function(){var b=Array.from(document.querySelectorAll('button')).find(function(x){return /SOP|模板/.test(x.textContent||'') && x.getBoundingClientRect().width>40 && x.getBoundingClientRect().height>20;}); if(b){b.click();return (b.textContent||'').trim().slice(0,60);} return '';})()`);
    report.steps.push({ name: 'open-sop-market', result: openMarket });
    await sleep(1400);
    const picked = await cdp.eval(`(function(){var all=Array.from(document.querySelectorAll('button,div'));var n=all.find(function(x){return /新品发布/.test(x.textContent||'') && x.getBoundingClientRect().height>36 && x.getBoundingClientRect().width>120;});if(n){var b=n.closest('button')||n;b.click();return (b.textContent||'').trim().slice(0,80);} return '';})()`);
    report.steps.push({ name: 'pick-dual-loop-template', result: picked });
    await sleep(2000);
    await cdp.shot('02-expert-canvas');

    report.steps.push({ name: 'view-inf', result: await dispatch('view-inf') });
    await sleep(1500);
    const synced = await cdp.eval(`(function(){var b=Array.from(document.querySelectorAll('button')).find(function(x){return /同步画布|To canvas/.test(x.textContent||'');});if(b){b.click();return true;} return false;})()`);
    report.steps.push({ name: 'sync-to-canvas', result: synced });
    await sleep(2600);
    await cdp.shot('03-infinite-canvas');

    const clicked3d = await cdp.eval(`(function(){var el=document.querySelector('.mac-lib-3d-box')||Array.from(document.querySelectorAll('button,div')).find(function(n){return /3D/.test(n.textContent||'')&&n.getBoundingClientRect().width>80&&n.getBoundingClientRect().height>40;}); if(el){var b=el.closest('button')||el;b.click(); return true;} return false;})()`);
    await sleep(1800);
    report.steps.push({ name: 'stage3d', clicked: clicked3d });
    await cdp.shot('04-stage3d');

    report.steps.push({ name: 'cfg-model', result: await dispatch('cfg-model') });
    await sleep(1600);
    await cdp.shot('05-model-hub');
    await cdp.eval(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); true`).catch(() => {});
    await sleep(600);

    await cdp.eval(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true})); true`).catch(() => {});
    await sleep(900);
    await cdp.shot('06-command-palette');
    await cdp.eval(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); true`).catch(() => {});

    report.steps.push({ name: 'final-text', text: String(await cdp.eval('document.body.innerText').catch(() => '')).slice(0, 1200) });
  } finally {
    try { cdp?.close(); } catch {}
    try { child.kill('SIGTERM'); } catch {}
    fs.writeFileSync(path.join(OUT, 'ui-capture-report.json'), JSON.stringify(report, null, 2), 'utf8');
    // 给 Electron 一点时间正常退出
    await sleep(1200);
    try { child.kill('SIGKILL'); } catch {}
  }
  console.log(`[OK] UI screenshots saved to ${OUT}`);
}

main().catch((err) => {
  console.error(`[FAIL] ${err?.stack || err?.message || err}`);
  process.exit(1);
});
