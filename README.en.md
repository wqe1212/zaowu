<div align="center">

# ZaoWu · 造物

**Don't let one video get stuck on "change Shot 3".**

A white-box video production line (Video CI/CD) for e-commerce, MCN and enterprise teams: run a 1080p narrated demo without an API key, recompute only the shot you change, and ship every cut with a review ledger and a checksummed delivery pack. CSV batch production and native MCP hookup for coding agents are merged on `main`.

[简体中文](./README.md) · `English`

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)
[![Release v0.0.08](https://img.shields.io/badge/release-v0.0.08-d4a017.svg)](https://github.com/wqe1212/zaowu/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-4b5563.svg)](#download)
[![Zero-key demo](https://img.shields.io/badge/zero--key%20demo-ready-0f766e.svg)](#zero-key-quick-start)

[**Download v0.0.08**](https://github.com/wqe1212/zaowu/releases/latest) · [Windows Portable](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x64-Portable.exe) · [Windows Setup](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x64-Setup.exe) · [macOS Apple Silicon](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-arm64.dmg) · [macOS Intel](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x64.dmg) · [Linux AppImage](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x86_64.AppImage) · [Checksums](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/SHA256SUMS.txt)

<sub>Desktop installers were refreshed at 00:08 CST on 2026-12-17. So far only the Windows x64 Portable build has completed two rounds of isolated real-machine E2E; Setup and macOS / Linux have not yet been verified end to end on real hardware. The builds are unsigned: on first launch, choose "More info -> Run anyway" on SmartScreen.</sub>

[![ZaoWu 8-second silent loop: a client edits one line in shot 3, only shot 3 is recomputed, and the review ledger records it (fictional brand Qinghe)](./docs/assets/readme-v2/zaowu-readme-hero-8s-en.gif)](https://github.com/wqe1212/zaowu/releases/latest)

`Zero-key runs` two rounds, nine cases, 19.99-43.48 s to a 1080p narrated demo (9/9 passed, all <= 45 s; single-machine runs, not a guarantee) · `Change Shot 3` recompute only that shot; the other five shots keep the same file hashes · `Delivery pack` 14 files / 13/13 checksums, 117/117 across nine packs · `On main` CSV batch matrix + one-command MCP setup for coding agents

</div>

**Is ZaoWu for you?**

- **Yes**: e-commerce, MCN and enterprise content teams that ship at volume and hand work to clients; teams tired of re-rolling a whole video for one line change; teams that need a review record and per-file checksum with every delivery; or developers who want Claude Code / Codex / Cursor to drive a deterministic video line over standard MCP.
- **Also yes**: independent creators who want to see what a six-shot film looks like, end to end on their own machine, with zero model API keys.
- **Not yet**: teams looking only for a cloud multi-seat SaaS subscription or pure live model-generated photoreal film frames, or anyone who expects local GPU image generation and automatic main-cut recomposition inside the prebuilt desktop installer without cloning `main` (see "What ships today, and what is in progress").

<a id="workbench"></a>
## Real workbench screenshots (6)

<details>
<summary><strong>Expand: four real UI captures plus two groups of actual film frames (Windows v0.0.08, isolated run on 2026-12-16)</strong></summary>

1. **One-screen gallery of six commercial scenes** (real UI): the top three cards are dynamic layouts that redraw when words change; the bottom three are preview layouts.

![One-screen gallery of six commercial scenes](./docs/assets/readme-v2/01-scene-gallery.png)

2. **E-commerce custom-word canvas** (real UI): brand set to "Qinghe" and spec set to "350 ml"; the edits are already drawn into all six storyboard previews.

![E-commerce custom-word canvas: Qinghe / 350 ml](./docs/assets/readme-v2/02-ecommerce-custom-edited.png)

3. **Shot 3 before and after local redo** (actual film frames): only Shot 3's line was changed, then "Redo this shot 3" was clicked. Only one local voice clip was added and only that shot was re-rendered; the other five shots keep identical WAV and frame SHA-256 hashes.

![Shot 3 before and after local redo, actual film frames](./docs/assets/readme-v2/03-redo-shot3-before-after.png)

4. **Complete film frames across three dynamic production lines** (e-commerce default / knowledge default / micro-drama A/B alternating shot-reverse-shot): six shots across three rows, 18 intact frames showing dynamic layouts, subtitle safe zones and the two-character closing shot.

![Complete film frames across three dynamic production lines](./docs/assets/readme-v2/04-dynamic-default-3scenes.png)

5. **Knowledge talking-head custom-word workbench** (partial UI capture with the local export path area cropped out): pasting "What is the difference between gross margin and markup? Cost 80, price 100, gross margin 20%, markup 25%." splits automatically into six shots.

![Knowledge talking-head custom-word workbench](./docs/assets/readme-v2/05-knowledge-workbench-crop.png)

6. **Two-character micro-drama custom-word workbench** (partial UI capture with the local export path area cropped out): Lin Wan and Zhou Yu swap the first four lines to A, A, B, B; shot/reverse-shot framing and subtitle attribution follow the speaker shot by shot.

![Two-character micro-drama custom-word workbench](./docs/assets/readme-v2/06-drama-workbench-crop.png)

> Timing numbers visible inside the screenshots are the single-run readings shown by the app at that moment and vary between runs; the cost table below states the two-round, nine-case basis. All brands and data are fictional offline demos; the frames are built-in tuned layout frames, not live AI painting.
</details>

<a id="why-zaowu"></a>
## Why not another prompt-and-reroll canvas?

**A freeform canvas is great for an independent creator making one sample, exploring style or finding an idea. ZaoWu is not saying it will not do micro-drama, and it is not dismissing freeform canvases.** But when a team moves from "make one film" to "ship every week and pass client acceptance", three things break:

1. **Changing Shot 3 burns the whole film, at a cost.** On a prompt-and-reroll canvas, changing one shot often means re-rolling that shot or even rolling back and rerunning; the result is luck and the bill follows model calls or credits. ZaoWu makes each shot an independently recomputable unit: change Shot 3's line and only Shot 3's voice clip and dynamic layout frame are recomputed; the other five shots are reused; then the full film is composed locally. Measured: **+1 local voice clip**, **37.42 s** to redo (23.99 s in the other round). The final film is still re-encoded in full by local FFmpeg; we do not claim "only a few seconds of video are encoded".
2. **Fifty similar product films do not scale by hand.** ZaoWu has merged a headless CSV batch matrix on `main` (`node bin/zaowu-cli.cjs batch --csv matrix.csv`): feed a multi-row CSV to output multiple 1080p films, per-row delivery packs and a combined review ledger; edit one row and only that row recomputes; bad rows are isolated and resumed with `--resume` after fixing (not yet bundled into the v0.0.08 desktop installer; runnable directly from source).
3. **Without a review ledger, mistakes cannot be accepted or rejected.** Every ZaoWu run leaves a review ledger and a 14-file delivery pack: the `.sop.json` snapshot, review records (three measured entries: approve -> reject `shot_3` -> approve), cost report, `checksums.txt` and an offline acceptance report. Real E2E runs passed 13/13 per pack and 117/117 across nine packs.

**ZaoWu upgrades the single-film canvas into a white-box video production line (Video CI/CD) built for volume and acceptance: incrementally recomputable, locally reviewable, verifiable delivery, and zero platform cut.**

### 15-second comparison: ZaoWu vs freeform prompt-and-reroll AI film canvases / cloud subscription tools

| Where it breaks | Freeform prompt-and-reroll AI film canvas / cloud subscription tool (category) | ZaoWu (Apache-2.0, local desktop + headless line) |
| :--- | :--- | :--- |
| **Getting started & cost** | Usually connect a model key or sign in to a cloud subscription; billed by model calls or credits | **Zero-key first run**: 0 model API keys, 0 model calls; built-in tuned layout frames + local speech + local FFmpeg; two rounds of nine cases took 19.99-43.48 s (all <= 45 s, not a fixed promise); no subscription cut taken by the software |
| **Changing Shot 3** | Commonly re-roll that shot or roll back and rerun; cost follows the chosen model | **Recompute only Shot 3**: redraw only that shot's dynamic layout frame and synthesize only that shot's voice (measured +1 local voice clip); the other five shots keep identical WAV and frame SHA-256 hashes; the final film is composed locally by FFmpeg |
| **Fifty similar product films** | Usually hand-rolled one by one, scaled with more people and concurrency | **Merged on `main`** (not in v0.0.08 installer): `zaowu-cli` CSV batch matrix + summary review ledger; editing one row recomputes only that row, bad rows isolate and resume via `--resume` |
| **Client acceptance** | Process often scattered across sessions or chat logs; what ships is a video or a share link | **14-file delivery pack**: plain-text `.sop.json`, review ledger, cost report, `checksums.txt`, offline acceptance report; real E2E passed 117/117 across nine packs, 13/13 per pack |
| **Local workflows / coding agents** | Mostly cloud models; shot-level overwrite locks and review gates vary | **Merged on `main`** (not in v0.0.08 installer): native MCP stdio (6 tools + optimistic-lock shot redo) and `npm run setup -- --host claude\|codex\|cursor\|antigravity`; ComfyUI resume and shot A/B tested on local mock (main-cut recomposition in progress) |

<a id="cost"></a>
## Real single-film / rework cost comparison

| Cost item | ZaoWu v0.0.08 measured (Windows Portable) | Freeform canvas / cloud subscription tool (category) |
| :--- | :--- | :--- |
| One six-shot e-commerce custom film (Qinghe / 350 ml, first pass) | Click compose -> playable in canvas: **43.29 s** (28.90 s in the other round of the same package); film length 35.76 s | Determined by the chosen model, subscription plan and number of re-rolls; we did not measure competitor prices here and list no numbers |
| Redo Shot 3 after changing one line | **37.42 s** (23.99 s in the other round); redone film 35.04 s, audio-video delta 0.023 s; +1 local voice clip (6 -> 7 total), only Shot 3 re-rendered; the other five shots keep identical voice and frame hashes | Usually requires regenerating that shot, billed per call; result controllability is limited |
| Nine main compositions (3 dynamic default / custom + 3 preview custom) | Both rounds combined **19.99-43.48 s** (9/9 passed in each round, all <= 45 s) | Cloud concurrency depends on subscription quota and credits; prices vary |
| Delivery pack per export | **14 files / 13 checksum checks passed** (13/13 per pack; 117/117 across nine packs); verifiable offline | Often just the film or a share link; review and checksum require extra tools or services |
| Model API cost on the zero-key path | **0** (0 model API keys, 0 calls); your cost is local time and electricity | Paid by model calls, credits or subscription |
| Cost of using your own model | BYOK mode was not tested in this round; your model provider bills you, and ZaoWu takes no subscription cut and does not touch model fees | Bring your own key or use platform model subscriptions under the platform's terms |

> **Basis**: ZaoWu desktop-package numbers come from two rounds of isolated real-machine E2E with the same binary and code, run on 2026-12-16 to early 2026-12-17 (Windows x64 Portable, empty user data, 0 API keys, local Windows SAPI Chinese female voice, private official static FFmpeg 9.1). Within-round compose-to-playable ranges for the nine cases: 28.43-43.48 s in the final round and 19.99-31.46 s in the earlier round; single-machine runs that vary with CPU and disk load, not a fixed timing promise. The tested package is a local build from the same source (107,199,258 bytes, SHA-256 `692237e8…e158ba82`). The public v0.0.08 three-platform installers were refreshed at 00:08 CST on 2026-12-17; the public Portable is 107,199,255 bytes, a different byte file from the local tested package, and this round was not re-run on the public download.

<a id="download"></a>
<a id="zero-key-quick-start"></a>
## Zero-key quick start (3 steps)

1. **Download and open** the [Windows Portable build](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x64-Portable.exe) (about 107 MB). It is unsigned: on first launch, choose "More info -> Run anyway" on SmartScreen. If FFmpeg is missing, use the one-click official static FFmpeg download and SHA-256 verification in the first-run wizard or Settings -> Model Hub (it does not modify system PATH). macOS / Linux builds are linked above.
2. **Pick a scene at first glance**: the app opens to a one-screen gallery of six cards. Choose any dynamic scene ("E-commerce launch", "Knowledge talking-head" or "Micro-drama storyboard"), or any preview scene ("Training", "Article to video" or "3D camera & multi-branch canvas"). No model key and no command line required.
3. **Edit -> compose -> local redo -> export**: in the director form, change the brand name, spec, title, key points or lines to your own words (or keep the defaults), then click "Compose 1080p preview film". Once the film plays in the canvas, edit a shot's line and click "Redo this shot" to recompute only that shot. Finally click "Export offline acceptance pack" and verify the 14 files against `checksums.txt`.

> The UI says it plainly: the three dynamic scenes use built-in tuned layout frames rendered procedurally, not live AI painting. Words you edit are really drawn into the 1080p storyboard frames and enter local speech and burned-in subtitles. The three preview scenes use dedicated illustrative frames: edited words enter speech, subtitles and the film, but the pictures do not redraw with the words. Zero-key paths make 0 model calls throughout.

<a id="ships-today"></a>
## What ships today, and what is in progress

### 1. Tested in the v0.0.08 desktop installer (Windows x64 Portable, isolated environment)

- **Six commercial scenes on one screen**: three dynamic layout scenes (e-commerce launch / knowledge talking-head / micro-drama storyboard) and three preview layout scenes (training / article to video / 3D camera and multi-branch canvas); zero environment-error walls on the first screen, zero command-line jargon and zero nested modal layers.
- **Words really redraw**: with e-commerce set to "Qinghe / 350 ml", 6/6 shots draw the new brand and 5/6 draw the new spec (Shot 2's pain-point layout has no spec slot by design); a short knowledge point auto-splits into six shots and keeps 80 / 100 / 20% / 25% number cards; after swapping drama lines, speaker, subtitle attribution and shot/reverse-shot framing match shot by shot.
- **Zero-key mode**: two rounds of isolated real-machine E2E passed 9/9 cases each, with 0 model API keys and 0 model calls; main composition took 19.99-43.48 s (both rounds combined, all <= 45 s); all nine cases had an audio-video delta of 0.023 s.
- **Single-shot local redo**: change Shot 3's line and only Shot 3 is recomputed, measured +1 local voice clip; the other five shots' WAV and dynamic frame files keep identical SHA-256 hashes; redo took 37.42 s / 23.99 s across the two rounds.
- **Review and verifiable delivery**: the review ledger records approve -> reject `shot_3` -> approve; a 14-file delivery pack passed 13/13 checksum checks per pack and 117/117 across nine packs.
- **Look and hard checks**: 1080p films, bottom-anchored gentle push-in motion, first-frame poster on the canvas `<video>`; across 36 dynamic template frames the foreground bottom max is 760 px (<= 790 px), and across 66 extracted film frames zero white subtitle pixels enter above y=810.

### 2. Merged on `main` (runnable from source; not yet bundled in v0.0.08 installers)

- **Headless CSV batch matrix (`bin/zaowu-cli.cjs`)**: feed a CSV to render multiple 1080p films, per-row delivery packs and a summary review ledger; edit one row and only that row recomputes while untouched rows keep identical outputs and hashes; bad rows isolate cleanly and resume via `--resume` once fixed.
- **Native MCP stdio server and one-command agent hookup (`bin/zaowu-mcp.cjs`)**: 6 standard tools and 2 resources with explicit scope guards, mandatory rejection reasons and SHA-256 optimistic locking on single-shot redo; run `npm run setup -- --host claude|codex|cursor|antigravity|generic` to generate configs and `npm run mcp:check -- --handshake-only` to verify the handshake (see [docs/mcp-setup.md](./docs/mcp-setup.md)).
- **Local ComfyUI API adapter and shot A/B selection (`shared/comfyui-adapter.cjs`)**: per-shot generation, disconnect resilience keeping completed shots and resuming only failed shots, plus version switch and undo (verified against a local mock ComfyUI server; not yet tested against a live GPU ComfyUI instance).

### 3. Next up in development (not merged yet)

- **Feed selected shot assets back into main-cut recomposition**: wire selected ComfyUI or A/B shot assets straight back into 1080p local recomposition with undo rollback.
- **Standard external-agent producer skill pack**, industry compliance wordlists, and long-form 9:16 + 16:9 multi-clip slicing.

### Boundaries and untested areas

- Desktop installer testing covered only **Windows x64 Portable** end to end; Setup was not installed on real hardware; macOS and Linux installers exist, but no full real-machine verification has been done yet.
- **Connecting models / freeform generation was not tested in this round**; dynamic layout frames are not live AI painting; preview scenes do not redraw with words; the second drama voice is a local FFmpeg pitch-shift approximation, not a real male voice or dual speech engines; knowledge-to-six-shots was tested only on a short point, not on a multi-thousand-character article.
- ComfyUI disconnect-resume and shot A/B have been verified only against a local mock service so far, not against an external GPU ComfyUI server or full video recomposition.
- All timings are single-machine, single-run measurements that vary with load, and are not fixed promises.

<a id="developers"></a>
## Developers and coding-agent hookup

```bash
git clone https://github.com/wqe1212/zaowu.git
cd zaowu
npm install
npm test
npm run dev
```

**Generate MCP configuration for coding agents (`main` source; prints snippet by default without touching global config):**

```bash
npm run setup -- --host claude        # options: claude | codex | cursor | antigravity | generic
npm run mcp:check -- --handshake-only # verify stdio MCP handshake
```

**Headless CSV batch example (point `--ffmpeg-dir` to your local FFmpeg bin folder):**

```bash
node bin/zaowu-cli.cjs batch --csv matrix.csv --out ./out/batch --ffmpeg-dir /path/to/ffmpeg/bin --json
node bin/zaowu-cli.cjs batch --csv matrix.csv --out ./out/batch --ffmpeg-dir /path/to/ffmpeg/bin --resume --json
```

- Source runtime: Node.js 20+ (22 / 24 recommended); optional local FFmpeg; desktop app built with Electron + React + Vite (see `package.json` for exact versions).
- Full MCP tool reference, optimistic-lock single-shot redo and ComfyUI commands: [docs/mcp-setup.md](./docs/mcp-setup.md).
- Participate: use the repository issue templates for bug reports and UX feedback; discussion in [Discussions #1](https://github.com/wqe1212/zaowu/discussions/1), compatibility tests in [#3](https://github.com/wqe1212/zaowu/issues/3), changes in [CHANGELOG](./CHANGELOG.md).

<a id="license"></a>
## License and thanks

- **License**: [Apache License 2.0](./LICENSE). Free to use, modify, distribute commercially and build on; keep the copyright and license notices.
- **README structure acknowledgement**: thanks to OpenDesign TV for bringing multilingual READMEs, collapsible screenshot galleries, direct three-platform downloads and a "template gallery + developer hookup" open-source front door into the spotlight. This README's structure is informed by those public practices. ZaoWu's dynamic layout frames, headless pipeline, MCP implementation, screenshots and film assets are built independently by this repository and do not use OpenDesign TV's templates, code or assets.
- **Technology and community thanks**: FFmpeg (audio/video composition), Electron, React, Vite, Node.js, Windows SAPI (local speech), and everyone who filed issues, gave feedback or joined testing.
- Trademarks and third-party projects belong to their respective owners. ZaoWu's measured numbers apply only to the isolated environment and version described above and are not performance promises for other environments.
