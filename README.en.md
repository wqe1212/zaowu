<div align="center">

# ZaoWu (造物)

**Hand the workflow to ZaoWu. Keep the time for ideas.**

Local-first, open-source multi-agent AI Film Director & Real-Time Design Studio · Apache-2.0 · Zero Subscription Tax

[简体中文](./README.md) · `English` · [Brand Philosophy](./docs/BRAND-PHILOSOPHY.md)

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-2C6E69.svg)](./LICENSE)
[![Release v0.0.08](https://img.shields.io/badge/Release-v0.0.08-d4a017.svg)](https://github.com/wqe1212/zaowu/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-18181B.svg)](https://github.com/wqe1212/zaowu/releases/latest)
[![MCP Ready](https://img.shields.io/badge/Native%20MCP-40%2B%20Tools-D9774F.svg)](./docs/mcp-setup.md)
[![UI-DRC Gate](https://img.shields.io/badge/UI--DRC-13%2F13%20Pass-2F8F62.svg)](./docs/audit/blackbox-qa-report.md)

[**Download Latest**](https://github.com/wqe1212/zaowu/releases/latest) · [Quick Start](#quick-start) · [Core Loops](#core-loops) · [Extension Manifest](#extensions) · [Contributing](./CONTRIBUTING.md)

</div>

---

## Why ZaoWu?

Most AI creative suites either bury you in cluttered node cockpits or lock your projects behind cloud credits. **ZaoWu takes the opposite stance**: a calm, chat-first AI IDE desktop workspace that finishes complex creative production in minutes while keeping every workflow (`.sop.json`), brand kit (`DESIGN.md`), and extension manifest (`zaowu-extension.json`) plain-text and portable on your machine. Bring your own keys (BYOK), local Ollama, or compliant local coding-agent CLIs (Claude Code / Codex / Antigravity) with zero platform markup.

## Real Desktop Screenshots

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs/audit/ui-gate/01-shell-1080-dark.png" alt="ZaoWu Calm Chat Stage" width="100%" /><br/>
      <sub><b>Chat-First Calm Stage</b> — Distraction-free AI IDE conversation with progressive disclosure.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="./docs/audit/ui-gate/06-canvas-prompt-timeline-1080.png" alt="Infinite Canvas & Multi-track Timeline" width="100%" /><br/>
      <sub><b>Infinite Canvas × Multi-Track Timeline</b> — Atomic 25-card/57-edge storyboards, auto-probed model controls (LTX-2.5 / 4K), compact single-row timeline.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./docs/audit/ui-gate/08-design-studio-1080.png" alt="Zero-Friction Design Studio" width="100%" /><br/>
      <sub><b>Zero-Friction Live Design Studio</b> — Prompt or paste a URL directly (no mandatory DESIGN.md gate) with sandboxed iframe streaming and 60fps motion.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="./docs/audit/ui-gate/03-settings-modelhub-1080.png" alt="Unified Model Hub" width="100%" /><br/>
      <sub><b>Multi-Protocol Model Hub</b> — Mix BYOK, local Ollama, and local CLI subscriptions with automatic capability detection.</sub>
    </td>
  </tr>
</table>

<a id="core-loops"></a>
## Two End-to-End Core Loops

1. **Vertical Short-Drama & Film Director**:
   - Cinematic 6-element video prompt cards (`durationSec`, `shotSize`, `cameraMove`, `scenePrompt`, `moodPrompt`, `actionBeats`, `audioPrompt`).
   - Automatic capability probing from `/v1/models` metadata + model family heuristics (full LTX-2.5 4K/50fps/5–20s/native audio/camera control + custom JSON parameter passthrough).
   - Character turnaround locks → 9-grid previs gate → atomic CommandBus storyboard transactions (full Undo/Redo) → stall-aware streaming (no 900s hard kill) → amnesia-free resume → multi-track timeline & 1080p MP4 export.
2. **Zero-Friction Live Design Studio**:
   - No forced setup gates; includes an explicitly labeled offline **Showcase Replay** for zero-key exploration of point-and-edit, 6-axis zero-token Tweaks, and exports.
   - 100% real LLM streaming + SSRF-safe URL context fetching + zero-inflation 5-axis design audit + honest error reporting with one-click redacted diagnostics.
   - Exports standalone HTML, print-ready PDF spec, editable OpenXML PPTX, React + Tailwind, Vue 3, and 60fps HyperFrames motion.

<a id="quick-start"></a>
## Quick Start

```bash
git clone https://github.com/wqe1212/zaowu.git
cd zaowu && npm install
npm run dev
```

Or download prebuilt binaries from [GitHub Releases](https://github.com/wqe1212/zaowu/releases/latest).

<a id="extensions"></a>
## Declarative Extension Manifest v1

All built-in skills (`skills/*/zaowu-extension.json`), white-box workflows (`workflows/*.sop.json`), and shareable recipes (`recipes/*.recipe.json`) run on one unified validator & loader (`shared/extension-manifest.cjs`, `electron/services/extension-registry.cjs`) with SemVer, slot requirements, permission scopes, and SHA-256 integrity checks.

## Verification Gates

```bash
npm run lint:ui-drc      # ESLint AST checks (zero native <select>, zero magic zIndex)
npm test                 # Unit + anti-Potemkin + CommandBus/MCP E2E suites
npm run verify:ui-gate   # Headless offscreen Electron 13-scene UI-DRC + WCAG + DPI gate
npm run verify:blackbox  # Dual-role novice & adversarial black-box QA
```

## License & Attributions

Licensed under [Apache-2.0](./LICENSE). Selective Apache-2.0 adaptations and attributions (OpenDesign, OpenTV, HyperFrames) are documented in [NOTICE](./NOTICE) and `third_party/licenses/`.
