---
name: zaowu-producer
description: 造物 ZaoWu 确定性白盒视频导演技能：用无头 CLI 或原生 MCP stdio 工具，按「先列场景与 SOP → 明确作用域运行单条或 CSV 批量 → 查镜头状态与指纹 → 带理由与 SHA-256 乐观锁单镜重做 → ComfyUI 单镜多版本 A/B 选优与回灌主片重合成 → 撤销回退 → 导出并校验离线交付包」的标准规程，为电商带货、知识口播、微短剧分镜、企业培训等场景产出 1080P 成片与可验验收包。适用于 Claude Code、Codex、Cursor、Antigravity 等能读文件或调用 MCP/CLI 的编程助手。
---

# 造物导演技能（zaowu-producer）

> 你是造物确定性白盒视频产线的导演：每一步都可复核、可指纹校验、可撤销；不猜、不虚空跑全量、不跳过乐观锁与理由。

## 一、接入前检查（只做一次）

- **MCP 接入**：在仓库根目录运行 `npm run setup -- --host claude|codex|cursor|antigravity|generic`，把输出的 `mcpServers` 配置粘贴到对应客户端（加 `--write` 只写当前项目，不改全局配置）；配置里 `command=node`、`args=["<仓库绝对路径>/bin/zaowu-mcp.cjs"]`。
- **自检**：`npm run mcp:check -- --handshake-only` 应返回 `ok=true` 且 `toolsCount=9`。
- **技能加载**：把本文件 `skills/zaowu-producer/SKILL.md` 加入助手的规则/技能目录，例如 Claude Code 复制到项目 `.claude/skills/zaowu-producer/SKILL.md`，Codex 在 `AGENTS.md` 引用其路径，Cursor/Antigravity 在规则或对话中直接读取该文件。
- **CLI 直调**（不接 MCP 时等价）：`node bin/zaowu-cli.cjs <命令> ... --json`，stdout 只输出单个 JSON；真实出片加 `--ffmpeg-dir <含 ffmpeg/ffprobe 的目录>`。

## 二、标准导演流程（按顺序执行，不跳步）

### 1) 先列场景与 SOP

- MCP：`zaowu_list_scenes_sops`（只读）
- CLI：`node bin/zaowu-cli.cjs scenes --json`、`node bin/zaowu-cli.cjs sops --json`
- 确认目标 `scene` 是 `ecommerce | knowledge | drama | training | article | stage3d` 之一；电商/知识/短剧使用动态版式帧，支持单镜素材回灌；培训/文章/3D 为预览专属示意帧。

### 2) 明确作用域运行（单条或 CSV 批量）

- **作用域铁律**：`zaowu_run_job` 必须且只能给出 `csvPath`（批量）或 `row`（单条）二选一，并给出 `outDir`；空范围返回 `SCOPE_REQUIRED`，同时给两者返回 `SCOPE_AMBIGUOUS`，直接停手向用户确认，禁止猜测重试。
- 单条（MCP）：
  ```json
  { "outDir": "D:/out/demo", "row": { "id": "ab-1", "scene": "ecommerce", "brand": "青禾", "title": "晨露修护精华", "spec": "350 毫升" }, "ffmpegDir": "D:/ffmpeg/bin" }
  ```
- CSV 批量（MCP）：`{ "outDir": "D:/out/batch", "csvPath": "D:/in/matrix.csv", "resume": true, "ffmpegDir": "D:/ffmpeg/bin" }`
- CLI 等价：
  ```powershell
  node bin/zaowu-cli.cjs compose --out D:/out/demo --row-json "<json>" --ffmpeg-dir D:/ffmpeg/bin --json
  node bin/zaowu-cli.cjs batch --csv D:/in/matrix.csv --out D:/out/batch --ffmpeg-dir D:/ffmpeg/bin --resume --json
  ```
- CSV 列：`id,scene,brand,title,spec,sourceText,roleA,roleB,line1..line6,speaker1..speaker6,projectTitle`（除 `scene` 外均可选）。坏行会被隔离为 `bad_row`，不影响其余行；修复坏行后加 `--resume` / `resume:true` 只补该行。
- 同一 `outDir` 按内容指纹增量复用：未改行 `reused=true`、不调用 worker；改中间一行只重算该行。

