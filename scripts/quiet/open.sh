#!/bin/bash
# Open a throwaway Focusbox test copy without it coming to the front (macOS only).
#
#   scripts/quiet/open.sh path/to/FocusboxSomethingCheck.app
#
# Its windows open behind everything else. Look at it and click in it with the background
# computer-use tools (app_screenshot, app_click). The copy needs its own `identifier`,
# starting with `com.mathiass.focusbox.`; the real app is refused.
set -euo pipefail

app="${1:?usage: scripts/quiet/open.sh path/to/TestCopy.app}"
app="$(cd "$app" && pwd)"
here="$(cd "$(dirname "$0")" && pwd)"

plist() { /usr/libexec/PlistBuddy -c "Print $1" "$app/Contents/Info.plist"; }
id="$(plist CFBundleIdentifier)"
exe="$app/Contents/MacOS/$(plist CFBundleExecutable)"

case "$id" in
  com.mathiass.focusbox) echo "refused: $app is the real app ($id); give the test copy its own identifier" >&2; exit 1 ;;
  com.mathiass.focusbox.*) ;;
  *) echo "refused: $id is not a Focusbox test copy" >&2; exit 1 ;;
esac
# A second launch would only make the running copy show itself.
if pgrep -f "^$exe" >/dev/null; then echo "already running: $exe" >&2; exit 1; fi

# Inside the test copy, so it goes away with it.
lib="$app/Contents/Resources/quiet.dylib"
clang -dynamiclib -fobjc-arc -framework AppKit -o "$lib" "$here/quiet.m"
# Ad-hoc and without the hardened runtime, which would ignore the library.
codesign --force --sign - "$lib" 2>/dev/null
codesign --force --sign - "$app" 2>/dev/null

log="${app%.app}.log"
open -g --env "DYLD_INSERT_LIBRARIES=$lib" --stderr "$log" "$app"

for _ in $(seq 50); do
  if grep -q '\[quiet\]' "$log" 2>/dev/null; then
    echo "running in the background, pid $(pgrep -f "^$exe" | head -1), log $log"
    exit 0
  fi
  sleep 0.1
done
# Not quiet, so do not leave it in the way.
pkill -f "^$exe" || true
echo "the quiet library did not load, so this copy was closed again; see $log" >&2
exit 1
