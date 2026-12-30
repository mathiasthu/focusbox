import { afterEach, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { getBridge } from "./todayBridge";
import { toRfc3339 } from "./calendarEdit";
import { canEditEvent, draftFor, eventPatch, eventsAfterEdit, outsideCalendarHours, sameVersion, shiftDate } from "./eventEdit";
import type { CalEvent } from "./todayCalendar";
import { mockBridge } from "./todayMock";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => {}) }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const event: CalEvent = {
  calendarId: "cal", id: "one", calendar: 0, etag: '"rev1"', canEdit: true, canMove: true, allDay: false,
  start: toRfc3339(new Date(2027, 1, 2, 22, 50, 17).getTime()),
  end: toRfc3339(new Date(2027, 1, 3, 0, 5).getTime()),
  title: "Late flight", location: "Terminal 5", description: "<b>Gate</b> A &amp; B",
};
const draft = draftFor(event);
const patch = (edits: Partial<typeof draft>, source = event) => eventPatch(source, draft, { ...draft, ...edits });

test("only an editable timed occurrence with an exact version can be changed", () => {
  expect(canEditEvent(event, true)).toBe(true);
  expect(canEditEvent(event, false)).toBe(false);
  for (const bad of [{ canUpdate: false }, { canMove: false }, { canEdit: false }, { calendarId: "" }, { id: "" }, { etag: "" },
    { etag: undefined }, { allDay: true }, { start: "2027-01-05" }, { end: "invalid" }]) {
    expect(canEditEvent({ ...event, ...bad }, true)).toBe(false);
  }
  expect(sameVersion(event, { ...event })).toBe(true);
  for (const update of [{ calendarId: "different" }, { id: "other" }, { etag: undefined }, { etag: '"rev2"' }]) {
    expect(sameVersion(event, { ...event, ...update })).toBe(false);
  }
  expect(sameVersion(event, undefined)).toBe(false);
});

test("rename preserves the original formatted notes, location and exact instants", () => {
  expect(draft.description).toBe("Gate A & B");
  expect(patch({ title: "  Next flight " })).toEqual({ changes: { title: "Next flight" } });
  expect(patch({ start: "22:50", end: "12:05 am" })).toEqual({ changes: {} });
  expect(patch({ description: "", location: "" })).toEqual({ changes: { description: "", location: "" } });
  expect(patch({ description: "<p>plain</p>\n& more" })).toEqual({ changes: { description: "<p>plain</p>\n& more" } });
});

test("no silent truncation, including astral characters and escaped Google descriptions", () => {
  for (const invalid of [{ title: " " }, { title: "x".repeat(501) }, { location: "a".repeat(301) },
    { description: "😄".repeat(2001) }, { description: "&".repeat(401) }, { title: "bad\u0000title" }]) {
    expect(patch(invalid).error).toBeTruthy();
  }
  expect(patch({ description: "😄".repeat(2000) }).error).toBeUndefined();
  expect(patch({ location: "new" }, { ...event, locationTruncated: true }).error).toBeTruthy();
  expect(patch({ description: "" }, { ...event, descriptionTruncated: true }).error).toBeTruthy();
  expect(patch({ title: "Next" }, { ...event, descriptionTruncated: true })).toEqual({ changes: { title: "Next" } });
});

test("start and end use each event's own local dates, across midnight and past 10 PM", () => {
  expect(draft).toMatchObject({ startDay: "2027-02-02", endDay: "2027-02-03", start: "10:50 PM", end: "12:05 AM" });
  const { changes } = patch({ end: "1:02 am" });
  expect(changes).toEqual({ start: event.start, end: expect.stringContaining("2027-02-03T01:02:00"), timeZone: expect.any(String) });
  const shifted = shiftDate(draft, "2027-02-28");
  expect(shifted).toMatchObject({ startDay: "2027-02-28", endDay: "2027-03-01" });
  expect(patch(shifted).changes?.start).toContain("2027-02-28T22:50:");
  for (const invalid of [{ endDay: draft.startDay }, { endDay: "2027-02-30" }, { end: "24:00" }, { start: "14pm" }]) {
    expect(patch(invalid).error).toBeTruthy();
  }
});

test("event updates forward the exact concurrency token, change set and confirmation", async () => {
  const changes = { title: "New event", description: "<b>plain text</b>", location: "" };
  await (await getBridge()).calendarUpdate("cal", "event", '"v1"', changes, false);
  expect(invoke).toHaveBeenCalledWith("calendar_update_event", {
    calendarId: "cal", eventId: "event", etag: '"v1"', changes, notifyGuests: false,
  });
});

test("switching system time zone while editing only the title never moves the event", () => {
  vi.stubEnv("TZ", new Date(event.start).getTimezoneOffset() === 0 ? "Asia/Bangkok" : "UTC");
  expect(patch({ title: "Boarding" })).toEqual({ changes: { title: "Boarding" } });
  expect(patch({ start: "10:40 PM" }).error).toBeTruthy();
});

test("local daylight saving gaps and folds require unambiguous times", () => {
  vi.stubEnv("TZ", "America/New_York");
  const source = { ...event, start: "2027-03-14T01:00:00-05:00", end: "2027-03-14T03:30:00-04:00" };
  const original = draftFor(source);
  expect(original.start).toBe("1:00 AM");
  expect(eventPatch(source, original, { ...original, start: "2:30 AM" }).error).toBeTruthy();
  const autumn = { ...event, start: "2027-11-07T01:15:00-05:00", end: "2027-11-07T03:15:00-05:00" };
  const fall = draftFor(autumn);
  expect(eventPatch(autumn, fall, { ...fall, start: "1:30 AM" }).error).toBeTruthy();
  expect(eventPatch(autumn, fall, { ...fall, end: "4am" }).changes?.start).toBe(autumn.start);
});

