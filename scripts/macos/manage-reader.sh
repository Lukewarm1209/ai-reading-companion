#!/usr/bin/env bash
# Unified macOS launcher and lifecycle manager for AI Reading Companion.
# Supports: launch (default silent auto-shutdown), start, stop, restart, status, setup, open, interactive.
set -euo pipefail

ACTION="${1:-launch}"
PORT="${AI_READER_PORT:-8765}"
NO_BROWSER="${AI_READER_NO_BROWSER:-0}"
BROWSER_MODE="${AI_READER_BROWSER_MODE:-0}"

shift || true
while [[ $# -gt 0 ]]; do
  case "$1" in
    --port)
      PORT="$2"
      shift 2
      ;;
    --no-browser)
      NO_BROWSER="1"
      shift
      ;;
    --browser)
      BROWSER_MODE="1"
      shift
      ;;
    *)
      shift
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
SERVER_SCRIPT="$ROOT_DIR/server.py"
DATA_DIR="$ROOT_DIR/data"
PID_FILE="$DATA_DIR/server.pid"
AUTH_CACHE_FILE="$DATA_DIR/agy_auth_cache.json"
LOG_FILE="$DATA_DIR/server.log"
ERR_LOG_FILE="$DATA_DIR/server.err.log"
BASE_URL="http://localhost:$PORT"
FAST_API_URL="http://127.0.0.1:$PORT"

mkdir -p "$DATA_DIR"

# Ensure common user/Homebrew binary paths are visible when launched from Finder (.app)
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

init_system_proxy_env() {
  if [[ -n "${HTTP_PROXY:-}" || -n "${HTTPS_PROXY:-}" ]]; then
    return 0
  fi
  if ! command -v scutil >/dev/null 2>&1; then
    return 0
  fi
  local proxy_out http_en http_host http_port https_en https_host https_port
  proxy_out="$(scutil --proxy 2>/dev/null || true)"
  http_en="$(printf '%s\n' "$proxy_out" | awk -F': ' '/HTTPEnable/{print $2; exit}')"
  http_host="$(printf '%s\n' "$proxy_out" | awk -F': ' '/HTTPProxy/{print $2; exit}')"
  http_port="$(printf '%s\n' "$proxy_out" | awk -F': ' '/HTTPPort/{print $2; exit}')"
  https_en="$(printf '%s\n' "$proxy_out" | awk -F': ' '/HTTPSEnable/{print $2; exit}')"
  https_host="$(printf '%s\n' "$proxy_out" | awk -F': ' '/HTTPSProxy/{print $2; exit}')"
  https_port="$(printf '%s\n' "$proxy_out" | awk -F': ' '/HTTPSPort/{print $2; exit}')"

  if [[ "$http_en" == "1" && -n "$http_host" && -n "$http_port" ]]; then
    export HTTP_PROXY="http://${http_host}:${http_port}"
  fi
  if [[ "$https_en" == "1" && -n "$https_host" && -n "$https_port" ]]; then
    export HTTPS_PROXY="http://${https_host}:${https_port}"
  fi
  if [[ -z "${HTTP_PROXY:-}" && -n "${HTTPS_PROXY:-}" ]]; then
    export HTTP_PROXY="$HTTPS_PROXY"
  fi
  if [[ -z "${HTTPS_PROXY:-}" && -n "${HTTP_PROXY:-}" ]]; then
    export HTTPS_PROXY="$HTTP_PROXY"
  fi
}

find_python3() {
  local cand
  for cand in "$(command -v python3 2>/dev/null || true)" "/opt/homebrew/bin/python3" "/usr/local/bin/python3" "/usr/bin/python3"; do
    if [[ -n "$cand" && -x "$cand" ]]; then
      printf '%s' "$cand"
      return 0
    fi
  done
  return 1
}

find_agy_bin() {
  local cand
  for cand in "$(command -v agy 2>/dev/null || true)" "$HOME/.local/bin/agy" "/opt/homebrew/bin/agy" "/usr/local/bin/agy"; do
    if [[ -n "$cand" && -x "$cand" ]]; then
      printf '%s' "$cand"
      return 0
    fi
  done
  return 1
}

