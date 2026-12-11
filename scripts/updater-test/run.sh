#!/bin/bash
# Run one local update-and-relaunch (see README.md).
#   run.sh open    old app opened the normal way (LaunchServices, like the Dock)
#   run.sh agent   old app started by a temporary LaunchAgent, like "Launch at login"
# Optional second argument: seconds to watch (default 45).
set -uo pipefail
MODE=${1:?usage: run.sh open|agent [seconds]}
WATCH=${2:-45}
W=${FOCUSBOX_UPDTEST_DIR:-${TMPDIR:-/tmp}/focusbox-updater-test}
JOB=com.mathiass.focusbox.updtest.agent
LOG="$W/run-$MODE.log"
: > "$LOG"

if pgrep -f "/FocusboxUpdTest.app/Contents/MacOS/" > /dev/null; then
  echo "A FocusboxUpdTest is already running; quit it first." >&2
  exit 1
fi

# A fresh copy of the old app each run: the update replaces the bundle in place.
RUN="$W/run"
[ -e "$RUN" ] && trash "$RUN"
mkdir -p "$RUN"
ditto "$W/old/FocusboxUpdTest.app" "$RUN/FocusboxUpdTest.app"
APP="$RUN/FocusboxUpdTest.app"
version() { /usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$APP/Contents/Info.plist"; }

(cd "$W/serve" && exec python3 -m http.server 8799 --bind 127.0.0.1 > "$W/http-$MODE.log" 2>&1) &
HTTP=$!
sleep 1

echo "start $(date +%T) version $(version) mode $MODE" >> "$LOG"
if [ "$MODE" = agent ]; then
  BIN="$APP/Contents/MacOS/$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$APP/Contents/Info.plist")"
  PLIST="$W/$JOB.plist"
  [ -e "$PLIST" ] && trash "$PLIST"
  /usr/libexec/PlistBuddy -c "Add :Label string $JOB" -c "Add :ProgramArguments array" \
    -c "Add :ProgramArguments:0 string $BIN" -c "Add :RunAtLoad bool true" "$PLIST" > /dev/null
  launchctl bootout "gui/$(id -u)/$JOB" 2> /dev/null
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
else
  open "$APP"
fi

last=""
end=$((SECONDS + WATCH))
while [ $SECONDS -lt $end ]; do
  now=$(pgrep -f "$RUN/FocusboxUpdTest.app/Contents/MacOS/" | tr '\n' ' ')
  if [ "$now" != "$last" ]; then
    echo "$(date +%T) pids: [${now}]" >> "$LOG"
    last=$now
  fi
  sleep 0.2
done
echo "end $(date +%T) bundle version now $(version)" >> "$LOG"
for pid in $(pgrep -f "$RUN/FocusboxUpdTest.app/Contents/MacOS/"); do
  echo "running: $(ps -o pid=,args= -p "$pid" | sed "s|$W|<work>|")" >> "$LOG"
done
echo "http requests:" >> "$LOG"
grep -oE '"GET [^"]+" [0-9]+' "$W/http-$MODE.log" >> "$LOG"

# Second launch while it runs: single-instance must hand it to the running copy.
if [ -n "$(pgrep -f "$RUN/FocusboxUpdTest.app/Contents/MacOS/")" ]; then
  open "$APP"
  sleep 4
  echo "after a second launch: $(pgrep -f "$RUN/FocusboxUpdTest.app/Contents/MacOS/" | wc -l | tr -d ' ') process(es)" >> "$LOG"
fi

# Clean up: quit the test app, remove the temporary job, stop the server.
pkill -f "$RUN/FocusboxUpdTest.app/Contents/MacOS/" 2> /dev/null
[ "$MODE" = agent ] && launchctl bootout "gui/$(id -u)/$JOB" 2> /dev/null
kill $HTTP 2> /dev/null
wait $HTTP 2> /dev/null
cat "$LOG"
