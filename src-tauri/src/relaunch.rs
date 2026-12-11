//! Restart Focusbox after an update, reliably.
//!
//! Why not Tauri's own restart (`relaunch()` / `AppHandle::restart`): it starts the new
//! binary as a child of the old process and then exits. When Focusbox was started by
//! "Launch at login", the old process is a launchd LaunchAgent job, and launchd kills the
//! job's leftover processes (its process group) when the job's process exits. The new
//! Focusbox was killed a moment after it started, so "Restart to update" quit the app
//! and nothing came back. Reproduced locally on 2026-12-11 with a LaunchAgent-started test
//! build; with `AbandonProcessGroup` set on the job the same build came back, which
//! confirms the cause. Started from the Dock it always worked.
//!
//! The fix, on macOS: ask LaunchServices for a new instance (`open -n <bundle>`), so the
//! new copy is started by launchd as an app of its own, outside the login job. It gets
//! `--focusbox-relaunch-after=<old pid>` and waits, before Tauri starts, until the old
//! process has fully exited, so the single-instance check can never hand it back to the
//! instance that is shutting down. Elsewhere (Windows, Linux) Tauri's restart is used: it
//! releases the single-instance lock on exit before it spawns, and on Windows an update
//! is restarted by the installer itself (the updater passes it `/P /R`).

use std::time::Duration;
#[cfg(target_os = "macos")]
use std::time::Instant;

use tauri::{AppHandle, Runtime};

/// The argument a relaunched instance gets: `--focusbox-relaunch-after=<pid>`.
pub const RELAUNCH_AFTER: &str = "--focusbox-relaunch-after";
/// Longest a relaunched instance waits for the old one; after that it starts anyway.
pub const MAX_WAIT: Duration = Duration::from_secs(20);

pub fn relaunch_arg(pid: u32) -> String {
    format!("{RELAUNCH_AFTER}={pid}")
}

/// The pid this process must wait for, if it was started by a relaunch.
pub fn waiting_for<I: IntoIterator<Item = String>>(args: I) -> Option<u32> {
    args.into_iter()
        .find_map(|a| a.strip_prefix(RELAUNCH_AFTER)?.strip_prefix('=')?.parse::<u32>().ok())
        .filter(|&pid| pid > 1)
}

/// The `.app` bundle an executable lives in (`…/X.app/Contents/MacOS/bin` → `…/X.app`).
pub fn bundle_of(exe: &std::path::Path) -> Option<std::path::PathBuf> {
    let macos = exe.parent()?;
    let contents = macos.parent()?;
    let bundle = contents.parent()?;
    let named = |p: &std::path::Path, n: &str| p.file_name().is_some_and(|f| f == n);
    (named(macos, "MacOS") && named(contents, "Contents") && bundle.extension().is_some_and(|e| e == "app"))
        .then(|| bundle.to_path_buf())
}

/// Whether a process with this pid still exists.
#[cfg(target_os = "macos")]
pub fn alive(pid: u32) -> bool {
    let Ok(pid) = i32::try_from(pid) else { return false };
    // Signal 0 checks existence without sending anything. EPERM: it exists, not ours.
    let r = unsafe { libc::kill(pid, 0) };
    r == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

/// Wait until `pid` is gone, up to `max`. True if it went away in time.
#[cfg(target_os = "macos")]
pub fn wait_until_gone(pid: u32, max: Duration) -> bool {
    let until = Instant::now() + max;
    while alive(pid) {
        if Instant::now() >= until {
            return false;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    true
}

/// First thing in `run()`: a relaunched instance waits for the old one to exit, so the
/// single-instance plugin finds no running copy to hand over to.
pub fn wait_for_previous_instance() {
    #[cfg(target_os = "macos")]
    if let Some(pid) = waiting_for(std::env::args()) {
        if pid != std::process::id() {
            let _ = wait_until_gone(pid, MAX_WAIT);
        }
    }
    // Not needed elsewhere: Tauri's restart spawns only after the lock is released.
}

/// Restart now (after an update was installed). Never returns on success.
#[tauri::command]
pub fn app_relaunch<R: Runtime>(app: AppHandle<R>) {
    #[cfg(target_os = "macos")]
    {
        let bundle = std::env::current_exe().ok().and_then(|e| bundle_of(&e));
        if let Some(bundle) = bundle {
            let started = std::process::Command::new("/usr/bin/open")
                .arg("-n")
                .arg(&bundle)
                .arg("--args")
                .arg(relaunch_arg(std::process::id()))
                .status()
                .is_ok_and(|s| s.success());
            if started {
                app.exit(0);
                return;
            }
        }
    }
    // Not a bundled macOS app (dev run), `open` failed, or another platform.
    app.request_restart();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn the_relaunch_argument_round_trips() {
        let args = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(relaunch_arg(4242), "--focusbox-relaunch-after=4242");
        assert_eq!(waiting_for(args(&["focusbox", &relaunch_arg(4242)])), Some(4242));
        assert_eq!(waiting_for(args(&["focusbox"])), None);
        assert_eq!(waiting_for(args(&["focusbox", "--focusbox-relaunch-after"])), None);
        assert_eq!(waiting_for(args(&["focusbox", "--focusbox-relaunch-after=abc"])), None);
        assert_eq!(waiting_for(args(&["focusbox", "--focusbox-relaunch-after=1"])), None, "never wait for launchd");
        assert_eq!(waiting_for(args(&["focusbox", "--focusbox-relaunch-afterx=5"])), None);
    }

    #[test]
    fn the_bundle_is_found_from_the_executable() {
        assert_eq!(
            bundle_of(Path::new("/Applications/Focusbox.app/Contents/MacOS/focusbox")),
            Some("/Applications/Focusbox.app".into())
        );
        assert_eq!(bundle_of(Path::new("/Users/x/focusbox/src-tauri/target/debug/focusbox")), None);
        assert_eq!(bundle_of(Path::new("/Applications/Focusbox/Contents/MacOS/focusbox")), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_relaunch_waits_for_the_old_process_to_exit() {
        // A short-lived stand-in for the old instance. A reaper thread collects it, as
        // launchd does for a real app, so it doesn't linger as a zombie.
        let child = std::process::Command::new("/bin/sleep").arg("0.4").spawn().unwrap();
        let pid = child.id();
        let reaper = std::thread::spawn(move || {
            let mut c = child;
            c.wait()
        });
        assert!(alive(pid));
        let started = Instant::now();
        assert!(wait_until_gone(pid, Duration::from_secs(5)));
        let waited = started.elapsed();
        assert!(waited >= Duration::from_millis(250), "returned before the process exited: {waited:?}");
        assert!(waited < Duration::from_secs(3), "{waited:?}");
        reaper.join().unwrap().unwrap();
        assert!(!alive(pid));
        // Already gone: no wait at all.
        let t = Instant::now();
        assert!(wait_until_gone(pid, Duration::from_secs(5)));
        assert!(t.elapsed() < Duration::from_millis(100));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_hung_old_process_does_not_block_the_new_one_forever() {
        let mut child = std::process::Command::new("/bin/sleep").arg("10").spawn().unwrap();
        let started = Instant::now();
        assert!(!wait_until_gone(child.id(), Duration::from_millis(300)));
        assert!(started.elapsed() < Duration::from_secs(2));
        let _ = child.kill();
        let _ = child.wait();
    }
}