is_agy_cached_signed_in() {
  local agy_bin="$1"
  [[ -f "$AUTH_CACHE_FILE" ]] || return 1
  local py3
  py3="$(find_python3 || true)"
  [[ -n "$py3" ]] || return 1
  "$py3" - "$AUTH_CACHE_FILE" "$agy_bin" <<'PY' >/dev/null 2>&1
import json, sys, datetime
path, agy = sys.argv[1], sys.argv[2]
with open(path, "r", encoding="utf-8") as f:
    obj = json.load(f)
if obj.get("agyPath") != agy or obj.get("signedIn") is not True:
    sys.exit(1)
ts = str(obj.get("checkedAtUtc") or "").replace("Z", "+00:00")
dt = datetime.datetime.fromisoformat(ts)
age = (datetime.datetime.now(datetime.timezone.utc) - dt.astimezone(datetime.timezone.utc)).total_seconds()
sys.exit(0 if age < 86400 else 1)
PY
}

write_agy_auth_cache() {
  local agy_bin="$1"
  local signed_flag="$2"
  local py3
  py3="$(find_python3 || true)"
  [[ -n "$py3" ]] || return 0
  "$py3" - "$AUTH_CACHE_FILE" "$agy_bin" "$signed_flag" <<'PY' >/dev/null 2>&1 || true
import json, sys, datetime
path, agy, flag = sys.argv[1], sys.argv[2], sys.argv[3] == "1"
obj = {"agyPath": agy, "signedIn": flag, "checkedAtUtc": datetime.datetime.now(datetime.timezone.utc).isoformat()}
with open(path, "w", encoding="utf-8") as f:
    json.dump(obj, f)
PY
}

is_agy_signed_in() {
  local agy_bin="$1"
  local out rc=0
  out="$("$agy_bin" login --status 2>/dev/null)" || rc=$?
  if [[ "$out" == *"Signed in"* || "$rc" -eq 0 ]]; then
    write_agy_auth_cache "$agy_bin" "1"
    return 0
  fi
  write_agy_auth_cache "$agy_bin" "0"
  return 1
}

install_agy_cli() {
  echo "Installing official Antigravity CLI (agy)..."
  curl -fsSL https://antigravity.google/cli/install.sh | bash
  find_agy_bin || true
}

ensure_antigravity_cli() {
  local allow_interactive="${1:-0}"
  if [[ -n "${ANTIGRAVITY_LS_ADDRESS:-}" && -n "${ANTIGRAVITY_CSRF_TOKEN:-}" ]]; then
    return 0
  fi
  local agy_bin
  agy_bin="$(find_agy_bin || true)"
  if [[ -z "$agy_bin" ]]; then
    if [[ "$allow_interactive" == "1" ]]; then
      agy_bin="$(install_agy_cli)"
    else
      return 1
    fi
  fi
  if [[ -z "$agy_bin" ]]; then
    echo "Warning: Antigravity CLI could not be installed automatically."
    return 1
  fi
  if is_agy_signed_in "$agy_bin"; then
    return 0
  fi
  if [[ "$allow_interactive" == "1" ]]; then
    echo "Antigravity CLI is installed but not signed in yet. Launching sign-in..."
    "$agy_bin" login || true
    is_agy_signed_in "$agy_bin"
    return $?
  fi
  return 1
}

get_health_json() {
  curl -fsS --noproxy '*' --connect-timeout 0.5 --max-time 1.5 "$FAST_API_URL/api/health" 2>/dev/null || true
}

is_server_running() {
  local h
  h="$(get_health_json)"
  [[ "$h" == *'"ok":'*'true'* ]]
}

find_desktop_app_bundle() {
  local cand
  for cand in "$ROOT_DIR/.runtime/desktop/AI Reader.app" "$ROOT_DIR/src-tauri/target/release/bundle/macos/AI Reader.app"; do
    if [[ -d "$cand" ]]; then
      printf '%s' "$cand"
      return 0
    fi
  done
  return 1
}

launch_desktop_app() {
  local bundle
  bundle="$(find_desktop_app_bundle || true)"
  if [[ -n "$bundle" ]]; then
    AI_READER_PORT="$PORT" open "$bundle"
    return 0
  fi
  return 1
}

