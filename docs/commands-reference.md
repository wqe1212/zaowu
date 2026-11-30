# 造物 ZaoWu 统一命令总线、数据结构与 Agent 工具参考（M2）

> 本文档作为 M2 阶段数据与命令层真源说明，与 `shared/command-registry.cjs`、`electron/services/command-bus.cjs`、`electron/services/project-store.cjs`、`electron/services/session-store.cjs`、`shared/sop-patch.cjs` 及 `electron/services/agent-orchestrator.cjs` 保持严格一致。

---

## 一、统一命令目录 (`shared/command-registry.cjs`)

| 命令 ID | 分类 | 说明 | 风险级别 | 执行端 |
| --- | --- | --- | --- | --- |
| `view.switch` | view | 在对话 / 专家画布 / 无限画布 / 表单 / 3D 运镜台间切换 | safe | renderer |
| `view.openSettings` | view | 打开设置弹窗并定位指定分页 | safe | renderer |
| `theme.toggle` | settings | 切换浅色纸墨 / 暗夜胶片模式并同步 Overlay | safe | both |
| `project.list` | project | 列出全部项目及「未分组项目」 | safe | main |
| `project.get` | project | 读取单个项目详细清单（规则、会话、画布、产物、运行） | safe | main |
| `project.create` | project | 新建创作项目与 `project.json` | workspace_write | main |
| `project.update` | project | 更新项目名称、简介、项目级指令 `rules` 或默认 SOP | workspace_write | main |
| `project.delete` | project | 删除项目并将下属资产转移到「未分组项目」 | workspace_write | main |
| `project.attachSession` | project | 将会话移动/归属到目标项目 | workspace_write | main |
| `project.attachBoard` | project | 将无限画布归属到目标项目 | workspace_write | main |
| `session.list` | session | 无截断返回全部历史会话列表 | safe | main |
| `session.create` | session | 创建会话并关联至目标/默认项目 | workspace_write | main |
| `session.loadPage` | session | 按 50 条/片机制上拉分页加载历史消息 | safe | main |
| `session.compressMemory` | session | 将超过最近 24 条窗口的早期历史浓缩为 `summaryMemo`（分片原样保留） | workspace_write | main |
| `session.delete` | session | 删除指定会话及分片目录 | workspace_write | main |
| `workflow.list` | workflow | 获取内置与自定义 SOP 工作流清单 | safe | main |
| `workflow.get` | workflow | 读取完整 SOP 节点与连线 | safe | main |
| `workflow.createBlank` | workflow | 创建干净空白 SOP | workspace_write | main |
| `workflow.patchNodes` | workflow | 增量局部增改删节点与连线（保留未改动与锁定节点） | workspace_write | both |
| `workflow.save` | workflow | 保存 SOP 到磁盘 `.sop.json` | workspace_write | main |
| `infinite.listBoards` | infinite | 列出无限画布并读取目标画布节点/连线 | safe | main |
| `infinite.addNode` | infinite | 向无限画布新增节点卡片 | workspace_write | main |
| `infinite.updateNode` | infinite | 局域更新无限画布节点属性与位置 | workspace_write | main |
| `infinite.deleteNode` | infinite | 移除无限画布节点及相连边 | workspace_write | main |
| `infinite.connectNodes` | infinite | 连接无限画布两个节点 | workspace_write | main |
| `infinite.generateNode` | infinite | 驱动无限画布节点真出图或 MP4 动态视频生成 | workspace_write | main |
| `infinite.readNodeResult` | infinite | 读取无限画布节点或全画布生成产物路径 | safe | main |
| `run.list` | run | 列出工作流运行记录快照 | safe | main |
| `run.getStatus` | run | 查询运行进度、完成步数与卡点状态 | safe | main |
| `run.getOutputs` | run | 完整读取运行中某节点或全量节点产出物 | safe | main |
| `run.cancel` | run | 中止运行中的工作流 | workspace_write | main |
| `run.resumeReview` | run | 人工审核通过或打回重做 | workspace_write | main |
| `settings.getState` | settings | 读取完整脱敏应用状态 | safe | main |
| `settings.updateUiPrefs` | settings | 更新主题、字号、Agent 与偏好配置 | workspace_write | main |

