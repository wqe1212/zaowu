<div align="center">

# ZaoWu (造物)

**Own your content workflow as plain text. Reject one step without paying to rerun everything.**  
*Local-first, Apache-2.0 desktop studio for plain-text `.sop.json` expert workflows, DAG partial-reject review gates, and SHA-256 verifiable delivery packs.*

**v0.0.07** · Windows x64 · macOS (Apple Silicon & Intel) · Linux AppImage · Apache-2.0 · Local-First & BYOK

[**Download v0.0.07**](https://github.com/wqe1212/zaowu/releases/latest) · [简体中文](./README.md) · [9 Open `.sop.json` Templates](./workflows) · [Changelog](./CHANGELOG.md)

![ZaoWu v0.0.07 Demo: 3-Step Onboarding, Partial-Reject Impact Preview, and a Verifiable Delivery Pack](./docs/assets/zaowu-v0.0.07-en-demo.gif)

</div>

> **Not another infinite canvas wrapper.**  
> The canvas is just the visual tweaking layer. ZaoWu's core is **white-box expert workflow orchestration (`.sop.json`)**: plain-text production lines with human review gates (`requiresReview` + `edgeType: "reject"`). When a reviewer sends a step back, ZaoWu computes the exact downstream DAG impact—showing which nodes will rerun and which parallel or locked nodes will be reused with zero duplicate API billing.

**Honest caveats before you download:**
- **Three platforms, all unsigned**: Windows x64 (Setup & Portable), macOS Apple Silicon & Intel `.dmg`, Linux x64 AppImage. No paid code-signing certificate yet.
- **First-launch prompts are expected**: Windows SmartScreen → *More info → Run anyway*. macOS → right-click the app → *Open*, or run `xattr -cr "/Applications/造物 ZaoWu.app"` once. Linux → `chmod +x ZaoWu-*.AppImage && ./ZaoWu-*.AppImage`.
- **100% BYOK**: no bundled cloud credits. Works with OpenAI-compatible APIs, Anthropic, Gemini, DashScope, or local Ollama. It includes a zero-key Demo Delivery Pack (documents only, no video) so you can inspect the workflow loop; a real film needs your own model or key.

### Downloads

| Platform | File | First-run note |
| :--- | :--- | :--- |
| Windows x64 | `ZaoWu-0.0.7-x64-Setup.exe` / `ZaoWu-0.0.7-x64-Portable.exe` | SmartScreen: *More info → Run anyway* |
| macOS Apple Silicon | `ZaoWu-0.0.7-arm64.dmg` | Unsigned: right-click → *Open*, or `xattr -cr "/Applications/造物 ZaoWu.app"` |
| macOS Intel | `ZaoWu-0.0.7-x64.dmg` | Same as above |
| Linux x64 | `ZaoWu-0.0.7-x86_64.AppImage` | `chmod +x` then run |

Every release also ships `SHA256SUMS.txt`; verify downloads before running them.

### Three moments you can verify yourself

**1. No API key, yet the whole pipeline still runs**

![ZaoWu 3-step onboarding: probe, load a template, generate the demo pack](./docs/assets/en-01-onboarding.png)

The first-run wizard only probes `127.0.0.1:11434` and locally saved keys, with a hard 3-second timeout. It never reads key contents, never writes them to disk, and makes no outbound request. With no model configured, Path B produces a document-only demo delivery pack (no video) clearly marked `Demo Data`, so you can inspect the workflow and delivery structure; a real film needs your own model or key, and the demo never pretends to be an AI cut.

**2. The bill is calculated before a step is sent back**

![ZaoWu review gate: live "will rerun" and "will reuse" columns](./docs/assets/en-03-partial-reject.png)

Clicking "reject to upstream" first expands the impact set: the left column lists nodes that **will rerun and call the model**, the right column lists nodes that **will be reused with no duplicate billing**. Parallel branches with no dependency on the rejection target, plus locked nodes with valid output, are skipped instead of being regenerated.

**3. The deliverable is not a video; it is a verifiable pack**

![ZaoWu delivery pack: export path, file count, SHA-256, and acceptance report](./docs/assets/en-04-delivery-pack.png)

One click exports the delivery pack: the plain-text `.sop.json`, `review-log.json/csv`, `cost-report.csv`, a `checksums.txt` (SHA-256), and `acceptance-report.html`. When price data is missing the cost table stays empty instead of inventing numbers; demo samples are marked `Demo Data`, and an empty review log is never reported as "accepted".

![ZaoWu English acceptance report: project, review verdict, cost and checksum table](./docs/assets/en-05-acceptance-report.png)

> **Early testing**: [Report a bug](https://github.com/wqe1212/zaowu/issues/new?template=01-bug-report.yml) · [Share UX feedback](https://github.com/wqe1212/zaowu/issues/new?template=02-ux-feedback.yml) · [Discussion #1](https://github.com/wqe1212/zaowu/discussions/1) · [Provider test call #3](https://github.com/wqe1212/zaowu/issues/3)

---

## 1. First-Principle Product Philosophy

Most AI creative tools today compete for screen time by piling up cockpit-style UIs and locked-in, hard-to-migrate node graphs.

**ZaoWu takes the opposite stance.** Built around one non-negotiable design charter ([Brand Positioning & Product Philosophy](./docs/BRAND-PHILOSOPHY.md)):

> **Great creative software should never try to trap your attention—it should compress repetitive execution into minutes so you can leave the tool sooner and return to ideas, taste, and craft.**

1. **Anti-Attention Hijacking**: Launch straight into a calm, conversation-first **ZaoWu Agent** workspace. Power-user surfaces (Expert Canvas, Infinite Canvas & 3D Stage, 12-page Settings) stay tucked away until needed.
2. **Anti-Workflow Lock-in**: Every pipeline is stored as readable, portable plain-text `.sop.json` in `workflows/`. Create, patch, version, export, and share workflows across teams without vendor lock-in.
3. **Empower Pros, Absorb the Toil**: We never strip away pro-grade control—you keep node-level prompt editing, human review gates with rejection loops, shot-level redo, visual card comparison, a dual-view 3D camera stage, batch queues, and private team sync. Yet ZaoWu's Agent absorbs the mechanical setup, context digestion, and wiring so creators focus on creative judgment.

### How ZaoWu Compares

| Dimension | Conventional Heavy AI / Node Tools | ZaoWu |
| :--- | :--- | :--- |
| **Default Flow** | Dense parameter cockpits that demand upfront setup | Conversation-first workspace; ship deliverables in minutes, unfold pro views on demand |
| **Power-User Workload** | Manual ingestion, manual wiring, repetitive parameter entry | Full pro-level precision retained, while the Agent handles 80% of scaffolding and incremental patching |
| **Workflow Portability** | Proprietary or opaque graphs that are painful to migrate | Transparent `.sop.json` workflows; editable in UI or via chat, with human review & `reject` loops |
| **Model & Render Cost** | Locked into costly video APIs or single hosted vendors | Bring your own multi-protocol gateway or local Ollama; built-in HTML5/SVG code-motion + local FFmpeg 1080p renderer |
| **Privacy & Keys** | Cloud-hosted credentials and project files by default | Local-first desktop app with OS-level Electron `safeStorage` encryption and optional self-hosted sync server |

---

## 2. Three Integrated Workspaces

Switch seamlessly across three workspaces from the frameless top bar while sharing projects, sharded conversation history, and generated artifacts:

### 1. ZaoWu Agent (Default Home · Three-Column AI Creative IDE)
- **AI IDE Task Board & Zero-Spinner Convergence**: Pinned expandable Task checklist, unified transparent tool-call timeline with live command output tails, `Ask / Plan / Agent` mode switching, separated `/` commands and `@` mentions, and deterministic state convergence on abort or failure with zero stuck spinners.
- **Strict Multi-Session Isolation & Sharded History**: Each `chatSessionId` runs with isolated streaming state, its own workspace folder (`outputs/session-<id>/`), and 50-message sharded storage without arbitrary truncation.
- **Native Function Calling & ACP Bridge**: ~30 built-in tools plus ACP external coding-agent integration, covering structured planning, full-source context ingestion (drag-and-drop documents, folders, `Ctrl+V` images, FFmpeg video keyframe extraction, web/GitHub/Feishu links), SOP generation/patching, infinite canvas orchestration, and 1080p rendering.
- **Bilingual UI & Free Local Offline Thought Translation**: Full Simplified Chinese / English UI switching plus built-in **Mozilla Firefox Bergamot Translator (WASM)** for translating English model reasoning into Chinese completely offline—on-demand ~36 MB SHA-256 verified pack, **zero extra installer size, zero API token cost, never rate-limited**.

![ZaoWu settings: follow system / 中文 / English, with the full English workflow UI](./docs/assets/en-02-home.png)

### 2. Expert Canvas (White-Box SOP Orchestration & Closed-Loop Review)
- **Glass Box Film Cards**: Built on `@xyflow/react`, each node exposes its role, live status, visual/text preview, inline system-prompt editing, localized node re-run, shot-level redo, and locked-node protection during incremental patches (`sop-patch.cjs`).
- **Closed-Loop Rejection Routing**: Attach human review gates (`requiresReview`) and `edgeType: "reject"` return edges so rejected stages loop cleanly back to specific upstream nodes for revision.
- **Dual Views & Batch Output**: Directors design and tune pipelines on the Expert Canvas; teammates switch to **Employee SOP Form Mode** (`EmployeeFormView`) to trigger standardized production with minimal inputs, backed by a **Batch Queue** and GitHub-backed SOP Marketplace.

![ZaoWu Expert Canvas in English: localized node titles, roles and review gates](./docs/assets/en-08-expert-canvas.png)

### 3. Infinite Canvas & 3D Stage (Visual Exploration & Camera Previz)
- **Unbounded Visual Board & One-Click Downloads**: Connect reference imagery, notes, visual draws, video shots, and audio freely—drill in from the Expert Canvas and sync approved assets back. **Right-click any card (or use the floating toolbar, 50%–300% zoomable fullscreen lightbox, or assets drawer) to Download File or Show in Folder** across image, video, audio, and text cards. Exports accept local artifacts, embedded `data:` URIs, and controlled `http/https` sources, guarded by workspace allowlists, magic-byte validation, size caps, and atomic `.part` writes, with bilingual success / cancel / failure feedback.
- **Billing Safety, Long-Queue Recovery & Concurrency Queues (v0.0.03)**: Isolates paid POST submissions from read-only polling with `Idempotency-Key` protection; persists long queues as `remote_pending` to resume automatically after cold restarts; enforces per-provider concurrency limits; and fails fast without retries on hard errors (`401/402/403/413` and content-policy rejections).
- **Dual-View 3D Director Stage (Three.js)**: Sketch camera tracks and keyframes on a 2D top-down stage on the left while adjusting live 3D cameras, actors/props, and lighting on the right, then export start/end keyframes and 3D camera previz videos.

---

## 3. Architecture Overview

```mermaid
flowchart TB
  subgraph Renderer["Renderer Layer (src/ · React 19 + Vite 8 + Offline Design Tokens)"]
    A1["ZaoWu Agent Three-Column IDE"]
    A2["Expert Canvas (@xyflow/react) & Employee Form"]
    A3["Infinite Canvas & Dual-View 3D Stage (Three.js)"]
    A4["12-Page Settings, Layout Cube & Batch Queue"]
  end

  subgraph Bridge["Security Boundary (electron/preload.cjs + electron/ipc/)"]
    B1["Whitelisted IPC & Unified Command Bus (shared/command-registry.cjs)"]
  end

  subgraph Main["Electron Main Process Services (electron/services/)"]
    C1["Agent Orchestrator & Tooling<br/>(agent-orchestrator / agent-tools)"]
    C2["Closed-Loop Workflow & Batch Engine<br/>(workflow-runner / batch-runner / sop-patch)"]
    C3["Multi-Protocol Model Hub<br/>(model-hub / llm-client / cli & web bridge)"]
    C4["Media Rendering & Context Ingestion<br/>(text-creative-engine / media-gen / ffmpeg-composer / context-ingest)"]
    C5["Sharded Persistence & OS Key Vault<br/>(project-store / session-store / config-store safeStorage)"]
  end

  subgraph Assets["Portable Workflows & Private Sync"]
    D1["workflows/*.sop.json<br/>(9 Built-in Open Workflows)"]
    D2["zaowu-server/<br/>(Node.js / Docker Self-Hosted Collab Server)"]
  end

  Renderer <--> Bridge <--> Main
  Main <--> D1
  Main <--> D2
```

---

## 4. Built-in Open Workflows (`workflows/`)

All 8 production workflows ship as readable `.sop.json` templates—free, uncrippled, and ready to customize or redistribute:

| Workflow File | Category | Nodes | Description |
| :--- | :---: | :---: | :--- |
| [brand-story-launch.sop.json](./workflows/brand-story-launch.sop.json) | Brand | 7 | Brand story & product launch film: value extraction, 3-act script, human review/reject loop, visual direction, and 1080p assembly |
| [campaign-review.sop.json](./workflows/campaign-review.sop.json) | Analytics | 4 | Text-only campaign post-mortem: ingests performance CSVs & asset lists to output attribution insights and next-round test matrices |
| [direct-assets-to-film.sop.json](./workflows/direct-assets-to-film.sop.json) | Direct-to-Film | 7 | For experienced editors/directors: bring existing scripts, footage/stills, and performance data straight to storyboard review and 1080p cut |
| [ecommerce-ad-variants.sop.json](./workflows/ecommerce-ad-variants.sop.json) | E-Commerce | 7 | Multi-hook ad creative variation pipeline across 5 opening-hook archetypes, ready for vertical batch rendering |
| [ecommerce-data-script.sop.json](./workflows/ecommerce-data-script.sop.json) | E-Commerce | 5 | Data-driven product film fueled by real review or ad-table pain points with review/reject checkpoint |
| [emotion-short-30s.sop.json](./workflows/emotion-short-30s.sop.json) | Emotion Short | 8 | 30-second restrained three-act short with subtle everyday openings, emotional turn, and dual review loops (Ollama-ready) |
| [product-launch-ad-loop.sop.json](./workflows/product-launch-ad-loop.sop.json) | Ads & Media Buying | 10 | Product launch dual loop: three-source research -> strategy/storyboard -> human review -> HTML/SVG and 3D white-model shots -> free TTS -> 1080p cut -> local ad-lab pull -> diagnosis -> human approval -> write-back |
| [short-drama-industrial.sop.json](./workflows/short-drama-industrial.sop.json) | Short Drama | 10 | Full 10-stage short-drama pipeline: script -> bible (review) -> characters & lookbook (review) -> scenes -> storyboard (review/reject) -> shot stills -> shot videos -> voice/subtitles -> 1080p cut |
| [short-drama-pilot.sop.json](./workflows/short-drama-pilot.sop.json) | Short Drama | 6 | High-retention vertical pilot episode: 3-second conflict hook, twist review gate, character-consistent frames, and narrated cut |

---

## 5. Key Engineering Capabilities & Security Guardrails

- **Multi-Protocol Model Hub**: Supports `OpenAI Chat`, `OpenAI Responses`, `Anthropic Messages`, `Google Gemini`, Alibaba `DashScope`, local `Ollama`, and major gateways (OneAPI/NewAPI, Volcengine Ark, SiliconFlow, DeepSeek) with custom paths and JSON headers. Split workloads across a primary planner (`llm`), a lightweight summary worker (`workerLlm`), and optional image/video/audio slots to keep token spend lean.
- **Zero-Video-API 1080p Rendering**: Even without external video generation APIs, `text-creative-engine` pairs LLM-authored frame-stepped HTML5/SVG motion with headless Chromium and auto-detected local FFmpeg (`ffmpeg-finder` / `ffmpeg-composer`) to render crisp 1080p MP4s, high-res PNG posters, and automated scrolling website demo captures (`record_web_video`).
- **12-Page Settings Center & Hot Extensions**: Configure general prefs, offline light/dark themes, Layout Cube widgets, Model Hub, Agent behavior, global Creator Rules, local hot-loadable extensions (`magic_widget` / `agent_skill` / `ingest_adapter` / `render_skill`), Feishu/web integrations, shortcuts, team collaboration, and advanced flags.
- **Self-Hosted Team Collaboration (`zaowu-server`)**: Shares a 100% isomorphic real-time protocol with desktop LAN host mode for custom team roles, shared SOP publishing, review task dispatch, and media/CSV asset sync.
- **Local-First Security & Risk Guardrails**:
  - API keys and integration secrets are encrypted via Electron `safeStorage` (plaintext persistence is rejected when OS encryption is unavailable; error traces are automatically redacted);
  - Read-only shell command allowlist blocks chaining/redirection injection; workspace writes enforce sandbox boundary checks;
  - Three authorization policies: `auto` (default—safe reads auto-run, writes/shell/paid generation ask first), `ask`, and `allow_all` (critical commands always require approval).
- **Strict Automated Design Gates**: Ships offline `Inter` and `Geist Mono` fonts with zero external font requests; `test/m1-security-design.test.cjs` enforces tokenized colors (zero hardcoded Hex/RGB in UI source) and zero decorative emojis across `src/`, `electron/`, `shared/`, and `workflows/`, backed by a repo-wide React Hooks order gate.

---

## 6. Getting Started

### Prerequisites
- **OS**: Windows 10/11 x64, macOS 12+ (Apple Silicon or Intel), or Linux x64 (AppImage)
- **Runtime**: Node.js `20+` (`22` or `24` recommended)
- **Optional**: Local `FFmpeg` (auto-discovered on PATH / common locations for video keyframe extraction and 1080p composition)

### 1. Local Development & Tests

```bash
git clone https://github.com/wqe1212/zaowu.git
cd zaowu

npm install
npm test        # Run all automated tests, including billing-safety, security & design gates
npm run dev     # Launch Vite renderer + Electron desktop window
```

> Note: Core capabilities (OS key encryption, local file ingestion, FFmpeg composition, headless frame rendering) depend on the Electron main process. Always run ZaoWu via `npm run dev` or a packaged desktop build rather than opening the Vite URL directly in a browser.

### 2. Packaging for Desktop

```bash
# Build renderer bundle
npm run build

# Build unpacked desktop directory (release/win-unpacked/造物 ZaoWu.exe)
npm run pack:dir

# Fast local preview build (skips executable signature editing)
npm run pack:preview

# Build Windows NSIS installer and portable executable
npm run pack:win

# Build macOS .dmg (x64 + arm64) and Linux AppImage
npm run pack:mac
npm run pack:linux
```

> **Unsigned build note**: Windows SmartScreen will prompt on first launch (click **More info → Run anyway**). On macOS, right-click the app → **Open**, or run `xattr -cr /Applications/ZaoWu.app` once. On Linux, `chmod +x` the AppImage before running it. Verify file integrity against the accompanying `SHA256SUMS.txt`.

### 3. Self-Hosted Team Sync Server (Optional)

See [zaowu-server/README.md](./zaowu-server/README.md):

```bash
cd zaowu-server
npm install --omit=dev
ZAOWU_ROOM_CODE=YOUR-SECRET PORT=19620 npm start
```

Or deploy via Docker Compose:

```bash
cd zaowu-server
docker compose up -d
```

---

## 7. Repository Layout & Documentation

```text
zaowu/
├─ docs/
│  ├─ assets/                 # README demo GIF & clean desktop UI screenshots
│  ├─ BRAND-PHILOSOPHY.md     # First-principle brand positioning & product philosophy charter
│  ├─ user-manual.md          # Complete user guide (Chinese)
│  ├─ commands-reference.md   # Command bus, Agent tool risk tiers & sharded storage spec
│  └─ upgrade-roadmap.md      # Architecture & optimization roadmap
├─ electron/                  # Electron main process, IPC channels & core backend services
├─ shared/                    # Shared schemas, SOP patcher, command registry & presets
├─ src/                       # React 19 desktop studio, dual canvases, 3D stage & 12-page settings
├─ workflows/                 # 9 built-in plain-text .sop.json workflows
├─ zaowu-server/              # Optional self-hosted team sync server (Node.js / Docker)
├─ test/                      # 277 automated node:test cases covering security, design gates & runtime
├─ scripts/                   # Dev launcher, post-pack hooks & desktop smoke tests
├─ AGENTS.md                  # Global product philosophy & engineering standards for AI agents
├─ GEMINI.md                  # Primary workspace rules auto-loaded by Antigravity / Gemini
├─ README.md                  # Simplified Chinese README
├─ README.en.md               # English README
└─ LICENSE                    # Apache License 2.0
```

---

## 8. License

Licensed under the [Apache License 2.0](./LICENSE). Free for personal, open-source, and commercial use, modification, and redistribution.