open_reader_browser() {
  if [[ "$NO_BROWSER" == "1" ]]; then
    return 0
  fi
  # Prefer Microsoft Edge for the richest selection of free multilingual neural TTS voices
  if [[ -d "/Applications/Microsoft Edge.app" ]]; then
    open -a "/Applications/Microsoft Edge.app" "$BASE_URL/" >/dev/null 2>&1 || open "$BASE_URL/" >/dev/null 2>&1 || true
  elif [[ -d "$HOME/Applications/Microsoft Edge.app" ]]; then
    open -a "$HOME/Applications/Microsoft Edge.app" "$BASE_URL/" >/dev/null 2>&1 || open "$BASE_URL/" >/dev/null 2>&1 || true
  else
    open "$BASE_URL/" >/dev/null 2>&1 || true
  fi
}

start_reader_service() {
  local enable_autostop="${1:-0}"
  if is_server_running; then
    echo "Reader is already running at $BASE_URL/."
    open_reader_browser
    return 0
  fi

  local py3
  py3="$(find_python3 || true)"
  if [[ -z "$py3" ]]; then
    echo "Error: python3 not found. Run 'xcode-select --install' or install Python 3." >&2
    if command -v osascript >/dev/null 2>&1; then
      osascript -e 'display dialog "Python 3 is required to run AI Reader on macOS. Please run: xcode-select --install" buttons {"OK"} default button "OK" with icon caution' >/dev/null 2>&1 || true
    fi
    return 1
  fi

  local args=("$SERVER_SCRIPT" "--port" "$PORT")
  if [[ "$enable_autostop" == "1" ]]; then
    args+=("--auto-shutdown")
  fi
  if [[ "$NO_BROWSER" != "1" ]]; then
    args+=("--open-browser")
  fi

  echo "Starting AI Reading Companion server on $BASE_URL ..."
  nohup "$py3" "${args[@]}" >"$LOG_FILE" 2>"$ERR_LOG_FILE" </dev/null &

  local i
  for i in $(seq 1 80); do
    sleep 0.1
    if is_server_running; then
      echo "Reader started at $BASE_URL/"
      return 0
    fi
  done

  echo "Error: Timed out waiting for Reader at $BASE_URL/api/health." >&2
  return 1
}

stop_reader_service() {
  local recorded_pid=""
  if [[ -f "$PID_FILE" ]]; then
    recorded_pid="$(tr -d '[:space:]' <"$PID_FILE" || true)"
  fi

  if is_server_running; then
    echo "Stopping Reader server..."
    curl -fsS --noproxy '*' --connect-timeout 0.5 --max-time 2 -X POST "$FAST_API_URL/api/shutdown" >/dev/null 2>&1 || true
    local i
    for i in $(seq 1 20); do
      sleep 0.1
      if ! is_server_running; then
        break
      fi
    done
  fi

  if [[ -n "$recorded_pid" && "$recorded_pid" =~ ^[0-9]+$ ]]; then
    local proc_comm=""
    proc_comm="$(ps -p "$recorded_pid" -o comm= 2>/dev/null || true)"
    if [[ "$proc_comm" == *python* || "$proc_comm" == *Python* ]]; then
      kill "$recorded_pid" 2>/dev/null || true
      sleep 0.3
      kill -9 "$recorded_pid" 2>/dev/null || true
    fi
  fi
  rm -f "$PID_FILE"
  echo "Reader server stopped."
}

show_status() {
  local h agy_bin
  h="$(get_health_json)"
  agy_bin="$(find_agy_bin || true)"
  echo "======================================================"
  echo "  AI Reading Companion - macOS Service Manager"
  echo "======================================================"
  if [[ "$h" == *'"ok":'*'true'* ]]; then
    echo "  Reader Server   : RUNNING  $BASE_URL/"
    echo "  Health JSON     : $h"
  else
    echo "  Reader Server   : STOPPED"
    echo "  Antigravity CLI : ${agy_bin:-Not installed}"
  fi
  echo "  System Proxy    : ${HTTPS_PROXY:-(direct / none)}"
  echo "======================================================"
}

init_system_proxy_env

