//! iCalendar (RFC 5545) for the iCloud calendar: read what the server sends, and change one
//! event in it. Pure, no network. Declared as a child of today.rs.
//!
//! A CalDAV file holds a whole series: the repeating event plus every occurrence that differs.
//! Saving replaces the file, so an edit starts from the file as it is on the server, touches
//! only the properties that were edited, on the one event or occurrence, and writes every other
//! line back as it was, the ones this code has never heard of included.

use chrono::{DateTime, Duration, Local, NaiveDate, NaiveDateTime, Offset, TimeZone, Utc};
use chrono_tz::Tz;

const PRODID: &str = "-//Focusbox//Focusbox//EN";

#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    pub name: String,
    params: Vec<(String, String)>,
    pub value: String,
    /// The line as it arrived, unfolded: written back untouched unless it was edited.
    raw: String,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Item {
    Line(Line),
    Comp(Comp),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Comp {
    pub name: String,
    items: Vec<Item>,
}

impl Line {
    fn parse(raw: &str) -> Option<Line> {
        let mut quoted = false;
        let mut cuts = Vec::new();
        let mut colon = None;
        for (i, c) in raw.char_indices() {
            match c {
                '"' => quoted = !quoted,
                ';' if !quoted => cuts.push(i),
                ':' if !quoted => {
                    colon = Some(i);
                    break;
                }
                _ => {}
            }
        }
        let colon = colon?;
        let mut parts = Vec::new();
        let mut from = 0;
        for cut in cuts.into_iter().chain([colon]) {
            parts.push(&raw[from..cut]);
            from = cut + 1;
        }
        let name = parts.first()?.trim().to_ascii_uppercase();
        if name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.')) {
            return None;
        }
        let params = parts[1..]
            .iter()
            .filter_map(|p| p.split_once('='))
            .map(|(k, v)| (k.trim().to_ascii_uppercase(), v.to_string()))
            .collect();
        Some(Line { name, params, value: raw[colon + 1..].to_string(), raw: raw.to_string() })
    }

    fn new(name: &str, params: &[(&str, &str)], value: &str) -> Line {
        let mut raw = name.to_string();
        for (k, v) in params {
            raw.push_str(&format!(";{k}={v}"));
        }
        raw.push(':');
        raw.push_str(value);
        Line {
            name: name.into(),
            params: params.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            value: value.into(),
            raw,
        }
    }

    /// A parameter's value without its quotes.
    pub fn param(&self, key: &str) -> Option<&str> {
        self.params.iter().find(|(k, _)| k == key).map(|(_, v)| v.trim_matches('"'))
    }

    /// The value as the user reads it.
    pub fn text(&self) -> String {
        let mut out = String::with_capacity(self.value.len());
        let mut chars = self.value.chars();
        while let Some(c) = chars.next() {
            if c != '\\' {
                out.push(c);
                continue;
            }
            match chars.next() {
                Some('n' | 'N') => out.push('\n'),
                Some(other) => out.push(other),
                None => out.push('\\'),
            }
        }
        out
    }
}

fn escape(text: &str) -> String {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\\' | ';' | ',' => out.extend(['\\', c]),
            '\n' => out.push_str("\\n"),
            c => out.push(c),
        }
    }
    out
}

impl Comp {
    pub fn lines<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a Line> + 'a {
        self.items.iter().filter_map(move |i| match i {
            Item::Line(l) if l.name == name => Some(l),
            _ => None,
        })
    }

    pub fn line(&self, name: &str) -> Option<&Line> {
        self.items.iter().find_map(|i| match i {
            Item::Line(l) if l.name == name => Some(l),
            _ => None,
        })
    }

    pub fn text(&self, name: &str) -> Option<String> {
        self.line(name).map(Line::text)
    }

    pub fn events(&self) -> impl Iterator<Item = &Comp> {
        self.items.iter().filter_map(|i| match i {
            Item::Comp(c) if c.name == "VEVENT" => Some(c),
            _ => None,
        })
    }

    fn events_mut(&mut self) -> impl Iterator<Item = &mut Comp> {
        self.items.iter_mut().filter_map(|i| match i {
            Item::Comp(c) if c.name == "VEVENT" => Some(c),
            _ => None,
        })
    }

    fn remove(&mut self, names: &[&str]) {
        self.items.retain(|i| !matches!(i, Item::Line(l) if names.contains(&l.name.as_str())));
    }

    /// Put a line where the old one was, or before the first nested part (an alarm).
    fn put(&mut self, line: Line) {
        let at = self.items.iter().position(|i| matches!(i, Item::Line(l) if l.name == line.name));
        let name = line.name.clone();
        let at = at.unwrap_or_else(|| self.items.iter().position(|i| matches!(i, Item::Comp(_))).unwrap_or(self.items.len()));
        self.items.insert(at, Item::Line(line));
        let mut first = true;
        self.items.retain(|i| match i {
            Item::Line(l) if l.name == name => std::mem::take(&mut first),
            _ => true,
        });
    }

    /// Add a line next to others of the same name.
    fn add(&mut self, line: Line) {
        let at = self.items.iter().position(|i| matches!(i, Item::Comp(_))).unwrap_or(self.items.len());
        self.items.insert(at, Item::Line(line));
    }

    fn write(&self, out: &mut String) {
        fold(&format!("BEGIN:{}", self.name), out);
        for i in &self.items {
            match i {
                Item::Line(l) => fold(&l.raw, out),
                Item::Comp(c) => c.write(out),
            }
        }
        fold(&format!("END:{}", self.name), out);
    }

    pub fn serialize(&self) -> String {
        let mut out = String::new();
        self.write(&mut out);
        out
    }
}

