import { afterEach, describe, expect, it } from "vitest";
import "./testDomShim";
import {
  alreadyPlanned,
  CALENDAR_TARGET_KEY,
  MIN_DRAG_PX,
  dragRange,
  eventActions,
  eventKey,
  eventTitle,
  getCalendarTarget,
  htmlToText,
  isHttpUrl,
  isRepeatingInstance,
  deleteConfirmText,
  minutesToMs,
  minutesToPx,
  moveBlocker,
  movedSpan,
  endsOnGrid,
  startsOnGrid,
  pointerToMinutes,
  resizedSpan,
  setCalendarTarget,
  suggestedMinutes,
  toRfc3339,
} from "./calendarEdit";
import { HOUR_PX, type CalEvent } from "./todayCalendar";

describe("pointerToMinutes", () => {
  it("maps the top of the grid to 8 AM and an hour of pixels to an hour", () => {
    expect(pointerToMinutes(0, 1)).toBe(8 * 60);
    expect(pointerToMinutes(HOUR_PX, 1)).toBe(9 * 60);
    expect(pointerToMinutes(HOUR_PX * 14, 1)).toBe(22 * 60);
  });
  it("follows the fill scale: a taller grid means fewer minutes per pixel", () => {
    expect(pointerToMinutes(HOUR_PX * 1.5, 1.5)).toBe(9 * 60);
    expect(pointerToMinutes(HOUR_PX * 1.5 * 6, 1.5)).toBe(14 * 60);
  });
  it("is undone by minutesToPx", () => {
    expect(minutesToPx(pointerToMinutes(123, 1.3), 1.3)).toBeCloseTo(123);
  });
});

describe("movedSpan", () => {
  const at = (h: number, m = 0, d = 16) => new Date(2026, 11, d, h, m).getTime();
  const hm = (s: { start: number; end: number }) => [s.start, s.end].map((t) => new Date(t).toTimeString().slice(0, 5));
  it("moves by the dragged distance, snaps the start and keeps the length", () => {
    expect(hm(movedSpan({ start: at(9), end: at(10, 30) }, HOUR_PX * 2, 1))).toEqual(["11:00", "12:30"]);
    expect(hm(movedSpan({ start: at(9), end: at(10, 30) }, HOUR_PX * 2 * 1.4, 1.4))).toEqual(["11:00", "12:30"]);
    expect(hm(movedSpan({ start: at(14), end: at(14, 25) }, -HOUR_PX * 0.2, 1))).toEqual(["13:45", "14:10"]);
  });
  it("stays put for less than half a snap", () => {
    expect(hm(movedSpan({ start: at(9), end: at(10) }, HOUR_PX * 0.1, 1))).toEqual(["09:00", "10:00"]);
  });
  it("never shifts an off-grid event by a wiggle", () => {
    const s = { start: at(9, 10), end: at(9, 40) };
    for (const dy of [0, 4, -5]) expect(movedSpan(s, dy, 1)).toEqual(s);
  });
  it("stays on the event's own day", () => {
    expect(movedSpan({ start: at(20, 0, 15), end: at(21, 0, 15) }, HOUR_PX, 1)).toEqual({ start: at(21, 0, 15), end: at(22, 0, 15) });
  });
  it("puts an off-grid start on a quarter hour", () => {
    expect(hm(movedSpan({ start: at(9, 10), end: at(9, 40) }, HOUR_PX, 1))).toEqual(["10:15", "10:45"]);
  });
  it("stays inside 8 AM to 10 PM", () => {
    expect(hm(movedSpan({ start: at(9), end: at(10) }, -5000, 1))).toEqual(["08:00", "09:00"]);
    expect(hm(movedSpan({ start: at(9), end: at(10) }, 5000, 1))).toEqual(["21:00", "22:00"]);
  });
  it("works from the real times of an event that reaches past the grid", () => {
    // Dinner to 11 PM: drawn clipped at 10 PM. Down: no further out. Up: the real hour moves.
    expect(hm(movedSpan({ start: at(20), end: at(23) }, 300, 1))).toEqual(["20:00", "23:00"]);
    expect(hm(movedSpan({ start: at(20), end: at(23) }, -HOUR_PX, 1))).toEqual(["19:00", "22:00"]);
    expect(hm(movedSpan({ start: at(7), end: at(9) }, HOUR_PX, 1))).toEqual(["08:00", "10:00"]);
    // Overnight: the end stays on the next day.
    expect(movedSpan({ start: at(21), end: at(6, 0, 17) }, -HOUR_PX, 1)).toEqual({ start: at(20), end: at(5, 0, 17) });
  });
});

