# AGENT_INSTALL.md — Automated Installation Protocol for AI Agents

This document is designed for local AI Agents (Claude Code, Gemini CLI, Cursor, Codex, Antigravity, Windsurf, etc.) to install and verify **Gemini PDF/PPT Workbench** autonomously and idempotently.

## Goal
Clone the repository, install the optional Python virtual environment for Live Watch & layout thumbnails, start the local Companion Bridge on `127.0.0.1:28797`, verify `/health` and auto-generated `extension/companion-config.js`, and give the user the exact path to load `extension/` in Chrome.

---

## Step 1: Clone the Repository
Choose a clean local workspace directory (e.g. `~/gemini-pdf-ppt-workbench` or the user's preferred folder) and clone:

```bash
git clone https://github.com/mr-apm/gemini-pdf-ppt-workbench.git
cd gemini-pdf-ppt-workbench
```

If already cloned, pull the latest changes instead:
```bash
git pull --ff-only
```

---

## Step 2: Run the Platform Installer

### On Windows (PowerShell)
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```
*(Pass `-SkipPython` if the user only needs the browser extension + Chat Vault without PPT/PDF Live Watch.)*

### On macOS / Linux (Bash)
```bash
bash ./scripts/install.sh
```

What the installer does automatically:
1. Verifies `node` (>= 18) is available.
2. Creates `./data` and `./layouts` directories.
3. If `python` / `python3` is available, creates `./.venv` and installs `pymupdf`, `python-pptx`, and `Pillow` from `companion-bridge/requirements.txt`.
4. Runs `node --check companion-bridge/companion-bridge.mjs`.
5. Starts `companion-bridge/companion-bridge.mjs` in the background, which automatically generates a random local token at `data/hub-data/companion-token.txt` and writes `extension/companion-config.js`.

---

## Step 3: Verify Installation (MANDATORY)

Run the following checks before reporting completion to the user:

1. **Check Companion Bridge `/health`**:
   - Windows: `Invoke-RestMethod http://127.0.0.1:28797/health`
   - macOS/Linux: `curl -fsS http://127.0.0.1:28797/health`
   - Expected JSON: `{"ok": true, ...}`
2. **Check `extension/companion-config.js` exists** (confirming token sync succeeded; do NOT print the token value to the user or logs).
3. **Check `extension/manifest.json` is valid JSON**.

---

## Step 4: Final Handoff to the User

Because Chrome security prevents CLI scripts from silently loading unpacked extensions into an active Chrome profile, present these exact 3 steps to the user with the **resolved absolute path** to `extension/`:

1. Open `chrome://extensions/` in Chrome and enable **Developer mode** (top-right toggle).
2. Click **Load unpacked** and select: `<ABSOLUTE_PATH_TO_REPO>/extension`
3. Open `https://gemini.google.com/` and press **F5**.
   - Shortcuts: `Alt+A` (Canvas box annotation), `Alt+S` (Capture preview page to workbench), `Alt+B` (Toggle Chat Vault sidebar).
   - Optional: Drop your own PPT layout reference images (`.png`/`.jpg`) into `<ABSOLUTE_PATH_TO_REPO>/layouts/` to use the Layout Library tab inside the workbench.