/// Lines of at most 75 bytes, never cut inside a character.
fn fold(line: &str, out: &mut String) {
    let mut room = 75;
    for c in line.chars() {
        if c.len_utf8() > room {
            out.push_str("\r\n ");
            room = 74;
        }
        out.push(c);
        room -= c.len_utf8();
    }
    out.push_str("\r\n");
}

/// One VCALENDAR. None for anything that isn't exactly that: a file that can't be read in full
/// must never be written back.
pub fn parse(bytes: &[u8]) -> Option<Comp> {
    // Unfold on bytes: a fold may cut a character in two.
    let mut flat: Vec<u8> = Vec::with_capacity(bytes.len());
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    for line in bytes.split(|b| *b == b'\n') {
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        match line.first() {
            Some(b' ' | b'\t') if !flat.is_empty() => {
                flat.pop();
                flat.extend(&line[1..]);
            }
            _ => flat.extend(line),
        }
        flat.push(b'\n');
    }
    let text = String::from_utf8(flat).ok()?;
    let mut open: Vec<Comp> = Vec::new();
    let mut root = None;
    for raw in text.split('\n').filter(|l| !l.is_empty()) {
        if root.is_some() {
            return None;
        }
        let line = Line::parse(raw)?;
        match line.name.as_str() {
            "BEGIN" => {
                if open.len() > 8 {
                    return None;
                }
                open.push(Comp { name: line.value.trim().to_ascii_uppercase(), items: Vec::new() });
            }
            "END" => {
                let done = open.pop()?;
                if done.name != line.value.trim().to_ascii_uppercase() {
                    return None;
                }
                match open.last_mut() {
                    Some(parent) => parent.items.push(Item::Comp(done)),
                    None => root = Some(done),
                }
            }
            _ => open.last_mut()?.items.push(Item::Line(line)),
        }
    }
    root.filter(|r| r.name == "VCALENDAR")
}

// ---------------------------------------------------------------------------------------
// Times
// ---------------------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum When {
    Date(NaiveDate),
    Utc(DateTime<Utc>),
    Zoned(NaiveDateTime, Tz),
    /// No zone at all: the same clock time wherever the user is.
    Floating(NaiveDateTime),
}

/// "Europe/Oslo", and the longer names some programs write around it.
fn zone(name: &str) -> Option<Tz> {
    let parts: Vec<&str> = name.trim_matches('/').split('/').collect();
    (0..parts.len()).find_map(|i| parts[i..].join("/").parse::<Tz>().ok().filter(|_| i == 0 || parts.len() - i >= 2))
}

/// The instant of a clock time. In the hour a clock change skips, the offset before it counts.
fn settle<Z: TimeZone>(tz: &Z, local: NaiveDateTime) -> Option<DateTime<Utc>> {
    if let Some(t) = tz.from_local_datetime(&local).earliest() {
        return Some(t.with_timezone(&Utc));
    }
    let before = tz.from_local_datetime(&local.checked_sub_signed(Duration::hours(3))?).earliest()?;
    let offset = before.offset().fix();
    Some(offset.from_local_datetime(&local).single()?.with_timezone(&Utc))
}

impl When {
    fn read(value: &str, tzid: Option<&str>) -> Option<When> {
        let value = value.trim();
        if value.len() == 8 {
            return NaiveDate::parse_from_str(value, "%Y%m%d").ok().map(When::Date);
        }
        if let Some(v) = value.strip_suffix('Z') {
            return NaiveDateTime::parse_from_str(v, "%Y%m%dT%H%M%S").ok().map(|t| When::Utc(t.and_utc()));
        }
        let local = NaiveDateTime::parse_from_str(value, "%Y%m%dT%H%M%S").ok()?;
        match tzid {
            None => Some(When::Floating(local)),
            Some("UTC" | "GMT" | "Etc/UTC") => Some(When::Utc(local.and_utc())),
            Some(name) => zone(name).map(|tz| When::Zoned(local, tz)),
        }
    }

    pub fn of(line: &Line) -> Option<When> {
        When::read(&line.value, line.param("TZID"))
    }

    /// The occurrence named in an event id (`stamp`).
    pub fn from_stamp(stamp: &str) -> Option<When> {
        When::read(stamp, None)
    }

    pub fn instant(&self) -> Option<DateTime<Utc>> {
        match self {
            When::Date(_) => None,
            When::Utc(t) => Some(*t),
            When::Zoned(t, tz) => settle(tz, *t),
            When::Floating(t) => settle(&Local, *t),
        }
    }

