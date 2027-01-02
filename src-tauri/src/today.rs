//! Today view: the network side of "Up next", the Ask bar and the day calendar.
//!
//! The webview never talks to Todoist, Anthropic or Google: its CSP has no such origin and
//! `npm run check:csp` fails the build if the bundle names one. Every call goes through a
//! command here, and no secret ever crosses back into JS. Secrets live in the OS credential
//! store (macOS Keychain), never in localStorage, the sync blob, logs or git:
//! - the Todoist token: the same item the focus guard uses (todoist.rs owns it);
//! - the Claude API key: `com.mathiass.focusbox.anthropic` / `api-key`;
//! - Google: one item `com.mathiass.focusbox.google` / `oauth` holding the refresh token,
//!   the account's email (shown in Settings) and a "Google signed you out" flag, as JSON.
//!   The OAuth client itself (a "Desktop app" client, whose secret Google treats as
//!   non-confidential) is built in at compile time from FOCUSBOX_GOOGLE_CLIENT_ID /
//!   FOCUSBOX_GOOGLE_CLIENT_SECRET: from `src-tauri/.env.google` in dev (gitignored, read by
//!   build.rs) and from GitHub Actions secrets in release builds. Without them the build
//!   simply has no Google sign-in.
//!
//! Every item is read lazily, on the first command that needs it, and cached for the run.
//! With the Today view switched off the frontend calls none of these commands, so the app
//! makes no Keychain read and no network call for this feature.
//!
//! Writes, all only on the user's tap: close a Todoist task (Done, after its undo window,
//! so Undo never needs a write), add subtasks ("Add as subtasks"), and create or delete a
//! Google Calendar event (calendar_edit.rs). Google is asked for two permissions and nothing
//! wider: calendar.calendarlist.readonly (which calendars there are) and calendar.events
//! (reading events, and those writes). Connections made up to 0.2.67 hold calendar.readonly
//! instead of the first; they keep working until the user connects again.
//! `GoogleBundle.scope` records what was granted, and `canEdit` in the status follows it.

#[path = "calendar_edit.rs"]
pub mod calendar_edit;
#[path = "icloud.rs"]
pub mod icloud;
#[path = "ics.rs"]
mod ics;

use std::io::{Read, Write as _};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Runtime, State};
use tauri_plugin_http::reqwest;

use crate::todoist::Todoist;

const TODOIST_TASKS: &str = "https://api.todoist.com/api/v1/tasks";
const TODOIST_PROJECTS: &str = "https://api.todoist.com/api/v1/projects";
const ANTHROPIC_MESSAGES: &str = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_MODELS: &str = "https://api.anthropic.com/v1/models?limit=1";
const ANTHROPIC_VERSION: &str = "2026-10-21";
const GOOGLE_AUTH: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN: &str = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE: &str = "https://oauth2.googleapis.com/revoke";
const GOOGLE_CAL: &str = "https://www.googleapis.com/calendar/v3";
const GOOGLE_SCOPE_LIST: &str = "https://www.googleapis.com/auth/calendar.calendarlist.readonly";
const GOOGLE_SCOPE_EVENTS: &str = "https://www.googleapis.com/auth/calendar.events";

const CLAUDE_SERVICE: &str = "com.mathiass.focusbox.anthropic";
const CLAUDE_USER: &str = "api-key";
const GOOGLE_SERVICE: &str = "com.mathiass.focusbox.google";
const GOOGLE_USER: &str = "oauth";

/// Haiku is the default; Sonnet is the "smarter" choice in Settings. Nothing else is sent.
const HAIKU: &str = "claude-haiku-5-5";
const SONNET: &str = "claude-sonnet-5-6";
const MODELS: &[&str] = &[HAIKU, SONNET];
const MAX_PROMPT_CHARS: usize = 60_000;
// Thinking is on by default on both models and counts against max_tokens, so leave room.
const MAX_OUTPUT_TOKENS: u32 = 16_000;
const MAX_TASK_PAGES: usize = 25;
const OAUTH_WAIT: Duration = Duration::from_secs(300);

// The OAuth client, baked in at build time (never committed). build.rs passes the two
// variables through from the environment or from src-tauri/.env.google.
const BUILTIN_CLIENT_ID: Option<&str> = option_env!("FOCUSBOX_GOOGLE_CLIENT_ID");
const BUILTIN_CLIENT_SECRET: Option<&str> = option_env!("FOCUSBOX_GOOGLE_CLIENT_SECRET");

/// The build's OAuth client, or None when either half is missing or blank (an unset GitHub
/// secret arrives as an empty string). Pure, so the "not set up" case is tested directly.
pub fn builtin_client(id: Option<&str>, secret: Option<&str>) -> Option<(String, String)> {
    let id = id.map(str::trim).filter(|s| !s.is_empty())?;
    let secret = secret.map(str::trim).filter(|s| !s.is_empty())?;
    Some((id.to_string(), secret.to_string()))
}

// ---------------------------------------------------------------------------------------
// Credential store
// ---------------------------------------------------------------------------------------