describe("resizedSpan", () => {
  const at = (h: number, m = 0, d = 16) => new Date(2026, 11, d, h, m).getTime();
  const hm = (s: { start: number; end: number }) => [s.start, s.end].map((t) => new Date(t).toTimeString().slice(0, 5));
  it("an hour becomes half an hour, or longer; the start stays", () => {
    expect(hm(resizedSpan({ start: at(14), end: at(15) }, -HOUR_PX / 2, 1))).toEqual(["14:00", "14:30"]);
    expect(hm(resizedSpan({ start: at(14), end: at(15) }, HOUR_PX * 1.5 * 1.3, 1.3))).toEqual(["14:00", "16:30"]);
  });
  it("a wiggle changes nothing, also for an end off the quarter hour", () => {
    const s = { start: at(9), end: at(9, 50) };
    for (const dy of [0, 4, -5]) expect(resizedSpan(s, dy, 1)).toBe(s);
    expect(resizedSpan(s, 50, 0)).toBe(s);
  });
  it("never shorter than a quarter hour, and never turned around", () => {
    expect(hm(resizedSpan({ start: at(14), end: at(15) }, -5000, 1))).toEqual(["14:00", "14:15"]);
    expect(hm(resizedSpan({ start: at(9, 10), end: at(10) }, -5000, 1))).toEqual(["09:10", "09:30"]);
    const tiny = { start: at(12), end: at(12, 10) };
    expect(resizedSpan(tiny, -5000, 1)).toBe(tiny);
    expect(hm(resizedSpan(tiny, HOUR_PX / 4, 1))).toEqual(["12:00", "12:30"]);
  });
  it("ends by 10 PM; a later end can only come back", () => {
    expect(hm(resizedSpan({ start: at(20), end: at(21) }, 5000, 1))).toEqual(["20:00", "22:00"]);
    const late = { start: at(20), end: at(23) };
    expect(resizedSpan(late, 5000, 1)).toBe(late);
    expect(resizedSpan({ start: at(21), end: at(1, 0, 17) }, -HOUR_PX, 1)).toEqual({ start: at(21), end: at(0, 0, 17) });
  });
  it("moves just the start in either direction at any zoom", () => {
    const span = { start: at(9), end: at(10, 30) };
    for (const k of [1, 1.4, 2.25]) {
      expect(resizedSpan(span, HOUR_PX * k / 2, k, "start")).toEqual({ start: at(9, 30), end: span.end });
      expect(resizedSpan(span, -HOUR_PX * k / 2, k, "start")).toEqual({ start: at(8, 30), end: span.end });
      expect(resizedSpan(span, 2, k, "start")).toBe(span);
      expect(resizedSpan(span, -5000, k, "start")).toEqual({ start: at(8), end: span.end });
      expect(resizedSpan(span, 5000, k, "start")).toEqual({ start: at(10, 15), end: span.end });
    }
  });
  it("keeps an exact unsnapped endpoint and does not lose the last minutes of the day", () => {
    const end = at(12, 10) + 23_456;
    expect(resizedSpan({ start: at(10, 35), end }, 500, 1, "start")).toEqual({ start: at(11, 45), end });
    expect(resizedSpan({ start: at(10) + 500, end }, -500, 1, "end").end).toBe(at(10, 30));
    for (const lateEnd of [at(23), at(1, 0, 17)]) {
      expect(resizedSpan({ start: at(21), end: lateEnd }, 500, 1, "start")).toEqual({ start: at(21, 45), end: lateEnd });
    }
    expect(resizedSpan({ start: at(7), end: at(9) }, -500, 1, "end").end).toBe(at(8, 15));
  });
  it("lets a very short imported event grow, never shrink or flip", () => {
    const short = { start: at(9, 10), end: at(9, 12) };
    expect(resizedSpan(short, 500, 1, "start")).toBe(short);
    expect(resizedSpan(short, -500, 1, "end")).toBe(short);
    expect(resizedSpan(short, -6, 1, "start")).toEqual({ start: at(8, 45), end: short.end });
    expect(resizedSpan(short, 6, 1, "end")).toEqual({ start: short.start, end: at(9, 30) });
    const late = { start: at(21, 55), end: at(22) };
    expect(resizedSpan(late, 500, 1, "end")).toBe(late);
    expect(resizedSpan(late, -6, 1, "start")).toEqual({ start: at(21, 45), end: late.end });
  });
  it("only shows a start edge when the actual start is visible", () => {
    const day = at(0);
    expect([at(7, 59), at(8), at(21, 59), at(22), at(1, 0, 17)].map(t => startsOnGrid(t, day))).toEqual([false, true, true, false, false]);
  });
  it("only an end that is on the grid has an edge to hold", () => {
    const day = at(0);
    expect([at(9), at(22), at(22, 15), at(1, 0, 17), at(7, 30)].map((t) => endsOnGrid(t, day))).toEqual([true, true, false, false, false]);
  });
});

