---
name: zaowu-producer
description: 造物 ZaoWu 确定性白盒视频导演技能：用无头 CLI 或原生 MCP stdio 工具（共 10 个工具），按「先列场景与 SOP → 合规违禁词只读筛查（仅为词库筛查，未命中不代表合规；需按证据手改的词条绝不自动改写）→ 明确作用域运行单条或 CSV 批量（strict 违规行隔离）→ 查镜头状态与指纹 → 带理由与 SHA-256 乐观锁单镜重做 → ComfyUI 单镜多版本 A/B 选优与回灌主片重合成 → 撤销回退 → 导出并校验离线交付包（含合规筛查报告）」的标准规程，也覆盖造物桌面工作台的台词即时标红、手改指引、安全项快捷去修辞、单镜本地图片/A/B 版本回灌与撤销，为电商带货、知识口播、微短剧分镜、企业培训等场景产出 1080P 成片与可验验收包。适用于 Claude Code、Codex、Cursor、Antigravity 等能读文件或调用 MCP/CLI 的编程助手。
---

# 造物导演技能（zaowu-producer）

> 你是造物确定性白盒视频产线的导演：每一步都可复核、可指纹校验、可撤销；不猜、不虚空跑全量、不跳过合规词库筛查、乐观锁与理由。

## 一、接入前检查（只做一次）

- **MCP 接入**：在仓库根目录运行 `npm run setup -- --host claude|codex|cursor|antigravity|generic`，把输出的 `mcpServers` 配置粘贴到对应客户端（加 `--write` 只写当前项目，不改全局配置）；配置里 `command=node`、`args=["<仓库绝对路径>/bin/zaowu-mcp.cjs"]`。
- **自检**：`npm run mcp:check -- --handshake-only` 应返回 `ok=true` 且 `toolsCount=10`。
- **技能加载**：把本文件 `skills/zaowu-producer/SKILL.md` 加入助手的规则/技能目录，例如 Claude Code 复制到项目 `.claude/skills/zaowu-producer/SKILL.md`，Codex 在 `AGENTS.md` 引用其路径，Cursor/Antigravity 在规则或对话中直接读取该文件。
- **CLI 直调**（不接 MCP 时等价）：`node bin/zaowu-cli.cjs <命令> ... --json`，stdout 只输出单个 JSON；真实出片加 `--ffmpeg-dir <含 ffmpeg/ffprobe 的目录>`。

## 二、标准导演流程（按顺序执行，不跳步）

### 1) 先列场景与 SOP

- MCP：`zaowu_list_scenes_sops`（只读）
- CLI：`node bin/zaowu-cli.cjs scenes --json`、`node bin/zaowu-cli.cjs sops --json`
- 确认目标 `scene` 是 `ecommerce | knowledge | drama | training | article | stage3d` 之一；电商/知识/短剧/企业培训使用动态版式帧，支持单镜素材回灌；文章/3D 为预览专属示意帧。

### 2) 合规违禁词只读筛查（合成前先查；仅为词库筛查，未命中不代表合规）

- **定位（必须向用户如实说明）**：本功能只是内置词库的离线筛查与 strict 阻断，**不构成法律意见，也不替代平台审核、法务审查或事实核验；未命中不代表合规**。任何对外发布前，命中项与最终口径都必须由用户/法务按事实证据复核。
- **分层词库（66 条，逐条复核）**：
  - `ad-law` 广告法极限词（阻断 27 / 提示 6）：国家级、全网最低、第一品牌、100%有效、根治、爆款、必买、热销等；
  - `medical` 医疗功效夸大词（阻断 11 / 提示 7）：根治、治愈、药到病除、无副作用、消炎、立竿见影等；
  - `finance` 金融保本承诺词（阻断 12 / 提示 3）：保本、保收益、稳赚不赔、零风险、高收益、保底等；
  - 词库按场景智能启用（知识口播 / 企业培训里的「第一，」「第一步」不误报）。
