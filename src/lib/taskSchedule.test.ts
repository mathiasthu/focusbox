import { describe, expect, it } from "vitest";
import { readSchedule, scheduleChange, monthGrid, parseClock } from "./taskSchedule";

const due = (date: string, rule?: string) => ({ date, string: rule ?? null, recurring: !!rule });

describe("task detail schedule", () => {
  it("keeps floating times local and converts fixed instants to the local date", () => {
    expect(readSchedule(due("2027-01-01T00:05:00"))).toMatchObject({ day: "2027-01-01", time: "00:05" });
    const local = new Date(2026, 11, 31, 23, 45);
    const s = readSchedule(due(local.toISOString()));
    expect(s).toMatchObject({ day: "2026-12-31", time: "23:45" });
    expect(scheduleChange(s, s.day, s.time)).toEqual({ valid: true, dueString: undefined });
  });

  it("distinguishes removing the time from clearing the date", () => {
    const s = readSchedule(due("2026-12-31T07:45:00"));
    expect(scheduleChange(s, s.day, "")).toEqual({ valid: true, dueString: "2026-12-31" });
    expect(scheduleChange(s, "", "")).toEqual({ valid: true, dueString: "" });
    expect(scheduleChange(s, "2027-01-01", "0:00").dueString).toBe("2027-01-01 00:00");
    expect(scheduleChange(s, s.day, "7:45").dueString).toBeUndefined();
  });

  it("rejects invalid dates and clocks without inventing a date", () => {
    const s = readSchedule(null);
    expect(scheduleChange(s, "", "").dueString).toBeUndefined();
    expect(scheduleChange(s, "", "12:30").valid).toBe(false);
    expect(scheduleChange(s, "2027-02-29", "").valid).toBe(false);
    for (const time of ["12:60", "24:00", "12:", "9:5", "9.45"]) {
      expect(scheduleChange(s, "2027-01-01", time).valid).toBe(false);
    }
  });

  it("changes simple recurring clocks without replacing the rule with a single occurrence", () => {
    const s = readSchedule(due("2027-01-01T19:30:00", "every Friday at 7:30 pm"));
    expect(s.day).toBe("every Friday");
    expect(scheduleChange(s, s.day, "08:05").dueString).toBe("every Friday at 08:05");
    expect(scheduleChange(s, s.day, "").dueString).toBe("every Friday");
    const untimed = readSchedule(due("2027-01-01", "every day"));
    expect(scheduleChange(untimed, untimed.day, "12:45").dueString).toBe("every day at 12:45");
  });

  it("keeps complex rules as one editable field and never guesses missing rules", () => {
    const complex = readSchedule(due("2027-01-01T11:00:00", "every day at 11am until 15 Feb"));
    expect(complex.rawRule).toBe(true);
    expect(scheduleChange(complex, complex.day, complex.time).dueString).toBeUndefined();
    expect(scheduleChange(complex, "every day at noon until 15 Feb", complex.time).dueString).toBe("every day at noon until 15 Feb");
    const missing = readSchedule({ date: "2027-01-01", recurring: true, string: null });
    expect(scheduleChange(missing, missing.day, missing.time).dueString).toBeUndefined();
  });
});

describe("task pickers", () => {
  it("starts weeks on Monday, crosses years and keeps leap days", () => {
    expect(monthGrid("2026-12-20")[0]).toBe("2026-11-30");
    expect(monthGrid("2026-12-20").slice(-1)[0]).toBe("2027-01-03");
    expect(monthGrid("2024-02-01")).toContain("2024-02-29");
    expect(monthGrid("2026-03-01")).toHaveLength(42);
  });

  it("accepts exact minutes and both clock formats", () => {
    expect(parseClock("9:07 pm")).toBe("21:07");
    expect(parseClock("12 am")).toBe("00:00");
    expect(parseClock("12:01 PM")).toBe("12:01");
    expect(parseClock("23:59")).toBe("23:59");
    for (const bad of ["", "12:99", "13 pm", "24:01", "0 am"]) expect(parseClock(bad)).toBeNull();
  });
});
