#!/usr/bin/env bash
# Native macOS Tauri v2 Desktop App (.app and optional .dmg) builder for AI Reading Companion.
set -euo pipefail

MAKE_DMG=0
for arg in "$@"; do
  case "$arg" in
    --dmg) MAKE_DMG=1 ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
ICON_SCRIPT="$ROOT_DIR/scripts/generate-tauri-icons.py"
CARGO_TOML="$ROOT_DIR/src-tauri/Cargo.toml"
OUT_DIR="$ROOT_DIR/.runtime/desktop"
APP_BUNDLE="$OUT_DIR/AI Reader.app"

export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

echo "[1/5] Generating Tauri v2 RGBA PNG and ICNS icons..."
python3 "$ICON_SCRIPT"

if ! command -v cargo >/dev/null 2>&1; then
  echo "[2/5] Installing user-space Rust stable toolchain via rustup..."
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --no-modify-path
  export PATH="$HOME/.cargo/bin:$PATH"
else
  echo "[2/5] Found Cargo: $(command -v cargo)"
fi

echo "[3/5] Compiling native Tauri v2 macOS release binary..."
cargo build --release --manifest-path "$CARGO_TOML"

BIN_PATH="$ROOT_DIR/src-tauri/target/release/ai-reader-desktop"
if [[ ! -x "$BIN_PATH" ]]; then
  echo "Error: compiled binary missing at $BIN_PATH" >&2
  exit 1
fi

echo "[4/5] Assembling macOS AI Reader.app bundle..."
rm -rf "$APP_BUNDLE"
mkdir -p "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources/backend" "$APP_BUNDLE/Contents/Resources/scripts/macos"
cp "$BIN_PATH" "$APP_BUNDLE/Contents/MacOS/ai-reader-desktop"
chmod +x "$APP_BUNDLE/Contents/MacOS/ai-reader-desktop"
cp "$ROOT_DIR/src-tauri/icons/icon.icns" "$APP_BUNDLE/Contents/Resources/icon.icns"
cp "$ROOT_DIR/server.py" "$APP_BUNDLE/Contents/Resources/server.py"
cp "$ROOT_DIR/backend/"*.py "$APP_BUNDLE/Contents/Resources/backend/"
cp -R "$ROOT_DIR/public" "$APP_BUNDLE/Contents/Resources/public"
if [[ -f "$ROOT_DIR/scripts/macos/render-pdf.jxa" ]]; then
  cp "$ROOT_DIR/scripts/macos/render-pdf.jxa" "$APP_BUNDLE/Contents/Resources/scripts/macos/render-pdf.jxa"
fi

cat >"$APP_BUNDLE/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>AI Reader</string>
  <key>CFBundleExecutable</key>
  <string>ai-reader-desktop</string>
  <key>CFBundleIconFile</key>
  <string>icon</string>
  <key>CFBundleIdentifier</key>
  <string>com.aireadingcompanion.desktop</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>AI Reader</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>2.1.0</string>
  <key>CFBundleVersion</key>
  <string>2.1.0</string>
  <key>LSMinimumSystemVersion</key>
  <string>11.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSMicrophoneUsageDescription</key>
  <string>AI Reading Companion uses the microphone for live AI tutor voice questions, oral coaching, and shadowing pronunciation evaluation.</string>
</dict>
</plist>
PLIST

if command -v codesign >/dev/null 2>&1; then
  codesign --force --deep --sign - "$APP_BUNDLE" >/dev/null 2>&1 || true
fi

if [[ "$MAKE_DMG" == "1" ]] && command -v hdiutil >/dev/null 2>&1; then
  DMG_PATH="$OUT_DIR/AI-Reader-macOS.dmg"
  DMG_STAGE="$(mktemp -d)"
  trap 'rm -rf "$DMG_STAGE"' EXIT
  cp -R "$APP_BUNDLE" "$DMG_STAGE/AI Reader.app"
  ln -s /Applications "$DMG_STAGE/Applications"
  rm -f "$DMG_PATH"
  hdiutil create -volname "AI Reader" -srcfolder "$DMG_STAGE" -ov -format UDZO "$DMG_PATH" >/dev/null
  echo "Created DMG: $DMG_PATH"
fi

echo "[5/5] DESKTOP_BUILD_OK bundle=$APP_BUNDLE"
