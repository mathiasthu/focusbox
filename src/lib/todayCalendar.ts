// Today view: the day calendar's geometry. Pure; callers pass the times in.
//
// The column shows 8 AM to 10 PM. Events come from Google Calendar (google_events in
// today.rs), the "now" line from the clock, and the Up next task is drawn as a clay block
// starting at the next five minutes. That block is only drawn here; it becomes an event when
// the user drags it to a time. Creating, moving and deleting real events is calendarEdit.ts
// and calendar_edit.rs.

export const DAY_START_HOUR = 8;
export const DAY_END_HOUR = 22;
export const HOUR_PX = 44;
export const DAY_MINUTES = (DAY_END_HOUR - DAY_START_HOUR) * 60;
export const DAY_PX = (DAY_END_HOUR - DAY_START_HOUR) * HOUR_PX;
const MIN_BLOCK_PX = 18;
// At the whole-day grid's minimum 1.4 scale, leave 24px for a clickable event plus its 2px gap.
const WHOLE_DAY_MIN_PX = 19;

export interface CalEvent {
  id: string;
  title: string;
  /** RFC 3339 for a timed event, "YYYY-MM-DD" for an all-day one. */
  start: string;
  end: string;
  allDay: boolean;
  /** False for an event shown as "Free" in Google: Up next may go over it. Default busy. */
  busy?: boolean;
  /** True for Google's own "Focus time" events. */
  focusTime?: boolean;
  /** Index of its calendar: picks one of the tints. */
  calendar: number;
  /** Details for the event card and for editing (today.rs `EventOut`). Optional: old data and tests omit them. */
  calendarId?: string;
  calendarName?: string;
  /** The calendar's access role is owner or writer. */
  canEdit?: boolean;
  htmlLink?: string;
  location?: string;
  /** As Google sends it, maybe HTML: calendarEdit.ts `htmlToText` makes it plain text. */
  description?: string;
  /** Other people on an event the user runs; deleting it emails them (today.rs `EventOut.guests`). */
  guests?: number;
  /** The event's time is the user's to change (today.rs `can_move`): not someone else's invitation. */
  canMove?: boolean;
  /** Google returned a complete, writable timed occurrence. */
  canUpdate?: boolean;
  /** The version of this occurrence. Older and optimistic results may lack it. */
  etag?: string;
  descriptionTruncated?: boolean;
  locationTruncated?: boolean;
}