#[cfg(all(any(target_os = "macos", target_os = "windows"), not(test)))]
mod vault {
    fn entry(service: &str, user: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(service, user).map_err(|e| e.to_string())
    }
    pub fn get(service: &str, user: &str) -> Result<Option<String>, String> {
        match entry(service, user)?.get_password() {
            Ok(t) => Ok(Some(t)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }
    pub fn set(service: &str, user: &str, value: &str) -> Result<(), String> {
        entry(service, user)?.set_password(value).map_err(|e| e.to_string())
    }
    pub fn clear(service: &str, user: &str) -> Result<(), String> {
        match entry(service, user)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

#[cfg(all(not(any(target_os = "macos", target_os = "windows")), not(test)))]
mod vault {
    pub fn get(_s: &str, _u: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    pub fn set(_s: &str, _u: &str, _v: &str) -> Result<(), String> {
        Err("no credential store on this platform".into())
    }
    pub fn clear(_s: &str, _u: &str) -> Result<(), String> {
        Ok(())
    }
}

/// Tests never touch the real Keychain: an in-memory store stands in for it.
#[cfg(test)]
mod vault {
    use std::collections::HashMap;
    use std::sync::Mutex;
    static STORE: Mutex<Option<HashMap<(String, String), String>>> = Mutex::new(None);
    fn with<T>(f: impl FnOnce(&mut HashMap<(String, String), String>) -> T) -> T {
        let mut g = STORE.lock().unwrap_or_else(|e| e.into_inner());
        f(g.get_or_insert_with(HashMap::new))
    }
    pub fn get(s: &str, u: &str) -> Result<Option<String>, String> {
        Ok(with(|m| m.get(&(s.to_string(), u.to_string())).cloned()))
    }
    pub fn set(s: &str, u: &str, v: &str) -> Result<(), String> {
        with(|m| m.insert((s.to_string(), u.to_string()), v.to_string()));
        Ok(())
    }
    pub fn clear(s: &str, u: &str) -> Result<(), String> {
        with(|m| m.remove(&(s.to_string(), u.to_string())));
        Ok(())
    }
}

/// What the Google Keychain item holds. Items written by earlier builds also carried a
/// pasted client id and secret; serde skips those fields now.
#[derive(Clone, Default, Serialize, Deserialize, PartialEq, Debug)]
pub struct GoogleBundle {
    #[serde(default)]
    pub refresh_token: String,
    /// The account, for "Connected as …". From the primary calendar's id in the calendar
    /// list, so no permission for the user's profile is needed. Empty when unknown.
    #[serde(default)]
    pub email: String,
    /// Google refused the refresh token (revoked, or expired in testing mode): Settings and
    /// the calendar show Reconnect instead of Connect. Cleared by Connect and Disconnect.
    #[serde(default)]
    pub needs_reconnect: bool,
    /// The scopes Google said it granted at the last Connect (space separated). Empty for
    /// bundles saved before editing existed: those can read but not edit until reconnected.
    #[serde(default)]
    pub scope: String,
}

/// Did the user grant the right to create and delete events? Google's token response lists
/// the granted scopes, which can be fewer than the ones asked for. The full calendar scope
/// also covers events.
pub fn scope_allows_edit(scope: &str) -> bool {
    scope
        .split_whitespace()
        .any(|s| s == GOOGLE_SCOPE_EVENTS || s == "https://www.googleapis.com/auth/calendar")
}

/// The scopes a sign-in gave, or None when one the app needs is missing: Google's consent
/// screen has a tick box for each, and without both no event can be shown. Google may leave
/// the field out when it granted exactly what was asked (RFC 6749, 5.1).
pub fn granted_scopes(token_reply: &Value) -> Option<String> {
    let asked = format!("{GOOGLE_SCOPE_LIST} {GOOGLE_SCOPE_EVENTS}");
    let got = token_reply.get("scope").and_then(Value::as_str).filter(|s| !s.trim().is_empty()).unwrap_or(&asked);
    let has = |want: &str| got.split_whitespace().any(|s| s == want);
    (has(GOOGLE_SCOPE_LIST) && has(GOOGLE_SCOPE_EVENTS)).then(|| got.to_string())
}

/// "unavailable": this build has no OAuth client · "disconnected" · "connected" ·
/// "reconnect": Google signed Focusbox out and the user has to sign in again.
pub fn google_state(has_client: bool, b: &GoogleBundle) -> &'static str {
    if !has_client {
        "unavailable"
    } else if !b.refresh_token.is_empty() {
        "connected"
    } else if b.needs_reconnect {
        "reconnect"
    } else {
        "disconnected"
    }
}

/// Only something shaped like an address is shown as the account.
fn looks_like_email(s: &str) -> bool {
    let s = s.trim();
    s.len() <= 254 && s.contains('@') && !s.starts_with('@') && !s.ends_with('@') && !s.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// A once-per-run cache of one credential-store item. `None` = not read yet.
struct Cached<T: Clone>(Mutex<Option<T>>);

impl<T: Clone> Default for Cached<T> {
    fn default() -> Self {
        Cached(Mutex::new(None))
    }
}

impl<T: Clone> Cached<T> {
    fn peek(&self) -> Option<T> {
        self.0.lock().ok().and_then(|g| g.clone())
    }
    fn put(&self, v: T) {
        if let Ok(mut g) = self.0.lock() {
            *g = Some(v);
        }
    }
}

pub struct Today {
    /// Todoist and Google: short calls.
    client: reqwest::Client,
    /// Claude: a ranking or an answer can take a while (thinking included).
    slow: reqwest::Client,
    claude_key: Cached<Option<String>>,
    google: Cached<GoogleBundle>,
    /// The build's OAuth client (None: Google sign-in isn't set up in this build).
    google_client: Option<(String, String)>,
    /// Google's token endpoint and Calendar API base. Fields, not constants, so the tests
    /// can point them at a local server.
    token_url: String,
    cal_url: String,
    /// Google access token and when it stops being usable.
    access: Mutex<Option<(String, Instant)>>,
    /// Bumped by every Connect. A sign-in still waiting from an earlier Connect sees the
    /// change and gives up, so closing the consent tab never blocks a retry.
    oauth_gen: AtomicU64,
    keychain_gate: Mutex<()>,
    /// iCloud calendar (icloud.rs): the account, where its calendars are, the server to start at
    /// (a field for the tests), and a client that follows no redirects.
    icloud: Cached<icloud::ICloudBundle>,
    icloud_home: Mutex<Option<icloud::Home>>,
    /// One change of the saved account at a time, and a count of the times it was forgotten.
    icloud_gate: tauri::async_runtime::Mutex<()>,
    icloud_gen: AtomicU64,
    icloud_url: String,
    dav: reqwest::Client,
}

impl Default for Today {
    fn default() -> Self {
        Today {
            client: reqwest::Client::builder().timeout(Duration::from_secs(15)).build().unwrap_or_default(),
            slow: reqwest::Client::builder().timeout(Duration::from_secs(120)).build().unwrap_or_default(),
            claude_key: Cached::default(),
            google: Cached::default(),
            google_client: builtin_client(BUILTIN_CLIENT_ID, BUILTIN_CLIENT_SECRET),
            token_url: GOOGLE_TOKEN.to_string(),
            cal_url: GOOGLE_CAL.to_string(),
            access: Mutex::new(None),
            oauth_gen: AtomicU64::new(0),
            keychain_gate: Mutex::new(()),
            icloud: Cached::default(),
            icloud_home: Mutex::new(None),
            icloud_gate: tauri::async_runtime::Mutex::new(()),
            icloud_gen: AtomicU64::new(0),
            icloud_url: icloud::ROOT.to_string(),
            dav: reqwest::Client::builder()
                .timeout(Duration::from_secs(12))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap_or_default(),
        }
    }
}

impl Today {
    /// The short-call HTTP client (Todoist and Google), for todoist_tasks.rs.
    pub(crate) fn http(&self) -> &reqwest::Client {
        &self.client
    }

    async fn claude_key(self: &Arc<Self>) -> Result<Option<String>, String> {
        if let Some(k) = self.claude_key.peek() {
            return Ok(k);
        }
        let me = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let _gate = me.keychain_gate.lock().map_err(|e| e.to_string())?;
            if let Some(k) = me.claude_key.peek() {
                return Ok(k);
            }
            let k = vault::get(CLAUDE_SERVICE, CLAUDE_USER)?;
            me.claude_key.put(k.clone());
            Ok(k)
        })
        .await
        .map_err(|e| e.to_string())?
    }

    async fn google(self: &Arc<Self>) -> Result<GoogleBundle, String> {
        if let Some(b) = self.google.peek() {
            return Ok(b);
        }
        let me = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let _gate = me.keychain_gate.lock().map_err(|e| e.to_string())?;
            if let Some(b) = me.google.peek() {
                return Ok(b);
            }
            let b = match vault::get(GOOGLE_SERVICE, GOOGLE_USER)? {
                Some(raw) => serde_json::from_str(&raw).unwrap_or_default(),
                None => GoogleBundle::default(),
            };
            me.google.put(b.clone());
            Ok(b)
        })
        .await
        .map_err(|e| e.to_string())?
    }

    async fn save_google(self: &Arc<Self>, b: GoogleBundle) -> Result<(), String> {
        let raw = serde_json::to_string(&b).map_err(|e| e.to_string())?;
        let empty = b == GoogleBundle::default();
        tauri::async_runtime::spawn_blocking(move || {
            if empty {
                vault::clear(GOOGLE_SERVICE, GOOGLE_USER)
            } else {
                vault::set(GOOGLE_SERVICE, GOOGLE_USER, &raw)
            }
        })
        .await
        .map_err(|e| e.to_string())??;
        self.google.put(b);
        self.forget_access();
        Ok(())
    }

    fn forget_access(&self) {
        if let Ok(mut a) = self.access.lock() {
            *a = None;
        }
    }

    fn remember_access(&self, token: &str, expires_in: u64) {
        if let Ok(mut slot) = self.access.lock() {
            *slot = Some((token.to_string(), Instant::now() + Duration::from_secs(expires_in.saturating_sub(60))));
        }
    }

    /// Google's state and the account email, for Settings and the calendar column.
    #[cfg(test)]
    async fn google_status(self: &Arc<Self>) -> (String, Option<String>) {
        let (state, email, _) = self.google_status_full().await;
        (state, email)
    }

    /// Like `google_status`, plus whether editing is allowed.
    async fn google_status_full(self: &Arc<Self>) -> (String, Option<String>, bool) {
        let b = self.google().await.unwrap_or_default();
        let state = google_state(self.google_client.is_some(), &b);
        let email = (state == "connected" && looks_like_email(&b.email)).then(|| b.email.clone());
        let can_edit = state == "connected" && scope_allows_edit(&b.scope);
        (state.to_string(), email, can_edit)
    }
}

/// Map an HTTP status to the short error code the frontend shows a message for.
pub(crate) fn status_error(status: u16) -> String {
    match status {
        401 | 403 => "auth".into(),
        429 => "rate_limited".into(),
        500..=599 => "offline".into(),
        s => format!("http_{s}"),
    }
}

pub(crate) fn net_error(e: reqwest::Error) -> String {
    if e.is_timeout() {
        "timeout".into()
    } else {
        "offline".into()
    }
}

/// Todoist ids are short alphanumeric strings. Anything else never reaches a URL.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub(crate) fn valid_request_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

// ---------------------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TodayStatus {
    pub todoist: bool,
    /// The credential store couldn't be read, so `todoist: false` doesn't mean there is no key.
    pub todoist_unread: bool,
    pub claude: bool,
    /// See `google_state`: "unavailable", "disconnected", "connected" or "reconnect".
    pub google: String,
    /// The connected account, when known.
    pub google_email: Option<String>,
    /// Google is connected with the right to create and delete events. False until the
    /// user reconnects after the upgrade from read-only.
    pub can_edit: bool,
    /// "disconnected", "connected" or "reconnect" (Apple refused the saved password).
    pub icloud: String,
    pub icloud_email: Option<String>,
}

#[tauri::command]
pub async fn today_status(td: State<'_, Arc<Todoist>>, t: State<'_, Arc<Today>>) -> Result<TodayStatus, String> {
    let t = t.inner().clone();
    let key = td.inner().look_for_key().await;
    let claude = t.claude_key().await.unwrap_or(None).is_some();
    let (google, google_email, can_edit) = t.google_status_full().await;
    let (icloud, icloud_email) = icloud::status(&t).await;
    Ok(TodayStatus {
        todoist: key == Some(true),
        todoist_unread: key.is_none(),
        claude,
        google,
        google_email,
        can_edit,
        icloud,
        icloud_email,
    })
}

// ---------------------------------------------------------------------------------------
// Todoist
// ---------------------------------------------------------------------------------------

/// One task as the frontend ranks it (todayRank.ts `TodayTask`).
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TaskOut {
    pub id: String,
    pub content: String,
    pub project: String,
    pub priority: u8,
    pub due: Option<String>,
    pub deadline: Option<String>,
    pub labels: Vec<String>,
    pub minutes: Option<u32>,
    pub parent_id: Option<String>,
}

/// "2026-12-11T15:00:00Z" or "2026-12-11" -> "2026-12-11".
fn day_of(v: &Value) -> Option<String> {
    let s = v.get("date")?.as_str()?;
    let d: String = s.chars().take(10).collect();
    (d.len() == 10).then_some(d)
}

/// Turn one page of Todoist's `results` into tasks. Pure, so it's unit-tested.
pub fn parse_tasks(results: &[Value], projects: &std::collections::HashMap<String, String>) -> Vec<TaskOut> {
    results
        .iter()
        .filter_map(|t| {
            if t.get("checked").and_then(Value::as_bool) == Some(true)
                || t.get("is_deleted").and_then(Value::as_bool) == Some(true)
            {
                return None;
            }
            let id = t.get("id")?.as_str()?.to_string();
            let content = t.get("content")?.as_str()?.to_string();
            let project_id = t.get("project_id").and_then(Value::as_str).unwrap_or("");
            let minutes = t.get("duration").filter(|d| !d.is_null()).and_then(|d| {
                let amount = d.get("amount")?.as_u64()? as u32;
                match d.get("unit")?.as_str()? {
                    "minute" => Some(amount),
                    "day" => Some(amount.saturating_mul(8 * 60)),
                    _ => None,
                }
            });
            Some(TaskOut {
                id,
                content,
                project: projects.get(project_id).cloned().unwrap_or_default(),
                priority: t.get("priority").and_then(Value::as_u64).unwrap_or(1).clamp(1, 4) as u8,
                due: t.get("due").filter(|d| !d.is_null()).and_then(day_of),
                deadline: t.get("deadline").filter(|d| !d.is_null()).and_then(day_of),
                labels: t
                    .get("labels")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(|l| l.as_str().map(String::from)).collect())
                    .unwrap_or_default(),
                minutes,
                parent_id: t.get("parent_id").and_then(Value::as_str).map(String::from),
            })
        })
        .collect()
}