test("mock refuses stale events, invitations, read-only calendars and unconfirmed guest edits", async () => {
  const events = (await mockBridge.events("", "", "google")).events;
  const update = (id: string, notify = false) => {
    const e = events.find(item => item.id === id)!;
    return mockBridge.calendarUpdate(e.calendarId!, id, e.etag!, { title: "Changed" }, notify);
  };
  await expect(update("i1")).rejects.toBe("read_only");
  await expect(update("h1")).rejects.toBe("read_only");
  await expect(update("g1")).rejects.toBe("guests_changed");
  await update("g1", true);
  await expect(update("g1", true)).rejects.toBe("event_changed");
});

test("mock persists only the changed fields and an explicit clear, with a new etag", async () => {
  const read = async () => (await mockBridge.events("", "", "google")).events.find(e => e.id === "e1")!;
  const original = await read();
  await mockBridge.calendarUpdate(original.calendarId!, original.id, original.etag!, { location: "", description: "<new>" }, false);
  const updated = await read();
  expect(updated).toMatchObject({ title: original.title, start: original.start, location: "", description: "&lt;new&gt;" });
  expect(updated.etag).not.toBe(original.etag);
});

test("a failed update leaves the original intact and retry moves it to the exact new day", async () => {
  vi.stubGlobal("window", { location: { search: "?failUpdate=1" } });
  vi.resetModules();
  const { mockBridge: bridge } = await import("./todayMock");
  const read = async () => (await bridge.events("", "", "google")).events.find(e => e.id === "e2")!;
  const original = await read();
  const changes = {
    start: "2099-12-24T23:05:00+07:00", end: "2099-12-24T23:30:00+07:00", timeZone: "Asia/Bangkok",
  };
  const attempt = () => bridge.calendarUpdate(original.calendarId!, original.id, original.etag!, changes, false);
  await expect(attempt()).rejects.toBe("offline");
  expect(await read()).toEqual(original);
  await attempt();
  expect((await bridge.events(original.start, original.end, "google")).events.some(e => e.id === original.id)).toBe(false);
  expect((await bridge.events(changes.start, changes.end, "google")).events.find(e => e.id === original.id)).toMatchObject({
    title: original.title, start: changes.start, end: changes.end,
  });
});

test("changing dates immediately updates only the right occurrence in each day", () => {
  const a = new Date(2027, 1, 2, 12).getTime();
  const b = new Date(2027, 1, 3, 12).getTime();
  const slot = (ms: number) => ({ start: toRfc3339(ms), end: toRfc3339(ms + 3600000) });
  const before = { ...event, ...slot(a) };
  const otherCalendar = { ...before, calendarId: "other" };
  const after = { ...event, ...slot(b) };
  expect(eventsAfterEdit([before, otherCalendar], after, a)).toEqual([otherCalendar]);
  expect(eventsAfterEdit([], after, b)).toEqual([after]);
  expect(eventsAfterEdit([before], { ...after, start: before.start }, a)).toHaveLength(1);
  expect(eventsAfterEdit([], { ...after, start: toRfc3339(b - 5 * 3600000), end: toRfc3339(b - 4 * 3600000) }, b)).toEqual([]);
});

test("the editor passes its version when deleting and refuses to delete a changed event", async () => {
  await (await getBridge()).calendarDelete("cal", "id", '"rev1"');
  expect(invoke).toHaveBeenCalledWith("calendar_delete_event", { calendarId: "cal", eventId: "id", etag: '"rev1"' });
  const read = async () => (await mockBridge.events("", "", "google")).events.find(e => e.id === "e4");
  const before = (await read())!;
  await mockBridge.calendarUpdate(before.calendarId!, before.id, before.etag!, { location: "Elsewhere" }, false);
  await expect(mockBridge.calendarDelete(before.calendarId!, before.id, before.etag)).rejects.toBe("event_changed");
  expect((await read())?.location).toBe("Elsewhere");
});

test("warns about a new time outside the day grid, including overnight", () => {
  const at = (day: number, h: number, m = 0) => toRfc3339(new Date(2027, 2, day, h, m).getTime());
  expect(outsideCalendarHours({ title: "No time changes" })).toBe(false);
  expect(outsideCalendarHours({ start: at(13, 6), end: at(13, 8) })).toBe(true);
  expect(outsideCalendarHours({ start: at(13, 7), end: at(13, 8, 1) })).toBe(false);
  expect(outsideCalendarHours({ start: at(13, 21), end: at(13, 23) })).toBe(false);
  expect(outsideCalendarHours({ start: at(13, 22), end: at(14, 8) })).toBe(true);
  expect(outsideCalendarHours({ start: at(13, 23), end: at(14, 8, 1) })).toBe(false);
});

test("reconnecting refreshes edit eligibility even when the event version stays the same", async () => {
  vi.stubGlobal("window", { location: { search: "?canEdit=0" } });
  vi.resetModules();
  const { mockBridge: bridge } = await import("./todayMock");
  const read = async () => (await bridge.events("", "", "google")).events.find(e => e.id === "e1")!;
  const before = await read();
  expect(before.canUpdate).toBe(false);
  await bridge.googleConnect();
  const after = await read();
  expect(sameVersion(before, after)).toBe(true);
  expect(after.canUpdate).toBe(true);
  expect(canEditEvent(before, true)).toBe(false);
});