- **两类处置（关键规则）**：
  - **安全项（`action: "auto"`，仅 4 条）**：`爆款 → 常规款`、`必买 → 可选`、`抢购 → 选购`、`闭眼入 → 按需选择`。它们只是纯营销夸张语气词，替换后不新增资质、排名、数据、功效或收益宣称；桌面端与 `applyComplianceFixes` 只对这类词条提供快捷替换。
  - **需按证据手改（`action: "manual"`，其余 62 条）**：涉及认证/等级/排名/价格比较/安全/功效/时效/收益承诺等，一律**不提供自动替换词、绝不参与一键批改或写入**；只返回 `handFixHint` 人工手改指引，由用户按可核验的事实依据手改或删除。
  - **禁止“换一种背书”**：`100%有效` 不得改成“用户反馈良好”、`国家级` 不得改成“国标级品质”、`销量第一` 不得改成“销量靠前”——这些仍是无依据的事实宣称；工具报告与界面里也不会出现这类替换词。
- MCP：`zaowu_compliance_check { "outDir": "D:/out/demo", "rowId": "ab-1", "mode": "strict" }`，或 `{ "row": { ...行对象... }, "mode": "strict" }`，或 `{ "scene": "ecommerce", "inputs": { "lines": ["..."] }, "mode": "strict" }`；可选 `dictPath` 传自定义词表 JSON。只读，不写账本、不出片。
- CLI 等价：
  ```powershell
  node bin/zaowu-cli.cjs compliance-check --out D:/out/demo --row ab-1 --compliance-mode strict --json
  node bin/zaowu-cli.cjs compliance-check --row-json "<行 JSON>" --compliance-mode strict --report-out D:/out/compliance-report.json --json
  ```
- 读取结构化报告（`zaowu-compliance-report-v1`）：`ruleVersion`（当前 `zaowu-compliance-cn-2026.12-v2`）、`checkedAt`、`mode`、`status`（`pass | warn | blocked | skipped`）、`allowed`、`blockCount`、`warnCount`、`totalHits`、`autoFixableCount`、`manualFixRequiredCount`、`disclaimer`、`hits[]` 与 `suggestions[]`：
  - `hits[]`：`shotNo` / `field` / `fieldLabel` / `snippet` / `word` / `category` / `categoryLabel` / `level`（`block|warn`）/ `action`（`auto|manual`）/ `autoFix`（布尔）/ `suggestion`（仅安全项非空）/ `handFixHint`（仅需按证据手改项非空）。
  - `suggestions[]`：逐命中字段的 `before` / `after`（只把安全项替换后的文本；需按证据手改项保持原文）/ `changed` / `autoChanges[]` / `manualChanges[]` / `needsManualFix` / `autoFixableCount` / `manualFixRequiredCount`。
- **命中 `block` 级或任何 `manual` 项时**：向用户逐条展示命中镜头、字段、原文片段、类别、级别、处置与手改指引；**不擅自改用户文案，不把 `handFixHint` 或任何自拟措辞直接写入文案**，等用户按证据手改或用安全的词后重跑。仅当字段只有安全项时才可使用快捷替换（`applyComplianceFixes`）。
- 自定义词表 JSON（增删词条 + 按场景开关，可传给 `--compliance-dict` / `complianceDict` / `dictPath`）：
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
  - 自定义 `add` / `extraRules` 词条默认 **`autoFix: false`**（需按证据手改），即使写了 `suggestion` 也会被忽略、不会进入一键替换；只有显式 `"autoFix": true` 且提供非空 `suggestion` 才作为安全项（例如 `{ "word": "神价", "category": "promo", "level": "warn", "autoFix": true, "suggestion": "日常价" }`）。
  - `remove`：全局移除（字符串）或按场景 `{ word, sceneId }`；`disabledCategories`：全局关闭类别；`scenes.<id>.{disabledCategories, disabledWords, extraRules, enabled}`：按场景关闭/追加/整体跳过。词表 `version` 会拼进 `ruleVersion`（`zaowu-compliance-cn-2026.12-v2+<version>`）。

### 3) 明确作用域运行（单条或 CSV 批量）

