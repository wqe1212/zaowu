<div align="center">

# ZaoWu · 造物

**Don't let one video get stuck on "change Shot 3".**

A white-box video production line (Video CI/CD) for e-commerce, MCN and enterprise teams: run a 1080p narrated demo without an API key, recompute only the shot you change, and ship every cut with a review ledger and a checksummed delivery pack. The Windows desktop build includes an offline compliance wordlist screen and single-shot asset swap with undo; CSV batch production, native MCP hookup (10 tools) for coding agents, shot A/B write-back and a producer skill pack are merged on `main`.

[简体中文](./README.md) · `English`

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)
[![Release v0.0.08](https://img.shields.io/badge/release-v0.0.08-d4a017.svg)](https://github.com/wqe1212/zaowu/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-4b5563.svg)](#download)
[![Zero-key demo](https://img.shields.io/badge/zero--key%20demo-ready-0f766e.svg)](#zero-key-quick-start)

[**Download v0.0.08**](https://github.com/wqe1212/zaowu/releases/latest) · [Windows Setup (recommended)](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x64-Setup.exe) · [Windows portable ZIP (one-time extract)](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x64-PortableDir.zip) · [Windows single-file Portable (compatibility entry)](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x64-Portable.exe) · [macOS Apple Silicon](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-arm64.dmg) · [macOS Intel](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x64.dmg) · [Linux AppImage](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x86_64.AppImage) · [Checksums](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/SHA256SUMS.txt)

<sub>Windows builds were refreshed in place in the evening of 2026-12-17 CST (built from `main c127dd7`, still v0.0.08): Windows Setup is the primary download, the portable ZIP is extracted once, and the single-file Portable stays as a compatibility entry; macOS / Linux keep the 00:08 CST 2026-12-17 builds. Setup, the portable ZIP and the single-file Portable each completed isolated real-machine cold-start full E2E runs in both rounds (3 noon runs + 2 evening runs, 46/46 each, and every report passed the strict onboarding gate 11/11); macOS / Linux have not yet been verified end to end on real hardware. The builds are unsigned: on first launch, choose "More info -> Run anyway" on SmartScreen.</sub>

[![ZaoWu 8-second silent loop: a client edits one line in shot 3, only shot 3 is recomputed, and the review ledger records it (fictional brand Qinghe)](./docs/assets/readme-v2/zaowu-readme-hero-8s-en.gif)](https://github.com/wqe1212/zaowu/releases/latest)

`Zero-key runs` two rounds, nine cases, 19.99-43.48 s to a 1080p narrated demo (00:08 build, 9/9 passed, all <= 45 s; single-machine runs, not a guarantee) · `Change Shot 3` recompute only that shot; the other five shots keep the same file hashes · `Delivery pack` 15 files / 14/14 checksums on the new build (includes the compliance report; the 00:08 build was 14 files / 13/13, 117/117 across nine packs) · `On main` CSV batch matrix + native MCP (10 tools) + shot A/B write-back and producer skill pack · `Training dynamic layout (new build)` noon 3 runs: Setup cold-start to film 39.2-41.2 s, portable ZIP first run incl. extract 45.060 s; evening 2 runs: Setup 33.5-38.9 s, portable ZIP first run incl. extract 34.5-39.3 s; single-file Portable 58.6-74.6 s (compatibility entry, not a promise of 45 s)

</div>

**Windows download vs. source** Since the evening 2026-12-17 refresh, the download has 4 dynamic scenes (e-commerce launch / knowledge talking-head / micro-drama storyboard / enterprise training; words redraw the frames), 2 preview scenes (article to video / 3D camera and multi-branch canvas), plus offline compliance wordlist screening, single-shot asset swap/undo, single-shot redo, and a prominent scene-gallery entry on the legacy home after upgrade (a "6 commercial scenes" entry card on the old workbench home plus a top-bar "Scene gallery" button; old projects, workflows and preferences are kept as they are). Source `main` additionally ships the CSV batch matrix, native MCP (10 tools), the local mock ComfyUI bridge, shot A/B write-back and the producer skill pack, the long-form dual-ratio 9:16 / 16:9 oral clip matrix (source / CLI only, not bundled in the desktop installer), plus role-gated review rejection/rework for three verticals (CLI/shared layer, not bundled in the desktop installer). Scene lists below describe the download.

**Is ZaoWu for you?**

- **Yes**: e-commerce, MCN and enterprise content teams that ship at volume and hand work to clients; teams tired of re-rolling a whole video for one line change; teams that need a review record and per-file checksum with every delivery; or developers who want Claude Code / Codex / Cursor to drive a deterministic video line over standard MCP.
- **Also yes**: independent creators who want to see what a six-shot film looks like, end to end on their own machine, with zero model API keys.
- **Not yet**: teams looking only for a cloud multi-seat SaaS subscription or pure live model-generated photoreal film frames, or anyone who expects local GPU image generation and automatic main-cut recomposition inside the prebuilt desktop installer without cloning `main` (see "What ships today, and what's next").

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
3. **Without a review ledger, mistakes cannot be accepted or rejected.** Every ZaoWu run leaves a review ledger and an offline delivery pack: the `.sop.json` snapshot, review records, cost report, `checksums.txt`, an offline acceptance report and the compliance screen report (`compliance-report.json`); the Windows build refreshed on the morning of 2026-12-17 exports 15 files with 14/14 checksum checks, while the 00:08 build was 14 files / 13/13 (9 packs, 117/117).

**ZaoWu upgrades the single-film canvas into a white-box video production line (Video CI/CD) built for volume and acceptance: incrementally recomputable, locally reviewable, verifiable delivery, and zero platform cut.**

### 15-second comparison: ZaoWu vs freeform prompt-and-reroll AI film canvases / cloud subscription tools

| Where it breaks | Freeform prompt-and-reroll AI film canvas / cloud subscription tool (category) | ZaoWu (Apache-2.0, local desktop + headless line) |
| :--- | :--- | :--- |
| **Getting started & cost** | Usually connect a model key or sign in to a cloud subscription; billed by model calls or credits | **Zero-key first run**: 0 model API keys, 0 model calls; built-in tuned layout frames + local speech + local FFmpeg; two rounds of nine cases took 19.99-43.48 s (all <= 45 s, not a fixed promise); no subscription cut taken by the software |
| **Changing Shot 3** | Commonly re-roll that shot or roll back and rerun; cost follows the chosen model | **Recompute only Shot 3**: redraw only that shot's dynamic layout frame and synthesize only that shot's voice (measured +1 local voice clip); the other five shots keep identical WAV and frame SHA-256 hashes; the final film is composed locally by FFmpeg |
| **Fifty similar product films** | Usually hand-rolled one by one, scaled with more people and concurrency | **Merged on `main`** (not in desktop installers): `zaowu-cli` CSV batch matrix; editing one row recomputes only that row, bad rows isolate and resume via `--resume` |
| **Client acceptance** | Process often scattered across sessions or chat logs; what ships is a video or a share link | **Offline delivery pack**: plain-text `.sop.json`, review ledger, cost report, `checksums.txt`, offline acceptance report and compliance report `compliance-report.json`; the Windows build refreshed on 2026-12-17 exports 15 files with 14/14 checksum checks (the 00:08 build was 14 files / 13/13, 117/117 across nine packs) |
| **Local workflows / coding agents** | Mostly cloud models; shot-level overwrite locks and review gates vary | **Merged on `main`** (not in desktop installers): native MCP stdio (10 tools including `zaowu_compliance_check`, optimistic-lock shot redo, A/B write-back and undo) and `npm run setup -- --host claude\|codex\|cursor\|antigravity\|generic`; ComfyUI resume, shot A/B write-back into the master and undo passed against a local mock (640×360 synthetic placeholder PNGs, not AI artwork; no real GPU tested); producer skill pack at `skills/zaowu-producer/SKILL.md` |

<a id="cost"></a>
## Real single-film / rework cost comparison

| Cost item | ZaoWu v0.0.08 measured (Windows Setup / portable builds) | Freeform canvas / cloud subscription tool (category) |
| :--- | :--- | :--- |
| One six-shot e-commerce custom film (Qinghe / 350 ml, first pass) | Click compose -> playable in canvas: **43.29 s** (28.90 s in the other round of the same package); film length 35.76 s | Determined by the chosen model, subscription plan and number of re-rolls; we did not measure competitor prices here and list no numbers |
| Redo Shot 3 after changing one line | **37.42 s** (23.99 s in the other round); redone film 35.04 s, audio-video delta 0.023 s; +1 local voice clip (6 -> 7 total), only Shot 3 re-rendered; the other five shots keep identical voice and frame hashes | Usually requires regenerating that shot, billed per call; result controllability is limited |
| Nine main compositions (3 dynamic default / custom + 3 preview custom) | Both rounds combined **19.99-43.48 s** (9/9 passed in each round, all <= 45 s) | Cloud concurrency depends on subscription quota and credits; prices vary |
| Delivery pack per export | New build: **15 files / 14 checksum checks passed** (includes `compliance-report.json`, isolated real-machine E2E); 00:08 build: 14 files / 13 checks (13/13 per pack; 117/117 across nine packs); verifiable offline | Often just the film or a share link; review and checksum require extra tools or services |
| Model API cost on the zero-key path | **0** (0 model API keys, 0 calls); your cost is local time and electricity | Paid by model calls, credits or subscription |
| Cost of using your own model | BYOK mode was not tested in this round; your model provider bills you, and ZaoWu takes no subscription cut and does not touch model fees | Bring your own key or use platform model subscriptions under the platform's terms |

> **Basis**: the zero-key timings and 117/117 across nine packs in the table above come from two rounds of isolated real-machine E2E with the same binary and code on 2026-12-16 to early 2026-12-17 (Windows x64 Portable, empty user data, 0 API keys, local Windows SAPI Chinese female voice, private official static FFmpeg 9.1); within-round compose-to-playable ranges for the nine cases: 28.43-43.48 s in the final round and 19.99-31.46 s in the earlier round; single-machine runs that vary with CPU and disk load, not a fixed timing promise. The local tested package then was 107,199,258 bytes (SHA-256 `692237e8…e158ba82`), a different byte file from the 00:08 public Portable (107,199,255 bytes). Windows builds refreshed in place on 2026-12-17 (source `main d15c3b3`): Portable (107,261,354 bytes, SHA-256 `5fb75bd2…`) and Setup (114,961,612 bytes, `f2af1258…`) each passed 95/95 isolated real-machine checks (compliance screen, single-shot asset swap and undo, 15-file / 14-check export). The public downloads are byte-identical to the isolated tested candidates; this round verified SHA-256 fingerprints, the update manifest and blockmaps on the public downloads, but did not re-run the full two-round nine-case timing set on them, so the older timing numbers do not claim to be measurements of the new build. Evening 2026-12-17 refresh (training dynamic layout + performance fixes): 3 independent cold starts on this machine — Setup cold-start to film 39.2-41.2 s (compose 32.7-34.5 s); portable ZIP first run incl. one-time extraction 45.060 s (later 38.8-42.9 s); single-file Portable 63.9-69.1 s (self-extraction 27-33 s); shot redo 28.5-33.4 s; film bytes are identical to the pre-optimization build. Install/extraction counted separately; single-machine runs, not a promise of 45 s for every run.

<a id="download"></a>
<a id="zero-key-quick-start"></a>
## Zero-key quick start (3 steps)

1. **Download and open** the [Windows Setup build (recommended)](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x64-Setup.exe); or the [Windows portable ZIP](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x64-PortableDir.zip) (extract once, then run `造物 ZaoWu.exe`; no install and no per-launch self-extraction); or the [Windows single-file Portable](https://github.com/wqe1212/zaowu/releases/download/v0.0.08/ZaoWu-0.0.8-x64-Portable.exe) (compatibility entry; self-extracts on every launch, about 27-33 s). It is unsigned: on first launch, choose "More info -> Run anyway" on SmartScreen. If an older per-machine install exists (for example 0.0.5), the installer asks for administrator elevation, or you can install per user with `/S /currentuser`. If FFmpeg is missing, use the one-click official static FFmpeg download and SHA-256 verification in the first-run wizard or Settings -> Model Hub (it does not modify system PATH). macOS / Linux builds are linked above (still the 00:08 builds).
2. **Pick a scene at first glance**: the app opens to a one-screen gallery of six cards. Choose any dynamic scene ("E-commerce launch", "Knowledge talking-head", "Micro-drama storyboard" or "Training"), or any preview scene ("Article to video" or "3D camera & multi-branch canvas"). No model key and no command line required.
3. **Edit -> screen -> compose -> local redo / asset swap -> export**: in the director form, change the brand name, spec, title, key points or lines to your own words (or keep the defaults); lines that hit the built-in compliance wordlist are highlighted at once, only four pure marketing tone words can be replaced in one click, and the rest need evidence-based manual edits. Click "Compose 1080p preview film". Once the film plays in the canvas, edit a shot's line and click "Redo this shot", or replace that shot's image in the asset panel (an existing A/B take or a local PNG) and undo if needed. Finally click "Export offline acceptance pack" and verify 14 checksum checks against `checksums.txt` (15 files including `compliance-report.json`).

> The UI says it plainly: the four dynamic scenes (including Training) use built-in tuned layout frames rendered procedurally, not live AI painting. Words you edit are really drawn into the 1080p storyboard frames and enter local speech and burned-in subtitles. The two preview scenes (Article to video / 3D camera and multi-branch canvas) use dedicated illustrative frames: edited words enter speech, subtitles and the film, but the pictures do not redraw with the words. Zero-key paths make 0 model calls throughout.

<a id="ships-today"></a>
## What ships today, and what's next

### 1. Tested in the v0.0.08 desktop build (Windows Setup recommended + portable ZIP / single-file Portable compatibility entry, isolated environment)

- **Offline compliance wordlist screen (added in the morning 2026-12-17 refresh)**: built-in 66-entry tiered wordlist (33 advertising-law superlatives / 18 medical-efficacy exaggerations / 15 financial-guarantee phrases, rule version `zaowu-compliance-cn-2026.12-v2`). Lines are highlighted immediately and screened before compose / export: only four pure marketing tone words (爆款→常规款, 必买→可选, 抢购→选购, 闭眼入→按需选择) can be replaced in one click; the other 62 entries require evidence-based manual edits, are never rewritten automatically and never enter one-click replacement (terms such as "100% effective", "national-level" or "best-selling No.1" get no substitute text). In strict mode a blocking hit stops compose and leaves no film or delivery pack; in warn mode the hit is flagged in the pack. The desktop app has no off switch; the UI and reports state that this is an offline wordlist screen only, a miss does not mean compliance, and it is not legal advice.
- **Single-shot asset swap and undo (added in the morning 2026-12-17 refresh)**: after composing, swap one shot's image in the asset panel from an existing A/B take or a local PNG and recompose the 1080p film; only that shot's dynamic layout frame is re-rendered while the other five frames and all six voice clips are reused; undo restores the previous take with byte-identical film output; every swap / undo is written to the review ledger and refreshes the delivery pack. A/B assets can be produced by the `ab-generate` CLI on `main`; the ComfyUI side is still verified against a local mock only.
- **Training dynamic layout and two-round timing basis (2026-12-17 noon + evening refresh builds)**: "Training" is a dynamic layout (4 dynamic + 2 previews); brand, course title and per-shot lines are drawn into 1080p frames. Editing Shot 3 and clicking "Redo this shot" re-renders only Shot 3's dynamic frame and re-synthesizes only that shot's WAV; the other five frames/WAVs keep identical fingerprints. Isolated real-machine cold-start full E2E on this machine (enterprise training, 46/46 each): **noon 3 runs (c319e36)**: Setup cold-start to film 39.2-41.2 s (compose 32.7-34.5 s); portable ZIP first run including one-time extraction 45.060 s (later runs 38.8-42.9 s); single-file Portable self-extracts about 27-33 s per launch, cold-start to film 63.9-69.1 s (compose 34.4-35.4 s); shot redo 28.5-33.4 s. **Evening 2 runs (c127dd7)**: Setup cold-start to film 33.5-38.9 s (compose 27.6-32.3 s); portable ZIP first run including one-time extraction 34.5-39.3 s (extraction 1.7-2.5 s; later runs 32.8-36.8 s); single-file Portable self-extracts about 29.6-31.9 s per launch, cold-start to film 58.6-74.6 s (compose 26.6-40.1 s; compatibility entry only, **not a promise of 45 s**); shot redo 23.5-29.9 s. Export was 15 files / 14 checksum checks in both rounds. Install/extraction counted separately; single-machine runs that vary with load; **not a promise of 45 s for every run**. Film duration and audio-video delta (0.023 s) match across rounds; evening film bytes differ from noon because of the per-segment x264 thread cap.
- **Legacy-home scene-gallery entry (added in the evening 2026-12-17 refresh)**: after upgrading from 0.0.5 data, the old workbench home shows a prominent "Open the 6-scene gallery" entry card plus a top-bar "Scene gallery" button; one click opens the 6-scene gallery (4 dynamic + 2 previews). Two isolated real-machine rounds on Setup and the portable ZIP each: for an old config that had already finished onboarding, the entry was visible in 2.8-3.3 s and opened the gallery 0.9-1.1 s after the click; an early old config without `uiPrefs` enters the gallery automatically. The 10 old `workflows/` files stay byte-identical; old project fields, old sessions, boards and preferences are kept (the app only appends the new session to the ungrouped project, sessionCount 1 -> 2); the old 0.0.5 per-machine install stays untouched.
- **Long-form dual-ratio oral clip matrix (source / CLI only, merged to `main` in the evening 2026-12-17)**: splits long articles, web pages and long videos into a 9:16 + 16:9 dual-ratio 1080p oral clip matrix with subtitle clearance, unique per-clip and per-ratio subtitle sidecars and delivery-pack checksum parity (covered by tests). It ships only with source `main` and `bin/zaowu-cli.cjs`, **not in the desktop installer** (the packaging allowlist excludes `bin/`; the desktop package only carries the longform runtime modules); use the latest source to run the CLI.
- **Six commercial scenes on one screen**: four dynamic layout scenes (e-commerce launch / knowledge talking-head / micro-drama storyboard / enterprise training) and two preview layout scenes (article to video / 3D camera and multi-branch canvas); zero environment-error walls on the first screen, zero command-line jargon and zero nested modal layers.
- **Words really redraw**: with e-commerce set to "Qinghe / 350 ml", 6/6 shots draw the new brand and 5/6 draw the new spec (Shot 2's pain-point layout has no spec slot by design); a short knowledge point auto-splits into six shots and keeps 80 / 100 / 20% / 25% number cards; after swapping drama lines, speaker, subtitle attribution and shot/reverse-shot framing match shot by shot.
- **Zero-key mode**: two rounds of isolated real-machine E2E passed 9/9 cases each, with 0 model API keys and 0 model calls; main composition took 19.99-43.48 s (both rounds combined, all <= 45 s); all nine cases had an audio-video delta of 0.023 s.
- **Single-shot local redo**: change Shot 3's line and only Shot 3 is recomputed, measured +1 local voice clip; the other five shots' WAV and dynamic frame files keep identical SHA-256 hashes; redo took 37.42 s / 23.99 s across the two rounds.
- **Review and verifiable delivery**: the review ledger records approve -> reject `shot_3` -> approve; the new Windows build ships a 15-file delivery pack (including `compliance-report.json`) with 14/14 checksum checks; the 00:08 build was 14 files with 13/13 checks (117/117 across nine packs).
- **Look and hard checks**: 1080p films, bottom-anchored gentle push-in motion, first-frame poster on the canvas `<video>`; across 36 dynamic template frames the foreground bottom max is 760 px (<= 790 px; the training dynamic template measures 742 px <= 790 px), and across 66 extracted film frames zero white subtitle pixels enter above y=810.

### 2. Merged on `main` (runnable from source; not yet bundled in v0.0.08 desktop installers)

- **Headless CSV batch matrix (`bin/zaowu-cli.cjs`)**: feed a CSV to render multiple 1080p films and per-row delivery packs; edit one row and only that row recomputes while untouched rows keep identical outputs and hashes; bad rows isolate cleanly and resume via `--resume` once fixed.
- **Native MCP stdio server and one-command agent hookup (`bin/zaowu-mcp.cjs`)**: 10 standard tools and 2 resources (`zaowu_list_scenes_sops`, `zaowu_compliance_check`, `zaowu_run_job`, `zaowu_status_fingerprints`, `zaowu_redo_shot`, `zaowu_export_pack`, `zaowu_comfyui_run`, `zaowu_ab_generate`, `zaowu_ab_select`, `zaowu_ab_undo`) with explicit scope guards, mandatory rejection reasons, SHA-256 optimistic locking on single-shot redo, and A/B write-back with undo; run `npm run setup -- --host claude|codex|cursor|antigravity|generic` to generate configs and `npm run mcp:check -- --handshake-only` to verify the handshake (see [docs/mcp-setup.md](./docs/mcp-setup.md)).
- **Local ComfyUI API adapter, shot A/B write-back and undo (`shared/comfyui-adapter.cjs`, `bin/zaowu-cli.cjs`)**: per-shot generation, disconnect resilience keeping completed shots and resuming only failed shots; after `ab-generate` makes two takes, `ab-select --apply` / `ab-apply` feed the chosen asset back into the master and recompose the 1080p film (only that shot's dynamic frame is re-rendered; the other five dynamic frames and all six WAVs are reused; the review ledger records it and the delivery pack is re-exported), and `ab-undo --apply` rolls back to the previous selected take. Verified against a local mock service only: outputs are 640×360 synthetic placeholder PNGs, not AI artwork, and no live GPU ComfyUI has been tested; asset write-back works on dynamic scenes only (e-commerce / knowledge / drama), preview scenes return `NOT_DYNAMIC_SCENE`.
- **Offline compliance wordlist screen (`shared/compliance-guard.cjs`, CLI `compliance-check`, MCP `zaowu_compliance_check`)**: 66 tiered entries (rule version `zaowu-compliance-cn-2026.12-v2`); only four pure marketing tone words can be replaced in one click, the other 62 entries give manual-edit hints only and no automatic substitute; strict blocks / warn flags; exports include `compliance-report.json` and the disclaimer. This is an offline wordlist screen only: a miss does not mean compliance, and it is not legal advice.
- **Producer skill pack for external coding agents (`skills/zaowu-producer/SKILL.md`)**: standard frontmatter plus a director flow (list scenes and SOPs -> declare scope, one row or a CSV batch -> read shot status and fingerprints -> redo one shot with a reason and optimistic lock -> A/B take selection, write-back and undo -> export and verify the delivery pack), with a CLI / MCP tool map, common error codes and honesty rules; loadable by any file-reading coding agent such as Claude Code, Codex, Cursor or Antigravity (per-host load instructions in [docs/mcp-setup.md](./docs/mcp-setup.md)).

### 3. Next up in development (not merged yet)

- Desktop workbench entry and per-clip review desk for the long-form dual-ratio oral clip matrix (the CLI is already on source main; the desktop UI is not merged yet, and the desktop installer does not include the CLI).
- Live GPU ComfyUI integration and richer asset write-back forms (currently verified against a local mock only; assets are framed into the visual area of the target shot's dynamic frame and do not replace the template subject).

### Boundaries and untested areas

- **Windows desktop new build**: Setup, the portable ZIP (one-time extract) and the single-file Portable completed two rounds of isolated real-machine cold-start full E2E (3 noon runs on c319e36 + 2 evening runs on c127dd7 each, 46/46 per run, and each report passed the strict onboarding gate 11/11). **Noon 3 runs**: Setup cold-start to film 39.2-41.2 s; portable ZIP first run including one-time extraction 45.060 s; single-file Portable 63.9-69.1 s. **Evening 2 runs**: Setup 33.5-38.9 s; portable ZIP first run including extraction 34.5-39.3 s; single-file Portable 58.6-74.6 s (self-extracts about 30-32 s per launch, compatibility entry only, **not a promise of 45 s**). Both primary downloads (Setup and the portable ZIP) stayed at or under 45 s in both rounds. Setup was verified with a per-user `/S /currentuser` install into an isolated folder and silent uninstall, while the interactive double-click UAC path was not automated; when an older per-machine install (0.0.5) exists, parameterless silent setup inherits per-machine mode and waits for UAC elevation. macOS / Linux keep the 00:08 CST 2026-12-17 builds and have not been verified end to end on real hardware.
- **Wordlist screen is an offline aid**: a miss against the 66-entry wordlist does not mean compliance and it is not legal advice; the desktop app has no off switch.
- **Connecting models / freeform generation was not tested in this round**; dynamic layout frames are not live AI painting; preview scenes (article to video / 3D camera and multi-branch canvas) do not redraw with words, enterprise training is now a dynamic layout; the second drama voice is a local FFmpeg pitch-shift approximation, not a real male voice or dual speech engines; knowledge-to-six-shots was tested only on a short point, not on a multi-thousand-character article.
- **ComfyUI is still verified against a local mock only**: no live GPU ComfyUI has been tested; desktop A/B write-back uses existing assets or a local PNG and does not call ComfyUI directly.
- All timings are single-machine, single-run measurements that vary with load, and are not fixed promises. Builds are unsigned and trigger a SmartScreen prompt on first launch.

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
