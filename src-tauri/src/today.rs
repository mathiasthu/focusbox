//! Today view: the network side of "Up next", the Ask bar and the day calendar.
//!
//! The webview never talks to Todoist, Anthropic or Google: its CSP has no such origin and
//! `npm run check:csp` fails the build if the bundle names one. Every call goes through a
//! command here, and no secret ever crosses back into JS. Secrets live in the OS credential
//! store (macOS Keychain), never in localStorage, the sync blob, logs or git:
//! - the Todoist token: the same item the focus guard uses (todoist.rs owns it);
//! - the Claude API key: `com.mathiass.focusbox.anthropic` / `api-key`;
//! - Google: one item `com.mathiass.focusbox.google` / `oauth` holding the OAuth client
//!   (unless built in at compile time) and the refresh token as JSON, so a signature change
//!   after an update costs at most one Keychain prompt for Google, not three.
//!
//! Every item is read lazily, on the first command that needs it, and cached for the run.
//! With the Today view switched off the frontend calls none of these commands, so the app
//! makes no Keychain read and no network call for this feature.
//!
//! Writes, all only on the user's tap: close a Todoist task (Done, after its undo window,
//! so Undo never needs a write) and add subtasks ("Add as subtasks"). Google is read-only
//! (calendar.readonly).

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
const GOOGLE_SCOPE: &str = "https://www.googleapis.com/auth/calendar.readonly";

const CLAUDE_SERVICE: &str = "com.mathiass.focusbox.anthropic";
const CLAUDE_USER: &str = "api-key";
const GOOGLE_SERVICE: &str = "com.mathiass.focusbox.google";
const GOOGLE_USER: &str = "oauth";

/// Haiku is the default; Sonnet is the "smarter" choice in Settings. Nothing else is sent.
const MODELS: &[&str] = &["claude-haiku-5-5", "claude-sonnet-5-5"];
const MAX_PROMPT_CHARS: usize = 60_000;
// Thinking is on by default on both models and counts against max_tokens, so leave room.
const MAX_OUTPUT_TOKENS: u32 = 16_000;
const MAX_TASK_PAGES: usize = 25;
const OAUTH_WAIT: Duration = Duration::from_secs(300);

// An OAuth client can be baked in at build time (never committed): a "Desktop app" client
// from Google Cloud, in testing mode. Without one, Settings asks for it once and keeps it in
// the Keychain item above.
const BUILTIN_CLIENT_ID: Option<&str> = option_env!("FOCUSBOX_GOOGLE_CLIENT_ID");
const BUILTIN_CLIENT_SECRET: Option<&str> = option_env!("FOCUSBOX_GOOGLE_CLIENT_SECRET");

// ---------------------------------------------------------------------------------------
// Credential store
// ---------------------------------------------------------------------------------------

#[cfg(any(target_os = "macos", target_os = "windows"))]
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

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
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

/// What the Google Keychain item holds.
#[derive(Clone, Default, Serialize, Deserialize, PartialEq, Debug)]
pub struct GoogleBundle {
    #[serde(default)]
    pub client_id: String,
    #[serde(default)]
    pub client_secret: String,
    #[serde(default)]
    pub refresh_token: String,
}

impl GoogleBundle {
    /// The client to use: the built-in one wins over a pasted one.
    fn client(&self) -> Option<(String, String)> {
        match (BUILTIN_CLIENT_ID, BUILTIN_CLIENT_SECRET) {
            (Some(id), Some(secret)) if !id.is_empty() => Some((id.to_string(), secret.to_string())),
            _ if !self.client_id.is_empty() => Some((self.client_id.clone(), self.client_secret.clone())),
            _ => None,
        }
    }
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
    /// Google access token and when it stops being usable.
    access: Mutex<Option<(String, Instant)>>,
    /// Bumped by every Connect. A sign-in still waiting from an earlier Connect sees the
    /// change and gives up, so closing the consent tab never blocks a retry.
    oauth_gen: AtomicU64,
    keychain_gate: Mutex<()>,
}

impl Default for Today {
    fn default() -> Self {
        Today {
            client: reqwest::Client::builder().timeout(Duration::from_secs(15)).build().unwrap_or_default(),
            slow: reqwest::Client::builder().timeout(Duration::from_secs(120)).build().unwrap_or_default(),
            claude_key: Cached::default(),
            google: Cached::default(),
            access: Mutex::new(None),
            oauth_gen: AtomicU64::new(0),
            keychain_gate: Mutex::new(()),
        }
    }
}

impl Today {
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
        if let Ok(mut a) = self.access.lock() {
            *a = None;
        }
        Ok(())
    }
}