describe("moveBlocker", () => {
  const DAY = new Date(2026, 11, 16).getTime();
  const e = { id: "a", calendarId: "primary", canEdit: true, canMove: true, allDay: false, start: new Date(2026, 11, 16, 9).toISOString() };
  it("lets the user's own event of today move", () => {
    expect(moveBlocker(e, true, DAY)).toBeNull();
  });
  it("says why not", () => {
    expect(moveBlocker(e, false, DAY)).toBe("reconnect");
    expect(moveBlocker({ ...e, canEdit: false }, true, DAY)).toBe("read_only");
    expect(moveBlocker({ ...e, canMove: false }, true, DAY)).toBe("not_yours");
    expect(moveBlocker({ ...e, canMove: undefined }, true, DAY)).toBe("not_yours");
    expect(moveBlocker({ ...e, start: new Date(2026, 11, 15, 22).toISOString() }, true, DAY)).toBe("other_day");
  });
});

describe("the suggested block as an event", () => {
  const now = new Date(2026, 11, 16, 12).getTime();
  const ev = (title: string, h: number): CalEvent => ({
    id: title,
    title,
    start: new Date(2026, 11, 16, h).toISOString(),
    end: new Date(2026, 11, 16, h + 1).toISOString(),
    allDay: false,
    calendar: 0,
  });
  it("is at least 30 minutes, in quarter hours", () => {
    expect(suggestedMinutes(null)).toBe(30);
    expect(suggestedMinutes(5)).toBe(30);
    expect(suggestedMinutes(40)).toBe(45);
    expect(suggestedMinutes(60)).toBe(60);
  });
  it("has a one-line title", () => {
    expect(eventTitle("  Pay\n the   deposit ")).toBe("Pay  the   deposit");
    expect(eventTitle("x".repeat(600))).toHaveLength(500);
  });
  it("isn't suggested again while its event is still ahead", () => {
    expect(alreadyPlanned("Pay wedding deposit", [ev("pay wedding deposit ", 15)], now)).toBe(true);
    expect(alreadyPlanned("Pay wedding deposit", [ev("Pay wedding deposit", 9)], now)).toBe(false);
    expect(alreadyPlanned("Pay wedding deposit", [ev("Lunch", 15)], now)).toBe(false);
  });
});

