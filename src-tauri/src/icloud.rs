//! iCloud calendars on the day view, on Mac and Windows: CalDAV (RFC 4791) with the user's Apple
//! Account email and an app-specific password. Declared as a child of today.rs.
//!
//! - The password lives in the Keychain or the Credential Manager and goes only to Apple's own
//!   calendar servers over https (`allowed`). Addresses the server sends back are checked the
//!   same way before anything is sent to them, and redirects are not followed.
//! - Something that isn't shaped like an app-specific password never leaves the computer: people
//!   type their Apple Account password there by mistake.
//! - Apple works out repeating events (`expand`), so every occurrence arrives on its own.
//! - An id is "icloud:" and the path on the server, plus "#_" and the occurrence for a series, or
//!   "#" and the start for anything else (`ics::first_of` says why).
//!   The commands in calendar_edit.rs hand anything with that prefix over to this file.
//! - A save reads the file first, needs the version the user saw, and sends it as If-Match.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, Local, NaiveDate, Utc};
use quick_xml::events::Event;
use quick_xml::name::ResolveResult;
use quick_xml::NsReader;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;
use tauri_plugin_http::reqwest::Method;
use url::Url;

use super::calendar_edit::{update_body, valid_datetime, valid_etag, WritableCalendar, MAX_TITLE_CHARS};
use super::ics::{self, Comp, Span, When};
use super::{capped, exceeds_limit, looks_like_email, net_error, status_error, vault, DayEvents, EventOut, Today};
use super::{MAX_CALENDAR_NAME_CHARS, MAX_DESCRIPTION_CHARS, MAX_LOCATION_CHARS};

pub const ROOT: &str = "https://caldav.icloud.com/";
const SERVICE: &str = "com.mathiass.focusbox.icloud";
const USER: &str = "account";
const PREFIX: &str = "icloud:";
/// The day grid's tints go by a calendar's number. Google's own ones come first.
const FIRST_TINT: usize = 2;
const MAX_CALENDARS: usize = 20;
const MAX_REPLY: usize = 8 * 1024 * 1024;

const DAV: &str = "DAV:";
const CAL: &str = "urn:ietf:params:xml:ns:caldav";
const APPLE: &str = "http://apple.com/ns/ical/";

/// What the credential store holds. No Debug: it would print the password.
#[derive(Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct ICloudBundle {
    #[serde(default)]
    email: String,
    #[serde(default)]
    password: String,
    /// Apple refused the password in this run: Settings asks for a new one. Not saved, and the
    /// password is kept: Apple never shows it again, and a fault on Apple's side looks the same.
    #[serde(skip)]
    refused: bool,
    /// Calendars left out of the day: the last part of their address, to stay well under the
    /// size limit of the Windows store.
    #[serde(default)]
    hidden: Vec<String>,
}

#[derive(Clone)]
struct Login {
    email: String,
    password: String,
}