/// "no_token": there is no key. "status": it couldn't be read, so nobody is told to add one.
pub(crate) async fn todoist_token(td: &Arc<Todoist>) -> Result<String, String> {
    match td.token_async().await {
        Some(token) => Ok(token),
        None if td.has_key().is_none() => Err("status".into()),
        None => Err("no_token".into()),
    }
}

pub(crate) async fn get_paged(client: &reqwest::Client, token: &str, base: &str) -> Result<Vec<Value>, String> {
    let mut out = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..MAX_TASK_PAGES {
        let mut url = url::Url::parse(base).map_err(|e| e.to_string())?;
        url.query_pairs_mut().append_pair("limit", "200");
        if let Some(c) = &cursor {
            url.query_pairs_mut().append_pair("cursor", c);
        }
        let r = client.get(url).bearer_auth(token).send().await.map_err(net_error)?;
        if !r.status().is_success() {
            return Err(status_error(r.status().as_u16()));
        }
        let body: Value = serde_json::from_str(&r.text().await.map_err(net_error)?).map_err(|_| "bad_response")?;
        if let Some(items) = body.get("results").and_then(Value::as_array) {
            out.extend(items.iter().cloned());
        }
        cursor = body.get("next_cursor").and_then(Value::as_str).map(String::from);
        if cursor.is_none() {
            break;
        }
    }
    Ok(out)
}

/// Every active task in every project. Read-only.
#[tauri::command]
pub async fn today_tasks(td: State<'_, Arc<Todoist>>, t: State<'_, Arc<Today>>) -> Result<Vec<TaskOut>, String> {
    let token = todoist_token(td.inner()).await?;
    let client = &t.client;
    let projects = get_paged(client, &token, TODOIST_PROJECTS).await?;
    let names = projects
        .iter()
        .filter_map(|p| Some((p.get("id")?.as_str()?.to_string(), p.get("name")?.as_str()?.to_string())))
        .collect();
    let tasks = get_paged(client, &token, TODOIST_TASKS).await?;
    Ok(parse_tasks(&tasks, &names))
}

pub(crate) async fn todoist_post(t: &Today, token: &str, url: &str, request_id: &str, body: Option<Value>) -> Result<Value, String> {
    let mut req = t.client.post(url).bearer_auth(token).header("X-Request-Id", request_id);
    if let Some(b) = body {
        req = req.header("Content-Type", "application/json").body(b.to_string());
    }
    let r = req.send().await.map_err(net_error)?;
    if !r.status().is_success() {
        return Err(status_error(r.status().as_u16()));
    }
    let text = r.text().await.unwrap_or_default();
    Ok(serde_json::from_str(&text).unwrap_or(Value::Null))
}

/// Done: close the task in Todoist. Called from the Done button (after its undo window) and
/// when a Today's 3 step is ticked in the notes, with a request id per change so a retry
/// can't close a recurring task twice.
#[tauri::command]
pub async fn today_close_task(
    td: State<'_, Arc<Todoist>>,
    t: State<'_, Arc<Today>>,
    id: String,
    request_id: String,
) -> Result<(), String> {
    if !valid_id(&id) || !valid_request_id(&request_id) {
        return Err("bad_request".into());
    }
    let token = todoist_token(td.inner()).await?;
    todoist_post(&t, &token, &format!("{TODOIST_TASKS}/{id}/close"), &request_id, None).await.map(|_| ())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtaskIn {
    pub content: String,
    pub minutes: Option<u32>,
    pub request_id: String,
}

/// The id of a task Todoist just created, from the POST reply. None when the reply has no
/// usable id (the task still exists, so the caller counts it as created).
pub(crate) fn created_id(reply: &Value) -> Option<String> {
    reply.get("id").and_then(Value::as_str).filter(|id| valid_id(id)).map(String::from)
}

/// "Add as subtasks" and Today's 3 steps: one Todoist task per step under `parent_id`.
/// Returns one entry per task created, in order: its Todoist id, or None if Todoist's reply
/// had none. Stops at the first failure, so the list length says how far it got.
#[tauri::command]
pub async fn today_add_subtasks(
    td: State<'_, Arc<Todoist>>,
    t: State<'_, Arc<Today>>,
    parent_id: String,
    items: Vec<SubtaskIn>,
) -> Result<Vec<Option<String>>, String> {
    if !valid_id(&parent_id) || items.is_empty() || items.len() > 10 {
        return Err("bad_request".into());
    }
    for it in &items {
        let len = it.content.trim().chars().count();
        if len == 0 || len > 500 || !valid_request_id(&it.request_id) {
            return Err("bad_request".into());
        }
    }
    let token = todoist_token(td.inner()).await?;
    let mut added = Vec::new();
    for it in items {
        let mut body = json!({ "content": it.content.trim(), "parent_id": parent_id });
        if let Some(m) = it.minutes.filter(|m| (1..=600).contains(m)) {
            body["duration"] = json!(m);
            body["duration_unit"] = json!("minute");
        }
        match todoist_post(&t, &token, TODOIST_TASKS, &it.request_id, Some(body)).await {
            Ok(reply) => added.push(created_id(&reply)),
            Err(e) => return if added.is_empty() { Err(e) } else { Ok(added) },
        }
    }
    Ok(added)
}

/// Untick a step in the notes: reopen the Todoist subtask that was completed. The caller
/// supplies the request id and reuses it when it retries the same change.
#[tauri::command]
pub async fn today_reopen_task(
    td: State<'_, Arc<Todoist>>,
    t: State<'_, Arc<Today>>,
    id: String,
    request_id: String,
) -> Result<(), String> {
    if !valid_id(&id) || !valid_request_id(&request_id) {
        return Err("bad_request".into());
    }
    let token = todoist_token(td.inner()).await?;
    todoist_post(&t, &token, &format!("{TODOIST_TASKS}/{id}/reopen"), &request_id, None).await.map(|_| ())
}

// ---------------------------------------------------------------------------------------
// Claude
// ---------------------------------------------------------------------------------------

/// Check the key against Anthropic, then store it. Same outcomes as the Todoist key:
/// "ok", "invalid" (refused, not saved) or "offline" (couldn't check, saved anyway).
#[tauri::command]
pub async fn claude_set_key(t: State<'_, Arc<Today>>, key: String) -> Result<String, String> {
    let key = key.trim().to_string();
    if key.is_empty() || key.len() > 300 || key.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Ok("invalid".into());
    }
    let res = t
        .client
        .get(ANTHROPIC_MODELS)
        .header("x-api-key", &key)
        .header("anthropic-version", ANTHROPIC_VERSION)
        .send()
        .await;
    let outcome = match res {
        Ok(r) if r.status().is_success() => "ok",
        Ok(r) if matches!(r.status().as_u16(), 401 | 403) => return Ok("invalid".into()),
        _ => "offline",
    };
    let to_store = key.clone();
    tauri::async_runtime::spawn_blocking(move || vault::set(CLAUDE_SERVICE, CLAUDE_USER, &to_store))
        .await
        .map_err(|e| e.to_string())??;
    t.claude_key.put(Some(key));
    Ok(outcome.into())
}

#[tauri::command]
pub async fn claude_clear_key(t: State<'_, Arc<Today>>) -> Result<(), String> {
    clear_claude_key(t.inner()).await
}

pub(crate) async fn clear_claude_key(t: &Arc<Today>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| vault::clear(CLAUDE_SERVICE, CLAUDE_USER))
        .await
        .map_err(|e| e.to_string())??;
    t.claude_key.put(None);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeReply {
    pub text: String,
    pub stop_reason: String,
}

/// The request body for one Messages call. Pure, so the shape is unit-tested.
pub fn claude_body(model: &str, system: &str, user: &str, schema: Option<&Value>, max_tokens: u32) -> Value {
    let mut output_config = json!({ "effort": "low" });
    if let Some(s) = schema {
        output_config["format"] = json!({ "type": "json_schema", "schema": s });
    }
    let mut body = json!({
        "model": model,
        "max_tokens": max_tokens.clamp(256, MAX_OUTPUT_TOKENS),
        "system": system,
        "messages": [{ "role": "user", "content": user }],
        "output_config": output_config,
    });
    if model == SONNET {
        // On a policy decline, let the API retry on the model it picks for that category.
        body["fallbacks"] = json!("default");
    }
    body
}

/// The last `text` block of a Messages response: a thinking block may come first, and so may the
/// start of an answer that another model finished.
pub fn reply_text(resp: &Value) -> (String, String) {
    let stop = resp.get("stop_reason").and_then(Value::as_str).unwrap_or("").to_string();
    let text = resp
        .get("content")
        .and_then(Value::as_array)
        .and_then(|blocks| {
            blocks
                .iter()
                .rev()
                .find(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                .and_then(|b| b.get("text").and_then(Value::as_str))
        })
        .unwrap_or("")
        .to_string();
    (text, stop)
}

/// What the frontend gets. An answer that never fitted the schema (Sonnet 5.6 says so) can be cut off
/// halfway, so it counts as no answer at all.
pub fn usable_reply(resp: &Value) -> Result<ClaudeReply, String> {
    let (text, stop_reason) = reply_text(resp);
    if stop_reason == "schema_enforcement_failed" {
        return Err("bad_response".into());
    }
    Ok(ClaudeReply { text, stop_reason })
}

/// One Claude call. The frontend builds the prompt (todayAi.ts) and parses the answer;
/// this adds the key, keeps the model to the two allowed ones and caps the size.
#[tauri::command]
pub async fn claude_complete(
    t: State<'_, Arc<Today>>,
    model: String,
    system: String,
    user: String,
    schema: Option<Value>,
    max_tokens: Option<u32>,
) -> Result<ClaudeReply, String> {
    if !MODELS.contains(&model.as_str()) || system.len() + user.len() > MAX_PROMPT_CHARS || user.trim().is_empty() {
        return Err("bad_request".into());
    }
    let t = t.inner().clone();
    let key = t.claude_key().await?.ok_or("no_key")?;
    let body = claude_body(&model, &system, &user, schema.as_ref(), max_tokens.unwrap_or(8_000));
    let mut req = t
        .slow
        .post(ANTHROPIC_MESSAGES)
        .header("x-api-key", key)
        .header("anthropic-version", ANTHROPIC_VERSION)
        .header("content-type", "application/json");
    if model == SONNET {
        req = req.header("anthropic-beta", "server-side-fallback-2026-07-01");
    }
    let r = req.body(body.to_string()).send().await.map_err(net_error)?;
    let status = r.status().as_u16();
    let text = r.text().await.map_err(net_error)?;
    if !(200..300).contains(&status) {
        // Log the API's own error type (never the key or the prompt) so a request that is
        // permanently malformed isn't hidden forever behind the local fallback.
        let kind = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| v.pointer("/error/type").and_then(Value::as_str).map(String::from))
            .unwrap_or_default();
        eprintln!("Focusbox: Claude call failed: HTTP {status} {kind}");
        return Err(if status == 400 { format!("bad_request:{kind}") } else { status_error(status) });
    }
    let v: Value = serde_json::from_str(&text).map_err(|_| "bad_response")?;
    usable_reply(&v)
}

