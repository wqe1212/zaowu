# 造物外部 Agent 接入（MCP stdio + 无头 CLI + 导演技能包 + 合规预检 + 桌面工作台）

> 把造物的确定性白盒视频产线（合规违禁词预检与阻断、CSV 批量矩阵、镜头指纹、带理由驳回单镜重做、SHA-256 乐观锁、ComfyUI 单镜 A/B 选优与回灌主片重合成、离线验收包）暴露给 Claude Code / Codex / Cursor / Antigravity 等外部 Agent；非技术运营也可以直接在造物桌面工作台使用台词即时标红、一键采用建议词、单镜本地图片 / A/B 版本回灌与撤销。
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
2. 合规违禁词只读预检（`zaowu_compliance_check`，支持 `strict | warn | off` 与自定义词表）
3. 明确作用域运行单条或 CSV 批量（`zaowu_run_job`，`row` 与 `csvPath` 二选一，`complianceMode` 默认 `warn`，`strict` 命中阻断级词条返回 `COMPLIANCE_BLOCKED` 且批量仅隔离违规行）
4. 查镜头状态与指纹（`zaowu_status_fingerprints`）
5. 带理由 + SHA-256 乐观锁单镜重做（`zaowu_redo_shot`，同样支持 `complianceMode`）
6. ComfyUI 单镜多版本 A/B 选优并回灌主片重合成（`zaowu_ab_generate` → `zaowu_ab_select` → `zaowu_ab_undo`）
7. 导出并校验离线交付包（`zaowu_export_pack`，ZIP 15 文件 / `checksums.txt` 14/14，含 `compliance-report.json`）
8. 常见错误码与诚实底线（不模糊全量、不跳过合规预检 / 理由 / 乐观锁、不编造数字、如实标注素材来源）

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

## 4. 工具清单（stdio，共 10 个）

| 工具 | 作用 | 明确作用域 / 安全约束 |
| :--- | :--- | :--- |
| `zaowu_list_scenes_sops` | 列出 6 场景与内置 SOP | 只读 |
| `zaowu_compliance_check` | 合规违禁词只读预检（广告法极限词 / 医疗功效夸大词 / 金融保本承诺词，可选自定义词表 JSON）：输出命中镜头、字段、原文片段、词条、类别、级别 `block`/`warn`、替换建议、规则版本与校验时间戳 | 只读，不写账本不出片；需给 `outDir`(+`rowId`)、`row` 对象或 `scene`+`inputs` 之一；`mode` 默认 `warn`，`strict` 命中 `block` 时报告 `status=blocked`、`allowed=false` |
| `zaowu_run_job` | 单条 (`row`) 或 CSV 批量 (`csvPath`) 出片 + 验收包 + 汇总账本；指纹与合规签名增量复用 | `csvPath` 与 `row` 必须二选一（空范围/模糊范围直接拒绝）；`complianceMode: "strict" \| "warn" \| "off"`（默认 `warn`）+ 可选 `complianceDict`；`strict` 命中 `block` 级词条返回 `COMPLIANCE_BLOCKED` 与修改建议、不写污染成片；批量 `strict` 仅把违规行隔离为 `compliance_blocked`，其余合规行继续出片 |
| `zaowu_status_fingerprints` | 行/镜头指纹、成片/验收包/帧/WAV SHA-256、审校记录、合规结论、素材回灌历史 | 只读 |
| `zaowu_redo_shot` | 带理由驳回并单镜局部重跑（只重算该镜配音/动态帧并重新导出） | 必填 `rowId`、`shotNo`、`reason`、`expectedSha256` 乐观锁；SHA 不匹配返回 `LOCK_CONFLICT` 不执行；支持 `complianceMode` / `complianceDict`，`strict` 命中 `block` 返回 `COMPLIANCE_BLOCKED` 且不改任何文件 |
| `zaowu_export_pack` | 导出并独立校验离线验收包（ZIP 15 文件 / `checksums.txt` 14 项，含 `compliance-report.json`） | 返回校验明细、审校摘要与 `complianceSummary`；`acceptance-report.html` 含「合规预检摘要」区 |
| `zaowu_comfyui_run` | 标准 ComfyUI API 按镜生成（`/prompt → /history → /view`） | 单镜失败隔离；`resume=true` 只补失败镜 |
| `zaowu_ab_generate` | 单镜 A/B 抽卡多版本素材（默认 v1/v2 两版，640×360 真实 PNG，落盘 `ab/` 并更新对比页） | 必填 `outDir`、`url`、`shotNo`（1–6）；只改 A/B 素材账本，不改主片 |
| `zaowu_ab_select` | 选择某镜 A/B 版本并把该版本素材回灌主片重合成 1080P 成片（只重渲染该镜动态帧，其余 5 镜动态帧与 6 镜 WAV 复用，审校留痕并重新导出） | 必填 `outDir`、`rowId`、`shotNo`、`version`、`reason`、`expectedSha256`；缺理由 `REASON_REQUIRED`、缺锁 `LOCK_REQUIRED`、锁不符 `LOCK_CONFLICT` 不改任何文件；可选 `complianceMode`（默认 `warn`），`strict` 命中 `block` 返回 `COMPLIANCE_BLOCKED` 不改 A/B 指针与主片 |
| `zaowu_ab_undo` | 撤销某镜最近一次 A/B 选择并把撤销后的选中版本回灌主片重合成（回退到上一选中版本，目标镜帧资产恢复） | 必填 `outDir`、`rowId`、`shotNo`、`reason`、`expectedSha256`；同上守卫与可选 `complianceMode` |

