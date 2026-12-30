import { eventActions, eventKey, htmlToText, systemZone, toRfc3339 } from "./calendarEdit";
import { mendText } from "./cutText";
import { parseClock } from "./taskSchedule";
import { dayKey } from "./todoistTasks";
import type { CalendarChanges } from "./todayBridge";
import { dayWindow, timeLabel, type CalEvent } from "./todayCalendar";

export type EditableEvent = CalEvent & { calendarId: string; etag: string };

export function canEditEvent(event: CalEvent, granted: boolean): event is EditableEvent {
  const timed = (value: string) => /^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d\d:\d\d)$/.test(value);
  return eventActions(event, granted).canDelete && event.canMove === true && event.canUpdate !== false && !event.allDay &&
    !!event.etag?.trim() && timed(event.start) && timed(event.end) && Date.parse(event.start) < Date.parse(event.end);
}

export function sameVersion(original: CalEvent, latest: CalEvent | undefined): boolean {
  return !!latest && !!original.etag && eventKey(original) === eventKey(latest) && original.etag === latest.etag;
}

export function draftFor(event: CalEvent) {
  return {
    timeZone: systemZone(),
    title: event.title,
    location: event.location ?? "",
    description: htmlToText(event.description ?? ""),
    startDay: dayKey(new Date(event.start)), start: timeLabel(Date.parse(event.start)),
    endDay: dayKey(new Date(event.end)), end: timeLabel(Date.parse(event.end)),
  };
}

export type EventDraft = ReturnType<typeof draftFor>;

/** Choosing another start day moves both dates together, including overnight events. */
export function shiftDate(draft: EventDraft, startDay: string): EventDraft {
  const days = (Date.parse(draft.endDay) - Date.parse(draft.startDay)) / 86_400_000;
  const end = new Date(startDay + "T12:00:00");
  end.setDate(end.getDate() + Math.max(0, days));
  return { ...draft, startDay, endDay: dayKey(end) };
}

/** Keep exact instants (including the second occurrence of a repeated hour) for
 * unchanged endpoints. Never silently roll a nonexistent local time forward. */
function instant(day: string, text: string, original: string) {
  const time = parseClock(text);
  if (!time || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const key = day + "T" + time;
  const matches = (ms: number) => Number.isFinite(ms) && toRfc3339(ms).startsWith(key);
  if (matches(Date.parse(original))) return original;
  const ms = Date.parse(key + ":00");
  if (!matches(ms)) return null;
  // During a fall-back the same clock time also occurs with the next day's offset.
  const delta = new Date(ms + 86_400_000).getTimezoneOffset() - new Date(ms).getTimezoneOffset();
  if (delta > 0 && matches(ms + delta * 60_000)) return null;
  return toRfc3339(ms);
}

export function googleDescription(plain: string): string {
  return plain.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

type PatchResult =
  | { changes: CalendarChanges; field?: never; error?: never }
  | { changes?: never; field: keyof EventDraft; error: string };

export function eventPatch(event: CalEvent, original: EventDraft, draft: EventDraft): PatchResult {
  const changes: CalendarChanges = {};
  if (draft.title !== original.title) {
    const title = mendText(draft.title.trim());
    if (!title) return { field: "title", error: "Give the event a title." };
    if ([...title].length > 500 || /\p{Cc}/u.test(title)) return { field: "title", error: "Use one line of up to 500 characters for the title." };
    if (title !== original.title) changes.title = title;
  }
  if (draft.location !== original.location) {
    const location = mendText(draft.location.trim());
    if (event.locationTruncated || [...location].length > 300 || /\p{Cc}/u.test(location)) {
      return { field: "location", error: "Use one line of up to 300 characters for the location." };
    }
    if (location !== original.location) changes.location = location;
  }
  if (draft.description !== original.description) {
    const description = mendText(draft.description);
    const length = [...googleDescription(description)].length;
    if (event.descriptionTruncated || length > 2000) {
      return { field: "description", error: "Shorten the notes to fit 2,000 characters. Google counts &, < and > as several characters." };
    }
    if (/\p{Cc}/u.test(description.replace(/[\n\t]/g, ""))) {
      return { field: "description", error: "Remove control characters from the notes." };
    }
    changes.description = description;
  }
  if (draft.startDay === original.startDay && draft.endDay === original.endDay &&
    parseClock(draft.start) === parseClock(original.start) && parseClock(draft.end) === parseClock(original.end)) {
    return { changes };
  }
  const zone = systemZone();
  if (zone !== original.timeZone) {
    return { field: "start", error: "Your time zone changed. Reopen the event before changing the time." };
  }
  const start = instant(draft.startDay, draft.start, event.start);
  const end = instant(draft.endDay, draft.end, event.end);
  if (!start || !end) {
    return { field: !start ? "start" : "end", error: "Choose a valid local time, like 9:30 AM or 14:30. Avoid skipped or repeated hours." };
  }
  if (Date.parse(end) <= Date.parse(start)) return { field: "end", error: "Set the end after the start. For overnight events, change the end date." };
  if (start !== event.start || end !== event.end) {
    changes.start = start;
    changes.end = end;
    changes.timeZone = zone;
  }
  return { changes };
}

/** Preview the acknowledged change until a new read provides a fresh version. */
export function editedEvent(event: CalEvent, changes: CalendarChanges): CalEvent {
  const { title, location, description, start, end } = changes;
  return {
    ...event, etag: undefined,
    title: title ?? event.title, location: location ?? event.location,
    description: description === undefined ? event.description : googleDescription(description),
    start: start ?? event.start, end: end ?? event.end,
  };
}

/** Apply an acknowledged edit to this particular day, even if the event changed days. */
export function eventsAfterEdit(events: CalEvent[], changed: CalEvent, date: number): CalEvent[] {
  const key = eventKey(changed);
  const { timeMin, timeMax } = dayWindow(date);
  const present = Date.parse(changed.start) < Date.parse(timeMax) && Date.parse(changed.end) > Date.parse(timeMin);
  const index = events.findIndex(e => eventKey(e) === key);
  if (index < 0) return present ? [...events, changed] : events;
  return present ? events.map((e, i) => i === index ? changed : e) : events.filter((_, i) => i !== index);
}

/** A late event may extend into the next day's visible hours. */
export function outsideCalendarHours(changes: CalendarChanges): boolean {
  if (!changes.start || !changes.end) return false;
  const start = Date.parse(changes.start);
  const end = Date.parse(changes.end);
  const { timeMin, timeMax } = dayWindow(start);
  if (start < Date.parse(timeMax)) return end <= Date.parse(timeMin);
  const tomorrow = new Date(timeMin);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return end <= tomorrow.getTime();
}