// ---------------------------------------------------------------------------------------
// Google Calendar (read-only)
// ---------------------------------------------------------------------------------------

/// PKCE: a verifier of 96 hex chars (three v4 UUIDs, 366 random bits) and its S256 challenge.
pub fn pkce_pair() -> (String, String) {
    use base64::Engine as _;
    use sha2::Digest as _;
    let verifier: String = (0..3).map(|_| uuid::Uuid::new_v4().simple().to_string()).collect();
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(verifier.as_bytes()));
    (verifier, challenge)
}

pub fn auth_url(client_id: &str, redirect: &str, challenge: &str, state: &str) -> String {
    let mut u = url::Url::parse(GOOGLE_AUTH).expect("constant url");
    u.query_pairs_mut()
        .append_pair("client_id", client_id)
        .append_pair("redirect_uri", redirect)
        .append_pair("response_type", "code")
        // No include_granted_scopes: it would add the wider permission older versions asked for.
        .append_pair("scope", &format!("{GOOGLE_SCOPE_LIST} {GOOGLE_SCOPE_EVENTS}"))
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("state", state)
        .append_pair("access_type", "offline")
        .append_pair("prompt", "consent");
    u.into()
}

/// What came back on the loopback redirect.
#[derive(Debug, PartialEq)]
pub enum Callback {
    Code(String),
    Denied,
    /// Not the redirect (a favicon request, a wrong state): keep waiting.
    Ignore,
}

/// Parse the request line "GET /?code=…&state=… HTTP/1.1". Pure, so it's unit-tested.
pub fn parse_callback(request_line: &str, expected_state: &str) -> Callback {
    let path = request_line.split_whitespace().nth(1).unwrap_or("");
    let Ok(u) = url::Url::parse(&format!("http://127.0.0.1{path}")) else {
        return Callback::Ignore;
    };
    if u.path() != "/" {
        return Callback::Ignore;
    }
    let mut code = None;
    let mut state = None;
    let mut error = false;
    for (k, v) in u.query_pairs() {
        match &*k {
            "code" => code = Some(v.into_owned()),
            "state" => state = Some(v.into_owned()),
            "error" => error = true,
            _ => {}
        }
    }
    if state.as_deref() != Some(expected_state) {
        return Callback::Ignore;
    }
    match (code, error) {
        (_, true) => Callback::Denied,
        (Some(c), false) if !c.is_empty() => Callback::Code(c),
        _ => Callback::Ignore,
    }
}

fn respond(mut s: &TcpStream, status: &str, text: &str) {
    let body = format!(
        "<!doctype html><meta charset=utf-8><title>Focusbox</title><body style=\"font-family:-apple-system,sans-serif;padding:40px\"><p>{text}</p></body>"
    );
    let _ = write!(
        s,
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
}

/// Blocking: wait (up to OAUTH_WAIT) for the browser to hit the loopback redirect, or
/// until `current()` says a newer Connect replaced this one.
fn wait_for_code(listener: TcpListener, state: &str, current: impl Fn() -> bool) -> Result<String, String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + OAUTH_WAIT;
    while Instant::now() < deadline {
        if !current() {
            return Err("cancelled".into());
        }
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                // The request can arrive in pieces: read until the first line is complete.
                let mut req: Vec<u8> = Vec::new();
                let mut buf = [0u8; 2048];
                while !req.windows(2).any(|w| w == b"\r\n") && req.len() < 8192 {
                    match stream.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => req.extend_from_slice(&buf[..n]),
                    }
                }
                let req = String::from_utf8_lossy(&req);
                let line = req.lines().next().unwrap_or("");
                match parse_callback(line, state) {
                    Callback::Code(c) => {
                        respond(&stream, "200 OK", "Google Calendar is connected. You can close this tab and go back to Focusbox.");
                        return Ok(c);
                    }
                    Callback::Denied => {
                        respond(&stream, "200 OK", "Focusbox was not given access. You can close this tab.");
                        return Err("denied".into());
                    }
                    Callback::Ignore => respond(&stream, "404 Not Found", "Not found."),
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(150)),
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("timeout".into())
}

fn form(pairs: &[(&str, &str)]) -> String {
    let mut s = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in pairs {
        s.append_pair(k, v);
    }
    s.finish()
}

/// POST to Google's token endpoint. `invalid_grant` comes back as its own error: for a
/// refresh it means Google no longer honours the token (revoked, or the 7-day limit of an
/// app in testing mode), so the caller asks the user to reconnect.
async fn token_call(t: &Today, body: String) -> Result<Value, String> {
    let r = t
        .client
        .post(&t.token_url)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .map_err(net_error)?;
    let status = r.status().as_u16();
    let v: Value = serde_json::from_str(&r.text().await.map_err(net_error)?).unwrap_or(Value::Null);
    if (200..300).contains(&status) {
        return Ok(v);
    }
    if v.get("error").and_then(Value::as_str) == Some("invalid_grant") {
        return Err("invalid_grant".into());
    }
    Err(status_error(status))
}

/// The account's address: the primary calendar's id is the signed-in email. Best effort.
async fn primary_email(t: &Today, access: &str) -> Option<String> {
    let r = t.client.get(format!("{}/users/me/calendarList/primary", t.cal_url)).bearer_auth(access).send().await.ok()?;
    if !r.status().is_success() {
        return None;
    }
    let v: Value = serde_json::from_str(&r.text().await.ok()?).ok()?;
    let id = v.get("id").and_then(Value::as_str)?;
    looks_like_email(id).then(|| id.trim().to_string())
}

/// Connect: open Google's sign-in in the browser and wait for the loopback redirect.
/// Returns "ok", "denied", "partial" (a permission was left unticked: nothing is saved),
/// "timeout", "cancelled" (a newer Connect took over) or "no_client" (this build has no
/// Google sign-in).
#[tauri::command]
pub async fn google_connect<R: Runtime>(app: AppHandle<R>, t: State<'_, Arc<Today>>) -> Result<String, String> {
    use tauri_plugin_opener::OpenerExt;
    let t = t.inner().clone();
    let mut bundle = t.google().await?;
    let Some((client_id, client_secret)) = t.google_client.clone() else {
        return Ok("no_client".into());
    };
    let my_gen = t.oauth_gen.fetch_add(1, Ordering::SeqCst) + 1;

    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect = format!("http://127.0.0.1:{port}");
    let (verifier, challenge) = pkce_pair();
    let state = uuid::Uuid::new_v4().simple().to_string();
    app.opener()
        .open_url(auth_url(&client_id, &redirect, &challenge, &state), None::<&str>)
        .map_err(|e| e.to_string())?;
    let st = state.clone();
    let tw = t.clone();
    let code = match tauri::async_runtime::spawn_blocking(move || {
        wait_for_code(listener, &st, || tw.oauth_gen.load(Ordering::SeqCst) == my_gen)
    })
    .await
    .map_err(|e| e.to_string())?
    {
        Ok(c) => c,
        Err(e) if e == "denied" || e == "timeout" || e == "cancelled" => return Ok(e),
        Err(e) => return Err(e),
    };
    let v = token_call(
        &t,
        form(&[
            ("code", &code),
            ("client_id", &client_id),
            ("client_secret", &client_secret),
            ("redirect_uri", &redirect),
            ("grant_type", "authorization_code"),
            ("code_verifier", &verifier),
        ]),
    )
    .await?;
    // Kept on purpose: `access_type=offline` + `prompt=consent` in the auth URL make Google
    // send a refresh token on every sign-in, including a reconnect.
    let refresh = v.get("refresh_token").and_then(Value::as_str).ok_or("bad_response")?;
    let access = v.get("access_token").and_then(Value::as_str).unwrap_or("").to_string();
    let Some(scope) = granted_scopes(&v) else {
        // Hand the half permission back, but not over a working connection: Google revokes
        // for the whole app, so that one would stop too.
        if bundle.refresh_token.is_empty() {
            revoke(&t, refresh).await;
        }
        return Ok("partial".into());
    };
    bundle.refresh_token = refresh.to_string();
    bundle.needs_reconnect = false;
    bundle.scope = scope;
    bundle.email = if access.is_empty() { String::new() } else { primary_email(&t, &access).await.unwrap_or_default() };
    t.save_google(bundle).await?;
    if !access.is_empty() {
        t.remember_access(&access, v.get("expires_in").and_then(Value::as_u64).unwrap_or(3600));
    }
    Ok("ok".into())
}

/// Disconnect: revoke the token at Google (best effort) and forget it and the account.
#[tauri::command]
pub async fn google_disconnect(t: State<'_, Arc<Today>>) -> Result<(), String> {
    disconnect_google(t.inner()).await
}

pub(crate) async fn disconnect_google(t: &Arc<Today>) -> Result<(), String> {
    let b = t.google().await?;
    if !b.refresh_token.is_empty() {
        revoke(t, &b.refresh_token).await;
    }
    t.save_google(GoogleBundle::default()).await
}

