mod appstore;
mod device_data;
mod focusguard;
#[cfg(target_os = "macos")]
mod one_copy;
mod relaunch;
#[cfg(test)]
mod release_checks;
mod tasks_window;
mod toast;
mod today;
mod todoist;
mod todoist_tasks;

/// Every app command, in one place so the ACL test below exercises the same list `run()`
/// registers. Each one must also be listed in build.rs and granted in capabilities/*.json.
macro_rules! app_commands {
    () => {
        tauri::generate_handler![
            crate::appstore::app_store_read,
            crate::appstore::app_store_write,
            crate::focusguard::guard_supported,
            crate::focusguard::guard_set_config,
            crate::focusguard::get_nudge_state,
            crate::focusguard::nudge_resolve,
            crate::focusguard::guard_log_newtask,
            crate::focusguard::guard_parked,
            crate::focusguard::guard_stats,
            crate::focusguard::guard_preview_nudge,
            crate::focusguard::guard_running_apps,
            crate::focusguard::guard_in_meeting,
            crate::focusguard::guard_automation_status,
            crate::focusguard::guard_open_automation_settings,
            crate::todoist::todoist_status,
            crate::todoist::todoist_set_token,
            crate::todoist::todoist_clear_token,
            crate::todoist::park,
            crate::toast::get_toast_state,
            crate::today::today_status,
            crate::today::today_tasks,
            crate::today::today_close_task,
            crate::today::today_add_subtasks,
            crate::today::today_reopen_task,
            crate::todoist_tasks::todoist_tasks_list,
            crate::todoist_tasks::todoist_task_quick_add,
            crate::todoist_tasks::todoist_task_update,
            crate::todoist_tasks::todoist_task_delete,
            crate::todoist_tasks::todoist_task_comments,
            crate::todoist_tasks::todoist_task_comment_add,
            crate::today::claude_set_key,
            crate::today::claude_clear_key,
            crate::today::claude_complete,
            crate::today::google_connect,
            crate::today::google_disconnect,
            crate::today::google_events,
            crate::today::icloud::icloud_connect,
            crate::today::icloud::icloud_disconnect,
            crate::today::icloud::icloud_events,
            crate::today::icloud::icloud_calendars,
            crate::today::icloud::icloud_show_calendar,
            crate::today::calendar_edit::calendar_create_event,
            crate::today::calendar_edit::calendar_delete_event,
            crate::today::calendar_edit::calendar_move_event,
            crate::today::calendar_edit::calendar_update_event,
            crate::today::calendar_edit::calendar_list_writable,
            crate::today::calendar_edit::calendar_open_event,
            crate::tasks_window::open_tasks_window,
            crate::tasks_window::close_tasks_window,
            crate::relaunch::app_relaunch,
            crate::device_data::erase_device_data,
            crate::device_data::clear_copied_text,
            crate::device_data::copied_text_mark
        ]
    };
}

/// Confine the webview to the app's own origin.
///
/// The Focusbox window is chromeless — no address bar, no back button, no visual cue that
/// the page changed — and the passphrase that unwraps everything is typed inside it. A
/// same-window navigation to a remote page is therefore a convincing "session expired,
/// re-enter your sync passphrase" capture. Tauri's default navigation handler allows every
/// navigation unconditionally, and a link only has to reach `window.open(href, "_self")`
/// to use it (an anchor pasted with `target="_self"` did exactly that).
///
/// The editor-side fixes in Notes.tsx stop the known route in; this stops the class. After
/// a navigation off-origin the webview is `Origin::Remote`, so the capability's
/// `ExecutionContext::Local` no longer matches and every app command is denied — but that
/// only limits the damage, it does not prevent the phishing page from rendering.
fn nav_guard<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("focusbox-nav-guard")
        .on_navigation(|_webview, url| {
            let allowed = match url.scheme() {
                // The packaged app: `tauri://localhost` (macOS/Linux) or, on Windows,
                // `http://tauri.localhost`.
                "tauri" => true,
                "http" | "https" => match url.host_str() {
                    Some("tauri.localhost") => true,
                    // The Vite dev server. Never reachable in a shipped build.
                    Some("localhost") | Some("127.0.0.1") => cfg!(dev),
                    _ => false,
                },
                // WebKit navigates here internally while tearing a webview down.
                "about" => true,
                _ => false,
            };
            if !allowed {
                eprintln!("Focusbox: blocked navigation to {url}");
            }
            allowed
        })
        .build()
}

