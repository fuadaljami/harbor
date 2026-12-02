<div align="center">

<!-- Optional: replace with your app icon -->
<!-- <img src="src-tauri/icons/128x128.png" alt="Harbor Logo" width="80" height="80" /> -->

# Harbor

**A lightweight, edge-docking program & game launcher for Windows.**

Built with Rust, Tauri v2, and React — docks silently to your screen edge and slides out on demand.

[![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D6?logo=windows&logoColor=white)](#download--installation)
[![Release](https://img.shields.io/github/v/release/fuadaljami/harbor?include_prereleases&label=Download&color=5865F2)](https://github.com/fuadaljami/harbor/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-2ea44f.svg)](LICENSE)
[![Built with Tauri v2](https://img.shields.io/badge/Built%20with-Tauri%20v2-24C8DB?logo=tauri&logoColor=white)](https://v2.tauri.app/)

[Features](#-features) • [Download](#-download--installation) • [Shortcuts](#-keyboard-shortcuts) • [Portable Mode](#option-2-portable-mode) • [For Developers](#-for-developers)

</div>

---

<!--
  TIP: Record a 5–10s GIF showing the edge handle sliding open, searching, and launching an app.
  Save it to `docs/demo.gif` and uncomment the block below!
-->

<div align="center">
  <img src="docs/demo.gif" alt="Harbor Launcher Demo" width="760" />
</div>


## ✨ Features

- **Edge-Docking Design** — Sits flush against the left or right edge of your monitor as a minimal `24×84` handle and slides open into a clean `380px` launcher panel.
- **Auto-Discovers Games & Apps** — Automatically scans your **Steam** libraries (ACF/VDF) and **Windows Start Menu** shortcuts, complete with natively extracted `.exe`/`.lnk` icons.
- **Drag-and-Drop Pinning** — Drop any `.exe` or `.lnk` straight from Windows Explorer to pin it, and drag tiles inside Harbor to reorder them.
- **Organized & Keyboard-First** — Filter across **All**, **Games**, **Apps**, and **Tools** with instant search, full arrow-key navigation, and a global hotkey.
- **Built-In Quick Actions** — Bottom control bar with a live clock plus one-click access to **Task Manager**, **Terminal**, **Lock PC**, and **Settings**.
- **Fast & Self-Contained** — Native Rust backend with zero Electron bloat, supporting both a clean per-user installer and a 100% portable mode.

---

## 📥 Download & Installation

> **Requirements:** Windows 10 or Windows 11 (64-bit).

### Option 1: Windows Installer (Recommended)
1. Download the latest **`Harbor_*_x64-setup.exe`** from the [Releases page](https://github.com/fuadaljami/harbor/releases/latest).
2. Run the installer — it installs cleanly per-user (no admin prompt required) and cleans up registry entries automatically on uninstall.
3. Look for the Harbor edge handle on the side of your monitor, or press <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd>.

### Option 2: Portable Mode
Want to keep Harbor on a USB drive or synced folder without touching `%LOCALAPPDATA%`?

1. Extract the portable archive (or copy `harbor.exe` into its own folder).
2. Create an empty file named **`portable.flag`** right next to `harbor.exe`.
3. Launch `harbor.exe` — all config, logs, icon cache, and WebView2 data will stay self-contained inside `<exe_dir>\data\`.

---

## ⌨️ Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd> | Toggle Harbor globally *(configurable in Settings)* |
| <kbd>Ctrl</kbd> + <kbd>K</kbd> or <kbd>/</kbd> | Focus search bar |
| <kbd>↑</kbd> <kbd>↓</kbd> <kbd>←</kbd> <kbd>→</kbd> | Navigate apps & games |
| <kbd>Enter</kbd> | Launch selected item |
| <kbd>Ctrl</kbd> + <kbd>Enter</kbd> | Run selected item **as Administrator** |
| <kbd>Tab</kbd> / <kbd>Shift</kbd> + <kbd>Tab</kbd> | Cycle through categories |
| <kbd>Ctrl</kbd> + <kbd>1</kbd> – <kbd>4</kbd> | Jump directly to **All**, **Games**, **Apps**, or **Tools** |
| <kbd>Esc</kbd> | Layered dismiss *(closes modal → clears search → collapses panel)* |

---

## 🛠️ For Developers

<details>
<summary><strong>Tech Stack & Architecture</strong></summary>

- **Backend (`src-tauri/`):** Rust + Tauri v2, typed `thiserror` error handling, rolling file logs, physical DPI monitor/work-area window docking, native Steam ACF/VDF + `.lnk` scanner (`scanner.rs`), and dual COM STA + GDI icon extraction workers (`win_shell.rs`).
- **Frontend (`src/`):** React, TypeScript, Tailwind CSS v3 (Discord Dark palette), Lucide Icons, Vite, `@dnd-kit` drag-and-drop sorting, typed IPC boundary, and a browser dev mock (`mockIpc.ts`).
- **Installer:** Per-user NSIS bundle with post-uninstall registry cleanup (`src-tauri/nsis/hooks.nsh`).

</details>

<details>
<summary><strong>Data & Storage Paths</strong></summary>

| Mode | Location | Stored Files |
| :--- | :--- | :--- |
| **Installed (Default)** | `%LOCALAPPDATA%\Harbor\` | `config.json`, `logs/`, `icon_cache/` |
| **Portable (`portable.flag`)** | `<exe_dir>\data\` | `config.json`, `logs/`, `icon_cache/`, `webview2/` |

</details>

<details>
<summary><strong>Build from Source</strong></summary>

### Prerequisites
- Windows 10/11 with [WebView2 Runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/)
- [Node.js](https://nodejs.org/) (LTS)
- [Rust toolchain](https://rustup.rs/) + Visual Studio C++ Build Tools

### Clone & Install
```bash
git clone https://github.com/fuadaljami/harbor.git
cd harbor
npm ci
```

### Run in Development Mode
```bash
npm run tauri dev
```

### Build Production Installer (NSIS)
```bash
npm run tauri build
```

</details>

---

## 📄 License

Harbor is open-source software licensed under the [MIT License](LICENSE).