/// Map an HTTP status to the short error code the frontend shows a message for.
fn status_error(status: u16) -> String {
    match status {
        401 | 403 => "auth".into(),
        429 => "rate_limited".into(),
        500..=599 => "offline".into(),
        s => format!("http_{s}"),
    }
}

fn net_error(e: reqwest::Error) -> String {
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

fn valid_request_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

// ---------------------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TodayStatus {
    pub todoist: bool,
    pub claude: bool,
    /// "none" (no OAuth client yet), "client" (client known, not connected) or "connected".
    pub google: String,
    /// True when the OAuth client is built into the app, so Settings needn't ask for one.
    pub google_builtin_client: bool,
}

#[tauri::command]
pub async fn today_status(td: State<'_, Arc<Todoist>>, t: State<'_, Arc<Today>>) -> Result<TodayStatus, String> {
    let t = t.inner().clone();
    let todoist = td.inner().clone().token_async().await.is_some();
    let claude = t.claude_key().await.unwrap_or(None).is_some();
    let g = t.google().await.unwrap_or_default();
    let google = if g.client().is_none() {
        "none"
    } else if g.refresh_token.is_empty() {
        "client"
    } else {
        "connected"
    };
    Ok(TodayStatus {
        todoist,
        claude,
        google: google.into(),
        google_builtin_client: matches!(BUILTIN_CLIENT_ID, Some(id) if !id.is_empty()),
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

async fn todoist_token(td: &Arc<Todoist>) -> Result<String, String> {
    td.token_async().await.ok_or_else(|| "no_token".to_string())
}

async fn get_paged(client: &reqwest::Client, token: &str, base: &str) -> Result<Vec<Value>, String> {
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

async fn todoist_post(t: &Today, token: &str, url: &str, request_id: &str, body: Option<Value>) -> Result<Value, String> {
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

/// Done: close the task in Todoist. Only ever called from the Done button (after its undo
/// window), with a fresh request id so a retry can't close a recurring task twice.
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

/// "Add as subtasks": one Todoist task per step under `parent_id`. Returns how many were
/// added; stops at the first failure so the caller can say how far it got.
#[tauri::command]
pub async fn today_add_subtasks(
    td: State<'_, Arc<Todoist>>,
    t: State<'_, Arc<Today>>,
    parent_id: String,
    items: Vec<SubtaskIn>,
) -> Result<usize, String> {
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
    let mut added = 0;
    for it in items {
        let mut body = json!({ "content": it.content.trim(), "parent_id": parent_id });
        if let Some(m) = it.minutes.filter(|m| (1..=600).contains(m)) {
            body["duration"] = json!(m);
            body["duration_unit"] = json!("minute");
        }
        if let Err(e) = todoist_post(&t, &token, TODOIST_TASKS, &it.request_id, Some(body)).await {
            return if added == 0 { Err(e) } else { Ok(added) };
        }
        added += 1;
    }
    Ok(added)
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
    if model == "claude-sonnet-5-5" {
        // On a policy decline, let the API retry on the model it picks for that category.
        body["fallbacks"] = json!("default");
    }
    body
}

/// The first `text` block of a Messages response (a thinking block may come first).
pub fn reply_text(resp: &Value) -> (String, String) {
    let stop = resp.get("stop_reason").and_then(Value::as_str).unwrap_or("").to_string();
    let text = resp
        .get("content")
        .and_then(Value::as_array)
        .and_then(|blocks| {
            blocks
                .iter()
                .find(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                .and_then(|b| b.get("text").and_then(Value::as_str))
        })
        .unwrap_or("")
        .to_string();
    (text, stop)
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
    if model == "claude-sonnet-5-5" {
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
    let (text, stop_reason) = reply_text(&v);
    Ok(ClaudeReply { text, stop_reason })
}

// ---------------------------------------------------------------------------------------
// Google Calendar (read-only)
// ---------------------------------------------------------------------------------------

/// Save a pasted OAuth client (only asked for when none is built in).
#[tauri::command]
pub async fn google_set_client(t: State<'_, Arc<Today>>, client_id: String, client_secret: String) -> Result<(), String> {
    let id = client_id.trim().to_string();
    let secret = client_secret.trim().to_string();
    let ok = |s: &str, max: usize| s.len() <= max && !s.chars().any(|c| c.is_control() || c.is_whitespace());
    if id.is_empty() || !id.ends_with(".apps.googleusercontent.com") || !ok(&id, 200) || !ok(&secret, 200) {
        return Err("invalid".into());
    }
    let t = t.inner().clone();
    let mut b = t.google().await?;
    if b.client_id != id {
        b.refresh_token.clear();
    }
    b.client_id = id;
    b.client_secret = secret;
    t.save_google(b).await
}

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
        .append_pair("scope", GOOGLE_SCOPE)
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

async fn token_call(t: &Today, body: String) -> Result<Value, String> {
    let r = t
        .client
        .post(GOOGLE_TOKEN)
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
    // A refresh token Google no longer honours (revoked, or the 7-day limit of an app in
    // testing mode): the user has to connect again.
    if v.get("error").and_then(Value::as_str) == Some("invalid_grant") {
        return Err("reconnect".into());
    }
    Err(status_error(status))
}

/// Connect: open Google's consent page in the browser and wait for the loopback redirect.
/// Returns "ok", "denied", "timeout", "cancelled" (a newer Connect took over) or "no_client".
#[tauri::command]
pub async fn google_connect<R: Runtime>(app: AppHandle<R>, t: State<'_, Arc<Today>>) -> Result<String, String> {
    use tauri_plugin_opener::OpenerExt;
    let t = t.inner().clone();
    let mut bundle = t.google().await?;
    let Some((client_id, client_secret)) = bundle.client() else {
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
    let refresh = v.get("refresh_token").and_then(Value::as_str).ok_or("bad_response")?;
    bundle.refresh_token = refresh.to_string();
    t.save_google(bundle).await?;
    if let (Some(a), Some(exp)) = (v.get("access_token").and_then(Value::as_str), v.get("expires_in").and_then(Value::as_u64)) {
        if let Ok(mut slot) = t.access.lock() {
            *slot = Some((a.to_string(), Instant::now() + Duration::from_secs(exp.saturating_sub(60))));
        }
    }
    Ok("ok".into())
}

/// Disconnect: revoke the token at Google (best effort) and forget it. Keeps a pasted client.
#[tauri::command]
pub async fn google_disconnect(t: State<'_, Arc<Today>>) -> Result<(), String> {
    let t = t.inner().clone();
    let mut b = t.google().await?;
    if !b.refresh_token.is_empty() {
        let _ = t
            .client
            .post(GOOGLE_REVOKE)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(form(&[("token", &b.refresh_token)]))
            .send()
            .await;
    }
    b.refresh_token.clear();
    t.save_google(b).await
}

async fn access_token(t: &Arc<Today>) -> Result<String, String> {
    if let Ok(slot) = t.access.lock() {
        if let Some((a, until)) = &*slot {
            if Instant::now() < *until {
                return Ok(a.clone());
            }
        }
    }
    let mut b = t.google().await?;
    let Some((id, secret)) = b.client() else {
        return Err("not_connected".into());
    };
    if b.refresh_token.is_empty() {
        return Err("not_connected".into());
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
        Err(e) if e == "reconnect" => {
            b.refresh_token.clear();
            let _ = t.save_google(b).await;
            return Err(e);
        }
        Err(e) => return Err(e),
    };
    let a = v.get("access_token").and_then(Value::as_str).ok_or("bad_response")?.to_string();
    let exp = v.get("expires_in").and_then(Value::as_u64).unwrap_or(3600);
    if let Ok(mut slot) = t.access.lock() {
        *slot = Some((a.clone(), Instant::now() + Duration::from_secs(exp.saturating_sub(60))));
    }
    Ok(a)
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EventOut {
    pub id: String,
    pub title: String,
    /// RFC 3339 for timed events, "YYYY-MM-DD" for all-day ones.
    pub start: String,
    pub end: String,
    pub all_day: bool,
    /// False for events shown as "Free" in Google (transparency "transparent"): the Up
    /// next block may be placed over them.
    pub busy: bool,
    /// Index of the calendar in the list, for a stable tint.
    pub calendar: usize,
}

/// Events of one calendar page, minus cancelled ones and ones the user declined.
pub fn parse_events(items: &[Value], calendar: usize) -> Vec<EventOut> {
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
            Some(EventOut {
                id: e.get("id").and_then(Value::as_str).unwrap_or("").to_string(),
                title: e.get("summary").and_then(Value::as_str).unwrap_or("(busy)").to_string(),
                start,
                end,
                all_day,
                busy: e.get("transparency").and_then(Value::as_str) != Some("transparent"),
                calendar,
            })
        })
        .collect()
}

fn valid_time(s: &str) -> bool {
    s.len() <= 40 && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | ':' | '.' | '+'))
}

/// Today's events from every calendar shown in Google Calendar (not only the primary one).
/// `time_min` / `time_max` are RFC 3339. Errors: "not_connected", "reconnect", "offline".
#[tauri::command]
pub async fn google_events(t: State<'_, Arc<Today>>, time_min: String, time_max: String) -> Result<Vec<EventOut>, String> {
    if !valid_time(&time_min) || !valid_time(&time_max) {
        return Err("bad_request".into());
    }
    let t = t.inner().clone();
    let token = access_token(&t).await?;
    let get = |url: url::Url| t.client.get(url).bearer_auth(&token).send();

    let mut list = url::Url::parse(&format!("{GOOGLE_CAL}/users/me/calendarList")).map_err(|e| e.to_string())?;
    list.query_pairs_mut().append_pair("minAccessRole", "reader").append_pair("maxResults", "50");
    let r = get(list).await.map_err(net_error)?;
    if !r.status().is_success() {
        return Err(status_error(r.status().as_u16()));
    }
    let cals: Value = serde_json::from_str(&r.text().await.map_err(net_error)?).map_err(|_| "bad_response")?;
    let ids: Vec<String> = cals
        .get("items")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter(|c| {
                    c.get("primary").and_then(Value::as_bool) == Some(true)
                        || c.get("selected").and_then(Value::as_bool) == Some(true)
                })
                .filter_map(|c| c.get("id").and_then(Value::as_str).map(String::from))
                .take(10)
                .collect()
        })
        .unwrap_or_default();

    let mut out = Vec::new();
    for (i, id) in ids.iter().enumerate() {
        let mut u = url::Url::parse(GOOGLE_CAL).map_err(|e| e.to_string())?;
        u.path_segments_mut().map_err(|_| "bad_url")?.extend(["calendars", id, "events"]);
        u.query_pairs_mut()
            .append_pair("timeMin", &time_min)
            .append_pair("timeMax", &time_max)
            .append_pair("singleEvents", "true")
            .append_pair("orderBy", "startTime")
            .append_pair("maxResults", "100");
        let r = get(u).await.map_err(net_error)?;
        if !r.status().is_success() {
            // One unreadable calendar shouldn't hide the others.
            continue;
        }
        let v: Value = serde_json::from_str(&r.text().await.map_err(net_error)?).unwrap_or(Value::Null);
        if let Some(items) = v.get("items").and_then(Value::as_array) {
            out.extend(parse_events(items, i));
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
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
    fn claude_body_has_effort_schema_and_no_sampling() {
        let schema = json!({ "type": "object" });
        let b = claude_body("claude-haiku-5-5", "sys", "hi", Some(&schema), 99_999);
        assert_eq!(b["max_tokens"], 16000);
        assert_eq!(b["output_config"]["effort"], "low");
        assert_eq!(b["output_config"]["format"]["type"], "json_schema");
        assert!(b.get("temperature").is_none());
        assert!(b.get("thinking").is_none());
        assert!(b.get("fallbacks").is_none());
        let s = claude_body("claude-sonnet-5-5", "sys", "hi", None, 10);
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
    fn auth_url_is_read_only_and_uses_pkce() {
        let u = auth_url("id.apps.googleusercontent.com", "http://127.0.0.1:5000", "chal", "st");
        let parsed = url::Url::parse(&u).unwrap();
        let q: HashMap<_, _> = parsed.query_pairs().into_owned().collect();
        assert_eq!(q["scope"], "https://www.googleapis.com/auth/calendar.readonly");
        assert_eq!(q["code_challenge_method"], "S256");
        assert_eq!(q["redirect_uri"], "http://127.0.0.1:5000");
        assert_eq!(q["access_type"], "offline");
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
              "start": { "dateTime": "2026-12-11T20:00:00+07:00" }, "end": { "dateTime": "2026-12-11T22:00:00+07:00" } }
        ]);
        let out = parse_events(raw.as_array().unwrap(), 2);
        assert_eq!(out.len(), 3);
        assert!(out[0].busy);
        assert!(!out[2].busy);
        assert_eq!(out[0].title, "Standup");
        assert!(!out[0].all_day);
        assert_eq!(out[1].title, "(busy)");
        assert!(out[1].all_day);
        assert_eq!(out[1].calendar, 2);
    }

    #[test]
    fn a_builtin_client_is_optional() {
        let b = GoogleBundle { client_id: "x.apps.googleusercontent.com".into(), client_secret: "s".into(), refresh_token: String::new() };
        // Without a compile-time client, the pasted one is used.
        if BUILTIN_CLIENT_ID.is_none() {
            assert_eq!(b.client(), Some(("x.apps.googleusercontent.com".into(), "s".into())));
            assert_eq!(GoogleBundle::default().client(), None);
        }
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
