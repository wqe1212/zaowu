<div align="center">

# ZaoWu (造物)

**Hand the workflow to ZaoWu. Keep the time for ideas.**

Local-first, open-source **White-Box Workflows × Code-Driven Motion & 3D Camera × 60fps Live Design Studio** · Apache-2.0 · Zero Subscription Tax

[简体中文](./README.md) · `English` · [Brand Philosophy](./docs/BRAND-PHILOSOPHY.md)

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-2C6E69.svg)](./LICENSE)
[![Release v0.0.08](https://img.shields.io/badge/Release-v0.0.08-d4a017.svg)](https://github.com/wqe1212/zaowu/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-18181B.svg)](https://github.com/wqe1212/zaowu/releases/latest)
[![MCP Ready](https://img.shields.io/badge/Native%20MCP-40%2B%20Tools-D9774F.svg)](./docs/mcp-setup.md)
[![UI-DRC Gate](https://img.shields.io/badge/UI--DRC-13%2F13%20Pass-2F8F62.svg)](./docs/audit/blackbox-qa-report.md)

[**10-Second Download**](#quick-download) · [Why ZaoWu](#why-zaowu) · [Screenshots](#screenshots) · [Core Loops](#core-loops) · [Extension Manifest](#extensions) · [Contributing](./CONTRIBUTING.md)

</div>

---

<a id="quick-download"></a>
## 10-Second Quick Download & Zero-Config Tryout

No sign-up, no mandatory API key on first launch, and 100% local-first on your machine:

| Platform | Recommended Build | Direct Download (v0.0.08) | Notes |
| --- | --- | --- | --- |
| **Windows (Recommended)** | **Portable (Zero Install)** | [**ZaoWu-0.0.8-x64-Portable.exe**](https://github.com/wqe1212/zaowu/releases/latest/download/ZaoWu-0.0.8-x64-Portable.exe) | Double-click to run, no registry writes |
| **Windows (Installer)** | **Setup (In-App Hot Update)** | [**ZaoWu-0.0.8-x64-Setup.exe**](https://github.com/wqe1212/zaowu/releases/latest/download/ZaoWu-0.0.8-x64-Setup.exe) | Creates shortcuts and supports one-click hot updates |
| **Windows (Zip Backup)** | Extracted Folder Archive | [ZaoWu-0.0.8-x64-PortableDir.zip](https://github.com/wqe1212/zaowu/releases/latest/download/ZaoWu-0.0.8-x64-PortableDir.zip) | Unzip and launch anywhere |
| **macOS (Apple Silicon)** | M1 / M2 / M3 / M4 | [ZaoWu-0.0.8-arm64.dmg](https://github.com/wqe1212/zaowu/releases/latest/download/ZaoWu-0.0.8-arm64.dmg) | Drag to Applications |
| **macOS (Intel)** | x64 | [ZaoWu-0.0.8-x64.dmg](https://github.com/wqe1212/zaowu/releases/latest/download/ZaoWu-0.0.8-x64.dmg) | Drag to Applications |
| **Linux** | x86_64 AppImage | [ZaoWu-0.0.8-x86_64.AppImage](https://github.com/wqe1212/zaowu/releases/latest/download/ZaoWu-0.0.8-x86_64.AppImage) | `chmod +x` and run directly |

> **3 Quick First-Launch Tips**
> 1. **Windows SmartScreen**: This open-source build does not yet carry a commercial EV code-signing certificate. If the blue SmartScreen prompt appears, click **More info -> Run anyway**. You can verify checksums against [`SHA256SUMS.txt`](https://github.com/wqe1212/zaowu/releases/latest/download/SHA256SUMS.txt).
> 2. **Try Without an API Key**: Open the **Design Studio** on first launch and run the built-in real Showcase Replay immediately—test point-and-edit, 6-axis zero-token live Tweaks, and multi-format export with zero setup.
> 3. **5-Second In-App Feedback**: Hit the **Feedback / Ideas** button in the sidebar footer, top bar, or any error card to open a pre-filled [GitHub Issue](https://github.com/wqe1212/zaowu/issues/new?template=01-bug-report.yml) (version, platform, and redacted diagnostics included), or copy the sanitized diagnostic summary offline. **Maintainer responds within 24 hours with hot updates.**

---

<a id="why-zaowu"></a>
## Why ZaoWu? Three Native Differentiators

Most AI creative suites either bury you in cluttered node cockpits or lock your projects behind cloud credits. **ZaoWu turns creative pipelines into transparent local assets while giving you full compute freedom**:

1. **Readable, Editable, Auditable White-Box Workflows (`.sop.json`) & Shot-Level Incremental Builds**
   Every workflow lives on your disk as plain-text, version-controllable `.sop.json`—built for both solo creators and auditable **Video CI/CD** pipelines. Editing one shot's prompt, narration, or framing **rebuilds only that shot without re-rendering the entire film**.
2. **Code-Driven Motion & 3D Camera × 60fps Live Interactive Design Studio in One Workbench**
   Eliminate wasted generative-video re-rolls with deterministic code-driven motion synthesis and a dual-view 3D camera blocking stage, seamlessly paired with a 60fps live design workbench supporting point-and-click element edits, zero-token live sliders, and multi-format handoff (HTML, PDF, editable PPTX, React + Tailwind, Vue 3, 1080p MP4).
3. **Local-First, Zero Subscription Tax, Bring Your Own Compute & Zero-Key Replay**
   Zero platform markup and zero cloud lock-in. Mix **your own API keys (BYOK)**, **local Ollama**, and **compliant local coding-agent CLIs (Claude Code / Codex / Antigravity)** freely—and explore the built-in Showcase Replay before entering a single key.

<a id="screenshots"></a>
## Real Desktop Screenshots

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs/audit/ui-gate/01-shell-1080-dark.png" alt="ZaoWu Calm Chat Stage" width="100%" /><br/>
      <sub><b>Chat-First Calm Stage</b> — Distraction-free AI IDE conversation with progressive disclosure and one-click feedback.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="./docs/audit/ui-gate/06-canvas-prompt-timeline-1080.png" alt="Infinite Canvas & Multi-track Timeline" width="100%" /><br/>
      <sub><b>Infinite Canvas × Multi-Track Timeline</b> — Atomic 25-card/57-edge storyboards, auto-probed model controls (4K / native audio / camera), shot-level incremental rebuilds.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs/audit/ui-gate/08-design-studio-1080.png" alt="Zero-Friction Design Studio" width="100%" /><br/>
      <sub><b>Zero-Friction Live Design Studio</b> — Prompt or paste a URL directly with sandboxed iframe streaming, point-and-edit, and 60fps motion.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="./docs/audit/ui-gate/03-settings-modelhub-1080.png" alt="Unified Model Hub" width="100%" /><br/>
      <sub><b>Multi-Protocol Model Hub</b> — Mix BYOK, local Ollama, and local CLI subscriptions with automatic capability detection.</sub>
    </td>
  </tr>
</table>

<a id="core-loops"></a>
## Two End-to-End Core Loops

1. **White-Box Film Director & 3D Camera Stage**:
   - Cinematic 6-element video prompt cards (`durationSec`, `shotSize`, `cameraMove`, `scenePrompt`, `moodPrompt`, `actionBeats`, `audioPrompt`).
   - Deterministic 3D blocking stage + shot-level incremental rebuilds so revising one shot never re-burns completed frames.
   - Automatic capability probing from `/v1/models` metadata + model family heuristics (4K/50fps/5–20s/native audio/camera control + custom JSON parameter passthrough), stall-aware streaming, and amnesia-free resume.
2. **Zero-Friction 60fps Live Design Studio**:
   - No forced setup gates; includes an explicitly labeled offline **Showcase Replay** for zero-key exploration of point-and-edit, 6-axis zero-token Tweaks, and exports.
   - 100% real LLM streaming + SSRF-safe URL context fetching + zero-inflation 5-axis design audit + honest error reporting with one-click redacted diagnostics and pre-filled issue reporting.
   - Exports standalone HTML, print-ready PDF spec, editable OpenXML PPTX, React + Tailwind, Vue 3, and 60fps declarative motion MP4.

<a id="extensions"></a>
## Declarative Extension Manifest v1 & Source Quick Start

All built-in skills (`skills/*/zaowu-extension.json`), white-box workflows (`workflows/*.sop.json`), and shareable recipes (`recipes/*.recipe.json`) run on one unified validator & loader (`shared/extension-manifest.cjs`, `electron/services/extension-registry.cjs`) with SemVer, slot requirements, permission scopes, and SHA-256 integrity checks.

```bash
# Run from source (Node.js 22+)
git clone https://github.com/wqe1212/zaowu.git
cd zaowu && npm install
npm run dev
```

## Verification Gates

```bash
npm run lint:ui-drc      # ESLint AST checks (zero native <select>, zero magic zIndex)
npm test                 # Unit + CommandBus/MCP E2E suites
npm run verify:ui-gate   # Headless offscreen Electron 13-scene UI-DRC + WCAG + DPI gate
npm run verify:blackbox  # Dual-role novice & adversarial black-box QA
```

---

## Acknowledgments & Inspirations

ZaoWu is released under the [Apache License 2.0](./LICENSE). We sincerely thank the following open-source projects, community specifications, and foundational libraries for the contracts, patterns, and ecosystem compatibility that inspired or support ZaoWu (full notices in [NOTICE](./NOTICE) and `third_party/licenses/`):

| Project | Author / Team | License | How ZaoWu References or Integrates It |
| --- | --- | --- | --- |
| [OpenDesign](https://github.com/nexu-io/open-design) | nexu-io | Apache-2.0 | Live Artifacts 4-tool contract schema (`create/list/update/refresh`), A1/A2/B layered design token validation & scoring, and DOM comment anchor serialization pattern |
| [OpenTV](https://github.com/nexu-io/opentv) | nexu-io | Apache-2.0 | Concurrent timeline media preflight (`batch=8`), zoom/snap/split/ripple timeline math and transient playhead model, plus declarative `SKILL.md` / `catalog.json` pattern (**no GPL-3.0 `yt-dlp` component is linked or bundled**) |
| [HyperFrames](https://github.com/heygen-com/hyperframes) | HeyGen (`heygen-com`) | Apache-2.0 | Declarative HTML/CSS motion composition contract (`data-start` / `data-duration` / `data-track-index`) and deterministic `window.__timelines[id]` registry (**Puppeteer and secondary Chromium runtimes are NOT bundled**) |
| [UI UX Pro Max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) | Next Level Builder | MIT | Reference and tested compatibility target for ZaoWu's open composite Skill loader (`SKILL.md` + `data/*.csv` + `references/*.md` + `scripts/`) with on-demand retrieval (**source is NOT bundled**; users import it locally on demand) |
| [awesome-design-md](https://github.com/VoltAgent/awesome-design-md) | VoltAgent | MIT | Ecosystem format compatibility for importing community `DESIGN.md` specifications in Design Studio |
| [Thesys OpenUI](https://github.com/thesysdev/openui) | Thesys (`thesysdev`) | MIT | No source code is copied or integrated; conceptually inspired by industry generative-UI explorations toward structured interactive choices inside chat streams |

We also thank the core open-source libraries powering the desktop app: [Electron](https://www.electronjs.org/) (MIT), [React](https://react.dev/) (MIT), [Vite](https://vite.dev/) (MIT), [Lucide](https://lucide.dev/) (ISC), [React Flow / @xyflow/react](https://reactflow.dev/) (MIT), [Radix UI](https://www.radix-ui.com/) (MIT), [three.js](https://threejs.org/) (MIT), [JSZip](https://stuk.github.io/jszip/) (MIT / GPL-3.0 dual-licensed, used under MIT), [ws](https://github.com/websockets/ws) (MIT), and [electron-updater](https://www.electron.build/) (MIT).

## License

Licensed under [Apache License 2.0](./LICENSE). See [NOTICE](./NOTICE) and `third_party/licenses/` for full third-party attribution texts.
