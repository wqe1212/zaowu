<div align="center">

# 造物 · ZaoWu

**把流程交还造物，把时间还给创意。**  
*流程归造物，创意归你。*

几分钟收束繁琐执行，高阶精控按需展开。  
不抢占你的注意力，只让真正的好作品更快成形。

**当前版本：v0.0.04**（包内 SemVer `0.0.4`，生图/视频链路稳定性与极简交互修复版 · Windows x64）

**简体中文** · [English](./README.en.md) · [产品哲学与理念](./docs/product-philosophy.md) · [品牌定位宪章](./docs/BRAND-PHILOSOPHY.md) · [用户手册](./docs/user-manual.md) · [命令与存储规范](./docs/commands-reference.md)

[![License](https://img.shields.io/badge/License-Apache_2.0-2C6E69.svg)](./LICENSE)
[![Electron](https://img.shields.io/badge/Electron-41-18181B.svg)](./package.json)
[![React](https://img.shields.io/badge/React-19-2C6E69.svg)](./package.json)
[![Platform](https://img.shields.io/badge/Platform-Windows-52525B.svg)](./package.json)
[![Workflows](https://img.shields.io/badge/Built--in_SOPs-8_Whitebox_JSON-D9774F.svg)](./workflows)

<br />

![造物 ZaoWu v0.0.03 核心工作流演示](./docs/assets/zaowu-v0.0.03-readme-demo.gif)

</div>

> **下载与运行说明（Windows x64 · BYOK）**
> - **直接下载**：前往 [Releases v0.0.04](https://github.com/wqe1212/zaowu/releases/tag/v0.0.04) 获取标准安装版（Setup）或免安装便携版（Portable），内置应用内自动更新。
> - **Windows 首次运行提示**：本项目为独立开源构建，暂未购买商业 EV 代码签名证书。若 Windows Defender SmartScreen 弹出提示，点击 **「更多信息」→「仍要运行」** 即可，也可直接克隆源码本地构建运行（Apache-2.0 全透明可审计）。
> - **模型与算力边界**：造物为纯本地桌面工作台（BYOK 自带密钥），不附带免费云端算力；支持自由接入 OpenAI 兼容接口、Anthropic、Gemini、阿里云百炼 DashScope 及本地 Ollama，并内置纯文本动效 + 本机 FFmpeg 低成本直出 1080P。

> **早鸟公测捉虫征集（欢迎直接来挑刺与提建议）**
> - 本项目当前正处于快速迭代打磨期（`v0.0.04` 刚完成一波真实生图/视频链路热修），**难免仍有未发现的 Bug 或交互卡点**；如果你在使用中遇到任何报错、卡顿、配置困惑或觉得「哪里用起来很劝退」，请不用客气、直接告诉我们（大白话一句话即可）：
> - [提交 Bug / 报错反馈](https://github.com/wqe1212/zaowu/issues/new?template=01-bug-report.yml) · [提产品建议与体验吐槽](https://github.com/wqe1212/zaowu/issues/new?template=02-ux-feedback.yml) · [加入早鸟体验讨论区 (#1)](https://github.com/wqe1212/zaowu/discussions/1) · [参与兼容性实测征集 (#3)](https://github.com/wqe1212/zaowu/issues/3)

| 默认浅色纸感「造物 Agent」首页 | 三档工作台按需展开 |
| :---: | :---: |
| ![造物 Agent 浅色纸感首屏](./docs/assets/02-zaowu-home-paper-ui.png) | ![造物三档工作台模式选择](./docs/assets/01-zaowu-mode-selector.png) |

---

## 一、首要产品哲学：把时间还给创意本身

市面上绝大多数 AI 内容工具都在把界面做成像“重型驾驶舱”，用晦涩难学、极难迁移的封闭工作流争夺你的注意力与停留时长。

**造物（ZaoWu）反其道而行之。** 这是一款完全本地桌面化、开源白盒的**多智能体内容创作与 SOP 自动化工作台**，围绕一条不可动摇的第一性原理构建（详见 [《产品哲学与理念》](./docs/product-philosophy.md) 与 [《品牌定位与首要产品哲学宪章》](./docs/BRAND-PHILOSOPHY.md)）：

> **好工具不该想方设法留住你，而该在几分钟内帮你收束繁琐执行，让你早点离开工具、回归内容创意与作品优质力本身。**

1. **反注意力内耗（Anti-Attention Hijacking）**：默认落脚「造物 Agent」对话舞台，克制极简、静音零干扰；高阶面板按需切换，绝不在首屏堆砌参数面板轰炸创作者。
2. **反封闭工作流绑架（Anti-Workflow Lock-in）**：全部工作流均以开放可读的明文 `.sop.json` 存放在 `workflows/`，可对话直接生成与局部修改，可一键导出、版本管理与跨团队迁移。
3. **替高阶玩家减负（Empower Pros, Absorb the Toil）**：专业能力零阉割——完整保留专家画布、节点提示词魔改、人工审校打回闭环、无限画布抽卡、3D 导演台运镜、逐镜返工与团队协同；同时让造物 Agent 替你消化掉 80% 的机械搭建、资料提纯与流程衔接，只把审美与叙事决策留给人。

### 为什么不同于传统内容与 AI 工作流工具

| 维度 | 传统重型 AI / 节点工具 | 造物 ZaoWu |
| :--- | :--- | :--- |
| **默认心流** | 首屏堆满复杂连线与参数，强制学习后才能开工 | 默认「对话即一切」，几分钟直达可交付成品，高阶面板按需展开 |
| **高阶操作负担** | 从素材整理、建节点到逐镜串联全部靠人手搓 | 保留全套专业精控权，同时由 Agent 代为完成资料提纯、建图与增量改卡 |
| **工作流开放性** | 封闭黑盒或专有格式，极难二次修改与跨团队迁移 | 明文白盒 `.sop.json`，界面直改提示词、支持人工审校 `reject` 打回闭环 |
| **成片与算力门槛** | 强绑单一高价平台或昂贵生视频 API | 自由接任意多协议模型/本地 Ollama，内置纯文本代码动效 + 本机 FFmpeg 直出 1080P |
| **数据与密钥边界** | 凭证与项目素材强依赖云端托管 | 本地桌面优先，Electron `safeStorage` 系统级加密存储，支持私有化协同服务端 |

---

## 二、三大工作区：对话直出，高阶按需展开

顶栏无边框一体化切换三大工作区，同一套项目、对话历史与产物资产跨视图实时互通：

### 1. 造物 Agent（默认主页 · 三栏 AI IDE 调度核心）
- **AI IDE 级任务编排与零转圈收敛**：置顶默认展开的 Task 进度清单、统一透明工具调用流与命令行实时输出尾行；支持 `Ask / Plan / Agent` 模式切换、`/` 命令与 `@` 引用分离，任意回合中止或异常自动强制收口，绝不残留假转圈或误报绿勾。
- **多会话隔离与分片持久记忆**：每个对话（`chatSessionId`）拥有完全独立的流式状态、工作目录（`outputs/session-<id>/`）与分片存储（每片 50 条，突破上下文截断限制）。
- **原生 Function Calling & ACP 全链路工具**：内置近 30 项真实落地工具并支持 ACP 外部编码代理桥接，覆盖任务规划、外部全源资料解析（拖拽 `.docx` / `.pptx` / `.xlsx` / `.pdf` / `.md` / `.csv` / `.json`、多级文件夹、`Ctrl+V` 贴图、参考视频自动 FFmpeg 抽帧识图、网页 / GitHub / 飞书链接）、SOP 编排与增量打补丁、无限画布操控及 1080P 成片直出。
- **纯本地免费离线思考翻译与中英双语**：完整支持简体中文 / English 界面实时切换；AI 英文思考过程内置 **Mozilla Firefox 同款 Bergamot Translator（WASM）** 本地离线神经翻译，首次开启按需后台下载约 36 MB 官方语言包并 SHA-256 校验落盘，**0 新增安装包体积、0 消耗付费 API Token、永不触发 429 限流**。

### 2. 专家画布（白盒 SOP 编排与闭环审校）
- **玻璃盒电影分镜卡（Glass Box Film Card）**：基于 `@xyflow/react` 构建，每个节点清晰呈现岗位职责、运行进度与图文/视听产出摘要，支持直接在界面编辑系统提示词与输入引用、悬停局部重跑、逐镜返工（Shot-level Redo）及锁定节点防误改。
- **审校与驳回打回闭环**：支持人工审核卡点（`requiresReview`）与 `edgeType: "reject"` 驳回返工边；审核不通过时安全打回对应上游节点重写，彻底告别纯有向无环图的死板限制。
- **双视图与批量生产**：编导在「专家画布」精细打磨，团队成员可一键切至「员工 SOP 表单」填核心参数直接按标出片；配合批量队列（Batch Queue）与社区 SOP 市场实现多版本工业化生产。

### 3. 无限画布 · 3D（视觉抽卡与双视图运镜导演台）
- **无界视觉工作板与全模态一键下载**：在同一画布自由串联参考图、文本便签、多版 AI 视觉抽卡对比、视频分镜与音频配音，支持从专家画布钻取精调后一键回传定稿；**卡片鼠标右键、底部悬浮条、全屏灯箱（支持 50%–300% 缩放与原图拖拽）与资产库均支持一键「下载到本地」与「打开所在文件夹」**，覆盖图片 / 视频 / 音频 / 文本全模态导出。导出支持本地产物安全拷贝、内嵌 `data:` URI 解码与受控 `http/https` 拉取，统一经过目录白名单、文件魔数校验、体积上限与 `.part` 原子落盘，并在成功 / 取消 / 失败时给出中英双语反馈。
- **计费防重扣、超长排队续查与并发队列（v0.0.03）**：原生支持 RFC 7240 `Prefer: respond-async` / `202` 异步轮询、付费 POST 与只读轮询彻底隔离及 `Idempotency-Key` 防重扣；超长排队落盘 `remote_pending`，冷重启或切板自动低频续查；按服务商内置并发队列限流，弱网大图/大视频不断流、硬错误（`401/402/403/413` 与内容安全拦截）零重试秒报。
- **双视图 3D 导演工作台（Three.js）**：左侧 2D 俯视轨道画板手绘推拉摇移与关键帧轨迹，右侧 3D 实时场景交互拖拽机位、角色/道具与灯光造型，一键导出首尾关键帧与 3D 运镜预演 MP4。

---

## 三、系统架构

```mermaid
flowchart TB
  subgraph Renderer["前端渲染层 (src/ · React 19 + Vite 8 + 离线 Design Tokens)"]
    A1["造物 Agent 三栏调度台"]
    A2["专家画布 (@xyflow/react) & 员工表单"]
    A3["无限画布 & 双视图 3D 导演台 (Three.js)"]
    A4["12 页设置中心 & 布局魔方 & 批量队列"]
  end

  subgraph Bridge["安全通信边界 (electron/preload.cjs + electron/ipc/)"]
    B1["IPC 白名单与统一 Command Bus (shared/command-registry.cjs)"]
  end

  subgraph Main["Electron 主进程引擎 (electron/services/)"]
    C1["Agent 编排器与工具集<br/>(agent-orchestrator / agent-tools)"]
    C2["闭环工作流与批量执行器<br/>(workflow-runner / batch-runner / sop-patch)"]
    C3["多协议模型中心<br/>(model-hub / llm-client / cli & web bridge)"]
    C4["多模态渲染与资料解析<br/>(text-creative-engine / media-gen / ffmpeg-composer / context-ingest)"]
    C5["分片持久化与系统加密<br/>(project-store / session-store / config-store safeStorage)"]
  end

  subgraph Assets["开放资产与私有协同"]
    D1["workflows/*.sop.json<br/>(8 套明文开源工作流)"]
    D2["zaowu-server/<br/>(Node.js / Docker 同构协同服务端)"]
  end

  Renderer <--> Bridge <--> Main
  Main <--> D1
  Main <--> D2
```

---

## 四、内置 8 套明文开源工作流（`workflows/`）

全部模板以可读 `.sop.json` 随仓库分发，免费开源、无阉割，支持直接运行、对话改写或导出二次开发：

| 工作流文件 | 分类 | 节点数 | 核心场景与能力 |
| :--- | :---: | :---: | :--- |
| [brand-story-launch.sop.json](./workflows/brand-story-launch.sop.json) | 品牌 | 7 | 品牌故事与新品发布短片：提炼价值观、三段式脚本、人工审校打回闭环至成片合成 |
| [campaign-review.sop.json](./workflows/campaign-review.sop.json) | 投放复盘 | 4 | 纯文字分析工作流：读入投放 CSV 与素材清单，输出胜负归因与下轮测试计划 |
| [direct-assets-to-film.sop.json](./workflows/direct-assets-to-film.sop.json) | 直出成片 | 7 | 面向成熟编导/剪辑团队：直投已有脚本、实拍图与投流数据，审核后直出 1080P 成片 |
| [ecommerce-ad-variants.sop.json](./workflows/ecommerce-ad-variants.sop.json) | 电商 | 7 | 电商投流素材多钩子批量裂变：按 5 种前 3 秒钩子快速产出差异化竖屏成片 |
| [ecommerce-data-script.sop.json](./workflows/ecommerce-data-script.sop.json) | 电商 | 5 | 商品评价与投流真实痛点数据驱动短片，经人工审校打回后成片 |
| [psa-short-classic.sop.json](./workflows/psa-short-classic.sop.json) | 公益 | 8 | 30 秒克制叙事公益短片：日常细节开场、情感转折、留白收尾与审校打回闭环 |
| [short-drama-industrial.sop.json](./workflows/short-drama-industrial.sop.json) | 影视短剧 | 10 | 短剧工业化全链路：剧本概要→全局角色/定妆审校→场景→分镜审校打回→逐镜画面/视频→配音合成 |
| [short-drama-pilot.sop.json](./workflows/short-drama-pilot.sop.json) | 短剧 | 6 | 微短剧首集高能开篇：前 3 秒冲突钩子、首集反转审校、角色锁脸与成片输出 |

---

## 五、核心工程特性与安全边界

- **多协议模型中心（Model Hub）**：原生兼容 `OpenAI Chat`、`OpenAI Responses`、`Anthropic Messages`、`Google Gemini`、阿里云百炼 `DashScope`、本地 `Ollama` 及 NewAPI/OneAPI、火山方舟、硅基流动、DeepSeek 等聚合网关，支持自定义 Path 与 JSON Headers；提供「强脑 `llm` + 快手 `workerLlm` + 视觉/视频/语音」分槽调度，大文件提纯交由轻量工兵，大幅节省 Token 成本。
- **零视频 API 成本 1080P 成片**：内置 `text-creative-engine` 与自动探测的本地 FFmpeg（`ffmpeg-finder` / `ffmpeg-composer`），支持由纯文本大模型驱动 HTML5/SVG 帧步进动效并由无头 Chromium 渲染合成 1080P MP4、高清 PNG 海报及离屏网页自动滚动录屏（`record_web_video`）。
- **12 页完整设置中心 & 热扩展插件**：覆盖常规、离线主题外观、布局魔方（CubeWidget）、模型中心、Agent 偏好、创作者全局规则、热扩展插件（`magic_widget` / `agent_skill` / `ingest_adapter` / `render_skill`）、飞书/外部集成、快捷键、团队协同与高级选项。
- **团队与企业私有协同（`zaowu-server`）**：桌面端「局域网主机模式」与开源私有服务端 `zaowu-server` 共享 100% 同构实时协同协议，支持自定义岗位权限、共享 SOP 发布、审批待办实时推送与成片资产互传。
- **本地安全与三档授权护栏**：
  - API Key 与飞书等外部凭证严格经操作系统 `safeStorage` 加密存储，无系统加密器时拒绝明文落盘，错误日志自动脱敏；
  - 内置只读命令行严格白名单防注入、工作区沙盒防同前缀路径穿越；
  - 默认 `auto` 自动安全检查（只读与常规规划自动跑，写盘/终端/外接付费模型前弹窗请示），另可选 `ask` 或 `allow_all`（极危操作始终强拦截）。
- **严苛设计合规门禁**：内嵌离线 `Inter` 与 `Geist Mono` 字体（零外网字体请求），`test/m1-security-design.test.cjs` 强校验组件零硬编码色值、全仓代码零 Emoji 与唯一品牌标识「开物」，配合全仓 React Hooks 顺序静态门禁清零运行时白屏。

---

## 六、快速开始

### 环境要求
- **操作系统**：Windows（当前桌面安装包面向 Windows 构建）
- **运行时**：Node.js `20+`（推荐 `22` / `24`）
- **可选依赖**：本地 `FFmpeg`（系统会自动探测本机可用路径，用于视频抽帧与 1080P 合成）

### 1. 本地开发与全量测试

```bash
git clone https://github.com/wqe1212/zaowu.git
cd zaowu

npm install
npm test        # 运行全量自动化单元测试（271 项用例，含安全、计费幂等与设计门禁）
npm run dev     # 启动 Vite 渲染层 + Electron 桌面端开发窗口
```

> 提示：造物深度依托桌面端主进程（加密存储、本地文件解析、FFmpeg 与无头渲染），请始终通过 `npm run dev` 或打包后的桌面端运行，勿仅用外部浏览器打开前端地址。

### 2. 构建 Windows 桌面端产物

```bash
# 仅编译渲染层
npm run build

# 构建解压即可运行的绿色目录产物（输出至 release/win-unpacked/造物 ZaoWu.exe）
npm run pack:dir

# 快速绿色预览包（跳过可执行文件签名编辑）
npm run pack:preview

# 构建完整 NSIS 安装包与 Portable 绿色版
npm run pack:win
```

> **Windows 首次打开提示说明**：当前开源 MVP 版本尚未购买商业 EV 代码签名证书，下载 Release 中的安装版或便携版首次运行时，若 Windows Defender SmartScreen 弹出未知发布者提示，点击 **「更多信息」→「仍要运行」** 即可正常启动；可通过随版附带的 `SHA256SUMS.txt` 核对安装包完整性。

### 3. 启动企业私有协同服务端（可选）

详见 [zaowu-server/README.md](./zaowu-server/README.md)：

```bash
cd zaowu-server
npm install --omit=dev
ZAOWU_ROOM_CODE=YOUR-SECRET PORT=19620 npm start
```

或使用 Docker Compose 一键部署：

```bash
cd zaowu-server
docker compose up -d
```

---

## 七、目录结构与核心文档

```text
zaowu/
├─ docs/
│  ├─ assets/                 # README 演示动图与实机界面展示图
│  ├─ product-philosophy.md   # 造物产品哲学与理念（核心 Slogan 与三大铁律）
│  ├─ BRAND-PHILOSOPHY.md     # 造物品牌定位与首要产品哲学宪章（最高设计准则）
│  ├─ user-manual.md          # 用户入门与全功能操作手册
│  ├─ commands-reference.md   # 统一命令总线、Agent 工具风险分级与分片存储规范
│  └─ upgrade-roadmap.md      # 架构演进与工程优化规划
├─ electron/                  # Electron 主进程、IPC 通道与全部核心后端服务
├─ shared/                    # 主进程、渲染层与测试共享的 Schema、补丁与规则模块
├─ src/                       # React 19 前端工作台、双画布、3D 导演台与 12 页设置中心
├─ workflows/                 # 8 套明文开源 .sop.json 工作流模板
├─ zaowu-server/              # 企业私有协同服务端（Node.js + Docker Compose）
├─ test/                      # 全量 Node 原生单元测试与安全/设计门禁套件（271 项用例）
├─ scripts/                   # 开发启动、打包后处理与桌面冒烟脚本
├─ AGENTS.md                  # 面向 AI 协作开发的全局哲学与工程准则
├─ GEMINI.md                  # 面向 Antigravity / Gemini 的项目最高准绳
├─ README.md                  # 简体中文项目介绍
├─ README.en.md               # English Project Introduction
└─ LICENSE                    # Apache License 2.0
```

---

## 八、开源许可

本项目采用 [Apache License 2.0](./LICENSE) 开源许可，允许自由使用、修改、商业分发及二次开发。
