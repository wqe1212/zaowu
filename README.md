<div align="center">

# 造物 · ZaoWu

**把内容流程写成一份可读的 JSON，改哪一步就只重跑哪一步。**

开源桌面软件，Windows / macOS / Linux。策划、脚本、分镜、审校、合成放在明文 `.sop.json` 里，画布用来看全局和逐镜微调，模型和 Key 都是你自己的。

[**下载 v0.0.08**](https://github.com/wqe1212/zaowu/releases/latest) · [看 12 秒实机成片](./docs/assets/zaowu-real-run-1080p.mp4) · [9 套工作流](./workflows) · [English](./README.en.md)

[![造物在隔离环境跑出的 12 秒 1080P 成片：三幕脚本、分镜、配音、合成，全程没有用视频生成模型](./docs/assets/zaowu-real-run-poster.png)](./docs/assets/zaowu-real-run-1080p.mp4)

`51 秒` 跑完 · `1920×1080` H.264 + AAC · `11.68 秒` · ModelScope 云端免费额度 `Qwen/Qwen3.5-35B-A3B` + 本机 FFmpeg 合成 · 无视频生成模型

</div>

**先看适不适合你**

- 手里已经有模型或 Key（OpenAI 兼容、Anthropic、Gemini、百炼、本机 Ollama 都行），想让 AI 按固定流程干活，而不是每次重新抽卡。
- 要交给客户或老板的不只是一条视频，还有流程文件、审校记录、费用表和校验清单。
- 能接受一个未签名的开源桌面软件：Windows 免安装包约 107 MB，首次打开会弹 SmartScreen。

**三步跑起来**

1. 下载 Windows 免安装包，双击。首次打开点「更多信息 → 仍要运行」。
2. 填一个模型 Key，或让本机 Ollama 跑起来；缺 FFmpeg 时在首启向导或「设置 → 模型中心」点「一键下载并校验官方静态 FFmpeg」（不修改系统 PATH 与注册表），也可手动指定路径或使用本机已有环境。
3. 点「跑我的第一支片」，等 2 到 3 分钟，得到一条带音轨的 1080P MP4。

没有 Key 也能先体验：首启与工作台入口是一屏式 6 大商业场景画廊——电商新品带货、知识干货口播、微短剧分镜预演 3 大场景支持改词实时绘制 1080P 动态版式帧（品牌/规格/数字/角色与台词随输入更新，内置版式渲染、非 AI 绘图）、1080P 平滑推近微动效、短剧双声线与正反打、单镜局部重做与离线验收包；企业培训、文章一键成片、3D 运镜为预览示意版式帧。本机真实配音与 FFmpeg 成片，全程通常 1–2 分钟，取决于电脑性能与配音时长；传统零密钥模式仍只生成文档演示包，不含视频，也不冒充成片。

> 上面的 51 秒 来自 2026-12-14 的本地隔离环境：Windows v0.0.08 构建、全新用户目录、ModelScope 云端免费额度上的 Qwen/Qwen3.5-35B-A3B（关闭长思维链）、本机语音与本机 FFmpeg（画面为本地占位分镜预演帧，不含视频生成模型）。免费额度不承诺长期可用；换成你自己的模型或 Key 也能跑，时间取决于模型速度。

> 未签名、本地桌面、BYOK。不送云端算力，不做云同步。三端都打了包，Windows 包实测最多；macOS / Linux 还没做真机全流程验证。

---

## 一、这条 12 秒的片子是怎么跑出来的

**别把造物当成又一个无限画布或抽卡网页。** 无限画布在造物里只是呈现和逐镜微调层；造物真正的底座是**把团队内容流程写成明文**（`.sop.json`）——把策划、脚本、分镜、审校、合成环节沉淀为可读、可改、可版本回滚的 JSON 产线。编排专家节点本身就是创意，流程文件归你自己，随时换模型、随时带走。

上面的实机成片来自内置模板 [emotion-short-30s.sop.json](./workflows/emotion-short-30s.sop.json)：8 个节点自动串联，期间在「04 三幕脚本审校卡点」与「06 分镜表与字幕草稿」停下来等人审校，通过后自动逐镜配音并由本机 FFmpeg 合成 1080P MP4。

![造物 3 步开箱：环境探测、一键载入模板、门禁与演示交付包](./docs/assets/01-onboarding-3step.png)

首启向导只探测本机 `127.0.0.1:11434` 与已保存的 Key，3 秒严格超时，不读取 Key 内容、不写入磁盘、不发外网请求。缺模型或 FFmpeg 时会在开跑前直接亮红灯提示；FFmpeg 缺失时可在向导或「设置 → 模型中心」内一键下载并校验官方静态包（展示可信源、实时进度与取消，校验官方 SHA-256 并做 ZIP 路径穿越防护，仅解压 `ffmpeg.exe` 与 `ffprobe.exe` 到应用私有目录，不改系统 PATH 或注册表），装完自动回填并即时转绿，仍保留手动选择路径与自带环境回退；零密钥模式只生成带黄色 `Demo Data` 标注的文档演示包（不含视频），绝不冒充真实成片。

---

## 二、打回之前，先把账算清

审校卡点不是摆设。每个审校节点支持显式 `edgeType: "reject"` 驳回边：

```json
{ "id": "e_reject_script", "source": "n3b_review", "target": "n3_director", "label": "退回重写三幕脚本", "edgeType": "reject", "maxRetries": 2 }
```

点击「打回上游重做」前，系统用前后端同源的 DAG 影响集算法（`shared/reject-impact.cjs`）先把账算清：左列是**将重跑 · 会调用模型**，右列是**将复用 · 不重复扣费**。与驳回目标无依赖关系的并行分支、已锁定且有有效产出的节点不会跟着重跑，BYOK 场景下不白烧模型费用。

![造物审校卡点：打回前实时显示将重跑与将复用两列](./docs/assets/02-partial-reject-billing-guard.png)

---

## 三、交付不是一条视频，是一包证据

一键导出交付包（`.delivery.zip`），不依赖造物客户端即可离线核验：

- `sop/`：本版明文工作流 `.sop.json`，可直接文本编辑或进 Git 复用；
- `review-log.json` / `review-log.csv`：审校账本（节点、驳回理由、重试次数、输出哈希）；
- `cost-report.csv`：费用表（没有价格数据时留空，绝不编造）；
- `checksums.txt`：全部文件 SHA-256 校验清单；
- `acceptance-report.html`：无外链可打印离线验收报告（没有审校记录时绝不写成「通过」）。

![造物交付包：导出路径、文件数、SHA-256 与验收报告](./docs/assets/03-verifiable-delivery-pack.png)

> **早鸟捉虫**：[报 Bug](https://github.com/wqe1212/zaowu/issues/new?template=01-bug-report.yml) · [提体验建议](https://github.com/wqe1212/zaowu/issues/new?template=02-ux-feedback.yml) · [讨论区 #1](https://github.com/wqe1212/zaowu/discussions/1) · [兼容性实测 #3](https://github.com/wqe1212/zaowu/issues/3) · [产品哲学](./docs/product-philosophy.md) · [更新日志](./CHANGELOG.md)

---

## 四、它和画布 / 节点工具的区别

| 关注点 | 云端抽卡 / 画布与节点工具 | 造物 ZaoWu（开源 Apache-2.0） |
| :--- | :--- | :--- |
| **流程归属与复用** | 平台黑盒，或偏底层模型算子难以给内容团队交接 | **明文 `.sop.json`**，Git 可管理、团队可复用、可脱离软件带走 |
| **人工审核与打回** | 抽卡不满意全量重跑，并行分支跟着重复扣费 | **内置审校卡点 + DAG 影响集**，打回前明列「将重跑 / 将复用」 |
| **交付与密钥边界** | 仅导出单条视频，多绑定云账号与云积分 | **100% BYOK + 本机加密**，一键导出含审校与 SHA-256 的交付包 |

---

## 五、适合谁 / 不适合谁

| 适合你 | 暂时不适合你 |
| :--- | :--- |
| 已有本机 Ollama 或任意兼容 API Key，想把内容流程固化下来反复跑 | 希望下载完零配置、免密钥直接免费白嫖云端 AI 生成视频 |
| 需要给客户、老板或内部团队交付「流程 + 审校记录 + 校验清单」 | 需要成熟云端多人 SaaS 同步账号体系或商业签名免弹窗安装包 |
| 想用 Windows（或自行从源码运行）参与开源共创、按需改写工作流 | 依赖 macOS / Linux 已经过完整真机实测的零障碍商用体验 |

> **首次启动系统提示说明**：当前三端开源构建均未购买商业代码签名证书。Windows SmartScreen 点 **「更多信息 → 仍要运行」**；macOS 右键应用 → **打开**，或执行 `xattr -cr "/Applications/造物 ZaoWu.app"`；Linux 先 `chmod +x` 再运行 AppImage。下载后可用 `SHA256SUMS.txt` 核对完整性。

---

## 六、快速开始（按你的目的选一条路）

- **A. 只想先看结构（零密钥）**：打开软件 → 3 步向导选「一键生成演示包」，立即导出含 `.sop.json`、审校骨架、验收报告与 `checksums.txt` 的文档演示包（不含视频）。
- **B. 想跑一条真实有声成片**：配置任一文本模型（本机 Ollama 或任意兼容 API Key），缺 FFmpeg 时在首启向导或「设置 → 模型中心」点「一键下载并校验官方静态 FFmpeg」即可自动安装到应用私有目录并即时转绿（也保留手动指定 `ffmpeg.exe`、系统 PATH 或自带环境回退，不改系统 PATH 与注册表），点击「一键跑通」约 2–3 分钟产出 1080P MP4。
- **C. 想改流程或二次开发**：直接编辑 `workflows/*.sop.json` 或通过源码运行：

### 环境要求与源码开发

- **桌面端支持**：三端均已配置打包（Windows x64 安装版/便携版实测最多；macOS Apple Silicon / Intel `.dmg` 与 Linux x64 AppImage 已打包，尚未在真机完成全流程验证）
- **源码运行时**：Node.js `20+`（推荐 `22` / `24`）+ 可选本地 `FFmpeg`（用于视频抽帧与 1080P 合成）

```bash
git clone https://github.com/wqe1212/zaowu.git
cd zaowu

npm install
npm test        # 全量自动化测试（447 项：446 通过 / 0 失败 / 1 跳过，含安全、计费幂等与设计门禁）
npm run dev     # 启动 Vite 渲染层 + Electron 桌面端开发窗口
```

```bash
npm run build        # 编译渲染层
npm run pack:dir     # 构建绿色目录产物（release/win-unpacked/造物 ZaoWu.exe）
npm run pack:win     # 构建 Windows NSIS 安装包与 Portable 便携版
```

> 如需部署企业私有协同服务端，详见 [zaowu-server/README.md](./zaowu-server/README.md)（支持 Node.js 与 Docker Compose）。

---

## 七、内置 9 套明文开源工作流（`workflows/`）

全部模板以可读 `.sop.json` 随仓库分发，免费开源、无阉割，支持直接运行、克隆复用或对话改写：

| 工作流文件 | 分类 | 节点数 | 核心场景与能力 |
| :--- | :---: | :---: | :--- |
| [brand-story-launch.sop.json](./workflows/brand-story-launch.sop.json) | 品牌 | 7 | 品牌故事与新品发布短片：提炼价值观、三段式脚本、人工审校打回闭环至成片合成 |
| [campaign-review.sop.json](./workflows/campaign-review.sop.json) | 投放复盘 | 4 | 纯文字分析工作流：读入投放 CSV 与素材清单，输出胜负归因与下轮测试计划 |
| [direct-assets-to-film.sop.json](./workflows/direct-assets-to-film.sop.json) | 直出成片 | 7 | 面向成熟编导/剪辑团队：直投已有脚本、实拍图与投流数据，审核后直出 1080P 成片 |
| [ecommerce-ad-variants.sop.json](./workflows/ecommerce-ad-variants.sop.json) | 电商 | 7 | 电商投流素材多钩子批量裂变：按 5 种前 3 秒钩子快速产出差异化竖屏成片 |
| [ecommerce-data-script.sop.json](./workflows/ecommerce-data-script.sop.json) | 电商 | 5 | 商品评价与投流真实痛点数据驱动短片，经人工审校打回后成片 |
| [emotion-short-30s.sop.json](./workflows/emotion-short-30s.sop.json) | 情绪短片 | 8 | 30 秒克制叙事三幕短片：日常细节开场、情感转折、留白收尾与双审校打回闭环 |
| [product-launch-ad-loop.sop.json](./workflows/product-launch-ad-loop.sop.json) | 广告投放 | 10 | 新品发布双闭环：三源资料融合→策略分镜→人工审校→HTML/SVG 与 3D 白模出片→配音→合成→模拟投流台归因回写 |
| [short-drama-industrial.sop.json](./workflows/short-drama-industrial.sop.json) | 影视短剧 | 10 | 短剧工业化全链路：剧本概要→全局角色/定妆审校→场景→分镜审校打回→逐镜画面/视频→配音合成 |
| [short-drama-pilot.sop.json](./workflows/short-drama-pilot.sop.json) | 短剧 | 6 | 微短剧首集高能开篇：前 3 秒冲突钩子、首集反转审校、角色锁脸与成片输出 |

---

## 八、三大工作区与系统架构

顶栏一体化切换三大工作区（**造物 Agent** / **专家画布** / **无限画布与 3D 导演台**），同一套项目、对话历史与产物跨视图互通：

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
    C1["Agent 编排器与工具集 (agent-orchestrator / agent-tools)"]
    C2["闭环工作流与批量执行器 (workflow-runner / batch-runner / sop-patch)"]
    C3["多协议模型中心 (model-hub / llm-client / cli bridge)"]
    C4["多模态渲染与资料解析 (text-creative-engine / media-gen / ffmpeg-composer / context-ingest)"]
    C5["分片持久化与系统加密 (project-store / session-store / config-store safeStorage)"]
  end

  subgraph Assets["开放资产与私有协同"]
    D1["workflows/*.sop.json (9 套明文开源工作流)"]
    D2["zaowu-server/ (Node.js / Docker 同构协同服务端)"]
  end

  Renderer <--> Bridge <--> Main
  Main <--> D1
  Main <--> D2
```

- **多协议模型中心（Model Hub）**：兼容 OpenAI Chat / Responses、Anthropic Messages、Google Gemini、阿里云百炼、本地 Ollama 及主流聚合网关；密钥全部经操作系统 `safeStorage` 加密存储，无加密器拒绝明文落盘，零遥测、零隐蔽追踪。
- **计费幂等与离线翻译**：付费 POST 与只读轮询彻底隔离并携带 `Idempotency-Key`；内置本地离线神经翻译（Bergamot WASM）翻译模型英文思考过程，零额外安装包体积与 API 费用。
- **目录结构**：`docs/`（哲学、手册与演示素材）、`electron/`（主进程服务与 IPC）、`shared/`（前后端共享 Schema 与规则）、`src/`（React 19 渲染层）、`workflows/`（9 套开源模板）、`zaowu-server/`（私有协同服务端）、`test/`（447 项自动化测试与安全/设计门禁）。

---

## 九、开源许可

本项目采用 [Apache License 2.0](./LICENSE) 开源许可，允许自由使用、修改、商业分发及二次开发。
