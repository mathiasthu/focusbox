import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addTarget, canEditSource, connectedSources, failedSources, NO_DAYS, onlyFrom, ownerAfter, readAccounts, signedOutSources, sourceOf, withAnswer,
} from "./calendarSources";
import { CALENDAR_TARGET_KEY } from "./calendarEdit";
import type { CalEvent } from "./todayCalendar";
import type { DayEvents, TodayStatus } from "./todayBridge";

const base: TodayStatus = { todoist: true, claude: false, google: "disconnected", googleEmail: null };
const google: TodayStatus = { ...base, google: "connected", googleEmail: "a@example.com", canEdit: true };
const icloud: TodayStatus = { ...base, icloud: "connected", icloudEmail: "b@example.com" };
const both: TodayStatus = { ...google, icloud: "connected", icloudEmail: "b@example.com" };
const work = "icloud:/1/calendars/work/";
const ev = (id: string, calendarId?: string): CalEvent => ({
  id, calendarId, title: id, start: "2026-12-15T02:00:00Z", end: "2026-12-15T03:00:00Z", allDay: false, calendar: 0,
});

const kept = new Map<string, string>();
beforeEach(() => vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null }));
afterEach(() => { kept.clear(); vi.unstubAllGlobals(); });

describe("calendar accounts", () => {
  it("knows whose an event is, also before the reload", () => {
    expect(sourceOf(ev("x", "me@example.com"))).toBe("google");
    expect(sourceOf(ev("x", work))).toBe("icloud");
    expect(sourceOf(ev(work + "a.ics", "primary"))).toBe("icloud");
    expect(sourceOf(undefined)).toBe("google");
  });

  it("one account's trouble is not the other's", () => {
    const out: TodayStatus = { ...both, icloud: "reconnect", icloudEmail: null };
    expect(connectedSources(out)).toEqual(["google"]);
    expect(signedOutSources(out)).toEqual(["icloud"]);
    expect(canEditSource(out, "google")).toBe(true);
    expect(canEditSource(out, "icloud")).toBe(false);
    // Google connected before editing existed: iCloud can still be edited.
    expect(canEditSource({ ...both, canEdit: false }, "google")).toBe(false);
    expect(canEditSource({ ...both, canEdit: false }, "icloud")).toBe(true);
    expect(connectedSources(null)).toEqual([]);
  });

  it("new events go to the picked calendar while its account is there", () => {
    expect(addTarget(google)).toEqual({ calendarId: "primary", source: "google" });
    expect(addTarget(icloud)).toEqual({ calendarId: "primary", source: "icloud" });
    expect(addTarget(both)).toEqual({ calendarId: "primary", source: "google" });
    kept.set(CALENDAR_TARGET_KEY, work);
    expect(addTarget(both)).toEqual({ calendarId: work, source: "icloud" });
    expect(addTarget(google)).toEqual({ calendarId: "primary", source: "google" });
    kept.set(CALENDAR_TARGET_KEY, "team@group.calendar.google.com");
    expect(addTarget(icloud)).toEqual({ calendarId: "primary", source: "icloud" });
  });

  it("signing out keeps the owner, another account doesn't", () => {
    const owner = ownerAfter(both, null);
    expect(ownerAfter({ ...both, icloud: "reconnect", icloudEmail: null }, owner)).toBe(owner);
    expect(ownerAfter({ ...both, icloudEmail: "c@example.com" }, owner)).not.toBe(owner);
    expect(ownerAfter(google, null)).not.toBe(owner);
  });

  it("a signed-out account keeps new events for itself", () => {
    // Otherwise they would quietly land in the other one.
    const googleOut: TodayStatus = { ...both, google: "reconnect", googleEmail: null };
    expect(addTarget(googleOut)).toEqual({ calendarId: "primary", source: "google" });
    kept.set(CALENDAR_TARGET_KEY, "team@group.calendar.google.com");
    expect(addTarget(googleOut)).toEqual({ calendarId: "team@group.calendar.google.com", source: "google" });
    kept.set(CALENDAR_TARGET_KEY, work);
    expect(addTarget({ ...both, icloud: "reconnect" })).toEqual({ calendarId: work, source: "icloud" });
    expect(canEditSource({ ...both, icloud: "reconnect" }, "icloud")).toBe(false);
  });

  it("shows each account's answer as it comes and keeps the last events of one that fails", async () => {
    const day = (...ids: string[]) => ({ events: ids.map((id) => ev(id, id[0] === "i" ? work : "primary")), unread: [] as string[] });
    let release = () => {};
    const slow = new Promise<void>((r) => { release = r; });
    const answers: Record<string, () => Promise<DayEvents>> = {
      google: async () => ({ ...day("g1"), unread: ["Team"] }),
      icloud: async () => { await slow; return day("i1"); },
    };
    const bridge = { events: (_a: string, _b: string, s: string) => answers[s]() };
    let days = NO_DAYS;
    const read = () => readAccounts(bridge, "a", "b", ["google", "icloud"], (s, a) => { days = withAnswer(days, s, a); });
    const ids = () => days.events?.map((e) => e.id);
    const all = read();
    await new Promise((r) => setTimeout(r));
    expect(ids()).toEqual(["g1"]);
    release();
    expect(await all).toEqual([]);
    expect(ids()).toEqual(["g1", "i1"]);

    answers.icloud = async () => { throw "offline"; };
    answers.google = async () => day("g2");
    expect(await read()).toEqual(["offline"]);
    expect(ids()).toEqual(["g2", "i1"]);
    expect([failedSources(days), days.unread.google]).toEqual([["icloud"], []]);
    answers.icloud = async () => day();
    await read();
    expect([ids(), failedSources(days)]).toEqual([["g2"], []]);
  });

  it("a first load that fails is not an empty day, and a disconnected account's events go", () => {
    expect(withAnswer(NO_DAYS, "icloud", { code: "offline" }).events).toBeNull();
    const days = withAnswer(withAnswer(NO_DAYS, "google", { events: [ev("g", "primary")], unread: [] }), "icloud", { events: [ev("i", work)], unread: ["Home"] });
    expect(onlyFrom(days, ["google"])).toEqual({ events: [ev("g", "primary")], unread: { google: [] }, failed: {} });
    expect(onlyFrom(NO_DAYS, ["google"]).events).toBeNull();
  });
});
