import { describe, expect, it } from "vitest";
import {
  layoutWholeDay,
  DAY_PX,
  HOUR_PX,
  dayHeading,
  hourLabels,
  labelSlotMinutes,
  layoutEvents,
  nowLine,
  remainingEvents,
  timeLabel,
  timeRange,
  isWorkBlock,
  upNextBlock,
  type CalEvent,
} from "./todayCalendar";

// Local times on 11 Dec 2026, whatever the machine's zone.
function at(h: number, m = 0): number {
  return new Date(2026, 11, 11, h, m).getTime();
}
function ev(id: string, h1: number, m1: number, h2: number, m2: number, calendar = 0): CalEvent {
  return { id, title: id, start: new Date(at(h1, m1)).toISOString(), end: new Date(at(h2, m2)).toISOString(), allDay: false, calendar };
}
const NOW = at(11, 3);

describe("grid", () => {
  it("has 14 hour lines from 8 AM, 44px apart", () => {
    const h = hourLabels();
    expect(h).toHaveLength(14);
    expect(h[0]).toEqual({ label: "8 AM", top: 0 });
    expect(h[4]).toEqual({ label: "12 PM", top: 4 * HOUR_PX });
    expect(h[13].label).toBe("9 PM");
    expect(DAY_PX).toBe(616);
  });
  it("heads the column with the day", () => {
    expect(dayHeading(NOW)).toBe("Fri 11 Dec");
  });
});

describe("now line", () => {
  it("sits at the current time inside 8 AM–10 PM", () => {
    expect(nowLine(at(8))).toBe(0);
    expect(nowLine(at(11, 3))).toBeCloseTo((3 * 60 + 3) / 60 * HOUR_PX);
    expect(nowLine(at(7, 59))).toBeNull();
    expect(nowLine(at(22, 1))).toBeNull();
  });
});

describe("layoutEvents", () => {
  it("places an event by its start and length", () => {
    const [p] = layoutEvents([ev("a", 9, 0, 10, 30)], NOW);
    expect(p.top).toBe(HOUR_PX);
    expect(p.height).toBe(1.5 * HOUR_PX);
    expect(p).toMatchObject({ col: 0, cols: 1, time: "9:00–10:30 AM" });
  });

  it("clips at the edges and drops what's outside", () => {
    const out = layoutEvents([ev("early", 6, 0, 7, 0), ev("cross", 7, 0, 9, 0), ev("late", 21, 30, 23, 0), ev("night", 22, 30, 23, 0)], NOW);
    expect(out.map((p) => p.id)).toEqual(["cross", "late"]);
    expect(out[0].top).toBe(0);
    expect(out[0].height).toBe(HOUR_PX);
    expect(out[1].top + out[1].height).toBe(DAY_PX);
  });

  it("gives a short event a readable minimum height", () => {
    expect(layoutEvents([ev("blip", 9, 0, 9, 5)], NOW)[0].height).toBe(18);
  });

  it("splits overlapping events into columns, per cluster", () => {
    const out = layoutEvents([ev("a", 9, 0, 11, 0), ev("b", 9, 30, 10, 0), ev("c", 10, 0, 10, 30), ev("d", 12, 0, 13, 0)], NOW);
    const by = Object.fromEntries(out.map((p) => [p.id, p]));
    expect(by.a).toMatchObject({ col: 0, cols: 2 });
    expect(by.b).toMatchObject({ col: 1, cols: 2 });
    // c starts when b ends, so it reuses b's column.
    expect(by.c).toMatchObject({ col: 1, cols: 2 });
    expect(by.d).toMatchObject({ col: 0, cols: 1 });
  });

  it("ignores all-day and broken events, and tints by calendar", () => {
    const out = layoutEvents(
      [
        { id: "all", title: "Holiday", start: "2026-12-11", end: "2026-12-12", allDay: true, calendar: 0 },
        { id: "bad", title: "x", start: "nope", end: "nope", allDay: false, calendar: 0 },
        ev("t", 9, 0, 10, 0, 5),
      ],
      NOW,
    );
    expect(out.map((p) => p.id)).toEqual(["t"]);
    expect(out[0].tint).toBe(1);
  });
});

