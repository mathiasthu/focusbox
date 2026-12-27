import { describe, expect, it } from "vitest";
import { agenda, runsInto, shortTime, shortTitle, span } from "./dotAgenda";
import type { CalEvent } from "./todayCalendar";

const at = (h: number, m = 0, s = 0) => new Date(2026, 11, 22, h, m, s).getTime();
const ev = (title: string, a: number, b: number, extra: Partial<CalEvent> = {}): CalEvent => ({
  id: title, title, start: new Date(a).toISOString(), end: new Date(b).toISOString(), allDay: false, calendar: 0, ...extra,
});
const list = (events: CalEvent[], now: number) =>
  agenda(events, now).items.map((x) => (x.kind === "gap" ? `(${span(x.ms)})` : `${x.row.title}${x.clash ? " !" : ""}`));
const BUSY = [
  ev("Focus block", at(9), at(18)),
  ev("Cleaning", at(12), at(12, 10)),
  ev("Photos", at(12, 10), at(13)),
  ev("Gym: Legs + Abs", at(13), at(15)),
  ev("Shopping", at(16), at(17)),
  ev("Dentist", at(17, 15), at(19, 15)),
  ev("Dinner", at(18), at(19), { busy: false }),
  ev("Deep work", at(19), at(21)),
  ev("Free", at(21), at(23), { busy: false }),
];

describe("how long the user is free", () => {
  it("counts down when the next thing is close, and names the time when it isn't", () => {
    const close = agenda(BUSY, at(11, 53));
    expect([close.big, close.small]).toEqual(["7 min", "until Cleaning"]);
    const far = agenda(BUSY, at(9, 40));
    expect([far.big, far.small]).toEqual(["Free until 12:00", "then Cleaning"]);
    expect([close.head, close.then]).toEqual(["Free until 12:00", "then Cleaning"]);
  });
  it("in an event it says how much of it is left", () => {
    const a = agenda(BUSY, at(14, 20));
    expect([a.big, a.small]).toEqual(["40 min left", "of Gym: Legs + Abs"]);
    expect(a.running.map((r) => r.title)).toEqual(["Gym: Legs + Abs"]);
    expect(a.rows.map((r) => r.start)).toEqual([...a.rows.map((r) => r.start)].sort((x, y) => x - y));
    expect(a.rows).toHaveLength(a.running.length + (a.inside ? 1 : 0) + a.items.filter((x) => x.kind === "event").length);
    expect(a.head).toBe("Busy until 3:00");
  });
  it("busy lasts as long as the events follow on", () => {
    expect(agenda([ev("A", at(14), at(15)), ev("B", at(15), at(15, 30)), ev("C", at(17), at(18))], at(14, 20)).head).toBe("Busy until 3:30");
  });
  it("a meal counts, also when it is marked Free; free time and work blocks don't", () => {
    expect(agenda([ev("Lunch", at(12), at(13), { busy: false })], at(11, 30)).small).toBe("until Lunch");
    const late = agenda(BUSY, at(19, 30));
    expect([late.big, late.small, late.next]).toEqual(["Nothing else today", "", null]);
    expect(late.inside?.title).toBe("Deep work");
    expect(agenda([ev("Free consultation", at(12), at(13))], at(11, 30)).small).toBe("until Free consultation");
  });
  it("an empty day, and broken events", () => {
    expect([agenda([], at(9)).big, agenda([], at(9)).head]).toEqual(["Free all day", "Free all day"]);
    expect(agenda([{ ...ev("x", at(9), at(10)), start: "nope" }], at(9)).items).toEqual([]);
    expect(agenda([ev("Early", at(8), at(9))], at(10)).head).toBe("No more appointments today");
  });
});

describe("the rows of the day", () => {
  it("everything still coming, with the free time in between", () => {
    expect(list(BUSY, at(11, 53))).toEqual(["Cleaning", "Photos", "Gym: Legs + Abs", "(1 h)", "Shopping", "(15 min)", "Dentist", "Dinner !", "Deep work", "Free"]);
  });
  it("a later work block is a row, not free time, and nothing in it overlaps it", () => {
    expect(list([ev("Deep work", at(15), at(18)), ev("Call", at(16), at(16, 30))], at(13))).toEqual(["(2 h)", "Deep work", "Call"]);
  });
  it("free time starts after what is going on now", () => {
    expect(list([ev("Gym", at(13), at(15)), ev("Shopping", at(16), at(17))], at(14))).toEqual(["(1 h)", "Shopping"]);
  });
});

describe("does the clock run into something", () => {
  it("only when the block is longer than the time that is left", () => {
    const a = agenda(BUSY, at(11, 53));
    expect(runsInto(a, at(11, 53), 10)).toEqual({ title: "Cleaning", minutes: 7 });
    expect(runsInto(a, at(11, 53), 5)).toBeNull();
    expect(runsInto(agenda(BUSY, at(12, 55)), at(12, 55), 25)).toEqual({ title: "Gym", minutes: 5 });
    expect(runsInto(agenda(BUSY, at(20, 55)), at(20, 55), 45)).toBeNull();
    expect(runsInto(null, 0, 45)).toBeNull();
  });
});

describe("words", () => {
  it("lengths", () => {
    expect([span(10 * 60_000), span(60 * 60_000), span(100 * 60_000), span(0)]).toEqual(["10 min", "1 h", "1 h 40", "1 min"]);
    expect(span(at(12) - at(11, 53, 40))).toBe("7 min");
  });
  it("noon and midnight", () => {
    expect([shortTime(at(12, 5)), shortTime(at(0, 30))]).toEqual(["12:05", "12:30"]);
  });
  it("a long title in a sentence", () => {
    expect(shortTitle("Dentist on Main Street: cleaning")).toBe("Dentist on Main Street");
    expect(shortTitle(": odd")).toBe(": odd");
    expect(shortTitle("A very long appointment name that goes on and on").length).toBeLessThan(35);
  });
});