Resources：`zaowu://scenes`、`zaowu://sops`。

## 5. 合规违禁词预检与阻断

- **分层词库**：`ad-law` 广告法极限词（阻断级如 `国家级 / 全网最低 / 第一品牌 / 100%有效`，提示级如 `爆款 / 必买 / 热销`）、`medical` 医疗功效夸大词（阻断级如 `根治 / 治愈 / 药到病除 / 无副作用`，提示级如 `消炎 / 立竿见影`）、`finance` 金融保本承诺词（阻断级如 `保本 / 稳赚不赔 / 零风险`，提示级如 `高收益 / 保底`）。每条命中都带替换建议，替换后再次预检不再命中。词库按场景智能启用（知识 / 培训里的「第一，」「第一步」不误报）。
- **结构化报告 `compliance-report.json`**（schema `zaowu-compliance-report-v1`）：`ruleVersion`、`checkedAt`、`mode`、`sceneId`、`status`（`pass | warn | blocked | skipped`）、`allowed`、`blockCount`、`warnCount`、`totalHits`、`fieldsChecked`、`hits[]`（`shotNo` / `field` / `fieldLabel` / `snippet` / `word` / `category` / `categoryLabel` / `level` / `suggestion`）、`suggestions[]`（逐字段 `before` / `after` / `changes`）与 `summaryText`。
- **验收包打通**：`compliance-report.json` 写入离线交付包根目录并计入 `checksums.txt`（标准包 15 文件 / 14 项校验全部通过）；`acceptance-report.html` 新增「三、合规预检摘要」区——未命中时明确显示「合规预检通过：未命中违禁词」，命中 `warn` / `block` 时逐条列表（镜头、字段、原文片段、词条、类别、级别、替换建议）供法务 / 甲方签字复核。
- **自定义词表 JSON**（`--compliance-dict <file>` / MCP `dictPath` / `complianceDict`）：

