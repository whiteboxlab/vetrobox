<div align="center">
  <img src="docs/assets/vetrobox-icon.png" alt="VetroBox Icon" width="84" height="84" />
  <h1>VetroBox</h1>
  <p>
    <strong>A local-first Windows liquid-glass schedule &amp; human-action anchor workbench for multi-agent workflows</strong>
  </p>
  <p>
    <a href="README.md">简体中文</a> ·
    <a href="#install--one-click-ai-setup">Quick Start</a> ·
    <a href="#features">Features</a> ·
    <a href="#open-vetropack-protocol">VetroPack Protocol</a> ·
    <a href="#build-from-source">Build from Source</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/Windows-10%20%2F%2011-111827?style=flat-square" alt="Windows 10/11" />
    <img src="https://img.shields.io/badge/Tauri%202-Rust%20%2B%20SQLite%20WAL-1F2937?style=flat-square" alt="Tauri 2 + Rust + SQLite WAL" />
    <img src="https://img.shields.io/badge/Graphics-WebGL2%20Dual%20Kawase-374151?style=flat-square" alt="WebGL2 Dual Kawase" />
    <img src="https://img.shields.io/badge/License-MIT-0F766E?style=flat-square" alt="MIT License" />
  </p>
</div>

<p align="center">
  <img src="https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/showcases/01-workbench-dafeiyu.jpg" alt="VetroBox Obsidian Glass Workbench with Dafeiyu 2K live wallpaper pack" width="100%" />
</p>
<p align="center">
  <sub>Screenshots showcase optional community extension packs from <a href="https://github.com/whiteboxlab/vetrobox-packs">whiteboxlab/vetrobox-packs</a> (CC BY-NC-SA 4.0, original designs by ZipZipPipe). The MIT installer ships zero third-party fan-art assets; install any pack in-app via <strong>Studio &amp; Settings → Get Extension Packs</strong>.</sub>
</p>

---

## Why VetroBox

When you run several coding agents at once (Claude Code, Codex, Antigravity, Cursor), every session eventually hands back real-world steps that only a human can finish: requesting an OAuth sandbox key, renewing a domain, booking a passport appointment, or verifying a manual flow. Close the tab and those action items vanish into old transcripts.

VetroBox gathers all of them into one local desktop schedule and task workbench backed by SQLite WAL. No cloud account, no OAuth dance. When you finish a task, jot the outcome in the completion note and your next AI session can read it straight from disk.

---

## Install & One-Click AI Setup

### Option 1: Windows Installer (Recommended)