    /// "20261215T023000Z", "20261215T093000" (floating) or "20261215" (all day).
    pub fn stamp(&self) -> Option<String> {
        Some(match self {
            When::Date(d) => d.format("%Y%m%d").to_string(),
            When::Floating(t) => t.format("%Y%m%dT%H%M%S").to_string(),
            _ => self.instant()?.format("%Y%m%dT%H%M%SZ").to_string(),
        })
    }

    fn same(&self, other: &When) -> bool {
        match (self, other) {
            (When::Date(a), When::Date(b)) => a == b,
            (When::Floating(a), When::Floating(b)) => a == b,
            _ => self.instant().is_some() && self.instant() == other.instant(),
        }
    }
}

/// A date property at `at`, written the way `like` is: the same zone, floating, or UTC. UTC too
/// when the clock time would not say which instant is meant (the hour a clock change repeats).
fn timed(name: &str, like: Option<&Line>, at: DateTime<Utc>) -> Line {
    let utc = || Line::new(name, &[], &at.format("%Y%m%dT%H%M%SZ").to_string());
    let Some(like) = like else { return utc() };
    let line = match (When::of(like), like.param("TZID")) {
        (Some(When::Zoned(_, tz)), Some(id)) => {
            let id = if id.contains([':', ';', ',']) { format!("\"{id}\"") } else { id.to_string() };
            Line::new(name, &[("TZID", &id)], &at.with_timezone(&tz).format("%Y%m%dT%H%M%S").to_string())
        }
        (Some(When::Floating(_)), _) => Line::new(name, &[], &at.with_timezone(&Local).format("%Y%m%dT%H%M%S").to_string()),
        _ => return utc(),
    };
    if When::of(&line).and_then(|w| w.instant()) == Some(at) {
        line
    } else {
        utc()
    }
}

/// Longer than any real event. Anyone can send an invitation, so its numbers are checked.
const LONGEST_DAYS: i64 = 3660;

/// "P1DT2H30M", "PT45M", "P2W". None for a negative, malformed or absurdly long one.
fn duration(value: &str) -> Option<Duration> {
    let rest = value.trim().trim_start_matches('+').strip_prefix('P')?;
    let mut total = Duration::zero();
    let mut digits = String::new();
    let mut any = false;
    for c in rest.chars() {
        match c {
            '0'..='9' if digits.len() < 7 => digits.push(c),
            'T' if digits.is_empty() => {}
            'W' | 'D' | 'H' | 'M' | 'S' => {
                let n: i64 = std::mem::take(&mut digits).parse().ok()?;
                let part = match c {
                    'W' => Duration::weeks(n),
                    'D' => Duration::days(n),
                    'H' => Duration::hours(n),
                    'M' => Duration::minutes(n),
                    _ => Duration::seconds(n),
                };
                total = total.checked_add(&part).filter(|t| t.num_days() <= LONGEST_DAYS)?;
                any = true;
            }
            _ => return None,
        }
    }
    (any && digits.is_empty()).then_some(total)
}

/// When an event is, all-day ones as dates with the end after the last day.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Span {
    Timed(DateTime<Utc>, DateTime<Utc>),
    Days(NaiveDate, NaiveDate),
}

/// None when a time can't be read with certainty (a zone nobody knows, say).
pub fn span(ev: &Comp) -> Option<Span> {
    let start = When::of(ev.line("DTSTART")?)?;
    let end = match ev.line("DTEND") {
        Some(l) => Some(When::of(l)?),
        None => None,
    };
    let lasts = match ev.line("DURATION") {
        Some(l) => Some(duration(&l.value)?),
        None => None,
    };
    if let When::Date(first) = start {
        let last = match (end, lasts) {
            (Some(When::Date(d)), _) if d > first => d,
            (None, Some(d)) if d.num_days() > 0 => first.checked_add_signed(Duration::days(d.num_days()))?,
            (Some(When::Date(_)) | None, _) => first.succ_opt()?,
            _ => return None,
        };
        return Some(Span::Days(first, last));
    }
    let from = start.instant()?;
    let to = match (end, lasts) {
        (Some(w), _) => w.instant()?,
        (None, Some(d)) => from.checked_add_signed(d)?,
        (None, None) => from,
    };
    Some(Span::Timed(from, to))
}

// ---------------------------------------------------------------------------------------
// Edits
// ---------------------------------------------------------------------------------------

/// Only what the user changed. An empty location or description clears it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Change {
    pub title: Option<String>,
    pub location: Option<String>,
    pub description: Option<String>,
    pub span: Option<(DateTime<Utc>, DateTime<Utc>)>,
}

const REPEATS: [&str; 4] = ["RRULE", "RDATE", "EXRULE", "EXDATE"];
/// What Apple keeps beside the location's words: the old place's map pin and travel time.
const PLACE: [&str; 3] = ["X-APPLE-STRUCTURED-LOCATION", "X-APPLE-TRAVEL-START", "GEO"];

/// The file holds a repeating event, or several versions of one.
pub fn is_series(cal: &Comp) -> bool {
    cal.events().count() != 1
        || cal.events().any(|e| e.line("RECURRENCE-ID").is_some() || REPEATS.iter().any(|n| e.line(n).is_some()))
}

