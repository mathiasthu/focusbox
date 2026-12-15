#!/bin/bash
# Build the two local test apps for the update-and-relaunch test (see README.md):
#   old: version OLD, built with the "press Update and restart by itself" test flag
#   new: version NEW, whose .app.tar.gz + .sig + latest.json are served by run.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
W=${FOCUSBOX_UPDTEST_DIR:-${TMPDIR:-/tmp}/focusbox-updater-test}
OLD=${OLD:-0.2.39}
NEW=${NEW:-0.2.40}
mkdir -p "$W"

# Throwaway updater key, only for these test builds.
if [ ! -f "$W/test.key" ]; then
  npx tauri signer generate --ci -p "" -w "$W/test.key" -f > /dev/null
fi
PUB=$(cat "$W/test.key.pub")

for v in "$OLD" "$NEW"; do
  python3 - "$v" "$PUB" "$W/conf-$v.json" <<'EOF'
import json, sys
v, pub, out = sys.argv[1:]
json.dump({"productName": "FocusboxUpdTest", "version": v, "identifier": "com.mathiass.focusbox.updtest",
           "bundle": {"createUpdaterArtifacts": True, "macOS": {"signingIdentity": "-"}},
           "plugins": {"updater": {"pubkey": pub, "endpoints": ["http://127.0.0.1:8799/latest.json"],
                                   "dangerousInsecureTransportProtocol": True}}}, open(out, "w"), indent=1)
EOF
done

export TAURI_SIGNING_PRIVATE_KEY="$(cat "$W/test.key")"
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
export VITE_UPDATER_SELFTEST=1
OUT=src-tauri/target/release/bundle/macos

echo "building $OLD (old)…"
npx tauri build --bundles app --config "$W/conf-$OLD.json" > "$W/build-old.log" 2>&1
[ -e "$W/old" ] && trash "$W/old"
mkdir -p "$W/old"
ditto "$OUT/FocusboxUpdTest.app" "$W/old/FocusboxUpdTest.app"

echo "building $NEW (update)…"
npx tauri build --bundles app --config "$W/conf-$NEW.json" > "$W/build-new.log" 2>&1
[ -e "$W/serve" ] && trash "$W/serve"
mkdir -p "$W/serve"
cp "$OUT/FocusboxUpdTest.app.tar.gz" "$OUT/FocusboxUpdTest.app.tar.gz.sig" "$W/serve/"
python3 - "$NEW" "$(cat "$W/serve/FocusboxUpdTest.app.tar.gz.sig")" "$W/serve/latest.json" <<'EOF'
import json, sys
v, sig, out = sys.argv[1:]
url = "http://127.0.0.1:8799/FocusboxUpdTest.app.tar.gz"
json.dump({"version": v, "notes": "local test", "pub_date": "2026-01-01T00:00:00Z",
           "platforms": {k: {"signature": sig, "url": url} for k in ("darwin-aarch64", "darwin-aarch64-app", "darwin-x86_64", "darwin-x86_64-app")}},
          open(out, "w"), indent=1)
EOF
echo "ready in $W (old $OLD, update $NEW)"
