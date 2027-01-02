//! Focus guard: notices when the user drifts off the current Focus task and puts a
//! full-screen nudge in front of them.
//!
//! Why this lives in Rust and not in the main webview: the webview's timers are throttled
//! (or stopped outright) while its window is hidden or occluded, which is exactly when the
//! guard has to keep working. So the frontend only pushes *facts* (is the guard on, what is
//! the Focus task, is the timer running, the allow-list) through
//! `guard_set_config`, and a plain OS thread here does the sampling and the counting.
//!
//! Layout of this file:
//! - pure logic, unit-tested, no clock and no OS: [`GuardConfig`], [`mode_for`],
//!   domain matching, and the drift state machine [`Machine`];
//! - the event log (JSONL in the app data dir) used for the stats view;
//! - the macOS platform layer (frontmost app via NSWorkspace, the active browser tab via
//!   `osascript`, re-activating an app, raising the nudge window), with no-op fallbacks so
//!   the Windows build compiles;
//! - the watcher thread, the nudge window, and the Tauri commands.
//!
//! The start nudge (`Mode::Start`) is the second job of the same machine: during work hours,
//! with no timer running, ten minutes at the Mac (a light sample: idle time, lock state and
//! the app in front, no browser tab) ask the main window for fresh Today data and then put a
//! "pick / start / resume" nudge up. Everything it needs from the app arrives inside
//! `guard_set_config` (the Today facts, the work hours and its memory of stops and snoozes),
//! and every answer travels back the same way: Rust emits a `guard://start-*` event to the
//! main window and reads the result off the next config push, with a 5 second wait
//! ([`ANSWER_TIMEOUT`]) that is measured on the wall clock and ends the nudge if the hidden
//! window never answers. No Tauri command was added for it.
//!
//! "Save it for later" goes to Todoist, or without the plan or a key to Focusbox's own task list. Only
//! the main window writes that list, and it may be loading or about to close, so the text is kept here
//! (in [`PARKED_FILE`] too) from `guard://park` until `guard_parked` says that it is in the list.

use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

use crate::todoist::{self, QueueItem, Todoist};

/// Focusbox's own bundle id. Always on-task: the nudge itself, Settings, the notes.
pub const SELF_BUNDLE_ID: &str = "com.mathiass.focusbox";

/// How often the watcher samples the frontmost app.
const TICK: Duration = Duration::from_secs(2);
/// Longest gap one sample may account for. A sleeping Mac or a stalled thread must not turn
/// into "off task for 40 minutes" the moment it wakes up.
const MAX_STEP_MS: u64 = 5_000;
/// Focused time is logged in whole minutes while on task (away time likewise).
const FOCUSED_CHUNK_MS: u64 = 60_000;
/// On task, no input still counts as focused (waiting on a build or an AI agent,
/// reading) for this long; past it the user is away.
const LONG_IDLE_MS: u64 = 15 * 60_000;
/// Minimum length of a typed reason (trimmed, in characters).
pub const MIN_REASON_CHARS: usize = 10;
/// How long the native side waits for the hidden main window to answer a freshness request,
/// "Looks right", "Start" or "Resume".
pub const ANSWER_TIMEOUT: Duration = Duration::from_secs(5);
/// The wait thread polls this often against the wall clock (see `answer_timeout`).
const ANSWER_POLL: Duration = Duration::from_millis(250);
/// A wait thread that wakes this much later than its deadline means the Mac slept (or the
/// thread stalled): what the wait was for is long gone.
const SLEPT_AFTER_MS: u64 = 15_000;

/// Time at the Mac with no timer running before the start nudge asks to appear. Fixed.
pub const START_AFTER_MS: u64 = 10 * 60_000;
/// "Remind me in 10 minutes" on the start nudge.
pub const START_SNOOZE_MS: u64 = 10 * 60_000;
/// Snoozes in a row that need no typed reason; the next one does.
pub const FREE_SNOOZES: u32 = 2;
/// Anything longer from the webview is cut, so the log can't be bloated from JS.
const MAX_TEXT_CHARS: usize = 500;
/// Log entries older than this are dropped on startup.
const LOG_RETENTION_MS: u64 = 90 * 24 * 60 * 60 * 1000;
const LOG_FILE: &str = "focusguard-log.jsonl";
/// What was saved for later and isn't in Focusbox's own task list yet. Gone when nothing waits.
const PARKED_FILE: &str = "parked-here.json";
/// The nudge window's label. Its capability (`capabilities/nudge.json`) is scoped to it.
pub const NUDGE_LABEL: &str = "nudge";

/// Browsers whose active tab address is read, and the AppleScript for each. The scripts are
/// constants keyed by bundle id: nothing from the webview or the frontmost app reaches them.
// Only the macOS platform layer reads these two; Windows has no watcher.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const BROWSERS: &[(&str, &str)] = &[
    (
        "com.google.Chrome",
        "tell application id \"com.google.Chrome\" to get URL of active tab of front window",
    ),
    (
        "company.thebrowser.Browser",
        "tell application id \"company.thebrowser.Browser\" to get URL of active tab of front window",
    ),
    (
        "com.apple.Safari",
        "tell application id \"com.apple.Safari\" to get URL of current tab of front window",
    ),
];

/// Every tab's URL in every window of a browser, for finding a video call in any tab (not
/// only the front one). Only ever sent to a browser that is already running, so it never
/// launches one. osascript prints the nested list flattened as "url, url, url".
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const ALL_TABS_SCRIPTS: &[(&str, &str)] = &[
    ("com.google.Chrome", "tell application id \"com.google.Chrome\" to get URL of tabs of windows"),
    (
        "company.thebrowser.Browser",
        "tell application id \"company.thebrowser.Browser\" to get URL of tabs of windows",
    ),
    ("com.apple.Safari", "tell application id \"com.apple.Safari\" to get URL of tabs of windows"),
];

/// Zoom starts this helper for the length of a meeting (it hosts the call's capture) and
/// quits it when the meeting ends, so its presence means "in a Zoom meeting".
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const ZOOM_MEETING_PROCESS: &str = "CptHost";

/// A browser tab that is a video call: a Google Meet room (meet.google.com/abc-defg-hij,
/// not the Meet home page) or the Zoom web client (zoom.us/wc/...).
pub fn is_meeting_url(raw: &str) -> bool {
    let Ok(u) = url::Url::parse(raw.trim()) else { return false };
    if u.scheme() != "https" && u.scheme() != "http" {
        return false;
    }
    let Some(host) = u.host_str() else { return false };
    let first = u.path().trim_start_matches('/').split('/').next().unwrap_or("");
    if host_matches(host, "meet.google.com") {
        let parts: Vec<&str> = first.split('-').collect();
        let lens: Vec<usize> = parts.iter().map(|p| p.len()).collect();
        return lens == [3, 4, 3] && parts.iter().all(|p| p.chars().all(|c| c.is_ascii_lowercase()));
    }
    host_matches(host, "zoom.us") && first == "wc"
}

/// Whether a call is open in a browser tab. When a browser didn't answer in time (`found` is
/// None) the last answer stands: a slow browser must not put a nudge over a running call.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn call_open(found: Option<bool>, last: Option<bool>) -> bool {
    found.or(last).unwrap_or(false)
}

/// Frontmost while the screen is locked or the screen saver runs: time away, not drift.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const AWAY_BUNDLES: &[&str] = &["com.apple.loginwindow", "com.apple.ScreenSaver.Engine"];

// ---------------------------------------------------------------------------------------
// Configuration pushed from the main window
// ---------------------------------------------------------------------------------------

#[derive(Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TimerState {
    Running,
    Paused,
    #[default]
    Idle,
}

/// Whole-workday mode. No longer used (2026-10-07: a paused timer is never guarded), but
/// still accepted so older main windows that send it keep deserializing.
#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Workday {
    pub enabled: bool,
    /// "HH:MM", local to `tz`.
    pub start: String,
    pub end: String,
    /// ISO weekdays, 1 = Monday … 7 = Sunday.
    pub days: Vec<u32>,
    /// IANA zone name, e.g. "Asia/Bangkok". Unknown names fall back to the system zone.
    pub tz: String,
}

impl Default for Workday {
    fn default() -> Self {
        Workday {
            enabled: false,
            start: "10:00".into(),
            end: "19:00".into(),
            days: vec![1, 2, 3, 4, 5, 6],
            tz: "Asia/Bangkok".into(),
        }
    }
}

/// What the main window knows and the watcher needs. Rust derives the guard's mode from
/// this plus the clock (for "Pause guard"), rather than the frontend sending an "active"
/// flag, because the pause runs out on its own while the webview may be throttled.
#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct GuardConfig {
    pub enabled: bool,
    /// A Focus card exists and is not done.
    pub has_task: bool,
    pub task_text: String,
    /// Normalized task text; a change starts a new task session (drift count resets).
    pub task_key: String,
    pub timer: TimerState,
    /// Bundle ids. Focusbox itself is always allowed and need not be listed.
    pub allow_apps: Vec<String>,
    /// Host suffixes: "github.com" also matches "gist.github.com".
    pub allow_domains: Vec<String>,
    pub grace_secs: u64,
    pub workday: Workday,
    /// Native blur (NSVisualEffectView) behind the translucent nudge. Applied when the
    /// nudge window is created; a change while one is open takes effect on the next one.
    pub blur: bool,
    /// No hardware input for this long (and no video in the app in front) = away.
    pub idle_after_secs: u64,
    /// "Pause guard" from Settings or the tray: epoch ms. Until then the guard is idle (no
    /// sampling, nudges or logging); it resumes by itself once this passes. 0 = not paused.
    pub paused_until: u64,
    /// The start nudge: Today facts, work hours and its memory, pushed by the main window.
    pub start: StartConfig,
    /// The new look: going back after a drift is always one press, without a typed reason.
    pub no_reason: bool,
    /// No plan: "Save it for later" goes to Focusbox's own task list, also when a Todoist key is saved.
    pub park_local: bool,
}

impl Default for GuardConfig {
    fn default() -> Self {
        GuardConfig {
            enabled: false,
            has_task: false,
            task_text: String::new(),
            task_key: String::new(),
            timer: TimerState::Idle,
            allow_apps: Vec::new(),
            allow_domains: Vec::new(),
            grace_secs: 30,
            workday: Workday::default(),
            blur: false,
            idle_after_secs: 180,
            paused_until: 0,
            start: StartConfig::default(),
            no_reason: false,
            park_local: false,
        }
    }
}

/// What the start nudge remembers between answers. Kept by the main window (localStorage on
/// this Mac) and pushed back in every config; Rust never persists it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct StartMemory {
    /// "Stop for today": the local day it was pressed ("YYYY-MM-DD"), "" when none.
    pub stopped_day: String,
    /// "Remind me in 10 minutes": epoch ms until which the nudge stays quiet, 0 = none.
    pub snoozed_until: u64,
    pub snoozes_in_row: u32,
    /// The local day `snoozes_in_row` belongs to; a different day counts it as 0.
    pub row_day: String,
}

/// The Today card as the main window last saw it. Rust only reads it.
#[derive(Deserialize, Clone, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TodayFacts {
    /// "proposal" | "active" | "finished" | "empty" | "none" | "" (never sent).
    pub state: String,
    /// Titles of the three, in card order.
    pub rows: Vec<String>,
    pub current_id: String,
    pub current_title: String,
    /// "" when the current task has none.
    pub first_step: String,
    /// The timer was started on the current task.
    pub current_on_timer: bool,
    /// Epoch ms of the last Today load.
    pub loaded_at: u64,
    /// The "YYYY-MM-DD" these facts belong to.
    pub day: String,
}

#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct StartConfig {
    /// Start-nudge switch on AND Today view on AND a Todoist key (the frontend decides).
    pub enabled: bool,
    /// Work hours, minutes after local midnight.
    pub work_start_min: u32,
    pub work_end_min: u32,
    /// ISO weekdays, 1 = Monday … 7 = Sunday.
    pub days: Vec<u32>,
    pub today: TodayFacts,
    pub memory: StartMemory,
    /// The last freshness request the main window answered.
    pub fresh_id: u64,
    /// The unfinished notes Focus line, "" when none.
    pub focus_line: String,
}

impl Default for StartConfig {
    fn default() -> Self {
        StartConfig {
            enabled: false,
            work_start_min: 540,
            work_end_min: 1080,
            days: vec![1, 2, 3, 4, 5, 6, 7],
            today: TodayFacts::default(),
            memory: StartMemory::default(),
            fresh_id: 0,
            focus_line: String::new(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    /// Nothing to watch.
    Idle,
    /// A task is active: count off-task time.
    Guard,
    /// No timer, work hours, something due today: count time at the Mac for the start nudge.
    Start,
}

/// The guard's mode for a config.
///
/// - Off: idle.
/// - A Focus task with the timer running: guard.
/// - Anything else is idle:
///   - A paused timer is never guarded. Pausing is how the owner says "I'm doing something
///     else now" (2026-10-07), so drifting then is not drift. This replaced whole-workday
///     mode, which kept a paused task guarded during work hours.
///   - No task or no timer running gets no on-screen "start a task" prompt (2026-10-05).
///     A Focus card with an idle timer gets a quiet in-app reminder in the main window
///     instead (src/lib/timerPrompt.ts).
pub fn mode_for(cfg: &GuardConfig) -> Mode {
    if cfg.enabled && cfg.has_task && cfg.timer == TimerState::Running {
        Mode::Guard
    } else {
        Mode::Idle
    }
}

/// `mode_for`, with "Pause guard" applied: while `now_epoch_ms < paused_until` the guard is
/// idle. Evaluated every tick, so it resumes by itself.
pub fn effective_mode(cfg: &GuardConfig, now_epoch_ms: u64) -> Mode {
    if now_epoch_ms < cfg.paused_until {
        Mode::Idle
    } else {
        mode_for(cfg)
    }
}

/// A new pause starting (or an existing one being extended) with this config push.
/// Returns its length in seconds from now, for the log.
pub fn pause_started(old_until: u64, new_until: u64, now_epoch_ms: u64) -> Option<u64> {
    (new_until > now_epoch_ms && new_until > old_until.max(now_epoch_ms))
        .then(|| (new_until - now_epoch_ms) / 1000)
}

/// The local calendar moment, handed in by the caller (the pure logic reads no clock).
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct LocalNow {
    /// "YYYY-MM-DD", the same format as `localDay` in focusGuard.ts.
    pub day: String,
    /// ISO weekday, 1 = Monday … 7 = Sunday; 0 = unknown.
    pub weekday: u32,
    /// Minutes after local midnight, 0..1440.
    pub minute: u32,
}

/// Build a `LocalNow` from broken-down time. `mon0` is the 0-based month, `wday0` counts
/// from Sunday = 0 (C's `tm_wday`); the weekday comes out ISO (Sunday = 7).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))] // only the macOS `local_now` calls it
pub fn local_from_tm(year: i32, mon0: i32, mday: i32, wday0: i32, hour: i32, min: i32) -> LocalNow {
    LocalNow {
        day: format!("{year:04}-{:02}-{mday:02}", mon0 + 1),
        weekday: if wday0 == 0 { 7 } else { wday0 as u32 },
        minute: (hour * 60 + min).max(0) as u32,
    }
}

/// Whether `minute` (after local midnight) is inside the work hours. A start after the end
/// crosses midnight; equal start and end is never.
pub fn in_work_hours(start_min: u32, end_min: u32, minute: u32) -> bool {
    use std::cmp::Ordering::*;
    match start_min.cmp(&end_min) {
        Less => start_min <= minute && minute < end_min,
        Greater => minute >= start_min || minute < end_min,
        Equal => false,
    }
}

/// Snoozes in a row that still count: midnight resets them with no event.
pub fn effective_snoozes(m: &StartMemory, day: &str) -> u32 {
    if m.row_day == day {
        m.snoozes_in_row
    } else {
        0
    }
}

/// The memory after "Remind me in 10 minutes" pressed at `now_epoch_ms` on local `day`.
pub fn snoozed(m: &StartMemory, now_epoch_ms: u64, day: &str) -> StartMemory {
    StartMemory {
        snoozed_until: now_epoch_ms.saturating_add(START_SNOOZE_MS),
        snoozes_in_row: effective_snoozes(m, day).saturating_add(1),
        row_day: day.to_string(),
        stopped_day: m.stopped_day.clone(),
    }
}

/// The memory after "Stop for today" on local `day`.
pub fn stopped(m: &StartMemory, day: &str) -> StartMemory {
    StartMemory { stopped_day: day.to_string(), ..m.clone() }
}

/// Why the start nudge must stay quiet now, first match wins; None = it may count and show.
/// Pure: the clock and the local time come in as arguments.
pub fn start_quiet_reason(cfg: &GuardConfig, now_epoch_ms: u64, local: &LocalNow) -> Option<&'static str> {
    let st = &cfg.start;
    if !cfg.enabled || !st.enabled {
        return Some("off");
    }
    if now_epoch_ms < cfg.paused_until {
        return Some("paused");
    }
    if cfg.timer == TimerState::Running {
        return Some("timer");
    }
    if !st.days.contains(&local.weekday) || !in_work_hours(st.work_start_min, st.work_end_min, local.minute) {
        return Some("hours");
    }
    // Yesterday's facts are never offered; the app is asked to reload instead.
    if !st.today.day.is_empty() && st.today.day != local.day {
        return Some("stale");
    }
    let due = match st.today.state.as_str() {
        "proposal" => !st.today.rows.is_empty(),
        "active" => !st.today.current_title.trim().is_empty(),
        _ => false,
    };
    if !due {
        return Some("nothing");
    }
    if !st.memory.stopped_day.is_empty() && st.memory.stopped_day == local.day {
        return Some("stopped");
    }
    if now_epoch_ms < st.memory.snoozed_until {
        return Some("snoozed");
    }
    None
}

/// The watcher's mode: the drift guard wins; else the start nudge when nothing keeps it
/// quiet; else idle. `mode_for` and `effective_mode` are unchanged.
pub fn watch_mode(cfg: &GuardConfig, now_epoch_ms: u64, local: &LocalNow) -> Mode {
    if effective_mode(cfg, now_epoch_ms) == Mode::Guard {
        Mode::Guard
    } else if start_quiet_reason(cfg, now_epoch_ms, local).is_none() {
        Mode::Start
    } else {
        Mode::Idle
    }
}

// ---------------------------------------------------------------------------------------
// Domain matching
// ---------------------------------------------------------------------------------------

/// Reduce a user-typed site ("https://www.GitHub.com/foo", "*.notion.so") to a bare host
/// suffix ("github.com", "notion.so"). None if nothing host-like is left.
pub fn normalize_domain(raw: &str) -> Option<String> {
    let mut s = raw.trim().to_ascii_lowercase();
    if let Some(i) = s.find("://") {
        s = s[i + 3..].to_string();
    }
    if let Some(i) = s.find(|c| matches!(c, '/' | '?' | '#')) {
        s.truncate(i);
    }
    if let Some(i) = s.rfind('@') {
        s = s[i + 1..].to_string();
    }
    if let Some(i) = s.find(':') {
        s.truncate(i);
    }
    let s = s.trim_start_matches("*.").trim_start_matches("www.").trim_matches('.');
    if s.is_empty() || !s.contains('.') || s.contains(char::is_whitespace) {
        return None;
    }
    Some(s.to_string())
}

/// Host-suffix match on label boundaries: "github.com" matches "github.com" and
/// "gist.github.com" but not "notgithub.com".
pub fn host_matches(host: &str, pattern: &str) -> bool {
    let host = host.trim().trim_end_matches('.').to_ascii_lowercase();
    let Some(p) = normalize_domain(pattern) else {
        return false;
    };
    host == p || host.ends_with(&format!(".{p}"))
}

/// Short form of an osascript failure for the log: "timeout", "err -1743" (the code in
/// the trailing parentheses), or "err".
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn tab_error_note(e: &str) -> String {
    if e == "timeout" {
        return e.into();
    }
    let code = e
        .rsplit_once('(')
        .and_then(|(_, tail)| tail.split_once(')'))
        .map(|(c, _)| c.trim())
        .filter(|c| c.starts_with('-') && c[1..].chars().all(|ch| ch.is_ascii_digit()));
    match code {
        Some(c) => format!("err {c}"),
        None => "err".into(),
    }
}

/// The host of an http(s) URL, lowercased. Anything else (chrome://newtab, file://,
/// about:blank, garbage) has no domain.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn url_host(raw: &str) -> Option<String> {
    let u = url::Url::parse(raw.trim()).ok()?;
    if u.scheme() != "http" && u.scheme() != "https" {
        return None;
    }
    let h = u.host_str()?.trim_end_matches('.').to_ascii_lowercase();
    (!h.is_empty()).then_some(h)
}

// ---------------------------------------------------------------------------------------
// The drift state machine (pure)
// ---------------------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct FrontApp {
    pub bundle_id: Option<String>,
    pub name: String,
    /// Active tab host, only for a supported browser whose tab could be read.
    pub domain: Option<String>,
    /// A supported browser is in front but its tab couldn't be read: Automation access
    /// was denied (macOS drops it when an update changes the app's signature) or the read
    /// timed out. On or off task can't be told, so it isn't counted as drift.
    pub tab_unreadable: bool,
    /// How the tab read went when it gave no site (logged with a drift; see LogEntry.tab).
    pub tab_note: Option<String>,
    /// The frontmost process is this one (covers the dev build, which has no bundle id).
    pub is_self: bool,
    /// Seconds since the last real (HID) keyboard/mouse/trackpad input.
    pub idle_secs: u64,
    /// The app in front holds a display-sleep assertion (a video playing). Only looked
    /// up once `idle_secs` reaches the idle threshold; false otherwise.
    pub video: bool,
    /// Process id of the frontmost app (0 if unknown). Used to put the nudge on the
    /// monitor of the window the user is actually working in.
    pub pid: i32,
}

impl FrontApp {
    /// What the nudge calls it: the site if known, else the app.
    pub fn label(&self) -> String {
        self.domain.clone().unwrap_or_else(|| self.name.clone())
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Sample {
    /// Screen locked / screen saver / nothing frontmost: neither on nor off task.
    Away,
    /// In a Zoom or Google Meet call. The guard stands down completely: any nudge on
    /// screen closes and nothing counts as off task.
    Meeting,
    Front(FrontApp),
}

/// A rectangle in macOS global display coordinates: points, origin at the top-left of the
/// primary display, y growing down (what CGWindowBounds and CGDisplayBounds use).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    fn overlap(&self, o: &Rect) -> f64 {
        let w = (self.x + self.w).min(o.x + o.w) - self.x.max(o.x);
        let h = (self.y + self.h).min(o.y + o.h) - self.y.max(o.y);
        if w > 0.0 && h > 0.0 {
            w * h
        } else {
            0.0
        }
    }
}

/// A Tauri monitor (physical position and size) as a Rect in global points. On macOS, tao
/// derives the physical position as CGDisplayBounds.origin × the monitor's own scale
/// factor, and the size as the display's point size × that scale, so dividing by the
/// monitor's own scale recovers CG points even with mixed-DPI displays.
pub fn monitor_points(pos: (i32, i32), size: (u32, u32), scale: f64) -> Rect {
    let s = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    Rect { x: pos.0 as f64 / s, y: pos.1 as f64 / s, w: size.0 as f64 / s, h: size.1 as f64 / s }
}

/// The monitor a window belongs to: the one containing its centre, else the one it
/// overlaps most. None when it is on none of them (the caller falls back).
pub fn pick_monitor(win: Rect, monitors: &[Rect]) -> Option<usize> {
    let (cx, cy) = (win.x + win.w / 2.0, win.y + win.h / 2.0);
    if let Some(i) = monitors
        .iter()
        .position(|m| cx >= m.x && cx < m.x + m.w && cy >= m.y && cy < m.y + m.h)
    {
        return Some(i);
    }
    monitors
        .iter()
        .enumerate()
        .map(|(i, m)| (i, win.overlap(m)))
        .filter(|(_, a)| *a > 0.0)
        .max_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(i, _)| i)
}

/// Whether the user counts as away from this sample.
/// - Off task: no input for the idle threshold, unless the app in front plays video
///   (watching YouTube passively is drift, not absence).
/// - On task: quiet time is still work (waiting on an agent, reading) up to
///   LONG_IDLE_MS; past that, away.
pub fn is_away(cfg: &GuardConfig, app: &FrontApp, on_task: bool) -> bool {
    let idle_ms = app.idle_secs.saturating_mul(1000);
    if on_task {
        idle_ms >= LONG_IDLE_MS
    } else {
        idle_ms >= cfg.idle_after_secs.max(1).saturating_mul(1000) && !app.video
    }
}

