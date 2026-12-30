// Day calendar editing: the pure parts. Pointer position to snapped minutes, moving an
// event by a drag, Google's
// description HTML to plain text, which events can be deleted, and the device-local choice
// of the calendar new events go into. The Google calls live in calendar_edit.rs.
import { DAY_END_HOUR, DAY_START_HOUR, HOUR_PX, MIN_SLOT_MINUTES, dayStartMs, type CalEvent } from "./todayCalendar";

/** A drawn block snaps to quarter hours. */
export const SNAP_MINUTES = 15;
/** Less pointer travel than this is a plain click, which does nothing. */
export const MIN_DRAG_PX = 4;
/** Device-local, never synced: the id of the calendar new events go into. */
export const CALENDAR_TARGET_KEY = "focusbox-calendar-target";
export const DEFAULT_CALENDAR = "primary";

const FIRST_MIN = DAY_START_HOUR * 60;
const LAST_MIN = DAY_END_HOUR * 60;

/**
 * Minutes after midnight at a pointer height `y` (pixels from the top of the grid). The
 * grid is drawn `k` times its natural size so the day fills the column, so one hour is
 * HOUR_PX * k pixels tall.
 */
export function pointerToMinutes(y: number, k: number): number {
  return (y / (HOUR_PX * k)) * 60 + FIRST_MIN;
}

/** Minutes after midnight to pixels from the top of the grid (the inverse of the above). */
export function minutesToPx(min: number, k: number): number {
  return ((min - FIRST_MIN) / 60) * HOUR_PX * k;
}

export interface MinuteRange {
  /** Minutes after midnight, on a quarter hour. */
  start: number;
  end: number;
}

/**
 * The block a drag from `y0` to `y1` draws: dragging up or down both work, the start rounds
 * down and the end rounds up to a quarter hour (so the block covers what was swept), it is
 * at least 15 minutes long and stays inside 8 AM to 10 PM. Null for a click that barely moved.
 */
export function dragRange(y0: number, y1: number, k: number): MinuteRange | null {
  if (!(k > 0) || Math.abs(y1 - y0) < MIN_DRAG_PX) return null;
  const clamp = (m: number) => Math.min(LAST_MIN, Math.max(FIRST_MIN, m));
  const a = clamp(pointerToMinutes(Math.min(y0, y1), k));
  const b = clamp(pointerToMinutes(Math.max(y0, y1), k));
  let start = Math.floor(a / SNAP_MINUTES) * SNAP_MINUTES;
  let end = Math.ceil(b / SNAP_MINUTES) * SNAP_MINUTES;
  if (end - start < SNAP_MINUTES) end = start + SNAP_MINUTES;
  if (end > LAST_MIN) {
    end = LAST_MIN;
    start = Math.min(start, LAST_MIN - SNAP_MINUTES);
  }
  return { start, end };
}

export interface TimeSpan {
  /** Epoch ms. */
  start: number;
  end: number;
}

/**
 * Where an event lands after its block is dragged `dy` pixels: the start snaps to a quarter
 * hour, the length never changes, and it stays inside 8 AM to 10 PM. Less than half a quarter
 * hour of travel is no move at all, so a shaky click can't shift an event that starts at 9:10. The sums use the real
 * times, not the drawn block, which is clipped at the grid's edges. An event that already
 * reaches past an edge (dinner to 11 PM) may stay as far out as it was, never further.
 */
export function movedSpan(span: TimeSpan, dy: number, k: number): TimeSpan {
  const travel = (dy / (HOUR_PX * k)) * 60;
  if (!(k > 0) || Math.abs(travel) < SNAP_MINUTES / 2) return span;
  const s = new Date(span.start);
  const from = s.getHours() * 60 + s.getMinutes();
  const length = (span.end - span.start) / 60_000;
  const lowest = Math.min(FIRST_MIN, from);
  const highest = Math.max(FIRST_MIN, LAST_MIN - length, from);
  const snapped = Math.round((from + travel) / SNAP_MINUTES) * SNAP_MINUTES;
  // Always the event's own day, even when midnight passes during the drag.
  const start = minutesToMs(dayStartMs(span.start), Math.min(highest, Math.max(lowest, snapped)));
  return { start, end: start + (span.end - span.start) };
}