1. Download `VetroBox_*_x64-setup.exe` from [Releases](https://github.com/whiteboxlab/vetrobox/releases) and install it.
2. Open **Settings → AI Assistants** in the left dock and click **One-Click Auto Setup**.
3. VetroBox scans 30+ mainstream AI coding tools on your machine (**Antigravity, Claude Code, Codex, Grok Build, Devin Desktop, OpenCode, TRAE, Qoder, WorkBuddy, CodeBuddy, ZCode, Kimi Code, MiniMax Code, DeepSeek Harness**, plus the universal `~/.agents/skills/` standard), writes `SKILL.md`, and installs the bundled `vetrobox` CLI (short alias `vb`) into your User `PATH`.
4. **Strongly recommended**: On the same page, click **Copy prompt to add rules to AGENTS.md** and send it to your agent so it merges the collaboration rules cleanly into your global `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` without overwriting existing content. For tools without Skill support, use **Copy guide for other AI** instead.

After setup, you never need to memorize CLI flags. Just tell your agent to add an item to VetroBox or check what is left for today.

### Option 2: Ask Your AI Agent to Install & Configure Everything

Paste this directly into Claude Code, Codex, Antigravity, Grok Build, TRAE, WorkBuddy, or ZCode (see [docs/ai-install.md](docs/ai-install.md)):

```text
Read docs/ai-install.md in GitHub repo whiteboxlab/vetrobox and install VetroBox, the `vb` CLI, and SKILL.md for my current AI tool. After setup, explicitly ask me two things: 1) whether to merge the VetroBox collaboration rules into my global AGENTS.md / CLAUDE.md / GEMINI.md without overwriting existing rules (strongly recommended); 2) whether to download the community pet & 2K wallpaper packs (CC BY-NC-SA 4.0, strictly personal non-commercial use).
```

---

## Features

### Cross-Session Human Action Anchors

List rows stay minimal by default (title, deadline, source agent). Click any task to open its right-side playbook drawer: origin model and session ID, Markdown notes, interactive checklist, clickable URLs, fee/material notes, and a **Completion Note** box. Once done, write the result or click copy-for-AI so any future conversation can pick up right where you left off.

<p align="center">
  <img src="https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/showcases/02-anchor-hajimi.jpg" alt="Cross-Session Human Action Anchor Drawer with Hajimi rainy night 2K pack" width="100%" />
</p>

### 4-State Time Model & 03:00 Non-Destructive Rollover

Real days do not fit cleanly into fixed calendar slots. VetroBox tracks four explicit states:

- **Fixed blocks `[start, end)`**: draggable timetable blocks with 15-minute snapping and edge resizing.
- **Open-ended day blocks `[start, done)`**: anchored start time with a soft fade bottom; actual finish time is recorded when completed.
- **Multi-day ongoing items `[start, ∞)`**: pinned in the left ongoing tab while long tasks stay in flight.
- **Inbox & deadlines**: filter by AI source and drag onto the timetable when ready.

At `03:00` each day (configurable), the logical day rolls over without silently dropping unfinished tasks. Unsettled daily habits and overdue deadlines surface in the top pending pill so you can check them off, snooze them, or log a skip reason. Every write goes through an undoable local audit ledger.

### WebGL2 Liquid Glass, Live Blur Control & Dual Themes

Frosted surfaces are rendered with a zero-dependency **WebGL2 Dual Kawase Blur + SDF rounded-rect** pipeline (with automatic Canvas2D fallback), paired with two neutral themes: **Obsidian Glass** and **Daylight Glass**.

- Drag the blur slider continuously from **`0 px` (crystal clear)** to **`24 px` (deep matte frost)** alongside panel opacity, with atomic double-buffered 2K 24fps live wallpaper switching.
- One-click **Wallpaper Showcase** mode (`Esc` or double-click to return) and a transparent **Desktop Pet** companion window.
- Built-in focus stopwatch in the left dock with pause/resume tracking (paused intervals are excluded from recorded focus minutes).

<table>
  <tr>
    <td width="50%"><img src="https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/showcases/07-blur-clear.jpg" alt="0 px clear liquid glass" /><br /><sub>Blur 0 px (Off) · Crystal-clear view of 2K live wallpaper</sub></td>
    <td width="50%"><img src="https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/showcases/08-blur-frosted.jpg" alt="24 px deep frosted glass" /><br /><sub>Blur 24 px (Heavy Frost) · Distraction-free reading focus</sub></td>
  </tr>
</table>

<p align="center">
  <img src="https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/showcases/03-daylight-daxiaojie.jpg" alt="Daylight Glass theme with Daxiaojie sunset library 2K pack" width="100%" /><br />
  <sub>Daylight Glass Theme · Daxiaojie Sunset Corridor 2K</sub>
</p>

### Local Analytics & Weekly Review

All metrics compute locally from SQLite: a 91-day 1:1 square activity heatmap (scrolled to the newest dates), habit completion rate, planned vs. actual duration, deadline timing offset, breakdown by AI source, weekday distribution, 24-hour rhythm, and skip reasons. Copy a compact summary with one click for weekly AI reviews.

<p align="center">
  <img src="https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/showcases/04-analytics-xiaobailong.jpg" alt="Local Analytics and 91-Day Heatmap with Xiaobailong conservatory 2K pack" width="100%" />
</p>

### 5-State Desktop Pet, Frosted Bubbles & Studio

Collapse the workbench into a click-through transparent desktop companion (remembers your last multi-monitor drag position, defaults cleanly to the bottom-right work area) across 5 animated states (`idle / focus / remind / pout / sleep`). Right-click directly to poke (3 quick pokes trigger a tsundere pout), or act straight from reminder and overdue bubbles (`Complete`, `Snooze 15m`, `Open Detail`, or `Soothe`).

<p align="center">
  <img src="https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/showcases/06-pet-bubbles.jpg" alt="4-character transparent desktop pets with Obsidian and Daylight interactive glass bubbles" width="100%" />
</p>

Manage character packs, live/static wallpapers, continuous blur & translucency sliders, pet previews, the Reminder Center & phrase studio, one-click AI assistant integration (30+ clients + `AGENTS.md` prompt helpers), and `.ics` export from **Settings**:

<p align="center">
  <img src="https://raw.githubusercontent.com/whiteboxlab/vetrobox-packs/main/showcases/05-studio-packs.jpg" alt="Studio & Settings with 4 character packs, 5-state preview, and AI one-click setup" width="100%" />
</p>

---

## Open VetroPack Protocol

This repository ships only the original geometric **Optical Prism** theme under MIT and contains zero third-party fan-art assets.

To add custom live wallpapers or transparent animated desktop pets:

1. **Install in-app via Registry**: Open **Studio & Settings → Get Extension Packs**. The default source points to the separate community pack repository [whiteboxlab/vetrobox-packs](https://github.com/whiteboxlab/vetrobox-packs) (`CC BY-NC-SA 4.0`, personal non-commercial use), or enter any custom `registry.json` URL / import a local `.zip`. Every download checks SHA-256 and blocks zip-slip traversal and zip bombs (`280 MB` / `128` files cap).
2. **Drop a local folder**: Place your pack folder under `%LOCALAPPDATA%\whiteboxlab\VetroBox\data\packs\<pack-id>\` with a `pack.json` manifest. Supports static PNG / WebP, transparent VP9 `.webm` (`yuva420p` + `alpha_mode=1`) across all five states, and MP4 live wallpapers:

```json
{
  "id": "my-companion",
  "name": "My Companion",
  "subtitle": "Custom local pack",
  "accent": "#9AA1AE",
  "renderer": "video",
  "credit": "Artist Name",
  "license": "CC BY-NC-SA 4.0",
  "avatar": "avatar.png",
  "chibi": "chibi.png",
  "chibi_focus": "chibi_focus.png",
  "chibi_remind": "chibi_remind.png",
  "chibi_sleep": "chibi_sleep.png",
  "chibi_pout": "chibi_pout.png",
  "chibi_video": "chibi_idle.webm",
  "chibi_focus_video": "chibi_focus.webm",
  "chibi_remind_video": "chibi_remind.webm",
  "chibi_sleep_video": "chibi_sleep.webm",
  "chibi_pout_video": "chibi_pout.webm",
  "backgrounds": [
    {
      "id": "main",
      "label": "Default Scene",
      "file": "bg.webp",
      "video": "bg_loop.mp4",
      "object_position": "50% center"
    }
  ]
}
```

---

## Build from Source

Requirements: Windows 10/11 (WebView2 included), Node.js 22+, `pnpm`, Rust 1.85+ (MSVC toolchain).

```powershell
# Install frontend dependencies and build
pnpm install
pnpm build

# Run Rust workspace tests (core, CLI, security & pack registry)
cargo test --workspace

# Start Tauri 2 desktop app in dev mode
pnpm tauri dev

# Build clean MIT Windows NSIS installer (bundles release vetrobox.exe)
.\scripts\build-release.ps1
```

---

## Architecture

- **Desktop & Core**: Tauri 2 + Rust Workspace (`crates/vetrobox-core` handles SQLite WAL storage, 03:00 rollover, `.ics` import/export, and local loopback IPC; `crates/vetrobox-cli` shares the same core crate).
- **Frontend**: React 19, TypeScript, Vite 6, Tailwind CSS v4, and a custom WebGL2 Dual Kawase Blur renderer.
- **Async Local Media Protocol**: `vetropack://` serves pack files on a dedicated thread with `ETag` caching, backed by RAM Blob URL preloading and double-buffered video swapping so 2K wallpapers switch without blocking the UI thread.

---

## License

All source code and the built-in Optical Prism theme are released under the [MIT License](LICENSE).
Optional community packs live in separate repositories under their own licenses (such as `CC BY-NC-SA 4.0`).