- **作用域铁律**：`zaowu_run_job` 必须且只能给出 `csvPath`（批量）或 `row`（单条）二选一，并给出 `outDir`；空范围返回 `SCOPE_REQUIRED`，同时给两者返回 `SCOPE_AMBIGUOUS`，直接停手向用户确认，禁止猜测重试。
- **合规模式**：`zaowu_run_job` 与 `zaowu_redo_shot` 支持 `complianceMode: "strict" | "warn" | "off"`（默认 `warn`）与可选 `complianceDict`（自定义词表 JSON 路径）；CLI 对应 `--compliance-mode` / `--compliance-dict`。
  - `strict`：命中 `block` 级词条直接拒绝出片并返回 `COMPLIANCE_BLOCKED` 与 `suggestions`（含 `autoChanges`/`manualChanges`/`handFixHint`），不写任何成片 / 账本变更（单条）或只隔离违规行（CSV 批量：违规行 `status="compliance_blocked"`、`code="COMPLIANCE_BLOCKED"`，不调用 worker、无行产物，不拖死其余合规行）。
  - `warn`（默认）：放行但逐条写入 `compliance-report.json`（验收包含该文件与 `acceptance-report.html` 合规筛查摘要区，其中包括免责声明与每条命中的 `action`/`handFixHint`），供法务 / 甲方复核。
  - `off`：跳过筛查（`status="skipped"`），报告中如实标注且仍声明「未命中不代表合规」，不建议用于对外交付。
- 单条（MCP）：
  ```json
  { "outDir": "D:/out/demo", "row": { "id": "ab-1", "scene": "ecommerce", "brand": "青禾", "title": "晨露修护精华", "spec": "350 毫升" }, "complianceMode": "strict", "ffmpegDir": "D:/ffmpeg/bin" }
  ```
- CSV 批量（MCP）：`{ "outDir": "D:/out/batch", "csvPath": "D:/in/matrix.csv", "resume": true, "complianceMode": "strict", "ffmpegDir": "D:/ffmpeg/bin" }`
- CLI 等价：
  ```powershell
  node bin/zaowu-cli.cjs compose --out D:/out/demo --row-json "<json>" --compliance-mode strict --ffmpeg-dir D:/ffmpeg/bin --json
  node bin/zaowu-cli.cjs batch --csv D:/in/matrix.csv --out D:/out/batch --compliance-mode strict --ffmpeg-dir D:/ffmpeg/bin --resume --json
  ```
- CSV 列：`id,scene,brand,title,spec,sourceText,roleA,roleB,line1..line6,speaker1..speaker6,projectTitle,complianceMode`（除 `scene` 外均可选；单行可用 `complianceMode` 列覆盖全局模式，非法值按 `bad_row` 隔离）。坏行会被隔离为 `bad_row`，不影响其余行；修复坏行后加 `--resume` / `resume:true` 只补该行。
- 同一 `outDir` 按内容指纹 + 合规签名增量复用：未改行且合规结论一致时 `reused=true`、不调用 worker；改中间一行只重算该行；合规词表或模式变化导致结论变化时自动重跑以刷新验收包内的合规报告。

### 4) 查镜头状态与指纹

- MCP：`zaowu_status_fingerprints { "outDir": "...", "rowId": "ab-1" }`
- CLI：`node bin/zaowu-cli.cjs status --out D:/out/demo [--row ab-1] --json`
- 读取并记录：`videoSha256`（后续所有回灌/重做的乐观锁）、`zipSha256`、6 镜 `shotFingerprints`、动态帧 `framesFingerprints`、配音 `wavFingerprints`、`reviewLog`、`compliance`（状态 / 规则版本 / 命中数 / 免责声明）、`assetHistory`。**乐观锁必须来自最近一次 status 的 `videoSha256`，不要复用旧值。**

### 5) 带理由 + 乐观锁单镜重做（改台词/角色/单镜重跑）

- MCP：`zaowu_redo_shot { "outDir", "rowId", "shotNo": 2, "line": "新的该镜台词", "reason": "为什么驳回并重做", "expectedSha256": "<当前 videoSha256>", "complianceMode": "strict", "ffmpegDir" }`
- CLI：
  ```powershell
  node bin/zaowu-cli.cjs redo --out D:/out/demo --row ab-1 --shot 2 --line "新的该镜台词" --reason "审校意见" --if-sha <当前 videoSha256> --compliance-mode strict --ffmpeg-dir D:/ffmpeg/bin --json
  ```