```json
{
  "version": "legal-2026q4",
  "add": [{ "word": "秒杀全网", "category": "ad-law", "level": "warn", "suggestion": "限时活动", "scenes": ["ecommerce"] }],
  "remove": ["国家级", { "word": "绝对安全", "sceneId": "ecommerce" }],
  "disabledCategories": ["finance"],
  "scenes": {
    "ecommerce": { "disabledCategories": ["finance"], "disabledWords": ["爆款"] },
    "drama": { "disabledCategories": ["ad-law"], "extraRules": [{ "word": "逆天", "category": "custom", "level": "block", "suggestion": "出色" }] }
  }
}
```

  - `add`：追加词条（可带 `level`、`suggestion`、`scenes`、`excludeScenes`、`categoryLabel`）；与内置词同名词时覆盖内置规则。
  - `remove`：全局移除词条（字符串），或 `{ word, sceneId }` 只在指定场景移除。
  - `disabledCategories`：全局关闭某类别；`scenes.<id>.disabledCategories` / `disabledWords`：按场景关闭类别 / 词条；`scenes.<id>.extraRules`：按场景追加专属词条；`scenes.<id>.enabled: false`：该场景整体跳过合规检查（报告 `status=skipped`）。
  - 词表 `version` 会拼进报告的 `ruleVersion`（`zaowu-compliance-cn-2026.12-v1+<version>`），便于审计追溯。

## 6. 无头 CLI

```powershell
node bin/zaowu-cli.cjs scenes --json
node bin/zaowu-cli.cjs compliance-check --out D:/out/batch --row ecom-1 --compliance-mode strict --json
node bin/zaowu-cli.cjs compliance-check --row-json "<行 JSON>" --compliance-mode strict --report-out D:/out/compliance-report.json --json
node bin/zaowu-cli.cjs compose --out D:/out/demo --row-json "<行 JSON>" --compliance-mode strict --compliance-dict D:/in/legal-dict.json --ffmpeg-dir D:/ffmpeg/bin --json
node bin/zaowu-cli.cjs batch --csv matrix.csv --out D:/out/batch --compliance-mode strict --ffmpeg-dir D:/ffmpeg/bin --json
node bin/zaowu-cli.cjs batch --csv matrix.csv --out D:/out/batch --ffmpeg-dir D:/ffmpeg/bin --resume --json
node bin/zaowu-cli.cjs status --out D:/out/batch --json
node bin/zaowu-cli.cjs redo --out D:/out/batch --row ecom-1 --shot 3 --line "新台词" --reason "审校意见" --if-sha <成片SHA> --compliance-mode strict --json
node bin/zaowu-cli.cjs export --out D:/out/batch --row ecom-1 --ffmpeg-dir D:/ffmpeg/bin --json
node bin/zaowu-cli.cjs comfy-run --out D:/out/comfy --url http://127.0.0.1:8188 --shots 1,2,3 --scene training --json
node bin/zaowu-cli.cjs ab-generate --out D:/out/ab --url http://127.0.0.1:8188 --shot 2 --versions 2 --json
node bin/zaowu-cli.cjs ab-select --out D:/out/ab --shot 2 --version v2 --apply --row ab-1 --reason "选 v2" --if-sha <成片SHA> --ffmpeg-dir D:/ffmpeg/bin --json
node bin/zaowu-cli.cjs ab-apply --out D:/out/ab --row ab-1 --shot 2 --reason "回灌 v2" --if-sha <成片SHA> --ffmpeg-dir D:/ffmpeg/bin --json
node bin/zaowu-cli.cjs ab-undo --out D:/out/ab --shot 2 --apply --row ab-1 --reason "回退 v1" --if-sha <成片SHA> --ffmpeg-dir D:/ffmpeg/bin --json
```

