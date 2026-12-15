import { describe, expect, it } from "vitest";
import { normalizeQuick, quickPatch, readQuick } from "./todoistTasks";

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
