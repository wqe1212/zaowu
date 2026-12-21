# 造物（ZaoWu）上游 Apache-2.0 复用与新增 LOC 审计报告

- **审计时间**：2026-12-21T13:41:05.493Z
- **目标分支 / 提交**：`feat/design-studio-director-v2` (`d191c76`)
- **对比基线**：`refactor/continuous-creation-v1`
- **合规裁决**：**PASS（全部红线通过）**
- **新增运行时 npm 依赖**：**0**（保持 `electron-updater, jszip, ws` 极简依赖栈，零 Puppeteer/Playwright/yt-dlp）

## 一、开源许可与归属核验

| 许可文件 | 存在 | 字节数 | 状态 |
|---|---:|---:|---|
| `LICENSE` | 是 | 11348 | PASS |
| `NOTICE` | 是 | 2720 | PASS |
| `third_party/licenses/open-design-LICENSE.txt` | 是 | 11348 | PASS |
| `third_party/licenses/opentv-LICENSE.txt` | 是 | 11348 | PASS |
| `third_party/licenses/hyperframes-LICENSE.txt` | 是 | 11348 | PASS |

### 改编文件头部来源与变更标注核验

| 改编文件 | Apache-2.0 声明 | 上游源标注 | 状态 |
|---|---|---|---|
| `shared/live-artifact-contract.cjs` | 是 | 是 | PASS |
| `shared/design-token-contract.cjs` | 是 | 是 | PASS |
| `electron/services/hyperframes-adapter.cjs` | 是 | 是 | PASS |
| `shared/timeline-contract.cjs` | 是 | 是 | PASS |
| `shared/timeline-engine.cjs` | 是 | 是 | PASS |
| `src/state/playheadStore.js` | 是 | 是 | PASS |
| `src/components/timeline/EditorTimeline.jsx` | 是 | 是 | PASS |

## 二、GPL-3.0 与合规会员红线静态扫描

- 扫描代码文件总数：**253**
- GPL-3.0 / `yt-dlp` 主进程链接命中数：**0**
- 网页 Cookie 抓取 / 伪装登录 / 反代残留命中数：**0**
- 禁用重型依赖（Puppeteer / Playwright / yt-dlp）命中数：**0**

## 三、新增 LOC 分层统计（轻内核受控审计）

| 代码分层 | 文件数 | 新增行 (+) | 删除行 (-) | 净增 LOC |
|---|---:|---:|---:|---:|
| 核心后端与共享契约 (electron/ + shared/ + bin/) | 28 | +5665 | -133 | +5532 |
| 设计工作室与导演画布前端 (src/) | 17 | +6669 | -134 | +6535 |
| 声明式垂直导演 Skills (skills/) | 4 | +410 | -0 | +410 |
| Apache-2.0 许可与归属资产 (NOTICE + third_party/) | 4 | +653 | -0 | +653 |
| 真实链路测试与审计脚本 (test/ + scripts/ + docs/) | 17 | +1866 | -0 | +1866 |

### 核心后端与共享契约明细（`electron/` + `shared/` + `bin/`）

| 文件 | 新增 | 删除 | 净增 |
|---|---:|---:|---:|
| `bin/zaowu-mcp.cjs` | +97 | -4 | +93 |
| `electron/ipc/design.cjs` | +3 | -0 | +3 |
| `electron/ipc/handoff.cjs` | +71 | -0 | +71 |
| `electron/main.cjs` | +72 | -30 | +42 |
| `electron/preload.cjs` | +17 | -0 | +17 |
| `electron/services/agent-tools.cjs` | +49 | -0 | +49 |
| `electron/services/cli-bridge.cjs` | +2 | -0 | +2 |
| `electron/services/cli-image-gen.cjs` | +617 | -0 | +617 |
| `electron/services/command-handlers.cjs` | +541 | -8 | +533 |
| `electron/services/config-store.cjs` | +20 | -2 | +18 |
| `electron/services/design-studio-service.cjs` | +645 | -85 | +560 |
| `electron/services/director-previs-service.cjs` | +438 | -0 | +438 |
| `electron/services/external-handoff-service.cjs` | +568 | -0 | +568 |
| `electron/services/html-motion-renderer.cjs` | +9 | -0 | +9 |
| `electron/services/hyperframes-adapter.cjs` | +515 | -0 | +515 |
| `electron/services/media-gen.cjs` | +34 | -0 | +34 |
| `electron/services/model-hub.cjs` | +8 | -2 | +6 |
| `electron/services/skill-registry.cjs` | +297 | -0 | +297 |
| `electron/services/zaowu-daemon.cjs` | +32 | -1 | +31 |
| `shared/agent-tool-labels.cjs` | +17 | -0 | +17 |
| `shared/command-registry.cjs` | +221 | -0 | +221 |
| `shared/design-token-contract.cjs` | +122 | -0 | +122 |
| `shared/external-handoff-contract.cjs` | +74 | -0 | +74 |
| `shared/live-artifact-contract.cjs` | +161 | -0 | +161 |
| `shared/media-capabilities.cjs` | +37 | -1 | +36 |
| `shared/timeline-contract.cjs` | +104 | -0 | +104 |
| `shared/timeline-engine.cjs` | +524 | -0 | +524 |
| `shared/unified-tool-catalog.cjs` | +370 | -0 | +370 |

### 前端设计工作室与导演画布明细（`src/`）

| 文件 | 新增 | 删除 | 净增 |
|---|---:|---:|---:|
| `src/App.jsx` | +38 | -1 | +37 |
| `src/components/DesignStudioPanel.jsx` | +952 | -59 | +893 |
| `src/components/DirectorGuidedCards.jsx` | +686 | -0 | +686 |
| `src/components/DirectorPanel.jsx` | +47 | -3 | +44 |
| `src/components/HandoffBridgeModal.jsx` | +742 | -0 | +742 |
| `src/components/InfiniteCanvasView.jsx` | +552 | -11 | +541 |
| `src/components/design/BrandKitDrawer.jsx` | +716 | -0 | +716 |
| `src/components/design/TouchEditQueueBar.jsx` | +322 | -0 | +322 |
| `src/components/director/ExecutionFeed.jsx` | +173 | -23 | +150 |
| `src/components/infinite/AssetsAndBoardsDrawer.jsx` | +194 | -30 | +164 |
| `src/components/infinite/CardNode.jsx` | +35 | -2 | +33 |
| `src/components/settings/ModelHubPage.jsx` | +5 | -3 | +2 |
| `src/components/timeline/EditorTimeline.jsx` | +959 | -0 | +959 |
| `src/components/timeline/editor-timeline.css` | +435 | -0 | +435 |
| `src/state/playheadStore.js` | +62 | -0 | +62 |
| `src/styles/design-studio.css` | +530 | -2 | +528 |
| `src/styles/longform.css` | +221 | -0 | +221 |

### 声明式垂直导演 Skills 明细（`skills/`）

| 文件 | 新增 | 删除 | 净增 |
|---|---:|---:|---:|
| `skills/brand-campaign-studio/SKILL.md` | +87 | -0 | +87 |
| `skills/catalog.json` | +151 | -0 | +151 |
| `skills/product-launch-motion/SKILL.md` | +74 | -0 | +74 |
| `skills/vertical-short-drama-director/SKILL.md` | +98 | -0 | +98 |
