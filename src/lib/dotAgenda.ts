// The day column of the new look: what is on now, what is still coming, how long everything takes
// and how long the user is free. Pure logic; the column, the warning under the lengths and the line
// at the bottom while the clock runs all read this.
import { isWorkBlock, type CalEvent } from "./todayCalendar";

export interface AgendaRow {
  key: string;
  title: string;
  start: number;
  end: number;
  /** Time set aside for own work: never in the way of doing it. */
  work: boolean;
  /** Something to be at. Free/busy can't tell: people mark their meals either way. */
  counts: boolean;
}

export type AgendaItem = { kind: "event"; row: AgendaRow; clash: boolean } | { kind: "gap"; key: string; ms: number };

export interface Agenda {
  /** On top of the column: "7 min" + "until Cleaning", "40 min left" + "of Gym". */
  big: string;
  small: string;
  /** In one line, for the bottom while the clock runs: "Free until 4:00" + "then Call with Sam". */
  head: string;
  then: string;
  /** The work block that is going on. */
  inside: AgendaRow | null;
  /** Everything else that is going on. */
  running: AgendaRow[];
  /** What is still coming, with the free time in between. */
  items: AgendaItem[];
  /** The next thing to be at. */
  next: AgendaRow | null;
  /** All of it in order, for the simple list. */
  rows: AgendaRow[];
}

const MINUTE = 60_000;
/** Shorter than this isn't free time worth a line. */
const GAP_MIN = 15 * MINUTE;
/** Closer than this the headline counts down instead of naming the time. */
const SOON = 90 * MINUTE;
/** A block that only says the time is free, and is marked that way. */
const FREE_TITLE = /^\s*(free|free time|vrij|vrije tijd|buffer)\s*$/i;

/** "4:00": no AM or PM, the column runs from now on. */
export function shortTime(t: number): string {
  const d = new Date(t);
  const h = d.getHours() % 12;
  return `${h === 0 ? 12 : h}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** "10 min", "1 h", "1 h 30". A started minute counts, like the clock on the wall. */
export function span(ms: number): string {
  const m = Math.max(1, Math.ceil(ms / MINUTE));
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60}` : `${m / 60} h`;
}

/** "Gym: Legs + Abs" is "Gym" in a sentence. */
export function shortTitle(title: string): string {
  const t = (title.split(/[:(]| - /)[0].trim() || title).trim();
  return t.length > 34 ? `${t.slice(0, 32).trimEnd()}…` : t;
}

export function agenda(events: CalEvent[], now: number): Agenda {
  const rows: AgendaRow[] = events
    .filter((e) => !e.allDay)
    .map((e) => {
      const work = isWorkBlock(e);
      return {
        key: `${e.calendar}:${e.id}`,
        title: e.title,
        start: Date.parse(e.start),
        end: Date.parse(e.end),
        work,
        counts: !work && !(e.busy === false && FREE_TITLE.test(e.title)),
      };
    })
    .filter((r) => Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > now)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const on = rows.filter((r) => r.start <= now);
  const inside = on.filter((r) => r.work).sort((a, b) => b.end - a.end)[0] ?? null;
  const running = on.filter((r) => !r.work);
  const coming = rows.filter((r) => r.start > now);
  const next = coming.find((r) => r.counts) ?? null;

  const items: AgendaItem[] = [];
  let taken = Math.max(now, ...running.map((r) => r.end));
  let busy = running.reduce((m, r) => (r.counts ? Math.max(m, r.end) : m), 0);
  for (const row of coming) {
    if (row.start - taken >= GAP_MIN) items.push({ kind: "gap", key: `gap:${row.key}`, ms: row.start - taken });
    items.push({ kind: "event", row, clash: row.counts && row.start < busy });
    taken = Math.max(taken, row.end);
    if (row.counts) busy = Math.max(busy, row.end);
  }

  // Events that follow on each other are one stretch.
  let until = 0;
  for (const r of rows.filter((x) => x.counts)) {
    if (r.start <= Math.max(now, until)) until = Math.max(until, r.end);
    else break;
  }
  const current = running.find((r) => r.counts) ?? null;
  const planned = events.some((e) => !e.allDay);
  const head = until > now ? `Busy until ${shortTime(until)}` : next ? `Free until ${shortTime(next.start)}` : planned ? "No more appointments today" : "Free all day";
  const then = until > now || !next ? "" : `then ${next.title}`;
  const [big, small] = current
    ? [`${span(current.end - now)} left`, `of ${current.title}`]
    : next
      ? next.start - now <= SOON
        ? [span(next.start - now), `until ${next.title}`]
        : [head, then]
      : [planned ? "Nothing else today" : "Free all day", ""];
  return { big, small, head, then, inside, running, items, next, rows };
}

/** The next thing to be at starts before a block of this length is over. */
export function runsInto(a: Agenda | null, now: number, minutes: number): { title: string; minutes: number } | null {
  if (!a?.next || a.next.start - now >= minutes * MINUTE) return null;
  return { title: shortTitle(a.next.title), minutes: Math.max(1, Math.ceil((a.next.start - now) / MINUTE)) };
}