pub fn is_on_task(cfg: &GuardConfig, app: &FrontApp) -> bool {
    if app.is_self {
        return true;
    }
    if let Some(b) = &app.bundle_id {
        if b.eq_ignore_ascii_case(SELF_BUNDLE_ID)
            || cfg.allow_apps.iter().any(|a| a.trim().eq_ignore_ascii_case(b))
        {
            return true;
        }
    }
    if app.tab_unreadable {
        return true;
    }
    match &app.domain {
        Some(host) => cfg.allow_domains.iter().any(|p| host_matches(host, p)),
        None => false,
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NudgeKind {
    Drift { app: FrontApp, count: u32 },
    /// "Start" nudge. `back_bundle`/`pid`: the app that was in front when the ten minutes ran
    /// out (None for Focusbox itself).
    Start { back_bundle: Option<String>, pid: i32, snoozes_in_row: u32 },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Action {
    OpenNudge(NudgeKind),
    CloseNudge,
    /// Seconds of on-task time to log against `task`.
    Focused { task: String, secs: u64 },
    /// Seconds the user was away (idle or locked) while the guard was active.
    Away { task: String, secs: u64 },
    /// Ten minutes at the Mac: ask the main window for fresh Today data before showing.
    AskFresh,
    /// A start nudge closed on its own; the reason is for the log ("mode", "call", "locked").
    StartClosed(&'static str),
}

#[derive(Debug)]
pub struct Machine {
    mode: Mode,
    last_ms: Option<u64>,
    task_key: String,
    task_text: String,
    off_ms: u64,
    focused_ms: u64,
    drift_count: u32,
    last_on_task_bundle: Option<String>,
    nudge: Option<NudgeKind>,
    away_ms: u64,
    /// Start mode: time at the Mac with no timer running, towards START_AFTER_MS.
    start_ms: u64,
    /// The wall clock at the last step. The monotonic clock stops while the Mac sleeps; this
    /// one does not, so a jump bigger than "Idle after" means it slept.
    last_wall_ms: Option<u64>,
    /// The app in front when the ten minutes ran out, while the fresh Today data is awaited.
    ask: Option<FrontApp>,
    /// The previous step was inside a "Remind me in 10 minutes" snooze (wall clock before
    /// `snoozed_until`). Lets `step_at` tell a snooze running out from any other way into Start.
    was_snoozed: bool,
    /// Start was entered because a snooze ran out: the ten minutes count as already served,
    /// so the first usable Front step asks at once. Cleared by anything that restarts the count.
    snooze_served: bool,
}

impl Default for Machine {
    fn default() -> Self {
        Machine {
            mode: Mode::Idle,
            last_ms: None,
            task_key: String::new(),
            task_text: String::new(),
            off_ms: 0,
            focused_ms: 0,
            drift_count: 0,
            last_on_task_bundle: None,
            nudge: None,
            away_ms: 0,
            start_ms: 0,
            last_wall_ms: None,
            ask: None,
            was_snoozed: false,
            snooze_served: false,
        }
    }
}

impl Machine {
    pub fn nudge(&self) -> Option<&NudgeKind> {
        self.nudge.as_ref()
    }
    #[cfg(test)]
    pub fn drift_count(&self) -> u32 {
        self.drift_count
    }
    pub fn last_on_task_bundle(&self) -> Option<&str> {
        self.last_on_task_bundle.as_deref()
    }

    fn flush_focused(&mut self, out: &mut Vec<Action>) {
        let secs = self.focused_ms / 1000;
        self.focused_ms = 0;
        if secs > 0 && !self.task_text.is_empty() {
            out.push(Action::Focused { task: self.task_text.clone(), secs });
        }
    }

    fn flush_away(&mut self, out: &mut Vec<Action>) {
        let secs = self.away_ms / 1000;
        self.away_ms = 0;
        if secs > 0 {
            out.push(Action::Away { task: self.task_text.clone(), secs });
        }
    }

    /// Drop the time that was counted but not logged yet.
    fn forget_pending(&mut self) {
        self.focused_ms = 0;
        self.away_ms = 0;
    }

    fn add_away(&mut self, dt: u64, out: &mut Vec<Action>) {
        self.away_ms += dt;
        while self.away_ms >= FOCUSED_CHUNK_MS {
            self.away_ms -= FOCUSED_CHUNK_MS;
            out.push(Action::Away { task: self.task_text.clone(), secs: FOCUSED_CHUNK_MS / 1000 });
        }
    }

    /// Whether the ten minutes ran out and the fresh Today data is awaited.
    pub fn asking(&self) -> bool {
        self.ask.is_some()
    }

    /// Show the start nudge for the pending ask. None when nothing is asked or a nudge is up.
    pub fn open_start(&mut self, snoozes_in_row: u32) -> Option<NudgeKind> {
        if self.nudge.is_some() {
            return None;
        }
        let front = self.ask.take()?;
        let back_bundle = match &front.bundle_id {
            Some(b) if !front.is_self && !b.eq_ignore_ascii_case(SELF_BUNDLE_ID) => Some(b.clone()),
            _ => None,
        };
        let kind = NudgeKind::Start { back_bundle, pid: front.pid, snoozes_in_row };
        self.nudge = Some(kind.clone());
        Some(kind)
    }

    /// Give up the pending ask (fresh data says nothing is due): a full ten minutes again.
    pub fn drop_ask(&mut self) {
        self.ask = None;
        self.start_ms = 0;
        self.snooze_served = false;
    }

    /// Close a start nudge that is up; `why` goes to the log.
    fn close_start(&mut self, why: &'static str, out: &mut Vec<Action>) {
        if matches!(self.nudge, Some(NudgeKind::Start { .. })) {
            self.nudge = None;
            out.push(Action::CloseNudge);
            out.push(Action::StartClosed(why));
        }
    }

    /// `step_at` with the wall clock equal to the monotonic one (no sleep can show). Tests only:
    /// the watcher passes the real wall clock.
    #[cfg(test)]
    pub fn step(
        &mut self,
        cfg: &GuardConfig,
        mode: Mode,
        sample: Option<&Sample>,
        now_ms: u64,
    ) -> Vec<Action> {
        self.step_at(cfg, mode, sample, now_ms, now_ms)
    }

    /// Advance by one sample taken at monotonic time `now_ms`; `wall_ms` is the epoch clock
    /// at the same moment. `sample` is None when the caller skipped sampling (idle mode).
    pub fn step_at(
        &mut self,
        cfg: &GuardConfig,
        mode: Mode,
        sample: Option<&Sample>,
        now_ms: u64,
        wall_ms: u64,
    ) -> Vec<Action> {
        let mut out = Vec::new();
        let dt = self
            .last_ms
            .map(|l| now_ms.saturating_sub(l).min(MAX_STEP_MS))
            .unwrap_or(0);
        self.last_ms = Some(now_ms);
        // The monotonic clock stands still while the Mac sleeps, the wall clock does not: a
        // wall jump of "Idle after" or more between two ticks means it slept (or the clock
        // was set). Waking up restarts the ten minutes.
        let slept = mode == Mode::Start
            && self
                .last_wall_ms
                .is_some_and(|l| wall_ms.saturating_sub(l) >= cfg.idle_after_secs.saturating_mul(1000));
        self.last_wall_ms = Some(wall_ms);
        let snooze_ran_out = self.was_snoozed && wall_ms >= cfg.start.memory.snoozed_until;
        self.was_snoozed = wall_ms < cfg.start.memory.snoozed_until;

        // A different task is a new task session.
        if cfg.task_key != self.task_key {
            self.flush_focused(&mut out);
            self.flush_away(&mut out);
            self.task_key = cfg.task_key.clone();
            self.drift_count = 0;
            self.off_ms = 0;
            self.last_on_task_bundle = None;
            if matches!(self.nudge, Some(NudgeKind::Drift { .. })) {
                self.nudge = None;
                out.push(Action::CloseNudge);
            }
        }
        self.task_text = cfg.task_text.clone();

        if mode != self.mode {
            if self.mode == Mode::Guard {
                self.flush_focused(&mut out);
            }
            self.flush_away(&mut out);
            let keep = matches!(
                (&self.nudge, mode),
                (Some(NudgeKind::Drift { .. }), Mode::Guard) | (Some(NudgeKind::Start { .. }), Mode::Start)
            );
            if self.nudge.is_some() && !keep {
                let was_start = matches!(self.nudge, Some(NudgeKind::Start { .. }));
                self.nudge = None;
                out.push(Action::CloseNudge);
                if was_start {
                    out.push(Action::StartClosed("mode"));
                }
            }
            self.off_ms = 0;
            // A step that changes the mode counts no start time.
            self.start_ms = 0;
            self.ask = None;
            self.snooze_served = false;
            self.mode = mode;
            if mode == Mode::Start {
                // A snooze that ran out counts the ten minutes as served: the first usable
                // Front step asks. After a sleep it restarts from zero like any other way in.
                self.snooze_served = snooze_ran_out && !slept;
                if !self.snooze_served {
                    return out;
                }
            }
        }
        if slept {
            self.start_ms = 0;
            self.ask = None;
            self.snooze_served = false;
        }

        match (mode, sample) {
            (Mode::Idle, _) | (_, None) => {}
            // Start mode: a call or a locked screen restarts the ten minutes and closes the
            // nudge. No away time is logged here (that belongs to a running timer's task).
            (Mode::Start, Some(Sample::Meeting)) => {
                self.close_start("call", &mut out);
                self.ask = None;
                self.start_ms = 0;
                self.snooze_served = false;
            }
            (Mode::Start, Some(Sample::Away)) => {
                self.close_start("locked", &mut out);
                self.ask = None;
                self.start_ms = 0;
                self.snooze_served = false;
            }
            (Mode::Start, Some(Sample::Front(app))) => {
                // Frozen while a nudge is up or the fresh data is awaited. Idle time does not
                // close a nudge that is already up.
                if self.nudge.is_some() || self.ask.is_some() || slept {
                    return out;
                }
                if is_away(cfg, app, false) {
                    self.start_ms = 0;
                    self.snooze_served = false;
                    return out;
                }
                self.start_ms += dt;
                if self.snooze_served || self.start_ms >= START_AFTER_MS {
                    self.snooze_served = false;
                    self.start_ms = 0;
                    self.ask = Some(app.clone());
                    out.push(Action::AskFresh);
                }
            }
            // In a call: never nudge, whatever is in front. A nudge already up goes away,
            // and the grace period starts fresh once the call ends.
            (_, Some(Sample::Meeting)) => {
                if self.nudge.take().is_some() {
                    out.push(Action::CloseNudge);
                }
                self.off_ms = 0;
            }
            // Locked / screen saver: away. Counters pause; nothing resets.
            (_, Some(Sample::Away)) => {
                if self.nudge.is_none() {
                    self.add_away(dt, &mut out);
                }
            }
            (Mode::Guard, Some(Sample::Front(app))) => {
                // Frozen while a nudge is up: it is resolved by the user, not by time, and
                // walking away doesn't close it either.
                if self.nudge.is_some() {
                    return out;
                }
                let on_task = is_on_task(cfg, app);
                if is_away(cfg, app, on_task) {
                    // Paused, not reset: the off-task count resumes where it was.
                    self.add_away(dt, &mut out);
                    return out;
                }
                if on_task {
                    self.off_ms = 0;
                    if !app.is_self {
                        if let Some(b) = &app.bundle_id {
                            if !b.eq_ignore_ascii_case(SELF_BUNDLE_ID) {
                                self.last_on_task_bundle = Some(b.clone());
                            }
                        }
                    }
                    self.focused_ms += dt;
                    while self.focused_ms >= FOCUSED_CHUNK_MS {
                        self.focused_ms -= FOCUSED_CHUNK_MS;
                        out.push(Action::Focused {
                            task: self.task_text.clone(),
                            secs: FOCUSED_CHUNK_MS / 1000,
                        });
                    }
                } else {
                    self.off_ms += dt;
                    if self.off_ms >= cfg.grace_secs.max(1) * 1000 {
                        self.off_ms = 0;
                        self.drift_count += 1;
                        let kind = NudgeKind::Drift { app: app.clone(), count: self.drift_count };
                        self.nudge = Some(kind.clone());
                        out.push(Action::OpenNudge(kind));
                    }
                }
            }
        }
        out
    }

    /// The user answered the nudge. Counting starts fresh.
    pub fn resolve(&mut self) {
        self.nudge = None;
        self.off_ms = 0;
        self.start_ms = 0;
        self.ask = None;
        self.snooze_served = false;
    }
}

/// A typed reason long enough to count (trimmed, in characters).
pub fn valid_reason(r: Option<&str>) -> bool {
    r.map(|s| s.trim().chars().count() >= MIN_REASON_CHARS).unwrap_or(false)
}

/// Whether answering `kind` with `action` needs a typed reason. Escalation: the first drift
/// of a task session can be dismissed freely; every repeat drift needs a reason for any way
/// out of the nudge (back, park, allow). Switching always needs one. The workday "pick a
/// task" prompt never does.
pub fn reason_needed(kind: &NudgeKind, action: &str) -> bool {
    match kind {
        NudgeKind::Drift { count, .. } => match action {
            "switch" => true,
            "back" | "park" | "allow" => *count >= 2,
            _ => false,
        },
        // The first two snoozes in a row are one click; from the third a reason. Stopping
        // for the day always needs one.
        NudgeKind::Start { snoozes_in_row, .. } => match action {
            "snooze" => *snoozes_in_row >= FREE_SNOOZES,
            "stop" => true,
            _ => false,
        },
    }
}

/// [`reason_needed`] under this config: with `no_reason` (the new look) every way back out of a
/// drift is free. Switching to another task still asks, and so does the start nudge.
pub fn reason_needed_for(cfg: &GuardConfig, kind: &NudgeKind, action: &str) -> bool {
    reason_needed(kind, action) && !(cfg.no_reason && matches!(kind, NudgeKind::Drift { .. }) && action != "switch")
}

/// Where "Save it for later" puts it: "tasks" (Focusbox's own list) or "todoist". "" while it isn't
/// known whether there is a Todoist key.
pub fn saves_to(park_local: bool, has_key: Option<bool>) -> &'static str {
    match (park_local, has_key) {
        (true, _) | (_, Some(false)) => "tasks",
        (_, Some(true)) => "todoist",
        (_, None) => "",
    }
}

fn clip(s: &str) -> String {
    s.trim().chars().take(MAX_TEXT_CHARS).collect()
}

// ---------------------------------------------------------------------------------------
// Event log (JSONL) for the stats view
// ---------------------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LogEntry {
    /// Unix epoch milliseconds. The frontend buckets by local day.
    pub ts: u64,
    /// drift | back | park | switch | allow | focused_secs | newtask_park | newtask_switch
    pub kind: String,
    pub task: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub domain: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// What was parked (kind "park"). The reason, if one was required, stays in `reason`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secs: Option<u64>,
    /// Drift in a browser: how its tab read went when no site was known ("timeout",
    /// "err -1743", "scheme chrome"). Diagnostics for a nudge that names the browser.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab: Option<String>,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Keep the lines newer than `cutoff_ms`; unparseable lines are dropped too. Returns the
/// kept text and whether anything was dropped.
pub fn prune_log(content: &str, cutoff_ms: u64) -> (String, bool) {
    let mut kept = String::new();
    let mut dropped = false;
    for line in content.lines() {
        if line.trim().is_empty() {
            continue;
        }
        match serde_json::from_str::<LogEntry>(line) {
            Ok(e) if e.ts >= cutoff_ms => {
                kept.push_str(line);
                kept.push('\n');
            }
            _ => dropped = true,
        }
    }
    (kept, dropped)
}

pub fn read_log_since(path: &Path, since_ms: u64) -> Vec<LogEntry> {
    let Ok(content) = fs::read_to_string(path) else {
        return Vec::new();
    };
    content
        .lines()
        .filter_map(|l| serde_json::from_str::<LogEntry>(l).ok())
        .filter(|e| e.ts >= since_ms)
        .collect()
}

fn append_log(path: &Path, entry: &LogEntry) {
    let Ok(mut line) = serde_json::to_string(entry) else {
        return;
    };
    line.push('\n');
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    match OpenOptions::new().create(true).append(true).open(path) {
        Ok(mut f) => {
            if let Err(e) = f.write_all(line.as_bytes()) {
                eprintln!("Focusbox: focus guard log write failed: {e}");
            }
        }
        Err(e) => eprintln!("Focusbox: focus guard log open failed: {e}"),
    }
}

/// Drop entries past retention. Rewrites atomically (temp + rename) and only when
/// something actually expired.
fn prune_log_file(path: &Path) {
    let Ok(content) = fs::read_to_string(path) else {
        return;
    };
    let cutoff = now_epoch_ms().saturating_sub(LOG_RETENTION_MS);
    let (kept, dropped) = prune_log(&content, cutoff);
    if !dropped {
        return;
    }
    let tmp = path.with_extension("jsonl.tmp");
    let ok = fs::File::create(&tmp)
        .and_then(|mut f| {
            f.write_all(kept.as_bytes())?;
            f.sync_all()
        })
        .and_then(|_| fs::rename(&tmp, path));
    if let Err(e) = ok {
        eprintln!("Focusbox: focus guard log prune failed: {e}");
        let _ = fs::remove_file(&tmp);
    }
}

// ---------------------------------------------------------------------------------------
// Platform layer
// ---------------------------------------------------------------------------------------

#[cfg(target_os = "macos")]
mod platform {
    //! Read-only toward other apps: the only things read are the frontmost app
    //! (NSWorkspace), the HID idle time (CoreGraphics), power assertions (IOKit) and, for a
    //! supported browser while the user is active, its tab address (osascript). No events
    //! are synthesized; no other app is activated except by the explicit "Back to task".
    use super::{
        is_meeting_url, url_host, FrontApp, Sample, ALL_TABS_SCRIPTS, AWAY_BUNDLES, BROWSERS, ZOOM_MEETING_PROCESS,
    };
    use objc2::runtime::AnyObject;
    use objc2::rc::Retained;
    use objc2_foundation::{NSArray, NSDictionary, NSNumber};
    use std::sync::Mutex;
    use objc2_app_kit::{
        NSApplicationActivationOptions, NSRunningApplication, NSStatusWindowLevel, NSWindow,
        NSWindowCollectionBehavior, NSWorkspace,
    };
    use objc2_foundation::NSString;
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    pub const SUPPORTED: bool = true;
    const OSASCRIPT_TIMEOUT: Duration = Duration::from_millis(1500);
    /// More tab addresses than any browser holds; past it the answer is given up on.
    const MAX_OUTPUT_BYTES: u64 = 16 * 1024 * 1024;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state_id: i32, event_type: u32) -> f64;
    }
    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOPMCopyAssertionsByProcess(assertions_by_pid: *mut *mut std::ffi::c_void) -> i32;
    }
    /// kCGEventSourceStateHIDSystemState: only real hardware input resets it, so synthetic
    /// events (automation driving a browser over CDP, scripts) never make the user look
    /// present.
    const HID_SYSTEM_STATE: i32 = 1;
    /// kCGAnyInputEventType (~0).
    const ANY_INPUT_EVENT: u32 = u32::MAX;
    /// Assertion types that keep the display awake: what video playback takes. System-
    /// sleep-only assertions (PreventUserIdleSystemSleep, e.g. `caffeinate -i`) don't count.
    const DISPLAY_ASSERTIONS: &[&str] = &["PreventUserIdleDisplaySleep", "NoDisplaySleepAssertion"];

    /// Last tab host read per frontmost pid. While the user is idle the browser isn't
    /// queried (no point poking it, and its tab can't have changed by the user's hand), so
    /// the last known host stands in.
    static LAST_HOST: Mutex<Option<(i32, Option<String>, bool)>> = Mutex::new(None);

    /// Name of a browser that refused Automation access (-1743) since the last
    /// `take_tab_denied`. The watcher turns it into a one-time warning toast.
    static TAB_DENIED: Mutex<Option<String>> = Mutex::new(None);

    pub fn take_tab_denied() -> Option<String> {
        TAB_DENIED.lock().ok().and_then(|mut d| d.take())
    }

    /// Seconds since the last hardware keyboard/mouse/trackpad input. No permission needed.
    fn hid_idle_secs() -> u64 {
        let s = unsafe { CGEventSourceSecondsSinceLastEventType(HID_SYSTEM_STATE, ANY_INPUT_EVENT) };
        if s.is_finite() && s > 0.0 {
            s as u64
        } else {
            0
        }
    }

    fn pid_path(pid: i32) -> Option<String> {
        let mut buf = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        let n = unsafe { libc::proc_pidpath(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
        if n <= 0 {
            return None;
        }
        buf.truncate(n as usize);
        String::from_utf8(buf).ok()
    }

    fn number(o: &AnyObject) -> Option<i32> {
        o.downcast_ref::<NSNumber>().map(|n| n.intValue())
    }

    fn float(o: &AnyObject) -> Option<f64> {
        o.downcast_ref::<NSNumber>().map(|n| n.doubleValue())
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> *mut std::ffi::c_void;
    }
    const ON_SCREEN_ONLY: u32 = 1 << 0;
    const EXCLUDE_DESKTOP_ELEMENTS: u32 = 1 << 4;
    const NULL_WINDOW_ID: u32 = 0;

    /// Running regular apps (the ones with a Dock icon), minus Focusbox, sorted by name.
    pub fn running_apps() -> Vec<super::RunningApp> {
        objc2::rc::autoreleasepool(|_| {
            let me = std::process::id() as i32;
            let apps = NSWorkspace::sharedWorkspace().runningApplications();
            let mut out: Vec<super::RunningApp> = Vec::new();
            for i in 0..apps.count() {
                let a = apps.objectAtIndex(i);
                if a.activationPolicy() != objc2_app_kit::NSApplicationActivationPolicy::Regular
                    || a.processIdentifier() == me
                {
                    continue;
                }
                let Some(bundle_id) = a.bundleIdentifier().map(|s| s.to_string()) else { continue };
                if out.iter().any(|r| r.bundle_id == bundle_id) {
                    continue;
                }
                let name = a.localizedName().map(|s| s.to_string()).unwrap_or_else(|| bundle_id.clone());
                out.push(super::RunningApp { bundle_id, name });
            }
            out.sort_by_key(|r| r.name.to_lowercase());
            out
        })
    }

    /// Bounds (global points) of `pid`'s frontmost normal window. The window list comes
    /// back front-to-back; the first layer-0 window of that pid with a real size wins.
    /// Only owner pid, layer and bounds are read, none of which need Screen Recording
    /// permission (window names would, and are never touched).
    pub fn front_window_rect(pid: i32) -> Option<super::Rect> {
        if pid <= 0 {
            return None;
        }
        objc2::rc::autoreleasepool(|_| {
            let raw = unsafe { CGWindowListCopyWindowInfo(ON_SCREEN_ONLY | EXCLUDE_DESKTOP_ELEMENTS, NULL_WINDOW_ID) };
            if raw.is_null() {
                return None;
            }
            // CFArray is toll-free bridged to NSArray; "Copy" = owned, released on drop.
            let list = unsafe { Retained::from_raw(raw.cast::<NSArray>()) }?;
            let s = objc2_foundation::NSString::from_str;
            let (k_pid, k_layer, k_bounds) = (s("kCGWindowOwnerPID"), s("kCGWindowLayer"), s("kCGWindowBounds"));
            let (k_x, k_y, k_w, k_h) = (s("X"), s("Y"), s("Width"), s("Height"));
            for i in 0..list.count() {
                let item = list.objectAtIndex(i);
                let Some(win) = item.downcast_ref::<NSDictionary>() else { continue };
                if win.objectForKey(&k_pid).and_then(|o| number(&o)) != Some(pid) {
                    continue;
                }
                if win.objectForKey(&k_layer).and_then(|o| number(&o)) != Some(0) {
                    continue;
                }
                let Some(b) = win.objectForKey(&k_bounds) else { continue };
                let Some(b) = b.downcast_ref::<NSDictionary>() else { continue };
                let get = |k| b.objectForKey(k).and_then(|o| float(&o));
                let (Some(x), Some(y), Some(w), Some(h)) = (get(&k_x), get(&k_y), get(&k_w), get(&k_h)) else {
                    continue;
                };
                if w >= 50.0 && h >= 50.0 {
                    return Some(super::Rect { x, y, w, h });
                }
            }
            None
        })
    }

    /// Whether the frontmost app holds a display-sleep assertion (video playing).
    ///
    /// The assertion counts as the front app's when it is held by the front app's pid,
    /// made on its behalf (`AssertionOnBehalfOfPID`, which WebKit sets for its media
    /// processes), or held by a process whose executable lives inside the front app's
    /// bundle (Chrome/Arc "Helper (Renderer/GPU)" processes are nested in the .app).
    /// Bundle-path containment was chosen over walking parent pids: helpers are often
    /// launched via launchd/XPC, so the parent chain doesn't reliably reach the app.
    /// Anything else, including background `caffeinate`, is ignored. Any failure = no video.
    fn video_in_front(front_pid: i32, bundle_path: Option<&str>) -> bool {
        let mut raw: *mut std::ffi::c_void = std::ptr::null_mut();
        if unsafe { IOPMCopyAssertionsByProcess(&mut raw) } != 0 || raw.is_null() {
            return false;
        }
        // CFDictionary is toll-free bridged to NSDictionary; "Copy" = we own it, and
        // Retained releases it on drop. Every level is type-checked before use.
        let Some(dict) = (unsafe { Retained::from_raw(raw.cast::<NSDictionary<AnyObject, AnyObject>>()) })
        else {
            return false;
        };
        let bundle_prefix = bundle_path.map(|p| format!("{}/", p.trim_end_matches('/')));
        let type_key = objc2_foundation::NSString::from_str("AssertType");
        let behalf_key = objc2_foundation::NSString::from_str("AssertionOnBehalfOfPID");
        let keys = dict.allKeys();
        for i in 0..keys.count() {
            let key = keys.objectAtIndex(i);
            let Some(pid) = number(&key) else { continue };
            let Some(list) = dict.objectForKey(&key) else { continue };
            let Some(list) = list.downcast_ref::<NSArray>() else { continue };
            for j in 0..list.count() {
                let item = list.objectAtIndex(j);
                let Some(a) = item.downcast_ref::<NSDictionary>() else { continue };
                let ty = a
                    .objectForKey(&type_key)
                    .and_then(|t| t.downcast_ref::<objc2_foundation::NSString>().map(|s| s.to_string()));
                if !ty.map(|t| DISPLAY_ASSERTIONS.contains(&t.as_str())).unwrap_or(false) {
                    continue;
                }
                if pid == front_pid {
                    return true;
                }
                if a.objectForKey(&behalf_key).and_then(|o| number(&o)) == Some(front_pid) {
                    return true;
                }
                if let (Some(prefix), Some(path)) = (&bundle_prefix, pid_path(pid)) {
                    if path.starts_with(prefix.as_str()) {
                        return true;
                    }
                }
            }
        }
        false
    }

    /// Run a constant AppleScript with a hard deadline. Err holds osascript's error text
    /// ("timeout" if it ran too long), so a caller can tell "not authorized" (-1743) from
    /// other failures.
    fn osascript_result(script: &str) -> Result<String, String> {
        output_within(Command::new("/usr/bin/osascript").arg("-e").arg(script), OSASCRIPT_TIMEOUT)
    }

    /// Run a command with a hard deadline. Err holds its error text, or "timeout".
    fn output_within(command: &mut Command, limit: Duration) -> Result<String, String> {
        let mut child = command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let out = read_along(child.stdout.take());
        let err = read_along(child.stderr.take());
        let deadline = Instant::now() + limit;
        loop {
            match child.try_wait() {
                Ok(Some(status)) => {
                    // It has ended, so its output is complete or about to be.
                    let text = |from: mpsc::Receiver<String>| {
                        from.recv_timeout(Duration::from_secs(1)).map(|t| t.trim().to_string()).map_err(|_| "timeout".to_string())
                    };
                    return if status.success() { text(out) } else { Err(text(err)?) };
                }
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(50));
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("timeout".into());
                }
            }
        }
    }

    /// Read a pipe on a thread of its own. A pipe holds 64 KB, and a full one stops the command
    /// until someone reads, so reading only after the command has ended would wait for ever.
    /// Never joined: past the deadline the command is killed, and the thread ends with its pipe.
    fn read_along(pipe: Option<impl Read + Send + 'static>) -> mpsc::Receiver<String> {
        let (tx, rx) = mpsc::channel();
        if let Some(pipe) = pipe {
            std::thread::spawn(move || {
                let mut bytes = Vec::new();
                let _ = pipe.take(MAX_OUTPUT_BYTES).read_to_end(&mut bytes);
                let _ = tx.send(String::from_utf8_lossy(&bytes).into_owned());
            });
        }
        rx
    }

    /// Last call check and when it ran. Reading every tab of every browser is the costly
    /// part, so the answer is reused for `MEETING_RECHECK`.
    static MEETING: Mutex<Option<(Instant, bool)>> = Mutex::new(None);
    const MEETING_RECHECK: Duration = Duration::from_secs(10);

    #[repr(C)]
    struct AEDesc {
        descriptor_type: u32,
        data_handle: *mut std::ffi::c_void,
    }

    #[link(name = "CoreServices", kind = "framework")]
    extern "C" {
        fn AECreateDesc(type_code: u32, data_ptr: *const std::ffi::c_void, data_size: isize, result: *mut AEDesc) -> i16;
        fn AEDisposeDesc(desc: *mut AEDesc) -> i16;
        fn AEDeterminePermissionToAutomateTarget(
            target: *const AEDesc,
            event_class: u32,
            event_id: u32,
            ask_user_if_needed: u8,
        ) -> i32;
    }

    const TYPE_APPLICATION_BUNDLE_ID: u32 = u32::from_be_bytes(*b"bund");
    const TYPE_WILD_CARD: u32 = u32::from_be_bytes(*b"****");

    /// Ask macOS (not osascript) whether Focusbox may send Apple Events to an app. The
    /// answer is for Focusbox itself, which is also the responsible process for the
    /// osascript children that read tabs.
    pub fn automation_permission(bundle_id: &str, ask: bool) -> super::AutomationStatus {
        let bytes = bundle_id.as_bytes();
        let mut desc = AEDesc { descriptor_type: 0, data_handle: std::ptr::null_mut() };
        let err = unsafe { AECreateDesc(TYPE_APPLICATION_BUNDLE_ID, bytes.as_ptr().cast(), bytes.len() as isize, &mut desc) };
        if err != 0 {
            return super::AutomationStatus::Unknown;
        }
        let status = unsafe { AEDeterminePermissionToAutomateTarget(&desc, TYPE_WILD_CARD, TYPE_WILD_CARD, ask as u8) };
        unsafe { AEDisposeDesc(&mut desc) };
        super::AutomationStatus::from_os_status(status)
    }

    pub fn app_installed(bundle_id: &str) -> bool {
        objc2::rc::autoreleasepool(|_| {
            NSWorkspace::sharedWorkspace()
                .URLForApplicationWithBundleIdentifier(&NSString::from_str(bundle_id))
                .is_some()
        })
    }

    /// A constant URL; nothing from the webview reaches it. Not waited on: the command
    /// runs on the main thread and System Settings can take a while to launch.
    pub fn open_automation_settings() -> bool {
        Command::new("/usr/bin/open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Automation")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map(|mut child| {
                std::thread::spawn(move || {
                    let _ = child.wait();
                });
            })
            .is_ok()
    }

    /// Whether the user is in a Zoom meeting or has a Google Meet / Zoom web call open.
    pub fn in_meeting() -> bool {
        let last = MEETING.lock().ok().and_then(|c| *c);
        if let Some((at, v)) = last {
            if at.elapsed() < MEETING_RECHECK {
                return v;
            }
        }
        let v = process_running(ZOOM_MEETING_PROCESS)
            || super::call_open(objc2::rc::autoreleasepool(|_| meeting_tab_open(mic_users())), last.map(|(_, v)| v));
        if let Ok(mut c) = MEETING.lock() {
            *c = Some((Instant::now(), v));
        }
        v
    }

    #[repr(C)]
    struct AudioObjectPropertyAddress {
        selector: u32,
        scope: u32,
        element: u32,
    }
    #[link(name = "CoreAudio", kind = "framework")]
    extern "C" {
        fn AudioObjectGetPropertyDataSize(
            id: u32,
            addr: *const AudioObjectPropertyAddress,
            qualifier_size: u32,
            qualifier: *const std::ffi::c_void,
            out_size: *mut u32,
        ) -> i32;
        fn AudioObjectGetPropertyData(
            id: u32,
            addr: *const AudioObjectPropertyAddress,
            qualifier_size: u32,
            qualifier: *const std::ffi::c_void,
            io_size: *mut u32,
            out: *mut std::ffi::c_void,
        ) -> i32;
    }
    const AUDIO_SYSTEM_OBJECT: u32 = 1;
    const SCOPE_GLOBAL: u32 = u32::from_be_bytes(*b"glob");
    const PROCESS_OBJECT_LIST: u32 = u32::from_be_bytes(*b"prs#");
    const PROCESS_PID: u32 = u32::from_be_bytes(*b"ppid");
    const PROCESS_IS_RUNNING_INPUT: u32 = u32::from_be_bytes(*b"piri");

    fn audio_u32(id: u32, selector: u32) -> Option<u32> {
        let addr = AudioObjectPropertyAddress { selector, scope: SCOPE_GLOBAL, element: 0 };
        let mut v: u32 = 0;
        let mut size = std::mem::size_of::<u32>() as u32;
        let st = unsafe {
            AudioObjectGetPropertyData(id, &addr, 0, std::ptr::null(), &mut size, (&mut v as *mut u32).cast())
        };
        (st == 0).then_some(v)
    }

    /// Executable paths of the processes recording from an input device right now
    /// (CoreAudio's per-process objects, macOS 14.2+; no permission needed). None when
    /// CoreAudio can't say, so callers fall back to not requiring it.
    fn mic_users() -> Option<Vec<String>> {
        let addr = AudioObjectPropertyAddress { selector: PROCESS_OBJECT_LIST, scope: SCOPE_GLOBAL, element: 0 };
        let mut size: u32 = 0;
        let st = unsafe { AudioObjectGetPropertyDataSize(AUDIO_SYSTEM_OBJECT, &addr, 0, std::ptr::null(), &mut size) };
        if st != 0 {
            return None;
        }
        let mut ids = vec![0u32; size as usize / std::mem::size_of::<u32>()];
        let st = unsafe {
            AudioObjectGetPropertyData(AUDIO_SYSTEM_OBJECT, &addr, 0, std::ptr::null(), &mut size, ids.as_mut_ptr().cast())
        };
        if st != 0 {
            return None;
        }
        ids.truncate(size as usize / std::mem::size_of::<u32>());
        Some(
            ids.into_iter()
                .filter(|&id| audio_u32(id, PROCESS_IS_RUNNING_INPUT).is_some_and(|v| v != 0))
                .filter_map(|id| audio_u32(id, PROCESS_PID).and_then(|pid| pid_path(pid as i32)))
                .collect(),
        )
    }

    /// Any process with this exact short name (same user's processes; no permission).
    fn process_running(name: &str) -> bool {
        let n = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
        if n <= 0 {
            return false;
        }
        // Room for processes started between the two calls.
        let mut pids = vec![0i32; n as usize + 64];
        let bytes = (pids.len() * std::mem::size_of::<i32>()) as i32;
        let n = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), bytes) };
        if n <= 0 {
            return false;
        }
        pids.truncate((n as usize).min(pids.len()));
        let mut buf = [0u8; 256];
        pids.iter().any(|&pid| {
            let len = unsafe { libc::proc_name(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
            len > 0 && &buf[..len as usize] == name.as_bytes()
        })
    }

    /// A Meet room or Zoom web call open in any tab of a running supported browser, while
    /// that browser (or one of its helpers, which live inside its .app) uses the mic. The
    /// mic part stops a tab left open after the call from silencing the guard for the rest
    /// of the day; Meet keeps the mic open while muted, so a muted call still counts.
    /// None: a browser that uses the mic didn't answer in time, so nobody knows.
    fn meeting_tab_open(mic: Option<Vec<String>>) -> Option<bool> {
        let mut unknown = false;
        for (bundle, script) in ALL_TABS_SCRIPTS {
            let apps = NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(bundle));
            let Some(app) = apps.firstObject() else { continue };
            if let Some(users) = &mic {
                let Some(path) = app.bundleURL().and_then(|u| u.path()).map(|p| p.to_string()) else {
                    continue;
                };
                let prefix = format!("{}/", path.trim_end_matches('/'));
                if !users.iter().any(|u| u.starts_with(&prefix)) {
                    continue;
                }
            }
            match osascript_result(script) {
                Ok(tabs) if tabs.split(", ").any(is_meeting_url) => return Some(true),
                Ok(_) => {}
                Err(e) => unknown |= e == "timeout",
            }
        }
        (!unknown).then_some(false)
    }

    /// The frontmost app, plus the active tab's host for a supported browser.
    /// NSWorkspace needs no permission; the browser read needs Automation consent once.
    ///
    /// Runs inside its own autorelease pool: the watcher thread never exits, so anything
    /// AppKit autoreleases here would otherwise pile up for the life of the process.
    /// `idle_after_secs` is the user's idle threshold: past it, the browser isn't queried
    /// and the (IOKit) video check runs instead. Below it, the video check is skipped, which
    /// keeps the 2s loop cheap.
    pub fn sample(idle_after_secs: u64) -> Sample {
        objc2::rc::autoreleasepool(|_| sample_inner(idle_after_secs, true))
    }

    /// `sample` for the start nudge: idle time, lock state and the app in front, and nothing
    /// else. No browser tab is read (no `osascript`, so no Automation permission and no
    /// `LAST_HOST` bookkeeping): the domain is None and `tab_unreadable` false.
    pub fn sample_light(idle_after_secs: u64) -> Sample {
        objc2::rc::autoreleasepool(|_| sample_inner(idle_after_secs, false))
    }

    /// The local calendar moment (`libc::localtime_r`, so the system time zone). A failure
    /// gives `LocalNow::default()` (weekday 0), which the start rules read as "outside work
    /// hours": no nudge on a bad clock.
    pub fn local_now() -> super::LocalNow {
        let mut t: libc::time_t = 0;
        // SAFETY: `time` only writes through the pointer it is given.
        unsafe { libc::time(&mut t) };
        // SAFETY: an all-zero `tm` is a valid value; `localtime_r` fills it in.
        let mut tm: libc::tm = unsafe { std::mem::zeroed() };
        let ok = unsafe { !libc::localtime_r(&t, &mut tm).is_null() };
        if !ok {
            return super::LocalNow::default();
        }
        super::local_from_tm(1900 + tm.tm_year, tm.tm_mon, tm.tm_mday, tm.tm_wday, tm.tm_hour, tm.tm_min)
    }

    fn sample_inner(idle_after_secs: u64, read_tab: bool) -> Sample {
        let idle_secs = hid_idle_secs();
        let idle = idle_secs >= idle_after_secs.max(1);
        let ws = NSWorkspace::sharedWorkspace();
        let Some(app) = ws.frontmostApplication() else {
            return Sample::Away;
        };
        let bundle_id = app.bundleIdentifier().map(|s| s.to_string());
        if let Some(b) = &bundle_id {
            if AWAY_BUNDLES.contains(&b.as_str()) {
                return Sample::Away;
            }
        }
        let name = app
            .localizedName()
            .map(|s| s.to_string())
            .or_else(|| bundle_id.clone())
            .unwrap_or_else(|| "Unknown app".into());
        let pid = app.processIdentifier();
        let is_self = pid == std::process::id() as i32;
        let browser = match &bundle_id {
            Some(b) if !is_self && read_tab => BROWSERS.iter().find(|(id, _)| id == b),
            _ => None,
        };
        let mut tab_note: Option<String> = None;
        let (domain, tab_unreadable) = match browser {
            None => (None, false),
            Some(_) if idle => LAST_HOST
                .lock()
                .ok()
                .and_then(|c| c.as_ref().filter(|(p, _, _)| *p == pid).map(|(_, h, u)| (h.clone(), *u)))
                .unwrap_or((None, false)),
            Some((_, script)) => {
                let (host, unreadable) = match osascript_result(script) {
                    Ok(u) => {
                        let host = url_host(&u);
                        if host.is_none() {
                            tab_note = Some(match url::Url::parse(u.trim()) {
                                Ok(parsed) => format!("scheme {}", parsed.scheme()),
                                // Never the text itself: it could be a page title.
                                Err(_) => "unparsed".into(),
                            });
                        }
                        (host, false)
                    }
                    // Whatever the failure (refused, timed out, no window), the guard can't
                    // tell, and a false "you drifted" is worse than a missed one.
                    Err(e) => {
                        tab_note = Some(super::tab_error_note(&e));
                        if e.contains("-1743") {
                            if let Ok(mut d) = TAB_DENIED.lock() {
                                *d = Some(name.clone());
                            }
                        }
                        (None, true)
                    }
                };
                if let Ok(mut c) = LAST_HOST.lock() {
                    *c = Some((pid, host.clone(), unreadable));
                }
                (host, unreadable)
            }
        };
        let video = idle && !is_self && {
            let bundle_path = app.bundleURL().and_then(|u| u.path()).map(|p| p.to_string());
            video_in_front(pid, bundle_path.as_deref())
        };
        Sample::Front(FrontApp { bundle_id, name, domain, tab_unreadable, tab_note, is_self, idle_secs, video, pid })
    }

    /// Bring a running app forward. False if it isn't running.
    pub fn activate_bundle(bundle: &str) -> bool {
        objc2::rc::autoreleasepool(|_| {
            let apps = NSRunningApplication::runningApplicationsWithBundleIdentifier(
                &NSString::from_str(bundle),
            );
            match apps.firstObject() {
                Some(a) => a.activateWithOptions(NSApplicationActivationOptions::ActivateAllWindows),
                None => false,
            }
        })
    }

    /// Tag window-vibrancy 0.6 gives the NSVisualEffectView it adds under the window's
    /// content view (window-vibrancy src/macos/internal.rs NS_VIEW_TAG_BLUR_VIEW), which is
    /// how Tauri's `effects` applies FullScreenUI.
    const BLUR_VIEW_TAG: isize = 91376254;

    /// Show or hide the window's blur view without removing it. Main thread only.
    ///
    /// # Safety
    /// `ns_window` must be the live NSWindow pointer Tauri returned for this window.
    pub unsafe fn set_blur(ns_window: *mut std::ffi::c_void, on: bool) {
        if ns_window.is_null() {
            return;
        }
        let w: &NSWindow = &*(ns_window as *const NSWindow);
        if let Some(blur) = w.contentView().and_then(|v| v.viewWithTag(BLUR_VIEW_TAG)) {
            blur.setHidden(!on);
        }
    }

    /// Bring a window to the front without making it key or activating Focusbox (the
    /// toast). Tauri's `show()` is `makeKeyAndOrderFront:`, which would take keyboard
    /// focus from Focusbox's own main window. Main thread only.
    ///
    /// # Safety
    /// `ns_window` must be the live NSWindow pointer Tauri returned for this window.
    pub unsafe fn order_front_quietly(ns_window: *mut std::ffi::c_void) -> bool {
        if ns_window.is_null() {
            return false;
        }
        let w: &NSWindow = &*(ns_window as *const NSWindow);
        w.orderFrontRegardless();
        true
    }

    /// Make Focusbox the active app so the nudge is actually in front.
    #[allow(deprecated)]
    pub fn activate_self() {
        objc2::rc::autoreleasepool(|_| {
            let me = NSRunningApplication::currentApplication();
            me.activateWithOptions(
                NSApplicationActivationOptions::ActivateAllWindows
                    | NSApplicationActivationOptions::ActivateIgnoringOtherApps,
            );
        })
    }

    /// Raise the nudge above the menu bar and let it follow the user across Spaces,
    /// including over another app's full-screen Space. Must run on the main thread.
    ///
    /// # Safety
    /// `ns_window` must be the live NSWindow pointer Tauri returned for this window.
    pub unsafe fn raise_window(ns_window: *mut std::ffi::c_void) {
        if ns_window.is_null() {
            return;
        }
        let w: &NSWindow = &*(ns_window as *const NSWindow);
        w.setLevel(NSStatusWindowLevel);
        w.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
    }

    #[cfg(test)]
    mod output_tests {
        use super::*;

        fn sh(script: &str) -> Command {
            let mut c = Command::new("/bin/sh");
            c.arg("-c").arg(script);
            c
        }

        #[test]
        fn a_long_list_of_tabs_is_read_while_it_comes_in() {
            // A pipe holds 64 KB: more than that only arrives when someone reads along.
            let out = output_within(&mut sh("head -c 300000 /dev/zero | tr '\\0' a"), Duration::from_secs(5));
            assert_eq!(out.map(|o| o.len()), Ok(300_000));
        }

        #[test]
        fn errors_and_the_deadline_still_come_through() {
            let slow = Instant::now();
            assert_eq!(output_within(&mut sh("sleep 5"), Duration::from_millis(200)), Err("timeout".into()));
            assert!(slow.elapsed() < Duration::from_secs(2));
            assert_eq!(output_within(&mut sh("echo no >&2; exit 1"), Duration::from_secs(5)), Err("no".into()));
            assert_eq!(output_within(&mut sh("echo ' yes '"), Duration::from_secs(5)), Ok("yes".into()));
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::Sample;

    pub const SUPPORTED: bool = false;

    pub fn sample(_idle_after_secs: u64) -> Sample {
        Sample::Away
    }
    pub fn sample_light(_idle_after_secs: u64) -> Sample {
        Sample::Away
    }
    pub fn local_now() -> super::LocalNow {
        super::LocalNow::default()
    }
    pub fn take_tab_denied() -> Option<String> {
        None
    }

    pub fn automation_permission(_bundle_id: &str, _ask: bool) -> super::AutomationStatus {
        super::AutomationStatus::Unknown
    }

    pub fn app_installed(_bundle_id: &str) -> bool {
        false
    }

    pub fn open_automation_settings() -> bool {
        false
    }

    pub fn in_meeting() -> bool {
        false
    }
    pub fn activate_bundle(_bundle: &str) -> bool {
        false
    }
    pub fn activate_self() {}
    /// # Safety
    /// No-op off macOS.
    pub unsafe fn set_blur(_ns_window: *mut std::ffi::c_void, _on: bool) {}
    /// # Safety
    /// Off macOS there's no quiet show; the caller falls back to `show()`.
    pub unsafe fn order_front_quietly(_ns_window: *mut std::ffi::c_void) -> bool {
        false
    }
    pub fn front_window_rect(_pid: i32) -> Option<super::Rect> {
        None
    }
    pub fn running_apps() -> Vec<super::RunningApp> {
        Vec::new()
    }
    /// # Safety
    /// No-op off macOS.
    pub unsafe fn raise_window(_ns_window: *mut std::ffi::c_void) {}
}

// ---------------------------------------------------------------------------------------
// Shared state, watcher thread, nudge window
// ---------------------------------------------------------------------------------------

/// What the nudge window renders. Fetched by the nudge on mount (`get_nudge_state`) rather
/// than pushed by event, so a window that loads late can't miss it.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct NudgePayload {
    /// "drift" | "preview" | "start"
    pub kind: String,
    pub task: String,
    /// The off-task site if known, else the app name.
    pub label: Option<String>,
    pub app_name: Option<String>,
    pub domain: Option<String>,
    pub drift_count: u32,
    /// From the 2nd drift of a task session on, every answer (back, park, allow) needs a
    /// typed reason. Switching always does.
    pub reason_required: bool,
    pub min_reason_chars: usize,
    /// Start nudge only: "pick" (Today's three, to confirm) | "start" | "resume". None for
    /// a drift nudge and the preview.
    pub view: Option<String>,
    /// The pick view's three titles; empty in the other views.
    pub rows: Vec<String>,
    /// The first step of the task shown, when it has one.
    pub first_step: Option<String>,
    /// "Remind me in 10 minutes" needs a typed reason (the third in a row).
    pub snooze_reason_required: bool,
    /// Drift only, see [`saves_to`]: the question names the place.
    pub saves_to: String,
}