case "$ACTION" in
  launch)
    # Silent double-click flow from AI Reader.app: prefer native desktop app when built
    if is_server_running; then
      if [[ "$BROWSER_MODE" != "1" && "$NO_BROWSER" != "1" ]] && launch_desktop_app; then
        exit 0
      fi
      open_reader_browser
      exit 0
    fi

    if [[ -z "${ANTIGRAVITY_LS_ADDRESS:-}" || -z "${ANTIGRAVITY_CSRF_TOKEN:-}" ]]; then
      AGY_BIN="$(find_agy_bin || true)"
      if [[ -z "$AGY_BIN" ]] || { ! is_agy_cached_signed_in "$AGY_BIN" && ! is_agy_signed_in "$AGY_BIN"; }; then
        if [[ "$NO_BROWSER" != "1" ]] && command -v osascript >/dev/null 2>&1; then
          # Open Terminal only for one-time Antigravity CLI installation or Google sign-in
          osascript -e "tell application \"Terminal\" to do script \"'$SCRIPT_DIR/manage-reader.sh' setup && '$SCRIPT_DIR/manage-reader.sh' launch\"" -e 'tell application "Terminal" to activate' >/dev/null 2>&1 || true
          exit 0
        fi
      fi
    fi

    if [[ "$BROWSER_MODE" != "1" && "$NO_BROWSER" != "1" ]] && launch_desktop_app; then
      exit 0
    fi

    start_reader_service 1
    ;;
  setup)
    if ensure_antigravity_cli 1; then
      echo "Antigravity CLI is installed and signed in."
      exit 0
    else
      echo "Antigravity CLI setup incomplete." >&2
      exit 1
    fi
    ;;
  status)
    show_status
    is_server_running
    ;;
  open)
    open_reader_browser
    ;;
  start)
    ensure_antigravity_cli 0 || true
    start_reader_service 0
    ;;
  stop)
    stop_reader_service
    ;;
  restart)
    stop_reader_service
    ensure_antigravity_cli 0 || true
    start_reader_service 0
    ;;
  interactive)
    ensure_antigravity_cli 1 || true
    if ! is_server_running; then
      start_reader_service 0 || true
    else
      open_reader_browser
    fi
    while true; do
      show_status
      echo "  [1] Open Reader in Browser (Edge preferred)"
      echo "  [2] Restart Reader & Refresh Antigravity Status"
      echo "  [3] Stop Reader Service"
      echo "  [4] Antigravity Sign-In / Re-check (agy login)"
      echo "  [5] View Recent Server Logs"
      echo "  [6] Build / Launch Native Desktop App (Tauri v2)"
      echo "  [0] Exit Panel"
      echo ""
      read -r -p "Select an option [0-6]: " choice
      case "$choice" in
        1) open_reader_browser ;;
        2)
          stop_reader_service
          ensure_antigravity_cli 0 || true
          start_reader_service 0 || true
          curl -fsS --noproxy '*' --max-time 10 "$BASE_URL/api/antigravity/status?refresh=1" >/dev/null 2>&1 || true
          ;;
        3) stop_reader_service ;;
        4)
          ensure_antigravity_cli 1 || true
          curl -fsS --noproxy '*' --max-time 10 "$BASE_URL/api/antigravity/status?refresh=1" >/dev/null 2>&1 || true
          ;;
        5)
          echo "--- server.log (last 20 lines) ---"
          [[ -f "$LOG_FILE" ]] && tail -n 20 "$LOG_FILE" || echo "(empty)"
          echo "--- server.err.log (last 20 lines) ---"
          [[ -f "$ERR_LOG_FILE" ]] && tail -n 20 "$ERR_LOG_FILE" || echo "(empty)"
          read -r -p "Press Enter to continue..." _
          ;;
        6)
          if ! launch_desktop_app; then
            if [[ -x "$SCRIPT_DIR/build-desktop.sh" ]]; then
              "$SCRIPT_DIR/build-desktop.sh"
              launch_desktop_app || true
            fi
          fi
          ;;
        0) exit 0 ;;
        *) echo "Invalid selection." ;;
      esac
    done
    ;;
  *)
    echo "Usage: $0 [launch|start|stop|restart|status|setup|open|interactive] [--port 8765] [--no-browser] [--browser]" >&2
    exit 1
    ;;
esac