/// Take the permission back at Google. Best effort: offline, the token is only forgotten here.
async fn revoke(t: &Today, refresh_token: &str) {
    let _ = t
        .client
        .post(GOOGLE_REVOKE)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(form(&[("token", refresh_token)]))
        .send()
        .await;
}

/// A usable access token, refreshed silently from the stored refresh token when the cached
/// one has run out. Only Google refusing the refresh token itself (`invalid_grant`) signs
/// the user out ("reconnect"); being offline or a Google outage keeps the connection.
async fn access_token(t: &Arc<Today>) -> Result<String, String> {
    if let Ok(slot) = t.access.lock() {
        if let Some((a, until)) = &*slot {
            if Instant::now() < *until {
                return Ok(a.clone());
            }
        }
    }
    let Some((id, secret)) = t.google_client.clone() else {
        return Err("not_connected".into());
    };
    let mut b = t.google().await?;
    if b.refresh_token.is_empty() {
        return Err(if b.needs_reconnect { "reconnect" } else { "not_connected" }.into());
    }
    let v = match token_call(
        t,
        form(&[
            ("client_id", &id),
            ("client_secret", &secret),
            ("refresh_token", &b.refresh_token),
            ("grant_type", "refresh_token"),
        ]),
    )
    .await
    {
        Ok(v) => v,
        Err(e) if e == "invalid_grant" => {
            b.refresh_token.clear();
            b.needs_reconnect = true;
            t.save_google(b).await?;
            return Err("reconnect".into());
        }
        Err(e) => return Err(e),
    };
    let a = v.get("access_token").and_then(Value::as_str).ok_or("bad_response")?.to_string();
    t.remember_access(&a, v.get("expires_in").and_then(Value::as_u64).unwrap_or(3600));
    Ok(a)
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EventOut {
    pub id: String,
    /// Exact Google version, including the quotes needed by If-Match.
    pub etag: String,
    pub title: String,
    /// RFC 3339 for timed events, "YYYY-MM-DD" for all-day ones.
    pub start: String,
    pub end: String,
    pub all_day: bool,
    /// False for events shown as "Free" in Google (transparency "transparent"): the Up
    /// next block may be placed over them.
    pub busy: bool,
    /// Google's own "Focus time" event: time set aside for tasks, whatever its title.
    pub focus_time: bool,
    /// Index of the calendar in the list, for a stable tint.
    pub calendar: usize,
    /// The calendar's id and name, whether the user can edit it (accessRole owner or
    /// writer), and the event's own details for the card.
    pub calendar_id: String,
    pub calendar_name: String,
    pub can_edit: bool,
    pub html_link: String,
    pub location: String,
    pub location_truncated: bool,
    /// As Google sends it (it may hold HTML): the webview turns it into plain text.
    pub description: String,
    pub description_truncated: bool,
    /// People other than the user on an event the user runs: deleting it emails them a
    /// cancellation. Zero for rooms, and for an invitation from someone else (deleting that
    /// only removes it from this calendar).
    pub guests: usize,
    /// The event's time is the user's to change (see `can_move`); the calendar must be
    /// editable too (`can_edit`).
    pub can_move: bool,
    /// A writable, versioned occurrence whose details can be saved from the card.
    pub can_update: bool,
}

/// Longest description kept, so a huge invite can't bloat every refresh.
const MAX_DESCRIPTION_CHARS: usize = 2000;
const MAX_LOCATION_CHARS: usize = 300;
const MAX_CALENDAR_NAME_CHARS: usize = 100;

fn count_guests(e: &Value) -> usize {
    // `organizer.self` is false when the event lives on someone else's calendar.
    if e.get("organizer").and_then(|o| o.get("self")).and_then(Value::as_bool) == Some(false) {
        return 0;
    }
    e.get("attendees").and_then(Value::as_array).map_or(0, |a| {
        a.iter()
            .filter(|p| {
                p.get("self").and_then(Value::as_bool) != Some(true) && p.get("resource").and_then(Value::as_bool) != Some(true)
            })
            .count()
    })
}

/// A card action must never target a whole series or rely on a partial guest list.
fn safe_occurrence(e: &Value) -> bool {
    e.get("recurrence").is_none()
        && e.get("attendeesOmitted").is_none_or(|v| v == false)
        && e.get("attendees").is_none_or(|v| v.as_array().is_some_and(|list| {
            list.iter().all(Value::is_object)
                && (list.is_empty() || e.get("organizer").is_some_and(Value::is_object))
        }))
}

/// Whether the event's time is the user's to change: not someone else's invitation (Google
/// leaves `organizer.self` out unless it is true, and leaves `organizer` out of some plain
/// events), not locked, and not a kind whose times Google sets itself.
pub fn can_move(e: &Value) -> bool {
    let theirs = e.get("organizer").is_some_and(|o| o.get("self").and_then(Value::as_bool) != Some(true));
    let fixed = matches!(e.get("eventType").and_then(Value::as_str), Some("fromGmail" | "birthday" | "workingLocation"));
    safe_occurrence(e) && !theirs && !fixed && e.get("locked").and_then(Value::as_bool) != Some(true)
}

fn exceeds_limit(value: Option<&str>, limit: usize) -> bool {
    value.is_some_and(|s| s.chars().nth(limit).is_some())
}

fn capped(v: Option<&str>, max: usize) -> String {
    v.unwrap_or("").chars().take(max).collect()
}

/// Events of one calendar page, minus cancelled ones and ones the user declined.
pub fn parse_events(items: &[Value], calendar: usize, editable: bool, has_scope: bool) -> Vec<EventOut> {
    items
        .iter()
        .filter_map(|e| {
            if e.get("status").and_then(Value::as_str) == Some("cancelled") {
                return None;
            }
            let declined = e.get("attendees").and_then(Value::as_array).is_some_and(|a| {
                a.iter().any(|p| {
                    p.get("self").and_then(Value::as_bool) == Some(true)
                        && p.get("responseStatus").and_then(Value::as_str) == Some("declined")
                })
            });
            if declined {
                return None;
            }
            let when = |k: &str| -> Option<(String, bool)> {
                let o = e.get(k)?;
                if let Some(dt) = o.get("dateTime").and_then(Value::as_str) {
                    Some((dt.to_string(), false))
                } else {
                    o.get("date").and_then(Value::as_str).map(|d| (d.to_string(), true))
                }
            };
            let (start, all_day) = when("start")?;
            let (end, _) = when("end")?;
            let location = e.get("location").and_then(Value::as_str);
            let description = e.get("description").and_then(Value::as_str);
            Some(EventOut {
                etag: e.get("etag").and_then(Value::as_str).unwrap_or("").to_string(),
                id: e.get("id").and_then(Value::as_str).unwrap_or("").to_string(),
                title: e.get("summary").and_then(Value::as_str).unwrap_or("(busy)").to_string(),
                start,
                end,
                all_day,
                busy: e.get("transparency").and_then(Value::as_str) != Some("transparent"),
                focus_time: e.get("eventType").and_then(Value::as_str) == Some("focusTime"),
                calendar,
                calendar_id: String::new(),
                calendar_name: String::new(),
                can_edit: editable && safe_occurrence(e),
                can_update: editable && has_scope && calendar_edit::editable_span(e).is_some(),
                html_link: capped(e.get("htmlLink").and_then(Value::as_str), 1000),
                location: capped(location, MAX_LOCATION_CHARS),
                location_truncated: exceeds_limit(location, MAX_LOCATION_CHARS),
                description: capped(description, MAX_DESCRIPTION_CHARS),
                description_truncated: exceeds_limit(description, MAX_DESCRIPTION_CHARS),
                guests: count_guests(e),
                can_move: can_move(e),
            })
        })
        .collect()
}

/// What `parse_events`, `can_move` and `count_guests` read, and nothing more. An invitation can
/// carry extra properties under names its sender chose; asked like this, Google leaves them out.
const EVENT_FIELDS: &str = "items(id,etag,status,summary,start,end,endTimeUnspecified,recurrence,attendeesOmitted,transparency,eventType,locked,htmlLink,location,description,\
    organizer(email,self),attendees(email,self,resource,responseStatus))";

/// The day's events, and the names of the calendars that could not be read this time, so the
/// app can say that something is missing.
#[derive(Serialize, Debug, PartialEq)]
pub struct DayEvents {
    pub events: Vec<EventOut>,
    pub unread: Vec<String>,
}

fn valid_time(s: &str) -> bool {
    s.len() <= 40 && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | ':' | '.' | '+'))
}

/// Today's events from every calendar shown in Google Calendar (not only the primary one).
/// `time_min` / `time_max` are RFC 3339. Errors: "not_connected", "reconnect", "offline".
#[tauri::command]
pub async fn google_events(t: State<'_, Arc<Today>>, time_min: String, time_max: String) -> Result<DayEvents, String> {
    events_for(t.inner(), &time_min, &time_max).await
}

/// The calendars the day grid reads: the primary one and the ones ticked in Google Calendar,
/// the first 10 in Google's order. The "New events go to" list must come from the same set,
/// or a created event would not show.
pub fn shown_calendars(list: &Value) -> Vec<&Value> {
    list.get("items")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter(|c| {
                    c.get("primary").and_then(Value::as_bool) == Some(true)
                        || c.get("selected").and_then(Value::as_bool) == Some(true)
                })
                .filter(|c| c.get("id").and_then(Value::as_str).is_some())
                .take(10)
                .collect()
        })
        .unwrap_or_default()
}

/// Whether the user can edit the calendar (accessRole owner or writer).
pub fn is_editable(c: &Value) -> bool {
    matches!(c.get("accessRole").and_then(Value::as_str), Some("owner" | "writer"))
}

