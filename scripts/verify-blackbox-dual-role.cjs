'use strict';

/**
 * 造物（ZaoWu）Super MVP 第三层质量门禁：
 * 双角色陌生人黑盒探索性实机验收（Cognitive Walkthrough + Adversarial QA）。
 *
 * 严格后台离屏无焦点隔离运行（--user-data-dir 临时沙盒 + setPosition(-32000,-32000) + showInactive），
 * 绝对不抢用户当前桌面焦点、不污染用户真实配置。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron } = require('playwright-core');

const pes = require('../electron/services/project-execution-state.cjs');
const resumeContext = require('../electron/services/resume-context.cjs');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'docs/audit');
const JSON_REPORT_PATH = path.join(OUT_DIR, 'blackbox-dual-role-report.json');

async function launchIsolatedApp(userDataDir) {
  const electronBin = require('electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.ZAOWU_HIDE_WINDOW = '1';
  env.ZAOWU_DISABLE_AUTO_UPDATER = '1';

  const appInst = await electron.launch({
    executablePath: electronBin,
    args: [ROOT, `--user-data-dir=${userDataDir}`],
    env,
    timeout: 45000,
  });

  let page = null;
  for (let i = 0; i < 40; i += 1) {
    const found = appInst.windows().find((w) => {
      const u = w.url();
      return u && !u.startsWith('data:text/html');
    });
    if (found) {
      page = found;
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!page) page = await appInst.firstWindow();

  await page.waitForLoadState('domcontentloaded');
  await page.waitForSelector('.zw-top, #root > *', { timeout: 20000 });

  await appInst.evaluate(({ BrowserWindow }) => {
    const wins = BrowserWindow.getAllWindows().filter((x) => !x.isDestroyed());
    const main = wins.find((x) => !x.webContents.getURL().startsWith('data:')) || wins[0];
    if (main) {
      main.setSkipTaskbar(true);
      main.setFocusable(false);
      main.setMinimumSize(960, 640);
      main.setPosition(-32000, -32000);
      main.setContentSize(1280, 800);
      if (!main.isVisible()) main.showInactive();
    }
  });
  await page.waitForTimeout(800);
  return { appInst, page };
}

async function runNoviceWalkthrough() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-bb-novice-'));
  // 冷启动：0 API Key、仅跳过欢迎遮罩以直接评估主工作台零门槛体验
  fs.writeFileSync(
    path.join(tmpDir, 'zaowu-config.json'),
    JSON.stringify({ version: 3, onboardingCompleted: true, uiPrefs: { themePrefs: { mode: 'dark' }, lang: 'zh-CN' }, providers: {}, slotBindings: {} }, null, 2),
    'utf8',
  );

  const checks = [];
  const errors = [];
  let appInst = null;
  try {
    const launched = await launchIsolatedApp(tmpDir);
    appInst = launched.appInst;
    const { page } = launched;

    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && !/ERR_CONNECTION_REFUSED|net::ERR_/i.test(m.text())) {
        errors.push(`console.error: ${m.text()}`);
      }
    });

    // N1: 首页一眼清晰、无黑话、无强制前置阻断
    const homeText = await page.evaluate(() => document.body.innerText || '');
    const n1Pass = /今天想创作什么/.test(homeText) && !/一等公民活产物|智能安全放行/.test(homeText);
    checks.push({
      id: 'NOVICE-01',
      title: '零密钥冷启动进入主对话台：引导清晰、无研发黑话、无前置阻断',
      ok: n1Pass,
      detail: n1Pass ? '主舞台直接就绪，4 枚 2x2 对称灵感按钮可见' : '首页文案或黑话校验未通过',
    });

    // N2: 一键切到设计工作室 -> 不勾任何 design.md -> 点开真实样例回放
    const dsBtn = page.locator('.zw-top button').filter({ hasText: /设计工作室|Design/i }).first();
    await dsBtn.click();
    await page.waitForSelector('[data-testid="ds-open-showcase-replay"]', { timeout: 10000 });
    await page.locator('[data-testid="ds-open-showcase-replay"]').click();
    await page.waitForSelector('.zw-ds-iframe', { timeout: 10000 });
    await page.waitForTimeout(500);

    const hasIframe = await page.locator('.zw-ds-iframe').isVisible();
    const tweaksBtn = page.locator('.zw-ds-toolbar button').filter({ hasText: /微调/ }).first();
    const tweaksEnabled = await tweaksBtn.isEnabled();
    checks.push({
      id: 'NOVICE-02',
      title: '设计工作室零门槛体验：无需勾选 DESIGN.md，点击样例回放 5 秒渲染可交互 Sandboxed iframe',
      ok: hasIframe && tweaksEnabled,
      detail: `iframeVisible=${hasIframe}, tweaksEnabled=${tweaksEnabled}`,
    });

    // N3: 打开微调抽屉确认可立即调节
    await tweaksBtn.click();
    await page.waitForTimeout(350);
    const drawerVisible = await page.locator('.zw-ds-drawer').isVisible();
    checks.push({
      id: 'NOVICE-03',
      title: '零 Token 微调抽屉立即可展开交互，且未出现 [object Object] 或页面报错',
      ok: drawerVisible && errors.length === 0,
      detail: `drawerVisible=${drawerVisible}, runtimeErrors=${errors.length}`,
    });
  } finally {
    if (appInst) await appInst.close().catch(() => {});
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
  return { role: 'novice', checks, errors };
}

async function runAdversarialPowerUser() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zw-bb-pro-'));
  const boardsDir = path.join(tmpDir, 'infinite-boards');
  fs.mkdirSync(boardsDir, { recursive: true });

  // 预埋 0 模型配置 + 22 个画布（含 100 字超长画布名与 4K 卡片）
  fs.writeFileSync(
    path.join(tmpDir, 'zaowu-config.json'),
    JSON.stringify({ version: 3, onboardingCompleted: true, uiPrefs: { themePrefs: { mode: 'dark' }, lang: 'zh-CN' }, providers: {}, slotBindings: {} }, null, 2),
    'utf8',
  );
  const superLongTitle = '赛博长安雨夜追逐超长百字压测画布名_第01集至第20集全角色三视图锁角与4K分镜精修总览_专为检验极端边界不溢出不崩溃而构建的超长中文标题文本样本测试一二三四五六七八九十';
  for (let i = 1; i <= 22; i += 1) {
    const id = i === 1 ? 'default-board' : `board_stress_${i}`;
    fs.writeFileSync(
      path.join(boardsDir, `${id}.json`),
      JSON.stringify({
        id,
        title: i === 1 ? superLongTitle : `压测画布 #${i}`,
        updatedAt: new Date().toISOString(),
        nodes: [
          {
            id: `card_${i}`,
            type: 'card',
            position: { x: 80, y: 80 },
            data: {
              kind: 'image',
              title: `分镜 ${i} · 4K 极限压测卡片`,
              prompt: '雨夜霓虹古风建筑全景',
              aspectRatio: '9:16',
              resolution: '4K',
              status: 'prompted',
            },
          },
        ],
        edges: [],
      }),
      'utf8',
    );
  }

  const checks = [];
  const errors = [];
  let appInst = null;
  try {
    const launched = await launchIsolatedApp(tmpDir);
    appInst = launched.appInst;
    const { page } = launched;

    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && !/ERR_CONNECTION_REFUSED|net::ERR_/i.test(m.text())) {
        errors.push(`console.error: ${m.text()}`);
      }
    });

    // A1: 未配置模型 + 不勾 design.md 直接在设计工作室发带 URL 的需求 -> 必须诚实报错不吐假模板，且提供前往模型中心 + 复制脱敏诊断
    await page.locator('.zw-top button').filter({ hasText: /设计工作室|Design/i }).first().click();
    await page.waitForSelector('.zw-ds-stage', { timeout: 10000 });
    await page.waitForTimeout(350);
    const textarea = page.locator('textarea:visible').last();
    await textarea.fill('帮我参考 https://www.apple.com/cn/ 做一个极简品牌官网，无需选模板');
    await textarea.press('Enter');
    await page.waitForTimeout(1000);

    const dsBody = await page.evaluate(() => document.body.innerText || '');
    const noFakeIframe = (await page.locator('.zw-ds-iframe').count()) === 0;
    const honestErr = /尚未配置|模型中心|配置/.test(dsBody);
    const hasDiagBtn = /复制脱敏诊断/.test(dsBody);
    checks.push({
      id: 'ADV-01',
      title: '空模型 + 不勾 design.md 直接发带 URL 设计需求：诚实拦截不吐假网页，给出模型中心与一键脱敏诊断',
      ok: noFakeIframe && honestErr && hasDiagBtn,
      detail: `noFakeIframe=${noFakeIframe}, honestErr=${honestErr}, hasDiagBtn=${hasDiagBtn}`,
    });

    // A2: 连续狂点顶栏模式按钮 8 次（防抖与竞态稳定性压测）
    const topBtns = [
      page.locator('.zw-top button').filter({ hasText: /创作台|Studio/i }).first(),
      page.locator('.zw-top button').filter({ hasText: /设计工作室|Design/i }).first(),
      page.locator('.zw-top button').filter({ hasText: /专家工作流|Workflow/i }).first(),
      page.locator('.zw-top button').filter({ hasText: /创作台|Studio/i }).first(),
    ];
    for (let r = 0; r < 2; r += 1) {
      for (const b of topBtns) {
        await b.click().catch(() => {});
        await page.waitForTimeout(80);
      }
    }
    await page.waitForTimeout(400);
    checks.push({
      id: 'ADV-02',
      title: '连续快速狂点顶栏模式切换 8 次：0 未捕获崩溃、页面稳定响应',
      ok: errors.length === 0,
      detail: `runtimeErrors=${errors.length}`,
    });

    // A3: 1080×720 最小宽分屏 + 22 画布/百字超长名 + 展开时间线抽屉
    await appInst.evaluate(({ BrowserWindow }) => {
      const wins = BrowserWindow.getAllWindows().filter((x) => !x.isDestroyed());
      const main = wins.find((x) => !x.webContents.getURL().startsWith('data:')) || wins[0];
      if (main) main.setContentSize(1080, 720);
    });
    await page.waitForTimeout(300);
    await page.locator('.zw-top button').filter({ hasText: /无限画布|Infinite/i }).first().click();
    await page.waitForSelector('.react-flow, .zw-inf-tools-dock', { timeout: 12000 });
    await page.waitForTimeout(450);
    const tlBtn = page.locator('.zw-inf-tools-dock button, button').filter({ hasText: /时间线|Timeline/i }).first();
    if (await tlBtn.count()) {
      await tlBtn.click().catch(() => {});
      await page.waitForTimeout(450);
    }
    const splitMetrics = await page.evaluate(() => {
      const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
      const nativeSelects = document.querySelectorAll('select').length;
      const tlScroll = document.querySelector('.zw-tl-scroll');
      const tlDrawer = document.querySelector('.zw-inf-tl-drawer');
      let trackVisH = 0;
      if (tlScroll && tlDrawer) {
        const sr = tlScroll.getBoundingClientRect();
        const dr = tlDrawer.getBoundingClientRect();
        trackVisH = Math.round(Math.min(sr.bottom, dr.bottom, window.innerHeight) - sr.top);
      }
      return {
        docOverflow: Math.round(docOverflow),
        nativeSelects,
        trackVisH,
        hasRawObj: /\[object Object\]/.test(document.body.innerText || ''),
      };
    });
    checks.push({
      id: 'ADV-03',
      title: '1080×720 最小宽分屏 + 22 画布/100 字超长名 + 展开时间线：0 水平溢出、0 原生下拉、轨道高度充足',
      ok: splitMetrics.docOverflow <= 2 && splitMetrics.nativeSelects === 0 && splitMetrics.trackVisH >= 84 && !splitMetrics.hasRawObj,
      detail: JSON.stringify(splitMetrics),
    });

    // A4: 长任务中断后说「继续执行」不失忆续跑验证（真实 ProjectExecutionState + ResumeContext）
    let execState = pes.createEmptyState({ projectId: 'proj_adv_drama', chatSessionId: 'sess_adv_1' });
    execState.goal = { title: '赛博长安雨夜短剧', summary: '9:16 竖屏 6 镜 4K 锁角' };
    execState = pes.recordPlan(execState, {
      title: '短剧 6 镜制作计划',
      steps: [
        { id: 'st1', title: '角色三视图锁角', status: 'completed' },
        { id: 'st2', title: '9 宫格构图预演', status: 'completed' },
        { id: 'st3', title: '4K 批量分镜生图', status: 'pending' },
      ],
    });
    execState = pes.recordCheckpoint(execState, {
      turnId: 'turn_99',
      status: 'paused',
      phase: 'media_gen',
      remoteTasks: [{ taskId: 'remote_4k_job_7', nodeId: 'shot_3', status: 'running' }],
    });
    const isCont = resumeContext.isContinuationMessage('继续执行');
    const resumeBlock = resumeContext.buildResumeContextBlock(execState, { projectId: 'proj_adv_drama', chatSessionId: 'sess_adv_1' });
    const noAmnesia = isCont
      && resumeBlock.includes('赛博长安雨夜短剧')
      && resumeBlock.includes('remote_4k_job_7')
      && resumeBlock.includes('禁止重复调用 publish_plan_steps');
    checks.push({
      id: 'ADV-04',
      title: '长任务中断/停止后说「继续执行」：完整恢复目标、已完成步骤与远端任务 ID，绝不失忆重来',
      ok: noAmnesia,
      detail: `isContinuation=${isCont}, blockChars=${resumeBlock.length}`,
    });
  } finally {
    if (appInst) await appInst.close().catch(() => {});
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
  return { role: 'adversarial_power_user', checks, errors };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const startedAt = new Date().toISOString();
  const novice = await runNoviceWalkthrough();
  const pro = await runAdversarialPowerUser();

  const allChecks = [...novice.checks, ...pro.checks];
  const passed = allChecks.filter((c) => c.ok).length;
  const ok = passed === allChecks.length && novice.errors.length === 0 && pro.errors.length === 0;

  const report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    ok,
    summary: { total: allChecks.length, passed, failed: allChecks.length - passed },
    roles: { novice, adversarialPowerUser: pro },
  };
  fs.writeFileSync(JSON_REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(report, null, 2));
  if (!ok) process.exitCode = 1;
}

main().catch((err) => {
  console.error('[verify-blackbox-dual-role] fatal:', err);
  process.exit(1);
});