export interface Placed {
  id: string;
  calendarId?: string;
  title: string;
  top: number;
  height: number;
  /** Overlap columns: this event sits in column `col` of `cols`. */
  col: number;
  cols: number;
  tint: number;
  /** "9:00–10:30" */
  time: string;
  /** Other people on it: moving or deleting emails them. */
  guests?: number;
  work?: boolean;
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

type Box = Pick<Placed, "top" | "height" | "col" | "cols">;

/** Classic uses event times for columns and draws the suggestion separately. */
export function layoutEvents(events: CalEvent[], now: number): Placed[] {
  return layoutGrid(events, now, false, null).placed;
}

/** Every card on the whole-day page needs its own clickable space, including the suggested task. */
export function layoutWholeDay(events: CalEvent[], now: number, slot: Pick<Box, "top" | "height"> | null) {
  const suggestion = slot && { top: slot.top, height: slot.height, col: 0, cols: 1 };
  return layoutGrid(events, now, true, suggestion);
}

function layoutGrid(events: CalEvent[], now: number, wholeDay: boolean, suggestion: Box | null) {
  const placed: Placed[] = [];
  const items: { box: Box | Placed; end: number }[] = [];
  for (const e of events) {
    if (e.allDay) continue;
    const s = Date.parse(e.start);
    const en = Date.parse(e.end);
    if (!(en > s)) continue;
    const a = Math.max(0, minutesIntoDay(s, now));
    const b = Math.min(DAY_MINUTES, minutesIntoDay(en, now));
    if (b <= a) continue;

    // Keep even a last-minute event and its resize handle inside the grid.
    const height = Math.max(wholeDay ? WHOLE_DAY_MIN_PX : MIN_BLOCK_PX, minToPx(b - a));
    const top = wholeDay ? Math.min(minToPx(a), DAY_PX - height) : minToPx(a);
    const box: Placed = {
      id: e.id,
      calendarId: e.calendarId,
      ...(e.guests ? { guests: e.guests } : {}),
      ...(wholeDay && isWorkBlock(e) ? { work: true } : {}),
      title: e.title,
      top,
      height,
      col: 0,
      cols: 1,
      tint: ((e.calendar % TINTS) + TINTS) % TINTS,
      time: timeRange(s, en),
    };
    items.push({ box, end: wholeDay ? top + height : minToPx(b) });
  }
  if (suggestion) items.push({ box: suggestion, end: suggestion.top + suggestion.height });
  items.sort((a, b) => a.box.top - b.box.top || b.end - a.end);

  // A group of intersecting cards shares a column count. Reuse each column as soon as it clears.
  const ends: number[] = [];
  let first = 0;
  let groupEnd = -Infinity;
  const finishGroup = (until: number) => {
    for (; first < until; first++) items[first].box.cols = ends.length;
    ends.length = 0;
  };
  for (const [i, { box, end }] of items.entries()) {
    // Allow for rounding when two adjoining times are converted to pixels independently.
    const start = box.top + 1e-6;
    if (start >= groupEnd) finishGroup(i);
    let col = 0;
    while (ends[col] > start) col++;
    ends[col] = end;
    box.col = col;
    groupEnd = Math.max(groupEnd, end);
    if ("id" in box) placed.push(box);
  }
  finishGroup(items.length);
  return { placed, suggestion };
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

/** The shortest slot the Up next block asks for: one line of its label. */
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

// Titles that mean "time set aside for my own tasks". Free/busy can't tell: people mark
// their blocks (and their meals) either way. "Work" alone is too common ("Work permit"), so
// it only counts as the whole title or next to block, session, time or hours.
const WORK_TITLE = /\bfocus\b|\bdeep work\b|\bhardest task\b|^\s*work\s*$|\bwork (block|session|time|hour)s?\b/i;

/** Time set aside for tasks: a Google Focus time event, or a title that says so. */
export function isWorkBlock(e: CalEvent): boolean {
  return !e.allDay && (e.focusTime === true || WORK_TITLE.test(e.title));
}

type Span = [number, number];

/** Timed events as [start, end] minutes into the day, broken ones dropped. */
function spans(events: CalEvent[], now: number): Span[] {
  return events
    .filter((e) => !e.allDay)
    .map((e): Span => [minutesIntoDay(Date.parse(e.start), now), minutesIntoDay(Date.parse(e.end), now)])
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a);
}

/** Overlapping or touching spans joined, in order. */
function joined(list: Span[]): Span[] {
  const out: Span[] = [];
  for (const [a, b] of [...list].sort((p, q) => p[0] - q[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/**
 * Where the Up next block goes, from the next five minutes (or 8 AM, before the day starts).
 *
 * With work blocks in the calendar today, only inside them, around the busy events they
 * hold: the first gap that fits the task's length (at least 30 minutes), else the first gap
 * of 30 minutes, cut to its end. Null once the blocks are over. Without work blocks the
 * whole day to 10 PM counts.
 *
 * `labelSlot` is what the full label needs (see labelSlotMinutes). It never moves the task:
 * the block is drawn that tall when the gap allows, else `tight`, with a one-line label.
 *
 * Busy timed events block time; all-day events and events shown as "Free" don't.
 */
export function upNextBlock(
  now: number,
  minutes: number | null,
  events: CalEvent[] = [],
  labelSlot: number = MIN_SLOT_MINUTES,
): { top: number; height: number; start: number; tight: boolean } | null {
  const m = minutesIntoDay(now, now);
  if (m >= DAY_MINUTES) return null;
  const from = m < 0 ? 0 : Math.ceil(m / 5) * 5;
  const len = Math.max(MIN_SLOT_MINUTES, minutes && minutes > 0 ? minutes : 0);
  const work = joined(spans(events.filter(isWorkBlock), now));
  const busy = joined(spans(events.filter((e) => e.busy !== false && !isWorkBlock(e)), now));

  // The gaps between busy events, inside the work blocks (or the whole day).
  const gaps: Span[] = [];
  for (const [a, b] of work.length ? work : [[0, DAY_MINUTES] as Span]) {
    const end = Math.min(b, DAY_MINUTES);
    let start = Math.max(a, from);
    for (const [x, y] of busy) {
      if (y <= start || x >= end) continue;
      if (x > start) gaps.push([start, x]);
      start = Math.ceil(y / 5) * 5;
    }
    if (end > start) gaps.push([start, end]);
  }

  const size = ([a, b]: Span) => b - a;
  const gap = gaps.find((g) => size(g) >= len) ?? (work.length ? gaps.find((g) => size(g) >= MIN_SLOT_MINUTES) : undefined);
  if (!gap) return null;
  const start = gap[0];
  const at = new Date(dayStartMs(now));
  at.setHours(DAY_START_HOUR, 0, 0, 0);
  const drawn = Math.min(Math.max(len, labelSlot), size(gap));
  return { top: minToPx(start), height: minToPx(drawn), start: at.getTime() + start * 60_000, tight: drawn < labelSlot };
}

/** "Fri 11 Dec", written like the Tasks tab's days. */
export function dayHeading(now: number): string {
  const d = new Date(now);
  const wd = d.toLocaleDateString("en-GB", { weekday: "short" });
  const mo = d.toLocaleDateString("en-GB", { month: "short" });
  return `${wd} ${d.getDate()} ${mo}`;
}

/** Calendar lines for the Ask prompt: what's left of today, "14:00-15:00 Title", and what it is. */
export function remainingEvents(
  events: CalEvent[],
  now: number,
): { start: string; end: string; title: string; kind: "work block" | "busy" | "free" }[] {
  return events
    .filter((e) => !e.allDay && Date.parse(e.end) > now)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    .slice(0, 20)
    .map((e) => ({
      start: clockLabel(Date.parse(e.start)),
      end: clockLabel(Date.parse(e.end)),
      title: e.title,
      kind: isWorkBlock(e) ? "work block" : e.busy === false ? "free" : "busy",
    }));
}
