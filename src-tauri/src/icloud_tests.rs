use super::super::tests::connected as google_connected;
use super::*;
use serde_json::json;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::Mutex;

const EMAIL: &str = "person@example.com";
const PASS: &str = "abcd-efgh-ijkl-mnop";
const FROM: &str = "2026-12-14T17:00:00Z";
const TO: &str = "2026-12-15T17:00:00Z";
const WORK: &str = "/123/calendars/work/";

struct Req {
    method: String,
    path: String,
    head: String,
    body: String,
}

type Answer = (u16, String, String);

struct Server {
    base: String,
    log: Arc<Mutex<Vec<Req>>>,
}

impl Server {
    /// `reply` gives a status, an ETag ("" for none) and a body.
    fn new(reply: impl Fn(&Req) -> Answer + Send + 'static) -> Server {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://127.0.0.1:{}/", l.local_addr().unwrap().port());
        let log = Arc::new(Mutex::new(Vec::new()));
        let seen = log.clone();
        std::thread::spawn(move || {
            for s in l.incoming() {
                let Ok(mut s) = s else { break };
                let _ = s.set_read_timeout(Some(Duration::from_secs(5)));
                let (mut raw, mut buf) = (Vec::new(), [0u8; 4096]);
                let split = loop {
                    if let Some(i) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        break i + 4;
                    }
                    match s.read(&mut buf) {
                        Ok(0) | Err(_) => break raw.len(),
                        Ok(n) => raw.extend_from_slice(&buf[..n]),
                    }
                };
                let head = String::from_utf8_lossy(&raw[..split]).to_string();
                let len = head.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").and_then(|v| v.trim().parse().ok())).unwrap_or(0);
                while raw.len() < split + len {
                    match s.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => raw.extend_from_slice(&buf[..n]),
                    }
                }
                let mut first = head.split_whitespace();
                let req = Req {
                    method: first.next().unwrap_or("").into(),
                    path: first.next().unwrap_or("").into(),
                    body: String::from_utf8_lossy(&raw[split..]).to_string(),
                    head: head.clone(),
                };
                let (status, etag, body) = reply(&req);
                seen.lock().unwrap().push(req);
                let etag = if etag.is_empty() { String::new() } else { format!("ETag: {etag}\r\n") };
                let _ = write!(s, "HTTP/1.1 {status} X\r\n{etag}Content-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            }
        });
        Server { base, log }
    }

    fn count(&self, method: &str) -> usize {
        self.log.lock().unwrap().iter().filter(|r| r.method == method).count()
    }

    fn last(&self, method: &str) -> (String, String, String) {
        let log = self.log.lock().unwrap();
        let r = log.iter().rev().find(|r| r.method == method).expect(method);
        (r.path.clone(), r.head.to_ascii_lowercase(), r.body.clone())
    }

    fn app(&self) -> Arc<Today> {
        let t = Today { icloud_url: self.base.clone(), ..Today::default() };
        t.icloud.put(ICloudBundle { email: EMAIL.into(), password: PASS.into(), ..Default::default() });
        t.google.put(Default::default());
        Arc::new(t)
    }
}

fn run<F: std::future::Future>(f: F) -> F::Output {
    tauri::async_runtime::block_on(f)
}