- 约束：`reason` 非空（缺失 `REASON_REQUIRED`）；`expectedSha256` 必须是 64 位十六进制（缺失 `LOCK_REQUIRED`）；与当前成片不符返回 `LOCK_CONFLICT`（exit 3），不修改任何文件。此时重新 `zaowu_status_fingerprints` 取最新锁再决定。
- `strict` 模式下新台词命中 `block` 级词条返回 `COMPLIANCE_BLOCKED`（附命中与 `manualChanges`/`handFixHint`/安全项建议），不写配音、不渲染帧、不改 `row-result.json` / 账本 / 成片。
- 成功后只重算该镜配音与动态帧，其余 5 镜 WAV/帧指纹不变（核对返回的 `othersWavsUnchanged`、`othersFramesUnchanged`），审校账本追加 `reject`（含 `驳回理由：…`）与 `approve` 两条记录并重新导出验收包。

### 6) ComfyUI 单镜多版本 A/B 选优与回灌主片重合成

1. **生成素材**：`zaowu_comfyui_run { "outDir", "url": "http://127.0.0.1:8188", "shots": [1,2], "scene": "training", "resume": true }`（按镜生成；服务中断保留已完成镜，重连 `resume:true` 只补失败镜）。
2. **单镜抽卡两版**：`zaowu_ab_generate { "outDir": "<主片同一 outDir>", "url": "<ComfyUI 或本地 mock 地址>", "shotNo": 2, "versions": 2, "scene": "ecommerce" }`
   - 在 `outDir/ab/` 生成 `shot-02-v1.png`、`shot-02-v2.png`，`ab-ledger.json` 记录版本 SHA-256 与当前选中，`ab-compare.html` 可并排对比。
   - CLI：`node bin/zaowu-cli.cjs ab-generate --out D:/out/demo --url http://127.0.0.1:8188 --shot 2 --versions 2 --json`
3. **选版本并可一键回灌主片**：`zaowu_ab_select { "outDir", "rowId": "ab-1", "shotNo": 2, "version": "v2", "reason": "为什么选这版", "expectedSha256": "<当前 videoSha256>", "complianceMode": "strict", "ffmpegDir" }`
   - MCP 的 `zaowu_ab_select` 始终回灌主片；只改指针不重合成请用 CLI `ab-select` 不带 `--apply`，然后再用 `ab-apply` 回灌：
     ```powershell
     node bin/zaowu-cli.cjs ab-select --out D:/out/demo --shot 2 --version v2 --json
     node bin/zaowu-cli.cjs ab-apply --out D:/out/demo --row ab-1 --shot 2 --reason "回灌理由" --if-sha <当前 videoSha256> --compliance-mode strict --ffmpeg-dir D:/ffmpeg/bin --json
     ```
   - 回灌前同样执行合规词库筛查：`strict` 命中 `block` 级词条返回 `COMPLIANCE_BLOCKED`，不改 A/B 指针、不改主片与账本。
   - 回灌行为：只重渲染该镜动态帧（素材画框位于右侧视觉区 `y=216..744`，顶边避开电商第 2 镜右上斜徽章（实测间距 18.34px、徽章区域零像素遮挡）、底边在字幕安全线 790 内；抓图后自动做前景非空校验，遇空白最多重试 3 次，连续 3 次空白报 `FRAME_FOREGROUND_EMPTY` 不落盘），其余 5 镜动态帧与 6 镜 WAV 原样复用（`othersWavsUnchanged=true`、`othersFramesUnchanged=true`、`ttsCallsDelta=0`），重新合成 1080P H.264+AAC 成片并重新导出验收包，审校账本追加带理由的 `reject` + `approve`，行记录 `assetHistory` 留痕。
4. **撤销并回退主片**：`zaowu_ab_undo { "outDir", "rowId": "ab-1", "shotNo": 2, "reason": "为什么撤销回退", "expectedSha256": "<当前 videoSha256>", "complianceMode": "strict", "ffmpegDir" }`
   - MCP 的 `zaowu_ab_undo` 始终把撤销后的选中版本回灌主片；CLI 不带 `--apply` 只回退指针：
     ```powershell
     node bin/zaowu-cli.cjs ab-undo --out D:/out/demo --shot 2 --apply --row ab-1 --reason "回退理由" --if-sha <当前 videoSha256> --compliance-mode strict --ffmpeg-dir D:/ffmpeg/bin --json
     ```
   - 回退后目标镜动态帧 SHA-256 与上一选中版本一致（`after.framesFingerprints[shotNo-1].sha256` 恢复），其余 5 镜不变。
