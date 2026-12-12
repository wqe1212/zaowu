# 双闭环演示底座（v0.0.8 开发分支）

面向「新品发布出片 + 本地投流分析 + 人工审批 + 二次投放回写」的通用能力说明。全部能力均为造物通用底座，不包含任何行业专属模板或写死案例。

## 1. 专家工作流与无限画布双向联动

- 在专家画布工具栏点击「同步画布」，整条 `.sop.json` 工作流会生成一块联动画布：
  - 每个节点生成一张卡片，带依赖连线、状态徽标与参数摘要；
  - `motion` 节点生成 HTML/SVG 动效预览卡；
  - 存在 `stageSpec` 时额外生成 3D 白模舞台卡，并连线到对应镜头；
  - 审核打回边以虚线「打回」标注。
- 在画布上改提示词、时长、比例、模型、锁定状态或拖动卡片位置，会按 `sopNodeId` 防抖回写 `.sop.json`，并静默刷新专家画布内存中的工作流。
- 卡片工具栏的「运行此环节」会直接触发专家画布单节点执行。

代码入口：

- 主进程 IPC：`electron/ipc/dual-loop.cjs`
- 纯函数映射：`shared/sop-canvas-sync.cjs`
- 画布侧：`src/components/InfiniteCanvasView.jsx`
- 专家画布按钮：`src/components/ExpertCanvasPanel.jsx`

## 2. 零视频生成模型出片

工作流节点类型新增 `kind: "motion"`：

- 输入 `scenes[]`，每项支持：
  - `html`：大模型实时写出的 HTML/SVG/CSS 动画；
  - `stageSpec`：通用 3D 白模舞台参数；
  - 两者都没有时，用通用分镜 HTML 兜底。
- 渲染链路：离屏 Electron 逐帧调用 `window.__zaowuSetProgress(p)` / `window.__zaowuSeek(sec)` / `window.__setFrameTime(sec)`，默认 24fps，抓帧后交 FFmpeg 编码 1080P MP4。
- 外部网络资源会在渲染前被净化，并注入 CSP 禁止联网，保证可复现。
- 3D 白模舞台是参数化几何体（box / sphere / cylinder / capsule / torus / ring / disc / cone）+ 相机关键帧 + 声波环，由数据驱动，不写死任何产品。

代码入口：

- `electron/services/html-renderer.cjs`
- `electron/services/html-motion-renderer.cjs`
- `electron/services/stage3d-renderer.cjs`
- `electron/services/node-executors.cjs`（`kind === 'motion'`）
- 真机验真：`npm run verify:motion`

## 3. 本地模拟投流分析台

零依赖本地 HTTP 服务，默认只监听 `127.0.0.1:19850`：

```powershell
node scripts/mock-ad-platform.cjs --seed "C:\path\04_ad_platform_seed.json"
```

接口：

- `GET /`：可视化看板（首轮 KPI、分秒留存、分人群、二投前后预算、审计时间线）。
- `GET /api/campaigns/:id/stats`：结构化投放数据。
- `POST /api/campaigns/:id/optimize`：接收人工审批后的二投策略并实时刷新看板。

工作流 `data` 节点新增：

- `dataAction: "http_get"` / `"http_post"`
- `httpUrl`、`campaignId`、`httpEndpoint` 支持模板变量
- 只允许回环地址 + 端口白名单（默认 19850，可用 `ZAOWU_LOCAL_HTTP_PORTS` 扩展），重定向拒绝，响应上限 1MB。

代码入口：`electron/services/local-http-client.cjs`

## 4. 双闭环工作流模板

`workflows/product-launch-ad-loop.sop.json`：

1. 三源资料融合
2. 策略定调与分镜
3. 人工审校（打回只重跑受影响节点）
4. HTML/SVG 动效与 3D 白模镜头
5. 免费 TTS 逐镜配音
6. FFmpeg 合成 1080P 成品
7. 本机投流台拉数
8. 流失归因与二投建议
9. 二次投放人工审批
10. 审批通过后回写投流台

对话架构师在命中「出片 + 投流 + 人工审批 + 回写」时会自动装载该模板；配置真实大模型时也可由模型按同一结构自由编排。

## 5. 免费 TTS 运行期注入

不把密钥写进仓库或配置文件。启动造物前在同一个终端注入：

```powershell
$env:FISH_AUDIO_API_KEY = (Get-Content -Raw "C:\path\to\FISH_AUDIO_API_KEY").Trim()
$env:FISH_AUDIO_VOICE_ID = "<voice-id>"
$env:FISH_AUDIO_MODEL = "s3-pro-free"
npm start
```

运行时会把环境变量合并进 TTS 槽位，不写盘、不打印密钥。

## 6. 验真命令

```powershell
npm test
npm run build
npm run verify:llm
npm run verify:motion
npm run verify:compose
```

`verify:llm` 会从造物加密配置中解密当前 LLM 槽位并真实请求一次；`verify:motion` 会真实离屏渲染 HTML/SVG 动效与 3D 白模舞台并编码 MP4；`verify:compose` 会再叠加 Fish Audio 真实 TTS，合成为带字幕的 1080P 成片。
