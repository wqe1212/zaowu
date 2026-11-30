'use strict';
/**
 * Google Flow (https://flow.google.com/) 后台受控工作窗专用 Preload：
 * 彻底绕开 Electron executeJavaScript 在 document.readyState==='interactive' 时等待 did-finish-load 导致挂起的底层限制，
 * 通过 ipcRenderer <-> ipcMain 实时回报页面 DOM、按钮坐标、生成出的真实图片/视频 URL，并接收主进程原子操作指令。
 */
const { ipcRenderer } = require('electron');

function getCenterRect(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null;
  const r = el.getBoundingClientRect();
  if (!(r.width > 0 && r.height > 0)) return null;
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) };
}

function collectFlowDomState() {
  const bodyText = document.body?.innerText || '';
  const isLoading = /正\s*在\s*加\s*载|Loading\.\.\./i.test(bodyText);
  const btns = Array.from(document.querySelectorAll('button, [role="button"], a'));
  const startBtn = btns.find((b) => /^(开始使用|Get started|Got it|知道了|Continue)$/i.test((b.innerText || '').trim()));
  const ed = document.querySelector('.ProseMirror, [role="textbox"]');
  const edRect = getCenterRect(ed);
  const newBtn = Array.from(document.querySelectorAll('button')).find((b) => /新建项目|New project/i.test((b.innerText || b.getAttribute('aria-label') || '')))
    || btns.find((b) => /新建项目|New project/i.test((b.innerText || b.getAttribute('aria-label') || '')));
  const projLink = document.querySelector('a[href*="/project/"]');
  const openPanelBtn = location.href.includes('/project/')
    ? btns.find((b) => /right_panel_open|打开智能体|spark/i.test((b.innerText || '') + ' ' + (b.getAttribute('aria-label') || '')))
    : null;
  const submitBtn = document.querySelector('button[aria-label*="开始生成"], button[aria-label*="Generate"], button[aria-label*="Create"], button[aria-label*="Send"]')
    || Array.from(document.querySelectorAll('button')).find((b) => /arrow_forward/i.test(b.innerText || ''));
  const isRunning = Array.from(document.querySelectorAll('button')).some((b) => /\bstop\b|停止/i.test((b.innerText || b.getAttribute('aria-label') || '').trim()));

  const imgs = Array.from(document.querySelectorAll('img')).map((i) => ({
    src: i.src || '',
    w: i.naturalWidth || 0,
    h: i.naturalHeight || 0,
    cls: String(i.className || ''),
  })).filter((i) => i.src);

  const vids = Array.from(document.querySelectorAll('video')).map((v) => ({
    src: v.currentSrc || v.src || (v.querySelector('source')?.src || ''),
    w: v.videoWidth || 0,
    dur: Number.isFinite(v.duration) ? v.duration : 0,
  })).filter((v) => v.src);

  return {
    href: location.href,
    readyState: document.readyState,
    isLoading,
    hasStartModal: Boolean(startBtn),
    hasEditor: Boolean(edRect && edRect.w > 40 && edRect.h > 10),
    editorRect: edRect,
    submitBtnRect: getCenterRect(submitBtn),
    submitBtnDisabled: Boolean(submitBtn?.disabled || submitBtn?.getAttribute('aria-disabled') === 'true'),
    newProjectRect: getCenterRect(newBtn),
    existingProjectHref: projLink?.href || '',
    openPanelRect: getCenterRect(openPanelBtn),
    isRunning,
    imgs,
    vids,
    tailText: bodyText.slice(-320),
  };
}

setInterval(() => {
  try {
    ipcRenderer.send('zaowu:flow-worker:state', collectFlowDomState());
  } catch {}
}, 1200);

ipcRenderer.on('zaowu:flow-worker:cmd', async (_ev, payload = {}) => {
  const { reqId = '', action = '', arg = '' } = payload || {};
  const reply = (res) => {
    try { ipcRenderer.send('zaowu:flow-worker:cmd-reply', { reqId, ...res }); } catch {}
  };
  try {
    if (action === 'ping_state') {
      reply({ ok: true, state: collectFlowDomState() });
      return;
    }
    if (action === 'dismiss_start') {
      const btns = Array.from(document.querySelectorAll('button, [role="button"]'));
      const startBtn = btns.find((b) => /^(开始使用|Get started|Got it|知道了|Continue)$/i.test((b.innerText || '').trim()));
      if (startBtn) startBtn.click();
      reply({ ok: Boolean(startBtn) });
      return;
    }
    if (action === 'click_existing_project') {
      const link = document.querySelector('a[href*="/project/"]');
      if (link) link.click();
      reply({ ok: Boolean(link), href: link?.href || '' });
      return;
    }
    if (action === 'click_new_project') {
      const btns = Array.from(document.querySelectorAll('button, [role="button"], a'));
      const newBtn = Array.from(document.querySelectorAll('button')).find((b) => /新建项目|New project/i.test((b.innerText || b.getAttribute('aria-label') || '')))
        || btns.find((b) => /新建项目|New project/i.test((b.innerText || b.getAttribute('aria-label') || '')));
      if (newBtn) newBtn.click();
      reply({ ok: Boolean(newBtn) });
      return;
    }
    if (action === 'close_backdrop') {
      const bd = document.querySelector('.cdk-overlay-backdrop');
      if (bd) bd.click();
      reply({ ok: Boolean(bd) });
      return;
    }
    if (action === 'set_aspect') {
      const trigger = document.querySelector('button.settings-trigger-button, button[aria-label*="设置触发器"], button[aria-label*="Settings"]');
      if (trigger) {
        trigger.click();
        await new Promise((r) => setTimeout(r, 650));
        const radios = Array.from(document.querySelectorAll('.cdk-overlay-container button[role="radio"], .cdk-overlay-container mat-button-toggle button'));
        const hit = radios.find((b) => (b.innerText || '').includes(String(arg || '16:9')));
        if (hit) hit.click();
        await new Promise((r) => setTimeout(r, 250));
        const bd = document.querySelector('.cdk-overlay-backdrop');
        if (bd) bd.click();
      }
      reply({ ok: true });
      return;
    }
    if (action === 'fetch_blob') {
      const res = await fetch(String(arg || ''));
      const ab = await res.arrayBuffer();
      const bytes = new Uint8Array(ab);
      let bin = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      reply({ ok: true, b64: btoa(bin), ct: res.headers.get('content-type') || '' });
      return;
    }
    reply({ ok: false, error: `未知指令: ${action}` });
  } catch (err) {
    reply({ ok: false, error: err?.message || String(err) });
  }
});