/// What an open wait on the main window is waiting for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WaitFor {
    /// Fresh Today data, before the nudge is shown.
    Fresh,
    /// "Looks right": the three confirmed.
    Confirm,
    /// "Start": the timer running.
    Start,
    /// "Resume": the timer running again.
    Resume,
}

#[derive(Debug)]
struct StartWait {
    id: u64,
    what: WaitFor,
}

/// A wait that ended, by the app's answer or by its timeout.
#[derive(Debug, PartialEq, Eq)]
pub struct Answered {
    pub what: WaitFor,
    /// The app to go back to (Start and Resume).
    pub back_bundle: Option<String>,
    /// The task for the log: the current title or Focus line, "" for the pick view.
    pub task: String,
}

/// What `answer_start` decided; the caller does the side effects.
#[derive(Debug, PartialEq, Eq)]
pub enum StartAnswer {
    /// The app was asked to act; the nudge stays up until its answer or the timeout.
    Wait { id: u64, what: WaitFor },
    /// Answered here: close the nudge, then go back to `back_bundle` or, with `to_main`, to Focusbox.
    Done { log: &'static str, memory: Option<StartMemory>, back_bundle: Option<String>, to_main: bool },
}

/// A start nudge that was just put up, for the log.
struct StartShown {
    view: &'static str,
    task: String,
    /// Seconds since the Today data was loaded, when known.
    age_secs: Option<u64>,
}

/// How a wait thread's clock stands against its deadline (see `answer_timeout`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum AnswerTimeout {
    Waiting,
    Expired,
    /// Woke far past the deadline: the Mac slept.
    Slept,
}

/// Wall-clock verdict for a wait started at `started` (epoch ms). Not the monotonic clock:
/// that stops while the Mac sleeps, so a 5 s timer would run on after wake-up.
fn answer_timeout(started: u64, now: u64) -> AnswerTimeout {
    let waited = now.saturating_sub(started);
    let limit = ANSWER_TIMEOUT.as_millis() as u64;
    if waited < limit {
        AnswerTimeout::Waiting
    } else if waited < limit + SLEPT_AFTER_MS {
        AnswerTimeout::Expired
    } else {
        AnswerTimeout::Slept
    }
}

#[derive(Default)]
struct Inner {
    cfg: GuardConfig,
    machine: Machine,
    /// Allowances added from the nudge this run, per task key. Merged into whatever the
    /// frontend pushes, so an "Allow" can't be undone by a config push racing the event
    /// that persists it.
    session_allow: std::collections::HashMap<String, (HashSet<String>, HashSet<String>)>,
    /// A Settings "Preview nudge" on screen. Entirely separate from `machine`: it never
    /// counts as a drift, never touches escalation and never reaches the log. A real
    /// nudge always wins over it.
    preview: Option<Preview>,
    /// The app the user was in when the current nudge (or preview) was raised; the nudge
    /// goes on the monitor holding that app's front window.
    target_pid: Option<i32>,
    /// Whether the main window has pushed a config yet this run. The first push restores
    /// state (e.g. a pause that was already running before a restart), so it doesn't log.
    config_seen: bool,
    /// The start nudge's memory as Rust knows it. It follows the pushes, except while an
    /// answer (snooze, stop, a timer starting) waits to be handed to the app and echoed back
    /// in a push: then Rust's own value stands, as `session_allow` does for an "Allow".
    memory: StartMemory,
    memory_pending: bool,
    /// The one wait on the main window that is open (a freshness request, or an answer).
    start_wait: Option<StartWait>,
    wait_seq: u64,
    /// Epoch ms of the last `guard://start-day` poke.
    last_day_poke: u64,
    /// Epoch ms (wall clock) the freshness request went out; a reply that comes a sleep later
    /// is stale (see `open_after_fresh`).
    fresh_asked_at: u64,
    /// While a wait is open the Today facts of the last push that did not answer it are kept
    /// here and `cfg.start.today` keeps its old value: a reload that blinks through "empty"
    /// must not close the nudge or drop the ask. Adopted when the wait ends.
    held_today: Option<TodayFacts>,
}

/// What a config push changed, for the caller to act on outside the lock.
#[derive(Debug, PartialEq, Eq)]
struct Applied {
    /// A pause started (or was extended) with this push: its length in seconds.
    pause_started: Option<u64>,
    /// Pausing closed an open nudge.
    closed_nudge: bool,
    /// An open wait on the main window was answered by this push.
    answered: Option<Answered>,
    /// The start memory changed here (a timer started): tell the app.
    memory_changed: Option<StartMemory>,
    /// The pause rule closed a start nudge.
    closed_start: bool,
    /// An open start nudge's payload changed: the window must re-read it.
    refresh_start: bool,
}

#[derive(Clone, Debug)]
struct Preview {
    payload: NudgePayload,
    blur: bool,
}

impl Inner {
    /// "Allow" from the nudge: on task for this task from now on, even before the main
    /// window's config push (which persists it) arrives.
    fn allow_for_task(&mut self, task_key: &str, app: Option<&str>, domain: Option<&str>) {
        let entry = self.session_allow.entry(task_key.to_string()).or_default();
        if let Some(a) = app {
            entry.0.insert(a.to_string());
        }
        if let Some(d) = domain {
            entry.1.insert(d.to_string());
        }
    }

    /// Take a config push from the main window.
    ///
    /// Session allowances the push already carries are dropped here: from then on the
    /// main window's list is the truth, so removing one in Settings really removes it.
    /// Until the push arrives they still bridge the gap (an "Allow" can't be lost to a
    /// push that raced the event persisting it).
    fn apply_config(&mut self, config: GuardConfig, now: u64) -> Applied {
        // A pause is capped at a day: a bad clock or a crafted value can't switch it off
        // for good.
        let paused_until = config.paused_until.min(now + 24 * 60 * 60 * 1000);
        let first = !self.config_seen;
        self.config_seen = true;
        let pause_started = if first {
            None
        } else {
            pause_started(self.cfg.paused_until, paused_until, now)
        };
        // An open start nudge with no wait open: did this push change what it shows?
        let before = self.open_start_payload();
        // Pausing answers an open nudge (no reason needed). Pausing is only offered in
        // Settings and the tray, never on the nudge itself.
        let closed_nudge = pause_started.is_some() && self.machine.nudge().is_some();
        let mut closed_start = false;
        if closed_nudge {
            closed_start = matches!(self.machine.nudge(), Some(NudgeKind::Start { .. }));
            self.machine.resolve();
            // The wait belonged to that nudge; the push below is taken whole.
            self.start_wait = None;
            self.held_today = None;
        }
        let mut start = config.start;
        for t in start.today.rows.iter_mut() {
            *t = clip(t);
        }
        start.today.current_id = clip(&start.today.current_id);
        start.today.current_title = clip(&start.today.current_title);
        start.today.first_step = clip(&start.today.first_step);
        start.focus_line = clip(&start.focus_line);
        // A snooze is at most ten minutes: a bad value can't silence the nudge for good.
        start.memory.snoozed_until = start.memory.snoozed_until.min(now.saturating_add(START_SNOOZE_MS));
        let mut cfg = GuardConfig {
            task_text: clip(&config.task_text),
            task_key: clip(&config.task_key),
            grace_secs: config.grace_secs.clamp(5, 3600),
            idle_after_secs: config.idle_after_secs.clamp(60, 3600),
            paused_until,
            start,
            ..config
        };
        // Memory handover, mirroring `session_allow`: an answer given here stands until the
        // app's push carries it back; after that the app's value is the truth again.
        if self.memory_pending {
            if cfg.start.memory == self.memory {
                self.memory_pending = false;
            }
        } else {
            self.memory = cfg.start.memory.clone();
        }
        // The count of snoozes in a row goes back to zero when a timer starts.
        let mut memory_changed = None;
        if cfg.timer == TimerState::Running && self.memory.snoozes_in_row > 0 {
            self.memory.snoozes_in_row = 0;
            self.memory_pending = true;
            memory_changed = Some(self.memory.clone());
        }
        cfg.start.memory = self.memory.clone();
        // An open wait: this push either answers it or is held back (see `held_today`).
        let answered_what = self.start_wait.as_ref().filter(|w| wait_answered(w, &cfg)).map(|w| w.what);
        if answered_what.is_some() {
            self.start_wait = None;
            self.held_today = None;
        } else if self.start_wait.is_some() {
            self.held_today = Some(cfg.start.today.clone());
            cfg.start.today = self.cfg.start.today.clone();
        } else {
            self.held_today = None;
        }
        if let Some((apps, domains)) = self.session_allow.get_mut(&cfg.task_key) {
            apps.retain(|a| !cfg.allow_apps.iter().any(|x| x.trim().eq_ignore_ascii_case(a)));
            domains.retain(|d| !cfg.allow_domains.iter().any(|x| x.trim().eq_ignore_ascii_case(d)));
            if apps.is_empty() && domains.is_empty() {
                self.session_allow.remove(&cfg.task_key);
            }
        }
        self.cfg = cfg;
        // "Start" and "Resume" are answered: that nudge is done, and which app to go back to
        // is read off it before it goes.
        let answered = answered_what.map(|what| match what {
            WaitFor::Fresh => Answered { what, back_bundle: None, task: String::new() },
            WaitFor::Confirm => Answered { what, back_bundle: None, task: String::new() },
            WaitFor::Start | WaitFor::Resume => {
                let back_bundle = match self.machine.nudge() {
                    Some(NudgeKind::Start { back_bundle, .. }) => back_bundle.clone(),
                    _ => None,
                };
                let task = self.start_task();
                self.machine.resolve();
                Answered { what, back_bundle, task }
            }
        });
        // Only a nudge that is still up can re-read (a pause closed it, an answer ended it).
        let after = self.open_start_payload();
        let refresh_start = before.is_some() && after.is_some() && after != before;
        Applied { pause_started, closed_nudge, answered, memory_changed, closed_start, refresh_start }
    }

    fn effective_cfg(&self) -> GuardConfig {
        let mut cfg = self.cfg.clone();
        if let Some((apps, domains)) = self.session_allow.get(&cfg.task_key) {
            cfg.allow_apps.extend(apps.iter().cloned());
            cfg.allow_domains.extend(domains.iter().cloned());
        }
        // Not only while pending: otherwise equal to what the app pushed.
        cfg.start.memory = self.memory.clone();
        cfg
    }

    /// One watcher tick's view of the config: the config itself, the mode and the reason the
    /// start nudge is quiet. All three come from one config and one clock reading, as the
    /// machine's snooze rule needs.
    fn tick_mode(&self, wall: u64, local: &LocalNow) -> (GuardConfig, Mode, Option<&'static str>) {
        let cfg = self.effective_cfg();
        let quiet = start_quiet_reason(&cfg, wall, local);
        let mode = watch_mode(&cfg, wall, local);
        (cfg, mode, quiet)
    }

    /// Some(blur) when a nudge (real, else preview) should be on screen.
    fn wanted(&self) -> Option<bool> {
        if self.machine.nudge().is_some() {
            Some(self.cfg.blur)
        } else {
            self.preview.as_ref().map(|p| p.blur)
        }
    }

