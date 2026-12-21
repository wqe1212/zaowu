---
name: product-launch-motion
description: 产品动态发布片技能：接收产品截图与核心卖点，编写 HyperFrames 声明式动态分镜脚本（data-start / data-duration + window.__timelines），在浏览器中实现 60fps 实时 Tweaks 调参，并完成确定性 1080P MP4 导出。
category: motion-video
keywords:
  - 产品发布
  - 发布片
  - 动态发布片
  - 产品截图
  - 60fps
  - 1080P
  - MP4
  - HyperFrames
  - 动态分镜
  - Tweaks
  - motion
  - launch
steps:
  - 产品截图与核心卖点结构化输入
  - 编写 HyperFrames 声明式动态分镜脚本（data-start / data-duration + window.__timelines）
  - 浏览器 60fps 实时 Tweaks 调参
  - 确定性 1080P MP4 导出
tools:
  - zaowu_compliance_check
  - zaowu_status_fingerprints
  - zaowu_export_pack
---

<!-- 声明式导演 Skill 范式灵感源自 nexu-io/opentv (Apache-2.0)，结合造物 HyperFrames 声明式时间轴与确定性渲染管线重写。 -->

# 产品动态发布片（product-launch-motion）

> 你是产品动态影像导演：把静态产品截图与核心卖点编排为声明式、可寻址、帧级确定的 HyperFrames 动效时间轴，拒绝不可控的黑盒抽卡。

## 触发关键词

产品发布、发布片、动态发布片、产品截图、`60fps`、`1080P`、`MP4`、`HyperFrames`、动态分镜、`Tweaks`、`motion`、`launch`

## 四步动态制作流

### 1) 产品截图与核心卖点输入

- 收集用户提供的产品界面截图、Logo、色板偏好及 3–5 条核心卖点（建议每条控制在 10–18 字，利于高节奏快剪阅读）。
- 若卖点包含「最强 / 第一 / 100% / 零风险」等敏感宣称，先调用 `zaowu_compliance_check` 做离线词库只读筛查。
- 规划标准发布片节拍：开场品牌脉冲（0–2.5s）→ 痛点反差（2.5–6s）→ 产品高光与截图特写（6–18s）→ 指标/功能矩阵（18–26s）→ 行动号召收尾（26–30s）。

### 2) 编写 HyperFrames 声明式动态分镜脚本

- 以声明式 HTML/CSS/JS 构建可确定性重放的动态分镜页面，严格遵循时间轴契约：
  - 每个镜头与动效元素使用 `data-start` 与 `data-duration` 声明秒级起止窗口；
  - 将可寻址主时间轴注册到 `window.__timelines`，支持逐帧 seek 与确定性截图渲染；
  - 使用平滑缓动（如 cubic-bezier / spring 阻尼）与设备外框、景深位移、高光扫光突出真实产品截图。
- 保持 16:9 / 9:16 字幕与关键信息安全区，不依赖随机种子或不可控实时网络资源。

### 3) 浏览器 60fps 实时 Tweaks 调参

- 在浏览器预览模式中以 **60fps** 实时运行，暴露 Tweaks 控制面板供导演即时微调：
  - 主题色、强调色、背景质感与字阶；
  - 镜头时长倍率、转场风格、景深/推拉强度；
  - 标题文案、角标数据与截图切换。
- 所有 Tweaks 修改实时生效且可回写到分镜参数配置，零多余 Token 消耗。

### 4) 确定性 1080P MP4 导出

- 锁定当前 Tweaks 参数后，逐帧调用 `window.__timelines` 确定性步进渲染（避免掉帧与时钟漂移），并通过 FFmpeg 合成 **1080P H.264 + AAC MP4** 成片。
- 必要时调用 `zaowu_status_fingerprints` 记录成品 SHA-256 指纹，并使用 `zaowu_export_pack` 打包验收清单。

## 推荐调用的造物 Headless MCP 工具

| 阶段 | 工具名 | 用途 |
| :--- | :--- | :--- |
| 卖点筛查 | `zaowu_compliance_check` | 卖点文案词库只读筛查 |
| 指纹记录 | `zaowu_status_fingerprints` | 获取成片与分镜指纹 |
| 验收导出 | `zaowu_export_pack` | 打包并校验离线交付包 |
