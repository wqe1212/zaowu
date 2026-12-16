# 造物外部 Agent 接入（MCP stdio + 无头 CLI）

> ZW-P1-PRO-HEADLESS-COMFY：把造物的确定性白盒视频产线（CSV 批量矩阵、镜头指纹、带理由驳回单镜重做、乐观锁、离线验收包）暴露给 Claude Code / Codex / Cursor / Antigravity 等外部 Agent。
> 本实现按公开 MCP JSON-RPC stdio 规范独立编写，未复制第三方项目代码。

## 1. 生成接入配置（复制即可）

```powershell
# 在仓库根目录：
npm run setup -- --host claude
npm run setup -- --host codex
npm run setup -- --host cursor
npm run setup -- --host generic
```

`claude` 输出 `.mcp.json` 片段（也可加 `--write` 只写入当前项目，绝不改用户全局配置）：

```json
{ "mcpServers": { "zaowu": { "command": "node", "args": ["<仓库绝对路径>/bin/zaowu-mcp.cjs"] } } }
```

静态示例见 `mcp/zaowu.mcp.example.json`（把 `<ZAOWU_REPO>` 替换为仓库绝对路径）。

## 2. 握手自检

```powershell
npm run mcp:check -- --handshake-only
# 真实工具调用全链路（需要 FFmpeg 目录；会真实合成一条 training 改词 1080P 并单镜重做）：
node scripts/mcp-verify.cjs --out D:/path/mcp-real --ffmpeg-dir D:/path/ffmpeg-bin
```

## 3. 工具清单（stdio）

| 工具 | 作用 | 明确作用域 / 安全约束 |
| :--- | :--- | :--- |
| `zaowu_list_scenes_sops` | 列出 6 场景与内置 SOP | 只读 |
| `zaowu_run_job` | 单条 (`row`) 或 CSV 批量 (`csvPath`) 出片 + 验收包 + 汇总账本；指纹增量复用 | `csvPath` 与 `row` 必须二选一（空范围/模糊范围直接拒绝） |
| `zaowu_status_fingerprints` | 行/镜头指纹、成片/验收包/帧/WAV SHA-256、审校记录 | 只读 |
| `zaowu_redo_shot` | 带理由驳回并单镜局部重跑（只重算该镜配音/动态帧并重新导出） | 必填 `rowId`、`shotNo`、`reason`、`expectedSha256` 乐观锁；SHA 不匹配返回 `LOCK_CONFLICT` 不执行 |
| `zaowu_export_pack` | 导出并独立校验离线验收包 | 返回 `checksums.txt` 校验明细与审校摘要 |
| `zaowu_comfyui_run` | 标准 ComfyUI API 按镜生成（`/prompt → /history → /view`） | 单镜失败隔离；`resume=true` 只补失败镜 |

Resources：`zaowu://scenes`、`zaowu://sops`。

## 4. 无头 CLI

```powershell
node bin/zaowu-cli.cjs batch --csv matrix.csv --out D:/out/batch --ffmpeg-dir D:/ffmpeg/bin --json
node bin/zaowu-cli.cjs batch --csv matrix.csv --out D:/out/batch --ffmpeg-dir D:/ffmpeg/bin --resume --json
node bin/zaowu-cli.cjs status --out D:/out/batch --json
node bin/zaowu-cli.cjs redo --out D:/out/batch --row ecom-1 --shot 3 --line "新台词" --reason "审校意见" --if-sha <成片SHA> --json
node bin/zaowu-cli.cjs comfy-run --out D:/out/comfy --url http://127.0.0.1:8188 --shots 1,2,3 --scene training --json
node bin/zaowu-cli.cjs ab-generate --out D:/out/ab --url http://127.0.0.1:8188 --shot 1 --versions 2 --json
node bin/zaowu-cli.cjs ab-select --out D:/out/ab --shot 1 --version v2 --json
node bin/zaowu-cli.cjs ab-undo --out D:/out/ab --shot 1 --json
```

CSV 列：`id,scene,brand,title,spec,sourceText,roleA,roleB,line1..line6,speaker1..speaker6,projectTitle`（除 `scene` 外均可选）。
坏行（未知 scene、字段超长、speaker 非 a/b、列数多于表头等）被隔离进 `batch-ledger.json`（`status: bad_row`），不影响其余行；修复后 `--resume` 只补该行。
输出目录含：`batch-ledger.json`（含 `summary`、`reviewLedger` 汇总审校账本）、`rows/<id>/row-result.json`、`sandbox-runs/offline-sandbox/<runId>/…`、`jobs/*.log`。

> 需要真实 Electron/FFmpeg 时：`--ffmpeg-dir` 指向含 `ffmpeg(.exe)` 与 `ffprobe(.exe)` 的目录（本机私有官方静态 FFmpeg 即可）；`npm test` 用 fake worker 做快速逻辑回归，真机证据见共享回执。
