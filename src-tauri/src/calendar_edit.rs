//! Day calendar editing: create, edit, move and delete one Google Calendar event, list the calendars
//! new events can go into, and open an event in Google Calendar. Declared as a child of
//! today.rs (it shares the Google sign-in, the access token and its 401 retry).
//!
//! Every write needs an explicit action and the calendar.events scope. Repeating events
//! arrive as single instances (singleEvents=true in events_for). Saving card edits checks
//! the current occurrence, version and guests before writing only the fields edited.

use std::sync::Arc;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Runtime, State};
use tauri_plugin_http::reqwest;

use super::{access_token, icloud, is_editable, net_error, shown_calendars, valid_time, Today};

pub(super) const MAX_TITLE_CHARS: usize = 500;

/// Calendar ids are addresses or `…@group.calendar.google.com` / `en.usa#holiday@…`, so
/// they hold `@ . #`. Only what could change a URL path or a request is refused.
pub fn valid_calendar_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 256
        && id != "."
        && id != ".."
        && !id.chars().any(|c| c.is_control() || c.is_whitespace() || matches!(c, '/' | '\\' | '?' | '%'))
}

/// Event ids are base32hex, with `_` and a UTC stamp on a repeating event's instance.
/// Imported events may use other letters: anything URL-safe passes.
pub fn valid_event_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 1024 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// An IANA zone name such as "Asia/Bangkok" or "America/Argentina/Buenos_Aires".
pub fn valid_zone(z: &str) -> bool {
    !z.is_empty() && z.len() <= 64 && z.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '_' | '-' | '+'))
}

/// "2026-12-15T09:30:00+07:00" or "…Z" (milliseconds allowed): the shape Google wants.
pub fn valid_datetime(s: &str) -> bool {
    let b = s.as_bytes();
    if !valid_time(s) || b.len() < 20 {
        return false;
    }
    let digit = |i: usize| b.get(i).is_some_and(u8::is_ascii_digit);
    let shape = [0, 1, 2, 3, 5, 6, 8, 9, 11, 12, 14, 15, 17, 18].iter().all(|&i| digit(i))
        && b[4] == b'-'
        && b[7] == b'-'
        && b[10] == b'T'
        && b[13] == b':'
        && b[16] == b':';
    if !shape {
        return false;
    }
    let rest = &s[19..];
    let rest = rest.strip_prefix('.').map_or(rest, |r| r.trim_start_matches(|c: char| c.is_ascii_digit()));
    rest == "Z" || (rest.len() == 6 && matches!(rest.as_bytes()[0], b'+' | b'-') && rest.as_bytes()[3] == b':')
}

/// Write calls report a refusal as its own code (not "auth", which tells the user to
/// check a saved key): the webview answers "reconnect Google, or this calendar is read-only".
fn write_error(status: u16) -> String {
    match status {
        401 | 403 => "forbidden".into(),
        404 => "not_found".into(),
        429 => "rate_limited".into(),
        500..=599 => "offline".into(),
        s => format!("http_{s}"),
    }
}

/// Stop before any request unless Google is connected and the user granted editing.
async fn require_edit(t: &Arc<Today>) -> Result<(), String> {
    let b = t.google().await?;
    if t.google_client.is_none() || (b.refresh_token.is_empty() && !b.needs_reconnect) {
        return Err("not_connected".into());
    }
    if b.refresh_token.is_empty() {
        return Err("reconnect".into());
    }
    if !super::scope_allows_edit(&b.scope) {
        return Err("no_edit_scope".into());
    }
    Ok(())
}

/// Send a Calendar request with the cached access token. A 401 (revoked mid-session, clock
/// skew) drops the token and tries once more with a fresh one, as events_for does.
async fn send_authed(
    t: &Arc<Today>,
    build: impl Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
) -> Result<reqwest::Response, String> {
    let token = access_token(t).await?;
    let r = build(&t.client, &token).send().await.map_err(net_error)?;
    if r.status().as_u16() != 401 {
        return Ok(r);
    }
    t.forget_access();
    let token = access_token(t).await?;
    build(&t.client, &token).send().await.map_err(net_error)
}

fn event_url(t: &Today, calendar_id: &str, event_id: Option<&str>) -> Result<url::Url, String> {
    let mut u = url::Url::parse(&t.cal_url).map_err(|e| e.to_string())?;
    {
        let mut seg = u.path_segments_mut().map_err(|_| "bad_url")?;
        seg.extend(["calendars", calendar_id, "events"]);
        if let Some(e) = event_id {
            seg.push(e);
        }
    }
    Ok(u)
}

/// The request body for a new event. Pure, so the shape is unit-tested.
pub fn insert_body(title: &str, start: &str, end: &str, zone: &str) -> Value {
    json!({
        "summary": title,
        "start": { "dateTime": start, "timeZone": zone },
        "end": { "dateTime": end, "timeZone": zone },
    })
}

/// Create one event. Returns its id. Errors: "bad_request", "not_connected", "reconnect",
/// "no_edit_scope", "forbidden", "not_found", "offline", "rate_limited", "timeout".
pub async fn create_event(
    t: &Arc<Today>,
    calendar_id: &str,
    title: &str,
    start: &str,
    end: &str,
    zone: &str,
) -> Result<String, String> {
    let title = title.trim();
    if title.is_empty()
        || title.chars().count() > MAX_TITLE_CHARS
        || title.chars().any(char::is_control)
        || !valid_calendar_id(calendar_id)
        || !valid_datetime(start)
        || !valid_datetime(end)
        || start == end
        || !valid_zone(zone)
    {
        return Err("bad_request".into());
    }
    require_edit(t).await?;
    let url = event_url(t, calendar_id, None)?;
    let body = insert_body(title, start, end, zone).to_string();
    let r = send_authed(t, |c, token| {
        c.post(url.clone()).bearer_auth(token).header("Content-Type", "application/json").body(body.clone())
    })
    .await?;
    if !r.status().is_success() {
        return Err(write_error(r.status().as_u16()));
    }
    let v: Value = serde_json::from_str(&r.text().await.map_err(net_error)?).unwrap_or(Value::Null);
    Ok(v.get("id").and_then(Value::as_str).unwrap_or("").to_string())
}

/// The request body that moves an event: its times and nothing else, so a PATCH keeps the
/// title, guests and everything the user can't see here.
pub fn move_body(start: &str, end: &str, zone: &str) -> Value {
    json!({
        "start": { "dateTime": start, "timeZone": zone },
        "end": { "dateTime": end, "timeZone": zone },
    })
}