    /// Which view a start nudge shows. The Focus line wins over Today (as for the guard); a
    /// `has_task` that is only a paused Today task must not count, so it is not read here.
    fn start_view(&self) -> &'static str {
        let st = &self.cfg.start;
        if !st.focus_line.is_empty() {
            if self.cfg.timer == TimerState::Paused {
                "resume"
            } else {
                "start"
            }
        } else if st.today.state == "proposal" {
            "pick"
        } else if self.cfg.timer == TimerState::Paused && st.today.current_on_timer {
            "resume"
        } else {
            "start"
        }
    }

    /// The task a start nudge is about, for its payload and the log: the Focus line, else
    /// the current Today title; "" for the pick view.
    fn start_task(&self) -> String {
        let st = &self.cfg.start;
        if !st.focus_line.is_empty() {
            st.focus_line.clone()
        } else if self.start_view() == "pick" {
            String::new()
        } else {
            st.today.current_title.clone()
        }
    }

    /// The payload of an open start nudge that no wait is open on (None otherwise): what a
    /// push is compared on, to tell the window to re-read.
    fn open_start_payload(&self) -> Option<NudgePayload> {
        if self.start_wait.is_none() && matches!(self.machine.nudge(), Some(NudgeKind::Start { .. })) {
            self.payload()
        } else {
            None
        }
    }

    fn payload(&self) -> Option<NudgePayload> {
        if self.machine.nudge().is_none() {
            return self.preview.as_ref().map(|p| p.payload.clone());
        }
        match self.machine.nudge()? {
            NudgeKind::Start { snoozes_in_row, .. } => {
                let st = &self.cfg.start;
                let view = self.start_view();
                let first_step = &st.today.first_step;
                Some(NudgePayload {
                    kind: "start".into(),
                    task: self.start_task(),
                    min_reason_chars: MIN_REASON_CHARS,
                    view: Some(view.into()),
                    rows: if view == "pick" { st.today.rows.clone() } else { Vec::new() },
                    first_step: (st.focus_line.is_empty() && view != "pick" && !first_step.is_empty())
                        .then(|| first_step.clone()),
                    // The number `reason_needed` reads, so the button and the check agree.
                    snooze_reason_required: *snoozes_in_row >= FREE_SNOOZES,
                    ..Default::default()
                })
            }
            NudgeKind::Drift { app, count } => Some(NudgePayload {
                kind: "drift".into(),
                task: self.cfg.task_text.clone(),
                label: Some(app.label()),
                app_name: Some(app.name.clone()),
                domain: app.domain.clone(),
                drift_count: *count,
                reason_required: *count >= 2 && !self.cfg.no_reason,
                min_reason_chars: MIN_REASON_CHARS,
                ..Default::default()
            }),
        }
    }

    // --- start nudge: waits on the main window ---

    /// At most once per `START_AFTER_MS`: whether to poke the app about facts from another
    /// day. Records the poke.
    fn take_day_poke(&mut self, now: u64) -> bool {
        if now.saturating_sub(self.last_day_poke) >= START_AFTER_MS {
            self.last_day_poke = now;
            true
        } else {
            false
        }
    }

    /// Open a wait (replacing any other) and return its id.
    fn begin_wait(&mut self, what: WaitFor) -> u64 {
        self.wait_seq += 1;
        let id = self.wait_seq;
        self.start_wait = Some(StartWait { id, what });
        if what == WaitFor::Fresh {
            self.fresh_asked_at = now_epoch_ms();
        }
        id
    }

    /// End the open wait without answering it; the Today facts held back meanwhile are adopted.
    fn drop_wait(&mut self) {
        self.start_wait = None;
        if let Some(t) = self.held_today.take() {
            self.cfg.start.today = t;
        }
    }

    /// A wait whose subject is gone goes too: a Fresh wait once the ask is gone, an answer
    /// wait once its nudge is. Otherwise its timeout would bring Focusbox forward over a nudge
    /// that closed by itself (a lock, a call, the end of work hours).
    fn reap_wait(&mut self) {
        let live = match &self.start_wait {
            None => return,
            Some(w) if w.what == WaitFor::Fresh => self.machine.asking(),
            Some(_) => matches!(self.machine.nudge(), Some(NudgeKind::Start { .. })),
        };
        if !live {
            self.drop_wait();
        }
    }

    /// The wait `id` ran out of time. Only the wait that is open counts: a timeout for a wait
    /// that was answered or replaced does nothing. An answer wait also ends its nudge here.
    fn expire_wait(&mut self, id: u64) -> Option<Answered> {
        let what = self.start_wait.as_ref().filter(|w| w.id == id)?.what;
        self.drop_wait();
        if what == WaitFor::Fresh {
            return Some(Answered { what, back_bundle: None, task: String::new() });
        }
        let Some(NudgeKind::Start { back_bundle, .. }) = self.machine.nudge().cloned() else { return None };
        let task = self.start_task();
        self.machine.resolve();
        Some(Answered { what, back_bundle, task })
    }

    /// The wait `id` woke up a sleep late: nothing it was for is still true. End it and, for
    /// a freshness request, drop the ask (the machine restarts the ten minutes by itself on
    /// its next tick, but this can run first).
    fn cancel_wait_slept(&mut self, id: u64) -> Option<WaitFor> {
        let what = self.start_wait.as_ref().filter(|w| w.id == id)?.what;
        self.drop_wait();
        if what == WaitFor::Fresh {
            self.machine.drop_ask();
        }
        Some(what)
    }

    /// Fresh data arrived, or its wait ran out: show the nudge when something is due. Only
    /// for a pending ask; a stale request (the ask went away, the Mac slept since) never opens one.
    fn open_after_fresh(&mut self, now: u64, local: &LocalNow) -> Option<NudgeKind> {
        if !self.machine.asking() {
            return None;
        }
        let cfg = self.effective_cfg();
        // The machine drops the ask itself when it sees the wall clock jump by "Idle after",
        // but a reply or a timeout can get here before its next tick.
        let slept = now.saturating_sub(self.fresh_asked_at) >= cfg.idle_after_secs.saturating_mul(1000);
        if slept || start_quiet_reason(&cfg, now, local).is_some() {
            self.machine.drop_ask();
            return None;
        }
        self.machine.open_start(effective_snoozes(&cfg.start.memory, &local.day))
    }

    /// `open_after_fresh`, plus the window bookkeeping that must happen under the same lock
    /// (a preview gives way, the nudge goes on the monitor of the app that was in front).
    fn show_start(&mut self, now: u64, local: &LocalNow) -> Option<StartShown> {
        let NudgeKind::Start { pid, .. } = self.open_after_fresh(now, local)? else { return None };
        self.preview = None;
        self.target_pid = Some(if pid > 0 { pid } else { std::process::id() as i32 });
        let loaded = self.cfg.start.today.loaded_at;
        Some(StartShown {
            view: self.start_view(),
            task: self.start_task(),
            age_secs: (loaded > 0).then(|| now.saturating_sub(loaded) / 1000),
        })
    }

    /// The app is to start the timer; `None` there means a plain timer (a Focus line is the task).
    fn start_timer_task(&self) -> Option<String> {
        let st = &self.cfg.start;
        st.focus_line.is_empty().then(|| st.today.current_id.clone())
    }

    /// The user answered the start nudge.
    fn answer_start(
        &mut self,
        action: &str,
        reason: Option<&str>,
        now: u64,
        local: &LocalNow,
    ) -> Result<StartAnswer, String> {
        let Some(kind @ NudgeKind::Start { .. }) = self.machine.nudge().cloned() else {
            return Err("no nudge is open".into());
        };
        if self.start_wait.is_some() {
            return Err("still waiting for the app, try again in a moment".into());
        }
        let view = self.start_view();
        let wait = match (action, view) {
            ("confirm", "pick") => Some(WaitFor::Confirm),
            ("start", "start") => Some(WaitFor::Start),
            ("resume", "resume") => Some(WaitFor::Resume),
            ("confirm" | "start" | "resume", _) => return Err(format!("{action} is not available in this view")),
            ("snooze" | "stop" | "open", _) => None,
            _ => return Err(format!("unknown action: {action}")),
        };
        if let Some(what) = wait {
            return Ok(StartAnswer::Wait { id: self.begin_wait(what), what });
        }
        if reason_needed(&kind, action) && !valid_reason(reason) {
            return Err(format!("a reason of at least {MIN_REASON_CHARS} characters is required"));
        }
        let NudgeKind::Start { back_bundle, .. } = kind else { unreachable!() };
        let (log, memory, back_bundle, to_main) = match action {
            "snooze" => ("start_snooze", Some(snoozed(&self.memory, now, &local.day)), back_bundle, false),
            "stop" => ("start_stop", Some(stopped(&self.memory, &local.day)), back_bundle, false),
            _ => ("start_open", None, None, true),
        };
        if let Some(m) = &memory {
            self.memory = m.clone();
            self.memory_pending = true;
        }
        self.machine.resolve();
        Ok(StartAnswer::Done { log, memory, back_bundle, to_main })
    }
}

/// Whether this push answers the wait.
fn wait_answered(w: &StartWait, cfg: &GuardConfig) -> bool {
    match w.what {
        // `>=`, never `==`: the app answers with the last id it saw.
        WaitFor::Fresh => cfg.start.fresh_id >= w.id,
        WaitFor::Confirm => cfg.start.today.state == "active",
        WaitFor::Start | WaitFor::Resume => cfg.timer == TimerState::Running,
    }
}

pub struct GuardState {
    inner: Mutex<Inner>,
    log_path: Mutex<Option<PathBuf>>,
    log_lock: Mutex<()>,
    /// Saved for later, until the main window has it in Focusbox's own task list.
    parked: Mutex<Vec<QueueItem>>,
}

impl Default for GuardState {
    fn default() -> Self {
        GuardState {
            inner: Mutex::new(Inner::default()),
            log_path: Mutex::new(None),
            log_lock: Mutex::new(()),
            parked: Mutex::new(Vec::new()),
        }
    }
}

impl GuardState {
    fn log(&self, entry: LogEntry) {
        let path = self.log_path.lock().ok().and_then(|p| p.clone());
        if let (Some(path), Ok(_g)) = (path, self.log_lock.lock()) {
            append_log(&path, &entry);
        }
    }

    /// Erase the activity file, and any copy an interrupted clean-up left beside it. Time that
    /// was counted but not written yet goes too, or it would be logged with its task title.
    pub(crate) fn erase_log(&self) -> Result<(), String> {
        if let Ok(mut inner) = self.inner.lock() {
            inner.machine.forget_pending();
        }
        let Some(path) = self.log_path.lock().ok().and_then(|p| p.clone()) else { return Ok(()) };
        let _g = self.log_lock.lock();
        let Some(files) = path.parent().and_then(|dir| fs::read_dir(dir).ok()) else { return Ok(()) };
        let mut result = Ok(());
        for file in files.flatten().filter(|f| f.file_name().to_string_lossy().starts_with(LOG_FILE)) {
            if let Err(e) = fs::remove_file(file.path()) {
                result = Err(e.to_string());
            }
        }
        result
    }

    /// Beside the log, in the app data dir.
    fn parked_path(&self) -> Option<PathBuf> {
        self.log_path.lock().ok()?.as_ref().map(|p| p.with_file_name(PARKED_FILE))
    }

    fn load_parked(&self) {
        if let (Some(path), Ok(mut items)) = (self.parked_path(), self.parked.lock()) {
            *items = todoist::load_queue(&path);
        }
    }

    fn store_parked(&self, items: &[QueueItem]) -> Result<(), String> {
        let Some(path) = self.parked_path() else { return Ok(()) };
        if !items.is_empty() {
            return todoist::save_queue(&path, items);
        }
        match fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    }

    /// Change what waits, here and in the file. When the file can't be written it still waits here.
    fn change_parked<T>(&self, change: impl FnOnce(&mut Vec<QueueItem>) -> T) -> T {
        let mut items = self.parked.lock().unwrap_or_else(|e| e.into_inner());
        let before = items.len();
        let result = change(&mut items);
        if items.len() != before {
            if let Err(e) = self.store_parked(&items) {
                eprintln!("Focusbox: what was saved for later is only in memory: {e}");
            }
        }
        result
    }

    /// Saved for later in Focusbox's own task list.
    pub(crate) fn keep_parked(&self, text: &str) -> QueueItem {
        let item = QueueItem { id: uuid::Uuid::new_v4().to_string(), text: clip(text), created_at: now_epoch_ms() };
        self.change_parked(|items| items.push(item.clone()));
        item
    }

    /// The main window has these in its list and on disk. Returns what still waits.
    fn parked_left(&self, saved: &[String]) -> Vec<QueueItem> {
        self.change_parked(|items| {
            items.retain(|i| !saved.contains(&i.id));
            items.clone()
        })
    }

    pub(crate) fn erase_parked(&self) -> Result<(), String> {
        let mut items = self.parked.lock().map_err(|_| "lock poisoned".to_string())?;
        items.clear();
        self.store_parked(&items)
    }

    /// Keep it, then tell the main window, which answers through `guard_parked`.
    fn keep_and_tell<R: Runtime>(&self, app: &AppHandle<R>, text: &str) -> QueueItem {
        let item = self.keep_parked(text);
        let _ = app.emit_to("main", "guard://park", &item);
        item
    }

    /// What the nudge window shows. `has_key`: see [`Todoist::has_key`].
    fn nudge_payload(&self, has_key: Option<bool>) -> Option<NudgePayload> {
        let inner = self.inner.lock().ok()?;
        let mut payload = inner.payload()?;
        if payload.kind == "drift" {
            payload.saves_to = saves_to(inner.cfg.park_local, has_key).into();
        }
        Some(payload)
    }

    /// Put a preview up. False (and nothing changes) while a real nudge is open.
    pub fn begin_preview(&self, task: &str, blur: bool) -> bool {
        let Ok(mut inner) = self.inner.lock() else { return false };
        if inner.machine.nudge().is_some() {
            return false;
        }
        let task = clip(task);
        // From Settings: Focusbox's own window is the one in front.
        inner.target_pid = Some(std::process::id() as i32);
        inner.preview = Some(Preview {
            payload: NudgePayload {
                kind: "preview".into(),
                task: if task.is_empty() { "Your task".into() } else { task },
                label: Some("Example site".into()),
                app_name: Some("Example site".into()),
                domain: None,
                drift_count: 0,
                reason_required: false,
                min_reason_chars: MIN_REASON_CHARS,
                ..Default::default()
            },
            blur,
        });
        true
    }

    /// Drop the preview. True if one was up.
    pub fn end_preview(&self) -> bool {
        self.inner.lock().map(|mut i| i.preview.take().is_some()).unwrap_or(false)
    }

    /// A start-nudge entry: `text` is the view or the reason it closed, `secs` the data age
    /// or the snooze length.
    fn log_start(&self, kind: &str, task: &str, text: Option<&str>, reason: Option<&str>, secs: Option<u64>) {
        self.log(LogEntry {
            ts: now_epoch_ms(),
            kind: kind.into(),
            task: clip(task),
            app: None,
            domain: None,
            reason: reason.map(clip),
            text: text.map(str::to_string),
            secs,
            tab: None,
        });
    }

    fn log_kind(&self, kind: &str, task: &str, app: Option<&FrontApp>, reason: Option<&str>) {
        self.log(LogEntry {
            ts: now_epoch_ms(),
            kind: kind.into(),
            task: clip(task),
            app: app.map(|a| a.name.clone()),
            domain: app.and_then(|a| a.domain.clone()),
            reason: reason.map(clip),
            text: None,
            secs: None,
            tab: app.and_then(|a| a.tab_note.clone()),
        });
    }
}

#[cfg(test)]
impl GuardState {
    /// A guard with one log entry in `dir` and some time counted for the same task.
    pub(crate) fn with_test_log(dir: &Path) -> Self {
        let state = GuardState { log_path: Mutex::new(Some(dir.join(LOG_FILE))), ..GuardState::default() };
        state.log_kind("drift", "Write the quote", None, None);
        let mut inner = state.inner.lock().unwrap();
        inner.machine.task_text = "Write the quote".into();
        inner.machine.focused_ms = 30_000;
        inner.machine.away_ms = 30_000;
        drop(inner);
        state
    }

    pub(crate) fn pending_time_is_gone(&self) -> bool {
        let mut out = Vec::new();
        let mut inner = self.inner.lock().unwrap();
        inner.machine.flush_focused(&mut out);
        inner.machine.flush_away(&mut out);
        out.is_empty()
    }
}

/// Called once from `setup`: resolve the log path, prune old entries and (macOS only)
/// start the watcher thread.
pub fn init<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<Arc<GuardState>>().inner().clone();
    if let Ok(dir) = app.path().app_data_dir() {
        let path = dir.join(LOG_FILE);
        prune_log_file(&path);
        if let Ok(mut p) = state.log_path.lock() {
            *p = Some(path);
        }
        state.load_parked();
    }
    if platform::SUPPORTED {
        let app = app.clone();
        let spawned = std::thread::Builder::new()
            .name("focus-guard".into())
            .spawn(move || watch(app, state));
        if let Err(e) = spawned {
            eprintln!("Focusbox: could not start the focus guard: {e}");
        }
    }
}

fn watch<R: Runtime>(app: AppHandle<R>, state: Arc<GuardState>) {
    let epoch = Instant::now();
    // Browsers already warned about this run, so a lost Automation grant toasts once.
    let mut warned_tabs: std::collections::HashSet<String> = std::collections::HashSet::new();
    loop {
        std::thread::sleep(TICK);
        // The wall clock is read once per tick and used for the mode, the quiet reason and
        // `step_at` alike: a browser read (up to 1.5 s) between them must not move a snooze's
        // end onto another step than the mode saw.
        let local = platform::local_now();
        let wall = now_epoch_ms();
        let (cfg, mode, quiet, nudge_up) = {
            let Ok(inner) = state.inner.lock() else { return };
            let (cfg, mode, quiet) = inner.tick_mode(wall, &local);
            (cfg, mode, quiet, inner.machine.nudge().is_some())
        };
        // A nudge is only answered through its buttons. If its window went off screen some
        // other way (Cmd+W is turned into a hide, see lib.rs), put it back rather than
        // staying frozen. A hidden window with no nudge up is just parked for reuse.
        if nudge_up && !nudge_visible(&app) {
            open_nudge_window(&app);
        }
        // Sample outside the lock: the browser read can take up to 1.5s. The call check runs
        // even with a nudge up, so joining a call clears it. A start nudge is sampled (light,
        // no browser) even while it is up, so a locked screen closes it.
        let sample = if mode == Mode::Idle {
            None
        } else if platform::in_meeting() {
            Some(Sample::Meeting)
        } else if mode == Mode::Start {
            Some(platform::sample_light(cfg.idle_after_secs))
        } else if nudge_up {
            None
        } else {
            Some(platform::sample(cfg.idle_after_secs))
        };
        if let Some(browser) = platform::take_tab_denied() {
            if warned_tabs.insert(browser) {
                crate::toast::show_toast(&app, "no_tab_access", "Allow in Privacy & Security → Automation", "main");
            }
        }
        let now_ms = epoch.elapsed().as_millis() as u64;
        let actions = {
            let Ok(mut inner) = state.inner.lock() else { return };
            let actions = inner.machine.step_at(&cfg, mode, sample.as_ref(), now_ms, wall);
            // A wait whose ask or nudge this step ended must not fire its timeout later.
            inner.reap_wait();
            actions
        };
        for action in actions {
            match action {
                Action::OpenNudge(kind) => {
                    // A real nudge replaces any preview on screen (same window, refreshed).
                    state.end_preview();
                    match &kind {
                        // The app in front when it fired (the drifted-to app), never
                        // Focusbox's guess; else whatever the sample saw in front.
                        NudgeKind::Drift { app: off, .. } => {
                            let pid = match &sample {
                                _ if off.pid > 0 => Some(off.pid),
                                Some(Sample::Front(a)) if a.pid > 0 => Some(a.pid),
                                _ => None,
                            };
                            if let Ok(mut i) = state.inner.lock() {
                                i.target_pid = pid;
                            }
                            state.log_kind("drift", &cfg.task_text, Some(off), None);
                            open_nudge_window(&app);
                        }
                        // The start nudge is opened by `AskFresh` and its answer, never here.
                        NudgeKind::Start { .. } => {}
                    }
                }
                Action::CloseNudge => close_nudge_window(&app),
                // Ten minutes at the Mac: ask the app for fresh data. Its answer (or the
                // timeout) opens the nudge.
                Action::AskFresh => {
                    let id = state.inner.lock().map(|mut i| i.begin_wait(WaitFor::Fresh));
                    if let Ok(id) = id {
                        let _ = app.emit_to("main", "guard://start-fresh", serde_json::json!({ "id": id }));
                        spawn_answer_timeout(&app, &state, id);
                    }
                }
                Action::StartClosed(why) => {
                    let why = if why == "mode" { quiet.unwrap_or("timer") } else { why };
                    let task = state.inner.lock().map(|i| i.start_task()).unwrap_or_default();
                    state.log_start("start_closed", &task, Some(why), None, None);
                }
                Action::Away { task, secs } => state.log(LogEntry {
                    ts: now_epoch_ms(),
                    kind: "away_secs".into(),
                    task: clip(&task),
                    app: None,
                    domain: None,
                    reason: None,
                    text: None,
                    secs: Some(secs),
                    tab: None,
                }),
                Action::Focused { task, secs } => state.log(LogEntry {
                    ts: now_epoch_ms(),
                    kind: "focused_secs".into(),
                    task: clip(&task),
                    app: None,
                    domain: None,
                    reason: None,
                    text: None,
                    secs: Some(secs),
                    tab: None,
                }),
            }
        }
        // Yesterday's facts, and nothing else keeping the nudge quiet: ask the app to reload
        // (it may be hidden and not know the day changed). At most once per ten minutes.
        if quiet == Some("stale") && state.inner.lock().map(|mut i| i.take_day_poke(wall)).unwrap_or(false) {
            let _ = app.emit_to("main", "guard://start-day", ());
        }
    }
}

/// What a wait thread does once its deadline has passed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TimeoutAction {
    /// Not yet.
    Keep,
    /// The ordinary timeout: an answer wait closes its nudge and brings Focusbox forward
    /// (it also applies when the Mac slept: the app's queued event may still arrive and start
    /// the timer, so a nudge left up would be answered twice); a Fresh wait opens with the last data.
    Expire,
    /// A Fresh wait that woke a sleep late: nothing it asked for is true any more.
    CancelFresh,
}

fn timeout_action(what: WaitFor, outcome: AnswerTimeout) -> TimeoutAction {
    match (what, outcome) {
        (_, AnswerTimeout::Waiting) => TimeoutAction::Keep,
        (WaitFor::Fresh, AnswerTimeout::Slept) => TimeoutAction::CancelFresh,
        _ => TimeoutAction::Expire,
    }
}

/// How many polls a wait thread may make before it treats the wait as expired whatever the
/// wall clock says: the longest a wait can last on the wall clock (`ANSWER_TIMEOUT` plus
/// `SLEPT_AFTER_MS`) in poll intervals. Without it a clock set backwards keeps the wait
/// `Waiting` for as long as the clock stays behind, and every click answers "still waiting".
const MAX_ANSWER_POLLS: u64 = (ANSWER_TIMEOUT.as_millis() as u64 + SLEPT_AFTER_MS) / ANSWER_POLL.as_millis() as u64;

/// Verdict from the poll count alone: `Waiting` below `MAX_ANSWER_POLLS`, `Expired` from there.
fn poll_cap_verdict(polls: u64) -> AnswerTimeout {
    if polls < MAX_ANSWER_POLLS {
        AnswerTimeout::Waiting
    } else {
        AnswerTimeout::Expired
    }
}

/// A thread that ends wait `id` when the main window has not answered in `ANSWER_TIMEOUT`.
/// It holds no lock while it sleeps, ends early once the wait is answered or replaced, and
/// measures the time on the wall clock in short naps: `thread::sleep` does not count the
/// time the Mac spends asleep. The poll count backs the wall clock up (see `MAX_ANSWER_POLLS`).
/// When the thread cannot be spawned the wait ends at once, as its timeout would, so a wait
/// never stays open with nobody to end it.
fn spawn_answer_timeout<R: Runtime>(app: &AppHandle<R>, state: &Arc<GuardState>, id: u64) {
    let (app, state) = (app.clone(), state.clone());
    let (app2, state2) = (app.clone(), state.clone());
    let started = now_epoch_ms();
    let spawned = std::thread::Builder::new().name("focus-guard-wait".into()).spawn(move || {
        let mut polls: u64 = 0;
        let verdict = loop {
            std::thread::sleep(ANSWER_POLL);
            polls += 1;
            let open = state.inner.lock().map(|i| i.start_wait.as_ref().is_some_and(|w| w.id == id)).unwrap_or(false);
            if !open {
                return; // answered, replaced or reaped
            }
            match answer_timeout(started, now_epoch_ms()) {
                AnswerTimeout::Waiting => match poll_cap_verdict(polls) {
                    AnswerTimeout::Waiting => continue,
                    v => break v,
                },
                v => break v,
            }
        };
        end_wait(&app, &state, id, verdict);
    });
    if spawned.is_err() {
        end_wait(&app2, &state2, id, AnswerTimeout::Expired);
    }
}

/// Carry out what a wait does once its deadline has passed (see `timeout_action`).
fn end_wait<R: Runtime>(app: &AppHandle<R>, state: &Arc<GuardState>, id: u64, verdict: AnswerTimeout) {
    let what = state.inner.lock().ok().and_then(|i| i.start_wait.as_ref().filter(|w| w.id == id).map(|w| w.what));
    let Some(what) = what else { return };
    if timeout_action(what, verdict) == TimeoutAction::CancelFresh {
        if let Ok(mut i) = state.inner.lock() {
            i.cancel_wait_slept(id);
        }
        return;
    }
    let answered = state.inner.lock().ok().and_then(|mut i| i.expire_wait(id));
    let Some(a) = answered else { return };
    match a.what {
        WaitFor::Fresh => present_start(app, state),
        WaitFor::Confirm | WaitFor::Start | WaitFor::Resume => {
            close_nudge_window(app);
            show_main(app);
            state.log_start("start_closed", &a.task, Some("no_answer"), None, None);
        }
    }
}

/// Show the start nudge if the pending ask still stands and something is due.
fn present_start<R: Runtime>(app: &AppHandle<R>, state: &GuardState) {
    let shown = state.inner.lock().ok().and_then(|mut i| i.show_start(now_epoch_ms(), &platform::local_now()));
    if let Some(s) = shown {
        state.log_start("start_shown", &s.task, Some(s.view), None, s.age_secs);
        open_nudge_window(app);
    }
}

/// Tell the nudge window to re-read its payload, on the main thread. No hide or show, and
/// the app that was in front is not captured again.
fn refresh_nudge_window<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(w) = handle.get_webview_window(NUDGE_LABEL) {
            let _ = w.emit_to(NUDGE_LABEL, "nudge://refresh", ());
        }
    });
}

/// One step in presenting or dismissing a long-lived window (the nudge, the toast).
///
/// These windows are created once and then only shown and hidden, never destroyed:
/// tearing a WKWebView down while a display-link refresh is still pending crashed WebKit
/// on the main thread (EXC_BAD_ACCESS in ScrollingTree::takePendingScrollUpdates, twice on
/// 2026-10-05). Moving or resizing happens only while the window is hidden.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WinOp {
    /// Build it, hidden, already placed on the target monitor.
    Create,
    Hide,
    /// Move/resize onto the target monitor.
    Place,
    /// Show or hide the native blur view (it is always there, see `platform::set_blur`).
    Blur(bool),
    /// Tell the page to re-fetch its payload and reset its local state.
    Refresh,
    /// Tell the page to clear itself (so a later show never flashes stale content).
    Reset,
    Show,
    /// Status-bar level, all Spaces, over full-screen apps.
    Raise,
    Focus,
}

/// Steps to put the nudge up. `moved` = it is not already covering the target monitor.
pub fn plan_nudge_present(exists: bool, visible: bool, moved: bool, blur: bool) -> Vec<WinOp> {
    use WinOp::*;
    let mut ops = Vec::new();
    if !exists {
        ops.push(Create);
    } else {
        // Never move or swap the content of a window that's on screen (e.g. a preview
        // turning into a real nudge): take it down first, then show it again.
        if visible {
            ops.push(Hide);
        }
        if moved {
            ops.push(Place);
        }
    }
    ops.push(Blur(blur));
    if exists {
        ops.push(Refresh);
    }
    ops.extend([Show, Raise, Focus]);
    ops
}

/// Steps to take the nudge down: hide it and clear the page. Nothing if it never existed.
pub fn plan_nudge_dismiss(exists: bool) -> Vec<WinOp> {
    if exists {
        vec![WinOp::Hide, WinOp::Reset]
    } else {
        Vec::new()
    }
}

/// Covering `m` already? Compares physical position and size.
fn covers<R: Runtime>(w: &tauri::WebviewWindow<R>, m: &tauri::Monitor) -> bool {
    let pos_ok = w.outer_position().map(|p| p == *m.position()).unwrap_or(false);
    let size_ok = w.inner_size().map(|s| s == *m.size()).unwrap_or(false);
    pos_ok && size_ok
}

fn place<R: Runtime>(w: &tauri::WebviewWindow<R>, m: &tauri::Monitor) {
    let scale = m.scale_factor();
    let _ = w.set_position(m.position().to_logical::<f64>(scale));
    let _ = w.set_size(m.size().to_logical::<f64>(scale));
}

fn build_nudge<R: Runtime>(app: &AppHandle<R>, monitor: Option<&tauri::Monitor>) -> Option<tauri::WebviewWindow<R>> {
    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        NUDGE_LABEL,
        tauri::WebviewUrl::App("index.html?view=nudge".into()),
    )
    .title("Focusbox")
    .decorations(false)
    .resizable(false)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .skip_taskbar(true)
    .shadow(false)
    // Built hidden; WinOp::Show puts it up.
    .visible(false)
    .focused(false);
    // Translucent on macOS: the desktop shows through and the page paints a theme tint over
    // it (styles.css, .nudge). The FullScreenUI blur view is always created; whether it's
    // visible is the "Blur behind nudge" setting, applied on every show (WinOp::Blur), so
    // changing it never needs a new window. Needs macos-private-api + app.macOSPrivateApi.
    #[cfg(target_os = "macos")]
    {
        use tauri::window::{Effect, EffectState, EffectsBuilder};
        builder = builder.transparent(true).effects(
            EffectsBuilder::new()
                .effect(Effect::FullScreenUI)
                .state(EffectState::Active)
                .build(),
        );
    }
    match monitor {
        Some(m) => {
            let scale = m.scale_factor();
            let pos = m.position().to_logical::<f64>(scale);
            let size = m.size().to_logical::<f64>(scale);
            builder = builder.position(pos.x, pos.y).inner_size(size.width, size.height);
        }
        None => builder = builder.maximized(true),
    }
    match builder.build() {
        Ok(w) => Some(w),
        Err(e) => {
            eprintln!("Focusbox: could not create the focus nudge: {e}");
            None
        }
    }
}

/// Run a plan against the nudge window. Main thread only.
fn run_nudge_ops<R: Runtime>(app: &AppHandle<R>, ops: &[WinOp], monitor: Option<&tauri::Monitor>) {
    let mut w = app.get_webview_window(NUDGE_LABEL);
    for op in ops {
        match op {
            WinOp::Create => w = build_nudge(app, monitor),
            WinOp::Hide => {
                if let Some(w) = &w {
                    let _ = w.hide();
                }
            }
            WinOp::Place => {
                if let (Some(w), Some(m)) = (&w, monitor) {
                    place(w, m);
                }
            }
            WinOp::Blur(on) => {
                if let Some(ns) = w.as_ref().and_then(|w| w.ns_window_ptr().ok()) {
                    unsafe { platform::set_blur(ns, *on) };
                }
            }
            WinOp::Refresh => {
                if let Some(w) = &w {
                    let _ = w.emit_to(NUDGE_LABEL, "nudge://refresh", ());
                }
            }
            WinOp::Reset => {
                if let Some(w) = &w {
                    let _ = w.emit_to(NUDGE_LABEL, "nudge://reset", ());
                }
            }
            WinOp::Show => {
                if let Some(w) = &w {
                    let _ = w.show();
                }
            }
            WinOp::Raise => {
                if let Some(ns) = w.as_ref().and_then(|w| w.ns_window_ptr().ok()) {
                    unsafe { platform::raise_window(ns) };
                }
            }
            WinOp::Focus => {
                if let Some(w) = &w {
                    platform::activate_self();
                    let _ = w.set_focus();
                }
            }
        }
    }
}

