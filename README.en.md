<div align="center">

# ZaoWu

**Your content workflow as a readable JSON file. Reject one step without rerunning the rest.**

Open-source desktop studio for Windows, macOS, and Linux. Planning, scripting, storyboarding, review, and rendering live in plain-text `.sop.json`. The canvas is for seeing the whole picture and tweaking shots; models and keys stay yours.

[**Download v0.0.08**](https://github.com/wqe1212/zaowu/releases/latest) · [Watch the 12s cut](./docs/assets/zaowu-real-run-1080p.mp4) · [9 workflows](./workflows) · [简体中文](./README.md)

[![A real 12-second 1080p cut rendered locally: three-act script, storyboard, voice, and compose, with no video-generation model](./docs/assets/zaowu-real-run-poster-en.png)](./docs/assets/zaowu-real-run-1080p.mp4)

`51 s` end to end · `1920×1080` H.264 + AAC · `11.68 s` · `Qwen/Qwen3.5-35B-A3B` on ModelScope's free cloud tier + local FFmpeg compose · no video-generation model

</div>

**Is this for you?**

- You already have a model or API key (OpenAI-compatible, Anthropic, Gemini, DashScope, or local Ollama) and want AI to follow a fixed workflow instead of rolling the dice every time.
- You owe a client or a manager more than a video: the workflow file, the review log, the cost table, and a checksum list.
- You can live with an unsigned open-source desktop app. The Windows portable build is ~107 MB and triggers SmartScreen on first launch.

**Three steps**

1. Download the Windows portable build and double-click it. On first launch, choose *More info → Run anyway*.
2. Add a model key, or start local Ollama; if FFmpeg is missing, use the one-click official static FFmpeg download and verification in the first-run wizard or Settings → Model Hub (no system PATH or registry changes), or keep your own path or existing install.
3. Click "Run my first cut" and wait 2–3 minutes for a 1080p MP4 with audio.

No key yet? The first launch and workspace entry open a one-screen gallery of six commercial scenes. E-commerce launch, knowledge talking-head and micro-drama storyboard scenes draw your brand, spec, numbers, roles and lines into dynamic 1080p layout frames (built-in layout rendering, not live AI painting), with a gentle 1080p push-in, dual voices and shot/reverse-shot blocking for drama, single-shot local redo and an offline acceptance pack. Training, article-to-video and 3D stage are preview layouts with dedicated illustrative frames. Narration and film are composed locally on this PC in about 1–2 minutes depending on the machine and voice length. The classic zero-key mode still generates a document-only demo pack with no video and never pretends to be a finished cut.

> The 51 s number comes from an isolated local run on 2026-12-14: Windows v0.0.08 build, fresh user data, Qwen/Qwen3.5-35B-A3B on a ModelScope free cloud tier, local speech and local FFmpeg (frames are local storyboard placeholders, with no video-generation model). The free tier is not guaranteed; your own model or key works too, and render time depends on model speed.

> Unsigned, local-first, BYOK. No bundled cloud credits, no cloud sync. Builds exist for all three platforms; Windows has the most real-machine testing, macOS and Linux are not yet fully verified on real hardware.

---

## 1. How this 12-second cut was produced

**Not another infinite canvas wrapper.** The canvas is just the visual tweaking layer. ZaoWu's core is **white-box expert workflow orchestration (`.sop.json`)**: plain-text production lines with human review gates (`requiresReview` + `edgeType: "reject"`).

The cut above runs [emotion-short-30s.sop.json](./workflows/emotion-short-30s.sop.json): 8 nodes chained together, pausing twice for human review (three-act script and shot list), then generating voiceover and composing a 1080p MP4 locally with FFmpeg.

![ZaoWu 3-step onboarding: probe, load a template, generate the demo pack](./docs/assets/en-01-onboarding.png)

The first-run wizard only probes `127.0.0.1:11434` and locally saved keys, with a hard 3-second timeout. It never reads key contents, never writes them to disk, and makes no outbound request. When FFmpeg or a text model is missing, the pre-run gate blocks real composition up front and points to the document-only demo pack (`Demo Data`, no video). When FFmpeg is missing, the wizard and Settings → Model Hub also offer a one-click download of an official static FFmpeg build (trusted source shown, live progress, cancel, official SHA-256 check, ZIP path-traversal guard, only `ffmpeg.exe` and `ffprobe.exe` extracted into the app's private folder, no system PATH or registry changes), then auto-fill the path and turn the gate green without a restart; manual path selection and existing local installs still work.

---

## 2. The bill is calculated before a step is sent back

Every review gate supports explicit `edgeType: "reject"` return edges:

```json
{ "id": "e_reject_script", "source": "n3b_review", "target": "n3_director", "label": "Rewrite 3-act script", "edgeType": "reject", "maxRetries": 2 }
```

Before confirming a rejection, ZaoWu runs a shared DAG impact calculator (`shared/reject-impact.cjs`) and displays two live columns: nodes that **will rerun and call the model**, and parallel or locked nodes that **will be reused with zero duplicate billing**.

![ZaoWu review gate: live "will rerun" and "will reuse" columns](./docs/assets/en-03-partial-reject.png)

---

## 3. The deliverable is not a video; it is a verifiable pack

One click exports a self-contained `.delivery.zip` verifiable offline without ZaoWu installed:

- `sop/`: the exact plain-text `.sop.json` snapshot ready for Git and team reuse;
- `review-log.json` / `review-log.csv`: review checkpoints, rejection notes, retry counts, and output hashes;
- `cost-report.csv`: cost table (left blank when pricing is unavailable—never fabricated);
- `checksums.txt`: SHA-256 digests for every file;
- `acceptance-report.html`: printable offline acceptance report (never marks an empty review log as accepted).

![ZaoWu delivery pack: export path, file count, SHA-256, and acceptance report](./docs/assets/en-04-delivery-pack.png)

![ZaoWu English acceptance report: project, review verdict, cost and checksum table](./docs/assets/en-05-acceptance-report.png)

> **Early testing**: [Report a bug](https://github.com/wqe1212/zaowu/issues/new?template=01-bug-report.yml) · [Share UX feedback](https://github.com/wqe1212/zaowu/issues/new?template=02-ux-feedback.yml) · [Discussion #1](https://github.com/wqe1212/zaowu/discussions/1) · [Provider test call #3](https://github.com/wqe1212/zaowu/issues/3) · [Changelog](./CHANGELOG.md)

---

## 4. How ZaoWu compares

| Focus | Cloud Generators / Low-Level Node Graphs | ZaoWu (Apache-2.0) |
| :--- | :--- | :--- |
| **Workflow ownership** | Opaque cloud sessions or raw model-op graphs hard to hand off | **Plain-text `.sop.json`**—versioned in Git, portable across teams |
| **Human review & reject** | Full reruns that re-bill unrelated parallel branches | **Built-in review gates + DAG impact preview** before rerunning |
| **Delivery & keys** | Single video export tied to platform credits | **100% BYOK + OS key encryption**, verifiable delivery zip with SHA-256 |

---

## 5. Downloads & first-run notes

| Platform | File | First-run note |
| :--- | :--- | :--- |
| Windows x64 | `ZaoWu-0.0.8-x64-Setup.exe` / `ZaoWu-0.0.8-x64-Portable.exe` | SmartScreen: *More info → Run anyway* (most tested) |
| macOS Apple Silicon | `ZaoWu-0.0.8-arm64.dmg` | Unsigned: right-click → *Open*, or `xattr -cr "/Applications/造物 ZaoWu.app"` (not yet full-flow verified on hardware) |
| macOS Intel | `ZaoWu-0.0.8-x64.dmg` | Same as above |
| Linux x64 | `ZaoWu-0.0.8-x86_64.AppImage` | `chmod +x` then run (not yet full-flow verified on hardware) |

Every release ships `SHA256SUMS.txt`; verify downloads before running them.

---

## 6. Getting started (pick your path)

- **A. Just inspect the structure (zero key)**: Open ZaoWu → run the 3-step wizard → click *Generate demo pack* for a document-only `Demo Data` delivery zip (no video).
- **B. Render a real narrated cut**: Configure any text model (local Ollama or an API key); if FFmpeg is missing, use *Download and verify official static FFmpeg* in the first-run wizard or Settings → Model Hub (installs into the app's private folder and turns the gate green without a restart; manual `ffmpeg.exe` path, system PATH and existing local installs remain supported, with no system PATH or registry changes) → click *Run my first cut*.
- **C. Customize workflows or run from source**: Edit any file in `workflows/*.sop.json` or run locally:

```bash
git clone https://github.com/wqe1212/zaowu.git
cd zaowu

npm install
npm test        # 447 automated tests (446 passing / 0 failing / 1 skipped), incl. security, billing & design gates
npm run dev     # Launch Vite renderer + Electron desktop window
```

```bash
npm run build        # Build renderer bundle
npm run pack:dir     # Build unpacked Windows directory
npm run pack:win     # Build Windows NSIS Setup + Portable executable
npm run pack:mac     # Build macOS .dmg (x64 + arm64)
npm run pack:linux   # Build Linux AppImage
```

> Optional self-hosted team sync server: see [zaowu-server/README.md](./zaowu-server/README.md).

---

## 7. Built-in 9 Open Workflows (`workflows/`)

All 9 production workflows ship as readable `.sop.json` templates—free, uncrippled, and ready to clone, customize, or redistribute:

| Workflow File | Category | Nodes | Description |
| :--- | :---: | :---: | :--- |
| [brand-story-launch.sop.json](./workflows/brand-story-launch.sop.json) | Brand | 7 | Brand story & product launch film: value extraction, 3-act script, human review/reject loop, visual direction, and 1080p assembly |
| [campaign-review.sop.json](./workflows/campaign-review.sop.json) | Analytics | 4 | Text-only campaign post-mortem: ingests performance CSVs & asset lists to output attribution insights and next-round test matrices |
| [direct-assets-to-film.sop.json](./workflows/direct-assets-to-film.sop.json) | Direct-to-Film | 7 | For experienced editors/directors: bring existing scripts, footage/stills, and performance data straight to storyboard review and 1080p cut |
| [ecommerce-ad-variants.sop.json](./workflows/ecommerce-ad-variants.sop.json) | E-Commerce | 7 | Multi-hook ad creative variation pipeline across 5 opening-hook archetypes, ready for vertical batch rendering |
| [ecommerce-data-script.sop.json](./workflows/ecommerce-data-script.sop.json) | E-Commerce | 5 | Data-driven product film fueled by real review or ad-table pain points with review/reject checkpoint |
| [emotion-short-30s.sop.json](./workflows/emotion-short-30s.sop.json) | Emotion Short | 8 | 30-second restrained three-act short with subtle everyday openings, emotional turn, and dual review loops |
| [product-launch-ad-loop.sop.json](./workflows/product-launch-ad-loop.sop.json) | Ads & Media Buying | 10 | Product launch dual loop: three-source research -> strategy/storyboard -> human review -> HTML/SVG and 3D white-model shots -> TTS -> 1080p cut -> local ad-lab pull -> diagnosis -> human approval -> write-back |
| [short-drama-industrial.sop.json](./workflows/short-drama-industrial.sop.json) | Short Drama | 10 | Full 10-stage short-drama pipeline: script -> bible (review) -> characters & lookbook (review) -> scenes -> storyboard (review/reject) -> shot stills -> shot videos -> voice/subtitles -> 1080p cut |
| [short-drama-pilot.sop.json](./workflows/short-drama-pilot.sop.json) | Short Drama | 6 | High-retention vertical pilot episode: 3-second conflict hook, twist review gate, character-consistent frames, and narrated cut |

---

## 8. Workspaces, Architecture & Security

![ZaoWu settings: follow system / 中文 / English, with the full English workflow UI](./docs/assets/en-02-home.png)

![ZaoWu Expert Canvas in English: localized node titles, roles and review gates](./docs/assets/en-08-expert-canvas.png)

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
    C1["Agent Orchestrator & Tooling (agent-orchestrator / agent-tools)"]
    C2["Closed-Loop Workflow & Batch Engine (workflow-runner / batch-runner / sop-patch)"]
    C3["Multi-Protocol Model Hub (model-hub / llm-client / cli bridge)"]
    C4["Media Rendering & Context Ingestion (text-creative-engine / media-gen / ffmpeg-composer / context-ingest)"]
    C5["Sharded Persistence & OS Key Vault (project-store / session-store / config-store safeStorage)"]
  end

  subgraph Assets["Portable Workflows & Private Sync"]
    D1["workflows/*.sop.json (9 Built-in Open Workflows)"]
    D2["zaowu-server/ (Node.js / Docker Self-Hosted Collab Server)"]
  end

  Renderer <--> Bridge <--> Main
  Main <--> D1
  Main <--> D2
```

- **Local-First Security & Zero Telemetry**: API keys encrypted via Electron `safeStorage` (plaintext refused when OS encryption is unavailable), read-only command allowlist, workspace write sandbox, `Idempotency-Key` billing safety, and zero hidden tracking or telemetry.
- **Bilingual UI & Offline Thought Translation**: Simplified Chinese / English switching plus local Mozilla Bergamot WASM reasoning translation.
- **Repository Layout**: `docs/`, `electron/`, `shared/`, `src/`, `workflows/` (9 open templates), `zaowu-server/`, `test/` (447 automated tests), and [Brand Positioning & Product Philosophy](./docs/BRAND-PHILOSOPHY.md).

---

## 9. License

Licensed under [Apache License 2.0](./LICENSE).
