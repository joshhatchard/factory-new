#!/usr/bin/env bash
# Builds Factory.app and puts it in /Applications.
# Run from the factory folder:  npm run install-app
# Run it again any time to update to the latest code.
set -euo pipefail

cd "$(dirname "$0")/.."

if [[ "$(uname)" != "Darwin" ]]; then
  echo "This installs the Mac app, so it needs to run on a Mac." >&2
  exit 1
fi
command -v npm >/dev/null || { echo "npm not found. Install Node from https://nodejs.org first." >&2; exit 1; }

echo "→ Installing dependencies"
npm install --no-audit --no-fund

echo "→ Building Factory.app"
rm -rf dist
npx electron-builder --mac dir --publish never

APP_SRC="$(find dist -maxdepth 2 -name 'Factory.app' -type d | head -n 1)"
if [[ -z "$APP_SRC" ]]; then
  echo "Build finished but Factory.app was not found in dist/." >&2
  exit 1
fi

echo "→ Closing Factory if it's open"
osascript -e 'tell application "Factory" to quit' >/dev/null 2>&1 || true
pkill -f "Factory.app/Contents/MacOS/Factory" >/dev/null 2>&1 || true
sleep 1

DEST="/Applications/Factory.app"
echo "→ Copying to $DEST"
rm -rf "$DEST"
cp -R "$APP_SRC" "$DEST"

# The app is built on this Mac and not signed by Apple, so give it a local
# signature and clear the quarantine flag; otherwise macOS may refuse to open it.
codesign --force --deep --sign - "$DEST" >/dev/null 2>&1 || true
xattr -cr "$DEST" || true

echo "→ Opening Factory"
open "$DEST"
echo "Done. Look for the diamond in your menu bar."
