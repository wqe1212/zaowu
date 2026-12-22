# 造物（ZaoWu）Super MVP 双角色陌生人黑盒验收报告

- **验收日期**：2026-12-22
- **代码分支 / 基线**：`D:\造物\v3-worktrees\main`（`feat/category1-ui-drc-v3`）
- **运行模式**：独立临时 `--user-data-dir` 隔离沙盒 + 后台离屏无焦点实机 Electron（不污染真实用户配置、不抢前台焦点）
- **自动化验证命令**：
  - `npm run lint:ui-drc`（静态 AST 红线）
  - `npm test`（全仓单元 + 反波将金村 + CommandBus/MCP 真链路）
  - `npm run verify:ui-gate`（13 场景暗/浅 × 1080/1440 × 125%/150% DPI 实机视觉与 WCAG/碰撞门禁）
  - `npm run verify:blackbox`（双角色陌生人探索性实机黑盒验收）

---

## 一、双角色黑盒验收总览

| 角色 | 验收项 | 结果 | 实测关键数据 |
| :--- | :--- | :---: | :--- |
| **角色 1：零背景小白** | `NOVICE-01` 零密钥冷启动进入主对话台：无黑话、无前置阻断 | **PASS** | 2×2 对称灵感按钮、0 原生 `<select>`、0 研发黑话 |
| **角色 1：零背景小白** | `NOVICE-02` 设计工作室无需勾选 `DESIGN.md`，点开真实样例回放 5 秒渲染可交互 Sandboxed `<iframe>` | **PASS** | `iframeVisible=true`, `tweaksEnabled=true` |
| **角色 1：零背景小白** | `NOVICE-03` 零 Token 微调抽屉即时交互、无 `[object Object]` 与运行时报错 | **PASS** | `drawerVisible=true`, `runtimeErrors=0` |
| **角色 2：挑剔高阶创作者** | `ADV-01` 空模型 + 不选 `DESIGN.md` 直接发带 URL 设计需求：诚实拦截不吐假网页 | **PASS** | `noFakeIframe=true`, `honestErr=true`, `hasDiagBtn=true` |
| **角色 2：挑剔高阶创作者** | `ADV-02` 连续快速狂点顶栏模式切换 8 次防抖稳定性压测 | **PASS** | `runtimeErrors=0` |
| **角色 2：挑剔高阶创作者** | `ADV-03` 1080×720 最小宽分屏 + 22 画布/100 字超长画布名 + 展开多轨时间线 | **PASS** | `docOverflow=0`, `nativeSelects=0`, `trackVisH=169px`（≥84px） |
| **角色 2：挑剔高阶创作者** | `ADV-04` 长任务中断后说「继续执行」不失忆续跑（记住目标、计划与远端任务 ID） | **PASS** | `isContinuation=true`, `blockChars=632` |

---

## 二、本轮实机黑盒与像素自审「亲手揪出并已消灭」的 12 项真实缺陷（绝不报喜不报忧）