describe("dragRange", () => {
  const px = (min: number, k = 1) => minutesToPx(min, k);
  it("does nothing for a click or a tiny wobble", () => {
    expect(dragRange(100, 100, 1)).toBeNull();
    expect(dragRange(100, 100 + MIN_DRAG_PX - 1, 1)).toBeNull();
  });
  it("snaps the start down and the end up to 15 minutes", () => {
    // 9:07 to 9:52 covers 9:00 to 10:00.
    expect(dragRange(px(9 * 60 + 7), px(9 * 60 + 52), 1)).toEqual({ start: 9 * 60, end: 10 * 60 });
    expect(dragRange(px(9 * 60), px(9 * 60 + 30), 1)).toEqual({ start: 9 * 60, end: 9 * 60 + 30 });
  });
  it("works dragging upwards", () => {
    expect(dragRange(px(10 * 60), px(9 * 60), 1)).toEqual({ start: 9 * 60, end: 10 * 60 });
  });
  it("is never shorter than 15 minutes", () => {
    // 5 px at k=1 is under 7 minutes: one 15-minute slot.
    expect(dragRange(px(9 * 60 + 1), px(9 * 60 + 1) + 5, 1)).toEqual({ start: 9 * 60, end: 9 * 60 + 15 });
  });
  it("uses the scale", () => {
    expect(dragRange(px(13 * 60, 1.4), px(14 * 60, 1.4), 1.4)).toEqual({ start: 13 * 60, end: 14 * 60 });
  });
  it("stays inside 8 AM to 10 PM", () => {
    expect(dragRange(-50, px(8 * 60 + 20), 1)).toEqual({ start: 8 * 60, end: 8 * 60 + 30 });
    expect(dragRange(px(21 * 60 + 50), px(23 * 60), 1)).toEqual({ start: 21 * 60 + 45, end: 22 * 60 });
    expect(dragRange(px(22 * 60 + 100), px(22 * 60 + 200), 1)).toEqual({ start: 21 * 60 + 45, end: 22 * 60 });
  });
  it("refuses a bad scale", () => {
    expect(dragRange(0, 100, 0)).toBeNull();
  });
});

describe("times for Google", () => {
  it("builds local clock times", () => {
    const day = new Date(2026, 11, 15).getTime();
    const d = new Date(minutesToMs(day, 9 * 60 + 45));
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2026, 11, 15, 9, 45]);
  });
  it("writes RFC 3339 with the local offset", () => {
    const s = toRfc3339(new Date(2026, 11, 15, 9, 5, 0).getTime());
    expect(s).toMatch(/^2026-12-15T09:05:00[+-]\d\d:\d\d$/);
    expect(new Date(s).getTime()).toBe(new Date(2026, 11, 15, 9, 5, 0).getTime());
  });
});

describe("htmlToText", () => {
  it("leaves plain text alone", () => {
    expect(htmlToText("Bring the card.\nSecond line")).toBe("Bring the card.\nSecond line");
    expect(htmlToText("")).toBe("");
  });
  it("removes tags and keeps line structure", () => {
    expect(htmlToText("<p>Hello <b>there</b></p><p>Second</p>")).toBe("Hello there\n\nSecond");
    expect(htmlToText("one<br>two<br/>three")).toBe("one\ntwo\nthree");
    expect(htmlToText("<ul><li>A</li><li>B</li></ul>")).toBe("- A\n- B");
  });
  it("drops links but keeps their text, and never keeps script or style", () => {
    expect(htmlToText('See <a href="https://x.test/a?b=1">the doc</a>.')).toBe("See the doc.");
    expect(htmlToText("a<script>alert(1)</script>b<style>p{}</style>c")).toBe("abc");
    expect(htmlToText('<img src=x onerror="alert(1)">hi')).toBe("hi");
    expect(htmlToText("<b>unfinished")).toBe("unfinished");
    expect(htmlToText("text <a href='x")).toBe("text");
  });
  it("decodes entities once, as text (an encoded tag stays text, it is never a tag)", () => {
    expect(htmlToText("Tom &amp; Jerry &lt;3 &quot;hi&quot; &#39;x&#39; &#x41;&nbsp;B")).toBe("Tom & Jerry <3 \"hi\" 'x' A B");
    expect(htmlToText("&lt;script&gt;alert(1)&lt;/script&gt;")).toBe("<script>alert(1)</script>");
    expect(htmlToText("&amp;lt;")).toBe("&lt;");
    expect(htmlToText("&#0; &#xD800; &bogus;")).toBe("&bogus;");
    // Words every JavaScript object answers to.
    expect(htmlToText("a &constructor; &Constructor; &valueOf; b")).toBe("a &constructor; &Constructor; &valueOf; b");
  });
  it("tidies blank lines and spaces", () => {
    expect(htmlToText("<div>a</div>\n\n\n\n<div>   b   </div>")).toBe("a\n\nb");
  });
});

