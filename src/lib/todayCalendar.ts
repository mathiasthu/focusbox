// Today view: the day calendar's geometry. Pure; callers pass the times in.
//
// The column shows 8 AM to 10 PM. Events come from Google Calendar (google_events in
// today.rs), the "now" line from the clock, and the Up next task is drawn as a clay block
// starting at the next five minutes. In v1 that block is only drawn here: nothing is ever
// written to the calendar (the "Place tasks in calendar" setting is stored, not used yet).

export const DAY_START_HOUR = 8;
export const DAY_END_HOUR = 22;
export const HOUR_PX = 44;
export const DAY_MINUTES = (DAY_END_HOUR - DAY_START_HOUR) * 60;
export const DAY_PX = (DAY_END_HOUR - DAY_START_HOUR) * HOUR_PX;
const MIN_BLOCK_PX = 18;

export interface CalEvent {
  id: string;
  title: string;
  /** RFC 3339 for a timed event, "YYYY-MM-DD" for an all-day one. */
  start: string;
  end: string;
  allDay: boolean;
  /** False for an event shown as "Free" in Google: Up next may go over it. Default busy. */
  busy?: boolean;
  /** Index of its calendar: picks one of the tints. */
  calendar: number;
}

export interface Placed {
  id: string;
  title: string;
  top: number;
  height: number;
  /** Overlap columns: this event sits in column `col` of `cols`. */
  col: number;
  cols: number;
  tint: number;
  /** "9:00–10:30" */
  time: string;
}

export const TINTS = 4;