/// Whether the nudge window is on screen (it is never destroyed, so "exists" isn't it).
fn nudge_visible<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.get_webview_window(NUDGE_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

fn open_nudge_window<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let app = handle;
        // Re-check on the main thread: the nudge may have been answered between the
        // caller's decision and now, and an orphan full-screen window has no way out.
        let state = app.state::<Arc<GuardState>>().inner().clone();
        let Some((blur, pid)) = state.inner.lock().ok().and_then(|i| i.wanted().map(|b| (b, i.target_pid)))
        else {
            return;
        };
        let monitor = target_monitor(&app, pid);
        let existing = app.get_webview_window(NUDGE_LABEL);
        let visible = existing.as_ref().and_then(|w| w.is_visible().ok()).unwrap_or(false);
        let moved = match (&existing, &monitor) {
            (Some(w), Some(m)) => !covers(w, m),
            _ => false,
        };
        let ops = plan_nudge_present(existing.is_some(), visible, moved, blur);
        run_nudge_ops(&app, &ops, monitor.as_ref());
    });
}

/// Where the nudge goes: the monitor holding `pid`'s front window (macOS), else the
/// cursor's monitor, else the primary. Typing in one screen while the pointer rests on the
/// other is common, so the cursor is only a fallback.
fn target_monitor<R: Runtime>(app: &AppHandle<R>, pid: Option<i32>) -> Option<tauri::Monitor> {
    if let Some(rect) = pid.and_then(platform::front_window_rect) {
        if let Ok(monitors) = app.available_monitors() {
            let rects: Vec<Rect> = monitors
                .iter()
                .map(|m| monitor_points((m.position().x, m.position().y), (m.size().width, m.size().height), m.scale_factor()))
                .collect();
            if let Some(i) = pick_monitor(rect, &rects) {
                return monitors.into_iter().nth(i);
            }
        }
    }
    app.cursor_position()
        .ok()
        .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
}

/// Take the nudge down: hide it (never destroy, see `WinOp`) and clear the page.
fn close_nudge_window<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let exists = handle.get_webview_window(NUDGE_LABEL).is_some();
        run_nudge_ops(&handle, &plan_nudge_dismiss(exists), None);
    });
}

/// Put a window at the nudge's level (above the menu bar, on every Space, over full-screen
/// apps) without ordering it front or making it key. Used by the park toast. No-op off macOS.
pub(crate) fn raise_webview_window<R: Runtime>(w: &tauri::WebviewWindow<R>) {
    if let Ok(ns) = w.ns_window_ptr() {
        unsafe { platform::raise_window(ns) };
    }
}

/// Order a window front without focusing it or activating Focusbox (macOS); plain
/// `show()` elsewhere. Main thread only.
pub(crate) fn show_quietly<R: Runtime>(w: &tauri::WebviewWindow<R>) {
    let done = w.ns_window_ptr().map(|ns| unsafe { platform::order_front_quietly(ns) }).unwrap_or(false);
    if !done {
        let _ = w.show();
    }
}

/// `WebviewWindow::ns_window` only exists on macOS; this keeps the call sites portable.
trait NsWindowPtr {
    fn ns_window_ptr(&self) -> Result<*mut std::ffi::c_void, ()>;
}
impl<R: Runtime> NsWindowPtr for tauri::WebviewWindow<R> {
    #[cfg(target_os = "macos")]
    fn ns_window_ptr(&self) -> Result<*mut std::ffi::c_void, ()> {
        self.ns_window().map_err(|_| ())
    }
    #[cfg(not(target_os = "macos"))]
    fn ns_window_ptr(&self) -> Result<*mut std::ffi::c_void, ()> {
        Err(())
    }
}

fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Back to the app the user was last on task in; Focusbox's main window otherwise.
fn back_to_task<R: Runtime>(app: &AppHandle<R>, bundle: Option<String>) {
    let reactivated = bundle.map(|b| platform::activate_bundle(&b)).unwrap_or(false);
    if !reactivated {
        show_main(app);
    }
}

// ---------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------

/// Apps Focusbox sends Apple Events to, and why. Listed in Settings → Permissions.
pub const AUTOMATION_TARGETS: &[(&str, &str, &str)] = &[
    ("com.google.Chrome", "Google Chrome", "browser"),
    ("company.thebrowser.Browser", "Arc", "browser"),
    ("com.apple.Safari", "Safari", "browser"),
];

/// Privacy & Security → Automation for one target app, as macOS reports it.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AutomationStatus {
    Granted,
    /// Switched off in System Settings. Only the user can turn it back on there.
    Denied,
    /// Never asked. Asking shows the macOS "Focusbox wants to control …" prompt.
    NeedsConsent,
    /// macOS only answers for a running app.
    NotRunning,
    Unknown,
}

impl AutomationStatus {
    /// From `AEDeterminePermissionToAutomateTarget`'s OSStatus.
    pub fn from_os_status(s: i32) -> Self {
        match s {
            0 => AutomationStatus::Granted,
            -1743 => AutomationStatus::Denied,
            -1744 => AutomationStatus::NeedsConsent,
            -600 => AutomationStatus::NotRunning,
            _ => AutomationStatus::Unknown,
        }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AutomationTarget {
    pub bundle_id: String,
    pub name: String,
    /// "browser": the focus guard reads its open tab.
    pub purpose: String,
    pub status: AutomationStatus,
}

/// Automation status of every installed target app. With `ask_for` set to one of the
/// targets' bundle ids, macOS shows its consent prompt for that app if it is running and
/// was never asked. The call blocks until the prompt is answered (or on a hung target), so
/// it runs on the blocking pool. Main window only (see capabilities).
#[tauri::command]
pub async fn guard_automation_status(ask_for: Option<String>) -> Result<Vec<AutomationTarget>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        AUTOMATION_TARGETS
            .iter()
            .filter(|(id, _, _)| platform::app_installed(id))
            .map(|(id, name, purpose)| AutomationTarget {
                bundle_id: (*id).into(),
                name: (*name).into(),
                purpose: (*purpose).into(),
                status: platform::automation_permission(id, ask_for.as_deref() == Some(*id)),
            })
            .collect()
    })
    .await
    .map_err(|e| e.to_string())
}

/// Open System Settings at Privacy & Security → Automation. Main window only.
#[tauri::command]
pub fn guard_open_automation_settings() -> bool {
    platform::open_automation_settings()
}

/// True only where the watcher can actually see other apps (macOS).
#[tauri::command]
pub fn guard_supported() -> bool {
    platform::SUPPORTED
}

#[tauri::command]
pub fn guard_set_config<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, Arc<GuardState>>,
    config: GuardConfig,
) -> Result<(), String> {
    let now = now_epoch_ms();
    let (applied, task) = {
        let mut inner = state.inner.lock().map_err(|_| "guard state poisoned".to_string())?;
        let applied = inner.apply_config(config, now);
        (applied, inner.cfg.task_text.clone())
    };
    let (started, closed_nudge) = (applied.pause_started, applied.closed_nudge);
    let local = platform::local_now();
    if let Some(secs) = started {
        state.log(LogEntry {
            ts: now,
            kind: "pause".into(),
            task: task.clone(),
            app: None,
            domain: None,
            reason: None,
            text: closed_nudge.then(|| "closed an open nudge".to_string()),
            // Whole minutes, as chosen.
            secs: Some((secs + 30) / 60 * 60),
            tab: None,
        });
    }
    if closed_nudge {
        close_nudge_window(&app);
    }
    if applied.closed_start {
        state.log_start("start_closed", &start_task_now(&state), Some("paused"), None, None);
    }
    if let Some(m) = &applied.memory_changed {
        let _ = app.emit_to("main", "guard://start-memory", m);
    }
    if applied.refresh_start {
        refresh_nudge_window(&app);
    }
    if let Some(a) = applied.answered {
        match a.what {
            WaitFor::Fresh => {
                let shown = state.inner.lock().ok().and_then(|mut i| i.show_start(now, &local));
                if let Some(s) = shown {
                    state.log_start("start_shown", &s.task, Some(s.view), None, s.age_secs);
                    open_nudge_window(&app);
                }
            }
            WaitFor::Confirm => {
                state.log_start("start_confirm", &a.task, None, None, None);
                refresh_nudge_window(&app);
            }
            WaitFor::Start | WaitFor::Resume => {
                let kind = if a.what == WaitFor::Start { "start_started" } else { "start_resumed" };
                state.log_start(kind, &a.task, None, None, None);
                close_nudge_window(&app);
                back_to_task(&app, a.back_bundle);
            }
        }
    }
    Ok(())
}

fn start_task_now(state: &GuardState) -> String {
    state.inner.lock().map(|i| i.start_task()).unwrap_or_default()
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RunningApp {
    pub bundle_id: String,
    pub name: String,
}

/// Regular (Dock) apps running now, for Settings' "Add app" picker. Read-only; macOS only
/// (empty elsewhere). Async so it never runs on the main thread.
#[tauri::command]
pub async fn guard_running_apps() -> Result<Vec<RunningApp>, String> {
    Ok(platform::running_apps())
}

/// In a Zoom or Google Meet call right now (macOS; always false elsewhere). The main
/// window holds back its in-app "Start the timer?" prompt while this is true.
#[tauri::command]
pub async fn guard_in_meeting() -> Result<bool, String> {
    Ok(platform::in_meeting())
}

/// Settings → "Preview nudge": show the real nudge window with a demo payload, using the
/// given blur setting. Main window only (see capabilities). Returns "ok", or
/// "real_nudge_open" when a real nudge is up (it is left alone).
#[tauri::command]
pub async fn guard_preview_nudge<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, Arc<GuardState>>,
    task_text: String,
    blur: bool,
) -> Result<String, String> {
    if !state.begin_preview(&task_text, blur) {
        return Ok("real_nudge_open".into());
    }
    open_nudge_window(&app);
    Ok("ok".into())
}

#[tauri::command]
pub fn get_nudge_state(state: State<'_, Arc<GuardState>>, td: State<'_, Arc<Todoist>>) -> Option<NudgePayload> {
    // Never reads the key here: that can show a system prompt, behind the nudge.
    state.nudge_payload(td.has_key())
}

/// What was saved for later and isn't in Focusbox's own task list yet. `saved`: these are now, and on
/// disk. The main window calls it when it has loaded and after every `guard://park`. Async so its file
/// I/O never runs on the main thread.
#[tauri::command]
pub async fn guard_parked(state: State<'_, Arc<GuardState>>, saved: Vec<String>) -> Result<Vec<QueueItem>, String> {
    Ok(state.parked_left(&saved))
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AllowEvent {
    pub task_key: String,
    pub app: Option<String>,
    pub domain: Option<String>,
}

/// The user's answer to the nudge.
///
/// From the 2nd drift of a task session on, `back`, `park` and `allow` all require a
/// `reason` (see [`reason_needed`]); `switch` always does.
///
/// - `back`: dismiss and return to the last on-task app.
/// - `park`: send `text` to Todoist (queued if offline), or put it in Focusbox's own task list (see
///   [`saves_to`]), then back to task.
/// - `switch`: `reason` required. Logs it and tells the main window to clear the Focus
///   card; the guard then waits for the next focus.
/// - `allow`: add the off-task site (or app, if no site) to this task's allow-list, then
///   back to that app.
/// - `close`: only when no nudge is open (a window left behind by a race); closes it.
///
/// Returns "ok", or for `park` the Todoist outcome ("sent" | "queued" | "rejected" |
/// "no_token" | "auth_blocked"), or "local" for Focusbox's own list.
#[tauri::command]
pub async fn nudge_resolve<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, Arc<GuardState>>,
    td: State<'_, Arc<Todoist>>,
    action: String,
    reason: Option<String>,
    text: Option<String>,
) -> Result<String, String> {
    let (kind, needs_reason, task, task_key, back_bundle, park_local) = {
        let inner = state.inner.lock().map_err(|_| "guard state poisoned".to_string())?;
        let Some(kind) = inner.machine.nudge().cloned() else {
            drop(inner);
            // "close" answers a preview (or a window left behind by a race). Nothing is
            // logged and the drift state is untouched.
            if action == "close" {
                state.end_preview();
                close_nudge_window(&app);
                return Ok("ok".into());
            }
            return Err("no nudge is open".into());
        };
        let needs_reason = reason_needed_for(&inner.cfg, &kind, &action);
        (
            kind,
            needs_reason,
            inner.cfg.task_text.clone(),
            inner.cfg.task_key.clone(),
            inner.machine.last_on_task_bundle().map(str::to_string),
            inner.cfg.park_local,
        )
    };
    let reason = reason.map(|r| clip(&r)).filter(|r| !r.is_empty());
    if matches!(kind, NudgeKind::Start { .. }) {
        return resolve_start(&app, &state, &action, reason.as_deref());
    }
    if needs_reason && !valid_reason(reason.as_deref()) {
        return Err(format!("a reason of at least {MIN_REASON_CHARS} characters is required"));
    }
    let mut result = "ok".to_string();

    match (&kind, action.as_str()) {
        (NudgeKind::Drift { app: off, .. }, "back") => {
            state.log_kind("back", &task, Some(off), reason.as_deref());
            finish(&state, &app);
            back_to_task(&app, back_bundle);
        }
        (NudgeKind::Drift { app: off, .. }, "park") => {
            let what = text.map(|t| clip(&t)).filter(|t| !t.is_empty()).unwrap_or_else(|| off.label());
            let key = if park_local { None } else { td.look_for_key().await };
            // Toast on the nudge's monitor (the nudge is still up at this point).
            result = if saves_to(park_local, key) == "tasks" {
                state.keep_and_tell(&app, &what);
                crate::toast::show_toast(&app, "local", &what, NUDGE_LABEL);
                "local".into()
            } else {
                todoist::park_and_confirm(&app, &what, NUDGE_LABEL).await?
            };
            state.log(LogEntry {
                ts: now_epoch_ms(),
                kind: "park".into(),
                task: clip(&task),
                app: Some(off.name.clone()),
                domain: off.domain.clone(),
                reason: reason.clone(),
                text: Some(what),
                secs: None,
                tab: None,
            });
            finish(&state, &app);
            back_to_task(&app, back_bundle);
        }
        (NudgeKind::Drift { app: off, .. }, "switch") => {
            state.log_kind("switch", &task, Some(off), reason.as_deref());
            finish(&state, &app);
            let _ = app.emit_to("main", "guard://switch", ());
            show_main(&app);
        }
        (NudgeKind::Drift { app: off, .. }, "allow") => {
            let (allow_app, allow_domain) = match &off.domain {
                Some(d) => (None, Some(d.clone())),
                None => (off.bundle_id.clone(), None),
            };
            if allow_app.is_none() && allow_domain.is_none() {
                return Err("nothing to allow".into());
            }
            {
                let mut inner = state.inner.lock().map_err(|_| "guard state poisoned".to_string())?;
                inner.allow_for_task(&task_key, allow_app.as_deref(), allow_domain.as_deref());
            }
            state.log_kind("allow", &task, Some(off), reason.as_deref());
            let _ = app.emit_to(
                "main",
                "guard://allow",
                AllowEvent { task_key, app: allow_app, domain: allow_domain },
            );
            finish(&state, &app);
            if !off.bundle_id.as_deref().map(platform::activate_bundle).unwrap_or(false) {
                show_main(&app);
            }
        }
        _ => return Err(format!("unknown action: {action}")),
    }
    Ok(result)
}

/// The user answered a start nudge. `confirm`, `start` and `resume` ask the main window to
/// act and wait for its answer (see `apply_config`); the rest are answered here.
fn resolve_start<R: Runtime>(
    app: &AppHandle<R>,
    state: &Arc<GuardState>,
    action: &str,
    reason: Option<&str>,
) -> Result<String, String> {
    let (answer, task, timer_task) = {
        let mut inner = state.inner.lock().map_err(|_| "guard state poisoned".to_string())?;
        let answer = inner.answer_start(action, reason, now_epoch_ms(), &platform::local_now())?;
        (answer, inner.start_task(), inner.start_timer_task())
    };
    match answer {
        StartAnswer::Wait { id, what } => {
            let _ = match what {
                WaitFor::Confirm => app.emit_to("main", "guard://start-confirm", ()),
                WaitFor::Start => app.emit_to("main", "guard://start-timer", serde_json::json!({ "taskId": timer_task })),
                _ => app.emit_to("main", "guard://start-resume", ()),
            };
            spawn_answer_timeout(app, state, id);
        }
        StartAnswer::Done { log, memory, back_bundle, to_main } => {
            if let Some(m) = &memory {
                let _ = app.emit_to("main", "guard://start-memory", m);
            }
            let secs = (log == "start_snooze").then_some(START_SNOOZE_MS / 1000);
            state.log_start(log, &task, None, reason, secs);
            close_nudge_window(app);
            if to_main {
                show_main(app);
            } else {
                back_to_task(app, back_bundle);
            }
        }
    }
    Ok("ok".into())
}

fn finish<R: Runtime>(state: &GuardState, app: &AppHandle<R>) {
    if let Ok(mut inner) = state.inner.lock() {
        inner.machine.resolve();
        inner.preview = None;
    }
    close_nudge_window(app);
}

/// Log the outcome of the in-app "new task while one is active" prompt. Async (like
/// `guard_stats`) so its file I/O never runs on the main thread.
#[tauri::command]
pub async fn guard_log_newtask(
    state: State<'_, Arc<GuardState>>,
    kind: String,
    task: String,
    reason: Option<String>,
) -> Result<(), String> {
    if kind != "newtask_park" && kind != "newtask_switch" {
        return Err(format!("unknown kind: {kind}"));
    }
    if kind == "newtask_switch" && !valid_reason(reason.as_deref()) {
        return Err(format!("a reason of at least {MIN_REASON_CHARS} characters is required"));
    }
    state.log_kind(&kind, &task, None, reason.as_deref());
    Ok(())
}

/// Raw log entries from the last `days` days (capped at the retention window). The
/// frontend buckets them by local day.
#[tauri::command]
pub async fn guard_stats(state: State<'_, Arc<GuardState>>, days: u32) -> Result<Vec<LogEntry>, String> {
    let Some(path) = state.log_path.lock().ok().and_then(|p| p.clone()) else {
        return Ok(Vec::new());
    };
    let span = (days.clamp(1, 90) as u64 + 1) * 24 * 60 * 60 * 1000;
    let _g = state.log_lock.lock();
    Ok(read_log_since(&path, now_epoch_ms().saturating_sub(span)))
}

