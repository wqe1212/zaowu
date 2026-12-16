# 造物外部 Agent 接入（MCP stdio + 无头 CLI + 导演技能包）

> 把造物的确定性白盒视频产线（CSV 批量矩阵、镜头指纹、带理由驳回单镜重做、SHA-256 乐观锁、ComfyUI 单镜 A/B 选优与回灌主片重合成、离线验收包）暴露给 Claude Code / Codex / Cursor / Antigravity 等外部 Agent。
> 本实现按公开 MCP JSON-RPC stdio 规范独立编写，未复制第三方项目代码。

## 1. 生成接入配置（复制即可）

```powershell
# 在仓库根目录：
npm run setup -- --host claude
npm run setup -- --host codex
npm run setup -- --host cursor
npm run setup -- --host antigravity
npm run setup -- --host generic
```

`claude` 输出 `.mcp.json` 片段（也可加 `--write` 只写入当前项目，绝不改用户全局配置）：

```json
{ "mcpServers": { "zaowu": { "command": "node", "args": ["<仓库绝对路径>/bin/zaowu-mcp.cjs"] } } }
```

静态示例见 `mcp/zaowu.mcp.example.json`（把 `<ZAOWU_REPO>` 替换为仓库绝对路径）。

`npm run setup` 的 JSON 输出同时带 `skill` 字段（`name: "zaowu-producer"`、`path` 指向仓库内 `skills/zaowu-producer/SKILL.md`、`howToLoad` 给出各宿主加载方式），按提示加载即可让助手按标准导演流程调用工具。

## 2. 加载导演技能包（Claude Code / Codex / Cursor / Antigravity）

技能文件：`skills/zaowu-producer/SKILL.md`（标准 `name` + `description` 前置元数据，任何能读文件的编程助手都可直接使用）。它固化了标准规程：

1. 先列场景与 SOP（`zaowu_list_scenes_sops`）
2. 明确作用域运行单条或 CSV 批量（`zaowu_run_job`，`row` 与 `csvPath` 二选一）
3. 查镜头状态与指纹（`zaowu_status_fingerprints`）
4. 带理由 + SHA-256 乐观锁单镜重做（`zaowu_redo_shot`）
5. ComfyUI 单镜多版本 A/B 选优并回灌主片重合成（`zaowu_ab_generate` → `zaowu_ab_select` → `zaowu_ab_undo`）
6. 导出并校验离线交付包（`zaowu_export_pack`，`checksums.txt` 13/13）
7. 常见错误码与诚实底线（不模糊全量、不跳过理由与乐观锁、不编造数字、如实标注素材来源）

各宿主加载方式：

| 宿主 | 加载方式 |
| :--- | :--- |
| Claude Code | 复制 `skills/zaowu-producer/SKILL.md` 到项目 `.claude/skills/zaowu-producer/SKILL.md`（或让 Claude Code 直接读取该文件路径） |
| Codex | 在项目 `AGENTS.md` 中引用 `skills/zaowu-producer/SKILL.md`（或对话中直接 `@` 该文件） |
| Cursor | 复制到 `.cursor/rules/` 或在对话中引用该文件路径 |
| Antigravity / 其它 | 把 `skills/zaowu-producer/SKILL.md` 作为 Agent 规则/系统提示附加 |

`npm run setup -- --host <宿主>` 的输出已包含 `skill.path` 与 `skill.howToLoad.<宿主>` 的可复制提示。

## 3. 握手与全链路自检

```powershell
npm run mcp:check -- --handshake-only
# 真实工具调用全链路（需要 FFmpeg 目录；会真实合成一条 training 改词 1080P 并单镜重做）：
node scripts/mcp-verify.cjs --out D:/path/mcp-real --ffmpeg-dir D:/path/ffmpeg-bin
# 单镜 A/B 选优回灌主片 + 撤销回退 + 导出校验（真实 MCP stdio + 本地 mock ComfyUI）：
node scripts/mcp-ab-verify.cjs --out D:/path/mcp-ab --ffmpeg-dir D:/path/ffmpeg-bin --scene ecommerce --shot 2
```

