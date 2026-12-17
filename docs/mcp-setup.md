# 造物外部 Agent 接入（MCP stdio + 无头 CLI + 导演技能包 + 合规词库筛查 + 桌面工作台）

> 把造物的确定性白盒视频产线（合规违禁词词库筛查与阻断、CSV 批量矩阵、镜头指纹、带理由驳回单镜重做、SHA-256 乐观锁、ComfyUI 单镜 A/B 选优与回灌主片重合成、离线验收包）暴露给 Claude Code / Codex / Cursor / Antigravity 等外部 Agent；非技术运营也可以直接在造物桌面工作台使用台词即时标红、手改指引、安全项快捷去修辞、单镜本地图片 / A/B 版本回灌与撤销。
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
2. 合规违禁词只读筛查（`zaowu_compliance_check`，支持 `strict | warn | off` 与自定义词表；仅为词库筛查，未命中不代表合规）
3. 明确作用域运行单条或 CSV 批量（`zaowu_run_job`，`row` 与 `csvPath` 二选一，`complianceMode` 默认 `warn`，`strict` 命中阻断级词条返回 `COMPLIANCE_BLOCKED` 且批量仅隔离违规行）
4. 查镜头状态与指纹（`zaowu_status_fingerprints`）
5. 带理由 + SHA-256 乐观锁单镜重做（`zaowu_redo_shot`，同样支持 `complianceMode`）
6. ComfyUI 单镜多版本 A/B 选优并回灌主片重合成（`zaowu_ab_generate` → `zaowu_ab_select` → `zaowu_ab_undo`）
7. 导出并校验离线交付包（`zaowu_export_pack`，ZIP 15 文件 / `checksums.txt` 14/14，含 `compliance-report.json` 与免责声明）
8. 常见错误码与诚实底线（不模糊全量、不跳过合规筛查 / 理由 / 乐观锁、不编造数字、不把需依据词条改成另一种背书、如实标注素材来源）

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
# 合规词库筛查全链路（strict 阻断 → warn 放行 → 改词重做 → 导出含合规筛查报告）：
node scripts/mcp-compliance-verify.cjs --out D:/path/mcp-compliance --ffmpeg-dir D:/path/ffmpeg-bin
```

## 4. 工具清单（stdio，共 10 个）

| 工具 | 作用 | 明确作用域 / 安全约束 |
| :--- | :--- | :--- |
| `zaowu_list_scenes_sops` | 列出 6 场景与内置 SOP | 只读 |
| `zaowu_compliance_check` | 合规违禁词只读筛查（广告法极限词 / 医疗功效夸大词 / 金融保本承诺词，可选自定义词表 JSON）：输出命中镜头、字段、原文片段、词条、类别、级别 `block`/`warn`、处置 `action`（`auto`/`manual`）、手改指引 `handFixHint`、安全项替换建议（仅 4 条语气词）、规则版本、校验时间戳与免责声明。**仅为离线词库筛查，未命中不代表合规、不构成法律意见；需按证据手改的词条绝不提供自动替换词**。 | 只读，不写账本不出片；需给 `outDir`(+`rowId`)、`row` 对象或 `scene`+`inputs` 之一；`mode` 默认 `warn`，`strict` 命中 `block` 时报告 `status=blocked`、`allowed=false` |
| `zaowu_run_job` | 单条 (`row`) 或 CSV 批量 (`csvPath`) 出片 + 验收包 + 汇总账本；指纹与合规签名增量复用 | `csvPath` 与 `row` 必须二选一（空范围/模糊范围直接拒绝）；`complianceMode: "strict" \| "warn" \| "off"`（默认 `warn`）+ 可选 `complianceDict`；`strict` 命中 `block` 级词条返回 `COMPLIANCE_BLOCKED` 与修改建议、不写污染成片；批量 `strict` 仅把违规行隔离为 `compliance_blocked`，其余合规行继续出片 |
| `zaowu_status_fingerprints` | 行/镜头指纹、成片/验收包/帧/WAV SHA-256、审校记录、合规结论、素材回灌历史 | 只读 |
| `zaowu_redo_shot` | 带理由驳回并单镜局部重跑（只重算该镜配音/动态帧并重新导出） | 必填 `rowId`、`shotNo`、`reason`、`expectedSha256` 乐观锁；SHA 不匹配返回 `LOCK_CONFLICT` 不执行；支持 `complianceMode` / `complianceDict`，`strict` 命中 `block` 返回 `COMPLIANCE_BLOCKED` 且不改任何文件 |
| `zaowu_export_pack` | 导出并独立校验离线验收包（ZIP 15 文件 / `checksums.txt` 14 项，含 `compliance-report.json`） | 返回校验明细、审校摘要与 `complianceSummary`（含 `autoFixableCount` / `manualFixRequiredCount` / `disclaimer`）；`acceptance-report.html` 含「合规预检摘要」区与免责声明 |
| `zaowu_comfyui_run` | 标准 ComfyUI API 按镜生成（`/prompt → /history → /view`） | 单镜失败隔离；`resume=true` 只补失败镜 |
| `zaowu_ab_generate` | 单镜 A/B 抽卡多版本素材（默认 v1/v2 两版，640×360 真实 PNG，落盘 `ab/` 并更新对比页） | 必填 `outDir`、`url`、`shotNo`（1–6）；只改 A/B 素材账本，不改主片 |
| `zaowu_ab_select` | 选择某镜 A/B 版本并把该版本素材回灌主片重合成 1080P 成片（只重渲染该镜动态帧，其余 5 镜动态帧与 6 镜 WAV 复用，审校留痕并重新导出） | 必填 `outDir`、`rowId`、`shotNo`、`version`、`reason`、`expectedSha256`；缺理由 `REASON_REQUIRED`、缺锁 `LOCK_REQUIRED`、锁不符 `LOCK_CONFLICT` 不改任何文件；可选 `complianceMode`（默认 `warn`），`strict` 命中 `block` 返回 `COMPLIANCE_BLOCKED` 不改 A/B 指针与主片 |
| `zaowu_ab_undo` | 撤销某镜最近一次 A/B 选择并把撤销后的选中版本回灌主片重合成（回退到上一选中版本，目标镜帧资产恢复） | 必填 `outDir`、`rowId`、`shotNo`、`reason`、`expectedSha256`；同上守卫与可选 `complianceMode` |

Resources：`zaowu://scenes`、`zaowu://sops`。

