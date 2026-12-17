<div align="center">

# 造物 · ZaoWu

**别让一条视频卡在「改第 3 镜」上。**

面向电商、MCN 与企业团队的白盒视频产线（Video CI/CD）：零密钥先跑出 1080P 有声样板，改一镜只重算一镜，每次交付带审校账本与校验包。Windows 桌面包已含离线合规词库筛查与单镜换图撤销；源码主线已合入 CSV 表格批产、原生 MCP（10 工具）外部编程助手直连、单镜 A/B 回灌与导演技能包。

`简体中文` · [English](./README.en.md)

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)
[![Release v0.0.08](https://img.shields.io/badge/release-v0.0.08-d4a017.svg)](https://github.com/wqe1212/zaowu/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-4b5563.svg)](#download)
[![Zero-key demo](https://img.shields.io/badge/zero--key%20demo-ready-0f766e.svg)](#zero-key-quick-start)

[**下载 v0.0.08**](https://github.com/wqe1212/zaowu/releases/latest) · [Windows 便携版](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x64-Portable.exe) · [Windows 安装版](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x64-Setup.exe) · [macOS Apple Silicon](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-arm64.dmg) · [macOS Intel](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x64.dmg) · [Linux AppImage](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x86_64.AppImage) · [校验文件](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/SHA256SUMS.txt)

<sub>Windows 双包于 2026-12-17 09:28 CST 同版刷新（基于 main d15c3b3，版本仍为 v0.0.08）；macOS / Linux 沿用 2026-12-17 00:08 CST 包。Windows x64 Portable 与 Setup（当前用户模式装入隔离目录）均完成隔离真机 E2E；macOS / Linux 尚未做真机全流程验证。未签名，首次打开 SmartScreen 请点「更多信息 → 仍要运行」。</sub>

[![造物 ZaoWu 8 秒无声循环演示：甲方只改第 3 镜一句台词，只重做第 3 镜，审校账本可查（虚构品牌青禾）](./docs/assets/readme-v2/zaowu-readme-hero-8s-zh.gif)](https://github.com/wqe1212/zaowu/releases/latest)

`零密钥实测` 两轮 9 案例 19.99–43.48 秒出 1080P 有声样板（00:08 包，9/9 通过，均 ≤45 秒；单机单次非承诺） · `改第 3 镜` 只重算该镜，其余 5 镜文件哈希不变 · `交付包` 新包 15 文件 / 14/14 校验（含合规筛查报告；旧包 14 文件 / 13/13，9 包共 117/117） · `源码主线` CSV 批量矩阵 + 原生 MCP（10 工具）+ 单镜 A/B 回灌与导演技能包

</div>

**Windows 下载版与源码有何区别？** 下载版有 3 个动态场景和 3 个预览场景。企业培训改词会更新配音和字幕，示意图上的大字保持原样。当前源码已支持培训画面同步重绘（4 个动态、2 个预览）和审校退回重做。下方场景分类按下载版列出。

**先看适不适合你**

- **适合**：电商、MCN、企业内容团队；片子要上量、要交甲方；受够了改一版就整条重抽；需要每次交付都带审校记录和逐文件校验；或者希望让 Claude Code / Codex / Cursor 等编程助手通过标准 MCP 调起确定性视频产线。
- **也适合**：独立创作者想先用 0 模型 Key 的方式，在本机看清一条 6 镜片从分镜到成片长什么样。
- **暂时不适合**：只想要云端多人 SaaS 订阅、纯大模型实时生成写实电影画面，或者需要无需拉源码、在桌面安装包里直接一键跑本地 GPU 生图并自动回灌主片（见「现在能用什么，与下一步」）。

<a id="workbench"></a>
## 真实工作台截图（6 张）

<details>
<summary><strong>展开：界面实拍 4 张 + 成片抽帧 2 组（Windows v0.0.08，2026-12-16 隔离环境）</strong></summary>

1. **一屏 6 大商业场景画廊**（界面实拍）：上方 3 张是动态版式（改词即画入），下方 3 张是预览示意版式。

![一屏 6 大商业场景画廊](./docs/assets/readme-v2/01-scene-gallery.png)

2. **电商改词主画布**（界面实拍）：品牌名改成「青禾」、规格改成「350 毫升」，改词已实时画进 6 个故事板。

![电商改词主画布：青禾 / 350 毫升](./docs/assets/readme-v2/02-ecommerce-custom-edited.png)

3. **第 3 镜局部重做前后**（成片抽帧）：只改第 3 镜台词并点「重做本镜 3」；只 +1 次本机配音、只重渲染该镜，其余 5 镜配音与画面文件 SHA-256 不变。

![第 3 镜局部重做前后成片抽帧](./docs/assets/readme-v2/03-redo-shot3-before-after.png)

4. **三条动态产线完整成片抽帧**（电商默认 / 知识默认 / 短剧 A/B 交替正反打）：6 镜 × 3 行，18 帧完整展示动态版式、字幕净空与收尾双人同框。

![三条动态产线完整成片抽帧](./docs/assets/readme-v2/04-dynamic-default-3scenes.png)

5. **知识口播改词工作台**（界面实拍局部，裁去含本机导出路径的回执区）：输入「毛利率和加价率有什么区别？进价80元，售价100元，毛利率20%，加价率25%。」自动拆成 6 镜。

![知识口播改词工作台](./docs/assets/readme-v2/05-knowledge-workbench-crop.png)

6. **双角色短剧改词工作台**（界面实拍局部，裁去含本机导出路径的回执区）：林晚 / 周屿双角色，前四句对白换序成 A、A、B、B 后，正反打与字幕归属逐镜同步。

![双角色短剧改词工作台](./docs/assets/readme-v2/06-drama-workbench-crop.png)

> 截图内耗时是当时单次运行界面显示的实测读数，各轮会波动；下方成本表给出两轮 9 案例口径。全部品牌与数据为虚构离线样板；画面为内置精调版式帧，非 AI 实时绘图。
</details>

<a id="why-zaowu"></a>
## 为什么不是又一个抽卡画布？

**自由画布适合独立创作者拍单条样片、试风格、找灵感；造物不是不做短剧，也不是说自由画布没用。** 但当一个团队从「拍一条」走到「每周上量、交甲方验收」，真正卡人的是三件事：

1. **改第 3 镜重烧全片，费钱。** 抽卡式画布里改一镜，常常要重抽该镜甚至回退重跑，结果靠运气，费用随模型 / 积分走。造物把单镜做成可独立重算的单元：改第 3 镜台词只重算第 3 镜的配音与动态版式帧，其余 5 镜文件原样复用，最后整条在本机重新合出。实测只 **+1 次本机配音**、重做 **37.42 秒**（另一轮 23.99 秒）；整条成片仍由本机 FFmpeg 重新编码，不吹「只编那几秒」。
2. **50 条同类商品片，手工逐条跑不起。** 造物在 `main` 源码主线已合入无头 CSV 批量矩阵（`node bin/zaowu-cli.cjs batch --csv matrix.csv`）：喂入多行表格一次跑出多条 1080P 成片、各自验收包与汇总审校账本；改其中一行只重算该行，坏行隔离跳过、修好后 `--resume` 只补该行（尚未打入 v0.0.08 桌面安装包，开发者拉源码即可实跑）。
3. **出了错没审校账本，没法验收。** 造物每一轮留下审校账本与离线交付包：`.sop.json` 快照、审校记录、成本表、checksums、离线验收报告与词库筛查报告（`compliance-report.json`）；2026-12-17 上午刷新的 Windows 新包导出 15 文件、checksums 14/14，此前 00:08 包为 14 文件 / 13/13（实测 9 包 117/117）。

**造物把「单条创作画布」升级为面向量产与验收的白盒视频产线（Video CI/CD）：可增量重算、可局部审校、交付可核、本地零抽成。**

### 15 秒对照：造物 vs 自由抽卡式 AI 影视画布 / 云端订阅工具

| 你遇到的断点 | 自由抽卡式 AI 影视画布 / 云端订阅工具（类别） | 造物 ZaoWu（Apache-2.0 · 本地桌面 + 源码产线） |
| :--- | :--- | :--- |
| **起步与费用** | 通常先接模型 Key 或登录云端订阅，按模型调用 / 积分计费 | **零密钥先跑**：0 模型 API Key、0 次模型调用；内置精调版式帧 + 本机语音 + 本机 FFmpeg；实测两轮 9 案例 19.99–43.48 秒（均 ≤45 秒，非固定承诺）；软件不收订阅抽成 |
| **改第 3 镜** | 常见做法是重抽这一镜或回退重跑，费用随所选模型走 | **只重算第 3 镜**：只重渲染该镜动态版式帧、只重新合成该镜配音（实测 +1 次本机配音）；其余 5 镜 WAV 与画面文件 SHA-256 不变；整条成片由本机 FFmpeg 重新合出 |
| **50 条同类商品片** | 通常逐条手工抽卡，靠人力和并发堆量 | **`main` 源码已合入**（不在桌面安装包）：`zaowu-cli` + CSV 表格批量矩阵；改一行只重算该行，坏行隔离可 `--resume` 续跑 |
| **交甲方验收** | 过程常散在会话或聊天记录里，交出去往往只剩成片或分享链接 | **离线交付包**：明文 `.sop.json`、审校账本、成本表、`checksums.txt`、离线验收报告、词库筛查报告 `compliance-report.json`；Windows 新包每次导出 15 文件 / 14 项校验全过（00:08 旧包 14 文件 / 13 项，实测 9 包 117/117） |
| **接本地工作流 / 编程助手** | 以云端模型为主，单镜防误覆盖与审校锁约束深浅不一 | **`main` 源码已合入**（不在桌面安装包）：原生 MCP stdio（10 工具，含 `zaowu_compliance_check`、乐观锁单镜重做、A/B 回灌与撤销）与 `npm run setup -- --host claude\|codex\|cursor\|antigravity\|generic`；ComfyUI 断线续跑、单镜 A/B 回灌主片与撤销已在本地模拟服务跑通（mock 产出 640×360 合成占位图，非 AI 实绘，尚未连真实 GPU）；附导演技能包 `skills/zaowu-producer/SKILL.md` |

<a id="cost"></a>
## 真实单条成片 / 返工成本对照

| 成本项 | 造物 v0.0.08 实测（Windows 便携包） | 自由画布 / 云端订阅工具（类别） |
| :--- | :--- | :--- |
| 单条 6 镜电商改词成片（青禾 / 350 毫升，首轮） | 点击合成 → 画布可播 **43.29 秒**（同包另一时段 28.90 秒）；成片 35.76 秒 | 由所选模型 / 订阅方案与重抽次数决定；本轮未测同行单价，不列数字 |
| 改第 3 镜台词后局部重做 | **37.42 秒**（另一时段 23.99 秒）；重做成片 35.04 秒、音画差 0.023 秒；只 +1 次本机配音（6→7 次）、只重渲染第 3 镜；其余 5 镜配音与画面文件哈希不变 | 通常需重新生成该镜，按次计费；重做结果可控性有限 |
| 9 个案例主合成（3 动态默认 / 改词 + 3 预览改词） | 同包两轮 **19.99–43.48 秒**（两轮各 9/9 通过，均 ≤45 秒） | 云端并发受订阅配额与积分影响，单价各异 |
| 每次交付包 | 新包 **15 个文件 / 14 项校验全部通过**（含 `compliance-report.json`，隔离实测）；00:08 旧包 14 个文件 / 13 项（每包 13/13；9 包 117/117）；离线可核验 | 往往只有成片或分享链接，审校与校验另购 / 另接 |
| 零密钥路径的模型 API 费用 | **0 元**（0 模型 API Key、0 次调用）；成本为本机耗时与电费 | 按模型 / 积分或订阅付费 |
| 接自己模型的费用 | 本轮未测 BYOK 模式；费用由你的模型服务商结算，造物本地不收订阅抽成、不经手模型费 | 自带 Key 或使用平台模型订阅，由平台规则决定 |

> **口径**：上表零密钥耗时与 9 包 117/117 来自 2026-12-16 至 17 凌晨、同包同代码两轮隔离真机 E2E（Windows x64 Portable，空用户目录，0 API Key，本机 Windows SAPI 中文女声，私有官方静态 FFmpeg 9.1）；同轮 9 案例的点击合成 → 可播范围：最终轮 28.43–43.48 秒、上一时段 19.99–31.46 秒；单机单次、受 CPU / 磁盘负载影响，不是固定耗时承诺。当时本地实测包 107,199,258 字节（SHA-256 `692237e8…e158ba82`），与 00:08 公开 Portable（107,199,255 字节）不是同一字节文件。2026-12-17 上午同版刷新的 Windows 新包（源码 `main d15c3b3`）：Portable（107,261,354 字节，SHA-256 `5fb75bd2…`）与 Setup（114,961,612 字节，`f2af1258…`）各 95/95 项隔离真机检查通过（词库筛查、单镜换图与撤销、15 文件 / 14 项导出）；公开下载件与隔离实测候选包同字节，本轮公开件只做 SHA-256 指纹、更新清单与差分块核验，未在公开下载件上重跑两轮 9 案例全量计时，旧耗时数字不代表新包实测。

<a id="download"></a>
<a id="zero-key-quick-start"></a>
## 零密钥先看片（3 步）

1. **下载并打开**：[Windows 便携版](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x64-Portable.exe)（约 107 MB）或 [Windows 安装版](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x64-Setup.exe)；未签名，首次打开 SmartScreen 点「更多信息 → 仍要运行」。若本机已有旧版全用户安装（如 0.0.5），安装程序会请求管理员提权，也可用 `/S /currentuser` 按当前用户安装。若本机缺 FFmpeg，按首启向导或「设置 → 模型中心」提示一键下载并校验官方静态 FFmpeg（不改系统 PATH）。macOS / Linux 包见上方直链（仍为 00:08 包）。
2. **第一眼选场景**：打开后是一屏 6 张场景卡，点「电商新品带货」「知识干货口播」「微短剧分镜预演」任一动态场景，或「企业培训宣教」「文章一键成片」「3D 运镜与多分支画布」任一预览场景。不填模型 Key，也不用敲命令。
3. **改词 → 筛查 → 合成 → 局部重做 / 换图 → 导出**：在导演表单把品牌名 / 规格 / 标题 / 要点 / 台词改成自己的话（也可以直接用默认）；台词命中内置合规词库会即时标红，仅 4 条纯营销语气词可一键快捷替换，其余需按证据手改。点「立即合成 1080P 预览成片」；成片在画布内可播后，可改某一镜台词点「重做本镜」，或在素材面板替换该镜配图（已有 A/B 版本或本地 PNG）并撤销；最后「一键导出离线验收包」，按 `checksums.txt` 核对 14 项校验（共 15 个文件，含 `compliance-report.json`）。

> 界面如实标注：3 个动态场景是内置精调版式帧（程序化渲染，非 AI 实时绘图），你改的词会真实画进 1080P 分镜并进入本机配音与烧录字幕；3 个预览场景是专属示意帧，改词进入配音、字幕与成片，但画面不随改词重绘。零密钥路径全程 0 平台模型调用。

<a id="ships-today"></a>
## 现在能用什么，与下一步

### 1. v0.0.08 公开桌面包已实测可用（Windows x64 Portable 与 Setup，隔离环境）

- **离线合规词库筛查（2026-12-17 上午刷新包新增）**：内置 66 条分层词库（广告法极限词 33 / 医疗功效夸大 18 / 金融保本承诺 15，规则版本 `zaowu-compliance-cn-2026.12-v2`）。台词即时标红并在合成 / 导出前筛查：仅 4 条纯营销语气词（爆款→常规款、必买→可选、抢购→选购、闭眼入→按需选择）可一键快捷替换，其余 62 条需按证据手改、绝不自动改写、不纳入一键替换（「100%有效」「国家级」「销量第一」等不会给出替换词）。strict 模式命中阻断即拦截、不产生成片与验收包；warn 模式提示后放行并在验收包标记。桌面端不提供关闭开关；界面与报告明示「仅为内置词库离线筛查，未命中不代表合规、不构成法律意见」。
- **单镜替换配图与撤销（2026-12-17 上午刷新包新增）**：成片后可在素材面板为单镜选择已有 A/B 版本或本地 PNG 回灌重合成 1080P；只重渲染该镜动态版式帧，其余 5 镜画面与 6 段配音复用；撤销恢复上一版，成片字节与上一版一致；每次换图 / 撤销写入审校账本并刷新验收包。A/B 素材可由源码主线 CLI `ab-generate` 生成；ComfyUI 侧仍为本地 mock 实测。
- **一屏 6 大商业场景**：3 个动态版式（电商新品带货 / 知识干货口播 / 微短剧分镜预演）+ 3 个预览示意版式（企业培训宣教 / 文章一键成片 / 3D 运镜与多分支画布）；首屏零环境报错墙、零命令行黑话、弹层嵌套 0。
- **改词即画入**：电商改「青禾 / 350 毫升」后 6/6 镜画入新品牌、5/6 镜画入新规格（第 2 镜痛点版式不设规格位）；知识短要点自动拆 6 镜并保留 80 / 100 / 20% / 25% 数字卡；短剧换序后说话人、字幕归属与正反打逐镜一致。
- **零密钥模式**：两轮隔离真机 E2E 各 9 个案例全部通过（9/9），0 模型 API Key、0 次模型调用；主合成 19.99–43.48 秒（两轮范围，均 ≤45 秒）；9 案例音画差均为 0.023 秒。
- **单镜局部重做**：改第 3 镜台词只重算第 3 镜，实测 +1 次本机配音；其余 5 镜 WAV 与动态版式帧文件 SHA-256 不变；重做 37.42 秒 / 23.99 秒（两轮）。
- **审校与可验交付**：审校账本记录首轮 approve → reject `shot_3` → approve；Windows 新包交付 15 文件（含 `compliance-report.json`），checksums 14/14；00:08 旧包为 14 文件、checksums 13/13（9 个实测包共 117/117）。
- **观感与硬校验**：1080P 成片、底部锚定推近微动效、主画布 `<video>` 首帧 poster；动态模板 36 帧前景底边最大 760px（≤790px），成片抽帧 66 帧中进入字幕带上方（y<810）的白字为 0。

### 2. `main` 源码已合入（开发者与外部编程助手直连，尚未打入 v0.0.08 桌面安装包）

- **无头 CSV 批量矩阵（`bin/zaowu-cli.cjs`）**：喂入 CSV 表格一次跑出多条 1080P 成片、各自验收包；改其中一行只重算该行（其余行成片与指纹逐字节不变）；插入坏行自动隔离跳过、修复后 `--resume` 只补该行。
- **原生 MCP stdio 服务与一条命令接入编程助手（`bin/zaowu-mcp.cjs`）**：提供 10 个标准工具与 2 个 Resources（`zaowu_list_scenes_sops`、`zaowu_compliance_check`、`zaowu_run_job`、`zaowu_status_fingerprints`、`zaowu_redo_shot`、`zaowu_export_pack`、`zaowu_comfyui_run`、`zaowu_ab_generate`、`zaowu_ab_select`、`zaowu_ab_undo`），支持明确作用域防误跑、带必填理由与 SHA-256 乐观锁的单镜局部重做，以及 A/B 选优回灌与撤销；通过 `npm run setup -- --host claude|codex|cursor|antigravity|generic` 生成接入配置、`npm run mcp:check -- --handshake-only` 做握手自检（完整指南见 [docs/mcp-setup.md](./docs/mcp-setup.md)）。
- **本地 ComfyUI 标准 API 桥接、单镜 A/B 选优回灌与撤销（`shared/comfyui-adapter.cjs`、`bin/zaowu-cli.cjs`）**：支持按镜生成、单镜断线保留已完成镜头、恢复后 `--resume` 只补失败镜；`ab-generate` 抽两版素材后，`ab-select --apply` / `ab-apply` 把选中素材回灌主片重合成 1080P 成片（只重渲染该镜，其余 5 镜动态帧与 6 段 WAV 复用，审校账本留痕并重新导出验收包），`ab-undo --apply` 撤销并回退到上一选中版本。目前为本地模拟服务（mock）实测：产出是 640×360 合成占位图，不是 AI 绘图，尚未连真实 GPU ComfyUI；仅电商 / 知识 / 短剧动态场景支持素材回灌，预览场景返回 `NOT_DYNAMIC_SCENE`。
- **离线合规词库筛查（`shared/compliance-guard.cjs`、CLI `compliance-check`、MCP `zaowu_compliance_check`）**：66 条分层词库（规则版本 `zaowu-compliance-cn-2026.12-v2`），仅 4 条纯营销语气词可一键快捷替换，其余 62 条只给手改指引、不提供自动替换词；strict 阻断 / warn 提示；导出包含 `compliance-report.json` 与免责声明。仅为内置词库离线筛查，未命中不代表合规、不构成法律意见。
- **外部编程助手导演技能包（`skills/zaowu-producer/SKILL.md`）**：标准 frontmatter + 导演规程（列场景与 SOP → 明确作用域：单条或 CSV 批量 → 查镜头状态与指纹 → 带理由 + 乐观锁单镜重做 → A/B 选优回灌与撤销 → 导出并校验交付包），附 CLI / MCP 工具映射、常见错误码与诚实底线；Claude Code / Codex / Cursor / Antigravity 等能读文件的编程助手均可加载，各宿主加载方式见 [docs/mcp-setup.md](./docs/mcp-setup.md)。

### 3. 下一步开发中（尚未合入）

- **长文 / 长视频 9:16 与 16:9 双比例切片矩阵**。
- **真实 GPU ComfyUI 联调**与更完整的素材回灌形态（当前仅在本地 mock 服务实测，素材以画框嵌入目标镜动态帧右侧视觉区，不替换模板原主体）。

### 边界与尚未验证

- **Windows 桌面新包**：Portable 与 Setup 各完成一轮 95/95 项隔离真机 E2E；Setup 实证的是 `/S /currentuser` 当前用户模式装入隔离目录与静默卸载，交互式双击 UAC 路径未自动化验证；本机存在旧版 0.0.5 全用户安装时，无参数静默安装会继承全用户模式并等待 UAC 提权。macOS / Linux 沿用 2026-12-17 00:08 CST 包，尚未做真机全流程验证。
- **词库筛查为离线辅助**：66 条词库筛查未命中不代表合规、不构成法律意见；桌面端不提供关闭开关。
- **接模型 / 自由生成模式本轮未测**；动态版式帧不是 AI 实时绘图；预览三场景不随改词重绘；短剧第二声线是本机 FFmpeg 降调近似，不是真实男声或双语音引擎；知识口播仅对短要点实测，数千字长文拆 6 镜未真机验证。
- **ComfyUI 仍为本地 mock 实测**：未连真实 GPU ComfyUI；桌面端 A/B 回灌使用已有素材或本地 PNG，不直接调用 ComfyUI。
- 所有耗时均为单机单次实测，受机器负载影响，不承诺固定秒数。安装包未签名，Windows 首次打开有 SmartScreen 提示。

<a id="developers"></a>
## 开发者快速上手与外部编程助手接入

```bash
git clone https://github.com/wqe1212/zaowu.git
cd zaowu
npm install
npm test
npm run dev
```

**一条命令生成外部编程助手 MCP 接入配置（`main` 源码可用，默认只打印片段，绝不擅改全局配置）：**

```bash
npm run setup -- --host claude        # 可选: claude | codex | cursor | antigravity | generic
npm run mcp:check -- --handshake-only # stdio 握手自检
```

**无头 CSV 批量矩阵示例（`--ffmpeg-dir` 指向本机 FFmpeg 目录）：**

```bash
node bin/zaowu-cli.cjs batch --csv matrix.csv --out ./out/batch --ffmpeg-dir /path/to/ffmpeg/bin --json
node bin/zaowu-cli.cjs batch --csv matrix.csv --out ./out/batch --ffmpeg-dir /path/to/ffmpeg/bin --resume --json
```

- 源码运行时：Node.js 20+（推荐 22 / 24）；可选本机 FFmpeg；桌面端基于 Electron + React + Vite（具体版本见 `package.json`）。
- 更多 MCP 工具清单、乐观锁单镜重做与 ComfyUI 命令见 [docs/mcp-setup.md](./docs/mcp-setup.md)。
- 参与：报 Bug / 提体验建议用仓库 Issue 模板；经验交流见 [讨论区 #1](https://github.com/wqe1212/zaowu/discussions/1)，兼容性实测见 [#3](https://github.com/wqe1212/zaowu/issues/3)，更新见 [CHANGELOG](./CHANGELOG.md)。

<a id="license"></a>
## 开源协议与致谢

- **License**：[Apache License 2.0](./LICENSE)。允许自由使用、修改、商业分发与二次开发；请保留版权与许可声明。
- **门面写法致谢**：感谢 OpenDesign TV 把多语 README、折叠式截图、三端直链与「模板画廊 + 开发者接入」的开源门面写法带到台前。本 README 的门面结构参考了这些公开实践；造物的动态版式帧、无头产线、MCP 协议实现、截图与成片素材均由本仓库独立实现，未使用其模板、代码或素材。
- **技术与社区致谢**：FFmpeg（音视频合成）、Electron、React、Vite、Node.js、Windows SAPI（本机语音），以及所有提交 Issue、反馈与参与实测的朋友。
- 商标与第三方项目归各自权利人所有；本项目的实测数字仅对应上文的隔离环境与版本，不构成对其他环境的性能承诺。
