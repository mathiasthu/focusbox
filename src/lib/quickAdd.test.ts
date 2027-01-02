import { describe, expect, it } from "vitest";
import { normalizeQuick, quickDateLabel, quickDay, quickPatch, readQuick } from "./todoistTasks";

const none = { due: null, prio: null, projectId: null };

describe("quick add words", () => {
  it("turns tmr and friends into tomorrow, leaves the rest", () => {
    expect(normalizeQuick("Call Sam tmr p1")).toBe("Call Sam tomorrow p1");
    expect(normalizeQuick("Pay rent TMRW")).toBe("Pay rent tomorrow");
    expect(normalizeQuick("Write the tmrrow draft")).toBe("Write the tmrrow draft");
  });

  it("shows the priority and day the words set", () => {
    expect(readQuick("Call Sam monday p1")).toEqual({ prio: 1, day: "Monday" });
    expect(readQuick("Pay rent tmr")).toEqual({ prio: null, day: "Tomorrow" });
    expect(readQuick("Book fri p3")).toEqual({ prio: 3, day: "Friday" });
    expect(readQuick("Plan the trip")).toEqual({ prio: null, day: null });
    expect(readQuick("Fix p10 bug")).toEqual({ prio: null, day: null });
  });
});

describe("what is set on the new task", () => {
  it("no date anywhere: today, so it shows up in the list", () => {
    expect(quickPatch("Plan the trip", { hasDue: false }, none)).toEqual({ dueString: "today" });
  });

  it("a date Todoist read wins over the pill", () => {
    expect(quickPatch("Call Sam monday", { hasDue: true }, { ...none, due: "tomorrow" })).toEqual({});
  });

  it("the date pill, including No date", () => {
    expect(quickPatch("Plan", { hasDue: false }, { ...none, due: "tomorrow" })).toEqual({ dueString: "tomorrow" });
    expect(quickPatch("Plan", { hasDue: false }, { ...none, due: "" })).toEqual({});
  });

  it("priority pill only when the words have none; project pill always", () => {
    expect(quickPatch("Plan p2", { hasDue: true }, { due: null, prio: 1, projectId: "pr9" })).toEqual({ projectId: "pr9" });
    expect(quickPatch("Plan", { hasDue: true }, { due: null, prio: 1, projectId: null })).toEqual({ priority: 4 });
  });
});

describe("a picked day", () => {
  const sat = new Date(2027, 0, 2, 9); // Saturday 2 January 2027

  it("goes to Todoist as it is, and the words win as before", () => {
    expect(quickPatch("Book flight", { hasDue: false }, { ...none, due: "2027-02-20" })).toEqual({ dueString: "2027-02-20" });
    expect(quickPatch("Book flight monday", { hasDue: true }, { ...none, due: "2027-02-20" })).toEqual({});
  });

  it("the calendar opens on the day the word means", () => {
    expect(quickDay("today", sat)).toBe("2027-01-02");
    expect(quickDay("tomorrow", sat)).toBe("2027-01-03");
    expect(quickDay("next monday", sat)).toBe("2027-01-04");
    expect(quickDay("next monday", new Date(2027, 0, 4, 23))).toBe("2027-01-11"); // on a Monday: the next one
    expect(quickDay("", sat)).toBe("");
    expect(quickDay("2027-02-20", sat)).toBe("2027-02-20");
  });

  it("the button says the word, or which day it is", () => {
    expect(quickDateLabel("today", sat)).toBe("Today");
    expect(quickDateLabel("next monday", sat)).toBe("Next week");
    expect(quickDateLabel("", sat)).toBe("No date");
    expect(quickDateLabel("2027-01-02", sat)).toBe("Today");
    expect(quickDateLabel("2027-01-03", sat)).toBe("Tomorrow");
    expect(quickDateLabel("2027-01-04", sat)).toBe("Mon 4 Jan");
    expect(quickDateLabel("2027-02-20", sat)).toBe("Sat 20 Feb");
    expect(quickDateLabel("2028-02-20", sat)).toBe("Sun 20 Feb 2028");
  });
});