- **合规参数**：`compose / batch / redo / ab-select --apply / ab-apply / ab-undo --apply` 均支持 `--compliance-mode strict|warn|off`（默认 `warn`）与 `--compliance-dict <自定义词表.json>`。`strict` 命中 `block` 级违禁词时在写任何文件 / 调 worker 之前以 exit 2 返回 `COMPLIANCE_BLOCKED`（含 `compliance` 报告与 `suggestions`），不产生成片也不改动已有账本；CSV 批量 `strict` 把违规行隔离为 `status="compliance_blocked"`（不调 worker），其余合规行照常出片，账本 `summary.complianceBlocked` 与 `complianceSummary` 记录隔离数量；合规行可继续用 `--resume` / 指纹复用。CSV 可选列 `complianceMode` 可为单行覆盖全局模式。
- **只读预检**：`compliance-check` 不写任何文件（除非显式 `--report-out <file>` 另存报告）；`--out <dir> [--row <rowId>]` 检查账本行，`--row-json '<json>'` 或 `--row @file.json` 直接检查行对象。
- `ab-select --apply` / `ab-apply` / `ab-undo --apply`：把选中的单镜素材回灌该镜动态帧并重新合成 1080P H.264+AAC 主片。必须给出 `--row`（明确作用域）、`--reason`（具体理由）、`--if-sha`（当前成片 SHA-256 乐观锁）；不匹配 exit 3 `LOCK_CONFLICT` 不修改任何文件（含 A/B 指针）；`strict` 合规阻断同样不修改任何文件。
- 回灌时素材以画框形式嵌入该镜动态帧右侧视觉区（`y=216..744`，顶边避开电商第 2 镜右上斜徽章并留出 18.34px 间距、徽章区域零像素遮挡，底边在字幕净空线 790 内），渲染器自动做前景非空校验（最多重试 3 次，连续空白报 `FRAME_FOREGROUND_EMPTY` 不落盘）与字幕净空校验；只重渲染该镜，其余 5 镜动态帧与 6 镜本机 WAV 复用（`othersWavsUnchanged=true`、`othersFramesUnchanged=true`、`ttsCallsDelta=0`）；审校账本追加带「驳回理由：…」的 `reject` 与 `approve`，并重新导出验收包。
- 仅动态场景（`ecommerce` / `knowledge` / `drama`）支持素材回灌；`training` / `article` / `stage3d` 返回 `NOT_DYNAMIC_SCENE`。
- 不带 `--apply` 的 `ab-select` / `ab-undo` 只改 A/B 指针（不触发重合成），与旧行为兼容。

CSV 列：`id,scene,brand,title,spec,sourceText,roleA,roleB,line1..line6,speaker1..speaker6,projectTitle,complianceMode`（除 `scene` 外均可选）。
坏行（未知 scene、字段超长、speaker 非 a/b、列数多于表头、非法 `complianceMode` 等）被隔离进 `batch-ledger.json`（`status: bad_row`），不影响其余行；`strict` 合规违规行被隔离为 `status: compliance_blocked`（`code: COMPLIANCE_BLOCKED`、附 `compliance` 报告与修改建议），同样不影响其余合规行；修复后 `--resume` 只补该行。
输出目录含：`batch-ledger.json`（含 `summary`、`complianceSummary`、`reviewLedger` 汇总审校账本）、`rows/<id>/row-result.json`、`sandbox-runs/offline-sandbox/<runId>/…`、`jobs/*.log`；A/B 回灌还会生成 `ab-ledger.json`、`ab/shot-0N-vN.png`、`ab-compare.html`；验收包 ZIP 内新增 `compliance-report.json`。

## 7. 造物桌面工作台（零命令行）

