# Local update-and-relaunch test (macOS)

Checks a real update end to end on this Mac, without GitHub: an old build finds a newer
build on a local `latest.json`, downloads it, shows "Focusbox <version> is available", presses
"Update and restart" by itself (test builds only), installs it and must come back as the new
version.

The test builds use their own name and identifier (`FocusboxUpdTest`,
`com.mathiass.focusbox.updtest`), so they never touch the real Focusbox: separate data,
separate single-instance lock. They are signed with a throwaway updater key made in the
work folder, and they fetch updates from `http://127.0.0.1:8799` only.

```bash
scripts/updater-test/build.sh            # makes the 0.2.39-style old app and the newer update
scripts/updater-test/run.sh open         # old app opened like from the Dock
scripts/updater-test/run.sh agent        # old app started like "Launch at login" (LaunchAgent)
```

Each run prints the Focusbox processes over time. Pass: the pid changes once, exactly one
process is left, the bundle reports the new version and the new process asks
`latest.json` again. Fail (the 2026-12-11 bug): the process list ends empty.

`run.sh agent` bootstraps a temporary LaunchAgent job from the work folder and boots it out
afterwards; it does not touch `~/Library/LaunchAgents`.

Work folder: `$FOCUSBOX_UPDTEST_DIR`, default `$TMPDIR/focusbox-updater-test`. The scripts
use `trash`, never `rm`.