/// Where the account's calendars are, and the addresses that mean the user. Asked once per run:
/// Apple can move an account to another of its servers.
#[derive(Clone)]
pub struct Home {
    email: String,
    url: Url,
    me: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
struct Calendar {
    path: String,
    name: String,
    writable: bool,
    order: i64,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct ICloudCalendar {
    pub id: String,
    pub name: String,
    pub shown: bool,
}

pub fn owns(id: &str) -> bool {
    id.starts_with(PREFIX)
}

// ---------------------------------------------------------------------------------------
// The account
// ---------------------------------------------------------------------------------------

/// "abcd-efgh-ijkl-mnop", also pasted with spaces or without the dashes. None for anything else.
fn app_password(typed: &str) -> Option<String> {
    let letters: String = typed.chars().filter(|c| !c.is_whitespace() && *c != '-').collect();
    if letters.len() != 16 || !letters.bytes().all(|b| b.is_ascii_alphabetic()) {
        return None;
    }
    let l = letters.to_ascii_lowercase();
    Some([&l[..4], &l[4..8], &l[8..12], &l[12..]].join("-"))
}

async fn bundle(t: &Arc<Today>) -> Result<ICloudBundle, String> {
    if let Some(b) = t.icloud.peek() {
        return Ok(b);
    }
    let me = t.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _gate = me.keychain_gate.lock().map_err(|e| e.to_string())?;
        if let Some(b) = me.icloud.peek() {
            return Ok(b);
        }
        let b: ICloudBundle =
            vault::get(SERVICE, USER)?.map(|raw| serde_json::from_str(&raw).unwrap_or_default()).unwrap_or_default();
        me.icloud.put(b.clone());
        Ok(b)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Store the account. Only while holding `icloud_gate`: read, change and save belong together, or
/// a change that is still being written could bring back an account that was just forgotten.
async fn save(t: &Arc<Today>, b: ICloudBundle) -> Result<(), String> {
    let raw = serde_json::to_string(&b).map_err(|e| e.to_string())?;
    let empty = b == ICloudBundle::default();
    tauri::async_runtime::spawn_blocking(move || if empty { vault::clear(SERVICE, USER) } else { vault::set(SERVICE, USER, &raw) })
        .await
        .map_err(|e| e.to_string())??;
    t.icloud.put(b);
    Ok(())
}

/// "disconnected", "connected" or "reconnect", and the account.
pub async fn status(t: &Arc<Today>) -> (String, Option<String>) {
    let b = bundle(t).await.unwrap_or_default();
    if b.password.is_empty() {
        ("disconnected".into(), None)
    } else if b.refused {
        ("reconnect".into(), None)
    } else {
        ("connected".into(), Some(b.email))
    }
}

pub async fn is_connected(t: &Arc<Today>) -> bool {
    status(t).await.0 == "connected"
}

async fn login(t: &Arc<Today>) -> Result<Login, String> {
    let b = bundle(t).await?;
    if b.password.is_empty() || b.refused {
        return Err(if b.refused { "reconnect" } else { "not_connected" }.into());
    }
    Ok(Login { email: b.email, password: b.password })
}

/// Apple refused the saved password: stop using it and ask for a new one. Not when the user has
/// connected again in the meantime.
async fn checked<T>(t: &Arc<Today>, who: &Login, r: Result<T, String>) -> Result<T, String> {
    if !matches!(&r, Err(e) if e == "auth") {
        return r;
    }
    let _one = t.icloud_gate.lock().await;
    let mut b = bundle(t).await?;
    if b.password == who.password && b.email == who.email {
        b.refused = true;
        t.icloud.put(b);
    }
    Err("reconnect".into())
}

/// Returns "ok", "auth" (Apple refused it), "bad_email", "not_app_password", or "cancelled" when the
/// account was disconnected meanwhile. Without an email and a password it tries the saved ones again.
pub async fn connect(t: &Arc<Today>, email: &str, password: &str) -> Result<String, String> {
    let round = t.icloud_gen.load(Ordering::SeqCst);
    let saved = bundle(t).await?;
    let who = if email.is_empty() && password.is_empty() && !saved.password.is_empty() {
        Login { email: saved.email, password: saved.password }
    } else {
        let email = email.trim().to_string();
        if !looks_like_email(&email) || email.contains(':') {
            return Ok("bad_email".into());
        }
        let Some(password) = app_password(password) else { return Ok("not_app_password".into()) };
        Login { email, password }
    };
    let found = async {
        let home = discover(t, &who).await?;
        calendars(t, &who, &home).await?;
        Ok::<_, String>(home)
    };
    let home = match found.await {
        Ok(h) => h,
        Err(e) if e == "auth" || e == "forbidden" => return Ok("auth".into()),
        Err(e) if e == "moved" || e == "not_found" => return Err("bad_response".into()),
        Err(e) => return Err(e),
    };
    let _one = t.icloud_gate.lock().await;
    if t.icloud_gen.load(Ordering::SeqCst) != round {
        return Ok("cancelled".into());
    }
    let before = bundle(t).await?;
    let hidden = if before.email.eq_ignore_ascii_case(&who.email) { before.hidden } else { Vec::new() };
    save(t, ICloudBundle { email: who.email, password: who.password, refused: false, hidden }).await?;
    if let Ok(mut slot) = t.icloud_home.lock() {
        *slot = Some(home);
    }
    Ok("ok".into())
}

/// Forget the account and the password here. The password itself stays valid at Apple until the
/// user takes it back there: no one else can do that.
pub(crate) async fn disconnect(t: &Arc<Today>) -> Result<(), String> {
    t.icloud_gen.fetch_add(1, Ordering::SeqCst);
    let _one = t.icloud_gate.lock().await;
    if let Ok(mut slot) = t.icloud_home.lock() {
        *slot = None;
    }
    save(t, ICloudBundle::default()).await
}

// ---------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------

/// Apple's calendar servers: caldav.icloud.com and pNN-caldav.icloud.com (icloud.com.cn for
/// accounts in China).
fn apple_host(host: &str) -> bool {
    let Some(name) = host.strip_suffix(".icloud.com").or_else(|| host.strip_suffix(".icloud.com.cn")) else { return false };
    let shard = name.strip_prefix('p').and_then(|n| n.strip_suffix("-caldav"));
    name == "caldav" || shard.is_some_and(|n| (1..=4).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit()))
}

/// Whether the password may be sent there.
fn allowed(t: &Today, url: &Url) -> bool {
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if t.icloud_url != ROOT {
        // The tests' own server.
        return Url::parse(&t.icloud_url).is_ok_and(|root| root.origin() == url.origin());
    }
    url.scheme() == "https" && url.port().is_none() && url.host_str().is_some_and(apple_host)
}

struct Reply {
    status: u16,
    etag: Option<String>,
    body: Vec<u8>,
}

async fn send(t: &Arc<Today>, who: &Login, method: &str, url: &Url, headers: &[(&str, &str)], body: &str) -> Result<Reply, String> {
    if !allowed(t, url) {
        return Err("bad_response".into());
    }
    let method = Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;
    let mut tries = 0;
    loop {
        let mut req = t.dav.request(method.clone(), url.clone()).basic_auth(&who.email, Some(&who.password));
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        if !body.is_empty() {
            req = req.body(body.to_string());
        }
        let mut r = req.send().await.map_err(net_error)?;
        let status = r.status().as_u16();
        if status == 401 {
            // Nothing was done yet, so asking again is safe. One refusal alone doesn't sign out.
            tries += 1;
            if tries < 2 {
                pause(Duration::from_millis(if cfg!(test) { 10 } else { 1200 })).await;
                continue;
            }
            return Err("auth".into());
        }
        let etag = r.headers().get("etag").and_then(|v| v.to_str().ok()).map(str::to_string);
        let mut body = Vec::new();
        while let Some(part) = r.chunk().await.map_err(net_error)? {
            if body.len() + part.len() > MAX_REPLY {
                return Err("bad_response".into());
            }
            body.extend_from_slice(&part);
        }
        return Ok(Reply { status, etag, body });
    }
}

async fn pause(d: Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(d)).await;
}

/// PROPFIND or REPORT: the parts of the answer, one per address.
async fn query(t: &Arc<Today>, who: &Login, method: &str, url: &Url, depth: &str, body: &str) -> Result<Vec<Found>, String> {
    let headers = [("Content-Type", "application/xml; charset=utf-8"), ("Depth", depth)];
    let r = send(t, who, method, url, &headers, body).await?;
    match r.status {
        207 => read_multistatus(&r.body).ok_or_else(|| "bad_response".into()),
        300..=399 => Err("moved".into()),
        200..=299 => Err("bad_response".into()),
        403 => Err("forbidden".into()),
        404 => Err("not_found".into()),
        s => Err(status_error(s)),
    }
}

// ---- XML: by namespace and name, never by prefix ----

#[derive(Default, Debug)]
struct El {
    ns: String,
    name: String,
    /// The `name` attribute (a calendar's component set).
    label: String,
    text: String,
    kids: Vec<El>,
}

impl El {
    fn is(&self, ns: &str, name: &str) -> bool {
        self.ns == ns && self.name == name
    }
    fn kid(&self, ns: &str, name: &str) -> Option<&El> {
        self.kids.iter().find(|k| k.is(ns, name))
    }
    fn all<'a>(&'a self, ns: &'a str, name: &'a str) -> impl Iterator<Item = &'a El> + 'a {
        self.kids.iter().filter(move |k| k.is(ns, name))
    }
}

