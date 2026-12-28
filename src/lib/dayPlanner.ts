import { DAY_END_HOUR, DAY_START_HOUR, MIN_SLOT_MINUTES } from "./todayCalendar";
import { SNAP_MINUTES, type MinuteRange } from "./calendarEdit";

/** Step in local dates, including across a change in UTC offset. */
export function adjacentDay(day: number, step: -1 | 1): number {
  const date = new Date(day);
  date.setDate(date.getDate() + step);
  return date.getTime();
}

/** Follow midnight unless the user chose a different day or is editing an event. */
export function plannerDate(displayed: number, prior: number, today: number, editing: boolean): number {
  return displayed === prior && !editing ? today : displayed;
}

/** Click the plus to start a draft in the visible grid. A drag still sets an exact range. */
export function eventDraftRange(now: number, current: boolean): MinuteRange {
  const d = new Date(now);
  const first = DAY_START_HOUR * 60;
  const last = DAY_END_HOUR * 60 - MIN_SLOT_MINUTES;
  const minute = d.getHours() * 60 + d.getMinutes();
  const next = Math.ceil(minute / SNAP_MINUTES) * SNAP_MINUTES;
  const start = current ? Math.min(last, Math.max(first, next)) : first;
  return { start, end: start + MIN_SLOT_MINUTES };
}
