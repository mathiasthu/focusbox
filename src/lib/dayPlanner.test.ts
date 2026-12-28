import { describe, expect, it } from "vitest";
import { adjacentDay, eventDraftRange, plannerDate } from "./dayPlanner";

describe("whole-day calendar", () => {
  it("keeps local midnight through year, leap day and daylight-saving boundaries", () => {
    for (const d of [new Date(2026, 11, 31), new Date(2024, 1, 28), new Date(2026, 2, 8), new Date(2026, 10, 1)]) {
      const next = adjacentDay(+d, 1);
      expect(new Date(next)).toEqual(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1));
      expect(adjacentDay(next, -1)).toBe(+d);
    }
  });

  it("preserves an active draft and manually chosen dates across midnight", () => {
    const prior = +new Date(2026, 11, 31);
    const next = +new Date(2027, 0, 1);
    const later = +new Date(2027, 0, 2);
    expect(plannerDate(prior, prior, next, true)).toBe(prior);
    expect(plannerDate(prior, prior, next, false)).toBe(next);
    expect(plannerDate(later, prior, next, false)).toBe(later);
  });

  it("starts a draft on a quarter-hour and keeps it inside the calendar", () => {
    const at = (h: number, m: number) => +new Date(2026, 8, 4, h, m);
    expect(eventDraftRange(at(6, 42), true)).toEqual({ start: 480, end: 510 });
    expect(eventDraftRange(at(11, 20), true)).toEqual({ start: 690, end: 720 });
    expect(eventDraftRange(at(23, 55), true)).toEqual({ start: 1290, end: 1320 });
    expect(eventDraftRange(at(16, 30), false)).toEqual({ start: 480, end: 510 });
  });
});