describe("layoutWholeDay", () => {
  it("keeps both ends of work blocks clear of a suggestion and a late appointment", () => {
    const day = [
      ev("Work / Focus", 11, 30, 15, 30),
      ev("Gym", 16, 0, 18, 0),
      ev("Dinner", 18, 0, 18, 45),
      ev("Work session", 18, 45, 20, 15),
      ev("Free", 20, 0, 23, 0),
    ];
    const slot = upNextBlock(at(11, 41), 30, day);
    const { placed, suggestion } = layoutWholeDay(day, NOW, slot);
    expect(placed.map((p) => [p.col, p.cols])).toEqual([[0, 2], [0, 1], [0, 1], [0, 2], [1, 2]]);
    expect(suggestion).toMatchObject({ col: 1, cols: 2 });
    expect(placed[0].work).toBe(true);
    expect(placed[4]).toMatchObject({ height: HOUR_PX * 2, time: "8:00–11:00 PM" });
  });

  it("uses the drawn suggestion, including a wrapped label, even over events marked Free", () => {
    const day = [
      ev("Work", 10, 0, 13, 0),
      { ...ev("Other", 10, 0, 13, 0), focusTime: true },
      { ...ev("Free", 10, 40, 11, 0), busy: false },
      ev("Review", 11, 0, 12, 0),
    ];
    const slot = upNextBlock(at(10), 30, day, 60);
    const { placed, suggestion } = layoutWholeDay(day, NOW, slot);
    expect(placed.map((p) => p.col)).toEqual([0, 1, 3, 2]);
    expect(placed.every((p) => p.cols === 4)).toBe(true);
    expect(suggestion).toMatchObject({ col: 2, cols: 4 });
    expect(placed[1].work).toBe(true);
  });

  it("reserves the visible height of short events and keeps the last grip on the grid", () => {
    const day = [ev("Work", 12, 0, 12, 10), ev("Next", 12, 10, 13, 0), ev("Late", 21, 0, 21, 55), ev("Last", 21, 55, 22, 0)];
    const classic = layoutEvents(day, NOW);
    expect(classic.map(p => p.cols)).toEqual([2, 2, 2, 2]);
    expect(classic[3].top + classic[3].height).toBeCloseTo(DAY_PX);
    const { placed, suggestion } = layoutWholeDay(day, NOW, null);
    expect(suggestion).toBeNull();
    expect(placed.map((p) => p.col)).toEqual([0, 1, 0, 1]);
    expect(placed[3].top + placed[3].height).toBeCloseTo(DAY_PX);
    expect(placed[3].height).toBeGreaterThanOrEqual(18);
  });

  it("keeps an adjacent short pair, a suggestion and the last grip reachable in Classic", () => {
    const day = [ev("one", 9, 0, 9, 15), ev("two", 9, 15, 9, 30), ev("Work", 10, 0, 11, 0)];
    const { placed, suggestion } = layoutWholeDay(day, NOW, { top: HOUR_PX * 2, height: HOUR_PX / 2 }, false);
    expect(placed[0].col).not.toBe(placed[1].col);
    expect(placed[2].col).not.toBe(suggestion?.col);
    expect(suggestion?.cols).toBe(2);
  });
  it("allows touching cards the full width and keeps duplicate ids on distinct calendars", () => {
    const day = [
      { ...ev("Work", 7, 30, 8, 35), calendarId: "one" },
      { ...ev("Work", 8, 35, 9, 10), calendarId: "two" },
      ev("Next", 9, 10, 10, 0),
    ];
    const { placed } = layoutWholeDay(day, NOW, null);
    expect(placed.map((p) => [p.calendarId, p.cols])).toEqual([["one", 1], ["two", 1], [undefined, 1]]);
    expect(placed[0].top).toBe(0);
  });
});

describe("upNextBlock", () => {
  it("starts at the next five minutes for the task's length", () => {
    const b = upNextBlock(at(11, 3), 45)!;
    expect(b.top).toBeCloseTo((3 * 60 + 5) / 60 * HOUR_PX);
    expect(b.height).toBeCloseTo(0.75 * HOUR_PX);
  });
  it("uses 30 minutes without a length, 8 AM before the day, nothing after 10 PM", () => {
    expect(upNextBlock(at(11, 0), null)!.height).toBe(HOUR_PX / 2);
    expect(upNextBlock(at(6, 0), 30)!.top).toBe(0);
    expect(upNextBlock(at(22, 0), 30)).toBeNull();
  });
});

