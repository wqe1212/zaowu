# Good First Issues（首批社区低门槛任务清单）

欢迎新贡献者认领！以下任务边界清晰、本地可单测自证，适合作为你在造物（ZaoWu）的第一个 PR：

1. **[Model Capabilities] 补充更多 2026 新生图/生视频模型自动探测画像**
   - 文件：`shared/media-capabilities.cjs`、`test/auto-capabilities-and-director-video.test.cjs`
   - 说明：为新发布视频/图像模型补充准确的分辨率、秒数档位、帧率、原生伴音与运镜能力映射，并配 1 条单元测试。
2. **[Recipes] 新增「知识口播 / 播客切片」社区可复现配方包**
   - 文件：`recipes/`、`test/extension-manifest.test.cjs`
   - 说明：参考 `recipes/cyber-changan-short-drama.recipe.json`，贡献一份符合 `Declarative Extension Manifest v1` 的可导入配方。
3. **[Skills] 贡献一套新的垂直导演 Skill（如「游戏宣发预告片导演」或「独立 App 产品介绍片」）**
   - 文件：`skills/<your-skill>/zaowu-extension.json` + `SKILL.md`
   - 说明：运行 `node --test test/extension-manifest.test.cjs` 确保自动通过统一加载器校验。
4. **[Design Studio] 为「零密钥样例回放」新增 1 套暗夜 SaaS 仪表盘样例**
   - 文件：`electron/services/design/showcase-replay.cjs`
   - 说明：严格保留 `isShowcaseReplay: true` 透明标注与 `--zw-ds-*` 令牌变量，支持一键换肤与 Tweaks 滑块。
5. **[i18n] 补齐英文界面中无限画布导演六要素字段的完整翻译**
   - 文件：`shared/i18n.cjs`、`src/components/infinite/PromptToolbar.jsx`
6. **[Timeline] 为多轨时间线新增键盘快捷键 `J / K / L` 变速穿梭播放**
   - 文件：`src/components/timeline/EditorTimeline.jsx`、`test/upgrade-w1-timeline-core.test.cjs`
7. **[Docs] 补充 macOS / Linux 下接入本机 Ollama + FFmpeg 的 3 分钟实操指南**
   - 文件：`docs/`
8. **[Testing] 为「复制脱敏诊断」补充更多边缘密钥格式（如阿里云/火山方舟/Gemini Token）测试样例**
   - 文件：`src/utils/diagnostics.js`、`test/diagnostics.test.cjs`
