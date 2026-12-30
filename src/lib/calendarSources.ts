// The calendar accounts, Google and iCloud: which are connected, which one an event belongs to and
// what may be done there. Each is loaded, signed out and edited on its own, so trouble with one
// never touches the other. iCloud ids start with "icloud:" (icloud.rs), Google's never do.
import { DEFAULT_CALENDAR, getCalendarTarget } from "./calendarEdit";
import type { CalEvent } from "./todayCalendar";
import type { DayEvents, TodayBridge, TodayStatus } from "./todayBridge";

export type CalendarSource = "google" | "icloud";

const SOURCES: CalendarSource[] = ["google", "icloud"];
const ICLOUD = "icloud:";

/** The account in messages. */
export const SERVICE: Record<CalendarSource, string> = { google: "Google Calendar", icloud: "iCloud" };
/** Where the user finds the same event outside Focusbox. */
export const CALENDAR_APP: Record<CalendarSource, string> = { google: "Google Calendar", icloud: "Apple Calendar" };

/** A placed suggestion has "primary" as its calendar until the reload, so the event's id counts too. */
export function sourceOf(e: { id?: string; calendarId?: string } | undefined): CalendarSource {
  return e?.calendarId?.startsWith(ICLOUD) || e?.id?.startsWith(ICLOUD) ? "icloud" : "google";
}

const stateOf = (st: TodayStatus | null | undefined, source: CalendarSource) =>
  (source === "google" ? st?.google : st?.icloud) ?? "disconnected";

export function connectedSources(st: TodayStatus | null | undefined): CalendarSource[] {
  return SOURCES.filter((s) => stateOf(st, s) === "connected");
}

/** Accounts that were connected and ask for a new sign-in. */
export function signedOutSources(st: TodayStatus | null | undefined): CalendarSource[] {
  return SOURCES.filter((s) => stateOf(st, s) === "reconnect");
}

/** Events there can be added, changed and deleted (each calendar still has its own rights). */
export function canEditSource(st: TodayStatus | null | undefined, source: CalendarSource): boolean {
  return stateOf(st, source) === "connected" && (source === "icloud" || st?.canEdit === true);
}

/**
 * The calendar new events go into: the picked one, or the main one when its account isn't used any
 * more. "primary" is Google's main calendar, or the first iCloud one when Google isn't used. An
 * account that is only signed out still counts: the user signs in again, and a new event never
 * quietly lands in the other one. `goes_to_icloud` in calendar_edit.rs decides the same way.
 */
export function addTarget(st: TodayStatus | null | undefined): { calendarId: string; source: CalendarSource } {
  const used = (source: CalendarSource) => ["connected", "reconnect"].includes(stateOf(st, source));
  const picked = getCalendarTarget();
  const source = sourceOf({ calendarId: picked });
  if (picked !== DEFAULT_CALENDAR && used(source)) return { calendarId: picked, source };
  return { calendarId: DEFAULT_CALENDAR, source: !used("google") && used("icloud") ? "icloud" : "google" };
}

/** Whose calendars these are. An account that signs out keeps its place, so an open card or a
 *  browsed day stays; another account in the same place is someone else's. */
export function ownerAfter(st: TodayStatus | null, before: string | null): string {
  const [google = "", icloud = ""] = (before ?? "").split("\n");
  const on = connectedSources(st);
  return [
    on.includes("google") ? (st?.googleEmail ?? "") : google,
    on.includes("icloud") ? (st?.icloudEmail ?? "") : icloud,
  ].join("\n");
}

/** A day's events from every account, and what is missing of it. */
export interface AccountDays {
  /** Null until an account has answered. */
  events: CalEvent[] | null;
  /** Calendars that could not be read, by account. */
  unread: Partial<Record<CalendarSource, string[]>>;
  /** Why an account could not be loaded. Its last events stay. */
  failed: Partial<Record<CalendarSource, string>>;
}

export const NO_DAYS: AccountDays = { events: null, unread: {}, failed: {} };

export type Answer = DayEvents | { code: string };

/** Without the accounts that aren't connected any more. */
export function onlyFrom(before: AccountDays, sources: CalendarSource[]): AccountDays {
  const keep = <T>(all: Partial<Record<CalendarSource, T>>) =>
    Object.fromEntries(Object.entries(all).filter(([s]) => sources.includes(s as CalendarSource))) as Partial<Record<CalendarSource, T>>;
  return {
    events: before.events && before.events.filter((e) => sources.includes(sourceOf(e))),
    unread: keep(before.unread),
    failed: keep(before.failed),
  };
}

/** One account answered: its events are replaced, the other's stay as they are. */
export function withAnswer(before: AccountDays, source: CalendarSource, answer: Answer): AccountDays {
  if ("code" in answer) return { ...before, failed: { ...before.failed, [source]: answer.code } };
  const { [source]: _, ...failed } = before.failed;
  const others = (before.events ?? []).filter((e) => sourceOf(e) !== source);
  return {
    events: source === "google" ? [...answer.events, ...others] : [...others, ...answer.events],
    unread: { ...before.unread, [source]: answer.unread },
    failed,
  };
}

export const failedSources = (days: AccountDays) => SOURCES.filter((s) => days.failed[s] !== undefined);

/**
 * Ask the accounts side by side and hand over each answer as it comes, so a slow one never holds
 * back the other. Resolves when all have answered, with the codes of the ones that failed.
 */
export async function readAccounts(
  bridge: Pick<TodayBridge, "events">, timeMin: string, timeMax: string, sources: CalendarSource[],
  got: (source: CalendarSource, answer: Answer) => void,
): Promise<string[]> {
  const codes = await Promise.all(sources.map(async (source) => {
    const answer: Answer = await bridge.events(timeMin, timeMax, source).catch((e) => ({ code: String(e) }));
    got(source, answer);
    return "code" in answer ? [answer.code] : [];
  }));
  return codes.flat();
}
