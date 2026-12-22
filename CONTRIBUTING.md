# 参与贡献造物（Contributing to ZaoWu）

欢迎每一位创作者、设计师与工程师共建「造物 ZaoWu」！在提交 PR 前，请花 2 分钟阅读以下原则：

## 1. 产品设计第一性原理
请先阅读 [docs/BRAND-PHILOSOPHY.md](./docs/BRAND-PHILOSOPHY.md) 中的「哲学五问」：
- 我们追求**几分钟内收工交付真实作品**，拒绝堆砌花哨面板、强占用户注意力或封闭黑盒格式。
- **反波将金村铁律**：严禁写静默降级假模板、写死满分假评分器或只画空按钮不接真实后端。

## 2. 本地开发与四层质量门禁
环境要求：Node.js 22+、Git。

```bash
npm install
npm run dev              # 启动本地 Electron + Vite 热重载
```

提交 Pull Request 前，请确保本地四层门禁全绿：
```bash
npm run lint:ui-drc      # 禁止原生 <select>、禁止硬编码魔数 zIndex
npm run build            # 渲染层打包通过
npm test                 # 全量单元测试 + 反波将金村 + CommandBus/MCP 端到端测试
npm run verify:ui-gate   # 后台离屏 Electron 13 场景视觉/几何/WCAG/DPI 门禁
npm run verify:blackbox  # 双角色陌生人黑盒验收
```

## 3. 代码风格与红线
- **样式零硬编码色值**：业务 CSS 严禁直接写 `#hex` 或 `rgb()/rgba()`，统一引用 `src/styles/tokens.css` 变量。
- **全仓零原生 `<select>`**：下拉选择器统一使用 `src/components/ui/ZwSelect.jsx` 或 `ZwModelPicker.jsx`。
- **开源许可合规**：本项目协议为 `Apache-2.0`，严禁引入 `GPL`/`AGPL` 等传染性不兼容代码。

## 4. 零门槛贡献方向
不想一上来啃大架构？优先看看 [docs/GOOD_FIRST_ISSUES.md](./docs/GOOD_FIRST_ISSUES.md)，或者直接提交一个：
- `skills/<your-skill>/zaowu-extension.json` + `SKILL.md`（垂直导演技能包）
- `recipes/<your-recipe>.recipe.json`（可复现分镜/设计配方包）
- `shared/media-capabilities.cjs` 中新发布生图/视频模型的精准能力画像！