// ---------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> GuardConfig {
        GuardConfig {
            enabled: true,
            has_task: true,
            task_text: "Fix the build".into(),
            task_key: "fix the build".into(),
            timer: TimerState::Running,
            allow_apps: vec!["com.microsoft.VSCode".into()],
            allow_domains: vec!["github.com".into()],
            grace_secs: 30,
            workday: Workday::default(),
            blur: true,
            idle_after_secs: 180,
            paused_until: 0,
            start: StartConfig::default(),
            no_reason: false,
            park_local: false,
        }
    }

    fn app(bundle: &str, domain: Option<&str>) -> Sample {
        Sample::Front(FrontApp {
            bundle_id: Some(bundle.into()),
            name: bundle.rsplit('.').next().unwrap().into(),
            domain: domain.map(str::to_string),
            is_self: false,
            ..Default::default()
        })
    }

    /// Like `app`, with HID idle seconds and the video flag set.
    fn idle_app(bundle: &str, domain: Option<&str>, idle_secs: u64, video: bool) -> Sample {
        let Sample::Front(mut a) = app(bundle, domain) else { unreachable!() };
        a.idle_secs = idle_secs;
        a.video = video;
        Sample::Front(a)
    }

    fn sum_secs(actions: &[Action], away: bool) -> u64 {
        actions
            .iter()
            .filter_map(|a| match (a, away) {
                (Action::Away { secs, .. }, true) | (Action::Focused { secs, .. }, false) => Some(*secs),
                _ => None,
            })
            .sum()
    }

    /// Feed the same sample every 2s from `from` up to and including `to` (ms).
    fn run(m: &mut Machine, c: &GuardConfig, s: &Sample, from: u64, to: u64) -> Vec<Action> {
        let mut out = Vec::new();
        let mut t = from;
        while t <= to {
            out.extend(m.step(c, mode_for(c), Some(s), t));
            t += 2000;
        }
        out
    }

    fn opened(actions: &[Action]) -> usize {
        actions.iter().filter(|a| matches!(a, Action::OpenNudge(_))).count()
    }

    // --- video calls ---

    #[test]
    fn meeting_urls_are_meet_rooms_and_the_zoom_web_client() {
        assert!(is_meeting_url("https://meet.google.com/abc-defg-hij"));
        assert!(is_meeting_url("https://meet.google.com/abc-defg-hij?authuser=1"));
        assert!(is_meeting_url(" https://meet.google.com/abc-defg-hij/ "));
        assert!(!is_meeting_url("https://meet.google.com/"), "the Meet home page is not a call");
        assert!(!is_meeting_url("https://meet.google.com/landing"));
        assert!(!is_meeting_url("https://meet.google.com/ab-defg-hij"));
        assert!(!is_meeting_url("https://notmeet.google.com.evil.io/abc-defg-hij"));
        assert!(is_meeting_url("https://app.zoom.us/wc/123456789/join"));
        assert!(is_meeting_url("https://us02web.zoom.us/wc/123456789/start"));
        assert!(!is_meeting_url("https://zoom.us/j/123456789"), "the join page hands off to the app");
        assert!(!is_meeting_url("https://notzoom.us/wc/1"));
        assert!(!is_meeting_url("missing value"));
        assert!(!is_meeting_url(""));
    }

    #[test]
    fn a_browser_that_does_not_answer_leaves_the_last_answer_standing() {
        assert!(call_open(Some(true), Some(false)));
        assert!(!call_open(Some(false), Some(true)));
        assert!(call_open(None, Some(true)));
        assert!(!call_open(None, Some(false)));
        assert!(!call_open(None, None));
    }

    #[test]
    fn a_call_never_nudges_and_clears_a_nudge_on_screen() {
        let c = cfg();
        let mut m = Machine::default();
        // Off task for well past the grace period, but in a call: nothing opens.
        let mut t = 0;
        while t <= 120_000 {
            assert_eq!(opened(&m.step(&c, Mode::Guard, Some(&Sample::Meeting), t)), 0);
            t += 2000;
        }
        // A real drift nudge, then the call starts: it closes.
        let a = run(&mut m, &c, &app("com.apple.Music", None), 122_000, 160_000);
        assert_eq!(opened(&a), 1);
        assert!(m.nudge().is_some());
        let a = m.step(&c, Mode::Guard, Some(&Sample::Meeting), 162_000);
        assert!(a.contains(&Action::CloseNudge));
        assert!(m.nudge().is_none());
        // After the call the full grace period applies again.
        let a = run(&mut m, &c, &app("com.apple.Music", None), 164_000, 164_000 + 26_000);
        assert_eq!(opened(&a), 0);
    }

    // --- domain matching ---

    #[test]
    fn host_suffix_matching_respects_label_boundaries() {
        assert!(host_matches("github.com", "github.com"));
        assert!(host_matches("gist.github.com", "github.com"));
        assert!(host_matches("GIST.GitHub.com.", "github.com"));
        assert!(!host_matches("notgithub.com", "github.com"));
        assert!(!host_matches("github.com.evil.io", "github.com"));
        assert!(host_matches("www.notion.so", "https://www.notion.so/workspace"));
        assert!(host_matches("app.notion.so", "*.notion.so"));
        assert!(!host_matches("github.com", ""));
    }

    #[test]
    fn normalize_domain_strips_scheme_path_port_and_userinfo() {
        assert_eq!(normalize_domain("https://WWW.GitHub.com/x?y#z").as_deref(), Some("github.com"));
        assert_eq!(normalize_domain("billing.luxvps.net:443").as_deref(), Some("billing.luxvps.net"));
        assert_eq!(normalize_domain("https://user@claude.ai/chat").as_deref(), Some("claude.ai"));
        assert_eq!(normalize_domain("localhost"), None);
        assert_eq!(normalize_domain("   "), None);
    }

    #[test]
    fn url_host_only_for_http_urls() {
        assert_eq!(url_host("https://mail.google.com/mail/u/0/").as_deref(), Some("mail.google.com"));
        assert_eq!(url_host("http://Example.COM:8080/a").as_deref(), Some("example.com"));
        assert_eq!(url_host("chrome://newtab/"), None);
        assert_eq!(url_host("file:///Users/x/a.html"), None);
        assert_eq!(url_host("missing value"), None);
    }

    #[test]
    fn on_task_checks_self_apps_and_domains() {
        let c = cfg();
        let me = FrontApp { bundle_id: None, name: "focusbox".into(), domain: None, is_self: true, ..Default::default() };
        assert!(is_on_task(&c, &me));
        let packaged = FrontApp {
            bundle_id: Some(SELF_BUNDLE_ID.into()),
            name: "Focusbox".into(),
            domain: None,
            is_self: false,
            ..Default::default()
        };
        assert!(is_on_task(&c, &packaged));
        let Sample::Front(code) = app("com.microsoft.vscode", None) else { unreachable!() };
        assert!(is_on_task(&c, &code), "bundle ids compare case-insensitively");
        let Sample::Front(gh) = app("com.google.Chrome", Some("gist.github.com")) else { unreachable!() };
        assert!(is_on_task(&c, &gh));
        let Sample::Front(yt) = app("com.google.Chrome", Some("youtube.com")) else { unreachable!() };
        assert!(!is_on_task(&c, &yt));
        let Sample::Front(unknown) = app("com.google.Chrome", None) else { unreachable!() };
        assert!(!is_on_task(&c, &unknown), "unknown tab = the browser alone");
        let mut c2 = cfg();
        c2.allow_apps.push("com.google.Chrome".into());
        assert!(is_on_task(&c2, &yt), "allowing the browser allows every site in it");
    }

    // --- mode ---

    #[test]
    fn only_a_running_timer_is_guarded() {
        let mut c = cfg();
        assert_eq!(mode_for(&c), Mode::Guard);
        // Paused = doing something else on purpose, workday mode or not.
        c.timer = TimerState::Paused;
        assert_eq!(mode_for(&c), Mode::Idle);
        c.workday.enabled = true;
        assert_eq!(mode_for(&c), Mode::Idle, "the old workday mode no longer guards a paused task");
        // No on-screen "start a task" prompt: a card whose timer was never started, or no
        // card at all, is simply idle.
        c.timer = TimerState::Idle;
        assert_eq!(mode_for(&c), Mode::Idle);
        c.has_task = false;
        c.timer = TimerState::Running;
        assert_eq!(mode_for(&c), Mode::Idle);
        c.has_task = true;
        c.enabled = false;
        assert_eq!(mode_for(&c), Mode::Idle);
    }

    // --- drift state machine ---

    #[test]
    fn drift_fires_after_grace_of_continuous_off_task() {
        let c = cfg();
        let mut m = Machine::default();
        let yt = app("com.google.Chrome", Some("youtube.com"));
        // First sample only starts the clock; 30s of accumulated off-task = 16 samples.
        let a = run(&mut m, &c, &yt, 0, 28_000);
        assert_eq!(opened(&a), 0);
        let a = run(&mut m, &c, &yt, 30_000, 30_000);
        assert_eq!(opened(&a), 1);
        assert_eq!(m.drift_count(), 1);
        match m.nudge() {
            Some(NudgeKind::Drift { app, count: 1 }) => assert_eq!(app.domain.as_deref(), Some("youtube.com")),
            other => panic!("unexpected nudge {other:?}"),
        }
    }

    /// The offer on the focus screen turns the guard on, but the app sends `enabled: false` until its
    /// questions are answered (`guardHeld` in App.tsx), in System Settings or another app included.
    #[test]
    fn a_guard_that_was_held_starts_counting_when_it_is_let_go() {
        let mut c = cfg();
        let mut m = Machine::default();
        let settings = app("com.apple.systempreferences", None);
        c.enabled = false;
        assert_eq!(opened(&run(&mut m, &c, &settings, 0, 90_000)), 0, "held: nothing is asked");
        c.enabled = true;
        // Reading the last line in Focusbox itself is on task, however long it takes.
        let me = Sample::Front(FrontApp { name: "focusbox".into(), is_self: true, ..Default::default() });
        assert_eq!(opened(&run(&mut m, &c, &me, 92_000, 200_000)), 0);
        // Then the next app has its full 30 seconds.
        assert_eq!(opened(&run(&mut m, &c, &settings, 202_000, 228_000)), 0);
        assert_eq!(opened(&run(&mut m, &c, &settings, 230_000, 230_000)), 1);
        // Let go while another app is in front: the time it was held doesn't count either.
        let mut m = Machine::default();
        c.enabled = false;
        run(&mut m, &c, &settings, 0, 90_000);
        c.enabled = true;
        assert_eq!(opened(&run(&mut m, &c, &settings, 92_000, 116_000)), 0);
        assert_eq!(opened(&run(&mut m, &c, &settings, 118_000, 120_000)), 1);
    }

    /// Live probe (macOS): asks without prompting. Run by hand with `--ignored`; it reports
    /// the permission of whatever process runs the test, not the installed app's.
    #[test]
    #[ignore]
    fn automation_probe_live() {
        for (id, name, _) in AUTOMATION_TARGETS {
            let installed = platform::app_installed(id);
            let status = if installed { Some(platform::automation_permission(id, false)) } else { None };
            println!("{name}: installed={installed} status={status:?}");
        }
    }

    #[test]
    fn tab_error_notes() {
        assert_eq!(tab_error_note("timeout"), "timeout");
        assert_eq!(
            tab_error_note("0:66: execution error: Not authorized to send Apple events to Google Chrome. (-1743)"),
            "err -1743"
        );
        assert_eq!(tab_error_note("something odd"), "err");
    }

    #[test]
    fn automation_status_from_os_status() {
        assert_eq!(AutomationStatus::from_os_status(0), AutomationStatus::Granted);
        assert_eq!(AutomationStatus::from_os_status(-1743), AutomationStatus::Denied);
        assert_eq!(AutomationStatus::from_os_status(-1744), AutomationStatus::NeedsConsent);
        assert_eq!(AutomationStatus::from_os_status(-600), AutomationStatus::NotRunning);
        assert_eq!(AutomationStatus::from_os_status(-50), AutomationStatus::Unknown);
    }

    #[test]
    fn an_unreadable_browser_tab_is_not_drift() {
        // 2026-10-12: an update reset Chrome's Automation grant, the tab read failed and
        // "Find 11 linkedin leads" was nudged as "drifted to Google Chrome".
        let c = cfg();
        let mut m = Machine::default();
        let Sample::Front(mut chrome) = app("com.google.Chrome", None) else { unreachable!() };
        chrome.tab_unreadable = true;
        assert!(is_on_task(&c, &chrome));
        let s = Sample::Front(chrome);
        let a = run(&mut m, &c, &s, 0, 120_000);
        assert_eq!(opened(&a), 0);
        // A readable tab with no host (chrome://newtab) is still off task.
        let newtab = app("com.google.Chrome", None);
        let Sample::Front(n) = &newtab else { unreachable!() };
        assert!(!is_on_task(&c, n));
    }

    #[test]
    fn any_on_task_sample_resets_the_counter() {
        let c = cfg();
        let mut m = Machine::default();
        let yt = app("com.google.Chrome", Some("youtube.com"));
        let code = app("com.microsoft.VSCode", None);
        run(&mut m, &c, &yt, 0, 26_000);
        run(&mut m, &c, &code, 28_000, 28_000);
        let a = run(&mut m, &c, &yt, 30_000, 56_000);
        assert_eq!(opened(&a), 0, "the brief return reset the count");
        let a = run(&mut m, &c, &yt, 58_000, 60_000);
        assert_eq!(opened(&a), 1);
    }

    #[test]
    fn locked_screen_pauses_counting_without_resetting() {
        let c = cfg();
        let mut m = Machine::default();
        let yt = app("com.google.Chrome", Some("youtube.com"));
        run(&mut m, &c, &yt, 0, 20_000); // 20s off
        for t in (22_000..=600_000).step_by(2000) {
            assert_eq!(opened(&m.step(&c, Mode::Guard, Some(&Sample::Away), t)), 0);
        }
        // Back from the lock: the first sample after it may add at most MAX_STEP_MS.
        let a = run(&mut m, &c, &yt, 602_000, 602_000);
        assert_eq!(opened(&a), 0);
        let a = run(&mut m, &c, &yt, 604_000, 612_000);
        assert_eq!(opened(&a), 1, "the 20s before the lock still count");
    }

    #[test]
    fn a_long_gap_counts_at_most_one_capped_step() {
        let c = cfg();
        let mut m = Machine::default();
        let yt = app("com.google.Chrome", Some("youtube.com"));
        m.step(&c, Mode::Guard, Some(&yt), 0);
        // The Mac slept for an hour between two samples.
        assert_eq!(opened(&m.step(&c, Mode::Guard, Some(&yt), 3_600_000)), 0);
    }

    #[test]
    fn nudge_freezes_counting_and_resolve_starts_fresh() {
        let c = cfg();
        let mut m = Machine::default();
        let yt = app("com.google.Chrome", Some("youtube.com"));
        run(&mut m, &c, &yt, 0, 30_000);
        assert!(m.nudge().is_some());
        let a = run(&mut m, &c, &yt, 32_000, 200_000);
        assert_eq!(opened(&a), 0, "no second nudge while one is up");
        m.resolve();
        assert!(m.nudge().is_none());
        let a = run(&mut m, &c, &yt, 202_000, 228_000);
        assert_eq!(opened(&a), 0, "resolve restarts the grace period");
        let a = run(&mut m, &c, &yt, 230_000, 230_000);
        assert_eq!(opened(&a), 1);
        assert_eq!(m.drift_count(), 2);
    }

    #[test]
    fn drift_count_is_per_task_session() {
        let mut c = cfg();
        let mut m = Machine::default();
        let yt = app("com.google.Chrome", Some("youtube.com"));
        run(&mut m, &c, &yt, 0, 30_000);
        m.resolve();
        run(&mut m, &c, &yt, 32_000, 62_000);
        assert_eq!(m.drift_count(), 2);
        m.resolve();
        c.task_text = "Write the DMs".into();
        c.task_key = "write the dms".into();
        run(&mut m, &c, &yt, 64_000, 94_000);
        assert_eq!(m.drift_count(), 1, "new task, fresh count");
    }

    #[test]
    fn task_change_closes_an_open_drift_nudge() {
        let mut c = cfg();
        let mut m = Machine::default();
        let yt = app("com.google.Chrome", Some("youtube.com"));
        run(&mut m, &c, &yt, 0, 30_000);
        c.task_key = "other".into();
        let a = m.step(&c, Mode::Guard, Some(&yt), 32_000);
        assert!(a.contains(&Action::CloseNudge));
        assert!(m.nudge().is_none());
    }

    #[test]
    fn going_idle_closes_the_nudge_and_flushes_focused_time() {
        let c = cfg();
        let mut m = Machine::default();
        let code = app("com.microsoft.VSCode", None);
        let a = run(&mut m, &c, &code, 0, 90_000);
        let mins: u64 = a
            .iter()
            .filter_map(|x| match x {
                Action::Focused { secs, .. } => Some(*secs),
                _ => None,
            })
            .sum();
        assert_eq!(mins, 60, "one whole minute logged while on task");
        let a = m.step(&c, Mode::Idle, None, 92_000);
        assert_eq!(
            a,
            vec![Action::Focused { task: "Fix the build".into(), secs: 30 }],
            "the partial minute is flushed when the guard goes idle"
        );
    }

    #[test]
    fn remembers_the_last_on_task_app_but_not_focusbox() {
        let c = cfg();
        let mut m = Machine::default();
        run(&mut m, &c, &app("com.microsoft.VSCode", None), 0, 2000);
        let me = Sample::Front(FrontApp { bundle_id: None, name: "focusbox".into(), domain: None, is_self: true, ..Default::default() });
        run(&mut m, &c, &me, 4000, 6000);
        assert_eq!(m.last_on_task_bundle(), Some("com.microsoft.VSCode"));
    }

    #[test]
    fn nothing_opens_unless_the_timer_runs() {
        // No card, a card whose timer was never started, or a paused timer (workday mode
        // or not): an hour on YouTube opens nothing and logs nothing.
        for (has_task, timer, workday) in [
            (false, TimerState::Idle, true),
            (false, TimerState::Running, true),
            (true, TimerState::Idle, true),
            (true, TimerState::Paused, false),
            (true, TimerState::Paused, true),
        ] {
            let mut c = cfg();
            c.has_task = has_task;
            c.timer = timer;
            c.workday.enabled = workday;
            let mut m = Machine::default();
            let any = app("com.google.Chrome", Some("youtube.com"));
            let mut t = 0;
            while t <= 60 * 60_000 {
                let mode = mode_for(&c);
                let a = m.step(&c, mode, if mode == Mode::Idle { None } else { Some(&any) }, t);
                assert!(a.is_empty(), "{has_task} {timer:?} {workday}: {a:?}");
                t += 2000;
            }
        }
    }

    #[test]
    fn pausing_closes_an_open_drift_nudge() {
        let mut c = cfg();
        let mut m = Machine::default();
        let a = run(&mut m, &c, &app("com.google.Chrome", Some("youtube.com")), 0, 30_000);
        assert_eq!(opened(&a), 1);
        c.timer = TimerState::Paused;
        let a = m.step(&c, mode_for(&c), None, 32_000);
        assert!(a.contains(&Action::CloseNudge));
        assert!(m.nudge().is_none());
    }

    #[test]
    fn first_drift_is_free_then_every_way_out_needs_a_reason() {
        let off = FrontApp { bundle_id: None, name: "Slack".into(), domain: None, is_self: false, ..Default::default() };
        let first = NudgeKind::Drift { app: off.clone(), count: 1 };
        let repeat = NudgeKind::Drift { app: off, count: 2 };
        for action in ["back", "park", "allow"] {
            assert!(!reason_needed(&first, action), "{action} is free on the first drift");
            assert!(reason_needed(&repeat, action), "{action} needs a reason on a repeat drift");
        }
        assert!(reason_needed(&first, "switch"), "switching always needs a reason");
        assert!(reason_needed(&repeat, "switch"));
    }

    #[test]
    fn the_new_look_goes_back_without_a_reason() {
        let off = FrontApp { bundle_id: None, name: "Slack".into(), domain: None, is_self: false, ..Default::default() };
        let repeat = NudgeKind::Drift { app: off, count: 3 };
        let classic = cfg();
        let new = GuardConfig { no_reason: true, ..cfg() };
        for action in ["back", "park", "allow"] {
            assert!(reason_needed_for(&classic, &repeat, action));
            assert!(!reason_needed_for(&new, &repeat, action), "{action} is one press");
        }
        assert!(reason_needed_for(&new, &repeat, "switch"), "changing the task still asks");
        // An older window doesn't send the field: the classic rule applies.
        let old: GuardConfig = serde_json::from_str("{}").unwrap();
        assert!(!old.no_reason);
    }

    #[test]
    fn saving_for_later_goes_to_todoist_only_with_the_plan_and_a_key() {
        for has_key in [Some(true), Some(false), None] {
            assert_eq!(saves_to(true, has_key), "tasks", "without the plan never to Todoist");
        }
        assert_eq!(saves_to(false, Some(true)), "todoist");
        assert_eq!(saves_to(false, Some(false)), "tasks");
        assert_eq!(saves_to(false, None), "", "not known: the question names no place");
        // An older window doesn't send the field.
        let old: GuardConfig = serde_json::from_str("{}").unwrap();
        assert!(!old.park_local);
        let new: GuardConfig = serde_json::from_str(r#"{"parkLocal":true}"#).unwrap();
        assert!(new.park_local);
    }

    #[test]
    fn the_question_says_where_it_saves() {
        let state = GuardState::default();
        {
            let mut i = state.inner.lock().unwrap();
            i.cfg = GuardConfig { park_local: true, ..cfg() };
            let c = i.cfg.clone();
            run(&mut i.machine, &c, &app("com.google.Chrome", Some("youtube.com")), 0, 30_000);
            assert!(i.machine.nudge().is_some());
        }
        assert_eq!(state.nudge_payload(Some(true)).unwrap().saves_to, "tasks");
        state.inner.lock().unwrap().cfg.park_local = false;
        assert_eq!(state.nudge_payload(Some(true)).unwrap().saves_to, "todoist");
        assert_eq!(state.nudge_payload(None).unwrap().saves_to, "");
    }

    #[test]
    fn what_was_saved_here_waits_until_the_main_window_has_it() {
        let (state, log) = state_logging_to_tmp("parked");
        let file = log.with_file_name(PARKED_FILE);
        let a = state.keep_parked("Call the dentist");
        let b = state.keep_parked("Order paper");
        assert_ne!(a.id, b.id);
        assert!(!log.exists(), "the activity is another file");

        // The app quit before the window had them: the next start finds them.
        let next = GuardState::default();
        *next.log_path.lock().unwrap() = Some(log.clone());
        next.load_parked();
        assert_eq!(next.parked_left(&[]), [a.clone(), b.clone()]);
        assert_eq!(next.parked_left(&[]), [a.clone(), b.clone()], "asking takes nothing away");

        // One is in the list now. An id nobody knows is no problem.
        assert_eq!(next.parked_left(&[a.id.clone(), "gone".into()]), [b.clone()]);
        let again = GuardState::default();
        *again.log_path.lock().unwrap() = Some(log.clone());
        again.load_parked();
        assert_eq!(again.parked_left(&[]), [b.clone()]);

        assert!(again.parked_left(&[b.id]).is_empty());
        assert!(!file.exists(), "nothing waits, so nothing stays behind");
    }

    #[test]
    fn what_was_saved_here_is_kept_in_memory_when_the_file_cannot_be_written() {
        let (state, log) = state_logging_to_tmp("parked-full");
        // A file where the folder should be.
        fs::write(log.parent().unwrap(), "x").unwrap();
        let a = state.keep_parked("Call the dentist");
        assert_eq!(state.parked_left(&[]), [a.clone()]);
        assert!(state.parked_left(&[a.id]).is_empty());
    }

    #[test]
    fn erasing_takes_what_waits_too() {
        let (state, log) = state_logging_to_tmp("parked-erase");
        state.keep_parked("Call the dentist");
        assert_eq!(state.erase_parked(), Ok(()));
        assert!(state.parked_left(&[]).is_empty());
        assert!(!log.with_file_name(PARKED_FILE).exists());
        assert_eq!(state.erase_parked(), Ok(()), "nothing left to erase is not an error");
    }

    #[test]
    fn the_main_window_is_told_what_was_saved() {
        use tauri::Listener;
        let app = tauri::test::mock_app();
        let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
        let other = tauri::WebviewWindowBuilder::new(&app, "tasks", Default::default()).build().unwrap();
        let heard = Arc::new(Mutex::new(Vec::new()));
        for (w, name) in [(&main, "main"), (&other, "tasks")] {
            let heard = heard.clone();
            w.listen("guard://park", move |e| heard.lock().unwrap().push((name, e.payload().to_string())));
        }
        let state = GuardState::default();
        let item = state.keep_and_tell(app.handle(), "Call the dentist");
        let heard = heard.lock().unwrap();
        assert_eq!(heard.len(), 1, "only the main window writes the list: {heard:?}");
        assert_eq!(heard[0].0, "main");
        let said: serde_json::Value = serde_json::from_str(&heard[0].1).unwrap();
        assert_eq!((said["id"].as_str(), said["text"].as_str()), (Some(item.id.as_str()), Some("Call the dentist")));
        assert_eq!(state.parked_left(&[]), [item], "telling is not enough: it waits for the answer");
    }

    #[test]
    fn repeat_drift_count_reaches_the_escalation_threshold() {
        // End to end through the machine: the second nudge of a task session is the one
        // that demands a reason.
        let c = cfg();
        let mut m = Machine::default();
        let yt = app("com.google.Chrome", Some("youtube.com"));
        run(&mut m, &c, &yt, 0, 30_000);
        let first = m.nudge().cloned().unwrap();
        assert!(!reason_needed(&first, "back"));
        m.resolve();
        run(&mut m, &c, &yt, 32_000, 60_000);
        let second = m.nudge().cloned().unwrap();
        for action in ["back", "park", "allow"] {
            assert!(reason_needed(&second, action));
        }
    }

    fn state_logging_to_tmp(tag: &str) -> (GuardState, PathBuf) {
        let mut dir = std::env::temp_dir();
        dir.push(format!("focusbox-preview-{tag}-{}-{:?}", std::process::id(), std::thread::current().id()));
        let _ = fs::remove_dir_all(&dir);
        let path = dir.join(LOG_FILE);
        let state = GuardState::default();
        *state.log_path.lock().unwrap() = Some(path.clone());
        (state, path)
    }

    #[test]
    fn a_preview_never_counts_escalates_or_logs() {
        let (state, log) = state_logging_to_tmp("a");
        assert!(state.begin_preview("  Fix the build  ", false));
        {
            let i = state.inner.lock().unwrap();
            assert!(i.machine.nudge().is_none(), "the drift machine never sees a preview");
            assert_eq!(i.machine.drift_count(), 0);
            let p = i.payload().unwrap();
            assert_eq!(p.kind, "preview");
            assert_eq!(p.task, "Fix the build");
            assert_eq!(p.label.as_deref(), Some("Example site"));
            assert!(!p.reason_required);
            assert_eq!(i.wanted(), Some(false), "the preview carries its own blur setting");
        }
        assert!(state.end_preview());
        assert!(!state.end_preview());
        assert!(state.inner.lock().unwrap().payload().is_none());
        assert!(!log.exists(), "nothing was logged");

        // An empty Focus card previews as "Your task".
        assert!(state.begin_preview("", true));
        assert_eq!(state.inner.lock().unwrap().payload().unwrap().task, "Your task");
    }

    #[test]
    fn a_real_drift_wins_over_a_preview() {
        let (state, _) = state_logging_to_tmp("b");
        let c = cfg();
        assert!(state.begin_preview("Fix the build", true));
        {
            let mut i = state.inner.lock().unwrap();
            i.cfg = c.clone();
            let yt = app("com.google.Chrome", Some("youtube.com"));
            run(&mut i.machine, &c, &yt, 0, 30_000);
            assert_eq!(i.machine.drift_count(), 1, "a preview doesn't add to the count either");
            assert_eq!(i.payload().unwrap().kind, "drift", "the real nudge replaces the preview");
            assert_eq!(i.wanted(), Some(c.blur));
        }
        assert!(!state.begin_preview("x", false), "no preview while a real nudge is up");
        assert_eq!(state.inner.lock().unwrap().payload().unwrap().kind, "drift");
    }

    // --- idle / away ---

    #[test]
    fn idle_off_task_pauses_the_drift_count_and_resumes_it() {
        let c = cfg(); // idle_after_secs = 180
        let mut m = Machine::default();
        let yt = app("com.google.Chrome", Some("youtube.com"));
        run(&mut m, &c, &yt, 0, 20_000); // 20s off task
        let gone = idle_app("com.google.Chrome", Some("youtube.com"), 200, false);
        let a = run(&mut m, &c, &gone, 22_000, 600_000);
        assert_eq!(opened(&a), 0, "no nudge while away");
        assert_eq!(sum_secs(&a, false), 0, "no focused time while away");
        assert!(sum_secs(&a, true) >= 9 * 60, "away time is logged per minute");
        assert_eq!(m.drift_count(), 0);
        // Back: the 20s from before still count, 10s more is enough.
        let a = run(&mut m, &c, &yt, 602_000, 608_000);
        assert_eq!(opened(&a), 0);
        let a = run(&mut m, &c, &yt, 610_000, 610_000);
        assert_eq!(opened(&a), 1, "counting resumed from the paused value");
    }

    #[test]
    fn under_the_idle_threshold_is_not_away() {
        let c = cfg();
        let mut m = Machine::default();
        let quiet = idle_app("com.google.Chrome", Some("youtube.com"), 179, false);
        let a = run(&mut m, &c, &quiet, 0, 30_000);
        assert_eq!(opened(&a), 1);
    }

    #[test]
    fn a_video_in_front_is_still_drift_when_idle() {
        let c = cfg();
        let mut m = Machine::default();
        let watching = idle_app("com.google.Chrome", Some("youtube.com"), 900, true);
        let a = run(&mut m, &c, &watching, 0, 30_000);
        assert_eq!(opened(&a), 1, "passive YouTube is drift");
        assert_eq!(sum_secs(&a, true), 0);
    }

    #[test]
    fn on_task_quiet_time_is_focused_up_to_fifteen_minutes() {
        let c = cfg();
        let mut m = Machine::default();
        let reading = idle_app("com.microsoft.VSCode", None, 14 * 60, false);
        let a = run(&mut m, &c, &reading, 0, 120_000);
        assert_eq!(sum_secs(&a, false), 120, "waiting on an agent counts as focused");
        assert_eq!(sum_secs(&a, true), 0);
        let gone = idle_app("com.microsoft.VSCode", None, 15 * 60, false);
        let a = run(&mut m, &c, &gone, 122_000, 242_000);
        assert_eq!(sum_secs(&a, false), 0, "past 15 minutes it stops counting");
        assert!(sum_secs(&a, true) >= 60);
        let video_doesnt_matter = idle_app("com.microsoft.VSCode", None, 16 * 60, true);
        let a = run(&mut m, &c, &video_doesnt_matter, 244_000, 364_000);
        assert_eq!(sum_secs(&a, false), 0);
    }

    #[test]
    fn walking_away_does_not_close_an_open_drift_nudge() {
        let c = cfg();
        let mut m = Machine::default();
        run(&mut m, &c, &app("com.google.Chrome", Some("youtube.com")), 0, 30_000);
        assert!(m.nudge().is_some());
        let gone = idle_app("com.google.Chrome", Some("youtube.com"), 3600, false);
        let a = run(&mut m, &c, &gone, 32_000, 900_000);
        assert!(!a.contains(&Action::CloseNudge));
        assert!(m.nudge().is_some());
        assert_eq!(sum_secs(&a, true), 0, "the nudge freezes away time too");
    }

    #[test]
    fn partial_away_time_is_flushed_when_the_guard_goes_idle() {
        let c = cfg();
        let mut m = Machine::default();
        let gone = idle_app("com.google.Chrome", None, 600, false);
        run(&mut m, &c, &gone, 0, 90_000);
        let a = m.step(&c, Mode::Idle, None, 92_000);
        assert_eq!(a, vec![Action::Away { task: "Fix the build".into(), secs: 30 }]);
    }

    // --- monitor choice ---

    /// A physical-pixel monitor as tao reports it on macOS: CG origin and point size,
    /// each multiplied by the monitor's own scale.
    fn mon(x_pt: f64, y_pt: f64, w_pt: f64, h_pt: f64, scale: f64) -> Rect {
        monitor_points(
            ((x_pt * scale) as i32, (y_pt * scale) as i32),
            ((w_pt * scale) as u32, (h_pt * scale) as u32),
            scale,
        )
    }

    fn win(x: f64, y: f64, w: f64, h: f64) -> Rect {
        Rect { x, y, w, h }
    }

    #[test]
    fn monitor_points_undoes_each_monitors_own_scale() {
        assert_eq!(monitor_points((2880, 0), (3840, 2160), 2.0), win(1440.0, 0.0, 1920.0, 1080.0));
        assert_eq!(monitor_points((-1920, 0), (1920, 1080), 1.0), win(-1920.0, 0.0, 1920.0, 1080.0));
        assert_eq!(monitor_points((10, 10), (100, 100), 0.0), win(10.0, 10.0, 100.0, 100.0), "bad scale = 1");
    }

    #[test]
    fn picks_the_monitor_holding_the_window_centre() {
        // Retina laptop as primary (scale 2), a 1x display to its right.
        let mons = [mon(0.0, 0.0, 1512.0, 982.0, 2.0), mon(1512.0, 0.0, 2560.0, 1440.0, 1.0)];
        assert_eq!(pick_monitor(win(100.0, 50.0, 800.0, 600.0), &mons), Some(0));
        assert_eq!(pick_monitor(win(1800.0, 200.0, 1200.0, 900.0), &mons), Some(1));
        // Straddling the edge: the centre decides.
        assert_eq!(pick_monitor(win(1200.0, 100.0, 800.0, 600.0), &mons), Some(1));
    }

    #[test]
    fn secondary_left_of_and_above_the_primary_use_negative_coordinates() {
        // Primary 1x at the origin, a retina display to the LEFT, another display ABOVE.
        let mons = [
            mon(0.0, 0.0, 1920.0, 1080.0, 1.0),
            mon(-1728.0, 0.0, 1728.0, 1117.0, 2.0),
            mon(0.0, -1440.0, 2560.0, 1440.0, 1.0),
        ];
        assert_eq!(pick_monitor(win(-1500.0, 100.0, 900.0, 700.0), &mons), Some(1));
        assert_eq!(pick_monitor(win(400.0, -1200.0, 1000.0, 800.0), &mons), Some(2));
        assert_eq!(pick_monitor(win(300.0, 200.0, 900.0, 600.0), &mons), Some(0));
    }

    #[test]
    fn falls_back_to_largest_overlap_then_none() {
        let mons = [mon(0.0, 0.0, 1000.0, 800.0, 1.0), mon(1000.0, 0.0, 1000.0, 800.0, 2.0)];
        // Centre is below both screens; more of it is on the right one.
        assert_eq!(pick_monitor(win(700.0, 700.0, 1000.0, 400.0), &mons), Some(1));
        // Entirely off-screen.
        assert_eq!(pick_monitor(win(5000.0, 5000.0, 100.0, 100.0), &mons), None);
        assert_eq!(pick_monitor(win(0.0, 0.0, 10.0, 10.0), &[]), None);
    }

    // --- pause ---

    #[test]
    fn a_pause_suppresses_drift_and_resumes_by_itself() {
        let mut c = cfg();
        c.paused_until = 1_000_000; // epoch ms
        let epoch = 900_000; // "now" when the loop starts: paused for another 100s
        let mut m = Machine::default();
        let yt = app("com.google.Chrome", Some("youtube.com"));
        let mut opened_at = None;
        let mut logged = 0;
        let mut t = 0;
        while t <= 200_000 && opened_at.is_none() {
            let mode = effective_mode(&c, epoch + t);
            let a = m.step(&c, mode, if mode == Mode::Idle { None } else { Some(&yt) }, t);
            logged += a.iter().filter(|x| matches!(x, Action::Focused { .. } | Action::Away { .. })).count();
            if opened(&a) > 0 {
                opened_at = Some(t);
            }
            t += 2000;
        }
        assert_eq!(logged, 0, "nothing is counted while paused");
        let at = opened_at.expect("the guard came back on its own");
        // The pause ends at t=100s; the grace period (30s, the first sample counting its
        // 2s step) runs from there.
        assert!(at >= 100_000 + 28_000, "no drift during the pause ({at})");
        assert!(at <= 100_000 + 32_000, "it resumed by itself ({at})");
    }

    #[test]
    fn removing_an_allow_from_the_nudge_in_settings_takes_effect() {
        let mut inner = Inner::default();
        let base = cfg(); // allows VS Code + github.com only
        inner.apply_config(base.clone(), 0);
        let Sample::Front(slack) = app("com.tinyspeck.slackmacgap", None) else { unreachable!() };
        assert!(!is_on_task(&inner.effective_cfg(), &slack));

        // "Allow Slack for this task" on the nudge: on task immediately.
        inner.allow_for_task(&base.task_key, Some("com.tinyspeck.slackmacgap"), None);
        assert!(is_on_task(&inner.effective_cfg(), &slack));

        // A push that raced the allow (doesn't carry it yet) must not lose it.
        inner.apply_config(base.clone(), 0);
        assert!(is_on_task(&inner.effective_cfg(), &slack));

        // The main window persisted it and pushes it (bundle id case differs: still a match).
        let mut with = base.clone();
        with.allow_apps.push("COM.TINYSPECK.SLACKMACGAP".into());
        inner.apply_config(with, 0);
        assert!(is_on_task(&inner.effective_cfg(), &slack));
        assert!(!inner.session_allow.contains_key(&base.task_key), "handed over to the main window's list");

        // Removed in Settings: the next push no longer carries it, and it's gone.
        inner.apply_config(base.clone(), 0);
        assert!(!is_on_task(&inner.effective_cfg(), &slack));
    }

    #[test]
    fn a_pause_restored_at_launch_is_not_logged_again() {
        let now = 1_000_000;
        let mut inner = Inner::default();
        let mut c = cfg();
        c.paused_until = now + 10 * 60_000;
        // First push of the run: restoring a pause that started before the restart.
        let first = inner.apply_config(c.clone(), now);
        assert_eq!(first.pause_started, None);
        assert_eq!(effective_mode(&inner.cfg, now), Mode::Idle, "but it is honoured");
        // The same pause pushed again: nothing new.
        assert_eq!(inner.apply_config(c.clone(), now + 1000).pause_started, None);
        // Resume, then a real new pause: logged.
        c.paused_until = 0;
        inner.apply_config(c.clone(), now + 2000);
        c.paused_until = now + 2000 + 15 * 60_000;
        assert_eq!(inner.apply_config(c, now + 2000).pause_started, Some(900));
    }

    #[test]
    fn pausing_closes_an_open_nudge_but_the_first_push_never_does() {
        let mut inner = Inner::default();
        let c = cfg();
        inner.apply_config(c.clone(), 0);
        run(&mut inner.machine, &c, &app("com.google.Chrome", Some("youtube.com")), 0, 30_000);
        assert!(inner.machine.nudge().is_some());
        let mut p = c.clone();
        p.paused_until = 1_000_000;
        let applied = inner.apply_config(p, 1000);
        assert!(applied.closed_nudge);
        assert!(inner.machine.nudge().is_none());
    }

    // --- window lifecycle: show/hide, never destroy ---

    #[test]
    fn the_first_nudge_creates_the_window_hidden_then_shows_it() {
        use WinOp::*;
        assert_eq!(plan_nudge_present(false, false, false, true), vec![Create, Blur(true), Show, Raise, Focus]);
        assert_eq!(plan_nudge_present(false, false, false, false), vec![Create, Blur(false), Show, Raise, Focus]);
    }

    #[test]
    fn later_nudges_reuse_the_hidden_window() {
        use WinOp::*;
        // Same monitor as last time: no move, just refresh the page and show.
        assert_eq!(plan_nudge_present(true, false, false, false), vec![Blur(false), Refresh, Show, Raise, Focus]);
        // Another monitor: placed while still hidden.
        assert_eq!(plan_nudge_present(true, false, true, true), vec![Place, Blur(true), Refresh, Show, Raise, Focus]);
    }

    #[test]
    fn a_visible_window_is_hidden_before_it_moves() {
        use WinOp::*;
        // e.g. a preview on one screen becoming a real nudge for the other screen.
        let ops = plan_nudge_present(true, true, true, false);
        assert_eq!(ops, vec![Hide, Place, Blur(false), Refresh, Show, Raise, Focus]);
        // Preview -> real nudge on the same screen: no move, but still hidden while the
        // content changes.
        assert_eq!(plan_nudge_present(true, true, false, true), vec![Hide, Blur(true), Refresh, Show, Raise, Focus]);
    }

    #[test]
    fn the_blur_setting_is_applied_on_every_show_and_nothing_is_ever_destroyed() {
        for exists in [false, true] {
            for visible in [false, true] {
                for moved in [false, true] {
                    for blur in [false, true] {
                        let ops = plan_nudge_present(exists, visible, moved, blur);
                        assert!(ops.contains(&WinOp::Blur(blur)));
                        assert_eq!(ops.iter().filter(|o| **o == WinOp::Create).count(), usize::from(!exists));
                        if let (Some(p), Some(h)) = (
                            ops.iter().position(|o| *o == WinOp::Place),
                            ops.iter().position(|o| *o == WinOp::Show),
                        ) {
                            assert!(p < h, "never moved after showing");
                        }
                        if exists && visible {
                            assert_eq!(ops[0], WinOp::Hide, "hidden before it moves or changes");
                        }
                    }
                }
            }
        }
        assert_eq!(plan_nudge_dismiss(true), vec![WinOp::Hide, WinOp::Reset]);
        assert!(plan_nudge_dismiss(false).is_empty());
    }

    #[test]
    fn effective_mode_is_idle_only_until_the_pause_ends() {
        let mut c = cfg();
        c.paused_until = 5_000;
        assert_eq!(effective_mode(&c, 4_999), Mode::Idle);
        assert_eq!(effective_mode(&c, 5_000), Mode::Guard);
        c.paused_until = 0;
        assert_eq!(effective_mode(&c, 1), Mode::Guard);
    }

    #[test]
    fn pause_start_detection() {
        assert_eq!(pause_started(0, 61_000, 1_000), Some(60), "new pause");
        assert_eq!(pause_started(61_000, 61_000, 2_000), None, "same pause pushed again");
        assert_eq!(pause_started(61_000, 121_000, 2_000), Some(119), "extended");
        assert_eq!(pause_started(61_000, 0, 2_000), None, "resume");
        assert_eq!(pause_started(0, 500, 1_000), None, "already over");
        assert_eq!(pause_started(500, 61_000, 1_000), Some(60), "an expired pause doesn't count");
    }

    #[test]
    fn reasons_need_ten_trimmed_characters() {
        assert!(!valid_reason(None));
        assert!(!valid_reason(Some("   short   ")));
        assert!(!valid_reason(Some("123456789")));
        assert!(valid_reason(Some("  1234567890  ")));
        assert!(valid_reason(Some("éééééééééé")), "counted in characters, not bytes");
    }

    // --- log ---

    #[test]
    fn prune_keeps_recent_entries_and_drops_garbage() {
        let e = |ts| serde_json::to_string(&LogEntry {
            ts,
            kind: "drift".into(),
            task: "t".into(),
            app: Some("Chrome".into()),
            domain: None,
            reason: None,
            text: None,
            secs: None,
            tab: None,
        })
        .unwrap();
        let content = format!("{}\n{}\nnot json\n\n{}\n", e(10), e(500), e(1000));
        let (kept, dropped) = prune_log(&content, 100);
        assert!(dropped);
        assert_eq!(kept, format!("{}\n{}\n", e(500), e(1000)));
        let (again, dropped) = prune_log(&kept, 100);
        assert!(!dropped);
        assert_eq!(again, kept);
    }

    #[test]
    fn log_round_trips_through_the_file() {
        let mut dir = std::env::temp_dir();
        dir.push(format!("focusbox-guardlog-{}-{:?}", std::process::id(), std::thread::current().id()));
        let _ = fs::remove_dir_all(&dir);
        let path = dir.join(LOG_FILE);
        let entry = LogEntry {
            ts: 1234,
            kind: "switch".into(),
            task: "Fix the build".into(),
            app: Some("Google Chrome".into()),
            domain: Some("youtube.com".into()),
            reason: Some("customer emergency call".into()),
            text: None,
            secs: None,
            tab: None,
        };
        append_log(&path, &entry);
        append_log(&path, &LogEntry { ts: 5, ..entry.clone() });
        assert_eq!(read_log_since(&path, 1000), vec![entry]);
        let raw = fs::read_to_string(&path).unwrap();
        assert!(!raw.contains("\"secs\""), "absent fields are omitted");
    }

    #[test]
    fn config_deserializes_from_the_frontend_shape_with_defaults() {
        let c: GuardConfig = serde_json::from_str(
            r#"{"enabled":true,"hasTask":true,"taskText":"x","taskKey":"x","timer":"paused",
                "allowApps":["a"],"allowDomains":["b.com"],"graceSecs":60,
                "workday":{"enabled":true,"start":"09:00","end":"17:00","days":[1,2],"tz":"Europe/Berlin"}}"#,
        )
        .unwrap();
        assert_eq!(c.timer, TimerState::Paused);
        assert_eq!(c.grace_secs, 60);
        assert_eq!(c.workday.tz, "Europe/Berlin");
        let d: GuardConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(d, GuardConfig::default());
        assert_eq!(d.grace_secs, 30);
        assert_eq!(d.workday.days, vec![1, 2, 3, 4, 5, 6]);
    }

    // --- start nudge (work-hours "start" mode) ---

    fn start_cfg() -> GuardConfig {
        GuardConfig {
            has_task: false,
            task_text: String::new(),
            task_key: String::new(),
            timer: TimerState::Idle,
            start: StartConfig {
                enabled: true,
                work_start_min: 540,
                work_end_min: 1080,
                days: vec![1, 2, 3, 4, 5, 6, 7],
                today: TodayFacts {
                    state: "active".into(),
                    rows: vec![
                        "Send the slides to Sam".into(),
                        "Write the pricing page copy".into(),
                        "Answer Luxvps tickets".into(),
                    ],
                    current_id: "m1".into(),
                    current_title: "Send the slides to Sam".into(),
                    first_step: "Open the deck and export it as PDF".into(),
                    day: "2026-12-14".into(),
                    ..Default::default()
                },
                ..Default::default()
            },
            ..cfg()
        }
    }

    fn at(day: &str, weekday: u32, hh: u32, mm: u32) -> LocalNow {
        LocalNow { day: day.into(), weekday, minute: hh * 60 + mm }
    }

    fn mon_10() -> LocalNow {
        at("2026-12-14", 1, 10, 0)
    }

    /// Feed `s` in `Mode::Start` every 2s from `from` to `to` (ms). The wall clock runs
    /// `wall_offset` ahead of the monotonic one (a sleep in between).
    fn run_start_at(m: &mut Machine, c: &GuardConfig, s: &Sample, from: u64, to: u64, wall_offset: u64) -> Vec<Action> {
        let mut out = Vec::new();
        let mut t = from;
        while t <= to {
            out.extend(m.step_at(c, Mode::Start, Some(s), t, t + wall_offset));
            t += 2000;
        }
        out
    }

    fn run_start(m: &mut Machine, c: &GuardConfig, s: &Sample, from: u64, to: u64) -> Vec<Action> {
        run_start_at(m, c, s, from, to, 0)
    }

    fn asked(actions: &[Action]) -> usize {
        actions.iter().filter(|a| matches!(a, Action::AskFresh)).count()
    }

    /// A machine in Start mode with the ask raised at 600_000 and the nudge up.
    fn start_nudge_up() -> (GuardConfig, Machine) {
        let c = start_cfg();
        let mut m = Machine::default();
        let code = app("com.microsoft.VSCode", None);
        assert_eq!(asked(&run_start(&mut m, &c, &code, 0, 600_000)), 1);
        assert!(m.open_start(0).is_some());
        (c, m)
    }

    fn closed_with(actions: &[Action], why: &'static str) -> bool {
        actions.contains(&Action::CloseNudge) && actions.contains(&Action::StartClosed(why))
    }

    #[test]
    fn work_hours_can_cross_midnight_and_equal_means_never() {
        assert!(!in_work_hours(540, 1080, 539));
        assert!(in_work_hours(540, 1080, 540));
        assert!(in_work_hours(540, 1080, 1079));
        assert!(!in_work_hours(540, 1080, 1080));
        assert!(in_work_hours(1320, 120, 1320));
        assert!(in_work_hours(1320, 120, 60));
        assert!(!in_work_hours(1320, 120, 120));
        assert!(!in_work_hours(1320, 120, 600));
        for m in [0, 600, 1439] {
            assert!(!in_work_hours(600, 600, m));
        }
    }

    #[test]
    fn local_time_from_tm() {
        assert_eq!(
            local_from_tm(2026, 11, 14, 1, 9, 5),
            LocalNow { day: "2026-12-14".into(), weekday: 1, minute: 545 }
        );
        assert_eq!(local_from_tm(2026, 11, 20, 0, 23, 59).weekday, 7);
        assert_eq!(local_from_tm(2027, 0, 3, 0, 0, 0).day, "2027-01-03");
    }

    #[test]
    fn each_quiet_reason() {
        let now = 1_000_000;
        let q = |c: &GuardConfig| start_quiet_reason(c, now, &mon_10());
        assert_eq!(q(&start_cfg()), None);

        let mut c = start_cfg();
        c.enabled = false;
        assert_eq!(q(&c), Some("off"));
        let mut c = start_cfg();
        c.start.enabled = false;
        assert_eq!(q(&c), Some("off"));

        let mut c = start_cfg();
        c.paused_until = now + 1;
        assert_eq!(q(&c), Some("paused"));
        c.paused_until = now;
        assert_eq!(q(&c), None);

        let mut c = start_cfg();
        c.timer = TimerState::Running;
        assert_eq!(q(&c), Some("timer"));
        c.timer = TimerState::Paused;
        assert_eq!(q(&c), None);

        assert_eq!(start_quiet_reason(&start_cfg(), now, &at("2026-12-14", 1, 8, 59)), Some("hours"));
        assert_eq!(start_quiet_reason(&start_cfg(), now, &at("2026-12-14", 1, 18, 0)), Some("hours"));
        let mut c = start_cfg();
        c.start.days = vec![1, 2, 3, 4, 5];
        c.start.today.day = "2026-12-19".into();
        assert_eq!(start_quiet_reason(&c, now, &at("2026-12-19", 6, 10, 0)), Some("hours"));

        for st in ["empty", "finished", "none", ""] {
            let mut c = start_cfg();
            c.start.today.state = st.into();
            assert_eq!(q(&c), Some("nothing"), "state {st:?}");
        }
        let mut c = start_cfg();
        c.start.today.state = "proposal".into();
        c.start.today.rows = vec![];
        assert_eq!(q(&c), Some("nothing"));
        c.start.today.rows = vec!["a".into()];
        assert_eq!(q(&c), None);
        let mut c = start_cfg();
        c.start.today.current_title = "  ".into();
        assert_eq!(q(&c), Some("nothing"));
        let mut c = start_cfg();
        c.start.focus_line = "Write the DMs".into();
        c.start.today.state = "empty".into();
        assert_eq!(q(&c), Some("nothing"), "a notes Focus line alone does not count");

        let mut c = start_cfg();
        c.start.today.day = "2026-12-13".into();
        assert_eq!(q(&c), Some("stale"));

        let mut c = start_cfg();
        c.start.memory.stopped_day = "2026-12-14".into();
        assert_eq!(q(&c), Some("stopped"));
        c.start.today.day = "2026-12-15".into();
        assert_eq!(start_quiet_reason(&c, now, &at("2026-12-15", 2, 10, 0)), None);

        let mut c = start_cfg();
        c.start.memory.snoozed_until = now + 1;
        assert_eq!(q(&c), Some("snoozed"));
        c.start.memory.snoozed_until = now;
        assert_eq!(q(&c), None);
    }

    #[test]
    fn watch_mode_prefers_the_drift_guard() {
        let now = 1_000_000;
        assert_eq!(watch_mode(&start_cfg(), now, &mon_10()), Mode::Start);
        let mut c = start_cfg();
        c.has_task = true;
        c.task_text = "Fix the build".into();
        c.task_key = "fix the build".into();
        c.timer = TimerState::Running;
        assert_eq!(watch_mode(&c, now, &mon_10()), Mode::Guard);
        let mut c = start_cfg();
        c.timer = TimerState::Running;
        assert_eq!(watch_mode(&c, now, &mon_10()), Mode::Idle);
        assert_eq!(watch_mode(&start_cfg(), now, &at("2026-12-14", 1, 20, 0)), Mode::Idle);
    }

    #[test]
    fn ten_minutes_at_the_mac_then_one_ask() {
        let (c, mut m, code) = (start_cfg(), Machine::default(), app("com.microsoft.VSCode", None));
        assert_eq!(asked(&run_start(&mut m, &c, &code, 0, 598_000)), 0);
        assert_eq!(asked(&run_start(&mut m, &c, &code, 600_000, 600_000)), 1);
        assert!(m.asking());
        assert_eq!(asked(&run_start(&mut m, &c, &code, 602_000, 1_800_000)), 0, "waits for the answer");
    }

    #[test]
    fn away_call_or_idle_restarts_the_count() {
        let c = start_cfg();
        let code = app("com.microsoft.VSCode", None);
        for interrupt in [Sample::Away, Sample::Meeting, idle_app("com.microsoft.VSCode", None, 180, false)] {
            let mut m = Machine::default();
            run_start(&mut m, &c, &code, 0, 540_000);
            m.step_at(&c, Mode::Start, Some(&interrupt), 542_000, 542_000);
            assert_eq!(asked(&run_start(&mut m, &c, &code, 544_000, 1_140_000)), 0, "{interrupt:?}");
            assert_eq!(asked(&run_start(&mut m, &c, &code, 1_142_000, 1_142_000)), 1, "{interrupt:?}");
        }
    }

    #[test]
    fn no_away_time_is_logged_in_start_mode() {
        let c = start_cfg();
        let mut m = Machine::default();
        let code = app("com.microsoft.VSCode", None);
        let mut out = run_start(&mut m, &c, &code, 0, 100_000);
        out.extend(run_start(&mut m, &c, &Sample::Away, 102_000, 400_000));
        assert_eq!(sum_secs(&out, true), 0);
        assert_eq!(sum_secs(&out, false), 0);
    }

    #[test]
    fn a_mode_change_into_start_counts_from_zero() {
        let c = start_cfg();
        let code = app("com.microsoft.VSCode", None);
        let mut m = Machine::default();
        run_start(&mut m, &c, &code, 0, 540_000);
        m.step_at(&c, Mode::Idle, None, 542_000, 542_000);
        assert_eq!(asked(&run_start(&mut m, &c, &code, 544_000, 1_142_000)), 0);
        assert_eq!(asked(&run_start(&mut m, &c, &code, 1_144_000, 1_144_000)), 1);
    }

    #[test]
    fn waking_from_sleep_restarts_the_ten_minutes() {
        let c = start_cfg();
        let code = app("com.microsoft.VSCode", None);
        let mut m = Machine::default();
        run_start(&mut m, &c, &code, 0, 540_000);
        // Lid closed for an hour: the monotonic clock stood still, the wall clock did not.
        assert_eq!(asked(&m.step_at(&c, Mode::Start, Some(&code), 542_000, 542_000 + 3_600_000)), 0);
        assert_eq!(asked(&run_start_at(&mut m, &c, &code, 544_000, 1_140_000, 3_600_000)), 0);
        assert_eq!(asked(&run_start_at(&mut m, &c, &code, 1_142_000, 1_142_000, 3_600_000)), 1);
    }

    #[test]
    fn open_start_remembers_the_app_in_front() {
        let c = start_cfg();
        let mut m = Machine::default();
        let Sample::Front(mut a) = app("com.microsoft.VSCode", None) else { unreachable!() };
        a.pid = 4242;
        let code = Sample::Front(a);
        assert_eq!(asked(&run_start(&mut m, &c, &code, 0, 600_000)), 1);
        assert_eq!(
            m.open_start(1),
            Some(NudgeKind::Start { back_bundle: Some("com.microsoft.VSCode".into()), pid: 4242, snoozes_in_row: 1 })
        );
        assert!(!m.asking());
        assert!(m.nudge().is_some());
        assert_eq!(m.open_start(0), None);

        // Focusbox itself in front: nothing to go back to.
        let mut m = Machine::default();
        let Sample::Front(mut me) = app(SELF_BUNDLE_ID, None) else { unreachable!() };
        me.is_self = true;
        assert_eq!(asked(&run_start(&mut m, &c, &Sample::Front(me), 0, 600_000)), 1);
        assert!(matches!(m.open_start(0), Some(NudgeKind::Start { back_bundle: None, .. })));

        // Focusbox by bundle id alone (no is_self).
        let mut m = Machine::default();
        assert_eq!(asked(&run_start(&mut m, &c, &app(SELF_BUNDLE_ID, None), 0, 600_000)), 1);
        assert!(matches!(m.open_start(0), Some(NudgeKind::Start { back_bundle: None, .. })));

        // Dropping the ask: a full ten minutes again.
        let mut m = Machine::default();
        assert_eq!(asked(&run_start(&mut m, &c, &code, 0, 600_000)), 1);
        m.drop_ask();
        assert!(!m.asking());
        assert_eq!(m.open_start(0), None);
        assert_eq!(asked(&run_start(&mut m, &c, &code, 602_000, 1_198_000)), 0);
        assert_eq!(asked(&run_start(&mut m, &c, &code, 1_200_000, 1_200_000)), 1);
    }

    #[test]
    fn start_nudge_closes_when_the_mode_leaves_start() {
        let code = app("com.microsoft.VSCode", None);
        let t = 602_000;

        let (c, mut m) = start_nudge_up();
        let out = m.step_at(&c, Mode::Idle, None, t, t);
        assert!(closed_with(&out, "mode"), "{out:?}");
        assert!(m.nudge().is_none());

        let (c, mut m) = start_nudge_up();
        let out = m.step_at(&c, Mode::Guard, Some(&code), t, t);
        assert!(closed_with(&out, "mode"), "{out:?}");
        assert!(m.nudge().is_none());

        let (c, mut m) = start_nudge_up();
        let out = m.step_at(&c, Mode::Start, Some(&Sample::Meeting), t, t);
        assert!(closed_with(&out, "call"), "{out:?}");
        assert!(m.nudge().is_none());

        let (c, mut m) = start_nudge_up();
        let out = m.step_at(&c, Mode::Start, Some(&Sample::Away), t, t);
        assert!(closed_with(&out, "locked"), "{out:?}");
        assert!(m.nudge().is_none());

        // Idle at the keyboard does not close it, and nothing is asked again.
        let (c, mut m) = start_nudge_up();
        let long_idle = idle_app("com.microsoft.VSCode", None, 3600, false);
        let out = run_start(&mut m, &c, &long_idle, t, t + 600_000);
        assert!(!out.contains(&Action::CloseNudge));
        assert_eq!(asked(&out), 0);
        assert!(m.nudge().is_some());
    }

    #[test]
    fn answering_restarts_the_ten_minutes() {
        let (c, mut m) = start_nudge_up();
        let code = app("com.microsoft.VSCode", None);
        // The nudge is up, then answered; the next steps count from zero.
        m.step_at(&c, Mode::Start, Some(&code), 602_000, 602_000);
        m.resolve();
        assert_eq!(asked(&run_start(&mut m, &c, &code, 604_000, 1_200_000)), 0);
        assert_eq!(asked(&run_start(&mut m, &c, &code, 1_202_000, 1_202_000)), 1);
    }

    #[test]
    fn snooze_needs_a_reason_from_the_third_time_and_stop_always() {
        let k = |n| NudgeKind::Start { back_bundle: None, pid: 0, snoozes_in_row: n };
        assert!(!reason_needed(&k(0), "snooze"));
        assert!(!reason_needed(&k(1), "snooze"));
        assert!(reason_needed(&k(2), "snooze"));
        assert!(reason_needed(&k(0), "stop"));
        for a in ["confirm", "open", "start", "resume"] {
            assert!(!reason_needed(&k(5), a));
        }
    }

    #[test]
    fn snooze_and_stop_memory() {
        let s1 = snoozed(&StartMemory::default(), 1_000, "2026-12-14");
        assert_eq!(
            s1,
            StartMemory { stopped_day: "".into(), snoozed_until: 601_000, snoozes_in_row: 1, row_day: "2026-12-14".into() }
        );
        let s2 = snoozed(&s1, 2_000, "2026-12-14");
        assert_eq!((effective_snoozes(&s2, "2026-12-14"), effective_snoozes(&s2, "2026-12-15")), (2, 0));
        assert_eq!(snoozed(&s2, 3_000, "2026-12-15").snoozes_in_row, 1);
        assert_eq!(stopped(&s2, "2026-12-14").stopped_day, "2026-12-14");
        assert_eq!(stopped(&s2, "2026-12-14").snoozes_in_row, 2, "the rest is kept");
    }

    #[test]
    fn yesterdays_stop_and_snoozes_do_not_carry_over() {
        let now = 1_000_000;
        let mut c = start_cfg();
        let three = (0..3).fold(StartMemory::default(), |m, _| snoozed(&m, 0, "2026-12-14"));
        c.start.memory = stopped(&three, "2026-12-14");
        assert_eq!(start_quiet_reason(&c, now, &at("2026-12-14", 1, 17, 59)), Some("stopped"));
        assert_eq!(
            start_quiet_reason(&c, now, &at("2026-12-15", 2, 9, 0)),
            Some("stale"),
            "yesterday's task is never offered"
        );
        c.start.today.day = "2026-12-15".into(); // the app reloaded
        assert_eq!(start_quiet_reason(&c, now, &at("2026-12-15", 2, 9, 0)), None);
        assert_eq!(effective_snoozes(&c.start.memory, "2026-12-15"), 0);
    }

    #[test]
    fn start_config_deserializes_from_the_frontend_shape() {
        let c: GuardConfig = serde_json::from_str(
            r#"{"enabled":true,"start":{"enabled":true,"workStartMin":600,"workEndMin":1200,
                "days":[1,2,3],"freshId":3,"focusLine":"x",
                "today":{"state":"proposal","rows":["a","b"],"currentId":"i1","currentTitle":"t",
                         "firstStep":"s","currentOnTimer":true,"loadedAt":5,"day":"2026-12-14"},
                "memory":{"stoppedDay":"2026-12-13","snoozedUntil":9,"snoozesInRow":2,"rowDay":"2026-12-14"}}}"#,
        )
        .unwrap();
        assert!(c.start.enabled);
        assert_eq!((c.start.work_start_min, c.start.work_end_min), (600, 1200));
        assert_eq!(c.start.days, vec![1, 2, 3]);
        assert_eq!((c.start.fresh_id, c.start.focus_line.as_str()), (3, "x"));
        assert_eq!(c.start.today.rows, vec!["a".to_string(), "b".to_string()]);
        assert_eq!(c.start.today.current_id, "i1");
        assert_eq!(c.start.today.first_step, "s");
        assert!(c.start.today.current_on_timer);
        assert_eq!((c.start.today.loaded_at, c.start.today.day.as_str()), (5, "2026-12-14"));
        assert_eq!(c.start.memory.snoozes_in_row, 2);
        assert_eq!(c.start.memory.row_day, "2026-12-14");

        let d: GuardConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(d.start, StartConfig::default());
        assert_eq!(
            (d.start.enabled, d.start.work_start_min, d.start.work_end_min, d.start.days.clone()),
            (false, 540, 1080, vec![1, 2, 3, 4, 5, 6, 7])
        );
        let v = serde_json::to_value(StartMemory { snoozes_in_row: 2, ..Default::default() }).unwrap();
        assert_eq!(v["snoozesInRow"], 2);
    }

    #[test]
    fn sleep_drops_a_pending_ask() {
        let c = start_cfg();
        let code = app("com.microsoft.VSCode", None);
        let mut m = Machine::default();
        assert_eq!(asked(&run_start(&mut m, &c, &code, 0, 600_000)), 1);
        assert!(m.asking());
        // Lid closed inside the freshness wait: the wall clock jumped, the monotonic one did not.
        let out = m.step_at(&c, Mode::Start, Some(&code), 602_000, 602_000 + 3_600_000);
        assert_eq!(asked(&out), 0);
        assert!(!m.asking());
        assert!(m.nudge().is_none());
        // Nothing asks or opens until 600 s of Front steps after the wake.
        let off = 3_600_000;
        let out = run_start_at(&mut m, &c, &code, 604_000, 1_200_000, off);
        assert_eq!(asked(&out), 0);
        assert!(m.nudge().is_none() && !m.asking());
        assert_eq!(asked(&run_start_at(&mut m, &c, &code, 1_202_000, 1_202_000, off)), 1);
    }

    /// Config whose snooze runs out at 1_202_000 (pressed at 602_000).
    fn snoozed_cfg() -> GuardConfig {
        let mut c = start_cfg();
        c.start.memory = snoozed(&StartMemory::default(), 602_000, "2026-12-14");
        assert_eq!(c.start.memory.snoozed_until, 1_202_000);
        c
    }

    /// Nudge shown at 600_000, answered at 602_000 with a snooze, then quiet (Idle mode)
    /// through `until` (ms, inclusive). Returns the actions of the quiet steps.
    fn snooze_quiet_until(m: &mut Machine, c: &GuardConfig, until: u64) -> Vec<Action> {
        let code = app("com.microsoft.VSCode", None);
        assert_eq!(asked(&run_start(m, &start_cfg(), &code, 0, 600_000)), 1);
        assert!(m.open_start(0).is_some());
        m.resolve();
        let mut out = Vec::new();
        let mut t = 602_000;
        while t <= until {
            out.extend(m.step_at(c, Mode::Idle, None, t, t));
            t += 2000;
        }
        out
    }

    #[test]
    fn a_snooze_running_out_asks_at_once() {
        let c = snoozed_cfg();
        let mut m = Machine::default();
        let code = app("com.microsoft.VSCode", None);
        assert!(snooze_quiet_until(&mut m, &c, 1_200_000).is_empty());
        // The snooze runs out: the very first Front step in Start asks, exactly once.
        assert_eq!(asked(&run_start(&mut m, &c, &code, 1_202_000, 1_202_000)), 1);
        assert!(m.asking());
        assert_eq!(asked(&run_start(&mut m, &c, &code, 1_204_000, 1_800_000)), 0);
    }

    #[test]
    fn a_snooze_running_out_during_a_call_waits() {
        let c = snoozed_cfg();
        let mut m = Machine::default();
        let code = app("com.microsoft.VSCode", None);
        assert!(snooze_quiet_until(&mut m, &c, 1_200_000).is_empty());
        // In a call at and after the snooze runs out, for 5 minutes.
        let out = run_start(&mut m, &c, &Sample::Meeting, 1_202_000, 1_502_000);
        assert_eq!(asked(&out), 0);
        // Then Front: the count restarts from the last Meeting step.
        assert_eq!(asked(&run_start(&mut m, &c, &code, 1_504_000, 2_100_000)), 0);
        assert_eq!(asked(&run_start(&mut m, &c, &code, 2_102_000, 2_102_000)), 1);
    }

    #[test]
    fn a_snooze_running_out_while_locked_or_after_sleep_counts_from_zero() {
        let code = app("com.microsoft.VSCode", None);
        let c = snoozed_cfg();
        let mut m = Machine::default();
        snooze_quiet_until(&mut m, &c, 1_200_000);
        assert_eq!(asked(&run_start(&mut m, &c, &Sample::Away, 1_202_000, 1_300_000)), 0);
        assert_eq!(asked(&run_start(&mut m, &c, &code, 1_302_000, 1_898_000)), 0);
        assert_eq!(asked(&run_start(&mut m, &c, &code, 1_900_000, 1_900_000)), 1);

        // The Mac slept through the end of the snooze.
        let mut m = Machine::default();
        snooze_quiet_until(&mut m, &c, 1_200_000);
        let off = 3_600_000;
        assert_eq!(asked(&m.step_at(&c, Mode::Start, Some(&code), 1_202_000, 1_202_000 + off)), 0);
        assert_eq!(asked(&run_start_at(&mut m, &c, &code, 1_204_000, 1_800_000, off)), 0);
        assert_eq!(asked(&run_start_at(&mut m, &c, &code, 1_802_000, 1_802_000, off)), 1);
    }

    #[test]
    fn other_ways_into_start_still_count_from_zero() {
        // A timer that stopped after the snooze had already run out is not a snooze ending.
        let c = snoozed_cfg();
        let code = app("com.microsoft.VSCode", None);
        let mut m = Machine::default();
        snooze_quiet_until(&mut m, &c, 1_300_000);
        // The entering step counts nothing, so the ask comes 600 s after it.
        assert_eq!(asked(&run_start(&mut m, &c, &code, 1_302_000, 1_900_000)), 0);
        assert_eq!(asked(&run_start(&mut m, &c, &code, 1_902_000, 1_902_000)), 1);
    }

    // --- start nudge: watcher integration (Inner) ---

    /// An `Inner` in Start mode with the ask raised and the nudge up (VS Code in front).
    fn up(c: GuardConfig) -> Inner {
        let mut i = Inner::default();
        i.apply_config(c.clone(), 0);
        let code = app("com.microsoft.VSCode", None);
        assert_eq!(asked(&run_start(&mut i.machine, &c, &code, 0, 600_000)), 1);
        let snoozes = effective_snoozes(&c.start.memory, &mon_10().day);
        assert!(i.machine.open_start(snoozes).is_some());
        i
    }

    /// An `Inner` whose machine asked for fresh data and whose Fresh wait is open.
    fn asking_inner(c: &GuardConfig) -> (Inner, u64) {
        let mut i = Inner::default();
        i.apply_config(c.clone(), 0);
        let code = app("com.microsoft.VSCode", None);
        assert_eq!(asked(&run_start(&mut i.machine, c, &code, 0, 600_000)), 1);
        let id = i.begin_wait(WaitFor::Fresh);
        (i, id)
    }

    fn running(c: &GuardConfig) -> GuardConfig {
        let mut r = c.clone();
        r.timer = TimerState::Running;
        r
    }

    #[test]
    fn start_payload_views() {
        let p = up(start_cfg()).payload().unwrap();
        assert_eq!(
            (p.kind.as_str(), p.view.as_deref(), p.task.as_str(), p.first_step.as_deref()),
            ("start", Some("start"), "Send the slides to Sam", Some("Open the deck and export it as PDF"))
        );
        assert!(!p.snooze_reason_required);
        assert_eq!((p.drift_count, p.reason_required, p.min_reason_chars), (0, false, MIN_REASON_CHARS));
        assert_eq!((p.label, p.app_name, p.domain), (None, None, None));
        assert!(p.rows.is_empty());

        // Today's three not confirmed: the pick view lists them, no task, no first step.
        let mut c = start_cfg();
        c.start.today.state = "proposal".into();
        let p = up(c).payload().unwrap();
        assert_eq!((p.view.as_deref(), p.task.as_str(), p.first_step), (Some("pick"), "", None));
        assert_eq!(p.rows, vec!["Send the slides to Sam", "Write the pricing page copy", "Answer Luxvps tickets"]);

        // A paused timer on the current Today task: resume. Paused on something else: start.
        let mut c = start_cfg();
        c.timer = TimerState::Paused;
        c.start.today.current_on_timer = true;
        assert_eq!(up(c.clone()).payload().unwrap().view.as_deref(), Some("resume"));
        c.start.today.current_on_timer = false;
        assert_eq!(up(c).payload().unwrap().view.as_deref(), Some("start"));

        // No first step: None, not "".
        let mut c = start_cfg();
        c.start.today.first_step = "".into();
        assert_eq!(up(c).payload().unwrap().first_step, None);

        // The Focus line wins: its text, no first step; paused means resume.
        let mut c = start_cfg();
        c.start.focus_line = "Write the DMs".into();
        let p = up(c.clone()).payload().unwrap();
        assert_eq!((p.view.as_deref(), p.task.as_str(), p.first_step), (Some("start"), "Write the DMs", None));
        c.timer = TimerState::Paused;
        assert_eq!(up(c).payload().unwrap().view.as_deref(), Some("resume"));

        // `has_task` is also true for a paused Today task: it must not hide the first step.
        let mut c = start_cfg();
        c.has_task = true;
        c.task_text = "Send the slides to Sam".into();
        c.timer = TimerState::Paused;
        c.start.today.current_on_timer = true;
        let p = up(c).payload().unwrap();
        assert_eq!(p.view.as_deref(), Some("resume"));
        assert_eq!(p.first_step.as_deref(), Some("Open the deck and export it as PDF"));

        // Two snoozes in a row today: the third needs a reason.
        let mut c = start_cfg();
        c.start.memory = StartMemory { snoozes_in_row: 2, row_day: "2026-12-14".into(), ..Default::default() };
        assert!(up(c).payload().unwrap().snooze_reason_required);
    }

    #[test]
    fn a_changed_push_refreshes_an_open_start_nudge() {
        let mut i = up(start_cfg());
        let mut c = start_cfg();
        c.start.today.current_title = "Write the pricing page copy".into();
        assert!(i.apply_config(c.clone(), 1_000).refresh_start);
        assert!(!i.apply_config(c, 2_000).refresh_start, "the same push again changes nothing");
    }

    #[test]
    fn stale_facts_poke_the_app_once_per_ten_minutes() {
        let mut i = Inner::default();
        assert!(i.take_day_poke(1_000_000));
        assert!(!i.take_day_poke(1_599_999));
        assert!(i.take_day_poke(1_600_000));
    }

    #[test]
    fn snooze_stop_and_open_answers() {
        let mut i = up(start_cfg());
        match i.answer_start("snooze", None, 1_000, &mon_10()).unwrap() {
            StartAnswer::Done { log: "start_snooze", memory: Some(m), back_bundle, to_main: false } => {
                assert_eq!((m.snoozes_in_row, m.snoozed_until), (1, 601_000));
                assert_eq!(back_bundle.as_deref(), Some("com.microsoft.VSCode"));
            }
            other => panic!("{other:?}"),
        }
        assert!(i.machine.nudge().is_none());
        assert_eq!(start_quiet_reason(&i.effective_cfg(), 1_000, &mon_10()), Some("snoozed"));

        // The third in a row needs a reason of 10 characters.
        let mut c = start_cfg();
        c.start.memory = StartMemory { snoozes_in_row: 2, row_day: "2026-12-14".into(), ..Default::default() };
        let mut i = up(c);
        assert!(i.answer_start("snooze", None, 1_000, &mon_10()).is_err());
        assert!(i.answer_start("snooze", Some("short"), 1_000, &mon_10()).is_err());
        assert!(i.machine.nudge().is_some(), "a refused answer leaves the nudge up");
        match i.answer_start("snooze", Some("customer call now"), 1_000, &mon_10()).unwrap() {
            StartAnswer::Done { log: "start_snooze", memory: Some(m), .. } => assert_eq!(m.snoozes_in_row, 3),
            other => panic!("{other:?}"),
        }

        // Stop for today: always a reason of 10 characters (9 refused, 10 accepted).
        let mut i = up(start_cfg());
        assert!(i.answer_start("stop", None, 1_000, &mon_10()).is_err());
        assert!(i.answer_start("stop", Some("123456789"), 1_000, &mon_10()).is_err());
        match i.answer_start("stop", Some("done for the day, really"), 1_000, &mon_10()).unwrap() {
            StartAnswer::Done { log: "start_stop", memory: Some(m), .. } => assert_eq!(m.stopped_day, "2026-12-14"),
            other => panic!("{other:?}"),
        }
        let mut i = up(start_cfg());
        assert!(i.answer_start("stop", Some("1234567890"), 1_000, &mon_10()).is_ok());

        // Open the app: no memory, no app to go back to, Focusbox comes forward.
        let mut i = up(start_cfg());
        assert_eq!(
            i.answer_start("open", None, 1_000, &mon_10()),
            Ok(StartAnswer::Done { log: "start_open", memory: None, back_bundle: None, to_main: true })
        );
        assert!(i.machine.nudge().is_none());

        // Wrong view, and a second answer while a wait is open.
        let mut i = up(start_cfg());
        assert!(i.answer_start("confirm", None, 0, &mon_10()).is_err(), "confirm is the pick view only");
        assert!(i.answer_start("resume", None, 0, &mon_10()).is_err(), "resume is the resume view only");
        assert!(i.answer_start("nonsense", None, 0, &mon_10()).is_err());
        assert!(matches!(i.answer_start("start", None, 0, &mon_10()), Ok(StartAnswer::Wait { .. })));
        assert!(i.answer_start("start", None, 0, &mon_10()).is_err());
        assert!(i.answer_start("snooze", None, 0, &mon_10()).is_err());
        let mut c = start_cfg();
        c.start.today.state = "proposal".into();
        assert!(up(c).answer_start("start", None, 0, &mon_10()).is_err(), "start is not the pick view");
        // No nudge at all.
        assert_eq!(Inner::default().answer_start("open", None, 0, &mon_10()), Err("no nudge is open".to_string()));
    }

    #[test]
    fn an_answer_survives_a_racing_push_and_settings_resume_wins_after() {
        let mut i = up(start_cfg());
        let Ok(StartAnswer::Done { memory: Some(m), .. }) =
            i.answer_start("stop", Some("done for the day, really"), 1_000, &mon_10())
        else {
            panic!()
        };
        i.apply_config(start_cfg(), 2_000); // raced the event
        assert_eq!(start_quiet_reason(&i.effective_cfg(), 2_000, &mon_10()), Some("stopped"));
        let mut back = start_cfg();
        back.start.memory = m;
        i.apply_config(back, 3_000); // handed over
        assert_eq!(start_quiet_reason(&i.effective_cfg(), 3_000, &mon_10()), Some("stopped"));
        i.apply_config(start_cfg(), 4_000); // Settings -> Resume
        assert_eq!(start_quiet_reason(&i.effective_cfg(), 4_000, &mon_10()), None);
    }

    #[test]
    fn a_snooze_is_capped_at_ten_minutes_from_now() {
        let mut c = start_cfg();
        c.start.memory = StartMemory { snoozed_until: u64::MAX, ..Default::default() };
        let mut i = Inner::default();
        i.apply_config(c, 5_000);
        assert_eq!(i.effective_cfg().start.memory.snoozed_until, 5_000 + START_SNOOZE_MS);
    }

    #[test]
    fn looks_right_waits_for_the_confirmed_three_then_shows_start() {
        let mut c = start_cfg();
        c.start.today.state = "proposal".into();
        let mut i = up(c.clone());
        let Ok(StartAnswer::Wait { id, what: WaitFor::Confirm }) = i.answer_start("confirm", None, 0, &mon_10()) else {
            panic!()
        };
        assert!(i.apply_config(c.clone(), 1_000).answered.is_none());
        let mut done = c.clone();
        done.start.today.state = "active".into();
        let a = i.apply_config(done, 2_000);
        assert!(!a.refresh_start, "the Confirm answer refreshes the window itself, once");
        assert_eq!(a.answered.map(|a| a.what), Some(WaitFor::Confirm));
        assert!(i.machine.nudge().is_some());
        assert_eq!(i.payload().unwrap().view.as_deref(), Some("start"));
        assert_eq!(i.expire_wait(id), None);
    }

    #[test]
    fn start_is_acknowledged_by_a_running_timer() {
        let mut i = up(start_cfg());
        let Ok(StartAnswer::Wait { what: WaitFor::Start, .. }) = i.answer_start("start", None, 0, &mon_10()) else {
            panic!()
        };
        let a = i.apply_config(running(&start_cfg()), 1_000).answered.unwrap();
        assert_eq!((a.what, a.back_bundle.as_deref()), (WaitFor::Start, Some("com.microsoft.VSCode")));
        assert_eq!(a.task, "Send the slides to Sam");
        assert!(i.machine.nudge().is_none());
        assert!(i.start_wait.is_none());
    }

    #[test]
    fn resume_is_acknowledged_by_a_running_timer() {
        let mut c = start_cfg();
        c.timer = TimerState::Paused;
        c.start.today.current_on_timer = true;
        let mut i = up(c.clone());
        let Ok(StartAnswer::Wait { what: WaitFor::Resume, .. }) = i.answer_start("resume", None, 0, &mon_10()) else {
            panic!()
        };
        assert!(i.apply_config(c.clone(), 500).answered.is_none(), "paused is not running");
        assert_eq!(i.apply_config(running(&c), 1_000).answered.map(|a| a.what), Some(WaitFor::Resume));
        assert!(i.machine.nudge().is_none());
    }

    #[test]
    fn an_unanswered_start_times_out_and_a_late_answer_is_ignored() {
        let mut i = up(start_cfg());
        let Ok(StartAnswer::Wait { id, .. }) = i.answer_start("start", None, 0, &mon_10()) else { panic!() };
        assert_eq!(i.expire_wait(id + 1), None);
        assert!(i.machine.nudge().is_some(), "another wait's timeout touches nothing");
        assert_eq!(i.expire_wait(id).map(|a| a.what), Some(WaitFor::Start));
        assert!(i.machine.nudge().is_none());
        assert!(i.apply_config(running(&start_cfg()), 9_000).answered.is_none());
        assert_eq!(i.expire_wait(id), None, "a second timeout does nothing");
    }

    #[test]
    fn fresh_data_or_a_timeout_opens_the_nudge() {
        let c = start_cfg();
        // The app answers: the nudge opens on the fresh data.
        let (mut i, id) = asking_inner(&c);
        let mut fresh = c.clone();
        fresh.start.fresh_id = id;
        assert_eq!(i.apply_config(fresh, 1_000).answered.map(|a| a.what), Some(WaitFor::Fresh));
        assert!(matches!(i.open_after_fresh(1_000, &mon_10()), Some(NudgeKind::Start { .. })));
        assert!(i.machine.nudge().is_some());

        // A lower freshId is not an answer.
        let (mut i, id) = asking_inner(&c);
        let mut old = c.clone();
        old.start.fresh_id = id - 1;
        assert!(i.apply_config(old, 1_000).answered.is_none());

        // Fresh data says nothing is due: no nudge, and a full ten minutes again.
        let (mut i, id) = asking_inner(&c);
        let mut fin = c.clone();
        fin.start.fresh_id = id;
        fin.start.today.state = "finished".into();
        assert!(i.apply_config(fin, 1_000).answered.is_some());
        assert_eq!(i.open_after_fresh(1_000, &mon_10()), None);
        assert!(!i.machine.asking());
        assert!(i.machine.nudge().is_none());

        // No answer in 5 s: the last data is shown.
        let (mut i, id) = asking_inner(&c);
        assert_eq!(i.expire_wait(id).map(|a| a.what), Some(WaitFor::Fresh));
        assert!(matches!(i.open_after_fresh(5_000, &mon_10()), Some(NudgeKind::Start { .. })));
    }

    #[test]
    fn a_stale_ask_never_opens_a_nudge() {
        let c = start_cfg();
        // The ask went away (a call, the screen locked) while the answer was on its way.
        let (mut i, id) = asking_inner(&c);
        let out = i.machine.step_at(&c, Mode::Start, Some(&Sample::Meeting), 602_000, 602_000);
        assert!(!i.machine.asking() && out.is_empty());
        let mut fresh = c.clone();
        fresh.start.fresh_id = id;
        assert!(i.apply_config(fresh, 1_000).answered.is_some());
        assert_eq!(i.open_after_fresh(1_000, &mon_10()), None);
        assert!(i.machine.nudge().is_none());
        // Same for the timeout.
        let (mut i, id) = asking_inner(&c);
        i.machine.drop_ask();
        assert!(i.expire_wait(id).is_some());
        assert_eq!(i.open_after_fresh(5_000, &mon_10()), None);
    }

    #[test]
    fn an_answer_that_comes_after_a_sleep_does_not_open_the_nudge() {
        let c = start_cfg();
        let (mut i, id) = asking_inner(&c);
        let asked_at = i.fresh_asked_at;
        let mut fresh = c.clone();
        fresh.start.fresh_id = id;
        i.apply_config(fresh, asked_at + 3_600_000);
        // The reply (or the timeout) beat the watcher's first tick after the lid opened.
        assert_eq!(i.open_after_fresh(asked_at + 3_600_000, &mon_10()), None);
        assert!(!i.machine.asking());
        // Without a sleep, the same reply opens it.
        let (mut i, _) = asking_inner(&c);
        let asked_at = i.fresh_asked_at;
        assert!(i.open_after_fresh(asked_at + 1_000, &mon_10()).is_some());
    }

    #[test]
    fn the_timeout_tells_waiting_from_expired_from_slept() {
        assert_eq!(answer_timeout(1_000, 1_000), AnswerTimeout::Waiting);
        assert_eq!(answer_timeout(1_000, 5_999), AnswerTimeout::Waiting);
        assert_eq!(answer_timeout(1_000, 6_000), AnswerTimeout::Expired);
        assert_eq!(answer_timeout(1_000, 1_000 + 5_000 + SLEPT_AFTER_MS - 1), AnswerTimeout::Expired);
        assert_eq!(answer_timeout(1_000, 1_000 + 5_000 + SLEPT_AFTER_MS), AnswerTimeout::Slept);
        assert_eq!(answer_timeout(1_000, 3_601_000), AnswerTimeout::Slept);
        assert_eq!(answer_timeout(5_000, 1_000), AnswerTimeout::Waiting, "a clock set back is not a timeout");
    }

    #[test]
    fn the_poll_cap_ends_a_wait_the_wall_clock_cannot() {
        assert_eq!(MAX_ANSWER_POLLS, 80, "(5 s + 15 s) / 250 ms");
        assert_eq!(poll_cap_verdict(0), AnswerTimeout::Waiting);
        assert_eq!(poll_cap_verdict(MAX_ANSWER_POLLS - 1), AnswerTimeout::Waiting);
        assert_eq!(poll_cap_verdict(MAX_ANSWER_POLLS), AnswerTimeout::Expired);
        assert_eq!(poll_cap_verdict(MAX_ANSWER_POLLS + 1), AnswerTimeout::Expired);
        // An expired verdict is a plain expiry for every kind of wait, never a Fresh cancel.
        for what in [WaitFor::Fresh, WaitFor::Confirm, WaitFor::Start, WaitFor::Resume] {
            assert_eq!(timeout_action(what, poll_cap_verdict(MAX_ANSWER_POLLS)), TimeoutAction::Expire);
        }
    }

    #[test]
    fn pausing_closes_a_start_nudge_and_drops_its_wait() {
        let mut i = up(start_cfg());
        i.answer_start("start", None, 0, &mon_10()).unwrap();
        let mut p = start_cfg();
        p.paused_until = 10_000_000;
        let a = i.apply_config(p, 1_000);
        assert!(a.closed_nudge && a.closed_start);
        assert!(i.machine.nudge().is_none());
        assert!(i.start_wait.is_none());
        // No wait open: the pause closes it, and a closed nudge has nothing to refresh.
        let mut i = up(start_cfg());
        let mut p = start_cfg();
        p.paused_until = 10_000_000;
        let a = i.apply_config(p, 1_000);
        assert!(a.closed_start && !a.refresh_start);
        // A drift nudge closed by a pause is not a start nudge.
        let mut i = Inner::default();
        let c = cfg();
        i.apply_config(c.clone(), 0);
        run(&mut i.machine, &c, &app("com.google.Chrome", Some("youtube.com")), 0, 30_000);
        let mut p = c.clone();
        p.paused_until = 1_000_000;
        let a = i.apply_config(p, 1_000);
        assert!(a.closed_nudge && !a.closed_start);
    }

    #[test]
    fn a_started_timer_resets_the_snoozes_in_a_row() {
        let mut c = start_cfg();
        c.start.memory = StartMemory { snoozes_in_row: 2, row_day: "2026-12-14".into(), ..Default::default() };
        let mut i = Inner::default();
        i.apply_config(c.clone(), 0);
        c.timer = TimerState::Running;
        assert_eq!(i.apply_config(c.clone(), 1_000).memory_changed.map(|m| m.snoozes_in_row), Some(0));
        assert_eq!(i.effective_cfg().start.memory.snoozes_in_row, 0);
        // Not announced again while the app has not echoed it back.
        assert_eq!(i.apply_config(c.clone(), 2_000).memory_changed, None);
        // The echo hands over; later pushes follow the app again.
        c.start.memory.snoozes_in_row = 0;
        assert_eq!(i.apply_config(c, 3_000).memory_changed, None);
        assert!(!i.memory_pending);
    }

    #[test]
    fn a_transient_push_during_a_wait_changes_nothing_until_it_ends() {
        let mut c = start_cfg();
        c.start.today.state = "proposal".into();
        let mut i = up(c.clone());
        let Ok(StartAnswer::Wait { .. }) = i.answer_start("confirm", None, 0, &mon_10()) else { panic!() };
        // The app reloads: for a moment Today looks empty. The nudge must not close.
        let mut blank = c.clone();
        blank.start.today.state = "empty".into();
        blank.start.today.rows = vec![];
        let a = i.apply_config(blank.clone(), 1_000);
        assert!(a.answered.is_none() && !a.refresh_start);
        assert_eq!(start_quiet_reason(&i.effective_cfg(), 1_000, &mon_10()), None);
        assert_eq!(i.payload().unwrap().view.as_deref(), Some("pick"));
        // The real answer lands.
        let mut done = c.clone();
        done.start.today.state = "active".into();
        assert_eq!(i.apply_config(done.clone(), 2_000).answered.map(|a| a.what), Some(WaitFor::Confirm));
        assert_eq!(i.payload().unwrap().view.as_deref(), Some("start"));

        // A wait that times out adopts the latest data that was sent meanwhile.
        let mut i = up(start_cfg());
        let Ok(StartAnswer::Wait { id, .. }) = i.answer_start("start", None, 0, &mon_10()) else { panic!() };
        let mut blank = start_cfg();
        blank.start.today.state = "empty".into();
        i.apply_config(blank, 1_000);
        assert_eq!(start_quiet_reason(&i.effective_cfg(), 1_000, &mon_10()), None);
        assert!(i.expire_wait(id).is_some());
        assert_eq!(start_quiet_reason(&i.effective_cfg(), 2_000, &mon_10()), Some("nothing"));
    }

    #[test]
    fn a_wait_does_not_outlive_its_nudge() {
        let c = start_cfg();
        let mut i = up(c.clone());
        i.answer_start("start", None, 0, &mon_10()).unwrap();
        // The screen locks: the machine closes the nudge and logs why.
        let out = i.machine.step_at(&c, Mode::Start, Some(&Sample::Away), 602_000, 602_000);
        assert!(closed_with(&out, "locked"));
        i.reap_wait();
        assert!(i.start_wait.is_none(), "no show_main and no no_answer five seconds later");
        // A Fresh wait goes once the ask is gone, and stays while it is pending.
        let (mut i, _) = asking_inner(&c);
        i.reap_wait();
        assert!(i.start_wait.is_some());
        i.machine.drop_ask();
        i.reap_wait();
        assert!(i.start_wait.is_none());
    }

    #[test]
    fn a_tick_derives_mode_and_quiet_reason_from_one_config() {
        // The mode and the quiet reason come from one config and one clock reading.
        let (cfg_now, mode, quiet) = up(start_cfg()).tick_mode(1_000, &mon_10());
        assert_eq!((mode, quiet), (Mode::Start, None));
        assert_eq!(cfg_now.start.memory, StartMemory::default());
        let mut c = start_cfg();
        c.timer = TimerState::Running;
        c.has_task = true;
        let (_, mode, quiet) = up_idle(c).tick_mode(1_000, &mon_10());
        assert_eq!((mode, quiet), (Mode::Guard, Some("timer")));
    }

    /// An `Inner` with a config applied and nothing else.
    fn up_idle(c: GuardConfig) -> Inner {
        let mut i = Inner::default();
        i.apply_config(c, 0);
        i
    }

    #[test]
    fn config_start_object_deserializes_from_the_frontend_shape() {
        let c: GuardConfig = serde_json::from_str(
            r#"{"enabled":true,"timer":"idle","start":{
                "enabled":true,"workStartMin":480,"workEndMin":1020,"days":[1,3,5],
                "today":{"state":"proposal","rows":["a","b","c"],"currentId":"t9","currentTitle":"Do it",
                         "firstStep":"Open it","currentOnTimer":true,"loadedAt":1765700000000,"day":"2026-12-14"},
                "memory":{"stoppedDay":"2026-12-13","snoozedUntil":1765700600000,"snoozesInRow":2,"rowDay":"2026-12-14"},
                "freshId":7,"focusLine":"Write the DMs"}}"#,
        )
        .unwrap();
        let s = &c.start;
        assert!(s.enabled);
        assert_eq!((s.work_start_min, s.work_end_min), (480, 1020));
        assert_eq!(s.days, vec![1, 3, 5]);
        assert_eq!(s.today.state, "proposal");
        assert_eq!(s.today.rows, vec!["a", "b", "c"]);
        assert_eq!((s.today.current_id.as_str(), s.today.current_title.as_str()), ("t9", "Do it"));
        assert_eq!(s.today.first_step, "Open it");
        assert!(s.today.current_on_timer);
        assert_eq!((s.today.loaded_at, s.today.day.as_str()), (1_765_700_000_000, "2026-12-14"));
        assert_eq!(
            s.memory,
            StartMemory {
                stopped_day: "2026-12-13".into(),
                snoozed_until: 1_765_700_600_000,
                snoozes_in_row: 2,
                row_day: "2026-12-14".into()
            }
        );
        assert_eq!((s.fresh_id, s.focus_line.as_str()), (7, "Write the DMs"));
        // And the memory goes back to the app in camelCase.
        let v = serde_json::to_value(&s.memory).unwrap();
        assert_eq!(v["stoppedDay"], "2026-12-13");
        assert_eq!(v["snoozedUntil"], 1_765_700_600_000u64);
        assert_eq!(v["snoozesInRow"], 2);
        assert_eq!(v["rowDay"], "2026-12-14");
        // An old frontend sends no `start` at all: the switch is off and nothing changes.
        let old: GuardConfig = serde_json::from_str(r#"{"enabled":true,"hasTask":true}"#).unwrap();
        assert_eq!(old.start, StartConfig::default());
        assert_eq!(start_quiet_reason(&old, 1_000, &mon_10()), Some("off"));
    }

    #[test]
    fn pushed_start_text_is_clipped() {
        let mut c = start_cfg();
        let long = "x".repeat(MAX_TEXT_CHARS + 50);
        c.start.today.rows = vec![long.clone()];
        c.start.today.current_title = long.clone();
        c.start.today.first_step = long.clone();
        c.start.focus_line = long;
        let mut i = Inner::default();
        i.apply_config(c, 0);
        let s = i.effective_cfg().start;
        for t in [&s.today.rows[0], &s.today.current_title, &s.today.first_step, &s.focus_line] {
            assert_eq!(t.chars().count(), MAX_TEXT_CHARS);
        }
    }

    #[test]
    fn start_log_entries_use_the_existing_format() {
        let (state, path) = state_logging_to_tmp("start");
        state.log_start("start_shown", "Send the slides", Some("start"), None, Some(42));
        state.log_start("start_snooze", "Send the slides", None, Some("customer call now"), Some(600));
        let got = read_log_since(&path, 0);
        assert_eq!(got.len(), 2);
        assert_eq!((got[0].kind.as_str(), got[0].text.as_deref(), got[0].secs), ("start_shown", Some("start"), Some(42)));
        assert_eq!((got[1].reason.as_deref(), got[1].secs), (Some("customer call now"), Some(600)));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_local_time_is_plausible() {
        let l = platform::local_now();
        assert_eq!(l.day.len(), 10, "{l:?}");
        assert!((1..=7).contains(&l.weekday) && l.minute < 1440, "{l:?}");
        assert!(matches!(platform::sample_light(180), Sample::Front(_) | Sample::Away));
    }

    #[test]
    fn a_sleep_cancels_only_a_fresh_wait() {
        use AnswerTimeout::*;
        for what in [WaitFor::Confirm, WaitFor::Start, WaitFor::Resume] {
            assert_eq!(timeout_action(what, Slept), TimeoutAction::Expire, "{what:?}");
            assert_eq!(timeout_action(what, Expired), TimeoutAction::Expire);
            assert_eq!(timeout_action(what, Waiting), TimeoutAction::Keep);
        }
        assert_eq!(timeout_action(WaitFor::Fresh, Slept), TimeoutAction::CancelFresh);
        assert_eq!(timeout_action(WaitFor::Fresh, Expired), TimeoutAction::Expire);
        // After the expiry of a slept Start wait, the queued answer finds no wait and no nudge.
        let mut i = up(start_cfg());
        let Ok(StartAnswer::Wait { id, .. }) = i.answer_start("start", None, 0, &mon_10()) else { panic!() };
        assert!(i.expire_wait(id).is_some());
        let a = i.apply_config(running(&start_cfg()), 9_000);
        assert!(a.answered.is_none() && !a.refresh_start && !a.closed_start);
    }
}
