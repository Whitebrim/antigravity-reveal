<div align="center">

<img src="assets/logo.svg" alt="Antigravity Reveal Logo" width="84" />

# Antigravity Reveal

Native right-click **"Reveal in Explorer / Finder / File Manager"**, **"Open with Default App"**, and **"Copy Path"** for Antigravity chat file links — plus a quick-open **"Open →"** folder submenu for every chat in the sidebar.

[![Release](https://img.shields.io/github/v/release/Whitebrim/antigravity-reveal?style=flat-square&color=3b82f6&sort=semver)](https://github.com/Whitebrim/antigravity-reveal/releases/latest)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0%20npm%20packages-10b981?style=flat-square)](#installation)
[![Context Overhead](https://img.shields.io/badge/context%20tokens-0-0ea5e9?style=flat-square)](#how-it-works)
[![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-6366f1?style=flat-square)](#installation)
[![Languages](https://img.shields.io/badge/i18n-12%20languages-8b5cf6?style=flat-square)](#features)
[![License: MIT](https://img.shields.io/badge/license-MIT-f59e0b?style=flat-square)](LICENSE)

English · [Русский](README.ru.md)

[Features](#features) · [Installation](#installation) · [How It Works](#how-it-works) · [FAQ](#faq) · [Download ZIP](https://github.com/Whitebrim/antigravity-reveal/releases/latest/download/antigravity-reveal.zip)

<br />

<table>
  <tr>
    <td align="center" valign="middle" width="44%">
      <img src="https://github.com/user-attachments/assets/ba7068b4-5fa0-42af-bbac-f3f273cbeaa3" width="280" alt="Right-click menu on a file link in Antigravity chat" />
      <br />
      <sub><b>Chat file link</b></sub>
    </td>
    <td align="center" valign="middle" width="56%" rowspan="2">
      <img src="https://github.com/user-attachments/assets/def73da2-7371-45cd-b7a4-183cdc785cd2" width="416" alt="Sidebar chat context menu with Open folder submenu" />
      <br /><br />
      <sub><b>Sidebar chat «Open» folder submenu</b></sub>
    </td>
  </tr>
  <tr>
    <td align="center" valign="middle">
      <img src="https://github.com/user-attachments/assets/db589ff1-100e-4d10-9333-a8f9a56fc3af" width="280" alt="Right-click menu on a folder link in Antigravity chat" />
      <br />
      <sub><b>Chat folder link</b></sub>
    </td>
  </tr>
</table>

</div>

---

## Why?

Right-clicking a clickable file or folder link in Google Antigravity chat normally only shows **Copy** — there is no built-in way to jump straight to that file in Explorer/Finder, open it in your default app, copy its OS path, or open a chat's artifacts/scratch/logs folders from the sidebar.

**Antigravity Reveal** adds all of these natively right into Antigravity's own context menus, **without patching `app.asar`**, **without breaking updates**, and **without consuming a single context token**.

---

## Features

### 1. Chat File & Folder Link Context Menu
Right-click any clickable file or folder pill in Antigravity chat (native **Copy** and all existing items stay intact):

- **For files:**
  - **Reveal in File Explorer** *(Windows)* · **Reveal in Finder** *(macOS)* · **Show in File Manager** *(Linux)* — highlights the file in your OS file manager (automatically strips `#L10-L20` line anchors and handles WSL paths).
  - **Open with Default App** — opens the file in its default OS application.
  - **Copy Path** — copies the clean native OS filesystem path to your clipboard.
- **For folders:**
  - **Open Folder** — opens the folder directly in Explorer / Finder / File Manager.
  - **Copy Path** — copies the clean native OS folder path to your clipboard.

### 2. Sidebar Chat «Open» Folder Submenu
Right-click any conversation in the left sidebar — **or click its `⋯` menu button** — and right inside the **Copy / Fork / Split** section, an **Open →** submenu lists every existing folder for **that specific chat** (with matching native icons in the `⋯` dropdown; empty optional folders are hidden automatically):

| Group | Menu Item | Location | Action |
| :--- | :--- | :--- | :--- |
| **Project** | **Project Folder (`<name>`)** | Workspace URI(s) of the chat *(multi-root supported)* | Open folder |
| **Chat** | **Chat Artifacts** | `~/.gemini/<app>/brain/<id>/` | Open folder |
| | **Scratch Files** *(when non-empty)* | `brain/<id>/scratch/` | Open folder |
| | **Uploaded Files** *(when non-empty)* | `brain/<id>/.user_uploaded/` | Open folder |
| **Diagnostics** | **Logs & Transcript** *(when non-empty)* | `brain/<id>/.system_generated/logs/` | Open folder |
| | **Tool Outputs** *(when non-empty)* | `brain/<id>/.system_generated/steps/` | Open folder |
| | **Background Tasks** *(when non-empty)* | `brain/<id>/.system_generated/tasks/` | Open folder |
| | **Subagents** *(when non-empty)* | `brain/<id>/.system_generated/subagents/` | Open folder |
| | **Browser Sandbox** *(when non-empty)* | `brain/<id>/browser_sandbox/` | Open folder |
| | **Media & Screenshots** *(when non-empty)* | `brain/<id>/.tempmediaStorage/` | Open folder |
| | **Conversation Database (`.db`)** | `conversations/<id>.db` | Reveal file |

### 3. Automatic Localization (12 Languages)
Automatically matches Antigravity's active UI language (including `antigravity-usage-monitor` `host-i18n` packs):
`en`, `ru`, `uk`, `zh-CN`, `zh-TW`, `ja`, `ko`, `de`, `fr`, `es`, `pt-BR`, `it`.

---

## Installation

**Requirements:** Node.js 20+ *(Node 22+ recommended for built-in `node:sqlite` workspace lookup)*. **No `npm install` needed.**

### Option 1: One-Line ZIP Install (No Git Required)

**Windows (PowerShell):**
```powershell
$p = "$env:USERPROFILE\.gemini\config\plugins"
New-Item -ItemType Directory -Path $p -Force | Out-Null
Invoke-WebRequest "https://github.com/Whitebrim/antigravity-reveal/releases/latest/download/antigravity-reveal.zip" -OutFile "$env:TEMP\antigravity-reveal.zip"
Expand-Archive "$env:TEMP\antigravity-reveal.zip" -DestinationPath $p -Force
```

**macOS / Linux:**
```bash
mkdir -p ~/.gemini/config/plugins
curl -fsSL "https://github.com/Whitebrim/antigravity-reveal/releases/latest/download/antigravity-reveal.zip" -o /tmp/antigravity-reveal.zip
unzip -o /tmp/antigravity-reveal.zip -d ~/.gemini/config/plugins
```

### Option 2: Git Clone

**Windows (PowerShell):**
```powershell
git clone https://github.com/Whitebrim/antigravity-reveal.git "$env:USERPROFILE\.gemini\config\plugins\antigravity-reveal"
```

**macOS / Linux:**
```bash
git clone https://github.com/Whitebrim/antigravity-reveal.git ~/.gemini/config/plugins/antigravity-reveal
```

### First-Time Activation

1. Open **Plugins → Installed** in Antigravity and make sure **Antigravity Reveal** is enabled.
2. **Windows / Linux / Antigravity IDE:** on first start, the plugin automatically adds `--remote-debugging-port=0` to your user-space launcher shortcuts (or `~/.antigravity-ide/argv.json`). Restart Antigravity once if it was not already launched with `--remote-debugging-port=0`.
3. **macOS Desktop:** because `/Applications/Antigravity.app` is Apple code-signed, this plugin **never modifies** files inside `.app`. Launch Antigravity with:
   ```bash
   open -a "Antigravity" --args --remote-debugging-port=0
   ```
   *(Or run the included `./scripts/macos-launch.sh` helper.)*

> To opt out of automatic shortcut/`argv.json` provisioning, set `AGY_REVEAL_NO_AUTO_LAUNCH_CONFIG=1`.

---

## How It Works

- **No `app.asar` patching:** connects over local Chrome DevTools Protocol (`DevToolsActivePort` on `127.0.0.1`) and injects a lightweight, self-cleaning hook in memory — survives Antigravity auto-updates untouched.
- **0 context tokens:** registers as a 0-tool MCP stdio keep-alive (`tools/list` returns `[]`), spawns automatically with Antigravity (Desktop App & IDE), creates no extra sidebar tabs, and cleanly disposes all hooks the instant you toggle the plugin off.
- **Standalone & polite:** works completely independently and coexists cleanly with `antigravity-usage-monitor` and other plugins.
- **Strict local security:** internal bridge binds strictly to `127.0.0.1` on an ephemeral port, enforces a per-session 256-bit random token (`X-Agy-Reveal-Token`) + strict loopback `Origin` check, and spawns OS file managers with `shell: false`.

---

## FAQ

**Does it conflict with `antigravity-usage-monitor`?**
No. Both plugins coexist cleanly, share the same `--remote-debugging-port=0` launch flag without duplicating it, use isolated namespaces, and `antigravity-reveal` even syncs its menu language with `usage-monitor`'s `host-i18n` packs.

**I enabled the plugin, but the extra menu items aren't showing yet.**
Run `npm run doctor` inside the plugin folder to see whether Antigravity was launched with `--remote-debugging-port=0`. On Windows/Linux/IDE, one restart after first enable activates the configured shortcut/`argv.json`.

**How do I run tests or diagnostics?**
```bash
npm run doctor            # Check CDP port discovery and live Antigravity targets
npm run configure-launch  # Manually configure --remote-debugging-port=0
npm test                  # Run all 25 unit tests (zero dependencies)
```

## License

[MIT](LICENSE)
