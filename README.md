<div align="center">

# 造物 · ZaoWu

**把流程交还造物，把时间还给创意。**

开源、本地优先的**白盒工作流 × 代码级动态出片 × 实时交互设计**双核桌面工作台 · Apache-2.0 · 零订阅抽成

`简体中文` · [English](./README.en.md) · [品牌哲学](./docs/BRAND-PHILOSOPHY.md) · [历史实测归档](./docs/audit/release-benchmarks-archive-v008.md)

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-2C6E69.svg)](./LICENSE)
[![Release v0.0.08](https://img.shields.io/badge/Release-v0.0.08-d4a017.svg)](https://github.com/wqe1212/zaowu/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-18181B.svg)](https://github.com/wqe1212/zaowu/releases/latest)
[![MCP Ready](https://img.shields.io/badge/Native%20MCP-40%2B%20Tools-D9774F.svg)](./docs/mcp-setup.md)
[![UI-DRC Gate](https://img.shields.io/badge/UI--DRC-13%2F13%20Pass-2F8F62.svg)](./docs/audit/blackbox-qa-report.md)

[**10 秒极速下载**](#quick-download) · [三大原生差异化](#why-zaowu) · [真实界面实拍](#screenshots) · [两大核心闭环](#core-loops) · [扩展协议](#extensions) · [参与贡献](./CONTRIBUTING.md)

</div>

---

<a id="quick-download"></a>
## 10 秒极速下载与免配置体验

无需注册账号、无需先配置 API Key，下载即用、数据 100% 留在本机硬盘：

| 平台 | 推荐版本 | 一键直链（v0.0.08） | 说明 |
| --- | --- | --- | --- |
| **Windows（强烈推荐）** | **免安装绿色便携版** | [**ZaoWu-0.0.8-x64-Portable.exe**](https://github.com/wqe1212/zaowu/releases/latest/download/ZaoWu-0.0.8-x64-Portable.exe) | 双击即跑、不写注册表，适合最快上手体验 |
| **Windows（常规安装）** | **正式安装版（支持应用内热更新）** | [**ZaoWu-0.0.8-x64-Setup.exe**](https://github.com/wqe1212/zaowu/releases/latest/download/ZaoWu-0.0.8-x64-Setup.exe) | 自动创建快捷方式，后续同版本修复一键热更 |
| **Windows（解压备用）** | 便携目录压缩包 | [ZaoWu-0.0.8-x64-PortableDir.zip](https://github.com/wqe1212/zaowu/releases/latest/download/ZaoWu-0.0.8-x64-PortableDir.zip) | 解压即可启动，适合受限内网或 U 盘携带 |
| **macOS（Apple Silicon）** | M1 / M2 / M3 / M4 | [ZaoWu-0.0.8-arm64.dmg](https://github.com/wqe1212/zaowu/releases/latest/download/ZaoWu-0.0.8-arm64.dmg) | 拖入 Applications 即可运行 |
| **macOS（Intel）** | x64 芯片 | [ZaoWu-0.0.8-x64.dmg](https://github.com/wqe1212/zaowu/releases/latest/download/ZaoWu-0.0.8-x64.dmg) | 拖入 Applications 即可运行 |
| **Linux** | x86_64 AppImage | [ZaoWu-0.0.8-x86_64.AppImage](https://github.com/wqe1212/zaowu/releases/latest/download/ZaoWu-0.0.8-x86_64.AppImage) | `chmod +x` 后直接双击或命令行运行 |

> **3 条贴心首启提示（避坑必看）**
> 1. **Windows 蓝屏放行**：开源版本暂未购买商业 EV 代码签名证书，首次运行若出现蓝色 SmartScreen 提示，点击 **「更多信息 → 仍要运行」** 一步放行（可随时用 [`SHA256SUMS.txt`](https://github.com/wqe1212/zaowu/releases/latest/download/SHA256SUMS.txt) 校验文件完整性）。
> 2. **零密钥秒开体验**：首次打开**无需先填密钥**，进入「设计工作室」即可一键体验内置真实样例回放——提前亲测局部点选改稿、6 维零 Token 实时调参滑块与多格式导出。
> 3. **5 秒一键反馈通道**：遇到任何卡点或有想要的功能，直接点击软件左侧底栏 / 顶栏的 **「反馈 / 提建议」** 按钮（或错误卡片内的 **「反馈问题」**），自动预填版本与平台信息打开 [GitHub Issue](https://github.com/wqe1212/zaowu/issues/new?template=01-bug-report.yml)，无网络时也可一键复制脱敏诊断摘要；**独立作者 24 小时内优先响应热更新**。

```powershell
# 可选：PowerShell 一行校验官方 SHA-256 指纹
Get-FileHash .\ZaoWu-0.0.8-x64-Portable.exe -Algorithm SHA256
```

---

<a id="why-zaowu"></a>
## 为什么选择造物？三大原生差异化优势

大多数 AI 创作工具要么把界面做成令人头大的「重型节点驾驶舱」，要么用封闭云端订阅与抽卡积分绑架创作者。**造物坚持把流程做成透明资产，把算力选择权彻底交还创作者**：

1. **可读、可改、可审计的本地白盒专家工作流（`.sop.json`）与镜头级增量构建**
   每一条创作流程都是你硬盘上明文可读、可版本控制、可一键复现的 `.sop.json` 配方，既适合个人创作者沉淀手艺，也支撑团队级**白盒视频产线（Video CI/CD）**。修改某一镜提示词、台词或构图时，系统**仅增量重算改动镜头，不重烧整条成片**，把时间与成本省在刀刃上。
2. **零算力抽卡费的代码级动态出片 / 3D 运镜 × 60fps 实时交互设计工作台双核合一**
   内置确定性代码级动效合成与 3D 场记沙盘运镜预览，摆脱不可控的视频抽卡浪费；同时原生合体 60fps 实时交互设计工作台，支持一句话或贴网址流式生成沙盒活稿、**局部点选元素直接微调**、6 维零 Token 实时滑块与多格式一键工程交付（HTML / PDF / 可编辑 PPTX / React + Tailwind / Vue 3 / 1080P MP4）。
3. **本地优先、零订阅抽成、自由直连自有模型与开箱样例体验**
   零平台抽成、零云端锁库。你可以自由混搭**自有 API Key（BYOK）**、**本地 Ollama** 与**本机已登录编程助手 CLI（Claude Code / Codex / Antigravity）**；首次打开未填密钥也能直接体验内置真实样例回放，零门槛感知完整创作闭环。

<a id="screenshots"></a>
## 真实桌面实拍

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs/audit/ui-gate/01-shell-1080-dark.png" alt="造物极简对话主舞台" width="100%" /><br/>
      <sub><b>默认对话即一切</b> — 克制静音的 AI IDE 对话流，复杂面板按需展开，右上角随时 5 秒一键反馈。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="./docs/audit/ui-gate/06-canvas-prompt-timeline-1080.png" alt="无限画布与多轨时间线" width="100%" /><br/>
      <sub><b>无限画布 × 多轨时间线</b> — 25 卡 57 线原子建板、自动探测模型能力（含 4K / 原生伴音 / 运镜）、镜头级增量重算。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs/audit/ui-gate/08-design-studio-1080.png" alt="零门槛实时设计工作室" width="100%" /><br/>
      <sub><b>零门槛实时设计工作室</b> — 一句话或贴网址实时构建沙盒活稿，支持点选元素微调、60fps 动效与多格式导出。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="./docs/audit/ui-gate/03-settings-modelhub-1080.png" alt="统一模型与引擎中心" width="100%" /><br/>
      <sub><b>多协议模型中心</b> — 统一混搭 BYOK、本地 Ollama 与本机 CLI 订阅，自动识别 4K / 原生伴音 / 运镜能力。</sub>
    </td>
  </tr>
</table>

<a id="core-loops"></a>
## 两大打穿级核心闭环

### 闭环 A：白盒影视 / 短剧导演台与 3D 运镜
- **电影级六要素分镜提示词**：导演 Agent 写出的每一张视频分镜卡强制包含 **精确秒数、景别焦段、运镜轨迹、场景光影、情绪色调、按秒动作节拍与声景/对白提示**，充分释放新一代视频模型表现力。
- **确定性 3D 沙盘预演 + 镜头级增量构建**：用双视图 3D 场记沙盘先低成本拍定首尾帧与推拉运镜，再按需生成目标镜头；单镜返修不重跑已完成镜头，显著节省算力与等待时间。
- **自动能力探测 + 工业级韧性**：填入 `ltx2.5`、`doubao-seedance`、`kling`、`veo-3`、`nano-banana-pro` 或任意自定义模型，自动嗅探 `/v1/models` 元数据与能力参数；支持跨小时流式续期、中断后「继续执行」不失忆续跑与 1080P 成片交付。

### 闭环 B：零门槛 60fps 实时交互设计工作台
- **开箱即用零前置**：进门直接说人话或贴参考网址即可开工；尚未配 Key 也可一键体验内置真实样例回放、局部点选改稿与 6 维零 Token 微调滑块。
- **真实引擎、零虚报**：100% 真实大模型流式生成 + 真实网页上下文抓取 + 真实五维设计评审，失败透明报错并内置「复制脱敏诊断」与「反馈问题」一键直通车。
- **无损工程交付**：沙盒 `<iframe>` 无闪白实时增量渲染，支持局部点选改稿、品牌色板一键换肤与 60fps 声明式动效合成，直接导出单文件 HTML / 打印级 PDF / 可编辑 OpenXML PPTX / React + Tailwind / Vue 3 / 1080P MP4。

<a id="extensions"></a>
## 声明式扩展协议与开发者源码启动

造物内置统一的 **Declarative Extension Manifest v1**（`shared/extension-manifest.cjs`），所有流程、技能与配方均为本地明文文件：
- `skills/*/zaowu-extension.json` — 内置垂直导演 Skill 与开放复合型本地技能目录挂载
- `workflows/*.sop.json` — 11 套明文可读可改白盒工作流
- `recipes/*.recipe.json` — 带 SHA-256 完整性校验、可一键导出导入复现的创作配方包
- `bin/zaowu-mcp.cjs` — 原生 MCP Server（40+ 工具，可被 Claude Code / Codex / Cursor 直接调度）

```bash
# 开发者源码 3 行启动（Node.js 22+）
git clone https://github.com/wqe1212/zaowu.git
cd zaowu && npm install
npm run dev
```

## 质量门禁与社区共建

仓库内置四层自动化质检门禁，欢迎提交 PR 前本地自检：
```bash
npm run lint:ui-drc      # ESLint AST 门禁（0 原生 <select>、0 魔数 zIndex）
npm test                 # 全量单元测试 + CommandBus/MCP 真链路闭环
npm run verify:ui-gate   # 后台离屏 Electron 13 场景视觉/几何/WCAG/DPI 门禁
npm run verify:blackbox  # 双角色陌生人黑盒探索性验收
```

- 遇到卡点或有想法？直接点软件内 **「反馈 / 提建议」** 或 [提交 Issue](https://github.com/wqe1212/zaowu/issues/new?template=01-bug-report.yml)（独立作者 24 小时内优先响应热更新）。
- 想贡献垂直导演 Skill、工作流或代码？查看 [贡献指南](./CONTRIBUTING.md) 与 [Good First Issues 清单](./docs/GOOD_FIRST_ISSUES.md)。

---

## 开源致谢与参考来源

造物 ZaoWu 基于 [Apache License 2.0](./LICENSE) 开源，诚挚感谢以下开源项目、生态规范与基础组件在设计契约、交互范式与工程实践中提供的启发与支持（严守开源协议与许可边界，完整归属见 [NOTICE](./NOTICE) 与 `third_party/licenses/`）：

| 项目 | 作者 / 团队 | 开源许可 | 造物参考 / 兼容内容 |
| --- | --- | --- | --- |
| [OpenDesign](https://github.com/nexu-io/open-design) | nexu-io | Apache-2.0 | Live Artifacts 四工具契约（create/list/update/refresh）、A1/A2/B 分层设计令牌自检评分与 DOM 批注锚点序列化模式 |
| [OpenTV](https://github.com/nexu-io/opentv) | nexu-io | Apache-2.0 | 多轨时间线并发预检（batch=8）、缩放/吸附/切片/瞬态播放头交互模型，以及声明式 `SKILL.md` 与 `catalog.json` 目录范式（**未链接、未内置 GPL-3.0 组件 `yt-dlp`**） |
| [HyperFrames](https://github.com/heygen-com/hyperframes) | HeyGen (`heygen-com`) | Apache-2.0 | 声明式 HTML/CSS 动效合成契约（`data-start` / `data-duration` / `data-track-index`）与确定性时间轴注册规范 `window.__timelines[id]`（**未打包 Puppeteer 或二次 Chromium 运行时**） |
| [UI UX Pro Max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) | Next Level Builder | MIT | 造物开放复合型 Skill 底座参考并实测兼容其 `SKILL.md` + `data/*.csv` + `references/*.md` + `scripts/` 技能包结构与按需检索范式（**未内置其源码**，支持用户按需本地导入） |
| [awesome-design-md](https://github.com/VoltAgent/awesome-design-md) | VoltAgent | MIT | 设计工作室 `DESIGN.md` 导入解析器兼容其社区设计系统文档格式生态 |
| [Thesys OpenUI](https://github.com/thesysdev/openui) | Thesys (`thesysdev`) | MIT | 未集成或复制其源码；在对话流中以声明式、结构化交互确认卡推进复杂任务的理念上受业界生成式 UI 探索启发 |

同时感谢构建造物桌面端所使用的核心基础开源组件：[Electron](https://www.electronjs.org/)（MIT）、[React](https://react.dev/)（MIT）、[Vite](https://vite.dev/)（MIT）、[Lucide](https://lucide.dev/)（ISC）、[React Flow / @xyflow/react](https://reactflow.dev/)（MIT）、[Radix UI](https://www.radix-ui.com/)（MIT）、[three.js](https://threejs.org/)（MIT）、[JSZip](https://stuk.github.io/jszip/)（MIT / GPL-3.0 双许可，按 MIT 使用）、[ws](https://github.com/websockets/ws)（MIT）与 [electron-updater](https://www.electron.build/)（MIT）。

## 开源许可

本项目代码基于 [Apache License 2.0](./LICENSE) 发布。完整第三方许可文本位于 `third_party/licenses/` 与 [NOTICE](./NOTICE)。