describe("upNextBlock: next free slot", () => {
  const startOf = (b: { start: number } | null) => (b ? new Date(b.start).toTimeString().slice(0, 5) : null);

  it("never sits over the current event", () => {
    const b = upNextBlock(at(11, 3), 30, [ev("breakfast", 10, 30, 11, 30)]);
    expect(startOf(b)).toBe("11:30");
  });

  it("skips a chain of back-to-back events to the first gap that fits", () => {
    const evs = [ev("a", 11, 0, 12, 0), ev("b", 12, 0, 12, 20), ev("c", 12, 40, 14, 0)];
    // 12:20-12:40 is too short for 30 minutes, so 14:00.
    expect(startOf(upNextBlock(at(11, 3), 30, evs))).toBe("14:00");
    // A 20-minute slot is still asked for as 30, so the label has room.
    expect(startOf(upNextBlock(at(11, 3), 5, evs))).toBe("14:00");
  });

  it("gives a short task at least 30 minutes of room", () => {
    const b = upNextBlock(at(11, 3), 5, [])!;
    expect(b.height).toBe(HOUR_PX / 2);
  });

  it("all-day events and events shown as Free don't block", () => {
    const evs: CalEvent[] = [
      { id: "hol", title: "Holiday", start: "2026-12-11", end: "2026-12-12", allDay: true, calendar: 0 },
      { ...ev("free", 11, 0, 13, 0), busy: false },
    ];
    expect(startOf(upNextBlock(at(11, 3), 30, evs))).toBe("11:05");
  });

  it("keeps a long title in the first gap that fits the task, marked tight", () => {
    expect(labelSlotMinutes("Send the slides to Sam")).toBe(30);
    const long = "Write the onboarding email sequence for the new pricing page launch";
    expect(labelSlotMinutes(long)).toBeGreaterThan(30);
    const evs = [ev("a", 11, 0, 11, 30), ev("b", 12, 0, 14, 0)];
    const short = upNextBlock(at(11, 3), 5, evs, labelSlotMinutes("Short task"))!;
    expect(startOf(short)).toBe("11:30");
    expect(short.tight).toBe(false);
    const b = upNextBlock(at(11, 3), 5, evs, labelSlotMinutes(long))!;
    expect(startOf(b)).toBe("11:30");
    expect(b.tight).toBe(true);
    // Drawn to the next event and no further.
    expect(b.height).toBeCloseTo(HOUR_PX / 2);
    // With room, the block is as tall as its label needs.
    const roomy = upNextBlock(at(14, 0), 5, evs, labelSlotMinutes(long))!;
    expect(roomy.tight).toBe(false);
    expect(roomy.height).toBeCloseTo((labelSlotMinutes(long) / 60) * HOUR_PX);
  });

  it("a 10-minute task fits the 45 minutes before the gym", () => {
    const block: CalEvent = { ...ev("w", 11, 30, 15, 30), title: "Work / Focus", busy: false };
    const evs = [block, ev("Gym", 15, 30, 17, 30), { ...block, id: "w2", start: new Date(at(18, 30)).toISOString(), end: new Date(at(20, 0)).toISOString() }];
    expect(startOf(upNextBlock(at(14, 45), 10, evs, labelSlotMinutes("Reply to the accountant")))).toBe("14:45");
    // The task's own length still counts.
    expect(startOf(upNextBlock(at(14, 45), 60, evs, 30))).toBe("18:30");
  });

  it("returns null when nothing fits before 10 PM", () => {
    expect(upNextBlock(at(11, 3), 30, [ev("all", 11, 0, 21, 45)])).toBeNull();
    expect(upNextBlock(at(21, 40), 30, [])).toBeNull();
  });
});

