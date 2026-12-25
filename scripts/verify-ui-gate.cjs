'use strict';

/**
 * WP-0 UI-DRC 实机视觉与边缘态自动化质检门禁（npm run verify:ui-gate）
 *
 * 使用 playwright-core 直驱本机 Electron 41 真实主进程 + 渲染进程（零额外浏览器下载）：
 * 1. 在隔离 --user-data-dir 预埋极端 Fuzz 测试数据（超长模型名、超长中文画布名、9:16 竖卡/视频卡等）；
 * 2. 覆盖暗黑/浅色 × 1080×720 / 1440×900 视口，点击展开全部弹窗/下拉/抽屉/右键菜单/设计工作室/时间线/命令面板；
 * 3. 对每个展开态执行 DOM getBoundingClientRect() 几何溢出、裁切、越界、原生 <select> 残留与 fatalErrors 硬断言；
 * 4. 输出完整 JSON 报告与 12 组全展开态 PNG 截图至 docs/audit/ui-gate/。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'docs/audit/ui-gate');
const REPORT_PATH = path.join(OUT_DIR, 'report.json');

const LONG_MODEL_ID = 'antigravity-nano-banana-pro-4k-preview';
const LONG_BOARD_NAME = '超长中文测试画布_赛博长安雨夜追逐第01集分镜精修与角色三视图锁角总览';

function seedTestUserData(userDataDir) {
  fs.mkdirSync(userDataDir, { recursive: true });
  const boardsDir = path.join(userDataDir, 'infinite-boards');
  fs.mkdirSync(boardsDir, { recursive: true });

  // 预埋一份符合 config-store 真实结构的配置（含超长模型名与多槽位服务商）
  const cfg = {
    version: 3,
    onboardingCompleted: true,
    uiPrefs: {
      themePrefs: { mode: 'dark' },
      lang: 'zh-CN',
    },
    slotBindings: {
      llm: { providerId: 'gemini', modelId: 'gemini-3-pro' },
      image: { providerId: 'gemini', modelId: LONG_MODEL_ID },
      video: { providerId: 'ark', modelId: 'doubao-seedance-1-5-pro' },
      tts: { providerId: 'custom_tts_1', modelId: 'tts-1-hd' },
    },
    providers: {
      gemini: {
        id: 'gemini',
        type: 'acp',
        name: 'Gemini / Antigravity',
        enabled: true,
        baseUrl: 'acp://gemini',
        binaryPath: 'D:\\claude code  专属\\tools\\very-long-nested-folder\\antigravity\\bin\\agy-cli-wrapper.cmd',
        cachedModels: [
          { id: 'gemini-3-pro', name: 'Gemini 3 Pro', kind: 'llm', owner: 'gemini' },
          { id: LONG_MODEL_ID, name: `[Gemini] ${LONG_MODEL_ID}`, kind: 'image', owner: 'gemini' },
          { id: 'antigravity-nano-banana', name: 'Antigravity Nano Banana 生图（会员额度）', kind: 'image', owner: 'gemini' },
        ],
      },
      ark: {
        id: 'ark',
        type: 'api',
        name: '火山方舟 Ark（长名称压测通道）',
        enabled: true,
        baseUrl: 'https://ark.cn-beijing.volces.com/api/v3/very/long/endpoint/path/for/overflow/check',
        cachedModels: [
          { id: 'doubao-seedream-4-5', name: 'Doubao Seedream 4.5 4K', kind: 'image', owner: 'ark' },
          { id: 'doubao-seedance-1-5-pro', name: 'Doubao Seedance 1.5 Pro', kind: 'video', owner: 'ark' },
        ],
      },
      chatgpt: {
        id: 'chatgpt',
        type: 'acp',
        name: 'ChatGPT / Codex',
        enabled: true,
        baseUrl: 'acp://chatgpt',
        cachedModels: [
          { id: 'codex-image-gen', name: 'ChatGPT / Codex 原生生图（会员额度）', kind: 'image', owner: 'chatgpt' },
        ],
      },
    },
  };
  fs.writeFileSync(path.join(userDataDir, 'zaowu-config.json'), JSON.stringify(cfg, null, 2), 'utf8');

  // 预埋一份包含 9:16 竖卡、视频卡、超长中文画布名的画板
  const boardId = 'board_ui_gate_fuzz';
  const board = {
    id: boardId,
    title: LONG_BOARD_NAME,
    titleLocked: false,
    updatedAt: new Date().toISOString(),
    nodes: [
      {
        id: 'card_portrait_1',
        type: 'card',
        position: { x: 80, y: 80 },
        data: {
          kind: 'image',
          title: '女主林清越三视图锁角主视觉设定卡（9:16 竖屏超长标题测试）',
          prompt: '电影级赛博长安雨夜霓虹霓裳古风少女三视图，超精细布料纹理与光影反射，4K 电影质感构图',
          aspectRatio: '9:16',
          resolution: '4K',
          model: LONG_MODEL_ID,
          providerId: 'gemini',
          status: 'prompted',
        },
      },
      {
        id: 'card_video_1',
        type: 'card',
        position: { x: 380, y: 80 },
        data: {
          kind: 'video',
          title: '镜头 01 · 雨夜长安飞檐追逐航拍推镜',
          prompt: '高速穿梭在霓虹灯笼与雨幕之间的古风飞檐长镜头，电影感慢门',
          aspectRatio: '16:9',
          resolution: '1080p',
          duration: 5,
          model: 'doubao-seedance-1-5-pro',
          providerId: 'ark',
          status: 'done',
          audioMode: 'native_bgm',
          videoUrl: '',
        },
      },
    ],
    edges: [{ id: 'e1', source: 'card_portrait_1', target: 'card_video_1' }],
  };
  fs.writeFileSync(path.join(boardsDir, `${boardId}.json`), JSON.stringify(board, null, 2), 'utf8');
  fs.writeFileSync(path.join(boardsDir, 'default-board.json'), JSON.stringify({ ...board, id: 'default-board' }, null, 2), 'utf8');
  return { boardId };
}

async function auditDomGeometry(page, sceneName, options = {}) {
  return page.evaluate(({ sceneName: name, opts }) => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const violations = [];

    const isVisible = (el) => {
      if (!el || el.nodeType !== 1) return false;
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    };

    // 1. 原生 <select> 硬封杀
    const nativeSelects = Array.from(document.querySelectorAll('select')).filter(isVisible);
    if (nativeSelects.length > 0) {
      violations.push({
        type: 'NATIVE_SELECT_PRESENT',
        scene: name,
        count: nativeSelects.length,
        detail: nativeSelects.slice(0, 5).map((s) => s.className || s.name || s.outerHTML.slice(0, 80)),
      });
    }

    // 2. 文档根级水平溢出
    const docOverflow = document.documentElement.scrollWidth - vw;
    if (docOverflow > 2) {
      violations.push({
        type: 'ROOT_HORIZONTAL_OVERFLOW',
        scene: name,
        overflowPx: Math.round(docOverflow),
      });
    }

    // 3. 药丸/标签页/按钮/徽章/工具栏溢出与文字裁切
    const checkSelectors = [
      '.zw-set-tabs',
      '.zw-pv-slots',
      '.zw-pv-slot-card',
      '.zw-pv-row',
      '.zw-seg',
      '.zw-ds-toolbar',
      '.zw-top',
      '.zw-pfoot',
      '.zw-inf-tools-dock',
      '.zw-inf-tl-head',
      '.zw-tl-toolbar',
    ];
    for (const sel of checkSelectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (!isVisible(el)) continue;
        const st = window.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        // 如果容器超出视口右边界
        if (r.right > vw + 2) {
          violations.push({
            type: 'ELEMENT_OUTSIDE_VIEWPORT_RIGHT',
            scene: name,
            selector: sel,
            right: Math.round(r.right),
            vw,
          });
        }
        // 如果非显式滚动容器但内容水平溢出 > 3px
        const overflowX = el.scrollWidth - el.clientWidth;
        const allowsScroll = st.overflowX === 'auto' || st.overflowX === 'scroll';
        if (overflowX > 3 && !allowsScroll) {
          violations.push({
            type: 'CONTAINER_HORIZONTAL_CLIP',
            scene: name,
            selector: sel,
            overflowPx: Math.round(overflowX),
            text: (el.innerText || '').trim().slice(0, 60),
          });
        }
        // 如果是隐形滚动条的水平溢出（例如 .zw-set-tabs / .zw-ds-toolbar / .zw-inf-tools-dock / .zw-tl-toolbar 吞掉了按钮）
        if (
          overflowX > 6 &&
          (
            sel === '.zw-set-tabs'
            || sel === '.zw-ds-toolbar'
            || sel === '.zw-inf-tools-dock'
            || sel === '.zw-inf-tl-head'
            || sel === '.zw-tl-toolbar'
            || sel === '.zw-seg'
          )
        ) {
          violations.push({
            type: 'HIDDEN_SCROLL_SWALLOWED_CONTROLS',
            scene: name,
            selector: sel,
            overflowPx: Math.round(overflowX),
          });
        }
      }
    }

    // 4. 所有可见按钮/药丸/徽章不能被压成畸形或超宽裁切
    const pillEls = document.querySelectorAll(
      '.zw-set-tab, .zw-pv-slot-meta button, .zw-pv-model-acts button, .zw-ds-toolbar button, .zw-ds-kind-grid button, .zw-ds-left button, .zw-inf-tl-head button, .zw-tl-toolbar button',
    );
    for (const el of pillEls) {
      if (!isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.right > vw + 2 || r.left < -2) {
        violations.push({
          type: 'CONTROL_OUT_OF_VIEWPORT',
          scene: name,
          text: (el.innerText || '').trim().slice(0, 40),
          rect: { l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width) },
          vw,
        });
      }
      if (el.scrollWidth - el.clientWidth > 4) {
        violations.push({
          type: 'CONTROL_TEXT_CLIPPED',
          scene: name,
          text: (el.innerText || '').trim().slice(0, 40),
          overflowPx: Math.round(el.scrollWidth - el.clientWidth),
        });
      }
    }

    // 4b. 杜绝 UI 渲染出 [object Object]
    if (/\[object Object\]/.test(document.body.innerText || '')) {
      violations.push({
        type: 'RAW_OBJECT_OBJECT_RENDERED',
        scene: name,
      });
    }

    // 4c. 杜绝研发黑话外露到用户界面
    const jargonHits = ['一等公民活产物', '智能安全放行'].filter((w) => (document.body.innerText || '').includes(w));
    if (jargonHits.length > 0) {
      violations.push({
        type: 'INTERNAL_JARGON_EXPOSED',
        scene: name,
        words: jargonHits,
      });
    }

    // 4d. WCAG 2.1 真实文本对比度检查（普通文本 >= 4.5，大字 >= 3.0）
    const parseRgba = (raw) => {
      const m = String(raw || '').match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
      if (!m) return null;
      return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
    };
    const compositeOver = (fg, bg) => {
      const a = fg.a;
      return {
        r: fg.r * a + bg.r * (1 - a),
        g: fg.g * a + bg.g * (1 - a),
        b: fg.b * a + bg.b * (1 - a),
        a: 1,
      };
    };
    const resolveEffectiveBg = (el) => {
      const layers = [];
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const c = parseRgba(window.getComputedStyle(cur).backgroundColor);
        if (c && c.a > 0.01) layers.push(c);
        cur = cur.parentElement;
      }
      const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      let base = isDark ? { r: 14, g: 15, b: 17, a: 1 } : { r: 246, g: 246, b: 244, a: 1 };
      for (let i = layers.length - 1; i >= 0; i -= 1) {
        base = compositeOver(layers[i], base);
      }
      return base;
    };
    const relLuminance = ({ r, g, b }) => {
      const toLin = (c) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
    };
    const contrastRatio = (c1, c2) => {
      const l1 = relLuminance(c1);
      const l2 = relLuminance(c2);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const wcagSamples = [];
    const wcagSeen = new Set();
    const wcagEls = document.querySelectorAll('.zw-sub, .zw-desc, .zw-ds-sub, .zw-set-tab, .zw-pv-slot-meta, .zw-flow-tab, .zw-ds-section-label, .zw-tl-btn, small, p');
    for (const el of wcagEls) {
      if (!isVisible(el)) continue;
      if (el.closest('button:disabled, [aria-disabled="true"], .is-disabled')) continue;
      const txt = (el.innerText || '').trim();
      if (!txt || txt.length < 2) continue;
      const st = window.getComputedStyle(el);
      if (parseFloat(st.opacity) < 0.85) continue;
      const fgRaw = parseRgba(st.color);
      if (!fgRaw || fgRaw.a < 0.5) continue;
      const bg = resolveEffectiveBg(el);
      const fg = fgRaw.a < 0.99 ? compositeOver(fgRaw, bg) : fgRaw;
      const ratio = contrastRatio(fg, bg);
      const fsPx = parseFloat(st.fontSize) || 13;
      const fw = parseInt(st.fontWeight, 10) || 400;
      const isLarge = fsPx >= 18 || (fsPx >= 14 && fw >= 700);
      const minRatio = isLarge ? 3.0 : 4.5;
      if (ratio < minRatio) {
        const key = `${st.color}|${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)}`;
        if (!wcagSeen.has(key)) {
          wcagSeen.add(key);
          wcagSamples.push({
            text: txt.slice(0, 32),
            ratio: Number(ratio.toFixed(2)),
            minRatio,
            color: st.color,
          });
        }
      }
    }
    if (wcagSamples.length > 0) {
      violations.push({
        type: 'WCAG_LOW_CONTRAST',
        scene: name,
        count: wcagSamples.length,
        samples: wcagSamples.slice(0, 6),
      });
    }

    // 5. 展开态浮层/菜单/Listbox 必须在视口边界内，严禁被父容器切掉或冲出屏幕
    const popperSelectors = [
      '[role="listbox"]',
      '[role="menu"]',
      '[data-radix-popper-content-wrapper]',
      '.zw-menu',
      '.zw-ctx-menu',
    ];
    for (const sel of popperSelectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (!isVisible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.left < -2 || r.top < -2 || r.right > vw + 2 || r.bottom > vh + 2) {
          violations.push({
            type: 'POPOVER_OUT_OF_VIEWPORT',
            scene: name,
            selector: sel,
            rect: { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) },
            viewport: { vw, vh },
          });
        }
      }
    }

    // 6. 设计工作室预览底边裁切专项检查
    if (opts.checkDesignStudio) {
      const stage = document.querySelector('.zw-ds-stage');
      const shell = document.querySelector('.zw-ds-frame-shell');
      const teq = document.querySelector('.zw-ds-teq-bar');
      if (stage && shell && isVisible(shell)) {
        const sr = stage.getBoundingClientRect();
        const fr = shell.getBoundingClientRect();
        if (fr.bottom > sr.bottom - 2 || fr.top < sr.top - 2) {
          violations.push({
            type: 'DESIGN_STUDIO_PREVIEW_CLIPPED',
            scene: name,
            stageRect: { t: Math.round(sr.top), b: Math.round(sr.bottom), h: Math.round(sr.height) },
            frameRect: { t: Math.round(fr.top), b: Math.round(fr.bottom), h: Math.round(fr.height) },
          });
        }
        if (teq && isVisible(teq)) {
          const tr = teq.getBoundingClientRect();
          if (fr.bottom > tr.top + 2) {
            violations.push({
              type: 'DESIGN_STUDIO_PREVIEW_OVERLAPS_TEQ_BAR',
              scene: name,
              frameBottom: Math.round(fr.bottom),
              teqTop: Math.round(tr.top),
            });
          }
          if (tr.bottom > sr.bottom + 2) {
            violations.push({
              type: 'DESIGN_STUDIO_TEQ_BAR_CLIPPED',
              scene: name,
              teqBottom: Math.round(tr.bottom),
              stageBottom: Math.round(sr.bottom),
            });
          }
        }
      }
    }

    // 7. 无限画布 PromptToolbar 与时间线抽屉冲突检查 + 浮动控件与卡片碰撞 + 时间线轨道可视高度
    if (opts.checkCanvasPromptTimeline) {
      const pbody = document.querySelector('.zw-pbody');
      const promptBar = document.querySelector('.zw-inf-prompt');
      const tlDrawer = document.querySelector('.zw-inf-tl-drawer');
      if (pbody && promptBar && isVisible(promptBar)) {
        const br = pbody.getBoundingClientRect();
        const pr = promptBar.getBoundingClientRect();
        if (pr.top < br.top - 2) {
          violations.push({
            type: 'PROMPT_TOOLBAR_CLIPPED_TOP',
            scene: name,
            promptTop: Math.round(pr.top),
            pbodyTop: Math.round(br.top),
          });
        }
        if (tlDrawer && isVisible(tlDrawer)) {
          const tlr = tlDrawer.getBoundingClientRect();
          if (pr.bottom > tlr.top + 4) {
            violations.push({
              type: 'PROMPT_TOOLBAR_OVERLAPS_TIMELINE',
              scene: name,
              promptBottom: Math.round(pr.bottom),
              timelineTop: Math.round(tlr.top),
            });
          }
        }
      }
      // 严禁任何可见画布裸露 React Flow 开源库水印
      for (const attrEl of document.querySelectorAll('.react-flow__attribution')) {
        if (isVisible(attrEl)) {
          violations.push({
            type: 'THIRD_PARTY_ATTRIBUTION_EXPOSED',
            scene: name,
            text: (attrEl.innerText || '').trim().slice(0, 40),
          });
        }
      }
      // 时间线展开时：验证 --zw-tl-offset 真实生效（防止重复 style prop 静默覆盖），且新手大横幅自动退让
      if (tlDrawer && isVisible(tlDrawer) && pbody) {
        const tlOffsetVal = window.getComputedStyle(pbody).getPropertyValue('--zw-tl-offset').trim();
        if (!tlOffsetVal) {
          violations.push({
            type: 'TIMELINE_OFFSET_CSS_VAR_MISSING',
            scene: name,
          });
        }
        const hintEl = pbody.querySelector('.zw-ctx-hint');
        if (hintEl && isVisible(hintEl)) {
          violations.push({
            type: 'TIMELINE_OPEN_HINT_BANNER_CLUTTER',
            scene: name,
            hintHeightPx: Math.round(hintEl.getBoundingClientRect().height),
          });
        }
      }
      // 时间线展开时轨道可视区不得被多行工具栏挤扁（最小可视高度 >= 84px）
      if (tlDrawer && isVisible(tlDrawer)) {
        const tlScroll = tlDrawer.querySelector('.zw-tl-scroll');
        const tlTracks = tlDrawer.querySelector('.zw-tl-tracks');
        const drawerRect = tlDrawer.getBoundingClientRect();
        if (tlScroll && isVisible(tlScroll)) {
          const sr = tlScroll.getBoundingClientRect();
          const visibleBottom = Math.min(sr.bottom, drawerRect.bottom, vh);
          const visibleScrollH = visibleBottom - sr.top;
          if (visibleScrollH < 84) {
            violations.push({
              type: 'TIMELINE_TRACKS_CRUSHED',
              scene: name,
              visibleHeightPx: Math.round(visibleScrollH),
              minRequiredPx: 84,
            });
          }
        } else if (tlTracks && isVisible(tlTracks)) {
          const tr = tlTracks.getBoundingClientRect();
          const visibleH = Math.min(tr.bottom, drawerRect.bottom, vh) - tr.top;
          if (visibleH < 84) {
            violations.push({
              type: 'TIMELINE_TRACKS_CRUSHED',
              scene: name,
              visibleHeightPx: Math.round(visibleH),
              minRequiredPx: 84,
            });
          }
        }
      }
      // 浮动工具坞不得压盖可见卡片标题或节点主体超过 8px
      const dock = document.querySelector('.zw-inf-tools-dock');
      if (dock && isVisible(dock)) {
        const dr = dock.getBoundingClientRect();
        for (const nodeEl of document.querySelectorAll('.react-flow__node')) {
          if (!isVisible(nodeEl)) continue;
          const nr = nodeEl.getBoundingClientRect();
          const ox = Math.min(dr.right, nr.right) - Math.max(dr.left, nr.left);
          const oy = Math.min(dr.bottom, nr.bottom) - Math.max(dr.top, nr.top);
          if (ox > 8 && oy > 8) {
            violations.push({
              type: 'ELEMENT_OVERLAP_COLLISION',
              scene: name,
              overlay: '.zw-inf-tools-dock',
              target: (nodeEl.innerText || '').trim().slice(0, 36),
              overlapPx: { x: Math.round(ox), y: Math.round(oy) },
            });
          }
        }
      }
    }

    return {
      viewport: { vw, vh },
      nativeSelectCount: nativeSelects.length,
      violations,
    };
  }, { sceneName, opts: options });
}

async function safeScreenshot(page, fileName) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const outPath = path.join(OUT_DIR, fileName);
  await page.screenshot({ path: outPath });
  return { file: `docs/audit/ui-gate/${fileName}`, bytes: fs.statSync(outPath).size };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const distIndex = path.join(ROOT, 'dist', 'index.html');
  if (!fs.existsSync(distIndex)) {
    throw new Error('缺少 dist/index.html，请先运行 npm run build');
  }

  const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-ui-gate-'));
  seedTestUserData(tmpUserData);

  const electronBin = require('electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  // 严格后台静默隔离模式：不弹窗、不抢前台焦点、不打断用户当前使用的应用
  env.ZAOWU_HIDE_WINDOW = '1';
  env.ZAOWU_DISABLE_AUTO_UPDATER = '1';

  const report = {
    startedAt: new Date().toISOString(),
    root: ROOT,
    fatalErrors: [],
    scenes: [],
    screenshots: [],
    totalViolations: 0,
    ok: false,
  };

  let appInst = null;
  try {
    appInst = await electron.launch({
      executablePath: electronBin,
      args: [ROOT, `--user-data-dir=${tmpUserData}`],
      env,
      timeout: 45000,
    });

    // 等待主窗口（跳过 splash data: URL）
    let page = null;
    for (let i = 0; i < 40; i += 1) {
      const wins = appInst.windows();
      const found = wins.find((w) => {
        const u = w.url();
        return u && !u.startsWith('data:text/html');
      });
      if (found) {
        page = found;
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!page) {
      page = await appInst.firstWindow();
    }

    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('.zw-top, #root > *', { timeout: 20000 });
    await page.waitForTimeout(1200);

    page.on('pageerror', (err) => {
      report.fatalErrors.push({ type: 'pageerror', message: String(err?.message || err) });
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // 忽略离线环境预期失败的远端检查
        if (!/ERR_CONNECTION_REFUSED|net::ERR_/i.test(text)) {
          report.fatalErrors.push({ type: 'console.error', message: text });
        }
      }
    });

    const setWinSize = async (w, h) => {
      await appInst.evaluate(({ BrowserWindow }, { width, height }) => {
        const wins = BrowserWindow.getAllWindows().filter((x) => !x.isDestroyed());
        const main = wins.find((x) => !x.webContents.getURL().startsWith('data:')) || wins[0];
        if (main) {
          // 屏幕外无焦点真渲染：不弹窗、不抢焦点、不占任务栏，同时保持合成器出帧以便高清截图
          main.setSkipTaskbar(true);
          main.setFocusable(false);
          main.setMinimumSize(960, 640);
          main.setPosition(-32000, -32000);
          main.setContentSize(width, height);
          if (!main.isVisible()) main.showInactive();
        }
      }, { width: w, height: h });
      await page.waitForTimeout(350);
    };

    const runScene = async (name, screenshotFile, opts = {}) => {
      await page.waitForTimeout(250);
      const audit = await auditDomGeometry(page, name, opts);
      const shot = await safeScreenshot(page, screenshotFile);
      report.screenshots.push({ scene: name, ...shot });
      report.scenes.push({ name, ...audit });
      report.totalViolations += audit.violations.length;
      return audit;
    };

    // 场景 1 & 2：1080×720 暗黑 / 浅色主壳层
    await setWinSize(1080, 720);
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await runScene('01-shell-1080-dark', '01-shell-1080-dark.png');

    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
    await runScene('02-shell-1080-light', '02-shell-1080-light.png');
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));

    // 场景 3 & 4：设置弹窗 → 模型中心（1080px 暗黑 & 服务商详情）
    const settingsBtn = page.locator('.zw-sb-rail button[title*="设置"], .zw-sb-rail button[title*="Settings"], .zw-sb-rail button.zw-ib').last();
    await settingsBtn.click();
    await page.waitForSelector('.zw-sheet', { timeout: 8000 });
    await page.waitForTimeout(350);

    // 切到模型中心页签
    const modelTab = page.locator('.zw-snav button, .zw-set-tab').filter({ hasText: /模型|Models|服务商/i }).first();
    if (await modelTab.count()) {
      await modelTab.click();
      await page.waitForTimeout(350);
    }
    // 尝试展开第一个自定义模型选择器或下拉框
    const firstTrigger = page.locator('.zw-pv-slot-card [role="combobox"], .zw-pv-slot-card button[aria-haspopup]').first();
    if (await firstTrigger.count()) {
      await firstTrigger.click().catch(() => {});
      await page.waitForTimeout(250);
    }
    await runScene('03-settings-modelhub-1080', '03-settings-modelhub-1080.png');
    // 关闭已打开的模型选择器，保持设置弹窗开启
    if (await firstTrigger.count()) {
      await firstTrigger.click().catch(() => {});
      await page.waitForTimeout(200);
    }

    // 点开一个服务商详情（检测 4 按钮行 + 长 URL + .zw-seg 分段条）
    const pvRow = page.locator('.zw-pv-row').first();
    if (await pvRow.count()) {
      await pvRow.click().catch(() => {});
      await page.waitForTimeout(350);
    }
    await runScene('04-settings-provider-detail-1080', '04-settings-provider-detail-1080.png');

    // 关闭设置弹窗
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(200);
    const closeSetBtn = page.locator('.zw-sheet button[title*="关闭"], .zw-sheet button[aria-label*="关闭"], .zw-sheet .zw-ib').first();
    if (await closeSetBtn.count() && await closeSetBtn.isVisible().catch(() => false)) {
      await closeSetBtn.click().catch(() => {});
      await page.waitForTimeout(250);
    }
    // 如果仍开着，点击遮罩关闭
    if (await page.locator('.zw-sheet').isVisible().catch(() => false)) {
      await page.mouse.click(8, 8).catch(() => {});
      await page.waitForTimeout(250);
    }

    // 场景 5：1440×900 无限画布 + 选中卡片（检查原生 select / PromptToolbar / 卡片标题）
    await setWinSize(1440, 900);
    const infBtn = page.locator('.zw-top button').filter({ hasText: /无限画布|Infinite/i }).first();
    await infBtn.click();
    await page.waitForSelector('.react-flow, .zw-inf-tools-dock', { timeout: 12000 });
    await page.waitForTimeout(500);
    const cardNode = page.locator('.react-flow__node').first();
    if (await cardNode.count()) {
      await cardNode.click().catch(() => {});
      await page.waitForTimeout(400);
    }
    await runScene('05-canvas-card-selected-1440', '05-canvas-card-selected-1440.png', {
      checkCanvasPromptTimeline: true,
    });

    // 场景 6：1080×720 无限画布 + 展开时间线抽屉（检查 PromptToolbar 与时间线重叠 + 工具坞吞按钮）
    await setWinSize(1080, 720);
    const tlBtn = page.locator('.zw-inf-tools-dock button, .zw-phead button, button').filter({ hasText: /时间线|Timeline/i }).first();
    if (await tlBtn.count()) {
      await tlBtn.click().catch(() => {});
      await page.waitForTimeout(400);
    }
    await runScene('06-canvas-prompt-timeline-1080', '06-canvas-prompt-timeline-1080.png', {
      checkCanvasPromptTimeline: true,
    });

    // 场景 7：无限画布右下角右键菜单（检查 .zw-pcard containment 裁切）
    const flowPane = page.locator('.react-flow__pane').first();
    if (await flowPane.count()) {
      const box = await flowPane.boundingBox();
      if (box) {
        await page.mouse.click(box.x + box.width - 28, box.y + box.height - 28, { button: 'right' });
        await page.waitForTimeout(300);
      }
    }
    await runScene('07-canvas-context-menu-corner', '07-canvas-context-menu-corner.png');
    await page.keyboard.press('Escape').catch(() => {});

    // 场景 8：设计工作室 1080×720（检查预览底边裁切、工具栏溢出、原生 select + 必须具备模型与智能体选择器）
    const dsBtn = page.locator('.zw-top button').filter({ hasText: /设计工作室|Design/i }).first();
    await dsBtn.click();
    await page.waitForSelector('.zw-ds-toolbar, .zw-ds-stage', { timeout: 8000 });
    await page.waitForTimeout(500);
    await runScene('08-design-studio-1080', '08-design-studio-1080.png', {
      checkDesignStudio: true,
    });

    // 场景 8b：设计工作室黄金路径实测 — 切换智能体、切换 Plan/Agent、展开模型选择器并实选模型
    const agentSel = page.locator('.zw-ds-agent-select').first();
    const modeBtn = page.locator('[data-testid="ds-mode-toggle"]').first();
    const modelPicker = page.locator('.zw-ds-model-picker').first();
    const attachBtn = page.locator('[data-testid="ds-attach-btn"]').first();

    const missingControls = [];
    if (!(await agentSel.isVisible().catch(() => false))) missingControls.push('ds-agent-select');
    if (!(await modeBtn.isVisible().catch(() => false))) missingControls.push('ds-mode-toggle');
    if (!(await modelPicker.isVisible().catch(() => false))) missingControls.push('ds-model-picker');
    if (!(await attachBtn.isVisible().catch(() => false))) missingControls.push('ds-attach-btn');
    if (missingControls.length > 0) {
      report.fatalErrors.push({
        type: 'DESIGN_STUDIO_MISSING_AGENT_CONTROLS',
        message: `设计工作室缺少核心创作控制件: ${missingControls.join(', ')}`,
      });
    } else {
      // 1) 展开智能体选择器并切换到「原型师」
      await agentSel.click();
      await page.waitForTimeout(220);
      const protoOpt = page.locator('[role="option"]').filter({ hasText: /原型师/ }).first();
      if (await protoOpt.count()) {
        await protoOpt.click();
        await page.waitForTimeout(180);
      } else {
        await page.keyboard.press('Escape').catch(() => {});
      }

      // 2) 切换 Agent -> Plan -> Agent 验证模式切换
      await modeBtn.click();
      await page.waitForTimeout(120);
      await modeBtn.click();
      await page.waitForTimeout(120);

      // 3) 展开模型选择器，验证可见已配置模型（Gemini 3 Pro），并截全展开态实机图
      await modelPicker.click();
      await page.waitForTimeout(260);
      const geminiOpt = page.locator('.zw-ui-picker-item, [role="option"]').filter({ hasText: /gemini-3-pro|Gemini 3 Pro/i }).first();
      if (!(await geminiOpt.isVisible().catch(() => false))) {
        report.fatalErrors.push({
          type: 'DESIGN_STUDIO_MODEL_PICKER_EMPTY',
          message: '设计工作室模型选择器展开后未展示已配置的 Gemini 3 Pro 模型',
        });
      }
      await runScene('08b-design-studio-model-picker-open', '08b-design-studio-model-picker-open.png', {
        checkDesignStudio: true,
      });
      if (await geminiOpt.isVisible().catch(() => false)) {
        await geminiOpt.click();
        await page.waitForTimeout(200);
        const pickedText = (await modelPicker.innerText().catch(() => '')).trim();
        if (!/gemini-3-pro|Gemini 3 Pro/i.test(pickedText)) {
          report.fatalErrors.push({
            type: 'DESIGN_STUDIO_MODEL_PICKER_NOT_UPDATED',
            message: `点选模型后触发器未更新，当前显示: ${pickedText}`,
          });
        }
      } else {
        await page.keyboard.press('Escape').catch(() => {});
      }
    }

    // 场景 9：设计工作室 1440×900 展开右侧 Brand Kit / Tweaks 抽屉
    await setWinSize(1440, 900);
    const kitBtn = page.locator('.zw-ds-toolbar button, button').filter({ hasText: /品牌规范|Brand Kit|微调|Tweaks/i }).first();
    if (await kitBtn.count()) {
      await kitBtn.click().catch(() => {});
      await page.waitForTimeout(350);
    }
    await runScene('09-design-studio-drawer-1440', '09-design-studio-drawer-1440.png', {
      checkDesignStudio: true,
    });

    const setZoomFactor = async (factor) => {
      await appInst.evaluate(({ BrowserWindow }, { zoom }) => {
        const wins = BrowserWindow.getAllWindows().filter((x) => !x.isDestroyed());
        const main = wins.find((x) => !x.webContents.getURL().startsWith('data:')) || wins[0];
        if (main) main.webContents.setZoomFactor(zoom);
      }, { zoom: factor });
      await page.waitForTimeout(300);
    };

    // 场景 10：Ctrl+K 全局命令面板空态 + 搜索态
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(150);
    await page.keyboard.press('Control+k');
    await page.waitForTimeout(300);
    await runScene('10-command-palette-1440', '10-command-palette-1440.png');
    await page.keyboard.press('Escape').catch(() => {});

    // 场景 11 & 12：Windows 高分屏 125% / 150% DPI 缩放实机门禁（1080×720）
    await setWinSize(1080, 720);
    const dsTabForZoom = page.locator('.zw-top button').filter({ hasText: /设计工作室|Design/i }).first();
    if (await dsTabForZoom.count()) {
      await dsTabForZoom.click().catch(() => {});
      await page.waitForTimeout(300);
    }
    await setZoomFactor(1.25);
    await runScene('11-design-studio-zoom-125', '11-design-studio-zoom-125.png', {
      checkDesignStudio: true,
    });
    await setZoomFactor(1.5);
    const studioTabBtn = page.locator('.zw-top button').filter({ hasText: /创作台|Studio/i }).first();
    if (await studioTabBtn.count()) {
      await studioTabBtn.click().catch(() => {});
      await page.waitForTimeout(300);
    }
    await runScene('12-shell-zoom-150', '12-shell-zoom-150.png');
    await setZoomFactor(1.0);

    report.ok = report.fatalErrors.length === 0 && report.totalViolations === 0;
  } finally {
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');
    if (appInst) {
      await appInst.close().catch(() => {});
    }
    try {
      fs.rmSync(tmpUserData, { recursive: true, force: true });
    } catch {
      // ignore Windows locked temp cleanup
    }
  }

  console.log(
    JSON.stringify(
      {
        ok: report.ok,
        fatalErrors: report.fatalErrors.length,
        totalViolations: report.totalViolations,
        scenes: report.scenes.map((s) => ({
          name: s.name,
          nativeSelectCount: s.nativeSelectCount,
          violationCount: s.violations.length,
          types: [...new Set(s.violations.map((v) => v.type))],
        })),
        reportPath: REPORT_PATH,
      },
      null,
      2,
    ),
  );

  if (!report.ok) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('[verify-ui-gate] fatal:', err);
  process.exit(1);
});
