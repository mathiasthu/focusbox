#!/bin/bash
# Run one local update-and-relaunch (see README.md).
#   run.sh open  <from> <to> [announced]   the app opened the normal way (LaunchServices, like the Dock)
#   run.sh agent <from> <to> [announced]   the app started by a temporary LaunchAgent, like "Launch at login"
# <from> and <to> are versions made by build.sh. [announced] is what the update file calls <to>,
# if that is not its real version. WATCH: seconds to watch (default 45).
set -uo pipefail
USAGE="usage: run.sh open|agent <from> <to> [announced]"
MODE=${1:?$USAGE} FROM=${2:?$USAGE} TO=${3:?$USAGE}
ANNOUNCED=${4:-$TO}
WATCH=${WATCH:-45}
W=${FOCUSBOX_UPDTEST_DIR:-${TMPDIR:-/tmp}/focusbox-updater-test}
W=$(cd "$W" && pwd -P)
JOB=com.mathiass.focusbox.updtest.agent

if pgrep -f "/FocusboxUpdTest.app/Contents/MacOS/" > /dev/null; then
  echo "A FocusboxUpdTest is already running; quit it first." >&2
  exit 1
fi

# A new folder with a fresh copy of the starting app each run: the update replaces the bundle
# in place. Nothing is deleted.
RUN="$W/runs/$(date +%m%d-%H%M%S)-$MODE-$FROM-$ANNOUNCED"
mkdir -p "$RUN/serve"
LOG="$RUN/run.log"
ditto "$W/apps/$FROM/FocusboxUpdTest.app" "$RUN/FocusboxUpdTest.app"
APP="$RUN/FocusboxUpdTest.app"
version() { /usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$APP/Contents/Info.plist"; }

# The update file and the package of <to>.
cp "$W/apps/$TO/FocusboxUpdTest.app.tar.gz" "$RUN/serve/"
python3 - "$ANNOUNCED" "$W/apps/$TO/FocusboxUpdTest.app.tar.gz.sig" "$RUN/serve/latest.json" <<'EOF'
import json, sys
v, sig, out = sys.argv[1:]
url = "http://127.0.0.1:8799/FocusboxUpdTest.app.tar.gz"
json.dump({"version": v, "notes": "local test", "pub_date": "2026-01-01T00:00:00Z",
           "platforms": {k: {"signature": open(sig).read(), "url": url} for k in ("darwin-aarch64", "darwin-aarch64-app", "darwin-x86_64", "darwin-x86_64-app")}},
          open(out, "w"), indent=1)
EOF
(cd "$RUN/serve" && exec python3 -m http.server 8799 --bind 127.0.0.1 > "$RUN/http.log" 2>&1) &
HTTP=$!
sleep 1

echo "start $(date +%T) version $(version) mode $MODE, update announced as $ANNOUNCED (really $TO)" >> "$LOG"
if [ "$MODE" = agent ]; then
  BIN="$APP/Contents/MacOS/$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$APP/Contents/Info.plist")"
  PLIST="$RUN/$JOB.plist"
  /usr/libexec/PlistBuddy -c "Add :Label string $JOB" -c "Add :ProgramArguments array" \
    -c "Add :ProgramArguments:0 string $BIN" -c "Add :RunAtLoad bool true" "$PLIST" > /dev/null
  launchctl bootout "gui/$(id -u)/$JOB" 2> /dev/null
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
else
  open -g "$APP"
fi

running() { pgrep -f "$APP/Contents/MacOS/"; }
last=""
end=$((SECONDS + WATCH))
while [ $SECONDS -lt $end ]; do
  now=$(running | tr '\n' ' ')
  if [ "$now" != "$last" ]; then
    echo "$(date +%T) pids: [${now}]" >> "$LOG"
    last=$now
  fi
  sleep 0.2
done
echo "end $(date +%T) bundle version now $(version)" >> "$LOG"
for pid in $(running); do
  echo "running: $(ps -o pid=,args= -p "$pid" | sed "s|$W|<work>|")" >> "$LOG"
done
echo "http requests:" >> "$LOG"
grep -oE '"GET [^"]+" [0-9]+' "$RUN/http.log" >> "$LOG"

# A second start while it runs. -n makes macOS really start another process, which has to find
# the running copy and quit; without it macOS would only reactivate the first one.
if [ -n "$(running)" ]; then
  open -g -n "$APP"
  sleep 4
  echo "after a second start: $(running | wc -l | tr -d ' ') process(es)" >> "$LOG"
fi

# Clean up: quit the test app, remove the temporary job, stop the server.
pkill -f "$APP/Contents/MacOS/" 2> /dev/null
[ "$MODE" = agent ] && launchctl bootout "gui/$(id -u)/$JOB" 2> /dev/null
kill $HTTP 2> /dev/null
wait $HTTP 2> /dev/null
cat "$LOG"