## 4. 工具清单（stdio，共 9 个）

| 工具 | 作用 | 明确作用域 / 安全约束 |
| :--- | :--- | :--- |
| `zaowu_list_scenes_sops` | 列出 6 场景与内置 SOP | 只读 |
| `zaowu_run_job` | 单条 (`row`) 或 CSV 批量 (`csvPath`) 出片 + 验收包 + 汇总账本；指纹增量复用 | `csvPath` 与 `row` 必须二选一（空范围/模糊范围直接拒绝） |
| `zaowu_status_fingerprints` | 行/镜头指纹、成片/验收包/帧/WAV SHA-256、审校记录、素材回灌历史 | 只读 |
| `zaowu_redo_shot` | 带理由驳回并单镜局部重跑（只重算该镜配音/动态帧并重新导出） | 必填 `rowId`、`shotNo`、`reason`、`expectedSha256` 乐观锁；SHA 不匹配返回 `LOCK_CONFLICT` 不执行 |
| `zaowu_export_pack` | 导出并独立校验离线验收包（ZIP 14 文件 / checksums 13 项） | 返回 `checksums.txt` 校验明细与审校摘要 |
| `zaowu_comfyui_run` | 标准 ComfyUI API 按镜生成（`/prompt → /history → /view`） | 单镜失败隔离；`resume=true` 只补失败镜 |
| `zaowu_ab_generate` | 单镜 A/B 抽卡多版本素材（默认 v1/v2 两版，640×360 真实 PNG，落盘 `ab/` 并更新对比页） | 必填 `outDir`、`url`、`shotNo`（1–6）；只改 A/B 素材账本，不改主片 |
| `zaowu_ab_select` | 选择某镜 A/B 版本并把该版本素材回灌主片重合成 1080P 成片（只重渲染该镜动态帧，其余 5 镜动态帧与 6 镜 WAV 复用，审校留痕并重新导出） | 必填 `outDir`、`rowId`、`shotNo`、`version`、`reason`、`expectedSha256`；缺理由 `REASON_REQUIRED`、缺锁 `LOCK_REQUIRED`、锁不符 `LOCK_CONFLICT` 不改任何文件 |
| `zaowu_ab_undo` | 撤销某镜最近一次 A/B 选择并把撤销后的选中版本回灌主片重合成（回退到上一选中版本，目标镜帧资产恢复） | 必填 `outDir`、`rowId`、`shotNo`、`reason`、`expectedSha256`；同上守卫 |

Resources：`zaowu://scenes`、`zaowu://sops`。

## 5. 无头 CLI

```powershell
node bin/zaowu-cli.cjs scenes --json
node bin/zaowu-cli.cjs batch --csv matrix.csv --out D:/out/batch --ffmpeg-dir D:/ffmpeg/bin --json
node bin/zaowu-cli.cjs batch --csv matrix.csv --out D:/out/batch --ffmpeg-dir D:/ffmpeg/bin --resume --json
node bin/zaowu-cli.cjs status --out D:/out/batch --json
node bin/zaowu-cli.cjs redo --out D:/out/batch --row ecom-1 --shot 3 --line "新台词" --reason "审校意见" --if-sha <成片SHA> --json
node bin/zaowu-cli.cjs export --out D:/out/batch --row ecom-1 --ffmpeg-dir D:/ffmpeg/bin --json
node bin/zaowu-cli.cjs comfy-run --out D:/out/comfy --url http://127.0.0.1:8188 --shots 1,2,3 --scene training --json
node bin/zaowu-cli.cjs ab-generate --out D:/out/ab --url http://127.0.0.1:8188 --shot 2 --versions 2 --json
node bin/zaowu-cli.cjs ab-select --out D:/out/ab --shot 2 --version v2 --json
node bin/zaowu-cli.cjs ab-apply --out D:/out/ab --row ab-1 --shot 2 --reason "回灌 v2" --if-sha <成片SHA> --ffmpeg-dir D:/ffmpeg/bin --json
node bin/zaowu-cli.cjs ab-undo --out D:/out/ab --shot 2 --apply --row ab-1 --reason "回退 v1" --if-sha <成片SHA> --ffmpeg-dir D:/ffmpeg/bin --json
```