/// macOS: the standard menu bar plus View > Reload (Cmd+R). The menu item only asks the main
/// window to reload; the page saves what is still waiting first (src/lib/reload.ts). Windows
/// and Linux get no menu bar (one would appear inside the window), the shortcut covers them.
#[cfg(target_os = "macos")]
fn reload_menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem};
    let menu = Menu::default(app)?;
    let reload = MenuItem::with_id(app, RELOAD_MENU_ID, "Reload", true, Some("CmdOrCtrl+R"))?;
    let view = menu.items()?.into_iter().find_map(|item| match item {
        MenuItemKind::Submenu(sub) if sub.text().ok().as_deref() == Some("View") => Some(sub),
        _ => None,
    });
    match view {
        Some(view) => {
            view.insert(&reload, 0)?;
            view.insert(&PredefinedMenuItem::separator(app)?, 1)?;
        }
        None => menu.append(&reload)?,
    }
    Ok(menu)
}

#[cfg(target_os = "macos")]
const RELOAD_MENU_ID: &str = "focusbox-reload";

#[cfg(target_os = "macos")]
fn add_reload_menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use tauri::Emitter;
    match reload_menu(app) {
        Ok(menu) => {
            if let Err(e) = app.set_menu(menu) {
                eprintln!("Focusbox: could not set the menu: {e}");
                return;
            }
            app.on_menu_event(|app, event| {
                if event.id() == RELOAD_MENU_ID {
                    let _ = app.emit_to("main", "focusbox-reload", ());
                }
            });
        }
        Err(e) => eprintln!("Focusbox: could not build the menu: {e}"),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // A relaunch after an update: wait for the old instance to exit first (relaunch.rs).
    relaunch::wait_for_previous_instance();
    let context = tauri::generate_context!();

    #[cfg(target_os = "macos")]
    let first = one_copy::check(&context.config().identifier);
    #[cfg(target_os = "macos")]
    if first == one_copy::Start::Quit {
        return;
    }

    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();

    // Single-instance MUST be the first plugin registered. Desktop-only: a second launch
    // (the reported Windows "the app opens multiple times" bug) is routed into the already-
    // running instance, which just reveals + focuses the existing window instead of
    // spawning another process.
    // Left out only when another account on the Mac holds its name (one_copy.rs).
    #[cfg(target_os = "macos")]
    let single_instance = first == one_copy::Start::WithPlugin;
    #[cfg(not(target_os = "macos"))]
    let single_instance = true;
    #[cfg(desktop)]
    if single_instance {
        use tauri::Manager;
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }));
    }

    let builder = builder
        .plugin(nav_guard())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_process::init())
        .manage(appstore::StoreLock::default())
        .manage(std::sync::Arc::new(focusguard::GuardState::default()))
        .manage(std::sync::Arc::new(todoist::Todoist::default()))
        .manage(std::sync::Arc::new(today::Today::default()))
        .manage(std::sync::Arc::new(toast::ToastState::default()));

    // Window-state: desktop-only. Restores the last window position/size on
    // launch and saves it as the window moves/resizes/closes.
    // The focus-guard nudge positions itself over the current monitor every time it opens,
    // so it must not get a remembered position/size restored on top of that.
    // The Tasks window is tracked (its place and size are saved) but not restored here:
    // `open_tasks_window` does that itself, because a window pulled out by its header must
    // land under the pointer, not at its old spot.
    #[cfg(desktop)]
    let builder = builder.plugin(
        tauri_plugin_window_state::Builder::default()
            .with_denylist(&[focusguard::NUDGE_LABEL, toast::TOAST_LABEL])
            .skip_initial_state(tasks_window::LABEL)
            .build(),
    );

    // Auto-updater: desktop-only (check on launch, sign-verified, prompt-to-restart).
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    // Launch at login: desktop-only, and OFF until the user turns it on in Settings —
    // registering the plugin only makes the enable/disable/is-enabled commands available,
    // it doesn't register the app with the OS. macOS uses a LaunchAgent plist (works
    // wherever the .app lives, unlike the AppleScript login-items route); Windows uses
    // the HKCU Run key. No extra launch args: a boot launch is an ordinary launch.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_autostart::init(
        tauri_plugin_autostart::MacosLauncher::LaunchAgent,
        None,
    ));

    builder
        // The nudge and toast windows are created once and reused, never destroyed:
        // tearing a WKWebView down mid display-link refresh crashed WebKit (see
        // focusguard::WinOp). So a close request on them (Cmd+W) only hides the window.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                use tauri::{Emitter, Manager};
                match window.label() {
                    tasks_window::LABEL => {
                        let _ = window.app_handle().emit_to("main", "tasks-window-closed", ());
                    }
                    "main" => {
                        if let Some(tasks) = window.get_webview_window(tasks_window::LABEL) {
                            let _ = tasks.destroy();
                        }
                    }
                    _ => {}
                }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let label = window.label();
                if label == focusguard::NUDGE_LABEL || label == toast::TOAST_LABEL {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            focusguard::init(app.handle());
            todoist::init(app.handle());
            #[cfg(target_os = "macos")]
            add_reload_menu(app.handle());
            Ok(())
        })
        .invoke_handler(app_commands!())
        .run(context)
        .expect("error while running tauri application");
}