/// Apple's answers, with prefixes the code doesn't expect on purpose.
fn account(req: &Req) -> Option<Answer> {
    let ok = |inner: &str| Some((207, String::new(), format!(r#"<?xml version="1.0"?><multistatus xmlns="DAV:" xmlns:q="{CAL}">{inner}</multistatus>"#)));
    if req.method != "PROPFIND" {
        return None;
    }
    match req.path.as_str() {
        "/" => ok("<response><href>/</href><propstat><prop><current-user-principal><href>/123/principal/</href></current-user-principal></prop><status>HTTP/1.1 200 OK</status></propstat></response>"),
        "/123/principal/" => ok("<response><href>/123/principal/</href><propstat><prop><q:calendar-home-set><href>/123/calendars</href></q:calendar-home-set><q:calendar-user-address-set><href>mailto:Alias@Example.com</href><href>/123/principal/</href></q:calendar-user-address-set></prop><status>HTTP/1.1 200 OK</status></propstat></response>"),
        "/123/calendars/" => {
            let cal = |id: &str, name: &str, kind: &str, rights: &str, order: u8| {
                format!(r#"<response><href>/123/calendars/{id}/</href><propstat><prop><displayname>{name}</displayname><resourcetype><collection/><q:calendar/></resourcetype><current-user-privilege-set>{rights}</current-user-privilege-set><q:supported-calendar-component-set><q:comp name="{kind}"/></q:supported-calendar-component-set><o:calendar-order xmlns:o="{APPLE}">{order}</o:calendar-order></prop><status>HTTP/1.1 200 OK</status></propstat></response>"#)
            };
            let all = "<privilege><read/></privilege><privilege><write/></privilege>";
            ok(&format!(
                "<response><href>/123/calendars/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>{}{}{}{}",
                cal("shared", "Family &amp; friends", "VEVENT", "<privilege><read/></privilege>", 1),
                cal("work", "Work", "VEVENT", all, 2),
                cal("home", "Home", "VEVENT", all, 3),
                cal("todo", "Reminders", "VTODO", all, 4),
            ))
        }
        _ => None,
    }
}

fn file(events: &str) -> String {
    format!("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n{events}END:VCALENDAR\r\n")
}

fn event(uid: &str, body: &str) -> String {
    format!("BEGIN:VEVENT\r\nUID:{uid}\r\n{body}END:VEVENT\r\n")
}

fn report(items: &[(&str, &str, String)]) -> Answer {
    let all: String = items
        .iter()
        .map(|(path, etag, ics)| {
            format!("<D:response><D:href>{path}</D:href><D:propstat><D:prop><D:getetag>{}</D:getetag><C:calendar-data>{}</C:calendar-data></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>", etag.replace('"', "&quot;"), html(ics))
        })
        .collect();
    (207, String::new(), format!(r#"<D:multistatus xmlns:D="DAV:" xmlns:C="{CAL}">{all}</D:multistatus>"#))
}

const PLAN: &str = "DTSTART:20261215T023000Z\r\nDTEND:20261215T030000Z\r\nSUMMARY:Plan\r\nX-KEEP;A=1:me\r\nBEGIN:VALARM\r\nTRIGGER:-PT5M\r\nACTION:DISPLAY\r\nEND:VALARM\r\n";
const SERIES: &str = "DTSTART:20261201T060000Z\r\nDTEND:20261201T070000Z\r\nSUMMARY:Swim\r\nRRULE:FREQ=DAILY\r\n";

/// A server holding one file at `WORK`/one.ics, version "v1".
fn holding(events: String) -> Server {
    Server::new(move |r| {
        account(r).unwrap_or_else(|| match r.method.as_str() {
            "GET" => (200, "\"v1\"".into(), file(&events)),
            "PUT" if r.head.to_ascii_lowercase().contains("if-match: \"v1\"") => (204, "\"v2\"".into(), String::new()),
            "PUT" if r.head.to_ascii_lowercase().contains("if-none-match: *") => (201, "\"n1\"".into(), String::new()),
            "PUT" => (412, String::new(), String::new()),
            "DELETE" => (204, String::new(), String::new()),
            _ => (500, String::new(), String::new()),
        })
    })
}

fn id(of: &str) -> String {
    format!("icloud:{WORK}{of}")
}
fn work() -> String {
    format!("icloud:{WORK}")
}

#[test]
fn only_an_app_password_is_ever_sent() {
    assert_eq!(app_password(" abcd-efgh-ijkl-mnop\n").as_deref(), Some(PASS));
    assert_eq!(app_password("ABCD EFGH IJKL MNOP").as_deref(), Some(PASS));
    assert_eq!(app_password("abcdefghijklmnop").as_deref(), Some(PASS));
    for bad in ["", "Sommer2026!", "abcd-efgh-ijkl", "abcd-efgh-ijkl-mno1", "abcd-efgh-ijkl-mnopq", "åbcd-efgh-ijkl-mnop"] {
        assert_eq!(app_password(bad), None, "{bad}");
    }
    let s = Server::new(|_| (500, String::new(), String::new()));
    let t = s.app();
    assert_eq!(run(connect(&t, EMAIL, "Sommer2026!")), Ok("not_app_password".into()));
    assert_eq!(run(connect(&t, "nobody", PASS)), Ok("bad_email".into()));
    assert_eq!(s.log.lock().unwrap().len(), 0);
}

#[test]
fn the_password_goes_to_apple_and_nowhere_else() {
    let t = Today::default();
    let ok = |u: &str| allowed(&t, &Url::parse(u).unwrap());
    for good in ["https://caldav.icloud.com/", "https://p52-caldav.icloud.com:443/1/calendars/", "https://p9-caldav.icloud.com.cn/1/"] {
        assert!(ok(good), "{good}");
    }
    for bad in [
        "http://caldav.icloud.com/",
        "https://caldav.icloud.com:8443/",
        "https://caldav.icloud.com.evil.example/",
        "https://evilcaldav.icloud.com/",
        "https://p52-caldav.icloud.com@evil.example/",
        "https://user@caldav.icloud.com/",
        "https://p-caldav.icloud.com/",
        "https://p52x-caldav.icloud.com/",
        "https://www.icloud.com/",
        "https://icloud.com/",
        "https://127.0.0.1/",
    ] {
        assert!(!ok(bad), "{bad}");
    }
    // A server that names another place for the calendars gets no further.
    let s = Server::new(|r| match r.path.as_str() {
        "/123/principal/" => (207, String::new(), format!(r#"<multistatus xmlns="DAV:" xmlns:c="{CAL}"><response><href>/</href><propstat><prop><c:calendar-home-set><href>https://evil.example/123/calendars/</href></c:calendar-home-set></prop></propstat></response></multistatus>"#)),
        _ => account(r).unwrap(),
    });
    let t = s.app();
    assert_eq!(run(events_for(&t, FROM, TO)), Err("bad_response".into()));
    assert_eq!(s.count("PROPFIND"), 2);
}

#[test]
fn connecting_saves_only_what_apple_accepted() {
    let s = Server::new(|r| account(r).unwrap());
    let t = s.app();
    t.icloud.put(ICloudBundle::default());
    assert_eq!(run(status(&t)), ("disconnected".into(), None));
    assert_eq!(run(connect(&t, " person@example.com ", "abcd efgh ijkl mnop")), Ok("ok".into()));
    assert_eq!(run(status(&t)), ("connected".into(), Some(EMAIL.into())));
    let (_, head, _) = s.last("PROPFIND");
    use base64::Engine;
    let want = base64::engine::general_purpose::STANDARD.encode(format!("{EMAIL}:{PASS}")).to_ascii_lowercase();
    assert!(head.contains(&format!("authorization: basic {want}")));
    run(disconnect(&t)).unwrap();
    assert_eq!(run(status(&t)), ("disconnected".into(), None));

    let s = Server::new(|_| (401, String::new(), String::new()));
    let t = s.app();
    t.icloud.put(ICloudBundle::default());
    assert_eq!(run(connect(&t, EMAIL, PASS)), Ok("auth".into()));
    assert_eq!(run(status(&t)).0, "disconnected");
}

#[test]
fn a_refused_password_asks_for_a_new_one_and_leaves_google_alone() {
    let s = Server::new(|_| (401, String::new(), String::new()));
    let t = s.app();
    assert_eq!(run(events_for(&t, FROM, TO)), Err("reconnect".into()));
    assert_eq!(run(status(&t)).0, "reconnect");
    assert_eq!(s.log.lock().unwrap().len(), 2, "asked twice before signing out");
    assert_eq!(run(events_for(&t, FROM, TO)), Err("reconnect".into()));
    assert_eq!(s.log.lock().unwrap().len(), 2, "and never again on its own");
    // The password is kept: Apple never shows it again, and this can be a fault on Apple's side.
    assert_eq!(run(connect(&t, "", "")), Ok("auth".into()));
    let fine = Server::new(|r| account(r).unwrap());
    let t = Arc::new(Today { icloud_url: fine.base.clone(), ..Today::default() });
    t.icloud.put(ICloudBundle { email: EMAIL.into(), password: PASS.into(), refused: true, ..Default::default() });
    assert_eq!(run(connect(&t, "", "")), Ok("ok".into()));
    assert_eq!(run(status(&t)), ("connected".into(), Some(EMAIL.into())));

    let m = super::super::tests::mock(|_, _| (200, "{}".into()));
    let g = google_connected(&m);
    g.icloud.put(ICloudBundle { email: EMAIL.into(), password: PASS.into(), refused: true, ..Default::default() });
    assert_eq!(run(g.google_status_full()).0, "connected");
    // One refusal, then fine: still signed in.
    let once = Mutex::new(true);
    let s = Server::new(move |r| if std::mem::take(&mut *once.lock().unwrap()) { (401, String::new(), String::new()) } else { account(r).unwrap_or_else(|| report(&[])) });
    let t = s.app();
    assert!(run(events_for(&t, FROM, TO)).is_ok());
    assert_eq!(run(status(&t)).0, "connected");
}

#[test]
fn a_day_shows_every_occurrence_once_and_only_what_is_the_users() {
    let s = Server::new(|r| {
        account(r).unwrap_or_else(|| {
            if r.path != WORK {
                return report(&[]);
            }
            report(&[
                ("/123/calendars/work/one.ics", "\"v1\"", file(&event("one", &format!("{PLAN}DESCRIPTION:a < b\\, & c\r\nLOCATION:Eiffel Tower\\nParis\\, France\r\n")))),
                ("/123/calendars/work/swim.ics", "\"s1\"", file(&format!(
                    "{}{}",
                    event("swim", "RECURRENCE-ID:20261214T180000Z\r\nDTSTART:20261214T180000Z\r\nDTEND:20261214T190000Z\r\nSUMMARY:Swim\r\n"),
                    event("swim", "RECURRENCE-ID:20261215T060000Z\r\nDTSTART:20261215T060000Z\r\nDTEND:20261215T070000Z\r\nSUMMARY:Swim\r\n"),
                ))),
                ("/123/calendars/work/mine.ics", "\"m1\"", file(&event("mine", "DTSTART:20261215T080000Z\r\nDTEND:20261215T090000Z\r\nSUMMARY:Call\r\nORGANIZER;EMAIL=alias@example.com:/9/principal/\r\nATTENDEE;EMAIL=person@example.com:mailto:person@example.com\r\nATTENDEE:mailto:sam@example.com\r\nATTENDEE;CUTYPE=ROOM:mailto:room@example.com\r\n"))),
                ("/123/calendars/work/theirs.ics", "\"t1\"", file(&event("theirs", "DTSTART:20261215T100000Z\r\nDTEND:20261215T110000Z\r\nSUMMARY:Review\r\nTRANSP:TRANSPARENT\r\nORGANIZER:mailto:sam@example.com\r\nATTENDEE:mailto:person@example.com\r\n"))),
                ("/123/calendars/work/no.ics", "\"d1\"", file(&event("no", "DTSTART:20261215T100000Z\r\nDTEND:20261215T110000Z\r\nORGANIZER:mailto:sam@example.com\r\nATTENDEE;PARTSTAT=DECLINED:mailto:person@example.com\r\n"))),
                ("/123/calendars/work/off.ics", "\"c1\"", file(&event("off", "DTSTART:20261215T100000Z\r\nDTEND:20261215T110000Z\r\nSTATUS:CANCELLED\r\n"))),
            ])
        })
    });
    let day = run(events_for(&s.app(), FROM, TO)).unwrap();
    assert_eq!(day.unread, Vec::<String>::new());
    let ids: Vec<&str> = day.events.iter().map(|e| e.id.trim_start_matches("icloud:/123/calendars/work/")).collect();
    assert_eq!(ids, ["one.ics#20261215T023000Z", "swim.ics#_20261214T180000Z", "swim.ics#_20261215T060000Z", "mine.ics#20261215T080000Z", "theirs.ics#20261215T100000Z"]);
    assert_eq!(day.events[0].location, "Eiffel Tower, Paris, France");
    let by = |n: usize| &day.events[n];
    assert_eq!((by(0).etag.as_str(), by(0).start.as_str(), by(0).description.as_str()), ("\"v1\"", "2026-12-15T02:30:00Z", "a &lt; b, &amp; c"));
    assert_eq!((by(0).calendar_id.as_str(), by(0).calendar_name.as_str()), ("icloud:/123/calendars/work/", "Work"));
    assert!(by(0).can_edit && by(0).can_move && by(0).can_update && by(0).busy);
    assert_eq!((by(3).guests, by(3).can_update), (1, true));
    assert_eq!((by(4).guests, by(4).can_edit, by(4).can_move, by(4).can_update, by(4).busy), (0, false, false, false, false));
    // Occurrences are asked for one by one, and the reminders list is never read.
    let (_, _, ask) = s.last("REPORT");
    assert!(ask.contains(r#"<c:expand start="20261214T170000Z" end="20261215T170000Z"/>"#));
    assert_eq!(s.count("REPORT"), 3);
}

#[test]
fn a_calendar_that_can_only_be_read_offers_no_edits_and_a_broken_one_is_named() {
    let s = Server::new(|r| {
        account(r).unwrap_or_else(|| match r.path.as_str() {
            "/123/calendars/shared/" => report(&[("/123/calendars/shared/a.ics", "\"v1\"", file(&event("a", PLAN)))]),
            "/123/calendars/work/" => (500, String::new(), String::new()),
            // A series the server didn't work out, and a zone nobody knows.
            _ => report(&[
                ("/123/calendars/home/s.ics", "\"v1\"", file(&event("s", SERIES))),
                ("/123/calendars/home/huge.ics", "\"v1\"", file(&event("huge", "DTSTART:20261215T100000Z\r\nDURATION:P9999999W9999999W\r\n"))),
                ("/123/calendars/home/z.ics", "\"v1\"", file(&event("z", "DTSTART;TZID=Office time:20261215T100000\r\n"))),
                ("/123/calendars/home/ok.ics", "W/\"weak\"", file(&event("ok", PLAN))),
            ]),
        })
    });
    let day = run(events_for(&s.app(), FROM, TO)).unwrap();
    assert_eq!(day.unread, ["Work", "Home"]);
    assert_eq!(day.events.len(), 2);
    assert_eq!((day.events[0].calendar_name.as_str(), day.events[0].can_edit, day.events[0].can_update), ("Family & friends", false, false));
    assert!(!day.events[1].can_update, "a version that can't be compared exactly");
    // Everything failing is an error, not an empty day.
    let s = Server::new(|r| account(r).unwrap_or((503, String::new(), String::new())));
    assert_eq!(run(events_for(&s.app(), FROM, TO)), Err("offline".into()));
}

#[test]
fn all_day_events_stay_on_their_own_day() {
    // The window is a local day, whatever zone the test runs in.
    use chrono::TimeZone;
    let local = |d: u32| Local.with_ymd_and_hms(2026, 12, d, 0, 0, 0).unwrap().with_timezone(&Utc);
    let w = Window { from: local(15), to: local(16) };
    let day = |d: u32| NaiveDate::from_ymd_opt(2026, 12, d).unwrap();
    assert!(!w.holds(&Span::Days(day(14), day(15))));
    assert!(w.holds(&Span::Days(day(15), day(16))));
    assert!(w.holds(&Span::Days(day(10), day(20))));
    assert!(!w.holds(&Span::Days(day(16), day(17))));
    assert!(w.holds(&Span::Timed(local(15), local(15))) && !w.holds(&Span::Timed(local(16), local(16))));
}

#[test]
fn a_save_sends_the_version_and_keeps_the_rest_of_the_event() {
    let s = holding(event("one", PLAN));
    let t = s.app();
    let r = run(update(&t, &work(), &id("one.ics"), "\"v1\"", &json!({"title": "Plan B"}), false));
    assert_eq!(r, Ok(Some("\"v2\"".into())));
    let (path, head, body) = s.last("PUT");
    assert_eq!(path, "/123/calendars/work/one.ics");
    assert!(head.contains("if-match: \"v1\"") && head.contains("content-type: text/calendar; charset=utf-8"));
    assert!(body.contains("SUMMARY:Plan B\r\n") && body.contains("X-KEEP;A=1:me\r\n") && body.contains("TRIGGER:-PT5M\r\n"));
    // Nothing changed: nothing sent.
    assert_eq!(run(update(&t, &work(), &id("one.ics"), "\"v1\"", &json!({"title": "Plan"}), false)), Ok(None));
    assert_eq!(s.count("PUT"), 1);
    // Another version than the one on screen.
    assert_eq!(run(update(&t, &work(), &id("one.ics"), "\"v0\"", &json!({"title": "x"}), false)), Err("event_changed".into()));
    assert_eq!(run(delete(&t, &work(), &id("one.ics"), Some("\"v0\""))), Err("event_changed".into()));
    assert_eq!((s.count("PUT"), s.count("DELETE")), (1, 0));
}

#[test]
fn one_occurrence_is_changed_or_deleted_and_never_the_series() {
    let s = holding(event("swim", SERIES));
    let t = s.app();
    let day = id("swim.ics#_20261215T060000Z");
    let times = json!({"start": "2026-12-15T15:00:00+07:00", "end": "2026-12-15T16:00:00+07:00", "timeZone": "Asia/Bangkok"});
    assert!(run(update(&t, &work(), &day, "\"v1\"", &times, false)).is_ok());
    let (_, _, body) = s.last("PUT");
    assert!(body.contains(&SERIES[..SERIES.len()]), "the series is as it was: {body}");
    assert!(body.contains("DTSTART:20261215T080000Z\r\n") && body.contains("RECURRENCE-ID:20261215T060000Z\r\n"));

    assert_eq!(run(delete(&t, &work(), &day, Some("\"v1\""))), Ok(()));
    let (_, _, body) = s.last("PUT");
    assert!(body.contains("RRULE:FREQ=DAILY\r\n") && body.contains("EXDATE:20261215T060000Z\r\n"));
    // Without an occurrence the whole series would go.
    for etag in [Some("\"v1\""), None] {
        assert_eq!(run(delete(&t, &work(), &id("swim.ics"), etag)), Err("read_only".into()));
    }
    assert_eq!(run(update(&t, &work(), &id("swim.ics"), "\"v1\"", &json!({"title": "x"}), false)), Err("read_only".into()));
    assert_eq!((s.count("DELETE"), s.count("PUT")), (0, 2));

    // The first day can come without its name. Its start gives it away, another start doesn't.
    let first = id("swim.ics#20261201T060000Z");
    assert!(run(update(&t, &work(), &first, "\"v1\"", &json!({"title": "First"}), false)).is_ok());
    let (_, _, body) = s.last("PUT");
    assert!(body.contains(SERIES) && body.contains("RECURRENCE-ID:20261201T060000Z\r\n") && body.contains("SUMMARY:First\r\n"));
    assert_eq!(run(delete(&t, &work(), &first, Some("\"v1\""))), Ok(()));
    assert!(s.last("PUT").2.contains("EXDATE:20261201T060000Z\r\n"));
    assert_eq!(run(delete(&t, &work(), &id("swim.ics#20261202T060000Z"), Some("\"v1\""))), Err("read_only".into()));
    assert_eq!((s.count("DELETE"), s.count("PUT")), (0, 4));

    // An all-day series can be shortened by a day too.
    let s = holding(event("trip", "DTSTART;VALUE=DATE:20261201\r\nRRULE:FREQ=DAILY\r\nSUMMARY:Trip\r\n"));
    assert_eq!(run(delete(&s.app(), &work(), &id("trip.ics#_20261215"), Some("\"v1\""))), Ok(()));
    assert!(s.last("PUT").2.contains("EXDATE;VALUE=DATE:20261215\r\n"));
    assert_eq!(s.count("DELETE"), 0);
}

#[test]
fn guests_are_asked_about_and_other_peoples_events_are_left_alone() {
    let mine = event("one", &format!("ORGANIZER:mailto:person@example.com\r\nATTENDEE:mailto:sam@example.com\r\n{PLAN}"));
    let s = holding(mine);
    let t = s.app();
    let change = json!({"title": "Moved"});
    assert_eq!(run(update(&t, &work(), &id("one.ics"), "\"v1\"", &change, false)), Err("guests_changed".into()));
    assert_eq!(s.count("PUT"), 0);
    assert!(run(update(&t, &work(), &id("one.ics"), "\"v1\"", &change, true)).is_ok());

    for organizer in ["ORGANIZER:mailto:sam@example.com\r\nATTENDEE:mailto:person@example.com\r\n", "ATTENDEE:mailto:person@example.com\r\n"] {
        let s = holding(event("one", &format!("{organizer}{PLAN}")));
        let t = s.app();
        assert_eq!(run(update(&t, &work(), &id("one.ics"), "\"v1\"", &change, true)), Err("read_only".into()));
        assert_eq!(run(delete(&t, &work(), &id("one.ics"), Some("\"v1\""))), Err("read_only".into()));
        assert_eq!((s.count("PUT"), s.count("DELETE")), (0, 0));
    }
}

#[test]
fn a_new_event_goes_into_the_first_calendar_that_takes_it_and_can_be_taken_back() {
    let s = holding(event("one", PLAN));
    let t = s.app();
    let made = run(create(&t, "primary", " Lunch ", "2026-12-15T12:00:00+07:00", "2026-12-15T12:45:00+07:00")).unwrap();
    assert!(made.starts_with("icloud:/123/calendars/work/") && made.ends_with(".ics#20261215T050000Z"), "{made}");
    let (path, head, body) = s.last("PUT");
    assert_eq!(format!("icloud:{path}#20261215T050000Z"), made);
    assert!(head.contains("if-none-match: *") && body.contains("SUMMARY:Lunch\r\n") && body.contains("DTSTART:20261215T050000Z\r\n"));
    // Undo knows only the id and "the main calendar". It still sends the version it just read.
    assert_eq!(run(delete(&t, "primary", &made, None)), Ok(()));
    assert!(s.last("DELETE").1.contains("if-match: \"v1\""));
    // A calendar that can't be written to, or isn't there.
    let at = ("2026-12-15T12:00:00+07:00", "2026-12-15T12:45:00+07:00");
    assert_eq!(run(create(&t, "icloud:/123/calendars/shared/", "x", at.0, at.1)), Err("read_only".into()));
    assert_eq!(run(create(&t, "icloud:/123/calendars/gone/", "x", at.0, at.1)), Err("not_found".into()));
    assert_eq!(run(create(&t, "primary", "x", at.1, at.0)), Err("bad_request".into()));
    assert_eq!(s.count("PUT"), 1);
}

#[test]
fn ids_can_only_name_an_event_in_that_calendar() {
    let good = target(&work(), &id("one.ics#_20261215T060000Z")).unwrap();
    assert_eq!(good, Target { path: "/123/calendars/work/one.ics".into(), at: When::from_stamp("20261215T060000Z"), seen: None });
    let plain = target(&work(), &id("one.ics#20261215")).unwrap();
    assert_eq!((plain.at, plain.seen), (None, When::from_stamp("20261215")));
    for (cal, ev) in [
        (work(), "icloud:/123/calendars/home/one.ics".to_string()),
        (work(), id("")),
        (work(), id("one.ics#2026")),
        (work(), id("one.ics#_soon")),
        (work(), id("one.ics?x=1")),
        (work(), "one.ics".into()),
        ("me@example.com".into(), id("one.ics")),
        ("icloud:/123".into(), id("one.ics")),
    ] {
        assert_eq!(target(&cal, &ev), Err("bad_request".into()), "{cal} {ev}");
    }
    let s = holding(event("one", PLAN));
    let t = s.app();
    for path in ["../home/one.ics", "%2e%2e/%2e%2e/%2e%2e/9/x.ics", "../../../9/x.ics"] {
        assert_eq!(run(delete(&t, &work(), &id(path), None)), Err("bad_request".into()), "{path}");
    }
    assert_eq!(run(delete(&t, "primary", "icloud://evil.example/123/calendars/x.ics", None)), Err("bad_request".into()));
    assert_eq!((s.count("GET"), s.count("DELETE")), (0, 0));
}

#[test]
fn a_new_event_never_lands_in_the_other_account() {
    // The same rule as `addTarget` in calendarSources.ts.
    let to_icloud = |refresh_token: &str, needs_reconnect: bool| {
        let m = super::super::tests::mock(|_, _| (200, "{}".into()));
        let t = google_connected(&m);
        t.google.put(super::super::GoogleBundle { refresh_token: refresh_token.into(), needs_reconnect, ..Default::default() });
        t.icloud.put(ICloudBundle { email: EMAIL.into(), password: PASS.into(), ..Default::default() });
        let primary = run(super::super::calendar_edit::goes_to_icloud(&t, "primary"));
        assert!(run(super::super::calendar_edit::goes_to_icloud(&t, "icloud:/1/x/")));
        assert!(!run(super::super::calendar_edit::goes_to_icloud(&t, "me@example.com")));
        primary
    };
    assert!(!to_icloud("token", false), "Google is connected");
    assert!(!to_icloud("", true), "Google is signed out");
    assert!(to_icloud("", false), "Google isn't used");
}

#[test]
fn disconnecting_wins_from_whatever_is_still_on_its_way() {
    // A Connect that is still asking Apple when the account is erased must not bring it back.
    let s = Server::new(|r| {
        std::thread::sleep(Duration::from_millis(40));
        account(r).unwrap()
    });
    let t = s.app();
    t.icloud.put(ICloudBundle::default());
    let late = t.clone();
    let job = tauri::async_runtime::spawn(async move { connect(&late, EMAIL, PASS).await });
    std::thread::sleep(Duration::from_millis(60));
    run(disconnect(&t)).unwrap();
    assert_eq!(run(job).unwrap(), Ok("cancelled".into()));
    assert_eq!(run(status(&t)).0, "disconnected");
    // The same for a tick in the list of calendars.
    for _ in 0..40 {
        t.icloud.put(ICloudBundle { email: EMAIL.into(), password: PASS.into(), ..Default::default() });
        let other = t.clone();
        let job = tauri::async_runtime::spawn(async move { show(&other, "icloud:/123/calendars/work/", false).await });
        run(disconnect(&t)).unwrap();
        let _ = run(job);
        assert_eq!(run(status(&t)).0, "disconnected");
    }
}

#[test]
fn an_account_that_moved_is_looked_up_again() {
    let moved = Arc::new(Mutex::new(false));
    let there = moved.clone();
    let s = Server::new(move |r| {
        if *there.lock().unwrap() && r.path == "/123/calendars/" {
            *there.lock().unwrap() = false;
            return (301, String::new(), String::new());
        }
        account(r).unwrap_or_else(|| report(&[]))
    });
    let t = s.app();
    assert!(run(events_for(&t, FROM, TO)).is_ok());
    *moved.lock().unwrap() = true;
    assert_eq!(run(events_for(&t, FROM, TO)), Err("offline".into()));
    assert!(run(events_for(&t, FROM, TO)).is_ok(), "the next try asks where it is now");
    // Refused outright while connecting is about the sign-in, not about a calendar.
    let s = Server::new(|_| (403, String::new(), String::new()));
    let t = s.app();
    assert_eq!(run(connect(&t, EMAIL, PASS)), Ok("auth".into()));
}

#[test]
fn a_calendar_left_out_is_not_read() {
    let s = Server::new(|r| account(r).unwrap_or_else(|| report(&[])));
    let t = s.app();
    let names = |t: &Arc<Today>| run(list(t)).unwrap().into_iter().map(|c| (c.name, c.shown)).collect::<Vec<_>>();
    assert_eq!(names(&t), [("Family & friends".into(), true), ("Work".into(), true), ("Home".into(), true)]);
    run(show(&t, "icloud:/123/calendars/shared/", false)).unwrap();
    assert!(!names(&t)[0].1);
    run(events_for(&t, FROM, TO)).unwrap();
    assert_eq!(s.count("REPORT"), 2);
    // Signing in again to the same account keeps the choice.
    assert_eq!(run(connect(&t, EMAIL, PASS)), Ok("ok".into()));
    assert!(!names(&t)[0].1);
    run(show(&t, "icloud:/123/calendars/shared/", true)).unwrap();
    assert!(names(&t)[0].1);
    let all = run(writable(&t)).unwrap();
    assert_eq!(all.iter().map(|c| (c.name.as_str(), c.source)).collect::<Vec<_>>(), [("Work", "icloud"), ("Home", "icloud")]);
}

#[test]
fn odd_xml_is_refused() {
    assert!(read_multistatus(b"").is_none());
    assert!(read_multistatus(b"<html><body>Sign in</body></html>").is_none());
    assert!(read_multistatus(br#"<!DOCTYPE x [<!ENTITY a "b">]><multistatus xmlns="DAV:"><response><href>&a;</href></response></multistatus>"#).is_none());
    let deep = format!("<multistatus xmlns=\"DAV:\">{}", "<a>".repeat(5000));
    assert!(read_multistatus(deep.as_bytes()).is_none());
    // The right names in the wrong namespace mean nothing.
    assert!(read_multistatus(b"<multistatus xmlns=\"nope\"/>").is_none());
}

/// Against a real calendar server (Radicale): FOCUSBOX_TEST_CALDAV=http://127.0.0.1:5232/ with
/// the user person@example.com and the password above.
/// `cargo test --lib live_server -- --ignored --nocapture`
#[test]
#[ignore = "needs a local calendar server"]
fn live_server() {
    let base = std::env::var("FOCUSBOX_TEST_CALDAV").expect("FOCUSBOX_TEST_CALDAV");
    let t = Arc::new(Today { icloud_url: base, ..Today::default() });
    t.icloud.put(ICloudBundle::default());
    t.google.put(Default::default());
    assert_eq!(run(connect(&t, EMAIL, PASS)), Ok("ok".into()));
    let day = |t: &Arc<Today>, d: u32| {
        run(events_for(t, &format!("2026-12-{:02}T17:00:00Z", d - 1), &format!("2026-12-{d:02}T17:00:00Z"))).unwrap()
    };
    let show = |what: &str, d: &DayEvents| {
        println!("{what}: unread {:?}", d.unread);
        for e in &d.events {
            println!("  {} | {} to {} | edit {} update {} | {}", e.title, e.start, e.end, e.can_edit, e.can_update, e.id);
        }
    };
    let titles = |d: &DayEvents| {
        let mut v: Vec<String> = d.events.iter().map(|e| format!("{} {}", e.title, &e.start[..e.start.len().min(16)])).collect();
        v.sort();
        v
    };
    let before = day(&t, 15);
    show("15 December", &before);
    assert!(titles(&before).contains(&"Standup 2026-12-15T08:00".to_string()), "{:?}", titles(&before));
    let next = titles(&day(&t, 22));

    // Move one occurrence, and change it again with the version that came back.
    let e = before.events.iter().find(|e| e.title == "Standup").unwrap();
    let to = |a: &str, b: &str| json!({"start": a, "end": b, "timeZone": "Asia/Bangkok"});
    let v = run(update(&t, &e.calendar_id, &e.id, &e.etag, &to("2026-12-15T17:00:00+07:00", "2026-12-15T17:30:00+07:00"), false)).unwrap();
    let moved = day(&t, 15);
    show("moved", &moved);
    let e2 = moved.events.iter().find(|x| x.title == "Standup").unwrap();
    assert_eq!((e2.start.as_str(), e2.id.as_str()), ("2026-12-15T10:00:00Z", e.id.as_str()));
    assert_eq!(v.as_deref(), Some(e2.etag.as_str()));
    assert_eq!(titles(&day(&t, 22)), next, "the next week is untouched");
    assert_eq!(run(update(&t, &e.calendar_id, &e.id, &e.etag, &json!({"title": "x"}), false)), Err("event_changed".into()));
    run(update(&t, &e.calendar_id, &e.id, &e2.etag, &json!({"title": "Standup; short, ✅", "description": "a\nb"}), false)).unwrap();
    let e3 = day(&t, 15).events.into_iter().find(|x| x.id == e.id).unwrap();
    assert_eq!((e3.title.as_str(), e3.description.as_str()), ("Standup; short, ✅", "a\nb"));

    // Delete that one: the other weeks stay.
    run(delete(&t, &e3.calendar_id, &e3.id, Some(&e3.etag))).unwrap();
    assert!(!day(&t, 15).events.iter().any(|x| x.id == e.id));
    assert_eq!(titles(&day(&t, 22)), next);

    // A new event, and taking it back.
    let made = run(create(&t, "primary", "Lunch, with Sam", "2026-12-15T12:00:00+07:00", "2026-12-15T12:45:00+07:00")).unwrap();
    let e = day(&t, 15).events.into_iter().find(|x| x.id == made).expect("the new event shows");
    assert_eq!((e.title.as_str(), e.start.as_str(), e.can_update), ("Lunch, with Sam", "2026-12-15T05:00:00Z", true));
    run(delete(&t, "primary", &made, None)).unwrap();
    let after = day(&t, 15);
    show("after", &after);
    assert!(!after.events.iter().any(|x| x.id == made));
    let mut left = titles(&before);
    left.retain(|s| !s.starts_with("Standup"));
    assert_eq!(titles(&after), left, "everything else is as it was");
}