## 5. 合规违禁词词库筛查与阻断（仅为词库筛查，未命中不代表合规）

- **定位声明**：本功能仅是离线词库筛查与 strict 阻断，**不构成法律意见，也不替代平台审核、法务审查或事实核验；未命中不代表合规**。报告、验收报告与桌面界面均固定展示该声明（字段 `disclaimer`）；对外发布前，命中项与最终文案必须由用户 / 法务按事实证据复核。
- **分层词库（66 条，逐条复核后分两类处置）**：
  - `ad-law` 广告法极限词（阻断 27 / 提示 6）：阻断级如 `国家级 / 全网最低 / 第一品牌 / 100%有效`，提示级如 `爆款 / 必买 / 热销`；
  - `medical` 医疗功效夸大词（阻断 11 / 提示 7）：阻断级如 `根治 / 治愈 / 药到病除 / 无副作用`，提示级如 `消炎 / 立竿见影`；
  - `finance` 金融保本承诺词（阻断 12 / 提示 3）：阻断级如 `保本 / 稳赚不赔 / 零风险`，提示级如 `高收益 / 保底`；
  - 词库按场景智能启用（知识 / 培训里的「第一，」「第一步」不误报）。
  - **安全项（`action: "auto"`，仅 4 条）**：`爆款 → 常规款`、`必买 → 可选`、`抢购 → 选购`、`闭眼入 → 按需选择`。替换后不新增任何资质、排名、数据、功效或收益宣称，是唯一允许快捷替换的范围。
  - **需按证据手改（`action: "manual"`，其余 62 条）**：涉及认证/等级/排名/价格比较/安全/功效/时效/收益承诺等，一律**不提供自动替换词、不参与一键批改或写入**；只返回 `handFixHint` 人工手改指引（如「请删除，或按可核验的事实依据手改…不得改成其他排名、认证、价格比较或效果承诺」）。
  - **严禁换一种背书**：`100%有效` 不得改成“用户反馈良好”、`国家级` 不得改成“国标级品质”、`销量第一` 不得改成“销量靠前”；报告与界面不会生成或显示这类替换词（已固化反例与混合命中回归测试）。
