import { describe, expect, it } from "vitest";
import { agenda, shortTime } from "./dotAgenda";
import type { CalEvent } from "./todayCalendar";

const at = (h: number, m = 0) => new Date(2026, 11, 22, h, m).getTime();
const ev = (title: string, a: number, b: number, extra: Partial<CalEvent> = {}): CalEvent => ({
  id: title, title, start: new Date(a).toISOString(), end: new Date(b).toISOString(), allDay: false, calendar: 0, ...extra,
});

describe("how long the user is free", () => {
  it("until the next busy event", () => {
    const a = agenda([ev("Call with Sam", at(16), at(16, 30)), ev("Lunch", at(12), at(13))], at(14, 45));
    expect(a.head).toBe("Free until 4:00");
    expect(a.then).toBe("then Call with Sam");
    expect(a.rows.map((r) => r.title)).toEqual(["Call with Sam"]);
  });
  it("time set aside for work, and events marked Free, are not in the way", () => {
    const a = agenda([ev("Focus block", at(12), at(18)), ev("Dinner", at(19), at(20), { busy: false })], at(14));
    expect(a.head).toBe("Nothing planned");
    expect(a.rows.map((r) => [r.title, r.now])).toEqual([["Focus block", true], ["Dinner", false]]);
  });
  it("in an event, also when the next one follows on", () => {
    expect(agenda([ev("A", at(14), at(15)), ev("B", at(15), at(15, 30)), ev("C", at(17), at(18))], at(14, 20)).head).toBe("Busy until 3:30");
  });
  it("an empty day, and broken events", () => {
    expect(agenda([], at(9)).head).toBe("Free all day");
    expect(agenda([{ ...ev("x", at(9), at(10)), start: "nope" }], at(9)).rows).toEqual([]);
  });
  it("noon and midnight", () => {
    expect(shortTime(at(12, 5))).toBe("12:05");
    expect(shortTime(at(0, 30))).toBe("12:30");
  });
});