- 仅电商/知识/短剧（动态版式帧）支持素材回灌；培训/文章/3D 返回 `NOT_DYNAMIC_SCENE`。

### 7) 导出并校验离线交付包

- MCP：`zaowu_export_pack { "outDir": "...", "rowId": "ab-1" }`
- CLI：`node bin/zaowu-cli.cjs export --out D:/out/demo --row ab-1 --ffmpeg-dir D:/ffmpeg/bin --json`
- 必须核对返回：`verify.ok=true`、`verify.checkedCount === verify.totalFilesExcludingChecksums`（标准交付包为 **14/14**，ZIP 共 **15** 个文件，含 `checksums.txt` 与 `compliance-report.json`）、`verify.unchecked=[]`、`verify.errors=[]`、`reviewSummary`（`total/rejects/approves/lastDecision`）、`complianceSummary`（`status` / `ruleVersion` / `totalHits` / `autoFixableCount` / `manualFixRequiredCount` / `disclaimer`）与 `zipSha256`。
- 交付包含：`final/video-1080p.mp4`、`final/shot-01..06.png`、`sop/*.sop.json`、`compliance-report.json`、`review-log.json`、`review-log.csv`、`cost-report.csv`、`README.md`、`acceptance-report.html`（含「合规预检摘要」区：标题写明「仅为词库筛查，未命中不代表合规」；未命中时显示「词库筛查通过：未命中词库词条（仅为词库筛查，未命中不代表合规）」；命中时逐条列出镜头/字段/原文片段/词条/类别/级别/处置/指引——安全项显示可快捷替换词，需按证据手改项只显示手改指引、绝不显示自动替换词；并始终附免责声明）、`checksums.txt`。
- 若 `complianceSummary.status` 为 `warn`，在交付说明中如实列出命中条目，不把它说成「零违禁词」或「合规通过」；为 `blocked` 时不应存在成片交付包，需先改词重跑。

### 7.1) 岗位审校表、驳回理由落账与批量汇总账本

- **查审校表**：`node bin/zaowu-cli.cjs review-playbooks --scene <ecommerce|knowledge|drama> --json` 返回该垂类的岗位角色、两道审校闸门（专业审校 + 终审签字）、检查清单、适用禁用词（直接取合规引擎按场景过滤后的词表）与免责声明。`ecommerce` 岗位：品牌方 / 编导 / 品牌合规负责人 / 法务；`knowledge`：讲师 / 事实核查员 / 教研审校；`drama`：编剧 / 内容安全审校 / 导演。每道闸门对同一驳回上限 2 次。
- **岗位签核/驳回**（每行成片成功后）：
  ```powershell
  node bin/zaowu-cli.cjs review --out D:/out/batch --row ecom1 --gate g1_claim_review --decision reject --target shot:2 --reason "第 2 镜动作表述与实测不符，请按真实使用方式改写" --reviewer 王合规 --ffmpeg-dir D:/ffmpeg/bin --json
  node bin/zaowu-cli.cjs redo --out D:/out/batch --row ecom1 --shot 2 --line "新的第 2 镜台词" --reason "按合规驳回意见返工" --if-sha <当前 videoSha256> --ffmpeg-dir D:/ffmpeg/bin --json
  node bin/zaowu-cli.cjs review --out D:/out/batch --row ecom1 --gate g1_claim_review --decision approve --reviewer 王合规 --reason "已返工并复核" --ffmpeg-dir D:/ffmpeg/bin --json
  node bin/zaowu-cli.cjs review --out D:/out/batch --row ecom1 --gate g2_final_signoff --decision approve --role 法务 --reviewer 李法务 --reason "依据一致，终审通过" --ffmpeg-dir D:/ffmpeg/bin --json
  ```
  - 驳回必须写 `--reason`（缺失返回 `REASON_REQUIRED`，不写任何文件）；岗位必须匹配该闸门分派（错误岗位返回 `ROLE_NOT_ASSIGNED`）；同一闸门驳回超过 2 次返回 `MAX_RETRIES`；`--target` 可为 `film` 或 `shot:1..6`，驳回返回 `impact`（单镜只重做该镜画面与该镜配音，其余 5 镜画面与 5 段 WAV 复用；整条 6 镜全部重做）。
  - 带 `--ffmpeg-dir` 时，每次签核会自动把最新 `reviewLog` 同步到该 run 并重新导出该行离线验收包（`packageRefreshed=true`），保证 ZIP 内 `review-log.json/.csv`、`acceptance-report.html` 与 `checksums.txt` 同步包含驳回理由与签字记录。
