//! Leaving nothing behind on this device: what "erase my data" removes outside the webview's own
//! storage, and emptying the clipboard after the recovery key was copied.

use std::sync::Arc;

use tauri::State;

use crate::focusguard::GuardState;
use crate::today::{self, Today};
use crate::todoist::{self, Todoist};

/// Empty the focus guard's activity file (task titles, app and site names), the queue of parked
/// items that were not sent and what still waited for Focusbox's own task list. With `include_keys`
/// also remove the saved Todoist and Claude keys and the Google and iCloud sign-ins, the way their
/// own buttons in Settings do.
#[tauri::command]
pub async fn erase_device_data(
    guard: State<'_, Arc<GuardState>>,
    td: State<'_, Arc<Todoist>>,
    t: State<'_, Arc<Today>>,
    include_keys: bool,
) -> Result<(), String> {
    erase(guard.inner(), td.inner(), t.inner(), include_keys).await
}

async fn erase(guard: &GuardState, td: &Arc<Todoist>, t: &Arc<Today>, include_keys: bool) -> Result<(), String> {
    let mut done = vec![
        ("activity", guard.erase_log()),
        ("items saved for later", guard.erase_parked()),
        ("parked items", td.erase_queue()),
    ];
    if include_keys {
        done.push(("Todoist key", todoist::clear_token(td).await));
        done.push(("Claude key", today::clear_claude_key(t).await));
        done.push(("Google sign-in", today::disconnect_google(t).await));
        done.push(("iCloud sign-in", today::icloud::disconnect(t).await));
    }
    // Everything is tried first: one part that fails must not keep the others.
    let left: Vec<String> = done.into_iter().filter_map(|(what, r)| r.err().map(|e| format!("{what} ({e})"))).collect();
    if left.is_empty() {
        Ok(())
    } else {
        Err(format!("not erased: {}", left.join(", ")))
    }
}

/// Empty the clipboard, but only while it still holds the copied text. `mark` is
/// `copied_text_mark` right after the copy: with it the clipboard is not read, only compared by
/// its change count. macOS can ask the user before it lets an app read what another app copied.
/// Returns whether it was emptied. Always false on Windows, where nothing is done.
#[tauri::command]
pub fn clear_copied_text(text: String, mark: Option<i64>) -> bool {
    #[cfg(target_os = "macos")]
    return clipboard::clear(&objc2_app_kit::NSPasteboard::generalPasteboard(), &text, mark);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (text, mark);
        false
    }
}

/// How often the clipboard has changed so far. None on Windows.
#[tauri::command]
pub fn copied_text_mark() -> Option<i64> {
    #[cfg(target_os = "macos")]
    return Some(objc2_app_kit::NSPasteboard::generalPasteboard().changeCount() as i64);
    #[cfg(not(target_os = "macos"))]
    None
}

/// AppKit's clipboard is for one thread at a time. The commands above run on the main thread;
/// tests run side by side, so each one that uses a clipboard holds this.
#[cfg(test)]
pub(crate) static CLIPBOARD_TEST: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(target_os = "macos")]
mod clipboard {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};

    pub fn clear(board: &NSPasteboard, text: &str, mark: Option<i64>) -> bool {
        let same = match mark {
            Some(mark) => board.changeCount() as i64 == mark,
            // SAFETY: a constant string AppKit defines.
            None => board.stringForType(unsafe { NSPasteboardTypeString }).is_some_and(|now| now.to_string() == text),
        };
        if same {
            board.clearContents();
        }
        same
    }

    /// On a clipboard made for the test, never the user's own.
    #[cfg(test)]
    mod tests {
        use super::*;
        use objc2_foundation::NSString;

        fn copy(board: &NSPasteboard, text: &str) -> i64 {
            board.clearContents();
            assert!(board.setString_forType(&NSString::from_str(text), unsafe { NSPasteboardTypeString }));
            board.changeCount() as i64
        }
        /// Such a clipboard stays around until it is given back.
        fn forget(board: &NSPasteboard) {
            // SAFETY: a plain method without arguments; the board isn't used after it.
            let _: () = unsafe { objc2::msg_send![board, releaseGlobally] };
        }
        fn held(board: &NSPasteboard) -> Option<String> {
            board.stringForType(unsafe { NSPasteboardTypeString }).map(|s| s.to_string())
        }

        #[test]
        fn only_the_copied_text_is_cleared() {
            let _one = crate::device_data::CLIPBOARD_TEST.lock();
            let board = NSPasteboard::pasteboardWithUniqueName();
            copy(&board, "RECOVERY-KEY");
            assert!(clear(&board, "RECOVERY-KEY", None));
            assert_eq!(held(&board), None);

            copy(&board, "something newer");
            assert!(!clear(&board, "RECOVERY-KEY", None));
            assert_eq!(held(&board).as_deref(), Some("something newer"));
            forget(&board);
        }

        #[test]
        fn a_mark_from_the_copy_decides_without_reading() {
            let _one = crate::device_data::CLIPBOARD_TEST.lock();
            let board = NSPasteboard::pasteboardWithUniqueName();
            let mark = copy(&board, "RECOVERY-KEY");
            assert!(clear(&board, "", Some(mark)));
            assert_eq!(held(&board), None);

            let mark = copy(&board, "RECOVERY-KEY");
            // The same text copied again by someone else counts as theirs.
            copy(&board, "RECOVERY-KEY");
            assert!(!clear(&board, "RECOVERY-KEY", Some(mark)));
            assert_eq!(held(&board).as_deref(), Some("RECOVERY-KEY"));
            forget(&board);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn erasing_empties_the_activity_the_queue_and_when_asked_the_keys() {
        let dir = std::env::temp_dir().join(format!("focusbox-erase-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let guard = GuardState::with_test_log(&dir);
        let td = Arc::new(Todoist::with_test_queue(&dir));
        let t = Arc::new(Today::default());
        let left = |dir: &std::path::Path| {
            let mut files: Vec<(String, String)> = std::fs::read_dir(dir)
                .unwrap()
                .map(|f| f.unwrap().path())
                .map(|p| (p.file_name().unwrap().to_string_lossy().into_owned(), std::fs::read_to_string(p).unwrap()))
                .collect();
            files.sort();
            files
        };
        // The log, a copy an interrupted clean-up left, the queue, what waits for the task list and the
        // app's own store.
        std::fs::write(dir.join("focusguard-log.jsonl.tmp"), "Write the quote").unwrap();
        std::fs::write(dir.join("focusbox.json"), "{}").unwrap();
        guard.keep_parked("Write the quote");
        assert_eq!(left(&dir).len(), 5);
        assert!(left(&dir).iter().filter(|(_, text)| text.contains("Write the quote")).count() == 4);

        todoist::set_test_token(&td, "todoist-1");
        today::set_test_keys(&t, "claude-1");
        let run = |keys: bool| tauri::async_runtime::block_on(erase(&guard, &td, &t, keys));

        assert_eq!(run(false), Ok(()));
        assert_eq!(left(&dir), [("focusbox.json".into(), "{}".into()), ("todoist-queue.json".into(), "[]".to_string())]);
        assert!(guard.pending_time_is_gone(), "nothing may be written back later");
        let keys = || tauri::async_runtime::block_on(async { (td.token_async().await, today::test_keys(&t).await) });
        assert_eq!(keys(), (Some("todoist-1".into()), (Some("claude-1".into()), true)));

        assert_eq!(run(true), Ok(()));
        assert_eq!(keys(), (None, (None, false)));
        // Nothing left to erase is not an error.
        assert_eq!(run(true), Ok(()));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
