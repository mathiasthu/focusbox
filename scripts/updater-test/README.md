# Local update-and-relaunch test (macOS)

Checks a real update end to end on this Mac, without GitHub: an app finds a newer build on a
local `latest.json`, downloads it, shows "Focusbox <version> is available", presses "Update and
restart" by itself (test builds only), installs it and must come back as the new version.

The test builds use their own name and identifier (`FocusboxUpdTest`,
`com.mathiass.focusbox.updtest`), so they never touch the real Focusbox: separate data,
separate single-instance lock. They are signed with a throwaway updater key made in the
work folder, and they fetch updates from `http://127.0.0.1:8799` only.

```bash
scripts/updater-test/build.sh    # prints the three versions it made, for example:
                                 # 0.2.66 (the released one, from its own source), 0.2.67, 0.2.68
```

Run these before a release that touches the updater, the Tauri CLI, the restart or the start of
the app:

```bash
scripts/updater-test/run.sh open  0.2.66 0.2.67          # people on the released version get this one
scripts/updater-test/run.sh agent 0.2.66 0.2.67          # the same, started like "Launch at login"
scripts/updater-test/run.sh open  0.2.67 0.2.68          # and this one can be updated in turn
scripts/updater-test/run.sh agent 0.2.67 0.2.68
scripts/updater-test/run.sh open  0.2.67 0.2.66 99.0.0   # an old file announced as new
```

Pass, for the first four: the pid changes once, exactly one process is left, the bundle
reports the new version, the new process asks `latest.json` again, and "after a second start" is
still 1 process. Fail (the 2026-12-11 bug): the process list ends empty.

Pass, for the last one: the package is downloaded and refused, so the pid and the version stay
the same.

The test apps open windows. `scripts/quiet/` is linked into them, which keeps the windows behind
the others, but the restart goes through `open` as in the real app, so macOS may still make the
new copy the active app for a moment.

`run.sh agent` bootstraps a temporary LaunchAgent job from the work folder and boots it out
afterwards; it does not touch `~/Library/LaunchAgents`.

Work folder: `$FOCUSBOX_UPDTEST_DIR`, default `$TMPDIR/focusbox-updater-test`. The scripts
delete nothing: every build and run gets its own folder there. The builds take about 4 GB.