/// Move one timed event (for a repeating event, the one occurrence whose id it is), telling
/// the guests (`sendUpdates=all`). Errors as create_event.
pub async fn move_event(
    t: &Arc<Today>,
    calendar_id: &str,
    event_id: &str,
    start: &str,
    end: &str,
    zone: &str,
) -> Result<(), String> {
    if !valid_calendar_id(calendar_id)
        || !valid_event_id(event_id)
        || !valid_datetime(start)
        || !valid_datetime(end)
        || start == end
        || !valid_zone(zone)
    {
        return Err("bad_request".into());
    }
    require_edit(t).await?;
    let mut url = event_url(t, calendar_id, Some(event_id))?;
    url.query_pairs_mut().append_pair("sendUpdates", "all");
    let body = move_body(start, end, zone).to_string();
    let r = send_authed(t, |c, token| {
        c.patch(url.clone()).bearer_auth(token).header("Content-Type", "application/json").body(body.clone())
    })
    .await?;
    if r.status().is_success() {
        return Ok(());
    }
    Err(write_error(r.status().as_u16()))
}

/// The event card supplies the version it showed. Undoing a new event has only its id.
/// A missing event already meets the delete request.
pub async fn delete_event(t: &Arc<Today>, calendar_id: &str, event_id: &str, etag: Option<&str>) -> Result<(), String> {
    if !valid_calendar_id(calendar_id) || !valid_event_id(event_id) {
        return Err("bad_request".into());
    }
    if etag.is_some_and(|tag| !valid_etag(tag)) {
        return Err("event_changed".into());
    }
    require_edit(t).await?;
    let mut url = event_url(t, calendar_id, Some(event_id))?;
    // Guests of an event the user runs get Google's cancellation email.
    url.query_pairs_mut().append_pair("sendUpdates", "all");
    let r = send_authed(t, |c, token| {
        let request = c.delete(url.clone()).bearer_auth(token);
        match etag {
            Some(tag) => request.header("If-Match", tag),
            None => request,
        }
    }).await?;
    let status = r.status().as_u16();
    if r.status().is_success() || status == 404 || status == 410 {
        return Ok(());
    }
    if status == 412 && etag.is_some() {
        return Err("event_changed".into());
    }
    Err(write_error(status))
}

/// Google issues a quoted entity tag. Never allow a wildcard, a list or a weak tag.
pub(super) fn valid_etag(tag: &str) -> bool {
    (3..=256).contains(&tag.len())
        && tag.starts_with('"') && tag.ends_with('"')
        && tag[1..tag.len() - 1].bytes().all(|b| b.is_ascii_graphic() && b != b'"')
}

type EventTime = chrono::DateTime<chrono::FixedOffset>;

fn instant(text: &str) -> Option<EventTime> {
    if !valid_datetime(text) {
        return None;
    }
    chrono::DateTime::parse_from_rfc3339(text).ok()
}

/// Build the Google patch from an explicit set of edited fields. An absent field is left
/// alone. Empty strings clear the location or description. Nulls never clear anything.
pub(super) fn update_body(changes: &Value) -> Result<Value, String> {
    let fields = changes.as_object().ok_or("bad_request")?;
    if fields.is_empty() || fields.iter().any(|(k, v)| {
        !v.is_string() || !matches!(k.as_str(), "title" | "location" | "description" | "start" | "end" | "timeZone")
    }) {
        return Err("bad_request".into());
    }
    let field = |k: &str| fields.get(k).and_then(Value::as_str);
    let mut body = match (field("start"), field("end"), field("timeZone")) {
        (None, None, None) => json!({}),
        (Some(start), Some(end), Some(zone))
            if valid_zone(zone) && zone.split('/').all(|part| part.starts_with(|c: char| c.is_ascii_alphabetic()))
                && instant(start).zip(instant(end)).is_some_and(|(s, e)| s < e) => move_body(start, end, zone),
        _ => return Err("bad_request".into()),
    };
    if let Some(title) = field("title") {
        if title.trim().is_empty() || super::exceeds_limit(Some(title), MAX_TITLE_CHARS) || title.chars().any(char::is_control) {
            return Err("bad_request".into());
        }
        body["summary"] = json!(title);
    }
    if let Some(location) = field("location") {
        if super::exceeds_limit(Some(location), super::MAX_LOCATION_CHARS) || location.chars().any(char::is_control) {
            return Err("bad_request".into());
        }
        body["location"] = json!(location);
    }
    if let Some(text) = field("description") {
        if super::exceeds_limit(Some(text), super::MAX_DESCRIPTION_CHARS)
            || text.chars().any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        {
            return Err("bad_request".into());
        }
        // Google treats this one field as HTML. Bound the escaped form too so the next
        // read never loses the tail of a description the user just saved.
        let escaped = text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
        if super::exceeds_limit(Some(&escaped), super::MAX_DESCRIPTION_CHARS) {
            return Err("bad_request".into());
        }
        body["description"] = json!(escaped);
    }
    Ok(body)
}

/// Listing and saving must agree about which individual timed events can be edited.
pub(super) fn editable_span(event: &Value) -> Option<(EventTime, EventTime)> {
    if !super::can_move(event)
        || !valid_event_id(event["id"].as_str()?)
        || !valid_etag(event["etag"].as_str()?)
        || !matches!(event["status"].as_str(), Some("confirmed" | "tentative"))
        || event["start"].get("date").is_some()
        || event["end"].get("date").is_some()
        || ["locked", "endTimeUnspecified"].iter().any(|k| event.get(*k).is_some_and(|v| v != false))
        || ["summary", "location", "description", "eventType"].iter().any(|k| event.get(*k).is_some_and(|v| !v.is_string()))
    {
        return None;
    }
    let start = instant(event["start"]["dateTime"].as_str()?)?;
    let end = instant(event["end"]["dateTime"].as_str()?)?;
    (start < end).then_some((start, end))
}

/// Check the exact occurrence and current guest list even if the card was left open.
fn check_current(event: &Value, event_id: &str, etag: &str, body: &mut Value, notify_guests: bool) -> Result<bool, String> {
    if event["id"] != event_id || event["etag"] != etag {
        return Err("event_changed".into());
    }
    let (start, end) = editable_span(event).ok_or("read_only")?;
    let guests = super::count_guests(event) > 0;
    if guests && !notify_guests {
        return Err("guests_changed".into());
    }
    let patch = body.as_object_mut().ok_or("bad_request")?;
    // The title is displayed in full, even if it exceeds the limit for a new title.
    for (key, limit) in [("location", super::MAX_LOCATION_CHARS), ("description", super::MAX_DESCRIPTION_CHARS)] {
        if patch.contains_key(key) && super::exceeds_limit(event[key].as_str(), limit) {
            return Err("read_only".into());
        }
    }
    for key in ["summary", "location", "description"] {
        if patch.get(key).and_then(Value::as_str) == Some(event[key].as_str().unwrap_or("")) {
            patch.remove(key);
        }
    }
    if patch.get("start").and_then(|v| v["dateTime"].as_str()).and_then(instant) == Some(start)
        && patch.get("end").and_then(|v| v["dateTime"].as_str()).and_then(instant) == Some(end)
    {
        patch.remove("start");
        patch.remove("end");
    }
    Ok(guests)
}

const EDIT_FIELDS: &str = "id,etag,status,summary,location,description,start,end,endTimeUnspecified,recurrence,\
    eventType,locked,organizer(email,self),attendeesOmitted,attendees(email,self,resource)";