- **批量汇总审校账本**：`batch / compose / redo / review` 后都会自动刷新 `batch-review-ledger.json` 与 `batch-review-ledger.csv`（每行每道闸门列出负责岗位、状态、驳回理由、尝试次数与剩余次数；岗位审校记录与发布前预检等自动流程记录分开计数：`gateRecords` / `flowRecords`）。也可单独重建：`node bin/zaowu-cli.cjs batch-ledger --out D:/out/batch --json`。
- **批量离线包 100% 校验**：`node bin/zaowu-cli.cjs export-batch --out D:/out/batch --json` 逐行读取账本里的离线验收包并校验：`checksums.txt` 覆盖除自身外全部成员且逐项哈希一致（`verify.checkedCount === verify.totalFilesExcludingChecksums`、`unchecked=[]`）、必需成员齐全（`sop/*.sop.json`、`review-log.json/.csv`、`cost-report.csv`、`compliance-report.json`、`acceptance-report.html`、`checksums.txt`、`final/video-1080p.mp4`）、0 个外部资源链接（`audit.externalLinks=[]`）、`compliance-report.json` 可解析且 `screeningOnly=true`；结果写入 `batch-export-ledger.json`，`totals.allOk=true` 才可批量交付。

### 8) 造物桌面工作台（非技术运营，零命令行）

- 打开桌面端 → 首屏点「电商新品带货 / 知识干货口播 / 微短剧分镜预演」场景卡进入主画布（6 镜台词区）。
- **合规标红 + 手改指引**：输入广告法极限词、医疗功效夸大词或金融保本承诺词时，对应台词框即时标红，展示命中词条、类别、级别、原文片段；**需按证据手改的词条**（如 `国家级`、`销量第一`、`100%有效`、`根治`）显示「需按证据手改，不会自动改写」与手改指引，不提供替换词；**仅 4 条安全项**（`爆款/必买/抢购/闭眼入`）显示「安全项，可快捷替换为…」并进入快捷按钮。摘要卡与命中面板固定展示免责声明（仅为词库筛查，未命中不代表合规，不构成法律意见）。
- **一键只替换安全项**：字段/台词同时命中安全项与需按证据手改项时，按钮只写「仅一键替换 N 条安全项（安全去修辞，不新增背书；M 条需按证据手改的词条不会改写）」；点击后只改安全项（如 `爆款 → 常规款`、`必买 → 可选`），需按证据手改的原文保持不动，摘要仍阻断（strict），仍不能合成，直到用户按证据手动删改到 0 命中。若字段只有需按证据手改项，则不显示任何一键按钮。
- **合成前拦截**：右上「严格合规（命中即拦截）」默认勾选（`strict`）。命中阻断级词条时点「立即合成 1080P」会被拦下并说明哪些可安全替换、哪些需按证据手改，不产生成片也不写账本；取消勾选则仅提示（对应 `warn` 模式）。全部改为合规词后摘要变绿并写明「词库筛查通过：未命中词库词条（未命中不代表合规）」，可正常合成。
- **单镜替换配图**：合成成片后，在任一镜分镜卡点「替换该镜配图」，可选本地 PNG/JPG，或从「已有 A/B 版本」列表点选（桌面端会扫描输出目录与 `ZAOWU_AB_DIR` 指定的 A/B 账本目录）；填写必填修改理由后点「回灌并重新合成」，只重渲染该镜动态帧，其余 5 镜与全部 6 镜配音复用。面板内点「撤销恢复上一版」并填理由即可回退。
- 点「一键导出离线验收包」导出 ZIP，内含 `compliance-report.json`、`review-log.json`、`acceptance-report.html`（含免责声明与手改指引）、`checksums.txt` 等 15 个文件，按 14/14 校验。

## 三、常见错误码与处理

