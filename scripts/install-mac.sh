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
APP_ID="$(node -p 'require("./src/product").product.appId')"

DEST="/Applications/Factory.app"
STAMP_NAME="factory-build-commit"
COMMIT="$(git rev-parse HEAD 2>/dev/null || echo unknown)"
DIRTY="$(git status --porcelain --untracked-files=no -- . ':!package-lock.json' 2>/dev/null)"

# Rebuilding makes macOS see a "new" app, so skip it when nothing changed.
if [[ -z "${1:-}" && -z "$DIRTY" && -f "$DEST/Contents/Resources/$STAMP_NAME" ]] \
   && [[ "$(cat "$DEST/Contents/Resources/$STAMP_NAME")" == "$COMMIT" ]]; then
  echo "Factory is already up to date ($COMMIT). Opening it."
  echo "(Run 'npm run install-app -- --force' to rebuild anyway.)"
  open "$DEST"
  exit 0
fi

if [[ "${1:-}" == "--self-update-bootstrap" ]]; then
  if [[ -n "$(git status --porcelain)" || ! "$COMMIT" =~ ^[0-9a-f]{40}$ ]]; then
    echo "Bootstrap needs a clean checkout of a canonical main commit." >&2
    exit 1
  fi
  if pgrep -f "^$DEST/Contents/MacOS/Factory( |$)" >/dev/null; then
    echo "Let Factory jobs finish and quit Factory before bootstrapping." >&2
    exit 1
  fi
  node -e '
    require("./src/main/updater").verifyBootstrap(process.argv[1])
      .catch((err) => { console.error(err.message); process.exitCode = 1; });
  ' "$COMMIT"
  BUILD_HOME="$(mktemp -d)"
  trap 'rm -rf "$BUILD_HOME"' EXIT
  build_command() {
    env -i PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin \
      HOME="$BUILD_HOME" TMPDIR="$BUILD_HOME" CSC_IDENTITY_AUTO_DISCOVERY=false "$@"
  }
  echo "→ Installing locked dependencies"
  build_command npm ci --no-audit --no-fund
else
  echo "→ Installing dependencies"
  npm install --no-audit --no-fund
  build_command() { "$@"; }
fi

echo "→ Building the windows"
build_command npm run ui:build

echo "→ Building Factory.app"
rm -rf dist
build_command env CSC_IDENTITY_AUTO_DISCOVERY=false ./node_modules/.bin/electron-builder --mac dir --publish never

APP_SRC="$(find dist -maxdepth 2 -name 'Factory.app' -type d | head -n 1)"
if [[ -z "$APP_SRC" ]]; then
  echo "Build finished but Factory.app was not found in dist/." >&2
  exit 1
fi

if [[ "${1:-}" == "--self-update-bootstrap" ]]; then
  IDENTITY="${FACTORY_SIGN_IDENTITY:-}"
  if [[ -z "$IDENTITY" ]]; then
    bash scripts/signing-cert.sh
    IDENTITY="Factory Local Signing"
  fi
  STAGE="$(mktemp -d "/Applications/.factory-bootstrap-XXXXXXXX")"
  chmod 700 "$STAGE"
  /usr/bin/ditto "$APP_SRC" "$STAGE/Factory.app"
  echo "$COMMIT" > "$STAGE/Factory.app/Contents/Resources/$STAMP_NAME"
  /usr/bin/xattr -cr "$STAGE/Factory.app"
  node -e '
    const { certificate, sign } = require("./src/update/mac");
    const [bundle, identity, stage] = process.argv.slice(1);
    (async () => { await sign(bundle, identity); await certificate(bundle, stage); })()
      .catch((err) => { console.error(err.message); process.exitCode = 1; });
  ' "$STAGE/Factory.app" "$IDENTITY" "$STAGE"
  if pgrep -f "^$DEST/Contents/MacOS/Factory( |$)" >/dev/null; then
    echo "Factory opened during staging. Quit it before bootstrapping." >&2
    exit 1
  fi
  if [[ -L "$DEST" ]]; then
    echo "Factory.app must be a real bundle at the install path." >&2
    exit 1
  fi
  if [[ -d "$DEST" ]]; then
    /bin/mv "$DEST" "$STAGE/Previous.app"
  fi
  if ! /bin/mv "$STAGE/Factory.app" "$DEST"; then
    if [[ -d "$STAGE/Previous.app" ]]; then /bin/mv "$STAGE/Previous.app" "$DEST"; fi
    exit 1
  fi
  open "$DEST"
  echo "Signed bootstrap complete. Enable automatic Factory updates in Settings → General."
  exit 0
fi

echo "→ Closing Factory if it's open"
osascript -e 'tell application "Factory" to quit' >/dev/null 2>&1 || true
pkill -f "Factory.app/Contents/MacOS/Factory" >/dev/null 2>&1 || true
sleep 1

echo "→ Copying to $DEST"
rm -rf "$DEST"
cp -R "$APP_SRC" "$DEST"
echo "$COMMIT" > "$DEST/Contents/Resources/$STAMP_NAME"

# Sign the app on this Mac. macOS remembers permissions such as Screen
# Recording by the app's signature, so keep that signature the same across
# updates: use a fixed signing certificate if there is one, otherwise a local
# signature that identifies the app by its bundle id.
xattr -cr "$DEST" || true
IDENTITY="${FACTORY_SIGN_IDENTITY:-}"
if [[ -z "$IDENTITY" && -z "${FACTORY_NO_CERT:-}" ]]; then
  bash scripts/signing-cert.sh || echo "  (Could not create the signing certificate; using a local signature instead.)"
  # Self-made certificates aren't "trusted" by Apple, so don't filter with -v.
  if security find-identity -p codesigning 2>/dev/null | grep -q '"Factory Local Signing"'; then
    IDENTITY="Factory Local Signing"
  fi
fi
if [[ -n "$IDENTITY" ]]; then
  echo "→ Signing with \"$IDENTITY\""
  if ! codesign --force --deep --sign "$IDENTITY" "$DEST"; then
    echo "  Signing with the certificate failed; using a local signature instead."
    IDENTITY=""
  fi
fi
if [[ -z "$IDENTITY" ]]; then
  echo "→ Signing locally (bundle id $APP_ID)"
  codesign --force --deep --sign - "$DEST" >/dev/null 2>&1 || true
  # Re-sign the outer app so its identity is the bundle id, not this build's hash.
  codesign --force --sign - -r="=designated => identifier \"$APP_ID\"" "$DEST" >/dev/null 2>&1 || true
fi
echo "→ Opening Factory"
open "$DEST"
echo "Done. Look for the asterisk in your menu bar."