| # | 发现来源 | 缺陷现象（复现事实） | 根因与修复方案 | 永久回归测试 |
| :-: | :--- | :--- | :--- | :--- |
| **1** | Wave 0 门禁审计 | `verify-ui-gate.cjs` 种子数据字段写错（`model` 误代 `modelId`），导致模型中心 4 槽位全显“未配置”，假绿灯漏检超长模型名 | 修正为 `modelId`，实机截图中 `[Gemini] antigravity-nano-banana-pro-4k-pre... [4K]` 正常渲染且优雅截断零溢出 | `scripts/verify-ui-gate.cjs` |
| **2** | 实机截图自审 | 暗/浅色辅助文案 `--text-3` 对比度仅 3.42~3.55（低于 WCAG 2.1 AA 4.5:1） | `tokens.css` 升级浅色 `#64646E`（5.45:1+）与暗色 `#9494A0`（5.70:1+），全站 13 场景 WCAG 0 违规 | `verify:ui-gate` WCAG 断言 |
| **3** | 实机截图自审 | 1080px 下时间线抽屉顶部工具栏硬折成 5 行，轨道区被压成 60px 一条缝；`0 片段 · 0 字幕` 折成竖字并把“导出成片”顶出视口 | 重构 `.zw-inf-tl-head` 与 `.zw-tl-toolbar` 为双层紧凑单行 34px，窄屏自动隐藏次要计数，轨道可视高度提升至 **169px** | `TIMELINE_TRACKS_CRUSHED` + `ADV-03` |
| **4** | 实机截图自审 | 无限画布展开时间线后底部缩放条 `+ 52%` 压盖卡片标题 `3D 导演机位台` | 展开时间线时自动 `fitView` 并向上微调视口留出底部安全距，实现 0 碰撞 | `ELEMENT_OVERLAP_COLLISION` |
| **5** | 实机截图自审 | 设计工作室左侧边栏硬塞研发黑话「一等公民活产物（4）」+ 重复模板，与右侧空态 100% 重复，欢迎气泡被顶出半截；顶部工具栏 1080px 下折成双行 | 砍除左侧重复模板矩阵化为纯粹 AI IDE 对话流；顶栏采用 `@container` 单行自适应 0 折行；未出图隐藏 Brand Kit `100/100` 大号分数卡 | `UI-DRC-05` + `verify:ui-gate` 08/09/11 |
| **6** | 实机截图自审 | 模型中心首屏被 FFmpeg 安全免责声明霸占上半壁，挤掉核心 AI 模型配置 | 将 FFmpeg 按需收口到底部 `<details>` 紧凑条，首屏直出四大创作槽位 | `03-settings-modelhub-1080.png` |
| **7** | Wave 0 反伪门禁 | `design-studio-service.cjs` 仍残留 832 行本地硬编码假模板引擎 `renderArtifactHtml`、假 `46/50` KPI 数据与 `allowOfflineScaffold` 旁路 | 物理删除全部 832 行假模板与旁路，拆出 `review-auditor.cjs` 与 `exporters.cjs`，改由透明标注的 `showcase-replay.cjs` 服务零密钥试玩 | `test/anti-potemkin-gate.test.cjs` |
| **8** | 角色 1 实机黑盒 | 首次点击「零密钥先体验：打开真实样例回放」后无响应、未渲染 iframe | 排查定位出两处断链：`designStudioService` 漏导出 `loadShowcaseReplay`，且前端回调漏调用 `lockIframeForArtifact`；修复后 5 秒丝滑渲染 | `NOVICE-02` |
| **9** | 主对话黑话审计 | `shared/i18n.cjs`、`DirectorPanel.jsx`、`AgentPrefsPage.jsx` 暴露研发黑话「智能安全放行」 | 全仓替换为人类可读「自动确认」，并在 CI 静态+实机双门禁永久封杀 | `UI-DRC-05` + `INTERNAL_JARGON_EXPOSED` |
| **10** | 125%/150% DPI 审图 | 首页 4 枚灵感按钮为 `3+1` 不对称排版，125% 缩放分屏下轻微贴边 | 改为对称 2×2 建筑网格，≤960px 自动切单列从容留白 | `01-shell-1080-dark.png` / `12-shell-zoom-150.png` |
| **11** | 模型能力自动探测 | `ltx2.5` 等新视频模型被旧规则阉割（缺 4K/50fps/20s/首尾帧/运镜/自定义参数），且 `/v1/models` 返回的能力元数据被丢弃 | 升级 `shared/media-capabilities.cjs` + `shared/model-classify.cjs` + `PromptToolbar.jsx` + `media-gen.cjs`，实现远端元数据自动嗅探与专属参数面直出透传 | `test/auto-capabilities-and-director-video.test.cjs` (`CAP-01/02`) |
| **12** | 导演视频提示词结构 | Agent 写视频提示词卡片缺精确秒数、场景光影、情绪色调、景别运镜、动作节拍与声景对白 | 参考 OpenTV / LibTV 导演助手建立 `shared/director-video-prompt.cjs`，贯通 `agent-tools`、`agent-orchestrator`、`storyboard-transaction`、`CardNode`、`PromptToolbar` 与 `media-gen` | `test/auto-capabilities-and-director-video.test.cjs` (`DIR-01/02`) |

---

## 三、已明确留存的已知边界（诚实声明）

1. **真实云端大模型出图/出片耗时受第三方供应商配额与网络波动影响**：本轮离线隔离沙盒未发起扣费云端模型调用，真实端到端透传由 `fetchImpl` 抓包断言与 `CommandBus/MCP` 真实落盘闭环验证。
2. **Windows EV 商业代码签名**：开源版本当前未购置商业代码签名证书，已在 `README.md` 明确提供 SmartScreen 指引与 PowerShell SHA-256 验真命令。