| 错误码 | 含义 | 正确处理 |
| :--- | :--- | :--- |
| `SCOPE_REQUIRED` / `SCOPE_AMBIGUOUS` | 缺少作用域 / 同时给了互相冲突的范围 | 只保留一个明确范围（`row` 或 `csvPath`，回灌必须有 `rowId`），不猜 |
| `REASON_REQUIRED` | 缺具体理由 | 向用户/审校记录要理由后重发，不编造理由 |
| `LOCK_REQUIRED` / `LOCK_CONFLICT` | 缺乐观锁 / 乐观锁与当前成片不符（exit 3） | 重新 `zaowu_status_fingerprints` 取最新 `videoSha256` 再操作；确认没有别人改过成片 |
| `COMPLIANCE_BLOCKED` | `strict` 模式下命中 `block` 级词条（或批量行被隔离为 `compliance_blocked`），未出片 | 读取 `compliance.hits`、`suggestions[].autoChanges/manualChanges` 与 `handFixHint`：仅安全项可用 `applyComplianceFixes` 快捷去修辞；需按证据手改项必须由用户按可核验事实手改或删除，**不得自动改写或换成另一种背书**；改完重跑，不绕过筛查 |
| `COMPLIANCE_DICT_INVALID` / `BAD_COMPLIANCE_MODE` | 自定义词表 JSON 非法 / 合规模式不是 strict/warn/off | 按本文件第 2 步的词表结构修正（自定义词条默认 manual，仅显式 `autoFix:true` + `suggestion` 才可一键），或改用 `strict` / `warn` / `off` |
| `FRAME_FOREGROUND_EMPTY` / `FRAME_SAFE_ZONE_VIOLATION` | 动态帧前景空白（重试 3 次仍空）或字幕净空校验失败 | 停止交付，保留日志与素材现场，不做静默跳过 |
| `ASSET_NOT_FOUND` / `ASSET_SHA_MISMATCH` / `ASSET_INVALID` | 素材缺失 / 与 A/B 账本指纹不符 / 非 PNG/JPG | 重新生成或重新选择素材，禁止手改账本绕过 |
| `NO_SELECTION` / `NOTHING_TO_UNDO` / `VERSION_NOT_FOUND` | 未选中版本 / 无可撤销选择 / 版本不存在 | 先 `zaowu_ab_generate` 与 `zaowu_ab_select` 建立选择历史；桌面端先对某镜完成一次回灌 |
| `NOT_DYNAMIC_SCENE` | 当前场景是预览静态帧 | 改用电商/知识/短剧场景，或改用 `zaowu_redo_shot` 重做台词 |
| `ROLE_NOT_ASSIGNED` / `GATE_NOT_FOUND` / `PLAYBOOK_NOT_FOUND` | 岗位不在该闸门分派表 / 闸门 id 不存在 / 场景不在三套核心垂类审校表内 | 先 `review-playbooks --scene <场景>` 核对闸门 id 与负责岗位，不要越权代签 |
| `MAX_RETRIES` / `BAD_TARGET` | 同一闸门驳回已达上限 2 次 / 退回目标不在允许范围 | 先按驳回意见返工并签字通过；退回目标只用 `film` 或 `shot:1..6` |
| `ROW_NOT_READY` | 该行未成功出片（含合规阻断行） | 先完成合成或按证据改词通过合规复查，再进入岗位审校 |

## 四、诚实与安全底线

- 不编造任何成片、指纹、成本、合规结论或审校记录；所有数字必须来自工具返回或实际文件。
- 不绕过明确作用域、乐观锁、必填理由与合规阻断；不把失败句说成成功。
- **合规筛查只是离线词库筛查**：未命中不代表合规，不构成法律意见或平台/法务最终审核；`warn` 命中或 `pass` 结果都要在交付说明中如实呈现，不得宣称「绝对合规」。
- **绝不把需按证据手改的词条自动改成另一种背书**（例如不得把 `100%有效` 写成「用户反馈良好」、`国家级` 写成「国标级品质」、`销量第一` 写成「销量靠前」）；安全项快捷替换仅限词库明确标记的 4 条语气词，替换不改变事实宣称。
- ComfyUI 本地 mock 产出的是合成占位图案，不是 AI 绘图；在交付说明中如实标注素材来源。
- 不擅自对外发布、发版或回复真人；是否 Release 由项目负责人决定。
- 成片验收以 `zaowu_export_pack` 的校验结果为准（`checksums.txt` 14/14，含 `compliance-report.json`）；离线包之外不口头上报“应该没问题”。
