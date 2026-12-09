#!/bin/bash
# Builds RecordNotes.app: a Mac app that keeps the RecordNotes notebook in its own Chrome window.
# Usage: ./build-app.sh            (builds into ./build and installs to /Applications)
set -euo pipefail

# Your notebook link, saved by ../setup.sh (or set NOTEBOOK_URL yourself).
NOTEBOOK_URL="${NOTEBOOK_URL:-$(cat "$(dirname "$0")/notebook-url.txt" 2>/dev/null || true)}"
if [ -z "$NOTEBOOK_URL" ]; then echo "No notebook link yet: run ./setup.sh <your notebook link> from the repo folder (see README.md)." >&2; exit 1; fi
APP_NAME="RecordNotes"
HERE="$(cd "$(dirname "$0")" && pwd)"
BUILD="$HERE/build"
APP="$BUILD/$APP_NAME.app"

rm -rf "$BUILD"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

# Icon
swift "$HERE/make-icon.swift" "$BUILD/icon.png" >/dev/null
ICONSET="$BUILD/AppIcon.iconset"
mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
  sips -z $s $s "$BUILD/icon.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s*2)) $((s*2)) "$BUILD/icon.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"

# App: a small native launcher (see RecordNotesApp.swift)
swiftc -O "$HERE/RecordNotesApp.swift" -o "$APP/Contents/MacOS/$APP_NAME" -framework Cocoa -framework IOKit -framework CoreAudio -framework AVFoundation
chmod +x "$APP/Contents/MacOS/$APP_NAME"

# Planner link: the native messaging helper and the RecordNotes Bridge extension (see bridge/)
swiftc -O "$HERE/bridge/RNBridgeHost.swift" -o "$APP/Contents/MacOS/rn-bridge"
chmod +x "$APP/Contents/MacOS/rn-bridge"

# Voice memo transcriber (on-device speech model; see RNTranscribe.swift)
swiftc -O "$HERE/RNTranscribe.swift" -o "$APP/Contents/MacOS/rn-transcribe" -framework Speech -framework AVFoundation
chmod +x "$APP/Contents/MacOS/rn-transcribe"
cp -R "$HERE/bridge/extension" "$APP/Contents/Resources/BridgeExtension"
cp "$HERE/filer.sh" "$APP/Contents/Resources/filer.sh"
chmod +x "$APP/Contents/Resources/filer.sh"
cp "$HERE/codecheck.py" "$APP/Contents/Resources/codecheck.py"

cat > "$APP/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>$APP_NAME</string>
  <key>CFBundleDisplayName</key><string>$APP_NAME</string>
  <key>CFBundleIdentifier</key><string>local.recordnotes.launcher</string>
  <key>CFBundleExecutable</key><string>$APP_NAME</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>RNNotebookURL</key><string>$NOTEBOOK_URL</string>
  <key>NSAppleEventsUsageDescription</key><string>RecordNotes texts you through Messages if listening stops during a lecture.</string>
  <key>NSSpeechRecognitionUsageDescription</key><string>RecordNotes transcribes the voice memos you put in its inbox, on this Mac, so it can take notes from them.</string>
  <key>NSMicrophoneUsageDescription</key><string>RecordNotes listens to the lecture so it can take notes.</string>
</dict>
</plist>
EOF

rm -rf "$ICONSET"

# Ad-hoc signature so macOS remembers the folder permissions you grant RecordNotes.
codesign --force --deep -s - "$APP" >/dev/null 2>&1 || true

# Install
rm -rf "/Applications/$APP_NAME.app"
cp -R "$APP" "/Applications/$APP_NAME.app"
touch "/Applications/$APP_NAME.app"
echo "Installed /Applications/$APP_NAME.app"

# Desktop shortcut to the one copy in Applications
rm -rf "$HOME/Desktop/$APP_NAME.app"
ln -s "/Applications/$APP_NAME.app" "$HOME/Desktop/$APP_NAME.app"
echo "Linked $HOME/Desktop/$APP_NAME.app -> /Applications/$APP_NAME.app"

# Pin to the Dock (once)
if ! defaults read com.apple.dock persistent-apps 2>/dev/null | grep -q "/Applications/$APP_NAME.app"; then
  defaults write com.apple.dock persistent-apps -array-add "<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key><string>file:///Applications/$APP_NAME.app/</string><key>_CFURLStringType</key><integer>15</integer></dict></dict></dict>"
  killall Dock
  echo "Added $APP_NAME to the Dock"
fi
