#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DATA_DIR="$REPO_ROOT/data"
PID_FILE="$DATA_DIR/bridge.pid"
OUT_LOG="$DATA_DIR/bridge.out.log"
ERR_LOG="$DATA_DIR/bridge.err.log"
PORT="${GEMINI_COMPANION_PORT:-28797}"

mkdir -p "$DATA_DIR"

stop_bridge() {
  if [ -f "$PID_FILE" ]; then
    OLD_PID="$(cat "$PID_FILE" || true)"
    if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
      kill "$OLD_PID" 2>/dev/null || true
      sleep 0.3
      echo "[OK] Stopped Companion Bridge (PID=$OLD_PID)"
    fi
    rm -f "$PID_FILE"
  fi
}

start_bridge() {
  stop_bridge
  nohup node "$REPO_ROOT/companion-bridge/companion-bridge.mjs" >"$OUT_LOG" 2>"$ERR_LOG" &
  NEW_PID=$!
  echo "$NEW_PID" > "$PID_FILE"

  for _ in $(seq 1 20); do
    sleep 0.3
    if command -v curl >/dev/null 2>&1; then
      RESP="$(curl -fsS "http://127.0.0.1:$PORT/health" 2>/dev/null || true)"
      if echo "$RESP" | grep -q '"ok":true'; then
        echo "[OK] Companion Bridge running (PID=$NEW_PID) at http://127.0.0.1:$PORT/health"
        return 0
      fi
    fi
  done
  echo "[WARN] Bridge started (PID=$NEW_PID), but /health did not respond yet. Check $ERR_LOG"
}

case "${1:-start}" in
  start) start_bridge ;;
  stop) stop_bridge ;;
  restart) start_bridge ;;
  *) echo "Usage: $0 {start|stop|restart}" >&2; exit 1 ;;
esac