async fn update_event(
    t: &Arc<Today>,
    calendar_id: &str,
    event_id: &str,
    etag: &str,
    changes: &Value,
    notify_guests: bool,
) -> Result<Option<String>, String> {
    if !valid_calendar_id(calendar_id) || !valid_event_id(event_id) {
        return Err("bad_request".into());
    }
    if !valid_etag(etag) {
        return Err("event_changed".into());
    }
    let mut body = update_body(changes)?;
    require_edit(t).await?;
    if !writable_calendars(t).await?.iter().any(|c| c.id == calendar_id) {
        return Err("read_only".into());
    }
    let mut url = event_url(t, calendar_id, Some(event_id))?;
    let mut read = url.clone();
    read.query_pairs_mut().append_pair("fields", EDIT_FIELDS);
    let r = send_authed(t, |c, token| c.get(read.clone()).bearer_auth(token)).await?;
    if !r.status().is_success() {
        return Err(update_error(r.status().as_u16()));
    }
    let event: Value = serde_json::from_str(&r.text().await.map_err(net_error)?).map_err(|_| "bad_response")?;
    let guests = check_current(&event, event_id, etag, &mut body, notify_guests)?;
    if body == json!({}) {
        return Ok(None);
    }
    url.query_pairs_mut().append_pair("sendUpdates", if guests { "all" } else { "none" });
    let data = body.to_string();
    let r = send_authed(t, |c, token| {
        c.patch(url.clone()).bearer_auth(token).header("If-Match", etag)
            .header("Content-Type", "application/json").body(data.clone())
    }).await?;
    if !r.status().is_success() {
        return Err(update_error(r.status().as_u16()));
    }
    // Google already accepted the edit. Without a usable version, skip Undo and never repeat the write.
    let saved = r.bytes().await.ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
    Ok(saved.as_ref()
        .filter(|event| event.get("id").is_none_or(|id| id == event_id))
        .and_then(|event| event["etag"].as_str())
        .filter(|tag| valid_etag(tag))
        .map(str::to_owned))
}

