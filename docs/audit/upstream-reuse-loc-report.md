# 造物（ZaoWu）上游 Apache-2.0 复用与新增 LOC 审计报告

- **审计时间**：2026-12-22T06:57:50.641Z
- **目标分支 / 提交**：`feat/category1-ui-drc-v3` (`1a8b9cf`)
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

- 扫描代码文件总数：**260**
- GPL-3.0 / `yt-dlp` 主进程链接命中数：**0**
- 网页 Cookie 抓取 / 伪装登录 / 反代残留命中数：**0**
- 禁用重型依赖（Puppeteer / Playwright / yt-dlp）命中数：**0**

## 三、新增 LOC 分层统计（轻内核受控审计）

| 代码分层 | 文件数 | 新增行 (+) | 删除行 (-) | 净增 LOC |
|---|---:|---:|---:|---:|
| 核心后端与共享契约 (electron/ + shared/ + bin/) | 38 | +7703 | -443 | +7260 |
| 设计工作室与导演画布前端 (src/) | 46 | +10948 | -1439 | +9509 |
| 声明式垂直导演 Skills (skills/) | 4 | +410 | -0 | +410 |
| Apache-2.0 许可与归属资产 (NOTICE + third_party/) | 4 | +653 | -0 | +653 |
| 真实链路测试与审计脚本 (test/ + scripts/ + docs/) | 35 | +5562 | -85 | +5477 |

### 核心后端与共享契约明细（`electron/` + `shared/` + `bin/`）

| 文件 | 新增 | 删除 | 净增 |
|---|---:|---:|---:|
| `bin/zaowu-mcp.cjs` | +97 | -4 | +93 |
| `electron/ipc/design.cjs` | +15 | -4 | +11 |
| `electron/ipc/handoff.cjs` | +83 | -0 | +83 |
| `electron/ipc/infinite.cjs` | +15 | -6 | +9 |
| `electron/main.cjs` | +164 | -33 | +131 |
| `electron/preload.cjs` | +17 | -0 | +17 |
| `electron/services/agent-orchestrator.cjs` | +20 | -3 | +17 |
| `electron/services/agent-tools.cjs` | +49 | -0 | +49 |
| `electron/services/cli-bridge.cjs` | +25 | -8 | +17 |
| `electron/services/cli-image-gen.cjs` | +649 | -0 | +649 |
| `electron/services/command-bus.cjs` | +15 | -2 | +13 |
| `electron/services/command-handlers.cjs` | +599 | -9 | +590 |
| `electron/services/config-store.cjs` | +20 | -2 | +18 |
| `electron/services/design-studio-service.cjs` | +1672 | -273 | +1399 |
| `electron/services/director-previs-service.cjs` | +438 | -0 | +438 |
| `electron/services/external-handoff-service.cjs` | +686 | -0 | +686 |
| `electron/services/ffmpeg-composer.cjs` | +82 | -21 | +61 |
| `electron/services/html-motion-renderer.cjs` | +10 | -1 | +9 |
| `electron/services/hyperframes-adapter.cjs` | +569 | -0 | +569 |
| `electron/services/infinite-runner.cjs` | +4 | -4 | +0 |
| `electron/services/media-gen.cjs` | +73 | -29 | +44 |
| `electron/services/model-hub.cjs` | +8 | -2 | +6 |
| `electron/services/project-execution-state.cjs` | +187 | -0 | +187 |
| `electron/services/restore-project-facts.cjs` | +68 | -14 | +54 |
| `electron/services/resume-context.cjs` | +12 | -0 | +12 |
| `electron/services/skill-registry.cjs` | +297 | -0 | +297 |
| `electron/services/storyboard-transaction.cjs` | +6 | -1 | +5 |
| `electron/services/zaowu-daemon.cjs` | +32 | -1 | +31 |
| `shared/agent-tool-labels.cjs` | +17 | -0 | +17 |
| `shared/command-registry.cjs` | +221 | -0 | +221 |
| `shared/design-token-contract.cjs` | +122 | -0 | +122 |
| `shared/external-handoff-contract.cjs` | +74 | -0 | +74 |
| `shared/i18n.cjs` | +8 | -0 | +8 |
| `shared/live-artifact-contract.cjs` | +184 | -0 | +184 |
| `shared/media-capabilities.cjs` | +167 | -26 | +141 |
| `shared/timeline-contract.cjs` | +104 | -0 | +104 |
| `shared/timeline-engine.cjs` | +524 | -0 | +524 |
| `shared/unified-tool-catalog.cjs` | +370 | -0 | +370 |