- `ab-select --apply` / `ab-apply` / `ab-undo --apply`：把选中的单镜素材回灌该镜动态帧并重新合成 1080P H.264+AAC 主片。必须给出 `--row`（明确作用域）、`--reason`（具体理由）、`--if-sha`（当前成片 SHA-256 乐观锁）；不匹配 exit 3 `LOCK_CONFLICT` 不修改任何文件。
- 回灌时素材以画框形式嵌入该镜动态帧右侧视觉区（`y=176..736`，底边在字幕净空线 790 内），渲染器自动做前景非空校验（最多重试 3 次，连续空白报 `FRAME_FOREGROUND_EMPTY` 不落盘）与字幕净空校验；只重渲染该镜，其余 5 镜动态帧与 6 镜本机 WAV 复用（`othersWavsUnchanged=true`、`othersFramesUnchanged=true`、`ttsCallsDelta=0`）；审校账本追加带「驳回理由：…」的 `reject` 与 `approve`，并重新导出验收包。
- 仅动态场景（`ecommerce` / `knowledge` / `drama`）支持素材回灌；`training` / `article` / `stage3d` 返回 `NOT_DYNAMIC_SCENE`。
- 不带 `--apply` 的 `ab-select` / `ab-undo` 只改 A/B 指针（不触发重合成），与旧行为兼容。

CSV 列：`id,scene,brand,title,spec,sourceText,roleA,roleB,line1..line6,speaker1..speaker6,projectTitle`（除 `scene` 外均可选）。
坏行（未知 scene、字段超长、speaker 非 a/b、列数多于表头等）被隔离进 `batch-ledger.json`（`status: bad_row`），不影响其余行；修复后 `--resume` 只补该行。
输出目录含：`batch-ledger.json`（含 `summary`、`reviewLedger` 汇总审校账本）、`rows/<id>/row-result.json`、`sandbox-runs/offline-sandbox/<runId>/…`、`jobs/*.log`；A/B 回灌还会生成 `ab-ledger.json`、`ab/shot-0N-vN.png`、`ab-compare.html`。

## 6. 常见错误码

| 错误码 | 含义 | 处理 |
| :--- | :--- | :--- |
| `SCOPE_REQUIRED` / `SCOPE_AMBIGUOUS` | 缺少作用域 / 范围冲突 | 只保留一个明确范围（`row` 或 `csvPath`，回灌必填 `rowId`） |
| `REASON_REQUIRED` | 缺具体理由 | 补齐 `reason` 后再执行 |
| `LOCK_REQUIRED` / `LOCK_CONFLICT` | 缺乐观锁 / 乐观锁不符（exit 3） | 重新 `status` 取最新 `videoSha256` 后再操作；冲突时未修改任何文件 |
| `FRAME_FOREGROUND_EMPTY` / `FRAME_SAFE_ZONE_VIOLATION` | 动态帧前景空白（重试 3 次仍空）或字幕净空校验失败 | 停止交付并保留现场日志，不静默跳过 |
| `ASSET_NOT_FOUND` / `ASSET_SHA_MISMATCH` / `ASSET_INVALID` | 素材缺失 / 与 A/B 账本 SHA 不符 / 非 PNG/JPG | 重新生成或重新选择素材，禁止手改账本绕过 |
| `NO_SELECTION` / `NOTHING_TO_UNDO` / `VERSION_NOT_FOUND` | 未选中版本 / 无可撤销选择 / 版本不存在 | 先 `ab-generate` 与 `ab-select` 建立选择历史 |
| `NOT_DYNAMIC_SCENE` | 当前场景是预览静态帧 | 改用电商/知识/短剧场景，或改用 `redo` 重做台词 |

> 需要真实 Electron/FFmpeg 时：`--ffmpeg-dir` 指向含 `ffmpeg(.exe)` 与 `ffprobe(.exe)` 的目录（本机私有官方静态 FFmpeg 即可）；`npm test` 用 fake worker 做快速逻辑回归，真机证据见共享回执。
