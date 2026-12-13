#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
VENV_DIR="$REPO_ROOT/.venv"
REQ_FILE="$REPO_ROOT/companion-bridge/requirements.txt"
EXT_DIR="$REPO_ROOT/extension"

echo "=== Gemini PDF/PPT Workbench Installer (macOS / Linux) ==="
echo "Repo root: $REPO_ROOT"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js (>=18) is required. Install it from https://nodejs.org/ and retry." >&2
  exit 1
fi
echo "[OK] Node.js detected: $(node -v)"

mkdir -p "$REPO_ROOT/data" "$REPO_ROOT/layouts"

if command -v python3 >/dev/null 2>&1; then
  if [ ! -x "$VENV_DIR/bin/python" ]; then
    echo "[..] Creating Python virtual environment at .venv ..."
    python3 -m venv "$VENV_DIR"
  fi
  echo "[..] Installing Python dependencies (pymupdf, python-pptx, Pillow) ..."
  "$VENV_DIR/bin/python" -m pip install --upgrade pip -q
  "$VENV_DIR/bin/python" -m pip install -r "$REQ_FILE"
  echo "[OK] Python environment ready: $VENV_DIR/bin/python"
else
  echo "[WARN] python3 not found. Core Chrome extension & Chat Vault work, but Live Watch PPT/PDF rendering and layout thumbnails need Python 3.9+."
fi

node --check "$REPO_ROOT/companion-bridge/companion-bridge.mjs"
echo "[OK] companion-bridge.mjs syntax check passed"

bash "$SCRIPT_DIR/start-bridge.sh" start

echo ""
echo "=== Installation Complete ==="
echo "Next step (Chrome):"
echo "  1. Open chrome://extensions/ and enable 'Developer mode'"
echo "  2. Click 'Load unpacked' and select:"
echo "     $EXT_DIR"
echo "  3. Open https://gemini.google.com/ and press F5"