### 前端设计工作室与导演画布明细（`src/`）

| 文件 | 新增 | 删除 | 净增 |
|---|---:|---:|---:|
| `src/App.jsx` | +101 | -13 | +88 |
| `src/components/CommandPalette.jsx` | +143 | -15 | +128 |
| `src/components/DesignStudioPanel.jsx` | +1344 | -140 | +1204 |
| `src/components/DirectorGuidedCards.jsx` | +848 | -55 | +793 |
| `src/components/DirectorPanel.jsx` | +83 | -17 | +66 |
| `src/components/EmployeeFormView.jsx` | +26 | -28 | -2 |
| `src/components/ExpertCanvasPanel.jsx` | +224 | -260 | -36 |
| `src/components/HandoffBridgeModal.jsx` | +742 | -0 | +742 |
| `src/components/InfiniteCanvasView.jsx` | +705 | -30 | +675 |
| `src/components/InspectorDrawer.jsx` | +55 | -39 | +16 |
| `src/components/ReviewCard.jsx` | +13 | -12 | +1 |
| `src/components/SettingsModal.jsx` | +2 | -1 | +1 |
| `src/components/SopFormBuilderPanel.jsx` | +14 | -16 | -2 |
| `src/components/Stage3DViewport.jsx` | +86 | -65 | +21 |
| `src/components/VoiceCastPanel.jsx` | +19 | -14 | +5 |
| `src/components/design/BrandKitDrawer.jsx` | +740 | -0 | +740 |
| `src/components/design/DirectManipulationCanvas.jsx` | +13 | -22 | -9 |
| `src/components/design/TouchEditQueueBar.jsx` | +324 | -0 | +324 |
| `src/components/director/ExecutionFeed.jsx` | +227 | -23 | +204 |
| `src/components/infinite/AssetsAndBoardsDrawer.jsx` | +541 | -268 | +273 |
| `src/components/infinite/BoardSwitcher.jsx` | +0 | -1 | -1 |
| `src/components/infinite/CardNode.agent-tag.css` | +42 | -2 | +40 |
| `src/components/infinite/CardNode.jsx` | +82 | -37 | +45 |
| `src/components/infinite/PromptToolbar.jsx` | +166 | -131 | +35 |
| `src/components/settings/CreatorRulesPage.jsx` | +14 | -11 | +3 |
| `src/components/settings/ModelHubPage.jsx` | +125 | -39 | +86 |
| `src/components/settings/ProviderDetailPanel.jsx` | +20 | -17 | +3 |
| `src/components/settings/TeamCollabPage.jsx` | +22 | -11 | +11 |
| `src/components/timeline/EditorTimeline.jsx` | +1109 | -0 | +1109 |
| `src/components/timeline/editor-timeline.css` | +461 | -0 | +461 |
| `src/components/ui/ZwMenu.jsx` | +148 | -0 | +148 |
| `src/components/ui/ZwModelPicker.jsx` | +258 | -0 | +258 |
| `src/components/ui/ZwPopover.jsx` | +63 | -0 | +63 |
| `src/components/ui/ZwSelect.jsx` | +174 | -0 | +174 |
| `src/components/ui/index.js` | +4 | -0 | +4 |
| `src/components/ui/ui-primitives.css` | +456 | -0 | +456 |
| `src/hooks/useAppearance.js` | +4 | -1 | +3 |
| `src/main.jsx` | +1 | -0 | +1 |
| `src/state/playheadStore.js` | +186 | -0 | +186 |
| `src/styles/app.css` | +23 | -5 | +18 |
| `src/styles/design-studio.css` | +612 | -46 | +566 |
| `src/styles/director-composer.css` | +35 | -0 | +35 |
| `src/styles/longform.css` | +553 | -71 | +482 |
| `src/styles/stage3d.css` | +3 | -3 | +0 |
| `src/styles/tokens.css` | +62 | -0 | +62 |
| `src/styles/v3.css` | +75 | -46 | +29 |

### 声明式垂直导演 Skills 明细（`skills/`）

| 文件 | 新增 | 删除 | 净增 |
|---|---:|---:|---:|
| `skills/brand-campaign-studio/SKILL.md` | +87 | -0 | +87 |
| `skills/catalog.json` | +151 | -0 | +151 |
| `skills/product-launch-motion/SKILL.md` | +74 | -0 | +74 |
| `skills/vertical-short-drama-director/SKILL.md` | +98 | -0 | +98 |