fn read_only<T>() -> Result<T, String> {
    Err("read_only".into())
}

/// The event every occurrence follows. Exactly one, or nothing is changed.
fn master(cal: &Comp) -> Result<&Comp, String> {
    let mut all = cal.events().filter(|e| e.line("RECURRENCE-ID").is_none());
    match (all.next(), all.next()) {
        (Some(m), None) => Ok(m),
        _ => read_only(),
    }
}

fn is_occurrence(ev: &Comp, at: &When) -> bool {
    ev.line("RECURRENCE-ID").and_then(When::of).is_some_and(|w| w.same(at))
}

/// Some occurrence can't be told apart for certain: "this and all later ones" changed at once, or
/// a day with its own version that is named in a zone nobody knows or in another form than the
/// series' own start. Then nothing in the file is changed, or that day could end up twice.
fn unclear(cal: &Comp) -> bool {
    let kind = |w: When| match w {
        When::Date(_) => 0,
        When::Floating(_) => 1,
        _ => 2,
    };
    let start = cal.events().find(|e| e.line("RECURRENCE-ID").is_none()).map(|m| m.line("DTSTART").and_then(When::of).map(kind));
    cal.events().filter_map(|e| e.line("RECURRENCE-ID")).any(|l| {
        let named = When::of(l).map(kind);
        l.param("RANGE").is_some() || named.is_none() || start.is_some_and(|s| s != named)
    })
}

/// The first day of a series can arrive without saying that it belongs to one. It does when the
/// start the user saw is the series' own start; anything else stays unnamed, and is refused.
pub fn first_of(cal: &Comp, seen: Option<When>) -> Option<When> {
    let start = master(cal).ok()?.line("DTSTART").and_then(When::of)?;
    seen.filter(|s| is_series(cal) && s.same(&start))
}

/// The line that names one occurrence of the series, in the form its own start has.
fn occurrence_line(name: &str, m: &Comp, at: &When) -> Result<Line, String> {
    let start = m.line("DTSTART").ok_or("read_only")?;
    let line = match (When::of(start), at) {
        (Some(When::Date(_)), When::Date(d)) => Line::new(name, &[("VALUE", "DATE")], &d.format("%Y%m%d").to_string()),
        (Some(When::Floating(_)), When::Floating(t)) => Line::new(name, &[], &t.format("%Y%m%dT%H%M%S").to_string()),
        (Some(When::Utc(_) | When::Zoned(..)), When::Utc(t)) => timed(name, Some(start), *t),
        _ => return read_only(),
    };
    Ok(line)
}

/// A copy of the series' event for one day, to hold what is different on that day.
fn split_off(m: &Comp, at: &When) -> Result<Comp, String> {
    let from = at.instant().ok_or("read_only")?;
    let Some(Span::Timed(first, last)) = span(m) else { return read_only() };
    let mut one = m.clone();
    one.remove(&REPEATS);
    one.put(occurrence_line("DTSTART", m, at)?);
    if m.line("DTEND").is_some() {
        one.put(timed("DTEND", m.line("DTEND"), from.checked_add_signed(last - first).ok_or("read_only")?));
    }
    one.put(occurrence_line("RECURRENCE-ID", m, at)?);
    // An alarm's own id and "already shown" mark belong to the original.
    for i in &mut one.items {
        if let Item::Comp(c) = i {
            c.remove(&["UID", "X-WR-ALARMUID", "ACKNOWLEDGED"]);
        }
    }
    Ok(one)
}

fn touch(ev: &mut Comp, now: DateTime<Utc>, moved: bool) {
    let stamp = now.format("%Y%m%dT%H%M%SZ").to_string();
    ev.put(Line::new("DTSTAMP", &[], &stamp));
    ev.put(Line::new("LAST-MODIFIED", &[], &stamp));
    if moved {
        let n: u32 = ev.line("SEQUENCE").and_then(|l| l.value.trim().parse().ok()).unwrap_or(0);
        ev.put(Line::new("SEQUENCE", &[], &n.saturating_add(1).to_string()));
    }
}

/// The event as it stands now: the single one, or the given occurrence of a series.
pub fn current(cal: &Comp, at: Option<&When>) -> Result<Comp, String> {
    match at {
        None if is_series(cal) => read_only(),
        None => master(cal).cloned(),
        Some(_) if unclear(cal) => read_only(),
        Some(at) => match cal.events().find(|e| is_occurrence(e, at)) {
            Some(e) => Ok(e.clone()),
            None => {
                let m = master(cal)?;
                if !is_series(cal) {
                    return read_only();
                }
                split_off(m, at)
            }
        },
    }
}

