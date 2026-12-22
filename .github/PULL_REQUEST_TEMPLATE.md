## 变更说明
<!-- 用 2-3 句话说明本次 PR 解决什么问题或带来什么真实体验提升 -->

## 哲学五问自检（见 `docs/BRAND-PHILOSOPHY.md`）
- [ ] 是否帮助用户省时间，而不是新增抢占注意力的冗余面板？
- [ ] 是否有真实后端/调用链支撑（无假模板、无假评分、无空按钮）？
- [ ] 是否遵守 Apache-2.0 许可合规（无 GPL 代码合入）？

## 本地验收清单
- [ ] `npm run lint:ui-drc` 通过（0 原生 `<select>`）
- [ ] `npm run build` 通过
- [ ] `npm test` 通过
- [ ] （如涉及 UI/布局）`npm run verify:ui-gate` 通过并附截图说明
