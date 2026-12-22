<div align="center">

# 造物 · ZaoWu

**把流程交还造物，把时间还给创意。**

开源、本地优先的多智能体影视导演与实时设计工作台 · Apache-2.0 · 零订阅抽成

`简体中文` · [English](./README.en.md) · [品牌哲学](./docs/BRAND-PHILOSOPHY.md) · [历史实测归档](./docs/audit/release-benchmarks-archive-v008.md)

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-2C6E69.svg)](./LICENSE)
[![Release v0.0.08](https://img.shields.io/badge/Release-v0.0.08-d4a017.svg)](https://github.com/wqe1212/zaowu/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-18181B.svg)](https://github.com/wqe1212/zaowu/releases/latest)
[![MCP Ready](https://img.shields.io/badge/Native%20MCP-40%2B%20Tools-D9774F.svg)](./docs/mcp-setup.md)
[![UI-DRC Gate](https://img.shields.io/badge/UI--DRC-13%2F13%20Pass-2F8F62.svg)](./docs/audit/blackbox-qa-report.md)

[**下载最新版桌面端**](https://github.com/wqe1212/zaowu/releases/latest) · [3 步快速上手](#quick-start) · [双核心闭环](#core-loops) · [扩展与配方协议](#extensions) · [参与贡献](./CONTRIBUTING.md)

</div>

---

## 为什么选择造物？

大多数 AI 创作工具要么把界面做成令人头大的「重型节点驾驶舱」，要么用封闭云端订阅与抽卡积分绑架创作者。**造物反其道而行之**：默认极简对话直驱，几分钟收束繁琐执行，所有流程与资产以明文白盒（`.sop.json` / `DESIGN.md` / `zaowu-extension.json`）留在你本地硬盘，兼顾独立创作者与企业级**白盒视频产线（Video CI/CD）**，支持 **BYOK 自由接模型** 与 **本机官方编程助手 CLI（Claude Code / Codex / Antigravity）合规直连**，零抽成、可随时迁移。

## 真实界面实拍（Super MVP）

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs/audit/ui-gate/01-shell-1080-dark.png" alt="造物极简对话主舞台" width="100%" /><br/>
      <sub><b>默认对话即一切</b> — 克制静音的 AI IDE 对话流，复杂面板按需展开。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="./docs/audit/ui-gate/06-canvas-prompt-timeline-1080.png" alt="无限画布与多轨时间线" width="100%" /><br/>
      <sub><b>无限画布 × 多轨时间线</b> — 25 卡 57 线原子建板、自动探测模型能力（含 LTX-2.5 / 4K）、单行紧凑多轨剪辑。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs/audit/ui-gate/08-design-studio-1080.png" alt="零门槛实时设计工作室" width="100%" /><br/>
      <sub><b>零门槛实时设计工作室</b> — 无需前置勾选 DESIGN.md，一句话或贴网址实时构建 Sandboxed iframe 活稿与 60fps 动效。</sub>
    </td>
    <td width="50%" valign="top">
      <img src="./docs/audit/ui-gate/03-settings-modelhub-1080.png" alt="统一模型与引擎中心" width="100%" /><br/>
      <sub><b>多协议模型中心</b> — 统一混搭 BYOK、本地 Ollama 与官方 CLI 订阅，自动识别 4K / 原生伴音 / 运镜能力。</sub>
    </td>
  </tr>
</table>

<a id="core-loops"></a>
## 两大打穿级核心闭环

### 闭环 A：垂直影视 / 短剧导演台
- **专业电影级六要素分镜提示词**：导演 Agent 写出的每一张视频分镜卡强制包含 **精确秒数、景别焦段、运镜轨迹、场景光影、情绪色调、按秒动作节拍与声景/对白提示**，充分释放新一代视频模型表现力。
- **自动能力探测 + 自定义参数面**：填入 `ltx2.5`、`doubao-seedance`、`kling`、`veo-3`、`nano-banana-pro` 或任意自定义模型，系统自动嗅探 `/v1/models` 元数据与模型族能力（4K、50fps、5–20s、首尾帧、原生伴音、运镜控制与自定义 JSON 参数），在无限画布直接展现可调。
- **工业级韧性**：角色三视图锁角 → 9 宫格构图门禁 → 一次性原子建板（25 卡 57 线支持完整 Undo/Redo）→ 跨小时流式活动续期（无 900s 强杀）→ 中断后说「继续执行」不失忆续跑 → 多轨时间线精剪与 1080P 成片交付。

### 闭环 B：零门槛实时设计工作室
- **开箱即用零前置**：进门直接说人话或贴参考网址即可开工，无需先勾选 `DESIGN.md`；尚未配 Key 也可一键打开「真实样例回放」提前体验点选改稿、6 维零 Token 微调滑块与多格式导出。
- **真实引擎、零波将金村**：100% 真实大模型流式生成 + 真实网页上下文抓取 + 真实五维设计评审，无模型或失败透明报错并附「一键复制脱敏诊断」。
- **无损工程交付**：Sandboxed `<iframe>` 无闪白实时渲染，支持局部点选改稿、Brand Kit 换肤、HyperFrames 60fps 动效，一键导出单文件 HTML / 打印级 PDF / 可编辑 OpenXML PPTX / React + Tailwind / Vue 3。

<a id="quick-start"></a>
## 3 步快速上手

### 方式 1：下载桌面端安装包（推荐）
1. 前往 [GitHub Releases](https://github.com/wqe1212/zaowu/releases/latest) 下载对应平台包（Windows 推荐 `Setup.exe` 或免安装 `PortableDir.zip`）。
2. **Windows 透明安全提示**：开源版本暂未购置商业 EV 代码签名证书，首次打开若弹出 SmartScreen 蓝屏，点「更多信息 → 仍要运行」即可。也可用 PowerShell 一行核对官方校验和：
   ```powershell
   Get-FileHash .\ZaoWu-*-Setup.exe -Algorithm SHA256
   ```
3. 打开后可先在「设计工作室」点击 **零密钥体验样例回放**，或在「设置 → AI 模型配置」一键启用本机已登录的 Claude Code / Codex / Antigravity CLI 或填入任意 API Key 立刻开干。

### 方式 2：开发者源码 3 行启动（Node.js 22+）
```bash
git clone https://github.com/wqe1212/zaowu.git
cd zaowu && npm install
npm run dev
```

<a id="extensions"></a>
## 面向生态的声明式扩展协议（Skills · SOPs · Recipes）

造物采用统一的 **Declarative Extension Manifest v1**（`shared/extension-manifest.cjs`），为未来社区 Skill 与云端热更 SOP 生态打牢零返工底座：
- `skills/*/zaowu-extension.json` — 4 套内置垂直导演 Skill（短剧导演 / 品牌全案 / 产品发布动效 / 白盒制片人）
- `workflows/*.sop.json` — 11 套明文可魔改白盒工作流
- `recipes/*.recipe.json` — 可带 SHA-256 完整性校验一键导出/导入复现的社区创作配方包
- `bin/zaowu-mcp.cjs` — 原生 MCP Server（40+ 工具，可被 Claude Code / Codex / Cursor 直接调度）

## 质量门禁与社区共建

本仓库内置四层自动化质检门禁，欢迎提交 PR 前本地自检：
```bash
npm run lint:ui-drc      # ESLint AST 门禁（0 原生 <select>、0 魔数 zIndex）
npm test                 # 全量单元测试 + 反波将金村 + CommandBus/MCP 真链路闭环
npm run verify:ui-gate   # 后台离屏 Electron 13 场景视觉/几何/WCAG/DPI 门禁
npm run verify:blackbox  # 双角色陌生人黑盒探索性验收
```

- 遇到任何卡点？点击软件内 **「复制脱敏诊断」**（自动抹除密钥与用户名路径）后直接 [提交 Bug 反馈](https://github.com/wqe1212/zaowu/issues/new?template=01-bug-report.yml)。
- 想贡献你的垂直导演 Skill、工作流或代码？查看 [贡献指南](./CONTRIBUTING.md) 与 [Good First Issues 清单](./docs/GOOD_FIRST_ISSUES.md)。

## 开源许可与致谢

本项目基于 [Apache License 2.0](./LICENSE) 开源。部分轻量契约与时间线/令牌模式精选改编自优秀 Apache-2.0 开源项目（OpenDesign、OpenTV、HyperFrames），完整归属与变更说明见 [NOTICE](./NOTICE) 与 `third_party/licenses/`。