---

## 二、Agent 新增 10 个工具与风险分级 (`classifyToolRisk`)

| 工具名 (`toolName`) | 中文名称 | 映射命令 | 默认风险等级 | 放行/审批说明 |
| --- | --- | --- | --- | --- |
| `patch_workflow_nodes` | 专家画布增量修改 | `workflow.patchNodes` | `safe`（含 `force:true` 改锁定时为 `elevated`） | 保留未修改与锁定节点坐标/Prompt；强改锁定节点需确认 |
| `infinite_list_boards_and_nodes` | 无限画布盘点 | `infinite.listBoards` | `safe` | 纯只读，自动放行 |
| `infinite_add_node` | 无限画布建卡 | `infinite.addNode` | `safe` | 受管工程内添加节点，可随时删除恢复 |
| `infinite_update_node` | 无限画布改卡 | `infinite.updateNode` | `safe` | 局域更新节点内容/位置 |
| `infinite_delete_node` | 无限画布删卡 | `infinite.deleteNode` | `elevated` | 移除节点及连线，auto 模式下默认需用户确认防误删 |
| `infinite_connect_nodes` | 无限画布连线 | `infinite.connectNodes` | `safe` | 建立上游引用连线 |
| `infinite_generate_node` | 无限画布生成 | `infinite.generateNode` | `safe` / `elevated` | 配有外接付费生图模型执行 `mode='image'` 时标 `elevated`，仅本机渲染/FFmpeg 时标 `safe` |
| `infinite_read_node_result` | 无限画布读产物 | `infinite.readNodeResult` | `safe` | 纯只读读取输出路径 |
| `get_workflow_run_status` | 运行进度监控 | `run.getStatus` | `safe` | 纯只读状态监控 |
| `read_workflow_run_outputs` | 节点产出全量读取 | `run.getOutputs` | `safe` | 纯只读读取分镜、脚本、音视频输出 |

---

## 三、数据持久化目录与 Schema 规范

1. **项目目录 (`userData/projects/`)**：
   - 索引：`projects-index.json`
   - 项目清单：`<projectId>/project.json` 包含 `{ id, name, description, isDefaultUngrouped, rules, sopId, sopName, sopPath, sessionIds, boardIds, artifacts, runRecords, createdAt, updatedAt }`。
   - **兼容迁移 (`ensureMigrated`)**：首次启动自动创建 `proj_ungrouped`（「未分组项目」），把原 `sessions/` 与 `infinite-boards/` 中尚未归属的存量 ID 收纳其中，**原始目录文件原地保留不移动不修改**。

2. **分片会话 (`userData/sessions/`)**：
   - 元数据：`<sessionId>.json` 存放元信息、`totalMessages`、`shardSize: 50`、`shardCount`、`summaryMemo`、`summaryUpToCount`、`memoryCompressionRecommended`，**移除任何 `.slice(-80)` 与索引 `.slice(0, 60)` 截断**。
   - 分片消息：`<sessionId>.shards/shard-0001.json`、`shard-0002.json`… 每片严格最多 50 条。
   - 对话上下文组装：`buildModelHistoryContext` 默认取最近 **24** 条 + `summaryMemo`，超出 24 条且未压缩时返回 `memoryCompressionRecommended: true`。

3. **运行状态快照 (`userData/runs/`)**：
   - 每次工作流运行实时写盘 `<runId>.json`，完整保存节点状态、审核打回循环历史、各个节点产物路径与最终 `mp4Path`，同时同步至所属项目的 `runRecords` 与 `artifacts`。
