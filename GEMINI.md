# GEMINI.md（造物 ZaoWu · Antigravity / Gemini 专属项目最高准则）

> 本文件供 Antigravity（反重力）及 Gemini 系列编程助手自动加载，与仓库根目录 [AGENTS.md](./AGENTS.md) 及 [docs/BRAND-PHILOSOPHY.md](./docs/BRAND-PHILOSOPHY.md) 共同构成造物项目的最高约束。

## 一、首要产品哲学与品牌定位（最高优先级 · 动工前必读）

一切界面修改、交互设计、功能新增、工作流调整与 Agent 提示词编写，都必须服从造物的**第一性原理**：

- **品牌主标**：**把流程交还造物，把时间还给创意。**（极简版：**流程归造物，创意归你。**）
  - English: **Hand the workflow to ZaoWu. Keep the time for ideas.**
- **核心定位**：在几分钟内收束内容创作的执行环节，让内容创作回归创意本身与作品优质力。
- **三大不可动摇的产品设计铁律**（详见 [docs/BRAND-PHILOSOPHY.md](./docs/BRAND-PHILOSOPHY.md)）：
  1. **反注意力内耗**：拒绝传统重型驾驶舱与诱导停留的复杂界面。默认「对话即一切」，高阶功能（专家画布、无限画布 · 3D、设置项）按需滑出，严禁随手乱加弹窗、侧边栏、冗余按钮或干扰心流的常驻动效。
  2. **反封闭工作流绑架**：工作流坚持明文白盒 `.sop.json`，可对话生成、局部增量修改、自由导出迁移，不制造难学难迁的操作牢笼。
  3. **替高阶玩家减负**：绝不阉割高阶创作者的精细掌控力（专家画布、审校打回、逐镜返工、3D 导演台、批量队列、多协议模型中心），但优先让造物 Agent 吃掉 80% 的机械搭建、资料提纯与流程衔接，把时间与上限留给人做审美和创意决策。

动工前请对照 `docs/BRAND-PHILOSOPHY.md` 中的**「哲学五问」**审视方案；若某项改动增加界面复杂度却不能缩短出片路径或提升内容质量，必须主动提出更克制的替代方案。

---

## 二、沟通、工程质量与硬门禁（继承自 AGENTS.md）

1. **全程纯中文沟通与思考**：思考过程（Thinking）、工具摘要与回复必须使用简体中文（代码标识符、路径、命令除外）；有歧义先确认，绝不臆测乱写。
2. **联合开源作者标准**：分析问题必须打穿 `src/`、`shared/`、`electron/` 全链路，杜绝“前端画空按钮、后端无真通路径”的假实现；每个 `chatSessionId` 保持严格的流式状态隔离与独立工作目录（`outputs/session-<chatSessionId>/`）。
3. **设计系统硬门禁（单测强校验）**：
   - `src/` 下所有组件与样式严禁出现硬编码 Hex / `rgb()` / `rgba()` 色值，必须统一使用 `src/styles/tokens.css` 令牌；
   - `src/`、`electron/`、`shared/`、`workflows/` 全仓严禁任何 Emoji 与装饰字符；
   - 保持离线字体资产（`src/assets/fonts/`），禁止引入外网字体 URL。
4. **交付前必跑验证**：重大修改完成后，必须验证 `npm run build` 与 `npm test`（含 `test/m1-security-design.test.cjs` 安全与设计门禁）全绿，并按 `AGENTS.md` 执行实机核验与 `npm run pack:dir` 冒烟确认。
5. **仓库文档语种约定**：项目对外介绍仅维护**简体中文（`README.md`）与英文（`README.en.md`）双语**，不添加日文等其他语种文档。
