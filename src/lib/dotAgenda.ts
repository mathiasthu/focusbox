// The day column of the new look: what is still coming today, and how long the user is free.
import { isWorkBlock, type CalEvent } from "./todayCalendar";

export interface AgendaRow {
  key: string;
  title: string;
  start: number;
  end: number;
  /** Going on right now. */
  now: boolean;
}

export interface Agenda {
  /** "Free until 4:00", "Busy until 4:30", "Nothing planned". */
  head: string;
  /** For the line at the bottom while the clock runs: "Free until 4:00" + "then Call with Sam". */
  then: string;
  rows: AgendaRow[];
}

/** "4:00": no AM or PM, the column runs from now on. */
export function shortTime(t: number): string {
  const d = new Date(t);
  const h = d.getHours() % 12;
  return `${h === 0 ? 12 : h}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function agenda(events: CalEvent[], now: number): Agenda {
  const timed = events
    .filter((e) => !e.allDay)
    .map((e) => ({ e, start: Date.parse(e.start), end: Date.parse(e.end) }))
    .filter((x) => Number.isFinite(x.start) && Number.isFinite(x.end) && x.end > now)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  // Time the user set aside for their own tasks is not in the way of doing them.
  const busy = timed.filter((x) => x.e.busy !== false && !isWorkBlock(x.e));
  const rows = timed.map((x) => ({ key: `${x.e.calendar}:${x.e.id}`, title: x.e.title, start: x.start, end: x.end, now: x.start <= now }));
  let until = 0;
  for (const x of busy) {
    if (x.start <= Math.max(now, until)) until = Math.max(until, x.end);
    else break;
  }
  if (until > now) return { head: `Busy until ${shortTime(until)}`, then: "", rows };
  const next = busy.find((x) => x.start > now);
  if (next) return { head: `Free until ${shortTime(next.start)}`, then: `then ${next.e.title}`, rows };
  return { head: events.some((e) => !e.allDay) ? "Nothing planned" : "Free all day", then: "", rows };
}
