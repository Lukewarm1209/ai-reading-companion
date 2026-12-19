#!/usr/bin/env bash
# Zero-dependency automated test runner for macOS / POSIX.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
PORT="${AI_READER_TEST_PORT:-8769}"
LIVE_AI="0"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --port)
      PORT="$2"
      shift 2
      ;;
    --live-ai)
      LIVE_AI="1"
      shift
      ;;
    *)
      shift
      ;;
  esac
done

echo "============================================================"
echo "  AI Reading Companion - Automated Test Suite (macOS/POSIX)"
echo "  Root : $ROOT_DIR"
echo "  Port : $PORT | LiveAI: $LIVE_AI"
echo "============================================================"

echo "[1/2] Shell script syntax checks (bash -n)..."
for sf in "$ROOT_DIR"/scripts/macos/*.sh "$SCRIPT_DIR"/run-tests.sh; do
  bash -n "$sf"
done
echo "  [PASS] All shell scripts passed bash -n"

echo "[2/2] Unified Python stdlib unittest suite (test_backend.py)..."
AI_READER_TEST_PORT="$PORT" AI_READER_TEST_LIVE_AI="$LIVE_AI" python3 "$SCRIPT_DIR/test_backend.py"
