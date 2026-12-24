//! One Focusbox per user on macOS, also when another account on the Mac gets in the way.
//!
//! The single-instance plugin finds a running copy through a socket with a fixed name in /tmp,
//! a folder every account can write to. A file with that name made by another account looks like
//! a running copy, and Focusbox would quit at every start. So the name is looked at before the
//! plugin is used: it has to be ours or free, and a free one is taken at once, because nobody
//! else can remove our file from /tmp. If another account has it, the plugin is left out for this
//! run and the system's own list of running apps says whether a copy is open.
//!
//! Everything else stays with the plugin: showing the window on a second start, the restart
//! after an update (relaunch.rs) and "Launch at login".

use std::fs;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication};
use objc2_foundation::NSString;

/// What to do at start.
#[derive(Debug, PartialEq, Eq)]
pub enum Start {
    /// Go on, with the plugin (always, unless another account is in the way).
    WithPlugin,
    /// Go on without it: its name is taken by another account and no copy of ours is open.
    WithoutPlugin,
    /// Another copy is open and has been brought forward: quit.
    Quit,
}

/// Called before Tauri starts, after `relaunch::wait_for_previous_instance`.
pub fn check(identifier: &str) -> Start {
    // SAFETY: takes nothing and cannot fail.
    let me = unsafe { libc::getuid() };
    if name_is_ours(&socket_path(identifier), me) {
        return Start::WithPlugin;
    }
    let previous = crate::relaunch::waiting_for(std::env::args());
    objc2::rc::autoreleasepool(|_| match earlier_copy(identifier, previous) {
        Some(app) => {
            app.activateWithOptions(NSApplicationActivationOptions::ActivateAllWindows);
            Start::Quit
        }
        None => Start::WithoutPlugin,
    })
}

/// Where the plugin keeps its socket (its src/platform_impl/macos.rs; a test compares them).
fn socket_path(identifier: &str) -> PathBuf {
    format!("/tmp/{}_si.sock", identifier.replace(['.', '-'], "_")).into()
}

/// Whether the plugin can use its name. Takes it when it is free.
fn name_is_ours(path: &Path, me: u32) -> bool {
    // A second look for when someone else took it between looking and taking.
    (0..2).find_map(|_| match fs::symlink_metadata(path) {
        Ok(file) => Some(file.uid() == me),
        Err(_) => take(path).then_some(true),
    }) == Some(true)
}

/// Put a socket there that never listens. Nobody answers it, so the plugin replaces it, as it
/// does with one left by a crash. (`UnixListener` would listen for a moment, and a child process
/// started in that moment keeps it open: it would look like a running copy.)
fn take(path: &Path) -> bool {
    let name = path.as_os_str().as_bytes();
    // SAFETY: an all-zero address is valid, the name is checked to fit with its closing zero, and
    // the descriptor is only used here.
    unsafe {
        let mut at: libc::sockaddr_un = std::mem::zeroed();
        if name.len() >= at.sun_path.len() {
            return false;
        }
        at.sun_family = libc::AF_UNIX as libc::sa_family_t;
        for (to, from) in at.sun_path.iter_mut().zip(name) {
            *to = *from as libc::c_char;
        }
        let socket = libc::socket(libc::AF_UNIX, libc::SOCK_STREAM, 0);
        if socket < 0 {
            return false;
        }
        let size = std::mem::size_of::<libc::sockaddr_un>() as libc::socklen_t;
        let taken = libc::bind(socket, (&at as *const libc::sockaddr_un).cast(), size) == 0;
        libc::close(socket);
        taken
    }
}

/// When a process of this user was started. None when it is gone or belongs to someone else.
fn started(pid: i32) -> Option<(u64, u64)> {
    // SAFETY: an all-zero struct is valid, and the call writes at most `size` bytes into it.
    let (info, read, size) = unsafe {
        let mut info: libc::proc_bsdinfo = std::mem::zeroed();
        let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
        let read = libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, (&mut info as *mut libc::proc_bsdinfo).cast(), size);
        (info, read, size)
    };
    // SAFETY: as in `check`.
    (read == size && info.pbi_uid == unsafe { libc::getuid() }).then_some((info.pbi_start_tvsec, info.pbi_start_tvusec))
}