pub async fn events_for(t: &Arc<Today>, time_min: &str, time_max: &str) -> Result<DayEvents, String> {
    if !valid_time(time_min) || !valid_time(time_max) {
        return Err("bad_request".into());
    }
    let mut list = url::Url::parse(&format!("{}/users/me/calendarList", t.cal_url)).map_err(|e| e.to_string())?;
    list.query_pairs_mut().append_pair("minAccessRole", "reader").append_pair("maxResults", "50");

    // A cached access token Google stopped accepting early (revoked mid-session, clock
    // skew): drop it and refresh once. If the refresh itself is refused, that's "reconnect".
    let mut token = access_token(t).await?;
    let mut r = t.client.get(list.clone()).bearer_auth(&token).send().await.map_err(net_error)?;
    if r.status().as_u16() == 401 {
        t.forget_access();
        token = access_token(t).await?;
        r = t.client.get(list).bearer_auth(&token).send().await.map_err(net_error)?;
    }
    if !r.status().is_success() {
        return Err(status_error(r.status().as_u16()));
    }
    let get = |url: url::Url| t.client.get(url).bearer_auth(&token).send();
    let cals: Value = serde_json::from_str(&r.text().await.map_err(net_error)?).map_err(|_| "bad_response")?;

    // Fill in the account email if Connect couldn't (the primary calendar's id is the email).
    if let Some(primary) = cals.get("items").and_then(Value::as_array).and_then(|a| {
        a.iter().find(|c| c.get("primary").and_then(Value::as_bool) == Some(true)).and_then(|c| c.get("id")).and_then(Value::as_str)
    }) {
        if let Ok(mut b) = t.google().await {
            if b.email != primary && looks_like_email(primary) && !b.refresh_token.is_empty() {
                b.email = primary.trim().to_string();
                let keep = t.access.lock().ok().and_then(|g| g.clone());
                if t.save_google(b).await.is_ok() {
                    if let (Some(slot), Ok(mut g)) = (keep, t.access.lock()) {
                        *g = Some(slot);
                    }
                }
            }
        }
    }

    let ids: Vec<(String, String, bool)> = shown_calendars(&cals)
        .into_iter()
        .filter_map(|c| {
            let id = c.get("id").and_then(Value::as_str)?.to_string();
            let name = ["summaryOverride", "summary"]
                .iter()
                .find_map(|k| c.get(*k).and_then(Value::as_str).filter(|s| !s.is_empty()))
                .unwrap_or("")
                .to_string();
            Some((id, name, is_editable(c)))
        })
        .collect();

    let has_scope = t.google.peek().is_some_and(|b| !b.refresh_token.is_empty() && scope_allows_edit(&b.scope));
    let mut day = DayEvents { events: Vec::new(), unread: Vec::new() };
    for (i, (id, name, editable)) in ids.iter().enumerate() {
        let mut u = url::Url::parse(&t.cal_url).map_err(|e| e.to_string())?;
        u.path_segments_mut().map_err(|_| "bad_url")?.extend(["calendars", id, "events"]);
        u.query_pairs_mut()
            .append_pair("timeMin", time_min)
            .append_pair("timeMax", time_max)
            .append_pair("singleEvents", "true")
            .append_pair("orderBy", "startTime")
            .append_pair("maxResults", "100");
        let mut some = u.clone();
        some.query_pairs_mut().append_pair("fields", EVENT_FIELDS);
        let mut r = get(some).await.map_err(net_error)?;
        if r.status().as_u16() == 400 {
            // Google answers a field list it doesn't accept with 400: ask for whole events.
            r = get(u).await.map_err(net_error)?;
        }
        let read = r.status().is_success();
        let v: Option<Value> = if read { serde_json::from_str(&r.text().await.map_err(net_error)?).ok() } else { None };
        let Some(v) = v else {
            // One unreadable calendar shouldn't hide the others, but the app says so.
            day.unread.push(capped(Some(name), MAX_CALENDAR_NAME_CHARS));
            continue;
        };
        if let Some(items) = v.get("items").and_then(Value::as_array) {
            let writable = *editable && calendar_edit::valid_calendar_id(id);
            for mut e in parse_events(items, i, writable, has_scope) {
                e.calendar_id = id.clone();
                e.calendar_name = name.clone();
                day.events.push(e);
            }
        }
    }
    Ok(day)
}

/// A saved Claude key and a Google sign-in. No refresh token, so nothing is sent to Google.
#[cfg(test)]
pub(crate) fn set_test_keys(t: &Today, claude: &str) {
    let google = GoogleBundle { email: "person@example.com".into(), needs_reconnect: true, ..Default::default() };
    vault::set(CLAUDE_SERVICE, CLAUDE_USER, claude).unwrap();
    t.claude_key.put(Some(claude.into()));
    t.google.put(google);
}