#[cfg(test)]
mod acl_tests {
    //! The app commands are behind the ACL now (see build.rs). A command missing from a
    //! capability fails only at runtime, as "not allowed by ACL", so pin the grants here
    //! against the real generated context.
    use std::sync::Arc;
    use tauri::test::{get_ipc_response, mock_builder, INVOKE_KEY};

    fn call(w: &tauri::WebviewWindow<tauri::test::MockRuntime>, cmd: &str) -> Result<serde_json::Value, String> {
        call_with(w, cmd, serde_json::json!({}))
    }

    pub(crate) fn call_with(
        w: &tauri::WebviewWindow<tauri::test::MockRuntime>,
        cmd: &str,
        body: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        let res = get_ipc_response(
            w,
            tauri::webview::InvokeRequest {
                cmd: cmd.into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" }
                    .parse()
                    .unwrap(),
                body: tauri::ipc::InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_string(),
            },
        );
        res.map(|b| b.deserialize::<serde_json::Value>().unwrap()).map_err(|e| e.to_string())
    }

    #[test]
    fn each_window_gets_exactly_its_commands() {
        let app = mock_builder()
            .manage(crate::appstore::StoreLock::default())
            .manage(Arc::new(crate::focusguard::GuardState::default()))
            .manage(Arc::new(crate::todoist::Todoist::default()))
            .manage(Arc::new(crate::today::Today::default()))
            .manage(Arc::new(crate::toast::ToastState::default()))
            .invoke_handler(app_commands!())
            // `test = true` skips the Info.plist embed, which run()'s context already did.
            .build(tauri::generate_context!(test = true))
            .expect("build mock app");
        let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
        let nudge = tauri::WebviewWindowBuilder::new(&app, "nudge", Default::default()).build().unwrap();

        let denied = |r: Result<serde_json::Value, String>| matches!(r, Err(e) if e.contains("not allowed"));

        // Main: its commands go through. Only commands with required arguments are called
        // with an empty body, so they stop at argument parsing (an error that is not an ACL
        // denial) and nothing touches the real store or Keychain.
        assert!(call(&main, "guard_supported").is_ok());
        for cmd in [
            "app_store_write",
            "guard_set_config",
            "guard_log_newtask",
            "guard_parked",
            "guard_stats",
            "guard_preview_nudge",
            "todoist_set_token",
            "park",
            "today_close_task",
            "today_add_subtasks",
            "today_reopen_task",
            "todoist_task_quick_add",
            "todoist_task_update",
            "todoist_task_delete",
            "todoist_task_comments",
            "todoist_task_comment_add",
            "claude_set_key",
            "claude_complete",
            "google_events",
            "icloud_connect",
            "icloud_events",
            "icloud_show_calendar",
            "calendar_create_event",
            "calendar_delete_event",
            "calendar_move_event",
            "calendar_update_event",
            "calendar_list_writable",
            "calendar_open_event",
            "erase_device_data",
            "clear_copied_text",
        ] {
            let r = call(&main, cmd);
            assert!(r.is_err() && !denied(r.clone()), "main must reach {cmd}: {r:?}");
        }
        // Exercise the camelCase payload without accessing a keychain or account.
        let edit = serde_json::json!({
            "calendarId":"me@example.com", "eventId":"abc", "etag":"\"12345\"",
            "changes":{"title":" "}, "notifyGuests":false
        });
        assert_eq!(call_with(&main, "calendar_update_event", edit), Err("\"bad_request\"".into()));
        // Undo still sends just the two ids. Invalid input stops both paths before sign-in.
        let undo = serde_json::json!({"calendarId":"primary", "eventId":"../bad"});
        assert_eq!(call_with(&main, "calendar_delete_event", undo), Err("\"bad_request\"".into()));
        let stale = serde_json::json!({"calendarId":"primary", "eventId":"abc", "etag":"*"});
        assert_eq!(call_with(&main, "calendar_delete_event", stale), Err("\"event_changed\"".into()));
        // Read-only, no arguments: safe to actually run here.
        assert!(call(&main, "guard_running_apps").is_ok());
        // Nothing was saved for later in this test, and there is no file behind it.
        assert_eq!(call_with(&main, "guard_parked", serde_json::json!({ "saved": [] })), Ok(serde_json::json!([])));
        let one = crate::device_data::CLIPBOARD_TEST.lock();
        assert!(call(&main, "copied_text_mark").is_ok());
        drop(one);
        // The nudge-only commands are refused to main.
        assert!(denied(call(&main, "get_nudge_state")));
        assert!(denied(call(&main, "nudge_resolve")));

        let tasks = tauri::WebviewWindowBuilder::new(&app, "tasks", Default::default()).build().unwrap();
        for cmd in ["today_close_task", "today_reopen_task", "todoist_task_quick_add",
                    "todoist_task_update", "todoist_task_delete", "claude_complete",
                    "today_add_subtasks", "todoist_task_comments", "todoist_task_comment_add"] {
            let r = call(&tasks, cmd);
            assert!(r.is_err() && !denied(r.clone()), "tasks must reach {cmd}: {r:?}");
        }
        for cmd in ["app_store_read", "app_store_write", "guard_parked", "today_status", "google_events",
                    "icloud_connect", "icloud_disconnect", "icloud_events", "icloud_calendars", "icloud_show_calendar",
                    "calendar_update_event", "claude_set_key", "todoist_set_token", "app_relaunch",
                    "erase_device_data", "clear_copied_text", "copied_text_mark",
                    "open_tasks_window", "close_tasks_window"] {
            assert!(denied(call(&tasks, cmd)), "tasks must not reach {cmd}");
        }
        assert!(call(&main, "close_tasks_window").is_ok());
        assert!(call(&main, "open_tasks_window").is_ok());

        // Nudge: its payload, nothing else.
        assert_eq!(call(&nudge, "get_nudge_state"), Ok(serde_json::Value::Null));
        for cmd in [
            "app_store_read",
            "app_store_write",
            "guard_set_config",
            "guard_stats",
            "todoist_status",
            "todoist_set_token",
            "todoist_clear_token",
            "park",
            "guard_supported",
            "guard_log_newtask",
            "guard_parked",
            "guard_preview_nudge",
            "guard_running_apps",
            "guard_in_meeting",
            "guard_automation_status",
            "guard_open_automation_settings",
            "today_status",
            "today_tasks",
            "today_close_task",
            "today_add_subtasks",
            "today_reopen_task",
            "todoist_tasks_list",
            "todoist_task_quick_add",
            "todoist_task_update",
            "todoist_task_delete",
            "todoist_task_comments",
            "todoist_task_comment_add",
            "claude_set_key",
            "claude_clear_key",
            "claude_complete",
            "google_connect",
            "google_disconnect",
            "google_events",
            "icloud_connect",
            "icloud_disconnect",
            "icloud_events",
            "icloud_calendars",
            "icloud_show_calendar",
            "calendar_create_event",
            "calendar_delete_event",
            "calendar_move_event",
            "calendar_update_event",
            "calendar_list_writable",
            "calendar_open_event",
            "open_tasks_window",
            "close_tasks_window",
            "app_relaunch",
            "erase_device_data",
            "clear_copied_text",
            "copied_text_mark",
        ] {
            assert!(denied(call(&nudge, cmd)), "nudge must not reach {cmd}");
        }

        // Toast: only its own payload. Nobody else gets it.
        let toast = tauri::WebviewWindowBuilder::new(&app, "toast", Default::default()).build().unwrap();
        assert_eq!(call(&toast, "get_toast_state"), Ok(serde_json::Value::Null));
        assert!(denied(call(&main, "get_toast_state")));
        assert!(denied(call(&nudge, "get_toast_state")));
        for cmd in [
            "app_store_read",
            "app_store_write",
            "guard_supported",
            "guard_set_config",
            "guard_stats",
            "guard_log_newtask",
            "guard_parked",
            "guard_preview_nudge",
            "get_nudge_state",
            "nudge_resolve",
            "todoist_status",
            "todoist_set_token",
            "todoist_clear_token",
            "park",
            "guard_running_apps",
            "guard_in_meeting",
            "guard_automation_status",
            "guard_open_automation_settings",
            "today_status",
            "today_tasks",
            "today_close_task",
            "today_add_subtasks",
            "today_reopen_task",
            "todoist_tasks_list",
            "todoist_task_quick_add",
            "todoist_task_update",
            "todoist_task_delete",
            "todoist_task_comments",
            "todoist_task_comment_add",
            "claude_set_key",
            "claude_clear_key",
            "claude_complete",
            "google_connect",
            "google_disconnect",
            "google_events",
            "icloud_connect",
            "icloud_disconnect",
            "icloud_events",
            "icloud_calendars",
            "icloud_show_calendar",
            "calendar_create_event",
            "calendar_delete_event",
            "calendar_move_event",
            "calendar_update_event",
            "calendar_list_writable",
            "calendar_open_event",
            "open_tasks_window",
            "close_tasks_window",
            "app_relaunch",
            "erase_device_data",
            "clear_copied_text",
            "copied_text_mark",
        ] {
            assert!(denied(call(&toast, cmd)), "toast must not reach {cmd}");
        }
    }
}