- **结构化报告 `compliance-report.json`**（schema `zaowu-compliance-report-v1`）：`ruleVersion`（当前 `zaowu-compliance-cn-2026.12-v2`）、`checkedAt`、`mode`、`sceneId`、`status`（`pass | warn | blocked | skipped`）、`allowed`、`blockCount`、`warnCount`、`totalHits`、`autoFixableCount`、`manualFixRequiredCount`、`fieldsChecked`、`disclaimer`、`screeningOnly: true`、`legalAdvice: false`、`hits[]`（`shotNo` / `field` / `fieldLabel` / `snippet` / `word` / `category` / `categoryLabel` / `level` / `action` / `autoFix` / `suggestion`（仅安全项）/ `handFixHint`（仅需按证据手改项））与 `suggestions[]`（逐命中字段 `before` / `after`：只应用安全项替换后的文本、需按证据手改项保持原文 / `changed` / `autoChanges[]` / `manualChanges[]` / `needsManualFix` / `autoFixableCount` / `manualFixRequiredCount`）与 `summaryText`。
- **验收包打通**：`compliance-report.json` 写入离线交付包根目录并计入 `checksums.txt`（标准包 15 文件 / 14 项校验全部通过）；`acceptance-report.html` 的「三、合规预检摘要」区：未命中时显示「词库筛查通过：未命中词库词条（仅为词库筛查，未命中不代表合规）」；命中 `warn` / `block` 时逐条列表（镜头、字段、原文片段、词条、类别、级别、处置、安全项替换建议 / 需按证据手改项的手改指引）供法务 / 甲方复核签字，并始终附 `data-compliance-disclaimer` 免责声明段落。
- **自定义词表 JSON**（`--compliance-dict <file>` / MCP `dictPath` / `complianceDict`）：