/// One <response>: its address and the properties the server had.
struct Found {
    href: String,
    props: El,
}

impl Found {
    fn get(&self, ns: &str, name: &str) -> Option<&El> {
        self.props.kid(ns, name)
    }
    fn href_in(&self, ns: &str, name: &str) -> Option<&str> {
        self.get(ns, name)?.kid(DAV, "href").map(|h| h.text.trim()).filter(|h| !h.is_empty())
    }
}

fn read_xml(body: &[u8]) -> Option<El> {
    let mut reader = NsReader::from_reader(body);
    let mut buf = Vec::new();
    let mut open = vec![El::default()];
    loop {
        let (ns, event) = reader.read_resolved_event_into(&mut buf).ok()?;
        let ns = match ns {
            ResolveResult::Bound(n) => String::from_utf8_lossy(n.as_ref()).into_owned(),
            _ => String::new(),
        };
        match event {
            Event::Start(e) | Event::Empty(e) if open.len() > 32 => {
                let _ = e;
                return None;
            }
            Event::Start(e) => open.push(element(ns, &e)),
            Event::Empty(e) => open.last_mut()?.kids.push(element(ns, &e)),
            Event::End(_) => {
                let done = open.pop()?;
                open.last_mut()?.kids.push(done);
            }
            Event::Text(e) => open.last_mut()?.text.push_str(&e.decode().ok()?),
            Event::CData(e) => open.last_mut()?.text.push_str(&e.decode().ok()?),
            Event::GeneralRef(e) => {
                let c = match e.resolve_char_ref().ok()? {
                    Some(c) => c,
                    None => match e.decode().ok()?.as_ref() {
                        "amp" => '&',
                        "lt" => '<',
                        "gt" => '>',
                        "quot" => '"',
                        "apos" => '\'',
                        _ => return None,
                    },
                };
                open.last_mut()?.text.push(c);
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    let mut top = open.pop().filter(|_| open.is_empty())?;
    (top.kids.len() == 1).then(|| top.kids.remove(0))
}

fn element(ns: String, e: &quick_xml::events::BytesStart) -> El {
    let label = e
        .attributes()
        .flatten()
        .find(|a| a.key.as_ref() == b"name")
        .map(|a| String::from_utf8_lossy(&a.value).into_owned())
        .unwrap_or_default();
    El { ns, name: String::from_utf8_lossy(e.local_name().as_ref()).into_owned(), label, ..El::default() }
}

fn read_multistatus(body: &[u8]) -> Option<Vec<Found>> {
    let root = read_xml(body).filter(|r| r.is(DAV, "multistatus"))?;
    let mut out = Vec::new();
    for mut r in root.kids.into_iter().filter(|k| k.is(DAV, "response")) {
        let href = r.kid(DAV, "href")?.text.trim().to_string();
        let mut props = El::default();
        for p in r.kids.iter_mut().filter(|k| k.is(DAV, "propstat")) {
            let ok = p.kid(DAV, "status").is_none_or(|s| s.text.split_whitespace().nth(1) == Some("200"));
            for prop in p.kids.iter_mut().filter(|k| ok && k.is(DAV, "prop")) {
                props.kids.append(&mut prop.kids);
            }
        }
        out.push(Found { href, props });
    }
    Some(out)
}

// ---- where everything is ----

async fn discover(t: &Arc<Today>, who: &Login) -> Result<Home, String> {
    let root = Url::parse(&t.icloud_url).map_err(|e| e.to_string())?;
    let ask = r#"<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>"#;
    let found = query(t, who, "PROPFIND", &root, "0", ask).await?;
    let principal = found.iter().find_map(|f| f.href_in(DAV, "current-user-principal")).ok_or("bad_response")?;
    let principal = root.join(principal).map_err(|_| "bad_response")?;
    let ask = r#"<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/><c:calendar-user-address-set/></d:prop></d:propfind>"#;
    let found = query(t, who, "PROPFIND", &principal, "0", ask).await?;
    let home = found.iter().find_map(|f| f.href_in(CAL, "calendar-home-set")).ok_or("bad_response")?;
    let mut url = principal.join(home).map_err(|_| "bad_response")?;
    if !url.path().ends_with('/') {
        let path = format!("{}/", url.path());
        url.set_path(&path);
    }
    if !allowed(t, &url) || url.path() == "/" {
        return Err("bad_response".into());
    }
    let mut me = vec![address(&format!("mailto:{}", who.email))];
    for set in found.iter().filter_map(|f| f.get(CAL, "calendar-user-address-set")) {
        me.extend(set.all(DAV, "href").map(|h| address(&h.text)).filter(|a| !a.is_empty()));
    }
    Ok(Home { email: who.email.clone(), url, me })
}

async fn home(t: &Arc<Today>, who: &Login) -> Result<Home, String> {
    if let Some(h) = t.icloud_home.lock().ok().and_then(|g| g.clone()).filter(|h| h.email == who.email) {
        return Ok(h);
    }
    let h = discover(t, who).await?;
    if let Ok(mut slot) = t.icloud_home.lock() {
        *slot = Some(h.clone());
    }
    Ok(h)
}

/// An address the same way however it is written.
fn address(a: &str) -> String {
    a.trim().trim_end_matches('/').to_lowercase()
}

/// A path on the account's own server. Refuses anything that would end up somewhere else.
fn place(t: &Today, home: &Home, path: &str) -> Result<Url, String> {
    let url = home.url.join(path).map_err(|_| "bad_request")?;
    let same = url.path() == path && url.query().is_none() && url.fragment().is_none();
    if same && path.starts_with(home.url.path()) && url.origin() == home.url.origin() && allowed(t, &url) {
        Ok(url)
    } else {
        Err("bad_request".into())
    }
}

/// The last part of a calendar's path, which names it within the account.
fn segment(path: &str) -> &str {
    path.trim_end_matches('/').rsplit('/').next().unwrap_or("")
}

/// Calendars with events, in the user's own order. Reminders lists are left out.
async fn calendars(t: &Arc<Today>, who: &Login, home: &Home) -> Result<Vec<Calendar>, String> {
    let ask = format!(
        r#"<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="{CAL}" xmlns:a="{APPLE}"><d:prop><d:displayname/><d:resourcetype/><d:current-user-privilege-set/><c:supported-calendar-component-set/><a:calendar-order/></d:prop></d:propfind>"#
    );
    let mut out: Vec<Calendar> = Vec::new();
    for f in query(t, who, "PROPFIND", &home.url, "1", &ask).await? {
        let events = f.get(CAL, "supported-calendar-component-set").is_none_or(|s| s.all(CAL, "comp").any(|c| c.label == "VEVENT"));
        let is_calendar = f.get(DAV, "resourcetype").is_some_and(|r| r.kid(CAL, "calendar").is_some());
        let Some(url) = home.url.join(&f.href).ok().filter(|u| is_calendar && events && place(t, home, u.path()).is_ok()) else { continue };
        let path = if url.path().ends_with('/') { url.path().to_string() } else { format!("{}/", url.path()) };
        let writable = f.get(DAV, "current-user-privilege-set").is_none_or(|s| {
            s.all(DAV, "privilege").any(|p| ["all", "write", "write-content"].iter().any(|n| p.kid(DAV, n).is_some()))
        });
        let name = f.get(DAV, "displayname").map(|n| n.text.trim()).filter(|n| !n.is_empty()).unwrap_or("Calendar");
        let order = f.get(APPLE, "calendar-order").and_then(|o| o.text.trim().parse().ok()).unwrap_or(i64::MAX);
        out.push(Calendar { path, name: capped(Some(name), MAX_CALENDAR_NAME_CHARS), writable, order });
    }
    out.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.path.cmp(&b.path)));
    Ok(out)
}

async fn shown(t: &Arc<Today>, who: &Login, home: &Home) -> Result<Vec<Calendar>, String> {
    let hidden = bundle(t).await?.hidden;
    let mut all = calendars(t, who, home).await?;
    all.retain(|c| !hidden.iter().any(|h| h == segment(&c.path)));
    Ok(all)
}

// ---------------------------------------------------------------------------------------
// Reading a day
// ---------------------------------------------------------------------------------------

struct Window {
    from: DateTime<Utc>,
    to: DateTime<Utc>,
}

impl Window {
    fn new(time_min: &str, time_max: &str) -> Result<Window, String> {
        let read = |s: &str| DateTime::parse_from_rfc3339(s).ok().filter(|_| valid_datetime(s)).map(|d| d.with_timezone(&Utc));
        match (read(time_min), read(time_max)) {
            (Some(from), Some(to)) if from < to && to - from <= chrono::Duration::days(366) => Ok(Window { from, to }),
            _ => Err("bad_request".into()),
        }
    }

    /// The server compares all-day events in its own time zone, so yesterday's can come along.
    fn holds(&self, s: &Span) -> bool {
        match *s {
            Span::Timed(a, b) => a < self.to && (b > self.from || a >= self.from),
            Span::Days(a, b) => {
                let day = |d: DateTime<Utc>| -> NaiveDate { d.with_timezone(&Local).date_naive() };
                a <= day(self.to - chrono::Duration::seconds(1)) && b > day(self.from)
            }
        }
    }
}

/// Who an event involves, seen from the user.
struct People {
    /// Nobody else runs it, as far as can be told for certain.
    ours: bool,
    guests: usize,
    declined: bool,
}

fn people(ev: &Comp, me: &[String]) -> People {
    let is_me = |l: &ics::Line| {
        let email = l.param("EMAIL").map(|e| address(&format!("mailto:{e}")));
        me.contains(&address(&l.value)) || email.is_some_and(|e| me.contains(&e))
    };
    let all: Vec<&ics::Line> = ev.lines("ATTENDEE").collect();
    let runs = ev.line("ORGANIZER").map(is_me);
    let ours = runs.unwrap_or(all.is_empty());
    let room = |l: &ics::Line| matches!(l.param("CUTYPE"), Some("ROOM" | "RESOURCE"));
    People {
        ours,
        guests: if ours { all.iter().filter(|l| !is_me(l) && !room(l)).count() } else { 0 },
        declined: all.iter().any(|l| is_me(l) && l.param("PARTSTAT").is_some_and(|p| p.eq_ignore_ascii_case("DECLINED"))),
    }
}

fn html(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// One event as the day view takes it. Ok(None): not for this day. Err: it can't be read with
/// certainty, and the app says that something is missing.
fn event_out(ev: &Comp, path: &str, etag: &str, cal: &Calendar, tint: usize, me: &[String], w: &Window) -> Result<Option<EventOut>, ()> {
    let who = people(ev, me);
    if who.declined || ev.line("STATUS").is_some_and(|s| s.value.trim().eq_ignore_ascii_case("CANCELLED")) {
        return Ok(None);
    }
    if ev.line("RRULE").is_some() || ev.line("RDATE").is_some() {
        return Err(()); // the server didn't work out the occurrences
    }
    let span = ics::span(ev).ok_or(())?;
    if !w.holds(&span) {
        return Ok(None);
    }
    let stamp = |name: &str| ev.line(name).map(|l| When::of(l).and_then(|r| r.stamp()).ok_or(()));
    let mark = match stamp("RECURRENCE-ID") {
        Some(day) => format!("#_{}", day?),
        None => format!("#{}", stamp("DTSTART").ok_or(())??),
    };
    let (start, end, all_day) = match span {
        Span::Timed(a, b) => (a.format("%Y-%m-%dT%H:%M:%SZ").to_string(), b.format("%Y-%m-%dT%H:%M:%SZ").to_string(), false),
        Span::Days(a, b) => (a.to_string(), b.to_string(), true),
    };
    let mine = cal.writable && who.ours;
    // Apple writes a place's name and its address on lines of their own; the app shows one line.
    let line = |t: String, gap: &str| t.lines().map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join(gap);
    let location = ev.text("LOCATION").map(|t| line(t, ", "));
    let description = ev.text("DESCRIPTION");
    Ok(Some(EventOut {
        id: format!("{PREFIX}{path}{mark}"),
        etag: etag.to_string(),
        title: ev.text("SUMMARY").map(|t| line(t, " ")).filter(|s| !s.is_empty()).unwrap_or_else(|| "(no title)".into()),
        can_update: mine && valid_etag(etag) && !all_day && matches!(span, Span::Timed(a, b) if a < b),
        start,
        end,
        all_day,
        busy: !ev.line("TRANSP").is_some_and(|l| l.value.trim().eq_ignore_ascii_case("TRANSPARENT")),
        focus_time: false,
        calendar: tint,
        calendar_id: format!("{PREFIX}{}", cal.path),
        calendar_name: cal.name.clone(),
        can_edit: mine,
        html_link: String::new(),
        location: capped(location.as_deref(), MAX_LOCATION_CHARS),
        location_truncated: exceeds_limit(location.as_deref(), MAX_LOCATION_CHARS),
        // Google sends HTML and the app reads notes that way. These are plain text.
        description: html(&capped(description.as_deref(), MAX_DESCRIPTION_CHARS)),
        description_truncated: exceeds_limit(description.as_deref(), MAX_DESCRIPTION_CHARS),
        guests: who.guests,
        can_move: mine,
    }))
}

/// One calendar's events. The flag says that something in it could not be read.
async fn calendar_day(t: &Arc<Today>, who: &Login, home: &Home, cal: &Calendar, tint: usize, w: &Window) -> Result<(Vec<EventOut>, bool), String> {
    let (from, to) = (w.from.format("%Y%m%dT%H%M%SZ"), w.to.format("%Y%m%dT%H%M%SZ"));
    let ask = format!(
        r#"<?xml version="1.0" encoding="utf-8"?><c:calendar-query xmlns:d="DAV:" xmlns:c="{CAL}"><d:prop><d:getetag/><c:calendar-data><c:expand start="{from}" end="{to}"/></c:calendar-data></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="{from}" end="{to}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>"#
    );
    let url = place(t, home, &cal.path)?;
    let mut out = Vec::new();
    let mut missing = false;
    for f in query(t, who, "REPORT", &url, "1", &ask).await? {
        let path = home.url.join(&f.href).ok().map(|u| u.path().to_string()).filter(|p| p.starts_with(&cal.path));
        let etag = f.get(DAV, "getetag").map(|e| e.text.trim().to_string()).unwrap_or_default();
        let file = f.get(CAL, "calendar-data").and_then(|d| ics::parse(d.text.as_bytes()));
        let (Some(path), Some(file)) = (path, file) else {
            missing = true;
            continue;
        };
        for ev in file.events() {
            match event_out(ev, &path, &etag, cal, tint, &home.me, w) {
                Ok(e) => out.extend(e),
                Err(()) => missing = true,
            }
        }
    }
    Ok((out, missing))
}

async fn day(t: &Arc<Today>, who: &Login, w: Window) -> Result<DayEvents, String> {
    let home = home(t, who).await?;
    let mut cals = match shown(t, who, &home).await {
        // Apple may have moved the account: ask once where it is now.
        Err(e) if e == "not_found" || e == "forbidden" || e == "moved" => {
            if let Ok(mut slot) = t.icloud_home.lock() {
                *slot = None;
            }
            return Err("offline".into());
        }
        r => r?,
    };
    let mut out = DayEvents { events: Vec::new(), unread: Vec::new() };
    out.unread.extend(cals.drain(MAX_CALENDARS.min(cals.len())..).map(|c| c.name));
    let w = Arc::new(w);
    let jobs: Vec<_> = cals
        .into_iter()
        .enumerate()
        .map(|(i, cal)| {
            let label = cal.name.clone();
            let (t, who, home, w) = (t.clone(), who.clone(), home.clone(), w.clone());
            (label, tauri::async_runtime::spawn(async move { calendar_day(&t, &who, &home, &cal, FIRST_TINT + i, &w).await }))
        })
        .collect();
    let (mut read, mut failed) = (0, None);
    for (name, job) in jobs {
        // One calendar that can't be read, whatever the reason, doesn't take the others along.
        match job.await.unwrap_or_else(|_| Err("bad_response".into())) {
            Ok((events, missing)) => {
                read += 1;
                out.events.extend(events);
                if missing {
                    out.unread.push(name);
                }
            }
            Err(e) if e == "auth" => return Err(e),
            Err(e) => {
                failed = Some(e);
                out.unread.push(name);
            }
        }
    }
    match failed {
        Some(e) if read == 0 => Err(e),
        _ => Ok(out),
    }
}

pub async fn events_for(t: &Arc<Today>, time_min: &str, time_max: &str) -> Result<DayEvents, String> {
    let w = Window::new(time_min, time_max)?;
    let who = login(t).await?;
    let r = day(t, &who, w).await;
    checked(t, &who, r).await
}

/// Calendars new events can go into, in the user's order.
pub async fn writable(t: &Arc<Today>) -> Result<Vec<WritableCalendar>, String> {
    let who = login(t).await?;
    let r = async {
        let home = home(t, &who).await?;
        shown(t, &who, &home).await
    }
    .await;
    let all = checked(t, &who, r).await?;
    Ok(all
        .into_iter()
        .take(MAX_CALENDARS)
        .filter(|c| c.writable)
        .map(|c| WritableCalendar { id: format!("{PREFIX}{}", c.path), name: c.name, primary: false, source: "icloud" })
        .collect())
}

// ---------------------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------------------

/// What an event id means.
#[derive(Debug, PartialEq)]
struct Target {
    path: String,
    /// The occurrence of a series.
    at: Option<When>,
    /// The start of an event that didn't say it belongs to a series.
    seen: Option<When>,
}

impl Target {
    fn occurrence(&self, file: &Comp) -> Option<When> {
        self.at.or_else(|| ics::first_of(file, self.seen))
    }
}

fn target(calendar_id: &str, event_id: &str) -> Result<Target, String> {
    let rest = event_id.strip_prefix(PREFIX).filter(|r| r.len() <= 1000).ok_or("bad_request")?;
    let (path, at, seen) = match rest.split_once('#') {
        Some((path, stamp)) => {
            let day = When::from_stamp(stamp.trim_start_matches('_')).ok_or("bad_request")?;
            if stamp.starts_with('_') { (path, Some(day), None) } else { (path, None, Some(day)) }
        }
        None => (rest, None, None),
    };
    // Taking back a new event has the calendar as "the main one".
    let inside = match calendar_id.strip_prefix(PREFIX) {
        Some(cal) => cal.ends_with('/') && path.len() > cal.len() && path.starts_with(cal),
        None => calendar_id == "primary",
    };
    if !inside || path.ends_with('/') || path.chars().any(|c| c.is_control() || c.is_whitespace() || matches!(c, '\\' | '?')) {
        return Err("bad_request".into());
    }
    Ok(Target { path: path.to_string(), at, seen })
}

fn write_error(status: u16) -> String {
    match status {
        404 | 409 | 410 | 412 => "event_changed".into(),
        403 | 405 => "read_only".into(),
        s => status_error(s),
    }
}

const ICS: (&str, &str) = ("Content-Type", "text/calendar; charset=utf-8");

/// The file as it is on the server now, and its version.
async fn read_file(t: &Arc<Today>, who: &Login, url: &Url) -> Result<Option<(Comp, String)>, String> {
    let r = send(t, who, "GET", url, &[], "").await?;
    match r.status {
        200 => {
            let etag = r.etag.filter(|e| valid_etag(e)).ok_or("read_only")?;
            let file = ics::parse(&r.body).ok_or("read_only")?;
            Ok(Some((file, etag)))
        }
        404 | 410 => Ok(None),
        s => Err(write_error(s)),
    }
}

/// Replace the file, but only the version it was made from. Returns the new version when the
/// server names it.
async fn write_file(t: &Arc<Today>, who: &Login, url: &Url, file: &Comp, etag: &str) -> Result<Option<String>, String> {
    let r = send(t, who, "PUT", url, &[ICS, ("If-Match", etag)], &file.serialize()).await?;
    if !(200..300).contains(&r.status) {
        return Err(write_error(r.status));
    }
    Ok(r.etag.filter(|e| valid_etag(e)))
}

/// Create an event. "primary" is the first calendar that can be written to. Returns its id.
pub async fn create(t: &Arc<Today>, calendar_id: &str, title: &str, start: &str, end: &str) -> Result<String, String> {
    let title = title.trim();
    let w = Window::new(start, end)?;
    if title.is_empty() || exceeds_limit(Some(title), MAX_TITLE_CHARS) || title.chars().any(char::is_control) {
        return Err("bad_request".into());
    }
    let who = login(t).await?;
    let r = async {
        let home = home(t, &who).await?;
        let all = shown(t, &who, &home).await?;
        let cal = match calendar_id.strip_prefix(PREFIX) {
            Some(path) => all.into_iter().find(|c| c.path == path).ok_or("not_found")?,
            None => all.into_iter().find(|c| c.writable).ok_or("read_only")?,
        };
        if !cal.writable {
            return Err("read_only".into());
        }
        let uid = uuid::Uuid::new_v4().to_string().to_uppercase();
        let path = format!("{}{uid}.ics", cal.path);
        let url = place(t, &home, &path)?;
        let file = ics::new_event(&uid, title, w.from, w.to, Utc::now());
        // Never over something that is already there.
        let r = send(t, &who, "PUT", &url, &[ICS, ("If-None-Match", "*")], &file).await?;
        match r.status {
            200..=299 => Ok(format!("{PREFIX}{path}#{}", w.from.format("%Y%m%dT%H%M%SZ"))),
            403 => Err("forbidden".into()),
            404 | 409 => Err("not_found".into()),
            s => Err(write_error(s)),
        }
    }
    .await;
    checked(t, &who, r).await
}

fn change_from(changes: &Value) -> Result<ics::Change, String> {
    update_body(changes)?; // the same limits as for Google
    let field = |k: &str| changes.get(k).and_then(Value::as_str).map(str::to_string);
    let span = match (field("start"), field("end")) {
        (Some(a), Some(b)) => {
            let w = Window::new(&a, &b)?;
            Some((w.from, w.to))
        }
        _ => None,
    };
    Ok(ics::Change { title: field("title"), location: field("location"), description: field("description"), span })
}

/// Save edited fields on one event, or on one occurrence of a series.
pub async fn update(t: &Arc<Today>, calendar_id: &str, event_id: &str, etag: &str, changes: &Value, notify_guests: bool) -> Result<Option<String>, String> {
    let what = target(calendar_id, event_id)?;
    if !valid_etag(etag) {
        return Err("event_changed".into());
    }
    let change = change_from(changes)?;
    let who = login(t).await?;
    let r = async {
        let home = home(t, &who).await?;
        let url = place(t, &home, &what.path)?;
        let (mut file, version) = read_file(t, &who, &url).await?.ok_or("event_changed")?;
        if version != etag {
            return Err("event_changed".into());
        }
        let at = what.occurrence(&file);
        let now = ics::current(&file, at.as_ref())?;
        let with = people(&now, &home.me);
        if !with.ours {
            return Err("read_only".into());
        }
        if with.guests > 0 && !notify_guests {
            return Err("guests_changed".into());
        }
        // Only part of a long text was shown, so an edit of it would lose the rest.
        for (new, name, limit) in [(&change.location, "LOCATION", MAX_LOCATION_CHARS), (&change.description, "DESCRIPTION", MAX_DESCRIPTION_CHARS)] {
            if new.is_some() && exceeds_limit(now.text(name).as_deref(), limit) {
                return Err("read_only".into());
            }
        }
        if !ics::edit(&mut file, at.as_ref(), &change, Utc::now())? {
            return Ok(None);
        }
        write_file(t, &who, &url, &file, etag).await
    }
    .await;
    checked(t, &who, r).await
}

/// Delete one event, or one occurrence of a series and never the rest of it. An event that is
/// gone already meets the request.
pub async fn delete(t: &Arc<Today>, calendar_id: &str, event_id: &str, etag: Option<&str>) -> Result<(), String> {
    let what = target(calendar_id, event_id)?;
    if etag.is_some_and(|e| !valid_etag(e)) {
        return Err("event_changed".into());
    }
    let who = login(t).await?;
    let r = async {
        let home = home(t, &who).await?;
        let url = place(t, &home, &what.path)?;
        let Some((mut file, version)) = read_file(t, &who, &url).await? else { return Ok(()) };
        if etag.is_some_and(|e| e != version) {
            return Err("event_changed".into());
        }
        let at = what.occurrence(&file);
        // Refuses a series when no occurrence is named.
        let now = ics::current(&file, at.as_ref()).or_else(|e| match &at {
            // An all-day occurrence can't be edited, only left out.
            Some(When::Date(_)) => file.events().find(|v| v.line("RECURRENCE-ID").is_none()).cloned().ok_or(e),
            _ => Err(e),
        })?;
        if !people(&now, &home.me).ours {
            return Err("read_only".into());
        }
        if let Some(at) = &at {
            ics::drop_occurrence(&mut file, at, Utc::now())?;
            return write_file(t, &who, &url, &file, &version).await.map(|_| ());
        }
        let r = send(t, &who, "DELETE", &url, &[("If-Match", &version)], "").await?;
        match r.status {
            200..=299 | 404 | 410 => Ok(()),
            s => Err(write_error(s)),
        }
    }
    .await;
    checked(t, &who, r).await
}

// ---------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------

#[tauri::command]
pub async fn icloud_connect(t: State<'_, Arc<Today>>, email: String, password: String) -> Result<String, String> {
    connect(t.inner(), &email, &password).await
}

#[tauri::command]
pub async fn icloud_disconnect(t: State<'_, Arc<Today>>) -> Result<(), String> {
    disconnect(t.inner()).await
}

/// The day's iCloud events. Errors: "not_connected", "reconnect", "offline", "timeout".
#[tauri::command]
pub async fn icloud_events(t: State<'_, Arc<Today>>, time_min: String, time_max: String) -> Result<DayEvents, String> {
    events_for(t.inner(), &time_min, &time_max).await
}

/// Every iCloud calendar, for the list in Settings.
#[tauri::command]
pub async fn icloud_calendars(t: State<'_, Arc<Today>>) -> Result<Vec<ICloudCalendar>, String> {
    list(t.inner()).await
}

async fn list(t: &Arc<Today>) -> Result<Vec<ICloudCalendar>, String> {
    let who = login(t).await?;
    let r = async {
        let home = home(t, &who).await?;
        calendars(t, &who, &home).await
    }
    .await;
    let all = checked(t, &who, r).await?;
    let hidden = bundle(t).await?.hidden;
    Ok(all
        .into_iter()
        .map(|c| ICloudCalendar { shown: !hidden.iter().any(|h| h == segment(&c.path)), id: format!("{PREFIX}{}", c.path), name: c.name })
        .collect())
}

/// Show or leave out one calendar on the day.
#[tauri::command]
pub async fn icloud_show_calendar(t: State<'_, Arc<Today>>, id: String, shown: bool) -> Result<(), String> {
    show(t.inner(), &id, shown).await
}

async fn show(t: &Arc<Today>, id: &str, shown: bool) -> Result<(), String> {
    let name = id.strip_prefix(PREFIX).map(segment).filter(|s| !s.is_empty() && s.len() <= 80).ok_or("bad_request")?;
    let _one = t.icloud_gate.lock().await;
    let mut b = bundle(t).await?;
    if b.password.is_empty() {
        return Err("not_connected".into());
    }
    b.hidden.retain(|h| h != name);
    if !shown {
        b.hidden.push(name.to_string());
        if b.hidden.len() > 15 {
            return Err("too_many".into());
        }
    }
    save(t, b).await
}

#[cfg(test)]
#[path = "icloud_tests.rs"]
mod tests;
