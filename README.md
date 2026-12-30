<div align="center">

<img src="assets/logo.svg" alt="Antigravity Reveal Logo" width="84" />

# Antigravity Reveal

Native right-click **"Reveal in Explorer / Finder / File Manager"**, **"Open with Default App"**, and **"Copy Path"** for Antigravity chat file links — plus a quick-open **"Open →"** folder submenu for every chat in the sidebar.

**Zero npm dependencies · No `app.asar` patching · Windows / macOS / Linux · 12 languages · 0 agent context tokens**

English · [Русский](README.ru.md)

<img width="237" height="186" alt="image" src="https://github.com/user-attachments/assets/0da8f0a3-d68d-4c24-8c39-ca842175936b" />
<img width="416" height="393" alt="image" src="https://github.com/user-attachments/assets/def73da2-7371-45cd-b7a4-183cdc785cd2" />

</div>

---

## Features

### 1. Chat File & Folder Link Context Menu
Right-click any clickable file or folder link in Antigravity chat (while preserving native **Copy** and any existing items):

- **Reveal in File Explorer** *(Windows)* / **Reveal in Finder** *(macOS)* / **Show in File Manager** *(Linux)* — highlights the target file or folder in your OS file manager (supports `#L10-L20` line anchors and WSL paths).
- **Open with Default App** *(for files)* / **Open Folder** *(for folders)* — opens the file in its default OS application or opens the folder directly.
- **Copy Path** — copies the clean native OS filesystem path to the clipboard.

### 2. Sidebar Chat «Open» Folder Submenu
Right-click any conversation in the left sidebar — right inside the **Copy / Branch / Split** section, a new **Open →** submenu appears showing all existing folders and key files for **that specific chat**:

- **Project Folder (`<name>`)** *(shown when the chat belongs to a workspace; supports multi-root workspaces)*
- **Chat Artifacts** (`~/.gemini/<app>/brain/<id>/`)
- **Scratch Files** (`brain/<id>/scratch/`) *(hidden when empty)*
- **Uploaded Files** (`brain/<id>/.user_uploaded/`) *(hidden when empty)*
- **Logs & Transcript** (`brain/<id>/.system_generated/logs/`) *(hidden when empty)*
- **Tool Outputs** (`brain/<id>/.system_generated/steps/`) *(hidden when empty)*
- **Background Tasks** (`brain/<id>/.system_generated/tasks/`) *(hidden when empty)*
- **Subagents** (`brain/<id>/.system_generated/subagents/`) *(hidden when empty)*
- **Browser Sandbox** (`brain/<id>/browser_sandbox/`) *(hidden when empty)*
- **Media & Screenshots** (`brain/<id>/.tempmediaStorage/`) *(hidden when empty)*
- **Conversation Database (`.db`)** (`conversations/<id>.db`) *(reveals file)*

### 3. Clean, Standalone, Update-Safe Architecture
- **No `app.asar` modification:** injects a tiny in-memory hook via local Chrome DevTools Protocol (`--remote-debugging-port=0`). Survives Antigravity auto-updates untouched.
- **Zero context token overhead:** uses a lightweight 0-tool MCP stdio keep-alive (`tools/list` returns `[]`). Starts automatically with Antigravity and cleanly unmounts all hooks the instant you disable the plugin.
- **Standalone & polite:** auto-provisions `--remote-debugging-port=0` on Windows shortcuts, Linux `.desktop` entries, and Antigravity IDE (`~/.antigravity-ide/argv.json`), while coexisting cleanly with other plugins like `antigravity-usage-monitor`.
- **Automatic i18n (12 languages):** automatically matches Antigravity's active UI language (`en`, `ru`, `uk`, `zh-CN`, `zh-TW`, `ja`, `ko`, `de`, `fr`, `es`, `pt-BR`, `it`) — including `usage-monitor`'s `host-i18n` packs.

---

## Installation

**Requirements:** Node.js 20+ (Node 22+ recommended for built-in `node:sqlite` workspace lookup). No `npm install` needed.

### Windows (PowerShell)

```powershell
git clone https://github.com/Whitebrim/antigravity-reveal.git "$env:USERPROFILE\.gemini\config\plugins\antigravity-reveal"
```

### macOS / Linux

```bash
git clone https://github.com/Whitebrim/antigravity-reveal.git ~/.gemini/config/plugins/antigravity-reveal
```

### First-Time Activation

1. Open **Plugins → Installed** in Antigravity and make sure **Antigravity Reveal** is enabled.
2. **Windows / Linux / Antigravity IDE:** on first run, the plugin automatically adds `--remote-debugging-port=0` to your user-space launcher shortcuts (or `~/.antigravity-ide/argv.json`). Restart Antigravity once if it was not already launched with `--remote-debugging-port=0`.
3. **macOS Desktop:** because `/Applications/Antigravity.app` is Apple code-signed, this plugin **never modifies** files inside `.app`. Launch Antigravity with:
   ```bash
   open -a "Antigravity" --args --remote-debugging-port=0
   ```
   *(Or use the included helper: `./scripts/macos-launch.sh`.)*

> To opt out of automatic shortcut/`argv.json` provisioning, set `AGY_REVEAL_NO_AUTO_LAUNCH_CONFIG=1` in your environment.

---

## Diagnostics & Development

```bash
# Check CDP discovery, DevToolsActivePort, and live injectable targets
npm run doctor

# Manually trigger cross-platform launch configuration
npm run configure-launch

# Run unit tests (zero dependencies)
npm test
```

## Security Model

- The internal helper bridge binds **strictly to `127.0.0.1`** on an ephemeral port.
- Every request requires a per-session **256-bit random token** (`X-Agy-Reveal-Token`) verified via constant-time comparison and a strict loopback `Origin` header check.
- All OS file manager invocations use `child_process.spawn` with `shell: false` (never passing paths through a shell).

## License

[MIT](LICENSE)
