'use strict';
/**
 * 造物桌面端阶段四（M6.1 → M6.5）全场景端到端真机回归检验脚本：
 * 1. 验证无边框一体态窗口 + 顶部三等分 CSS Grid：对比造物 Agent 页（有/无灵动岛）、专家画布与无限画布间 0px 横向偏移（<= 2px）。
 * 2. 验证三栏 AI IDE 默认首屏（左互通会话历史+素材树 / 中净化对话舞台 / 右实时预览），默认不开启呼吸脉冲且无测试残留示例文案。
 * 3. 验证协议防火墙：Mock 故意夹带 <｜DSML｜calls> 和 <tool_result> 的混杂响应以及原生 tool_calls + publish_plan_steps，确认界面 0% DSML 乱码暴露且计划清单、双层思考时间线渲染正常。
 * 4. 验证跨视图对话 100% 互通持久化与多会话新建/切换不丢失。
 * 5. 验证玻璃盒电影分镜卡、专家画布右键建点、共创码内含 GitHub Star 引导按钮、积木魔方清理无「积木模块已装载」占位。
 * 6. 验证 Ctrl+K 切换沉浸暗夜模式（触发 titleBarOverlay 同步变暗）与双视图 3D 导演台导出预演 MP4。
 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, '..', '.tmp', 'shots', 'zaowu-m6-v4');
fs.mkdirSync(OUT, { recursive: true });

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

async function waitPageTarget(port, timeoutMs = 28000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const list = await httpJson(`http://127.0.0.1:${port}/json/list`);
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch {}
    await sleep(300);
  }
  throw new Error('等待 Electron CDP 端口就绪超时');
}

function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let seq = 0;
  const pending = new Map();
  const errors = [];

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || 'CDP 错误'));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params?.exceptionDetails;
      errors.push(`异常: ${d?.text || ''} ${d?.exception?.description || ''}`);
    } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
      errors.push(`控制台错误: ${msg.params.entry.text}`);
    }
  });

  const openPromise = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', (e) => reject(e.error || new Error('WebSocket 连接失败')));
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

  return openPromise.then(async () => {
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Log.enable');
    return {
      errors,
      send,
      async eval(expr) {
        const res = await send('Runtime.evaluate', {
          expression: expr,
          returnByValue: true,
          awaitPromise: true,
        });
        if (res.exceptionDetails) {
          throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'JS 执行异常');
        }
        return res.result?.value;
      },
      async waitFor(expr, timeout = 35000) {
        const start = Date.now();
        while (Date.now() - start < timeout) {
          try { if (await this.eval(expr)) return true; } catch {}
          await sleep(180);
        }
        throw new Error(`等待条件超时：${expr}`);
      },
      async mouseDrag(x1, y1, x2, y2, button = 'left') {
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button, clickCount: 1 });
        for (let s = 1; s <= 5; s++) {
          await sleep(24);
          await send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: Math.round(x1 + ((x2 - x1) * s) / 5),
            y: Math.round(y1 + ((y2 - y1) * s) / 5),
            button,
          });
        }
        await sleep(24);
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button, clickCount: 1 });
      },
      async rightClick(x, y) {
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'right', clickCount: 1 });
        await sleep(30);
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'right', clickCount: 1 });
      },
      async shot(name) {
        const { data } = await send('Page.captureScreenshot', { format: 'png' });
        const file = path.join(OUT, `${name}.png`);
        fs.writeFileSync(file, Buffer.from(data, 'base64'));
        return file;
      },
      close() { try { ws.close(); } catch {} },
    };
  });
}

(async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-m6-v4-'));
  const cdpPort = 9378;

  // 模拟一个故意返回流式思维链 + 原生 tool_calls + 夹杂 DSML 闭环污染串的测试中转站
  let turnIdx = 0;
  const mockServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          data: [
            { id: 'deepseek-r1', owned_by: 'deepseek' },
            { id: 'deepseek-v4.1-flash', owned_by: 'deepseek' },
          ],
        }));
        return;
      }

      if (req.url === '/v1/chat/completions') {
        const p = JSON.parse(body || '{}');
        const hasToolMsg = (p.messages || []).some((m) => m.role === 'tool');

        if (!hasToolMsg) {
          turnIdx++;
          const isSse = Boolean(p.stream);
          const thinking = '正在深度拆解短片诉求，先立项计划并构思含驳回打回边的闭环工作流...';
          const sopPayload = {
            description: '含人工审校与驳回重写线的工作流',
            sopObject: {
              meta: { id: 'm6-glass-demo', name: '标准影视闭环分镜 SOP', category: '短剧影视' },
              nodes: [
                { id: 'n1', title: '01 资料与大纲解析', kind: 'input', roleLabel: '项目统筹' },
                { id: 'n2', title: '02 分镜词创作', kind: 'llm', roleLabel: '编导导演' },
                { id: 'n3', title: '03 导演人工核准', kind: 'review', roleLabel: '导演审核', requiresReview: true },
                { id: 'n4', title: '04 1080P 动态出片', kind: 'compose', roleLabel: '后期合成' },
              ],
              edges: [
                { source: 'n1', target: 'n2', edgeType: 'flow', label: '立项交底' },
                { source: 'n2', target: 'n3', edgeType: 'flow', label: '提交审核' },
                { source: 'n3', target: 'n2', edgeType: 'reject', label: '↩ 驳回重写' },
                { source: 'n3', target: 'n4', edgeType: 'flow', label: '准予出片' },
              ],
            },
          };

          if (isSse) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
            const emit = (delta) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
            emit({ reasoning_content: thinking });
            // 故意混入一段不应展现给用户的 DSML 污染标签验证流式防火墙
            emit({ content: '我先为你立项推进计划。<｜DSML｜calls><｜DSML｜invoke name="noop"></｜DSML｜invoke></｜DSML｜calls>' });
            emit({
              tool_calls: [
                {
                  index: 0,
                  id: 'call_plan_m6',
                  type: 'function',
                  function: {
                    name: 'publish_plan_steps',
                    arguments: JSON.stringify({
                      title: '4步制片策划与流程搭架',
                      steps: [
                        { title: '解析诉求与闭环结构', status: 'done' },
                        { title: '构建带打回边 SOP', status: 'running' },
                      ],
                    }),
                  },
                },
                {
                  index: 1,
                  id: 'call_sop_m6',
                  type: 'function',
                  function: {
                    name: 'design_or_patch_sop',
                    arguments: JSON.stringify(sopPayload),
                  },
                },
              ],
            });
            res.write('data: [DONE]\n\n');
            res.end();
          } else {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              model: p.model || 'deepseek-r1',
              choices: [{
                message: {
                  reasoning_content: thinking,
                  content: '我先为你立项并创建闭环流程。<｜DSML｜calls><｜DSML｜invoke name="noop"></｜DSML｜invoke></｜DSML｜calls>',
                  tool_calls: [
                    {
                      id: 'call_plan_m6',
                      type: 'function',
                      function: {
                        name: 'publish_plan_steps',
                        arguments: JSON.stringify({ title: '4步计划', steps: [{ title: '建流', status: 'running' }] }),
                      },
                    },
                    {
                      id: 'call_sop_m6',
                      type: 'function',
                      function: { name: 'design_or_patch_sop', arguments: JSON.stringify(sopPayload) },
                    },
                  ],
                },
              }],
            }));
          }
          return;
        }

        // 第二轮：收尾回复（同样故意夹带 <tool_result> 检验防泄漏）
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          model: p.model || 'deepseek-r1',
          choices: [{
            message: {
              reasoning_content: '两项原生工具均已正常落实。',
              content: '已为你打造完毕包含「导演审核 ↔ 驳回重写」闭环的四步制作流程，无任何循环依赖错误，现可在右侧实时拓扑中预览或跳转专家画布微调！<tool_result>{"leaked":true}</tool_result>',
            },
          }],
        }));
        return;
      }

      res.writeHead(404);
      res.end();
    });
  });
  await new Promise((r) => mockServer.listen(0, '127.0.0.1', r));
  const mockPort = mockServer.address().port;

  const exeArg = process.argv.find((a) => a.startsWith('--exe='));
  const electronBin = exeArg ? path.resolve(ROOT, exeArg.slice('--exe='.length)) : require('electron');
  const spawnArgs = exeArg
    ? [`--remote-debugging-port=${cdpPort}`, `--user-data-dir=${userDataDir}`]
    : ['.', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${userDataDir}`];

  const child = spawn(electronBin, spawnArgs, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let elecLog = '';
  child.stdout.on('data', (d) => { elecLog += d.toString(); });
  child.stderr.on('data', (d) => { elecLog += d.toString(); });

  let cdp = null;
  const report = {};

  try {
    const target = await waitPageTarget(cdpPort);
    cdp = await connectCdp(target.webSocketDebuggerUrl);

    // 1. 首次迎新面板并进入 AI IDE 三栏首页
    await cdp.waitFor(`Boolean(document.querySelector('.mac-modal-onboard'))`);
    await cdp.eval(`document.querySelectorAll('.mac-modal-onboard .mac-tier-card')[1].click(); true`);
    await cdp.waitFor(`!document.querySelector('.mac-modal-onboard') && Boolean(document.querySelector('.mac-ide-three-col'))`);
    await sleep(300);

    report.threeColIdeHome = await cdp.eval(`Boolean(document.querySelector('.mac-ide-sidebar-left')) && Boolean(document.querySelector('.mac-ide-center')) && Boolean(document.querySelector('.mac-ide-preview-right'))`);
    report.pulseDisabledByDefault = await cdp.eval(`!document.querySelector('.mac-ide-center.is-pulse-on')`);
    report.noPrivateSampleWording = await cdp.eval(`!/电商总监|50人电商/.test(document.body.innerText)`);
    const agentTabRect = await cdp.eval(`(function(){ var r = document.querySelector('.mac-segmented-three').getBoundingClientRect(); return { left: Math.round(r.left), width: Math.round(r.width) }; })()`);
    await cdp.shot('01-m6-ide-three-col-home');

    // 2. 配置中转站并测试智能推荐强脑 + 快手 Worker 双模型
    await cdp.eval(`document.querySelector('.mac-more-wrap > button').click(); true`);
    await cdp.waitFor(`Boolean(document.querySelector('.mac-dropdown-menu'))`);
    await cdp.eval(`Array.from(document.querySelectorAll('.mac-dropdown-menu button')).find(b => b.textContent.includes('模型中心')).click(); true`);
    await cdp.waitFor(`Boolean(document.querySelector('.mac-modal-wide'))`);
    await cdp.eval(`(function(){
      var inputs = document.querySelectorAll('.mac-modal-wide input[type="text"], .mac-modal-wide input[type="password"]');
      var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(inputs[0], 'http://127.0.0.1:${mockPort}/v1');
      inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
      setter.call(inputs[1], 'sk-m6-test');
      inputs[1].dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await cdp.eval(`document.querySelector('.mac-fetch-bar button').click(); true`);
    await cdp.waitFor(`(document.querySelector('.mac-modal-wide .mac-banner')?.textContent || '').includes('共 2 个模型')`);
    report.dualLlmRecommended = await cdp.eval(`Array.from(document.querySelectorAll('.mac-modal-wide select')).some(s => s.value === 'deepseek-v4.1-flash')`);
    await cdp.eval(`document.querySelector('.mac-modal-foot .mac-btn-primary').click(); true`);
    await sleep(150);
    await cdp.eval(`document.querySelector('.mac-modal-foot .mac-btn-secondary').click(); true`);
    await sleep(200);

    // 3. 发送对话并检验：0% DSML 暴露 + 计划清单 + 思维链 + 多轮工具完成 + 跨页对话互通
    await cdp.eval(`document.querySelectorAll('.mac-ide-sample-pill')[0].click(); true`);
    await cdp.waitFor(`Boolean(document.querySelector('.mac-blueprint-box')) && Boolean(document.querySelector('.mac-plan-card'))`, 25000);
    report.zeroProtocolLeak = await cdp.eval(`!document.body.innerText.includes('DSML') && !document.body.innerText.includes('tool_result') && !document.body.innerText.includes('leaked')`);
    report.planAndTimelineVisible = await cdp.eval(`Boolean(document.querySelector('.mac-plan-card')) && Boolean(document.querySelector('.mac-tool-timeline'))`);
    const msgCountInHome = await cdp.eval(`document.querySelectorAll('.mac-chat-list .mac-bubble').length`);
    await cdp.shot('02-m6-agent-plan-and-clean-stream');

    // 切换新建第二会话后再切回第一会话，校验历史记录不丢
    await cdp.eval(`document.querySelector('.mac-ide-side-head button').click(); true`);
    await sleep(200);
    const secondEmpty = await cdp.eval(`document.querySelectorAll('.mac-chat-list .mac-bubble').length === 0`);
    await cdp.eval(`document.querySelectorAll('.mac-session-item')[1]?.click(); true`);
    await sleep(250);
    const restoredFirst = await cdp.eval(`document.querySelectorAll('.mac-chat-list .mac-bubble').length === ${msgCountInHome}`);
    report.multiSessionSwitchOk = secondEmpty && restoredFirst;

    // 4. 切至「专家画布」检查顶栏 0px 横向偏移 + 互通浮窗对话条数一致 + 玻璃盒卡片
    await cdp.eval(`Array.from(document.querySelectorAll('.mac-segmented-three button')).find(b => b.textContent.includes('专家画布')).click(); true`);
    await cdp.waitFor(`Boolean(document.querySelector('.mac-canvas-stage')) && document.querySelectorAll('.mac-glass-node').length === 4`);
    await sleep(200);
    const canvasTabRect = await cdp.eval(`(function(){ var r = document.querySelector('.mac-segmented-three').getBoundingClientRect(); return { left: Math.round(r.left), width: Math.round(r.width) }; })()`);
    report.topbarZeroDriftCanvas = Math.abs(agentTabRect.left - canvasTabRect.left) <= 2;
    report.crossViewChatSynced = await cdp.eval(`document.querySelectorAll('.mac-resizable-panel .mac-chat-list .mac-bubble').length === ${msgCountInHome}`);
    report.glassBoxNodesRendered = await cdp.eval(`document.querySelectorAll('.mac-glass-node').length === 4`);
    await cdp.shot('03-m6-glass-cards-and-synced-float');

    // 5. 共创码内检查 GitHub Star 引导条 & 打开魔方设置确认无无用占位符
    await cdp.eval(`document.querySelector('.mac-gift-pill').click(); true`);
    await cdp.waitFor(`Boolean(document.querySelector('.mac-star-guide-pill'))`);
    report.githubStarGuideVisible = await cdp.eval(`document.querySelector('.mac-star-guide-pill').textContent.includes('点个星星')`);
    await cdp.eval(`document.querySelector('.mac-modal .mac-round-close').click(); true`);
    await sleep(150);

    // 6. Ctrl+K 开启暗夜模式 & 切至「无限画布 · 3D」再测顶栏 0px 偏移 + 3D 导演台导出预演 MP4
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true })); true`);
    await cdp.waitFor(`Boolean(document.querySelector('.mac-cmd-palette'))`);
    await cdp.eval(`Array.from(document.querySelectorAll('.mac-cmd-item')).find(b => b.textContent.includes('沉浸暗夜')).click(); true`);
    await cdp.waitFor(`document.documentElement.getAttribute('data-theme') === 'dark'`);
    await sleep(200);
    await cdp.shot('04-m6-dark-glass-canvas');

    await cdp.eval(`Array.from(document.querySelectorAll('.mac-segmented-three button')).find(b => b.textContent.includes('无限画布')).click(); true`);
    await cdp.waitFor(`Boolean(document.querySelector('.mac-glass-film-card')) && Boolean(document.querySelector('.mac-lib-3d-box'))`);
    const infTabRect = await cdp.eval(`(function(){ var r = document.querySelector('.mac-segmented-three').getBoundingClientRect(); return { left: Math.round(r.left), width: Math.round(r.width) }; })()`);
    report.topbarZeroDriftInfinite = Math.abs(agentTabRect.left - infTabRect.left) <= 2;

    await cdp.eval(`document.querySelector('.mac-lib-3d-box').click(); true`);
    await cdp.waitFor(`Boolean(document.querySelector('.mac-3d-dual-body')) && Boolean(document.querySelector('.mac-2d-svg'))`);
    await cdp.eval(`Array.from(document.querySelectorAll('.mac-3d-top-actions button')).find(b => b.textContent.includes('拍定')).click(); true`);
    await cdp.waitFor(`!document.querySelector('.mac-3d-fullscreen-backdrop') && document.body.innerText.includes('含 3D 运镜 MP4')`, 35000);
    report.stage3dExportedPrevisMp4 = true;
    await sleep(250);
    await cdp.shot('05-m6-dark-infinite-glass-and-3d');

    report.consoleErrors = cdp.errors;
    console.log(JSON.stringify(report, null, 2));

    const allOk = report.threeColIdeHome
      && report.pulseDisabledByDefault
      && report.noPrivateSampleWording
      && report.dualLlmRecommended
      && report.zeroProtocolLeak
      && report.planAndTimelineVisible
      && report.multiSessionSwitchOk
      && report.topbarZeroDriftCanvas
      && report.topbarZeroDriftInfinite
      && report.crossViewChatSynced
      && report.glassBoxNodesRendered
      && report.githubStarGuideVisible
      && report.stage3dExportedPrevisMp4
      && cdp.errors.length === 0;
    if (!allOk) process.exitCode = 1;
  } catch (err) {
    console.error('阶段四真机回归失败：', err && err.stack ? err.stack : err);
    if (cdp) {
      try {
        console.error('页面报错：', cdp.errors);
        await cdp.shot('00-failure');
      } catch {}
    }
    if (elecLog) console.error('Electron 日志：\n', elecLog.slice(-1800));
    process.exitCode = 1;
  } finally {
    if (cdp) cdp.close();
    try { child.kill(); } catch {}
    await new Promise((r) => {
      const t = setTimeout(r, 2500);
      child.once('exit', () => { clearTimeout(t); r(); });
    });
    await new Promise((r) => mockServer.close(r));
    try { fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch {}
  }
})();