- **入口**：打开造物桌面端 → 首屏点「电商新品带货 / 知识干货口播 / 微短剧分镜预演」场景卡进入主画布（6 镜台词区）。6 场景画廊与一屏式引导保持不变。
- **台词即时标红 + 一键采用**：在 6 镜台词区（或品牌 / 品名 / 规格字段）输入广告法极限词、医疗功效夸大词或金融保本承诺词，输入框即时标红并展示命中词条、类别、级别、原文片段与建议替换词；点「一键采用建议词」即可把该字段替换为合规措辞。预检使用与 CLI / MCP 相同的 `shared/compliance-guard.cjs` 词库，实时生效。
- **合成前合规拦截**：表单顶部合规摘要卡默认勾选「严格合规（命中即拦截）」（`strict`）。命中阻断级词条时点「立即合成 1080P」会被直接拦截并提示命中与修改建议，不产生成片也不写账本；取消勾选切换为 `warn` 仅提示放行（提示条目仍写入验收包含合规报告）。改成合规词后摘要变绿「合规预检通过：未命中违禁词」，可正常合成。
- **单镜替换配图（本地 PNG/JPG 或已有 A/B 版本）**：成片就绪后，每张分镜卡出现「替换该镜配图」按钮。面板内可：
  - 点「选择本地 PNG/JPG」选本机图片；
  - 或从「已有 A/B 版本」列表点选（扫描 `ZAOWU_AB_DIR` 环境变量指向目录、默认输出目录与本 run 回灌历史中的 A/B 账本）；
  - 填写必填的「修改理由」后点「回灌并重新合成」：只重渲染该镜动态帧（素材画框 `y=216..744`，避开右上斜徽章且底边 ≤ 790），其余 5 镜动态帧与全部 6 镜配音 WAV 复用（0 次 TTS 调用），审校账本写入含「驳回理由：…」的 `reject` + `approve`，成片与验收包刷新。
  - 点「撤销恢复上一版」（同样需填理由）即可回退该镜素材版本并重新合成；分镜卡显示当前素材版本与实测耗时。
- **导出**：点「一键导出离线验收包」得到 ZIP（15 文件 / 14 项校验通过，含 `compliance-report.json`、`review-log.json`、`acceptance-report.html` 与 `checksums.txt`）。

## 8. 常见错误码

| 错误码 | 含义 | 处理 |
| :--- | :--- | :--- |
| `SCOPE_REQUIRED` / `SCOPE_AMBIGUOUS` | 缺少作用域 / 范围冲突 | 只保留一个明确范围（`row` 或 `csvPath`，回灌必填 `rowId`） |
| `REASON_REQUIRED` | 缺具体理由 | 补齐 `reason` 后再执行 |
| `LOCK_REQUIRED` / `LOCK_CONFLICT` | 缺乐观锁 / 乐观锁不符（exit 3） | 重新 `status` 取最新 `videoSha256` 后再操作；冲突时未修改任何文件 |
| `COMPLIANCE_BLOCKED` | `strict` 模式命中 `block` 级违禁词（或批量行被隔离为 `compliance_blocked`），未出片 | 查看 `compliance.hits` 与 `suggestions`，按建议改词或向用户确认后再重跑；不绕过预检 |
| `COMPLIANCE_DICT_INVALID` / `BAD_COMPLIANCE_MODE` | 自定义词表 JSON 非法 / 合规模式不是 strict/warn/off | 修正词表结构或改用 `strict` / `warn` / `off` |
| `FRAME_FOREGROUND_EMPTY` / `FRAME_SAFE_ZONE_VIOLATION` | 动态帧前景空白（重试 3 次仍空）或字幕净空校验失败 | 停止交付并保留现场日志，不静默跳过 |
| `ASSET_NOT_FOUND` / `ASSET_SHA_MISMATCH` / `ASSET_INVALID` | 素材缺失 / 与 A/B 账本 SHA 不符 / 非 PNG/JPG | 重新生成或重新选择素材，禁止手改账本绕过 |
| `NO_SELECTION` / `NOTHING_TO_UNDO` / `VERSION_NOT_FOUND` | 未选中版本 / 无可撤销选择 / 版本不存在 | 先 `ab-generate` 与 `ab-select` 建立选择历史；桌面端先完成一次单镜回灌 |
| `NOT_DYNAMIC_SCENE` | 当前场景是预览静态帧 | 改用电商/知识/短剧场景，或改用 `redo` 重做台词 |

> 需要真实 Electron/FFmpeg 时：`--ffmpeg-dir` 指向含 `ffmpeg.exe` 与 `ffprobe.exe` 的目录（本机私有官方静态 FFmpeg 即可）；`npm test` 用 fake worker 做快速逻辑回归，真机证据见共享回执。