describe("links and ids", () => {
  it("opens only http and https", () => {
    expect(isHttpUrl("https://x.test/a")).toBe(true);
    expect(isHttpUrl("http://x.test/a")).toBe(true);
    for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "mailto:a@b.c", "x.test", "", undefined, null]) {
      expect(isHttpUrl(bad as string)).toBe(false);
    }
  });
  it("tells an occurrence of a repeating event from a single event", () => {
    expect(isRepeatingInstance("abc123_20261215T023000Z")).toBe(true);
    expect(isRepeatingInstance("abc123_20261215")).toBe(true);
    expect(isRepeatingInstance("abc123def")).toBe(false);
  });
  it("keeps two calendars' events with the same id apart", () => {
    expect(eventKey({ id: "x", calendarId: "a" })).not.toBe(eventKey({ id: "x", calendarId: "b" }));
  });
});

describe("eventActions", () => {
  const mine = { id: "e", calendarId: "primary", canEdit: true };
  it("offers Delete on an editable calendar once Google editing is granted", () => {
    expect(eventActions(mine, true)).toEqual({ canDelete: true, needsReconnect: false });
  });
  it("offers Reconnect, not Delete, until it is granted", () => {
    expect(eventActions(mine, false)).toEqual({ canDelete: false, needsReconnect: true });
  });
  it("never offers either on a calendar the user can only read", () => {
    expect(eventActions({ id: "h", calendarId: "holidays", canEdit: false }, true)).toEqual({ canDelete: false, needsReconnect: false });
    expect(eventActions({ id: "h", calendarId: "holidays", canEdit: false }, false)).toEqual({ canDelete: false, needsReconnect: false });
  });
  it("needs full details to act on an event", () => {
    expect(eventActions({ id: "e", canEdit: true }, true).canDelete).toBe(false);
    expect(eventActions({ id: "e", calendarId: "primary" }, true).canDelete).toBe(false);
  });
});

describe("calendar target", () => {
  afterEach(() => localStorage.removeItem(CALENDAR_TARGET_KEY));
  it("defaults to the primary calendar", () => {
    expect(getCalendarTarget()).toBe("primary");
  });
  it("stores a pick on this device and drops it again for primary", () => {
    setCalendarTarget("team@group.calendar.google.com");
    expect(localStorage.getItem(CALENDAR_TARGET_KEY)).toBe("team@group.calendar.google.com");
    expect(getCalendarTarget()).toBe("team@group.calendar.google.com");
    setCalendarTarget("primary");
    expect(localStorage.getItem(CALENDAR_TARGET_KEY)).toBeNull();
    expect(getCalendarTarget()).toBe("primary");
  });
});

describe("deleteConfirmText", () => {
  it("warns about the cancellation email only when there are guests, keeping the repeating wording", () => {
    expect(deleteConfirmText("abc", 0)).toBe("Delete this event?");
    expect(deleteConfirmText("abc", undefined)).toBe("Delete this event?");
    expect(deleteConfirmText("abc", 2)).toBe("Delete this event? Guests will get a cancellation email.");
    expect(deleteConfirmText("abc_20261215T023000Z", 1)).toBe(
      "Delete this one only? The other days stay. Guests will get a cancellation email.",
    );
    expect(deleteConfirmText("abc_20261215T023000Z", 0)).toBe("Delete this one only? The other days stay.");
  });
});