```json
{
  "version": "legal-2026q4",
  "add": [{ "word": "秒杀全网", "category": "ad-law", "level": "warn", "handFixHint": "请按实际活动规则手改并保留活动期限与限制条件" }],
  "remove": ["国家级", { "word": "绝对安全", "sceneId": "ecommerce" }],
  "disabledCategories": ["finance"],
  "scenes": {
    "ecommerce": { "disabledCategories": ["finance"], "disabledWords": ["爆款"] },
    "drama": { "disabledCategories": ["ad-law"], "extraRules": [{ "word": "逆天", "category": "custom", "level": "block", "handFixHint": "请按事实依据手改或删除" }] }
  }
}
```

  - `add`：追加词条（可带 `level`、`handFixHint`、`categoryLabel`、`scenes`、`excludeScenes`）；与内置词同名词时覆盖内置规则。**安全默认**：自定义词条默认 `autoFix: false`，即使写了 `suggestion` 也会被忽略、不会出现在报告或一键替换中；只有显式声明 `"autoFix": true` 且提供非空 `suggestion` 才作为安全项（例如 `{ "word": "神价", "category": "promo", "level": "warn", "autoFix": true, "suggestion": "日常价" }`）。
  - `remove`：全局移除词条（字符串），或 `{ word, sceneId }` 只在指定场景移除。
  - `disabledCategories`：全局关闭某类别；`scenes.<id>.disabledCategories` / `disabledWords`：按场景关闭类别 / 词条；`scenes.<id>.extraRules`：按场景追加专属词条；`scenes.<id>.enabled: false`：该场景整体跳过筛查（报告 `status=skipped`，仍声明未命中不代表合规）。
  - 词表 `version` 会拼进报告的 `ruleVersion`（`zaowu-compliance-cn-2026.12-v2+<version>`），便于审计追溯。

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
node bin/zaowu-cli.cjs review-playbooks --scene ecommerce --json
node bin/zaowu-cli.cjs review --out D:/out/batch --row ecom-1 --gate g1_claim_review --decision reject --target shot:2 --reason "第 2 镜动作表述与实测不符" --reviewer 王合规 --ffmpeg-dir D:/ffmpeg/bin --json
node bin/zaowu-cli.cjs review --out D:/out/batch --row ecom-1 --gate g2_final_signoff --decision approve --role 法务 --reviewer 李法务 --reason "依据一致，终审通过" --ffmpeg-dir D:/ffmpeg/bin --json
node bin/zaowu-cli.cjs batch-ledger --out D:/out/batch --json
node bin/zaowu-cli.cjs export-batch --out D:/out/batch --json
```

- **岗位审校与批量账本**：`review-playbooks --scene <ecommerce|knowledge|drama>` 返回三套核心垂类各自岗位角色、两道审校闸门（专业审校 + 终审签字）、检查清单与按场景过滤后的适用禁用词；`review` 记录岗位 `approve|reject`：驳回必须带 `--reason`（缺失 `REASON_REQUIRED`，不写文件）、岗位必须匹配该闸门分派（否则 `ROLE_NOT_ASSIGNED`）、同一闸门驳回上限 2 次（超出 `MAX_RETRIES`）、`--target film|shot:N` 返回真实影响集（单镜只重做该镜画面与该镜配音、其余 5 镜与 5 段 WAV 复用）；带 `--ffmpeg-dir` 时每次签核同步刷新该行离线验收包（`packageRefreshed=true`，ZIP 内 `review-log.json/.csv`、`acceptance-report.html` 与 `checksums.txt` 同步更新）。`batch-review-ledger.json/.csv` 在每个 `batch/compose/redo/review` 后自动刷新；`batch-ledger` 可单独重建；`export-batch` 对账本内每行离线包逐包校验 `checksums` 100% 覆盖、必需成员齐全、0 外部资源链接、`compliance-report.json` 可解析并写入 `batch-export-ledger.json`。岗位审校记录与发布前预检/单镜自动复检等流程记录分开统计（`gateRecords` / `flowRecords`），不混算为岗位签核。
- **合规参数**：`compose / batch / redo / ab-select --apply / ab-apply / ab-undo --apply` 均支持 `--compliance-mode strict|warn|off`（默认 `warn`）与 `--compliance-dict <自定义词表.json>`。`strict` 命中 `block` 级词条时在写任何文件 / 调 worker 之前以 exit 2 返回 `COMPLIANCE_BLOCKED`（含 `compliance` 报告与 `suggestions`；`hits[].action` 区分 `auto`/`manual`，需按证据手改项无替换词、只有 `handFixHint`），不产生成片也不改动已有账本；CSV 批量 `strict` 把违规行隔离为 `status="compliance_blocked"`（不调 worker、无行产物），其余合规行照常出片，账本 `summary.complianceBlocked` 与 `complianceSummary` 记录隔离数量；合规行可继续用 `--resume` / 指纹复用。CSV 可选列 `complianceMode` 可为单行覆盖全局模式。
- **只读筛查**：`compliance-check` 不写任何文件（除非显式 `--report-out <file>` 另存报告）；`--out <dir> [--row <rowId>]` 检查账本行，`--row-json '<json>'` 或 `--row @file.json` 直接检查行对象。
- `ab-select --apply` / `ab-apply` / `ab-undo --apply`：把选中的单镜素材回灌该镜动态帧并重新合成 1080P H.264+AAC 主片。必须给出 `--row`（明确作用域）、`--reason`（具体理由）、`--if-sha`（当前成片 SHA-256 乐观锁）；不匹配 exit 3 `LOCK_CONFLICT` 不修改任何文件（含 A/B 指针）；`strict` 合规阻断同样不修改任何文件。
- 回灌时素材以画框形式嵌入该镜动态帧右侧视觉区（`y=216..744`，顶边避开电商第 2 镜右上斜徽章并留出 18.34px 间距、徽章区域零像素遮挡，底边在字幕净空线 790 内），渲染器自动做前景非空校验（最多重试 3 次，连续空白报 `FRAME_FOREGROUND_EMPTY` 不落盘）与字幕净空校验；只重渲染该镜，其余 5 镜动态帧与 6 镜本机 WAV 复用（`othersWavsUnchanged=true`、`othersFramesUnchanged=true`、`ttsCallsDelta=0`）；审校账本追加带「驳回理由：…」的 `reject` 与 `approve`，并重新导出验收包。
- 仅动态场景（`ecommerce` / `knowledge` / `drama` / `training`）支持素材回灌；`article` / `stage3d` 返回 `NOT_DYNAMIC_SCENE`。
- 不带 `--apply` 的 `ab-select` / `ab-undo` 只改 A/B 指针（不触发重合成），与旧行为兼容。

CSV 列：`id,scene,brand,title,spec,sourceText,roleA,roleB,line1..line6,speaker1..speaker6,projectTitle,complianceMode`（除 `scene` 外均可选）。
坏行（未知 scene、字段超长、speaker 非 a/b、列数多于表头、非法 `complianceMode` 等）被隔离进 `batch-ledger.json`（`status: bad_row`），不影响其余行；`strict` 合规违规行被隔离为 `status: compliance_blocked`（`code: COMPLIANCE_BLOCKED`、附 `compliance` 报告与修改建议），同样不影响其余合规行；修复后 `--resume` 只补该行。
输出目录含：`batch-ledger.json`（含 `summary`、`complianceSummary`、`reviewLedger` 汇总审校账本）、`rows/<id>/row-result.json`、`sandbox-runs/offline-sandbox/<runId>/…`、`jobs/*.log`；A/B 回灌还会生成 `ab-ledger.json`、`ab/shot-0N-vN.png`、`ab-compare.html`；验收包 ZIP 内含 `compliance-report.json`。

## 7. 造物桌面工作台（零命令行）

- **入口**：打开造物桌面端 → 首屏点「电商新品带货 / 知识干货口播 / 微短剧分镜预演」场景卡进入主画布（6 镜台词区）。6 场景画廊与一屏式引导保持不变。
- **台词即时标红 + 手改指引**：在 6 镜台词区（或品牌 / 品名 / 规格字段）输入广告法极限词、医疗功效夸大词或金融保本承诺词，输入框即时标红并展示命中词条、类别、级别、原文片段。**需按证据手改的词条**（如 `国家级`、`销量第一`、`100%有效`、`根治`、`保本`）显示「需按证据手改，不会自动改写」与手改指引，不显示任何替换词；**仅 4 条安全项**（`爆款/必买/抢购/闭眼入`）显示「安全项，可快捷替换为…」。摘要卡与命中面板固定展示免责声明：仅为内置词库离线筛查，不构成法律意见，未命中不代表合规。
- **一键只替换安全项（混合命中不越权）**：字段同时命中安全项与需按证据手改项时，按钮写明「仅一键替换 N 条安全项（安全去修辞，不新增背书；M 条需按证据手改的词条不会改写）」。点击后只改安全项（例如 `爆款 → 常规款`、`必买 → 可选`），`国家级 / 销量第一 / 100%有效` 等原文保持不动，摘要仍为阻断、strict 下仍不能合成；按钮随后消失（没有可自动处理的项），需由用户按证据手动删改到 0 命中。若字段只有需按证据手改项，不显示任何一键按钮。
- **合成前拦截**：表单顶部合规摘要卡默认勾选「严格合规（命中即拦截）」（`strict`）。命中阻断级词条时点「立即合成 1080P」会被直接拦截并说明哪些可安全替换、哪些需按证据手改，不产生成片也不写账本；取消勾选切换为 `warn` 仅提示放行（提示条目仍写入验收包含筛查报告与免责声明）。全部改为合规词后摘要变绿「词库筛查通过：未命中词库词条（未命中不代表合规）」，可正常合成。
- **单镜替换配图（本地 PNG/JPG 或已有 A/B 版本）**：成片就绪后，每张分镜卡出现「替换该镜配图」按钮。面板内可：
  - 点「选择本地 PNG/JPG」选本机图片；
  - 或从「已有 A/B 版本」列表点选（扫描 `ZAOWU_AB_DIR` 环境变量指向目录、默认输出目录与本 run 回灌历史中的 A/B 账本）；
  - 填写必填的「修改理由」后点「回灌并重新合成」：只重渲染该镜动态帧（素材画框 `y=216..744`，避开右上斜徽章且底边 ≤ 790），其余 5 镜动态帧与全部 6 镜配音 WAV 复用（0 次 TTS 调用），审校账本写入含「驳回理由：…」的 `reject` + `approve`，成片与验收包刷新。
  - 点「撤销恢复上一版」（同样需填理由）即可回退该镜素材版本并重新合成；分镜卡显示当前素材版本与实测耗时。
- **导出**：点「一键导出离线验收包」得到 ZIP（15 文件 / 14 项校验通过，含 `compliance-report.json`、`review-log.json`、`acceptance-report.html`（包含免责声明与每条命中的处置/手改指引）与 `checksums.txt`）。

## 8. 常见错误码

| 错误码 | 含义 | 处理 |
| :--- | :--- | :--- |
| `SCOPE_REQUIRED` / `SCOPE_AMBIGUOUS` | 缺少作用域 / 范围冲突 | 只保留一个明确范围（`row` 或 `csvPath`，回灌必填 `rowId`） |
| `REASON_REQUIRED` | 缺具体理由 | 补齐 `reason` 后再执行 |
| `LOCK_REQUIRED` / `LOCK_CONFLICT` | 缺乐观锁 / 乐观锁不符（exit 3） | 重新 `status` 取最新 `videoSha256` 后再操作；冲突时未修改任何文件 |
| `COMPLIANCE_BLOCKED` | `strict` 模式命中 `block` 级词条（或批量行被隔离为 `compliance_blocked`），未出片 | 查看 `compliance.hits`、`suggestions[].autoChanges/manualChanges` 与 `handFixHint`：仅安全项可快捷替换；需按证据手改项必须按可核验事实手改或删除，**不得换成另一种背书**；改完重跑，不绕过筛查 |
| `COMPLIANCE_DICT_INVALID` / `BAD_COMPLIANCE_MODE` | 自定义词表 JSON 非法 / 合规模式不是 strict/warn/off | 修正词表结构（自定义词条默认 manual，仅显式 `autoFix: true` + `suggestion` 才可一键）或改用 `strict` / `warn` / `off` |
| `FRAME_FOREGROUND_EMPTY` / `FRAME_SAFE_ZONE_VIOLATION` | 动态帧前景空白（重试 3 次仍空）或字幕净空校验失败 | 停止交付并保留现场日志，不静默跳过 |
| `ASSET_NOT_FOUND` / `ASSET_SHA_MISMATCH` / `ASSET_INVALID` | 素材缺失 / 与 A/B 账本 SHA 不符 / 非 PNG/JPG | 重新生成或重新选择素材，禁止手改账本绕过 |
| `NO_SELECTION` / `NOTHING_TO_UNDO` / `VERSION_NOT_FOUND` | 未选中版本 / 无可撤销选择 / 版本不存在 | 先 `ab-generate` 与 `ab-select` 建立选择历史；桌面端先完成一次单镜回灌 |
| `NOT_DYNAMIC_SCENE` | 当前场景是预览静态帧 | 改用电商/知识/短剧场景，或改用 `redo` 重做台词 |

> 需要真实 Electron/FFmpeg 时：`--ffmpeg-dir` 指向含 `ffmpeg.exe` 与 `ffprobe.exe` 的目录（本机私有官方静态 FFmpeg 即可）；`npm test` 用 fake worker 做快速逻辑回归，真机证据见共享回执。