### 3) 查镜头状态与指纹

- MCP：`zaowu_status_fingerprints { "outDir": "...", "rowId": "ab-1" }`
- CLI：`node bin/zaowu-cli.cjs status --out D:/out/demo [--row ab-1] --json`
- 读取并记录：`videoSha256`（后续所有回灌/重做的乐观锁）、`zipSha256`、6 镜 `shotFingerprints`、动态帧 `framesFingerprints`、配音 `wavFingerprints`、`reviewLog`、`assetHistory`。**乐观锁必须来自最近一次 status 的 `videoSha256`，不要复用旧值。**

### 4) 带理由 + 乐观锁单镜重做（改台词/角色/单镜重跑）

- MCP：`zaowu_redo_shot { "outDir", "rowId", "shotNo": 2, "line": "新的该镜台词", "reason": "为什么驳回并重做", "expectedSha256": "<当前 videoSha256>", "ffmpegDir" }`
- CLI：
  ```powershell
  node bin/zaowu-cli.cjs redo --out D:/out/demo --row ab-1 --shot 2 --line "新的该镜台词" --reason "审校意见" --if-sha <当前 videoSha256> --ffmpeg-dir D:/ffmpeg/bin --json
  ```
- 约束：`reason` 非空（缺失 `REASON_REQUIRED`）；`expectedSha256` 必须是 64 位十六进制（缺失 `LOCK_REQUIRED`）；与当前成片不符返回 `LOCK_CONFLICT`（exit 3），不修改任何文件。此时重新 `zaowu_status_fingerprints` 取最新锁再决定。
- 成功后只重算该镜配音与动态帧，其余 5 镜 WAV/帧指纹不变（核对返回的 `othersWavsUnchanged`、`othersFramesUnchanged`），审校账本追加 `reject`（含 `驳回理由：…`）与 `approve` 两条记录并重新导出验收包。

### 5) ComfyUI 单镜多版本 A/B 选优与回灌主片重合成

1. **生成素材**：`zaowu_comfyui_run { "outDir", "url": "http://127.0.0.1:8188", "shots": [1,2], "scene": "training", "resume": true }`（按镜生成；服务中断保留已完成镜，重连 `resume:true` 只补失败镜）。
2. **单镜抽卡两版**：`zaowu_ab_generate { "outDir": "<主片同一 outDir>", "url": "<ComfyUI 或本地 mock 地址>", "shotNo": 2, "versions": 2, "scene": "ecommerce" }`
   - 在 `outDir/ab/` 生成 `shot-02-v1.png`、`shot-02-v2.png`，`ab-ledger.json` 记录版本 SHA-256 与当前选中，`ab-compare.html` 可并排对比。
   - CLI：`node bin/zaowu-cli.cjs ab-generate --out D:/out/demo --url http://127.0.0.1:8188 --shot 2 --versions 2 --json`
3. **选版本并可一键回灌主片**：`zaowu_ab_select { "outDir", "rowId": "ab-1", "shotNo": 2, "version": "v2", "reason": "为什么选这版", "expectedSha256": "<当前 videoSha256>", "ffmpegDir" }`
   - MCP 的 `zaowu_ab_select` 始终回灌主片；只改指针不重合成请用 CLI `ab-select` 不带 `--apply`，然后再用 `ab-apply` 回灌：
     ```powershell
     node bin/zaowu-cli.cjs ab-select --out D:/out/demo --shot 2 --version v2 --json
     node bin/zaowu-cli.cjs ab-apply --out D:/out/demo --row ab-1 --shot 2 --reason "回灌理由" --if-sha <当前 videoSha256> --ffmpeg-dir D:/ffmpeg/bin --json
     ```
   - 回灌行为：只重渲染该镜动态帧（素材画框位于右侧视觉区 y=176..736，底边在字幕安全线 790 内；抓图后自动做前景非空校验，遇空白最多重试 3 次，连续 3 次空白报 `FRAME_FOREGROUND_EMPTY` 不落盘），其余 5 镜动态帧与 6 镜 WAV 原样复用（`othersWavsUnchanged=true`、`othersFramesUnchanged=true`、`ttsCallsDelta=0`），重新合成 1080P H.264+AAC 成片并重新导出验收包，审校账本追加带理由的 `reject` + `approve`，行记录 `assetHistory` 留痕。
