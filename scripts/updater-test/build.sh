#!/bin/bash
# Build the local test apps for the update-and-relaunch test (see README.md), into
# $W/apps/<version>/ (the app, its update package and the signature):
#   OLD_REF   a released version, from its own source, packages and Tauri CLI (default: the
#             newest version tag)
#   NEW NEXT  this tree, built as two versions, so the second is an update for the first
# All of them press "Update and restart" by themselves.
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT=$PWD
W=${FOCUSBOX_UPDTEST_DIR:-${TMPDIR:-/tmp}/focusbox-updater-test}
OLD_REF=${OLD_REF:-$(git describe --tags --abbrev=0 --match 'v*')}
version_in() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$1/src-tauri/tauri.conf.json"; }
bump() { python3 -c 'import sys; a=sys.argv[1].split("."); a[2]=str(int(a[2])+1); print(".".join(a))' "$1"; }
OLD=${OLD_REF#v}
NEW=${NEW:-$(version_in .)}
[ "$NEW" = "$OLD" ] && NEW=$(bump "$OLD") # the version isn't raised yet
NEXT=${NEXT:-$(bump "$NEW")}
mkdir -p "$W/apps"
W=$(cd "$W" && pwd -P)

# Throwaway updater key, only for these test builds.
if [ ! -f "$W/test.key" ]; then
  npx tauri signer generate --ci -p "" -w "$W/test.key" -f > /dev/null
fi
TAURI_SIGNING_PRIVATE_KEY="$(cat "$W/test.key")"
export TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
export VITE_UPDATER_SELFTEST=1

# scripts/quiet/ linked into the test apps, so that also a copy started by the update itself or
# by launchd keeps its windows behind the others.
clang -dynamiclib -fobjc-arc -framework AppKit -install_name "$W/quiet.dylib" -o "$W/quiet.dylib" "$ROOT/scripts/quiet/quiet.m"
codesign --force --sign - "$W/quiet.dylib" 2> /dev/null
export CARGO_TARGET_AARCH64_APPLE_DARWIN_RUSTFLAGS="-Clink-arg=-Wl,-needed_library,$W/quiet.dylib"
export CARGO_TARGET_X86_64_APPLE_DARWIN_RUSTFLAGS="$CARGO_TARGET_AARCH64_APPLE_DARWIN_RUSTFLAGS"

# hardenedRuntime off: with it macOS refuses a library that isn't signed by the same team, and the
# test apps end at launch because of quiet.dylib. The real builds keep it.
build() { # <version> <source tree> <cargo target folder>
  local app="$W/apps/$1"
  echo "building $1 from ${2/#$HOME/~}…"
  python3 - "$1" "$(cat "$W/test.key.pub")" "$W/conf-$1.json" <<'EOF'
import json, sys
v, pub, out = sys.argv[1:]
json.dump({"productName": "FocusboxUpdTest", "version": v, "identifier": "com.mathiass.focusbox.updtest",
           "bundle": {"createUpdaterArtifacts": True, "macOS": {"signingIdentity": "-", "hardenedRuntime": False}},
           "plugins": {"updater": {"pubkey": pub, "endpoints": ["http://127.0.0.1:8799/latest.json"],
                                   "dangerousInsecureTransportProtocol": True}}}, open(out, "w"), indent=1)
EOF
  (cd "$2" && CARGO_TARGET_DIR="$3" npx tauri build --bundles app --config "$W/conf-$1.json") > "$W/build-$1.log" 2>&1 ||
    { tail -20 "$W/build-$1.log"; exit 1; }
  # An earlier build of this version is kept beside it, nothing is deleted.
  [ -e "$app" ] && mv "$app" "$app.$(date +%s)"
  mkdir -p "$app"
  ditto "$3/release/bundle/macos/FocusboxUpdTest.app" "$app/FocusboxUpdTest.app"
  cp "$3/release/bundle/macos/FocusboxUpdTest.app.tar.gz"{,.sig} "$app/"
}

if [ ! -d "$W/src-$OLD" ]; then
  mkdir -p "$W/src-$OLD"
  git archive "$OLD_REF" | tar -x -C "$W/src-$OLD"
  (cd "$W/src-$OLD" && npm ci --ignore-scripts) > "$W/npm-$OLD.log" 2>&1
fi
build "$OLD" "$W/src-$OLD" "$W/target-$OLD"
build "$NEW" "$ROOT" "$W/target"
build "$NEXT" "$ROOT" "$W/target"
echo "ready in $W: released $OLD, this tree as $NEW and $NEXT"