/// The Claude key, the same in memory and in the store, and whether a Google account is known.
/// (Other tests write the shared test store's Google item, so that one is not looked at.)
#[cfg(test)]
pub(crate) async fn test_keys(t: &Arc<Today>) -> (Option<String>, bool) {
    let claude = t.claude_key().await.unwrap();
    assert_eq!(claude, vault::get(CLAUDE_SERVICE, CLAUDE_USER).unwrap());
    (claude, t.google().await.unwrap() != GoogleBundle::default())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn tasks_parse_with_project_names_and_skip_closed() {
        let projects = HashMap::from([("p1".to_string(), "Work".to_string())]);
        let raw = json!([
            { "id": "a1", "content": "Write report", "project_id": "p1", "priority": 4,
              "due": { "date": "2026-12-10T15:00:00Z" }, "deadline": { "date": "2026-12-12" },
              "labels": ["x"], "duration": { "amount": 25, "unit": "minute" }, "parent_id": null },
            { "id": "a2", "content": "Done one", "project_id": "p1", "checked": true },
            { "id": "a3", "content": "No extras", "project_id": "zz", "due": null, "deadline": null, "duration": null }
        ]);
        let out = parse_tasks(raw.as_array().unwrap(), &projects);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].project, "Work");
        assert_eq!(out[0].priority, 4);
        assert_eq!(out[0].due.as_deref(), Some("2026-12-10"));
        assert_eq!(out[0].deadline.as_deref(), Some("2026-12-12"));
        assert_eq!(out[0].minutes, Some(25));
        assert_eq!(out[1].project, "");
        assert_eq!(out[1].priority, 1);
        assert_eq!(out[1].due, None);
    }

    #[test]
    fn ids_that_could_escape_a_url_are_refused() {
        assert!(valid_id("6Jf8VQXxpwv56VQ7"));
        assert!(!valid_id(""));
        assert!(!valid_id("../projects"));
        assert!(!valid_id("a/b"));
        assert!(!valid_id("a?b"));
        assert!(valid_request_id(&uuid::Uuid::new_v4().to_string()));
        assert!(!valid_request_id("not a uuid"));
    }

    #[test]
    fn created_subtask_id_is_read_from_the_reply() {
        assert_eq!(created_id(&json!({ "id": "6Jf8VQXxpwv56VQ7", "content": "x" })).as_deref(), Some("6Jf8VQXxpwv56VQ7"));
        assert_eq!(created_id(&json!({ "content": "x" })), None);
        assert_eq!(created_id(&json!({ "id": "../projects" })), None);
        assert_eq!(created_id(&json!({ "id": 12 })), None);
        assert_eq!(created_id(&Value::Null), None);
    }

    #[test]
    fn claude_body_has_effort_schema_and_no_sampling() {
        let schema = json!({ "type": "object" });
        let b = claude_body(HAIKU, "sys", "hi", Some(&schema), 99_999);
        assert_eq!(b["max_tokens"], 16000);
        assert_eq!(b["output_config"]["effort"], "low");
        assert_eq!(b["output_config"]["format"]["type"], "json_schema");
        assert!(b.get("temperature").is_none());
        assert!(b.get("thinking").is_none());
        assert!(b.get("fallbacks").is_none());
        let s = claude_body(SONNET, "sys", "hi", None, 10);
        assert_eq!(s["max_tokens"], 256);
        assert_eq!(s["fallbacks"], "default");
        assert!(s["output_config"].get("format").is_none());
    }

    #[test]
    fn reply_text_skips_thinking_blocks() {
        let v = json!({ "stop_reason": "end_turn", "content": [
            { "type": "thinking", "thinking": "" }, { "type": "text", "text": "{\"a\":1}" } ] });
        assert_eq!(reply_text(&v), ("{\"a\":1}".to_string(), "end_turn".to_string()));
        assert_eq!(reply_text(&json!({})), (String::new(), String::new()));
        let two = json!({ "stop_reason": "end_turn", "content": [
            { "type": "text", "text": "{\"a\"" }, { "type": "fallback" }, { "type": "text", "text": "{\"a\":2}" } ] });
        assert_eq!(reply_text(&two).0, "{\"a\":2}");
    }

    #[test]
    fn an_answer_that_missed_the_schema_is_no_answer() {
        let half = json!({ "stop_reason": "schema_enforcement_failed", "content": [{ "type": "text", "text": "{\"steps\":[\"Op" }] });
        assert_eq!(usable_reply(&half).err().as_deref(), Some("bad_response"));
        let good = json!({ "stop_reason": "refusal", "content": [] });
        assert_eq!(usable_reply(&good).map(|r| r.stop_reason), Ok("refusal".to_string()));
    }

    /// The frontend names the model and this side checks it: a mismatch would refuse every call.
    #[test]
    fn both_sides_know_the_same_models() {
        let ts = include_str!("../../src/lib/todaySettings.ts");
        for m in MODELS {
            assert!(ts.contains(&format!("\"{m}\"")), "{m} is missing in todaySettings.ts");
        }
        assert_eq!(ts.matches("\"claude-").count(), MODELS.len());
    }

    #[test]
    fn pkce_challenge_is_s256_of_the_verifier() {
        use base64::Engine as _;
        use sha2::Digest as _;
        let (v, c) = pkce_pair();
        assert_eq!(v.len(), 96);
        assert!(v.chars().all(|ch| ch.is_ascii_hexdigit()));
        let want = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(v.as_bytes()));
        assert_eq!(c, want);
        assert_ne!(pkce_pair().0, v);
    }

    #[test]
    fn auth_url_asks_for_the_list_and_events_only_and_uses_pkce() {
        let u = auth_url("id.apps.googleusercontent.com", "http://127.0.0.1:5000", "chal", "st");
        let parsed = url::Url::parse(&u).unwrap();
        let q: HashMap<_, _> = parsed.query_pairs().into_owned().collect();
        assert_eq!(
            q["scope"],
            "https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events"
        );
        // It would bring back the wider permission an older version was given.
        assert!(!q.contains_key("include_granted_scopes"));
        assert_eq!(q["code_challenge_method"], "S256");
        assert_eq!(q["redirect_uri"], "http://127.0.0.1:5000");
        assert_eq!(q["access_type"], "offline");
    }

    #[test]
    fn a_sign_in_counts_only_with_both_permissions() {
        let both = format!("{GOOGLE_SCOPE_EVENTS} {GOOGLE_SCOPE_LIST}");
        assert_eq!(granted_scopes(&json!({ "scope": both })), Some(both.clone()));
        assert!(scope_allows_edit(&granted_scopes(&json!({ "scope": both })).unwrap()));
        for one in [GOOGLE_SCOPE_LIST, GOOGLE_SCOPE_EVENTS, "openid"] {
            assert_eq!(granted_scopes(&json!({ "scope": one })), None, "{one}");
        }
        // Left out means: exactly what was asked for.
        for v in [json!({}), json!({ "scope": "" })] {
            assert!(scope_allows_edit(&granted_scopes(&v).unwrap()));
        }
    }

    #[test]
    fn the_address_comes_from_the_calendar_list() {
        let m = mock(|head, _| {
            if head.starts_with("GET /cal/users/me/calendarList/primary ") {
                (200, r#"{"id":"person@example.com","primary":true}"#.into())
            } else {
                (403, "{}".into())
            }
        });
        let t = connected(&m);
        assert_eq!(tauri::async_runtime::block_on(primary_email(&t, "tok")), Some("person@example.com".into()));
    }

    #[test]
    fn callback_needs_the_right_state() {
        assert_eq!(parse_callback("GET /?code=abc&state=s1 HTTP/1.1", "s1"), Callback::Code("abc".into()));
        assert_eq!(parse_callback("GET /?code=abc&state=evil HTTP/1.1", "s1"), Callback::Ignore);
        assert_eq!(parse_callback("GET /?error=access_denied&state=s1 HTTP/1.1", "s1"), Callback::Denied);
        assert_eq!(parse_callback("GET /favicon.ico HTTP/1.1", "s1"), Callback::Ignore);
        assert_eq!(parse_callback("", "s1"), Callback::Ignore);
    }

    #[test]
    fn events_drop_cancelled_and_declined() {
        let raw = json!([
            { "id": "e1", "summary": "Standup", "start": { "dateTime": "2026-12-11T09:00:00+07:00" }, "end": { "dateTime": "2026-12-11T09:15:00+07:00" } },
            { "id": "e2", "status": "cancelled", "start": { "dateTime": "x" }, "end": { "dateTime": "y" } },
            { "id": "e3", "summary": "Nope", "attendees": [{ "self": true, "responseStatus": "declined" }],
              "start": { "dateTime": "a" }, "end": { "dateTime": "b" } },
            { "id": "e4", "start": { "date": "2026-12-11" }, "end": { "date": "2026-12-12" } },
            { "id": "e5", "summary": "Free", "transparency": "transparent",
              "start": { "dateTime": "2026-12-11T20:00:00+07:00" }, "end": { "dateTime": "2026-12-11T22:00:00+07:00" } },
            { "id": "e6", "summary": "Heads down", "eventType": "focusTime",
              "start": { "dateTime": "2026-12-11T13:00:00+07:00" }, "end": { "dateTime": "2026-12-11T15:00:00+07:00" } }
        ]);
        let out = parse_events(raw.as_array().unwrap(), 2, false, false);
        assert_eq!(out.len(), 4);
        assert!(!out[0].focus_time);
        assert!(out[3].focus_time);
        assert!(out[0].busy);
        assert!(!out[2].busy);
        assert_eq!(out[0].title, "Standup");
        assert!(!out[0].all_day);
        assert_eq!(out[1].title, "(busy)");
        assert!(out[1].all_day);
        assert_eq!(out[1].calendar, 2);
    }

    #[test]
    fn events_count_the_guests_a_delete_would_email() {
        let raw = json!([
            { "id": "a", "start": { "date": "2026-12-11" }, "end": { "date": "2026-12-12" } },
            { "id": "b", "start": { "date": "2026-12-11" }, "end": { "date": "2026-12-12" },
              "attendees": [{ "self": true }, { "email": "x@y.com" }, { "email": "z@y.com" }, { "email": "room@r.com", "resource": true }] },
            { "id": "c", "start": { "date": "2026-12-11" }, "end": { "date": "2026-12-12" },
              "organizer": { "self": false }, "attendees": [{ "self": true }, { "email": "boss@y.com" }] },
            { "id": "d", "start": { "date": "2026-12-11" }, "end": { "date": "2026-12-12" },
              "organizer": { "self": true }, "attendees": [{ "email": "x@y.com" }] }
        ]);
        let out = parse_events(raw.as_array().unwrap(), 0, false, false);
        assert_eq!(out.iter().map(|e| e.guests).collect::<Vec<_>>(), vec![0, 2, 0, 1]);
    }

    // ---- Google sign-in: build-time client, silent refresh, revoke -------------------

    /// A tiny HTTP server on 127.0.0.1 for the Google tests. `reply` gets the request head
    /// (request line and headers) and the body, and returns (status, JSON body). Every
    /// request line is logged.
    pub(crate) struct Mock {
        pub(crate) base: String,
        pub(super) log: Arc<Mutex<Vec<(String, String)>>>,
    }

    pub(crate) fn mock(reply: impl Fn(&str, &str) -> (u16, String) + Send + Sync + 'static) -> Mock {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://127.0.0.1:{}", l.local_addr().unwrap().port());
        let log = Arc::new(Mutex::new(Vec::new()));
        let log2 = log.clone();
        std::thread::spawn(move || {
            for stream in l.incoming() {
                let Ok(mut s) = stream else { break };
                let _ = s.set_read_timeout(Some(Duration::from_secs(5)));
                let mut req = Vec::new();
                let mut buf = [0u8; 4096];
                // Headers, then as much body as Content-Length says.
                let body_start = loop {
                    if let Some(i) = req.windows(4).position(|w| w == b"\r\n\r\n") {
                        break i + 4;
                    }
                    match s.read(&mut buf) {
                        Ok(0) | Err(_) => break req.len(),
                        Ok(n) => req.extend_from_slice(&buf[..n]),
                    }
                };
                let head = String::from_utf8_lossy(&req[..body_start]).to_string();
                let len = head
                    .lines()
                    .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0)))
                    .unwrap_or(0);
                while req.len() < body_start + len {
                    match s.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => req.extend_from_slice(&buf[..n]),
                    }
                }
                let body = String::from_utf8_lossy(&req[body_start..]).to_string();
                log2.lock().unwrap().push((head.lines().next().unwrap_or("").to_string(), body.clone()));
                let (status, out) = reply(&head, &body);
                let _ = write!(
                    s,
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{out}",
                    out.len()
                );
            }
        });
        Mock { base, log }
    }

    impl Mock {
        pub(super) fn calls(&self, needle: &str) -> usize {
            self.log.lock().unwrap().iter().filter(|(l, _)| l.contains(needle)).count()
        }
    }

    /// A Today with a client and a stored refresh token, talking to the given endpoints.
    pub(super) fn connected_at(token_url: String, cal_url: String) -> Arc<Today> {
        let t = Today {
            google_client: Some(("test-client.apps.googleusercontent.com".into(), "test-secret".into())),
            token_url,
            cal_url,
            ..Today::default()
        };
        t.google.put(GoogleBundle { refresh_token: "refresh-1".into(), ..Default::default() });
        Arc::new(t)
    }

    pub(super) fn connected(m: &Mock) -> Arc<Today> {
        connected_at(format!("{}/token", m.base), format!("{}/cal", m.base))
    }

    fn state(t: &Arc<Today>) -> String {
        tauri::async_runtime::block_on(t.google_status()).0
    }

    const DAY: (&str, &str) = ("2026-12-11T00:00:00Z", "2026-12-12T00:00:00Z");

    #[test]
    fn without_a_build_client_google_is_not_set_up() {
        // Missing or blank env vars (an unset GitHub secret arrives as "") mean no client.
        assert_eq!(builtin_client(None, None), None);
        assert_eq!(builtin_client(Some("id"), None), None);
        assert_eq!(builtin_client(None, Some("secret")), None);
        assert_eq!(builtin_client(Some(""), Some("secret")), None);
        assert_eq!(builtin_client(Some("id"), Some("  ")), None);
        assert_eq!(builtin_client(Some(" id "), Some("secret\n")), Some(("id".into(), "secret".into())));

        let mut b = GoogleBundle { refresh_token: "r".into(), ..Default::default() };
        assert_eq!(google_state(false, &b), "unavailable");
        assert_eq!(google_state(true, &b), "connected");
        b.refresh_token.clear();
        assert_eq!(google_state(true, &b), "disconnected");
        b.needs_reconnect = true;
        assert_eq!(google_state(true, &b), "reconnect");

        // The app side: no client means "unavailable", and no token call is ever made.
        let m = mock(|_, _| (500, "{}".into()));
        let t = Today { google_client: None, token_url: format!("{}/token", m.base), ..Today::default() };
        t.google.put(GoogleBundle { refresh_token: "r".into(), ..Default::default() });
        let t = Arc::new(t);
        assert_eq!(state(&t), "unavailable");
        assert_eq!(tauri::async_runtime::block_on(access_token(&t)), Err("not_connected".into()));
        assert_eq!(m.calls("/token"), 0);
    }

    #[test]
    fn old_keychain_items_with_a_pasted_client_still_load() {
        let old = r#"{"client_id":"x.apps.googleusercontent.com","client_secret":"s","refresh_token":"r"}"#;
        let b: GoogleBundle = serde_json::from_str(old).unwrap();
        assert_eq!(b, GoogleBundle { refresh_token: "r".into(), ..Default::default() });
    }

    #[test]
    fn the_access_token_is_refreshed_silently() {
        let n = Arc::new(AtomicU64::new(0));
        let n2 = n.clone();
        let m = mock(move |_, _| {
            let i = n2.fetch_add(1, Ordering::SeqCst) + 1;
            (200, format!(r#"{{"access_token":"access-{i}","expires_in":3600,"token_type":"Bearer"}}"#))
        });
        let t = connected(&m);
        let get = || tauri::async_runtime::block_on(access_token(&t));
        assert_eq!(get(), Ok("access-1".into()));
        // Cached until it runs out: no second call.
        assert_eq!(get(), Ok("access-1".into()));
        assert_eq!(m.calls("POST /token"), 1);
        let (_, body) = m.log.lock().unwrap()[0].clone();
        assert!(body.contains("grant_type=refresh_token") && body.contains("refresh_token=refresh-1"), "{body}");
        assert!(body.contains("client_id=test-client.apps.googleusercontent.com"), "{body}");
        // Run out: refreshed again, without asking the user anything.
        *t.access.lock().unwrap() = Some(("access-1".into(), Instant::now() - Duration::from_secs(1)));
        assert_eq!(get(), Ok("access-2".into()));
        assert_eq!(m.calls("POST /token"), 2);
        assert_eq!(state(&t), "connected");
    }

    #[test]
    fn a_revoked_token_asks_to_reconnect() {
        let m = mock(|_, _| (400, r#"{"error":"invalid_grant","error_description":"Token has been expired or revoked."}"#.into()));
        let t = connected(&m);
        assert_eq!(tauri::async_runtime::block_on(access_token(&t)), Err("reconnect".into()));
        assert_eq!(state(&t), "reconnect");
        let b = t.google.peek().unwrap();
        assert!(b.refresh_token.is_empty() && b.needs_reconnect);
        // It stays "reconnect", with no more token calls, until the user signs in again.
        assert_eq!(tauri::async_runtime::block_on(access_token(&t)), Err("reconnect".into()));
        assert_eq!(m.calls("/token"), 1);
        // The calendar reports the same, so the column shows Reconnect.
        let r = tauri::async_runtime::block_on(events_for(&t, DAY.0, DAY.1));
        assert_eq!(r.unwrap_err(), "reconnect");
    }

    #[test]
    fn an_outage_or_offline_keeps_the_connection() {
        let m = mock(|_, _| (503, r#"{"error":"backendError"}"#.into()));
        let t = connected(&m);
        assert_eq!(tauri::async_runtime::block_on(access_token(&t)), Err("offline".into()));
        assert_eq!(state(&t), "connected");
        assert_eq!(t.google.peek().unwrap().refresh_token, "refresh-1");

        // Nothing listening at all: still connected.
        let gone = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://127.0.0.1:{}/token", gone.local_addr().unwrap().port());
        drop(gone);
        let t2 = connected_at(url, format!("{}/cal", m.base));
        assert!(tauri::async_runtime::block_on(access_token(&t2)).is_err());
        assert_eq!(state(&t2), "connected");
    }

    #[test]
    fn a_rejected_access_token_is_refreshed_once_and_the_email_filled_in() {
        let m = mock(|head, _| {
            let line = head.lines().next().unwrap_or("");
            let stale = head.to_ascii_lowercase().contains("authorization: bearer stale");
            if line.starts_with("POST /token") {
                (200, r#"{"access_token":"fresh","expires_in":3600}"#.into())
            } else if stale {
                (401, r#"{"error":{"code":401,"status":"UNAUTHENTICATED"}}"#.into())
            } else if line.contains("/cal/users/me/calendarList") {
                (200, r#"{"items":[{"id":"person@example.com","primary":true},{"id":"team@group.calendar.google.com","selected":true},{"id":"hidden@example.com"}]}"#.into())
            } else if line.contains("/cal/calendars/") {
                (200, r#"{"items":[{"id":"e1","summary":"Standup","start":{"dateTime":"2026-12-11T09:00:00Z"},"end":{"dateTime":"2026-12-11T09:15:00Z"}}]}"#.into())
            } else {
                (404, "{}".into())
            }
        });
        let t = connected(&m);
        // A cached token that still looks valid here, but Google has stopped accepting it.
        *t.access.lock().unwrap() = Some(("stale".into(), Instant::now() + Duration::from_secs(600)));
        let day = tauri::async_runtime::block_on(events_for(&t, DAY.0, DAY.1)).unwrap();
        assert_eq!(day.events.len(), 2, "one event from each shown calendar");
        assert_eq!(m.calls("calendarList"), 2, "rejected once, retried once");
        assert_eq!(m.calls("POST /token"), 1);
        assert_eq!(
            tauri::async_runtime::block_on(t.google_status()),
            ("connected".to_string(), Some("person@example.com".to_string()))
        );
        // The refreshed token stays cached after the email was saved.
        assert_eq!(tauri::async_runtime::block_on(access_token(&t)), Ok("fresh".into()));
        assert_eq!(m.calls("POST /token"), 1);
    }

    /// Two shown calendars, "Work" and "Team"; `events` answers for each by its request line.
    fn two_calendars(events: impl Fn(&str) -> (u16, String) + Send + Sync + 'static) -> Mock {
        mock(move |head, _| {
            let line = head.lines().next().unwrap_or("");
            if line.starts_with("POST /token") {
                (200, r#"{"access_token":"tok","expires_in":3600}"#.into())
            } else if line.contains("/cal/users/me/calendarList") {
                (200, r#"{"items":[{"id":"me@example.com","summary":"Work","primary":true},{"id":"team@example.com","summary":"Team","selected":true}]}"#.into())
            } else {
                events(line)
            }
        })
    }

    const ONE_EVENT: &str = r#"{"items":[{"id":"e1","summary":"Standup","start":{"dateTime":"2026-12-11T09:00:00Z"},"end":{"dateTime":"2026-12-11T09:15:00Z"}}]}"#;

    #[test]
    fn a_calendar_that_cannot_be_read_is_named_and_hides_nothing_else() {
        // An answer that can't be read as JSON, an outage and a refusal.
        for (status, body) in [(200, "<html>"), (503, "{}"), (404, "{}")] {
            let m = two_calendars(move |line| if line.contains("team@") { (status, body.into()) } else { (200, ONE_EVENT.into()) });
            let day = tauri::async_runtime::block_on(events_for(&connected(&m), DAY.0, DAY.1)).unwrap();
            assert_eq!(day.events.len(), 1, "{status} {body}");
            assert_eq!(day.unread, ["Team"], "{status} {body}");
        }
        let m = two_calendars(|_| (200, ONE_EVENT.into()));
        let day = tauri::async_runtime::block_on(events_for(&connected(&m), DAY.0, DAY.1)).unwrap();
        assert_eq!((day.events.len(), day.unread.len()), (2, 0));
    }

    #[test]
    fn google_is_asked_only_for_the_fields_the_app_reads() {
        let m = two_calendars(|_| (200, ONE_EVENT.into()));
        tauri::async_runtime::block_on(events_for(&connected(&m), DAY.0, DAY.1)).unwrap();
        assert_eq!(m.calls("&fields=items%28id%2C"), 2);
        assert!(!EVENT_FIELDS.contains("extendedProperties"));
        // Every key the readers look up is asked for.
        for key in ["id", "etag", "status", "summary", "start", "end", "endTimeUnspecified", "recurrence",
                    "attendeesOmitted", "transparency", "eventType", "locked", "htmlLink", "location", "description"] {
            assert!(EVENT_FIELDS.split(['(', ')', ',']).any(|f| f == key), "{key}");
        }
        assert!(EVENT_FIELDS.contains("organizer(email,self)") && EVENT_FIELDS.contains("attendees(email,self,resource,responseStatus)"));
    }

    #[test]
    fn whole_events_are_asked_for_when_google_refuses_the_field_list() {
        let m = two_calendars(|line| if line.contains("fields=") { (400, "{}".into()) } else { (200, ONE_EVENT.into()) });
        let day = tauri::async_runtime::block_on(events_for(&connected(&m), DAY.0, DAY.1)).unwrap();
        assert_eq!((day.events.len(), day.unread.len()), (2, 0));
        assert_eq!(m.calls("/events?"), 4, "one retry per calendar");
    }

    #[test]
    fn only_an_address_is_shown_as_the_account() {
        assert!(looks_like_email("person@example.com"));
        assert!(!looks_like_email("primary"));
        assert!(!looks_like_email("a b@example.com"));
        assert!(!looks_like_email("@example.com"));
    }

    #[test]
    fn a_newer_connect_cancels_the_waiting_one() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let started = Instant::now();
        assert_eq!(wait_for_code(l, "s", || false), Err("cancelled".to_string()));
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn the_loopback_answers_only_the_right_state() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let h = std::thread::spawn(move || wait_for_code(l, "good", || true));
        let send = |path: &str| {
            let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
            // In two pieces on purpose: the listener must wait for the whole first line.
            s.write_all(b"GET ").unwrap();
            s.flush().unwrap();
            std::thread::sleep(Duration::from_millis(20));
            s.write_all(format!("{path} HTTP/1.1\r\nHost: x\r\n\r\n").as_bytes()).unwrap();
            let mut out = String::new();
            let _ = s.read_to_string(&mut out);
            out
        };
        assert!(send("/?code=x&state=bad").starts_with("HTTP/1.1 404"));
        assert!(send("/?code=abc&state=good").starts_with("HTTP/1.1 200"));
        assert_eq!(h.join().unwrap(), Ok("abc".to_string()));
    }

    #[test]
    fn times_are_checked_before_they_reach_a_url() {
        assert!(valid_time("2026-12-11T01:00:00.000Z"));
        assert!(valid_time("2026-12-11T08:00:00+07:00"));
        assert!(!valid_time("2026-12-11&x=1"));
    }
}
