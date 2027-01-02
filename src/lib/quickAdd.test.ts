import { describe, expect, it } from "vitest";
import { addedNote, normalizeQuick, quickDateLabel, quickDay, quickPatch, readQuick } from "./todoistTasks";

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

  it("a day that was picked wins over one in the words, an untouched button doesn't", () => {
    expect(quickPatch("Call Sam monday", { hasDue: true }, { ...none, due: "tomorrow" })).toEqual({ dueString: "tomorrow" });
    expect(quickPatch("Pay the rent 20 feb", { hasDue: true }, { ...none, due: "2027-03-13" })).toEqual({ dueString: "2027-03-13" });
    expect(quickPatch("Call Sam monday", { hasDue: true }, { ...none, due: "" })).toEqual({ dueString: "" });
    expect(quickPatch("Call Sam monday", { hasDue: true }, none)).toEqual({});
  });

  it("never wipes out a repeat rule", () => {
    for (const text of ["Water the plants every monday", "Pay rent every 1st", "Back up daily", "Standup every! 2 weeks"])
      expect(quickPatch(text, { hasDue: true }, { ...none, due: "2027-03-13" }), text).toEqual({});
    // Not a rule, so the picked day counts.
    for (const text of ["Read every page", "Thank each guest"])
      expect(quickPatch(text, { hasDue: false }, { ...none, due: "2027-03-13" }), text).toEqual({ dueString: "2027-03-13" });
  });

  it("next week is sent as its day", () => {
    const sunday = new Date(2027, 0, 3, 12);
    expect(quickPatch("Plan", { hasDue: false }, { ...none, due: "next monday" }, undefined, sunday)).toEqual({ dueString: "2027-01-04" });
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

  it("goes to Todoist as it is", () => {
    expect(quickPatch("Book flight", { hasDue: false }, { ...none, due: "2027-02-20" })).toEqual({ dueString: "2027-02-20" });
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

describe("where an added task went", () => {
  const now = new Date(2027, 0, 2, 9);
  const projects = [{ id: "a", name: "Inbox" }, { id: "b", name: "Travel" }];
  const task = (date: string | null, projectId = "a") => ({ id: "1", content: "x", projectId, priority: 1, parentId: null, due: date ? { date, string: date, recurring: false } : null });
  it("names the day and the list", () => {
    expect(addedNote(task("2027-02-20"), { kind: "upcoming" }, projects, now)).toBe("Added for Sat 20 Feb. It shows up here a week before.");
    expect(addedNote(task(null), { kind: "upcoming" }, projects, now)).toBe("Added without a date. It's under No date.");
    expect(addedNote(task("2027-02-20"), { kind: "nodate" }, projects, now)).toBe("Added for Sat 20 Feb. It's under Upcoming from a week before.");
    expect(addedNote(task("2027-01-09"), { kind: "nodate" }, projects, now)).toBe("Added for Sat 9 Jan. It's under Upcoming.");
    expect(addedNote(task("2027-02-20", "b"), { kind: "project", projectId: "a" }, projects, now)).toBe("Added to Travel.");
  });
});
