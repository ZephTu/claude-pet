#!/bin/bash
# Build ClaudePet.app and the pet-emit binary from the SwiftPM package.
# No Xcode here, so the bundle is assembled by hand.
#
#   ./scripts/build-app.sh                 debug-ish local build (host arch)
#   ./scripts/build-app.sh release         release, host arch
#   ./scripts/build-app.sh release universal   release, arm64 + x86_64
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

CONFIG="${1:-release}"
ARCHMODE="${2:-host}"

# Plain string, not an array: macOS ships bash 3.2, where expanding an empty
# array under `set -u` is an error. Word-splitting is safe here because the
# flags contain no spaces.
ARCHFLAGS=""
if [ "$ARCHMODE" = "universal" ]; then
  ARCHFLAGS="--arch arm64 --arch x86_64"
fi

echo "==> swift build -c $CONFIG $ARCHFLAGS"
# Check swift build's own status, not the pipeline's: a failed build must stop
# the script instead of falling through to a confusing "product not found".
BUILD_LOG=$(mktemp)
if ! swift build -c "$CONFIG" $ARCHFLAGS >"$BUILD_LOG" 2>&1; then
  echo "Build failed:"
  grep -vE "ld: warning|^\[" "$BUILD_LOG" | tail -20
  rm -f "$BUILD_LOG"
  exit 1
fi
grep -E "^Build complete" "$BUILD_LOG" || true
rm -f "$BUILD_LOG"

# SwiftPM puts universal output somewhere else than a plain host build.
find_product() {
  local name="$1" found
  for candidate in \
    ".build/out/Products/$(tr '[:lower:]' '[:upper:]' <<< "${CONFIG:0:1}")${CONFIG:1}/$name" \
    ".build/$CONFIG/$name" \
    ".build/apple/Products/$(tr '[:lower:]' '[:upper:]' <<< "${CONFIG:0:1}")${CONFIG:1}/$name"
  do
    [ -f "$candidate" ] && { echo "$candidate"; return 0; }
  done
  found=$(find .build -name "$name" -type f -perm +111 2>/dev/null | head -1)
  [ -n "$found" ] && { echo "$found"; return 0; }
  return 1
}

APP_BIN=$(find_product ClaudePet) || { echo "ClaudePet product not found"; exit 1; }
EMIT_BIN=$(find_product PetEmit) || { echo "PetEmit product not found"; exit 1; }
BUNDLE_DIR=$(dirname "$APP_BIN")
BUNDLE="$BUNDLE_DIR/ClaudePet_ClaudePet.bundle"

APP="$ROOT/ClaudePet.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$APP_BIN" "$APP/Contents/MacOS/ClaudePet"
[ -d "$BUNDLE" ] && cp -R "$BUNDLE" "$APP/Contents/Resources/"

cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>ClaudePet</string>
  <key>CFBundleIdentifier</key><string>local.claudepet</string>
  <key>CFBundleName</key><string>ClaudePet</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>LSUIElement</key><true/>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <!-- Required to jump to an iTerm2 tab. Without this key macOS denies the
       Automation request outright rather than prompting the user, and the jump
       fails silently forever. Orca's jump goes through its own CLI and needs
       no entitlement at all. -->
  <key>NSAppleEventsUsageDescription</key><string>Used to bring the terminal tab of the Claude Code session you clicked to the front.</string>
</dict></plist>
PLIST

cp "$EMIT_BIN" "$ROOT/pet-emit"
chmod +x "$ROOT/pet-emit"

# Sign with the fixed local certificate when this Mac has one (scripts/make-signing-cert.sh), so
# the signature is the same from build to build and macOS keeps the permissions it granted
# (Files and Folders, Automation, the firewall). Ad-hoc otherwise: it runs just as well, but every
# install is a new app to macOS and asks again. CLAUDE_PET_SIGN_IDENTITY overrides: "-" forces
# ad-hoc, anything else names the identity to use.
SIGN_NAME="ClaudePet Local Signing"
SIGN_ID="${CLAUDE_PET_SIGN_IDENTITY:-}"
SIGN_EXPLICIT=1
if [ -z "$SIGN_ID" ]; then
  SIGN_EXPLICIT=0
  # Without -v: a self-signed identity is never "valid" (trusted), only "matching", and needs
  # not be. The hash, not the name, so a duplicate certificate cannot make codesign refuse.
  # awk reads to the end: exiting early could SIGPIPE `security` and, under pipefail, end the
  # build without a word.
  SIGN_ID=$(security find-identity -p codesigning 2>/dev/null \
    | awk -v n="\"$SIGN_NAME\"" '!found && index($0, n) { print $2; found = 1 }') || SIGN_ID=""
  SIGN_ID="${SIGN_ID:--}"
fi

FELL_BACK=0
sign() {
  local err
  # --timestamp=none: no network, and a timestamp means nothing for a self-signed certificate.
  err=$(codesign --force --timestamp=none -s "$SIGN_ID" "$@" 2>&1) && return 0
  if [ "$SIGN_ID" = "-" ] || [ "$SIGN_EXPLICIT" = 1 ]; then
    echo "codesign -s $SIGN_ID failed: $err" >&2
    exit 1
  fi
  # A locked keychain (an ssh session, say) must not fail the build, but must not pass unnoticed.
  echo "    signing with \"$SIGN_NAME\" failed: $err" >&2
  FELL_BACK=1
  codesign --force -s - "$@" 2>/dev/null
}
sign --deep "$APP"
sign "$ROOT/pet-emit"

echo "==> built $APP"
if [ "$FELL_BACK" = 1 ]; then
  echo "    WARNING: ad-hoc signed instead: installing this build makes macOS ask for its"
  echo "    permissions again, and once more after the next properly signed build."
  echo "    Unlock the keychain (security unlock-keychain) and build again."
elif [ "$SIGN_ID" = "-" ]; then
  echo "    ad-hoc signed: macOS asks for its permissions again after each install;"
  echo "    run scripts/make-signing-cert.sh once to keep them"
else
  echo "    signed: $(codesign -dvv "$APP" 2>&1 | sed -n 's/^Authority=//p' | head -1)"
fi
echo "==> built $ROOT/pet-emit"
file "$APP/Contents/MacOS/ClaudePet" | sed 's/^/    /'