/** Local midnight of the day that contains `now`. */
export function dayStartMs(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** The window to ask Google for: 8 AM to 10 PM local, as ISO strings. */
export function dayWindow(now: number): { timeMin: string; timeMax: string } {
  const d0 = new Date(dayStartMs(now));
  const a = new Date(d0);
  a.setHours(DAY_START_HOUR, 0, 0, 0);
  const b = new Date(d0);
  b.setHours(DAY_END_HOUR, 0, 0, 0);
  return { timeMin: a.toISOString(), timeMax: b.toISOString() };
}

/** Minutes after 8 AM on the day of `now` (may be negative or past the end). */
export function minutesIntoDay(t: number, now: number): number {
  const d = new Date(dayStartMs(now));
  d.setHours(DAY_START_HOUR, 0, 0, 0);
  return (t - d.getTime()) / 60_000;
}

export function minToPx(min: number): number {
  return (min / 60) * HOUR_PX;
}

/** "13:05": 24-hour, for prompts sent to Claude. */
export function clockLabel(t: number): string {
  const d = new Date(t);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function parts12(t: number): { hm: string; ap: "AM" | "PM" } {
  const d = new Date(t);
  const h = d.getHours();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return { hm: `${h12}:${String(d.getMinutes()).padStart(2, "0")}`, ap: h < 12 ? "AM" : "PM" };
}

/** "1:05 PM": what the calendar shows, matching its "1 PM" hour labels. */
export function timeLabel(t: number): string {
  const p = parts12(t);
  return `${p.hm} ${p.ap}`;
}

/** "9:00–10:30 AM", or "11:30 AM–12:30 PM" when the range crosses noon. */
export function timeRange(start: number, end: number): string {
  const a = parts12(start);
  const b = parts12(end);
  return a.ap === b.ap ? `${a.hm}–${b.hm} ${b.ap}` : `${a.hm} ${a.ap}–${b.hm} ${b.ap}`;
}

/** "8 AM" … "9 PM": one label per hour line. */
export function hourLabels(): { label: string; top: number }[] {
  const out = [];
  for (let h = DAY_START_HOUR; h < DAY_END_HOUR; h++) {
    const h12 = h % 12 === 0 ? 12 : h % 12;
    out.push({ label: `${h12} ${h < 12 ? "AM" : "PM"}`, top: (h - DAY_START_HOUR) * HOUR_PX });
  }
  return out;
}

/**
 * Timed events placed in the 8 AM–10 PM column. Events outside the window are dropped,
 * events that cross its edges are clipped, and overlapping events share the width
 * (each cluster of overlaps gets as many columns as it needs).
 */
export function layoutEvents(events: CalEvent[], now: number): Placed[] {
  const items = events
    .filter((e) => !e.allDay)
    .map((e) => {
      const s = Date.parse(e.start);
      const en = Date.parse(e.end);
      return { e, s, en, a: minutesIntoDay(s, now), b: minutesIntoDay(en, now) };
    })
    .filter((x) => Number.isFinite(x.s) && Number.isFinite(x.en) && x.en > x.s)
    .filter((x) => x.b > 0 && x.a < DAY_MINUTES)
    .map((x) => ({ ...x, a: Math.max(0, x.a), b: Math.min(DAY_MINUTES, x.b) }))
    .sort((p, q) => p.a - q.a || q.b - p.b);

  const placed: Placed[] = [];
  let cluster: { item: (typeof items)[number]; col: number }[] = [];
  let clusterEnd = -Infinity;
  const flush = () => {
    const cols = cluster.reduce((m, c) => Math.max(m, c.col + 1), 1);
    for (const { item, col } of cluster) {
      const top = minToPx(item.a);
      placed.push({
        id: item.e.id,
        title: item.e.title,
        top,
        height: Math.max(MIN_BLOCK_PX, minToPx(item.b - item.a)),
        col,
        cols,
        tint: ((item.e.calendar % TINTS) + TINTS) % TINTS,
        time: timeRange(item.s, item.en),
      });
    }
    cluster = [];
  };
  for (const item of items) {
    if (cluster.length && item.a >= clusterEnd) {
      flush();
      clusterEnd = -Infinity;
    }
    // First column whose last event has ended.
    const used = new Set(cluster.filter((c) => c.item.b > item.a).map((c) => c.col));
    let col = 0;
    while (used.has(col)) col++;
    cluster.push({ item, col });
    clusterEnd = Math.max(clusterEnd, item.b);
  }
  if (cluster.length) flush();
  return placed;
}

/** All-day events, shown as chips above the grid. */
export function allDayEvents(events: CalEvent[]): CalEvent[] {
  return events.filter((e) => e.allDay);
}

/** Pixel offset of the "now" line, or null outside 8 AM–10 PM. */
export function nowLine(now: number): number | null {
  const m = minutesIntoDay(now, now);
  return m < 0 || m > DAY_MINUTES ? null : minToPx(m);
}

/** The shortest slot the Up next block asks for, so its label always has room. */
export const MIN_SLOT_MINUTES = 30;
// The block's label ("▶ 11:30 · title") wraps at about this many characters in the
// 280px column, and each line needs about this many pixels (padding included below).
const LABEL_CHARS_PER_LINE = 30;
const LABEL_LINE_PX = 14.5;
const LABEL_PADDING_PX = 6;

/**
 * Minutes of calendar the Up next label needs so it shows in full without running into
 * the next event: one line for a short title, more for a long one. At least 30.
 */
export function labelSlotMinutes(title: string): number {
  // + 8: the small "SUGGESTED" tag in front of the title.
  const lines = Math.max(1, Math.ceil((title.trim().length + 8) / LABEL_CHARS_PER_LINE));
  const px = lines * LABEL_LINE_PX + LABEL_PADDING_PX;
  return Math.max(MIN_SLOT_MINUTES, Math.ceil(((px / HOUR_PX) * 60) / 5) * 5);
}

/**
 * Where the Up next block goes: the first free slot from the next five minutes (or 8 AM,
 * before the day starts) that fits the task's length and its label (`minSlot`, at least
 * 30 minutes; see labelSlotMinutes). Busy timed events block time; all-day events and events shown as "Free" don't.
 * Null when nothing fits before 10 PM.
 */
export function upNextBlock(
  now: number,
  minutes: number | null,
  events: CalEvent[] = [],
  minSlot: number = MIN_SLOT_MINUTES,
): { top: number; height: number; start: number } | null {
  const m = minutesIntoDay(now, now);
  if (m >= DAY_MINUTES) return null;
  const len = Math.max(minSlot, MIN_SLOT_MINUTES, minutes && minutes > 0 ? minutes : 0);
  const busy = events
    .filter((e) => !e.allDay && e.busy !== false)
    .map((e) => [minutesIntoDay(Date.parse(e.start), now), minutesIntoDay(Date.parse(e.end), now)])
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a);
  let start = m < 0 ? 0 : Math.ceil(m / 5) * 5;
  // Push past every busy event the slot overlaps, until a pass moves nothing.
  for (let moved = true; moved; ) {
    moved = false;
    for (const [a, b] of busy) {
      if (a < start + len && b > start) {
        start = Math.ceil(b / 5) * 5;
        moved = true;
      }
    }
  }
  if (start + len > DAY_MINUTES) return null;
  const at = new Date(dayStartMs(now));
  at.setHours(DAY_START_HOUR, 0, 0, 0);
  return { top: minToPx(start), height: minToPx(len), start: at.getTime() + start * 60_000 };
}

/** "FRI 11 DEC" */
export function dayHeading(now: number): string {
  const d = new Date(now);
  const wd = d.toLocaleDateString("en-GB", { weekday: "short" });
  const mo = d.toLocaleDateString("en-GB", { month: "short" });
  return `${wd} ${d.getDate()} ${mo}`.toUpperCase();
}

/** Calendar lines for the Ask prompt: what's left of today, "14:00-15:00 Title". */
export function remainingEvents(events: CalEvent[], now: number): { start: string; end: string; title: string }[] {
  return events
    .filter((e) => !e.allDay && Date.parse(e.end) > now)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    .slice(0, 20)
    .map((e) => ({ start: clockLabel(Date.parse(e.start)), end: clockLabel(Date.parse(e.end)), title: e.title }));
}
