// The app's own commands go through the ACL like plugin commands do. Without this manifest
// Tauri lets every local window call every app command, and there is now a second
// window (the focus-guard nudge) that should only reach the two commands it needs. Each
// name below gets `allow-<name>` / `deny-<name>` permissions generated (underscores become
// hyphens); capabilities/default.json grants the main window its set and
// capabilities/nudge.json grants the nudge its two.
//
// Adding a command: list it here AND in `generate_handler!` in lib.rs AND grant it in a
// capability, or calls to it fail at runtime with "not allowed by ACL".
const COMMANDS: &[&str] = &[
    "app_store_read",
    "app_store_write",
    "guard_supported",
    "guard_set_config",
    "get_nudge_state",
    "nudge_resolve",
    "guard_log_newtask",
    "guard_parked",
    "guard_stats",
    "guard_preview_nudge",
    "guard_running_apps",
    "guard_in_meeting",
    "guard_automation_status",
    "guard_open_automation_settings",
    "todoist_status",
    "todoist_set_token",
    "todoist_clear_token",
    "park",
    "get_toast_state",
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
];

// The Google sign-in client ("Desktop app" OAuth client) is compiled in by today.rs with
// option_env!. Release CI sets FOCUSBOX_GOOGLE_CLIENT_ID / FOCUSBOX_GOOGLE_CLIENT_SECRET from
// GitHub Actions secrets; in dev they come from the gitignored src-tauri/.env.google, two
// KEY=value lines:
//   FOCUSBOX_GOOGLE_CLIENT_ID=<id>.apps.googleusercontent.com
//   FOCUSBOX_GOOGLE_CLIENT_SECRET=<secret>
// (a "Desktop app" OAuth client from Google Cloud: Calendar API enabled, consent screen in
// Testing with your account as a test user). A variable set in the environment wins over
// the file. Without either, the app builds fine and Settings says Google sign-in isn't set
// up in this build.
const GOOGLE_VARS: [&str; 2] = ["FOCUSBOX_GOOGLE_CLIENT_ID", "FOCUSBOX_GOOGLE_CLIENT_SECRET"];
const GOOGLE_ENV_FILE: &str = ".env.google";

fn google_client_env() {
    for var in GOOGLE_VARS {
        println!("cargo:rerun-if-env-changed={var}");
    }
    // Watched only while it exists: a missing path makes cargo rerun this script (and
    // rebuild the crate) on every build. After creating the file, `touch src-tauri/build.rs`.
    let path = std::path::Path::new(GOOGLE_ENV_FILE);
    if !path.exists() {
        return;
    }
    println!("cargo:rerun-if-changed={GOOGLE_ENV_FILE}");
    let Ok(text) = std::fs::read_to_string(path) else {
        println!("cargo:warning={GOOGLE_ENV_FILE} could not be read; building without Google sign-in");
        return;
    };
    for line in text.lines() {
        let line = line.trim();
        let line = line.strip_prefix("export ").unwrap_or(line);
        let Some((key, value)) = line.split_once('=') else { continue };
        let key = key.trim();
        if !GOOGLE_VARS.contains(&key) || std::env::var(key).is_ok_and(|v| !v.trim().is_empty()) {
            continue;
        }
        let value = value.trim().trim_matches(|c| c == '"' || c == '\'').trim();
        // Cargo shows build-script output only with -vv or when the script fails.
        if !value.is_empty() && !value.contains('\n') {
            println!("cargo:rustc-env={key}={value}");
        }
    }
}

/// Windows: put the Visual C++ runtime inside the app. Without it the app needs a package that
/// many PCs don't have, and then it doesn't start at all. tauri-build does this when the variable
/// is "true". The Tauri CLI set it until 2.11 and no longer does.
fn static_windows_runtime() {
    const VAR: &str = "STATIC_VCRUNTIME";
    println!("cargo:rerun-if-env-changed={VAR}");
    if std::env::var_os(VAR).is_none() {
        std::env::set_var(VAR, "true");
    }
}

fn main() {
    google_client_env();
    static_windows_runtime();
    let mut attributes = tauri_build::Attributes::new()
        .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS));
    // Development builds also get capabilities-dev/ (a sync server on this machine). A release
    // reads capabilities/ only, as Tauri does by itself.
    if tauri_build::is_dev() {
        println!("cargo:rerun-if-changed=capabilities");
        println!("cargo:rerun-if-changed=capabilities-dev");
        attributes = attributes.capabilities_path_pattern("./capabilities*/**/*");
    }
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