export type ResizeEdge = "start" | "end";

/** Snap only the edge being dragged. The other endpoint can be off the
 * quarter hour, include seconds or fall on the following day. */
export function resizedSpan(span: TimeSpan, dy: number, k: number, edge: ResizeEdge = "end"): TimeSpan {
  const travel = (dy / (HOUR_PX * k)) * 60_000 * 60;
  const step = SNAP_MINUTES * 60_000;
  if (!(k > 0) || !Number.isFinite(travel) || Math.abs(travel) < step / 2) return span;

  const day = dayStartMs(span.start);
  const first = minutesToMs(day, FIRST_MIN);
  const last = minutesToMs(day, LAST_MIN);
  const from = span[edge];
  const snapped = first + Math.round((from + travel - first) / step) * step;
  // Always keep some of a clipped event visible. An imported event shorter
  // than one step may grow but a drag must never shrink it or reverse it.
  const low = edge === "start" ? Math.min(first, from)
    : Math.max(first + step, first + Math.ceil((span.start - first) / step) * step + step);
  const high = edge === "end" ? Math.max(last, from)
    : Math.min(last - step, first + Math.floor((span.end - first) / step) * step - step);
  if (low > high) return span;
  const to = Math.min(high, Math.max(low, snapped));
  return (to - from) * travel <= 0 ? span : { ...span, [edge]: to };
}

/** A clipped event gets a handle only at its actual visible endpoint. */
export function startsOnGrid(start: number, dayStart: number): boolean {
  return start >= minutesToMs(dayStart, FIRST_MIN) && start < minutesToMs(dayStart, LAST_MIN);
}

/** Its real end is on the grid, so its bottom edge is the end and can be dragged. */
export function endsOnGrid(end: number, dayStart: number): boolean {
  return end > minutesToMs(dayStart, FIRST_MIN) && end <= minutesToMs(dayStart, LAST_MIN);
}

/** Why an event can't be dragged to another time, or null when it can. */
export function moveBlocker(
  e: Pick<CalEvent, "id" | "calendarId" | "canEdit" | "canMove" | "start" | "allDay">,
  accountCanEdit: boolean,
  dayStart: number,
): "read_only" | "not_yours" | "reconnect" | "other_day" | null {
  if (e.allDay || Date.parse(e.start) < dayStart) return "other_day";
  if (e.canEdit !== true || !e.calendarId || !e.id) return "read_only";
  if (e.canMove !== true) return "not_yours";
  return accountCanEdit ? null : "reconnect";
}

/** How long the suggested block becomes as an event: the task's estimate, at least the 30
 *  minutes it is drawn with, in quarter hours. */
export function suggestedMinutes(minutes: number | null): number {
  const m = Math.max(MIN_SLOT_MINUTES, minutes && minutes > 0 ? minutes : 0);
  return Math.ceil(m / SNAP_MINUTES) * SNAP_MINUTES;
}

/** A task's title as an event title: one line, within Google's and calendar_edit.rs's limits. */
export function eventTitle(title: string): string {
  return [...title.replace(/\p{Cc}+/gu, " ").trim()].slice(0, 500).join("");
}

/** The task is already in today's calendar (dragged there, or added in Google) and that time
 *  isn't over, so suggesting a slot for it would show it twice. */
export function alreadyPlanned(title: string, events: CalEvent[], now: number): boolean {
  const t = eventTitle(title).toLowerCase();
  return t !== "" && events.some((e) => !e.allDay && e.title.trim().toLowerCase() === t && Date.parse(e.end) > now);
}

/** Epoch ms of `minutes` after local midnight on the day starting at `dayStart`. */
export function minutesToMs(dayStart: number, minutes: number): number {
  const d = new Date(dayStart);
  d.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  return d.getTime();
}