fn update_error(status: u16) -> String {
    match status {
        404 | 410 | 412 => "event_changed".into(),
        403 => "read_only".into(),
        _ => write_error(status),
    }
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WritableCalendar {
    pub id: String,
    pub name: String,
    pub primary: bool,
    /// "google" or "icloud".
    pub source: &'static str,
}

/// The calendars the user can add events to, primary first: only writable ones the day grid
/// reads (primary or ticked, the first 10; see `shown_calendars`), so a new event shows.
pub fn parse_writable(v: &Value) -> Vec<WritableCalendar> {
    let mut out: Vec<WritableCalendar> = shown_calendars(v)
        .into_iter()
        .filter(|c| is_editable(c))
        .filter_map(|c| {
            let id = c.get("id").and_then(Value::as_str)?.to_string();
            if !valid_calendar_id(&id) {
                return None;
            }
            let name = ["summaryOverride", "summary"]
                .iter()
                .find_map(|k| c.get(*k).and_then(Value::as_str).filter(|s| !s.is_empty()))
                .unwrap_or(&id)
                .to_string();
            Some(WritableCalendar { id, name, primary: c.get("primary").and_then(Value::as_bool) == Some(true), source: "google" })
        })
        .collect();
    out.sort_by_key(|c| !c.primary);
    out
}

pub async fn writable_calendars(t: &Arc<Today>) -> Result<Vec<WritableCalendar>, String> {
    let mut list = url::Url::parse(&format!("{}/users/me/calendarList", t.cal_url)).map_err(|e| e.to_string())?;
    list.query_pairs_mut().append_pair("minAccessRole", "reader").append_pair("maxResults", "50");
    let r = send_authed(t, |c, token| c.get(list.clone()).bearer_auth(token)).await?;
    if !r.status().is_success() {
        return Err(super::status_error(r.status().as_u16()));
    }
    let v: Value = serde_json::from_str(&r.text().await.map_err(net_error)?).map_err(|_| "bad_response")?;
    Ok(parse_writable(&v))
}

/// The calendars new events can go into, from every connected account. One account that can't
/// be read doesn't hide the other. Without Google, the first iCloud one is the main calendar.
async fn all_writable(t: &Arc<Today>) -> Result<Vec<WritableCalendar>, String> {
    match (writable_calendars(t).await, icloud::writable(t).await) {
        (Ok(mut google), apple) => {
            google.extend(apple.unwrap_or_default());
            Ok(google)
        }
        (Err(e), Ok(mut apple)) => {
            if let Some(first) = apple.first_mut().filter(|_| e == "not_connected") {
                first.primary = true;
            }
            Ok(apple)
        }
        (Err(google), Err(apple)) => Err(if google == "not_connected" { apple } else { google }),
    }
}

/// "primary" is Google's main calendar, or the first iCloud one when Google isn't used at all.
/// Google signed out, or its sign-in can't be read right now, is not that: a new event must never
/// quietly land in the other account. `addTarget` in calendarSources.ts decides the same way.
pub(super) async fn goes_to_icloud(t: &Arc<Today>, calendar_id: &str) -> bool {
    if icloud::owns(calendar_id) {
        return true;
    }
    let unused = match t.google().await {
        Ok(b) => matches!(super::google_state(t.google_client.is_some(), &b), "disconnected" | "unavailable"),
        Err(_) => false,
    };
    calendar_id == "primary" && unused && icloud::is_connected(t).await
}

/// Only an https link into Google Calendar itself is opened. Returns the address as it was
/// read here: macOS can read the same odd text (a backslash before an `@`) as another site.
pub fn calendar_link(link: &str) -> Option<String> {
    let u = url::Url::parse(link).ok()?;
    let ok = u.scheme() == "https"
        && u.username().is_empty()
        && u.port().is_none()
        && match u.host_str() {
            Some("calendar.google.com") => true,
            Some("www.google.com") => u.path() == "/calendar" || u.path().starts_with("/calendar/"),
            _ => false,
        };
    ok.then(|| u.into())
}

// ---------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------

#[tauri::command]
pub async fn calendar_create_event(
    t: State<'_, Arc<Today>>,
    calendar_id: String,
    title: String,
    start: String,
    end: String,
    time_zone: String,
) -> Result<String, String> {
    if goes_to_icloud(t.inner(), &calendar_id).await {
        return icloud::create(t.inner(), &calendar_id, &title, &start, &end).await;
    }
    create_event(t.inner(), &calendar_id, &title, &start, &end, &time_zone).await
}

#[tauri::command]
pub async fn calendar_move_event(
    t: State<'_, Arc<Today>>,
    calendar_id: String,
    event_id: String,
    start: String,
    end: String,
    time_zone: String,
) -> Result<(), String> {
    move_event(t.inner(), &calendar_id, &event_id, &start, &end, &time_zone).await
}

#[tauri::command]
pub async fn calendar_update_event(
    t: State<'_, Arc<Today>>,
    calendar_id: String,
    event_id: String,
    etag: String,
    changes: Value,
    notify_guests: bool,
) -> Result<Option<String>, String> {
    if icloud::owns(&event_id) {
        return icloud::update(t.inner(), &calendar_id, &event_id, &etag, &changes, notify_guests).await;
    }
    update_event(t.inner(), &calendar_id, &event_id, &etag, &changes, notify_guests).await
}

#[tauri::command]
pub async fn calendar_delete_event(
    t: State<'_, Arc<Today>>,
    calendar_id: String,
    event_id: String,
    etag: Option<String>,
) -> Result<(), String> {
    if icloud::owns(&event_id) {
        return icloud::delete(t.inner(), &calendar_id, &event_id, etag.as_deref()).await;
    }
    delete_event(t.inner(), &calendar_id, &event_id, etag.as_deref()).await
}

#[tauri::command]
pub async fn calendar_list_writable(t: State<'_, Arc<Today>>) -> Result<Vec<WritableCalendar>, String> {
    all_writable(t.inner()).await
}

/// "Open in Google Calendar": the event's htmlLink, in the default browser.
#[tauri::command]
pub async fn calendar_open_event<R: Runtime>(app: AppHandle<R>, link: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let link = Some(link).filter(|l| l.len() <= 2000).and_then(|l| calendar_link(&l)).ok_or("bad_request")?;
    app.opener().open_url(link, None::<&str>).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::super::tests::{connected, mock};
    use super::super::GoogleBundle;
    use super::*;

    const EDIT: &str = "https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/calendar.events";
    const START: &str = "2026-12-15T09:30:00+07:00";
    const END: &str = "2026-12-15T10:00:00+07:00";

    fn token_ok(head: &str) -> Option<(u16, String)> {
        head.lines().next().unwrap_or("").starts_with("POST /token").then(|| (200, r#"{"access_token":"tok","expires_in":3600}"#.to_string()))
    }

    /// Connected with the edit scope (or without, when `scope` is empty).
    fn with_scope(t: &Arc<Today>, scope: &str) {
        t.google.put(GoogleBundle { refresh_token: "refresh-1".into(), scope: scope.into(), ..Default::default() });
    }

    #[test]
    fn ids_and_times_are_checked_before_they_reach_a_url_or_a_body() {
        assert!(valid_calendar_id("primary"));
        assert!(valid_calendar_id("person@example.com"));
        assert!(valid_calendar_id("en.usa#holiday@group.v.calendar.google.com"));
        for bad in ["", "..", ".", "a/b", "a?b", "a b", "a%2Fb", "a\nb"] {
            assert!(!valid_calendar_id(bad), "{bad:?}");
        }
        assert!(valid_event_id("abc123_20261215T023000Z"));
        for bad in ["", "a/b", "../x", "a?b", "a.b"] {
            assert!(!valid_event_id(bad), "{bad:?}");
        }
        assert!(valid_zone("Asia/Bangkok") && valid_zone("America/Argentina/Buenos_Aires") && valid_zone("Etc/GMT+7"));
        assert!(!valid_zone("") && !valid_zone("a b") && !valid_zone("x;y"));
        assert!(valid_datetime("2026-12-15T09:30:00+07:00"));
        assert!(valid_datetime("2026-12-15T02:30:00Z"));
        assert!(valid_datetime("2026-12-15T02:30:00.000Z"));
        for bad in ["2026-12-15", "2026-12-15T09:30:00", "2026-12-15 09:30:00Z", "2026-12-15T09:30:00+0700", "x&y=1"] {
            assert!(!valid_datetime(bad), "{bad:?}");
        }
    }

    #[test]
    fn the_insert_body_has_title_and_zoned_times() {
        let b = insert_body("Call Sam", START, END, "Asia/Bangkok");
        assert_eq!(b["summary"], "Call Sam");
        assert_eq!(b["start"]["dateTime"], START);
        assert_eq!(b["start"]["timeZone"], "Asia/Bangkok");
        assert_eq!(b["end"]["dateTime"], END);
    }

    #[test]
    fn create_posts_one_event_to_the_chosen_calendar() {
        let m = mock(|head, _| {
            token_ok(head).unwrap_or_else(|| (200, r#"{"id":"newid1","summary":"Call Sam"}"#.into()))
        });
        let t = connected(&m);
        with_scope(&t, EDIT);
        let id = tauri::async_runtime::block_on(create_event(&t, "team@group.calendar.google.com", "  Call Sam ", START, END, "Asia/Bangkok"));
        assert_eq!(id, Ok("newid1".into()));
        assert_eq!(m.calls("POST /cal/calendars/team@group.calendar.google.com/events"), 1);
        let (_, body) = m.log.lock().unwrap().iter().find(|(l, _)| l.contains("/events")).cloned().unwrap();
        let v: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(v["summary"], "Call Sam");
        assert_eq!(v["start"]["timeZone"], "Asia/Bangkok");
    }

    #[test]
    fn without_the_edit_scope_nothing_is_sent() {
        let m = mock(|head, _| token_ok(head).unwrap_or((200, "{}".into())));
        // An old bundle (no scope field) and one where the user unticked editing.
        for scope in ["", "https://www.googleapis.com/auth/calendar.readonly"] {
            let t = connected(&m);
            with_scope(&t, scope);
            assert_eq!(
                tauri::async_runtime::block_on(create_event(&t, "primary", "x", START, END, "Asia/Bangkok")),
                Err("no_edit_scope".into())
            );
            assert_eq!(tauri::async_runtime::block_on(delete_event(&t, "primary", "abc", None)), Err("no_edit_scope".into()));
            assert_eq!(
                tauri::async_runtime::block_on(move_event(&t, "primary", "abc", START, END, "Asia/Bangkok")),
                Err("no_edit_scope".into())
            );
        }
        assert_eq!(m.calls("/cal/"), 0);
        assert_eq!(m.calls("/token"), 0);
    }

    #[test]
    fn bad_input_is_refused_before_any_request() {
        let m = mock(|_, _| (200, "{}".into()));
        let t = connected(&m);
        with_scope(&t, EDIT);
        let go = |cal: &str, title: &str, s: &str, e: &str, z: &str| tauri::async_runtime::block_on(create_event(&t, cal, title, s, e, z));
        assert_eq!(go("primary", "   ", START, END, "Asia/Bangkok"), Err("bad_request".into()));
        assert_eq!(go("primary", &"x".repeat(501), START, END, "Asia/Bangkok"), Err("bad_request".into()));
        assert_eq!(go("a/b", "x", START, END, "Asia/Bangkok"), Err("bad_request".into()));
        assert_eq!(go("primary", "x", "tomorrow", END, "Asia/Bangkok"), Err("bad_request".into()));
        assert_eq!(go("primary", "x", START, START, "Asia/Bangkok"), Err("bad_request".into()));
        assert_eq!(go("primary", "x", START, END, "a b"), Err("bad_request".into()));
        assert_eq!(tauri::async_runtime::block_on(delete_event(&t, "primary", "../x", None)), Err("bad_request".into()));
        assert_eq!(m.calls("/cal/") + m.calls("/token"), 0);
    }

    #[test]
    fn delete_removes_exactly_the_instance_id_and_ignores_a_gone_event() {
        for (status, ok) in [(204u16, true), (410, true), (404, true), (403, false), (500, false)] {
            let m = mock(move |head, _| token_ok(head).unwrap_or((status, "{}".into())));
            let t = connected(&m);
            with_scope(&t, EDIT);
            let r = tauri::async_runtime::block_on(delete_event(&t, "person@example.com", "abc_20261215T023000Z", None));
            assert_eq!(r.is_ok(), ok, "status {status}: {r:?}");
            assert_eq!(m.calls("DELETE /cal/calendars/person@example.com/events/abc_20261215T023000Z?sendUpdates=all "), 1);
            if status == 403 {
                assert_eq!(r, Err("forbidden".into()));
            }
        }
    }

    #[test]
    fn delete_uses_the_card_version_and_refuses_conflicts_without_retry() {
        for status in [204, 412] {
            let m = mock(move |head, _| {
                if let Some(ok) = token_ok(head) {
                    return ok;
                }
                if head.to_ascii_lowercase().contains("if-match: \"12345\"\r\n") {
                    (status, String::new())
                } else {
                    (400, "{}".into())
                }
            });
            let t = connected(&m);
            with_scope(&t, EDIT);
            let go = |etag| tauri::async_runtime::block_on(delete_event(&t, CALENDAR, EVENT, Some(etag)));
            for bad in ["", "*", "\"one\",\"two\"", "\"a\"\r\nx: 1"] {
                assert_eq!(go(bad), Err("event_changed".into()));
            }
            assert!(m.log.lock().unwrap().is_empty());
            assert_eq!(go(VERSION), if status == 204 { Ok(()) } else { Err("event_changed".into()) });
            assert_eq!(m.calls(&format!("DELETE /cal/calendars/{CALENDAR}/events/{EVENT}?sendUpdates=all ")), 1);
        }
    }

    #[test]
    fn move_patches_only_the_times_of_the_one_event() {
        for (status, want) in [(200u16, Ok(())), (403, Err("forbidden")), (404, Err("not_found")), (500, Err("offline"))] {
            let m = mock(move |head, _| token_ok(head).unwrap_or((status, "{}".into())));
            let t = connected(&m);
            with_scope(&t, EDIT);
            let r = tauri::async_runtime::block_on(move_event(&t, "person@example.com", "abc_20261215T023000Z", START, END, "Asia/Bangkok"));
            assert_eq!(r, want.map_err(String::from), "status {status}");
            assert_eq!(m.calls("PATCH /cal/calendars/person@example.com/events/abc_20261215T023000Z?sendUpdates=all "), 1);
            let (_, body) = m.log.lock().unwrap().iter().find(|(l, _)| l.starts_with("PATCH")).cloned().unwrap();
            let v: Value = serde_json::from_str(&body).unwrap();
            assert_eq!(v, json!({ "start": { "dateTime": START, "timeZone": "Asia/Bangkok" }, "end": { "dateTime": END, "timeZone": "Asia/Bangkok" } }));
        }
    }

    #[test]
    fn a_bad_move_is_refused_before_any_request() {
        let m = mock(|_, _| (200, "{}".into()));
        let t = connected(&m);
        with_scope(&t, EDIT);
        let go = |cal: &str, id: &str, s: &str, e: &str, z: &str| tauri::async_runtime::block_on(move_event(&t, cal, id, s, e, z));
        assert_eq!(go("a/b", "abc", START, END, "Asia/Bangkok"), Err("bad_request".into()));
        assert_eq!(go("primary", "../x", START, END, "Asia/Bangkok"), Err("bad_request".into()));
        assert_eq!(go("primary", "abc", "2026-12-15", END, "Asia/Bangkok"), Err("bad_request".into()));
        assert_eq!(go("primary", "abc", START, START, "Asia/Bangkok"), Err("bad_request".into()));
        assert_eq!(go("primary", "abc", START, END, ""), Err("bad_request".into()));
        assert_eq!(m.calls("/cal/") + m.calls("/token"), 0);
    }

    #[test]
    fn only_the_users_own_timed_events_can_move() {
        use super::super::can_move;
        assert!(can_move(&json!({ "id": "a" })));
        assert!(can_move(&json!({ "id": "a", "organizer": { "self": true }, "eventType": "focusTime" })));
        // Someone else's invitation: Google refuses, or only this copy would move.
        assert!(!can_move(&json!({ "id": "a", "organizer": { "email": "x@example.com" }, "attendees": [{ "self": true }] })));
        assert!(!can_move(&json!({ "id": "a", "organizer": { "self": false } })));
        assert!(!can_move(&json!({ "id": "a", "eventType": "fromGmail" })));
        assert!(!can_move(&json!({ "id": "a", "locked": true })));
    }

    #[test]
    fn a_rejected_token_is_refreshed_once_for_a_write() {
        let m = mock(|head, _| {
            let line = head.lines().next().unwrap_or("");
            let stale = head.to_ascii_lowercase().contains("authorization: bearer stale");
            if line.starts_with("POST /token") {
                (200, r#"{"access_token":"fresh","expires_in":3600}"#.into())
            } else if stale {
                (401, "{}".into())
            } else {
                (204, String::new())
            }
        });
        let t = connected(&m);
        with_scope(&t, EDIT);
        *t.access.lock().unwrap() = Some(("stale".into(), std::time::Instant::now() + std::time::Duration::from_secs(600)));
        assert_eq!(tauri::async_runtime::block_on(delete_event(&t, "primary", "abc", None)), Ok(()));
        assert_eq!(m.calls("DELETE "), 2);
        assert_eq!(m.calls("POST /token"), 1);
    }

    #[test]
    fn writable_calendars_are_owner_or_writer_primary_first() {
        let v = json!({ "items": [
            { "id": "team@group.calendar.google.com", "summary": "Team", "selected": true, "accessRole": "writer" },
            { "id": "en.usa#holiday@group.v.calendar.google.com", "summary": "Holidays", "selected": true, "accessRole": "reader" },
            { "id": "hidden@group.calendar.google.com", "summary": "Hidden", "accessRole": "writer" },
            { "id": "me@example.com", "summary": "me@example.com", "summaryOverride": "Personal", "primary": true, "accessRole": "owner" },
            { "id": "bad/id", "summary": "Bad", "accessRole": "owner" }
        ]});
        let out = parse_writable(&v);
        assert_eq!(
            out,
            vec![
                WritableCalendar { id: "me@example.com".into(), name: "Personal".into(), primary: true, source: "google" },
                WritableCalendar { id: "team@group.calendar.google.com".into(), name: "Team".into(), primary: false, source: "google" },
            ]
        );
    }

    #[test]
    fn writable_calendars_follow_the_day_grid_first_ten_rule() {
        // 10 ticked read-only calendars come first, so the writable ones after them (primary
        // included) are never read by the day grid and must not be offered.
        let mut items: Vec<Value> = (0..10)
            .map(|i| json!({ "id": format!("ro{i}@x.com"), "selected": true, "accessRole": "reader" }))
            .collect();
        items.push(json!({ "id": "late@x.com", "selected": true, "accessRole": "writer" }));
        items.push(json!({ "id": "me@x.com", "primary": true, "accessRole": "owner" }));
        let out = parse_writable(&json!({ "items": items }));
        assert!(out.is_empty(), "{out:?}");
        let mut items: Vec<Value> = vec![json!({ "id": "me@x.com", "primary": true, "accessRole": "owner" })];
        items.extend((0..9).map(|i| json!({ "id": format!("w{i}@x.com"), "selected": true, "accessRole": "writer" })));
        items.push(json!({ "id": "tenth@x.com", "selected": true, "accessRole": "writer" }));
        let out = parse_writable(&json!({ "items": items }));
        assert_eq!(out.len(), 10);
        assert!(out.iter().all(|c| c.id != "tenth@x.com"), "the 11th calendar is not read by the grid");
    }

    #[test]
    fn only_google_calendar_links_open() {
        let ok = |link: &str| calendar_link(link).is_some();
        // What is opened is the address that was checked, not the text it came in as.
        assert_eq!(
            calendar_link("https://calendar.google.com\\@example.org/x").as_deref(),
            Some("https://calendar.google.com/@example.org/x")
        );
        assert!(ok("https://www.google.com/calendar/event?eid=abc"));
        assert!(ok("https://calendar.google.com/calendar/u/0/r/eventedit/abc"));
        for bad in [
            "http://www.google.com/calendar/event?eid=abc",
            "https://www.google.com/search?q=x",
            "https://www.google.com.evil.com/calendar/x",
            "https://evil.com/calendar/event",
            "https://user@www.google.com/calendar/x",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "not a url",
        ] {
            assert!(!ok(bad), "{bad}");
        }
    }

    const EVENT: &str = "abc_20261215T023000Z";
    const CALENDAR: &str = "team@group.calendar.google.com";
    const VERSION: &str = "\"12345\"";

    fn current() -> Value {
        json!({
            "id":EVENT, "etag":VERSION, "status":"confirmed", "summary":"Original",
            "recurringEventId":"abc", "organizer":{"self":true},
            "start":{"dateTime":START}, "end":{"dateTime":END}, "location":"Room 1",
            "description":"<b>Keep formatting</b>", "extendedProperties":{"private":{"keep":"me"}}
        })
    }

    fn edit_mock(event: Value, patch_status: u16) -> super::super::tests::Mock {
        edit_mock_response(event, patch_status, "{}".into())
    }

    fn edit_mock_response(event: Value, patch_status: u16, response: String) -> super::super::tests::Mock {
        mock(move |head, _| {
            if let Some(token) = token_ok(head) {
                return token;
            }
            if !head.to_ascii_lowercase().contains("authorization: bearer tok\r\n") {
                return (401, "{}".into());
            }
            if head.starts_with("GET /cal/users/me/calendarList?") {
                return (200, json!({"items":[{"id":CALENDAR, "selected":true, "accessRole":"writer"}]}).to_string());
            }
            let base = format!("/cal/calendars/{CALENDAR}/events/{EVENT}?");
            if head.starts_with(&format!("GET {base}fields=")) {
                return (200, event.to_string());
            }
            if head.starts_with(&format!("PATCH {base}sendUpdates="))
                && head.to_ascii_lowercase().contains(&format!("if-match: {VERSION}\r\n"))
            {
                return (patch_status, response.clone());
            }
            (400, "{}".into())
        })
    }

    fn edit(m: &super::super::tests::Mock, changes: Value, notify: bool) -> Result<Option<String>, String> {
        let t = connected(m);
        with_scope(&t, &format!("{} {}", super::super::GOOGLE_SCOPE_LIST, super::super::GOOGLE_SCOPE_EVENTS));
        tauri::async_runtime::block_on(update_event(&t, CALENDAR, EVENT, VERSION, &changes, notify))
    }

    #[test]
    fn event_update_rights_follow_the_same_rules_at_listing_and_save() {
        let mut cases = vec![current()];
        for (key, value) in [
            ("etag", Value::Null), ("etag", json!("*")), ("status", json!("unknown")),
            ("eventType", json!("birthday")), ("endTimeUnspecified", json!(true)),
            ("attendeesOmitted", json!(true)), ("recurrence", json!(["RRULE:FREQ=DAILY"])),
            ("attendees", json!([null])), ("locked", json!(true)), ("organizer", json!({"self":false})),
            ("end", json!({"dateTime":START})), ("start", json!({"date":"2026-12-15"})),
            ("summary", json!(false)), ("location", json!(1)), ("description", json!({})),
        ] {
            let mut e = current();
            e[key] = value;
            cases.push(e);
        }
        let m = mock(move |head, _| {
            if let Some(token) = token_ok(head) {
                return token;
            }
            if head.starts_with("GET /cal/users/me/calendarList?") {
                return (200, json!({"items":[
                    {"id":CALENDAR,"selected":true,"accessRole":"owner"},
                    {"id":"read@example.com","selected":true,"accessRole":"reader"}
                ]}).to_string());
            }
            (200, json!({"items":cases}).to_string())
        });
        for scope in [EDIT, ""] {
            let t = connected(&m);
            with_scope(&t, scope);
            let day = tauri::async_runtime::block_on(super::super::events_for(&t, START, END)).unwrap();
            assert_eq!(day.events.len(), 32);
            for (i, entry) in day.events.iter().enumerate() {
                let dto = serde_json::to_value(entry).unwrap();
                assert_eq!(dto["canUpdate"], i == 0 && scope == EDIT, "event {i}");
            }
            assert!(day.events[1].can_move, "missing version should not change legacy drag eligibility");
            for index in [6, 7, 8] {
                assert!(!day.events[index].can_edit, "unsafe action on event {index}");
            }
            assert!(day.events[10].can_edit, "declining an invitation remains possible");
        }
    }

    #[test]
    fn save_can_replace_an_uncapped_title_and_detect_a_deleted_event_on_refresh() {
        let mut event = current();
        event["summary"] = json!("🟠".repeat(501));
        let m = edit_mock(event, 200);
        assert_eq!(edit(&m, json!({"title":"Shorter"}), false), Ok(None));
        assert_eq!(m.calls("PATCH "), 1);
        for status in [404, 410] {
            let m = mock(move |head, _| {
                if let Some(token) = token_ok(head) {
                    return token;
                }
                if head.starts_with("GET /cal/users/me/calendarList?") {
                    return (200, json!({"items":[{"id":CALENDAR,"selected":true,"accessRole":"writer"}]}).to_string());
                }
                (status, "{}".into())
            });
            assert_eq!(edit(&m, json!({"title":"New"}), false), Err("event_changed".into()));
            assert_eq!(m.calls("PATCH "), 0);
        }
    }

    #[test]
    fn save_only_patches_the_changed_fields_on_that_version_of_that_occurrence() {
        let m = edit_mock(current(), 200);
        assert_eq!(edit(&m, json!({"title":"New", "location":""}), false), Ok(None));
        let calls = m.log.lock().unwrap();
        assert_eq!(calls.len(), 4);
        assert!(calls[1].0.starts_with("GET /cal/users/me/calendarList?"));
        assert!(calls[2].0.starts_with(&format!("GET /cal/calendars/{CALENDAR}/events/{EVENT}?fields=")));
        assert!(calls[2].0.contains("attendeesOmitted") && calls[2].0.contains("recurrence"));
        assert_eq!(calls[3].0, format!("PATCH /cal/calendars/{CALENDAR}/events/{EVENT}?sendUpdates=none HTTP/1.1"));
        assert_eq!(serde_json::from_str::<Value>(&calls[3].1).unwrap(), json!({"summary":"New", "location":""}));
    }

    #[test]
    fn resize_returns_the_saved_version_for_undo_and_only_patches_the_times() {
        let saved = "\"67890\"";
        let m = edit_mock_response(current(), 200, json!({"id":EVENT, "etag":saved}).to_string());
        let earlier = "2026-12-15T09:00:00+07:00";
        let changes = json!({"start":earlier, "end":END, "timeZone":"Asia/Bangkok"});
        assert_eq!(edit(&m, changes, false), Ok(Some(saved.into())));
        assert_eq!(m.calls("PATCH "), 1);
        let calls = m.log.lock().unwrap();
        assert_eq!(serde_json::from_str::<Value>(&calls.last().unwrap().1).unwrap(), move_body(earlier, END, "Asia/Bangkok"));
    }

    #[test]
    fn save_succeeds_without_retry_when_the_response_has_no_usable_version() {
        for response in [
            "", "{", "{}", r#"{"etag":5}"#, r#"{"etag":"*"}"#, r#"{"etag":"W/\"abc\""}"#,
            r#"{"etag":"123"}"#, r#"{"id":"other","etag":"\"67890\""}"#,
        ] {
            let m = edit_mock_response(current(), 200, response.into());
            assert_eq!(edit(&m, json!({"title":"Edited"}), false), Ok(None));
            assert_eq!(m.calls("PATCH "), 1);
        }
    }

    #[test]
    fn save_escapes_plain_text_and_keeps_a_time_pair_together() {
        let m = edit_mock(current(), 200);
        let later = "2026-12-15T10:30:00+07:00";
        assert_eq!(edit(&m, json!({
            "title":"Original", "description":"A & B\n<em>2 > 1</em> 🧭", "location":"Dock & Pier",
            "start":START, "end":later, "timeZone":"Asia/Bangkok",
        }), false), Ok(None));
        let calls = m.log.lock().unwrap();
        assert_eq!(serde_json::from_str::<Value>(&calls.last().unwrap().1).unwrap(), json!({
            "description":"A &amp; B\n&lt;em&gt;2 &gt; 1&lt;/em&gt; 🧭", "location":"Dock & Pier",
            "start":{"dateTime":START,"timeZone":"Asia/Bangkok"}, "end":{"dateTime":later,"timeZone":"Asia/Bangkok"},
        }));
        assert_eq!(update_body(&json!({"description":""})), Ok(json!({"description":""})));
    }

    #[test]
    fn save_rechecks_the_guest_list_and_requires_confirmation_even_if_it_looks_empty_on_screen() {
        let mut event = current();
        event["attendees"] = json!([{"self":true}, {"email":"guest@example.com"}, {"resource":true}]);
        let m = edit_mock(event.clone(), 200);
        assert_eq!(edit(&m, json!({"title":"Edited"}), false), Err("guests_changed".into()));
        assert_eq!(m.calls("PATCH "), 0);
        assert_eq!(edit(&m, json!({"title":"Edited"}), true), Ok(None));
        assert_eq!(m.calls("?sendUpdates=all "), 1);
        assert_eq!(m.calls("PATCH "), 1);
        event["attendeesOmitted"] = json!(true);
        let hidden = edit_mock(event, 200);
        assert_eq!(edit(&hidden, json!({"title":"Edited"}), true), Err("read_only".into()));
        assert_eq!(hidden.calls("PATCH "), 0);
        let mut unknown = current();
        unknown.as_object_mut().unwrap().remove("organizer");
        unknown["attendees"] = json!([{"self":true}]);
        let m = edit_mock(unknown, 200);
        assert_eq!(edit(&m, json!({"title":"Edited"}), true), Err("read_only".into()));
        assert_eq!(m.calls("PATCH "), 0);
    }

    #[test]
    fn save_refuses_stale_events_and_never_retries_conflicts_or_ambiguous_failures() {
        for (field, value) in [("id", json!("abc")), ("etag", json!("\"new\"")), ("etag", Value::Null)] {
            let mut event = current();
            event[field] = value;
            let m = edit_mock(event, 200);
            assert_eq!(edit(&m, json!({"title":"Edit"}), false), Err("event_changed".into()));
            assert_eq!(m.calls("PATCH "), 0);
        }
        for (status, code) in [(412, "event_changed"), (403, "read_only"), (404, "event_changed"), (410, "event_changed"), (429, "rate_limited"), (500, "offline")] {
            let m = edit_mock(current(), status);
            assert_eq!(edit(&m, json!({"title":"Edit"}), false), Err(code.into()));
            assert_eq!(m.calls("PATCH "), 1);
        }
        let m = edit_mock(current(), 401);
        assert_eq!(edit(&m, json!({"title":"Edit"}), false), Err("forbidden".into()));
        assert_eq!(m.calls("POST /token"), 2);
        assert_eq!(m.calls("PATCH "), 2);
    }

    #[test]
    fn save_refuses_invitations_series_masters_and_uneditable_or_invalid_events() {
        for (field, value) in [
            ("organizer", json!({"email":"organizer@example.com"})), ("eventType", json!("fromGmail")),
            ("locked", json!(true)), ("status", json!("cancelled")), ("recurrence", json!(["RRULE:FREQ=DAILY"])),
            ("start", json!({"date":"2026-12-15"})), ("end", json!({"dateTime":START})), ("endTimeUnspecified", json!(true)),
        ] {
            let mut event = current();
            event[field] = value;
            let m = edit_mock(event, 200);
            assert_eq!(edit(&m, json!({"title":"Edited"}), true), Err("read_only".into()), "{field}");
            assert_eq!(m.calls("PATCH "), 0);
        }
        let m = edit_mock(current(), 200);
        let t = connected(&m);
        with_scope(&t, EDIT);
        assert_eq!(
            tauri::async_runtime::block_on(update_event(&t, "other@example.com", EVENT, VERSION, &json!({"title":"Edit"}), false)),
            Err("read_only".into())
        );
        assert_eq!(m.calls("/events/"), 0);
    }

    #[test]
    fn save_leaves_oversized_original_fields_alone_and_skips_a_no_op() {
        let mut event = current();
        event["description"] = json!("🕯".repeat(2001));
        event["location"] = json!("a".repeat(301));
        let m = edit_mock(event, 200);
        for changes in [json!({"description":""}), json!({"location":"Room 3"})] {
            assert_eq!(edit(&m, changes, false), Err("read_only".into()));
        }
        assert_eq!(edit(&m, json!({
            "title":"Original", "start":"2026-12-15T02:30:00Z", "end":"2026-12-15T03:00:00Z", "timeZone":"UTC"
        }), false), Ok(None));
        assert_eq!(m.calls("PATCH "), 0);
        assert_eq!(edit(&m, json!({"title":"Just the title"}), false), Ok(None));
        assert_eq!(m.calls("PATCH "), 1);
    }

    #[test]
    fn save_rejects_unsafe_versions_fields_and_times_before_authentication() {
        let m = mock(|_, _| (500, "{}".into()));
        let t = connected(&m);
        let go = |cal: &str, id: &str, tag: &str, changes: Value| {
            tauri::async_runtime::block_on(update_event(&t, cal, id, tag, &changes, false))
        };
        for tag in ["", "*", "W/\"123\"", "\"one\",\"two\"", "\"x\r\nInjected: 1\""] {
            assert_eq!(go(CALENDAR, EVENT, tag, json!({"title":"Edit"})), Err("event_changed".into()));
        }
        assert_eq!(go("../bad", EVENT, VERSION, json!({"title":"Edit"})), Err("bad_request".into()));
        assert_eq!(go(CALENDAR, "../bad", VERSION, json!({"title":"Edit"})), Err("bad_request".into()));
        for changes in [
            json!({}), json!([]), json!({"location":null}), json!({"title":"  "}), json!({"title":"x\nx"}),
            json!({"title":"x".repeat(501)}), json!({"location":"x".repeat(301)}), json!({"location":"x\t"}),
            json!({"description":"x".repeat(2001)}), json!({"description":"<".repeat(501)}), json!({"description":"\0"}),
            json!({"title":"abc","attendees":[]}), json!({"timeZone":"UTC"}), json!({"start":START,"end":END}),
            json!({"start":END,"end":START,"timeZone":"UTC"}), json!({"start":START,"end":END,"timeZone":"a b"}),
            json!({"start":START,"end":END,"timeZone":"Asia//Bangkok"}),
            json!({"start":START,"end":"2026-12-15T10:00:00+08:00","timeZone":"UTC"}),
            json!({"start":"2026-02-30T03:00:00Z","end":END,"timeZone":"UTC"}),
        ] {
            assert_eq!(go(CALENDAR, EVENT, VERSION, changes), Err("bad_request".into()));
        }
        assert!(update_body(&json!({
            "title":"🎯".repeat(500), "location":"🌊".repeat(300), "description":"&".repeat(400),
            "start":"2026-11-01T01:45:00-04:00", "end":"2026-11-01T01:15:00-05:00", "timeZone":"America/New_York",
        })).is_ok());
        assert_eq!(go(CALENDAR, EVENT, VERSION, json!({"title":"Valid"})), Err("no_edit_scope".into()));
        assert!(m.log.lock().unwrap().is_empty());
    }

    #[test]
    fn event_details_include_the_original_version_and_field_limits() {
        let raw = json!([
            { "id":"a", "etag": "\"235\"", "description":"🐘".repeat(2001), "location":"中".repeat(300),
              "start":{"dateTime":START}, "end":{"dateTime":END} },
            { "id":"b", "location":"🗺".repeat(301), "description":"a".repeat(2000),
              "start":{"dateTime":START}, "end":{"dateTime":END} }
        ]);
        let out = serde_json::to_value(super::super::parse_events(raw.as_array().unwrap(), 0, false, false)).unwrap();
        assert_eq!(out[0]["etag"], "\"235\"");
        assert_eq!(out[0]["descriptionTruncated"], true);
        assert_eq!(out[0]["description"].as_str().unwrap().chars().count(), 2000);
        assert_eq!(out[0]["locationTruncated"], false);
        assert_eq!(out[1]["etag"], "");
        assert_eq!(out[1]["descriptionTruncated"], false);
        assert_eq!(out[1]["locationTruncated"], true);
    }

    #[test]
    fn events_carry_calendar_details_and_edit_rights() {
        let m = mock(|head, _| {
            let line = head.lines().next().unwrap_or("");
            if line.starts_with("POST /token") {
                (200, r#"{"access_token":"tok","expires_in":3600}"#.into())
            } else if line.contains("/cal/users/me/calendarList") {
                (200, r#"{"items":[
                    {"id":"me@example.com","primary":true,"summary":"me@example.com","summaryOverride":"Personal","accessRole":"owner"},
                    {"id":"hol@group.v.calendar.google.com","selected":true,"summary":"Holidays","accessRole":"reader"}]}"#.into())
            } else if line.contains("/cal/calendars/me%40example.com/") || line.contains("/cal/calendars/me@example.com/") {
                (200, r#"{"items":[{"id":"e1_20261215T020000Z","summary":"Standup","htmlLink":"https://www.google.com/calendar/event?eid=x","location":"Room 1","description":"<b>Agenda</b>","start":{"dateTime":"2026-12-15T09:00:00+07:00"},"end":{"dateTime":"2026-12-15T09:15:00+07:00"}}]}"#.into())
            } else {
                (200, r#"{"items":[{"id":"h1","summary":"Christmas","start":{"date":"2026-12-25"},"end":{"date":"2026-12-26"}}]}"#.into())
            }
        });
        let t = connected(&m);
        with_scope(&t, EDIT);
        let ev = tauri::async_runtime::block_on(super::super::events_for(&t, "2026-12-15T00:00:00Z", "2026-12-16T00:00:00Z")).unwrap();
        let s = ev.events.iter().find(|e| e.title == "Standup").unwrap();
        assert_eq!((s.calendar_id.as_str(), s.calendar_name.as_str(), s.can_edit), ("me@example.com", "Personal", true));
        assert_eq!(s.html_link, "https://www.google.com/calendar/event?eid=x");
        assert_eq!((s.location.as_str(), s.description.as_str()), ("Room 1", "<b>Agenda</b>"));
        let h = ev.events.iter().find(|e| e.title == "Christmas").unwrap();
        assert_eq!((h.calendar_name.as_str(), h.can_edit), ("Holidays", false));
    }

    #[test]
    fn can_edit_follows_the_granted_scope() {
        use super::super::scope_allows_edit;
        assert!(scope_allows_edit(EDIT));
        assert!(scope_allows_edit("https://www.googleapis.com/auth/calendar"));
        assert!(!scope_allows_edit("https://www.googleapis.com/auth/calendar.readonly"));
        assert!(!scope_allows_edit(""));
        // The status the webview gets: connected plus the scope.
        let m = mock(|_, _| (200, "{}".into()));
        let t = connected(&m);
        assert!(!tauri::async_runtime::block_on(t.google_status_full()).2, "old bundle: no scope");
        with_scope(&t, EDIT);
        assert!(tauri::async_runtime::block_on(t.google_status_full()).2);
        // An old keychain item without the field loads with an empty scope.
        let old: GoogleBundle = serde_json::from_str(r#"{"refresh_token":"r","email":"a@b.c"}"#).unwrap();
        assert_eq!(old.scope, "");
    }
}