/// Apply an edit. Returns false, with the file untouched, when there was nothing to change.
pub fn edit(cal: &mut Comp, at: Option<&When>, change: &Change, now: DateTime<Utc>) -> Result<bool, String> {
    let mut ev = current(cal, at)?;
    let Some(Span::Timed(from, to)) = span(&ev) else { return read_only() };
    let mut changed = false;
    for (name, new) in [("SUMMARY", &change.title), ("LOCATION", &change.location), ("DESCRIPTION", &change.description)] {
        let Some(new) = new else { continue };
        if ev.text(name).unwrap_or_default() == *new {
            continue;
        }
        changed = true;
        if new.is_empty() {
            ev.remove(&[name]);
        } else {
            ev.put(Line::new(name, &[], &escape(new)));
        }
        match name {
            "LOCATION" => ev.remove(&PLACE),
            // The same notes with formatting, which would now say something else.
            "DESCRIPTION" => ev.remove(&["X-ALT-DESC", "STYLED-DESCRIPTION"]),
            _ => {}
        }
    }
    let moved = change.span.filter(|s| *s != (from, to));
    if let Some((from, to)) = moved {
        let start = ev.line("DTSTART").cloned();
        let end = ev.line("DTEND").cloned().or_else(|| start.clone());
        ev.put(timed("DTSTART", start.as_ref(), from));
        ev.remove(&["DURATION"]);
        ev.put(timed("DTEND", end.as_ref(), to));
        changed = true;
    }
    if !changed {
        return Ok(false);
    }
    touch(&mut ev, now, moved.is_some());
    let old = cal.events_mut().find(|e| match at {
        None => true,
        Some(at) => is_occurrence(e, at),
    });
    match old {
        Some(old) => *old = ev,
        None => cal.items.push(Item::Comp(ev)),
    }
    Ok(true)
}

/// Take one occurrence out of a series: the day is left out, and its own version goes.
pub fn drop_occurrence(cal: &mut Comp, at: &When, now: DateTime<Utc>) -> Result<(), String> {
    if unclear(cal) || !is_series(cal) {
        return read_only();
    }
    let out = occurrence_line("EXDATE", master(cal)?, at)?;
    cal.items.retain(|i| !matches!(i, Item::Comp(c) if c.name == "VEVENT" && is_occurrence(c, at)));
    let m = cal.events_mut().find(|e| e.line("RECURRENCE-ID").is_none()).ok_or("read_only")?;
    m.add(out);
    touch(m, now, true);
    Ok(())
}

/// A new event's file. UTC: an exact instant needs no time zone table in the file.
pub fn new_event(uid: &str, title: &str, from: DateTime<Utc>, to: DateTime<Utc>, now: DateTime<Utc>) -> String {
    let mut ev = Comp { name: "VEVENT".into(), items: Vec::new() };
    ev.add(Line::new("UID", &[], uid));
    ev.add(timed("DTSTART", None, from));
    ev.add(timed("DTEND", None, to));
    ev.add(Line::new("SUMMARY", &[], &escape(title)));
    ev.add(Line::new("CREATED", &[], &now.format("%Y%m%dT%H%M%SZ").to_string()));
    touch(&mut ev, now, false);
    let cal = Comp {
        name: "VCALENDAR".into(),
        items: vec![
            Item::Line(Line::new("VERSION", &[], "2.0")),
            Item::Line(Line::new("PRODID", &[], PRODID)),
            Item::Line(Line::new("CALSCALE", &[], "GREGORIAN")),
            Item::Comp(ev),
        ],
    };
    cal.serialize()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(s: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc)
    }
    const NOW: &str = "2026-12-30T08:00:00Z";

    /// A weekly event in Oslo with an alarm, a moved week and lines nobody here knows.
    const WEEKLY: &str = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Apple Inc.//macOS 27//EN\r\nX-ODD;X-P=\"a:b;c\":keep, me\r\n\