describe("isWorkBlock", () => {
  it("knows Google Focus time and the usual titles", () => {
    for (const title of ["Work / Focus", "Focus block", "Deep work", "Hardest task first", "Work", "Work session", "work block 2"]) {
      expect(isWorkBlock({ ...ev("w", 12, 0, 18, 0), title }), title).toBe(true);
    }
    expect(isWorkBlock({ ...ev("w", 12, 0, 18, 0), title: "Anything", focusTime: true })).toBe(true);
  });
  it("leaves meals, the gym, errands and all-day events alone", () => {
    for (const title of ["Dinner", "Shower & Breakfast", "Gym: Legs + Abs", "Workout", "Work permit appointment", "Wake up & Make to-do list", "Free", "Homework help"]) {
      expect(isWorkBlock({ ...ev("w", 12, 0, 18, 0), title }), title).toBe(false);
    }
    expect(isWorkBlock({ ...ev("w", 12, 0, 18, 0), title: "Focus", allDay: true })).toBe(false);
  });
});

describe("upNextBlock: work blocks", () => {
  const startOf = (b: { start: number } | null) => (b ? new Date(b.start).toTimeString().slice(0, 5) : null);
  const work = (h1: number, m1: number, h2: number, m2: number, busy = false): CalEvent => ({
    ...ev(`work${h1}`, h1, m1, h2, m2),
    title: "Work / Focus",
    busy,
  });
  const free = (id: string, h1: number, m1: number, h2: number, m2: number): CalEvent => ({ ...ev(id, h1, m1, h2, m2), busy: false });
  // A real day: every block and every meal is marked Free in Google.
  const day = [work(9, 0, 10, 30), free("Breakfast", 10, 30, 11, 30), work(11, 30, 18, 0), free("Dinner", 18, 0, 19, 0), work(19, 0, 20, 0)];

  it("goes inside the block that is running, marked busy or free", () => {
    expect(startOf(upNextBlock(at(13, 4), 30, day))).toBe("13:05");
    expect(startOf(upNextBlock(at(13, 4), 30, [work(12, 0, 18, 0, true)]))).toBe("13:05");
  });
  it("waits for the next block instead of landing on a meal", () => {
    expect(startOf(upNextBlock(at(10, 40), 30, day))).toBe("11:30");
    expect(startOf(upNextBlock(at(17, 45), 30, day))).toBe("19:00");
  });
  it("goes around a busy event inside the block", () => {
    const evs = [work(12, 0, 18, 0), ev("Dentist", 14, 0, 15, 0)];
    expect(startOf(upNextBlock(at(13, 4), 30, evs))).toBe("13:05");
    expect(startOf(upNextBlock(at(13, 40), 30, evs))).toBe("15:00");
  });
  it("suggests nothing once the work blocks are over", () => {
    expect(upNextBlock(at(20, 5), 30, day)).toBeNull();
  });
  it("cuts a task that fits in no block to the first gap of 30 minutes", () => {
    const b = upNextBlock(at(19, 10), 120, day)!;
    expect(startOf(b)).toBe("19:10");
    expect(b.height).toBeCloseTo((50 / 60) * HOUR_PX);
    expect(upNextBlock(at(19, 45), 120, day)).toBeNull();
  });
  it("treats blocks that touch as one", () => {
    expect(startOf(upNextBlock(at(11, 3), 90, [work(11, 0, 12, 0), work(12, 0, 13, 0)]))).toBe("11:05");
  });
});

describe("timeLabel / timeRange (calendar display)", () => {
  it("uses the same 12-hour style as the hour labels", () => {
    expect(timeLabel(at(13, 52))).toBe("1:52 PM");
    expect(timeLabel(at(0, 5))).toBe("12:05 AM");
    expect(timeRange(at(9, 0), at(10, 30))).toBe("9:00–10:30 AM");
    expect(timeRange(at(11, 30), at(12, 30))).toBe("11:30 AM–12:30 PM");
  });
});

describe("remainingEvents", () => {
  it("lists what's left of today in order", () => {
    const r = remainingEvents([ev("later", 14, 0, 15, 0), ev("past", 9, 0, 10, 0), ev("now", 11, 0, 12, 0)], NOW);
    expect(r).toEqual([
      { start: "11:00", end: "12:00", title: "now", kind: "busy" },
      { start: "14:00", end: "15:00", title: "later", kind: "busy" },
    ]);
  });
  it("says which lines are work blocks and which are marked free", () => {
    const r = remainingEvents([{ ...ev("w", 12, 0, 18, 0), title: "Work / Focus", busy: false }, { ...ev("Dinner", 18, 0, 19, 0), busy: false }], NOW);
    expect(r.map((x) => x.kind)).toEqual(["work block", "free"]);
  });
});