/** "2026-12-15T09:30:00+07:00": local time with its UTC offset, which Google accepts. */
export function toRfc3339(ms: number): string {
  const d = new Date(ms);
  const p = (n: number, w = 2) => String(Math.abs(n)).padStart(w, "0");
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  return (
    `${p(d.getFullYear(), 4)}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
    `T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` +
    `${sign}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`
  );
}

/** The system time zone's name ("Asia/Bangkok"). The offset in the time already fixes the instant. */
export function systemZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 32 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return " ";
      return String.fromCodePoint(code);
    }
    const name = body.toLowerCase();
    // Own names only: "&constructor;" would find a function every object has.
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name] : whole;
  });
}

/**
 * Google event descriptions may hold HTML (links, lists, line breaks). Turn them into plain
 * text for the card: tags are removed (never kept or injected), block ends and <br> become
 * line breaks, list items get a dash, entities are decoded, and the result is shown as a
 * text node only. A description with no tags passes through unchanged.
 */
export function htmlToText(html: string): string {
  if (!html) return "";
  const text = html
    .replace(/<\s*(script|style)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\s*br\s*\/?\s*>/gi, "\n")
    .replace(/<\s*li\b[^>]*>/gi, "\n- ")
    .replace(/<\s*\/\s*(p|div|ul|ol|h[1-6]|tr|table|blockquote)\s*>/gi, "\n")
    .replace(/<\s*(p|div|h[1-6]|tr|table|blockquote)\b[^>]*>/gi, "\n")
    // Any other tag, and an unfinished one at the very end.
    .replace(/<\/?[a-z!][^>]*>?/gi, "");
  return decodeEntities(text)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v ]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Only http and https links are ever opened. */
export function isHttpUrl(s: string | undefined | null): s is string {
  if (!s || s.length > 2000) return false;
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

/** A repeating event's occurrence has an id ending in its start ("…_20261215T023000Z"). */
export function isRepeatingInstance(id: string): boolean {
  return /_\d{8}(T\d{6}Z?)?$/.test(id);
}

/** "2 guests", or "" for an event of the user's own. */
export function guestsLabel(guests: number | undefined): string {
  return guests && guests > 0 ? `${guests} ${guests === 1 ? "guest" : "guests"}` : "";
}

/** What the delete confirmation says. Deleting sends guests a cancellation email. */
export function deleteConfirmText(id: string, guests: number | undefined): string {
  const base = isRepeatingInstance(id) ? "Delete this one only? The other days stay." : "Delete this event?";
  return guests && guests > 0 ? `${base} Guests will get a cancellation email.` : base;
}

export interface EventActions {
  /** Delete is offered: the calendar is editable and Google editing is granted. */
  canDelete: boolean;
  /** The calendar is editable but Google editing isn't granted yet: offer Reconnect. */
  needsReconnect: boolean;
}

/**
 * What the card offers for an event. `accountCanEdit` is Google's grant (status.canEdit);
 * `canEdit` on the event is its calendar's access role (owner or writer), so a holiday or
 * other subscribed calendar never offers Delete, and never a pointless Reconnect either.
 */
export function eventActions(e: Pick<CalEvent, "id" | "calendarId" | "canEdit">, accountCanEdit: boolean): EventActions {
  const editableCalendar = e.canEdit === true && !!e.calendarId && !!e.id;
  return { canDelete: editableCalendar && accountCanEdit, needsReconnect: editableCalendar && !accountCanEdit };
}

/** The stable identity of an event: the same id can appear in two calendars. */
export function eventKey(e: Pick<CalEvent, "id" | "calendarId">): string {
  return `${e.calendarId ?? ""}\u0000${e.id}`;
}

export function getCalendarTarget(): string {
  try {
    const v = localStorage.getItem(CALENDAR_TARGET_KEY);
    return v && v.length <= 256 ? v : DEFAULT_CALENDAR;
  } catch {
    return DEFAULT_CALENDAR;
  }
}

export function setCalendarTarget(id: string): void {
  try {
    if (!id || id === DEFAULT_CALENDAR) localStorage.removeItem(CALENDAR_TARGET_KEY);
    else localStorage.setItem(CALENDAR_TARGET_KEY, id);
  } catch {
    /* storage unavailable: the default stays */
  }
}