BEGIN:VTIMEZONE\r\nTZID:Europe/Oslo\r\nBEGIN:STANDARD\r\nDTSTART:19701025T030000\r\nTZOFFSETFROM:+0200\r\nTZOFFSETTO:+0100\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n\
BEGIN:VEVENT\r\nUID:week-1\r\nDTSTAMP:20261001T000000Z\r\nDTSTART;TZID=Europe/Oslo:20261005T090000\r\nDTEND;TZID=Europe/Oslo:20261005T100000\r\n\
RRULE:FREQ=WEEKLY\r\nEXDATE;TZID=Europe/Oslo:20261012T090000\r\nSUMMARY;LANGUAGE=en:Swim\\, then coffee\r\nX-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC\r\nSEQUENCE:3\r\n\
BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nX-WR-ALARMUID:alarm-1\r\nUID:alarm-1\r\nEND:VALARM\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:week-1\r\nDTSTAMP:20261001T000000Z\r\nRECURRENCE-ID;TZID=Europe/Oslo:20261019T090000\r\nDTSTART;TZID=Europe/Oslo:20261019T110000\r\n\
DTEND;TZID=Europe/Oslo:20261019T120000\r\nSUMMARY:Swim late\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

    fn single(extra: &str) -> String {
        format!(
            "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:one\r\nDTSTART:20261215T023000Z\r\nDTEND:20261215T030000Z\r\nSUMMARY:Plan\r\n{extra}END:VEVENT\r\nEND:VCALENDAR\r\n"
        )
    }

    fn lines(s: &str) -> Vec<String> {
        s.replace("\r\n ", "").lines().map(String::from).collect()
    }

    /// Lines only in one of two files.
    fn diff(a: &str, b: &str) -> (Vec<String>, Vec<String>) {
        let (a, mut b) = (lines(a), lines(b));
        let gone = a.into_iter().filter(|l| b.iter().position(|x| x == l).map(|i| b.remove(i)).is_none()).collect();
        (gone, b)
    }

    #[test]
    fn a_file_comes_back_line_for_line() {
        assert_eq!(parse(WEEKLY.as_bytes()).unwrap().serialize(), WEEKLY);
        // A long line and a fold inside a character.
        let long = "Møte ✅ ".repeat(40);
        let file = single(&format!("DESCRIPTION:{long}\r\n"));
        let out = parse(file.as_bytes()).unwrap().serialize();
        assert!(out.split("\r\n").all(|l| l.len() <= 75), "folded at 75 bytes");
        assert_eq!(parse(out.as_bytes()).unwrap().events().next().unwrap().text("DESCRIPTION").unwrap(), long);
        let i = file.find('ø').unwrap() + 1;
        let mut cut = file.as_bytes()[..i].to_vec();
        cut.extend(b"\r\n ");
        cut.extend(&file.as_bytes()[i..]);
        assert_eq!(parse(&cut), parse(file.as_bytes()));
    }

    #[test]
    fn a_damaged_file_is_never_read() {
        for bad in [
            "",
            "hello",
            "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VCALENDAR\r\n",
            "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\nBEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n",
            "BEGIN:VCALENDAR\r\nno colon here\r\nEND:VCALENDAR\r\n",
            "BEGIN:VEVENT\r\nEND:VEVENT\r\n",
        ] {
            assert_eq!(parse(bad.as_bytes()), None, "{bad:?}");
        }
    }

    #[test]
    fn a_title_edit_changes_the_title_and_nothing_else() {
        let extra = "X-UNKNOWN;A=\"b;c\":1\\,2\r\nLOCATION:Office\r\nX-APPLE-STRUCTURED-LOCATION;VALUE=URI:geo:1,2\r\nBEGIN:VALARM\r\nTRIGGER:-PT5M\r\nACTION:DISPLAY\r\nEND:VALARM\r\n";
        let file = single(extra);
        let mut cal = parse(file.as_bytes()).unwrap();
        let change = Change { title: Some("Plan; big, \\ day".into()), ..Default::default() };
        assert_eq!(edit(&mut cal, None, &change, at(NOW)), Ok(true));
        let (gone, new) = diff(&file, &cal.serialize());
        assert_eq!(gone, ["SUMMARY:Plan"]);
        assert_eq!(new, ["SUMMARY:Plan\\; big\\, \\\\ day", "DTSTAMP:20261230T080000Z", "LAST-MODIFIED:20261230T080000Z"]);
        assert_eq!(cal.events().next().unwrap().text("SUMMARY").unwrap(), "Plan; big, \\ day");
    }

    #[test]
    fn the_same_values_change_nothing() {
        let file = single("");
        let mut cal = parse(file.as_bytes()).unwrap();
        let same = Change {
            title: Some("Plan".into()),
            location: Some(String::new()),
            span: Some((at("2026-12-15T09:30:00+07:00"), at("2026-12-15T10:00:00+07:00"))),
            ..Default::default()
        };
        assert_eq!(edit(&mut cal, None, &same, at(NOW)), Ok(false));
        assert_eq!(cal.serialize(), file);
    }

    #[test]
    fn a_new_place_drops_the_old_map_pin_and_empty_clears() {
        let file = single("LOCATION:Office\r\nX-APPLE-STRUCTURED-LOCATION;VALUE=URI:geo:1,2\r\nDESCRIPTION:Old\\nnotes\r\n");
        let mut cal = parse(file.as_bytes()).unwrap();
        let change = Change { location: Some("Home".into()), description: Some(String::new()), ..Default::default() };
        assert_eq!(edit(&mut cal, None, &change, at(NOW)), Ok(true));
        let out = cal.serialize();
        assert!(out.contains("LOCATION:Home\r\n") && !out.contains("geo:") && !out.contains("DESCRIPTION"));
    }

    #[test]
    fn a_move_keeps_the_events_own_zone() {
        let file = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:z\r\nDTSTART;TZID=America/New_York:20261215T090000\r\nDURATION:PT1H\r\nSUMMARY:Call\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let mut cal = parse(file.as_bytes()).unwrap();
        assert_eq!(span(cal.events().next().unwrap()), Some(Span::Timed(at("2026-12-15T14:00:00Z"), at("2026-12-15T15:00:00Z"))));
        let change = Change { span: Some((at("2026-12-15T16:00:00Z"), at("2026-12-15T16:30:00Z"))), ..Default::default() };
        edit(&mut cal, None, &change, at(NOW)).unwrap();
        let out = cal.serialize();
        assert!(out.contains("DTSTART;TZID=America/New_York:20261215T110000\r\n"));
        assert!(out.contains("DTEND;TZID=America/New_York:20261215T113000\r\n"));
        assert!(!out.contains("DURATION") && out.contains("SEQUENCE:1\r\n"));
    }

    #[test]
    fn the_repeated_hour_of_a_clock_change_is_written_exactly() {
        // 01:30 happens twice in New York on 1 November 2026. The second one is 06:30 UTC.
        let like = Line::new("DTSTART", &[("TZID", "America/New_York")], "20261101T000000");
        assert_eq!(timed("DTSTART", Some(&like), at("2026-11-01T05:30:00Z")).raw, "DTSTART;TZID=America/New_York:20261101T013000");
        assert_eq!(timed("DTSTART", Some(&like), at("2026-11-01T06:30:00Z")).raw, "DTSTART:20261101T063000Z");
        // 02:30 on 8 March doesn't exist: the offset before the change counts.
        assert_eq!(When::read("20260308T023000", Some("America/New_York")).unwrap().instant(), Some(at("2026-03-08T07:30:00Z")));
    }

    #[test]
    fn moving_one_occurrence_leaves_the_series_alone() {
        let mut cal = parse(WEEKLY.as_bytes()).unwrap();
        // 26 October: Oslo is back on winter time, so 09:00 is 08:00 UTC.
        let day = When::from_stamp("20261026T080000Z").unwrap();
        let change = Change { span: Some((at("2026-10-26T12:00:00Z"), at("2026-10-26T13:00:00Z"))), ..Default::default() };
        assert_eq!(edit(&mut cal, Some(&day), &change, at(NOW)), Ok(true));
        let (gone, new) = diff(WEEKLY, &cal.serialize());
        assert_eq!(gone, Vec::<String>::new(), "nothing of the series is touched");
        for want in ["RECURRENCE-ID;TZID=Europe/Oslo:20261026T090000", "DTSTART;TZID=Europe/Oslo:20261026T130000", "DTEND;TZID=Europe/Oslo:20261026T140000", "SEQUENCE:4", "TRIGGER:-PT15M"] {
            assert!(new.iter().any(|l| l == want), "{want} in {new:?}");
        }
        assert!(!new.iter().any(|l| l.starts_with("RRULE") || l.starts_with("EXDATE") || l.contains("alarm-1")));
        assert_eq!(cal.events().count(), 3);
    }

    #[test]
    fn an_occurrence_with_its_own_version_is_edited_in_place() {
        let mut cal = parse(WEEKLY.as_bytes()).unwrap();
        // Named by the time the series gave it (07:00 UTC), not by where it was moved to.
        let day = When::from_stamp("20261019T070000Z").unwrap();
        let change = Change { title: Some("Swim later".into()), ..Default::default() };
        assert_eq!(edit(&mut cal, Some(&day), &change, at(NOW)), Ok(true));
        assert_eq!(cal.events().count(), 2);
        let (gone, _) = diff(WEEKLY, &cal.serialize());
        assert_eq!(gone, ["DTSTAMP:20261001T000000Z", "SUMMARY:Swim late"]);
    }

    #[test]
    fn deleting_one_occurrence_leaves_the_others() {
        let mut cal = parse(WEEKLY.as_bytes()).unwrap();
        drop_occurrence(&mut cal, &When::from_stamp("20261019T070000Z").unwrap(), at(NOW)).unwrap();
        let out = cal.serialize();
        assert!(out.contains("RRULE:FREQ=WEEKLY\r\n") && out.contains("EXDATE;TZID=Europe/Oslo:20261012T090000\r\n"));
        assert!(out.contains("EXDATE;TZID=Europe/Oslo:20261019T090000\r\n") && !out.contains("Swim late"));
        // An all-day series.
        let days = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:d\r\nDTSTART;VALUE=DATE:20261201\r\nRRULE:FREQ=DAILY\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let mut cal = parse(days.as_bytes()).unwrap();
        drop_occurrence(&mut cal, &When::from_stamp("20261205").unwrap(), at(NOW)).unwrap();
        assert!(cal.serialize().contains("EXDATE;VALUE=DATE:20261205\r\n"));
    }

    #[test]
    fn a_whole_series_is_never_changed_by_mistake() {
        let change = Change { title: Some("x".into()), ..Default::default() };
        let mut cal = parse(WEEKLY.as_bytes()).unwrap();
        // No occurrence named, one of another kind, and a file with one event only.
        assert!(edit(&mut cal, None, &change, at(NOW)).is_err());
        assert!(edit(&mut cal, Some(&When::from_stamp("20261026").unwrap()), &change, at(NOW)).is_err());
        assert!(drop_occurrence(&mut cal, &When::from_stamp("20261026T090000").unwrap(), at(NOW)).is_err());
        assert_eq!(cal.serialize(), WEEKLY);
        let mut one = parse(single("").as_bytes()).unwrap();
        assert!(edit(&mut one, Some(&When::from_stamp("20261215T023000Z").unwrap()), &change, at(NOW)).is_err());
        assert!(drop_occurrence(&mut one, &When::from_stamp("20261215T023000Z").unwrap(), at(NOW)).is_err());
        // "This and all later ones", and a zone nobody knows.
        let later = WEEKLY.replace("RECURRENCE-ID;TZID", "RECURRENCE-ID;RANGE=THISANDFUTURE;TZID");
        let odd = WEEKLY.replace("Europe/Oslo", "Office time");
        // One day has its own version, named in a way that can't be matched for certain.
        let zone = WEEKLY.replace("RECURRENCE-ID;TZID=Europe/Oslo", "RECURRENCE-ID;TZID=W. Europe Standard Time");
        let date = WEEKLY.replace("RECURRENCE-ID;TZID=Europe/Oslo:20261019T090000", "RECURRENCE-ID;VALUE=DATE:20261019");
        let floating = WEEKLY.replace("RECURRENCE-ID;TZID=Europe/Oslo", "RECURRENCE-ID");
        for file in [later, odd, zone, date, floating] {
            assert_ne!(file, WEEKLY);
            let mut cal = parse(file.as_bytes()).unwrap();
            for day in ["20261019T070000Z", "20261026T080000Z"] {
                let day = When::from_stamp(day).unwrap();
                assert!(edit(&mut cal, Some(&day), &change, at(NOW)).is_err());
                assert!(drop_occurrence(&mut cal, &day, at(NOW)).is_err());
            }
            assert_eq!(cal.serialize(), file);
        }
    }

    #[test]
    fn the_first_day_is_known_by_its_start_and_nothing_else_is() {
        let cal = parse(WEEKLY.as_bytes()).unwrap();
        let see = |s: &str| first_of(&cal, When::from_stamp(s));
        assert_eq!(see("20261005T070000Z"), When::from_stamp("20261005T070000Z"));
        assert_eq!(see("20261026T080000Z"), None);
        assert_eq!(see("20261005"), None);
        assert_eq!(first_of(&cal, None), None);
        // Not a series: nothing to name.
        assert_eq!(first_of(&parse(single("").as_bytes()).unwrap(), When::from_stamp("20261215T023000Z")), None);
    }

    #[test]
    fn times_days_and_lengths() {
        let read = |body: &str| {
            let file = format!("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\n{body}END:VEVENT\r\nEND:VCALENDAR\r\n");
            span(parse(file.as_bytes()).unwrap().events().next().unwrap())
        };
        let d = |s: &str| NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap();
        assert_eq!(read("DTSTART;VALUE=DATE:20261224\r\nDTEND;VALUE=DATE:20261227\r\n"), Some(Span::Days(d("2026-12-24"), d("2026-12-27"))));
        assert_eq!(read("DTSTART;VALUE=DATE:20261224\r\n"), Some(Span::Days(d("2026-12-24"), d("2026-12-25"))));
        assert_eq!(read("DTSTART:20261224T100000Z\r\nDURATION:P1DT2H30M\r\n"), Some(Span::Timed(at("2026-12-24T10:00:00Z"), at("2026-12-25T12:30:00Z"))));
        assert_eq!(read("DTSTART;TZID=/freeassociation.sourceforge.net/Europe/Oslo:20261224T100000\r\n"), Some(Span::Timed(at("2026-12-24T09:00:00Z"), at("2026-12-24T09:00:00Z"))));
        assert_eq!(read("DTSTART;TZID=Office time:20261224T100000\r\nDTEND:20261224T120000Z\r\n"), None);
        assert_eq!(read("DTSTART:20261224T100000Z\r\nDURATION:-PT5M\r\n"), None);
        assert_eq!(read("SUMMARY:No start\r\n"), None);
        // Numbers nobody means: unreadable, never a crash.
        for silly in ["P9999999W", &"P9999999W".repeat(3), &format!("P{}", "9999999W".repeat(4000)), "PT9999999H", "P99999999D"] {
            assert_eq!(read(&format!("DTSTART:20261224T100000Z\r\nDURATION:{silly}\r\n")), None);
            assert_eq!(read(&format!("DTSTART;VALUE=DATE:20261224\r\nDURATION:{silly}\r\n")), None);
        }
        for edge in ["00000101T000000", "99991231T235959"] {
            read(&format!("DTSTART;TZID=America/New_York:{edge}\r\nDURATION:P3000D\r\n"));
            read(&format!("DTSTART:{edge}\r\nDTEND:{edge}Z\r\n"));
            read(&format!("DTSTART;VALUE=DATE:{}\r\n", &edge[..8]));
        }
    }

    #[test]
    fn a_new_event_is_complete() {
        let file = new_event("ABC", "Lunch, with Sam", at("2026-12-15T12:00:00+07:00"), at("2026-12-15T12:45:00+07:00"), at(NOW));
        let cal = parse(file.as_bytes()).unwrap();
        let ev = cal.events().next().unwrap();
        assert_eq!(ev.text("SUMMARY").unwrap(), "Lunch, with Sam");
        assert_eq!(span(ev), Some(Span::Timed(at("2026-12-15T05:00:00Z"), at("2026-12-15T05:45:00Z"))));
        for name in ["UID", "DTSTAMP", "DTEND"] {
            assert!(ev.line(name).is_some(), "{name}");
        }
        assert!(!is_series(&cal));
    }
}