/// Another open copy that was started before this one. Two copies started together must not
/// both give way, so only the later one does. `previous` is the copy an update replaces.
fn earlier_copy(identifier: &str, previous: Option<u32>) -> Option<objc2::rc::Retained<NSRunningApplication>> {
    let me = std::process::id() as i32;
    let mine = (started(me)?, me);
    NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(identifier))
        .iter()
        .find(|app| {
            let pid = app.processIdentifier();
            pid != me && previous != Some(pid as u32) && started(pid).is_some_and(|at| (at, pid) < mine)
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::net::{UnixListener, UnixStream};

    /// A name of its own for each test, so the real Focusbox is never involved.
    fn name() -> String {
        format!("com.mathiass.focusbox.test-{}", uuid::Uuid::new_v4().simple())
    }

    #[test]
    fn a_free_name_is_taken_and_our_own_is_kept() {
        let path = socket_path(&name());
        // SAFETY: as in `check`.
        let me = unsafe { libc::getuid() };
        assert!(name_is_ours(&path, me));
        assert_eq!(fs::symlink_metadata(&path).unwrap().uid(), me, "nobody else can take it now");
        let refused = UnixStream::connect(&path).unwrap_err().kind();
        assert_eq!(refused, std::io::ErrorKind::ConnectionRefused, "what the plugin replaces");
        // Left over from a crash, or a copy that is really running: the plugin sorts that out.
        assert!(name_is_ours(&path, me));
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn a_name_held_by_another_account_is_not_used() {
        let path = socket_path(&name());
        let _other = UnixListener::bind(&path).unwrap();
        // SAFETY: as in `check`.
        let me = unsafe { libc::getuid() };
        // Seen from another account, a listening socket of ours is someone else's.
        assert!(!name_is_ours(&path, me + 1));
        // The same for a link, wherever it points.
        let link = path.with_extension("link");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        assert!(!name_is_ours(&link, me + 1));
        assert!(!name_is_ours(Path::new("/etc/hosts"), me), "a file of the system");
        let _ = fs::remove_file(&link);
        let _ = fs::remove_file(&path);
    }

    /// The path is copied from the plugin. If an update of the plugin moves its socket, the
    /// check above would look in the wrong place without a word.
    #[test]
    fn the_plugin_still_uses_this_path() {
        let id = name();
        let mut context = tauri::generate_context!(test = true);
        context.config_mut().identifier = id.clone();
        let path = socket_path(&id);
        // SAFETY: as in `check`.
        assert!(name_is_ours(&path, unsafe { libc::getuid() }));
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_single_instance::init(|_, _, _| {}))
            .build(context)
            .expect("build mock app");
        assert!(UnixStream::connect(&path).is_ok(), "the plugin listens at {path:?}");
        tauri_plugin_single_instance::destroy(&app);
        assert!(!path.exists());
    }

    #[test]
    fn only_processes_of_this_user_count_and_the_first_one_stays() {
        let me = std::process::id() as i32;
        let mine = started(me).unwrap();
        assert_eq!(started(1), None, "launchd belongs to root");
        let mut child = std::process::Command::new("/bin/sleep").arg("5").spawn().unwrap();
        assert!(started(child.id() as i32).unwrap() >= mine);
        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(started(child.id() as i32), None);
        assert!(earlier_copy(&name(), None).is_none());
        // Finder stands in for a copy opened earlier. It is only looked up, never activated.
        let finder = earlier_copy("com.apple.finder", None).expect("Finder is open").processIdentifier();
        assert!(earlier_copy("com.apple.finder", Some(finder as u32)).is_none(), "the copy being replaced doesn't count");
    }
}