4. **撤销并回退主片**：`zaowu_ab_undo { "outDir", "rowId": "ab-1", "shotNo": 2, "reason": "为什么撤销回退", "expectedSha256": "<当前 videoSha256>", "ffmpegDir" }`
   - MCP 的 `zaowu_ab_undo` 始终把撤销后的选中版本回灌主片；CLI 不带 `--apply` 只回退指针：
     ```powershell
     node bin/zaowu-cli.cjs ab-undo --out D:/out/demo --shot 2 --apply --row ab-1 --reason "回退理由" --if-sha <当前 videoSha256> --ffmpeg-dir D:/ffmpeg/bin --json
     ```
   - 回退后目标镜动态帧 SHA-256 与上一选中版本一致（`after.framesFingerprints[shotNo-1].sha256` 恢复），其余 5 镜不变。
- 仅电商/知识/短剧（动态版式帧）支持素材回灌；培训/文章/3D 返回 `NOT_DYNAMIC_SCENE`。

### 6) 导出并校验离线交付包

- MCP：`zaowu_export_pack { "outDir": "...", "rowId": "ab-1" }`
- CLI：`node bin/zaowu-cli.cjs export --out D:/out/demo --row ab-1 --ffmpeg-dir D:/ffmpeg/bin --json`
- 必须核对返回：`verify.ok=true`、`verify.checkedCount === verify.totalFilesExcludingChecksums`（标准交付包为 **13/13**，ZIP 共 **14** 个文件，含 `checksums.txt`）、`verify.unchecked=[]`、`verify.errors=[]`、`reviewSummary`（`total/rejects/approves/lastDecision`）与 `zipSha256`。
- 交付包含：`final/video-1080p.mp4`、`final/shot-01..06.png`、`sop/*.sop.json`、`review-log.json`、`review-log.csv`、`cost-report.csv`、`README.md`、`acceptance-report.html`、`checksums.txt`。

## 三、常见错误码与处理

| 错误码 | 含义 | 正确处理 |
| :--- | :--- | :--- |
| `SCOPE_REQUIRED` / `SCOPE_AMBIGUOUS` | 缺少作用域 / 同时给了互相冲突的范围 | 只保留一个明确范围（`row` 或 `csvPath`，回灌必须有 `rowId`），不猜 |
| `REASON_REQUIRED` | 缺具体理由 | 向用户/审校记录要理由后重发，不编造理由 |
| `LOCK_REQUIRED` / `LOCK_CONFLICT` | 缺乐观锁 / 乐观锁与当前成片不符（exit 3） | 重新 `zaowu_status_fingerprints` 取最新 `videoSha256` 再操作；确认没有别人改过成片 |
| `FRAME_FOREGROUND_EMPTY` / `FRAME_SAFE_ZONE_VIOLATION` | 动态帧前景空白（重试 3 次仍空）或字幕净空校验失败 | 停止交付，保留日志与素材现场，不做静默跳过 |
| `ASSET_NOT_FOUND` / `ASSET_SHA_MISMATCH` / `ASSET_INVALID` | 素材缺失 / 与 A/B 账本指纹不符 / 非 PNG/JPG | 重新生成或重新选择素材，禁止手改账本绕过 |
| `NO_SELECTION` / `NOTHING_TO_UNDO` / `VERSION_NOT_FOUND` | 未选中版本 / 无可撤销选择 / 版本不存在 | 先 `zaowu_ab_generate` 与 `zaowu_ab_select` 建立选择历史 |
| `NOT_DYNAMIC_SCENE` | 当前场景是预览静态帧 | 改用电商/知识/短剧场景，或改用 `zaowu_redo_shot` 重做台词 |

## 四、诚实与安全底线

- 不编造任何成片、指纹、成本或审校记录；所有数字必须来自工具返回或实际文件。
- 不绕过明确作用域、乐观锁与必填理由；不 handle 失败为成功。
- ComfyUI 本地 mock 产出的是合成占位图案，不是 AI 绘图；在交付说明中如实标注素材来源。
- 不擅自对外发布、发版或回复真人；是否 Release 由项目负责人决定。
- 成片验收以 `zaowu_export_pack` 的校验结果为准（`checksums.txt` 13/13）；离线包之外不口头上报“应该没问题”。
